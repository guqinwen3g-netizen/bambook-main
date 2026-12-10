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

  it('excludes unapproved POs, claimReturn stock, reversed receipts, rejected goods and net count loss from capacity', () => {
    const { state, ctx } = setupDirectFabricFixture(0);
    state.fulfillment.purchases[0].state = 'pending';
    expect(directFabricFinishedCapacity(state, 'l1')).toBe(0);
    state.fulfillment.purchases[0].state = 'approved';

    state.fulfillment.stock[0].sourceKind = 'claimReturn';
    expect(directFabricFinishedCapacity(state, 'l1')).toBe(0);
    delete state.fulfillment.stock[0].sourceKind;

    state.fulfillment.receipts.push({ id: 'rc1', purchaseId: 'po1', quantity: 1000, rejected: 0, destination: 'warehouse', location: '苏州仓库', date: '2026-12-02', evidence: '收货', fileIds: [], actor: ctx.actorName, createdAt: ctx.now, reversed: { at: ctx.now, actor: ctx.actorName, reason: '误记' } } as any);
    expect(directFabricFinishedCapacity(state, 'l1')).toBe(0);
    delete state.fulfillment.receipts[0].reversed;

    // Deduct reject and net stock count loss (positive adjust does not inflate capacity, net loss deducts)
    state.fulfillment.stockMovements.push(
      { id: 'mv1', stockId: 'st1', kind: 'reject', quantity: 200, location: '拒收区', person: '江阴盛泰', note: '次品拒收', at: ctx.now, actor: ctx.actorName } as any,
      { id: 'mv2', stockId: 'st1', kind: 'adjust', quantity: -80, location: '苏州仓库', person: ctx.actorName, note: '盘亏', at: ctx.now, actor: ctx.actorName } as any,
      { id: 'mv3', stockId: 'st1', kind: 'adjust', quantity: 30, location: '苏州仓库', person: ctx.actorName, note: '盘盈', at: ctx.now, actor: ctx.actorName } as any,
    );
    expect(directFabricFinishedCapacity(state, 'l1')).toBe(750);
  });

  it('closes rejected IQC as reported so replacement lot can ship and auto-issues FIFO stock + onHand on departure', () => {
    const { state, ctx } = setupDirectFabricFixture(0);
    const fullCtx = { ...ctx, can: (scope: string) => scope === 'customs:clear' };
    // Reset stock/receipts and run real IQC reject on batch 1, then passing batch 2 + batch 3 for FIFO departure test
    state.fulfillment.stock = [];
    state.fulfillment.receipts = [];
    state.fulfillment.purchases[0].domain = 'fabric';
    state.fulfillment.purchases[0].received = 0;
    state.fulfillment.purchases[0].iqcRequired = true;
    state.fulfillment.purchases[0].offlineSend = { at: ctx.now, actor: ctx.actorName, evidence: '发单', fileIds: [], revision: 1 };
    state.fulfillment.purchases[0].supplierConfirmation = { at: ctx.now, actor: ctx.actorName, confirmedDue: '2026-12-20', evidence: '确认', fileIds: [], revision: 1 };
    state.fulfillment.shippingTerms[0].partialAllowed = true;
    state.orders[0].governance!.contract.preShipmentPercent = 0;
    state.orders[0].governance!.contract.depositPercent = 0;
    state.files.push({ id: 'doc-file', name: 'doc.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'ws/doc', createdAt: ctx.now });

    // Batch 1 (500m) fails IQC and is rejected
    applyFulfillmentCommand(state, { type: 'fulfillment.procurement.receive', payload: { id: 'po1', quantity: 500, rejected: 0, destination: 'warehouse', location: '苏州仓库', date: '2026-12-02', evidence: '首批到货', fileIds: [] } } as any, fullCtx);
    const task1 = state.fulfillment.qcTasks.find(t => t.kind === 'incoming')!;
    applyFulfillmentCommand(state, { type: 'fulfillment.qc.claim', payload: { id: task1.id, domain: 'fabric' } } as any, fullCtx);
    applyFulfillmentCommand(state, { type: 'fulfillment.qc.report', payload: { id: task1.id, domain: 'fabric', result: 'reject', report: 'IQC-BAD', opinion: '纬斜超标', measurements: [], fileIds: [], reviewedAt: ctx.now } } as any, fullCtx);
    applyFulfillmentCommand(state, { type: 'fulfillment.qc.incoming.close', payload: { id: task1.id, evidence: '整批退回重织' } } as any, fullCtx);
    expect(state.fulfillment.qcTasks.find(t => t.id === task1.id)!.state).toBe('reported');
    expect(directFabricFinishedCapacity(state, 'l1')).toBe(0);

    // Batch 2 (400m) and Batch 3 (600m) pass IQC
    const recvAndPass = (quantity: number, now: string, loc: string) => {
      const c = { ...fullCtx, now };
      applyFulfillmentCommand(state, { type: 'fulfillment.procurement.receive', payload: { id: 'po1', quantity, rejected: 0, destination: 'warehouse', location: loc, date: '2026-12-02', evidence: '补货到仓', fileIds: [] } } as any, c);
      const st = state.fulfillment.stock.at(-1)!;
      st.onHand = quantity;
      const t = state.fulfillment.qcTasks.find(x => x.kind === 'incoming' && x.incoming?.stockId === st.id)!;
      applyFulfillmentCommand(state, { type: 'fulfillment.qc.claim', payload: { id: t.id, domain: 'fabric' } } as any, c);
      applyFulfillmentCommand(state, { type: 'fulfillment.qc.report', payload: { id: t.id, domain: 'fabric', result: 'pass', report: 'IQC-OK', opinion: '合格', measurements: [], fileIds: [], reviewedAt: now } } as any, c);
      applyFulfillmentCommand(state, { type: 'fulfillment.qc.incoming.close', payload: { id: t.id, evidence: '放行' } } as any, c);
      return st;
    };
    const lot2 = recvAndPass(400, '2026-12-02T09:00:00Z', 'A-1');
    const lot3 = recvAndPass(600, '2026-12-02T10:00:00Z', 'A-2');
    expect(directFabricFinishedCapacity(state, 'l1')).toBe(1000);

    // Save legacy-style shipment without explicit sources for 700m and depart
    const depCtx = { ...fullCtx, now: '2026-12-02T12:00:00Z' };
    const shId = (applyFulfillmentCommand(state, { type: 'fulfillment.shipments.save', payload: { consignee: 'Nordic Wool Atelier AB', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Stockholm', incoterm: 'FOB', plannedDate: '2026-12-20', booking: '', note: '', fileIds: [], lines: [{ orderId: 'o1', lineId: 'l1', quantity: 700, factoryConfirmedAt: '2026-12-02' }] } } as any, depCtx) as { id: string }).id;
    applyFulfillmentCommand(state, { type: 'fulfillment.shipments.pack', payload: { id: shId, lines: [{ lineId: 'l1', carton: 'R01-R07', quantity: 700, netWeight: 300, grossWeight: 315, volume: 1.2, note: '' }] } } as any, depCtx);
    for (const type of ['CI', 'PL'] as const) {
      const docId = (applyFulfillmentCommand(state, { type: 'fulfillment.documents.save', payload: { shipmentId: shId, orderId: type === 'CI' ? 'o1' : '', type, number: `${type}-DF-1`, title: type, dueDate: type === 'CI' ? '2026-12-30' : '', content: '核对', fileIds: ['doc-file'] } } as any, depCtx) as { id: string }).id;
      applyFulfillmentCommand(state, { type: 'fulfillment.documents.issue', payload: { id: docId } } as any, depCtx);
    }
    applyFulfillmentCommand(state, { type: 'fulfillment.shipments.ready', payload: { id: shId } } as any, depCtx);
    applyFulfillmentCommand(state, { type: 'fulfillment.shipments.sent', payload: { id: shId, at: '2026-12-02T11:00:00Z' } } as any, depCtx);
    applyFulfillmentCommand(state, { type: 'fulfillment.customs.save', payload: { shipmentId: shId, status: 'cleared', declarationNo: 'DF-CD-1', broker: '报关行', hsCode: '5112110000', origin: 'CN', tradeMode: 'FOB', declaredAt: '2026-12-02', clearedAt: '2026-12-02', evidence: '放行', fileIds: [], note: '' } } as any, depCtx);
    applyFulfillmentCommand(state, { type: 'fulfillment.shipments.depart', payload: { id: shId, at: '2026-12-02T12:00:00Z', evidence: '提单离港', fileIds: [] } } as any, depCtx);

    // FIFO deducted 400 from lot2 and 300 from lot3, maintaining both available and onHand with shipmentLink
    expect(lot2).toMatchObject({ available: 0, onHand: 0 });
    expect(lot3).toMatchObject({ available: 300, onHand: 300 });
    const issues = state.fulfillment.stockMovements.filter(m => m.kind === 'issue' && m.shipmentLink?.shipmentId === shId);
    expect(issues.map(m => [m.stockId, m.quantity])).toEqual([[lot2.id, 400], [lot3.id, 300]]);
  });
});
