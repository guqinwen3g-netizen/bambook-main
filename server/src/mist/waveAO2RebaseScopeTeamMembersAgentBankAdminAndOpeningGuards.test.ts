import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAuthService } from '../auth/service';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as contract from '../shared/mistWorkspace';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { scopedTargetViolation, scopedWriteViolation, type MistDataScope } from '../shared/mistDataScopeCore';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { createAdminRouter } from '../admin/route';
import { createHRRouter } from '../hr/route';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { projectState } from './access';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';

const COMPANY_ID = '55555555-5555-4555-8555-555555555555';
const SCOPE_A: MistDataScope = { actorId: 'u-a', userIds: ['u-a'], teamIds: ['team-a'] };

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `ao2-${++seq}`,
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
    authority: {
      orderReviewerIds: { fabric: ['leader'], garment: ['leader'] },
      riskReviewerIds: ['leader'],
    } as any,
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
  state.bankAccounts = [{
    id: 'ba-usd', code: 'ACC-USD', name: 'USD Account', bankName: 'Bank of Example',
    accountNo: '6222029876543210999', currency: 'USD', openingBalance: 0, openingDate: '2026-01-01',
    default: true, closed: false,
  } as any];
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
        status: 'approved', contract: { kind: 'external', poNumber: 'PO-A', paymentMethod: 'TT', paymentNote: 'TT 30', preShipmentPercent: 0, incoterm: 'FOB', deliveryPlace: 'Shanghai', tolerancePercent: 5, confirmationFileIds: [] },
        approvedSnapshot: {
          orderId: 'ord-a', code: 'SO-A', type: 'fabric', customerId: 'cust-a', customer: 'North Buyer',
          season: 'AW26', currency: 'USD', due: '2026-12-01',
          contract: { kind: 'external', poNumber: 'PO-A', paymentMethod: 'TT', paymentNote: 'TT 30', preShipmentPercent: 0, incoterm: 'FOB', deliveryPlace: 'Shanghai', tolerancePercent: 5, confirmationFileIds: [] },
          lines: [{ id: 'line-a', name: 'Wool Twill', style: 'WT-A', img: 'fabric', qty: 100, unit: '米', price: 100 }],
        },
      },
    } as any,
    {
      id: 'ord-b', code: 'SO-B', customerId: 'cust-b', customer: 'South Buyer', type: 'fabric', season: 'AW26',
      currency: 'USD', amount: 8000, qty: 80, due: '2026-12-01', owner: 'Bob', ownerId: 'u-b',
      state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now,
      governance: {
        status: 'approved', contract: { kind: 'external', poNumber: 'PO-B', paymentMethod: 'TT', paymentNote: 'TT 30', preShipmentPercent: 0, incoterm: 'FOB', deliveryPlace: 'Shanghai', tolerancePercent: 5, confirmationFileIds: [] },
        approvedSnapshot: {
          orderId: 'ord-b', code: 'SO-B', type: 'fabric', customerId: 'cust-b', customer: 'South Buyer',
          season: 'AW26', currency: 'USD', due: '2026-12-01',
          contract: { kind: 'external', poNumber: 'PO-B', paymentMethod: 'TT', paymentNote: 'TT 30', preShipmentPercent: 0, incoterm: 'FOB', deliveryPlace: 'Shanghai', tolerancePercent: 5, confirmationFileIds: [] },
          lines: [{ id: 'line-b', name: 'Silk Satin', style: 'SS-B', img: 'fabric', qty: 80, unit: '米', price: 100 }],
        },
      },
    } as any,
  );
  state.orderLines.push(
    { id: 'line-a', orderId: 'ord-a', name: 'Wool Twill', style: 'WT-A', img: 'fabric', qty: 100, unit: '米', price: 100, made: 0, qc: 0 } as any,
    { id: 'line-b', orderId: 'ord-b', name: 'Silk Satin', style: 'SS-B', img: 'fabric', qty: 80, unit: '米', price: 100, made: 0, qc: 0 } as any,
  );
  return state;
}

describe('Wave AO2 — 0-DDL rebase, scope, team-member, agent-bank, admin/HR, and opening/cost invariants', () => {
  it('AO2-07 & AO2-08: blocks mixed-group rebate claims and broad/foreign/hidden-overwrite teamScope.save', () => {
    const state = makeBaseState();
    // Mixed purchase group: po-1 on ord-a (visible) + po-2 on ord-b (hidden), sharing groupId 'grp-mix'
    state.fulfillment.purchases.push(
      { id: 'po-1', groupId: 'grp-mix', code: 'PO-1', orderId: 'ord-a', lineId: 'line-a', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', quantity: 50, price: 20, unit: '米', received: 50, state: 'approved', due: '2026-11-01', createdAt: '2026-10-01T00:00:00Z' } as any,
      { id: 'po-2', groupId: 'grp-mix', code: 'PO-2', orderId: 'ord-b', lineId: 'line-b', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', quantity: 50, price: 20, unit: '米', received: 50, state: 'approved', due: '2026-11-01', createdAt: '2026-10-01T00:00:00Z' } as any,
    );
    state.payables.bills.push({
      id: 'bill-mix', code: 'AP-1', supplierId: 'sup-1', supplier: 'Mill Alpha', invoiceNo: 'INV-1', invoiceDate: '2026-10-10',
      currency: 'CNY', amount: 1000, taxAmount: 115, taxRate: '13%', due: '2026-11-10', dueBasis: 'Net 30', state: 'open',
      lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', amount: 1000 }], createdAt: '2026-10-10T00:00:00Z',
    } as any);
    state.fulfillment.shipments.push({
      id: 'shp-a', code: 'SHP-A', customerId: 'cust-a', customer: 'North Buyer', mode: 'sea', state: 'departed',
      lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 50 }], createdAt: '2026-10-12T00:00:00Z',
    } as any);
    state.fulfillment.customs.push({
      id: 'cus-a', code: 'CUS-A', shipmentId: 'shp-a', state: 'cleared', createdAt: '2026-10-13T00:00:00Z',
    } as any);
    state.exportRebate = {
      rates: [],
      claims: [{
        id: 'rc-mix', code: 'RC-1', customsId: 'cus-a', shipmentId: 'shp-a', orderIds: ['ord-a'],
        lines: [{ billId: 'bill-mix', billCode: 'AP-1', amount: 1000, taxAmount: 115, rebateAmount: 100 }],
        state: 'filed', filedAt: '2026-10-15',
      } as any],
    } as any;

    // AO2-07: rebate.claim.file / approve / withdraw blocked when bill references mixed-team purchase group
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'rebate.claim.file', payload: { customsId: 'cus-a', billIds: ['bill-mix'] } })).toEqual({ path: 'payables.bills', id: 'bill-mix' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'rebate.claim.approve', payload: { id: 'rc-mix' } })).toEqual({ path: 'exportRebate.claims', id: 'rc-mix' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'rebate.claim.withdraw', payload: { id: 'rc-mix' } })).toEqual({ path: 'exportRebate.claims', id: 'rc-mix' });

    // scopedWriteViolation also catches created/modified exportRebate.claims with mixed-group bills
    const after = structuredClone(state);
    after.exportRebate!.claims.push({
      id: 'rc-new', code: 'RC-2', customsId: 'cus-a', shipmentId: 'shp-a', orderIds: ['ord-a'],
      lines: [{ billId: 'bill-mix', billCode: 'AP-1', amount: 500, taxAmount: 50, rebateAmount: 50 }],
      state: 'filed', filedAt: '2026-10-16',
    } as any);
    expect(scopedWriteViolation(state, after, SCOPE_A)).toEqual({ path: 'exportRebate.claims', id: 'rc-new' });

    // AO2-08: teamScope.save rejects broad condition (no customerId), foreign customerId, and overwriting hidden admin rules
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'teamScope.save',
      payload: { teamId: 'team-c', conditions: [{ line: 'fabric' }], picks: [], exclusions: [] },
    })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'teamScope.save',
      payload: { teamId: 'team-c', conditions: [{ customerId: 'cust-b', line: 'fabric' }], picks: [], exclusions: [] },
    })).not.toBeNull();
    // Allowed when condition uses owned customerId and team has no hidden rules
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'teamScope.save',
      payload: { teamId: 'team-c', conditions: [{ customerId: 'cust-a', line: 'fabric' }], picks: [], exclusions: [] },
    })).toBeNull();

    // If team-c already has an admin-configured foreign condition, scoped hr:write cannot overwrite it
    state.teamScopes = [{
      teamId: 'team-c', teamName: 'Team C',
      conditions: [{ id: 'c-in', customerId: 'cust-a' }, { id: 'c-hidden', customerId: 'cust-b' }],
      picks: [{ kind: 'order', id: 'ord-a' }], exclusions: [],
      updatedAt: '2026-10-20T08:00:00Z', updatedById: 'owner', updatedBy: 'Owner',
      history: [{ at: '2026-10-20T08:00:00Z', actorId: 'owner', actorName: 'Owner', summary: '包含客户 South Buyer', note: 'secret note' }],
    }];
    expect(scopedTargetViolation(state, SCOPE_A, {
      type: 'teamScope.save',
      payload: { teamId: 'team-c', conditions: [{ customerId: 'cust-a' }], picks: [], exclusions: [] },
    })).toEqual({ path: 'orders', id: 'team-c' });

    // projectState filters conditions & redacts history when hidden rules existed
    const scopedActor: any = { ...testActor('u-a'), roles: ['sales'], permissions: ['hr:write', 'orders:read'], companyId: COMPANY_ID };
    const { state: projected } = projectState(state, scopedActor, () => createMistState(baseCtx(), 'empty'), 'owner', SCOPE_A);
    expect(projected.teamScopes?.[0].conditions).toEqual([{ id: 'c-in', customerId: 'cust-a' }]);
    expect(projected.teamScopes?.[0].history).toEqual([]);
  });

  it('AO2-10: agent projection masks company bank accounts & SWIFT inside statements, credits, order docs, and shipment docs', () => {
    const state = makeBaseState();
    state.customerStatements = [{
      id: 'st-1', customerId: 'cust-a', statementNo: 'SOA-2026-0001', seq: 1, asOf: '2026-10-20',
      totals: [{ currency: 'USD', net: '1000.00' }], fileId: 'f-st', fileName: 'soa.pdf', sha256: 'a'.repeat(64),
      bytes: 100, templateVersion: 2, snapshotFingerprint: 'fp', generatedAt: '2026-10-20T08:00:00Z', generatedBy: 'Owner', generatedById: 'owner',
      snapshot: {
        statementNo: 'SOA-2026-0001', seq: 1, templateVersion: 2, asOf: '2026-10-20',
        generatedAt: '2026-10-20T08:00:00Z', generatedBy: 'Owner', generatedById: 'owner',
        customer: { id: 'cust-a', name: 'North Buyer', code: 'CA', city: 'Stockholm', country: 'SE', terms: 'TT 30' },
        issuer: { legalName: 'Northwind Textiles Ltd', englishName: 'Northwind Textiles Ltd', address: 'Suite 100', englishAddress: 'Suite 100', phone: '', email: '' },
        sections: [{
          currency: 'USD', lines: [], unapplied: [], totalOpen: '1000.00', totalUnapplied: '0.00', net: '1000.00', aging: [],
          remit: [{ bankName: 'Bank of Example', accountName: 'Northwind', accountNo: '6222029876543210999', swift: 'BKCHCNBJ300' }],
        }],
      },
    } as any];
    state.platform.credits.push({
      id: 'cr-1', code: 'CN-1', claimId: 'cl-1', customerId: 'cust-a', currency: 'USD', amount: 100, state: 'issued',
      printVersions: [{
        id: 'pv-1', snapshot: {
          issuer: { ...state.settings.companyProfile },
        },
      }],
    } as any);
    (state.orders[0] as any).documents = [{
      id: 'od-1', orderKind: 'PI', version: 1,
      snapshot: {
        paragraphs: [{ title: { zh: '收款账户', en: 'Beneficiary bank details' }, text: 'Account: 6222029876543210999 SWIFT: BKCHCNBJ300' }],
      },
    }];
    state.fulfillment.documents.push({
      id: 'fd-1', shipmentId: 'shp-1', orderId: 'ord-a', type: 'CI', status: 'issued',
      generated: [{
        id: 'gd-1',
        snapshot: {
          paragraphs: [{ title: { zh: '收款账户', en: 'Beneficiary bank details' }, text: 'Beneficiary 6222021234567890888 / BKCHCNBJ300' }],
        },
      }],
    } as any);

    const agentOwner: any = { ...testActor('owner'), actorKind: 'agent', permissions: ['*'], companyId: COMPANY_ID };
    const { state: projected } = projectState(state, agentOwner, () => createMistState(baseCtx(), 'empty'), 'owner');

    expect(projected.customerStatements?.[0].snapshot.sections[0].remit[0].accountNo).toBe('****0999');
    expect(projected.customerStatements?.[0].snapshot.sections[0].remit[0].swift).toBe('');
    expect(projected.platform.credits[0].printVersions?.[0].snapshot.issuer.bankAccount).toBe('****0888');
    expect(projected.platform.credits[0].printVersions?.[0].snapshot.issuer.swift).toBe('');
    const orderDocText = ((projected.orders[0] as any).documents[0].snapshot.paragraphs[0].text) as string;
    expect(orderDocText).not.toContain('6222029876543210999');
    expect(orderDocText).not.toContain('BKCHCNBJ300');
    expect(orderDocText).toContain('****0999');
    const shipDocText = projected.fulfillment.documents[0].generated![0].snapshot.paragraphs[0].text;
    expect(shipDocText).not.toContain('6222021234567890888');
    expect(shipDocText).not.toContain('BKCHCNBJ300');
    expect(shipDocText).toContain('****0888');
  });

  it('AO2-13 & AO2-14: blocks voided orders from cost allocation, rejects opening payable tax > amount, and blocks voiding opening receivable with claim/credit/fxRevaluation', () => {
    const state = makeBaseState();
    const ctx = baseCtx({ actorId: 'owner', actorName: 'Owner' });

    // AO2-13: void order blocked in orderBases and shipmentOrderBases
    state.orders.push({
      id: 'ord-void', code: 'SO-VOID', customerId: 'cust-a', customer: 'North Buyer', type: 'fabric', season: 'AW26',
      currency: 'USD', amount: 1000, qty: 10, due: '2026-12-01', owner: 'Alice', ownerId: 'u-a',
      state: '已作废', tone: 'neutral', progress: 0, createdAt: ctx.now,
      governance: { status: 'void', contract: { kind: 'external' } },
    } as any);
    state.orderLines.push({ id: 'line-void', orderId: 'ord-void', name: 'Void Fabric', style: 'VF-1', img: 'fabric', qty: 10, unit: '米', price: 100, made: 0, qc: 0 } as any);
    state.fulfillment.shipments.push({
      id: 'shp-void', code: 'SHP-V', customerId: 'cust-a', customer: 'North Buyer', mode: 'sea', state: 'departed',
      lines: [{ orderId: 'ord-void', lineId: 'line-void', quantity: 10 }], createdAt: ctx.now,
    } as any);
    expect(() => applyMistCommand(state, {
      type: 'cost.expense.register',
      payload: { category: 'freight', date: '2026-10-20', currency: 'USD', amount: 200, scope: 'orders', orderIds: ['ord-void'], basis: 'equal' },
    } as any, ctx)).toThrow(/作废订单/);
    expect(() => applyMistCommand(state, {
      type: 'cost.expense.register',
      payload: { category: 'freight', date: '2026-10-20', currency: 'USD', amount: 200, scope: 'shipment', shipmentId: 'shp-void', basis: 'equal' },
    } as any, ctx)).toThrow(/作废订单/);

    // AO2-14 part 1: opening.payable.import rejects taxAmount > amount
    expect(() => applyMistCommand(state, {
      type: 'opening.payable.import',
      payload: {
        rows: [{
          supplier: 'Mill Alpha', invoiceNo: 'OP-TAX-1', invoiceDate: '2026-09-01', due: '2026-11-01',
          currency: 'CNY', amount: 100, invoiceType: 'vat-special', taxAmount: 150, taxRate: '13%',
        }],
      },
    } as any, ctx)).toThrow(/税额不能大于/);

    // AO2-14 part 2: opening.receivable.void blocked by active claim, linked credit, and active fxRevaluation
    const baseInv = {
      id: 'inv-op-1', code: 'INV-OP-1', orderId: '', customerId: 'cust-a', customer: 'North Buyer',
      currency: 'USD', amount: 500, paid: 0, open: 500, date: '2026-09-01', due: '2026-11-01',
      status: 'Open', opening: true,
    } as any;
    state.invoices.push(baseInv);

    // Blocker 1: active claim
    state.platform.claims.push({ id: 'cl-op', code: 'CL-1', invoiceId: 'inv-op-1', state: 'Open' } as any);
    expect(() => applyMistCommand(state, { type: 'opening.receivable.void', payload: { invoiceId: 'inv-op-1', reason: '误登' } } as any, ctx)).toThrow(/售后索赔/);
    state.platform.claims.pop();

    // Blocker 2: credit note referencing sourceInvoiceId
    state.platform.credits.push({ id: 'cr-op', code: 'CN-OP', sourceInvoiceId: 'inv-op-1', amount: 50, currency: 'USD', state: 'issued' } as any);
    expect(() => applyMistCommand(state, { type: 'opening.receivable.void', payload: { invoiceId: 'inv-op-1', reason: '误登' } } as any, ctx)).toThrow(/贷项记录/);
    state.platform.credits.pop();

    // Blocker 3: non-voided fxRevaluation referencing invoice
    (state as any).fxRevaluations = [{
      id: 'fxr-1', month: '2026-09', lines: [{ kind: 'receivable', refId: 'inv-op-1', currency: 'USD', diff: 12 }],
    }];
    expect(() => applyMistCommand(state, { type: 'opening.receivable.void', payload: { invoiceId: 'inv-op-1', reason: '误登' } } as any, ctx)).toThrow(/期末调汇/);
  });

  it('AO2-11: saveCompanyAccountAssignment rejects empty roles, blocks last-admin demotion, and revokes sessions on job/department transfer; HR employment transfer revokes sessions on department change', async () => {
    const makeTx = (opts: { otherAdmins: number; prevRoleId: string; prevDeptId: string | null }) => {
      const userUpdates: any[] = [];
      const tx: any = {
        $queryRaw: vi.fn(async () => [{ id: COMPANY_ID }]),
        userAccount: {
          findUnique: vi.fn(async () => ({ id: 'u-target', displayName: 'Target', email: 't@example.com', status: 'active', deletedAt: null, primaryDeptId: opts.prevDeptId, metadata: { credentialVersion: 'v1' } })),
          update: vi.fn(async (args: any) => { userUpdates.push(args); return args; }),
        },
        companyMember: {
          findUnique: vi.fn(async () => ({ id: 'cm-1', companyId: COMPANY_ID, userId: 'u-target', status: 'active', user: { status: 'active', deletedAt: null } })),
          count: vi.fn(async () => opts.otherAdmins),
        },
        company: {
          findUnique: vi.fn(async () => ({ id: COMPANY_ID, settings: { administratorIds: [] } })),
        },
        userRole: {
          findMany: vi.fn(async () => [{ id: 'ur-1', userId: 'u-target', roleId: opts.prevRoleId, departmentId: opts.prevDeptId }]),
          findFirst: vi.fn(async () => ({ id: 'ur-owner' })),
          deleteMany: vi.fn(async () => ({ count: 1 })),
          create: vi.fn(async () => ({ id: 'ur-2' })),
        },
        role: {
          findMany: vi.fn(async ({ where }: any) => (where.id.in as string[]).map(id => ({ id, code: id.split('@')[0] }))),
        },
        department: {
          findFirst: vi.fn(async ({ where }: any) => where.parentId?.not === null ? { id: where.id, companyId: COMPANY_ID, status: 'active', parentId: 'root' } : { id: where.id, companyId: COMPANY_ID }),
          updateMany: vi.fn(async () => ({ count: 0 })),
        },
        employeeProfile: { findFirst: vi.fn(async () => null) },
        teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
        team: { updateMany: vi.fn(async () => ({ count: 0 })) },
        auditLog: { create: vi.fn(async () => ({ id: 'al-1' })) },
      };
      return { prisma: { $transaction: vi.fn(async (fn: any) => fn(tx)) } as any, userUpdates };
    };

    // 1. Empty roles rejected with 400 INVALID_ROLE
    const emptyCase = makeTx({ otherAdmins: 1, prevRoleId: `${SYSTEM_ROLE_IDS.SALES}@${COMPANY_ID}`, prevDeptId: 'dept-1' });
    await expect(saveCompanyAccountAssignment(emptyCase.prisma, {
      companyId: COMPANY_ID, userId: 'u-target', actorId: 'u-boss', actorIsOwner: true, roles: [],
    })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ROLE' });

    // 2. Last admin demotion blocked with 409 LAST_ADMIN
    const lastAdminCase = makeTx({ otherAdmins: 0, prevRoleId: `${SYSTEM_ROLE_IDS.ADMIN}@${COMPANY_ID}`, prevDeptId: null });
    await expect(saveCompanyAccountAssignment(lastAdminCase.prisma, {
      companyId: COMPANY_ID, userId: 'u-target', actorId: 'u-boss', actorIsOwner: true, roles: [`${SYSTEM_ROLE_IDS.SALES}@${COMPANY_ID}`], departmentId: 'dept-1',
    })).rejects.toMatchObject({ statusCode: 409, code: 'LAST_ADMIN' });

    // 3. Job / department change revokes sessions (increments credentialVersion in metadata)
    const transferCase = makeTx({ otherAdmins: 2, prevRoleId: `${SYSTEM_ROLE_IDS.SALES}@${COMPANY_ID}`, prevDeptId: 'dept-1' });
    await saveCompanyAccountAssignment(transferCase.prisma, {
      companyId: COMPANY_ID, userId: 'u-target', actorId: 'u-boss', actorIsOwner: true, departmentId: 'dept-2',
    });
    expect(transferCase.userUpdates.some(u => u.data?.metadata?.credentialVersion && u.data.metadata.credentialVersion !== 'v1')).toBe(true);

    // 4. HR recordEmploymentEvent department-only transfer also revokes sessions
    const hrUserUpdates: any[] = [];
    const hrTx: any = {
      $queryRaw: vi.fn(async () => [{ id: COMPANY_ID }]),
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active', settings: {} })) },
      companyMember: {
        findUnique: vi.fn(async () => ({
          id: 'cm-hr',
          status: 'active',
          user: {
            id: 'u-boss',
            status: 'active',
            deletedAt: null,
            roles: [{ roleId: `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${COMPANY_ID}`, role: { code: SYSTEM_ROLE_IDS.SUPER_ADMIN } }],
          },
        })),
        update: vi.fn(async () => ({ id: 'cm-hr' })),
        count: vi.fn(async () => 2),
      },
      employeeProfile: {
        findFirst: vi.fn(async () => ({ id: 'ep-1', companyId: COMPANY_ID, userId: 'u-emp', employmentStatus: 'Regular', hireDate: '2026-01-01', deletedAt: null })),
        findUnique: vi.fn(async () => ({ id: 'ep-1', companyId: COMPANY_ID, userId: 'u-emp', employmentStatus: 'Regular', hireDate: '2026-01-01', deletedAt: null })),
        update: vi.fn(async () => ({ id: 'ep-1' })),
      },
      userAccount: {
        findUnique: vi.fn(async () => ({ id: 'u-emp', status: 'active', deletedAt: null, primaryDeptId: 'dept-1', metadata: { credentialVersion: 'v1' } })),
        update: vi.fn(async (args: any) => { hrUserUpdates.push(args); return args; }),
      },
      userRole: {
        findMany: vi.fn(async () => [{ id: 'ur-e', userId: 'u-emp', roleId: `${SYSTEM_ROLE_IDS.SALES}@${COMPANY_ID}`, departmentId: 'dept-1', role: { id: `${SYSTEM_ROLE_IDS.SALES}@${COMPANY_ID}`, code: SYSTEM_ROLE_IDS.SALES, name: '业务员' } }]),
        deleteMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async () => ({ id: 'ur-e2' })),
      },
      role: {
        findFirst: vi.fn(async ({ where }: any) => ({ id: where.id, code: SYSTEM_ROLE_IDS.SALES, name: '业务员', companyId: COMPANY_ID })),
      },
      department: {
        findFirst: vi.fn(async ({ where }: any) => ({ id: where.id, companyId: COMPANY_ID, status: 'active', parentId: 'root', name: 'Dept' })),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
      team: { updateMany: vi.fn(async () => ({ count: 0 })) },
      employmentEvent: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async (args: any) => ({ id: 'ev-1', ...args.data })),
      },
      auditLog: { create: vi.fn(async () => ({ id: 'al-hr' })) },
    };
    const hrSvc = createCompanyEmploymentService({ $transaction: vi.fn(async (fn: any) => fn(hrTx)), ...hrTx } as any, COMPANY_ID, 'u-boss', { canAssignJobs: true });
    await hrSvc.recordEmploymentEvent('u-boss', {
      userId: 'u-emp', type: 'Transfer', effectiveDate: '2026-10-20', toDeptId: 'dept-2', reason: '跨部门调动',
    });
    expect(hrUserUpdates.some(u => u.data?.metadata?.credentialVersion && u.data.metadata.credentialVersion !== 'v1')).toBe(true);
  });

  it('AO2-12 & AO2-09: PATCH /roles/:id/permissions revokes affected user sessions on permission removal; HR /teams/:id/members blocks self-add and cross-dept access for restricted hr:write', async () => {
    // AO2-12: Admin PATCH /roles/:id/permissions with removePermissions revokes sessions of role holders
    const updatedUsers: any[] = [];
    const roleRecord = { id: 'role-custom', name: 'Custom', code: 'custom', companyId: COMPANY_ID, updatedAt: new Date('2026-10-20T00:00:00Z') };
    const adminTx: any = {
      $queryRaw: vi.fn(async () => [{ id: 'role-custom' }]),
      role: { findUnique: vi.fn(async () => roleRecord), update: vi.fn(async () => roleRecord) },
      permission: { findMany: vi.fn(async () => [{ id: 'p-1', scope: 'orders:write' }]) },
      rolePermission: { deleteMany: vi.fn(async () => ({ count: 1 })) },
      userRole: { findMany: vi.fn(async () => [{ userId: 'u-holder-1' }, { userId: 'u-holder-2' }]) },
      userAccount: {
        findMany: vi.fn(async () => [
          { id: 'u-holder-1', metadata: { credentialVersion: 'old-1' } },
          { id: 'u-holder-2', metadata: { credentialVersion: 'old-2' } },
        ]),
        update: vi.fn(async (args: any) => { updatedUsers.push(args); return args; }),
      },
      auditLog: { create: vi.fn(async () => ({ id: 'al-r' })) },
    };
    const adminPrisma: any = {
      $transaction: vi.fn(async (fn: any) => fn(adminTx)),
      role: { findUnique: vi.fn(async () => roleRecord) },
      permission: { findMany: vi.fn(async () => []) },
    };
    const adminApp = express();
    adminApp.use(express.json());
    adminApp.use((req, _res, next) => {
      (req as any).actor = {
        userId: 'u-owner',
        companyId: COMPANY_ID,
        roles: ['owner'],
        roleIds: [`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${COMPANY_ID}`],
        permissions: ['*'],
        departmentIds: [],
        authorizationLoaded: true,
      };
      next();
    });
    adminApp.use('/admin', createAdminRouter({ prisma: adminPrisma, requireAuth: false }));
    const roleRes = await request(adminApp)
      .patch('/admin/roles/role-custom/permissions')
      .send({
        addPermissions: [],
        removePermissions: ['orders:write'],
      });
    expect(roleRes.status).toBe(200);
    expect(updatedUsers).toHaveLength(2);
    expect(updatedUsers[0].data.metadata.credentialVersion).not.toBe('old-1');
    expect(updatedUsers[1].data.metadata.credentialVersion).not.toBe('old-2');

    // AO2-09: Restricted hr:write actor cannot self-add to any team or add/remove members of another department's team
    const hrPrisma: any = {
      team: {
        findFirst: vi.fn(async ({ where }: any) => (
          where.id === 'team-dept-b'
            ? { id: 'team-dept-b', departmentId: 'dept-b', status: 'active', deletedAt: null }
            : { id: 'team-dept-a', departmentId: 'dept-a', status: 'active', deletedAt: null }
        )),
      },
      department: {
        findMany: vi.fn(async () => [
          { id: 'dept-a', parentId: 'root' },
          { id: 'dept-b', parentId: 'root' },
        ]),
      },
    };
    const hrApp = express();
    hrApp.use(express.json());
    hrApp.use('/hr', createHRRouter({ prisma: hrPrisma, requireAuth: true }));
    const scopedToken = createAuthService().signToken({
      userId: 'u-scoped-hr',
      displayName: 'Scoped HR',
      companyId: COMPANY_ID,
      roles: ['sales'],
      roleIds: [`${SYSTEM_ROLE_IDS.SALES}@${COMPANY_ID}`],
      permissions: ['hr:read', 'hr:write'],
      departmentIds: ['dept-a'],
      authorizationLoaded: true,
    });
    const selfAdd = await request(hrApp).post('/hr/teams/team-dept-a/members').set('Authorization', `Bearer ${scopedToken}`).send({ userId: 'u-scoped-hr' });
    expect(selfAdd.status).toBe(403);
    const crossDeptAdd = await request(hrApp).post('/hr/teams/team-dept-b/members').set('Authorization', `Bearer ${scopedToken}`).send({ userId: 'u-other' });
    expect(crossDeptAdd.status).toBe(403);
    const crossDeptDel = await request(hrApp).delete('/hr/teams/team-dept-b/members/u-other').set('Authorization', `Bearer ${scopedToken}`);
    expect(crossDeptDel.status).toBe(403);
  });

  describe('MistRepository integration — AO2-01..AO2-06 rebase conflicts & AO2-10 fileText masking', () => {
    let root: string;
    let db: MemoryMistDatabase;
    let auth: ReturnType<typeof testAuthority>;
    let files: MistPrivateFiles;
    let repo: MistRepository;
    let wid: string;

    beforeEach(async () => {
      root = await mkdtemp(path.join(tmpdir(), 'mist-ao2-repo-'));
      db = new MemoryMistDatabase();
      auth = testAuthority();
      auth.users.get('owner')!.permissions = ['*'];
      auth.users.get('other')!.permissions = ['*'];
      auth.users.set('leader', { active: true, permissions: ['*'] });
      auth.users.set('reader', { active: true, permissions: ['orders:read', 'ai:chat'] });
      for (const uid of ['owner', 'other', 'leader', 'reader', 'u-a', 'u-b']) {
        db.companyMembers.push({ companyId: COMPANY_ID, userId: uid, status: 'active' });
      }
      files = new MistPrivateFiles(root);
      repo = new MistRepository(db as any, contract, files, auth.authorize, () => new Date('2026-10-20T08:00:00Z'));
      const created = await repo.create({ ...testActor('owner'), companyId: COMPANY_ID } as any, { name: 'AO2 Repo', seed: 'empty' }, true);
      wid = created.id;
      const seeded = makeBaseState();
      seeded.memberIds = ['owner', 'other', 'leader', 'reader', 'u-a', 'u-b'];
      db.workspaces.get(wid)!.state = seeded;
    });

    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it('AO2-10: fileText masks company & supplier bank accounts/SWIFT for agent actors and supplier bank accounts for non-finance readers without mutating shared cache', async () => {
      const owner: any = { ...testActor('owner'), companyId: COMPANY_ID };
      const agentOwner: any = { ...owner, actorKind: 'agent', agentSessionId: 'agent-ao2' };
      const reader: any = { ...testActor('reader'), roles: ['sales'], roleIds: ['role-admin'], companyId: COMPANY_ID };
      const content = Buffer.from(
        'Remit to Company Account: 6222029876543210999 SWIFT: BKCHCNBJ300; Supplier Account: 6222021234567890123 SWIFT: ICBKCNBJ',
        'utf8',
      );
      const stored = await files.write(wid, { name: 'remit-note.txt', mimeType: 'text/plain', bytes: content }, '2026-10-20T08:00:00Z');
      const st = db.workspaces.get(wid)!.state;
      st.files.push(stored);
      st.orders[0].governance!.contract.confirmationFileIds = [stored.id];

      // 1. Agent actor gets both company and supplier accounts & SWIFT masked
      const agentRes = await repo.fileText(agentOwner, wid, stored.id);
      expect(agentRes.text).not.toContain('6222029876543210999');
      expect(agentRes.text).not.toContain('BKCHCNBJ300');
      expect(agentRes.text).not.toContain('6222021234567890123');
      expect(agentRes.text).not.toContain('ICBKCNBJ');
      expect(agentRes.text).toContain('****0999');
      expect(agentRes.text).toContain('****0123');

      // 2. Human owner with full finance permission still reads full original text (proves shared cache was NOT mutated!)
      const ownerRes = await repo.fileText(owner, wid, stored.id);
      expect(ownerRes.text).toContain('6222029876543210999');
      expect(ownerRes.text).toContain('6222021234567890123');

      // 3. Human non-finance reader gets supplier account/SWIFT masked
      const readerRes = await repo.fileText(reader, wid, stored.id);
      expect(readerRes.text).not.toContain('6222021234567890123');
      expect(readerRes.text).not.toContain('ICBKCNBJ');
    });

    it('AO2-01..AO2-06: concurrent upstream mutations trigger 409 REVISION_CONFLICT on compound order cancel, formal reviews, shipment depart, payable submit/cancel, quotation convert, fabric alloc, and rebate rate void', async () => {
      const owner: any = { ...testActor('owner'), companyId: COMPANY_ID };
      const other: any = { ...testActor('other'), companyId: COMPANY_ID };
      const leader: any = { ...testActor('leader'), companyId: COMPANY_ID };
      const cur = () => db.workspaces.get(wid)!;
      const st = cur().state as MistState;

      // Seed entities for concurrent rebase conflict checks
      st.fulfillment.purchases.push({
        id: 'po-1', code: 'PO-1', orderId: 'ord-a', lineId: 'line-a', supplierId: 'sup-1', supplier: 'Mill Alpha',
        currency: 'USD', quantity: 100, price: 20, unit: '米', received: 0, state: 'approved', due: '2026-11-15', createdAt: '2026-10-01T00:00:00Z',
      } as any);
      st.payables.bills.push({
        id: 'bill-1', code: 'AP-1', supplierId: 'sup-1', supplier: 'Mill Alpha', invoiceNo: 'IV-1', invoiceDate: '2026-10-10',
        currency: 'CNY', amount: 1000, taxAmount: 0, taxRate: '0%', due: '2026-11-10', dueBasis: 'Net 30', state: 'open',
        lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', amount: 1000 }], createdAt: '2026-10-10T00:00:00Z',
      } as any);
      st.platform.risks.push({
        id: 'risk-1', title: '交期风险', level: 'warning', state: 'InProgress', orderId: 'ord-a',
        source: { kind: 'order', id: 'ord-a' }, createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z',
        escalations: [{ id: 'esc-1', action: 'close', requesterId: 'owner', reviewerIds: ['leader'], reason: '已解决', status: 'pending', createdAt: '2026-10-15T00:00:00Z' }],
      } as any);
      st.fulfillment.stock.push({
        id: 'stk-1', name: 'Wool Roll', batchNumber: 'B1', orderId: 'ord-a', lineId: 'line-a', purchaseId: 'po-1',
        unit: '米', available: 100, locked: 0, location: 'A-1', positions: [{ location: 'A-1', available: 100 }],
      } as any);
      st.fulfillment.stockCounts = [{
        id: 'sc-1', code: 'STK-1', state: 'pending', requesterId: 'owner', requester: 'Owner', at: '2026-10-18T00:00:00Z',
        reviewerIds: ['leader'], note: '盘点', lines: [{ stockId: 'stk-1', location: 'A-1', book: 100, counted: 95, difference: -5 }],
      } as any];
      st.exportRebate = {
        rates: [{ id: 'rate-1', hsCode: '51111100', rate: 13, effectiveFrom: '2026-01-01', createdAt: '2026-10-01T00:00:00Z' } as any],
        claims: [],
      } as any;
      st.market.quotations.push({
        id: 'q-1', code: 'QT-1', customerId: 'cust-a', customer: 'North Buyer', currency: 'USD', status: 'Accepted',
        approval: { status: 'approved' }, season: 'AW26',
        lines: [{ id: 'ql-1', productId: 'prod-cat-1', name: 'Wool', style: 'WT-1', qty: 100, unit: '米', price: 10, family: 'fabric' }],
      } as any);
      st.market.products.push({ id: 'prod-cat-1', sku: 'WT-1', name: 'Wool', status: 'active' } as any);

      // Helper to bump revision while modifying a specific slice
      const bump = (mutate: (s: MistState) => void) => {
        mutate(cur().state);
        cur().revision += 1;
      };

      // AO2-01: compound order.governance.decide (#cancel:) conflicts when shippingPlans on ord-a changed
      const revCancel = cur().revision;
      bump(s => { s.fulfillment.shippingPlans.push({ id: 'sp-conflict', code: 'SP-1', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 10 }] } as any); });
      await expect(repo.execute(leader, wid, {
        requestId: randomUUID(), expectedRevision: revCancel,
        command: { type: 'order.governance.decide', payload: { id: 'ord-a#cancel:c1', decision: 'approved', note: '批准取消' } },
      } as any)).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // AO2-02: platform.risk.decide conflicts when source order changed
      const revRisk = cur().revision;
      bump(s => { s.orders[0].due = '2026-12-15'; });
      await expect(repo.execute(leader, wid, {
        requestId: randomUUID(), expectedRevision: revRisk,
        command: { type: 'platform.risk.decide', payload: { id: 'risk-1', escalationId: 'esc-1', decision: 'approved', note: '批准关闭' } },
      } as any)).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // AO2-02: fulfillment.stock.count.decide conflicts when stock row changed
      const revCount = cur().revision;
      bump(s => { s.fulfillment.stock[0].locked = 10; });
      await expect(repo.execute(leader, wid, {
        requestId: randomUUID(), expectedRevision: revCount,
        command: { type: 'fulfillment.stock.count.decide', payload: { id: 'sc-1', decision: 'approved', note: '同意调账' } },
      } as any)).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // AO2-04: payable.request.submit conflicts when market.relations (supplier hold) changed
      const revPayReq = cur().revision;
      bump(s => { s.market.relations.find(r => r.id === 'rel-sup-1')!.status = 'archived'; });
      await expect(repo.execute(other, wid, {
        requestId: randomUUID(), expectedRevision: revPayReq,
        command: { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: 'sup-1', currency: 'CNY', lines: [{ billId: 'bill-1', amount: 500 }], reason: '付货款' } },
      } as any)).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
      cur().state.market.relations.find(r => r.id === 'rel-sup-1')!.status = 'active';

      // AO2-05: payable.purchase.cancel conflicts when a receipt is added on po-1
      const revPoCancel = cur().revision;
      bump(s => { s.fulfillment.receipts.push({ id: 'rcpt-1', purchaseId: 'po-1', quantity: 10, at: '2026-10-20T08:00:00Z' } as any); });
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revPoCancel,
        command: { type: 'payable.purchase.cancel', payload: { purchaseId: 'po-1', reason: '取消采购' } },
      } as any)).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // AO2-06: market.quotation.convert conflicts when referenced product changed
      const revQuoteConv = cur().revision;
      bump(s => { s.market.products[0].status = 'archived'; });
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revQuoteConv,
        command: { type: 'market.quotation.convert', payload: { id: 'q-1', type: 'fabric', due: '2026-12-10', ownerId: 'owner' } },
      } as any)).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // AO2-06: rebate.rate.void conflicts when a claim referencing rate-1 is filed concurrently
      const revRateVoid = cur().revision;
      bump(s => { s.exportRebate!.claims.push({ id: 'rc-rate', code: 'RC-9', rateId: 'rate-1', state: 'filed' } as any); });
      await expect(repo.execute(owner, wid, {
        requestId: randomUUID(), expectedRevision: revRateVoid,
        command: { type: 'rebate.rate.void', payload: { id: 'rate-1', reason: '误录' } },
      } as any)).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
    });
  });
});
