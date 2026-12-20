import type { TokenPayload } from '../auth/service';
import { hasScope } from '../auth/permissionService';
import type { PermissionScope } from '../_shared/rolePermissionMatrix';
import { sealImageAllowed } from '../shared/mistSeals';
import type { MistState } from '../shared/mistWorkspace';
import { COMPANY_MAINTAIN_SCOPE } from './companyLibrary';
import type { MistPrivateFiles } from './files';

export type FilePrivacyContext = {
  digests: ReadonlyMap<string, string>;
  /** Failed verification is not evidence that a same-size file is unrelated. */
  unavailable: ReadonlySet<string>;
  current?: MistState;
};
const storedDigest = (file: { sha256?: string } | undefined) => file?.sha256 && /^[a-f0-9]{64}$/.test(file.sha256) ? file.sha256 : undefined;

export const hasTaxAmount = (taxAmount: unknown) => typeof taxAmount === 'number' && Number.isFinite(taxAmount) && taxAmount !== 0;

export type SupplierBillPrivacyTarget = NonNullable<MistState['payables']>['bills'][number];

export function billHasHistoricalVatSpecial(bill: SupplierBillPrivacyTarget): boolean {
  const history = bill.invoiceTypeHistory || [];
  return history.some(entry => entry.invoiceType === 'vat-special' || entry.previousType === 'vat-special');
}

function billTaxOriginalFileIds(bill: SupplierBillPrivacyTarget): string[] {
  const history = bill.invoiceTypeHistory || [];
  const billFiles = (bill.fileIds || []).filter(Boolean);
  if (bill.invoiceType === 'vat-special' || hasTaxAmount(bill.taxAmount)) {
    return [
      ...billFiles,
      ...history.flatMap(entry => entry.fileIds || []).filter(Boolean),
    ];
  }
  if (!billHasHistoricalVatSpecial(bill)) return [];

  // 专票被 classify 改为非专票且 taxAmount 归零后，历史专票条目关联的原件仍须受 sensitive:tax_base 保护，
  // 同时避免误标仅归属于非专票条目的新/旧附件。若满足以下任一证据缺失条件，fail-closed 覆盖全部 bill.fileIds：
  // 1. 存在 invoiceType === 'vat-special' 但没有非空 fileIds 的条目；
  // 2. 存在 history[i].previousType === 'vat-special'，但前序 0..i-1 无任何带非空 fileIds 的 vat-special 条目；
  // 3. bill.fileIds 中存在未出现在任何 history[*].fileIds 中的未归属初始文件。
  const vatHistoryFileIds = history
    .filter(entry => entry.invoiceType === 'vat-special')
    .flatMap(entry => entry.fileIds || [])
    .filter(Boolean);
  const hasEmptyVatEntry = history.some(
    entry => entry.invoiceType === 'vat-special' && !(entry.fileIds || []).filter(Boolean).length,
  );
  const hasOrphanPreviousVat = history.some((entry, idx) =>
    entry.previousType === 'vat-special'
    && !history.slice(0, idx).some(prev => prev.invoiceType === 'vat-special' && (prev.fileIds || []).filter(Boolean).length > 0),
  );
  const attributedFileIds = new Set(history.flatMap(entry => entry.fileIds || []).filter(Boolean));
  const hasUnattributedBillFile = billFiles.some(id => !attributedFileIds.has(id));

  if (hasEmptyVatEntry || hasOrphanPreviousVat || hasUnattributedBillFile) {
    return [...vatHistoryFileIds, ...billFiles];
  }
  return vatHistoryFileIds;
}

export function taxOriginalFileIds(state: MistState): Set<string> {
  return new Set([
    ...(state.payables?.bills || []).flatMap(billTaxOriginalFileIds),
    ...(state.exportRebate?.claims || []).flatMap(claim => claim.fileIds || []),
  ]);
}
export function procurementDocumentFileIds(state: MistState): Set<string> {
  return new Set([
    ...(state.fulfillment?.purchases || []).flatMap(p => [
      ...(p.fileIds || []),
      ...(p.revisionHistory || []).flatMap(rev => rev.snapshot?.fileIds || []),
      ...(p.documents || []).flatMap(d => [d.fileId, ...(d.snapshot?.contract?.fileIds || [])]),
      ...(p.offlineSend?.fileIds || []),
      ...(p.supplierConfirmation?.fileIds || []),
      ...(p.amendments || []).flatMap(a => a.fileIds || []),
    ]).filter(Boolean),
    ...(state.rfqs || []).flatMap(r => (r.quotes || []).flatMap(q => q.fileIds || []).filter(Boolean)),
  ]);
}
export function productSourceTermFileIds(state: MistState): Set<string> {
  return new Set([
    ...(state.market?.products || []).flatMap(p => [
      ...(p.sources || []).flatMap(s => s.quoteTerms?.fileIds || []),
      ...(p.priceHistory || []).flatMap(h => [...(h.previousTerms?.fileIds || []), ...(h.newTerms?.fileIds || [])]),
      ...(p.materialUses || []).flatMap(u => u.offer?.terms?.fileIds || []),
    ]).filter(Boolean),
    ...(state.versions || []).flatMap(v => (v.materialUses || []).flatMap(u => u.offer?.terms?.fileIds || [])).filter(Boolean),
  ]);
}
export function quotationCostFileIds(state: MistState): Set<string> {
  return new Set(
    (state.market?.quotations || []).flatMap(q => {
      const publicIds = new Set((q.fileIds || []).filter(Boolean));
      return (q.costingSnapshots || [])
        .flatMap(snap => snap.input?.fileIds || [])
        .filter(id => Boolean(id) && !publicIds.has(id));
    }),
  );
}
export function sensitiveOriginalFileIds(state: MistState): Set<string> {
  return new Set([
    ...taxOriginalFileIds(state),
    ...procurementDocumentFileIds(state),
    ...productSourceTermFileIds(state),
    ...quotationCostFileIds(state),
    ...(state.seals || []).flatMap(seal => seal.fileId ? [seal.fileId] : []),
  ]);
}
export function fileMaintainer(actor: TokenPayload, ownerId?: string): boolean {
  return hasScope(actor, COMPANY_MAINTAIN_SCOPE as PermissionScope) || !!ownerId && ownerId === actor.userId;
}
function deniedOriginals(state: MistState, actor: TokenPayload, ownerId: string | undefined, review: boolean): Set<string> {
  const denied = hasScope(actor, 'sensitive:tax_base') ? new Set<string>() : taxOriginalFileIds(state);
  const canProcurementPrice = hasScope(actor, 'procurement:write') || hasScope(actor, 'reports:admin');
  if (!canProcurementPrice) {
    for (const fileId of procurementDocumentFileIds(state)) denied.add(fileId);
  }
  const canProductSourceTerms = hasScope(actor, 'suppliers:read') && (canProcurementPrice || hasScope(actor, 'pricing:read') || hasScope(actor, 'sensitive:cost'));
  if (!canProductSourceTerms) {
    for (const fileId of productSourceTermFileIds(state)) denied.add(fileId);
  }
  const canQuotationCost = hasScope(actor, 'pricing:read') || hasScope(actor, 'reports:admin') || hasScope(actor, 'quotations:approve') || hasScope(actor, 'sensitive:cost');
  if (!canQuotationCost) {
    for (const fileId of quotationCostFileIds(state)) denied.add(fileId);
  }
  const maintainer = fileMaintainer(actor, ownerId), agent = (actor as { actorKind?: string }).actorKind === 'agent';
  for (const seal of state.seals || []) if (seal.fileId && (review || !sealImageAllowed(seal, actor.userId, maintainer, agent))) denied.add(seal.fileId);
  return denied;
}

/** Content identity propagates an existing sensitivity rule, not ordinary business visibility. */
function contentRules(state: MistState, actor: TokenPayload, ownerId?: string, context?: FilePrivacyContext, review = false) {
  const current = context?.current || state;
  const denied = new Set([...deniedOriginals(state, actor, ownerId, review), ...deniedOriginals(current, actor, ownerId, review)]);
  const metadata = new Map([...(state.files || []), ...(current.files || [])].map(file => [file.id, file]));
  const hashes = new Set<string>(), sizes = new Set<number>();
  let missingOriginMetadata = false;
  for (const id of denied) {
    const file = metadata.get(id), hash = context?.digests.get(id) || storedDigest(file);
    if (hash) hashes.add(hash);
    else if (file && file.size > 0) sizes.add(file.size);
    else if (file) continue; // A virtual, zero-byte demo reference has no uploaded content to duplicate.
    else missingOriginMetadata = true;
  }
  const knownSizes = new Set([...denied].flatMap(id => (metadata.get(id)?.size || 0) > 0 ? [metadata.get(id)!.size] : []));
  const restricted = (hash: string | undefined, size: number) => denied.size > 0 && (missingOriginMetadata || sizes.has(size) || (hash ? hashes.has(hash) : knownSizes.has(size)));
  return { denied, restricted };
}
export function restrictedSensitiveFiles(state: MistState, actor: TokenPayload, ownerId?: string, context?: FilePrivacyContext, review = false): Set<string> {
  const { denied, restricted } = contentRules(state, actor, ownerId, context, review);
  for (const file of state.files || []) if (restricted(context?.digests.get(file.id) || storedDigest(file), file.size)) denied.add(file.id);
  return denied;
}
export function restrictedUploadContent(state: MistState, actor: TokenPayload, ownerId: string | undefined, context: FilePrivacyContext, digest: string, size: number): boolean {
  return contentRules(state, actor, ownerId, context).restricted(digest, size);
}

/** Read-only and request-scoped: never rewrites a workspace or trusts a client digest. */
export async function prepareFilePrivacy(files: MistPrivateFiles, workspaceId: string, state: MistState): Promise<FilePrivacyContext> {
  const origins = sensitiveOriginalFileIds(state);
  if (!origins.size) return { digests: new Map(), unavailable: new Set() };
  const metadata = new Map((state.files || []).map(file => [file.id, file]));
  const sizes = new Set([...origins].flatMap(id => metadata.has(id) ? [metadata.get(id)!.size] : []));
  const digests = new Map<string, string>(), unavailable = new Set<string>();
  // Sequential reads bound memory; the immutable file cache deduplicates concurrent requests.
  for (const file of state.files || []) if (file.size > 0 && (origins.has(file.id) || sizes.has(file.size))) {
    try { digests.set(file.id, await files.digest(workspaceId, file)); }
    catch { unavailable.add(file.id); }
  }
  return { digests, unavailable };
}
