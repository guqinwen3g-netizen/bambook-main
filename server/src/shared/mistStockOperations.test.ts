import { describe, expect, it } from 'vitest';
import { createMistState, getMistReviewTasks } from './mistWorkspace';
import { applyFulfillmentCommand, fulfillmentCommandPermission, freeQuantity, type FulfillmentShipment } from './mistFulfillment';
import { applyStockOperation, autoIssueForDeparture, issueWarehouseShipment, releaseWarehouseShipmentReservations, replaceWarehouseShipmentReservations, reverseWarehouseShipmentIssue, stockAgeDays, stockInTransit, stockUnitCost, warehouseShipmentIssueBlocker, warehouseShipmentStockOptions } from './mistStockOperations';
import { returnCommercialSampleLoan } from './mistCommercialSampleLoan';

let n = 0;
const ctx = { id: () => `op-${++n}`, now: '2026-11-03T02:00:00Z', actorName: '仓库陈晓', actorId: 'warehouse', can: () => true, authority: { supplier: {}, orderReviewerIds: { garment: ['reviewer'], fabric: ['reviewer'] } } };
const reviewer = { ...ctx, actorId: 'reviewer', actorName: '周敏' };
function fixture() {
  const root = createMistState(ctx, 'empty');
  root.customers.push({ id: 'c', name: '客户', code: 'C' } as any);
  root.orders.push({ id: 'o', code: 'SO-1', type: 'fabric', customerId: 'c' } as any, { id: 'o2', code: 'SO-2', type: 'fabric', customerId: 'c' } as any);
  root.orderLines.push({ id: 'l', orderId: 'o', name: '涤棉布', unit: '米' } as any, { id: 'l2', orderId: 'o2', name: '涤棉布', unit: '米' } as any);
  root.fulfillment.warehouses.push({ id: 'w1', code: 'SH', name: '上海仓', address: '', active: true } as any, { id: 'w2', code: 'NB', name: '宁波仓', address: '', active: true } as any);
  root.fulfillment.purchases.push({ id: 'po', orderId: 'o', lineId: 'l', unit: '米', kind: 'finished' } as any);
  root.productions.push({ id: 'p', sourcePurchaseId: 'po', orderId: 'o', lineId: 'l' } as any);
  root.fulfillment.stock.push({ id: 's', purchaseId: 'po', orderId: 'o', lineId: 'l', name: '涤棉布', unit: '米', quantity: 100, available: 100, warehouseId: 'w1', location: 'A-01', positions: [{ location: 'A-01', available: 60 }, { location: 'A-02', available: 40 }], owner: '公司', createdAt: '2026-10-01T02:00:00Z' } as any);
  const run = (command: any, c: any = ctx) => applyFulfillmentCommand(root, command, c);
  return { root, run, stock: () => root.fulfillment.stock.find(s => s.id === 's')! };
}

describe('stock reservation', () => {
  it('holds quantity for one order line and keeps it from other issues until released', () => {
    const f = fixture();
    const id = f.run({ type: 'fulfillment.stock.reserve', payload: { stockId: 's', orderId: 'o2', lineId: 'l2', quantity: 70, purpose: 'SO-2 大货' } }).id!;
    expect(freeQuantity(f.stock())).toBe(30);
    expect(() => f.run({ type: 'fulfillment.stock.reserve', payload: { stockId: 's', orderId: 'o', lineId: 'l', quantity: 31, purpose: '超量' } })).toThrow('可预留数量不足');
    expect(() => f.run({ type: 'fulfillment.inventory.move', payload: { id: 's', kind: 'issue', quantity: 50, sourceLocation: 'A-01', location: '外发', person: '工厂', note: '领料' } })).toThrow('已预留');
    expect(fulfillmentCommandPermission({ type: 'fulfillment.stock.reserve' } as any)).toBe('orders:write');
    f.run({ type: 'fulfillment.stock.release', payload: { stockId: 's', reservationId: id, reason: '客户取消' } });
    expect(freeQuantity(f.stock())).toBe(100);
    expect(f.stock().reservations![0]).toMatchObject({ releasedBy: '仓库陈晓', releaseReason: '客户取消' });
    expect(() => f.run({ type: 'fulfillment.stock.release', payload: { stockId: 's', reservationId: id, reason: '再次' } })).toThrow('没有有效预留');
    expect(f.root.fulfillment.stockMovements.map(m => m.kind)).toEqual(['reserve', 'release']);
  });
});

describe('warehouse transfer', () => {
  it('moves goods out, holds them in transit, and receives them into the new warehouse', () => {
    const f = fixture();
    expect(() => f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 10, toWarehouseId: 'w1', toLocation: 'B', carrier: '自提', note: '调仓' } })).toThrow('请用移位');
    const id = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 40, sourceLocation: 'A-02', toWarehouseId: 'w2', toLocation: 'N-01', carrier: '顺丰物流', note: '宁波发货' } }).id!;
    expect(f.stock()).toMatchObject({ available: 60, warehouseId: 'w1' });
    expect(stockInTransit(f.root, 's')).toBe(40);
    expect(f.root.fulfillment.stockTransfers![0]).toMatchObject({ code: 'TRF-2611-001', state: 'inTransit', fromLocation: 'A-02' });
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id, note: '点收无误' } });
    expect(f.stock()).toMatchObject({ available: 100, warehouseId: 'w1' });
    expect(stockInTransit(f.root, 's')).toBe(0);
    expect(f.stock().positions).toContainEqual({ location: '宁波仓 · N-01', available: 40 });
    expect(() => f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id, note: '重复' } })).toThrow('没有在途调拨');
    const kinds = f.root.fulfillment.stockMovements.filter(m => m.transferId === id).map(m => m.kind);
    expect(kinds).toEqual(['transferOut', 'transferIn']);
  });
  it('keeps a lot without a registered warehouse split until all of it arrives', () => {
    const f = fixture();
    delete (f.stock() as any).warehouseId;
    const id = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 40, sourceLocation: 'A-02', toWarehouseId: 'w2', toLocation: 'N-01', carrier: '车队', note: '调仓' } }).id!;
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id, note: '到仓' } });
    expect(f.stock().warehouseId).toBeUndefined();
    expect(f.stock().positions).toContainEqual({ location: '宁波仓 · N-01', available: 40 });
  });
  it('moves the lot to the new warehouse when all of it is transferred', () => {
    const f = fixture();
    const a = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 60, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'N', carrier: '车队', note: '整批调仓' } }).id!;
    const b = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 40, sourceLocation: 'A-02', toWarehouseId: 'w2', toLocation: 'N', carrier: '车队', note: '整批调仓' } }).id!;
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: a, note: '到仓' } });
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: b, note: '到仓' } });
    expect(f.stock()).toMatchObject({ available: 100, warehouseId: 'w2', location: 'N' });
  });
});

describe('stock count', () => {
  it('records no-difference counts directly and sends differences to a reviewer before adjusting', () => {
    const f = fixture();
    const clean = f.run({ type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 's', location: 'A-01', counted: 60 }], note: '月末盘点' } }).id!;
    expect(f.root.fulfillment.stockCounts!.find(c => c.id === clean)!.state).toBe('approved');
    const id = f.run({ type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 's', location: 'A-01', counted: 57.5 }, { stockId: 's', location: 'A-02', counted: 41 }], note: '季度盘点' } }).id!;
    expect(f.stock().available).toBe(100);
    const review = getMistReviewTasks(f.root).find(t => t.entityId === id)!;
    expect(review).toMatchObject({ kind: 'stockCount', reviewerIds: ['reviewer'], status: 'pending' });
    expect(() => f.run({ type: 'fulfillment.stock.count.decide', payload: { id, decision: 'approved', note: '自批' } })).toThrow('审批名单');
    f.run({ type: 'fulfillment.stock.count.decide', payload: { id, decision: 'approved', note: '同意调整' } }, reviewer);
    expect(f.stock().available).toBe(98.5);
    const adjust = f.root.fulfillment.stockMovements.filter(m => m.kind === 'adjust');
    expect(adjust.map(m => m.quantity)).toEqual([-2.5, 1]);
    expect(adjust.every(m => m.countId === id)).toBe(true);
  });
  it('refuses to apply a count when the book changed after counting, and requires a reviewer', () => {
    const f = fixture();
    const id = f.run({ type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 's', location: 'A-01', counted: 50 }], note: '盘点' } }).id!;
    f.run({ type: 'fulfillment.inventory.move', payload: { id: 's', kind: 'issue', quantity: 5, sourceLocation: 'A-01', location: '外发', person: '工厂', note: '领料' } });
    expect(() => f.run({ type: 'fulfillment.stock.count.decide', payload: { id, decision: 'approved', note: '同意' } }, reviewer)).toThrow('账面已变化');
    expect(() => f.run({ type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 's', location: 'A-01', counted: 1 }], note: '盘点' } }, { ...ctx, authority: { supplier: {} } })).toThrow('尚无除盘点人外的审批人');
  });
});

describe('other receipts', () => {
  it('preserves measured roll weight when leftover fabric returns with its original source', () => {
    const f = fixture();
    const id = f.run({ type: 'fulfillment.stock.receiveOther', payload: { orderId: 'o', lineId: 'l', reason: 'leftover', source: '工厂退料 DN-89', name: '余料', unit: '米', quantity: 2.6, warehouseId: 'w1', location: 'C-2', evidence: '原供料单 DN-88、退料点收 DN-89', rolls: [{ roll: 'R2-RETURN', quantity: 2.6, weightKg: 1.04 }] } }).id!;
    expect(f.root.fulfillment.stock.find(s => s.id === id)?.rolls).toEqual([{ roll: 'R2-RETURN', quantity: 2.6, weightKg: 1.04 }]);
  });
  it.each([0, -1, NaN, Infinity, 1.00001])('rejects invalid optional return roll weight %s before creating stock', weightKg => {
    const f = fixture(), before = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.stock.receiveOther', payload: { orderId: 'o', lineId: 'l', reason: 'leftover', source: '工厂退料', name: '余料', unit: '米', quantity: 2.6, location: 'C-2', evidence: '退料点收', rolls: [{ roll: 'R2', quantity: 2.6, weightKg }] } })).toThrow('重量');
    expect(f.root).toEqual(before);
  });
  it('records customer-supplied material with its source, evidence, roll list and ownership', () => {
    const f = fixture();
    expect(() => f.run({ type: 'fulfillment.stock.receiveOther', payload: { orderId: 'o', lineId: 'l', reason: 'customer', source: '客户来料', name: '里布', unit: '米', quantity: 30, location: 'C-1', evidence: '送货单 88', rolls: [{ roll: 'R1', quantity: 10 }] } })).toThrow('码单合计');
    expect(() => f.run({ type: 'fulfillment.stock.receiveOther', payload: { orderId: 'o', lineId: 'l', reason: 'toString', source: 'x', name: 'x', unit: '米', quantity: 1, location: 'x', evidence: 'x' } })).toThrow('来源类型');
    const id = f.run({ type: 'fulfillment.stock.receiveOther', payload: { orderId: 'o', lineId: 'l', reason: 'customer', source: '客户来料 DN-88', name: '里布', unit: '米', quantity: 30, warehouseId: 'w1', location: 'C-1', evidence: '送货单 88', dyeLot: 'D-7', rolls: [{ roll: 'R1', quantity: 18 }, { roll: 'R2', quantity: 12 }] } }).id!;
    expect(f.root.fulfillment.stock.find(s => s.id === id)).toMatchObject({ sourceKind: 'other', ownership: 'Transferred', ownerCustomerId: 'c', available: 30, dyeLot: 'D-7', otherReceipt: { reason: 'customer', source: '客户来料 DN-88' } });
    expect(f.root.fulfillment.stockMovements.at(-1)).toMatchObject({ kind: 'receive', stockId: id, quantity: 30, warehouseId: 'w1' });
  });
});

describe('departure issue', () => {
  it('issues finished goods held in our warehouse once, after any quantity linked by hand', () => {
    const f = fixture();
    f.root.fulfillment.stockMovements.push({ id: 'manual', stockId: 's', kind: 'issue', quantity: 20, location: '码头', person: '货代', note: '先行出库', at: ctx.now, actor: '仓库', shipmentLink: { shipmentId: 'sh', productionId: 'p', evidence: '核对', actor: '仓库', at: ctx.now } } as any);
    const shipment = { id: 'sh', code: 'SHP-1', consignee: '收货人', state: 'departed', lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 70 }] } as any;
    f.root.fulfillment.shipments.push(shipment);
    autoIssueForDeparture(f.root, shipment, ctx);
    const auto = f.root.fulfillment.stockMovements.filter(m => m.id !== 'manual' && m.kind === 'issue');
    expect(auto.map(m => [m.sourceLocation, m.quantity])).toEqual([['A-01', 50]]);
    expect(auto[0].shipmentLink).toMatchObject({ shipmentId: 'sh', productionId: 'p' });
    expect(f.stock().available).toBe(50);
  });
  it('does not take stock reserved for another order', () => {
    const f = fixture();
    f.run({ type: 'fulfillment.stock.reserve', payload: { stockId: 's', orderId: 'o2', lineId: 'l2', quantity: 90, purpose: 'SO-2' } });
    const shipment = { id: 'sh', code: 'SHP-1', consignee: '收货人', state: 'departed', lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 70 }] } as any;
    // This in-place helper is used within the outer command transaction; insufficient quantity is an error.
    expect(()=>autoIssueForDeparture(f.root, shipment, ctx)).toThrow('来源库存可出库数量不足');
  });
  it('uses its own line reservation for the shipment', () => {
    const f = fixture();
    f.run({ type: 'fulfillment.stock.reserve', payload: { stockId: 's', orderId: 'o', lineId: 'l', quantity: 70, purpose: 'SHP-1' } });
    const shipment = { id: 'sh', code: 'SHP-1', consignee: '收货人', state: 'departed', lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 70 }] } as any;
    autoIssueForDeparture(f.root, shipment, ctx);
    expect(f.stock().available).toBe(30);
    expect(f.stock().reservations![0].issued).toBe(70);
    expect(freeQuantity(f.stock())).toBe(30);
  });
});

describe('explicit shipment stock custody', () => {
  function warehouseFixture() {
    const f = fixture();
    Object.assign(f.root.fulfillment.purchases[0], { state: 'approved' });
    f.stock().receiptId = 'receipt';
    Object.assign(f.stock(), { quantity: 1100, available: 1100, onHand: 1100 });
    f.stock().positions = [{ location: 'A-01', available: 600 }, { location: 'A-02', available: 500 }];
    f.root.fulfillment.receipts.push({ id: 'receipt', purchaseId: 'po', quantity: 1100, destination: 'warehouse' } as any);
    const shipment = (id: string, quantity: number, stockId = 's'): FulfillmentShipment => ({
      id, code: 'SHP-' + id, consignee: '收货人', state: 'preparing',
      lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity, factoryConfirmedAt: '2026-11-03',
        sources: [{ kind: 'warehouse', stockId, quantity }] }],
    } as FulfillmentShipment);
    return { ...f, shipment };
  }

  it('holds the exact 1100 m returned to the warehouse and rejects competing picks, generic issues and transfers', () => {
    const f = warehouseFixture(), a = f.shipment('a', 1100), b = f.shipment('b', 1);
    f.root.fulfillment.shipments.push(a, b);
    replaceWarehouseShipmentReservations(f.root, a, ctx);
    replaceWarehouseShipmentReservations(f.root, a, ctx);
    expect(f.stock().reservations).toHaveLength(1);
    expect(f.root.fulfillment.stockMovements.filter(row => row.kind === 'reserve')).toHaveLength(1);
    expect(freeQuantity(f.stock())).toBe(0);
    const before = structuredClone(f.root);
    expect(() => replaceWarehouseShipmentReservations(f.root, b, ctx)).toThrow('来源库存可预留数量不足');
    expect(() => f.run({ type: 'fulfillment.inventory.move', payload: { id: 's', kind: 'issue', quantity: 1, sourceLocation: 'A-01', location: '另票', person: '货代', note: '交货' } })).toThrow('已预留');
    expect(() => f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 1, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'B', carrier: '卡车', note: '正常转仓' } })).toThrow('可调拨数量不足');
    expect(() => f.run({ type: 'fulfillment.stock.release', payload: { stockId: 's', reservationId: f.stock().reservations![0].id, reason: '直接释放' } })).toThrow('从原出运请求释放');
    expect(f.root).toEqual(before);
    releaseWarehouseShipmentReservations(f.root, a, ctx);
    replaceWarehouseShipmentReservations(f.root, b, ctx);
    expect(freeQuantity(f.stock())).toBe(1099);
  });

  it('issues actual stock once for a mixed shipment and restores positions on recorded reversal', () => {
    const f = warehouseFixture(), a = f.shipment('a', 1100);
    a.lines[0].quantity = 2900;
    a.lines[0].sources!.push({ kind: 'factory', quantity: 1800 });
    f.root.fulfillment.shipments.push(a);
    replaceWarehouseShipmentReservations(f.root, a, ctx);
    expect(warehouseShipmentIssueBlocker(f.root, a)).toContain('尚未');
    issueWarehouseShipment(f.root, a, 's', ctx, '承运签收单');
    expect(f.stock()).toMatchObject({ available: 0, onHand: 0 });
    expect(warehouseShipmentIssueBlocker(f.root, a)).toBe('');
    expect(a.warehouseIssues![0]).toMatchObject({ stockId: 's', actorId: 'warehouse', evidence: '承运签收单' });
    expect(() => issueWarehouseShipment(f.root, a, 's', ctx, '重复签收')).toThrow('已登记出库');
    expect(() => releaseWarehouseShipmentReservations(f.root, a, ctx)).toThrow('已交货');
    autoIssueForDeparture(f.root, a, ctx);
    expect(f.root.fulfillment.stockMovements.filter(row => row.kind === 'issue').map(row => [row.sourceLocation, row.quantity]))
      .toEqual([['A-01', 600], ['A-02', 500]]);
    reverseWarehouseShipmentIssue(f.root, a, 's', ctx, '承运退回入原库位');
    expect(f.stock()).toMatchObject({ available: 1100, onHand: 1100, positions: [{ location: 'A-01', available: 600 }, { location: 'A-02', available: 500 }] });
    expect(freeQuantity(f.stock())).toBe(0);
    expect(warehouseShipmentIssueBlocker(f.root, a)).toContain('尚未');
    expect(a.warehouseIssues![0].reversed).toMatchObject({ evidence: '承运退回入原库位' });
    issueWarehouseShipment(f.root, a, 's', ctx, '重新交运签收单');
    expect(a.warehouseIssues).toHaveLength(2);
    expect(f.stock().available).toBe(0);
    expect(warehouseShipmentIssueBlocker(f.root, a)).toBe('');
  });

  it('limits lot projection to eligible receipt-backed sources and current visible branch', () => {
    const f = warehouseFixture(), a = f.shipment('a', 1);
    const visible = structuredClone(f.root);
    visible.fulfillment.stock = [];
    expect(warehouseShipmentStockOptions(f.root, visible)).toEqual([expect.objectContaining({ id: 's', lineId: 'l', productionId: 'p', available: 1100 })]);
    visible.productions = [];
    expect(warehouseShipmentStockOptions(f.root, visible)).toEqual([]);
    f.root.fulfillment.receipts[0].reversed = { at: ctx.now, actor: ctx.actorName, reason: '误记' };
    expect(warehouseShipmentStockOptions(f.root, f.root)).toEqual([]);
    expect(() => replaceWarehouseShipmentReservations(f.root, a, ctx)).toThrow('库存批次与本票');
    expect(f.stock().reservations).toBeUndefined();
  });

  it('permits exact warehouse issue from a fabric direct purchase without a production branch', () => {
    const f = warehouseFixture(), a = f.shipment('a', 1100);
    Object.assign(f.root.fulfillment.purchases[0], { kind: 'material', materialKind: 'fabric' });
    f.root.productions.length = 0;
    delete a.lines[0].productionId;
    expect(warehouseShipmentStockOptions(f.root, f.root)[0]).toMatchObject({ id: 's', productionId: undefined });
    replaceWarehouseShipmentReservations(f.root, a, ctx);
    issueWarehouseShipment(f.root, a, 's', ctx, '出库交运证明');
    expect(warehouseShipmentIssueBlocker(f.root, a)).toBe('');
    expect(f.stock().available).toBe(0);
  });
});

it('book unit cost comes from a bought lot or an other receipt, not from a processing fee', () => {
  const f = fixture();
  Object.assign(f.root.fulfillment.purchases[0], { price: 3.2, currency: 'CNY' });
  expect(stockUnitCost(f.root, f.stock())).toEqual({ unitCost: 3.2, currency: 'CNY' });
  f.root.fulfillment.purchases[0].kind = 'processing';
  expect(stockUnitCost(f.root, f.stock())).toBeUndefined();
});
it('stock age counts Beijing business days since receipt', () => {
  expect(stockAgeDays({ createdAt: '2026-10-01T17:00:00Z' }, '2026-11-03T02:00:00Z')).toBe(32);
  expect(stockAgeDays({ createdAt: '' }, '2026-11-03T02:00:00Z')).toBe(0);
});

describe('Wave 1 hardening: reservations, cross-warehouse transfer, onHand and count guards', () => {
  it('blocks stock count loss approval when it eats into ordinary business reservations (P0-3)', () => {
    const f = fixture();
    f.run({ type: 'fulfillment.stock.reserve', payload: { stockId: 's', orderId: 'o2', lineId: 'l2', quantity: 90, purpose: 'SO-2 普通业务预留' } });
    const countId = f.run({ type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 's', location: 'A-01', counted: 40 }], note: '盘亏 20 米' } }).id!;
    const before = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.stock.count.decide', payload: { id: countId, decision: 'approved', note: '批准盘亏' } }, reviewer)).toThrow('已预留货物');
    expect(f.root).toEqual(before);
  });

  it('resolves split position warehouse to block same-warehouse transfer and allow return transfer to primary warehouse (P2-1)', () => {
    const f = fixture();
    const t1 = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 40, sourceLocation: 'A-02', toWarehouseId: 'w2', toLocation: 'N-01', carrier: '卡车', note: '调往宁波仓' } }).id!;
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: t1, note: '宁波仓点收' } });

    // Trying to transfer from '宁波仓 · N-01' back into 'w2' (宁波仓) is blocked as same-warehouse
    expect(() => f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 10, sourceLocation: '宁波仓 · N-01', toWarehouseId: 'w2', toLocation: 'N-02', carrier: '卡车', note: '同仓自调' } })).toThrow('请用移位');

    // Transferring from '宁波仓 · N-01' back to 'w1' (上海仓) succeeds with accurate fromWarehouseId = 'w2' and clean location
    const t2 = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 40, sourceLocation: '宁波仓 · N-01', toWarehouseId: 'w1', toLocation: 'A-03', carrier: '卡车', note: '调回上海仓' } }).id!;
    expect(f.root.fulfillment.stockTransfers!.find(t => t.id === t2)).toMatchObject({ fromWarehouseId: 'w2', toWarehouseId: 'w1', fromLocation: '宁波仓 · N-01' });
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: t2, note: '上海仓点收' } });
    expect(f.stock().positions).toContainEqual({ location: 'A-03', available: 40 });
    expect(f.stock().positions!.some(pos => pos.location.includes('上海仓 · '))).toBe(false);
  });

  it('maintains onHand during autoIssueForDeparture, guards receiveOther on cancelled orders and validates stock.count warehouseId (P2-1)', () => {
    const f = fixture();
    f.stock().onHand = 100;
    const shipment = { id: 'sh', code: 'SHP-ONHAND', consignee: '收货人', state: 'departed', lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 35 }] } as any;
    autoIssueForDeparture(f.root, shipment, ctx);
    expect(f.stock()).toMatchObject({ available: 65, onHand: 65 });

    // stock.count with warehouseId rejects lots/positions in another warehouse
    expect(() => f.run({ type: 'fulfillment.stock.count', payload: { warehouseId: 'w2', lines: [{ stockId: 's', location: 'A-01', counted: 25 }], note: '跨仓错盘' } })).toThrow('不属于所选仓库');
    expect(f.run({ type: 'fulfillment.stock.count', payload: { warehouseId: 'w1', lines: [{ stockId: 's', location: 'A-01', counted: 25 }], note: '上海仓盘点' } }).id).toBeTruthy();

    // receiveOther rejects cancelled/void orders
    f.root.orders[0].governance = { status: 'cancelled' } as any;
    expect(() => f.run({ type: 'fulfillment.stock.receiveOther', payload: { orderId: 'o', lineId: 'l', reason: 'leftover', source: '退料', name: '余料', unit: '米', quantity: 5, location: 'C-1', evidence: '单据' } })).toThrow('已取消');
  });

  it('Wave 29 Track 2 (P1-4): blocks stock.reserve for cancelled, void, pending-cancel orders and closed or pending-closure order lines', () => {
    const f = fixture();
    const reserve = (orderId = 'o2', lineId = 'l2') => f.run({
      type: 'fulfillment.stock.reserve',
      payload: { stockId: 's', orderId, lineId, quantity: 10, purpose: '锁库测试' },
    });

    // 1) 已取消订单禁锁库
    f.root.orders[1].governance = { status: 'cancelled' } as any;
    const beforeCancel = structuredClone(f.root);
    expect(() => reserve()).toThrow('已取消');
    expect(f.root).toEqual(beforeCancel);

    // 2) 已作废订单禁锁库
    f.root.orders[1].governance = { status: 'void' } as any;
    expect(() => reserve()).toThrow('已作废');

    // 3) 取消审批中订单禁锁库
    f.root.orders[1].governance = { status: 'approved', cancellation: { status: 'pending' } } as any;
    expect(() => reserve()).toThrow('取消审批中');

    // 4) 行已结案 / 行结案审批中禁锁库
    f.root.orders[1].governance = { status: 'approved' } as any;
    (f.root.orderLines[1] as any).closure = { status: 'closed', quantity: 0, ordered: 100 };
    expect(() => reserve()).toThrow('已结案');
    (f.root.orderLines[1] as any).closure = { status: 'pending', quantity: 0, ordered: 100 };
    expect(() => reserve()).toThrow('结案审批中');

    // 5) 恢复正常开启订单行后允许预留
    delete (f.root.orderLines[1] as any).closure;
    const res = reserve();
    expect(res.id).toBeTruthy();
    expect(freeQuantity(f.stock())).toBe(90);
  });
});

describe('Wave 70-Fix-E: transfer guards, reversed receipt exclusion, BigInt roll sum and trim', () => {
  it('requires explicit sourceLocation when stock spans multiple warehouses before mutating', () => {
    const f = fixture();
    const t1 = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 40, sourceLocation: 'A-02', toWarehouseId: 'w2', toLocation: 'N-01', carrier: '卡车', note: '分仓' } }).id!;
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: t1, note: '到仓' } });
    const before = structuredClone(f.root);
    // 省略 sourceLocation 时即使目标仓是 w1 也必须在改写库存前被拦下
    expect(() => f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 10, toWarehouseId: 'w1', toLocation: 'A-09', carrier: '卡车', note: '绕过同仓' } })).toThrow('分布在多个仓库');
    expect(f.root).toEqual(before);
  });

  it('validates toLocation, carrier and note before mutating stock via removeAtPosition', () => {
    const f = fixture();
    const before = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 10, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: '   ', carrier: '卡车', note: '依据' } })).toThrow('调入库位');
    expect(() => f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 10, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'N-01', carrier: '', note: '依据' } })).toThrow('承运 / 经手');
    expect(() => f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 10, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'N-01', carrier: '卡车', note: '  ' } })).toThrow('调拨依据');
    expect(f.root).toEqual(before);
  });

  it('trims purpose in reservation event text', () => {
    const f = fixture();
    f.run({ type: 'fulfillment.stock.reserve', payload: { stockId: 's', orderId: 'o2', lineId: 'l2', quantity: 10, purpose: '  SO-2 急单  ' } });
    expect(f.root.events[0].text).toBe('预留 10 米：SO-2 急单');
  });

  it('excludes reversed receipts in finished-goods autoIssueForDeparture', () => {
    const f = fixture();
    f.stock().receiptId = 'rc-rev';
    f.root.fulfillment.receipts.push({ id: 'rc-rev', purchaseId: 'po', destination: 'warehouse', quantity: 100, reversed: { at: ctx.now, actor: '仓库', reason: '误记冲回' } } as any);
    const shipment = { id: 'sh-rev', code: 'SHP-REV', consignee: '收货人', state: 'departed', lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 50 }] } as any;
    const before = structuredClone(f.stock());
    autoIssueForDeparture(f.root, shipment, ctx);
    expect(f.stock()).toEqual(before);
    expect(f.root.fulfillment.stockMovements.filter(m => m.kind === 'issue')).toHaveLength(0);
  });

  it('validates 1000-roll receiveOther totals using BigInt scale4 precision', () => {
    const f = fixture();
    const tinyRolls = Array.from({ length: 1000 }, (_, i) => ({ roll: `R-${i + 1}`, quantity: 0.0001 }));
    const id = f.run({ type: 'fulfillment.stock.receiveOther', payload: { orderId: 'o', lineId: 'l', reason: 'leftover', source: '退料', name: '零头布', unit: '米', quantity: 0.1, location: 'C-1', evidence: '单据', rolls: tinyRolls } }).id!;
    expect(f.root.fulfillment.stock.find(s => s.id === id)?.rolls).toHaveLength(1000);

    const hugeRolls = [
      ...Array.from({ length: 999 }, (_, i) => ({ roll: `H-${i + 1}`, quantity: 1e9 })),
      { roll: 'H-1000', quantity: 0.0001 },
    ];
    expect(() => f.run({ type: 'fulfillment.stock.receiveOther', payload: { orderId: 'o', lineId: 'l', reason: 'leftover', source: '退料', name: '超限码单', unit: '米', quantity: 1e9, location: 'C-2', evidence: '单据', rolls: hugeRolls } })).toThrow('码单合计');
  });
});

describe('W82-Fix-A P1-2: warehouse rename rewrites position prefixes atomically and blocks collisions', () => {
  it('rewrites split positions, in-transit transfers, pending counts, and open shipment issues without touching longer-prefix warehouses', () => {
    const f = fixture();
    f.root.fulfillment.warehouses.push({ id: 'w3', code: 'NB2', name: '宁波仓二期', address: '', active: true } as any);
    const t1 = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 30, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'N-01', carrier: '卡车', note: '分仓' } }).id!;
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: t1, note: '到仓' } });
    // 添加一个更长前缀仓库的库位，确认不会被误改
    f.stock().positions!.push({ location: '宁波仓二期 · X-01', available: 5 });
    f.stock().available += 5;
    // 在途调拨从 w2 出发
    const tOpen = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 10, sourceLocation: '宁波仓 · N-01', toWarehouseId: 'w1', toLocation: 'A-03', carrier: '卡车', note: '回调' } }).id!;
    // 待审盘点单引用 w2 前缀
    const countId = f.run({ type: 'fulfillment.stock.count', payload: { warehouseId: 'w2', lines: [{ stockId: 's', location: '宁波仓 · N-01', counted: 22 }], note: '盘点' } }).id!;
    // 未完结出库记录引用 w2 前缀
    f.root.fulfillment.shipments.push({ id: 'sh-open', code: 'SH-OPEN', state: 'planning', lines: [] } as any);
    f.root.fulfillment.stockMovements.push({ id: 'mv-open', stockId: 's', kind: 'issue', quantity: 2, location: 'SH-OPEN', sourceLocation: '宁波仓 · N-01', warehouseId: 'w2', person: '收货', note: '出库', at: ctx.now, actor: '仓库', shipmentLink: { shipmentId: 'sh-open', productionId: '', evidence: 'e', actor: '仓库', at: ctx.now } } as any);

    f.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'w2', code: 'NB', name: '宁波新仓', address: '宁波', active: true } });

    expect(f.stock().positions!.map(p => p.location)).toEqual(['A-01', 'A-02', '宁波新仓 · N-01', '宁波仓二期 · X-01']);
    expect(f.root.fulfillment.stockTransfers!.find(t => t.id === tOpen)?.fromLocation).toBe('宁波新仓 · N-01');
    expect(f.root.fulfillment.stockCounts!.find(c => c.id === countId)?.lines[0].location).toBe('宁波新仓 · N-01');
    expect(f.root.fulfillment.stockMovements.find(m => m.id === 'mv-open')?.sourceLocation).toBe('宁波新仓 · N-01');

    // 改名后停用仍正确识别 w2 上仍有库位和在途调拨
    expect(() => f.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'w2', code: 'NB', name: '宁波新仓', address: '宁波', active: false } })).toThrow(/实际库存|在途/);

    // 改名后待审盘点单仍可审批通过且位置不漂移
    f.run({ type: 'fulfillment.stock.count.decide', payload: { id: countId, decision: 'approved', note: '核准' } }, reviewer);
    expect(f.stock().positions!.find(p => p.location === '宁波新仓 · N-01')?.available).toBe(22);
  });

  it('rejects duplicate warehouse names and prefix collisions without mutating state', () => {
    const f = fixture();
    const before = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'w2', code: 'NB', name: '上海仓', address: '宁波', active: true } })).toThrow('仓库名称已被使用');
    expect(f.root).toEqual(before);

    // 若其他仓库已有 "新仓名 · " 前缀库位，拒绝把 w2 改名为 "新仓名"
    f.stock().positions!.push({ location: '目标仓 · A-9', available: 1 });
    const withCollision = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'w2', code: 'NB', name: '目标仓', address: '宁波', active: true } })).toThrow('前缀冲突');
    expect(f.root).toEqual(withCollision);
  });

  it('red-team regression: allows editing/disabling legacy duplicate-name warehouse when name is unchanged', () => {
    const f = fixture();
    // 模拟存量同名仓库，无库存在 w2 上
    f.root.fulfillment.warehouses.push({ id: 'w-dup', code: 'DUP', name: '宁波仓', address: '旧址', active: true } as any);
    f.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'w-dup', code: 'DUP', name: '宁波仓', address: '新址', active: false } });
    expect(f.root.fulfillment.warehouses.find(w => w.id === 'w-dup')).toMatchObject({ address: '新址', active: false });
  });

  it('red-team regression: atomically rewrites open commercial sample loan sourceLocation pairs so return passes consistency check', () => {
    const f = fixture();
    const t1 = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 20, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'N-01', carrier: '卡车', note: '分仓' } }).id!;
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: t1, note: '到仓' } });
    const stock = f.stock();
    stock.unit = '米';
    const snapshot = { sampleId: 'smp-1', orderId: 'o', lineId: 'l', productionId: 'p', quantity: 5, unit: '米', color: '', sizeQuantities: [] };
    const sample: any = {
      id: 'smp-1', name: '内样', unit: '米', quantity: 5, available: 0, color: '', sizeQuantities: undefined,
      source: { kind: 'orderLine', orderId: 'o', lineId: 'l', productionId: 'p' },
      qualityRevision: 1,
    };
    f.root.fulfillment.samples.push(sample);
    stock.reservations = [{
      id: 'res-loan', orderId: 'o', lineId: 'l', purpose: '商业内样借出', quantity: 5, at: ctx.now, actor: ctx.actorName,
      sampleLoan: { sampleId: 'smp-1', loanId: 'loan-1', unit: '米', sourceLocation: '宁波仓 · N-01', returned: 0, owned: true },
    }];
    const loanMove: any = {
      id: 'loan-1', sampleId: 'smp-1', kind: 'lend', quantity: 5, location: '外借', person: '客户', note: '借样', at: ctx.now, actor: ctx.actorName,
      commercialLoan: {
        kind: 'warehouse', sourceSnapshot: snapshot, quantityBasisId: 'b-1', quantity: 5, unit: '米', qualityRevision: 1,
        sampleLocation: '样间', purchaseId: 'po', receiptIds: [],
        holds: [{ stockId: 's', reservationId: 'res-loan', quantity: 5, sourceLocation: '宁波仓 · N-01' }],
      },
    };
    f.root.fulfillment.sampleMovements.push(loanMove);

    f.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'w2', code: 'NB', name: '宁波新仓', address: '宁波', active: true } });
    expect(stock.reservations[0].sampleLoan!.sourceLocation).toBe('宁波新仓 · N-01');
    expect(loanMove.commercialLoan.holds[0].sourceLocation).toBe('宁波新仓 · N-01');

    // 归还商业借样：必须通过 r.sampleLoan.sourceLocation === h.sourceLocation 校验并回到新前缀库位
    returnCommercialSampleLoan(f.root, sample, loanMove, 5, '样间', 'ret-1', ctx as any);
    expect(stock.positions!.find(p => p.location === '宁波新仓 · N-01')?.available).toBe(25);
    expect(stock.positions!.find(p => p.location === '宁波仓 · N-01')).toBeUndefined();
  });

  it('red-team regression: blocks new/renamed warehouse hijacking bare or in-transit toLocation prefixes, and skips settled ordinary issues', () => {
    const f = fixture();
    // 1) 新建仓库撞已有裸库位前缀必须拦下
    f.stock().positions!.push({ location: '新仓 · B-1', available: 2 });
    const beforeNew = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { code: 'NEW', name: '新仓', address: '地址', active: true } })).toThrow('前缀冲突');
    expect(f.root).toEqual(beforeNew);

    // 2) 本仓自身裸库位撞新名也必须拦下
    const beforeSelf = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'w1', code: 'SH', name: '新仓', address: '上海', active: true } })).toThrow('前缀冲突');
    expect(f.root).toEqual(beforeSelf);

    // 3) 在途调拨调回 stock.warehouseId 的 toLocation 撞新仓名必须拦下
    const f2 = fixture();
    const trfId = f2.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 10, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'N-01', carrier: '卡车', note: '分仓' } }).id!;
    f2.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: trfId, note: '到仓' } });
    f2.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 5, sourceLocation: '宁波仓 · N-01', toWarehouseId: 'w1', toLocation: '新回调仓 · Z-1', carrier: '卡车', note: '回调' } });
    const beforeToLoc = structuredClone(f2.root);
    expect(() => f2.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'w2', code: 'NB', name: '新回调仓', address: '宁波', active: true } })).toThrow('在途调拨调入库位前缀冲突');
    expect(f2.root).toEqual(beforeToLoc);

    // 4) 已全额退回结清的普通 issue（无 shipmentLink）不拦改名、不被改写
    const f3 = fixture();
    f3.root.fulfillment.warehouses.push({ id: 'w-dup', code: 'DUP', name: '宁波仓', address: '旧址', active: true } as any);
    f3.root.fulfillment.stockMovements.push(
      { id: 'mv-settled', stockId: 's', kind: 'issue', quantity: 5, location: '工厂', sourceLocation: '宁波仓 · OLD-1', warehouseId: 'w2', person: '工', note: '已退', at: ctx.now, actor: '仓库' } as any,
      { id: 'mv-ret', stockId: 's', kind: 'return', quantity: 5, issueId: 'mv-settled', location: '宁波仓 · OLD-1', warehouseId: 'w2', person: '工', note: '全退', at: ctx.now, actor: '仓库' } as any,
    );
    f3.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'w2', code: 'NB', name: '宁波安全新名', address: '宁波', active: true } });
    expect(f3.root.fulfillment.stockMovements.find(m => m.id === 'mv-settled')?.sourceLocation).toBe('宁波仓 · OLD-1');
  });

  it('replaces warehouse shipment reservations when orderId or lineId changes with identical stockId and quantity (P0-4)', () => {
    const f = fixture();
    Object.assign(f.root.fulfillment.purchases[0], { state: 'approved' });
    f.stock().receiptId = 'receipt';
    Object.assign(f.stock(), { quantity: 100, available: 100, onHand: 100 });
    f.stock().positions = [{ location: 'A-01', available: 100 }];
    f.root.fulfillment.receipts.push({ id: 'receipt', purchaseId: 'po', quantity: 100, destination: 'warehouse' } as any);
    const shipment: FulfillmentShipment = {
      id: 'shp-rebind', code: 'SHP-REBIND', consignee: '收货人', state: 'preparing',
      lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 40, factoryConfirmedAt: '2026-11-03',
        sources: [{ kind: 'warehouse', stockId: 's', quantity: 40 }] }],
    } as FulfillmentShipment;
    f.root.fulfillment.shipments.push(shipment);
    replaceWarehouseShipmentReservations(f.root, shipment, ctx);
    expect(f.stock().reservations).toHaveLength(1);
    expect(f.stock().reservations![0]).toMatchObject({ orderId: 'o', lineId: 'l', quantity: 40 });

    // Rebind the same stockId and quantity to a different lineId/orderId
    f.root.orders.push({ id: 'o2', code: 'SO-2', type: 'fabric' } as any);
    f.root.orderLines.push({ id: 'l2', orderId: 'o2', name: '面料', unit: '米' } as any);
    Object.assign(f.root.fulfillment.purchases[0], { orderId: 'o2', lineId: 'l2' });
    Object.assign(f.stock(), { orderId: 'o2', lineId: 'l2' });
    f.root.productions[0].orderId = 'o2';
    f.root.productions[0].lineId = 'l2';
    shipment.lines[0].orderId = 'o2';
    shipment.lines[0].lineId = 'l2';
    replaceWarehouseShipmentReservations(f.root, shipment, ctx);
    expect(f.stock().reservations).toHaveLength(2);
    expect(f.stock().reservations![0]).toMatchObject({ orderId: 'o', lineId: 'l', quantity: 40, releasedAt: ctx.now });
    expect(f.stock().reservations![1]).toMatchObject({ orderId: 'o2', lineId: 'l2', quantity: 40 });
    expect(f.stock().reservations![1].releasedAt).toBeUndefined();
  });

  it('W160: trims actorId across stock operations and enforces list safety caps on stockCounts and stockTransfers', () => {
    const f = fixture();
    expect(() =>
      applyStockOperation(f.root, { type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 's', location: 'A-01', counted: 60 }], note: '空白账号' } }, { ...ctx, actorId: '   ' }),
    ).toThrow('需要真实账号');

    const countId = applyStockOperation(
      f.root,
      { type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 's', location: 'A-01', counted: 58 }], note: '带空白账号盘点' } },
      { ...ctx, actorId: '  clerk  ' },
    ).id!;
    const count = f.root.fulfillment.stockCounts!.find(c => c.id === countId)!;
    expect(count.requesterId).toBe('clerk');
    expect(() =>
      applyStockOperation(f.root, { type: 'fulfillment.stock.count.decide', payload: { id: countId, decision: 'approved', note: '自批' } }, { ...ctx, actorId: '  clerk  ' }),
    ).toThrow('当前账号不在');

    // 上限校验
    f.root.fulfillment.stockCounts = Array.from({ length: 5000 }, (_, i) => ({ id: `sc-${i}` })) as any;
    expect(() =>
      f.run({ type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 's', location: 'A-01', counted: 60 }], note: '超限' } }),
    ).toThrow('盘点单数量已达上限');

    f.root.fulfillment.stockTransfers = Array.from({ length: 5000 }, (_, i) => ({ id: `tr-${i}` })) as any;
    expect(() =>
      f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 1, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'N-01', carrier: '车', note: '超限' } }),
    ).toThrow('调拨单数量已达上限');

    // MAX_STOCK_MOVEMENTS 上限拦截新增入口 receiveOther / reserve / transfer，但放行存量解锁操作 release
    f.root.fulfillment.stockTransfers = [];
    const resId = f.run({ type: 'fulfillment.stock.reserve', payload: { stockId: 's', orderId: 'o', lineId: 'l', quantity: 1, purpose: '待释放' } }).id!;
    f.root.fulfillment.stockMovements = Array.from({ length: 50000 }, (_, i) => ({ id: `mv-${i}` })) as any;
    expect(() =>
      f.run({ type: 'fulfillment.stock.receiveOther', payload: { orderId: 'o', lineId: 'l', reason: 'customer', source: '客供', name: '坯布', unit: '米', quantity: 1, location: 'A-01', evidence: '单据' } }),
    ).toThrow('库存流水数量已达上限');
    expect(() =>
      f.run({ type: 'fulfillment.stock.reserve', payload: { stockId: 's', orderId: 'o', lineId: 'l', quantity: 1, purpose: '备货' } }),
    ).toThrow('库存流水数量已达上限');
    expect(() =>
      f.run({ type: 'fulfillment.stock.release', payload: { stockId: 's', reservationId: resId, reason: '触顶时仍允许释放预留' } }),
    ).not.toThrow();
    expect(f.stock().reservations!.find(r => r.id === resId)?.releasedAt).toBeTruthy();
  });
});

describe('Wave 167 P1-6 & P2-6: atomic validation before mutation and safe stockUnitCost', () => {
  it('leaves state unchanged when release reason is blank', () => {
    const f = fixture();
    const resId = f.run({ type: 'fulfillment.stock.reserve', payload: { stockId: 's', orderId: 'o', lineId: 'l', quantity: 10, purpose: '备货' } }).id!;
    const before = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.stock.release', payload: { stockId: 's', reservationId: resId, reason: '   ' } })).toThrow('释放原因');
    expect(f.root).toEqual(before);
  });

  it('leaves state unchanged when transfer.receive note is blank', () => {
    const f = fixture();
    const trId = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 40, sourceLocation: 'A-02', toWarehouseId: 'w2', toLocation: 'N-01', carrier: '顺丰', note: '调仓' } }).id!;
    const before = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: trId, note: '   ' } })).toThrow('到仓点收依据');
    expect(f.root).toEqual(before);
  });

  it('leaves state unchanged when count.decide note is blank, second line fails, or cumulative multi-location loss eats reservations', () => {
    const f = fixture();
    f.root.fulfillment.stock.push({ ...structuredClone(f.stock()), id: 's2', location: 'B-01', positions: [{ location: 'B-01', available: 20 }], quantity: 20, available: 20 } as any);
    const countId = f.run({ type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 's', location: 'A-01', counted: 55 }, { stockId: 's2', location: 'B-01', counted: 25 }], note: '双批盘点' } }).id!;
    // 1) blank note
    const beforeBlank = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.stock.count.decide', payload: { id: countId, decision: 'approved', note: '   ' } }, reviewer)).toThrow('审批意见');
    expect(f.root).toEqual(beforeBlank);
    // 2) second line book drift must not leave first line mutated
    f.root.fulfillment.stock.find(s => s.id === 's2')!.positions![0].available = 18;
    f.root.fulfillment.stock.find(s => s.id === 's2')!.available = 18;
    const beforeDrift = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.stock.count.decide', payload: { id: countId, decision: 'approved', note: '同意' } }, reviewer)).toThrow('账面已变化');
    expect(f.root).toEqual(beforeDrift);
    // 3) cumulative loss across two locations of the same lot must not exceed freeQuantity
    const f2 = fixture();
    f2.run({ type: 'fulfillment.stock.reserve', payload: { stockId: 's', orderId: 'o2', lineId: 'l2', quantity: 50, purpose: '预留50' } });
    // free = 50; A-01 loses 30, A-02 loses 30 => total loss 60 > free 50
    const count2 = f2.run({ type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 's', location: 'A-01', counted: 30 }, { stockId: 's', location: 'A-02', counted: 10 }], note: '双库位盘亏' } }).id!;
    const beforeMulti = structuredClone(f2.root);
    expect(() => f2.run({ type: 'fulfillment.stock.count.decide', payload: { id: count2, decision: 'approved', note: '同意' } }, reviewer)).toThrow('已预留货物');
    expect(f2.root).toEqual(beforeMulti);
  });

  it('returns undefined from stockUnitCost when blended unit cost exceeds MAX_SAFE_INTEGER minor units', () => {
    const f = fixture();
    f.root.fulfillment.purchases = [
      { id: 'po-greige', orderId: 'o', lineId: 'l', unit: '米', kind: 'material', materialKind: 'greige', state: 'approved', price: 100000000, currency: 'CNY' } as any,
      { id: 'po-proc', orderId: 'o', lineId: 'l', unit: '米', kind: 'processing', domain: 'fabric', state: 'approved', price: 10, currency: 'CNY', stageInputPurchaseIds: ['po-greige'] } as any,
    ];
    f.root.fulfillment.receipts = [
      { id: 'r-g', purchaseId: 'po-greige', quantity: 100000000, destination: 'factory', at: ctx.now, actor: '仓库' } as any,
      { id: 'r-p', purchaseId: 'po-proc', quantity: 0.0001, destination: 'warehouse', at: ctx.now, actor: '仓库' } as any,
    ];
    (f.root.fulfillment as any).fabricStageAllocations = [
      { id: 'a1', inputPurchaseId: 'po-greige', outputPurchaseId: 'po-proc', quantity: 100000000, accepted: 100000000, at: ctx.now, actor: '仓库' },
    ];
    const stock = f.stock();
    stock.purchaseId = 'po-proc';
    stock.receiptId = 'r-p';
    expect(stockUnitCost(f.root, stock)).toBeUndefined();
  });

  it('W167 Red Team #2: rejects duplicate (stockId, location) and single-position over-deduction in count.decide pass 1 with zero mutation', () => {
    const f = fixture();
    f.root.fulfillment.stock.push({ ...structuredClone(f.stock()), id: 's2', location: 'B-01', positions: [{ location: 'B-01', available: 20 }], quantity: 20, available: 20 } as any);
    const countId = f.run({ type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 's', location: 'A-01', counted: 55 }, { stockId: 's2', location: 'B-01', counted: 10 }], note: '双行盘点' } }).id!;
    const count = f.root.fulfillment.stockCounts!.find(c => c.id === countId)!;

    // 1) Duplicate (stockId, location) injected after submit -> blocked in pass 1 before mutating s
    const dupCount = structuredClone(count);
    dupCount.id = 'sc-dup';
    dupCount.lines.push({ stockId: 's', location: 'A-01', counted: 50, book: 60, difference: -10 });
    f.root.fulfillment.stockCounts!.push(dupCount);
    const beforeDup = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.stock.count.decide', payload: { id: 'sc-dup', decision: 'approved', note: '批准' } }, reviewer)).toThrow('同一批次同一库位不能重复调整');
    expect(f.root).toEqual(beforeDup);

    // 2) Single-position loss exceeding available (e.g. legacy/tampered book/difference mismatch) -> blocked in pass 1 before mutating s
    count.lines[1].book = 20;
    count.lines[1].counted = -5;
    count.lines[1].difference = -25;
    const beforeOver = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.stock.count.decide', payload: { id: countId, decision: 'approved', note: '批准' } }, reviewer)).toThrow('库位可用数量不足');
    expect(f.root).toEqual(beforeOver);
  });

  it('W4-C P0: stockUnitCost returns undefined whenever purchase.priceMasked or otherReceipt.costMasked is true', () => {
    const f = fixture();
    Object.assign(f.root.fulfillment.purchases[0], { price: 0, currency: 'CNY', priceMasked: true });
    expect(stockUnitCost(f.root, f.stock())).toBeUndefined();

    const otherStock: any = {
      id: 'st-other-masked',
      sourceKind: 'other',
      unit: '米',
      quantity: 10,
      available: 10,
      otherReceipt: { reason: 'leftover', source: '测试退料', evidence: '单据', unitCost: 25, currency: 'CNY', costMasked: true },
    };
    expect(stockUnitCost(f.root, otherStock)).toBeUndefined();
    otherStock.otherReceipt.costMasked = false;
    expect(stockUnitCost(f.root, otherStock)).toEqual({ unitCost: 25, currency: 'CNY' });

    // Blended fabric processing cost returns undefined when input greige purchase is priceMasked
    f.root.fulfillment.purchases = [
      { id: 'po-greige', orderId: 'o', lineId: 'l', unit: '米', kind: 'material', materialKind: 'greige', state: 'approved', price: 0, currency: 'CNY', priceMasked: true } as any,
      { id: 'po-proc', orderId: 'o', lineId: 'l', unit: '米', kind: 'processing', domain: 'fabric', state: 'approved', price: 5, currency: 'CNY', stageInputPurchaseIds: ['po-greige'] } as any,
    ];
    f.root.fulfillment.receipts = [
      { id: 'r-g', purchaseId: 'po-greige', quantity: 100, destination: 'factory', at: ctx.now, actor: '仓库' } as any,
      { id: 'r-p', purchaseId: 'po-proc', quantity: 95, destination: 'warehouse', at: ctx.now, actor: '仓库' } as any,
    ];
    (f.root.fulfillment as any).fabricStageAllocations = [
      { id: 'a1', inputPurchaseId: 'po-greige', outputPurchaseId: 'po-proc', quantity: 100, accepted: 100, at: ctx.now, actor: '仓库' },
    ];
    const blendedStock = f.stock();
    blendedStock.purchaseId = 'po-proc';
    blendedStock.receiptId = 'r-p';
    expect(stockUnitCost(f.root, blendedStock)).toBeUndefined();
  });
});
