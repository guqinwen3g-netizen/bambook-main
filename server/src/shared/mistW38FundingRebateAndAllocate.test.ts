import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import {
  advanceBalances,
  applyOrderFundingCommand,
  assertOrderFundingIntegrity,
  createOrderFundingIndex,
  orderNetCollectibleMinor,
} from './mistOrderFunding';
import {
  netShipmentLineQty,
  readRebate,
  rebatePlan,
  shipmentPhysicalReturnQty,
} from './mistExportRebate';
import {
  FX_RATE_SCALE,
  isValidFxRate,
  maxInvoiceMinorForReceipt,
  parseFxRateScaled,
  parseMoneyMinor,
  toReceiptMinor,
} from './mistReconcileMath';
import type { SupplierBill } from './mistPayables';

function fundingSetup() {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `w38-f-${++seq}`,
    now: '2026-12-10T04:00:00Z',
    actorName: '林舒',
    actorId: 'finance-1',
  };
  const state = createMistState(ctx, 'empty');
  state.customers = [{
    id: 'c1', name: 'Nordic Apparel', code: 'CUS-0001', country: 'UK', city: 'London',
    industry: '零售', owner: '顾言', grade: 'A', currency: 'USD', terms: 'T/T',
    incoterm: 'FOB', categories: '成衣', creditLimit: 100000, since: '2024-01-01',
  }];
  state.orders = [{
    id: 'o1', code: 'SO-W38-1', customerId: 'c1', customer: 'Nordic Apparel', currency: 'USD',
    amount: 100, lines: 1, qty: 10, due: '2026-12-30', progress: 0, state: '履约中', tone: 'accent',
    owner: '顾言', img: 'coat', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now,
    governance: { status: 'approved', contract: { paymentMethod: 'TT', depositPercent: 30 } },
  } as any];
  state.orderLines = [{
    id: 'l1', orderId: 'o1', name: '羊毛大衣', style: 'ST-1', img: 'coat', qty: 10, unit: '件', price: 10, made: 10, qc: 10,
  }];
  state.invoices = [{
    id: 'inv1', code: 'CI-W38-1', orderId: 'o1', order: 'SO-W38-1', customer: 'Nordic Apparel',
    due: '2026-12-30', amount: 100, open: 100, currency: 'USD', financeStatus: 'confirmed',
  }];
  state.receipts = [
    { id: 'r1', code: 'BR-1', date: '2026-12-01', payer: 'Nordic Apparel', amount: 100, remaining: 100, currency: 'USD', ref: 'TT-1', state: 'unmatched' },
    { id: 'r2', code: 'BR-2', date: '2026-12-02', payer: 'Nordic Apparel', amount: 50, remaining: 50, currency: 'USD', ref: 'TT-2', state: 'unmatched' },
  ];
  return { state, ctx };
}

function rebateSetup() {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `w38-rb-${++seq}`,
    now: '2026-10-17T04:00:00Z',
    actorName: '林舒',
    actorId: 'demo-finance',
  };
  let state = createMistState(ctx, 'demo');
  state.exportRebate = { rates: [], claims: [] };
  state.payables!.bills = [];
  const order = state.orders.find(o => o.code === 'SO-G-2026-017')!;
  const line = state.orderLines.find(l => l.orderId === order.id)!;
  const customs = state.fulfillment.customs.find(c =>
    state.fulfillment.shipments.find(s => s.id === c.shipmentId)?.state === 'departed',
  )!;
  const shipment = state.fulfillment.shipments.find(s => s.id === customs.shipmentId)!;
  const basePo = state.fulfillment.purchases[0];
  state.fulfillment.purchases = state.fulfillment.purchases.filter(p => p.lineId !== line.id);
  const po = {
    ...basePo,
    id: 'po-w38', code: 'PC-W38', orderId: order.id, lineId: line.id,
    kind: 'finished' as const, state: 'approved' as const, quantity: 500,
  };
  state.fulfillment.purchases.push(po);
  shipment.lines = [{ ...shipment.lines[0], lineId: line.id, orderId: order.id, quantity: 500 }];
  state.files.push({
    id: 'vat-w38', name: 'vat.pdf', mimeType: 'application/pdf', size: 10,
    storageKey: 'test/vat-w38', createdAt: ctx.now,
  });
  const bill: SupplierBill = {
    invoiceType: 'vat-special', id: 'bill-w38', code: 'AP-W38',
    supplierId: po.supplierId, supplier: po.supplier, invoiceNo: '0451999',
    invoiceDate: '2026-10-10', currency: 'CNY', amount: 113000, taxAmount: 13000, taxRate: '13%',
    lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: 'finished', amount: 113000 }],
    terms: [], due: '2026-11-10', dueBasis: '月结', fileIds: ['vat-w38'],
    note: '', state: 'open', registeredAt: ctx.now, registeredBy: '林舒',
  };
  state.payables!.bills.push(bill);
  const run = (command: MistCommand) => {
    const out = applyMistCommand(state, command, ctx);
    state = out.state;
    return out.result as { id: string };
  };
  return { get state(): MistState { return state; }, run, customs, shipment, order, line, po, bill };
}

describe('W38-3.2: mistReconcileMath exact BigInt parity with server finance.reconcile', () => {
  it('parses valid 6-decimal FX rates and rejects invalid inputs', () => {
    expect(FX_RATE_SCALE).toBe(BigInt(1000000));
    expect(parseFxRateScaled('7.12')).toBe(BigInt(7120000));
    expect(parseFxRateScaled('0.000001')).toBe(BigInt(1));
    expect(parseFxRateScaled('123456.654321')).toBe(BigInt(123456654321));
    for (const bad of ['', '0', '0.000000', '-7.12', '7.1234567', '1e2', 'abc']) {
      expect(isValidFxRate(bad)).toBe(false);
      expect(() => parseFxRateScaled(bad)).toThrow(RangeError);
    }
    expect(parseMoneyMinor('72.09')).toBe(7209);
    expect(parseMoneyMinor('0.1')).toBe(10);
    expect(parseMoneyMinor('999999999999.99')).toBe(99999999999999);
    expect(parseMoneyMinor('1.001')).toBeNull();
    expect(parseMoneyMinor('-1')).toBeNull();
  });

  it('matches exact BigInt half-up on 72.09 CNY / 7.12 = 1013 minor (10.13 USD) and catches real IEEE-754 float drift', () => {
    expect(toReceiptMinor(7209, '7.12')).toBe(1013);
    expect(toReceiptMinor(7208, '7.12')).toBe(1012);
    expect(toReceiptMinor(0, '7.12')).toBe(0);
    // Real IEEE-754 float drift: 14 / 1.12 = 12.5 exact -> IEEE-754 gives 12.499999999999998 -> Math.round gives 12!
    // Same for 135 / 2.16 = 62.5 exact -> Math.round gives 62! BigInt half-up matches server (13 and 63).
    expect(Math.round(14 / Number('1.12'))).toBe(12);
    expect(toReceiptMinor(14, '1.12')).toBe(13);
    expect(Math.round(135 / Number('2.16'))).toBe(62);
    expect(toReceiptMinor(135, '2.16')).toBe(63);
    // Half-up exact tie: 1 / 2 = 0.5 -> 1; 3 / 2 = 1.5 -> 2
    expect(toReceiptMinor(1, '2')).toBe(1);
    expect(toReceiptMinor(3, '2')).toBe(2);
  });

  it('guarantees maxInvoiceMinorForReceipt never overshoots receiptMinor by even 1 cent and matches server finance.reconcile', () => {
    const cases: Array<[number, string]> = [
      [0, '7.12'],
      [1, '7.12'],
      [1, '1.15'],
      [1, '0.67'],
      [100, '1.15'],
      [1012, '7.12'],
      [1013, '7.12'],
      [999999, '7.123456'],
      [50000, '0.140449'],
    ];
    for (const [receiptMinor, rate] of cases) {
      const maxInv = maxInvoiceMinorForReceipt(receiptMinor, rate);
      expect(toReceiptMinor(maxInv, rate)).toBeLessThanOrEqual(receiptMinor);
      if (maxInv > 0) {
        expect(toReceiptMinor(maxInv, rate)).toBeGreaterThanOrEqual(1);
      }
    }
    // 100 * 1.15 in IEEE-754 is 114.99999999999999 -> floor 114; BigInt exact is 115
    expect(maxInvoiceMinorForReceipt(100, '1.15')).toBe(115);

    // Server parity: 10.12 USD receipt rejects 72.09 CNY @ 7.12 (requires 10.13 USD), accepts maxInvoiceMinorForReceipt(1012, '7.12') = 72.05 CNY
    const f = fundingSetup();
    f.state.invoices[0].currency = 'CNY';
    f.state.invoices[0].amount = 100;
    f.state.invoices[0].open = 100;
    f.state.receipts[0].amount = 10.12;
    f.state.receipts[0].remaining = 10.12;
    expect(() => applyMistCommand(f.state, {
      type: 'finance.reconcile',
      payload: { receiptId: 'r1', lines: [{ invoiceId: 'inv1', amount: 72.09, rate: '7.12' }], rateBasis: '银行水单' },
    }, f.ctx)).toThrow('超出可分配余额');

    const safeMax = maxInvoiceMinorForReceipt(1012, '7.12') / 100;
    expect(safeMax).toBe(72.05);
    const ok1 = applyMistCommand(f.state, {
      type: 'finance.reconcile',
      payload: { receiptId: 'r1', lines: [{ invoiceId: 'inv1', amount: safeMax, rate: '7.12' }], rateBasis: '银行水单' },
    }, f.ctx);
    expect(ok1.state.receipts[0].remaining).toBe(0);
    expect(ok1.state.allocations[0].receiptAmount).toBe(10.12);

    // On a 10.13 USD receipt, 72.09 CNY @ 7.12 consumes exact 10.13 USD (0.00 remaining)
    f.state.receipts[0].amount = 10.13;
    f.state.receipts[0].remaining = 10.13;
    const ok2 = applyMistCommand(f.state, {
      type: 'finance.reconcile',
      payload: { receiptId: 'r1', lines: [{ invoiceId: 'inv1', amount: 72.09, rate: '7.12' }], rateBasis: '银行水单' },
    }, f.ctx);
    expect(ok2.state.receipts[0].remaining).toBe(0);
    expect(ok2.state.allocations[0].receiptAmount).toBe(10.13);
  });
});

describe('W38-3.1: order funding net collectible cap & trapped advance guidance', () => {
  it('blocks new or increased order funding assignment beyond net collectible cap after credit note, writeoff, or bank charge', () => {
    const f = fundingSetup();
    // 1) Full 100 USD credit note settles invoice (open = 0, netCap = 0)
    f.state.platform.creditApplications.push({
      id: 'ca-full', creditId: 'cn-1', invoiceId: 'inv1', amount: 100, at: f.ctx.now, actor: '林舒',
    });
    f.state.invoices[0].open = 0;

    expect(orderNetCollectibleMinor(f.state, 'o1')).toBe(0);
    expect(orderNetCollectibleMinor(f.state, 'o1', createOrderFundingIndex(f.state))).toBe(0);

    expect(() => applyOrderFundingCommand(f.state, {
      type: 'funding.assign',
      payload: { receiptId: 'r1', customerId: 'c1', orderId: 'o1', amount: 10, note: '尝试归属已贷项结清订单' },
    }, f.ctx)).toThrow(/有效可收净上限为 0\.00 USD.*改登为客户余额/);
    expect(f.state.orderFunding!.assignments).toHaveLength(0);

    // Assigning to customer balance (orderId: null) remains permitted
    applyOrderFundingCommand(f.state, {
      type: 'funding.assign',
      payload: { receiptId: 'r1', customerId: 'c1', orderId: null, amount: 10, note: '登记客户余额' },
    }, f.ctx);
    expect(f.state.orderFunding!.assignments).toHaveLength(1);

    // 2) Partial non-cash reductions: 30 credit + 20 correction writeoff + 5 bank charge = 55 non-cash => netCap = 45 USD
    //    (reversed writeoff & reversed bank charge must NOT reduce netCap)
    f.state.platform.creditApplications = [{
      id: 'ca-part', creditId: 'cn-1', invoiceId: 'inv1', amount: 30, at: f.ctx.now, actor: '林舒',
    }];
    f.state.invoices[0].writeoffs = [
      { id: 'wo-1', kind: 'correction', amount: 20, currency: 'USD', reason: '单价红冲', at: f.ctx.now, actor: '林舒' },
      { id: 'wo-rev', kind: 'badDebt', amount: 15, currency: 'USD', reason: '误记', at: f.ctx.now, actor: '林舒', reversed: { at: f.ctx.now, actor: '林舒', reason: '冲回' } },
    ];
    f.state.invoices[0].bankCharges = [
      { id: 'bc-1', receiptId: 'r1', amount: 5, currency: 'USD', reason: '中转行扣费', at: f.ctx.now, actor: '林舒' },
      { id: 'bc-rev', receiptId: 'r1', amount: 10, currency: 'USD', reason: '误记', at: f.ctx.now, actor: '林舒', reversed: { at: f.ctx.now, actor: '林舒', reason: '冲回' } },
    ];
    f.state.invoices[0].open = 45;
    expect(orderNetCollectibleMinor(f.state, 'o1')).toBe(4500);
    expect(orderNetCollectibleMinor(f.state, 'o1', createOrderFundingIndex(f.state))).toBe(4500);

    // 45.01 rejected, 45.00 allowed
    expect(() => applyOrderFundingCommand(f.state, {
      type: 'funding.assign',
      payload: { receiptId: 'r2', customerId: 'c1', orderId: 'o1', amount: 45.01, note: '超1分归属' },
    }, f.ctx)).toThrow(/有效可收净上限为 45\.00 USD/);

    const assigned = applyOrderFundingCommand(f.state, {
      type: 'funding.assign',
      payload: { receiptId: 'r2', customerId: 'c1', orderId: 'o1', amount: 45, note: '按净上限归属' },
    }, f.ctx);
    expect(assigned.id).toBeTruthy();

    // Increasing an existing order assignment beyond netCap is rejected
    expect(() => applyOrderFundingCommand(f.state, {
      type: 'funding.assign',
      payload: { id: assigned.id, receiptId: 'r2', customerId: 'c1', orderId: 'o1', amount: 46, note: '尝试调增' },
    }, f.ctx)).toThrow(/有效可收净上限为 45\.00 USD/);
  });

  it('never blocks legitimate credit note / red-correction in assertOrderFundingIntegrity and surfaces trapped advance guidance in advanceBalances', () => {
    const f = fundingSetup();
    // Advance deposit of 50 USD earmarked before after-sales credit note
    const assignId = applyOrderFundingCommand(f.state, {
      type: 'funding.assign',
      payload: { receiptId: 'r1', customerId: 'c1', orderId: 'o1', amount: 50, note: '50% 预收定金' },
    }, f.ctx).id!;

    // Normal state: advanceBalances has no trapped flag
    const normalAdvances = advanceBalances(f.state);
    expect(normalAdvances).toHaveLength(1);
    expect(normalAdvances[0].reassignToCustomerRecommended).toBeUndefined();

    // Customer receives 70 USD credit note applied to invoice (open = 30, netCap = 30, covered = 50 -> 20 USD trapped!)
    f.state.platform.creditApplications.push({
      id: 'ca-70', creditId: 'cn-70', invoiceId: 'inv1', amount: 70, at: f.ctx.now, actor: '林舒',
    });
    f.state.invoices[0].open = 30;

    // 1) assertOrderFundingIntegrity MUST NOT block legitimate credit note / reconciliation!
    expect(() => assertOrderFundingIntegrity(f.state)).not.toThrow();

    // 2) advanceBalances explicitly marks 20 USD excess while 30 USD net room remains
    const beforeApply = advanceBalances(f.state);
    expect(beforeApply).toHaveLength(1);
    expect(beforeApply[0]).toMatchObject({
      assignmentId: assignId,
      remaining: 50,
      reassignToCustomerRecommended: true,
      reassignableAmount: 20,
      orderNetRemaining: 30,
    });
    expect(beforeApply[0].reassignHint).toContain('30.00 USD');
    expect(beforeApply[0].reassignHint).toContain('20.00 USD');

    // 3) Applying advance via finance.advance.apply reconciles 30 USD and leaves 20 USD trapped (orderNetRemaining = 0)
    const applied = applyMistCommand(f.state, {
      type: 'finance.advance.apply',
      payload: { assignmentId: assignId },
    }, f.ctx);
    expect(applied.state.invoices[0].open).toBe(0);
    expect(() => assertOrderFundingIntegrity(applied.state)).not.toThrow();

    const afterApply = advanceBalances(applied.state);
    expect(afterApply).toHaveLength(1);
    expect(afterApply[0]).toMatchObject({
      assignmentId: assignId,
      earmarked: 50,
      applied: 30,
      remaining: 20,
      reassignToCustomerRecommended: true,
      reassignableAmount: 20,
      orderNetRemaining: 0,
    });
    expect(afterApply[0].reassignHint).toContain('已无剩余可收空间');
    expect(afterApply[0].reassignHint).toContain('20.00 USD');

    // 4) While trapped: cannot increase assignment or add another receipt to o1,
    //    but CAN reduce to 30 USD, move to customer balance, or release!
    expect(() => applyOrderFundingCommand(applied.state, {
      type: 'funding.assign',
      payload: { receiptId: 'r2', customerId: 'c1', orderId: 'o1', amount: 5, note: '新增超额归属' },
    }, f.ctx)).toThrow(/有效可收净上限为 30\.00 USD/);

    const reduced = structuredClone(applied.state);
    applyOrderFundingCommand(reduced, {
      type: 'funding.assign',
      payload: { id: assignId, receiptId: 'r1', customerId: 'c1', orderId: 'o1', amount: 30, note: '缩减至实核金额，释放超额预收' },
    }, f.ctx);
    expect(advanceBalances(reduced)).toEqual([]);

    const movedToCustomer = structuredClone(applied.state);
    applyOrderFundingCommand(movedToCustomer, {
      type: 'funding.assign',
      payload: { id: assignId, receiptId: 'r1', customerId: 'c1', orderId: null, amount: 50, note: '改登回客户余额' },
    }, f.ctx);
    expect(advanceBalances(movedToCustomer)[0].orderId).toBeNull();
    expect(advanceBalances(movedToCustomer)[0].reassignToCustomerRecommended).toBeUndefined();
  });
});

describe('W38-3.3: export rebate deducts physical after-sales returns and blocks full return', () => {
  it.each(['header', 'items'] as const)('deducts partial ReturnRefund physical return from rebate base (%s mode) and persists audit metadata', mode => {
    const f = rebateSetup();
    if (mode === 'items') {
      f.customs.items = [{ no: 1, hsCode: f.customs.hsCode, lineKeys: [f.line.id + ':one'] }] as any;
    } else {
      delete f.customs.items;
    }
    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } });

    // Executed ReturnRefund physical return of 100 pcs out of 500 pcs shipped
    f.state.platform.claims.push({
      id: 'clm-1', code: 'CLM-2026-00001', orderId: f.order.id, invoiceId: 'inv-src',
      problem: '客诉实物退货', fileIds: [], state: 'Processing', createdAt: '2026-10-15T00:00:00Z',
      dispositions: [{
        id: 'disp-1', kind: 'ReturnRefund', amount: 1000, quantity: 100, unit: '件',
        returnDisposition: 'Scrap', basis: '退货退款', fileIds: [], state: 'Executed', goodsId: 'cg-1',
      }],
    });
    f.state.platform.claimGoods.push({
      id: 'cg-1', claimId: 'clm-1', dispositionId: 'disp-1', orderId: f.order.id,
      quantity: 100, unit: '件', destination: 'Scrap', state: 'Received', receivedQuantity: 100, events: [],
      source: {
        schemaVersion: 1, claimId: 'clm-1', dispositionId: 'disp-1', invoiceId: 'inv-src', documentId: 'doc-1',
        orderId: f.order.id, lineId: f.line.id, shipmentId: f.shipment.id, productionId: 'prod-1',
        customerId: f.order.customerId, currency: 'USD', name: f.line.name, style: f.line.style,
        unit: '件', quantity: 100, unitPrice: 10, sourceQuantity: 500, sourceAmount: 5000, orderApprovedVersion: 1,
      },
    });

    expect(shipmentPhysicalReturnQty(f.state, f.shipment.id, f.line.id)).toEqual({ returned: 100, unattributed: false });
    expect(netShipmentLineQty(f.state, f.shipment, f.line.id)).toBe(400);

    const plan = rebatePlan(f.state, f.customs, '2026-10-13', [f.bill]);
    expect(plan.blockers).toEqual([]);
    expect(plan.returnedQuantity).toBe(100);
    expect(plan.taxable).toBe(8000000); // 400 / 500 * 100,000.00
    expect(plan.rebate).toBe(1040000);  // 400 / 500 * 13,000.00
    expect(plan.bills[0]).toMatchObject({
      isSplit: true,
      allocatedQuantity: 400,
      totalQuantity: 500,
      returnedQuantity: 100,
      taxable: 8000000,
      inputTaxCap: 1040000,
      rebate: 1040000,
    });
    expect(plan.bills[0].splitRatio).toBeCloseTo(0.8, 6);

    const claimId = f.run({
      type: 'rebate.claim.file',
      payload: { customsId: f.customs.id, billIds: [f.bill.id], filedAt: '2026-10-16', batchRef: 'RET-PARTIAL', fileIds: ['vat-w38'] },
    }).id;
    const claim = readRebate(f.state).claims.find(c => c.id === claimId)!;
    expect(claim).toMatchObject({ taxable: 80000, expected: 10400 });
    expect(claim.lines[0]).toMatchObject({ allocatedQuantity: 400, totalQuantity: 500, returnedQuantity: 100 });
    expect(claim.billAllocations![0]).toMatchObject({ allocatedQuantity: 400, totalQuantity: 500, returnedQuantity: 100 });
    expect(f.state.events[0].text).toContain('已扣减售后实物退货 100');
  });

  it.each(['header', 'items'] as const)('blocks filing when shipment goods are 100% physically returned (%s mode)', mode => {
    const f = rebateSetup();
    if (mode === 'items') {
      f.customs.items = [{ no: 1, hsCode: f.customs.hsCode, lineKeys: [f.line.id + ':one'] }] as any;
    } else {
      delete f.customs.items;
    }
    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } });

    f.state.platform.claims.push({
      id: 'clm-full', code: 'CLM-2026-00002', orderId: f.order.id, invoiceId: 'inv-src',
      problem: '整票质量退货换货', fileIds: [], state: 'Processing', createdAt: '2026-10-15T00:00:00Z',
      dispositions: [{
        id: 'disp-full', kind: 'Replace', amount: 0, quantity: 500, unit: '件',
        returnDisposition: 'Replace', basis: '全额退回重做', fileIds: [], state: 'Executed', goodsId: 'cg-full',
      }],
    });
    f.state.platform.claimGoods.push({
      id: 'cg-full', claimId: 'clm-full', dispositionId: 'disp-full', orderId: f.order.id,
      quantity: 500, unit: '件', destination: 'Replace', state: 'AwaitingReturn', events: [],
      source: {
        schemaVersion: 1, claimId: 'clm-full', dispositionId: 'disp-full', invoiceId: 'inv-src', documentId: 'doc-1',
        orderId: f.order.id, lineId: f.line.id, shipmentId: f.shipment.id, productionId: 'prod-1',
        customerId: f.order.customerId, currency: 'USD', name: f.line.name, style: f.line.style,
        unit: '件', quantity: 500, unitPrice: 10, sourceQuantity: 500, sourceAmount: 5000, orderApprovedVersion: 1,
      },
    });

    const plan = rebatePlan(f.state, f.customs, '2026-10-13', [f.bill]);
    expect(plan.taxable).toBe(0);
    expect(plan.rebate).toBe(0);
    expect(plan.blockers[0]).toContain('已全额发生售后实物退货');

    const before = structuredClone(f.state);
    expect(() => f.run({
      type: 'rebate.claim.file',
      payload: { customsId: f.customs.id, billIds: [f.bill.id], filedAt: '2026-10-16', batchRef: 'RET-FULL', fileIds: ['vat-w38'] },
    })).toThrow(/全额.*售后.*退货/);
    expect(f.state).toEqual(before);
  });

  it('keeps split-shipment batch 2 uninflated when batch 1 has returns, ignores Repair/Cancelled claims, and fails closed on unattributed returns', () => {
    const f = rebateSetup();
    delete f.customs.items;
    f.po.quantity = 400;
    f.shipment.lines = [{ ...f.shipment.lines[0], lineId: f.line.id, orderId: f.order.id, quantity: 250 }];
    f.bill.amount = 113000;
    f.bill.taxAmount = 13000;
    f.bill.lines[0].amount = 113000;

    const shipment2 = {
      ...f.shipment,
      id: 'shp-w38-2', code: 'SHP-W38-2', state: 'departed' as const, departedAt: '2026-10-14T04:00:00Z',
      lines: [{ lineId: f.line.id, orderId: f.order.id, quantity: 150, factoryConfirmedAt: '2026-10-10' }],
    };
    const customs2 = {
      ...f.customs,
      id: 'cus-w38-2', code: 'DEC-W38-2', declarationNo: '2201202699990002',
      shipmentId: shipment2.id, status: 'cleared' as const, clearedAt: '2026-10-14',
    };
    f.state.fulfillment.shipments.push(shipment2);
    f.state.fulfillment.customs.push(customs2);
    f.run({ type: 'rebate.rate.save', payload: { hsCode: f.customs.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '公告' } });

    // Batch 1: 50 pcs Replace return (deducted), plus a Repair claim (ignored) & Cancelled claim (ignored)
    f.state.platform.claims.push(
      {
        id: 'c-rep', code: 'CLM-1', orderId: f.order.id, invoiceId: 'i1', problem: '换货', fileIds: [], state: 'Processing', createdAt: '2026-10-15T00:00:00Z',
        dispositions: [{ id: 'd-rep', kind: 'Replace', amount: 0, quantity: 50, unit: '件', returnDisposition: 'Replace', basis: '换货', fileIds: [], state: 'Executed', goodsId: 'g-rep' }],
      },
      {
        id: 'c-repair', code: 'CLM-2', orderId: f.order.id, invoiceId: 'i1', problem: '返修', fileIds: [], state: 'Processing', createdAt: '2026-10-15T00:00:00Z',
        dispositions: [{ id: 'd-repair', kind: 'Repair', amount: 0, quantity: 30, unit: '件', returnDisposition: 'Repair', basis: '返修交还', fileIds: [], state: 'Executed', goodsId: 'g-repair' }],
      },
      {
        id: 'c-cancel', code: 'CLM-3', orderId: f.order.id, invoiceId: 'i1', problem: '已撤销', fileIds: [], state: 'Cancelled', createdAt: '2026-10-15T00:00:00Z',
        dispositions: [{ id: 'd-cancel', kind: 'ReturnRefund', amount: 100, quantity: 40, unit: '件', returnDisposition: 'Scrap', basis: '撤销', fileIds: [], state: 'Cancelled', goodsId: 'g-cancel' }],
      },
    );
    const mkSource = (claimId: string, dispositionId: string, quantity: number, lineId = f.line.id) => ({
      schemaVersion: 1 as const, claimId, dispositionId, invoiceId: 'i1', documentId: 'd1',
      orderId: f.order.id, lineId, shipmentId: f.shipment.id, productionId: 'p1',
      customerId: f.order.customerId, currency: 'USD', name: f.line.name, style: f.line.style,
      unit: '件', quantity, unitPrice: 10, sourceQuantity: 250, sourceAmount: 2500, orderApprovedVersion: 1,
    });
    f.state.platform.claimGoods.push(
      { id: 'g-rep', claimId: 'c-rep', dispositionId: 'd-rep', orderId: f.order.id, quantity: 50, unit: '件', destination: 'Replace', state: 'Received', receivedQuantity: 50, events: [], source: mkSource('c-rep', 'd-rep', 50) },
      { id: 'g-repair', claimId: 'c-repair', dispositionId: 'd-repair', orderId: f.order.id, quantity: 30, unit: '件', destination: 'Repair', state: 'Received', receivedQuantity: 30, events: [], source: mkSource('c-repair', 'd-repair', 30) },
      { id: 'g-cancel', claimId: 'c-cancel', dispositionId: 'd-cancel', orderId: f.order.id, quantity: 40, unit: '件', destination: 'Scrap', state: 'Received', receivedQuantity: 40, events: [], source: mkSource('c-cancel', 'd-cancel', 40) },
    );

    // Batch 1 gets (250 - 50) / 400 = 50% (50,000 taxable / 6,500 rebate)
    const plan1 = rebatePlan(f.state, f.customs, '2026-10-13', [f.bill]);
    expect(plan1.blockers).toEqual([]);
    expect(plan1.taxable).toBe(5000000);
    expect(plan1.rebate).toBe(650000);

    // Batch 2 still gets exact 150 / 400 = 37.5% (37,500 taxable / 4,875 rebate) — NOT inflated by Batch 1's return!
    const plan2 = rebatePlan(f.state, customs2, '2026-10-14', [f.bill]);
    expect(plan2.blockers).toEqual([]);
    expect(plan2.taxable).toBe(3750000);
    expect(plan2.rebate).toBe(487500);

    // Unattributed physical return (empty lineId) fails closed
    f.state.platform.claimGoods.push({
      id: 'g-unattr', claimId: 'c-rep', dispositionId: 'd-rep', orderId: f.order.id,
      quantity: 10, unit: '件', destination: 'Scrap', state: 'Received', receivedQuantity: 10, events: [],
      source: mkSource('c-rep', 'd-rep', 10, ''),
    });
    const blocked = rebatePlan(f.state, f.customs, '2026-10-13', [f.bill]);
    expect(blocked.blockers[0]).toContain('未关联订单条目或数量缺失/无效的售后实物退货记录');
  });
});
