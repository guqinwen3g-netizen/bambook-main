import { describe, expect, it } from 'vitest';
import { createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applySourcingCommand } from '../shared/mistSourcing';
import { applyOrderGovernanceCommand } from '../shared/mistOrderGovernance';
import { applyFulfillmentCommand } from '../shared/mistFulfillment';
import { applyMarketCommand, prepareQuotationDocumentSnapshot } from '../shared/mistMarket';
import { applyPlatformCommand } from '../shared/mistPlatform';
import { applyClaimInventoryCommand, createClaimReturnReceipt } from '../shared/mistClaimInventory';
import type { PlatformClaimGoodsSource } from '../shared/mistPlatform';
import { erpReadKeys } from './repository';
import { stripQuotationForAssistantReview } from './assistant';

const NOW = '2026-12-30T10:00:00.000Z';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bm2-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
  return createMistState(ctx, 'demo');
}

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `ctx-${++seq}`,
    actorId: 'u-1',
    actorName: '测试员',
    now: NOW,
    can: () => true,
    members: [
      { id: 'u-1', name: '测试员', active: true, groups: ['garment', 'fabric'] } as any,
      { id: 'u-2', name: '审批人', active: true, groups: ['garment', 'fabric'] } as any,
    ],
    ...overrides,
  };
}

describe('Wave BM2: stock.count rebase keys, purchase.transfer atomicity, order.governance.saveDraft owner validation, assistant quote masking, procurement.decide batch atomicity, quotation doc cap, claim.cancel rollback & claimInventory rollback', () => {
  it('BM2-01: erpReadKeys covers fulfillment.stock.count warehouses, stock items, receipts, qcTasks, movements, counts, transfers and shipments', () => {
    const s = makeState();
    const wh = s.fulfillment.warehouses[0] || { id: 'wh-1', code: 'WH1', name: '一仓', address: '上海', active: true, createdAt: NOW, updatedAt: NOW };
    if (!s.fulfillment.warehouses.length) s.fulfillment.warehouses.push(wh as any);
    const st = {
      id: 'stk-bm2-1',
      name: '测试面料',
      unit: 'm',
      quantity: 100,
      onHand: 100,
      locked: 0,
      available: 100,
      warehouseId: wh.id,
      location: 'A-01',
      receiptId: 'rec-bm2-1',
      orderId: 'ord-bm2-1',
      lineId: 'line-bm2-1',
      purchaseId: 'po-bm2-1',
      createdAt: NOW,
    };
    s.fulfillment.stock.push(st as any);
    s.fulfillment.stockMovements.push({ id: 'mv-bm2-1', stockId: st.id } as any);
    (s.fulfillment.stockCounts ||= []).push({ id: 'cnt-bm2-1', lines: [{ stockId: st.id }] } as any);
    (s.fulfillment.stockTransfers ||= []).push({ id: 'tr-bm2-1', stockId: st.id } as any);
    s.fulfillment.qcTasks.push({ id: 'qc-bm2-1', kind: 'incoming', incoming: { stockId: st.id } } as any);
    s.fulfillment.shipments.push({ id: 'shp-bm2-1', warehouseIssues: [{ stockId: st.id }], lines: [] } as any);
    s.productions.push({ id: 'prod-bm2-1', sourcePurchaseId: st.purchaseId, orderId: st.orderId, lineId: st.lineId } as any);

    const keys = erpReadKeys(s, {
      type: 'fulfillment.stock.count',
      payload: { warehouseId: wh.id, lines: [{ stockId: st.id, location: 'A-01', counted: 95 }], note: '抽盘' },
    } as any);
    expect(keys).toBeDefined();
    const flat = (keys || []).map(k => k.join('/'));
    expect(flat).toContain('k:fulfillment/k:warehouses');
    expect(flat).toContain('k:fulfillment/k:stock/i:stk-bm2-1');
    expect(flat).toContain('k:fulfillment/k:receipts/i:rec-bm2-1');
    expect(flat).toContain('k:fulfillment/k:qcTasks/i:qc-bm2-1');
    expect(flat).toContain('k:fulfillment/k:stockMovements/i:mv-bm2-1');
    expect(flat).toContain('k:fulfillment/k:stockCounts/i:cnt-bm2-1');
    expect(flat).toContain('k:fulfillment/k:stockTransfers/i:tr-bm2-1');
    expect(flat).toContain('k:fulfillment/k:shipments/i:shp-bm2-1');
    expect(flat).toContain('k:orders/i:ord-bm2-1');
    expect(flat).toContain('k:orderLines/i:line-bm2-1');
    expect(flat).toContain('k:fulfillment/k:purchases/i:po-bm2-1');
    expect(flat).toContain('k:productions/i:prod-bm2-1');
    expect(flat).toContain('k:fulfillment/k:samples');
    expect(flat).toContain('k:fulfillment/k:sampleMovements');
  });

  it('BM2-02: sourcing.purchase.transfer rolls back cancellation atomically when replacement purchase validation or save fails', () => {
    const s = makeState();
    const supA = s.market.suppliers[0];
    const supB = {
      ...structuredClone(supA),
      id: 'sup-bm2-b',
      code: 'SUP-BM2-B',
      name: '备选合规厂',
      status: 'active',
      currency: 'EUR',
      settlementCurrencies: ['EUR'],
    };
    s.market.suppliers.push(supB as any);
    const order = s.orders[0];
    const line = s.orderLines.find(l => l.orderId === order.id)!;
    order.governance = { ...(order.governance || ({} as any)), status: 'approved' } as any;
    const po = {
      id: 'po-bm2-src',
      code: 'PO-BM2-001',
      orderId: order.id,
      lineId: line.id,
      domain: order.type,
      kind: 'finished',
      supplierId: supA.id,
      supplier: supA.name,
      description: line.name,
      quantity: line.qty,
      unit: line.unit,
      price: 10,
      currency: 'USD',
      due: '2027-01-15',
      terms: '月结30天',
      state: 'approved',
      requesterId: 'u-1',
      reviewerIds: ['u-2'],
      configVersions: {},
      fileIds: [],
    };
    s.fulfillment.purchases.push(po as any);
    const prodId = 'prod-bm2-qc';
    s.productions.push({ id: prodId, sourcePurchaseId: po.id, code: 'FUL-BM2', orderId: order.id, lineId: line.id, order: order.code, name: line.name, factory: supA.name, qty: line.qty, due: po.due, pct: 0, img: '', col: 'cut', risk: '' } as any);
    const blockedQc = {
      id: 'qc-bm2-concession',
      productionId: prodId,
      orderId: order.id,
      lineId: line.id,
      state: 'blocked',
      dispositions: [{ id: 'disp-c1', kind: 'concession', status: 'pending' }],
    };
    s.fulfillment.qcTasks.push(blockedQc as any);
    const beforePoState = po.state;
    const beforePurchaseCount = s.fulfillment.purchases.length;
    const beforeEventsCount = s.events.length;

    // 1) Invalid price fails before cancellation
    expect(() =>
      applySourcingCommand(
        s,
        {
          type: 'sourcing.purchase.transfer',
          payload: { purchaseId: po.id, supplierId: supB.id, reason: '交期紧张', due: '2027-01-20', price: -5, currency: 'EUR' },
        },
        makeCtx(),
      ),
    ).toThrow();
    expect(s.fulfillment.purchases.find(x => x.id === po.id)?.state).toBe(beforePoState);
    expect(s.fulfillment.purchases.length).toBe(beforePurchaseCount);

    // 2) Currency mismatch inside fulfillment.procurement.save fails AFTER payable.purchase.cancel -> full atomic rollback including qcTasks!
    expect(() =>
      applySourcingCommand(
        s,
        {
          type: 'sourcing.purchase.transfer',
          payload: { purchaseId: po.id, supplierId: supB.id, reason: '交期紧张', due: '2027-01-20', price: 11, currency: 'USD' },
        },
        makeCtx(),
      ),
    ).toThrow();
    const afterPo = s.fulfillment.purchases.find(x => x.id === po.id)!;
    expect(afterPo.state).toBe(beforePoState);
    expect((afterPo as any).cancelled).toBeUndefined();
    expect(afterPo.transferredTo).toBeUndefined();
    expect(s.fulfillment.purchases.length).toBe(beforePurchaseCount);
    expect(s.events.length).toBe(beforeEventsCount);
    expect((s.fulfillment.qcTasks.find(t => t.id === blockedQc.id) as any)?.dispositions?.[0]?.status).toBe('pending');
  });

  it('BM2-03: order.governance.saveDraft validates ownerId before mutating contract, state, lines or events', () => {
    const s = makeState();
    const order = s.orders[0];
    order.governance = {
      status: 'draft',
      contract: { kind: 'standard', paymentMethod: 'TT', incoterm: 'FOB', terms: 'T/T 30', poNumber: 'PO-ORIG', confirmationFileIds: [], confirmationEmailIds: [] } as any,
      rounds: [],
    } as any;
    order.ownerId = 'u-1';
    order.owner = '测试员';
    order.season = '2026AW';
    const beforeContract = structuredClone(order.governance.contract);
    const beforeEvents = s.events.length;

    expect(() =>
      applyOrderGovernanceCommand(
        s,
        {
          type: 'order.governance.saveDraft',
          payload: {
            orderId: order.id,
            input: { ...beforeContract, poNumber: 'PO-MUTATED' },
            orderPatch: { season: '2027SS', ownerId: 'non-existent-member-id' },
          },
        },
        makeCtx(),
      ),
    ).toThrow();

    expect(order.governance.contract.poNumber).toBe('PO-ORIG');
    expect(order.season).toBe('2026AW');
    expect(order.ownerId).toBe('u-1');
    expect(s.events.length).toBe(beforeEvents);
  });

  it('BM2-04: stripQuotationForAssistantReview masks profit fields without sensitive:profit and sanitizes fabric approval details without fabric-cost scope', () => {
    const rawQuote: any = {
      id: 'q-bm2',
      code: 'QT-BM2-01',
      note: '内部目标毛利率 32%',
      deliveryEvidence: '发送说明：净利润 18%',
      responseEvidence: '客户希望利润率 12%',
      lines: [{ id: 'ql-1', price: '10', cost: '6', skipped: { reason: '低于最低毛利率 20% 放弃' } }],
      feedback: [{
        id: 'fb-1',
        input: { evidence: '目标毛利 24%', reasonDetail: '利润 14%', requestedTerms: '净利 11%', nextAction: '保底毛利率 16%' },
        target: { lines: [{ id: 'ql-1', marginFloor: { minPercent: 18 } }] },
      }],
      costingSnapshots: [{
        id: 'cs-1',
        input: {
          basis: '核价毛利率 26%',
          strategyBasis: '加成 22% 报价',
          conversion: { basis: '换算毛利 19%' },
        },
        result: { marginPercent: 26, suggestedPrice: '10.00' },
        historyEvidence: {
          reason: '参考毛利率 21%',
          source: {
            quotationId: 'q-hist-trial',
            deliveryEvidence: '历史交付毛利 23%',
            responseEvidence: '历史回复利润率 17%',
            costing: { basis: '历史毛利率 25%', strategyBasis: '历史底价 15%' },
            feedback: [{ id: 'hfb-1', input: { evidence: '历史反馈毛利 13%' }, target: { lines: [{ id: 'hl-trial', cost: '4.88', price: '10.00' }] } }],
          },
        },
      }],
      approval: {
        id: 'qa-1',
        details: [
          { label: '需人工复核', value: '第 1 行 · 羊毛：纱支 120 超过最高配置档位（100 支）；原料单价 48 元/kg' },
          { label: '毛利测算', value: '毛利率 26%' },
        ],
      },
      approvalHistory: [{
        id: 'qa-0',
        details: [
          { label: '需人工复核', value: '第 1 行 · 羊毛：包含其它特殊加工（水洗 3.5 元/m）；加工费 12 元/m' },
        ],
      }],
    };

    const histTrialQuote = { id: 'q-hist-trial', lines: [{ id: 'hl-trial', pricingTrialId: 'trial-99', cost: '4.88', price: '10.00' }] };
    // Case 1: no sensitive:profit, no fabric cost
    const maskedNoProfit = stripQuotationForAssistantReview(rawQuote, false, true, [rawQuote, histTrialQuote], true, false);
    const dumpNoProfit = JSON.stringify(maskedNoProfit);
    expect(dumpNoProfit).not.toMatch(/32%|18%|12%|20%|24%|14%|11%|16%|26%|22%|19%|21%|23%|17%|25%|13%/);
    expect(dumpNoProfit).not.toContain('4.88');
    expect(dumpNoProfit).not.toContain('100 支');
    expect(dumpNoProfit).not.toContain('48 元/kg');
    expect(dumpNoProfit).not.toContain('水洗 3.5');

    // Case 2: WITH sensitive:profit, WITHOUT fabric cost
    const maskedProfitNoFabric = stripQuotationForAssistantReview(rawQuote, true, true, [rawQuote], true, false);
    const fabricDump = JSON.stringify({ a: maskedProfitNoFabric.approval, h: maskedProfitNoFabric.approvalHistory });
    expect(fabricDump).not.toContain('100 支');
    expect(fabricDump).not.toContain('48 元/kg');
    expect(fabricDump).not.toContain('水洗 3.5');
    expect(fabricDump).not.toContain('12 元/m');
  });

  it('BM2-05: fulfillment.procurement.decide rejects merged approval atomically before mutating earlier members or productions', () => {
    const s = makeState();
    const order = s.orders.find(o => o.type === 'garment' && o.governance?.status === 'approved') || s.orders[0];
    const line = s.orderLines.find(l => l.orderId === order.id)!;
    const sup = s.market.suppliers[0];
    sup.status = 'active';
    const basePo = {
      orderId: order.id,
      lineId: line.id,
      domain: 'garment' as const,
      kind: 'processing' as const,
      supplierId: sup.id,
      supplier: sup.name,
      description: line.name,
      unit: line.unit,
      price: 10,
      currency: 'CNY',
      due: '2027-01-20',
      terms: '月结',
      state: 'pending' as const,
      groupId: 'grp-bm2-1',
      groupCode: 'PO-GRP-BM2',
      requesterId: 'u-1',
      reviewerIds: ['u-2'],
      configVersions: { k1: 1 },
      fileIds: [],
    };
    const halfPlus = Math.floor(line.qty * 0.6) || line.qty;
    const p1 = { ...basePo, id: 'po-bm2-m1', code: 'PO-BM2-M1', quantity: halfPlus };
    const p2 = { ...basePo, id: 'po-bm2-m2', code: 'PO-BM2-M2', quantity: halfPlus }; // > line.qty!
    s.fulfillment.purchases = s.fulfillment.purchases.filter(x => x.lineId !== line.id);
    s.fulfillment.purchases.push(p1 as any, p2 as any);
    const prodCountBefore = s.productions.length;

    expect(() =>
      applyFulfillmentCommand(
        s,
        { type: 'fulfillment.procurement.decide', payload: { id: p1.id, decision: 'approved', note: '批准合并单' } },
        makeCtx({ actorId: 'u-2', actorName: '审批人', authority: { supplier: { k1: { version: 1, userIds: ['u-2'] } } } as any }),
      ),
    ).toThrow(/超过订单条目数量/);

    expect(p1.state).toBe('pending');
    expect(p2.state).toBe('pending');
    expect((p1 as any).decision).toBeUndefined();
    expect((p2 as any).decision).toBeUndefined();
    expect(s.productions.length).toBe(prodCountBefore);
  });

  it('BM2-06: market.quotation.document enforces 100-document cap before generating or appending files', () => {
    const s = makeState();
    const q = s.market.quotations[0];
    q.status = 'Draft';
    q.documents = Array.from({ length: 100 }, (_, i) => ({ id: `qdoc-${i}`, fileId: `qfile-${i}` } as any));
    s.settings.companyProfile = {
      ...(s.settings.companyProfile || {}),
      legalName: '演示贸易有限公司',
      englishName: 'Demo Trading Co.',
      address: '上海',
      email: 'ops@demo.local',
      phone: '021-12345678',
    } as any;

    expect(() =>
      prepareQuotationDocumentSnapshot(s, { id: q.id, draft: true }, makeCtx()),
    ).toThrow(/最多 100 份/);

    const filesBefore = s.files.length;
    expect(() =>
      applyMarketCommand(
        s,
        { type: 'market.quotation.document', payload: { id: q.id, draft: true } },
        makeCtx(),
      ),
    ).toThrow(/最多 100 份/);
    expect(s.files.length).toBe(filesBefore);
  });

  it('BM2-07: platform.claim.cancel does not pollute claim.cancelReason when withdrawClaimRecoveries fails', () => {
    const s = makeState();
    const claim: any = {
      id: 'clm-bm2-1',
      code: 'CLM-BM2-1',
      orderId: s.orders[0].id,
      customerId: s.customers[0].id,
      state: 'Processing',
      fileIds: [],
      dispositions: [],
      coordination: {
        notices: [],
        verifications: [],
        factories: [],
        recoveries: [{
          id: 'rec-1',
          code: 'REC-1',
          supplierId: s.market.suppliers[0].id,
          supplierName: s.market.suppliers[0].name,
          amount: 100,
          currency: 'USD',
          state: 'Settled',
          settled: 100,
          events: [],
        }],
      },
    };
    s.platform.claims.push(claim);

    expect(() =>
      applyPlatformCommand(
        s,
        { type: 'platform.claim.cancel', payload: { id: claim.id, reason: '客户撤诉' } },
        makeCtx(),
      ),
    ).toThrow();

    expect(claim.state).toBe('Processing');
    expect(claim.cancelReason).toBeUndefined();
  });

  it('BM2-08: claimInventory repair.return validates inputs before mutating trip.returned and rolls back stock/movements on failure', () => {
    let seq = 0;
    const whCtx: MistContext = {
      id: () => `bm2-inv-${++seq}`,
      now: '2026-10-13T08:00:00Z',
      actorId: 'u-wh',
      actorName: '仓管',
      can: scope => scope === 'inventory:write',
      consumeBusinessNumber: prefix => `${prefix}-2026-0001`,
    };
    const s = createMistState(whCtx, 'empty');
    s.orders.push({ id: 'order', type: 'garment' } as any);
    s.customers.push({ id: 'customer', name: '来源客户' } as any);
    s.market.suppliers.push({ id: 'factory', name: '外修工厂', type: '成衣加工', status: 'active' } as any);
    s.files.push({ id: 'proof', name: 'repair.pdf', mimeType: 'application/pdf', size: 1, storageKey: 'fixture/proof', createdAt: whCtx.now } as any);
    const source: PlatformClaimGoodsSource = {
      schemaVersion: 1, claimId: 'case', dispositionId: 'disposition', invoiceId: 'invoice', documentId: 'document',
      orderId: 'order', lineId: 'line', shipmentId: 'shipment', productionId: 'production', customerId: 'customer',
      currency: 'USD', name: 'Coat', style: 'A', unit: '件', quantity: 2, unitPrice: 15, sourceQuantity: 4, sourceAmount: 60, orderApprovedVersion: 1,
    };
    s.platform.claims.push({
      id: 'case', code: 'CLM-REPAIR', orderId: 'order', invoiceId: 'invoice', problem: '返修', fileIds: ['proof'],
      state: 'Processing', createdAt: whCtx.now,
      dispositions: [{
        id: 'disposition', kind: 'Repair', amount: 0, quantity: 2, unit: '件', returnDisposition: 'Repair',
        basis: '批准返修', fileIds: ['proof'], state: 'Executed', reviewDecision: 'approved',
        requesterId: 'u-1', reviewerId: 'u-2', submittedAt: whCtx.now,
        goodsSource: structuredClone(source),
        snapshot: JSON.stringify({ kind: 'Repair', amount: 0, quantity: 2, unit: '件', destination: 'Repair', basis: '批准返修', goodsSource: source }),
        goodsId: 'goods',
      }],
    } as any);
    s.platform.claimGoods.push({
      id: 'goods', claimId: 'case', dispositionId: 'disposition', orderId: 'order', quantity: 2, unit: '件',
      destination: 'Repair', source: structuredClone(source), state: 'AwaitingReturn', events: [],
    } as any);

    const homeWhId = String(applyClaimInventoryCommand(s, { type: 'fulfillment.claimInventory.warehouse.save', payload: { code: 'WH-H', name: '主仓', address: '上海', active: true } }, whCtx).id);
    const extWhId = String(applyClaimInventoryCommand(s, { type: 'fulfillment.claimInventory.warehouse.save', payload: { code: 'WH-E', name: '外修点', address: '苏州', active: true, supplierId: 'factory' } }, whCtx).id);
    createClaimReturnReceipt(s, 'goods', homeWhId, whCtx);
    const rec = applyClaimInventoryCommand(s, {
      type: 'fulfillment.claimInventory.receive',
      payload: { goodsId: 'goods', quantity: 2, unit: '件', warehouseId: homeWhId, location: 'A-1', batchNumber: 'LOT-A', ownership: 'Transferred', ownershipDate: '2026-10-13', ownershipEvidence: '客户货权', receivedAt: '2026-10-13', basis: '实收', fileIds: ['proof'] },
    }, whCtx);
    const trip = applyClaimInventoryCommand(s, {
      type: 'fulfillment.claimInventory.repair.dispatch',
      payload: { goodsId: 'goods', receivedEventId: String(rec.receivedEventId), supplierId: 'factory', warehouseId: extWhId, location: 'EXT-1', date: '2026-10-13', recipient: '李工', reference: 'OUT-1', basis: '送修', fileIds: ['proof'] },
    }, whCtx);

    const movementsBefore = s.fulfillment.stockMovements.length;
    expect(() =>
      applyClaimInventoryCommand(
        s,
        {
          type: 'fulfillment.claimInventory.repair.return',
          payload: { goodsId: 'goods', dispatchId: String(trip.id), date: '2026-10-13', recipient: '王仓管', reference: 'RET-1', basis: '   ', fileIds: ['proof'] },
        },
        whCtx,
      ),
    ).toThrow(/返库依据/);

    expect(s.platform.claimGoods[0].repairDispatches?.[0]?.returned).toBeUndefined();
    expect(s.fulfillment.stock.find(x => x.id === String(rec.stockId))?.warehouseId).toBe(extWhId);
    expect(s.fulfillment.stockMovements.length).toBe(movementsBefore);
  });
});
