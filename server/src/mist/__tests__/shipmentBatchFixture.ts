import { applyMistCommand, createMistState, type MistCommand, type MistContext } from '../../shared/mistWorkspace';

export const batchDate = '2026-12-07';
export const batchWarehouse = 'mock-warehouse';

export function batchSubmit(lines: Extract<MistCommand, { type: 'fulfillment.shipments.save' }>['payload']['lines']) {
  return {
    type: 'fulfillment.shipments.save',
    payload: {
      consignee: '模拟客户收货仓', mode: 'sea', portOfLoading: '上海', portOfDischarge: '伦敦',
      incoterm: 'FOB', plannedDate: '2026-12-21', booking: '', note: '', fileIds: [], lines,
      handoff: { scope: true, terms: true, payment: true },
    },
  } satisfies MistCommand;
}

type BatchOrigin = Pick<Extract<MistCommand, { type: 'fulfillment.shipments.save' }>['payload']['lines'][number], 'orderId' | 'lineId' | 'productionId'>;

export function factoryAllocation(origin: BatchOrigin, quantity: number) {
  const { orderId, lineId, productionId } = origin;
  return {
    orderId, lineId, productionId, quantity, factoryConfirmedAt: batchDate,
    sources: [{ kind: 'factory', quantity }],
  } satisfies Extract<MistCommand, { type: 'fulfillment.shipments.save' }>['payload']['lines'][number];
}

export function warehouseAllocation(origin: BatchOrigin, stockId: string, quantity: number) {
  const { orderId, lineId, productionId } = origin;
  return {
    orderId, lineId, productionId, quantity, factoryConfirmedAt: batchDate,
    sources: [{ kind: 'warehouse', stockId, quantity }],
  } satisfies Extract<MistCommand, { type: 'fulfillment.shipments.save' }>['payload']['lines'][number];
}

export function dispatchWarehouse(purchaseId: string, quantity: number) {
  return {
    type: 'fulfillment.procurement.sendWarehouse',
    payload: { id: purchaseId, quantity, warehouseId: batchWarehouse, evidence: '模拟工厂交货在途' },
  } satisfies MistCommand;
}

export function receiveWarehouse(purchaseId: string, transferId: string, quantity: number) {
  return {
    type: 'fulfillment.procurement.receive',
    payload: {
      id: purchaseId, factoryTransferId: transferId, quantity, rejected: 0, destination: 'warehouse',
      warehouseId: batchWarehouse, date: batchDate, evidence: '模拟实际收货', fileIds: [], location: 'A-01',
    },
  } satisfies MistCommand;
}

/** Synthetic finished fabric order. Keep the adjacent 4400 m line unfinished. */
export function shipmentBatchFixture(sales = 'sales') {
  const reviewer = 'reviewer';
  const roles = ['fabric' as const];
  let seq = 0;
  const context: MistContext = {
    id: () => `mock-batch-${++seq}`, now: `${batchDate}T10:00:00Z`, actorId: sales, actorName: '模拟跟单',
    members: [
      { id: sales, name: '模拟跟单', active: true, groups: roles },
      { id: reviewer, name: '模拟主管', active: true, groups: roles },
    ],
    authority: {
      supplier: { 'supplierCommitment.approvers.processing.fabric': { version: 1, userIds: [reviewer] } },
      orderReviewerIds: { fabric: [reviewer], garment: [] },
    },
  };
  let state = createMistState(context, 'empty');
  const run = (command: MistCommand, actor: Partial<MistContext> = {}) => {
    const result = applyMistCommand(state, command, { ...context, ...actor });
    state = result.state;
    return result.result;
  };
  const approve = { actorId: reviewer, actorName: '模拟主管' };
  const customerId = 'mock-customer';
  const supplierId = 'mock-manufacturer';
  state.customers.push({
    id: customerId, name: '模拟客户 A', code: 'MOCK-A', country: 'GB', city: '',
    industry: '', owner: context.actorName, ownerId: sales, grade: '', currency: 'USD',
    terms: '', incoterm: 'FOB', categories: '', creditLimit: 0, since: '',
  });
  state.market.suppliers.push({
    id: supplierId, code: 'MOCK-F', name: '模拟加工厂', type: '工厂', country: 'CN',
    address: '模拟场地', capabilities: '面料加工', capacity: 10000, capacityUnit: '米',
    leadDays: 5, status: 'active', blockReason: '', contacts: [], fileIds: [],
    note: '', createdAt: context.now, updatedAt: context.now,
  });
  state.files.push({
    id: 'mock-po', name: 'mock-po.pdf', mimeType: 'application/pdf', size: 10,
    storageKey: 'mock/mock-po', createdAt: context.now,
  });
  state.fulfillment.warehouses.push({
    id: batchWarehouse, code: 'MOCK-W', name: '模拟成品仓', address: '模拟仓址', active: true,
    createdAt: context.now, createdBy: context.actorName,
  });
  const orderId = run({
    type: 'order.create',
    payload: {
      type: 'fabric', customerId, currency: 'USD', season: 'AW26', due: '2026-12-20', ownerId: sales,
      governance: {
        kind: 'external', poNumber: 'MOCK-PO-2900', confirmationFileIds: ['mock-po'], receiver: '', internalPurpose: '',
        incoterm: 'FOB', deliveryPlace: '上海', paymentMethod: 'TT', depositPercent: 0,
        preShipmentPercent: 0, paymentNote: '提单后 30 天', quantityBasis: 'total', quantityBasisNote: '按条目米数',
      },
      lines: [2900, 4400, 600].map((qty, index) => ({
        qty, name: `模拟面料 ${index + 1}`, style: index === 2 ? 'MOCK-NAVY' : 'MOCK-BLACK',
        img: 'fabric', unit: '米', price: 8.85, sampleGate: { pioneerRequired: false, note: '模拟翻单豁免' },
      })),
    },
  }).orderId!;
  run({ type: 'order.governance.submit', payload: { orderId } });
  run({ type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '模拟批准' } }, approve);
  run({
    type: 'fulfillment.shipments.sourceTerms',
    payload: { orderId, consignee: '模拟客户收货仓', partialAllowed: true, mode: 'sea', confirmedAt: batchDate, evidence: '模拟合同允许分批' },
  });

  const finished = (quantity: number) => {
    const lineId = state.orderLines.find(row => row.orderId === orderId && row.qty === quantity)!.id;
    const purchaseId = run({
      type: 'fulfillment.procurement.save',
      payload: {
        orderId, lineId, kind: 'processing', supplierId, supplier: '模拟加工厂', description: '模拟面料加工',
        quantity, unit: '米', price: 1, currency: 'CNY', due: '2026-12-15', terms: '模拟月结',
        destination: '模拟工厂', note: '', fileIds: [],
      },
    }).id!;
    run({ type: 'fulfillment.procurement.submit', payload: { id: purchaseId } });
    run({ type: 'fulfillment.procurement.decide', payload: { id: purchaseId, decision: 'approved', note: '模拟批准' } }, approve);
    run({ type: 'fulfillment.procurement.send', payload: { id: purchaseId, at: context.now, evidence: '模拟线下交合同', fileIds: [] } });
    run({ type: 'fulfillment.procurement.confirm', payload: { id: purchaseId, at: context.now, confirmedDue: '2026-12-15', evidence: '模拟回签', fileIds: [] } });
    const productionId = state.productions.find(row => row.sourcePurchaseId === purchaseId)!.id;
    run({ type: 'fulfillment.production.release', payload: { productionId, note: '模拟生产放行' } });
    run({
      type: 'fulfillment.production.complete',
      payload: { productionId, quantity, sizeQuantities: [], date: batchDate, evidence: '模拟实际完工点数', fileIds: [] },
    });
    const qcId = run({
      type: 'fulfillment.qc.request',
      payload: { source: { kind: 'orderLine', orderId, lineId, productionId }, kind: 'production', domain: 'fabric',
        factory: '模拟加工厂', location: '模拟生产现场', contact: '', due: batchDate },
    }).id!;
    run({ type: 'fulfillment.qc.claim', payload: { id: qcId, domain: 'fabric' } }, approve);
    run({
      type: 'fulfillment.qc.report',
      payload: { id: qcId, domain: 'fabric', result: 'pass', report: 'MOCK-FINAL-QC', opinion: '模拟终检通过',
        measurements: [], fileIds: [], reviewedAt: context.now },
    }, approve);
    return { orderId, lineId, productionId, purchaseId };
  };

  return { get state() { return state; }, context, run, orderId, finished };
}
