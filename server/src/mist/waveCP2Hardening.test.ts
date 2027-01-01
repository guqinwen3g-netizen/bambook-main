import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { lockAndValidateQuantityPlan } from '../orderChanges/orderLineQuantityPlan';
import {
  assertDevelopmentExpenseAccess,
  assertDevelopmentExpenseAssignee,
  assertDevelopmentFinanceWriteAccess,
} from '../development/developmentExpenseAccess';
import { createClaimVisibility } from '../claims/claimVisibility';
import { customerArchiveFileIds, restrictedSensitiveFiles, sensitiveOriginalFileIds } from './filePrivacy';
import { agentGet, agentQuery } from './agentRead';
import { readableCommand } from './agentAuditRead';
import { analyzeEmail } from './mail/intelligence';
import { createTeamShareService } from '../teams/teamShareService';
import { createRelationServiceV2 } from '../relations/relationServiceV2';
import { createCrmService } from '../crm/crmService';
import {
  assertDevelopmentQualitySourceCurrent,
  readDevelopmentVersionDecisions,
} from '../development/developmentVersionGate';
import { assertFabricSealEligible } from '../development/fabricBatchHistory';
import { createMoqValidationService } from '../moq/moqValidationService';
import { findCurrentMoqApproval } from '../moq/moqApprovalBasis';
import { createExceptionService } from '../exceptions/exceptionService';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';

const COMPANY_ID = '00000000-0000-4000-8000-0000000000cp';

function makeActor(permissions: string[], extra: Partial<TokenPayload> & { actorKind?: 'agent' } = {}): TokenPayload {
  return {
    ...extra,
    userId: extra.userId ?? 'u-cp2',
    displayName: extra.displayName ?? 'CP2测试员',
    roles: extra.roles ?? [],
    permissions,
    departmentIds: extra.departmentIds ?? [],
    companyId: extra.companyId ?? COMPANY_ID,
    authorizationLoaded: true,
    ...(extra.actorKind ? { actorKind: extra.actorKind } : {}),
  } as TokenPayload;
}

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `cp2-${++seq}`, now: '2026-06-15T04:00:00Z', actorName: '测试员', actorId: 'u-cp2' };
  const s = createMistState(ctx, 'empty');
  s.members = [{ id: 'u-cp2', userId: 'u-cp2', name: '测试员', role: '销售', email: 'cp2@example.test' } as any];
  s.customers = [
    { id: 'c-ok', code: 'C-OK', name: 'Aurora Apparel AB', country: 'Sweden', city: 'Stockholm', currency: 'USD', creditLimit: 0, owner: '测试员', ownerId: 'u-cp2' } as any,
    { id: 'c-held', code: 'C-HLD', name: 'Frozen Buyer Ltd', country: 'UK', city: 'London', currency: 'USD', creditLimit: 0, owner: '测试员', ownerId: 'u-cp2' } as any,
    { id: 'c-arch', code: 'C-ARC', name: 'Archived Buyer Co', country: 'US', city: 'NYC', currency: 'USD', creditLimit: 0, owner: '测试员', ownerId: 'u-cp2' } as any,
  ];
  s.market.suppliers = [
    { id: 's-ok', code: 'S-OK', name: '绍兴精纺厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-svc', code: 'S-SVC', name: '迅捷货代服务商', type: '服务商', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-held', code: 'S-HLD', name: '冻结织布厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-paused', code: 'S-PAU', name: '暂停印染厂', type: '印染厂', country: '中国', defaultCurrency: 'CNY', status: 'paused', statusFrom: '2026-05-01', blockReason: '整改暂停', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c-ok', name: 'Aurora Apparel AB', category: 'Customer', customerId: 'c-ok', supplierId: '', status: 'active', aliases: [], fileIds: ['f-cust-archive'], screenings: [{ id: 'sc-cust-1', fileIds: ['f-cust-screen'] }] } as any,
    { id: 'rel-c-held', name: 'Frozen Buyer Ltd', category: 'Customer', customerId: 'c-held', supplierId: '', status: 'active', hold: { reason: '逾期冻结', at: '2026-06-01T00:00:00Z', actor: '财务' }, aliases: [] } as any,
    { id: 'rel-c-arch', name: 'Archived Buyer Co', category: 'Customer', customerId: 'c-arch', supplierId: '', status: 'archived', aliases: [] } as any,
    { id: 'rel-s-ok', name: '绍兴精纺厂', category: 'Supplier', customerId: '', supplierId: 's-ok', status: 'active', aliases: [] } as any,
    { id: 'rel-s-svc', name: '迅捷货代服务商', category: 'Supplier', customerId: '', supplierId: 's-svc', status: 'active', aliases: [] } as any,
    { id: 'rel-s-held', name: '冻结织布厂', category: 'Supplier', customerId: '', supplierId: 's-held', status: 'active', hold: { reason: '质量冻结', at: '2026-06-01T00:00:00Z', actor: '品控' }, aliases: [] } as any,
    {
      id: 'rel-dual',
      name: '双身份纺织集团',
      category: 'Customer',
      customerId: 'c-dual',
      supplierId: 's-dual',
      status: 'active',
      aliases: [],
      fileIds: ['f-dual-cust', 'f-dual-sup'],
      screenings: [
        { id: 'sc-dual-c', fileIds: ['f-dual-cust-sc'] },
        { id: 'sc-dual-s', fileIds: ['f-dual-sup-sc'] },
      ],
      supplierRelationSource: {
        customerFileIds: ['f-dual-cust'],
        customerScreeningIds: ['sc-dual-c'],
        relation: {
          fileIds: ['f-dual-sup'],
          screenings: [{ id: 'sc-dual-s', fileIds: ['f-dual-sup-sc'] }],
        },
      },
    } as any,
  ];
  return s;
}

describe('Wave CP2 Backend 0-DDL Hardening (CP2-01..CP2-10)', () => {
  it('CP2-01: lockAndValidateQuantityPlan blocks agent/platformOnly, enforces session revocation & fail-closed bounded orderLine cap', async () => {
    const plan = {
      version: 1 as const,
      orderId: 'ord-1',
      expectedUpdatedAt: '100',
      lines: [{ lineId: 'l-1', beforeQuantity: '100', unit: 'PCS', afterQuantity: '120' }],
    };
    await expect(
      lockAndValidateQuantityPlan({}, 'ord-1', plan, makeActor(['order:change_request:create'], { actorKind: 'agent' }), 'order:change_request:create'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      lockAndValidateQuantityPlan({}, 'ord-1', plan, makeActor(['order:change_request:create'], { platformOnly: true }), 'order:change_request:create'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const txRevoked: any = {
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-cp2',
          displayName: '测试员',
          status: 'active',
          deletedAt: null,
          metadata: { sessionsRevokedAt: '2026-06-15T00:00:00.000Z', credentialVersion: 'cv-2' },
          roles: [],
        })),
      },
      authSessionRevocation: { findUnique: vi.fn(async () => null) },
    };
    await expect(
      lockAndValidateQuantityPlan(
        txRevoked,
        'ord-1',
        plan,
        makeActor(['order:change_request:create'], { credentialIssuedAt: 1_700_000_000, credentialVersion: 'cv-1' }),
        'order:change_request:create',
      ),
    ).rejects.toMatchObject({ code: 'SESSION_REVOKED', statusCode: 401 });

    const txDeviceRevoked: any = {
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-cp2',
          displayName: '测试员',
          status: 'active',
          deletedAt: null,
          metadata: {},
          roles: [],
        })),
      },
      authSessionRevocation: { findUnique: vi.fn(async () => ({ expiresAt: new Date(Date.now() + 60_000) })) },
    };
    await expect(
      lockAndValidateQuantityPlan(
        txDeviceRevoked,
        'ord-1',
        plan,
        makeActor(['order:change_request:create'], { sessionId: 'sess-rev' }),
        'order:change_request:create',
      ),
    ).rejects.toMatchObject({ code: 'SESSION_REVOKED', statusCode: 401 });
  });

  it('CP2-02: developmentExpenseAccess blocks agent write, platformOnly, revoked session, and uses fresh=true on write while preserving assignee check', async () => {
    const baseTx = (revoked: boolean, meta: Record<string, unknown> = {}) => ({
      userAccount: {
        findFirst: vi.fn(async () => ({ id: 'u-cp2', displayName: '测试员', metadata: meta })),
        findUnique: vi.fn(async () => ({
          id: 'u-cp2',
          displayName: '测试员',
          status: 'active',
          deletedAt: null,
          metadata: meta,
          primaryDeptId: null,
          roles: [{ role: { id: 'role-super-admin', code: 'role-super-admin', companyId: COMPANY_ID, isSystem: true, isActive: true, deletedAt: null, permissions: [{ permission: { scope: '*' } }, { permission: { scope: 'products:write' } }, { permission: { scope: 'products:read' } }] } }],
        })),
      },
      companyMember: {
        findFirst: vi.fn(async () => ({ id: 'cm-1', companyId: COMPANY_ID, userId: 'u-cp2', status: 'active', company: { id: COMPANY_ID, status: 'active' } })),
        findUnique: vi.fn(async () => ({ id: 'cm-1', companyId: COMPANY_ID, userId: 'u-cp2', status: 'active', company: { id: COMPANY_ID, status: 'active' } })),
      },
      company: {
        findFirst: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })),
        findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })),
      },
      userRole: { findMany: vi.fn(async () => [{ roleId: 'role-super-admin', role: { id: 'role-super-admin', code: 'role-super-admin', companyId: COMPANY_ID, isSystem: true, isActive: true, deletedAt: null, permissions: [{ permission: { scope: '*' } }, { permission: { scope: 'products:write' } }, { permission: { scope: 'products:read' } }] } }]) },
      userDepartment: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      userPermission: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      userPermissionGrant: { findMany: vi.fn(async () => []) },
      authSessionRevocation: { findUnique: vi.fn(async () => (revoked ? { expiresAt: new Date(Date.now() + 60_000) } : null)) },
      developmentCase: { findFirst: vi.fn(async () => ({ id: 'dev-1', customerRelationId: 'rel-1' })) },
      relation: { findFirst: vi.fn(async () => ({ id: 'rel-1', ownerId: 'u-cp2', salesRepIds: ['u-cp2'] })) },
      teamMember: { findMany: vi.fn(async () => []) },
      teamDataGrant: { findMany: vi.fn(async () => []) },
    });

    await expect(
      assertDevelopmentExpenseAccess(baseTx(false), makeActor(['products:write'], { actorKind: 'agent' }), 'dev-1', 'write'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(
      assertDevelopmentExpenseAccess(baseTx(false), makeActor(['products:read'], { platformOnly: true }), 'dev-1', 'read'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(
      assertDevelopmentExpenseAccess(baseTx(true), makeActor(['products:write'], { sessionId: 'sess-1' }), 'dev-1', 'write'),
    ).rejects.toMatchObject({ code: 'SESSION_REVOKED', statusCode: 401 });
    await expect(
      assertDevelopmentFinanceWriteAccess(baseTx(false), makeActor(['invoices:read', 'invoices:write'], { actorKind: 'agent' }), 'dev-1'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(
      assertDevelopmentFinanceWriteAccess(
        baseTx(false, { credentialVersion: 'v2' }),
        makeActor(['invoices:read', 'invoices:write'], { credentialVersion: 'v1' }),
        'dev-1',
      ),
    ).rejects.toMatchObject({ code: 'SESSION_REVOKED', statusCode: 401 });

    // Assignee target check skips caller revocation even if target user metadata carries credentialVersion
    const assigneeTx = baseTx(false, { credentialVersion: 'target-v9' });
    const assigneeUser = await assertDevelopmentExpenseAssignee(
      assigneeTx,
      makeActor(['products:write'], { userId: 'u-cp2' }),
      'dev-1',
      'u-cp2',
    );
    expect(assigneeUser.id).toBe('u-cp2');
  });

  it('CP2-03: claimVisibility blocks platformOnly (403), revoked sessions (401), and surfaces teamDataGrant faults as 503', async () => {
    const visPlatform = createClaimVisibility({}, makeActor(['aftersales:read'], { platformOnly: true }));
    await expect(visPlatform.caseScopeWhere()).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    const prismaRevoked: any = {
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-cp2',
          displayName: '测试员',
          status: 'active',
          deletedAt: null,
          metadata: { credentialVersion: 'v2' },
          roles: [],
        })),
      },
      authSessionRevocation: { findUnique: vi.fn(async () => null) },
    };
    const visRevoked = createClaimVisibility(prismaRevoked, makeActor(['aftersales:read'], { credentialVersion: 'v1' }));
    await expect(visRevoked.caseScopeWhere()).rejects.toMatchObject({ code: 'SESSION_REVOKED', statusCode: 401 });

    const prismaGrantFault: any = {
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-sales',
          displayName: '业务员',
          status: 'active',
          deletedAt: null,
          metadata: {},
          primaryDeptId: 'dept-1',
          roles: [{ role: { id: 'r-sales', code: 'sales', companyId: COMPANY_ID, isSystem: true, permissions: [{ permission: { scope: 'aftersales:read' } }] } }],
        })),
      },
      companyMember: {
        findFirst: vi.fn(async () => ({ id: 'cm-1', companyId: COMPANY_ID, userId: 'u-sales', status: 'active', company: { id: COMPANY_ID, status: 'active' } })),
        findUnique: vi.fn(async () => ({ id: 'cm-1', companyId: COMPANY_ID, userId: 'u-sales', status: 'active', company: { id: COMPANY_ID, status: 'active' } })),
      },
      company: {
        findFirst: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })),
        findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })),
      },
      userRole: { findMany: vi.fn(async () => [{ roleId: 'r-sales', role: { id: 'r-sales', code: 'sales', companyId: COMPANY_ID, isSystem: true, permissions: [{ permission: { scope: 'aftersales:read' } }] } }]) },
      userDepartment: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      userPermission: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      userPermissionGrant: { findMany: vi.fn(async () => []) },
      relation: { findMany: vi.fn(async () => []) },
      teamMember: { findMany: vi.fn(async () => [{ teamId: 't-1', team: { id: 't-1', name: 'A组', status: 'active', deletedAt: null } }]) },
      teamDataGrant: { findMany: vi.fn(async () => { throw new Error('grant table down'); }) },
    };
    const visFault = createClaimVisibility(prismaGrantFault, makeActor(['aftersales:read'], { userId: 'u-sales' }));
    await expect(visFault.caseScopeWhere()).rejects.toMatchObject({ code: 'DEPENDENCY_CHECK_FAILED', statusCode: 503 });
  });

  it('CP2-04: filePrivacy protects pure & dual customer archive files under !relations:read and enforces suppliers:read on shared-mail procurement attachments', () => {
    const s = makeState();
    s.files = [
      { id: 'f-cust-archive', name: '客户资质.pdf', mime: 'application/pdf', size: 100 } as any,
      { id: 'f-cust-screen', name: '客户筛查.pdf', mime: 'application/pdf', size: 101 } as any,
      { id: 'f-dual-cust', name: '双身份客户附件.pdf', mime: 'application/pdf', size: 102 } as any,
      { id: 'f-dual-cust-sc', name: '双身份客户筛查.pdf', mime: 'application/pdf', size: 103 } as any,
      { id: 'f-dual-sup', name: '双身份供应商附件.pdf', mime: 'application/pdf', size: 104 } as any,
      { id: 'f-dual-sup-sc', name: '双身份供应商筛查.pdf', mime: 'application/pdf', size: 106 } as any,
      { id: 'f-mail-po', name: '采购合同确认单.pdf', mime: 'application/pdf', size: 105 } as any,
    ];
    s.email.accounts = [{ id: 'acc-shared', kind: 'shared', ownerId: '', email: 'shared@example.test' } as any];
    s.email.messages = [
      {
        id: 'm-1',
        accountId: 'acc-shared',
        subject: '采购合同交期确认',
        body: '附采购合同交期与数量明细',
        attachments: [{ id: 'att-1', name: '采购合同确认单.pdf', fileId: 'f-mail-po' }],
      } as any,
    ];

    const custFiles = customerArchiveFileIds(s);
    expect(custFiles.has('f-cust-archive')).toBe(true);
    expect(custFiles.has('f-cust-screen')).toBe(true);
    expect(custFiles.has('f-dual-cust')).toBe(true);
    expect(custFiles.has('f-dual-cust-sc')).toBe(true);
    expect(custFiles.has('f-dual-sup')).toBe(false);
    expect(sensitiveOriginalFileIds(s).has('f-cust-archive')).toBe(true);

    const supOnlyActor = makeActor(['suppliers:read', 'procurement:write']);
    const deniedSupOnly = restrictedSensitiveFiles(s, supOnlyActor);
    expect(deniedSupOnly.has('f-cust-archive')).toBe(true);
    expect(deniedSupOnly.has('f-cust-screen')).toBe(true);
    expect(deniedSupOnly.has('f-dual-cust')).toBe(true);
    expect(deniedSupOnly.has('f-dual-sup')).toBe(false);
    expect(deniedSupOnly.has('f-mail-po')).toBe(false);

    const procNoSupActor = makeActor(['relations:read', 'procurement:write']);
    const deniedProcNoSup = restrictedSensitiveFiles(s, procNoSupActor);
    expect(deniedProcNoSup.has('f-cust-archive')).toBe(false);
    expect(deniedProcNoSup.has('f-mail-po')).toBe(true);
  });

  it('CP2-05: agentRead masks sample_request, quotation, shipping_terms, receipt_allocation, finance_reversal, shipment_document, and todo_task across missing scopes', () => {
    const s = makeState();
    s.bankAccounts = [{ id: 'ba-1', name: '中行主户', bank: 'BOC', accountNo: '6222089911223344', swift: 'BKCHCNBJ', currency: 'USD', active: true } as any];
    (s.market.suppliers[0] as any).bankAccounts = [{ id: 'sba-1', accountNo: '6214830011229988', swift: 'ICBKCNBJ', state: 'active' }];
    s.sampleRequests = [
      {
        id: 'sr-1', code: 'SR-1', customerId: 'c-ok', customer: 'Aurora Apparel AB', description: '给 Aurora Apparel AB 的 绍兴精纺厂 面料样',
        quantity: 2, unit: '米', recipient: 'Anna Lindqvist', address: 'Stockholm St 9', neededBy: '2026-07-01', note: 'Aurora Apparel AB 急件',
        state: 'open', requesterId: 'u-cp2', requester: '测试员', createdAt: '2026-06-15T00:00:00Z', shipments: [],
      },
    ];
    s.market.quotations = [
      {
        id: 'q-1', code: 'QT-2026-001', customerId: 'c-ok', customer: 'Aurora Apparel AB', currency: 'USD', status: 'draft',
        lines: [], documents: [{ id: 'qd-1', version: 2, fileId: 'f-q1', fileName: 'QT-2026-001-Aurora Apparel AB.pdf' }],
      } as any,
    ];
    s.fulfillment.shippingTerms = [
      { orderId: 'o-1', consignee: 'Aurora Apparel AB', partialAllowed: true, mode: 'sea', confirmedAt: '2026-06-10', evidence: 'Aurora Apparel AB 邮件确认 绍兴精纺厂 直发' },
    ];
    s.allocations = [
      { id: 'al-1', receiptId: 'rc-1', invoiceId: 'inv-1', amount: 1000, currency: 'USD', createdAt: '2026-06-10', actor: '财务', payerBasis: 'Aurora Apparel AB 汇入 6222089911223344' },
    ];
    s.financeReversals = [
      { id: 'rev-1', kind: 'allocation', targetId: 'al-1', amount: 1000, currency: 'USD', reason: 'Aurora Apparel AB 冲正 账号 6222089911223344', at: '2026-06-11', actor: '财务' },
    ];
    s.fulfillment.documents = [
      {
        id: 'doc-1', shipmentId: 'sh-1', orderId: 'o-1', type: 'CI', number: 'CI-001', version: 1, title: 'Aurora Apparel AB 发票',
        status: 'issued', createdAt: '2026-06-12', fileIds: ['f-bank-ci'],
        content: 'Remit to Aurora Apparel AB account 6222089911223344 SWIFT BKCHCNBJ (sup ref 6214830011229988 ICBKCNBJ)',
        generated: [{
          id: 'g-1', kind: 'CI', number: 'CI-001', fileId: 'f-bank-ci', fileName: 'CI-001-Aurora Apparel AB.pdf',
          snapshot: { paragraphs: [{ title: '收款账户', text: '6222089911223344' }] },
        }],
      } as any,
    ];
    s.tasks = [
      {
        id: 'tk-1', title: '跟进 Aurora Apparel AB 与 绍兴精纺厂 账号 6222089911223344 毛利率 38%',
        note: '计税金额 50000 元，底价 22 USD', due: '2026-06-20', done: false, kind: 'order',
        target: { view: 'orders/detail', id: 'o-1' }, assigneeIds: ['u-cp2'],
      },
    ];

    const restrictedAgent = makeActor(
      ['products:read', 'quotations:read', 'shipments:read', 'customs:read', 'invoices:read', 'vouchers:read', 'orders:read'],
      { actorKind: 'agent' },
    );

    const sr = agentGet(s, restrictedAgent, 'sample_request', 'sr-1').data as any;
    expect(sr.customer).toBe('已隐藏');
    expect(sr.customerId).toBe('');
    expect(sr.recipient).toBe('已隐藏');
    expect(sr.address).toBe('已隐藏');
    expect(sr.description).not.toContain('Aurora Apparel AB');
    expect(sr.description).not.toContain('绍兴精纺厂');

    const qt = agentGet(s, restrictedAgent, 'quotation', 'q-1').data as any;
    expect(qt.customer).toBe('已隐藏');
    expect(qt.customerId).toBe('');
    expect(qt.documents[0].fileName).toBe('QT-2026-001-v2.pdf');

    const st = agentGet(s, restrictedAgent, 'shipping_terms', 'o-1').data as any;
    expect(st.consignee).toBe('已隐藏');
    expect(st.evidence).not.toContain('Aurora Apparel AB');
    expect(st.evidence).not.toContain('绍兴精纺厂');

    const al = agentGet(s, restrictedAgent, 'receipt_allocation', 'al-1').data as any;
    expect(al.payerBasis).not.toContain('Aurora Apparel AB');
    expect(al.payerBasis).not.toContain('6222089911223344');

    const rv = agentGet(s, restrictedAgent, 'finance_reversal', 'rev-1').data as any;
    expect(rv.reason).not.toContain('Aurora Apparel AB');
    expect(rv.reason).not.toContain('6222089911223344');

    const doc = agentGet(s, restrictedAgent, 'shipment_document', 'doc-1').data as any;
    expect(doc.content).not.toContain('6222089911223344');
    expect(doc.content).not.toContain('BKCHCNBJ');
    expect(doc.content).not.toContain('Aurora Apparel AB');
    expect(doc.generated[0].fileId).toBe('');
    expect(doc.generated[0].fileName).toBe('CI-001.pdf');

    const tk = agentGet(s, restrictedAgent, 'todo_task', 'tk-1').data as any;
    expect(tk.title).not.toContain('Aurora Apparel AB');
    expect(tk.title).not.toContain('绍兴精纺厂');
    expect(tk.title).not.toContain('6222089911223344');
    expect(tk.note).not.toContain('50000');

    // Exemption (incl. red-team B-2): human customs clerk without vouchers:read STILL retains CI fileId & company receiving bank, while supplier bank remains masked!
    const humanCustomsClerk = makeActor(['customs:read', 'relations:read', 'suppliers:read']);
    const docCustomsHuman = agentGet(s, humanCustomsClerk, 'shipment_document', 'doc-1').data as any;
    expect(docCustomsHuman.content).toContain('6222089911223344');
    expect(docCustomsHuman.content).toContain('BKCHCNBJ');
    expect(docCustomsHuman.content).not.toContain('6214830011229988');
    expect(docCustomsHuman.content).not.toContain('ICBKCNBJ');
    expect(docCustomsHuman.generated[0].fileId).toBe('f-bank-ci');

    const humanFin = makeActor(['customs:read', 'relations:read', 'suppliers:read', 'vouchers:read']);
    const docHuman = agentGet(s, humanFin, 'shipment_document', 'doc-1').data as any;
    expect(docHuman.content).toContain('6222089911223344');
    expect(docHuman.generated[0].fileId).toBe('f-bank-ci');
  });

  it('CP2-06: agentAuditRead gates supplier commands under !suppliers:read; mail/intelligence blocks agent (403) and redacts counterparties + persisted=false on shared mail', async () => {
    const noSupActor = makeActor(['products:read', 'procurement:read']);
    const withSupActor = makeActor(['products:read', 'procurement:read', 'suppliers:read']);
    const perm = () => 'products:write';
    for (const cmdType of [
      'rfq.create',
      'sourcing.purchase.transfer',
      'development.trimTask.save',
      'development.reference.dispatch',
      'development.reference.return',
      'development.incoming.dispatch',
      'development.incoming.return',
      'development.notice.generate',
    ]) {
      expect(readableCommand({ type: cmdType, payload: {} }, noSupActor, perm)).toBe(false);
      expect(readableCommand({ type: cmdType, payload: {} }, withSupActor, perm)).toBe(true);
    }
    // Global fabricCost standard/snapshot without supplierId stays readable to pricing actors without suppliers:read; supplier-bound standard requires suppliers:read
    const pricingNoSupActor = makeActor(['pricing:read', 'pricing:write', 'pricing:admin']);
    expect(readableCommand({ type: 'platform.fabricCost.standard.save', payload: { input: { supplierName: '通用标准' } } }, pricingNoSupActor, () => 'pricing:admin')).toBe(true);
    expect(readableCommand({ type: 'platform.fabricCost.standard.save', payload: { input: { supplierId: 's-ok' } } }, pricingNoSupActor, () => 'pricing:admin')).toBe(false);
    expect(readableCommand({ type: 'platform.fabricCost.snapshot.save', payload: { standardId: 'std-1', input: {} } }, pricingNoSupActor, () => 'pricing:write')).toBe(true);

    const s = makeState();
    s.email.accounts = [{ id: 'acc-s', kind: 'shared', ownerId: '', email: 'sales@example.test' } as any];
    s.email.messages = [
      {
        id: 'msg-1',
        accountId: 'acc-s',
        folder: 'inbox',
        source: 'imap',
        subject: 'Aurora Apparel AB 询价 绍兴精纺厂',
        body: '客户 Aurora Apparel AB 要求 绍兴精纺厂 报价',
        attachments: [],
      } as any,
    ];
    const repo: any = {
      getForAssistant: vi.fn(async (a: TokenPayload) => ({
        actor: a,
        workspace: { id: 'ws-1', ownerId: a.userId, companyId: COMPANY_ID, state: s, access: { members: [a.userId] } },
      })),
      executeMail: vi.fn(async () => ({ workspace: { id: 'ws-1', state: s } })),
    };

    await expect(
      analyzeEmail(repo, makeActor(['emails:read', 'emails:write'], { actorKind: 'agent' }), 'ws-1', 'msg-1', { consent: true }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });

    let capturedPrompt = '';
    const res = await analyzeEmail(
      repo,
      makeActor(['ai:chat', 'emails:read', 'emails:write', 'pricing:read', 'procurement:write']),
      'ws-1',
      'msg-1',
      { consent: true },
      undefined,
      {
        complete: async (req) => {
          capturedPrompt = req.messages.map(m => m.content).join('\n');
          return JSON.stringify({
            category: '询价',
            summary: '已隐藏 询价摘要',
            fields: [],
            warnings: [],
          });
        },
      },
    );
    expect(capturedPrompt).not.toContain('Aurora Apparel AB');
    expect(capturedPrompt).not.toContain('绍兴精纺厂');
    expect(res.persisted).toBe(false);
    expect(repo.executeMail).not.toHaveBeenCalled();

    // Red-team B-1: even when projected workspace state has already stripped customers/suppliers, pre-extracted hiddenPartyHints still redact shared mail
    const strippedState = makeState();
    strippedState.customers = [];
    strippedState.market.suppliers = [];
    strippedState.market.relations = [];
    strippedState.email.accounts = s.email.accounts;
    strippedState.email.messages = s.email.messages;
    const strippedRepo: any = {
      getForAssistant: vi.fn(async (a: TokenPayload) => ({
        actor: a,
        workspace: { id: 'ws-1', ownerId: a.userId, companyId: COMPANY_ID, state: strippedState, access: { members: [a.userId] } },
        hiddenPartyHints: { customerNames: ['Aurora Apparel AB'], supplierNames: ['绍兴精纺厂'] },
      })),
      executeMail: vi.fn(async () => ({ workspace: { id: 'ws-1', state: strippedState } })),
    };
    let strippedPrompt = '';
    const strippedRes = await analyzeEmail(
      strippedRepo,
      makeActor(['ai:chat', 'emails:read', 'emails:write', 'pricing:read', 'procurement:write']),
      'ws-1',
      'msg-1',
      { consent: true },
      undefined,
      {
        complete: async (req) => {
          strippedPrompt = req.messages.map(m => m.content).join('\n');
          return JSON.stringify({ category: '询价', summary: 'Aurora Apparel AB 与 绍兴精纺厂 摘要', fields: [], warnings: [] });
        },
      },
    );
    expect(strippedPrompt).not.toContain('Aurora Apparel AB');
    expect(strippedPrompt).not.toContain('绍兴精纺厂');
    const strippedSummary = strippedRes.workspace.state.email.messages.find((m: any) => m.id === 'msg-1')?.analysis?.summary || '';
    expect(strippedSummary).not.toContain('Aurora Apparel AB');
    expect(strippedSummary).not.toContain('绍兴精纺厂');
    expect(strippedRes.persisted).toBe(false);
  });

  it('CP2-07 & CP2-08: development/fabric/fabricCost snapshot/crm.opportunity block held/archived/service/archived-product while preserving exemptions', () => {
    const s = makeState();
    const ctx: MistContext = { id: () => `id-${Math.random().toString(36).slice(2, 8)}`, now: '2026-06-15T04:00:00Z', actorName: '测试员', actorId: 'u-cp2', can: () => true };

    // CP2-07a: development.submit blocks archived customer while allowing held customer R&D; development.charge.add blocks held customer
    expect(() =>
      applyMistCommand(s, {
        type: 'development.submit',
        payload: {
          values: {
            domain: 'garment', initiator: 'customer', requestType: 'replicate', kind: 'new', name: '秋季风衣', style: 'ST-1', category: '外套',
            customer: 'Archived Buyer Co', customerId: 'c-arch', factories: ['s-ok'], due: '2026-07-01', goal: '打样', fabric: '全棉',
          },
          fileIds: [],
        },
      } as any, ctx),
    ).toThrow(/已停用/);
    const heldDevOut = applyMistCommand(s, {
      type: 'development.submit',
      payload: {
        values: {
          domain: 'garment', initiator: 'customer', requestType: 'replicate', kind: 'new', name: '冻结客户研发展', style: 'ST-2', category: '外套',
          customer: 'Frozen Buyer Ltd', customerId: 'c-held', factories: ['s-ok'], due: '2026-07-01', goal: '打样', fabric: '全棉',
        },
        fileIds: [],
      },
    } as any, ctx);
    const heldDevId = String((heldDevOut.result as { devId: string }).devId);
    expect(() =>
      applyMistCommand(heldDevOut.state, {
        type: 'development.charge.add',
        payload: { devId: heldDevId, kind: 'fee', label: '打样费', amount: 100, currency: 'USD', note: '' },
      } as any, ctx),
    ).toThrow(/冻结/);

    // CP2-07b: fabric.answer rejects service supplier & archived product
    const fabricOut = applyMistCommand(s, {
      type: 'fabric.create',
      payload: { name: '斜纹布', request: '240g', ownerId: 'u-cp2', due: '2026-07-01' },
    } as any, ctx);
    const sFab = fabricOut.state;
    const fId = String((fabricOut.result as { id: string }).id);
    sFab.market.products.push({ id: 'p-arch', sku: 'FAB-ARC', name: '旧斜纹', category: '面料', status: 'archived' } as any);
    expect(() =>
      applyMistCommand(sFab, {
        type: 'fabric.answer',
        payload: {
          id: fId,
          answer: '候选',
          candidates: [{ supplierId: 's-svc', article: 'A-1', price: '18', currency: 'CNY' }],
        },
      } as any, ctx),
    ).toThrow(/服务商不能作为生产供应商/);
    expect(() =>
      applyMistCommand(sFab, {
        type: 'fabric.answer',
        payload: {
          id: fId,
          answer: '候选',
          candidates: [{ supplierId: 's-ok', productId: 'p-arch', article: 'A-2', price: '18', currency: 'CNY' }],
        },
      } as any, ctx),
    ).toThrow(/已停用/);

    // CP2-08a + red-team B-5: platform.fabricCost.snapshot.save blocks held/paused/service bound supplier (even when supplier.status is omitted!) with hideName when !suppliers:read
    sFab.market.suppliers.push({ id: 's-svc-nostatus', code: 'S-SVC2', name: '无状态服务商', type: '服务商', country: '中国', defaultCurrency: 'CNY', contacts: [] } as any);
    sFab.platform.fabricCostStandards = [
      { id: 'std-held', supplierId: 's-held', supplierName: '冻结织布厂', version: 1, active: true, effectiveFrom: '2026-01-01', seriesAddons: [], finishAddons: [] } as any,
      { id: 'std-svc-nostatus', supplierId: 's-svc-nostatus', supplierName: '无状态服务商', version: 1, active: true, effectiveFrom: '2026-01-01', seriesAddons: [], finishAddons: [] } as any,
    ];
    const noSupCtx: MistContext = { ...ctx, can: (scope: string) => scope !== 'suppliers:read' };
    try {
      applyMistCommand(sFab, {
        type: 'platform.fabricCost.snapshot.save',
        payload: { standardId: 'std-held', input: { compositions: [] } },
      } as any, noSupCtx);
      throw new Error('should have thrown');
    } catch (err: any) {
      expect(err.message).toMatch(/冻结/);
      expect(err.message).not.toContain('冻结织布厂');
    }
    expect(() =>
      applyMistCommand(sFab, {
        type: 'platform.fabricCost.snapshot.save',
        payload: { standardId: 'std-svc-nostatus', input: { compositions: [] } },
      } as any, ctx),
    ).toThrow(/服务商不能作为生产供应商/);

    // CP2-08b: crm.opportunity.save blocks archived customer while preserving pre-sale opportunity tracking on held customer (and stage->won remains blocked on held)
    expect(() =>
      applyMistCommand(sFab, {
        type: 'crm.opportunity.save',
        payload: {
          input: { customerId: 'c-arch', title: '归档客户商机', domain: 'garment', amount: '50000', currency: 'USD', expectedDate: '2026-08-01', ownerId: 'u-cp2' },
        },
      } as any, ctx),
    ).toThrow(/已停用/);
    const heldOppOut = applyMistCommand(sFab, {
      type: 'crm.opportunity.save',
      payload: {
        input: { customerId: 'c-held', title: '冻结客户意向', domain: 'garment', amount: '50000', currency: 'USD', expectedDate: '2026-08-01', ownerId: 'u-cp2' },
      },
    } as any, ctx);
    expect((heldOppOut.result as { id: string }).id).toBeTruthy();
    expect(() =>
      applyMistCommand(heldOppOut.state, {
        type: 'crm.opportunity.stage',
        payload: { id: (heldOppOut.result as { id: string }).id, stage: 'won', note: '成交' },
      } as any, ctx),
    ).toThrow(/冻结/);

    sFab.crm.opportunities.push({
      id: 'opp-old', customerId: 'c-held', title: '存量商机', domain: 'garment', stage: 'intent', amount: '10000', currency: 'USD',
      expectedDate: '2026-08-01', owner: '测试员', ownerId: 'u-cp2', note: '', lossReason: '', devIds: [], quotationIds: [], orderIds: [],
      history: [], createdAt: ctx.now, updatedAt: ctx.now,
    });
    const edited = applyMistCommand(sFab, {
      type: 'crm.opportunity.save',
      payload: {
        id: 'opp-old',
        input: { customerId: 'c-held', title: '存量商机-更新', domain: 'garment', amount: '12000', currency: 'USD', expectedDate: '2026-08-01', ownerId: 'u-cp2' },
      },
    } as any, ctx).result as { id: string };
    expect(edited.id).toBe('opp-old');
  });

  it('CP2-09: teamShareService / relationServiceV2 / crmService fail-closed 503 on cap overflow & chunk by 200', async () => {
    // teamShareService.getEntityTeamShares overflow -> 503
    const tsPrisma: any = {
      teamDataGrant: { findMany: vi.fn(async () => Array.from({ length: 2001 }, (_, i) => ({ id: `g-${i}`, teamId: 't-1', permission: 'read', grantedBy: 'u-1', grantedAt: new Date() }))) },
    };
    await expect(createTeamShareService(tsPrisma).getEntityTeamShares('relation', 'rel-1')).rejects.toMatchObject({
      code: 'AUTHORIZATION_UNAVAILABLE',
      statusCode: 503,
    });

    // relationServiceV2.getSalesFunnel fallback overflow -> AUTHORIZATION_UNAVAILABLE
    const relPrisma: any = {
      relation: {
        findMany: vi.fn(async () => Array.from({ length: 20001 }, () => ({ stage: 'Lead' }))),
      },
    };
    const relSvc = createRelationServiceV2(relPrisma);
    const funnel = await relSvc.getSalesFunnel(makeActor(['relations:read', '*']), { category: 'Customer' });
    expect(funnel.ok).toBe(false);
    expect(funnel.error?.code).toBe('AUTHORIZATION_UNAVAILABLE');

    // crmService.listOverdueFollowUps overflow -> 503
    const crmPrisma: any = {
      followUpRecord: { findMany: vi.fn(async () => Array.from({ length: 501 }, (_, i) => ({ id: `fu-${i}` }))) },
    };
    await expect(createCrmService(crmPrisma).listOverdueFollowUps()).rejects.toMatchObject({
      code: 'AUTHORIZATION_UNAVAILABLE',
      statusCode: 503,
    });
  });

  it('CP2-10: dev version gate, fabric seal eligibility, MOQ basis/validation, and exceptionService fail-closed 503 on cap overflow', async () => {
    // developmentVersionGate readDevelopmentVersionDecisions chunking + overflow 503
    const devDb: any = {
      developmentSampleQualityReview: { findMany: vi.fn(async () => Array.from({ length: 2001 }, (_, i) => ({ id: `r-${i}`, sampleVersionId: 'v-1' }))) },
      developmentVersionConfirmation: { findMany: vi.fn(async () => []) },
    };
    await expect(readDevelopmentVersionDecisions(devDb, 'case-1', ['v-1'])).rejects.toMatchObject({
      code: 'AUTHORIZATION_UNAVAILABLE',
      statusCode: 503,
    });

    // assertDevelopmentQualitySourceCurrent physicalItems overflow 503
    const qcTx: any = {
      sampleBatch: { findFirst: vi.fn(async () => ({ id: 'b-1', developmentCaseId: 'c-1', returnedAt: 1000 })) },
      developmentCase: { findFirst: vi.fn(async () => ({ id: 'c-1' })) },
      sampleCardItem: { findMany: vi.fn(async () => Array.from({ length: 501 }, (_, i) => ({ id: `sci-${i}` }))) },
    };
    await expect(assertDevelopmentQualitySourceCurrent(qcTx, { sampleBatchId: 'b-1', developmentCaseId: 'c-1' })).rejects.toMatchObject({
      code: 'AUTHORIZATION_UNAVAILABLE',
      statusCode: 503,
    });

    // assertFabricSealEligible links overflow 503
    const sealDb: any = {
      sealSampleBatch: { findMany: vi.fn(async () => Array.from({ length: 501 }, (_, i) => ({ id: `l-${i}`, sampleBatchId: `b-${i}` }))) },
    };
    await expect(assertFabricSealEligible(sealDb, { id: 'seal-1', developmentCaseId: 'c-1' })).rejects.toMatchObject({
      code: 'AUTHORIZATION_UNAVAILABLE',
      statusCode: 503,
    });

    // moqValidationService cancelPendingMoqExemptionIfAny overflow 503
    const moqDb: any = {
      $transaction: async (fn: any) => fn(moqDb),
      approvalRequest: { findMany: vi.fn(async () => Array.from({ length: 201 }, (_, i) => ({ id: `ap-${i}`, payload: { reason: 'qty_change_below_moq' } }))) },
    };
    const moqSvc = createMoqValidationService({
      prisma: moqDb,
      configService: {} as any,
      resolutionService: {} as any,
    });
    await expect(moqSvc.cancelPendingMoqExemptionIfAny('ord-1')).rejects.toMatchObject({
      code: 'MOQ_SOURCE_UNAVAILABLE',
      statusCode: 503,
    });

    // findCurrentMoqApproval overflow 503
    const basisDb: any = {
      company: { count: vi.fn(async () => 0) },
      approvalRequest: { findMany: vi.fn(async () => Array.from({ length: 201 }, (_, i) => ({ id: `ap-${i}` }))) },
    };
    await expect(findCurrentMoqApproval(basisDb, 'Order', 'ord-1', { lines: [], basisHash: 'h' })).rejects.toMatchObject({
      code: 'MOQ_SOURCE_UNAVAILABLE',
      statusCode: 503,
    });

    // exceptionService.hasActiveException overflow 503
    const excDb: any = {
      dr013ExceptionRequest: { findMany: vi.fn(async () => Array.from({ length: 501 }, (_, i) => ({ id: `exc-${i}`, status: 'ReviewerApproved' }))) },
    };
    await expect(
      createExceptionService({ prisma: excDb }).hasActiveException({ targetType: 'Order', targetId: 'ord-1', action: 'confirm' }),
    ).rejects.toMatchObject({
      code: 'AUTHORIZATION_UNAVAILABLE',
      statusCode: 503,
    });
  });
});
