import { describe, expect, it } from 'vitest';
import { createMistState } from '../shared/mistWorkspace';
import type { TokenPayload } from '../auth/service';
import { agentCatalog, agentGet, agentQuery, agentRelated, rowReferencesId } from './agentRead';
import { collectTaskSources } from './agentTaskVisibility';

function actorWith(permissions: string[]): TokenPayload {
  return {
    userId: 'user-1',
    displayName: '测试员',
    roleIds: [],
    roles: [],
    permissions,
    authorizationLoaded: true,
  } as TokenPayload;
}

describe('agentRead Track M extensions', () => {
  it('exposes orderDate on order and due/note on order_line in summary and detail', () => {
    const state = createMistState({ id: () => 'id-1', now: '2026-12-01T00:00:00Z', actorId: 'user-1', actorName: '测试员' }, 'empty');
    (state.orders as any[]).push({
      id: 'ord-1',
      code: '144749',
      type: 'garment',
      customerId: 'cus-1',
      customer: 'Acme Apparel',
      season: 'SS27',
      lines: 2,
      qty: 300,
      amount: 3000,
      currency: 'USD',
      due: '2027-01-15',
      progress: 0,
      state: '待排产',
      tone: 'accent',
      owner: '测试员',
      ownerId: 'user-1',
      tradeScope: 'export',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      orderDate: '2026-11-28',
    });
    (state.orderLines as any[]).push({
      id: 'line-1',
      orderId: 'ord-1',
      name: 'RD7302/PCHR 针织衫',
      style: 'RD7302/PCHR',
      qty: 150,
      unit: '件',
      price: 10,
      made: 0,
      qc: 0,
      fulfillmentMode: 'full_package',
      color: 'Navy',
      sizeRange: 'S-XL',
      composition: '100% Cotton',
      weight: '220gsm',
      width: '180cm',
      supplierRef: 'SUP-A',
      extraTag1: 'v1',
      extraTag2: 'v2',
      due: '2027-01-15',
      note: '第一批先发东岸仓',
    });

    const actor = actorWith(['orders:read']);
    const queriedOrders = agentQuery(state, actor, { type: 'order', q: '2026-11-28' });
    expect(queriedOrders.results).toHaveLength(1);
    expect(queriedOrders.results[0].summary).toMatchObject({ code: '144749', orderDate: '2026-11-28' });
    expect(agentGet(state, actor, 'order', 'ord-1').data).toMatchObject({ orderDate: '2026-11-28' });

    const queriedLines = agentQuery(state, actor, { type: 'order_line', q: '东岸仓' });
    expect(queriedLines.results).toHaveLength(1);
    expect(queriedLines.results[0].summary).toMatchObject({ due: '2027-01-15', note: '第一批先发东岸仓' });
    expect(agentGet(state, actor, 'order_line', 'line-1').data).toMatchObject({ due: '2027-01-15', note: '第一批先发东岸仓' });
  });

  it('exposes and searches externalRef on invoice and shipment_document', () => {
    const state = createMistState({ id: () => 'id-2', now: '2026-12-01T00:00:00Z', actorId: 'user-1', actorName: '测试员' }, 'empty');
    (state.invoices as any[]).push({
      id: 'inv-1',
      code: 'INV-2026-0001',
      orderId: 'ord-1',
      order: '144749',
      customer: 'Acme Apparel',
      due: '2027-02-01',
      amount: 12000,
      open: 12000,
      currency: 'USD',
      issuedAt: '2026-12-01',
      issuedById: 'user-1',
      financeStatus: 'confirmed',
      sourceDocumentId: 'doc-1',
      customerId: 'cus-1',
      extraField1: 'a',
      extraField2: 'b',
      externalRef: 'CUSTOM-CI-8899',
    });
    (state.fulfillment.documents as any[]).push({
      id: 'doc-1',
      shipmentId: 'sh-1',
      orderId: 'ord-1',
      type: 'CI',
      number: 'CI-2026-0001',
      version: 1,
      title: '商业发票 CI-2026-0001',
      dueDate: '2027-02-01',
      content: 'Commercial invoice content',
      fileIds: [],
      status: 'issued',
      createdAt: '2026-12-01T00:00:00Z',
      issuedAt: '2026-12-01T00:00:00Z',
      actor: '测试员',
      invoiceId: 'inv-1',
      externalRef: 'EXT-DOC-7766',
    });

    const actor = actorWith(['invoices:read', 'customs:read']);
    const invQuery = agentQuery(state, actor, { type: 'invoice', q: 'CUSTOM-CI-8899' });
    expect(invQuery.results).toHaveLength(1);
    expect(invQuery.results[0].summary).toMatchObject({ code: 'INV-2026-0001', externalRef: 'CUSTOM-CI-8899' });
    expect(agentGet(state, actor, 'invoice', 'CUSTOM-CI-8899').id).toBe('inv-1');

    const docQuery = agentQuery(state, actor, { type: 'shipment_document', q: 'EXT-DOC-7766' });
    expect(docQuery.results).toHaveLength(1);
    expect(docQuery.results[0].summary).toMatchObject({ number: 'CI-2026-0001', externalRef: 'EXT-DOC-7766' });
    expect(agentGet(state, actor, 'shipment_document', 'doc-1').data).toMatchObject({ externalRef: 'EXT-DOC-7766' });
  });

  it('supports shipping_plan query, detail, order relations, link routing, and defensive empty read', () => {
    const state = createMistState({ id: () => 'id-3', now: '2026-12-01T00:00:00Z', actorId: 'user-1', actorName: '测试员' }, 'empty');
    const actor = actorWith(['shipments:read', 'orders:read', 'relations:read']);

    expect(agentCatalog(actor).map(t => t.type)).toContain('shipping_plan');
    // 防御性读取：shippingPlans 不存在时返回空列表不抛错
    expect(agentQuery(state, actor, { type: 'shipping_plan' }).results).toEqual([]);

    (state.customers as any[]).push({ id: 'cus-1', code: 'C01', name: 'Nordic Retail' });
    (state.orders as any[]).push({
      id: 'ord-1',
      code: 'SO-2026-0100',
      type: 'garment',
      customerId: 'cus-1',
      customer: 'Nordic Retail',
      season: 'SS27',
      lines: 1,
      qty: 500,
      amount: 5000,
      currency: 'USD',
      due: '2027-01-20',
      progress: 0,
      state: '待出运',
      tone: 'accent',
      owner: '测试员',
      ownerId: 'user-1',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    });
    (state.fulfillment as any).shippingPlans = [
      {
        id: 'sp-1',
        code: 'SP-2026-001',
        customerId: 'cus-1',
        targetDate: '2027-01-12',
        consignee: 'Hamburg DC',
        status: 'planned',
        orderIds: ['ord-1'],
        lines: [{ orderId: 'ord-1', lineId: 'line-1', qty: 500 }],
      },
    ];

    for (const q of ['Nordic', '2027-01-12', 'Hamburg', 'planned', 'SO-2026-0100']) {
      const hit = agentQuery(state, actor, { type: 'shipping_plan', q });
      expect(hit.results, `query should match "${q}"`).toHaveLength(1);
      expect(hit.results[0].id).toBe('sp-1');
    }

    const detail = agentGet(state, actor, 'shipping_plan', 'sp-1');
    expect(detail.link).toBe('bambook://open?view=shipments&id=sp-1&section=plans');
    expect(detail.data).toMatchObject({ id: 'sp-1', consignee: 'Hamburg DC', targetDate: '2027-01-12' });

    const relFromPlan = agentRelated(state, actor, 'shipping_plan', 'sp-1');
    expect(relFromPlan.related).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'order', id: 'ord-1', relation: 'references' }),
        expect.objectContaining({ type: 'customer', id: 'cus-1', relation: 'references' }),
      ]),
    );

    const relFromOrder = agentRelated(state, actor, 'order', 'ord-1');
    expect(relFromOrder.related).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'shipping_plan', id: 'sp-1', relation: 'referenced_by' }),
      ]),
    );

    const noShipPerm = actorWith(['orders:read']);
    expect(agentCatalog(noShipPerm).map(t => t.type)).not.toContain('shipping_plan');
    expect(() => agentQuery(state, noShipPerm, { type: 'shipping_plan' })).toThrow();
  });

  it('computes fallback receipt_record remaining and invoice open in integer cents without float drift', () => {
    const state = createMistState({ id: () => 'id-1', now: '2026-12-01T00:00:00Z', actorId: 'user-1', actorName: '测试员' }, 'empty');
    (state.receipts as any[]).push({ id: 'rec-1', code: 'BR-1', date: '2026-12-01', payer: 'Acme', amount: 19.99, currency: 'USD', ref: 'R1', state: 'unmatched' });
    (state.invoices as any[]).push({ id: 'inv-1', code: 'INV-1', orderId: 'ord-1', order: 'SO-1', customer: 'Acme', due: '2026-12-31', amount: 100.3, currency: 'USD' });
    (state.allocations as any[]).push(
      { id: 'al-1', receiptId: 'rec-1', invoiceId: 'inv-1', amount: 0.1, receiptAmount: 19.9, currency: 'USD', createdAt: '2026-12-01T00:00:00Z', actor: '财务' },
      { id: 'al-2', receiptId: 'rec-2', invoiceId: 'inv-1', amount: 0.2, currency: 'USD', createdAt: '2026-12-01T00:00:00Z', actor: '财务' },
    );
    const actor = actorWith(['invoices:read', 'vouchers:read']);
    expect((agentGet(state, actor, 'receipt_record', 'rec-1') as any).balance).toEqual({ amount: 19.99, allocated: 19.9, remaining: 0.09 });
    expect((agentGet(state, actor, 'invoice', 'inv-1') as any).balance).toEqual({
      amount: 100.3,
      allocated: 0.3,
      credited: 0,
      bankCharges: 0,
      writtenOff: 0,
      open: 100,
      financeStatus: 'confirmed',
      voided: false,
    });
  });

  it('requires both invoices:read and vouchers:read for payables, receipts, finance reversals, and period_close while keeping invoices single-scoped (P1-4)', () => {
    const state = createMistState({ id: () => 'id-p14', now: '2026-12-01T00:00:00Z', actorId: 'user-1', actorName: '测试员' }, 'empty');
    (state.invoices as any[]).push({ id: 'inv-1', code: 'CI-1', orderId: 'ord-1', order: 'SO-1', customer: 'Acme', due: '2026-12-31', amount: 100, open: 100, currency: 'USD' });
    (state as any).customerStatements = [{ id: 'cs-1', code: 'STMT-1', customerId: 'cus-1' }];
    (state.receipts as any[]).push({ id: 'rec-1', code: 'BR-1', date: '2026-12-01', payer: 'Acme', amount: 100, remaining: 0, currency: 'USD', ref: 'R1', state: 'matched' });
    (state.allocations as any[]).push({ id: 'al-1', receiptId: 'rec-1', invoiceId: 'inv-1', amount: 100, currency: 'USD' });
    (state as any).financeReversals = [{ id: 'fr-1', code: 'REV-1', targetId: 'rec-1' }];
    state.periodCloses = [{ month: '2026-09', closedAt: '2026-10-02T00:00:00Z', closedBy: '财务', note: '结账核对备注' }];
    (state as any).fxRecords = [{ id: 'fx-1', code: 'FX-1', currency: 'USD', amount: 100 }];
    Object.assign(state.payables!, {
      settlements: [{ id: 'st-1', code: 'SET-1', purchaseId: 'po-1' }],
      bills: [{ id: 'b-1', code: 'AP-1', supplierId: 'sup-1', amount: 50, currency: 'CNY', lines: [] }],
      plans: [{ id: 'pl-1', code: 'PP-1', purchaseId: 'po-1' }],
      requests: [{ id: 'pr-1', code: 'PR-1', purpose: 'bill', lines: [{ billId: 'b-1', amount: 50 }] }],
      payments: [{ id: 'sp-1', code: 'PAY-1', amount: 50, currency: 'CNY' }],
      allocations: [{ id: 'pa-1', supplierPaymentId: 'sp-1', billId: 'b-1', amount: 50 }],
      deductions: [{ id: 'dd-1', code: 'DD-1', billId: 'b-1', amount: 10 }],
      reversals: [{ id: 'rv-1', code: 'PRV-1', targetId: 'sp-1' }],
      prepaymentMoves: [{ id: 'pm-1', code: 'PM-1', purchaseId: 'po-1' }],
    });

    const dualScoped: Array<[string, string]> = [
      ['payable_settlement', 'st-1'],
      ['payable_bill', 'b-1'],
      ['payment_plan', 'pl-1'],
      ['payment_request', 'pr-1'],
      ['supplier_payment', 'sp-1'],
      ['payment_allocation', 'pa-1'],
      ['payable_deduction', 'dd-1'],
      ['payable_reversal', 'rv-1'],
      ['prepayment_move', 'pm-1'],
      ['receipt_record', 'rec-1'],
      ['receipt_allocation', 'al-1'],
      ['finance_reversal', 'fr-1'],
      ['period_close', '2026-09'],
    ];

    const invoiceOnly = actorWith(['invoices:read']);
    const invoiceOnlyCatalog = agentCatalog(invoiceOnly).map(t => t.type);
    expect(invoiceOnlyCatalog).toContain('invoice');
    expect(invoiceOnlyCatalog).toContain('customer_statement');
    expect(agentGet(state, invoiceOnly, 'invoice', 'inv-1').id).toBe('inv-1');
    expect(agentRelated(state, invoiceOnly, 'invoice', 'inv-1').related.map(r => r.type)).not.toContain('receipt_allocation');
    for (const [type, id] of dualScoped) {
      expect(invoiceOnlyCatalog, `invoices:read alone must not expose ${type}`).not.toContain(type);
      expect(() => agentQuery(state, invoiceOnly, { type }), `query ${type} must throw 403`).toThrow(/无权读取/);
      expect(() => agentGet(state, invoiceOnly, type, id), `get ${type} must throw 403`).toThrow(/无权读取/);
    }

    const voucherOnly = actorWith(['vouchers:read']);
    const voucherOnlyCatalog = agentCatalog(voucherOnly).map(t => t.type);
    expect(voucherOnlyCatalog).toContain('fx_record');
    expect(agentGet(state, voucherOnly, 'fx_record', 'fx-1').id).toBe('fx-1');
    for (const [type, id] of dualScoped) {
      expect(voucherOnlyCatalog, `vouchers:read alone must not expose ${type}`).not.toContain(type);
      expect(() => agentQuery(state, voucherOnly, { type }), `query ${type} must throw 403`).toThrow(/无权读取/);
      expect(() => agentGet(state, voucherOnly, type, id), `get ${type} must throw 403`).toThrow(/无权读取/);
    }

    const dualFinance = actorWith(['invoices:read', 'vouchers:read']);
    const dualCatalog = agentCatalog(dualFinance).map(t => t.type);
    for (const [type, id] of dualScoped) {
      expect(dualCatalog, `dual scopes must expose ${type}`).toContain(type);
      expect(agentQuery(state, dualFinance, { type }).total, `query ${type}`).toBe(1);
      expect(agentGet(state, dualFinance, type, id).id, `get ${type}`).toBe(id);
    }
  });

  it('routes fabric_sourcing deep links to { view: development, section: sourcing } instead of nonexistent fabric-sourcing', () => {
    const state = createMistState({ id: () => 'id-fab', now: '2026-12-01T00:00:00Z', actorId: 'user-1', actorName: '测试员' }, 'empty');
    (state.fabrics as any[]).push({
      id: 'fab-w31-1',
      code: 'FAB-26-099',
      name: '高支精纺羊毛',
      owner: '测试员',
      ownerId: 'user-1',
      due: '2026-12-20',
      state: '寻样中',
      tone: 'accent',
      sub: '',
      request: '280g',
      answer: '',
      confirmed: false,
      fileIds: [],
      candidates: [],
    });
    const actor = actorWith(['products:read']);
    const queried = agentQuery(state, actor, { type: 'fabric_sourcing' });
    expect(queried.results).toHaveLength(1);
    expect(queried.results[0].link).toBe('bambook://open?view=development&id=fab-w31-1&section=sourcing');
    const detail = agentGet(state, actor, 'fabric_sourcing', 'fab-w31-1');
    expect(detail.link).toBe('bambook://open?view=development&id=fab-w31-1&section=sourcing');
    const url = new URL(detail.link!);
    expect(url.searchParams.get('view')).toBe('development');
    expect(url.searchParams.get('section')).toBe('sourcing');
    expect(url.searchParams.get('id')).toBe('fab-w31-1');
  });

  it('attaches lightweight coldStartHint on empty tenant overview without leaking internal permission codes', () => {
    const emptyState = createMistState({ id: () => 'id-empty', now: '2026-12-01T00:00:00Z', actorId: 'user-1', actorName: '测试员' }, 'empty');
    const fullActor = actorWith([
      'users:write',
      'relations:read', 'relations:write',
      'suppliers:read', 'suppliers:write',
      'products:read', 'products:write',
      'vouchers:write',
      'orders:read',
      'invoices:read', 'invoices:write',
    ]);
    const overview = agentQuery(emptyState, fullActor, {}) as any;
    expect(overview.total).toBe(0);
    expect(overview.countsByType).toEqual({});
    expect(overview.coldStartHint).toBeDefined();
    expect(overview.coldStartHint.emptyWorkspace).toBe(true);
    expect(overview.coldStartHint.missingBaselines.map((b: any) => b.key)).toEqual([
      'company_settings',
      'customer',
      'supplier',
      'product',
      'bank_account',
    ]);
    expect(overview.coldStartHint.recommendedPrefixes).toEqual(['settings.', 'market.', 'finance.', 'opening.']);
    // 绝不泄露任何内部英文权限码
    expect(JSON.stringify(overview.coldStartHint)).not.toMatch(/[a-z]+:(read|write|admin|reconcile|chat|high|medium|low)/i);

    // 泛词总览查询同样触发 coldStartHint
    const byGeneric = agentQuery(emptyState, fullActor, { q: '业务' }) as any;
    expect(byGeneric.coldStartHint?.emptyWorkspace).toBe(true);

    // 仅持 orders:read 的受限角色不暴露越权基线项，且不推荐无写权的 settings.update
    const restricted = agentQuery(emptyState, actorWith(['orders:read']), {}) as any;
    expect(restricted.coldStartHint?.emptyWorkspace).toBe(true);
    expect(restricted.coldStartHint?.missingBaselines.map((b: any) => b.key)).toEqual(['company_settings']);
    expect(restricted.coldStartHint?.missingBaselines[0]?.recommendedCommand).toBeUndefined();
    expect(restricted.coldStartHint?.recommendedPrefixes).toEqual([]);
    expect(restricted.coldStartHint?.summary).toContain('请联系公司管理员完成公司资料与抬头初始化');

    // 指定类型或带具体搜索词不附带 coldStartHint
    expect((agentQuery(emptyState, fullActor, { type: 'customer' }) as any).coldStartHint).toBeUndefined();
    expect((agentQuery(emptyState, fullActor, { q: '不存在单号' }) as any).coldStartHint).toBeUndefined();

    // 已维护公司抬头后，不再将 company_settings 列为缺失基线
    emptyState.settings.companyProfile = {
      legalName: '测试外贸有限公司',
      englishName: 'Test Trade Co., Ltd.',
      address: '',
      englishAddress: '',
      phone: '',
      email: '',
      taxId: '',
      customsCode: '',
      bankName: '',
      bankAccount: '',
      swift: '',
      defaultCurrency: 'USD',
    };
    const withProfile = agentQuery(emptyState, fullActor, {}) as any;
    expect(withProfile.coldStartHint?.missingBaselines.map((b: any) => b.key)).toEqual(['customer', 'supplier', 'product', 'bank_account']);

    // 一旦已有业务记录（total > 0），不附带 coldStartHint
    (emptyState.customers as any[]).push({ id: 'cus-1', code: 'C01', name: 'Nordic Retail' });
    const nonEmpty = agentQuery(emptyState, fullActor, {}) as any;
    expect(nonEmpty.total).toBe(1);
    expect(nonEmpty.coldStartHint).toBeUndefined();
  });

  it('routes sample_request to samples/requests and customer_statement to invoices?customerId without id (P2-1)', () => {
    const state = createMistState({ id: () => 'id-p21', now: '2026-12-01T00:00:00Z', actorId: 'user-1', actorName: '测试员' }, 'empty');
    (state as any).sampleRequests = [
      { id: 'sr-w32-1', code: 'SR-2026-001', customerId: 'cus-1', customer: 'Acme', description: '头样', state: 'open' },
    ];
    (state as any).customerStatements = [
      { id: 'cs-w32-1', statementNo: 'SOA-2026-0001', customerId: 'cus-1', asOf: '2026-12-01' },
      { id: 'cs-w32-orphan', statementNo: 'SOA-2026-0002', asOf: '2026-12-01' },
    ];
    const actor = actorWith(['products:read', 'invoices:read', 'relations:read']);

    const srQuery = agentQuery(state, actor, { type: 'sample_request' });
    expect(srQuery.results).toHaveLength(1);
    expect(srQuery.results[0].link).toBe('bambook://open?view=samples&id=sr-w32-1&section=requests');
    const srDetail = agentGet(state, actor, 'sample_request', 'sr-w32-1');
    expect(srDetail.link).toBe('bambook://open?view=samples&id=sr-w32-1&section=requests');
    const srUrl = new URL(srDetail.link!);
    expect(srUrl.searchParams.get('view')).toBe('samples');
    expect(srUrl.searchParams.get('section')).toBe('requests');
    expect(srUrl.searchParams.get('id')).toBe('sr-w32-1');

    const csQuery = agentQuery(state, actor, { type: 'customer_statement', q: 'SOA-2026-0001' });
    expect(csQuery.results).toHaveLength(1);
    expect(csQuery.results[0].link).toBe('bambook://open?view=invoices&customerId=cus-1');
    const csDetail = agentGet(state, actor, 'customer_statement', 'cs-w32-1');
    expect(csDetail.link).toBe('bambook://open?view=invoices&customerId=cus-1');
    const csUrl = new URL(csDetail.link!);
    expect(csUrl.searchParams.get('view')).toBe('invoices');
    expect(csUrl.searchParams.get('customerId')).toBe('cus-1');
    expect(csUrl.searchParams.get('id')).toBeNull();

    const orphanDetail = agentGet(state, actor, 'customer_statement', 'cs-w32-orphan');
    expect(orphanDetail.link).toBeNull();
  });

  it('W58 P1-4: exposes 9 new read-only MCP object types with access.ts-aligned permission gates', () => {
    const state = createMistState({ id: () => 'id-w58', now: '2026-12-01T00:00:00Z', actorId: 'user-1', actorName: '测试员' }, 'empty');
    state.customers.push({ id: 'cus-w58', code: 'CUS-58', name: '模拟买家', country: 'DE', city: 'Berlin', industry: 'Apparel', owner: '测试员', ownerId: 'user-1', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '面料', creditLimit: 0, since: '2026-01-01' });
    state.platform.fabricCostStandards = [{ id: 'fcs-1', supplierName: '模拟工厂标准', version: 1, active: true, effectiveFrom: '2026-01-01', orderTiers: [], baseFeeMatrix: { primaryFiberThreshold: 50, primaryFiberKeys: ['wool'], yarnCountTiers: [] }, weightRules: { baseMinGsm: 200, baseMaxGsm: 400, heavyTiers: [] }, seriesAddons: [], specialBlendAddons: [], finishAddons: [], updatedAt: '2026-12-01T00:00:00Z', updatedBy: '管理员' } as any];
    state.platform.fabricCostMaterials = [{ id: 'fcm-1', name: '澳毛原料', fiberKey: 'wool', pricePerKg: 120, currency: 'CNY', updatedAt: '2026-12-01T00:00:00Z', updatedBy: '管理员' } as any];
    state.platform.fabricCostSnapshots = [{ id: 'fcsnap-1', code: 'FCS-26-001', standardId: 'fcs-1', fabricName: '精纺花呢', createdAt: '2026-12-01T00:00:00Z' } as any];
    state.platform.boms = [{ id: 'bom-1', code: 'BOM-26-001', orderId: 'ord-1', description: '大衣标准BOM', currency: 'CNY', lines: [], labor: 20, overhead: 10, total: 130, state: 'Confirmed', createdAt: '2026-12-01T00:00:00Z' } as any];
    state.orderCosts = { expenses: [{ id: 'exp-1', code: 'EXP-26-001', category: 'freight', vendor: '模拟货代', ref: 'BL-1', date: '2026-12-01', currency: 'USD', amount: 850, note: '海运费', scope: 'orders', basis: 'value', shares: [{ orderId: 'ord-1', orderCode: 'SO-1', basisValue: 1000, amount: 850 }], createdAt: '2026-12-01T00:00:00Z', createdBy: '财务', createdById: 'u-fin' }] };
    state.platform.credits = [{ id: 'crd-1', code: 'CLM-26-001', claimId: 'clm-1', dispositionId: 'disp-1', customerId: 'cus-w58', currency: 'USD', amount: 300, createdAt: '2026-12-01T00:00:00Z' }];
    state.fulfillment.customsClassifications = [{ id: 'cls-1', code: 'HS-001', family: 'fabric', hsCode: '5112190090', declaredName: '精纺全毛呢', brandType: '0', preference: '0', elements: ['机织'], legalUnit: '米', secondUnit: '千克', styles: ['W58'], note: '', createdAt: '2026-12-01T00:00:00Z', actor: '单证员' }];
    state.crm.followUps = [{ id: 'fu-1', customerId: 'cus-w58', method: 'call', content: '确认大货交期与装箱要求', at: '2026-12-01', nextDate: '2026-12-08', nextTaskId: '', link: null, actor: '测试员', createdAt: '2026-12-01T00:00:00Z' }];
    state.calendar = [{ id: 'cal-1', title: '客户验厂会议', date: '2026-12-10', time: '10:00', note: '提前备样', ownerId: 'user-1' }];

    const fullActor = actorWith(['pricing:read', 'sensitive:cost', 'sensitive:profit', 'bom:read', 'invoices:read', 'vouchers:read', 'aftersales:read', 'customs:read', 'crm:read', 'orders:read', 'relations:read']);
    const cases = [
      { type: 'fabric_cost_standard', id: 'fcs-1', expectedLabel: '模拟工厂标准 v1', missingScopeActor: actorWith(['orders:read']) },
      { type: 'fabric_cost_material', id: 'fcm-1', expectedLabel: '澳毛原料', missingScopeActor: actorWith(['orders:read']) },
      { type: 'fabric_cost_snapshot', id: 'fcsnap-1', expectedLabel: 'FCS-26-001 · 精纺花呢', missingScopeActor: actorWith(['orders:read']) },
      { type: 'bom', id: 'bom-1', expectedLabel: 'BOM-26-001', missingScopeActor: actorWith(['pricing:read']) },
      // order_expense 要求双权限 invoices:read + vouchers:read，仅持其一必须拒绝
      { type: 'order_expense', id: 'exp-1', expectedLabel: 'EXP-26-001', missingScopeActor: actorWith(['invoices:read']) },
      { type: 'customer_credit', id: 'crd-1', expectedLabel: 'CLM-26-001', missingScopeActor: actorWith(['invoices:read']) },
      { type: 'customs_classification', id: 'cls-1', expectedLabel: 'HS-001 · 5112190090 · 精纺全毛呢', missingScopeActor: actorWith(['shipments:read']) },
      { type: 'crm_followup', id: 'fu-1', expectedLabel: '确认大货交期与装箱要求', missingScopeActor: actorWith(['relations:read']) },
      { type: 'calendar_event', id: 'cal-1', expectedLabel: '客户验厂会议', missingScopeActor: actorWith(['crm:read']) },
    ] as const;

    for (const c of cases) {
      const queried = agentQuery(state, fullActor, { type: c.type });
      expect(queried.results).toHaveLength(1);
      expect(queried.results[0].label).toBe(c.expectedLabel);
      const detail = agentGet(state, fullActor, c.type, c.id);
      expect(detail.id).toBe(c.id);
      expect(() => agentQuery(state, c.missingScopeActor, { type: c.type })).toThrow(/无权读取/);
      expect(() => agentGet(state, c.missingScopeActor, c.type, c.id)).toThrow(/无权读取/);
    }

    // crm_followup 通过 customerId 关联到客户
    const related = agentRelated(state, fullActor, 'crm_followup', 'fu-1', { relatedType: 'customer' });
    expect(related.related.map(r => r.id)).toEqual(['cus-w58']);
  });

  it('Wave 61-Fix-A: corrupted allocation amounts mark balanceUnavailable=true instead of swallowing to 0', () => {
    const state = createMistState({ id: () => 'ar', now: '2026-12-10T00:00:00Z', actorName: 'fin' }, 'empty');
    state.receipts = [{ id: 'rc-bad', code: 'RC-BAD', date: '2026-12-01', payer: '客', amount: 100, remaining: undefined as any, currency: 'USD', ref: 'R', state: 'unmatched' } as any];
    state.allocations = [{ id: 'al-bad', receiptId: 'rc-bad', invoiceId: 'inv-bad', amount: 'corrupt' as any, currency: 'USD' } as any];
    state.payables = {
      bills: [],
      payments: [{ id: 'sp-bad', paymentId: 'p-bad', code: 'SP-BAD', supplierId: 's1', supplier: '厂', date: '2026-12-01', amount: 200, currency: 'CNY', reference: 'REF', fileIds: [], note: '', createdAt: '2026-12-01T00:00:00Z', actor: 'fin', purpose: 'bill' } as any],
      allocations: [{ id: 'sa-bad', supplierPaymentId: 'sp-bad', billId: 'b-bad', amount: Number.NaN, currency: 'CNY', at: '2026-12-01T00:00:00Z', actor: 'fin' } as any],
      plans: [], requests: [], reversals: [], settlements: [], deductions: [], prepaymentMoves: [],
    };
    const fullActor = actorWith(['invoices:read', 'vouchers:read', 'orders:read', 'relations:read']);
    expect((agentGet(state, fullActor, 'receipt_record', 'rc-bad') as any).balance).toMatchObject({ allocated: null, remaining: null, balanceUnavailable: true });
    expect((agentGet(state, fullActor, 'supplier_payment', 'sp-bad') as any).balance).toMatchObject({ allocated: null, unallocated: null, balanceUnavailable: true });
  });

  it('Wave 63-Fix-1 P1-1: masks supplier active bank accounts/swift and hides historical replaced/disabled accounts', () => {
    const state = createMistState({ id: () => 'sup-mask', now: '2026-12-19T00:00:00Z', actorName: 'buyer' }, 'empty');
    state.market.suppliers = [{
      id: 'sup-1', code: 'SUP-01', name: '示例供应商', type: 'fabric', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '', leadDays: 14,
      status: 'active', blockReason: '', contacts: [], note: '', fileIds: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
      bankAccounts: [
        { id: 'ba-active', state: 'active', currency: 'USD', accountName: 'Mock Vendor', bankName: 'Mock Bank', accountNo: '6222 0011 2233 4455', swift: 'MOCKCNBJXXX', verification: 'verified', addedAt: '2026-12-01T00:00:00Z', addedBy: 'buyer' },
        { id: 'ba-replaced', state: 'replaced', currency: 'USD', accountName: 'Mock Vendor', bankName: 'Old Bank', accountNo: '6222 9988 7766 5544', swift: 'OLDBCNBJXXX', verification: 'verified', addedAt: '2026-11-01T00:00:00Z', addedBy: 'buyer', replacedAt: '2026-12-01T00:00:00Z' },
        { id: 'ba-disabled', state: 'disabled', currency: 'CNY', accountName: 'Mock Vendor', bankName: 'Closed Bank', accountNo: '6222 1122 3344 9988', swift: 'CLSBCNBJXXX', verification: 'verified', addedAt: '2026-10-01T00:00:00Z', addedBy: 'buyer', disabledAt: '2026-11-15T00:00:00Z' },
      ],
    }];
    const reader = actorWith(['suppliers:read']);
    const detail = agentGet(state, reader, 'supplier', 'sup-1');
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain('6222');
    expect(serialized).not.toContain('MOCKCNBJXXX');
    expect(serialized).not.toContain('OLDBCNBJXXX');
    expect(serialized).not.toContain('CLSBCNBJXXX');
    expect(serialized).not.toContain('5544');
    expect(serialized).not.toContain('9988');
    expect((detail.data as any).bankAccounts).toEqual([
      expect.objectContaining({ id: 'ba-active', state: 'active', accountNo: '****4455', swift: '****' }),
      expect.objectContaining({ id: 'ba-replaced', state: 'replaced', accountNo: '****' }),
      expect.objectContaining({ id: 'ba-disabled', state: 'disabled', accountNo: '****' }),
    ]);
    expect((detail.data as any).bankAccounts[1]).not.toHaveProperty('swift');
    expect((detail.data as any).bankAccounts[2]).not.toHaveProperty('swift');
    expect(JSON.stringify(agentQuery(state, reader, { type: 'supplier' }))).not.toContain('6222');
  });

  it('W83-Fix-A P1#1: masks payment_request payee accountNo/swift and snapshot 收款账户 value', () => {
    const state = createMistState({ id: () => 'pr-mask', now: '2026-12-19T00:00:00Z', actorName: 'buyer' }, 'empty');
    state.payables = {
      bills: [],
      payments: [],
      allocations: [],
      plans: [],
      reversals: [],
      settlements: [],
      deductions: [],
      prepaymentMoves: [],
      requests: [
        {
          id: 'pr-1',
          code: 'PR-2026-0001',
          purpose: 'prepayment',
          supplierId: 'sup-1',
          supplier: 'Mock Vendor',
          currency: 'USD',
          amount: 1000,
          lines: [],
          payee: {
            accountId: 'ba-1',
            accountName: 'Mock Vendor Co',
            bankName: 'Mock Bank Branch',
            accountNo: '6222 0011 2233 4455',
            swift: 'MOCKCNBJXXX',
            addedAt: '2026-12-01T00:00:00Z',
          },
          reason: 'deposit',
          fileIds: [],
          requesterId: 'u-1',
          requester: 'buyer',
          submittedAt: '2026-12-10T00:00:00Z',
          reviewerIds: ['u-2'],
          snapshot: [
            { label: '供应商', value: 'Mock Vendor' },
            { label: '收款账户', value: 'Mock Vendor Co · Mock Bank Branch · 6222 0011 2233 4455 · SWIFT MOCKCNBJXXX（30 天内新增或变更，付款前请按已知电话核实）' },
            { label: '本次申请金额', value: '1,000.00 USD' },
          ],
          state: 'pending',
          paymentHistory: [],
        },
        {
          id: 'pr-legacy',
          code: 'PR-2026-0002',
          purpose: 'bill',
          supplierId: 'sup-1',
          supplier: 'Mock Vendor',
          currency: 'CNY',
          amount: 500,
          lines: [],
          reason: 'legacy',
          fileIds: [],
          requesterId: 'u-1',
          requester: 'buyer',
          submittedAt: '2026-12-10T00:00:00Z',
          reviewerIds: ['u-2'],
          snapshot: [
            { label: '收款账户', value: 'Mock Vendor Co · Mock Bank · 6222998877665544 · SWIFT OLDBCNBJ' },
          ],
          state: 'pending',
          paymentHistory: [],
        },
      ],
    };
    const reader = actorWith(['invoices:read', 'vouchers:read', 'suppliers:read']);
    const detail = agentGet(state, reader, 'payment_request', 'pr-1');
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain('6222');
    expect(serialized).not.toContain('MOCKCNBJXXX');
    expect((detail.data as any).payee).toMatchObject({
      accountName: 'Mock Vendor Co',
      bankName: 'Mock Bank Branch',
      accountNo: '****4455',
      swift: '****',
    });
    expect((detail.data as any).snapshot.find((s: any) => s.label === '收款账户').value).toBe(
      'Mock Vendor Co · Mock Bank Branch · ****4455 · SWIFT ****（30 天内新增或变更，付款前请按已知电话核实）',
    );
    const noSupReader = actorWith(['invoices:read', 'vouchers:read']);
    const maskedDetail = agentGet(state, noSupReader, 'payment_request', 'pr-1');
    expect((maskedDetail.data as any).payee.accountName).toBe('已隐藏');
    expect((maskedDetail.data as any).snapshot.find((s: any) => s.label === '供应商').value).toBe('已隐藏');
    expect((maskedDetail.data as any).snapshot.find((s: any) => s.label === '收款账户').value).not.toContain('Mock Vendor');
    const legacy = agentGet(state, reader, 'payment_request', 'pr-legacy');
    expect(JSON.stringify(legacy)).not.toContain('6222');
    expect(JSON.stringify(legacy)).not.toContain('OLDBCNBJ');
    expect((legacy.data as any).snapshot[0].value).toBe('Mock Vendor Co · Mock Bank · ****5544 · SWIFT ****');
    // Unchanged source state
    expect(state.payables.requests![0].payee!.accountNo).toBe('6222 0011 2233 4455');

    // Adversarial cases: short accountNo, double-mask idempotency, spaces, lowercase swift, middot in name, duplicate digits in accountName.
    state.payables.requests!.push(
      { id: 'pr-adv-short', code: 'PR-S', purpose: 'bill', supplierId: 'sup-1', supplier: 'Mock Vendor', currency: 'CNY', amount: 1, lines: [], payee: { accountId: 'ba-s', accountName: 'Vendor', bankName: 'Bank', accountNo: '1234', swift: 'ICBKCNBJ', addedAt: '2026-12-01T00:00:00Z' }, reason: 'r', fileIds: [], requesterId: 'u-1', requester: 'b', submittedAt: '2026-12-10T00:00:00Z', reviewerIds: [], snapshot: [{ label: '收款账户', value: 'Vendor · Bank · 1234 · swift icbkcnbj' }], state: 'pending', paymentHistory: [] },
      { id: 'pr-adv-masked', code: 'PR-M', purpose: 'bill', supplierId: 'sup-1', supplier: 'Mock Vendor', currency: 'CNY', amount: 1, lines: [], payee: { accountId: 'ba-m', accountName: 'Vendor', bankName: 'Bank', accountNo: '****', addedAt: '2026-12-01T00:00:00Z' }, reason: 'r', fileIds: [], requesterId: 'u-1', requester: 'b', submittedAt: '2026-12-10T00:00:00Z', reviewerIds: [], snapshot: [{ label: '收款账户', value: 'Vendor · Bank · ****' }], state: 'pending', paymentHistory: [] },
      { id: 'pr-adv-space', code: 'PR-SP', purpose: 'bill', supplierId: 'sup-1', supplier: 'Mock Vendor', currency: 'CNY', amount: 1, lines: [], payee: { accountId: 'ba-sp', accountName: 'Vendor', bankName: 'Bank', accountNo: '6222 0210 12 34', swift: 'ICBKCNBJ', addedAt: '2026-12-01T00:00:00Z' }, reason: 'r', fileIds: [], requesterId: 'u-1', requester: 'b', submittedAt: '2026-12-10T00:00:00Z', reviewerIds: [], snapshot: [{ label: '收款账户', value: 'Vendor · Bank · 6222 0210 12 34 · swift icbkcnbj' }], state: 'pending', paymentHistory: [] },
      { id: 'pr-adv-dot', code: 'PR-DOT', purpose: 'bill', supplierId: 'sup-1', supplier: 'Mock Vendor', currency: 'CNY', amount: 1, lines: [], reason: 'r', fileIds: [], requesterId: 'u-1', requester: 'b', submittedAt: '2026-12-10T00:00:00Z', reviewerIds: [], snapshot: [{ label: '收款账户', value: '美克 · 美家纺织 · 中国银行 · 6222000011112222' }], state: 'pending', paymentHistory: [] },
      { id: 'pr-adv-dup', code: 'PR-DUP', purpose: 'bill', supplierId: 'sup-1', supplier: 'Mock Vendor', currency: 'CNY', amount: 1, lines: [], payee: { accountId: 'ba-d', accountName: 'No.123456 Mill', bankName: 'BOC', accountNo: '123456', addedAt: '2026-12-01T00:00:00Z' }, reason: 'r', fileIds: [], requesterId: 'u-1', requester: 'b', submittedAt: '2026-12-10T00:00:00Z', reviewerIds: [], snapshot: [{ label: '收款账户', value: 'No.123456 Mill · BOC · 123456' }], state: 'pending', paymentHistory: [] },
    );
    const sShort = agentGet(state, reader, 'payment_request', 'pr-adv-short');
    expect((sShort.data as any).payee.accountNo).toBe('****');
    expect((sShort.data as any).snapshot[0].value).toBe('Vendor · Bank · **** · SWIFT ****');
    expect(JSON.stringify(sShort)).not.toContain('1234');
    expect(JSON.stringify(sShort).toLowerCase()).not.toContain('icbkcnbj');

    const sMasked = agentGet(state, reader, 'payment_request', 'pr-adv-masked');
    expect((sMasked.data as any).payee.accountNo).toBe('****');
    expect((sMasked.data as any).snapshot[0].value).toBe('Vendor · Bank · ****');

    const sSpace = agentGet(state, reader, 'payment_request', 'pr-adv-space');
    expect((sSpace.data as any).payee.accountNo).toBe('****1234');
    expect((sSpace.data as any).snapshot[0].value).toBe('Vendor · Bank · ****1234 · SWIFT ****');
    expect(JSON.stringify(sSpace)).not.toContain('6222');

    const sDot = agentGet(state, reader, 'payment_request', 'pr-adv-dot');
    expect((sDot.data as any).snapshot[0].value).toBe('美克 · 美家纺织 · 中国银行 · ****2222');
    expect(JSON.stringify(sDot)).not.toContain('6222');

    const sDup = agentGet(state, reader, 'payment_request', 'pr-adv-dup');
    expect((sDup.data as any).snapshot[0].value).toBe('No.123456 Mill · BOC · ****3456');
  });

  it('W83-Fix-A P2#5: agentGet deducts attachment metadata size from dataLimit', () => {
    const state = createMistState({ id: () => 'get-files', now: '2026-12-19T00:00:00Z', actorName: 'buyer' }, 'empty');
    const fileIds: string[] = [];
    for (let i = 0; i < 20; i++) {
      const fid = `file-budget-${i}`;
      fileIds.push(fid);
      state.files.push({
        id: fid,
        name: `long-attachment-metadata-name-${i}-${'x'.repeat(120)}.pdf`,
        mimeType: 'application/pdf',
        size: 1024,
        storageKey: `k/${fid}`,
        createdAt: '2026-12-19T00:00:00Z',
      });
    }
    state.orders = [{
      id: 'ord-budget-1',
      code: 'ORD-B1',
      customerId: 'cus-1',
      customer: 'Mock Customer',
      status: 'confirmed',
      currency: 'USD',
      total: 1000,
      fileIds,
      note: 'n'.repeat(14_000),
      createdAt: '2026-12-19T00:00:00Z',
    } as any];
    const reader = actorWith(['orders:read']);
    const result = agentGet(state, reader, 'order', 'ord-budget-1');
    expect(result.attachments?.length).toBe(20);
    expect(result.truncated).toBe(true);
    expect(JSON.stringify({ data: result.data, attachments: result.attachments }).length).toBeLessThanOrEqual(16_000);

    // 30 extremely long filenames must trim attachments, keep attachmentsTotal and data.id, and never exceed GET_LIMIT.
    const hugeFileIds: string[] = [];
    for (let i = 0; i < 30; i++) {
      const fid = `huge-file-${i}`;
      hugeFileIds.push(fid);
      state.files.push({
        id: fid,
        name: `overflow-${i}-${'z'.repeat(900)}.pdf`,
        mimeType: 'application/pdf',
        size: 2048,
        storageKey: `k/${fid}`,
        createdAt: '2026-12-19T00:00:00Z',
      });
    }
    state.orders.push({
      id: 'ord-huge-files',
      code: 'ORD-HF',
      customerId: 'cus-1',
      customer: 'Mock Customer',
      status: 'confirmed',
      fileIds: hugeFileIds,
      createdAt: '2026-12-19T00:00:00Z',
    } as any);
    const trimmed = agentGet(state, reader, 'order', 'ord-huge-files');
    expect(trimmed.truncated).toBe(true);
    expect((trimmed.data as any).id).toBe('ord-huge-files');
    expect(trimmed.attachmentsTotal).toBe(30);
    expect((trimmed.attachments?.length ?? 0)).toBeLessThan(30);
    expect(JSON.stringify(trimmed).length).toBeLessThanOrEqual(16_000);
  });

  it('W83-Fix-A P2#6: agentQuery matches scalar values only (not JSON keys) and stops pushing after QUERY_RESULT_MAX', () => {
    const state = createMistState({ id: () => 'q-fix', now: '2026-12-19T00:00:00Z', actorName: 'buyer' }, 'empty');
    state.orders = [
      { id: 'ord-q1', code: 'ORD-ALPHA', customerId: 'cus-1', customer: 'Mock Buyer', status: 'confirmed', currency: 'USD', total: 10, createdAt: '2026-12-19T00:00:00Z' } as any,
    ];
    const reader = actorWith(['orders:read']);
    // Searching JSON key name 'currency' or 'customerid' must not match when absent from values.
    expect(agentQuery(state, reader, { type: 'order', q: 'currency' }).total).toBe(0);
    expect(agentQuery(state, reader, { type: 'order', q: 'customerid' }).total).toBe(0);
    // Searching scalar value still matches.
    expect(agentQuery(state, reader, { type: 'order', q: 'ord-alpha' }).total).toBe(1);
    expect(agentQuery(state, reader, { type: 'order', q: 'usd' }).total).toBe(1);

    // Budget boundary: once an item would push over QUERY_RESULT_MAX (20_000), do NOT skip it to append a later shorter item.
    state.orders = Array.from({ length: 10 }, (_, i) => ({
      id: `ord-big-${i}`,
      code: `ORD-BIG-${i}`,
      customer: i === 9 ? 'tiny' : 'c'.repeat(300),
      note: i === 9 ? 'tiny' : 'n'.repeat(300),
      title: i === 9 ? 'tiny' : 't'.repeat(300),
      a1: i === 9 ? 'x' : 'a'.repeat(300),
      a2: i === 9 ? 'x' : 'b'.repeat(300),
      a3: i === 9 ? 'x' : 'd'.repeat(300),
      a4: i === 9 ? 'x' : 'e'.repeat(300),
      a5: i === 9 ? 'x' : 'f'.repeat(300),
      a6: i === 9 ? 'x' : 'g'.repeat(300),
      a7: i === 9 ? 'x' : 'h'.repeat(300),
      status: 'confirmed',
      createdAt: '2026-12-19T00:00:00Z',
    })) as any;
    const paged = agentQuery(state, reader, { type: 'order', limit: 20 });
    expect(paged.truncated).toBe(true);
    expect(paged.total).toBe(10);
    expect(paged.results.some(r => r.id === 'ord-big-9')).toBe(false);
  });

  it('W83-Fix-A P2#7 & P3: find prioritizes exact id, rejects ambiguous alias, and ignores prototype aliases', () => {
    const state = createMistState({ id: () => 'find-fix', now: '2026-12-19T00:00:00Z', actorName: 'buyer' }, 'empty');
    state.orders = [
      { id: 'ord-exact', code: 'DUP-CODE', customer: 'A', status: 'draft', createdAt: '2026-12-19T00:00:00Z' } as any,
      { id: 'ord-other', code: 'DUP-CODE', customer: 'B', status: 'draft', createdAt: '2026-12-19T00:00:00Z' } as any,
      { id: 'DUP-CODE', code: 'UNIQUE-CODE', customer: 'ExactIdWins', status: 'draft', createdAt: '2026-12-19T00:00:00Z' } as any,
    ];
    const reader = actorWith(['orders:read', 'relations:read']);
    // Exact id takes priority even when other rows share code === 'DUP-CODE'.
    expect((agentGet(state, reader, 'order', 'DUP-CODE').data as any).customer).toBe('ExactIdWins');
    // Remove exact-id record so only ambiguous alias matches remain.
    state.orders = state.orders.slice(0, 2);
    expect(() => agentGet(state, reader, 'order', 'DUP-CODE')).toThrow(/匹配到 2 条记录|精确 id/);
    // Prototype key must not pass TYPE_INPUT_ALIASES lookup.
    expect(() => agentQuery(state, reader, { type: 'toString' })).toThrow(/不支持的对象类型/);
    expect(() => agentQuery(state, reader, { type: 'constructor' })).toThrow(/不支持的对象类型/);
  });

  it('W89 P2#7/#8/#9: enforces full envelope budget when files are not trimmed, masks unsegmented/SWIFT payee snapshots, and early-stops term queries', () => {
    const state = createMistState({ id: () => 'w89-agent', now: '2026-12-19T00:00:00Z', actorName: 'buyer' }, 'empty');

    // P2#7: !filesTrimmed branch with no attachments and record size right near GET_LIMIT must still fit <= 16_000
    state.orders = [{
      id: 'ord-edge-budget',
      code: 'ORD-EDGE',
      customerId: 'cus-1',
      customer: 'Edge Buyer',
      status: 'confirmed',
      note: 'n'.repeat(15_900),
      createdAt: '2026-12-19T00:00:00Z',
    } as any];
    const orderReader = actorWith(['orders:read']);
    const edgeResult = agentGet(state, orderReader, 'order', 'ord-edge-budget');
    expect(edgeResult.truncated).toBe(true);
    expect(JSON.stringify(edgeResult).length).toBeLessThanOrEqual(16_000);

    // P2#8: unsegmented maskPayeeSnapshotValue and expanded payment_request snapshot labels/values
    state.payables = {
      bills: [],
      payments: [],
      allocations: [],
      plans: [],
      reversals: [],
      settlements: [],
      deductions: [],
      prepaymentMoves: [],
      requests: [
        {
          id: 'pr-w89-mask',
          code: 'PR-W89',
          purpose: 'bill',
          supplierId: 'sup-1',
          supplier: 'Mock Vendor',
          currency: 'USD',
          amount: 100,
          lines: [],
          payee: {
            accountId: 'ba-1',
            accountName: 'Mock Vendor',
            bankName: 'Mock Bank',
            accountNo: '6222 0011 2233 4455',
            swift: 'MOCKCNBJXXX',
            addedAt: '2026-12-01T00:00:00Z',
          },
          reason: 'r',
          fileIds: [],
          requesterId: 'u-1',
          requester: 'b',
          submittedAt: '2026-12-10T00:00:00Z',
          reviewerIds: [],
          snapshot: [
            { label: '收款账户', value: 'Mock Bank 6222001122334455（核对）' },
            { label: '收款账号', value: '6222 0011 2233 4455' },
            { label: 'SWIFT代码', value: 'MOCKCNBJXXX' },
            { label: '付款备注', value: '汇至 6222 0011 2233 4455 SWIFT: MOCKCNBJXXX' },
            { label: '银行账号说明', value: '已核实' },
            { label: '账户变更日期', value: '2026-12-19' },
            { label: '账户变更时间', value: '2026-12-19 10:30:00' },
            { label: '账户备注时间', value: '2026-12-19 10:30:00 账号 6222 0212 3456 7890' },
          ],
          state: 'pending',
          paymentHistory: [],
        },
        {
          id: 'pr-w89-legacy',
          code: 'PR-W89-L',
          purpose: 'bill',
          supplierId: 'sup-1',
          supplier: 'Mock Vendor',
          currency: 'USD',
          amount: 100,
          lines: [],
          reason: 'r',
          fileIds: [],
          requesterId: 'u-1',
          requester: 'b',
          submittedAt: '2026-12-10T00:00:00Z',
          reviewerIds: [],
          snapshot: [
            { label: '银行账号', value: '6222 8888 7777 6666' },
            { label: 'SWIFT', value: 'OLDBCNBJXXX' },
            { label: '说明', value: 'SWIFT：ZZZBCNBJ' },
          ],
          state: 'pending',
          paymentHistory: [],
        },
      ],
    };
    const finReader = actorWith(['invoices:read', 'vouchers:read']);
    const masked = agentGet(state, finReader, 'payment_request', 'pr-w89-mask');
    const maskedText = JSON.stringify(masked);
    expect(maskedText).not.toContain('6222');
    expect(maskedText).not.toContain('MOCKCNBJXXX');
    expect((masked.data as any).snapshot).toEqual([
      { label: '收款账户', value: 'Mock Bank ****4455（核对）' },
      { label: '收款账号', value: '****4455' },
      { label: 'SWIFT代码', value: '****' },
      { label: '付款备注', value: '汇至 ****4455 SWIFT ****' },
      { label: '银行账号说明', value: '已核实' },
      { label: '账户变更日期', value: '2026-12-19' },
      { label: '账户变更时间', value: '2026-12-19 10:30:00' },
      { label: '账户备注时间', value: '2026-12-19 10:30:00 账号 ****7890' },
    ]);
    const maskedLegacy = agentGet(state, finReader, 'payment_request', 'pr-w89-legacy');
    expect(JSON.stringify(maskedLegacy)).not.toContain('6222');
    expect(JSON.stringify(maskedLegacy)).not.toContain('OLDBCNBJXXX');
    expect(JSON.stringify(maskedLegacy)).not.toContain('ZZZBCNBJ');
    expect((maskedLegacy.data as any).snapshot).toEqual([
      { label: '银行账号', value: '****6666' },
      { label: 'SWIFT', value: '****' },
      { label: '说明', value: 'SWIFT ****' },
    ]);

    // P2#9: agentQuery with terms early-stops once truncation is established, while terms.length === 0 counts exact total
    let scannedAfterOverflow = 0;
    const rows = Array.from({ length: 10 }, (_, i) => {
      const obj: any = { id: `q-row-${i}`, customer: 'needle', status: 'draft', createdAt: '2026-12-19T00:00:00Z' };
      Object.defineProperty(obj, 'code', {
        enumerable: true,
        get() {
          if (i >= 3) scannedAfterOverflow++;
          return `SO-${i}`;
        },
      });
      return obj;
    });
    state.orders = rows;
    const termRes = agentQuery(state, actorWith(['orders:read', 'relations:read']), { type: 'order', q: 'needle', limit: 2 });
    expect(termRes.results).toHaveLength(2);
    expect(termRes.truncated).toBe(true);
    expect((termRes as any).totalApproximate).toBe(true);
    expect(scannedAfterOverflow).toBe(0);

    const noTermRes = agentQuery(state, orderReader, { type: 'order', limit: 2 });
    expect(noTermRes.results).toHaveLength(2);
    expect(noTermRes.total).toBe(10);
    expect(noTermRes.truncated).toBe(true);
    expect((noTermRes as any).totalApproximate).toBeUndefined();
  });

  it('W89 SF-1 & SF-2: linear-time payee masking resists 50k ReDoS inputs, masks SWIFT in notes, handles hyphenated accounts, and avoids short-value collisions', () => {
    const state = createMistState({ id: () => 'w89-sf', now: '2026-12-19T00:00:00Z', actorName: 'buyer' }, 'empty');
    const finReader = actorWith(['invoices:read', 'vouchers:read']);
    state.payables = {
      bills: [],
      payments: [],
      allocations: [],
      plans: [],
      reversals: [],
      settlements: [],
      deductions: [],
      prepaymentMoves: [],
      requests: [
        {
          id: 'pr-sf-note',
          code: 'PR-SF-1',
          purpose: 'bill',
          supplierId: 'sup-1',
          supplier: 'Mock Vendor',
          currency: 'USD',
          amount: 100,
          lines: [],
          payee: {
            accountId: 'ba-1',
            accountName: 'Mock Vendor',
            bankName: 'Mock Bank',
            accountNo: '6222 0011 2233 4455',
            swift: 'MOCKCNBJXXX',
            addedAt: '2026-12-01T00:00:00Z',
          },
          reason: 'r',
          fileIds: [],
          requesterId: 'u-1',
          requester: 'b',
          submittedAt: '2026-12-10T00:00:00Z',
          reviewerIds: [],
          snapshot: [
            { label: '收款账户', value: 'Vendor · Bank · 6222001122334455（SWIFT: MOCKCNBJXXX）' },
            { label: '收款账号', value: '6222 0011 2233 4455（SWIFT: MOCKCNBJXXX）' },
          ],
          state: 'pending',
          paymentHistory: [],
        },
        {
          id: 'pr-sf-short',
          code: 'PR-SF-2',
          purpose: 'bill',
          supplierId: 'sup-1',
          supplier: 'Mock Vendor',
          currency: 'USD',
          amount: 100,
          lines: [],
          payee: {
            accountId: 'ba-2',
            accountName: 'Mock Vendor',
            bankName: 'Mock Bank',
            accountNo: '2026',
            swift: '001',
            addedAt: '2026-12-01T00:00:00Z',
          },
          reason: 'r',
          fileIds: [],
          requesterId: 'u-1',
          requester: 'b',
          submittedAt: '2026-12-10T00:00:00Z',
          reviewerIds: [],
          snapshot: [
            { label: '关联单号', value: 'PO-2026-001' },
            { label: '申请日期', value: '2026-12-19' },
          ],
          state: 'pending',
          paymentHistory: [],
        },
        {
          id: 'pr-sf-hyphen',
          code: 'PR-SF-3',
          purpose: 'bill',
          supplierId: 'sup-1',
          supplier: 'Mock Vendor',
          currency: 'USD',
          amount: 100,
          lines: [],
          reason: 'r',
          fileIds: [],
          requesterId: 'u-1',
          requester: 'b',
          submittedAt: '2026-12-10T00:00:00Z',
          reviewerIds: [],
          snapshot: [
            { label: '收款账号', value: '6222-0011-2233-4455' },
            { label: '收款账户', value: '汇至 6222-0011-2233-4455，备注' },
            { label: '账户关联单号', value: '2026-001' },
            { label: '账户关联采购单', value: 'PO-2026-001' },
            { label: '账户变更日期', value: '2026-12-19' },
            { label: '账户变更时间', value: '2026-12-19 10:30:00' },
            { label: '账户备注时间', value: '2026-12-19 10:30:00 账号 6222 0212 3456 7890' },
          ],
          state: 'pending',
          paymentHistory: [],
        },
        {
          id: 'pr-sf-redos',
          code: 'PR-SF-REDOS',
          purpose: 'bill',
          supplierId: 'sup-1',
          supplier: 'Mock Vendor',
          currency: 'USD',
          amount: 100,
          lines: [],
          reason: 'r',
          fileIds: [],
          requesterId: 'u-1',
          requester: 'b',
          submittedAt: '2026-12-10T00:00:00Z',
          reviewerIds: [],
          snapshot: [
            { label: '收款账户', value: '('.repeat(50_000) },
            { label: '收款账户', value: `a${' '.repeat(50_000)}·${' '.repeat(50_000)}b` },
            { label: '收款账户', value: `Vendor · a${' '.repeat(50_000)}SWIFT!` },
          ],
          state: 'pending',
          paymentHistory: [],
        },
      ],
    };

    const noteMasked = agentGet(state, finReader, 'payment_request', 'pr-sf-note');
    expect(JSON.stringify(noteMasked)).not.toContain('MOCKCNBJXXX');
    expect((noteMasked.data as any).snapshot).toEqual([
      { label: '收款账户', value: 'Vendor · Bank · ****4455（SWIFT ****）' },
      { label: '收款账号', value: '****4455（SWIFT ****）' },
    ]);

    const shortMasked = agentGet(state, finReader, 'payment_request', 'pr-sf-short');
    expect((shortMasked.data as any).snapshot).toEqual([
      { label: '关联单号', value: 'PO-2026-001' },
      { label: '申请日期', value: '2026-12-19' },
    ]);

    const hyphenMasked = agentGet(state, finReader, 'payment_request', 'pr-sf-hyphen');
    expect(JSON.stringify(hyphenMasked)).not.toContain('6222');
    expect((hyphenMasked.data as any).snapshot).toEqual([
      { label: '收款账号', value: '****4455' },
      { label: '收款账户', value: '汇至 ****4455，备注' },
      { label: '账户关联单号', value: '2026-001' },
      { label: '账户关联采购单', value: 'PO-2026-001' },
      { label: '账户变更日期', value: '2026-12-19' },
      { label: '账户变更时间', value: '2026-12-19 10:30:00' },
      { label: '账户备注时间', value: '2026-12-19 10:30:00 账号 ****7890' },
    ]);

    const t0 = performance.now();
    agentGet(state, finReader, 'payment_request', 'pr-sf-redos');
    expect(performance.now() - t0).toBeLessThan(100);
  });

  it('W90-Fix-Polish-R2: masks colon-suffixed account numbers while preserving dates/timestamps idempotently', () => {
    const finReader = actorWith(['invoices:read', 'vouchers:read']);
    const cases = [
      { label: '收款账户', input: '6222001122334455:备注', expected: '****4455:备注' },
      { label: '收款账户', input: '6222-0011-2233-4455:备注', expected: '****4455:备注' },
      { label: '收款账户', input: '6222 0011 2233 4455:备注', expected: '****4455:备注' },
      { label: '收款账户', input: '卡1 6222001122334455:USD', expected: '卡****4455:USD' },
      { label: '账户变更时间', input: '2026-12-19 10:30:00', expected: '2026-12-19 10:30:00' },
      { label: '账户变更日期', input: '2026-12-19 2026-12-20', expected: '2026-12-19 2026-12-20' },
    ];
    const makeState = (snapshot: Array<{ label: string; value: string }>): any => ({
      orders: [],
      quotations: [],
      customers: [],
      suppliers: [],
      payables: {
        bills: [],
        settlements: [],
        payments: [],
        requests: [
          {
            id: 'pr-w90-r2',
            code: 'PR-W90-R2',
            purpose: 'bill',
            supplierId: 'sup-1',
            supplier: 'Mock Vendor',
            currency: 'USD',
            amount: 100,
            lines: [],
            reason: 'r',
            fileIds: [],
            requesterId: 'u-1',
            requester: 'b',
            submittedAt: '2026-12-19T00:00:00Z',
            reviewerIds: [],
            snapshot,
            state: 'pending',
            paymentHistory: [],
          },
        ],
        allocations: [],
        plans: [],
        prepaymentMoves: [],
        reversals: [],
        deductions: [],
      },
      fulfillment: { purchases: [], receipts: [], qcTasks: [], qcReports: [], shipments: [], inventory: [], samples: [], production: [] },
      development: { items: [], references: [], movements: [] },
      email: { accounts: [], messages: [], drafts: [], sends: [] },
      files: [],
    });

    const first = (agentGet(makeState(cases.map(c => ({ label: c.label, value: c.input }))), finReader, 'payment_request', 'pr-w90-r2').data as any).snapshot;
    expect(first).toEqual(cases.map(c => ({ label: c.label, value: c.expected })));
    expect(JSON.stringify(first)).not.toContain('6222');

    // 幂等性验证：二次脱敏结果完全不变
    const second = (agentGet(makeState(first), finReader, 'payment_request', 'pr-w90-r2').data as any).snapshot;
    expect(second).toEqual(first);
  });

  it('W114-Fix-BackendAuditPerf: preserves agentRelated semantics across nested arrays, special refs, empty arrays, mutual refs and dedup', () => {
    const state = createMistState({ id: () => 'rel', now: '2026-12-19T00:00:00Z', actorId: 'u-1', actorName: 'tester' }, 'empty');
    const actor = actorWith(['orders:read', 'quotations:read', 'relations:read', 'procurement:read', 'invoices:read', 'vouchers:read', 'crm:read', 'products:read', 'shipments:read']);
    state.customers = [{ id: 'cus-1', code: 'C-1', name: 'Alpha' } as any];
    state.orders = [
      {
        id: 'ord-1',
        code: 'SO-1',
        customerId: 'cus-1',
        quotationId: 'quo-1', // mutual ref with quotation lines[].conversion.orderId
        orderIdentity: 'cus-1', // non-Id/Ids key must be ignored
        emptyIds: [],
        mixedIds: [null, 123, '', 'po-1', 'po-1'], // duplicates & non-strings
        lines: [null, 'str', [{ purchaseId: 'should-not-match-deep' }], { purchaseId: 'po-2' }],
      } as any,
    ];
    state.market.quotations = [
      {
        id: 'quo-1',
        code: 'Q-1',
        customerId: 'cus-1',
        lines: [null, { conversion: { orderId: 'ord-1' } }],
      } as any,
    ];
    state.fulfillment.purchases = [
      { id: 'po-1', code: 'PO-1', orderIds: ['ord-1'] } as any,
      { id: 'po-2', code: 'PO-2' } as any,
      { id: 'po-3', code: 'PO-3', orderIdentity: 'ord-1' } as any, // must NOT match
    ];
    state.internalDeliveries = [
      { id: 'idlv-1', code: 'IDLV-1', source: { id: 'ord-1' } } as any,
    ];
    state.crm = {
      ...state.crm,
      opportunities: [],
      followUps: [{ id: 'fu-1', title: '跟进', link: { id: 'ord-1' } } as any],
    };
    state.payables!.bills = [
      { id: 'bill-1', code: 'B-1', lines: [{ purchaseId: 'po-2' }, { orderId: 'ord-1' }, { orderId: 'ord-1' }] } as any,
    ];

    const res = agentRelated(state, actor, 'order', 'ord-1');
    // Self excluded; 'references' wins over 'referenced_by' for mutual ref (quo-1, po-1); non-Id key ignored (po-3).
    expect(res.related.map(r => [r.type, r.id, r.relation])).toEqual([
      ['customer', 'cus-1', 'references'],
      ['internal_delivery', 'idlv-1', 'referenced_by'],
      ['quotation', 'quo-1', 'references'],
      ['purchase', 'po-1', 'references'],
      ['purchase', 'po-2', 'references'],
      ['payable_bill', 'bill-1', 'referenced_by'],
      ['crm_followup', 'fu-1', 'referenced_by'],
    ]);
    expect(res.total).toBe(7);
    expect(res.truncated).toBe(false);

    // Reverse check from quotation via lines[].conversion.orderId (no header orderId).
    const quo2 = { id: 'quo-2', code: 'Q-2', lines: [{ conversion: { orderId: 'ord-1' } }] } as any;
    state.market.quotations.push(quo2);
    expect(agentRelated(state, actor, 'order', 'ord-1').related).toContainEqual(
      expect.objectContaining({ type: 'quotation', id: 'quo-2', relation: 'referenced_by' }),
    );
  });

  it('W115: empty targetId never matches missing or empty reference fields in rowReferencesId', () => {
    expect(rowReferencesId('order', { orderId: '', fileIds: [''] }, '')).toBe(false);
    expect(rowReferencesId('internal_delivery', { source: { id: '' } }, '')).toBe(false);
    expect(rowReferencesId('crm_followup', { link: { id: '' } }, '')).toBe(false);
    expect(rowReferencesId('sample', { source: { kind: 'developmentIncoming', devId: '' } }, '')).toBe(false);
    expect(rowReferencesId('sample', { referenceTransfer: { referenceId: '' } }, '')).toBe(false);
    expect(rowReferencesId('quotation', { lines: [{ conversion: { orderId: '' } }] }, '')).toBe(false);
    expect(rowReferencesId('quotation', { lines: [{ conversion: { orderId: 'ord-1' } }] }, 'ord-1')).toBe(true);
  });

  it('W114-Fix-BackendAuditPerf: attachmentsOf returns ordered, deduplicated, last-write-wins attachments for both small and large id sets', () => {
    const state = createMistState({ id: () => 'att', now: '2026-12-19T00:00:00Z', actorId: 'u-1', actorName: 'tester' }, 'empty');
    const actor = actorWith(['orders:read']);
    state.files = Array.from({ length: 40 }, (_, i) => ({
      id: `f-${i}`,
      name: `file-${i}.pdf`,
      mimeType: 'application/pdf',
      size: 100 + i,
    })) as any;
    // Duplicate file id: last-write-wins (matches new Map(list.map(...))).
    state.files.push({ id: 'f-1', name: 'file-1-updated.pdf', mimeType: 'application/pdf', size: 999 } as any);

    // Small set (<=4): order preserved, missing id skipped, duplicate ref deduped, duplicate file entry takes last.
    state.orders = [
      { id: 'ord-small', code: 'SO-S', fileId: 'f-2', fileIds: ['missing', 'f-1', 'f-2'] } as any,
      { id: 'ord-none', code: 'SO-N' } as any,
      { id: 'ord-big', code: 'SO-B', fileIds: Array.from({ length: 35 }, (_, i) => `f-${i}`) } as any,
    ];

    const small = agentGet(state, actor, 'order', 'ord-small');
    expect(small.attachments).toEqual([
      { fileId: 'f-2', name: 'file-2.pdf', mimeType: 'application/pdf', size: 102 },
      { fileId: 'f-1', name: 'file-1-updated.pdf', mimeType: 'application/pdf', size: 999 },
    ]);
    expect(small.attachmentsTotal).toBeUndefined();

    const none = agentGet(state, actor, 'order', 'ord-none');
    expect(none.attachments).toBeUndefined();
    expect(none.attachmentsTotal).toBeUndefined();

    const big = agentGet(state, actor, 'order', 'ord-big');
    expect(big.attachments).toHaveLength(30);
    expect(big.attachmentsTotal).toBe(35);
    expect(big.attachments![0].fileId).toBe('f-0');
    expect(big.attachments![1]).toEqual({ fileId: 'f-1', name: 'file-1-updated.pdf', mimeType: 'application/pdf', size: 999 });
    expect(big.attachments![29].fileId).toBe('f-29');
  });

  it('W151-P1-3: enforces sensitive:cost on fabric cost standards/materials/snapshots and sensitive:profit on quotation marginFloor', () => {
    const state = createMistState({ id: () => 'id-w151', now: '2026-12-20T00:00:00Z', actorId: 'u-1', actorName: '测试' }, 'empty');
    state.platform.fabricCostStandards = [{
      id: 'fcs-priv', supplierName: '机密染织厂', version: 1, active: true, effectiveFrom: '2026-01-01',
      orderTiers: [{ id: 't1', label: '标准单', colorCondition: { maxColors: 2 }, minMeters: 500, processingAdjustment: 0, normalYieldFactor: 1.18 }],
      baseFeeMatrix: { primaryFiberThreshold: 60, primaryFiberKeys: ['wool'], yarnCountTiers: [{ yarnCount: 20, highTierFee: 32, blendTierFee: 26 }] },
      weightRules: { baseMinGsm: 300, baseMaxGsm: 500, heavyTiers: [] },
      seriesAddons: [], specialBlendAddons: [], finishAddons: [], updatedAt: '2026-12-20T00:00:00Z', updatedBy: '管理员',
    } as any];
    state.platform.fabricCostMaterials = [{
      id: 'fcm-priv', name: '澳毛底价', fiberKey: 'wool', pricePerKg: 145, currency: 'CNY', updatedAt: '2026-12-20T00:00:00Z', updatedBy: '管理员',
    } as any];
    state.platform.fabricCostSnapshots = [{
      id: 'fcsnap-priv', code: 'FC-PRIV-1', standardId: 'fcs-priv', standardName: '机密染织厂', standardVersion: 1, supplierId: 'sup-secret', fabricName: '精纺毛呢',
      input: {
        meterWeightGsm: 500, yarnCount: 20, colorCount: 1, orderMeters: 1000,
        compositions: [{ fiberKey: 'wool', ratioPercent: 100, overridePricePerKg: 150 }],
        backingMaterialPrice: 28,
        finishAddonBackingPrices: { 'fin-bond': 30 },
        customSpecialAddons: [{ name: '特种捻度', feePerMeter: 12 }],
      },
      result: {
        standardId: 'fcs-priv', standardName: '机密染织厂', standardVersion: 1,
        primaryFiberRatioPercent: 100, baseFeeTierKind: 'high',
        rawMaterialLines: [{ fiberKey: 'wool', label: '澳毛', ratioPercent: 100, pricePerKg: 145, priceSource: 'material_table', yieldFactor: 1.18, yieldSource: 'normal', costPerMeterCny: 85.55 }],
        rawMaterialCostCny: 85.55, baseProcessingFee: 32, orderTierAdjustment: 0, weightAdjustment: 0,
        selvedgeFee: 0, seriesFee: 0, specialBlendFee: 0, specialBlendDetails: [],
        fixedFinishFees: [], fixedFinishTotal: 0, customSpecialFees: [], customSpecialTotal: 0,
        totalProcessingFeeCny: 32, baseExFactoryPriceCny: 117.55,
        percentFinishFees: [], percentFinishTotal: 0,
        finalExFactoryPriceCnyExact: 117.55, finalExFactoryPriceCny: 117.55,
        matchedOrderTier: { id: 't1', label: '标准单', processingAdjustment: 0, normalYieldFactor: 1.18 },
        matchedYarnTier: { inputYarnCount: 20, matchedYarnCount: 20, exactMatch: true, cappedAtMax: false, tierKind: 'high', fee: 32 },
        notices: ['内部档位提示'], needsManualReview: false, reviewReasons: [],
      },
      createdAt: '2026-12-20T00:00:00Z', createdBy: '业务员', createdById: 'u-sales',
    } as any];
    state.market.quotations.push({
      id: 'qt-priv', code: 'QT-PRIV-1', customerId: 'c1', currency: 'USD', season: 'AW', validUntil: '2026-12-31',
      deliveryTerms: 'FOB', paymentTerms: 'T/T', status: 'Draft', total: '100',
      lines: [{ id: 'ql-1', productId: 'p1', sourceDevId: '', sourceVersionId: '', name: '呢料', style: 'S1', specification: '', qty: '10', unit: 'm', price: '10', cost: '7', amount: '100', marginFloor: { id: 'mf-1', family: 'fabric', version: 2, minMarginPercent: '18.5', effectiveFrom: '2026-12-01' } }],
      deliveryEvidence: '', responseEvidence: '',
      approval: {
        status: 'pending',
        details: [
          { label: '报价总额', value: 'USD 100' },
          { label: '适用最低毛利率', value: '18.5%' },
          { label: '低于最低毛利率', value: '毛利率 12% 低于底价线 18.5%' },
          { label: '条目毛利率 · 呢料 / S1', value: '12%' },
        ],
      },
      approvalHistory: [
        {
          status: 'rejected',
          details: [
            { label: '报价总额', value: 'USD 90' },
            { label: '适用最低毛利率', value: '18.5%' },
            { label: '条目毛利率 · 呢料 / S1', value: '10%' },
          ],
        },
      ],
      requiresApproval: false, costingSnapshots: [], feedback: [], convertedOrderId: null,
    } as any);

    const noPricingActor = actorWith(['orders:read']);
    const salesActor = actorWith(['pricing:read', 'quotations:read']);
    const privActor = actorWith(['pricing:read', 'sensitive:cost', 'sensitive:profit', 'quotations:read']);

    // Without pricing:read -> hard deny on fabric cost tables
    expect(() => agentQuery(state, noPricingActor, { type: 'fabric_cost_standard' })).toThrow(/无权读取/);
    expect(() => agentGet(state, noPricingActor, 'fabric_cost_standard', 'fcs-priv')).toThrow(/无权读取/);
    expect(() => agentQuery(state, noPricingActor, { type: 'fabric_cost_material' })).toThrow(/无权读取/);
    expect(() => agentGet(state, noPricingActor, 'fabric_cost_material', 'fcm-priv')).toThrow(/无权读取/);

    // P0-6: pricing:read WITHOUT sensitive:cost -> redacted catalog ONLY (id/version/active/fiberKey/finish IDs&names), zero prices/costs/margins/yields/fee matrices/supplierName
    const salesStdQuery = agentQuery(state, salesActor, { type: 'fabric_cost_standard' });
    expect(salesStdQuery.results).toHaveLength(1);
    expect(salesStdQuery.results[0].label).not.toContain('机密染织厂');
    const salesStdDetail = agentGet(state, salesActor, 'fabric_cost_standard', 'fcs-priv').data as any;
    expect(salesStdDetail).toMatchObject({ id: 'fcs-priv', version: 1, active: true, effectiveFrom: '2026-01-01', costCatalogRedacted: true });
    const stdDump = JSON.stringify({ salesStdQuery, salesStdDetail });
    for (const secret of ['机密染织厂', 'orderTiers', 'baseFeeMatrix', 'weightRules', 'normalYieldFactor', '1.18', 'highTierFee', 'blendTierFee', 'yarnCountTiers', '32']) {
      expect(stdDump).not.toContain(secret);
    }
    expect(Object.keys(salesStdDetail).sort()).toEqual(['active', 'costCatalogRedacted', 'effectiveFrom', 'finishAddons', 'id', 'seriesAddons', 'version']);
    // Search oracle guard: searching by hidden supplierName/price returns 0 matches
    expect(agentQuery(state, salesActor, { type: 'fabric_cost_standard', q: '机密染织厂' }).results).toHaveLength(0);
    expect(agentQuery(state, salesActor, { type: 'fabric_cost_material', q: '145' }).results).toHaveLength(0);

    const salesMatDetail = agentGet(state, salesActor, 'fabric_cost_material', 'fcm-priv').data as any;
    expect(salesMatDetail).toEqual({ id: 'fcm-priv', name: '澳毛底价', fiberKey: 'wool', costCatalogRedacted: true });
    expect(salesMatDetail.pricePerKg).toBeUndefined();
    expect(salesMatDetail.currency).toBeUndefined();

    // With sensitive:cost -> full standard and material definitions visible
    const privStdDetail = agentGet(state, privActor, 'fabric_cost_standard', 'fcs-priv').data as any;
    expect(privStdDetail.supplierName).toBe('机密染织厂');
    expect(privStdDetail.baseFeeMatrix.yarnCountTiers[0].highTierFee).toBe(32);
    const privMatDetail = agentGet(state, privActor, 'fabric_cost_material', 'fcm-priv').data as any;
    expect(privMatDetail.pricePerKg).toBe(145);

    // Snapshot without sensitive:cost -> keeps summary price, masks internal breakdown, standardName, customSpecialAddons feePerMeter & backing prices
    const maskedSnap = agentGet(state, salesActor, 'fabric_cost_snapshot', 'fcsnap-priv').data as any;
    expect(maskedSnap.supplierId).toBeUndefined();
    expect(maskedSnap.standardName).toBeUndefined();
    expect(maskedSnap.input.backingMaterialPrice).toBeUndefined();
    expect(maskedSnap.input.finishAddonBackingPrices).toBeUndefined();
    expect(maskedSnap.input.compositions[0].overridePricePerKg).toBeUndefined();
    expect(maskedSnap.input.customSpecialAddons).toEqual([{ name: '特种捻度' }]);
    expect(maskedSnap.result).toMatchObject({ finalExFactoryPriceCny: 117.55, needsManualReview: false, costBreakdownMasked: true });
    expect(maskedSnap.result.finalExFactoryPriceCnyExact).toBeUndefined();
    for (const key of ['rawMaterialLines', 'rawMaterialCostCny', 'baseProcessingFee', 'orderTierAdjustment', 'weightAdjustment', 'matchedOrderTier', 'matchedYarnTier', 'notices']) {
      expect(maskedSnap.result[key]).toBeUndefined();
    }

    // With sensitive:cost -> full breakdown visible
    const fullSnap = agentGet(state, privActor, 'fabric_cost_snapshot', 'fcsnap-priv').data as any;
    expect(fullSnap.result.rawMaterialLines[0].pricePerKg).toBe(145);
    expect(fullSnap.result.baseProcessingFee).toBe(32);
    expect(fullSnap.standardName).toBe('机密染织厂');
    expect(fullSnap.input.customSpecialAddons).toEqual([{ name: '特种捻度', feePerMeter: 12 }]);

    // Quotation marginFloor & approval margin details stripped without sensitive:profit, preserved with it
    const salesQuote = agentGet(state, salesActor, 'quotation', 'qt-priv').data as any;
    expect(salesQuote.lines[0].marginFloor).toBeUndefined();
    expect(salesQuote.approval.details).toEqual([{ label: '报价总额', value: 'USD 100' }]);
    expect(salesQuote.approvalHistory[0].details).toEqual([{ label: '报价总额', value: 'USD 90' }]);
    const privQuote = agentGet(state, privActor, 'quotation', 'qt-priv').data as any;
    expect(privQuote.lines[0].marginFloor).toMatchObject({ minMarginPercent: '18.5' });
    expect(privQuote.approval.details).toHaveLength(4);
    expect(privQuote.approvalHistory[0].details).toHaveLength(3);
  });

  it('W173: strips feedback.target.lines[].marginFloor without sensitive:profit, normalizes dash account numbers, and rejects boolean limit', () => {
    const state = createMistState({ id: () => 'id-w173', now: '2026-12-01T00:00:00Z', actorId: 'user-1', actorName: '测试员' }, 'empty');
    state.market.quotations.push({
      id: 'qt-fb-priv',
      code: 'QT-FB-1',
      customerId: 'cus-1',
      currency: 'USD',
      season: 'AW26',
      validUntil: '2026-12-31',
      deliveryTerms: 'FOB',
      paymentTerms: 'TT',
      status: 'Sent',
      total: '100',
      deliveryEvidence: '',
      responseEvidence: '',
      ownerId: 'sales-1',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      lines: [
        { id: 'ql-fb-1', productId: 'p1', sourceDevId: '', sourceVersionId: '', name: 'Coat', style: 'S1', specification: '', qty: '10', unit: '件', price: '10', cost: '7', amount: '100', marginFloor: { family: 'garment', version: 1, minMarginPercent: '20', effectiveFrom: '2026-10-01' } },
      ],
      approval: null,
      requiresApproval: false,
      costingSnapshots: [],
      convertedOrderId: null,
      feedback: [
        {
          id: 'fb-1',
          quotationId: 'qt-fb-priv',
          createdAt: '2026-12-02T00:00:00Z',
          actorId: 'sales-1',
          actor: 'Sales',
          input: {},
          files: [],
          target: {
            code: 'QT-FB-1',
            revision: 1,
            lines: [
              { id: 'ql-fb-1', price: '10', marginFloor: { family: 'garment', version: 1, minMarginPercent: '20', effectiveFrom: '2026-10-01' } },
            ],
          },
        },
      ],
    } as any);

    const salesActor = actorWith(['quotations:read', 'vouchers:write', 'invoices:read', 'vouchers:read']);
    const privActor = actorWith(['quotations:read', 'sensitive:profit', 'vouchers:write', 'invoices:read', 'vouchers:read']);
    const maskedQuote = agentGet(state, salesActor, 'quotation', 'qt-fb-priv').data as any;
    expect(maskedQuote.lines[0].marginFloor).toBeUndefined();
    expect(maskedQuote.feedback[0].target.lines[0].marginFloor).toBeUndefined();
    expect(maskedQuote.feedback[0].target.lines[0].price).toBe('10');

    const fullQuote = agentGet(state, privActor, 'quotation', 'qt-fb-priv').data as any;
    expect(fullQuote.feedback[0].target.lines[0].marginFloor).toMatchObject({ minMarginPercent: '20' });

    // Dash-normalized accountNo and English payee labels
    state.bankAccounts = [
      ...(state.bankAccounts || []),
      {
        id: 'ba-dash',
        bankName: 'Demo Bank',
        accountName: 'Demo Co',
        accountNo: '6222-0200-1234-5678',
        currency: 'CNY',
        status: 'active',
      } as any,
    ];
    const ba = agentGet(state, salesActor, 'bank_account', 'ba-dash').data as any;
    expect(ba.accountNo).toBe('****5678');

    state.payables = {
      ...(state.payables || {}),
      requests: [
        ...((state.payables as any)?.requests || []),
        {
          id: 'pr-dash',
          code: 'PR-DASH-1',
          status: 'pending',
          amount: '500',
          currency: 'USD',
          payee: { accountName: 'Demo Supplier', bankName: 'Demo Bank', accountNo: '6222 0200 9876 5432' },
          snapshot: [
            { label: 'Ref Note', value: 'Wire to 6222-0200-9876-5432 today' },
            { label: 'Bank Account', value: '6222-0200-1111-2222' },
            { label: 'IBAN', value: 'DE89-3704-0044-0532-0130-00' },
            { label: 'Account No', value: '1234-5678-9012-3456' },
          ],
        } as any,
      ],
    } as any;
    const pr = agentGet(state, salesActor, 'payment_request', 'pr-dash').data as any;
    expect(pr.payee.accountNo).toBe('****5432');
    expect(pr.snapshot[0].value).toBe('Wire to ****5432 today');
    expect(pr.snapshot[1].value).toBe('****2222');
    expect(pr.snapshot[2].value).not.toContain('3704');
    expect(pr.snapshot[3].value).toBe('****3456');

    // Reject boolean / invalid limit, allow finite number & numeric string
    expect(() => agentQuery(state, salesActor, { type: 'quotation', limit: true })).toThrow(/limit/);
    expect(() => agentQuery(state, salesActor, { type: 'quotation', limit: false })).toThrow(/limit/);
    expect(() => agentQuery(state, salesActor, { type: 'quotation', limit: null })).toThrow(/limit/);
    expect(() => agentQuery(state, salesActor, { type: 'quotation', limit: '' })).toThrow(/limit/);
    expect(() => agentQuery(state, salesActor, { type: 'quotation', limit: '1.5' })).toThrow(/limit/);
    expect(agentQuery(state, salesActor, { type: 'quotation', limit: 2 }).results.length).toBeLessThanOrEqual(2);
    expect(agentQuery(state, salesActor, { type: 'quotation', limit: '2' }).results.length).toBeLessThanOrEqual(2);

    // W173 R2 BLOCKER-1 & SHOULD_FIX-1: ReDoS immunity on hyphenated SWIFT and IBAN + no trailing bank-name swallow
    state.payables.requests.push({
      id: 'pr-redos',
      code: 'PR-REDOS-1',
      status: 'pending',
      amount: '500',
      currency: 'EUR',
      payee: { accountName: 'Demo', bankName: 'Deutsche Bank', accountNo: 'DE89370400440532013000', swift: '-'.repeat(25) + 'X' },
      snapshot: [
        { label: 'Note', value: '-'.repeat(35) + 'Y' },
        { label: 'IBAN', value: 'DE89 3704 0044 0532 0130 00 Deutsche Bank' },
        { label: 'IBAN', value: 'BE68 5390 0754 7034 Bank' },
        { label: 'IBAN', value: ' DE89-'.repeat(6000) },
      ],
    } as any);
    const t0 = performance.now();
    const prRedos = agentGet(state, salesActor, 'payment_request', 'pr-redos').data as any;
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(100);
    expect(prRedos.snapshot[1].value).toBe('****3000 Deutsche Bank');
    expect(prRedos.snapshot[2].value).toBe('****7034 Bank');

    // Standalone IBAN ReDoS bound (<20ms)
    state.payables.requests.push({
      id: 'pr-iban-perf',
      code: 'PR-IBAN-PERF',
      status: 'pending',
      amount: '1',
      currency: 'EUR',
      payee: { accountName: 'Demo', bankName: 'Demo', accountNo: '' },
      snapshot: [{ label: 'IBAN', value: ' DE89-'.repeat(6000) }],
    } as any);
    const tIban = performance.now();
    agentGet(state, salesActor, 'payment_request', 'pr-iban-perf');
    expect(performance.now() - tIban).toBeLessThan(50);
  });

  it('W174: ReadIndex summaries match single-record balances and direct helpers across edge cases and scale', async () => {
    const { billAdvanceCreditMinor, billDeductedMinor, billOpenMinor, billPaidMinor, billPrepaymentCreditMinor, supplierPaymentUnallocatedMinor } = await import('../shared/mistPayables');
    const { mistInvoiceBankChargeMinor, mistInvoiceWriteoffMinor, platformCreditAppliedMinor } = await import('../shared/mistWorkspacePure');
    const state = createMistState({ id: () => 'w174-id', now: '2026-12-20T00:00:00Z', actorName: 'fin' }, 'empty');
    state.customers = [{ id: 'cus-1', name: 'Syntex Apparel' } as any];
    state.orders = [
      { id: 'ord-1', code: 'SO-26-001', customerId: 'cus-1' } as any,
      { id: 'ord-2', code: 'SO-26-002', customerId: 'cus-1' } as any,
    ];
    state.platform.claims = [{ id: 'clm-1', code: 'CLM-26-001', orderId: 'ord-1', invoiceId: 'inv-1', problem: 'p', fileIds: [], state: 'Processing', createdAt: '2026-12-01T00:00:00Z', dispositions: [] } as any];
    state.payables = {
      settlements: [
        {
          id: 'st-1', code: 'ST-001', purchaseId: 'po-1', state: 'confirmed', amount: 300,
          submittedAt: '2026-12-01T00:00:00Z',
          confirmation: { prepaymentApplied: 100, deductionAmount: 0, at: '2026-12-02T00:00:00Z', by: 'fin' },
        } as any,
        {
          id: 'st-corrupt', code: 'ST-BAD', purchaseId: 'po-2', state: 'confirmed', amount: 100,
          submittedAt: '2026-12-01T00:00:00Z',
          confirmation: { at: '2026-12-02T00:00:00Z', by: 'fin' },
        } as any,
      ],
      bills: [
        {
          id: 'bill-a', code: 'BL-A', supplierId: 'sup-1', supplier: 'Mill A', currency: 'CNY', amount: 100, state: 'open', registeredAt: '2026-12-03T00:00:00Z',
          lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'material', amount: 100, settlementId: 'st-1', linkedAt: '2026-12-03T00:00:00Z' }],
        } as any,
        {
          id: 'bill-b', code: 'BL-B', supplierId: 'sup-1', supplier: 'Mill A', currency: 'CNY', amount: 200, state: 'open', registeredAt: '2026-12-04T00:00:00Z',
          lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'material', amount: 200, settlementId: 'st-1', linkedAt: '2026-12-04T00:00:00Z' }],
        } as any,
        {
          id: 'bill-void', code: 'BL-VOID', supplierId: 'sup-1', supplier: 'Mill A', currency: 'CNY', amount: 50, state: 'void', registeredAt: '2026-12-04T00:00:00Z',
          lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'material', amount: 50, settlementId: 'st-1' }],
        } as any,
        {
          id: 'bill-held', code: 'BL-HELD', supplierId: 'sup-1', supplier: 'Mill A', currency: 'CNY', amount: 80, state: 'open', registeredAt: '2026-12-05T00:00:00Z',
          lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'material', amount: 80, awaitingSettlement: true }],
        } as any,
        {
          id: 'bill-bad', code: 'BL-BAD', supplierId: 'sup-1', supplier: 'Mill A', currency: 'CNY', amount: 100, state: 'open', registeredAt: '2026-12-05T00:00:00Z',
          lines: [{ purchaseId: 'po-2', purchaseCode: 'PO-2', kind: 'material', amount: 100, settlementId: 'st-corrupt' }],
        } as any,
      ],
      payments: [
        { id: 'sp-bill', code: 'SP-1', supplierId: 'sup-1', supplier: 'Mill A', date: '2026-12-05', amount: 100, currency: 'CNY', purpose: 'bill' } as any,
        { id: 'sp-adv', code: 'SP-ADV', supplierId: 'sup-1', supplier: 'Mill A', date: '2026-12-02', amount: 40, currency: 'CNY', purpose: 'settlement', settlementId: 'st-1' } as any,
        { id: 'sp-rev', code: 'SP-REV', supplierId: 'sup-1', supplier: 'Mill A', date: '2026-12-06', amount: 70, currency: 'CNY', purpose: 'bill' } as any,
        { id: 'sp-bad', code: 'SP-BAD', supplierId: 'sup-1', supplier: 'Mill A', date: '2026-12-06', amount: 90, currency: 'CNY', purpose: 'bill' } as any,
      ],
      allocations: [
        { id: 'pa-1', supplierPaymentId: 'sp-bill', billId: 'bill-a', amount: 25.5, currency: 'CNY', at: '2026-12-05T00:00:00Z', actor: 'fin' } as any,
        { id: 'pa-rev', supplierPaymentId: 'sp-bill', billId: 'bill-a', amount: 10, currency: 'CNY', at: '2026-12-05T00:00:00Z', actor: 'fin' } as any,
        { id: 'pa-of-rev-pay', supplierPaymentId: 'sp-rev', billId: 'bill-b', amount: 15, currency: 'CNY', at: '2026-12-06T00:00:00Z', actor: 'fin' } as any,
        { id: 'pa-bad', supplierPaymentId: 'sp-bad', billId: 'bill-bad', amount: Number.NaN, currency: 'CNY', at: '2026-12-06T00:00:00Z', actor: 'fin' } as any,
      ],
      reversals: [
        { id: 'rev-pa', kind: 'allocation', targetId: 'pa-rev', reason: 'dup', at: '2026-12-06T00:00:00Z', actor: 'fin' } as any,
        { id: 'rev-sp', kind: 'payment', targetId: 'sp-rev', reason: 'err', at: '2026-12-06T00:00:00Z', actor: 'fin' } as any,
      ],
      deductions: [
        { id: 'dd-1', billId: 'bill-b', claimId: 'clm-1', amount: 12.25, currency: 'CNY', at: '2026-12-06T00:00:00Z', actor: 'fin' } as any,
        { id: 'dd-rev', billId: 'bill-b', claimId: 'clm-1', amount: 5, currency: 'CNY', at: '2026-12-06T00:00:00Z', actor: 'fin', reversed: { at: '2026-12-07T00:00:00Z', actor: 'fin', reason: 'undo' } } as any,
      ],
      plans: [],
      requests: [],
      prepaymentMoves: [],
    };
    state.receipts = [
      { id: 'rc-1', code: 'RC-001', date: '2026-12-01', payer: 'Syntex', amount: 200, currency: 'USD', ref: 'REF1', state: 'matched' } as any,
    ];
    state.invoices = [
      {
        id: 'inv-1', code: 'INV-001', orderId: 'ord-1', currency: 'USD', amount: 300, financeStatus: 'confirmed',
        bankCharges: [{ id: 'bc-1', amount: 15, reversed: false }, { id: 'bc-2', amount: 9, reversed: true }],
        writeoffs: [{ id: 'wo-1', amount: 5.5, kind: 'difference' }],
      } as any,
      { id: 'inv-void', code: 'INV-VOID', orderId: 'ord-1', currency: 'USD', amount: 120, voidedAt: '2026-12-08T00:00:00Z' } as any,
      { id: 'inv-pend', code: 'INV-PEND', orderId: 'ord-1', currency: 'USD', amount: 150, financeStatus: 'pending' } as any,
      { id: 'inv-bad', code: 'INV-BAD', orderId: 'ord-1', currency: 'USD', amount: 100 } as any,
    ];
    state.allocations = [
      { id: 'al-1', receiptId: 'rc-1', invoiceId: 'inv-1', amount: 40, currency: 'USD' } as any,
      { id: 'al-bad', receiptId: 'rc-1', invoiceId: 'inv-bad', amount: 'corrupt' as any, currency: 'USD' } as any,
    ];
    state.payments = [
      { id: 'pay-rev-of', code: 'PAY-1', currency: 'USD', amount: 20 } as any,
      { id: 'pay-rev-of-x', code: 'PAY-1R', currency: 'USD', amount: -20, reversalOf: 'pay-rev-of' } as any,
      { id: 'pay-fin-rev', code: 'PAY-2', currency: 'USD', amount: 18 } as any,
      { id: 'pay-legacy-orig', code: 'PAY-LEG', currency: 'USD', amount: 12 } as any,
      { id: 'pay-legacy-neg', code: 'PAY-LEG-R', currency: 'USD', amount: -12, ref: '冲回 PAY-LEG 误记' } as any,
    ];
    state.financeReversals = [{ id: 'fr-1', kind: 'payment', targetId: 'pay-fin-rev', reason: 'dup', at: '2026-12-07T00:00:00Z', actor: 'fin' } as any];
    state.platform.creditApplications = [
      { id: 'ca-active', invoiceId: 'inv-1', amount: 30, at: '2026-12-03T00:00:00Z' } as any,
      { id: 'ca-rev-of', invoiceId: 'inv-1', paymentId: 'pay-rev-of', amount: 20, at: '2026-12-03T00:00:00Z' } as any,
      { id: 'ca-fin-rev', invoiceId: 'inv-1', paymentId: 'pay-fin-rev', amount: 18, at: '2026-12-03T00:00:00Z' } as any,
      { id: 'ca-legacy', invoiceId: 'inv-1', paymentId: 'pay-legacy-orig', amount: 12, at: '2026-12-03T00:00:00Z' } as any,
    ];
    state.fulfillment.shippingPlans = [
      { id: 'ship-p1', code: 'SPL-001', customerId: 'cus-1', orderId: 'ord-1', orderIds: ['ord-2'], status: 'planned' } as any,
    ];

    const actor = actorWith(['invoices:read', 'vouchers:read', 'shipments:read', 'orders:read', 'relations:read', 'aftersales:read']);

    // Payable bill parity: query summary vs agentGet balance vs direct helpers
    const billQuery = agentQuery(state, actor, { type: 'payable_bill', limit: 20 });
    for (const item of billQuery.results) {
      const detail = agentGet(state, actor, 'payable_bill', item.id) as any;
      const b = detail.balance;
      expect(item.summary.paid).toBe(b.paid);
      expect(item.summary.deducted).toBe(b.deducted);
      expect(item.summary.open).toBe(b.open);
      expect(item.summary.balanceStatus).toBe(b.status);
      if (b.prepaymentCredit) expect(item.summary.prepaymentCredit).toBe(b.prepaymentCredit);
      else expect(item.summary.prepaymentCredit).toBeUndefined();
      if (b.advanceCredit) expect(item.summary.advanceCredit).toBe(b.advanceCredit);
      else expect(item.summary.advanceCredit).toBeUndefined();
      if (!b.balanceUnavailable) {
        const rawBill = state.payables!.bills.find(x => x.id === item.id)!;
        expect(b.paid).toBe(billPaidMinor(state, item.id) / 100);
        expect(b.prepaymentCredit).toBe(billPrepaymentCreditMinor(state, rawBill) / 100);
        expect(b.advanceCredit).toBe(billAdvanceCreditMinor(state, rawBill) / 100);
        expect(b.deducted).toBe(billDeductedMinor(state, item.id) / 100);
        expect(b.open).toBe(billOpenMinor(state, rawBill) / 100);
      }
    }
    expect(billQuery.results.find(r => r.id === 'bill-bad')!.summary.balanceStatus).toBe('unavailable');
    expect(billQuery.results.find(r => r.id === 'bill-a')!.summary.prepaymentCredit).toBeCloseTo(33.33, 2);
    expect(billQuery.results.find(r => r.id === 'bill-a')!.summary.advanceCredit).toBe(40);
    expect(billQuery.results.find(r => r.id === 'bill-b')!.summary.prepaymentCredit).toBeCloseTo(66.67, 2);

    // Supplier payment parity
    const spQuery = agentQuery(state, actor, { type: 'supplier_payment', limit: 20 });
    for (const item of spQuery.results) {
      const detail = agentGet(state, actor, 'supplier_payment', item.id) as any;
      expect(item.summary.allocated).toBe(detail.balance.allocated);
      expect(item.summary.unallocated).toBe(detail.balance.unallocated);
      if (!detail.balance.balanceUnavailable) {
        const rawPay = state.payables!.payments.find(x => x.id === item.id)!;
        expect(detail.balance.unallocated).toBe(supplierPaymentUnallocatedMinor(state, rawPay) / 100);
      }
    }
    expect(spQuery.results.find(r => r.id === 'sp-bad')!.summary).toMatchObject({ allocated: null, unallocated: null });
    expect(spQuery.results.find(r => r.id === 'sp-rev')!.summary).toMatchObject({ allocated: 0, unallocated: 0 });
    expect(spQuery.results.find(r => r.id === 'sp-bill')!.summary).toMatchObject({ allocated: 25.5, unallocated: 74.5 });

    // Invoice parity (including all 3 credit-application reversal mechanisms)
    const invQuery = agentQuery(state, actor, { type: 'invoice', limit: 20 });
    for (const item of invQuery.results) {
      const detail = agentGet(state, actor, 'invoice', item.id) as any;
      const b = detail.balance;
      expect(item.summary.allocated).toBe(b.allocated);
      expect(item.summary.credited).toBe(b.credited);
      expect(item.summary.bankCharges).toBe(b.bankCharges);
      expect(item.summary.writtenOff).toBe(b.writtenOff);
      expect(item.summary.open).toBe(b.open);
      expect(item.summary.financeStatus).toBe(b.financeStatus);
      expect(item.summary.voided).toBe(b.voided);
      if (!b.balanceUnavailable) {
        const rawInv = state.invoices.find(x => x.id === item.id)!;
        expect(b.credited).toBe(platformCreditAppliedMinor(state, item.id) / 100);
        expect(b.bankCharges).toBe(mistInvoiceBankChargeMinor(rawInv) / 100);
        expect(b.writtenOff).toBe(mistInvoiceWriteoffMinor(rawInv) / 100);
      }
    }
    expect(invQuery.results.find(r => r.id === 'inv-1')!.summary).toMatchObject({
      allocated: 40, credited: 30, bankCharges: 15, writtenOff: 5.5, open: 209.5,
    });
    expect(invQuery.results.find(r => r.id === 'inv-bad')!.summary.open).toBeNull();

    // Lookup enrichment parity
    expect(agentQuery(state, actor, { type: 'shipping_plan', q: 'SO-26-002' }).results[0].summary).toMatchObject({
      customer: 'Syntex Apparel', orderCodes: 'SO-26-001, SO-26-002',
    });
    expect(agentQuery(state, actor, { type: 'receipt_allocation', q: 'INV-001' }).results[0].summary).toMatchObject({
      receiptCode: 'RC-001', invoiceCode: 'INV-001',
    });
    expect(agentQuery(state, actor, { type: 'payment_allocation', q: 'SP-1' }).results[0].summary).toMatchObject({
      paymentCode: 'SP-1', billCode: 'BL-A',
    });
    expect(agentQuery(state, actor, { type: 'payable_deduction', q: 'CLM-26-001' }).results[0].summary).toMatchObject({
      billCode: 'BL-B', claimCode: 'CLM-26-001',
    });

    // Scale test: 300 bills/payments/invoices, 600 allocations, 100 settlements, no quadratic blowup
    const scaleState = createMistState({ id: () => 'sc', now: '2026-12-20T00:00:00Z', actorName: 'fin' }, 'empty');
    scaleState.payables = {
      settlements: Array.from({ length: 100 }, (_, i) => ({
        id: `ss-${i}`, code: `ST-${i}`, purchaseId: `po-${i}`, state: 'confirmed', amount: 300,
        submittedAt: '2026-12-01T00:00:00Z',
        confirmation: { prepaymentApplied: 60, deductionAmount: 0, at: '2026-12-02T00:00:00Z', by: 'fin' },
      } as any)),
      bills: Array.from({ length: 300 }, (_, i) => ({
        id: `sb-${i}`, code: `BL-${i}`, supplierId: 'sup-1', supplier: 'Mill S', currency: 'CNY', amount: 100, state: 'open', registeredAt: '2026-12-03T00:00:00Z',
        lines: [{ purchaseId: `po-${i % 100}`, purchaseCode: `PO-${i % 100}`, kind: 'material', amount: 100, settlementId: `ss-${i % 100}`, linkedAt: '2026-12-03T00:00:00Z' }],
      } as any)),
      payments: Array.from({ length: 300 }, (_, i) => ({
        id: `sp-${i}`, code: `PAY-${i}`, supplierId: 'sup-1', supplier: 'Mill S', date: '2026-12-04', amount: 100, currency: 'CNY', purpose: 'bill',
      } as any)),
      allocations: Array.from({ length: 600 }, (_, i) => ({
        id: `sa-${i}`, supplierPaymentId: `sp-${i % 300}`, billId: `sb-${i % 300}`, amount: 10, currency: 'CNY', at: '2026-12-05T00:00:00Z', actor: 'fin',
      } as any)),
      reversals: Array.from({ length: 100 }, (_, i) => ({
        id: `sr-${i}`, kind: 'allocation', targetId: `sa-${i}`, reason: 'r', at: '2026-12-06T00:00:00Z', actor: 'fin',
      } as any)),
      deductions: [], plans: [], requests: [], prepaymentMoves: [],
    };
    const tScale = performance.now();
    const scaleHit = agentQuery(scaleState, actor, { type: 'payable_bill', q: 'BL-299', limit: 10 });
    const scaleMs = performance.now() - tScale;
    expect(scaleHit.results).toHaveLength(1);
    expect(scaleHit.results[0].summary.open).toBe(60); // 100 - 20 paid - 20 prepay
    expect(scaleMs).toBeLessThan(500);
  });

  it('W174: masks sensitive margin text in quotation approval.note and approvalHistory[].note without sensitive:profit', () => {
    const state = createMistState({ id: () => 'w174-q', now: '2026-12-20T00:00:00Z', actorName: 'mgr' }, 'empty');
    state.market.quotations.push(
      {
        id: 'qt-note', code: 'QT-NOTE-1', customerId: 'c1', currency: 'USD', season: 'AW26', validUntil: '2026-12-31',
        deliveryTerms: 'FOB', paymentTerms: 'T/T', status: 'Draft', total: '100', lines: [],
        deliveryEvidence: '', responseEvidence: '', requiresApproval: true, costingSnapshots: [], feedback: [], convertedOrderId: null,
        approval: {
          id: 'ap-1', requesterId: 'u-1', reviewerId: 'u-2', status: 'approved', submittedAt: '2026-12-20T00:00:00Z',
          note: '同意特批，毛利率低于 18.5%，成本约 12.40，底价不足 15；交期 30 天',
          reason: '核算成本 USD 11.20 偏高',
          details: [{ label: '报价总额', value: 'USD 100' }, { label: '适用最低毛利率', value: '18.5%' }],
          fileIds: [],
        },
        approvalHistory: [
          {
            id: 'ap-0', requesterId: 'u-1', reviewerId: 'u-2', status: 'rejected', submittedAt: '2026-12-19T00:00:00Z',
            note: '退回：margin floor 20%, unit cost 11.2, markup 15%',
            details: [{ label: '报价总额', value: 'USD 90' }, { label: '条目毛利率 · 呢料', value: '12%' }],
            fileIds: [],
          },
          {
            id: 'ap-benign', requesterId: 'u-1', reviewerId: 'u-2', status: 'approved', submittedAt: '2026-12-18T00:00:00Z',
            note: '同意特批，请尽快推进确认',
            details: [],
            fileIds: [],
          },
        ],
      } as any,
      {
        // Even when details is missing/non-array, note must still be masked
        id: 'qt-note-nodetails', code: 'QT-NOTE-2', customerId: 'c1', currency: 'USD', season: 'AW26', validUntil: '2026-12-31',
        deliveryTerms: 'FOB', paymentTerms: 'T/T', status: 'Draft', total: '100', lines: [],
        deliveryEvidence: '', responseEvidence: '', requiresApproval: true, costingSnapshots: [], feedback: [], convertedOrderId: null,
        approval: { id: 'ap-nd', status: 'rejected', note: '毛利率 11.5% 过低' },
        approvalHistory: [['malformed-entry']],
      } as any,
    );
    const salesActor = actorWith(['quotations:read']);
    const privActor = actorWith(['quotations:read', 'sensitive:profit']);

    const masked = agentGet(state, salesActor, 'quotation', 'qt-note').data as any;
    expect(masked.approval.note).not.toMatch(/18\.5|12\.40|15/);
    expect(masked.approval.note).toContain('交期 30 天');
    expect(masked.approval.note).toContain('已隐藏');
    expect(masked.approval.reason).not.toContain('11.20');
    expect(masked.approval.details).toEqual([{ label: '报价总额', value: 'USD 100' }]);
    expect(masked.approvalHistory[0].note).not.toMatch(/20%|11\.2|15%/);
    expect(masked.approvalHistory[0].note).toContain('已隐藏');
    expect(masked.approvalHistory[1].note).toBe('同意特批，请尽快推进确认');

    const maskedNoDetails = agentGet(state, salesActor, 'quotation', 'qt-note-nodetails').data as any;
    expect(maskedNoDetails.approval.note).not.toContain('11.5');
    expect(maskedNoDetails.approval.note).toContain('已隐藏');
    expect(Array.isArray(maskedNoDetails.approvalHistory[0])).toBe(true);
    expect(maskedNoDetails.approvalHistory[0]).toEqual(['malformed-entry']);

    const full = agentGet(state, privActor, 'quotation', 'qt-note').data as any;
    expect(full.approval.note).toContain('18.5%');
    expect(full.approvalHistory[0].note).toContain('margin floor 20%');
  });

  it('W174: hides stored fabric_cost_snapshot note, supplierQuoteCny and quoteComparison appropriately by scope', () => {
    const state = createMistState({ id: () => 'w174-fc', now: '2026-12-20T00:00:00Z', actorName: 'buyer' }, 'empty');
    state.platform.fabricCostSnapshots = [{
      id: 'fcsnap-quote', code: 'FC-Q-1', standardId: 'fcs-1', standardName: '合成染织厂', standardVersion: 1, supplierId: 'sup-1', fabricName: '斜纹毛呢',
      note: '合成染织厂报 120 元/米，澳毛原料成本 60 元/米',
      input: { meterWeightGsm: 450, yarnCount: 20, colorCount: 1, orderMeters: 1000, compositions: [{ fiberKey: 'wool', ratioPercent: 100 }], supplierQuoteCny: 120 },
      result: {
        standardId: 'fcs-1', standardName: '合成染织厂', standardVersion: 1,
        finalExFactoryPriceCny: 100, rawMaterialCostCny: 60, needsManualReview: false, reviewReasons: [],
        quoteComparison: { supplierQuoteCny: 120, finalPriceCny: 100, deviationAmount: 20, deviationPercent: 20, status: 'higher', label: '偏高 +20.00%' },
      },
      createdAt: '2026-12-20T00:00:00Z', createdBy: '采购员', createdById: 'u-buyer',
    } as any];

    const pricingOnly = actorWith(['pricing:read']);
    const pricingWithSuppliers = actorWith(['pricing:read', 'suppliers:read']);
    const pricingWithCost = actorWith(['pricing:read', 'sensitive:cost']);

    const maskedSnap = agentGet(state, pricingOnly, 'fabric_cost_snapshot', 'fcsnap-quote').data as any;
    expect(maskedSnap.note).toBeUndefined();
    expect(maskedSnap.input.supplierQuoteCny).toBeUndefined();
    expect(maskedSnap.result.quoteComparison).toBeUndefined();
    expect(maskedSnap.result.finalExFactoryPriceCny).toBe(100);
    expect(maskedSnap.result.costBreakdownMasked).toBe(true);
    expect(maskedSnap.result.rawMaterialCostCny).toBeUndefined();
    const maskedQuery = agentQuery(state, pricingOnly, { type: 'fabric_cost_snapshot' });
    expect(maskedQuery.results[0].summary.note).toBeUndefined();
    expect(agentQuery(state, pricingOnly, { type: 'fabric_cost_snapshot', q: '澳毛原料成本' }).results).toHaveLength(0);

    const supplierSnap = agentGet(state, pricingWithSuppliers, 'fabric_cost_snapshot', 'fcsnap-quote').data as any;
    expect(supplierSnap.note).toBeUndefined();
    expect(supplierSnap.input.supplierQuoteCny).toBe(120);
    expect(supplierSnap.result.quoteComparison).toMatchObject({ deviationAmount: 20, status: 'higher' });
    expect(supplierSnap.result.costBreakdownMasked).toBe(true);
    expect(supplierSnap.result.rawMaterialCostCny).toBeUndefined();
    expect(agentQuery(state, pricingWithSuppliers, { type: 'fabric_cost_snapshot' }).results[0].summary.note).toBeUndefined();

    const fullSnap = agentGet(state, pricingWithCost, 'fabric_cost_snapshot', 'fcsnap-quote').data as any;
    expect(fullSnap.note).toBe('合成染织厂报 120 元/米，澳毛原料成本 60 元/米');
    expect(fullSnap.input.supplierQuoteCny).toBe(120);
    expect(fullSnap.result.quoteComparison).toMatchObject({ deviationAmount: 20 });
    expect(fullSnap.result.rawMaterialCostCny).toBe(60);
    expect(agentQuery(state, pricingWithCost, { type: 'fabric_cost_snapshot' }).results[0].summary.note).toBe('合成染织厂报 120 元/米，澳毛原料成本 60 元/米');
  });

  it('Track C P1-4: supports offset pagination, high-priority read objects (pending_review/todo_task/workspace_member/company_settings_summary), and productionFacts merge', () => {
    const state = createMistState({ id: () => 'tc-read', now: '2026-12-20T00:00:00Z', actorName: 'owner' }, 'empty');
    state.settings = {
      ...state.settings,
      workspaceName: '测试公司',
      companyProfile: {
        legalName: '测试纺织有限公司',
        englishName: 'Test Textile Co., Ltd.',
        defaultCurrency: 'USD',
        taxId: '91310000TEST001',
        customsCode: '3100999999',
        bankName: 'Mock Commercial Bank',
        bankAccount: '6222 0011 2233 4455',
        swiftCode: 'MOCKCNBJXXX',
      } as any,
    };
    state.members = [
      { id: 'u-sales', name: '业务小陈', role: 'sales', email: 'private-sales@example.com' } as any,
      { id: 'u-mgr', name: '主管老周', role: 'manager', email: 'private-mgr@example.com' } as any,
    ];
    state.memberGroups = [{ userId: 'u-sales', groups: ['sales'] }, { userId: 'u-mgr', groups: ['manager'] }];

    const salesActor: TokenPayload = { ...actorWith(['orders:read', 'production:read']), userId: 'u-sales' };
    const mgrActor: TokenPayload = { ...actorWith(['orders:read', 'quotations:approve']), userId: 'u-mgr' };
    const otherActor: TokenPayload = { ...actorWith(['orders:read']), userId: 'u-other' };

    // 1. Empty overview still keeps coldStartHint (workspace_member & company_settings_summary excluded from empty overview)
    const emptyOverview = agentQuery(state, salesActor, {});
    expect(emptyOverview.total).toBe(0);
    expect((emptyOverview as any).coldStartHint).toBeTruthy();

    // 2. workspace_member returns safe summary without leaking email
    const membersRes = agentQuery(state, salesActor, { type: 'workspace_member' });
    expect(membersRes.total).toBe(2);
    expect(JSON.stringify(membersRes)).not.toContain('private-sales@example.com');
    const memberDetail = agentGet(state, salesActor, 'workspace_member', 'u-sales').data as any;
    expect(memberDetail).toEqual({ id: 'u-sales', userId: 'u-sales', name: '业务小陈', groups: ['sales'] });

    // 3. company_settings_summary masks bank account and never exposes taxId/swiftCode raw values
    const settingsDetail = agentGet(state, salesActor, 'company_settings_summary', 'company-settings').data as any;
    expect(settingsDetail.legalName).toBe('测试纺织有限公司');
    expect(settingsDetail.hasTaxId).toBe(true);
    expect(settingsDetail.bankAccountMasked).toBe('****4455');
    expect(JSON.stringify(settingsDetail)).not.toContain('6222');
    expect(JSON.stringify(settingsDetail)).not.toContain('MOCKCNBJXXX');
    expect(JSON.stringify(settingsDetail)).not.toContain('91310000TEST001');

    // 4. todo_task scopes personal/account-handover tasks to assigneeIds and strips raw permission field
    state.tasks = [
      { id: 'todo-own', kind: 'personal', title: '跟进客户确认', assigneeIds: ['u-sales'], status: 'open', permission: 'orders:write', due: '2026-12-25' } as any,
      { id: 'todo-other', kind: 'personal', title: '他人私有待办', assigneeIds: ['u-mgr'], status: 'open', permission: 'vouchers:write' } as any,
      { id: 'todo-open', kind: 'order', title: '公共待办', status: 'open' } as any,
    ];
    const salesTodos = agentQuery(state, salesActor, { type: 'todo_task' });
    expect(salesTodos.results.map(r => r.id).sort()).toEqual(['todo-open', 'todo-own']);
    expect(JSON.stringify(salesTodos)).not.toContain('orders:write');
    expect(() => agentGet(state, salesActor, 'todo_task', 'todo-other')).toThrow();

    // 5. pending_review scopes by reviewer/requester, strips requiredPermission, and tolerates malformed sibling domain
    state.market.quotations = [{
      id: 'qt-rev-1',
      code: 'QT-REV-1',
      customerId: 'c-1',
      currency: 'USD',
      season: 'AW26',
      validUntil: '2026-12-31',
      deliveryTerms: 'FOB',
      paymentTerms: 'T/T',
      status: 'Pending Approval',
      total: '5000',
      lines: [],
      deliveryEvidence: '',
      responseEvidence: '',
      requiresApproval: true,
      costingSnapshots: [],
      feedback: [],
      convertedOrderId: null,
      approval: {
        id: 'apr-1',
        requesterId: 'u-sales',
        reviewerId: 'u-mgr',
        reviewerIds: ['u-mgr'],
        status: 'pending',
        submittedAt: '2026-12-20T00:00:00Z',
        reason: '申请报价特批',
        details: [{ label: '报价总额', value: 'USD 5000' }],
        fileIds: [],
      },
      approvalHistory: [],
    } as any];
    // Inject a synthetic broken stockCount (missing approvals array) to verify per-source fault isolation
    state.fulfillment.stockCounts = [{ id: 'broken-sc' } as any];

    const mgrPending = agentQuery(state, mgrActor, { type: 'pending_review' });
    expect(mgrPending.total).toBe(1);
    const mgrItem = agentGet(state, mgrActor, 'pending_review', mgrPending.results[0].id).data as any;
    expect(mgrItem).toMatchObject({ canReview: true, myRole: 'reviewer', isPrimaryReviewer: true });
    expect(JSON.stringify(mgrItem)).not.toContain('quotations:approve');

    const salesPending = agentQuery(state, salesActor, { type: 'pending_review' });
    expect(salesPending.total).toBe(1);
    const salesItem = agentGet(state, salesActor, 'pending_review', salesPending.results[0].id).data as any;
    expect(salesItem).toMatchObject({ canReview: false, myRole: 'requester' });

    expect(agentQuery(state, otherActor, { type: 'pending_review' }).total).toBe(0);

    // 6. production merges productionFacts (hold status/reason/category + attachment IDs)
    state.productions = [{
      id: 'prod-1',
      orderId: 'o-1',
      code: 'PRD-001',
      style: 'ST-01',
      qty: 500,
      stage: 'sewing',
    } as any];
    state.fulfillment.productionFacts = [{
      productionId: 'prod-1',
      revision: 2,
      hold: {
        category: 'fabric',
        reason: '缸差待复核',
        heldAt: '2026-12-20T02:00:00Z',
        heldBy: '质检员',
        fileIds: ['file-prod-1'],
      },
    } as any];
    state.files = [{ id: 'file-prod-1', name: '缸差照片.jpg', mimeType: 'image/jpeg', size: 1024 } as any];
    const prodList = agentQuery(state, salesActor, { type: 'production' });
    expect(prodList.results[0].summary).toMatchObject({ onHold: true, holdCategory: 'fabric', holdReason: '缸差待复核' });
    const prodDetail = agentGet(state, salesActor, 'production', 'prod-1');
    expect((prodDetail as any).productionFact).toMatchObject({ onHold: true, hold: { category: 'fabric', reason: '缸差待复核' } });
    expect(prodDetail.attachments?.some(a => a.fileId === 'file-prod-1')).toBe(true);

    // 7. offset & nextOffset pagination
    state.orders = Array.from({ length: 5 }, (_, i) => ({
      id: `o-off-${i}`,
      code: `SO-OFF-${i}`,
      customer: 'Buyer',
      status: 'confirmed',
      createdAt: `2026-12-0${i + 1}T00:00:00Z`,
    })) as any;
    const p1 = agentQuery(state, salesActor, { type: 'order', limit: 2, offset: 0 });
    expect(p1.results).toHaveLength(2);
    expect(p1.offset).toBeUndefined();
    expect(p1.nextOffset).toBe(2);
    const p2 = agentQuery(state, salesActor, { type: 'order', limit: 2, offset: 2 });
    expect(p2.results).toHaveLength(2);
    expect(p2.offset).toBe(2);
    expect(p2.nextOffset).toBe(4);
    expect(p2.results[0].id).not.toBe(p1.results[0].id);
    const p3 = agentQuery(state, salesActor, { type: 'order', limit: 2, offset: 4 });
    expect(p3.results).toHaveLength(1);
    expect(p3.nextOffset).toBeUndefined();
    expect(() => agentQuery(state, salesActor, { type: 'order', offset: -1 })).toThrow(/offset/);
  });

  it('Red Team: redacts bank/SWIFT and margin floor in pending_review, enforces permissionCeiling, and allows virtual reads in collectTaskSources', () => {
    const state = createMistState({ id: () => 'id-rt', now: '2026-12-20T00:00:00Z', actorId: 'owner-1', actorName: 'Owner' }, 'empty');
    state.payables = {
      ...(state.payables ?? { bills: [], requests: [], plans: [], prepayments: [], prepaymentMoves: [] }),
      requests: [{
        id: 'pr-rt-1',
        code: 'PR-2026-009',
        supplierName: '示例工厂A',
        amountMinor: 120000,
        currency: 'USD',
        state: 'pending',
        submittedBy: 'fin-1',
        submittedAt: '2026-12-20T01:00:00Z',
        reviewerIds: ['mgr-1'],
        snapshot: {
          bankName: 'Test Bank',
          accountNumber: '6222021234567890123',
          swiftCode: 'TESTBICXXX',
        },
        approvals: [],
      }] as any,
    } as any;
    state.market.quotations = [{
      id: 'qt-rt-1',
      code: 'QT-2026-009',
      customerName: '示例客户B',
      currency: 'USD',
      state: 'pending',
      submittedBy: 'sales-1',
      submittedAt: '2026-12-20T01:00:00Z',
      reviewerIds: ['mgr-1'],
      approval: {
        status: 'pending',
        roundNumber: 1,
        submittedBy: 'sales-1',
        submittedAt: '2026-12-20T01:00:00Z',
        reviewerIds: ['mgr-1'],
        details: {
          适用最低毛利率: '18%',
          低于最低毛利率: '是',
          报价总额: '10000 USD',
        },
      },
      lines: [],
    }] as any;

    // 1. Restricted delegated owner (permissionCeiling excludes users:admin and *) must NOT see others' pending reviews as observer
    const restrictedOwner = {
      userId: 'owner-1',
      roles: ['owner'],
      permissions: ['*'],
      permissionCeiling: ['orders:read'],
    } as any;
    const ownerRes = agentQuery(state, restrictedOwner, { type: 'pending_review' });
    expect(ownerRes.results).toHaveLength(0);

    // 2. Reviewer without sensitive:profit must not receive raw bank account / SWIFT or margin floor details
    const reviewer = {
      userId: 'mgr-1',
      roles: ['sales_manager'],
      permissions: ['orders:read', 'quotations:read', 'quotations:approve', 'vouchers:read', 'payables:approve'],
    } as any;
    const reviewRes = agentQuery(state, reviewer, { type: 'pending_review' });
    const serialized = JSON.stringify(reviewRes);
    expect(serialized).not.toContain('6222021234567890123');
    expect(serialized).not.toContain('TESTBICXXX');
    expect(serialized).not.toContain('适用最低毛利率');
    expect(serialized).not.toContain('低于最低毛利率');

    // 3. External MCP / REST collectTaskSources must NOT throw 403 on virtual read types
    const refs = collectTaskSources({
      results: [
        { type: 'pending_review', id: 'rev-1', entityId: 'pr-rt-1' },
        { type: 'todo_task', id: 'todo-1' },
        { type: 'workspace_member', id: 'u-1' },
        { type: 'company_settings_summary', id: 'settings' },
      ],
    }, state, []);
    expect(Array.isArray(refs)).toBe(true);
  });

  it('W2-A: supports relation freeze & customer/supplier hold, redacted fabric cost catalog finish IDs, admin company_settings_summary ledgers, and query filters/sorting/limit-30', () => {
    const state = createMistState({ id: () => 'w2a-read', now: '2026-12-20T00:00:00Z', actorName: 'admin' }, 'empty');
    state.settings = {
      ...state.settings,
      workspaceName: '测试外贸公司',
      businessClock: { mode: 'manual', date: '2026-12-15' } as any,
      companyProfile: { legalName: '测试外贸有限公司', defaultCurrency: 'USD' } as any,
    };
    state.customers.push(
      { id: 'cus-frozen', code: 'CUS-F1', name: '冻结模拟客户', country: 'US', city: 'NY', industry: 'Apparel', owner: '业务甲', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2026-01-01' },
      { id: 'cus-normal', code: 'CUS-N1', name: '正常模拟客户', country: 'DE', city: 'Berlin', industry: 'Apparel', owner: '业务甲', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2026-01-01' },
    );
    state.market.suppliers.push(
      { id: 'sup-frozen', code: 'SUP-F1', name: '冻结模拟工厂', country: 'CN', city: 'Shaoxing', categories: '面料', status: 'Active', rating: 'A', leadTimeDays: 20, currency: 'CNY', paymentTerms: 'T/T', contacts: [], bankAccounts: [], notes: '' } as any,
    );
    state.market.relations.push(
      { id: 'rel-c1', name: '冻结模拟客户', category: 'Customer', customerId: 'cus-frozen', supplierId: '', country: 'US', address: '', aliases: [], status: 'active', hold: { reason: '逾期超90天暂停接单', at: '2026-12-10T08:00:00Z', actor: '风控主管' }, contacts: [] } as any,
      { id: 'rel-s1', name: '冻结模拟工厂', category: 'Supplier', customerId: '', supplierId: 'sup-frozen', country: 'CN', address: '', aliases: [], status: 'active', hold: { reason: '质检不合格暂停采购', at: '2026-12-11T09:00:00Z', actor: '质检主管' }, contacts: [] } as any,
    );
    state.platform.fabricCostStandards = [{
      id: 'fcs-cat', supplierId: 'sup-secret', supplierName: '保密染织厂', version: 3, active: true, effectiveFrom: '2026-05-01',
      orderTiers: [{ id: 't1', label: '标准', colorCondition: {}, minMeters: 300, processingAdjustment: 4, normalYieldFactor: 1.21 }],
      baseFeeMatrix: { primaryFiberThreshold: 55, primaryFiberKeys: ['wool'], yarnCountTiers: [{ yarnCount: 16, highTierFee: 40, blendTierFee: 30 }] },
      weightRules: { baseMinGsm: 300, baseMaxGsm: 500, heavyTiers: [] },
      selvedgeTextFee: 3.5,
      seriesAddons: [{ id: 'ser-1', name: '精纺系列', feePerMeter: 6 }],
      specialBlendAddons: [],
      finishAddons: [
        { id: 'fin-wash', name: '柔顺水洗', kind: 'fixed', feePerMeter: 5 },
        { id: 'fin-bond', name: '双面复合', kind: 'percent', percent: 12, requiresBackingMaterialPrice: true },
      ],
      updatedAt: '2026-12-01T00:00:00Z', updatedBy: '管理员',
    } as any];
    state.invoices.push(
      { id: 'inv-open-overdue', code: 'INV-1', customer: '冻结模拟客户', amount: 5000, currency: 'USD', due: '2026-12-01', status: 'Unpaid', financeStatus: 'confirmed', opening: { originalAmount: 5000, note: '期初', registeredAt: '2026-01-01', registeredBy: '财务' } } as any,
      { id: 'inv-open-future', code: 'INV-2', customer: '正常模拟客户', amount: 12000, currency: 'USD', due: '2026-12-28', status: 'Unpaid', financeStatus: 'confirmed' } as any,
      { id: 'inv-paid', code: 'INV-3', customer: '正常模拟客户', amount: 3000, currency: 'USD', due: '2026-11-15', status: 'Paid', open: 0, financeStatus: 'confirmed' } as any,
    );
    state.payables = {
      ...(state.payables ?? {}),
      bills: [
        { id: 'bill-open', code: 'AP-1', supplierId: 'sup-frozen', amount: 8000, currency: 'CNY', state: 'open', lines: [], opening: { originalAmount: 8000 } } as any,
        { id: 'bill-regular', code: 'AP-2', supplierId: 'sup-frozen', amount: 2000, currency: 'CNY', state: 'open', lines: [] } as any,
      ],
    } as any;
    state.email = {
      ...(state.email ?? {}),
      accounts: [{ id: 'acc-1', address: 'secret-box@example.com', password: 'super-secret-password' } as any],
    } as any;
    state.bankAccounts = [
      { id: 'bank-1', code: 'BA-1', name: '基本户', bankName: '模拟银行', accountNo: '6222999988887777', currency: 'USD', openingDate: '2026-01-01', openingBalance: 999999 } as any,
    ] as any;

    const fullActor = actorWith(['orders:read', 'relations:read', 'suppliers:read', 'invoices:read', 'vouchers:read', 'vouchers:write', 'emails:read', 'pricing:read']);

    // 1) relation object type & aliases + customer/supplier hold enrichment without mutating data
    const relByAlias = agentQuery(state, fullActor, { q: '客户冻结' });
    expect(relByAlias.results.map(r => r.id)).toContain('rel-c1');
    expect(relByAlias.results.find(r => r.id === 'rel-c1')?.summary).toMatchObject({
      frozen: true,
      holdReason: '逾期超90天暂停接单',
      hold: { frozen: true, reason: '逾期超90天暂停接单', at: '2026-12-10T08:00:00Z' },
    });
    expect(() => agentQuery(state, actorWith(['orders:read']), { type: 'relation' })).toThrow(/无权读取/);

    const custQuery = agentQuery(state, fullActor, { type: 'customer' });
    expect(custQuery.results.find(r => r.id === 'cus-frozen')?.summary.hold).toEqual({ frozen: true, reason: '逾期超90天暂停接单', at: '2026-12-10T08:00:00Z' });
    expect(custQuery.results.find(r => r.id === 'cus-normal')?.summary.hold).toEqual({ frozen: false });
    const custDetail = agentGet(state, fullActor, 'customer', 'cus-frozen');
    expect(custDetail.hold).toEqual({ frozen: true, reason: '逾期超90天暂停接单', at: '2026-12-10T08:00:00Z' });
    expect((custDetail.data as any).hold).toBeUndefined();

    const supDetail = agentGet(state, fullActor, 'supplier', 'sup-frozen');
    expect(supDetail.hold).toEqual({ frozen: true, reason: '质检不合格暂停采购', at: '2026-12-11T09:00:00Z' });

    // 2) Redacted fabric_cost_standard keeps series/finish IDs & names + requiresBackingMaterialPrice, strips all fees/percents
    const redactedStd = agentGet(state, fullActor, 'fabric_cost_standard', 'fcs-cat').data as any;
    expect(redactedStd.seriesAddons).toEqual([{ id: 'ser-1', name: '精纺系列' }]);
    expect(redactedStd.finishAddons).toEqual([
      { id: 'fin-wash', name: '柔顺水洗' },
      { id: 'fin-bond', name: '双面复合', requiresBackingMaterialPrice: true },
    ]);
    expect(JSON.stringify(redactedStd)).not.toMatch(/feePerMeter|percent|selvedgeTextFee|保密染织厂|1\.21|40/);

    // 3) Admin company_settings_summary exposes openingLedgerSummary + emailAccountCount + bankAccountCount without leaking credentials/balances/account numbers
    const settingsDetail = agentGet(state, fullActor, 'company_settings_summary', 'company-settings').data as any;
    expect(settingsDetail.openingLedgerSummary).toEqual({
      invoiceCount: 3,
      openingInvoiceCount: 1,
      payableBillCount: 2,
      openingPayableBillCount: 1,
    });
    expect(settingsDetail.emailAccountCount).toBe(1);
    expect(settingsDetail.bankAccountCount).toBe(1);
    expect(settingsDetail.hasBankAccount).toBe(true);
    const settingsDump = JSON.stringify(settingsDetail);
    expect(settingsDump).not.toContain('secret-box@example.com');
    expect(settingsDump).not.toContain('super-secret-password');
    expect(settingsDump).not.toContain('6222999988887777');
    expect(settingsDump).not.toContain('999999');

    // 4) Invoice filtering (onlyOpen, overdueOnly) & sorting (open desc, due asc)
    const openInvs = agentQuery(state, fullActor, { type: 'invoice', onlyOpen: true, sortBy: 'open', sortOrder: 'desc' });
    expect(openInvs.results.map(r => r.id)).toEqual(['inv-open-future', 'inv-open-overdue']);
    const overdueInvs = agentQuery(state, fullActor, { type: 'invoice', overdueOnly: true, sortBy: 'due' });
    expect(overdueInvs.results.map(r => r.id)).toEqual(['inv-open-overdue']);
  });

  it('W5-A P0-3 & P1-4: strips quotation profit/pricingTrialRefs without sensitive:profit, indexes production facts, and skips virtual aggregates in default agentRelated', () => {
    const state = createMistState({ id: () => 'id-w5', now: '2026-12-20T00:00:00Z', actorId: 'u-sales', actorName: '测试员' }, 'empty');
    const actorWithId = (permissions: string[], userId: string): TokenPayload => ({ ...actorWith(permissions), userId });
    state.orders = [{ id: 'ord-p1', code: 'SO-P1', customer: '合成客户', status: 'production', ownerId: 'u-sales' } as any];
    state.market = {
      ...(state.market ?? {}),
      pricingTrials: [
        { id: 'trial-1', code: 'TR-1', productName: '合成面料', profitMargin: 31.4, unitCost: 22.5, currency: 'USD' },
      ],
      quotations: [
        {
          id: 'qt-p03',
          code: 'QT-P03',
          customer: '合成客户',
          status: 'pending',
          ownerId: 'u-sales',
          lines: [{ id: 'l-1', sku: 'SKU-1', qty: 100, price: 35, cost: 22.5 }],
          approval: {
            status: 'pending',
            pendingReviewerIds: ['u-reviewer'],
            pricingTrialRefs: [{ trialId: 'trial-1', profitMargin: 31.4 }],
            details: [
              { label: '客户', value: '合成客户' },
              { label: '核算依据', value: '目标毛利率 31.4%，单件成本 22.50 CNY' },
              { label: '定价试算', value: 'TR-1 毛利率 31.4%' },
            ],
          },
          approvalHistory: [
            { at: '2026-12-20T00:00:00Z', status: 'pending', pricingTrialRefs: [{ trialId: 'trial-1', profitMargin: 31.4 }] },
          ],
          costingSnapshots: [
            {
              id: 'cs-1',
              input: { targetPercent: 31.4, currency: 'USD', strategyBasis: '成本 22.50 目标毛利率 31.4%' },
              result: { suggestedPrice: 35, marginPercent: 31.4, profitMargin: 31.4, markupPercent: 45.8 },
            },
          ],
        },
      ],
    } as any;
    state.productions = [
      { id: 'prod-done', orderId: 'ord-p1', code: 'PR-DONE', state: '生产中', qty: 100 },
      { id: 'prod-open', orderId: 'ord-p1', code: 'PR-OPEN', state: '生产中', qty: 100 },
    ] as any;
    state.fulfillment = {
      ...(state.fulfillment ?? {}),
      productionFacts: [
        { id: 'pf-1', productionId: 'prod-done', completion: { at: '2026-12-20T00:00:00Z', qty: 100 } },
        { id: 'pf-2', productionId: 'prod-open', hold: { at: '2026-12-20T00:00:00Z', reason: '待产前样确认' } },
      ],
    } as any;

    // 1) P0-3: reviewer with orders:read + quotations:read + quotations:approve + pricing:read (NO sensitive:profit) cannot see pricingTrialRefs, trial.profitMargin, 核算依据 margin, or costingSnapshots profit fields
    const noProfitReviewer = actorWithId(['orders:read', 'quotations:read', 'quotations:approve', 'pricing:read'], 'u-reviewer');
    const qtView = agentGet(state, noProfitReviewer, 'quotation', 'qt-p03').data as any;
    expect(qtView.approval.pricingTrialRefs).toBeUndefined();
    expect(qtView.approvalHistory[0].pricingTrialRefs).toBeUndefined();
    expect(JSON.stringify(qtView.approval.details)).not.toMatch(/31\.4|22\.50|定价试算/);
    expect(JSON.stringify(qtView.costingSnapshots)).not.toMatch(/31\.4|45\.8|targetPercent|marginPercent|profitMargin|markupPercent/);

    // pending_review flattened view must NOT leak trial profitMargin (31.4%)
    const reviewRes = agentQuery(state, noProfitReviewer, { type: 'pending_review' });
    expect(JSON.stringify(reviewRes)).not.toContain('31.4');

    // Actor WITH sensitive:profit retains profit fields
    const profitReviewer = actorWithId(['quotations:read', 'quotations:approve', 'pricing:read', 'sensitive:profit'], 'u-reviewer');
    const qtFull = agentGet(state, profitReviewer, 'quotation', 'qt-p03').data as any;
    expect(qtFull.approval.pricingTrialRefs).toHaveLength(1);
    expect(qtFull.costingSnapshots[0].result.marginPercent).toBe(31.4);

    // 2) P1-4: productionFactsByProductionId index accurately computes onHold/completed and onlyOpen
    const prodActor = actorWithId(['orders:read', 'production:read', 'quotations:read', 'quotations:approve', 'settings:system:read'], 'u-reviewer');
    const openProds = agentQuery(state, prodActor, { type: 'production', onlyOpen: true });
    expect(openProds.results.map(r => r.id)).toEqual(['prod-open']);
    expect(openProds.results[0].summary.onHold).toBe(true);
    expect(openProds.results[0].summary.completed).toBe(false);
    const allProds = agentQuery(state, prodActor, { type: 'production' });
    expect(allProds.results.find(r => r.id === 'prod-done')?.summary.completed).toBe(true);

    // 3) P1-4: agentRelated skips virtual aggregate types by default when relatedType is omitted
    const relatedDefault = agentRelated(state, prodActor, 'quotation', 'qt-p03');
    expect(relatedDefault.related.some(r => r.type === 'pending_review' || r.type === 'company_settings_summary')).toBe(false);
  });
});
