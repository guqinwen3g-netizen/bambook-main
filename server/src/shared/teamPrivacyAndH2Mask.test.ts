import { describe, expect, it } from 'vitest';
import { applyDataScope } from './mistDataScope';
import { maskProcurementPriceInput, projectState } from '../mist/access';
import { agentGet } from '../mist/agentRead';
import { createMistState } from './mistWorkspace';

const ctx = { id: () => 'test-id', now: '2026-12-09T00:00:00Z', actorName: '测试' };

describe('A1 team contact privacy, A3 digest convergence, and H2 server purchase price mask', () => {
  it('A1 keeps company customer directory for anti-collision but strips contacts for out-of-scope customers', () => {
    const state = createMistState(ctx, 'empty');
    state.customers = [
      { id: 'c-mine', name: 'Alder & Loom', ownerId: 'u-garment' } as any,
      { id: 'c-other', name: 'Nordic Wool', ownerId: 'u-fabric' } as any,
    ];
    state.contacts = [
      { id: 'ct-mine', customerId: 'c-mine', name: 'Alice', email: 'alice@alder.test', phone: '111' } as any,
      { id: 'ct-other', customerId: 'c-other', name: 'Erik', email: 'erik@nordic.test', phone: '999' } as any,
    ];
    state.market.relations = [
      { id: 'rel-other', category: 'Customer', customerId: 'c-other', name: 'Nordic Wool', contacts: [{ name: 'Erik', email: 'erik@nordic.test' }] } as any,
    ];
    const scoped = applyDataScope(state, { userIds: ['u-garment'], teamIds: [] });
    // Customer names stay visible for anti-collision
    expect(scoped.customers.map(c => c.id)).toEqual(['c-mine', 'c-other']);
    // Out-of-scope customer contacts are stripped server-side
    expect(scoped.contacts.map(c => c.id)).toEqual(['ct-mine']);
    expect(scoped.market.relations[0].contacts).toEqual([]);
  });

  it('A3 strips public rebate rate registrations and supplier handler events from scoped sales events', () => {
    const state = createMistState(ctx, 'empty');
    state.exportRebate = { rates: [{ id: 'rate-1', hsCode: '5112190000', rate: '0.13' }], claims: [] } as any;
    state.events = [
      { id: 'e-rate', entityType: 'rebate', entityId: 'rate-1', actor: '财务', at: ctx.now, text: '登记退税率 HS 5112190000', fileIds: [] },
      { id: 'e-sup', entityType: 'supplier', entityId: 'sup-1', actor: '总经理', at: ctx.now, text: '面料经手人：未指定→沈清澜', fileIds: [] },
      { id: 'e-rel', entityType: 'relation', entityId: 'rel-1', actor: '总经理', at: ctx.now, text: '保存联系人 陈丽华', fileIds: [] },
    ];
    const scoped = applyDataScope(state, { userIds: ['u-garment'], teamIds: [] });
    expect(scoped.events).toEqual([]);
  });

  it('H2 masks purchase prices server-side in projectState for read-only QC without reports:admin', () => {
    const state = createMistState(ctx, 'empty');
    state.fulfillment.purchases = [
      {
        id: 'po-1', code: 'CG-F-2612-001', supplier: '华盛毛纺', price: 85.5, currency: 'CNY', quantity: 1000, unit: '米', state: 'approved',
        revisionHistory: [{ revision: 1, submittedAt: ctx.now, snapshot: { supplier: '华盛毛纺', description: '羊毛', quantity: 1000, unit: '米', price: 85.5, currency: 'CNY', terms: '', destination: '', due: '', fileIds: [] } }],
        amendments: [{ id: 'am-1', state: 'approved', from: { quantity: 1000, price: 85.5, due: '2026-12-20' }, to: { quantity: 1000, price: 88, due: '2026-12-30' } }],
      } as any,
    ];
    const qcView = projectState(state, { userId: 'u-qc', roles: ['qc'], permissions: ['procurement:read', 'qc:read'], authorizationLoaded: true, departmentIds: ['d-qc'] } as any, () => createMistState(ctx, 'empty'), 'u-boss');
    const qcPo: any = qcView.state.fulfillment.purchases[0];
    expect(qcPo.price).toBe(0);
    expect(qcPo.priceMasked).toBe(true);
    expect(qcPo.revisionHistory[0].snapshot.price).toBe(0);
    expect(qcPo.amendments[0].from.price).toBe(0);
    expect(qcPo.amendments[0].to.price).toBe(0);

    const salesView = projectState(state, { userId: 'u-sales', roles: ['sales'], permissions: ['procurement:read', 'procurement:write'], authorizationLoaded: true, departmentIds: ['d-sales'] } as any, () => createMistState(ctx, 'empty'), 'u-boss');
    expect(salesView.state.fulfillment.purchases[0].price).toBe(85.5);
  });

  it('H2 closes all 4 server/MCP bypasses: purchase document snapshots, contract/RFQ PDFs, RFQ quotes, procurement events, and audit inputs', () => {
    const state = createMistState(ctx, 'empty');
    state.files = [
      { id: 'f-spec', name: 'tech-pack.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k1', createdAt: ctx.now },
      { id: 'f-po-pdf', name: 'CG-F-2612-001-V1-01.pdf', mimeType: 'application/pdf', size: 200, storageKey: 'k2', createdAt: ctx.now },
      { id: 'f-rfq-quote', name: 'supplier-quote.pdf', mimeType: 'application/pdf', size: 300, storageKey: 'k3', createdAt: ctx.now },
    ] as any;
    state.fulfillment.purchases = [
      {
        id: 'po-1', code: 'CG-F-2612-001', supplier: '华盛毛纺', price: 85.5, currency: 'CNY', quantity: 1000, unit: '米', state: 'approved',
        fileIds: ['f-spec'],
        decision: { decision: 'approved', note: '批准以 160,000 CNY 下达该合同', at: ctx.now, actor: '顾总' },
        documents: [{
          id: 'doc-1', purchaseId: 'po-1', revision: 1, fileId: 'f-po-pdf', fileName: 'CG-F-2612-001-V1-01.pdf', sha256: '', bytes: 200,
          snapshotFingerprint: 'fp', generatedAt: ctx.now, generatedBy: '林夏',
          snapshot: {
            purchaseId: 'po-1', code: 'CG-F-2612-001', revision: 1, templateVersion: 1, date: '2026-12-09',
            issuer: { legalName: 'ROOM TONE', englishName: '', address: '', englishAddress: '', phone: '', email: '', taxId: '' },
            supplier: { name: '华盛毛纺', address: '' }, orderCode: 'SO-F-26-001', style: '羊毛',
            contract: { supplier: '华盛毛纺', description: '羊毛', quantity: 1000, unit: '米', price: 85.5, currency: 'CNY', terms: '', destination: '', due: '', fileIds: [] },
            total: '85500.00',
            lines: [{ purchaseId: 'po-1', code: 'CG-F-2612-001', orderCode: 'SO-F-26-001', style: '羊毛', description: '羊毛', quantity: 1000, unit: '米', price: 85.5, amount: '85500.00' }],
            generatedAt: ctx.now, generatedBy: '林夏', generatedById: 'u-sales',
          },
        }],
      } as any,
    ];
    state.rfqs = [
      {
        id: 'rfq-1', code: 'RFQ-26-001', orderId: 'o-1', lineId: 'l-1', kind: 'material', domain: 'fabric', description: '羊毛', quantity: 1000, unit: '米', currency: 'CNY',
        due: '2026-12-30', destination: '仓库', deadline: '2026-12-12', supplierIds: ['s-1'], note: '', state: 'awarded', createdAt: ctx.now, actor: '林夏',
        quotes: [{ id: 'q-1', supplierId: 's-1', supplier: '华盛毛纺', declined: false, declineReason: '', price: 85.5, currency: 'CNY', moq: 500, promisedDue: '2026-12-28', terms: '月结30天', validUntil: '2026-12-20', note: '', fileIds: ['f-rfq-quote'], at: ctx.now, actor: '林夏' }],
        award: { quoteId: 'q-1', supplierId: 's-1', supplier: '华盛毛纺', reason: '低价', flags: [], purchaseId: 'po-1', purchaseCode: 'CG-F-2612-001', at: ctx.now, actor: '林夏', price: 85.5, currency: 'CNY' },
      } as any,
    ];
    state.events = [
      { id: 'ev-1', entityType: 'procurement', entityId: 'po-1', actor: '林夏', at: ctx.now, text: '变更合同：单价 85.5 → 88 CNY', fileIds: [] },
      { id: 'ev-2', entityType: 'procurement', entityId: 'rfq-1', actor: '林夏', at: ctx.now, text: '登记 华盛毛纺 报价：85.5 CNY/米，MOQ 500', fileIds: [] },
      { id: 'ev-3', entityType: 'development', entityId: 'dev-1', actor: '林夏', at: ctx.now, text: '询价 RFQ-26-001 定标 华盛毛纺：85.5 CNY/米', fileIds: [] },
    ];

    const qcActor = { userId: 'u-qc', roles: ['qc'], permissions: ['procurement:read', 'qc:read', 'products:read', 'ai:chat'], authorizationLoaded: true, departmentIds: ['d-qc'] } as any;
    const qcView = projectState(state, qcActor, () => createMistState(ctx, 'empty'), 'u-boss').state;

    // 1. Purchase document snapshot prices masked & agentGet strips snapshot completely
    const docSnap: any = (qcView.fulfillment.purchases[0] as any).documents[0].snapshot;
    expect(docSnap.total).toBe('0');
    expect(docSnap.contract.price).toBe(0);
    expect(docSnap.lines[0].price).toBe(0);
    expect(docSnap.lines[0].amount).toBe('0');
    const agentPo = agentGet(qcView, qcActor, 'purchase', 'po-1');
    expect((agentPo.data.documents as any)[0].snapshot).toBeUndefined();

    // 2. Contract PDF & RFQ quote PDFs denied from visible files (and thus bambook_file_text), while tech pack remains visible
    expect(qcView.files.map(f => f.id)).toEqual(['f-spec']);

    // 3. RFQ quotes & award prices masked
    const qcRfq: any = qcView.rfqs![0];
    expect(qcRfq.priceMasked).toBe(true);
    expect(qcRfq.quotes[0].price).toBe(0);
    expect(qcRfq.award.price).toBe(0);

    // 4. Procurement & development RFQ events + approval decision notes masked
    for (const ev of qcView.events) {
      expect(ev.text).not.toContain('85.5');
      expect(ev.text).not.toContain('88');
      expect(ev.text).toContain('已隐藏');
    }
    expect((qcView.fulfillment.purchases[0] as any).decision.note).not.toContain('160,000');
    expect((qcView.fulfillment.purchases[0] as any).decision.note).toContain('已隐藏');

    // 5. Audit payload masking strips price fields
    expect(maskProcurementPriceInput('fulfillment.procurement.save', { supplier: '华盛毛纺', price: 85.5, quantity: 1000 })).toEqual({ supplier: '华盛毛纺', quantity: 1000 });
    expect(maskProcurementPriceInput('rfq.quote', { supplierId: 's-1', price: 85.5, note: '报价 85.5 CNY/米' })).toEqual({ supplierId: 's-1', note: '报价 已隐藏' });
  });
});
