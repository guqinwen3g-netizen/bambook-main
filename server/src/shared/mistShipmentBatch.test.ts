import { describe, expect, it } from 'vitest';
import {
  batchDate, batchSubmit, dispatchWarehouse, factoryAllocation, receiveWarehouse,
  shipmentBatchFixture, warehouseAllocation,
} from '../mist/__tests__/shipmentBatchFixture';

const logistics = { actorId: 'logistics', actorName: '模拟后勤' };
const warehouse = { actorId: 'warehouse', actorName: '模拟仓管' };

function availableForDeparture(f: ReturnType<typeof shipmentBatchFixture>, id: string) {
  const shipment = f.state.fulfillment.shipments.find(row => row.id === id)!;
  f.run({
    type: 'fulfillment.shipments.pack',
    payload: {
      id, lines: shipment.lines.map((line, index) => ({
        lineId: line.lineId, productionId: line.productionId, carton: `MOCK-ROLL-${index + 1}`,
        quantity: line.quantity, netWeight: 10, grossWeight: 11, volume: 0.1, note: '',
      })),
    },
  }, logistics);
  for (const line of shipment.lines) {
    const source = { kind: 'orderLine' as const, orderId: line.orderId, lineId: line.lineId, productionId: line.productionId };
    const sampleId = f.run({
      type: 'fulfillment.samples.create',
      payload: { name: '模拟独立船样', category: '面料', form: '船样', quantity: 1, unit: '米',
        size: '', color: '模拟色', location: '模拟样品间', source, role: 'shipping', note: '', fileIds: [] },
    }).id!;
    const qc = f.run({
      type: 'fulfillment.qc.request',
      payload: { source, sampleId, kind: 'sample', domain: 'fabric', factory: '模拟工厂', location: '模拟样品间', contact: '', due: batchDate },
    }).id!;
    f.run({ type: 'fulfillment.qc.claim', payload: { id: qc, domain: 'fabric' } });
    f.run({
      type: 'fulfillment.qc.report',
      payload: { id: qc, domain: 'fabric', result: 'pass', report: 'MOCK-SHIPPING', opinion: '模拟船样合格',
        measurements: [], fileIds: [], reviewedAt: f.context.now },
    });
    f.run({ type: 'fulfillment.qc.confirm', payload: { id: qc, result: 'approved', note: '模拟客户确认' } });
    f.run({ type: 'fulfillment.qc.continue', payload: { id: qc, note: '模拟确认继续' } });
  }
  for (const type of ['CI', 'PL'] as const) {
    const documentId = f.run({
      type: 'fulfillment.documents.save',
      payload: { shipmentId: id, orderId: type === 'CI' ? f.orderId : '', type, number: `MOCK-${type}-${id}`,
        title: type, dueDate: type === 'CI' ? '2027-01-06' : '', content: '模拟单证依据', fileIds: ['mock-po'] },
    }, logistics).id!;
    f.run({ type: 'fulfillment.documents.issue', payload: { id: documentId } }, logistics);
  }
  f.run({ type: 'fulfillment.shipments.ready', payload: { id } }, logistics);
  f.run({ type: 'fulfillment.shipments.sent', payload: { id, at: f.context.now } });
  f.run({
    type: 'fulfillment.customs.save',
    payload: { shipmentId: id, status: 'cleared', declarationNo: `MOCK-CD-${id}`, broker: '模拟报关行', hsCode: '520832',
      origin: 'CN', tradeMode: 'FOB', declaredAt: batchDate, clearedAt: batchDate, evidence: '模拟清关回执', fileIds: [], note: '' },
  }, { ...logistics, can: scope => scope === 'customs:clear' });
}

describe('按票出运的模拟 2900 米面料', () => {
  it('在整单未交接、相邻 4400 米未完工时，拆 1800 米直发和 1100 米仓发并与其他条目合票', () => {
    const f = shipmentBatchFixture();
    const origin = f.finished(2900);
    const other = f.finished(600);
    expect(f.state.orders[0].handoffAt).toBeNull();
    expect(f.state.productions.map(row => row.qty).sort()).toEqual([2900, 600]);
    const directLine = factoryAllocation(origin, 1800);
    const direct = f.run(batchSubmit([directLine])).id!;
    expect(f.state.fulfillment.shipments[0]).toMatchObject({ id: direct, handoff: expect.any(Object) });
    expect(f.state.fulfillment.stock).toEqual([]);
    expect(() => f.run(dispatchWarehouse(origin.purchaseId, 1101))).toThrow();
    const transferId = f.run(dispatchWarehouse(origin.purchaseId, 1100)).id!;
    expect(f.state.fulfillment.stock).toEqual([]);
    expect(() => f.run(batchSubmit([factoryAllocation(origin, 1)]))).toThrow();

    const receiptId = f.run(receiveWarehouse(origin.purchaseId, transferId, 1100), warehouse).id!;
    const stock = f.state.fulfillment.stock.find(lot => lot.receiptId === receiptId)!;
    expect(stock).toMatchObject({ available: 1100, quantity: 1100, lineId: origin.lineId });
    const warehouseLine = warehouseAllocation(origin, stock.id, 1100);
    const combined = f.run(batchSubmit([warehouseLine, factoryAllocation(other, 600)])).id!;
    expect(f.state.fulfillment.shipments.find(row => row.id === combined)?.lines).toMatchObject([
      { lineId: origin.lineId, quantity: 1100, sources: warehouseLine.sources },
      { lineId: other.lineId, quantity: 600, sources: [{ kind: 'factory', quantity: 600 }] },
    ]);
    expect(f.state.fulfillment.stock.find(lot => lot.id === stock.id)?.available).toBe(1100);
    expect(() => f.run(batchSubmit([warehouseAllocation(origin, stock.id, 1)]))).toThrow();
    expect(() => f.run({ type: 'fulfillment.shipments.factoryHandover', payload: { id: direct, at: f.context.now, evidence: '模拟承运签收' } }, logistics)).toThrow();

    f.run({ type: 'fulfillment.shipments.accept', payload: { id: direct } }, logistics);
    f.run({
      type: 'fulfillment.procurement.receive',
      payload: { id: origin.purchaseId, destination: 'supplier', quantity: 1800, rejected: 0,
        location: '模拟直发交货地点', date: batchDate, evidence: '模拟承运签收 1800 米', fileIds: [] },
    });
    f.run({ type: 'fulfillment.shipments.factoryHandover', payload: { id: direct, at: f.context.now, evidence: '模拟承运签收' } }, logistics);
    expect(f.state.fulfillment.shipments.find(row => row.id === direct)).toMatchObject({ factoryHandover: expect.any(Object) });
    expect(f.state.fulfillment.stockMovements.filter(move => move.kind === 'issue')).toEqual([]);

    const issue = { type: 'fulfillment.shipments.warehouseIssue', payload: { id: combined, stockId: stock.id, evidence: '模拟装车交接' } } as const;
    expect(() => f.run(issue, warehouse)).toThrow();
    f.run({ type: 'fulfillment.shipments.accept', payload: { id: combined } }, logistics);
    f.run(issue, warehouse);
    expect(f.state.fulfillment.stock.find(lot => lot.id === stock.id)?.available).toBe(0);
    const beforeRepeat = structuredClone(f.state.fulfillment);
    expect(() => f.run(issue, warehouse)).toThrow();
    expect(f.state.fulfillment).toEqual(beforeRepeat);
    expect(f.state.fulfillment.stockMovements.filter(move => move.kind === 'issue')).toEqual([
      expect.objectContaining({ stockId: stock.id, quantity: 1100, shipmentLink: expect.objectContaining({ shipmentId: combined }) }),
    ]);
    expect(f.state.fulfillment.purchases.find(purchase => purchase.id === origin.purchaseId)?.received).toBe(2900);
    expect(f.state.orders[0].handoffAt).toBeNull();

    f.run({
      type: 'fulfillment.procurement.receive',
      payload: { id: other.purchaseId, destination: 'supplier', quantity: 600, rejected: 0,
        location: '模拟并票直发交货地点', date: batchDate, evidence: '模拟承运签收 600 米', fileIds: [] },
    });
    f.run({ type: 'fulfillment.shipments.factoryHandover', payload: { id: combined, at: f.context.now, evidence: '模拟承运签收' } }, logistics);
    for (const id of [direct, combined]) {
      availableForDeparture(f, id);
      f.run({ type: 'fulfillment.shipments.depart', payload: { id, at: f.context.now, evidence: '模拟离港', fileIds: [] } }, logistics);
    }
    expect(f.state.fulfillment.shipments.map(row => row.state)).toEqual(['departed', 'departed']);
    expect(f.state.fulfillment.stockMovements.filter(move => move.kind === 'issue')).toEqual(beforeRepeat.stockMovements.filter(move => move.kind === 'issue'));
  });

  it('按实际分次收货；库存被预留后禁止仓库普通出库，撤回本票后恢复可排量', () => {
    const f = shipmentBatchFixture();
    const origin = f.finished(2900);
    const transferId = f.run(dispatchWarehouse(origin.purchaseId, 1100)).id!;
    const firstReceipt = f.run(receiveWarehouse(origin.purchaseId, transferId, 600), warehouse).id!;
    const first = f.state.fulfillment.stock.find(lot => lot.receiptId === firstReceipt)!;
    expect(() => f.run(receiveWarehouse(origin.purchaseId, transferId, 501), warehouse)).toThrow();
    expect(() => f.run(batchSubmit([warehouseAllocation(origin, first.id, 601)]))).toThrow();
    const secondReceipt = f.run(receiveWarehouse(origin.purchaseId, transferId, 500), warehouse).id!;
    const second = f.state.fulfillment.stock.find(lot => lot.receiptId === secondReceipt)!;
    const stockLine = warehouseAllocation(origin, first.id, 600);
    const command = batchSubmit([stockLine]);
    const id = f.run(command).id!;
    const beforeConflict = structuredClone(f.state);
    expect(() => f.run(batchSubmit([warehouseAllocation(origin, first.id, 1)]))).toThrow();
    expect(() => f.run({
      type: 'fulfillment.inventory.move',
      payload: { id: first.id, kind: 'issue', quantity: 1, person: '模拟其他领用', location: '模拟领用地', note: '模拟占用冲突' },
    }, warehouse)).toThrow();
    expect(f.state).toEqual(beforeConflict);
    f.run({ type: 'fulfillment.shipments.cancel', payload: { id, reason: '模拟客户改期' } });
    const combinedAllocation = {
      ...stockLine, quantity: 1100,
      sources: [...stockLine.sources, ...warehouseAllocation(origin, second.id, 500).sources],
    };
    expect(() => f.run(batchSubmit([combinedAllocation]))).not.toThrow();
    expect(f.state.fulfillment.stock.map(lot => lot.available)).toEqual([600, 500]);
  });

  it('本票必须明确核对，来源分配必须一致，不能从另一个条目的仓批扣货', () => {
    const f = shipmentBatchFixture();
    const origin = f.finished(2900);
    const other = f.finished(600);
    const transferId = f.run(dispatchWarehouse(other.purchaseId, 600)).id!;
    const receiptId = f.run(receiveWarehouse(other.purchaseId, transferId, 600), warehouse).id!;
    const otherLot = f.state.fulfillment.stock.find(lot => lot.receiptId === receiptId)!;
    const before = structuredClone(f.state);
    const direct = batchSubmit([factoryAllocation(origin, 100)]);
    expect(() => f.run({ ...direct, payload: { ...direct.payload, handoff: undefined } })).toThrow();
    expect(() => f.run(batchSubmit([{ ...factoryAllocation(origin, 100), quantity: 50 }]))).toThrow();
    expect(() => f.run(batchSubmit([warehouseAllocation(origin, otherLot.id, 100)]))).toThrow();
    expect(f.state).toEqual(before);
  });

  it.each(['先排旧票', '先转仓'] as const)('已有历史整单交接时，旧客户端也不能跨路径重复占量（%s）', first => {
    const f = shipmentBatchFixture();
    const origin = f.finished(2900);
    f.state.orders[0].handoffAt = f.context.now;
    const draft = batchSubmit([]);
    const old = {
      ...draft, payload: { ...draft.payload, handoff: undefined, lines: [{
        orderId: origin.orderId, lineId: origin.lineId, productionId: origin.productionId, quantity: 2000, factoryConfirmedAt: batchDate,
      }] },
    };
    const transfer = dispatchWarehouse(origin.purchaseId, 1100);
    const [successful, excess] = first === '先排旧票' ? [old, transfer] : [transfer, old];
    expect(f.run(successful).id).toBeTruthy();
    const before = structuredClone(f.state);
    expect(() => f.run(excess)).toThrow();
    expect(f.state).toEqual(before);
  });

  it('supports logistics returning a batch handoff with reason, blocks acceptance while returned, and clears return on business resubmission', () => {
    const f = shipmentBatchFixture();
    const origin = f.finished(2900);
    const shipmentId = f.run(batchSubmit([{
      orderId: origin.orderId, lineId: origin.lineId, productionId: origin.productionId, quantity: 1200, factoryConfirmedAt: batchDate,
      sources: [{ kind: 'factory', quantity: 1200 }],
    }])).id;

    // 1. 后勤退回业务员并保留原因
    f.run({ type: 'fulfillment.shipments.return', payload: { id: shipmentId, reason: '目的港与信用证条款不符，请改为 Gothenburg' } }, logistics);
    const returnedShipment = f.state.fulfillment.shipments.find(s => s.id === shipmentId)!;
    expect(returnedShipment.returned?.reason).toBe('目的港与信用证条款不符，请改为 Gothenburg');
    expect(returnedShipment.returnHistory).toHaveLength(1);
    expect(returnedShipment.accepted).toBeUndefined();

    // 2. 退回状态下不能直接接手，也不能重复退回
    expect(() => f.run({ type: 'fulfillment.shipments.accept', payload: { id: shipmentId } }, logistics)).toThrow('已退回业务修改');
    expect(() => f.run({ type: 'fulfillment.shipments.return', payload: { id: shipmentId, reason: '重复退回' } }, logistics)).toThrow('已退回业务');

    // 3. 业务修改后重新提交本票交接，自动清除 returned 但保留历史，回到待物流接手
    f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        ...batchSubmit([{
          orderId: origin.orderId, lineId: origin.lineId, productionId: origin.productionId, quantity: 1200, factoryConfirmedAt: batchDate,
          sources: [{ kind: 'factory', quantity: 1200 }],
        }]).payload,
        id: shipmentId,
        portOfDischarge: 'Gothenburg',
      },
    });
    const resubmitted = f.state.fulfillment.shipments.find(s => s.id === shipmentId)!;
    expect(resubmitted.returned).toBeUndefined();
    expect(resubmitted.returnHistory).toHaveLength(1);

    // 4. 后勤重新接手成功
    f.run({ type: 'fulfillment.shipments.accept', payload: { id: shipmentId } }, logistics);
    expect(f.state.fulfillment.shipments.find(s => s.id === shipmentId)!.accepted).toBeTruthy();

    // 5. 已登记工厂交运后禁止直接退回（须先撤回交运）
    f.run({ type: 'fulfillment.procurement.receive', payload: { id: origin.purchaseId, quantity: 1200, rejected: 0, date: batchDate, destination: 'supplier', location: '工厂出货区', evidence: '厂内放行单', note: '', fileIds: [] } });
    f.run({ type: 'fulfillment.shipments.factoryHandover', payload: { id: shipmentId, at: `${batchDate}T10:00:00Z`, evidence: '提货回执' } }, logistics);
    expect(() => f.run({ type: 'fulfillment.shipments.return', payload: { id: shipmentId, reason: '已交运后退回' } }, logistics)).toThrow('已有工厂交运或仓库出库记录');
  });

  it('blocks pack and ready before accept or while returned, and clears draft packing on return to prevent resubmission deadlock (P1-1)', () => {
    const f = shipmentBatchFixture();
    const origin = f.finished(2900);
    const shipmentId = f.run(batchSubmit([factoryAllocation(origin, 1000)])).id!;
    const packCmd = {
      type: 'fulfillment.shipments.pack' as const,
      payload: { id: shipmentId, lines: [{ lineId: origin.lineId, productionId: origin.productionId, carton: 'R-1', quantity: 1000, netWeight: 100, grossWeight: 110, volume: 1, note: '' }] },
    };

    // Unaccepted handoff shipment cannot pack or mark ready
    expect(() => f.run(packCmd, logistics)).toThrow('接手');
    expect(() => f.run({ type: 'fulfillment.shipments.ready', payload: { id: shipmentId } }, logistics)).toThrow('接手');

    // Accept and record draft packing, then return -> draft packing is cleared and noted in event
    f.run({ type: 'fulfillment.shipments.accept', payload: { id: shipmentId } }, logistics);
    f.run(packCmd, logistics);
    expect(f.state.fulfillment.packing.filter(p => p.shipmentId === shipmentId)).toHaveLength(1);

    f.run({ type: 'fulfillment.shipments.return', payload: { id: shipmentId, reason: '数量改 800 米' } }, logistics);
    expect(f.state.fulfillment.packing.filter(p => p.shipmentId === shipmentId)).toHaveLength(0);
    expect(f.state.events[0].text).toContain('已清除 1 条草稿装箱');

    // While returned, pack and ready remain blocked
    expect(() => f.run(packCmd, logistics)).toThrow('已退回业务');
    expect(() => f.run({ type: 'fulfillment.shipments.ready', payload: { id: shipmentId } }, logistics)).toThrow('已退回业务');

    // Business can now edit & resubmit without being deadlocked by stale draft packing
    f.run({
      type: 'fulfillment.shipments.save',
      payload: { ...batchSubmit([factoryAllocation(origin, 800)]).payload, id: shipmentId },
    });
    expect(f.state.fulfillment.shipments.find(s => s.id === shipmentId)!.lines[0].quantity).toBe(800);
  });

  it('enforces capacity conservation for direct warehouse receipts without factoryTransferId and releases rejected transfer balance (P1-3)', () => {
    const f = shipmentBatchFixture();
    const origin = f.finished(2900);
    // Reserve 1800 factory direct + 1100 warehouse transfer = 2900 (0 remaining)
    f.run(batchSubmit([factoryAllocation(origin, 1800)]));
    const transferId = f.run(dispatchWarehouse(origin.purchaseId, 1100)).id!;

    // Direct warehouse receipt without factoryTransferId cannot bypass factoryShipped + warehouseBound
    expect(() => f.run({
      type: 'fulfillment.procurement.receive',
      payload: { id: origin.purchaseId, quantity: 100, rejected: 0, destination: 'warehouse', location: '主仓', date: batchDate, evidence: '绕过在途直接入库', fileIds: [] },
    }, warehouse)).toThrow('超过最终完工数量');

    // Receiving the 1100 transfer with 900 accepted + 200 rejected releases 200 back to factory balance
    f.run({
      type: 'fulfillment.procurement.receive',
      payload: { id: origin.purchaseId, factoryTransferId: transferId, warehouseId: f.warehouseId, quantity: 900, rejected: 200, destination: 'warehouse', location: '主仓', date: batchDate, evidence: '点收900拒收200', fileIds: [] },
    }, warehouse);
    // Released 200 can now be dispatched to warehouse or shipped factory-direct, but 201 is rejected
    expect(() => f.run(dispatchWarehouse(origin.purchaseId, 201))).toThrow('超过工厂可发余额');
    expect(f.run(dispatchWarehouse(origin.purchaseId, 200)).id).toBeTruthy();
  });
});
