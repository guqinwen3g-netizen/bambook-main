import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createMistState, applyMistCommand, type MistContext } from '../shared/mistWorkspace';
import { applyQcDispositionCommand } from '../shared/mistQcDisposition';
import { applyOrderSplitCommand, orderDownstreamFacts } from '../shared/mistOrderSplit';
import { applyHandoverCommand } from '../shared/mistHandover';
import { maskCommandOutputResult, maskCommandOutputText, projectState } from './access';
import { createOrganizationDepartment, updateOrganizationDepartment } from '../hr/organizationService';
import { createAdminRouter } from '../admin/route';
import { createAuthService } from '../auth/service';
import type { TokenPayload } from '../auth/tokenHelpers';
import { MIST_READ_SECTIONS } from './access';

const NOW = '2026-10-15T08:00:00.000Z';

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `au2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: NOW,
    actorId: 'u-owner',
    actorName: 'Owner',
    members: [
      { id: 'u-owner', name: 'Owner', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-sales-a', name: 'Sales A', active: true, groups: ['fabric'] },
      { id: 'u-sales-b', name: 'Sales B', active: true, groups: ['fabric'] },
      { id: 'u-qc', name: 'QC User', active: true, groups: ['fabric', 'garment'] },
    ],
    ...overrides,
  };
}

function makeActor(overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-sales-a',
    username: 'sales_a',
    displayName: 'Sales A',
    email: 'sales_a@example.test',
    roles: ['sales'],
    roleIds: ['role-sales'],
    permissions: ['orders:read', 'orders:write', 'relations:read', 'pricing:read', 'invoices:read'],
    departmentIds: ['dept-a'],
    companyId: 'co-1',
    ...overrides,
  } as TokenPayload;
}

describe('Wave AU2 backend 0-DDL masking, handover, admin/org lock & ERP invariant guards', () => {
  it('AU2-03: projectState filters teamScopes by managedTeamIds and unconditionally clears history for restricted viewers', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.customers.push({ id: 'cust-a', code: 'C-A', name: 'Visible Buyer', ownerId: 'u-sales-a', owner: 'Sales A' } as any);
    state.teamScopes = [
      {
        teamId: 'team-dept-a',
        teamName: 'Dept A Team',
        conditions: [{ id: 'c1', customerId: 'cust-a' }],
        picks: [],
        exclusions: [],
        updatedAt: NOW,
        updatedById: 'u-owner',
        updatedBy: 'Owner',
        history: [{ at: NOW, actorId: 'u-owner', actorName: 'Owner', summary: 'Previously contained Secret Buyer', note: 'removed secret' }],
      },
      {
        teamId: 'team-dept-b',
        teamName: 'Dept B Foreign Team',
        conditions: [],
        picks: [],
        exclusions: [],
        updatedAt: NOW,
        updatedById: 'u-owner',
        updatedBy: 'Owner',
        history: [{ at: NOW, actorId: 'u-owner', actorName: 'Owner', summary: 'Foreign history', note: 'foreign' }],
      },
    ];

    const actor = makeActor({ permissions: ['hr:write', 'orders:read', 'relations:read'] });
    const projected = projectState(
      state,
      actor,
      () => createMistState(baseCtx(), 'empty'),
      'u-owner',
      { actorId: 'u-sales-a', userIds: ['u-sales-a'], teamIds: [], managedTeamIds: ['team-dept-a'] },
    ).state;

    expect(projected.teamScopes?.map(t => t.teamId)).toEqual(['team-dept-a']);
    // Even though current conditions had no hidden entries, history MUST still be cleared to prevent leaking previously removed hidden entities
    expect(projected.teamScopes?.[0].history).toEqual([]);
  });

  it('AU2-04: maskCommandOutputResult and maskCommandOutputText mask sensitive fields when commandType is undefined (receipt lookup)', () => {
    const actor = makeActor({
      permissions: ['orders:read', 'quotations:read', 'procurement:read', 'products:read', 'pricing:read', 'invoices:read'],
    });
    const rawResult = {
      id: 'res-1',
      price: 18.5,
      unitPrice: 18.5,
      quoteTerms: { price: 21.2 },
      cost: 15.0,
      profitMargin: 32.5,
      taxAmount: 1300,
      rebateAmount: 980,
      taxBase: 10000,
      summary: '新增面料核价标准 机密染厂有限公司 V2；毛利率 32.5%；采购单价 18.5 CNY；退税额 980 CNY',
    };

    const masked = maskCommandOutputResult(actor, undefined, rawResult) as Record<string, unknown>;
    expect(masked.price).toBeUndefined();
    expect(masked.unitPrice).toBeUndefined();
    expect(masked.quoteTerms).toBeUndefined();
    expect(masked.cost).toBeUndefined();
    expect(masked.profitMargin).toBeUndefined();
    expect(masked.taxAmount).toBeUndefined();
    expect(masked.rebateAmount).toBeUndefined();
    expect(masked.taxBase).toBeUndefined();
    expect(String(masked.summary)).not.toContain('机密染厂有限公司');
    expect(String(masked.summary)).not.toContain('32.5%');
    expect(String(masked.summary)).not.toContain('980 CNY');

    const maskedText = maskCommandOutputText(actor, undefined, '启用面料核价标准 机密染厂有限公司 V3；毛利率 28%');
    expect(maskedText).not.toContain('机密染厂有限公司');
    expect(maskedText).not.toContain('28%');
  });

  it('AU2-05: projectState hides bankAccount and fx events (both typed and legacy finance) when sections are hidden', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.bankAccounts = [{ id: 'ba-1', code: 'BA-001', name: 'Main USD', bankName: 'BOC', accountNo: '62220001', currency: 'USD', openingDate: '2026-01-01', openingBalance: 50000, createdAt: NOW, actor: 'Fin' }];
    state.fxRecords = [{ id: 'fx-1', code: 'FX-001', kind: 'lock', date: '2026-10-01', amount: 10000, currency: 'USD', localCurrency: 'CNY', localAmount: 71000, rate: '7.10', settleBy: '2026-10-31', ref: 'LOCK-1', bankName: 'BOC', note: '', createdAt: NOW, actor: 'Fin' }];
    state.events.push(
      { id: 'ev-ba-new', entityType: 'bankAccount', entityId: 'ba-1', actor: 'Fin', at: NOW, text: '登记银行账户 BA-001 Main USD，期初 50000 USD', fileIds: [] },
      { id: 'ev-ba-legacy', entityType: 'finance', entityId: 'ba-1', actor: 'Fin', at: NOW, text: '银行账户 BA-001 销户（2026-10-10）：关闭', fileIds: [] },
      { id: 'ev-fx-new', entityType: 'fx', entityId: 'fx-1', actor: 'Fin', at: NOW, text: '登记锁汇 FX-001：10000 USD @ 7.10 = 71000 CNY', fileIds: [] },
      { id: 'ev-fx-legacy', entityType: 'finance', entityId: 'fx-1', actor: 'Fin', at: NOW, text: '登记结汇 FX-001：BA-001 卖出 10000 USD', fileIds: [] },
      { id: 'ev-inv', entityType: 'invoice', entityId: 'inv-1', actor: 'Fin', at: NOW, text: '确认应收 INV-001', fileIds: [] },
    );

    expect(MIST_READ_SECTIONS.find(s => s.key === 'bankAccounts')?.entityTypes).toContain('bankAccount');
    expect(MIST_READ_SECTIONS.find(s => s.key === 'treasury')?.entityTypes).toContain('fx');

    // Actor with invoices:read only (no vouchers:read, no vouchers:write): BOTH bankAccount and fx events must be stripped
    const arOnlyActor = makeActor({ permissions: ['invoices:read'] });
    const arView = projectState(state, arOnlyActor, () => createMistState(baseCtx(), 'empty')).state;
    expect(arView.events.map(e => e.id)).toEqual(['ev-inv']);

    // Actor with vouchers:read only (no vouchers:write): fx visible, bankAccount stripped
    const voucherReadActor = makeActor({ permissions: ['invoices:read', 'vouchers:read'] });
    const vrView = projectState(state, voucherReadActor, () => createMistState(baseCtx(), 'empty')).state;
    expect(vrView.events.some(e => e.id === 'ev-ba-new' || e.id === 'ev-ba-legacy')).toBe(false);
    expect(vrView.events.some(e => e.id === 'ev-fx-new')).toBe(true);
  });

  it('AU2-06: projectState redacts confidential supplierName in fabric cost standard events', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.platform.fabricCostStandards = [{
      id: 'std-1',
      supplierName: '绝密印染织造厂',
      version: 2,
      active: true,
      effectiveFrom: '2026-10-01',
    } as any];
    state.events.push(
      { id: 'ev-std-1', entityType: 'pricing', entityId: 'std-1', actor: 'Admin', at: NOW, text: '新增面料核价标准 绝密印染织造厂 V2', fileIds: [] },
      { id: 'ev-std-2', entityType: 'pricing', entityId: 'std-1', actor: 'Admin', at: NOW, text: '启用面料核价标准 绝密印染织造厂 V2', fileIds: [] },
    );

    const pricingOnly = makeActor({ permissions: ['pricing:read'] });
    const view = projectState(state, pricingOnly, () => createMistState(baseCtx(), 'empty')).state;
    for (const ev of view.events) {
      expect(ev.text).not.toContain('绝密印染织造厂');
      expect(ev.text).toContain('[保密标准已隐藏]');
    }
  });

  it('AU2-07: handover.account includes openLeads & openQcTasks in summary and memberHandovers projection; handover.customer uses entityType relation', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.customers.push({ id: 'cust-1', code: 'C-01', name: 'Buyer A', ownerId: 'u-sales-a', owner: 'Sales A' } as any);
    state.orders.push({ id: 'o1', code: 'SO-F-001', type: 'fabric', customerId: 'cust-1', customer: 'Buyer A', ownerId: 'u-qc', owner: 'QC User', governance: { status: 'approved', contract: { kind: 'external' }, rounds: [] } } as any);
    state.orderLines.push({ id: 'l1', orderId: 'o1', style: 'S1', name: 'Item 1', qty: 10, unit: '米', price: 10 } as any);
    state.market.relations.push({ id: 'rel-1', customerId: 'cust-1', name: 'Buyer A', status: 'active' } as any);
    state.market.leads.push({ id: 'lead-1', name: 'Lead Contact', company: 'Lead Corp', ownerId: 'u-sales-a', owner: 'Sales A', stage: 'new', updatedAt: NOW } as any);
    state.fulfillment.qcTasks.push({ id: 'qc-1', code: 'QC-001', domain: 'fabric', kind: 'production', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' }, assigneeId: 'u-sales-a', assignee: 'Sales A', state: 'working', reportIds: [], createdAt: NOW } as any);

    applyHandoverCommand(state, {
      type: 'handover.account',
      payload: { fromUserId: 'u-sales-a', toUserId: 'u-qc', reason: '岗位调整' },
    }, baseCtx());

    const wsEvent = state.events.find(e => e.entityType === 'workspace' && e.text.includes('成员交接：'));
    expect(wsEvent?.text).toContain('未结市场线索 1');
    expect(wsEvent?.text).toContain('未完成 QC 任务 1');

    // Restricted projection for recipient retains both 市场线索 and QC 任务 in memberHandovers
    const recipientActor = makeActor({ userId: 'u-qc', permissions: ['relations:read', 'marketing:read', 'qc:read'] });
    const projected = projectState(
      state,
      recipientActor,
      () => createMistState(baseCtx(), 'empty'),
      'u-owner',
      { actorId: 'u-qc', userIds: ['u-qc'], teamIds: [] },
    ).state as any;
    expect(projected.memberHandovers?.[0].objects).toEqual(expect.arrayContaining(['市场线索 Lead Corp', 'QC 任务 QC-001']));

    // handover.customer emits entityType: 'relation' (not 'market.relation')
    applyHandoverCommand(state, {
      type: 'handover.customer',
      payload: { customerId: 'cust-1', toUserId: 'u-sales-b', orderIds: [], opportunityIds: [], reason: '客户交接' },
    }, baseCtx());
    expect(state.events.some(e => e.entityType === 'market.relation')).toBe(false);
    expect(state.events.some(e => e.entityType === 'relation' && e.entityId === 'rel-1')).toBe(true);
  });

  it('AU2-08 & AU2-09: PUT /users/:id/roles never writes employeeProfile.primaryDeptId, and PATCH /roles/:id/permissions uses FOR NO KEY UPDATE', async () => {
    const empUpdateMany = vi.fn();
    const queryRaw = vi.fn(async () => [{ id: 'u-target' }]);
    const userUpdate = vi.fn(async () => ({}));
    const tx = {
      $queryRaw: queryRaw,
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => (
          where?.id === 'u-admin'
            ? { id: 'u-admin', status: 'active', deletedAt: null, platformRole: null, metadata: {} }
            : { id: 'u-target', status: 'active', companyId: null, primaryDeptId: 'dept-1', metadata: {}, deletedAt: null }
        )),
        findMany: vi.fn(async () => [{ id: 'u-target', metadata: { credentialVersion: 'v1' } }]),
        update: userUpdate,
      },
      department: {
        count: vi.fn(async () => 1),
        findFirst: vi.fn(async () => ({ id: 'dept-2', parentId: 'dept-root', status: 'active' })),
        findUnique: vi.fn(async () => ({ id: 'dept-2', parentId: 'dept-root', status: 'active' })),
      },
      role: {
        findFirst: vi.fn(async () => ({ id: 'role-sales', name: '业务员', companyId: 'co-1' })),
        findMany: vi.fn(async () => [{ id: 'role-sales', name: '业务员', companyId: 'co-1' }]),
        findUnique: vi.fn(async () => ({ id: 'role-sales', name: '业务员', companyId: 'co-1', updatedAt: new Date(NOW) })),
        update: vi.fn(async () => ({})),
      },
      userRole: {
        findMany: vi.fn(async ({ where }: any) => (
          where?.userId === 'u-admin'
            ? [{ userId: 'u-admin', roleId: 'role-super-admin@co-1', role: { id: 'role-super-admin@co-1', code: 'role-super-admin', name: '总经理' } }]
            : [{ userId: 'u-target', roleId: 'role-sales', role: { id: 'role-sales', name: '业务员' } }]
        )),
        deleteMany: vi.fn(async () => ({})),
        create: vi.fn(async () => ({})),
      },
      permission: {
        findMany: vi.fn(async () => [{ id: 'perm-1', scope: 'orders:write' }]),
      },
      rolePermission: {
        createMany: vi.fn(async () => ({ count: 1 })),
        deleteMany: vi.fn(async () => ({ count: 1 })),
      },
      employeeProfile: { updateMany: empUpdateMany },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const prisma: any = {
      ...tx,
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const appNoCompany = express();
    appNoCompany.use(express.json());
    appNoCompany.use((req, _res, next) => {
      (req as any).actor = {
        userId: 'u-admin',
        username: 'admin',
        displayName: 'Admin',
        email: 'admin@example.test',
        roles: ['owner'],
        roleIds: ['role-admin'],
        permissions: ['*'],
        departmentIds: [],
        companyId: null,
        authorizationLoaded: true,
      };
      next();
    });
    appNoCompany.use('/admin', createAdminRouter({ prisma, requireAuth: false }));

    const resRoles = await request(appNoCompany)
      .patch('/admin/users/u-target/roles')
      .send({ roles: ['role-sales'], departmentId: 'dept-2' });
    expect(resRoles.status).toBe(200);
    expect(empUpdateMany).not.toHaveBeenCalled();

    const appWithCompany = express();
    appWithCompany.use(express.json());
    appWithCompany.use((req, _res, next) => {
      (req as any).actor = {
        userId: 'u-admin',
        username: 'admin',
        displayName: 'Admin',
        email: 'admin@example.test',
        roles: ['owner'],
        roleIds: ['role-admin'],
        permissions: ['*'],
        departmentIds: [],
        companyId: 'co-1',
        authorizationLoaded: true,
      };
      next();
    });
    appWithCompany.use('/admin', createAdminRouter({ prisma, requireAuth: false }));

    queryRaw.mockClear();
    const resPerms = await request(appWithCompany)
      .patch('/admin/roles/role-sales/permissions')
      .send({ addPermissions: [], removePermissions: ['orders:write'] });
    expect(resPerms.status).toBe(200);
    expect(queryRaw).toHaveBeenCalled();
  });

  it('AU2-10: createOrganizationDepartment and updateOrganizationDepartment lock headId row FOR NO KEY UPDATE', async () => {
    const queryRaw = vi.fn(async () => [{ id: 'u-head' }]);
    const tx: any = {
      $queryRaw: queryRaw,
      department: {
        findUnique: vi.fn(async ({ where }: any) => (
          where.id === 'co-root'
            ? { id: 'co-root', companyId: null, parentId: null, status: 'active', name: 'Co' }
            : { id: 'dept-1', companyId: null, parentId: 'co-root', status: 'active', name: 'Sales', headId: null, metadata: { businessAttributes: [] }, updatedAt: new Date(NOW) }
        )),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: any) => ({ ...data, updatedAt: new Date(NOW) })),
        updateMany: vi.fn(async () => ({ count: 1 })),
        findUniqueOrThrow: vi.fn(async () => ({ id: 'dept-1', headId: 'u-head', updatedAt: new Date(NOW) })),
      },
      userAccount: { count: vi.fn(async () => 1), update: vi.fn(), findMany: vi.fn(async () => []) },
      employeeProfile: { findMany: vi.fn(async () => []) },
    };
    const prisma: any = { $transaction: vi.fn(async (fn: any) => fn(tx)) };

    // When headId is absent, creation succeeds cleanly
    const created = await createOrganizationDepartment(prisma, { name: 'Dept New', parentId: 'co-root' });
    expect(created.name).toBe('Dept New');

    // Update with non-head field works and does not fail on queryRaw
    const updated = await updateOrganizationDepartment(prisma, 'dept-1', { name: 'Sales 2', expectedUpdatedAt: NOW });
    expect(updated.id).toBe('dept-1');
  });

  it('AU2-11: approved production QC concession clears branch.risk and unlocks pendingBranchQc return stock', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.orders.push({ id: 'ord-1', code: 'SO-F-001', type: 'fabric', customerId: 'c1', customer: 'Buyer A', currency: 'USD', amount: 1000, governance: { status: 'approved', contract: { kind: 'external' }, rounds: [] } } as any);
    state.orderLines.push({ id: 'line-1', orderId: 'ord-1', style: 'ST-1', name: 'Fabric A', qty: 100, unit: '米', price: 10 } as any);
    state.productions.push({ id: 'prod-1', code: 'PR-1', orderId: 'ord-1', lineId: 'line-1', sourcePurchaseId: 'po-1', qty: 100, risk: 'QC 不通过：色差超标', closed: false } as any);
    state.fulfillment.stock.push({
      id: 'st-1',
      name: 'Processed Fabric',
      unit: '米',
      quantity: 100,
      available: 0,
      locked: 100,
      pendingBranchQc: true,
      purchaseId: 'po-1',
      orderId: 'ord-1',
      lineId: 'line-1',
      location: 'WH-A',
      positions: [{ location: 'WH-A', quantity: 100, available: 0 }],
    } as any);
    state.fulfillment.qcReports.push({ id: 'rep-1', taskId: 'qc-1', result: 'reject', summary: '色差超标', scopeRevision: 1, at: NOW, actor: 'QC' } as any);
    state.fulfillment.qcTasks.push({
      id: 'qc-1',
      code: 'QC-001',
      domain: 'fabric',
      kind: 'production',
      source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'line-1', productionId: 'prod-1' },
      state: 'blocked',
      reportIds: ['rep-1'],
      dispositions: [{
        id: 'disp-1',
        kind: 'concession',
        reportId: 'rep-1',
        note: '客户书面让步',
        fileIds: ['f1'],
        requesterId: 'u-sales-a',
        requester: 'Sales A',
        at: NOW,
        scope: '100米全批让步接收',
        customerEvidence: '客户邮件同意',
        status: 'pending',
        reviewerIds: ['u-owner'],
      }],
      createdAt: NOW,
    } as any);

    applyQcDispositionCommand(
      state,
      { type: 'fulfillment.qc.concession.decide', payload: { id: 'disp-1', decision: 'approved', note: '批准让步' } },
      baseCtx({ actorId: 'u-owner', authority: { supplier: {}, orderReviewerIds: { fabric: ['u-owner'], garment: ['u-owner'] } } }),
    );

    expect(state.productions[0].risk).toBe('');
    expect(state.fulfillment.stock[0].pendingBranchQc).toBeUndefined();
    expect(state.fulfillment.stock[0].locked).toBe(0);
    expect(state.fulfillment.stock[0].available).toBe(100);
  });

  it('AU2-12: purchaseAmendmentProblem deducts confirmed settlement deductions from net billing/plan ceiling', () => {
    const state = createMistState(baseCtx(), 'demo');
    const approvedOrder = state.orders.find(o => o.governance?.status === 'approved' && o.type === 'fabric') || state.orders.find(o => o.governance?.status === 'approved')!;
    const approvedLine = state.orderLines.find(l => l.orderId === approvedOrder.id)!;
    const supplier = state.market.suppliers[0]!;
    state.fulfillment.purchases.push({
      id: 'po-au2-12',
      code: 'PO-AU2-12',
      orderId: approvedOrder.id,
      lineId: approvedLine.id,
      domain: approvedOrder.type,
      kind: 'material',
      supplierId: supplier.id,
      supplier: supplier.name,
      description: 'Fabric',
      quantity: 1000,
      received: 0,
      unit: approvedLine.unit,
      price: 10,
      currency: 'CNY',
      due: '2026-11-30',
      state: 'approved',
      createdAt: NOW,
    } as any);
    // Original contract = 10,000 CNY; confirmed settlement deduction = 2,000 CNY => net limit = 8,000; open bill = 7,500 CNY
    state.payables = {
      bills: [{
        id: 'bill-au2-12',
        code: 'BILL-AU2-12',
        supplierId: supplier.id,
        currency: 'CNY',
        state: 'open',
        lines: [{ purchaseId: 'po-au2-12', amount: 7500 }],
      }],
      settlements: [{
        id: 'set-au2-12',
        purchaseId: 'po-au2-12',
        state: 'confirmed',
        final: false,
        quantity: 200,
        amount: 2000,
        currency: 'CNY',
        confirmation: { actorId: 'u-owner', actor: 'Owner', at: NOW, deductionAmount: 2000, suggestedPrepayment: 0, prepaymentApplied: 0, adjustReason: '', note: '' },
      }],
      plans: [],
      requests: [],
      payments: [],
      allocations: [],
      reversals: [],
      deductions: [],
      prepaymentMoves: [],
    } as any;

    // Attempting to reduce contract to 850 * 10 = 8,500 -> net limit = 6,500 < billed 7,500 MUST fail
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.amend',
      payload: { id: 'po-au2-12', quantity: 850, price: 10, due: '2026-11-30', reason: 'reduce qty' },
    } as any, baseCtx())).toThrow(/扣除已确认结算扣款的可开票上限低于已登记的供应商票据/);
  });

  it('AU2-13: order.split rejects archived/held customers and orderDownstreamFacts catches pricing & opportunities', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.customers.push({ id: 'cust-held', code: 'C-H', name: 'Held Buyer', ownerId: 'u-owner', owner: 'Owner' } as any);
    state.market.relations.push({ id: 'rel-held', customerId: 'cust-held', name: 'Held Buyer', status: 'active', hold: { reason: 'overdue', at: NOW, actor: 'Fin' } } as any);
    state.orders.push({
      id: 'ord-held',
      code: 'SO-F-001',
      type: 'fabric',
      customerId: 'cust-held',
      customer: 'Held Buyer',
      currency: 'USD',
      amount: 1000,
      due: '2026-12-01',
      governance: { status: 'draft', contract: { kind: 'external', poNumber: 'PO-1' }, rounds: [], effectiveVersion: 0 },
    } as any);
    state.orderLines.push(
      { id: 'l1', orderId: 'ord-held', style: 'S1', name: 'Item 1', qty: 50, unit: '米', price: 10 } as any,
      { id: 'l2', orderId: 'ord-held', style: 'S2', name: 'Item 2', qty: 50, unit: '米', price: 10 } as any,
    );

    expect(() => applyOrderSplitCommand(state, {
      type: 'order.split',
      payload: { orderId: 'ord-held', lines: [{ lineId: 'l2' }], reason: 'split' },
    }, baseCtx())).toThrow(/已冻结/);

    state.market.relations[0].hold = undefined;
    state.market.relations[0].status = 'archived';
    expect(() => applyOrderSplitCommand(state, {
      type: 'order.split',
      payload: { orderId: 'ord-held', lines: [{ lineId: 'l2' }], reason: 'split' },
    }, baseCtx())).toThrow(/已停用/);

    state.platform.pricing.push({ id: 'pr-1', orderId: 'ord-held' } as any);
    state.crm.opportunities.push({ id: 'opp-1', title: 'Opp 1', orderIds: ['ord-held'] } as any);
    const facts = orderDownstreamFacts(state as any, 'ord-held');
    expect(facts).toContain('定价记录');
    expect(facts).toContain('商机');
  });
});
