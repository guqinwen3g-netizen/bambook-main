import { describe, expect, it } from 'vitest';
import { applyDataScope } from './mistDataScope';
import { canReadFile, maskProcurementPriceInput, projectState } from '../mist/access';
import { procurementDocumentFileIds } from '../mist/filePrivacy';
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
      { id: 'rel-other-both', category: 'Both', customerId: 'c-other', name: 'Nordic Both', contacts: [{ name: 'Soren', email: 'soren@nordic.test' }] } as any,
      { id: 'rel-other-supplier-cat', category: 'Supplier', customerId: 'c-other', name: 'Nordic Dual', contacts: [{ name: 'Freya', email: 'freya@nordic.test' }] } as any,
      { id: 'rel-mine-both', category: 'Both', customerId: 'c-mine', name: 'Alder Both', contacts: [{ name: 'Alice', email: 'alice@alder.test' }] } as any,
      { id: 'rel-pure-supplier', category: 'Supplier', name: 'Demo Mill', contacts: [{ name: 'Mill Contact', email: 'mill@demo.test' }] } as any,
    ];
    const scoped = applyDataScope(state, { userIds: ['u-garment'], teamIds: [] });
    // Customer names stay visible for anti-collision
    expect(scoped.customers.map(c => c.id)).toEqual(['c-mine', 'c-other']);
    // Out-of-scope customer contacts are stripped server-side regardless of relation category
    expect(scoped.contacts.map(c => c.id)).toEqual(['ct-mine']);
    expect(scoped.market.relations[0].contacts).toEqual([]);
    expect(scoped.market.relations[1].contacts).toEqual([]);
    expect(scoped.market.relations[2].contacts).toEqual([]);
    expect(scoped.market.relations[3].contacts).toHaveLength(1);
    expect(scoped.market.relations[4].contacts).toHaveLength(1);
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
      { id: 'f-receipt', name: 'receipt-slip.jpg', mimeType: 'image/jpeg', size: 90, storageKey: 'k0', createdAt: ctx.now },
      { id: 'f-spec', name: 'po-attachment.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k1', createdAt: ctx.now },
      { id: 'f-po-pdf', name: 'CG-F-2612-001-V1-01.pdf', mimeType: 'application/pdf', size: 200, storageKey: 'k2', createdAt: ctx.now },
      { id: 'f-rfq-quote', name: 'supplier-quote.pdf', mimeType: 'application/pdf', size: 300, storageKey: 'k3', createdAt: ctx.now },
    ] as any;
    state.fulfillment.receipts = [{ id: 'rc-1', purchaseId: 'po-1', quantity: 100, rejected: 0, destination: 'warehouse', location: 'WH', date: '2026-12-09', evidence: '送货单签收', fileIds: ['f-receipt'], actor: '仓管', createdAt: ctx.now }];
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

    // 1. Purchase document metadata & snapshot prices masked & agentGet strips snapshot completely
    const qcDoc: any = (qcView.fulfillment.purchases[0] as any).documents[0];
    expect(qcDoc).toMatchObject({ fileName: '', sha256: '', bytes: 0, snapshotFingerprint: '' });
    const docSnap: any = qcDoc.snapshot;
    expect(docSnap.total).toBe('0');
    expect(docSnap.contract.price).toBe(0);
    expect(docSnap.lines[0].price).toBe(0);
    expect(docSnap.lines[0].amount).toBe('0');
    const agentPo = agentGet(qcView, qcActor, 'purchase', 'po-1');
    expect((agentPo.data.documents as any)[0].snapshot).toBeUndefined();

    // 2. Contract attachments (p.fileIds), generated PO PDF & RFQ quote PDFs denied from visible files, while ordinary receipt evidence remains visible
    expect(qcView.files.map(f => f.id)).toEqual(['f-receipt']);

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

  it('W122 blocks QC from reading p.fileIds, revisionHistory, document snapshot contract.fileIds, offlineSend, supplierConfirmation, amendment originals and byte-identical re-uploads while keeping receipt/QC photos readable', () => {
    const state = createMistState(ctx, 'empty');
    const confirmDigest = 'a'.repeat(64);
    state.files = [
      { id: 'f-receipt-photo', name: 'receipt-photo.jpg', mimeType: 'image/jpeg', size: 80, storageKey: 'k-rc', createdAt: ctx.now },
      { id: 'f-qc-photo', name: 'qc-photo.jpg', mimeType: 'image/jpeg', size: 90, storageKey: 'k-qc', createdAt: ctx.now },
      { id: 'f-spec', name: 'po-quote-attachment.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k-spec', createdAt: ctx.now },
      { id: 'f-rev-file', name: 'po-rev1-attachment.pdf', mimeType: 'application/pdf', size: 110, storageKey: 'k-rev', createdAt: ctx.now },
      { id: 'f-doc-snap', name: 'po-doc-snapshot.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'k-dsnap', createdAt: ctx.now },
      { id: 'f-po-pdf', name: 'PO-01-V1.pdf', mimeType: 'application/pdf', size: 200, storageKey: 'k-po', createdAt: ctx.now },
      { id: 'f-offline-send', name: 'offline-sent-contract.pdf', mimeType: 'application/pdf', size: 210, storageKey: 'k-off', createdAt: ctx.now },
      { id: 'f-supplier-confirm', name: 'supplier-stamped-contract.pdf', mimeType: 'application/pdf', size: 220, storageKey: 'k-conf', createdAt: ctx.now, sha256: confirmDigest },
      { id: 'f-amend-pdf', name: 'price-amendment-signed.pdf', mimeType: 'application/pdf', size: 230, storageKey: 'k-amend', createdAt: ctx.now },
      { id: 'f-reupload-dup', name: 'renamed-copy.pdf', mimeType: 'application/pdf', size: 220, storageKey: 'k-dup', createdAt: ctx.now, uploadedBy: 'u-qc', sha256: confirmDigest },
    ] as any;
    state.fulfillment.purchases = [
      {
        id: 'po-h2',
        code: 'CG-F-2612-009',
        supplier: '华盛毛纺',
        price: 85.5,
        currency: 'CNY',
        quantity: 1000,
        unit: '米',
        state: 'approved',
        fileIds: ['f-spec'],
        revisionHistory: [{
          revision: 1,
          submittedAt: ctx.now,
          requesterId: 'u-sales',
          reviewerIds: ['u-boss'],
          configVersions: {},
          snapshot: { supplier: '华盛毛纺', description: '羊毛', quantity: 1000, unit: '米', price: 85.5, currency: 'CNY', terms: '', destination: '', due: '2026-12-30', note: '', fileIds: ['f-rev-file'] },
        }],
        documents: [{
          id: 'doc-1', purchaseId: 'po-h2', revision: 1, fileId: 'f-po-pdf', fileName: 'PO-01-V1.pdf', sha256: confirmDigest, bytes: 200, snapshotFingerprint: 'fp', generatedAt: ctx.now, generatedBy: '林夏',
          snapshot: {
            purchaseId: 'po-h2', code: 'CG-F-2612-009', revision: 1, templateVersion: 1, date: '2026-12-09',
            issuer: { legalName: 'ROOM TONE', englishName: '', address: '', englishAddress: '', phone: '', email: '', taxId: '' },
            supplier: { name: '华盛毛纺', address: '' }, orderCode: 'SO-F-26-001', style: '羊毛',
            contract: { supplier: '华盛毛纺', description: '羊毛', quantity: 1000, unit: '米', price: 85.5, currency: 'CNY', terms: '', destination: '', due: '2026-12-30', note: '', fileIds: ['f-doc-snap'] },
            total: '85500.00', generatedAt: ctx.now, generatedBy: '林夏', generatedById: 'u-sales',
          },
        }],
        offlineSend: { at: ctx.now, actor: '林夏', evidence: '微信发出含价合同 单价 85.5 CNY/米', fileIds: ['f-offline-send'], revision: 1 },
        supplierConfirmation: { at: ctx.now, actor: '林夏', evidence: '供应商回签盖章确认 85,500 CNY', confirmedDue: '2026-12-30', fileIds: ['f-supplier-confirm'], revision: 1 },
        amendments: [{
          id: 'am-h2',
          from: { quantity: 1000, price: 85.5, due: '2026-12-30' },
          to: { quantity: 1000, price: 88, due: '2027-01-05' },
          reason: '纱线涨价 单价 85.5 → 88 CNY',
          evidence: '补充协议调价至 88 CNY/米',
          fileIds: ['f-amend-pdf'],
          state: 'approved',
          requesterId: 'u-sales',
          requester: '林夏',
          submittedAt: ctx.now,
          reviewerIds: ['u-boss'],
          configVersions: {},
        }],
      } as any,
    ];
    state.fulfillment.receipts = [{ id: 'rc-h2', purchaseId: 'po-h2', quantity: 50, rejected: 0, destination: 'warehouse', location: 'WH', date: '2026-12-10', evidence: '实收交接', fileIds: ['f-receipt-photo'], actor: '仓管', createdAt: ctx.now }];
    state.fulfillment.qcReports = [{ id: 'qc-h2', taskId: 't-h2', result: 'pass', report: '合格', opinion: '放行', measurements: [], fileIds: ['f-qc-photo'], reviewer: 'QC', reviewedAt: ctx.now }];

    const sensitiveIds = procurementDocumentFileIds(state);
    expect([...sensitiveIds].sort()).toEqual(['f-amend-pdf', 'f-doc-snap', 'f-offline-send', 'f-po-pdf', 'f-rev-file', 'f-spec', 'f-supplier-confirm']);
    expect(sensitiveIds.has('f-receipt-photo')).toBe(false);
    expect(sensitiveIds.has('f-qc-photo')).toBe(false);

    const qcActor = { userId: 'u-qc', roles: ['qc'], permissions: ['procurement:read', 'qc:read'], authorizationLoaded: true, departmentIds: ['d-qc'] } as any;
    const emptyFn = () => createMistState(ctx, 'empty');
    const qcProjected = projectState(state, qcActor, emptyFn, 'u-boss').state;
    // QC 仅保留收货与质检照片，全部采购合同附件（含 p.fileIds、revisionHistory、documents[].snapshot.contract.fileIds）及同字节重传副本一律拦截
    expect(qcProjected.files.map(f => f.id).sort()).toEqual(['f-qc-photo', 'f-receipt-photo']);
    for (const allowedId of ['f-receipt-photo', 'f-qc-photo']) {
      expect(canReadFile(state, qcActor, allowedId, emptyFn, 'u-boss'), `QC allowed ${allowedId}`).toBe(true);
    }
    for (const blockedId of ['f-spec', 'f-rev-file', 'f-doc-snap', 'f-po-pdf', 'f-offline-send', 'f-supplier-confirm', 'f-amend-pdf', 'f-reupload-dup']) {
      expect(canReadFile(state, qcActor, blockedId, emptyFn, 'u-boss'), `QC blocked ${blockedId}`).toBe(false);
    }
    const qcPo: any = qcProjected.fulfillment.purchases[0];
    expect(qcPo.documents[0]).toMatchObject({ fileName: '', sha256: '', bytes: 0, snapshotFingerprint: '' });
    expect(qcPo.offlineSend.evidence).not.toContain('85.5');
    expect(qcPo.supplierConfirmation.evidence).not.toContain('85,500');
    expect(qcPo.amendments[0].evidence).not.toContain('88 CNY');

    // 具备采购写权限（跟单/业务员）或 reports:admin（主管/领导/财务）仍可正常读取全部合同原件与收货照片（不含需 qc:read 的检验照片）
    for (const privilegedPerms of [['procurement:read', 'procurement:write'], ['procurement:read', 'reports:admin']]) {
      const privActor = { userId: 'u-priv', roles: [], permissions: privilegedPerms, authorizationLoaded: true, departmentIds: [] } as any;
      const privProjected = projectState(state, privActor, emptyFn, 'u-boss').state;
      const privFiles = privProjected.files.map(f => f.id).sort();
      expect(privFiles).toEqual(['f-amend-pdf', 'f-doc-snap', 'f-offline-send', 'f-po-pdf', 'f-receipt-photo', 'f-rev-file', 'f-spec', 'f-supplier-confirm']);
      expect((privProjected.fulfillment.purchases[0] as any).documents[0]).toMatchObject({ fileName: 'PO-01-V1.pdf', sha256: confirmDigest, bytes: 200, snapshotFingerprint: 'fp' });
    }
  });
});
