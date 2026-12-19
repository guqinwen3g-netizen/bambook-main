/**
 * Pure read-only internal fabric delivery & stage helpers.
 * Kept free of command engines (mistFulfillment / mistOrderGovernance / mistWorkspace)
 * so the frontend shell can compute delivery rows and work-queue items without bundling server engines.
 */
import { MistCommandError } from './mistWorkspacePure';
import type { MistState } from './mistWorkspace';

export type GarmentFulfillmentMode = 'cmt' | 'trims_cmt' | 'full_package';
export type CmtIncludedItem = 'trims' | 'packaging';
export type MistMaterialKind = 'fabric' | 'greige' | 'trims' | 'packaging' | 'other';
export type GarmentFulfillmentFields = { fulfillmentMode?: GarmentFulfillmentMode; cmtIncludedItems?: CmtIncludedItem[] };
/** ord39: markupPercent is the fabric group's agreed profit on internal supply (internal price = cost × (1 + markup)); absent = at cost. */
export type InternalSupply = { group: 'garment'; receiverId: string; markupPercent?: number };

export type MaterialReceivingCheck = {
  id: string;
  acceptedQuantity: string;
  rejectedQuantity: string;
  previousQuantity: string;
  previousRejected: string;
  at: string;
  actorId: string;
  actor: string;
  evidence: string;
};

/** A physical delivery keeps its destination and allocation revision even when master data changes later. */
export type MaterialDeliveryLink = {
  /** Receiving production branch. Absent when the receiver is an intermediate fabric processing contract (see contractId). */
  productionId?: string;
  /** Receiving intermediate fabric processing contract, which has no production branch of its own. */
  contractId?: string;
  orderId: string;
  lineId: string;
  supplierId: string;
  supplier: string;
  receiverId: string;
  receiver: string;
  allocationId?: string;
  allocationRevision?: number;
  sourceQcReportIds?: string[];
  confirmation?: { at: string; actorId: string; actor: string; evidence: string };
  /** Added only when the receiver first counts a direct delivery; legacy confirmations stay unchanged. */
  sentQuantity?: string;
  receivingChecks?: MaterialReceivingCheck[];
};

export type MaterialDeliveryRow = {
  id: string;
  kind: 'issue' | 'direct';
  purchaseId: string;
  sourcePurchaseCode?: string;
  fileIds?: string[];
  quantity: string;
  outstanding: string;
  accepted: string;
  rejected: string;
  pending: string;
  returned: string;
  unit: string;
  at: string;
  location: string;
  evidence: string;
  delivery: MaterialDeliveryLink;
};

type FulfillmentPurchaseLike = MistState['fulfillment']['purchases'][number];

const fail = (message: string, code = 'PRECONDITION'): never => {
  throw new MistCommandError(code, message, code === 'FORBIDDEN' ? 403 : 422);
};

export function metresMinor(value: unknown): bigint {
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^\d{1,14}(?:\.\d{1,4})?$/.test(String(value))) {
    fail('米数须为正数，最多四位小数', 'VALIDATION');
  }
  const [whole, decimal = ''] = String(value).split('.');
  const result = BigInt(whole) * BigInt(10000) + BigInt(decimal.padEnd(4, '0'));
  if (result <= BigInt(0)) fail('米数须大于零', 'VALIDATION');
  return result;
}

export function metresText(value: bigint): string {
  const fraction = String(value % BigInt(10000)).padStart(4, '0').replace(/0+$/, '');
  return String(value / BigInt(10000)) + (fraction ? '.' + fraction : '');
}

export function normalizeInternalMetres(value: unknown): string {
  return metresText(metresMinor(value));
}

export function quantityMinor(value: unknown): bigint {
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^\d{1,14}(?:\.\d{1,4})?$/.test(String(value))) {
    fail('数量须为非负数，最多四位小数', 'VALIDATION');
  }
  const [whole, decimal = ''] = String(value).split('.');
  return BigInt(whole) * BigInt(10000) + BigInt(decimal.padEnd(4, '0'));
}

/** Read the frozen return split; old returns without one retain their rejected-first interpretation. */
export function materialIssueReturnTotals(root: MistState, issueId: string): { returned: string; rejectedReturned: string } {
  const issue = root.fulfillment.stockMovements.find(row => row.id === issueId && row.kind === 'issue');
  const returns = root.fulfillment.stockMovements.filter(row => row.kind === 'return' && row.issueId === issueId);
  const returned = returns.reduce((sum, row) => sum + quantityMinor(row.quantity), BigInt(0));
  const frozenRejected = returns.reduce((sum, row) => row.quarantinedQuantity === undefined ? sum : sum + quantityMinor(row.quarantinedQuantity), BigInt(0));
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
    result.push({ id: r.id, kind: 'direct', purchaseId: p.id, ...(r.fileIds?.length ? { fileIds: [...r.fileIds] } : {}), quantity: metresText(quantity), outstanding: metresText(quantity - returned), accepted: metresText(accepted), rejected: metresText(rejected), pending: metresText(quantity - accepted - rejected), returned: metresText(returned), unit: p.unit, at: r.date, location: r.location, evidence: r.evidence, delivery });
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
export const isFabricStageMaterial = (p: Pick<FulfillmentPurchaseLike, 'domain' | 'kind' | 'materialKind'> | undefined): boolean =>
  p?.domain === 'fabric' && p.kind === 'material' && p.materialKind === 'greige';

/** An intermediate fabric processing contract hands its output to the next processing contract of the same item; it has no production branch. */
export const isFabricIntermediateProcessing = (p: Pick<FulfillmentPurchaseLike, 'domain' | 'kind' | 'stageTerms'> | undefined): boolean =>
  p?.domain === 'fabric' && p.kind === 'processing' && p.stageTerms?.intermediate === true;

/** Physical goods that move along a fabric item's own process chain. */
export const isFabricStageSource = (p: FulfillmentPurchaseLike | undefined): boolean =>
  isFabricStageMaterial(p) || isFabricIntermediateProcessing(p);

export function materialDeliveryRequired(root: MistState, purchaseId: string): boolean {
  const p = root.fulfillment.purchases.find(p => p.id === purchaseId), o = root.orders.find(o => o.id === p?.orderId);
  return !!o?.governance?.contract.internalSupply || p?.domain === 'garment' && p.kind === 'material' || isFabricStageSource(p);
}

export function materialReceiverIds(root: MistState, row: MaterialDeliveryRow): string[] {
  const target = root.orders.find(o => o.id === row.delivery.orderId), purchase = root.fulfillment.purchases.find(p => p.id === row.purchaseId);
  const source = root.orders.find(o => o.id === purchase?.orderId);
  // Greige at the next mill is counted for the fabric owner; the garment receiver only takes finished internal fabric.
  if (isFabricStageSource(purchase)) return target?.ownerId ? [target.ownerId] : [];
  return [...new Set([target?.ownerId, source?.governance?.contract.internalSupply?.receiverId].filter((id): id is string => !!id))];
}
