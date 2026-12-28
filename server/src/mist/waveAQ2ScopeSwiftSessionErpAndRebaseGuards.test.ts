import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as contract from '../shared/mistWorkspace';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyDataScope, scopedVisibility, writableScopeCustomers, type MistDataScope } from '../shared/mistDataScopeCore';
import { maskAgentBankValue, maskCommandOutputText, projectState } from './access';
import { updateOrganizationDepartment } from '../hr/organizationService';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createPlatformRouter } from '../platform/route';
import { createAdminRouter } from '../admin/route';
import { createAuthService } from '../auth/service';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';

vi.mock('./context', () => ({
  mistApprovalAuthority: async () => ({
    supplier: {},
    claimReviewerId: 'reviewer',
    businessReviewerId: 'reviewer',
    orderReviewerIds: { garment: ['reviewer'], fabric: ['reviewer'] },
  }),
  mistQcTransferAuthority: async () => ({ qcAssigneeIds: { garment: [], fabric: [] } }),
}));

const COMPANY_ID = '77777777-7777-4777-8777-777777777777';

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `aq2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-20T08:00:00Z',
    actorId: 'u-owner',
    actorName: 'Owner',
    members: [
      { id: 'u-owner', name: 'Owner', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-sales-a', name: 'Sales A', active: true, groups: ['fabric'] },
      { id: 'u-sales-b', name: 'Sales B', active: true, groups: ['fabric'] },
    ],
    ...overrides,
  };
}

function makeBaseState(): MistState {
  const ctx = baseCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-20T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.customers.push(
    {
      id: 'cust-a', name: 'Alpha Buyer', code: 'CA', country: 'SE', city: 'Stockholm', industry: 'Apparel',
      owner: 'Sales A', ownerId: 'u-sales-a', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB',
      categories: '面料', creditLimit: 100000, since: '2026-01-01',
    },
    {
      id: 'cust-b', name: 'Beta Private Buyer', code: 'CB', country: 'US', city: 'NYC', industry: 'Apparel',
      owner: 'Sales B', ownerId: 'u-sales-b', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB',
      categories: '面料', creditLimit: 100000, since: '2026-01-01',
      handovers: [{ id: 'ho-b', fromUserId: 'u-owner', fromName: 'Owner', toUserId: 'u-sales-b', toName: 'Sales B', reason: 'Private handover', at: ctx.now, actor: 'Owner' }] as any,
    },
  );
  state.contacts.push({
    id: 'ct-b', customerId: 'cust-b', name: 'Secret Contact B', role: 'VP', email: 'secret-b@example.com', phone: '+1-555-0100', tone: 'accent',
  });
  state.market.products.push({
    id: 'prod-1', sku: 'SKU-FAB-1', name: 'Merino Twill', category: 'fabric', status: 'active', unit: '米',
    specification: '300g', cost: '5', currency: 'USD', costPrice: '5', costCurrency: 'USD', costUnit: '米', fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
  } as any);
  state.market.suppliers.push({
    id: 'sup-1', code: 'S1', name: 'Mill Alpha', type: '面料厂', country: 'CN', address: 'Zone A',
    capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 20, status: 'active',
    contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
    bankAccounts: [{ id: 'sba-1', currency: 'USD', bankName: 'ICBC', accountName: 'Mill Alpha Co', accountNo: '6222021234567890123', verification: 'Verified by phone', addedAt: ctx.now, addedBy: 'Owner', state: 'active' }],
  } as any);
  state.market.relations.push(
    { id: 'rel-b', category: 'Customer', customerId: 'cust-b', supplierId: '', name: 'Beta Private Buyer', country: 'US', address: '', aliases: [], status: 'active', contacts: [{ id: 'ct-b', name: 'Secret Contact B', role: 'VP', email: 'secret-b@example.com', phone: '+1-555-0100', primary: true }], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'rel-sup-1', category: 'Supplier', customerId: '', supplierId: 'sup-1', name: 'Mill Alpha', country: 'CN', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
  );
  state.crm.followUps.push({
    id: 'fu-b', customerId: 'cust-b', date: '2026-10-15', channel: 'email', summary: 'Private negotiation B',
    nextAction: '', actor: 'Sales B', actorId: 'u-sales-b', createdAt: ctx.now, fileIds: [],
  } as any);
  state.fulfillment.warehouses = [
    { id: 'wh-1', code: 'WH-1', name: 'Main Warehouse', address: 'A', active: true, default: true },
    { id: 'wh-2', code: 'WH-2', name: 'Backup Warehouse', address: 'B', active: true },
  ];
  state.orders.push({
    id: 'ord-1', code: 'SO-1', customerId: 'cust-a', customer: 'Alpha Buyer', type: 'fabric', season: 'AW26',
    currency: 'USD', amount: 10000, qty: 100, due: '2026-12-01', owner: 'Sales A', ownerId: 'u-sales-a',
    state: '草稿', tone: 'neutral', progress: 0, createdAt: ctx.now,
    governance: {
      status: 'draft',
      contract: {
        kind: 'external', poNumber: 'PO-1', paymentMethod: 'TT', paymentNote: 'TT 30',
        depositPercent: 30, preShipmentPercent: 100, incoterm: 'FOB', deliveryPlace: 'Shanghai',
        overPercent: 5, shortPercent: 5, confirmationFileIds: ['file-po-1'],
      },
      rounds: [],
    },
  } as any);
  state.files.push({ id: 'file-po-1', name: 'PO-1.pdf', size: 1024, type: 'application/pdf', uploadedAt: ctx.now, uploadedBy: 'Sales A' } as any);
  state.orderLines.push({ id: 'line-1', orderId: 'ord-1', name: 'Merino Twill', style: 'MT-1', img: 'clay', qty: 100, unit: '米', price: 100 } as any);
  return state;
}

describe('Wave AQ2 BE 0-DDL scope, SWIFT/BIC, session revocation, ERP & rebase guards', () => {
  let fileDir = '';

  beforeEach(async () => {
    fileDir = await mkdtemp(path.join(tmpdir(), 'bambook-aq2-'));
  });

  afterEach(async () => {
    if (fileDir) await rm(fileDir, { recursive: true, force: true });
  });

  it('AQ2-01 [P0]: unapproved Sent/Accepted quotation does NOT bypass A1 private contact firewall or writable customer gate', async () => {
    let state = makeBaseState();
    const salesScope: MistDataScope = {
      actorId: 'u-sales-a',
      userIds: ['u-sales-a'],
      teamIds: [],
      lines: ['fabric'],
    };
    const salesCtx = baseCtx({ actorId: 'u-sales-a', actorName: 'Sales A' });
    // Real 2-step zero-approval exploit: create draft quotation for private customer cust-b, then mark Sent without approval
    const qCreated = applyMistCommand(state, {
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: 'cust-b', currency: 'USD', season: 'AW26', validUntil: '2026-12-31',
          deliveryTerms: 'FOB Shanghai', paymentTerms: 'TT 30', note: '', fileIds: [],
          lines: [{ productId: 'prod-1', name: 'Merino Twill', style: 'MT-1', specification: '300g', qty: '100', unit: '米', price: '10', cost: '5' }],
        },
      },
    } as any, salesCtx);
    state = qCreated.state;
    const qId = String(qCreated.result.id);
    state = applyMistCommand(state, {
      type: 'market.quotation.status',
      payload: { id: qId, status: 'Sent', evidence: 'Sent by email' },
    } as any, salesCtx).state;

    const scoped = applyDataScope(state, salesScope);
    expect(scoped.market.quotations.some(q => q.id === qId)).toBe(true);
    expect(scoped.contacts.some(c => c.customerId === 'cust-b')).toBe(false);
    expect(scoped.market.relations.find(r => r.customerId === 'cust-b')?.contacts).toEqual([]);
    expect((scoped.customers.find(c => c.id === 'cust-b') as any)?.handovers).toEqual([]);
    expect(scoped.crm.followUps.some(f => f.customerId === 'cust-b')).toBe(false);
    expect(writableScopeCustomers(state, salesScope, scopedVisibility(state, salesScope, false)).has('cust-b')).toBe(false);

    // Repository write gate rejects crm.followUp.save on cust-b
    const db = new MemoryMistDatabase();
    const auth = testAuthority();
    auth.users.get('owner')!.permissions = ['*'];
    auth.users.set('u-sales-a', { active: true, permissions: ['quotations:read', 'quotations:write', 'relations:read', 'relations:write', 'orders:read'] });
    for (const uid of ['owner', 'u-sales-a']) db.companyMembers.push({ companyId: COMPANY_ID, userId: uid, status: 'active' });
    const files = new MistPrivateFiles(fileDir);
    const owner: any = { ...testActor('owner'), companyId: COMPANY_ID };
    const salesActor: any = {
      ...testActor('u-sales-a'),
      displayName: 'Sales A',
      companyId: COMPANY_ID,
      roles: ['role-sales'],
      permissions: ['quotations:read', 'quotations:write', 'relations:read', 'relations:write', 'orders:read'],
    };
    const repo = new MistRepository(db as any, contract, files, auth.authorize, () => new Date('2026-10-20T08:00:00Z'));
    const created = await repo.create(owner, { name: 'AQ2 Scope Co', template: 'empty' });
    const raw = db.workspaces.get(created.id)!;
    raw.state = state;

    const scopedRepo = new MistRepository(db as any, contract, files, auth.authorize, () => new Date('2026-10-20T08:00:00Z'), async () => salesScope);
    await expect(
      scopedRepo.execute(salesActor, created.id, {
        requestId: 'req-fu-exploit',
        expectedRevision: raw.revision,
        command: {
          type: 'crm.followUp.save',
          payload: { input: { customerId: 'cust-b', date: '2026-10-20', channel: 'email', summary: 'Sneak in' } },
        } as any,
      }),
    ).rejects.toMatchObject({ status: 404 });

    // Once manager-approved, cust-b IS legitimately accessible
    const targetQ = state.market.quotations.find(q => q.id === qId) as any;
    targetQ.approval = { status: 'approved', actorId: 'u-owner', actor: 'Owner', at: '2026-10-20T09:00:00Z', note: 'ok' };
    expect(writableScopeCustomers(state, salesScope, scopedVisibility(state, salesScope, false)).has('cust-b')).toBe(true);
    expect(applyDataScope(state, salesScope).contacts.some(c => c.customerId === 'cust-b')).toBe(true);
  });

  it('AQ2-02: maskAgentBankValue, maskCommandOutputText, and paymentRequestReadRecord mask SWIFT/BIC variants', () => {
    const maskedObj = maskAgentBankValue({
      summary: 'Please remit to SWIFT / BIC: BKCHCNBJXXX or SWIFT CODE: ICBKCNBJ or BIC: DEUTDEFFXXX',
      snapshot: [{ label: 'BIC', value: 'BKCHCNBJXXX' }, { label: 'BIC Code', value: 'DEUTDEFFXXX' }],
    }) as any;
    expect(maskedObj.summary).not.toContain('BKCHCNBJXXX');
    expect(maskedObj.summary).not.toContain('ICBKCNBJ');
    expect(maskedObj.summary).not.toContain('DEUTDEFFXXX');
    expect(maskedObj.snapshot[0].value).toBe('****');
    expect(maskedObj.snapshot[1].value).toBe('****');

    const agentActor: any = { ...testActor('owner'), actorKind: 'agent', permissions: ['*'], agentIdentity: { id: 'ag-1', name: 'Bot', mode: 'read' } };
    const cmdOut = maskCommandOutputText(agentActor, 'order.document.generate', 'Wire instruction: SWIFT / BIC: BKCHCNBJXXX');
    expect(cmdOut).not.toContain('BKCHCNBJXXX');
    expect(cmdOut).toContain('SWIFT 已隐藏');

    const state = makeBaseState();
    state.payables.requests.push({
      id: 'pr-1', code: 'PR-1', purpose: 'bill', supplierId: 'sup-1', supplier: 'Mill Alpha',
      currency: 'USD', amount: 500, state: 'pending', requesterId: 'u-owner', requester: 'Owner',
      submittedAt: '2026-10-20T08:00:00Z', lines: [],
      payee: { accountName: 'Mill Alpha', bankName: 'ICBC', accountNo: '6222021234567890123' },
      snapshot: [{ label: 'BIC Code', value: 'BKCHCNBJXXX' }],
    } as any);
    const projected = projectState(state, agentActor);
    const reqRow = projected.state.payables.requests[0] as any;
    expect(reqRow.snapshot[0].value).toBe('****');
  });

  it('AQ2-03: PATCH /api/platform/companies/:id revokes sessions of active members on status change', async () => {
    const updatedMetas: Record<string, any> = {};
    const fakeTx = {
      $queryRawUnsafe: vi.fn(async () => []),
      company: {
        update: vi.fn(async ({ data }: any) => ({ id: COMPANY_ID, name: 'Co', status: data.status, plan: 'standard', seatLimit: 10 })),
      },
      companyMember: {
        count: vi.fn(async () => 1),
        findMany: vi.fn(async () => [{ userId: 'u-m1' }, { userId: 'u-m2' }]),
      },
      userAccount: {
        findMany: vi.fn(async () => [
          { id: 'u-m1', metadata: {} },
          { id: 'u-m2', metadata: { existing: 1 } },
        ]),
        update: vi.fn(async ({ where, data }: any) => { updatedMetas[where.id] = data.metadata; return {}; }),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const fakePrisma: any = {
      $transaction: vi.fn(async (fn: any) => fn(fakeTx)),
      userAccount: {
        findUnique: vi.fn(async () => ({ id: 'u-plat', email: 'plat@example.com', displayName: 'Plat', status: 'active', deletedAt: null, platformRole: 'platform_admin', metadata: {}, userRoles: [] })),
      },
      companyMember: { findMany: vi.fn(async () => []) },
      company: { findUnique: vi.fn(async () => null) },
    };
    const authService = createAuthService();
    const token = authService.signToken({
      userId: 'u-plat', email: 'plat@example.com', displayName: 'Plat',
      roles: [SYSTEM_ROLE_IDS.SUPER_ADMIN], permissions: ['*'], platformRole: 'platform_admin',
    });
    const app = express();
    app.use(express.json());
    app.use('/api/platform', createPlatformRouter({ prisma: fakePrisma, authService } as any));

    const res = await request(app)
      .patch(`/api/platform/companies/${COMPANY_ID}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'suspended' });
    expect(res.status).toBe(200);
    expect(typeof updatedMetas['u-m1']?.sessionsRevokedAt).toBe('string');
    expect(typeof updatedMetas['u-m2']?.sessionsRevokedAt).toBe('string');
    expect(updatedMetas['u-m2']?.existing).toBe(1);
  });

  it('AQ2-04: updateOrganizationDepartment revokes sessions when businessAttributes change without headId change', async () => {
    const updatedAt = new Date('2026-10-20T08:00:00.000Z');
    const updatedMetas: Record<string, any> = {};
    const fakeTx = {
      department: {
        findUnique: vi.fn(async () => ({
          id: 'dept-1', companyId: COMPANY_ID, parentId: 'root-co', name: 'Fabric Dept', status: 'active',
          headId: 'u-head', metadata: { businessAttributes: ['fabric_business'] }, updatedAt,
        })),
        findFirst: vi.fn(async () => null),
        updateMany: vi.fn(async () => ({ count: 1 })),
        findUniqueOrThrow: vi.fn(async () => ({
          id: 'dept-1', companyId: COMPANY_ID, parentId: 'root-co', name: 'Fabric Dept', status: 'active',
          headId: 'u-head', metadata: { businessAttributes: ['fabric_qc'] }, updatedAt: new Date(updatedAt.getTime() + 1000),
        })),
      },
      userAccount: {
        findMany: vi.fn(async ({ where }: any) => {
          if (where?.id?.in) {
            return (where.id.in as string[]).map(id => ({ id, metadata: {} }));
          }
          return [{ id: 'u-member-1' }];
        }),
        update: vi.fn(async ({ where, data }: any) => { updatedMetas[where.id] = data.metadata; return {}; }),
      },
      userRole: { findMany: vi.fn(async () => [{ userId: 'u-role-1' }]) },
      employeeProfile: { findMany: vi.fn(async () => [{ userId: 'u-emp-1' }]) },
    };
    const fakePrisma: any = { $transaction: vi.fn(async (fn: any) => fn(fakeTx)) };

    await runWithCompanyContext(COMPANY_ID, async () => {
      await updateOrganizationDepartment(fakePrisma, 'dept-1', {
        name: 'Fabric Dept',
        businessAttributes: ['fabric_qc'],
        expectedUpdatedAt: updatedAt.toISOString(),
      });
    });

    for (const uid of ['u-head', 'u-member-1', 'u-role-1', 'u-emp-1']) {
      expect(typeof updatedMetas[uid]?.sessionsRevokedAt).toBe('string');
    }
  });

  it('AQ2-05, AQ2-06, AQ2-12, AQ2-13: final-settlement blocks sendWarehouse/receive/return, disabled target WH blocks transfer.receive, voided invoice blocks writeoff.reverse, supplier.bank.save allows SWIFT update', () => {
    let state = makeBaseState();
    const ctx = baseCtx();
    const submitCtx = baseCtx({
      actorId: 'u-sales-a', actorName: 'Sales A',
      authority: { orderReviewerIds: { fabric: ['u-owner'], garment: ['u-owner'] } },
    } as any);
    const approveCtx = baseCtx({
      actorId: 'u-owner', actorName: 'Owner',
      authority: { orderReviewerIds: { fabric: ['u-owner'], garment: ['u-owner'] } },
    } as any);
    state = applyMistCommand(state, { type: 'order.governance.submit', payload: { orderId: 'ord-1' } } as any, submitCtx).state;
    state = applyMistCommand(state, { type: 'order.governance.decide', payload: { id: 'ord-1', decision: 'approved', note: 'approved' } } as any, approveCtx).state;
    state.fulfillment.purchases.push({
      id: 'po-1', code: 'CG-1', orderId: 'ord-1', lineId: 'line-1', supplierId: 'sup-1', supplier: 'Mill Alpha',
      requesterId: 'u-owner', state: 'approved', currency: 'USD', unit: '米', quantity: 100, price: 50,
      received: 50, kind: 'fabric', domain: 'fabric',
      offlineSend: { at: ctx.now, actor: 'Owner', channel: 'email', evidence: 'sent' },
      supplierConfirmation: { at: ctx.now, actor: 'Owner', evidence: 'confirmed' },
    } as any);
    state.fulfillment.receipts.push({
      id: 'rc-1', code: 'RC-1', purchaseId: 'po-1', orderId: 'ord-1', lineId: 'line-1',
      quantity: 50, rejected: 10, destination: 'warehouse', warehouseId: 'wh-1', location: 'A1',
      date: '2026-10-18', evidence: 'ok', fileIds: [], at: ctx.now, actor: 'Owner',
    } as any);
    state.payables.settlements.push({
      id: 'st-final', code: 'ST-FINAL', purchaseId: 'po-1', purchaseCode: 'CG-1', supplierId: 'sup-1', supplier: 'Mill Alpha',
      currency: 'USD', amount: 2500, final: true, state: 'confirmed', receiptIds: ['rc-1'], disputes: [],
      submittedAt: ctx.now, submittedBy: 'Owner',
    } as any);

    // AQ2-05: final settlement blocks sendWarehouse, receive, return
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.sendWarehouse',
      payload: { id: 'po-1', warehouseId: 'wh-1', quantity: 10, evidence: 'late ship' },
    } as any, ctx)).toThrow(/最终结算/);

    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.receive',
      payload: { id: 'po-1', quantity: 10, rejected: 0, destination: 'warehouse', warehouseId: 'wh-1', location: 'A1', date: '2026-10-20', evidence: 'late rec', fileIds: [] },
    } as any, ctx)).toThrow(/最终结算/);

    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.return',
      payload: { receiptId: 'rc-1', quantity: 5, disposition: 'noReplace', date: '2026-10-20', evidence: 'late ret' },
    } as any, ctx)).toThrow(/最终结算/);

    // AQ2-06: transfer.receive rejects when target warehouse was deactivated while in transit
    state.fulfillment.stock.push({
      id: 'stk-1', code: 'STK-1', name: 'Merino Twill', unit: '米', quantity: 50, available: 30, locked: 0,
      warehouseId: 'wh-1', location: 'A1', positions: [{ location: 'A1', available: 30 }],
      orderId: 'ord-1', lineId: 'line-1', purchaseId: 'po-1', receiptId: 'rc-1',
    } as any);
    (state.fulfillment as any).stockTransfers = [{
      id: 'trf-1', code: 'TRF-1', stockId: 'stk-1', fromWarehouseId: 'wh-1', fromLocation: 'A1',
      toWarehouseId: 'wh-2', toLocation: 'B1', quantity: 20, carrier: 'Truck', note: 'move',
      state: 'inTransit', sentAt: ctx.now, sentBy: 'Owner',
    }];
    state.fulfillment.warehouses[1].active = false;
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.stock.transfer.receive',
      payload: { id: 'trf-1', note: 'arrived' },
    } as any, ctx)).toThrow(/启用中的仓库/);

    // AQ2-12: finance.receivable.writeoff.reverse rejects on voided invoice
    state.invoices.push({
      id: 'inv-void', code: 'INV-VOID', orderId: 'ord-1', order: 'SO-1', customerId: 'cust-a', customer: 'Alpha Buyer',
      amount: 1000, open: 0, currency: 'USD', due: '2026-11-01', financeStatus: 'confirmed',
      voidedAt: ctx.now, voidReason: 'voided',
      writeoffs: [{ id: 'wo-1', kind: 'difference', amount: 5, currency: 'USD', reason: 'diff', at: ctx.now, actor: 'Owner' }],
    } as any);
    expect(() => applyMistCommand(state, {
      type: 'finance.receivable.writeoff.reverse',
      payload: { invoiceId: 'inv-void', writeoffId: 'wo-1', reason: 'undo' },
    } as any, ctx)).toThrow(/已作废或未确认应收/);

    // AQ2-13: market.supplier.bank.save allows adding/changing SWIFT on same accountNo/bankName/accountName
    const res = applyMistCommand(state, {
      type: 'market.supplier.bank.save',
      payload: {
        supplierId: 'sup-1', currency: 'USD', accountName: 'Mill Alpha Co', bankName: 'ICBC',
        accountNo: '6222021234567890123', swift: 'ICBKCNBJXXX', verification: 'Confirmed via signed letter',
      },
    } as any, ctx);
    expect(res.result.id).toBeTruthy();
    const activeAcct = res.state.market.suppliers[0].bankAccounts?.find(a => a.state === 'active' && a.currency === 'USD');
    expect(activeAcct?.swift).toBe('ICBKCNBJXXX');
  });

  it('AQ2-07..11,14: rebase guards reject stale order.governance.submit, finance.period.reopen, finance.importReceipts, and opening.receivable.import', async () => {
    const db = new MemoryMistDatabase();
    const auth = testAuthority();
    auth.users.get('owner')!.permissions = ['*'];
    auth.users.set('reviewer', { active: true, permissions: ['*'] });
    const files = new MistPrivateFiles(fileDir);
    const owner = testActor('owner');
    const repo = new MistRepository(db as any, contract, files, auth.authorize, () => new Date('2026-10-20T08:00:00Z'));
    const created = await repo.create(owner, { name: 'AQ2 Rebase Co', seed: 'empty' });
    const raw = db.workspaces.get(created.id)!;
    raw.state = makeBaseState();
    raw.state.periodCloses = [{ month: '2026-09', status: 'closed', closedAt: '2026-10-01T00:00:00Z', closedBy: 'Owner', note: 'closed' }] as any;
    const baseRev = raw.revision;

    // Advance revision by editing order line price concurrently
    const advanced = await repo.execute(owner, created.id, {
      requestId: 'req-adv-line',
      expectedRevision: baseRev,
      command: {
        type: 'order.governance.saveDraft',
        payload: {
          orderId: 'ord-1',
          input: raw.state.orders[0].governance!.contract,
          lines: [{ id: 'line-1', name: 'Merino Twill', style: 'MT-1', img: 'clay', qty: 100, unit: '米', price: 120 }],
        },
      } as any,
    });

    // AQ2-07: stale order.governance.submit must conflict (409) instead of silently submitting new price
    await expect(
      repo.execute(owner, created.id, {
        requestId: 'req-stale-submit',
        expectedRevision: baseRev,
        command: { type: 'order.governance.submit', payload: { orderId: 'ord-1' } } as any,
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Submitting at the fresh revision succeeds (proving the 409 above came from rebase/erpReadKeys, not a pre-check failure)
    const freshSubmit = await repo.execute(owner, created.id, {
      requestId: 'req-fresh-submit',
      expectedRevision: advanced.workspace.revision,
      command: { type: 'order.governance.submit', payload: { orderId: 'ord-1' } } as any,
    });
    expect(freshSubmit.workspace.state.orders[0].governance?.status).toBe('pending');

    // AQ2-10: finance.period.reopen, finance.importReceipts, opening.receivable.import are NON_REBASABLE_COMMAND on stale revision
    await expect(
      repo.execute(owner, created.id, {
        requestId: 'req-stale-reopen',
        expectedRevision: baseRev,
        command: { type: 'finance.period.reopen', payload: { month: '2026-09', reason: 'fix' } } as any,
      }),
    ).rejects.toMatchObject({ status: 409 });

    await expect(
      repo.execute(owner, created.id, {
        requestId: 'req-stale-import',
        expectedRevision: baseRev,
        command: { type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-10-20', payer: 'Alpha', amount: 100, currency: 'USD', ref: 'R1' }] } } as any,
      }),
    ).rejects.toMatchObject({ status: 409 });

    await expect(
      repo.execute(owner, created.id, {
        requestId: 'req-stale-opening-ar',
        expectedRevision: baseRev,
        command: { type: 'opening.receivable.import', payload: { rows: [] } } as any,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('AQ2-15: non-company admin PATCH /users/:id (departmentId) and PATCH /users/:id/roles revoke sessions', async () => {
    const updatedUserPayloads: any[] = [];
    const fakePrisma: any = {
      department: { findUnique: vi.fn(async () => ({ id: 'dept-2', parentId: 'root-co', status: 'active' })) },
      userAccount: {
        findUnique: vi.fn(async () => ({ id: 'u-target', email: 't@example.com', status: 'active', primaryDeptId: 'dept-1', metadata: { existing: true } })),
        update: vi.fn(async ({ data }: any) => { updatedUserPayloads.push(data); return {}; }),
      },
      userRole: {
        findMany: vi.fn(async () => []),
        deleteMany: vi.fn(async () => ({})),
        create: vi.fn(async () => ({})),
      },
      role: {
        findFirst: vi.fn(async () => ({ id: 'role-sales', name: 'Sales' })),
        findUnique: vi.fn(async () => ({ id: 'role-sales', name: 'Sales' })),
      },
      auditLog: { create: vi.fn(async () => ({})) },
      $transaction: vi.fn(async (fn: any) => fn(fakePrisma)),
    };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).actor = { userId: 'u-owner', roles: [SYSTEM_ROLE_IDS.SUPER_ADMIN], permissions: ['*'] };
      next();
    });
    app.use('/api/admin', createAdminRouter({ prisma: fakePrisma, requireAuth: false }));

    const r1 = await request(app).patch('/api/admin/users/u-target').send({ departmentId: 'dept-2' });
    expect(r1.status).toBe(200);
    expect(typeof updatedUserPayloads[0]?.metadata?.sessionsRevokedAt).toBe('string');

    const r2 = await request(app).patch('/api/admin/users/u-target/roles').send({ roles: ['role-sales'] });
    expect(r2.status).toBe(200);
    expect(typeof updatedUserPayloads[1]?.metadata?.sessionsRevokedAt).toBe('string');
  });
});
