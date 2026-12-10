/**
 * 行级数据范围（含服务端专用目标推导）。
 * 纯前端核心（applyDataScope / scopedVisibility 等）位于 ./mistDataScopeCore，
 * 避免前端主壳静态引入 mistInternalFabric / mistFulfillment / mistProductionSamples。
 */
import type { MistState } from './mistWorkspace';
import {
  garmentMaterialBlocker,
  internalFabricCandidates,
  materialDeliveryRequired,
  materialDeliveryRows,
  materialDeliveryTargets,
  materialReceiverIds,
  type InternalFabricCandidate,
  type MaterialDeliveryRow,
} from './mistInternalFabric';
import { productionSampleRequirements, type ProductionSampleRequirement } from './mistProductionSamples';
import { scopedVisibility, type MistDataScope } from './mistDataScopeCore';

export * from './mistDataScopeCore';

export type ScopedMaterialIssueTargets = Record<string, ReturnType<typeof materialDeliveryTargets>>;
export type ScopedMaterialDeliveryTargets = Record<string, ReturnType<typeof materialDeliveryTargets>>;
export type ScopedSampleGate = Pick<ProductionSampleRequirement, 'key' | 'label' | 'ok' | 'reason' | 'taskId' | 'sampleId'>;
export type ScopedFabricAccess = Record<string, { candidates: InternalFabricCandidate[]; blocker: string; deliveries: MaterialDeliveryRow[]; sampleRequirements: Record<string, ScopedSampleGate[]> }>;

/** Exact recipient's own garment lines and source records explicitly addressed to them. */
export function scopedFabricAccess(state: MistState, scope: MistDataScope, actorId: string, actorName: string, includeSampleGates = false): ScopedFabricAccess {
  const visible = scopedVisibility(state, scope, false), members = (state.members || []).map(m => ({ id: m.userId, name: m.name, active: true, groups: state.memberGroups?.find(g => g.userId === m.userId)?.groups || [] }));
  const context = { actorId, actorName, members }, result: ScopedFabricAccess = {};
  for (const order of state.orders.filter(o => o.type === 'garment' && o.ownerId === actorId && visible.get('orders')!.has(o.id))) for (const line of state.orderLines.filter(l => l.orderId === order.id)) {
    let candidates: InternalFabricCandidate[] = []; try { candidates = internalFabricCandidates(state, order.id, line.id, context).filter(c => state.orders.find(o => o.id === c.fabricOrderId)?.governance?.contract.internalSupply?.receiverId === actorId); } catch { continue; }
    const deliveries = materialDeliveryRows(state).filter(r => r.delivery.orderId === order.id && r.delivery.lineId === line.id && materialReceiverIds(state, r).includes(actorId)).map(r => ({ ...r, sourcePurchaseCode: state.fulfillment.purchases.find(p => p.id === r.purchaseId)?.code }));
    const sampleRequirements = includeSampleGates ? Object.fromEntries(state.productions.filter(p => p.orderId === order.id && p.lineId === line.id && !p.closed).map(p => [p.id, productionSampleRequirements(state, p, 'pp').map(r => ({ key: r.key, label: r.label, ok: r.ok, reason: r.ok && r.evidence?.result === 'conditional' ? '有保留通过' : r.reason, ...(r.taskId && visible.get('fulfillment.qcTasks')!.has(r.taskId) ? { taskId: r.taskId } : {}), ...(r.sampleId && visible.get('fulfillment.samples')!.has(r.sampleId) ? { sampleId: r.sampleId } : {}) }))])) : {};
    result[line.id] = { candidates, blocker: garmentMaterialBlocker(state, order.id, line.id, context), deliveries, sampleRequirements };
  }
  return result;
}

/** Only actionable destinations already allocated to writable source stock; no target order or price data. */
export function scopedMaterialIssueTargets(state: MistState, scope: MistDataScope): ScopedMaterialIssueTargets {
  const visible = scopedVisibility(state, scope, false).get('fulfillment.stock')!, result: ScopedMaterialIssueTargets = {};
  for (const stock of state.fulfillment?.stock || []) {
    if (!visible.has(stock.id) || !stock.purchaseId || !materialDeliveryRequired(state, stock.purchaseId)) continue;
    const targets = materialDeliveryTargets(state, stock.purchaseId, stock.id);
    if (targets.length) result[stock.id] = targets;
  }
  return result;
}

/** Direct handoffs need the same minimal destinations, keyed by a writable source purchase rather than stock. */
export function scopedMaterialDeliveryTargets(state: MistState, scope: MistDataScope): ScopedMaterialDeliveryTargets {
  const visible = scopedVisibility(state, scope, false).get('fulfillment.purchases')!, result: ScopedMaterialDeliveryTargets = {};
  for (const purchase of state.fulfillment?.purchases || []) {
    if (!visible.has(purchase.id) || purchase.state !== 'approved' || !purchase.offlineSend || !purchase.supplierConfirmation || !materialDeliveryRequired(state, purchase.id)) continue;
    result[purchase.id] = materialDeliveryTargets(state, purchase.id);
  }
  return result;
}
