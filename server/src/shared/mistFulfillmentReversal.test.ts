import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { fulfillmentProductionFact, productionCompletionReversalBlocker, receiptReversalBlocker, shipmentArrivalReversalBlocker, shipmentDeliveryReversalBlocker } from './mistFulfillment';

function setup() {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `rev-test-${++seq}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'buyer',
    actorName: 'MIA',
    members: [
      { id: 'buyer', name: 'MIA', active: true, groups: ['fabric', 'garment'] },
      { id: 'leader', name: '周总', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      supplier: {
        'supplierCommitment.approvers.purchase.fabric': { version: 1, userIds: ['leader'] },
        'supplierCommitment.approvers.processing.fabric': { version: 1, userIds: ['leader'] },
      },
      orderReviewerIds: { fabric: ['leader'], garment: ['leader'] },
    },
  };
  const state0 = createMistState(ctx, 'empty');
  state0.customers.push({
    id: 'cust-1', name: 'Nordic Loom', code: 'C-01', country: 'Sweden', city: 'Stockholm',
    industry: 'Apparel', owner: 'MIA', grade: 'A', currency: 'USD', terms: 'TT 30',
    incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01',
  });
  state0.market.suppliers.push({
    id: 'sup-1', name: '华鹿纺织', type: '面料厂', region: '中国江苏', contact: '张厂长',
    phone: '13800000001', email: 'hualu@test.cn', address: '盛泽镇', terms: '月结30天',
    currency: 'CNY', leadDays: 20, rating: 5, status: 'active',
  } as any);
  state0.files.push({ id: 'po-file', name: 'customer-po.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'test/po', createdAt: ctx.now });

  let state: MistState = state0;
  const run = (command: MistCommand, override?: Partial<MistContext>) => {
    const res = applyMistCommand(state, command, { ...ctx, ...override });
    state = res.state;
    return res.result;
  };
  const orderId = run({
    type: 'order.create',
    payload: {
      customerId: 'cust-1', ownerId: 'buyer', type: 'fabric', season: '2026 AW', currency: 'USD', due: '2026-12-01',
      lines: [{ name: '水洗亚麻', style: 'LN-01', img: 'clay', qty: 500, unit: '米', price: 6.5 }],
    },
  }).orderId!;
  const lineId = state.orderLines[0].id;
  run({
    type: 'order.governance.saveDraft',
    payload: {
      orderId,
      input: {
        kind: 'external', poNumber: 'PO-CUST-01', confirmationFileIds: ['po-file'],
        internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 0,
        preShipmentPercent: 0, paymentNote: '无定金', incoterm: 'FOB', deliveryPlace: '上海',
      },
    },
  });
  const govId = run({ type: 'order.governance.submit', payload: { orderId, note: '提交审核' } }).id as string;
  run({ type: 'order.governance.decide', payload: { id: govId, decision: 'approved', note: '同意' } }, { actorId: 'leader', actorName: '周总' });

  const createApprovedPurchase = (qty = 500) => {
    const poId = run({
      type: 'fulfillment.procurement.save',
      payload: {
        orderId, lineId, kind: 'finished', supplierId: 'sup-1', supplier: '华鹿纺织',
        description: '水洗亚麻大货', quantity: qty, unit: '米', price: 22, currency: 'CNY',
        due: '2026-11-15', terms: '货到月结30天', destination: '上海仓', note: '', fileIds: [],
      },
    }).id as string;
    run({ type: 'fulfillment.procurement.submit', payload: { id: poId } });
    run({ type: 'fulfillment.procurement.decide', payload: { id: poId, decision: 'approved', note: '同意' } }, { actorId: 'leader', actorName: '周总' });
    run({ type: 'fulfillment.procurement.send', payload: { id: poId, at: '2026-10-15T07:50:00Z', evidence: '微信发出', fileIds: [] } });
    run({ type: 'fulfillment.procurement.confirm', payload: { id: poId, at: '2026-10-15T07:55:00Z', confirmedDue: '2026-11-15', evidence: '厂方确认', fileIds: [] } });
    const branch = state.productions.find(p => p.sourcePurchaseId === poId)!;
    const sampleId = 'pioneer-sample-' + poId, taskId = 'pioneer-qc-' + poId, reportId = 'pioneer-rep-' + poId;
    state.fulfillment.samples.push({
      id: sampleId, code: 'SMP-01', name: '先锋样', category: '面料样', form: '布样', unit: '米',
      quantity: 2, available: 2, location: '样衣间', size: '', color: '本色',
      source: { kind: 'orderLine', orderId, lineId, productionId: branch.id }, role: 'pioneer',
      qualityRevision: 1, fileIds: [], note: '', createdAt: ctx.now,
    });
    state.fulfillment.qcTasks.push({
      id: taskId, code: 'QC-P-01', source: { kind: 'orderLine', orderId, lineId, productionId: branch.id },
      sampleId, domain: 'fabric', kind: 'sample', factory: '华鹿纺织', location: '样衣间', contact: '',
      due: '2026-10-15', requestedBy: 'MIA', requesterId: 'buyer', assignee: 'QC', assigneeId: 'leader',
      state: 'reported', reportIds: [reportId], createdAt: ctx.now,
    });
    state.fulfillment.qcReports.push({
      id: reportId, taskId, location: '样衣间', result: 'pass', report: '合格', opinion: '通过',
      measurements: [], fileIds: [], reviewer: '周总', reviewedAt: '2026-10-15T07:56:00Z',
      scopeRevision: 1, sizeChecks: [],
    });
    run({ type: 'fulfillment.qc.confirm', payload: { id: taskId, result: 'approved', note: '客户邮件确认先锋样' } });
    run({ type: 'fulfillment.qc.continue', payload: { id: taskId, note: '允许继续量产' } });
    run({ type: 'fulfillment.production.release', payload: { productionId: branch.id, note: '准予供货' } });
    return { poId, branchId: branch.id };
  };

  return { get state() { return state; }, run, createApprovedPurchase, orderId, lineId };
}

describe('误登记冲回与撤回闭环', () => {
  it('误登记最终完工 → 撤回完工 → 冲回误登记收货 → 自动解锁取消合同', () => {
    const f = setup();
    const { poId, branchId } = f.createApprovedPurchase(500);

    // 1. 误登记入库收货 500 米
    const receiptId = f.run({
      type: 'fulfillment.procurement.receive',
      payload: { id: poId, quantity: 500, rejected: 0, destination: 'warehouse', location: '上海仓 A-1', date: '2026-10-15', evidence: '测试误登记入库', fileIds: [] },
    }).id as string;
    expect(f.state.fulfillment.purchases[0].received).toBe(500);
    expect(f.state.fulfillment.stock[0].available).toBe(500);

    // 2. 误登记最终完工 500 米
    f.run({
      type: 'fulfillment.production.complete',
      payload: { productionId: branchId, quantity: 500, sizeQuantities: [], date: '2026-10-15', evidence: '测试误点完工', fileIds: [] },
    });
    expect(fulfillmentProductionFact(f.state, branchId)?.completion?.quantity).toBe(500);

    // 存在最终完工时：禁止直接冲回收货、禁止直接取消合同
    const receipt = f.state.fulfillment.receipts.find(r => r.id === receiptId)!;
    expect(receiptReversalBlocker(f.state, receipt)).toContain('撤回最终完工');
    expect(() => f.run({ type: 'fulfillment.procurement.receive.reverse', payload: { receiptId, reason: '误操作' } })).toThrow('撤回最终完工');
    expect(() => f.run({ type: 'payable.purchase.cancel', payload: { purchaseId: poId, reason: '测试单作废' } })).toThrow('已有收货记录');

    // 3. 撤回误登记最终完工（原记录留痕在 reversedCompletions）
    expect(productionCompletionReversalBlocker(f.state, branchId)).toBeNull();
    f.run({ type: 'fulfillment.production.complete.reverse', payload: { productionId: branchId, reason: '测试误点完工，实际尚未完工' } });
    const factAfter = fulfillmentProductionFact(f.state, branchId)!;
    expect(factAfter.completion).toBeUndefined();
    expect(factAfter.reversedCompletions).toHaveLength(1);
    expect(factAfter.reversedCompletions![0].reason).toBe('测试误点完工，实际尚未完工');

    // 4. 冲回误登记收货（库存清零 + 写入 reverse 流水 + purchase.received 归 0）
    expect(receiptReversalBlocker(f.state, f.state.fulfillment.receipts.find(r => r.id === receiptId)!)).toBeNull();
    f.run({ type: 'fulfillment.procurement.receive.reverse', payload: { receiptId, reason: '测试误登记交货，实际未到货' } });
    expect(f.state.fulfillment.receipts.find(r => r.id === receiptId)!.reversed?.reason).toBe('测试误登记交货，实际未到货');
    expect(f.state.fulfillment.purchases[0].received).toBe(0);
    expect(f.state.fulfillment.stock[0].available).toBe(0);
    expect(f.state.fulfillment.stockMovements.some(m => m.kind === 'reverse' && m.quantity === 500)).toBe(true);
    // 已冲回收货不可再次冲回、不可纳入结算
    expect(() => f.run({ type: 'fulfillment.procurement.receive.reverse', payload: { receiptId, reason: '重复冲回' } })).toThrow('已冲回');
    expect(() => f.run({ type: 'payable.settlement.submit', payload: { purchaseId: poId, receiptIds: [receiptId], final: true, note: '尝试结算', fileIds: [] } })).toThrow('已冲回');

    // 5. 合同取消自动解锁
    f.run({ type: 'payable.purchase.cancel', payload: { purchaseId: poId, reason: '测试采购条目作废' } });
    expect(f.state.fulfillment.purchases[0].state).toBe('cancelled');
  });

  it('入库批次已被出库动用时，拦截冲回误登记收货', () => {
    const f = setup();
    const { poId } = f.createApprovedPurchase(500);
    const receiptId = f.run({
      type: 'fulfillment.procurement.receive',
      payload: { id: poId, quantity: 200, rejected: 0, destination: 'warehouse', location: '上海仓 B-2', date: '2026-10-15', evidence: '入库200', fileIds: [] },
    }).id as string;
    const stockId = f.state.fulfillment.stock[0].id;
    f.run({
      type: 'fulfillment.inventory.move',
      payload: { id: stockId, kind: 'issue', quantity: 50, location: '裁剪间', person: '老王', note: '领料50' },
    });
    const receipt = f.state.fulfillment.receipts.find(r => r.id === receiptId)!;
    expect(receiptReversalBlocker(f.state, receipt)).toContain('后续变动');
    expect(() => f.run({ type: 'fulfillment.procurement.receive.reverse', payload: { receiptId, reason: '想冲回' } })).toThrow('后续变动');
  });

  it('生产分支已被未取消出运单引用时，拦截撤回最终完工', () => {
    const f = setup();
    const { branchId } = f.createApprovedPurchase(500);
    f.run({
      type: 'fulfillment.production.complete',
      payload: { productionId: branchId, quantity: 100, sizeQuantities: [], date: '2026-10-15', evidence: '完工', fileIds: [] },
    });
    f.state.fulfillment.shipments.push({
      id: 'ship-1', code: 'SH-2026-001', customerId: 'cust-1', customer: 'Nordic Loom', domain: 'fabric',
      consignee: 'Nordic', mode: 'sea', portOfLoading: 'Shanghai', portOfDischarge: 'Gothenburg',
      incoterm: 'FOB', plannedDate: '2026-11-20', booking: '', note: '', fileIds: [], state: 'preparing',
      requestedBy: 'MIA', requesterId: 'buyer', createdAt: '2026-10-15T09:00:00Z',
      lines: [{ orderId: f.orderId, lineId: f.lineId, productionId: branchId, quantity: 100, factoryConfirmedAt: '2026-10-15' }],
    });
    expect(productionCompletionReversalBlocker(f.state, branchId)).toContain('SH-2026-001');
    expect(() => f.run({ type: 'fulfillment.production.complete.reverse', payload: { productionId: branchId, reason: '误操作' } })).toThrow('SH-2026-001');
  });

  it('出运单误登记到港与客户签收支持顺序撤回并重新登记', () => {
    const f = setup();
    f.state.fulfillment.shipments.push({
      id: 'ship-2', code: 'SH-2026-002', customerId: 'cust-1', customer: 'Nordic Loom', domain: 'fabric',
      consignee: 'Nordic', mode: 'sea', portOfLoading: 'Shanghai', portOfDischarge: 'Gothenburg',
      incoterm: 'FOB', plannedDate: '2026-10-10', booking: 'BK-01', note: '', fileIds: [], state: 'departed',
      departedAt: '2026-10-10T08:00:00Z', requestedBy: 'MIA', requesterId: 'buyer', createdAt: '2026-10-08T08:00:00Z',
      lines: [{ orderId: f.orderId, lineId: f.lineId, quantity: 100, factoryConfirmedAt: '2026-10-08' }],
    });
    f.run({ type: 'fulfillment.shipments.arrive', payload: { id: 'ship-2', at: '2026-10-12T08:00:00Z', evidence: '到港通知' } });
    f.run({ type: 'fulfillment.shipments.deliver', payload: { id: 'ship-2', at: '2026-10-14T08:00:00Z', receiver: 'Anna', evidence: 'POD', fileIds: [] } });

    const s = () => f.state.fulfillment.shipments.find(x => x.id === 'ship-2')!;
    // 已签收时不能先撤回到港
    expect(shipmentArrivalReversalBlocker(s())).toContain('先撤回签收');
    expect(() => f.run({ type: 'fulfillment.shipments.arrive.reverse', payload: { id: 'ship-2', reason: '时间填错' } })).toThrow('先撤回签收');

    // 先撤回签收
    expect(shipmentDeliveryReversalBlocker(s())).toBeNull();
    f.run({ type: 'fulfillment.shipments.deliver.reverse', payload: { id: 'ship-2', reason: '签收时间录错' } });
    expect(s().delivered).toBeUndefined();
    expect(s().reversedDeliveries).toHaveLength(1);

    // 再撤回到港
    expect(shipmentArrivalReversalBlocker(s())).toBeNull();
    f.run({ type: 'fulfillment.shipments.arrive.reverse', payload: { id: 'ship-2', reason: '到港日期录错' } });
    expect(s().arrival).toBeUndefined();
    expect(s().reversedArrivals).toHaveLength(1);

    // 撤回后可重新正确登记
    f.run({ type: 'fulfillment.shipments.arrive', payload: { id: 'ship-2', at: '2026-10-13T08:00:00Z', evidence: '更正到港通知' } });
    expect(s().arrival?.at).toBe('2026-10-13T08:00:00.000Z');
  });
});
