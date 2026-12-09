import { describe, expect, it, vi } from 'vitest';
import { loadEffectivePermissionScopes } from '../auth/permissionService';
import { projectState } from '../mist/access';
import { monthlyVouchers } from '../shared/mistVoucherExport';
import { createMistState } from '../shared/mistWorkspace';

const ctx = { id: () => 'test-id', now: '2026-12-09T00:00:00Z', actorName: '测试' };

describe('2026-12-09 9-item business decisions', () => {
  it('#1 derives reports:admin for business dept head, omits it for logistics/QC dept head', async () => {
    const makePrisma = (attrs: string[]) => ({
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      companyMember: { findFirst: vi.fn(async () => null) },
      department: { findFirst: vi.fn(async () => ({ id: 'd1', metadata: { businessAttributes: attrs } })) },
    }) as any;

    const bizHead = await loadEffectivePermissionScopes(makePrisma(['fabric_business']), 'u-biz', ['orders:read'], 'c1');
    expect(bizHead).toContain('reports:admin');

    const logHead = await loadEffectivePermissionScopes(makePrisma(['logistics']), 'u-log', ['shipments:read'], 'c1');
    expect(logHead).not.toContain('reports:admin');
    expect(logHead).toContain('aftersales:approve');

    const qcHead = await loadEffectivePermissionScopes(makePrisma(['qc']), 'u-qc', ['qc:read'], 'c1');
    expect(qcHead).not.toContain('reports:admin');
  });

  it('#3 hides other users reportSchedule events from non-admin readers', () => {
    const state = createMistState(ctx, 'empty');
    state.reportSchedules = [
      { id: 'rs-me', name: 'Mine', kind: 'orders', every: 'week', day: 1, to: 'me@test.com', active: true, ownerId: 'u-me', ownerName: 'Me', createdAt: '2026-12-01T00:00:00Z' } as any,
      { id: 'rs-other', name: 'Other', kind: 'orders', every: 'week', day: 1, to: 'secret@test.com', active: true, ownerId: 'u-other', ownerName: 'Other', createdAt: '2026-12-01T00:00:00Z' } as any,
    ];
    state.events.push(
      { id: 'e-me', entityType: 'reportSchedule', entityId: 'rs-me', actor: 'Me', at: '2026-12-01T00:00:00Z', text: '新建报表订阅 → me@test.com', fileIds: [] },
      { id: 'e-other', entityType: 'reportSchedule', entityId: 'rs-other', actor: 'Other', at: '2026-12-01T00:00:00Z', text: '新建报表订阅 → secret@test.com', fileIds: [] },
    );
    const staff = projectState(state, { userId: 'u-me', roles: ['sales'], permissions: ['reports:read'], authorizationLoaded: true, departmentIds: ['d1'] } as any, () => createMistState(ctx, 'empty'), 'u-boss');
    expect(staff.state.events.map(e => e.id)).toContain('e-me');
    expect(staff.state.events.map(e => e.id)).not.toContain('e-other');

    const boss = projectState(state, { userId: 'u-boss', roles: ['owner'], permissions: ['reports:read'], authorizationLoaded: true, departmentIds: ['company'] } as any, () => createMistState(ctx, 'empty'), 'u-boss');
    expect(boss.state.events.map(e => e.id)).toContain('e-other');
  });

  it('#8 & #9 exports rebate shortfall to 6401 COGS and supplier bill accrual with 1405/1408 + 2221.01.01 input VAT / 2202', () => {
    const state = createMistState(ctx, 'empty');
    state.fulfillment.purchases = [
      { id: 'po-mat', code: 'CG-F-2612-001', kind: 'material', supplierId: 's1', supplier: '华盛毛纺', currency: 'CNY', quantity: 100, price: 100, unit: '米', state: 'approved' } as any,
      { id: 'po-proc', code: 'CG-F-2612-002', kind: 'processing', supplierId: 's2', supplier: '吴江染整', currency: 'CNY', quantity: 100, price: 20, unit: '米', state: 'approved' } as any,
    ];
    state.payables = {
      bills: [
        { id: 'ap-1', code: 'AP-2612-001', supplierId: 's1', supplier: '华盛毛纺', invoiceNo: 'INV-001', invoiceDate: '2026-12-05', currency: 'CNY', amount: 11300, taxAmount: 1300, taxRate: '13%', lines: [{ purchaseId: 'po-mat', amount: 11300 }], state: 'open', registeredAt: '2026-12-05T08:00:00Z', registeredBy: '财务' } as any,
        { id: 'ap-2', code: 'AP-2612-002', supplierId: 's2', supplier: '吴江染整', invoiceNo: 'INV-002', invoiceDate: '2026-12-06', currency: 'CNY', amount: 2000, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: 'po-proc', amount: 2000 }], state: 'open', registeredAt: '2026-12-06T08:00:00Z', registeredBy: '财务' } as any,
      ],
      payments: [],
      allocations: [],
    } as any;
    state.exportRebate = {
      rates: [],
      claims: [
        {
          id: 'rb-1', code: 'RB-26-001', customsId: 'c1', declarationNo: 'DEC-001', filedAt: '2026-11-10',
          expected: 13000, approved: { amount: 13000, date: '2026-11-20', ref: 'AP1' },
          receipts: [{ id: 'rr-1', receiptId: 'r1', receiptCode: 'BR-1', amount: 12500, date: '2026-12-02', at: '2026-12-02T00:00:00Z', actor: '财务' }],
          settled: { at: '2026-12-08T02:00:00Z', actor: '财务', reason: '税务少退 500 结清' },
          state: 'received',
        } as any,
      ],
    } as any;

    const lines = monthlyVouchers(state, '2026-12');
    const ap1 = lines.filter(l => l.source === 'AP-2612-001');
    expect(ap1.map(l => [l.account, l.debit, l.credit])).toEqual([
      ['1403', 10000, null],
      ['2221.01.01', 1300, null],
      ['2202', null, 11300],
    ]);
    const ap2 = lines.filter(l => l.source === 'AP-2612-002');
    expect(ap2.map(l => [l.account, l.debit, l.credit])).toEqual([
      ['1408', 2000, null],
      ['2202', null, 2000],
    ]);
    const rb1 = lines.filter(l => l.source === 'RB-26-001');
    expect(rb1.map(l => [l.account, l.debit, l.credit])).toEqual([
      ['6401', 500, null],
      ['1221.01', null, 500],
    ]);
    const debitSum = lines.reduce((s, l) => s + Math.round((l.debit || 0) * 100), 0);
    const creditSum = lines.reduce((s, l) => s + Math.round((l.credit || 0) * 100), 0);
    expect(debitSum).toBe(creditSum);
  });
});
