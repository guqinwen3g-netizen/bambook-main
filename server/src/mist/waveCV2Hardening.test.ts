import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createMistState, type MistState } from '../shared/mistWorkspace';
import type { TokenPayload } from '../auth/service';
import { canReadFile, projectState } from './access';
import { agentGet } from './agentRead';
import { mistChangeKeys } from './changeKeys';
import { customerOperationalAttachmentFileIds, sensitiveOriginalFileIds } from './filePrivacy';
import { runQuoteCostAdvisor } from './quoteCostAdvisor';
import { quotationCostingTarget } from '../shared/mistQuotationCosting';
import { readOrderQuantitySummary, refreshOrderQuantityHeader } from '../shared/orderQuantityProjection';
import { guardOrderHeaderQuantity } from '../shared/orderQuantityWriteGuard';
import { addExistingTeamMember } from '../hr/teamMembershipService';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createHrService } from '../hr/hrService';

const REPO_ROOT = resolve(__dirname, '../../..');
const readServerFile = (rel: string) => readFileSync(resolve(REPO_ROOT, 'server/src', rel), 'utf8');
let seqId = 0;
const createEmptyMistState = (): MistState =>
  createMistState({ actorId: 'u-1', actorName: 'Test User', now: '2027-01-02T00:00:00Z', id: () => `cv2-${++seqId}` }, 'empty');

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

describe('Wave CV2 Backend 0-DDL Hardening (CV2-01..CV2-10)', () => {
  it('CV2-01: gates order-linked assistantDrafts on orders:read + visible orders, redacts sensitive text, and guards saveDraft orderId in repository', () => {
    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Secret Customer Co', owner: 'sales', creditLimit: 0, contacts: [] } as any];
    state.market.suppliers = [{ id: 's1', code: 'S1', name: 'Hidden Dye Mill', type: '面料厂', status: 'active', contacts: [] } as any];
    state.orders = [
      { id: 'o1', code: 'SO-1', customerId: 'c1', customer: 'Secret Customer Co', ownerId: 'owner-1', lines: 1, total: 1000, currency: 'USD', due: '2027-02-01', type: 'garment', checklist: [], handoffAt: null, createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z' } as any,
      { id: 'o2', code: 'SO-2', customerId: 'c1', customer: 'Secret Customer Co', ownerId: 'owner-2', lines: 1, total: 2000, currency: 'USD', due: '2027-02-02', type: 'garment', checklist: [], handoffAt: null, createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z' } as any,
    ];
    state.platform.assistantDrafts = [
      {
        id: 'd-order-1',
        orderId: 'o1',
        ownerId: 'owner-1',
        title: 'Secret Customer Co 报价 毛利率 35% 采购单价 $12.5',
        content: 'Hidden Dye Mill SWIFT BKCHCNBJ999 退税计税金额 ¥50000 成本 $8.2',
        createdAt: '2027-01-01T00:00:00Z',
      } as any,
      {
        id: 'd-order-2',
        orderId: 'o2',
        ownerId: 'owner-2',
        title: 'Order 2 Draft',
        content: 'Body',
        createdAt: '2027-01-01T00:00:00Z',
      } as any,
      {
        id: 'd-personal',
        orderId: '',
        ownerId: 'u-1',
        title: 'Personal note for Secret Customer Co',
        content: 'Hidden Dye Mill 毛利率 28% 收款账号 6222888877776666',
        createdAt: '2027-01-01T00:00:00Z',
      } as any,
    ];

    // Without orders:read, order-linked drafts are stripped and personal draft is redacted
    const noOrders = projectState(state, mkActor(['ai:chat']), createEmptyMistState).state;
    expect(noOrders.platform.assistantDrafts.map(d => d.id)).toEqual(['d-personal']);
    expect(noOrders.platform.assistantDrafts[0].title).not.toContain('Secret Customer Co');
    expect(noOrders.platform.assistantDrafts[0].content).not.toContain('Hidden Dye Mill');
    expect(noOrders.platform.assistantDrafts[0].content).not.toContain('28%');
    expect(noOrders.platform.assistantDrafts[0].content).not.toContain('6222888877776666');

    // With orders:read + scope restricted to owner-1, only d-order-1 and d-personal appear, and d-order-1 is redacted
    const scoped = projectState(
      state,
      mkActor(['ai:chat', 'orders:read'], { userId: 'u-1' }),
      createEmptyMistState,
      undefined,
      { userIds: ['owner-1'], teamIds: [] },
    ).state;
    expect(scoped.platform.assistantDrafts.map(d => d.id)).toEqual(['d-order-1', 'd-personal']);
    const d1 = scoped.platform.assistantDrafts.find(d => d.id === 'd-order-1')!;
    expect(d1.title).not.toContain('Secret Customer Co');
    expect(d1.title).not.toContain('35%');
    expect(d1.content).not.toContain('Hidden Dye Mill');
    expect(d1.content).not.toContain('BKCHCNBJ999');

    const repoSrc = readServerFile('mist/repository.ts');
    expect(repoSrc).toContain("command?.type==='platform.assistant.saveDraft'");
    expect(repoSrc).toContain("await this.authorize(db,prior,'orders:read')");
  });

  it('CV2-02: POST /platform/staff acquires email advisory lock (hashtextextended(email, 91)) after verifyPlatformAdminInTx', () => {
    const settingsSrc = readServerFile('platform/settings.ts');
    const lock1Idx = settingsSrc.indexOf('pg_advisory_xact_lock(190019, 2)');
    const verifyIdx = settingsSrc.indexOf('verifyPlatformAdminInTx(tx, actor, actor.rawToken)', lock1Idx);
    const emailLockIdx = settingsSrc.indexOf('pg_advisory_xact_lock(hashtextextended(${email}, 91))', verifyIdx);
    const findFirstIdx = settingsSrc.indexOf('tx.userAccount.findFirst', emailLockIdx);
    expect(lock1Idx).toBeGreaterThan(-1);
    expect(verifyIdx).toBeGreaterThan(lock1Idx);
    expect(emailLockIdx).toBeGreaterThan(verifyIdx);
    expect(findFirstIdx).toBeGreaterThan(emailLockIdx);
  });

  it('CV2-03: protects non-internal shipment delivery/POD and credit-note review attachments under !relations:read while exempting internal shipments and preserving module-scoped order/claim files', () => {
    const state = createEmptyMistState();
    state.files = [
      { id: 'f-shp-ext', name: 'ext-bl.pdf', size: 102, mime: 'application/pdf', uploadedBy: 'ops', uploadedAt: '2027-01-01T00:00:00Z' } as any,
      { id: 'f-shp-pod', name: 'ext-pod.pdf', size: 103, mime: 'application/pdf', uploadedBy: 'ops', uploadedAt: '2027-01-01T00:00:00Z' } as any,
      { id: 'f-shp-rev', name: 'ext-rev-pod.pdf', size: 104, mime: 'application/pdf', uploadedBy: 'ops', uploadedAt: '2027-01-01T00:00:00Z' } as any,
      { id: 'f-shp-int', name: 'int-pod.pdf', size: 105, mime: 'application/pdf', uploadedBy: 'ops', uploadedAt: '2027-01-01T00:00:00Z' } as any,
      { id: 'f-cr-rev', name: 'cn-review.pdf', size: 108, mime: 'application/pdf', uploadedBy: 'qa', uploadedAt: '2027-01-01T00:00:00Z' } as any,
      { id: 'f-cr-int', name: 'int-cn-review.pdf', size: 109, mime: 'application/pdf', uploadedBy: 'qa', uploadedAt: '2027-01-01T00:00:00Z' } as any,
    ];
    state.orders = [
      { id: 'o-ext', code: 'SO-EXT', customerId: 'c1', customer: 'Buyer', ownerId: 'sales', lines: 1, total: 500, currency: 'USD', due: '2027-02-01', type: 'garment', checklist: [], handoffAt: null, createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z' } as any,
      { id: 'o-int', code: 'SO-INT', customerId: '', customer: 'Internal', ownerId: 'sales', lines: 1, total: 500, currency: 'CNY', due: '2027-02-01', type: 'fabric', governance: { contract: { kind: 'internal' } }, checklist: [], handoffAt: null, createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z' } as any,
    ];
    state.fulfillment.shipments = [
      {
        id: 'sh-ext', code: 'SHP-1', lines: [{ orderId: 'o-ext', lineId: 'l1', qty: 10 }],
        fileIds: ['f-shp-ext'],
        delivered: { at: '2027-01-02', fileIds: ['f-shp-pod'] },
        reversedDeliveries: [{ at: '2027-01-01', fileIds: ['f-shp-rev'] }],
      } as any,
      {
        id: 'sh-int', code: 'SHP-2', lines: [{ orderId: 'o-int', lineId: 'l2', qty: 10 }],
        fileIds: ['f-shp-int'],
      } as any,
    ];
    state.platform.credits = [
      {
        id: 'cr-ext', code: 'CN-1', customerId: 'c1',
        sourceVersions: [{ id: 'sv1', orderId: 'o-ext', lines: [{ reviewFileIds: ['f-cr-rev'] }] }],
        printVersions: [],
      } as any,
      {
        id: 'cr-int', code: 'CN-2', customerId: '',
        sourceVersions: [{ id: 'sv2', orderId: 'o-int', lines: [{ reviewFileIds: ['f-cr-int'] }] }],
        printVersions: [],
      } as any,
    ];

    const opIds = customerOperationalAttachmentFileIds(state);
    expect([...opIds].sort()).toEqual(['f-cr-rev', 'f-shp-ext', 'f-shp-pod', 'f-shp-rev']);
    const sensitiveIds = sensitiveOriginalFileIds(state);
    for (const fid of opIds) expect(sensitiveIds.has(fid)).toBe(true);
    expect(opIds.has('f-shp-int')).toBe(false);
    expect(opIds.has('f-cr-int')).toBe(false);

    const noRelActor = mkActor(['orders:read', 'shipments:read', 'aftersales:read']);
    for (const fid of opIds) {
      expect(canReadFile(state, noRelActor, fid, createEmptyMistState)).toBe(false);
    }
    expect(canReadFile(state, noRelActor, 'f-shp-int', createEmptyMistState)).toBe(true);
    expect(canReadFile(state, noRelActor, 'f-cr-int', createEmptyMistState)).toBe(true);

    const projected = projectState(state, noRelActor, createEmptyMistState).state;
    const shExt = projected.fulfillment.shipments.find(s => s.id === 'sh-ext')!;
    expect(shExt.fileIds).toEqual([]);
    expect(shExt.delivered?.fileIds).toEqual([]);
    expect(shExt.reversedDeliveries?.[0]?.fileIds).toEqual([]);
    const crExt = projected.platform.credits.find(c => c.id === 'cr-ext') as any;
    expect(crExt.sourceVersions[0].lines[0].reviewFileIds).toEqual([]);
  });

  it('CV2-04: redacts letterOfCredits and partialLettersOfCredit free text, banks, amendments, and presentations in access & agentRead', () => {
    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Nordic Buyer AB', owner: 'sales', creditLimit: 0, contacts: [] } as any];
    state.market.suppliers = [{ id: 's1', code: 'S1', name: 'Silk Mill Co', type: '面料厂', status: 'active', contacts: [] } as any];
    const lc: any = {
      id: 'lc-1', code: 'LC-001', lcNo: 'LC999', customerId: 'c1', customer: 'Nordic Buyer AB', orderIds: ['o1'],
      issuingBank: 'Nordic Buyer AB Bank SWIFT NDEASESS',
      advisingBank: 'Silk Mill Co Advising SWIFT ICBCUS33',
      confirmed: false, availableBy: 'sight', usanceDays: 0, currency: 'USD', amount: 50000, tolerancePct: 5,
      issueDate: '2027-01-01', latestShipmentDate: '2027-02-01', expiryDate: '2027-02-20',
      expiryPlace: 'Nordic Buyer AB HQ',
      presentationDays: 21, partialShipment: false, transhipment: false,
      documentsRequired: 'Invoice for Nordic Buyer AB from Silk Mill Co SWIFT BKCHCNBJ110',
      note: 'Secret note for Nordic Buyer AB',
      fileIds: ['f1'],
      cancelled: { date: '2027-01-10', reason: 'Cancelled by Nordic Buyer AB', at: '2027-01-10T00:00:00Z', actor: 'ops' },
      amendments: [{ no: 1, date: '2027-01-05', note: 'Amend for Silk Mill Co', changes: [{ field: 'documentsRequired', label: '单据要求', from: 'Nordic Buyer AB old', to: 'Silk Mill Co new SWIFT CITIUS33' }], at: '2027-01-05T00:00:00Z', actor: 'ops' }],
      presentations: [{
        id: 'p1', no: 1, shipmentId: 'sh1', shipmentCode: 'SHP-1', shipmentDate: '2027-01-15', presentedAt: '2027-01-16', deadline: '2027-02-05', amount: 50000,
        documents: 'BL naming Nordic Buyer AB',
        autoDiscrepancies: [],
        discrepancies: 'Silk Mill Co weight mismatch',
        result: 'discrepant',
        resultNote: 'Nordic Buyer AB flagged SWIFT HSBCGB2L',
        discrepancyAction: { kind: 'waiverRequested', date: '2027-01-17', at: '2027-01-17T00:00:00Z', actor: 'ops', note: 'Ask Nordic Buyer AB waiver' },
        history: [{ at: '2027-01-16T00:00:00Z', actor: 'ops', result: 'discrepant', date: '2027-01-16', note: 'Silk Mill Co issue' }],
        createdAt: '2027-01-16T00:00:00Z', actor: 'ops',
      }],
      createdAt: '2027-01-01T00:00:00Z', actor: 'ops',
    };
    state.letterOfCredits = [lc];
    state.partialLettersOfCredit = [structuredClone(lc)];

    const restricted = mkActor(['customs:read']);
    const proj = projectState(state, restricted, createEmptyMistState).state;
    for (const serialized of [JSON.stringify(proj.letterOfCredits), JSON.stringify(proj.partialLettersOfCredit)]) {
      expect(serialized).not.toContain('Nordic Buyer AB');
      expect(serialized).not.toContain('Silk Mill Co');
      expect(serialized).not.toContain('NDEASESS');
      expect(serialized).not.toContain('ICBCUS33');
      expect(serialized).not.toContain('BKCHCNBJ110');
      expect(serialized).not.toContain('CITIUS33');
      expect(serialized).not.toContain('HSBCGB2L');
    }

    const agentLc = agentGet(state, mkActor(['customs:read'], { actorKind: 'agent' }), 'letter_of_credit', 'lc-1');
    const agentStr = JSON.stringify(agentLc.data);
    expect(agentStr).not.toContain('Nordic Buyer AB');
    expect(agentStr).not.toContain('Silk Mill Co');
    expect(agentStr).not.toContain('NDEASESS');
    expect(agentStr).not.toContain('HSBCGB2L');
  });

  it('CV2-05: redacts fxRecords, payments[].ref, orderCosts.expenses[].ref, bankAccounts, and agentRead:rebate_claim', () => {
    const state = createEmptyMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Crown Retail', owner: 'sales', creditLimit: 0, contacts: [] } as any];
    state.market.suppliers = [{ id: 's1', code: 'S1', name: 'Delta Weaving', type: '面料厂', status: 'active', contacts: [] } as any];
    state.bankAccounts = [{
      id: 'ba-1', code: 'BA-1', name: 'Crown Retail Escrow SWIFT BKCHCNBJ300', bankName: 'BOC',
      accountNo: '6222000012345678', swift: 'BKCHCNBJ300', currency: 'USD', openingDate: '2027-01-01', openingBalance: 0,
      createdAt: '2027-01-01T00:00:00Z', actor: 'fin',
      closed: { date: '2027-01-02', at: '2027-01-02T00:00:00Z', actor: 'fin', reason: 'Closed after Delta Weaving settlement' },
    } as any];
    state.fxRecords = [{
      id: 'fx-1', code: 'FX-1', kind: 'settlement', date: '2027-01-02',
      bankName: 'Delta Weaving Bank SWIFT ICBCUS33', currency: 'USD', amount: 1000, localCurrency: 'CNY', localAmount: 7200, rate: '7.2',
      ref: 'Crown Retail Wire 6222000012345678', note: 'For Delta Weaving',
      createdAt: '2027-01-02T00:00:00Z', actor: 'fin',
      reversed: { at: '2027-01-02T01:00:00Z', actor: 'fin', reason: 'Crown Retail reversal' },
    } as any];
    state.payments = [{
      id: 'pv-1', code: 'PV-1', date: '2027-01-02', payee: 'Delta Weaving', amount: 500, currency: 'USD',
      ref: 'Delta Weaving / Crown Retail INV-99',
    } as any];
    state.orderCosts = {
      expenses: [{
        id: 'exp-1', code: 'EXP-1', category: 'freight', vendor: 'Delta Weaving', ref: 'Delta Weaving AWB for Crown Retail',
        date: '2027-01-02', currency: 'USD', amount: 200, note: 'Crown Retail airfreight', scope: 'orders', basis: 'amount', shares: [],
        createdAt: '2027-01-02T00:00:00Z', createdBy: 'ops', createdById: 'ops',
      } as any],
    };
    state.exportRebate = {
      rates: [],
      claims: [{
        id: 'rb-1', code: 'RB-1', customsId: 'cu1', customsCode: 'CD-1', declarationNo: 'D1', shipmentId: 'sh1', shipmentCode: 'SHP-1',
        orderIds: ['o1'], hsCode: '5208', exportDate: '2027-01-01', rateId: 'r1', rate: '13',
        lines: [{ billId: 'b1', billCode: 'PB-1', supplier: 'Delta Weaving', taxable: 10000, rebate: 1300 } as any],
        taxable: 10000, expected: 1300, filedAt: '2027-01-02', batchRef: 'B1', fileIds: ['f-rb-1'],
        note: 'Delta Weaving VAT pack for Crown Retail', state: 'filed',
        receipts: [{ id: 'rr1', receiptId: 'rc1', amount: 1300, reversed: { at: '2027-01-02', actor: 'fin', reason: 'Delta Weaving credit' } } as any],
        settled: { at: '2027-01-02', actor: 'fin', reason: 'Settled with Delta Weaving' },
        withdrawn: { at: '2027-01-02', actor: 'fin', reason: 'Withdrawn per Delta Weaving' },
        createdAt: '2027-01-02T00:00:00Z', actor: 'fin',
      } as any],
    };

    const agentFin = mkActor(['invoices:read', 'vouchers:read', 'vouchers:write', 'orders:read', 'sensitive:cost', 'tax:read', 'sensitive:tax_base'], { actorKind: 'agent' });
    const proj = projectState(state, agentFin, createEmptyMistState).state;
    const fxStr = JSON.stringify(proj.fxRecords);
    expect(fxStr).not.toContain('Crown Retail');
    expect(fxStr).not.toContain('Delta Weaving');
    expect(fxStr).not.toContain('6222000012345678');
    expect(fxStr).not.toContain('ICBCUS33');
    expect(proj.payments[0].ref).not.toContain('Delta Weaving');
    expect(proj.payments[0].ref).not.toContain('Crown Retail');
    expect(proj.orderCosts.expenses[0].ref).not.toContain('Delta Weaving');
    expect(proj.orderCosts.expenses[0].ref).not.toContain('Crown Retail');
    const ba = proj.bankAccounts[0] as any;
    expect(ba.swift).toBe('');
    expect(ba.name).not.toContain('Crown Retail');
    expect(ba.name).not.toContain('BKCHCNBJ300');
    expect(ba.closed.reason).not.toContain('Delta Weaving');

    const agentFx = agentGet(state, agentFin, 'fx_record', 'fx-1');
    expect(JSON.stringify(agentFx.data)).not.toContain('Crown Retail');
    expect(JSON.stringify(agentFx.data)).not.toContain('Delta Weaving');
    expect(JSON.stringify(agentFx.data)).not.toContain('ICBCUS33');

    const agentBa = agentGet(state, agentFin, 'bank_account', 'ba-1').data as any;
    expect(agentBa.swift).toBe('');
    expect(agentBa.name).not.toContain('Crown Retail');
    expect(agentBa.closed.reason).not.toContain('Delta Weaving');

    const agentRb = agentGet(state, agentFin, 'rebate_claim', 'rb-1').data as any;
    expect(agentRb.fileIds).toEqual([]);
    expect(agentRb.note).not.toContain('Delta Weaving');
    expect(agentRb.note).not.toContain('Crown Retail');
    expect(agentRb.settled.reason).not.toContain('Delta Weaving');
    expect(agentRb.withdrawn.reason).not.toContain('Delta Weaving');
    expect(agentRb.receipts[0].reversed.reason).not.toContain('Delta Weaving');
  });

  it('CV2-06: scopes raw SQL Department/Team/UserAccount locks to companyId across org/team/account services', async () => {
    const rawSql: string[] = [];
    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ? ');
        rawSql.push(sql);
        if (sql.includes('"Company"')) return [{ id: '00000000-0000-0000-0000-000000000001', status: 'active' }];
        return [{ id: 'row-1' }];
      }),
      team: { findUnique: vi.fn(async () => ({ id: 't1', departmentId: 'd1', status: 'active', deletedAt: null, department: { id: 'd1', status: 'active', parentId: 'root', companyId: '00000000-0000-0000-0000-000000000001' } })) },
      userAccount: { findFirst: vi.fn(async () => ({ id: 'u2', status: 'active', deletedAt: null, passwordHash: 'h', metadata: {} })) },
      employeeProfile: { findMany: vi.fn(async () => []) },
      teamMember: {
        findMany: vi.fn(async () => []),
        upsert: vi.fn(async () => ({ id: 'tm1', teamId: 't1', userId: 'u2', role: 'member' })),
      },
    };
    const prisma: any = { $transaction: async (fn: any) => fn(tx) };
    await runWithCompanyContext('00000000-0000-0000-0000-000000000001', () =>
      addExistingTeamMember(prisma, 't1', 'u2'),
    );
    const teamLock = rawSql.find(s => s.includes('FROM "Team"'))!;
    const userLock = rawSql.find(s => s.includes('FROM "UserAccount"'))!;
    expect(teamLock).toContain('"Department" WHERE "companyId"');
    expect(userLock).toContain('"CompanyMember" WHERE "companyId"');

    const orgSrc = readServerFile('hr/organizationService.ts');
    expect(orgSrc).toContain('WHERE "id" = ${input.parentId} AND "companyId" = ${companyId}::uuid FOR NO KEY UPDATE');
    expect(orgSrc).toContain('WHERE "id" = ${id} AND "companyId" = ${companyId}::uuid FOR NO KEY UPDATE');
    expect(orgSrc).toContain('AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${company}::uuid) FOR NO KEY UPDATE');

    const adminRouteSrc = readServerFile('admin/route.ts');
    expect(adminRouteSrc).toContain('WHERE id = ${id} AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${companyId}::uuid) FOR NO KEY UPDATE');
    expect(adminRouteSrc).toContain('WHERE id = ${id} AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${approvingCompanyId}::uuid) FOR NO KEY UPDATE');

    expect(readServerFile('admin/companyAccountAssignment.ts')).toContain('AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${input.companyId}::uuid) FOR NO KEY UPDATE');
    expect(readServerFile('admin/companyAccountLifecycle.ts')).toContain('AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${input.companyId}::uuid) FOR NO KEY UPDATE');
  });

  it('CV2-07: mistChangeKeys emits parent-entity keys for LC, shippingPlans, shipments, orderCosts.expenses, exportRebate.claims, and platform.claims', () => {
    const before: any = {
      letterOfCredits: [{ id: 'lc1', orderIds: ['o1'], presentations: [{ shipmentId: 'sh1', receiptIds: ['rc1'] }] }],
      fulfillment: {
        shippingPlans: [{ id: 'sp1', lines: [{ orderId: 'o1', lineId: 'l1' }] }],
        shipments: [{ id: 'sh1', shippingPlanId: 'sp1', lines: [{ orderId: 'o1', lineId: 'l1' }] }],
      },
      orderCosts: { expenses: [{ id: 'e1', shipmentId: 'sh1', payableBillId: 'pb1', shares: [{ orderId: 'o1' }] }] },
      exportRebate: { claims: [{ id: 'rb1', customsId: 'cu1', lines: [{ billId: 'pb1' }], receipts: [{ receiptId: 'rc2' }] }] },
      platform: {
        claims: [{ id: 'cl1', orderId: 'o1', invoiceId: 'inv1', coordination: { recoveries: [{ settlements: [{ receiptId: 'rc3' }] }] } }],
      },
    };
    const after: any = {
      letterOfCredits: [],
      fulfillment: { shippingPlans: [], shipments: [] },
      orderCosts: { expenses: [] },
      exportRebate: { claims: [] },
      platform: { claims: [] },
    };
    const keys = mistChangeKeys(before, after)!.map(k => k.join('/'));
    expect(keys).toContain('k:orders/i:o1');
    expect(keys).toContain('k:orderLines/i:l1');
    expect(keys).toContain('k:fulfillment/k:shippingPlans/i:sp1');
    expect(keys).toContain('k:fulfillment/k:shipments/i:sh1');
    expect(keys).toContain('k:payables/k:bills/i:pb1');
    expect(keys).toContain('k:invoices/i:inv1');
    expect(keys).toContain('k:receipts/i:rc1');
    expect(keys).toContain('k:receipts/i:rc2');
    expect(keys).toContain('k:receipts/i:rc3');
  });

  it('CV2-08: quoteCostAdvisor unconditionally masks unknown labeled bank accounts & SWIFT codes when !canReadBank while preserving company SWIFT', async () => {
    const state = createEmptyMistState();
    state.settings.companyProfile = { name: 'Our Co', bankAccount: '6222999988887777', swift: 'OURCOSWIFT1' } as any;
    state.market.quotations = [{
      id: 'q1', code: 'QT-1', customerId: 'c1', currency: 'USD', season: 'AW27', status: 'Draft', validUntil: '2027-03-01',
      deliveryTerms: 'FOB', paymentTerms: 'TT', total: '2000.00', deliveryEvidence: '', responseEvidence: '', approval: null, convertedOrderId: null,
      lines: [{ id: 'ql1', productId: '', sourceDevId: '', sourceVersionId: '', style: 'ST-1', name: 'Cotton Shirt', qty: '100', unit: '件', price: '20.00', cost: '', amount: '2000.00', specification: 'SWIFT UNKNUS33XXX 收款账号 6222111122223333 / SWIFT OURCOSWIFT1' }],
      note: 'Supplier SWIFT SUPPBK22',
      createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z', fileIds: [],
    } as any];

    let capturedUserPrompt = '';
    const complete = vi.fn(async (req: any) => {
      capturedUserPrompt = typeof req?.user === 'string' ? req.user : JSON.stringify(req);
      return JSON.stringify({
        summary: 'Checked line ST-1 against SWIFT UNKNUS33XXX and 收款账号 6222111122223333 with company SWIFT OURCOSWIFT1',
        risks: ['SWIFT SUPPBK22 unverified'],
        questions: [],
        evidenceIds: ['quote-line:q1:ql1'],
        strategy: null,
      });
    });

    const resp = await runQuoteCostAdvisor(
      {
        workspace: { id: 'ws1', ownerId: 'u-1', name: 'WS', revision: 1, state } as any,
        actor: mkActor(['ai:chat', 'quotations:read', 'quotations:write', 'pricing:read']),
        body: {
          quotationId: 'q1',
          lineId: 'ql1',
          expectedTarget: quotationCostingTarget(state.market.quotations[0], state.market.quotations[0].lines[0]),
          expectedRevision: 1,
          consent: true,
          input: {
            mode: 'breakdown',
            currency: 'USD',
            unit: '件',
            sourceSpecification: 'SWIFT UNKNUS33XXX',
            supplierId: '',
            supplierPrice: '',
            sourceDate: '2027-01-01',
            sourceValidUntil: '',
            sourceTerms: 'FOB',
            basis: 'SWIFT UNKNUS33XXX 银行账号 6222111122223333 / SWIFT OURCOSWIFT1',
            fileIds: [],
            components: [{ kind: 'cmt', description: 'CMT', quantity: '1', unit: '件', unitPrice: '12', lossPercent: '0', basis: 'SWIFT SUPPBK22', outsideSupplierPrice: false }],
            method: 'markup',
            targetPercent: '20',
            strategyBasis: 'baseline',
            proposedPrice: '20',
          },
        },
      },
      {
        providers: () => [{ id: 'test', model: 'test', baseUrl: 'https://invalid.test/v1', apiKey: 'not-a-real-key' }],
        complete,
      } as any,
    );

    expect(capturedUserPrompt).not.toContain('UNKNUS33XXX');
    expect(capturedUserPrompt).not.toContain('SUPPBK22');
    expect(capturedUserPrompt).not.toContain('6222111122223333');
    expect(capturedUserPrompt).toContain('OURCOSWIFT1');
    expect(resp.advice.summary).not.toContain('UNKNUS33XXX');
    expect(resp.advice.summary).not.toContain('6222111122223333');
    expect(resp.advice.risks[0]).not.toContain('SUPPBK22');
  });

  it('CV2-09: enforces 2000-line cap (503 ORDER_LINES_CAP_EXCEEDED) on orderQuantityProjection/WriteGuard and bounds relationServiceV2:get360View', async () => {
    const overflowLines = Array.from({ length: 2001 }, () => ({ quantity: '1', unit: '件' }));
    const mockDb: any = {
      order: { findUniqueOrThrow: vi.fn(async () => ({ quantity: null, unit: null })) },
      orderLine: { findMany: vi.fn(async () => overflowLines) },
      $queryRaw: vi.fn(async () => [{ id: 'o1', updatedAt: BigInt(1) }]),
    };

    await expect(readOrderQuantitySummary(mockDb, 'o1')).rejects.toMatchObject({ code: 'ORDER_LINES_CAP_EXCEEDED', statusCode: 503 });
    expect(mockDb.orderLine.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 2001 }));
    await expect(refreshOrderQuantityHeader(mockDb, 'o1')).rejects.toMatchObject({ code: 'ORDER_LINES_CAP_EXCEEDED', statusCode: 503 });
    await expect(guardOrderHeaderQuantity(mockDb, { id: 'o1', updatedAt: BigInt(1) }, { quantity: 10 }, '1')).rejects.toMatchObject({ code: 'ORDER_LINES_CAP_EXCEEDED', statusCode: 503 });

    const relSrc = readServerFile('relations/relationServiceV2.ts');
    expect(relSrc).toContain("contacts: { where: { deletedAt: null }, take: 500, orderBy: [{ isPrimary: 'desc' }, { id: 'asc' }] }");
    expect(relSrc).toContain("lines:{select:{quantity:true,unit:true,netValue:true}, orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }], take: 2001}");
  });

  it('CV2-10: bounds hr/route GET /teams, uses count/findFirst in hrService training methods, and adds deterministic { id } tie-breakers', async () => {
    const findFirstMock = vi.fn(async () => null);
    const countMock = vi.fn(async () => 2);
    const createMock = vi.fn(async ({ data }: any) => data);
    const tx: any = {
      $queryRaw: vi.fn(async () => [{ id: 'c1' }]),
      trainingCourse: {
        findUnique: vi.fn(async () => ({ id: 'c1', status: 'Planned', capacity: 5, deletedAt: null, startDate: '2027-01-01', endDate: '2027-01-05' })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      trainingEnrollment: {
        findFirst: findFirstMock,
        count: countMock,
        create: createMock,
      },
    };
    const prisma: any = {
      trainingCourse: tx.trainingCourse,
      $transaction: async (fn: any) => fn(tx),
    };
    const svc = createHrService(prisma);
    await svc.enrollTraining('c1', 'u1');
    expect(findFirstMock).toHaveBeenCalledWith(expect.objectContaining({ where: { courseId: 'c1', userId: 'u1' } }));
    expect(countMock).toHaveBeenCalledWith(expect.objectContaining({ where: { courseId: 'c1', status: { in: ['Enrolled', 'Completed'] } } }));
    expect(tx.trainingCourse.findUnique).not.toHaveBeenCalledWith(expect.objectContaining({ include: { enrollments: true } }));

    await expect(svc.updateTrainingCourse('c1', { capacity: 1 })).rejects.toThrow('不能小于当前已报名人数');

    const hrRouteSrc = readServerFile('hr/route.ts');
    expect(hrRouteSrc).toContain('HR_TEAM_MEMBER_CAP_EXCEEDED');
    expect(hrRouteSrc).toContain('for (let i = 0; i < activeMemberUserIds.length; i += 200)');
    expect(readServerFile('orders/orderLifecycleService.ts')).toContain("orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }]");
    expect(readServerFile('orders/orderMainApprovalService.ts')).toContain("orderBy: [{ userId: 'asc' }, { id: 'asc' }]");
    expect(readServerFile('sequence/sequenceService.ts')).toContain("orderBy: [{ voidedAt: 'desc' }, { id: 'desc' }]");
    expect(readServerFile('sequence/sequenceService.ts')).toContain('SEQUENCE_VOID_COUNT_CAP_EXCEEDED');
    expect(readServerFile('approvals/approvalCreateService.ts')).toContain("orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]");
  });

  it('Wave CW2 Part A polish (A-1..A-7): seals credit reviewFileIds, order_expense/bankName/rebate_claim bank masking, LC/FX events, advisor history specs, changeKeys, and 360 lines cap', () => {
    // A-1: credits reviewFileIds & printVersions sourceLines reviewFileIds protected under !relations:read
    const state = createEmptyMistState();
    state.files = [
      { id: 'f-cr-rev', name: 'cr-rev.pdf', size: 204, mime: 'application/pdf', uploadedBy: 's', uploadedAt: '2027-01-01T00:00:00Z' } as any,
      { id: 'f-cr-pv-rev', name: 'cr-pv-rev.pdf', size: 205, mime: 'application/pdf', uploadedBy: 's', uploadedAt: '2027-01-01T00:00:00Z' } as any,
    ];
    state.customers = [{ id: 'c1', code: 'C1', name: 'Nordic Retail', owner: 'sales', creditLimit: 0, contacts: [] } as any];
    state.orders = [{
      id: 'o1', code: 'SO-1', customerId: 'c1', customer: 'Nordic Retail', ownerId: 'sales', lines: 1, total: 100, currency: 'USD', due: '2027-02-01', type: 'garment',
      checklist: [], handoffAt: null, createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z',
    } as any];
    state.platform.credits = [{
      id: 'cr1', code: 'CN-1', customerId: 'c1',
      sourceVersions: [{ id: 'sv1', orderId: 'o1', lines: [{ reviewFileIds: ['f-cr-rev'] }] }],
      printVersions: [{ id: 'pv1', version: 1, snapshot: { sourceLines: [{ reviewFileIds: ['f-cr-pv-rev'] }] } }],
    } as any];

    const opIds = customerOperationalAttachmentFileIds(state);
    expect([...opIds].sort()).toEqual(['f-cr-pv-rev', 'f-cr-rev']);
    const noRel = mkActor(['orders:read', 'aftersales:read']);
    for (const fid of ['f-cr-rev', 'f-cr-pv-rev']) {
      expect(canReadFile(state, noRel, fid, createEmptyMistState)).toBe(false);
    }

    // A-2, A-3, A-4: order_expense ref+SWIFT, bankName, rebate_claim batchRef+SWIFT, LC lcNo & events
    state.orderCosts = {
      expenses: [{ id: 'e1', code: 'EXP-1', category: 'freight', vendor: 'DHL', ref: 'SWIFT UNKNUS33 Nordic Retail', note: '收款账号 6222333344445555', date: '2027-01-02', currency: 'USD', amount: 100, scope: 'orders', basis: 'amount', shares: [], createdAt: '2027-01-02T00:00:00Z', createdBy: 'ops', createdById: 'ops' } as any],
    };
    state.bankAccounts = [{ id: 'b1', code: 'BA-1', name: 'Main', bankName: 'Nordic Retail Bank SWIFT BKCHCNBJ300', accountNo: '6222000012345678', currency: 'USD', openingDate: '2027-01-01', openingBalance: 0, createdAt: '2027-01-01T00:00:00Z', actor: 'fin' } as any];
    state.letterOfCredits = [{ id: 'lc1', code: 'LC-1', lcNo: 'LC-Nordic Retail-01', customerId: 'c1', customer: 'Nordic Retail', orderIds: ['o1'], issuingBank: 'Bank', advisingBank: '', confirmed: false, availableBy: 'sight', usanceDays: 0, currency: 'USD', amount: 1000, tolerancePct: 0, issueDate: '2027-01-01', latestShipmentDate: '2027-02-01', expiryDate: '2027-02-20', expiryPlace: '', presentationDays: 21, partialShipment: false, transhipment: false, documentsRequired: '', note: '', fileIds: [], amendments: [], presentations: [], createdAt: '2027-01-01T00:00:00Z', actor: 'ops' } as any];
    state.events = [
      { id: 'ev-lc', entityType: 'letterOfCredit', entityId: 'lc1', text: '登记信用证 Nordic Retail SWIFT UNKNUS33', actor: 'ops', at: '2027-01-02T00:00:00Z', fileIds: [] } as any,
      { id: 'ev-fx', entityType: 'fx', entityId: 'fx1', text: '锁汇 Nordic Retail 收款账号 6222333344445555', actor: 'fin', at: '2027-01-02T00:00:00Z', fileIds: [] } as any,
    ];
    const agentFull = mkActor(['invoices:read', 'vouchers:read', 'vouchers:write', 'customs:read', 'orders:read'], { actorKind: 'agent' });
    const expRead = agentGet(state, agentFull, 'order_expense', 'e1').data as any;
    expect(expRead.ref).not.toContain('UNKNUS33');
    expect(expRead.ref).not.toContain('Nordic Retail');
    expect(expRead.note).not.toContain('6222333344445555');
    const baRead = agentGet(state, agentFull, 'bank_account', 'b1').data as any;
    expect(baRead.bankName).not.toContain('Nordic Retail');
    expect(baRead.bankName).not.toContain('BKCHCNBJ300');
    const proj = projectState(state, agentFull, createEmptyMistState).state;
    expect(proj.letterOfCredits[0].lcNo).not.toContain('Nordic Retail');
    expect(proj.bankAccounts[0].bankName).not.toContain('Nordic Retail');
    expect(proj.events.find(e => e.id === 'ev-lc')?.text).not.toContain('Nordic Retail');
    expect(proj.events.find(e => e.id === 'ev-lc')?.text).not.toContain('UNKNUS33');
    expect(proj.events.find(e => e.id === 'ev-fx')?.text).not.toContain('6222333344445555');

    // A-6: mistChangeKeys emits shipment productionId/stockId, claim disposition links, rebate shipmentId/orderIds
    const ck = mistChangeKeys(
      {
        fulfillment: { shipments: [{ id: 'sh1', lines: [{ orderId: 'o1', lineId: 'l1', productionId: 'pr1', sources: [{ stockId: 'st1' }] }], warehouseIssues: [{ stockId: 'st2' }] }] },
        platform: { claims: [{ id: 'cl1', dispositions: [{ creditNoteId: 'cn1', goodsId: 'cg1', replacementOrderId: 'o2', sourceLineId: 'l2', sourceProductionId: 'pr2' }] }] },
        exportRebate: { claims: [{ id: 'rb1', shipmentId: 'sh2', orderIds: ['o3'] }] },
      },
      { fulfillment: { shipments: [] }, platform: { claims: [] }, exportRebate: { claims: [] } },
    )!.map(k => k.join('/'));
    for (const expectedKey of ['k:productions/i:pr1', 'k:fulfillment/k:stock/i:st1', 'k:fulfillment/k:stock/i:st2', 'k:platform/k:credits/i:cn1', 'k:platform/k:claimGoods/i:cg1', 'k:orders/i:o2', 'k:orderLines/i:l2', 'k:productions/i:pr2', 'k:fulfillment/k:shipments/i:sh2', 'k:orders/i:o3']) {
      expect(ck).toContain(expectedKey);
    }

    // A-5 & A-7 structural checks
    expect(readServerFile('mist/quoteCostAdvisor.ts')).toContain('specs: maskInputDeep(copy.specs)');
    expect(readServerFile('relations/relationServiceV2.ts')).toContain("code: 'ORDER_LINES_CAP_EXCEEDED'");
  });
});
