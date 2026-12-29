/** 订单条目阶段轨迹：只由已登记事实推导，不写入任何状态。
 * 成衣：产前样 → 面辅料 → 开裁 → 生产检验 → 完工登记 → 出运（6 步）。
 * 面料：坯布 / 染整 → 先锋样 → 生产检验 → 完工 → 出运（5 步，没有开裁；生产须有实际放行记录）。 */
import type { MistOrder, MistOrderLine, MistState } from '../../../../server/src/shared/mistWorkspace';
import type { FulfillmentPurchase, FulfillmentQcTask } from '../../../../server/src/shared/mistFulfillment';
import { productionSampleRequirements } from '../../../../server/src/shared/mistProductionSamples';
import { isOrderLineSampleRoleRequired } from '../../../../server/src/shared/mistOrderSampleGate';
import { materialDeliveryRows } from '../../../../server/src/shared/mistInternalFabric';
import { fulfillmentProductionQcPassed } from '../../../../server/src/shared/mistFulfillment';
import {internalDeliveryTotals} from '../../../../server/src/shared/mistInternalDelivery';
import type { StepState } from '../../../../components/mist';
import { activeProductionIntake, productionObservation, observedProductionStages } from '../../../../server/src/shared/mistProductionIntake';
import { interfaceLocale, ui, uiText, uiUnit } from '../../../../services/interfaceLanguage';

export type LineStageKey = 'pp' | 'material' | 'cut' | 'inspection' | 'completion' | 'shipment';
export type LineStage = { key: LineStageKey; label: string; state: StepState; caption?: string; reason?: string; target?: { view: string; id?: string; section?: string } };
export const LINE_TRACK_LABEL = { garment: '成衣：产前样 → 面辅料 → 开裁 → 生产检验 → 完工登记 → 出运', fabric: '面料：坯布 / 染整 → 先锋样 → 生产检验 → 完工 → 出运' } as const;
export const lineTrackLabel = (order: Pick<MistOrder, 'type'|'governance'>, directFabric = false) => {
  if (directFabric && order.type === 'fabric') {
    return order.governance?.contract.kind === 'internal'
      ? '面料直采：成品采购 → 直采收货 → 来料检验 → 内部交付'
      : '面料直采：成品采购 → 直采收货 → 来料检验 → 出运';
  }
  return order.governance?.contract.kind==='internal'?(order.type==='fabric'?'面料：坯布 / 染整 → 先锋样 → 生产检验 → 完工 → 内部交付':'成衣：产前样 → 面辅料 → 开裁 → 生产检验 → 完工登记 → 内部交付'):order.type === 'fabric' ? LINE_TRACK_LABEL.fabric : LINE_TRACK_LABEL.garment;
};

/** 有效成品面料直采判断：面料订单下同单位的成品面料采购（materialKind='fabric'）或成品采购（kind='finished'）。 */
export function isDirectFabricPurchase(
  order: Pick<MistOrder, 'type'> | undefined,
  line: Pick<MistOrderLine, 'id' | 'unit'> | undefined,
  purchase: Pick<FulfillmentPurchase, 'lineId' | 'state' | 'kind' | 'materialKind' | 'unit'>,
): boolean {
  if (!order || order.type !== 'fabric' || !line || purchase.state === 'cancelled' || purchase.lineId !== line.id) return false;
  return purchase.kind === 'finished' || (purchase.kind === 'material' && purchase.materialKind === 'fabric' && purchase.unit === line.unit);
}

/** 无生产分支且有效采购全为同单位成品面料的面料直采条目。 */
export function isDirectFabricLine(state: MistState, order: Pick<MistOrder, 'id' | 'type'>, line: Pick<MistOrderLine, 'id' | 'unit'>): boolean {
  if (order.type !== 'fabric') return false;
  if (state.productions.some(job => job.lineId === line.id && !job.closed)) return false;
  const activePurchases = (state.fulfillment?.purchases || []).filter(
    purchase => purchase.orderId === order.id && purchase.lineId === line.id && purchase.state !== 'cancelled',
  );
  return activePurchases.length > 0 && activePurchases.every(purchase => isDirectFabricPurchase(order, line, purchase));
}

/** 已被收货冲回或已拒收结案的来料检验任务不再阻塞后续补货放行。 */
export function isSupersededIncomingTask(state: MistState, task: FulfillmentQcTask): boolean {
  if (task.kind !== 'incoming' || !task.incoming) return false;
  const receipt = state.fulfillment?.receipts?.find(row => row.id === task.incoming!.receiptId);
  if (receipt?.reversed) return true;
  if (task.incoming.rejectedQuantity && task.incoming.releasedAt) return true;
  return false;
}

/** 来料检验（IQC）任务是否已通过且（带有实物流转记录时）已放行入库。 */
export function isDirectIqcTaskPassed(state: MistState, task: FulfillmentQcTask): boolean {
  if (task.kind === 'incoming' && task.incoming?.rejectedQuantity) return false;
  if (task.state === 'blocked' || task.state === 'awaiting_business') return false;
  const report = (state.fulfillment?.qcReports || []).find(item => item.id === task.reportIds.at(-1));
  if (!report || report.result === 'reject') return false;
  const reportPassed =
    report.result === 'pass' ||
    (report.result === 'conditional' && (!task.incoming || task.businessContinued?.reportId === report.id));
  if (!reportPassed) return false;
  if (task.kind === 'incoming' && task.incoming && !task.incoming.releasedAt) return false;
  return true;
}
export type LineShipping = { ordered: number; planned: number; departed: number; variance: number; variancePercent: number | null; shipments: Array<{ id: string; code: string; quantity: number; state: string; plannedDate: string; arrival?: string; delivered?: string }> };

const QTY_SCALE = 10000;
const toScaledQty = (value: number) => Number.isFinite(value) ? Math.round(value * QTY_SCALE) : 0;
export const isLineDepartedComplete = (departed: number, ordered: number) => toScaledQty(departed) >= toScaledQty(ordered);

const num = (value: number) => !Number.isFinite(value) ? '0' : Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)));
const tidyCaption = (text: string) => text.replace(/\s+·/g, ' ·').replace(/\s{2,}/g, ' ').trim();

export function lineShipping(state: MistState, line: MistOrderLine): LineShipping {
  const shipments = (state.fulfillment?.shipments || [])
    .filter(shipment => shipment.state !== 'cancelled')
    .map(shipment => {
      const qtyScaled = shipment.lines
        .filter(row => row.lineId === line.id)
        .reduce((sum, row) => sum + toScaledQty(row.quantity), 0);
      return {
        id: shipment.id,
        code: shipment.code,
        state: shipment.state,
        plannedDate: shipment.plannedDate,
        arrival: shipment.arrival?.at,
        delivered: shipment.delivered?.at,
        quantity: qtyScaled / QTY_SCALE,
        qtyScaled,
      };
    })
    .filter(row => row.qtyScaled > 0);
  const plannedScaled = shipments.reduce((sum, row) => sum + row.qtyScaled, 0);
  const departedScaled = shipments.filter(row => row.state === 'departed').reduce((sum, row) => sum + row.qtyScaled, 0);
  const orderedScaled = toScaledQty(line.qty);
  const planned = plannedScaled / QTY_SCALE;
  const departed = departedScaled / QTY_SCALE;
  const variance = (departedScaled - orderedScaled) / QTY_SCALE;
  return {
    ordered: line.qty,
    planned,
    departed,
    variance,
    variancePercent: orderedScaled > 0 && departedScaled > 0 ? Math.round((departedScaled - orderedScaled) / orderedScaled * 1000) / 10 : null,
    shipments: shipments.map(({ qtyScaled: _qtyScaled, ...rest }) => rest),
  };
}

export function lineStages(state: MistState, order: MistOrder, line: MistOrderLine): LineStage[] {
  const f = state.fulfillment, isEn = interfaceLocale() === 'en-US', unit = uiUnit(line.unit);
  const reportOf = (task: { reportIds: string[] }) => f?.qcReports.find(report => report.id === task.reportIds.at(-1));
  const fabric = order.type === 'fabric';
  const jobs = state.productions.filter(job => job.lineId === line.id && !job.closed);
  const directFabric = isDirectFabricLine(state, order, line);
  const sampleName = fabric ? '先锋样' : '产前样';
  if (directFabric) {
    const directPurchases = (f?.purchases || []).filter(purchase => purchase.orderId === order.id && purchase.lineId === line.id && purchase.state !== 'cancelled');
    const rejectedPurchase = directPurchases.find(purchase => purchase.state === 'rejected');
    const approvedPurchases = directPurchases.filter(purchase => purchase.state === 'approved');
    const allApproved = approvedPurchases.length === directPurchases.length;
    const approvedQtyScaled = approvedPurchases.reduce((sum, purchase) => sum + toScaledQty(purchase.quantity), 0);
    const approvedQty = approvedQtyScaled / QTY_SCALE;
    const coveredByPurchase = allApproved && approvedQtyScaled >= toScaledQty(line.qty);
    const directMaterial: LineStage = rejectedPurchase
      ? { key: 'material', label: '成品采购', state: 'blocked', caption: '采购被退回', reason: `${rejectedPurchase.code} 审批被退回，需要修改后重新提交。`, target: { view: 'procurement', id: rejectedPurchase.id } }
      : coveredByPurchase
        ? { key: 'material', label: '成品采购', state: 'done', caption: `${directPurchases.length} 张已批`, target: { view: 'procurement', id: directPurchases[0].id } }
        : {
            key: 'material',
            label: '成品采购',
            state: 'now',
            caption: allApproved ? `${num(approvedQty)} / ${num(line.qty)} 已批` : `${approvedPurchases.length} / ${directPurchases.length} 已批`,
            target: { view: 'procurement', id: (directPurchases.find(purchase => purchase.state !== 'approved') || directPurchases[0]).id },
          };

    const orderedQtyScaled = directPurchases.reduce((sum, purchase) => sum + toScaledQty(purchase.quantity), 0);
    const targetQty = Math.max(orderedQtyScaled, toScaledQty(line.qty)) / QTY_SCALE;
    const receivedQtyScaled = directPurchases.reduce((sum, purchase) => sum + toScaledQty(purchase.received), 0);
    const receivedQty = receivedQtyScaled / QTY_SCALE;
    const allReceived =
      coveredByPurchase &&
      directPurchases.every(purchase => toScaledQty(purchase.received) >= toScaledQty(purchase.quantity)) &&
      receivedQtyScaled >= toScaledQty(line.qty);
    const pendingReceive = directPurchases.find(purchase => toScaledQty(purchase.received) < toScaledQty(purchase.quantity)) || directPurchases[0];
    const directCompletion: LineStage = allReceived
      ? { key: 'completion', label: '直采收货', state: 'done', caption: tidyCaption(ui`${num(receivedQty)} ${unit} 已收齐`), target: { view: 'procurement', id: directPurchases[0].id } }
      : receivedQty > 0
        ? { key: 'completion', label: '直采收货', state: 'now', caption: tidyCaption(ui`已收 ${num(receivedQty)} / ${num(targetQty)} ${unit}`), target: { view: 'procurement', id: pendingReceive.id } }
        : { key: 'completion', label: '直采收货', state: 'todo', caption: '待收货', target: { view: 'procurement', id: pendingReceive.id } };

    const ship = lineShipping(state, line);
    const incomingTasks = (f?.qcTasks || []).filter(
      task => task.kind === 'incoming' && task.source.kind === 'orderLine' && task.source.lineId === line.id && !isSupersededIncomingTask(state, task),
    );
    const iqcNeeded = directPurchases.some(purchase => purchase.iqcRequired) || incomingTasks.length > 0;
    const directInspection: LineStage = (() => {
      if (!iqcNeeded) {
        const doneOrShipped = allReceived || ship.planned > 0 || ship.departed > 0;
        return { key: 'inspection', label: '质量检验', state: doneOrShipped ? 'done' : 'todo', caption: doneOrShipped ? '直采免生产检' : '按直采验货' };
      }
      const base = { key: 'inspection' as const, label: '来料检验' };
      const nok = incomingTasks.find(task => task.state === 'blocked' || (reportOf(task)?.result === 'reject' && !task.businessContinued));
      if (nok) return { ...base, state: 'blocked', caption: 'QC NOK', reason: `${nok.code} 结论 NOK，需要复检或由仓库拒收处理。`, target: { view: 'qc-workbench', id: nok.id, section: 'incoming' } };
      const waitingBusiness = incomingTasks.find(task => task.state === 'awaiting_business');
      if (waitingBusiness) return { ...base, state: 'blocked', caption: '待业务恢复', reason: `${waitingBusiness.code} 有保留通过，须由业务确认接受后再放行。`, target: { view: 'qc-workbench', id: waitingBusiness.id, section: 'incoming' } };
      if (!incomingTasks.length) {
        return { ...base, state: receivedQty > 0 ? 'now' : 'todo', caption: '待来料检验', ...(receivedQty > 0 ? { target: { view: 'qc-workbench', section: 'incoming' } } : {}) };
      }
      const passed = incomingTasks.filter(task => isDirectIqcTaskPassed(state, task));
      if (allReceived && passed.length === incomingTasks.length) {
        return { ...base, state: 'done', caption: '已放行入库', target: { view: 'qc-workbench', id: incomingTasks[0].id, section: 'incoming' } };
      }
      const nextTask = incomingTasks.find(task => !isDirectIqcTaskPassed(state, task)) || incomingTasks[0];
      const waitingRelease = nextTask.state === 'reported' && !!nextTask.incoming && !nextTask.incoming.releasedAt;
      const caption = waitingRelease
        ? '待仓库放行'
        : passed.length > 0
          ? `${passed.length} / ${incomingTasks.length} 已放行`
          : incomingTasks.some(task => task.state === 'working')
            ? '检验中'
            : '待来料检验';
      return { ...base, state: 'now', caption, target: { view: 'qc-workbench', id: nextTask.id, section: 'incoming' } };
    })();

    const departedShipments = ship.shipments.filter(row => row.state === 'departed');
    const allDelivered = departedShipments.length > 0 && departedShipments.every(row => !!row.delivered);
    const allArrived = departedShipments.length > 0 && departedShipments.every(row => !!row.arrival);
    let directFinal: LineStage = !ship.planned
      ? { key: 'shipment', label: '出运', state: 'todo', caption: '未排出运' }
      : isLineDepartedComplete(ship.departed, line.qty)
        ? { key: 'shipment', label: '出运', state: 'done', caption: allDelivered ? tidyCaption(ui`客户已签收 ${num(ship.departed)} ${unit}`) : allArrived ? tidyCaption(ui`已到港 ${num(ship.departed)} ${unit}`) : tidyCaption(ui`已离港 ${num(ship.departed)} / ${num(line.qty)} ${unit}`), target: { view: 'shipments', id: ship.shipments[0].id } }
        : { key: 'shipment', label: '出运', state: 'now', caption: tidyCaption(ui`已离港 ${num(ship.departed)} / ${num(line.qty)} ${unit}`), target: { view: 'shipments', id: ship.shipments[0].id } };
    if (order.governance?.contract.kind === 'internal') {
      const materialRows = order.governance.contract.internalSupply ? materialDeliveryRows(state).filter(row => !!row.delivery.allocationId && row.outstanding !== '0' && state.fulfillment.purchases.find(p => p.id === row.purchaseId)?.lineId === line.id) : [];
      const rows = (state.internalDeliveries || []).filter(row => row.lineId === line.id && !row.cancelled), totals = rows.map(internalDeliveryTotals);
      const acceptedScaled = order.governance.contract.internalSupply ? materialRows.reduce((sum, row) => sum + toScaledQty(Number(row.accepted)), 0) : totals.reduce((sum, row) => sum + toScaledQty(row.accepted), 0);
      const pendingScaled = order.governance.contract.internalSupply ? materialRows.reduce((sum, row) => sum + toScaledQty(Number(row.pending)), 0) : totals.reduce((sum, row) => sum + toScaledQty(row.pending), 0);
      const rejectedScaled = order.governance.contract.internalSupply ? materialRows.reduce((sum, row) => sum + Math.max(0, toScaledQty(Number(row.rejected)) - toScaledQty(Number(row.returned))), 0) : totals.reduce((sum, row) => sum + Math.max(0, toScaledQty(row.rejected) - toScaledQty(row.returned)), 0);
      const accepted = acceptedScaled / QTY_SCALE;
      directFinal = { key: 'shipment', label: '内部交付', state: acceptedScaled >= toScaledQty(line.qty) ? 'done' : rejectedScaled > 0 ? 'blocked' : acceptedScaled > 0 || pendingScaled > 0 ? 'now' : 'todo', caption: rejectedScaled > 0 ? '待处理拒收' : tidyCaption(ui`已接收 ${num(accepted)} / ${num(line.qty)} ${unit}`), target: { view: 'orders/detail', id: order.id } };
    }
    return [directMaterial, directCompletion, directInspection, directFinal];
  }

  const pp: LineStage = (() => {
    const base = { key: 'pp' as const, label: fabric ? '先锋样' : '产前样' };
    if (!isOrderLineSampleRoleRequired(order.type, line.sampleGate, fabric ? 'pioneer' : 'pp')) {
      return { ...base, state: 'done', caption: '已豁免' };
    }
    const requirements = jobs.flatMap(job => productionSampleRequirements(state, job, fabric ? 'pioneer' : 'pp'));
    if (requirements.length && requirements.every(row => row.ok)) return { ...base, state: 'done', caption: '已认可' };
    const pending = requirements.find(row => !row.ok);
    if (!pending || pending.reason === '未登记') return { ...base, state: 'todo', caption: uiText(`未登记${sampleName}`), target: { view: 'samples' } };
    const blocked = ['QC未通过', '未采用'].includes(pending.reason);
    return { ...base, state: blocked ? 'blocked' : 'now', caption: pending.reason === 'QC未通过' ? `${sampleName}未通过` : pending.reason,
      target: pending.taskId ? { view: 'qc-workbench', id: pending.taskId } : { view: 'samples', id: pending.sampleId } };
  })();
  // 面辅料 / 坯布·染整：来源为本条目的采购
  const purchases = (f?.purchases || []).filter(purchase => purchase.lineId === line.id && purchase.state !== 'cancelled' && (fabric || purchase.kind === 'material'));
  const material: LineStage = (() => {
    const base = { key: 'material' as const, label: fabric ? '坯布 / 染整' : '面辅料' };
    if (!fabric && line.fulfillmentMode === 'full_package') {
      const packages=state.fulfillment.purchases.filter(p=>p.lineId===line.id&&p.kind==='finished'&&p.state!=='cancelled');
      if(packages.length){
        const approved=packages.every(p=>p.state==='approved');
        // Full-package materials are checked at the source branch's production release;
        // waiting for finished-goods receipt here leaves completed orders at materials.
        const waiting=packages.find(p=>{
          const branches=jobs.filter(job=>job.sourcePurchaseId===p.id);
          return !branches.length||branches.some(job=>!f.productionFacts.some(fact=>fact.productionId===job.id&&fact.release));
        });
        return {...base,state:approved?(waiting?'now':'done'):'todo',caption:approved?'供应商包工包料':'全包成品采购待批准',target:{view:'procurement',id:(waiting||packages[0]).id}};
      }
      if(!state.internalFabricAllocations?.some(a=>a.lineId===line.id&&a.status==='active')&&!state.fulfillment.purchases.some(p=>p.lineId===line.id&&p.kind==='processing'&&p.state!=='cancelled'))return {...base,state:'todo',caption:'待建全包成品采购',target:{view:'procurement'}};
      const allocation = state.internalFabricAllocations?.find(row => row.lineId === line.id && row.status === 'active');
      if (!allocation) return { ...base, state: 'todo', caption: '待分配主料', target: { view: 'orders/detail', id: order.id } };
      const confirmedScaled = materialDeliveryRows(state).filter(row => row.delivery.allocationId === allocation.id && row.delivery.allocationRevision === allocation.revision).reduce((total, row) => total + toScaledQty(Number(row.accepted)), 0);
      const shortClosedScaled = allocation.shortClosure ? toScaledQty(Number(allocation.shortClosure.quantity)) : 0;
      if (confirmedScaled + shortClosedScaled < toScaledQty(Number(allocation.metres))) return { ...base, state: 'now', caption: '内供待交接', target: { view: 'orders/detail', id: allocation.fabricOrderId } };
      if (!purchases.length && line.cmtIncludedItems?.includes('trims') && line.cmtIncludedItems.includes('packaging')) return { ...base, state: 'done', caption: '内供已交接' };
    }
    if (!purchases.length) return { ...base, state: 'todo', caption: uiText('未建采购') };
    const rejected = purchases.find(purchase => purchase.state === 'rejected');
    if (rejected) return { ...base, state: 'blocked', caption: '采购被退回', reason: `${rejected.code} 审批被退回，需要修改后重新提交。`, target: { view: 'procurement', id: rejected.id } };
    const approved = purchases.filter(purchase => purchase.state === 'approved'), arrived = approved.filter(purchase => purchase.received >= purchase.quantity);
    if (approved.length === purchases.length && arrived.length === purchases.length) return { ...base, state: 'done', caption: `${purchases.length} 张已到齐` };
    if (fabric && approved.length === purchases.length && jobs.length > 0 && jobs.every(job => f?.productionFacts?.some(fact => fact.productionId === job.id && (fact.release || fact.completion)))) {
      const allCompleted = jobs.every(job => f?.productionFacts?.some(fact => fact.productionId === job.id && fact.completion));
      return { ...base, state: 'done', caption: uiText(allCompleted ? '采购已批 · 已完工' : '采购已批 · 已进生产') };
    }
    return { ...base, state: 'now', caption: `${approved.length} / ${purchases.length} 已批 · ${arrived.length} 到齐`, target: { view: 'procurement', id: (purchases.find(purchase => purchase.state !== 'approved' || purchase.received < purchase.quantity) || purchases[0]).id } };
  })();
  const cut: LineStage = (() => {
    const base = { key: 'cut' as const, label: '开裁' };
    if (!jobs.length) return { ...base, state: 'todo', caption: uiText('未开立生产') };
    const held = jobs.find(job => f?.productionFacts?.some(fact => fact.productionId === job.id && fact.hold));
    if (held) return { ...base, state: 'blocked', caption: '已暂停', target: { view: 'production-board', id: held.id } };
    const intakeJob=jobs.find(job=>activeProductionIntake(state,job.id));
    if(intakeJob){const observation=productionObservation(state,intakeJob.id);return {...base,state:'now',caption:'线下在制 · '+(observation?.stage?observedProductionStages(order.type)[observation.stage]:'工序待核'),target:{view:'production-board',id:intakeJob.id}};}
    const waiting = jobs.find(job => !f?.productionFacts?.some(fact => fact.productionId === job.id && fact.release));
    if (waiting) return { ...base, state: 'now', caption: '待放行', target: { view: 'production-board', id: waiting.id } };
    if (jobs.some(job => job.col === 'cut')) return { ...base, state: 'now', caption: `${jobs.filter(job => job.col === 'cut').length} 个分支开裁中`, target: { view: 'production-board', id: jobs.find(job => job.col === 'cut')!.id } };
    return { ...base, state: 'done', caption: `${jobs.length} 个分支已开裁` };
  })();
  const qcTasks = (f?.qcTasks || []).filter(task => (task.kind === 'production' || task.kind === 'patrol') && task.source.kind === 'orderLine' && task.source.lineId === line.id);
  const inspection: LineStage = (() => {
    const base = { key: 'inspection' as const, label: '生产检验' };
    if (!qcTasks.length) {
      if (!fabric) return { ...base, state: 'todo', caption: uiText('未发起检验') };
      // 开立分支不等于量产；只读取实际放行与完工事实。
      const running = jobs.filter(job => job.col !== 'done');
      if (!jobs.length) return { ...base, state: 'todo', caption: uiText('未开立生产') };
      const held = jobs.find(job => f?.productionFacts?.some(fact => fact.productionId === job.id && fact.hold));
      if (held) return { ...base, state: 'blocked', caption: '已暂停', target: { view: 'production-board', id: held.id } };
      const waiting = jobs.find(job => !f?.productionFacts?.some(fact => fact.productionId === job.id && fact.release));
      if (waiting) return { ...base, state: 'now', caption: '待放行', target: { view: 'production-board', id: waiting.id } };
      if (running.length) return { ...base, state: 'now', caption: `生产中 · ${running.length} 个分支 · 未发起检验`, target: { view: 'production-board', id: running[0].id } };
      return { ...base, state: 'now', caption: '生产已完成 · 未发起检验', target: { view: 'production-board', id: jobs[0].id } };
    }
    const nok = qcTasks.find(task => task.state === 'blocked' || (reportOf(task)?.result === 'reject' && !task.businessContinued));
    if (nok) return { ...base, state: 'blocked', caption: 'QC NOK', reason: `${nok.code} 结论 NOK，需要暂停、由 QC 复验后经业务确认恢复。`, target: { view: 'qc-workbench', id: nok.id, ...(nok.kind === 'patrol' ? { section: 'patrol' } : {}) } };
    const waiting = qcTasks.find(task => task.state === 'awaiting_business');
    if (waiting) return { ...base, state: 'blocked', caption: '待业务恢复', reason: `${waiting.code} 复检已出结论，须由业务核对后明确继续。`, target: { view: 'qc-workbench', id: waiting.id, ...(waiting.kind === 'patrol' ? { section: 'patrol' } : {}) } };
    const passed = qcTasks.filter(task => { const result = reportOf(task)?.result; return result === 'pass' || result === 'conditional' || !!task.businessContinued; });
    const covered = jobs.length > 0 && jobs.every(job => fulfillmentProductionQcPassed(state, job));
    if (covered) return { ...base, state: 'done', caption: '全部分支 OK' };
    const nextQc = qcTasks.find(task => !passed.includes(task)) || qcTasks[0];
    return { ...base, state: 'now', caption: `${passed.length} / ${qcTasks.length} 已出结论`, target: { view: 'qc-workbench', id: nextQc.id, ...(nextQc.kind === 'patrol' ? { section: 'patrol' } : {}) } };
  })();
  const facts = jobs.map(job => (f?.productionFacts || []).find(fact => fact.productionId === job.id)?.completion).filter(Boolean) as Array<{ quantity: number }>;
  const done = facts.reduce((sum, fact) => sum + toScaledQty(fact.quantity), 0) / QTY_SCALE;
  const completion: LineStage = !jobs.length || !facts.length ? { key: 'completion', label: fabric ? '完工' : '完工登记', state: 'todo', caption: uiText('未登记完工') }
    : { key: 'completion', label: fabric ? '完工' : '完工登记', state: facts.length === jobs.length ? 'done' : 'now', caption: tidyCaption(isEn ? `${num(done)} ${unit} completed` : `${num(done)} ${unit} 已完工`) };
  const ship = lineShipping(state, line);
  const preShipPending = (() => {
    if (!jobs.length || isLineDepartedComplete(ship.departed, line.qty)) return null;
    if (fabric && isOrderLineSampleRoleRequired('fabric', line.sampleGate, 'head')) {
      const headPending = jobs.flatMap(job => productionSampleRequirements(state, job, 'head')).find(row => !row.ok);
      if (headPending) return { roleLabel: '匹头样', req: headPending };
    }
    const shipId = ship.shipments.find(row => row.state !== 'departed')?.id;
    const shipPending = jobs.flatMap(job => productionSampleRequirements(state, job, 'shipping', shipId)).find(row => !row.ok);
    if (shipPending) return { roleLabel: '船样', req: shipPending };
    return null;
  })();
  const departedShipments = ship.shipments.filter(row => row.state === 'departed');
  const allDelivered = departedShipments.length > 0 && departedShipments.every(row => !!row.delivered);
  const allArrived = departedShipments.length > 0 && departedShipments.every(row => !!row.arrival);
  const shipment: LineStage = !ship.planned
    ? { key: 'shipment', label: '出运', state: 'todo', caption: completion.state === 'done' && preShipPending ? (isEn ? `Awaiting ${uiText(preShipPending.roleLabel)} (${uiText(preShipPending.req.reason)})` : `待${preShipPending.roleLabel}（${preShipPending.req.reason}）`) : uiText('未排出运'), target: completion.state === 'done' && preShipPending ? (preShipPending.req.taskId ? { view: 'qc-workbench', id: preShipPending.req.taskId } : { view: 'samples', id: preShipPending.req.sampleId }) : undefined }
    : isLineDepartedComplete(ship.departed, line.qty)
      ? { key: 'shipment', label: '出运', state: 'done', caption: allDelivered ? tidyCaption(ui`客户已签收 ${num(ship.departed)} ${unit}`) : allArrived ? tidyCaption(ui`已到港 ${num(ship.departed)} ${unit}`) : tidyCaption(ui`已离港 ${num(ship.departed)} / ${num(line.qty)} ${unit}`), target: { view: 'shipments', id: ship.shipments[0].id } }
      : { key: 'shipment', label: '出运', state: 'now', caption: preShipPending ? tidyCaption(isEn ? `Scheduled ${num(ship.planned)} ${unit} · awaiting ${uiText(preShipPending.roleLabel)}` : `已排 ${num(ship.planned)} ${unit} · 待${preShipPending.roleLabel}`) : tidyCaption(ui`已离港 ${num(ship.departed)} / ${num(line.qty)} ${unit}`), target: { view: 'shipments', id: ship.shipments[0].id } };
  let finalStage=shipment;
  if(order.governance?.contract.kind==='internal'){
    const materialRows=order.governance.contract.internalSupply?materialDeliveryRows(state).filter(row=>!!row.delivery.allocationId&&row.outstanding!=='0'&&state.fulfillment.purchases.find(p=>p.id===row.purchaseId)?.lineId===line.id):[];
    const rows=(state.internalDeliveries||[]).filter(row=>row.lineId===line.id&&!row.cancelled),totals=rows.map(internalDeliveryTotals);
    const acceptedScaled=order.governance.contract.internalSupply?materialRows.reduce((sum,row)=>sum+toScaledQty(Number(row.accepted)),0):totals.reduce((sum,row)=>sum+toScaledQty(row.accepted),0);
    const pendingScaled=order.governance.contract.internalSupply?materialRows.reduce((sum,row)=>sum+toScaledQty(Number(row.pending)),0):totals.reduce((sum,row)=>sum+toScaledQty(row.pending),0);
    const rejectedScaled=order.governance.contract.internalSupply?materialRows.reduce((sum,row)=>sum+Math.max(0,toScaledQty(Number(row.rejected))-toScaledQty(Number(row.returned))),0):totals.reduce((sum,row)=>sum+Math.max(0,toScaledQty(row.rejected)-toScaledQty(row.returned)),0);
    const accepted=acceptedScaled/QTY_SCALE;
    finalStage={key:'shipment',label:'内部交付',state:acceptedScaled>=toScaledQty(line.qty)?'done':rejectedScaled>0?'blocked':acceptedScaled>0||pendingScaled>0?'now':'todo',caption:rejectedScaled>0?'待处理拒收':tidyCaption(ui`已接收 ${num(accepted)} / ${num(line.qty)} ${unit}`),target:{view:'orders/detail',id:order.id}};
  }
  return fabric ? [material, pp, inspection, completion, finalStage] : [pp, material, cut, inspection, completion, finalStage];
}

/** 先显示当前受阻；已足量离港显示出运完成，未登记的上游事实保持原状。 */
export function currentLineStage(stages: LineStage[]): LineStage | null {
  const blocked = stages.find(stage => stage.state === 'blocked');
  if (blocked) return blocked;
  if (stages.some(stage => stage.key === 'shipment' && stage.state === 'done')) return null;
  return stages.find(stage => stage.state !== 'done') || null;
}

/** 列表上的订单提醒：待业务动作、QC NOK、待出运条目数。 */
export function orderLineFlags(state: MistState, order: MistOrder) {
  const lines = state.orderLines.filter(line => line.orderId === order.id), tracks = lines.map(line => ({ line, stages: lineStages(state, order, line) }));
  const business = (state.fulfillment?.qcTasks || []).filter(task => task.state === 'awaiting_business' && task.source.kind === 'orderLine' && task.source.orderId === order.id).length;
  const nok = tracks.filter(track => track.stages.find(stage => stage.key === 'inspection')?.caption === 'QC NOK').length;
  const remaining = tracks.filter(track => { const completion = track.stages.find(stage => stage.key === 'completion'), shipment = track.stages.find(stage => stage.key === 'shipment'); return completion?.state !== 'todo' && shipment?.state !== 'done'; }).length;
  return { tracks, business, nok, toShip:order.governance?.contract.kind==='internal'?0:remaining,toDeliver:order.governance?.contract.kind==='internal'?remaining:0 };
}
