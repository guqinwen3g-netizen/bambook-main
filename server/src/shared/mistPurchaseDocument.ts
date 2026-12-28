import { MistCommandError, purchaseLineAmountMinor } from './mistWorkspacePure';
import { assertMistOrderApproved } from './mistOrderGovernance';
import type { MistContext, MistOrderLine, MistState } from './mistWorkspace';
import type { FulfillmentPurchaseRevision } from './mistFulfillment';
import { creditDocumentFingerprint } from './mistCreditDocuments';
import { mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { fabricStageTermsText } from './mistFabricStage';
import { breakdownSummary, type OrderLineBreakdown } from './mistOrderBreakdown';
import { orderLineSampleGateSummary } from './mistOrderSampleGate';
import type { MistRfq } from './mistSourcing';

export type PurchaseDocumentLine = {
  purchaseId: string; code: string; orderCode: string; customerPo?: string; style: string;
  spec?: string; sampleRequirements?: string;
  description: string; quantity: number; unit: string; price: number; amount: string;
  stageTerms?: string; note?: string;
};
export type PurchaseDocumentSnapshot = {
  purchaseId: string; code: string; revision: number; templateVersion: 1; date: string;
  issuer: { legalName: string; englishName: string; address: string; englishAddress: string; phone: string; email: string; taxId: string };
  supplier: { name: string; address: string; contact?: string; phone?: string }; orderCode: string; customerPo?: string; style: string;
  spec?: string; sampleRequirements?: string;
  contract: FulfillmentPurchaseRevision['snapshot']; total: string;
  lines?: PurchaseDocumentLine[];
  generatedAt: string; generatedBy: string; generatedById: string;
};
export type PurchaseDocumentRecord = { id: string; purchaseId: string; revision: number; fileId: string; fileName: string; sha256: string; bytes: number; snapshotFingerprint: string; snapshot: PurchaseDocumentSnapshot; generatedAt: string; generatedBy: string };
export type PurchaseDocumentArtifact = { record: PurchaseDocumentRecord; file: { id: string; name: string; mimeType: string; size: number; storageKey: string; createdAt: string; uploadedBy?: string } };
export const purchaseDocumentFingerprint = (s: PurchaseDocumentSnapshot) => creditDocumentFingerprint(s);
export const purchaseDocumentFileName = (s: PurchaseDocumentSnapshot, seq: number) => `${s.code}-V${s.revision}-${String(seq).padStart(2, '0')}.pdf`;
const fail = (message: string): never => { throw new MistCommandError('PURCHASE_DOCUMENT_PRECONDITION', message, 422); };
function formatMinorCents(cents: bigint): string {
  const negative = cents < BigInt(0);
  const abs = negative ? -cents : cents;
  const whole = abs / BigInt(100);
  const frac = String(abs % BigInt(100)).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanPurchaseNote(root: MistState, purchaseId: string, contract: FulfillmentPurchaseRevision['snapshot']) {
  const rfqs = (root as MistState & { rfqs?: MistRfq[] }).rfqs || [];
  if (!rfqs.length || !contract.note) return;
  const lineage = new Set<string>([purchaseId]);
  let cursor = root.fulfillment.purchases.find(item => item.id === purchaseId) as (typeof root.fulfillment.purchases[number] & { transferredFromId?: string }) | undefined;
  let guard = 0;
  while (cursor?.transferredFromId && !lineage.has(cursor.transferredFromId) && guard++ < 20) {
    lineage.add(cursor.transferredFromId);
    cursor = root.fulfillment.purchases.find(item => item.id === cursor!.transferredFromId) as typeof cursor;
  }
  const matchedRfqs = rfqs.filter(r =>
    r.award
    && (
      (r.award.purchaseId && lineage.has(r.award.purchaseId))
      || (r.orderId === contract.orderId && r.lineId === contract.lineId && Boolean(r.award.purchaseId))
    ),
  );
  if (!matchedRfqs.length) return;
  let note = contract.note;
  for (const rfq of matchedRfqs) {
    const code = escapeRegExp(rfq.code);
    const memoPattern = new RegExp(`(?:^|\\n)[ \\t]*询价\\s+${code}\\s+定标（\\d+\\s*家报价）(?:：[^\\n]*)?(?=\\n|$)`, 'g');
    const inlinePattern = new RegExp(`询价\\s+${code}\\s+定标（\\d+\\s*家报价）(?:：[^\\n]*)?`, 'g');
    note = note.replace(memoPattern, '\n').replace(inlinePattern, '');
  }
  const cleaned = note
    .split(/\n/)
    .map(line => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (cleaned !== contract.note) contract.note = cleaned;
}

function lineSpecSummary(line: (MistOrderLine & { breakdown?: OrderLineBreakdown }) | undefined): string {
  if (!line?.breakdown) return '';
  return breakdownSummary(line.breakdown, line.unit);
}

/** Only the approved commercial snapshot is sent to the supplier. Approval comments and internal financial data stay in the workspace. */
export function preparePurchaseDocumentSnapshot(root: MistState, payload: unknown, ctx: MistContext): PurchaseDocumentSnapshot {
  if (!payload || typeof payload !== 'object' || Object.keys(payload).some(k => k !== 'id' && k !== 'includeCustomerPo')
    || typeof (payload as { id?: unknown }).id !== 'string'
    || ((payload as { includeCustomerPo?: unknown }).includeCustomerPo !== undefined && typeof (payload as { includeCustomerPo?: unknown }).includeCustomerPo !== 'boolean')) {
    fail('单据内容须按已批准合同生成');
  }
  const includeCustomerPo = Boolean((payload as { includeCustomerPo?: boolean }).includeCustomerPo);
  const p = root.fulfillment.purchases.find(p => p.id === (payload as { id: string }).id);
  if (!p || p.state !== 'approved' || p.decision?.decision !== 'approved') return fail('请先批准合同');
  assertMistOrderApproved(root, p.orderId);
  const revision = p.revisionHistory?.at(-1);
  if (!revision || revision.decision?.decision !== 'approved') return fail('缺少已批准合同版本');
  const c = root.settings.companyProfile;
  if (!c?.legalName) return fail('请先补全公司抬头');
  const order = root.orders.find(o => o.id === revision.snapshot.orderId), line = root.orderLines.find(l => l.id === revision.snapshot.lineId && l.orderId === order?.id) as (MistOrderLine & { breakdown?: OrderLineBreakdown }) | undefined;
  if (!order || !line || !ctx.actorId) return fail('无法核对合同来源或经办人');
  const supplier = root.market.suppliers.find(s => s.id === revision.snapshot.supplierId);
  const contract = structuredClone(revision.snapshot);
  cleanPurchaseNote(root, p.id, contract);
  const primaryContact = supplier?.contacts?.find(item => item.primary) ?? supplier?.contacts?.[0];
  const supplierInfo = {
    name: revision.snapshot.supplier,
    address: supplier?.address || '',
    ...(primaryContact?.name ? { contact: primaryContact.name } : {}),
    ...(primaryContact?.phone ? { phone: primaryContact.phone } : {}),
  };

  const groupMembers = p.groupId
    ? root.fulfillment.purchases.filter(item => item.groupId === p.groupId && item.state !== 'cancelled')
    : [p];
  if (groupMembers.length > 1) {
    const primary = groupMembers[0];
    if (primary.state !== 'approved' || primary.decision?.decision !== 'approved') return fail('合并合同内尚有未批准明细');
    assertMistOrderApproved(root, primary.orderId);
    const primaryRev = primary.revisionHistory?.at(-1);
    if (!primaryRev || primaryRev.decision?.decision !== 'approved') return fail('合并合同缺少已批准版本');
    const primarySupplier = root.market.suppliers.find(s => s.id === primaryRev.snapshot.supplierId);
    const primaryContact = primarySupplier?.contacts?.find(item => item.primary) ?? primarySupplier?.contacts?.[0];
    const groupContract = structuredClone(primaryRev.snapshot);
    cleanPurchaseNote(root, primary.id, groupContract);
    const groupSupplierInfo = {
      name: primaryRev.snapshot.supplier,
      address: primarySupplier?.address || '',
      ...(primaryContact?.name ? { contact: primaryContact.name } : {}),
      ...(primaryContact?.phone ? { phone: primaryContact.phone } : {}),
    };
    const lines: PurchaseDocumentLine[] = [];
    let grandTotalMinor = BigInt(0);
    const orderCodes = new Set<string>();
    const customerPos = new Set<string>();
    const styles = new Set<string>();
    for (const member of groupMembers) {
      if (member.state !== 'approved' || member.decision?.decision !== 'approved') return fail('合并合同内尚有未批准明细');
      assertMistOrderApproved(root, member.orderId);
      const rev = member.revisionHistory?.at(-1);
      if (!rev || rev.decision?.decision !== 'approved') return fail('合并合同缺少已批准版本');
      const mOrder = root.orders.find(o => o.id === rev.snapshot.orderId);
      const mLine = root.orderLines.find(l => l.id === rev.snapshot.lineId && l.orderId === mOrder?.id) as (MistOrderLine & { breakdown?: OrderLineBreakdown }) | undefined;
      if (!mOrder || !mLine) return fail('无法核对合并合同明细来源');
      const snap = structuredClone(rev.snapshot);
      if (!snap.currency || !groupContract.currency || snap.currency !== groupContract.currency) {
        return fail('合并合同内明细币种不一致，无法合并生成采购单据');
      }
      if (
        snap.supplierId !== groupContract.supplierId
        || snap.kind !== groupContract.kind
        || member.domain !== primary.domain
        || snap.terms !== groupContract.terms
        || snap.due !== groupContract.due
        || snap.destination !== groupContract.destination
        || Boolean(snap.iqcRequired) !== Boolean(groupContract.iqcRequired)
      ) {
        return fail('合并合同内明细的供应商、类型、付款条件、交付地点、交期或来料检验要求不一致，无法合并生成采购单据');
      }
      cleanPurchaseNote(root, member.id, snap);
      const amtMinor = BigInt(purchaseLineAmountMinor(snap.quantity, snap.price));
      grandTotalMinor += amtMinor;
      orderCodes.add(mOrder.code);
      const mCustomerPo = includeCustomerPo ? mOrder.governance?.contract.poNumber?.trim() || '' : '';
      if (mCustomerPo) customerPos.add(mCustomerPo);
      if (mLine.style) styles.add(mLine.style);
      const stageTerms = fabricStageTermsText(snap);
      const spec = lineSpecSummary(mLine);
      const sampleRequirements = snap.kind !== 'material' ? orderLineSampleGateSummary(mOrder.type, mLine.sampleGate) : '';
      lines.push({
        purchaseId: member.id,
        code: member.code,
        orderCode: mOrder.code,
        ...(mCustomerPo ? { customerPo: mCustomerPo } : {}),
        style: mLine.style || '',
        ...(spec ? { spec } : {}),
        ...(sampleRequirements ? { sampleRequirements } : {}),
        description: snap.description,
        quantity: snap.quantity,
        unit: snap.unit,
        price: snap.price,
        amount: formatMinorCents(amtMinor),
        ...(stageTerms ? { stageTerms } : {}),
        ...(snap.note && snap.note !== groupContract.note ? { note: snap.note } : {}),
      });
    }
    return {
      purchaseId: p.id, code: primary.groupCode || p.groupCode || primary.code, revision: revision.revision, templateVersion: 1, date: platformBusinessDate(ctx.now),
      issuer: { legalName: c.legalName, englishName: c.englishName || '', address: c.address || '', englishAddress: c.englishAddress || '', phone: c.phone || '', email: c.email || '', taxId: c.taxId || '' },
      supplier: groupSupplierInfo,
      orderCode: [...orderCodes].join(' / '),
      ...(customerPos.size ? { customerPo: [...customerPos].join(' / ') } : {}),
      style: styles.size <= 3 ? [...styles].join(' / ') : `${[...styles].slice(0, 3).join(' / ')} 等 ${styles.size} 款`,
      contract: groupContract, total: formatMinorCents(grandTotalMinor), lines,
      generatedAt: ctx.now, generatedBy: ctx.actorName, generatedById: ctx.actorId,
    };
  }

  const singleCustomerPo = includeCustomerPo ? order.governance?.contract.poNumber?.trim() || '' : '';
  const singleSpec = lineSpecSummary(line);
  const singleSampleReq = contract.kind !== 'material' ? orderLineSampleGateSummary(order.type, line.sampleGate) : '';
  return {
    purchaseId: p.id, code: p.code, revision: revision.revision, templateVersion: 1, date: platformBusinessDate(ctx.now),
    issuer: { legalName: c.legalName, englishName: c.englishName || '', address: c.address || '', englishAddress: c.englishAddress || '', phone: c.phone || '', email: c.email || '', taxId: c.taxId || '' },
    supplier: supplierInfo, orderCode: order.code, ...(singleCustomerPo ? { customerPo: singleCustomerPo } : {}), style: line.style,
    ...(singleSpec ? { spec: singleSpec } : {}),
    ...(singleSampleReq ? { sampleRequirements: singleSampleReq } : {}),
    contract, total: formatMinorCents(BigInt(purchaseLineAmountMinor(revision.snapshot.quantity, revision.snapshot.price))),
    generatedAt: ctx.now, generatedBy: ctx.actorName, generatedById: ctx.actorId,
  };
}
