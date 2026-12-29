/**
 * 行级数据范围（公司-部门-小组与数据范围 §2，P3）。
 *
 * 可见业务记录 = 本人（及作为部门领导：本部门与下级部门在职成员）负责或经手的业务 ∪ 所在小组协作范围；
 * 岗位为全公司范围者（老板/管理员/财务/QC/后勤等）不经过本模块。两类来源都按同一条业务链推导（mistTeamScope）：
 * 向下全覆盖、向上只读、订单下游随订单。
 *
 * 档案是公司共享资料（R6）：客户、联系人、供应商、产品、季节、趋势、展会、活动、看册、面料寻样等不裁剪。
 * 营销与季节类共享资料仅按模块权限控制；财务来源按可证明的业务关系裁剪，银行及外汇全局资料仅供全公司岗位。
 */
import type { MistState } from './mistWorkspace';
import { crmCalendarTaskLinks } from './mistCrmCalendar';
import type { OrderCostState } from './mistOrderCost';
import { buildTeamScopeGraph, resolveTeamScope, type MistTeamScope, type TeamScopeRef } from './mistTeamScope';
import { mistInvoiceCustomerId, mistPayerMatchesCustomer } from './mistOpeningBalance';
import { mistMoneyMinor } from './mistWorkspacePure';
import { customerReceiptUnappliedMinor } from './mistOrderFunding';
import { materialDeliveryRows, materialReceiverIds } from './mistInternalFabricRead';

/** 受限账号的数据范围：账号集合为本人 + 部门领导所辖成员；teamIds 为本人所在的在用小组；managedTeamIds 为受限 hr:write 主管所辖部门的小组。 */
export type MistDataScope = { actorId?: string; userIds: string[]; teamIds: string[]; managedTeamIds?: string[]; lines?: Array<'fabric' | 'garment'> };

/** 受行级范围裁剪的集合（路径 = 状态内位置）。写入校验也只对这些集合生效。 */
export const SCOPED_COLLECTIONS = [
  'crm.opportunities', 'crm.followUps', 'devs', 'drafts', 'versions', 'rounds', 'market.quotations', 'orders', 'orderLines',
  'productions', 'invoices', 'allocations', 'receipts', 'internalFabricAllocations', 'internalDeliveries',
  'fulfillment.purchases', 'fulfillment.receipts', 'fulfillment.stock', 'fulfillment.stockMovements', 'fulfillment.stockCounts', 'fulfillment.stockTransfers', 'fulfillment.returnReceipts', 'fulfillment.receivedRecords', 'fulfillment.documents', 'fulfillment.qcTasks', 'fulfillment.qcReports', 'fulfillment.samples', 'fulfillment.sampleMovements',
  'fulfillment.packing', 'fulfillment.shipments', 'fulfillment.customs', 'fulfillment.shippingTerms', 'fulfillment.shippingPlans', 'fulfillment.productionFacts',
  'platform.pricing', 'platform.fabricCostSnapshots', 'platform.risks', 'platform.claims', 'platform.claimGoods', 'platform.credits', 'platform.creditApplications', 'platform.boms', 'platform.invoiceDrafts', 'platform.assistantDrafts',
  'orderFunding.assignments', 'rfqs', 'sampleRequests', 'letterOfCredits', 'customerStatements',
  'payments', 'financeReversals', 'bankAccounts', 'fxRecords', 'fxRevaluations', 'exportRebate.claims', 'orderCosts.expenses',
  'payables.bills', 'payables.payments', 'payables.allocations', 'payables.plans', 'payables.requests', 'payables.reversals', 'payables.settlements', 'payables.deductions', 'payables.prepaymentMoves',
] as const;
export type ScopedCollection = typeof SCOPED_COLLECTIONS[number];
export type ScopedVisibility = Map<string, Set<string>>;
export type ScopedFabricDestinations = Record<string,Array<{allocationId:string;orderCode:string;lineStyle:string;lineName:string}>>;

/** Source handlers need exact allocation identifiers, not the garment contract or write access. */
export function scopedFabricDestinations(state:MistState,scope:MistDataScope):ScopedFabricDestinations {
 const visible=scopedVisibility(state,scope,false),result:ScopedFabricDestinations={};
 const sources=new Set(state.orders.filter(o=>o.type==='fabric'&&o.governance?.contract.kind==='internal'&&o.governance.contract.internalSupply&&visible.get('orders')!.has(o.id)).map(o=>o.id));
 const orders=new Map(state.orders.filter(o=>o.type==='garment').map(o=>[o.id,o])),lines=new Map(state.orderLines.map(line=>[line.id,line]));
 for(const row of state.internalFabricAllocations??[]){
  if(row.status!=='active'||!sources.has(row.fabricOrderId)||!visible.get('orderLines')!.has(row.fabricLineId))continue;
  const sourceLine=lines.get(row.fabricLineId),order=orders.get(row.orderId),line=lines.get(row.lineId);
  if(sourceLine?.orderId!==row.fabricOrderId||!order||line?.orderId!==order.id)continue;
  (result[row.fabricLineId]??=[]).push({allocationId:row.id,orderCode:order.code,lineStyle:line.style,lineName:line.name});
 }
 return result;
}

/** Proof files addressed to the exact current garment receiver; source contracts and quotes stay private. */
export function scopedMaterialDeliveryFileIds(state:MistState,scope:MistDataScope,actorId:string):Set<string> {
  const orders=scopedVisibility(state,scope,false).get('orders')!;
  return new Set(materialDeliveryRows(state).filter(row=>{
    const order=state.orders.find(o=>o.id===row.delivery.orderId);
    return row.kind==='direct'&&order?.type==='garment'&&order.ownerId===actorId&&orders.has(order.id)&&state.orderLines.some(l=>l.id===row.delivery.lineId&&l.orderId===order.id)&&materialReceiverIds(state,row).includes(actorId);
  }).flatMap(row=>row.fileIds||[]));
}
const HIDDEN_FILES = Symbol('scoped-hidden-files');
export const scopedHiddenFiles = (state: MistState): Set<string> => (state as any)[HIDDEN_FILES] ?? new Set<string>();

const get = (state: any, path: string): any[] => { const [a, b] = path.split('.'); const value = b ? state?.[a]?.[b] : state?.[a]; return Array.isArray(value) ? value : []; };
/** 行的主键：多数集合用 id；少数没有 id 的按其来源键识别。 */
export const rowKey = (path: string, row: any): string => path === 'fulfillment.shippingTerms' ? row?.orderId : path === 'fulfillment.productionFacts' ? row?.productionId : row?.id;

/** 计算受限账号在当前状态下可见的记录编号（按集合）。 */
export function scopedVisibility(state: MistState, scope: MistDataScope, includeReadonly = true): ScopedVisibility {
  const users = new Set(scope.userIds), graph = buildTeamScopeGraph(state);
  const ownedCustomers = new Set((state.customers ?? []).filter(c => users.has(c.ownerId)).map(c => c.id));
  // 本人锚点：负责人是本人（或所辖成员）的商机、开发案、订单，及跟进人是本人的客户名下的商机、开发案、报价、订单。
  const picks: TeamScopeRef[] = [];
  for (const o of state.crm?.opportunities ?? []) if (users.has(o.ownerId) || ownedCustomers.has(o.customerId)) picks.push({ kind: 'opportunity', id: o.id });
  for (const d of state.devs ?? []) if (users.has(d.ownerId) || ownedCustomers.has(d.customerId)) picks.push({ kind: 'development', id: d.id });
  for (const q of state.market?.quotations ?? []) if (ownedCustomers.has(q.customerId)) picks.push({ kind: 'quotation', id: q.id });
  for (const o of state.orders ?? []) if (users.has(o.ownerId) || ownedCustomers.has(o.customerId)) picks.push({ kind: 'order', id: o.id });
  const teams = new Set(scope.teamIds), resolutions = [resolveTeamScope(state, { conditions: [], picks, exclusions: [] }, graph)];
  for (const team of (state.teamScopes ?? []) as MistTeamScope[]) if (teams.has(team.teamId)) resolutions.push(resolveTeamScope(state, team, graph));
  if (scope.lines?.length) resolutions.push(resolveTeamScope(state, { conditions: scope.lines.map(line => ({ id: `line-${line}`, line })), picks: [], exclusions: [] }, graph));
  const collaboratingOrders = new Set(resolutions.flatMap(result => [...result.collaborate].filter(id => id.startsWith('order:')).map(id => id.slice(6))));
  const collaboratingDevs = new Set(resolutions.flatMap(result => [...result.collaborate].filter(id => id.startsWith('development:')).map(id => id.slice(12))));
  const out: ScopedVisibility = new Map(SCOPED_COLLECTIONS.map(path => [path, new Set<string>()]));
  const add = (path: string, id: unknown) => { if (typeof id === 'string' && id) out.get(path)!.add(id); };
  const nodePath = { opportunity: 'crm.opportunities', development: 'devs', quotation: 'market.quotations', order: 'orders' } as const;
  for (const r of resolutions) {
    for (const key of [...r.collaborate, ...(includeReadonly ? r.readonly : [])]) { const node = graph.nodes.get(key); if (node) add(nodePath[node.kind], node.id); }
    for (const [path, ids] of Object.entries(r.records)) if (out.has(path)) for (const id of ids) add(path, id);
  }
  const f: any = state.fulfillment ?? {}, p: any = state.platform ?? {};
  const orders = out.get('orders')!, devs = out.get('devs')!, has = (path: string, id: unknown) => typeof id === 'string' && out.get(path)!.has(id);
  for (const row of state.orderLines ?? []) if (orders.has(row.orderId)) add('orderLines', row.id);
  for(const row of state.internalDeliveries??[])if(orders.has(row.orderId)||includeReadonly&&users.has(row.receiverId))add('internalDeliveries',row.id);
  // The source team needs its committed metres to avoid allocating them twice.
  // This is read-only reachability: it must not grant edits to the target allocation/order.
  if (includeReadonly) for (const row of state.internalFabricAllocations ?? []) if (orders.has(row.fabricOrderId)) add('internalFabricAllocations', row.id);
  for (const draft of state.drafts ?? []) if (users.has(draft.ownerId ?? '') || users.has(draft.values?.requesterId ?? '') || !!draft.values?.sourceDevId && collaboratingDevs.has(draft.values.sourceDevId)) add('drafts', draft.id);
  for (const row of state.versions ?? []) if (devs.has(row.devId)) add('versions', row.id);
  for (const row of state.rounds ?? []) if (devs.has(row.devId)) add('rounds', row.id);
  for (const row of state.rfqs ?? []) if (!row.orderId && row.devId && devs.has(row.devId)) add('rfqs', row.id);
  // Development billing has no sales order. Follow its exact source development,
  // including read-only upstream reachability, without sharing all customer AR.
  for (const row of state.invoices ?? []) if (row.devId && devs.has(row.devId)) add('invoices', row.id);
  // A standalone opening receivable belongs directly to the customer. Seeing one
  // of that customer's orders or upstream records does not grant this balance.
  for (const invoice of state.invoices ?? []) {
    if (invoice.opening && !invoice.orderId && !invoice.devId && !invoice.sampleRequestId && invoice.customerId && ownedCustomers.has(invoice.customerId)) {
      add('invoices', invoice.id);
    }
  }
  // Establish request-backed invoices before deriving their allocations and collection records.
  for (const row of get(state, 'sampleRequests')) if (ownedCustomers.has(row.customerId) || users.has(row.requesterId) || row.orderId && orders.has(row.orderId)) add('sampleRequests', row.id);
  for (const row of state.invoices ?? []) if (row.sampleRequestId && has('sampleRequests', row.sampleRequestId)) add('invoices', row.id);
  for (const row of state.allocations ?? []) if (has('invoices', row.invoiceId)) add('allocations', row.id);
  for (const row of f.qcTasks ?? []) if (row.source?.kind === 'version' && devs.has(row.source.devId)) add('fulfillment.qcTasks', row.id);
  for (const row of f.qcReports ?? []) if (has('fulfillment.qcTasks', row.taskId)) add('fulfillment.qcReports', row.id);
  // A manual physical sample has no customer/order/development edge. Anchor only
  // to trusted registering IDs and exact persisted borrower IDs, including returned
  // loans for traceability. Display names and non-manual source chains add no reachability.
  const handledManualSamples=new Set((f.sampleMovements??[]).filter((move:any)=>move.kind==='lend'&&typeof move.borrowerId==='string'&&users.has(move.borrowerId)).map((move:any)=>move.sampleId));
  for (const row of f.samples ?? []) { const s = row.source; if (s?.kind === 'version' && devs.has(s.devId) || s?.kind==='developmentIncoming'&&collaboratingDevs.has(s.devId) || s?.kind === 'orderLine' && collaboratingOrders.has(s.orderId) || s?.kind === 'manual'&&(users.has(row.registeredById)||handledManualSamples.has(row.id))) add('fulfillment.samples', row.id); }
  for (const row of f.shipments ?? []) if (row.lines?.some((line: any) => collaboratingOrders.has(line.orderId))) add('fulfillment.shipments', row.id);
  const fullShipments = new Set((f.shipments ?? []).filter((row: any) => row.lines?.length && row.lines.every((line: any) => collaboratingOrders.has(line.orderId))).map((row: any) => row.id));
  for (const row of f.customs ?? []) if (fullShipments.has(row.shipmentId)) add('fulfillment.customs', row.id);
  for (const row of f.documents ?? []) if (fullShipments.has(row.shipmentId)) add('fulfillment.documents', row.id);
  for (const row of f.shippingTerms ?? []) if (collaboratingOrders.has(row.orderId)) add('fulfillment.shippingTerms', row.orderId);
  for (const row of f.shippingPlans ?? []) if (row.lines?.length && row.lines.every((line: any) => collaboratingOrders.has(line.orderId))) add('fulfillment.shippingPlans', row.id);
  for (const row of f.productionFacts ?? []) if (has('productions', row.productionId)) add('fulfillment.productionFacts', row.productionId);
  for (const row of p.creditApplications ?? []) if (has('platform.credits', row.creditId)) add('platform.creditApplications', row.id);
  for (const row of f.sampleMovements ?? []) if (has('fulfillment.samples', row.sampleId)) add('fulfillment.sampleMovements', row.id);
  for (const row of f.returnReceipts ?? []) if (has('platform.claims', row.claimId)) add('fulfillment.returnReceipts', row.id);
  for (const row of f.receivedRecords ?? []) if (has('platform.claimGoods', row.goodsId)) add('fulfillment.receivedRecords', row.id);
  for (const row of f.stockMovements ?? []) if (has('fulfillment.stock', row.stockId)) {
    const stock=(f.stock ?? []).find((item:any)=>item.id===row.stockId),allocation=(state.internalFabricAllocations ?? []).find(item=>item.id===row.materialDelivery?.allocationId);
    const ownSupply=!!allocation && allocation.fabricOrderId===stock?.orderId && allocation.fabricLineId===stock?.lineId && allocation.orderId===row.materialDelivery?.orderId && allocation.lineId===row.materialDelivery?.lineId;
    if (!row.materialDelivery?.orderId || collaboratingOrders.has(row.materialDelivery.orderId) || ownSupply) add('fulfillment.stockMovements', row.id);
  }
  // Counts and transfers are visible only when every lot they touch is visible.
  for (const row of f.stockCounts ?? []) if (row.lines?.length && row.lines.every((line: any) => has('fulfillment.stock', line.stockId))) add('fulfillment.stockCounts', row.id);
  for (const row of f.stockTransfers ?? []) if (has('fulfillment.stock', row.stockId)) add('fulfillment.stockTransfers', row.id);
  for (const row of (state as MistState & { orderCosts?: OrderCostState }).orderCosts?.expenses ?? []) if (row.shares?.length && row.shares.every(share => collaboratingOrders.has(share.orderId))) add('orderCosts.expenses', row.id);

  for (const path of ['platform.boms', 'platform.invoiceDrafts'] as const) for (const row of get(state, path)) if (collaboratingOrders.has(row.orderId)) add(path, row.id);
  for (const draft of state.platform?.assistantDrafts ?? []) {
    if (draft.orderId ? collaboratingOrders.has(draft.orderId) : !!scope.actorId && draft.ownerId === scope.actorId) add('platform.assistantDrafts', draft.id);
  }
  // Pricing trials on a quotation line and reference costs on a development version follow that quotation / development.
  for (const row of get(state, 'platform.pricing')) if (row.quotationId && out.get('market.quotations')!.has(row.quotationId)) add('platform.pricing', row.id);
  // 面料工艺核价快照归属创建人（及所辖成员）或被当前可见定价试算关联引用的业务链，不跨团队开放。
  const linkedFabricCostSnapshots = new Set<string>();
  for (const row of get(state, 'platform.pricing')) {
    if (has('platform.pricing', row.id) && typeof row.fabricCostSnapshotId === 'string' && row.fabricCostSnapshotId) {
      linkedFabricCostSnapshots.add(row.fabricCostSnapshotId);
    }
  }
  for (const snap of get(state, 'platform.fabricCostSnapshots')) {
    if (typeof snap?.id === 'string' && snap.id && (Boolean(snap.createdById) && users.has(snap.createdById) || linkedFabricCostSnapshots.has(snap.id))) {
      add('platform.fabricCostSnapshots', snap.id);
    }
  }
  for (const row of get(state, 'platform.boms')) if (!row.orderId && row.devId && devs.has(row.devId)) add('platform.boms', row.id);
  // 客户跟进、客户级风险与对账单：与 Wave U2 保持同一收口——仅本人客户、小组显式授权客户、授权商机、
  // 已批准订单（或无 governance 历史订单）与已批准/已发送/已接受报价解锁客户级记录；
  // 仅在只读投影（includeReadonly === true）中，允许可见有效订单引用的上游开发案解锁其客户只读风险，
  // 禁止借自建未批草稿订单、未批报价或无关开发案越权读取他客风险与对账单。
  const customers = new Set(ownedCustomers);
  for (const team of (state.teamScopes ?? []) as MistTeamScope[]) {
    if (!teams.has(team.teamId)) continue;
    for (const cond of team.conditions ?? []) {
      if (typeof cond.customerId === 'string' && cond.customerId) customers.add(cond.customerId);
    }
  }
  for (const row of get(state, 'crm.opportunities')) {
    if (out.get('crm.opportunities')!.has(row.id) && row.customerId) customers.add(row.customerId);
  }
  const approvedVisibleOrders = new Set<string>();
  for (const row of get(state, 'orders')) {
    if (out.get('orders')!.has(row.id) && (!row.governance || row.governance.status === 'approved')) {
      approvedVisibleOrders.add(row.id);
      if (row.customerId) customers.add(row.customerId);
    }
  }
  for (const row of get(state, 'market.quotations')) {
    if (out.get('market.quotations')!.has(row.id) && row.customerId && row.approval?.status === 'approved') {
      customers.add(row.customerId);
    }
  }
  if (includeReadonly && approvedVisibleOrders.size > 0) {
    const referencedDevIds = new Set<string>();
    for (const row of get(state, 'orders')) {
      if (approvedVisibleOrders.has(row.id) && typeof row.sourceDevId === 'string' && row.sourceDevId) referencedDevIds.add(row.sourceDevId);
    }
    for (const line of state.orderLines ?? []) {
      const sourceDevId = (line as { sourceDevId?: unknown }).sourceDevId;
      if (approvedVisibleOrders.has(line.orderId) && typeof sourceDevId === 'string' && sourceDevId) referencedDevIds.add(sourceDevId);
    }
    for (const row of get(state, 'devs')) {
      if (devs.has(row.id) && referencedDevIds.has(row.id) && row.customerId) customers.add(row.customerId);
    }
  }
  // Customer / relation / orderless-invoice risks have no orderId. Follow their actual customer business
  // or visible source invoice, not the shared relation directory or a freely assigned risk owner.
  const knownCustomers = new Set((state.customers ?? []).map(row => row.id));
  for (const row of p.risks ?? []) {
    if (row.orderId) continue; // Order-bound risks retain the existing exact order scope.
    const source = row.source;
    if (source?.kind === 'invoice') {
      if (has('invoices', source.id)) add('platform.risks', row.id);
      continue;
    }
    const customerId = source?.kind === 'customer' ? source.id : source?.kind === 'relation' ? state.market?.relations?.find(relation => relation.id === source.id)?.customerId : undefined;
    if (customerId && knownCustomers.has(customerId) && customers.has(customerId)) add('platform.risks', row.id);
  }
  const linkedPath: Record<string, ScopedCollection> = {development:'devs',quotation:'market.quotations',order:'orders',opportunity:'crm.opportunities',invoice:'invoices'};
  for (const row of state.crm?.followUps ?? []) {
    const path = ownLookup(linkedPath, row.link?.kind);
    if (row.link?.id ? !!path && has(path, row.link.id) : ownedCustomers.has(row.customerId) || !!row.actorId && users.has(row.actorId)) add('crm.followUps', row.id);
  }
  for (const row of get(state, 'customerStatements')) if (customers.has(row.customerId)) add('customerStatements', row.id);
  // Financial source facts must be provably linked to visible business; mixed bills remain hidden until a safe partial view exists.
  const purchases = out.get('fulfillment.purchases')!, payables: any = state.payables ?? {};
  for (const bill of payables.bills ?? []) {
    const byPurchases = Array.isArray(bill.lines) && bill.lines.length > 0 && bill.lines.every((line: any) => purchases.has(line.purchaseId));
    const byExpense = typeof bill.expenseId === 'string' && bill.expenseId !== '' && has('orderCosts.expenses', bill.expenseId);
    if (byPurchases || byExpense) add('payables.bills', bill.id);
  }
  for (const row of payables.plans ?? []) if (purchases.has(row.purchaseId)) add('payables.plans', row.id);
  for (const row of payables.settlements ?? []) if (purchases.has(row.purchaseId)) add('payables.settlements', row.id);
  for (const row of payables.requests ?? []) {
    const hasPurchase = !!row.purchaseId, lines = Array.isArray(row.lines) ? row.lines : [];
    if ((hasPurchase || lines.length > 0) && (!hasPurchase || purchases.has(row.purchaseId)) && lines.every((line: any) => has('payables.bills', line.billId))) add('payables.requests', row.id);
  }
  for (const row of payables.payments ?? []) {
    const allocations = (payables.allocations ?? []).filter((item: any) => item.supplierPaymentId === row.id);
    const sourceVisible = row.purchaseId
      ? purchases.has(row.purchaseId)
      : row.requestId
        ? has('payables.requests', row.requestId)
        : row.planId
          ? has('payables.plans', row.planId)
          : row.settlementId
            ? has('payables.settlements', row.settlementId)
            : (allocations.length > 0 && allocations.every((item: any) => has('payables.bills', item.billId)));
    if (sourceVisible && allocations.every((item: any) => has('payables.bills', item.billId))) { add('payables.payments', row.id); add('payments', row.paymentId); }
  }
  for (const row of payables.allocations ?? []) if (has('payables.payments', row.supplierPaymentId) && has('payables.bills', row.billId)) add('payables.allocations', row.id);
  for (const row of payables.deductions ?? []) if (has('payables.bills', row.billId) && has('platform.claims', row.claimId)) add('payables.deductions', row.id);
  for (const row of payables.prepaymentMoves ?? []) if (purchases.has(row.purchaseId) && (!row.targetPurchaseId || purchases.has(row.targetPurchaseId))) add('payables.prepaymentMoves', row.id);
  for (const row of payables.reversals ?? []) if (row.kind === 'payment' ? has('payables.payments', row.targetId) : has('payables.allocations', row.targetId)) add('payables.reversals', row.id);
  for (const row of state.platform?.creditApplications ?? []) if (has('platform.creditApplications', row.id) && row.paymentId) add('payments', row.paymentId);
  for (const row of state.financeReversals ?? []) if (row.kind === 'allocation' ? has('invoices', row.invoiceId) : has('payments', row.targetId)) add('financeReversals', row.id);
  // Consolidated shipments shared across teams cannot expose full customs declarations or shipping documents
  // to a restricted scope (matches applyDataScope redaction and prevents cross-team writes via scopedVisibility).
  const partialShipmentIds = new Set<string>();
  for (const shipment of state.fulfillment?.shipments ?? []) {
    if (!shipment?.id || !out.get('fulfillment.shipments')?.has(shipment.id)) continue;
    if (!isShipmentFullyOwned(state, collaboratingOrders, shipment.id)) {
      partialShipmentIds.add(shipment.id);
    }
  }
  if (partialShipmentIds.size > 0) {
    for (const row of state.fulfillment?.customs ?? []) {
      if (row?.id && row?.shipmentId && partialShipmentIds.has(row.shipmentId)) {
        out.get('fulfillment.customs')!.delete(row.id);
      }
    }
    for (const row of state.fulfillment?.documents ?? []) {
      if (row?.id && row?.shipmentId && partialShipmentIds.has(row.shipmentId)) {
        out.get('fulfillment.documents')!.delete(row.id);
      }
    }
  }
  for (const row of state.exportRebate?.claims ?? []) if (row.orderIds?.length && row.orderIds.every(id => collaboratingOrders.has(id)) && has('fulfillment.customs', row.customsId)) add('exportRebate.claims', row.id);
  // FX lock and period revaluation facts can cover unrelated orders and have no complete per-order provenance yet.

  return out;
}


const ownLookup = <T>(table: Record<string, T>, key: unknown): T | undefined =>
  typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;

/** 目标（待办、通知、日历）指向的业务记录；无法对应到受限集合的目标不在此裁剪。 */
const VIEW_COLLECTION: Record<string, ScopedCollection> = {
  'orders/detail': 'orders', 'development': 'devs', 'development/detail': 'devs', 'quotations': 'market.quotations', 'procurement': 'fulfillment.purchases', 'production-board': 'productions',
  'qc-workbench': 'fulfillment.qcTasks', 'shipments': 'fulfillment.shipments', 'shipping': 'fulfillment.shipments', 'packing': 'fulfillment.packing', 'claims': 'platform.claims', 'invoices': 'invoices', 'risks': 'platform.risks',
  'pricing': 'platform.pricing', 'bom': 'platform.boms',
  'orders': 'orders', 'orders/list': 'orders', 'development/list': 'devs', 'production': 'productions', 'customs': 'fulfillment.customs', 'document-center': 'fulfillment.documents', 'documents': 'fulfillment.documents',
  'payables': 'payables.bills', 'receipts': 'receipts', 'funding': 'orderFunding.assignments', 'mes': 'fulfillment.purchases',
};
const NON_SCOPED_TARGET_VIEWS = new Set([
  'cockpit', 'approvals', 'assistant', 'emails', 'reports', 'dashboard', 'calendar', 'business-tools', 'data-center', 'search', 'products', 'suppliers', 'seasons', 'trends', 'shows', 'marketing',
]);
const PARTIAL_SHIPMENT_SAFE_KEYS = [
  'id', 'code', 'customerId', 'customer', 'domain', 'tradeScope', 'consignee', 'mode',
  'portOfLoading', 'portOfDischarge', 'incoterm', 'plannedDate', 'booking', 'state',
  'requestedBy', 'requesterId', 'createdAt', 'departedAt',
] as const;
const PARTIAL_SHIPMENT_TRANSPORT_KEYS = ['vessel', 'voyage', 'forwarder', 'etd', 'eta', 'cutoff'] as const;
const ENTITY_COLLECTION: Record<string, ScopedCollection> = {
  order: 'orders', development: 'devs', dev: 'devs', quotation: 'market.quotations', opportunity: 'crm.opportunities', procurement: 'fulfillment.purchases', purchase: 'fulfillment.purchases', rfq: 'rfqs',
  production: 'productions', qc: 'fulfillment.qcTasks', shipment: 'fulfillment.shipments', shippingPlan: 'fulfillment.shippingPlans', customs: 'fulfillment.customs', claim: 'platform.claims', credit: 'platform.credits', invoice: 'invoices', risk: 'platform.risks', pricing: 'platform.pricing', bom: 'platform.boms',
};

/** 收集投影后状态中所有可读审批主对象及 8 类子记录/复合键审批 entityId，避免行级范围与模块读投影误杀审批提级事件。 */
export function visibleApprovalEntityIds(state: MistState): Set<string> {
  const ids = new Set<string>();
  const add = (id: unknown) => { if (typeof id === 'string' && id) ids.add(id); };
  for (const order of state.orders ?? []) {
    add(order?.id);
    const cancellation = (order as any)?.governance?.cancellation;
    if (order?.id && cancellation?.id) add(`${order.id}#cancel:${cancellation.id}`);
  }
  for (const line of state.orderLines ?? []) {
    const row = line as any;
    if (row?.orderId && row?.id && (row.closure || row.closureHistory?.length)) {
      add(`${row.orderId}#close:${row.id}`);
    }
    for (const overShip of row?.overShips ?? []) {
      if (row?.orderId && overShip?.id) add(`${row.orderId}#overship:${overShip.id}`);
    }
  }
  for (const q of state.market?.quotations ?? []) add(q?.id);
  for (const p of state.fulfillment?.purchases ?? []) {
    add(p?.id);
    for (const amendment of (p as any)?.amendments ?? []) add(amendment?.id);
  }
  for (const r of state.payables?.requests ?? []) add(r?.id);
  for (const claim of state.platform?.claims ?? []) {
    add(claim?.id);
    for (const disposition of (claim as any)?.dispositions ?? []) add(disposition?.id);
  }
  for (const credit of state.platform?.credits ?? []) add(credit?.id);
  for (const risk of state.platform?.risks ?? []) {
    add(risk?.id);
    for (const escalation of (risk as any)?.escalations ?? []) add(escalation?.id);
  }
  for (const task of state.fulfillment?.qcTasks ?? []) {
    add(task?.id);
    for (const disposition of (task as any)?.dispositions ?? []) add(disposition?.id);
  }
  for (const count of state.fulfillment?.stockCounts ?? []) add(count?.id);
  for (const prod of state.productions ?? []) add(prod?.id);
  for (const fact of state.fulfillment?.productionFacts ?? []) {
    for (const round of (fact as any)?.intakes ?? []) add(round?.id);
  }
  for (const inv of state.invoices ?? []) add(inv?.id);
  for (const dev of state.devs ?? []) add(dev?.id);
  return ids;
}

/** Shared/unassigned money must not expose the original receipt balance in a partial scope. */
function partialReceipt(state: MistState, visible: ScopedVisibility, receiptId: string) {
  const allocations = (state.allocations ?? []).filter(row => row.receiptId === receiptId);
  const visibleInvoices = visible.get('invoices')!;
  const hiddenAllocations = allocations.filter(row => !visibleInvoices.has(row.invoiceId));
  const assignments = (state.orderFunding?.assignments ?? []).filter(row => row.receiptId === receiptId && row.state === 'active');
  const hiddenAssignments = assignments.filter(row => !row.orderId || !visible.get('orders')!.has(row.orderId));
  const hiddenRebates = (state.exportRebate?.claims ?? []).filter(claim =>
    !visible.get('exportRebate.claims')!.has(claim.id)
    && (claim.receipts ?? []).some(row => !row.reversed && row.receiptId === receiptId),
  );
  const hiddenClaimRecoveries = (state.platform?.claims ?? []).filter(claim =>
    !visible.get('platform.claims')!.has(claim.id)
    && (claim.coordination?.recoveries ?? []).some(recovery =>
      (recovery.settlements ?? []).some(row => row.kind === 'receipt' && !row.reversed && row.receiptId === receiptId),
    ),
  );
  const receipt = (state.receipts ?? []).find(row => row.id === receiptId);
  const hiddenCount = hiddenAllocations.length + hiddenAssignments.length + hiddenRebates.length + hiddenClaimRecoveries.length;
  return { allocations, hiddenCount, partial: hiddenCount > 0 || !!receipt && receipt.remaining > 0 };
}

/** A customer-wide original must never be generated from a scope that omits any of its financial facts. */
export function canGenerateScopedStatement(state: MistState, scope: MistDataScope, customerId: string): boolean {
  const customer = (state.customers ?? []).find(row => row.id === customerId);
  if (!customer) return false;
  const visible = scopedVisibility(state, scope, false);
  if ((state.invoices ?? []).some(row => mistInvoiceCustomerId(state, row) === customerId && !visible.get('invoices')!.has(row.id))) return false;
  return !(state.receipts ?? []).some(row => row.remaining > 0 && customerReceiptUnappliedMinor(state, row.id, customerId, mistPayerMatchesCustomer(state, customerId, row.payer)) > 0 && (!visible.get('receipts')!.has(row.id) || partialReceipt(state, visible, row.id).partial));
}

/** 按受限范围裁剪状态（不改原对象）。动态、待办、通知、日历按其指向的记录同步裁剪；本人被指派的待办始终保留。 */
/** Partial projections carry hiddenCount 1/0 only: the exact number of out-of-scope rows is itself hidden data. */
export function applyDataScope(state: MistState, scope: MistDataScope, actorId: string): MistState {
  const viewer = { ...scope, actorId };
  const visible = scopedVisibility(state, viewer), writable = scopedVisibility(state, viewer, false), next: any = { ...state };
  const hiddenFiles = new Set<string>(), knownFiles = new Set((state.files ?? []).map(file => file.id));
  const hideFiles = (value: unknown): void => { if (typeof value === 'string') { if (knownFiles.has(value)) hiddenFiles.add(value); } else if (Array.isArray(value)) value.forEach(hideFiles); else if (value && typeof value === 'object') Object.values(value).forEach(hideFiles); };
  Object.defineProperty(next, HIDDEN_FILES, { value: hiddenFiles });
  for (const path of SCOPED_COLLECTIONS) {
    const [a, b] = path.split('.'), ids = visible.get(path)!, rows = get(state, path);
    if (!rows.length) continue;
    const kept = rows.filter(row => ids.has(rowKey(path, row)));
    if (b) next[a] = { ...next[a], [b]: kept }; else next[a] = kept;
  }
  // The source owner needs the physical movement, not the other team's full order or private handover notes.
  next.fulfillment = {
    ...next.fulfillment,
    stock: (next.fulfillment?.stock || []).map((lot: any) => {
      if (!Array.isArray(lot?.reservations) || !lot.reservations.some((r: any) => r?.orderId && !writable.get('orders')!.has(r.orderId))) return lot;
      return {
        ...lot,
        reservations: lot.reservations.map((r: any) => {
          if (!r?.orderId || writable.get('orders')!.has(r.orderId)) return r;
          const { orderId: _o, lineId: _l, shipmentId: _s, purpose: _p, actor: _a, releasedBy: _rb, releaseReason: _rr, ...rest } = r;
          return {
            ...rest,
            orderId: '',
            lineId: '',
            purpose: '其他团队预留',
            actor: '系统',
            ...(r.releasedAt ? { releasedBy: '系统', releaseReason: '已释放' } : {}),
            scopeMasked: true,
          };
        }),
      };
    }),
    stockMovements: (next.fulfillment?.stockMovements || []).map((row: any) => {
      if (!row.materialDelivery?.orderId || writable.get('orders')!.has(row.materialDelivery.orderId)) return row;
      const { materialDelivery: _private, person: _person, location: _location, note: _note, ...safe } = row;
      return { ...safe, person: '协作交接', location: '', note: '内部供料交接' };
    }),
  };
  next.partialPayableBills = [];
  for (const bill of state.payables?.bills ?? []) {
    const lines = Array.isArray(bill.lines) ? bill.lines : [], shown = lines.filter(line => visible.get('fulfillment.purchases')!.has(line.purchaseId)), hiddenCount = lines.length - shown.length;
    if (shown.length && hiddenCount) { hideFiles(bill); next.partialPayableBills.push({ id:bill.id,code:bill.code,supplier:bill.supplier,currency:bill.currency,lines:shown,hiddenCount:1,voided:bill.state==='void' }); }
  }
  next.partialExpenses = [];
  for (const expense of (state as MistState & {orderCosts?: OrderCostState}).orderCosts?.expenses ?? []) {
    const shares = Array.isArray(expense.shares) ? expense.shares : [], shown = shares.filter(share => writable.get('orders')!.has(share.orderId)), hiddenCount = shares.length - shown.length;
    if (shown.length && hiddenCount) next.partialExpenses.push({id:expense.id,code:expense.code,category:expense.category,date:expense.date,currency:expense.currency,shares:shown,hiddenCount:1,voided:!!expense.voided});
  }
  // Partial receipts are separate response-only summaries: never counterfeit original totals or balances.
  next.partialReceipts = [];
  next.receipts = (next.receipts ?? []).filter((receipt: any) => {
    const partial = partialReceipt(state, visible, receipt.id);
    if (!partial.partial) return true;
    const visibleAllocations = partial.allocations.filter(row => visible.get('invoices')!.has(row.invoiceId) && (row.receiptCurrency ?? row.currency) === receipt.currency);
    let centsBig = BigInt(0);
    let validCents = true;
    for (const row of visibleAllocations) {
      try {
        centsBig += BigInt(mistMoneyMinor(row.receiptAmount ?? row.amount));
      } catch {
        validCents = false;
        break;
      }
    }
    if (validCents && centsBig <= BigInt(Number.MAX_SAFE_INTEGER)) next.partialReceipts.push({ id: receipt.id, code: receipt.code, date: receipt.date, payer: receipt.payer, currency: receipt.currency, visibleAllocatedAmount: Number(centsBig) / 100, hiddenCount: partial.hiddenCount ? 1 : 0 });
    return false;
  });
  // 共用单据部分遮罩：出运只列可见订单的条目，信用证只列可见订单。
  const partialShipmentIds = new Set<string>();
  if (Array.isArray(next.fulfillment?.shipments)) {
    const orders = writable.get('orders')!;
    const shipments = next.fulfillment.shipments.map((row: any) => {
      const lines = Array.isArray(row.lines) ? row.lines : [];
      const visibleLines = lines.filter((line: any) => line.orderId && orders.has(line.orderId));
      const hiddenCount = lines.length - visibleLines.length;
      if (!hiddenCount) return { ...row, lines: visibleLines };
      partialShipmentIds.add(row.id);
      hideFiles(row);
      for (const document of state.fulfillment?.documents ?? []) if ((document as any).shipmentId === row.id) hideFiles(document);
      for (const customs of state.fulfillment?.customs ?? []) if ((customs as any).shipmentId === row.id) hideFiles(customs);
      const safe: Record<string, any> = {};
      for (const key of PARTIAL_SHIPMENT_SAFE_KEYS) {
        if (row[key] !== undefined) safe[key] = row[key];
      }
      if (row.transport && typeof row.transport === 'object' && !Array.isArray(row.transport)) {
        const transport: Record<string, any> = {};
        for (const key of PARTIAL_SHIPMENT_TRANSPORT_KEYS) {
          if (row.transport[key] !== undefined) transport[key] = row.transport[key];
        }
        if (Object.keys(transport).length > 0) safe.transport = transport;
      }
      return { ...safe, lines: visibleLines, hiddenCount: 1, note: '', fileIds: [], documentDispatches: [] };
    });
    next.fulfillment = { ...next.fulfillment, shipments,
      documents: (next.fulfillment.documents ?? []).filter((row: any) => !partialShipmentIds.has(row.shipmentId)),
      customs: (next.fulfillment.customs ?? []).filter((row: any) => !partialShipmentIds.has(row.shipmentId)) };
  }
  // Frozen full PDFs cannot be partially redacted: expose only visible invoice lines as a separate summary.
  next.partialStatements = [];
  const receiptIds = new Set((next.receipts ?? []).map((row: any) => row.id));
  next.customerStatements = (next.customerStatements ?? []).filter((statement: any) => {
    const sections = statement.snapshot?.sections;
    if (!Array.isArray(sections)) { hideFiles(statement); return false; }
    let hidden = 0, shown = 0;
    const partialSections = sections.map((section: any) => {
      const lines = Array.isArray(section.lines) ? section.lines : [];
      const unapplied = Array.isArray(section.unapplied) ? section.unapplied : [];
      const visibleLines = lines.filter((line: any) => visible.get('invoices')!.has(line.invoiceId));
      const hiddenCount = lines.length - visibleLines.length + unapplied.filter((row: any) => !receiptIds.has(row.receiptId)).length;
      hidden += hiddenCount; shown += visibleLines.length;
      return { currency: section.currency, lines: visibleLines, hiddenCount: hiddenCount ? 1 : 0 };
    });
    if (!hidden) return true;
    hideFiles(statement);
    if (shown) next.partialStatements.push({ id: statement.id, customerId: statement.customerId, statementNo: statement.statementNo, asOf: statement.asOf, hiddenCount: hidden ? 1 : 0, sections: partialSections.filter((section: any) => section.lines.length) });
    return false;
  });
  next.partialLettersOfCredit = [];
  if (Array.isArray(next.letterOfCredits)) {
    const orders = writable.get('orders')!;
    next.letterOfCredits = next.letterOfCredits.filter((lc: any) => {
      const ids = Array.isArray(lc.orderIds) ? lc.orderIds : [], visibleIds = ids.filter((id: string) => orders.has(id)), hiddenCount = ids.length - visibleIds.length;
      if (!hiddenCount) return true;
      hideFiles(lc);
      if (visibleIds.length) next.partialLettersOfCredit.push({ id: lc.id, code: lc.code, lcNo: lc.lcNo, customerId: lc.customerId, customer: lc.customer, currency: lc.currency, orderIds: visibleIds, hiddenCount: 1, cancelled: !!lc.cancelled });
      return false;
    });
  }
  const hasAny = (id: string, paths: string[]) => paths.some(path => visible.get(path)?.has(id));
  const safeReceiptIds = new Set((next.receipts ?? []).map((row: any) => row.id));
  const payablePaths = ['payables.bills', 'payables.payments', 'payables.requests', 'payables.settlements', 'payables.plans', 'payables.allocations', 'payables.reversals', 'payables.deductions', 'payables.prepaymentMoves'];
  const financePaths = ['invoices', 'allocations', 'payments', 'financeReversals', ...payablePaths];
  const actualDocuments = new Set((next.fulfillment?.documents ?? []).map((row: any) => row.id));
  const actualCustoms = new Set((next.fulfillment?.customs ?? []).map((row: any) => row.id));
  const actualLetterOfCredits = new Set((next.letterOfCredits ?? []).map((row: any) => row.id));
  const actualStatements = new Set((next.customerStatements ?? []).map((row: any) => row.id));
  const approvalPaths = ['orders', 'market.quotations', 'fulfillment.purchases', 'payables.requests', 'platform.claims', 'platform.credits', 'platform.risks', 'fulfillment.qcTasks', 'fulfillment.stockCounts', 'productions', 'invoices', 'devs'];
  const safeSharedEventTypes = new Set(['workspace', 'email', 'product', 'fabric', 'season', 'trend', 'show', 'campaign', 'lead', 'lookbook']);
  // CRM follow-up tasks navigate to the responsible customer's main page. The
  // shared directory alone must not grant access to another customer's activity.
  const ownedCustomerIds = new Set((state.customers ?? []).filter(customer => scope.userIds.includes(customer.ownerId)).map(customer => customer.id));
  // 2026-12-09 A1 用户定案：防撞单但护隐私——客户基础档案（名称/国家/负责人）全公司可查，
  // 但非本人/非本小组业务范围客户的联系人手机/邮箱在服务端直接裁剪不下发。
  // Wave U2 收口：仅本人客户、小组授权客户、授权商机与已批准订单/报价解锁私密联系人与交接记录，
  // 禁止借自建未批草稿订单或开发案绕过 A1 联系人防线。
  const scopedCustomerIds = new Set(ownedCustomerIds);
  for (const team of (state.teamScopes ?? []) as MistTeamScope[]) {
    if (!scope.teamIds.includes(team.teamId)) continue;
    for (const cond of team.conditions ?? []) {
      if (typeof cond.customerId === 'string' && cond.customerId) scopedCustomerIds.add(cond.customerId);
    }
  }
  for (const row of get(next, 'crm.opportunities')) if (row?.customerId) scopedCustomerIds.add(row.customerId);
  for (const row of get(next, 'orders')) {
    if (row?.customerId && (!row.governance || row.governance.status === 'approved')) scopedCustomerIds.add(row.customerId);
  }
  for (const row of get(next, 'market.quotations')) {
    if (row?.customerId && row.approval?.status === 'approved') scopedCustomerIds.add(row.customerId);
  }
  if (Array.isArray(next.customers)) {
    next.customers = next.customers.map((c: any) =>
      !scopedCustomerIds.has(c.id) && Array.isArray(c.handovers) && c.handovers.length
        ? { ...c, handovers: [] }
        : c,
    );
  }
  if (Array.isArray(next.contacts)) {
    next.contacts = next.contacts.filter((c: any) => scopedCustomerIds.has(c.customerId));
  }
  if (Array.isArray(next.market?.quotations)) {
    const visibleQuotationIds = visible.get('market.quotations') ?? new Set<string>();
    const rawQuotesById = new Map((state.market?.quotations ?? []).map((q: any) => [q.id, q]));
    const stripScopedHistoryDetails = (approval: any, maskedSnapshotIds: Set<string>) => {
      if (!approval || typeof approval !== 'object' || !Array.isArray(approval.details) || !maskedSnapshotIds.size) return approval;
      const details = approval.details.filter((d: any) => {
        if (d?.label !== '人工历史依据' || typeof d.value !== 'string') return true;
        for (const sid of maskedSnapshotIds) {
          if (d.value.startsWith(`${sid}; `) || d.value.startsWith(`${sid};`)) return false;
        }
        return true;
      });
      return details.length === approval.details.length ? approval : { ...approval, details };
    };
    next.market = {
      ...next.market,
      quotations: next.market.quotations.map((q: any) => {
        if (!Array.isArray(q?.costingSnapshots) || !q.costingSnapshots.length) return q;
        const maskedSnapshotIds = new Set<string>();
        let changed = false;
        const costingSnapshots = q.costingSnapshots.map((snap: any) => {
          const src = snap?.historyEvidence?.source;
          if (!src || typeof src !== 'object') return snap;
          const srcQuote = typeof src.quotationId === 'string' ? rawQuotesById.get(src.quotationId) : undefined;
          const srcOk = Boolean(srcQuote && visibleQuotationIds.has(srcQuote.id) && (!src.customerId || src.customerId === srcQuote.customerId));
          if (srcOk) return snap;
          changed = true;
          if (typeof snap.id === 'string' && snap.id) maskedSnapshotIds.add(snap.id);
          hideFiles(snap.historyEvidence);
          const { historyEvidence: _drop, ...restSnap } = snap;
          return { ...restSnap, historyEvidenceMasked: true };
        });
        if (!changed) return q;
        return {
          ...q,
          costingSnapshots,
          ...(q.approval ? { approval: stripScopedHistoryDetails(q.approval, maskedSnapshotIds) } : {}),
          ...(Array.isArray(q.approvalHistory)
            ? { approvalHistory: q.approvalHistory.map((item: any) => stripScopedHistoryDetails(item, maskedSnapshotIds)) }
            : {}),
        };
      }),
    };
  }
  if (Array.isArray(next.market?.relations)) {
    next.market = {
      ...next.market,
      relations: next.market.relations.map((rel: any) => {
        if (!rel?.customerId || scopedCustomerIds.has(rel.customerId)) return rel;
        if (rel.supplierId) {
          const src = rel.supplierRelationSource?.relation;
          if (!src) {
            hideFiles(rel.fileIds);
            hideFiles(rel.screenings);
            if (rel.hold?.fileIds) hideFiles(rel.hold.fileIds);
            const { supplierRelationSource: _drop, ...rest } = rel;
            return {
              ...rest,
              customerId: '',
              contacts: [],
              aliases: [],
              fileIds: [],
              screenings: [],
              note: '',
              holdHistory: [],
              holdHistoryKeys: [],
              ...(rel.hold ? { hold: { ...rel.hold, reason: '往来已冻结', actor: '', ...(Array.isArray(rel.hold.fileIds) ? { fileIds: [] } : {}) } } : {}),
            };
          }
          const srcHoldKeys = new Set(src.holdHistoryKeys || []);
          let supplierHoldHistory: any[] = [];
          let supplierHoldHistoryKeys: string[] | undefined;
          if (srcHoldKeys.size && Array.isArray(rel.holdHistory) && Array.isArray(rel.holdHistoryKeys) && rel.holdHistory.length === rel.holdHistoryKeys.length) {
            const keptKeys: string[] = [];
            for (let i = 0; i < rel.holdHistory.length; i++) {
              if (srcHoldKeys.has(rel.holdHistoryKeys[i])) {
                supplierHoldHistory.push(rel.holdHistory[i]);
                keptKeys.push(rel.holdHistoryKeys[i]);
              }
            }
            supplierHoldHistoryKeys = keptKeys;
          } else if (Array.isArray(src.holdHistory)) {
            supplierHoldHistory = [...src.holdHistory];
            supplierHoldHistoryKeys = Array.isArray(src.holdHistoryKeys) ? [...src.holdHistoryKeys] : undefined;
          }
          const srcFiles = new Set(src.fileIds || []);
          const srcScreenIds = new Set((src.screenings || []).map((s: any) => s.id));
          if (Array.isArray(rel.fileIds)) hideFiles(rel.fileIds.filter((fid: string) => !srcFiles.has(fid)));
          if (Array.isArray(rel.screenings)) hideFiles(rel.screenings.filter((s: any) => !srcScreenIds.has(s.id)));
          if (rel.hold?.fileIds) hideFiles(rel.hold.fileIds);
          const lastSupplierHold = supplierHoldHistory.length ? supplierHoldHistory[supplierHoldHistory.length - 1] : null;
          const supplierHoldActive = lastSupplierHold?.action === 'freeze';
          const { supplierRelationSource: _drop, ...rest } = rel;
          return {
            ...rest,
            customerId: '',
            contacts: [],
            note: typeof src.note === 'string' ? src.note : '',
            aliases: Array.isArray(src.aliases) ? [...src.aliases] : [],
            fileIds: Array.isArray(rel.fileIds) ? rel.fileIds.filter((fid: string) => srcFiles.has(fid)) : [],
            screenings: Array.isArray(rel.screenings) ? rel.screenings.filter((s: any) => srcScreenIds.has(s.id)) : [],
            holdHistory: supplierHoldHistory,
            ...(supplierHoldHistoryKeys ? { holdHistoryKeys: supplierHoldHistoryKeys } : { holdHistoryKeys: [] }),
            ...(rel.hold
              ? {
                  hold: supplierHoldActive && lastSupplierHold
                    ? { reason: lastSupplierHold.reason, at: lastSupplierHold.at, actor: lastSupplierHold.actor }
                    : { ...rel.hold, reason: '往来已冻结', actor: '', ...(Array.isArray(rel.hold.fileIds) ? { fileIds: [] } : {}) },
                }
              : {}),
          };
        }
        hideFiles(rel.fileIds);
        hideFiles(rel.screenings);
        if (rel.hold?.fileIds) hideFiles(rel.hold.fileIds);
        return {
          ...rel,
          contacts: [],
          aliases: [],
          fileIds: [],
          screenings: [],
          note: '',
          holdHistory: [],
          holdHistoryKeys: [],
          ...(rel.hold ? { hold: { ...rel.hold, reason: '往来已冻结', actor: '', ...(Array.isArray(rel.hold.fileIds) ? { fileIds: [] } : {}) } } : {}),
        };
      }),
    };
  }
  const targetOk = (target?: { view?: string; id?: string;section?:string }) => {
    // Sample-request notices use the samples route, not an order/development target.
    if (target?.view === 'samples') return !!target.id && hasAny(target.id, target.section === 'requests' ? ['sampleRequests'] : ['fulfillment.samples']);
    if(target?.section==='internal-deliveries'&&['orders','orders/list'].includes(target.view||''))return !!target.id&&hasAny(target.id,['internalDeliveries']);
    if (!target?.view) return !target?.id;
    if (!target?.id) return NON_SCOPED_TARGET_VIEWS.has(target.view);
    if (target.view === 'payment-vouchers' || target.view === 'finance') return safeReceiptIds.has(target.id) || hasAny(target.id, financePaths);
    if (target.view === 'payables') return hasAny(target.id, payablePaths);
    if (target.view === 'receipts') return safeReceiptIds.has(target.id);
    if (target.view === 'funding') return hasAny(target.id, ['orderFunding.assignments']);
    if (target.view === 'crm') return ownedCustomerIds.has(target.id) || hasAny(target.id, ['crm.opportunities', 'crm.followUps']);
    if (target.view === 'customers') return ownedCustomerIds.has(target.id);
    if (target.view === 'relations') {
      return ownedCustomerIds.has(target.id)
        || (state.market?.relations ?? []).some(rel => rel.id === target.id && !!rel.customerId && ownedCustomerIds.has(rel.customerId));
    }
    if (target.view === 'inventory') return hasAny(target.id, ['fulfillment.stock', 'fulfillment.returnReceipts', 'fulfillment.stockCounts', 'fulfillment.stockTransfers']);
    if (target.view === 'shipments' || target.view === 'shipping') {
      if (target.section === 'plans') return hasAny(target.id, ['fulfillment.shippingPlans']);
      if (partialShipmentIds.has(target.id)) return false;
      return visible.get('fulfillment.shipments')!.has(target.id);
    }
    if (target.view === 'packing') return visible.get('fulfillment.packing')!.has(target.id);
    if (target.view === 'document-center' || target.view === 'documents') return actualDocuments.has(target.id);
    if (target.view === 'customs') {
      if (target.section === 'lc') return actualLetterOfCredits.has(target.id);
      if (target.section === 'rebate') return hasAny(target.id, ['exportRebate.claims']) || actualCustoms.has(target.id);
      return actualCustoms.has(target.id);
    }
    if (target.view === 'pricing') return hasAny(target.id, ['platform.pricing', 'platform.fabricCostSnapshots']);
    if (target.view === 'procurement') return hasAny(target.id, target.section === 'rfq' ? ['rfqs'] : ['fulfillment.purchases', 'rfqs']);
    if (target.view === 'development' && target.section === 'sourcing') return (state.fabrics ?? []).some(f => f.id === target.id);
    const path = ownLookup(VIEW_COLLECTION, target.view);
    if (path) return visible.get(path)!.has(target.id);
    // Fail-closed for unknown target views.
    return NON_SCOPED_TARGET_VIEWS.has(target.view);
  };
  next.tasks = (state.tasks ?? []).filter(task => task.kind === 'personal' ? !!task.assigneeIds?.includes(actorId) : (task.assigneeIds?.includes(actorId) || targetOk(task.target)));
  const actualTasks = new Set(next.tasks.map((task: any) => task.id));
  const approvalEntityIds = visibleApprovalEntityIds(next);
  next.events = (state.events ?? []).filter(event => {
    if (event.entityType === 'customer') {
      if (event.businessRef) {
        const path = event.businessRef.kind === 'opportunity' ? 'crm.opportunities' : event.businessRef.kind === 'followUp' ? 'crm.followUps' : undefined;
        return !!path && hasAny(event.businessRef.id, [path]) && get(state, path).some(row => row.id === event.businessRef!.id && row.customerId === event.entityId);
      }
      // Older customer-level activity can contain private opportunity/follow-up details.
      // Without a concrete source, shared archive access does not prove access to that text.
      return (state.customers ?? []).some(customer => customer.id === event.entityId && scope.userIds.includes(customer.ownerId));
    }
    if (event.entityType === 'shipment' && partialShipmentIds.has(event.entityId)) return false;
    if (event.entityType === 'finance') return safeReceiptIds.has(event.entityId) || hasAny(event.entityId, financePaths);
    if (event.entityType === 'payment') return hasAny(event.entityId, ['payments']);
    if (event.entityType === 'payable') return hasAny(event.entityId, [...financePaths, 'fulfillment.purchases', 'fulfillment.stock']);
    if (event.entityType === 'procurement') return hasAny(event.entityId, ['fulfillment.purchases', 'rfqs']);
    if (event.entityType === 'document') return actualDocuments.has(event.entityId);
    if (event.entityType === 'customs') return actualCustoms.has(event.entityId);
    if (event.entityType === 'letterOfCredit') return actualLetterOfCredits.has(event.entityId);
    if (event.entityType === 'customerStatement') return actualStatements.has(event.entityId);
    if (event.entityType === 'approval') return approvalEntityIds.has(event.entityId) || hasAny(event.entityId, approvalPaths);
    if (event.entityType === 'task') return actualTasks.has(event.entityId);
    if (event.entityType === 'reportSchedule') return (state.reportSchedules ?? []).some(row => row.id === event.entityId && row.ownerId === actorId);
    if (event.entityType === 'sample') return hasAny(event.entityId, ['fulfillment.samples']);
    if (event.entityType === 'sampleRequest') return hasAny(event.entityId, ['sampleRequests']);
    if (event.entityType === 'inventory') return hasAny(event.entityId, ['fulfillment.stock']);
    if (event.entityType === 'orderFunding') return hasAny(event.entityId, ['orderFunding.assignments']);
    // 2026-12-09 A3 用户定案：受限业务员动态流严格收敛，过滤公共退税率版本登记与非本线供应商/关系档案事件。
    if (event.entityType === 'rebate') return hasAny(event.entityId, ['exportRebate.claims']);
    if (event.entityType === 'pricing') {
      return hasAny(event.entityId, ['platform.pricing', 'platform.fabricCostSnapshots']);
    }
    if (event.entityType === 'supplier' || event.entityType === 'relation' || event.entityType === 'market.relation' || event.entityType === 'attachment') return false;
    const path = ownLookup(ENTITY_COLLECTION, event.entityType);
    if (path) return visible.get(path)!.has(event.entityId);
    // Fail-closed: only explicitly allowlisted shared/workspace event types pass through.
    return safeSharedEventTypes.has(event.entityType);
  });
  next.notifications = (state.notifications ?? []).filter(item => targetOk(item.target));
  // An opportunity owner may read its exact follow-up without owning the whole
  // customer. Prove the appointment from the source record and system task;
  // neither a shared customer ID nor a copied task pointer proves its contents.
  const calendarLinks=crmCalendarTaskLinks(state);
  const calendarSources=new Map<string,{id:string;customerId:string;content:string;voided?:unknown}|null>();
  for(const follow of state.crm?.followUps??[]){
    if(!follow.nextTaskId)continue;
    calendarSources.set(follow.nextTaskId,calendarSources.has(follow.nextTaskId)?null:follow);
  }
  next.calendar = (state.calendar ?? []).filter(item => {
    if(targetOk(item.target))return true;
    const task=calendarLinks.get(item.id),source=task&&calendarSources.get(task.id);
    return !!source&&!source.voided&&hasAny(source.id,['crm.followUps'])
      &&item.target?.view==='crm'&&item.target.id===source.customerId
      &&task?.target?.view==='crm'&&task.target.id===source.customerId
      &&item.title===task.title&&item.note===source.content.slice(0,200);
  });
  return next;
}

/** Only the server-derived replacement shipment facts may refresh on an unrelated claim. */
function verifiedReplacementSync(before: any, after: any, state: MistState): boolean {
  if (!Array.isArray(before?.dispositions) || !Array.isArray(after?.dispositions) || before.dispositions.length !== after.dispositions.length) return false;
  const left = structuredClone(before), right = structuredClone(after);
  for (let index = 0; index < left.dispositions.length; index++) {
    const previous = left.dispositions[index], current = right.dispositions[index];
    if (!previous || !current || previous.id !== current.id) return false;
    if (JSON.stringify(previous.replacementShipments) !== JSON.stringify(current.replacementShipments)) {
      const order = (state.orders ?? []).find(row => row.id === current.replacementOrderId && row.replacementSource?.claimId === after.id && row.replacementSource?.dispositionId === current.id);
      const lines = (state.orderLines ?? []).filter(row => row.orderId === order?.id);
      if (!order || lines.length !== 1) return false;
      const facts = (state.fulfillment?.shipments ?? []).filter(shipment => shipment.state === 'departed' && shipment.lines.some(line => line.orderId === order.id && line.lineId === lines[0].id)).map(shipment => ({shipmentId:shipment.id,code:shipment.code,quantity:shipment.lines.filter(line => line.orderId === order.id && line.lineId === lines[0].id).reduce((sum,line)=>sum+line.quantity,0),departedAt:shipment.departedAt}));
      if (JSON.stringify(current.replacementShipments) !== JSON.stringify(facts)) return false;
    }
    delete previous.replacementShipments; delete current.replacementShipments;
  }
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Existing source ids must already be readable before a command can link them into new visible records. */
export function scopedReferenceViolation(state: MistState, scope: MistDataScope, payload: unknown, allowProductSourceRefs = false, allowedExtra: ReadonlySet<string> = new Set()): {path:string;id:string} | null {
  const visible = scopedVisibility(state, scope), known = new Map<string,string>(), allowed = new Set<string>();
  for (const path of SCOPED_COLLECTIONS) for (const row of get(state,path)) {
    const id = rowKey(path,row); if (typeof id !== 'string' || !id) continue;
    known.set(id,path); if (visible.get(path)!.has(id)) allowed.add(id);
  }
  let violation: {path:string;id:string} | null = null;
  const walk=(value:unknown):void=>{
    if(violation)return;
    if(typeof value==='string'&&known.has(value)&&!allowed.has(value)&&!allowedExtra.has(value))violation={path:known.get(value)!,id:value};
    else if(Array.isArray(value))value.forEach(walk);
    else if(value&&typeof value==='object') {
      const record=value as Record<string,unknown>, productId=record.productId??record.sourceProductId;
      const product=allowProductSourceRefs && typeof productId==='string' ? state.market?.products.find(item=>item.id===productId) : undefined;
      for(const [key,item] of Object.entries(record)) {
        if(product && (key==='sourceDevId' && item===product.sourceDevId || key==='sourceVersionId' && item===product.sourceVersionId)) continue;
        walk(item);
      }
    }
  };
  walk(payload);return violation;
}

function isShipmentFullyOwned(state: MistState, visibleOrders: Set<string>, shipmentId: unknown): boolean {
  if (typeof shipmentId !== 'string' || !shipmentId) return false;
  const shipment = (state.fulfillment?.shipments ?? []).find((row: any) => row?.id === shipmentId);
  if (!shipment || !Array.isArray(shipment.lines) || !shipment.lines.length) return false;
  return shipment.lines.every((line: any) => typeof line?.orderId === 'string' && visibleOrders.has(line.orderId));
}

function isPurchaseGroupFullyOwned(state: MistState, visible: ScopedVisibility, purchaseId: unknown): boolean {
  if (typeof purchaseId !== 'string' || !purchaseId) return false;
  const purchases = state.fulfillment?.purchases ?? [];
  const purchase = purchases.find((row: any) => row?.id === purchaseId);
  if (!purchase || !visible.get('fulfillment.purchases')?.has(purchase.id) || !visible.get('orders')?.has(purchase.orderId)) return false;
  if (!purchase.groupId) return true;
  const members = purchases.filter((item: any) => item?.groupId === purchase.groupId && item?.state !== 'cancelled');
  return members.every((member: any) => visible.get('fulfillment.purchases')?.has(member.id) && visible.get('orders')?.has(member.orderId));
}

function payableRowPurchaseIds(state: MistState, path: string, row: any, seen = new Set<string>()): string[] {
  if (!row || typeof row !== 'object') return [];
  const visitKey = `${path}\0${String(row.id ?? '')}`;
  if (row.id && seen.has(visitKey)) return [];
  if (row.id) seen.add(visitKey);
  const payables: any = (state as any).payables ?? {};
  const ids = new Set<string>();
  const addId = (pid: unknown) => { if (typeof pid === 'string' && pid) ids.add(pid); };
  const addBill = (bill: any) => {
    if (!bill || typeof bill !== 'object') return;
    for (const line of Array.isArray(bill.lines) ? bill.lines : []) {
      addId(line?.purchaseId);
      if (typeof line?.settlementId === 'string' && line.settlementId) {
        const st = (payables.settlements ?? []).find((x: any) => x?.id === line.settlementId);
        addId(st?.purchaseId);
      }
    }
  };
  if (path === 'payables.plans' || path === 'payables.settlements') {
    addId(row.purchaseId);
  } else if (path === 'payables.prepaymentMoves') {
    addId(row.purchaseId);
    addId(row.targetPurchaseId);
  } else if (path === 'payables.bills') {
    addBill(row);
  } else if (path === 'payables.deductions') {
    const bill = (payables.bills ?? []).find((b: any) => b?.id === row.billId);
    addBill(bill);
  } else if (path === 'payables.requests') {
    addId(row.purchaseId);
    if (typeof row.planId === 'string' && row.planId) {
      const plan = (payables.plans ?? []).find((x: any) => x?.id === row.planId);
      addId(plan?.purchaseId);
    }
    if (typeof row.settlementId === 'string' && row.settlementId) {
      const st = (payables.settlements ?? []).find((x: any) => x?.id === row.settlementId);
      addId(st?.purchaseId);
    }
    for (const line of Array.isArray(row.lines) ? row.lines : []) {
      const bill = (payables.bills ?? []).find((b: any) => b?.id === line?.billId);
      addBill(bill);
    }
  } else if (path === 'payables.payments') {
    addId(row.purchaseId);
    if (typeof row.planId === 'string' && row.planId) {
      const plan = (payables.plans ?? []).find((x: any) => x?.id === row.planId);
      addId(plan?.purchaseId);
    }
    if (typeof row.settlementId === 'string' && row.settlementId) {
      const st = (payables.settlements ?? []).find((x: any) => x?.id === row.settlementId);
      addId(st?.purchaseId);
    }
    if (typeof row.requestId === 'string' && row.requestId) {
      const req = (payables.requests ?? []).find((x: any) => x?.id === row.requestId);
      for (const pid of payableRowPurchaseIds(state, 'payables.requests', req, seen)) addId(pid);
    }
    for (const alloc of payables.allocations ?? []) {
      if (alloc?.supplierPaymentId === row.id) {
        const bill = (payables.bills ?? []).find((b: any) => b?.id === alloc.billId);
        addBill(bill);
      }
    }
  } else if (path === 'payables.allocations') {
    const bill = (payables.bills ?? []).find((b: any) => b?.id === row.billId);
    addBill(bill);
    const pay = (payables.payments ?? []).find((p: any) => p?.id === row.supplierPaymentId);
    for (const pid of payableRowPurchaseIds(state, 'payables.payments', pay, seen)) addId(pid);
  } else if (path === 'payables.reversals') {
    if (row.kind === 'payment') {
      const pay = (payables.payments ?? []).find((p: any) => p?.id === row.targetId);
      for (const pid of payableRowPurchaseIds(state, 'payables.payments', pay, seen)) addId(pid);
    } else if (row.kind === 'allocation') {
      const alloc = (payables.allocations ?? []).find((a: any) => a?.id === row.targetId);
      for (const pid of payableRowPurchaseIds(state, 'payables.allocations', alloc, seen)) addId(pid);
    }
  }
  return [...ids];
}

function isPayableRowFullyOwned(state: MistState, visible: ScopedVisibility, path: string, row: any): boolean {
  const pids = payableRowPurchaseIds(state, path, row);
  return pids.every(pid => isPurchaseGroupFullyOwned(state, visible, pid));
}

export function writableScopeCustomers(state: MistState, scope: MistDataScope, visible: ScopedVisibility): Set<string> {
  const users = new Set(scope.userIds);
  const teams = new Set(scope.teamIds ?? []);
  const customers = new Set<string>();
  for (const row of state.customers ?? []) if (row.ownerId && users.has(row.ownerId)) customers.add(row.id);
  for (const team of (state.teamScopes ?? []) as MistTeamScope[]) {
    if (!teams.has(team.teamId)) continue;
    for (const cond of team.conditions ?? []) {
      if (typeof cond.customerId === 'string' && cond.customerId) customers.add(cond.customerId);
    }
  }
  for (const row of state.crm?.opportunities ?? []) {
    if (visible.get('crm.opportunities')?.has(row.id) && row.customerId) customers.add(row.customerId);
  }
  for (const row of state.orders ?? []) {
    if (visible.get('orders')?.has(row.id) && (!row.governance || row.governance.status === 'approved') && row.customerId) {
      customers.add(row.customerId);
    }
  }
  for (const row of state.market?.quotations ?? []) {
    if (visible.get('market.quotations')?.has(row.id) && row.customerId && row.approval?.status === 'approved') {
      customers.add(row.customerId);
    }
  }
  return customers;
}

/** Reject common direct-target writes before domain validation or document generation. Approval decisions retain their own assignment rules. */
export function scopedTargetViolation(state: MistState, scope: MistDataScope, command?: {type?: string;payload?: any}, claimId?: string, actorId?:string): {path: string; id: string} | null {
  const type = command?.type ?? '', payload = command?.payload ?? {};
  let path: ScopedCollection | undefined, id: unknown;
  if(['order.internal.receive','order.internal.reverseCheck'].includes(type)){const row=state.internalDeliveries?.find(d=>d.id===payload.id&&d.receiverId===actorId);return row?null:{path:'internalDeliveries',id:String(payload.id||'')};}
  if(type==='order.internal.send'){path='orders';id=payload.orderId;}
  if(['order.internal.cancel','order.internal.returnRejected'].includes(type)){path='internalDeliveries';id=payload.id;}
  if (
    type.startsWith('finance.account.')
    || type.startsWith('finance.fx.')
    || type.startsWith('fxrate.')
    || type.startsWith('finance.period.')
    || type === 'finance.importReceipts'
    || type === 'finance.payment.save'
  ) return {path:'bankAccounts', id:'company-finance'};
  if (type === 'finance.payment.reverse') {
    if (typeof payload.paymentId === 'string' && payload.paymentId && !scopedVisibility(state, scope, false).get('payments')?.has(payload.paymentId)) {
      return { path: 'payments', id: payload.paymentId };
    }
    return null;
  }
  if (
    type === 'market.supplier.bank.save'
    || type === 'market.supplier.bank.disable'
  ) {
    return { path: 'bankAccounts', id: String(payload.id || payload.supplierId || 'company-governance') };
  }
  if (type === 'teamScope.save') {
    if (typeof payload.teamId === 'string' && payload.teamId && scope.teamIds.includes(payload.teamId)) {
      return { path: 'orders', id: payload.teamId };
    }
    const visible = scopedVisibility(state, scope, false);
    const allowedCustomers = writableScopeCustomers(state, scope, visible);
    const kindMap: Record<string, ScopedCollection> = {
      opportunity: 'crm.opportunities',
      development: 'devs',
      quotation: 'market.quotations',
      order: 'orders',
    };
    const isVisibleCondition = (cond: any): boolean => {
      const cid = typeof cond?.customerId === 'string' ? cond.customerId.trim() : '';
      return Boolean(cid && allowedCustomers.has(cid));
    };
    const isVisibleRef = (ref: any): boolean => {
      if (!ref || typeof ref !== 'object') return true;
      const refPath = typeof ref.kind === 'string' ? kindMap[ref.kind] : undefined;
      return Boolean(refPath && typeof ref.id === 'string' && ref.id && visible.get(refPath)?.has(ref.id));
    };
    if (Array.isArray(payload.conditions)) {
      for (const cond of payload.conditions) {
        if (!cond || typeof cond !== 'object') continue;
        if (!isVisibleCondition(cond)) {
          return { path: 'orders', id: String(cond.customerId || payload.teamId || 'team-scope-condition') };
        }
      }
    }
    const refs = [
      ...(Array.isArray(payload.picks) ? payload.picks : []),
      ...(Array.isArray(payload.exclusions) ? payload.exclusions : []),
    ];
    for (const ref of refs) {
      if (!ref || typeof ref !== 'object') continue;
      const refPath = typeof ref.kind === 'string' ? kindMap[ref.kind] : undefined;
      if (refPath && typeof ref.id === 'string' && ref.id && !visible.get(refPath)?.has(ref.id)) {
        return { path: refPath, id: ref.id };
      }
    }
    if (typeof payload.teamId === 'string' && payload.teamId) {
      const existing = (state.teamScopes ?? []).find(ts => ts.teamId === payload.teamId);
      if (existing) {
        const hasHiddenCondition = (existing.conditions ?? []).some(c => !isVisibleCondition(c));
        const hasHiddenRef = [...(existing.picks ?? []), ...(existing.exclusions ?? [])].some(r => !isVisibleRef(r));
        if (hasHiddenCondition || hasHiddenRef) {
          return { path: 'orders', id: payload.teamId };
        }
      }
    }
    return null;
  }
  if (type.startsWith('rebate.rate.')) return { path: 'exportRebate.claims', id: String(payload.id || 'company-rebate-rates') };
  if (type === 'fulfillment.customs.classify.save' || type === 'fulfillment.customs.classify.void') {
    return { path: 'fulfillment.customs', id: String(payload.id || 'company-customs-classifications') };
  }
  if (
    type === 'platform.pricingParams.set'
    || type === 'market.marginFloor.set'
    || type.startsWith('platform.fabricCost.material.')
    || type.startsWith('platform.fabricCost.standard.')
  ) {
    return { path: 'platform.pricing', id: String(payload.id || 'company-pricing-standards') };
  }
  if (type === 'email.template.save') return { path: 'bankAccounts', id: String(payload.id || 'company-email-templates') };
  if (type === 'platform.employee.save') return { path: 'bankAccounts', id: String(payload.id || 'company-employees') };
  if (type === 'opening.receivable.import' || type === 'opening.payable.import') {
    return { path: 'invoices', id: 'company-opening-balance' };
  }
  if (type === 'market.product.fromVersion') {
    const visible = scopedVisibility(state, scope, false);
    if (typeof payload.devId === 'string' && payload.devId && !visible.get('devs')?.has(payload.devId)) {
      return { path: 'devs', id: payload.devId };
    }
    if (typeof payload.versionId === 'string' && payload.versionId && !visible.get('versions')?.has(payload.versionId)) {
      return { path: 'versions', id: payload.versionId };
    }
    return null;
  }
  if (type === 'market.product.save') {
    const input = payload.input && typeof payload.input === 'object' ? payload.input : {};
    const visible = scopedVisibility(state, scope, false);
    if (typeof input.sourceDevId === 'string' && input.sourceDevId && !visible.get('devs')?.has(input.sourceDevId)) {
      return { path: 'devs', id: input.sourceDevId };
    }
    if (typeof input.sourceVersionId === 'string' && input.sourceVersionId && !visible.get('versions')?.has(input.sourceVersionId)) {
      return { path: 'versions', id: input.sourceVersionId };
    }
    if (Array.isArray(input.customerCodes)) {
      const existing = typeof payload.id === 'string' && payload.id
        ? (state.market?.products ?? []).find((p: any) => p?.id === payload.id)
        : undefined;
      const oldPairs = new Map<string, Set<string>>();
      for (const entry of existing?.customerCodes ?? []) {
        if (typeof entry?.customerId !== 'string' || !entry.customerId) continue;
        const set = oldPairs.get(entry.customerId) ?? new Set<string>();
        set.add(String(entry.code ?? '').trim());
        oldPairs.set(entry.customerId, set);
      }
      const newPairs = new Map<string, Set<string>>();
      for (const entry of input.customerCodes) {
        if (!entry || typeof entry !== 'object') continue;
        const cid = typeof (entry as any).customerId === 'string' ? (entry as any).customerId.trim() : '';
        if (!cid) continue;
        const set = newPairs.get(cid) ?? new Set<string>();
        set.add(String((entry as any).code ?? '').trim());
        newPairs.set(cid, set);
      }
      const writableCustomers = writableScopeCustomers(state, scope, visible);
      const allCids = new Set([...oldPairs.keys(), ...newPairs.keys()]);
      for (const cid of allCids) {
        const beforeSet = oldPairs.get(cid);
        const afterSet = newPairs.get(cid);
        const same = !!beforeSet && !!afterSet && beforeSet.size === afterSet.size && [...beforeSet].every(v => afterSet.has(v));
        if (!same && !writableCustomers.has(cid)) {
          return { path: 'customers', id: cid };
        }
      }
    }
    return null;
  }
  if (type === 'market.season.void') {
    return { path: 'orders', id: String(payload.id || 'company-season-void') };
  }
  if (['fulfillment.customs.save', 'fulfillment.customs.amend', 'fulfillment.customs.items', 'fulfillment.customs.item.adjust', 'fulfillment.customs.reviewReplacement'].includes(type)) {
    const visible = scopedVisibility(state, scope, false);
    const existing = typeof payload.id === 'string' && payload.id ? (state.fulfillment?.customs ?? []).find((row: any) => row?.id === payload.id) : undefined;
    const shipmentId = (typeof payload.shipmentId === 'string' && payload.shipmentId) ? payload.shipmentId : existing?.shipmentId;
    if (existing && !visible.get('fulfillment.customs')?.has(existing.id)) return { path: 'fulfillment.customs', id: existing.id };
    if (shipmentId && !isShipmentFullyOwned(state, visible.get('orders')!, shipmentId)) return { path: 'fulfillment.customs', id: String(existing?.id || shipmentId) };
    if (type === 'fulfillment.customs.reviewReplacement' && typeof payload.orderId === 'string' && payload.orderId && !visible.get('orders')?.has(payload.orderId)) {
      return { path: 'orders', id: payload.orderId };
    }
    return null;
  }
  if (['fulfillment.documents.save', 'fulfillment.documents.issue', 'fulfillment.documents.void', 'fulfillment.documents.bl', 'fulfillment.documents.archiveExternal'].includes(type)) {
    const visible = scopedVisibility(state, scope, false);
    const existing = typeof payload.id === 'string' && payload.id ? (state.fulfillment?.documents ?? []).find((row: any) => row?.id === payload.id) : undefined;
    const shipmentId = (typeof payload.shipmentId === 'string' && payload.shipmentId) ? payload.shipmentId : existing?.shipmentId;
    if (existing && !visible.get('fulfillment.documents')?.has(existing.id)) return { path: 'fulfillment.documents', id: existing.id };
    if (shipmentId && !isShipmentFullyOwned(state, visible.get('orders')!, shipmentId)) return { path: 'fulfillment.documents', id: String(existing?.id || shipmentId) };
    return null;
  }
  if (type === 'finance.domesticInvoice.issue') {
    const visible = scopedVisibility(state, scope, false);
    const visibleOrders = visible.get('orders')!;
    if (typeof payload.orderId === 'string' && payload.orderId && !visibleOrders.has(payload.orderId)) {
      return { path: 'orders', id: payload.orderId };
    }
    if (typeof payload.shipmentId === 'string' && payload.shipmentId.trim() && !isShipmentFullyOwned(state, visibleOrders, payload.shipmentId.trim())) {
      return { path: 'fulfillment.shipments', id: payload.shipmentId.trim() };
    }
    return null;
  }
  if (type.startsWith('cost.expense.')) {
    const visible = scopedVisibility(state, scope, false);
    const visibleOrders = visible.get('orders')!;
    if (type === 'cost.expense.register') {
      if (payload.scope === 'shipment') {
        if (typeof payload.shipmentId === 'string' && payload.shipmentId && !isShipmentFullyOwned(state, visibleOrders, payload.shipmentId)) {
          return { path: 'fulfillment.shipments', id: payload.shipmentId };
        }
      } else if (payload.scope === 'orders') {
        if (Array.isArray(payload.orderIds)) {
          for (const oid of payload.orderIds) {
            if (typeof oid === 'string' && oid && !visibleOrders.has(oid)) return { path: 'orders', id: oid };
          }
        }
      }
      if (Array.isArray(payload.manual)) {
        for (const item of payload.manual) {
          if (typeof item?.orderId === 'string' && item.orderId && !visibleOrders.has(item.orderId)) {
            return { path: 'orders', id: item.orderId };
          }
        }
      }
      return null;
    }
    if (typeof payload.id === 'string' && payload.id) {
      if (!visible.get('orderCosts.expenses')?.has(payload.id)) return { path: 'orderCosts.expenses', id: payload.id };
      const exp = ((state as any).orderCosts?.expenses ?? []).find((row: any) => row?.id === payload.id);
      if (exp?.shipmentId && !isShipmentFullyOwned(state, visibleOrders, exp.shipmentId)) {
        return { path: 'fulfillment.shipments', id: exp.shipmentId };
      }
    }
    return null;
  }
  if (type === 'platform.risk.save') {
    const visible = scopedVisibility(state, scope, false);
    const src = payload.source && typeof payload.source === 'object' ? payload.source : null;
    const kind = src?.kind ? String(src.kind) : 'order';
    const rawId = src?.id ?? payload.orderId;
    const targetId = typeof rawId === 'string' ? rawId.trim() : '';
    if (kind === 'order') {
      if (targetId && !visible.get('orders')?.has(targetId)) return { path: 'orders', id: targetId };
    } else if (kind === 'invoice') {
      if (targetId && !visible.get('invoices')?.has(targetId)) return { path: 'invoices', id: targetId };
    } else if (kind === 'production') {
      if (targetId && !visible.get('productions')?.has(targetId)) return { path: 'productions', id: targetId };
    } else if (kind === 'customer') {
      if (targetId && !writableScopeCustomers(state, scope, visible).has(targetId)) return { path: 'platform.risks', id: targetId };
    } else if (kind === 'relation') {
      if (targetId) {
        const cid = state.market?.relations?.find(r => r.id === targetId)?.customerId;
        if (!cid || !writableScopeCustomers(state, scope, visible).has(cid)) return { path: 'platform.risks', id: targetId };
      }
    } else if (kind === 'supplier') {
      return { path: 'platform.risks', id: targetId || 'supplier' };
    }
    return null;
  }
  if (['platform.risk.transition', 'platform.risk.plan', 'platform.risk.escalate', 'platform.risk.withdraw'].includes(type)) {
    if (typeof payload.id === 'string' && payload.id) {
      const visible = scopedVisibility(state, scope, false);
      if (!visible.get('platform.risks')?.has(payload.id)) return { path: 'platform.risks', id: payload.id };
    }
    return null;
  }
  if (type === 'order.merge') {
    const visibleOrders = scopedVisibility(state, scope, false).get('orders');
    if (typeof payload.orderId === 'string' && payload.orderId && !visibleOrders?.has(payload.orderId)) {
      return { path: 'orders', id: payload.orderId };
    }
    if (typeof payload.sourceOrderId === 'string' && payload.sourceOrderId && !visibleOrders?.has(payload.sourceOrderId)) {
      return { path: 'orders', id: payload.sourceOrderId };
    }
    return null;
  }
  if (type === 'lc.save') {
    const visibleOrders = scopedVisibility(state, scope, false).get('orders')!;
    const orderIds = Array.isArray(payload.input?.orderIds) ? payload.input.orderIds : [];
    for (const oid of orderIds) {
      if (typeof oid === 'string' && oid && !visibleOrders.has(oid)) return { path: 'orders', id: oid };
    }
    return null;
  }
  if (type.startsWith('lc.')) {
    const visible = scopedVisibility(state, scope, false);
    const visibleOrders = visible.get('orders')!;
    if (typeof payload.id === 'string' && payload.id) {
      const lc = (state.letterOfCredits ?? []).find((row: any) => row?.id === payload.id);
      if (!lc || !Array.isArray(lc.orderIds) || !lc.orderIds.length || !lc.orderIds.every((oid: any) => typeof oid === 'string' && visibleOrders.has(oid))) {
        return { path: 'letterOfCredits', id: payload.id };
      }
    }
    if (type === 'lc.present' && typeof payload.shipmentId === 'string' && payload.shipmentId && !isShipmentFullyOwned(state, visibleOrders, payload.shipmentId)) {
      return { path: 'fulfillment.shipments', id: payload.shipmentId };
    }
    if (type === 'lc.receipt.link' && typeof payload.receiptId === 'string' && payload.receiptId) {
      if (!visible.get('receipts')?.has(payload.receiptId) || partialReceipt(state, visible, payload.receiptId).partial) {
        return { path: 'receipts', id: payload.receiptId };
      }
    }
    return null;
  }
  if (type.startsWith('fulfillment.shipments.')) {
    const visible = scopedVisibility(state, scope, false);
    const visibleOrders = visible.get('orders')!;
    if (type === 'fulfillment.shipments.sourceTerms') {
      if (typeof payload.orderId === 'string' && payload.orderId && !visibleOrders.has(payload.orderId)) {
        return { path: 'orders', id: payload.orderId };
      }
      return null;
    }
    if (type === 'fulfillment.shipments.save') {
      if (typeof payload.id === 'string' && payload.id && !isShipmentFullyOwned(state, visibleOrders, payload.id)) {
        return { path: 'fulfillment.shipments', id: payload.id };
      }
      if (Array.isArray(payload.lines)) {
        for (const line of payload.lines) {
          if (typeof line?.orderId === 'string' && line.orderId && !visibleOrders.has(line.orderId)) {
            return { path: 'orders', id: line.orderId };
          }
        }
      }
      if (typeof payload.shippingPlanId === 'string' && payload.shippingPlanId && !visible.get('fulfillment.shippingPlans')?.has(payload.shippingPlanId)) {
        return { path: 'fulfillment.shippingPlans', id: payload.shippingPlanId };
      }
      return null;
    }
    if (typeof payload.id === 'string' && payload.id && !isShipmentFullyOwned(state, visibleOrders, payload.id)) {
      return { path: 'fulfillment.shipments', id: payload.id };
    }
    return null;
  }
  if (type === 'fulfillment.inventory.shipment.link' || type === 'fulfillment.inventory.shipment.unlink' || type === 'fulfillment.inventory.shipment.correct') {
    const visible = scopedVisibility(state, scope, false);
    const visibleOrders = visible.get('orders')!;
    if (typeof payload.issueId === 'string' && payload.issueId) {
      if (!visible.get('fulfillment.stockMovements')?.has(payload.issueId)) {
        return { path: 'fulfillment.stockMovements', id: payload.issueId };
      }
      const issue = (state.fulfillment?.stockMovements ?? []).find((row: any) => row?.id === payload.issueId);
      if (issue?.shipmentLink?.shipmentId && !isShipmentFullyOwned(state, visibleOrders, issue.shipmentLink.shipmentId)) {
        return { path: 'fulfillment.shipments', id: issue.shipmentLink.shipmentId };
      }
    }
    if (typeof payload.shipmentId === 'string' && payload.shipmentId && !isShipmentFullyOwned(state, visibleOrders, payload.shipmentId)) {
      return { path: 'fulfillment.shipments', id: payload.shipmentId };
    }
    return null;
  }
  if (['fulfillment.procurement.save', 'fulfillment.procurement.submit', 'fulfillment.procurement.withdraw', 'fulfillment.procurement.send', 'fulfillment.procurement.confirm', 'fulfillment.procurement.amend', 'fulfillment.procurement.document', 'fulfillment.procurement.delete', 'fulfillment.procurement.sendWarehouse', 'fulfillment.procurement.receive', 'fulfillment.materials.deliver'].includes(type)) {
    const visible = scopedVisibility(state, scope, false);
    if (type === 'fulfillment.procurement.save' && typeof payload.orderId === 'string' && payload.orderId && !visible.get('orders')?.has(payload.orderId)) {
      return { path: 'orders', id: payload.orderId };
    }
    if (typeof payload.id === 'string' && payload.id) {
      if (!isPurchaseGroupFullyOwned(state, visible, payload.id)) {
        return { path: 'fulfillment.purchases', id: payload.id };
      }
    }
    return null;
  }
  if (type.startsWith('fulfillment.inventory.quarantine.')) {
    const visible = scopedVisibility(state, scope, false);
    if (typeof payload.returnId === 'string' && payload.returnId) {
      if (!visible.get('fulfillment.stockMovements')?.has(payload.returnId)) {
        return { path: 'fulfillment.stockMovements', id: payload.returnId };
      }
      const movement = (state.fulfillment?.stockMovements ?? []).find((row: any) => row?.id === payload.returnId);
      if (!movement || !visible.get('fulfillment.stock')?.has(movement.stockId)) {
        return { path: 'fulfillment.stock', id: String(movement?.stockId || payload.returnId) };
      }
      const stock = (state.fulfillment?.stock ?? []).find((row: any) => row?.id === movement.stockId);
      if (stock?.purchaseId && !isPurchaseGroupFullyOwned(state, visible, stock.purchaseId)) {
        return { path: 'fulfillment.purchases', id: stock.purchaseId };
      }
    }
    return null;
  }
  if (['fulfillment.procurement.receive.reverse', 'fulfillment.procurement.rejectReceived', 'fulfillment.procurement.return', 'fulfillment.procurement.return.reverse'].includes(type)) {
    if (typeof payload.receiptId === 'string' && payload.receiptId) {
      const visible = scopedVisibility(state, scope, false);
      if (!visible.get('fulfillment.receipts')?.has(payload.receiptId)) {
        return { path: 'fulfillment.receipts', id: payload.receiptId };
      }
      const receipt = (state.fulfillment?.receipts ?? []).find((row: any) => row?.id === payload.receiptId);
      if (!receipt || !isPurchaseGroupFullyOwned(state, visible, receipt.purchaseId)) {
        return { path: 'fulfillment.purchases', id: receipt?.purchaseId ?? payload.receiptId };
      }
    }
    return null;
  }
  if (type === 'sourcing.purchase.transfer') {
    if (typeof payload.purchaseId === 'string' && payload.purchaseId) {
      const visible = scopedVisibility(state, scope, false);
      if (!isPurchaseGroupFullyOwned(state, visible, payload.purchaseId)) {
        return { path: 'fulfillment.purchases', id: payload.purchaseId };
      }
    }
    return null;
  }
  if (type === 'fulfillment.qc.dispose') {
    const visible = scopedVisibility(state, scope, false);
    if (typeof payload.id === 'string' && payload.id && !visible.get('fulfillment.qcTasks')?.has(payload.id)) {
      return { path: 'fulfillment.qcTasks', id: payload.id };
    }
    if (payload.kind === 'chargeback') {
      const task = (state.fulfillment?.qcTasks ?? []).find((row: any) => row?.id === payload.id);
      const taskProdId = task?.source?.kind === 'orderLine' ? task.source.productionId : undefined;
      const branch = taskProdId
        ? (state.productions ?? []).find((job: any) => job?.id === taskProdId)
        : undefined;
      const purchaseId = (typeof payload.purchaseId === 'string' && payload.purchaseId) ? payload.purchaseId : branch?.sourcePurchaseId;
      if (typeof purchaseId === 'string' && purchaseId && !isPurchaseGroupFullyOwned(state, visible, purchaseId)) {
        return { path: 'fulfillment.purchases', id: purchaseId };
      }
    }
    return null;
  }
  if (type === 'fulfillment.procurement.amend.withdraw') {
    if (typeof payload.id === 'string' && payload.id) {
      const visible = scopedVisibility(state, scope, false);
      const purchase = (state.fulfillment?.purchases ?? []).find((row: any) => Array.isArray(row?.amendments) && row.amendments.some((a: any) => a?.id === payload.id));
      if (!purchase || !isPurchaseGroupFullyOwned(state, visible, purchase.id)) {
        return { path: 'fulfillment.purchases', id: purchase?.id ?? payload.id };
      }
    }
    return null;
  }
  if (type === 'fulfillment.procurement.saveBatch') {
    const visibleOrders = scopedVisibility(state, scope, false).get('orders')!;
    if (Array.isArray(payload.items)) {
      for (const item of payload.items) {
        if (typeof item?.orderId === 'string' && item.orderId && !visibleOrders.has(item.orderId)) {
          return { path: 'orders', id: item.orderId };
        }
      }
    }
    return null;
  }
  if (type.startsWith('payable.') && type !== 'payable.request.decide') {
    const visible = scopedVisibility(state, scope, false);
    const payables: any = (state as any).payables ?? {};
    const checkPurchase = (pid: unknown) =>
      typeof pid === 'string' && pid && !isPurchaseGroupFullyOwned(state, visible, pid)
        ? { path: 'fulfillment.purchases', id: pid }
        : null;
    if (type === 'payable.purchase.cancel') {
      const v1 = checkPurchase(payload.purchaseId);
      if (v1) return v1;
      return checkPurchase(payload.targetPurchaseId);
    }
    if (type === 'payable.bill.register') {
      if (Array.isArray(payload.lines)) {
        for (const line of payload.lines) {
          const vp = checkPurchase(line?.purchaseId);
          if (vp) return vp;
          if (typeof line?.settlementId === 'string' && line.settlementId) {
            if (!visible.get('payables.settlements')?.has(line.settlementId)) {
              return { path: 'payables.settlements', id: line.settlementId };
            }
            const st = (payables.settlements ?? []).find((row: any) => row?.id === line.settlementId);
            const vs = checkPurchase(st?.purchaseId);
            if (vs) return vs;
          }
        }
      }
      return null;
    }
    if (type === 'payable.bill.classify' || type === 'payable.bill.void') {
      if (typeof payload.id === 'string' && payload.id) {
        if (!visible.get('payables.bills')?.has(payload.id)) return { path: 'payables.bills', id: payload.id };
        const bill = (payables.bills ?? []).find((row: any) => row?.id === payload.id);
        if (bill && !isPayableRowFullyOwned(state, visible, 'payables.bills', bill)) return { path: 'payables.bills', id: payload.id };
      }
      return null;
    }
    if (type === 'payable.bill.link') {
      if (typeof payload.id === 'string' && payload.id) {
        if (!visible.get('payables.bills')?.has(payload.id)) return { path: 'payables.bills', id: payload.id };
        const bill = (payables.bills ?? []).find((row: any) => row?.id === payload.id);
        if (bill && !isPayableRowFullyOwned(state, visible, 'payables.bills', bill)) return { path: 'payables.bills', id: payload.id };
      }
      if (Array.isArray(payload.links)) {
        for (const link of payload.links) {
          const vp = checkPurchase(link?.purchaseId);
          if (vp) return vp;
          if (typeof link?.settlementId === 'string' && link.settlementId) {
            if (!visible.get('payables.settlements')?.has(link.settlementId)) return { path: 'payables.settlements', id: link.settlementId };
            const st = (payables.settlements ?? []).find((row: any) => row?.id === link.settlementId);
            const vs = checkPurchase(st?.purchaseId);
            if (vs) return vs;
          }
        }
      }
      return null;
    }
    if (type === 'payable.deduction.register') {
      if (typeof payload.billId === 'string' && payload.billId) {
        if (!visible.get('payables.bills')?.has(payload.billId)) return { path: 'payables.bills', id: payload.billId };
        const bill = (payables.bills ?? []).find((row: any) => row?.id === payload.billId);
        if (bill && !isPayableRowFullyOwned(state, visible, 'payables.bills', bill)) return { path: 'payables.bills', id: payload.billId };
      }
      if (typeof payload.recoveryId === 'string' && payload.recoveryId) {
        const ownerClaim = (state.platform?.claims ?? []).find((c: any) => Array.isArray(c?.coordination?.recoveries) && c.coordination.recoveries.some((r: any) => r?.id === payload.recoveryId));
        if (!ownerClaim || !visible.get('platform.claims')?.has(ownerClaim.id)) {
          return { path: 'platform.claims', id: ownerClaim?.id ?? payload.recoveryId };
        }
      }
      return null;
    }
    if (type === 'payable.deduction.reverse') {
      if (typeof payload.id === 'string' && payload.id) {
        if (!visible.get('payables.deductions')?.has(payload.id)) return { path: 'payables.deductions', id: payload.id };
        const ded = (payables.deductions ?? []).find((row: any) => row?.id === payload.id);
        if (ded && !isPayableRowFullyOwned(state, visible, 'payables.deductions', ded)) return { path: 'payables.deductions', id: payload.id };
      }
      return null;
    }
    if (type === 'payable.prepayment.refund') return checkPurchase(payload.purchaseId);
    if (type === 'payable.prepayment.transfer') return checkPurchase(payload.purchaseId) || checkPurchase(payload.targetPurchaseId);
    if (type === 'payable.prepayment.reverse') {
      if (typeof payload.id === 'string' && payload.id) {
        if (!visible.get('payables.prepaymentMoves')?.has(payload.id)) return { path: 'payables.prepaymentMoves', id: payload.id };
        const mv = (payables.prepaymentMoves ?? []).find((row: any) => row?.id === payload.id);
        if (mv && !isPayableRowFullyOwned(state, visible, 'payables.prepaymentMoves', mv)) return { path: 'payables.prepaymentMoves', id: payload.id };
      }
      return null;
    }
    if (type === 'payable.plan.register') return checkPurchase(payload.purchaseId);
    if (type === 'payable.plan.cancel') {
      if (typeof payload.id === 'string' && payload.id) {
        if (!visible.get('payables.plans')?.has(payload.id)) return { path: 'payables.plans', id: payload.id };
        const plan = (payables.plans ?? []).find((row: any) => row?.id === payload.id);
        const vp = checkPurchase(plan?.purchaseId);
        if (vp) return vp;
      }
      return null;
    }
    if (type === 'payable.request.submit') {
      if (payload.purpose === 'prepayment' && typeof payload.planId === 'string' && payload.planId) {
        if (!visible.get('payables.plans')?.has(payload.planId)) return { path: 'payables.plans', id: payload.planId };
        const plan = (payables.plans ?? []).find((row: any) => row?.id === payload.planId);
        return checkPurchase(plan?.purchaseId);
      }
      if (payload.purpose === 'settlement' && typeof payload.settlementId === 'string' && payload.settlementId) {
        if (!visible.get('payables.settlements')?.has(payload.settlementId)) return { path: 'payables.settlements', id: payload.settlementId };
        const settlement = (payables.settlements ?? []).find((row: any) => row?.id === payload.settlementId);
        return checkPurchase(settlement?.purchaseId);
      }
      if (payload.purpose === 'bill') {
        if (Array.isArray(payload.lines)) {
          for (const line of payload.lines) {
            if (typeof line?.billId === 'string' && line.billId) {
              if (!visible.get('payables.bills')?.has(line.billId)) return { path: 'payables.bills', id: line.billId };
              const bill = (payables.bills ?? []).find((row: any) => row?.id === line.billId);
              if (bill && !isPayableRowFullyOwned(state, visible, 'payables.bills', bill)) return { path: 'payables.bills', id: line.billId };
            }
          }
        }
        if (typeof payload.planId === 'string' && payload.planId) {
          if (!visible.get('payables.plans')?.has(payload.planId)) return { path: 'payables.plans', id: payload.planId };
          const plan = (payables.plans ?? []).find((row: any) => row?.id === payload.planId);
          const vp = checkPurchase(plan?.purchaseId);
          if (vp) return vp;
        }
      }
      return null;
    }
    if (type === 'payable.request.cancel') {
      if (typeof payload.id === 'string' && payload.id) {
        if (!visible.get('payables.requests')?.has(payload.id)) return { path: 'payables.requests', id: payload.id };
        const req = (payables.requests ?? []).find((row: any) => row?.id === payload.id);
        if (req && !isPayableRowFullyOwned(state, visible, 'payables.requests', req)) return { path: 'payables.requests', id: payload.id };
      }
      return null;
    }
    if (type === 'payable.payment.register') {
      if (typeof payload.requestId === 'string' && payload.requestId) {
        if (!visible.get('payables.requests')?.has(payload.requestId)) return { path: 'payables.requests', id: payload.requestId };
        const req = (payables.requests ?? []).find((row: any) => row?.id === payload.requestId);
        if (req && !isPayableRowFullyOwned(state, visible, 'payables.requests', req)) return { path: 'payables.requests', id: payload.requestId };
      } else if (!Array.isArray(payload.allocations) || !payload.allocations.length) {
        return { path: 'payables.payments', id: String(payload.supplierId || 'unallocated') };
      }
      if (Array.isArray(payload.allocations)) {
        for (const a of payload.allocations) {
          if (typeof a?.billId === 'string' && a.billId) {
            if (!visible.get('payables.bills')?.has(a.billId)) return { path: 'payables.bills', id: a.billId };
            const bill = (payables.bills ?? []).find((row: any) => row?.id === a.billId);
            if (bill && !isPayableRowFullyOwned(state, visible, 'payables.bills', bill)) return { path: 'payables.bills', id: a.billId };
          }
        }
      }
      return null;
    }
    if (type === 'payable.payment.backfill') {
      if (typeof payload.planId === 'string' && payload.planId) {
        if (!visible.get('payables.plans')?.has(payload.planId)) return { path: 'payables.plans', id: payload.planId };
        const plan = (payables.plans ?? []).find((row: any) => row?.id === payload.planId);
        const vp = checkPurchase(plan?.purchaseId);
        if (vp) return vp;
      }
      if (typeof payload.billId === 'string' && payload.billId) {
        if (!visible.get('payables.bills')?.has(payload.billId)) return { path: 'payables.bills', id: payload.billId };
        const bill = (payables.bills ?? []).find((row: any) => row?.id === payload.billId);
        if (bill && !isPayableRowFullyOwned(state, visible, 'payables.bills', bill)) return { path: 'payables.bills', id: payload.billId };
      }
      return null;
    }
    if (type === 'payable.payment.plan') {
      if (typeof payload.supplierPaymentId === 'string' && payload.supplierPaymentId) {
        if (!visible.get('payables.payments')?.has(payload.supplierPaymentId)) return { path: 'payables.payments', id: payload.supplierPaymentId };
        const pay = (payables.payments ?? []).find((row: any) => row?.id === payload.supplierPaymentId);
        if (pay && !isPayableRowFullyOwned(state, visible, 'payables.payments', pay)) return { path: 'payables.payments', id: payload.supplierPaymentId };
      }
      if (typeof payload.planId === 'string' && payload.planId) {
        if (!visible.get('payables.plans')?.has(payload.planId)) return { path: 'payables.plans', id: payload.planId };
        const plan = (payables.plans ?? []).find((row: any) => row?.id === payload.planId);
        const vp = checkPurchase(plan?.purchaseId);
        if (vp) return vp;
      }
      return null;
    }
    if (type === 'payable.payment.allocate') {
      if (typeof payload.supplierPaymentId === 'string' && payload.supplierPaymentId) {
        if (!visible.get('payables.payments')?.has(payload.supplierPaymentId)) return { path: 'payables.payments', id: payload.supplierPaymentId };
        const pay = (payables.payments ?? []).find((row: any) => row?.id === payload.supplierPaymentId);
        if (pay && !isPayableRowFullyOwned(state, visible, 'payables.payments', pay)) return { path: 'payables.payments', id: payload.supplierPaymentId };
      }
      if (Array.isArray(payload.allocations)) {
        for (const a of payload.allocations) {
          if (typeof a?.billId === 'string' && a.billId) {
            if (!visible.get('payables.bills')?.has(a.billId)) return { path: 'payables.bills', id: a.billId };
            const bill = (payables.bills ?? []).find((row: any) => row?.id === a.billId);
            if (bill && !isPayableRowFullyOwned(state, visible, 'payables.bills', bill)) return { path: 'payables.bills', id: a.billId };
          }
        }
      }
      return null;
    }
    if (type === 'payable.payment.reverse') {
      if (typeof payload.supplierPaymentId === 'string' && payload.supplierPaymentId) {
        if (!visible.get('payables.payments')?.has(payload.supplierPaymentId)) return { path: 'payables.payments', id: payload.supplierPaymentId };
        const pay = (payables.payments ?? []).find((row: any) => row?.id === payload.supplierPaymentId);
        if (pay && !isPayableRowFullyOwned(state, visible, 'payables.payments', pay)) return { path: 'payables.payments', id: payload.supplierPaymentId };
      }
      return null;
    }
    if (type === 'payable.allocation.reverse') {
      if (typeof payload.allocationId === 'string' && payload.allocationId) {
        if (!visible.get('payables.allocations')?.has(payload.allocationId)) return { path: 'payables.allocations', id: payload.allocationId };
        const alloc = (payables.allocations ?? []).find((row: any) => row?.id === payload.allocationId);
        if (alloc && !isPayableRowFullyOwned(state, visible, 'payables.allocations', alloc)) return { path: 'payables.allocations', id: payload.allocationId };
      }
      return null;
    }
    if (type === 'payable.settlement.submit') {
      const vp = checkPurchase(payload.purchaseId);
      if (vp) return vp;
      if (Array.isArray(payload.receiptIds)) {
        for (const rid of payload.receiptIds) {
          if (typeof rid === 'string' && rid && !visible.get('fulfillment.receipts')?.has(rid)) {
            return { path: 'fulfillment.receipts', id: rid };
          }
        }
      }
      return null;
    }
    if (['payable.settlement.cancel', 'payable.settlement.confirm', 'payable.settlement.return', 'payable.settlement.reverse'].includes(type)) {
      if (typeof payload.id === 'string' && payload.id) {
        if (!visible.get('payables.settlements')?.has(payload.id)) return { path: 'payables.settlements', id: payload.id };
        const settlement = (payables.settlements ?? []).find((row: any) => row?.id === payload.id);
        const vp = checkPurchase(settlement?.purchaseId);
        if (vp) return vp;
      }
      return null;
    }
    if (type === 'payable.disposal.review' || type === 'payable.disposal.reverse') {
      if (typeof payload.returnId === 'string' && payload.returnId) {
        if (!visible.get('fulfillment.stockMovements')?.has(payload.returnId)) {
          return { path: 'fulfillment.stockMovements', id: payload.returnId };
        }
        const move = (state.fulfillment?.stockMovements ?? []).find((m: any) => m?.id === payload.returnId);
        const stock = move ? (state.fulfillment?.stock ?? []).find((st: any) => st?.id === move.stockId) : undefined;
        const purchaseId = stock?.purchaseId;
        if (purchaseId && !isPurchaseGroupFullyOwned(state, visible, purchaseId)) {
          return { path: 'fulfillment.stockMovements', id: payload.returnId };
        }
      }
      return null;
    }
  }
  if (type.startsWith('rebate.claim.')) {
    const visible = scopedVisibility(state, scope, false);
    if (type === 'rebate.claim.file') {
      if (typeof payload.customsId === 'string' && payload.customsId) {
        if (!visible.get('fulfillment.customs')?.has(payload.customsId)) return { path: 'fulfillment.customs', id: payload.customsId };
        const cus = (state.fulfillment?.customs ?? []).find((row: any) => row?.id === payload.customsId);
        if (cus?.shipmentId && !isShipmentFullyOwned(state, visible.get('orders')!, cus.shipmentId)) {
          return { path: 'fulfillment.customs', id: payload.customsId };
        }
      }
      if (Array.isArray(payload.billIds)) {
        for (const bid of payload.billIds) {
          if (typeof bid === 'string' && bid) {
            if (!visible.get('payables.bills')?.has(bid)) return { path: 'payables.bills', id: bid };
            const bill = (state.payables?.bills ?? []).find((row: any) => row?.id === bid);
            if (bill && !isPayableRowFullyOwned(state, visible, 'payables.bills', bill)) {
              return { path: 'payables.bills', id: bid };
            }
          }
        }
      }
      return null;
    }
    if (typeof payload.id === 'string' && payload.id) {
      if (!visible.get('exportRebate.claims')?.has(payload.id)) {
        return { path: 'exportRebate.claims', id: payload.id };
      }
      const claim = (state.exportRebate?.claims ?? []).find((row: any) => row?.id === payload.id);
      if (claim && Array.isArray(claim.lines) && claim.lines.some((l: any) => {
        if (typeof l?.billId !== 'string' || !l.billId) return false;
        if (!visible.get('payables.bills')?.has(l.billId)) return true;
        const bill = (state.payables?.bills ?? []).find((row: any) => row?.id === l.billId);
        return Boolean(bill && !isPayableRowFullyOwned(state, visible, 'payables.bills', bill));
      })) {
        return { path: 'exportRebate.claims', id: payload.id };
      }
    }
    if (type === 'rebate.claim.receive' && typeof payload.receiptId === 'string' && payload.receiptId) {
      if (!visible.get('receipts')?.has(payload.receiptId) || partialReceipt(state, visible, payload.receiptId).partial) {
        return { path: 'receipts', id: payload.receiptId };
      }
    }
    return null;
  }
  if (type === 'funding.assign' || type === 'funding.release') {
    const visible = scopedVisibility(state, scope, false);
    const visibleOrders = visible.get('orders')!;
    const visibleAssignments = visible.get('orderFunding.assignments')!;
    if (type === 'funding.release') {
      if (typeof payload.id === 'string' && payload.id) {
        const assignment = (state.orderFunding?.assignments ?? []).find((row: any) => row?.id === payload.id);
        if (!assignment || !visibleAssignments.has(assignment.id) || (assignment.orderId && !visibleOrders.has(assignment.orderId))) {
          return { path: 'orderFunding.assignments', id: payload.id };
        }
      }
      return null;
    }
    if (typeof payload.id === 'string' && payload.id && !visibleAssignments.has(payload.id)) {
      return { path: 'orderFunding.assignments', id: payload.id };
    }
    if (typeof payload.orderId === 'string' && payload.orderId) {
      if (!visibleOrders.has(payload.orderId)) return { path: 'orders', id: payload.orderId };
    } else {
      return { path: 'orderFunding.assignments', id: String(payload.id || payload.receiptId || 'customer-balance') };
    }
    if (typeof payload.receiptId === 'string' && payload.receiptId) {
      if (!visible.get('receipts')?.has(payload.receiptId) || partialReceipt(state, visible, payload.receiptId).partial) {
        return { path: 'receipts', id: payload.receiptId };
      }
    }
    return null;
  }
  if (type === 'finance.reconcile' || type === 'finance.acceptSuggestions') {
    const visible = scopedVisibility(state, scope, false);
    const visibleReceipts = visible.get('receipts')!;
    const visibleInvoices = visible.get('invoices')!;
    const resolveInv = (ref: unknown) => {
      if (typeof ref !== 'string' || !ref.trim()) return undefined;
      return (state.invoices ?? []).find(v => v.id === ref)
        || (state.invoices ?? []).find(v => v.code === ref && !v.voidedAt)
        || (state.invoices ?? []).find(v => v.code === ref);
    };
    if (type === 'finance.acceptSuggestions') {
      const ids = Array.isArray(payload.receiptIds) ? payload.receiptIds : [];
      for (const rid of ids) {
        if (typeof rid === 'string' && rid) {
          if (!visibleReceipts.has(rid) || partialReceipt(state, visible, rid).partial) {
            return { path: 'receipts', id: rid };
          }
          const receipt = (state.receipts ?? []).find((r: any) => r?.id === rid);
          if (typeof receipt?.suggest === 'string' && receipt.suggest.trim()) {
            const inv = resolveInv(receipt.suggest);
            if (!inv || !visibleInvoices.has(inv.id)) {
              return { path: 'invoices', id: inv?.id ?? receipt.suggest };
            }
          }
        }
      }
      return null;
    }
    if (typeof payload.receiptId === 'string' && payload.receiptId) {
      if (!visibleReceipts.has(payload.receiptId) || partialReceipt(state, visible, payload.receiptId).partial) {
        return { path: 'receipts', id: payload.receiptId };
      }
    }
    const refs = Array.isArray(payload.lines) ? payload.lines.map((l: any) => l?.invoiceId) : [payload.invoiceId];
    for (const ref of refs) {
      if (typeof ref === 'string' && ref.trim()) {
        const inv = resolveInv(ref);
        if (!inv || !visibleInvoices.has(inv.id)) return { path: 'invoices', id: inv?.id ?? ref };
      }
    }
    return null;
  }
  if (type === 'finance.allocation.reverse') {
    if (typeof payload.allocationId === 'string' && payload.allocationId) {
      const visible = scopedVisibility(state, scope, false);
      const alloc = (state.allocations ?? []).find((row: any) => row?.id === payload.allocationId);
      if (!alloc || !visible.get('allocations')?.has(alloc.id) || !visible.get('invoices')?.has(alloc.invoiceId) || !visible.get('receipts')?.has(alloc.receiptId) || partialReceipt(state, visible, alloc.receiptId).partial) {
        return { path: 'allocations', id: payload.allocationId };
      }
    }
    return null;
  }
  if (type === 'finance.advance.apply') {
    if (typeof payload.assignmentId === 'string' && payload.assignmentId) {
      const visible = scopedVisibility(state, scope, false);
      const assignment = (state.orderFunding?.assignments ?? []).find((row: any) => row?.id === payload.assignmentId);
      if (!assignment || !visible.get('orderFunding.assignments')?.has(assignment.id) || !assignment.orderId || !visible.get('orders')?.has(assignment.orderId) || !visible.get('receipts')?.has(assignment.receiptId) || partialReceipt(state, visible, assignment.receiptId).partial) {
        return { path: 'orderFunding.assignments', id: payload.assignmentId };
      }
    }
    return null;
  }
  if (type === 'platform.credit.apply' || type === 'platform.credit.refund') {
    const visible = scopedVisibility(state, scope, false);
    if (typeof payload.creditId === 'string' && payload.creditId && !visible.get('platform.credits')?.has(payload.creditId)) {
      return { path: 'platform.credits', id: payload.creditId };
    }
    if (type === 'platform.credit.apply' && typeof payload.invoiceId === 'string' && payload.invoiceId && !visible.get('invoices')?.has(payload.invoiceId)) {
      return { path: 'invoices', id: payload.invoiceId };
    }
    return null;
  }
  if (type === 'platform.pricing.save' || type === 'platform.pricing.apply') {
    const visible = scopedVisibility(state, scope, false);
    if (type === 'platform.pricing.save') {
      if (typeof payload.orderId === 'string' && payload.orderId && !visible.get('orders')?.has(payload.orderId)) {
        return { path: 'orders', id: payload.orderId };
      }
      if (typeof payload.quotationId === 'string' && payload.quotationId && !visible.get('market.quotations')?.has(payload.quotationId)) {
        return { path: 'market.quotations', id: payload.quotationId };
      }
      if (typeof payload.fabricCostSnapshotId === 'string' && payload.fabricCostSnapshotId && !visible.get('platform.fabricCostSnapshots')?.has(payload.fabricCostSnapshotId)) {
        return { path: 'platform.fabricCostSnapshots', id: payload.fabricCostSnapshotId };
      }
      return null;
    }
    if (typeof payload.id === 'string' && payload.id) {
      if (!visible.get('platform.pricing')?.has(payload.id)) return { path: 'platform.pricing', id: payload.id };
      const row = (state.platform?.pricing ?? []).find((item: any) => item?.id === payload.id);
      if (row?.quotationId && !visible.get('market.quotations')?.has(row.quotationId)) {
        return { path: 'market.quotations', id: row.quotationId };
      }
    }
    return null;
  }
  if (type === 'platform.bom.save' || type === 'platform.bom.transition') {
    const visible = scopedVisibility(state, scope, false);
    if (typeof payload.id === 'string' && payload.id && !visible.get('platform.boms')?.has(payload.id)) {
      return { path: 'platform.boms', id: payload.id };
    }
    if (type === 'platform.bom.save') {
      if (typeof payload.orderId === 'string' && payload.orderId && !visible.get('orders')?.has(payload.orderId)) {
        return { path: 'orders', id: payload.orderId };
      }
      if (typeof payload.devId === 'string' && payload.devId && !visible.get('devs')?.has(payload.devId)) {
        return { path: 'devs', id: payload.devId };
      }
      if (typeof payload.versionId === 'string' && payload.versionId && !visible.get('versions')?.has(payload.versionId)) {
        return { path: 'versions', id: payload.versionId };
      }
    }
    return null;
  }
  if (type === 'platform.invoice.save' || type === 'platform.invoice.issue') {
    const visible = scopedVisibility(state, scope, false);
    if (typeof payload.id === 'string' && payload.id) {
      if (!visible.get('platform.invoiceDrafts')?.has(payload.id)) return { path: 'platform.invoiceDrafts', id: payload.id };
      const draft = (state.platform?.invoiceDrafts ?? []).find((item: any) => item?.id === payload.id);
      if (draft?.orderId && !visible.get('orders')?.has(draft.orderId)) return { path: 'orders', id: draft.orderId };
    }
    if (type === 'platform.invoice.save' && typeof payload.orderId === 'string' && payload.orderId && !visible.get('orders')?.has(payload.orderId)) {
      return { path: 'orders', id: payload.orderId };
    }
    return null;
  }
  if (type.startsWith('platform.claim.') && type !== 'platform.claim.decide') {
    const visible = scopedVisibility(state, scope, false);
    const claims = state.platform?.claims ?? [];
    if (type === 'platform.claim.create') {
      if (typeof payload.orderId === 'string' && payload.orderId && !visible.get('orders')?.has(payload.orderId)) {
        return { path: 'orders', id: payload.orderId };
      }
      if (typeof payload.invoiceId === 'string' && payload.invoiceId && !visible.get('invoices')?.has(payload.invoiceId)) {
        return { path: 'invoices', id: payload.invoiceId };
      }
      return null;
    }
    if (type === 'platform.claim.disposition' || type === 'platform.claim.recovery.open') {
      if (typeof payload.claimId === 'string' && payload.claimId && !visible.get('platform.claims')?.has(payload.claimId)) {
        return { path: 'platform.claims', id: payload.claimId };
      }
      return null;
    }
    if (['platform.claim.attachFiles', 'platform.claim.cancel', 'platform.claim.close', 'platform.claim.notify', 'platform.claim.verify'].includes(type)) {
      if (typeof payload.id === 'string' && payload.id && !visible.get('platform.claims')?.has(payload.id)) {
        return { path: 'platform.claims', id: payload.id };
      }
      return null;
    }
    if (['platform.claim.updateDraft', 'platform.claim.submit', 'platform.claim.execute', 'platform.claim.replacement.createOrder'].includes(type)) {
      if (typeof payload.id === 'string' && payload.id) {
        const owner = claims.find((c: any) => Array.isArray(c?.dispositions) && c.dispositions.some((d: any) => d?.id === payload.id));
        if (!owner || !visible.get('platform.claims')?.has(owner.id)) {
          return { path: 'platform.claims', id: owner?.id ?? payload.id };
        }
      }
      return null;
    }
    if (type.startsWith('platform.claim.recovery.')) {
      if (typeof payload.id === 'string' && payload.id) {
        const owner = claims.find((c: any) => Array.isArray(c?.coordination?.recoveries) && c.coordination.recoveries.some((r: any) => r?.id === payload.id));
        if (!owner || !visible.get('platform.claims')?.has(owner.id)) {
          return { path: 'platform.claims', id: owner?.id ?? payload.id };
        }
        if ((type === 'platform.claim.recovery.receipt.allocate' || type === 'platform.claim.recovery.settle') && typeof payload.receiptId === 'string' && payload.receiptId) {
          if (!visible.get('receipts')?.has(payload.receiptId) || partialReceipt(state, visible, payload.receiptId).partial) {
            return { path: 'receipts', id: payload.receiptId };
          }
        }
        if (type === 'platform.claim.recovery.settlement.reverse' && typeof payload.settlementId === 'string' && payload.settlementId) {
          const rec = owner.coordination?.recoveries?.find((r: any) => r?.id === payload.id);
          const entry = rec?.settlements?.find((s: any) => s?.id === payload.settlementId);
          if (entry?.kind === 'receipt' && entry.receiptId && (!visible.get('receipts')?.has(entry.receiptId) || partialReceipt(state, visible, entry.receiptId).partial)) {
            return { path: 'receipts', id: entry.receiptId };
          }
        }
      }
      return null;
    }
    return null;
  }
  if (type === 'fulfillment.claimInventory.warehouse.save') {
    return { path: 'fulfillment.stock', id: String(payload.id || 'company-warehouses') };
  }
  if (type.startsWith('fulfillment.claimInventory.')) {
    const visible = scopedVisibility(state, scope, false);
    if (typeof payload.goodsId === 'string' && payload.goodsId) {
      const goods = (state.platform?.claimGoods ?? []).find((g: any) => g?.id === payload.goodsId);
      if (!goods || !visible.get('platform.claimGoods')?.has(goods.id) || (goods.claimId && !visible.get('platform.claims')?.has(goods.claimId))) {
        return { path: 'platform.claimGoods', id: payload.goodsId };
      }
    }
    if (typeof payload.receivedEventId === 'string' && payload.receivedEventId) {
      const known = (state.fulfillment?.receivedRecords ?? []).some((r: any) => r?.id === payload.receivedEventId);
      if (known && !visible.get('fulfillment.receivedRecords')?.has(payload.receivedEventId)) {
        return { path: 'fulfillment.receivedRecords', id: payload.receivedEventId };
      }
    }
    return null;
  }
  if (type.startsWith('fulfillment.stock.') && type !== 'fulfillment.stock.count.decide') {
    const visible = scopedVisibility(state, scope, false);
    const visibleOrders = visible.get('orders')!;
    const visibleStock = visible.get('fulfillment.stock')!;
    if (type === 'fulfillment.stock.receiveOther') {
      if (typeof payload.orderId === 'string' && payload.orderId && !visibleOrders.has(payload.orderId)) {
        return { path: 'orders', id: payload.orderId };
      }
      return null;
    }
    if (type === 'fulfillment.stock.reserve') {
      if (typeof payload.stockId === 'string' && payload.stockId && !visibleStock.has(payload.stockId)) {
        return { path: 'fulfillment.stock', id: payload.stockId };
      }
      if (typeof payload.orderId === 'string' && payload.orderId && !visibleOrders.has(payload.orderId)) {
        return { path: 'orders', id: payload.orderId };
      }
      return null;
    }
    if (type === 'fulfillment.stock.release') {
      if (typeof payload.stockId === 'string' && payload.stockId && !visibleStock.has(payload.stockId)) {
        return { path: 'fulfillment.stock', id: payload.stockId };
      }
      if (typeof payload.reservationId === 'string' && payload.reservationId) {
        const stock = (state.fulfillment?.stock ?? []).find((s: any) => s?.id === payload.stockId);
        const reservation = (stock?.reservations ?? []).find((r: any) => r?.id === payload.reservationId);
        if (!reservation || (reservation.orderId && !visibleOrders.has(reservation.orderId)) || (reservation.shipmentId && !isShipmentFullyOwned(state, visibleOrders, reservation.shipmentId))) {
          return { path: 'orders', id: reservation?.orderId ?? payload.reservationId };
        }
      }
      return null;
    }
    if (type === 'fulfillment.stock.transfer') {
      if (typeof payload.stockId === 'string' && payload.stockId && !visibleStock.has(payload.stockId)) {
        return { path: 'fulfillment.stock', id: payload.stockId };
      }
      return null;
    }
    if (type === 'fulfillment.stock.transfer.receive') {
      if (typeof payload.id === 'string' && payload.id) {
        if (!visible.get('fulfillment.stockTransfers')?.has(payload.id)) {
          return { path: 'fulfillment.stockTransfers', id: payload.id };
        }
        const transfer = (state.fulfillment?.stockTransfers ?? []).find((t: any) => t?.id === payload.id);
        if (transfer?.stockId && !visibleStock.has(transfer.stockId)) {
          return { path: 'fulfillment.stock', id: transfer.stockId };
        }
      }
      return null;
    }
    if (type === 'fulfillment.stock.count') {
      if (Array.isArray(payload.lines)) {
        for (const line of payload.lines) {
          if (typeof line?.stockId === 'string' && line.stockId && !visibleStock.has(line.stockId)) {
            return { path: 'fulfillment.stock', id: line.stockId };
          }
        }
      }
      return null;
    }
    return null;
  }
  if (type === 'sample.request.save') {
    const visible = scopedVisibility(state, scope, false);
    if (typeof payload.id === 'string' && payload.id && !visible.get('sampleRequests')?.has(payload.id)) {
      return { path: 'sampleRequests', id: payload.id };
    }
    if (typeof payload.orderId === 'string' && payload.orderId && !visible.get('orders')?.has(payload.orderId)) {
      return { path: 'orders', id: payload.orderId };
    }
    if (typeof payload.customerId === 'string' && payload.customerId) {
      const cid = payload.customerId.trim();
      if (cid && (state.customers ?? []).some(c => c.id === cid) && !writableScopeCustomers(state, scope, visible).has(cid)) {
        return { path: 'customers', id: cid };
      }
    }
    return null;
  }
  if (type.startsWith('rfq.')) {
    const visible = scopedVisibility(state, scope, false);
    if (type === 'rfq.save') {
      const input = payload?.input ?? {};
      if (typeof input.devId === 'string' && input.devId && !visible.get('devs')?.has(input.devId)) {
        return { path: 'devs', id: input.devId };
      }
      if (typeof input.orderId === 'string' && input.orderId && !visible.get('orders')?.has(input.orderId)) {
        return { path: 'orders', id: input.orderId };
      }
      return null;
    }
    if (typeof payload.id === 'string' && payload.id && !visible.get('rfqs')?.has(payload.id)) {
      return { path: 'rfqs', id: payload.id };
    }
    return null;
  }
  if (type === 'crm.followUp.save') {
    const link = payload.link;
    if (link && typeof link === 'object' && typeof link.id === 'string' && link.id) {
      const map: Record<string, ScopedCollection> = {
        development: 'devs',
        quotation: 'market.quotations',
        order: 'orders',
        opportunity: 'crm.opportunities',
        invoice: 'invoices',
      };
      const linkPath = typeof link.kind === 'string' ? map[link.kind] : undefined;
      if (linkPath && !scopedVisibility(state, scope, false).get(linkPath)?.has(link.id)) {
        return { path: linkPath, id: link.id };
      }
    }
    return null;
  }
  if (type === 'crm.opportunity.stage' || type === 'crm.opportunity.reopen' || type === 'crm.opportunity.save' || type === 'crm.followUp.void') {
    const visible = scopedVisibility(state, scope, false);
    if (type === 'crm.followUp.void') {
      if (typeof payload.id === 'string' && payload.id && !visible.get('crm.followUps')?.has(payload.id)) {
        return { path: 'crm.followUps', id: payload.id };
      }
      return null;
    }
    const oppId = typeof payload.id === 'string' && payload.id ? payload.id : (typeof payload.input?.id === 'string' && payload.input.id ? payload.input.id : '');
    if (oppId && !visible.get('crm.opportunities')?.has(oppId)) {
      return { path: 'crm.opportunities', id: oppId };
    }
    if (type === 'crm.opportunity.save' && payload.input && typeof payload.input === 'object') {
      const existingOpp = oppId ? (state.crm?.opportunities ?? []).find((o: any) => o?.id === oppId) : undefined;
      const checkLinks = (ids: unknown, oldIds: unknown, targetPath: ScopedCollection) => {
        if (!Array.isArray(ids)) return null;
        const prev = new Set(Array.isArray(oldIds) ? oldIds.filter((x): x is string => typeof x === 'string') : []);
        const allowed = visible.get(targetPath);
        for (const rawId of ids) {
          if (typeof rawId === 'string' && rawId && !prev.has(rawId) && !allowed?.has(rawId)) {
            return { path: targetPath, id: rawId };
          }
        }
        return null;
      };
      const vDev = checkLinks(payload.input.devIds, existingOpp?.devIds, 'devs');
      if (vDev) return vDev;
      const vQuote = checkLinks(payload.input.quotationIds, existingOpp?.quotationIds, 'market.quotations');
      if (vQuote) return vQuote;
      const vOrd = checkLinks(payload.input.orderIds, existingOpp?.orderIds, 'orders');
      if (vOrd) return vOrd;
    }
    return null;
  }
  if (type === 'order.create' || type === 'order.governance.saveDraft') {
    const visibleWrite = scopedVisibility(state, scope, false);
    const visibleRead = scopedVisibility(state, scope, true);
    if (type === 'order.governance.saveDraft' && typeof payload.orderId === 'string' && payload.orderId && !visibleWrite.get('orders')?.has(payload.orderId)) {
      return { path: 'orders', id: payload.orderId };
    }
    const existingLines = type === 'order.governance.saveDraft' && typeof payload.orderId === 'string' && payload.orderId
      ? (state.orderLines ?? []).filter((l: any) => l?.orderId === payload.orderId)
      : [];
    const oldQuoteIds = new Set(existingLines.map((l: any) => l?.sourceQuotationId).filter((x: unknown): x is string => typeof x === 'string' && !!x));
    const oldDirectDevs = new Set(existingLines.filter((l: any) => !l?.sourceProductId).map((l: any) => l?.sourceDevId).filter((x: unknown): x is string => typeof x === 'string' && !!x));
    const oldDirectVers = new Set(existingLines.filter((l: any) => !l?.sourceProductId).map((l: any) => l?.sourceVersionId).filter((x: unknown): x is string => typeof x === 'string' && !!x));
    const rawLines = Array.isArray(payload.lines) ? payload.lines : [];
    for (const line of rawLines) {
      if (!line || typeof line !== 'object') continue;
      const qid = typeof line.sourceQuotationId === 'string' ? line.sourceQuotationId.trim() : '';
      if (qid && !oldQuoteIds.has(qid) && !visibleRead.get('market.quotations')?.has(qid)) {
        return { path: 'market.quotations', id: qid };
      }
      const pid = typeof line.sourceProductId === 'string' ? line.sourceProductId.trim() : '';
      if (!pid) {
        const did = typeof line.sourceDevId === 'string' ? line.sourceDevId.trim() : '';
        if (did && !oldDirectDevs.has(did) && !visibleRead.get('devs')?.has(did)) {
          return { path: 'devs', id: did };
        }
        const vid = typeof line.sourceVersionId === 'string' ? line.sourceVersionId.trim() : '';
        if (vid && !oldDirectVers.has(vid) && !visibleRead.get('versions')?.has(vid)) {
          return { path: 'versions', id: vid };
        }
      }
    }
    return null;
  }
  if (type === 'market.quotation.costing.save') {
    const visibleWrite = scopedVisibility(state, scope, false);
    const visibleRead = scopedVisibility(state, scope, true);
    const qid = typeof payload.quotationId === 'string' && payload.quotationId ? payload.quotationId : (typeof payload.id === 'string' ? payload.id : '');
    if (qid && !visibleWrite.get('market.quotations')?.has(qid)) {
      return { path: 'market.quotations', id: qid };
    }
    const histRef = payload.historyReference;
    if (histRef && typeof histRef === 'object' && typeof histRef.quotationId === 'string' && histRef.quotationId.trim()) {
      const refQid = histRef.quotationId.trim();
      if (!visibleRead.get('market.quotations')?.has(refQid)) {
        return { path: 'market.quotations', id: refQid };
      }
    }
    return null;
  }
  if (type === 'market.quotation.save') {
    const visibleWrite = scopedVisibility(state, scope, false);
    const visibleRead = scopedVisibility(state, scope, true);
    const qid = typeof payload.id === 'string' && payload.id ? payload.id : '';
    if (qid && !visibleWrite.get('market.quotations')?.has(qid)) {
      return { path: 'market.quotations', id: qid };
    }
    const existingQuote = qid ? (state.market?.quotations ?? []).find((q: any) => q?.id === qid) : undefined;
    const input = payload.input && typeof payload.input === 'object' ? payload.input : {};
    const prevId = typeof input.previousId === 'string' ? input.previousId.trim() : '';
    if (prevId && prevId !== existingQuote?.previousId && !visibleRead.get('market.quotations')?.has(prevId)) {
      return { path: 'market.quotations', id: prevId };
    }
    const oldDirectDevs = new Set((existingQuote?.lines ?? []).filter((l: any) => !l?.productId).map((l: any) => l?.sourceDevId).filter((x: unknown): x is string => typeof x === 'string' && !!x));
    const oldDirectVers = new Set((existingQuote?.lines ?? []).filter((l: any) => !l?.productId).map((l: any) => l?.sourceVersionId).filter((x: unknown): x is string => typeof x === 'string' && !!x));
    if (Array.isArray(input.lines)) {
      for (const line of input.lines) {
        if (!line || typeof line !== 'object') continue;
        const pid = typeof line.productId === 'string' ? line.productId.trim() : '';
        if (!pid) {
          const did = typeof line.sourceDevId === 'string' ? line.sourceDevId.trim() : '';
          if (did && !oldDirectDevs.has(did) && !visibleRead.get('devs')?.has(did)) {
            return { path: 'devs', id: did };
          }
          const vid = typeof line.sourceVersionId === 'string' ? line.sourceVersionId.trim() : '';
          if (vid && !oldDirectVers.has(vid) && !visibleRead.get('versions')?.has(vid)) {
            return { path: 'versions', id: vid };
          }
        }
      }
    }
    return null;
  }
  if (type === 'development.saveDraft' || type === 'development.submit' || type === 'development.update') {
    const visibleWrite = scopedVisibility(state, scope, false);
    const visibleRead = scopedVisibility(state, scope, true);
    let oldSourceDevId = '';
    let oldSourceVersionId = '';
    if (type === 'development.update') {
      if (typeof payload.devId === 'string' && payload.devId) {
        if (!visibleWrite.get('devs')?.has(payload.devId)) return { path: 'devs', id: payload.devId };
        const existingDev = (state.devs ?? []).find((d: any) => d?.id === payload.devId);
        oldSourceDevId = existingDev?.values?.sourceDevId || '';
        oldSourceVersionId = existingDev?.values?.sourceVersionId || '';
      }
    } else if (typeof payload.draftId === 'string' && payload.draftId) {
      if (!visibleWrite.get('drafts')?.has(payload.draftId)) return { path: 'drafts', id: payload.draftId };
      const existingDraft = (state.drafts ?? []).find((d: any) => d?.id === payload.draftId);
      oldSourceDevId = existingDraft?.values?.sourceDevId || '';
      oldSourceVersionId = existingDraft?.values?.sourceVersionId || '';
    }
    const sources = type === 'development.update'
      ? [payload.patch, payload.values, payload].filter((v): v is Record<string, unknown> => Boolean(v && typeof v === 'object'))
      : [payload.values && typeof payload.values === 'object' ? payload.values : payload];
    for (const vals of sources) {
      const sDevId = typeof vals?.sourceDevId === 'string' ? vals.sourceDevId.trim() : '';
      if (sDevId && sDevId !== oldSourceDevId && !visibleRead.get('devs')?.has(sDevId)) {
        return { path: 'devs', id: sDevId };
      }
      const sVerId = typeof vals?.sourceVersionId === 'string' ? vals.sourceVersionId.trim() : '';
      if (sVerId && sVerId !== oldSourceVersionId && !visibleRead.get('versions')?.has(sVerId)) {
        return { path: 'versions', id: sVerId };
      }
    }
    return null;
  }
  if (type === 'platform.assistant.saveDraft') {
    const orderId = typeof payload.orderId === 'string' ? payload.orderId.trim() : '';
    if (orderId) {
      const visible = scopedVisibility(state, scope, false);
      if (!visible.get('orders')?.has(orderId)) return { path: 'orders', id: orderId };
    }
    return null;
  }
  if (type === 'sample.request.fulfill') {
    const visibleWrite = scopedVisibility(state, scope, false);
    if (typeof payload.id === 'string' && payload.id && !visibleWrite.get('sampleRequests')?.has(payload.id)) {
      return { path: 'sampleRequests', id: payload.id };
    }
    if (typeof payload.sampleId === 'string' && payload.sampleId && !visibleWrite.get('fulfillment.samples')?.has(payload.sampleId)) {
      return { path: 'fulfillment.samples', id: payload.sampleId };
    }
    return null;
  }
  if (type === 'order.fabric.allocate' || type === 'order.fabric.cancel' || type === 'order.fabric.shortClose') {
    const visible = scopedVisibility(state, scope, false);
    if (type === 'order.fabric.allocate') {
      if (typeof payload.orderId === 'string' && payload.orderId && !visible.get('orders')?.has(payload.orderId)) {
        return { path: 'orders', id: payload.orderId };
      }
      return null;
    }
    if (typeof payload.id === 'string' && payload.id && !visible.get('internalFabricAllocations')?.has(payload.id)) {
      return { path: 'internalFabricAllocations', id: payload.id };
    }
    return null;
  }
  if (type === 'fulfillment.shippingPlans.save') {
    const visible = scopedVisibility(state, scope, false);
    const visibleOrders = visible.get('orders')!;
    if (typeof payload.id === 'string' && payload.id && !visible.get('fulfillment.shippingPlans')?.has(payload.id)) {
      return { path: 'fulfillment.shippingPlans', id: payload.id };
    }
    if (Array.isArray(payload.lines)) {
      for (const line of payload.lines) {
        if (typeof line?.orderId === 'string' && line.orderId && !visibleOrders.has(line.orderId)) {
          return { path: 'orders', id: line.orderId };
        }
      }
    }
    return null;
  }
  if (type === 'fulfillment.qc.request' || type === 'fulfillment.samples.create') {
    const visible = scopedVisibility(state, scope, false);
    if (type === 'fulfillment.qc.request' && typeof payload.sampleId === 'string' && payload.sampleId && !visible.get('fulfillment.samples')?.has(payload.sampleId)) {
      return { path: 'fulfillment.samples', id: payload.sampleId };
    }
    const src = payload.source;
    if (src && typeof src === 'object') {
      if ((src.kind === 'version' || src.kind === 'developmentIncoming') && typeof src.devId === 'string' && src.devId && !visible.get('devs')?.has(src.devId)) {
        return { path: 'devs', id: src.devId };
      }
      if (src.kind === 'orderLine') {
        if (typeof src.orderId === 'string' && src.orderId && !visible.get('orders')?.has(src.orderId)) {
          return { path: 'orders', id: src.orderId };
        }
        if (typeof src.productionId === 'string' && src.productionId && !visible.get('productions')?.has(src.productionId)) {
          return { path: 'productions', id: src.productionId };
        }
      }
    }
    return null;
  }
  if (claimId) { path='platform.claims'; id=claimId; }
  else if (['order.update','order.checklist','order.handoff','order.files.add','order.split'].includes(type) || type.startsWith('order.governance.') && type !== 'order.governance.decide') { path='orders'; id=payload.orderId; }
  else if (type === 'development.saveDraft' || type === 'development.submit') { path='drafts'; id=payload.draftId; }
  else if (type.startsWith('development.')) { path='devs'; id=payload.devId; }
  else if (['production.move','production.update'].includes(type)) { path='productions'; id=payload.id; }
  else if (['sample.request.fulfill', 'sample.request.cancel', 'sample.request.invoice'].includes(type)) { path='sampleRequests'; id=payload.id; }
  else if (['fulfillment.samples.shippingBasis', 'fulfillment.samples.edit', 'fulfillment.samples.delete', 'fulfillment.samples.move'].includes(type)) { path='fulfillment.samples'; id=payload.id; }
  else if (['fulfillment.production.intake','fulfillment.production.observe','fulfillment.production.plan','fulfillment.production.release','fulfillment.production.hold','fulfillment.production.resume','fulfillment.production.complete','fulfillment.production.complete.reverse','fulfillment.production.acceptCompletion','fulfillment.qc.patrol'].includes(type)) { path='productions'; id=payload.productionId; }
  else if (['fulfillment.qc.cancel','fulfillment.qc.incoming.close','fulfillment.qc.claim','fulfillment.qc.transfer','fulfillment.qc.reschedule','fulfillment.qc.report','fulfillment.qc.confirm','fulfillment.qc.continue'].includes(type)) { path='fulfillment.qcTasks'; id=payload.id; }
  else if (type === 'fulfillment.materials.issue' || type === 'fulfillment.inventory.move') { path='fulfillment.stock'; id=payload.id; }
  else if (type.startsWith('market.quotation.') && type !== 'market.quotation.decide') { path='market.quotations'; id=payload.quotationId ?? payload.id; }
  else if (type === 'market.attachment.set' && payload.kind === 'quotation') { path='market.quotations'; id=payload.id; }
  else if (type === 'finance.receivable.bankCharge' || type === 'finance.receivable.bankCharge.reverse') {
    const visible = scopedVisibility(state, scope, false);
    const invId = typeof payload.invoiceId === 'string' ? payload.invoiceId : '';
    if (invId && !visible.get('invoices')?.has(invId)) return { path: 'invoices', id: invId };
    let rid = '';
    if (type === 'finance.receivable.bankCharge') {
      rid = typeof payload.receiptId === 'string' ? payload.receiptId : '';
    } else if (invId && typeof payload.chargeId === 'string' && payload.chargeId) {
      const inv = (state.invoices ?? []).find((row: any) => row?.id === invId);
      const charge = (inv?.bankCharges ?? []).find((c: any) => c?.id === payload.chargeId);
      if (typeof charge?.receiptId === 'string') rid = charge.receiptId;
    }
    if (rid && (!visible.get('receipts')?.has(rid) || partialReceipt(state, visible, rid).partial)) {
      return { path: 'receipts', id: rid };
    }
    return null;
  }
  else if (['finance.receivable.confirm','finance.receivable.due','finance.receivable.reject','finance.receivable.writeoff','finance.receivable.writeoff.reverse','opening.receivable.void'].includes(type)) { path='invoices'; id=payload.invoiceId; }
  else if (type === 'platform.credit.issue') { path='platform.credits'; id=payload.creditId; }
  else if (type === 'fulfillment.shippingPlans.cancel') { path='fulfillment.shippingPlans'; id=payload.id; }
  if (!path || typeof id !== 'string' || !id) return null;
  return scopedVisibility(state, scope, false).get(path)?.has(id) ? null : {path,id};
}

/** 写入校验：每条改动的受限记录，原有的须本来可见，新建的须建成后可见（不能改看不到的业务，也不能在看不到的业务下新建）。返回第一条越权记录。 */
type MaterialReceivingWrite = {issueId?:string;receiptId?:string;purchaseId?:string;actorId?:string;sourceOrderId:string};
const deliveryUnits=(value:unknown):bigint|null=>{
  if(typeof value!=='number'&&typeof value!=='string')return null;
  const match=/^(\d+)(?:\.(\d{1,4}))?$/.exec(String(value));
  return match?BigInt(match[1])*BigInt(10000)+BigInt((match[2]||'').padEnd(4,'0')):null;
};
/** Only an append-only count, its matching rejected quantity and the original sent total may cross source scope. */
function directReceivingRejected(a:any,b:any,actorId?:string):bigint|null {
  if(!a?.materialDelivery||!b?.materialDelivery||!actorId)return null;
  const left=structuredClone(a),right=structuredClone(b),old=left.materialDelivery,next=right.materialDelivery;
  const oldChecks=old.receivingChecks||[],checks=next.receivingChecks||[];
  if(checks.length===oldChecks.length){
    if(old.confirmation||!next.confirmation||next.confirmation.actorId!==actorId||typeof next.confirmation.evidence!=='string'||!next.confirmation.evidence.trim())return null;
    delete old.confirmation;delete next.confirmation;
    return JSON.stringify(left)===JSON.stringify(right)?BigInt(0):null;
  }
  if(checks.length!==oldChecks.length+1||JSON.stringify(checks.slice(0,-1))!==JSON.stringify(oldChecks)||old.confirmation||next.confirmation)return null;
  const check=checks.at(-1),keys=new Set(['id','acceptedQuantity','rejectedQuantity','previousQuantity','previousRejected','at','actorId','actor','evidence']);
  if(check.actorId!==actorId||typeof check.id!=='string'||!check.id||typeof check.at!=='string'||!check.at||typeof check.evidence!=='string'||!check.evidence.trim()||Object.keys(check).some(key=>!keys.has(key))||oldChecks.some((row:any)=>row.id===check.id))return null;
  const quantity=deliveryUnits(a.quantity),rejected=deliveryUnits(a.rejected),acceptedDelta=deliveryUnits(check.acceptedQuantity),rejectedDelta=deliveryUnits(check.rejectedQuantity),sent=deliveryUnits(old.sentQuantity??a.quantity);
  if(quantity===null||rejected===null||acceptedDelta===null||rejectedDelta===null||sent===null)return null;
  let counted=BigInt(0);for(const row of oldChecks){const accepted=deliveryUnits(row.acceptedQuantity),refused=deliveryUnits(row.rejectedQuantity);if(accepted===null||refused===null)return null;counted+=accepted+refused;}
  if(acceptedDelta+rejectedDelta<=BigInt(0)||acceptedDelta+rejectedDelta>sent-counted||rejectedDelta>quantity)return null;
  if(deliveryUnits(check.previousQuantity)!==quantity||deliveryUnits(check.previousRejected)!==rejected||deliveryUnits(b.quantity)!==quantity-rejectedDelta||deliveryUnits(b.rejected)!==rejected+rejectedDelta||deliveryUnits(next.sentQuantity)!==sent)return null;
  delete left.quantity;delete right.quantity;delete left.rejected;delete right.rejected;
  for(const meta of [old,next]){delete meta.receivingChecks;delete meta.sentQuantity;delete meta.confirmation;}
  return JSON.stringify(left)===JSON.stringify(right)?rejectedDelta:null;
}
export function scopedWriteViolation(before: MistState, after: MistState, scope: MistDataScope, incoming?:MaterialReceivingWrite,internalIncoming?:{deliveryId:string;sourceOrderId:string},mainReview?:{orderId:string}): { path: string; id: string } | null {
  const directBefore=incoming?.receiptId?before.fulfillment.receipts.find(r=>r.id===incoming.receiptId&&r.purchaseId===incoming.purchaseId):undefined;
  const directAfter=incoming?.receiptId?after.fulfillment.receipts.find(r=>r.id===incoming.receiptId):undefined;
  const directRejected=directBefore?directReceivingRejected(directBefore,directAfter,incoming?.actorId):null;
  let pre: ScopedVisibility | undefined, post: ScopedVisibility | undefined;
  for (const path of SCOPED_COLLECTIONS) {
    const left = get(before, path), right = get(after, path);
    if (left === right || !left.length && !right.length) continue;
    const old = new Map(left.map(row => [rowKey(path, row), JSON.stringify(row)]));
    const fresh = new Map(right.map(row => [rowKey(path, row), JSON.stringify(row)]));
    for (const id of new Set([...old.keys(), ...fresh.keys()])) {
      if (old.get(id) === fresh.get(id)) continue;
      // A server-authorized submitted review grants only its exact contract and lines,
      // never the submitter's other records or an ordinary editor on this order.
      if(mainReview&&(path==='orders'&&id===mainReview.orderId||path==='orderLines'&&[left.find(row=>rowKey(path,row)===id),right.find(row=>rowKey(path,row)===id)].every(row=>!row||row.orderId===mainReview.orderId)))continue;
      if (old.has(id)) {
        pre ??= scopedVisibility(before, scope, false);
        const shipment = path === 'fulfillment.shipments' ? get(before, path).find(row => row.id === id) : null;
        const partialShipment = shipment?.lines?.some((line: any) => !line.orderId || !pre!.get('orders')!.has(line.orderId));
        const linkedRow = (path === 'fulfillment.customs' || path === 'fulfillment.documents')
          ? (left.find(row => rowKey(path, row) === id) ?? right.find(row => rowKey(path, row) === id))
          : null;
        const partialLinkedShipment = Boolean(linkedRow?.shipmentId) && !isShipmentFullyOwned(before, pre!.get('orders')!, linkedRow.shipmentId);
        const beforeMovement = path === 'fulfillment.stockMovements' ? left.find(row => rowKey(path, row) === id) : null;
        const afterMovement = path === 'fulfillment.stockMovements' ? right.find(row => rowKey(path, row) === id) : null;
        const movementShipmentChanged = path === 'fulfillment.stockMovements'
          && (beforeMovement?.shipmentLink?.shipmentId !== afterMovement?.shipmentLink?.shipmentId
            || JSON.stringify(beforeMovement?.shipmentLink ?? null) !== JSON.stringify(afterMovement?.shipmentLink ?? null));
        const partialMovementShipment = movementShipmentChanged && (
          (Boolean(beforeMovement?.shipmentLink?.shipmentId) && !isShipmentFullyOwned(before, pre!.get('orders')!, beforeMovement.shipmentLink.shipmentId))
          || (Boolean(afterMovement?.shipmentLink?.shipmentId) && !isShipmentFullyOwned(after, (post ??= scopedVisibility(after, scope, false)).get('orders')!, afterMovement.shipmentLink.shipmentId))
        );
        const lc = path === 'letterOfCredits' ? get(before, path).find(row => row.id === id) : null;
        const partialLc = lc?.orderIds?.some((orderId: string) => !pre!.get('orders')!.has(orderId));
        const beforeInvoice = path === 'invoices' ? left.find(row => rowKey(path, row) === id) : null;
        const afterInvoice = path === 'invoices' ? right.find(row => rowKey(path, row) === id) : null;
        const partialDomesticInvoiceShipment = path === 'invoices' && (
          (Boolean(beforeInvoice?.domesticShipmentId) && !isShipmentFullyOwned(before, pre!.get('orders')!, beforeInvoice.domesticShipmentId))
          || (Boolean(afterInvoice?.domesticShipmentId) && !isShipmentFullyOwned(after, (post ??= scopedVisibility(after, scope, false)).get('orders')!, afterInvoice.domesticShipmentId))
        );
        const partialInvoiceBankCharge = path === 'invoices' && (() => {
          const bCharges = new Map<string, string>((beforeInvoice?.bankCharges ?? []).map((c: any) => [String(c?.id), JSON.stringify(c)]));
          const aCharges = new Map<string, string>((afterInvoice?.bankCharges ?? []).map((c: any) => [String(c?.id), JSON.stringify(c)]));
          for (const key of new Set([...bCharges.keys(), ...aCharges.keys()])) {
            if (bCharges.get(key) === aCharges.get(key)) continue;
            const raw = aCharges.get(key) ?? bCharges.get(key);
            const rid = raw ? JSON.parse(raw).receiptId : '';
            if (rid && (!pre!.get('receipts')?.has(rid) || partialReceipt(before, pre!, rid).partial)) return true;
          }
          return false;
        })();
        const partialPayablePurchaseGroup = path.startsWith('payables.') && (
          !isPayableRowFullyOwned(before, pre!, path, left.find(row => rowKey(path, row) === id))
          || !isPayableRowFullyOwned(after, (post ??= scopedVisibility(after, scope, false)), path, right.find(row => rowKey(path, row) === id))
        );
        const isRebateClaimBillsOwned = (st: MistState, vis: ScopedVisibility, claim: any): boolean => {
          if (!claim || !Array.isArray(claim.lines)) return true;
          return claim.lines.every((l: any) => {
            if (typeof l?.billId !== 'string' || !l.billId) return true;
            if (!vis.get('payables.bills')?.has(l.billId)) return false;
            const bill = (st.payables?.bills ?? []).find((b: any) => b?.id === l.billId);
            return !bill || isPayableRowFullyOwned(st, vis, 'payables.bills', bill);
          });
        };
        const partialRebateClaimBills = path === 'exportRebate.claims' && (
          !isRebateClaimBillsOwned(before, pre!, left.find(row => rowKey(path, row) === id))
          || !isRebateClaimBillsOwned(after, (post ??= scopedVisibility(after, scope, false)), right.find(row => rowKey(path, row) === id))
        );
        const beforeExpense = path === 'orderCosts.expenses' ? left.find(row => rowKey(path, row) === id) : null;
        const afterExpense = path === 'orderCosts.expenses' ? right.find(row => rowKey(path, row) === id) : null;
        const partialExpenseShipment = path === 'orderCosts.expenses' && (
          (Boolean(beforeExpense?.shipmentId) && !isShipmentFullyOwned(before, pre!.get('orders')!, beforeExpense.shipmentId))
          || (Boolean(afterExpense?.shipmentId) && !isShipmentFullyOwned(after, (post ??= scopedVisibility(after, scope, false)).get('orders')!, afterExpense.shipmentId))
        );
        const derivedOnly = path === 'platform.claims' && verifiedReplacementSync(left.find(row => rowKey(path, row) === id), right.find(row => rowKey(path, row) === id), after);
        const receivingOnly=path==='fulfillment.stockMovements'&&id===incoming?.issueId&&(()=>{const a=structuredClone(left.find(row=>rowKey(path,row)===id)),b=structuredClone(right.find(row=>rowKey(path,row)===id));if(!a?.materialDelivery||!b?.materialDelivery)return false;delete a.materialDelivery.receivingChecks;delete b.materialDelivery.receivingChecks;delete a.materialDelivery.confirmation;delete b.materialDelivery.confirmation;return JSON.stringify(a)===JSON.stringify(b);})();
        const directReceivingOnly=path==='fulfillment.receipts'&&id===incoming?.receiptId&&directRejected!==null;
        const directPurchaseOnly=path==='fulfillment.purchases'&&id===incoming?.purchaseId&&directRejected!==null&&(()=>{const a=structuredClone(left.find(row=>rowKey(path,row)===id)),b=structuredClone(right.find(row=>rowKey(path,row)===id));const received=deliveryUnits(a?.received);if(received===null||deliveryUnits(b?.received)!==received-directRejected!)return false;delete a.received;delete b.received;return JSON.stringify(a)===JSON.stringify(b);})();
        const partialPurchaseGroup = path === 'fulfillment.purchases' && !directPurchaseOnly && !isPurchaseGroupFullyOwned(before, pre!, id);
        const beforeReceiptRow = path === 'fulfillment.receipts' ? left.find(row => rowKey(path, row) === id) : null;
        const partialReceiptPurchaseGroup = path === 'fulfillment.receipts' && !directReceivingOnly && Boolean(beforeReceiptRow?.purchaseId) && !isPurchaseGroupFullyOwned(before, pre!, beforeReceiptRow.purchaseId);
        const partialClaimReceipt = path === 'platform.claims' && (() => {
          const bClaim = left.find(row => rowKey(path, row) === id);
          const aClaim = right.find(row => rowKey(path, row) === id);
          const collect = (claim: any) => new Map<string, string>(
            (claim?.coordination?.recoveries ?? []).flatMap((rec: any) =>
              (rec?.settlements ?? [])
                .filter((s: any) => s?.kind === 'receipt' && typeof s?.receiptId === 'string' && s.receiptId)
                .map((s: any) => [`${rec.id}\0${s.id}`, JSON.stringify(s)] as [string, string]),
            ),
          );
          const bMap = collect(bClaim), aMap = collect(aClaim);
          for (const key of new Set([...bMap.keys(), ...aMap.keys()])) {
            if (bMap.get(key) === aMap.get(key)) continue;
            const raw = aMap.get(key) ?? bMap.get(key);
            const receiptId = raw ? JSON.parse(raw).receiptId : '';
            if (receiptId && (!pre!.get('receipts')?.has(receiptId) || partialReceipt(before, pre!, receiptId).partial)) return true;
          }
          return false;
        })();
        const partialQcChargebackGroup = path === 'fulfillment.qcTasks' && (() => {
          const bTask = left.find(row => rowKey(path, row) === id);
          const aTask = right.find(row => rowKey(path, row) === id);
          const collect = (task: any) => new Map<string, string>(
            (task?.dispositions ?? [])
              .filter((d: any) => d?.kind === 'chargeback' && typeof d?.purchaseId === 'string' && d.purchaseId)
              .map((d: any) => [String(d.id), JSON.stringify(d)] as [string, string]),
          );
          const bMap = collect(bTask), aMap = collect(aTask);
          for (const key of new Set([...bMap.keys(), ...aMap.keys()])) {
            if (bMap.get(key) === aMap.get(key)) continue;
            const raw = aMap.get(key) ?? bMap.get(key);
            const purchaseId = raw ? JSON.parse(raw).purchaseId : '';
            if (purchaseId && !isPurchaseGroupFullyOwned(before, pre!, purchaseId)) return true;
          }
          return false;
        })();
        const partialStockReservation = path === 'fulfillment.stock' && (() => {
          const bStock = left.find(row => rowKey(path, row) === id);
          const aStock = right.find(row => rowKey(path, row) === id);
          const bMap = new Map<string, any>((bStock?.reservations ?? []).map((r: any) => [String(r?.id), r]));
          const aMap = new Map<string, any>((aStock?.reservations ?? []).map((r: any) => [String(r?.id), r]));
          for (const key of new Set([...bMap.keys(), ...aMap.keys()])) {
            const bRes = bMap.get(key), aRes = aMap.get(key);
            if (JSON.stringify(bRes ?? null) === JSON.stringify(aRes ?? null)) continue;
            if (bRes?.orderId && !pre!.get('orders')!.has(bRes.orderId)) return true;
            if (bRes?.shipmentId && !isShipmentFullyOwned(before, pre!.get('orders')!, bRes.shipmentId)) return true;
            if (aRes?.orderId && !(post ??= scopedVisibility(after, scope, false)).get('orders')!.has(aRes.orderId)) return true;
            if (aRes?.shipmentId && !isShipmentFullyOwned(after, (post ??= scopedVisibility(after, scope, false)).get('orders')!, aRes.shipmentId)) return true;
          }
          return false;
        })();
        const partialQuarantinePurchaseGroup = path === 'fulfillment.stockMovements' && (() => {
          const bRow = left.find(row => rowKey(path, row) === id);
          const aRow = right.find(row => rowKey(path, row) === id);
          if (JSON.stringify(bRow?.quarantineDisposition ?? null) === JSON.stringify(aRow?.quarantineDisposition ?? null)) return false;
          const stockId = aRow?.stockId ?? bRow?.stockId;
          const stock = (after.fulfillment?.stock ?? before.fulfillment?.stock ?? []).find((s: any) => s?.id === stockId);
          const purchaseId = stock?.purchaseId;
          return Boolean(purchaseId) && !isPurchaseGroupFullyOwned(before, pre!, purchaseId!);
        })();
        // Receiving recalculates both the source order's status and its display tone.
        const sourceStateOnly=path==='orders'&&(id===incoming?.sourceOrderId&&(!!incoming?.issueId||directRejected!==null)||id===internalIncoming?.sourceOrderId)&&(()=>{const a=structuredClone(left.find(row=>rowKey(path,row)===id)),b=structuredClone(right.find(row=>rowKey(path,row)===id));if(!a||!b)return false;delete a.state;delete b.state;delete a.tone;delete b.tone;return JSON.stringify(a)===JSON.stringify(b);})();
        const internalReceivingOnly=path==='internalDeliveries'&&id===internalIncoming?.deliveryId&&(()=>{const a=structuredClone(left.find(row=>rowKey(path,row)===id)),b=structuredClone(right.find(row=>rowKey(path,row)===id));if(!a||!b)return false;delete a.checks;delete b.checks;return JSON.stringify(a)===JSON.stringify(b);})();
        if ((!pre.get(path)!.has(id) && !derivedOnly && !receivingOnly && !directReceivingOnly && !directPurchaseOnly && !sourceStateOnly && !internalReceivingOnly) || path === 'receipts' && partialReceipt(before, pre, id).partial || partialShipment || partialLinkedShipment || partialMovementShipment || partialLc || partialPurchaseGroup || partialReceiptPurchaseGroup || partialClaimReceipt || partialQcChargebackGroup || partialStockReservation || partialDomesticInvoiceShipment || partialInvoiceBankCharge || partialPayablePurchaseGroup || partialRebateClaimBills || partialExpenseShipment || partialQuarantinePurchaseGroup) return { path, id };
      }
      else {
        post ??= scopedVisibility(after, scope, false);
        const createdLinked = (path === 'fulfillment.customs' || path === 'fulfillment.documents') ? right.find(row => rowKey(path, row) === id) : null;
        if (createdLinked?.shipmentId && !isShipmentFullyOwned(after, post.get('orders')!, createdLinked.shipmentId)) return { path, id };
        const createdMovement = path === 'fulfillment.stockMovements' ? right.find(row => rowKey(path, row) === id) : null;
        if (createdMovement?.shipmentLink?.shipmentId && !isShipmentFullyOwned(after, post.get('orders')!, createdMovement.shipmentLink.shipmentId)) return { path, id };
        const createdInvoice = path === 'invoices' ? right.find(row => rowKey(path, row) === id) : null;
        if (createdInvoice?.domesticShipmentId && !isShipmentFullyOwned(after, post.get('orders')!, createdInvoice.domesticShipmentId)) return { path, id };
        if (createdInvoice?.bankCharges?.some((c: any) => typeof c?.receiptId === 'string' && c.receiptId && (!post!.get('receipts')?.has(c.receiptId) || partialReceipt(after, post!, c.receiptId).partial))) return { path, id };
        if (path.startsWith('payables.') && !isPayableRowFullyOwned(after, post, path, right.find(row => rowKey(path, row) === id))) return { path, id };
        if (path === 'exportRebate.claims') {
          const createdRebate = right.find(row => rowKey(path, row) === id);
          if (createdRebate && Array.isArray(createdRebate.lines) && createdRebate.lines.some((l: any) => {
            if (typeof l?.billId !== 'string' || !l.billId) return false;
            if (!post!.get('payables.bills')?.has(l.billId)) return true;
            const bill = (after.payables?.bills ?? []).find((b: any) => b?.id === l.billId);
            return Boolean(bill && !isPayableRowFullyOwned(after, post!, 'payables.bills', bill));
          })) return { path, id };
        }
        const createdExpense = path === 'orderCosts.expenses' ? right.find(row => rowKey(path, row) === id) : null;
        if (createdExpense?.shipmentId && !isShipmentFullyOwned(after, post.get('orders')!, createdExpense.shipmentId)) return { path, id };
        if (path === 'fulfillment.purchases' && !isPurchaseGroupFullyOwned(after, post, id)) return { path, id };
        const createdReceipt = path === 'fulfillment.receipts' ? right.find(row => rowKey(path, row) === id) : null;
        if (createdReceipt?.purchaseId && !isPurchaseGroupFullyOwned(after, post, createdReceipt.purchaseId)) return { path, id };
        const createdQcTask = path === 'fulfillment.qcTasks' ? right.find(row => rowKey(path, row) === id) : null;
        if (createdQcTask?.dispositions?.some((d: any) => d?.kind === 'chargeback' && d?.purchaseId && !isPurchaseGroupFullyOwned(after, post!, d.purchaseId))) return { path, id };
        const createdStock = path === 'fulfillment.stock' ? right.find(row => rowKey(path, row) === id) : null;
        if (createdStock?.reservations?.some((r: any) => (r?.orderId && !post!.get('orders')!.has(r.orderId)) || (r?.shipmentId && !isShipmentFullyOwned(after, post!.get('orders')!, r.shipmentId)))) return { path, id };
        const createdClaim = path === 'platform.claims' ? right.find(row => rowKey(path, row) === id) : null;
        if (createdClaim?.coordination?.recoveries?.some((rec: any) => (rec?.settlements ?? []).some((s: any) => s?.kind === 'receipt' && s?.receiptId && (!post!.get('receipts')?.has(s.receiptId) || partialReceipt(after, post!, s.receiptId).partial)))) return { path, id };
        if (!post.get(path)!.has(id)) return { path, id };
      }
    }
  }
  return null;
}
