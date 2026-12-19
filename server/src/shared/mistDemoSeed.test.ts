import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext } from './mistWorkspace';
import { DEMO_SEED_VERSION } from './mistDemoSeed';
import { isDemoFile, renderDemoFile } from './mistDemoFiles';

const context = (): MistContext => { let n = 0; return { id: () => `demo-${++n}`, now: '2026-10-14T02:00:00.000Z', actorName: '演示' }; };
const demo = () => { let failures: unknown[] = []; const state = createMistState(context(), 'demo', f => { failures = f; }); return { state, failures }; };

describe('演示公司数据', () => {
  it('finishes the intended departed shipment while keeping its separately registered demonstration specimen in sample custody', () => {
    const {state,failures}=demo(),order=state.orders.find(o=>o.code==='SO-G-2026-017')!,job=state.productions.find(p=>p.code==='PO-L-0411')!,shipment=state.fulfillment.shipments.find(s=>s.lines.some(l=>l.productionId===job.id))!,sample=state.fulfillment.samples.find(s=>s.role==='shipping'&&s.shipmentId===shipment.id)!;
    expect(sample).toMatchObject({quantity:1,available:1,unit:'件',location:'样品间 A-3',shippingQuantityBasis:{kind:'independent'}});
    expect(sample.shippingQuantityBasis?.independentSource).toContain('演示');
    expect(shipment).toMatchObject({state:'departed',lines:[expect.objectContaining({orderId:order.id,productionId:job.id,quantity:500})]});
    expect(shipment.departedAt).toBeTruthy();expect(state.fulfillment.sampleMovements.filter(m=>m.sampleId===sample.id&&m.shipmentLink)).toEqual([]);expect(failures).toEqual([]);
  });
  it('所有示例数据都经由真实业务命令生成，没有失败步骤并记录种子版本', () => {
    const { state, failures } = demo();
    expect(failures).toEqual([]);
    expect(state.settings.demoSeed).toEqual({ version: DEMO_SEED_VERSION, seededAt: '2026-10-14T02:00:00.000Z' });
    const fullPackage = state.orderLines.filter(line => line.fulfillmentMode === 'full_package');
    expect(fullPackage.length).toBeGreaterThan(0);
    for (const line of fullPackage) {
      const allocations = state.internalFabricAllocations!.filter(row => row.lineId === line.id && row.status === 'active');
      expect(allocations).toHaveLength(1);
      const supply = state.orders.find(order => order.id === allocations[0].fabricOrderId)!;
      expect(supply.type).toBe('fabric');
      expect(supply.governance).toMatchObject({ status: 'approved', contract: { kind: 'internal', internalSupply: { group: 'garment' } } });
      expect(state.orderLines.find(source => source.id === allocations[0].fabricLineId)?.orderId).toBe(supply.id);
    }
    const materials = state.fulfillment.purchases.filter(purchase => purchase.kind === 'material');
    expect(materials.filter(purchase => purchase.materialKind === 'fabric').every(purchase => purchase.domain === 'fabric')).toBe(true);
    expect(materials.filter(purchase => purchase.domain === 'garment').every(purchase => purchase.materialKind === 'trims' || purchase.materialKind === 'packaging')).toBe(true);
  });
  it('后勤已实际接手出运的订单，「核对出运交接」自动办结；经办人按岗位', () => {
    const { state } = demo(), f = state.fulfillment;
    const shipped = new Set(f.shipments.filter(s => s.state === 'departed').flatMap(s => s.lines.map(l => l.orderId)));
    const checks = state.tasks.filter(t => t.kind === 'shipping' && t.target?.view === 'orders/detail' && shipped.has(t.target.id));
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.every(t => t.done)).toBe(true);
  });
  it('每个已完成前端的页面都有内容', () => {
    const { state } = demo(), m = state.market, f = state.fulfillment;
    const slices: Record<string, unknown[]> = {
      products: m.products, suppliers: m.suppliers, relations: m.relations, seasons: m.seasons, quotations: m.quotations, leads: m.leads, campaigns: m.campaigns, lookbooks: m.lookbooks,
      opportunities: state.crm.opportunities, followUps: state.crm.followUps, samples: f.samples, qcTasks: f.qcTasks, qcReports: f.qcReports,
      purchases: f.purchases, receipts: f.receipts, stock: f.stock, shipments: f.shipments, packing: f.packing, customs: f.customs, documents: f.documents,
      pricing: state.platform.pricing, payments: state.payments, funding: state.orderFunding.assignments, mail: state.email.messages, orders: state.orders, letterOfCredits: state.letterOfCredits || [], rfqs: state.rfqs || [],
    };
    for (const [name, rows] of Object.entries(slices)) expect(rows.length, name).toBeGreaterThan(0);
    expect(state.orders.every(o => o.governance?.status === 'approved')).toBe(true);
    expect(state.letterOfCredits![0]).toMatchObject({ lcNo: 'NDEASESS26L0913', amendments: [{ no: 1 }] });
    for (const i of state.invoices.filter(i => i.code.startsWith('INV-G-'))) expect(i.issuedAt && i.issuedAt < i.due! && i.issuedAt <= '2026-10-18', i.code).toBeTruthy();
    expect(new Set(state.payments.map(p => p.currency)).size).toBeGreaterThan(1);
    expect(state.platform.pricing.every(p => p.basis.includes('参考成本') || p.basis.includes('预算参数'))).toBe(true);
    expect(state.payments.every(p => p.ref.startsWith('PAY-'))).toBe(true);
    expect(new Set(state.orders.map(o => o.state)).size).toBeGreaterThan(2);
    expect(m.quotations.some(q => q.status === 'Accepted') && m.quotations.some(q => q.status === 'Draft')).toBe(true);
    expect(f.shipments[0].state).toBe('departed');
    expect(m.leads.some(l => l.source === 'show' && l.status === 'Converted' && l.opportunityId) && m.seasons.some(x => x.status === 'Closed' && x.review) && m.trends.length >= 3).toBe(true);
    expect(m.campaigns.some(c => c.status === 'Paused' && Number(c.actualCost) > Number(c.budget))).toBe(true);
    expect(m.lookbooks.some(b => b.status === 'Prepared' && b.snapshots.length > 0)).toBe(true);
    expect(m.leads.some(l => l.source === 'campaign' && l.status === 'Converted' && l.opportunityId)).toBe(true);
    expect(m.relations.some(r => r.customerId && r.supplierId) && m.relations.some(r => r.hold)).toBe(true);
    expect(['Escalated', 'Open', 'Resolved'].every(st => state.platform.risks.some(r => r.state === st && r.source))).toBe(true);
    expect(m.suppliers.some(x => x.status === 'paused') && m.suppliers.some(x => x.certificates?.some(c => c.validUntil < '2026-10-14')) && m.suppliers.filter(x => x.ratings?.length).length).toBeTruthy();
  });
  it('种子附件生成为可下载的英文 PDF，并使用公司抬头', () => {
    const { state } = demo(), files = state.files.filter(isDemoFile);
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const file of files) {
      const text = Buffer.from(renderDemoFile(state, file)).toString('latin1');
      expect(text.startsWith('%PDF-1.4')).toBe(true);
      expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
      expect(text).toContain('Mistweave Textile');
      expect(text).not.toMatch(/demo workspace|not a real commercial document/i);
      expect(text).not.toContain('no longer in this workspace');
      expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(text)).toBe(true);
    }
  });
  it('示例 PDF 的港口、供应商等中文信息换成英文而不是留空', () => {
    const { state } = demo(), text = (template: string) => Buffer.from(renderDemoFile(state, state.files.find(f => f.storageKey.startsWith(`demo-seed/${template}/`))!)).toString('latin1');
    expect(text('commercial-invoice')).toContain('From: Shanghai Yangshan');
    expect(text('commercial-invoice')).toContain('To: Gothenburg');
    expect(text('supplier-contract')).toMatch(/Supplier: \w/);
  });
  it('staggers demo notification timestamps and includes QC task codes in QC report details', () => {
    const { state } = demo();
    expect(state.notifications.length).toBeGreaterThanOrEqual(20);
    const distinctTimes = new Set(state.notifications.map(n => n.at));
    expect(distinctTimes.size).toBeGreaterThanOrEqual(20);
    for (const n of state.notifications) expect(Date.parse(n.at)).toBeLessThanOrEqual(Date.parse('2026-10-14T02:00:00.000Z'));
    const qcReports = state.notifications.filter(n => n.category === 'qc' && n.title.startsWith('QC报告：'));
    expect(qcReports.length).toBeGreaterThan(0);
    for (const n of qcReports) expect(n.detail).toMatch(/QC-\d{4}-\d{3}/);
  });
  it('空白公司不带任何示例数据', () => {
    const state = createMistState(context(), 'empty');
    expect(state.settings.demoSeed).toBeUndefined();
    expect(state.orders).toEqual([]); expect(state.market.products).toEqual([]); expect(state.fulfillment.samples).toEqual([]); expect(state.files).toEqual([]);
  });
});

it('initializes the fixed dual-identity rating/credit without granting the caller those write permissions',()=>{const ctx=context(),state=createMistState(ctx,'demo'),customer=state.customers.find(c=>c.name==='博远纺织贸易')!;expect(customer).toMatchObject({grade:'B',creditLimit:200000,ownerId:'demo-sales'});expect(ctx.can).toBeUndefined();expect(()=>applyMistCommand(state,{type:'market.customer.update',payload:{id:customer.id,patch:{creditLimit:200001}}},ctx)).toThrow(/信用管理权限/);});
