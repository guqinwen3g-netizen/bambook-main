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
    ...(state.fabrics || []).flatMap(f => f.fileIds || []).filter(Boolean),
    ...(state.fulfillment?.qcTasks || []).flatMap(t =>
      (t.dispositions || []).filter(d => d.kind === 'chargeback').flatMap(d => d.fileIds || []),
    ).filter(Boolean),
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
      const ids = [
        ...(q.costingSnapshots || []).flatMap(snap => snap.input?.fileIds || []),
        ...(q.approval?.fileIds || []),
        ...(q.approvalHistory || []).flatMap(a => a.fileIds || []),
      ];
      return ids.filter(id => Boolean(id) && !publicIds.has(id));
    }),
  );
}
const SHARED_MAIL_COST_FILE_RE = /(?:成本|核价|底价|毛利|利润|加成|工费|加工单价|核价单|单价明细|cost|margin|profit|markup|costing)/i;
const SHARED_MAIL_FABRIC_COST_FILE_RE = /(?:织造费|染整费|整理费|纱价|原料价|坯布价|边字费|核价标准|工艺核价|weaving[\s_-]*fee|dyeing[\s_-]*fee|yarn[\s_-]*price|greige[\s_-]*price|fabric[\s_-]*cost)/i;
const SHARED_MAIL_PROC_FILE_RE = /(?:采购|合同|出厂价|加工费|工厂报价|供应商报价|进价|坯布价|purchase|po\b|factory[\s_-]*price|supplier[\s_-]*quote|procurement)/i;
const SHARED_MAIL_BANK_FILE_RE = /(?:水单|收款账户|银行账号|银行卡|开户行|打款|付款回单|汇款|swift|iban|bank[\s_-]*account|account[\s_-]*no|remittance|wire[\s_-]*transfer|(?:账号|卡号)\s*[:：#]?\s*\d{6,})/i;
const SHARED_MAIL_TAX_FILE_RE = /(?:专票|增值税|进项税|退税|税额|报关退税|vat[\s_-]*special|tax[\s_-]*base|rebate)/i;

function sharedMailAllSensitiveAttachmentFileIds(state: MistState): Set<string> {
  const sensitive = new Set<string>();
  const email = state.email;
  if (!email) return sensitive;
  // 覆盖共享邮箱、个人邮箱及孤立/已删除 accountId 邮件：fail-closed 预计算所有敏感附件摘要。
  const fileNameById = new Map((state.files || []).map(f => [f.id, f.name || '']));
  const isSensitiveSample = (sample: string) =>
    SHARED_MAIL_COST_FILE_RE.test(sample)
    || SHARED_MAIL_FABRIC_COST_FILE_RE.test(sample)
    || SHARED_MAIL_PROC_FILE_RE.test(sample)
    || SHARED_MAIL_BANK_FILE_RE.test(sample)
    || SHARED_MAIL_TAX_FILE_RE.test(sample);
  const messageExtraText = (msg: any): string => [
    msg?.subject || '',
    msg?.body || '',
    msg?.analysis?.summary || '',
    ...(Array.isArray(msg?.analysis?.fields) ? msg.analysis.fields.flatMap((f: any) => [f?.value || '', f?.quote || '']) : []),
    ...(Array.isArray(msg?.analysis?.warnings) ? msg.analysis.warnings : []),
    msg?.extractionReview?.note || '',
    ...(Array.isArray(msg?.extractionReview?.fields) ? msg.extractionReview.fields.flatMap((f: any) => [f?.value || '', f?.quote || '']) : []),
    ...(Array.isArray(msg?.extracted) ? msg.extracted.map((f: any) => f?.value || '') : []),
  ].filter(Boolean).join('\n');
  const sendExtraText = (send: any): string => [
    send?.subject || '',
    send?.body || '',
    ...(Array.isArray(send?.attempts) ? send.attempts.map((a: any) => a?.message || '') : []),
    ...(Array.isArray(send?.recipients) ? send.recipients.map((r: any) => r?.reply || '') : []),
  ].filter(Boolean).join('\n');
  for (const msg of email.messages || []) {
    if (!msg.attachments?.length) continue;
    const msgText = messageExtraText(msg);
    for (const att of msg.attachments) {
      if (att?.fileId && isSensitiveSample(`${att.name || ''}\n${msgText}`)) sensitive.add(att.fileId);
    }
  }
  for (const draft of email.drafts || []) {
    if (!draft.fileIds?.length) continue;
    const draftText = `${draft.subject || ''}\n${draft.body || ''}`;
    for (const fileId of draft.fileIds) {
      if (fileId && isSensitiveSample(`${fileNameById.get(fileId) || ''}\n${draftText}`)) sensitive.add(fileId);
    }
  }
  for (const send of email.sends || []) {
    if (!send.fileIds?.length) continue;
    const sendText = sendExtraText(send);
    for (const fileId of send.fileIds) {
      if (fileId && isSensitiveSample(`${fileNameById.get(fileId) || ''}\n${sendText}`)) sensitive.add(fileId);
    }
  }
  return sensitive;
}
export function garmentTrimNoticeFileIds(state: MistState): Set<string> {
  return new Set(
    (state.devs || []).flatMap(d => (d.trimTasks || []).flatMap(t => (t.notices || []).map(n => n.fileId))).filter(Boolean),
  );
}
export function garmentTrimTaskAttachmentFileIds(state: MistState): Set<string> {
  const ids = new Set<string>();
  for (const d of state.devs || []) {
    for (const t of d.trimTasks || []) {
      for (const fid of t.fileIds || []) if (fid) ids.add(fid);
      for (const fid of t.confirmed?.fileIds || []) if (fid) ids.add(fid);
    }
  }
  return ids;
}
export function developmentNoticeFileIds(state: MistState): Set<string> {
  return new Set(
    (state.versions || []).flatMap(v => (v.notices || []).map(n => n?.fileId)).filter((id): id is string => Boolean(id)),
  );
}
export function supplierArchiveFileIds(state: MistState): Set<string> {
  const ids = new Set<string>();
  for (const s of state.market?.suppliers || []) {
    for (const fid of s.fileIds || []) if (fid) ids.add(fid);
    for (const cert of s.certificates || []) for (const fid of cert.fileIds || []) if (fid) ids.add(fid);
  }
  for (const r of state.market?.relations || []) {
    const isSupplier = Boolean(r.supplierId) || r.category === 'Supplier';
    if (!isSupplier) continue;
    if (!r.customerId) {
      for (const fid of r.fileIds || []) if (fid) ids.add(fid);
      for (const sc of r.screenings || []) for (const fid of sc.fileIds || []) if (fid) ids.add(fid);
      continue;
    }
    const origin = r.supplierRelationSource;
    const src = origin?.relation;
    if (origin && src) {
      const custFiles = new Set(origin.customerFileIds || []);
      const custScreenings = new Set(origin.customerScreeningIds || []);
      for (const fid of src.fileIds || []) if (fid && !custFiles.has(fid)) ids.add(fid);
      for (const sc of src.screenings || []) {
        if (custScreenings.has(sc.id)) continue;
        for (const fid of sc.fileIds || []) if (fid && !custFiles.has(fid)) ids.add(fid);
      }
    }
  }
  return ids;
}
export function customerArchiveFileIds(state: MistState): Set<string> {
  const ids = new Set<string>();
  for (const r of state.market?.relations || []) {
    const isCustomer = Boolean(r.customerId) || r.category === 'Customer';
    if (!isCustomer) continue;
    if (!r.supplierId) {
      for (const fid of r.fileIds || []) if (fid) ids.add(fid);
      for (const sc of r.screenings || []) for (const fid of sc.fileIds || []) if (fid) ids.add(fid);
      continue;
    }
    const origin = r.supplierRelationSource;
    if (origin) {
      for (const fid of origin.customerFileIds || []) if (fid) ids.add(fid);
      const custScreenings = new Set(origin.customerScreeningIds || []);
      const origSupFiles = new Set(origin.relation?.fileIds || []);
      const origSupScreenings = new Set((origin.relation?.screenings || []).map(sc => sc.id));
      for (const fid of r.fileIds || []) {
        if (fid && !origSupFiles.has(fid)) ids.add(fid);
      }
      for (const sc of r.screenings || []) {
        if (!custScreenings.has(sc.id) && origSupScreenings.has(sc.id)) continue;
        for (const fid of sc.fileIds || []) if (fid && !origSupFiles.has(fid)) ids.add(fid);
      }
      for (const sc of origin.relation?.screenings || []) {
        if (!custScreenings.has(sc.id)) continue;
        for (const fid of sc.fileIds || []) if (fid) ids.add(fid);
      }
    }
  }
  for (const lead of state.market?.leads || []) {
    if (!lead?.customerId) continue;
    for (const fid of lead.fileIds || []) if (fid) ids.add(fid);
  }
  return ids;
}
export function claimSupplierFileIds(state: MistState): Set<string> {
  const nonSupplierClaimFiles = new Set<string>();
  for (const claim of state.platform?.claims || []) {
    for (const fid of claim.fileIds || []) if (fid) nonSupplierClaimFiles.add(fid);
    for (const disp of claim.dispositions || []) {
      for (const fid of disp.fileIds || []) if (fid) nonSupplierClaimFiles.add(fid);
    }
  }
  for (const g of state.platform?.claimGoods || []) {
    for (const ev of g.events || []) {
      for (const fid of ev.fileIds || []) if (fid) nonSupplierClaimFiles.add(fid);
    }
  }
  const ids = new Set<string>();
  const addSupFile = (fid: unknown) => {
    if (typeof fid === 'string' && fid && !nonSupplierClaimFiles.has(fid)) ids.add(fid);
  };
  for (const claim of state.platform?.claims || []) {
    for (const notice of claim.coordination?.notices || []) {
      for (const fid of ((notice as { fileIds?: string[] }).fileIds || [])) addSupFile(fid);
    }
    for (const rec of claim.coordination?.recoveries || []) {
      for (const fid of ((rec as { fileIds?: string[] }).fileIds || [])) addSupFile(fid);
      for (const st of rec.settlements || []) {
        for (const fid of ((st as { fileIds?: string[] }).fileIds || [])) addSupFile(fid);
      }
    }
  }
  for (const g of state.platform?.claimGoods || []) {
    for (const d of g.repairDispatches || []) {
      for (const fid of d.fileIds || []) addSupFile(fid);
      for (const fid of d.returned?.fileIds || []) addSupFile(fid);
    }
    for (const r of g.repairs || []) {
      for (const fid of r.fileIds || []) addSupFile(fid);
    }
  }
  return ids;
}
export function supplierBankPaymentFileIds(state: MistState): Set<string> {
  return new Set(
    (state.payables?.payments || []).flatMap(p => p.fileIds || []).filter(Boolean),
  );
}
export function paymentRequestFileIds(state: MistState): Set<string> {
  return new Set(
    (state.payables?.requests || []).flatMap(r => r.fileIds || []).filter(Boolean),
  );
}
export function supplierSettlementFileIds(state: MistState): Set<string> {
  return new Set(
    (state.payables?.settlements || []).flatMap(s => [
      ...(s.fileIds || []),
      ...(s.confirmation?.deductionFileIds || []),
    ]).filter(Boolean),
  );
}
export function supplierBillFileIds(state: MistState): Set<string> {
  return new Set(
    (state.payables?.bills || []).flatMap(b => [
      ...(b.fileIds || []),
      ...(b.invoiceTypeHistory || []).flatMap(entry => entry.fileIds || []),
    ]).filter(Boolean),
  );
}
const ARCHIVE_BANK_PARA_RE = /(?:收款账户|收款银行|银行账号|开户行|账号\s*\/\s*Account|Account\s*No\.?|SWIFT\s*\/\s*BIC|SWIFT|IBAN|Bank\s*Account|Beneficiary|Remit\s*to)/i;

/** 含本公司明文收款账号或 SWIFT 的归档 PDF（客户对账单、贷项通知、带收款账户段落的 PI/SC/CI）：仅对 Agent 拒绝原件与同内容复传去重。 */
export function companyBankArchivePdfFileIds(state: MistState): Set<string> {
  const ids = new Set<string>();
  const companyNos = new Set<string>();
  const companySwifts = new Set<string>();
  for (const acc of state.bankAccounts || []) {
    const no = acc?.accountNo?.trim();
    if (no && no.length >= 6) companyNos.add(no);
  }
  const profile = state.settings?.companyProfile;
  if (profile?.bankAccount?.trim() && profile.bankAccount.trim().length >= 6) companyNos.add(profile.bankAccount.trim());
  if (profile?.swift?.trim() && profile.swift.trim().length >= 6) companySwifts.add(profile.swift.trim());

  const hasBankInParagraphs = (paragraphs?: Array<{ title?: unknown; text?: string }>) => {
    if (!paragraphs?.length) return false;
    for (const para of paragraphs) {
      const txt = typeof para?.text === 'string' ? para.text : '';
      const titleStr = typeof para?.title === 'string'
        ? para.title
        : para?.title && typeof para.title === 'object'
          ? `${(para.title as { zh?: string; en?: string }).zh || ''} ${(para.title as { zh?: string; en?: string }).en || ''}`
          : '';
      const sample = `${titleStr}\n${txt}`;
      if (ARCHIVE_BANK_PARA_RE.test(sample)) return true;
      for (const no of companyNos) if (txt.includes(no)) return true;
      for (const sw of companySwifts) if (txt.includes(sw)) return true;
    }
    return false;
  };

  for (const st of state.customerStatements || []) {
    if (st?.fileId && st.snapshot?.sections?.some(sec => sec.remit?.length)) {
      ids.add(st.fileId);
    }
  }
  for (const c of state.platform?.credits || []) {
    for (const v of c?.printVersions || []) {
      if (v?.fileId && (v.snapshot?.issuer?.bankAccount || v.snapshot?.issuer?.swift)) {
        ids.add(v.fileId);
      }
    }
  }
  const ordersWithDocs = state.orders as Array<(typeof state.orders)[number] & { documents?: Array<{ fileId?: string; snapshot?: { paragraphs?: Array<{ title?: unknown; text?: string }> } }> }> | undefined;
  for (const o of ordersWithDocs || []) {
    for (const doc of o?.documents || []) {
      if (doc?.fileId && hasBankInParagraphs(doc.snapshot?.paragraphs)) ids.add(doc.fileId);
    }
  }
  for (const d of state.fulfillment?.documents || []) {
    for (const g of d?.generated || []) {
      if (g?.fileId && hasBankInParagraphs(g.snapshot?.paragraphs)) ids.add(g.fileId);
    }
  }
  return ids;
}

export function creditDocumentFileIds(state: MistState): Set<string> {
  const ids = new Set<string>();
  for (const c of state.platform?.credits || []) {
    for (const v of c?.printVersions || []) {
      if (v?.fileId) ids.add(v.fileId);
    }
  }
  return ids;
}

export function customerStatementFileIds(state: MistState): Set<string> {
  const ids = new Set<string>();
  for (const st of state.customerStatements || []) {
    if (st?.fileId) ids.add(st.fileId);
  }
  return ids;
}

export function letterOfCreditFileIds(state: MistState): Set<string> {
  const ids = new Set<string>();
  for (const lc of state.letterOfCredits || []) {
    for (const fileId of lc?.fileIds || []) {
      if (fileId) ids.add(fileId);
    }
  }
  return ids;
}

/**
 * 含客户身份/地址/款号/报价条款的对客原始文件（需 `relations:read` 方可下载）：
 * - 绑定具体目标客户（`lb.customerId` 非空）的画册 PDF 与画册附件（无目标客户的通用画册豁免）
 * - 非内部订单（`governance.contract.kind !== 'internal'`）的 PI / SC 归档 PDF
 * - 非内部订单相关的出运单据生成 PDF（CI / PL / SI / SA / BC / DFT / CD 等）
 */
export function customerGeneratedDocumentFileIds(state: MistState): Set<string> {
  const ids = new Set<string>();
  for (const lb of state.market?.lookbooks || []) {
    if (!lb?.customerId) continue;
    for (const fid of lb.fileIds || []) if (fid) ids.add(fid);
    for (const doc of lb.documents || []) if (doc?.fileId) ids.add(doc.fileId);
  }
  for (const q of state.market?.quotations || []) {
    for (const doc of (q as { documents?: Array<{ fileId?: string }> })?.documents || []) {
      if (doc?.fileId) ids.add(doc.fileId);
    }
  }
  const internalOrderIds = new Set<string>();
  const ordersWithDocs = state.orders as Array<(typeof state.orders)[number] & { documents?: Array<{ fileId?: string }> }> | undefined;
  for (const o of ordersWithDocs || []) {
    if (!o) continue;
    if (o.governance?.contract?.kind === 'internal') {
      internalOrderIds.add(o.id);
      continue;
    }
    for (const doc of o.documents || []) {
      if (doc?.fileId) ids.add(doc.fileId);
    }
  }
  const internalShipmentIds = new Set<string>();
  for (const sh of state.fulfillment?.shipments || []) {
    if (!sh) continue;
    if (sh.lines?.length && sh.lines.every(l => l?.orderId && internalOrderIds.has(l.orderId))) {
      internalShipmentIds.add(sh.id);
    }
  }
  for (const d of state.fulfillment?.documents || []) {
    if (!d) continue;
    const isInternalDoc = (d.orderId && internalOrderIds.has(d.orderId) && (!d.shipmentId || internalShipmentIds.has(d.shipmentId)))
      || (!d.orderId && d.shipmentId && internalShipmentIds.has(d.shipmentId));
    if (isInternalDoc) continue;
    for (const fid of d.fileIds || []) {
      if (fid) ids.add(fid);
    }
    for (const g of d.generated || []) {
      if (g?.fileId) ids.add(g.fileId);
    }
  }
  return ids;
}

/**
 * 含客户收货人签收/提单/贷项复核原件的非内部客户单证附件（需 `relations:read` 方可下载）：
 * - 非内部出运 `shipment.fileIds`、`delivered.fileIds`、`reversedDeliveries[].fileIds`
 * - 非内部贷项通知单 `credits[].sourceVersions[].lines[].reviewFileIds`、`printVersions[].snapshot.sourceLines[].reviewFileIds`
 * 注：订单/售后工单上的 `order.fileIds` / `confirmationFileIds` / `claim.fileIds` / `claimGoods` 由各自模块权限与 `fileText` 脱敏保护，
 * 避免阻断无 `relations:read` 的跟单/质检/审批人履行本岗职责或误伤与产品共享的附件。
 */
export function customerOperationalAttachmentFileIds(state: MistState): Set<string> {
  const ids = new Set<string>();
  const internalOrderIds = new Set<string>();
  for (const o of state.orders || []) {
    if (o?.governance?.contract?.kind === 'internal') internalOrderIds.add(o.id);
  }
  for (const sh of state.fulfillment?.shipments || []) {
    if (!sh) continue;
    if (sh.lines?.length && sh.lines.every(l => l?.orderId && internalOrderIds.has(l.orderId))) continue;
    for (const fid of sh.fileIds || []) if (fid) ids.add(fid);
    for (const fid of sh.delivered?.fileIds || []) if (fid) ids.add(fid);
    for (const rev of sh.reversedDeliveries || []) {
      for (const fid of rev?.fileIds || []) if (fid) ids.add(fid);
    }
  }
  for (const cr of state.platform?.credits || []) {
    if (!cr) continue;
    const svs = (cr as { sourceVersions?: Array<{ orderId?: string; lines?: Array<{ reviewFileIds?: string[] }> }> }).sourceVersions || [];
    if (svs.length && svs.every(sv => sv?.orderId && internalOrderIds.has(sv.orderId))) continue;
    for (const sv of svs) {
      for (const ln of sv?.lines || []) {
        for (const fid of ln?.reviewFileIds || []) if (fid) ids.add(fid);
      }
    }
    for (const pv of (cr as { printVersions?: Array<{ snapshot?: { sourceLines?: Array<{ reviewFileIds?: string[] }> } }> }).printVersions || []) {
      for (const ln of pv?.snapshot?.sourceLines || []) {
        for (const fid of ln?.reviewFileIds || []) if (fid) ids.add(fid);
      }
    }
  }
  return ids;
}

export function sensitiveOriginalFileIds(state: MistState): Set<string> {
  return new Set([
    ...taxOriginalFileIds(state),
    ...supplierBankPaymentFileIds(state),
    ...paymentRequestFileIds(state),
    ...supplierSettlementFileIds(state),
    ...supplierBillFileIds(state),
    ...procurementDocumentFileIds(state),
    ...productSourceTermFileIds(state),
    ...quotationCostFileIds(state),
    ...garmentTrimNoticeFileIds(state),
    ...garmentTrimTaskAttachmentFileIds(state),
    ...developmentNoticeFileIds(state),
    ...supplierArchiveFileIds(state),
    ...customerArchiveFileIds(state),
    ...customerGeneratedDocumentFileIds(state),
    ...customerOperationalAttachmentFileIds(state),
    ...claimSupplierFileIds(state),
    ...companyBankArchivePdfFileIds(state),
    ...creditDocumentFileIds(state),
    ...customerStatementFileIds(state),
    ...letterOfCreditFileIds(state),
    ...sharedMailAllSensitiveAttachmentFileIds(state),
    ...(state.seals || []).flatMap(seal => seal.fileId ? [seal.fileId] : []),
    ...(state.decisionSignatures || []).flatMap(sig => sig.fileId ? [sig.fileId] : []),
  ]);
}
export function fileMaintainer(actor: TokenPayload, ownerId?: string): boolean {
  return hasScope(actor, COMPANY_MAINTAIN_SCOPE as PermissionScope) || !!ownerId && ownerId === actor.userId;
}

function isAgentPrincipalToken(actor: TokenPayload | null | undefined): boolean {
  if (!actor) return false;
  const a = actor as {
    actorKind?: unknown;
    agentSessionId?: unknown;
    agentLease?: unknown;
    agentServiceLease?: unknown;
    agentTaskLease?: unknown;
  };
  return Boolean(a.actorKind === 'agent' || a.agentSessionId || a.agentLease || a.agentServiceLease || a.agentTaskLease);
}

function sharedMailSensitiveAttachmentFileIds(state: MistState, actor: TokenPayload): Set<string> {
  const denied = new Set<string>();
  const email = state.email;
  if (!email || (!email.messages?.length && !email.drafts?.length && !email.sends?.length)) return denied;
  const isAgent = isAgentPrincipalToken(actor);
  const missingTax = !hasScope(actor, 'sensitive:tax_base');
  const missingProc = !(hasScope(actor, 'suppliers:read') && (hasScope(actor, 'procurement:write') || hasScope(actor, 'reports:admin')));
  const missingCost = !(hasScope(actor, 'pricing:read') || hasScope(actor, 'reports:admin') || hasScope(actor, 'quotations:approve') || hasScope(actor, 'sensitive:cost'));
  const missingFabricCost = !(hasScope(actor, 'sensitive:cost') || hasScope(actor, 'pricing:admin'));
  const missingProfit = !hasScope(actor, 'sensitive:profit');
  const missingBank = !(hasScope(actor, 'invoices:write') || hasScope(actor, 'vouchers:read') || hasScope(actor, 'vouchers:write')) || isAgent;
  if (!missingTax && !missingProc && !missingCost && !missingFabricCost && !missingProfit && !missingBank) return denied;

  const personalAccountIds = new Set(
    (email.accounts || [])
      .filter(a => !isAgent && a.kind === 'personal' && Boolean(a.ownerId) && a.ownerId === actor.userId)
      .map(a => a.id),
  );
  const isSharedOrOrphanAccount = (accountId?: string) => isAgent || !accountId || !personalAccountIds.has(accountId);
  const fileNameById = new Map((state.files || []).map(f => [f.id, f.name || '']));
  const isBlocked = (sample: string) =>
    ((missingCost || missingProfit) && SHARED_MAIL_COST_FILE_RE.test(sample))
    || (missingFabricCost && SHARED_MAIL_FABRIC_COST_FILE_RE.test(sample))
    || (missingProc && SHARED_MAIL_PROC_FILE_RE.test(sample))
    || (missingBank && SHARED_MAIL_BANK_FILE_RE.test(sample))
    || (missingTax && SHARED_MAIL_TAX_FILE_RE.test(sample));

  for (const msg of email.messages || []) {
    if (!isSharedOrOrphanAccount(msg.accountId) || !msg.attachments?.length) continue;
    const msgText = [
      msg.subject || '',
      msg.body || '',
      (msg as any).analysis?.summary || '',
      ...(Array.isArray((msg as any).analysis?.fields) ? (msg as any).analysis.fields.flatMap((f: any) => [f?.value || '', f?.quote || '']) : []),
      ...(Array.isArray((msg as any).analysis?.warnings) ? (msg as any).analysis.warnings : []),
      (msg as any).extractionReview?.note || '',
      ...(Array.isArray((msg as any).extractionReview?.fields) ? (msg as any).extractionReview.fields.flatMap((f: any) => [f?.value || '', f?.quote || '']) : []),
      ...(Array.isArray((msg as any).extracted) ? (msg as any).extracted.map((f: any) => f?.value || '') : []),
    ].filter(Boolean).join('\n');
    for (const att of msg.attachments) {
      if (att?.fileId && isBlocked(`${att.name || ''}\n${msgText}`)) denied.add(att.fileId);
    }
  }
  for (const draft of email.drafts || []) {
    if (!isSharedOrOrphanAccount(draft.accountId) || !draft.fileIds?.length) continue;
    const draftText = `${draft.subject || ''}\n${draft.body || ''}`;
    for (const fileId of draft.fileIds) {
      if (fileId && isBlocked(`${fileNameById.get(fileId) || ''}\n${draftText}`)) denied.add(fileId);
    }
  }
  for (const send of email.sends || []) {
    if (!isSharedOrOrphanAccount(send.accountId) || !send.fileIds?.length) continue;
    const sendText = [
      send.subject || '',
      send.body || '',
      ...(Array.isArray((send as any).attempts) ? (send as any).attempts.map((a: any) => a?.message || '') : []),
      ...(Array.isArray((send as any).recipients) ? (send as any).recipients.map((r: any) => r?.reply || '') : []),
    ].filter(Boolean).join('\n');
    for (const fileId of send.fileIds) {
      if (fileId && isBlocked(`${fileNameById.get(fileId) || ''}\n${sendText}`)) denied.add(fileId);
    }
  }
  return denied;
}

function deniedOriginals(state: MistState, actor: TokenPayload, ownerId: string | undefined, review: boolean, upload = false, context?: FilePrivacyContext): Set<string> {
  const denied = hasScope(actor, 'sensitive:tax_base') ? new Set<string>() : taxOriginalFileIds(state);
  const agent = isAgentPrincipalToken(actor);
  const canReadBank = hasScope(actor, 'invoices:write') || hasScope(actor, 'vouchers:read') || hasScope(actor, 'vouchers:write');
  const canProcurementPrice = hasScope(actor, 'procurement:write') || hasScope(actor, 'reports:admin');
  if (!canReadBank || agent) {
    for (const fileId of supplierBankPaymentFileIds(state)) denied.add(fileId);
  }
  if (agent) {
    for (const fileId of companyBankArchivePdfFileIds(state)) denied.add(fileId);
  }
  const canReadCreditDocs = !agent && hasScope(actor, 'aftersales:read') && hasScope(actor, 'relations:read');
  if (!canReadCreditDocs) {
    for (const fileId of creditDocumentFileIds(state)) denied.add(fileId);
  }
  const canReadCustomerStatements = !agent && hasScope(actor, 'invoices:read') && hasScope(actor, 'relations:read');
  if (!canReadCustomerStatements) {
    for (const fileId of customerStatementFileIds(state)) denied.add(fileId);
  }
  const canReadLetterOfCreditFiles = !agent && hasScope(actor, 'customs:read') && hasScope(actor, 'relations:read');
  if (!canReadLetterOfCreditFiles) {
    for (const fileId of letterOfCreditFileIds(state)) denied.add(fileId);
  }
  const canReadPaymentRequestFiles = !agent && (
    canReadBank
    || hasScope(actor, 'finance:payment_request:create' as PermissionScope)
    || hasScope(actor, 'finance:payment_request:approve' as PermissionScope)
  );
  if (!canReadPaymentRequestFiles) {
    for (const fileId of paymentRequestFileIds(state)) denied.add(fileId);
  }
  if (agent || (!canProcurementPrice && !canReadBank && !hasScope(actor, 'invoices:reconcile'))) {
    for (const fileId of supplierSettlementFileIds(state)) denied.add(fileId);
  }
  const billFiles = supplierBillFileIds(state);
  if (billFiles.size > 0) {
    if (agent) {
      for (const fileId of billFiles) denied.add(fileId);
    } else if (!canProcurementPrice && !canReadBank && !hasScope(actor, 'invoices:reconcile') && !hasScope(actor, 'sensitive:tax_base')) {
      const canSeePayablesSection = hasScope(actor, 'invoices:read');
      const fileById = new Map((state.files || []).map(f => [f.id, f]));
      for (const fileId of billFiles) {
        if (canSeePayablesSection || Boolean(context?.digests.get(fileId) || storedDigest(fileById.get(fileId)) || context?.unavailable.has(fileId))) denied.add(fileId);
      }
    }
  }
  if (!canProcurementPrice || !hasScope(actor, 'suppliers:read')) {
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
  if (!hasScope(actor, 'suppliers:read')) {
    for (const fileId of garmentTrimNoticeFileIds(state)) denied.add(fileId);
    for (const fileId of garmentTrimTaskAttachmentFileIds(state)) denied.add(fileId);
    for (const fileId of developmentNoticeFileIds(state)) denied.add(fileId);
    for (const fileId of supplierArchiveFileIds(state)) denied.add(fileId);
    for (const fileId of claimSupplierFileIds(state)) denied.add(fileId);
  }
  if (!hasScope(actor, 'relations:read')) {
    for (const fileId of customerArchiveFileIds(state)) denied.add(fileId);
    for (const fileId of customerGeneratedDocumentFileIds(state)) denied.add(fileId);
    if (!review) {
      for (const fileId of customerOperationalAttachmentFileIds(state)) denied.add(fileId);
    }
  }
  for (const fileId of sharedMailSensitiveAttachmentFileIds(state, actor)) denied.add(fileId);
  const maintainer = fileMaintainer(actor, ownerId);
  for (const seal of state.seals || []) if (seal.fileId && (review || !sealImageAllowed(seal, actor.userId, maintainer, agent))) denied.add(seal.fileId);
  for (const sig of state.decisionSignatures || []) {
    if (!sig.fileId) continue;
    if (agent || (upload && !maintainer && sig.actorId !== actor.userId)) denied.add(sig.fileId);
  }
  return denied;
}

/** Content identity propagates an existing sensitivity rule, not ordinary business visibility. */
function contentRules(state: MistState, actor: TokenPayload, ownerId?: string, context?: FilePrivacyContext, review = false, upload = false) {
  const current = context?.current || state;
  const denied = new Set([...deniedOriginals(state, actor, ownerId, review, upload, context), ...deniedOriginals(current, actor, ownerId, review, upload, context)]);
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
/** Review-task attachment filter safe on both raw and already-projected states (never lets an already-stripped orphan ID wipe unrelated visible attachments). */
export function restrictedReviewFileIds(state: MistState, actor: TokenPayload, ownerId?: string, context?: FilePrivacyContext): Set<string> {
  const current = context?.current || state;
  const denied = new Set([...deniedOriginals(state, actor, ownerId, true, false, context), ...deniedOriginals(current, actor, ownerId, true, false, context)]);
  if (!denied.size) return denied;
  const metadata = new Map([...(state.files || []), ...(current.files || [])].map(file => [file.id, file]));
  const hashes = new Set<string>(), sizes = new Set<number>();
  for (const id of denied) {
    const file = metadata.get(id), hash = context?.digests.get(id) || storedDigest(file);
    if (hash) hashes.add(hash);
    else if (file && file.size > 0) sizes.add(file.size);
  }
  if (!hashes.size && !sizes.size) return denied;
  const knownSizes = new Set([...denied].flatMap(id => (metadata.get(id)?.size || 0) > 0 ? [metadata.get(id)!.size] : []));
  for (const file of state.files || []) {
    const hash = context?.digests.get(file.id) || storedDigest(file);
    if (sizes.has(file.size) || (hash ? hashes.has(hash) : knownSizes.has(file.size))) denied.add(file.id);
  }
  return denied;
}
export function restrictedUploadContent(state: MistState, actor: TokenPayload, ownerId: string | undefined, context: FilePrivacyContext, digest: string, size: number): boolean {
  return contentRules(state, actor, ownerId, context, false, true).restricted(digest, size);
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
