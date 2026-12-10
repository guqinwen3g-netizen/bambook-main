/** Internal garment supply plans. All facts live in the current Mist workspace. */
import { MistCommandError, type MistContext, type MistState, type MistOrder, type MistOrderLine, type MistCommandResult } from './mistWorkspace';
import { resolveMember } from './mistAccounts';
import { assertOrderApproved, assertOrderWritable, type OrderGovernanceInput, type OrderGovernanceLine } from './mistOrderGovernance';
import { assertOrderLineOpen } from './mistOrderClosure';
import { materialDeliveryQualityBlocker } from './mistFulfillment';

export type GarmentFulfillmentMode = 'cmt' | 'trims_cmt' | 'full_package';
export type CmtIncludedItem = 'trims' | 'packaging';
export type MistMaterialKind = 'fabric' | 'greige' | 'trims' | 'packaging' | 'other';
export type GarmentFulfillmentFields = { fulfillmentMode?: GarmentFulfillmentMode; cmtIncludedItems?: CmtIncludedItem[] };
/** ord39: markupPercent is the fabric group's agreed profit on internal supply (internal price = cost × (1 + markup)); absent = at cost. */
export type InternalSupply = { group: 'garment'; receiverId: string; markupPercent?: number };
export type InternalFabricContext = Pick<MistContext, 'members' | 'actorId' | 'actorName'>;
type AllocationFact = { fabricOrderId: string; fabricLineId: string; metres: string; status: 'active' | 'cancelled'; revision: number; updatedAt: string; updatedBy: string; updatedByName: string };
type InternalShortClosure = { quantity:string; accepted:string; reason:string; at:string; actorId:string; actor:string };
export type MistInternalFabricAllocation = AllocationFact & { id: string; orderId: string; lineId: string; history: AllocationFact[]; shortClosure?:InternalShortClosure; shortHistory?:InternalShortClosure[] };
export type InternalFabricCommand =
  | { type: 'order.fabric.allocate'; payload: { orderId: string; lineId: string; fabricOrderId: string; fabricLineId: string; metres: string; expectedRevision: number } }
  | { type: 'order.fabric.cancel'; payload: { id: string; expectedRevision: number } }
  | { type: 'order.fabric.shortClose'; payload: { id:string; expectedRevision:number; reason:string } };
export type InternalFabricCandidate = { fabricOrderId: string; fabricLineId: string; orderCode: string; lineName: string; quantity: string; allocated: string; remaining: string };
/** A physical delivery keeps its destination and allocation revision even when master data changes later. */
export type MaterialDeliveryLink = {
  /** Receiving production branch. Absent when the receiver is an intermediate fabric processing contract (see contractId). */
  productionId?: string;
  /** Receiving intermediate fabric processing contract, which has no production branch of its own. */
  contractId?: string;
  orderId: string; lineId: string; supplierId: string; supplier: string;
  receiverId: string; receiver: string; allocationId?: string; allocationRevision?: number;
  sourceQcReportIds?: string[];
  confirmation?: { at: string; actorId: string; actor: string; evidence: string };
  /** Added only when the receiver first counts a direct delivery; legacy confirmations stay unchanged. */
  sentQuantity?: string;
  receivingChecks?: MaterialReceivingCheck[];
};
export type MaterialReceivingCheck = { id: string; acceptedQuantity: string; rejectedQuantity: string; previousQuantity: string; previousRejected: string; at: string; actorId: string; actor: string; evidence: string };
export type MaterialDeliveryRow = { id: string; kind: 'issue' | 'direct'; purchaseId: string; sourcePurchaseCode?:string; fileIds?:string[]; quantity: string; outstanding: string; accepted: string; rejected: string; pending: string; returned: string; unit: string; at: string; location: string; evidence: string; delivery: MaterialDeliveryLink };
export const GARMENT_FULFILLMENT_LABELS: Record<GarmentFulfillmentMode, string> = { cmt: '纯 CMT', trims_cmt: '辅料 + CMT', full_package: '全包' };
export const CMT_INCLUDED_ITEM_LABELS: Record<CmtIncludedItem, string> = { trims: '辅料', packaging: '包装' };
export const MATERIAL_KIND_LABELS: Record<MistMaterialKind, string> = { fabric: '面料', greige: '坯布 / 纱线', trims: '辅料', packaging: '包装', other: '其他原料' };
const fail = (message: string, code = 'PRECONDITION'): never => { throw new MistCommandError(code, message, code === 'FORBIDDEN' ? 403 : 422); };
const identity = (value: unknown, label: string): string => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 200 ? value : fail(`请选择${label}`, 'VALIDATION');
function revision(value: unknown) { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) fail('分配版本无效', 'VALIDATION'); return value as number; }
function metresMinor(value: unknown): bigint {
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^\d{1,14}(?:\.\d{1,4})?$/.test(String(value))) fail('米数须为正数，最多四位小数', 'VALIDATION');
  const [whole, decimal = ''] = String(value).split('.');
  const result = BigInt(whole) * BigInt(10000) + BigInt(decimal.padEnd(4, '0'));
  if (result <= BigInt(0)) fail('米数须大于零', 'VALIDATION');
  return result;
}
function metresText(value: bigint): string { const fraction = String(value % BigInt(10000)).padStart(4, '0').replace(/0+$/, ''); return String(value / BigInt(10000)) + (fraction ? '.' + fraction : ''); }
export function normalizeInternalMetres(value: unknown): string { return metresText(metresMinor(value)); }
function quantityMinor(value: unknown): bigint {
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^\d{1,14}(?:\.\d{1,4})?$/.test(String(value))) fail('数量须为非负数，最多四位小数', 'VALIDATION');
  const [whole, decimal = ''] = String(value).split('.');
  return BigInt(whole) * BigInt(10000) + BigInt(decimal.padEnd(4, '0'));
}
export function effectiveInternalMetres(row: MistInternalFabricAllocation): string {
  const effective=metresMinor(row.metres)-quantityMinor(row.shortClosure?.quantity || 0);
  if(effective<BigInt(0)) fail('短结数量超过原分配');
  return metresText(effective);
}
function lineFor(root: MistState, orderId: string, lineId: string) {
  const order = root.orders.find(row => row.id === orderId), line = root.orderLines.find(row => row.id === lineId && row.orderId === orderId);
  if (!order || !line) fail('订单条目不存在', 'NOT_FOUND');
  return { order: order!, line: line! };
}
function actorGroup(context: InternalFabricContext, group: 'fabric' | 'garment') { return resolveMember(context, context.actorId, '经办人', group); }
export function normalizeGarmentFulfillment(input: GarmentFulfillmentFields, required = true): GarmentFulfillmentFields {
  if (input.fulfillmentMode === undefined && input.cmtIncludedItems === undefined && !required) return {};
  if (!['cmt', 'trims_cmt', 'full_package'].includes(String(input.fulfillmentMode))) fail('请选择成衣履约模式', 'VALIDATION');
  if (!Array.isArray(input.cmtIncludedItems) || input.cmtIncludedItems.some(item => item !== 'trims' && item !== 'packaging') || new Set(input.cmtIncludedItems).size !== input.cmtIncludedItems.length) fail('请明确 CMT 包含项目', 'VALIDATION');
  return { fulfillmentMode: input.fulfillmentMode, cmtIncludedItems: [...input.cmtIncludedItems!].sort() };
}
export function normalizeInternalSupply(contract: OrderGovernanceInput, order: Pick<MistOrder, 'type' | 'ownerId'>, context: InternalFabricContext, checkActor = true): OrderGovernanceInput {
  if (!contract.internalSupply) return contract;
  if (contract.kind !== 'internal' || order.type !== 'fabric' || contract.internalSupply.group !== 'garment') fail('内部面料供给须由面料订单建立', 'VALIDATION');
  if (checkActor) actorGroup(context, 'fabric');
  resolveMember(context, order.ownerId, '面料负责人', 'fabric');
  const receiver = resolveMember(context, identity(contract.internalSupply.receiverId, '接收负责人'), '接收负责人', 'garment');
  return { ...contract, internalSupply: { group: 'garment', receiverId: receiver.id, ...(contract.internalSupply.markupPercent != null ? { markupPercent: contract.internalSupply.markupPercent } : {}) }, receiver: `成衣 / ${receiver.name}` };
}
function allocatedMinor(root: MistState, fabricLineId: string, excludeTargetLineId?: string) {
  return (root.internalFabricAllocations || []).filter(row => row.status === 'active' && row.fabricLineId === fabricLineId && row.lineId !== excludeTargetLineId).reduce((sum, row) => sum + quantityMinor(effectiveInternalMetres(row)), BigInt(0));
}
export function internalFabricRemaining(root: MistState, fabricLineId: string, excludeTargetLineId?: string): string {
  const line = root.orderLines.find(row => row.id === fabricLineId); if (!line) fail('面料条目不存在', 'NOT_FOUND');
  const remaining = metresMinor(line!.qty) - allocatedMinor(root, fabricLineId, excludeTargetLineId);
  if (remaining < BigInt(0)) fail('累计分配超过面料数量');
  return metresText(remaining);
}
function supplyFor(root: MistState, orderId: string, lineId: string, context: InternalFabricContext) {
  const value = lineFor(root, orderId, lineId), { order, line } = value;
  if (order.type !== 'fabric' || order.governance?.contract.kind !== 'internal' || !order.governance.contract.internalSupply) fail('请选择内部面料供给行');
  assertOrderApproved(root, order.id); assertOrderLineOpen(line);
  // 面料订单负责人或指定接收人已离开公司时，指明订单和下一步，而不是笼统的“须为成员”。
  if (context.members && !context.members.some(member => member.id === order.ownerId)) fail(`订单 ${order.code} 的面料负责人已不在本公司，请先交接该订单再发料`);
  normalizeInternalSupply(order.governance!.contract, order, context, false);
  if (!['米', 'm', 'metre', 'metres', 'meter', 'meters'].includes(line.unit.trim().toLowerCase())) fail('内部面料行须使用米数单位');
  internalFabricRemaining(root, line.id);
  return value;
}
/** Candidate availability excludes this target's own current allocation, permitting safe edits. */
export function internalFabricCandidates(root: MistState, orderId: string, lineId: string, context: InternalFabricContext): InternalFabricCandidate[] {
  const target = lineFor(root, orderId, lineId); if (target.order.type !== 'garment') return [];
  actorGroup(context, 'garment'); resolveMember(context, target.order.ownerId, '成衣负责人', 'garment');
  return root.orderLines.flatMap(line => {
    try { const { order } = supplyFor(root, line.orderId, line.id, context), quantity = metresMinor(line.qty), allocated = allocatedMinor(root, line.id, lineId); return [{ fabricOrderId: order.id, fabricLineId: line.id, orderCode: order.code, lineName: `${line.style} · ${line.name}`, quantity: metresText(quantity), allocated: metresText(allocated), remaining: metresText(quantity - allocated) }]; }
    catch (error) { if (error instanceof MistCommandError) return []; throw error; }
  });
}
/** Finished garment contracts mean the supplier supplies materials and manufacturing. */
export function garmentFinishedPurchases(root: MistState, orderId: string, lineId: string) {
  return (root.fulfillment?.purchases || []).filter(p => p.orderId === orderId && p.lineId === lineId && p.kind === 'finished' && p.state !== 'cancelled');
}
export function assertGarmentMaterial(root: MistState, orderId: string, lineId: string, context: InternalFabricContext): void {
  const { order, line } = lineFor(root, orderId, lineId); if (order.type !== 'garment') return;
  const mode = normalizeGarmentFulfillment(line);
  const rows = (root.internalFabricAllocations || []).filter(row => row.lineId === lineId && row.status === 'active');
  if (mode.fulfillmentMode !== 'full_package' && !rows.length) return;
  const finished=garmentFinishedPurchases(root,orderId,lineId);
  if(finished.length){if(!finished.some(p=>p.state==='approved'))fail('全包成品采购尚未批准');return;}
  resolveMember(context, order.ownerId, '成衣负责人', 'garment');
  if (rows.length !== 1 || rows[0].orderId !== orderId) fail(mode.fulfillmentMode === 'full_package' ? '全包条目须先建成品采购（工厂包工包料）并获批准，或分配内部面料' : '请先分配内部面料');
  const row = rows[0]; supplyFor(root, row.fabricOrderId, row.fabricLineId, context); if (metresMinor(row.metres) - quantityMinor(row.shortClosure?.quantity || 0) <= BigInt(0)) fail('内部面料已短结，暂无实收');
}
/** A PP sample records the approved material plan it was made against; later changes cannot reuse that proof. */
export function garmentMaterialFingerprint(root: MistState, orderId: string, lineId: string): string {
  const {order,line}=lineFor(root,orderId,lineId);
  if(order.type!=='garment')return '';
  const finished=garmentFinishedPurchases(root,orderId,lineId).filter(p=>p.state==='approved');
  if(finished.length)return JSON.stringify({mode:'supplier_full_package',contracts:finished.map(p=>({id:p.id,supplierId:p.supplierId,description:p.description,note:p.note,fileIds:[...p.fileIds].sort()})).sort((a,b)=>a.id.localeCompare(b.id))});
  const allocation=(root.internalFabricAllocations||[]).find(row=>row.orderId===orderId&&row.lineId===lineId&&row.status==='active');
  if(!allocation && line.fulfillmentMode!=='full_package')return '';
  if(!allocation)fail('全包条目须先建成品采购（工厂包工包料）并获批准，或分配内部面料');
  const source=lineFor(root,allocation!.fabricOrderId,allocation!.fabricLineId);
  const fabric = source.line as MistOrderLine & Partial<OrderGovernanceLine>;
  // Price, payment and source capacity changes do not alter the physical sample.
  // Fresh approval, membership and remaining capacity are checked separately at every gate.
  return JSON.stringify({mode:line.fulfillmentMode,included:line.cmtIncludedItems,allocationId:allocation!.id,revision:allocation!.revision,metres:allocation!.metres,...(allocation!.shortClosure?{shortClosed:allocation!.shortClosure.quantity}:{}),sourceOrderId:source.order.id,sourceLineId:source.line.id,fabric:{name:fabric.name,style:fabric.style,unit:fabric.unit,sourceProductId:fabric.sourceProductId,sourceDevId:fabric.sourceDevId,sourceVersionId:fabric.sourceVersionId,breakdown:fabric.breakdown}});
}
export function garmentMaterialBlocker(root: MistState, orderId: string, lineId: string, context: InternalFabricContext): string {
  try { assertGarmentMaterial(root, orderId, lineId, context); return ''; } catch (error) { if (error instanceof MistCommandError) return error.message; throw error; }
}
/** Material classification is a stored business field, never inferred from a description. */
/** A finished garment purchase supplies the same physical pieces as its order line; materials keep their own units. */
export function garmentFinishedPurchaseProblem(order:Pick<MistOrder,'type'>,line:Pick<MistOrderLine,'unit'>,kind:string,unit:string,quantity:number):string{
  if(order.type!=='garment'||(kind!=='finished'&&kind!=='processing'))return '';
  const label=kind==='processing'?'成衣委外加工':'成衣成品';
  if(unit.trim()!==line.unit.trim())return `${label}计量单位须与订单条目一致（${line.unit}）；系统不自动换算`;
  if(!Number.isInteger(quantity))return `${label}数量须为整数`;
  return '';
}
/** Finished garments and garment processing handovers count physical pieces/sets; materials retain their own quantity precision. */
export function garmentDeliveryQuantityProblem(order:Pick<MistOrder,'type'>,kind:string,quantity:number,label:string):string{
  return order.type==='garment'&&(kind==='finished'||kind==='processing')&&!Number.isSafeInteger(quantity)?`成衣${label}须为整数`:'';
}
export function assertGarmentProcurement(order: Pick<MistOrder, 'type'> & {id?:string}, line: GarmentFulfillmentFields & {id?:string}, kind: string, materialKind: unknown, root?:MistState, purchaseId?:string): MistMaterialKind | undefined {
  if (order.type === 'garment' && kind === 'finished' && normalizeGarmentFulfillment(line).fulfillmentMode !== 'full_package') fail('仅全包条目可采购成衣成品');
  if(order.type==='garment'&&root&&order.id&&line.id){
    const others=(root.fulfillment?.purchases||[]).filter(p=>p.orderId===order.id&&p.lineId===line.id&&p.id!==purchaseId&&p.state!=='cancelled');
    if(kind==='finished'){
      if((root.internalFabricAllocations||[]).some(a=>a.orderId===order.id&&a.lineId===line.id&&a.status==='active'))fail('已有内部供料，不能重复采购全包成品');
      if(others.some(p=>p.kind!=='finished'))fail('已有物料或加工采购，不能混用全包成品采购');
    }else if(others.some(p=>p.kind==='finished'))fail('已有全包成品采购，不能重复采购物料或加工服务');
  }
  if (kind !== 'material') {
    if (materialKind !== undefined) fail('仅物料采购填写物料类别', 'VALIDATION');
    if (order.type === 'garment') normalizeGarmentFulfillment(line);
    return undefined;
  }
  if (!['fabric', 'greige', 'trims', 'packaging', 'other'].includes(String(materialKind))) fail('请选择物料类别', 'VALIDATION');
  if (order.type === 'garment') {
    const mode = normalizeGarmentFulfillment(line);
    if (materialKind !== 'trims' && materialKind !== 'packaging') fail('成衣面料须由面料组供给');
    if (mode.fulfillmentMode === 'cmt') fail('纯 CMT 不另行采购物料');
    if (mode.cmtIncludedItems!.includes(materialKind as CmtIncludedItem)) fail('CMT 已包含此项，不能重复采购');
  }
  return materialKind as MistMaterialKind;
}
/** Drafts cannot remove/relax an already committed allocation or duplicate existing material costs. */
export function assertInternalFabricOrderChange(root: MistState, order: MistOrder, lines: OrderGovernanceLine[], contract: OrderGovernanceInput): void {
  const active = (root.internalFabricAllocations || []).filter(row => row.status === 'active');
  for (const row of active.filter(row => row.fabricOrderId === order.id)) {
    const line = lines.find(value => value.id === row.fabricLineId);
    if (!line || !contract.internalSupply || contract.kind !== 'internal' || !['米', 'm', 'metre', 'metres', 'meter', 'meters'].includes(line.unit.trim().toLowerCase())) fail('请先取消受影响的面料分配');
    if (metresMinor(line!.qty) < allocatedMinor(root, row.fabricLineId)) fail('面料数量不得低于已分配米数');
    if (materialDeliveryRows(root).some(item => item.delivery.allocationId === row.id && item.outstanding !== '0')) {
      const current = root.orderLines.find(l => l.id === row.fabricLineId);
      if (!current) fail('面料来源不存在');
      const physical = (value: unknown) => { const l = value as OrderGovernanceLine; return JSON.stringify([l.unit, l.sourceProductId || '', l.sourceDevId || '', l.sourceVersionId || '', l.breakdown || null]); };
      if (physical(current) !== physical(line)) fail('已有实际交接，不能改写面料来源或规格');
    }
  }
  for (const row of active.filter(row => row.orderId === order.id)) if (lines.find(line => line.id === row.lineId)?.fulfillmentMode !== root.orderLines.find(line => line.id === row.lineId)?.fulfillmentMode) fail('请先取消该条目的面料分配');
  for (const purchase of (root.fulfillment?.purchases || []).filter(purchase => purchase.orderId === order.id && purchase.state !== 'cancelled')) {
    const line = lines.find(value => value.id === purchase.lineId); if (!line) continue;
    // Unknown legacy classifications are not silently upgraded; a material/mode change must resolve them.
    const previous = root.orderLines.find(value => value.id === line.id);
    if (previous?.fulfillmentMode !== line.fulfillmentMode || JSON.stringify(previous?.cmtIncludedItems) !== JSON.stringify(line.cmtIncludedItems)) assertGarmentProcurement(order, line, purchase.kind, purchase.materialKind);
  }
}
export function internalFabricCommandPermission(command: InternalFabricCommand) {
  if (command.type !== 'order.fabric.allocate' && command.type !== 'order.fabric.cancel' && command.type !== 'order.fabric.shortClose') fail('未知面料分配操作', 'VALIDATION');
  return 'orders:write';
}
export function applyInternalFabricCommand(root: MistState, command: InternalFabricCommand, context: MistContext): MistCommandResult {
  internalFabricCommandPermission(command); actorGroup(context, 'garment');
  const rows = root.internalFabricAllocations || (root.internalFabricAllocations = []);
  if (command.type === 'order.fabric.shortClose') {
    const row=rows.find(value=>value.id===identity(command.payload.id,'面料分配'));
    if (!row || row.status!=='active') fail('有效面料分配不存在');
    const target=lineFor(root,row!.orderId,row!.lineId);assertOrderWritable(target.order);assertOrderLineOpen(target.line);
    if (target.order.ownerId!==context.actorId) fail('仅当前成衣负责人可确认不补发','FORBIDDEN');
    if (target.order.governance?.status==='pending' || target.order.governance?.changeDraft?.status==='pending') fail('审批中不能短结');
    if (row!.revision!==revision(command.payload.expectedRevision)) fail('分配已变化，请刷新','CONFLICT');
    const deliveries=materialDeliveryRows(root).filter(item=>item.delivery.allocationId===row!.id&&item.delivery.allocationRevision===row!.revision);
    if (!deliveries.length || deliveries.some(item=>item.pending!=='0' || quantityMinor(item.outstanding)!==quantityMinor(item.accepted))) fail('请先完成全部点收并实际退回拒收料');
    const accepted=deliveries.reduce((sum,item)=>sum+quantityMinor(item.accepted),BigInt(0)), short=metresMinor(row!.metres)-accepted;
    if(short<=BigInt(0)) fail('没有需要短结的数量');
    if(row!.shortClosure && short<=quantityMinor(row!.shortClosure.quantity)) fail('没有新增待短结数量');
    const reason=typeof command.payload.reason==='string'?command.payload.reason.trim():'';
    if(!reason || reason.length>1000) fail('请填写不补发依据','VALIDATION');
    if(row!.shortClosure)(row!.shortHistory ||= []).push(row!.shortClosure);
    row!.shortClosure={quantity:metresText(short),accepted:metresText(accepted),reason,at:context.now,actorId:context.actorId!,actor:context.actorName};
    root.events.unshift({id:context.id(),entityType:'order',entityId:target.order.id,actor:context.actorName,at:context.now,text:`内部面料短结 ${metresText(short)} 米：${reason}`,fileIds:[]});
    return {id:row!.id,orderId:row!.orderId,lineId:row!.lineId};
  }
  if (command.type === 'order.fabric.cancel') {
    const input = command.payload, row = rows.find(value => value.id === identity(input.id, '面料分配'));
    if (!row || row.status !== 'active') fail('有效分配不存在', 'NOT_FOUND');
    if (row!.shortClosure) fail('已短结的分配不能取消');
    if (materialDeliveryRows(root).some(item => item.delivery.allocationId === row!.id && item.outstanding !== '0')) fail('面料已实际交接，请先按原交接退回');
    const target = lineFor(root, row!.orderId, row!.lineId); assertOrderWritable(target.order); assertOrderLineOpen(target.line);
    if (target.order.governance?.status === 'pending' || target.order.governance?.changeDraft?.status === 'pending') fail('审批中不能调整面料分配');
    if (row!.revision !== revision(input.expectedRevision)) fail('分配已变化，请刷新', 'CONFLICT');
    const { id: _id, orderId: _order, lineId: _line, history: _history, ...previous } = row!;
    row!.history.push(previous); row!.revision++; row!.status = 'cancelled'; row!.updatedAt = context.now; row!.updatedBy = context.actorId!; row!.updatedByName = context.actorName;
    root.events.unshift({ id: context.id(), entityType: 'order', entityId: row!.orderId, actor: context.actorName, at: context.now, text: '取消内部面料分配', fileIds: [] });
    return { id: row!.id, orderId: row!.orderId, lineId: row!.lineId, revision: row!.revision };
  }
  const input = command.payload, target = lineFor(root, identity(input.orderId, '成衣订单'), identity(input.lineId, '成衣条目'));
  assertOrderWritable(target.order); assertOrderLineOpen(target.line);
  if (target.order.type !== 'garment') fail('仅成衣条目可分配内部面料');
  normalizeGarmentFulfillment(target.line);
  if(garmentFinishedPurchases(root,target.order.id,target.line.id).length)fail('已有全包成品采购，不能重复分配内部面料');
  resolveMember(context, target.order.ownerId, '成衣负责人', 'garment');
  if (target.order.governance?.status === 'pending' || target.order.governance?.changeDraft?.status === 'pending') fail('审批中不能调整面料分配');
  const supply = supplyFor(root, identity(input.fabricOrderId, '面料订单'), identity(input.fabricLineId, '面料条目'), context);
  const receiverId = supply.order.governance?.contract.internalSupply?.receiverId;
  if (receiverId && receiverId !== target.order.ownerId) fail('该内部面料的指定接收人与目标成衣订单负责人不一致');
  const found = rows.filter(row => row.lineId === target.line.id); if (found.length > 1) fail('分配记录冲突');
  if (typeof input.metres !== 'string') fail('米数须按十进制填写', 'VALIDATION');
  const row = found[0], expected = revision(input.expectedRevision), metres = normalizeInternalMetres(input.metres);
  if (row?.shortClosure) fail('已短结的分配不能改配');
  if (row && materialDeliveryRows(root).some(item => item.delivery.allocationId === row.id && item.outstanding !== '0')) fail('面料已实际交接，不能改配');
  if ((row?.revision || 0) !== expected) fail('分配已变化，请刷新', 'CONFLICT');
  if (allocatedMinor(root, supply.line.id, target.line.id) + metresMinor(metres) > metresMinor(supply.line.qty)) fail('分配米数超过可用余量');
  const fact: AllocationFact = { fabricOrderId: supply.order.id, fabricLineId: supply.line.id, metres, status: 'active', revision: expected + 1, updatedAt: context.now, updatedBy: context.actorId!, updatedByName: context.actorName };
  if (row) { const { id: _id, orderId: _order, lineId: _line, history: _history, ...previous } = row; row.history.push(previous); Object.assign(row, fact); }
  else rows.push({ id: context.id(), orderId: target.order.id, lineId: target.line.id, history: [], ...fact });
  const saved = row || rows[rows.length - 1];
  root.events.unshift({ id: context.id(), entityType: 'order', entityId: target.order.id, actor: context.actorName, at: context.now, text: `分配内部面料 ${supply.order.code} · ${supply.line.style} ${metres} 米`, fileIds: [] });
  return { id: saved.id, orderId: target.order.id, lineId: target.line.id, revision: saved.revision };
}

/** Read the frozen return split; old returns without one retain their rejected-first interpretation. */
export function materialIssueReturnTotals(root: MistState, issueId: string): { returned: string; rejectedReturned: string } {
  const issue = root.fulfillment.stockMovements.find(row => row.id === issueId && row.kind === 'issue');
  const returns = root.fulfillment.stockMovements.filter(row => row.kind === 'return' && row.issueId === issueId);
  const returned = returns.reduce((sum, row) => sum + quantityMinor(row.quantity), BigInt(0));
  const frozenRejected = returns.reduce((sum, row) => sum + quantityMinor(row.quarantinedQuantity ?? 0), BigInt(0));
  const legacy = returns.filter(row => row.quarantinedQuantity === undefined).reduce((sum, row) => sum + quantityMinor(row.quantity), BigInt(0));
  const rejected = (issue?.materialDelivery?.receivingChecks || []).reduce((sum, check) => sum + quantityMinor(check.rejectedQuantity), BigInt(0));
  const remaining = rejected > frozenRejected ? rejected - frozenRejected : BigInt(0);
  return { returned: metresText(returned), rejectedReturned: metresText(frozenRejected + (legacy < remaining ? legacy : remaining)) };
}

/** Actual issues/receipts, never planned allocations, are the physical and cost-transfer evidence. */
export function materialDeliveryRows(root: MistState): MaterialDeliveryRow[] {
  const f = root.fulfillment, result: MaterialDeliveryRow[] = [];
  for (const m of f.stockMovements.filter(m => m.kind === 'issue' && m.materialDelivery)) {
    const stock = f.stock.find(stock => stock.id === m.stockId); if (!stock?.purchaseId) continue;
    const totals = materialIssueReturnTotals(root, m.id), returned = quantityMinor(totals.returned);
    const left = metresMinor(m.quantity) - returned;
    const outstanding = metresText(left > BigInt(0) ? left : BigInt(0));
    const checks = m.materialDelivery!.receivingChecks || [];
    const checkedAccepted = checks.reduce((sum, check) => sum + quantityMinor(check.acceptedQuantity), BigInt(0));
    const checkedRejected = checks.reduce((sum, check) => sum + quantityMinor(check.rejectedQuantity), BigInt(0));
    // A later rejection must not turn an earlier accepted surplus return into rejected goods.
    const acceptedReturned = returned - quantityMinor(totals.rejectedReturned);
    const accepted = checks.length ? checkedAccepted - acceptedReturned : m.materialDelivery!.confirmation ? left : BigInt(0);
    const pending = checks.length ? metresMinor(m.quantity) - checkedAccepted - checkedRejected : m.materialDelivery!.confirmation ? BigInt(0) : left;
    result.push({ id: m.id, kind: 'issue', purchaseId: stock.purchaseId, quantity: normalizeInternalMetres(m.quantity), outstanding, accepted: metresText(accepted > BigInt(0) ? accepted : BigInt(0)), rejected: metresText(checkedRejected), pending: metresText(pending), returned: metresText(returned), unit: stock.unit, at: m.at, location: m.location, evidence: m.note, delivery: m.materialDelivery! });
  }
  for (const r of f.receipts.filter(r => !r.reversed && r.materialDelivery && (r.quantity > 0 || r.materialDelivery.sentQuantity))) {
    const p = f.purchases.find(p => p.id === r.purchaseId); if (!p) continue;
    const delivery = r.materialDelivery!, checks = delivery.receivingChecks || [], quantity = quantityMinor(delivery.sentQuantity ?? r.quantity);
    const rejected = checks.reduce((sum, check) => sum + quantityMinor(check.rejectedQuantity), BigInt(0));
    const accepted = checks.length ? checks.reduce((sum, check) => sum + quantityMinor(check.acceptedQuantity), BigInt(0)) : delivery.confirmation ? quantity : BigInt(0);
    // Sender-side rejection never reached the receiver. Allocate physical returns to that pool first.
    const senderRejected = quantityMinor(r.rejected || 0) - rejected;
    const allReturned = (r.returns || []).filter(row => !row.reversed).reduce((sum, row) => sum + quantityMinor(row.quantity), BigInt(0));
    const receiverReturned = allReturned > senderRejected ? allReturned - senderRejected : BigInt(0);
    const returned = receiverReturned < rejected ? receiverReturned : rejected;
    result.push({ id: r.id, kind: 'direct', purchaseId: p.id, ...(r.fileIds?.length?{fileIds:[...r.fileIds]}:{}), quantity: metresText(quantity), outstanding: metresText(quantity - returned), accepted: metresText(accepted), rejected: metresText(rejected), pending: metresText(quantity - accepted - rejected), returned: metresText(returned), unit: p.unit, at: r.date, location: r.location, evidence: r.evidence, delivery });
  }
  return result;
}
export function internalFabricDeliveryState(root: MistState, orderId: string): '已交接' | '部分交接' | '待接收' | undefined {
  const rows = materialDeliveryRows(root).filter(row => row.delivery.allocationId && root.fulfillment.purchases.find(p => p.id === row.purchaseId)?.orderId === orderId && row.outstanding !== '0');
  if (!rows.length) return;
  const lines = root.orderLines.filter(l => l.orderId === orderId);
  if (lines.length && lines.every(line => rows.filter(row => root.fulfillment.purchases.find(p => p.id === row.purchaseId)?.lineId === line.id).reduce((sum, row) => sum + quantityMinor(row.accepted), BigInt(0)) >= metresMinor(line.qty))) return '已交接';
  return rows.some(row => row.accepted !== '0') ? '部分交接' : '待接收';
}
/** The processing contract that received this physical handover. */
export function deliveryContractId(root: MistState, delivery: Pick<MaterialDeliveryLink, 'productionId' | 'contractId'>): string | undefined {
  return delivery.contractId ?? root.productions.find(branch => branch.id === delivery.productionId)?.sourcePurchaseId;
}
export const hasMaterialAtFactory = (root: MistState, purchaseId: string): boolean =>
  materialDeliveryRows(root).some(row => row.outstanding !== '0' && deliveryContractId(root, row.delivery) === purchaseId);
/** Greige or yarn bought for a fabric item feeds that item's own processing contract (weaving, dyeing, finishing). */
export const isFabricStageMaterial = (p: Pick<FulfillmentPurchaseLike, 'domain' | 'kind' | 'materialKind'> | undefined): boolean => p?.domain === 'fabric' && p.kind === 'material' && p.materialKind === 'greige';
/** An intermediate fabric processing contract hands its output to the next processing contract of the same item; it has no production branch. */
export const isFabricIntermediateProcessing = (p: Pick<FulfillmentPurchaseLike, 'domain' | 'kind' | 'stageTerms'> | undefined): boolean => p?.domain === 'fabric' && p.kind === 'processing' && p.stageTerms?.intermediate === true;
/** Physical goods that move along a fabric item's own process chain. */
export const isFabricStageSource = (p: FulfillmentPurchaseLike | undefined): boolean => isFabricStageMaterial(p) || isFabricIntermediateProcessing(p);
type FulfillmentPurchaseLike = MistState['fulfillment']['purchases'][number];
export function materialDeliveryRequired(root: MistState, purchaseId: string): boolean {
  const p = root.fulfillment.purchases.find(p => p.id === purchaseId), o = root.orders.find(o => o.id === p?.orderId);
  return !!o?.governance?.contract.internalSupply || p?.domain === 'garment' && p.kind === 'material' || isFabricStageSource(p);
}
/** Target select value for an intermediate contract; production branches use their own id. */
export const CONTRACT_TARGET_PREFIX = 'contract:';
const readyProcessing = (c: FulfillmentPurchaseLike | undefined) => c?.kind === 'processing' && c.state === 'approved' && !!c.offlineSend && !!c.supplierConfirmation;
/** Intermediate contracts that already delivered into `sourceId` cannot receive from it again (no loops). */
const feedsInto = (root: MistState, fromId: string, intoId: string) => materialDeliveryRows(root).some(row => row.purchaseId === fromId && deliveryContractId(root, row.delivery) === intoId);
export type MaterialDeliveryTarget = { value: string; label: string; remaining?: string; blocker?: string };
export function materialDeliveryTargets(root: MistState, purchaseId: string, stockId?: string): MaterialDeliveryTarget[] {
  const p = root.fulfillment.purchases.find(p => p.id === purchaseId); if (!p) return [];
  const blocker = materialDeliveryQualityBlocker(root, p, stockId);
  const stage = isFabricStageSource(p), internal = !!root.orders.find(o => o.id === p.orderId)?.governance?.contract.internalSupply;
  const contracts = stage ? root.fulfillment.purchases.filter(c => c.id !== p.id && c.orderId === p.orderId && c.lineId === p.lineId && isFabricIntermediateProcessing(c) && readyProcessing(c) && !feedsInto(root, c.id, p.id))
    .map(c => ({ value: CONTRACT_TARGET_PREFIX + c.id, label: `${c.code} · ${c.supplier} · 前道加工` })) : [];
  return [...contracts, ...root.productions.flatMap(branch => {
    const order = root.orders.find(o => o.id === branch.orderId), contract = root.fulfillment.purchases.find(p => p.id === branch.sourcePurchaseId);
    if (branch.closed || order?.type !== (stage ? 'fabric' : 'garment') || order.governance?.status !== 'approved' || contract?.kind !== 'processing' || contract.state !== 'approved' || !contract.offlineSend || !contract.supplierConfirmation) return [];
    if (stage) return branch.orderId === p.orderId && branch.lineId === p.lineId && contract.id !== p.id && !feedsInto(root, contract.id, p.id) ? [{ value: branch.id, label: `${contract.code} · ${contract.supplier}` }] : [];
    let remaining: string | undefined;
    if (internal) {
      const allocation = root.internalFabricAllocations?.find(a => a.status === 'active' && a.orderId === branch.orderId && a.lineId === branch.lineId && a.fabricOrderId === p.orderId && a.fabricLineId === p.lineId);
      if (!allocation || allocation.shortClosure) return [];
      const used = materialDeliveryRows(root).filter(r => r.delivery.allocationId === allocation.id && r.delivery.allocationRevision===allocation.revision && r.outstanding !== '0').reduce((sum, r) => sum + metresMinor(r.outstanding), BigInt(0));
      const available = metresMinor(allocation.metres) - used; if (available <= BigInt(0)) return [];
      remaining = metresText(available);
    } else if (p.domain !== 'garment' || p.kind !== 'material' || branch.orderId !== p.orderId || branch.lineId !== p.lineId) return [];
    return [{ value: branch.id, label: `${contract.code} · ${contract.supplier}${remaining && !blocker ? ` · 可发 ${remaining} 米` : ''}`, ...(remaining ? { remaining } : {}) }];
  })].map(target => ({ ...target, ...(blocker ? { blocker } : {}) }));
}
/** Record/command permissions are enforced by the workspace boundary; verify active operators here. */
export function assertMaterialSender(root: MistState, purchaseId: string, ctx: MistContext) {
  if (!ctx.members) return fail('无法核对发料经办人，请刷新');
  const p = root.fulfillment.purchases.find(p => p.id === purchaseId); if (!p) return fail('来源采购不存在');
  resolveMember(ctx, ctx.actorId, '交付经办人');
}
export function prepareMaterialDelivery(root: MistState, purchaseId: string, productionId: unknown, quantity: number, ctx: MistContext, targetPurchaseId?: unknown): MaterialDeliveryLink {
  assertMaterialSender(root, purchaseId, ctx);
  const p = root.fulfillment.purchases.find(p => p.id === purchaseId)!, source = lineFor(root, p.orderId, p.lineId);
  assertOrderApproved(root, source.order.id); assertOrderLineOpen(source.line);
  if (targetPurchaseId !== undefined) {
    if (productionId !== undefined) return fail('接收加工单只能选择一个');
    // An intermediate contract receives along the same item's chain; it has no production branch.
    const contract = root.fulfillment.purchases.find(c => c.id === identity(targetPurchaseId, '接收加工单'));
    if (!isFabricStageSource(p) || !contract || contract.id === p.id || !isFabricIntermediateProcessing(contract) || !readyProcessing(contract) || contract.orderId !== p.orderId || contract.lineId !== p.lineId) return fail('请选择本条目已接单的前道加工单');
    if (feedsInto(root, contract.id, p.id)) return fail('该加工单的成品已交给本单，不能再交回');
    const receiver = resolveMember(ctx, source.order.ownerId, '接收负责人', 'fabric');
    return { contractId: contract.id, orderId: source.order.id, lineId: source.line.id, supplierId: contract.supplierId, supplier: contract.supplier, receiverId: receiver.id, receiver: receiver.name };
  }
  const production = root.productions.find(row => row.id === identity(productionId, '接收加工单'));
  const target = production && lineFor(root, production.orderId, production.lineId);
  const contract = production && root.fulfillment.purchases.find(p => p.id === production.sourcePurchaseId);
  const stage = isFabricStageSource(p);
  if (!production || production.closed || !target || target.order.type !== (stage ? 'fabric' : 'garment') || contract?.kind !== 'processing' || contract.state !== 'approved' || !contract.offlineSend || !contract.supplierConfirmation) return fail(stage ? '请选择本条目已接单的面料加工单' : '请选择已接单的成衣加工分支');
  assertOrderApproved(root, target.order.id); assertOrderLineOpen(target.line);
  let allocation: MistInternalFabricAllocation | undefined;
  if (stage) {
    // Greige/yarn goes to the same item's next process; quantities stay in the purchase unit, no conversion.
    if (p.orderId !== target.order.id || p.lineId !== target.line.id) return fail('坯布只能交给本条目的面料加工单');
    if (contract.id === p.id || feedsInto(root, contract.id, p.id)) return fail('该加工单的成品已交给本单，不能再交回');
  } else if (source.order.governance?.contract.internalSupply) {
    // 接收人已离开公司时给出可办理的下一步，而不是笼统的“须为成员”。
    const receiverId = source.order.governance.contract.internalSupply.receiverId;
    if (ctx.members && !ctx.members.some(member => member.id === receiverId)) return fail(`订单 ${source.order.code} 指定的成衣接收负责人已不在本公司，请先变更接收负责人再发料`);
    supplyFor(root, source.order.id, source.line.id, ctx);
    allocation = root.internalFabricAllocations?.find(a => a.status === 'active' && a.orderId === target.order.id && a.lineId === target.line.id && a.fabricOrderId === source.order.id && a.fabricLineId === source.line.id);
    if (!allocation) return fail('加工分支与内部面料分配不一致');
    if (allocation.shortClosure) return fail('本批内部面料已短结，不再补发');
    normalizeGarmentFulfillment(target.line);
    if (!['米', 'm', 'metre', 'metres', 'meter', 'meters'].includes(p.unit.trim().toLowerCase())) return fail('供料须按米数登记');
    const delivered = materialDeliveryRows(root).filter(row => row.delivery.allocationId === allocation!.id && row.delivery.allocationRevision===allocation!.revision).reduce((sum, row) => sum + (row.outstanding === '0' ? BigInt(0) : metresMinor(row.outstanding)), BigInt(0));
    if (delivered + metresMinor(quantity) > metresMinor(allocation.metres)) return fail('本次发料超过分配剩余米数');
  } else if (p.domain !== 'garment' || p.kind !== 'material' || p.orderId !== target.order.id || p.lineId !== target.line.id) return fail('物料与接收加工条目不一致');
  const internalReceiver = !stage ? source.order.governance?.contract.internalSupply?.receiverId : undefined, receiverId = internalReceiver || target.order.ownerId;
  // 默认接收人是加工订单的负责人；其已离开公司时提示先交接订单。
  if (!internalReceiver && ctx.members && !ctx.members.some(member => member.id === receiverId)) return fail(`订单 ${target.order.code} 的负责人已不在本公司，请先交接该订单再发料`);
  const receiver = resolveMember(ctx, receiverId, '接收负责人', stage ? 'fabric' : 'garment');
  return { productionId: production.id, orderId: target.order.id, lineId: target.line.id, supplierId: contract.supplierId, supplier: contract.supplier, receiverId: receiver.id, receiver: receiver.name, ...(allocation ? { allocationId: allocation.id, allocationRevision: allocation.revision } : {}) };
}
export function confirmMaterialDelivery(root: MistState, payload: { kind: unknown; id: unknown; evidence: unknown; acceptedQuantity?: unknown; rejectedQuantity?: unknown; expectedReceivingRevision?: unknown }, ctx: MistContext): MistCommandResult {
  const row = materialDeliveryRows(root).find(row => row.id === payload.id && row.kind === payload.kind);
  if (!row || row.outstanding === '0') return fail('没有待接收的物料交接');
  if (!materialReceiverIds(root, row).includes(ctx.actorId || '')) return fail('仅指定接收负责人可确认', 'FORBIDDEN');
  const receiver = resolveMember(ctx, ctx.actorId, '接收负责人', 'garment');
  if (row.delivery.confirmation) return fail('接收已确认，请勿重复登记');
  if (typeof payload.evidence !== 'string' || !payload.evidence.trim() || payload.evidence.length > 1000) return fail('请填写工厂点收依据');
  const partial = payload.acceptedQuantity !== undefined || payload.rejectedQuantity !== undefined || payload.expectedReceivingRevision !== undefined;
  if (partial || row.delivery.receivingChecks?.length) {
    const currentRevision = row.delivery.receivingChecks?.length || 0;
    if (payload.expectedReceivingRevision !== currentRevision) return fail('点收记录已变化，请刷新', 'CONFLICT');
    const accepted = quantityMinor(payload.acceptedQuantity), rejected = quantityMinor(payload.rejectedQuantity);
    if (accepted + rejected <= BigInt(0)) return fail('接收与拒收数量至少有一项大于零');
    if (accepted + rejected > quantityMinor(row.pending)) return fail('本次点收超过待接收数量');
    if (row.kind === 'issue') {
      if (!currentRevision && row.returned !== '0') return fail('该发料已有旧退回记录，请按剩余数量确认接收');
      const check: MaterialReceivingCheck = { id: ctx.id(), acceptedQuantity: metresText(accepted), rejectedQuantity: metresText(rejected), previousQuantity: row.pending, previousRejected: row.rejected, at: ctx.now, actorId: receiver.id, actor: receiver.name, evidence: payload.evidence.trim() };
      (row.delivery.receivingChecks ||= []).push(check);
      root.events.unshift({ id: ctx.id(), entityType: 'order', entityId: row.delivery.orderId, actor: ctx.actorName, at: ctx.now, text: `物料点收 · 接收 ${check.acceptedQuantity} ${row.unit} · 拒收 ${check.rejectedQuantity} ${row.unit} · ${row.delivery.supplier}`, fileIds: [] });
      return { id: row.id, orderId: row.delivery.orderId };
    }
    const receipt = root.fulfillment.receipts.find(receipt => receipt.id === row.id)!, purchase = root.fulfillment.purchases.find(p => p.id === receipt.purchaseId)!;
    if (purchase.state !== 'approved') return fail('仅已批准采购可登记点收');
    if (rejected > BigInt(0)) {
      if (root.payables?.settlements?.some(s => s.purchaseId === purchase.id && ['pending', 'confirmed'].includes(s.state) && (s.final || s.receiptIds.includes(receipt.id)))) return fail('请先撤回或冲回对应结算');
      if (root.payables?.bills.some(bill => bill.state === 'open' && bill.lines.some(line => line.purchaseId === purchase.id))) return fail('请先核对并冲回对应供应商票据');
      if (rejected > quantityMinor(receipt.quantity) || rejected > quantityMinor(purchase.received)) return fail('收货数量不一致，请核对原记录');
    }
    const check: MaterialReceivingCheck = { id: ctx.id(), acceptedQuantity: metresText(accepted), rejectedQuantity: metresText(rejected), previousQuantity: metresText(quantityMinor(receipt.quantity)), previousRejected: metresText(quantityMinor(receipt.rejected)), at: ctx.now, actorId: receiver.id, actor: receiver.name, evidence: payload.evidence.trim() };
    row.delivery.sentQuantity ??= row.quantity;
    (row.delivery.receivingChecks ||= []).push(check);
    receipt.quantity = Number(metresText(quantityMinor(receipt.quantity) - rejected));
    receipt.rejected = Number(metresText(quantityMinor(receipt.rejected) + rejected));
    purchase.received = Number(metresText(quantityMinor(purchase.received) - rejected));
    root.events.unshift({ id: ctx.id(), entityType: 'order', entityId: row.delivery.orderId, actor: ctx.actorName, at: ctx.now, text: `物料点收 · 接收 ${check.acceptedQuantity} ${row.unit} · 拒收 ${check.rejectedQuantity} ${row.unit} · ${row.delivery.supplier}`, fileIds: [] });
    return { id: row.id, orderId: row.delivery.orderId };
  }
  row.delivery.confirmation = { at: ctx.now, actorId: receiver.id, actor: receiver.name, evidence: payload.evidence.trim() };
  root.events.unshift({ id: ctx.id(), entityType: 'order', entityId: row.delivery.orderId, actor: ctx.actorName, at: ctx.now, text: `确认物料接收 ${row.outstanding} ${row.unit} · ${row.delivery.supplier}`, fileIds: [] });
  return { id: row.id, orderId: row.delivery.orderId };
}

/** A return reversal restores physical goods at the original factory and must reserve capacity again. */
export function assertMaterialReturnReversal(root: MistState, receiptId: string, returnId: string): void {
  const receipt = root.fulfillment.receipts.find(receipt => receipt.id === receiptId), returned = receipt?.returns?.find(value => value.id === returnId && !value.reversed);
  if (!receipt?.materialDelivery?.receivingChecks?.length || !returned) return;
  const rows = materialDeliveryRows(root), row = rows.find(row => row.kind === 'direct' && row.id === receipt.id)!;
  const senderRejected = quantityMinor(receipt.rejected) - quantityMinor(row.rejected);
  const remainingReturns = (receipt.returns || []).filter(value => !value.reversed && value.id !== returnId).reduce((sum, value) => sum + quantityMinor(value.quantity), BigInt(0));
  const receiverReturned = remainingReturns > senderRejected ? remainingReturns - senderRejected : BigInt(0);
  const afterReturned = receiverReturned < quantityMinor(row.rejected) ? receiverReturned : quantityMinor(row.rejected);
  const restored = quantityMinor(row.returned) - afterReturned;
  if (restored <= BigInt(0) || !row.delivery.allocationId) return;
  const allocation = root.internalFabricAllocations?.find(value => value.id === row.delivery.allocationId && value.status === 'active' && value.revision === row.delivery.allocationRevision);
  if (!allocation) return fail('原面料分配已变化，不能冲回退换');
  if (allocation.shortClosure) return fail('原面料已短结，不能冲回退换');
  const used = rows.filter(value => value.delivery.allocationId === allocation.id && value.delivery.allocationRevision===allocation.revision).reduce((sum, value) => sum + quantityMinor(value.outstanding), BigInt(0));
  if (used + restored > metresMinor(allocation.metres)) return fail('冲回退换将超过面料分配数量，请先核对后续补发');
}
/** Current accountable owners may receive after a recorded staff handover; the original delivery identity stays frozen. */
export function materialReceiverIds(root: MistState, row: MaterialDeliveryRow): string[] {
  const target = root.orders.find(o => o.id === row.delivery.orderId), purchase = root.fulfillment.purchases.find(p => p.id === row.purchaseId);
  const source = root.orders.find(o => o.id === purchase?.orderId);
  // Greige at the next mill is counted for the fabric owner; the garment receiver only takes finished internal fabric.
  if (isFabricStageSource(purchase)) return target?.ownerId ? [target.ownerId] : [];
  return [...new Set([target?.ownerId, source?.governance?.contract.internalSupply?.receiverId].filter((id): id is string => !!id))];
}

/** Preserve every cent across the source's remaining material and all confirmed destination orders. */
export type InternalFabricCostBasis={purchaseId:string;weights:Array<{orderId:string;weight:string}>};
const bigGcd = (a: bigint, b: bigint): bigint => b === BigInt(0) ? a : bigGcd(b, a % b);
const bigLcm = (a: bigint, b: bigint): bigint => a === BigInt(0) || b === BigInt(0) ? BigInt(0) : (a / bigGcd(a, b)) * b;
function purchaseDenominator(root: MistState, p: FulfillmentPurchaseLike & { id: string; quantity: number; received: number }, allocated: bigint): bigint {
  const settled = root.payables?.settlements?.filter(s => s.purchaseId === p.id && s.state === 'confirmed') || [];
  const final = settled.some(s => s.final), settledQuantity = settled.reduce((sum, s) => sum + (s.quantity > 0 ? quantityMinor(s.quantity) : BigInt(0)), BigInt(0));
  if (final && settledQuantity > BigInt(0)) return settledQuantity > allocated ? settledQuantity : allocated;
  const base = quantityMinor(p.quantity), received = p.received > 0 ? quantityMinor(p.received) : BigInt(0);
  return [base, received, allocated].reduce((max, n) => n > max ? n : max, BigInt(0));
}
function internalFabricCostWeights(root: MistState, purchaseId: string, visited = new Set<string>()): Map<string, bigint> | null {
  const p = root.fulfillment.purchases.find(p => p.id === purchaseId);
  if (!p || !root.orders.find(o => o.id === p.orderId)?.governance?.contract.internalSupply) return null;
  if (visited.has(p.id)) return new Map([[p.orderId, BigInt(1)]]);
  if (isFabricStageSource(p)) {
    // 坯布采购与前道中间加工发往同条目后道染整加工单（无 allocationId），按发往各后道加工单的已接收比例级联分摊至最终成衣订单。
    const stageRows = materialDeliveryRows(root).filter(row => row.purchaseId === p.id && row.accepted !== '0' && !!deliveryContractId(root, row.delivery));
    const byContract = new Map<string, bigint>();
    for (const row of stageRows) {
      const targetId = deliveryContractId(root, row.delivery)!;
      if (targetId === p.id || visited.has(targetId)) continue;
      byContract.set(targetId, (byContract.get(targetId) || BigInt(0)) + quantityMinor(row.accepted));
    }
    if (!byContract.size) return new Map([[p.orderId, BigInt(1)]]);
    const stageAllocated = [...byContract.values()].reduce((sum, n) => sum + n, BigInt(0));
    const denominator = purchaseDenominator(root, p, stageAllocated);
    const nextVisited = new Set(visited); nextVisited.add(p.id);
    const children: Array<{ qty: bigint; weights: Map<string, bigint>; total: bigint }> = [];
    let commonDenom = BigInt(1);
    for (const [contractId, qty] of byContract) {
      const child = internalFabricCostWeights(root, contractId, nextVisited) || new Map([[p.orderId, BigInt(1)]]);
      const total = [...child.values()].reduce((s, n) => s + n, BigInt(0));
      if (total <= BigInt(0)) continue;
      children.push({ qty, weights: child, total });
      commonDenom = bigLcm(commonDenom, total);
    }
    const weights = new Map<string, bigint>();
    const remainder = denominator - stageAllocated;
    if (remainder > BigInt(0)) weights.set(p.orderId, remainder * commonDenom);
    for (const child of children) {
      const factor = child.qty * (commonDenom / child.total);
      for (const [orderId, w] of child.weights) {
        if (w <= BigInt(0)) continue;
        weights.set(orderId, (weights.get(orderId) || BigInt(0)) + factor * w);
      }
    }
    if (!weights.has(p.orderId)) weights.set(p.orderId, BigInt(0));
    const divisor = [...weights.values()].reduce((a, n) => bigGcd(a, n), BigInt(0)) || BigInt(1);
    for (const [k, v] of weights) weights.set(k, v / divisor);
    return weights;
  }
  const rows = materialDeliveryRows(root).filter(row => row.purchaseId === p.id && row.delivery.allocationId && row.accepted !== '0');
  if (!rows.length) return new Map([[p.orderId, BigInt(1)]]);
  const weights = new Map<string, bigint>();
  for (const row of rows) weights.set(row.delivery.orderId, (weights.get(row.delivery.orderId) || BigInt(0)) + metresMinor(row.accepted));
  const allocated = [...weights.values()].reduce((sum, n) => sum + n, BigInt(0));
  const denominator = purchaseDenominator(root, p, allocated);
  weights.set(p.orderId, denominator - allocated);
  return weights;
}
/** Read-only financial proportions, without warehouse sites, people, QC evidence or attachment references. */
export function financialMaterialCostBasis(root:MistState):InternalFabricCostBasis[]{
 const gcd=(a:bigint,b:bigint):bigint=>b===BigInt(0)?a:gcd(b,a%b);
 return (root.fulfillment?.purchases||[]).filter(p=>p.state==='approved'&&!p.cancellation).flatMap(p=>{
  const weights=internalFabricCostWeights(root,p.id);if(!weights)return[];
  const divisor=[...weights.values()].reduce((a,n)=>gcd(a,n),BigInt(0))||BigInt(1);
  return [{purchaseId:p.id,weights:[...weights].sort(([a],[b])=>a.localeCompare(b)).map(([orderId,weight])=>({orderId,weight:(weight/divisor).toString()}))}];
 });
}
/** Authoritative callers omit financialBasis; only explicit read-projection consumers supply it. */
export function internalFabricCostShare(root: MistState, purchaseId: string, orderId: string, minor: number,financialBasis?:ReadonlyArray<InternalFabricCostBasis>|null): number {
 const p=root.fulfillment.purchases.find(p=>p.id===purchaseId);if(!p)return 0;
 if(!root.orders.find(o=>o.id===p.orderId)?.governance?.contract.internalSupply)return p.orderId===orderId?minor:0;
 if(financialBasis===null)fail('内部供料成本依据未读取');
 const basis=financialBasis?.find(row=>row.purchaseId===purchaseId);
 if(financialBasis!==undefined&&(!basis||!basis.weights.length))fail('内部供料成本依据不完整');
 if(basis&&(new Set(basis.weights.map(w=>w.orderId)).size!==basis.weights.length||basis.weights.some(w=>!w.orderId||!/^\d+$/.test(w.weight))))fail('内部供料成本分摊比例无效');
 const weights=basis?new Map(basis.weights.map(w=>[w.orderId,BigInt(w.weight)])):internalFabricCostWeights(root,purchaseId)!;
 const denominator=[...weights.values()].reduce((n,w)=>n+w,BigInt(0));if(denominator<=BigInt(0))fail('内部供料成本分摊比例无效');
  const total = BigInt(Math.abs(minor)), shares = [...weights.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, weight]) => ({ id, amount: total * weight / denominator, remainder: total * weight % denominator }));
  let rest = total - shares.reduce((sum, s) => sum + s.amount, BigInt(0));
  for (const s of [...shares].sort((a, b) => a.remainder === b.remainder ? a.id.localeCompare(b.id) : a.remainder > b.remainder ? -1 : 1)) { if (rest === BigInt(0)) break; s.amount++; rest--; }
  return Number(shares.find(s => s.id === orderId)?.amount || BigInt(0)) * (minor < 0 ? -1 : 1);
}
