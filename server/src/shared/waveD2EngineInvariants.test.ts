import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from './mistWorkspace';
import { consumeReservations, freeQuantity, reservationOpen, shipmentDeliveryReversalBlocker } from './mistFulfillment';
import { draftCustomsDeclaration } from './mistCustomsDeclaration';
import { prepareOrderDocumentSnapshot } from './mistDocumentGeneration';
import { prepareQuotationDocumentSnapshot } from './mistMarket';
import { quotationFormalDocumentBlocker } from './mistQuotationDocument';
import { supplierOpenPurchases } from './mistRelationBusiness';
import { quotationCostingTarget } from './mistQuotationCosting';

function makeContext(now = '2026-10-15T04:00:00.000Z', can?: (perm: string) => boolean): MistContext {
  let seq = 0;
  return {
    id: () => `wd2_${++seq}`,
    now,
    actorId: 'u_tester',
    actorName: '测试经办',
    ...(can ? { can } : {}),
  };
}

function seedBasicOrder(state: MistState, orderId = 'ord_1', lineId = 'line_1', type: 'garment' | 'fabric' = 'garment') {
  if (!state.customers.some(c => c.id === 'cust_1')) {
    state.customers.push({ id: 'cust_1', name: '甲客户', country: 'US', city: 'LA', currency: 'USD' } as any);
  }
  const unit = type === 'fabric' ? '米' : '件';
  const contract: any = {
    kind: 'external',
    paymentMethod: 'TT',
    depositPercent: 0,
    preShipmentPercent: 0,
    incoterm: 'FOB Shanghai',
    evidence: '合同',
    confirmationFileIds: [],
  };
  const lineSnapshot: any = {
    id: lineId,
    name: type === 'fabric' ? '全棉斜纹' : '纯棉衬衫',
    style: 'ST-001',
    img: '',
    qty: 100,
    unit,
    price: 10,
    ...(type === 'garment' ? { fulfillmentMode: 'full_package', cmtIncludedItems: [] } : {}),
  };
  const code = type === 'fabric' ? 'SO-F-26-001' : 'SO-G-26-001';
  state.orders.push({
    id: orderId,
    code,
    type,
    customerId: 'cust_1',
    customer: '甲客户',
    season: 'SS26',
    currency: 'USD',
    amount: 1000,
    qty: 100,
    due: '2026-11-30',
    progress: 0,
    state: '执行中',
    tone: 'accent',
    owner: '业务测试',
    ownerId: 'u_tester',
    governance: {
      status: 'approved',
      contract: structuredClone(contract),
      approvedSnapshot: {
        orderId,
        code,
        type,
        customerId: 'cust_1',
        customer: '甲客户',
        season: 'SS26',
        currency: 'USD',
        due: '2026-11-30',
        contract: structuredClone(contract),
        lines: [structuredClone(lineSnapshot)],
      },
    },
  } as any);
  state.orderLines.push({
    ...structuredClone(lineSnapshot),
    orderId,
    made: 0,
    qc: 0,
  } as any);
}

describe('Wave D2: fulfillment, customs, document, market & sample-request state-machine invariants', () => {
  it('#1 (P0): consumeReservations never consumes another shipment exclusive hold (r.shipmentId)', () => {
    const stock: any = {
      id: 'stk_1',
      unit: '件',
      available: 100,
      reservations: [
        { id: 'r_handoff', orderId: 'ord_1', lineId: 'line_1', shipmentId: 'shp_A', quantity: 60, issued: 0 },
      ],
    };

    // Non-handoff issue for 40 must consume free stock (40) WITHOUT touching shp_A's exclusive hold
    consumeReservations(stock, 40, { orderId: 'ord_1', lineId: 'line_1' });
    expect(stock.reservations[0].issued).toBe(0);
    expect(reservationOpen(stock.reservations[0])).toBe(60);

    // After stock.available drops to 60, freeQuantity is 0 and another issue for 1 must fail
    stock.available = 60;
    expect(freeQuantity(stock)).toBe(0);
    expect(() => consumeReservations(stock, 1, { orderId: 'ord_1', lineId: 'line_1' })).toThrow(/可用量不足/);
  });

  it('#2 (P1): blocks payables settlement on unreleased IQC receipt AND blocks IQC reject close when settled/billed', () => {
    const ctx = makeContext();
    const state = createMistState(ctx, 'empty');
    seedBasicOrder(state);

    state.fulfillment.purchases.push({
      id: 'po_1',
      code: 'PO-001',
      orderId: 'ord_1',
      lineId: 'line_1',
      supplierId: 'sup_1',
      supplier: '甲工厂',
      domain: 'garment',
      kind: 'material:fabric',
      description: '面料',
      quantity: 100,
      received: 100,
      unit: '米',
      price: 10,
      currency: 'CNY',
      due: '2026-11-10',
      state: 'approved',
      iqcRequired: true,
    } as any);
    state.fulfillment.receipts.push({
      id: 'rcpt_1',
      purchaseId: 'po_1',
      quantity: 100,
      rejected: 0,
      destination: 'warehouse',
      location: '主仓',
      date: '2026-10-15',
      evidence: '入库单',
      fileIds: [],
      actor: '仓库',
      createdAt: ctx.now,
    } as any);
    state.fulfillment.stock.push({
      id: 'stk_iqc',
      purchaseId: 'po_1',
      receiptId: 'rcpt_1',
      location: '主仓',
      available: 0,
      locked: 100,
      onHand: 100,
      unit: '米',
      positions: [],
    } as any);
    state.fulfillment.qcTasks.push({
      id: 'qc_iqc',
      code: 'QC-001',
      kind: 'incoming',
      domain: 'garment',
      state: 'reported',
      reportIds: ['rep_rej'],
      incoming: { receiptId: 'rcpt_1', stockId: 'stk_iqc', quantity: 100, unit: '米' },
      source: { kind: 'orderLine', orderId: 'ord_1', lineId: 'line_1' },
    } as any);
    state.fulfillment.qcReports.push({ id: 'rep_rej', taskId: 'qc_iqc', result: 'reject' } as any);

    // 1. Cannot submit settlement while incoming IQC is unreleased
    expect(() =>
      applyMistCommand(state, {
        type: 'payable.settlement.submit',
        payload: { purchaseId: 'po_1', receiptIds: ['rcpt_1'], final: false, disputes: [], note: '提前结算' },
      } as any, ctx),
    ).toThrow(/来料检验尚未放行结案/);

    // 2. If a settlement already exists (e.g. legacy data), incoming.close reject must block and NOT decrement stock.locked
    state.payables!.settlements.push({
      id: 'stl_1',
      code: 'STL-001',
      purchaseId: 'po_1',
      receiptIds: ['rcpt_1'],
      state: 'confirmed',
      final: false,
      quantity: 100,
      amount: 1000,
      disputes: [],
    } as any);
    expect(() =>
      applyMistCommand(state, {
        type: 'fulfillment.qc.incoming.close',
        payload: { id: 'qc_iqc', evidence: '拒收' },
      } as any, ctx),
    ).toThrow(/请先撤回或冲回对应结算/);
    expect(state.fulfillment.stock[0].locked).toBe(100);
    expect(state.fulfillment.receipts[0].quantity).toBe(100);
  });

  it('#3 (P1): documents.issue & archiveExternal reject stale orderId removed from shipment and enforce SA/BC/DFT gates on manual drafts', () => {
    const ctx = makeContext();
    const state = createMistState(ctx, 'empty');
    seedBasicOrder(state, 'ord_A', 'line_A');
    state.orders.push({ ...structuredClone(state.orders[0]), id: 'ord_B', code: 'SO-G-26-002' });
    state.orderLines.push({ ...structuredClone(state.orderLines[0]), id: 'line_B', orderId: 'ord_B' });
    state.files.push({ id: 'f_doc', name: 'ci.pdf', mimeType: 'application/pdf', size: 10, createdAt: ctx.now } as any);
    state.fulfillment.shipments.push({
      id: 'shp_1',
      code: 'SHP-001',
      domain: 'garment',
      customerId: 'cust_1',
      customer: '甲客户',
      consignee: '甲客户',
      mode: 'sea',
      state: 'preparing',
      lines: [{ orderId: 'ord_A', lineId: 'line_A', quantity: 50 }], // ord_B was removed
    } as any);
    state.fulfillment.documents.push(
      { id: 'doc_ci_stale', shipmentId: 'shp_1', orderId: 'ord_B', type: 'CI', number: 'CI-B-1', version: 1, status: 'draft', dueDate: '2026-12-01', fileIds: ['f_doc'] } as any,
      { id: 'doc_sa_manual', shipmentId: 'shp_1', orderId: '', type: 'SA', number: 'SA-1', version: 1, status: 'draft', fileIds: ['f_doc'] } as any,
      { id: 'doc_bc_manual', shipmentId: 'shp_1', orderId: '', type: 'BC', number: 'BC-1', version: 1, status: 'draft', fileIds: ['f_doc'] } as any,
      { id: 'doc_dft_manual', shipmentId: 'shp_1', orderId: 'ord_A', type: 'DFT', number: 'DFT-1', version: 1, status: 'draft', fileIds: ['f_doc'] } as any,
      { id: 'doc_ext_stale', shipmentId: 'shp_1', orderId: 'ord_B', type: 'CO', number: 'CO-B-1', version: 1, status: 'draft', fileIds: ['f_doc'] } as any,
    );

    expect(() => applyMistCommand(state, { type: 'fulfillment.documents.issue', payload: { id: 'doc_ci_stale' } } as any, ctx)).toThrow(/不在当前出运明细/);
    expect(() => applyMistCommand(state, { type: 'fulfillment.documents.issue', payload: { id: 'doc_sa_manual' } } as any, ctx)).toThrow(/离港后才能签发装船通知/);
    expect(() => applyMistCommand(state, { type: 'fulfillment.documents.issue', payload: { id: 'doc_bc_manual' } } as any, ctx)).toThrow(/有效信用证/);
    expect(() => applyMistCommand(state, { type: 'fulfillment.documents.issue', payload: { id: 'doc_dft_manual' } } as any, ctx)).toThrow(/请先签发本订单 CI/);
    expect(() => applyMistCommand(state, { type: 'fulfillment.documents.archiveExternal', payload: { id: 'doc_ext_stale', issuer: '商检局', at: ctx.now, evidence: '原件' } } as any, ctx)).toThrow(/不在当前出运明细/);
  });

  it('#4 (P1): production.complete rejects completion quantity lower than purchase.received or warehouse-bound total', () => {
    const ctx = makeContext();
    const state = createMistState(ctx, 'empty');
    seedBasicOrder(state);
    (state.orderLines[0] as any).sampleGate = { ppRequired: false, shippingRequired: false };
    (state.orders[0].governance!.approvedSnapshot!.lines[0] as any).sampleGate = { ppRequired: false, shippingRequired: false };
    state.orders[0].governance!.contract.quantityBasis = 'total' as any;
    (state.orders[0].governance!.contract as any).quantityBasisNote = '按总件数';
    state.orders[0].governance!.approvedSnapshot!.contract.quantityBasis = 'total' as any;
    (state.orders[0].governance!.approvedSnapshot!.contract as any).quantityBasisNote = '按总件数';
    state.fulfillment.purchases.push({
      id: 'po_1', code: 'PO-001', orderId: 'ord_1', lineId: 'line_1', supplierId: 'sup_1', supplier: '甲工厂',
      domain: 'garment', kind: 'finished', description: '成衣', quantity: 100, received: 80, unit: '件', price: 5, currency: 'CNY', due: '2026-11-10', state: 'approved',
      fileIds: [],
      offlineSend: { at: ctx.now, revision: 1 }, supplierConfirmation: { at: ctx.now, confirmedDue: '2026-11-10' },
    } as any);
    state.productions.push({ id: 'prod_1', orderId: 'ord_1', lineId: 'line_1', sourcePurchaseId: 'po_1', factory: '甲工厂', qty: 100, pct: 50, col: 'sew', closed: false } as any);
    state.fulfillment.productionFacts = [{ productionId: 'prod_1', sizes: [{ size: 'M', quantity: 100 }], revision: 1, release: { at: ctx.now, actor: '业务', note: '放行', sampleChecks: [] } }] as any;

    expect(() =>
      applyMistCommand(state, {
        type: 'fulfillment.production.complete',
        payload: { productionId: 'prod_1', quantity: 50, sizeQuantities: [{ size: 'M', quantity: 50 }], date: '2026-10-15', evidence: '完工单', fileIds: [] },
      } as any, ctx),
    ).toThrow(/不能小于来源合同累计实收数量/);

    // Also reject when warehouseTransfers alone exceed completion quantity
    state.fulfillment.purchases[0].received = 0;
    state.fulfillment.purchases[0].warehouseTransfers = [{ id: 'wt_1', warehouseId: 'wh_1', quantity: 70, evidence: '发仓单', at: ctx.now, actor: '业务' }] as any;
    expect(() =>
      applyMistCommand(state, {
        type: 'fulfillment.production.complete',
        payload: { productionId: 'prod_1', quantity: 60, sizeQuantities: [{ size: 'M', quantity: 60 }], date: '2026-10-15', evidence: '完工单', fileIds: [] },
      } as any, ctx),
    ).toThrow(/不能小于已直交与发往仓库累计数量/);
  });

  it('#5 (P1): shipments.deliver.reverse blocks when an active invoice locked dueConfirmation on that shipment POD', () => {
    const ctx = makeContext();
    const state = createMistState(ctx, 'empty');
    seedBasicOrder(state);
    state.fulfillment.shipments.push({
      id: 'shp_pod', code: 'SHP-POD', state: 'departed', departedAt: '2026-10-10T00:00:00.000Z',
      delivered: { at: '2026-10-14T00:00:00.000Z', receiver: '收货人', evidence: 'POD', fileIds: [], actor: '后勤' },
      lines: [{ orderId: 'ord_1', lineId: 'line_1', quantity: 100 }],
    } as any);
    state.invoices.push({
      id: 'inv_pod', code: 'INV-POD', orderId: 'ord_1', amount: 1000, open: 1000, currency: 'USD', financeStatus: 'confirmed',
      dueConfirmation: { shipmentId: 'shp_pod', acceptanceDate: '2026-10-14' },
    } as any);

    expect(shipmentDeliveryReversalBlocker(state.fulfillment.shipments[0], state)).toMatch(/应收发票引用本次签收/);
    expect(() =>
      applyMistCommand(state, { type: 'fulfillment.shipments.deliver.reverse', payload: { id: 'shp_pod', reason: '误登' } } as any, ctx),
    ).toThrow(/应收发票引用本次签收/);
  });

  it('#6 (P1): market.quotation.costing.save rejects callers without cost permissions with 403 before expectedTarget oracle', () => {
    const ctx = makeContext('2026-10-15T04:00:00.000Z', perm => perm === 'quotations:write');
    const state = createMistState(ctx, 'empty');
    seedBasicOrder(state);
    const quote: any = {
      id: 'qt_1', code: 'QT-26-001', customerId: 'cust_1', currency: 'USD', validUntil: '2026-11-30',
      deliveryTerms: 'FOB Shanghai', paymentTerms: 'T/T 30 days', status: 'Draft', total: '1000.00',
      lines: [{ id: 'ql_1', name: '纯棉衬衫', style: 'ST-001', qty: '100', unit: '件', price: '10.00', amount: '1000.00', cost: '6.50' }],
    };
    state.market.quotations.push(quote);

    let caught: any;
    try {
      applyMistCommand(state, {
        type: 'market.quotation.costing.save',
        payload: {
          quotationId: 'qt_1',
          lineId: 'ql_1',
          // Even with a wrong expectedTarget, caller must receive 403 FORBIDDEN (not CONFLICT oracle)
          expectedTarget: 'wrong-probe-target',
          applyPrice: false,
          input: {},
        },
      } as any, ctx);
    } catch (e) {
      caught = e;
    }
    expect(caught?.code).toBe('FORBIDDEN');
    expect(caught?.status).toBe(403);
    expect(quotationCostingTarget(quote, quote.lines[0])).toBeTruthy();
  });

  it('#7 (P1): Voided quotation blocks version fork, feedback.add, and formal/draft PDF document generation', () => {
    const ctx = makeContext();
    const state = createMistState(ctx, 'empty');
    seedBasicOrder(state);
    state.settings.companyProfile = { legalName: '测试外贸有限公司' } as any;
    state.market.products.push({ id: 'prod_1', sku: 'SKU-1', name: '纯棉衬衫', category: 'garment', status: 'active', unit: '件', currency: 'USD', cost: '6.00', refPrice: '10.00' } as any);
    const voidedQuote: any = {
      id: 'qt_void', code: 'QT-26-001-V2', revision: 2, rootId: 'qt_root', previousId: 'qt_root',
      customerId: 'cust_1', currency: 'USD', validUntil: '2026-11-30', deliveryTerms: 'FOB', paymentTerms: 'T/T',
      status: 'Voided', total: '1000.00',
      lines: [{ id: 'ql_1', productId: 'prod_1', name: '纯棉衬衫', style: 'ST-001', qty: '100', unit: '件', price: '10.00', amount: '1000.00', cost: '6.00' }],
    };
    state.market.quotations.push(voidedQuote);

    // (a) Cannot fork new version from Voided quotation
    expect(() =>
      applyMistCommand(state, {
        type: 'market.quotation.save',
        payload: {
          input: {
            customerId: 'cust_1', currency: 'USD', validUntil: '2026-12-30', deliveryTerms: 'FOB', paymentTerms: 'T/T',
            previousId: 'qt_void',
            lines: [{ productId: 'prod_1', name: '纯棉衬衫', style: 'ST-001', qty: '100', unit: '件', price: '10.00', cost: '6.00', specification: '' }],
          },
        },
      } as any, ctx),
    ).toThrow(/已作废报价不能作为新版本来源/);

    // (b) Cannot add customer feedback to Voided quotation
    expect(() =>
      applyMistCommand(state, {
        type: 'market.quotation.feedback.add',
        payload: { quotationId: 'qt_void', expectedTarget: 'any', input: {} },
      } as any, ctx),
    ).toThrow(/已作废报价不能登记客户反馈/);

    // (c) Cannot prepare document snapshot (formal or draft) for Voided quotation
    expect(quotationFormalDocumentBlocker(voidedQuote, false)).toMatch(/已作废报价/);
    expect(() => prepareQuotationDocumentSnapshot(state, { id: 'qt_void', draft: false }, ctx)).toThrow(/已作废报价不能生成报价单/);
    expect(() => prepareQuotationDocumentSnapshot(state, { id: 'qt_void', draft: true }, ctx)).toThrow(/已作废报价不能生成报价单/);
  });

  it('#8 (P1): archived relation/customer blocked across relation.save, linkSupplier, quotations, and supplierOpenPurchases ignores reversed/rejected receipts', () => {
    const ctx = makeContext();
    const state = createMistState(ctx, 'empty');
    seedBasicOrder(state);
    state.market.products.push({ id: 'prod_1', sku: 'SKU-1', name: '纯棉衬衫', category: 'garment', status: 'active', unit: '件', currency: 'USD', cost: '6.00', refPrice: '10.00' } as any);
    state.market.suppliers.push({ id: 'sup_1', code: 'SUP-1', name: '甲工厂', status: 'active', kind: 'factory', contacts: [] } as any);
    state.market.relations.push({
      id: 'rel_cust_arch', category: 'Customer', customerId: 'cust_1', supplierId: '', name: '甲客户',
      status: 'archived', aliases: [], fileIds: [], contacts: [],
    } as any);

    // (a) Cannot edit archived relation
    expect(() =>
      applyMistCommand(state, {
        type: 'market.relation.save',
        payload: { id: 'rel_cust_arch', input: { category: 'Customer', customerId: 'cust_1', note: 'tamper' } },
      } as any, ctx),
    ).toThrow(/已归档关系档案/);

    // (b) Cannot link active supplier into archived customer relation
    expect(() =>
      applyMistCommand(state, {
        type: 'market.relation.linkSupplier',
        payload: { id: 'rel_cust_arch', supplierId: 'sup_1' },
      } as any, ctx),
    ).toThrow(/客户关系档案已归档/);

    // (c) Cannot create quotation for archived customer
    expect(() =>
      applyMistCommand(state, {
        type: 'market.quotation.save',
        payload: {
          input: {
            customerId: 'cust_1', currency: 'USD', validUntil: '2026-12-30', deliveryTerms: 'FOB', paymentTerms: 'T/T',
            lines: [{ productId: 'prod_1', name: '纯棉衬衫', style: 'ST-001', qty: '100', unit: '件', price: '10.00', cost: '6.00', specification: '' }],
          },
        },
      } as any, ctx),
    ).toThrow(/客户已停用/);

    // (d) supplierOpenPurchases must keep PO open when receipt is reversed or rejected
    state.fulfillment.purchases.push({ id: 'po_open', supplierId: 'sup_1', quantity: 100, state: 'approved' } as any);
    state.fulfillment.receipts.push(
      { id: 'r_rev', purchaseId: 'po_open', quantity: 100, rejected: 0, reversed: { at: ctx.now, actor: 'x', reason: '误登' } } as any,
      { id: 'r_rej', purchaseId: 'po_open', quantity: 0, rejected: 100 } as any,
    );
    expect(supplierOpenPurchases(state, 'sup_1').map(p => p.id)).toContain('po_open');
  });

  it('#9 (P1): sample.request.save rejects sub-cent feeAmount AND sample.request.fulfill allows closing partially shipped request with quantity=0, complete=true', () => {
    const ctx = makeContext('2026-10-15T04:00:00.000Z', () => true);
    const state = createMistState(ctx, 'empty');
    seedBasicOrder(state);
    state.fulfillment.samples.push({
      id: 'smp_1', code: 'SMP-001', name: '样衣', unit: '件', available: 10, location: '样品间',
      source: { kind: 'manual' },
      positions: [{ location: '样品间', available: 10 }],
    } as any);

    // Sub-cent feeAmount must be rejected (no 0-amount invoice)
    expect(() =>
      applyMistCommand(state, {
        type: 'sample.request.save',
        payload: { customerId: 'cust_1', description: '样衣', quantity: 5, unit: '件', recipient: '张三', address: '地址', neededBy: '2026-10-20', feeAmount: 0.001, feeCurrency: 'USD' },
      } as any, ctx),
    ).toThrow(/两位小数/);

    // Valid fee + partial shipment -> close remaining with quantity=0, complete=true -> invoice succeeds
    const saved = applyMistCommand(state, {
      type: 'sample.request.save',
      payload: { customerId: 'cust_1', description: '样衣', quantity: 5, unit: '件', recipient: '张三', address: '地址', neededBy: '2026-10-20', feeAmount: 50, feeCurrency: 'USD' },
    } as any, ctx);
    const partial = applyMistCommand(saved.state, {
      type: 'sample.request.fulfill',
      payload: { id: saved.result.id, sampleId: 'smp_1', quantity: 2, complete: false },
    } as any, ctx);
    expect(partial.state.sampleRequests![0].state).toBe('open');

    // Close out partial shipment without shipping additional stock
    const closed = applyMistCommand(partial.state, {
      type: 'sample.request.fulfill',
      payload: { id: saved.result.id, quantity: 0, complete: true },
    } as any, ctx);
    expect(closed.state.sampleRequests![0].state).toBe('sent');
    expect(closed.state.fulfillment.samples[0].available).toBe(8);
  });

  it('#10 (P1): prepareOrderDocumentSnapshot (PI/SC) blocks orders with pending cancellation approval', () => {
    const ctx = makeContext();
    const state = createMistState(ctx, 'empty');
    seedBasicOrder(state);
    state.settings.companyProfile = { legalName: '测试外贸有限公司' } as any;
    state.orders[0].governance!.cancellation = { status: 'pending', reason: '客户取消', requestedAt: ctx.now, requesterId: 'u_tester' } as any;

    expect(() => prepareOrderDocumentSnapshot(state, { orderId: 'ord_1', kind: 'PI' }, ctx)).toThrow(/取消审批中/);
    expect(() => prepareOrderDocumentSnapshot(state, { orderId: 'ord_1', kind: 'SC' }, ctx)).toThrow(/取消审批中/);
  });

  it('#11 (P2): enforces procurement.confirm order guard + due sync, production.resume order guard, qc.patrol domain permission, and qc.confirm departed shipping-sample guard', () => {
    const ctx = makeContext('2026-10-15T04:00:00.000Z', perm => perm === 'qc:inspect' || perm === 'qc:garment_chain:write');
    const state = createMistState(ctx, 'empty');
    seedBasicOrder(state, 'ord_f', 'line_f', 'fabric');
    state.productions.push({ id: 'prod_f', orderId: 'ord_f', lineId: 'line_f', sourcePurchaseId: 'po_f', factory: '面料厂', qty: 100, due: '2026-11-01', pct: 0, col: 'cut', closed: false } as any);
    state.fulfillment.productionFacts = [{ productionId: 'prod_f', sizes: [], revision: 1, release: { at: ctx.now, actor: '业务', note: '放行', sampleChecks: [] }, hold: { at: ctx.now, actor: '业务', category: 'material', reason: '等料' } }] as any;

    // (c) Garment QC cannot initiate patrol on fabric production branch (prevents cross-domain self-lock)
    expect(() =>
      applyMistCommand(state, {
        type: 'fulfillment.qc.patrol',
        payload: { productionId: 'prod_f', location: '工厂', due: '2026-10-20', purpose: '中期巡检' },
      } as any, ctx),
    ).toThrow(/面料巡检需要对应板块 QC 办理权限/);

    // (a) procurement.confirm syncs production branch due & blocks pending-cancellation order
    state.fulfillment.purchases.push({
      id: 'po_f', code: 'PO-F', orderId: 'ord_f', lineId: 'line_f', supplierId: 'sup_1', supplier: '面料厂',
      domain: 'fabric', kind: 'finished', description: '面料', quantity: 100, received: 0, unit: '米', price: 10, currency: 'CNY',
      due: '2026-11-01', state: 'approved', offlineSend: { at: '2026-10-14T00:00:00.000Z', revision: 1 },
    } as any);
    const confirmed = applyMistCommand(state, {
      type: 'fulfillment.procurement.confirm',
      payload: { id: 'po_f', at: '2026-10-15T00:00:00.000Z', confirmedDue: '2026-11-08', dueChangeReason: '染缸排期', evidence: '回签', fileIds: [] },
    } as any, makeContext());
    expect(confirmed.state.productions[0].due).toBe('2026-11-08');

    // (b) production.resume blocks order in cancellation-pending state
    state.orders[0].governance!.cancellation = { status: 'pending', reason: '取消中' } as any;
    expect(() =>
      applyMistCommand(state, { type: 'fulfillment.production.resume', payload: { productionId: 'prod_f', note: '继续' } } as any, makeContext()),
    ).toThrow(/取消/);

    // (d) qc.confirm blocks departed shipping sample
    state.orders[0].governance!.cancellation = undefined;
    state.fulfillment.shipments.push({ id: 'shp_dep', code: 'SHP-DEP', state: 'departed', departedAt: ctx.now, lines: [] } as any);
    state.fulfillment.samples.push({ id: 'smp_ship', code: 'SS-1', role: 'shipping', shipmentId: 'shp_dep' } as any);
    state.fulfillment.qcTasks.push({
      id: 'qc_ship', code: 'QC-S', kind: 'sample', domain: 'fabric', state: 'reported', sampleId: 'smp_ship',
      source: { kind: 'orderLine', orderId: 'ord_f', lineId: 'line_f' }, reportIds: ['rep_pass'],
    } as any);
    state.fulfillment.qcReports.push({ id: 'rep_pass', taskId: 'qc_ship', result: 'pass', scopeRevision: 1 } as any);
    expect(() =>
      applyMistCommand(state, { type: 'fulfillment.qc.confirm', payload: { id: 'qc_ship', result: 'rejected', note: '反悔' } } as any, makeContext()),
    ).toThrow(/已离港/);
  });

  it('#12 (P2): draftCustomsDeclaration uses exact BigInt half-up rounding for 1.005 kg (matches PL/CI 1.01 kg)', () => {
    const ctx = makeContext();
    const state = createMistState(ctx, 'empty');
    seedBasicOrder(state);
    (state.fulfillment as any).customsClassifications = [{
      id: 'cls_1', code: 'HS-1', family: 'garment', hsCode: '6205200090', declaredName: '棉制男衬衫',
      brandType: '0', preference: '0', elements: ['机织', '男式', '衬衫', '100%棉', '无品牌'],
      legalUnit: '件', secondUnit: '千克', styles: ['ST-001'], note: '', createdAt: ctx.now, actor: '单证',
    }];
    const shipment: any = {
      id: 'shp_w', code: 'SHP-W', domain: 'garment', customerId: 'cust_1', customer: '甲客户', consignee: '甲客户',
      mode: 'sea', state: 'preparing', lines: [{ orderId: 'ord_1', lineId: 'line_1', quantity: 10 }],
    };
    state.fulfillment.shipments.push(shipment);
    state.fulfillment.packing.push({
      id: 'pk_1', shipmentId: 'shp_w', orderId: 'ord_1', lineId: 'line_1', carton: '1',
      quantity: 10, packages: 1, netWeight: 1.005, grossWeight: 2.005, volume: 0.05,
    } as any);

    const draft = draftCustomsDeclaration(state, shipment);
    expect(draft.blockers).toEqual([]);
    expect(draft.netWeight).toBe(1.01);
    expect(draft.grossWeight).toBe(2.01);
    expect(draft.items[0].secondQty).toBe(1.01);
  });
});
