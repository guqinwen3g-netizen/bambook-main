import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAuthService } from '../auth/service';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyFulfillmentCommand, receiptRejectionBlocker, receiptReversalBlocker } from '../shared/mistFulfillment';
import { applyClaimCoordinationCommand } from '../shared/mistClaimCoordination';
import { applyPayablesCommand } from '../shared/mistPayables';
import { applyOpeningCommand } from '../shared/mistOpeningBalance';
import { ACCOUNTS, monthlyVouchers } from '../shared/mistVoucherExport';
import { applyOrderGovernanceCommand } from '../shared/mistOrderGovernance';
import { applyTeamCommand, MAX_TEAM_REPORTS_GLOBAL } from '../shared/mistTeam';
import { applyReportScheduleCommand, MAX_REPORT_SCHEDULES_GLOBAL, MAX_REPORT_SCHEDULES_PER_OWNER } from '../shared/mistReportSchedules';
import { CUSTOMS_MAX_QUANTITY, customsQuantityProblem } from '../shared/mistCustomsDeclaration';
import { agentGet } from './agentRead';
import { createMistRouter } from './route';
import { MistRepository } from './repository';

const authSvc = createAuthService();

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    now: '2026-12-28T04:00:00.000Z',
    actorId: 'u-fin',
    actorName: '林舒',
    id: () => `aa2-${++seq}`,
    can: () => true,
    members: [
      { id: 'u-fin', name: '林舒', active: true, owner: true, groups: ['garment', 'fabric'], roles: ['role-super-admin'] },
      { id: 'u-sales-1', name: '周宁', active: true, owner: false, groups: ['garment'], roles: ['role-sales'] },
      { id: 'u-sales-2', name: '陈明', active: true, owner: false, groups: ['garment'], roles: ['role-sales'] },
    ],
    ...overrides,
  };
}

function emptyState(): MistState {
  return createMistState(makeCtx(), 'empty');
}

function makeActorToken(permissions: string[], userId = 'u-test') {
  return {
    userId,
    username: userId,
    displayName: 'Test User',
    role: permissions.includes('*') ? 'owner' : 'member',
    roles: permissions.includes('*') ? ['owner'] : ['member'],
    permissions,
    companyId: 'cmp-aa2',
    primaryDeptId: 'dept-1',
    departmentIds: ['dept-1'],
  } as any;
}

describe('Wave AA2 Backend Finance, Tax, Stock, Governance & DoS Guards (13 fixes)', () => {
  it('AA2-01: fulfillment.documents.void blocks CI with bankCharges/writeoffs/allocation reversals and repository requires invoices:write for confirmed CI', async () => {
    const base = () => {
      const s = emptyState();
      s.orders.push({ id: 'o-1', code: 'SO-1', customerId: 'c-1', customer: 'Nordic', type: 'garment', qty: 10, amount: 1000, currency: 'USD', createdAt: '2026-12-01T00:00:00Z', due: '2026-12-30', progress: 0, state: '已批准待履约', tone: 'ok' } as any);
      s.fulfillment.shipments.push({ id: 'shp-1', code: 'SHP-1', customerId: 'c-1', customer: 'Nordic', domain: 'garment', consignee: 'Nordic', mode: 'sea', portOfLoading: 'SHA', portOfDischarge: 'HAM', incoterm: 'FOB', plannedDate: '2026-12-20', booking: '', lines: [{ orderId: 'o-1', lineId: 'ol-1', quantity: 10, factoryConfirmedAt: '2026-12-10' }], note: '', fileIds: [], state: 'preparing', requestedBy: '林舒', requesterId: 'u-fin', createdAt: '2026-12-10T00:00:00Z' } as any);
      s.invoices.push({ id: 'inv-1', code: 'CI-1', orderId: 'o-1', order: 'SO-1', customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 1000, open: 1000, due: '2026-12-30', issuedAt: '2026-12-12', financeStatus: 'confirmed' } as any);
      s.fulfillment.documents.push({ id: 'doc-1', shipmentId: 'shp-1', orderId: 'o-1', type: 'CI', no: 'CI-1', status: 'issued', issuedAt: '2026-12-12T00:00:00Z', invoiceId: 'inv-1', fileIds: [] } as any);
      return s;
    };

    const s1 = base();
    (s1.invoices[0] as any).bankCharges = [{ id: 'bc-1', amount: 25, currency: 'USD', date: '2026-12-15', reason: 'bank fee', at: '2026-12-15T00:00:00Z', actor: '林舒' }];
    expect(() => applyFulfillmentCommand(s1, { type: 'fulfillment.documents.void', payload: { id: 'doc-1', reason: '测试作废' } }, makeCtx())).toThrow(/费用与冲减/);

    const s2 = base();
    (s2.invoices[0] as any).writeoffs = [{ id: 'wo-1', kind: 'correction', amount: 10, currency: 'USD', reason: 'adj', at: '2026-12-15T00:00:00Z', actor: '林舒' }];
    expect(() => applyFulfillmentCommand(s2, { type: 'fulfillment.documents.void', payload: { id: 'doc-1', reason: '测试作废' } }, makeCtx())).toThrow(/费用与冲减/);

    const s3 = base();
    s3.financeReversals = [{ id: 'rev-1', kind: 'allocation', invoiceId: 'inv-1', receiptId: 'r-1', amount: 100, currency: 'USD', reason: 'reversed', at: '2026-12-16T00:00:00Z', actor: '林舒' } as any];
    expect(() => applyFulfillmentCommand(s3, { type: 'fulfillment.documents.void', payload: { id: 'doc-1', reason: '测试作废' } }, makeCtx())).toThrow(/费用与冲减/);

    // Server compound-command authorization check: logistics-only actor cannot void a confirmed CI without invoices:write
    const s4 = base();
    const repo = Object.create(MistRepository.prototype);
    repo.contract = { mistCommandPermission: () => 'documents:write' };
    const row: any = { id: 'ws-aa2', state: s4, revision: 1 };
    const logisticsActor = makeActorToken(['documents:write', 'shipments:read'], 'u-log');
    const authSpy = vi.fn(async (_db: any, actor: any, scope: string) => {
      if (!actor.permissions.includes(scope)) throw Object.assign(new Error(`missing ${scope}`), { status: 403 });
      return actor;
    });
    repo.authorize = authSpy;
    await expect(
      repo.authorizeCompoundCommand({}, logisticsActor, { type: 'fulfillment.documents.void', payload: { id: 'doc-1', reason: '越权作废' } }, row),
    ).rejects.toThrow(/missing invoices:write/);
    expect(authSpy).toHaveBeenCalledWith({}, logisticsActor, 'invoices:write');
  });

  it('AA2-02 & AA2-03: rebate-used receipts are blocked with neutral error without sensitive:tax_base before currency/account checks in claim recovery & account assign', () => {
    const s = emptyState();
    s.bankAccounts = [
      { id: 'ba-1', code: 'BA-CNY-1', bankName: 'ICBC', accountNo: '62220001', currency: 'CNY', openingBalance: 0, openingDate: '2026-01-01', updatedAt: '2026-01-01T00:00:00Z' } as any,
      { id: 'ba-2', code: 'BA-CNY-2', bankName: 'CMB', accountNo: '62220002', currency: 'CNY', openingBalance: 0, openingDate: '2026-01-01', updatedAt: '2026-01-01T00:00:00Z' } as any,
    ];
    s.receipts.push({ id: 'r-rebate', code: 'RC-TAX-1', payer: '国家税务总局', currency: 'CNY', amount: 10000, remaining: 0, date: '2026-12-10', ref: 'TAX-REF', accountId: 'ba-1' } as any);
    (s as any).exportRebate = {
      rates: [],
      claims: [{
        id: 'reb-1', code: 'ER-1', state: 'received', lines: [],
        receipts: [{ id: 'rr-1', receiptId: 'r-rebate', amount: 10000, date: '2026-12-10', at: '2026-12-10T00:00:00Z', actor: '林舒' }],
      }],
    };
    s.platform.claims.push({
      id: 'clm-1', code: 'CLM-1', orderId: 'o-1', invoiceId: 'inv-1', state: 'Open', dispositions: [],
      coordination: {
        notices: [],
        verifications: [],
        recoveries: [{
          id: 'rec-1', supplierId: 'sup-1', supplierName: '华盛工厂', currency: 'USD', requested: 500, agreed: 500,
          method: 'payment', state: 'Agreed', basis: '质量问题', createdAt: '2026-12-01T00:00:00Z', createdBy: '林舒', createdById: 'u-fin', events: [],
        }],
      },
    } as any);

    // Note receipt currency is CNY while recovery currency is USD — rebate check MUST run BEFORE currency check!
    const noTaxCtx = makeCtx({ can: (scope) => scope !== 'sensitive:tax_base' });
    const withTaxCtx = makeCtx({ can: () => true });

    let errNoTax = '';
    try {
      applyClaimCoordinationCommand(s, s.platform.claims as any, { type: 'platform.claim.recovery.receipt.allocate', payload: { id: 'rec-1', amount: 100, receiptId: 'r-rebate' } }, noTaxCtx);
    } catch (e: any) { errNoTax = e.message; }
    expect(errNoTax).toBe('该到账不能用于工厂补偿');
    expect(errNoTax).not.toMatch(/退税|币种/);

    let errWithTax = '';
    try {
      applyClaimCoordinationCommand(s, s.platform.claims as any, { type: 'platform.claim.recovery.receipt.allocate', payload: { id: 'rec-1', amount: 100, receiptId: 'r-rebate' } }, withTaxCtx);
    } catch (e: any) { errWithTax = e.message; }
    expect(errWithTax).toContain('出口退税勾稽');

    // AA2-03: finance.account.assign blocks BEFORE same-account/reason/closed checks
    let assignNoTax = '';
    try {
      applyMistCommand(s, { type: 'finance.account.assign', payload: { kind: 'receipt', id: 'r-rebate', accountId: 'ba-1' } } as MistCommand, noTaxCtx);
    } catch (e: any) { assignNoTax = e.message; }
    expect(assignNoTax).toBe('该到账不能调整归属账户');
    expect(assignNoTax).not.toMatch(/退税|已归属/);

    let assignWithTax = '';
    try {
      applyMistCommand(s, { type: 'finance.account.assign', payload: { kind: 'receipt', id: 'r-rebate', accountId: 'ba-2', reason: '改账户' } } as MistCommand, withTaxCtx);
    } catch (e: any) { assignWithTax = e.message; }
    expect(assignWithTax).toContain('出口退税勾稽');
  });

  it('AA2-04 & AA2-05: foreign currency bills/opening payables reject taxAmount > 0, zero-original untyped bills get no 2221.01.01 split, and classify checks opening.originalAmount', () => {
    const s = emptyState();
    s.market.suppliers.push({ id: 'sup-1', code: 'SUP-1', name: '华盛工厂' } as any);
    s.fulfillment.purchases.push({
      id: 'po-usd', code: 'PO-USD-1', kind: 'finished', supplierId: 'sup-1', supplier: '华盛工厂',
      currency: 'USD', quantity: 100, price: 10, state: 'approved', unit: '件', terms: '30天',
    } as any);
    s.files.push({ id: 'f-vat', name: 'vat.pdf', type: 'application/pdf', size: 100 } as any);

    // AA2-04a: payable.bill.register rejects foreign-currency taxAmount > 0
    expect(() => applyPayablesCommand(s, {
      type: 'payable.bill.register',
      payload: { supplierId: 'sup-1', invoiceNo: 'USD-TAX-1', invoiceDate: '2026-12-10', currency: 'USD', amount: 1000, taxAmount: 100, lines: [{ purchaseId: 'po-usd', amount: 1000 }], due: '2026-12-30', dueBasis: '月结' },
    }, makeCtx())).toThrow(/仅人民币票据可登记中国增值税进项税额/);

    // AA2-04b: monthlyVouchers does NOT split 2221.01.01 on untyped CNY purchase bill without fileIds,
    // while untyped CNY purchase bill WITH fileIds and vat-special bill DO split 2221.01.01
    s.payables!.bills.push(
      { id: 'b-nofile', code: 'AP-NOFILE', supplierId: 'sup-1', supplier: '华盛工厂', invoiceNo: 'NF-1', invoiceDate: '2026-12-10', currency: 'CNY', amount: 1130, taxAmount: 130, taxRate: '13%', lines: [{ purchaseId: 'po-usd', purchaseCode: 'PO-USD-1', kind: 'finished', amount: 1130 }], terms: [], due: '2026-12-30', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: '2026-12-10T00:00:00Z', registeredBy: '林舒' },
      { id: 'b-legacy', code: 'AP-LEGACY', supplierId: 'sup-1', supplier: '华盛工厂', invoiceNo: 'LG-1', invoiceDate: '2026-12-11', currency: 'CNY', amount: 1130, taxAmount: 130, taxRate: '13%', lines: [{ purchaseId: 'po-usd', purchaseCode: 'PO-USD-1', kind: 'finished', amount: 1130 }], terms: [], due: '2026-12-30', dueBasis: '月结', fileIds: ['f-vat'], note: '', state: 'open', registeredAt: '2026-12-11T00:00:00Z', registeredBy: '林舒' },
    );
    const vouchers = monthlyVouchers(s, '2026-12');
    expect(vouchers.filter(v => v.source === 'AP-NOFILE' && v.account === ACCOUNTS.inputVat[0])).toHaveLength(0);
    expect(vouchers.filter(v => v.source === 'AP-NOFILE' && v.account === ACCOUNTS.inventoryGoods[0])[0]?.debit).toBe(1130);
    expect(vouchers.filter(v => v.source === 'AP-LEGACY' && v.account === ACCOUNTS.inputVat[0])[0]?.debit).toBe(130);

    // AA2-05a: opening.payable.import rejects foreign currency with taxAmount > 0
    expect(() => applyOpeningCommand(s, {
      type: 'opening.payable.import',
      payload: { rows: [{ supplier: 'SUP-1', invoiceNo: 'OP-USD-1', invoiceDate: '2026-12-01', due: '2026-12-30', currency: 'USD', amount: '500', originalAmount: '1000', taxAmount: '50' }] },
    }, makeCtx())).toThrow(/仅人民币期初应付可登记中国增值税税额/);

    // AA2-05b: payable.bill.classify allows vat-special when taxAmount <= opening.originalAmount even if > remaining amount
    const opImport = applyOpeningCommand(s, {
      type: 'opening.payable.import',
      payload: { rows: [{ supplier: 'SUP-1', invoiceNo: 'OP-CNY-1', invoiceDate: '2026-12-01', due: '2026-12-30', currency: 'CNY', amount: '1000', originalAmount: '11300', taxAmount: '1300' }] },
    }, makeCtx());
    const opBillId = (opImport as any).ids[0] as string;
    const classified = applyPayablesCommand(s, {
      type: 'payable.bill.classify',
      payload: { id: opBillId, invoiceType: 'vat-special', fileIds: ['f-vat'], reason: '补传期初专票原件' },
    }, makeCtx());
    expect(classified.id).toBe(opBillId);
  });

  it('AA2-06: order.governance.saveDraft rejects ownerId change on approved order while allowing draft ownerId change', () => {
    const s = emptyState();
    s.customers.push({ id: 'c-1', code: 'C-1', name: 'Nordic' } as any);
    s.market.products.push({ id: 'p-1', code: 'P-1', name: 'Coat', style: 'ST-1', category: 'garment', unit: '件', status: 'active' } as any);
    s.orders.push({
      id: 'o-1', code: 'SO-1', customerId: 'c-1', customer: 'Nordic', type: 'garment', qty: 10, amount: 1000,
      currency: 'USD', season: '2026AW', due: '2026-12-31', owner: '周宁', ownerId: 'u-sales-1',
      createdAt: '2026-12-01T00:00:00Z', progress: 0, state: '已批准待履约', tone: 'ok',
      governance: {
        status: 'approved', effectiveVersion: 1, rounds: [],
        contract: { kind: 'standard', paymentMethod: 'tt', terms: 'T/T 30 days', incoterm: 'FOB', confirmationFileIds: [], confirmationEmailIds: [] },
      },
    } as any);
    s.orderLines.push({ id: 'ol-1', orderId: 'o-1', productId: 'p-1', name: 'Coat', style: 'ST-1', qty: 10, unit: '件', price: 100, amount: 1000 } as any);

    expect(() => applyOrderGovernanceCommand(s, {
      type: 'order.governance.saveDraft',
      payload: {
        orderId: 'o-1',
        reason: '测试变更',
        input: { kind: 'standard', paymentMethod: 'tt', terms: 'T/T 30 days', incoterm: 'FOB', confirmationFileIds: [], confirmationEmailIds: [] },
        orderPatch: { ownerId: 'u-sales-2' },
      },
    } as any, makeCtx())).toThrow(/已批准订单不能在变更草稿中直接修改负责人/);
    expect(s.orders[0].ownerId).toBe('u-sales-1');
  });

  it('AA2-07: receiptRejectionBlocker checks pending stockCounts and direct-fabric receipt reversal/rejection protects unshipped direct shipments', () => {
    const s = emptyState();
    s.orders.push({ id: 'o-f', code: 'SO-F-1', customerId: 'c-1', customer: 'Nordic', type: 'fabric', qty: 100, amount: 1000, currency: 'CNY', createdAt: '2026-12-01T00:00:00Z', due: '2026-12-31', progress: 0, state: '已批准待履约', tone: 'ok' } as any);
    s.orderLines.push({ id: 'ol-f', orderId: 'o-f', name: 'Cotton', style: 'FAB-1', qty: 100, unit: '米', price: 10, amount: 1000 } as any);
    s.fulfillment.purchases.push({ id: 'po-f', code: 'PO-F-1', orderId: 'o-f', lineId: 'ol-f', kind: 'material', materialKind: 'fabric', supplierId: 'sup-1', supplier: '华盛', currency: 'CNY', quantity: 100, received: 100, unit: '米', price: 8, state: 'approved', terms: '30天' } as any);
    const receipt = { id: 'rc-f', purchaseId: 'po-f', date: '2026-12-10', quantity: 100, rejected: 0, destination: 'warehouse', location: 'A1', note: '', actor: '林舒', at: '2026-12-10T00:00:00Z' } as any;
    s.fulfillment.receipts.push(receipt);
    s.fulfillment.stock.push({ id: 'stk-f', orderId: 'o-f', lineId: 'ol-f', purchaseId: 'po-f', receiptId: 'rc-f', name: 'Cotton', unit: '米', quantity: 100, available: 100, location: 'A1' } as any);

    // 1) Pending stockCount blocks receiptRejectionBlocker
    s.fulfillment.stockCounts = [{ id: 'sc-1', code: 'SC-1', state: 'pending', lines: [{ stockId: 'stk-f', counted: 95 }] } as any];
    expect(receiptRejectionBlocker(s, receipt)).toContain('待审批的盘点调整');
    s.fulfillment.stockCounts = [];

    // 2) Direct-fabric shipment (80 米, no productionId, no handoff reservation):
    //    - Full reversal (100 -> 0 < 80) is blocked!
    //    - Rejecting 30 米 (100 -> 70 < 80) is blocked!
    //    - Rejecting 100% shipment (100 米) blocks receiptRejectionBlocker immediately!
    s.fulfillment.shipments.push({
      id: 'shp-f', code: 'SHP-F-1', customerId: 'c-1', customer: 'Nordic', domain: 'fabric',
      state: 'preparing', lines: [{ orderId: 'o-f', lineId: 'ol-f', quantity: 80, factoryConfirmedAt: '2026-12-12' }],
    } as any);
    expect(receiptReversalBlocker(s, receipt)).toContain('有效出运单占用');
    expect(() => applyFulfillmentCommand(s, {
      type: 'fulfillment.procurement.rejectReceived',
      payload: { receiptId: 'rc-f', quantity: 30, location: 'Q1', evidence: '色差' },
    }, makeCtx())).toThrow(/有效出运单占用/);

    // Rejecting 15 米 leaves 85 >= 80, allowed!
    const okRes = applyFulfillmentCommand(s, {
      type: 'fulfillment.procurement.rejectReceived',
      payload: { receiptId: 'rc-f', quantity: 15, location: 'Q1', evidence: '轻微瑕疵' },
    }, makeCtx());
    expect(okRes.purchaseId).toBe('po-f');

    // Now remaining capacity = 85; increasing shipment to 85 blocks receiptRejectionBlocker directly
    s.fulfillment.shipments[0].lines[0].quantity = 85;
    expect(receiptRejectionBlocker(s, receipt)).toContain('有效出运单占用');
  });

  it('AA2-08 & AA2-09: team.report.archive & report.schedule.save enforce bounds without evicting other users records', () => {
    const s = emptyState();
    // AA2-08a: weekStart < 2000-01-03 rejected
    expect(() => applyTeamCommand(s, { type: 'team.weekly.archive', payload: { weekStart: '1999-12-27' } }, makeCtx())).toThrow(/2000-01-03/);

    // AA2-08b: global cap reached by OTHER users -> throws LIMIT_EXCEEDED without deleting other users' reports
    (s as any).teamReports = Array.from({ length: MAX_TEAM_REPORTS_GLOBAL }, (_, idx) => ({
      id: `tr-${idx}`, weekStart: '2026-01-05', weekEnd: '2026-01-11', generatedAt: '2026-01-12T00:00:00Z',
      generatedById: 'u-sales-1', generatedBy: '周宁', scope: '全部成员', report: {}, text: 'ok',
    }));
    expect(() => applyTeamCommand(s, { type: 'team.weekly.archive', payload: { weekStart: '2026-12-14' } }, makeCtx({ actorId: 'u-fin' }))).toThrow(/全公司上限/);
    expect((s as any).teamReports).toHaveLength(MAX_TEAM_REPORTS_GLOBAL);
    expect((s as any).teamReports.every((r: any) => r.generatedById === 'u-sales-1')).toBe(true);

    // AA2-09a: per-owner cap auto-prunes own inactive entries and succeeds
    const s2 = emptyState();
    (s2 as any).reportSchedules = Array.from({ length: MAX_REPORT_SCHEDULES_PER_OWNER }, (_, idx) => ({
      id: `rs-${idx}`, ownerId: 'u-fin', owner: '林舒', kind: 'sales', every: 'week', day: 1,
      to: 'a@example.com', note: '', active: false, createdAt: `2026-01-01T00:00:${String(idx % 60).padStart(2, '0')}Z`,
    }));
    const saved = applyReportScheduleCommand(s2, { type: 'report.schedule.save', payload: { kind: 'sales', every: 'week', day: 2, to: 'b@example.com' } }, makeCtx({ actorId: 'u-fin' }));
    expect(saved.id).toBeTruthy();
    expect((s2 as any).reportSchedules).toHaveLength(MAX_REPORT_SCHEDULES_PER_OWNER);

    // AA2-09b: global cap filled by OTHER users -> throws LIMIT_EXCEEDED without deleting others' schedules
    const s3 = emptyState();
    (s3 as any).reportSchedules = Array.from({ length: MAX_REPORT_SCHEDULES_GLOBAL }, (_, idx) => ({
      id: `grs-${idx}`, ownerId: 'u-sales-1', owner: '周宁', kind: 'sales', every: 'week', day: 1,
      to: 'a@example.com', note: '', active: false, createdAt: '2026-01-01T00:00:00Z',
    }));
    expect(() => applyReportScheduleCommand(s3, { type: 'report.schedule.save', payload: { kind: 'sales', every: 'week', day: 2, to: 'b@example.com' } }, makeCtx({ actorId: 'u-fin' }))).toThrow(/全公司报表订阅记录已达上限/);
    expect((s3 as any).reportSchedules).toHaveLength(MAX_REPORT_SCHEDULES_GLOBAL);
  });

  it('AA2-11: route.ts rate-limits reviewFile, fabricCostCalc, and downloadCreditDocument via checkFileDownloadRateLimit', async () => {
    const fakeRepo: any = {
      reviewFile: vi.fn(async () => ({ file: { name: 'a.pdf' }, bytes: Buffer.from('%PDF') })),
      fabricCostCalc: vi.fn(async () => ({ ok: true })),
      downloadCreditDocument: vi.fn(async () => ({ name: 'cn.pdf', sha256: 'abc', bytes: Buffer.from('%PDF') })),
    };
    const app = express();
    app.use(express.json());
    const token = authSvc.signToken(makeActorToken(['*'], 'u-rl'));
    app.use('/api/mist', createMistRouter({
      repository: fakeRepo,
      authenticate: (req, _res, next) => { (req as any).actor = authSvc.verifyToken(token); next(); },
      rateLimits: { fileDownloadMaxPerMin: 2 },
    }));

    expect((await request(app).post('/api/mist/workspaces/ws-1/fabric-cost/calc').send({ input: {} })).status).toBe(200);
    expect((await request(app).get('/api/mist/reviews/ws-1/rev-1/files/f-1')).status).toBe(200);
    // 3rd call hits the shared checkFileDownloadRateLimit (429) on downloadCreditDocument
    const third = await request(app).get('/api/mist/workspaces/ws-1/credits/cr-1/versions/v-1/document.pdf');
    expect(third.status).toBe(429);
    expect(fakeRepo.downloadCreditDocument).not.toHaveBeenCalled();
  });

  it('AA2-12 & AA2-13: agentRead honors pricing:admin via canReadFabricCost and customsQuantityProblem caps 1e9 & 4 decimals', () => {
    const s = emptyState();
    (s.platform as any).fabricCostStandards = [{ id: 'fcs-1', version: 1, active: true, effectiveFrom: '2026-01-01', baseRateCny: 99.5, seriesAddons: [{ id: 's1', name: 'S1', price: 12 }], finishAddons: [] }];
    (s.platform as any).fabricCostMaterials = [{ id: 'fcm-1', name: 'Cotton', fiberKey: 'cotton', spec: '40S', pricePerKgCny: 32.5 }];

    const pricingAdmin = makeActorToken(['pricing:read', 'pricing:admin'], 'u-pa');
    const pricingReader = makeActorToken(['pricing:read'], 'u-pr');

    const adminStd = agentGet(s, pricingAdmin, 'fabric_cost_standard', 'fcs-1');
    const readerStd = agentGet(s, pricingReader, 'fabric_cost_standard', 'fcs-1');
    expect((adminStd.data as any).baseRateCny).toBe(99.5);
    expect((adminStd.data as any).costCatalogRedacted).toBeUndefined();
    expect((readerStd.data as any).baseRateCny).toBeUndefined();
    expect((readerStd.data as any).costCatalogRedacted).toBe(true);

    const adminMat = agentGet(s, pricingAdmin, 'fabric_cost_material', 'fcm-1');
    const readerMat = agentGet(s, pricingReader, 'fabric_cost_material', 'fcm-1');
    expect((adminMat.data as any).pricePerKgCny).toBe(32.5);
    expect((readerMat.data as any).pricePerKgCny).toBeUndefined();
    expect((readerMat.data as any).costCatalogRedacted).toBe(true);

    // AA2-13: customsQuantityProblem caps 1e9 and enforces max 4 decimals
    expect(customsQuantityProblem(CUSTOMS_MAX_QUANTITY, '千克')).toBe('');
    expect(customsQuantityProblem(CUSTOMS_MAX_QUANTITY + 1, '千克')).toContain('不能超过');
    expect(customsQuantityProblem(CUSTOMS_MAX_QUANTITY + 1, '件')).toContain('不能超过');
    expect(customsQuantityProblem(12.3456, '千克')).toBe('');
    expect(customsQuantityProblem(12.34567, '千克')).toContain('最多四位小数');
    expect(customsQuantityProblem(10, '件')).toBe('');
    expect(customsQuantityProblem(10.5, '件')).toContain('须为整数');
  });
});
