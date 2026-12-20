// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getAllByRole, getByRole, getByText } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistOrder, type MistOrderLine, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { OrderLineFulfillment } from './OrderLineFulfillment';
import {garmentMaterialFingerprint} from '../../../../server/src/shared/mistInternalFabric';
import { materialDeliveryFixture } from '../../../../server/src/mist/__tests__/materialDelivery';
import { internalDeliveryFixture } from '../../../../server/src/mist/__tests__/internalDelivery';
import { currentLineStage, lineStages, lineTrackLabel, orderLineFlags } from './orderLineTrack';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root, s: MistState;
const context = { id: () => crypto.randomUUID(), now: '2026-10-16T02:00:00.000Z', actorName: '业务员甲' };
const order = (type: 'garment' | 'fabric') => ({ id: 'o-' + type, code: 'SO-' + type, type, customer: '客户甲' }) as unknown as MistOrder;
const line = (type: 'garment' | 'fabric') => ({ id: 'l-' + type, orderId: 'o-' + type, name: type === 'fabric' ? '双面呢面料' : '大衣', style: 'S1', img: 'coat', qty: 100, unit: type === 'fabric' ? '米' : '件', price: 1, made: 0, qc: 0 }) as unknown as MistOrderLine;
const job = (type: 'garment' | 'fabric', col: 'cut' | 'sew' | 'finish' | 'qc' | 'done', id = 'p-' + type) => ({ id, code: id, orderId: 'o-' + type, lineId: 'l-' + type, order: 'SO-' + type, name: 'x', factory: '甲厂', qty: 100, due: '2026-11-01', pct: 10, img: 'coat', col }) as MistState['productions'][number];
const task = (type: 'garment' | 'fabric', id: string, kind: 'sample' | 'production', state = 'reported') => {
  const source = {kind:'orderLine',orderId:'o-'+type,lineId:'l-'+type,productionId:'p-'+type};
  if (kind === 'sample') {
    if (!s.orders.some(row=>row.id===source.orderId)) s.orders.push(order(type));
    if (!s.orderLines.some(row=>row.id===source.lineId)) s.orderLines.push({...line(type),fulfillmentMode:'cmt',cmtIncludedItems:[]});
    s.fulfillment.samples.push({id:'sample-'+id,code:'sample-'+id,source,role:type==='fabric'?'pioneer':'pp',size:'M',form:'实物',color:'蓝',qualityRevision:1,...(type==='garment'?{materialPlan:garmentMaterialFingerprint(s,source.orderId,source.lineId)}:{})} as never);
  }
  return {id,code:id,kind,domain:type,source,...(kind==='sample'?{sampleId:'sample-'+id,businessConfirmation:{result:'approved'},businessContinued:{reportId:id+'r'}}:{}),factory:'甲厂',location:'',contact:'',due:'',requestedBy:'',assignee:'',state,reportIds:state==='reported'?[id+'r']:[],createdAt:''} as never;
};
const report = (taskId: string, result: 'pass' | 'reject') => ({ id: taskId + 'r', taskId, result, scopeRevision:1 }) as never;
const purchase = (type: 'garment' | 'fabric', state = 'approved', received = 100) => ({ id: 'pu-' + type, code: 'PU-' + type, lineId: 'l-' + type, kind: 'material', state, quantity: 100, received }) as never;
const keys = (type: 'garment' | 'fabric') => lineStages(s, order(type), line(type)).map(stage => [stage.key, stage.state]);
beforeEach(() => { s = createMistState(context, 'empty'); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('uses actual internal acceptance as the final stage and never flags it as external shipment work',()=>{
 const f=internalDeliveryFixture(),id=f.send(),o=f.state.orders.find(row=>row.id===f.target.orderId)!,l=f.state.orderLines.find(row=>row.id===f.target.lineId)!;
 expect(lineTrackLabel(o)).toContain('内部交付');
 expect(lineStages(f.state,o,l).at(-1)).toMatchObject({label:'内部交付',state:'now',caption:'已接收 0 / 10 件'});
 expect(orderLineFlags(f.state,o)).toMatchObject({toShip:0,toDeliver:1});
 f.run({type:'order.internal.receive',payload:{id,accepted:6,rejected:4,expectedRevision:0,evidence:'Partial count'}},'warehouse');
 expect(lineStages(f.state,o,l).at(-1)).toMatchObject({state:'blocked',caption:'待处理拒收'});
 f.run({type:'order.internal.returnRejected',payload:{id,quantity:4,date:'2026-10-30',expectedRevision:1,evidence:'Returned rejected goods'}});
 expect(lineStages(f.state,o,l).at(-1)).toMatchObject({state:'now',caption:'已接收 6 / 10 件'});
 const second=f.send(4);f.run({type:'order.internal.receive',payload:{id:second,accepted:4,rejected:0,expectedRevision:0,evidence:'Counted remainder'}},'warehouse');
 expect(lineStages(f.state,o,l).at(-1)).toMatchObject({state:'done',caption:'已接收 10 / 10 件'});
 expect(orderLineFlags(f.state,o)).toMatchObject({toShip:0,toDeliver:0});
});

it('BB-ORD-1 fabric line uses the 5-step track without cutting; garment keeps 6 steps', () => {
  const fabric = lineStages(s, order('fabric'), line('fabric')), garment = lineStages(s, order('garment'), line('garment'));
  expect(fabric.map(stage => stage.label)).toEqual(['坯布 / 染整', '先锋样', '生产检验', '完工', '出运']);
  expect(garment.map(stage => stage.label)).toEqual(['产前样', '面辅料', '开裁', '生产检验', '完工登记', '出运']);
  expect(currentLineStage(fabric)?.key).toBe('material');
  expect(currentLineStage(garment)?.key).toBe('pp');
  expect(lineTrackLabel(order('fabric'))).toBe('面料：' + fabric.map(stage => stage.label).join(' → '));
  expect(lineTrackLabel(order('garment'))).toBe('成衣：' + garment.map(stage => stage.label).join(' → '));
});

it('BB-ORD-1 fabric "in production" comes from open production branches, not from the cut column', () => {
  s.fulfillment.purchases.push(purchase('fabric'));
  s.fulfillment.qcTasks.push(task('fabric', 'qs', 'sample'));
  s.fulfillment.qcReports.push(report('qs', 'pass'));
  expect(keys('fabric')).toEqual([['material', 'done'], ['pp', 'todo'], ['inspection', 'todo'], ['completion', 'todo'], ['shipment', 'todo']]);
  expect(lineStages(s, order('fabric'), line('fabric'))[2].caption).toBe('未开立生产');
  for (const col of ['sew', 'finish', 'qc', 'cut'] as const) {
    s.productions = [job('fabric', col)];
    s.fulfillment.productionFacts = [{ productionId: 'p-fabric', release: {at: context.now, actor: '业务员甲', note: '已核对'} }] as never;
    const stages = lineStages(s, order('fabric'), line('fabric')), current = currentLineStage(stages)!;
    expect(stages.some(stage => stage.key === 'cut')).toBe(false);
    expect(current).toMatchObject({ key: 'inspection', state: 'now', caption: '生产中 · 1 个分支 · 未发起检验', target: { view: 'production-board', id: 'p-fabric' } });
  }
  s.productions = [job('fabric', 'done')];
  expect(currentLineStage(lineStages(s, order('fabric'), line('fabric')))).toMatchObject({ key: 'inspection', caption: '生产已完成 · 未发起检验' });
  // 成衣不受影响：仍由开裁步表示是否开立生产
  s.productions = [];
  expect(lineStages(s, order('garment'), line('garment'))[3]).toMatchObject({ key: 'inspection', state: 'todo', caption: '未发起检验' });
});

it('BB-ORD-1 fabric blocked reasons, entry points and list counters stay consistent', () => {
  s.orders.push(order('fabric') as never); s.orderLines.push(line('fabric') as never);
  s.productions = [job('fabric', 'qc')];
  s.fulfillment.purchases.push(purchase('fabric'));
  s.fulfillment.qcTasks.push(task('fabric', 'qs', 'sample'), task('fabric', 'qp', 'production'));
  s.fulfillment.qcReports.push(report('qs', 'pass'), report('qp', 'reject'));
  const current = currentLineStage(lineStages(s, order('fabric'), line('fabric')))!;
  expect(current).toMatchObject({ key: 'inspection', state: 'blocked', caption: 'QC NOK', target: { view: 'qc-workbench', id: 'qp' } });
  expect(orderLineFlags(s, order('fabric'))).toMatchObject({ nok: 1, toShip: 0 });
  // 复验通过并登记完工后：NOK 清零，计入待出运
  (s.fulfillment.qcReports as Array<{ result: string }>)[1].result = 'pass';
  s.fulfillment.productionFacts = [{ productionId: 'p-fabric', revision:1, sizes:[], completion: { quantity: 100, sizeQuantities:[] } }] as never;
  expect(orderLineFlags(s, order('fabric'))).toMatchObject({ nok: 0, toShip: 1 });
  expect(currentLineStage(lineStages(s, order('fabric'), line('fabric')))).toMatchObject({ key: 'shipment', state: 'todo' });
  // 先锋样不通过：受阻在第 2 步，去处理指向样品评审
  (s.fulfillment.qcReports as Array<{ result: string }>)[0].result = 'reject';
  expect(currentLineStage(lineStages(s, order('fabric'), line('fabric')))).toMatchObject({ key: 'pp', state: 'blocked', caption: '先锋样未通过', target: { view: 'qc-workbench', id: 'qs' } });
});

it('BB-ORD-1 line fulfillment panel shows the fabric track, matching mode text and the handle entry', async () => {
  s.productions = [job('fabric', 'sew')];
  s.fulfillment.productionFacts = [{ productionId: 'p-fabric', release: {at: context.now, actor: '业务员甲', note: '已核对'} }] as never;
  s.fulfillment.purchases.push(purchase('fabric', 'rejected', 0));
  const go = vi.fn();
  act(() => root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={s} order={order('fabric')} line={line('fabric')} go={go} /></ToastProvider></MistRoot>));
  const nav = getByRole(host, 'navigation', { name: '条目阶段' });
  expect(getAllByRole(nav, 'button').map(button => button.querySelector('b')!.textContent)).toEqual(['坯布 / 染整', '先锋样', '生产检验', '完工', '出运']);
  expect(nav.textContent).not.toContain('开裁');
  expect(getByText(host, '面料：坯布 / 染整 → 先锋样 → 生产检验 → 完工 → 出运')).toBeTruthy();
  expect(host.textContent).toContain('当前：坯布 / 染整');
  expect(getByRole(nav, 'button', { name: /坯布 \/ 染整/ }).getAttribute('aria-current')).toBe('step');
  await act(async () => getByRole(host, 'button', { name: '去处理' }).click());
  expect(go).toHaveBeenCalledWith('procurement', 'pu-fabric', { orderLineId: 'l-fabric' });
  await act(async () => getByRole(nav, 'button', { name: /生产检验/ }).click());
  expect(host.querySelector('[data-stage-open="inspection"]')!.textContent).toContain('生产中 · 1 个分支');
  await act(async () => getByRole(host, 'button', { name: '查看来源记录' }).click());
  expect(go).toHaveBeenLastCalledWith('production-board', undefined, { orderLineId: 'l-fabric', productionId: 'p-fabric' });
});

it.each(['garment', 'fabric'] as const)('shows completed %s shipping without inventing missing upstream records', type => {
  const o=order(type),l=line(type);
  s.fulfillment.shipments.push({id:'sent',code:'SHP-SENT',state:'departed',plannedDate:'2026-10-16',lines:[{orderId:o.id,lineId:l.id,quantity:100}]} as never);
  const stages=lineStages(s,o,l);
  expect(stages.find(stage=>stage.key==='material')?.state).toBe('todo');
  expect(currentLineStage(stages)).toBeNull();
  act(()=>root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={s} order={o} line={l} go={vi.fn()}/></ToastProvider></MistRoot>));
  expect(host.textContent).toContain('已完成出运');
  expect(host.textContent).not.toContain('当前：');
});

it('keeps a passed production retest blocked until business explicitly resumes it',()=>{
  const o=order('garment'),l=line('garment');s.orders.push(o);s.orderLines.push(l);s.productions.push(job('garment','qc'));
  const waiting={...task('garment','retest','production') as any,state:'awaiting_business',reportIds:['retestr']};
  s.fulfillment.qcTasks.push(waiting);s.fulfillment.qcReports.push(report('retest','pass'));
  expect(currentLineStage(lineStages(s,o,l))).toMatchObject({key:'inspection',state:'blocked',caption:'待业务恢复'});
  expect(orderLineFlags(s,o)).toMatchObject({business:1,nok:0});
  waiting.state='reported';waiting.businessContinued={reportId:'retestr'};
  s.fulfillment.productionFacts.push({productionId:'p-garment',revision:1,sizes:[{size:'M',quantity:100}]});s.fulfillment.qcReports[0].sizeChecks=[{size:'M',inspected:10,result:'pass',evidence:'复检'}];
  expect(lineStages(s,o,l).find(stage=>stage.key==='inspection')).toMatchObject({state:'done'});
});

it('still surfaces a current quality blocker even when stored shipments have departed',()=>{
  const o=order('fabric'),l=line('fabric');s.productions.push(job('fabric','qc'));
  s.fulfillment.shipments.push({id:'sent',code:'SHP-SENT',state:'departed',lines:[{orderId:o.id,lineId:l.id,quantity:100}]} as never);
  s.fulfillment.qcTasks.push(task('fabric','nok','production'));s.fulfillment.qcReports.push(report('nok','reject'));
  expect(currentLineStage(lineStages(s,o,l))).toMatchObject({key:'inspection',state:'blocked',caption:'QC NOK'});
});

it.each(['garment','fabric'] as const)('keeps a newly created %s branch waiting for its actual release',type=>{
  s.productions=[job(type,'cut')];const stage=()=>lineStages(s,order(type),line(type)).find(row=>row.key===(type==='garment'?'cut':'inspection'))!;
  expect(stage()).toMatchObject({state:'now',caption:'待放行'});
  s.fulfillment.productionFacts=[{productionId:'p-'+type,release:{at:context.now,actor:'业务员甲',note:'已核对'}}] as never;
  expect(stage().caption).toContain(type==='garment'?'开裁中':'生产中');
  (s.fulfillment.productionFacts[0] as any).hold={at:context.now,actor:'业务员甲',category:'material',reason:'待料'};
  expect(stage()).toMatchObject({state:'blocked',caption:'已暂停'});
});
it('shows allocated internal fabric as waiting for handover instead of requiring duplicate purchases',()=>{
  const o=order('garment'),l={...line('garment'),fulfillmentMode:'full_package' as const,cmtIncludedItems:['trims','packaging'] as const};
  s.internalFabricAllocations=[{id:'a',orderId:o.id,lineId:l.id,fabricOrderId:'fo',fabricLineId:'fl',metres:'3',revision:1,status:'active'}] as never;
  const stage=()=>lineStages(s,o,l as MistOrderLine).find(row=>row.key==='material');expect(stage()).toMatchObject({state:'now',caption:'内供待交接'});
  s.fulfillment.purchases.push({id:'supply',unit:'米'} as never);
  s.fulfillment.receipts.push({id:'r',purchaseId:'supply',quantity:3,materialDelivery:{allocationId:'a',allocationRevision:1,confirmation:{actor:'业务员甲'}}} as never);
  expect(stage()).toMatchObject({state:'done',caption:'内供已交接'});
  s.fulfillment.receipts[0].materialDelivery!.allocationRevision=2;expect(stage()).toMatchObject({state:'now',caption:'内供待交接'});
});

it('uses accepted direct-delivery quantities to finish the material stage after multiple receiving checks',()=>{
  const f=materialDeliveryFixture(20,false),o=f.state.orders.find(row=>row.id===f.target.orderId)!,l=f.state.orderLines.find(row=>row.id===f.target.lineId)!;
  const id=f.run({type:'fulfillment.materials.deliver',payload:{id:f.purchaseId,quantity:20,rejected:0,location:'Factory',date:'2026-10-24',evidence:'Dispatch',fileIds:[],targetProductionId:f.productionId}}).id!;
  const stage=()=>lineStages(f.state,o,{...l,cmtIncludedItems:['trims','packaging']}).find(row=>row.key==='material');
  f.run({type:'fulfillment.materials.confirm',payload:{id,kind:'direct',acceptedQuantity:10,rejectedQuantity:0,expectedReceivingRevision:0,evidence:'First count'}},'garment');
  expect(stage()).toMatchObject({state:'now',caption:'内供待交接'});
  f.run({type:'fulfillment.materials.confirm',payload:{id,kind:'direct',acceptedQuantity:10,rejectedQuantity:0,expectedReceivingRevision:1,evidence:'Remaining count'}},'garment');
  expect(stage()).toMatchObject({state:'done',caption:'内供已交接'});
  expect(f.state.fulfillment.receipts[0].materialDelivery?.confirmation).toBeUndefined();
});

it('keeps PP pending after QC until the requester confirms and business continues the current report',()=>{
 const o={...order('garment'),governance:{contract:{kind:'external'}}} as MistOrder,l={...line('garment'),fulfillmentMode:'cmt' as const,cmtIncludedItems:[]};s.orders.push(o);s.orderLines.push(l);s.productions=[job('garment','cut')];
 const t=task('garment','current','sample') as any;delete t.businessConfirmation;delete t.businessContinued;s.fulfillment.qcTasks.push(t);s.fulfillment.qcReports.push(report('current','pass'));
 const stage=()=>lineStages(s,o,l).find(row=>row.key==='pp');expect(stage()).toMatchObject({state:'now',caption:'待客户确认'});
 t.businessConfirmation={result:'approved'};expect(stage()).toMatchObject({state:'now',caption:'待业务确认'});
 t.businessContinued={reportId:'currentr'};expect(stage()).toMatchObject({state:'done',caption:'已认可'});
 t.businessContinued={reportId:'old-report'};expect(stage()).toMatchObject({state:'now',caption:'待业务确认'});
});

it('does not reuse a passed PP after the material plan changes',()=>{
 const o=order('garment'),l={...line('garment'),fulfillmentMode:'full_package' as const,cmtIncludedItems:[] as Array<'trims'|'packaging'>};s.orders.push(o,order('fabric'));s.orderLines.push(l,line('fabric'));s.internalFabricAllocations=[{id:'a',orderId:o.id,lineId:l.id,fabricOrderId:'o-fabric',fabricLineId:'l-fabric',metres:'3',revision:1,status:'active'}] as never;s.productions=[job('garment','cut')];s.fulfillment.qcTasks.push(task('garment','plan','sample'));s.fulfillment.qcReports.push(report('plan','pass'));
 const stage=()=>lineStages(s,o,l).find(row=>row.key==='pp');expect(stage()).toMatchObject({state:'done'});l.cmtIncludedItems=['trims'];expect(stage()).toMatchObject({state:'todo',caption:'未登记产前样'});
});

it('requires current all-size QC for the inspection track, without requiring final completion',()=>{
 const o=order('garment'),l=line('garment');s.orders.push(o);s.orderLines.push(l);s.productions.push(job('garment','qc'));
 s.fulfillment.productionFacts.push({productionId:'p-garment',revision:2,sizes:[{size:'S',quantity:50},{size:'M',quantity:50}]});
 s.fulfillment.qcTasks.push(task('garment','current','production'));
 const r={...report('current','pass') as any,scopeRevision:2,sizeChecks:[{size:'S',inspected:5,result:'pass'}]};s.fulfillment.qcReports.push(r);
 const inspection=()=>lineStages(s,o,l).find(stage=>stage.key==='inspection')!;
 expect(inspection().state).not.toBe('done');r.sizeChecks.push({size:'M',inspected:5,result:'pass'});expect(inspection().state).toBe('done');
 r.scopeRevision=1;expect(inspection().state).not.toBe('done');expect(s.fulfillment.productionFacts[0].completion).toBeUndefined();
});

it('advances supplier full-package materials after every source branch is released', () => {
  const o=order('garment'),l={...line('garment'),fulfillmentMode:'full_package' as const,cmtIncludedItems:[]};
  s.orders.push(o);s.orderLines.push(l);
  const p={...(purchase('garment') as any),id:'full-po',kind:'finished',received:0};
  s.fulfillment.purchases.push(p);s.productions.push({...job('garment','sew'),sourcePurchaseId:p.id});
  const material=()=>lineStages(s,o,l).find(stage=>stage.key==='material');
  expect(material()).toMatchObject({state:'now',caption:'供应商包工包料'});
  s.fulfillment.productionFacts=[{productionId:'p-garment',sizes:[],revision:1,release:{at:context.now,actor:'业务员甲',note:'确认可生产'}}];
  expect(material()).toMatchObject({state:'done',caption:'供应商包工包料'});
  s.fulfillment.purchases.push({...p,id:'full-po-second'});
  expect(material()).toMatchObject({state:'now'});
  s.fulfillment.purchases[1].state='cancelled';
  expect(material()).toMatchObject({state:'done'});
});

it('marks exempted pioneer or PP samples as done with waiver caption and advances released fabric POs', () => {
  const fo = order('fabric'), fl = { ...line('fabric'), sampleGate: { pioneerRequired: false, headSampleRequired: true } };
  const go = order('garment'), gl = { ...line('garment'), sampleGate: { ppRequired: false } };
  s.orders.push(fo, go); s.orderLines.push(fl, gl);
  s.fulfillment.purchases.push(purchase('fabric', 'approved', 0));
  s.productions.push(job('fabric', 'sew'));
  s.fulfillment.productionFacts = [{ productionId: 'p-fabric', revision: 1, sizes: [], release: { at: context.now, actor: '业务员甲', note: '放行' } }] as never;
  const fabricStages = lineStages(s, fo, fl);
  expect(fabricStages.find(stage => stage.key === 'material')).toMatchObject({ state: 'done', caption: '采购已批 · 已进生产' });
  expect(fabricStages.find(stage => stage.key === 'pp')).toMatchObject({ state: 'done', caption: '已豁免' });
  expect(lineStages(s, go, gl).find(stage => stage.key === 'pp')).toMatchObject({ state: 'done', caption: '已豁免' });
});

it('shows arrival and customer delivery labels on completed shipments in line fulfillment', () => {
  const fo = order('fabric'), fl = line('fabric');
  s.fulfillment.shipments.push({ id: 's-arr', code: 'SHP-ARR', state: 'departed', plannedDate: '2026-10-16', arrival: { at: '2026-10-25', evidence: '到港', actor: '后勤' }, lines: [{ orderId: fo.id, lineId: fl.id, quantity: 100 }] } as never);
  expect(lineStages(s, fo, fl).find(stage => stage.key === 'shipment')).toMatchObject({ state: 'done', caption: '已到港 100 米' });
  (s.fulfillment.shipments[0] as any).delivered = { at: '2026-10-28', receiver: '客户仓库', evidence: '签收单', actor: '后勤' };
  expect(lineStages(s, fo, fl).find(stage => stage.key === 'shipment')).toMatchObject({ state: 'done', caption: '客户已签收 100 米' });
  act(() => root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={s} order={fo} line={fl} go={vi.fn()} /></ToastProvider></MistRoot>));
  expect(host.textContent).toContain('客户已签收');
  expect(host.textContent).toContain('样品要求');
});

it('W78-Fix-A: includes patrol QC tasks in inspection stage blockers with patrol section target', () => {
  const o = order('garment'), l = line('garment');
  s.productions.push(job('garment', 'sew'));
  s.fulfillment.qcTasks.push(task('garment', 'patrol-1', 'patrol'));
  s.fulfillment.qcTasks[0].state = 'blocked';
  expect(lineStages(s, o, l).find(stage => stage.key === 'inspection')).toMatchObject({
    state: 'blocked',
    caption: 'QC NOK',
    target: { view: 'qc-workbench', id: 'patrol-1', section: 'patrol' },
  });
  s.fulfillment.qcTasks[0].state = 'awaiting_business';
  expect(lineStages(s, o, l).find(stage => stage.key === 'inspection')).toMatchObject({
    state: 'blocked',
    caption: '待业务恢复',
    target: { view: 'qc-workbench', id: 'patrol-1', section: 'patrol' },
  });
});

it('W122: renders lineStages and OrderLineFulfillment captions with uiUnit in en-US (including 项 -> items) and no CJK/fullwidth parens', async () => {
  const HAS_ZH = /[\u4e00-\u9fff]/;
  const HAS_FW_PAREN = /[（）]/;
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    const o = order('garment');
    const lItem = { ...line('garment'), id: 'l-item', unit: '项', qty: 100 } as MistOrderLine;
    s.fulfillment.shipments.push({
      id: 'shp-item', code: 'SHP-ITEM', state: 'departed', plannedDate: '2026-10-16',
      lines: [{ orderId: o.id, lineId: lItem.id, quantity: 120 }],
    } as never);
    s.productions.push({ ...job('garment', 'done'), id: 'p-item', lineId: lItem.id });
    s.fulfillment.productionFacts = [{ productionId: 'p-item', revision: 1, sizes: [], completion: { quantity: 120, sizeQuantities: [] } }] as never;

    const stages = lineStages(s, o, lItem);
    const completion = stages.find(stage => stage.key === 'completion')!;
    const shipment = stages.find(stage => stage.key === 'shipment')!;
    expect(completion.caption).toBe('120 items completed');
    expect(shipment.caption).toBe('Departed 120 / 100 items');
    expect(shipment.caption).not.toMatch(HAS_ZH);
    expect(shipment.caption).not.toMatch(HAS_FW_PAREN);

    act(() => root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={s} order={o} line={lItem} go={vi.fn()} /></ToastProvider></MistRoot>));
    const nav = getByRole(host, 'navigation', { name: 'Line progress' });
    expect(nav.textContent).toContain('Departed 120 / 100 items');
    expect(nav.textContent).toContain('120 items completed');
    expect(nav.textContent).not.toMatch(HAS_ZH);
    expect(nav.textContent).not.toMatch(HAS_FW_PAREN);

    // 2) preShipPending (both unscheduled and scheduled branches) in en-US
    const preOrder = { ...order('fabric'), id: 'o-pre', code: 'SO-PRE' } as MistOrder;
    const preLine = { ...line('fabric'), id: 'l-pre', orderId: preOrder.id, unit: '米', qty: 100, sampleGate: { pioneerRequired: false, headSampleRequired: true } } as MistOrderLine;
    s.orders.push(preOrder);
    s.orderLines.push(preLine);
    s.fulfillment.purchases.push({ id: 'pu-pre', code: 'PU-PRE', orderId: preOrder.id, lineId: preLine.id, kind: 'material', state: 'approved', quantity: 100, received: 0 } as never);
    s.productions.push({ ...job('fabric', 'done'), id: 'p-pre', orderId: preOrder.id, lineId: preLine.id });
    s.fulfillment.productionFacts.push({ productionId: 'p-pre', revision: 1, sizes: [], release: { at: context.now, actor: 'Sales', note: 'ok' }, completion: { quantity: 100, sizeQuantities: [] } } as never);

    let preStages = lineStages(s, preOrder, preLine);
    expect(preStages.find(st => st.key === 'material')!.caption).toBe('PO approved · Completed');
    expect(preStages.find(st => st.key === 'shipment')!.caption).toBe('Awaiting Head-end sample (Not registered)');
    expect(preStages.find(st => st.key === 'shipment')!.caption).not.toMatch(HAS_ZH);
    expect(preStages.find(st => st.key === 'shipment')!.caption).not.toMatch(HAS_FW_PAREN);

    s.fulfillment.shipments.push({ id: 'shp-pre', code: 'SHP-PRE', state: 'ready', plannedDate: '2026-10-20', lines: [{ orderId: preOrder.id, lineId: preLine.id, quantity: 40 }] } as never);
    preStages = lineStages(s, preOrder, preLine);
    expect(preStages.find(st => st.key === 'shipment')!.caption).toBe('Scheduled 40 m · awaiting Head-end sample');
    expect(preStages.find(st => st.key === 'shipment')!.caption).not.toMatch(HAS_ZH);

    // 3) Direct fabric receipt progress (L113/L115) in en-US
    const dfOrder = { ...order('fabric'), id: 'o-df', code: 'SO-DF' } as MistOrder;
    const dfLine = { ...line('fabric'), id: 'l-df', orderId: dfOrder.id, unit: '米', qty: 1000 } as MistOrderLine;
    s.fulfillment.purchases.push({ id: 'pu-df', code: 'PU-DF', orderId: dfOrder.id, lineId: dfLine.id, kind: 'material', materialKind: 'fabric', state: 'approved', quantity: 1000, unit: '米', received: 400 } as never);
    expect(lineStages(s, dfOrder, dfLine).find(st => st.key === 'completion')!.caption).toBe('Received 400 / 1000 m');
    s.fulfillment.purchases.find(p => p.id === 'pu-df')!.received = 1000;
    expect(lineStages(s, dfOrder, dfLine).find(st => st.key === 'completion')!.caption).toBe('1000 m fully received');

    // 4) Internal delivery (L287) in en-US
    const f = internalDeliveryFixture();
    const deliveryId = f.send();
    const intOrder = f.state.orders.find(row => row.id === f.target.orderId)!;
    const intLine = f.state.orderLines.find(row => row.id === f.target.lineId)!;
    f.run({ type: 'order.internal.receive', payload: { id: deliveryId, accepted: 6, rejected: 0, expectedRevision: 0, evidence: 'Partial' } }, 'warehouse');
    const intCaption = lineStages(f.state, intOrder, intLine).at(-1)!.caption!;
    expect(intCaption).toBe('Received 6 / 10 pcs');
    expect(intCaption).not.toMatch(HAS_ZH);

    // 5) Empty fabric stage captions in en-US
    const emptyStages = lineStages(createMistState(context, 'empty'), order('fabric'), line('fabric'));
    expect(emptyStages.find(st => st.key === 'inspection')!.caption).toBe('No production opened');
    expect(emptyStages.find(st => st.key === 'completion')!.caption).toBe('Completion not recorded');
    for (const st of emptyStages) {
      expect(st.caption ?? '').not.toMatch(HAS_ZH);
      expect(st.caption ?? '').not.toMatch(HAS_FW_PAREN);
    }
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});
