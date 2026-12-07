import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { productionSampleRequirements } from './mistProductionSamples';
import { preparePurchaseDocumentSnapshot } from './mistPurchaseDocument';
import { renderPurchaseDocumentHtml } from '../templates/purchaseDocument';
import { isOrderLineSampleRoleRequired, orderLineSampleGateSummary, orderLineSampleGateTags } from './mistOrderSampleGate';

function setup(type: 'fabric' | 'garment', sampleGate?: Record<string, unknown>) {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `sg-${++seq}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'sales',
    actorName: 'MIA',
    members: [
      { id: 'sales', name: 'MIA', active: true, groups: ['fabric', 'garment'] },
      { id: 'leader', name: '周总', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      supplier: {
        'supplierCommitment.approvers.purchase.fabric': { version: 1, userIds: ['leader'] },
        'supplierCommitment.approvers.purchase.garment': { version: 1, userIds: ['leader'] },
      },
      orderReviewerIds: { fabric: ['leader'], garment: ['leader'] },
    },
  };
  const s0 = createMistState(ctx, 'empty');
  s0.settings.companyProfile = {
    legalName: '江苏熊猫纺织有限公司', englishName: 'Jiangsu Panda Textile Co., Ltd.',
    address: '南通', englishAddress: 'Nantong', phone: '0513-8888', email: 'ops@panda.test', taxId: '91320600MA000001',
  };
  s0.customers.push({
    id: 'cust-1', name: 'Nordic Loom', code: 'C-01', country: 'Sweden', city: 'Stockholm',
    industry: 'Apparel', owner: 'MIA', grade: 'A', currency: 'USD', terms: 'TT 30',
    incoterm: 'FOB', categories: type === 'fabric' ? '面料' : '成衣', creditLimit: 100000, since: '2026-01-01',
  });
  s0.market.suppliers.push({
    id: 'sup-1', name: '华鹿纺织', type: type === 'fabric' ? '面料厂' : '成衣厂', region: '中国江苏',
    contact: '张厂长', phone: '13800000001', email: 'hualu@test.cn', address: '盛泽',
    terms: '月结30天', currency: 'CNY', leadDays: 20, rating: 5, status: 'active',
  } as any);
  s0.files.push({ id: 'po-file', name: 'customer-po.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'test/po', createdAt: ctx.now });

  let state: MistState = s0;
  const run = (command: MistCommand, override?: Partial<MistContext>) => {
    const res = applyMistCommand(state, command, { ...ctx, ...override });
    state = res.state;
    return res.result;
  };
  const orderId = run({
    type: 'order.create',
    payload: {
      customerId: 'cust-1', ownerId: 'sales', type, season: 'AW26', currency: 'USD', due: '2026-12-01',
      lines: [{
        name: type === 'fabric' ? '水洗亚麻' : '夹克外套',
        style: type === 'fabric' ? 'LN-01' : 'JK-01',
        img: type === 'fabric' ? 'fabric' : 'coat',
        qty: 500, unit: type === 'fabric' ? '米' : '件', price: 10,
        ...(type === 'garment' ? { fulfillmentMode: 'full_package' as const, cmtIncludedItems: [] } : {}),
        ...(sampleGate ? { sampleGate: sampleGate as any } : {}),
      }],
    },
  }).orderId!;
  const lineId = state.orderLines[0].id;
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
  const govId = run({ type: 'order.governance.submit', payload: { orderId, note: '提交审批' } }).id as string;
  run({ type: 'order.governance.decide', payload: { id: govId, decision: 'approved', note: '同意' } }, { actorId: 'leader', actorName: '周总' });

  const poId = run({
    type: 'fulfillment.procurement.save',
    payload: {
      orderId, lineId, kind: 'finished', supplierId: 'sup-1', supplier: '华鹿纺织',
      description: type === 'fabric' ? '水洗亚麻大货' : '夹克成品', quantity: 500,
      unit: type === 'fabric' ? '米' : '件', price: 22, currency: 'CNY', due: '2026-11-15',
      terms: '月结30天', destination: '上海仓', note: '', fileIds: [],
    },
  }).id as string;
  run({ type: 'fulfillment.procurement.submit', payload: { id: poId } });
  run({ type: 'fulfillment.procurement.decide', payload: { id: poId, decision: 'approved', note: '批准' } }, { actorId: 'leader', actorName: '周总' });
  run({ type: 'fulfillment.procurement.send', payload: { id: poId, at: '2026-10-15T07:50:00Z', evidence: '发出', fileIds: [] } });
  run({ type: 'fulfillment.procurement.confirm', payload: { id: poId, at: '2026-10-15T07:55:00Z', confirmedDue: '2026-11-15', evidence: '确认', fileIds: [] } });
  const branch = state.productions.find(p => p.sourcePurchaseId === poId)!;
  return { get state() { return state; }, run, ctx, orderId, lineId, poId, branchId: branch.id };
}

describe('订单条目样品门禁与生产/采购合同联动', () => {
  it('面料翻单免先锋样 + 需匹头样：生产放行自动豁免先锋样，且采购合同自动写明样品要求', () => {
    const f = setup('fabric', { pioneerRequired: false, headSampleRequired: true, note: '老客翻单免先锋样' });
    const branch = f.state.productions.find(p => p.id === f.branchId)!;

    // 1. 先锋样自动豁免，无需登记先锋样即可直接放行量产/供货
    const pioneerReqs = productionSampleRequirements(f.state, branch, 'pioneer');
    expect(pioneerReqs).toHaveLength(1);
    expect(pioneerReqs[0].ok).toBe(true);
    expect(pioneerReqs[0].waived).toBe(true);
    expect(pioneerReqs[0].reason).toContain('老客翻单免先锋样');
    f.run({ type: 'fulfillment.production.release', payload: { productionId: f.branchId, note: '翻单直接放行供货' } });

    // 2. 匹头样门禁已启用（未登记时 ok=false），船样始终必交
    const headReqs = productionSampleRequirements(f.state, branch, 'head');
    expect(headReqs[0].ok).toBe(false);
    expect(isOrderLineSampleRoleRequired('fabric', f.state.orderLines[0].sampleGate, 'shipping')).toBe(true);
    expect(orderLineSampleGateTags('fabric', f.state.orderLines[0].sampleGate)).toEqual(['免先锋样', '需匹头样']);

    // 3. 采购合同 PDF 快照与 HTML 自动印出样品确认要求
    const snapshot = preparePurchaseDocumentSnapshot(f.state, { id: f.poId }, f.ctx);
    expect(snapshot.sampleRequirements).toContain('免先锋样');
    expect(snapshot.sampleRequirements).toContain('需确认匹头样');
    expect(snapshot.sampleRequirements).toContain('老客翻单免先锋样');
    const html = renderPurchaseDocumentHtml(snapshot);
    expect(html).toContain('样品确认要求');
    expect(html).toContain('需确认匹头样');
  });

  it('成衣翻单免产前样：生产放行自动豁免产前样，且合同写明免产前样与船样要求', () => {
    const f = setup('garment', { ppRequired: false, note: '翻单免产前样' });
    const branch = f.state.productions.find(p => p.id === f.branchId)!;
    // 成衣仍需生产尺码，但无需产前样即可放行开产
    f.run({ type: 'fulfillment.production.plan', payload: { productionId: f.branchId, sizes: [{ size: 'M', quantity: 500 }] } });
    const ppReqs = productionSampleRequirements(f.state, branch, 'pp');
    expect(ppReqs[0].ok).toBe(true);
    expect(ppReqs[0].waived).toBe(true);
    f.run({ type: 'fulfillment.production.release', payload: { productionId: f.branchId, note: '翻单免产前样放行' } });

    const summary = orderLineSampleGateSummary('garment', f.state.orderLines[0].sampleGate);
    expect(summary).toContain('免产前样');
    expect(summary).toContain('需提交船样');
  });

  it('大货完工后无需出运批次直接登记船样 → QC → 客户确认 → 出运门禁自动采纳通过', () => {
    const f = setup('fabric', { pioneerRequired: false });
    const source = { kind: 'orderLine' as const, orderId: f.orderId, lineId: f.lineId, productionId: f.branchId };
    // 不传 shipmentId，直接按生产分支登记船样
    const sampleId = f.run({
      type: 'fulfillment.samples.create',
      payload: {
        name: '水洗亚麻 · 船样', category: '面料', form: '船样',
        quantity: 2, unit: '米', size: '', color: '本色', location: '样品间',
        source, role: 'shipping', fileIds: [], note: '大货完工先寄船样',
      },
    }).id as string;
    const taskId = f.run({
      type: 'fulfillment.qc.request',
      payload: { source, sampleId, domain: 'fabric', kind: 'sample', factory: '华鹿纺织', location: '样品间', contact: '', due: '2026-10-15' },
    }).id as string;
    f.run({ type: 'fulfillment.qc.claim', payload: { id: taskId, domain: 'fabric' } }, { actorId: 'leader', actorName: '周总' });
    f.run({ type: 'fulfillment.qc.report', payload: { id: taskId, domain: 'fabric', result: 'pass', report: 'SHIP-QC-01', opinion: '合格', measurements: [], fileIds: [], reviewedAt: f.ctx.now } }, { actorId: 'leader', actorName: '周总' });
    f.run({ type: 'fulfillment.qc.confirm', payload: { id: taskId, result: 'approved', note: '客户邮件确认船样' } });
    f.run({ type: 'fulfillment.qc.continue', payload: { id: taskId, note: '船样确认通过，可建出运' } });

    const branch = f.state.productions.find(p => p.id === f.branchId)!;
    const shippingReqs = productionSampleRequirements(f.state, branch, 'shipping', 'any-shipment-id');
    expect(shippingReqs).toHaveLength(1);
    expect(shippingReqs[0].ok).toBe(true);
    expect(shippingReqs[0].sampleId).toBe(sampleId);
  });
});
