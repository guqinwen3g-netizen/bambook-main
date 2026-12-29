import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as contract from '../shared/mistWorkspace';
import { createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { scopedTargetViolation, type MistDataScope } from '../shared/mistDataScopeCore';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import {
  paymentRequestFileIds,
  restrictedSensitiveFiles,
  sensitiveOriginalFileIds,
  supplierBankPaymentFileIds,
  supplierSettlementFileIds,
} from './filePrivacy';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';

const COMPANY_ID = '22222222-2222-4222-8222-222222222222';
const SCOPE_A: MistDataScope = { userIds: ['u-a'], teamIds: ['team-a'], companyId: COMPANY_ID, role: 'member' };

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `al2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'u-a',
    actorName: 'Alice',
    members: [
      { id: 'u-a', name: 'Alice', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-b', name: 'Bob', active: true, groups: ['fabric', 'garment'] },
      { id: 'owner', name: 'Owner', active: true, groups: ['fabric', 'garment'] },
      { id: 'other', name: 'Other', active: true, groups: ['fabric', 'garment'] },
    ],
    ...overrides,
  };
}

function makeBaseState(): MistState {
  const ctx = baseCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-15T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.customers.push(
    { id: 'cust-a', name: 'North Buyer', code: 'CA', country: 'SE', city: 'Stockholm', industry: 'Apparel', owner: 'Alice', ownerId: 'u-a', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
    { id: 'cust-b', name: 'South Buyer', code: 'CB', country: 'DE', city: 'Berlin', industry: 'Apparel', owner: 'Bob', ownerId: 'u-b', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
  );
  state.contacts.push(
    { id: 'ct-a', customerId: 'cust-a', name: 'Ann', role: 'Buyer', email: 'ann@north.example', phone: '', primary: true, note: '' } as any,
    { id: 'ct-b', customerId: 'cust-b', name: 'Ben', role: 'Buyer', email: 'ben@south.example', phone: '', primary: true, note: '' } as any,
  );
  state.market.suppliers.push(
    { id: 'sup-1', code: 'S1', name: 'Mill Alpha', type: '面料厂', country: 'CN', address: 'Zone A', capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 20, status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
  );
  state.market.products.push(
    { id: 'prod-1', sku: 'WT-A', name: 'Wool Twill', category: 'fabric', cost: '6', refPrice: '10', currency: 'USD', unit: '米', status: 'active', supplierId: 'sup-1', supplierCode: 'S1', color: 'Navy', composition: '100% Wool', specification: '280gsm', season: 'AW26', note: '', fileIds: [], customerCodes: [], specs: {}, createdAt: ctx.now, updatedAt: ctx.now } as any,
  );
  state.market.relations.push(
    { id: 'rel-cust-a', kind: 'customer', customerId: 'cust-a', partyId: 'cust-a', name: 'North Buyer', status: 'active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'rel-cust-b', kind: 'customer', customerId: 'cust-b', partyId: 'cust-b', name: 'South Buyer', status: 'active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'rel-sup-1', kind: 'supplier', supplierId: 'sup-1', partyId: 'sup-1', name: 'Mill Alpha', status: 'active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
  );
  state.orders.push(
    { id: 'ord-a', code: 'SO-A', customerId: 'cust-a', customer: 'North Buyer', type: 'fabric', season: 'AW26', currency: 'USD', amount: 10000, qty: 100, due: '2026-12-01', owner: 'Alice', ownerId: 'u-a', state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now, governance: { status: 'approved', contract: { kind: 'external' } } } as any,
    { id: 'ord-b', code: 'SO-B', customerId: 'cust-b', customer: 'South Buyer', type: 'fabric', season: 'AW26', currency: 'USD', amount: 10000, qty: 100, due: '2026-12-01', owner: 'Bob', ownerId: 'u-b', state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now, governance: { status: 'approved', contract: { kind: 'external' } } } as any,
  );
  state.orderLines.push(
    { id: 'line-a', orderId: 'ord-a', name: 'Wool Twill', style: 'WT-A', qty: 100, unit: '米', price: 100, img: 'fabric' } as any,
    { id: 'line-b', orderId: 'ord-b', name: 'Wool Twill', style: 'WT-B', qty: 100, unit: '米', price: 100, img: 'fabric' } as any,
  );
  state.invoices.push(
    { id: 'inv-a', code: 'INV-A', orderId: 'ord-a', customerId: 'cust-a', customer: 'North Buyer', amount: 10000, open: 10000, currency: 'USD', state: '待收', due: '2026-12-15', issuedAt: '2026-10-01', financeStatus: 'confirmed' } as any,
    { id: 'inv-b', code: 'INV-B', orderId: 'ord-b', customerId: 'cust-b', customer: 'South Buyer', amount: 10000, open: 10000, currency: 'USD', state: '待收', due: '2026-12-15', issuedAt: '2026-10-01', financeStatus: 'confirmed' } as any,
  );
  state.market.quotations.push(
    { id: 'qt-a', code: 'QT-A', customerId: 'cust-a', customer: 'North Buyer', currency: 'USD', status: 'draft', validUntil: '2026-12-31', lines: [], fileIds: [], total: 1000, createdAt: ctx.now, updatedAt: ctx.now, ownerId: 'u-a' } as any,
    { id: 'qt-b', code: 'QT-B', customerId: 'cust-b', customer: 'South Buyer', currency: 'USD', status: 'draft', validUntil: '2026-12-31', lines: [], fileIds: [], total: 1000, createdAt: ctx.now, updatedAt: ctx.now, ownerId: 'u-b' } as any,
  );
  return state;
}

describe('Wave AL2 — scoped relations:admin/teamScope/company-governance guards, ERP rebase read keys, HR Resume role gate, and payables filePrivacy', () => {
  it('AL2-02, AL2-03, AL2-11, AL2-12, AL2-13: scopedTargetViolation blocks company controls, self-team scope, foreign picks, payment save/reverse, quotation attachment, and cross-scope acceptSuggestions', () => {
    const state = makeBaseState();
    state.receipts.push(
      { id: 'rcpt-a', code: 'RC-A', date: '2026-10-10', payer: 'North Buyer', amount: 5000, remaining: 0, currency: 'USD', ref: 'W-A', open: 0, state: '已核销', suggest: 'INV-A', customerId: 'cust-a' } as any,
      { id: 'rcpt-cross', code: 'RC-X', date: '2026-10-10', payer: 'North Buyer', amount: 5000, remaining: 0, currency: 'USD', ref: 'W-X', open: 0, state: '已核销', suggest: 'INV-B', customerId: 'cust-a' } as any,
    );
    state.orderFunding!.assignments.push(
      { id: 'asg-vis-a', receiptId: 'rcpt-a', customerId: 'cust-a', orderId: 'ord-a', amount: 1000, currency: 'USD', state: 'active', note: 'dep' } as any,
      { id: 'asg-vis-x', receiptId: 'rcpt-cross', customerId: 'cust-a', orderId: 'ord-a', amount: 1000, currency: 'USD', state: 'active', note: 'dep' } as any,
    );
    state.payments.push(
      { id: 'pay-b', code: 'PM-B', date: '2026-10-10', payee: 'Mill Alpha', amount: 1000, currency: 'CNY', category: '货款', ref: 'P-B', note: '' } as any,
    );

    // AL2-02: teamScope.save own team & foreign picks blocked; other team with own pick allowed
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'teamScope.save', payload: { teamId: 'team-a', mode: 'manual', picks: [] } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'teamScope.save', payload: { teamId: 'team-c', mode: 'manual', picks: [{ kind: 'order', id: 'ord-b' }] } })).toEqual({ path: 'orders', id: 'ord-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'teamScope.save', payload: { teamId: 'team-c', mode: 'manual', picks: [{ kind: 'order', id: 'ord-a' }] } })).toBeNull();

    // AL2-03: company-wide supplier bank controls blocked for restricted scope
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'market.supplier.bank.save', payload: { supplierId: 'sup-1' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'market.supplier.bank.disable', payload: { supplierId: 'sup-1', accountId: 'ba-1' } })).not.toBeNull();

    // AL2-11: finance.payment.save blocked; finance.payment.reverse blocked on out-of-scope payment
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.payment.save', payload: { amount: 100, currency: 'CNY' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.payment.reverse', payload: { paymentId: 'pay-b', reason: 'probe' } })).toEqual({ path: 'payments', id: 'pay-b' });

    // AL2-12: market.attachment.set(kind:'quotation') checks writable quotation visibility
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'market.attachment.set', payload: { kind: 'quotation', id: 'qt-b', fileIds: ['f1'] } })).toEqual({ path: 'market.quotations', id: 'qt-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'market.attachment.set', payload: { kind: 'quotation', id: 'qt-a', fileIds: ['f1'] } })).toBeNull();

    // AL2-13: finance.acceptSuggestions checks receipt.suggest target invoice visibility
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.acceptSuggestions', payload: { receiptIds: ['rcpt-cross'] } })).toEqual({ path: 'invoices', id: 'inv-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.acceptSuggestions', payload: { receiptIds: ['rcpt-a'] } })).toBeNull();
  });

  it('AL2-08: HR Resume restoring an inactive management role requires canAssignJobs', async () => {
    const STAFF_ID = 'mgr-1';
    const OWNER_ID = 'hr-1';
    const mgrRoleId = `role-sales-manager@${COMPANY_ID}`;
    const salesRoleId = `role-sales@${COMPANY_ID}`;

    const makeHarness = (roleId: string, canAssignJobs: boolean) => {
      const roles: Record<string, { id: string; companyId: string; code: string | null; name: string }> = {
        [mgrRoleId]: { id: mgrRoleId, companyId: COMPANY_ID, code: 'role-sales-manager', name: '业务主管' },
        [salesRoleId]: { id: salesRoleId, companyId: COMPANY_ID, code: 'role-sales', name: '业务员' },
      };
      const tx = {
        $queryRaw: vi.fn(async () => [{ id: COMPANY_ID }]),
        company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active', seatLimit: null })) },
        companyMember: {
          findUnique: vi.fn(async ({ where }: any) => {
            if (where.companyId_userId.userId === OWNER_ID) {
              return { companyId: COMPANY_ID, userId: OWNER_ID, status: 'active', user: { id: OWNER_ID, status: 'active', deletedAt: null, primaryDeptId: null, metadata: null, roles: [] } };
            }
            return {
              companyId: COMPANY_ID, userId: STAFF_ID, status: 'suspended',
              user: { id: STAFF_ID, status: 'active', deletedAt: null, primaryDeptId: null, metadata: null, roles: [{ roleId, departmentId: null, role: roles[roleId], department: null }] },
            };
          }),
          findUniqueOrThrow: vi.fn(async () => ({ companyId: COMPANY_ID, userId: STAFF_ID, status: 'suspended' })),
          update: vi.fn(async () => ({})),
        },
        employeeProfile: {
          findUnique: vi.fn(async () => ({ id: 'prof-1', companyId: COMPANY_ID, userId: STAFF_ID, hireDate: '2026-01-01', employmentStatus: 'Suspended', deletedAt: null })),
          update: vi.fn(async () => ({})),
        },
        employmentEvent: {
          findFirst: vi.fn(async ({ where }: any) => where?.type === 'Suspend' ? { fromStatus: 'Regular', effectiveDate: '2026-09-01' } : null),
          create: vi.fn(async ({ data }: any) => data),
        },
        role: { findFirst: vi.fn(async ({ where }: any) => roles[where.id] ?? null) },
        department: { findFirst: vi.fn(async () => null), updateMany: vi.fn(async () => ({ count: 0 })) },
        userRole: { deleteMany: vi.fn(async () => ({ count: 0 })), create: vi.fn(async ({ data }: any) => data) },
        userAccount: { update: vi.fn(async ({ data }: any) => data) },
        teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
        team: { updateMany: vi.fn(async () => ({ count: 0 })) },
        auditLog: { create: vi.fn(async ({ data }: any) => data) },
      };
      const prisma = { $transaction: vi.fn(async (fn: any) => fn(tx)) } as any;
      return createCompanyEmploymentService(prisma, COMPANY_ID, OWNER_ID, { canAssignJobs });
    };

    // Resume of management role without canAssignJobs -> 403 FORBIDDEN
    const svcDenied = makeHarness(mgrRoleId, false);
    await expect(svcDenied.recordEmploymentEvent(OWNER_ID, {
      userId: STAFF_ID, type: 'Resume', effectiveDate: '2026-10-15',
    })).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    // Resume of management role WITH canAssignJobs -> allowed
    const svcAllowed = makeHarness(mgrRoleId, true);
    const resMgr = await svcAllowed.recordEmploymentEvent(OWNER_ID, {
      userId: STAFF_ID, type: 'Resume', effectiveDate: '2026-10-15',
    });
    expect(resMgr.event.type).toBe('Resume');

    // Resume of ordinary sales role without canAssignJobs -> still allowed
    const svcSales = makeHarness(salesRoleId, false);
    const resSales = await svcSales.recordEmploymentEvent(OWNER_ID, {
      userId: STAFF_ID, type: 'Resume', effectiveDate: '2026-10-15',
    });
    expect(resSales.event.type).toBe('Resume');
  });

  it('AL2-14: filePrivacy protects supplier bank payment slips, payment requests, and settlement files from unauthorized actors and agents while preserving approvers and confirmers', () => {
    const state = makeBaseState();
    state.files.push(
      { id: 'f-pay-slip', name: 'wire.pdf', mimeType: 'application/pdf', size: 101, sha256: '1'.repeat(64), storageKey: 'k/1', createdAt: '2026-10-15T00:00:00Z' },
      { id: 'f-req-proof', name: 'payee-proof.pdf', mimeType: 'application/pdf', size: 102, sha256: '2'.repeat(64), storageKey: 'k/2', createdAt: '2026-10-15T00:00:00Z' },
      { id: 'f-settle', name: 'settlement.pdf', mimeType: 'application/pdf', size: 103, sha256: '3'.repeat(64), storageKey: 'k/3', createdAt: '2026-10-15T00:00:00Z' },
      { id: 'f-settle-ded', name: 'deduction.pdf', mimeType: 'application/pdf', size: 104, sha256: '4'.repeat(64), storageKey: 'k/4', createdAt: '2026-10-15T00:00:00Z' },
      { id: 'f-ordinary', name: 'spec.pdf', mimeType: 'application/pdf', size: 105, sha256: '5'.repeat(64), storageKey: 'k/5', createdAt: '2026-10-15T00:00:00Z' },
    );
    state.payables!.payments.push({ id: 'sp-1', paymentId: 'pm-1', code: 'SP-1', supplierId: 'sup-1', supplier: 'Mill Alpha', date: '2026-10-12', amount: 1000, currency: 'CNY', reference: 'REF', fileIds: ['f-pay-slip'], note: '', createdAt: '2026-10-12T00:00:00Z', actor: 'Fin' } as any);
    state.payables!.requests!.push({ id: 'pr-1', code: 'PR-1', purpose: 'bill', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', amount: 1000, lines: [], reason: 'pay', fileIds: ['f-req-proof'], requesterId: 'u-a', requester: 'Alice', submittedAt: '2026-10-12T00:00:00Z', reviewerIds: [], snapshot: [], state: 'pending', paymentHistory: [] } as any);
    state.payables!.settlements!.push({
      id: 'st-1', code: 'ST-1', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', unit: '米', price: 10, receiptIds: [], quantity: 100, rejected: 0, amount: 1000, final: true, disputes: [], note: '', fileIds: ['f-settle'],
      state: 'confirmed', submitterId: 'u-a', submittedBy: 'Alice', submittedAt: '2026-10-12T00:00:00Z',
      confirmation: { actorId: 'fin', actor: 'Fin', at: '2026-10-12T00:00:00Z', suggestedPrepayment: 0, prepaymentApplied: 0, adjustReason: '', note: '', deductionFileIds: ['f-settle-ded'] },
    } as any);

    expect([...supplierBankPaymentFileIds(state)]).toEqual(['f-pay-slip']);
    expect([...paymentRequestFileIds(state)]).toEqual(['f-req-proof']);
    expect([...supplierSettlementFileIds(state)].sort()).toEqual(['f-settle', 'f-settle-ded']);
    const origins = sensitiveOriginalFileIds(state);
    expect(origins.has('f-pay-slip')).toBe(true);
    expect(origins.has('f-req-proof')).toBe(true);
    expect(origins.has('f-settle')).toBe(true);
    expect(origins.has('f-settle-ded')).toBe(true);

    const makeActor = (permissions: string[], agent = false): any => ({
      userId: 'u-test', roles: [], permissions, authorizationLoaded: true, departmentIds: [],
      ...(agent ? { actorKind: 'agent' } : {}),
    });

    // Plain viewer (no bank / payment_request / procurement / reconcile) denied all 4
    const deniedPlain = restrictedSensitiveFiles(state, makeActor(['products:read', 'invoices:read']), 'owner');
    expect(deniedPlain.has('f-pay-slip')).toBe(true);
    expect(deniedPlain.has('f-req-proof')).toBe(true);
    expect(deniedPlain.has('f-settle')).toBe(true);
    expect(deniedPlain.has('f-settle-ded')).toBe(true);
    expect(deniedPlain.has('f-ordinary')).toBe(false);

    // Agent even with full bank & payment request scopes is denied bank slips and payment request proofs
    const deniedAgent = restrictedSensitiveFiles(state, makeActor(['vouchers:read', 'vouchers:write', 'invoices:write', 'finance:payment_request:approve'], true), 'owner');
    expect(deniedAgent.has('f-pay-slip')).toBe(true);
    expect(deniedAgent.has('f-req-proof')).toBe(true);

    // Human payment-request approver can read payment request proof, still denied bank slip
    const deniedApprover = restrictedSensitiveFiles(state, makeActor(['finance:payment_request:approve']), 'owner');
    expect(deniedApprover.has('f-req-proof')).toBe(false);
    expect(deniedApprover.has('f-pay-slip')).toBe(true);

    // Human settlement confirmer (invoices:reconcile) can read settlement files, still denied bank slip
    const deniedReconciler = restrictedSensitiveFiles(state, makeActor(['invoices:reconcile']), 'owner');
    expect(deniedReconciler.has('f-settle')).toBe(false);
    expect(deniedReconciler.has('f-settle-ded')).toBe(false);
    expect(deniedReconciler.has('f-pay-slip')).toBe(true);

    // Human finance (vouchers:read) can read all 4
    const deniedFinance = restrictedSensitiveFiles(state, makeActor(['vouchers:read']), 'owner');
    expect(deniedFinance.has('f-pay-slip')).toBe(false);
    expect(deniedFinance.has('f-req-proof')).toBe(false);
    expect(deniedFinance.has('f-settle')).toBe(false);
    expect(deniedFinance.has('f-settle-ded')).toBe(false);
  });

  describe('MistRepository integration — AL2-01, AL2-02, AL2-12 (scoped writes) & AL2-04..AL2-10 (ERP rebase read keys)', () => {
    let root: string;
    let db: MemoryMistDatabase;
    let auth: ReturnType<typeof testAuthority>;
    let files: MistPrivateFiles;
    let repo: MistRepository;
    let wid: string;

    const mgrActor = (): any => ({
      ...testActor('u-a'),
      roles: [],
      departmentIds: ['dept-a'],
      companyId: COMPANY_ID,
      authorizationLoaded: true,
    });

    beforeEach(async () => {
      root = await mkdtemp(path.join(tmpdir(), 'mist-al2-repo-'));
      db = new MemoryMistDatabase();
      auth = testAuthority();
      auth.users.get('owner')!.permissions = ['*'];
      auth.users.get('other')!.permissions = ['*'];
      auth.users.set('u-a', { active: true, permissions: ['*'] });
      for (const uid of ['owner', 'other', 'u-a', 'u-b']) {
        db.companyMembers.push({ companyId: COMPANY_ID, userId: uid, status: 'active' });
      }
      db.accounts.set('u-a', { displayName: 'Alice' });
      db.accounts.set('u-b', { displayName: 'Bob' });
      db.departments.push({ id: 'dept-a', companyId: COMPANY_ID, parentId: null, headId: null, status: 'active' });
      db.teams.push(
        { id: 'team-a', name: 'A 组', companyId: COMPANY_ID, departmentId: 'dept-a' },
        { id: 'team-c', name: 'C 组', companyId: COMPANY_ID, departmentId: 'dept-a' },
      );
      db.teamMembers.push({ teamId: 'team-a', userId: 'u-a' });
      files = new MistPrivateFiles(root);
      repo = new MistRepository(db as any, contract, files, auth.authorize, () => new Date('2026-10-15T08:00:00Z'));
      const created = await repo.create({ ...testActor('owner'), companyId: COMPANY_ID } as any, { name: 'AL2 Repo', seed: 'empty' }, true);
      wid = created.id;
      const stored = db.workspaces.get(wid)!;
      const seeded = makeBaseState();
      seeded.memberIds = ['other', 'u-a', 'u-b'];
      stored.state = seeded;
    });

    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it('AL2-02, AL2-12: scoped user with hr:write cannot edit own teamScope (403) or overwrite foreign contact ID via contact.save (404)', async () => {
      const scopedRepo = repo;
      const rev = () => db.workspaces.get(wid)!.revision;
      auth.users.set('u-a', { active: true, permissions: ['relations:read', 'relations:write', 'hr:write'] });

      // AL2-02: editing own teamScope returns 403 FORBIDDEN
      await expect(scopedRepo.execute(mgrActor(), wid, {
        requestId: randomUUID(), expectedRevision: rev(),
        command: { type: 'teamScope.save', payload: { teamId: 'team-a', mode: 'manual', picks: [] } },
      } as any)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

      // AL2-02: editing another team with out-of-scope pick returns 404
      await expect(scopedRepo.execute(mgrActor(), wid, {
        requestId: randomUUID(), expectedRevision: rev(),
        command: { type: 'teamScope.save', payload: { teamId: 'team-c', mode: 'manual', picks: [{ kind: 'order', id: 'ord-b' }] } },
      } as any)).rejects.toMatchObject({ status: 404 });

      // AL2-12: contact.save with foreign existing contact id + own customerId returns 404 (no oracle)
      await expect(scopedRepo.execute(mgrActor(), wid, {
        requestId: randomUUID(), expectedRevision: rev(),
        command: { type: 'contact.save', payload: { id: 'ct-b', customerId: 'cust-a', name: 'Spoofed', email: 'x@example.com' } },
      } as any)).rejects.toMatchObject({ status: 404 });
    });

    it('AL2-04..AL2-10: stale-revision rebase returns 409 REVISION_CONFLICT when pricing params, margin floor, supplier hold, FX period rate, or receipt funding change concurrently', async () => {
      const owner: any = { ...testActor('owner'), companyId: COMPANY_ID };
      const other: any = { ...testActor('other'), companyId: COMPANY_ID };
      const cur = () => db.workspaces.get(wid)!;

      // 1) AL2-05: platform.pricing.save vs concurrent platform.pricingParams.set
      const revPricing = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revPricing,
        command: { type: 'platform.pricingParams.set', payload: { family: 'fabric', profitMargin: '15', commissionRate: '2', effectiveFrom: '2026-10-15', reason: 'adjust standard' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revPricing,
        command: { type: 'platform.pricing.save', payload: { orderId: 'ord-a', currency: 'USD', purchaseCostCny: 100, refundRate: 13, exchangeRate: 7.2, profitMargin: 20, commissionRate: 2, basis: 'trial' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 2) AL2-10: market.quotation.save vs concurrent market.marginFloor.set
      const revQuote = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revQuote,
        command: { type: 'market.marginFloor.set', payload: { family: 'fabric', minMarginPercent: '18', effectiveFrom: '2026-10-15', reason: 'raise floor' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revQuote,
        command: {
          type: 'market.quotation.save',
          payload: {
            input: {
              customerId: 'cust-a', currency: 'USD', season: 'AW26', validUntil: '2026-12-31',
              deliveryTerms: 'FOB', paymentTerms: 'TT 30', note: '', fileIds: [],
              lines: [{ productId: 'prod-1', sourceDevId: '', sourceVersionId: '', name: 'Wool Twill', style: 'WT-A', specification: '280gsm', qty: '100', unit: '米', price: '10', cost: '6' }],
            },
          },
        },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 3) AL2-06: cost.expense.payable vs concurrent relation update on supplier
      const s3 = cur().state as MistState;
      s3.orderCosts ??= { expenses: [] };
      s3.orderCosts.expenses.push({
        id: 'exp-1', code: 'EXP-1', scope: 'order', orderId: 'ord-a', category: 'freight', basis: 'fixed',
        amount: 500, currency: 'CNY', date: '2026-10-15', vendor: 'Mill Alpha', note: 'freight',
        shares: [{ orderId: 'ord-a', amount: 500, ratio: 1 }], createdAt: '2026-10-15T08:00:00Z', actor: 'Owner',
      } as any);
      const revExp = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revExp,
        command: { type: 'market.relation.hold', payload: { id: 'rel-cust-a', frozen: true, reason: 'concurrent relation edit' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revExp,
        command: { type: 'cost.expense.payable', payload: { id: 'exp-1', supplierId: 'sup-1', invoiceNo: 'EXP-INV-1', due: '2026-11-15' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 4) AL2-09: rfq.award vs concurrent fxrate.period.save
      const s4 = cur().state as MistState;
      (s4.rfqs ??= []).push({
        id: 'rfq-1', code: 'RFQ-1', orderId: 'ord-a', lineId: 'line-a', kind: 'material', materialKind: 'fabric', description: 'Wool Twill',
        quantity: 100, unit: '米', due: '2026-11-15', terms: '月结 30 天', destination: 'WH', note: '', state: 'open',
        quotes: [{ id: 'rq-1', supplierId: 'sup-1', supplier: 'Mill Alpha', price: 58, currency: 'CNY', terms: '月结 30 天', promisedDue: '2026-11-10', validUntil: '2026-12-01', note: '', fileIds: [], at: '2026-10-14T00:00:00Z' }],
        createdAt: '2026-10-14T00:00:00Z', actor: 'Owner',
      } as any);
      const revRfq = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revRfq,
        command: { type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.15', source: 'PBOC' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revRfq,
        command: { type: 'rfq.award', payload: { id: 'rfq-1', quoteId: 'rq-1', reason: 'award' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 5) AL2-04: finance.advance.apply vs concurrent funding.assign on same receipt
      const s5 = cur().state as MistState;
      s5.receipts.push({ id: 'rcpt-adv', code: 'RC-ADV', date: '2026-10-10', payer: 'North Buyer', amount: 5000, remaining: 5000, currency: 'USD', ref: 'ADV-1', open: 5000, state: '待核销', customerId: 'cust-a' } as any);
      (s5.orderFunding ??= { assignments: [] }).assignments.push({
        id: 'asg-1', receiptId: 'rcpt-adv', customerId: 'cust-a', orderId: 'ord-a', amount: 2000, currency: 'USD',
        state: 'active', note: 'deposit', createdAt: '2026-10-10T00:00:00Z', actor: 'Owner',
      } as any);
      const revAdv = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revAdv,
        command: { type: 'funding.assign', payload: { id: 'asg-1', receiptId: 'rcpt-adv', customerId: 'cust-a', orderId: 'ord-a', amount: 1500, note: 'adjust advance' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revAdv,
        command: { type: 'finance.advance.apply', payload: { assignmentId: 'asg-1' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    });
  });
});
