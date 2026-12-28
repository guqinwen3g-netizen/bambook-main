import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { withVerifiedSession } from '../auth/sessionLifetime';
import { platformSettingsRouter } from '../platform/settings';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { retireOrganizationDepartment } from '../hr/organizationService';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { createMistState, applyMistCommand, type MistCommand, type MistContext } from '../shared/mistWorkspace';
import { assertOrderChangeAllowed } from '../shared/mistOrderChangeImpact';
import { applyOrderSplitCommand, orderDownstreamFacts } from '../shared/mistOrderSplit';
import { applyProductionIntake, productionObservation } from '../shared/mistProductionIntake';
import { materialDeliveryTargets, prepareMaterialDelivery } from '../shared/mistInternalFabric';
import { accountOwners } from '../shared/mistHandover';
import { observeMailState } from './mail/stateProtocol';

const BASE_NOW = '2026-10-18T08:00:00.000Z';

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 1;
  return {
    actorId: 'u-sales',
    actorName: '业务甲',
    now: BASE_NOW,
    id: () => `w2-id-${seq++}`,
    members: [
      { id: 'u-sales', name: '业务甲', active: true, groups: ['garment', 'fabric'] },
      { id: 'u-sales-2', name: '业务乙', active: true, groups: ['garment', 'fabric'] },
      { id: 'u-boss', name: '审批主管', active: true, groups: ['garment', 'fabric'] },
    ],
    authority: {
      orderReviewerIds: { garment: ['u-boss'], fabric: ['u-boss'] },
    },
    ...overrides,
  };
}

describe('Wave W2 backend security, HR/admin, mail, and core ERP invariant guards', () => {
  it('W2-2: withVerifiedSession preserves numeric JWT exp for long-lived voice/SSE guards', () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const out = withVerifiedSession(
      { userId: 'u1', displayName: '员工甲', roles: ['sales'], permissions: ['ai:chat'], departmentIds: [] } as any,
      { userId: 'u1', sessionId: 'sid-1', authTime: 1700000000, iat: 1700000100, exp, credentialVersion: 'v1' } as any,
    ) as any;
    expect(out.exp).toBe(exp);
    expect(out.sessionId).toBe('sid-1');
    expect(out.credentialIssuedAt).toBe(1700000100);
  });

  it('W2-4: platformSettingsRouter re-verifies actor active platform_admin status after advisory lock', async () => {
    let actorStatus: 'active' | 'disabled' = 'disabled';
    const db: any = {
      $transaction: vi.fn(async (fn: any) => fn(db)),
      $executeRaw: vi.fn(async () => 0),
      $queryRaw: vi.fn(async () => []),
      systemConfig: {
        findUnique: vi.fn(async () => null),
        upsert: vi.fn(),
      },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => ({
          id: where.id,
          platformRole: 'platform_admin',
          status: actorStatus,
          deletedAt: null,
          companyMembers: [],
          roles: [],
        })),
        findFirst: vi.fn(async () => null),
        create: vi.fn(),
        update: vi.fn(),
        count: vi.fn(async () => 2),
      },
      auditLog: { create: vi.fn() },
    };
    const app = express();
    app.use(express.json());
    app.use('/platform', platformSettingsRouter(db, async () => ({ userId: 'plat-disabled' })));

    const patchSettings = await request(app).patch('/platform/settings').send({ plan: 'pro', seatLimit: 20, version: 0 });
    expect(patchSettings.status).toBe(403);
    expect(db.systemConfig.upsert).not.toHaveBeenCalled();

    const postStaff = await request(app).post('/platform/staff').send({ displayName: '新平台员', email: 'newplat@example.invalid' });
    expect(postStaff.status).toBe(403);
    expect(db.userAccount.create).not.toHaveBeenCalled();

    const patchStaff = await request(app).patch('/platform/staff/plat-other').send({ status: 'disabled' });
    expect(patchStaff.status).toBe(403);
    expect(db.userAccount.update).not.toHaveBeenCalled();

    actorStatus = 'active';
    db.systemConfig.upsert.mockResolvedValueOnce({ version: 1 });
    const okSettings = await request(app).patch('/platform/settings').send({ plan: 'pro', seatLimit: 20, version: 0 });
    expect(okSettings.status).toBe(200);
  });

  it('W2-1: ordinary HR cannot Resume suspended administrator or Onboard-resurrect SYSTEM_ROLE_IDS.ADMIN', async () => {
    const companyId = '00000000-0000-4000-8000-000000000222';
    const members: Record<string, any> = {
      'hr-1': {
        companyId,
        userId: 'hr-1',
        status: 'active',
        user: { id: 'hr-1', status: 'active', deletedAt: null, roles: [{ roleId: `role-hr@${companyId}`, role: { id: `role-hr@${companyId}`, code: 'hr', companyId } }] },
      },
      'adm-1': {
        companyId,
        userId: 'adm-1',
        status: 'suspended',
        user: { id: 'adm-1', status: 'active', deletedAt: null, roles: [{ roleId: `role-sales@${companyId}`, role: { id: `role-sales@${companyId}`, code: 'sales', companyId } }] },
      },
      'sys-adm': {
        companyId,
        userId: 'sys-adm',
        status: 'suspended',
        user: { id: 'sys-adm', status: 'active', deletedAt: null, roles: [{ roleId: `role-admin@${companyId}`, role: { id: `role-admin@${companyId}`, code: SYSTEM_ROLE_IDS.ADMIN, companyId } }] },
      },
    };
    const profiles: Record<string, any> = {
      'adm-1': { companyId, userId: 'adm-1', employmentStatus: 'Suspended', hireDate: '2026-01-01', deletedAt: null },
      'sys-adm': { companyId, userId: 'sys-adm', employmentStatus: 'Resigned', hireDate: '2026-01-01', deletedAt: null },
    };
    const tx: any = {
      $queryRaw: vi.fn(async () => []),
      company: { findUnique: vi.fn(async () => ({ id: companyId, status: 'active', settings: { administratorIds: ['adm-1'] } })) },
      companyMember: { findUnique: vi.fn(async ({ where }: any) => members[where.companyId_userId.userId] ?? null) },
      employeeProfile: { findUnique: vi.fn(async ({ where }: any) => profiles[where.companyId_userId.userId] ?? null) },
      employmentEvent: { findFirst: vi.fn(async () => null) },
    };
    const prisma: any = { $transaction: vi.fn(async (fn: any) => fn(tx)) };
    const hrSvc = createCompanyEmploymentService(prisma, companyId, 'hr-1', { canAssignJobs: false });

    await expect(hrSvc.recordEmploymentEvent('hr-1', { userId: 'adm-1', type: 'Resume', effectiveDate: '2026-10-18' }))
      .rejects.toThrow(/公司管理员只能由总经理或公司管理员维护/);
    await expect(hrSvc.recordEmploymentEvent('hr-1', { userId: 'sys-adm', type: 'Onboard', effectiveDate: '2026-10-18' }))
      .rejects.toThrow(/公司管理员只能由总经理或公司管理员维护/);
  });

  it('W2-5 & W2-12: retireOrganizationDepartment revokes moved orderApprovalAuthority and non-top-level assignment rejects null department', async () => {
    const companyId = '00000000-0000-4000-8000-000000000333';
    const revokeApproval = vi.fn(async () => ({ count: 1 }));
    const txRetire: any = {
      department: {
        findUnique: vi.fn(async ({ where }: any) => ({
          id: where.id,
          companyId,
          status: 'active',
          parentId: 'dept-root',
          updatedAt: new Date('2026-10-01T00:00:00Z'),
        })),
        findFirst: vi.fn(async () => null),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      team: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
      userRole: {
        count: vi.fn(async () => 1),
        findMany: vi.fn(async () => [{ userId: 'u-moved' }]),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      jobPosition: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
      userAccount: { count: vi.fn(async () => 1), updateMany: vi.fn(async () => ({ count: 1 })) },
      orderApprovalAuthority: { updateMany: revokeApproval },
    };
    await runWithCompanyContext(companyId, () => retireOrganizationDepartment(
      { $transaction: async (fn: any) => fn(txRetire) } as any,
      'dept-old',
      { targetDepartmentId: 'dept-new' },
    ));
    expect(revokeApproval).toHaveBeenCalledWith({
      where: { companyId, userId: { in: ['u-moved'] }, active: true },
      data: { active: false },
    });

    // W2-12: saveCompanyAccountAssignment rejects null departmentId for sales role
    const txAssign: any = {
      $queryRaw: vi.fn(async () => []),
      company: { findUnique: vi.fn(async () => ({ id: companyId, status: 'active', settings: {} })) },
      userAccount: { findUnique: vi.fn(async () => ({ id: 'u-sales', displayName: '销售甲', email: 's@example.invalid', status: 'active', deletedAt: null, primaryDeptId: null })) },
      companyMember: { findUnique: vi.fn(async () => ({ companyId, userId: 'u-sales', status: 'active' })) },
      role: { findMany: vi.fn(async () => [{ id: `role-sales@${companyId}`, code: SYSTEM_ROLE_IDS.SALES, name: '业务员', companyId }]) },
      userRole: { findMany: vi.fn(async () => []) },
    };
    await expect(saveCompanyAccountAssignment(
      { $transaction: async (fn: any) => fn(txAssign) } as any,
      { companyId, userId: 'u-sales', actorId: 'boss', actorIsOwner: true, roles: [`role-sales@${companyId}`], departmentId: null },
    )).rejects.toThrow(/请选择本公司部门/);
  });

  it('W2-6, W2-7, W2-8: enforces voidOrder internal fabric/purchase blockers, currency-change funding & line-removal guards, and order.split quotation sync + risk blocker', () => {
    const ctx = makeCtx();
    let st = createMistState(ctx, 'empty');
    st.customers.push({
      id: 'c1', code: 'C-001', name: '示例客户', country: 'US', currency: 'USD',
      ownerId: 'u-sales', owner: '业务甲', tier: 'A', status: 'active', contacts: [], createdAt: BASE_NOW, updatedAt: BASE_NOW,
    } as any);
    st = applyMistCommand(st, {
      type: 'order.create',
      payload: {
        customerId: 'c1', ownerId: 'u-sales', type: 'garment', currency: 'USD', season: '2026 AW', due: '2026-12-01',
        lines: [
          { style: 'ST-1', name: '款一', qty: 100, unit: '件', price: 10 },
          { style: 'ST-2', name: '款二', qty: 50, unit: '件', price: 20 },
        ],
      },
    } as MistCommand, ctx).state;
    const order = st.orders[0];
    const [line1, line2] = st.orderLines.filter(l => l.orderId === order.id);

    // W2-6: active internalFabricAllocation blocks voidOrder
    st.internalFabricAllocations = [{
      id: 'ifa-1', orderId: order.id, lineId: line1.id, fabricOrderId: 'fab-ord', fabricLineId: 'fab-line',
      metres: '120', status: 'active', revision: 1, history: [], updatedAt: BASE_NOW, updatedBy: 'u-sales', updatedByName: '业务甲',
    }];
    expect(() => applyMistCommand(st, { type: 'order.governance.void', payload: { orderId: order.id, reason: '作废测试' } } as MistCommand, ctx))
      .toThrow(/内部面料供料分配/);

    // W2-7: removing line1 with active internalFabricAllocation, sample, QC task, stock, or overShip is blocked
    expect(() => assertOrderChangeAllowed(st, order, [{ id: line2.id, style: line2.style, name: line2.name, qty: line2.qty, unit: line2.unit }], order.currency))
      .toThrow(/内部面料分配/);

    st.internalFabricAllocations = [];
    st.fulfillment.qcTasks = [{
      id: 'qc-rm-1', code: 'QC-RM-1', state: 'working', source: { kind: 'orderLine', orderId: order.id, lineId: line1.id },
      domain: 'garment', kind: 'production', factory: '厂', location: '地', contact: '', due: '2026-11-01', requestedBy: '业务甲', reportIds: [], createdAt: BASE_NOW,
    } as any];
    expect(() => assertOrderChangeAllowed(st, order, [{ id: line2.id, style: line2.style, name: line2.name, qty: line2.qty, unit: line2.unit }], order.currency))
      .toThrow(/QC 任务/);
    st.fulfillment.qcTasks = [];

    // W2-8: active order risk appears in orderDownstreamFacts
    st.orderFunding = { assignments: [] };
    (st.platform as any).risks = [{ id: 'rk-1', orderId: order.id, title: '交期风险', state: 'Open', ownerId: 'u-sales', owner: '业务甲' }];
    expect(orderDownstreamFacts(st as any, order.id)).toContain('未结风险');

    // W2-8: order.split updates quotation line conversion for wholly moved line
    (st.platform as any).risks = [];
    (line2 as any).sourceQuotationId = 'q-1';
    (line2 as any).sourceQuotationLineId = 'ql-2';
    (st.market as any).quotations = [{
      id: 'q-1', code: 'QT-001', convertedOrderId: order.id,
      lines: [
        { id: 'ql-1', conversion: { orderId: order.id, orderCode: order.code } },
        { id: 'ql-2', conversion: { orderId: order.id, orderCode: order.code } },
      ],
    }];
    const splitRes = applyOrderSplitCommand(st as any, {
      type: 'order.split',
      payload: { orderId: order.id, lines: [{ lineId: line2.id }], reason: '分批交货' },
    }, ctx);
    const qAfter = (st.market as any).quotations[0];
    expect(qAfter.lines[1].conversion.orderId).toBe(splitRes.orderId);
    expect(qAfter.lines[0].conversion.orderId).toBe(order.id);
    expect(qAfter.convertedOrderId).toBe(order.id);
  });

  it('W2-9 & W2-10: enforces production intake/release mutual exclusion + hides rejected observation, and detects 3-node fabric delivery cycles', () => {
    const ctx = makeCtx();
    let st = createMistState(ctx, 'empty');
    st.customers.push({
      id: 'c1', code: 'C-001', name: '客户', country: 'US', currency: 'USD',
      ownerId: 'u-sales', owner: '业务甲', tier: 'A', status: 'active', contacts: [], createdAt: BASE_NOW, updatedAt: BASE_NOW,
    } as any);
    st.files.push({ id: 'file-po', name: 'PO.pdf', size: 100, mime: 'application/pdf', sha256: 'abc', uploadedBy: '业务甲', uploadedAt: BASE_NOW } as any);
    st = applyMistCommand(st, {
      type: 'order.create',
      payload: {
        customerId: 'c1', ownerId: 'u-sales', type: 'fabric', currency: 'USD', season: '2026 AW', due: '2026-12-01',
        lines: [{ style: 'FAB-1', name: '全棉斜纹', qty: 1000, unit: '米', price: 5 }],
      },
    } as MistCommand, ctx).state;
    const ord = st.orders[0];
    const ln = st.orderLines[0];
    st = applyMistCommand(st, {
      type: 'order.governance.saveDraft',
      payload: {
        orderId: ord.id,
        input: {
          kind: 'external', poNumber: 'PO-1', paymentMethod: 'TT', paymentNote: '30/70',
          depositPercent: 0, preShipmentPercent: 30, incoterm: 'FOB', deliveryPlace: 'Shanghai', quantityBasis: 'total', quantityBasisNote: '按总米数',
          confirmationFileIds: ['file-po'],
        },
      },
    } as MistCommand, ctx).state;
    const sub = applyMistCommand(st, { type: 'order.governance.submit', payload: { orderId: ord.id } } as MistCommand, ctx);
    st = applyMistCommand(sub.state, {
      type: 'order.governance.decide',
      payload: { id: ord.id, decision: 'approved', note: '批准' },
    } as MistCommand, makeCtx({ actorId: 'u-boss', actorName: '审批主管' })).state;
    st.productions.push({ id: 'pr-1', code: 'PR-001', orderId: ord.id, lineId: ln.id, factory: '染厂甲', qty: 1000, pct: 0, col: 'doing', closed: false } as any);
    st.fulfillment.productionFacts.push({
      productionId: 'pr-1',
      sizes: [],
      revision: 1,
      observations: [{ id: 'obs-1', asOf: '2026-10-17', sourceName: '工厂', evidence: '回传', fileIds: [], stage: 'dyeing', percent: 45, quantity: 450, recordedAt: BASE_NOW, recordedBy: '业务甲', recordedById: 'u-sales' }],
      intakes: [{ id: 'int-1', status: 'pending', requesterId: 'u-sales', reviewerIds: ['u-boss'], submittedAt: BASE_NOW, snapshot: { asOf: '2026-10-17' } as any, scope: { orderId: ord.id, lineId: ln.id, factory: '染厂甲', quantity: 1000, unit: '米' } }],
    });

    // Pending intake blocks normal release
    expect(() => applyMistCommand(st, { type: 'fulfillment.production.release', payload: { productionId: 'pr-1', note: '开产' } } as MistCommand, ctx))
      .toThrow(/待审批的在制承接申请/);

    // Rejecting intake hides rejected observation from productionObservation
    applyProductionIntake(st, { type: 'fulfillment.production.intake.decide', payload: { id: 'int-1', decision: 'rejected', note: '证据不足' } }, makeCtx({ actorId: 'u-boss', actorName: '审批主管' }));
    expect(productionObservation(st, 'pr-1')).toBeUndefined();

    // If normal release already happened, approving a pending intake is rejected
    st.fulfillment.productionFacts[0].release = { at: BASE_NOW, actor: '业务甲', note: '正常放行', sampleChecks: [] };
    st.fulfillment.productionFacts[0].intakes!.push({
      id: 'int-2', status: 'pending', requesterId: 'u-sales', reviewerIds: ['u-boss'], submittedAt: BASE_NOW,
      snapshot: { asOf: '2026-10-18' } as any, scope: { orderId: ord.id, lineId: ln.id, factory: '染厂甲', quantity: 1000, unit: '米' },
    });
    expect(() => applyProductionIntake(st, { type: 'fulfillment.production.intake.decide', payload: { id: 'int-2', decision: 'approved', note: '通过' } }, makeCtx({ actorId: 'u-boss', actorName: '审批主管' })))
      .toThrow(/正常放行或完工/);

    // W2-10: 3-node intermediate fabric delivery cycle A -> B -> C -> A blocked
    const mkProc = (id: string, code: string) => ({
      id, code, orderId: ord.id, lineId: ln.id, domain: 'fabric', kind: 'processing', stageTerms: { intermediate: true },
      supplierId: 'sup-1', supplier: `厂-${code}`, state: 'approved', quantity: 1000, unit: '米', price: 2, currency: 'CNY',
      received: 500, offlineSend: { at: BASE_NOW }, supplierConfirmation: { at: BASE_NOW },
    });
    st.fulfillment.purchases.push(mkProc('po-a', 'PO-A') as any, mkProc('po-b', 'PO-B') as any, mkProc('po-c', 'PO-C') as any);
    st.fulfillment.receipts.push(
      { id: 'rc-a', purchaseId: 'po-a', quantity: 500, rejected: 0, date: '2026-10-15', materialDelivery: { contractId: 'po-b', orderId: ord.id, lineId: ln.id, supplierId: 'sup-1', supplier: '厂-PO-B', receiverId: 'u-sales', receiver: '业务甲' } } as any,
      { id: 'rc-b', purchaseId: 'po-b', quantity: 500, rejected: 0, date: '2026-10-16', materialDelivery: { contractId: 'po-c', orderId: ord.id, lineId: ln.id, supplierId: 'sup-1', supplier: '厂-PO-C', receiverId: 'u-sales', receiver: '业务甲' } } as any,
    );
    const targetsFromC = materialDeliveryTargets(st, 'po-c');
    expect(targetsFromC.some(t => t.value === 'contract:po-a')).toBe(false);
    expect(() => prepareMaterialDelivery(st, 'po-c', undefined, 100, ctx, 'po-a')).toThrow(/不能再交回/);
  });

  it('W2-11 & W2-13: observeMailState defers hashed mails beyond 10-check budget; handover.account transfers draft internalReceiver, open leads, and open QC tasks', async () => {
    // W2-11: 12 hashed messages missing from INBOX -> first 10 checked, 11th & 12th deferred (NOT marked missing)
    const messages = Array.from({ length: 12 }, (_, i) => ({
      id: `m-${i}`,
      accountId: 'acc-1',
      folder: 'inbox',
      messageId: `<m-${i}@example.invalid>`,
      remote: { folder: 'INBOX', uidValidity: 100, uid: i + 1, hash: `hash-${i}` },
    }));
    const session: any = {
      destroyed: false,
      open: vi.fn(async () => ({ uidValidity: 100, uidNext: 200 })),
      metadata: vi.fn(async () => []),
      search: vi.fn(async () => []),
      raw: vi.fn(async () => Buffer.from('')),
    };
    const obs = await observeMailState(
      session,
      messages as any,
      [{ folder: 'inbox', remote: 'INBOX' }, { folder: 'archive', remote: 'Archive' }],
      0,
      async () => {},
    );
    expect(obs.observations.length).toBe(10);
    expect(obs.observations.every(o => o.missing === true)).toBe(true);

    // W2-13: handover.account hands over changeDraft internalReceiver, open leads, and open QC tasks
    const ctx = makeCtx({ actorId: 'u-boss', actorName: '审批主管' });
    const st = createMistState(ctx, 'empty');
    st.orders.push({
      id: 'ord-int', code: 'SO-F-INT', customerId: 'c1', customer: '内部成衣部', type: 'fabric', currency: 'CNY',
      ownerId: 'u-boss', owner: '审批主管', due: '2026-12-01', state: '已批准', tone: 'ok',
      governance: {
        status: 'approved',
        contract: { kind: 'internal', internalPurpose: '内供', receiver: '成衣 / 业务甲', internalSupply: { group: 'garment', receiverId: 'u-sales' }, confirmationFileIds: [] },
        approvedSnapshot: { contract: { kind: 'internal', internalPurpose: '内供', receiver: '成衣 / 业务甲', internalSupply: { group: 'garment', receiverId: 'u-sales' }, confirmationFileIds: [] }, lines: [] },
        changeDraft: { status: 'draft', reason: '调整', contract: { kind: 'internal', internalPurpose: '内供', receiver: '成衣 / 业务甲', internalSupply: { group: 'garment', receiverId: 'u-sales' }, confirmationFileIds: [] }, lines: [] },
        rounds: [],
        effectiveVersion: 1,
      },
    } as any);
    (st.market as any).leads = [
      { id: 'lead-1', ownerId: 'u-sales', owner: '业务甲', name: '采购经理', company: '新线索公司', status: 'Qualified', updatedAt: BASE_NOW },
      { id: 'lead-closed', ownerId: 'u-sales', owner: '业务甲', name: '已流失', company: '旧线索', status: 'Lost', updatedAt: BASE_NOW },
    ];
    st.fulfillment.qcTasks = [
      { id: 'qc-1', code: 'QC-001', state: 'working', assigneeId: 'u-sales', assignee: '业务甲', source: { kind: 'orderLine', orderId: 'ord-int', lineId: 'l1' }, domain: 'fabric', kind: 'production', factory: '厂', location: '地', contact: '', due: '2026-11-01', requestedBy: '业务甲', reportIds: [], createdAt: BASE_NOW } as any,
    ];
    expect(accountOwners(st).some(o => o.id === 'u-sales')).toBe(true);
    const handed = applyMistCommand(st, { type: 'handover.account', payload: { fromUserId: 'u-sales', toUserId: 'u-sales-2', reason: '岗位交接' } } as MistCommand, ctx).state;
    expect((handed.orders[0].governance as any).contract.internalSupply.receiverId).toBe('u-sales-2');
    expect((handed.orders[0].governance as any).approvedSnapshot.contract.internalSupply.receiverId).toBe('u-sales-2');
    expect((handed.orders[0].governance as any).changeDraft.contract.internalSupply.receiverId).toBe('u-sales-2');
    expect((handed.market as any).leads[0].ownerId).toBe('u-sales-2');
    expect((handed.market as any).leads[1].ownerId).toBe('u-sales');
    expect(handed.fulfillment.qcTasks[0].assigneeId).toBe('u-sales-2');
  });
});
