import { describe, expect, it, vi } from 'vitest';
import { createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyPayablesCommand, payablesFxPositions, settlementAdvanceCreditsMinor } from '../shared/mistPayables';
import { paymentOutlook, supplierStatement } from '../shared/mistPayableViews';
import { rebatePlan } from '../shared/mistExportRebate';
import { applyStockOperation } from '../shared/mistStockOperations';
import { setReceiving } from './mail/receiverRegistry';
import { MailCredentialError } from './mail/credentials';
import { MistMailService } from './mail/service';
import { MistApiError } from './errors';
import { MistRepository } from './repository';
import * as mistContract from '../shared/mistWorkspace';
import type { EmailAccount } from '../shared/mistEmail';

const ctx = (overrides: Partial<MistContext> = {}): MistContext => {
  let seq = 0;
  return {
    id: () => `id-${++seq}`,
    now: '2026-12-20T08:00:00Z',
    actorName: 'Finance A',
    actorId: 'u-fin',
    ...overrides,
  };
};

const emptyState = () => createMistState(ctx(), 'empty');

describe('Wave J2 backend ledger, rebate, stock & mail regression guards', () => {
  it('[J2 P0-1] settlementAdvanceCreditsMinor & payablesFxPositions honor allocation reversal and deduction asOf dates', () => {
    const state = emptyState();
    state.payables = {
      bills: [
        {
          id: 'bill-1',
          code: 'AP-001',
          supplierId: 'sup-1',
          supplier: 'Demo Mill',
          invoiceNo: 'INV-001',
          invoiceDate: '2026-11-10',
          receivedAt: '2026-11-10T02:00:00Z',
          due: '2026-12-10',
          currency: 'USD',
          amount: 1000,
          taxAmount: 0,
          state: 'open',
          lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-001', amount: 1000, settlementId: 'st-1' }],
        } as any,
      ],
      payments: [
        // 1) Normal bill payment of 600 whose allocation to bill-1 was reversed on 2026-11-20
        { id: 'pay-normal', code: 'VP-1', supplierId: 'sup-1', supplier: 'Demo Mill', date: '2026-11-12', amount: 600, currency: 'USD', purpose: 'bill', reference: 'REF-1' } as any,
        // 2) Advance settlement payment of 800 made on 2026-11-15, NOT reversed as of 2026-11-30 (reversed later on 2026-12-05)
        { id: 'pay-adv', code: 'VP-2', supplierId: 'sup-1', supplier: 'Demo Mill', date: '2026-11-15', amount: 800, currency: 'USD', purpose: 'settlement', settlementId: 'st-1', reference: 'REF-2' } as any,
      ],
      allocations: [
        { id: 'alloc-rev', supplierPaymentId: 'pay-normal', billId: 'bill-1', amount: 600, at: '2026-11-12T04:00:00Z' } as any,
      ],
      reversals: [
        { id: 'rev-1', kind: 'allocation', targetId: 'alloc-rev', at: '2026-11-20T04:00:00Z', actor: 'Finance A', reason: 'fix' } as any,
        { id: 'rev-2', kind: 'payment', targetId: 'pay-adv', at: '2026-12-05T04:00:00Z', actor: 'Finance A', reason: 'later' } as any,
      ],
      deductions: [
        // Deduction of 100 recorded 2026-11-18 and reversed AFTER asOf (2026-12-03) -> MUST still count as of 2026-11-30!
        { id: 'ded-1', code: 'DED-1', billId: 'bill-1', supplierId: 'sup-1', amount: 100, currency: 'USD', at: '2026-11-18T02:00:00Z', reversed: { at: '2026-12-03T02:00:00Z', actor: 'Finance A', reason: 'later' } } as any,
      ],
      plans: [],
      requests: [],
      settlements: [
        { id: 'st-1', code: 'ST-1', purchaseId: 'po-1', purchaseCode: 'PO-001', supplierId: 'sup-1', currency: 'USD', amount: 1000, state: 'confirmed', final: true, confirmation: { at: '2026-11-10T02:00:00Z', prepaymentApplied: 0, deductionAmount: 0 } } as any,
      ],
      prepaymentMoves: [],
    };

    // As of 2026-11-30:
    // - alloc-rev was reversed on 11-20 -> paid = 0 (NOT 600!)
    // - ded-1 was active on 11-30 (reversed on 12-03) -> deducted = 100
    // - pay-adv (800) was active on 11-30 (reversed on 12-05) -> advance credit = min(800, 1000 - 100) = 800
    // - Remaining open payable on bill-1 as of 11-30 = 1000 - 0 - 100 - 800 = 100 USD!
    const credits = settlementAdvanceCreditsMinor(state, 'st-1', '2026-11-30');
    expect(credits.get('bill-1')).toBe(80000);
    const fx = payablesFxPositions(state, '2026-11-30');
    const payablePos = fx.find(x => x.kind === 'payable' && x.refId === 'bill-1');
    expect(payablePos?.amount).toBe(-100);
  });

  it('[J2 P0-2] rebatePlan splits multi-HS customs items for the same order line by declared amount and blocks missing rate on non-first item', () => {
    const state = emptyState();
    state.orders = [{ id: 'ord-1', code: 'SO-1', customerId: 'c1', customer: 'Demo', currency: 'USD', amount: 2000, type: 'fabric', state: '已出运', due: '2026-12-30', orderDate: '2026-10-01', ownerId: 'u1', owner: 'Sales', progress: 100, lines: 1, qty: 200, season: '26AW', tone: 'ok' } as any];
    state.orderLines = [{ id: 'line-1', orderId: 'ord-1', name: 'Fabric', style: 'FAB-1', qty: 200, unit: '米', price: 10 } as any];
    state.fulfillment.purchases = [{ id: 'po-1', code: 'PO-1', orderId: 'ord-1', lineId: 'line-1', supplierId: 'sup-1', supplier: 'Mill', kind: 'material', quantity: 200, price: 50, currency: 'CNY', state: 'approved', unit: '米', description: 'Fabric' } as any];
    state.fulfillment.shipments = [{ id: 'shp-1', code: 'SHP-1', orderIds: ['ord-1'], lines: [{ orderId: 'ord-1', lineId: 'line-1', quantity: 200 }], state: 'departed', departedAt: '2026-12-01T00:00:00Z' } as any];
    const customs = {
      id: 'cus-1',
      code: 'CUS-1',
      shipmentId: 'shp-1',
      status: 'cleared',
      hsCode: '54071000',
      items: [
        { no: 1, hsCode: '54071000', amount: 1000, currency: 'USD', lineKeys: ['line-1:prod-1:navy'] },
        { no: 2, hsCode: '55121900', amount: 1000, currency: 'USD', lineKeys: ['line-1:prod-1:olive'] },
      ],
    } as any;
    state.fulfillment.customs = [customs];
    const vatBill = {
      id: 'bill-vat',
      code: 'AP-VAT',
      supplierId: 'sup-1',
      supplier: 'Mill',
      invoiceNo: 'VAT-001',
      invoiceDate: '2026-11-20',
      invoiceType: 'vat-special',
      currency: 'CNY',
      amount: 11300,
      taxAmount: 1300,
      taxRate: '13%',
      state: 'open',
      lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', amount: 11300 }],
    } as any;
    state.payables = {
      bills: [vatBill],
      payments: [], allocations: [], plans: [], requests: [], reversals: [], settlements: [], deductions: [], prepaymentMoves: [],
    };
    state.exportRebate = {
      rates: [
        { id: 'rate-13', hsCode: '54071000', rate: '13', effectiveFrom: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', source: 'tax' },
        { id: 'rate-9', hsCode: '55121900', rate: '9', effectiveFrom: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', source: 'tax' },
      ],
      claims: [],
    } as any;

    const plan = rebatePlan(state, customs, '2026-12-01', [vatBill]);
    expect(plan.blockers).toEqual([]);
    // 10000 taxable split 50/50 -> 5000 @ 13% = 650 + 5000 @ 9% = 450 => total 1100.00 CNY (110000 cents, NOT 130000!)
    expect(plan.rebate).toBe(110000);
    expect(plan.bills[0].parts).toHaveLength(2);

    // Removing the second HS rate MUST trigger a blocker instead of silently applying 13% to the entire line
    state.exportRebate!.rates = [state.exportRebate!.rates[0]];
    const blockedPlan = rebatePlan(state, customs, '2026-12-01', [vatBill]);
    expect(blockedPlan.blockers.some(b => b.includes('55121900'))).toBe(true);
  });

  it('[J2 P0-3] authorizeCompoundCommand requires vouchers:write when payable.prepayment.reverse targets a refund move', async () => {
    const state = emptyState();
    state.payables = {
      bills: [], payments: [], allocations: [], plans: [], requests: [], reversals: [], settlements: [], deductions: [],
      prepaymentMoves: [
        { id: 'mv-refund', code: 'PR-1', kind: 'refund', purchaseId: 'po-1', supplierId: 'sup-1', supplier: 'Mill', amount: 500, currency: 'USD', date: '2026-12-10', at: '2026-12-10T00:00:00Z' } as any,
        { id: 'mv-transfer', code: 'PT-1', kind: 'transfer', purchaseId: 'po-1', targetPurchaseId: 'po-2', supplierId: 'sup-1', supplier: 'Mill', amount: 500, currency: 'USD', date: '2026-12-10', at: '2026-12-10T00:00:00Z' } as any,
      ],
    };
    const requestedScopes: string[] = [];
    const authorize = vi.fn(async (_db: any, _actor: any, scope: string) => {
      requestedScopes.push(scope);
      if (scope === 'vouchers:write') throw new MistApiError('FORBIDDEN', '需要凭证写权限', 403);
      return _actor;
    });
    const repo = new MistRepository({} as any, mistContract as any, {} as any, authorize as any);
    const row = { id: 'ws-1', state } as any;
    const actor = { userId: 'u-rec', permissions: ['invoices:reconcile'] } as any;

    await expect((repo as any).authorizeCompoundCommand({}, actor, { type: 'payable.prepayment.reverse', payload: { id: 'mv-refund', reason: 'test' } }, row))
      .rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(requestedScopes).toContain('vouchers:write');

    requestedScopes.length = 0;
    await expect((repo as any).authorizeCompoundCommand({}, actor, { type: 'payable.prepayment.reverse', payload: { id: 'mv-transfer', reason: 'test' } }, row))
      .resolves.toBeUndefined();
    expect(requestedScopes).not.toContain('vouchers:write');
  });

  it('[J2 P1-4] setReceiving blocks non-member emails:admin from enabling shared mailbox auto-receive while allowing disable', async () => {
    const sharedAccount: EmailAccount = {
      id: 'acc-shared',
      kind: 'shared',
      name: 'Sales Inbox',
      address: 'sales@demo.test',
      ownerId: 'u-owner',
      memberIds: ['u-owner', 'u-member'],
      credentialSet: true,
      sourceGeneration: 1,
      transport: { imapHost: 'imap.demo.test', imapPort: 993, imapSecure: true, smtpHost: 'smtp.demo.test', smtpPort: 465, smtpSecure: true, username: 'sales@demo.test' },
    } as any;
    const nonMemberAdmin = { userId: 'u-admin-outsider', permissions: ['emails:admin', 'emails:read'] } as any;
    const dbStub = {
      mistCommandReceipt: {
        findFirst: vi.fn(async () => null),
        findUnique: vi.fn(async () => null),
        create: vi.fn(async () => ({})),
      },
    };

    await expect(setReceiving(dbStub, nonMemberAdmin, 'ws-1', sharedAccount, { enabled: true, version: 0, sourceGeneration: 1, requestId: 'req-enable-1' }, Date.now()))
      .rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    const disabled = await setReceiving(dbStub, nonMemberAdmin, 'ws-1', sharedAccount, { enabled: false, version: 0, sourceGeneration: 1, requestId: 'req-disable-1' }, Date.now());
    expect(disabled.enabled).toBe(false);
  });

  it('[J2 P1-5] payable.settlement.reverse blocks reversing a prior non-final settlement after final settlement exists', () => {
    const state = emptyState();
    state.fulfillment.purchases = [{ id: 'po-1', code: 'PO-1', supplierId: 'sup-1', supplier: 'Mill', quantity: 100, price: 10, currency: 'USD', state: 'approved' } as any];
    state.payables = {
      bills: [], payments: [], allocations: [], plans: [], requests: [], reversals: [], deductions: [], prepaymentMoves: [],
      settlements: [
        { id: 'st-1', code: 'ST-1', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 'sup-1', currency: 'USD', amount: 400, state: 'confirmed', final: false, confirmation: { prepaymentApplied: 0, deductionAmount: 0 } } as any,
        { id: 'st-2', code: 'ST-2', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 'sup-1', currency: 'USD', amount: 600, state: 'confirmed', final: true, confirmation: { prepaymentApplied: 0, deductionAmount: 0 } } as any,
      ],
    };

    expect(() => applyPayablesCommand(state, { type: 'payable.settlement.reverse', payload: { id: 'st-1', reason: 'test' } }, ctx()))
      .toThrow(/最终结算/);
  });

  it('[J2 P1-6 & P1-7] supplierStatement includes prepayment refunds and paymentOutlook does not double-subtract prepaymentApplied', () => {
    const state = emptyState();
    state.fulfillment.purchases = [
      { id: 'po-part', code: 'PO-PART', supplierId: 'sup-1', supplier: 'Mill', quantity: 100, price: 10, currency: 'USD', state: 'approved' } as any,
      { id: 'po-zero', code: 'PO-ZERO', supplierId: 'sup-1', supplier: 'Mill', quantity: 80, price: 10, currency: 'USD', state: 'approved' } as any,
    ];
    state.payables = {
      bills: [
        // po-part: contract 1000, final settlement 800 with 300 prepay -> invoiced & paid 500, still 300 uninvoiced!
        { id: 'b-1', code: 'AP-1', supplierId: 'sup-1', supplier: 'Mill', invoiceNo: 'I-1', invoiceDate: '2026-12-01', receivedAt: '2026-12-01T00:00:00Z', due: '2026-12-25', currency: 'USD', amount: 500, taxAmount: 0, state: 'open', lines: [{ purchaseId: 'po-part', purchaseCode: 'PO-PART', amount: 500, settlementId: 'st-part' }] } as any,
        // po-zero: 800 settled, 800 prepaid, 800 invoiced -> fully paid!
        { id: 'b-2', code: 'AP-2', supplierId: 'sup-1', supplier: 'Mill', invoiceNo: 'I-2', invoiceDate: '2026-12-02', receivedAt: '2026-12-02T00:00:00Z', due: '2026-12-25', currency: 'USD', amount: 800, taxAmount: 0, state: 'open', lines: [{ purchaseId: 'po-zero', purchaseCode: 'PO-ZERO', amount: 800, settlementId: 'st-zero' }] } as any,
      ],
      payments: [
        { id: 'p-pre', code: 'VP-PRE', supplierId: 'sup-1', supplier: 'Mill', date: '2026-12-01', amount: 300, currency: 'USD', purpose: 'prepayment', purchaseId: 'po-part' } as any,
        { id: 'p-1', code: 'VP-1', supplierId: 'sup-1', supplier: 'Mill', date: '2026-12-02', amount: 200, currency: 'USD', purpose: 'bill' } as any,
        { id: 'p-zero', code: 'VP-Z', supplierId: 'sup-1', supplier: 'Mill', date: '2026-12-01', amount: 800, currency: 'USD', purpose: 'prepayment', purchaseId: 'po-zero' } as any,
      ],
      allocations: [
        { id: 'a-1', supplierPaymentId: 'p-1', billId: 'b-1', amount: 200, at: '2026-12-02T00:00:00Z' } as any,
      ],
      settlements: [
        { id: 'st-part', code: 'ST-P', purchaseId: 'po-part', purchaseCode: 'PO-PART', supplierId: 'sup-1', currency: 'USD', amount: 800, state: 'confirmed', final: true, confirmation: { prepaymentApplied: 300, deductionAmount: 0 } } as any,
        { id: 'st-zero', code: 'ST-Z', purchaseId: 'po-zero', purchaseCode: 'PO-ZERO', supplierId: 'sup-1', currency: 'USD', amount: 800, state: 'confirmed', final: true, confirmation: { prepaymentApplied: 800, deductionAmount: 0 } } as any,
      ],
      plans: [
        { id: 'pl-part', code: 'PLN-P', purchaseId: 'po-part', purchaseCode: 'PO-PART', supplierId: 'sup-1', supplier: 'Mill', currency: 'USD', amount: 300, due: '2026-12-28', state: 'active', stage: 'balance' } as any,
        { id: 'pl-zero', code: 'PLN-Z', purchaseId: 'po-zero', purchaseCode: 'PO-ZERO', supplierId: 'sup-1', supplier: 'Mill', currency: 'USD', amount: 800, due: '2026-12-28', state: 'active', stage: 'balance' } as any,
      ],
      prepaymentMoves: [
        { id: 'mv-ref', code: 'PR-9', kind: 'refund', purchaseId: 'po-part', supplierId: 'sup-1', supplier: 'Mill', amount: 100, currency: 'USD', date: '2026-12-05', reference: 'BANK-REF', at: '2026-12-05T00:00:00Z' } as any,
      ],
      requests: [], reversals: [], deductions: [],
    };

    // P1-6: supplierStatement includes refund (+100 credit) -> bills (500+800) + refund (100) - payments (300+200+800) = 100
    const [usdStmt] = supplierStatement(state, 'sup-1', '2026-12-01', '2026-12-31');
    expect(usdStmt.lines.some(l => l.kind === 'refund' && l.credit === 100)).toBe(true);
    expect(usdStmt.closing).toBe(100);

    // P1-7: paymentOutlook keeps pl-part (still 300 uninvoiced under 800 final net), hides pl-zero (800 invoiced & fully prepaid)
    const planRefs = paymentOutlook(state, '2026-12-20', 4).flatMap(w => w.items).filter(i => i.kind === 'plan').map(i => i.ref);
    expect(planRefs.some(r => r.includes('PLN-P'))).toBe(true);
    expect(planRefs.some(r => r.includes('PLN-Z'))).toBe(false);
  });

  it('[J2 P1-8] stock operations reject warehouse-prefixed bare locations and block surplus count into inactive warehouse', () => {
    const state = emptyState();
    state.orders = [{ id: 'o1', code: 'SO-1', customerId: 'c1', customer: 'Demo', currency: 'USD', amount: 1000, type: 'fabric', state: '生产中', due: '2026-12-30', orderDate: '2026-12-01', ownerId: 'u1', owner: 'Sales', progress: 20, lines: 1, qty: 100, season: '26AW', tone: 'accent' } as any];
    state.orderLines = [{ id: 'l1', orderId: 'o1', name: 'Cotton', style: 'CT-1', qty: 100, unit: '米', price: 10 } as any];
    state.fulfillment.warehouses = [
      { id: 'wh-a', code: 'WH-A', name: '一号仓', active: true } as any,
      { id: 'wh-b', code: 'WH-B', name: '二号停用仓', active: false } as any,
    ];
    state.fulfillment.stock = [{
      id: 'stk-1',
      orderId: 'o1',
      lineId: 'l1',
      name: 'Cotton',
      unit: '米',
      quantity: 10,
      available: 10,
      warehouseId: 'wh-b',
      location: 'A-01',
      positions: [{ location: 'A-01', available: 10 }],
      owner: '公司',
      createdAt: '2026-12-01T00:00:00Z',
    } as any];

    // 1) receiveOther rejects warehouse-prefixed location
    expect(() => applyStockOperation(state, {
      type: 'fulfillment.stock.receiveOther',
      payload: { orderId: 'o1', lineId: 'l1', reason: 'leftover', source: 'S1', evidence: 'E1', name: 'Cotton', quantity: 5, unit: '米', location: '一号仓 · B-02', warehouseId: 'wh-a' },
    }, ctx())).toThrow(/不能包含仓库名称或编号前缀/);

    // 2) stock.count without warehouseId blocks surplus (+5) into inactive warehouse wh-b
    expect(() => applyStockOperation(state, {
      type: 'fulfillment.stock.count',
      payload: { lines: [{ stockId: 'stk-1', location: 'A-01', counted: 15 }], note: 'surplus test' },
    }, ctx())).toThrow(/启用中的仓库/);
  });

  it('[J2 P2-9 & P2-10] MistMailService aborts hung DNS via AbortSignal and maps MailCredentialError to MistApiError 422/503', async () => {
    const hangingResolve = () => new Promise<string[]>(() => { /* hang */ });
    const fakeCreds = {
      load: vi.fn(async (_ws: string, accId: string) => {
        if (accId === 'acc-corrupt') throw new MailCredentialError('MAIL_CREDENTIAL_CORRUPT', '邮箱凭据已损坏，请重新绑定');
        throw new MailCredentialError('MAIL_CREDENTIAL_KEY_MISSING', '未配置凭据加密密钥');
      }),
    };
    const svc = new MistMailService({} as any, fakeCreds as any, {} as any, { MIST_MAIL_ALLOW_PUBLIC_HOSTS: '1' }, () => new Date(), {}, hangingResolve);
    const account = {
      id: 'acc-corrupt',
      credentialSet: true,
      removed: false,
      transport: { imapHost: 'imap.hung.example', imapPort: 993, imapSecure: true, smtpHost: 'smtp.hung.example', smtpPort: 465, smtpSecure: true, username: 'u@example.test' },
    } as any;

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 25);
    await expect((svc as any).checkHosts(account, ac.signal)).rejects.toMatchObject({ status: 409, code: 'MAIL_SYNC_STOPPED' });

    await expect((svc as any).secret('ws-1', account)).rejects.toBeInstanceOf(MistApiError);
    await expect((svc as any).secret('ws-1', account)).rejects.toMatchObject({ status: 422, code: 'MAIL_CREDENTIAL_CORRUPT' });
    await expect((svc as any).secret('ws-1', { ...account, id: 'acc-key-missing' })).rejects.toMatchObject({ status: 503, code: 'MAIL_CREDENTIAL_KEY_MISSING' });
  });
});
