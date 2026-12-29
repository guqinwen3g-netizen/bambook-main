import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, prepareDevelopmentNoticeSnapshot, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyOpeningCommand } from '../shared/mistOpeningBalance';
import { applyDocumentGeneration, prepareLookbookSnapshot, prepareOrderDocumentSnapshot, prepareShipmentDocumentSnapshot } from '../shared/mistDocumentGeneration';
import { generatedDocFingerprint } from '../shared/mistGeneratedDocument';
import { applyFulfillmentCommand } from '../shared/mistFulfillment';
import { preparePurchaseDocumentSnapshot, purchaseDocumentFingerprint } from '../shared/mistPurchaseDocument';
import { developmentNoticeContent, developmentNoticeFingerprint } from '../shared/mistDevelopmentNotice';
import { applyInternalDeliveryCommand } from '../shared/mistInternalDelivery';
import { applyClaimCoordinationCommand } from '../shared/mistClaimCoordination';
import { applyMarketCommand } from '../shared/mistMarket';
import { applyClaimInventoryCommand } from '../shared/mistClaimInventory';
import { agentGet, maskFabricCostCalcResult } from './agentRead';
import { projectReviewTask, projectState } from './access';
import { erpReadKeys } from './repository';
import type { TokenPayload } from '../auth/tokenService';

const NOW = '2026-12-30T10:00:00.000Z';
const COMPANY_A = '99999999-9999-4999-8999-999999999996';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bl2-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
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

function makeActor(id: string, permissions: string[]): TokenPayload {
  return {
    userId: id,
    email: `${id}@demo.local`,
    displayName: id,
    companyId: COMPANY_A,
    roles: ['member'],
    departmentIds: [],
    permissions: permissions as any,
  } as TokenPayload;
}

describe('Wave BL2: opening scope, agentRead quote alignment, sendWarehouse rebase, docGen caps/orphans, shipment cancel/internal delivery/workspace atomicity & terminal-exempt caps', () => {
  it('BL2-01 / BL-B1: opening.payable.import enforces suppliers:read and opening.receivable.import enforces relations:read', () => {
    const s = makeState();
    const sup = s.market.suppliers[0];
    const row = { supplier: sup.code, invoiceNo: 'AP-BL2-01', invoiceDate: '2026-12-01', due: '2027-01-01', currency: 'CNY', amount: '100', originalAmount: '100', taxAmount: '0', note: '' };
    expect(() => applyOpeningCommand(s, { type: 'opening.payable.import', payload: { rows: [row] } }, makeCtx({ can: scope => scope !== 'suppliers:read' }))).toThrow(/供应商查看权限/);
    const res = applyOpeningCommand(s, { type: 'opening.payable.import', payload: { rows: [row] } }, makeCtx({ can: () => true }));
    expect(res.imported).toBe(1);

    const cust = s.customers[0];
    const arRow = { customer: cust.code, reference: 'AR-BL2-01', issuedAt: '2026-12-01', due: '2027-01-01', currency: 'USD', amount: '100', originalAmount: '100', note: '' };
    expect(() => applyOpeningCommand(s, { type: 'opening.receivable.import', payload: { rows: [arRow] } }, makeCtx({ can: scope => scope !== 'relations:read' }))).toThrow(/客户查看权限/);
    const arRes = applyOpeningCommand(s, { type: 'opening.receivable.import', payload: { rows: [arRow] } }, makeCtx({ can: () => true }));
    expect(arRes.imported).toBe(1);
  });

  it('BL2-02: agentGet on quotation masks profit prose/feedback/costing fields without sensitive:profit and sanitizes fabric approval details without fabric-cost scope', () => {
    const s = makeState();
    const q = s.market.quotations[0];
    q.note = '目标毛利率 28% 保密说明';
    q.deliveryEvidence = '发送邮件：净利润 15% 确认';
    q.responseEvidence = '客户回复：希望毛利 10%';
    q.lines[0].skipped = { reason: '低于最低毛利率 18% 不转', at: NOW, by: '测试员', byId: 'u-1' };
    q.feedback = [{
      id: 'fb-1', quotationId: q.id, createdAt: NOW, actorId: 'u-1', actor: '测试员',
      input: { evidence: '客户确认毛利率 12%', reasonDetail: '利润率 9% 偏低', requestedTerms: '净利 11%', nextAction: '保底毛利 15%', lines: [{ lineId: q.lines[0].id, conditions: '加价 20%' }] },
      target: { code: q.code, lines: [q.lines[0]] }, files: [],
    } as any];
    q.costingSnapshots = [{
      id: 'cs-1', quotationId: q.id, lineId: q.lines[0].id, createdAt: NOW, actor: '测试员',
      input: { basis: '成本加成 25% 内部估算', strategyBasis: '目标毛利率 22%', conversion: { basis: '利润 18% 换算' } },
      result: { marginPercent: 25, suggestedPrice: '12.50' },
      historyEvidence: {
        reason: '参考毛利率 20%',
        source: {
          deliveryEvidence: '旧单毛利 21%',
          responseEvidence: '旧单利润率 19%',
          costing: { basis: '历史毛利率 24%', strategyBasis: '底价 15%' },
          feedback: [{ id: 'hfb-1', input: { evidence: '旧反馈毛利 17%' } }],
        },
      },
    } as any];
    q.approval = {
      id: 'qa-bl2', requesterId: 'u-1', reviewerId: 'u-2', status: 'pending', submittedAt: NOW, fileIds: [],
      details: [
        { label: '需人工复核', value: '第 1 行 · 羊毛：纱支 120 超过最高配置档位（100 支）；原料单价 48 元/kg；加工费 12 元/m' },
        { label: '定价试算 · 行1', value: '净成本 5.00 USD；成本加成 10%；依据：精纺纱价 88 元/kg；续段敏感系数' },
      ],
    } as any;
    q.approvalHistory = [structuredClone(q.approval)] as any;

    const noProfitActor = makeActor('u-no-profit', ['quotations:read', 'orders:read', 'sensitive:cost', 'pricing:read']);
    const r1 = agentGet(s, noProfitActor, 'quotation', q.id).data as any;
    const dump1 = JSON.stringify({
      note: r1.note, del: r1.deliveryEvidence, resp: r1.responseEvidence,
      skip: r1.lines?.[0]?.skipped?.reason, fb: r1.feedback?.[0]?.input,
      cs: r1.costingSnapshots?.[0]?.input, he: r1.costingSnapshots?.[0]?.historyEvidence?.source,
    });
    expect(dump1).not.toMatch(/28%|15%|10%|18%|12%|9%|11%|20%|25%|22%|21%|19%|24%|17%/);

    // Actor WITH sensitive:profit but WITHOUT fabric-cost scope (no sensitive:cost / pricing:admin / reports:admin)
    const profitNoFabricActor = makeActor('u-profit-only', ['quotations:read', 'orders:read', 'sensitive:profit']);
    const r2 = agentGet(s, profitNoFabricActor, 'quotation', q.id).data as any;
    const apprDump = JSON.stringify({ a: r2.approval?.details, h: r2.approvalHistory?.[0]?.details });
    expect(apprDump).not.toContain('100 支');
    expect(apprDump).not.toContain('48 元/kg');
    expect(apprDump).not.toContain('88 元/kg');
    expect(apprDump).not.toContain('续段敏感系数');

    // BL-B2: 包含其它特殊加工（原料单价 48 元/kg）masked across sanitizePricingTrialFabricDetail, projectReviewTask, fabricCostSnapshots & agentRead
    const leakyReason = '包含其它特殊加工（原料单价 48 元/kg；加工费 12 元/m）';
    const task = projectReviewTask({
      id: 'qa-bl2', kind: 'quotation', entityId: q.id, status: 'pending', title: '报价审批',
      details: [
        { label: '需人工复核', value: `第 1 行 · 羊毛：${leakyReason}\n换行加工费 15 元/m` },
        { label: '定价试算 · 行1', value: `净成本 5.00 USD；需人工复核：${leakyReason}` },
      ],
    } as any, profitNoFabricActor, s);
    const taskDump = JSON.stringify(task.details);
    expect(taskDump).not.toContain('48 元/kg');
    expect(taskDump).not.toContain('12 元/m');
    expect(taskDump).not.toContain('15 元/m');

    s.platform = s.platform || ({} as any);
    s.platform!.fabricCostSnapshots = [{
      id: 'fcs-blb2', standardId: 'std-1', standardName: '标准1', standardVersion: 1, createdAt: NOW, createdBy: '管理员',
      input: { customSpecialAddons: [{ name: '特殊涂层 原料单价 48 元/kg', feePerMeter: 5 }], compositions: [] },
      result: { standardId: 'std-1', standardVersion: 1, finalExFactoryPriceCny: 42, needsManualReview: true, reviewReasons: [leakyReason] },
    } as any];
    const projNoFabric = projectState(s, profitNoFabricActor, () => makeState()).state;
    const snapProjDump = JSON.stringify(projNoFabric.platform?.fabricCostSnapshots);
    expect(snapProjDump).not.toContain('48 元/kg');
    expect(snapProjDump).not.toContain('12 元/m');
    const calcMasked = maskFabricCostCalcResult({ reviewReasons: [leakyReason], finalExFactoryPriceCny: 42 });
    expect(JSON.stringify(calcMasked)).not.toContain('48 元/kg');
    const snapAgent = agentGet(s, makeActor('u-agent-pr', ['pricing:read']), 'fabric_cost_snapshot', 'fcs-blb2').data;
    expect(JSON.stringify(snapAgent)).not.toContain('48 元/kg');
  });

  it('BL2-03: erpReadKeys includes purchase/order/warehouse keys for fulfillment.procurement.sendWarehouse', () => {
    const s = makeState();
    const p = s.fulfillment.purchases[0] || (() => {
      const created = { id: 'po-bl2', code: 'PO-1', orderId: s.orders[0].id, lineId: s.orderLines[0].id, supplierId: s.market.suppliers[0].id } as any;
      s.fulfillment.purchases.push(created);
      return created;
    })();
    const keys = erpReadKeys(s, { type: 'fulfillment.procurement.sendWarehouse', payload: { purchaseId: p.id } } as any);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.some(k => k.join('/') === 'k:fulfillment/k:warehouses')).toBe(true);
    expect(keys.some(k => k.join('/') === `k:fulfillment/k:purchases/i:${p.id}`)).toBe(true);
  });

  it('BL2-04: document generation duplicate & 100-item caps reject before mutating root.files (zero orphans)', () => {
    const s = makeState();
    s.settings.companyProfile = { legalName: '演示纺织有限公司', address: '上海市', email: 'ops@demo.local', phone: '021-12345678' } as any;
    const order = s.orders.find(o => o.governance?.status === 'approved' && o.governance?.approvedSnapshot && o.governance.contract?.kind === 'external' && !o.replacementSource) as any;
    expect(order).toBeDefined();
    const ctx = makeCtx();
    const snap1 = prepareOrderDocumentSnapshot(s, { orderId: order.id, kind: 'SC' }, ctx);
    const fp1 = generatedDocFingerprint(snap1);
    const artifact1 = {
      file: { id: 'f-sc-1', name: 'SC-1.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'k1', createdAt: NOW },
      record: { id: 'rec-sc-1', kind: snap1.kind, number: snap1.number, fileId: 'f-sc-1', fileName: 'SC-1.pdf', snapshot: snap1, snapshotFingerprint: fp1, generatedAt: NOW, generatedBy: '测试员' },
    };
    applyDocumentGeneration(s, { type: 'order.document.generate', payload: { orderId: order.id, kind: 'SC' } }, { ...ctx, generatedDocument: artifact1 } as any);
    const filesAfterFirst = s.files.length;

    // Duplicate content must fail BEFORE bound() pushes f-sc-2 into root.files
    const snap2 = prepareOrderDocumentSnapshot(s, { orderId: order.id, kind: 'SC' }, ctx);
    const fp2 = generatedDocFingerprint(snap2);
    const artifact2 = {
      file: { id: 'f-sc-2', name: 'SC-2.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'k2', createdAt: NOW },
      record: { id: 'rec-sc-2', kind: snap2.kind, number: snap2.number, fileId: 'f-sc-2', fileName: 'SC-2.pdf', snapshot: snap2, snapshotFingerprint: fp2, generatedAt: NOW, generatedBy: '测试员' },
    };
    expect(() => applyDocumentGeneration(s, { type: 'order.document.generate', payload: { orderId: order.id, kind: 'SC' } }, { ...ctx, generatedDocument: artifact2 } as any)).toThrow(/订单内容未变化/);
    expect(s.files.length).toBe(filesAfterFirst);
    expect(s.files.some(f => f.id === 'f-sc-2')).toBe(false);

    // 100-item cap on order.documents rejects before bound()
    order.documents = Array.from({ length: 100 }, (_, i) => ({ id: `od-${i}`, orderKind: 'PI', number: `PI-${i}`, snapshot: { ...snap2, number: `PI-${i}`, title: `diff-${i}` } }));
    expect(() => applyDocumentGeneration(s, { type: 'order.document.generate', payload: { orderId: order.id, kind: 'SC' } }, { ...ctx, generatedDocument: artifact2 } as any)).toThrow(/已达上限/);
    expect(s.files.length).toBe(filesAfterFirst);

    // Lookbook 100-item cap rejects before bound()
    const book = s.market.lookbooks[0] || (() => {
      const b = { id: 'lb-bl2', name: '画册1', seasonId: '', productIds: [s.market.products[0].id], status: 'Active', note: '', fileIds: [], createdAt: NOW, updatedAt: NOW } as any;
      s.market.lookbooks.push(b);
      return b;
    })();
    book.documents = Array.from({ length: 100 }, (_, i) => ({ id: `lbd-${i}` }));
    const lbSnap = prepareLookbookSnapshot(s, { id: book.id }, ctx);
    const lbArtifact = {
      file: { id: 'f-lb-101', name: 'LB.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'klb', createdAt: NOW },
      record: { id: 'rec-lb-101', kind: lbSnap.kind, number: lbSnap.number, fileId: 'f-lb-101', fileName: 'LB.pdf', snapshot: lbSnap, snapshotFingerprint: generatedDocFingerprint(lbSnap), generatedAt: NOW, generatedBy: '测试员' },
    };
    expect(() => applyDocumentGeneration(s, { type: 'market.lookbook.document', payload: { id: book.id } }, { ...ctx, generatedDocument: lbArtifact } as any)).toThrow(/已达上限/);
    expect(s.files.some(f => f.id === 'f-lb-101')).toBe(false);

    // Shipment document regenerated draft 100-item cap rejects before bound()
    const ship = s.fulfillment.shipments[0];
    if (ship) {
      ship.state = 'ready';
      s.fulfillment.documents = s.fulfillment.documents.filter(d => !(d.shipmentId === ship.id && d.type === 'PL'));
      const shSnap = prepareShipmentDocumentSnapshot(s, { shipmentId: ship.id, type: 'PL' }, ctx).snapshot;
      s.fulfillment.documents.push({ id: 'doc-bl2', shipmentId: ship.id, orderId: '', type: 'PL', number: shSnap.number, version: 1, title: '', dueDate: '', content: '', fileIds: [], status: 'draft', createdAt: NOW, actor: '测试员', generated: Array.from({ length: 100 }, (_, i) => ({ id: `g-${i}`, fileId: `gf-${i}` })) } as any);
      const shArtifact = {
        file: { id: 'f-pl-101', name: 'PL.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'kpl', createdAt: NOW },
        record: { id: 'rec-pl-101', kind: shSnap.kind, number: shSnap.number, fileId: 'f-pl-101', fileName: 'PL.pdf', snapshot: shSnap, snapshotFingerprint: generatedDocFingerprint(shSnap), generatedAt: NOW, generatedBy: '测试员' },
      };
      expect(() => applyDocumentGeneration(s, { type: 'fulfillment.documents.generate', payload: { shipmentId: ship.id, type: 'PL' } }, { ...ctx, generatedDocument: shArtifact } as any)).toThrow(/已达上限/);
      expect(s.files.some(f => f.id === 'f-pl-101')).toBe(false);
    }

    // Purchase document 100-item cap rejects before pushing file
    const po = s.fulfillment.purchases[0];
    if (po) {
      po.state = 'approved';
      po.documents = Array.from({ length: 100 }, (_, i) => ({ id: `pd-${i}`, fileId: `pf-${i}` })) as any;
      const poSnap = preparePurchaseDocumentSnapshot(s, { id: po.id }, ctx);
      const poArtifact = {
        file: { id: 'f-po-101', name: 'PO.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'kpo', createdAt: NOW },
        record: { id: 'rec-po-101', purchaseId: po.id, revision: poSnap.revision, fileId: 'f-po-101', fileName: 'PO.pdf', snapshot: poSnap, snapshotFingerprint: purchaseDocumentFingerprint(poSnap), generatedAt: NOW, generatedBy: '测试员' },
      };
      expect(() => applyFulfillmentCommand(s, { type: 'fulfillment.procurement.document', payload: { id: po.id } } as any, { ...ctx, purchaseDocument: poArtifact } as any)).toThrow(/已达上限/);
      expect(s.files.some(f => f.id === 'f-po-101')).toBe(false);
    }

    // Development notice 100-item cap rejects before pushing file
    const dev = s.devs[0];
    const ver = s.versions.find(v => v.devId === dev.id)!;
    ver.notices = Array.from({ length: 100 }, (_, i) => ({ id: `dn-${i}`, fileId: `dnf-${i}` })) as any;
    const noticeSnap = prepareDevelopmentNoticeSnapshot(s, { devId: dev.id, versionId: ver.id }, ctx);
    const noticeArtifact = {
      file: { id: 'f-dn-101', name: 'DN.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'kdn', createdAt: NOW },
      record: { id: 'rec-dn-101', versionId: ver.id, noticeNo: noticeSnap.noticeNo, fileId: 'f-dn-101', snapshot: noticeSnap, snapshotFingerprint: developmentNoticeFingerprint(noticeSnap), contentFingerprint: developmentNoticeFingerprint(developmentNoticeContent(s, dev, ver)) },
    };
    expect(() => applyMistCommand(s, { type: 'development.notice.generate', payload: { devId: dev.id, versionId: ver.id } } as any, { ...ctx, developmentNotice: noticeArtifact } as any)).toThrow(/已达上限/);
    expect(s.files.some(f => f.id === 'f-dn-101')).toBe(false);
  });

  it('BL2-05: fulfillment.shipments.cancel validates reason BEFORE releasing warehouse stock reservations', () => {
    const s = makeState();
    const order = s.orders[0];
    const line = s.orderLines.find(l => l.orderId === order.id)!;
    const wh = s.fulfillment.warehouses[0] || (() => {
      const w = { id: 'wh-bl2', code: 'WH-1', name: '主仓', address: '上海', active: true } as any;
      s.fulfillment.warehouses.push(w);
      return w;
    })();
    const stock = {
      id: 'stk-bl2', warehouseId: wh.id, name: line.name, unit: line.unit, quantity: 100, onHand: 100, locked: 30, available: 70,
      ownership: 'Owned', owner: '我方', location: 'A1', batchNumber: 'B1',
      reservations: [{ id: 'res-bl2', kind: 'order', orderId: order.id, lineId: line.id, quantity: 30, shippedQuantity: 0, shipmentAllocations: [{ shipmentId: 'shp-bl2', quantity: 30 }] }],
    } as any;
    s.fulfillment.stock.push(stock);
    s.fulfillment.shipments.push({
      id: 'shp-bl2', code: 'SHP-BL2', state: 'preparing', requesterId: 'u-1', domain: order.type,
      lines: [{ orderId: order.id, lineId: line.id, quantity: 30, warehouseSources: [{ stockId: stock.id, reservationId: 'res-bl2', quantity: 30 }] }],
    } as any);

    expect(() => applyFulfillmentCommand(s, { type: 'fulfillment.shipments.cancel', payload: { id: 'shp-bl2', reason: '   ' } } as any, makeCtx({ actorId: 'u-1' }))).toThrow(/取消原因/);
    expect(stock.locked).toBe(30);
    expect(stock.available).toBe(70);
    expect(stock.reservations[0].shipmentAllocations).toHaveLength(1);
    expect(s.fulfillment.shipments.find(x => x.id === 'shp-bl2')!.state).toBe('preparing');
  });

  it('BL2-06: order.internal.reverseCheck validates returned <= remainingRejected BEFORE mutating check.reversed and rolls back atomically', () => {
    const s = makeState();
    const order = s.orders.find(o => o.governance?.status === 'approved' && o.governance?.approvedSnapshot && o.governance.contract?.kind === 'external' && !o.replacementSource) as any;
    expect(order).toBeDefined();
    order.governance.contract = { ...order.governance.contract, kind: 'internal', receiver: '研发部' };
    order.governance.approvedSnapshot.contract = { ...order.governance.approvedSnapshot.contract, kind: 'internal', receiver: '研发部' };
    const line = s.orderLines.find(l => l.orderId === order.id)!;
    const prod = s.productions.find(p => p.orderId === order.id) || s.productions[0];
    prod.orderId = order.id;
    prod.lineId = line.id;
    s.internalDeliveries = [{
      id: 'id-bl2', orderId: order.id, lineId: line.id, productionId: prod.id,
      orderCode: order.code, lineName: line.name, style: line.style, unit: line.unit, physicalKey: `${line.style}|${line.name}|${line.unit}`,
      productionCode: prod.code, source: { kind: 'receipt', id: 'rec-1' }, quantity: 20,
      receiverId: 'u-1', receiver: '测试员', intendedReceiver: '研发部', location: '一楼', date: '2026-12-20',
      created: { at: NOW, by: '测试员', byId: 'u-1', evidence: '交接单' },
      checks: [{ id: 'chk-1', accepted: 10, rejected: 10, at: NOW, by: '测试员', byId: 'u-1', evidence: '点收' }],
      returns: [{ id: 'ret-1', quantity: 5, date: '2026-12-21', at: NOW, by: '测试员', byId: 'u-1', evidence: '退回' }],
    } as any];

    expect(() => applyInternalDeliveryCommand(s, {
      type: 'order.internal.reverseCheck',
      payload: { id: 'id-bl2', checkId: 'chk-1', reason: '误录', expectedRevision: 2 },
    }, makeCtx({ actorId: 'u-1' }))).toThrow(/已有退回记录/);
    expect((s.internalDeliveries[0].checks[0] as any).reversed).toBeUndefined();
  });

  it('BL2-07: development.saveDraft/submit/update reject non-object payloads with 400 VALIDATION and strip unknown keys', () => {
    const s = makeState();
    const ctx = makeCtx();
    expect(() => applyMistCommand(s, { type: 'development.saveDraft', payload: { values: null as any, fileIds: [] } } as any, ctx)).toThrow(/开发资料格式无效/);
    expect(() => applyMistCommand(s, { type: 'development.saveDraft', payload: { values: [] as any, fileIds: [] } } as any, ctx)).toThrow(/开发资料格式无效/);
    const dev = s.devs[0];
    expect(() => applyMistCommand(s, { type: 'development.update', payload: { devId: dev.id, patch: 'bad' as any } } as any, ctx)).toThrow(/开发计划修改内容格式无效/);

    const draftRes = applyMistCommand(s, {
      type: 'development.saveDraft',
      payload: { values: { name: '净值测试', injectedField: 'evil', kind: 'new', factories: [], collaborators: [], sampleQuantity: 1 } as any, fileIds: [] },
    } as any, ctx);
    const savedDraft = draftRes.state.drafts.find(d => d.id === draftRes.result.id)!;
    expect((savedDraft.values as any).injectedField).toBeUndefined();
  });

  it('BL2-08: all 8 validate-after-mutate handlers leave state untouched when late validation fails', () => {
    const s = makeState();
    const ctx = makeCtx();

    // 1. calendar.save
    s.calendar.push({ id: 'cal-bl2', title: '原标题', date: '2026-12-30', time: '09:00', note: '' } as any);
    expect(() => applyMistCommand(s, { type: 'calendar.save', payload: { id: 'cal-bl2', title: '   ', date: '2026-12-30', time: '10:00', note: '' } } as any, ctx)).toThrow();
    expect(s.calendar.find(c => c.id === 'cal-bl2')?.title).toBe('原标题');

    // 2. development.recordSample
    const dev = s.devs[0];
    const ver = s.versions.find(v => v.devId === dev.id)!;
    ver.returnedAt = null; ver.qc = null; ver.confirmations = []; ver.archivedAt = null; ver.sample = 'OLD-S';
    s.fulfillment.samples = s.fulfillment.samples.filter(x => !(x.source.kind === 'version' && x.source.versionId === ver.id));
    expect(() => applyMistCommand(s, { type: 'development.recordSample', payload: { devId: dev.id, versionId: ver.id, sample: 'NEW-S', quantity: 2, returnedAt: 'not-a-date' } } as any, ctx)).toThrow();
    expect(ver.sample).toBe('OLD-S');
    expect(ver.returnedAt).toBeNull();

    // 3. development.recordQc
    ver.returnedAt = NOW;
    ver.qc = { result: 'pass', reviewer: '原QC', reviewedAt: NOW, report: 'R-0', opinion: '原意见', measurements: [] };
    ver.qcHistory = [];
    expect(() => applyMistCommand(s, { type: 'development.recordQc', payload: { devId: dev.id, versionId: ver.id, domain: 'garment', qc: { result: 'pass', reviewer: '', reviewedAt: NOW, report: 'R-1', opinion: '新意见', measurements: [] } } } as any, ctx)).toThrow();
    expect(ver.qcHistory).toHaveLength(0);
    expect(ver.qc?.reviewer).toBe('原QC');

    // 4. fabric.answer
    const fab = s.fabrics[0];
    fab.confirmed = false; delete fab.cancelled; fab.answer = '原答复';
    expect(() => applyMistCommand(s, { type: 'fabric.answer', payload: { id: fab.id, answer: '新答复', fileIds: ['missing-file-id'] } } as any, ctx)).toThrow();
    expect(fab.answer).toBe('原答复');

    // 5. order.update
    const order = s.orders[0] as any;
    order.governance = { status: 'draft', contract: { kind: 'external' } };
    const origDue = order.due;
    expect(() => applyMistCommand(s, { type: 'order.update', payload: { orderId: order.id, due: '2027-02-01', ownerId: 'nonexistent-user' } } as any, ctx)).toThrow();
    expect(order.due).toBe(origDue);

    // 6. order.handoff
    order.governance = { status: 'approved', contract: { kind: 'external' } };
    order.handoffAt = null;
    for (const item of order.checklist) item.done = true;
    const tasksBefore = s.tasks.length;
    expect(() => applyMistCommand(s, { type: 'order.handoff', payload: { orderId: order.id, note: 'x'.repeat(2500) } } as any, ctx)).toThrow();
    expect(order.handoffAt).toBeNull();
    expect(s.tasks.length).toBe(tasksBefore);

    // 7. platform.claim.recovery.agree
    s.platform = s.platform || ({} as any);
    s.platform!.claims = [{
      id: 'clm-bl2', code: 'CLM-1', state: 'Approved',
      coordination: {
        recoveries: [{ id: 'rec-bl2', supplierId: s.market.suppliers[0].id, supplierName: s.market.suppliers[0].name, currency: 'USD', requested: '100', basis: '色差', state: 'Negotiating', createdAt: NOW, createdBy: '测试员', createdById: 'u-1', events: [] }],
      },
    } as any];
    expect(() => applyClaimCoordinationCommand(s, s.platform!.claims as any, { type: 'platform.claim.recovery.agree', payload: { id: 'rec-bl2', agreed: 100, method: 'payment', note: '   ' } } as any, ctx)).toThrow();
    const rec = (s.platform!.claims[0] as any).coordination.recoveries[0];
    expect(rec.state).toBe('Negotiating');
    expect(rec.agreed).toBeUndefined();

    // 8. market.lead.transition
    const lead = s.market.leads[0] || (() => {
      const l = { id: 'ld-bl2', name: '李', company: '测试公司', email: '', phone: '', demand: '面料', source: 'campaign', parentId: s.market.campaigns[0]?.id || 'c1', customerId: '', status: 'New', followUpDate: '', estimatedValue: '100', actualValue: '0', currency: 'USD', note: '', fileIds: [], convertedAt: null, createdAt: NOW, updatedAt: NOW } as any;
      s.market.leads.push(l);
      return l;
    })();
    lead.status = 'New'; lead.customerId = ''; lead.convertedAt = null;
    expect(() => applyMarketCommand(s, { type: 'market.lead.transition', payload: { id: lead.id, status: 'Converted', customerId: s.customers[0].id, actualValue: 'not-a-number', note: '转化' } } as any, ctx, { allowLeadConvert: true })).toThrow();
    expect(lead.customerId).toBe('');
    expect(lead.convertedAt).toBeNull();
  });

  it('BL2-09: JSONB caps block overflow on append/create while strictly exempting edit/deactivate, lead terminal transitions, QC abandon, and full-clearing/reverse bankCharge & writeoff', () => {
    const s = makeState();
    const ctx = makeCtx();

    // 1. warehouses 500 cap: block create, allow edit/deactivate
    s.fulfillment.warehouses = Array.from({ length: 500 }, (_, i) => ({ id: `wh-${i}`, code: `WH-${i}`, name: `仓${i}`, address: '地址', active: true } as any));
    expect(() => applyClaimInventoryCommand(s, { type: 'fulfillment.claimInventory.warehouse.save', payload: { code: 'WH-500', name: '新仓', address: '地址', active: true } } as any, ctx)).toThrow(/已达上限/);
    const editRes = applyClaimInventoryCommand(s, { type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'wh-0', code: 'WH-0', name: '仓0改名', address: '地址', active: false } } as any, ctx);
    expect(editRes.id).toBe('wh-0');

    // 2. lead.followUps 500 cap: block Contacted, allow Lost
    const lead = { id: 'ld-cap', name: '王', company: 'C', email: '', phone: '', demand: '面料', source: 'campaign', parentId: s.market.campaigns[0]?.id || 'c1', customerId: '', status: 'New', followUpDate: '', estimatedValue: '100', actualValue: '0', currency: 'USD', note: '', fileIds: [], convertedAt: null, followUps: Array.from({ length: 500 }, (_, i) => ({ at: NOW, actor: 'A', status: 'Contacted', note: `f${i}` })), createdAt: NOW, updatedAt: NOW } as any;
    s.market.leads.push(lead);
    expect(() => applyMarketCommand(s, { type: 'market.lead.transition', payload: { id: 'ld-cap', status: 'Contacted', note: '再跟进' } } as any, ctx)).toThrow(/已达上限/);
    applyMarketCommand(s, { type: 'market.lead.transition', payload: { id: 'ld-cap', status: 'Lost', note: '客户取消' } } as any, ctx);
    expect(lead.status).toBe('Lost');

    // BL-B3: lead Converted terminal transition succeeds even when calendar is at 5000 cap (skips only calendar reminder, preserves CRM follow-ups)
    const leadConv = { id: 'ld-conv-cal', name: '赵', company: 'D', email: '', phone: '', demand: '面料', source: 'campaign', parentId: s.market.campaigns[0]?.id || 'c1', customerId: '', status: 'New', followUpDate: '2027-01-15', estimatedValue: '100', actualValue: '0', currency: 'USD', note: '首访', fileIds: [], convertedAt: null, followUps: [{ at: NOW, actor: 'A', status: 'Contacted', note: '跟进1' }], createdAt: NOW, updatedAt: NOW } as any;
    s.market.leads.push(leadConv);
    s.calendar = Array.from({ length: 5000 }, (_, i) => ({ id: `cal-${i}`, title: `E${i}`, date: '2026-12-30', time: '09:00', note: '' } as any));
    const calBefore = s.calendar.length;
    applyMarketCommand(s, { type: 'market.lead.transition', payload: { id: 'ld-conv-cal', status: 'Converted', customerId: s.customers[0].id, actualValue: '100', note: '转客户' } } as any, ctx, { allowLeadConvert: true });
    expect(leadConv.status).toBe('Converted');
    expect(s.calendar.length).toBe(calBefore);
    expect(s.crm.followUps.some(f => f.customerId === s.customers[0].id && f.content === '跟进1')).toBe(true);

    // 3. v.qcHistory 100 cap: block recordQc & rework, allow abandon
    const dev = s.devs.find(d => (d.values.domain || 'garment') === 'garment' && d.versionIds.length > 0)!;
    const ver = s.versions.find(v => v.devId === dev.id)!;
    ver.returnedAt = NOW; ver.archivedAt = null; ver.confirmations = []; delete ver.qcDecision;
    ver.qc = { result: 'pass', reviewer: 'QC', reviewedAt: NOW, report: 'R-0', opinion: 'ok', measurements: [] };
    ver.qcHistory = Array.from({ length: 100 }, (_, i) => ({ result: 'pass', reviewer: 'QC', reviewedAt: NOW, report: `H-${i}`, opinion: 'ok', measurements: [] }));
    expect(() => applyMistCommand(s, { type: 'development.recordQc', payload: { devId: dev.id, versionId: ver.id, domain: 'garment', qc: { result: 'pass', reviewer: 'QC', reviewedAt: NOW, report: 'R-101', opinion: 'ok', measurements: [] } } } as any, ctx)).toThrow(/已达上限/);
    ver.qc = { result: 'reject', reviewer: 'QC', reviewedAt: NOW, report: 'R-rej', opinion: 'no', measurements: [] };
    expect(() => applyMistCommand(s, { type: 'development.qc.decide', payload: { devId: dev.id, versionId: ver.id, decision: 'rework', note: '改' } } as any, ctx)).toThrow(/已达上限/);
    const afterAbandon = applyMistCommand(s, { type: 'development.qc.decide', payload: { devId: dev.id, versionId: ver.id, decision: 'abandon', note: '放弃此版' } } as any, ctx).state;
    expect(afterAbandon.versions.find(v => v.id === ver.id)?.qcDecision?.kind).toBe('abandon');

    // 4. invoice.bankCharges & writeoffs 200 cap: block partial, allow full-clearing & reverse
    const inv = s.invoices[0];
    inv.financeStatus = 'confirmed';
    inv.voidedAt = undefined;
    inv.amount = 1000;
    inv.open = 10;
    inv.currency = 'USD';
    const rec = s.receipts[0] || (() => {
      const r = { id: 'rc-bl2', code: 'RC-1', currency: 'USD', amount: 990, remaining: 0, date: '2026-12-20', ref: 'REF' } as any;
      s.receipts.push(r);
      return r;
    })();
    rec.currency = 'USD';
    s.allocations = [{ id: 'al-bl2', receiptId: rec.id, invoiceId: inv.id, amount: 990, currency: 'USD', createdAt: NOW, actor: '管理员' } as any];
    inv.bankCharges = Array.from({ length: 200 }, (_, i) => ({ id: `bc-${i}`, receiptId: rec.id, amount: 1, currency: 'USD', reason: 'fee', at: NOW, actor: 'A', reversed: { at: NOW, actor: 'A', reason: 'rev' } })) as any;
    expect(() => applyMistCommand(s, { type: 'finance.receivable.bankCharge', payload: { invoiceId: inv.id, receiptId: rec.id, amount: 5, reason: '部分扣费' } } as any, ctx)).toThrow(/已达上限/);
    // Full-clearing bankCharge succeeds even at 200!
    const sBc = applyMistCommand(s, { type: 'finance.receivable.bankCharge', payload: { invoiceId: inv.id, receiptId: rec.id, amount: 10, reason: '结清尾额扣费' } } as any, ctx).state;
    const invBc = sBc.invoices.find(x => x.id === inv.id)!;
    expect(invBc.open).toBe(0);
    // Reverse succeeds even above 200!
    const lastBcId = invBc.bankCharges![invBc.bankCharges!.length - 1].id;
    const sBcRev = applyMistCommand(sBc, { type: 'finance.receivable.bankCharge.reverse', payload: { invoiceId: inv.id, chargeId: lastBcId, reason: '冲回' } } as any, ctx).state;
    expect(sBcRev.invoices.find(x => x.id === inv.id)!.open).toBe(10);

    inv.writeoffs = Array.from({ length: 200 }, (_, i) => ({ id: `wo-${i}`, kind: 'difference', amount: 1, currency: 'USD', reason: 'diff', at: NOW, actor: 'A', reversed: { at: NOW, actor: 'A', reason: 'rev' } })) as any;
    expect(() => applyMistCommand(s, { type: 'finance.receivable.writeoff', payload: { invoiceId: inv.id, kind: 'difference', amount: 5, reason: '部分尾差' } } as any, ctx)).toThrow(/已达上限/);
    // Full-clearing writeoff succeeds even at 200!
    const sWo = applyMistCommand(s, { type: 'finance.receivable.writeoff', payload: { invoiceId: inv.id, kind: 'difference', amount: 10, reason: '结清尾差' } } as any, ctx).state;
    const invWo = sWo.invoices.find(x => x.id === inv.id)!;
    expect(invWo.open).toBe(0);
    const lastWoId = invWo.writeoffs![invWo.writeoffs!.length - 1].id;
    const sWoRev = applyMistCommand(sWo, { type: 'finance.receivable.writeoff.reverse', payload: { invoiceId: inv.id, writeoffId: lastWoId, reason: '冲回' } } as any, ctx).state;
    expect(sWoRev.invoices.find(x => x.id === inv.id)!.open).toBe(10);
  });
});
