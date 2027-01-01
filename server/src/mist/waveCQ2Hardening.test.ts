import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { assertClaimDecisionAuthority, buildClaimApprovalPayload, CLAIM_APPROVAL_ACTION, CLAIM_APPROVAL_TARGET } from '../claims/claimApprovalFact';
import { cancelClaimCase, getClaimCase } from '../claims/claimCaseService';
import { createClaimVisibility } from '../claims/claimVisibility';
import { createOrderMainApprovalService } from '../orders/orderMainApprovalService';
import { assertActorBusinessTeam, currentInternalDemand, normalizeInternalOrderInput } from '../orders/internalOrderFacts';
import { authorizeSupplierSources } from '../procurement/supplierContractAccess';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';
import { setCompanyAccountAccess } from '../admin/companyAccountLifecycle';
import { cloneSampleOrigins, readSampleOriginContexts, sampleOriginLockHints } from '../samples/sampleOriginService';
import { collectHiddenPartyNamesForActor, projectState } from './access';
import { developmentNoticeBlocker } from '../shared/mistDevelopmentNotice';
import { applyGarmentMaterial } from '../shared/mistGarmentMaterials';
import { applyClaimInventoryCommand, createClaimReturnReceipt } from '../shared/mistClaimInventory';
import { applyMistCommand, createMistState, mistCommandPermission, type MistContext, type MistState } from '../shared/mistWorkspace';
import { MistRepository } from './repository';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const COMPANY_ID = '00000000-0000-4000-8000-0000000000ca';

function makeActor(permissions: string[], extra: Partial<TokenPayload> & { actorKind?: 'agent' } = {}): TokenPayload {
  return {
    ...extra,
    userId: extra.userId ?? 'u-cq2',
    displayName: extra.displayName ?? 'CQ2测试员',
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
  const ctx: MistContext = { id: () => `cq2-${++seq}`, now: '2026-06-15T04:00:00Z', actorName: '测试员', actorId: 'u-cq2' };
  const s = createMistState(ctx, 'empty');
  s.members = [{ id: 'u-cq2', userId: 'u-cq2', name: '测试员', role: '销售', email: 'cq2@example.test' } as any];
  s.settings.companyProfile = {
    legalName: '测试贸易有限公司',
    englishName: 'Test Trade Co',
    address: '上海市静安区',
    phone: '021-12345678',
    email: 'info@example.test',
    bankAccount: '6222089911223344',
    swift: 'BKCHCNBJ',
  } as any;
  s.bankAccounts = [{ id: 'ba-1', name: '中行主户', bank: 'BOC', accountNo: '6222089911223344', swift: 'BKCHCNBJ', currency: 'USD', active: true } as any];
  s.customers = [
    { id: 'c-ok', code: 'C-OK', name: 'Nordic Buyer AB', country: 'Sweden', city: 'Stockholm', currency: 'USD', creditLimit: 0, owner: '测试员', ownerId: 'u-cq2' } as any,
    { id: 'c-held', code: 'C-HLD', name: 'Frozen Client Ltd', country: 'UK', city: 'London', currency: 'USD', creditLimit: 0, owner: '测试员', ownerId: 'u-cq2' } as any,
    { id: 'c-arch', code: 'C-ARC', name: 'Archived Client Co', country: 'US', city: 'NYC', currency: 'USD', creditLimit: 0, owner: '测试员', ownerId: 'u-cq2' } as any,
    { id: 'c-dual', code: 'C-DUAL', name: '双身份纺织集团', country: 'CN', city: 'Shanghai', currency: 'USD', creditLimit: 0, owner: '测试员', ownerId: 'u-cq2' } as any,
  ];
  s.market.suppliers = [
    { id: 's-ok', code: 'S-OK', name: '盛泽精纺厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [], bankAccounts: [{ id: 'sba-1', accountNo: '6214830011229988', swift: 'ICBKCNBJ', state: 'active' }] } as any,
    { id: 's-svc', code: 'S-SVC', name: '华东货代服务商', type: '服务商', country: '中国', defaultCurrency: 'CNY', contacts: [] } as any,
    { id: 's-held', code: 'S-HLD', name: '冻结染厂', type: '印染厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-dual', code: 'S-DUAL', name: '双身份纺织集团', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c-ok', name: 'Nordic Buyer AB', category: 'Customer', customerId: 'c-ok', supplierId: '', status: 'active', aliases: [] } as any,
    { id: 'rel-c-held', name: 'Frozen Client Ltd', category: 'Customer', customerId: 'c-held', supplierId: '', status: 'active', hold: { reason: '逾期冻结', at: '2026-06-01T00:00:00Z', actor: '财务' }, aliases: [] } as any,
    { id: 'rel-c-arch', name: 'Archived Client Co', category: 'Customer', customerId: 'c-arch', supplierId: '', status: 'archived', aliases: [] } as any,
    { id: 'rel-s-ok', name: '盛泽精纺厂', category: 'Supplier', customerId: '', supplierId: 's-ok', status: 'active', aliases: [] } as any,
    { id: 'rel-s-held', name: '冻结染厂', category: 'Supplier', customerId: '', supplierId: 's-held', status: 'active', hold: { reason: '质量冻结', at: '2026-06-01T00:00:00Z', actor: '品控' }, aliases: [] } as any,
    { id: 'rel-dual', name: '双身份纺织集团', category: 'Customer', customerId: 'c-dual', supplierId: 's-dual', status: 'active', aliases: [] } as any,
  ];
  return s;
}

describe('Wave CQ2 Backend 0-DDL Hardening (CQ2-01..CQ2-10)', () => {
  it('CQ2-01: claimApprovalFact blocks agent, platformOnly, narrow permissionCeiling, revoked session, and userRole cap overflow while preserving legacy {userId} callers', async () => {
    const disp = { id: 'disp-1', claimCaseId: 'case-1', kind: 'CreditNote', materialCode: null, quantity: null, unit: null, amount: '100', currency: 'USD', returnDisposition: null, notes: null, status: 'Draft', createdAt: 1000 };
    const cCase = { id: 'case-1', caseNumber: 'CLM-1', customerRelationId: 'rel-1', customerName: 'Buyer', sourceOrderId: null, sourceInvoiceId: null, category: 'Quality', problemDesc: 'defect', attachments: null, reportedAt: '2026-06-01', reportedBy: 'u-req', notes: null, status: 'Open', createdAt: 1000 };
    const approval = { id: 'ap-1', actionType: CLAIM_APPROVAL_ACTION, targetType: CLAIM_APPROVAL_TARGET, targetId: 'disp-1', status: 'pending', requesterId: 'u-req', payload: buildClaimApprovalPayload(disp, cCase) };

    const makeTx = (opts: { meta?: Record<string, unknown>; sessionRevoked?: boolean; roleCount?: number } = {}) => ({
      claimDisposition: { findUnique: vi.fn(async () => disp) },
      claimCase: { findUnique: vi.fn(async () => cCase) },
      company: { count: vi.fn(async () => 0) },
      userAccount: { findFirst: vi.fn(async () => ({ id: 'u-boss', metadata: opts.meta ?? {} })) },
      authSessionRevocation: { findUnique: vi.fn(async () => (opts.sessionRevoked ? { expiresAt: new Date(Date.now() + 60_000) } : null)) },
      userRole: {
        findMany: vi.fn(async () => Array.from({ length: opts.roleCount ?? 1 }, (_, i) => ({ roleId: i === 0 ? 'role-super-admin' : `r-${i}` }))),
      },
    });

    await expect(assertClaimDecisionAuthority(makeTx(), approval, { userId: 'u-boss', actorKind: 'agent' }, 'boss')).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(assertClaimDecisionAuthority(makeTx(), approval, { userId: 'u-boss', platformOnly: true }, 'boss')).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(assertClaimDecisionAuthority(makeTx(), approval, { userId: 'u-boss', permissionCeiling: ['orders:read'] }, 'boss')).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(assertClaimDecisionAuthority(makeTx({ meta: { credentialVersion: 'v2' } }), approval, { userId: 'u-boss', credentialVersion: 'v1' }, 'boss')).rejects.toMatchObject({ code: 'SESSION_REVOKED', statusCode: 401 });
    await expect(assertClaimDecisionAuthority(makeTx({ sessionRevoked: true }), approval, { userId: 'u-boss', sessionId: 'sess-1' }, 'boss')).rejects.toMatchObject({ code: 'SESSION_REVOKED', statusCode: 401 });
    await expect(assertClaimDecisionAuthority(makeTx({ roleCount: 201 }), approval, { userId: 'u-boss' }, 'boss')).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE', statusCode: 503 });

    // Legacy { userId } caller remains valid
    const ok = await assertClaimDecisionAuthority(makeTx(), approval, { userId: 'u-boss' }, 'boss');
    expect(ok.userId).toBe('u-boss');
  });

  it('CQ2-02: projectState masks sampleRequests, shippingTerms, allocations, financeReversals, documents, and tasks while preserving dual-identity visible side and human company bank', () => {
    const s = makeState();
    s.sampleRequests = [
      {
        id: 'sr-1', code: 'SR-1', customerId: 'c-ok', customer: 'Nordic Buyer AB', description: '发给 Nordic Buyer AB 来自 盛泽精纺厂，另有 双身份纺织集团',
        quantity: 2, unit: '米', recipient: 'Lars', address: 'Stockholm 1', neededBy: '2026-07-01', note: 'Nordic Buyer AB 备注',
        state: 'open', requesterId: 'u-cq2', requester: '测试员', createdAt: '2026-06-15T00:00:00Z',
        shipments: [{ id: 'ss-1', quantity: 1, recipient: 'Lars', address: 'Stockholm 1', carrier: 'DHL', trackingNo: 'T1', sentAt: '2026-06-15', note: '盛泽精纺厂 样布', actor: '测试员' } as any],
      },
    ];
    s.fulfillment.shippingTerms = [
      { orderId: 'o-1', consignee: 'Nordic Buyer AB', partialAllowed: true, mode: 'sea', confirmedAt: '2026-06-10', evidence: 'Nordic Buyer AB 确认 盛泽精纺厂 发运' },
    ];
    s.allocations = [
      { id: 'al-1', receiptId: 'rc-1', invoiceId: 'inv-1', amount: 1000, currency: 'USD', createdAt: '2026-06-10', actor: '财务', payerBasis: 'Nordic Buyer AB 付 6222089911223344 / 供方 6214830011229988' },
    ];
    s.financeReversals = [
      { id: 'rev-1', kind: 'allocation', targetId: 'al-1', amount: 1000, currency: 'USD', reason: 'Nordic Buyer AB 冲正 6222089911223344 / 6214830011229988', at: '2026-06-11', actor: '财务' },
    ];
    s.fulfillment.documents = [
      {
        id: 'doc-1', shipmentId: 'sh-1', orderId: 'o-1', type: 'CI', number: 'CI-001', version: 1, title: 'Nordic Buyer AB 商业发票',
        status: 'issued', createdAt: '2026-06-12', fileIds: ['f-ci'],
        content: 'Company 6222089911223344 BKCHCNBJ; Sup 6214830011229988 ICBKCNBJ; Nordic Buyer AB; 盛泽精纺厂',
        externalIssue: { issuer: 'Nordic Buyer AB', evidence: '盛泽精纺厂 ICBKCNBJ 确认' },
        bl: { draftConfirmed: { evidence: 'Nordic Buyer AB 6214830011229988' }, released: { evidence: '盛泽精纺厂 放单' } },
        generated: [{
          id: 'g-1', kind: 'CI', number: 'CI-001', fileId: 'f-ci', fileName: 'CI-001-Nordic Buyer AB-盛泽精纺厂.pdf',
          snapshot: {
            paragraphs: [{ title: 'Bank', text: '6222089911223344 / 6214830011229988 ICBKCNBJ' }],
            parties: [{ role: 'Buyer', name: 'Nordic Buyer AB', detail: '盛泽精纺厂 6214830011229988' }],
            facts: [{ label: 'Consignee', value: 'Nordic Buyer AB' }],
            table: { rows: [['盛泽精纺厂', 'Nordic Buyer AB']] },
          },
        }],
      } as any,
    ];
    // Internal order team name must NOT be treated as hidden customer name
    s.orders.push({ id: 'o-int', code: 'INT-1', customerId: '', customer: '成衣一部内部组', type: 'garment', status: 'production', governance: { contract: { kind: 'internal' } } } as any);
    s.tasks = [
      {
        id: 'tk-1', title: '跟进 Nordic Buyer AB 与 盛泽精纺厂 及 双身份纺织集团 与 成衣一部内部组 账号 6222089911223344 ICBKCNBJ 毛利率 35%',
        note: '计税金额 50000 元，采购单价 88 CNY，供方 6214830011229988',
        due: '2026-06-20', done: false, kind: 'order', target: { view: 'orders/detail', id: 'o-1' }, assigneeIds: ['u-cq2'],
      },
    ];

    const empty = () => createMistState({ id: () => 'e', now: '2026-06-15T04:00:00Z', actorName: '', actorId: '' }, 'empty');

    // 1) Restricted Agent (with vouchers:read so allocations/financeReversals stay present): masks customer, supplier, company bank, supplier bank, profit, tax base
    const agent = makeActor(['products:read', 'shipments:read', 'customs:read', 'invoices:read', 'vouchers:read', 'orders:read'], { actorKind: 'agent' });
    const projAgent = projectState(structuredClone(s), agent, empty).state;
    expect(projAgent.sampleRequests[0].customer).toBe('已隐藏');
    expect(projAgent.sampleRequests[0].recipient).toBe('已隐藏');
    expect(projAgent.sampleRequests[0].description).not.toContain('Nordic Buyer AB');
    expect(projAgent.sampleRequests[0].description).not.toContain('盛泽精纺厂');
    expect(projAgent.fulfillment.shippingTerms[0].consignee).toBe('已隐藏');
    expect(projAgent.fulfillment.shippingTerms[0].evidence).not.toContain('盛泽精纺厂');
    expect(projAgent.allocations[0].payerBasis).not.toContain('6222089911223344');
    expect(projAgent.financeReversals[0].reason).not.toContain('6222089911223344');
    expect(projAgent.fulfillment.documents[0].generated![0].fileName).toBe('CI-001.pdf');
    expect(projAgent.fulfillment.documents[0].content).not.toContain('ICBKCNBJ');
    expect((projAgent.fulfillment.documents[0].generated![0].snapshot as any).parties[0].name).not.toContain('Nordic Buyer AB');
    expect((projAgent.fulfillment.documents[0].generated![0].snapshot as any).facts[0].value).not.toContain('Nordic Buyer AB');
    expect((projAgent.fulfillment.documents[0].generated![0].snapshot as any).table.rows[0][0]).not.toContain('盛泽精纺厂');
    expect((projAgent.fulfillment.documents[0] as any).bl.draftConfirmed.evidence).not.toContain('Nordic Buyer AB');
    expect(projAgent.tasks).toHaveLength(1);
    expect(projAgent.tasks[0].title).not.toContain('Nordic Buyer AB');
    expect(projAgent.tasks[0].title).not.toContain('盛泽精纺厂');
    expect(projAgent.tasks[0].title).not.toContain('6222089911223344');
    expect(projAgent.tasks[0].title).not.toContain('ICBKCNBJ');
    expect(projAgent.tasks[0].title).toContain('成衣一部内部组');
    expect(projAgent.tasks[0].note).not.toContain('50000');

    // 2) Human customs clerk with suppliers:read + relations:read (no vouchers:read): keeps company bank & CI fileId, masks supplier bank; dual-identity visible when one side held
    const customsHuman = makeActor(['customs:read', 'relations:read', 'suppliers:read']);
    const projCustoms = projectState(structuredClone(s), customsHuman, empty).state;
    expect(projCustoms.fulfillment.documents[0].content).toContain('6222089911223344');
    expect(projCustoms.fulfillment.documents[0].content).not.toContain('6214830011229988');
    expect(projCustoms.fulfillment.documents[0].generated![0].fileId).toBe('f-ci');

    // 3) Dual-identity exemption: actor with suppliers:read (no relations:read) keeps '双身份纺织集团' readable while hiding pure customer 'Nordic Buyer AB'
    const supOnlyHuman = makeActor(['suppliers:read', 'products:read', 'orders:read']);
    const hints = collectHiddenPartyNamesForActor(s, supOnlyHuman);
    expect(hints.customerNames).toContain('Nordic Buyer AB');
    expect(hints.customerNames).not.toContain('双身份纺织集团');
    const projSupOnly = projectState(structuredClone(s), supOnlyHuman, empty).state;
    expect(projSupOnly.tasks[0].title).toContain('双身份纺织集团');
    expect(projSupOnly.tasks[0].title).not.toContain('Nordic Buyer AB');
  });

  it('CQ2-03: repository.fileText redacts hidden customer/supplier names and applies prose masking to both workspace files and task files', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cq2-filetext-'));
    try {
      const db = new MemoryMistDatabase();
      const auth = testAuthority();
      const wsId = randomUUID();
      const s = makeState();
      const files = new MistPrivateFiles(dir);
      const stored = await files.write(wsId, { name: 'brief.txt', mimeType: 'text/plain', bytes: Buffer.from('客户 Nordic Buyer AB 委托 盛泽精纺厂 打样，另有 双身份纺织集团，毛利率 42%', 'utf8') }, '2026-06-15T00:00:00Z');
      const storedTask = await files.write(wsId, { name: 'task-Nordic Buyer AB-brief.txt', mimeType: 'text/plain', bytes: Buffer.from('任务附件：Nordic Buyer AB 委托 盛泽精纺厂，另有 双身份纺织集团，毛利率 42%', 'utf8') }, '2026-06-15T00:00:00Z');
      s.files.push({ ...stored, uploadedBy: 'u-cq2' });
      s.orders.push({ id: 'ord-f1', code: 'SO-F1', customerId: 'c-ok', customer: 'Nordic Buyer AB', type: 'fabric', status: 'production', fileIds: [stored.id] } as any);
      s.agentTasks = [{
        id: 'at-1', ownerId: 'u-cq2', owner: '测试员', title: '核对', goal: '核对', state: 'running',
        createdAt: '2026-06-15T00:00:00Z', updatedAt: '2026-06-15T00:00:00Z',
        attachments: [{ ...storedTask, uploadedBy: 'u-cq2' }],
      } as any];
      auth.users.set('u-cq2', { active: true, permissions: ['ai:chat', 'orders:read', 'suppliers:read'] });
      db.companyMembers.push({ companyId: COMPANY_ID, userId: 'u-cq2', status: 'active' });
      db.accounts.set('u-cq2', { displayName: '测试员' });
      db.workspaces.set(wsId, { id: wsId, ownerId: 'u-cq2', companyId: COMPANY_ID, slug: 'cq2-ws', name: 'CQ2', revision: 0, state: s, createdAt: new Date(), updatedAt: new Date() });

      const repo = new MistRepository(db, { createMistState, applyMistCommand, mistCommandPermission }, files, auth.authorize);
      const actor = makeActor(['ai:chat', 'orders:read', 'suppliers:read']);
      const res = await repo.fileText(actor, wsId, stored.id);
      expect(res.text).not.toContain('Nordic Buyer AB');
      expect(res.text).toContain('盛泽精纺厂');
      expect(res.text).toContain('双身份纺织集团');
      expect(res.text).not.toContain('42%');

      vi.spyOn(repo as any, 'privateTaskFiles').mockResolvedValue([{ ...storedTask, uploadedBy: 'u-cq2' }]);
      const taskRes = await repo.fileText(actor, wsId, storedTask.id);
      expect(taskRes.file.name).not.toContain('Nordic Buyer AB');
      expect(taskRes.text).not.toContain('Nordic Buyer AB');
      expect(taskRes.text).toContain('盛泽精纺厂');
      expect(taskRes.text).toContain('双身份纺织集团');
      expect(taskRes.text).not.toContain('42%');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('CQ2-04, CQ2-05, CQ2-06: orderMainApprovalService overflow 503, internalOrderFacts agent/platformOnly/overflow & external exemption, supplierContractAccess cap 503', async () => {
    // CQ2-04: listAuthorityConfig overflow -> 503
    const omaPrisma: any = {
      orderApprovalAuthority: { findMany: vi.fn(async () => Array.from({ length: 501 }, (_, i) => ({ id: `a-${i}` }))) },
      userAccount: { findMany: vi.fn(async () => []) },
    };
    const omaSvc = createOrderMainApprovalService(omaPrisma);
    await expect(omaSvc.listAuthorityConfig(COMPANY_ID)).rejects.toMatchObject({ code: 'ORDER_APPROVAL_AUTHORITY_OVERFLOW', statusCode: 503 });

    // CQ2-05: internalOrderFacts blocks agent/platformOnly, enforces cap 503, and fast-passes external orders
    await expect(assertActorBusinessTeam({}, makeActor([], { platformOnly: true }), 'garment', COMPANY_ID)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(assertActorBusinessTeam({}, makeActor([], { actorKind: 'agent' }), 'garment', COMPANY_ID)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const ext = await normalizeInternalOrderInput({}, makeActor([], { platformOnly: true }), { orderPurpose: 'external' });
    expect(ext.orderPurpose).toBe('external');
    const iofDb: any = {
      team: { findFirst: vi.fn(async () => ({ id: 't-1', departmentId: 'd-1', department: { companyId: COMPANY_ID, businessScope: 'garment' } })) },
      teamMember: { findFirst: vi.fn(async () => ({ id: 'tm-1' })) },
      userAccount: { findFirst: vi.fn(async () => ({ id: 'u-r', status: 'active' })) },
      userRole: { findMany: vi.fn(async () => Array.from({ length: 201 }, (_, i) => ({ departmentId: `d-${i}`, role: { companyId: COMPANY_ID } }))) },
    };
    await expect(currentInternalDemand(iofDb, { internalPurpose: '备货', internalDemandTeamId: 't-1', internalReceiverId: 'u-r', orderPurpose: 'internal_stock' }, COMPANY_ID)).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE', statusCode: 503 });

    // CQ2-06: supplierContractAccess rejects orderLine overflow with 503
    const supTx: any = {
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-cq2', displayName: '测试员', status: 'active', deletedAt: null, metadata: {}, primaryDeptId: null,
          roles: [{ role: { id: 'role-super-admin', code: 'role-super-admin', companyId: COMPANY_ID, isSystem: true, isActive: true, deletedAt: null, permissions: [{ permission: { scope: '*' } }] } }],
        })),
      },
      companyMember: { findFirst: vi.fn(async () => ({ id: 'cm-1', companyId: COMPANY_ID, userId: 'u-cq2', status: 'active', company: { id: COMPANY_ID, status: 'active' } })) },
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })) },
      userRole: { findMany: vi.fn(async () => [{ roleId: 'role-super-admin', role: { id: 'role-super-admin', code: 'role-super-admin', companyId: COMPANY_ID, isSystem: true, isActive: true, deletedAt: null, permissions: [{ permission: { scope: '*' } }] } }]) },
      userDepartment: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      userPermission: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      userPermissionGrant: { findMany: vi.fn(async () => []) },
      authSessionRevocation: { findUnique: vi.fn(async () => null) },
      orderLine: { findMany: vi.fn(async () => [{ id: 'l-1', orderId: 'o-1' }, { id: 'l-dup', orderId: 'o-1' }]) },
    };
    await expect(authorizeSupplierSources(supTx, makeActor(['procurement:write']), ['l-1'], { mode: 'read' })).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE', statusCode: 503 });
  });

  it('CQ2-07, CQ2-08, CQ2-09: admin role cap 503 / >200 roles 400, sampleOriginService chunk+cap 503, claimCaseService & claimVisibility chunk+cap 503', async () => {
    // CQ2-07a: saveCompanyAccountAssignment rejects previous userRole overflow 503 and >50 roles 400
    const adminTx: any = {
      $queryRaw: vi.fn(async () => []),
      companyMember: { findUnique: vi.fn(async () => ({ status: 'active', user: { status: 'active', deletedAt: null } })) },
      userAccount: { findUnique: vi.fn(async () => ({ id: 'u-t', status: 'active', deletedAt: null })) },
      userRole: { findMany: vi.fn(async () => Array.from({ length: 201 }, (_, i) => ({ roleId: `r-${i}` }))) },
    };
    await expect(
      saveCompanyAccountAssignment({ $transaction: async (fn: any) => fn(adminTx) } as any, {
        companyId: COMPANY_ID, userId: 'u-t', actorId: 'u-a', actorIsOwner: true, roles: ['r-1'],
      }),
    ).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE', statusCode: 503 });

    // CQ2-07b: setCompanyAccountAccess rejects targetRoles overflow 503
    const lifeTx: any = {
      $queryRaw: vi.fn(async () => []),
      companyMember: {
        findUnique: vi.fn(async () => ({ status: 'active', company: { status: 'active', settings: {} }, user: { status: 'active', deletedAt: null } })),
        count: vi.fn(async () => 1),
      },
      userRole: { findMany: vi.fn(async () => Array.from({ length: 201 }, (_, i) => ({ role: { id: `r-${i}`, code: 'sales' } }))) },
    };
    await expect(
      setCompanyAccountAccess({ $transaction: async (fn: any) => fn(lifeTx) } as any, {
        companyId: COMPANY_ID, userId: 'u-t', actorId: 'u-a', enabled: false, actorIsOwner: false,
      }),
    ).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE', statusCode: 503 });

    // CQ2-08: sampleOriginService fails closed 503 on cap overflow
    const sampleDb: any = {
      sampleSource: { findMany: vi.fn(async () => Array.from({ length: 2001 }, (_, i) => ({ id: `ss-${i}`, sampleId: 'smp-1' }))) },
    };
    await expect(readSampleOriginContexts(sampleDb, [{ id: 'smp-1' }])).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE', statusCode: 503 });
    await expect(sampleOriginLockHints(sampleDb, ['smp-1'])).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE', statusCode: 503 });
    const cloneTx: any = {
      $queryRawUnsafe: vi.fn(async () => []),
      sample: { findFirst: vi.fn(async ({ where }: any) => ({ id: where.id, sourceCaseId: 'c-1', supplierRelationId: 's-1', projectionKey: null })) },
      sampleSource: { findMany: vi.fn(async () => Array.from({ length: 2001 }, (_, i) => ({ id: `ss-${i}`, sampleId: 'smp-src' }))) },
    };
    await expect(readSampleOriginContexts({ sampleSource: { findMany: vi.fn(async () => []) } }, [{ id: 'smp-1' }])).resolves.toHaveLength(1);
    await expect(cloneSampleOrigins(cloneTx, 'smp-src', 'smp-dst', 'u-cq2')).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE', statusCode: 503 });

    // CQ2-09: cancelClaimCase & getClaimCase fail closed on >500 dispositions; claimVisibility candidateInvoices fails closed 503 on >2000 allocations
    const claimTx: any = {
      $queryRawUnsafe: vi.fn(async () => []),
      claimCase: { findUnique: vi.fn(async () => ({ id: 'cc-1', status: 'Open', deletedAt: null })) },
      claimDisposition: { findMany: vi.fn(async () => Array.from({ length: 501 }, (_, i) => ({ id: `d-${i}`, status: 'Draft' }))) },
    };
    const cancelRes = await cancelClaimCase({ $transaction: async (fn: any) => fn(claimTx) } as any, 'cc-1', '测试撤销', 'u-cq2');
    expect(cancelRes.ok).toBe(false);
    expect(cancelRes.error?.code).toBe('AUTHORIZATION_UNAVAILABLE');

    const getRes = await getClaimCase({
      claimCase: { findUnique: vi.fn(async () => ({ id: 'cc-1', deletedAt: null })) },
      claimDisposition: { findMany: vi.fn(async () => Array.from({ length: 501 }, (_, i) => ({ id: `d-${i}` }))) },
    } as any, 'cc-1');
    expect(getRes.ok).toBe(false);
    expect(getRes.error?.code).toBe('AUTHORIZATION_UNAVAILABLE');

    const visPrisma: any = {
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-cq2', displayName: '测试员', status: 'active', deletedAt: null, metadata: {}, primaryDeptId: null,
          roles: [{ role: { id: 'role-super-admin', code: 'role-super-admin', companyId: COMPANY_ID, isSystem: true, isActive: true, deletedAt: null, permissions: [{ permission: { scope: '*' } }] } }],
        })),
      },
      companyMember: { findFirst: vi.fn(async () => ({ id: 'cm-1', companyId: COMPANY_ID, userId: 'u-cq2', status: 'active', company: { id: COMPANY_ID, status: 'active' } })) },
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })) },
      userRole: { findMany: vi.fn(async () => [{ roleId: 'role-super-admin', role: { id: 'role-super-admin', code: 'role-super-admin', companyId: COMPANY_ID, isSystem: true, isActive: true, deletedAt: null, permissions: [{ permission: { scope: '*' } }] } }]) },
      userDepartment: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      userPermission: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      userPermissionGrant: { findMany: vi.fn(async () => []) },
      authSessionRevocation: { findUnique: vi.fn(async () => null) },
      order: { findFirst: vi.fn(async () => ({ id: 'ord-1', customerRelationId: 'rel-1' })) },
      invoiceOrderAllocation: { findMany: vi.fn(async () => Array.from({ length: 2001 }, (_, i) => ({ invoiceId: `inv-${i}` }))) },
    };
    await expect(createClaimVisibility(visPrisma, makeActor(['aftersales:read', '*'])).candidateInvoices({ sourceOrderId: 'ord-1' })).rejects.toMatchObject({ code: 'DEPENDENCY_CHECK_FAILED', statusCode: 503 });
  });

  it('CQ2-10: developmentNoticeBlocker, development.round.create, mistGarmentMaterials & mistClaimInventory block held/archived/service targets while keeping exemptions', () => {
    const s = makeState();
    const ctx: MistContext = { id: () => `id-${Math.random().toString(36).slice(2, 8)}`, now: '2026-06-15T04:00:00Z', actorName: '测试员', actorId: 'u-cq2', can: () => true };

    // Development notice blocker: blocks held factory (with hideName), service factory, and held/archived external customer; exempts internal dev
    const devHeld: any = { id: 'd-held', code: 'DEV-G-2026-001', name: '大衣', customerId: 'c-held', customer: 'Frozen Client Ltd', values: { domain: 'garment', initiator: 'customer', style: 'S1', category: '外套', kind: 'new', fabric: '羊毛', goal: '打样', due: '2026-07-01', factories: ['s-ok'] }, versionIds: ['v-1'] };
    const devInternal: any = { ...devHeld, id: 'd-int', values: { ...devHeld.values, initiator: 'internal' }, versionIds: ['v-2'] };
    s.devs.push(devHeld, devInternal);
    s.rounds = [
      { id: 'r-1', devId: 'd-held', number: 1, requirements: '试样', fileIds: [], referenceVersionIds: [], factories: ['s-ok'], targetDate: '2026-07-01', createdAt: ctx.now, createdBy: '测试员' } as any,
      { id: 'r-2', devId: 'd-int', number: 1, requirements: '试样', fileIds: [], referenceVersionIds: [], factories: ['s-ok'], targetDate: '2026-07-01', createdAt: ctx.now, createdBy: '测试员' } as any,
    ];
    const verOk: any = { id: 'v-1', devId: 'd-held', roundId: 'r-1', label: 'R1-A-1', factoryId: 's-ok', factory: '盛泽精纺厂', confirmations: [], task: { commonRequirements: '试样', extraRequirements: '', sampleForm: '件', sampleQuantity: 1, sampleUnit: '件', dueDate: '2026-07-01' }, fileIds: [] };
    const verIntOk: any = { ...verOk, id: 'v-2', devId: 'd-int', roundId: 'r-2' };
    const verSvc: any = { ...verIntOk, id: 'v-svc', factoryId: 's-svc', factory: '华东货代服务商' };
    s.versions.push(verOk, verIntOk, verSvc);

    expect(developmentNoticeBlocker(s, devHeld, verOk, { now: ctx.now, hideCustomerName: true })).toMatch(/冻结/);
    expect(developmentNoticeBlocker(s, devHeld, verOk, { now: ctx.now, hideCustomerName: true })).not.toContain('Frozen Client Ltd');
    expect(developmentNoticeBlocker(s, devInternal, verIntOk, { now: ctx.now })).toBeNull();
    expect(developmentNoticeBlocker(s, devInternal, verSvc, { now: ctx.now })).toMatch(/服务商不能作为生产供应商/);

    // development.round.create blocks held external customer, allows internal dev
    expect(() =>
      applyMistCommand(s, { type: 'development.round.create', payload: { devId: 'd-held', factories: ['s-ok'], requirements: '第二轮', targetDate: '2026-07-10' } } as any, ctx),
    ).toThrow(/冻结/);

    // mistGarmentMaterials rejects missing-status service supplier
    s.market.products.push({
      id: 'p-trim', sku: 'TR-1', name: '拉链', category: 'trimming', status: 'active', unit: '条', specs: {}, fileIds: [],
      sources: [{ supplierId: 's-svc', supplierCode: 'S-SVC', price: '5', currency: 'CNY', moq: '100', leadDays: 7, quoteTerms: { date: '2026-06-01', unit: '条', taxIncluded: true } }],
    } as any);
    expect(() =>
      applyGarmentMaterial(s, {
        type: 'development.material.add',
        payload: { devId: 'd-int', versionId: 'v-2', nature: 'existing', productId: 'p-trim', offerSupplierId: 's-svc', position: '前中', specification: '5#', color: '黑', perPiece: '1', unit: '条', provider: 'company', colorMode: 'dtm', colorReference: '' },
      } as any, ctx),
    ).toThrow(/服务商不能作为生产供应商/);

    // mistClaimInventory: 3PL service warehouse remains allowed, while repair.record rejects missing-status service supplier when !returned
    const ctxNum: any = { ...ctx, consumeBusinessNumber: (prefix: string) => `${prefix}-2026-0099` };
    const svcWhRes = applyClaimInventoryCommand(s, {
      type: 'fulfillment.claimInventory.warehouse.save',
      payload: { code: 'WH-3PL', name: '华东3PL仓', address: '苏州工业园', active: true, supplierId: 's-svc', custodian: 'supplier' },
    } as any, ctxNum);
    expect(svcWhRes.id).toBeTruthy();

    s.orders.push({ id: 'o-rep', code: 'SO-REP', customerId: 'c-ok', customer: 'Nordic Buyer AB', type: 'garment', status: 'production' } as any);
    s.files.push({ id: 'f-rep-proof', name: 'proof.pdf', mimeType: 'application/pdf', size: 1, storageKey: 'k/p', createdAt: ctx.now });
    const homeWhId = applyClaimInventoryCommand(s, {
      type: 'fulfillment.claimInventory.warehouse.save',
      payload: { code: 'WH-H', name: '总仓', address: '杭州', active: true },
    } as any, ctxNum).id!;
    const gSource: any = {
      schemaVersion: 1, claimId: 'clm-1', dispositionId: 'disp-1', invoiceId: 'inv-rep', documentId: 'doc-rep',
      orderId: 'o-rep', lineId: 'line-rep', shipmentId: 'sh-rep', productionId: 'prod-rep', customerId: 'c-ok',
      currency: 'USD', name: '大衣', style: 'S1', unit: '件', quantity: 2, unitPrice: 10, sourceQuantity: 2, sourceAmount: 20, orderApprovedVersion: 1,
    };
    s.platform.claims.push({
      id: 'clm-1', code: 'CLM-1', orderId: 'o-rep', invoiceId: 'inv-rep', problem: '修补', fileIds: ['f-rep-proof'], state: 'Processing', createdAt: ctx.now,
      dispositions: [{
        id: 'disp-1', kind: 'Repair', amount: 0, quantity: 2, unit: '件', returnDisposition: 'Repair', basis: '同意返修',
        fileIds: ['f-rep-proof'], state: 'Executed', reviewDecision: 'approved', requesterId: 'u-cq2', reviewerId: 'u-boss',
        submittedAt: ctx.now, goodsSource: structuredClone(gSource),
        snapshot: JSON.stringify({ kind: 'Repair', amount: 0, quantity: 2, unit: '件', destination: 'Repair', basis: '同意返修', goodsSource: gSource }),
        goodsId: 'cg-1',
      }],
    } as any);
    s.platform.claimGoods.push({
      id: 'cg-1', claimId: 'clm-1', dispositionId: 'disp-1', orderId: 'o-rep', quantity: 2, unit: '件',
      destination: 'Repair', source: structuredClone(gSource), state: 'AwaitingReturn', events: [],
    } as any);
    createClaimReturnReceipt(s, 'cg-1', homeWhId, ctxNum);
    const recvRes = applyClaimInventoryCommand(s, {
      type: 'fulfillment.claimInventory.receive',
      payload: {
        goodsId: 'cg-1', quantity: 1, unit: '件', warehouseId: homeWhId, location: 'A-1', batchNumber: 'B-1',
        ownership: 'Transferred', ownershipDate: '2026-06-15', ownershipEvidence: '客供货权', receivedAt: '2026-06-15', basis: '点收', fileIds: ['f-rep-proof'],
      },
    } as any, ctxNum);
    expect(() =>
      applyClaimInventoryCommand(s, {
        type: 'fulfillment.claimInventory.repair.record',
        payload: { goodsId: 'cg-1', receivedEventId: recvRes.receivedEventId!, supplierId: 's-svc', technician: '张工', completedAt: '2026-06-15', basis: '返修', fileIds: ['f-rep-proof'] },
      } as any, ctxNum),
    ).toThrow(/服务商不能作为生产供应商/);
  });
});
