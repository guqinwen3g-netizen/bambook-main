import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { getFulfillmentReviews } from './mistFulfillment';
import { preparePurchaseDocumentSnapshot } from './mistPurchaseDocument';
import { renderPurchaseDocumentHtml } from '../templates/purchaseDocument';

function setup() {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `batch-test-${++seq}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'buyer',
    actorName: 'MIA',
    authority: {
      supplier: {
        'supplierCommitment.approvers.purchase.fabric': { version: 1, userIds: ['leader'] },
        'supplierCommitment.approvers.processing.fabric': { version: 1, userIds: ['leader'] },
      },
      orderReviewerIds: { fabric: ['leader'], garment: ['leader'] },
    },
  };
  const empty = createMistState(ctx, 'empty');
  empty.settings.companyProfile = {
    legalName: '江苏熊猫纺织有限公司',
    englishName: 'Jiangsu Panda Textile Co., Ltd.',
    address: '江苏省南通市',
    englishAddress: 'Nantong, Jiangsu',
    phone: '0513-88888888',
    email: 'ops@panda.test',
    taxId: '91320600MA00000001',
  };
  empty.customers.push({
    id: 'cust-1', name: 'Nordic Loom', code: 'C-01', country: 'Sweden', city: 'Stockholm',
    industry: 'Apparel', owner: 'MIA', grade: 'A', currency: 'USD', terms: 'TT 30',
    incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01',
  });
  empty.market.suppliers.push(
    { id: 'sup-1', name: '华鹿纺织', type: '面料厂', region: '中国江苏', contact: '张厂长', phone: '13800000001', email: 'hualu@test.cn', address: '盛泽镇', terms: '月结30天', currency: 'CNY', leadDays: 20, rating: 5, status: 'active' } as any,
    { id: 'sup-2', name: '宏达织造', type: '面料厂', region: '中国浙江', contact: '李总', phone: '13800000002', email: 'hongda@test.cn', address: '柯桥', terms: '月结30天', currency: 'CNY', leadDays: 20, rating: 4, status: 'active' } as any,
  );
  empty.files.push({ id: 'po-file', name: 'customer-po.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'test/po', createdAt: ctx.now });

  let state: MistState = empty;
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
      lines: [
        { name: 'RD7302 黑色', style: 'RD7302/PBLK', img: 'clay', qty: 2900, unit: '米', price: 4.5, breakdown: { kind: 'fabric', composition: '100% Cotton', width: 150, weight: 260, rows: [{ color: 'PBLK 黑色', quantity: 2900 }] } },
        { name: 'RD7302 藏青', style: 'RD7302/PNAY', img: 'clay', qty: 4400, unit: '米', price: 4.5, breakdown: { kind: 'fabric', composition: '100% Cotton', width: 150, weight: 260, rows: [{ color: 'PNAY 藏青', quantity: 4400 }] } },
        { name: 'RD7302 炭灰', style: 'RD7302/PGRY', img: 'clay', qty: 1800, unit: '米', price: 4.8 },
      ],
    },
  }).orderId!;
  run({
    type: 'order.governance.saveDraft',
    payload: {
      orderId,
      input: {
        kind: 'external', poNumber: 'CUST-PO-99', confirmationFileIds: ['po-file'],
        internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 0,
        preShipmentPercent: 0, paymentNote: '无定金', incoterm: 'FOB', deliveryPlace: '上海',
      },
    },
  });
  run({ type: 'order.governance.submit', payload: { orderId } });
  run({ type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '核对无误' } }, { actorId: 'leader', actorName: 'Richard' });

  return { get state() { return state; }, ctx, orderId, run };
}

describe('consolidated multi-line procurement (saveBatch & whole-PO lifecycle)', () => {
  it('creates one consolidated PO group, collapses review to 1 approval, creates per-line production branches, renders multi-line PDF, and confirms as a whole', () => {
    const f = setup();
    const lines = f.state.orderLines;
    const saved = f.run({
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'finished',
        supplierId: 'sup-1',
        supplier: '华鹿纺织',
        currency: 'CNY',
        due: '2026-11-30',
        terms: '月结30天',
        destination: '南通仓',
        note: '整单按色卡对色',
        fileIds: [],
        items: lines.map((line, i) => ({
          orderId: f.orderId,
          lineId: line.id,
          description: `${line.style} ${line.name}`,
          quantity: line.qty,
          unit: line.unit,
          price: i === 2 ? 22.5 : 20,
        })),
      },
    });

    const groupId = saved.groupId as string;
    const groupCode = saved.groupCode as string;
    expect(groupId).toBeTruthy();
    expect(groupCode).toBe('PO-2026-00001');
    expect(f.state.fulfillment.purchases).toHaveLength(3);
    expect(f.state.fulfillment.purchases.map(p => p.code)).toEqual(['PO-2026-00001-01', 'PO-2026-00001-02', 'PO-2026-00001-03']);

    // Next single PO must advance past PO-2026-00001 to PO-2026-00002
    const primaryId = saved.id as string;

    // Submit once -> all 3 move to pending & review center shows 1 consolidated card
    f.run({ type: 'fulfillment.procurement.submit', payload: { id: primaryId } });
    expect(f.state.fulfillment.purchases.every(p => p.state === 'pending')).toBe(true);
    const reviews = getFulfillmentReviews(f.state).filter(r => r.kind === 'procurement');
    expect(reviews).toHaveLength(1);
    expect(reviews[0].title).toContain('PO-2026-00001');
    expect(reviews[0].title).toContain('合并 3 项');
    expect(reviews[0].details.some(d => d.label === '合并总金额' && d.value.includes('186,500.00 CNY'))).toBe(true);

    // Withdraw once -> all 3 return to draft
    f.run({ type: 'fulfillment.procurement.withdraw', payload: { id: primaryId } });
    expect(f.state.fulfillment.purchases.every(p => p.state === 'draft')).toBe(true);

    // Resubmit & approve once -> all 3 approved AND 3 independent production branches created
    f.run({ type: 'fulfillment.procurement.submit', payload: { id: primaryId } });
    f.run({ type: 'fulfillment.procurement.decide', payload: { id: primaryId, decision: 'approved', note: '整份同意' } }, { actorId: 'leader', actorName: 'Richard' });
    expect(f.state.fulfillment.purchases.every(p => p.state === 'approved')).toBe(true);
    expect(f.state.productions).toHaveLength(3);
    expect(f.state.productions.map(p => p.code)).toEqual(['FUL-PO-2026-00001-01', 'FUL-PO-2026-00001-02', 'FUL-PO-2026-00001-03']);

    // Consolidated PO PDF snapshot & HTML include all 3 rows, fabric color/spec, and optional customer PO
    const snapshot = preparePurchaseDocumentSnapshot(f.state, { id: primaryId }, f.ctx);
    expect(snapshot.code).toBe('PO-2026-00001');
    expect(snapshot.customerPo).toBeUndefined();
    expect(snapshot.lines).toHaveLength(3);
    expect(snapshot.lines![0].spec).toContain('PBLK 黑色');
    expect(snapshot.lines![0].spec).toContain('门幅 150 cm');
    expect(snapshot.total).toBe('186500.00');
    const html = renderPurchaseDocumentHtml(snapshot);
    expect(html).toContain('RD7302/PBLK');
    expect(html).toContain('RD7302/PNAY');
    expect(html).toContain('RD7302/PGRY');
    expect(html).toContain('PBLK 黑色');
    expect(html).toContain('共 3 项');
    expect(html).toContain('186,500.00');
    expect(html).not.toContain('CUST-PO-99');

    const withCustomerPo = preparePurchaseDocumentSnapshot(f.state, { id: primaryId, includeCustomerPo: true }, f.ctx);
    expect(withCustomerPo.customerPo).toBe('CUST-PO-99');
    expect(withCustomerPo.lines![0].customerPo).toBe('CUST-PO-99');
    const htmlWithPo = renderPurchaseDocumentHtml(withCustomerPo);
    expect(htmlWithPo).toContain('客户 PO 号（包装唛头）');
    expect(htmlWithPo).toContain('CUST-PO-99');

    // Whole-PO send & confirm stamp all 3 members atomically
    f.run({ type: 'fulfillment.procurement.send', payload: { id: primaryId, at: '2026-10-15T07:00:00Z', evidence: '微信发出合并PO', fileIds: [] } });
    expect(f.state.fulfillment.purchases.every(p => !!p.offlineSend)).toBe(true);

    f.run({ type: 'fulfillment.procurement.confirm', payload: { id: primaryId, at: '2026-10-15T08:00:00Z', confirmedDue: '2026-11-30', evidence: '华鹿回签合并PO', fileIds: [] } });
    expect(f.state.fulfillment.purchases.every(p => p.supplierConfirmation?.confirmedDue === '2026-11-30')).toBe(true);
  });

  it('rejects invalid batch inputs and prevents diverging a grouped member supplier', () => {
    const f = setup();
    const lines = f.state.orderLines;
    // Fewer than 2 items
    expect(() => f.run({
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'finished', supplierId: 'sup-1', supplier: '华鹿纺织', currency: 'CNY',
        due: '2026-11-30', terms: '月结30天', destination: '南通仓', note: '', fileIds: [],
        items: [{ orderId: f.orderId, lineId: lines[0].id, description: '单条', quantity: lines[0].qty, unit: '米', price: 20 }],
      },
    })).toThrow('至少选择 2 个订单条目');

    // Duplicate lineId
    expect(() => f.run({
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'finished', supplierId: 'sup-1', supplier: '华鹿纺织', currency: 'CNY',
        due: '2026-11-30', terms: '月结30天', destination: '南通仓', note: '', fileIds: [],
        items: [
          { orderId: f.orderId, lineId: lines[0].id, description: 'A', quantity: lines[0].qty, unit: '米', price: 20 },
          { orderId: f.orderId, lineId: lines[0].id, description: 'B', quantity: lines[0].qty, unit: '米', price: 20 },
        ],
      },
    })).toThrow('不能重复选择同一订单条目');

    // Valid 2-line batch, then editing 1 member to a different supplier is blocked
    const saved = f.run({
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'finished', supplierId: 'sup-1', supplier: '华鹿纺织', currency: 'CNY',
        due: '2026-11-30', terms: '月结30天', destination: '南通仓', note: '', fileIds: [],
        items: [
          { orderId: f.orderId, lineId: lines[0].id, description: 'A', quantity: lines[0].qty, unit: '米', price: 20 },
          { orderId: f.orderId, lineId: lines[1].id, description: 'B', quantity: lines[1].qty, unit: '米', price: 20 },
        ],
      },
    });
    const first = f.state.fulfillment.purchases.find(p => p.id === saved.id)!;
    expect(() => f.run({
      type: 'fulfillment.procurement.save',
      payload: { ...first, supplierId: 'sup-2', supplier: '宏达织造' },
    })).toThrow('同一供应商');

    // Next single PO gets PO-2026-00002 (does not collide with PO-2026-00001)
    const single = f.run({
      type: 'fulfillment.procurement.save',
      payload: {
        orderId: f.orderId, lineId: lines[2].id, kind: 'finished', supplierId: 'sup-2', supplier: '宏达织造',
        description: '单独采购', quantity: lines[2].qty, unit: '米', price: 22, currency: 'CNY',
        due: '2026-11-30', terms: '月结30天', destination: '南通仓', note: '', fileIds: [],
      },
    });
    expect(f.state.fulfillment.purchases.find(p => p.id === single.id)!.code).toBe('PO-2026-00002');
  });
});
