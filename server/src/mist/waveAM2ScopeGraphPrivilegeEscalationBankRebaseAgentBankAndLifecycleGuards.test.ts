import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import * as contract from '../shared/mistWorkspace';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { scopedTargetViolation, type MistDataScope } from '../shared/mistDataScopeCore';
import { orderCancelBlockers } from '../shared/mistOrderGovernance';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { createHRRouter } from '../hr/route';
import { maskSensitiveCommandInput, projectState } from './access';
import { restrictedSensitiveFiles, sensitiveOriginalFileIds, supplierBillFileIds } from './filePrivacy';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';

const COMPANY_ID = '33333333-3333-4333-8333-333333333333';
const SCOPE_A: MistDataScope = { userIds: ['u-a'], teamIds: ['team-a'], companyId: COMPANY_ID, role: 'member' };

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `am2-${++seq}`,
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
  state.market.suppliers.push(
    {
      id: 'sup-1', code: 'S1', name: 'Mill Alpha', type: '面料厂', country: 'CN', address: 'Zone A',
      capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 20, status: 'active',
      contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
      bankAccounts: [{ id: 'sba-1', currency: 'CNY', bankName: 'ICBC', accountName: 'Mill Alpha Co', accountNo: '6222021234567890123', swift: 'ICBKCNBJ', isDefault: true, status: 'active', createdAt: ctx.now, updatedAt: ctx.now }],
    } as any,
  );
  state.market.relations.push(
    { id: 'rel-cust-a', kind: 'customer', customerId: 'cust-a', partyId: 'cust-a', name: 'North Buyer', status: 'active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'rel-cust-b', kind: 'customer', customerId: 'cust-b', partyId: 'cust-b', name: 'South Buyer', status: 'active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'rel-sup-1', kind: 'supplier', supplierId: 'sup-1', partyId: 'sup-1', name: 'Mill Alpha', status: 'active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
  );
  state.devs.push(
    { id: 'dev-a', code: 'DEV-A', title: 'Own Dev', type: 'fabric', customerId: 'cust-a', customer: 'North Buyer', owner: 'Alice', ownerId: 'u-a', status: '进行中', values: {} } as any,
    { id: 'dev-b', code: 'DEV-B', title: 'Foreign Dev', type: 'fabric', customerId: 'cust-b', customer: 'South Buyer', owner: 'Bob', ownerId: 'u-b', status: '进行中', values: {} } as any,
    { id: 'dev-c', code: 'DEV-C', title: 'Legacy Linked Dev', type: 'fabric', customerId: 'cust-b', customer: 'South Buyer', owner: 'Bob', ownerId: 'u-b', status: '进行中', values: {} } as any,
  );
  state.versions.push(
    { id: 'ver-a', devId: 'dev-a', code: 'V1', label: 'V1', status: 'draft' } as any,
    { id: 'ver-b', devId: 'dev-b', code: 'V1', label: 'V1', status: 'draft' } as any,
  );
  state.market.products.push(
    {
      id: 'prod-1', sku: 'WT-A', name: 'Wool Twill', category: 'fabric', cost: '6', refPrice: '10',
      currency: 'USD', unit: '米', status: 'active', supplierId: 'sup-1', supplierCode: 'S1',
      color: 'Navy', composition: '100% Wool', specification: '280gsm', season: 'AW26', note: '',
      fileIds: [], customerCodes: [{ customerId: 'cust-b', code: 'B-OLD', name: 'South Twill' }],
      specs: {}, createdAt: ctx.now, updatedAt: ctx.now,
    } as any,
  );
  state.orders.push(
    {
      id: 'ord-a', code: 'SO-A', customerId: 'cust-a', customer: 'North Buyer', type: 'fabric', season: 'AW26',
      currency: 'USD', amount: 10000, qty: 100, due: '2026-12-01', owner: 'Alice', ownerId: 'u-a',
      state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now,
      governance: {
        status: 'approved', contract: { kind: 'external' },
        approvedSnapshot: {
          orderId: 'ord-a', code: 'SO-A', type: 'fabric', customerId: 'cust-a', customer: 'North Buyer',
          season: 'AW26', currency: 'USD', due: '2026-12-01', contract: { kind: 'external' },
          lines: [{ id: 'line-a', name: 'Wool Twill', style: 'WT-A', img: 'fabric', qty: 100, unit: '米', price: 100 }],
        },
      },
    } as any,
    { id: 'ord-b', code: 'SO-B', customerId: 'cust-b', customer: 'South Buyer', type: 'fabric', season: 'AW26', currency: 'USD', amount: 10000, qty: 100, due: '2026-12-01', owner: 'Bob', ownerId: 'u-b', state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now, governance: { status: 'approved', contract: { kind: 'external' } } } as any,
  );
  state.orderLines.push(
    { id: 'line-a', orderId: 'ord-a', name: 'Wool Twill', style: 'WT-A', qty: 100, unit: '米', price: 100, img: 'fabric' } as any,
    { id: 'line-b', orderId: 'ord-b', name: 'Wool Twill', style: 'WT-B', qty: 100, unit: '米', price: 100, img: 'fabric' } as any,
  );
  state.invoices.push(
    { id: 'inv-a', code: 'INV-A', orderId: 'ord-a', customerId: 'cust-a', customer: 'North Buyer', amount: 10000, open: 10000, currency: 'USD', state: '待收', due: '2026-12-15', issuedAt: '2026-10-01', financeStatus: 'confirmed' } as any,
  );
  state.market.quotations.push(
    { id: 'qt-a', code: 'QT-A', customerId: 'cust-a', customer: 'North Buyer', currency: 'USD', status: 'draft', validUntil: '2026-12-31', lines: [], fileIds: [], total: 1000, createdAt: ctx.now, updatedAt: ctx.now, ownerId: 'u-a' } as any,
    { id: 'qt-b', code: 'QT-B', customerId: 'cust-b', customer: 'South Buyer', currency: 'USD', status: 'draft', validUntil: '2026-12-31', lines: [], fileIds: [], total: 1000, createdAt: ctx.now, updatedAt: ctx.now, ownerId: 'u-b' } as any,
  );
  state.crm!.opportunities.push({
    id: 'opp-a', code: 'OPP-A', customerId: 'cust-a', title: 'AW26 Pitch', stage: 'Qualification',
    currency: 'USD', amount: 5000, ownerId: 'u-a', owner: 'Alice',
    devIds: ['dev-c'], quotationIds: [], orderIds: [], createdAt: ctx.now, updatedAt: ctx.now,
  } as any);
  return state;
}

describe('Wave AM2 — scope graph privilege escalation, bank/ERP rebase read keys, agent bank ceiling, HR transfer/team tx, and ERP lifecycle guards', () => {
  it('AM2-01, AM2-02, AM2-13, AM2-14, AM2-18: scopedTargetViolation blocks graph privilege escalation, direct foreign source citations, season void, foreign sample/merged disposal, and foreign customerCodes mutation', () => {
    const state = makeBaseState();

    // AM2-01: crm.opportunity.save blocks adding foreign order/quotation/dev links, preserves unchanged legacy link
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'crm.opportunity.save',
      payload: { input: { customerId: 'cust-a', title: 'New', orderIds: ['ord-b'] } },
    })).toEqual({ path: 'orders', id: 'ord-b' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'crm.opportunity.save',
      payload: { input: { customerId: 'cust-a', title: 'New', quotationIds: ['qt-b'] } },
    })).toEqual({ path: 'market.quotations', id: 'qt-b' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'crm.opportunity.save',
      payload: { input: { customerId: 'cust-a', title: 'New', devIds: ['dev-b'] } },
    })).toEqual({ path: 'devs', id: 'dev-b' });
    // Editing opp-a while keeping its legacy dev-c untouched and adding own ord-a succeeds
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'crm.opportunity.save',
      payload: { id: 'opp-a', input: { customerId: 'cust-a', title: 'Updated', devIds: ['dev-c'], orderIds: ['ord-a'] } },
    })).toBeNull();

    // AM2-02: order.create / order.governance.saveDraft / market.quotation.save / development.submit block direct foreign citations, while preserving shared-product references
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'order.create',
      payload: { customerId: 'cust-a', lines: [{ sourceQuotationId: 'qt-b' }] },
    })).toEqual({ path: 'market.quotations', id: 'qt-b' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'order.create',
      payload: { customerId: 'cust-a', lines: [{ sourceDevId: 'dev-b', sourceVersionId: 'ver-b' }] },
    })).toEqual({ path: 'devs', id: 'dev-b' });
    // Shared product with underlying foreign dev/version MUST stay allowed!
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'order.create',
      payload: { customerId: 'cust-a', lines: [{ sourceProductId: 'prod-1', sourceDevId: 'dev-b', sourceVersionId: 'ver-b' }] },
    })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'market.quotation.save',
      payload: { input: { customerId: 'cust-a', previousId: 'qt-b', lines: [] } },
    })).toEqual({ path: 'market.quotations', id: 'qt-b' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'market.quotation.save',
      payload: { input: { customerId: 'cust-a', lines: [{ sourceVersionId: 'ver-b' }] } },
    })).toEqual({ path: 'versions', id: 'ver-b' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'market.quotation.save',
      payload: { input: { customerId: 'cust-a', lines: [{ productId: 'prod-1', sourceDevId: 'dev-b', sourceVersionId: 'ver-b' }] } },
    })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'development.submit',
      payload: { values: { customerId: 'cust-a', sourceDevId: 'dev-b' } },
    })).toEqual({ path: 'devs', id: 'dev-b' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'development.update',
      payload: { devId: 'dev-a', values: { sourceVersionId: 'ver-b' } },
    })).toEqual({ path: 'versions', id: 'ver-b' });

    // AM2-13: market.season.void blocked for restricted scope
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'market.season.void',
      payload: { id: 'season-1' },
    })).not.toBeNull();

    // AM2-14: sample.request.fulfill checks sampleId; payable.disposal.review/reverse checks merged purchase ownership
    (state.sampleRequests ??= []).push({ id: 'sr-a', orderId: 'ord-a', customerId: 'cust-a', ownerId: 'u-a', state: 'open' } as any);
    state.fulfillment!.samples.push(
      { id: 'smp-a', source: { kind: 'orderLine', orderId: 'ord-a', lineId: 'line-a' } } as any,
      { id: 'smp-b', source: { kind: 'orderLine', orderId: 'ord-b', lineId: 'line-b' } } as any,
    );
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'sample.request.fulfill',
      payload: { id: 'sr-a', sampleId: 'smp-b' },
    })).toEqual({ path: 'fulfillment.samples', id: 'smp-b' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'sample.request.fulfill',
      payload: { id: 'sr-a', sampleId: 'smp-a' },
    })).toBeNull();

    state.fulfillment!.purchases.push(
      { id: 'po-merged', groupId: 'grp-m1', code: 'PO-M1', orderId: 'ord-a', supplierId: 'sup-1' } as any,
      { id: 'po-merged-b', groupId: 'grp-m1', code: 'PO-M2', orderId: 'ord-b', supplierId: 'sup-1' } as any,
    );
    state.fulfillment!.stock.push({ id: 'st-merged', orderId: 'ord-a', purchaseId: 'po-merged', available: 10, quantity: 10 } as any);
    state.fulfillment!.stockMovements.push({ id: 'mv-disp-1', stockId: 'st-merged', kind: 'return', quantity: 5 } as any);
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'payable.disposal.review',
      payload: { returnId: 'mv-disp-1', decision: 'approved' },
    })).toEqual({ path: 'fulfillment.stockMovements', id: 'mv-disp-1' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'payable.disposal.reverse',
      payload: { returnId: 'mv-disp-1', reason: 'undo' },
    })).toEqual({ path: 'fulfillment.stockMovements', id: 'mv-disp-1' });

    // AM2-18: market.product.save blocks mutating/removing foreign customerCodes, allows editing own while preserving untouched foreign
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'market.product.save',
      payload: { id: 'prod-1', input: { customerCodes: [{ customerId: 'cust-b', code: 'B-TAMPERED', name: 'South Twill' }] } },
    })).toEqual({ path: 'customers', id: 'cust-b' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'market.product.save',
      payload: { id: 'prod-1', input: { customerCodes: [] } },
    })).toEqual({ path: 'customers', id: 'cust-b' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'market.product.save',
      payload: { id: 'prod-1', input: { customerCodes: [{ customerId: 'cust-b', code: 'B-OLD', name: 'South Twill' }, { customerId: 'cust-a', code: 'A-NEW', name: 'North Twill' }] } },
    })).toBeNull();
  });

  it('AM2-03: HR Transfer without canAssignJobs blocks self cross-dept transfer, department head transfer, and active orderApprovalAuthority holder transfer while permitting ordinary staff transfer', async () => {
    const HR_ID = 'hr-user';
    const STAFF_ID = 'staff-1';
    const salesRoleId = `role-sales@${COMPANY_ID}`;

    const makeHarness = (opts: { targetUserId: string; isDeptHead?: boolean; isApprovalHolder?: boolean; canAssignJobs: boolean }) => {
      const roles: Record<string, { id: string; companyId: string; code: string; name: string }> = {
        [salesRoleId]: { id: salesRoleId, companyId: COMPANY_ID, code: 'role-sales', name: '业务员' },
      };
      const depts: Record<string, { id: string; companyId: string; name: string; parentId: string; status: string; headId: string | null }> = {
        'dept-1': { id: 'dept-1', companyId: COMPANY_ID, name: '业务一部', parentId: 'root', status: 'active', headId: opts.isDeptHead ? opts.targetUserId : null },
        'dept-2': { id: 'dept-2', companyId: COMPANY_ID, name: '业务二部', parentId: 'root', status: 'active', headId: null },
      };
      const tx = {
        $queryRaw: vi.fn(async () => [{ id: COMPANY_ID }]),
        company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active', seatLimit: null })) },
        companyMember: {
          findUnique: vi.fn(async ({ where }: any) => {
            const uid = where.companyId_userId.userId;
            return {
              companyId: COMPANY_ID, userId: uid, status: 'active',
              user: {
                id: uid, status: 'active', deletedAt: null, primaryDeptId: 'dept-1', metadata: null,
                roles: [{ roleId: salesRoleId, departmentId: 'dept-1', role: roles[salesRoleId], department: depts['dept-1'] }],
              },
            };
          }),
          findUniqueOrThrow: vi.fn(async () => ({ companyId: COMPANY_ID, userId: opts.targetUserId, status: 'active' })),
          update: vi.fn(async () => ({})),
        },
        employeeProfile: {
          findUnique: vi.fn(async () => ({ id: 'prof-1', companyId: COMPANY_ID, userId: opts.targetUserId, hireDate: '2026-01-01', employmentStatus: 'Regular', deletedAt: null })),
          update: vi.fn(async () => ({})),
        },
        employmentEvent: {
          findFirst: vi.fn(async () => null),
          create: vi.fn(async ({ data }: any) => data),
        },
        role: { findFirst: vi.fn(async ({ where }: any) => roles[where.id] ?? null) },
        department: {
          findFirst: vi.fn(async ({ where }: any) => {
            if (where?.headId) {
              const found = Object.values(depts).find(d => d.headId === where.headId && d.status === 'active' && d.id !== where?.id?.not);
              return found ?? null;
            }
            return depts[where.id] ?? null;
          }),
          updateMany: vi.fn(async () => ({ count: 0 })),
        },
        orderApprovalAuthority: {
          findFirst: vi.fn(async () => (opts.isApprovalHolder ? { id: 'auth-1', companyId: COMPANY_ID, userId: opts.targetUserId, active: true } : null)),
        },
        userRole: { deleteMany: vi.fn(async () => ({ count: 0 })), create: vi.fn(async ({ data }: any) => data) },
        userAccount: { update: vi.fn(async ({ data }: any) => data) },
        teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
        team: { updateMany: vi.fn(async () => ({ count: 0 })) },
        auditLog: { create: vi.fn(async ({ data }: any) => data) },
      };
      const prisma = { $transaction: vi.fn(async (fn: any) => fn(tx)) } as any;
      return createCompanyEmploymentService(prisma, COMPANY_ID, HR_ID, { canAssignJobs: opts.canAssignJobs });
    };

    // 1) Self cross-dept transfer without canAssignJobs -> 403
    await expect(makeHarness({ targetUserId: HR_ID, canAssignJobs: false }).recordEmploymentEvent(HR_ID, {
      userId: HR_ID, type: 'Transfer', effectiveDate: '2026-10-15', toDeptId: 'dept-2',
    })).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    // 2) Active department head cross-dept transfer without canAssignJobs -> 403
    await expect(makeHarness({ targetUserId: STAFF_ID, isDeptHead: true, canAssignJobs: false }).recordEmploymentEvent(HR_ID, {
      userId: STAFF_ID, type: 'Transfer', effectiveDate: '2026-10-15', toDeptId: 'dept-2',
    })).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    // 3) Active orderApprovalAuthority holder cross-dept transfer without canAssignJobs -> 403
    await expect(makeHarness({ targetUserId: STAFF_ID, isApprovalHolder: true, canAssignJobs: false }).recordEmploymentEvent(HR_ID, {
      userId: STAFF_ID, type: 'Transfer', effectiveDate: '2026-10-15', toDeptId: 'dept-2',
    })).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    // 4) Ordinary non-head, non-authority staff cross-dept transfer without canAssignJobs -> allowed
    const okStaff = await makeHarness({ targetUserId: STAFF_ID, canAssignJobs: false }).recordEmploymentEvent(HR_ID, {
      userId: STAFF_ID, type: 'Transfer', effectiveDate: '2026-10-15', toDeptId: 'dept-2',
    });
    expect(okStaff.event.type).toBe('Transfer');

    // 5) Department head transfer WITH canAssignJobs -> allowed
    const okHead = await makeHarness({ targetUserId: STAFF_ID, isDeptHead: true, canAssignJobs: true }).recordEmploymentEvent(HR_ID, {
      userId: STAFF_ID, type: 'Transfer', effectiveDate: '2026-10-15', toDeptId: 'dept-2',
    });
    expect(okHead.event.type).toBe('Transfer');
  });

  it('AM2-05 & AM2-06: agent ceiling masks supplier bank accounts in projectState/commandInput and blocks supplier bill files while human finance retains access', () => {
    const state = makeBaseState();
    state.files.push(
      { id: 'f-bill-nonvat', name: 'general-invoice.pdf', mimeType: 'application/pdf', size: 222, sha256: 'a'.repeat(64), storageKey: 'k/bill-1', createdAt: '2026-10-15T00:00:00Z' },
      { id: 'f-bill-hist', name: 'reclassified.pdf', mimeType: 'application/pdf', size: 223, sha256: 'b'.repeat(64), storageKey: 'k/bill-2', createdAt: '2026-10-15T00:00:00Z' },
    );
    state.payables!.bills.push({
      id: 'bill-1', code: 'AP-1', supplierId: 'sup-1', supplier: 'Mill Alpha', invoiceNo: 'GEN-001',
      invoiceType: 'vat-general', amount: 1000, taxAmount: 0, currency: 'CNY', date: '2026-10-10', due: '2026-11-10',
      lines: [], fileIds: ['f-bill-nonvat'], invoiceTypeHistory: [{ invoiceType: 'vat-general', at: '2026-10-10T00:00:00Z', actor: 'Fin', fileIds: ['f-bill-hist'] }],
      note: '', createdAt: '2026-10-10T00:00:00Z', actor: 'Fin',
    } as any);
    state.payables!.requests!.push({
      id: 'pr-bank', code: 'PR-B1', purpose: 'bill', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', amount: 1000,
      lines: [], reason: 'pay', fileIds: [], requesterId: 'u-a', requester: 'Alice', submittedAt: '2026-10-12T00:00:00Z',
      reviewerIds: [], state: 'pending', paymentHistory: [],
      payee: { bankName: 'ICBC', accountName: 'Mill Alpha Co', accountNo: '6222021234567890123', swift: 'ICBKCNBJ' },
      snapshot: [{ label: '收款账户', value: 'ICBC / 6222021234567890123 / ICBKCNBJ' }],
    } as any);

    const makeActor = (permissions: string[], agent = false): any => ({
      userId: 'u-fin', roles: [], permissions, authorizationLoaded: true, departmentIds: [],
      ...(agent ? { actorKind: 'agent' } : {}),
    });
    const finHuman = makeActor(['vouchers:read', 'vouchers:write', 'invoices:read', 'invoices:write', 'suppliers:read'], false);
    const finAgent = makeActor(['vouchers:read', 'vouchers:write', 'invoices:read', 'invoices:write', 'suppliers:read'], true);

    // AM2-05: projectState masks supplier bank & payment request payee for agent, preserves for human finance
    const emptyState = () => createMistState(baseCtx(), 'empty');
    const projAgent = projectState(state, finAgent, emptyState).state;
    expect(projAgent.market.suppliers[0].bankAccounts?.[0].accountNo).not.toBe('6222021234567890123');
    expect(projAgent.market.suppliers[0].bankAccounts?.[0].swift).toBeUndefined();
    expect(projAgent.payables?.requests?.[0].payee?.accountNo).not.toBe('6222021234567890123');
    expect(projAgent.payables?.requests?.[0].payee?.swift).toBeUndefined();

    const projHuman = projectState(state, finHuman, emptyState).state;
    expect(projHuman.market.suppliers[0].bankAccounts?.[0].accountNo).toBe('6222021234567890123');
    expect(projHuman.market.suppliers[0].bankAccounts?.[0].swift).toBe('ICBKCNBJ');

    // AM2-05: maskSensitiveCommandInput masks bank account inputs for agent even with vouchers:write
    const maskedAgentCmd = maskSensitiveCommandInput(finAgent, 'market.supplier.bank.save', {
      supplierId: 'sup-1', input: { bankName: 'ICBC', accountNo: '6222021234567890123', swift: 'ICBKCNBJ' },
    }) as any;
    expect(maskedAgentCmd.input.accountNo).not.toBe('6222021234567890123');
    expect(maskedAgentCmd.input.swift).toBeUndefined();

    // AM2-06: supplierBillFileIds registered in sensitiveOriginalFileIds and denied to agent & unauthorized humans
    expect([...supplierBillFileIds(state)].sort()).toEqual(['f-bill-hist', 'f-bill-nonvat']);
    expect(sensitiveOriginalFileIds(state).has('f-bill-nonvat')).toBe(true);
    expect(sensitiveOriginalFileIds(state).has('f-bill-hist')).toBe(true);

    const deniedAgent = restrictedSensitiveFiles(state, finAgent, 'owner');
    expect(deniedAgent.has('f-bill-nonvat')).toBe(true);
    expect(deniedAgent.has('f-bill-hist')).toBe(true);

    const deniedSales = restrictedSensitiveFiles(state, makeActor(['products:read', 'invoices:read']), 'owner');
    expect(deniedSales.has('f-bill-nonvat')).toBe(true);
    expect(deniedSales.has('f-bill-hist')).toBe(true);

    const deniedFin = restrictedSensitiveFiles(state, finHuman, 'owner');
    expect(deniedFin.has('f-bill-nonvat')).toBe(false);
    expect(deniedFin.has('f-bill-hist')).toBe(false);
  });

  it('AM2-10, AM2-11, AM2-12, AM2-17: fulfillment return reversal vs final settlement, amendment in-transit transfer bound, order cancel blockers/cleanup, and archived relation guards', () => {
    const ctx = baseCtx({ actorId: 'owner', actorName: 'Owner' });

    // AM2-10: fulfillment.procurement.return.reverse blocked when purchase has pending/confirmed final settlement
    const s10 = makeBaseState();
    s10.fulfillment!.purchases.push({
      id: 'po-1', code: 'PO-1', orderId: 'ord-a', lineId: 'line-a', supplierId: 'sup-1', supplier: 'Mill Alpha',
      item: 'Wool Twill', quantity: 100, received: 10, unit: '米', price: 50, currency: 'CNY', due: '2026-11-15',
      state: 'approved', destination: 'warehouse', location: '上海仓', terms: '月结', note: '', fileIds: [],
    } as any);
    s10.fulfillment!.receipts.push({
      id: 'rec-1', code: 'RCV-1', purchaseId: 'po-1', quantity: 10, rejected: 2, date: '2026-10-12',
      destination: 'warehouse', location: '上海仓', evidence: '收货单', fileIds: [],
      returns: [{ id: 'ret-1', quantity: 2, disposition: 'replace', date: '2026-10-13', evidence: 'RT-1', at: ctx.now, actor: 'Owner' }],
    } as any);
    s10.payables!.settlements!.push({
      id: 'st-final', code: 'ST-F1', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 'sup-1', supplier: 'Mill Alpha',
      currency: 'CNY', unit: '米', price: 50, receiptIds: ['other-rec'], quantity: 8, rejected: 0, amount: 400,
      final: true, disputes: [], note: '', fileIds: [], state: 'pending', submitterId: 'owner', submittedBy: 'Owner', submittedAt: ctx.now,
    } as any);
    expect(() => applyMistCommand(s10, {
      type: 'fulfillment.procurement.return.reverse',
      payload: { receiptId: 'rec-1', returnId: 'ret-1', reason: '纠错' },
    }, ctx)).toThrow(/最终结算/);

    // AM2-12: purchaseAmendmentProblem includes inTransitToWarehouse without double-counting already-received transfers
    const s12 = makeBaseState();
    s12.fulfillment!.purchases.push({
      id: 'po-12', code: 'PO-12', kind: 'purchase', domain: 'fabric', orderId: 'ord-a', lineId: 'line-a',
      supplierId: 'sup-1', supplier: 'Mill Alpha', item: 'Wool Twill', quantity: 100, received: 40, unit: '米',
      price: 50, currency: 'CNY', due: '2026-11-15', state: 'approved', destination: 'warehouse', location: '上海仓',
      terms: '月结', note: '', fileIds: [],
      warehouseTransfers: [
        { id: 'tr-1', quantity: 20, date: '2026-10-12' },
        { id: 'tr-2', quantity: 15, date: '2026-10-14' },
      ],
    } as any);
    s12.fulfillment!.receipts.push({
      id: 'rec-tr', code: 'RCV-TR', purchaseId: 'po-12', quantity: 20, rejected: 0, date: '2026-10-12',
      destination: 'warehouse', location: '上海仓', evidence: '回仓签收', fileIds: [], factoryTransferId: 'tr-1',
    } as any);
    // received=40 + inTransitToWarehouse=(35 - 20 = 15) => floor is 55: 54 fails, 55 passes!
    const amendCtx = baseCtx({
      actorId: 'owner', actorName: 'Owner',
      authority: { supplier: { 'supplierCommitment.approvers.purchase.fabric': { userIds: ['u-b'], version: 1 } } } as any,
    });
    expect(() => applyMistCommand(s12, {
      type: 'fulfillment.procurement.amend',
      payload: { id: 'po-12', quantity: 54, price: 50, due: '2026-11-15', reason: '缩减数量', evidence: '供应商确认函', fileIds: [] },
    }, amendCtx)).toThrow(/55/);
    expect(() => applyMistCommand(s12, {
      type: 'fulfillment.procurement.amend',
      payload: { id: 'po-12', quantity: 55, price: 50, due: '2026-11-15', reason: '缩减至下限', evidence: '供应商确认函', fileIds: [] },
    }, amendCtx)).not.toThrow();

    // AM2-11: orderCancelBlockers blocks active sampleRequests & bound stock; decideCancel cleans Draft invoiceDrafts & open rfqs
    const s11 = makeBaseState();
    (s11.sampleRequests ??= []).push({ id: 'sr-block', orderId: 'ord-a', customerId: 'cust-a', state: 'open' } as any);
    s11.fulfillment!.stock.push({ id: 'stk-block', orderId: 'ord-a', available: 5, quantity: 5 } as any);
    const blockers = orderCancelBlockers(s11, { id: 'ord-a' });
    expect(blockers.some(b => b.includes('索样申请'))).toBe(true);
    expect(blockers.some(b => b.includes('在库或锁定库存'))).toBe(true);

    s11.sampleRequests = [];
    s11.fulfillment!.stock = [];
    s11.invoices = [];
    (s11.platform!.invoiceDrafts ??= []).push(
      { id: 'draft-a', orderId: 'ord-a', state: 'Draft' } as any,
      { id: 'draft-b', orderId: 'ord-b', state: 'Draft' } as any,
    );
    (s11.rfqs ??= []).push(
      { id: 'rfq-open', code: 'RFQ-1', orderId: 'ord-a', state: 'open' } as any,
      { id: 'rfq-other', code: 'RFQ-2', orderId: 'ord-b', state: 'open' } as any,
    );
    const reqCancelCtx = baseCtx({
      actorId: 'u-a', actorName: 'Alice',
      authority: { orderReviewerIds: { fabric: ['owner'], garment: ['owner'] } } as any,
    });
    const reqRes = applyMistCommand(s11, {
      type: 'order.governance.requestCancel',
      payload: { orderId: 'ord-a', reason: '客户取消' },
    }, reqCancelCtx);
    const cancelId = (reqRes.state.orders[0] as any).governance.cancellation.id;
    const decideCtx = baseCtx({
      actorId: 'owner', actorName: 'Owner',
      authority: { orderReviewerIds: { fabric: ['owner'], garment: ['owner'] } } as any,
    });
    const cancelled = applyMistCommand(reqRes.state, {
      type: 'order.governance.decide',
      payload: { id: `ord-a#cancel:${cancelId}`, decision: 'approved', note: '同意取消' },
    }, decideCtx).state;
    expect(cancelled.platform!.invoiceDrafts.map((d: any) => d.id)).toEqual(['draft-b']);
    expect(cancelled.rfqs!.find((r: any) => r.id === 'rfq-open')?.state).toBe('cancelled');
    expect(cancelled.rfqs!.find((r: any) => r.id === 'rfq-other')?.state).toBe('open');

    // AM2-17: archived relation blocks screening, lead creation/relink, and lookbook creation/relink
    const s17 = makeBaseState();
    s17.market.relations[0].status = 'archived';
    s17.market.shows.push({ id: 'show-1', name: 'Premiere Vision', city: 'Paris', startDate: '2026-10-01', endDate: '2026-10-03', budget: '10000', currency: 'USD', status: 'Active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any);
    expect(() => applyMistCommand(s17, {
      type: 'market.relation.screening',
      payload: { id: 'rel-cust-a', kind: 'sanctions', result: 'clear', basis: 'check', screenedOn: '2026-10-10', nextReview: '2027-10-10' },
    }, ctx)).toThrow(/已停用/);
    expect(() => applyMistCommand(s17, {
      type: 'market.lead.save',
      payload: { input: { name: 'Ann', company: 'North Buyer', demand: 'Wool', source: 'show', parentId: 'show-1', customerId: 'cust-a', estimatedValue: '1000', currency: 'USD' } },
    } as any, ctx)).toThrow(/已停用/);
    expect(() => applyMistCommand(s17, {
      type: 'market.lookbook.save',
      payload: { input: { name: 'AW26 Book', customerId: 'cust-a', productIds: ['prod-1'] } },
    } as any, ctx)).toThrow(/已停用/);
  });

  it('AM2-16: POST /hr/teams validates department, leader, and creates team atomically inside prisma.$transaction', async () => {
    const calls: string[] = [];
    const txClient = {
      department: {
        findUnique: vi.fn(async () => {
          calls.push('tx.department.findUnique');
          return { id: 'dept-1', parentId: 'root', status: 'active' };
        }),
      },
      userRole: {
        findFirst: vi.fn(async () => {
          calls.push('tx.userRole.findFirst');
          return { id: 'ur-1', user: { status: 'active', deletedAt: null } };
        }),
      },
      team: {
        create: vi.fn(async ({ data }: any) => {
          calls.push('tx.team.create');
          return { ...data, status: 'active', createdAt: new Date(), updatedAt: new Date() };
        }),
      },
    };
    const outerPrisma = {
      $transaction: vi.fn(async (fn: any) => {
        calls.push('prisma.$transaction');
        return fn(txClient);
      }),
      department: {
        findUnique: vi.fn(async () => {
          calls.push('OUTER.department.findUnique');
          return { id: 'dept-1', parentId: 'root', status: 'active' };
        }),
      },
      userRole: {
        findFirst: vi.fn(async () => {
          calls.push('OUTER.userRole.findFirst');
          return { id: 'ur-1', user: { status: 'active', deletedAt: null } };
        }),
      },
      team: {
        create: vi.fn(async () => {
          calls.push('OUTER.team.create');
          throw new Error('must not call outer team.create');
        }),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };

    const app = express();
    app.use(express.json());
    app.use('/hr', createHRRouter({ prisma: outerPrisma as any, requireAuth: false }));

    const res = await request(app)
      .post('/hr/teams')
      .send({ name: '面料一组', departmentId: 'dept-1', leaderId: 'u-a' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(calls).toEqual([
      'prisma.$transaction',
      'tx.department.findUnique',
      'tx.userRole.findFirst',
      'tx.team.create',
    ]);
  });

  describe('MistRepository rebase conflict guards — AM2-04, AM2-07, AM2-08, AM2-09, AM2-15', () => {
    let root: string;
    let db: MemoryMistDatabase;
    let auth: ReturnType<typeof testAuthority>;
    let files: MistPrivateFiles;
    let repo: MistRepository;
    let wid: string;

    beforeEach(async () => {
      root = await mkdtemp(path.join(tmpdir(), 'mist-am2-repo-'));
      db = new MemoryMistDatabase();
      auth = testAuthority();
      auth.users.get('owner')!.permissions = ['*'];
      auth.users.get('other')!.permissions = ['*'];
      for (const uid of ['owner', 'other', 'u-a', 'u-b']) {
        db.companyMembers.push({ companyId: COMPANY_ID, userId: uid, status: 'active' });
      }
      files = new MistPrivateFiles(root);
      repo = new MistRepository(db as any, contract, files, auth.authorize, () => new Date('2026-10-15T08:00:00Z'));
      const created = await repo.create({ ...testActor('owner'), companyId: COMPANY_ID } as any, { name: 'AM2 Repo', seed: 'empty' }, true);
      wid = created.id;
      const seeded = makeBaseState();
      seeded.memberIds = ['owner', 'other', 'u-a', 'u-b'];
      seeded.bankAccounts = [
        { id: 'ba-usd', name: 'USD Main', bankName: 'BOC', accountNo: '1111', currency: 'USD', openingBalance: 10000, status: 'active', createdAt: '2026-01-01T00:00:00Z' } as any,
        { id: 'ba-usd-2', name: 'USD Sub', bankName: 'BOC', accountNo: '2222', currency: 'USD', openingBalance: 10000, status: 'active', createdAt: '2026-01-01T00:00:00Z' } as any,
      ];
      db.workspaces.get(wid)!.state = seeded;
    });

    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it('returns 409 REVISION_CONFLICT for stale concurrent bank payment, credit apply, reconcile vs funding, payable allocation, and fabric allocation while allowing disjoint bank accounts', async () => {
      const owner: any = { ...testActor('owner'), companyId: COMPANY_ID };
      const other: any = { ...testActor('other'), companyId: COMPANY_ID };
      const cur = () => db.workspaces.get(wid)!;

      // 1) AM2-04: finance.payment.save on same bankAccount -> 409; disjoint bankAccount -> 200
      const revPay = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revPay,
        command: { type: 'finance.payment.save', payload: { date: '2026-10-15', payee: 'Carrier A', amount: 100, currency: 'USD', ref: 'P1', accountId: 'ba-usd' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revPay,
        command: { type: 'finance.payment.save', payload: { date: '2026-10-15', payee: 'Carrier B', amount: 200, currency: 'USD', ref: 'P2', accountId: 'ba-usd' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revPay,
        command: { type: 'finance.payment.save', payload: { date: '2026-10-15', payee: 'Carrier C', amount: 200, currency: 'USD', ref: 'P3', accountId: 'ba-usd-2' } },
      } as any)).resolves.toBeTruthy();

      // 2) AM2-07: platform.credit.apply vs concurrent platform.credit.apply on same creditId
      const s2 = cur().state as MistState;
      (s2.platform!.credits ??= []).push({
        id: 'cn-1', code: 'CN-1', claimId: 'clm-1', customerId: 'cust-a', customer: 'North Buyer',
        orderId: 'ord-a', currency: 'USD', amount: 500, remaining: 500, status: 'Open', issuedAt: '2026-10-10',
        createdAt: '2026-10-10T00:00:00Z',
      } as any);
      const revCredit = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revCredit,
        command: { type: 'platform.credit.apply', payload: { creditId: 'cn-1', invoiceId: 'inv-a', amount: 100 } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revCredit,
        command: { type: 'platform.credit.apply', payload: { creditId: 'cn-1', invoiceId: 'inv-a', amount: 100 } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 3) AM2-08: finance.reconcile vs concurrent funding.assign on same receiptId
      const s3 = cur().state as MistState;
      s3.receipts.push({
        id: 'rcpt-1', code: 'RC-1', date: '2026-10-10', payer: 'North Buyer', amount: 2000, remaining: 2000,
        currency: 'USD', ref: 'WIRE-1', open: 2000, state: '待核销', customerId: 'cust-a', accountId: 'ba-usd',
      } as any);
      const revRec = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revRec,
        command: { type: 'funding.assign', payload: { receiptId: 'rcpt-1', customerId: 'cust-a', orderId: 'ord-a', amount: 500, note: 'lock deposit' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revRec,
        command: { type: 'finance.reconcile', payload: { receiptId: 'rcpt-1', invoiceId: 'inv-a', amount: 500 } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 4) AM2-09: payable.payment.allocate vs concurrent payable.payment.allocate on same payment/bill
      const s4 = cur().state as MistState;
      s4.payables!.bills.push({
        id: 'ap-bill-1', code: 'AP-B1', supplierId: 'sup-1', supplier: 'Mill Alpha', invoiceNo: 'SUP-INV-1',
        invoiceType: 'vat-general', amount: 1000, taxAmount: 0, currency: 'CNY', date: '2026-10-10', due: '2026-11-10',
        lines: [], fileIds: [], note: '', createdAt: '2026-10-10T00:00:00Z', actor: 'Owner',
      } as any);
      s4.payables!.payments.push({
        id: 'sp-alloc-1', code: 'SP-1', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY',
        amount: 1000, date: '2026-10-12', reference: 'PAY-1', actor: 'Owner', createdAt: '2026-10-12T00:00:00Z', fileIds: [],
      } as any);
      const revAlloc = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revAlloc,
        command: { type: 'payable.payment.allocate', payload: { supplierPaymentId: 'sp-alloc-1', allocations: [{ billId: 'ap-bill-1', amount: 400 }] } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revAlloc,
        command: { type: 'payable.payment.allocate', payload: { supplierPaymentId: 'sp-alloc-1', allocations: [{ billId: 'ap-bill-1', amount: 400 }] } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 5) AM2-15: order.fabric.allocate vs concurrent order.fabric.allocate on same fabricLineId
      const s5 = cur().state as MistState;
      const intContract = { kind: 'internal' as const, internalSupply: { group: 'garment' as const, receiverId: 'u-a' } };
      s5.orders.push(
        {
          id: 'ord-f-int', code: 'SO-FI', customerId: '', customer: '成衣 / Alice', type: 'fabric', season: 'AW26',
          currency: 'USD', amount: 5000, qty: 100, due: '2026-12-01', owner: 'Alice', ownerId: 'u-a',
          state: '生产中', tone: 'accent', progress: 10, createdAt: '2026-10-10T00:00:00Z',
          governance: {
            status: 'approved', contract: intContract,
            approvedSnapshot: {
              orderId: 'ord-f-int', code: 'SO-FI', type: 'fabric', customerId: '', customer: '成衣 / Alice',
              season: 'AW26', currency: 'USD', due: '2026-12-01', contract: intContract,
              lines: [{ id: 'line-f-int', name: 'Wool Twill Int', style: 'WT-I', img: 'fabric', qty: 100, unit: '米', price: 50 }],
            },
          },
        } as any,
        { id: 'ord-g1', code: 'SO-G1', customerId: 'cust-a', customer: 'North Buyer', type: 'garment', season: 'AW26', currency: 'USD', amount: 5000, qty: 100, due: '2026-12-01', owner: 'Alice', ownerId: 'u-a', state: '生产中', tone: 'accent', progress: 10, createdAt: '2026-10-10T00:00:00Z', governance: { status: 'approved', contract: { kind: 'external' } } } as any,
        { id: 'ord-g2', code: 'SO-G2', customerId: 'cust-a', customer: 'North Buyer', type: 'garment', season: 'AW26', currency: 'USD', amount: 5000, qty: 100, due: '2026-12-01', owner: 'Alice', ownerId: 'u-a', state: '生产中', tone: 'accent', progress: 10, createdAt: '2026-10-10T00:00:00Z', governance: { status: 'approved', contract: { kind: 'external' } } } as any,
      );
      s5.orderLines.push(
        { id: 'line-f-int', orderId: 'ord-f-int', name: 'Wool Twill Int', style: 'WT-I', qty: 100, unit: '米', price: 50, img: 'fabric' } as any,
        { id: 'line-g1', orderId: 'ord-g1', name: 'Coat A', style: 'CT-1', qty: 50, unit: '件', price: 100, img: 'garment', fulfillmentMode: 'cmt', cmtIncludedItems: [] } as any,
        { id: 'line-g2', orderId: 'ord-g2', name: 'Coat B', style: 'CT-2', qty: 50, unit: '件', price: 100, img: 'garment', fulfillmentMode: 'cmt', cmtIncludedItems: [] } as any,
      );
      const revFab = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revFab,
        command: { type: 'order.fabric.allocate', payload: { orderId: 'ord-g1', lineId: 'line-g1', fabricOrderId: 'ord-f-int', fabricLineId: 'line-f-int', metres: '40', expectedRevision: 0 } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revFab,
        command: { type: 'order.fabric.allocate', payload: { orderId: 'ord-g2', lineId: 'line-g2', fabricOrderId: 'ord-f-int', fabricLineId: 'line-f-int', metres: '40', expectedRevision: 0 } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    });
  });
});
