import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createMistState, type MistState } from '../shared/mistWorkspace';
import type { TokenPayload } from '../auth/service';
import { maskSensitiveCommandInput, projectState } from './access';
import { agentGet, agentQuery } from './agentRead';
import { mistChangeKeys } from './changeKeys';
import { createHrService } from '../hr/hrService';
import { lockSampleOriginParents } from '../samples/sampleOriginService';
import { provisionCompanyRoles } from '../platform/companyProvisioning';

const REPO_ROOT = resolve(__dirname, '../../..');
const readServerFile = (rel: string) => readFileSync(resolve(REPO_ROOT, 'server/src', rel), 'utf8');
let seqId = 0;
const createEmptyMistState = (): MistState =>
  createMistState({ actorId: 'u-1', actorName: 'Test User', now: '2027-01-02T00:00:00Z', id: () => `cx2-${++seqId}` }, 'empty');

function mkActor(permissions: string[], overrides: Partial<TokenPayload> & { actorKind?: 'agent' } = {}): TokenPayload {
  return {
    userId: 'u-1',
    username: 'u1',
    displayName: 'Test User',
    roles: ['staff'],
    permissions,
    companyId: '00000000-0000-0000-0000-000000000001',
    ...overrides,
  } as TokenPayload;
}

describe('Wave CX2 Backend 0-DDL Hardening (CX2-01..CX2-10)', () => {
  it('CX2-01: projectState unifies 9-dimension redaction across notifications, calendar & all events; agentRead redacts calendar_event & todo_task', () => {
    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Aurora Apparel Corp', owner: 'sales', creditLimit: 0 } as any];
    state.orders = [{ id: 'o1', code: 'SO-1', customerId: 'c1', customer: 'Aurora Apparel Corp', ownerId: 'u-1', total: 1000, currency: 'USD', due: '2027-02-01', type: 'garment' } as any];
    state.market.suppliers = [{
      id: 's1', code: 'S1', name: 'Hangzhou Dye Mill', type: '面料厂', status: 'active',
      bankAccounts: [{ accountNo: '6222021001999888777', swift: 'ICBKCNBJSHG' }],
    } as any];
    state.bankAccounts = [{ id: 'ba-co', code: 'CO-USD', name: '公司账户', bankName: '招商银行', accountNo: '7559001122334455', swift: 'CMBCCNBSXXX', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0 } as any];
    const line = 'Aurora Apparel Corp 与 Hangzhou Dye Mill 核算 银行账号：6222021001999888777 SWIFT: ICBKCNBJSHG 毛利率 28% 单价 USD 12.50';
    state.notifications = [{ id: 'n1', recipientIds: ['u-1'], title: line, detail: line, at: '2027-01-02T01:00:00Z', read: false, target: { view: 'orders/detail', id: 'o1' } } as any];
    state.calendar = [{ id: 'cal1', title: line, note: line, date: '2027-01-05', time: '10:00', ownerId: 'u-1' } as any];
    state.events = [{ id: 'ev1', at: '2027-01-02T01:00:00Z', actor: 'A', entityType: 'order', entityId: 'o1', text: line, fileIds: [] }];
    state.tasks = [{ id: 't1', title: line, note: line, assigneeIds: ['u-1'], done: false } as any];

    const actor = mkActor(['orders:read']);
    const projected = projectState(state, actor, createEmptyMistState).state;
    for (const text of [
      projected.notifications[0].title,
      projected.notifications[0].detail,
      projected.calendar[0].title,
      projected.calendar[0].note,
      projected.events[0].text,
    ]) {
      expect(text).not.toContain('Aurora Apparel Corp');
      expect(text).not.toContain('Hangzhou Dye Mill');
      expect(text).not.toContain('6222021001999888777');
      expect(text).not.toContain('ICBKCNBJSHG');
      expect(text).not.toContain('28%');
    }

    const calGot = agentGet(state, actor, 'calendar_event', 'cal1').data as any;
    expect(calGot.title).not.toContain('Aurora Apparel Corp');
    expect(calGot.title).not.toContain('6222021001999888777');
    expect(calGot.title).not.toContain('ICBKCNBJSHG');
    expect(calGot.title).not.toContain('28%');

    const taskGot = agentGet(state, actor, 'todo_task', 't1').data as any;
    expect(taskGot.title).not.toContain('ICBKCNBJSHG');
    expect(taskGot.title).not.toContain('6222021001999888777');
  });

  it('CX2-02: access.ts & agentRead.ts redact order_line, internal_delivery, development_draft & fulfillment/stock/sample records', () => {
    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Nordic Fashion Ltd', owner: 'sales', creditLimit: 0 } as any];
    state.market.suppliers = [{ id: 's1', code: 'S1', name: 'Shaoxing Secret Mill', bankAccounts: [{ accountNo: '6214830011223344', swift: 'BKCHCNBJ888' }], type: '面料厂', status: 'active' } as any];
    state.orders = [{ id: 'o1', code: 'SO-1', customerId: 'c1', customer: 'Nordic Fashion Ltd', ownerId: 'u-1', total: 1000, currency: 'USD', due: '2027-02-01', type: 'garment' } as any];
    state.orderLines = [{ id: 'ol1', orderId: 'o1', style: 'Nordic Fashion Ltd ST1', name: 'Shaoxing Secret Mill Twill', note: 'SWIFT: BKCHCNBJ888', qty: 100, unit: '件', closure: { status: 'closed', reason: 'Nordic Fashion Ltd 同意结案' } } as any];
    state.internalDeliveries = [{
      id: 'id1', orderId: 'o1', orderCode: 'SO-1', lineId: 'ol1', productionId: 'p1', productionCode: 'PR-1',
      style: 'Nordic Fashion Ltd ST1', lineName: 'Shaoxing Secret Mill 交接', location: 'Shaoxing Secret Mill 车间',
      source: { kind: 'receipt', id: 'rc1' }, quantity: 50, unit: '件', date: '2027-01-02',
      receiverId: 'u-1', receiver: 'Test User', intendedReceiver: 'Test User',
      created: { actor: 'A', at: '2027-01-02T00:00:00Z', evidence: '来自 Shaoxing Secret Mill 账号 6214830011223344' },
      checks: [], returns: [],
    } as any];
    state.drafts = [{
      id: 'dr1', updatedAt: '2027-01-02T00:00:00Z',
      values: { customerId: 'c1', customer: 'Nordic Fashion Ltd', name: 'Nordic Fashion Ltd 外套', factory: 'Shaoxing Secret Mill', note: 'SWIFT: BKCHCNBJ888' },
    } as any];
    state.fulfillment.stock = [{
      id: 'st1', name: 'Nordic Fashion Ltd 专用布', batchNumber: 'B-1', quantity: 100, available: 100, unit: '米',
      location: 'Shaoxing Secret Mill 托管仓', note: 'SWIFT: BKCHCNBJ888',
    } as any];

    const actor = mkActor(['orders:read', 'products:read', 'inventory:read']);
    const projected = projectState(state, actor, createEmptyMistState).state;
    expect(projected.orderLines[0].style).not.toContain('Nordic Fashion Ltd');
    expect(projected.orderLines[0].name).not.toContain('Shaoxing Secret Mill');
    expect((projected.orderLines[0] as any).note).not.toContain('BKCHCNBJ888');
    expect(projected.internalDeliveries[0].location).toBe('已隐藏');
    expect(projected.internalDeliveries[0].created.evidence).not.toContain('6214830011223344');
    expect(projected.fulfillment.stock[0].name).not.toContain('Nordic Fashion Ltd');
    expect((projected.fulfillment.stock[0] as any).note).not.toContain('BKCHCNBJ888');

    const lineGot = agentGet(state, actor, 'order_line', 'ol1').data as any;
    expect(lineGot.style).not.toContain('Nordic Fashion Ltd');
    expect(lineGot.name).not.toContain('Shaoxing Secret Mill');
    expect(lineGot.note).not.toContain('BKCHCNBJ888');

    const idGot = agentGet(state, actor, 'internal_delivery', 'id1').data as any;
    expect(idGot.location).toBe('已隐藏');
    expect(idGot.created.evidence).not.toContain('Shaoxing Secret Mill');
    expect(idGot.created.evidence).not.toContain('6214830011223344');

    const draftGot = agentGet(state, actor, 'development_draft', 'dr1').data as any;
    expect(draftGot.values.customer).toBe('已隐藏');
    expect(draftGot.values.customerId).toBe('');
    expect(draftGot.values.name).not.toContain('Nordic Fashion Ltd');
    expect(draftGot.values.note).not.toContain('BKCHCNBJ888');

    const draftQuery = agentQuery(state, actor, { type: 'development_draft' });
    expect((draftQuery.results[0].summary as any).customer).toBe('已隐藏');
  });

  it('CX2-03: assistant.ts precomputes company & supplier bank hints and routes 13 build*Fact builders through redactScopedFactText', () => {
    const src = readServerFile('mist/assistant.ts');
    expect(src).toContain('companyBankHintsForFact');
    expect(src).toContain('supplierBankHintsForFact');
    expect(src).toContain('maskLabeledBankAccounts(');
    expect(src).toContain('maskExplicitSwiftLabels(');
    // Verify all 13 fact builders redact free-text fields via redactScopedFactText
    for (const marker of [
      'const safeDescription = redactScopedFactText(String(p.description ?? \'\'), [p.supplier]);',
      'const safeName = redactScopedFactText(String(p.name ?? \'\'), [p.factory]);',
      'const safeLineName = redactScopedFactText(String(d.lineName ?? \'\'));',
      'const safeName = redactScopedFactText(String(s.name ?? \'\'));',
      'const safeFrom = typeof x.portOfLoading === \'string\' && x.portOfLoading ? redactScopedFactText(x.portOfLoading) : x.portOfLoading;',
      'purpose: redactScopedFactText(String(r.purpose ?? \'\'), [r.supplier])',
      'const safeName = redactScopedFactText(String(p.name ?? \'\'));',
      'const safePort = typeof p.portOfDischarge === \'string\' && p.portOfDischarge ? redactScopedFactText(p.portOfDischarge) : p.portOfDischarge;',
      'const safeName = redactScopedFactText(String(st.name ?? \'\'));',
      'const safeStdNote = canViewFabricCostSupplier && std.note ? redactScopedFactText(std.note, [std.supplierName]).slice(0, 120) : undefined;',
      'const safeNote = c.note ? redactScopedFactText(String(c.note), [c.broker]) : undefined;',
      'const safeBankName = redactScopedFactText(String(a.bankName ?? \'\'));',
      'const safeDesc = redactScopedFactText(String(b.description ?? \'\')).slice(0, 120);',
    ]) {
      expect(src).toContain(marker);
    }
  });

  it('CX2-04: access.ts & agentRead.ts redact shared email sends attempts[].message & recipients[].reply and counterparty names', () => {
    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Velvet Retail Group', owner: 'sales', creditLimit: 0 } as any];
    state.market.suppliers = [{ id: 's1', code: 'S1', name: 'Keqiao Loom Works', bankAccounts: [{ accountNo: '6225880099887766', swift: 'CMBCCNBS999' }], type: '面料厂', status: 'active' } as any];
    state.email.accounts = [{ id: 'acc-shared', kind: 'shared', address: 'sales@co.example', ownerId: 'u-other', memberIds: ['u-1'] } as any];
    state.email.sends = [{
      id: 'snd-1', accountId: 'acc-shared', status: 'failed',
      subject: '发给 Velvet Retail Group 关于 Keqiao Loom Works',
      body: '单价 USD 18.00 银行账号 6225880099887766 SWIFT: CMBCCNBS999',
      from: { address: 'sales@co.example' }, to: [{ address: 'x@co.example' }], cc: [], bcc: [],
      createdAt: '2027-01-02T00:00:00Z', updatedAt: '2027-01-02T00:00:00Z',
      attempts: [{ at: '2027-01-02T00:00:00Z', actor: 'u-1', outcome: 'failed', code: '550', message: 'Keqiao Loom Works 退信 银行账号 6225880099887766', recipients: [] }],
      recipients: [{ address: 'x@co.example', role: 'to', status: 'rejected', reply: '550 Velvet Retail Group SWIFT: CMBCCNBS999', at: '2027-01-02T00:00:00Z' }],
      links: [], fileIds: [],
    } as any];

    const actor = mkActor(['emails:read']);
    const projected = projectState(state, actor, createEmptyMistState).state;
    const sendRow = projected.email.sends[0] as any;
    expect(sendRow.subject).not.toContain('Velvet Retail Group');
    expect(sendRow.subject).not.toContain('Keqiao Loom Works');
    expect(sendRow.attempts[0].message).not.toContain('Keqiao Loom Works');
    expect(sendRow.attempts[0].message).not.toContain('6225880099887766');
    expect(sendRow.recipients[0].reply).not.toContain('Velvet Retail Group');
    expect(sendRow.recipients[0].reply).not.toContain('CMBCCNBS999');

    const got = agentGet(state, actor, 'email_send', 'snd-1').data as any;
    expect(got.subject).not.toContain('Velvet Retail Group');
    expect(got.attempts[0].message).not.toContain('Keqiao Loom Works');
    expect(got.recipients[0].reply).not.toContain('CMBCCNBS999');

    // Verify agentRead:151 forwards state & hiddenCustNames to quotationReadRecord
    expect(readServerFile('mist/agentRead.ts')).toContain('quotationReadRecord(q, actor, hiddenSupNames, state, hiddenCustNames)');
  });

  it('CX2-05: maskSensitiveCommandInput strips customer privacy keys/names and redacts non-agent supplier bank/SWIFT while preserving company bank', () => {
    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Secret Nordic Buyer', owner: 'sales', creditLimit: 0 } as any];
    state.bankAccounts = [{ id: 'ba-co', code: 'CO', name: '公司账户', bankName: '招行', accountNo: '7559001122334455', swift: 'CMBCCNBSXXX', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0 } as any];
    state.market.suppliers = [{ id: 's1', code: 'S1', name: 'Mill A', bankAccounts: [{ accountNo: '6222021001999888777', swift: 'ICBKCNBJSHG' }], type: '面料厂', status: 'active' } as any];

    const noCustActor = mkActor(['orders:read']);
    const maskedOrderCmd = maskSensitiveCommandInput(
      noCustActor,
      'order.create',
      { customerId: 'c1', customer: 'Secret Nordic Buyer', note: '给 Secret Nordic Buyer 加急' },
      { state },
    );
    expect(maskedOrderCmd.customerId).toBeUndefined();
    expect(maskedOrderCmd.customer).toBeUndefined();
    expect(String(maskedOrderCmd.note)).not.toContain('Secret Nordic Buyer');

    const maskedSettingsCmd = maskSensitiveCommandInput(
      noCustActor,
      'settings.update',
      {
        companyProfile: { bankAccount: '7559001122334455', swift: 'CMBCCNBSXXX' },
        bankChangeReason: '本公司 7559001122334455 SWIFT: CMBCCNBSXXX，供应商 银行账号：6222021001999888777 SWIFT: ICBKCNBJSHG',
      },
      { state },
    );
    expect(String(maskedSettingsCmd.bankChangeReason)).toContain('7559001122334455');
    expect(String(maskedSettingsCmd.bankChangeReason)).toContain('CMBCCNBSXXX');
    expect(String(maskedSettingsCmd.bankChangeReason)).not.toContain('6222021001999888777');
    expect(String(maskedSettingsCmd.bankChangeReason)).not.toContain('ICBKCNBJSHG');
  });

  it('CX2-06: agentQuery sortBy=amount|open returns null sort key when row/actor lacks financial permission (closing sort oracle)', () => {
    const state = createEmptyMistState();
    state.orders = [{ id: 'o1', code: 'SO-1', ownerId: 'u-1' } as any];
    state.fulfillment.purchases = [
      { id: 'po-low', code: 'PO-LOW', orderId: 'o1', price: 10, quantity: 1, unit: '米', currency: 'CNY', state: 'ordered' } as any,
      { id: 'po-high', code: 'PO-HIGH', orderId: 'o1', price: 9999, quantity: 1, unit: '米', currency: 'CNY', state: 'ordered' } as any,
      { id: 'po-mid', code: 'PO-MID', orderId: 'o1', price: 500, quantity: 1, unit: '米', currency: 'CNY', state: 'ordered' } as any,
    ];

    // Actor with procurement:read only (no procurement:write / reports:admin) MUST NOT learn price ordering via sortBy=amount
    const readOnlyActor = mkActor(['procurement:read']);
    const ascRes = agentQuery(state, readOnlyActor, { type: 'purchase', sortBy: 'amount', sortOrder: 'asc' });
    const descRes = agentQuery(state, readOnlyActor, { type: 'purchase', sortBy: 'amount', sortOrder: 'desc' });
    expect(ascRes.results.map(r => r.id)).toEqual(['po-low', 'po-high', 'po-mid']);
    expect(descRes.results.map(r => r.id)).toEqual(['po-low', 'po-high', 'po-mid']);

    // Actor WITH procurement:write gets exact numeric ordering
    const buyerActor = mkActor(['procurement:read', 'procurement:write']);
    const buyerDesc = agentQuery(state, buyerActor, { type: 'purchase', sortBy: 'amount', sortOrder: 'desc' });
    expect(buyerDesc.results.map(r => r.id)).toEqual(['po-high', 'po-mid', 'po-low']);
  });

  it('CX2-07: mistChangeKeys emits symmetric parent conflict keys for remaining stateful sub-ledgers', () => {
    const before = createEmptyMistState();
    const after = structuredClone(before);
    after.orderLines.push({ id: 'ol-1', orderId: 'ord-1', productId: 'prod-1', quotationId: 'qt-1' } as any);
    after.productions.push({ id: 'pr-1', orderId: 'ord-1', lineId: 'ol-1', sourcePurchaseId: 'po-1' } as any);
    after.fulfillment.qcTasks.push({ id: 'qc-1', source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'ol-1', productionId: 'pr-1' }, reportIds: ['qcr-1'] } as any);
    after.fulfillment.samples.push({ id: 'smp-1', warehouseId: 'wh-1', source: { devId: 'dev-1', sampleRequestId: 'sr-1' } } as any);
    after.platform.boms.push({ id: 'bom-1', orderId: 'ord-1', lineId: 'ol-1' } as any);
    after.platform.pricing.push({ id: 'pt-1', quotationId: 'qt-1', bomId: 'bom-1', fabricCostSnapshotId: 'fcs-1' } as any);
    after.market.quotations.push({ id: 'qt-1', customerId: 'cust-1', opportunityId: 'opp-1', lines: [{ productId: 'prod-1', devId: 'dev-1', pricingTrialId: 'pt-1' }] } as any);

    const keys = mistChangeKeys(before, after) ?? [];
    for (const expected of [
      ['k:orders', 'i:ord-1'],
      ['k:orderLines', 'i:ol-1'],
      ['k:fulfillment', 'k:purchases', 'i:po-1'],
      ['k:fulfillment', 'k:qcReports', 'i:qcr-1'],
      ['k:fulfillment', 'k:warehouses', 'i:wh-1'],
      ['k:sampleRequests', 'i:sr-1'],
      ['k:platform', 'k:fabricCostSnapshots', 'i:fcs-1'],
      ['k:crm', 'k:opportunities', 'i:opp-1'],
    ]) {
      expect(keys).toContainEqual(expected);
    }
  });

  it('CX2-08: hrService confirmPayrollRun & listPerformanceCycles drop unbounded include and use bounded findFirst/groupBy', async () => {
    const hrSrc = readServerFile('hr/hrService.ts');
    expect(hrSrc).not.toContain('include: { items: true }');
    expect(hrSrc).not.toContain('include: { reviews: true }');

    const findFirst = vi.fn().mockResolvedValue({ id: 'pi-neg' });
    const prismaMock: any = {
      $transaction: async (fn: any) => fn(prismaMock),
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'run-1' }]),
      payrollRun: {
        findUnique: vi.fn().mockResolvedValue({ id: 'run-1', status: 'Draft' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      payrollItem: {
        findFirst,
        findMany: vi.fn().mockResolvedValue([{ id: 'pi-neg', net: -10 }]),
      },
      performanceCycle: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'c-1', name: '2026Q4', period: '2026-Q4', status: 'Open' },
          { id: 'c-2', name: '2026Q3', period: '2026-Q3', status: 'Closed' },
        ]),
      },
      performanceReview: {
        groupBy: vi.fn().mockResolvedValue([
          { cycleId: 'c-1', status: 'Confirmed', _count: { _all: 3 } },
          { cycleId: 'c-1', status: 'Draft', _count: { _all: 2 } },
        ]),
      },
    };
    const svc = createHrService(prismaMock);
    await expect(svc.confirmPayrollRun('run-1')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(findFirst).toHaveBeenCalledWith({ where: { runId: 'run-1', net: { lt: 0 } }, select: { id: true } });

    const cycles = await svc.listPerformanceCycles();
    expect(cycles).toEqual([
      expect.objectContaining({ id: 'c-1', reviewCount: 5, confirmedCount: 3 }),
      expect.objectContaining({ id: 'c-2', reviewCount: 0, confirmedCount: 0 }),
    ]);
  });

  it('CX2-09: platform/route scopes UserAccount lock to CompanyMember; supplierContractAccess & sampleOriginService chunk FOR UPDATE locks', async () => {
    const platSrc = readServerFile('platform/route.ts');
    expect(platSrc).toContain('INNER JOIN "CompanyMember" cm ON cm."userId" = u."id"');
    expect(platSrc).toContain('companyMembers: { some: { companyId: id } }');

    const supAccSrc = readServerFile('procurement/supplierContractAccess.ts');
    expect(supAccSrc).toContain('SELECT "id" FROM "Order" WHERE "id" IN (');
    expect(supAccSrc).toContain('SELECT "id" FROM "OrderLine" WHERE "id" IN (');
    expect(supAccSrc).toContain('ORDER BY "id" ASC FOR UPDATE');

    const queryRaw = vi.fn().mockResolvedValue([]);
    await lockSampleOriginParents({ $queryRaw: queryRaw }, { caseIds: ['c-2', 'c-1'], sealIds: ['s-1'], batchIds: ['b-2', 'b-1'] });
    expect(queryRaw).toHaveBeenCalledTimes(3);
    const overCap = Array.from({ length: 2005 }, (_, i) => `c-${i}`);
    await expect(lockSampleOriginParents({ $queryRaw: queryRaw }, { caseIds: overCap, sealIds: [], batchIds: [] })).rejects.toMatchObject({ statusCode: 503 });
  });

  it('CX2-10: deterministic { id } tie-breakers across CRM/MOQ/Relations/DevGuard and bounded companyProvisioning queries', async () => {
    expect(readServerFile('crm/crmService.ts')).toContain("orderBy: [{ evaluatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]");
    expect(readServerFile('moq/moqResolutionService.ts')).toContain("orderBy: [{ evaluatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]");
    expect(readServerFile('relations/relationServiceV2.ts')).toContain("orderBy.push({ id: 'asc' });");
    expect(readServerFile('development/developmentOperationalGuard.ts')).toContain("orderBy: [{ revision: 'desc' }, { id: 'desc' }]");

    const roleFindMany = vi.fn().mockResolvedValue([]);
    const permFindMany = vi.fn().mockImplementation(async ({ where }: any) =>
      (where.scope.in as string[]).map((scope, i) => ({ id: `p-${i}`, scope })),
    );
    const txMock: any = {
      role: { findMany: roleFindMany, create: vi.fn().mockResolvedValue({}) },
      permission: { createMany: vi.fn().mockResolvedValue({ count: 1 }), findMany: permFindMany },
      rolePermission: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const created = await provisionCompanyRoles(txMock, '00000000-0000-0000-0000-000000000001');
    expect(created).toBeGreaterThan(0);
    expect(roleFindMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: 'asc' }, take: expect.any(Number) }));
    expect(permFindMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: 'asc' }, take: expect.any(Number) }));
  });

  it('CX2 Part A Polish (P-A1..P-A9): preserves company bank/shared SWIFT & normal CNY, fixes sort/changeKeys/orphan-mail/depth/HR fallback', async () => {
    const state = createEmptyMistState();
    state.orders = [{ id: 'o1', code: 'SO-1', ownerId: 'u-1' } as any];
    state.bankAccounts = [{ id: 'ba-co', code: 'CO', name: '公司账户', bankName: '招行', accountNo: '7559001122334455', swift: 'CMBCCNBSXXX', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0 } as any];
    // Supplier shares same bank SWIFT (CMBCCNBSXXX) as company!
    state.market.suppliers = [{
      id: 's1', code: 'S1', name: 'Shared Bank Mill', type: '面料厂', status: 'active',
      bankAccounts: [{ accountNo: '6222021001999888777', swift: 'CMBCCNBSXXX' }],
    } as any];
    state.notifications = [{
      id: 'n-cny', recipientIds: ['u-1'], title: '订单收款 50000 CNY，公司 SWIFT: CMBCCNBSXXX，供应商 6222021001999888777',
      detail: '发票金额 12000 CNY', at: '2027-01-02T01:00:00Z', read: false, target: { view: 'orders/detail', id: 'o1' },
    } as any];
    state.events = [
      { id: 'ev-ord', at: '2027-01-02T01:00:00Z', actor: 'A', entityType: 'order', entityId: 'o1', text: '订单收款 50000 CNY 走公司 SWIFT: CMBCCNBSXXX', fileIds: [] },
      { id: 'ev-reb', at: '2027-01-02T01:01:00Z', actor: 'A', entityType: 'rebate', entityId: 'rb-1', text: '退税申报 88000 CNY', fileIds: [] },
    ];
    state.email.accounts = [{ id: 'acc-own', kind: 'personal', address: 'u1@co.example', ownerId: 'u-1', memberIds: ['u-1'] } as any];
    state.email.messages = [{
      id: 'm-orphan', accountId: 'acc-deleted', folder: 'inbox',
      subject: '孤立账号邮件 6222021001999888777', body: '供应商账号 6222021001999888777',
      from: { address: 'x@co.example' }, to: [{ address: 'y@co.example' }], cc: [],
      links: [{ kind: 'order', id: 'o1' }], attachments: [],
    } as any];
    state.email.sends = [{
      id: 's-orphan', accountId: 'acc-deleted', status: 'failed',
      subject: '孤立发送 6222021001999888777', body: '6222021001999888777',
      from: { address: 'x@co.example' }, to: [{ address: 'y@co.example' }], cc: [], bcc: [],
      createdAt: '2027-01-02T00:00:00Z', updatedAt: '2027-01-02T00:00:00Z',
      attempts: [{ at: '2027-01-02T00:00:00Z', actor: 'u-1', outcome: 'failed', code: '550', message: '6222021001999888777', recipients: [] }],
      recipients: [], links: [{ kind: 'order', id: 'o1' }], fileIds: [],
    } as any];
    state.market.quotations = [
      { id: 'q-low', code: 'Q-1', customerId: 'c1', currency: 'USD', total: 100, costMasked: true, lines: [] } as any,
      { id: 'q-high', code: 'Q-2', customerId: 'c1', currency: 'USD', total: 500, costMasked: true, lines: [] } as any,
    ];
    state.payables.bills = [
      { id: 'b-low', code: 'PB-1', supplierId: 's1', supplier: 'Shared Bank Mill', currency: 'CNY', amount: 200, open: 200, taxMasked: true } as any,
      { id: 'b-high', code: 'PB-2', supplierId: 's1', supplier: 'Shared Bank Mill', currency: 'CNY', amount: 900, open: 900, taxMasked: true } as any,
    ];
    state.platform.fabricCostMaterials = [
      { id: 'fm-1', name: 'Cotton', price: 10 } as any,
      { id: 'fm-2', name: 'Silk', price: 90 } as any,
    ] as any;

    const humanActor = mkActor(['orders:read', 'procurement:write', 'emails:read', 'tax:read']);
    const projected = projectState(state, humanActor, createEmptyMistState).state;
    // P-A2 & P-A3: human preserves shared company SWIFT and normal order CNY while masking supplier account & rebate CNY
    expect(projected.notifications[0].title).toContain('50000 CNY');
    expect(projected.notifications[0].title).toContain('CMBCCNBSXXX');
    expect(projected.notifications[0].title).not.toContain('6222021001999888777');
    expect(projected.events.find(e => e.id === 'ev-ord')!.text).toContain('50000 CNY');
    expect(projected.events.find(e => e.id === 'ev-ord')!.text).toContain('CMBCCNBSXXX');
    expect(projected.events.find(e => e.id === 'ev-reb')!.text).not.toContain('88000 CNY');
    // P-A6: orphan accountId fails closed and never exposes raw supplier bank account
    for (const msg of projected.email.messages) {
      expect(msg.subject).not.toContain('6222021001999888777');
    }
    for (const snd of projected.email.sends) {
      expect(snd.subject).not.toContain('6222021001999888777');
    }
    expect(readServerFile('mist/access.ts')).toContain('const isCq2SharedAccount = (accountId?: string) => !accountId || !cq2PersonalAccountIds.has(accountId);');

    // P-A1: maskSupplierBankInput masks supplier bank in non-bank order.create & preserves company bank in bank command
    const noBankHuman = mkActor(['orders:read', 'orders:write']);
    const maskedOrder = maskSensitiveCommandInput(
      noBankHuman,
      'order.create',
      { note: '公司 7559001122334455 SWIFT: CMBCCNBSXXX，供应商 6222021001999888777' },
      { state },
    );
    expect(String(maskedOrder.note)).toContain('7559001122334455');
    expect(String(maskedOrder.note)).toContain('CMBCCNBSXXX');
    expect(String(maskedOrder.note)).not.toContain('6222021001999888777');
    const maskedPayable = maskSensitiveCommandInput(
      noBankHuman,
      'payable.request.create',
      { purpose: '从公司 7559001122334455 SWIFT: CMBCCNBSXXX 付给 6222021001999888777' },
      { state },
    );
    expect(String(maskedPayable.purpose)).toContain('7559001122334455');
    expect(String(maskedPayable.purpose)).toContain('CMBCCNBSXXX');
    expect(String(maskedPayable.purpose)).not.toContain('6222021001999888777');

    // P-A4: quotation sortBy=amount & payable_bill sortBy=amount still work when only costMasked/taxMasked; fabric_cost_material blocked without fabric cost
    const qDesc = agentQuery(state, mkActor(['quotations:read']), { type: 'quotation', sortBy: 'amount', sortOrder: 'desc' });
    expect(qDesc.results.map(r => r.id)).toEqual(['q-high', 'q-low']);
    const bDesc = agentQuery(state, mkActor(['invoices:read', 'vouchers:read']), { type: 'payable_bill', sortBy: 'amount', sortOrder: 'desc' });
    expect(bDesc.results.map(r => r.id)).toEqual(['b-high', 'b-low']);
    const fmAsc = agentQuery(state, mkActor(['pricing:read']), { type: 'fabric_cost_material', sortBy: 'amount', sortOrder: 'asc' });
    const fmDesc = agentQuery(state, mkActor(['pricing:read']), { type: 'fabric_cost_material', sortBy: 'amount', sortOrder: 'desc' });
    expect(fmAsc.results.map(r => r.id)).toEqual(['fm-1', 'fm-2']);
    expect(fmDesc.results.map(r => r.id)).toEqual(['fm-1', 'fm-2']);

    // P-A5: changeKeys matches real ClaimReturnReceipt.goodsIds, ClaimReceivedRecord, SampleMovement nested fields & Bom/Pricing/Quotation fields
    const ckBefore = createEmptyMistState();
    const ckAfter = structuredClone(ckBefore);
    ckAfter.fulfillment.returnReceipts = [{ id: 'rr-1', claimId: 'cl-1', warehouseId: 'wh-1', goodsIds: ['cg-1', 'cg-2'] } as any];
    ckAfter.fulfillment.receivedRecords = [{
      id: 'rec-1', returnReceiptId: 'rr-1', goodsId: 'cg-1', stockId: 'st-1', warehouseId: 'wh-1', ownerCustomerId: 'c-1',
      inboundMovementId: 'sm-in', holdMovementId: 'sm-hold', disposal: { unlockMovementId: 'sm-u', outboundMovementId: 'sm-o' },
      source: { orderId: 'o-9', lineId: 'ol-9', shipmentId: 'sh-9' },
    } as any];
    ckAfter.fulfillment.sampleMovements = [{
      id: 'mv-1', sampleId: 'smp-1', development: { devId: 'd-9', versionId: 'v-9' },
      shipmentLink: { shipmentId: 'sh-8' }, fee: { expenseId: 'exp-8' }, commercialLoan: { stockId: 'st-8', movementId: 'sm-8' },
    } as any];
    const ckKeys = mistChangeKeys(ckBefore, ckAfter) ?? [];
    for (const expected of [
      ['k:platform', 'k:claimGoods', 'i:cg-2'],
      ['k:fulfillment', 'k:returnReceipts', 'i:rr-1'],
      ['k:fulfillment', 'k:stockMovements', 'i:sm-in'],
      ['k:fulfillment', 'k:stockMovements', 'i:sm-o'],
      ['k:orders', 'i:o-9'],
      ['k:devs', 'i:d-9'],
      ['k:versions', 'i:v-9'],
      ['k:orderCosts', 'k:expenses', 'i:exp-8'],
    ]) {
      expect(ckKeys).toContainEqual(expected);
    }

    // P-A7 & P-A8 source assertions
    expect(readServerFile('mist/agentAuditRead.ts')).toContain("if (depth > 12) return '[RedactedObject]';");
    expect(readServerFile('mist/assistant.ts')).toContain('input.hiddenPartyHints, input.supplierBankHints');

    // P-A9: confirmPayrollRun rejects negative net via computeRunTotals even when findFirst mock is absent
    const hrMockNoFindFirst: any = {
      $transaction: async (fn: any) => fn(hrMockNoFindFirst),
      payrollRun: { findUnique: vi.fn().mockResolvedValue({ id: 'run-neg', status: 'Draft' }), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      payrollItem: { findMany: vi.fn().mockResolvedValue([{ id: 'pi-1', net: -50 }]) },
    };
    await expect(createHrService(hrMockNoFindFirst).confirmPayrollRun('run-neg')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
