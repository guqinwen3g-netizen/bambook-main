import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createMistState, applyMistCommand, mistCommandPermission, type MistContext } from '../shared/mistWorkspace';
import { applyPayablesCommand } from '../shared/mistPayables';
import { applyFulfillmentCommand } from '../shared/mistFulfillment';
import { applyDataScope } from '../shared/mistDataScopeCore';
import { projectState, projectReviewEscalation } from './access';
import { agentGet } from './agentRead';
import { MistRepository } from './repository';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { updateOrganizationDepartment } from '../hr/organizationService';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createPlatformRouter } from '../platform/route';
import { createAdminRouter } from '../admin/route';
import { createHRRouter } from '../hr/route';
import { createHrService } from '../hr/hrService';
import { createAuthService } from '../auth/service';
import type { TokenPayload } from '../auth/tokenHelpers';

const NOW = '2026-10-15T08:00:00.000Z';

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `av2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: NOW,
    actorId: 'u-owner',
    actorName: 'Owner',
    members: [
      { id: 'u-owner', name: 'Owner', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-sales-a', name: 'Sales A', active: true, groups: ['fabric'] },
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
    permissions: ['orders:read', 'relations:read', 'vouchers:read'],
    departmentIds: ['dept-a'],
    companyId: 'co-1',
    ...overrides,
  } as TokenPayload;
}

describe('Wave AV2 backend 0-DDL payables BFS, dual-relation scope, bank/review masking, locks & domain guards', () => {
  it('AV2-01: multi-settlement merged bill blocks advance cascade across connected settlements into closed month or overpaid sibling', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.market.suppliers.push({
      id: 'sup-1',
      code: 'SUP-1',
      name: 'Factory One',
      type: '工厂',
      country: 'CN',
      address: 'Addr',
      capabilities: '',
      capacity: 1000,
      capacityUnit: '米',
      leadDays: 10,
      status: 'active',
      blockReason: '',
      contacts: [],
      fileIds: [],
      note: '',
      createdAt: NOW,
      updatedAt: NOW,
      bankAccounts: [{
        id: 'ba-1',
        currency: 'CNY',
        accountName: 'Factory One',
        bankName: 'Bank A',
        accountNo: '6222000011112222',
        verification: 'ok',
        addedAt: NOW,
        addedBy: 'Owner',
        state: 'active',
      }],
    } as any);
    state.fulfillment.purchases.push(
      { id: 'po-1', code: 'PO-1', supplierId: 'sup-1', supplier: 'Factory One', currency: 'CNY', quantity: 120, unit: '米', price: 10, state: 'approved', received: 120 } as any,
      { id: 'po-2', code: 'PO-2', supplierId: 'sup-1', supplier: 'Factory One', currency: 'CNY', quantity: 100, unit: '米', price: 10, state: 'approved', received: 100 } as any,
    );
    state.payables = {
      bills: [
        {
          id: 'b1',
          code: 'AP-B1',
          supplierId: 'sup-1',
          supplier: 'Factory One',
          invoiceNo: 'INV-B1',
          invoiceDate: '2026-10-05',
          amount: 1000,
          taxAmount: 0,
          taxRate: '0%',
          currency: 'CNY',
          due: '2026-11-05',
          dueBasis: 'TT',
          state: 'open',
          lines: [
            { purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'material', amount: 600, settlementId: 's1', settlementCode: 'ST-1', linkedAt: '2026-10-05T08:00:00.000Z' },
            { purchaseId: 'po-2', purchaseCode: 'PO-2', kind: 'material', amount: 400, settlementId: 's2', settlementCode: 'ST-2', linkedAt: '2026-10-05T08:00:00.000Z' },
          ],
          fileIds: [],
          registeredAt: '2026-10-05T08:00:00.000Z',
          registeredBy: 'Owner',
        },
        {
          id: 'b2',
          code: 'AP-B2',
          supplierId: 'sup-1',
          supplier: 'Factory One',
          invoiceNo: 'INV-B2',
          invoiceDate: '2026-09-10',
          amount: 400,
          taxAmount: 0,
          taxRate: '0%',
          currency: 'CNY',
          due: '2026-10-10',
          dueBasis: 'TT',
          state: 'open',
          lines: [
            { purchaseId: 'po-2', purchaseCode: 'PO-2', kind: 'material', amount: 400, settlementId: 's2', settlementCode: 'ST-2', linkedAt: '2026-09-10T08:00:00.000Z' },
          ],
          fileIds: [],
          registeredAt: '2026-09-10T08:00:00.000Z',
          registeredBy: 'Owner',
        },
      ],
      settlements: [
        { id: 's1', code: 'ST-1', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 'sup-1', supplier: 'Factory One', currency: 'CNY', quantity: 120, unit: '米', amount: 1200, receiptIds: [], state: 'confirmed', final: false, submittedAt: '2026-09-01T08:00:00.000Z', submittedBy: 'Owner', confirmation: { at: '2026-09-01T09:00:00.000Z', actor: 'Owner', prepaymentApplied: 0, deductionAmount: 0 } },
        { id: 's2', code: 'ST-2', purchaseId: 'po-2', purchaseCode: 'PO-2', supplierId: 'sup-1', supplier: 'Factory One', currency: 'CNY', quantity: 80, unit: '米', amount: 800, receiptIds: [], state: 'confirmed', final: false, submittedAt: '2026-09-02T08:00:00.000Z', submittedBy: 'Owner', confirmation: { at: '2026-09-02T09:00:00.000Z', actor: 'Owner', prepaymentApplied: 0, deductionAmount: 0 } },
      ],
      payments: [
        { id: 'sp-direct', paymentId: 'p-direct', code: 'PAY-1', supplierId: 'sup-1', supplier: 'Factory One', date: '2026-10-06', amount: 400, currency: 'CNY', reference: 'REF-DIRECT', fileIds: [], note: '', createdAt: NOW, actor: 'Owner', purpose: 'bill' },
        { id: 'sp-s2-adv', paymentId: 'p-s2-adv', code: 'PAY-2', supplierId: 'sup-1', supplier: 'Factory One', date: '2026-10-06', amount: 400, currency: 'CNY', reference: 'REF-S2', fileIds: [], note: '', createdAt: NOW, actor: 'Owner', purpose: 'settlement', purchaseId: 'po-2', settlementId: 's2' },
      ],
      allocations: [
        { id: 'alloc-1', supplierPaymentId: 'sp-direct', billId: 'b1', amount: 400, currency: 'CNY', at: '2026-10-06T08:00:00.000Z', actor: 'Owner' },
      ],
      reversals: [],
      requests: [
        {
          id: 'req-s1-adv',
          code: 'PR-S1',
          purpose: 'settlement',
          supplierId: 'sup-1',
          supplier: 'Factory One',
          currency: 'CNY',
          amount: 600,
          purchaseId: 'po-1',
          purchaseCode: 'PO-1',
          settlementId: 's1',
          settlementCode: 'ST-1',
          lines: [],
          state: 'approved',
          tier: { code: 't1', label: '常规', threshold: 10000, steps: [] },
          payee: { accountId: 'ba-1', currency: 'CNY', accountName: 'Factory One', bankName: 'Bank A', accountNo: '6222000011112222' },
          decision: { decision: 'approved', actor: 'Owner', at: '2026-10-10T08:00:00.000Z', note: 'ok' },
          requester: 'Owner',
          requesterId: 'u-owner',
          submittedAt: '2026-10-10T08:00:00.000Z',
          reason: 'S1 advance',
          snapshot: [],
          fileIds: [],
          paymentHistory: [],
        },
        {
          id: 'req-b2-bill',
          code: 'PR-B2',
          purpose: 'bill',
          supplierId: 'sup-1',
          supplier: 'Factory One',
          currency: 'CNY',
          amount: 400,
          lines: [{ billId: 'b2', billCode: 'AP-B2', amount: 400 }],
          state: 'approved',
          requester: 'Owner',
          requesterId: 'u-owner',
          submittedAt: '2026-10-10T08:00:00.000Z',
          reason: 'Pay B2',
          snapshot: [],
          fileIds: [],
          paymentHistory: [],
        },
      ],
      plans: [],
      deductions: [],
      prepaymentMoves: [],
    } as any;
    // Closed month 2026-09 protects B2 (recognized 2026-09-10); also B2 has approved PR-B2=400.
    state.periodCloses = [{ month: '2026-09', closedAt: '2026-10-01T00:00:00.000Z', actor: 'Owner', note: '' } as any];

    expect(() =>
      applyPayablesCommand(
        state,
        {
          type: 'payable.payment.register',
          payload: { requestId: 'req-s1-adv', date: '2026-10-12', amount: 600, reference: 'REF-S1-ADV' },
        },
        baseCtx(),
      ),
    ).toThrow(/结账|超付|超过票面/);
  });

  it('AV2-02: applyDataScope strips out-of-scope customer files, screenings, note and hold reason from dual customer+supplier relation', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.customers.push(
      { id: 'c1', code: 'C1', name: 'Visible Buyer', ownerId: 'u-sales-a', owner: 'Sales A' } as any,
      { id: 'c2', code: 'C2', name: 'Foreign Dual Buyer', ownerId: 'u-other', owner: 'Other' } as any,
    );
    state.files.push(
      { id: 'f-cust-secret', name: 'c2-credit-report.pdf', size: 100, type: 'application/pdf', uploadedAt: NOW, uploadedBy: 'Other' } as any,
      { id: 'f-sup-ok', name: 'sup-cert.pdf', size: 100, type: 'application/pdf', uploadedAt: NOW, uploadedBy: 'Owner' } as any,
    );
    state.market.relations.push({
      id: 'rel-dual',
      name: 'Foreign Dual Entity',
      category: 'Customer',
      customerId: 'c2',
      supplierId: 'sup-dual',
      country: 'CN',
      address: '',
      aliases: ['CustAlias', 'SupAlias'],
      status: 'active',
      note: 'SECRET CUSTOMER CREDIT NOTE',
      fileIds: ['f-cust-secret', 'f-sup-ok'],
      screenings: [
        { id: 'scr-cust', kind: 'sanctions', result: 'hit', basis: 'SECRET CUST HIT', screenedOn: '2026-10-01', nextReview: '2027-10-01', fileIds: ['f-cust-secret'], at: NOW, actor: 'Other' },
        { id: 'scr-sup', kind: 'annual', result: 'clear', basis: 'SUP OK', screenedOn: '2026-10-01', nextReview: '2027-10-01', fileIds: ['f-sup-ok'], at: NOW, actor: 'Owner' },
      ],
      hold: { reason: 'SECRET CUSTOMER DEFAULT REASON', at: NOW, actor: 'Other' },
      holdHistory: [{ action: 'freeze', reason: 'SECRET CUSTOMER DEFAULT REASON', at: NOW, actor: 'Other' }],
      holdHistoryKeys: ['cust-hold-1'],
      contacts: [{ id: 'ct1', name: 'Secret Contact', role: 'CFO', email: 'cfo@example.test', phone: '123', primary: true }],
      supplierRelationSource: {
        supplierId: 'sup-dual',
        supplierName: 'Sup Name',
        relation: {
          id: 'rel-sup-orig',
          createdAt: NOW,
          fileIds: ['f-sup-ok'],
          note: 'Supplier public note',
          aliases: ['SupAlias'],
          status: 'active',
          screenings: [{ id: 'scr-sup', kind: 'annual', result: 'clear', basis: 'SUP OK', screenedOn: '2026-10-01', nextReview: '2027-10-01', fileIds: ['f-sup-ok'], at: NOW, actor: 'Owner' }],
          holdHistory: [],
          holdHistoryKeys: [],
        },
        customerAliases: ['CustAlias'],
        customerFileIds: ['f-cust-secret'],
        customerScreeningIds: ['scr-cust'],
        combinedHoldHistoryKeys: ['cust-hold-1'],
      },
      createdAt: NOW,
      updatedAt: NOW,
    } as any);

    const scoped = applyDataScope(state, { actorId: 'u-sales-a', userIds: ['u-sales-a'], teamIds: [] });
    const rel = scoped.market.relations.find(r => r.id === 'rel-dual')!;
    expect(rel.customerId).toBe('');
    expect(rel.note).toBe('Supplier public note');
    expect(rel.fileIds).toEqual(['f-sup-ok']);
    expect(rel.screenings?.map(s => s.id)).toEqual(['scr-sup']);
    expect(rel.hold?.reason).toBe('往来已冻结');
    expect(rel.supplierRelationSource).toBeUndefined();

    // Without suppliers:read, projectState must drop the pure-supplier-projected relation and NOT expose f-cust-secret in files
    const noSupplierActor = makeActor({ permissions: ['orders:read', 'relations:read'] });
    const projected = projectState(
      state,
      noSupplierActor,
      () => createMistState(baseCtx(), 'empty'),
      'u-owner',
      { actorId: 'u-sales-a', userIds: ['u-sales-a'], teamIds: [] },
    );
    expect(projected.state.market.relations.find(r => r.id === 'rel-dual')).toBeUndefined();
    expect(projected.state.files.some(f => f.id === 'f-cust-secret')).toBe(false);
  });

  it('AV2-04 & AV2-05: masks bank details in paymentRequest free text, bankAccount/payable events, and tax_base + confidential supplier in review escalations', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.bankAccounts = [{
      id: 'ba-co',
      code: 'BA-1',
      name: 'Main USD',
      bankName: 'Bank Co',
      accountNo: '8888777766665555',
      swift: 'BKCHCNBJ110',
      currency: 'USD',
      openingDate: '2026-01-01',
      openingBalance: 1000,
      createdAt: NOW,
      actor: 'Owner',
    }];
    state.market.suppliers.push({
      id: 'sup-1',
      code: 'S1',
      name: 'Mill A',
      bankAccounts: [{ id: 'sba-1', currency: 'USD', accountName: 'Mill A', bankName: 'Bank X', accountNo: '6222888899991234', swift: 'ICBKCNBJ330', verification: 'ok', addedAt: NOW, addedBy: 'Owner', state: 'active' }],
    } as any);
    state.platform.fabricCostStandards = [{
      id: 'fcs-1',
      code: 'FCS-1',
      name: 'Standard 1',
      supplierName: 'SecretSpinMillCo',
      currency: 'CNY',
    } as any];
    state.payables = {
      bills: [],
      payments: [],
      allocations: [],
      reversals: [],
      plans: [],
      settlements: [],
      deductions: [],
      prepaymentMoves: [],
      requests: [{
        id: 'pr-1',
        code: 'PR-1',
        purpose: 'bill',
        supplierId: 'sup-1',
        supplier: 'Mill A',
        currency: 'USD',
        amount: 500,
        lines: [],
        state: 'pending',
        payee: { accountId: 'sba-1', currency: 'USD', accountName: 'Mill A', bankName: 'Bank X', accountNo: '6222888899991234', swift: 'ICBKCNBJ330' },
        reason: '请汇至账号 6222888899991234 SWIFT ICBKCNBJ330',
        decision: { decision: 'approved', actor: 'Boss', at: NOW, note: '核对 6222888899991234 和 ICBKCNBJ330 无误' },
        approvals: [{ step: 1, actor: 'Mgr', at: NOW, decision: 'approved', note: 'SWIFT ICBKCNBJ330 已验' }],
        cancelled: { actor: 'Owner', at: NOW, reason: '账号 6222888899991234 有误' },
        snapshot: [],
        requester: 'Owner',
        requesterId: 'u-owner',
        submittedAt: NOW,
        fileIds: [],
        paymentHistory: [],
      }],
    } as any;
    state.events.push(
      { id: 'ev-ba', entityType: 'bankAccount', entityId: 'ba-co', at: NOW, actor: 'Owner', text: '开户 8888777766665555 SWIFT BKCHCNBJ110', fileIds: [] },
      { id: 'ev-pay', entityType: 'payable', entityId: 'pr-1', at: NOW, actor: 'Owner', text: '付至 6222888899991234 SWIFT ICBKCNBJ330', fileIds: [] },
    );

    // Agent with vouchers:read + invoices:read must NOT see raw accountNo/SWIFT in requests or bankAccount/payable events
    const agentActor = makeActor({ actorKind: 'agent', permissions: ['vouchers:read', 'invoices:read', 'orders:read'] } as any);
    const projected = projectState(state, agentActor, () => createMistState(baseCtx(), 'empty'), 'u-owner');
    const reqRow = projected.state.payables?.requests?.[0];
    const dumped = JSON.stringify({ reqRow, events: projected.state.events });
    expect(dumped).not.toContain('6222888899991234');
    expect(dumped).not.toContain('ICBKCNBJ330');
    expect(dumped).not.toContain('8888777766665555');
    expect(dumped).not.toContain('BKCHCNBJ110');

    // agentRead payment_request direct read must also mask free-text fields
    const readRec = agentGet(state, agentActor, 'payment_request', 'pr-1');
    const readJson = JSON.stringify(readRec);
    expect(readJson).not.toContain('6222888899991234');
    expect(readJson).not.toContain('ICBKCNBJ330');

    // AV2-05: review escalation masks tax_base and confidential fabric standard supplier name
    const lowPermActor = makeActor({ permissions: ['orders:read'] });
    const esc = projectReviewEscalation(
      state,
      { id: 'quotation:q1', kind: 'quotation', entityId: 'q1' } as any,
      {
        id: 'esc-1',
        reviewId: 'quotation:q1',
        byId: 'u-owner',
        by: 'Owner',
        at: NOW,
        reason: '进项税额 12345.67 CNY，参考 SecretSpinMillCo 核价标准',
        toReviewerIds: ['u-sales-a'],
      } as any,
      lowPermActor,
    );
    expect(esc.reason).not.toContain('12345.67');
    expect(esc.reason).not.toContain('SecretSpinMillCo');
  });

  it('AV2-08: updateOrganizationDepartment locks Department then a single sorted UserAccount batch', async () => {
    const rawCalls: string[] = [];
    const updatedAt = new Date('2026-10-15T08:00:00.000Z');
    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        rawCalls.push(strings.join('?') + '|' + JSON.stringify(values));
        return [{ id: 'u-a' }, { id: 'u-z' }];
      }),
      department: {
        findUnique: vi.fn(async () => ({ id: 'dept-1', companyId: 'co-1', parentId: 'root-1', name: 'Dept 1', status: 'active', headId: 'u-z', metadata: { businessAttributes: [] }, updatedAt })),
        findFirst: vi.fn(async () => null),
        updateMany: vi.fn(async () => ({ count: 1 })),
        findUniqueOrThrow: vi.fn(async () => ({ id: 'dept-1', companyId: 'co-1', parentId: 'root-1', name: 'Dept 1', status: 'active', headId: 'u-a', metadata: { businessAttributes: [] }, updatedAt: new Date(updatedAt.getTime() + 1) })),
      },
      userAccount: {
        count: vi.fn(async () => 1),
        findMany: vi.fn(async () => [{ id: 'u-z', metadata: {} }]),
        update: vi.fn(async () => ({})),
      },
      employeeProfile: { findMany: vi.fn(async () => []) },
    };
    const prisma: any = { $transaction: vi.fn(async (fn: any) => fn(tx)) };

    await runWithCompanyContext('co-1', () =>
      updateOrganizationDepartment(
        prisma,
        'dept-1',
        { headId: 'u-a', expectedHeadId: 'u-z', expectedUpdatedAt: updatedAt.toISOString() },
        { canAssignHead: true },
      ),
    );

    expect(rawCalls).toHaveLength(3);
    expect(rawCalls[0]).toContain('FROM "Company"');
    expect(rawCalls[1]).toContain('FROM "Department"');
    expect(rawCalls[2]).toContain('FROM "UserAccount"');
    expect(rawCalls[2]).toContain('ORDER BY "id" ASC FOR NO KEY UPDATE');
    expect(rawCalls[2]).toContain('["u-a","u-z"]');
  });

  it('AV2-09: POST /platform/companies locks existing ownerUserId inside tx and rejects if disabled concurrently', async () => {
    const auth = createAuthService();
    const platformToken = auth.signToken({
      userId: 'plat-1',
      roles: [],
      permissions: ['*'],
      departmentIds: [],
    });

    const lockedIds: string[] = [];
    const tx: any = {
      $queryRaw: vi.fn(async (_s: TemplateStringsArray, id: string) => { lockedIds.push(id); return [{ id }]; }),
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => (
          where?.id === 'plat-1'
            ? { id: 'plat-1', status: 'active', deletedAt: null, platformRole: 'platform_admin' }
            : { id: 'u-existing', status: 'disabled', deletedAt: null, platformRole: null }
        )),
      },
    };
    const prisma: any = {
      company: { findUnique: vi.fn(async () => null) },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => (
          where?.id === 'plat-1'
            ? { id: 'plat-1', status: 'active', deletedAt: null, platformRole: 'platform_admin' }
            : { id: 'u-existing', status: 'active', deletedAt: null, platformRole: null }
        )),
        findFirst: vi.fn(async () => ({ id: 'u-existing', status: 'active', platformRole: null })),
      },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };

    const app = express();
    app.use(express.json());
    app.use('/platform', createPlatformRouter({
      prisma,
      publicUrl: 'https://example.invalid',
      email: { isReal: false, describe: () => 'noop', send: vi.fn(async () => {}) } as any,
    }));

    const res = await request(app)
      .post('/platform/companies')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ name: 'New Tenant', slug: 'new-tenant', ownerEmail: 'owner@example.test', ownerName: 'Owner', deliveryMode: 'invite' });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('OWNER_ACCOUNT_INACTIVE');
    expect(lockedIds).toEqual(['owner@example.test', 'u-existing']);
  });

  it('AV2-10: POST /admin/users/:id/approve re-verifies department inside tx after lock and returns 409 if deactivated', async () => {
    const auth = createAuthService();
    const adminToken = auth.signToken({
      userId: 'u-admin',
      displayName: 'Admin',
      roles: ['owner'],
      permissions: ['users:read', 'users:write', 'users:admin', 'roles:read', 'roles:write'],
      departmentIds: [],
      companyId: '00000000-0000-0000-0000-000000000001',
    });

    let deptCalls = 0;
    const prisma: any = {
      userAccount: {
        findUnique: vi.fn(async () => ({ id: 'u-pend', email: 'p@example.test', displayName: 'Pend', status: 'pending', primaryDeptId: 'dept-1', metadata: {} })),
        update: vi.fn(),
      },
      companyMember: {
        findUnique: vi.fn(async () => ({ id: 'cm-1', companyId: '00000000-0000-0000-0000-000000000001', userId: 'u-pend', status: 'pending' })),
        findFirst: vi.fn(async () => ({ id: 'cm-1', companyId: '00000000-0000-0000-0000-000000000001', userId: 'u-pend', status: 'pending' })),
        count: vi.fn(async () => 1),
        update: vi.fn(),
      },
      company: { findUnique: vi.fn(async () => ({ seatLimit: 10 })) },
      department: {
        findFirst: vi.fn(async () => (++deptCalls === 1 ? { id: 'dept-1' } : null)),
        findUnique: vi.fn(async () => ({ id: 'dept-1', companyId: '00000000-0000-0000-0000-000000000001', status: 'active', parentId: 'root' })),
      },
      role: {
        findFirst: vi.fn(async () => ({ id: 'role-sales', code: 'sales', companyId: '00000000-0000-0000-0000-000000000001' })),
        findUnique: vi.fn(async () => ({ id: 'role-sales', code: 'sales', companyId: '00000000-0000-0000-0000-000000000001' })),
        findMany: vi.fn(async () => [{ id: 'role-sales' }]),
      },
      userRole: { findMany: vi.fn(async () => []), deleteMany: vi.fn(), create: vi.fn() },
      auditLog: { create: vi.fn() },
      $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };

    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma }));

    const res = await request(app)
      .post('/admin/users/u-pend/approve')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ roles: ['role-sales'], departmentId: 'dept-1' });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('INVALID_DEPARTMENT');
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
  });

  it('AV2-11: PATCH /hr/teams/:id acquires Department -> Team -> UserAccount row locks in fixed order', async () => {
    const auth = createAuthService();
    const token = auth.signToken({
      userId: 'u-hr',
      displayName: 'HR',
      roles: ['owner'],
      permissions: ['hr:read', 'hr:write', 'users:admin'],
      departmentIds: [],
      companyId: 'co-1',
    });

    const lockOrder: string[] = [];
    const lockedDeptIds: string[][] = [];
    const lockedUserIds: string[][] = [];
    const teamRow = { id: 't-1', name: 'Team 1', status: 'active', deletedAt: null, updatedAt: new Date(NOW), departmentId: 'dept-b', leaderId: 'u-z' };
    const prisma: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join('?');
        if (!sql.includes('FOR ')) {
          return [{ id: 't-1', departmentId: 'dept-b', leaderId: 'u-z' }];
        }
        if (sql.includes('FROM "Company"')) {
          return [{ id: 'co-1', status: 'active' }];
        }
        if (sql.includes('FROM "Team"')) {
          lockOrder.push('Team');
          return [{ id: 't-1', departmentId: 'dept-b', leaderId: 'u-z' }];
        }
        if (sql.includes('FROM "Department"')) {
          lockOrder.push('Department');
          if (Array.isArray(values[0])) lockedDeptIds.push(values[0] as string[]);
        } else if (sql.includes('FROM "UserAccount"')) {
          lockOrder.push('UserAccount');
          if (Array.isArray(values[0])) lockedUserIds.push(values[0] as string[]);
        }
        return [];
      }),
      team: {
        findFirst: vi.fn(async () => teamRow),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      department: {
        findUnique: vi.fn(async () => ({ id: 'dept-a', parentId: 'root', status: 'active' })),
        findFirst: vi.fn(async () => ({ id: 'dept-a', parentId: 'root', status: 'active' })),
      },
      userAccount: {
        findFirst: vi.fn(async () => ({ id: 'u-a', status: 'active', deletedAt: null })),
      },
      userRole: {
        findFirst: vi.fn(async () => ({ id: 'ur-1', user: { status: 'active', deletedAt: null } })),
      },
      companyMember: { findFirst: vi.fn(async () => ({ status: 'active' })) },
      employeeProfile: { findFirst: vi.fn(async () => ({ employmentStatus: 'Regular' })) },
      teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
      auditLog: { create: vi.fn(async () => ({})) },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).actor = auth.verifyToken(token);
      next();
    });
    app.use('/hr', createHRRouter({ prisma }));

    const res = await request(app)
      .patch('/hr/teams/t-1')
      .set('Authorization', `Bearer ${token}`)
      .send({ departmentId: 'dept-a', leaderId: 'u-a', expectedUpdatedAt: NOW });

    expect(res.status).toBe(200);
    expect(lockOrder).toEqual(['Department', 'Team', 'UserAccount']);
    expect(lockedDeptIds).toEqual([['dept-a', 'dept-b']]);
    expect(lockedUserIds).toEqual([['u-a', 'u-z']]);
  });

  it('AV2-12: blocks archived/held forwarder in updateTransport and blocked supplier in fabric.answer / fabric.confirm', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.market.relations.push({
      id: 'rel-fwd-held',
      name: 'Held Forwarder',
      category: 'Agent',
      customerId: '',
      supplierId: '',
      country: 'CN',
      address: '',
      aliases: [],
      status: 'active',
      hold: { reason: '运费纠纷冻结', at: NOW, actor: 'Owner' },
      contacts: [],
      fileIds: [],
      note: '',
      createdAt: NOW,
      updatedAt: NOW,
    } as any);
    state.fulfillment.shipments.push({
      id: 'sh-1',
      code: 'SHP-1',
      domain: 'fabric',
      state: 'preparing',
      lines: [],
      booking: '',
      plannedDate: '2026-11-01',
      note: '',
    } as any);

    expect(() =>
      applyFulfillmentCommand(
        state,
        {
          type: 'fulfillment.shipments.updateTransport',
          payload: { id: 'sh-1', booking: 'BK-1', plannedDate: '2026-11-01', note: '', transport: { forwarderRelationId: 'rel-fwd-held' } },
        },
        baseCtx(),
      ),
    ).toThrow(/冻结/);

    // fabric.answer rejects blocked supplier; fabric.confirm rejects supplier blocked after answer
    state.market.suppliers.push(
      { id: 'sup-blocked', code: 'SB', name: 'Blocked Mill', status: 'blocked', blockReason: '质量黑名单', type: '工厂', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '米', leadDays: 10, contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
      { id: 'sup-ok', code: 'SO', name: 'Active Mill', status: 'active', blockReason: '', type: '工厂', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '米', leadDays: 10, contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
    );
    const created = applyMistCommand(state, { type: 'fabric.create', payload: { name: 'Linen', request: '200g', ownerId: 'u-owner', due: '2026-11-01' } }, baseCtx());
    const fabId = String(created.result.id);

    expect(() =>
      applyMistCommand(
        created.state,
        { type: 'fabric.answer', payload: { id: fabId, answer: '候选', fileIds: [], candidates: [{ supplierId: 'sup-blocked', article: 'A1' }] } },
        baseCtx(),
      ),
    ).toThrow(/不可用/);

    const answered = applyMistCommand(
      created.state,
      { type: 'fabric.answer', payload: { id: fabId, answer: '候选', fileIds: [], candidates: [{ supplierId: 'sup-ok', article: 'A1' }] } },
      baseCtx(),
    );
    const candId = answered.state.fabrics.find(f => f.id === fabId)!.candidates![0].id;
    // Block supplier after answer -> fabric.confirm must reject
    answered.state.market.suppliers.find(s => s.id === 'sup-ok')!.status = 'blocked';
    answered.state.market.suppliers.find(s => s.id === 'sup-ok')!.blockReason = '停用';

    expect(() =>
      applyMistCommand(
        answered.state,
        { type: 'fabric.confirm', payload: { id: fabId, approved: true, candidateId: candId, note: 'ok' } },
        baseCtx(),
      ),
    ).toThrow(/不可用/);
  });

  it('AV2-13: updatePayrollItem and confirmPayrollRun lock PayrollRun FOR NO KEY UPDATE and recompute totals under lock', async () => {
    const rawSql: string[] = [];
    let updatedRunData: any = null;
    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => { rawSql.push(strings.join('?')); return [{ id: 'run-1' }]; }),
      payrollItem: {
        findUnique: vi.fn(async () => ({ id: 'item-1', runId: 'run-1', base: 5000, allowance: 500, overtimePay: 0, commission: 0, bonus: 0, deduction: 0, net: 5500, run: { id: 'run-1', status: 'Draft' } })),
        update: vi.fn(async ({ data }: any) => ({ id: 'item-1', runId: 'run-1', ...data })),
        findMany: vi.fn(async () => [{ id: 'item-1', net: 5800 }, { id: 'item-2', net: 4200 }]),
      },
      payrollRun: {
        findUnique: vi.fn(async () => ({ id: 'run-1', status: 'Draft', items: [{ id: 'item-1', net: 5800 }, { id: 'item-2', net: 4200 }] })),
        updateMany: vi.fn(async ({ data }: any) => { updatedRunData = data; return { count: 1 }; }),
      },
    };
    const prisma: any = {
      ...tx,
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const hr = createHrService(prisma);

    await hr.updatePayrollItem('item-1', { bonus: 300 });
    expect(rawSql.some(s => s.includes('FROM "PayrollRun"') && s.includes('FOR NO KEY UPDATE'))).toBe(true);

    rawSql.length = 0;
    await hr.confirmPayrollRun('run-1');
    expect(rawSql.some(s => s.includes('FROM "PayrollRun"') && s.includes('FOR NO KEY UPDATE'))).toBe(true);
    expect(updatedRunData).toMatchObject({ status: 'Confirmed', totalNet: 10000, headcount: 2 });
  });

  it('AV2-03: MistRepository blocks email.extraction.review with 403 when extractionReview is masked even if contentMasked=false and analysis matches', async () => {
    const tmpDir = await mkdtemp(path.join(tmpdir(), 'mist-av2-03-'));
    try {
      const db = new MemoryMistDatabase();
      const fullContract = { createMistState, applyMistCommand, mistCommandPermission };
      const repo = new MistRepository(db, fullContract, new MistPrivateFiles(tmpDir), async (_tx, actor) => actor);
      const owner = makeActor({
        userId: 'u-owner',
        roles: ['owner'],
        permissions: ['*'],
        companyId: undefined,
      });
      const ws = await repo.create(owner, { name: 'AV2 Mail Co', seed: 'empty' });
      const row = db.workspaces.get(ws.id);
      const rawMsg: any = {
        id: 'msg-shared-1',
        accountId: 'acc-shared-1',
        folder: 'inbox',
        direction: 'inbound',
        from: 'buyer@example.test',
        to: ['shared@example.test'],
        cc: [],
        subject: 'Order inquiry SS27',
        body: 'Please confirm fabric lead time and MOQ.',
        receivedAt: NOW,
        attachments: [],
        links: [],
        extracted: [{ id: 'ex-1', kind: 'note', label: '摘要', value: '毛利率 38.5%', confirmed: false }],
        extractionReview: {
          status: 'reviewed',
          reviewedAt: NOW,
          reviewedBy: 'Owner',
          note: '内部复核毛利率 38.5%',
          fields: [{ key: 'margin', label: '利润率', value: '毛利率 38.5%', quote: '毛利率 38.5%', confidence: 'high', status: 'accepted' }],
        },
        submissions: [],
      };
      rawMsg.analysis = {
        id: 'an-1',
        sourceHash: 'hash-av2-03',
        at: NOW,
        summary: 'Inquiry on lead time',
        intent: 'inquiry',
        urgency: 'normal',
        suggestedActions: [],
      };
      row.state.email.accounts.push({
        id: 'acc-shared-1',
        kind: 'shared',
        label: 'Shared Sales',
        email: 'shared@example.test',
        status: 'connected',
        createdAt: NOW,
      });
      row.state.email.messages.push(rawMsg);
      (row.state.memberIds ||= []).push('u-member');
      (row.state.members ||= []).push({ userId: 'u-member', name: 'Member', addedAt: NOW, addedBy: 'u-owner', addedByName: 'Owner', groups: ['fabric', 'garment'] });

      // Caller HAS quotation cost + procurement price permissions, but LACKS sensitive:profit -> extractionReview is masked while body/analysis are untouched
      const memberWithoutProfit = makeActor({
        userId: 'u-member',
        roles: ['sales'],
        companyId: undefined,
        permissions: ['orders:read', 'orders:write', 'quotations:read', 'pricing:read', 'procurement:read', 'procurement:write', 'sensitive:cost', 'emails:read', 'emails:write'],
      });
      await expect(
        repo.execute(memberWithoutProfit, ws.id, {
          requestId: 'av2-03-overwrite',
          expectedRevision: row.revision,
          command: {
            type: 'email.extraction.review',
            payload: {
              id: 'msg-shared-1',
              status: 'reviewed',
              note: 'clean overwrite',
              fields: [],
            },
          } as any,
        }),
      ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN', message: expect.stringContaining('脱敏内容') });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('AV2-06 & AV2-07: MistRepository rejects stale rebase for payable.payment.allocate on periodCloses change and rfq.award on sibling line purchase', async () => {
    const tmpDir = await mkdtemp(path.join(tmpdir(), 'mist-av2-rebase-'));
    try {
      const db = new MemoryMistDatabase();
      const fullContract = { createMistState, applyMistCommand, mistCommandPermission };
      const repo = new MistRepository(db, fullContract, new MistPrivateFiles(tmpDir), async (_tx, actor) => actor);
      const owner = makeActor({
        userId: 'u-owner',
        roles: ['owner'],
        permissions: ['*'],
        companyId: undefined,
      });
      const ws = await repo.create(owner, { name: 'AV2 Rebase Co', seed: 'empty' });
      const row = db.workspaces.get(ws.id);
      row.state.payables = {
        bills: [{ id: 'bill-1', code: 'AP-1', supplierId: 'sup-1', supplier: 'Mill', invoiceNo: 'I-1', invoiceDate: '2026-10-05', amount: 500, taxAmount: 0, taxRate: '0%', currency: 'CNY', due: '2026-11-05', dueBasis: 'TT', state: 'open', lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'material', amount: 500 }], fileIds: [], registeredAt: NOW, registeredBy: 'Owner' }],
        payments: [{ id: 'sp-1', paymentId: 'p-1', code: 'PAY-1', supplierId: 'sup-1', supplier: 'Mill', date: '2026-10-06', amount: 500, currency: 'CNY', reference: 'R-1', fileIds: [], note: '', createdAt: NOW, actor: 'Owner', purpose: 'bill' }],
        allocations: [],
        reversals: [],
        requests: [],
        plans: [],
        settlements: [],
        deductions: [],
        prepaymentMoves: [],
      };
      row.state.rfqs = [{
        id: 'rfq-1',
        code: 'RFQ-1',
        orderId: 'ord-1',
        lineId: 'line-1',
        state: 'open',
        quotes: [{ id: 'q-1', supplierId: 'sup-1', supplier: 'Mill', price: 10, currency: 'CNY', fileIds: [] }],
      }];
      row.revision = 2;

      // Record concurrent periodClose receipt at revision 2 -> payable.payment.allocate at expectedRevision 1 must hit REVISION_CONFLICT
      row.state.periodCloses = [{ month: '2026-10', closedAt: NOW, actor: 'Owner', note: '' }];
      db.receipts.set(`${ws.id}:concurrent-close`, {
        workspaceId: ws.id,
        requestId: 'concurrent-close',
        actorId: 'u-owner',
        commandType: 'finance.period.close',
        expectedRevision: 1,
        revision: 2,
        requestHash: 'h1',
        result: {},
        changeKeys: [['k:periodCloses']],
        createdAt: new Date(NOW),
      });

      await expect(
        repo.execute(owner, ws.id, {
          requestId: 'av2-06-stale-alloc',
          expectedRevision: 1,
          command: {
            type: 'payable.payment.allocate',
            payload: { supplierPaymentId: 'sp-1', allocations: [{ billId: 'bill-1', amount: 100 }] },
          } as any,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // Record concurrent sibling purchase on line-1 at revision 3 -> rfq.award at expectedRevision 2 must hit REVISION_CONFLICT
      row.state.fulfillment.purchases.push({ id: 'po-sibling', code: 'PO-SIB', orderId: 'ord-1', lineId: 'line-1', supplierId: 'sup-1', supplier: 'Mill', state: 'draft', quantity: 50, price: 10, currency: 'CNY' });
      row.revision = 3;
      db.receipts.set(`${ws.id}:concurrent-po`, {
        workspaceId: ws.id,
        requestId: 'concurrent-po',
        actorId: 'u-owner',
        commandType: 'fulfillment.procurement.save',
        expectedRevision: 2,
        revision: 3,
        requestHash: 'h2',
        result: {},
        changeKeys: [['k:fulfillment', 'k:purchases', 'i:po-sibling']],
        createdAt: new Date(NOW),
      });

      await expect(
        repo.execute(owner, ws.id, {
          requestId: 'av2-07-stale-rfq',
          expectedRevision: 2,
          command: {
            type: 'rfq.award',
            payload: { id: 'rfq-1', quoteId: 'q-1', reason: 'award' },
          } as any,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
