import {describe,expect,it} from 'vitest';
import {materialDeliveryFixture} from '../../../../server/src/mist/__tests__/materialDelivery';
import {createMistState,type MistContext} from '../../../../server/src/shared/mistWorkspace';
import {currentLineStage,isDirectFabricLine,isDirectIqcTaskPassed,lineStages,lineTrackLabel,orderLineFlags} from './orderLineTrack';

it('completes material handoff when accepted plus short closure equals allocation, not before',()=>{
 const f=materialDeliveryFixture(20),issue=f.issue(16);
 f.run({type:'fulfillment.materials.confirm',payload:{kind:'issue',id:issue,acceptedQuantity:16,rejectedQuantity:0,expectedReceivingRevision:0,evidence:'Counted'}},'garment');
 const stage=()=>{const state=f.state,order=state.orders.find(o=>o.id===f.target.orderId)!,line=state.orderLines.find(l=>l.id===f.target.lineId)!;line.cmtIncludedItems=['trims','packaging'];return lineStages(state,order,line).find(s=>s.key==='material')!;};
 expect(stage().state).toBe('now');
 const allocation=f.state.internalFabricAllocations![0];
 allocation.shortClosure={quantity:'3',accepted:'16',reason:'Partial closure',at:f.context.now,actorId:'garment',actor:'Garment'};
 expect(stage().state).toBe('now');
 const command={type:'order.fabric.shortClose' as const,payload:{id:allocation.id,expectedRevision:allocation.revision,reason:'No replacement required'}};
 expect(()=>f.run(command,'reviewer')).toThrow('当前成衣负责人');
 f.run(command,'garment');expect(stage().state).toBe('done');
 // Stage derivation has no role-dependent writes or authorization effects.
 const before=structuredClone(f.state);stage();expect(f.state).toEqual(before);
});

describe('W37 fabric finished direct-purchase stage track', () => {
  function directFabricFixture() {
    let n = 0;
    const ctx: MistContext = { id: () => `df-${++n}`, actorName: '测试', now: '2026-10-14T02:00:00.000Z' };
    const state = createMistState(ctx, 'empty');
    const order = {
      id: 'ord-fab', code: 'SO-FAB-01', type: 'fabric' as const, customerId: 'cust-1', customer: 'Nordic Loom',
      season: 'AW27', currency: 'USD', amount: 12000, due: '2026-12-01', state: '履约中', tone: 'accent' as const,
      owner: '顾言', ownerId: 'u-1', progress: 0,
      governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-DF-1', incoterm: 'FOB 上海' }, rounds: [] },
    } as any;
    const line = { id: 'line-fab', orderId: order.id, name: '双面精纺羊毛', style: 'FAB-88', img: '', qty: 1000, unit: '米', price: 12, made: 0, qc: 0 } as any;
    state.orders.push(order);
    state.orderLines.push(line);
    state.productions = [];
    state.fulfillment.purchases = [{
      id: 'po-df-1', code: 'CG-DF-01', orderId: order.id, lineId: line.id,
      kind: 'material', materialKind: 'fabric', domain: 'fabric', state: 'approved',
      supplierId: 'sup-1', supplier: '华茂织造', description: '成品双面羊毛',
      quantity: 1000, unit: '米', price: 68, currency: 'CNY', due: '2026-11-15',
      terms: '月结 30 天', destination: '我司仓库', note: '', fileIds: [],
      requesterId: 'u-1', createdBy: '顾言', createdAt: ctx.now, reviewerIds: [], configVersions: {}, received: 0,
    } as any];
    return { state, order, line };
  }

  it('tracks receipt progress and IQC lifecycle without showing unstarted production or final QC', () => {
    const { state, order, line } = directFabricFixture();
    expect(isDirectFabricLine(state, order, line)).toBe(true);
    expect(lineTrackLabel(order, true)).toBe('面料直采：成品采购 → 直采收货 → 来料检验 → 出运');

    // 1. Approved PO with 0 received, no IQC required -> completion todo, not counted as toShip
    let stages = lineStages(state, order, line);
    expect(stages.map(s => s.label)).toEqual(['成品采购', '直采收货', '质量检验', '出运']);
    expect(stages.some(s => s.caption?.includes('未开立生产') || s.caption?.includes('未登记完工'))).toBe(false);
    expect(stages.find(s => s.key === 'completion')).toMatchObject({ state: 'todo', caption: '待收货' });
    expect(currentLineStage(stages)?.key).toBe('completion');
    expect(orderLineFlags(state, order).toShip).toBe(0);

    // 2. Partial receipt 400 / 1000
    state.fulfillment.purchases[0].received = 400;
    stages = lineStages(state, order, line);
    expect(stages.find(s => s.key === 'completion')).toMatchObject({ state: 'now', caption: '已收 400 / 1000 米' });

    // 3. Full receipt 1000 / 1000 without IQC -> ready to ship
    state.fulfillment.purchases[0].received = 1000;
    stages = lineStages(state, order, line);
    expect(stages.find(s => s.key === 'completion')).toMatchObject({ state: 'done', caption: '1000 米 已收齐' });
    expect(stages.find(s => s.key === 'inspection')).toMatchObject({ state: 'done', caption: '直采免生产检' });
    expect(currentLineStage(stages)?.key).toBe('shipment');
    expect(orderLineFlags(state, order).toShip).toBe(1);

    // 4. Enable IQC: pending -> blocked NOK -> reported awaiting warehouse release -> released done
    state.fulfillment.purchases[0].iqcRequired = true;
    const iqcTask: any = {
      id: 'iqc-1', code: 'QC-IQC-1', source: { kind: 'orderLine', orderId: order.id, lineId: line.id },
      domain: 'fabric', kind: 'incoming', incoming: { receiptId: 'rec-1', stockId: 'stk-1', quantity: 1000, unit: '米', name: '双面精纺羊毛' },
      factory: '华茂织造', location: '我司仓库', contact: '', due: '2026-11-16', requestedBy: '仓管', assignee: '',
      state: 'pending', reportIds: [], createdAt: '2026-10-14T03:00:00Z',
    };
    state.fulfillment.qcTasks.push(iqcTask);
    stages = lineStages(state, order, line);
    expect(stages.find(s => s.key === 'inspection')).toMatchObject({
      label: '来料检验', state: 'now', caption: '待来料检验', target: { view: 'qc-workbench', id: 'iqc-1', section: 'incoming' },
    });

    iqcTask.state = 'blocked';
    state.fulfillment.qcReports.push({ id: 'rep-nok', taskId: 'iqc-1', result: 'reject', report: '色差', opinion: '退回', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: '2026-10-14T04:00:00Z' } as any);
    iqcTask.reportIds = ['rep-nok'];
    stages = lineStages(state, order, line);
    expect(stages.find(s => s.key === 'inspection')).toMatchObject({ state: 'blocked', caption: 'QC NOK' });
    expect(orderLineFlags(state, order).nok).toBe(1);

    // Reported pass but not yet warehouse-released -> still awaiting release
    iqcTask.state = 'reported';
    state.fulfillment.qcReports.push({ id: 'rep-ok', taskId: 'iqc-1', result: 'pass', report: '合格', opinion: '放行', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: '2026-10-14T05:00:00Z' } as any);
    iqcTask.reportIds = ['rep-nok', 'rep-ok'];
    stages = lineStages(state, order, line);
    expect(stages.find(s => s.key === 'inspection')).toMatchObject({ state: 'now', caption: '待仓库放行' });

    // Warehouse releases lot -> inspection done
    iqcTask.incoming.releasedAt = '2026-10-14T06:00:00Z';
    stages = lineStages(state, order, line);
    expect(stages.find(s => s.key === 'inspection')).toMatchObject({ state: 'done', caption: '已放行入库' });
    expect(currentLineStage(stages)?.key).toBe('shipment');
  });

  it('excludes greige purchases, mismatched units, and lines with active production branches from direct-fabric route', () => {
    const { state, order, line } = directFabricFixture();

    // Greige purchase -> still normal fabric production track
    state.fulfillment.purchases[0].materialKind = 'greige';
    expect(isDirectFabricLine(state, order, line)).toBe(false);
    expect(lineStages(state, order, line).find(s => s.key === 'inspection')?.caption).toBe('未开立生产');

    // Unit mismatch (公斤 vs 米) -> not direct fabric
    state.fulfillment.purchases[0].materialKind = 'fabric';
    state.fulfillment.purchases[0].unit = '公斤';
    expect(isDirectFabricLine(state, order, line)).toBe(false);

    // Matching unit + active production branch -> not direct fabric
    state.fulfillment.purchases[0].unit = '米';
    state.productions.push({ id: 'job-1', code: 'PR-1', orderId: order.id, lineId: line.id, factory: '染厂', qty: 1000, pct: 20, col: 'sew', closed: false, due: order.due } as any);
    expect(isDirectFabricLine(state, order, line)).toBe(false);
  });

  it('does not mark partial direct purchase (400/1000m) as approved-done, fully received, or QC-done', () => {
    const { state, order, line } = directFabricFixture();
    state.fulfillment.purchases[0].quantity = 400;
    state.fulfillment.purchases[0].received = 400;

    const stages = lineStages(state, order, line);
    expect(stages.find(s => s.key === 'material')).toMatchObject({ state: 'now', caption: '400 / 1000 已批' });
    expect(stages.find(s => s.key === 'completion')).toMatchObject({ state: 'now', caption: '已收 400 / 1000 米' });
    expect(stages.find(s => s.key === 'inspection')).toMatchObject({ state: 'todo', caption: '按直采验货' });
    expect(currentLineStage(stages)?.key).toBe('material');
  });

  it('requires latest report match for isDirectIqcTaskPassed and rejects stale businessContinued shortcuts', () => {
    const { state, order, line } = directFabricFixture();
    const baseTask: any = {
      id: 'iqc-strict', code: 'QC-STRICT', source: { kind: 'orderLine', orderId: order.id, lineId: line.id },
      domain: 'fabric', kind: 'incoming', incoming: { receiptId: 'rec-s', stockId: 'stk-s', quantity: 1000, unit: '米', name: line.name, releasedAt: '2026-10-14T06:00:00Z' },
      factory: '华茂织造', location: '我司仓库', contact: '', due: '2026-11-16', requestedBy: '仓管', assignee: '',
      state: 'reported', reportIds: [], createdAt: '2026-10-14T03:00:00Z',
      businessContinued: { reportId: 'rep-old', actor: '主管', at: '2026-10-14T04:00:00Z', note: '旧报告放行' },
    };

    // 1) No report at all -> false even with stale businessContinued
    expect(isDirectIqcTaskPassed(state, baseTask)).toBe(false);

    // 2) Latest report is reject -> false even with stale businessContinued
    state.fulfillment.qcReports.push({ id: 'rep-rej', taskId: 'iqc-strict', result: 'reject', report: '不合格', opinion: '退回', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: '2026-10-14T05:00:00Z' } as any);
    baseTask.reportIds = ['rep-rej'];
    expect(isDirectIqcTaskPassed(state, baseTask)).toBe(false);

    // 3) Latest report is conditional with mismatched businessContinued.reportId -> false
    state.fulfillment.qcReports.push({ id: 'rep-cond-new', taskId: 'iqc-strict', result: 'conditional', report: '轻微色差', opinion: '待确认', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: '2026-10-14T05:30:00Z' } as any);
    baseTask.reportIds = ['rep-rej', 'rep-cond-new'];
    expect(isDirectIqcTaskPassed(state, baseTask)).toBe(false);

    // 4) Matching businessContinued.reportId + releasedAt -> true
    baseTask.businessContinued = { reportId: 'rep-cond-new', actor: '主管', at: '2026-10-14T05:45:00Z', note: '接受新报告' };
    expect(isDirectIqcTaskPassed(state, baseTask)).toBe(true);
  });
});
