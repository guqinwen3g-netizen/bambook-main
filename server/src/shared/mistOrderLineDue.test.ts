import { describe, it, expect } from 'vitest';
import {
  applyMistCommand,
  createMistState,
  effectiveOrderLineDue,
  orderDueSummary,
  type MistContext,
  type MistInvoice,
} from './mistWorkspace';
import {
  effectiveOrderLineDue as pureEffectiveOrderLineDue,
  orderDueSummary as pureOrderDueSummary,
} from './mistWorkspacePure';
import {
  getOrderGovernanceReviews,
  type OrderGovernanceInput,
} from './mistOrderGovernance';

function setup() {
  let seq = 0;
  const context: MistContext = {
    id: () => `ld-${++seq}`,
    now: '2026-10-13T08:00:00Z',
    actorName: '业务员甲',
    actorId: 'sales',
    authority: {
      supplier: {},
      orderReviewerIds: { garment: ['leader'], fabric: ['leader'] },
    },
  };
  const state = createMistState(context, 'empty');
  state.customers.push({
    id: 'cust-1',
    code: 'C-01',
    name: '客户甲',
    country: 'GB',
    city: 'London',
    industry: 'Apparel',
    owner: '业务员甲',
    grade: 'A',
    currency: 'USD',
    terms: 'T/T',
    incoterm: 'FOB',
    categories: '成衣',
    creditLimit: 50000,
    since: '2025-01-01',
  });
  state.files.push({
    id: 'po-file-1',
    name: 'po.pdf',
    mimeType: 'application/pdf',
    size: 128,
    storageKey: 'workspace/po-file-1',
    createdAt: context.now,
  });
  const contract: OrderGovernanceInput = {
    kind: 'external',
    poNumber: 'PO-2026-88',
    confirmationFileIds: ['po-file-1'],
    internalPurpose: '',
    receiver: '',
    paymentMethod: 'TT',
    depositPercent: 30,
    preShipmentPercent: 100,
    paymentNote: '30% deposit, 70% before shipment',
    incoterm: 'FOB',
    deliveryPlace: '上海',
  };
  return { state, context, contract };
}

describe('effectiveOrderLineDue & orderDueSummary pure helpers', () => {
  it('re-exports the exact same pure functions from mistWorkspace and mistWorkspacePure', () => {
    expect(effectiveOrderLineDue).toBe(pureEffectiveOrderLineDue);
    expect(orderDueSummary).toBe(pureOrderDueSummary);
  });

  it('prefers non-empty line.due and falls back to order.due', () => {
    const order = { due: '2026-11-30' };
    expect(effectiveOrderLineDue(order, { due: '2026-10-15' })).toBe('2026-10-15');
    expect(effectiveOrderLineDue(order, { due: '  2026-10-15  ' })).toBe('2026-10-15');
    expect(effectiveOrderLineDue(order, { due: '' })).toBe('2026-11-30');
    expect(effectiveOrderLineDue(order, { due: '   ' })).toBe('2026-11-30');
    expect(effectiveOrderLineDue(order, {})).toBe('2026-11-30');
    expect(effectiveOrderLineDue(order)).toBe('2026-11-30');
  });

  it('summarizes unique vs multi-date effective line dues', () => {
    const order = { due: '2026-11-30' };
    expect(orderDueSummary(order, [])).toBe('2026-11-30');
    expect(orderDueSummary(order, [{}, { due: '' }])).toBe('2026-11-30');
    expect(orderDueSummary(order, [{ due: '2026-10-20' }, { due: '2026-10-20' }])).toBe('2026-10-20');
    expect(orderDueSummary(order, [{ due: '2026-10-20' }, {}])).toBe('2026-10-20 ~ 2026-11-30');
    expect(
      orderDueSummary(order, [
        { due: '2026-12-10' },
        { due: '2026-09-15' },
        { due: '2026-11-01' },
      ]),
    ).toBe('2026-09-15 ~ 2026-12-10');
  });
});

describe('createMistOrderRecords validation for orderDate, line.due and line.note', () => {
  it('persists trimmed orderDate, line.due and line.note while omitting blank optional fields', () => {
    const { state, context, contract } = setup();
    const res = applyMistCommand(
      state,
      {
        type: 'order.create',
        payload: {
          type: 'fabric',
          customerId: 'cust-1',
          season: 'AW26',
          currency: 'USD',
          orderDate: ' 2026-07-15 ',
          due: '2026-10-30',
          ownerId: 'sales',
          governance: contract,
          lines: [
            {
              name: '精纺羊毛',
              style: 'FAB-01',
              img: 'fabric',
              qty: 500,
              unit: '米',
              price: 12.5,
              due: '2026-09-20',
              note: '  客户行号 #10 · 发往孟加拉工厂  ',
            },
            {
              name: '棉麻混纺',
              style: 'FAB-02',
              img: 'fabric',
              qty: 300,
              unit: '米',
              price: 8,
              due: '   ',
              note: '   ',
            },
          ],
        },
      },
      context,
    );

    const order = res.state.orders[0];
    expect(order.orderDate).toBe('2026-07-15');
    expect(res.state.orderLines[0]).toMatchObject({
      due: '2026-09-20',
      note: '客户行号 #10 · 发往孟加拉工厂',
    });
    expect('due' in res.state.orderLines[1]).toBe(false);
    expect('note' in res.state.orderLines[1]).toBe(false);
    expect(orderDueSummary(order, res.state.orderLines)).toBe('2026-09-20 ~ 2026-10-30');
  });

  it('omits blank orderDate without failing', () => {
    const { state, context, contract } = setup();
    const res = applyMistCommand(
      state,
      {
        type: 'order.create',
        payload: {
          type: 'fabric',
          customerId: 'cust-1',
          season: 'AW26',
          currency: 'USD',
          orderDate: '   ',
          due: '2026-10-30',
          ownerId: 'sales',
          governance: contract,
          lines: [{ name: '帆布', style: 'FAB-03', img: 'fabric', qty: 100, unit: '米', price: 5 }],
        },
      },
      context,
    );
    expect('orderDate' in res.state.orders[0]).toBe(false);
  });

  it.each(['2026-02-30', '2026/07/15', 'not-a-date'])('rejects invalid orderDate (%s)', badDate => {
    const { state, context, contract } = setup();
    expect(() =>
      applyMistCommand(
        state,
        {
          type: 'order.create',
          payload: {
            type: 'fabric',
            customerId: 'cust-1',
            season: 'AW26',
            currency: 'USD',
            orderDate: badDate,
            due: '2026-10-30',
            ownerId: 'sales',
            governance: contract,
            lines: [{ name: '帆布', style: 'FAB-03', img: 'fabric', qty: 100, unit: '米', price: 5 }],
          },
        },
        context,
      ),
    ).toThrow(/下单日期格式无效/);
  });

  it.each(['2026-04-31', '2026-13-01', 'invalid'])('rejects invalid line.due (%s)', badDue => {
    const { state, context, contract } = setup();
    expect(() =>
      applyMistCommand(
        state,
        {
          type: 'order.create',
          payload: {
            type: 'fabric',
            customerId: 'cust-1',
            season: 'AW26',
            currency: 'USD',
            due: '2026-10-30',
            ownerId: 'sales',
            governance: contract,
            lines: [
              { name: '帆布', style: 'FAB-03', img: 'fabric', qty: 100, unit: '米', price: 5, due: badDue },
            ],
          },
        },
        context,
      ),
    ).toThrow(/条目交期格式无效/);
  });

  it('enforces 300-character max length on trimmed line.note', () => {
    const { state, context, contract } = setup();
    const okNote = '备'.repeat(300);
    const created = applyMistCommand(
      state,
      {
        type: 'order.create',
        payload: {
          type: 'fabric',
          customerId: 'cust-1',
          season: 'AW26',
          currency: 'USD',
          due: '2026-10-30',
          ownerId: 'sales',
          governance: contract,
          lines: [
            { name: '帆布', style: 'FAB-03', img: 'fabric', qty: 100, unit: '米', price: 5, note: ` ${okNote} ` },
          ],
        },
      },
      context,
    );
    expect(created.state.orderLines[0].note).toBe(okNote);

    expect(() =>
      applyMistCommand(
        state,
        {
          type: 'order.create',
          payload: {
            type: 'fabric',
            customerId: 'cust-1',
            season: 'AW26',
            currency: 'USD',
            due: '2026-10-30',
            ownerId: 'sales',
            governance: contract,
            lines: [
              { name: '帆布', style: 'FAB-03', img: 'fabric', qty: 100, unit: '米', price: 5, note: '超'.repeat(301) },
            ],
          },
        },
        context,
      ),
    ).toThrow(/条目备注最多 300 字/);
  });
});

describe('mistOrderGovernance preserves and updates orderDate, line.due and line.note', () => {
  it('retains orderDate, line.due and line.note through main approval and change approval', () => {
    const { state: initial, context, contract } = setup();
    const leader: MistContext = { ...context, actorId: 'leader', actorName: '审批人' };

    let state = applyMistCommand(
      initial,
      {
        type: 'order.create',
        payload: {
          type: 'fabric',
          customerId: 'cust-1',
          season: 'AW26',
          currency: 'USD',
          orderDate: '2026-07-15',
          due: '2026-10-30',
          ownerId: 'sales',
          governance: contract,
          lines: [
            {
              name: '弹力斜纹',
              style: 'TW-01',
              img: 'fabric',
              qty: 1000,
              unit: '米',
              price: 4.5,
              due: '2026-09-25',
              note: 'LINE-10 · 越南仓',
            },
            {
              name: '竹节棉',
              style: 'SL-02',
              img: 'fabric',
              qty: 500,
              unit: '米',
              price: 3.2,
              note: 'LINE-20',
            },
          ],
        },
      },
      context,
    ).state;

    const orderId = state.orders[0].id;
    const [line1, line2] = state.orderLines;

    // 1. 主单提交与审批
    state = applyMistCommand(state, { type: 'order.governance.submit', payload: { orderId } }, context).state;
    const initialReview = getOrderGovernanceReviews(state)[0];
    expect(initialReview.details).toContainEqual({ label: '下单日期', value: '2026-07-15' });
    expect(initialReview.details).toContainEqual({ label: '交期', value: '2026-09-25 ~ 2026-10-30' });
    expect(initialReview.details.find(d => d.label === 'TW-01 · 弹力斜纹')?.value).toContain('交期 2026-09-25');
    expect(initialReview.details.find(d => d.label === 'TW-01 · 弹力斜纹')?.value).toContain('备注 LINE-10 · 越南仓');

    state = applyMistCommand(
      state,
      { type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '主单核对无误' } },
      leader,
    ).state;

    expect(state.orders[0].orderDate).toBe('2026-07-15');
    expect(state.orders[0].governance?.approvedSnapshot?.orderDate).toBe('2026-07-15');
    expect(state.orderLines[0]).toMatchObject({ due: '2026-09-25', note: 'LINE-10 · 越南仓' });

    // 2. 仅修改合同字段（不传 lines / orderPatch.orderDate）不应丢失既有 line.due / line.note / orderDate
    state = applyMistCommand(
      state,
      {
        type: 'order.governance.saveDraft',
        payload: {
          orderId,
          input: { ...contract, deliveryPlace: '宁波' },
          reason: '改港宁波',
        },
      },
      context,
    ).state;
    state = applyMistCommand(state, { type: 'order.governance.submit', payload: { orderId } }, context).state;
    state = applyMistCommand(
      state,
      { type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '同意改港' } },
      leader,
    ).state;
    expect(state.orders[0].orderDate).toBe('2026-07-15');
    expect(state.orderLines.find(l => l.id === line1.id)).toMatchObject({
      due: '2026-09-25',
      note: 'LINE-10 · 越南仓',
    });
    expect(state.orderLines.find(l => l.id === line2.id)).toMatchObject({ note: 'LINE-20' });

    // 3. 变更草稿显式修改 line.due、line.note 和 orderDate，并在批准后回写且清空旧值
    state = applyMistCommand(
      state,
      {
        type: 'order.governance.saveDraft',
        payload: {
          orderId,
          input: { ...contract, deliveryPlace: '宁波' },
          orderPatch: { orderDate: '2026-07-18' },
          lines: [
            {
              id: line1.id,
              name: line1.name,
              style: line1.style,
              img: line1.img,
              qty: line1.qty,
              unit: line1.unit,
              price: line1.price,
              due: '2026-10-05',
              note: '',
            },
            {
              id: line2.id,
              name: line2.name,
              style: line2.style,
              img: line2.img,
              qty: line2.qty,
              unit: line2.unit,
              price: line2.price,
              due: '2026-11-10',
              note: 'LINE-20 更新去向',
            },
          ],
          reason: '客户更新行级交期与备注',
        },
      },
      context,
    ).state;

    // 变更未批准前原值继续生效
    expect(state.orders[0].orderDate).toBe('2026-07-15');
    expect(state.orderLines.find(l => l.id === line1.id)?.due).toBe('2026-09-25');

    state = applyMistCommand(state, { type: 'order.governance.submit', payload: { orderId } }, context).state;
    state = applyMistCommand(
      state,
      { type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批准交期与备注变更' } },
      leader,
    ).state;

    expect(state.orders[0].orderDate).toBe('2026-07-18');
    const updated1 = state.orderLines.find(l => l.id === line1.id)!;
    const updated2 = state.orderLines.find(l => l.id === line2.id)!;
    expect(updated1.due).toBe('2026-10-05');
    expect('note' in updated1).toBe(false);
    expect(updated2.due).toBe('2026-11-10');
    expect(updated2.note).toBe('LINE-20 更新去向');
  });

  it('supports MistInvoice.externalRef as an optional field', () => {
    const invoice: MistInvoice = {
      id: 'inv-1',
      code: 'INV-2026-001',
      orderId: 'o-1',
      order: 'SO-F2026001',
      customer: '客户甲',
      due: '2026-11-01',
      amount: 1000,
      open: 1000,
      currency: 'USD',
      externalRef: 'CI-EXT-2026-88',
    };
    expect(invoice.externalRef).toBe('CI-EXT-2026-88');
  });
});
