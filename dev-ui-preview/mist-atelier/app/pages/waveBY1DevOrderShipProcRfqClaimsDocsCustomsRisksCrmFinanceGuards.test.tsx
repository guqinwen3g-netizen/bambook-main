import { describe, expect, it } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';

const emptyState = () =>
  createMistState(
    {
      id: (() => {
        let n = 0;
        return () => `id-${++n}`;
      })(),
      now: '2026-12-20T08:00:00.000Z',
      actorId: 'u-1',
      actorName: '林澈',
    } as any,
    'empty',
  );
import { rfqLedgerExport, rfqLedgerRows } from './modules/SourcingRequests';
import { isOrderWritableInScope } from './modules/PricingPage';
import { isQuotationWriteOutOfScope } from './modules/QuotationsPage';

describe('Wave BY1 —RFQ supplier masking, collaboration write scope & partial shipment guards', () => {
  it('masks supplier names in rfqLedgerRows search and rfqLedgerExport when suppliers:read is absent', () => {
    const state = emptyState();
    (state as any).rfqs = [
      {
        id: 'rfq-1',
        code: 'RFQ-2612-001',
        domain: 'garment',
        orderId: '',
        lineId: '',
        devId: '',
        kind: 'processing',
        description: '全棉衬衫委外缝制',
        quantity: 600,
        unit: '件',
        currency: 'CNY',
        due: '2026-12-28',
        destination: '工厂交货',
        deadline: '2026-12-20',
        note: '',
        supplierIds: ['sup-alpha'],
        state: 'awarded',
        quotes: [
          {
            id: 'q-1',
            supplierId: 'sup-alpha',
            supplier: '星河制衣二厂',
            price: 42,
            currency: 'CNY',
            moq: 300,
            promisedDue: '2026-12-26',
            terms: '月结30天',
            validUntil: '2026-12-31',
            note: '',
            declined: false,
            declineReason: '',
            at: '2026-12-15T10:00:00.000Z',
            actor: '林澈',
          },
        ],
        award: {
          quoteId: 'q-1',
          supplierId: 'sup-alpha',
          supplier: '星河制衣二厂',
          price: 42,
          currency: 'CNY',
          purchaseId: 'po-1',
          purchaseCode: 'PO-2612-001',
          reason: '交期最优',
          flags: [],
          at: '2026-12-16T10:00:00.000Z',
          actor: '林澈',
        },
        createdAt: '2026-12-14T10:00:00.000Z',
        createdBy: '林澈',
      },
    ];

    expect(rfqLedgerRows(state, 'garment', '星河', undefined, true)).toHaveLength(1);
    expect(rfqLedgerRows(state, 'garment', '星河', undefined, false)).toHaveLength(0);
    expect(rfqLedgerRows(state, 'garment', 'rfq-2612-001', undefined, false)).toHaveLength(1);

    const exportedMasked = rfqLedgerExport(state, 'garment', '', '2026-12-18', undefined, true, false);
    expect(exportedMasked.rows[0]?.[12]).toBe('已隐藏');
    expect(exportedMasked.rows[0]?.[14]).toBe('已隐藏');

    const exportedVisible = rfqLedgerExport(state, 'garment', '', '2026-12-18', undefined, true, true);
    expect(exportedVisible.rows[0]?.[12]).toBe('星河制衣二厂');
    expect(exportedVisible.rows[0]?.[14]).toBe('星河制衣二厂');
  });

  it('enforces collaboration write scope across orders and quotations while rejecting read-only upstream visibility', () => {
    const state = emptyState();
    state.customers.push(
      { id: 'cus-own', code: 'C01', name: 'A 客户', country: 'US', city: '', industry: '', owner: '甲', ownerId: 'u-me', grade: 'A', currency: 'USD', terms: '', incoterm: 'FOB', categories: '', since: '2025-01-01', creditLimit: 10000 },
      { id: 'cus-collab', code: 'C02', name: 'B 协作客户', country: 'DE', city: '', industry: '', owner: '乙', ownerId: 'u-other', grade: 'A', currency: 'USD', terms: '', incoterm: 'FOB', categories: '', since: '2025-01-01', creditLimit: 10000 },
      { id: 'cus-ro', code: 'C03', name: 'C 只读客户', country: 'FR', city: '', industry: '', owner: '丙', ownerId: 'u-other', grade: 'A', currency: 'USD', terms: '', incoterm: 'FOB', categories: '', since: '2025-01-01', creditLimit: 10000 },
    );
    state.devs.push({
      id: 'dev-collab',
      code: 'DEV-01',
      name: '协作大衣开发',
      style: 'ST-01',
      customer: 'B 协作客户',
      customerId: 'cus-collab',
      owner: '甲',
      ownerId: 'u-me',
      due: '2026-12-25',
      stage: 3,
      state: '已确认',
      tone: 'ok',
      img: 'coat',
      fabric: '',
      goal: '',
      fileIds: [],
      versionIds: [],
      values: { domain: 'garment', initiator: 'customer' } as any,
    });
    const ordCollab = {
      id: 'ord-collab',
      code: 'SO-COLLAB',
      type: 'garment' as const,
      customerId: 'cus-collab',
      customer: 'B 协作客户',
      ownerId: 'u-other',
      owner: '乙',
      sourceDevId: 'dev-collab',
      governance: { status: 'approved' },
    } as any;
    const ordReadonly = {
      id: 'ord-ro',
      code: 'SO-RO',
      type: 'garment' as const,
      customerId: 'cus-ro',
      customer: 'C 只读客户',
      ownerId: 'u-other',
      owner: '丙',
      governance: { status: 'approved' },
    } as any;
    state.orders.push(ordCollab, ordReadonly);

    const quoteCollab = {
      id: 'qt-collab',
      code: 'QT-COLLAB',
      customerId: 'cus-collab',
      ownerId: 'u-other',
      lines: [{ id: 'ql-1', sourceDevId: 'dev-collab' }],
      approval: { status: 'approved' },
    } as any;
    const quoteReadonly = {
      id: 'qt-ro',
      code: 'QT-RO',
      customerId: 'cus-ro',
      ownerId: 'u-other',
      lines: [{ id: 'ql-2' }],
      approval: { status: 'approved' },
    } as any;
    state.market.quotations.push(quoteCollab, quoteReadonly);

    const access = {
      manageableCustomerIds: ['cus-own'],
      teamViews: {},
      hidden: [],
    } as any;

    expect(isOrderWritableInScope(ordCollab, state, access, 'u-me')).toBe(true);
    expect(isOrderWritableInScope(ordReadonly, state, access, 'u-me')).toBe(false);
    expect(isQuotationWriteOutOfScope(quoteCollab, state, access, 'u-me')).toBe(false);
    expect(isQuotationWriteOutOfScope(quoteReadonly, state, access, 'u-me')).toBe(true);

    // Partial / cross-team shipment eligibility rule used in DocumentCenter, Customs & DomesticInvoiceDialog:
    const isShipmentFullyWritable = (shipment: { hiddenCount?: number; lines: Array<{ orderId: string }> }) =>
      !shipment.hiddenCount &&
      shipment.lines.length > 0 &&
      shipment.lines.every(l => isOrderWritableInScope(state.orders.find(o => o.id === l.orderId), state, access, 'u-me'));

    expect(isShipmentFullyWritable({ lines: [{ orderId: 'ord-collab' }] })).toBe(true);
    expect(isShipmentFullyWritable({ hiddenCount: 1, lines: [{ orderId: 'ord-collab' }] })).toBe(false);
    expect(isShipmentFullyWritable({ lines: [{ orderId: 'ord-collab' }, { orderId: 'ord-ro' }] })).toBe(false);
  });
});
