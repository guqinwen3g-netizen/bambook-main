import { describe, it, expect } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from './mistWorkspace';
import { createMarketState, type MarketState } from './mistMarket';

function setup() {
  let n = 0;
  const ctx: MistContext = {
    id: () => `w2-${++n}`,
    now: '2026-10-27T08:00:00.000Z',
    actorName: '业务员',
    actorId: 'sales',
    members: [
      { id: 'sales', name: '业务员', active: true, groups: ['fabric', 'garment'] },
      { id: 'leader', name: '主管', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      supplier: {},
      businessReviewerId: 'leader',
      orderReviewerIds: { fabric: ['leader'], garment: ['leader'] },
    } as MistContext['authority'],
  };
  const s = createMistState(ctx) as MistState & { market: MarketState };
  s.market = createMarketState(ctx, s);
  s.files.push({
    id: 'po-file-1',
    name: 'customer-po.pdf',
    mimeType: 'application/pdf',
    size: 1024,
    storageKey: 'po-file-1',
    createdAt: ctx.now,
  });
  s.email.accounts.push({
    id: 'real-mail-acc',
    address: 'sales@company.example',
    label: '工作邮箱',
    provider: 'imap',
    connection: 'imap',
    ownerId: 'sales',
    visibility: 'company',
    status: 'connected',
    lastSyncAt: ctx.now,
  } as never);
  s.email.messages.push(
    {
      id: 'real-mail-1',
      accountId: 'real-mail-acc',
      folder: 'inbox',
      from: { name: 'Buyer', address: 'buyer@client.example' },
      to: [{ name: 'Sales', address: 'sales@company.example' }],
      cc: [],
      subject: 'PO Confirmed',
      snippet: 'Please proceed',
      body: 'Please proceed',
      at: ctx.now,
      read: true,
      attachments: [],
      links: [{ kind: 'customer', id: s.customers[0].id }],
    } as never,
    {
      id: 'example-mail-1',
      accountId: 'demo',
      folder: 'inbox',
      from: { name: 'Demo', address: 'demo@example.invalid' },
      to: [],
      cc: [],
      subject: 'Example',
      snippet: '',
      body: '',
      at: ctx.now,
      read: true,
      example: true,
      attachments: [],
      links: [],
    } as never,
  );
  return { ctx, s };
}

function runCmd(s: MistState, command: unknown, ctx: MistContext) {
  const { state, result } = applyMistCommand(s, command as never, ctx);
  Object.assign(s, state);
  return result;
}

function acceptedQuote(
  s: MistState & { market: MarketState },
  ctx: MistContext,
  opts: {
    category?: 'fabric' | 'garment';
    color?: string;
    nameEn?: string;
    specs?: Record<string, string>;
    qty?: string;
    currency?: string;
    deliveryTerms?: string;
    paymentTerms?: string;
  } = {},
) {
  const category = opts.category || 'fabric';
  const unit = category === 'fabric' ? '米' : '件';
  const productId = runCmd(
    s,
    {
      type: 'market.product.save',
      payload: {
        input: {
          sku: `SKU-${category}-${Math.random().toString(36).slice(2, 6)}`,
          name: category === 'fabric' ? '羊绒呢面料' : '羊毛大衣',
          category,
          season: 'AW26',
          supplierId: '',
          supplierCode: '',
          composition: category === 'fabric' ? '100% 羊毛' : '',
          specification: '',
          color: opts.color ?? '藏青',
          unit,
          cost: '10.00',
          currency: opts.currency || 'USD',
          sourceDevId: '',
          sourceVersionId: '',
        },
      },
    },
    ctx,
  ).id!;
  if (opts.nameEn) {
    const product = s.market.products.find(p => p.id === productId)!;
    product.nameEn = opts.nameEn;
  }
  const quoteId = runCmd(
    s,
    {
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: s.customers[0].id,
          currency: opts.currency || 'USD',
          season: 'AW26',
          validUntil: '2026-12-31',
          deliveryTerms: opts.deliveryTerms ?? 'FOB 上海',
          paymentTerms: opts.paymentTerms ?? 'T/T 30% 定金，70% 发货前付清',
          lines: [
            {
              productId,
              sourceDevId: '',
              sourceVersionId: '',
              name: category === 'fabric' ? '羊绒呢面料' : '羊毛大衣',
              style: 'ST-01',
              specification: '',
              qty: opts.qty || '200',
              unit,
              price: '25.00',
              cost: '10.00',
              ...(opts.specs ? { specs: opts.specs } : {}),
            },
          ],
        },
      },
    },
    ctx,
  ).id!;
  runCmd(s, { type: 'market.quotation.status', payload: { id: quoteId, status: 'Sent', evidence: '已发送' } }, ctx);
  runCmd(s, { type: 'market.quotation.status', payload: { id: quoteId, status: 'Accepted', evidence: '已确认' } }, ctx);
  return { quoteId, productId };
}

describe('W2 market.quotation.convert enhancements', () => {
  it('carries PO, confirmation files/emails, season, tradeScope, fabric breakdown and nameEn so the order can submit directly', () => {
    const { ctx, s } = setup();
    const { quoteId } = acceptedQuote(s, ctx, {
      category: 'fabric',
      color: '藏青',
      nameEn: 'WOOL MELTON FABRIC',
      specs: { composition: '100% 羊毛', weight: '320', width: '150' },
      qty: '200',
      currency: 'CNY',
      deliveryTerms: '送货上门 杭州',
      paymentTerms: 'T/T 30% 定金，70% 发货前付清',
    });

    const converted = runCmd(
      s,
      {
        type: 'market.quotation.convert',
        payload: {
          id: quoteId,
          type: 'fabric',
          due: '2026-12-20',
          ownerId: 'sales',
          season: 'SS27',
          tradeScope: 'domestic',
          poNumber: 'PO-DOM-001',
          confirmationFileIds: ['po-file-1'],
          confirmationEmailIds: ['real-mail-1'],
        },
      },
      ctx,
    );
    const orderId = converted.orderId as string;
    const order = s.orders.find(o => o.id === orderId)!;
    const line = s.orderLines.find(l => l.orderId === orderId) as (typeof s.orderLines)[number] & { breakdown?: unknown };

    expect(order.season).toBe('SS27');
    expect(order.tradeScope).toBe('domestic');
    expect(order.governance?.contract).toMatchObject({
      poNumber: 'PO-DOM-001',
      confirmationFileIds: ['po-file-1'],
      confirmationEmailIds: ['real-mail-1'],
    });
    expect(line.nameEn).toBe('WOOL MELTON FABRIC');
    expect(line.breakdown).toEqual({
      kind: 'fabric',
      composition: '100% 羊毛',
      width: 150,
      weight: 320,
      rows: [{ color: '藏青', quantity: 200 }],
    });

    // 转出后可直接一步提审，无需二次补填合同字段
    runCmd(s, { type: 'order.governance.submit', payload: { orderId } }, ctx);
    expect(s.orders.find(o => o.id === orderId)!.governance?.status).toBe('pending');
  });

  it('maps single-size garment specs to legal breakdown and keeps multi-size range in specification without fabricating quantities', () => {
    const { ctx, s } = setup();
    const single = acceptedQuote(s, ctx, {
      category: 'garment',
      color: '黑色',
      specs: { sizeRange: 'M', mainFabric: '羊毛呢' },
      qty: '50',
    });
    const singleOrderId = runCmd(
      s,
      { type: 'market.quotation.convert', payload: { id: single.quoteId, type: 'garment', due: '2026-12-20', ownerId: 'sales' } },
      ctx,
    ).orderId as string;
    const singleLine = s.orderLines.find(l => l.orderId === singleOrderId) as (typeof s.orderLines)[number] & { breakdown?: unknown };
    expect(singleLine.breakdown).toEqual({
      kind: 'garment',
      sizes: ['M'],
      rows: [{ color: '黑色', quantities: [50] }],
    });

    const multi = acceptedQuote(s, ctx, {
      category: 'garment',
      color: '黑色',
      specs: { sizeRange: 'S-XL', mainFabric: '精纺呢' },
      qty: '100',
    });
    const multiOrderId = runCmd(
      s,
      { type: 'market.quotation.convert', payload: { id: multi.quoteId, type: 'garment', due: '2026-12-20', ownerId: 'sales' } },
      ctx,
    ).orderId as string;
    const multiLine = s.orderLines.find(l => l.orderId === multiOrderId) as (typeof s.orderLines)[number] & { breakdown?: unknown; specification?: string };
    expect(multiLine.breakdown).toBeUndefined();
    expect(multiLine.specification).toContain('尺码段 S-XL');
    expect(multiLine.specification).toContain('主面料 精纺呢');
  });

  it('leaves breakdown undefined for legacy quotations without specs and rejects invalid tradeScope/files/emails', () => {
    const { ctx, s } = setup();
    const { quoteId } = acceptedQuote(s, ctx, { category: 'fabric' });

    expect(() =>
      runCmd(
        s,
        { type: 'market.quotation.convert', payload: { id: quoteId, type: 'fabric', due: '2026-12-20', ownerId: 'sales', tradeScope: 'invalid' } },
        ctx,
      ),
    ).toThrow(/贸易类型无效/);

    expect(() =>
      runCmd(
        s,
        { type: 'market.quotation.convert', payload: { id: quoteId, type: 'fabric', due: '2026-12-20', ownerId: 'sales', confirmationFileIds: ['missing-file'] } },
        ctx,
      ),
    ).toThrow(/附件不存在/);

    expect(() =>
      runCmd(
        s,
        { type: 'market.quotation.convert', payload: { id: quoteId, type: 'fabric', due: '2026-12-20', ownerId: 'sales', confirmationEmailIds: ['example-mail-1'] } },
        ctx,
      ),
    ).toThrow(/示例邮件不能作为订单确认依据/);

    const orderId = runCmd(
      s,
      { type: 'market.quotation.convert', payload: { id: quoteId, type: 'fabric', due: '2026-12-20', ownerId: 'sales' } },
      ctx,
    ).orderId as string;
    const line = s.orderLines.find(l => l.orderId === orderId) as (typeof s.orderLines)[number] & { breakdown?: unknown };
    expect(line.breakdown).toBeUndefined();
  });
});
