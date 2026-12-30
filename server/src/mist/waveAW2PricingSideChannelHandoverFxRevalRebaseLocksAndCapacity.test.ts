import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/tokenHelpers';
import { createAuthService } from '../auth/service';
import { createAdminRouter } from '../admin/route';
import { createHrService } from '../hr/hrService';
import { selfRegistrationRouter } from '../auth/selfRegistration';
import { platformSettingsRouter } from '../platform/settings';
import { createTeamShareService } from '../teams/teamShareService';
import { createMistState, applyMistCommand, getMistReviewTasks, mistCommandPermission, normalizeMistState } from '../shared/mistWorkspace';
import { applyFulfillmentCommand } from '../shared/mistFulfillment';
import { applyPayablesCommand } from '../shared/mistPayables';
import { MAX_STOCK_MOVEMENTS } from '../shared/mistStockOperations';
import { maskCommandOutputResult, projectState } from './access';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { MistRepository } from './repository';

const NOW = '2026-10-15T08:00:00.000Z';

function baseCtx(seqStart = 0) {
  let seq = seqStart;
  return {
    id: () => `aw2-${++seq}`,
    now: NOW,
    actorId: 'u-owner',
    actorName: 'Owner',
    members: [
      { id: 'u-owner', name: 'Owner', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-staff', name: 'Staff', active: true, groups: ['fabric', 'garment'] },
    ],
  };
}

function makeActor(overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-owner',
    displayName: 'Owner',
    roles: ['sales'],
    permissions: ['*'],
    departmentIds: [],
    companyId: 'co-1',
    ...overrides,
  };
}

describe('Wave AW2 backend 0-DDL pricing side-channel, handover scope, fx reval, rebase, locks & capacity guards', () => {
  it('AW2-01: eliminates algebraic side-channel across all three restricted permission combos on platform.pricing and command receipt', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.platform.pricing.push({
      id: 'pt-side',
      orderId: 'o-1',
      currency: 'USD',
      purchaseCostCny: 68.5,
      refundRate: 13,
      exchangeRate: 7.2,
      profitMargin: 24.5,
      commissionRate: 3,
      basis: '成本基准 68.5 毛利率 24.5%',
      netUsdCost: 8.4211,
      profitAmount: 2.0632,
      commissionAmount: 0.2526,
      finalUnitPrice: 10.7369,
      createdAt: NOW,
      deviationReason: '特批底价',
      params: { id: 'pp-1', family: 'garment', version: 1, profitMargin: 28.5, commissionRate: 3, effectiveFrom: '2026-09-01' },
    });

    const empty = () => createMistState(baseCtx(50), 'empty');
    const combos = [
      makeActor({ userId: 'u-only-read', permissions: ['pricing:read'] }),
      makeActor({ userId: 'u-profit-no-cost', permissions: ['pricing:read', 'sensitive:profit'] }),
      makeActor({ userId: 'u-cost-no-profit', permissions: ['pricing:read', 'sensitive:cost'] }),
    ];

    for (const actor of combos) {
      const projected = projectState(state, actor, empty, 'u-owner').state;
      const row = projected.platform.pricing[0] as any;
      expect(row.finalUnitPrice).toBe(10.7369);
      expect(row.purchaseCostCny).toBeUndefined();
      expect(row.netUsdCost).toBeUndefined();
      expect(row.commissionAmount).toBeUndefined();
      expect(row.profitAmount).toBeUndefined();
      expect(row.profitMargin).toBeUndefined();
      expect(row.deviationReason).toBeUndefined();
      expect(row.costMasked).toBe(true);
      expect(row.profitMasked).toBe(true);
      expect(row.params?.profitMargin).toBeUndefined();

      const receipt = maskCommandOutputResult(actor, 'platform.pricing.save', {
        id: 'pt-side',
        purchaseCostCny: 68.5,
        netUsdCost: 8.4211,
        commissionAmount: 0.2526,
        profitAmount: 2.0632,
        profitMargin: 24.5,
        finalUnitPrice: 10.7369,
      }) as Record<string, unknown>;
      expect(receipt.finalUnitPrice).toBe(10.7369);
      expect(receipt.purchaseCostCny).toBeUndefined();
      expect(receipt.netUsdCost).toBeUndefined();
      expect(receipt.commissionAmount).toBeUndefined();
      expect(receipt.profitAmount).toBeUndefined();
      expect(receipt.profitMargin).toBeUndefined();
    }

    // Full authority (both sensitive:cost and sensitive:profit) keeps full equation
    const full = projectState(
      state,
      makeActor({ userId: 'u-full', permissions: ['pricing:read', 'sensitive:cost', 'sensitive:profit'] }),
      empty,
      'u-owner',
    ).state.platform.pricing[0] as any;
    expect(full.netUsdCost).toBe(8.4211);
    expect(full.profitAmount).toBe(2.0632);
    expect(full.commissionAmount).toBe(0.2526);
  });

  it('AW2-02: projects memberHandovers, handover events and account-handover tasks when hidden.length > 0 without row scope', () => {
    const state = createMistState(baseCtx(), 'empty');
    (state as any).memberHandovers = [{
      id: 'mh-1',
      fromUserId: 'u-departed',
      fromName: 'Departed Rep',
      toUserId: 'u-successor',
      toName: 'Successor Rep',
      reason: '离职秘密交接原因-CONFIDENTIAL',
      at: NOW,
      actor: 'Admin',
      actorId: 'u-admin',
      counts: { orders: 3, customers: 2, emails: 1 },
      objects: [
        { kind: 'order', id: 'ord-secret', label: 'SO-SECRET-999' },
        { kind: 'customer', id: 'cust-secret', label: 'Secret Buyer Inc' },
      ],
    }];
    state.events.push({
      id: 'ev-mh-1',
      entityType: 'workspace',
      entityId: 'ws',
      actor: 'Admin',
      at: NOW,
      text: '成员交接：Departed Rep → Successor Rep（订单 3 · 客户 2 · 原因：离职秘密交接原因-CONFIDENTIAL）',
    } as any);
    state.tasks.push({
      id: 'task-mh-1',
      kind: 'account-handover',
      title: '接收 Departed Rep 交接事项（订单 3 · 客户 2）',
      owner: 'Successor Rep',
      assigneeIds: ['u-successor'],
      due: '2026-10-20',
      done: false,
      createdAt: NOW,
    } as any);

    const empty = () => createMistState(baseCtx(80), 'empty');
    // Logistics role: NO users:write, NO row scope (company-wide), but hidden.length > 0 (lacks orders/customers/finance/emails)
    const logistics = makeActor({
      userId: 'u-logistics',
      roles: ['logistics'],
      permissions: ['shipments:read', 'shipments:write'],
      companyId: 'co-1',
    });
    const projected = projectState(state, logistics, empty, undefined, undefined).state;
    const dump = JSON.stringify({
      memberHandovers: (projected as any).memberHandovers,
      events: projected.events,
      tasks: projected.tasks,
    });
    expect(dump).not.toContain('离职秘密交接原因-CONFIDENTIAL');
    expect(dump).not.toContain('SO-SECRET-999');
    expect(dump).not.toContain('Secret Buyer Inc');
    expect(projected.tasks.some(t => t.id === 'task-mh-1')).toBe(false);
  });

  it('AW2-03: PATCH /admin/roles/:id/permissions locks Role with FOR NO KEY UPDATE instead of FOR UPDATE', async () => {
    const auth = createAuthService();
    const companyUuid = '00000000-0000-0000-0000-000000000001';
    const adminToken = auth.signToken(makeActor({
      userId: 'u-admin',
      roles: ['owner'],
      permissions: ['users:read', 'users:write', 'users:admin', 'roles:read', 'roles:write'],
      companyId: companyUuid,
    }));
    const rawSqls: string[] = [];
    const prisma: any = {
      role: {
        findUnique: vi.fn(async () => ({
          id: 'role-sales',
          name: '业务员',
          companyId: companyUuid,
          updatedAt: new Date(NOW),
          permissions: [],
        })),
        update: vi.fn(async () => ({ id: 'role-sales', updatedAt: new Date() })),
      },
      permission: {
        findUnique: vi.fn(async ({ where }: any) => ({ id: 'perm-1', scope: where.scope })),
      },
      rolePermission: {
        createMany: vi.fn(async () => ({ count: 1 })),
        deleteMany: vi.fn(async () => ({ count: 0 })),
      },
      userRole: {
        findMany: vi.fn(async () => []),
      },
      auditLog: { create: vi.fn(async () => ({})) },
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        rawSqls.push(strings.join('?'));
        return [{ id: 'role-sales' }];
      }),
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };

    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma }));

    const res = await request(app)
      .patch('/admin/roles/role-sales/permissions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ add: ['orders:read'] });

    expect(res.status).toBe(200);
    const roleLocks = rawSqls.filter(sql => sql.includes('"Role"'));
    expect(roleLocks.length).toBeGreaterThan(0);
    expect(roleLocks.every(sql => sql.includes('FOR NO KEY UPDATE') && !/\bFOR UPDATE\b/.test(sql))).toBe(true);
  });

  it('AW2-04 & AW2-05: blocks voiding FX CI document and FX payable bill when referenced by active fxRevaluations', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.orders.push({
      id: 'ord-fx',
      code: 'SO-FX-1',
      customerId: 'c-1',
      customer: 'Buyer',
      type: 'fabric',
      currency: 'USD',
      amount: 1000,
      createdAt: NOW,
      due: '2026-11-15',
      progress: 50,
      state: '执行中',
      tone: 'accent',
      owner: 'Owner',
      ownerId: 'u-owner',
    } as any);
    state.fulfillment.shipments.push({
      id: 'sh-fx',
      code: 'SHP-FX',
      domain: 'fabric',
      state: 'preparing',
      lines: [{ orderId: 'ord-fx', lineId: 'ol-1', quantity: 100 }],
      booking: '',
      plannedDate: '2026-10-20',
      note: '',
    } as any);
    state.invoices.push({
      id: 'inv-fx',
      code: 'INV-FX',
      orderId: 'ord-fx',
      customerId: 'c-1',
      customer: 'Buyer',
      currency: 'USD',
      amount: 1000,
      open: 1000,
      due: '2026-11-20',
      financeStatus: 'confirmed',
      issuedAt: '2026-10-05',
    } as any);
    state.fulfillment.documents.push({
      id: 'doc-ci-fx',
      code: 'CI-FX',
      type: 'CI',
      shipmentId: 'sh-fx',
      orderId: 'ord-fx',
      invoiceId: 'inv-fx',
      status: 'issued',
      createdAt: NOW,
      actor: 'Owner',
    } as any);
    state.payables.bills.push({
      id: 'bill-fx',
      code: 'AP-FX',
      supplierId: 'sup-1',
      supplier: 'Mill',
      invoiceNo: 'V-FX-1',
      invoiceDate: '2026-10-05',
      currency: 'USD',
      amount: 500,
      taxAmount: 0,
      taxRate: '0%',
      due: '2026-11-05',
      dueBasis: 'TT',
      state: 'open',
      lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'material', amount: 500 }],
      fileIds: [],
      registeredAt: NOW,
      registeredBy: 'Owner',
    } as any);
    state.fxRevaluations = [{
      id: 'rv-1',
      month: '2026-10',
      date: '2026-10-31',
      postedAt: NOW,
      actor: 'Finance',
      lines: [
        { kind: 'receivable', refId: 'inv-fx', currency: 'USD', originalMinor: 100000, rate: 7.2, diffCnyMinor: 500 },
        { kind: 'payable', refId: 'bill-fx', currency: 'USD', originalMinor: 50000, rate: 7.2, diffCnyMinor: -250 },
      ],
    } as any];

    expect(() =>
      applyFulfillmentCommand(state, { type: 'fulfillment.documents.void', payload: { id: 'doc-ci-fx', reason: '误签' } }, baseCtx()),
    ).toThrow(/期末调汇/);

    expect(() =>
      applyPayablesCommand(state, { type: 'payable.bill.void', payload: { id: 'bill-fx', reason: '误登' } }, baseCtx()),
    ).toThrow(/期末调汇/);

    // After voiding the revaluation, both void commands succeed
    (state.fxRevaluations[0] as any).voided = { at: NOW, actor: 'Finance', reason: '重算' };
    expect(() =>
      applyFulfillmentCommand(state, { type: 'fulfillment.documents.void', payload: { id: 'doc-ci-fx', reason: '误签' } }, baseCtx()),
    ).not.toThrow();
    expect(() =>
      applyPayablesCommand(state, { type: 'payable.bill.void', payload: { id: 'bill-fx', reason: '误登' } }, baseCtx()),
    ).not.toThrow();
  });

  it('AW2-06, AW2-07 & AW2-12: MistRepository rejects stale rebase for sibling procurement approval and connected-settlement payable request decide', async () => {
    const tmpDir = await mkdtemp(path.join(tmpdir(), 'mist-aw2-rebase-'));
    const prevLocal = process.env.MIST_LOCAL_WORKSPACE;
    process.env.MIST_LOCAL_WORKSPACE = '1';
    try {
      const db = new MemoryMistDatabase();
      const repo = new MistRepository(db, { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState }, new MistPrivateFiles(tmpDir), async (_tx, actor) => actor);
      const owner = makeActor({ userId: 'local-manager', displayName: 'Manager', roles: ['owner'], permissions: ['*'], companyId: undefined, mistLocal: true } as any);
      const ws = await repo.create(owner, { name: 'AW2 Rebase Co', seed: 'demo' });
      const row = db.workspaces.get(ws.id)!;

      // Setup AW2-07: pick an approved demo garment order & its first line, clear existing line purchases so two split pending POs fit cleanly
      const approvedOrder = row.state.orders.find(o => o.type === 'garment' && o.governance?.status === 'approved' && o.governance.approvedSnapshot)!;
      const line = row.state.orderLines.find(l => l.orderId === approvedOrder.id)!;
      const supplier = row.state.market.suppliers.find(s => s.status === 'active')!;
      row.state.fulfillment.purchases = row.state.fulfillment.purchases.filter(p => p.lineId !== line.id);
      row.state.productions = row.state.productions.filter(pr => pr.lineId !== line.id);
      const p1Qty = Math.max(10, Math.floor(line.qty * 0.6));
      const p2Qty = Math.max(10, Math.floor(line.qty * 0.3));
      const po1Id = 'po-aw2-1';
      const po2Id = 'po-aw2-2';
      row.state.fulfillment.purchases.push(
        { id: po1Id, code: 'PO-AW2-1', orderId: approvedOrder.id, lineId: line.id, domain: 'garment', supplierId: supplier.id, supplier: supplier.name, kind: 'processing', currency: 'CNY', quantity: p1Qty, price: 20, unit: line.unit, terms: 'TT', due: '2026-11-20', destination: '仓库', description: '成衣委外1', note: '', fileIds: [], state: 'pending', createdAt: NOW, submittedAt: NOW, actor: 'Staff', requesterId: 'local-sales', configVersions: { 'supplierCommitment.approvers.processing.garment': 1 }, reviewerIds: ['local-manager'], revisionHistory: [] } as any,
        { id: po2Id, code: 'PO-AW2-2', orderId: approvedOrder.id, lineId: line.id, domain: 'garment', supplierId: supplier.id, supplier: supplier.name, kind: 'processing', currency: 'CNY', quantity: p2Qty, price: 20, unit: line.unit, terms: 'TT', due: '2026-11-20', destination: '仓库', description: '成衣委外2', note: '', fileIds: [], state: 'pending', createdAt: NOW, submittedAt: NOW, actor: 'Staff', requesterId: 'local-sales', configVersions: { 'supplierCommitment.approvers.processing.garment': 1 }, reviewerIds: ['local-manager'], revisionHistory: [] } as any,
      );

      // Concurrent approval of sibling PO-2 advances revision from N to N+1
      const revBefore = row.revision;
      await repo.execute(owner, ws.id, {
        requestId: 'aw2-07-approve-po2',
        expectedRevision: revBefore,
        signature: { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80" width="200" height="80" fill="none" stroke="#111111" stroke-linecap="round" stroke-linejoin="round"><path d="M10 40Q50 10 100 40" stroke-width="2"/></svg>' },
        command: { type: 'fulfillment.procurement.decide', payload: { id: po2Id, decision: 'approved', note: 'OK' } } as any,
      });

      // Stale approval of PO-1 at revBefore MUST conflict (409) instead of rebasing silently
      await expect(
        repo.execute(owner, ws.id, {
          requestId: 'aw2-07-stale-po1',
          expectedRevision: revBefore,
          signature: { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80" width="200" height="80" fill="none" stroke="#111111" stroke-linecap="round" stroke-linejoin="round"><path d="M10 40Q50 10 100 40" stroke-width="2"/></svg>' },
          command: { type: 'fulfillment.procurement.decide', payload: { id: po1Id, decision: 'approved', note: 'OK' } } as any,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // Setup AW2-06: two bills sharing settlement st-aw2-1; request is for bill-aw2-1; concurrent payment hits sibling bill-aw2-2
      const rowPay = db.workspaces.get(ws.id)!;
      rowPay.state.payables.settlements.push({
        id: 'st-aw2-1', code: 'SET-AW2-1', purchaseId: po2Id, supplierId: supplier.id, supplier: supplier.name,
        currency: 'CNY', quantity: p2Qty, grossAmount: 1000, amount: 1000, final: true, state: 'confirmed',
        receiptIds: [], disputes: [], createdAt: NOW, submittedAt: NOW, actor: 'Owner',
        confirmation: { at: NOW, actor: 'Owner', prepaymentApplied: 0, suggestedPrepayment: 0 },
      } as any);
      rowPay.state.payables.bills.push(
        { id: 'bill-aw2-1', code: 'AP-AW2-1', supplierId: supplier.id, supplier: supplier.name, invoiceNo: 'I-AW2-1', invoiceDate: '2026-10-05', amount: 500, taxAmount: 0, taxRate: '0%', currency: 'CNY', due: '2026-11-05', dueBasis: 'TT', state: 'open', lines: [{ purchaseId: po2Id, purchaseCode: 'PO-AW2-2', settlementId: 'st-aw2-1', kind: 'finished', amount: 500 }], fileIds: [], registeredAt: NOW, registeredBy: 'Owner' } as any,
        { id: 'bill-aw2-2', code: 'AP-AW2-2', supplierId: supplier.id, supplier: supplier.name, invoiceNo: 'I-AW2-2', invoiceDate: '2026-10-05', amount: 500, taxAmount: 0, taxRate: '0%', currency: 'CNY', due: '2026-11-05', dueBasis: 'TT', state: 'open', lines: [{ purchaseId: po2Id, purchaseCode: 'PO-AW2-2', settlementId: 'st-aw2-1', kind: 'finished', amount: 500 }], fileIds: [], registeredAt: NOW, registeredBy: 'Owner' } as any,
      );
      rowPay.state.payables.payments.push(
        { id: 'sp-aw2-2', paymentId: 'p-aw2-2', code: 'PAY-AW2-2', supplierId: supplier.id, supplier: supplier.name, date: '2026-10-06', amount: 200, currency: 'CNY', reference: 'R-AW2-2', fileIds: [], note: '', createdAt: NOW, actor: 'Owner', purpose: 'bill' } as any,
      );
      rowPay.state.payables.requests.push({
        id: 'pr-aw2-1', code: 'REQ-AW2-1', purpose: 'bill', supplierId: supplier.id, supplier: supplier.name, currency: 'CNY', amount: 500,
        lines: [{ billId: 'bill-aw2-1', billCode: 'AP-AW2-1', amount: 500 }], reason: '货款', fileIds: [], state: 'pending',
        submittedAt: NOW, snapshot: [], createdAt: NOW, actor: 'Staff', requesterId: 'local-sales', reviewerId: 'local-manager', reviewerIds: ['local-manager'],
      } as any);

      const revPay = rowPay.revision;
      await repo.execute(owner, ws.id, {
        requestId: 'aw2-06-sibling-alloc',
        expectedRevision: revPay,
        command: { type: 'payable.payment.allocate', payload: { supplierPaymentId: 'sp-aw2-2', allocations: [{ billId: 'bill-aw2-2', amount: 200 }] } } as any,
      });

      await expect(
        repo.execute(owner, ws.id, {
          requestId: 'aw2-06-stale-decide',
          expectedRevision: revPay,
          signature: { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80" width="200" height="80" fill="none" stroke="#111111" stroke-linecap="round" stroke-linejoin="round"><path d="M10 40Q50 10 100 40" stroke-width="2"/></svg>' },
          command: { type: 'payable.request.decide', payload: { id: 'pr-aw2-1', decision: 'approved', note: 'OK' } } as any,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // Setup AW2-12: opening.receivable.void must conflict when platform.claims changes concurrently
      const rowOp = db.workspaces.get(ws.id)!;
      const customer = rowOp.state.customers[0]!;
      const demoInv = rowOp.state.invoices.find(i => i.orderId && !(i as any).voided && i.financeStatus !== 'pending' && i.financeStatus !== 'rejected')!;
      rowOp.state.invoices.push({
        id: 'inv-op-aw2', code: 'OP-AR-AW2', orderId: '', order: '期初', customerId: customer.id, customer: customer.name,
        currency: 'USD', amount: 500, open: 500, due: '2026-11-30', financeStatus: 'confirmed',
        issuedAt: '2026-10-01',
        opening: { originalAmount: 500, note: '期初', registeredAt: NOW, registeredBy: 'Owner', registeredById: 'local-manager' },
      } as any);
      rowOp.state.platform!.claims.push({
        id: 'clm-aw2', code: 'CLM-AW2-1', orderId: demoInv.orderId, invoiceId: demoInv.id,
        problem: '客诉测试', fileIds: [], state: 'Registered', createdAt: NOW, dispositions: [],
      } as any);
      const revOp = rowOp.revision;
      await repo.execute(owner, ws.id, {
        requestId: 'aw2-12-concurrent-claim-disp',
        expectedRevision: revOp,
        command: {
          type: 'platform.claim.disposition',
          payload: { claimId: 'clm-aw2', kind: 'Allowance', amount: 50, quantity: 0, unit: '', returnDisposition: '', basis: '色差折让', fileIds: [] },
        } as any,
      });
      await expect(
        repo.execute(owner, ws.id, {
          requestId: 'aw2-12-stale-opening-void',
          expectedRevision: revOp,
          command: { type: 'opening.receivable.void', payload: { invoiceId: 'inv-op-aw2', reason: '重录' } } as any,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
    } finally {
      if (prevLocal === undefined) delete process.env.MIST_LOCAL_WORKSPACE;
      else process.env.MIST_LOCAL_WORKSPACE = prevLocal;
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('AW2-08, AW2-09 & AW2-14: hrService acquires fixed-order row locks on employment events & performance cycles and rechecks training dates under lock', async () => {
    const lockOrder: string[] = [];
    const prisma: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('"Department"')) lockOrder.push('Department');
        else if (sql.includes('"JobPosition"')) lockOrder.push('JobPosition');
        else if (sql.includes('"UserAccount"')) lockOrder.push('UserAccount');
        else if (sql.includes('"EmployeeProfile"')) lockOrder.push('EmployeeProfile');
        else if (sql.includes('"PerformanceCycle"')) lockOrder.push(sql.includes('FOR NO KEY UPDATE') ? 'Cycle:NKU' : 'Cycle:SHARE');
        else if (sql.includes('"TrainingCourse"')) lockOrder.push('TrainingCourse:UPDATE');
        return [];
      }),
      userAccount: {
        findUnique: vi.fn(async () => ({ id: 'u-1', displayName: 'Emp', status: 'active', primaryDeptId: 'd-old', metadata: {} })),
        update: vi.fn(async () => ({})),
      },
      employeeProfile: {
        findFirst: vi.fn(async () => ({ id: 'ep-1', userId: 'u-1', employmentStatus: 'Regular', deletedAt: null, primaryDeptId: 'd-old' })),
        update: vi.fn(async () => ({})),
      },
      department: {
        findUnique: vi.fn(async () => ({ id: 'd-new', parentId: 'root', status: 'active' })),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      jobPosition: {
        findUnique: vi.fn(async () => ({ id: 'pos-1', departmentId: 'd-new', status: 'active', deletedAt: null })),
      },
      employmentEvent: { create: vi.fn(async ({ data }: any) => data) },
      teamMember: { findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })) },
      team: { updateMany: vi.fn(async () => ({ count: 0 })) },
      auditLog: { create: vi.fn(async () => ({})) },
      performanceCycle: {
        findUnique: vi.fn(async () => ({ id: 'cyc-1', status: 'Open' })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      performanceReview: {
        findUnique: vi.fn(async () => ({ id: 'rev-1', cycleId: 'cyc-1', status: 'Submitted' })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      trainingCourse: {
        findUnique: vi.fn()
          .mockResolvedValueOnce({ id: 'tc-1', startDate: '2026-06-01', endDate: '2026-06-10', deletedAt: null })
          .mockResolvedValueOnce({ id: 'tc-1', startDate: '2026-06-08', endDate: '2026-06-10', deletedAt: null, enrollments: [] }),
        update: vi.fn(async () => ({})),
      },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };

    const hr = createHrService(prisma);
    await hr.recordEmploymentEvent('u-hr', {
      userId: 'u-1',
      type: 'Transfer',
      effectiveDate: '2026-10-15',
      toDeptId: 'd-new',
      toPositionId: 'pos-1',
    });
    expect(lockOrder.slice(0, 4)).toEqual(['Department', 'JobPosition', 'UserAccount', 'EmployeeProfile']);

    lockOrder.length = 0;
    await hr.closePerformanceCycle('cyc-1');
    await hr.confirmPerformanceReview('rev-1', { managerScore: 90, finalScore: 90, grade: 'A' });
    expect(lockOrder).toEqual(['Cycle:NKU', 'Cycle:SHARE']);

    // AW2-14: concurrent startDate moved to 06-08 -> endDate 06-05 must fail under lock without updating
    await expect(hr.updateTrainingCourse('tc-1', { endDate: '2026-06-05' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(prisma.trainingCourse.update).not.toHaveBeenCalled();
  });

  it('AW2-10: POST /register/join locks Company FOR SHARE and rejects if suspended concurrently inside transaction', async () => {
    const companyUuid = '11111111-1111-4111-8111-111111111111';
    const rawSqls: string[] = [];
    const prisma: any = {
      company: {
        findUnique: vi.fn()
          .mockResolvedValueOnce({ id: companyUuid, name: 'Demo Co', status: 'active' })
          .mockResolvedValueOnce({ status: 'suspended' }),
      },
      userAccount: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async () => ({})),
      },
      companyMember: { create: vi.fn(async () => ({})) },
      auditLog: { create: vi.fn(async () => ({})) },
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        rawSqls.push(strings.join('?'));
        return [{ id: companyUuid }];
      }),
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };

    const app = express();
    app.use(express.json());
    app.use(selfRegistrationRouter({
      prisma,
      hashPassword: async () => 'hash',
      consumeVerificationCode: async () => true,
      createCompanyWithOwner: async () => { throw new Error('unused'); },
    } as any));

    const res = await request(app).post('/register/join').send({
      companyId: companyUuid,
      email: 'joiner@example.test',
      displayName: 'New Joiner',
      password: 'Password123!',
      code: '123456',
    });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('COMPANY_NOT_FOUND');
    expect(rawSqls.some(sql => sql.includes('"Company"') && sql.includes('FOR SHARE'))).toBe(true);
    expect(prisma.userAccount.create).not.toHaveBeenCalled();
  });

  it('AW2-11: POST /platform/staff/:id/invitation checks advisory lock, active operator and active target inside tx', async () => {
    const execSqls: string[] = [];
    const sendEmail = vi.fn(async () => ({ sent: true }));
    const db: any = {
      userAccount: {
        findFirst: vi.fn()
          .mockResolvedValueOnce({ id: 'platform_1' }) // isActivePlatformAdminInTx
          .mockResolvedValueOnce({ id: 'platform_2', status: 'disabled' }), // target disabled
      },
      $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
        execSqls.push(strings.join('?'));
        return 1;
      }),
      $transaction: vi.fn(async (fn: any) => fn(db)),
    };

    const app = express();
    app.use(express.json());
    app.use('/platform', platformSettingsRouter(db, async () => ({ userId: 'platform_1' }), { sendEmail } as any));

    const res = await request(app)
      .post('/platform/staff/platform_2/invitation')
      .send({});

    expect(res.status).toBe(409);
    expect(execSqls.some(sql => sql.includes('pg_advisory_xact_lock'))).toBe(true);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('AW2-13: grantEntitiesToTeam rechecks confidential sensitivity under Relation FOR SHARE lock and revokeGrant uses conditional CAS updateMany', async () => {
    const rawSqls: string[] = [];
    const prisma: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        rawSqls.push(strings.join('?'));
        return [];
      }),
      team: {
        findFirst: vi.fn(async () => ({ id: 't-1', status: 'active', deletedAt: null, leaderId: 'u-mgr', departmentId: 'd-1' })),
        findUnique: vi.fn(async () => ({ id: 't-1', status: 'active', deletedAt: null, leaderId: 'u-mgr', departmentId: 'd-1' })),
      },
      relation: {
        findFirst: vi.fn()
          .mockResolvedValueOnce({ id: 'rel-1', sensitivity: 'normal' })
          .mockResolvedValueOnce({ id: 'rel-1', sensitivity: 'confidential' }), // concurrently turned confidential before tx lock
      },
      teamDataGrant: {
        upsert: vi.fn(async () => ({})),
        findUnique: vi.fn(async () => ({ id: 'g-1', revokedAt: null })),
        updateMany: vi.fn()
          .mockResolvedValueOnce({ count: 1 })
          .mockResolvedValueOnce({ count: 0 }),
      },
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-mgr',
          primaryDeptId: 'd-1',
          status: 'active',
          deletedAt: null,
          roles: [{
            roleId: 'role-super-admin',
            departmentId: 'd-1',
            role: { id: 'role-super-admin', name: '总经理', permissions: [{ permission: { scope: '*' } }] },
          }],
        })),
        findMany: vi.fn(async () => []),
      },
      userRole: { findMany: vi.fn(async () => []) },
      role: { findMany: vi.fn(async () => []) },
      permission: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      dataScopeRule: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
      teamMember: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
      auditLog: { create: vi.fn(async () => ({})) },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };

    const svc = createTeamShareService(prisma);
    const manager = makeActor({ userId: 'u-mgr', roles: ['super_admin'], roleIds: [], permissions: ['*'], companyId: undefined } as any);

    const res = await svc.grantEntitiesToTeam(manager, 't-1', [{ entityType: 'relation', entityId: 'rel-1', permission: 'read' }]);
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('SENSITIVE_ENTITY_NOT_SHAREABLE');
    expect(rawSqls.some(sql => sql.includes('"Relation"') && sql.includes('FOR SHARE'))).toBe(true);
    expect(prisma.teamDataGrant.upsert).not.toHaveBeenCalled();

    const rev1 = await svc.revokeGrant(manager, 't-1', 'relation', 'rel-1', '结束共享');
    const rev2 = await svc.revokeGrant(manager, 't-1', 'relation', 'rel-1', '并发重复撤销');
    expect(rev1).toEqual({ ok: true, data: { revoked: true } });
    expect(rev2).toEqual({ ok: true, data: { revoked: false } });
  });

  it('AW2-15: exempts quality-correction procurement.rejectReceived and terminal inventory.quarantine.dispose at MAX_STOCK_MOVEMENTS (Wave BN2-05 & BO2-05)', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.orders.push({ id: 'ord-1', code: 'SO-1', customerId: 'c-1', customer: 'Buyer', type: 'fabric', currency: 'USD', amount: 1000, createdAt: NOW, due: '2026-12-01', progress: 0, state: '执行中', tone: 'accent', owner: 'Owner', ownerId: 'u-owner' } as any);
    state.fulfillment.purchases.push({ id: 'po-1', code: 'PO-1', orderId: 'ord-1', lineId: 'ol-1', supplierId: 'sup-1', supplier: 'Mill', kind: 'material', currency: 'CNY', quantity: 100, received: 50, rejected: 0, price: 10, unit: '米', terms: 'TT', due: '2026-11-20', state: 'approved' } as any);
    state.fulfillment.receipts.push({ id: 'rc-1', purchaseId: 'po-1', quantity: 50, rejected: 0, destination: 'warehouse', location: 'A1', at: NOW, actor: 'Owner' } as any);
    state.fulfillment.stock.push({ id: 'st-1', receiptId: 'rc-1', purchaseId: 'po-1', orderId: 'ord-1', lineId: 'ol-1', name: 'Cloth', unit: '米', available: 50, onHand: 50, locked: 10, positions: [{ location: 'A1', available: 50 }] } as any);
    // Fill movements to MAX_STOCK_MOVEMENTS with one quarantine return entry at index 0
    const returnMv = { id: 'mv-ret-1', stockId: 'st-1', kind: 'return', quantity: 10, quarantinedQuantity: 10, quarantineTaskId: 'qc-q1', location: 'A1', person: 'Owner', note: '退回隔离', at: NOW, actor: 'Owner' };
    state.fulfillment.stockMovements = [returnMv as any, ...Array.from({ length: MAX_STOCK_MOVEMENTS - 1 }, (_, i) => ({ id: `mv-${i}`, stockId: 'st-1', kind: 'in', quantity: 1, location: 'A1', person: 'Owner', note: '', at: NOW, actor: 'Owner' } as any))];
    state.fulfillment.qcTasks.push({ id: 'qc-q1', code: 'QC-Q1', source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'ol-1' }, domain: 'fabric', kind: 'quarantine', quarantine: { returnId: 'mv-ret-1', stockId: 'st-1', quantity: 10, unit: '米', name: 'Cloth' }, state: 'blocked', reportIds: ['qr-1'] } as any);
    state.fulfillment.qcReports.push({ id: 'qr-1', taskId: 'qc-q1', result: 'reject', at: NOW, actor: 'QC' } as any);

    // Wave BO2-05: 收货后转拒收属质量纠偏 / 退出可用库存路径，豁免库存流水容量上限以防死锁
    const rej = applyFulfillmentCommand(state, {
      type: 'fulfillment.procurement.rejectReceived',
      payload: { receiptId: 'rc-1', quantity: 5, location: '隔离区', evidence: '复检不合格' },
    }, baseCtx());
    expect(rej.purchaseId).toBe('po-1');
    expect(state.fulfillment.stock[0].available).toBe(45);

    // 普通出库仍受库存流水容量上限保护
    expect(() =>
      applyFulfillmentCommand(state, {
        type: 'fulfillment.inventory.move',
        payload: { id: 'st-1', kind: 'issue', quantity: 1, location: '车间', person: '领料员', note: '领料' },
      }, baseCtx()),
    ).toThrow(/库存流水数量已达上限/);

    // Wave BN2-05: 隔离料释放 / 退供应商 / 报废属终态清理路径，豁免库存流水容量上限以防死锁
    const disposed = applyFulfillmentCommand(state, {
      type: 'fulfillment.inventory.quarantine.dispose',
      payload: { returnId: 'mv-ret-1', decision: 'scrap', evidence: '报废处理' },
    }, baseCtx());
    expect(disposed.stockId).toBe('st-1');
    expect(state.fulfillment.stock[0].locked).toBe(0);
  });
});
