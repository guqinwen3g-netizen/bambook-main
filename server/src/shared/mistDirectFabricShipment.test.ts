import { describe, expect, it } from 'vitest';
import { createMistState } from './mistWorkspace';
import { applyFulfillmentCommand, directFabricFinishedCapacity } from './mistFulfillment';

function setupDirectFabricFixture(locked: number) {
  let seq = 0;
  const ctx = { id: () => `id-${++seq}`, now: '2026-12-02T08:00:00Z', actorId: 'u1', actorName: 'Kevin Gu' };
  const state = createMistState(ctx, 'empty');
  state.settings.companyProfile = { legalName: 'Room Tone Fashion (Suzhou) Co., Ltd.', address: 'Suzhou', exporterName: 'Room Tone Fashion (Suzhou) Co., Ltd.' } as any;
  state.customers.push({ id: 'c1', code: 'CUS-1', name: 'Nordic Wool Atelier AB', country: 'Sweden', currency: 'USD', status: 'active' } as any);
  const contract = { poNo: 'NW-PO-1', paymentMethod: 'TT', depositPct: 30, preShipmentPct: 100, incoterm: 'FOB 上海', terms: 'T/T', kind: 'external' };
  const lineData = { id: 'l1', style: 'RT-FAB-2601', name: '精纺澳毛斜纹呢', qty: 1000, unit: '米', price: 16.8 };
  state.orders.push({
    id: 'o1', code: 'SO-F-2026-0001', type: 'fabric', customerId: 'c1', customer: 'Nordic Wool Atelier AB',
    season: 'AW26', currency: 'USD', amount: 16800, qty: 1000, lines: 1, due: '2026-12-28', handoffAt: '2026-12-02T07:00:00Z',
    governance: {
      status: 'approved',
      contract,
      approvedSnapshot: {
        orderId: 'o1', code: 'SO-F-2026-0001', type: 'fabric', customerId: 'c1', customer: 'Nordic Wool Atelier AB',
        season: 'AW26', currency: 'USD', due: '2026-12-28', contract, lines: [lineData],
      },
      rounds: [],
    },
  } as any);
  state.orderLines.push({ ...lineData, orderId: 'o1', made: 0, qc: 0 } as any);
  state.fulfillment.shippingTerms.push({
    orderId: 'o1', consignee: 'Nordic Wool Atelier AB', mode: 'sea', partialAllowed: false, recordedAt: ctx.now, recordedBy: ctx.actorName,
  } as any);
  state.fulfillment.purchases.push({
    id: 'po1', code: 'PO-2026-00001', orderId: 'o1', lineId: 'l1', kind: 'material', materialKind: 'fabric',
    supplierId: 'sup1', supplier: '江阴盛泰', description: '精纺澳毛斜纹呢', quantity: 1000, received: 1000,
    unit: '米', price: 113, currency: 'CNY', due: '2026-12-20', terms: 'T/T', destination: '苏州仓库', state: 'approved', fileIds: [],
  } as any);
  state.fulfillment.stock.push({
    id: 'st1', purchaseId: 'po1', receiptId: 'rc1', orderId: 'o1', lineId: 'l1',
    name: '精纺澳毛斜纹呢', unit: '米', quantity: 1000, available: locked ? 0 : 1000, locked,
    location: '苏州仓库', owner: '公司', createdAt: ctx.now,
  } as any);
  return { state, ctx };
}

describe('direct finished-fabric shipment eligibility (P0-1)', () => {
  it('blocks shipment when finished-fabric stock is still locked pending incoming QC', () => {
    const { state, ctx } = setupDirectFabricFixture(1000);
    expect(directFabricFinishedCapacity(state, 'l1')).toBe(0);
    expect(() => applyFulfillmentCommand(state, {
      type: 'fulfillment.shipments.save',
      payload: {
        consignee: 'Nordic Wool Atelier AB', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Stockholm',
        incoterm: 'FOB', plannedDate: '2026-12-20', booking: '', note: '', fileIds: [],
        lines: [{ orderId: 'o1', lineId: 'l1', quantity: 1000, factoryConfirmedAt: '2026-12-02' }],
      },
    } as any, ctx)).toThrow(/生产分支/);
  });

  it('allows creating and packing a shipment once finished-fabric stock passes incoming QC release', () => {
    const { state, ctx } = setupDirectFabricFixture(0);
    expect(directFabricFinishedCapacity(state, 'l1')).toBe(1000);
    const saved = applyFulfillmentCommand(state, {
      type: 'fulfillment.shipments.save',
      payload: {
        consignee: 'Nordic Wool Atelier AB', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Stockholm',
        incoterm: 'FOB', plannedDate: '2026-12-20', booking: '', note: '', fileIds: [],
        lines: [{ orderId: 'o1', lineId: 'l1', quantity: 1000, factoryConfirmedAt: '2026-12-02' }],
      },
    } as any, ctx) as { id: string };
    expect(saved.id).toBeTruthy();
    expect(state.fulfillment.shipments).toHaveLength(1);
    expect(state.fulfillment.shipments[0].lines[0].productionId).toBeUndefined();

    applyFulfillmentCommand(state, {
      type: 'fulfillment.shipments.pack',
      payload: {
        id: saved.id,
        lines: [{ lineId: 'l1', carton: 'R01-R10', quantity: 1000, netWeight: 450, grossWeight: 465, volume: 1.8, note: '' }],
      },
    } as any, ctx);
    expect(state.fulfillment.packing).toHaveLength(1);
  });

  it('keeps outsourced production-branch gate when active production branches exist', () => {
    const { state } = setupDirectFabricFixture(0);
    state.productions.push({ id: 'prod1', code: 'PR-1', orderId: 'o1', lineId: 'l1', qty: 1000, closed: false } as any);
    expect(directFabricFinishedCapacity(state, 'l1')).toBe(0);
  });
});
