import { describe, expect, it } from 'vitest';
import { MistCommandError } from './mistWorkspacePure';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { documentGenerationBlocker, prepareOrderDocumentSnapshot } from './mistDocumentGeneration';
import {
  applyDomesticTradeCommand,
  domesticInvoiceBadgeText,
  domesticInvoiceEligibleOrders,
  domesticInvoiceTaxSplit,
  domesticOrderContractRequiredFields,
  domesticShipmentDepartureRequirements,
  isDomesticOrder,
  isDomesticShipment,
  isDomesticVatInvoice,
  normalizeDomesticVatRate,
  orderTradeScope,
  shipmentTradeScopeConflict,
  type DomesticTradeCommand,
} from './mistDomesticTrade';
import { ACCOUNTS, monthlyVouchers } from './mistVoucherExport';
import { rebateCandidateBills } from './mistExportRebate';
import { rebateDeadlines } from './mistRebateDeadlines';
import { isDomesticShipmentPure } from './mistWorkspacePure';

function setupDomestic() {
  let n = 0;
  const ctx: MistContext = {
    id: () => `dom-${++n}`,
    now: '2026-10-17T04:00:00Z',
    actorName: '林舒',
    actorId: 'demo-finance',
  };
  let state = createMistState(ctx, 'empty');
  state.customers.push({
    id: 'cust-cn',
    name: '华东品牌服饰有限公司',
    code: 'CN-001',
    country: '中国',
    city: '上海',
    industry: '品牌女装',
    owner: '林舒',
    ownerId: 'demo-finance',
    grade: 'A',
    currency: 'CNY',
    terms: '月结30天',
    incoterm: '',
    categories: '成衣',
    creditLimit: 500000,
    since: '2026-01-01',
  });
  state.orders.push(
    {
      id: 'ord-dom',
      code: 'SO-G-2026-901',
      type: 'garment',
      tradeScope: 'domestic',
      customerId: 'cust-cn',
      customer: '华东品牌服饰有限公司',
      season: '26AW',
      lines: 1,
      qty: 100,
      amount: 113000,
      currency: 'CNY',
      due: '2026-11-30',
      progress: 0,
      state: '已生效',
      tone: 'ok',
      owner: '林舒',
      ownerId: 'demo-finance',
      img: 'coat',
      checklist: [],
      handoffAt: '2026-10-05T00:00:00Z',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-05T00:00:00Z',
      governance: {
        status: 'approved',
        effectiveVersion: 1,
        approvedAt: '2026-10-02T00:00:00Z',
        approvedBy: '审批主管',
        approvedSnapshot: {
          orderId: 'ord-dom',
          code: 'SO-G-2026-901',
          type: 'garment',
          customerId: 'cust-cn',
          customer: '华东品牌服饰有限公司',
          season: '26AW',
          currency: 'CNY',
          due: '2026-11-30',
          contract: {
            kind: 'external',
            poNumber: 'PO-CN-901',
            confirmationFileIds: [],
            internalPurpose: '',
            receiver: '',
            paymentMethod: 'OA',
            depositPercent: null,
            paymentNote: '验收后30天人民币转账',
            incoterm: '',
            deliveryPlace: '上海青浦仓',
          },
          lines: [{ id: 'line-dom', name: '双面呢大衣', style: 'CN-COAT-1', img: 'coat', qty: 100, unit: '件', price: 1130 }],
        },
        rounds: [],
        contract: {
          kind: 'external',
          poNumber: 'PO-CN-901',
          confirmationFileIds: [],
          internalPurpose: '',
          receiver: '',
          paymentMethod: 'OA',
          depositPercent: null,
          paymentNote: '验收后30天人民币转账',
          incoterm: '',
          deliveryPlace: '上海青浦仓',
        },
      },
    },
    {
      id: 'ord-exp',
      code: 'SO-G-2026-902',
      type: 'garment',
      customerId: 'cust-cn',
      customer: '华东品牌服饰有限公司',
      season: '26AW',
      lines: 1,
      qty: 100,
      amount: 10000,
      currency: 'USD',
      due: '2026-11-30',
      progress: 0,
      state: '已生效',
      tone: 'ok',
      owner: '林舒',
      ownerId: 'demo-finance',
      img: 'coat',
      checklist: [],
      handoffAt: '2026-10-05T00:00:00Z',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-05T00:00:00Z',
      governance: {
        status: 'approved',
        effectiveVersion: 1,
        rounds: [],
        contract: {
          kind: 'external',
          poNumber: 'PO-EXP-902',
          confirmationFileIds: [],
          internalPurpose: '',
          receiver: '',
          paymentMethod: 'TT',
          depositPercent: 30,
          paymentNote: '30% 定金 + 70% 见提单',
          incoterm: 'FOB',
          deliveryPlace: '上海港',
        },
      },
    },
  );
  state.orderLines.push(
    { id: 'line-dom', orderId: 'ord-dom', name: '双面呢大衣', style: 'CN-COAT-1', img: 'coat', qty: 100, unit: '件', price: 1130, made: 100, qc: 100 },
    { id: 'line-exp', orderId: 'ord-exp', name: '出口大衣', style: 'EXP-COAT-1', img: 'coat', qty: 100, unit: '件', price: 100, made: 100, qc: 100 },
  );
  state.fulfillment.shipments.push({
    id: 'shp-dom',
    code: 'SHP-DOM-001',
    customerId: 'cust-cn',
    customer: '华东品牌服饰有限公司',
    domain: 'garment',
    consignee: '华东品牌服饰青浦仓',
    mode: 'sea',
    portOfLoading: '苏州仓',
    portOfDischarge: '上海青浦仓',
    incoterm: '',
    plannedDate: '2026-10-15',
    booking: '',
    lines: [{ lineId: 'line-dom', orderId: 'ord-dom', quantity: 100, factoryConfirmedAt: '2026-10-12' }],
    note: '国内物流直发',
    fileIds: [],
    state: 'departed',
    departedAt: '2026-10-15T04:00:00Z',
    requestedBy: '林舒',
    requesterId: 'demo-finance',
    createdAt: '2026-10-12T04:00:00Z',
  });
  const run = (command: MistCommand, overrideCtx: MistContext = ctx) => {
    const out = applyMistCommand(state, command, overrideCtx);
    state = out.state;
    return out.result;
  };
  return { get state(): MistState { return state; }, run, ctx };
}

describe('纯内销 / 国内贸易轻路径', () => {
  it('贸易范围判定兼容存量缺省出口，准确拦截出口与内销混装，并给出内销豁免规则', () => {
    const f = setupDomestic();
    const domOrder = f.state.orders.find(o => o.id === 'ord-dom')!;
    const expOrder = f.state.orders.find(o => o.id === 'ord-exp')!;
    const domShipment = f.state.fulfillment.shipments[0];

    expect(orderTradeScope(undefined)).toBe('export');
    expect(orderTradeScope(expOrder)).toBe('export');
    expect(isDomesticOrder(expOrder)).toBe(false);
    expect(orderTradeScope(domOrder)).toBe('domestic');
    expect(isDomesticOrder(domOrder)).toBe(true);

    expect(isDomesticShipment(f.state, domShipment)).toBe(true);
    expect(isDomesticShipment(f.state, { lines: [{ orderId: 'ord-exp' }] })).toBe(false);
    expect(isDomesticShipment(f.state, { tradeScope: 'domestic', lines: [] })).toBe(true);
    expect(isDomesticShipment(f.state, { tradeScope: 'export', lines: [{ orderId: 'ord-dom' }] })).toBe(false);

    // 混装拦截
    expect(shipmentTradeScopeConflict(f.state, ['ord-dom'])).toBeNull();
    expect(shipmentTradeScopeConflict(f.state, ['ord-exp'])).toBeNull();
    expect(shipmentTradeScopeConflict(f.state, ['ord-dom', 'ord-exp'])).toContain('不能将出口订单与纯内销订单混装');

    // 内销轻路径豁免（无需海关清关与出口 CI/PL；合同不强制国际贸易术语）
    expect(domesticShipmentDepartureRequirements(f.state, domShipment)).toEqual({
      requiresCustomsClearance: false,
      requiresExportCiPl: false,
    });
    expect(domesticShipmentDepartureRequirements(f.state, { lines: [{ orderId: 'ord-exp' }] })).toEqual({
      requiresCustomsClearance: true,
      requiresExportCiPl: true,
    });
    expect(domesticOrderContractRequiredFields('domestic', 'external')).not.toContain('incoterm');
    expect(domesticOrderContractRequiredFields('export', 'external')).toContain('incoterm');
    expect(domesticInvoiceEligibleOrders(f.state).map(o => o.id)).toEqual(['ord-dom']);
  });

  it.each([
    [11300000, 13, 10000000, 1300000],
    [10000, 13, 8850, 1150],
    [10900, 9, 10000, 900],
    [10600, 6, 10000, 600],
    [10300, 3, 10000, 300],
    [10000, 0, 10000, 0],
    [1, 13, 1, 0],
    [10001, 13, 8850, 1151],
  ])('domesticInvoiceTaxSplit(%i分, %i%%) 精确拆分且严格守恒 net + tax === gross', (grossMinor, rate, expectedNet, expectedTax) => {
    const split = domesticInvoiceTaxSplit(grossMinor, rate);
    expect(split.netMinor).toBe(expectedNet);
    expect(split.taxMinor).toBe(expectedTax);
    expect(split.netMinor + split.taxMinor).toBe(grossMinor);
  });

  it('国内含税发票开具 → 财务确认应收 → 登记人民币到账 → 核销闭环，并导出 1122 / 6001 / 2221.01.02 借贷平衡凭证', () => {
    const f = setupDomestic();
    expect(mistCommandPermission({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 113000, vatRate: 13, due: '2026-11-30' },
    })).toBe('invoices:write');

    // 出口订单不允许走国内含税开票
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-exp', amount: 1000, vatRate: 13, due: '2026-11-30' },
    })).toThrow(/仅纯内销订单/);

    // 开具第一张 13% 含税国内发票（不要求 CI/PL 或报关放行）
    const res = f.run({
      type: 'finance.domesticInvoice.issue',
      payload: {
        orderId: 'ord-dom',
        shipmentId: 'shp-dom',
        amount: 56500,
        vatRate: 13,
        due: '2026-11-30',
        issuedAt: '2026-10-16',
        vatInvoiceNo: '3100261130-001',
        note: '第一批国内发货结算',
      },
    });
    const inv1 = f.state.invoices.find(i => i.id === res.invoiceId)!;
    expect(inv1).toMatchObject({
      invoiceKind: 'domestic_vat',
      currency: 'CNY',
      amount: 56500,
      vatRate: 13,
      taxAmount: 6500,
      vatInvoiceNo: '3100261130-001',
      domesticShipmentId: 'shp-dom',
      financeStatus: 'pending',
      open: 0,
    });
    expect(isDomesticVatInvoice(inv1)).toBe(true);
    expect(domesticInvoiceBadgeText(inv1)).toBe('国内发票（含税 13%）');

    // 待财务确认阶段不出凭证
    expect(monthlyVouchers(f.state, '2026-10').filter(v => v.source === inv1.code)).toEqual([]);

    // 财务确认应收
    f.run({ type: 'finance.receivable.confirm', payload: { invoiceId: inv1.id, note: '已核对数电发票' } });
    expect(f.state.invoices.find(i => i.id === inv1.id)).toMatchObject({ financeStatus: 'confirmed', open: 56500 });

    // 验证凭证导出：借 1122 56500 / 贷 6001 50000 + 贷 2221.01.02 6500，借贷严格平衡
    const vouchers1 = monthlyVouchers(f.state, '2026-10').filter(v => v.source === inv1.code);
    expect(vouchers1.map(v => [v.account, v.debit, v.credit])).toEqual([
      [ACCOUNTS.receivable[0], 56500, null],
      [ACCOUNTS.revenue[0], null, 50000],
      [ACCOUNTS.outputVat[0], null, 6500],
    ]);
    const dr1 = vouchers1.reduce((s, v) => s + Math.round((v.debit || 0) * 100), 0);
    const cr1 = vouchers1.reduce((s, v) => s + Math.round((v.credit || 0) * 100), 0);
    expect(dr1).toBe(cr1);

    // 开具第二张 0% 税率国内发票（检验税额为 0 时全额贷 6001，不生成 2221.01.02）
    const res0 = f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 56500, vatRate: 0, due: '2026-11-30', issuedAt: '2026-10-16' },
    });
    const inv0 = f.state.invoices.find(i => i.id === res0.invoiceId)!;
    f.run({ type: 'finance.receivable.confirm', payload: { invoiceId: inv0.id } });
    const vouchers0 = monthlyVouchers(f.state, '2026-10').filter(v => v.source === inv0.code);
    expect(vouchers0.map(v => [v.account, v.debit, v.credit])).toEqual([
      [ACCOUNTS.receivable[0], 56500, null],
      [ACCOUNTS.revenue[0], null, 56500],
    ]);

    // 超过订单剩余额度开票被拦截
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 1, vatRate: 13, due: '2026-11-30' },
    })).toThrow(/超过订单尚未开票金额/);

    // 登记到账并核销第一张国内发票
    f.run({
      type: 'finance.importReceipts',
      payload: { receipts: [{ date: '2026-10-17', payer: '华东品牌服饰有限公司', amount: 56500, currency: 'CNY', ref: 'CN-BANK-001' }] },
    });
    const receipt = f.state.receipts[0];
    f.run({ type: 'finance.reconcile', payload: { receiptId: receipt.id, invoiceId: inv1.id } });
    expect(f.state.invoices.find(i => i.id === inv1.id)!.open).toBe(0);
    expect(f.state.receipts[0].remaining).toBe(0);
  });

  it('待财务确认的国内发票可由财务驳回作废，释放订单开票额度', () => {
    const f = setupDomestic();
    const res = f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 113000, vatRate: 13, due: '2026-11-30' },
    });
    f.run({ type: 'finance.receivable.reject', payload: { invoiceId: res.invoiceId!, reason: '税率填错，请改开 9%' } });
    const rejected = f.state.invoices.find(i => i.id === res.invoiceId)!;
    expect(rejected.financeStatus).toBe('rejected');
    expect(rejected.voidedAt).toBeTruthy();

    // 释放额度后可重新开具 9% 国内发票
    const res2 = f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 113000, vatRate: 9, due: '2026-11-30' },
    });
    expect(f.state.invoices.find(i => i.id === res2.invoiceId)!.vatRate).toBe(9);
  });

  it('内销发运自动排除出退税候选专票、退税申报与退税期限待办清单', () => {
    const f = setupDomestic();
    const domCustoms = {
      id: 'cus-dom',
      code: 'DEC-DOM-001',
      shipmentId: 'shp-dom',
      status: 'cleared' as const,
      declarationNo: 'DOM-DEC-001',
      broker: '',
      hsCode: '6203.31',
      origin: 'CN',
      tradeMode: '',
      declaredAt: '2026-10-14',
      clearedAt: '2026-10-15',
      evidence: 'test',
      fileIds: [],
      note: '',
    };
    f.state.fulfillment.customs.push(domCustoms);
    f.state.files.push({ id: 'vat-dom', name: 'vat.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'test/vat', createdAt: f.ctx.now });
    f.state.fulfillment.purchases.push({
      id: 'po-dom',
      code: 'PC-DOM-1',
      orderId: 'ord-dom',
      lineId: 'line-dom',
      kind: 'finished',
      supplierId: 'sup-1',
      supplier: '工厂甲',
      description: '成衣',
      quantity: 100,
      unit: '件',
      price: 500,
      currency: 'CNY',
      due: '2026-10-10',
      terms: '月结',
      destination: '仓',
      note: '',
      fileIds: [],
      state: 'approved',
      requesterId: 'demo-finance',
      createdBy: '林舒',
      createdAt: f.ctx.now,
      reviewerIds: [],
      configVersions: {},
      received: 100,
    });
    f.state.payables!.bills.push({
      id: 'bill-dom',
      code: 'AP-DOM-1',
      supplierId: 'sup-1',
      supplier: '工厂甲',
      invoiceNo: '99887766',
      invoiceDate: '2026-10-10',
      currency: 'CNY',
      amount: 56500,
      taxAmount: 6500,
      taxRate: '13%',
      invoiceType: 'vat-special',
      lines: [{ purchaseId: 'po-dom', purchaseCode: 'PC-DOM-1', kind: 'finished', amount: 56500 }],
      terms: [],
      due: '2026-11-10',
      dueBasis: '月结',
      fileIds: ['vat-dom'],
      note: '',
      state: 'open',
      registeredAt: f.ctx.now,
      registeredBy: '林舒',
    });

    expect(rebateCandidateBills(f.state, domCustoms)).toEqual([]);
    expect(rebateDeadlines(f.state, '2026-10-17')).toEqual([]);
    expect(() => f.run({
      type: 'rebate.claim.file',
      payload: { customsId: domCustoms.id, billIds: ['bill-dom'], filedAt: '2026-10-16', batchRef: 'DOM-TRY' },
    })).toThrow(/纯内销发运不适用出口退税/);
  });

  it('supports domestic order creation without incoterm, domestic shipment without ports/CI/PL/customs, and rejects export+domestic mix or customs', () => {
    const f = setupDomestic();
    f.state.files.push({ id: 'po-cn', name: 'cn-po.pdf', mime: 'application/pdf', size: 1200, uploadedAt: f.ctx.now, uploadedBy: '林舒', url: '/files/po-cn' });
    const created = f.run({
      type: 'order.create',
      payload: {
        type: 'fabric',
        tradeScope: 'domestic',
        customerId: 'cust-cn',
        season: '2026FW',
        currency: 'CNY',
        due: '2026-11-30',
        ownerId: 'demo-finance',
        governance: {
          kind: 'external',
          poNumber: 'CN-PO-2026-01',
          confirmationFileIds: ['po-cn'],
          internalPurpose: '',
          receiver: '',
          paymentMethod: 'OA',
          depositPercent: 0,
          paymentNote: '月结30天',
          incoterm: '',
          deliveryPlace: '上海总仓',
        },
        lines: [{ name: '双面羊绒面料', style: 'CN-FAB-201', img: 'fabric', qty: 200, unit: '米', price: 120, sampleGate: { pilotRequired: false, headRequired: false, note: '内销翻单' } }],
      },
    });
    const orderId = String(created.orderId);
    const createdOrder = f.state.orders.find(o => o.id === orderId)!;
    expect(createdOrder.tradeScope).toBe('domestic');
    expect(isDomesticOrder(createdOrder)).toBe(true);

    // Domestic order submits approval cleanly without international incoterm.
    f.ctx.authority = { orderReviewerIds: { garment: ['mgr-1'], fabric: ['mgr-1'] } };
    expect(() => f.run({ type: 'order.governance.submit', payload: { orderId } })).not.toThrow();
    f.run({ type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批准内销订单' } }, { ...f.ctx, actorId: 'mgr-1', actorName: '周敏' });

    // Prepare approved finished purchase + direct receipt (no production branch needed for direct fabric supply) & shipping terms.
    const lineId = f.state.orderLines.find(l => l.orderId === orderId)!.id;
    f.state.fulfillment.shippingTerms.push({ orderId, consignee: '华东品牌上海仓', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-15', evidence: '内销送货约定' });
    f.state.orders.find(o => o.id === orderId)!.handoffAt = '2026-10-15T02:00:00Z';
    f.state.fulfillment.purchases.push({ id: 'po-cn-1', code: 'CG-F-2610-001', orderId, lineId, kind: 'material', materialKind: 'fabric', supplierId: 'sup-1', supplier: '华鹿面料厂', description: '双面羊绒面料', quantity: 200, unit: '米', price: 80, currency: 'CNY', due: '2026-10-15', terms: '月结', destination: 'warehouse', note: '', fileIds: [], state: 'approved', requesterId: 'demo-finance', createdBy: '林舒', createdAt: '2026-10-10T00:00:00Z', reviewerIds: [], configVersions: {}, received: 200 } as any);
    f.state.fulfillment.receipts.push({ id: 'rec-cn-1', purchaseId: 'po-cn-1', orderId, lineId, quantity: 200, unit: '米', destination: 'warehouse', receivedAt: '2026-10-15', actor: '林舒', at: '2026-10-15T00:00:00Z', note: '' } as any);
    f.state.fulfillment.stock.push({ id: 'stk-cn-1', orderId, lineId, purchaseId: 'po-cn-1', receiptId: 'rec-cn-1', domain: 'fabric', name: '双面羊绒面料', batchNumber: 'LOT-CN-1', unit: '米', quantity: 200, onHand: 200, available: 200, reserved: 0, locked: 0, location: 'A01', warehouseId: 'wh-1' } as any);

    // Domestic shipment saves cleanly without ports/incoterm.
    const saved = f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        consignee: '华东品牌上海仓',
        mode: 'sea',
        portOfLoading: '',
        portOfDischarge: '',
        incoterm: '',
        plannedDate: '2026-10-18',
        booking: 'SF1234567890',
        note: '顺丰直发',
        fileIds: [],
        lines: [{ orderId, lineId, quantity: 200, factoryConfirmedAt: '2026-10-15' }],
      },
    });
    const shipmentId = String(saved.id);
    const shp = f.state.fulfillment.shipments.find(s => s.id === shipmentId)!;
    expect(shp.tradeScope).toBe('domestic');
    expect(isDomesticShipment(f.state, shp)).toBe(true);

    // Domestic shipment cannot create customs declaration.
    expect(() => f.run({
      type: 'fulfillment.customs.save',
      payload: { shipmentId, status: 'draft', channel: 'general', declarationNo: '', broker: '', hsCode: '', origin: '', tradeMode: '', declaredAt: '', clearedAt: '', evidence: '', fileIds: [], note: '' },
    })).toThrow(/纯内销发运无需报关/);

    // Packing + ready + depart works without CI/PL, documentsSentAt, or customs clearance!
    f.state.fulfillment.packing.push({ id: 'pkg-cn-1', shipmentId, lineId, carton: 'R01-04', quantity: 200, netWeight: 60, grossWeight: 62, volume: 0.4, assortment: [] });
    expect(() => f.run({ type: 'fulfillment.shipments.ready', payload: { id: shipmentId } })).not.toThrow();
    expect(() => f.run({ type: 'fulfillment.shipments.depart', payload: { id: shipmentId, at: '2026-10-16T08:00:00Z', evidence: '顺丰揽收', fileIds: [] } })).not.toThrow();
    expect(f.state.fulfillment.shipments.find(s => s.id === shipmentId)?.state).toBe('departed');
  });

  it('纯内销订单合法溢装（overPercent: 5）实发 1040 米支持开票 117,520 CNY，超实发量与无溢装发运均严格拦截', () => {
    const f = setupDomestic();
    const order = f.state.orders.find(o => o.id === 'ord-dom')!;
    const line = f.state.orderLines.find(l => l.id === 'line-dom')!;
    // 1000 米 × 113 CNY = 113,000 CNY，约定溢装 +5%（上限 1050 米 = 118,650 CNY）
    order.qty = 1000;
    order.amount = 113000;
    order.governance!.contract.overPercent = 5;
    order.governance!.contract.shortPercent = 5;
    line.qty = 1000;
    line.unit = '米';
    line.price = 113;
    order.governance!.approvedSnapshot!.contract.overPercent = 5;
    order.governance!.approvedSnapshot!.contract.shortPercent = 5;
    order.governance!.approvedSnapshot!.lines[0] = {
      ...order.governance!.approvedSnapshot!.lines[0]!,
      qty: 1000,
      unit: '米',
      price: 113,
    };
    // 清空默认发运，先验证“无溢装发运事实时仍严格等于 100% 原合同额”
    f.state.fulfillment.shipments = [];

    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 113000.01, vatRate: 13, due: '2026-11-30' },
    })).toThrow(/超过订单尚未开票金额/);

    // 已取消的溢装发运不抬高开票上限
    f.state.fulfillment.shipments.push({
      id: 'shp-dom-cancel', code: 'SHP-DOM-C', customerId: 'cust-cn', customer: '华东品牌服饰有限公司',
      domain: 'fabric', tradeScope: 'domestic', consignee: '上海青浦仓', mode: 'sea',
      portOfLoading: '', portOfDischarge: '', incoterm: '', plannedDate: '2026-10-14', booking: '',
      lines: [{ lineId: 'line-dom', orderId: 'ord-dom', quantity: 1040, factoryConfirmedAt: '2026-10-12' }],
      note: '', fileIds: [], state: 'cancelled', requestedBy: '林舒', requesterId: 'demo-finance', createdAt: '2026-10-12T04:00:00Z',
    });
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 113000.01, vatRate: 13, due: '2026-11-30' },
    })).toThrow(/超过订单尚未开票金额/);

    // 实发离港 1040 米（在 1050 米合法溢装上限内）：可合法开票 117,520 CNY（1040 × 113），超 1040 米仍拦截
    f.state.fulfillment.shipments.push({
      id: 'shp-dom-over', code: 'SHP-DOM-OVER', customerId: 'cust-cn', customer: '华东品牌服饰有限公司',
      domain: 'fabric', tradeScope: 'domestic', consignee: '上海青浦仓', mode: 'sea',
      portOfLoading: '', portOfDischarge: '', incoterm: '', plannedDate: '2026-10-15', booking: '',
      lines: [{ lineId: 'line-dom', orderId: 'ord-dom', quantity: 1040, factoryConfirmedAt: '2026-10-12' }],
      note: '实发合法溢装 1040 米', fileIds: [], state: 'departed', departedAt: '2026-10-15T04:00:00Z',
      requestedBy: '林舒', requesterId: 'demo-finance', createdAt: '2026-10-12T04:00:00Z',
    });

    // 超出实发 1040 米（即使在 1050 米溢装上限内）也必须拦截
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', shipmentId: 'shp-dom-over', amount: 117520.01, vatRate: 13, due: '2026-11-30' },
    })).toThrow(/超过订单尚未开票金额/);

    // 精确按实发 1040 米开票 117,520 CNY 成功，并可确认应收 + 全额收款核销
    const issued = f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', shipmentId: 'shp-dom-over', amount: 117520, vatRate: 13, due: '2026-11-30', issuedAt: '2026-10-16' },
    });
    const inv = f.state.invoices.find(i => i.id === issued.invoiceId)!;
    expect(inv).toMatchObject({ amount: 117520, vatRate: 13, taxAmount: 13520, invoiceKind: 'domestic_vat' });

    // 开满 117,520 后再开 0.01 拦截
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 0.01, vatRate: 13, due: '2026-11-30' },
    })).toThrow(/超过订单尚未开票金额/);

    f.run({ type: 'finance.receivable.confirm', payload: { invoiceId: inv.id } });
    f.run({
      type: 'finance.importReceipts',
      payload: { receipts: [{ date: '2026-10-17', payer: '华东品牌服饰有限公司', amount: 117520, currency: 'CNY', ref: 'CN-OVER-001' }] },
    });
    f.run({ type: 'finance.reconcile', payload: { receiptId: f.state.receipts[0]!.id, invoiceId: inv.id } });
    expect(f.state.invoices.find(i => i.id === inv.id)!.open).toBe(0);

    // 即使存在超出溢装上限 1050 米的异常发运（1060 米），开票上限仍严格封顶于 lineShipLimit (1050 × 113 = 118,650)
    f.state.fulfillment.shipments.push({
      id: 'shp-dom-excess', code: 'SHP-DOM-EXCESS', customerId: 'cust-cn', customer: '华东品牌服饰有限公司',
      domain: 'fabric', tradeScope: 'domestic', consignee: '上海青浦仓', mode: 'sea',
      portOfLoading: '', portOfDischarge: '', incoterm: '', plannedDate: '2026-10-16', booking: '',
      lines: [{ lineId: 'line-dom', orderId: 'ord-dom', quantity: 20, factoryConfirmedAt: '2026-10-15' }],
      note: '', fileIds: [], state: 'departed', departedAt: '2026-10-16T04:00:00Z',
      requestedBy: '林舒', requesterId: 'demo-finance', createdAt: '2026-10-15T04:00:00Z',
    });
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 1130.01, vatRate: 13, due: '2026-11-30' },
    })).toThrow(/超过订单尚未开票金额/);
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 1130, vatRate: 13, due: '2026-11-30' },
    })).not.toThrow();
  });

  it('P2-11: 拒绝同一工作空间内重复的有效税务发票号（驳回/作废后可复用），并将 -0 税率归一化为 0', () => {
    expect(Object.is(normalizeDomesticVatRate(-0), 0)).toBe(true);
    expect(Object.is(normalizeDomesticVatRate(0), 0)).toBe(true);

    const f = setupDomestic();
    const first = f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 20000, vatRate: 13, due: '2026-11-30', vatInvoiceNo: '310026-dup-a' },
    });
    const firstCode = f.state.invoices.find(i => i.id === first.invoiceId!)!.code;

    // 同号（忽略大小写与首尾空白）重复开具被 CONFLICT 拦阻，且不回显原发票号
    let dupError: unknown;
    try {
      f.run({
        type: 'finance.domesticInvoice.issue',
        payload: { orderId: 'ord-dom', amount: 10000, vatRate: 13, due: '2026-11-30', vatInvoiceNo: '  310026-DUP-A  ' },
      });
    } catch (err) {
      dupError = err;
    }
    expect(dupError).toBeInstanceOf(MistCommandError);
    expect((dupError as MistCommandError).message).toBe('该税务发票号已被其他有效发票使用');
    expect((dupError as MistCommandError).message).not.toContain(firstCode);

    // 驳回作废原发票后，同一税务发票号允许重新开具
    f.run({ type: 'finance.receivable.reject', payload: { invoiceId: first.invoiceId!, reason: '开票信息有误重开' } });
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 20000, vatRate: 13, due: '2026-11-30', vatInvoiceNo: '310026-dup-a' },
    })).not.toThrow();

    // W160: 到期日不能早于开票日期，且 issuedById 对 actorId 执行 trim
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 1000, vatRate: 13, issuedAt: '2026-10-16', due: '2026-10-15' },
    })).toThrow('到期日不能早于开票日期');
    const trimmed = f.run(
      { type: 'finance.domesticInvoice.issue', payload: { orderId: 'ord-dom', amount: 1000, vatRate: 13, issuedAt: '2026-10-16', due: '2026-10-16' } },
      { ...f.ctx, actorId: '  demo-finance  ' },
    );
    expect(f.state.invoices.find(i => i.id === trimmed.invoiceId!)?.issuedById).toBe('demo-finance');
  });

  it('W80-Fix-A B1/B3/B4/B5/B6/B7/B9: enforces domestic guards across documents, orders, shipping terms, shipments.sent, shipping plans, and dispatch wording', () => {
    const f = setupDomestic();
    f.state.settings.companyProfile = { legalName: '竹语服饰', englishName: 'Bamboo Apparel', address: '上海', englishAddress: 'Shanghai', phone: '', email: '', taxId: 'TAX-1', customsCode: 'CUS-1', bankName: 'Bank', bankAccount: '123', swift: 'SWIFT', defaultCurrency: 'CNY' };
    f.state.files.push({ id: 'po-dom-b', name: 'po.pdf', mime: 'application/pdf', size: 100, uploadedAt: f.ctx.now, uploadedBy: '林舒', url: '/files/po-dom-b' });
    f.ctx.authority = { orderReviewerIds: { garment: ['mgr-1'], fabric: ['mgr-1'] } };

    // B5: domestic order creation requires CNY
    expect(() => f.run({
      type: 'order.create',
      payload: {
        type: 'garment', tradeScope: 'domestic', customerId: 'cust-cn', season: '26AW', currency: 'USD', due: '2026-11-30', ownerId: 'demo-finance',
        governance: { kind: 'external', poNumber: 'PO-USD-DOM', confirmationFileIds: ['po-dom-b'], internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null, paymentNote: '月结', incoterm: '', deliveryPlace: '上海仓' },
        lines: [{ fulfillmentMode: 'full_package', cmtIncludedItems: [], name: '内销大衣', style: 'CN-USD-1', img: 'coat', qty: 10, unit: '件', price: 100 }],
      },
    })).toThrow(/纯内销订单币种须为人民币（CNY）/);

    // Valid domestic order creation
    const domOrderId = String(f.run({
      type: 'order.create',
      payload: {
        type: 'fabric', tradeScope: 'domestic', customerId: 'cust-cn', season: '26AW', currency: 'CNY', due: '2026-11-30', ownerId: 'demo-finance',
        governance: { kind: 'external', poNumber: 'PO-CN-B80', confirmationFileIds: ['po-dom-b'], internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: 0, paymentNote: '月结30天', incoterm: '', deliveryPlace: '上海青浦仓' },
        lines: [{ name: '精纺呢料', style: 'CN-FAB-80', img: 'fabric', qty: 100, unit: '米', price: 100, sampleGate: { pioneerRequired: false } }],
      },
    }).orderId);

    // B4: domestic order cannot switch governance.contract.kind to 'internal'
    expect(() => f.run({
      type: 'order.governance.saveDraft',
      payload: {
        orderId: domOrderId,
        input: { kind: 'internal', poNumber: '', confirmationFileIds: [], internalPurpose: '测试内部', receiver: '内部团队', paymentMethod: 'OTHER', depositPercent: 0, paymentNote: '内部交接', incoterm: '内部交接', deliveryPlace: '' },
      },
    })).toThrow(/纯内销订单不能更改为内部用途/);

    // Approve domestic order
    f.run({ type: 'order.governance.submit', payload: { orderId: domOrderId } });
    f.run({ type: 'order.governance.decide', payload: { id: domOrderId, decision: 'approved', note: '批准' } }, { ...f.ctx, actorId: 'mgr-1', actorName: '周敏' });

    // B1: domestic order cannot generate export PI / SC
    expect(() => prepareOrderDocumentSnapshot(f.state, { orderId: domOrderId, kind: 'PI' }, f.ctx)).toThrow(/纯内销订单不生成外贸 PI\/SC/);
    expect(() => prepareOrderDocumentSnapshot(f.state, { orderId: domOrderId, kind: 'SC' }, f.ctx)).toThrow(/纯内销订单不生成外贸 PI\/SC/);

    // B6: domestic sourceTerms accepts 'domestic' and 'land' without forcing sea/air
    f.run({
      type: 'fulfillment.shipments.sourceTerms',
      payload: { orderId: domOrderId, consignee: '上海青浦仓', partialAllowed: true, mode: 'land', confirmedAt: '2026-10-15', evidence: '国内合同汽运直发' },
    });
    expect(f.state.fulfillment.shippingTerms.find(t => t.orderId === domOrderId)?.mode).toBe('land');

    // Prepare stock for domestic shipment
    const lineId = f.state.orderLines.find(l => l.orderId === domOrderId)!.id;
    f.state.orders.find(o => o.id === domOrderId)!.handoffAt = '2026-10-15T02:00:00Z';
    f.state.fulfillment.purchases.push({ id: 'po-b80', code: 'CG-B80', orderId: domOrderId, lineId, kind: 'material', materialKind: 'fabric', supplierId: 'sup-1', supplier: '华鹿面料厂', description: '精纺呢料', quantity: 100, unit: '米', price: 60, currency: 'CNY', due: '2026-10-15', terms: '月结', destination: 'warehouse', note: '', fileIds: [], state: 'approved', requesterId: 'demo-finance', createdBy: '林舒', createdAt: '2026-10-10T00:00:00Z', reviewerIds: [], configVersions: {}, received: 100 } as any);
    f.state.fulfillment.receipts.push({ id: 'rec-b80', purchaseId: 'po-b80', orderId: domOrderId, lineId, quantity: 100, unit: '米', destination: 'warehouse', receivedAt: '2026-10-15', actor: '林舒', at: '2026-10-15T00:00:00Z', note: '' } as any);
    f.state.fulfillment.stock.push({ id: 'stk-b80', orderId: domOrderId, lineId, purchaseId: 'po-b80', receiptId: 'rec-b80', domain: 'fabric', name: '精纺呢料', batchNumber: 'LOT-B80', unit: '米', quantity: 100, onHand: 100, available: 100, reserved: 0, locked: 0, location: 'A01', warehouseId: 'wh-1' } as any);

    // Save domestic shipment with mode omitted -> inherits 'land' from shippingTerms
    const shipmentId = String(f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        consignee: '上海青浦仓', mode: '', portOfLoading: '', portOfDischarge: '', incoterm: '',
        plannedDate: '2026-10-18', booking: 'SF-B80', note: '汽运', fileIds: [],
        lines: [{ orderId: domOrderId, lineId, quantity: 100, factoryConfirmedAt: '2026-10-15' }],
      },
    }).id);
    const shp = f.state.fulfillment.shipments.find(s => s.id === shipmentId)!;
    expect(shp.mode).toBe('land');

    // B1: block documentGenerationBlocker, fulfillment.documents.save & issue for domestic shipments
    expect(documentGenerationBlocker(f.state, shp, 'CI', domOrderId)).toContain('纯内销发运不生成出口单据');
    expect(documentGenerationBlocker(f.state, shp, 'PL')).toContain('纯内销发运不生成出口单据');
    expect(documentGenerationBlocker(f.state, shp, 'CD')).toContain('纯内销发运不生成出口单据');
    expect(() => f.run({
      type: 'fulfillment.documents.save',
      payload: { shipmentId, orderId: domOrderId, type: 'CI', number: 'CI-DOM-1', title: '商业发票', dueDate: '2026-11-30', content: '不应允许', fileIds: ['po-dom-b'] },
    })).toThrow(/纯内销发运无需登记出口单据/);

    // Direct tampered draft document cannot be issued either
    f.state.fulfillment.documents.push({ id: 'doc-dom-tampered', shipmentId, orderId: domOrderId, type: 'CI', number: 'CI-TAMP', version: 1, title: 'CI', dueDate: '2026-11-30', content: 'tampered', fileIds: ['po-dom-b'], status: 'draft', createdAt: f.ctx.now, actor: '林舒' });
    expect(() => f.run({ type: 'fulfillment.documents.issue', payload: { id: 'doc-dom-tampered' } })).toThrow(/纯内销发运不签发出口单据/);

    // B9: domestic arrive/deliver error wording
    expect(() => f.run({ type: 'fulfillment.shipments.arrive', payload: { id: shipmentId, at: '2026-10-16T08:00:00Z', evidence: '已到' } })).toThrow(/发运尚未登记发货/);
    expect(() => f.run({ type: 'fulfillment.shipments.deliver', payload: { id: shipmentId, at: '2026-10-16T08:00:00Z', receiver: '张三', evidence: '签收', fileIds: [] } })).toThrow(/发运尚未登记发货/);

    // B3: fulfillment.shipments.sent rejects domestic shipments
    f.state.fulfillment.packing.push({ id: 'pkg-b80', shipmentId, lineId, carton: 'R01', quantity: 100, netWeight: 30, grossWeight: 31, volume: 0.2, assortment: [] });
    f.run({ type: 'fulfillment.shipments.ready', payload: { id: shipmentId } });
    expect(() => f.run({
      type: 'fulfillment.shipments.sent',
      payload: { id: shipmentId, at: '2026-10-16T08:00:00Z', channel: 'email', recipient: 'a@b.cn', evidence: 'sent' },
    })).toThrow(/纯内销发运无需登记对客发送 CI\/PL/);

    // B7: shippingPlans.save uses domestic wording on invalid targetDate/mode
    expect(() => f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: { targetDate: 'bad-date', lines: [{ orderId: domOrderId, lineId, quantity: 10 }] },
    })).toThrow(/目标发货日/);
    expect(() => f.run({
      type: 'fulfillment.shippingPlans.save',
      payload: { targetDate: '2026-10-20', mode: 'road' as any, lines: [{ orderId: domOrderId, lineId, quantity: 10 }] },
    })).toThrow(/国内发运计划无需指定海运或空运/);
  });

  it('W80 Red Team B2 & SF6: blocks switching shipment tradeScope on edit and blocks archiveExternal/documents.bl for domestic shipments', () => {
    const f = setupDomestic();
    f.state.files.push({ id: 'po-b2', name: 'po.pdf', mime: 'application/pdf', size: 100, uploadedAt: f.ctx.now, uploadedBy: '林舒', url: '/files/po-b2' });
    f.ctx.authority = { orderReviewerIds: { garment: ['mgr-1'], fabric: ['mgr-1'] } };

    // Create domestic fabric order
    const domOrderId = String(f.run({
      type: 'order.create',
      payload: {
        type: 'fabric', tradeScope: 'domestic', customerId: 'cust-cn', season: '26AW', currency: 'CNY', due: '2026-11-30', ownerId: 'demo-finance',
        governance: { kind: 'external', poNumber: 'PO-CN-B2', confirmationFileIds: ['po-b2'], internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: 0, paymentNote: '月结', incoterm: '', deliveryPlace: '上海仓' },
        lines: [{ name: '内销面料', style: 'CN-B2', img: 'fabric', qty: 50, unit: '米', price: 100, sampleGate: { pioneerRequired: false } }],
      },
    }).orderId);
    f.run({ type: 'order.governance.submit', payload: { orderId: domOrderId } });
    f.run({ type: 'order.governance.decide', payload: { id: domOrderId, decision: 'approved', note: '批准' } }, { ...f.ctx, actorId: 'mgr-1', actorName: '周敏' });
    f.run({ type: 'fulfillment.shipments.sourceTerms', payload: { orderId: domOrderId, consignee: '上海仓', partialAllowed: true, mode: 'land', confirmedAt: '2026-10-15', evidence: '内销汽运' } });

    // Create export fabric order for the same customer
    const expOrderId = String(f.run({
      type: 'order.create',
      payload: {
        type: 'fabric', customerId: 'cust-cn', season: '26AW', currency: 'USD', due: '2026-11-30', ownerId: 'demo-finance',
        governance: { kind: 'external', poNumber: 'PO-EX-B2', confirmationFileIds: ['po-b2'], internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: 0, paymentNote: 'OA 30', incoterm: 'FOB', deliveryPlace: 'Shanghai' },
        lines: [{ name: '出口面料', style: 'EX-B2', img: 'fabric', qty: 50, unit: '米', price: 15, sampleGate: { pioneerRequired: false } }],
      },
    }).orderId);
    f.run({ type: 'order.governance.submit', payload: { orderId: expOrderId } });
    f.run({ type: 'order.governance.decide', payload: { id: expOrderId, decision: 'approved', note: '批准' } }, { ...f.ctx, actorId: 'mgr-1', actorName: '周敏' });
    f.run({ type: 'fulfillment.shipments.sourceTerms', payload: { orderId: expOrderId, consignee: 'Buyer HQ', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-15', evidence: '出口海运' } });

    const domLineId = f.state.orderLines.find(l => l.orderId === domOrderId)!.id;
    const expLineId = f.state.orderLines.find(l => l.orderId === expOrderId)!.id;
    for (const [oid, lid, cur] of [[domOrderId, domLineId, 'CNY'], [expOrderId, expLineId, 'USD']] as const) {
      f.state.orders.find(o => o.id === oid)!.handoffAt = '2026-10-15T02:00:00Z';
      const pid = `po-${oid}`, rid = `rec-${oid}`;
      f.state.fulfillment.purchases.push({ id: pid, code: pid, orderId: oid, lineId: lid, kind: 'material', materialKind: 'fabric', supplierId: 'sup-1', supplier: '华鹿', description: '面料', quantity: 50, unit: '米', price: 10, currency: cur, due: '2026-10-15', terms: '月结', destination: 'warehouse', note: '', fileIds: [], state: 'approved', requesterId: 'demo-finance', createdBy: '林舒', createdAt: '2026-10-10T00:00:00Z', reviewerIds: [], configVersions: {}, received: 50 } as any);
      f.state.fulfillment.receipts.push({ id: rid, purchaseId: pid, orderId: oid, lineId: lid, quantity: 50, unit: '米', destination: 'warehouse', receivedAt: '2026-10-15', actor: '林舒', at: '2026-10-15T00:00:00Z', note: '' } as any);
      f.state.fulfillment.stock.push({ id: `stk-${oid}`, orderId: oid, lineId: lid, purchaseId: pid, receiptId: rid, domain: 'fabric', name: '面料', batchNumber: `LOT-${oid}`, unit: '米', quantity: 50, onHand: 50, available: 50, reserved: 0, locked: 0, location: 'A01', warehouseId: 'wh-1' } as any);
    }

    const domShpId = String(f.run({
      type: 'fulfillment.shipments.save',
      payload: { consignee: '上海仓', mode: 'land', portOfLoading: '', portOfDischarge: '', incoterm: '', plannedDate: '2026-10-18', booking: '', note: '', fileIds: [], lines: [{ orderId: domOrderId, lineId: domLineId, quantity: 50, factoryConfirmedAt: '2026-10-15' }] },
    }).id);
    const expShpId = String(f.run({
      type: 'fulfillment.shipments.save',
      payload: { consignee: 'Buyer HQ', mode: 'sea', portOfLoading: 'Shanghai', portOfDischarge: 'Hamburg', incoterm: 'FOB', plannedDate: '2026-10-18', booking: 'BK-1', note: '', fileIds: [], lines: [{ orderId: expOrderId, lineId: expLineId, quantity: 50, factoryConfirmedAt: '2026-10-15' }] },
    }).id);

    // B2: cannot switch domestic shipment to export lines or vice versa
    expect(() => f.run({
      type: 'fulfillment.shipments.save',
      payload: { id: domShpId, consignee: 'Buyer HQ', mode: 'sea', portOfLoading: 'Shanghai', portOfDischarge: 'Hamburg', incoterm: 'FOB', plannedDate: '2026-10-18', booking: 'BK-1', note: '', fileIds: [], lines: [{ orderId: expOrderId, lineId: expLineId, quantity: 50, factoryConfirmedAt: '2026-10-15' }] },
    })).toThrow('已有出运不能在出口与纯内销之间切换贸易类型');
    expect(f.state.fulfillment.shipments.find(s => s.id === domShpId)?.tradeScope).toBe('domestic');

    expect(() => f.run({
      type: 'fulfillment.shipments.save',
      payload: { id: expShpId, consignee: '上海仓', mode: 'land', portOfLoading: '', portOfDischarge: '', incoterm: '', plannedDate: '2026-10-18', booking: '', note: '', fileIds: [], lines: [{ orderId: domOrderId, lineId: domLineId, quantity: 50, factoryConfirmedAt: '2026-10-15' }] },
    })).toThrow('已有出运不能在出口与纯内销之间切换贸易类型');
    expect(f.state.fulfillment.shipments.find(s => s.id === expShpId)?.tradeScope).toBeUndefined();

    // SF6: archiveExternal rejects domestic shipments
    f.state.fulfillment.documents.push({ id: 'bl-dom-ext', shipmentId: domShpId, orderId: domOrderId, type: 'BL', number: 'BL-DOM-1', version: 1, title: '提单', dueDate: '2026-11-30', content: '', fileIds: ['po-b2'], status: 'draft', createdAt: f.ctx.now, actor: '林舒' });
    expect(() => f.run({
      type: 'fulfillment.documents.archiveExternal',
      payload: { id: 'bl-dom-ext', issuer: 'COSCO', at: '2026-10-16T08:00:00Z', evidence: 'BL scan' },
    })).toThrow('纯内销发运不适用出口单据');
  });

  it('W85-Fix-B P1-3: implicit shipment tradeScope fails closed unless every line resolves to a domestic order', () => {
    const f = setupDomestic();
    const cases: Array<{ shipment: { tradeScope?: 'export' | 'domestic'; lines: Array<{ orderId: string }> }; expected: boolean }> = [
      { shipment: { lines: [] }, expected: false },
      { shipment: { lines: [{ orderId: 'ord-dom' }] }, expected: true },
      { shipment: { lines: [{ orderId: 'ord-dom' }, { orderId: 'ord-exp' }] }, expected: false },
      { shipment: { lines: [{ orderId: 'ord-dom' }, { orderId: 'ord-missing' }] }, expected: false },
      { shipment: { tradeScope: 'domestic', lines: [{ orderId: 'ord-exp' }] }, expected: true },
      { shipment: { tradeScope: 'export', lines: [{ orderId: 'ord-dom' }] }, expected: false },
    ];
    for (const c of cases) {
      expect(isDomesticShipment(f.state, c.shipment)).toBe(c.expected);
      expect(isDomesticShipmentPure(f.state, c.shipment)).toBe(c.expected);
    }
  });

  it('Wave 97 Track D: enforces issuedAt lower bound against departed shipment date or order createdAt', () => {
    const f = setupDomestic();
    // 关联已离港发运（departedAt: 2026-10-15）：开票日期早于 2026-10-15 被拦截，等于允许
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', shipmentId: 'shp-dom', amount: 11300, vatRate: 13, due: '2026-11-30', issuedAt: '2026-10-14' },
    })).toThrow(/不能早于发运日期 2026-10-15/);
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', shipmentId: 'shp-dom', amount: 11300, vatRate: 13, due: '2026-11-30', issuedAt: '2026-10-15' },
    })).not.toThrow();

    // 未关联发运（ord-dom createdAt: 2026-10-01）：开票日期早于 2026-10-01 被拦截，等于允许
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 11300, vatRate: 13, due: '2026-11-30', issuedAt: '2026-09-30' },
    })).toThrow(/不能早于订单日期 2026-10-01/);
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 11300, vatRate: 13, due: '2026-11-30', issuedAt: '2026-10-01' },
    })).not.toThrow();

    // 补录历史订单：orderDate 2026-10-10 早于 createdAt 2026-10-16 时取较早日 2026-10-10，放行 2026-10-12，拦截 2026-10-09
    const ord = f.state.orders.find(o => o.id === 'ord-dom')!;
    ord.orderDate = '2026-10-10';
    ord.governance!.approvedSnapshot!.orderDate = '2026-10-10';
    ord.createdAt = '2026-10-16T00:00:00Z';
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 1000, vatRate: 13, due: '2026-11-30', issuedAt: '2026-10-09' },
    })).toThrow(/不能早于订单日期 2026-10-10/);
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', amount: 1000, vatRate: 13, due: '2026-11-30', issuedAt: '2026-10-12' },
    })).not.toThrow();

    // 非法 departedAt / createdAt 字符串不抛未捕获 RangeError
    ord.orderDate = '2026-13-45';
    ord.governance!.approvedSnapshot!.orderDate = '2026-13-45';
    ord.createdAt = '2026-99-99T00:00:00Z';
    const shp = f.state.fulfillment.shipments.find(s => s.id === 'shp-dom')!;
    shp.departedAt = '2026-99-99T00:00:00Z';
    expect(() => f.run({
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'ord-dom', shipmentId: 'shp-dom', amount: 1000, vatRate: 13, due: '2026-11-30', issuedAt: '2026-10-12' },
    })).not.toThrow();
  });
});

describe('domestic trade payload guards (W111)', () => {
  it('rejects non-record payloads with MistCommandError VALIDATION without mutating state', () => {
    const f = setupDomestic();
    const before = structuredClone(f.state);
    for (const payload of [undefined, null, [], 'bad']) {
      try {
        applyDomesticTradeCommand(f.state, { type: 'finance.domesticInvoice.issue', payload } as unknown as DomesticTradeCommand, f.ctx);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(f.state).toEqual(before);
    }
  });

  it('applyDomesticTradeCommand 直接入口拒绝 undefined/null/数组/字符串及非法 type/payload 且零状态变更', () => {
    const f = setupDomestic();
    const before = structuredClone(f.state);
    const badInputs: unknown[] = [
      undefined,
      null,
      [],
      'bad',
      { type: 123, payload: {} },
      { type: 'finance.domesticInvoice.issue', payload: undefined },
      { type: 'finance.domesticInvoice.issue', payload: null },
      { type: 'finance.domesticInvoice.issue', payload: [] },
      { type: 'finance.domesticInvoice.issue', payload: 'bad' },
    ];
    for (const input of badInputs) {
      let caught: unknown;
      try {
        applyDomesticTradeCommand(f.state, input as any, f.ctx);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(MistCommandError);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as MistCommandError).code).toBe('VALIDATION');
      expect((caught as MistCommandError).message).toBe('操作格式无效');
      expect(f.state).toEqual(before);
    }
  });
});
