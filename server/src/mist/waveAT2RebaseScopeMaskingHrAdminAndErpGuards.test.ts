import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createMistState, applyMistCommand } from '../shared/mistWorkspace';
import { agentCommandRisk } from '../shared/mistAgentProposals';
import { projectState } from './access';
import { applyDataScope, scopedTargetViolation } from '../shared/mistDataScopeCore';
import { receiptReversalBlocker } from '../shared/mistFulfillment';
import { rebateBillTaxableMinor } from '../shared/mistExportRebate';
import { setCompanyAccountAccess } from '../admin/companyAccountLifecycle';
import { createHRRouter } from '../hr/route';
import { createAuthService } from '../auth/service';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import type { TokenPayload } from '../auth/tokenHelpers';
import type { MistContext } from '../shared/mistWorkspace';

const NOW = '2026-10-08T08:18:00.000Z';

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `at2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: NOW,
    actorId: 'u-sales-a',
    actorName: 'Sales A',
    members: [
      { id: 'u-sales-a', name: 'Sales A', active: true, groups: ['fabric'] },
      { id: 'u-sales-b', name: 'Sales B', active: true, groups: ['fabric'] },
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
    permissions: ['orders:read', 'orders:write', 'customs:read', 'relations:read', 'payables:read', 'payables:write'],
    departmentIds: ['dept-a'],
    companyId: 'co-1',
    ...overrides,
  } as TokenPayload;
}

describe('Wave AT2 backend 0-DDL rebase, masking, scope, HR/Admin/Platform & ERP invariant guards', () => {
  it('AT2-03: masks company bank account and SWIFT inside fulfillment.documents[].content for agent principals', () => {
    const state = createMistState(baseCtx());
    state.settings = {
      ...state.settings,
      companyProfile: {
        ...(state.settings?.companyProfile || {}),
        bankName: 'Bank of China',
        bankAccount: '6225-8801-9988-7766',
        swift: 'BKCHCNBJ300',
      },
    } as any;
    state.fulfillment.documents.push({
      id: 'doc-ci-1',
      shipmentId: 'sh-1',
      type: 'CI',
      code: 'CI-001',
      status: 'issued',
      content: 'Beneficiary Bank: Bank of China\nAccount No.: 6225-8801-9988-7766\nSWIFT / BIC: BKCHCNBJ300\nTotal: USD 12,000',
      fileIds: [],
      generated: [],
    } as any);

    const agentActor = makeActor({
      permissions: ['customs:read', 'orders:read'],
      actorKind: 'agent',
    } as any);

    const projected = projectState(state, agentActor, () => createMistState(baseCtx()));
    const ci = projected.state.fulfillment.documents.find(d => d.id === 'doc-ci-1');
    expect(ci).toBeTruthy();
    expect(ci!.content).not.toContain('6225-8801-9988-7766');
    expect(ci!.content).not.toContain('BKCHCNBJ300');
  });

  it('AT2-04: strips screenings, fileIds, note, holdHistory and sanitizes hold on non-owned pure customer market.relations', () => {
    const state = createMistState(baseCtx());
    state.customers.push(
      { id: 'cust-a', code: 'CA', name: 'Customer A', ownerId: 'u-sales-a' } as any,
      { id: 'cust-b', code: 'CB', name: 'Customer B', ownerId: 'u-sales-b' } as any,
    );
    state.market.relations.push({
      id: 'rel-b',
      kind: 'customer',
      customerId: 'cust-b',
      name: 'Customer B',
      status: 'active',
      contacts: [{ name: 'Secret Contact', email: 'secret@example.test' }],
      fileIds: ['file-kyc-b'],
      screenings: [{ id: 'scr-1', basis: 'Private KYC check', fileIds: ['file-scr-b'] }],
      note: 'Internal sensitive note',
      hold: { active: true, reason: 'Secret credit debt detail', fileIds: ['file-hold-b'] },
      holdHistory: [{ at: NOW, action: 'hold', reason: 'Prior secret', actor: 'Boss' }],
    } as any);

    const scoped = applyDataScope(state, {
      actorId: 'u-sales-a',
      userIds: ['u-sales-a'],
      teamIds: [],
    }, () => createMistState(baseCtx()));

    const relB = scoped.market.relations.find((r: any) => r.id === 'rel-b') as any;
    expect(relB).toBeTruthy();
    expect(relB.contacts).toEqual([]);
    expect(relB.fileIds).toEqual([]);
    expect(relB.screenings).toEqual([]);
    expect(relB.note).toBe('');
    expect(relB.holdHistory).toEqual([]);
    expect(relB.hold.active).toBe(true);
    expect(relB.hold.reason).toBe('往来已冻结');
    expect(relB.hold.fileIds).toEqual([]);
  });

  it('AT2-05: scopedTargetViolation blocks payable.bill.register when settlement belongs to a cross-team merged purchase group', () => {
    const state = createMistState(baseCtx());
    state.customers.push(
      { id: 'cust-a', code: 'CA', name: 'Customer A', ownerId: 'u-sales-a' } as any,
      { id: 'cust-b', code: 'CB', name: 'Customer B', ownerId: 'u-sales-b' } as any,
    );
    state.orders.push(
      { id: 'ord-a', code: 'SO-A', customerId: 'cust-a', ownerId: 'u-sales-a', type: 'fabric', state: '生产中', governance: { status: 'approved' } } as any,
      { id: 'ord-b', code: 'SO-B', customerId: 'cust-b', ownerId: 'u-sales-b', type: 'fabric', state: '生产中', governance: { status: 'approved' } } as any,
    );
    state.fulfillment.purchases.push(
      { id: 'po-a', code: 'PO-A', groupId: 'grp-shared', orderId: 'ord-a', supplierId: 'sup-1', state: 'approved', amount: 1000, currency: 'CNY' } as any,
      { id: 'po-b', code: 'PO-B', groupId: 'grp-shared', orderId: 'ord-b', supplierId: 'sup-1', state: 'approved', amount: 1000, currency: 'CNY' } as any,
    );
    state.payables.settlements.push({
      id: 'st-a',
      code: 'ST-A',
      purchaseId: 'po-a',
      supplierId: 'sup-1',
      state: 'confirmed',
      currency: 'CNY',
      netAmount: 1000,
    } as any);

    const violation = scopedTargetViolation(
      state,
      {
        actorId: 'u-sales-a',
        userIds: ['u-sales-a'],
        teamIds: [],
      },
      {
        type: 'payable.bill.register',
        payload: {
          supplierId: 'sup-1',
          lines: [{ purchaseId: 'po-a', settlementId: 'st-a', amount: 1000 }],
        },
      } as any,
    );
    expect(violation).toBeTruthy();
    expect(violation?.path).toBe('fulfillment.purchases');
  });

  it('AT2-06: GET /hr/teams/:id/member-candidates and /overview reject cross-department unauthorized callers with 403', async () => {
    const prisma: any = {
      department: { findMany: vi.fn().mockResolvedValue([{ id: 'dept-a', parentId: null }, { id: 'dept-b', parentId: null }]) },
      team: {
        findFirst: vi.fn().mockResolvedValue({ id: 'team-b', name: 'Team B', description: '', leaderId: 'u-lead-b', departmentId: 'dept-b' }),
      },
      teamMember: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    };
    const app = express();
    app.use('/api/hr', createHRRouter({ prisma, requireAuth: true }));
    const authSvc = createAuthService();
    const token = authSvc.signToken({
      userId: 'u-dept-a',
      displayName: 'Dept A User',
      roles: ['sales'],
      roleIds: ['role-sales'],
      permissions: ['hr:read', 'orders:read'],
      departmentIds: ['dept-a'],
      companyId: 'co-1',
    });

    const candRes = await request(app)
      .get('/api/hr/teams/team-b/member-candidates')
      .set('Authorization', `Bearer ${token}`);
    expect(candRes.status).toBe(403);
    expect(candRes.body.error).toBe('FORBIDDEN');

    const ovRes = await request(app)
      .get('/api/hr/teams/team-b/overview')
      .set('Authorization', `Bearer ${token}`);
    expect(ovRes.status).toBe(403);
    expect(ovRes.body.error).toBe('FORBIDDEN');
  });

  it('AT2-07: setCompanyAccountAccess rejects missing actorMember (401 SESSION_REVOKED) and non-owner touching SUPER_ADMIN in-tx (403)', async () => {
    const makeTx = (opts: { actorPresent: boolean; targetIsOwner?: boolean }) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        companyMember: {
          findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
            if (where.companyId_userId.userId === 'u-target') {
              return {
                id: 'cm-target',
                status: 'active',
                company: { id: 'co-1', status: 'active', settings: {} },
                user: { id: 'u-target', status: 'active', deletedAt: null, metadata: {} },
              };
            }
            return opts.actorPresent
              ? { id: 'cm-actor', status: 'active', user: { id: 'u-actor', status: 'active', deletedAt: null } }
              : null;
          }),
          count: vi.fn().mockResolvedValue(2),
          update: vi.fn().mockResolvedValue({}),
        },
        userRole: {
          findMany: vi.fn().mockResolvedValue(
            opts.targetIsOwner
              ? [{ role: { id: `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@co-1`, code: SYSTEM_ROLE_IDS.SUPER_ADMIN, companyId: 'co-1' } }]
              : [],
          ),
        },
      };
      return { $transaction: async (fn: (t: any) => Promise<any>) => fn(tx) } as any;
    };

    await expect(
      setCompanyAccountAccess(makeTx({ actorPresent: false }), {
        companyId: 'co-1',
        userId: 'u-target',
        actorId: 'u-actor',
        enabled: false,
      }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'SESSION_REVOKED' });

    await expect(
      setCompanyAccountAccess(makeTx({ actorPresent: true, targetIsOwner: true }), {
        companyId: 'co-1',
        userId: 'u-target',
        actorId: 'u-actor',
        enabled: false,
        actorIsOwner: false,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  it('AT2-11: receiptReversalBlocker blocks reversing supplier direct receipt already consumed by factoryHandover or departed shipment', () => {
    const state = createMistState(baseCtx());
    state.fulfillment.purchases.push({
      id: 'po-1',
      code: 'PO-001',
      orderId: 'ord-1',
      lineId: 'line-1',
      supplierId: 'sup-1',
      state: 'approved',
      unit: '件',
      quantity: 100,
    } as any);
    state.productions.push({
      id: 'prod-1',
      orderId: 'ord-1',
      lineId: 'line-1',
      sourcePurchaseId: 'po-1',
      closed: false,
    } as any);
    const receipt = {
      id: 'rcpt-1',
      purchaseId: 'po-1',
      destination: 'supplier',
      quantity: 100,
      at: NOW,
    } as any;
    state.fulfillment.receipts.push(receipt);
    state.fulfillment.shipments.push({
      id: 'sh-1',
      code: 'SH-001',
      state: 'ready',
      handoff: true,
      accepted: { at: NOW, actor: 'Logistics' },
      factoryHandover: { at: NOW, actor: 'Logistics', evidence: 'Factory handed over' },
      lines: [{ orderId: 'ord-1', lineId: 'line-1', productionId: 'prod-1', quantity: 100, sources: [{ kind: 'factory', quantity: 100 }] }],
    } as any);

    const blocker = receiptReversalBlocker(state, receipt);
    expect(blocker).toContain('工厂直发收货');
  });

  it('AT2-12: rejects taxAmount >= amount in payable.bill.register/opening.payable.import and prevents negative rebateBillTaxableMinor', () => {
    const state = createMistState(baseCtx());
    state.market.suppliers.push({ id: 'sup-1', code: 'SUP-1', name: 'Supplier 1', status: 'active' } as any);
    state.fulfillment.purchases.push({
      id: 'po-1',
      code: 'PO-001',
      orderId: 'ord-1',
      lineId: 'line-1',
      supplierId: 'sup-1',
      supplier: 'Supplier 1',
      kind: 'finished',
      state: 'approved',
      currency: 'CNY',
      amount: 1000,
      quantity: 10,
      price: 100,
      terms: 'NET30',
    } as any);

    expect(() =>
      applyMistCommand(
        state,
        {
          type: 'payable.bill.register',
          payload: {
            supplierId: 'sup-1',
            invoiceNo: 'INV-100PCT-TAX',
            invoiceDate: '2026-10-08',
            currency: 'CNY',
            amount: 1000,
            taxAmount: 1000,
            due: '2026-11-08',
            dueBasis: 'NET30',
            lines: [{ purchaseId: 'po-1', amount: 1000, awaitingSettlement: true }],
          },
        } as any,
        { now: NOW, actorName: 'Finance', actorId: 'u-fin', id: () => 'id-1' } as any,
      ),
    ).toThrow(/税额必须小于价税合计/);

    expect(
      rebateBillTaxableMinor({
        amount: 200,
        taxAmount: 800,
        opening: { originalAmount: 1000 },
      }),
    ).toBe(20000);
    expect(
      rebateBillTaxableMinor({
        amount: 200,
        taxAmount: 800,
      }),
    ).toBe(0);
  });

  it('AT2-13: classifies fulfillment.documents.bl, archiveExternal and shipments.cancel as high risk', () => {
    expect(agentCommandRisk('fulfillment.documents.bl')).toBe('high');
    expect(agentCommandRisk('fulfillment.documents.archiveExternal')).toBe('high');
    expect(agentCommandRisk('fulfillment.shipments.cancel')).toBe('high');
  });

  it('AT2-14: blocks bankCharge.reverse on voided invoice and blocks finance.fx.allocate on closed toAccount', () => {
    const state = createMistState(baseCtx());
    state.invoices.push({
      id: 'inv-void',
      code: 'INV-V1',
      voidedAt: NOW,
      financeStatus: 'rejected',
      currency: 'USD',
      amount: 1000,
      open: 0,
      bankCharges: [{ id: 'bc-1', receiptId: 'r-1', amount: 25, currency: 'USD', reason: 'Fee', at: NOW, actor: 'Fin' }],
    } as any);

    expect(() =>
      applyMistCommand(
        state,
        { type: 'finance.receivable.bankCharge.reverse', payload: { invoiceId: 'inv-void', chargeId: 'bc-1', reason: 'Undo' } } as any,
        { now: NOW, actorName: 'Finance', actorId: 'u-fin', id: () => 'id-2' } as any,
      ),
    ).toThrow(/已作废或未确认应收的发票不能冲回银行扣费/);

    state.bankAccounts = [
      { id: 'ba-usd', code: 'USD-01', bankName: 'BOC', currency: 'USD', accountNo: '111' } as any,
      { id: 'ba-cny', code: 'CNY-01', bankName: 'BOC', currency: 'CNY', accountNo: '222', closed: { at: NOW, actor: 'Fin', reason: 'Closed' } } as any,
    ];
    state.fxRecords = [
      {
        id: 'fx-1',
        code: 'FX-01',
        kind: 'settlement',
        date: '2026-10-08',
        amount: 100,
        currency: 'USD',
        localAmount: 710,
        localCurrency: 'CNY',
        rate: 7.1,
        fromAccountId: 'ba-usd',
        toAccountId: 'ba-cny',
      } as any,
    ];

    expect(() =>
      applyMistCommand(
        state,
        { type: 'finance.fx.allocate', payload: { id: 'fx-1', receipts: [] } } as any,
        { now: NOW, actorName: 'Finance', actorId: 'u-fin', id: () => 'id-3' } as any,
      ),
    ).toThrow(/入账账户 CNY-01 已销户/);
  });
});
