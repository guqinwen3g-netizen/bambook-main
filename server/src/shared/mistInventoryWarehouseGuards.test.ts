import { expect, it } from 'vitest';
import { materialDeliveryFixture } from '../mist/__tests__/materialDelivery';

function fixture() {
  const f = materialDeliveryFixture(20, false);
  const warehouseId = f.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { code: 'WH', name: '仓库', address: '园区一号', active: true } }).id!;
  f.run({ type: 'fulfillment.procurement.receive', payload: { id: f.purchaseId, quantity: 20, rejected: 0, destination: 'warehouse', warehouseId, location: 'A-01', date: '2026-10-24', evidence: 'Delivery note', fileIds: [] } });
  const save = (active: boolean, supplierId?: string) => f.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { id: warehouseId, code: 'WH', name: '仓库', address: '园区一号', active, ...(supplierId ? { custodian: 'supplier' as const, supplierId } : {}) } });
  return { ...f, get state() { return f.state; }, warehouseId, save };
}

it('refuses to deactivate a warehouse with ordinary available purchase stock and permits it after a complete issue', () => {
  const f = fixture(), before = structuredClone(f.state);
  expect(f.state.fulfillment.stock[0]).toMatchObject({ available: 20, warehouseId: f.warehouseId });
  expect(f.state.fulfillment.stock[0].onHand).toBeUndefined();
  expect(() => f.save(false)).toThrow('仍有实际库存');
  expect(f.state).toEqual(before);
  // The extra receipt changed the source QC scope; use the current passing report.
  f.state.fulfillment.qcReports[0].scopeRevision = f.state.fulfillment.productionFacts.find(p => p.productionId === f.sourceProductionId)!.revision;
  f.state.fulfillment.qcTasks[0].state = 'reported';
  f.issue(20);
  f.save(false);
  expect(f.state.fulfillment.warehouses.find(w => w.id === f.warehouseId)?.active).toBe(false);
});

it('refuses to change custody while ordinary purchased goods remain in the warehouse', () => {
  const f = fixture(), before = structuredClone(f.state);
  expect(() => f.save(true, 'mill')).toThrow('不能变更保管单位');
  expect(f.state).toEqual(before);
});

it('blocks deactivating or changing custody of a warehouse with split positions or in-transit transfers, and permits deactivation after stock returns', () => {
  const f = fixture();
  const whA = f.warehouseId;
  const whB = f.run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { code: 'WH-B', name: '昆山仓', address: '昆山园区', active: true } }).id!;
  const saveB = (active: boolean, supplierId?: string) => f.run({
    type: 'fulfillment.claimInventory.warehouse.save',
    payload: { id: whB, code: 'WH-B', name: '昆山仓', address: '昆山园区', active, ...(supplierId ? { custodian: 'supplier' as const, supplierId } : {}) },
  });
  const stockId = f.state.fulfillment.stock[0].id;

  // 1) 发起部分调拨 8 到 B 仓（在途）：B 仓有在途调入，禁止停用或变更保管单位
  const tr1 = f.run({
    type: 'fulfillment.stock.transfer',
    payload: { stockId, quantity: 8, toWarehouseId: whB, toLocation: 'B-01', carrier: '顺丰', note: '分仓调拨' },
  }).id!;
  expect(() => saveB(false)).toThrow('在途调拨');
  expect(() => saveB(true, 'mill')).toThrow('在途调拨');

  // 2) 到仓点收形成分仓库存（stock.warehouseId 仍为 whA，positions 含「昆山仓 · B-01」）：B 仓有分仓库存，禁止停用或变更保管单位
  f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: tr1, note: '昆山仓点收' } });
  expect(f.state.fulfillment.stock[0].warehouseId).toBe(whA);
  expect(f.state.fulfillment.stock[0].positions).toEqual([
    { location: 'A-01', available: 12 },
    { location: '昆山仓 · B-01', available: 8 },
  ]);
  expect(() => saveB(false)).toThrow('仍有实际库存');
  expect(() => saveB(true, 'mill')).toThrow('不能变更保管单位');

  // 3) 将 B 仓全部 8 调回原 A 仓：在途期间（fromWarehouseId === whB）B 仓仍不可停用
  const tr2 = f.run({
    type: 'fulfillment.stock.transfer',
    payload: { stockId, quantity: 8, sourceLocation: '昆山仓 · B-01', toWarehouseId: whA, toLocation: 'A-01', carrier: '顺丰', note: '调回原仓' },
  }).id!;
  expect(() => saveB(false)).toThrow('在途调拨');
  expect(() => saveB(true, 'mill')).toThrow('在途调拨');

  // 4) A 仓点收后，B 仓既无分仓库存也无在途调拨，允许停用
  f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: tr2, note: '原仓点收' } });
  saveB(false);
  expect(f.state.fulfillment.warehouses.find(w => w.id === whB)?.active).toBe(false);
});
