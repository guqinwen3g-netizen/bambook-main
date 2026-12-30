import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyFulfillmentCommand, applyFulfillmentSampleMove } from '../shared/mistFulfillment';
import { applyOrderGovernanceCommand } from '../shared/mistOrderGovernance';
import { applyMarketCommand } from '../shared/mistMarket';
import { MAX_CRM_FOLLOWUPS } from '../shared/mistCrm';
import { sanitizeApprovalFabricDetails } from './access';
import { erpReadKeys } from './repository';

const NOW = '2026-12-30T10:00:00.000Z';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bn2-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
  return createMistState(ctx, 'demo');
}

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `ctx-${++seq}`,
    actorId: 'owner-1',
    actorName: '管理员',
    now: NOW,
    can: () => true,
    members: [
      { id: 'owner-1', name: '管理员', active: true, groups: ['garment', 'fabric'] } as any,
      { id: 'u-2', name: '审批人', active: true, groups: ['garment', 'fabric'] } as any,
    ],
    ...overrides,
  };
}

describe('Wave BN2: pricing params mask, rebase keys, quarantine dispose cap exemption, fulfillment rollback, governance amount guard & dev/lead caps', () => {
  it('BN2-01: sanitizeApprovalFabricDetails masks garment and fabric standard pricing parameter margin & commission percentages', () => {
    const sanitized = sanitizeApprovalFabricDetails({
      details: [
        {
          label: '定价试算 · 第 1 行',
          value: '净成本 42.50 CNY；成本加成 18%；佣金 3%；成衣标准参数 V2：成本加成 18%、佣金 3%（2026-01-01 起生效）；依据：机密采购单价；成衣标准参数 V1：伪造；绝密折扣 35%；偏离理由：特批；需人工复核：绝密渠道',
        },
        {
          label: '定价试算 · 第 2 行',
          value: '面料标准参数 V5：成本加成 15%、佣金 2.5%（2026-06-01 起生效）；报价 12.00 USD',
        },
      ],
    });
    expect(sanitized.details[0].value).toContain('成衣标准参数 V2：已隐藏');
    expect(sanitized.details[0].value).toContain('依据：已隐藏');
    expect(sanitized.details[0].value).toContain('偏离理由：已隐藏');
    expect(sanitized.details[0].value).not.toContain('18%');
    expect(sanitized.details[0].value).not.toContain('3%');
    expect(sanitized.details[0].value).not.toContain('机密采购单价');
    expect(sanitized.details[0].value).not.toContain('绝密折扣');
    expect(sanitized.details[0].value).not.toContain('绝密渠道');
    expect(sanitized.details[1].value).toContain('面料标准参数 V5：已隐藏');
    expect(sanitized.details[1].value).toContain('报价 12.00 USD');
    expect(sanitized.details[1].value).not.toContain('15%');
    expect(sanitized.details[1].value).not.toContain('2.5%');
  });

  it('BN2-02: erpReadKeys covers full read sets for finance.period.close/reopen and fxrate.reval.post/void', () => {
    const s = makeState();
    for (const type of ['finance.period.close', 'finance.period.reopen'] as const) {
      const flat = (erpReadKeys(s, { type, payload: { period: '2026-12' } } as any) || []).map(k => k.join('/'));
      expect(flat).toContain('k:fxPeriodRates');
      expect(flat).toContain('k:orderFunding');
      expect(flat).toContain('k:financeReversals');
      expect(flat).toContain('k:platform/k:claims');
      expect(flat).toContain('k:fulfillment/k:documents');
    }
    for (const type of ['fxrate.reval.post', 'fxrate.reval.void'] as const) {
      const flat = (erpReadKeys(s, { type, payload: { period: '2026-12' } } as any) || []).map(k => k.join('/'));
      expect(flat).toContain('k:platform/k:credits');
      expect(flat).toContain('k:platform/k:creditApplications');
      expect(flat).toContain('k:exportRebate/k:claims');
      expect(flat).toContain('k:platform/k:claims');
      expect(flat).toContain('k:financeReversals');
      expect(flat).toContain('k:fulfillment/k:documents');
    }
  });

  it('BN2-03: erpReadKeys covers all 7 PDF document generation commands', () => {
    const s = makeState();
    const cust = s.customers[0];
    const order = s.orders.find(o => o.customerId) || s.orders[0];
    const orderLine = s.orderLines.find(l => l.orderId === order.id)!;
    const dev = s.devs[0];
    const ver = s.versions.find(v => v.devId === dev.id)!;
    const quote = s.market.quotations[0];
    const sup = s.market.suppliers[0];

    s.platform.credits.push({
      id: 'cr-bn2',
      claimId: 'cl-bn2',
      customerId: cust.id,
      sourceInvoiceId: 'inv-bn2',
    } as any);
    s.fulfillment.purchases.push(
      { id: 'po-bn2-a', groupId: 'grp-bn2', supplierId: sup.id, orderId: order.id, lineId: orderLine.id } as any,
      { id: 'po-bn2-b', groupId: 'grp-bn2', supplierId: sup.id, orderId: order.id, lineId: orderLine.id } as any,
    );
    s.fulfillment.shipments.push({
      id: 'shp-bn2-doc',
      customerId: cust.id,
      lines: [{ orderId: order.id, lineId: orderLine.id, quantity: 10 }],
    } as any);

    const flatOf = (cmd: any) => (erpReadKeys(s, cmd) || []).map(k => k.join('/'));

    const stmtKeys = flatOf({ type: 'finance.statement.generate', payload: { customerId: cust.id } });
    expect(stmtKeys).toEqual(expect.arrayContaining(['k:settings/k:companyProfile', 'k:bankAccounts', 'k:customerStatements', 'k:orderFunding', 'k:exportRebate', 'k:financeReversals', 'k:orders', 'k:devs', 'k:platform/k:claims', `k:customers/i:${cust.id}`]));

    const creditKeys = flatOf({ type: 'platform.credit.issue', payload: { creditId: 'cr-bn2' } });
    expect(creditKeys).toEqual(expect.arrayContaining(['k:settings/k:companyProfile', 'k:files', 'k:platform/k:credits/i:cr-bn2', 'k:platform/k:claims/i:cl-bn2', `k:customers/i:${cust.id}`, 'k:invoices/i:inv-bn2']));

    const poKeys = flatOf({ type: 'fulfillment.procurement.document', payload: { id: 'po-bn2-a' } });
    expect(poKeys).toEqual(expect.arrayContaining(['k:settings/k:companyProfile', 'k:rfqs', 'k:fulfillment/k:purchases', 'k:fulfillment/k:purchases/i:po-bn2-a', 'k:fulfillment/k:purchases/i:po-bn2-b', `k:market/k:suppliers/i:${sup.id}`, `k:orders/i:${order.id}`, `k:orderLines/i:${orderLine.id}`]));

    const quoteKeys = flatOf({ type: 'market.quotation.document', payload: { id: quote.id } });
    expect(quoteKeys).toEqual(expect.arrayContaining(['k:settings/k:companyProfile', 'k:bankAccounts', 'k:market/k:products', `k:market/k:quotations/i:${quote.id}`, `k:customers/i:${quote.customerId}`]));

    const devNoticeKeys = flatOf({ type: 'development.notice.generate', payload: { devId: dev.id, versionId: ver.id } });
    expect(devNoticeKeys).toEqual(expect.arrayContaining(['k:settings/k:companyProfile', 'k:market/k:suppliers', 'k:rounds', 'k:files', `k:devs/i:${dev.id}`, `k:versions/i:${ver.id}`]));

    const orderDocKeys = flatOf({ type: 'order.document.generate', payload: { orderId: order.id } });
    expect(orderDocKeys).toEqual(expect.arrayContaining(['k:settings/k:companyProfile', 'k:seals', `k:orders/i:${order.id}`, `k:orderLines/i:${orderLine.id}`, `k:customers/i:${order.customerId}`]));
    expect(orderDocKeys).not.toContain('k:orderDocuments');

    const shpDocKeys = flatOf({ type: 'fulfillment.documents.generate', payload: { shipmentId: 'shp-bn2-doc' } });
    expect(shpDocKeys).toEqual(expect.arrayContaining(['k:settings/k:companyProfile', 'k:fulfillment/k:packing', 'k:fulfillment/k:documents', 'k:fulfillment/k:customs', 'k:letterOfCredits', 'k:platform/k:claims', 'k:fulfillment/k:shipments/i:shp-bn2-doc', `k:orders/i:${order.id}`, `k:orderLines/i:${orderLine.id}`]));
  });

  it('BN2-04: erpReadKeys covers receipts/invoice/devBilling/opening imports and expanded fulfillment.documents.issue', () => {
    const s = makeState();
    const order = s.orders[0];
    const orderLine = s.orderLines.find(l => l.orderId === order.id)!;
    const dev = s.devs[0];
    const ver = s.versions.find(v => v.devId === dev.id)!;
    s.fulfillment.shipments.push({ id: 'shp-bn2-iss', lines: [{ orderId: order.id, lineId: orderLine.id, quantity: 5 }] } as any);
    s.fulfillment.documents.push(
      { id: 'doc-bn2-1', shipmentId: 'shp-bn2-iss', kind: 'ci' } as any,
      { id: 'doc-bn2-2', shipmentId: 'shp-bn2-iss', kind: 'pl' } as any,
    );
    s.fulfillment.customs.push({ id: 'cus-bn2-1', shipmentId: 'shp-bn2-iss', status: 'draft' } as any);

    s.platform.invoiceDrafts.push({ id: 'inv-draft-bn2', orderId: order.id, due: '2027-01-15', amount: 100, note: '', state: 'Draft', createdAt: NOW } as any);

    const flatOf = (cmd: any) => (erpReadKeys(s, cmd) || []).map(k => k.join('/'));

    expect(flatOf({ type: 'finance.importReceipts', payload: {} })).toEqual(expect.arrayContaining(['k:receipts', 'k:bankAccounts', 'k:periodCloses']));
    expect(flatOf({ type: 'platform.invoice.issue', payload: { id: 'inv-draft-bn2' } })).toEqual(expect.arrayContaining(['k:platform/k:invoiceDrafts/i:inv-draft-bn2', 'k:invoices', 'k:periodCloses', 'k:customers', 'k:fulfillment/k:shipments', `k:orders/i:${order.id}`, `k:orderLines/i:${orderLine.id}`]));
    expect(flatOf({ type: 'development.billing.issue', payload: { devId: dev.id } })).toEqual(expect.arrayContaining(['k:invoices', 'k:periodCloses', 'k:files', `k:devs/i:${dev.id}`, `k:versions/i:${ver.id}`]));
    expect(flatOf({ type: 'opening.receivable.import', payload: {} })).toEqual(expect.arrayContaining(['k:invoices', 'k:customers', 'k:market/k:relations', 'k:periodCloses']));
    expect(flatOf({ type: 'opening.payable.import', payload: {} })).toEqual(expect.arrayContaining(['k:payables/k:bills', 'k:market/k:suppliers', 'k:market/k:relations', 'k:periodCloses']));

    const issueKeys = flatOf({ type: 'fulfillment.documents.issue', payload: { id: 'doc-bn2-1' } });
    expect(issueKeys).toEqual(expect.arrayContaining([
      'k:seals',
      'k:settings/k:companyProfile',
      'k:bankAccounts',
      'k:customers',
      'k:platform/k:claims',
      'k:fulfillment/k:packing',
      'k:fulfillment/k:customs',
      'k:fulfillment/k:customs/i:cus-bn2-1',
      'k:fulfillment/k:documents/i:doc-bn2-1',
      'k:fulfillment/k:documents/i:doc-bn2-2',
      'k:fulfillment/k:shipments/i:shp-bn2-iss',
      `k:orders/i:${order.id}`,
      `k:orderLines/i:${orderLine.id}`,
    ]));
  });

  it('BN2-05: fulfillment.inventory.quarantine.dispose exempts terminal release/scrap/supplierReturn from 50000 stockMovements cap', () => {
    const s = makeState();
    const order = s.orders[0];
    const line = s.orderLines.find(l => l.orderId === order.id)!;
    const wh = s.fulfillment.warehouses[0] || { id: 'wh-bn2', code: 'WH1', name: '主仓', address: '上海', active: true, createdAt: NOW, updatedAt: NOW };
    if (!s.fulfillment.warehouses.length) s.fulfillment.warehouses.push(wh as any);

    const stock = {
      id: 'stk-q-bn2',
      code: 'STK-Q-BN2',
      name: '复检隔离料',
      unit: 'm',
      quantity: 100,
      onHand: 100,
      locked: 20,
      available: 80,
      warehouseId: wh.id,
      location: 'Q-01',
      positions: [{ location: 'Q-01', available: 80 }],
      orderId: order.id,
      lineId: line.id,
      createdAt: NOW,
    };
    s.fulfillment.stock.push(stock as any);
    s.fulfillment.qcTasks.push({
      id: 'qc-q-bn2',
      code: 'QC-Q-BN2',
      source: { kind: 'orderLine', orderId: order.id, lineId: line.id },
      domain: order.type,
      kind: 'quarantine',
      quarantine: { returnId: 'ret-q-bn2', stockId: stock.id, quantity: 20, unit: 'm', name: stock.name },
      factory: '仓库',
      location: 'Q-01',
      contact: '仓管',
      due: '2026-12-30',
      requestedBy: '管理员',
      assignee: '质检员',
      state: 'reported',
      reportIds: ['rep-q-bn2'],
      createdAt: NOW,
    } as any);
    s.fulfillment.qcReports.push({
      id: 'rep-q-bn2',
      taskId: 'qc-q-bn2',
      result: 'pass',
      opinion: '复检合格',
      reviewer: '质检员',
      reviewedAt: NOW,
      fileIds: [],
    } as any);

    // Fill stockMovements right up to the 50,000 cap including the quarantine return record
    const filler = Array.from({ length: 50000 - s.fulfillment.stockMovements.length - 1 }, (_, i) => ({
      id: `fill-mv-${i}`,
      stockId: 'other',
      kind: 'in',
      quantity: 1,
      location: 'A',
      person: 'P',
      note: '',
      at: NOW,
      actor: 'A',
    }));
    s.fulfillment.stockMovements.push(...(filler as any), {
      id: 'ret-q-bn2',
      stockId: stock.id,
      kind: 'return',
      quantity: 20,
      quarantinedQuantity: 20,
      quarantineTaskId: 'qc-q-bn2',
      location: 'Q-01',
      person: '仓管',
      note: '隔离退回',
      at: NOW,
      actor: '仓管',
    } as any);
    expect(s.fulfillment.stockMovements.length).toBeGreaterThanOrEqual(50000);

    const res = applyFulfillmentCommand(
      s,
      { type: 'fulfillment.inventory.quarantine.dispose', payload: { returnId: 'ret-q-bn2', decision: 'release', evidence: '复检合格释放' } },
      makeCtx(),
    );
    expect(res.stockId).toBe(stock.id);
    expect(stock.locked).toBe(0);
    expect(stock.available).toBe(100);
    expect(s.fulfillment.stockMovements.find(m => m.id === 'ret-q-bn2')?.quarantineDisposition?.decision).toBe('release');
  });

  it('BN2-06: addSample and applyFulfillmentSampleMove roll back atomically on mid-flight failures without partial mutations', () => {
    const s = makeState();
    const order = s.orders[0];
    const line = s.orderLines.find(l => l.orderId === order.id)!;
    const prod = s.productions.find(p => p.orderId === order.id && p.lineId === line.id) || {
      id: 'prod-bn2-atomic',
      orderId: order.id,
      lineId: line.id,
      code: 'PR-BN2',
      factory: '测试工厂',
      quantity: line.qty,
      unit: line.unit,
      stage: '生产中',
    };
    if (!s.productions.some(p => p.id === prod.id)) s.productions.push(prod as any);
    const shpId = 'shp-bn2-atomic';
    s.fulfillment.shipments.push({
      id: shpId,
      code: 'SHP-BN2-A',
      customerId: order.customerId,
      customer: order.customer,
      domain: order.type,
      state: 'preparing',
      mode: 'sea',
      consignee: order.customer,
      lines: [{ orderId: order.id, lineId: line.id, productionId: prod.id, quantity: 10 }],
      fileIds: [],
      createdAt: NOW,
    } as any);

    const beforeSamples = s.fulfillment.samples.length;
    const beforeSampleMoves = s.fulfillment.sampleMovements.length;
    // Trigger initializeShippingSampleBasis failure inside addSample via invalid shippingQuantityBasisKind
    expect(() =>
      applyFulfillmentCommand(
        s,
        {
          type: 'fulfillment.samples.create',
          payload: {
            source: { kind: 'orderLine', orderId: order.id, lineId: line.id, productionId: prod.id },
            name: '原子性测试船样',
            category: order.type === 'garment' ? '成衣' : '面料',
            form: order.type === 'garment' ? '成衣样' : '米样',
            unit: order.type === 'garment' ? '件' : 'm',
            quantity: 1,
            size: order.type === 'garment' ? 'M' : '',
            color: '黑',
            location: '样柜-1',
            role: 'shipping',
            shipmentId: shpId,
            shippingQuantityBasisKind: 'invalid_kind' as any,
            note: '',
            fileIds: [],
          },
        },
        makeCtx(),
      ),
    ).toThrow(/请选择样品数量口径/);
    expect(s.fulfillment.samples.length).toBe(beforeSamples);
    expect(s.fulfillment.sampleMovements.length).toBe(beforeSampleMoves);

    // Trigger applyFulfillmentSampleMove rollback INSIDE try/catch when 2nd ctx.id() (orderCosts expenseId) throws after sample available & sampleMovements.push already ran
    const smpOrder = {
      id: 'smp-bn2-mv',
      code: 'SMP-BN2-MV',
      name: '流转测试样',
      category: '面料',
      form: '米样',
      unit: 'm',
      quantity: 5,
      available: 5,
      location: 'A-1',
      positions: [{ location: 'A-1', available: 5 }],
      source: { kind: 'orderLine', orderId: order.id, lineId: line.id, productionId: prod.id },
      fileIds: [],
      note: '',
      createdAt: NOW,
    };
    s.fulfillment.samples.push(smpOrder as any);
    const origAvail = smpOrder.available;
    const origMoves = s.fulfillment.sampleMovements.length;
    const origExpenses = ((s as any).orderCosts?.expenses || []).length;
    let callIdx = 0;
    expect(() =>
      applyFulfillmentSampleMove(
        s,
        { id: smpOrder.id, kind: 'send', sendPurpose: 'other', quantity: 2, person: '收件方', location: '', sourceLocation: 'A-1', note: '寄样回滚', fee: { amount: 50, currency: 'CNY' } },
        makeCtx({
          id: () => {
            callIdx += 1;
            if (callIdx === 1) return 'mv-bn2-id-1';
            throw new Error('simulated mid-expense failure');
          },
        }),
      ),
    ).toThrow(/simulated mid-expense failure/);
    expect(s.fulfillment.samples.find(x => x.id === smpOrder.id)?.available).toBe(origAvail);
    expect(s.fulfillment.sampleMovements.length).toBe(origMoves);
    expect(((s as any).orderCosts?.expenses || []).length).toBe(origExpenses);
  });

  it('BN2-07: order.governance.saveDraft rejects amount overflow before mutating draft or approved order', () => {
    const s = makeState();
    const order = s.orders.find(o => o.customerId && o.governance?.contract.kind !== 'internal') || s.orders[0];
    order.governance = {
      ...(order.governance || ({} as any)),
      status: 'draft',
      contract: {
        kind: 'external',
        paymentMethod: 'TT',
        paymentNote: 'T/T 30% 定金',
        depositPercent: 30,
        preShipmentPercent: 100,
        incoterm: 'FOB',
        deliveryPlace: 'Shanghai',
        overPercent: 5,
        shortPercent: 5,
        fileIds: [],
      },
      history: [],
    } as any;
    const beforeOrder = structuredClone(order);
    const beforeLines = structuredClone(s.orderLines.filter(l => l.orderId === order.id));
    const beforeEvents = s.events.length;

    const line = s.orderLines.find(l => l.orderId === order.id)!;
    // Each line stays under MAX_MONEY_MINOR_BIG (~1e14 minor), while 100 lines sum to ~1e16 > Number.MAX_SAFE_INTEGER
    const overflowLines = [
      { id: line.id, name: line.name, style: line.style, specification: line.specification || '', qty: 1, unit: line.unit, price: 999999999999.99 },
      ...Array.from({ length: 99 }, (_, i) => ({
        id: `ol-of-${i + 2}`,
        name: `溢出条目-${i + 2}`,
        style: `OF-${i + 2}`,
        specification: '',
        qty: 1,
        unit: line.unit,
        price: 999999999999.99,
      })),
    ];
    expect(() =>
      applyOrderGovernanceCommand(
        s,
        {
          type: 'order.governance.saveDraft',
          payload: {
            orderId: order.id,
            input: order.governance!.contract,
            orderPatch: { due: '2027-06-01', currency: order.currency, season: order.season },
            lines: overflowLines,
          },
        } as any,
        makeCtx(),
      ),
    ).toThrow(/订单金额超出安全范围/);

    expect(order).toEqual(beforeOrder);
    expect(s.orderLines.filter(l => l.orderId === order.id)).toEqual(beforeLines);
    expect(s.events.length).toBe(beforeEvents);

    // Approved order also rejects before creating a pending change or mutating governance
    order.governance!.status = 'approved';
    const beforeApprovedGov = structuredClone(order.governance);
    expect(() =>
      applyOrderGovernanceCommand(
        s,
        {
          type: 'order.governance.saveDraft',
          payload: {
            orderId: order.id,
            input: order.governance!.contract,
            orderPatch: { due: '2027-06-01', currency: order.currency, season: order.season },
            lines: overflowLines,
            reason: '变更调价测试',
          },
        } as any,
        makeCtx(),
      ),
    ).toThrow(/订单金额超出安全范围/);
    expect(order.governance).toEqual(beforeApprovedGov);
    expect(s.events.length).toBe(beforeEvents);
  });

  it('BN2-08: erpReadKeys covers handover.account, handover.customer, market.season.review, order.split and order.merge', () => {
    const s = makeState();
    const flatOf = (cmd: any) => (erpReadKeys(s, cmd) || []).map(k => k.join('/'));

    for (const type of ['handover.account', 'handover.customer'] as const) {
      const keys = flatOf({ type, payload: {} });
      expect(keys).toEqual(
        expect.arrayContaining(['k:customers', 'k:orders', 'k:devs', 'k:fabrics', 'k:crm/k:opportunities', 'k:market/k:relations', 'k:invoices', 'k:productions', 'k:internalDeliveries', 'k:sampleRequests', 'k:tasks', 'k:email/k:accounts', 'k:email/k:messages']),
      );
      expect(keys).not.toContain('k:fulfillment/k:internalDeliveries');
    }
    expect(flatOf({ type: 'market.season.review', payload: { id: 's-1' } })).toEqual(
      expect.arrayContaining(['k:market/k:seasons', 'k:orders', 'k:devs', 'k:market/k:products']),
    );
    for (const type of ['order.split', 'order.merge'] as const) {
      expect(flatOf({ type, payload: {} })).toEqual(
        expect.arrayContaining([
          'k:orders', 'k:orderLines', 'k:productions', 'k:rfqs', 'k:tasks',
          'k:market/k:relations', 'k:market/k:quotations', 'k:crm/k:opportunities',
          'k:fulfillment/k:purchases', 'k:fulfillment/k:shipments', 'k:fulfillment/k:samples', 'k:fulfillment/k:stock',
          'k:fulfillment/k:qcTasks', 'k:fulfillment/k:shippingPlans', 'k:fulfillment/k:shippingTerms', 'k:fulfillment/k:documents',
          'k:invoices', 'k:orderFunding', 'k:orderCosts', 'k:internalFabricAllocations', 'k:internalDeliveries',
          'k:platform/k:claims', 'k:platform/k:invoiceDrafts', 'k:platform/k:risks', 'k:platform/k:boms', 'k:platform/k:pricing',
          'k:letterOfCredits',
        ]),
      );
    }
  });

  it('BN2-09: development.sample.dispatch enforces 500-record per-version cap before deducting sample inventory', () => {
    const s = makeState();
    const dev = s.devs[0];
    const ver = s.versions.find(v => v.devId === dev.id)!;
    dev.closure = undefined;
    dev.billing = undefined;
    const smp = {
      id: 'smp-dev-cap',
      code: 'SMP-DEV-CAP',
      name: '开发样',
      category: '成衣',
      form: '成衣样',
      unit: '件',
      quantity: 10,
      available: 10,
      location: 'S-01',
      positions: [{ location: 'S-01', available: 10 }],
      source: { kind: 'version', devId: dev.id, versionId: ver.id },
      fileIds: [],
      note: '',
      createdAt: NOW,
    };
    s.fulfillment.samples.push(smp as any);
    ver.dispatches = Array.from({ length: 500 }, (_, i) => ({
      id: `disp-${i}`,
      sampleId: smp.id,
      movementId: `mv-${i}`,
      quantity: 1,
      unit: '件',
      purpose: 'customer',
      recipient: '客户',
      at: NOW,
      actor: '管理员',
    })) as any;

    const movesBefore = s.fulfillment.sampleMovements.length;
    expect(() =>
      applyMistCommand(
        s,
        {
          type: 'development.sample.dispatch',
          payload: {
            devId: dev.id,
            versionId: ver.id,
            sampleId: smp.id,
            quantity: 1,
            purpose: 'other',
            recipient: '收件方',
            note: '寄样测试',
          },
        } as any,
        makeCtx(),
      ),
    ).toThrow(/单个开发版本寄样记录已达上限/);
    expect(s.fulfillment.samples.find(x => x.id === smp.id)?.available).toBe(10);
    expect(s.fulfillment.sampleMovements.length).toBe(movesBefore);
  });

  it('BN2-10: market.lead.convertToCrm and market.lead.transition enforce MAX_CRM_FOLLOWUPS atomically before mutating lead or customer', () => {
    const s = makeState();
    const show = s.market.shows[0] || {
      id: 'show-bn2',
      name: '测试展',
      location: '上海',
      seasonId: '',
      startDate: '2026-12-01',
      endDate: '2026-12-05',
      booth: 'A1',
      attendees: 'A',
      cost: '0',
      currency: 'USD',
      status: 'Ongoing',
      fileIds: [],
      note: '',
      createdAt: NOW,
      updatedAt: NOW,
    };
    if (!s.market.shows.length) s.market.shows.push(show as any);
    const lead = {
      id: 'lead-bn2-cap',
      name: '王联系人',
      company: 'BN2 新客有限公司',
      email: 'bn2@example.test',
      phone: '',
      demand: '开发面料',
      source: 'show' as const,
      parentId: show.id,
      customerId: '',
      status: 'Following' as const,
      followUpDate: '2027-01-10',
      estimatedValue: '5000',
      actualValue: '0',
      currency: 'USD',
      convertedAt: null,
      followUps: [
        { at: NOW, actor: '管理员', status: 'New', note: '首次跟进' },
        { at: NOW, actor: '管理员', status: 'Following', note: '二次跟进' },
      ],
      fileIds: [],
      note: '线索备注',
      createdAt: NOW,
      updatedAt: NOW,
    };
    s.market.leads.push(lead as any);

    // Fill crm.followUps to MAX_CRM_FOLLOWUPS - 1 so migrating 2 followUps exceeds cap
    const needed = MAX_CRM_FOLLOWUPS - 1 - s.crm.followUps.length;
    if (needed > 0) {
      for (let i = 0; i < needed; i++) {
        s.crm.followUps.push({
          id: `fu-fill-${i}`,
          customerId: s.customers[0].id,
          method: 'other',
          content: 'fill',
          at: NOW,
          nextDate: '',
          nextTaskId: '',
          link: null,
          actor: '管理员',
          createdAt: NOW,
        });
      }
    }
    const custCountBefore = s.customers.length;
    const oppCountBefore = s.crm.opportunities.length;
    const fuCountBefore = s.crm.followUps.length;

    // 1) market.lead.convertToCrm must fail before creating customer/contact/opportunity
    expect(() =>
      applyMistCommand(
        s,
        {
          type: 'market.lead.convertToCrm',
          payload: {
            id: lead.id,
            opportunity: { title: '测试商机', domain: 'fabric', amount: '5000', currency: 'USD', expectedDate: '2027-02-01' },
          },
        } as any,
        makeCtx(),
      ),
    ).toThrow(/跟进记录将超过上限/);
    expect(s.customers.length).toBe(custCountBefore);
    expect(s.crm.opportunities.length).toBe(oppCountBefore);
    expect(s.crm.followUps.length).toBe(fuCountBefore);
    expect(s.market.leads.find(l => l.id === lead.id)?.status).toBe('Following');

    // 2) Direct applyMarketCommand market.lead.transition (Converted) must NOT partially mutate lead fields
    const targetCustId = s.customers[0].id;
    expect(() =>
      applyMarketCommand(
        s,
        { type: 'market.lead.transition', payload: { id: lead.id, status: 'Converted', customerId: targetCustId, actualValue: '5000', note: '转客户' } },
        makeCtx(),
        { allowLeadConvert: true },
      ),
    ).toThrow(/跟进记录将超过上限/);
    const afterLead = s.market.leads.find(l => l.id === lead.id)!;
    expect(afterLead.status).toBe('Following');
    expect(afterLead.customerId).toBe('');
    expect(afterLead.convertedAt).toBeNull();
    expect(s.crm.followUps.length).toBe(fuCountBefore);
  });
});
