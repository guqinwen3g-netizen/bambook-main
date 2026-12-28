import { describe, expect, it, vi, afterEach } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState, type MistWorkspaceEnvelope } from '../shared/mistWorkspace';
import { applyDataScope, scopedTargetViolation } from '../shared/mistDataScopeCore';
import { getFulfillmentReviews, productionCompletionReversalBlocker, purchaseDeleteBlocker } from '../shared/mistFulfillment';
import { preparePurchaseDocumentSnapshot } from '../shared/mistPurchaseDocument';
import { relationBusiness } from '../shared/mistRelationBusiness';
import { mistApprovalAuthority } from './context';
import { runMistAssistant, type MistAssistantDependencies } from './assistant';
import type { TokenPayload } from '../auth/service';

afterEach(() => {
  vi.unstubAllEnvs();
});

function baseCtx(overrides?: Partial<MistContext>) {
  let seq = 0;
  return {
    id: () => `ag2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'u-buyer',
    actorName: 'Alice',
    members: [
      { id: 'u-buyer', name: 'Alice', active: true, groups: ['fabric', 'garment'] as Array<'fabric' | 'garment'> },
      { id: 'u-mgr', name: 'Bob', active: true, groups: ['fabric', 'garment'] as Array<'fabric' | 'garment'> },
      { id: 'u-gm', name: 'Carol', active: true, groups: ['fabric', 'garment'] as Array<'fabric' | 'garment'> },
    ],
    authority: {
      supplier: {
        'supplierCommitment.approvers.purchase.fabric': { version: 1, userIds: ['u-mgr', 'u-gm'] },
        'supplierCommitment.approvers.processing.fabric': { version: 1, userIds: ['u-mgr', 'u-gm'] },
      },
      orderReviewerIds: { fabric: ['u-mgr', 'u-gm'], garment: ['u-mgr', 'u-gm'] },
      claimReviewerId: 'u-gm',
      claimReviewerIds: ['u-gm'],
    },
    ...overrides,
  } as MistContext;
}

function createOrgFixture() {
  const ctx = baseCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.companyProfile = {
    legalName: 'Sample Textile Co., Ltd.',
    englishName: 'Sample Textile Co., Ltd.',
    address: 'Industrial Park 1',
    englishAddress: 'Industrial Park 1',
    phone: '0510-00000000',
    email: 'ops@sample.test',
    taxId: '91320000000000001X',
  };
  state.customers.push(
    { id: 'cust-1', name: 'North Buyer', code: 'C-01', country: 'SE', city: 'Stockholm', industry: 'Apparel', owner: 'Alice', ownerId: 'u-buyer', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
    { id: 'cust-foreign', name: 'South Buyer', code: 'C-02', country: 'DE', city: 'Berlin', industry: 'Apparel', owner: 'Dave', ownerId: 'u-other', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
  );
  state.market.suppliers.push(
    { id: 'sup-1', name: 'Mill Alpha', type: '面料厂', region: '江苏', contact: 'Chen', phone: '13800000001', email: 'alpha@mill.test', address: 'Zone A', terms: '月结30天', currency: 'CNY', leadDays: 20, rating: 5, status: 'active' } as any,
  );
  state.files.push({ id: 'po-file', name: 'po.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'test/po', createdAt: ctx.now });

  let cur = state;
  const run = (command: MistCommand, override?: Partial<MistContext>) => {
    const res = applyMistCommand(cur, command, { ...ctx, ...override });
    cur = res.state;
    return res.result;
  };
  const orderId = run({
    type: 'order.create',
    payload: {
      type: 'fabric',
      customerId: 'cust-1',
      season: 'AW26',
      currency: 'USD',
      due: '2026-12-10',
      ownerId: 'u-buyer',
      lines: [
        { name: 'Cotton Twill Black', style: 'TW-01', img: 'clay', qty: 1000, unit: '米', price: 4.5 },
        { name: 'Cotton Twill Navy', style: 'TW-02', img: 'clay', qty: 1200, unit: '米', price: 4.5 },
      ],
    },
  }).orderId!;
  run({
    type: 'order.governance.saveDraft',
    payload: {
      orderId,
      input: {
        kind: 'external', poNumber: 'CUST-PO-01', confirmationFileIds: ['po-file'],
        internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 0,
        preShipmentPercent: 0, paymentNote: '无定金', incoterm: 'FOB', deliveryPlace: '上海',
      },
    },
  });
  run({ type: 'order.governance.submit', payload: { orderId } });
  run({ type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '同意' } }, { actorId: 'u-mgr', actorName: 'Bob' });
  return { get state() { return cur; }, set state(next: MistState) { cur = next; }, ctx, orderId, run };
}

describe('Wave AG2 backend invariants', () => {
  it('AG2-01: inactiveRequesterId prevents actor self-exclusion and top-level GM deadlock across all approval domains', async () => {
    const companyId = 'co-ag2';
    const members = [
      { companyId, userId: 'u-mgr', status: 'active', isAdmin: false, company: { id: companyId, status: 'active' } },
      { companyId, userId: 'u-gm', status: 'active', isAdmin: true, company: { id: companyId, status: 'active' } },
    ];
    const mkRole = (roleId: string, code: string, scopes: string[], dept?: { id: string; parentId?: string | null; metadata?: any }) => ({
      roleId,
      departmentId: dept?.id ?? null,
      department: dept ? { ...dept, companyId, status: 'active' } : null,
      role: {
        id: roleId,
        companyId,
        code,
        permissions: scopes.map(scope => ({ permission: { scope } })),
      },
    });
    const fabDept = { id: 'dept-fab', parentId: 'dept-root', metadata: { businessAttributes: ['fabric_business'] } };
    const hqDept = { id: 'dept-hq', parentId: null, metadata: { businessAttributes: ['management'] } };
    const users = [
      {
        id: 'u-mgr', status: 'active', deletedAt: null, platformRole: null,
        primaryDeptId: 'dept-fab',
        primaryDepartment: { ...fabDept, companyId, status: 'active' },
        roles: [mkRole(`role_biz_mgr@${companyId}`, 'role_biz_mgr', ['orders:write', 'procurement:approve', 'risk:write', 'quotations:approve'], fabDept)],
      },
      {
        id: 'u-gm', status: 'active', deletedAt: null, platformRole: null,
        primaryDeptId: 'dept-hq',
        primaryDepartment: { ...hqDept, companyId, status: 'active' },
        roles: [mkRole(`role-super-admin@${companyId}`, 'role-super-admin', ['orders:write', 'procurement:approve', 'aftersales:approve', 'risk:write', 'quotations:approve'], hqDept)],
      },
    ];
    const db: any = {
      companyMember: {
        findMany: async () => members,
        findFirst: async ({ where }: any) => members.find(m => m.userId === where.userId && m.companyId === where.companyId) ?? null,
      },
      userAccount: {
        findMany: async ({ where }: any) => (where?.id?.in ? users.filter(u => where.id.in.includes(u.id)) : []),
        findFirst: async ({ where }: any) => users.find(u => u.id === where.id) ?? null,
      },
      userPermissionOverrides: { findMany: async () => [] },
      department: { findMany: async () => [] },
      systemConfig: { findUnique: async () => null },
      orderApprovalAuthority: { findMany: async () => [] },
    };
    const gmActor = {
      userId: 'u-gm', companyId, roles: ['owner'], departmentIds: ['dept-hq'],
      globalBusinessScope: true, permissions: ['orders:write', 'procurement:approve', 'aftersales:approve', 'risk:write', 'quotations:approve'],
      authorizationLoaded: true,
    } as unknown as TokenPayload;
    const mgrActor = {
      userId: 'u-mgr', companyId, roles: [], departmentIds: ['dept-fab'],
      businessAttributes: ['fabric_business'], permissions: ['orders:write', 'procurement:approve', 'risk:write', 'quotations:approve'],
      authorizationLoaded: true,
    } as unknown as TokenPayload;
    const eligible = ['u-left', 'u-mgr', 'u-gm'];

    for (const actor of [gmActor, mgrActor]) {
      const orderAuth = await mistApprovalAuthority(db, actor, 'order.governance.decide', eligible, { orderMain: false, inactiveRequesterId: 'u-left' });
      expect(orderAuth.orderReviewerIds?.fabric).toEqual(expect.arrayContaining(['u-mgr', 'u-gm']));
      expect(orderAuth.orderReviewerIds?.fabric).not.toContain('u-left');

      const procAuth = await mistApprovalAuthority(db, actor, 'fulfillment.procurement.decide', eligible, { inactiveRequesterId: 'u-left' });
      expect(procAuth.supplier['supplierCommitment.approvers.purchase.fabric'].userIds).toEqual(expect.arrayContaining(['u-mgr', 'u-gm']));
      expect(procAuth.supplier['supplierCommitment.approvers.purchase.fabric'].userIds).not.toContain('u-left');

      const claimAuth = await mistApprovalAuthority(db, actor, 'platform.claim.decide', eligible, { inactiveRequesterId: 'u-left' });
      expect(claimAuth.claimReviewerIds).toContain('u-gm');
      expect(claimAuth.claimReviewerIds).not.toContain('u-left');

      const riskAuth = await mistApprovalAuthority(db, actor, 'platform.risk.decide', eligible, { inactiveRequesterId: 'u-left' });
      expect(riskAuth.riskReviewerIds).toEqual(expect.arrayContaining(['u-mgr', 'u-gm']));

      const quoteAuth = await mistApprovalAuthority(db, actor, 'market.quotation.decide', eligible, { inactiveRequesterId: 'u-left' });
      expect(quoteAuth.businessReviewerIds).toEqual(expect.arrayContaining(['u-mgr', 'u-gm']));

      const intakeAuth = await mistApprovalAuthority(db, actor, 'fulfillment.production.intake.decide', eligible, { inactiveRequesterId: 'u-left' });
      expect(intakeAuth.orderReviewerIds?.fabric).toEqual(expect.arrayContaining(['u-mgr', 'u-gm']));

      const qcAuth = await mistApprovalAuthority(db, actor, 'fulfillment.qc.concession.decide', eligible, { inactiveRequesterId: 'u-left' });
      expect(qcAuth.orderReviewerIds?.fabric).toEqual(expect.arrayContaining(['u-mgr', 'u-gm']));

      const stockAuth = await mistApprovalAuthority(db, actor, 'fulfillment.stock.count.decide', eligible, { inactiveRequesterId: 'u-left' });
      expect(stockAuth.orderReviewerIds?.fabric).toEqual(expect.arrayContaining(['u-mgr', 'u-gm']));
    }
  });

  it('AG2-02: unapproved draft order, quotation, and standalone dev cannot unlock foreign customer risks or statements', () => {
    const f = createOrgFixture();
    const s = f.state;
    // Foreign customer risk & statement
    s.platform.risks.push({
      id: 'risk-foreign', code: 'RSK-F-01', title: 'Foreign Credit Risk', level: 'high', state: 'Open',
      source: { kind: 'customer', id: 'cust-foreign' }, summary: 'overdue', ownerId: 'u-other', owner: 'Dave',
      createdAt: f.ctx.now, updatedAt: f.ctx.now, escalations: [], history: [],
    } as any);
    s.customerStatements = [{
      id: 'stmt-foreign', customerId: 'cust-foreign', statementNo: 'ST-01', asOf: '2026-10-15',
      snapshot: { sections: [{ currency: 'USD', lines: [], unapplied: [] }] },
    } as any];

    // Restricted actor creates unapproved draft order, unapproved draft quote, and standalone dev against cust-foreign
    s.orders.push({
      id: 'ord-draft-foreign', code: 'SO-DRAFT', type: 'fabric', customerId: 'cust-foreign', customer: 'South Buyer',
      season: 'AW26', lines: 0, qty: 0, amount: 0, currency: 'USD', due: '2026-12-01', progress: 0, state: '待生产',
      tone: 'neutral', owner: 'Alice', ownerId: 'u-buyer', img: 'clay', checklist: [], handoffAt: null,
      createdAt: f.ctx.now, updatedAt: f.ctx.now,
      governance: { status: 'draft', contract: { kind: 'external' }, rounds: [] } as any,
    });
    s.market.quotations.push({
      id: 'quo-draft-foreign', code: 'QT-DRAFT', customerId: 'cust-foreign', customer: 'South Buyer',
      status: 'Draft', approval: { status: 'draft' }, ownerId: 'u-buyer', lines: [],
    } as any);
    s.devs.push({
      id: 'dev-standalone-foreign', code: 'DEV-DRAFT', name: 'Draft Dev', style: 'D-1', owner: 'Alice', ownerId: 'u-buyer',
      customerId: 'cust-foreign', customer: 'South Buyer', due: '2026-11-01', dueRel: '', stage: 0, state: '进行中',
      tone: 'neutral', ver: 'V1', fac: 0, img: 'clay', factory: '', sample: '', fabric: '', goal: '',
      currentVersionId: null, versionIds: [], values: {} as any, fileIds: [], createdAt: f.ctx.now, updatedAt: f.ctx.now,
    });

    const scope = { all: false, userIds: ['u-buyer'], teamIds: [], actorId: 'u-buyer' };
    const projected = applyDataScope(s, scope, 'u-buyer');
    expect(projected.platform.risks.map(r => r.id)).not.toContain('risk-foreign');
    expect((projected.customerStatements || []).map(st => st.id)).not.toContain('stmt-foreign');

    // Once an order is approved, foreign customer risk becomes readable
    s.orders.find(o => o.id === 'ord-draft-foreign')!.governance!.status = 'approved';
    const projectedAfterApprove = applyDataScope(s, scope, 'u-buyer');
    expect(projectedAfterApprove.platform.risks.map(r => r.id)).toContain('risk-foreign');
  });

  it('AG2-03: scopedTargetViolation rejects out-of-scope lc.*, fulfillment.shipments.*, funding.*, and finance.reconcile pre-execution', () => {
    const f = createOrgFixture();
    const s = f.state;
    s.orders.push({
      id: 'ord-foreign', code: 'SO-FOREIGN', type: 'fabric', customerId: 'cust-foreign', customer: 'South Buyer',
      season: 'AW26', lines: 0, qty: 0, amount: 0, currency: 'USD', due: '2026-12-01', progress: 0, state: '待生产',
      tone: 'neutral', owner: 'Dave', ownerId: 'u-other', img: 'clay', checklist: [], handoffAt: null,
      createdAt: f.ctx.now, updatedAt: f.ctx.now,
    });
    s.letterOfCredits = [
      { id: 'lc-own', code: 'LC-1', lcNo: 'L1', customerId: 'cust-1', customer: 'North Buyer', orderIds: [f.orderId], currency: 'USD', amount: 1000, amendments: [], presentations: [] } as any,
      { id: 'lc-foreign', code: 'LC-2', lcNo: 'L2', customerId: 'cust-foreign', customer: 'South Buyer', orderIds: ['ord-foreign'], currency: 'USD', amount: 1000, amendments: [], presentations: [] } as any,
      { id: 'lc-mixed', code: 'LC-3', lcNo: 'L3', customerId: 'cust-1', customer: 'North Buyer', orderIds: [f.orderId, 'ord-foreign'], currency: 'USD', amount: 1000, amendments: [], presentations: [] } as any,
    ];
    s.fulfillment.shipments.push(
      { id: 'shp-own', code: 'SH-1', lines: [{ orderId: f.orderId, lineId: s.orderLines[0].id, quantity: 10 }] } as any,
      { id: 'shp-foreign', code: 'SH-2', lines: [{ orderId: 'ord-foreign', lineId: 'l-f', quantity: 10 }] } as any,
      { id: 'shp-mixed', code: 'SH-3', lines: [{ orderId: f.orderId, lineId: s.orderLines[0].id, quantity: 10 }, { orderId: 'ord-foreign', lineId: 'l-f', quantity: 10 }] } as any,
    );
    s.invoices.push(
      { id: 'inv-own', code: 'CI-OWN', orderId: f.orderId, order: 'SO-1', customer: 'North Buyer', due: '2026-12-01', amount: 100, open: 100, currency: 'USD' } as any,
      { id: 'inv-foreign', code: 'CI-FOREIGN', orderId: 'ord-foreign', order: 'SO-FOREIGN', customer: 'South Buyer', due: '2026-12-01', amount: 100, open: 100, currency: 'USD' } as any,
    );
    s.receipts.push(
      { id: 'rec-foreign', code: 'BR-F', date: '2026-10-15', payer: 'South Buyer', amount: 500, remaining: 500, currency: 'USD', ref: 'R1', state: 'unmatched' } as any,
      { id: 'rec-partial', code: 'BR-P', date: '2026-10-15', payer: 'North Buyer', amount: 500, remaining: 200, currency: 'USD', ref: 'R2', state: 'partial' } as any,
    );
    s.orderFunding = {
      assignments: [
        { id: 'fund-own', receiptId: 'rec-partial', customerId: 'cust-1', orderId: f.orderId, amount: 300, currency: 'USD', note: 'dep', state: 'active', createdAt: f.ctx.now, updatedAt: f.ctx.now, actor: 'Alice', history: [] },
        { id: 'fund-foreign', receiptId: 'rec-foreign', customerId: 'cust-foreign', orderId: 'ord-foreign', amount: 100, currency: 'USD', note: 'dep', state: 'active', createdAt: f.ctx.now, updatedAt: f.ctx.now, actor: 'Dave', history: [] },
      ],
    };

    const scope = { all: false, userIds: ['u-buyer'], teamIds: [], actorId: 'u-buyer' };
    // LC violations & legitimate pass
    expect(scopedTargetViolation(s, scope, { type: 'lc.save', payload: { input: { orderIds: [f.orderId, 'ord-foreign'] } } })).toMatchObject({ path: 'orders', id: 'ord-foreign' });
    expect(scopedTargetViolation(s, scope, { type: 'lc.amend', payload: { id: 'lc-foreign' } })).toMatchObject({ path: 'letterOfCredits', id: 'lc-foreign' });
    expect(scopedTargetViolation(s, scope, { type: 'lc.amend', payload: { id: 'lc-mixed' } })).toMatchObject({ path: 'letterOfCredits', id: 'lc-mixed' });
    expect(scopedTargetViolation(s, scope, { type: 'lc.present', payload: { id: 'lc-own', shipmentId: 'shp-mixed' } })).toMatchObject({ path: 'fulfillment.shipments', id: 'shp-mixed' });
    expect(scopedTargetViolation(s, scope, { type: 'lc.receipt.link', payload: { id: 'lc-own', receiptId: 'rec-foreign' } })).toMatchObject({ path: 'receipts', id: 'rec-foreign' });
    expect(scopedTargetViolation(s, scope, { type: 'lc.amend', payload: { id: 'lc-own' } })).toBeNull();

    // Shipments violations & legitimate pass
    expect(scopedTargetViolation(s, scope, { type: 'fulfillment.shipments.sourceTerms', payload: { orderId: 'ord-foreign' } })).toMatchObject({ path: 'orders', id: 'ord-foreign' });
    expect(scopedTargetViolation(s, scope, { type: 'fulfillment.shipments.save', payload: { lines: [{ orderId: 'ord-foreign' }] } })).toMatchObject({ path: 'orders', id: 'ord-foreign' });
    expect(scopedTargetViolation(s, scope, { type: 'fulfillment.shipments.depart', payload: { id: 'shp-mixed' } })).toMatchObject({ path: 'fulfillment.shipments', id: 'shp-mixed' });
    expect(scopedTargetViolation(s, scope, { type: 'fulfillment.shipments.accept', payload: { id: 'shp-foreign' } })).toMatchObject({ path: 'fulfillment.shipments', id: 'shp-foreign' });
    expect(scopedTargetViolation(s, scope, { type: 'fulfillment.shipments.accept', payload: { id: 'shp-own' } })).toBeNull();

    // Funding violations & legitimate pass
    expect(scopedTargetViolation(s, scope, { type: 'funding.assign', payload: { receiptId: 'rec-foreign', customerId: 'cust-foreign', orderId: 'ord-foreign', amount: 100 } })).toMatchObject({ path: 'orders', id: 'ord-foreign' });
    expect(scopedTargetViolation(s, scope, { type: 'funding.assign', payload: { receiptId: 'rec-partial', customerId: 'cust-1', orderId: null, amount: 100 } })).toMatchObject({ path: 'orderFunding.assignments' });
    expect(scopedTargetViolation(s, scope, { type: 'funding.assign', payload: { receiptId: 'rec-partial', customerId: 'cust-1', orderId: f.orderId, amount: 100 } })).toMatchObject({ path: 'receipts', id: 'rec-partial' });
    expect(scopedTargetViolation(s, scope, { type: 'funding.release', payload: { id: 'fund-foreign' } })).toMatchObject({ path: 'orderFunding.assignments', id: 'fund-foreign' });
    expect(scopedTargetViolation(s, scope, { type: 'funding.release', payload: { id: 'fund-own' } })).toBeNull();

    // Finance reconcile violations (including by code)
    expect(scopedTargetViolation(s, scope, { type: 'finance.reconcile', payload: { receiptId: 'rec-foreign', invoiceId: 'inv-own' } })).toMatchObject({ path: 'receipts', id: 'rec-foreign' });
    expect(scopedTargetViolation(s, scope, { type: 'finance.reconcile', payload: { receiptId: 'rec-partial', invoiceId: 'CI-FOREIGN' } })).toMatchObject({ path: 'receipts', id: 'rec-partial' });
    expect(scopedTargetViolation(s, scope, { type: 'finance.acceptSuggestions', payload: { receiptIds: ['rec-foreign'] } })).toMatchObject({ path: 'receipts', id: 'rec-foreign' });
  });

  it('AG2-04: runMistAssistant enforces prefix module scope BEFORE lookupFactById to eliminate 403-vs-404 oracle', async () => {
    const f = createOrgFixture();
    f.state.bankAccounts = [{ id: 'bank-secret', code: 'BA-01', name: 'Main USD', bank: 'Bank A', accountNo: '0001', currency: 'USD', active: true } as any];
    const workspace: MistWorkspaceEnvelope = { id: 'ws-ag2', ownerId: 'u-limited', name: 'Sample Co', revision: 1, state: f.state };
    const limitedActor = { userId: 'u-limited', roles: [], permissions: ['ai:chat'], authorizationLoaded: true, departmentIds: [] } as unknown as TokenPayload;
    const deps: MistAssistantDependencies = {
      providers: () => [{ id: 'p1', baseUrl: 'https://model.invalid/v1', apiKey: 'test-key', model: 'm1' }],
      complete: vi.fn(async () => 'ok'),
    };

    // Without vouchers:write or orders:read, BOTH existing and non-existent IDs return identical 403 FORBIDDEN
    await expect(runMistAssistant({ workspace, actor: limitedActor, body: { message: 'probe', sourceIds: ['bankAccounts:bank-secret'] } }, deps)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(runMistAssistant({ workspace, actor: limitedActor, body: { message: 'probe', sourceIds: ['bankAccounts:does-not-exist'] } }, deps)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(runMistAssistant({ workspace, actor: limitedActor, body: { message: 'probe', sourceIds: ['orders:does-not-exist'] } }, deps)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // With orders:read, non-existent order ID still returns 404 SOURCE_NOT_FOUND
    const orderReader = { ...limitedActor, permissions: ['ai:chat', 'orders:read'] } as unknown as TokenPayload;
    await expect(runMistAssistant({ workspace, actor: orderReader, body: { message: 'probe', sourceIds: ['orders:does-not-exist'] } }, deps)).rejects.toMatchObject({ status: 404, code: 'SOURCE_NOT_FOUND' });
  });

  it('AG2-05: consolidated batch PO enforces identical header terms across save, submit, review, and deterministic PDF snapshot', () => {
    const f = createOrgFixture();
    const lines = f.state.orderLines;
    const saved = f.run({
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'finished', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY',
        due: '2026-11-30', terms: '月结30天', destination: '南通仓', note: '按色卡对色', fileIds: [],
        items: lines.map(line => ({ orderId: f.orderId, lineId: line.id, description: line.name, quantity: line.qty, unit: line.unit, price: 20 })),
      },
    });
    const [p1, p2] = f.state.fulfillment.purchases;

    // Single-member save cannot diverge terms, due, or destination
    expect(() => f.run({ type: 'fulfillment.procurement.save', payload: { ...p2, terms: '100% 预付' } })).toThrow('付款条件、交付地点、交期与来料检验要求');
    expect(() => f.run({ type: 'fulfillment.procurement.save', payload: { ...p2, due: '2026-12-20' } })).toThrow('付款条件、交付地点、交期与来料检验要求');
    expect(() => f.run({ type: 'fulfillment.procurement.save', payload: { ...p2, destination: '其他仓' } })).toThrow('付款条件、交付地点、交期与来料检验要求');

    // Legacy/mutated divergent header is rejected on submit
    p2.terms = '100% 预付';
    expect(() => f.run({ type: 'fulfillment.procurement.submit', payload: { id: p1.id } })).toThrow('付款条件、交付地点、交期与来料检验要求');
    p2.terms = p1.terms;

    // Consistent submit -> approve -> PDF snapshot anchored identically whether invoked with p1 or p2
    f.run({ type: 'fulfillment.procurement.submit', payload: { id: saved.id as string } });
    f.run({ type: 'fulfillment.procurement.decide', payload: { id: saved.id as string, decision: 'approved', note: '通过' } }, { actorId: 'u-mgr', actorName: 'Bob' });
    const snapFromFirst = preparePurchaseDocumentSnapshot(f.state, { id: p1.id }, f.ctx);
    const snapFromSecond = preparePurchaseDocumentSnapshot(f.state, { id: p2.id }, f.ctx);
    expect(snapFromFirst.contract).toEqual(snapFromSecond.contract);
    expect(snapFromFirst.code).toBe(snapFromSecond.code);

    // If a legacy approved snapshot has divergent header, preparePurchaseDocumentSnapshot fails closed & review shows diff
    const approvedP2 = f.state.fulfillment.purchases.find(p => p.id === p2.id)!;
    approvedP2.revisionHistory!.at(-1)!.snapshot.due = '2026-12-25';
    expect(() => preparePurchaseDocumentSnapshot(f.state, { id: p1.id }, f.ctx)).toThrow('付款条件、交付地点、交期或来料检验要求不一致');
    const review = getFulfillmentReviews(f.state).find(t => t.kind === 'procurement')!;
    expect(review.details.some(d => d.label === '明细 2' && d.value.includes('交期 2026-12-25'))).toBe(true);
  });

  it('AG2-06: non-draft customs declaration locks export CI receivable rejection and issued CI/PL voiding', () => {
    const f = createOrgFixture();
    const s = f.state;
    s.fulfillment.shipments.push({
      id: 'shp-exp', code: 'SH-EXP-01', customerId: 'cust-1', customer: 'North Buyer', domain: 'fabric',
      consignee: 'North Buyer', mode: 'sea', portOfLoading: 'Shanghai', portOfDischarge: 'Gothenburg',
      incoterm: 'FOB', plannedDate: '2026-11-20', booking: '', note: '', fileIds: [], state: 'preparing',
      requestedBy: 'Alice', requesterId: 'u-buyer', createdAt: f.ctx.now,
      lines: [{ orderId: f.orderId, lineId: s.orderLines[0].id, quantity: 100 }],
    });
    s.invoices.push({
      id: 'inv-ci-1', code: 'CI-EXP-01', orderId: f.orderId, order: 'SO-1', customer: 'North Buyer',
      due: '2026-12-20', amount: 450, open: 450, currency: 'USD', financeStatus: 'pending',
    } as any);
    s.fulfillment.documents.push(
      { id: 'doc-ci-1', shipmentId: 'shp-exp', orderId: f.orderId, type: 'CI', status: 'issued', invoiceId: 'inv-ci-1', fileIds: [], issuedAt: f.ctx.now } as any,
      { id: 'doc-pl-1', shipmentId: 'shp-exp', orderId: f.orderId, type: 'PL', status: 'issued', fileIds: [], issuedAt: f.ctx.now } as any,
    );
    s.fulfillment.customs.push({ id: 'cus-1', shipmentId: 'shp-exp', status: 'declared', declarationNo: 'DEC-01' } as any);

    expect(() => f.run({ type: 'finance.receivable.reject', payload: { invoiceId: 'inv-ci-1', reason: '金额有误' } })).toThrow('非草稿报关记录');
    expect(() => f.run({ type: 'fulfillment.documents.void', payload: { id: 'doc-ci-1', reason: '重做CI' } })).toThrow('非草稿报关记录');
    expect(() => f.run({ type: 'fulfillment.documents.void', payload: { id: 'doc-pl-1', reason: '重做PL' } })).toThrow('非草稿报关记录');

    // Draft customs does NOT block voiding PL or rejecting CI
    s.fulfillment.customs[0].status = 'draft';
    expect(() => f.run({ type: 'fulfillment.documents.void', payload: { id: 'doc-pl-1', reason: '草稿阶段重做PL' } })).not.toThrow();
    expect(() => f.run({ type: 'finance.receivable.reject', payload: { invoiceId: 'inv-ci-1', reason: '草稿阶段退回CI' } })).not.toThrow();
  });

  it('AG2-07: domestic shipment with an active domestic_vat invoice cannot be returned to sales until the invoice is voided or rejected', () => {
    const f = createOrgFixture();
    const s = f.state;
    s.fulfillment.shipments.push({
      id: 'shp-dom', code: 'SH-DOM-01', customerId: 'cust-1', customer: 'North Buyer', domain: 'fabric',
      tradeScope: 'domestic', consignee: 'Domestic Warehouse', mode: 'truck', portOfLoading: '上海', portOfDischarge: '杭州',
      incoterm: 'EXW', plannedDate: '2026-11-20', booking: '', note: '', fileIds: [], state: 'preparing',
      handoff: { at: f.ctx.now, actor: 'Alice', note: '交接' },
      requestedBy: 'Alice', requesterId: 'u-buyer', createdAt: f.ctx.now,
      lines: [{ orderId: f.orderId, lineId: s.orderLines[0].id, quantity: 100 }],
    } as any);
    s.invoices.push({
      id: 'inv-dom-1', code: 'VAT-01', orderId: f.orderId, domesticShipmentId: 'shp-dom', invoiceKind: 'domestic_vat',
      customer: 'North Buyer', due: '2026-12-20', amount: 450, open: 450, currency: 'CNY', financeStatus: 'confirmed',
    } as any);

    expect(() => f.run({ type: 'fulfillment.shipments.return', payload: { id: 'shp-dom', reason: '改数量' } })).toThrow('有效国内含税发票');

    s.invoices[0].voidedAt = f.ctx.now;
    expect(() => f.run({ type: 'fulfillment.shipments.return', payload: { id: 'shp-dom', reason: '发票已作废后退回' } })).not.toThrow();
  });

  it('AG2-08: production completion reversal blocks on planned shippingPlans or consumed stock, and re-locks untouched processing return stock', () => {
    const f = createOrgFixture();
    const s = f.state;
    const poId = 'po-proc-1', branchId = 'prod-proc-1';
    s.fulfillment.purchases.push({
      id: poId, code: 'CG-F-001', orderId: f.orderId, lineId: s.orderLines[0].id, kind: 'processing', domain: 'fabric',
      supplierId: 'sup-1', supplier: 'Mill Alpha', description: '染整加工', quantity: 200, unit: '米', price: 8, currency: 'CNY',
      due: '2026-11-15', terms: '月结30天', destination: '上海仓', note: '', fileIds: [], state: 'approved',
      requesterId: 'u-buyer', createdBy: 'Alice', createdAt: f.ctx.now, reviewerIds: ['u-mgr'], configVersions: {}, received: 200,
    });
    s.productions.push({
      id: branchId, code: 'FUL-PROC-1', orderId: f.orderId, lineId: s.orderLines[0].id, sourcePurchaseId: poId,
      name: '染整', factory: 'Mill Alpha', qty: 200, unit: '米', pct: 100, col: 'done', due: '2026-11-15', closed: false,
    } as any);
    s.fulfillment.productionFacts.push({
      productionId: branchId, sizes: [], revision: 1,
      completion: { id: 'cmp-1', quantity: 200, sizeQuantities: [], date: '2026-10-15', at: f.ctx.now, actor: 'Alice', evidence: '完工', fileIds: [] },
    });
    s.fulfillment.stock.push({
      id: 'stk-proc-1', purchaseId: poId, receiptId: 'rcpt-1', orderId: f.orderId, lineId: s.orderLines[0].id,
      name: '染整成品', unit: '米', quantity: 200, available: 200, locked: 0, location: '上海仓 A1',
      positions: [{ location: '上海仓 A1', available: 200 }], owner: '公司', createdAt: f.ctx.now,
    });
    s.fulfillment.stockMovements.push(
      { id: 'mv-1', stockId: 'stk-proc-1', kind: 'receive', quantity: 200, location: '上海仓 A1', person: 'Mill Alpha', note: '入库', at: f.ctx.now, actor: 'Alice' },
      { id: 'mv-2', stockId: 'stk-proc-1', kind: 'unlock', quantity: 200, location: '上海仓 A1', person: 'Alice', note: '终期QC通过放行', at: f.ctx.now, actor: 'Alice' },
    );

    // 1) Planned shipping plan blocks reversal
    s.fulfillment.shippingPlans = [{
      id: 'sp-1', code: 'SP-01', state: 'planned', customerId: 'cust-1',
      lines: [{ orderId: f.orderId, lineId: s.orderLines[0].id, productionId: branchId, quantity: 100 }],
    } as any];
    expect(productionCompletionReversalBlocker(s, branchId)).toContain('SP-01');
    s.fulfillment.shippingPlans[0].state = 'cancelled';

    // 2) Active stock reservation blocks reversal
    s.fulfillment.stock[0].reservations = [{ id: 'res-1', quantity: 50, orderId: f.orderId, at: f.ctx.now, actor: 'Alice' } as any];
    expect(productionCompletionReversalBlocker(s, branchId)).toContain('预留');
    s.fulfillment.stock[0].reservations = [];

    // 3) Downstream stock issue blocks reversal
    s.fulfillment.stockMovements.push({ id: 'mv-3', stockId: 'stk-proc-1', kind: 'issue', quantity: 10, location: '上海仓 A1', person: 'Warehouse', note: '出库', at: f.ctx.now, actor: 'Alice' });
    expect(productionCompletionReversalBlocker(s, branchId)).toContain('出库或后续流转');
    s.fulfillment.stockMovements.pop();

    // 4) Untouched processing stock reverses cleanly and re-locks pendingBranchQc
    expect(productionCompletionReversalBlocker(s, branchId)).toBeNull();
    f.run({ type: 'fulfillment.production.complete.reverse', payload: { productionId: branchId, reason: '误登记完工' } });
    const stockAfter = f.state.fulfillment.stock[0];
    expect(stockAfter.pendingBranchQc).toBe(true);
    expect(stockAfter.available).toBe(0);
    expect(stockAfter.locked).toBe(200);
    expect(f.state.fulfillment.stockMovements.at(-1)).toMatchObject({ stockId: 'stk-proc-1', kind: 'lock', quantity: 200 });
  });

  it('AG2-09: purchaseDeleteBlocker guards RFQ awards, warehouseTransfers, signatures, shippingPlans, QC dispositions, and preserves referenced samples', () => {
    const f = createOrgFixture();
    const s = f.state;
    const po: any = {
      id: 'po-del-1', code: 'CG-DEL-1', orderId: f.orderId, lineId: s.orderLines[0].id, kind: 'finished', domain: 'fabric',
      supplierId: 'sup-1', supplier: 'Mill Alpha', description: '面料', quantity: 100, unit: '米', price: 10, currency: 'CNY',
      due: '2026-11-15', terms: '月结', destination: '上海仓', note: '', fileIds: [], state: 'cancelled',
      requesterId: 'u-buyer', createdBy: 'Alice', createdAt: f.ctx.now, reviewerIds: [], configVersions: {}, received: 0,
      amendments: [{ id: 'amd-1' }],
    };
    s.fulfillment.purchases.push(po);
    const branchId = 'prod-del-1';
    s.productions.push({ id: branchId, code: 'FUL-DEL-1', orderId: f.orderId, lineId: s.orderLines[0].id, sourcePurchaseId: po.id, name: 'x', factory: 'Mill Alpha', qty: 100, unit: '米', pct: 0, col: 'cut', due: '2026-11-15' } as any);

    // RFQ award blocker
    s.rfqs = [{ id: 'rfq-1', award: { purchaseId: po.id } } as any];
    expect(purchaseDeleteBlocker(s, po)).toContain('比价定标');
    s.rfqs = [];

    // warehouseTransfers blocker
    po.warehouseTransfers = [{ id: 'wt-1' }];
    expect(purchaseDeleteBlocker(s, po)).toContain('发往仓库');
    po.warehouseTransfers = [];

    // decisionSignatures blocker (amendment & purchase)
    s.decisionSignatures = [{ id: 'sig-1', entityId: 'amd-1', commandType: 'fulfillment.procurement.amend.decide', fileId: 'f1', actorId: 'u-mgr', actor: 'Bob', at: f.ctx.now, requestId: 'r1' }];
    expect(purchaseDeleteBlocker(s, po)).toContain('审批签署');
    s.decisionSignatures = [];

    // Branch shippingPlan blocker
    s.fulfillment.shippingPlans = [{ id: 'sp-del', lines: [{ productionId: branchId }] } as any];
    expect(purchaseDeleteBlocker(s, po)).toContain('出运计划');
    s.fulfillment.shippingPlans = [];

    // Branch QC disposition blocker
    s.fulfillment.qcTasks.push({ id: 'qc-del', source: { kind: 'orderLine', orderId: f.orderId, lineId: s.orderLines[0].id, productionId: branchId }, dispositions: [{ id: 'disp-1' }] } as any);
    expect(purchaseDeleteBlocker(s, po)).toContain('质量处置');
    s.fulfillment.qcTasks = [];

    // Sample referenced by a dev (with 0 movements) must be preserved and downgraded to orderLine source
    s.fulfillment.samples.push(
      { id: 'smp-ref', code: 'S-1', name: 'Ref Sample', category: '面料', form: '布样', unit: '米', quantity: 1, available: 1, location: '样间', size: '', color: '黑', source: { kind: 'orderLine', orderId: f.orderId, lineId: s.orderLines[0].id, productionId: branchId }, fileIds: [], note: '', createdAt: f.ctx.now },
      { id: 'smp-orphan', code: 'S-2', name: 'Orphan Sample', category: '面料', form: '布样', unit: '米', quantity: 1, available: 1, location: '样间', size: '', color: '黑', source: { kind: 'orderLine', orderId: f.orderId, lineId: s.orderLines[0].id, productionId: branchId }, fileIds: [], note: '', createdAt: f.ctx.now },
    );
    s.devs.push({ id: 'dev-ref', sampleReferences: [{ id: 'dr-1', sampleId: 'smp-ref' }] } as any);

    f.run({ type: 'fulfillment.procurement.delete', payload: { id: po.id } });
    expect(f.state.fulfillment.samples.map(x => x.id)).toEqual(['smp-ref']);
    expect(f.state.fulfillment.samples[0].source).toEqual({ kind: 'orderLine', orderId: f.orderId, lineId: s.orderLines[0].id });
  });

  it('AG2-10: relationBusiness & market.relation.status block archiving on customer balance funding and 5 supplier open financial/business facts', () => {
    const ctx = baseCtx();
    const s = createMistState(ctx, 'empty');
    s.customers.push({ id: 'c-arch', name: 'Archive Customer', code: 'C-A', country: 'SE', city: 'Stockholm', industry: '', owner: 'Alice', ownerId: 'u-buyer', grade: 'A', currency: 'USD', terms: '', incoterm: 'FOB', categories: '', creditLimit: 0, since: '' });
    s.market.suppliers.push({ id: 's-arch', name: 'Archive Mill', type: '面料厂', region: '江苏', contact: 'Chen', phone: '13800000001', email: 'm@mill.test', address: 'A', terms: '月结', currency: 'CNY', leadDays: 10, rating: 5, status: 'active' } as any);
    const custRel: any = { id: 'rel-c', name: 'Archive Customer', category: 'Customer', customerId: 'c-arch', supplierId: '', country: 'SE', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now };
    const supRel: any = { id: 'rel-s', name: 'Archive Mill', category: 'Supplier', customerId: '', supplierId: 's-arch', country: 'CN', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now };
    s.market.relations.push(custRel, supRel);

    // 1) Customer-level balance funding (orderId: null)
    s.orderFunding = { assignments: [{ id: 'fa-1', receiptId: 'r-1', customerId: 'c-arch', orderId: null, amount: 500, currency: 'USD', note: '余额', state: 'active', createdAt: ctx.now, updatedAt: ctx.now, actor: 'Alice', history: [] }] };
    expect(relationBusiness(s, custRel).orderFundings).toHaveLength(1);
    expect(() => applyMistCommand(s, { type: 'market.relation.status', payload: { id: 'rel-c', status: 'archived' } }, ctx)).toThrow('未释放预收归属 1');
    s.orderFunding.assignments[0].state = 'released';
    expect(relationBusiness(s, custRel).total).toBe(0);

    // 2) Supplier pending/unbilled settlement
    s.payables.settlements.push({ id: 'st-1', code: 'ST-1', purchaseId: 'po-closed', purchaseCode: 'CG-1', supplierId: 's-arch', supplier: 'Archive Mill', currency: 'CNY', unit: '米', price: 10, receiptIds: [], quantity: 100, rejected: 0, amount: 1000, final: true, disputes: [], note: '', fileIds: [], state: 'confirmed', submitterId: 'u-buyer', submittedBy: 'Alice', submittedAt: ctx.now } as any);
    expect(() => applyMistCommand(s, { type: 'market.relation.status', payload: { id: 'rel-s', status: 'archived' } }, ctx)).toThrow('未结/未开票结算 1');
    s.payables.settlements = [];

    // 3) Supplier pending/approved payment request
    s.payables.requests.push({ id: 'pr-1', code: 'PR-1', purpose: 'bill', supplierId: 's-arch', supplier: 'Archive Mill', currency: 'CNY', amount: 500, lines: [], state: 'approved' } as any);
    expect(() => applyMistCommand(s, { type: 'market.relation.status', payload: { id: 'rel-s', status: 'archived' } }, ctx)).toThrow('待处理付款申请 1');
    s.payables.requests = [];

    // 4) Supplier unallocated payment
    s.payables.payments.push({ id: 'spay-1', paymentId: 'pv-1', code: 'SP-1', supplierId: 's-arch', supplier: 'Archive Mill', date: '2026-10-15', amount: 300, currency: 'CNY', reference: 'REF', fileIds: [], note: '', createdAt: ctx.now, actor: 'Alice', purpose: 'bill' });
    expect(() => applyMistCommand(s, { type: 'market.relation.status', payload: { id: 'rel-s', status: 'archived' } }, ctx)).toThrow('未抵扣预付/未分配付款 1');
    s.payables.payments = [];

    // 5) Open RFQ inviting supplier
    s.rfqs = [{ id: 'rfq-open', code: 'RFQ-1', state: 'open', supplierIds: ['s-arch'], quotes: [] } as any];
    expect(() => applyMistCommand(s, { type: 'market.relation.status', payload: { id: 'rel-s', status: 'archived' } }, ctx)).toThrow('进行中询价 1');
    s.rfqs = [];

    // 6) Active supplier claim recovery
    s.platform.claims.push({ id: 'clm-1', code: 'CLM-1', state: 'Processing', coordination: { recoveries: [{ id: 'rec-1', supplierId: 's-arch', state: 'Agreed' }] } } as any);
    expect(() => applyMistCommand(s, { type: 'market.relation.status', payload: { id: 'rel-s', status: 'archived' } }, ctx)).toThrow('未结工厂追偿 1');
    s.platform.claims = [];

    // All clear -> archive succeeds
    expect(relationBusiness(s, supRel).total).toBe(0);
    expect(applyMistCommand(s, { type: 'market.relation.status', payload: { id: 'rel-s', status: 'archived' } }, ctx).state.market.relations.find(r => r.id === 'rel-s')!.status).toBe('archived');
  });

  it('AG2-11: platform.claim.submit rejects self-reviewer and mistLocal avoids assigning actor as own claim reviewer', async () => {
    const f = createOrgFixture();
    f.state.invoices.push({
      id: 'inv-clm-1', code: 'CI-CLM-1', orderId: f.orderId, order: 'SO-1', customer: 'North Buyer',
      due: '2026-12-01', amount: 1000, open: 1000, currency: 'USD', financeStatus: 'confirmed',
    } as any);
    const claimId = f.run({ type: 'platform.claim.create', payload: { orderId: f.orderId, invoiceId: 'inv-clm-1', problem: '色差', fileIds: [] } }).id!;
    const dispId = f.run({ type: 'platform.claim.disposition', payload: { claimId, kind: 'Allowance', amount: 100, quantity: 0, unit: '米', returnDisposition: 'KeepByCustomer', basis: '客户邮件确认', fileIds: [] } }).id!;

    expect(() => f.run(
      { type: 'platform.claim.submit', payload: { id: dispId } },
      { actorId: 'u-gm', actorName: 'Carol', authority: { supplier: {}, claimReviewerId: 'u-gm' } },
    )).toThrow('除申请人外');

    // mistLocal mode for local-reviewer must route claimReviewerId to local-manager instead of self
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
    vi.stubEnv('NODE_ENV', 'test');
    const localAuth = await mistApprovalAuthority({}, { userId: 'local-reviewer', mistLocal: true, permissions: [], roles: [], departmentIds: [] } as any, 'platform.claim.submit');
    expect(localAuth.claimReviewerId).toBe('local-manager');
    expect(localAuth.claimReviewerId).not.toBe('local-reviewer');
  });
});
