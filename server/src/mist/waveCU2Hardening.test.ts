import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { createMistState, type MistState } from '../shared/mistWorkspace';
import { projectState, maskExplicitSwiftLabels, maskKnownBankHintsOnly, maskLabeledBankAccounts, maskSharedMailProseForActor } from './access';
import { restrictedSensitiveFiles } from './filePrivacy';
import { mistChangeKeys } from './changeKeys';
import { buildDailyBriefFacts } from './dailyBrief';
import { sumAppliedAmountByInvoice, sumCreditNoteAppliedByInvoice } from '../shared/invoiceAppliedSum';
import { deactivateEntityLinks } from '../entities/sync';
import { createSystemConfigService } from '../config/systemConfigService';
import { createHrService, hrStatusForBareCode } from '../hr/hrService';

const readServerFile = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

function makeActor(permissions: string[], extra: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'usr-cu2',
    username: 'cu2',
    displayName: 'CU2 Tester',
    roles: ['staff'],
    roleIds: ['staff'],
    permissions,
    departmentIds: [],
    companyId: '00000000-0000-4000-8000-000000000001',
    ...extra,
  } as TokenPayload;
}

function makeEmptyState(): MistState {
  let seq = 0;
  return createMistState(
    { actorId: 'usr-cu2', actorName: 'CU2 Tester', now: '2027-01-02T00:00:00Z', id: () => `id-${++seq}` },
    'empty',
  );
}

describe('Wave CU2 Backend 0-DDL Hardening (CU2-01..CU2-10)', () => {
  it('CU2-01: customer statements, customer credit notes, and L/C PDFs require relations:read in filePrivacy & access projection', () => {
    const state = makeEmptyState();
    state.files = [
      { id: 'f-stmt', name: 'STMT-001.pdf', mimeType: 'application/pdf', size: 1200, storageKey: 's1', createdAt: '2027-01-01T00:00:00Z' },
      { id: 'f-cn', name: 'CN-001.pdf', mimeType: 'application/pdf', size: 1300, storageKey: 's2', createdAt: '2027-01-01T00:00:00Z' },
      { id: 'f-lc', name: 'LC-001.pdf', mimeType: 'application/pdf', size: 1400, storageKey: 's3', createdAt: '2027-01-01T00:00:00Z' },
    ];
    state.customerStatements = [
      { id: 'st-1', statementNo: 'ST-1', customerId: 'c1', customer: 'Secret Buyer', fileId: 'f-stmt', fileName: 'STMT-001.pdf' } as any,
    ];
    state.letterOfCredits = [
      { id: 'lc-1', code: 'LC-1', lcNo: 'LC999', customerId: 'c1', customer: 'Secret Buyer', orderIds: [], fileIds: ['f-lc'], presentations: [], amendments: [] } as any,
    ];
    state.platform.credits = [
      { id: 'cr-1', code: 'CN-1', customerId: 'c1', customer: 'Secret Buyer', printVersions: [{ id: 'v1', version: 1, fileId: 'f-cn', fileName: 'CN-001.pdf' }] } as any,
    ];

    const noRelations = makeActor(['invoices:read', 'aftersales:read', 'customs:read']);
    const deniedNoRel = restrictedSensitiveFiles(state, noRelations);
    expect(deniedNoRel.has('f-stmt')).toBe(true);
    expect(deniedNoRel.has('f-cn')).toBe(true);
    expect(deniedNoRel.has('f-lc')).toBe(true);

    const projectedNoRel = projectState(state, noRelations, makeEmptyState).state;
    expect(projectedNoRel.customerStatements?.[0].fileId).toBe('');
    expect(projectedNoRel.letterOfCredits?.[0].fileIds).toEqual([]);
    expect(projectedNoRel.platform.credits?.[0].printVersions?.[0].fileId).toBe('');

    const withRelations = makeActor(['invoices:read', 'aftersales:read', 'customs:read', 'relations:read']);
    const deniedWithRel = restrictedSensitiveFiles(state, withRelations);
    expect(deniedWithRel.has('f-stmt')).toBe(false);
    expect(deniedWithRel.has('f-cn')).toBe(false);
    expect(deniedWithRel.has('f-lc')).toBe(false);
  });

  it('CU2-02: access.ts projects crm.followUps, crm.opportunities, market.leads & bound lead files under missing relations:read/suppliers:read', () => {
    const state = makeEmptyState();
    state.customers = [{ id: 'c1', code: 'C001', name: 'Nordic Buyer Corp' } as any];
    state.market.suppliers = [{ id: 's1', code: 'S001', name: 'Secret Dyeing Mill', type: '面料厂', status: 'active' } as any];
    state.files = [
      { id: 'f-lead-bound', name: 'bound.pdf', mimeType: 'application/pdf', size: 1100, storageKey: 'lb', createdAt: '2027-01-01T00:00:00Z' },
      { id: 'f-lead-free', name: 'free.pdf', mimeType: 'application/pdf', size: 1150, storageKey: 'lf', createdAt: '2027-01-01T00:00:00Z' },
    ];
    state.crm = {
      followUps: [{ id: 'fu-1', customerId: 'c1', contact: 'Alice', content: 'Follow up with Nordic Buyer Corp via Secret Dyeing Mill SWIFT: ICBCUS33XXX', voided: { at: '2027-01-02', actor: 'u', reason: 'Nordic Buyer Corp cancelled' }, summary: 'Follow up with Nordic Buyer Corp via Secret Dyeing Mill', nextAction: 'Call Nordic Buyer Corp', note: 'Secret Dyeing Mill quote' } as any],
      opportunities: [{ id: 'op-1', customerId: 'c1', customer: 'Nordic Buyer Corp', title: 'AW27 Nordic Buyer Corp Coat', note: 'Mill: Secret Dyeing Mill', lossReason: 'Lost to Secret Dyeing Mill', history: [{ at: '2027-01-02', actor: 'u', from: 'new', to: 'lost', note: 'Nordic Buyer Corp picked Secret Dyeing Mill' }] } as any],
    } as any;
    state.market.leads = [
      { id: 'l-1', customerId: 'c1', name: 'Bob', company: 'Nordic Buyer Corp', email: 'bob@nordic.example', phone: '123456', demand: 'Fabric from Secret Dyeing Mill', note: 'For Nordic Buyer Corp', fileIds: ['f-lead-bound'], followUps: [{ at: '2027-01-01', actor: 'u', status: 'New', note: 'Talked to Nordic Buyer Corp & Secret Dyeing Mill' }] } as any,
      { id: 'l-2', customerId: '', name: 'Carol', company: 'Prospect Co', email: 'carol@p.example', phone: '654321', demand: 'Wool coat', note: '', fileIds: ['f-lead-free'] } as any,
    ];

    const noBoth = makeActor(['crm:read', 'marketing:read']);
    const projected = projectState(state, noBoth, makeEmptyState).state;
    expect(projected.crm?.followUps?.[0].customerId).toBe('');
    expect((projected.crm?.followUps?.[0] as any).contact).toBe('已隐藏');
    expect((projected.crm?.followUps?.[0] as any).content).not.toContain('Nordic Buyer Corp');
    expect((projected.crm?.followUps?.[0] as any).content).not.toContain('Secret Dyeing Mill');
    expect((projected.crm?.followUps?.[0] as any).content).not.toContain('ICBCUS33XXX');
    expect((projected.crm?.followUps?.[0] as any).voided?.reason).not.toContain('Nordic Buyer Corp');
    expect((projected.crm?.followUps?.[0] as any).summary).not.toContain('Nordic Buyer Corp');
    expect((projected.crm?.followUps?.[0] as any).summary).not.toContain('Secret Dyeing Mill');
    expect(projected.crm?.opportunities?.[0].customerId).toBe('');
    expect((projected.crm?.opportunities?.[0] as any).title).not.toContain('Nordic Buyer Corp');
    expect((projected.crm?.opportunities?.[0] as any).note).not.toContain('Secret Dyeing Mill');
    expect((projected.crm?.opportunities?.[0] as any).lossReason).not.toContain('Secret Dyeing Mill');
    expect((projected.crm?.opportunities?.[0] as any).history?.[0]?.note).not.toContain('Nordic Buyer Corp');
    expect((projected.crm?.opportunities?.[0] as any).history?.[0]?.note).not.toContain('Secret Dyeing Mill');

    const lead1 = projected.market.leads.find(l => l.id === 'l-1')!;
    expect(lead1.customerId).toBe('');
    expect(lead1.name).toBe('已隐藏');
    expect(lead1.company).toBe('已隐藏');
    expect(lead1.email).toBe('已隐藏');
    expect(lead1.phone).toBe('已隐藏');
    expect(lead1.fileIds).toEqual([]);
    expect(lead1.demand).not.toContain('Secret Dyeing Mill');
    expect(lead1.followUps?.[0].note).not.toContain('Nordic Buyer Corp');

    const denied = restrictedSensitiveFiles(state, noBoth);
    expect(denied.has('f-lead-bound')).toBe(true);
    expect(denied.has('f-lead-free')).toBe(false);

    const agentReadSrc = readServerFile('mist/agentRead.ts');
    expect(agentReadSrc).toContain("type==='crm_followup'||type==='opportunity'");
    expect(agentReadSrc).toContain("hideFiles=!actor||isAgent||!hasScope(actor,'customs:read')||!hasScope(actor,'relations:read')");
  });

  it('CU2-03: mistChangeKeys emits parent ledger keys for reversals, allocations, creditApplications, reversalOf, and same-account receipt/payment edits', () => {
    const before = {
      receipts: [{ id: 'r1', accountId: 'acc1', amount: 100 }],
      payments: [{ id: 'p1', accountId: 'acc1', amount: 50, reversalOf: 'p0' }],
      allocations: [],
      financeReversals: [],
      payables: {
        payments: [],
        reversals: [],
      },
      platform: {
        creditApplications: [],
      },
    };
    const after = {
      receipts: [{ id: 'r1', accountId: 'acc1', amount: 80 }],
      payments: [{ id: 'p1', accountId: 'acc1', amount: 50, reversalOf: 'p0' }, { id: 'p2', accountId: 'acc2', amount: 25, reversalOf: 'p1' }],
      allocations: [{ id: 'a1', receiptId: 'r1', invoiceId: 'inv1', orderId: 'ord1' }],
      financeReversals: [
        { id: 'fr1', kind: 'payment', targetId: 'p-rev-target', voucherId: 'p-rev-voucher', receiptId: 'r1', invoiceId: 'inv1', creditId: 'cr1', applicationId: 'ca1' },
        { id: 'fr2', kind: 'allocation', targetId: 'a-rev-target' },
      ],
      payables: {
        payments: [{ id: 'pp1', requestId: 'req1', accountId: 'acc3' }],
        reversals: [
          { id: 'prv1', kind: 'payment', targetId: 'pp-rev-target', paymentId: 'pp1', accountId: 'acc3' },
          { id: 'prv2', kind: 'allocation', targetId: 'pa-rev-target' },
        ],
      },
      platform: {
        creditApplications: [{ id: 'ca1', creditId: 'cr1', invoiceId: 'inv1', paymentId: 'p1' }],
      },
    };
    const keys = mistChangeKeys(before, after)!.map(k => k.join('/'));
    expect(keys).toContain('k:bankAccounts/i:acc1');
    expect(keys).toContain('k:bankAccounts/i:acc2');
    expect(keys).toContain('k:bankAccounts/i:acc3');
    expect(keys).toContain('k:payments/i:p1');
    expect(keys).toContain('k:payments/i:p-rev-target');
    expect(keys).toContain('k:payments/i:p-rev-voucher');
    expect(keys).toContain('k:allocations/i:a-rev-target');
    expect(keys).toContain('k:receipts/i:r1');
    expect(keys).toContain('k:invoices/i:inv1');
    expect(keys).toContain('k:orders/i:ord1');
    expect(keys).toContain('k:platform/k:credits/i:cr1');
    expect(keys).toContain('k:platform/k:creditApplications/i:ca1');
    expect(keys).toContain('k:payables/k:requests/i:req1');
    expect(keys).toContain('k:payables/k:payments/i:pp1');
    expect(keys).toContain('k:payables/k:payments/i:pp-rev-target');
    expect(keys).toContain('k:payables/k:allocations/i:pa-rev-target');

    // A-2: platform.credit.refund / platform.credit.apply should NOT read whole-table ['k:financeReversals']
    const repoSrc = readServerFile('mist/repository.ts');
    const refundBlock = repoSrc.slice(repoSrc.indexOf("if (command.type === 'platform.credit.refund')"), repoSrc.indexOf("if (command.type === 'platform.credit.apply')"));
    expect(refundBlock).not.toContain("['k:financeReversals']");
  });

  it('CU2-04 & CU2-05: HR team routes, teamShareService, auth, platform, and admin enforce Company active lock, advisory lock 91, and deterministic orderBy', () => {
    expect(hrStatusForBareCode('COMPANY_INACTIVE')).toBe(409);

    const hrRouteSrc = readServerFile('hr/route.ts');
    expect(hrRouteSrc).toContain('currentPlatformCompanyContext');
    expect(hrRouteSrc).toContain('COMPANY_INACTIVE');
    expect(hrRouteSrc).toContain('AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${companyId}::uuid)');

    const teamShareSrc = readServerFile('teams/teamShareService.ts');
    expect(teamShareSrc).toContain('COMPANY_INACTIVE');
    expect(teamShareSrc).toContain("orderBy: [{ grantedAt: 'desc' }, { id: 'desc' }]");

    const authSrc = readServerFile('auth/route.ts');
    expect(authSrc.match(/hashtextextended\([^,]+,\s*91\)/g)?.length).toBeGreaterThanOrEqual(2);

    const platSrc = readServerFile('platform/route.ts');
    expect(platSrc).toContain('hashtextextended(');

    const assignSrc = readServerFile('admin/companyAccountAssignment.ts');
    expect(assignSrc).toContain('hashtextextended(${suppliedNormalizedEmail}, 91)');

    const adminSrc = readServerFile('admin/route.ts');
    expect(adminSrc.match(/hashtextextended\([^,]+,\s*91\)/g)?.length).toBeGreaterThanOrEqual(3);
    expect(adminSrc).toContain("orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]");
  });

  it('CU2-06 & CU2-07: maskKnownBankHintsOnly masks known accounts & explicit SWIFT labels without corrupting 6+ digit business numbers; dailyBrief & repository fileText wire it', () => {
    const sample = '订单 PO-4500160585 数量 100000 件 HS 6205200090 账号 6222021234567890 公司SWIFT: BKCHCNBJ 工厂SWIFT: ICBCUS33XXX';
    const maskedHints = maskKnownBankHintsOnly(sample, ['6222021234567890'], ['ICBCUS33XXX']);
    expect(maskedHints).toContain('4500160585');
    expect(maskedHints).toContain('100000');
    expect(maskedHints).toContain('6205200090');
    expect(maskedHints).toContain('BKCHCNBJ');
    expect(maskedHints).not.toContain('6222021234567890');
    expect(maskedHints).toContain('****7890');
    expect(maskedHints).not.toContain('ICBCUS33XXX');
    const maskedSwift = maskExplicitSwiftLabels('公司 SWIFT: BKCHCNBJ 工厂 SWIFT: UNKNUS33XXX', ['BKCHCNBJ']);
    expect(maskedSwift).toContain('BKCHCNBJ');
    expect(maskedSwift).not.toContain('UNKNUS33XXX');

    const state = makeEmptyState();
    const actor = makeActor(['orders:read', 'tasks:read']);
    state.tasks = [{ id: 't1', title: '核对 PO 4500160585 数量 120000 与 SWIFT: ICBCUS33XXX', due: '2027-01-01', done: false, note: '6222021234567890' } as any];
    const facts = buildDailyBriefFacts(
      { id: 'ws-1', name: 'TestCo', revision: 1, state } as any,
      actor,
      '2027-01-02',
      'zh-CN',
      { supplierBankHints: { accountNos: ['6222021234567890'], swifts: [] } },
    );
    const out = facts.redactOutput!('核对 PO 4500160585 数量 120000 账号 6222021234567890 SWIFT: ICBCUS33XXX');
    expect(out).toContain('4500160585');
    expect(out).toContain('120000');
    expect(out).not.toContain('6222021234567890');
    expect(out).not.toContain('ICBCUS33XXX');

    const mailIntelSrc = readServerFile('mist/mail/intelligence.ts');
    expect(mailIntelSrc).toContain('maskKnownBankHintsOnly');
    expect(mailIntelSrc).not.toContain('maskSupplierBankTextWithHints');

    const repoSrc = readServerFile('mist/repository.ts');
    expect(repoSrc).toContain('const rawFileName = verified.file.name');
    expect(repoSrc).toContain('maskLabeledBankAccounts(maskExplicitSwiftLabels(maskKnownBankHintsOnly(rawText, accountNos, swifts), companySwifts), companyAccountNos)');
    expect(repoSrc).toContain('skipGenericBankNumberMask: useHintsOnly');
  });

  it('CU2-08 & CU2-09: deterministic orderBy, FOR UPDATE ordering, bounded orderLines, and hrService chunked lookups & payroll paid lock', async () => {
    const moqSrc = readServerFile('moq/moqConfigService.ts');
    expect(moqSrc).toContain('ORDER BY "id" ASC FOR UPDATE');
    expect(moqSrc).toContain("orderBy: [{ changedAt: 'desc' }, { id: 'desc' }]");

    const orderLifeSrc = readServerFile('orders/orderLifecycleService.ts');
    expect(orderLifeSrc).toContain("orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }]");
    expect(orderLifeSrc).toContain('ORDER_LINES_CAP_EXCEEDED');

    // Runtime check for hrService markPayrollPaid lock & listPayrollRuns cap 503
    const rawCalls: string[] = [];
    const mockDb: any = {
      $transaction: async (fn: any) => fn(mockDb),
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        rawCalls.push(strings.join('?'));
        return [{ id: 'pr-1' }];
      }),
      payrollRun: {
        findUnique: vi.fn(async () => ({ id: 'pr-1', status: 'Confirmed' })),
        updateMany: vi.fn(async () => ({ count: 1 })),
        findMany: vi.fn(async () => Array.from({ length: 201 }, (_, i) => ({ id: `pr-${i}` }))),
      },
    };
    const hrSvc = createHrService(mockDb);
    await hrSvc.markPayrollPaid('pr-1');
    expect(rawCalls.some(sql => sql.includes('"PayrollRun"') && sql.includes('FOR NO KEY UPDATE'))).toBe(true);
    await expect(hrSvc.listPayrollRuns()).rejects.toMatchObject({ code: 'HR_QUERY_CAP_EXCEEDED', statusCode: 503 });
  });

  it('CU2-10: invoiceAppliedSum chunks & enforces 503 cap, deactivateEntityLinks prefers atomic updateMany, systemConfigService.batchGet deduplicates & caps at 500', async () => {
    const chunkSizes: number[] = [];
    const tx: any = {
      invoiceAllocation: {
        findMany: vi.fn(async (args: any) => {
          chunkSizes.push(args.where.invoiceId.in.length);
          expect(args.orderBy).toEqual({ id: 'asc' });
          return args.where.invoiceId.in.map((id: string) => ({ invoiceId: id, appliedAmount: 10 }));
        }),
      },
      creditNoteAllocation: {
        findMany: vi.fn(async () => []),
      },
    };
    const ids = Array.from({ length: 250 }, (_, i) => `inv-${i}`);
    const map = await sumAppliedAmountByInvoice(tx, [...ids, ...ids]);
    expect(map.size).toBe(250);
    expect(chunkSizes).toEqual([200, 50]);

    const overflowTx: any = {
      creditNoteAllocation: {
        findMany: vi.fn(async () => Array.from({ length: 5001 }, (_, i) => ({ invoiceId: `inv-${i}`, appliedAmount: 1 }))),
      },
    };
    await expect(sumCreditNoteAppliedByInvoice(overflowTx, ['inv-0'])).rejects.toMatchObject({ code: 'APPLIED_SUM_CAP_EXCEEDED', statusCode: 503 });

    // deactivateEntityLinks atomic updateMany
    const entityTx: any = {
      entityLink: { updateMany: vi.fn(async () => ({ count: 2 })) },
      entityReference: { updateMany: vi.fn(async () => ({ count: 3 })) },
    };
    await deactivateEntityLinks(entityTx, 'Order', 'ord-1', BigInt(1000));
    expect(entityTx.entityLink.updateMany).toHaveBeenCalledTimes(1);
    expect(entityTx.entityReference.updateMany).toHaveBeenCalledTimes(1);

    // systemConfigService.batchGet > 500 throws 503 CONFIG_QUERY_CAP_EXCEEDED
    const cfgSvc = createSystemConfigService({
      systemConfig: {
        findMany: vi.fn(async () => []),
      },
    } as any);
    const over500 = Array.from({ length: 501 }, (_, i) => `k-${i}`);
    await expect(cfgSvc.batchGet(over500)).rejects.toMatchObject({ code: 'CONFIG_QUERY_CAP_EXCEEDED', statusCode: 503 });
  });

  it('CU2 Part A Polish (A-3..A-7): lock order, bank/SWIFT precision, receiver-bound Prisma delegate, and bounded HR lookups', async () => {
    // A-3: platform/route.ts acquires platform admin lock BEFORE advisory_lock(email, 91)
    const platSrc = readServerFile('platform/route.ts');
    const adminLockIdx = platSrc.indexOf('lockAndVerifyPlatformAdminInTx(tx, admin)');
    const emailLockIdx = platSrc.indexOf('hashtextextended(${ownerEmail.trim().toLowerCase()}, 91)');
    expect(adminLockIdx).toBeGreaterThan(-1);
    expect(emailLockIdx).toBeGreaterThan(adminLockIdx);

    // A-4: case-insensitive IBAN, no false positive on "by SWIFT transfer", labeled bank accounts exempting company account, skipGenericBankNumberMask preserves PO numbers
    expect(maskKnownBankHintsOnly('iban de89370400440532013000', ['DE89370400440532013000'], [])).not.toContain('de89370400440532013000');
    expect(maskExplicitSwiftLabels('Paid by SWIFT transfer and SWIFT document, BIC: ICBCUS33XXX, SWIFT BKCHCNBJ', ['BKCHCNBJ']))
      .toBe('Paid by SWIFT transfer and SWIFT document, BIC: 已隐藏, SWIFT BKCHCNBJ');
    const labeled = maskLabeledBankAccounts('PO 4500160585 公司 收款账号: 6222000011112222 供应商 IBAN: DE89370400440532013000', ['6222000011112222']);
    expect(labeled).toContain('4500160585');
    expect(labeled).toContain('6222000011112222');
    expect(labeled).not.toContain('DE89370400440532013000');
    const humanActor = makeActor(['orders:read']);
    expect(maskSharedMailProseForActor('PO 4500160585 qty 100000', humanActor, { skipGenericBankNumberMask: true })).toContain('4500160585');

    // A-5: hr/route.ts scopes Department/UserAccount locks to companyId and uses FOR NO KEY UPDATE on Team in member removal
    const hrRouteSrc = readServerFile('hr/route.ts');
    expect(hrRouteSrc).toContain('WHERE "id" = ${departmentId} AND "companyId" = ${companyId}::uuid FOR SHARE');
    expect(hrRouteSrc).toContain('WHERE id = ${id} AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${removeCompanyId}::uuid) FOR NO KEY UPDATE');

    // A-6: invoiceAppliedSum preserves delegate `this` binding and handles undefined mock results safely
    const boundDelegate = {
      tag: 'bound',
      async findMany(this: any, args: any) {
        if (this?.tag !== 'bound') throw new Error('LOST_THIS_BINDING');
        return args.where.invoiceId.in.map((id: string) => ({ invoiceId: id, appliedAmount: 5 }));
      },
    };
    const resMap = await sumAppliedAmountByInvoice({
      invoiceAllocation: boundDelegate,
      creditNoteAllocation: { findMany: vi.fn(async () => undefined as any) },
    }, ['inv-1']);
    expect(resMap.get('inv-1')).toBe(5);

    // A-7: hrService select projections, deletedAt filter, and bounded payroll items include
    const hrSvcSrc = readServerFile('hr/hrService.ts');
    expect(hrSvcSrc).toContain('select: { id: true, displayName: true }');
    expect(hrSvcSrc).toContain('where: { userId: { in: chunk }, deletedAt: null }');
    expect(hrSvcSrc).toContain('include: { items: { orderBy: { id: \'asc\' }, take: HR_QUERY_CAP + 1 } }');
  });
});
