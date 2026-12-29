import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TokenPayload } from '../auth/tokenService';
import {
  applyMistCommand,
  createMistState,
  getMistReviewTasks,
  mistCommandPermission,
  normalizeMistState,
  type MistContext,
  type MistState,
} from '../shared/mistWorkspace';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { projectState } from './access';
import { restrictedSensitiveFiles, type FilePrivacyContext } from './filePrivacy';
import { applyDataScope, type MistDataScope } from '../shared/mistDataScopeCore';
import { shipmentCancelBlockers } from '../shared/mistFulfillment';
import { MAX_STOCK_MOVEMENTS } from '../shared/mistStockOperations';
import { MAX_CRM_FOLLOWUPS, MAX_CRM_OPPORTUNITIES } from '../shared/mistCrm';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';

const NOW = '2026-10-20T08:00:00Z';
const COMPANY_ID = '33333333-3333-4333-8333-333333333333';

function makeActor(id: string, permissions: string[], extra: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: id,
    email: `${id}@demo.local`,
    displayName: id,
    roles: ['member'],
    permissions: permissions as any,
    authorizationLoaded: true,
    companyId: COMPANY_ID,
    ...extra,
  };
}

function makeCtx(actorId = 'u-1', actorName = 'User One'): MistContext {
  let n = 0;
  return {
    id: () => `az2-${++n}`,
    consumeBusinessNumber: (p: string) => `${p}-2026-${String(++n).padStart(4, '0')}`,
    now: NOW,
    actorId,
    actorName,
    members: [
      { id: 'u-1', name: 'User One', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-2', name: 'User Two', active: true, groups: ['fabric', 'garment'] },
    ],
  };
}

describe('Wave AZ2 Backend 0-DDL Deep Hardening', () => {
  it('AZ2-01: listReviews binds ROW_SCOPE so cross-group manual history quotation details are stripped on /api/mist/reviews', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mist-az2-01-'));
    try {
      const db = new MemoryMistDatabase();
      const auth = testAuthority();
      const mgrScopes = [
        'quotations:read', 'quotations:approve', 'orders:read', 'customers:read',
        'pricing:read', 'sensitive:cost', 'sensitive:profit',
      ];
      auth.users.set('u-mgr-a', { active: true, permissions: mgrScopes as any });
      auth.users.set('u-sales-a', { active: true, permissions: ['quotations:read', 'quotations:write'] as any });
      auth.users.set('u-sales-b', { active: true, permissions: ['quotations:read', 'quotations:write'] as any });
      db.companyMembers.push(
        { companyId: COMPANY_ID, userId: 'u-mgr-a', status: 'active' },
        { companyId: COMPANY_ID, userId: 'u-sales-a', status: 'active' },
        { companyId: COMPANY_ID, userId: 'u-sales-b', status: 'active' },
      );
      db.departments.push(
        { id: 'dept-a', companyId: COMPANY_ID, parentId: null, headId: 'u-mgr-a' },
        { id: 'dept-b', companyId: COMPANY_ID, parentId: null, headId: null },
      );
      db.userDepartments.set('u-mgr-a', 'dept-a');
      db.userDepartments.set('u-sales-a', 'dept-a');
      db.userDepartments.set('u-sales-b', 'dept-b');

      const ctx = makeCtx('u-sales-a', 'Sales A');
      const state = createMistState(ctx, 'empty');
      state.customers.push(
        { id: 'cust-a', name: 'Cust A', code: 'CA', country: 'US', city: 'NY', industry: 'Apparel', owner: 'Sales A', ownerId: 'u-sales-a', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: '面料', creditLimit: 10000, since: '2026-01-01' },
        { id: 'cust-b', name: 'Cust B Secret', code: 'CB', country: 'DE', city: 'Berlin', industry: 'Apparel', owner: 'Sales B', ownerId: 'u-sales-b', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: '面料', creditLimit: 10000, since: '2026-01-01' },
      );
      state.market.quotations.push(
        {
          id: 'qt-b-hist', code: 'QT-B-HIST', rootId: 'qt-b-hist', revision: 1, customerId: 'cust-b', customer: 'Cust B Secret',
          currency: 'USD', status: 'Accepted', ownerId: 'u-sales-b', owner: 'Sales B', validUntil: '2026-12-31',
          createdAt: NOW, updatedAt: NOW, lines: [{ id: 'ql-b', name: 'Secret Fabric', qty: 100, unit: 'm', price: 9.99, amount: 999 }],
          amount: 999,
        } as any,
        {
          id: 'qt-a-pending', code: 'QT-A-1', rootId: 'qt-a-pending', revision: 1, customerId: 'cust-a', customer: 'Cust A',
          currency: 'USD', status: 'Pending', ownerId: 'u-sales-a', owner: 'Sales A', validUntil: '2026-12-31',
          createdAt: NOW, updatedAt: NOW, lines: [{ id: 'ql-a', name: 'Normal Fabric', qty: 100, unit: 'm', price: 12, amount: 1200 }],
          amount: 1200,
          costingSnapshots: [{
            id: 'snap-b-1',
            historyEvidence: { source: { quotationId: 'qt-b-hist', customerId: 'cust-b' } },
          }],
          approval: {
            status: 'pending',
            roundId: 'rnd-1',
            submittedAt: NOW,
            submittedBy: 'Sales A',
            submittedById: 'u-sales-a',
            reviewerIds: ['u-mgr-a'],
            requiresApproval: true,
            details: [
              { label: '报价金额', value: '1200 USD' },
              { label: '人工历史依据', value: 'snap-b-1; 引用 QT-B-HIST 历史单价 9.99 USD/m 机密条款' },
            ],
            fileIds: [],
          },
        } as any,
      );
      (state as any).reviewerIds = ['u-mgr-a'];
      (state as any).memberIds = ['u-sales-a', 'u-mgr-a', 'u-sales-b'];

      const wsId = randomUUID();
      db.workspaces.set(wsId, {
        id: wsId,
        slug: `company@${COMPANY_ID}`,
        name: 'Company AZ2',
        ownerId: 'u-owner',
        companyId: COMPANY_ID,
        revision: 1,
        state,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      });

      const repo = new MistRepository(
        db,
        { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
        new MistPrivateFiles(dir),
        auth.authorize,
        () => new Date(NOW),
      );
      const mgrA: any = {
        userId: 'u-mgr-a',
        displayName: 'Mgr A',
        roles: [],
        roleIds: [`${SYSTEM_ROLE_IDS.SALES_MANAGER}@${COMPANY_ID}`],
        departmentIds: ['dept-a'],
        companyId: COMPANY_ID,
        scopes: mgrScopes,
        authorizationLoaded: true,
      };
      const reviews = await repo.listReviews(mgrA);
      const target = reviews.find(r => r.entityId === 'qt-a-pending');
      expect(target).toBeTruthy();
      const detailText = (target!.details || []).map(d => `${d.label}:${d.value}`).join('\n');
      expect(detailText).not.toContain('9.99 USD/m');
      expect(detailText).not.toContain('QT-B-HIST');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AZ2-02: strips fabricCostSnapshotId and pricing equation params when actor has sensitive:profit without sensitive:cost', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.platform.pricing = [{
      id: 'pt-1',
      code: 'PT-001',
      productName: 'Wool',
      currency: 'USD',
      finalUnitPrice: 15.5,
      purchaseCostCny: 62.5,
      netUsdCost: 8.5,
      profitAmount: 7,
      profitMargin: 0.45,
      commissionAmount: 0.5,
      fabricCostSnapshotId: 'fcs-secret-1',
      refundRate: 0.13,
      exchangeRate: 7.2,
      commissionRate: 0.03,
      createdAt: NOW,
    } as any];

    const actor = makeActor('u-profit-no-cost', ['pricing:read', 'sensitive:profit']);
    const projected = projectState(state, actor, () => createMistState(ctx, 'empty')).state;
    const trial = projected.platform.pricing[0] as any;
    expect(trial.costMasked).toBe(true);
    expect(trial.fabricCostSnapshotId).toBeUndefined();
    expect(trial.refundRate).toBeUndefined();
    expect(trial.exchangeRate).toBeUndefined();
    expect(trial.commissionRate).toBeUndefined();
    expect(trial.purchaseCostCny).toBeUndefined();
  });

  it('AZ2-03: strips confidential supplierId/supplierCode on market.products and masks product source events without suppliers:read', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.market.products.push({
      id: 'prod-1',
      sku: 'SKU-01',
      name: 'Merino Fabric',
      supplierId: 'sup-secret-1',
      supplierCode: 'MILL-XYZ',
      cost: '85 CNY',
      sources: [{ id: 'src-1', supplierId: 'sup-secret-1', supplierCode: 'MILL-XYZ', price: '85 CNY', quoteTerms: 'EXW', note: '单价 85' }],
      priceHistory: [{ id: 'ph-1', supplierId: 'sup-secret-1', from: '80', to: '85', at: NOW, actor: 'User One' }],
    } as any);
    state.events.unshift({
      id: 'ev-p1',
      entityType: 'product',
      entityId: 'prod-1',
      actor: 'User One',
      at: NOW,
      text: '登记供应来源 机密纺纱厂有限公司：85 CNY/m',
      fileIds: [],
    });

    const actor = makeActor('u-prod-only', ['products:read', 'pricing:read', 'sensitive:cost']);
    const projected = projectState(state, actor, () => createMistState(ctx, 'empty')).state;
    const prod = projected.market.products[0] as any;
    expect(prod.supplierId).toBe('');
    expect(prod.supplierCode).toBe('');
    expect(prod.supplierMasked).toBe(true);
    expect(prod.sources[0].supplierId).toBe('');
    expect(prod.sources[0].supplierCode).toBe('');
    expect(prod.sources[0].supplierMasked).toBe(true);
    expect(prod.priceHistory[0].supplierId).toBe('');
    expect(prod.priceHistory[0].supplierMasked).toBe(true);
    const ev = projected.events.find(e => e.id === 'ev-p1')!;
    expect(ev.text).not.toContain('机密纺纱厂有限公司');
  });

  it('AZ2-04: denies legacy supplier bill attachments without inline sha256 when disk digest or unavailable marker exists in context', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.files.push({ id: 'f-legacy-bill', name: 'bill.pdf', mime: 'application/pdf', size: 1234, uploadedAt: NOW } as any);
    state.payables = {
      ...(state.payables || {}),
      bills: [{
        id: 'b-1', code: 'AP-1', supplierId: 'sup-1', supplier: 'Mill', invoiceType: 'vat-normal',
        invoiceNo: 'N-1', invoiceDate: '2026-10-10', due: '2026-11-10', currency: 'CNY',
        amount: 1000, taxAmount: 0, state: 'open', lines: [], fileIds: ['f-legacy-bill'],
        note: '', registeredAt: NOW, registeredBy: 'Fin',
      } as any],
      payments: [], settlements: [], requests: [], plans: [], deductions: [],
    } as any;

    const lowPriv = makeActor('u-sales', ['orders:read']);
    const digestCtx: FilePrivacyContext = { current: state, digests: new Map([['f-legacy-bill', 'a'.repeat(64)]]), unavailable: new Set() };
    expect(restrictedSensitiveFiles(state, lowPriv, 'u-owner', digestCtx).has('f-legacy-bill')).toBe(true);

    const unavailCtx: FilePrivacyContext = { current: state, digests: new Map(), unavailable: new Set(['f-legacy-bill']) };
    expect(restrictedSensitiveFiles(state, lowPriv, 'u-owner', unavailCtx).has('f-legacy-bill')).toBe(true);
  });

  it('AZ2-05: applyDataScope strips aliases/holdHistoryKeys/hold.actor and preserves frozen reason on out-of-scope customer relations', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.customers.push({
      id: 'cust-other', name: 'Other Cust', code: 'OC', country: 'US', city: 'LA', industry: 'Apparel',
      owner: 'Other', ownerId: 'u-other', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB',
      categories: '成衣', creditLimit: 10000, since: '2026-01-01',
    });
    state.market.relations.push({
      id: 'rel-other',
      category: 'Customer',
      customerId: 'cust-other',
      name: 'Other Cust',
      status: 'active',
      aliases: ['Secret Parent Holding'],
      contacts: [{ id: 'c1', name: 'Secret Contact' }],
      fileIds: ['f1'],
      screenings: [{ id: 's1' }],
      note: 'Secret note',
      hold: { reason: '逾期欠款 50 万美金', at: NOW, actor: '财务张经理', fileIds: ['f-hold'] },
      holdHistory: [{ action: 'freeze', reason: '逾期', at: NOW, actor: '财务张经理' }],
      holdHistoryKeys: ['hk-1'],
    } as any);

    const scope: MistDataScope = {
      userIds: ['u-1'],
      departmentIds: [],
      teamIds: [],
      sharedEntityIds: new Map(),
      readonlyEntityIds: new Map(),
      teamOriginByEntity: new Map(),
    } as any;
    const scoped = applyDataScope(state, scope, 'u-1');
    const rel = scoped.market.relations.find(r => r.id === 'rel-other') as any;
    expect(rel).toBeTruthy();
    expect(rel.aliases).toEqual([]);
    expect(rel.holdHistoryKeys).toEqual([]);
    expect(rel.hold.reason).toBe('往来已冻结');
    expect(rel.hold.actor).toBe('');
    expect(rel.hold.fileIds).toEqual([]);
  });

  it('AZ2-06: shipmentCancelBlockers blocks cancelling shipment with active expenses, and cost.expense.payable rejects cancelled shipments', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.orders.push({ id: 'o-1', code: 'SO-1', customerId: 'c-1', customer: 'Cust', type: 'garment', season: 'AW26', currency: 'USD', amount: 1000, qty: 10, due: '2026-12-01', owner: 'User One', ownerId: 'u-1', state: '生产中', tone: 'accent', progress: 10, createdAt: NOW, governance: { status: 'approved', contract: { kind: 'external' } } } as any);
    state.market.suppliers.push({ id: 'sup-fwd', name: 'Forwarder Co', status: 'active' } as any);
    state.fulfillment.shipments.push({ id: 'sh-1', code: 'SHP-1', state: 'preparing', lines: [{ orderId: 'o-1', lineId: 'l-1', quantity: 10 }], createdAt: NOW } as any);
    state.orderCosts = {
      expenses: [{
        id: 'exp-1', code: 'FY-2026-0001', category: 'freight', vendor: 'Forwarder Co', ref: 'INV-F1',
        date: '2026-10-15', currency: 'USD', amount: 300, note: '', scope: 'shipment', shipmentId: 'sh-1', shipmentCode: 'SHP-1',
        basis: 'equal', shares: [{ orderId: 'o-1', amount: 300 }], createdAt: NOW, createdBy: 'User One', createdById: 'u-1',
      } as any],
    };

    const blockers = shipmentCancelBlockers(state, state.fulfillment.shipments[0]);
    expect(blockers.some(b => b.includes('未作废的出运费用'))).toBe(true);

    state.fulfillment.shipments[0].state = 'cancelled';
    expect(() => applyMistCommand(state, {
      type: 'cost.expense.payable',
      payload: { id: 'exp-1', supplierId: 'sup-fwd', invoiceNo: 'INV-F1', due: '2026-11-15' },
    } as any, ctx)).toThrow(/已取消的出运/);
  });

  it('AZ2-07 & AZ2-08 & AZ2-12: blocks silent stale rebase on market.season.review, market.lookbook.status, concurrent quotation chain fork, and CRM collection rebase', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mist-az2-rebase-'));
    try {
      const db = new MemoryMistDatabase();
      const auth = testAuthority();
      const ownerScopes = getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN);
      auth.users.set('u-1', { active: true, permissions: ownerScopes as any });

      const ctx = makeCtx('u-1', 'User One');
      const state = createMistState(ctx, 'empty');
      state.customers.push({ id: 'cust-1', name: 'Cust 1', code: 'C1', country: 'US', city: 'NY', industry: 'Apparel', owner: 'User One', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: '成衣', creditLimit: 100000, since: '2026-01-01' });
      state.market.seasons.push({ id: 'sea-1', code: 'AW26', name: 'AW26', status: 'Active', createdAt: NOW } as any);
      state.market.products.push({ id: 'prod-1', sku: 'SKU-1', name: 'Coat', category: '成衣', status: 'active', unit: '件', currency: 'USD', cost: '10', createdAt: NOW } as any);
      state.market.lookbooks.push({ id: 'lb-1', code: 'LB-1', title: 'AW26 Book', seasonId: 'sea-1', status: 'Draft', productIds: ['prod-1'], snapshots: [], createdAt: NOW } as any);
      state.market.quotations.push({
        id: 'qt-v1', code: 'QT-001', rootId: 'qt-v1', revision: 1, customerId: 'cust-1', customer: 'Cust 1',
        currency: 'USD', status: 'Sent', ownerId: 'u-1', owner: 'User One', validUntil: '2026-12-31',
        createdAt: NOW, updatedAt: NOW, lines: [{ id: 'ql-1', productId: 'prod-1', name: 'Coat', qty: 10, unit: 'pcs', price: 20, amount: 200 }],
        amount: 200,
      } as any);
      state.orders.push({
        id: 'o-1', code: 'SO-1', customerId: 'cust-1', customer: 'Cust 1', type: 'garment', season: 'AW26',
        currency: 'USD', amount: 1000, qty: 10, due: '2026-12-01', owner: 'User One', ownerId: 'u-1',
        state: '生产中', tone: 'accent', progress: 50, createdAt: NOW,
        governance: { status: 'approved', contract: { kind: 'external' } },
      } as any);
      state.invoices.push({
        id: 'inv-1', code: 'INV-001', orderId: 'o-1', customerId: 'cust-1', customer: 'Cust 1',
        currency: 'USD', amount: 1000, open: 1000, due: '2026-10-10', createdAt: NOW,
      } as any);
      state.receipts.push({
        id: 'rec-1', code: 'RC-1', payer: 'Cust 1', customerId: 'cust-1', customer: 'Cust 1', currency: 'USD',
        amount: 500, remaining: 500, date: '2026-10-19', ref: 'REF-1', createdAt: NOW, actor: 'User One',
      } as any);

      const wsId = randomUUID();
      db.workspaces.set(wsId, {
        id: wsId, slug: 'ws-az2-rebase', name: 'Rebase Co', ownerId: 'u-1', companyId: null,
        revision: 1, state, createdAt: new Date(NOW), updatedAt: new Date(NOW),
      });

      const repo = new MistRepository(
        db,
        { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
        new MistPrivateFiles(dir),
        auth.authorize,
        () => new Date(NOW),
      );
      const owner: any = {
        userId: 'u-1',
        displayName: 'User One',
        roles: ['owner'],
        roleIds: [],
        departmentIds: [],
        permissions: ownerScopes,
        authorizationLoaded: true,
      };

      // Advance revision 1 -> 2 with an unrelated task
      await repo.execute(owner, wsId, {
        requestId: 'req-bump-1', expectedRevision: 1,
        command: { type: 'task.save', payload: { title: 'Unrelated', due: '2026-10-25', assigneeId: 'u-1' } },
      });

      // AZ2-07: stale revision 1 for market.season.review & market.lookbook.status MUST reject 409 CONFLICT
      await expect(repo.execute(owner, wsId, {
        requestId: 'req-sea-rev', expectedRevision: 1,
        command: { type: 'market.season.review', payload: { id: 'sea-1', summary: 'Review' } } as any,
      })).rejects.toMatchObject({ status: 409 });

      await expect(repo.execute(owner, wsId, {
        requestId: 'req-lb-stat', expectedRevision: 1,
        command: { type: 'market.lookbook.status', payload: { id: 'lb-1', status: 'Prepared' } } as any,
      })).rejects.toMatchObject({ status: 409 });

      // AZ2-08: User A creates a new quotation at rev 2 -> rev 3; User B tries to save a new quotation at stale rev 2 -> MUST reject 409 via ['k:market','k:quotations'] read key
      await repo.execute(owner, wsId, {
        requestId: 'req-qt-new-a', expectedRevision: 2,
        command: {
          type: 'market.quotation.save',
          payload: {
            input: {
              customerId: 'cust-1', currency: 'USD', season: 'AW26', validUntil: '2026-12-31',
              deliveryTerms: 'FOB Shanghai', paymentTerms: 'T/T 30', note: '',
              lines: [{ productId: 'prod-1', style: 'COAT-01', name: 'Coat', specification: '100% Wool', qty: '10', unit: '件', price: '22', cost: '10' }],
            },
          },
        } as any,
      });
      await expect(repo.execute(owner, wsId, {
        requestId: 'req-qt-new-b', expectedRevision: 2,
        command: {
          type: 'market.quotation.save',
          payload: {
            input: {
              customerId: 'cust-1', currency: 'USD', season: 'AW26', validUntil: '2026-12-31',
              deliveryTerms: 'FOB Shanghai', paymentTerms: 'T/T 30', note: '',
              lines: [{ productId: 'prod-1', style: 'COAT-01', name: 'Coat', specification: '100% Wool', qty: '10', unit: '件', price: '25', cost: '10' }],
            },
          },
        } as any,
      })).rejects.toMatchObject({ status: 409 });

      // AZ2-12: Finance reconciles inv-1 at rev 3 -> rev 4; stale rev 3 CRM collection followUp on inv-1 MUST reject 409
      await repo.execute(owner, wsId, {
        requestId: 'req-rec-1', expectedRevision: 3,
        command: { type: 'finance.reconcile', payload: { receiptId: 'rec-1', invoiceId: 'inv-1', amount: 500 } } as any,
      });
      await expect(repo.execute(owner, wsId, {
        requestId: 'req-crm-col', expectedRevision: 3,
        command: {
          type: 'crm.followUp.save',
          payload: {
            customerId: 'cust-1', method: 'call', content: '催款', at: '2026-10-20T07:00:00Z',
            link: { kind: 'invoice', id: 'inv-1' },
            collection: { level: 1, promisedDate: '2026-10-30', promisedAmount: '400' },
          },
        } as any,
      })).rejects.toMatchObject({ status: 409 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AZ2-09: bambook-dev-proxy.py rejects CGNAT 100.64.0.0/10, localhost/private node servers, enforces insecure=False, and adds private/CGNAT reject rule', () => {
    const scriptPath = path.resolve(process.cwd(), '../scripts/deploy/bambook-dev-proxy.py');
    const pyCode = `
import importlib.util, ipaddress, sys
spec = importlib.util.spec_from_file_location('proxy_mod', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

assert not mod._is_public_ip(ipaddress.ip_address('100.100.100.200'))
assert not mod._is_public_ip(ipaddress.ip_address('100.64.0.1'))
assert not mod._is_public_ip(ipaddress.ip_address('::ffff:100.100.100.200'))
assert mod._is_public_ip(ipaddress.ip_address('1.1.1.1'))

for bad in ('127.0.0.1', '::1', 'localhost', '100.100.100.200', '10.0.0.5', '192.168.1.1'):
    try:
        mod._validate_outbound_server(bad)
        raise AssertionError(f'should reject {bad}')
    except ValueError:
        pass

sr = mod.from_shadowrocket({'type': 'trojan', 'host': 'edge.example.com', 'port': 443, 'password': 'pw'})
assert sr['tls']['insecure'] is False

try:
    mod.build([{'type': 'socks', 'server': '127.0.0.1', 'server_port': 8081}])
    raise AssertionError('build should reject 127.0.0.1')
except ValueError:
    pass
cfg = mod.build([{'type': 'socks', 'server': '1.1.1.1', 'server_port': 443}])
reject_rules = [r for r in cfg['route']['rules'] if r.get('action') == 'reject']
assert len(reject_rules) == 1
assert '100.64.0.0/10' in reject_rules[0]['ip_cidr']
assert '127.0.0.0/8' in reject_rules[0]['ip_cidr']
print('PROXY_OK')
`;
    const out = execFileSync('python3', ['-c', pyCode, scriptPath], { encoding: 'utf-8' });
    expect(out.trim()).toBe('PROXY_OK');
  });

  it('AZ2-10: enforces calendar cap inside scheduleCrmFollowUp and array caps on crm.followUps, crm.opportunities, and platform.risks', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.customers.push({ id: 'cust-1', name: 'Cust 1', code: 'C1', country: 'US', city: 'NY', industry: 'Apparel', owner: 'User One', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: '成衣', creditLimit: 100000, since: '2026-01-01' });

    const calFull: MistState = { ...state, calendar: Array.from({ length: 5000 }, (_, i) => ({ id: `c-${i}`, title: 'E', date: '2026-10-20', time: '09:00' })) as any };
    expect(() => applyMistCommand(calFull, {
      type: 'crm.followUp.save',
      payload: { customerId: 'cust-1', method: 'call', content: 'Hi', at: '2026-10-20T07:00:00Z', nextDate: '2026-10-25' },
    } as any, ctx)).toThrow(/上限/);

    const fuFull: MistState = { ...state, crm: { ...state.crm, followUps: new Array(MAX_CRM_FOLLOWUPS).fill({ id: 'f' }) as any } };
    expect(() => applyMistCommand(fuFull, {
      type: 'crm.followUp.save',
      payload: { customerId: 'cust-1', method: 'call', content: 'Hi', at: '2026-10-20T07:00:00Z' },
    } as any, ctx)).toThrow(/上限/);

    const oppFull: MistState = { ...state, crm: { ...state.crm, opportunities: new Array(MAX_CRM_OPPORTUNITIES).fill({ id: 'op' }) as any } };
    expect(() => applyMistCommand(oppFull, {
      type: 'crm.opportunity.save',
      payload: { input: { customerId: 'cust-1', title: 'New Opp', domain: 'garment', amount: '100', currency: 'USD', expectedDate: '2026-12-01', ownerId: 'u-1' } },
    } as any, ctx)).toThrow(/上限/);

    const riskFull: MistState = { ...state, platform: { ...state.platform, risks: new Array(5000).fill({ id: 'rk' }) as any } };
    expect(() => applyMistCommand(riskFull, {
      type: 'platform.risk.save',
      payload: { type: 'delivery', level: 'warning', source: { kind: 'customer', id: 'cust-1' }, owner: 'User One', title: 'Risk', basis: 'Delay' },
    } as any, { ...ctx, authority: { risk: { all: true } } } as any)).toThrow(/上限/);
  });

  it('AZ2-11: allows fulfillment.stock.transfer.receive when stockMovements is at MAX_STOCK_MOVEMENTS so in-transit goods never deadlock', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.fulfillment.warehouses = [
      { id: 'wh-a', code: 'WH-A', name: 'Main WH', active: true } as any,
      { id: 'wh-b', code: 'WH-B', name: 'East WH', active: true } as any,
    ];
    state.fulfillment.stock.push({
      id: 'stk-1', code: 'STK-1', name: 'Fabric Roll', unit: 'm', available: 50,
      warehouseId: 'wh-a', location: 'A-1', positions: [{ location: 'A-1', available: 50 }], createdAt: NOW,
    } as any);
    state.fulfillment.stockMovements = new Array(MAX_STOCK_MOVEMENTS - 1).fill({
      id: 'mv-fill', stockId: 'stk-1', kind: 'in', quantity: 1, location: 'A-1', person: 'User One', note: '', at: NOW, actor: 'User One',
    }) as any;

    const transferred = applyMistCommand(state, {
      type: 'fulfillment.stock.transfer',
      payload: { stockId: 'stk-1', quantity: 50, toWarehouseId: 'wh-b', toLocation: 'B-2', carrier: 'SF', note: 'transfer out' },
    } as any, ctx);
    expect(transferred.state.fulfillment.stockMovements.length).toBe(MAX_STOCK_MOVEMENTS);
    const trfId = transferred.state.fulfillment.stockTransfers![0].id;

    const res = applyMistCommand(transferred.state, {
      type: 'fulfillment.stock.transfer.receive',
      payload: { id: trfId, note: '已点收入库' },
    } as any, ctx);
    expect(res.state.fulfillment.stockTransfers![0].state).toBe('received');
    expect(res.state.fulfillment.stock[0].available).toBe(50);
  });
});
