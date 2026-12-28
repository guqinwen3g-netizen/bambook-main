import { describe, expect, it, vi } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { projectState, isProcurementPriceCommand } from './access';
import { procurementDocumentFileIds } from './filePrivacy';
import { agentGet, agentQuery } from './agentRead';
import { payableBills } from '../shared/mistPayables';
import { customerStatementContent } from '../shared/mistCustomerStatement';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { createHrService } from '../hr/hrService';

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    now: '2026-12-28T05:00:00.000Z',
    actorId: 'u-1',
    actorName: '林青',
    id: () => `ad2-${++seq}`,
    can: () => true,
    members: [
      { id: 'u-boss', name: '老板', active: true, owner: true, groups: ['garment', 'fabric'], roles: ['role-super-admin'] },
      { id: 'u-1', name: '林青', active: true, owner: false, groups: ['garment', 'fabric'], roles: ['role-sales'] },
    ],
    authority: {
      orderReviewerIds: { garment: ['u-boss'], fabric: ['u-boss'] },
      businessReviewerIds: ['u-boss'],
    } as any,
    ...overrides,
  };
}

function emptyState(): MistState {
  return createMistState(makeCtx(), 'empty');
}

describe('Wave AD2 Backend Fabric Access, Payable Index Parity, Admin Email Revocation, HR Guards & Statement/Advance Invariants', () => {
  it('AD2-01 P1: masks fabric sourcing prices/suppliers/attachments and blocks fabric.answer candidates without suppliers:read', () => {
    expect(isProcurementPriceCommand('fabric.answer')).toBe(true);
    const s = emptyState();
    s.market.suppliers.push({ id: 'sup-1', code: 'S-1', name: 'SecretMill', contacts: [] } as any);
    s.files.push({ id: 'f-quote', name: 'mill-quote.pdf', mimeType: 'application/pdf', size: 120, createdAt: '2026-12-28T00:00:00Z' } as any);
    s.fabrics.push({
      id: 'fab-1', code: 'SR-F-001', name: 'Wool', request: '300gsm', owner: '林青', ownerId: 'u-1', due: '2026-12-30',
      state: '已结案', tone: 'ok', sub: '供应商报价 48.50 元', answer: '出厂价 48.50 CNY/米', confirmed: true, fileIds: ['f-quote'],
      candidates: [{ id: 'cand-1', supplierId: 'sup-1', supplier: 'SecretMill', article: 'W-300', price: '48.50', currency: 'CNY', moq: '500m', leadDays: '15d', note: '加工费 12.00 元' }],
      chosenCandidateId: 'cand-1',
    });
    s.events.push({ id: 'ev-1', entityType: 'fabric', entityId: 'fab-1', text: '确认寻样答复：采用 SecretMill W-300', at: '2026-12-28T01:00:00Z', actor: '林青' } as any);

    expect(procurementDocumentFileIds(s).has('f-quote')).toBe(true);

    const qcActor: any = { userId: 'u-qc', permissions: ['products:read'] };
    const { state: projected } = projectState(s, qcActor, emptyState);
    const fab = projected.fabrics[0];
    expect(fab.candidates?.[0].price).toBe('');
    expect(fab.candidates?.[0].priceMasked).toBe(true);
    expect(fab.candidates?.[0].supplierId).toBe('');
    expect(fab.candidates?.[0].supplier).toBe('已隐藏');
    expect(fab.candidates?.[0].note).not.toContain('12.00');
    expect(fab.answer).not.toContain('48.50');
    expect(projected.events.find(e => e.id === 'ev-1')?.text).toBe('确认寻样答复');

    // fabric.answer with candidates requires suppliers:read
    const s2 = emptyState();
    s2.market.suppliers.push({ id: 'sup-1', code: 'S-1', name: 'SecretMill', contacts: [] } as any);
    s2.fabrics.push({ id: 'fab-2', code: 'SR-F-002', name: 'Silk', request: '19mm', owner: '林青', ownerId: 'u-1', due: '2026-12-30', state: '寻样中', tone: 'warn', sub: '', answer: '', confirmed: false, fileIds: [] });
    expect(() => applyMistCommand(s2, {
      type: 'fabric.answer',
      payload: { id: 'fab-2', answer: '', fileIds: [], candidates: [{ supplierId: 'sup-1', article: 'SK-1', price: '88', currency: 'CNY', moq: '', leadDays: '', note: '' }] },
    }, makeCtx({ can: scope => scope === 'products:write' }))).toThrow(/供应商查看权限/);
  });

  it('AD2-02 P1: agentQuery payable_bills matches agentGet and payableBills for multi-bill & merged-settlement advance credits', () => {
    const s = emptyState();
    s.payables = {
      settlements: [
        { id: 'st-1', code: 'ST-001', supplierId: 'sup-1', supplier: 'MillA', currency: 'CNY', amount: 1000, state: 'confirmed', submittedAt: '2026-12-01T00:00:00Z', confirmation: { at: '2026-12-02T00:00:00Z', prepaymentApplied: 0 } },
        { id: 'st-2', code: 'ST-002', supplierId: 'sup-1', supplier: 'MillA', currency: 'CNY', amount: 500, state: 'confirmed', submittedAt: '2026-12-03T00:00:00Z', confirmation: { at: '2026-12-04T00:00:00Z', prepaymentApplied: 0 } },
      ],
      bills: [
        // Bill 1: amount 600 (from st-1 400 + st-2 200), already paid 300 directly -> baseRemaining = 300
        { id: 'b-1', code: 'AP-001', supplierId: 'sup-1', supplier: 'MillA', currency: 'CNY', amount: 600, state: 'open', registeredAt: '2026-12-05T00:00:00Z', dueDate: '2026-12-30', lines: [{ settlementId: 'st-1', amount: 400, linkedAt: '2026-12-05T00:00:00Z' }, { settlementId: 'st-2', amount: 200, linkedAt: '2026-12-05T00:00:00Z' }] },
        // Bill 2: amount 600 (from st-1 600), baseRemaining = 600
        { id: 'b-2', code: 'AP-002', supplierId: 'sup-1', supplier: 'MillA', currency: 'CNY', amount: 600, state: 'open', registeredAt: '2026-12-06T00:00:00Z', dueDate: '2026-12-30', lines: [{ settlementId: 'st-1', amount: 600, linkedAt: '2026-12-06T00:00:00Z' }] },
        // Bill 3: amount 300 (from st-2 300), baseRemaining = 300
        { id: 'b-3', code: 'AP-003', supplierId: 'sup-1', supplier: 'MillA', currency: 'CNY', amount: 300, state: 'open', registeredAt: '2026-12-07T00:00:00Z', dueDate: '2026-12-30', lines: [{ settlementId: 'st-2', amount: 300, linkedAt: '2026-12-07T00:00:00Z' }] },
      ],
      payments: [
        { id: 'p-adv-1', code: 'PAY-1', supplierId: 'sup-1', supplier: 'MillA', currency: 'CNY', amount: 400, purpose: 'settlement', settlementId: 'st-1', date: '2026-12-02' },
        { id: 'p-adv-2', code: 'PAY-2', supplierId: 'sup-1', supplier: 'MillA', currency: 'CNY', amount: 200, purpose: 'settlement', settlementId: 'st-2', date: '2026-12-04' },
        { id: 'p-dir-1', code: 'PAY-3', supplierId: 'sup-1', supplier: 'MillA', currency: 'CNY', amount: 300, purpose: 'bill', date: '2026-12-05' },
      ],
      allocations: [
        { id: 'al-1', supplierPaymentId: 'p-dir-1', billId: 'b-1', amount: 300, at: '2026-12-05T00:00:00Z' },
      ],
      deductions: [],
      reversals: [],
      requests: [],
    } as any;

    const canonical = new Map(payableBills(s).map(b => [b.id, b]));
    const financeActor: any = { userId: 'u-fin', permissions: ['vouchers:read', 'vouchers:write', 'invoices:read', 'invoices:write', 'procurement:read', 'suppliers:read', 'orders:read'] };
    const queryRes = agentQuery(s, financeActor, { type: 'payable_bill', limit: 20 }) as any;
    expect(queryRes.results).toHaveLength(3);
    for (const item of queryRes.results) {
      const truth = canonical.get(item.id)!;
      const got = agentGet(s, financeActor, 'payable_bill', item.id) as any;
      expect(item.summary.open).toBe(truth.open);
      expect(item.summary.advanceCredit).toBe(truth.advanceCredit);
      expect(got.balance?.open).toBe(truth.open);
      expect(got.balance?.advanceCredit).toBe(truth.advanceCredit);
    }
    // Specifically verify st-1 only put 300 on b-1 (respecting paid=300) and spilled 100 to b-2,
    // while st-2 put 0 on b-1 (remainingOnBill=0) and spilled 200 to b-3!
    expect(canonical.get('b-1')!.open).toBe(0);
    expect(canonical.get('b-2')!.open).toBe(500);
    expect(canonical.get('b-3')!.open).toBe(100);
  });

  it('AD2-03 & AD2-06 P1: email change revokes all sessions and HR Suspend revokes overrides & adminIds', async () => {
    const userUpdates: any[] = [];
    const mockTx: any = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      companyMember: {
        findUnique: vi.fn().mockResolvedValue({ companyId: 'comp-1', userId: 'u-1', status: 'active', user: { status: 'active', deletedAt: null } }),
        count: vi.fn().mockResolvedValue(1),
      },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-1', displayName: '员工甲', email: 'old@ex.com', primaryDeptId: 'dept-1', metadata: { credentialVersion: 2 } }),
        findFirst: vi.fn().mockResolvedValue(null),
        update: vi.fn().mockImplementation(async args => { userUpdates.push(args); return args; }),
      },
      userRole: {
        findMany: vi.fn().mockResolvedValue([{ roleId: 'r-sales', departmentId: 'dept-1', role: { id: 'r-sales', code: 'role-sales', name: '业务员' } }]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({}),
      },
      role: { findMany: vi.fn().mockResolvedValue([{ id: 'r-sales', code: 'role-sales', name: '业务员' }]) },
      department: { findFirst: vi.fn().mockResolvedValue({ id: 'dept-1', companyId: 'comp-1', status: 'active', parentId: 'root' }) },
      employeeProfile: { findFirst: vi.fn().mockResolvedValue(null) },
      userVerificationCode: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prismaMock: any = { $transaction: async (fn: any) => fn(mockTx) };
    await saveCompanyAccountAssignment(prismaMock, {
      companyId: 'comp-1', userId: 'u-1', actorId: 'u-boss', actorIsOwner: true, email: 'new@ex.com',
    });
    const emailUpdate = userUpdates.find(u => u.data?.email === 'new@ex.com');
    expect(typeof emailUpdate?.data?.metadata?.credentialVersion).toBe('string');
    expect(emailUpdate?.data?.metadata?.credentialVersion).not.toBe('2');
    expect(typeof emailUpdate?.data?.metadata?.sessionsRevokedAt).toBe('string');

    // AD2-06: HR Suspend revokes overrides and removes user from administratorIds
    const overrideUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const companyUpdate = vi.fn().mockResolvedValue({});
    const hrTx: any = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      company: {
        findUnique: vi.fn().mockResolvedValue({ id: 'comp-1', status: 'active', maxSeats: 10, settings: { administratorIds: ['u-boss', 'u-1'] } }),
        update: companyUpdate,
      },
      companyMember: {
        findUnique: vi.fn().mockResolvedValue({
          companyId: 'comp-1', userId: 'u-1', status: 'active',
          user: { id: 'u-1', status: 'active', deletedAt: null, primaryDeptId: 'dept-1', metadata: {}, roles: [{ roleId: 'r-admin', departmentId: null, role: { id: 'r-admin', code: 'role-admin' } }] },
        }),
        findMany: vi.fn().mockResolvedValue([
          { companyId: 'comp-1', userId: 'u-boss', status: 'active', user: { id: 'u-boss', status: 'active', deletedAt: null, roles: [{ roleId: 'r-owner', role: { id: 'r-owner', code: 'role-super-admin' } }] } },
          { companyId: 'comp-1', userId: 'u-1', status: 'active', user: { id: 'u-1', status: 'active', deletedAt: null, roles: [{ roleId: 'r-admin', role: { id: 'r-admin', code: 'role-admin' } }] } },
        ]),
        count: vi.fn().mockResolvedValue(2),
        update: vi.fn().mockResolvedValue({}),
      },
      employeeProfile: {
        findUnique: vi.fn().mockResolvedValue({ id: 'ep-1', companyId: 'comp-1', userId: 'u-1', employmentStatus: 'Regular', hireDate: '2026-01-01', deletedAt: null }),
        findFirst: vi.fn().mockResolvedValue({ id: 'ep-1', companyId: 'comp-1', userId: 'u-1', employmentStatus: 'Regular', hireDate: '2026-01-01', deletedAt: null }),
        update: vi.fn().mockResolvedValue({}),
      },
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      userPermissionOverrides: { updateMany: overrideUpdate },
      orderApprovalAuthority: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      department: { updateMany: vi.fn().mockResolvedValue({ count: 0 }), findFirst: vi.fn().mockResolvedValue(null) },
      team: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      teamMember: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      userAccount: { update: vi.fn().mockResolvedValue({}) },
      employmentEvent: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'ev-s1' }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    await createCompanyEmploymentService({ $transaction: async (fn: any) => fn(hrTx) } as any, 'comp-1', 'u-boss', {
      canAssignJobs: true,
    }).recordEmploymentEvent('u-boss', {
      userId: 'u-1', type: 'Suspend', effectiveDate: '2026-12-28', reason: '停职核查',
    });
    expect(overrideUpdate).toHaveBeenCalledWith({ where: { companyId: 'comp-1', userId: 'u-1', isActive: true }, data: { isActive: false } });
    expect(companyUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: { settings: expect.objectContaining({ administratorIds: ['u-boss'] }) },
    }));
  });

  it('AD2-05, AD2-09 & AD2-12: HR training capacity/reactivation locks, non-negative payroll net, and performance cycle date order', async () => {
    const course = { id: 'c-1', title: 'Safety', type: 'Internal', status: 'Planned', capacity: 1, deletedAt: null as any, startDate: '2026-12-01', endDate: '2026-12-31' };
    const enrollments = [
      { id: 'e-1', courseId: 'c-1', userId: 'u-1', status: 'Enrolled', score: null, certificate: null },
      { id: 'e-2', courseId: 'c-1', userId: 'u-2', status: 'Cancelled', score: null, certificate: null },
    ];
    const payrollItem = { id: 'pi-1', runId: 'run-1', userId: 'u-1', base: 5000, allowance: 500, overtimePay: 0, commission: 0, bonus: 0, deduction: 0, net: 5500, run: { id: 'run-1', status: 'Draft' } };
    const mockDb: any = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      $transaction: async (fn: any) => fn(mockDb),
      trainingCourse: {
        findUnique: vi.fn().mockImplementation(async ({ where }: any) => where.id === 'c-1' ? { ...course, enrollments } : null),
        update: vi.fn().mockImplementation(async ({ data }: any) => ({ ...course, ...data })),
      },
      trainingEnrollment: {
        findUnique: vi.fn().mockImplementation(async ({ where }: any) => enrollments.find(e => e.id === where.id) ?? null),
        update: vi.fn().mockImplementation(async ({ where, data }: any) => ({ ...enrollments.find(e => e.id === where.id), ...data })),
      },
      payrollItem: {
        findUnique: vi.fn().mockResolvedValue(payrollItem),
      },
      performanceCycle: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };
    const hr = createHrService(mockDb, { prisma: mockDb });
    // AD2-05: cannot reactivate cancelled enrollment when course is at capacity
    await expect(hr.updateEnrollment('e-2', { status: 'Enrolled' })).rejects.toMatchObject({ code: 'CAPACITY_FULL' });
    // AD2-05: cannot shrink capacity below active enrollments
    enrollments.push({ id: 'e-3', courseId: 'c-1', userId: 'u-3', status: 'Completed', score: 95, certificate: null });
    await expect(hr.updateTrainingCourse('c-1', { capacity: 1 })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    // AD2-09: cannot set deduction exceeding gross pay (negative net)
    await expect(hr.updatePayrollItem('pi-1', { deduction: 6000 })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    // AD2-12: cannot create performance cycle with endDate < startDate
    await expect(hr.createPerformanceCycle({ name: 'Q4', period: '2026-Q4', startDate: '2026-12-31', endDate: '2026-12-01' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('AD2-07 & AD2-10: customer statement honors CI fallback mistInvoiceDate and finance.advance.apply rejects zero left / rebate-used receipt', () => {
    const s = emptyState();
    s.customers.push({ id: 'c-1', code: 'C1', name: 'Nordic' } as any);
    s.fulfillment.documents.push({ id: 'doc-ci-1', type: 'CI', status: 'issued', issuedAt: '2026-12-20T04:00:00.000Z' } as any);
    s.invoices.push({
      id: 'inv-1', code: 'INV-1', customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 500, open: 500,
      financeStatus: 'confirmed', sourceDocumentId: 'doc-ci-1', due: '2027-01-20',
    } as any);
    // Before CI issue date (2026-12-15), invoice must NOT appear in historical SOA
    const early = customerStatementContent(s, 'c-1', '2026-12-15');
    expect(early.sections).toHaveLength(0);
    // On/after CI issue date (2026-12-20), invoice appears with fallback issuedAt populated
    const onDay = customerStatementContent(s, 'c-1', '2026-12-20');
    expect(onDay.sections[0]?.lines[0]?.issuedAt).toBe('2026-12-20');

    // AD2-10: finance.advance.apply blocks zero receipt.remaining (e.g. receipt consumed by another invoice allocation)
    s.orders.push({ id: 'o-1', code: 'SO-1', customerId: 'c-1', customer: 'Nordic', currency: 'USD', type: 'garment', governance: { status: 'approved', contract: { kind: 'external' } } } as any);
    s.invoices[0].orderId = 'o-1';
    s.invoices.push({
      id: 'inv-other', code: 'INV-2', customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 500, open: 0,
      financeStatus: 'confirmed', issuedAt: '2026-12-10', due: '2027-01-10',
    } as any);
    s.receipts.push({ id: 'rc-1', code: 'RC-1', payer: 'Nordic', currency: 'USD', amount: 500, remaining: 0, date: '2026-12-10' } as any);
    s.allocations.push({ id: 'al-other', receiptId: 'rc-1', invoiceId: 'inv-other', amount: 500, currency: 'USD', createdAt: '2026-12-10T00:00:00Z', actor: '财务' } as any);
    s.orderFunding = {
      assignments: [{ id: 'asg-1', kind: 'advance', receiptId: 'rc-1', customerId: 'c-1', orderId: 'o-1', currency: 'USD', amount: 500, state: 'active', createdAt: '2026-12-10T00:00:00Z' }],
      history: [],
    } as any;
    expect(() => applyMistCommand(s, {
      type: 'finance.advance.apply',
      payload: { assignmentId: 'asg-1' },
    }, makeCtx())).toThrow(/已无可用余额/);
  });
});
