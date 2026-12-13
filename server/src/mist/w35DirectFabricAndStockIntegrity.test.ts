import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand, type MistCompanyProfile, type MistContext, type MistState } from '../shared/mistWorkspace';
import { getPlatformClaimSourceOptions, platformCreditEffectiveAmount, platformCreditRemaining } from '../shared/mistPlatform';
import { assertCreditSourceVersions, prepareCreditDocumentSnapshot } from '../shared/mistCreditDocuments';
import { testClaimNumberConsumer } from '../shared/mistClaimTestFixtures';
import { renderCreditNoteHtml } from '../templates/creditNote';
import { applyFulfillmentCommand, directFabricFinishedCapacity } from '../shared/mistFulfillment';
import { confirmShippingSampleBasis, shipmentSampleCustodyBlocker, shippingSampleSourceSnapshot } from '../shared/mistShipmentSampleCustody';
import { openCommercialSampleLoan } from '../shared/mistCommercialSampleLoan';
import { issueWarehouseShipment, replaceWarehouseShipmentReservations, reverseWarehouseShipmentIssue, stockUnitCost } from '../shared/mistStockOperations';
import { warehouseIdOfStockPosition } from '../shared/mistClaimInventory';
import { fabricStageBalance } from '../shared/mistFabricStage';
import { fabricStagedFixture } from './__tests__/fabricStaged';

const COMPANY_PROFILE: MistCompanyProfile = {
  legalName: 'Mist Textile Trading Co., Ltd.',
  englishName: 'MIST TEXTILE TRADING CO., LTD.',
  address: 'Suzhou Industrial Park',
  englishAddress: 'Suzhou Industrial Park, China',
  phone: '0512-00000000',
  email: 'ops@example.com',
  taxId: '91320594MA00000000',
  customsCode: '3205960000',
  bankName: 'Bank of China',
  bankAccount: '6222000000000001',
  swift: 'BKCHCNBJ',
  defaultCurrency: 'USD',
};

function makeContext(now = '2026-12-05T08:00:00Z') {
  let seq = 0;
  const members = [
    { id: 'sales', name: '业务员陈宁', active: true, groups: ['fabric' as const, 'garment' as const] },
    { id: 'reviewer', name: '负责人周敏', active: true, groups: ['fabric' as const, 'garment' as const] },
    { id: 'qc', name: '质检林远', active: true, groups: ['fabric' as const, 'garment' as const] },
    { id: 'warehouse', name: '仓库陆航', active: true, groups: ['fabric' as const, 'garment' as const] },
  ];
  const base: MistContext = {
    id: () => `w35-${++seq}`,
    now,
    actorId: 'sales',
    actorName: '业务员陈宁',
    members,
    can: () => true,
    consumeBusinessNumber: testClaimNumberConsumer(now),
    authority: {
      supplier: {
        'supplierCommitment.approvers.purchase.fabric': { version: 1, userIds: ['reviewer'] },
        'supplierCommitment.approvers.processing.fabric': { version: 1, userIds: ['reviewer'] },
      },
      claimReviewerId: 'reviewer',
      orderReviewerIds: { garment: ['reviewer'], fabric: ['reviewer'] },
    },
  };
  const as = (actorId: string, overrides: Partial<MistContext> = {}): MistContext => {
    const member = members.find(m => m.id === actorId);
    return { ...base, actorId, actorName: member?.name || actorId, ...overrides };
  };
  return { base, as };
}

function setupDirectFabricClaimFixture(opts: { domestic?: boolean; mixedSecondOutsourcedLine?: boolean } = {}) {
  const { base, as } = makeContext('2026-12-05T08:00:00Z');
  let state = createMistState(base, 'empty');
  state.settings.companyProfile = structuredClone(COMPANY_PROFILE);
  const run = (command: MistCommand, actorId = 'sales', overrides: Partial<MistContext> = {}) => {
    const res = applyMistCommand(state, command, as(actorId, overrides));
    state = res.state;
    return res.result;
  };

  run({ type: 'market.customer.create', payload: { input: { name: '北欧纺织客户', country: opts.domestic ? 'CN' : 'SE', city: opts.domestic ? '上海' : 'Stockholm', industry: '面料', ownerId: 'sales', grade: 'A', currency: opts.domestic ? 'CNY' : 'USD', terms: 'OA 30天', incoterm: opts.domestic ? '' : 'FOB', categories: '面料', creditLimit: 0, since: '2026-10-01' } } });
  const customerId = state.customers[0].id;
  state.market.suppliers.push({
    id: 'sup-fab', code: 'SUP-FAB', name: '江阴成品面料厂', type: '面料厂', country: 'CN', address: '江阴',
    capabilities: '精纺面料', capacity: 50000, capacityUnit: '米', leadDays: 10, status: 'active', blockReason: '',
    contacts: [], fileIds: [], note: '', createdAt: base.now, updatedAt: base.now,
  });
  run({ type: 'files.add', payload: { file: { id: 'po-file', name: 'PO.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'w35/po', createdAt: base.now } } });
  run({ type: 'files.add', payload: { file: { id: 'ci-file', name: 'CI.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'w35/ci', createdAt: base.now } } });
  const warehouseId = run({ type: 'fulfillment.claimInventory.warehouse.save', payload: { code: 'WH-SZ', name: '苏州退货仓', address: '苏州工业园区', active: true } }).id!;

  const lines = [
    { name: '精纺澳毛斜纹呢', style: 'DF-2601', img: 'clay' as const, qty: 1000, unit: '米', price: opts.domestic ? 120 : 16.5 },
    ...(opts.mixedSecondOutsourcedLine ? [{ name: '弹力涤粘斜纹', style: 'OS-2602', img: 'clay' as const, qty: 500, unit: '米', price: opts.domestic ? 80 : 12 }] : []),
  ];
  const orderId = run({
    type: 'order.create',
    payload: {
      type: 'fabric',
      ...(opts.domestic ? { tradeScope: 'domestic' as const } : {}),
      customerId,
      season: 'AW26',
      currency: opts.domestic ? 'CNY' : 'USD',
      due: '2026-12-28',
      ownerId: 'sales',
      governance: {
        kind: 'external', poNumber: 'DF-PO-01', confirmationFileIds: ['po-file'], internalPurpose: '', receiver: '',
        paymentMethod: 'OA', depositPercent: null, preShipmentPercent: null, paymentNote: 'OA 30天',
        incoterm: opts.domestic ? '' : 'FOB', deliveryPlace: '上海',
      },
      lines,
    },
  }).orderId!;
  run({ type: 'order.governance.submit', payload: { orderId } });
  run({ type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '书面合同核对无误' } }, 'reviewer');

  const directLine = state.orderLines.find(l => l.orderId === orderId && l.style === 'DF-2601')!;
  const outsourcedLine = opts.mixedSecondOutsourcedLine ? state.orderLines.find(l => l.orderId === orderId && l.style === 'OS-2602')! : undefined;

  // Approved direct finished-fabric purchase (kind='material', materialKind='fabric', no MistProduction created)
  state.fulfillment.purchases.push({
    id: 'po-direct', code: 'CG-F-2612-001', orderId, lineId: directLine.id, domain: 'fabric', kind: 'material', materialKind: 'fabric',
    supplierId: 'sup-fab', supplier: '江阴成品面料厂', description: '精纺澳毛斜纹呢', quantity: 1000, received: 1000,
    unit: '米', price: 95, currency: 'CNY', due: '2026-12-15', terms: '月结30天', destination: '苏州仓', state: 'approved', fileIds: [],
    requesterId: 'sales', reviewerIds: ['reviewer'], configVersions: {}, createdAt: base.now,
  } as any);

  let outsourcedProductionId = '';
  if (outsourcedLine) {
    outsourcedProductionId = 'prod-os-1';
    state.productions.push({
      id: outsourcedProductionId, code: 'FUL-OS-001', orderId, lineId: outsourcedLine.id, order: state.orders[0].code,
      name: outsourcedLine.name, factory: '江阴成品面料厂', qty: 500, due: '2026-12-20', pct: 100, img: 'clay', col: 'done', risk: '',
    });
  }

  let invoiceId = '';
  if (opts.domestic) {
    const sh1 = 'sh-dom-1', sh2 = 'sh-dom-2';
    state.fulfillment.shipments.push(
      {
        id: sh1, code: 'SHP-DOM-1', customerId, customer: '北欧纺织客户', domain: 'fabric', consignee: '上海收货仓',
        mode: 'truck', portOfLoading: '', portOfDischarge: '', incoterm: '', plannedDate: '2026-12-04', booking: '',
        lines: [{ orderId, lineId: directLine.id, quantity: 400, factoryConfirmedAt: '2026-12-04' }],
        note: '', fileIds: [], state: 'departed', requestedBy: '业务员陈宁', requesterId: 'sales', createdAt: '2026-12-04T08:00:00Z', departedAt: '2026-12-05T08:00:00Z',
      } as any,
      {
        id: sh2, code: 'SHP-DOM-2', customerId, customer: '北欧纺织客户', domain: 'fabric', consignee: '上海收货仓',
        mode: 'truck', portOfLoading: '', portOfDischarge: '', incoterm: '', plannedDate: '2026-12-05', booking: '',
        lines: [{ orderId, lineId: directLine.id, quantity: 600, factoryConfirmedAt: '2026-12-05' }],
        note: '', fileIds: [], state: 'departed', requestedBy: '业务员陈宁', requesterId: 'sales', createdAt: '2026-12-05T07:00:00Z', departedAt: '2026-12-05T08:00:00Z',
      } as any,
    );
    invoiceId = 'inv-dom-1';
    state.invoices.push({
      id: invoiceId, code: 'VAT-2026-0001', orderId, order: state.orders[0].code, customer: '北欧纺织客户', customerId,
      due: '2027-01-05', amount: 120000, open: 120000, currency: 'CNY', invoiceKind: 'domestic_vat',
      issuedById: 'sales', issuedAt: '2026-12-05', financeStatus: 'confirmed',
    } as any);
  } else {
    const shipmentId = 'sh-exp-1';
    const shipLines = [
      { orderId, lineId: directLine.id, quantity: 1000, factoryConfirmedAt: '2026-12-04' },
      ...(outsourcedLine ? [{ orderId, lineId: outsourcedLine.id, productionId: outsourcedProductionId, quantity: 500, factoryConfirmedAt: '2026-12-04' }] : []),
    ];
    state.fulfillment.shipments.push({
      id: shipmentId, code: 'SHP-EXP-1', customerId, customer: '北欧纺织客户', domain: 'fabric', consignee: 'Nordic Warehouse',
      mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Stockholm', incoterm: 'FOB', plannedDate: '2026-12-05', booking: 'BK-1',
      lines: shipLines, note: '', fileIds: [], state: 'departed', requestedBy: '业务员陈宁', requesterId: 'sales',
      createdAt: '2026-12-04T08:00:00Z', departedAt: '2026-12-05T08:00:00Z',
    } as any);
    invoiceId = 'inv-exp-1';
    const invAmount = 1000 * 16.5 + (outsourcedLine ? 500 * 12 : 0);
    state.invoices.push({
      id: invoiceId, code: 'CI-2026-0001', orderId, order: state.orders[0].code, customer: '北欧纺织客户', customerId,
      due: '2027-01-05', amount: invAmount, open: invAmount, currency: 'USD',
      issuedById: 'sales', issuedAt: '2026-12-05', financeStatus: 'confirmed',
    } as any);
    state.fulfillment.documents.push({
      id: 'doc-ci-1', shipmentId, orderId, type: 'CI', number: 'CI-2026-0001', version: 1, title: 'CI',
      dueDate: '2027-01-05', content: 'CI', fileIds: ['ci-file'], status: 'issued', invoiceId,
      createdAt: '2026-12-05T08:00:00Z', issuedAt: '2026-12-05T08:00:00Z', actor: '业务员陈宁',
    } as any);
  }

  const claimId = run({ type: 'platform.claim.create', payload: { orderId, invoiceId, problem: '直采精纺面料局部色差', fileIds: ['po-file'] } }).id!;
  return {
    get state() { return state; },
    run,
    as,
    base,
    orderId,
    invoiceId,
    claimId,
    warehouseId,
    directLineId: directLine.id,
    outsourcedLineId: outsourcedLine?.id,
    outsourcedProductionId,
  };
}

describe('W35 Track 1 — Item 1: Direct-fabric claims physical dispositions & branch isolation', () => {
  it('completes ReturnRefund end-to-end (including CN validation, PDF snapshot, RT receive, PV refund, scrap, close) for export direct-fabric orders', () => {
    const f = setupDirectFabricClaimFixture();
    const options = getPlatformClaimSourceOptions(f.state, f.claimId);
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({
      lineId: f.directLineId,
      productionId: '',
      unit: '米',
      unitPrice: 16.5,
      sourceQuantity: 1000,
      sourceAmount: 16500,
    });

    const dispId = f.run({
      type: 'platform.claim.disposition',
      payload: {
        claimId: f.claimId, kind: 'ReturnRefund', amount: 1650, quantity: 100, unit: '米',
        sourceLineId: f.directLineId, sourceProductionId: '', returnDisposition: 'Scrap',
        basis: '直采成品100米色差退货退款并报废', fileIds: ['po-file'],
      },
    }).id!;
    // Draft edit preserves explicit empty sourceProductionId
    f.run({
      type: 'platform.claim.updateDraft',
      payload: {
        id: dispId, kind: 'ReturnRefund', amount: 825, quantity: 50, unit: '米',
        sourceLineId: f.directLineId, sourceProductionId: '', returnDisposition: 'Scrap',
        basis: '复核确认50米色差退货退款', fileIds: ['po-file'],
      },
    });
    expect(f.state.platform.claims[0].dispositions[0].sourceProductionId).toBe('');

    f.run({ type: 'platform.claim.submit', payload: { id: dispId } });
    expect(f.state.platform.claims[0].dispositions[0].goodsSource).toMatchObject({
      lineId: f.directLineId, productionId: '', quantity: 50, sourceQuantity: 1000,
    });

    f.run({ type: 'platform.claim.decide', payload: { id: dispId, decision: 'approved', note: '批准直采退货退款' } }, 'reviewer');
    const execRes = f.run({ type: 'platform.claim.execute', payload: { id: dispId, warehouseId: f.warehouseId } });
    expect(execRes.creditId).toBeTruthy();
    expect(execRes.goodsId).toBeTruthy();

    // Credit note version validation & formal print snapshot succeed with empty productionId
    const credit = f.state.platform.credits[0];
    expect(() => assertCreditSourceVersions(credit.sourceVersions!)).not.toThrow();
    expect(platformCreditEffectiveAmount(credit)).toBe(825);
    const snapshot = prepareCreditDocumentSnapshot(f.state, credit.id, credit.currentVersionId!, f.as('sales'));
    expect(snapshot.sourceLines[0].goodsSource?.productionId).toBe('');
    expect(renderCreditNoteHtml(snapshot)).toContain('精纺澳毛斜纹呢');

    // Receive returned goods into warehouse -> refund PV -> scrap -> close
    const rec = f.run({
      type: 'fulfillment.claimInventory.receive',
      payload: {
        goodsId: execRes.goodsId!, quantity: 50, unit: '米', warehouseId: f.warehouseId,
        location: '隔离区-A1', batchNumber: 'DF-RET-01', ownership: 'Owned',
        ownershipDate: '2026-12-05', ownershipEvidence: '客户确认货权转回', receivedAt: '2026-12-05',
        basis: '逐卷验收入隔离库', fileIds: ['po-file'],
      },
    }, 'warehouse');
    f.run({ type: 'platform.credit.refund', payload: { creditId: credit.id, amount: 825, date: '2026-12-05', reference: 'TT-REFUND-01' } });
    expect(platformCreditRemaining(f.state, credit.id)).toBe(0);
    f.run({ type: 'fulfillment.claimInventory.scrap', payload: { goodsId: execRes.goodsId!, receivedEventId: rec.receivedEventId as string, basis: '批准报废处理', fileIds: ['po-file'] } }, 'warehouse');
    f.run({ type: 'platform.claim.close', payload: { id: f.claimId } });
    expect(f.state.platform.claims[0].state).toBe('Closed');
  });

  it('completes Replace and Repair physical dispositions for direct-fabric orders', () => {
    // 1) Replace flow
    const rep = setupDirectFabricClaimFixture();
    const repDispId = rep.run({
      type: 'platform.claim.disposition',
      payload: {
        claimId: rep.claimId, kind: 'Replace', amount: 0, quantity: 40, unit: '米',
        sourceLineId: rep.directLineId, sourceProductionId: '', returnDisposition: 'Scrap',
        basis: '退回报废并免费补发40米', fileIds: ['po-file'],
      },
    }).id!;
    rep.run({ type: 'platform.claim.submit', payload: { id: repDispId } });
    rep.run({ type: 'platform.claim.decide', payload: { id: repDispId, decision: 'approved', note: '批准补发' } }, 'reviewer');
    const repExec = rep.run({ type: 'platform.claim.execute', payload: { id: repDispId, warehouseId: rep.warehouseId } });
    const repOrder = rep.run({
      type: 'platform.claim.replacement.createOrder',
      payload: { id: repDispId, due: '2026-12-25', incoterm: 'FOB', deliveryPlace: '上海', confirmationFileIds: ['po-file'] },
    });
    expect(repOrder.orderId).toBeTruthy();
    expect(rep.state.orders.find(o => o.id === repOrder.orderId)?.type).toBe('fabric');
    expect(repExec.goodsId).toBeTruthy();

    // 2) Repair flow
    const fix = setupDirectFabricClaimFixture();
    const fixDispId = fix.run({
      type: 'platform.claim.disposition',
      payload: {
        claimId: fix.claimId, kind: 'Repair', amount: 0, quantity: 30, unit: '米',
        sourceLineId: fix.directLineId, sourceProductionId: '', returnDisposition: 'Repair',
        basis: '退回返修30米后交还客户', fileIds: ['po-file'],
      },
    }).id!;
    fix.run({ type: 'platform.claim.submit', payload: { id: fixDispId } });
    fix.run({ type: 'platform.claim.decide', payload: { id: fixDispId, decision: 'approved', note: '批准返修' } }, 'reviewer');
    const fixExec = fix.run({ type: 'platform.claim.execute', payload: { id: fixDispId, warehouseId: fix.warehouseId } });
    const received = fix.run({
      type: 'fulfillment.claimInventory.receive',
      payload: {
        goodsId: fixExec.goodsId!, quantity: 30, unit: '米', warehouseId: fix.warehouseId,
        location: '返修区-1', batchNumber: 'DF-FIX-01', ownership: 'Transferred',
        ownershipDate: '2026-12-05', ownershipEvidence: '保留客户货权', receivedAt: '2026-12-05',
        basis: '点数签收待返修', fileIds: ['po-file'],
      },
    }, 'warehouse');
    const job = fix.run({
      type: 'fulfillment.claimInventory.repair.record',
      payload: {
        goodsId: fixExec.goodsId!, receivedEventId: received.receivedEventId as string, supplierId: 'sup-fab',
        technician: '技师王工', completedAt: '2026-12-05', basis: '重新整理修色', fileIds: ['po-file'],
      },
    }, 'warehouse');
    fix.run({
      type: 'fulfillment.claimInventory.repair.qc',
      payload: { goodsId: fixExec.goodsId!, repairId: job.id!, result: 'pass', checkedAt: '2026-12-05', basis: '色差达标', fileIds: ['po-file'] },
    }, 'qc');
    fix.run({
      type: 'fulfillment.claimInventory.repair.handback',
      payload: { goodsId: fixExec.goodsId!, repairId: job.id!, date: '2026-12-05', recipient: '客户代表', reference: 'HB-01', basis: '返修合格交还', fileIds: ['po-file'] },
    }, 'warehouse');
    fix.run({ type: 'platform.claim.close', payload: { id: fix.claimId } });
    expect(fix.state.platform.claims[0].state).toBe('Closed');
  });

  it('aggregates domestic VAT direct-fabric shipments and strictly enforces departed cap', () => {
    const f = setupDirectFabricClaimFixture({ domestic: true });
    const options = getPlatformClaimSourceOptions(f.state, f.claimId);
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({
      lineId: f.directLineId,
      productionId: '',
      documentId: `domestic:${f.invoiceId}`,
      sourceQuantity: 1000,
      sourceAmount: 120000,
    });

    const over = f.run({
      type: 'platform.claim.disposition',
      payload: {
        claimId: f.claimId, kind: 'ReturnRefund', amount: 120000, quantity: 1001, unit: '米',
        sourceLineId: f.directLineId, sourceProductionId: '', returnDisposition: 'Scrap',
        basis: '超量退货校验', fileIds: ['po-file'],
      },
    }).id!;
    expect(() => f.run({ type: 'platform.claim.submit', payload: { id: over } })).toThrow(/超过来源票准确条目/);

    const ok = f.run({
      type: 'platform.claim.disposition',
      payload: {
        claimId: f.claimId, kind: 'ReturnRefund', amount: 12000, quantity: 100, unit: '米',
        sourceLineId: f.directLineId, sourceProductionId: '', returnDisposition: 'Scrap',
        basis: '内销直采退回100米', fileIds: ['po-file'],
      },
    }).id!;
    f.run({ type: 'platform.claim.submit', payload: { id: ok } });
    f.run({ type: 'platform.claim.decide', payload: { id: ok, decision: 'approved', note: '批准内销退货' } }, 'reviewer');
    f.run({ type: 'platform.claim.execute', payload: { id: ok, warehouseId: f.warehouseId } });
    expect(f.state.platform.claimGoods[0].source).toMatchObject({ documentId: `domestic:${f.invoiceId}`, productionId: '' });
  });

  it('strictly isolates direct-fabric branch from outsourced production branch and rejects invalid productionId values', () => {
    const f = setupDirectFabricClaimFixture({ mixedSecondOutsourcedLine: true });
    const options = getPlatformClaimSourceOptions(f.state, f.claimId);
    expect(options).toHaveLength(2);
    expect(options.map(o => [o.lineId, o.productionId])).toEqual([
      [f.directLineId, ''],
      [f.outsourcedLineId, f.outsourcedProductionId],
    ]);

    // Explicitly passing empty sourceProductionId for the outsourced line MUST fail (no cross-branch mixing!)
    const wrongEmptyForOutsourced = f.run({
      type: 'platform.claim.disposition',
      payload: {
        claimId: f.claimId, kind: 'ReturnRefund', amount: 120, quantity: 10, unit: '米',
        sourceLineId: f.outsourcedLineId!, sourceProductionId: '', returnDisposition: 'Scrap',
        basis: '错配直采分支到加工行', fileIds: ['po-file'],
      },
    }).id!;
    expect(() => f.run({ type: 'platform.claim.submit', payload: { id: wrongEmptyForOutsourced } })).toThrow(/准确商品和出运分支/);

    // Explicitly passing productionId for the direct-fabric line MUST fail
    const wrongProdForDirect = f.run({
      type: 'platform.claim.disposition',
      payload: {
        claimId: f.claimId, kind: 'ReturnRefund', amount: 165, quantity: 10, unit: '米',
        sourceLineId: f.directLineId, sourceProductionId: f.outsourcedProductionId, returnDisposition: 'Scrap',
        basis: '错配加工分支到直采行', fileIds: ['po-file'],
      },
    }).id!;
    expect(() => f.run({ type: 'platform.claim.submit', payload: { id: wrongProdForDirect } })).toThrow(/准确商品和出运分支/);

    // Valid disposition on direct-fabric line uses only direct-fabric capacity (1000m), not outsourced (500m)
    const directDisp = f.run({
      type: 'platform.claim.disposition',
      payload: {
        claimId: f.claimId, kind: 'ReturnRefund', amount: 16500, quantity: 1000, unit: '米',
        sourceLineId: f.directLineId, sourceProductionId: '', returnDisposition: 'Scrap',
        basis: '直采整批1000米退货', fileIds: ['po-file'],
      },
    }).id!;
    f.run({ type: 'platform.claim.submit', payload: { id: directDisp } });
    f.run({ type: 'platform.claim.decide', payload: { id: directDisp, decision: 'approved', note: '批准' } }, 'reviewer');
    f.run({ type: 'platform.claim.execute', payload: { id: directDisp, warehouseId: f.warehouseId } });

    // Outsourced line still has its full 500m available independently
    const osDisp = f.run({
      type: 'platform.claim.disposition',
      payload: {
        claimId: f.claimId, kind: 'ReturnRefund', amount: 6000, quantity: 500, unit: '米',
        sourceLineId: f.outsourcedLineId!, sourceProductionId: f.outsourcedProductionId, returnDisposition: 'Scrap',
        basis: '加工分支500米退货', fileIds: ['po-file'],
      },
    }).id!;
    f.run({ type: 'platform.claim.submit', payload: { id: osDisp } });
    expect(f.state.platform.claims[0].dispositions.find(d => d.id === osDisp)?.goodsSource?.productionId).toBe(f.outsourcedProductionId);

    // Garment order without productionId on shipment line must still return []
    const garmentState = structuredClone(f.state);
    garmentState.orders[0].type = 'garment';
    garmentState.fulfillment.shipments[0].lines = [{ orderId: f.orderId, lineId: f.directLineId, quantity: 100, factoryConfirmedAt: '2026-12-04' }];
    expect(getPlatformClaimSourceOptions(garmentState, f.claimId)).toEqual([]);

    // Active production branch on direct line blocks blank-productionId shipment branch
    const conflictState = structuredClone(f.state);
    conflictState.productions.push({
      id: 'prod-conflict', code: 'FUL-CONF', orderId: f.orderId, lineId: f.directLineId, order: conflictState.orders[0].code,
      name: '精纺澳毛斜纹呢', factory: '厂', qty: 1000, due: '2026-12-20', pct: 100, img: 'clay', col: 'done', risk: '',
    });
    expect(getPlatformClaimSourceOptions(conflictState, f.claimId).some(o => o.lineId === f.directLineId && o.productionId === '')).toBe(false);

    // Tampered credit source version productionId (whitespace / undefined) is strictly rejected even when snapshot matches
    const badVersions = structuredClone(f.state.platform.credits[0].sourceVersions!);
    const tamperProd = (val: unknown) => {
      const cloned = structuredClone(badVersions);
      (cloned[0].lines[0].goodsSource as any).productionId = val;
      const snap = JSON.parse(cloned[0].lines[0].approvalSnapshot);
      snap.goodsSource.productionId = val;
      cloned[0].lines[0].approvalSnapshot = JSON.stringify(snap);
      return cloned;
    };
    expect(() => assertCreditSourceVersions(tamperProd('   '))).toThrow(/productionId/);
    expect(() => assertCreditSourceVersions(tamperProd(undefined))).toThrow(/productionId/);
  });
});

describe('W35 Track 1 — Item 2: Direct-fabric order samples (pioneer / head / shipping) & custody', () => {
  function setupDirectFabricSampleFixture() {
    const { base, as } = makeContext('2026-12-05T08:00:00Z');
    const state = createMistState(base, 'empty');
    state.settings.companyProfile = structuredClone(COMPANY_PROFILE);
    state.customers.push({ id: 'c1', code: 'CUS-1', name: '北欧纺织客户', country: 'SE', currency: 'USD', status: 'active' } as any);
    state.files.push({ id: 'doc-1', name: 'doc.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'w35/doc', createdAt: base.now });
    const contract = { kind: 'external', poNumber: 'PO-DF', paymentMethod: 'TT', depositPercent: 0, preShipmentPercent: 0, incoterm: 'FOB', deliveryPlace: '上海' };
    const lineData = { id: 'l1', style: 'DF-1', name: '精纺澳毛斜纹呢', qty: 1000, unit: '米', price: 16.5 };
    state.orders.push({
      id: 'o1', code: 'SO-F-2026-001', type: 'fabric', customerId: 'c1', customer: '北欧纺织客户',
      season: 'AW26', currency: 'USD', amount: 16500, qty: 1000, lines: 1, due: '2026-12-28', handoffAt: base.now,
      governance: { status: 'approved', contract, approvedSnapshot: { orderId: 'o1', code: 'SO-F-2026-001', type: 'fabric', customerId: 'c1', customer: '北欧纺织客户', season: 'AW26', currency: 'USD', due: '2026-12-28', contract, lines: [lineData] }, rounds: [] },
    } as any);
    state.orderLines.push({ ...lineData, orderId: 'o1', made: 0, qc: 0 } as any);
    state.fulfillment.shippingTerms.push({ orderId: 'o1', consignee: 'Nordic', mode: 'sea', partialAllowed: true, recordedAt: base.now, recordedBy: '业务员陈宁' } as any);
    state.fulfillment.purchases.push({
      id: 'po1', code: 'CG-F-2612-001', orderId: 'o1', lineId: 'l1', domain: 'fabric', kind: 'material', materialKind: 'fabric',
      supplierId: 'sup1', supplier: '江阴成品面料厂', description: '精纺澳毛斜纹呢', quantity: 1000, received: 1000,
      unit: '米', price: 95, currency: 'CNY', due: '2026-12-20', terms: 'T/T', destination: '苏州仓', state: 'approved', fileIds: [],
    } as any);
    state.fulfillment.stock.push({
      id: 'st1', purchaseId: 'po1', receiptId: 'rc1', orderId: 'o1', lineId: 'l1', name: '精纺澳毛斜纹呢',
      unit: '米', quantity: 1000, available: 1000, onHand: 1000, locked: 0, location: 'A-1', owner: '公司', createdAt: base.now,
    } as any);
    state.fulfillment.receipts.push({
      id: 'rc1', purchaseId: 'po1', quantity: 1000, rejected: 0, destination: 'warehouse', location: 'A-1', date: '2026-12-04',
      evidence: '收货', fileIds: [], actor: '仓库陆航', createdAt: base.now,
    } as any);
    const run = (command: any, actorId = 'sales') => applyFulfillmentCommand(state, command, as(actorId));
    return { state, run, as, base };
  }

  it('registers pioneer, head and shipping samples (with quantity basis, QC and departure) for direct-fabric orders', () => {
    const f = setupDirectFabricSampleFixture();
    expect(directFabricFinishedCapacity(f.state, 'l1')).toBe(1000);

    // 1) Pioneer sample (omitting productionId) & Head sample (passing empty string productionId)
    const pioneerId = f.run({
      type: 'fulfillment.samples.create',
      payload: {
        name: '直采先锋样', category: '面料', form: '米样', unit: '米', quantity: 2, location: '样衣间A1',
        size: '', color: '藏青', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' }, role: 'pioneer', fileIds: [], note: '',
      },
    }).id!;
    const headId = f.run({
      type: 'fulfillment.samples.create',
      payload: {
        name: '直采匹头样', category: '面料', form: '米样', unit: '米', quantity: 3, location: '样衣间A2',
        size: '', color: '藏青', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1', productionId: '' }, role: 'head', fileIds: [], note: '',
      },
    }).id!;
    expect(f.state.fulfillment.samples.find(s => s.id === pioneerId)?.source).toEqual({ kind: 'orderLine', orderId: 'o1', lineId: 'l1' });
    expect(f.state.fulfillment.samples.find(s => s.id === headId)?.source).toEqual({ kind: 'orderLine', orderId: 'o1', lineId: 'l1' });

    // Sample QC works for direct-fabric order samples, while production QC without productionId stays blocked
    const qcTaskId = f.run({
      type: 'fulfillment.qc.request',
      payload: {
        sampleId: headId, source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' }, domain: 'fabric', kind: 'sample',
        factory: '江阴成品面料厂', location: '样衣间A2', contact: '', due: '2026-12-06',
      },
    }).id!;
    expect(qcTaskId).toBeTruthy();
    expect(() => f.run({
      type: 'fulfillment.qc.request',
      payload: { source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' }, domain: 'fabric', kind: 'production', factory: '厂', location: '厂', contact: '', due: '2026-12-06' },
    })).toThrow(/准确生产分支/);

    // 2) Create & pack direct-fabric shipment, bind shipping sample, confirm included basis, and depart
    const shId = f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        consignee: 'Nordic', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Stockholm', incoterm: 'FOB',
        plannedDate: '2026-12-20', booking: '', note: '', fileIds: [],
        lines: [{ orderId: 'o1', lineId: 'l1', quantity: 500, factoryConfirmedAt: '2026-12-05' }],
      },
    }).id!;
    f.run({
      type: 'fulfillment.shipments.pack',
      payload: { id: shId, lines: [{ lineId: 'l1', carton: 'R01-R05', quantity: 500, netWeight: 200, grossWeight: 210, volume: 1, note: '' }] },
    });

    const shipSampleId = f.run({
      type: 'fulfillment.samples.create',
      payload: {
        name: '直采船样', category: '面料', form: '船样', unit: '米', quantity: 2, location: '样衣间A3',
        size: '', color: '藏青', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' }, role: 'shipping',
        shipmentId: shId, fileIds: [], note: '',
      },
    }).id!;
    const shipSample = f.state.fulfillment.samples.find(s => s.id === shipSampleId)!;
    expect(shipSample.shippingQuantityBasis?.kind).toBe('independent');
    expect(shipSample.shippingQuantityBasis?.sourceSnapshot.productionId).toBe('');
    expect(shipmentSampleCustodyBlocker(f.state, f.state.fulfillment.shipments[0])).toBe(false);

    // Switch shipping sample basis to 'included' and verify commercial loan fails cleanly (MistCommandError, not TypeError)
    const snap = shippingSampleSourceSnapshot(f.state, shipSample);
    confirmShippingSampleBasis(f.state, { id: shipSample.id, kind: 'included', sourceSnapshot: snap, evidence: '随本票500米大货装箱出运', fileIds: [] }, f.as('sales'));
    expect(() => openCommercialSampleLoan(f.state, shipSample, 'loan-1', 1, undefined, '样衣间A3', f.as('sales'))).toThrow('商业生产来源不可核对');

    // Issue CI & PL, ready, sent, customs cleared, depart -> included shipping sample is consumed cleanly
    for (const type of ['CI', 'PL'] as const) {
      const docId = f.run({ type: 'fulfillment.documents.save', payload: { shipmentId: shId, orderId: type === 'CI' ? 'o1' : '', type, number: `${type}-DF-2`, title: type, dueDate: type === 'CI' ? '2026-12-30' : '', content: 'ok', fileIds: ['doc-1'] } }).id!;
      f.run({ type: 'fulfillment.documents.issue', payload: { id: docId } });
    }
    f.run({ type: 'fulfillment.shipments.ready', payload: { id: shId } });
    f.run({ type: 'fulfillment.shipments.sent', payload: { id: shId, at: '2026-12-05T07:00:00Z' } });
    f.run({ type: 'fulfillment.customs.save', payload: { shipmentId: shId, status: 'cleared', declarationNo: 'CD-DF-2', broker: '报关行', hsCode: '5112110000', origin: 'CN', tradeMode: 'FOB', declaredAt: '2026-12-05', clearedAt: '2026-12-05', evidence: '放行', fileIds: [], note: '' } });
    f.run({ type: 'fulfillment.shipments.depart', payload: { id: shId, at: '2026-12-05T08:00:00Z', evidence: '离港', fileIds: [] } });
    expect(shipSample.available).toBe(0);
    expect(shipSample.shippingQuantityBasis?.consumption?.shipmentId).toBe(shId);
  });

  it('strictly rejects omitted productionId for outsourced branches, garment orders, greige-only or cancelled direct POs, and mismatched shipment branches', () => {
    // 1) Active production branch exists -> MUST reject omitted productionId
    const withBranch = setupDirectFabricSampleFixture();
    withBranch.state.productions.push({ id: 'p1', code: 'FUL-1', orderId: 'o1', lineId: 'l1', order: 'SO-F-2026-001', name: '面料', factory: '厂', qty: 1000, due: '2026-12-20', pct: 0, img: 'clay', col: 'cut', risk: '' });
    expect(() => withBranch.run({
      type: 'fulfillment.samples.create',
      payload: { name: '先锋样', category: '面料', form: '米样', unit: '米', quantity: 1, location: 'A', size: '', color: '', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' }, role: 'pioneer', fileIds: [], note: '' },
    })).toThrow('订单样品必须关联准确生产分支');

    // 2) Greige-only PO (not finished fabric) -> MUST reject omitted productionId
    const greigeOnly = setupDirectFabricSampleFixture();
    greigeOnly.state.fulfillment.purchases[0].materialKind = 'greige';
    expect(() => greigeOnly.run({
      type: 'fulfillment.samples.create',
      payload: { name: '先锋样', category: '面料', form: '米样', unit: '米', quantity: 1, location: 'A', size: '', color: '', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' }, role: 'pioneer', fileIds: [], note: '' },
    })).toThrow('订单样品必须关联准确生产分支');

    // 3) Cancelled direct fabric PO -> MUST reject omitted productionId
    const cancelledPo = setupDirectFabricSampleFixture();
    cancelledPo.state.fulfillment.purchases[0].state = 'cancelled';
    expect(() => cancelledPo.run({
      type: 'fulfillment.samples.create',
      payload: { name: '先锋样', category: '面料', form: '米样', unit: '米', quantity: 1, location: 'A', size: '', color: '', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' }, role: 'pioneer', fileIds: [], note: '' },
    })).toThrow('订单样品必须关联准确生产分支');

    // 4) Garment order -> MUST reject omitted productionId
    const garment = setupDirectFabricSampleFixture();
    garment.state.orders[0].type = 'garment';
    expect(() => garment.run({
      type: 'fulfillment.samples.create',
      payload: { name: '产前样', category: '成衣', form: '产前样', unit: '件', quantity: 1, location: 'A', size: 'M', color: '黑', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' }, role: 'pp', fileIds: [], note: '' },
    })).toThrow('订单样品必须关联准确生产分支');

    // 5) Direct-fabric shipping sample cannot bind to a shipment line that carries a productionId
    const mismatch = setupDirectFabricSampleFixture();
    mismatch.state.fulfillment.shipments.push({
      id: 'sh-prod', code: 'SHP-PROD', customerId: 'c1', customer: '北欧纺织客户', domain: 'fabric', consignee: 'Nordic',
      mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Stockholm', incoterm: 'FOB', plannedDate: '2026-12-20',
      booking: '', lines: [{ orderId: 'o1', lineId: 'l1', productionId: 'p-other', quantity: 200, factoryConfirmedAt: '2026-12-05' }],
      note: '', fileIds: [], state: 'preparing', requestedBy: '业务员陈宁', createdAt: mismatch.base.now,
    } as any);
    expect(() => mismatch.run({
      type: 'fulfillment.samples.create',
      payload: {
        name: '错绑船样', category: '面料', form: '船样', unit: '米', quantity: 1, location: 'A', size: '', color: '藏青',
        source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' }, role: 'shipping', shipmentId: 'sh-prod', fileIds: [], note: '',
      },
    })).toThrow('船样必须属于准确生产分支的有效出运批次');
  });
});

describe('W35 Track 1 — Item 3: Stock transfer fold guard, reversal origin warehouse & fixed-point unitCost', () => {
  function setupWarehouseFixture() {
    const { base, as } = makeContext('2026-11-03T02:00:00Z');
    const root = createMistState(base, 'empty');
    root.customers.push({ id: 'c', name: '客户', code: 'C' } as any);
    root.orders.push({ id: 'o', code: 'SO-1', type: 'fabric', customerId: 'c' } as any);
    root.orderLines.push({ id: 'l', orderId: 'o', name: '精纺斜纹呢', unit: '米' } as any);
    root.fulfillment.warehouses.push(
      { id: 'w1', code: 'SH', name: '上海仓', address: '上海', active: true } as any,
      { id: 'w2', code: 'NB', name: '宁波仓', address: '宁波', active: true } as any,
    );
    root.fulfillment.purchases.push({ id: 'po', orderId: 'o', lineId: 'l', unit: '米', kind: 'finished', state: 'approved', price: 10, currency: 'CNY' } as any);
    root.fulfillment.receipts.push({ id: 'rc', purchaseId: 'po', quantity: 100, destination: 'warehouse' } as any);
    root.productions.push({ id: 'p', sourcePurchaseId: 'po', orderId: 'o', lineId: 'l' } as any);
    root.fulfillment.stock.push({
      id: 's', purchaseId: 'po', receiptId: 'rc', orderId: 'o', lineId: 'l', name: '精纺斜纹呢', unit: '米',
      quantity: 100, available: 100, onHand: 100, warehouseId: 'w1', location: 'A-01',
      positions: [{ location: 'A-01', available: 100 }], owner: '公司', createdAt: '2026-10-01T02:00:00Z',
    } as any);
    const run = (command: any, actorId = 'warehouse') => applyFulfillmentCommand(root, command, as(actorId));
    return { root, run, as, stock: () => root.fulfillment.stock.find(s => s.id === 's')! };
  }

  it('blocks warehouseId auto-folding while an un-departed shipment reservation exists, preventing cross-warehouse drift on issue reversal', () => {
    const f = setupWarehouseFixture();
    const sh: any = {
      id: 'sh-1', code: 'SHP-1', consignee: '收货人', state: 'preparing',
      lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 30, factoryConfirmedAt: '2026-11-03', sources: [{ kind: 'warehouse', stockId: 's', quantity: 30 }] }],
    };
    f.root.fulfillment.shipments.push(sh);
    replaceWarehouseShipmentReservations(f.root, sh, f.as('warehouse'));
    issueWarehouseShipment(f.root, sh, 's', f.as('warehouse'), '仓库交运单');
    expect(f.stock()).toMatchObject({ warehouseId: 'w1', available: 70, onHand: 70 });

    // Transfer the remaining 70m from A-01 (w1) to B-01 (w2) and receive
    const trId = f.run({
      type: 'fulfillment.stock.transfer',
      payload: { stockId: 's', quantity: 70, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'B-01', carrier: '卡车', note: '转宁波仓' },
    }).id!;
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: trId, note: '宁波仓点收' } });

    // MUST NOT fold stock.warehouseId to w2 because sh-1 reservation is unreleased!
    expect(f.stock().warehouseId).toBe('w1');
    expect(f.stock().positions!.filter(p => p.available > 0)).toEqual([{ location: '宁波仓 · B-01', available: 70 }]);

    // Reverse pre-departure warehouse issue -> 30m returns accurately to A-01 in w1 (上海仓), NOT w2!
    reverseWarehouseShipmentIssue(f.root, sh, 's', f.as('warehouse'), '改期退回上海原仓');
    const active = f.stock().positions!.filter(p => p.available > 0);
    expect(active).toEqual(expect.arrayContaining([
      { location: '宁波仓 · B-01', available: 70 },
      { location: 'A-01', available: 30 },
    ]));
    expect(warehouseIdOfStockPosition(f.root.fulfillment.warehouses, f.stock(), 'A-01')).toBe('w1');
    expect(warehouseIdOfStockPosition(f.root.fulfillment.warehouses, f.stock(), '宁波仓 · B-01')).toBe('w2');
  });

  it('blocks warehouseId auto-folding while a pending stock count references the lot so the count remains approvable', () => {
    const f = setupWarehouseFixture();
    // Move 40m to w2 first (split across w1 and w2)
    const tr1 = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 40, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'B-01', carrier: '卡车', note: '首批转仓' } }).id!;
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: tr1, note: '到仓' } });

    // Create pending stock count on '宁波仓 · B-01' (book 40 -> counted 38, diff -2)
    const countId = f.run({
      type: 'fulfillment.stock.count',
      payload: { warehouseId: 'w2', lines: [{ stockId: 's', location: '宁波仓 · B-01', counted: 38 }], note: '宁波仓抽盘差异' },
    }).id!;
    expect(f.root.fulfillment.stockCounts!.find(c => c.id === countId)?.state).toBe('pending');

    // Transfer remaining 60m from w1 to w2 and receive
    const tr2 = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 60, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'B-02', carrier: '卡车', note: '余量转仓' } }).id!;
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: tr2, note: '到仓' } });

    // Must NOT fold stock.warehouseId or strip '宁波仓 · ' prefix while pending count exists
    expect(f.stock().warehouseId).toBe('w1');
    expect(f.stock().positions!.find(p => p.location === '宁波仓 · B-01')?.available).toBe(40);

    // Pending count approval now succeeds cleanly without failing '账面已变化'
    f.run({ type: 'fulfillment.stock.count.decide', payload: { id: countId, decision: 'approved', note: '核对无误批准' } }, 'reviewer');
    expect(f.root.fulfillment.stockCounts!.find(c => c.id === countId)?.state).toBe('approved');
    expect(f.stock().positions!.find(p => p.location === '宁波仓 · B-01')?.available).toBe(38);
    expect(f.stock().available).toBe(98);
  });

  it('restores exact origin warehouse & prefix on reverseWarehouseShipmentIssue even across split warehouses or legacy warehouseId change', () => {
    const f = setupWarehouseFixture();
    // Split lot: 60m in w1 ('A-01') + 40m in w2 ('宁波仓 · B-01')
    const tr = f.run({ type: 'fulfillment.stock.transfer', payload: { stockId: 's', quantity: 40, sourceLocation: 'A-01', toWarehouseId: 'w2', toLocation: 'B-01', carrier: '卡车', note: '分仓' } }).id!;
    f.run({ type: 'fulfillment.stock.transfer.receive', payload: { id: tr, note: '到仓' } });

    const sh: any = {
      id: 'sh-split', code: 'SHP-SPLIT', consignee: '收货人', state: 'preparing',
      lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 80, factoryConfirmedAt: '2026-11-03', sources: [{ kind: 'warehouse', stockId: 's', quantity: 80 }] }],
    };
    f.root.fulfillment.shipments.push(sh);
    replaceWarehouseShipmentReservations(f.root, sh, f.as('warehouse'));
    issueWarehouseShipment(f.root, sh, 's', f.as('warehouse'), '跨仓合并交运');

    const issueMoves = f.root.fulfillment.stockMovements.filter(m => m.kind === 'issue' && m.shipmentLink?.shipmentId === 'sh-split');
    expect(issueMoves.map(m => [m.sourceLocation, m.warehouseId, m.quantity])).toEqual([
      ['A-01', 'w1', 60],
      ['宁波仓 · B-01', 'w2', 20],
    ]);

    // Simulate legacy fold where stock.warehouseId had changed to w2 before reversal
    f.stock().warehouseId = 'w2';
    f.stock().positions = [{ location: 'B-01', available: 20 }];
    f.stock().location = 'B-01';

    reverseWarehouseShipmentIssue(f.root, sh, 's', f.as('warehouse'), '撤回跨仓交运');
    const active = f.stock().positions!.filter(p => p.available > 0);
    // 60m from w1 MUST get '上海仓 · A-01' prefix (stays in w1); 20m from w2 merges cleanly into bare 'B-01' (40m in w2)!
    expect(active).toEqual(expect.arrayContaining([
      { location: '上海仓 · A-01', available: 60 },
      { location: 'B-01', available: 40 },
    ]));
    expect(warehouseIdOfStockPosition(f.root.fulfillment.warehouses, f.stock(), '上海仓 · A-01')).toBe('w1');
    expect(warehouseIdOfStockPosition(f.root.fulfillment.warehouses, f.stock(), 'B-01')).toBe('w2');
  });

  it('eliminates IEEE-754 half-up drift in stockUnitCost for fabric processing returns', () => {
    const f = fabricStagedFixture({ lossPercent: 5 });
    // Set greige price = 1.155 (exact half-up trap in IEEE-754: 1.155 * 100 = 115.49999999999999 -> Math.round gave 1.15!)
    f.state.fulfillment.purchases.find(p => p.id === f.greige)!.price = 1.155;
    f.state.fulfillment.purchases.find(p => p.id === f.dyeing)!.price = 0;
    const deliveryId = f.deliver(100);
    f.run({ type: 'fulfillment.materials.confirm', payload: { kind: 'direct', id: deliveryId, acceptedQuantity: 100, rejectedQuantity: 0, expectedReceivingRevision: 0, evidence: '点收100米' } });
    f.release();
    f.run({ type: 'fulfillment.procurement.receive', payload: { id: f.dyeing, quantity: 100, rejected: 0, destination: 'warehouse', location: '上海仓', date: '2026-10-13', evidence: '码单', fileIds: [] } });
    const stock = f.state.fulfillment.stock.find(s => s.purchaseId === f.dyeing)!;
    expect(stockUnitCost(f.state, stock)).toEqual({ unitCost: 1.16, currency: 'CNY' });
  });
});

describe('W35 Track 1 — Item 4: Staged fabric outsourcing exact fixed-point over-loss conservation', () => {
  function runStagedCase(inputQty: number, outputQty: number, agreedLossPercent: number, greigePrice = 8.6) {
    const f = fabricStagedFixture({ lossPercent: agreedLossPercent, greigeQty: inputQty });
    f.state.fulfillment.purchases.find(p => p.id === f.greige)!.price = greigePrice;
    f.state.fulfillment.purchases.find(p => p.id === f.dyeing)!.quantity = Math.max(3600, outputQty);
    const deliveryId = f.deliver(inputQty);
    f.run({
      type: 'fulfillment.materials.confirm',
      payload: { kind: 'direct', id: deliveryId, acceptedQuantity: inputQty, rejectedQuantity: 0, expectedReceivingRevision: 0, evidence: '染厂验坯' },
    });
    f.release();
    const receiptId = f.run({
      type: 'fulfillment.procurement.receive',
      payload: { id: f.dyeing, quantity: outputQty, rejected: 0, destination: 'warehouse', location: '上海仓', date: '2026-10-13', evidence: '染厂回交码单', fileIds: [] },
    }).id!;
    return { f, receiptId, balance: fabricStageBalance(f.state, f.dyeing)! };
  }

  it('conserves exact over-loss metres and deduction amounts at 30,000m / 5% agreed loss (28,500 -> 0m, 28,499 -> 1m, 28,498 -> 2m)', () => {
    const exact = runStagedCase(30000, 28500, 5, 8.6);
    expect(exact.balance).toMatchObject({ input: 30000, output: 28500, lossPercent: 5, overAllowance: false });
    expect(exact.balance.lossCost).toEqual({ currency: 'CNY', amount: 12900, overAmount: 0, overQuantity: 0 });

    // 28,499m received -> true loss 1,501m, allowed 1,500m, true over-loss 1m (previously missed as 0!)
    const over1 = runStagedCase(30000, 28499, 5, 8.6);
    expect(over1.balance).toMatchObject({ input: 30000, output: 28499, lossPercent: 5, overAllowance: true });
    expect(over1.balance.lossCost).toEqual({ currency: 'CNY', amount: 12908.6, overAmount: 8.6, overQuantity: 1 });
    // Settlement automatically brings in the 8.60 CNY over-loss deduction dispute
    over1.f.run({ type: 'payable.settlement.submit', payload: { purchaseId: over1.f.dyeing, receiptIds: [over1.receiptId], final: true } });
    expect(over1.f.state.payables!.settlements!.at(-1)!.disputes).toEqual([
      expect.objectContaining({ overLoss: true, amount: 8.6 }),
    ]);

    // 28,498m received -> true loss 1,502m, allowed 1,500m, true over-loss 2m (previously overcharged 50% as 3m!)
    const over2 = runStagedCase(30000, 28498, 5, 8.6);
    expect(over2.balance).toMatchObject({ input: 30000, output: 28498, lossPercent: 5.01, overAllowance: true });
    expect(over2.balance.lossCost).toEqual({ currency: 'CNY', amount: 12917.2, overAmount: 17.2, overQuantity: 2 });
  });

  it('handles fractional agreed loss, 4-decimal greige price, 0% agreed loss and output > input accurately', () => {
    // 1) 1,000m input, 3.75% agreed loss (allowed 37.5m), output 950m (lost 50m -> over 12.5m), price 8.6255 CNY/m
    //    lost amount = 50 * 8.6255 = 431.275 -> half-up 431.28; over amount = 12.5 * 8.6255 = 107.81875 -> half-up 107.82
    const frac = runStagedCase(1000, 950, 3.75, 8.6255);
    expect(frac.balance).toMatchObject({ input: 1000, output: 950, lossPercent: 5, overAllowance: true });
    expect(frac.balance.lossCost).toEqual({ currency: 'CNY', amount: 431.28, overAmount: 107.82, overQuantity: 12.5 });

    // 2) 0% agreed loss: every lost metre is over-allowance
    const zeroAgreed = runStagedCase(500, 495, 0, 10);
    expect(zeroAgreed.balance).toMatchObject({ overAllowance: true, lossPercent: 1 });
    expect(zeroAgreed.balance.lossCost).toEqual({ currency: 'CNY', amount: 50, overAmount: 50, overQuantity: 5 });

    // 3) Output > input: never negative loss or overAllowance
    const excess = runStagedCase(500, 510, 5, 10);
    expect(excess.balance).toMatchObject({ lossPercent: null, overAllowance: false, outputExceedsInput: true, lossCost: null });
  });
});
