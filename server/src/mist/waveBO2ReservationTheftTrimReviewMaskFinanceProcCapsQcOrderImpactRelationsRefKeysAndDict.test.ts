import { describe, expect, it, vi } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyFulfillmentCommand, consumeReservations, MAX_STOCK_MOVEMENTS } from '../shared/mistFulfillment';
import { assertOrderChangeAllowed } from '../shared/mistOrderChangeImpact';
import { applyMarketCommand } from '../shared/mistMarket';
import { getRiskReviews } from '../shared/mistRisk';
import { developmentReferenceReadKeys } from '../shared/mistDevelopmentSampleReferences';
import { createDataDictionaryService } from '../dictionaries/dataDictionaryService';
import { projectReviewTask, projectState } from './access';
import { erpReadKeys } from './repository';
import type { TokenPayload } from '../auth/jwt';

const NOW = '2026-12-30T10:00:00.000Z';

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `bo2-${++seq}`,
    actorId: 'u-admin',
    actorName: '管理员',
    now: NOW,
    can: () => true,
    members: [
      { id: 'u-admin', name: '管理员', active: true, groups: ['garment', 'fabric'] } as any,
      { id: 'u-reviewer', name: '审批主管', active: true, groups: ['garment', 'fabric'] } as any,
    ],
    ...overrides,
  };
}

function makeActor(permissions: string[]): TokenPayload {
  return {
    userId: 'u-viewer',
    username: 'viewer',
    email: 'viewer@demo.local',
    role: 'User',
    companyId: 'co-demo',
    permissions,
  } as unknown as TokenPayload;
}

describe('Wave BO2: reservation theft prevention, trim & review projection masks, finance/procurement terminal cap exemptions, QC atomicity, order line impact, relation guards/keys, ref keys & dictionary scope', () => {
  it('BO2-01: consumeReservations prevents cross-order reservation theft and preserves reservation state when position capacity fails', () => {
    const state = createMistState(makeCtx(), 'demo');
    const approvedOrder = state.orders.find(o => o.governance?.status === 'approved' && o.governance?.approvedSnapshot && !o.governance?.contract?.internalSupply)
      || state.orders.find(o => o.governance?.status === 'approved' && o.governance?.approvedSnapshot)!;
    if (approvedOrder.governance?.contract?.internalSupply) {
      approvedOrder.governance.contract.internalSupply = false;
      if (approvedOrder.governance.approvedSnapshot?.contract) approvedOrder.governance.approvedSnapshot.contract.internalSupply = false;
    }
    const lineA = state.orderLines.find(l => l.orderId === approvedOrder.id)!;
    const otherOrder = state.orders.find(o => o.id !== approvedOrder.id) || { id: 'ord-b' };
    const lineBId = state.orderLines.find(l => l.orderId === otherOrder.id)?.id || 'line-b';
    state.fulfillment.purchases.push({
      id: 'po-mat-bo2', code: 'PO-MAT-BO2', orderId: approvedOrder.id, lineId: lineA.id, supplierId: 'sup-bo2-1', supplier: '纱厂',
      kind: 'material', materialKind: 'fabric', currency: 'CNY', quantity: 100, received: 100, rejected: 0, price: 20, unit: lineA.unit, terms: 'TT', due: '2026-12-20', state: 'approved',
    } as any);
    state.productions.push({
      id: 'prd-a-bo2', code: 'PRD-A-BO2', orderId: approvedOrder.id, order: approvedOrder.code, lineId: lineA.id, name: '加工分支', factoryId: 'sup-bo2-2', factory: '染整厂',
      qty: 100, unit: lineA.unit, col: 'cut', pct: 0, due: '2027-01-10',
    } as any);
    state.fulfillment.productionFacts.push({
      productionId: 'prd-a-bo2', revision: 1, release: { releasedAt: NOW, releasedBy: '管理员' }, sizes: [{ size: 'M', quantity: 100 }],
    } as any);

    const rA = { id: 'res-a', orderId: approvedOrder.id, lineId: lineA.id, quantity: 30, issued: 0, actor: '管理员', at: NOW };
    const rB = { id: 'res-b', orderId: otherOrder.id, lineId: lineBId, quantity: 60, issued: 0, actor: '管理员', at: NOW };
    const stock: any = {
      id: 'st-bo2-1', purchaseId: '', orderId: approvedOrder.id, lineId: lineA.id, name: '坯布', unit: lineA.unit,
      quantity: 100, available: 100, onHand: 100, location: 'A1', owner: '公司', createdAt: NOW,
      positions: [{ location: 'A1', available: 35 }, { location: 'A2', available: 65 }],
      reservations: [rA, rB],
    };
    state.fulfillment.stock.push(stock);

    // 1) Order A only owns 30 reserved + 10 free = 40 max; requesting 50 must throw WITHOUT mutating rA.issued
    expect(() => consumeReservations(stock, 50, { orderId: approvedOrder.id, lineId: lineA.id })).toThrow(/可用量不足：已预留 90/);
    expect(rA.issued).toBe(0);
    expect(rB.issued).toBe(0);

    // 2) Position A1 only has 35 available -> ordinary issue of 36 must fail on position capacity BEFORE consumeReservations mutates any reservation
    expect(() =>
      applyFulfillmentCommand(state, {
        type: 'fulfillment.inventory.move',
        payload: { id: 'st-bo2-1', kind: 'issue', quantity: 36, sourceLocation: 'A1', location: '车间', person: '收料员', note: '领料' },
      }, makeCtx()),
    ).toThrow(/所选位置的可用数量不足/);
    expect(rA.issued).toBe(0);

    // 3) Direct consumeReservations for 40 succeeds: consumes 30 own reservation + 10 free
    consumeReservations(stock, 40, { orderId: approvedOrder.id, lineId: lineA.id });
    expect(rA.issued).toBe(30);
    expect(rB.issued).toBe(0);
  });

  it('BO2-02: strips trim supplierInformation across market products and frozen garment materialUses when actor lacks suppliers:read', () => {
    const state = createMistState(makeCtx(), 'demo');
    const trimProd: any = {
      id: 'prd-trim-1',
      sku: 'TRM-SEC-01',
      name: '定制金属扣',
      category: 'trimming',
      season: 'AW26',
      composition: '铜合金',
      specification: '18mm',
      color: '枪黑',
      unit: '粒',
      status: 'active',
      fileIds: [],
      note: '',
      specs: {},
      sources: [],
      priceHistory: [],
      trimProfile: {
        category: 'other',
        parameters: {
          customName: '暗门襟四合扣',
          supplierInformation: '绝密五金制造厂 · 专线 0512-88889999',
        },
      },
      materialUses: [
        {
          id: 'mu-prod-1',
          position: '门襟',
          consumption: '6',
          nature: 'existing',
          selectedAt: NOW,
          selectedBy: '管理员',
          catalog: {
            id: 'prd-trim-1',
            sku: 'TRM-SEC-01',
            name: '定制金属扣',
            supplierCode: 'SUP-ART-99',
            composition: '铜合金',
            specification: '18mm',
            color: '枪黑',
            unit: '粒',
            specs: {},
            fileIds: [],
            profile: {
              category: 'other',
              parameters: {
                customName: '暗门襟四合扣',
                supplierInformation: '绝密五金制造厂 · 专线 0512-88889999',
              },
            },
          },
        },
      ],
      createdAt: NOW,
      updatedAt: NOW,
    };
    state.market.products.push(trimProd);
    if (state.versions[0]) {
      state.versions[0].materialUses = structuredClone(trimProd.materialUses);
    }

    const noSupplierViewer = makeActor(['products:read', 'development:read']);
    const projectedHidden = projectState(state, noSupplierViewer, () => createMistState(makeCtx(), 'empty'), 'u-owner').state;
    const hiddenTrim = projectedHidden.market.products.find(p => p.id === 'prd-trim-1')!;
    expect(hiddenTrim.trimProfile?.parameters.customName).toBe('暗门襟四合扣');
    expect(hiddenTrim.trimProfile?.parameters.supplierInformation).toBeUndefined();
    expect(hiddenTrim.materialUses?.[0]?.catalog.supplierCode).toBe('');
    expect(hiddenTrim.materialUses?.[0]?.catalog.profile?.parameters.supplierInformation).toBeUndefined();
    if (projectedHidden.versions[0]) {
      expect(projectedHidden.versions[0].materialUses?.[0]?.catalog.profile?.parameters.supplierInformation).toBeUndefined();
    }

    const withSupplierViewer = makeActor(['products:read', 'development:read', 'suppliers:read']);
    const projectedVisible = projectState(state, withSupplierViewer, () => createMistState(makeCtx(), 'empty'), 'u-owner').state;
    const visibleTrim = projectedVisible.market.products.find(p => p.id === 'prd-trim-1')!;
    expect(visibleTrim.trimProfile?.parameters.supplierInformation).toContain('绝密五金制造厂');
    expect(visibleTrim.materialUses?.[0]?.catalog.profile?.parameters.supplierInformation).toContain('绝密五金制造厂');

    // BO-A5 backend parity: saving other fields without suppliers:read preserves hidden supplierInformation & blocks spoofing
    const noSupplierWriterCtx = makeCtx({ can: perm => perm !== 'suppliers:read' });
    expect(() =>
      applyMarketCommand(state, {
        type: 'market.product.trimProfile.save',
        payload: { productId: 'prd-trim-1', category: 'other', parameters: { customName: '改名扣', supplierInformation: '注入供应商' } },
      } as any, noSupplierWriterCtx),
    ).toThrow(/供应信息/);
    applyMarketCommand(state, {
      type: 'market.product.trimProfile.save',
      payload: { productId: 'prd-trim-1', category: 'other', parameters: { customName: '改名暗扣' } },
    } as any, noSupplierWriterCtx);
    expect(trimProd.trimProfile.parameters.customName).toBe('改名暗扣');
    expect(trimProd.trimProfile.parameters.supplierInformation).toContain('绝密五金制造厂');
  });

  it('BO2-03: projectReviewTask masks order factory/supplier names and risk supplier/cost/profit details per actor scopes', () => {
    const state = createMistState(makeCtx(), 'demo');
    const order = state.orders[0];
    state.productions.push({
      id: 'prd-sec-1', code: 'PRD-SEC-1', orderId: order.id, order: order.code, lineId: state.orderLines[0]?.id || 'ol-1',
      name: '风衣大货', factoryId: 'sup-sec-1', factory: '绝密精工制衣一厂', qty: 200, unit: '件', col: 'sew', pct: 50, due: '2027-01-15',
    } as any);
    state.fulfillment.purchases.push({
      id: 'po-sec-1', code: 'PO-SEC-1', orderId: order.id, lineId: state.orderLines[0]?.id || 'ol-1',
      supplierId: 'sup-sec-2', supplier: '绝密经编印染总厂', kind: 'material', currency: 'CNY', quantity: 500, received: 100, rejected: 0, price: 32.5, unit: '米', terms: 'TT', due: '2027-01-05', state: 'approved',
    } as any);

    const orderTask: any = {
      id: 'order:round-sec-1',
      kind: 'order',
      entityId: order.id,
      title: `订单变更审批 · ${order.code}`,
      requesterId: 'u-1',
      reviewerIds: ['u-reviewer'],
      status: 'pending',
      submittedAt: NOW,
      requiredPermission: 'orders:approve',
      target: { view: 'orders/detail', id: order.id },
      details: [
        { label: '受影响生产', value: 'PRD-SEC-1（绝密精工制衣一厂 · 已完工 0）' },
        { label: '受影响采购', value: 'PO-SEC-1（绝密经编印染总厂 · 单价 32.50 CNY）' },
      ],
      decision: { by: '审批主管', at: NOW, note: '已与绝密精工制衣一厂核对排期，采购价 32.50 CNY 不变' },
    };
    const restrictedOrderActor = makeActor(['orders:read', 'orders:approve']);
    const maskedOrderTask = projectReviewTask(state, orderTask, restrictedOrderActor, null);
    const serializedOrderTask = JSON.stringify(maskedOrderTask);
    expect(serializedOrderTask).not.toContain('绝密精工制衣一厂');
    expect(serializedOrderTask).not.toContain('绝密经编印染总厂');
    expect(serializedOrderTask).not.toContain('32.50');

    state.market.suppliers.push({
      id: 'sup-sec-2', code: 'SUP-SEC-2', name: '绝密经编印染总厂', type: '面料供应商', country: 'CN', address: '',
      capabilities: [], capacity: 0, capacityUnit: '米', leadDays: 10, status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW,
    } as any);
    state.platform.risks.push({
      id: 'risk-sec-1',
      orderId: order.id,
      title: '绝密经编印染总厂 加工损耗超出约定',
      level: 'critical',
      basis: '超出 35 米，建议扣款 CNY 1280.50；报价总成本 4500.00 USD，预计毛利率 19.8%',
      owner: '管理员',
      ownerId: 'u-admin',
      state: 'Escalated',
      resolution: '',
      createdAt: NOW,
      type: 'quality',
      source: { kind: 'supplier', id: 'sup-sec-2', label: '绝密经编印染总厂' },
      escalations: [
        {
          id: 'esc-sec-1',
          approver: '部门主管',
          reason: '与绝密经编印染总厂协商豁免建议扣款 CNY 1280.50，维持毛利率 19.8%',
          requestedBy: '管理员',
          requestedAt: NOW,
          decision: 'approved',
          decisionNote: '同意对绝密经编印染总厂按建议扣款 CNY 1280.50 豁免，核定总成本 4500.00 USD、毛利率 19.8%',
          decidedBy: '审批主管',
          decidedAt: NOW,
          action: 'waive',
          requesterId: 'u-admin',
          reviewerIds: ['u-reviewer'],
          level: 'critical',
          snapshot: [
            { label: '来源', value: '绝密经编印染总厂' },
            { label: '事实与依据', value: '超出 35 米，建议扣款 CNY 1280.50；总成本 4500.00 USD；毛利率 19.8%' },
            { label: '毛利率', value: '19.8%' },
          ],
        },
      ],
    } as any);

    const riskReview = getRiskReviews(state).find(t => t.id === 'risk:esc-sec-1')!;
    expect(riskReview).toBeDefined();
    const restrictedRiskActor = makeActor(['risk:read', 'risk:write']);
    const maskedRiskTask = projectReviewTask(state, riskReview, restrictedRiskActor, null);
    const serializedRiskTask = JSON.stringify(maskedRiskTask);
    expect(serializedRiskTask).not.toContain('绝密经编印染总厂');
    expect(serializedRiskTask).not.toContain('1280.50');
    expect(serializedRiskTask).not.toContain('4500.00');
    expect(serializedRiskTask).not.toContain('19.8%');

    // BO-B1 & BO-B2: approval notifications/events using order:roundId & risk:escalationId without entityId also redact factory/deduction/cost
    const roundId = order.governance?.rounds?.[0]?.id || 'rnd-bo2-b1';
    order.governance = {
      ...(order.governance || { status: 'pending', contract: { kind: 'customer' } }),
      rounds: [...(order.governance?.rounds || []), { id: roundId } as any],
    } as any;
    state.notifications = [
      { id: 'n-ord-b1', title: '订单审批 · 绝密精工制衣一厂排产', detail: '采购单价 32.50 CNY · 毛利率 19.8%', target: { view: 'approvals', id: `order:${roundId}` }, read: false, at: NOW } as any,
      { id: 'n-rsk-b2', title: '风险豁免 · 绝密经编印染总厂', detail: '建议扣款 CNY 1280.50 · 总成本 4500.00 USD', target: { view: 'approvals', id: 'risk:esc-sec-1' }, read: false, at: NOW } as any,
    ];
    const projectedNotifs = projectState(state, makeActor(['orders:read', 'risk:read']), () => createMistState(makeCtx(), 'empty'), 'u-owner').state.notifications || [];
    const notifJson = JSON.stringify(projectedNotifs);
    expect(notifJson).not.toContain('绝密精工制衣一厂');
    expect(notifJson).not.toContain('绝密经编印染总厂');
    expect(notifJson).not.toContain('1280.50');
    expect(notifJson).not.toContain('4500.00');
    expect(notifJson).not.toContain('19.8%');
  });

  it('BO2-04: finance.reconcile and finance.advance.apply exempt 50k cap on final full clearing and atomically roll back failed batches', () => {
    const state = createMistState(makeCtx(), 'empty');
    state.customers.push({ id: 'cus-1', code: 'CUS-1', name: 'Crown Retail', currency: 'USD', creditLimit: 0, owner: '管理员', ownerId: 'u-admin' } as any);
    state.orders.push({ id: 'ord-1', code: 'SO-FIN-1', customerId: 'cus-1', customer: 'Crown Retail', type: 'garment', currency: 'USD', amount: 1000, createdAt: NOW, due: '2027-02-01', progress: 0, state: '执行中', tone: 'accent', owner: '管理员', ownerId: 'u-admin', governance: { status: 'approved', contract: { kind: 'customer' } } } as any);
    state.invoices.push(
      { id: 'inv-1', code: 'INV-FIN-1', orderId: 'ord-1', customerId: 'cus-1', customer: 'Crown Retail', amount: 300, open: 300, currency: 'USD', status: '待收款', financeStatus: 'confirmed', due: '2027-01-15', createdAt: NOW } as any,
      { id: 'inv-2', code: 'INV-FIN-2', orderId: 'ord-1', customerId: 'cus-1', customer: 'Crown Retail', amount: 200, open: 200, currency: 'USD', status: '待收款', financeStatus: 'confirmed', due: '2027-01-20', createdAt: NOW } as any,
    );
    state.receipts.push({ id: 'rcp-1', code: 'RCP-FIN-1', payer: 'Crown Retail', amount: 500, remaining: 500, currency: 'USD', date: '2026-12-29', confidence: 95, ref: 'WIRE-1' } as any);

    // Atomic batch rollback check: first item valid (100 <= 300), second item exceeds invoice open (250 > 200)
    const beforeEventsLen = state.events.length;
    expect(() =>
      applyMistCommand(state, {
        type: 'finance.reconcile',
        payload: {
          receiptId: 'rcp-1',
          lines: [
            { invoiceId: 'inv-1', amount: 100 },
            { invoiceId: 'inv-2', amount: 250 },
          ],
        },
      }, makeCtx()),
    ).toThrow(/核销金额超出可分配余额/);
    expect(state.allocations.length).toBe(0);
    expect(state.invoices[0].open).toBe(300);
    expect(state.receipts[0].remaining).toBe(500);
    expect(state.events.length).toBe(beforeEventsLen);

    // Fill allocations with unrelated dummy records to hit 50,000 cap
    state.allocations = Array.from({ length: 50000 }, (_, idx) => ({
      id: `alloc-pad-${idx}`, receiptId: 'rcp-other', invoiceId: 'inv-other', amount: 1, currency: 'USD', createdAt: NOW, actor: '管理员',
    })) as any;

    // Partial allocation (100 < 300 and 100 < 500) is still blocked by 50,000 cap
    expect(() =>
      applyMistCommand(state, {
        type: 'finance.reconcile',
        payload: { receiptId: 'rcp-1', invoiceId: 'inv-1', amount: 100 },
      }, makeCtx()),
    ).toThrow(/应收核销台账已达上限/);
    expect(state.allocations.length).toBe(50000);

    // Final full clearing of inv-1 (300 === inv-1.open) is exempted so open receivables never deadlock at cap
    const afterReconcile = applyMistCommand(state, {
      type: 'finance.reconcile',
      payload: { receiptId: 'rcp-1', invoiceId: 'inv-1', amount: 300 },
    }, makeCtx()).state;
    expect(afterReconcile.invoices[0].open).toBe(0);
    expect(afterReconcile.receipts[0].remaining).toBe(200);

    // Advance apply final full clearing of inv-2 (200 === inv-2.open && 200 === remaining advance) also succeeds at >=50,000 cap
    afterReconcile.receipts.push({ id: 'rcp-2', code: 'RCP-FIN-2', payer: 'Crown Retail', amount: 200, remaining: 200, currency: 'USD', date: '2026-12-29', confidence: 95, ref: 'WIRE-2' } as any);
    const afterAssign = applyMistCommand(afterReconcile, {
      type: 'funding.assign',
      payload: { receiptId: 'rcp-2', customerId: 'cus-1', orderId: 'ord-1', amount: 200, note: '定金归属' },
    }, makeCtx());
    const assignmentId = (afterAssign.result as any).id || afterAssign.state.orderFunding!.assignments[0].id;
    const afterAdvance = applyMistCommand(afterAssign.state, {
      type: 'finance.advance.apply',
      payload: { assignmentId },
    }, makeCtx()).state;
    expect(afterAdvance.invoices[1].open).toBe(0);
  });

  it('BO2-05: exempts procurement.rejectReceived and final full-clearing procurement.receive from ledger caps while blocking partial receipts at cap', () => {
    const state = createMistState(makeCtx(), 'demo');
    state.fulfillment.warehouses = [{ id: 'wh-1', code: 'WH-01', name: '主仓', kind: 'self', active: true, createdAt: NOW, updatedAt: NOW }] as any;
    const approvedFabricOrder = state.orders.find(o => o.type === 'fabric' && o.governance?.status === 'approved' && o.governance?.approvedSnapshot)
      || state.orders.find(o => o.governance?.status === 'approved' && o.governance?.approvedSnapshot)!;
    const orderLine = state.orderLines.find(l => l.orderId === approvedFabricOrder.id)!;
    const isGarment = approvedFabricOrder.type === 'garment';
    state.fulfillment.purchases = [{
      id: 'po-bo2-5', code: 'PO-BO2-5', orderId: approvedFabricOrder.id, lineId: orderLine.id, supplierId: 'sup-1', supplier: '棉纺厂',
      kind: 'material', materialKind: isGarment ? 'trim' : 'fabric', currency: 'CNY', quantity: 100, received: 60, rejected: 0, price: 10, unit: '米', terms: 'TT', due: '2027-01-10', state: 'approved',
      offlineSend: { at: NOW, actor: '管理员', channel: '邮件' },
      supplierConfirmation: { at: NOW, actor: '管理员', contact: '李厂长' },
    } as any];
    state.fulfillment.receipts = [
      { id: 'rc-0', purchaseId: 'po-bo2-5', quantity: 60, rejected: 0, destination: 'warehouse', location: '主仓/A1', date: '2026-12-28', evidence: '首批准入', fileIds: [], actor: '管理员', createdAt: NOW } as any,
      ...Array.from({ length: 29999 }, (_, i) => ({ id: `rc-pad-${i}`, purchaseId: 'po-other', quantity: 1, rejected: 0, destination: 'warehouse', location: 'A', date: '2026-12-01', evidence: 'x', fileIds: [], actor: '管理员', createdAt: NOW } as any)),
    ];
    state.fulfillment.stock = [
      { id: 'st-0', purchaseId: 'po-bo2-5', receiptId: 'rc-0', orderId: approvedFabricOrder.id, lineId: orderLine.id, name: '辅料带', unit: '米', quantity: 60, available: 60, onHand: 60, location: '主仓/A1', positions: [{ location: '主仓/A1', available: 60 }], owner: '公司', createdAt: NOW } as any,
      ...Array.from({ length: 19999 }, (_, i) => ({ id: `st-pad-${i}`, orderId: 'ord-other', lineId: 'ol-other', name: 'x', unit: '米', quantity: 1, available: 1, location: 'A', owner: '公司', createdAt: NOW } as any)),
    ];
    state.fulfillment.stockMovements = Array.from({ length: MAX_STOCK_MOVEMENTS }, (_, i) => ({
      id: `mv-pad-${i}`, stockId: 'st-pad-0', kind: 'receive', quantity: 1, location: 'A', person: 'x', note: 'x', at: NOW, actor: '管理员',
    })) as any;

    const lotFields = isGarment ? {} : { dyeLot: 'DL-1', rolls: [{ roll: 'R1', quantity: 10 }] };
    const lotFieldsFinal = isGarment ? {} : { dyeLot: 'DL-2', rolls: [{ roll: 'R2', quantity: 40 }] };

    // 1) Partial receipt (10 < remaining 40) is blocked by cap
    expect(() =>
      applyFulfillmentCommand(state, {
        type: 'fulfillment.procurement.receive',
        payload: { id: 'po-bo2-5', quantity: 10, rejected: 0, destination: 'warehouse', warehouseId: 'wh-1', location: 'A2', date: '2026-12-30', evidence: '部分到货', fileIds: [], ...lotFields },
      }, makeCtx()),
    ).toThrow(/已达上限/);

    // 2) Final full-clearing receipt (60 + 40 === 100) is exempted from caps so in-flight PO can complete
    applyFulfillmentCommand(state, {
      type: 'fulfillment.procurement.receive',
      payload: { id: 'po-bo2-5', quantity: 40, rejected: 0, destination: 'warehouse', warehouseId: 'wh-1', location: 'A2', date: '2026-12-30', evidence: '尾数到齐', fileIds: [], ...lotFieldsFinal },
    }, makeCtx());
    expect(state.fulfillment.purchases[0].received).toBe(100);

    // 3) Quality-correction rejectReceived is also exempted at cap
    applyFulfillmentCommand(state, {
      type: 'fulfillment.procurement.rejectReceived',
      payload: { receiptId: 'rc-0', quantity: 5, sourceLocation: '主仓/A1', location: '退货隔离区', evidence: '复检色差转拒收' },
    }, makeCtx());
    expect(state.fulfillment.purchases[0].received).toBe(95);

    // 4) BO-B4: Single-shot 100% full receipt on a fresh approved & supplier-confirmed PO (received === 0) is also exempted at cap
    state.fulfillment.purchases.push({
      id: 'po-bo2-oneshot', code: 'PO-BO2-ONE', orderId: approvedFabricOrder.id, lineId: orderLine.id, supplierId: 'sup-1', supplier: '棉纺厂',
      kind: 'material', materialKind: isGarment ? 'trim' : 'fabric', currency: 'CNY', quantity: 50, received: 0, rejected: 0, price: 10, unit: '米', terms: 'TT', due: '2027-01-10', state: 'approved',
      offlineSend: { at: NOW, actor: '管理员', channel: '邮件' },
      supplierConfirmation: { at: NOW, actor: '管理员', contact: '李厂长' },
    } as any);
    const lotOneShot = isGarment ? {} : { dyeLot: 'DL-ONE', rolls: [{ roll: 'R-ONE', quantity: 50 }] };
    applyFulfillmentCommand(state, {
      type: 'fulfillment.procurement.receive',
      payload: { id: 'po-bo2-oneshot', quantity: 50, rejected: 0, destination: 'warehouse', warehouseId: 'wh-1', location: 'A3', date: '2026-12-30', evidence: '一次性全额到货', fileIds: [], ...lotOneShot },
    }, makeCtx());
    expect(state.fulfillment.purchases[1].received).toBe(50);
  });

  it('BO2-06: fulfillment.qc.report and fulfillment.qc.continue reject closed production branch or closed order before any partial mutation', () => {
    const state = createMistState(makeCtx(), 'empty');
    state.orders.push({ id: 'ord-qc', code: 'SO-QC-1', customerId: 'c-1', customer: '客户', type: 'garment', currency: 'USD', amount: 1000, createdAt: NOW, due: '2027-02-01', progress: 0, state: '执行中', tone: 'accent', owner: '管理员', ownerId: 'u-admin', governance: { status: 'approved', contract: { kind: 'customer' } } } as any);
    state.orderLines.push({ id: 'ol-qc', orderId: 'ord-qc', name: '外套', style: 'ST-QC', color: '黑', qty: 100, unit: '件', price: 10 } as any);
    state.productions.push({
      id: 'prd-closed', code: 'PRD-QC-1', orderId: 'ord-qc', order: 'SO-QC-1', lineId: 'ol-qc', name: '外套大货',
      factoryId: 'sup-1', factory: '一厂', qty: 100, unit: '件', col: 'sew', pct: 30, due: '2027-01-20',
      closed: { reason: '转厂关闭', at: NOW, actor: '管理员' },
    } as any);
    state.fulfillment.samples.push({
      id: 'smp-qc-1', code: 'SMP-QC-1', name: '产前样', domain: 'garment', role: 'pp', quantity: 2, available: 2, unit: '件',
      location: '样衣间', source: { kind: 'orderLine', orderId: 'ord-qc', lineId: 'ol-qc', productionId: 'prd-closed' }, createdAt: NOW,
    } as any);
    const sampleTask: any = {
      id: 'qct-smp-1', code: 'QC-SMP-1', source: { kind: 'orderLine', orderId: 'ord-qc', lineId: 'ol-qc', productionId: 'prd-closed' },
      domain: 'garment', kind: 'sample', sampleId: 'smp-qc-1', factory: '一厂', location: '样衣室', contact: '李工', due: '2026-12-30',
      requestedBy: '管理员', assignee: '管理员', assigneeId: 'u-admin', state: 'working', reportIds: [], createdAt: NOW,
    };
    state.fulfillment.qcTasks.push(sampleTask);

    expect(() =>
      applyFulfillmentCommand(state, {
        type: 'fulfillment.qc.report',
        payload: { id: 'qct-smp-1', domain: 'garment', result: 'pass', reviewedAt: NOW, opinion: '合格', report: 'RPT-001', location: '样衣室', measurements: [], fileIds: [] },
      }, makeCtx()),
    ).toThrow(/生产分支.*关闭|不可用/);
    expect(state.fulfillment.qcReports.length).toBe(0);
    expect(sampleTask.reportIds.length).toBe(0);
    expect(sampleTask.state).toBe('working');

    // Now test fulfillment.qc.continue when order becomes cancelled
    state.orders[0].governance = { status: 'cancelled', contract: { kind: 'customer' } } as any;
    state.fulfillment.qcReports.push({
      id: 'qr-1', taskId: 'qct-inc-1', location: '主仓', result: 'conditional', report: 'RPT-002', opinion: '轻微色差',
      measurements: [], fileIds: [], reviewer: '管理员', reviewedAt: NOW, scopeRevision: 1, sizeChecks: [],
    } as any);
    const incomingTask: any = {
      id: 'qct-inc-1', code: 'QC-INC-1', source: { kind: 'orderLine', orderId: 'ord-qc', lineId: 'ol-qc' },
      domain: 'garment', kind: 'incoming', incoming: { receiptId: 'rc-1', stockId: 'st-1', quantity: 50, unit: '件', name: '外套' },
      factory: '一厂', location: '主仓', contact: '李工', due: '2026-12-30',
      requestedBy: '管理员', assignee: '管理员', assigneeId: 'u-admin', state: 'awaiting_business', reportIds: ['qr-1'],
      businessContinued: { reportId: 'qr-0', actor: '旧记录', at: NOW, note: '旧恢复' },
      createdAt: NOW,
    };
    state.fulfillment.qcTasks.push(incomingTask);

    expect(() =>
      applyFulfillmentCommand(state, {
        type: 'fulfillment.qc.continue',
        payload: { id: 'qct-inc-1', note: '客户同意接收' },
      }, makeCtx()),
    ).toThrow(/取消/);
    expect(incomingTask.state).toBe('awaiting_business');
    expect(incomingTask.businessContinued.reportId).toBe('qr-0');
    expect(incomingTask.businessHistory).toBeUndefined();
  });

  it('BO2-07: assertOrderChangeAllowed blocks order line removal when active rfqs, internalDeliveries, or non-archived BOMs reference the line', () => {
    const state = createMistState(makeCtx(), 'empty');
    const order: any = { id: 'ord-chg', code: 'SO-CHG-1', currency: 'USD' };
    state.orders.push(order);
    state.orderLines.push(
      { id: 'ol-keep', orderId: 'ord-chg', name: '保留款', style: 'ST-1', color: '白', qty: 100, unit: '件', price: 20 } as any,
      { id: 'ol-del', orderId: 'ord-chg', name: '待删款', style: 'ST-2', color: '黑', qty: 50, unit: '件', price: 30 } as any,
    );
    const proposedKeepOnly = [{ id: 'ol-keep', name: '保留款', style: 'ST-1', color: '白', qty: 100, unit: '件', price: 20 }];

    state.rfqs = [{ id: 'rfq-1', code: 'RFQ-1', orderId: 'ord-chg', lineId: 'ol-del', state: 'open' } as any];
    expect(() => assertOrderChangeAllowed(state, order, proposedKeepOnly as any, 'USD')).toThrow(/询价（1 项）/);

    state.rfqs[0].state = 'cancelled';
    state.internalDeliveries = [{ id: 'idel-1', orderId: 'ord-chg', lineId: 'ol-del' } as any];
    expect(() => assertOrderChangeAllowed(state, order, proposedKeepOnly as any, 'USD')).toThrow(/内部交付（1 项）/);

    state.internalDeliveries[0].cancelled = { at: NOW, actor: '管理员' } as any;
    state.platform.boms = [{ id: 'bom-1', code: 'BOM-1', orderId: 'ord-chg', lineId: 'ol-del', state: 'Draft' } as any];
    expect(() => assertOrderChangeAllowed(state, order, proposedKeepOnly as any, 'USD')).toThrow(/物料清单（1 项）/);

    state.platform.boms[0].state = 'Archived';
    expect(() => assertOrderChangeAllowed(state, order, proposedKeepOnly as any, 'USD')).not.toThrow();

    // BO-B5: erpReadKeys for order.governance.saveDraft / submit / decide include boms, rfqs, and internalDeliveries
    const submitKeys = erpReadKeys(state, { type: 'order.governance.submit', payload: { orderId: 'ord-chg' } } as any);
    const decideKeys = erpReadKeys(state, { type: 'order.governance.decide', payload: { orderId: 'ord-chg' } } as any);
    for (const ks of [submitKeys, decideKeys]) {
      expect(ks).toEqual(expect.arrayContaining([
        ['k:rfqs', 'i:rfq-1'],
        ['k:internalDeliveries', 'i:idel-1'],
        ['k:platform', 'k:boms', 'i:bom-1'],
      ]));
    }
  });

  it('BO2-08: blocks archived supplier relation merge, rolls back orphan customer relation on failed linkCustomer, and populates relation erpReadKeys', () => {
    const state = createMistState(makeCtx(), 'empty');
    state.customers.push(
      { id: 'cus-active', code: 'CUS-A', name: 'Active Buyer', currency: 'USD', creditLimit: 0, owner: '管理员', ownerId: 'u-admin' } as any,
      { id: 'cus-no-rel', code: 'CUS-B', name: 'Fresh Buyer', currency: 'USD', creditLimit: 0, owner: '管理员', ownerId: 'u-admin' } as any,
    );
    state.market.suppliers.push(
      { id: 'sup-arch', code: 'SUP-ARCH', name: 'Archived Mill', type: '面料供应商', country: 'CN', address: '', capabilities: [], capacity: 0, capacityUnit: '米', leadDays: 7, status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
      { id: 'sup-paused', code: 'SUP-PAUSE', name: 'Paused Mill', type: '面料供应商', country: 'CN', address: '', capabilities: [], capacity: 0, capacityUnit: '米', leadDays: 7, status: 'paused', blockReason: '整改暂停', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
    );
    state.market.relations.push(
      { id: 'rel-cus-a', name: 'Active Buyer', category: 'Customer', customerId: 'cus-active', supplierId: '', country: 'US', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
      { id: 'rel-sup-arch', name: 'Archived Mill', category: 'Supplier', customerId: '', supplierId: 'sup-arch', country: 'CN', address: '', aliases: [], status: 'archived', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
      { id: 'rel-sup-paused', name: 'Paused Mill', category: 'Supplier', customerId: '', supplierId: 'sup-paused', country: 'CN', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
    );

    // 1) Initiating linkCustomer FROM an archived supplier relation is rejected while customer-side linkSupplier preserves archived source provenance
    expect(() =>
      applyMarketCommand(state, {
        type: 'market.relation.linkCustomer',
        payload: { id: 'rel-sup-arch', customerId: 'cus-active' },
      }, makeCtx()),
    ).toThrow(/该供应商的关系档案已归档/);

    // 2) linkCustomer on paused supplier must roll back the auto-created customer relation for cus-no-rel
    const relationsBefore = state.market.relations.length;
    const eventsBefore = state.events.length;
    expect(() =>
      applyMarketCommand(state, {
        type: 'market.relation.linkCustomer',
        payload: { id: 'rel-sup-paused', customerId: 'cus-no-rel' },
      }, makeCtx()),
    ).toThrow(/暂停/);
    expect(state.market.relations.length).toBe(relationsBefore);
    expect(state.market.relations.some(r => r.customerId === 'cus-no-rel')).toBe(false);
    expect(state.events.length).toBe(eventsBefore);

    // 3) erpReadKeys covers relation status / link / unlink / screening
    const statusKeys = erpReadKeys(state, { type: 'market.relation.status', payload: { id: 'rel-cus-a', status: 'archived' } } as any);
    expect(statusKeys).toEqual(expect.arrayContaining([
      ['k:market', 'k:relations', 'i:rel-cus-a'],
      ['k:orders'],
      ['k:invoices'],
      ['k:payables'],
      ['k:fulfillment', 'k:purchases'],
    ]));
    const linkKeys = erpReadKeys(state, { type: 'market.relation.linkCustomer', payload: { id: 'rel-sup-arch', customerId: 'cus-active' } } as any);
    expect(linkKeys).toEqual(expect.arrayContaining([
      ['k:market', 'k:relations', 'i:rel-sup-arch'],
      ['k:customers', 'i:cus-active'],
      ['k:contacts'],
      ['k:files'],
    ]));

    // BO-B6: unlinkSupplier also blocks archived dual-identity relation
    state.market.relations.push({
      id: 'rel-dual-arch', name: 'Archived Dual', category: 'Customer', customerId: 'cus-active', supplierId: 'sup-arch',
      country: 'CN', address: '', aliases: [], status: 'archived', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW,
    } as any);
    expect(() =>
      applyMarketCommand(state, {
        type: 'market.relation.unlinkSupplier',
        payload: { id: 'rel-dual-arch', reason: '试图从已归档档案拆分' },
      }, makeCtx()),
    ).toThrow(/已归档/);
    const screeningKeys = erpReadKeys(state, { type: 'market.relation.screening', payload: { id: 'rel-cus-a', fileIds: ['f-scr-1'] } } as any);
    expect(screeningKeys).toEqual(expect.arrayContaining([
      ['k:market', 'k:relations', 'i:rel-cus-a'],
      ['k:files', 'i:f-scr-1'],
      ['k:customers', 'i:cus-active'],
    ]));
  });

  it('BO2-09: developmentReferenceReadKeys guards malformed payloads and includes versionIds, billing, round, and sampleMovements on dispatch', () => {
    const state = createMistState(makeCtx(), 'demo');
    const dev = state.devs[0];
    const ver = state.versions.find(v => dev.versionIds.includes(v.id)) || state.versions[0];

    expect(() => developmentReferenceReadKeys(state, { type: 'development.reference.dispatch', payload: null } as any)).not.toThrow();
    expect(developmentReferenceReadKeys(state, { type: 'development.reference.dispatch', payload: null } as any)).toEqual([['k:devs']]);
    expect(() => developmentReferenceReadKeys(state, { type: 'development.reference.return', payload: { devId: dev.id, items: [null, 'bad'] } } as any)).not.toThrow();

    const keys = developmentReferenceReadKeys(state, {
      type: 'development.reference.dispatch',
      payload: { devId: dev.id, taskVersionId: ver.id, items: [{ referenceId: 'ref-1', quantity: 1 }] },
    } as any);
    expect(keys).toEqual(expect.arrayContaining([
      ['k:devs', 'i:' + dev.id, 'k:closure'],
      ['k:devs', 'i:' + dev.id, 'k:versionIds'],
      ['k:devs', 'i:' + dev.id, 'k:billing'],
      ['k:versions', 'i:' + ver.id],
      ['k:fulfillment', 'k:sampleMovements'],
      ...(ver.roundId ? [['k:rounds', 'i:' + ver.roundId]] : [['k:rounds']]),
    ]));
  });

  it('BO2-10: dataDictionaryService.getByCode queries scoped findMany first without calling findUnique({ where: { code: undefined } })', async () => {
    const findUnique = vi.fn(async ({ where }: any) => {
      if (!where?.code) throw new Error('PrismaClientValidationError: where.code must not be undefined');
      return {
        id: 'dict-global-1',
        code: where.code,
        name: '全局品类字典',
        category: 'product',
        scope: 'global',
        isSystem: true,
        version: 1,
        entries: [{ value: 'coat', label: '大衣' }],
        updatedAt: BigInt(100),
      };
    });
    const findMany = vi.fn(async () => [
      {
        id: 'dict-co-1',
        code: 'garment_category',
        name: '租户品类字典',
        category: 'product',
        scope: 'company:co-1',
        isSystem: false,
        version: 2,
        entries: [{ value: 'parka', label: '派克大衣' }],
        updatedAt: BigInt(200),
      },
    ]);
    const fakeDb: any = {
      dataDictionaryHistory: {},
      dataDictionary: { findUnique, findMany },
    };
    const svc = createDataDictionaryService();

    const scopedHit = await svc.getByCode('garment_category', fakeDb, { scope: 'company:co-1', skipCache: true });
    expect(scopedHit?.id).toBe('dict-co-1');
    expect(findMany).toHaveBeenCalledWith({ where: { code: 'garment_category', scope: 'company:co-1' }, orderBy: { id: 'asc' }, take: 1 });
    expect(findUnique).not.toHaveBeenCalled();

    findMany.mockResolvedValueOnce([]);
    const fallbackGlobal = await svc.getByCode('garment_category', fakeDb, { scope: 'company:co-2', skipCache: true });
    expect(fallbackGlobal?.id).toBe('dict-global-1');
    expect(findUnique).toHaveBeenCalledWith({ where: { code: 'garment_category' } });

    // BO-B7: findUnique returning a non-global private scope row must NOT leak across scopes
    findMany.mockResolvedValueOnce([]);
    findUnique.mockResolvedValueOnce({
      id: 'dict-private-co1',
      code: 'private_only',
      name: '租户1私有字典',
      category: 'product',
      scope: 'company:co-1',
      isSystem: false,
      version: 1,
      entries: [{ value: 'secret', label: '私有项' }],
      updatedAt: BigInt(300),
    });
    const crossTenantMiss = await svc.getByCode('private_only', fakeDb, { scope: 'company:co-2', skipCache: true });
    expect(crossTenantMiss).toBeNull();
  });
});
