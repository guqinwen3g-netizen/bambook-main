import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as contract from '../shared/mistWorkspace';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { scopedTargetViolation, scopedWriteViolation, type MistDataScope } from '../shared/mistDataScopeCore';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { maskSensitiveCommandInput, projectState } from './access';
import { procurementDocumentFileIds, restrictedSensitiveFiles, sensitiveOriginalFileIds } from './filePrivacy';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';

const COMPANY_ID = '44444444-4444-4444-8444-444444444444';
const SCOPE_A: MistDataScope = { userIds: ['u-a'], teamIds: ['team-a'] };

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `an2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-20T08:00:00Z',
    actorId: 'u-a',
    actorName: 'Alice',
    members: [
      { id: 'u-a', name: 'Alice', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-b', name: 'Bob', active: true, groups: ['fabric', 'garment'] },
      { id: 'owner', name: 'Owner', active: true, groups: ['fabric', 'garment'] },
      { id: 'other', name: 'Other', active: true, groups: ['fabric', 'garment'] },
      { id: 'leader', name: 'Leader', active: true, groups: ['fabric', 'garment'] },
    ],
    ...overrides,
  };
}

function makeBaseState(): MistState {
  const ctx = baseCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-20T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.settings.companyProfile = {
    legalName: 'Northwind Textiles Ltd',
    englishName: 'Northwind Textiles Ltd',
    address: 'Suite 100',
    englishAddress: 'Suite 100',
    phone: '021-55550000',
    email: 'ops@example.com',
    taxId: '91310000000000000X',
    customsCode: '3100000001',
    bankName: 'Bank of Example',
    bankAccount: '6222021234567890888',
    swift: 'BKCHCNBJ300',
    defaultCurrency: 'USD',
  };
  state.customers.push(
    { id: 'cust-a', name: 'North Buyer', code: 'CA', country: 'SE', city: 'Stockholm', industry: 'Apparel', owner: 'Alice', ownerId: 'u-a', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
    { id: 'cust-b', name: 'South Buyer', code: 'CB', country: 'DE', city: 'Berlin', industry: 'Apparel', owner: 'Bob', ownerId: 'u-b', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
  );
  state.market.suppliers.push({
    id: 'sup-1', code: 'S1', name: 'Mill Alpha', type: '面料厂', country: 'CN', address: 'Zone A',
    capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 20, status: 'active',
    contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
    bankAccounts: [{ id: 'sba-1', currency: 'CNY', bankName: 'ICBC', accountName: 'Mill Alpha Co', accountNo: '6222021234567890123', swift: 'ICBKCNBJ', isDefault: true, status: 'active', createdAt: ctx.now, updatedAt: ctx.now }],
  } as any);
  state.market.relations.push(
    { id: 'rel-cust-a', kind: 'customer', customerId: 'cust-a', partyId: 'cust-a', name: 'North Buyer', status: 'active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'rel-cust-b', kind: 'customer', customerId: 'cust-b', partyId: 'cust-b', name: 'South Buyer', status: 'active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'rel-sup-1', kind: 'supplier', supplierId: 'sup-1', partyId: 'sup-1', name: 'Mill Alpha', status: 'active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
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
    {
      id: 'ord-b', code: 'SO-B', customerId: 'cust-b', customer: 'South Buyer', type: 'fabric', season: 'AW26',
      currency: 'USD', amount: 10000, qty: 100, due: '2026-12-01', owner: 'Bob', ownerId: 'u-b',
      state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now,
      governance: {
        status: 'approved', contract: { kind: 'external' },
        approvedSnapshot: {
          orderId: 'ord-b', code: 'SO-B', type: 'fabric', customerId: 'cust-b', customer: 'South Buyer',
          season: 'AW26', currency: 'USD', due: '2026-12-01', contract: { kind: 'external' },
          lines: [{ id: 'line-b', name: 'Wool Twill', style: 'WT-B', img: 'fabric', qty: 100, unit: '米', price: 100 }],
        },
      },
    } as any,
  );
  state.orderLines.push(
    { id: 'line-a', orderId: 'ord-a', name: 'Wool Twill', style: 'WT-A', qty: 100, unit: '米', price: 100, img: 'fabric' } as any,
    { id: 'line-b', orderId: 'ord-b', name: 'Wool Twill', style: 'WT-B', qty: 100, unit: '米', price: 100, img: 'fabric' } as any,
  );
  state.invoices.push(
    { id: 'inv-a', code: 'INV-A', orderId: 'ord-a', customerId: 'cust-a', customer: 'North Buyer', amount: 10000, open: 10000, currency: 'USD', state: '待收', due: '2026-12-15', issuedAt: '2026-10-01', financeStatus: 'confirmed' } as any,
    { id: 'inv-b', code: 'INV-B', orderId: 'ord-b', customerId: 'cust-b', customer: 'South Buyer', amount: 10000, open: 10000, currency: 'USD', state: '待收', due: '2026-12-15', issuedAt: '2026-10-01', financeStatus: 'confirmed' } as any,
  );
  state.bankAccounts = [
    { id: 'ba-usd', code: 'BA-001', name: 'USD Main', bankName: 'BOC', accountNo: '622202999988887777', currency: 'USD', openingDate: '2026-01-01', openingBalance: 50000, createdAt: '2026-01-01T00:00:00Z', actor: 'Owner' } as any,
    { id: 'ba-cny', code: 'BA-002', name: 'CNY Main', bankName: 'BOC', accountNo: '622202111122223333', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 500000, createdAt: '2026-01-01T00:00:00Z', actor: 'Owner' } as any,
  ];
  return state;
}

describe('Wave AN2 — teamScope isolation, agent mail/bank ceilings, bankCharge & merged-purchase scope, HR demotion, ERP lifecycle & rebase guards', () => {
  it('AN2-01, AN2-02, AN2-03, AN2-18: projectState & filePrivacy enforce teamScope filtering, agent personal-mailbox ceiling, agent company bank ceiling, and QC chargeback file privacy', () => {
    const state = makeBaseState();
    state.files.push(
      { id: 'f-personal-mail', name: 'private-quote.pdf', mimeType: 'application/pdf', size: 1200, uploadedAt: '2026-10-20T08:00:00Z', uploadedBy: 'u-a', sha256: 'hash-pm-1' } as any,
      { id: 'f-qc-cb', name: 'factory-deduction-agreement.pdf', mimeType: 'application/pdf', size: 2400, uploadedAt: '2026-10-20T08:00:00Z', uploadedBy: 'u-a', sha256: 'hash-cb-1' } as any,
    );
    state.teamScopes = [{
      teamId: 'team-c', teamName: '服装组 C', conditions: [],
      picks: [{ kind: 'order', id: 'ord-a' }, { kind: 'order', id: 'ord-b' }],
      exclusions: [{ kind: 'order', id: 'ord-b' }],
      updatedAt: '2026-10-20T08:00:00Z', updatedById: 'owner', updatedBy: 'Owner', history: [],
    }];
    state.email.accounts.push({
      id: 'acc-p-1', kind: 'personal', ownerId: 'u-a', email: 'alice@example.com', name: 'Alice Mail',
      provider: 'imap', status: 'connected', createdAt: '2026-10-01T00:00:00Z',
    } as any);
    state.email.messages.push({
      id: 'msg-p-1', accountId: 'acc-p-1', folder: 'inbox',
      from: 'buyer@secret.example', to: ['alice@example.com'], cc: ['boss@secret.example'],
      subject: '收款账号 6222021234567890888 SWIFT: BKCHCNBJ300',
      snippet: '采购单价 22 CNY，毛利率 35%，收款账号 6222021234567890888',
      body: '采购单价 22 CNY，毛利率 35%，退税额 1200 CNY，银行账号 6222021234567890888，SWIFT: BKCHCNBJ300',
      receivedAt: '2026-10-20T07:00:00Z', unread: true, starred: false, links: [],
      attachments: [{ id: 'att-1', name: 'private-quote.pdf', mimeType: 'application/pdf', size: 1200, fileId: 'f-personal-mail' }],
      extracted: [{ label: '单价', value: '采购单价 22 CNY' }],
      analysis: { id: 'an-1', summary: '银行账号 6222021234567890888', sourceHash: 'sh-1' },
    } as any);
    state.fulfillment.qcTasks.push({
      id: 'qc-cb-1', code: 'QC-001', source: { kind: 'orderLine', orderId: 'ord-a', lineId: 'line-a' },
      domain: 'fabric', kind: 'production', factory: 'Mill Alpha', location: 'Zone A', contact: '', due: '2026-10-22',
      requestedBy: 'Alice', requesterId: 'u-a', assignee: 'QC', state: 'blocked', reportIds: ['rep-1'], createdAt: '2026-10-19T00:00:00Z',
      dispositions: [{
        id: 'disp-cb-1', kind: 'chargeback', reportId: 'rep-1', note: 'Deduction $450', fileIds: ['f-qc-cb'],
        requesterId: 'u-a', requester: 'Alice', at: '2026-10-20T00:00:00Z', purchaseId: 'po-1', purchaseCode: 'PO-1', amount: 450, currency: 'USD', status: 'open',
      }],
    } as any);
    state.agentProposals = [{
      id: 'prop-settings-1', ownerId: 'u-a', summary: '更新公司收款资料', status: 'pending', createdAt: '2026-10-20T08:00:00Z',
      command: { type: 'settings.update', payload: { companyProfile: { bankAccount: '6222021234567890888', swift: 'BKCHCNBJ300' } } },
    } as any];

    // AN2-01: scoped hr:write user gets filtered teamScopes picks/exclusions
    const scopedHr: any = { ...testActor('u-a'), companyId: COMPANY_ID, permissions: ['hr:write', 'orders:read'] };
    const scopedProj = projectState(state, scopedHr, () => createMistState(baseCtx(), 'empty'), undefined, SCOPE_A).state;
    expect(scopedProj.teamScopes?.[0].picks).toEqual([{ kind: 'order', id: 'ord-a' }]);
    expect(scopedProj.teamScopes?.[0].exclusions).toEqual([]);

    // AN2-02 + AN2-03: agent actor gets personal mailbox bank/SWIFT & sensitive scopes masked AND company bankAccounts/companyProfile/proposal masked
    const humanOwner: any = { ...testActor('u-a'), companyId: COMPANY_ID, permissions: ['*'] };
    const agentOwner: any = { ...humanOwner, actorKind: 'agent' };
    const humanRestricted: any = { ...testActor('u-a'), roles: [], companyId: COMPANY_ID, permissions: ['emails:read', 'orders:read'] };
    const agentRestricted: any = { ...humanRestricted, actorKind: 'agent' };
    const humanView = projectState(state, humanOwner, () => createMistState(baseCtx(), 'empty')).state;
    const agentView = projectState(state, agentOwner, () => createMistState(baseCtx(), 'empty')).state;
    const humanRestrictedView = projectState(state, humanRestricted, () => createMistState(baseCtx(), 'empty')).state;
    const agentRestrictedView = projectState(state, agentRestricted, () => createMistState(baseCtx(), 'empty')).state;

    expect(humanView.email.messages[0].subject).toContain('6222021234567890888');
    expect(humanView.email.messages[0].body).toContain('BKCHCNBJ300');
    expect(humanView.bankAccounts?.[0].accountNo).toBe('622202999988887777');
    expect(humanView.settings.companyProfile?.swift).toBe('BKCHCNBJ300');
    expect(humanRestrictedView.email.messages[0].body).toContain('采购单价 22 CNY');

    expect(agentView.email.messages[0].subject).not.toContain('6222021234567890888');
    expect(agentView.email.messages[0].subject).not.toContain('BKCHCNBJ300');
    expect(agentView.email.messages[0].body).not.toContain('6222021234567890888');
    expect(agentView.email.messages[0].body).not.toContain('BKCHCNBJ300');
    expect(agentView.files.some(f => f.id === 'f-personal-mail')).toBe(false);
    expect(agentRestrictedView.email.messages[0].body).not.toContain('采购单价 22 CNY');
    expect(agentRestrictedView.email.messages[0].body).not.toContain('毛利率 35%');
    expect(agentRestrictedView.email.messages[0].body).not.toContain('退税额 1200 CNY');
    expect(agentView.bankAccounts?.[0].accountNo).toBe('****7777');
    expect(agentView.settings.companyProfile?.bankAccount).toBe('****0888');
    expect(agentView.settings.companyProfile?.swift).toBe('');
    const maskedProposalCmd = agentView.agentProposals?.[0].command as any;
    expect(maskedProposalCmd.payload.companyProfile.bankAccount).toBe('****0888');
    expect(maskedProposalCmd.payload.companyProfile.swift).toBeFalsy();
    const maskedDirect = maskSensitiveCommandInput(agentOwner, 'settings.update', { companyProfile: { bankAccount: '6222021234567890888', swift: 'BKCHCNBJ300' } }) as any;
    expect(maskedDirect.companyProfile.bankAccount).toBe('****0888');
    expect(maskedDirect.companyProfile.swift).toBeFalsy();

    // AN2-02 filePrivacy: agent denied owner's personal mail attachment; human owner allowed
    expect(restrictedSensitiveFiles(state, agentOwner).has('f-personal-mail')).toBe(true);
    expect(restrictedSensitiveFiles(state, humanOwner).has('f-personal-mail')).toBe(false);

    // AN2-18 filePrivacy: QC chargeback attachment protected under procurementDocumentFileIds
    expect(procurementDocumentFileIds(state).has('f-qc-cb')).toBe(true);
    expect(sensitiveOriginalFileIds(state).has('f-qc-cb')).toBe(true);
    const qcViewer: any = { ...testActor('u-b'), roles: [], companyId: COMPANY_ID, permissions: ['qc:read', 'orders:read'] };
    const procWriter: any = { ...testActor('u-b'), roles: [], companyId: COMPANY_ID, permissions: ['qc:read', 'procurement:write', 'suppliers:read'] };
    expect(restrictedSensitiveFiles(state, qcViewer).has('f-qc-cb')).toBe(true);
    expect(restrictedSensitiveFiles(state, procWriter).has('f-qc-cb')).toBe(false);
  });

  it('AN2-01, AN2-09, AN2-10: scopedTargetViolation & scopedWriteViolation block teamScope exclusions, partialReceipt bankCharge, and all 11 merged-purchase payable commands', () => {
    const state = makeBaseState();

    // AN2-01: teamScope.save exclusions containing foreign order blocked
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'teamScope.save',
      payload: { teamId: 'team-c', conditions: [], picks: [], exclusions: [{ kind: 'order', id: 'ord-b' }] },
    })).toEqual({ path: 'orders', id: 'ord-b' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'teamScope.save',
      payload: { teamId: 'team-c', conditions: [], picks: [{ kind: 'order', id: 'ord-a' }], exclusions: [] },
    })).toBeNull();

    // AN2-09: bankCharge / bankCharge.reverse on partialReceipt blocked; own full receipt allowed
    state.receipts.push(
      { id: 'rc-shared', code: 'RC-SH', date: '2026-10-10', payer: 'Shared', amount: 2000, remaining: 0, currency: 'USD', ref: 'SECRET-WIRE-REF', state: 'matched' } as any,
      { id: 'rc-own', code: 'RC-OWN', date: '2026-10-10', payer: 'North Buyer', amount: 1000, remaining: 0, currency: 'USD', ref: 'OWN-WIRE', state: 'matched' } as any,
    );
    state.allocations.push(
      { id: 'al-1', receiptId: 'rc-shared', invoiceId: 'inv-a', amount: 1000, currency: 'USD', createdAt: '2026-10-10T00:00:00Z', actor: 'Owner' },
      { id: 'al-2', receiptId: 'rc-shared', invoiceId: 'inv-b', amount: 1000, currency: 'USD', createdAt: '2026-10-10T00:00:00Z', actor: 'Owner' },
      { id: 'al-3', receiptId: 'rc-own', invoiceId: 'inv-a', amount: 1000, currency: 'USD', createdAt: '2026-10-10T00:00:00Z', actor: 'Owner' },
    );
    state.invoices[0].bankCharges = [{ id: 'bc-sh', receiptId: 'rc-shared', amount: 20, currency: 'USD', reason: 'bank fee', at: '2026-10-11T00:00:00Z', actor: 'Owner' }];
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'finance.receivable.bankCharge',
      payload: { invoiceId: 'inv-a', receiptId: 'rc-shared', amount: 15, reason: 'fee' },
    })).toEqual({ path: 'receipts', id: 'rc-shared' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'finance.receivable.bankCharge.reverse',
      payload: { invoiceId: 'inv-a', chargeId: 'bc-sh', reason: 'undo' },
    })).toEqual({ path: 'receipts', id: 'rc-shared' });
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'finance.receivable.bankCharge',
      payload: { invoiceId: 'inv-a', receiptId: 'rc-own', amount: 15, reason: 'fee' },
    })).toBeNull();
    const afterBankCharge = structuredClone(state);
    afterBankCharge.invoices[0].bankCharges!.push({ id: 'bc-sh-2', receiptId: 'rc-shared', amount: 10, currency: 'USD', reason: 'fee2', at: '2026-10-12T00:00:00Z', actor: 'Alice' });
    expect(scopedWriteViolation(state, afterBankCharge, SCOPE_A)).toEqual({ path: 'invoices', id: 'inv-a' });

    // AN2-10: merged purchase group [po-a (ord-a), po-b (ord-b)] blocks all 11 payable commands + scopedWriteViolation
    state.fulfillment.purchases.push(
      { id: 'po-a', groupId: 'grp-mix', code: 'PO-A', orderId: 'ord-a', lineId: 'line-a', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', quantity: 100, price: 50, received: 0, state: 'approved', due: '2026-11-15', createdAt: '2026-10-01T00:00:00Z' } as any,
      { id: 'po-b', groupId: 'grp-mix', code: 'PO-B', orderId: 'ord-b', lineId: 'line-b', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', quantity: 100, price: 50, received: 0, state: 'approved', due: '2026-11-15', createdAt: '2026-10-01T00:00:00Z' } as any,
      { id: 'po-solo', code: 'PO-SOLO', orderId: 'ord-a', lineId: 'line-a', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', quantity: 50, price: 50, received: 0, state: 'approved', due: '2026-11-15', createdAt: '2026-10-01T00:00:00Z' } as any,
    );
    state.payables!.plans.push(
      { id: 'pl-mix', code: 'PPL-1', stage: 'prepayment', purchaseId: 'po-a', purchaseCode: 'PO-A', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', amount: 1000, state: 'active', trigger: 't', basis: 'b', due: '2026-11-01', registeredAt: '2026-10-05T00:00:00Z', registeredBy: 'Owner' } as any,
    );
    state.payables!.bills.push(
      { id: 'bill-mix', code: 'APB-1', supplierId: 'sup-1', supplier: 'Mill Alpha', invoiceNo: 'V1', amount: 1000, taxAmount: 0, currency: 'CNY', invoiceDate: '2026-10-10', due: '2026-11-10', state: 'open', lines: [{ purchaseId: 'po-a', purchaseCode: 'PO-A', amount: 1000 }], fileIds: [], createdAt: '2026-10-10T00:00:00Z', actor: 'Owner' } as any,
      { id: 'bill-solo', code: 'APB-2', supplierId: 'sup-1', supplier: 'Mill Alpha', invoiceNo: 'V2', amount: 500, taxAmount: 0, currency: 'CNY', invoiceDate: '2026-10-10', due: '2026-11-10', state: 'open', lines: [{ purchaseId: 'po-solo', purchaseCode: 'PO-SOLO', amount: 500 }], fileIds: [], createdAt: '2026-10-10T00:00:00Z', actor: 'Owner' } as any,
    );
    state.payables!.deductions.push({ id: 'ded-mix', code: 'DED-1', billId: 'bill-mix', recoveryId: 'rec-a', amount: 100, currency: 'CNY', reference: 'R', at: '2026-10-12T00:00:00Z', actor: 'Owner' } as any);
    state.payables!.prepaymentMoves.push({ id: 'pm-mix', code: 'PM-1', kind: 'refund', purchaseId: 'po-a', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', amount: 200, date: '2026-10-12', reference: 'REF', at: '2026-10-12T00:00:00Z', actor: 'Owner' } as any);
    state.payables!.requests.push({ id: 'req-mix', code: 'PR-1', purpose: 'bill', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', amount: 1000, lines: [{ billId: 'bill-mix', amount: 1000 }], state: 'approved', requesterId: 'u-a', requester: 'Alice', submittedAt: '2026-10-12T00:00:00Z', reviewerIds: [], snapshot: [], paymentHistory: [], fileIds: [], reason: 'r' } as any);
    state.payables!.payments.push({ id: 'pay-mix', code: 'PAY-1', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', amount: 1000, date: '2026-10-12', reference: 'P1', purpose: 'bill', requestId: 'req-mix', fileIds: [], createdAt: '2026-10-12T00:00:00Z', actor: 'Owner' } as any);
    state.payables!.allocations.push({ id: 'pal-mix', supplierPaymentId: 'pay-mix', billId: 'bill-mix', amount: 1000, currency: 'CNY', at: '2026-10-12T00:00:00Z', actor: 'Owner' } as any);
    state.platform!.claims.push({
      id: 'clm-a', code: 'CLM-A', orderId: 'ord-a', invoiceId: 'inv-a', state: 'Processing', problem: 'p', fileIds: [], dispositions: [],
      coordination: { recoveries: [{ id: 'rec-a', supplierId: 'sup-1', amount: 200, currency: 'CNY', status: 'agreed', settlements: [] }] },
    } as any);

    const blockedPayableCmds = [
      { type: 'payable.bill.classify', payload: { id: 'bill-mix', invoiceType: 'vat-general', fileIds: [], reason: 'x' } },
      { type: 'payable.bill.void', payload: { id: 'bill-mix', reason: 'x' } },
      { type: 'payable.bill.link', payload: { id: 'bill-mix', links: [] } },
      { type: 'payable.deduction.register', payload: { billId: 'bill-mix', recoveryId: 'rec-a', amount: 50, reference: 'r' } },
      { type: 'payable.deduction.reverse', payload: { id: 'ded-mix', reason: 'x' } },
      { type: 'payable.prepayment.reverse', payload: { id: 'pm-mix', reason: 'x' } },
      { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: 'sup-1', currency: 'CNY', lines: [{ billId: 'bill-mix', amount: 100 }], reason: 'r' } },
      { type: 'payable.request.cancel', payload: { id: 'req-mix', reason: 'x' } },
      { type: 'payable.payment.register', payload: { requestId: 'req-mix', date: '2026-10-15', amount: 100, reference: 'r' } },
      { type: 'payable.payment.plan', payload: { supplierPaymentId: 'pay-mix', planId: 'pl-mix' } },
      { type: 'payable.payment.allocate', payload: { supplierPaymentId: 'pay-mix', allocations: [{ billId: 'bill-mix', amount: 100 }] } },
      { type: 'payable.payment.reverse', payload: { supplierPaymentId: 'pay-mix', reason: 'x' } },
      { type: 'payable.allocation.reverse', payload: { allocationId: 'pal-mix', reason: 'x' } },
    ];
    for (const cmd of blockedPayableCmds) {
      expect(scopedTargetViolation(state, SCOPE_A, cmd), cmd.type).not.toBeNull();
    }
    // Solo fully-owned bill remains allowed
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'payable.bill.void', payload: { id: 'bill-solo', reason: 'x' } })).toBeNull();

    // scopedWriteViolation also catches mutating bill-mix directly
    const afterBillMut = structuredClone(state);
    afterBillMut.payables!.bills[0].note = 'tampered';
    expect(scopedWriteViolation(state, afterBillMut, SCOPE_A)).toEqual({ path: 'payables.bills', id: 'bill-mix' });
  });

  it('AN2-11, AN2-12, AN2-16: purchase cancel guards internalDeliveries/open qcTasks & auto-rejects pending qcConcession; quotation decide blocks archived/held customer; documents.void blocks active/honoured L/C presentation', () => {
    // AN2-11
    const base11 = makeBaseState();
    base11.fulfillment.purchases.push({
      id: 'po-11', code: 'PO-11', orderId: 'ord-a', lineId: 'line-a', supplierId: 'sup-1', supplier: 'Mill Alpha',
      currency: 'USD', quantity: 100, price: 20, unit: '米', received: 0, state: 'approved', due: '2026-11-15', createdAt: '2026-10-01T00:00:00Z',
    } as any);
    base11.productions.push({
      id: 'prod-11', code: 'PR-11', orderId: 'ord-a', lineId: 'line-a', sourcePurchaseId: 'po-11',
      factory: 'Mill Alpha', qty: 100, pct: 0, col: 'cutting', due: '2026-11-15',
    } as any);
    const withDelivery = structuredClone(base11);
    (withDelivery.internalDeliveries ??= []).push({
      id: 'id-1', orderId: 'ord-a', lineId: 'line-a', productionId: 'prod-11', orderCode: 'SO-A',
      lineName: 'Wool Twill', style: 'WT-A', unit: '米', physicalKey: 'k', productionCode: 'PR-11',
      source: { kind: 'receipt', id: 'r1' }, quantity: 10, receiverId: 'u-a', receiver: 'Alice', intendedReceiver: 'Alice',
      location: 'WH', date: '2026-10-15', created: { at: '2026-10-15T00:00:00Z', actorId: 'u-a', actor: 'Alice', evidence: 'ok' },
      checks: [], returns: [],
    });
    expect(() => applyMistCommand(withDelivery, { type: 'payable.purchase.cancel', payload: { purchaseId: 'po-11', reason: '取消' } } as any, baseCtx())).toThrow(/内部交付/);

    const withOpenQc = structuredClone(base11);
    withOpenQc.fulfillment.qcTasks.push({
      id: 'qc-open', code: 'QC-OPEN', source: { kind: 'orderLine', orderId: 'ord-a', lineId: 'line-a', productionId: 'prod-11' },
      domain: 'fabric', kind: 'production', factory: 'Mill Alpha', location: 'Zone A', contact: '', due: '2026-10-25',
      requestedBy: 'Alice', assignee: '', state: 'working', reportIds: [], createdAt: '2026-10-18T00:00:00Z',
    } as any);
    expect(() => applyMistCommand(withOpenQc, { type: 'payable.purchase.cancel', payload: { purchaseId: 'po-11', reason: '取消' } } as any, baseCtx())).toThrow(/QC 任务/);

    const withConcession = structuredClone(base11);
    withConcession.fulfillment.qcTasks.push({
      id: 'qc-conc', code: 'QC-CONC', source: { kind: 'orderLine', orderId: 'ord-a', lineId: 'line-a', productionId: 'prod-11' },
      domain: 'fabric', kind: 'production', factory: 'Mill Alpha', location: 'Zone A', contact: '', due: '2026-10-25',
      requestedBy: 'Alice', assignee: 'QC', state: 'blocked', reportIds: ['rep-1'], createdAt: '2026-10-18T00:00:00Z',
      dispositions: [{
        id: 'disp-conc-1', kind: 'concession', reportId: 'rep-1', note: 'minor defect', fileIds: [],
        requesterId: 'u-a', requester: 'Alice', at: '2026-10-19T00:00:00Z', scope: 'all', customerEvidence: 'email', status: 'pending', reviewerIds: ['leader'],
      }],
    } as any);
    const cancelled = applyMistCommand(withConcession, { type: 'payable.purchase.cancel', payload: { purchaseId: 'po-11', reason: '客户撤单' } } as any, baseCtx()).state;
    expect(cancelled.productions.find(p => p.id === 'prod-11')?.closed).toBeTruthy();
    const updatedDisp = cancelled.fulfillment.qcTasks.find(t => t.id === 'qc-conc')?.dispositions?.[0];
    expect(updatedDisp?.status).toBe('rejected');
    expect(updatedDisp?.decision?.note).toContain('关联采购合同已取消');

    // AN2-12: market.quotation.decide blocks archived & held customers on approve, allows reject
    const base12 = makeBaseState();
    base12.market.quotations.push({
      id: 'qt-12', code: 'QT-12', customerId: 'cust-a', customer: 'North Buyer', currency: 'USD',
      status: 'Draft', validUntil: '2026-12-31', lines: [], fileIds: [], total: 1000, createdAt: '2026-10-15T00:00:00Z', updatedAt: '2026-10-15T00:00:00Z',
      approval: { status: 'pending', requesterId: 'u-a', requester: 'Alice', reviewerId: 'leader', reviewerIds: ['leader'], submittedAt: '2026-10-15T00:00:00Z' },
    } as any);
    const leaderCtx = baseCtx({ actorId: 'leader', actorName: 'Leader', authority: { businessReviewerIds: ['leader'] } as any });
    const archived12 = structuredClone(base12);
    archived12.market.relations.find(r => r.customerId === 'cust-a')!.status = 'archived';
    expect(() => applyMistCommand(archived12, { type: 'market.quotation.decide', payload: { id: 'qt-12', decision: 'approved', note: 'ok' } } as any, leaderCtx)).toThrow(/客户已停用/);
    expect(applyMistCommand(archived12, { type: 'market.quotation.decide', payload: { id: 'qt-12', decision: 'rejected', note: '停用退回' } } as any, leaderCtx).state.market.quotations[0].approval?.status).toBe('rejected');

    const held12 = structuredClone(base12);
    (held12.market.relations.find(r => r.customerId === 'cust-a') as any).hold = { at: '2026-10-18T00:00:00Z', actor: 'Owner', reason: '逾期冻结', scope: 'all' };
    expect(() => applyMistCommand(held12, { type: 'market.quotation.decide', payload: { id: 'qt-12', decision: 'approved', note: 'ok' } } as any, leaderCtx)).toThrow(/冻结/);

    // AN2-16: fulfillment.documents.void blocks issued BL/DFT when L/C has pending/complying/honoured presentation, allows discrepant
    const base16 = makeBaseState();
    base16.fulfillment.shipments.push({
      id: 'sh-16', code: 'SH-16', state: 'shipped', domain: 'fabric', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 50 }], createdAt: '2026-10-10T00:00:00Z',
    } as any);
    base16.fulfillment.documents.push({
      id: 'doc-bl-16', shipmentId: 'sh-16', orderId: 'ord-a', type: 'BL', number: 'BL-16', title: 'B/L', status: 'issued', fileIds: [], content: '', dueDate: '2026-10-20', createdAt: '2026-10-12T00:00:00Z',
    } as any);
    for (const [res, cancelledFlag, shouldBlock] of [['pending', false, true], ['complying', false, true], ['honoured', true, true], ['discrepant', false, false], ['refused', false, false]] as const) {
      const st16 = structuredClone(base16);
      st16.letterOfCredits = [{
        id: 'lc-16', code: 'LC-001', lcNo: 'LC2026001', customerId: 'cust-a', customer: 'North Buyer',
        orderIds: ['ord-a'], issuingBank: 'HSBC', currency: 'USD', amount: 5000, issueDate: '2026-10-01',
        latestShipmentDate: '2026-11-01', expiryDate: '2026-11-30', presentationDays: 21, tolerancePct: 0,
        partialShipment: true, transhipment: true, documentsRequired: 'BL', fileIds: [], amendments: [],
        createdAt: '2026-10-01T00:00:00Z', actor: 'Owner',
        ...(cancelledFlag ? { cancelled: { at: '2026-10-19T00:00:00Z', actor: 'Owner', reason: 'done' } } : {}),
        presentations: [{ id: 'pr-1', no: 1, shipmentId: 'sh-16', shipmentCode: 'SH-16', shipmentDate: '2026-10-12', presentedAt: '2026-10-14', deadline: '2026-11-02', amount: 5000, documents: 'BL', autoDiscrepancies: [], discrepancies: '', result: res, history: [], createdAt: '2026-10-14T00:00:00Z', actor: 'Owner' }],
      } as any];
      const runVoid = () => applyMistCommand(st16, { type: 'fulfillment.documents.void', payload: { id: 'doc-bl-16', reason: '重出提单' } } as any, baseCtx());
      if (shouldBlock) expect(runVoid, `LC ${res}/${cancelledFlag}`).toThrow(/信用证.*交单|承付/);
      else expect(runVoid().state.fulfillment.documents[0].status, `LC ${res}/${cancelledFlag}`).toBe('void');
    }
  });

  it('AN2-13: HR Transfer demoting an administrator enforces last-admin guard even when in administratorIds, removes from administratorIds, and revokes sessions', async () => {
    const makePrisma = (otherAdminCount: number) => {
      const companyUpdates: any[] = [];
      const userUpdates: any[] = [];
      const roles: Record<string, any> = {
        'role-super-admin': { id: 'role-super-admin', companyId: COMPANY_ID, code: 'role-super-admin', name: '总经理' },
        'role-admin': { id: 'role-admin', companyId: COMPANY_ID, code: 'role-admin', name: '管理员' },
        'role-sales': { id: 'role-sales', companyId: COMPANY_ID, code: 'role-sales', name: '业务员' },
      };
      const dept1 = { id: 'dept-1', companyId: COMPANY_ID, status: 'active', parentId: 'dept-root', name: '面料部' };
      const tx = {
        $queryRaw: vi.fn(async () => [{ id: COMPANY_ID }]),
        company: {
          findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active', seatLimit: null, settings: { administratorIds: ['u-admin', ...(otherAdminCount > 0 ? ['u-admin-2'] : [])] } })),
          update: vi.fn(async (arg: any) => { companyUpdates.push(arg); return arg.data; }),
        },
        companyMember: {
          findUnique: vi.fn(async ({ where }: any) => {
            const uid = where.companyId_userId.userId;
            if (uid === 'u-boss') {
              return {
                companyId: COMPANY_ID, userId: 'u-boss', status: 'active',
                user: { id: 'u-boss', status: 'active', deletedAt: null, primaryDeptId: null, metadata: null, roles: [{ roleId: 'role-super-admin', departmentId: null, role: roles['role-super-admin'], department: null }] },
              };
            }
            return {
              companyId: COMPANY_ID, userId: 'u-admin', status: 'active',
              user: {
                id: 'u-admin', status: 'active', deletedAt: null, primaryDeptId: 'dept-1', metadata: { credentialVersion: 1 },
                roles: [{ roleId: 'role-admin', departmentId: 'dept-1', role: roles['role-admin'], department: dept1 }],
              },
            };
          }),
          count: vi.fn(async () => otherAdminCount),
          update: vi.fn(async () => ({})),
        },
        employeeProfile: {
          findUnique: vi.fn(async () => ({ id: 'prof-admin', companyId: COMPANY_ID, userId: 'u-admin', hireDate: '2026-01-01', employmentStatus: 'Regular', deletedAt: null })),
          update: vi.fn(async () => ({})),
        },
        role: { findFirst: vi.fn(async ({ where }: any) => roles[where.id] ?? null) },
        department: {
          findFirst: vi.fn(async () => dept1),
          updateMany: vi.fn(async () => ({ count: 0 })),
        },
        team: { updateMany: vi.fn(async () => ({ count: 0 })) },
        auditLog: { create: vi.fn(async () => ({})) },
        userRole: { deleteMany: vi.fn(async () => ({ count: 1 })), create: vi.fn(async () => ({})) },
        userAccount: { update: vi.fn(async (arg: any) => { userUpdates.push(arg); return {}; }) },
        employmentEvent: {
          findFirst: vi.fn(async () => null),
          create: vi.fn(async ({ data }: any) => ({ id: 'ev-1', ...data })),
        },
      };
      const prisma: any = { $transaction: vi.fn(async (fn: any) => fn(tx)), ...tx };
      return { prisma, companyUpdates, userUpdates };
    };

    // Last admin (even though listed in administratorIds!) -> 409 LAST_OWNER
    const last = makePrisma(0);
    const svcLast = createCompanyEmploymentService(last.prisma, COMPANY_ID, 'u-boss', { canAssignJobs: true });
    await expect(svcLast.recordEmploymentEvent('u-boss', {
      userId: 'u-admin', type: 'Transfer', effectiveDate: '2026-10-20', toRoleId: 'role-sales', toDeptId: 'dept-1', reason: '降岗测试',
    })).rejects.toMatchObject({ code: 'LAST_OWNER', statusCode: 409 });

    // Non-last admin demoted -> removed from administratorIds AND sessions revoked (credentialVersion incremented)
    const multi = makePrisma(1);
    const svcMulti = createCompanyEmploymentService(multi.prisma, COMPANY_ID, 'u-boss', { canAssignJobs: true });
    await svcMulti.recordEmploymentEvent('u-boss', {
      userId: 'u-admin', type: 'Transfer', effectiveDate: '2026-10-20', toRoleId: 'role-sales', toDeptId: 'dept-1', reason: '正常调岗',
    });
    expect(multi.companyUpdates).toHaveLength(1);
    expect(multi.companyUpdates[0].data.settings.administratorIds).toEqual(['u-admin-2']);
    expect(multi.userUpdates).toHaveLength(1);
    expect(typeof multi.userUpdates[0].data.metadata.credentialVersion).toBe('string');
    expect(multi.userUpdates[0].data.metadata.credentialVersion).not.toBe('1');
  });

  describe('MistRepository integration — AN2-01, AN2-02, AN2-04, AN2-05, AN2-06, AN2-07, AN2-08, AN2-14, AN2-15, AN2-17', () => {
    let root: string;
    let db: MemoryMistDatabase;
    let auth: ReturnType<typeof testAuthority>;
    let files: MistPrivateFiles;
    let repo: MistRepository;
    let wid: string;

    beforeEach(async () => {
      root = await mkdtemp(path.join(tmpdir(), 'mist-an2-repo-'));
      db = new MemoryMistDatabase();
      auth = testAuthority();
      auth.users.get('owner')!.permissions = ['*'];
      auth.users.get('other')!.permissions = ['*'];
      auth.users.set('u-a', { active: true, permissions: ['hr:write', 'orders:read', 'emails:read', 'emails:write', 'ai:chat'] });
      auth.users.set('leader', { active: true, permissions: ['*'] });
      for (const uid of ['owner', 'other', 'u-a', 'u-b', 'leader']) {
        db.companyMembers.push({ companyId: COMPANY_ID, userId: uid, status: 'active' });
      }
      db.departments.push({ id: 'dept-a', companyId: COMPANY_ID, parentId: null, headId: null, status: 'active' });
      db.teams.push(
        { id: 'team-a', name: '面料组 A', companyId: COMPANY_ID, departmentId: 'dept-a' },
        { id: 'team-c', name: '服装组 C', companyId: COMPANY_ID, departmentId: 'dept-a' },
      );
      db.teamMembers.push({ companyId: COMPANY_ID, teamId: 'team-a', userId: 'u-a', status: 'active' });
      files = new MistPrivateFiles(root);
      repo = new MistRepository(db as any, contract, files, auth.authorize, () => new Date('2026-10-20T08:00:00Z'));
      const created = await repo.create({ ...testActor('owner'), companyId: COMPANY_ID } as any, { name: 'AN2 Repo', seed: 'empty' }, true);
      wid = created.id;
      const seeded = makeBaseState();
      seeded.memberIds = ['owner', 'other', 'u-a', 'u-b', 'leader'];
      db.workspaces.get(wid)!.state = seeded;
    });

    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it('AN2-01 & AN2-02: scoped teamScopes/previewTeamScope/teamScope.save stay strictly within scope, and agent email analysis/review is blocked with 403', async () => {
      const scopedHr: any = { ...testActor('u-a'), roles: ['sales'], departmentIds: ['dept-a'], companyId: COMPANY_ID };
      const owner: any = { ...testActor('owner'), companyId: COMPANY_ID };
      const cur = () => db.workspaces.get(wid)!;
      cur().state.teamScopes = [{
        teamId: 'team-c', teamName: '服装组 C', conditions: [{ id: 'c1', customerId: 'cust-a', line: 'fabric' }],
        picks: [{ kind: 'order', id: 'ord-a' }, { kind: 'order', id: 'ord-b' }],
        exclusions: [{ kind: 'order', id: 'ord-b' }],
        updatedAt: '2026-10-20T08:00:00Z', updatedById: 'owner', updatedBy: 'Owner', history: [],
      }];

      // teamScopes filters foreign picks/exclusions & counts only ord-a
      const listed = await repo.teamScopes(scopedHr, wid);
      const tc = listed.teams.find(t => t.id === 'team-c')!;
      expect(tc.scope?.picks).toEqual([{ kind: 'order', id: 'ord-a' }]);
      expect(tc.scope?.exclusions).toEqual([]);
      expect(tc.counts?.order).toBe(1);

      // previewTeamScope blocks own team with 403, counts only in-scope, and rejects foreign order without existence oracle
      await expect(repo.previewTeamScope(scopedHr, wid, { teamId: 'team-a', conditions: [{ customerId: 'cust-a', line: 'fabric' }], picks: [], exclusions: [] })).rejects.toMatchObject({ status: 403 });
      const prev = await repo.previewTeamScope(scopedHr, wid, { teamId: 'team-c', conditions: [{ customerId: 'cust-a', line: 'fabric' }], picks: [], exclusions: [] });
      expect(prev.preview.counts.order).toBe(1);
      expect(prev.preview.items.map(i => i.id)).toEqual(['ord-a']);
      await expect(repo.previewTeamScope(scopedHr, wid, { teamId: 'team-c', conditions: [], picks: [], exclusions: [{ kind: 'order', id: 'ord-b' }] })).rejects.toMatchObject({ status: 422 });

      // teamScope.save returns scoped counts in receipt, not full-company counts (2 orders); use a clean team without hidden foreign picks
      cur().state.teamScopes = [{
        teamId: 'team-c', teamName: '服装组 C', conditions: [{ id: 'c1', customerId: 'cust-a', line: 'fabric' }],
        picks: [{ kind: 'order', id: 'ord-a' }],
        exclusions: [],
        updatedAt: '2026-10-20T08:00:00Z', updatedById: 'owner', updatedBy: 'Owner', history: [],
      }];
      const saved = await repo.execute(scopedHr, wid, {
        requestId: randomUUID(), expectedRevision: cur().revision,
        command: { type: 'teamScope.save', payload: { teamId: 'team-c', conditions: [{ customerId: 'cust-a', line: 'fabric' }], picks: [], exclusions: [] } },
      } as any);
      expect((saved.receipt.result as any).order).toBe(1);

      // AN2-02: agent actor calling email.extraction.review or email.server.analysis on owner's personal mailbox -> 403
      cur().state.email.accounts.push({ id: 'acc-p', kind: 'personal', ownerId: 'owner', email: 'owner@example.com', name: 'Owner Mail', provider: 'imap', status: 'connected', createdAt: '2026-10-01T00:00:00Z' } as any);
      cur().state.email.messages.push({ id: 'msg-p', accountId: 'acc-p', folder: 'inbox', from: 'c@example.com', to: ['owner@example.com'], subject: 'Hi', body: 'Body', receivedAt: '2026-10-20T07:00:00Z', unread: true, starred: false, links: [], attachments: [] } as any);
      const agentOwner: any = { ...owner, actorKind: 'agent', agentSessionId: 'agent-sess-an2' };
      await expect(repo.execute(agentOwner, wid, {
        requestId: randomUUID(), expectedRevision: cur().revision,
        command: { type: 'email.extraction.review', payload: { id: 'msg-p', analysisId: 'a1', category: '其他', fields: [] } },
      } as any)).rejects.toMatchObject({ status: 403 });
      await expect(repo.executeMail(agentOwner, wid, {
        type: 'email.server.analysis', payload: { id: 'msg-p', analysis: { id: 'a1', summary: 'x', sourceHash: 's' } },
      } as any)).rejects.toMatchObject({ status: 403 });
    });

    it('AN2-04, AN2-05, AN2-06, AN2-07, AN2-08, AN2-14, AN2-15, AN2-17: concurrent upstream mutations return 409 REVISION_CONFLICT instead of silently rebasing', async () => {
      const owner: any = { ...testActor('owner'), companyId: COMPANY_ID };
      const other: any = { ...testActor('other'), companyId: COMPANY_ID };
      const leader: any = { ...testActor('leader'), companyId: COMPANY_ID };
      const cur = () => db.workspaces.get(wid)!;
      const st = cur().state as MistState;

      // Seed purchase, plan, receipts, settlement, bills, LCs, shipment, claim, fx
      st.fulfillment.purchases.push({
        id: 'po-1', code: 'PO-1', orderId: 'ord-a', lineId: 'line-a', supplierId: 'sup-1', supplier: 'Mill Alpha',
        currency: 'USD', quantity: 100, price: 20, unit: '米', received: 50, state: 'approved', due: '2026-11-15', createdAt: '2026-10-01T00:00:00Z',
      } as any);
      st.productions.push({
        id: 'prod-1', code: 'PR-1', orderId: 'ord-a', lineId: 'line-a', sourcePurchaseId: 'po-1',
        factory: 'Mill Alpha', qty: 100, pct: 50, col: 'production', due: '2026-11-15',
      } as any);
      st.fulfillment.productionFacts.push({
        productionId: 'prod-1', revision: 1, sizes: [], release: { at: '2026-10-02T00:00:00Z', actor: 'Owner', evidence: 'ok' },
      } as any);
      st.fulfillment.receipts.push({
        id: 'rec-po-1', purchaseId: 'po-1', date: '2026-10-10', quantity: 50, rejected: 0, destination: 'warehouse', note: '', actor: 'Owner', createdAt: '2026-10-10T00:00:00Z',
      } as any);
      st.payables!.plans.push(
        { id: 'plan-pre', code: 'PPL-1', stage: 'prepayment', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'USD', amount: 1000, trigger: '签订', basis: '合同', due: '2026-10-25', state: 'active', registeredAt: '2026-10-05T00:00:00Z', registeredBy: 'Owner' } as any,
      );
      st.payables!.settlements.push(
        { id: 'st-1', code: 'ST-1', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'USD', unit: '米', price: 20, receiptIds: ['rec-po-1'], quantity: 50, rejected: 0, amount: 1000, final: false, disputes: [], note: '', fileIds: [], state: 'pending', submitterId: 'u-a', submittedBy: 'Alice', submittedAt: '2026-10-12T00:00:00Z' } as any,
      );
      st.receipts.push(
        { id: 'rc-1', code: 'RC-1', date: '2026-10-10', payer: 'North Buyer', amount: 4000, remaining: 4000, currency: 'USD', ref: 'W1', state: 'unmatched', accountId: 'ba-usd' } as any,
        { id: 'rc-2', code: 'RC-2', date: '2026-10-10', payer: 'North Buyer', amount: 4000, remaining: 4000, currency: 'USD', ref: 'W2', state: 'unmatched', accountId: 'ba-usd' } as any,
      );
      st.market.quotations.push({
        id: 'qt-rev', code: 'QT-REV', customerId: 'cust-a', customer: 'North Buyer', currency: 'USD',
        status: 'Draft', validUntil: '2026-12-31', lines: [], fileIds: [], total: 1000, createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z',
        approval: { id: 'rev-qt-1', status: 'pending', requesterId: 'u-a', requester: 'Alice', reviewerId: 'leader', reviewerIds: ['leader'], submittedAt: '2026-10-10T00:00:00Z', details: [] },
      } as any);

      // 1) AN2-04: decideReview on market.quotation.decide conflicts with concurrent marginFloor update
      const makeUserRec = (uid: string) => ({
        id: uid, username: uid, displayName: uid, status: 'active', deletedAt: null, primaryDeptId: null, primaryDepartment: null, metadata: null,
        roles: [{ roleId: 'role-leader', departmentId: null, department: null, role: { id: 'role-leader', code: 'role-admin', companyId: COMPANY_ID, permissions: [{ permission: { scope: 'quotations:approve' } }] } }],
      });
      const origDelegates = (db as any).delegates.bind(db);
      (db as any).delegates = (...args: any[]) => {
        const base = origDelegates(...args);
        return {
          ...base,
          companyMember: {
            ...base.companyMember,
            findMany: async () => db.companyMembers.filter(m => m.companyId === COMPANY_ID && m.status === 'active').map(m => ({ ...m, company: { id: COMPANY_ID, status: 'active' } })),
          },
          department: { findMany: async () => [] },
          userRole: { findMany: async () => [{ userId: 'leader', departmentId: null }] },
          userAccount: {
            findFirst: async ({ where }: any) => makeUserRec(where?.id || 'leader'),
            findMany: async () => ['owner', 'other', 'u-a', 'u-b', 'leader'].map(makeUserRec),
          },
          userPermissionOverrides: { findMany: async () => [] },
        };
      };
      const revDecide = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revDecide,
        command: { type: 'market.marginFloor.set', payload: { family: 'fabric', minMarginPercent: 25, effectiveFrom: '2026-10-20', reason: '提高毛利底线' } },
      } as any);
      await expect(repo.decideReview(leader, wid, 'rev-qt-1', {
        requestId: randomUUID(), expectedRevision: revDecide, decision: 'approved', note: '同意报价',
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 2) AN2-05: payable.payment.backfill conflicts with concurrent payable.plan.register on same purchaseId
      const revBackfill = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revBackfill,
        command: { type: 'payable.plan.register', payload: { purchaseId: 'po-1', stage: 'progress', amount: 500, trigger: '进度', basis: '合同' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revBackfill,
        command: { type: 'payable.payment.backfill', payload: { planId: 'plan-pre', date: '2026-10-15', amount: 200, reference: 'BF-001', accountId: 'ba-usd' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 3) AN2-06: payable.settlement.confirm conflicts with concurrent payable.plan.register on same purchaseId
      const revSettle = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revSettle,
        command: { type: 'payable.plan.register', payload: { purchaseId: 'po-1', stage: 'final', amount: 200, trigger: '尾款', basis: '合同' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revSettle,
        command: { type: 'payable.settlement.confirm', payload: { id: 'st-1', prepaymentApplied: 0, note: '复核确认', disputeDecisions: [] } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 4) AN2-06: concurrent payable.bill.register on same purchaseId -> 409
      const revBillReg = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revBillReg,
        command: { type: 'payable.bill.register', payload: { supplierId: 'sup-1', invoiceNo: 'SUP-B1', invoiceDate: '2026-10-15', currency: 'USD', amount: 300, taxAmount: 0, due: '2026-11-15', dueBasis: '合同', lines: [{ purchaseId: 'po-1', amount: 300, awaitingSettlement: true }] } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revBillReg,
        command: { type: 'payable.bill.register', payload: { supplierId: 'sup-1', invoiceNo: 'SUP-B2', invoiceDate: '2026-10-15', currency: 'USD', amount: 300, taxAmount: 0, due: '2026-11-15', dueBasis: '合同', lines: [{ purchaseId: 'po-1', amount: 300, awaitingSettlement: true }] } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 5) AN2-07: finance.account.assign conflicts with concurrent payment on same bankAccount
      const revAssign = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revAssign,
        command: { type: 'finance.payment.save', payload: { date: '2026-10-15', payee: 'Carrier', amount: 50, currency: 'USD', ref: 'PAY-BA', accountId: 'ba-usd' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revAssign,
        command: { type: 'finance.account.assign', payload: { kind: 'receipt', id: 'rc-1', accountId: null, reason: '核对解除' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 6) AN2-08: two concurrent funding.assign on the SAME orderId from DIFFERENT receipts -> 409
      const revFund = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revFund,
        command: { type: 'funding.assign', payload: { receiptId: 'rc-1', customerId: 'cust-a', orderId: 'ord-a', amount: 1000, note: '定金1' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revFund,
        command: { type: 'funding.assign', payload: { receiptId: 'rc-2', customerId: 'cust-a', orderId: 'ord-a', amount: 1000, note: '定金2' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 7) AN2-08: finance.receivable.writeoff vs concurrent platform.claim.execute on same source invoice -> 409
      const sNow = cur().state as MistState;
      sNow.allocations.push({ id: 'al-wo-1', receiptId: 'rc-1', invoiceId: 'inv-a', amount: 1000, currency: 'USD', createdAt: '2026-10-10T00:00:00Z', actor: 'Owner' });
      sNow.invoices.find(i => i.id === 'inv-a')!.open = 9000;
      sNow.platform!.claims.push({
        id: 'clm-wo', code: 'CLM-WO', orderId: 'ord-a', invoiceId: 'inv-a', state: 'Processing', problem: '色差', fileIds: [],
        dispositions: [{
          id: 'disp-wo', kind: 'Allowance', amount: 500, quantity: 0, unit: '', returnDisposition: '', basis: '邮件', fileIds: [],
          state: 'approved', reviewDecision: 'approved', requesterId: 'u-a', reviewerId: 'leader',
          submittedAt: '2026-10-17T00:00:00Z', decidedById: 'leader', decidedBy: 'Leader', decidedAt: '2026-10-18T00:00:00Z', decisionNote: '核准折让',
          snapshot: JSON.stringify({ case: 'CLM-WO', claimId: 'clm-wo', order: 'SO-A', orderId: 'ord-a', customerId: 'cust-a', customerName: 'North Buyer', orderApprovedVersion: 1, invoice: 'INV-A', invoiceId: 'inv-a', problem: '色差', kind: 'Allowance', amount: 500, currency: 'USD', quantity: 0, unit: '', destination: '', basis: '邮件', attachments: [] }),
        }],
      } as any);
      const revWo = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revWo,
        command: { type: 'platform.claim.execute', payload: { id: 'disp-wo' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revWo,
        command: { type: 'finance.receivable.writeoff', payload: { invoiceId: 'inv-a', kind: 'difference', amount: 5, reason: '尾差' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 8) AN2-15: finance.allocation.reverse conflicts with concurrent finance.reconcile on same invoice
      const revAlRev = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revAlRev,
        command: { type: 'finance.reconcile', payload: { receiptId: 'rc-2', invoiceId: 'inv-a', amount: 500 } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revAlRev,
        command: { type: 'finance.allocation.reverse', payload: { allocationId: 'al-wo-1', reason: '冲回测试' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 9) AN2-15: payable.bill.void conflicts with concurrent sibling bill registration on same purchaseId
      const existingBillId = (cur().state.payables!.bills[0]!).id;
      const revBillVoid = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revBillVoid,
        command: { type: 'payable.bill.register', payload: { supplierId: 'sup-1', invoiceNo: 'SUP-B3', invoiceDate: '2026-10-16', currency: 'USD', amount: 100, taxAmount: 0, due: '2026-11-16', dueBasis: '合同', lines: [{ purchaseId: 'po-1', amount: 100, awaitingSettlement: true }] } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revBillVoid,
        command: { type: 'payable.bill.void', payload: { id: existingBillId, reason: '作废重开' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // 10) AN2-14 & AN2-17: lc.present conflicts with concurrent lc.present on overlapping L/C, and documents.void conflicts with concurrent customs draft on same shipment
      const sLc = cur().state as MistState;
      sLc.fulfillment.shipments.push(
        { id: 'sh-plan', code: 'SH-PLAN', state: 'planned', domain: 'fabric', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 50 }], createdAt: '2026-10-09T00:00:00Z' } as any,
        { id: 'sh-lc', code: 'SH-LC', state: 'departed', domain: 'fabric', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 50 }], createdAt: '2026-10-10T00:00:00Z' } as any,
        { id: 'sh-lc-2', code: 'SH-LC-2', state: 'departed', domain: 'fabric', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 50 }], createdAt: '2026-10-11T00:00:00Z' } as any,
      );
      sLc.fulfillment.documents.push({
        id: 'doc-lc', shipmentId: 'sh-plan', orderId: 'ord-a', type: 'BL', number: 'BL-LC', title: 'B/L', status: 'issued', fileIds: [], content: '', dueDate: '2026-10-20', createdAt: '2026-10-12T00:00:00Z',
      } as any);
      sLc.letterOfCredits = [
        { id: 'lc-1', code: 'LC-001', lcNo: 'LC-A', customerId: 'cust-a', customer: 'North Buyer', orderIds: ['ord-a'], issuingBank: 'HSBC', currency: 'USD', amount: 5000, issueDate: '2026-10-01', latestShipmentDate: '2026-11-01', expiryDate: '2026-11-30', presentationDays: 21, tolerancePct: 0, partialShipment: true, transhipment: true, documentsRequired: 'BL', fileIds: [], amendments: [], presentations: [], createdAt: '2026-10-01T00:00:00Z', actor: 'Owner' } as any,
        { id: 'lc-2', code: 'LC-002', lcNo: 'LC-B', customerId: 'cust-a', customer: 'North Buyer', orderIds: ['ord-a'], issuingBank: 'HSBC', currency: 'USD', amount: 5000, issueDate: '2026-10-01', latestShipmentDate: '2026-11-01', expiryDate: '2026-11-30', presentationDays: 21, tolerancePct: 0, partialShipment: true, transhipment: true, documentsRequired: 'BL', fileIds: [], amendments: [], presentations: [], createdAt: '2026-10-01T00:00:00Z', actor: 'Owner' } as any,
      ];
      const revDocVoid = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revDocVoid,
        command: { type: 'fulfillment.customs.save', payload: { shipmentId: 'sh-plan', declarationNo: 'DEC-001', broker: 'Broker', hsCode: '5111', origin: 'CN', tradeMode: '一般贸易', declaredAt: '2026-10-15', clearedAt: '', evidence: 'draft', fileIds: [], note: '', status: 'draft' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revDocVoid,
        command: { type: 'fulfillment.documents.void', payload: { id: 'doc-lc', reason: '作废重出' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      const revLc = cur().revision;
      await repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revLc,
        command: { type: 'lc.present', payload: { id: 'lc-1', shipmentId: 'sh-lc', shipmentDate: '2026-10-15', presentedAt: '2026-10-18', amount: 1000, documents: 'BL', discrepancies: '' } },
      } as any);
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revLc,
        command: { type: 'lc.present', payload: { id: 'lc-2', shipmentId: 'sh-lc-2', shipmentDate: '2026-10-15', presentedAt: '2026-10-18', amount: 1000, documents: 'BL', discrepancies: '' } },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    });
  });
});
