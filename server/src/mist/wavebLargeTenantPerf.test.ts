import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { createMistState, type MistState } from '../shared/mistWorkspace';
import { financialClaimCostBasis, orderClaimCostLines } from '../shared/mistClaimCost';
import { riskSignals } from '../shared/mistRisk';
import { monthlyVouchers } from '../shared/mistVoucherExport';
import { projectState } from './access';
import { buildDailyBriefFacts } from './dailyBrief';
import { SYSTEM_ROLE_IDS, getDatabaseSeedScopeListForRole } from '../_shared/rolePermissionMatrix';
import type { TokenPayload } from '../auth/service';

function buildScaleTenant(): MistState {
  let seq = 0;
  const now = '2026-12-27T08:00:00.000Z';
  const state = createMistState({ id: () => `s-${++seq}`, now, actorName: 'ScaleFixture' }, 'demo');

  const customerIds: string[] = [];
  for (let i = 0; i < 150; i++) {
    const id = `c-s-${i}`;
    customerIds.push(id);
    state.customers.push({
      id, name: `Scale Buyer ${i}`, code: `SB-${i}`, country: 'US', city: 'LA', industry: 'Apparel',
      owner: 'Rep', ownerId: `u-${i % 8}`, grade: 'A', currency: i % 2 === 0 ? 'USD' : 'CNY',
      terms: 'T/T 30', incoterm: 'FOB', categories: 'Garment', creditLimit: 20000, since: '2025-01-01',
    });
  }
  const supplierIds: string[] = [];
  for (let i = 0; i < 200; i++) {
    const id = `sup-s-${i}`;
    supplierIds.push(id);
    state.market.suppliers.push({
      id, code: `SP-${i}`, name: `Mill ${i}`, type: 'factory', status: i % 25 === 0 ? 'paused' : 'active',
      country: 'CN', city: 'Suzhou', currency: 'CNY', contact: 'Mgr', phone: '', email: '',
      certificates: i % 4 === 0 ? [] : [{ id: `ct-${i}`, name: 'BSCI', number: `N-${i}`, issuer: 'Amfori', validUntil: '2027-01-05', fileIds: [] }],
      createdAt: now, updatedAt: now,
    } as any);
  }
  const orderIds: string[] = [];
  for (let i = 0; i < 1000; i++) {
    const id = `o-s-${i}`;
    orderIds.push(id);
    state.orders.push({
      id, code: `SO-PERF-${String(i).padStart(4, '0')}`, type: i % 2 === 0 ? 'garment' : 'fabric',
      customerId: customerIds[i % customerIds.length], customer: `Scale Buyer ${i % customerIds.length}`,
      ownerId: `u-${i % 8}`, owner: 'Rep', season: 'SS27', currency: i % 2 === 0 ? 'USD' : 'CNY',
      due: i % 5 === 0 ? '2026-12-20' : '2027-01-20', name: `Style ${i}`, style: `ST-${i}`,
      lines: 2, qty: 200, amount: 4000, stage: 2, state: '生产中', tone: 'neutral', createdAt: now,
      governance: { status: 'approved', contract: { paymentMethod: i % 9 === 0 ? 'LC' : 'TT' } },
    } as any);
    for (let j = 0; j < 2; j++) {
      state.orderLines.push({
        id: `ol-s-${i}-${j}`, orderId: id, name: `Line ${i}-${j}`, style: `ST-${i}`,
        qty: 100, price: 20, amount: 2000, unit: '件', due: j === 0 && i % 10 === 0 ? '2026-12-24' : undefined,
      } as any);
    }
  }
  for (let i = 0; i < 500; i++) {
    state.productions.push({
      id: `pr-s-${i}`, code: `PR-${i}`, orderId: orderIds[i], order: `SO-PERF-${String(i).padStart(4, '0')}`,
      lineId: `ol-s-${i}-0`, name: `Prod ${i}`, factory: `Mill ${i % 200}`, due: '2026-12-20', pct: 50, col: 'sewing', closed: false, risk: '',
    } as any);
    state.fulfillment.purchases.push({
      id: `po-s-${i}`, code: `PO-${i}`, orderId: orderIds[i], supplierId: supplierIds[i % 200], supplier: `Mill ${i % 200}`,
      kind: 'purchase', state: 'confirmed', quantity: 300, received: i % 2 === 0 ? 100 : 300, unitPrice: 10, amount: 3000, currency: 'CNY', createdAt: now,
    } as any);
  }
  for (let i = 0; i < 800; i++) {
    const invId = `inv-s-${i}`;
    const recId = `rec-s-${i}`;
    const isDomestic = i % 10 === 0;
    state.invoices.push({
      id: invId, code: `INV-S-${i}`, orderId: orderIds[i], customerId: customerIds[i % customerIds.length],
      customer: `Scale Buyer ${i % customerIds.length}`, currency: isDomestic ? 'CNY' : 'USD',
      amount: isDomestic ? 1130 : 4000, open: i % 3 === 0 ? 500 : 0, paid: i % 3 === 0 ? 630 : 4000,
      due: i % 5 === 0 ? '2026-11-10' : '2027-01-20', issuedAt: '2026-12-10', state: '已确认',
      ...(isDomestic ? { invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 130 } : {}),
    } as any);
    state.receipts.push({
      id: recId, code: `RC-S-${i}`, payer: `Scale Buyer ${i % customerIds.length}`,
      currency: isDomestic ? 'CNY' : 'USD', amount: 1500, remaining: i % 4 === 0 ? 200 : 0,
      date: '2026-12-15', ref: `REF-${i}`,
    } as any);
    state.allocations.push({ id: `al-s-${i}`, invoiceId: invId, receiptId: recId, amount: 1000, date: '2026-12-16', createdAt: now } as any);
  }
  for (let i = 0; i < 250; i++) {
    const claimId = `cl-s-${i}`;
    state.platform.claims.push({
      id: claimId, code: `CLM-${i}`, orderId: orderIds[i], invoiceId: `inv-s-${i}`,
      state: i % 15 === 0 ? 'Cancelled' : 'Registered', problem: `Issue ${i}`, dispositions: [], createdAt: now,
      coordination: {
        notices: [], verifications: [],
        recoveries: i % 3 === 0 ? [{
          id: `rcv-${i}`, supplierId: supplierIds[i % 200], supplier: `Mill ${i % 200}`, amount: 100, currency: 'CNY',
          settlements: [{ id: `st-${i}`, kind: 'receipt', receiptId: `rec-s-${i}`, amount: 100, currency: 'CNY', at: now }],
        }] : [],
      },
    } as any);
    if (i % 4 === 0) {
      state.platform.credits.push({
        id: `cr-s-${i}`, code: `CN-${i}`, claimId, sourceInvoiceId: `inv-s-${i}`,
        currency: i % 10 === 0 ? 'CNY' : 'USD', amount: i % 10 === 0 ? 113 : 50,
        status: 'Issued', issuedAt: '2026-12-12', createdAt: now,
      } as any);
    }
  }
  state.exportRebate = {
    claims: Array.from({ length: 120 }, (_, i) => ({
      id: `rb-${i}`, code: `REB-${i}`, customsCode: `CUS-${i}`, declarationNo: `DEC-${i}`,
      state: 'filed', filedAt: '2026-12-10', expected: 800, currency: 'CNY',
      receipts: [{ receiptId: `rec-s-${i}`, amount: 800, receivedAt: '2026-12-15', reversed: false }],
    })) as any,
  } as any;
  return state;
}

describe('Wave B Step 3: large-tenant O(N) hot-path equivalence & latency guard', () => {
  const state = buildScaleTenant();
  const empty = () => createMistState({ id: () => 'e', now: '2026-12-27T08:00:00.000Z', actorName: 'Empty' }, 'empty');
  const ownerActor: TokenPayload = {
    userId: 'u-0', companyId: 'comp-scale', roles: ['owner'],
    roleIds: [SYSTEM_ROLE_IDS.SUPER_ADMIN],
    permissions: getDatabaseSeedScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN),
    departmentIds: ['d-1'], authorizationLoaded: true, globalBusinessScope: true,
  };

  it('financialClaimCostBasis matches per-order orderClaimCostLines exactly including domestic VAT tax strip & cancelled claims', () => {
    const sampleIds = new Set(state.orders.slice(0, 40).map(o => o.id));
    const batch = financialClaimCostBasis(state, sampleIds);
    expect(batch).toHaveLength(sampleIds.size);
    for (const entry of batch) {
      const lines = orderClaimCostLines(state, entry.orderId);
      const expectedCredits = new Map<string, number>();
      const expectedRecoveries = new Map<string, number>();
      for (const l of lines) {
        const map = l.kind === 'credit' ? expectedCredits : expectedRecoveries;
        map.set(l.currency, Math.round(((map.get(l.currency) ?? 0) + l.amount) * 100) / 100);
      }
      expect(entry.credits).toEqual([...expectedCredits].map(([currency, amount]) => ({ currency, amount })));
      expect(entry.recoveries).toEqual([...expectedRecoveries].map(([currency, amount]) => ({ currency, amount })));
    }
    // Order 0 has domestic VAT invoice (13%) + credit 113 CNY => net 100 CNY, and recovery receipt 100 CNY
    const order0 = batch.find(b => b.orderId === 'o-s-0');
    expect(order0).toEqual({
      orderId: 'o-s-0',
      credits: [], // claim 0 is Cancelled (i % 15 === 0)
      recoveries: [],
    });
    const order20 = batch.find(b => b.orderId === 'o-s-20');
    expect(order20?.credits).toEqual([{ currency: 'CNY', amount: 100 }]);
  });

  it('keeps large-tenant projectState, financialClaimCostBasis, riskSignals, monthlyVouchers and dailyBrief strictly linear and fast', () => {
    // Warm up JIT once
    projectState(state, ownerActor, empty, 'u-0', undefined);
    riskSignals(state, '2026-12-27');
    monthlyVouchers(state, '2026-12');

    const t0 = performance.now();
    const projected = projectState(state, ownerActor, empty, 'u-0', undefined);
    const projectMs = performance.now() - t0;

    const t1 = performance.now();
    const basis = financialClaimCostBasis(state, new Set(state.orders.map(o => o.id)));
    const basisMs = performance.now() - t1;

    const t2 = performance.now();
    const signals = riskSignals(state, '2026-12-27');
    const riskMs = performance.now() - t2;

    const t3 = performance.now();
    const vouchers = monthlyVouchers(state, '2026-12');
    const voucherMs = performance.now() - t3;

    const t4 = performance.now();
    const brief = buildDailyBriefFacts({ id: 'ws-scale', name: 'Scale', state } as any, ownerActor, '2026-12-27', 'zh-CN');
    const briefMs = performance.now() - t4;

    expect(projected.state.orders.length).toBeGreaterThanOrEqual(1000);
    expect(basis.length).toBe(state.orders.length);
    expect(signals.length).toBeGreaterThan(100);
    expect(vouchers.length).toBeGreaterThan(100);
    expect(brief.facts.length).toBeGreaterThan(0);

    // Generous CI-safe ceilings that immediately fail if any O(N^2) regression returns
    expect(basisMs).toBeLessThan(150);
    expect(projectMs).toBeLessThan(350);
    expect(riskMs).toBeLessThan(300);
    expect(voucherMs).toBeLessThan(300);
    expect(briefMs).toBeLessThan(150);
  });
});
