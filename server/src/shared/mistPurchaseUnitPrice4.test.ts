import { describe, expect, it } from 'vitest';
import {
  applyMistCommand,
  createMistState,
  getMistReviewTasks,
  lineAmount,
  lineAmountMinor,
  type MistCommand,
  type MistContext,
  type MistState,
} from './mistWorkspace';
import { purchaseLineAmount, purchaseLineAmountMinor } from './mistWorkspacePure';
import { preparePurchaseDocumentSnapshot } from './mistPurchaseDocument';
import { renderPurchaseDocumentHtml } from '../templates/purchaseDocument';
import {
  financialDisposalViews,
  purchaseAcceptedMinor,
  purchaseContractMinor,
} from './mistPayables';
import { orderActualCost } from './mistOrderCost';

function createFixture() {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `p4-${++seq}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'buyer',
    actorName: '采购跟单',
    authority: {
      supplier: {
        'supplierCommitment.approvers.purchase.garment': { version: 1, userIds: ['leader'] },
        'supplierCommitment.approvers.purchase.fabric': { version: 1, userIds: ['leader'] },
      },
      orderReviewerIds: { fabric: ['leader'], garment: ['leader'] },
    },
  };
  let state: MistState = createMistState(ctx, 'empty');
  state.settings.companyProfile = {
    legalName: '南通经纬纺织有限公司',
    englishName: 'Nantong Jingwei Textile Co., Ltd.',
    address: '江苏省南通市示例路 88 号',
    englishAddress: 'No.88 Sample Rd, Nantong',
    phone: '0513-88888888',
    email: 'ops@example.test',
    taxId: '91320600MA00000001',
  };
  state.customers.push({
    id: 'cust-1',
    name: 'Nordic Loom',
    code: 'C-01',
    country: 'Sweden',
    city: 'Stockholm',
    industry: 'Apparel',
    owner: '采购跟单',
    grade: 'A',
    currency: 'USD',
    terms: 'TT 30',
    incoterm: 'FOB',
    categories: '成衣',
    creditLimit: 100000,
    since: '2026-01-01',
  });
  state.market.suppliers.push(
    {
      id: 'sup-trim',
      code: 'SUP-01',
      name: '青禾辅料厂',
      type: '辅料',
      country: '中国',
      address: '江苏吴江',
      capabilities: '纽扣洗唛',
      capacity: 1000000,
      capacityUnit: '粒',
      leadDays: 10,
      status: 'active',
      blockReason: '',
      contacts: [{ id: 'sc-1', name: '王经理', role: '销售', email: 'trim@example.test', phone: '13800000001', primary: true }],
      createdAt: ctx.now,
      updatedAt: ctx.now,
      fileIds: [],
      note: '',
    },
    {
      id: 'sup-trim-2',
      code: 'SUP-02',
      name: '明远钮扣厂',
      type: '辅料',
      country: '中国',
      address: '浙江嘉善',
      capabilities: '天然扣',
      capacity: 800000,
      capacityUnit: '粒',
      leadDays: 12,
      status: 'active',
      blockReason: '',
      contacts: [{ id: 'sc-2', name: '李经理', role: '销售', email: 'trim2@example.test', phone: '13800000002', primary: true }],
      createdAt: ctx.now,
      updatedAt: ctx.now,
      fileIds: [],
      note: '',
    },
  );
  state.fulfillment.warehouses.push({
    id: 'wh-1',
    code: 'WH-01',
    name: '南通辅料仓',
    address: '南通',
    active: true,
    createdAt: ctx.now,
    createdBy: '采购跟单',
  } as any);
  state.files.push({
    id: 'po-file',
    name: 'confirm.pdf',
    mimeType: 'application/pdf',
    size: 120,
    storageKey: 'test/confirm',
    createdAt: ctx.now,
  });

  const run = (command: MistCommand, override?: Partial<MistContext>) => {
    const res = applyMistCommand(state, command, { ...ctx, ...override });
    state = res.state;
    return res.result;
  };

  const orderId = run({
    type: 'order.create',
    payload: {
      type: 'garment',
      customerId: 'cust-1',
      season: 'AW26',
      currency: 'USD',
      due: '2026-12-20',
      ownerId: 'buyer',
      lines: [
        { name: '羊绒大衣', style: 'CT-101', img: 'coat', qty: 1000, unit: '件', price: 65, fulfillmentMode: 'trims_cmt', cmtIncludedItems: [] },
        { name: '精纺西装', style: 'CT-102', img: 'coat', qty: 500, unit: '件', price: 80, fulfillmentMode: 'trims_cmt', cmtIncludedItems: [] },
      ],
    },
  }).orderId!;

  run({
    type: 'order.governance.saveDraft',
    payload: {
      orderId,
      input: {
        kind: 'external',
        poNumber: 'PO-TRIM-4DEC',
        confirmationFileIds: ['po-file'],
        internalPurpose: '',
        receiver: '',
        paymentMethod: 'TT',
        depositPercent: 0,
        preShipmentPercent: 0,
        paymentNote: '见提单',
        incoterm: 'FOB',
        deliveryPlace: '上海',
      },
    },
  });
  run({ type: 'order.governance.submit', payload: { orderId } });
  run(
    { type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批准' } },
    { actorId: 'leader', actorName: '业务主管' },
  );

  // 月末汇率（USD -> CNY）供订单实际核算使用
  run({
    type: 'fxrate.period.save',
    payload: { month: '2026-10', currency: 'USD', rate: '7.2000', source: '测试中间价' },
  });

  return {
    get state() {
      return state;
    },
    ctx,
    orderId,
    lineIds: state.orderLines.map(l => l.id),
    run,
  };
}

describe('P0-1: 采购 3–4 位小数单价全链路贯通（保持销售侧 2 位小数红线）', () => {
  it('purchaseLineAmountMinor/purchaseLineAmount supports 3-4 decimals with exact BigInt half-up rounding and 100% identity on 2-decimal prices', async () => {
    // 3-4 位小数采购单价精确舍入
    expect(purchaseLineAmountMinor(1000, 0.085)).toBe(8500);
    expect(purchaseLineAmount(1000, 0.085)).toBe(85);
    expect(purchaseLineAmountMinor(1, 0.085)).toBe(9);
    expect(purchaseLineAmount(1, 0.085)).toBe(0.09);
    expect(purchaseLineAmountMinor(1, 0.0849)).toBe(8);
    expect(purchaseLineAmountMinor(1000, 3.455)).toBe(345500);
    expect(purchaseLineAmount(1000, 3.455)).toBe(3455);
    expect(purchaseLineAmountMinor(33.335, 0.0855)).toBe(285);
    expect(purchaseLineAmount(33.335, 0.0855)).toBe(2.85);
    expect(purchaseLineAmountMinor(1, 0.005)).toBe(1);
    expect(purchaseLineAmountMinor(1, 0.0049)).toBe(0);
    expect(purchaseLineAmountMinor(10000, 0.0001)).toBe(100);
    expect(purchaseLineAmountMinor(0, 0.085)).toBe(0);
    expect(purchaseLineAmountMinor(1000, 0)).toBe(0);

    // 对 2 位小数单价与既有 lineAmountMinor 100% 恒等
    const twoDecPairs: Array<[number, number]> = [
      [1.005, 1],
      [3.3333, 2.99],
      [33.335, 3],
      [0.0001, 100],
      [2.5555, 0.5],
      [3.2, 0],
      [999999999, 0.01],
    ];
    for (const [q, p] of twoDecPairs) {
      expect(purchaseLineAmountMinor(q, p)).toBe(lineAmountMinor(q, p));
      expect(purchaseLineAmount(q, p)).toBe(lineAmount(q, p));
    }

    // 非法输入严格拒收
    expect(() => purchaseLineAmountMinor(-1, 0.085)).toThrow(/数量最多支持四位小数/);
    expect(() => purchaseLineAmountMinor(1.00001, 0.085)).toThrow(/数量最多支持四位小数/);
    expect(() => purchaseLineAmountMinor(Number.NaN, 0.085)).toThrow(/数量最多支持四位小数/);
    expect(() => purchaseLineAmountMinor(100, -0.085)).toThrow(/采购单价须为最多四位小数的非负数/);
    expect(() => purchaseLineAmountMinor(100, 0.08555)).toThrow(/采购单价须为最多四位小数的非负数/);
    expect(() => purchaseLineAmountMinor(100, 1e-7)).toThrow(/采购单价须为最多四位小数的非负数/);
    expect(() => purchaseLineAmountMinor(100, Number.NaN)).toThrow(/采购单价须为最多四位小数的非负数/);
    expect(() => purchaseLineAmountMinor(100, Number.POSITIVE_INFINITY)).toThrow(/采购单价须为最多四位小数的非负数/);
    expect(() => purchaseLineAmountMinor(999999999, 999999999999.99)).toThrow(/条目金额超出支持范围/);
    // W84-Fix-A: 上下游统一上限 MAX_MONEY_MINOR_BIG（999,999,999,999.99 元）
    const { MAX_MONEY_MINOR_BIG, mistMoneyMinor } = await import('./mistWorkspacePure');
    expect(MAX_MONEY_MINOR_BIG).toBe(BigInt('99999999999999'));
    expect(mistMoneyMinor(999999999999.99)).toBe(99999999999999);
    expect(lineAmountMinor(1, 999999999999.99)).toBe(99999999999999);
    expect(purchaseLineAmountMinor(1, 999999999999.99)).toBe(99999999999999);
    expect(() => mistMoneyMinor('1000000000000')).toThrow(/金额/);
    expect(() => lineAmountMinor(2, 500000000000)).toThrow(/条目金额超出支持范围/);
    expect(() => purchaseLineAmountMinor(2, 500000000000)).toThrow(/条目金额超出支持范围/);
    expect(() => purchaseLineAmountMinor(10, 99999999999.9999)).toThrow(/条目金额超出支持范围/);

    // 排雷红线：销售侧 lineAmount / lineAmountMinor 绝不放宽，仍严格拒收 3–4 位小数单价
    expect(() => lineAmountMinor(1000, 0.085)).toThrow(/最多两位小数/);
    expect(() => lineAmount(1000, 3.455)).toThrow(/最多两位小数/);
    expect(() => lineAmount(1, 1.001)).toThrow(/最多两位小数/);
  });

  it('keeps sales order creation strictly rejecting 3-4 decimal sales unit prices', () => {
    const f = createFixture();
    expect(() =>
      f.run({
        type: 'order.create',
        payload: {
          type: 'garment',
          customerId: 'cust-1',
          season: 'AW26',
          currency: 'USD',
          due: '2026-12-20',
          ownerId: 'buyer',
          lines: [{ name: '非法三位小数销售单价', style: 'BAD-3', img: 'coat', qty: 100, unit: '件', price: 12.345 }],
        },
      }),
    ).toThrow(/最多两位小数/);
  });

  it('supports end-to-end 3-4 decimal trim/fabric purchase: RFQ award -> save/amend -> approval -> PO PDF -> receive/settlement/disposal/orderCost', () => {
    const f = createFixture();

    // 1. 询价登记 0.085 CNY/粒 纽扣报价并定标转采购草稿（不再 422 死锁）
    const rfqId = f.run({
      type: 'rfq.save',
      payload: {
        input: {
          orderId: f.orderId,
          lineId: f.lineIds[0],
          kind: 'material',
          materialKind: 'trims',
          description: '天然牛角扣 24L',
          quantity: 10000,
          unit: '粒',
          currency: 'CNY',
          due: '2026-11-15',
          destination: '南通辅料仓',
          deadline: '2026-10-25',
          supplierIds: ['sup-trim', 'sup-trim-2'],
          note: '防脱色',
        },
      },
    }).id!;

    const quoteId = f.run({
      type: 'rfq.quote',
      payload: {
        id: rfqId,
        supplierId: 'sup-trim',
        price: 0.085,
        currency: 'CNY',
        moq: 5000,
        promisedDue: '2026-11-15',
        terms: '月结30天',
        validUntil: '2026-11-30',
        note: '含税出厂价',
      },
    }).quoteId!;

    const awarded = f.run({
      type: 'rfq.award',
      payload: { id: rfqId, quoteId, reason: '独家指定辅料供应商，单价 0.085 合理' },
    });
    const poId = awarded.purchaseId!;
    expect(f.state.fulfillment.purchases.find(p => p.id === poId)?.price).toBe(0.085);

    // 2. 修订采购草稿为 4 位小数单价 0.0855 -> 送审 -> 审批详情核对 -> 批准 -> 发出 -> 确认
    f.run({
      type: 'fulfillment.procurement.save',
      payload: {
        id: poId,
        orderId: f.orderId,
        lineId: f.lineIds[0],
        kind: 'material',
        materialKind: 'trims',
        supplierId: 'sup-trim',
        supplier: '青禾辅料厂',
        description: '天然牛角扣 24L',
        quantity: 10000,
        unit: '粒',
        price: 0.0855,
        currency: 'CNY',
        due: '2026-11-15',
        terms: '月结30天',
        destination: '南通辅料仓',
        note: '防脱色',
        fileIds: [],
      },
    });
    f.run({ type: 'fulfillment.procurement.submit', payload: { id: poId } });
    const submitReview = getMistReviewTasks(f.state).find(r => r.id === `procurement:${poId}`)!;
    expect(submitReview.details.find(d => d.label === '金额')?.value).toContain('10000 × 0.0855 = 855.00 CNY');

    f.run(
      { type: 'fulfillment.procurement.decide', payload: { id: poId, decision: 'approved', note: '同意采购' } },
      { actorId: 'leader', actorName: '业务主管' },
    );
    f.run({
      type: 'fulfillment.procurement.send',
      payload: { id: poId, at: '2026-10-15T07:00:00Z', evidence: '微信发出 PO PDF', fileIds: [] },
    });
    f.run({
      type: 'fulfillment.procurement.confirm',
      payload: { id: poId, at: '2026-10-15T07:30:00Z', confirmedDue: '2026-11-15', evidence: '工厂回签', fileIds: [] },
    });

    // 3. 合同变更：10000 × 0.0855 = 855.00 → 12000 × 0.0825 = 990.00
    const amendId = f.run({
      type: 'fulfillment.procurement.amend',
      payload: {
        id: poId,
        quantity: 12000,
        price: 0.0825,
        due: '2026-11-15',
        reason: '加单享阶梯价',
        evidence: '工厂邮件确认',
        fileIds: [],
      },
    }).id!;
    const amendReview = getMistReviewTasks(f.state).find(r => r.id === `procurement-amendment:${amendId}`)!;
    expect(amendReview.details.find(d => d.label === '合同金额')?.value).toBe('855.00 → 990.00 CNY');

    f.run(
      { type: 'fulfillment.procurement.amend.decide', payload: { id: amendId, decision: 'approved', note: '批准调价加量' } },
      { actorId: 'leader', actorName: '业务主管' },
    );

    // 4. PO PDF 快照与 HTML 精显：单价印 0.0825（绝不四舍五入成 0.08），总额 990.00
    const snap = preparePurchaseDocumentSnapshot(f.state, { id: poId }, f.ctx);
    expect(snap.total).toBe('990.00');
    const html = renderPurchaseDocumentHtml(snap);
    expect(html).toContain('<td class="num">0.0825</td>');
    expect(html).toContain('<td class="num">990.00</td>');
    expect(html).not.toContain('<td class="num">0.08</td>');

    // 5. 应付、收货、三单匹配、结算、隔离料参考金额与订单成本核算全通
    const po = f.state.fulfillment.purchases.find(p => p.id === poId)!;
    expect(purchaseContractMinor(po)).toBe(99000);

    const recId = f.run({
      type: 'fulfillment.procurement.receive',
      payload: {
        id: poId,
        quantity: 4000,
        rejected: 0,
        destination: 'warehouse',
        warehouseId: 'wh-1',
        location: '南通辅料仓',
        date: '2026-10-15',
        evidence: '首批次点收 4000 粒',
        fileIds: [],
      },
    }).id!;
    expect(purchaseAcceptedMinor(f.state, po)).toBe(33000);

    const stId = f.run({
      type: 'payable.settlement.submit',
      payload: { purchaseId: poId, receiptIds: [recId], note: '首批次结算' },
    }).id!;
    expect(f.state.payables?.settlements?.find(s => s.id === stId)?.amount).toBe(330);

    // 隔离料处置参考金额（4 位小数单价不抛 422）
    const stock = f.state.fulfillment.stock.find(s => s.purchaseId === poId)!;
    f.state.fulfillment.stockMovements.push({
      id: 'mv-q1',
      stockId: stock.id,
      type: 'return',
      quantity: 0,
      quarantinedQuantity: 1000,
      date: '2026-10-15',
      actor: '质检员',
      evidence: '抽检色差',
      quarantineDisposition: {
        decision: 'returnSupplier',
        evidence: '退供应商',
        at: '2026-10-15T08:00:00Z',
        actor: '采购跟单',
        reportId: '',
      },
    } as any);
    const disposals = financialDisposalViews(f.state, new Set([poId]));
    expect(disposals).toHaveLength(1);
    expect(disposals[0].referenceAmount).toBe(82.5);

    // 订单实际核算（未到票按合同暂估 990.00 CNY）
    const cost = orderActualCost(f.state, f.orderId, 'period', '2026-10', '2026-10-15');
    expect(cost.purchases.some(line => line.key === `est:${poId}` && line.amount === 990)).toBe(true);
  });

  it('supports sourcing.purchase.transfer with 4-decimal new unit price without 422', () => {
    const f = createFixture();
    const poId = f.run({
      type: 'fulfillment.procurement.save',
      payload: {
        orderId: f.orderId,
        lineId: f.lineIds[0],
        kind: 'material',
        materialKind: 'trims',
        supplierId: 'sup-trim',
        supplier: '青禾辅料厂',
        description: '洗水标',
        quantity: 10000,
        unit: '粒',
        price: 0.085,
        currency: 'CNY',
        due: '2026-11-15',
        terms: '月结30天',
        destination: '南通辅料仓',
        note: '',
        fileIds: [],
      },
    }).id!;
    f.run({ type: 'fulfillment.procurement.submit', payload: { id: poId } });
    f.run(
      { type: 'fulfillment.procurement.decide', payload: { id: poId, decision: 'approved', note: '批准' } },
      { actorId: 'leader', actorName: '业务主管' },
    );
    const transferred = f.run({
      type: 'sourcing.purchase.transfer',
      payload: {
        purchaseId: poId,
        supplierId: 'sup-trim-2',
        price: 0.0875,
        currency: 'CNY',
        due: '2026-11-18',
        terms: '月结30天',
        reason: '原供应商产能不足，书面同意转单',
      },
    });
    const nextPo = f.state.fulfillment.purchases.find(p => p.id === transferred.purchaseId)!;
    expect(nextPo.price).toBe(0.0875);
    expect(purchaseContractMinor(nextPo)).toBe(87500);
  });

  it('supports consolidated batch PO with 3-4 decimal prices in saveBatch, review summary, and multi-line PO PDF', () => {
    const f = createFixture();
    const saved = f.run({
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'material',
        materialKind: 'trims',
        supplierId: 'sup-trim',
        supplier: '青禾辅料厂',
        currency: 'CNY',
        due: '2026-11-20',
        terms: '月结30天',
        destination: '南通辅料仓',
        note: '合单辅料',
        fileIds: [],
        items: [
          { orderId: f.orderId, lineId: f.lineIds[0], description: '主唛', quantity: 10000, unit: '粒', price: 0.085 },
          { orderId: f.orderId, lineId: f.lineIds[1], description: '洗水标', quantity: 5000, unit: '粒', price: 0.0325 },
        ],
      },
    });
    const primaryId = saved.id!;
    f.run({ type: 'fulfillment.procurement.submit', payload: { id: primaryId } });

    const review = getMistReviewTasks(f.state).find(r => r.id === `procurement:${primaryId}`)!;
    expect(review.details.find(d => d.label === '合并总金额')?.value).toBe('1,012.50 CNY');
    expect(review.details.find(d => d.label === '明细 1')?.value).toContain('0.085 = 850.00 CNY');
    expect(review.details.find(d => d.label === '明细 2')?.value).toContain('0.0325 = 162.50 CNY');

    f.run(
      { type: 'fulfillment.procurement.decide', payload: { id: primaryId, decision: 'approved', note: '批准合单' } },
      { actorId: 'leader', actorName: '业务主管' },
    );

    const snap = preparePurchaseDocumentSnapshot(f.state, { id: primaryId }, f.ctx);
    expect(snap.lines?.map(l => l.amount)).toEqual(['850.00', '162.50']);
    expect(snap.total).toBe('1012.50');

    const html = renderPurchaseDocumentHtml(snap);
    expect(html).toContain('<td class="num">0.085</td>');
    expect(html).toContain('<td class="num">0.0325</td>');
    expect(html).toContain('<td class="num">850.00</td>');
    expect(html).toContain('<td class="num">162.50</td>');
    expect(html).toContain('CNY 1,012.50');
    // 绝不把 0.085 印成 0.09 或把 0.0325 印成 0.03
    expect(html).not.toContain('<td class="num">0.09</td>');
    expect(html).not.toContain('<td class="num">0.03</td>');
  });
});
