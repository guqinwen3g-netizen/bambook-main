import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { preparePurchaseDocumentSnapshot } from './mistPurchaseDocument';

function createConsolidatedFixture(items: Array<{ qty: number; price: number }>) {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `po-doc-test-${++seq}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'buyer',
    actorName: 'MIA',
    authority: {
      supplier: {
        'supplierCommitment.approvers.purchase.fabric': { version: 1, userIds: ['leader'] },
      },
      orderReviewerIds: { fabric: ['leader'], garment: ['leader'] },
    },
  };
  let state: MistState = createMistState(ctx, 'empty');
  state.settings.companyProfile = {
    legalName: '测试纺织有限公司',
    englishName: 'Test Textile Co., Ltd.',
    address: '江苏省南通市',
    englishAddress: 'Nantong, Jiangsu',
    phone: '0513-88888888',
    email: 'ops@example.test',
    taxId: '91320600MA00000001',
  };
  state.customers.push({
    id: 'cust-1', name: 'Nordic Loom', code: 'C-01', country: 'Sweden', city: 'Stockholm',
    industry: 'Apparel', owner: 'MIA', grade: 'A', currency: 'USD', terms: 'TT 30',
    incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01',
  });
  state.market.suppliers.push({
    id: 'sup-1', name: '华鹿纺织', type: '面料厂', region: '中国江苏', contact: '张厂长',
    phone: '13800000001', email: 'hualu@test.cn', address: '盛泽镇', terms: '月结30天',
    currency: 'CNY', leadDays: 20, rating: 5, status: 'active',
  } as any);
  state.files.push({ id: 'po-file', name: 'po.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'test/po', createdAt: ctx.now });

  const run = (command: MistCommand, override?: Partial<MistContext>) => {
    const res = applyMistCommand(state, command, { ...ctx, ...override });
    state = res.state;
    return res.result;
  };

  const orderId = run({
    type: 'order.create',
    payload: {
      type: 'fabric',
      customerId: 'cust-1',
      season: 'AW26',
      currency: 'USD',
      due: '2026-12-10',
      ownerId: 'buyer',
      lines: items.map((item, idx) => ({
        name: `面料-${idx + 1}`,
        style: `ST-${idx + 1}`,
        img: 'clay',
        qty: item.qty,
        unit: '米',
        price: 10,
      })),
    },
  }).orderId!;

  run({
    type: 'order.governance.saveDraft',
    payload: {
      orderId,
      input: {
        kind: 'external', poNumber: 'PO-PREC-1', confirmationFileIds: ['po-file'],
        internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 0,
        preShipmentPercent: 0, paymentNote: '无定金', incoterm: 'FOB', deliveryPlace: '上海',
      },
    },
  });
  run({ type: 'order.governance.submit', payload: { orderId } });
  run({ type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批准' } }, { actorId: 'leader', actorName: 'Richard' });

  const saved = run({
    type: 'fulfillment.procurement.saveBatch',
    payload: {
      kind: 'finished',
      supplierId: 'sup-1',
      supplier: '华鹿纺织',
      currency: 'CNY',
      due: '2026-11-30',
      terms: '月结30天',
      destination: '南通仓',
      note: '精度验证',
      fileIds: [],
      items: items.map((item, idx) => ({
        orderId,
        lineId: state.orderLines[idx].id,
        description: `采购明细-${idx + 1}`,
        quantity: item.qty,
        unit: '米',
        price: item.price,
      })),
    },
  });
  const primaryId = saved.id!;
  run({ type: 'fulfillment.procurement.submit', payload: { id: primaryId } });
  run({ type: 'fulfillment.procurement.decide', payload: { id: primaryId, decision: 'approved', note: '同意' } }, { actorId: 'leader', actorName: 'Richard' });

  return { state, ctx, primaryId };
}

describe('preparePurchaseDocumentSnapshot BigInt cent summation', () => {
  it('accumulates 0.1 + 0.2 and repeated fractional lines without floating-point cent drift', () => {
    const f = createConsolidatedFixture([
      { qty: 1, price: 0.1 },
      { qty: 1, price: 0.2 },
      { qty: 1, price: 0.1 },
      { qty: 1, price: 0.2 },
      { qty: 1, price: 0.1 },
      { qty: 1, price: 0.2 },
      { qty: 1, price: 0.1 },
    ]);
    const snapshot = preparePurchaseDocumentSnapshot(f.state, { id: f.primaryId }, f.ctx);
    expect(snapshot.lines?.map(l => l.amount)).toEqual(['0.10', '0.20', '0.10', '0.20', '0.10', '0.20', '0.10']);
    expect(snapshot.total).toBe('1.00');
  });

  it('accumulates multi-line half-up boundary line amounts accurately into consolidated total', () => {
    const f = createConsolidatedFixture([
      { qty: 1.005, price: 1 },
      { qty: 35.855, price: 1 },
      { qty: 1, price: 0.1 },
      { qty: 1, price: 0.2 },
    ]);
    const snapshot = preparePurchaseDocumentSnapshot(f.state, { id: f.primaryId }, f.ctx);
    expect(snapshot.lines?.map(l => l.amount)).toEqual(['1.01', '35.86', '0.10', '0.20']);
    expect(snapshot.total).toBe('37.17');
  });

  it('Wave 167: refuses to merge consolidated purchase document members with mismatched currencies', () => {
    const f = createConsolidatedFixture([
      { qty: 10, price: 5 },
      { qty: 10, price: 6 },
    ]);
    const second = f.state.fulfillment.purchases.find(p => p.id !== f.primaryId)!;
    second.revisionHistory!.at(-1)!.snapshot.currency = 'USD';
    expect(() => preparePurchaseDocumentSnapshot(f.state, { id: f.primaryId }, f.ctx)).toThrow('币种不一致');
  });
});
