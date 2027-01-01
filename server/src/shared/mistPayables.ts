import { addToMap, mapNumber } from './numericMap';
import {notifyMist,notificationOwners} from './mistNotifications';
import { isCalendarDay, nextDayCode, nextMonthCode, shiftCalendarDay } from './mistBusinessClock';
import {recoveryOtherFulfilledMinor, type ClaimRecoverySettlement} from './mistClaimRecoveryReceipts';
import { openQcChargebacks, receiptReturnedQuantity } from './mistWorkspacePure';
import { openReturnCharges } from './mistReturnCharges';
import { fabricStageBalance } from './mistFabricStage';
import { hasMaterialAtFactory, materialDeliveryRows } from './mistInternalFabricRead';
/**
 * 供应商票据与应付（公司端财务首轮）。
 * 业务口径：供应商开出增值税发票后，财务登记票据并形成应付；付款是另一件事实，
 * 一笔付款可以分到同一供应商、同币种的多张票据，没分完的钱留作“未分配”，不自动配。
 * 采购合同金额不是应付余额；应付余额 = 票据金额 − 已分配付款，不能手改。
 *
 * 预付款与付款申请（2026-10-15 用户确认 / 授权专业判断）：
 * - 合同付款计划由财务按合同条款登记（本批只接预付款计划），计划不是应付，也不与结算相加；
 * - 所有付款（含预付）先由业务员或财务提交付款申请，经主管审批后，财务按已批准申请登记实付；
 * - 预付款挂在合同上，等待结算确认后抵扣，不能分配到票据；
 * - 付款或分配登记错误由财务直接冲回并写原因：原记录保留，另记反向记录，不删除不改写。
 *
 * 结算与抵扣（决策总账 8.4.1 采用口径）：
 * - 业务员依据实际收货记录提交结算（拒收数量不计入），财务复核确认后才成为已确认结算；
 * - 预付抵扣建议额 = 合同已付预付 × 本次结算数量 ÷ 合同数量；最后一次结算抵扣剩余全部预付；
 *   财务可调整，但须写原因。争议和未确认扣款单列，不自动抵减；
 * - 发票到后关联已确认结算，结算里的预付抵扣按票额比例计入该票，不形成第二笔应付；
 * - 进度款 / 尾款计划只记录合同付款安排，不直接付款；付款仍按票据申请。
 *
 * 应付收尾（2026-10-15 专业判断，记入决策总账 8.4.1）：
 * - 发票先于结算到达：票据可先登记为“待关联结算”，不形成可付应付、不能申请付款；结算确认后再关联；
 * - 售后索赔中工厂同意“从货款中扣”的金额，由财务按票据登记扣款（DD-），减少该票未付；扣满即落实追偿；
 * - 短交最终结算后剩余的预付，由财务登记供应商退款或转到同一供应商的其他合同（PM-），可冲回。
 */
import { MIST_FINANCE_SCOPES } from './mistFinancePermissions';
import { resolveEffectiveReviewers, reviewDecision, type MistReviewTask } from './mistReview';
import { MistCommandError, MAX_MONEY_MINOR_BIG, isRecord, mistMoneyMinor, purchaseLineAmountMinor, assertAccountUsable, assertFxSoldAccountNonNegative, safeSumMinor } from './mistWorkspacePure';
import type { MistState, MistContext, MistPayment } from './mistWorkspace';
import { mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { relationHoldReason, supplierRelationArchivedReason } from './mistRelationHold';
import { supplierUnavailableReason } from './mistSupplierStatus';

function assertPrepaymentSupplierAvailable(root: MistState, supplierId: string, now: string, supplierName?: string): void {
  const trimmedId = (supplierId || '').trim();
  const trimmedName = (supplierName || '').trim().toLowerCase();
  if (!trimmedId && !trimmedName) return;
  const matchedSupplier = trimmedId
    ? (root.market?.suppliers || []).find(item => item.id === trimmedId)
    : (root.market?.suppliers || []).find(item => (item.name || '').trim().toLowerCase() === trimmedName);
  const resolvedId = trimmedId || matchedSupplier?.id || '';
  if (matchedSupplier) {
    const unavailable = supplierUnavailableReason(matchedSupplier, platformBusinessDate(now));
    if (unavailable) fail(unavailable, 'PRECONDITION');
  }
  if (resolvedId) {
    const archived = supplierRelationArchivedReason(root, resolvedId);
    if (archived) fail(archived, 'PRECONDITION');
    const held = relationHoldReason(root, { supplierId: resolvedId });
    if (held) fail(held, 'PRECONDITION');
  } else if (trimmedName) {
    const rel = (root.market?.relations || []).find(r => (r.supplierId || r.category === 'Supplier') && ((r.name || '').trim().toLowerCase() === trimmedName || (r.aliases || []).some(a => (a || '').trim().toLowerCase() === trimmedName)));
    if (rel?.status === 'archived') fail('该供应商关系已归档，请先恢复后再操作', 'PRECONDITION');
    if (rel?.hold) fail(`该供应商往来已冻结（${rel.hold.reason || '暂停新业务'}）`, 'PRECONDITION');
  }
}

/** awaitingSettlement：发票先于结算到达，暂挂待关联已确认结算；暂挂期间不形成可付应付。 */
export type SupplierBillLine = { purchaseId: string; purchaseCode: string; kind: 'material' | 'finished' | 'processing'; amount: number; settlementId?: string; settlementCode?: string; awaitingSettlement?: boolean; linkedAt?: string; linkedBy?: string };
export type SupplierInvoiceType = 'vat-special'|'vat-general'|'commercial'|'other';
export const SUPPLIER_INVOICE_TYPES:Record<SupplierInvoiceType,string>={'vat-special':'增值税专用发票','vat-general':'增值税普通发票',commercial:'商业发票',other:'其他票据'};
export type SupplierBill = {
  invoiceType?:SupplierInvoiceType;
  invoiceTypeHistory?:Array<{previousType?:SupplierInvoiceType;invoiceType:SupplierInvoiceType;fileIds:string[];reason:string;at:string;actor:string;actorId?:string}>;
  id: string; code: string; supplierId: string; supplier: string; invoiceNo: string; invoiceDate: string;
  currency: string; amount: number; taxAmount: number; taxRate: string; lines: SupplierBillLine[];
  terms: string[]; due: string; dueBasis: string; fileIds: string[]; note: string;
  state: 'open' | 'void'; registeredAt: string; registeredBy: string; voided?: { at: string; actor: string; reason: string };
  /** 期初未结应付：系统启用前已收票、仍未付清的供应商票据（无来源合同，amount 为启用时未付余额）。 */
  opening?: { originalAmount: number };
  /** 由费用台账转入（货代、报关等费用）；无来源合同。 */
  expenseId?: string;
  /** 仅读投影：当前账号没有 sensitive:tax_base，税额已隐藏（taxAmount 为 0）。 */
  taxMasked?: boolean;
};
export type SupplierPayment = {
  id: string; paymentId: string; code: string; supplierId: string; supplier: string; date: string;
  amount: number; currency: string; reference: string; fileIds: string[]; note: string; createdAt: string; actor: string; actorId?: string;
  /** 新付款都来自已批准的付款申请；旧记录没有此字段。 */
  requestId?: string; purpose?: 'prepayment' | 'bill' | 'settlement'; purchaseId?: string; planId?: string;
  /** 按结算不等票付款时的来源结算。 */ settlementId?: string;
  /** 系统上线前已付、无付款申请的历史补登；不走审批，留操作人。 */ backfill?: boolean;
  /** 旧付款（审批规则前登记、无申请）事后对应到付款计划。 */ planLinked?: { at: string; actor: string; actorId?: string; note: string };
};
export type SupplierPaymentAllocation = { id: string; supplierPaymentId: string; billId: string; amount: number; currency: string; at: string; actor: string };
/** 合同预付款计划：财务按合同条款登记触发条件，不是应付，也不代表到期。 */
export type PaymentPlanStage = 'prepayment' | 'progress' | 'final';
export type PrepaymentPlan = {
  /** 旧记录没有 stage，视为预付款。 */
  stage?: PaymentPlanStage;
  id: string; code: string; purchaseId: string; purchaseCode: string; supplierId: string; supplier: string; currency: string;
  amount: number; trigger: string; basis: string; due: string; note: string; state: 'active' | 'cancelled';
  registeredAt: string; registeredBy: string; cancelled?: { at: string; actor: string; reason: string };
};
export type PaymentPayee = { accountId: string; accountName: string; bankName: string; accountNo: string; swift?: string; addedAt: string };
/** 新增或变更不满 30 天的收款账户，审批与付款时提示按已知电话再次核实。 */
export const PAYEE_RECENT_DAYS = 30;
/** 付款账户（公司银行账户）：选填；选了须同币种、已开立、未销户，计入该账户余额。 */
function payingAccount(root: { bankAccounts?: MistState['bankAccounts']; receipts?: MistState['receipts']; payments?: MistState['payments']; fxRecords?: MistState['fxRecords'] }, accountId: unknown, currency: string, date: string, debitMinor?: number): { accountId?: string } {
  if (accountId === undefined || accountId === null || accountId === '') return {};
  const account = (root.bankAccounts || []).find(a => a.id === accountId) || fail('付款账户不存在', 'NOT_FOUND');
  assertAccountUsable(account, currency, date);
  if (debitMinor !== undefined && debitMinor > 0 && Array.isArray(root.receipts) && Array.isArray(root.payments)) {
    assertFxSoldAccountNonNegative({ receipts: root.receipts, payments: root.payments, fxRecords: root.fxRecords }, account, BigInt(debitMinor), date);
  }
  return { accountId: account.id };
}
export function supplierPayee(root: { market?: { suppliers?: Array<{ id: string; bankAccounts?: Array<{ id: string; state: string; currency: string; accountName: string; bankName: string; accountNo: string; swift?: string; addedAt: string }> }> } }, supplierId: string, currency: string): PaymentPayee | undefined {
  const a = root.market?.suppliers?.find(x => x.id === supplierId)?.bankAccounts?.find(x => x.state === 'active' && x.currency === currency);
  return a ? { accountId: a.id, accountName: a.accountName, bankName: a.bankName, accountNo: a.accountNo, ...(a.swift ? { swift: a.swift } : {}), addedAt: a.addedAt } : undefined;
}
export const payeeRecent = (payee: PaymentPayee, now: string) => Date.parse(now) - Date.parse(payee.addedAt) < PAYEE_RECENT_DAYS * 86400000;
export const payeeText = (payee: PaymentPayee | undefined, now: string) => payee
  ? `${payee.accountName} · ${payee.bankName} · ${payee.accountNo}${payee.swift ? ' · SWIFT ' + payee.swift : ''}${payeeRecent(payee, now) ? `（${PAYEE_RECENT_DAYS} 天内新增或变更，付款前请按已知电话核实）` : ''}`
  : '未登记收款账户，付款前须由财务登记并核实';
export type PaymentRequestLine = { billId: string; billCode: string; invoiceNo: string; amount: number };
/**
 * 付款审批分档（2026-11 用户定案）：申请金额折合人民币 ≤5 万元由 pay_lt5 档审批，>5 万元由 pay_gt5 档审批；
 * 收款供应商此前没有任何有效付款（首笔付款）时，不论金额再加 pay_new_supplier（总经理级）一级，两级都批准才放行。
 * 外币按申请日的记账汇率折算：取上月末财务登记的月末汇率（与期末调汇的记账汇率同源）；没有该汇率时拒绝，不猜汇率。
 * 每一级由服务端按申请人重建的审批人名单决定，审批人须当前同时持有付款申请审批权与该档权限；一次决定只签一级。
 */
export type PaymentApprovalLevel = 'pay_lt5' | 'pay_gt5' | 'pay_new_supplier';
export const PAYMENT_APPROVAL_SCOPES: Record<PaymentApprovalLevel, string> = { pay_lt5: 'vouchers:approve:pay_lt5', pay_gt5: 'vouchers:approve:pay_gt5', pay_new_supplier: 'vouchers:approve:pay_new_supplier' };
export const PAYMENT_APPROVAL_LABEL: Record<PaymentApprovalLevel, string> = { pay_lt5: '5 万元及以下档', pay_gt5: '5 万元以上档', pay_new_supplier: '首笔付款加签（总经理级）' };
/** 5 万元人民币（分）。 */
export const PAYMENT_TIER_LIMIT_CNY_MINOR = 5_000_000;
/** cumulativeCnyAmount：定档用的近 30 天同一供应商累计折人民币金额（含本次，防拆单）；分档累计规则前冻结的档位没有此字段。 */
export type PaymentTier = { cnyAmount: number; cumulativeCnyAmount?: number; rate: string; rateSource: string; firstPayment: boolean; levels: Array<{ level: PaymentApprovalLevel; reviewerIds: string[] }> };
/**
 * 服务端重建的付款审批上下文（context.ts）：paymentTierAlternateIds 是原路由让首笔付款两级落到同一人时，
 * 每档另外当前合格持有该档权限的其他成员；只在本次申请两级确实冲突时并入该级名单。
 */
export type PaymentTierAuthority = NonNullable<MistContext['authority']> & { paymentTierAlternateIds?: Partial<Record<PaymentApprovalLevel, string[]>>; settlementReviewerIds?: string[] };
/** 拆单防范：判定金额档时累计同一供应商近 30 天（按提交日，含本次）的待审批、已批准未付、已付申请。 */
export const PAYMENT_TIER_WINDOW_DAYS = 30;
export type PaymentLevelDecision = { level: PaymentApprovalLevel; actorId: string; actor: string; at: string; decision: 'approved' | 'rejected'; note: string };
export type PaymentRequest = {
  id: string; code: string; purpose: 'prepayment' | 'bill' | 'settlement'; supplierId: string; supplier: string; currency: string; amount: number;
  planId?: string; purchaseId?: string; purchaseCode?: string; settlementId?: string; settlementCode?: string; lines: PaymentRequestLine[];
  /** 提交时冻结的收款账户；付款登记时供应商当前账户须与此一致。 */
  payee?: PaymentPayee; reason: string; fileIds: string[];
  requesterId: string; requester: string; submittedAt: string; reviewerIds: string[]; snapshot: Array<{ label: string; value: string }>;
  /** 提交时按金额与是否首笔付款冻结的审批档位；旧申请没有此字段，审批时按当前规则补算。 */
  tier?: PaymentTier; approvals?: PaymentLevelDecision[];
  state: 'pending' | 'approved' | 'rejected' | 'paid' | 'cancelled';
  decision?: { actorId: string; actor: string; at: string; decision: 'approved' | 'rejected'; note: string };
  cancelled?: { at: string; actor: string; reason: string };
  /** 当前有效实付；冲回后清空，历史保留在 paymentHistory。 */
  supplierPaymentId?: string; paymentHistory: string[];
};
/** 结算争议 / 未确认扣款：单列记录，不自动抵减。 */
/** qcDispositionId: carried from a production QC chargeback (mistQcDisposition) rather than typed by hand. */
/** id: 结算内稳定的争议标识，财务复核按它逐笔决策（采纳扣款 / 不采纳并写理由）。 */
export type SettlementDispute = { id: string; description: string; amount: number; qcDispositionId?: string; quarantineRecoveryId?: string; returnId?: string; overLoss?: boolean };
/** 财务复核对每一笔已登记争议的明确决定；不采纳必须写理由，不允许无记录地全额确认。 */
export type SettlementDisputeDecision = { disputeId: string; decision: 'adopted' | 'declined'; reason: string };
/** 争议标识：提交时生成；本改动之前登记的结算没有该字段，按结算内序号补齐，读写两侧口径一致。 */
export const settlementDisputeId = (settlementId: string, index: number, row: Pick<SettlementDispute, 'id'>) => row.id || `${settlementId}-D${index + 1}`;
/** 供应商结算：业务员按实际收货提交，财务复核确认；确认时决定预付抵扣。 */
export type SupplierSettlement = {
  id: string; code: string; purchaseId: string; purchaseCode: string; supplierId: string; supplier: string; currency: string;
  unit: string; price: number; receiptIds: string[]; quantity: number; rejected: number; amount: number; final: boolean;
  disputes: SettlementDispute[]; note: string; fileIds: string[];
  state: 'pending' | 'confirmed' | 'returned' | 'cancelled' | 'reversed';
  submitterId: string; submittedBy: string; submittedAt: string;
  confirmation?: { actorId: string; actor: string; at: string; suggestedPrepayment: number; prepaymentApplied: number; adjustReason: string; note: string; deductionAmount?: number; deductionFileIds?: string[]; disputeDecisions?: SettlementDisputeDecision[] };
  returned?: { at: string; actor: string; reason: string }; cancelled?: { at: string; actor: string; reason: string }; reversed?: { at: string; actor: string; actorId?: string; reason: string };
};
/** 工厂索赔扣款：按售后追偿中工厂同意“从货款中扣”的金额，从指定票据的未付中扣减。冲回保留原记录。 */
export type SupplierDeduction = {
  id: string; code: string; supplierId: string; supplier: string; currency: string; amount: number;
  claimId: string; claimCode: string; recoveryId: string; billId: string; billCode: string; reference: string; note: string;
  at: string; actor: string; actorId?: string; reversed?: { at: string; actor: string; actorId?: string; reason: string };
};
/** 剩余预付处理：短交最终结算后剩余的预付，登记供应商退款或转到同一供应商的其他合同。冲回保留原记录。 */
export type PrepaymentMove = {
  id: string; code: string; kind: 'refund' | 'transfer'; purchaseId: string; purchaseCode: string; targetPurchaseId?: string; targetPurchaseCode?: string;
  supplierId: string; supplier: string; currency: string; amount: number; date: string; reference: string; reason: string; paymentId?: string;
  at: string; actor: string; actorId?: string; reversed?: { at: string; actor: string; actorId?: string; reason: string };
};
/** 反向记录：冲回付款或冲回分配，原记录保留。 */
export type PayableReversal = { id: string; kind: 'payment' | 'allocation'; targetId: string; parentId?: string; amount: number; currency: string; reason: string; at: string; actor: string };
export type PayablesState = { bills: SupplierBill[]; payments: SupplierPayment[]; allocations: SupplierPaymentAllocation[]; plans?: PrepaymentPlan[]; requests?: PaymentRequest[]; reversals?: PayableReversal[]; settlements?: SupplierSettlement[]; deductions?: SupplierDeduction[]; prepaymentMoves?: PrepaymentMove[] };
/** Minimal financial handoff; generated for an authorized reader, never persisted in the response state. */
export type FinancialDisposalView = {returnId:string;purchaseId:string;purchaseCode:string;supplier:string;quantity:number;unit:string;currency:string;referenceAmount:number;decision:'supplierReturn'|'scrap'|'recovery'|'noRecovery';decisionAmount?:number;disposalDecision?:'supplierReturn'|'scrap';recovery?:{id:string;actorId:string;actor:string;at:string;amount:number;currency:string;reason:string};disposalEvidence:string;report:string;receiptId?:string;settlementConfirmed?:boolean;disposedAt?:string;noRecovery?:{actor:string;evidence:string;actorId?:string;at?:string};review?:{id:string;actor:string;at:string;evidence:string}};
/** 批次级结算前提；投影携带服务端判定，财务无需获得仓库读取权限。 */
export function disposalReviewBlocker(state: MistState, record: {purchaseId:string;receiptId?:string;settlementConfirmed?:boolean}): string {
 const confirmed = record.settlementConfirmed ?? (!!record.receiptId && (state.payables?.settlements || []).some(row => row.purchaseId === record.purchaseId && row.state === 'confirmed' && row.receiptIds.includes(record.receiptId!)));
 return confirmed ? '' : '待结算确认';
}
export function financialDisposalViews(root:MistState, visiblePurchases:ReadonlySet<string>):FinancialDisposalView[] {
 const f=root.fulfillment;if(!f)return [];
 return (f.stockMovements||[]).flatMap(row=>{const d=row.quarantineDisposition,stock=(f.stock||[]).find(x=>x.id===row.stockId),p=stock&&(f.purchases||[]).find(x=>x.id===stock.purchaseId);
  if(!d||d.decision==='release'||!row.quarantinedQuantity||!p||!visiblePurchases.has(p.id))return [];
  const report=(f.qcReports||[]).find(r=>r.id===d.reportId),review=d.financeReviews?.slice().reverse().find(r=>!r.reversed);
  return [{returnId:row.id,purchaseId:p.id,purchaseCode:p.code,supplier:p.supplier,quantity:row.quarantinedQuantity,unit:stock!.unit,currency:p.currency,referenceAmount:purchaseLineAmountMinor(row.quarantinedQuantity,p.price)/100,decision:d.recoveryDecision?'recovery':d.noRecoveryDecision?'noRecovery':d.decision,decisionAmount:d.recoveryDecision?.amount ?? (d.noRecoveryDecision?0:undefined),disposalDecision:d.decision,...(d.recoveryDecision?{recovery:{...d.recoveryDecision}}:{}),disposalEvidence:d.evidence,report:report?.report||'',receiptId:stock!.receiptId,settlementConfirmed:!disposalReviewBlocker(root,{purchaseId:p.id,receiptId:stock!.receiptId}),disposedAt:d.at,...(d.noRecoveryDecision?{noRecovery:{actor:d.noRecoveryDecision.actor,evidence:d.noRecoveryDecision.evidence,actorId:d.noRecoveryDecision.actorId,at:d.noRecoveryDecision.at}}:{}),...(review?{review:{id:review.id,actor:review.actor,at:review.at,evidence:review.evidence}}:{})}];
 });
}
/** Pending/confirmed settlements reserve the decision; cancellation, return and reversal release it. */
export function openQuarantineRecoveries(root:MistState,purchaseId:string) {
 const carried=new Set((root.payables?.settlements||[]).filter(s=>s.state==='pending'||s.state==='confirmed').flatMap(s=>s.disputes.map(d=>d.quarantineRecoveryId)));
 const f=root.fulfillment,purchase=f.purchases.find(p=>p.id===purchaseId);
 return f.stockMovements.flatMap(row=>{
  const decision=row.quarantineDisposition?.recoveryDecision,stock=f.stock.find(s=>s.id===row.stockId);
  return decision&&stock?.purchaseId===purchaseId&&decision.currency===purchase?.currency&&!carried.has(decision.id)?[decision]:[];
 });
}
type AllocationInput = Array<{ billId: string; amount: number }>;
export type PayablesCommand =
  | { type:'payable.disposal.review'; payload:{returnId:string;evidence:string} }
  | { type:'payable.disposal.reverse'; payload:{returnId:string;reviewId:string;reason:string} }
  | { type: 'payable.bill.register'; payload: { invoiceType?:SupplierInvoiceType; supplierId: string; invoiceNo: string; invoiceDate: string; currency: string; amount: number; taxAmount: number; taxRate?: string; lines: Array<{ purchaseId: string; amount: number; settlementId?: string; awaitingSettlement?: boolean }>; due: string; dueBasis: string; fileIds?: string[]; note?: string } }
  | { type:'payable.bill.classify';payload:{id:string;invoiceType:SupplierInvoiceType;fileIds:string[];reason:string} }
  | { type: 'payable.bill.void'; payload: { id: string; reason: string } }
  | { type: 'payable.bill.link'; payload: { id: string; links: Array<{ purchaseId: string; settlementId: string }> } }
  | { type: 'payable.deduction.register'; payload: { recoveryId: string; billId: string; amount: number; reference: string; note?: string } }
  | { type: 'payable.deduction.reverse'; payload: { id: string; reason: string } }
  | { type: 'payable.prepayment.refund'; payload: { purchaseId: string; amount: number; date: string; reference: string; reason: string; accountId?: string } }
  | { type: 'payable.prepayment.transfer'; payload: { purchaseId: string; targetPurchaseId: string; amount: number; reason: string } }
  | { type: 'payable.prepayment.reverse'; payload: { id: string; reason: string } }
  | { type: 'payable.plan.register'; payload: { purchaseId: string; stage?: PaymentPlanStage; amount: number; trigger: string; basis: string; due?: string; note?: string } }
  | { type: 'payable.plan.cancel'; payload: { id: string; reason: string } }
  | { type: 'payable.request.submit'; payload: { purpose: 'prepayment'; planId: string; amount: number; reason: string; fileIds?: string[] } | { purpose: 'settlement'; settlementId: string; amount: number; reason: string; fileIds?: string[] } | { purpose: 'bill'; supplierId: string; currency: string; lines: Array<{ billId: string; amount: number }>; planId?: string; reason: string; fileIds?: string[] } }
  | { type: 'payable.request.decide'; payload: { id: string; decision: 'approved' | 'rejected'; note: string } }
  | { type: 'payable.request.cancel'; payload: { id: string; reason: string } }
  | { type: 'payable.payment.register'; payload: { requestId?: string; supplierId?: string; date: string; amount: number; currency?: string; reference: string; accountId?: string; fileIds?: string[]; note?: string; allocations?: AllocationInput } }
  | { type: 'payable.payment.backfill'; payload: { planId: string; date: string; amount: number; reference: string; accountId?: string; billId?: string; note?: string; fileIds?: string[] } }
  | { type: 'payable.payment.plan'; payload: { supplierPaymentId: string; planId: string | null; note?: string } }
  | { type: 'payable.purchase.cancel'; payload: { purchaseId: string; reason: string; prepayment?: 'refund' | 'transfer'; targetPurchaseId?: string } }
  | { type: 'payable.payment.allocate'; payload: { supplierPaymentId: string; allocations: AllocationInput } }
  | { type: 'payable.payment.reverse'; payload: { supplierPaymentId: string; reason: string } }
  | { type: 'payable.allocation.reverse'; payload: { allocationId: string; reason: string } }
  | { type: 'payable.settlement.submit'; payload: { purchaseId: string; receiptIds: string[]; final?: boolean; disputes?: Array<Pick<SettlementDispute, 'description' | 'amount'>>; note?: string; fileIds?: string[] } }
  | { type: 'payable.settlement.cancel'; payload: { id: string; reason: string } }
  | { type: 'payable.settlement.confirm'; payload: { id: string; prepaymentApplied: number; adjustReason?: string; note?: string; deductionAmount?: number; deductionFileIds?: string[]; disputeDecisions?: SettlementDisputeDecision[] } }
  | { type: 'payable.settlement.return'; payload: { id: string; reason: string } }
  | { type: 'payable.settlement.reverse'; payload: { id: string; reason: string } };
export const PAYABLE_COMMANDS = ['payable.disposal.review','payable.disposal.reverse','payable.bill.classify','payable.bill.register', 'payable.bill.void', 'payable.plan.register', 'payable.plan.cancel', 'payable.request.submit', 'payable.request.decide', 'payable.request.cancel', 'payable.payment.register', 'payable.payment.allocate', 'payable.payment.reverse', 'payable.allocation.reverse', 'payable.settlement.submit', 'payable.settlement.cancel', 'payable.settlement.confirm', 'payable.settlement.return', 'payable.settlement.reverse', 'payable.bill.link', 'payable.deduction.register', 'payable.deduction.reverse', 'payable.prepayment.refund', 'payable.prepayment.transfer', 'payable.prepayment.reverse', 'payable.payment.backfill', 'payable.payment.plan', 'payable.purchase.cancel'] as const;
/** 结算提交沿用合同经办权限（业务员）；复核确认、退回与冲回沿用核销权限（财务）。 */
export const SETTLEMENT_SCOPES = { submit: 'procurement:write', confirm: MIST_FINANCE_SCOPES.reconcile } as const;
/** 岗位矩阵已有：付款申请创建（业务员、财务）与审批（业务主管）。 */
export const PAYMENT_REQUEST_SCOPES = { create: 'finance:payment_request:create', approve: 'finance:payment_request:approve' } as const;

type Root = MistState & { payables?: PayablesState };
function fail(message: string, code = 'VALIDATION'): never { throw new MistCommandError(code, message); }
const text = (value: unknown, label: string, required = true, max = 2000) => {
  if (value === undefined || value === null || value === '') { if (required) fail(label + '未填写'); return ''; }
  if (typeof value !== 'string' || value.length > max) fail(label + '格式无效');
  const v = value.trim(); if (required && !v) fail(label + '未填写'); return v;
};
const day = (value: unknown, label: string) => { const v = text(value, label); if (!isCalendarDay(v)) fail(label + '格式无效'); return v; };
const minor = (value: unknown, label: string, allowZero = false) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(label + '必须是数字');
  let m: number; try { m = mistMoneyMinor(value); } catch { fail(label + '最多两位小数'); }
  if (m < 0 || (!allowZero && m === 0)) fail(label + (allowZero ? '不能为负数' : '必须大于零'));
  return m;
};
const major = (m: number) => m / 100;
const key = (v: string) => v.trim().toLocaleLowerCase();
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
function assertSafeMinorInt(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) fail(`${label}无效`, 'DATA_INVALID');
}
function toSafeMinor(value: bigint, label = '金额汇总'): number {
  if (value < BigInt(0) || value > MAX_SAFE_BIG) fail(`${label}超出安全整数范围`, 'DATA_INVALID');
  return Number(value);
}
function safeAddMinor(a: number, b: number, label = '金额汇总'): number {
  assertSafeMinorInt(a, label);
  assertSafeMinorInt(b, label);
  return toSafeMinor(BigInt(a) + BigInt(b), label);
}
const errMessage = (err: unknown) => err instanceof Error && err.message ? err.message : '数据异常，请核对原始单据';
function strictMinorOrZero(value: unknown, label: string): number {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${label}无效`, 'DATA_INVALID');
  try {
    return mistMoneyMinor(value);
  } catch {
    fail(`${label}无效`, 'DATA_INVALID');
  }
}

export const createPayablesState = (_context?: MistContext, _root?: unknown): PayablesState => ({ bills: [], payments: [], allocations: [], plans: [], requests: [], reversals: [], settlements: [], deductions: [], prepaymentMoves: [] });
export function payablesCommandPermission(command: PayablesCommand) {
  if (command.type === 'payable.disposal.review' || command.type === 'payable.disposal.reverse') return MIST_FINANCE_SCOPES.reconcile;
  if (command.type === 'payable.bill.classify' || command.type === 'payable.bill.register' || command.type === 'payable.bill.void' || command.type === 'payable.bill.link' || command.type === 'payable.plan.register' || command.type === 'payable.plan.cancel') return MIST_FINANCE_SCOPES.invoice;
  // 索赔扣款减少票据未付，属于核销；退款是资金到账，沿凭证写；转抵是在合同之间核销预付。
  if (command.type === 'payable.deduction.register' || command.type === 'payable.deduction.reverse' || command.type === 'payable.prepayment.transfer') return MIST_FINANCE_SCOPES.reconcile;
  if (command.type === 'payable.prepayment.refund') return MIST_FINANCE_SCOPES.voucher;
  if (command.type === 'payable.prepayment.reverse') return MIST_FINANCE_SCOPES.reconcile;
  if (command.type === 'payable.request.submit' || command.type === 'payable.request.cancel') return PAYMENT_REQUEST_SCOPES.create;
  // 历史补登是登记已发生的付款（凭证写）；旧付款对应计划只改计划跟踪（与登记计划同权）；取消合同是合同经办（业务员）。
  if (command.type === 'payable.payment.backfill') return MIST_FINANCE_SCOPES.voucher;
  if (command.type === 'payable.payment.plan') return MIST_FINANCE_SCOPES.invoice;
  if (command.type === 'payable.purchase.cancel') return SETTLEMENT_SCOPES.submit;
  if (command.type === 'payable.request.decide') return PAYMENT_REQUEST_SCOPES.approve;
  if (command.type === 'payable.payment.reverse') return MIST_FINANCE_SCOPES.voucher;
  if (command.type === 'payable.allocation.reverse') return MIST_FINANCE_SCOPES.reconcile;
  if (command.type === 'payable.payment.register') return MIST_FINANCE_SCOPES.voucher;
  if (command.type === 'payable.payment.allocate') return MIST_FINANCE_SCOPES.reconcile;
  if (command.type === 'payable.settlement.submit' || command.type === 'payable.settlement.cancel') return SETTLEMENT_SCOPES.submit;
  if (command.type === 'payable.settlement.confirm' || command.type === 'payable.settlement.return' || command.type === 'payable.settlement.reverse') return SETTLEMENT_SCOPES.confirm;
  return fail('未知应付操作');
}
/** 登记付款和核销是两个已有权限；一次提交同时办理时必须两项都具备。 */
export function payablesCommandPermissions(command: PayablesCommand): string[] {
  const permissions: string[] = [payablesCommandPermission(command)];
  if (!isRecord(command.payload)) fail('操作格式无效');
  if(command.type==='payable.disposal.review'||command.type==='payable.disposal.reverse')permissions.push('invoices:read','vouchers:read','procurement:read');
  if (command.type === 'payable.payment.register' && Array.isArray(command.payload.allocations) && command.payload.allocations.length) permissions.push(MIST_FINANCE_SCOPES.reconcile);
  if (command.type === 'payable.payment.backfill' && command.payload.billId) permissions.push(MIST_FINANCE_SCOPES.reconcile);
  // 冲回付款会连带冲回其分配，始终同时需要核销权。
  if (command.type === 'payable.payment.reverse') permissions.push(MIST_FINANCE_SCOPES.reconcile);
  // 退款既是到账（凭证写），也减少合同可抵扣预付（核销）。
  if (command.type === 'payable.prepayment.refund') permissions.push(MIST_FINANCE_SCOPES.reconcile);
  return permissions;
}
type Full = Required<PayablesState>;
const fill = (s: PayablesState): Full => { s.plans ||= []; s.requests ||= []; s.reversals ||= []; s.settlements ||= []; s.deductions ||= []; s.prepaymentMoves ||= []; return s as Full; };
const ledger = (root: Root): Full => { if (!root.payables) root.payables = createPayablesState(); return fill(root.payables); };
const read = (root: Root): Full => { const s = root.payables || createPayablesState(); return { ...s, plans: s.plans || [], requests: s.requests || [], reversals: s.reversals || [], settlements: s.settlements || [], deductions: s.deductions || [], prepaymentMoves: s.prepaymentMoves || [] }; };
export const paymentReversed = (root: Root, paymentId: string) => read(root).reversals.some(r => r.kind === 'payment' && r.targetId === paymentId);
export const allocationReversed = (root: Root, allocationId: string) => read(root).reversals.some(r => r.kind === 'allocation' && r.targetId === allocationId);
const activeAllocations = (root: Root) => read(root).allocations.filter(a => !allocationReversed(root, a.id));

/** 合同金额按 数量 × 单价 原币计算（分），只作为“最多能开多少票”的上限，不是应付余额。 */
export function purchaseContractMinor(p: { quantity: number; price: number }) { return purchaseLineAmountMinor(p.quantity, p.price); }
/** A signed price allowance reduces the invoice basis; a dispute or separate compensation does not. */
export function settlementDeductionMinor(st: Pick<SupplierSettlement, 'amount' | 'confirmation'>) {
  return strictMinorOrZero(st.confirmation?.deductionAmount, '结算确认扣款金额');
}
export function settlementNetMinor(st: Pick<SupplierSettlement, 'amount' | 'confirmation'>) {
  if (typeof st.amount !== 'number' || !Number.isFinite(st.amount)) fail('结算金额无效', 'DATA_INVALID');
  let gross: number;
  try { gross = mistMoneyMinor(st.amount); } catch { fail('结算金额无效', 'DATA_INVALID'); }
  return Math.max(0, gross - settlementDeductionMinor(st));
}
/** The original contract stays intact; confirmed allowances reduce its invoicing ceiling. */
function purchaseBillingLimitMinor(root: Root, p: { id: string; quantity: number; price: number }) {
  const confirmed = confirmedSettlements(root, p.id);
  if (confirmed.some(st => st.final)) return Math.max(0, safeSumMinor(confirmed.map(st => settlementNetMinor(st)), '最终结算净额'));
  return Math.max(0, purchaseContractMinor(p) - safeSumMinor(confirmed.map(st => settlementDeductionMinor(st)), '确认扣款合计'));
}
/**
 * 材料合同的已验收货值（分）= 实收合格数量（不含拒收、不含待接收人点收）× 合同单价，用于票据三单匹配：
 * 不关联结算的票据累计不能超过它；超出部分先登记“待关联结算”，由业务员按实收提交结算、财务确认后再付。
 * 加工合同的完成依据走回交 / 出运，另行核对，这里返回 null。
 */
export function purchaseAcceptedMinor(root: Root, purchase: { id: string; kind?: string; price: number }) {
  if (purchase.kind !== 'material') return null;
  const units = settlementReceipts(root, purchase.id)
    .filter(row => !row.pendingReceiver && row.receipt.quantity > 0)
    .reduce((n, row) => n + qtyUnits(row.receipt.quantity), BigInt(0));
  return purchaseLineAmountMinor(qtyFromUnits(units), purchase.price);
}
export function purchaseInvoicedMinor(root: Root, purchaseId: string, exceptBillId = '') {
  return safeSumMinor(read(root).bills.filter(b => b.state === 'open' && b.id !== exceptBillId).flatMap(b => b.lines).filter(l => l.purchaseId === purchaseId).map(l => mistMoneyMinor(l.amount)), '合同累计开票金额');
}
export function billPaidMinor(root: Root, billId: string) {
  return safeSumMinor(activeAllocations(root).filter(a => a.billId === billId).map(a => mistMoneyMinor(a.amount)), '票据累计已付金额');
}
/** 有效（未冲回）的索赔扣款。 */
const activeDeductions = (root: Root) => read(root).deductions.filter(d => !d.reversed);
export function billDeductedMinor(root: Root, billId: string) {
  return safeSumMinor(activeDeductions(root).filter(d => d.billId === billId).map(d => mistMoneyMinor(d.amount)), '票据累计扣款金额');
}
/** 票据是否仍有行暂挂待关联结算。 */
export const billHeld = (bill: SupplierBill) => bill.state === 'open' && bill.lines.some(l => l.awaitingSettlement && !l.settlementId);
const billBusinessDay = (value: string | undefined): string => {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return isCalendarDay(value) ? value : '';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? platformBusinessDate(value) : '';
};
/**
 * 供应商票据确认入账日期（唯一真源，供月度凭证、期末调汇与月末结账锁共同使用）：
 * - 任一行仍暂挂待关联结算时尚未形成可付应付，返回 ''（含尚未关联即作废的暂挂票）；
 * - 普通票据与已完成全部结算关联的票据，取发票日期（缺省登记业务日）与各行结算关联业务日中的最晚者。
 */
export function billRecognizedDate(bill: Pick<SupplierBill, 'invoiceDate' | 'registeredAt' | 'lines'> & Partial<Pick<SupplierBill, 'state'>>): string {
  const lines = bill.lines || [];
  if (lines.some(l => l.awaitingSettlement && !l.settlementId)) return '';
  const rawInvDay = typeof bill.invoiceDate === 'string' ? bill.invoiceDate.slice(0, 10) : '';
  const invDay = isCalendarDay(rawInvDay) ? rawInvDay : '';
  let recognized = invDay || billBusinessDay(bill.registeredAt);
  for (const line of lines) {
    if (!line.linkedAt) continue;
    const linkedDay = billBusinessDay(line.linkedAt);
    if (linkedDay && (!recognized || linkedDay > recognized)) recognized = linkedDay;
  }
  return recognized;
}
/** 未付 = 票额 − 已分配付款 − 预付抵扣 − 按结算先付（不等票）− 索赔扣款。暂挂票据的未付另行显示，不是可付应付。 */
export function billOpenMinor(root: Root, bill: SupplierBill) {
  if (bill.state === 'void') return 0;
  const open = BigInt(mistMoneyMinor(bill.amount))
    - BigInt(billPaidMinor(root, bill.id))
    - BigInt(billPrepaymentCreditMinor(root, bill))
    - BigInt(billAdvanceCreditMinor(root, bill))
    - BigInt(billDeductedMinor(root, bill.id));
  return open > BigInt(0) ? toSafeMinor(open, '票据未付余额') : 0;
}
export const planStage = (plan: PrepaymentPlan): PaymentPlanStage => plan.stage || 'prepayment';
const PLAN_STAGE_LABEL: Record<PaymentPlanStage, string> = { prepayment: '预付款', progress: '进度款', final: '尾款' };
export const paymentPlanStageLabel = (stage: PaymentPlanStage) => PLAN_STAGE_LABEL[stage];
/** 已确认（未冲回）的结算。 */
const confirmedSettlements = (root: Root, purchaseId?: string) => read(root).settlements.filter(x => x.state === 'confirmed' && (!purchaseId || x.purchaseId === purchaseId));
/** 合同已付预付（未冲回）与已被结算抵扣的金额。 */
const activeMoves = (root: Root) => read(root).prepaymentMoves.filter(m => !m.reversed);
/** 从其他合同转入的预付。 */
export function purchasePrepaymentTransferredInMinor(root: Root, purchaseId: string) {
  return safeSumMinor(activeMoves(root).filter(m => m.kind === 'transfer' && m.targetPurchaseId === purchaseId).map(m => mistMoneyMinor(m.amount)), '预付转入金额');
}
/** 已退款或转出的剩余预付。 */
export function purchasePrepaymentMovedOutMinor(root: Root, purchaseId: string, kind?: PrepaymentMove['kind']) {
  return safeSumMinor(activeMoves(root).filter(m => m.purchaseId === purchaseId && (!kind || m.kind === kind)).map(m => mistMoneyMinor(m.amount)), '预付退款或转出金额');
}
/** 合同可用于抵扣的预付 = 本合同已付预付（未冲回）+ 转入；退款 / 转出另算。 */
export function purchasePrepaidMinor(root: Root, purchaseId: string) {
  return safeAddMinor(
    safeSumMinor(read(root).payments.filter(p => p.purchaseId === purchaseId).map(p => prepaymentHeldMinor(root, p)), '合同已付预付'),
    purchasePrepaymentTransferredInMinor(root, purchaseId),
    '合同预付合计',
  );
}
/** 已确认结算的预付抵扣（分）：严格区分缺失/损坏与显式 0，防止损坏数据静默吞为 0。 */
function confirmedPrepaymentAppliedMinor(st: Pick<SupplierSettlement, 'state' | 'confirmation'>): number {
  if (st.state === 'confirmed') {
    if (!st.confirmation || typeof st.confirmation.prepaymentApplied !== 'number' || !Number.isFinite(st.confirmation.prepaymentApplied)) {
      fail('已确认结算缺少有效的预付抵扣金额', 'DATA_INVALID');
    }
    return mistMoneyMinor(st.confirmation.prepaymentApplied);
  }
  if (st.confirmation?.prepaymentApplied === undefined) return 0;
  if (typeof st.confirmation.prepaymentApplied !== 'number' || !Number.isFinite(st.confirmation.prepaymentApplied)) {
    fail('结算预付抵扣金额无效', 'DATA_INVALID');
  }
  return mistMoneyMinor(st.confirmation.prepaymentApplied);
}
export function purchasePrepaymentAppliedMinor(root: Root, purchaseId: string, exceptSettlementId = '') {
  return safeSumMinor(confirmedSettlements(root, purchaseId).filter(x => x.id !== exceptSettlementId).map(x => confirmedPrepaymentAppliedMinor(x)), '预付已抵扣金额');
}
export function purchasePrepaymentAvailableMinor(root: Root, purchaseId: string) {
  const left = BigInt(purchasePrepaidMinor(root, purchaseId)) - BigInt(purchasePrepaymentAppliedMinor(root, purchaseId)) - BigInt(purchasePrepaymentMovedOutMinor(root, purchaseId));
  return left > BigInt(0) ? toSafeMinor(left, '剩余可抵扣预付') : 0;
}
/** 结算已关联到有效票据的金额（票据按结算登记，避免同一笔结算重复开票形成第二笔应付）。 */
export function settlementInvoicedMinor(root: Root, settlementId: string, exceptBillId = '') {
  return safeSumMinor(read(root).bills.filter(b => b.state === 'open' && b.id !== exceptBillId).flatMap(b => b.lines).filter(l => l.settlementId === settlementId).map(l => mistMoneyMinor(l.amount)), '结算累计开票金额');
}
const lineOrderAt = (bill: Pick<SupplierBill, 'registeredAt'>, line: Pick<SupplierBillLine, 'linkedAt'>) =>
  line.linkedAt || bill.registeredAt || '';
const billSettlementOrderAt = (bill: Pick<SupplierBill, 'registeredAt' | 'lines'>, settlementId: string) => {
  const orderTimes = bill.lines.filter(l => l.settlementId === settlementId).map(l => lineOrderAt(bill, l)).sort();
  return orderTimes[orderTimes.length - 1] || bill.registeredAt || '';
};
function closedBillMonth(root: Root, bill: SupplierBill): string {
  const closes = (root as Root & { periodCloses?: Array<{ month: string; reopened?: unknown }> }).periodCloses || [];
  const latest = closes.filter(x => !x.reopened).map(x => x.month).sort().at(-1) || '';
  if (!latest) return '';
  const recognized = billRecognizedDate(bill);
  return recognized && recognized.slice(0, 7) <= latest ? recognized.slice(0, 7) : '';
}
type ClosedBillSnapshot = { bill: SupplierBill; month: string; prepay: number; advance: number; open: number };
type OpenAdvanceSiblingSnapshot = { bill: SupplierBill; advance: number };
function connectedSettlementIds(
  root: Root,
  seedIds: Iterable<string>,
  extraLinks?: Array<{ billId: string; settlementId: string }>,
): Set<string> {
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const id of seedIds) {
    if (id && !visited.has(id)) {
      visited.add(id);
      queue.push(id);
    }
  }
  if (!queue.length) return visited;
  const openBills = read(root).bills.filter(b => b.state === 'open');
  const billToSts = new Map<string, Set<string>>();
  const stToBills = new Map<string, Set<string>>();
  const addLink = (bid: string, sid: string) => {
    if (!bid || !sid) return;
    let bs = billToSts.get(bid);
    if (!bs) { bs = new Set(); billToSts.set(bid, bs); }
    bs.add(sid);
    let sb = stToBills.get(sid);
    if (!sb) { sb = new Set(); stToBills.set(sid, sb); }
    sb.add(bid);
  };
  for (const b of openBills) {
    for (const l of b.lines) if (l.settlementId) addLink(b.id, l.settlementId);
  }
  for (const x of extraLinks || []) addLink(x.billId, x.settlementId);
  let head = 0;
  while (head < queue.length) {
    const sid = queue[head++];
    const bills = stToBills.get(sid);
    if (!bills) continue;
    for (const bid of bills) {
      const siblings = billToSts.get(bid);
      if (!siblings) continue;
      for (const nextSid of siblings) {
        if (!visited.has(nextSid)) {
          visited.add(nextSid);
          queue.push(nextSid);
        }
      }
    }
  }
  return visited;
}
function snapshotClosedSiblings(root: Root, excludeId: string | Set<string>, settlementIds: Set<string>): ClosedBillSnapshot[] {
  if (!settlementIds.size) return [];
  const excluded = typeof excludeId === 'string' ? (excludeId ? new Set([excludeId]) : new Set<string>()) : excludeId;
  const out: ClosedBillSnapshot[] = [];
  for (const other of read(root).bills) {
    if (excluded.has(other.id) || other.state !== 'open') continue;
    if (!other.lines.some(l => l.settlementId && settlementIds.has(l.settlementId))) continue;
    const m = closedBillMonth(root, other);
    if (!m) continue;
    out.push({
      bill: other,
      month: m,
      prepay: billPrepaymentCreditMinor(root, other),
      advance: billAdvanceCreditMinor(root, other),
      open: billOpenMinor(root, other),
    });
  }
  return out;
}
function snapshotOpenAdvanceSiblings(root: Root, excludeIds: Set<string>, settlementIds: Set<string>): OpenAdvanceSiblingSnapshot[] {
  if (!settlementIds.size) return [];
  const out: OpenAdvanceSiblingSnapshot[] = [];
  for (const other of read(root).bills) {
    if (excludeIds.has(other.id) || other.state !== 'open') continue;
    if (!other.lines.some(l => l.settlementId && settlementIds.has(l.settlementId))) continue;
    if (closedBillMonth(root, other)) continue;
    const advance = billAdvanceCreditMinor(root, other);
    if (advance > 0) out.push({ bill: other, advance });
  }
  return out;
}
function assertOpenAdvanceSiblingsNotStolen(root: Root, snapshots: OpenAdvanceSiblingSnapshot[], action: string) {
  for (const snap of snapshots) {
    if (billAdvanceCreditMinor(root, snap.bill) < snap.advance) {
      fail(`${action}会导致同结算按结算先付款从票据 ${snap.bill.code} 改抵到本票，请先核对或处理对应先付款后再冲回`, 'PRECONDITION');
    }
  }
}
function assertClosedSiblingsUnchanged(root: Root, snapshots: ClosedBillSnapshot[], action: string) {
  for (const snap of snapshots) {
    if (
      billPrepaymentCreditMinor(root, snap.bill) !== snap.prepay
      || billAdvanceCreditMinor(root, snap.bill) !== snap.advance
      || billOpenMinor(root, snap.bill) !== snap.open
    ) {
      fail(`${action}会改变已结账月份 ${snap.month} 票据 ${snap.bill.code} 的抵扣或未付余额，请先反结账`, 'PRECONDITION');
    }
  }
}
/**
 * 结算中的预付抵扣按票额累积比例计入关联票据：每行 = roundHalfUp(抵扣额 × 累计票额 ÷ 结算金额) − 已分摊抵扣额，
 * 数学上恒满足 0 ≤ 本行抵扣 ≤ 本行票额（杜绝负尾差与正向尾差超票额误拒）；累计达结算净额时总和精确等于抵扣额。作废票据不计。
 */
export function settlementCreditsMinor(root: Root, settlementId: string, asOf = '') {
  const s = read(root), st = s.settlements.find(x => x.id === settlementId), out = new Map<string, number>();
  if (!st || st.state !== 'confirmed') return out;
  if (asOf && platformBusinessDate(st.confirmation?.at || st.submittedAt) > asOf) return out;
  const applied = confirmedPrepaymentAppliedMinor(st), total = settlementNetMinor(st);
  if (!applied || !total) return out;
  const lines = s.bills
    .filter(b => b.state === 'open' && (!asOf || (!!billRecognizedDate(b) && billRecognizedDate(b) <= asOf)))
    .flatMap(b => b.lines
      .filter(l => l.settlementId === settlementId)
      .map(l => ({ billId: b.id, code: b.code ?? '', orderAt: lineOrderAt(b, l), amount: mistMoneyMinor(l.amount) })))
    .sort((a, b) => a.orderAt.localeCompare(b.orderAt) || a.code.localeCompare(b.code) || a.billId.localeCompare(b.billId));
  const appliedBig = BigInt(applied), totalBig = BigInt(total);
  if (appliedBig < BigInt(0) || totalBig <= BigInt(0)) fail('预付抵扣或结算金额无效', 'DATA_INVALID');
  let cumulative = BigInt(0), credited = BigInt(0);
  for (const l of lines) {
    const amountBig = BigInt(l.amount);
    if (amountBig < BigInt(0)) fail('关联票据金额不能为负数', 'DATA_INVALID');
    cumulative += amountBig;
    const targetBig = cumulative >= totalBig ? appliedBig : roundHalfUpDivBig(appliedBig * cumulative, totalBig);
    const creditBig = targetBig - credited;
    if (creditBig < BigInt(0) || creditBig > MAX_SAFE_BIG) fail('预付抵扣分摊计算超出有效范围', 'DATA_INVALID');
    credited += creditBig;
    addToMap(out, l.billId, Number(creditBig));
  }
  return out;
}
export function billPrepaymentCreditMinor(root: Root, bill: SupplierBill) {
  if (bill.state === 'void') return 0;
  return safeSumMinor([...new Set(bill.lines.map(l => l.settlementId).filter(Boolean) as string[])].map(id => mapNumber(settlementCreditsMinor(root, id), bill.id)), '票据预付抵扣合计');
}
/** 按截止日构建冲回日期索引（空 asOf 表示按当前最新状态判断）。 */
function reversalDayMaps(root: Root) {
  const s = read(root);
  const paymentRevDay = new Map<string, string>(), allocRevDay = new Map<string, string>();
  for (const r of s.reversals) {
    const revDay = platformBusinessDate(r.at);
    if (r.kind === 'payment') paymentRevDay.set(r.targetId, revDay);
    else if (r.kind === 'allocation') allocRevDay.set(r.targetId, revDay);
  }
  return { paymentRevDay, allocRevDay };
}
function isPaymentReversedAsOf(root: Root, paymentId: string, asOf: string, paymentRevDay?: Map<string, string>): boolean {
  if (!asOf) return paymentReversed(root, paymentId);
  const map = paymentRevDay ?? reversalDayMaps(root).paymentRevDay;
  const rev = map.get(paymentId);
  return !!rev && rev <= asOf;
}
/** 按结算不等票先付的付款（未冲回 / 截至 asOf 尚未冲回）。 */
const advancePayments = (root: Root, settlementId: string, asOf = '') => {
  const paymentRevDay = asOf ? reversalDayMaps(root).paymentRevDay : undefined;
  return read(root).payments
    .filter(p => p.purpose === 'settlement' && p.settlementId === settlementId && !isPaymentReversedAsOf(root, p.id, asOf, paymentRevDay) && (!asOf || p.date <= asOf))
    .sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code));
};
export function settlementAdvancePaidMinor(root: Root, settlementId: string, asOf = '') {
  return safeSumMinor(advancePayments(root, settlementId, asOf).map(p => mistMoneyMinor(p.amount)), '按结算先付金额');
}
/** 按截至日期计算单票已分配付款（与 payablesFxPositions 同源：过滤分配冲回、付款冲回与晚于 asOf 的分配日期）。 */
function billPaidMinorAsOf(root: Root, billId: string, asOf = ''): number {
  if (!asOf) return billPaidMinor(root, billId);
  const s = read(root);
  const { paymentRevDay, allocRevDay } = reversalDayMaps(root);
  const eligiblePaymentIds = new Set(s.payments.filter(p => !isPaymentReversedAsOf(root, p.id, asOf, paymentRevDay) && p.date <= asOf).map(p => p.id));
  return safeSumMinor(
    s.allocations
      .filter(a => {
        if (a.billId !== billId || !eligiblePaymentIds.has(a.supplierPaymentId)) return false;
        const rev = allocRevDay.get(a.id);
        if (rev && rev <= asOf) return false;
        if (a.at) {
          const allocDay = billBusinessDay(a.at);
          if (allocDay && allocDay > asOf) return false;
        }
        return true;
      })
      .map(a => mistMoneyMinor(a.amount)),
    '票据累计已付金额',
  );
}
/** 按截至日期计算单票索赔扣款（含截至 asOf 尚未冲回、asOf 之后才冲回的历史扣款）。 */
function billDeductedMinorAsOf(root: Root, billId: string, asOf = ''): number {
  if (!asOf) return billDeductedMinor(root, billId);
  return safeSumMinor(
    read(root).deductions
      .filter(d => {
        if (d.billId !== billId) return false;
        const atDay = billBusinessDay(d.at);
        if (!atDay || atDay > asOf) return false;
        if (!d.reversed) return true;
        const revDay = billBusinessDay(d.reversed.at);
        return !!revDay && revDay > asOf;
      })
      .map(d => mistMoneyMinor(d.amount)),
    '票据累计扣款金额',
  );
}
/**
 * 全账本按确定性顺序（结算确认时间 → 结算单号 → 票据登记顺序）联合分摊各结算的按结算先付款。
 * 多结算合并票据共享单票 `remainingBeforeAdvance` 扣减槽位，杜绝重复抵扣、合法先付误判超付与外币应付调汇失真。
 */
function allSettlementAdvanceCreditsMinor(root: Root, asOf = ''): Map<string, Map<string, number>> {
  const s = read(root);
  const bySettlement = new Map<string, Map<string, number>>();
  const pools = new Map<string, number>();
  const paymentRevDay = asOf ? reversalDayMaps(root).paymentRevDay : undefined;
  for (const p of s.payments) {
    if (p.purpose !== 'settlement' || !p.settlementId) continue;
    if (isPaymentReversedAsOf(root, p.id, asOf, paymentRevDay)) continue;
    if (asOf && p.date > asOf) continue;
    addToMap(pools, p.settlementId, mistMoneyMinor(p.amount));
  }
  if (!pools.size) return bySettlement;

  const stById = new Map(s.settlements.map(st => [st.id, st]));
  const orderedSettlementIds = [...pools.keys()].sort((aId, bId) => {
    const a = stById.get(aId), b = stById.get(bId);
    const aAt = a?.confirmation?.at || a?.submittedAt || '';
    const bAt = b?.confirmation?.at || b?.submittedAt || '';
    return aAt.localeCompare(bAt) || (a?.code ?? '').localeCompare(b?.code ?? '') || aId.localeCompare(bId);
  });

  const openBills = s.bills.filter(b => b.state === 'open' && (!asOf || (!!billRecognizedDate(b) && billRecognizedDate(b) <= asOf)));
  const prepayCache = new Map<string, Map<string, number>>();
  const prepayFor = (sid: string) => {
    let m = prepayCache.get(sid);
    if (!m) { m = settlementCreditsMinor(root, sid, asOf); prepayCache.set(sid, m); }
    return m;
  };
  const billBaseRemaining = new Map<string, number>();
  const baseRemainingFor = (b: SupplierBill) => {
    let rem = billBaseRemaining.get(b.id);
    if (rem === undefined) {
      const totalPrepayOnBill = safeSumMinor(
        [...new Set(b.lines.map(l => l.settlementId).filter(Boolean) as string[])].map(id => mapNumber(prepayFor(id), b.id)),
        '票据预付抵扣合计',
      );
      rem = Math.max(
        0,
        mistMoneyMinor(b.amount) - billPaidMinorAsOf(root, b.id, asOf) - billDeductedMinorAsOf(root, b.id, asOf) - totalPrepayOnBill,
      );
      billBaseRemaining.set(b.id, rem);
    }
    return rem;
  };

  const usedAdvanceByBill = new Map<string, number>();
  for (const settlementId of orderedSettlementIds) {
    let pool = pools.get(settlementId) || 0;
    if (!pool) continue;
    const out = new Map<string, number>();
    const prepay = prepayFor(settlementId);
    const candidates = openBills
      .filter(b => b.lines.some(l => l.settlementId === settlementId))
      .sort((a, b) => billSettlementOrderAt(a, settlementId).localeCompare(billSettlementOrderAt(b, settlementId)) || (a.code ?? '').localeCompare(b.code ?? '') || a.id.localeCompare(b.id));
    for (const b of candidates) {
      if (!pool) break;
      const lines = b.lines.filter(l => l.settlementId === settlementId);
      if (!lines.length) continue;
      const billSettlementMinor = safeSumMinor(lines.map(l => mistMoneyMinor(l.amount)), '票据关联结算金额');
      const lineCap = Math.max(0, billSettlementMinor - mapNumber(prepay, b.id));
      const remainingOnBill = Math.max(0, baseRemainingFor(b) - mapNumber(usedAdvanceByBill, b.id));
      const credit = Math.min(pool, lineCap, remainingOnBill);
      if (credit <= 0) continue;
      addToMap(out, b.id, credit);
      addToMap(usedAdvanceByBill, b.id, credit);
      pool -= credit;
    }
    if (out.size) bySettlement.set(settlementId, out);
  }
  return bySettlement;
}
/** 先付款按票据登记顺序抵到关联本结算的票据：每张票最多抵到“本票对应额 − 预付抵扣”，且不得超过整票扣除已付、预付抵扣、扣款及其他结算先付抵扣后的剩余未付额。 */
export function settlementAdvanceCreditsMinor(root: Root, settlementId: string, asOf = '') {
  return allSettlementAdvanceCreditsMinor(root, asOf).get(settlementId) ?? new Map<string, number>();
}
export function billAdvanceCreditMinor(root: Root, bill: SupplierBill) {
  if (bill.state === 'void') return 0;
  const sids = [...new Set(bill.lines.map(l => l.settlementId).filter(Boolean) as string[])];
  if (!sids.length) return 0;
  const all = allSettlementAdvanceCreditsMinor(root);
  return safeSumMinor(sids.map(id => mapNumber(all.get(id) ?? new Map(), bill.id)), '票据先付抵扣合计');
}
const sumMap = (m: Map<string, number>) => safeSumMinor(m.values(), '抵扣合计');
/** 已付未收票 = 按结算先付 − 已抵到关联票据的部分。 */
export function settlementAdvanceOpenMinor(root: Root, settlementId: string) { return Math.max(0, settlementAdvancePaidMinor(root, settlementId) - sumMap(settlementAdvanceCreditsMinor(root, settlementId))); }
/** 结算不等票可申请付款 = 未开票部分 − 还没随票计入的预付抵扣 − 已申请 / 已付但还没抵到票据的先付款。 */
export function settlementAdvanceRoomMinor(root: Root, settlementId: string, exceptRequestId = '') {
  const s = read(root), st = s.settlements.find(x => x.id === settlementId);
  if (!st || st.state !== 'confirmed') return 0;
  const po = (root.fulfillment?.purchases || []).find(x => x.id === st.purchaseId);
  const settlementUninvoiced = settlementNetMinor(st) - settlementInvoicedMinor(root, st.id);
  // 防止旧票据仅挂在采购合同未关联 settlementId 时，已全额开票的合同仍可从结算入口重复申请不等票付款。
  const contractUninvoiced = po ? Math.max(0, purchaseBillingLimitMinor(root, po) - purchaseInvoicedMinor(root, po.id)) : settlementUninvoiced;
  const uninvoiced = Math.min(settlementUninvoiced, contractUninvoiced);
  const prepayLeft = confirmedPrepaymentAppliedMinor(st) - sumMap(settlementCreditsMinor(root, st.id));
  const live = safeSumMinor(s.requests.filter(r => r.purpose === 'settlement' && r.settlementId === st.id && r.id !== exceptRequestId && LIVE_REQUEST.includes(r.state)).map(r => mistMoneyMinor(r.amount)), '结算在途先付申请金额');
  const netLiveAdvance = Math.max(0, live - sumMap(settlementAdvanceCreditsMinor(root, st.id)));
  return Math.max(0, uninvoiced - Math.max(0, prepayLeft) - netLiveAdvance);
}
/** 结算有在途或已付的不等票付款申请（冲回结算前须先撤回 / 冲回）。 */
export function settlementHasLiveAdvance(root: Root, settlementId: string) { return read(root).requests.some(r => r.purpose === 'settlement' && r.settlementId === settlementId && LIVE_REQUEST.includes(r.state)); }
const billAllForPurchase = (bill: Pick<SupplierBill, 'lines'> | undefined, purchaseId: string) =>
  !!bill && bill.lines.length > 0 && bill.lines.every(l => l.purchaseId === purchaseId);
/** 旧付款（无申请、非补登、未冲回）可对应的计划：同供应商同币种的有效计划，预付计划须同合同预付款，进度款 / 尾款须所分配票据全部属于该合同，且额度足够。 */
export function legacyPaymentPlanOptions(root: Root, payment: SupplierPayment) {
  const s = read(root);
  if (payment.requestId || payment.backfill || payment.planId || paymentReversed(root, payment.id)) return [];
  const allocs = activeAllocations(root).filter(a => a.supplierPaymentId === payment.id);
  return s.plans.filter(plan => plan.state === 'active' && plan.supplierId === payment.supplierId && plan.currency === payment.currency
    && (planStage(plan) === 'prepayment' ? payment.purpose === 'prepayment' && payment.purchaseId === plan.purchaseId : payment.purpose !== 'prepayment' && allocs.length > 0 && allocs.every(a => billAllForPurchase(s.bills.find(b => b.id === a.billId), plan.purchaseId)))
    && BigInt(planRequestedMinor(root, plan.id)) + BigInt(mistMoneyMinor(payment.amount)) <= BigInt(mistMoneyMinor(plan.amount)));
}
/** 进度款 / 尾款补登可对应的票据：同供应商同币种、全部属于该合同、未作废、未暂挂、无数据异常、还有可付余额。 */
export function backfillBillOptions(root: Root, planId: string) {
  const plan = read(root).plans.find(x => x.id === planId);
  return plan ? payableBills(root, '').filter(b => b.status !== 'void' && !b.held && !b.dataError && b.supplierId === plan.supplierId && b.currency === plan.currency && billAllForPurchase(b, plan.purchaseId)).map(b => ({ bill: b, room: major(Math.max(0, billOpenMinor(root, b) - billRequestedUnpaidMinor(root, b.id))) })).filter(x => x.room > 0) : [];
}
/** 每笔先付款还没收到票的部分：按付款先后由已抵到票据的金额依次冲减。 */
function advanceOpenByPayment(root: Root) {
  const out = new Map<string, number>(), errors = new Map<string, string>();
  for (const id of new Set(read(root).payments.filter(p => p.purpose === 'settlement' && p.settlementId).map(p => p.settlementId!))) {
    const payments = advancePayments(root, id);
    try {
      let credited = sumMap(settlementAdvanceCreditsMinor(root, id));
      for (const p of payments) { const m = mistMoneyMinor(p.amount), used = Math.min(m, credited); credited -= used; out.set(p.id, m - used); }
    } catch (err) {
      const msg = errMessage(err);
      for (const p of payments) errors.set(p.id, msg);
    }
  }
  return { out, errors };
}
/** 先付款超过 30 天还没收到票，提醒财务催票。 */
export const ADVANCE_INVOICE_REMIND_DAYS = 30;
const addDays = (d: string, n: number) => shiftCalendarDay(d, n);
/** 已进入有效结算（待复核或已确认）的收货记录不能再次结算。 */
const receiptSettled = (root: Root, receiptId: string, exceptSettlementId = '') => read(root).settlements.some(x => x.id !== exceptSettlementId && (x.state === 'pending' || x.state === 'confirmed') && x.receiptIds.includes(receiptId));
const settledQuantityUnits = (root: Root, purchaseId: string, exceptSettlementId = ''): bigint =>
  confirmedSettlements(root, purchaseId).filter(x => x.id !== exceptSettlementId).reduce((n, x) => n + qtyUnits(x.quantity), BigInt(0));
const qtyUnits = (q: number): bigint => {
  const s = String(q);
  if (!/^\d{1,9}(\.\d{1,4})?$/.test(s)) fail('数量须为最多四位小数的非负数');
  const [w, f = ''] = s.split('.');
  return BigInt(w) * BigInt(10000) + BigInt(f.padEnd(4, '0'));
};
const MAX_QTY_UNITS = BigInt('9999999999999');
const qtyFromUnits = (units: bigint): number => {
  if (units < BigInt(0)) fail('数量不能为负数', 'DATA_INVALID');
  if (units > MAX_QTY_UNITS) fail('数量汇总超出支持范围', 'DATA_INVALID');
  const whole = units / BigInt(10000);
  const frac = units % BigInt(10000);
  const value = Number(frac ? `${whole}.${String(frac).padStart(4, '0')}` : String(whole));
  if (!Number.isFinite(value)) fail('数量汇总超出安全范围', 'DATA_INVALID');
  return value;
};
export const roundHalfUpDivBig = (num: bigint, den: bigint): bigint => {
  if (den <= BigInt(0)) fail('除数必须大于零');
  if (num < BigInt(0)) return -(((-num) * BigInt(2) + den) / (den * BigInt(2)));
  return (num * BigInt(2) + den) / (den * BigInt(2));
};
/** 预付抵扣建议：最后一次结算（勾选最终结算或累计数量达到合同数量）抵扣剩余全部预付，否则按数量比例；不超过结算金额。 */
export function settlementSuggestedPrepaymentMinor(root: Root, settlement: Pick<SupplierSettlement, 'id' | 'purchaseId' | 'quantity' | 'amount' | 'final' | 'confirmation'>, deduction = settlementDeductionMinor(settlement)) {
  const po = (root.fulfillment?.purchases || []).find(x => x.id === settlement.purchaseId);
  const available = purchasePrepaidMinor(root, settlement.purchaseId) - purchasePrepaymentAppliedMinor(root, settlement.purchaseId, settlement.id) - purchasePrepaymentMovedOutMinor(root, settlement.purchaseId);
  if (!po || available <= 0) return 0;
  const last = settlement.final || settledQuantityUnits(root, po.id, settlement.id) + qtyUnits(settlement.quantity) >= qtyUnits(po.quantity);
  let proportional = 0;
  if (po.quantity > 0 && settlement.quantity > 0) {
    const propBig = roundHalfUpDivBig(BigInt(purchasePrepaidMinor(root, po.id)) * qtyUnits(settlement.quantity), qtyUnits(po.quantity));
    if (propBig > MAX_SAFE_BIG) fail('预付抵扣比例计算超出安全整数范围', 'DATA_INVALID');
    proportional = Number(propBig);
  }
  return Math.max(0, Math.min(last ? available : proportional, available, mistMoneyMinor(settlement.amount) - deduction));
}
export function settlementReceipts(root: Root, purchaseId: string, exceptSettlementId = '') {
  const pending = new Set(materialDeliveryRows(root).filter(row => row.kind === 'direct' && row.pending !== '0').map(row => row.id));
  return (root.fulfillment?.receipts || []).filter(r => r.purchaseId === purchaseId && !r.reversed).map(r => ({ receipt: r, settled: receiptSettled(root, r.id, exceptSettlementId), pendingReceiver: pending.has(r.id) }));
}
function assertSettlementReceiptsCounted(root: Root, receiptIds: string[]) {
  if (materialDeliveryRows(root).some(row => row.kind === 'direct' && receiptIds.includes(row.id) && row.pending !== '0')) fail('直送物料仍有待点收数量，请先由接收人完成点收', 'PRECONDITION');
  if ((root.fulfillment?.qcTasks || []).some(t => t.kind === 'incoming' && !!t.incoming && !t.incoming.releasedAt && receiptIds.includes(t.incoming.receiptId))) fail('来料检验尚未放行结案，请先完成来料 QC 放行后再提交结算', 'PRECONDITION');
}
/** 短交结案前提：已有确认结算、实收全部结算、拒收全部登记退换且没有待供应商补发的数量、累计结算数量小于合同数量。 */
export function shortClosureBlocker(root: Root, purchaseId: string): string {
  const po = (root.fulfillment?.purchases || []).find(x => x.id === purchaseId);
  if (!po) return '来源合同不存在';
  const confirmed = confirmedSettlements(root, po.id);
  if (!confirmed.length) return '还没有已确认的结算；未交货的合同请走合同取消';
  if (confirmed.some(x => x.final)) return '合同已完成最终结算';
  if (read(root).settlements.some(x => x.purchaseId === po.id && x.state === 'pending')) return '已有待财务复核结算';
  if (materialDeliveryRows(root).some(row => row.kind === 'direct' && row.purchaseId === po.id && row.pending !== '0')) return '直送物料仍有待点收数量';
  const receipts = (root.fulfillment?.receipts || []).filter(r => r.purchaseId === po.id && !r.reversed);
  if (receipts.some(r => r.quantity > 0 && !receiptSettled(root, r.id))) return '还有未结算的实收，请勾选这些收货做最终结算';
  if (receipts.some(r => r.rejected - receiptReturnedQuantity(r) > 0)) return '还有拒收未登记退换，请先在采购详情登记供应商补发或不再补发';
  if (receipts.some(r => receiptReturnedQuantity(r, 'replace') > 0)) return '有退换登记为供应商补发；补货不再到的，先冲回补发登记、改登不再补发';
  if (settledQuantityUnits(root, po.id) >= qtyUnits(po.quantity)) return '累计结算已达合同数量';
  return '';
}
function assertShortClosure(root: Root, po: { id: string }) { const reason = shortClosureBlocker(root, po.id); if (reason) fail(reason, 'PRECONDITION'); }
function assertFinalSettlementReceipts(root: Root, purchaseId: string, receiptIds: string[], exceptSettlementId = '') {
  const direct = materialDeliveryRows(root).filter(row => row.kind === 'direct' && row.purchaseId === purchaseId);
  if (!direct.length) return;
  if (direct.some(row => row.pending !== '0')) fail('直送物料仍有待点收数量，不能最终结算', 'PRECONDITION');
  if (root.fulfillment.receipts.some(row => row.purchaseId === purchaseId && !row.reversed && row.quantity > 0 && !receiptIds.includes(row.id) && !receiptSettled(root, row.id, exceptSettlementId))) fail('仍有未纳入结算的实收记录，不能最终结算', 'PRECONDITION');
}
/** 未分配 = 可以再分配到票据的钱；已冲回付款和预付款（等结算抵扣）都不算。 */
export function supplierPaymentUnallocatedMinor(root: Root, payment: SupplierPayment) {
  if (paymentReversed(root, payment.id) || payment.purpose === 'prepayment' || payment.purpose === 'settlement') return 0;
  const left = BigInt(mistMoneyMinor(payment.amount)) - BigInt(safeSumMinor(activeAllocations(root).filter(a => a.supplierPaymentId === payment.id).map(a => mistMoneyMinor(a.amount)), '付款已分配金额'));
  return toSafeMinor(left < BigInt(0) ? BigInt(0) : left, '付款未分配金额');
}
/** 已付且未冲回的预付款，等待结算确认后抵扣。 */
export function prepaymentHeldMinor(root: Root, payment: SupplierPayment) { return payment.purpose === 'prepayment' && !paymentReversed(root, payment.id) ? mistMoneyMinor(payment.amount) : 0; }

/**
 * 期末调汇用的外币应付头寸（截至 asOf，原币）：应付为负数（负债），未分配到票据的供应商付款为正数（抵减应付）。
 * 截至规则：票据按确认入账日（暂挂未完成关联不计入，完成关联取发票日与关联完成日较晚者）；付款分配按付款日；预付抵扣按结算确认日；按结算先付按付款日；索赔扣款按 asOf 时点有效判定。
 * 合同预付款与已付未收票的先付款属于为取得货物的预付（非货币性项目），不重估。
 */
export function payablesFxPositions(root: Root, asOf: string): Array<{ kind: 'payable' | 'supplierUnapplied'; refId: string; ref: string; currency: string; amount: number }> {
  const s = read(root), out: Array<{ kind: 'payable' | 'supplierUnapplied'; refId: string; ref: string; currency: string; amount: number }> = [];
  const paidOn = new Map(s.payments.map(p => [p.id, p.date]));
  const billDate = new Map(s.bills.map(b => [b.id, billRecognizedDate(b)]));
  const paymentRevDay = new Map<string, string>(), allocRevDay = new Map<string, string>();
  for (const r of s.reversals) {
    const revDay = platformBusinessDate(r.at);
    if (r.kind === 'payment') paymentRevDay.set(r.targetId, revDay);
    else if (r.kind === 'allocation') allocRevDay.set(r.targetId, revDay);
  }
  const paymentReversedAsOf = (paymentId: string) => { const rev = paymentRevDay.get(paymentId); return !!rev && rev <= asOf; };
  const effectiveAllocations = s.allocations.filter(a => {
    const rev = allocRevDay.get(a.id);
    if (rev && rev <= asOf) return false;
    if (paymentReversedAsOf(a.supplierPaymentId)) return false;
    const pDay = paidOn.get(a.supplierPaymentId) || '9999';
    if (pDay > asOf) return false;
    if (a.at) {
      const allocDay = billBusinessDay(a.at);
      if (allocDay && allocDay > asOf) return false;
    }
    const bDay = billDate.get(a.billId) || '';
    return !!bDay && bDay <= asOf;
  });
  const advanceCreditsAsOf = allSettlementAdvanceCreditsMinor(root, asOf);
  for (const b of s.bills) {
    const recognized = billDate.get(b.id) || '';
    if (b.state !== 'open' || !recognized || recognized > asOf) continue;
    const sids = [...new Set(b.lines.map(l => l.settlementId).filter(Boolean) as string[])];
    const paid = safeSumMinor(effectiveAllocations.filter(a => a.billId === b.id).map(a => mistMoneyMinor(a.amount)), '票据期末已付金额');
    const credit = safeSumMinor(sids.map(id => safeAddMinor(mapNumber(settlementCreditsMinor(root, id, asOf), b.id), mapNumber(advanceCreditsAsOf.get(id) ?? new Map(), b.id), '票据期末抵扣金额')), '票据期末抵扣合计');
    const deducted = safeSumMinor(s.deductions.filter(d => {
      if (d.billId !== b.id) return false;
      const atDay = billBusinessDay(d.at);
      if (!atDay || atDay > asOf) return false;
      if (!d.reversed) return true;
      const revDay = billBusinessDay(d.reversed.at);
      return !!revDay && revDay > asOf;
    }).map(d => mistMoneyMinor(d.amount)), '票据期末扣款合计');
    const openBig = BigInt(mistMoneyMinor(b.amount)) - BigInt(paid) - BigInt(credit) - BigInt(deducted);
    const open = openBig > BigInt(0) ? toSafeMinor(openBig, '票据期末未付余额') : 0;
    if (open) out.push({ kind: 'payable', refId: b.id, ref: `${b.code} · ${b.supplier}`, currency: (b.currency || '').toUpperCase(), amount: -open / 100 });
  }
  for (const p of s.payments) {
    if (p.date > asOf || paymentReversedAsOf(p.id) || p.purpose === 'prepayment' || p.purpose === 'settlement') continue;
    const allocSum = safeSumMinor(effectiveAllocations.filter(a => a.supplierPaymentId === p.id).map(a => mistMoneyMinor(a.amount)), '付款期末已分配金额');
    const leftBig = BigInt(mistMoneyMinor(p.amount)) - BigInt(allocSum);
    const left = leftBig > BigInt(0) ? toSafeMinor(leftBig, '付款期末未分配金额') : 0;
    if (left > 0) out.push({ kind: 'supplierUnapplied', refId: p.id, ref: `${p.code} · ${p.supplier}`, currency: (p.currency || '').toUpperCase(), amount: left / 100 });
  }
  return out;
}
export type PayableBillView = SupplierBill & { paid: number; prepaymentCredit: number; advanceCredit: number; deducted: number; open: number; overpaidMinor: number; overpaid: boolean; overdue: boolean; held: boolean; status: 'held' | 'unpaid' | 'partial' | 'paid' | 'void'; dataError?: string };
export function payableBills(root: Root, today: string): PayableBillView[] {
  return read(root).bills.map(b => {
    try {
      const paidMinor = billPaidMinor(root, b.id), creditMinor = billPrepaymentCreditMinor(root, b), advanceMinor = billAdvanceCreditMinor(root, b), deductedMinor = billDeductedMinor(root, b.id);
      const rawOpenBig = b.state === 'void'
        ? BigInt(0)
        : BigInt(mistMoneyMinor(b.amount)) - BigInt(paidMinor) - BigInt(creditMinor) - BigInt(advanceMinor) - BigInt(deductedMinor);
      const overpaidMinor = b.state === 'void' || rawOpenBig >= BigInt(0) ? 0 : toSafeMinor(-rawOpenBig, '票据超付金额');
      const openMinor = rawOpenBig > BigInt(0) ? toSafeMinor(rawOpenBig, '票据未付余额') : 0;
      const paid = major(paidMinor), credit = major(creditMinor), advance = major(advanceMinor), deducted = major(deductedMinor), open = major(openMinor), held = billHeld(b);
      const status = b.state === 'void' ? 'void' : held ? 'held' : open <= 0 ? 'paid' : paid > 0 || credit > 0 || advance > 0 || deducted > 0 ? 'partial' : 'unpaid';
      return { ...b, paid, prepaymentCredit: credit, advanceCredit: advance, deducted, open, overpaidMinor, overpaid: overpaidMinor > 0, held, overdue: status !== 'void' && status !== 'held' && open > 0 && b.due < today, status } as PayableBillView;
    } catch (err) {
      return { ...b, paid: 0, prepaymentCredit: 0, advanceCredit: 0, deducted: 0, open: 0, overpaidMinor: 0, overpaid: false, held: b.state !== 'void', overdue: false, status: b.state === 'void' ? 'void' : 'held', dataError: errMessage(err) } as PayableBillView;
    }
  }).sort((a, b) => (a.status === 'void' ? 1 : 0) - (b.status === 'void' ? 1 : 0) || (a.due ?? '').localeCompare(b.due ?? '') || (a.code ?? '').localeCompare(b.code ?? ''));
}
export type SupplierPaymentView = SupplierPayment & { allocated: number; unallocated: number; prepaid: number; reversed?: PayableReversal; requestCode?: string; aheadOpen: number; aheadOverdue: boolean; planCode?: string; dataError?: string };
export function supplierPayments(root: Root, today = ''): SupplierPaymentView[] {
  const s = read(root), { out: ahead, errors: aheadErrors } = advanceOpenByPayment(root);
  return s.payments.map(p => {
    const base = { ...p, reversed: s.reversals.find(r => r.kind === 'payment' && r.targetId === p.id), requestCode: s.requests.find(r => r.id === p.requestId)?.code, planCode: s.plans.find(x => x.id === p.planId)?.code };
    const aheadError = aheadErrors.get(p.id);
    if (aheadError) return { ...base, allocated: 0, unallocated: 0, prepaid: 0, aheadOpen: 0, aheadOverdue: false, dataError: aheadError };
    try {
      const aheadOpen = ahead.get(p.id) || 0;
      const un = supplierPaymentUnallocatedMinor(root, p), allocated = safeSumMinor(activeAllocations(root).filter(a => a.supplierPaymentId === p.id).map(a => mistMoneyMinor(a.amount)), '付款已分配金额');
      return { ...base, allocated: major(allocated), unallocated: major(un), prepaid: major(prepaymentHeldMinor(root, p)),
        aheadOpen: major(aheadOpen), aheadOverdue: !!today && aheadOpen > 0 && addDays(p.date, ADVANCE_INVOICE_REMIND_DAYS) < today };
    } catch (err) {
      return { ...base, allocated: 0, unallocated: 0, prepaid: 0, aheadOpen: 0, aheadOverdue: false, dataError: errMessage(err) };
    }
  }).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || (b.code ?? '').localeCompare(a.code ?? ''));
}
/** 每个供应商按原币汇总：已登记票据、已付、未付、未分配付款。不同币种不合计。 */
export function supplierPayableSummary(root: Root, today: string) {
  const groups = new Map<string, { supplierId: string; supplier: string; currency: string; billed: number; paid: number; open: number; unallocated: number; prepaid: number; held: number; heldBills: number; bills: number; overdue: number; ahead: number; aheadOverdue: number; refundDue: number; dataErrorCount: number }>();
  const g = (supplierId: string, supplier: string, currency: string) => { const k = JSON.stringify([supplierId, currency]); if (!groups.has(k)) groups.set(k, { supplierId, supplier, currency, billed: 0, paid: 0, open: 0, unallocated: 0, prepaid: 0, held: 0, heldBills: 0, bills: 0, overdue: 0, ahead: 0, aheadOverdue: 0, refundDue: 0, dataErrorCount: 0 }); return groups.get(k)!; };
  for (const b of payableBills(root, today)) if (b.status !== 'void') {
    const r = g(b.supplierId, b.supplier, b.currency);
    if (b.dataError) { r.dataErrorCount++; continue; }
    // 暂挂票据：发票已到、结算未确认，单列，不计入已登记应付和未付。
    if (b.held) { r.held = safeAddMinor(r.held, mistMoneyMinor(b.amount), '暂挂票据合计'); r.heldBills++; continue; }
    r.billed = safeAddMinor(r.billed, mistMoneyMinor(b.amount), '已登记票据合计'); r.paid = safeAddMinor(r.paid, mistMoneyMinor(b.paid), '已付金额合计'); r.open = safeAddMinor(r.open, mistMoneyMinor(b.open), '未付金额合计'); if (b.open > 0) r.bills++; if (b.overdue) r.overdue++;
  }
  for (const p of supplierPayments(root, today)) {
    if (p.dataError) { const r = g(p.supplierId, p.supplier, p.currency); r.dataErrorCount++; continue; }
    if (p.unallocated > 0) { const r = g(p.supplierId, p.supplier, p.currency); r.unallocated = safeAddMinor(r.unallocated, mistMoneyMinor(p.unallocated), '未分配付款合计'); }
    // 已付未收票：按结算先付、票据还没到；超过 30 天单独计数提醒催票。
    if (p.aheadOpen > 0) { const r = g(p.supplierId, p.supplier, p.currency); r.ahead = safeAddMinor(r.ahead, mistMoneyMinor(p.aheadOpen), '已付未收票合计'); if (p.aheadOverdue) r.aheadOverdue++; }
  }
  // 预付（待抵扣）= 已付预付 + 转入 − 已抵扣 − 退款 / 转出，按合同累计后归到供应商。
  const purchases = root.fulfillment?.purchases || [];
  const payments = read(root).payments;
  const moves = activeMoves(root);
  for (const purchaseId of new Set([...payments.filter(p => p.purpose === 'prepayment' && p.purchaseId).map(p => p.purchaseId!), ...moves.filter(m => m.targetPurchaseId).map(m => m.targetPurchaseId!)])) {
    const po = purchases.find(x => x.id === purchaseId);
    const pay = payments.find(p => p.purpose === 'prepayment' && p.purchaseId === purchaseId) || payments.find(p => p.purchaseId === purchaseId);
    const move = moves.find(m => m.targetPurchaseId === purchaseId);
    const supplierId = po?.supplierId || pay?.supplierId || move?.supplierId;
    const supplier = po?.supplier || pay?.supplier || move?.supplier;
    const currency = po?.currency || pay?.currency || move?.currency;
    let left: number;
    try {
      left = purchasePrepaymentAvailableMinor(root, purchaseId);
    } catch {
      const r = g(supplierId || `unreconciled:${purchaseId}`, supplier || `待核对（${purchaseId}）`, currency || 'UNKNOWN');
      r.dataErrorCount++;
      continue;
    }
    // 合同取消且选择退款：剩余预付是“待退回”，不再等结算抵扣。
    if (left > 0) {
      if (supplierId && currency) {
        const r = g(supplierId, supplier || supplierId, currency);
        if (po?.state === 'cancelled' && po.cancellation?.prepayment === 'refund') r.refundDue = safeAddMinor(r.refundDue, left, '待退回预付合计');
        else r.prepaid = safeAddMinor(r.prepaid, left, '待抵扣预付合计');
      } else {
        const r = g(supplierId || `unreconciled:${purchaseId}`, supplier || `待核对（${purchaseId}）`, currency || 'UNKNOWN');
        r.prepaid = safeAddMinor(r.prepaid, left, '待核对预付合计');
        r.dataErrorCount++;
      }
    }
  }
  return [...groups.values()].map(({ dataErrorCount, ...r }) => ({ ...r, billed: major(r.billed), paid: major(r.paid), open: major(r.open), unallocated: major(r.unallocated), prepaid: major(r.prepaid), held: major(r.held), ahead: major(r.ahead), refundDue: major(r.refundDue), ...(dataErrorCount ? { dataErrorCount } : {}) })).sort((a, b) => a.supplier.localeCompare(b.supplier) || a.currency.localeCompare(b.currency));
}
/** 已批准合同里还没登记票据的部分 = 财务待登记来源（不是应付）。 */
export function payableSources(root: Root): Array<{ purchase: NonNullable<MistState['fulfillment']>['purchases'][number]; contract: number; invoiced: number; uninvoiced: number; accepted?: number; acceptedUninvoiced?: number; priceMasked?: boolean; ceilingMasked?: boolean; dataError?: string }> {
  return (root.fulfillment?.purchases || []).filter(p => p.state === 'approved').map(p => {
    try {
      const priceMasked = Boolean((p as { priceMasked?: boolean }).priceMasked);
      const finalSettled = read(root).settlements.some(s => s.purchaseId === p.id && s.state === 'confirmed' && s.final);
      const invoiced = purchaseInvoicedMinor(root, p.id);
      if (priceMasked && !finalSettled) {
        return { purchase: p, contract: 0, invoiced: major(invoiced), uninvoiced: 0, priceMasked: true, ceilingMasked: true };
      }
      const contract = priceMasked ? 0 : purchaseContractMinor(p);
      const ceiling = purchaseBillingLimitMinor(root, p);
      const accepted = priceMasked ? null : purchaseAcceptedMinor(root, p);
      return {
        purchase: p,
        contract: major(contract),
        invoiced: major(invoiced),
        uninvoiced: major(Math.max(0, ceiling - invoiced)),
        ...(priceMasked ? { priceMasked: true } : {}),
        ...(accepted === null ? {} : { accepted: major(accepted), acceptedUninvoiced: major(Math.max(0, Math.min(ceiling, accepted) - invoiced)) }),
      };
    } catch (err) {
      return { purchase: p, contract: 0, invoiced: 0, uninvoiced: 0, dataError: errMessage(err) };
    }
  });
}
/** 采购 / 加工页回读：这张合同登记了哪些票据、各自付了多少。 */
export function purchasePayableReadback(root: Root, purchaseId: string, today: string) {
  return payableBills(root, today).filter(b => b.lines.some(l => l.purchaseId === purchaseId)).map(b => ({ bill: b, lineAmount: major(b.lines.filter(l => l.purchaseId === purchaseId).reduce((n, l) => n + mistMoneyMinor(l.amount), 0)) }));
}

const LIVE_REQUEST: PaymentRequest['state'][] = ['pending', 'approved', 'paid'];
/** 计划已被付款申请占用的金额（待审批、已批准未付、已付）。 */
export function planRequestedMinor(root: Root, planId: string, exceptRequestId = '') {
  return safeAddMinor(
    safeSumMinor(read(root).requests.filter(r => r.planId === planId && r.id !== exceptRequestId && LIVE_REQUEST.includes(r.state)).map(r => mistMoneyMinor(r.amount)), '付款计划申请金额'),
    planUnrequestedPaidMinor(root, planId),
    '付款计划已占用金额',
  );
}
/** 没有付款申请却对应到计划的付款：历史补登，或审批规则前的旧付款事后对应。 */
export function planUnrequestedPaidMinor(root: Root, planId: string) {
  return safeSumMinor(read(root).payments.filter(p => p.planId === planId && !p.requestId && !paymentReversed(root, p.id)).map(p => mistMoneyMinor(p.amount)), '付款计划未申请已付金额');
}
export function planPaidMinor(root: Root, planId: string) {
  return safeSumMinor(read(root).payments.filter(p => p.planId === planId && !paymentReversed(root, p.id)).map(p => mistMoneyMinor(p.amount)), '付款计划累计已付金额');
}
/** 票据已进入付款申请但还没付的金额，避免同一张票被重复申请。 */
export function billRequestedUnpaidMinor(root: Root, billId: string, exceptRequestId = '') {
  return safeSumMinor(read(root).requests.filter(r => r.purpose === 'bill' && r.id !== exceptRequestId && (r.state === 'pending' || r.state === 'approved')).flatMap(r => r.lines).filter(l => l.billId === billId).map(l => mistMoneyMinor(l.amount)), '票据在途申请金额');
}
export type PrepaymentPlanView = PrepaymentPlan & { stage: PaymentPlanStage; requested: number; paid: number; available: number };
export function prepaymentPlans(root: Root, purchaseId?: string): PrepaymentPlanView[] {
  return read(root).plans.filter(p => !purchaseId || p.purchaseId === purchaseId).map(p => {
    const requested = planRequestedMinor(root, p.id);
    return { ...p, stage: planStage(p), requested: major(requested), paid: major(planPaidMinor(root, p.id)), available: p.state === 'active' ? major(Math.max(0, mistMoneyMinor(p.amount) - requested)) : 0 };
  }).sort((a, b) => a.purchaseCode.localeCompare(b.purchaseCode) || a.code.localeCompare(b.code));
}
export function paymentRequests(root: Root): PaymentRequest[] {
  const order: Record<PaymentRequest['state'], number> = { pending: 0, approved: 1, rejected: 2, paid: 3, cancelled: 4 };
  return [...read(root).requests].sort((a, b) => order[a.state] - order[b.state] || b.submittedAt.localeCompare(a.submittedAt));
}
/** 采购合同回读：预付款计划、已付、已抵扣与剩余待抵扣。 */
export function purchasePrepaymentReadback(root: Root, purchaseId: string) {
  const all = prepaymentPlans(root, purchaseId).filter(p => p.state === 'active'), plans = all.filter(p => p.stage === 'prepayment');
  const applied = major(purchasePrepaymentAppliedMinor(root, purchaseId)), available = major(purchasePrepaymentAvailableMinor(root, purchaseId));
  const po = (root.fulfillment?.purchases || []).find(x => x.id === purchaseId), cancelled = po?.state === 'cancelled' ? po.cancellation : undefined;
  const closed = confirmedSettlements(root, purchaseId).some(x => x.final) || !!cancelled, moves = prepaymentMoves(root).filter(m => m.purchaseId === purchaseId || m.targetPurchaseId === purchaseId);
  const transferredIn = major(purchasePrepaymentTransferredInMinor(root, purchaseId));
  return { plans, schedule: all.filter(p => p.stage !== 'prepayment'), planned: plans.reduce((n, p) => n + p.amount, 0), paid: major(purchasePrepaidMinor(root, purchaseId)) - transferredIn, transferredIn, applied,
    refunded: major(purchasePrepaymentMovedOutMinor(root, purchaseId, 'refund')), transferredOut: major(purchasePrepaymentMovedOutMinor(root, purchaseId, 'transfer')), available, residualAfterFinal: closed ? available : 0, moves,
    cancelled, refundDue: cancelled?.prepayment === 'refund' ? available : 0 };
}
/** 剩余预付处理记录（退款 / 转抵），新的在前。 */
export function prepaymentMoves(root: Root): PrepaymentMove[] { return [...read(root).prepaymentMoves].sort((a, b) => b.at.localeCompare(a.at) || b.code.localeCompare(a.code)); }
/** 目标合同尚可转入的预付空间（分）：合同开票/净额上限 − 已确认结算净额 − 当前可用预付，防止超合同净额转入制造不可核销的残余预付。 */
function purchasePrepaymentTransferRoomMinorBig(root: Root, target: { id: string; quantity: number; price: number }): bigint {
  const confirmedNetBig = confirmedSettlements(root, target.id).reduce((n, st) => n + BigInt(settlementNetMinor(st)), BigInt(0));
  return BigInt(purchaseBillingLimitMinor(root, target)) - confirmedNetBig - BigInt(purchasePrepaymentAvailableMinor(root, target.id));
}
function purchaseOrderTerminatedOrCancelling(root: Root, orderId?: string): boolean {
  if (!orderId) return false;
  const order = (root.orders || []).find(o => o.id === orderId);
  const g = order?.governance;
  return Boolean(g && (g.status === 'cancelled' || g.status === 'void' || g.cancellation?.status === 'pending'));
}
/** 可接收转抵的合同：同一供应商、同币种、已批准、未最终结算、挂钩订单未取消/作废/取消审批中，且不是来源合同。 */
export function prepaymentTransferTargets(root: Root, purchaseId: string) {
  const po = (root.fulfillment?.purchases || []).find(x => x.id === purchaseId);
  return po ? (root.fulfillment?.purchases || []).filter(x => x.id !== po.id && x.state === 'approved' && x.supplierId === po.supplierId && x.currency === po.currency && !confirmedSettlements(root, x.id).some(st => st.final) && !purchaseOrderTerminatedOrCancelling(root, x.orderId)) : [];
}
export type ClaimLike = { id: string; code: string; state: string; coordination?: { recoveries: Array<{ id: string; supplierId: string; supplierName: string; currency: string; state: string; agreed?: number; method?: string; settled?: number; settledRef?: string; settledDate?: string; settlements?: ClaimRecoverySettlement[]; events: Array<{ at: string; by: string; action: string; note: string }> }> } };
const claimsOf = (root: Root) => ((root as Root & { platform?: { claims?: ClaimLike[] } }).platform?.claims || []);
/** 某笔追偿已在应付中扣款（未冲回）的金额。 */
export function recoveryDeductedMinor(root: Root, recoveryId: string, exceptId = '') {
  return safeSumMinor(activeDeductions(root).filter(d => d.recoveryId === recoveryId && d.id !== exceptId).map(d => mistMoneyMinor(d.amount)), '追偿已扣款金额');
}
/** 可从货款中扣的追偿：工厂已同意、方式为“从货款中扣”或“组合方式”、还有未扣金额。 */
export function deductibleRecoveries(root: Root, supplierId?: string, currency?: string) {
  return claimsOf(root).filter(c => c.state !== 'Closed' && c.state !== 'Cancelled').flatMap(c => (c.coordination?.recoveries || []).filter(r => r.state === 'Agreed' && (r.method === 'deduction' || r.method === 'mixed') && (!supplierId || r.supplierId === supplierId) && (!currency || r.currency === currency)).map(r => {
    const deducted = recoveryDeductedMinor(root, r.id);
    return { claimId: c.id, claimCode: c.code, recovery: r, deducted: major(deducted), left: major(Math.max(0, mistMoneyMinor(r.agreed || 0) - deducted-recoveryOtherFulfilledMinor(r))) };
  })).filter(x => x.left > 0);
}
export function supplierDeductions(root: Root, billId?: string): SupplierDeduction[] { return read(root).deductions.filter(d => !billId || d.billId === billId).sort((a, b) => b.at.localeCompare(a.at) || b.code.localeCompare(a.code)); }
export type SettlementView = SupplierSettlement & { invoiced: number; uninvoiced: number; net: number; suggested: number; available: number; dataError?: string };
export function supplierSettlements(root: Root, purchaseId?: string): SettlementView[] {
  const order: Record<SupplierSettlement['state'], number> = { pending: 0, confirmed: 1, returned: 2, cancelled: 3, reversed: 4 };
  return read(root).settlements.filter(x => !purchaseId || x.purchaseId === purchaseId).map(x => {
    const disputes = (x.disputes || []).map((row, index) => ({ ...row, id: settlementDisputeId(x.id, index, row) }));
    try {
      const invoiced = x.state === 'confirmed' ? settlementInvoicedMinor(root, x.id) : 0, applied = confirmedPrepaymentAppliedMinor(x), netMinor = settlementNetMinor(x);
      return { ...x, disputes, invoiced: major(invoiced), uninvoiced: x.state === 'confirmed' ? major(Math.max(0, netMinor - invoiced)) : 0, net: major(netMinor - applied),
        suggested: x.state === 'pending' ? major(settlementSuggestedPrepaymentMinor(root, x)) : major(strictMinorOrZero(x.confirmation?.suggestedPrepayment, '结算建议预付金额')),
        available: x.state === 'pending' ? major(purchasePrepaymentAvailableMinor(root, x.purchaseId)) : 0 };
    } catch (err) {
      return { ...x, disputes, invoiced: 0, uninvoiced: 0, net: 0, suggested: 0, available: 0, dataError: errMessage(err) };
    }
  }).sort((a, b) => order[a.state] - order[b.state] || b.submittedAt.localeCompare(a.submittedAt));
}
/** 可登记票据时关联的结算：已确认且还有未开票金额。 */
export function invoiceableSettlements(root: Root, purchaseId: string, exceptBillId = '') {
  return confirmedSettlements(root, purchaseId).map(x => ({ settlement: x, left: major(Math.max(0, settlementNetMinor(x) - settlementInvoicedMinor(root, x.id, exceptBillId))) })).filter(x => x.left > 0);
}
/** 该合同票据是否必须关联结算：已有确认结算或已付预付时，必须关联，避免预付和结算重复形成应付。 */
export function purchaseRequiresSettlementLink(root: Root, purchaseId: string) { return confirmedSettlements(root, purchaseId).length > 0 || purchasePrepaidMinor(root, purchaseId) > 0; }
/** 主管审批收件箱：只给提交时冻结的申请快照和附件。撤回且未决定的申请不再出现。 */
export function getPayableReviews(root: Root): MistReviewTask[] {
  return read(root).requests.filter(r => !(r.state === 'cancelled' && !r.decision)).map(r => {
    const pending = r.state === 'pending' && r.tier ? pendingLevels(r) : [];
    return {
      id: 'payment:' + r.id, kind: 'payment' as const, entityId: r.id, title: `${r.code} · ${r.supplier} · ${fx(major(mistMoneyMinor(r.amount)))} ${r.currency}`,
      // 待审批时只列还差的那一级的审批人，已签完的人不再显示为可决定。
      requesterId: r.requesterId, reviewerIds: pending.length ? [...new Set(pending.flatMap(l => l.reviewerIds))] : r.reviewerIds, status: r.state === 'pending' ? 'pending' as const : r.decision?.decision === 'rejected' ? 'rejected' as const : 'approved' as const,
      submittedAt: r.submittedAt, decision: reviewDecision(r.decision?.actor, r.decision?.at, r.decision?.note), requiredPermission: PAYMENT_REQUEST_SCOPES.approve, fileIds: [...r.fileIds], target: { view: 'payment-vouchers', id: r.id }, details: [...r.snapshot.map(d => ({ ...d })), ...paymentTierDetails(r)],
    };
  });
}
const signerIds = (r: PaymentRequest) => new Set((r.approvals || []).map(a => a.actorId));
/** 还没签的级别；每级名单去掉已在本申请签过任一级的人（两级须由不同的人签）。 */
const pendingLevels = (r: PaymentRequest) => { const signed = signerIds(r); return (r.tier?.levels || []).filter(l => !(r.approvals || []).some(a => a.level === l.level && a.decision === 'approved')).map(l => ({ ...l, reviewerIds: l.reviewerIds.filter(id => !signed.has(id)) })); };
/** 审批页展示：需要哪一档、已签哪一级、还差哪一级。 */
export function paymentTierDetails(r: PaymentRequest): Array<{ label: string; value: string }> {
  if (!r.tier) return [];
  const t = r.tier, cny = fx(t.cnyAmount) + ' CNY';
  const basis = (r.currency === 'CNY' ? `申请金额 ${cny}` : `折合 ${cny}（${fx(mistMoneyMinor(r.amount) / 100)} ${r.currency} × ${t.rate}，${t.rateSource}）`)
    + (t.cumulativeCnyAmount === undefined ? '' : `；近 ${PAYMENT_TIER_WINDOW_DAYS} 天同一供应商累计 ${fx(t.cumulativeCnyAmount)} CNY（含本次）`);
  const done = (r.approvals || []).filter(a => a.decision === 'approved'), left = r.state === 'pending' ? pendingLevels(r) : [];
  return [
    { label: '审批档位', value: `${basis}；需 ${t.levels.map(l => PAYMENT_APPROVAL_LABEL[l.level]).join(' + ')}${t.firstPayment ? '（该供应商首笔付款）' : ''}` },
    { label: '审批进度', value: [done.length ? '已批：' + done.map(a => `${PAYMENT_APPROVAL_LABEL[a.level]}（${a.actor}）`).join('、') : '', left.length ? '还差：' + left.map(l => PAYMENT_APPROVAL_LABEL[l.level]).join('、') : r.state === 'pending' ? '' : '审批已结束'].filter(Boolean).join('；') || '尚未审批' },
  ];
}
/** 外币（分）× 汇率字符串 → 人民币（分），四舍五入。 */
function cnyMinorAt(amountMinor: number, rate: string) {
  assertSafeMinorInt(amountMinor, '折算金额');
  if (typeof rate !== 'string' || !/^\d+(\.\d{1,6})?$/.test(rate)) fail('折算汇率格式无效', 'DATA_INVALID');
  const [w, f = ''] = rate.split('.'), scaled = BigInt(w) * BigInt(1000000) + BigInt(f.padEnd(6, '0').slice(0, 6));
  if (scaled <= BigInt(0)) fail('折算汇率无效', 'DATA_INVALID');
  const result = (BigInt(amountMinor) * scaled + BigInt(500000)) / BigInt(1000000);
  if (result < BigInt(0) || result > MAX_MONEY_MINOR_BIG || result > MAX_SAFE_BIG) fail('折合人民币金额超出支持范围', 'DATA_INVALID');
  return Number(result);
}
const previousMonth = (month: string) => { const [y, m] = month.split('-').map(Number); return m === 1 ? `${String(y - 1).padStart(4, '0')}-12` : `${String(y).padStart(4, '0')}-${String(m - 1).padStart(2, '0')}`; };
/** 申请日的记账汇率：上月末登记的有效月末汇率；没有就拒绝，不改用更早或其他口径的汇率。 */
export function paymentRequestRate(root: Root, currency: string, date: string): { rate: string; source: string } {
  if (currency === 'CNY') {
    if (date && (typeof date !== 'string' || !isCalendarDay(date))) fail('申请日期格式无效');
    return { rate: '1', source: '人民币' };
  }
  if (typeof date !== 'string' || !isCalendarDay(date)) fail('申请日期格式无效');
  const month = previousMonth(date.slice(0, 7));
  const row = (root.fxPeriodRates || []).find(r => !r.voided && r.currency === currency && r.month === month);
  if (!row || !/^\d+(\.\d{1,6})?$/.test(row.rate) || !(Number(row.rate) > 0)) fail(`缺少 ${month} 的 ${currency} 月末汇率（申请日 ${date} 的记账汇率），无法判定付款审批档位；请财务先登记月末汇率`, 'PRECONDITION');
  return { rate: row!.rate, source: `${month} 月末汇率` };
}
/** 申请折合人民币（分）：已冻结档位的用冻结折算额；没有的按申请日记账汇率折算，缺汇率按现有规则明确拒绝，不静默少算。 */
function requestCnyMinor(root: Root, r: Pick<PaymentRequest, 'amount' | 'currency'> & { tier?: PaymentTier }, date: string) {
  if (r.tier) return mistMoneyMinor(r.tier.cnyAmount);
  const amount = mistMoneyMinor(r.amount);
  return r.currency === 'CNY' ? amount : cnyMinorAt(amount, paymentRequestRate(root, r.currency, date).rate);
}
/** 按申请金额（含同一供应商近 30 天累计）与该供应商是否已有有效付款，计算需要的审批级别与每级审批人。 */
function paymentTier(root: Root, request: Pick<PaymentRequest, 'id' | 'amount' | 'currency' | 'supplierId' | 'requesterId'>, date: string, c: MistContext): PaymentTier {
  const amount = mistMoneyMinor(request.amount), rate = paymentRequestRate(root, request.currency, date);
  const cny = request.currency === 'CNY' ? amount : cnyMinorAt(amount, rate.rate);
  // 拆单防范（M5）：撤回、退回的不计；窗口按提交日，含申请日当天共 30 天。
  const from = addDays(date, 1 - PAYMENT_TIER_WINDOW_DAYS);
  const cumulative = safeAddMinor(
    cny,
    safeSumMinor(
      read(root).requests.filter(r => r.id !== request.id && r.supplierId === request.supplierId && LIVE_REQUEST.includes(r.state))
        .map(r => ({ r, day: platformBusinessDate(r.submittedAt) })).filter(x => x.day >= from && x.day <= date)
        .map(x => requestCnyMinor(root, x.r, x.day)),
      '近 30 天累计付款申请金额',
    ),
    '近 30 天累计付款申请金额',
  );
  const firstPayment = !read(root).payments.some(p => p.supplierId === request.supplierId && !paymentReversed(root, p.id));
  const levels: PaymentApprovalLevel[] = [cumulative > PAYMENT_TIER_LIMIT_CNY_MINOR ? 'pay_gt5' : 'pay_lt5', ...(firstPayment ? ['pay_new_supplier' as const] : [])];
  const routed = (ids?: string[]) => [...new Set((ids || []).filter(id => id !== request.requesterId))];
  const tier: PaymentTier = { cnyAmount: major(cny), cumulativeCnyAmount: major(cumulative), rate: rate.rate, rateSource: rate.source, firstPayment, levels: levels.map(level => {
    const reviewerIds = routed(c.authority?.paymentTierReviewerIds?.[level]);
    if (!reviewerIds.length) fail(`当前没有可审批「${PAYMENT_APPROVAL_LABEL[level]}」的审批人，请联系管理员配置部门主管或授予该档审批权限`, 'PRECONDITION');
    return { level, reviewerIds };
  }) };
  // H1：两级按原路由只能由同一人签时，每级再放入其他当前合格持有该档权限的人（任一人可签）；无冲突时不改原路由。
  if (levels.length > 1 && new Set(tier.levels.flatMap(l => l.reviewerIds)).size < 2) {
    const alternates = (c.authority as PaymentTierAuthority | undefined)?.paymentTierAlternateIds || {};
    for (const l of tier.levels) l.reviewerIds = [...new Set([...l.reviewerIds, ...routed(alternates[l.level])])];
  }
  return tier;
}
/** 多级审批须能由不同的人各签一级（申请人已排除）：仍只有同一人能签全部级别时拒绝提交，指出缺哪一级。 */
function assertDistinctReviewers(root: Root, tier: PaymentTier, c: MistContext) {
  if (tier.levels.length < 2) return;
  const everyone = new Set(tier.levels.flatMap(l => l.reviewerIds));
  if (everyone.size >= tier.levels.length) return;
  const only = [...everyone][0], name = c.members?.find(m => m.id === only)?.name || root.members?.find(m => m.userId === only)?.name || '同一位审批人';
  const missing = tier.levels.filter(l => !l.reviewerIds.some(id => id !== only)).map(l => `「${PAYMENT_APPROVAL_LABEL[l.level]}」`);
  fail(`本次付款需要 ${tier.levels.map(l => PAYMENT_APPROVAL_LABEL[l.level]).join(' + ')} 两级审批，须由不同的人各签一级；当前只有 ${name} 能审批，缺少第二位审批人。请联系管理员为另一位领导授予${missing.join('或')}审批权限`, 'PRECONDITION');
}
/** 决定时此刻仍被服务端重建为该级审批人（原路由或冲突时的其他合格审批人）。 */
const currentTierReviewers = (c: MistContext, level: PaymentApprovalLevel) => [...(c.authority?.paymentTierReviewerIds?.[level] || []), ...((c.authority as PaymentTierAuthority | undefined)?.paymentTierAlternateIds?.[level] || [])];
/** 统一解析待审付款申请各待签级的有效审批人（单级冻结全员失活时启用该级实时接替审批人，严格排除申请人与已签人）。 */
export function effectivePaymentRequestReviewers(request: PaymentRequest, authority?: MistContext['authority']): { reviewerIds: string[]; fallbackActive: boolean } {
  const signed = signerIds(request);
  const left = request.tier ? pendingLevels(request) : [];
  if (!left.length) return resolveEffectiveReviewers(request.reviewerIds, [], { excludedIds: [request.requesterId, ...signed] });
  const merged: string[] = [];
  let fallbackActive = false;
  for (const l of left) {
    const res = resolveEffectiveReviewers(l.reviewerIds, currentTierReviewers({ authority } as MistContext, l.level), { excludedIds: [request.requesterId, ...signed] });
    if (res.fallbackActive) fallbackActive = true;
    for (const id of res.reviewerIds) if (!merged.includes(id)) merged.push(id);
  }
  return { reviewerIds: merged, fallbackActive };
}

function event(root: Root, c: MistContext, entityId: string, message: string, recipientIds: string[] = []) {
  root.events.unshift({ id: c.id(), entityType: 'payable', entityId, actor: c.actorName, at: c.now, text: message, fileIds: [] });
  notifyMist(root,c,{title:message,detail:c.actorName,target:{view:'payment-vouchers',section:'payables',id:entityId},category:'general'},recipientIds);
}
function files(root: Root, value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) fail('附件格式无效');
  return [...new Set(value.map(id => { const v = text(id, '附件'); if (!root.files.some(f => f.id === v)) fail('附件不存在，请重新上传'); return v; }))];
}
/** 金额展示：千分位、两位小数（审批材料、提示与流水统一）。 */
const fx = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const nextPayableCode = (prefix: string, existing: Array<{ code: string }>, now: string) => nextCode(prefix, existing, now);
const nextCode = (prefix: string, existing: Array<{ code: string }>, now: string) => {
  if (prefix === 'PAY' || prefix === 'PM') return nextDayCode(prefix, existing.map(r => r.code), now, 2);
  return nextMonthCode(prefix, existing.map(r => r.code), now, 3);
};
function assertBillAllocatable(bill: SupplierBill, supplierId: string, currency: string) {
  if (bill.state === 'void') fail(`${bill.code} 已作废，不能分配付款`, 'PRECONDITION');
  if (billHeld(bill)) fail(`${bill.code} 还在等待关联已确认结算，暂不能分配付款`, 'PRECONDITION');
  if (bill.supplierId !== supplierId) fail(`${bill.code} 不是该供应商的票据，不能分配`);
  if (bill.currency !== currency) fail(`${bill.code} 币种为 ${bill.currency}，与付款币种 ${currency} 不同；当前不做汇率换算`);
}
function planAllocations(root: Root, supplierId: string, currency: string, availableMinor: number, input: unknown, exceptRequestId = ''): Array<{ bill: SupplierBill; amount: number }> {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 100) fail('分配明细格式无效');
  const s = ledger(root); let left = availableMinor; const seen = new Set<string>();
  const planned: Array<{ bill: SupplierBill; amount: number }> = [];
  for (const row of input as AllocationInput) {
    const billId = text(row?.billId, '应付票据'); if (seen.has(billId)) fail('同一张票据在本次分配中重复出现'); seen.add(billId);
    const bill = s.bills.find(b => b.id === billId) || fail('应付票据不存在', 'NOT_FOUND');
    assertBillAllocatable(bill, supplierId, currency);
    const amount = minor(row.amount, '分配金额');
    const open = billOpenMinor(root, bill);
    if (amount > open) fail(`${bill.code} 分配金额超过未付余额`);
    const room = open - billRequestedUnpaidMinor(root, bill.id, exceptRequestId);
    if (amount > room) fail(`${bill.code} 可分配金额 ${fx(major(Math.max(0, room)))} ${bill.currency}（未付余额扣除待付申请），本次分配超出`);
    if (amount > left) fail('分配合计超过这笔付款的未分配金额');
    planned.push({ bill, amount });
    left -= amount;
  }
  return planned;
}
function allocate(root: Root, c: MistContext, payment: SupplierPayment, input: unknown, exceptRequestId = '') {
  const s = ledger(root);
  const unallocatedMinor = supplierPaymentUnallocatedMinor(root, payment);
  const planned = planAllocations(root, payment.supplierId, payment.currency, unallocatedMinor, input, exceptRequestId);
  const plannedSum = planned.reduce((sum, row) => sum + row.amount, 0);
  const isFinalClearing = planned.length > 0 && (
    (unallocatedMinor > 0 && plannedSum === unallocatedMinor)
    || planned.every(row => row.amount > 0 && row.amount === billOpenMinor(root, row.bill))
  );
  if (!isFinalClearing && s.allocations.length + planned.length > 50000) fail('应付付款分配台账已达上限（最多 50000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
  for (const row of planned) {
    s.allocations.push({ id: c.id(), supplierPaymentId: payment.id, billId: row.bill.id, amount: major(row.amount), currency: payment.currency, at: c.now, actor: c.actorName });
  }
  return planned.length;
}

function supplierInvoiceType(value:unknown):SupplierInvoiceType|undefined{
 if(value===undefined||value===null||value==='')return undefined;
 if(typeof value!=='string'||!Object.prototype.hasOwnProperty.call(SUPPLIER_INVOICE_TYPES,value))fail('发票类型无效');return value as SupplierInvoiceType;
}
export function billRebateLock(root:Root,billId:string):string|undefined{
 const claims=(root.exportRebate?.claims||[]).filter(row=>row.state!=='withdrawn'&&row.lines.some(line=>line.billId===billId));
 return claims.length?`票据已用于退税申报 ${claims.map(c=>c.code).join('、')}，请先处理原申报`:undefined;
}
function invoiceOriginals(invoiceType:SupplierInvoiceType|undefined,currency:string,fileIds:string[]){
 if(invoiceType==='vat-special'&&currency!=='CNY')fail('增值税专票须按人民币登记');
 if(invoiceType==='vat-special'&&!fileIds.length)fail('请上传增值税专票原件');
}

export function applyPayablesCommand(root: Root, command: PayablesCommand, c: MistContext): { id: string; applied?: number } {
  if (!command || typeof command.type !== 'string' || !isRecord(command.payload)) fail('操作格式无效');
  const hadPayables = Object.prototype.hasOwnProperty.call(root, 'payables') && root.payables !== undefined;
  const optKeys = ['plans', 'requests', 'reversals', 'settlements', 'deductions', 'prepaymentMoves'] as const;
  const prevOptKeys = hadPayables && root.payables
    ? Object.fromEntries(optKeys.map(k => [k, Object.prototype.hasOwnProperty.call(root.payables, k) && (root.payables as any)[k] !== undefined]))
    : null;
  try {
    return applyPayablesCommandInner(root, command, c);
  } catch (err) {
    if (!hadPayables) {
      delete (root as any).payables;
    } else if (prevOptKeys && root.payables) {
      for (const k of optKeys) {
        if (!prevOptKeys[k] && Array.isArray((root.payables as any)[k]) && (root.payables as any)[k].length === 0) {
          delete (root.payables as any)[k];
        }
      }
    }
    throw err;
  }
}

function applyPayablesCommandInner(root: Root, command: PayablesCommand, c: MistContext): { id: string; applied?: number } {
  const today = platformBusinessDate(c.now), s = ledger(root), p = command.payload as any;
  switch (command.type) {
    case 'payable.disposal.review': {
      const row=root.fulfillment.stockMovements.find(m=>m.id===text(p.returnId,'隔离退回')) || fail('隔离退回不存在','NOT_FOUND'), d=row.quarantineDisposition;
      if(!d || d.decision==='release' || !row.quarantinedQuantity)fail('该批次尚无退供或报废记录');
      if(d!.financeReviews?.some(r=>!r.reversed))fail('该批次已核对','CONFLICT');
      const decision=d!.recoveryDecision||d!.noRecoveryDecision;
      if(!decision)fail('请先由负责人确认追偿或不追偿');
      const stock=root.fulfillment.stock.find(x=>x.id===row.stockId), purchase=root.fulfillment.purchases.find(x=>x.id===stock?.purchaseId);
      if(!purchase||!stock?.receiptId||!!disposalReviewBlocker(root,{purchaseId:purchase.id,receiptId:stock.receiptId}))fail('请先核对该批次对应的已确认结算');
      if(!c.actorId?.trim())fail('缺少财务经办人');
      if(c.actorId===decision!.actorId)fail('负责人不能复核自己的追偿决定','FORBIDDEN');
      if((d!.financeReviews?.length??0)>=200)fail('该隔离料财务核对记录已达上限（最多 200 条），请联系管理员处理','LIMIT_EXCEEDED');
      const evidence=text(p.evidence,'退料核对依据',true,1000),id=c.id();
      (d!.financeReviews ||= []).push({id,outcome:d!.recoveryDecision?'recovery':'noRecovery',evidence,actorId:c.actorId!,actor:c.actorName,at:c.now});
      event(root,c,purchase.id,`隔离料财务核对：${d!.decision==='scrap'?'报废':'退供'} ${row.quarantinedQuantity} ${stock!.unit}，${d!.recoveryDecision?`追偿 ${d!.recoveryDecision.amount} ${d!.recoveryDecision.currency}`:'确认无补偿；原结算不变'}`);
      return {id};
    }
    case 'payable.disposal.reverse': {
      const row=root.fulfillment.stockMovements.find(m=>m.id===text(p.returnId,'隔离退回')) || fail('隔离退回不存在','NOT_FOUND');
      const review=row.quarantineDisposition?.financeReviews?.find(r=>r.id===text(p.reviewId,'财务核对')) || fail('财务核对不存在','NOT_FOUND');
      if(review!.reversed)fail('该核对已撤回','CONFLICT');if(!c.actorId?.trim())fail('缺少财务经办人');
      review!.reversed={actorId:c.actorId!,actor:c.actorName,at:c.now,reason:text(p.reason,'撤回原因',true,1000)};
      event(root,c,row.stockId,'撤回隔离料财务核对');return {id:review!.id};
    }
    case 'payable.bill.register': {
      const supplierId = text(p.supplierId, '供应商'), invoiceNo = text(p.invoiceNo, '供应商发票号', true, 80), invoiceDate = day(p.invoiceDate, '发票日期');
      if (invoiceDate > today) fail('发票日期不能在未来');
      const currency = text(p.currency, '币种', true, 3).toUpperCase(); if (!/^[A-Z]{3}$/.test(currency)) fail('币种无效');
      const invoiceType = supplierInvoiceType(p.invoiceType);
      const amount = minor(p.amount, '价税合计');
      if (invoiceType === 'vat-special' && (typeof p.taxAmount !== 'number' || !Number.isFinite(p.taxAmount))) fail('增值税专票须明确填写税额');
      const tax = invoiceType === 'vat-special'
        ? minor(p.taxAmount, '税额', true)
        : (p.taxAmount === undefined || p.taxAmount === null ? 0 : minor(p.taxAmount, '税额', true));
      if (currency !== 'CNY' && tax > 0) fail('仅人民币票据可登记中国增值税进项税额，外币票据税额须为 0');
      if (tax > amount) fail('税额不能大于价税合计');
      if (tax === amount) fail('税额必须小于价税合计');
      if (s.bills.some(b => b.state === 'open' && b.supplierId === supplierId && key(b.invoiceNo) === key(invoiceNo))) fail(`该供应商的发票号 ${invoiceNo} 已登记过，请核对是否重复`, 'CONFLICT');
      if (!Array.isArray(p.lines) || !p.lines.length || p.lines.length > 50) fail('请至少选择一张来源合同，并写明本票对应金额');
      const purchases = root.fulfillment?.purchases || [], seen = new Set<string>(); let sum = 0; let supplier = '';
      const lines: SupplierBillLine[] = (p.lines as Array<{ purchaseId: string; amount: number; settlementId?: string; awaitingSettlement?: boolean }>).map(row => {
        const purchaseId = text(row?.purchaseId, '来源合同'); if (seen.has(purchaseId)) fail('同一张合同在本票中重复出现'); seen.add(purchaseId);
        const po = purchases.find(x => x.id === purchaseId) || fail('来源合同不存在', 'NOT_FOUND');
        if (po.state !== 'approved') fail(`${po.code} 尚未批准，不能登记供应商票据`, 'PRECONDITION');
        if (po.supplierId !== supplierId) fail(`${po.code} 不是该供应商的合同`);
        if (po.currency !== currency) fail(`${po.code} 币种为 ${po.currency}，与票据币种 ${currency} 不同`);
        const m = minor(row.amount, po.code + ' 对应金额');
        if (BigInt(m) + BigInt(purchaseInvoicedMinor(root, po.id)) > BigInt(purchaseContractMinor(po))) fail(`${po.code} 累计登记票据金额会超过合同金额，请核对或先走合同变更`);
        let link: Pick<SupplierBillLine, 'settlementId' | 'settlementCode' | 'awaitingSettlement'> = {};
        if (row.settlementId) {
          const st = s.settlements.find(x => x.id === text(row.settlementId, '关联结算')) || fail('关联结算不存在', 'NOT_FOUND');
          if (st.purchaseId !== po.id) fail(`${st.code} 不属于 ${po.code}`);
          if (st.state !== 'confirmed') fail(`${st.code} 尚未经财务确认，不能关联票据`, 'PRECONDITION');
          const left = settlementNetMinor(st) - settlementInvoicedMinor(root, st.id);
          if (m > left) fail(`${st.code} 未开票金额 ${fx(major(Math.max(0, left)))} ${st.currency}，本票对应金额超出；同一笔结算不能重复开票`);
          link = { settlementId: st.id, settlementCode: st.code };
        } else if (row.awaitingSettlement === true) {
          // 发票先于结算到达：先登记、暂挂，结算确认后再关联；暂挂期间不能申请付款。
          if (confirmedSettlements(root, po.id).some(x => x.final)) fail(`${po.code} 已完成最终结算，请关联已有结算`, 'PRECONDITION');
          link = { awaitingSettlement: true };
        } else if (row.awaitingSettlement !== undefined && row.awaitingSettlement !== false) fail('暂挂标记无效');
        else if (purchaseRequiresSettlementLink(root, po.id)) fail(`${po.code} 已有已确认结算或已付预付款，票据须关联已确认结算；结算还没确认时可先登记为“待关联结算”`, 'PRECONDITION');
        else {
          const accepted = purchaseAcceptedMinor(root, po);
          if (accepted !== null && BigInt(m) + BigInt(purchaseInvoicedMinor(root, po.id)) > BigInt(accepted)) fail(`${po.code} 已验收货值 ${fx(major(accepted))} ${po.currency}，累计票额会超出；请核对票面，或登记为“待关联结算”，按实收结算确认后再付款`, 'PRECONDITION');
        }
        if (BigInt(m) + BigInt(purchaseInvoicedMinor(root, po.id)) > BigInt(purchaseBillingLimitMinor(root, po))) fail(`${po.code} 累计票据金额超过确认扣款后的结算净额`);
        sum = safeAddMinor(sum, m, '票据各合同对应金额合计'); supplier = po.supplier;
        return { purchaseId: po.id, purchaseCode: po.code, kind: po.kind, amount: major(m), ...link };
      });
      if (sum !== amount) fail('各合同对应金额合计必须等于价税合计');
      const due = day(p.due, '到期日'), dueBasis = text(p.dueBasis, '到期日依据', true, 500);
      if (due < invoiceDate) fail('到期日不能早于发票日期');
      const terms = [...new Set(lines.map(l => purchases.find(x => x.id === l.purchaseId)!.terms).filter(Boolean))];
      const id = c.id(), fileIds = files(root, p.fileIds); invoiceOriginals(invoiceType, currency, fileIds);
      if (s.bills.length >= 20000) fail('应付票据台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      s.bills.push({ ...(invoiceType?{invoiceType,invoiceTypeHistory:[{invoiceType,fileIds:[...fileIds],reason:'票据登记',at:c.now,actor:c.actorName,actorId:c.actorId}]}:{}),id, code: nextCode('AP', s.bills, c.now), supplierId, supplier, invoiceNo, invoiceDate, currency, amount: major(amount), taxAmount: major(tax), taxRate: text(p.taxRate, '税率', false, 40), lines, terms, due, dueBasis, fileIds, note: text(p.note, '备注', false), state: 'open', registeredAt: c.now, registeredBy: c.actorName });
      event(root, c, id, `登记供应商票据 ${invoiceNo}（${supplier}）`);
      return { id };
    }
    case 'payable.bill.classify': {
      const bill=s.bills.find(row=>row.id===text(p.id,'应付票据'))||fail('应付票据不存在','NOT_FOUND');
      if(!c.actorId?.trim())fail('票种核对需要真实操作账号','FORBIDDEN');
      if(bill.state==='void')fail('已作废票据不能核对票种','PRECONDITION');
      const lock=billRebateLock(root,bill.id);if(lock)fail(lock,'PRECONDITION');
      const invoiceType=supplierInvoiceType(p.invoiceType)||fail('请选择发票类型'),reason=text(p.reason,'核对依据',true,1000),fileIds=files(root,p.fileIds);
      if (invoiceType === 'vat-special') {
        if (typeof bill.taxAmount !== 'number' || !Number.isFinite(bill.taxAmount)) fail('增值税专票须明确填写税额');
        const taxMinor = minor(bill.taxAmount, '税额', true);
        const grossMinor = mistMoneyMinor(bill.opening?.originalAmount ?? bill.amount);
        if (taxMinor > grossMinor) fail('税额不能大于价税合计');
        if (taxMinor === grossMinor) fail('税额必须小于价税合计');
      }
      invoiceOriginals(invoiceType,bill.currency,fileIds);
      if ((bill.invoiceTypeHistory?.length ?? 0) >= 200) fail('单张票据票种核对记录已达上限（最多 200 条）', 'LIMIT_EXCEEDED');
      bill.invoiceTypeHistory||=[];bill.invoiceTypeHistory.push({previousType:bill.invoiceType,invoiceType,fileIds,reason,at:c.now,actor:c.actorName,actorId:c.actorId});
      bill.invoiceType=invoiceType;bill.fileIds=[...new Set([...bill.fileIds,...fileIds])];
      event(root,c,bill.id,`核对票种：${SUPPLIER_INVOICE_TYPES[invoiceType]} · ${reason}`);return{id:bill.id};
    }
    case 'payable.bill.void': {
      const bill = s.bills.find(b => b.id === text(p.id, '应付票据')) || fail('应付票据不存在', 'NOT_FOUND');
      if (bill.state === 'void') fail('该票据已作废', 'PRECONDITION');
      const rebateLock=billRebateLock(root,bill.id);if(rebateLock)fail(rebateLock,'PRECONDITION');
      if (billPaidMinor(root, bill.id) > 0) fail('该票据已有付款分配，请先冲回分配或付款并写明原因，再作废', 'PRECONDITION');
      if (billRequestedUnpaidMinor(root, bill.id) > 0) fail('该票据有待审批或已批准未付的付款申请，请先撤回申请', 'PRECONDITION');
      if (billDeductedMinor(root, bill.id) > 0) fail('该票据已登记索赔扣款，请先冲回扣款再作废', 'PRECONDITION');
      if ((root.fxRevaluations || []).some(rv => !rv.voided && (rv.lines || []).some(l => l.kind === 'payable' && l.refId === bill.id))) fail('该应付票据已纳入未作废的期末调汇，请先作废对应期末调汇再作废票据', 'PRECONDITION');
      const reason = text(p.reason, '作废原因', true, 500);
      const affectedSettlementIds = connectedSettlementIds(root, bill.lines.map(l => l.settlementId).filter(Boolean) as string[]);
      if (affectedSettlementIds.size > 0) {
        const closedSnapshots = snapshotClosedSiblings(root, bill.id, affectedSettlementIds);
        const prevState = bill.state;
        try {
          bill.state = 'void';
          assertClosedSiblingsUnchanged(root, closedSnapshots, '作废票据');
          for (const other of s.bills) {
            if (other.id === bill.id || other.state !== 'open') continue;
            if (!other.lines.some(l => l.settlementId && affectedSettlementIds.has(l.settlementId))) continue;
            const committed = BigInt(billPaidMinor(root, other.id))
              + BigInt(billPrepaymentCreditMinor(root, other))
              + BigInt(billAdvanceCreditMinor(root, other))
              + BigInt(billDeductedMinor(root, other.id))
              + BigInt(billRequestedUnpaidMinor(root, other.id));
            if (committed > BigInt(mistMoneyMinor(other.amount))) {
              fail(`作废后结算预付或先付抵扣将转至 ${other.code} 并导致超付，请先冲回相关付款、扣款或撤回付款申请再作废`, 'PRECONDITION');
            }
          }
        } catch (err) {
          bill.state = prevState;
          throw err;
        }
      }
      bill.state = 'void'; bill.voided = { at: c.now, actor: c.actorName, reason };
      event(root, c, bill.id, `作废供应商票据 ${bill.invoiceNo}`);
      return { id: bill.id };
    }
    case 'payable.payment.register': {
      if (p.requestId === undefined || p.requestId === null || p.requestId === '') fail('所有付款须先提交付款申请并经主管批准，再按已批准申请登记实付', 'PRECONDITION');
      const request = s.requests.find(r => r.id === text(p.requestId, '付款申请')) || fail('付款申请不存在', 'NOT_FOUND');
      if (request.state === 'paid') fail(`${request.code} 已登记实付，请勿重复登记`, 'CONFLICT');
      if (request.state !== 'approved') fail(`${request.code} 尚未经主管批准，不能付款`, 'PRECONDITION');
      if (request.purpose === 'prepayment') {
        const po = request.purchaseId ? (root.fulfillment?.purchases || []).find(x => x.id === request.purchaseId) : undefined;
        if (!po || po.state !== 'approved') fail(`${request.purchaseCode || request.code} 关联采购合同不在已批准状态，不能登记预付款`, 'PRECONDITION');
        if (confirmedSettlements(root, po.id).some(x => x.final)) fail(`${po.code} 已完成最终结算，不能再登记预付款`, 'PRECONDITION');
        const plan = request.planId ? s.plans.find(x => x.id === request.planId) : undefined;
        if (!plan || plan.state !== 'active') fail(`${plan?.code || request.code} 关联付款计划已取消或不存在，不能登记预付款`, 'PRECONDITION');
      }
      if (request.purpose === 'settlement') {
        const st = request.settlementId ? s.settlements.find(x => x.id === request.settlementId) : undefined;
        if (!st || st.state !== 'confirmed') fail(`${request.settlementCode || request.code} 关联结算不在已确认状态，不能登记先付款`, 'PRECONDITION');
        const room = settlementAdvanceRoomMinor(root, st.id, request.id);
        if (mistMoneyMinor(request.amount) > room) {
          fail(`${request.settlementCode || request.code} 剩余可按结算先付余额不足（当前可付 ${major(room).toFixed(2)} ${request.currency}），请撤回申请并核对关联票据或已有先付`, 'PRECONDITION');
        }
      }
      // M4：分档规则生效前批准的申请没有冻结档位，不能绕过分档付款；不在读取时改写状态，由申请人撤回后重新提交审批。
      if (!request.tier) fail(`${request.code} 在付款审批分档规则生效前批准，须由申请人撤回后重新提交审批`, 'PRECONDITION');
      const date = day(p.date, '付款日期'); if (date > today) fail('付款日期不能在未来');
      if (request.decision && date < platformBusinessDate(request.decision.at)) fail('付款日期不能早于主管批准日期');
      const amount = minor(p.amount, '付款金额');
      if (amount !== mistMoneyMinor(request.amount)) fail('实付金额须与已批准申请一致；金额不同请撤回申请并重新提交审批');
      if (p.currency !== undefined && text(p.currency, '币种', true, 3).toUpperCase() !== request.currency) fail('币种与已批准申请不一致');
      if (p.supplierId !== undefined && text(p.supplierId, '收款供应商') !== request.supplierId) fail('收款供应商与已批准申请不一致');
      if (!request.payee) fail(`${request.code} 审批时未冻结收款账户，请撤回申请，在供应商档案登记收款账户后重新提交审批`, 'PRECONDITION');
      if (supplierPayee(root as any, request.supplierId, request.currency)?.accountId !== request.payee.accountId) fail('供应商收款账户在申请后已变更，请撤回申请，按新账户重新提交审批', 'PRECONDITION');
      const reference = text(p.reference, '银行流水号 / 参考号', true, 120);
      if (s.payments.some(x => x.supplierId === request.supplierId && key(x.reference) === key(reference) && !paymentReversed(root, x.id))) fail(`流水号 ${reference} 已登记过这家供应商的付款，请核对是否重复`, 'CONFLICT');
      const input = Array.isArray(p.allocations) ? p.allocations as AllocationInput : [];
      if (request.purpose === 'prepayment' && input.length) fail('预付款挂在合同上，等结算确认后抵扣，不能分配到票据');
      if (request.purpose === 'settlement' && input.length) fail('按结算先付的款等供应商票据到后自动抵到关联票据，不能直接分配');
      if (request.purpose === 'bill') {
        const want = new Map(request.lines.map(l => [l.billId, mistMoneyMinor(l.amount)]));
        if (input.length !== want.size || input.some(r => want.get(r?.billId) !== minor(r?.amount, '分配金额'))) fail('付款分配须与已批准申请的票据和金额一致');
      }
      const plannedAllocations = request.purpose === 'bill' ? planAllocations(root, request.supplierId, request.currency, amount, input, request.id) : [];
      const account = payingAccount(root, p.accountId, request.currency, date, amount);
      const fileIds = files(root, p.fileIds);
      const note = text(p.note, '备注', false);
      const id = c.id(), paymentId = c.id(), code = nextCode('PAY', root.payments, c.now);
      const affectedSettlementIds = request.purpose === 'settlement' && request.settlementId
        ? connectedSettlementIds(root, [request.settlementId])
        : new Set<string>();
      const closedSnapshots = affectedSettlementIds.size > 0
        ? snapshotClosedSiblings(root, '', affectedSettlementIds)
        : [];
      const isFinalBillClearing = request.purpose === 'bill'
        && plannedAllocations.length > 0
        && plannedAllocations.every(row => row.amount > 0 && row.amount === billOpenMinor(root, row.bill));
      const isFinalSettlementClearing = request.purpose === 'settlement'
        && Boolean(request.settlementId)
        && amount > 0
        && amount === settlementAdvanceRoomMinor(root, request.settlementId!, request.id);
      const isFinalPrepaymentClearing = request.purpose === 'prepayment'
        && Boolean(request.planId)
        && amount > 0
        && (() => {
          const plan = s.plans.find(x => x.id === request.planId);
          return Boolean(plan && BigInt(planPaidMinor(root, plan.id)) + BigInt(amount) >= BigInt(mistMoneyMinor(plan.amount)));
        })();
      const isFinalRequestSettlement = isFinalBillClearing || isFinalSettlementClearing || isFinalPrepaymentClearing;
      if (!isFinalRequestSettlement && s.payments.length >= 20000) fail('供应商付款记录已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      root.payments.push({ id: paymentId, code, date, payee: request.supplier, amount: major(amount), currency: request.currency, ref: reference, ...account } as MistPayment);
      const payment: SupplierPayment = { id, paymentId, code, supplierId: request.supplierId, supplier: request.supplier, date, amount: major(amount), currency: request.currency, reference, fileIds, note, createdAt: c.now, actor: c.actorName, requestId: request.id, purpose: request.purpose, ...(request.purpose === 'prepayment' ? { purchaseId: request.purchaseId, planId: request.planId } : request.purpose === 'settlement' ? { purchaseId: request.purchaseId, settlementId: request.settlementId } : request.planId ? { planId: request.planId } : {}) };
      s.payments.push(payment);
      if (affectedSettlementIds.size > 0) {
        try {
          assertClosedSiblingsUnchanged(root, closedSnapshots, '登记按结算先付');
          for (const other of s.bills) {
            if (other.state !== 'open') continue;
            if (!other.lines.some(l => l.settlementId && affectedSettlementIds.has(l.settlementId))) continue;
            const committed = BigInt(billPaidMinor(root, other.id))
              + BigInt(billPrepaymentCreditMinor(root, other))
              + BigInt(billAdvanceCreditMinor(root, other))
              + BigInt(billDeductedMinor(root, other.id))
              + BigInt(billRequestedUnpaidMinor(root, other.id));
            if (committed > BigInt(mistMoneyMinor(other.amount))) {
              fail(`登记按结算先付后关联票据 ${other.code} 的已付、抵扣与待付申请合计将超过票面金额，请先撤回申请或冲回已有付款`, 'PRECONDITION');
            }
          }
        } catch (err) {
          s.payments.pop();
          root.payments.pop();
          throw err;
        }
      }
      if (!isFinalBillClearing && s.allocations.length + plannedAllocations.length > 50000) {
        s.payments.pop();
        root.payments.pop();
        fail('应付付款分配台账已达上限（最多 50000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      }
      for (const row of plannedAllocations) {
        s.allocations.push({ id: c.id(), supplierPaymentId: payment.id, billId: row.bill.id, amount: major(row.amount), currency: payment.currency, at: c.now, actor: c.actorName });
      }
      const applied = plannedAllocations.length;
      request.state = 'paid'; request.supplierPaymentId = id; request.paymentHistory.push(id);
      // 实付为银行已付事实，不因当前冻结拒登；在登记事件中保留当时的冻结原因。
      const held = relationHoldReason(root, { supplierId: request.supplierId });
      event(root,c,id,`按付款申请 ${request.code} 登记${request.purpose === 'prepayment' ? '预付款' : request.purpose === 'settlement' ? `按结算 ${request.settlementCode} 先付（发票未到）` : '供应商付款'} ${code}（${request.supplier}）${held ? `；登记时：${held}` : ''}`,[request.requesterId,...(request.purchaseId?notificationOwners(root,'procurement',request.purchaseId):request.lines.flatMap(line=>s.bills.find(b=>b.id===line.billId)?.lines.flatMap(l=>notificationOwners(root,'procurement',l.purchaseId))??[]))]);
      return { id, applied };
    }
    case 'payable.plan.register': {
      const po = (root.fulfillment?.purchases || []).find(x => x.id === text(p.purchaseId, '来源合同')) || fail('来源合同不存在', 'NOT_FOUND');
      if (po.state !== 'approved') fail(`${po.code} 尚未批准，不能登记付款计划`, 'PRECONDITION');
      const stage: PaymentPlanStage = p.stage === undefined ? 'prepayment' : (['prepayment', 'progress', 'final'] as const).includes(p.stage) ? p.stage : fail('付款计划类型无效');
      if (stage === 'prepayment') {
        assertPrepaymentSupplierAvailable(root, po.supplierId, c.now, po.supplier);
      }
      const amount = minor(p.amount, PLAN_STAGE_LABEL[stage] + '金额'), trigger = text(p.trigger, '付款触发条件', true, 500), basis = text(p.basis, '合同条款依据', true, 500);
      const due = p.due ? day(p.due, '计划付款日') : '';
      const planned = safeSumMinor(s.plans.filter(x => x.purchaseId === po.id && x.state === 'active').map(x => mistMoneyMinor(x.amount)), '合同付款计划合计');
      if (BigInt(planned) + BigInt(amount) > BigInt(purchaseBillingLimitMinor(root, po))) fail(`${po.code} 付款计划合计会超过合同金额或确认扣款后的净额`);
      const id = c.id(), code = nextCode('PPL', s.plans, c.now);
      if (s.plans.length >= 10000) fail('付款计划台账已达上限（最多 10000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      s.plans.push({ stage, id, code, purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier, currency: po.currency, amount: major(amount), trigger, basis, due, note: text(p.note, '备注', false), state: 'active', registeredAt: c.now, registeredBy: c.actorName });
      event(root, c, id, `登记 ${po.code} ${PLAN_STAGE_LABEL[stage]}计划 ${code}（${fx(major(amount))} ${po.currency}）`);
      return { id };
    }
    case 'payable.plan.cancel': {
      const plan = s.plans.find(x => x.id === text(p.id, '付款计划')) || fail('付款计划不存在', 'NOT_FOUND');
      if (plan.state !== 'active') fail('该计划已取消', 'PRECONDITION');
      if (planRequestedMinor(root, plan.id) > 0) fail('该计划已有付款申请或已付款，请先撤回申请或冲回付款', 'PRECONDITION');
      const reason = text(p.reason, '取消原因', true, 500);
      plan.state = 'cancelled'; plan.cancelled = { at: c.now, actor: c.actorName, reason };
      event(root, c, plan.id, `取消${PLAN_STAGE_LABEL[planStage(plan)]}计划 ${plan.code}`);
      return { id: plan.id };
    }
    case 'payable.request.submit': {
      if (!c.actorId?.trim()) fail('无法识别申请人', 'FORBIDDEN');
      const reason = text(p.reason, '申请说明', true, 1000), fileIds = files(root, p.fileIds), money = (m: number, cur: string) => fx(major(m)) + ' ' + cur;
      const reviewerIds: string[] = [];
      const id = c.id(), code = nextCode('PR', s.requests, c.now);
      let request: PaymentRequest;
      if (p.purpose === 'prepayment') {
        const plan = s.plans.find(x => x.id === text(p.planId, '预付款计划')) || fail('预付款计划不存在', 'NOT_FOUND');
        if (plan.state !== 'active') fail(`${plan.code} 已取消，不能申请付款`, 'PRECONDITION');
        if (planStage(plan) !== 'prepayment') fail(`${plan.code} 是${PLAN_STAGE_LABEL[planStage(plan)]}计划，须在供应商票据到后按票据申请付款`, 'PRECONDITION');
        const po = (root.fulfillment?.purchases || []).find(x => x.id === plan.purchaseId) || fail('来源合同不存在', 'NOT_FOUND');
        if (po.state !== 'approved') fail(`${po.code} 不在已批准状态，不能申请预付款`, 'PRECONDITION');
        if (confirmedSettlements(root, po.id).some(x => x.final)) fail(`${po.code} 已完成最终结算，不能再申请预付款`, 'PRECONDITION');
        assertPrepaymentSupplierAvailable(root, plan.supplierId || po.supplierId, c.now, plan.supplier || po.supplier);
        const amount = minor(p.amount, '申请金额'), used = planRequestedMinor(root, plan.id);
        if (BigInt(used) + BigInt(amount) > BigInt(mistMoneyMinor(plan.amount))) fail(`${plan.code} 剩余可申请 ${money(mistMoneyMinor(plan.amount) - used, plan.currency)}，本次申请超出`);
        const snapshot = [
          { label: '申请类型', value: '合同预付款' }, { label: '供应商', value: plan.supplier },
          { label: '来源合同', value: `${po.code} · ${po.description} · 合同金额 ${money(purchaseContractMinor(po), po.currency)}` },
          { label: '合同付款条件', value: po.terms || '未填写' },
          { label: '预付款计划', value: `${plan.code} · ${money(mistMoneyMinor(plan.amount), plan.currency)} · 触发条件：${plan.trigger}` },
          { label: '计划依据', value: plan.basis + (plan.due ? ` · 计划付款日 ${plan.due}` : '') },
          { label: '本计划此前已申请', value: money(used, plan.currency) },
          { label: '本次申请金额', value: money(amount, plan.currency) }, { label: '申请说明', value: reason }, { label: '申请人', value: c.actorName },
        ];
        request = { id, code, purpose: 'prepayment', supplierId: plan.supplierId, supplier: plan.supplier, currency: plan.currency, amount: major(amount), planId: plan.id, purchaseId: po.id, purchaseCode: po.code, lines: [], reason, fileIds, requesterId: c.actorId, requester: c.actorName, submittedAt: c.now, reviewerIds, snapshot, state: 'pending', paymentHistory: [] };
      } else if (p.purpose === 'settlement') {
        // 发票未到、按已确认结算先付：须写明未收票原因；付款记为“已付未收票”，票到关联结算后自动抵到票据。
        const st = s.settlements.find(x => x.id === text(p.settlementId, '结算')) || fail('结算不存在', 'NOT_FOUND');
        if (st.state !== 'confirmed') fail(`${st.code} 尚未经财务确认，不能按结算申请付款`, 'PRECONDITION');
        const amount = minor(p.amount, '申请金额'), room = settlementAdvanceRoomMinor(root, st.id);
        if (amount > room) fail(`${st.code} 不等票可申请 ${money(room, st.currency)}（未开票部分扣除待随票计入的预付抵扣和已申请的先付款），本次申请超出`);
        const applied = confirmedPrepaymentAppliedMinor(st), invoiced = settlementInvoicedMinor(root, st.id);
        const snapshot = [
          { label: '申请类型', value: '按结算付款（发票未到）' }, { label: '供应商', value: st.supplier },
          { label: '结算', value: `${st.code} · ${st.purchaseCode} · 实收 ${st.quantity} ${st.unit} · ${money(mistMoneyMinor(st.amount), st.currency)}${st.final ? ' · 最终结算' : ''}` },
          { label: '确认扣款 / 扣后结算', value: `${money(settlementDeductionMinor(st), st.currency)} / ${money(settlementNetMinor(st), st.currency)}` },
          { label: '预付抵扣 / 结算净额', value: `${money(applied, st.currency)} / ${money(settlementNetMinor(st) - applied, st.currency)}` },
          { label: '已收票', value: money(invoiced, st.currency) }, { label: '本结算此前不等票已申请', value: money(safeSumMinor(s.requests.filter(r => r.purpose === 'settlement' && r.settlementId === st.id && LIVE_REQUEST.includes(r.state)).map(r => mistMoneyMinor(r.amount)), '本结算此前不等票已申请金额'), st.currency) },
          { label: '本次申请金额', value: money(amount, st.currency) }, { label: '未收票原因', value: reason }, { label: '申请人', value: c.actorName },
        ];
        request = { id, code, purpose: 'settlement', supplierId: st.supplierId, supplier: st.supplier, currency: st.currency, amount: major(amount), purchaseId: st.purchaseId, purchaseCode: st.purchaseCode, settlementId: st.id, settlementCode: st.code, lines: [], reason, fileIds, requesterId: c.actorId, requester: c.actorName, submittedAt: c.now, reviewerIds, snapshot, state: 'pending', paymentHistory: [] };
      } else if (p.purpose === 'bill') {
        const supplierId = text(p.supplierId, '收款供应商'), currency = text(p.currency, '币种', true, 3).toUpperCase();
        if (!Array.isArray(p.lines) || !p.lines.length || p.lines.length > 50) fail('请至少选择一张要付款的票据');
        const seen = new Set<string>(); let total = 0; let supplier = '';
        const lines: PaymentRequestLine[] = (p.lines as Array<{ billId: string; amount: number }>).map(row => {
          const billId = text(row?.billId, '应付票据'); if (seen.has(billId)) fail('同一张票据在本次申请中重复出现'); seen.add(billId);
          const bill = s.bills.find(b => b.id === billId) || fail('应付票据不存在', 'NOT_FOUND');
          if (bill.state === 'void') fail(`${bill.code} 已作废`, 'PRECONDITION');
          if (billHeld(bill)) fail(`${bill.code} 还在等待关联已确认结算，暂不能申请付款`, 'PRECONDITION');
          if (bill.supplierId !== supplierId || bill.currency !== currency) fail(`${bill.code} 与本次申请的供应商或币种不同`);
          const m = minor(row.amount, bill.code + ' 申请金额'), left = billOpenMinor(root, bill) - billRequestedUnpaidMinor(root, bill.id);
          if (m > left) fail(`${bill.code} 可申请金额 ${money(Math.max(0, left), currency)}（未付余额扣除其他未付申请），本次申请超出`);
          total = safeAddMinor(total, m, '本次申请金额合计'); supplier = bill.supplier;
          return { billId: bill.id, billCode: bill.code, invoiceNo: bill.invoiceNo, amount: major(m) };
        });
        let plan: PrepaymentPlan | undefined;
        if (p.planId) {
          plan = s.plans.find(x => x.id === text(p.planId, '付款计划')) || fail('付款计划不存在', 'NOT_FOUND');
          if (plan.state !== 'active' || planStage(plan) === 'prepayment') fail(`${plan.code} 不是有效的进度款 / 尾款计划`, 'PRECONDITION');
          if (plan.supplierId !== supplierId || plan.currency !== currency) fail(`${plan.code} 与本次申请的供应商或币种不同`);
          const selectedBills = lines.map(l => s.bills.find(b => b.id === l.billId)!);
          if (!selectedBills.every(b => billAllForPurchase(b, plan!.purchaseId))) fail('绑定付款计划时，申请票据须全部属于该采购合同');
          const used = planRequestedMinor(root, plan.id);
          if (BigInt(used) + BigInt(total) > BigInt(mistMoneyMinor(plan.amount))) fail(`${plan.code} 剩余可申请 ${money(mistMoneyMinor(plan.amount) - used, plan.currency)}，本次申请超出`);
        }
        const snapshot = [
          { label: '申请类型', value: plan ? `供应商票据付款 · ${PLAN_STAGE_LABEL[planStage(plan)]}` : '供应商票据付款' }, { label: '供应商', value: supplier },
          ...lines.map(l => { const b = s.bills.find(x => x.id === l.billId)!, credit = billPrepaymentCreditMinor(root, b); return { label: `${l.billCode} · 发票 ${l.invoiceNo}`, value: `票额 ${money(mistMoneyMinor(b.amount), currency)}${credit ? ` · 预付抵扣 ${money(credit, currency)}` : ''} · 未付 ${money(billOpenMinor(root, b), currency)} · 本次 ${money(mistMoneyMinor(l.amount), currency)} · 到期 ${b.due}（${b.dueBasis}）` }; }),
          ...(plan ? [{ label: '付款计划', value: `${plan.code} · ${money(mistMoneyMinor(plan.amount), plan.currency)} · 触发条件：${plan.trigger}` }] : []),
          { label: '本次申请金额', value: money(total, currency) }, { label: '申请说明', value: reason }, { label: '申请人', value: c.actorName },
        ];
        request = { id, code, purpose: 'bill', supplierId, supplier, currency, amount: major(total), lines, ...(plan ? { planId: plan.id, purchaseId: plan.purchaseId, purchaseCode: plan.purchaseCode } : {}), reason, fileIds, requesterId: c.actorId, requester: c.actorName, submittedAt: c.now, reviewerIds, snapshot, state: 'pending', paymentHistory: [] };
      } else return fail('付款申请类型无效');
      const held = relationHoldReason(root, { supplierId: request.supplierId });
      if (held) fail(held, 'PRECONDITION');
      // 按折合人民币金额与是否首笔付款冻结审批档位；每级审批人由服务端按申请人重建。
      request.tier = paymentTier(root, request, today, c); request.approvals = []; assertDistinctReviewers(root, request.tier, c);
      request.reviewerIds = [...new Set(request.tier.levels.flatMap(l => l.reviewerIds))];
      // 冻结收款账户并写入审批快照，审批人看到钱付到哪里。
      const payee = supplierPayee(root as any, request.supplierId, request.currency);
      if (!payee) fail(`${request.supplier} 未登记 ${request.currency} 收款账户，请先在供应商档案登记并核实后再申请付款`, 'PRECONDITION');
      request.payee = payee;
      const at = request.snapshot.findIndex(row => row.label === '供应商');
      request.snapshot.splice(at < 0 ? request.snapshot.length : at + 1, 0, { label: '收款账户', value: payeeText(payee, c.now) });
      if (s.requests.length >= 20000) fail('付款申请台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      s.requests.push(request);
      event(root, c, id, `提交付款申请 ${code}（${request.supplier} · ${money(mistMoneyMinor(request.amount), request.currency)}）`);
      return { id };
    }
    case 'payable.request.decide': {
      const request = s.requests.find(r => r.id === text(p.id, '付款申请')) || fail('付款申请不存在', 'NOT_FOUND');
      if (request.state !== 'pending') fail('付款申请已处理或已撤回', 'CONFLICT');
      if (!['approved', 'rejected'].includes(p.decision)) fail('审批决定无效');
      if (!c.actorId?.trim() || c.actorId === request.requesterId) fail('当前账号不是本次付款申请的有效审批主管', 'FORBIDDEN');
      // 分档规则前提交的申请没有冻结档位：按提交日汇率与当前审批人名单补算，先用局部变量完成校验，全部通过后再一次性落盘。
      const legacyTier = !request.tier ? paymentTier(root, request, platformBusinessDate(request.submittedAt), c) : undefined;
      if (legacyTier && p.decision === 'approved') assertDistinctReviewers(root, legacyTier, c);
      const effectiveTier = request.tier || legacyTier!;
      const probeRequest = request.tier ? request : { ...request, tier: effectiveTier, approvals: [] };
      const left = pendingLevels(probeRequest);
      const signed = signerIds(probeRequest);
      if (signed.has(c.actorId)) fail(`你已签过本次付款申请的一级审批，另一级须由其他审批人签；还差：${left.map(l => PAYMENT_APPROVAL_LABEL[l.level]).join('、')}`, 'FORBIDDEN');
      // 审批人须在提交时冻结的该级名单且此刻仍有效；仅当该级冻结名单（排除申请人与已签人后）全员失活时，启用该级实时有效接替审批人（严禁自审与重复签）。
      const effectiveByLevel = new Map(left.map(l => [l, resolveEffectiveReviewers(l.reviewerIds, currentTierReviewers(c, l.level), { excludedIds: [request.requesterId, ...signed] })]));
      const eligible = left.filter(l => effectiveByLevel.get(l)!.reviewerIds.includes(c.actorId!));
      // 同一人可签多级时，排除发起人本人与已签人后，优先签「其他人签不了」且可签人数最少的稀缺档位，防止把唯一高阶审批人误耗在普通档造成死锁。
      const blockedSigners = new Set([...signed, c.actorId!, request.requesterId]);
      const validCount = (o: typeof left[number]) => effectiveByLevel.get(o)!.reviewerIds.filter(id => !blockedSigners.has(id)).length;
      const safeEligible = eligible.filter(l => left.filter(o => o !== l).every(o => validCount(o) > 0));
      const level = (safeEligible.length ? safeEligible : eligible).slice().sort((a, b) => validCount(a) - validCount(b))[0];
      if (!level) fail(`当前账号不是本次付款申请的有效审批主管；还差：${left.map(l => PAYMENT_APPROVAL_LABEL[l.level]).join('、')}`, 'FORBIDDEN');
      if (p.decision === 'approved') {
        const held = relationHoldReason(root, { supplierId: request.supplierId });
        if (held) fail(held, 'PRECONDITION');
        if (request.purpose === 'prepayment') {
          assertPrepaymentSupplierAvailable(root, request.supplierId, c.now, request.supplier);
        }
      }
      const note = text(p.note, '审批意见', true, 4000);
      if (legacyTier) {
        request.tier = legacyTier;
        request.approvals = [];
        request.reviewerIds = [...new Set(legacyTier.levels.flatMap(l => l.reviewerIds))];
      }
      if (effectiveByLevel.get(level!)!.fallbackActive) {
        const storedLevel = request.tier?.levels.find(x => x.level === level!.level);
        if (storedLevel && !storedLevel.reviewerIds.includes(c.actorId)) storedLevel.reviewerIds = [...storedLevel.reviewerIds, c.actorId];
        if (!request.reviewerIds.includes(c.actorId)) request.reviewerIds = [...request.reviewerIds, c.actorId];
      }
      (request.approvals ||= []).push({ level: level!.level, actorId: c.actorId, actor: c.actorName, at: c.now, decision: p.decision, note });
      const finished = p.decision === 'rejected' || left.length === 1;
      if (finished) { request.state = p.decision; request.decision = { actorId: c.actorId, actor: c.actorName, at: c.now, decision: p.decision, note }; }
      event(root,c,request.id,`付款申请 ${request.code} ${PAYMENT_APPROVAL_LABEL[level!.level]}${p.decision === 'approved' ? '已批准' : '已退回'}${finished ? '' : `，还差 ${left.filter(l => l !== level).map(l => PAYMENT_APPROVAL_LABEL[l.level]).join('、')}`}：${note}`,[request.requesterId]);
      return { id: request.id };
    }
    case 'payable.request.cancel': {
      const request = s.requests.find(r => r.id === text(p.id, '付款申请')) || fail('付款申请不存在', 'NOT_FOUND');
      if (!c.actorId?.trim() || request.requesterId !== c.actorId) throw new MistCommandError('FORBIDDEN', '仅申请人可撤回付款申请', 403);
      if (request.state !== 'pending' && request.state !== 'approved') fail(request.state === 'paid' ? '已付款的申请不能撤回；如登记有误请冲回付款' : '该申请已结束', 'PRECONDITION');
      const reason = text(p.reason, '撤回原因', true, 500);
      request.state = 'cancelled'; request.cancelled = { at: c.now, actor: c.actorName, reason };
      event(root, c, request.id, `撤回付款申请 ${request.code}`);
      return { id: request.id };
    }
    case 'payable.payment.reverse': {
      if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
      const payment = s.payments.find(x => x.id === text(p.supplierPaymentId, '供应商付款')) || fail('供应商付款不存在', 'NOT_FOUND');
      if (paymentReversed(root, payment.id)) fail(`${payment.code} 已冲回`, 'PRECONDITION');
      if (payment.purpose === 'prepayment' && payment.purchaseId && purchasePrepaidMinor(root, payment.purchaseId) - mistMoneyMinor(payment.amount) < purchasePrepaymentAppliedMinor(root, payment.purchaseId) + purchasePrepaymentMovedOutMinor(root, payment.purchaseId)) fail(`${payment.code} 的预付款已被结算抵扣、退款或转抵，请先冲回相关记录再冲回付款`, 'PRECONDITION');
      if (payment.purpose === 'settlement' && payment.settlementId && settlementAdvancePaidMinor(root, payment.settlementId) - mistMoneyMinor(payment.amount) < sumMap(settlementAdvanceCreditsMinor(root, payment.settlementId))) fail(`${payment.code} 已抵到供应商票据，请先作废关联票据再冲回付款`, 'PRECONDITION');
      const reason = text(p.reason, '冲回原因', true, 500), rid = c.id();
      const voucherAccount = root.payments.find(v => v.id === payment.paymentId)?.accountId;
      const closedAccount = voucherAccount ? (root.bankAccounts || []).find(a => a.id === voucherAccount && a.closed) : undefined;
      if (closedAccount) fail(`付款账户 ${closedAccount.code} 已销户，不能再记入反向凭证；如确需冲回请先恢复该账户`, 'PRECONDITION');
      const paymentAllocs = activeAllocations(root).filter(a => a.supplierPaymentId === payment.id);
      const affectedBillIds = new Set(paymentAllocs.map(a => a.billId));
      const directSettlementIds = new Set<string>();
      if (payment.purpose === 'settlement' && payment.settlementId) directSettlementIds.add(payment.settlementId);
      for (const bid of affectedBillIds) {
        const b = s.bills.find(x => x.id === bid);
        for (const l of b?.lines || []) if (l.settlementId) directSettlementIds.add(l.settlementId);
      }
      const affectedSettlementIds = connectedSettlementIds(root, directSettlementIds);
      const closedSnapshots = snapshotClosedSiblings(root, affectedBillIds, affectedSettlementIds);
      const openAdvanceSnapshots = snapshotOpenAdvanceSiblings(root, affectedBillIds, affectedSettlementIds);
      const prevReversalsLen = s.reversals.length;
      for (const a of paymentAllocs) s.reversals.push({ id: c.id(), kind: 'allocation', targetId: a.id, parentId: rid, amount: a.amount, currency: a.currency, reason, at: c.now, actor: c.actorName });
      s.reversals.push({ id: rid, kind: 'payment', targetId: payment.id, amount: payment.amount, currency: payment.currency, reason, at: c.now, actor: c.actorName });
      try {
        assertClosedSiblingsUnchanged(root, closedSnapshots, `冲回付款 ${payment.code}`);
        assertOpenAdvanceSiblingsNotStolen(root, openAdvanceSnapshots, `冲回付款 ${payment.code}`);
      } catch (err) {
        s.reversals.length = prevReversalsLen;
        throw err;
      }
      root.payments.push({ id: c.id(), code: nextCode('PAY', root.payments, c.now), date: today, payee: payment.supplier, amount: -payment.amount, currency: payment.currency, ref: `冲回 ${payment.code} · ${reason}`, ...(voucherAccount ? { accountId: voucherAccount } : {}), ...(payment.paymentId ? { reversalOf: payment.paymentId } : {}) } as MistPayment);
      const request = s.requests.find(r => r.id === payment.requestId && r.supplierPaymentId === payment.id);
      let requestCancelled = false;
      let cancelReason = '';
      if (request) {
        delete request.supplierPaymentId;
        const po = request.purchaseId ? (root.fulfillment?.purchases || []).find(x => x.id === request.purchaseId) : undefined;
        const plan = request.planId ? s.plans.find(x => x.id === request.planId) : undefined;
        const poFinalSettled = Boolean(po && confirmedSettlements(root, po.id).some(x => x.final));
        if (request.purpose === 'prepayment' && (po?.state === 'cancelled' || plan?.state === 'cancelled' || poFinalSettled)) {
          cancelReason = po?.state === 'cancelled'
            ? `付款冲回且关联采购合同 ${po.code} 已取消`
            : poFinalSettled
              ? `付款冲回且关联采购合同 ${po!.code} 已完成最终结算`
              : `付款冲回且关联付款计划 ${plan?.code || ''} 已取消`;
          request.state = 'cancelled';
          request.cancelled = { at: c.now, actor: c.actorName, reason: cancelReason };
          requestCancelled = true;
        } else if (request.purpose === 'bill') {
          for (const line of request.lines) {
            const bill = s.bills.find(b => b.id === line.billId);
            if (!bill || bill.state === 'void') {
              cancelReason = `付款冲回且关联票据 ${line.billCode || line.billId} 已作废或不存在`;
              break;
            }
            if (billHeld(bill)) {
              cancelReason = `付款冲回且关联票据 ${bill.code} 仍在等待关联结算`;
              break;
            }
            const room = billOpenMinor(root, bill) - billRequestedUnpaidMinor(root, bill.id, request.id);
            if (mistMoneyMinor(line.amount) > room) {
              cancelReason = `付款冲回且关联票据 ${bill.code} 剩余可申请余额不足`;
              break;
            }
          }
          if (cancelReason) {
            request.state = 'cancelled';
            request.cancelled = { at: c.now, actor: c.actorName, reason: cancelReason };
            requestCancelled = true;
          } else {
            request.state = 'approved';
          }
        } else if (request.purpose === 'settlement') {
          const st = request.settlementId ? s.settlements.find(x => x.id === request.settlementId) : undefined;
          if (!st || st.state !== 'confirmed') {
            cancelReason = `付款冲回且关联结算 ${request.settlementCode || request.settlementId || ''} 已不在已确认状态`;
          } else {
            const room = settlementAdvanceRoomMinor(root, st.id, request.id);
            if (mistMoneyMinor(request.amount) > room) {
              cancelReason = `付款冲回且关联结算 ${st.code} 剩余可按结算先付余额不足`;
            }
          }
          if (cancelReason) {
            request.state = 'cancelled';
            request.cancelled = { at: c.now, actor: c.actorName, reason: cancelReason };
            requestCancelled = true;
          } else {
            request.state = 'approved';
          }
        } else {
          request.state = 'approved';
        }
      }
      event(root, c, payment.id, `冲回付款 ${payment.code}：${reason}${request ? (requestCancelled ? `；申请 ${request.code} 已终止（${cancelReason}）` : `；申请 ${request.code} 回到已批准待付`) : ''}`);
      return { id: rid };
    }
    case 'payable.allocation.reverse': {
      if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
      const a = s.allocations.find(x => x.id === text(p.allocationId, '付款分配')) || fail('付款分配不存在', 'NOT_FOUND');
      if (paymentReversed(root, a.supplierPaymentId)) fail('所属付款已冲回，不能单独冲回该分配', 'PRECONDITION');
      if (allocationReversed(root, a.id)) fail('该分配已冲回', 'PRECONDITION');
      const reason = text(p.reason, '冲回原因', true, 500), rid = c.id();
      const payment = s.payments.find(x => x.id === a.supplierPaymentId), bill = s.bills.find(b => b.id === a.billId);
      const affectedSettlementIds = connectedSettlementIds(root, (bill?.lines || []).map(l => l.settlementId).filter(Boolean) as string[]);
      const excludeIds = bill ? new Set([bill.id]) : new Set<string>();
      const closedSnapshots = snapshotClosedSiblings(root, excludeIds, affectedSettlementIds);
      const openAdvanceSnapshots = snapshotOpenAdvanceSiblings(root, excludeIds, affectedSettlementIds);
      const prevReversalsLen = s.reversals.length;
      s.reversals.push({ id: rid, kind: 'allocation', targetId: a.id, amount: a.amount, currency: a.currency, reason, at: c.now, actor: c.actorName });
      try {
        assertClosedSiblingsUnchanged(root, closedSnapshots, `冲回分配 ${payment?.code || ''} → ${bill?.code || ''}`);
        assertOpenAdvanceSiblingsNotStolen(root, openAdvanceSnapshots, `冲回分配 ${payment?.code || ''} → ${bill?.code || ''}`);
      } catch (err) {
        s.reversals.length = prevReversalsLen;
        throw err;
      }
      event(root, c, a.supplierPaymentId, `冲回分配 ${payment?.code || ''} → ${bill?.code || ''}：${reason}；金额回到未分配`);
      return { id: rid };
    }
    case 'payable.settlement.submit': {
      if (!c.actorId?.trim()) fail('无法识别提交人', 'FORBIDDEN');
      const po = (root.fulfillment?.purchases || []).find(x => x.id === text(p.purchaseId, '来源合同')) || fail('来源合同不存在', 'NOT_FOUND');
      if (po.state !== 'approved') fail(`${po.code} 尚未批准，不能结算`, 'PRECONDITION');
      if (confirmedSettlements(root, po.id).some(x => x.final)) fail(`${po.code} 已完成最终结算；如需更正请由财务冲回最终结算`, 'PRECONDITION');
      if (s.settlements.some(x => x.purchaseId === po.id && x.state === 'pending')) fail(`${po.code} 有待财务复核的结算，请等复核或撤回后再提交`, 'CONFLICT');
      // 短交结案：实收已全部结算、拒收均已登记退换，供应商不再交货时，以零数量最终结算关闭合同，释放剩余预付去退款或转抵。
      const closing = Array.isArray(p.receiptIds) && !p.receiptIds.length && p.final === true;
      if (closing) assertShortClosure(root, po);
      else if (!Array.isArray(p.receiptIds) || !p.receiptIds.length || p.receiptIds.length > 100) fail('请选择本次结算对应的实际收货记录');
      const ids = [...new Set((p.receiptIds as unknown[]).map(v => text(v, '收货记录')))];
      if (ids.length !== p.receiptIds.length) fail('同一条收货记录在本次结算中重复出现');
      const receipts = ids.map(id => (root.fulfillment?.receipts || []).find(r => r.id === id) || fail('收货记录不存在', 'NOT_FOUND'));
      for (const r of receipts) { if (r.purchaseId !== po.id) fail('收货记录不属于该合同'); if (r.reversed) fail(`${r.date} 的收货记录已冲回，不能纳入结算`, 'PRECONDITION'); if (receiptSettled(root, r.id)) fail(`${r.date} 的收货记录已在其他结算中`, 'CONFLICT'); }
      assertSettlementReceiptsCounted(root, ids);
      const quantityUnits = receipts.reduce((n, r) => n + qtyUnits(r.quantity), BigInt(0));
      const rejectedUnits = receipts.reduce((n, r) => n + qtyUnits(r.rejected), BigInt(0));
      const quantity = qtyFromUnits(quantityUnits);
      const rejected = qtyFromUnits(rejectedUnits);
      if (!closing && quantityUnits <= BigInt(0)) fail('所选收货记录没有实收合格数量；拒收数量不计入结算');
      if (closing) text(p.note, '结案说明（供应商不再交货的依据）', true, 1000);
      const amount = purchaseLineAmountMinor(quantity, po.price);
      const live = s.settlements.filter(x => x.purchaseId === po.id && x.state === 'confirmed').reduce((n, x) => n + BigInt(mistMoneyMinor(x.amount)), BigInt(0));
      if (live + BigInt(amount) > BigInt(purchaseContractMinor(po))) fail(`${po.code} 累计结算金额会超过合同金额；超收部分须先走合同变更`);
      if (p.final !== undefined && typeof p.final !== 'boolean') fail('最终结算标记无效');
      const final = !!p.final || settledQuantityUnits(root, po.id) + quantityUnits >= qtyUnits(po.quantity);
      if (final) assertFinalSettlementReceipts(root, po.id, ids);
      if (p.disputes !== undefined && (!Array.isArray(p.disputes) || p.disputes.length > 20)) fail('争议 / 扣款格式无效');
      const id = c.id(), code = nextCode('ST', s.settlements, c.now);
      // 争议标识在结算内稳定：财务复核按它逐笔决策，提交后不再重排。
      let disputeSeq = 0;
      const disputeId = () => `${id}-D${++disputeSeq}`;
      const disputes: SettlementDispute[] = ((p.disputes || []) as SettlementDispute[]).map(d => ({ id: disputeId(), description: text(d?.description, '争议 / 扣款说明', true, 500), amount: major(minor(d?.amount, '争议 / 扣款金额')) }));
      // Production QC chargebacks against this contract are carried automatically so finance reviews them with the settlement.
      for (const chargeback of openQcChargebacks(root, po.id)) {
        const cbMinor = minor(chargeback.amount, `QC 扣款（${chargeback.id}）金额`);
        disputes.push({ id: disputeId(), description: `QC 扣款：${chargeback.note}`, amount: major(cbMinor), qcDispositionId: chargeback.id });
      }
      for (const recovery of openQuarantineRecoveries(root, po.id)) {
        const recMinor = minor(recovery.amount, `隔离料追偿（${recovery.id}）金额`);
        disputes.push({ id: disputeId(), description: `隔离料追偿：${recovery.reason}`, amount: major(recMinor), quarantineRecoveryId: recovery.id });
      }
      for (const r of openReturnCharges(root, po.id)) {
        const retMinor = minor(r.amount, `退货扣款（${r.id}）金额`);
        disputes.push({ id: disputeId(), description: r.description, amount: major(retMinor), returnId: r.id });
      }
      // P1-1 超耗扣款：只要该加工单当前损耗超出约定就带出，不限最终结算——否则进度结算可以无记录地全额确认。
      // 同一合同只带一次：已带入待复核 / 已确认结算后不再重复。
      {
        const b = fabricStageBalance(root, po.id);
        if (b?.lossCost && b.lossCost.overAmount > 0 && !s.settlements.some(x => x.purchaseId === po.id && (x.state === 'pending' || x.state === 'confirmed') && x.disputes.some(d => d.overLoss))) {
          const lossMinor = minor(b.lossCost.overAmount, `超耗扣款（${po.code}）金额`);
          disputes.push({ id: disputeId(), description: `超耗扣款：实际损耗 ${b.lossPercent}%，约定 ${b.agreedLossPercent}%，超出 ${b.lossCost.overQuantity} ${b.unit}`, amount: major(lossMinor), overLoss: true });
        }
      }
      if (s.settlements.length >= 20000) fail('采购结算单台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      s.settlements.push({ id, code, purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier, currency: po.currency, unit: po.unit, price: po.price, receiptIds: ids, quantity, rejected, amount: major(amount), final, disputes, note: text(p.note, '结算说明', false, 1000), fileIds: files(root, p.fileIds), state: 'pending', submitterId: c.actorId, submittedBy: c.actorName, submittedAt: c.now });
      const settlementReviewers = ((c.authority as PaymentTierAuthority | undefined)?.settlementReviewerIds || []).filter(Boolean);
      event(root, c, id, `提交 ${po.code} 结算 ${code}（实收 ${quantity} ${po.unit} · ${fx(major(amount))} ${po.currency}），待财务复核`, settlementReviewers);
      return { id };
    }
    case 'payable.settlement.cancel': {
      const st = s.settlements.find(x => x.id === text(p.id, '结算')) || fail('结算不存在', 'NOT_FOUND');
      if (st.state !== 'pending') fail('只有待复核的结算可以撤回', 'PRECONDITION');
      if (!c.actorId?.trim() || st.submitterId !== c.actorId) fail('只有提交人可以撤回结算', 'FORBIDDEN');
      const reason = text(p.reason, '撤回原因', true, 500);
      st.state = 'cancelled'; st.cancelled = { at: c.now, actor: c.actorName, reason };
      event(root, c, st.id, `撤回结算 ${st.code}`);
      return { id: st.id };
    }
    case 'payable.settlement.return': {
      const st = s.settlements.find(x => x.id === text(p.id, '结算')) || fail('结算不存在', 'NOT_FOUND');
      if (st.state !== 'pending') fail('结算已处理或已撤回', 'CONFLICT');
      if (!c.actorId?.trim() || st.submitterId === c.actorId) fail('不能复核本人提交的结算', 'FORBIDDEN');
      const reason = text(p.reason, '退回原因', true, 500);
      st.state = 'returned'; st.returned = { at: c.now, actor: c.actorName, reason };
      event(root,c,st.id,`退回结算 ${st.code}：${st.returned.reason}`,[st.submitterId,...notificationOwners(root,'procurement',st.purchaseId)]);
      return { id: st.id };
    }
    case 'payable.settlement.confirm': {
      const st = s.settlements.find(x => x.id === text(p.id, '结算')) || fail('结算不存在', 'NOT_FOUND');
      if (st.state !== 'pending') fail('结算已处理或已撤回', 'CONFLICT');
      if (!c.actorId?.trim() || st.submitterId === c.actorId) fail('不能复核本人提交的结算', 'FORBIDDEN');
      if (st.final && confirmedSettlements(root, st.purchaseId).some(x => x.final)) fail(`${st.purchaseCode} 已有最终结算`, 'CONFLICT');
      const po = (root.fulfillment?.purchases || []).find(x => x.id === st.purchaseId) || fail('来源合同不存在', 'NOT_FOUND');
      if (po.state !== 'approved') fail('来源合同当前不是已批准状态，不能确认结算', 'PRECONDITION');
      for (const rid of st.receiptIds) {
        const rec = (root.fulfillment?.receipts || []).find(r => r.id === rid && r.purchaseId === po.id);
        if (!rec || rec.reversed) fail('结算关联的收货记录已冲回或不存在，请退回后重新提交', 'PRECONDITION');
      }
      assertSettlementReceiptsCounted(root, st.receiptIds);
      if (st.final) assertFinalSettlementReceipts(root, po.id, st.receiptIds, st.id);
      const live = confirmedSettlements(root, po.id).reduce((n, x) => n + BigInt(mistMoneyMinor(x.amount)), BigInt(0));
      if (live + BigInt(mistMoneyMinor(st.amount)) > BigInt(purchaseContractMinor(po))) fail(`${po.code} 累计结算金额会超过合同金额；超收部分须先走合同变更`);
      const deduction = p.deductionAmount === undefined || p.deductionAmount === null ? 0 : minor(p.deductionAmount, '确认扣款', true), disputed = safeSumMinor(st.disputes.map(row => mistMoneyMinor(row.amount)), '争议金额合计'), gross = mistMoneyMinor(st.amount);
      if (deduction > disputed || deduction > gross) fail('确认扣款不得超过登记争议金额或原结算金额');
      // B5：每一笔已登记争议都要有明确决定——采纳（扣款）或不采纳并写理由；不允许什么都没说就全额确认。
      const maxDecisions = Math.max(50, st.disputes.length);
      if (p.disputeDecisions !== undefined && (!Array.isArray(p.disputeDecisions) || p.disputeDecisions.length > maxDecisions)) fail('争议决策格式无效');
      const disputeIds = st.disputes.map((row, index) => settlementDisputeId(st.id, index, row));
      const disputeDecisions: SettlementDisputeDecision[] = [], decided = new Set<string>();
      for (const row of (p.disputeDecisions || []) as SettlementDisputeDecision[]) {
        const disputeId = text(row?.disputeId, '争议');
        if (!disputeIds.includes(disputeId)) fail('争议决策指向的争议不存在', 'NOT_FOUND');
        if (decided.has(disputeId)) fail('同一笔争议重复决策');
        decided.add(disputeId);
        if (row.decision !== 'adopted' && row.decision !== 'declined') fail('争议决策无效');
        disputeDecisions.push({ disputeId, decision: row.decision, reason: text(row.reason, '不采纳理由', row.decision === 'declined', 500) });
      }
      const undecided = disputeIds.filter(id => !decided.has(id));
      if (undecided.length) fail(`还有 ${undecided.length} 笔争议未作决定：逐笔选择采纳扣款，或不采纳并写明理由`);
      const adoptedMinor = safeSumMinor(disputeDecisions.filter(d => d.decision === 'adopted').map(d => mistMoneyMinor(st.disputes[disputeIds.indexOf(d.disputeId)].amount)), '采纳争议金额合计');
      if (!adoptedMinor && deduction > 0) fail('没有采纳任何争议，不能确认扣款');
      if (adoptedMinor > 0 && deduction <= 0) fail(gross === 0 ? '原结算金额为 0，无法在本笔结算中确认扣款；请将该争议标为不采纳并写明理由，另行登记追偿或后续扣款' : '已采纳争议，须确认对应扣款金额');
      if (deduction > adoptedMinor) fail('确认扣款不得超过已采纳争议的金额');
      const note = text(p.note, '复核意见', deduction > 0, 1000), deductionFiles = files(root, p.deductionFileIds);
      if (deduction > 0 && !deductionFiles.length) fail('确认扣款须附供应商同意的依据文件');
      if (st.final || deduction > 0) {
        const currentNetBig = BigInt(Math.max(0, gross - deduction));
        const proposedLimitBig = st.final
          ? confirmedSettlements(root, po.id).reduce((n, x) => n + BigInt(settlementNetMinor(x)), BigInt(0)) + currentNetBig
          : BigInt(purchaseBillingLimitMinor(root, po)) - BigInt(deduction);
        const clampedLimitBig = proposedLimitBig > BigInt(0) ? proposedLimitBig : BigInt(0);
        if (BigInt(purchaseInvoicedMinor(root, po.id)) > clampedLimitBig) {
          fail(st.final ? '现有票据金额超过最终结算净额，请先核对并更正票据' : '现有票据金额超过价款折让后的净额，请先核对并更正票据');
        }
      }
      const suggested = settlementSuggestedPrepaymentMinor(root, st, deduction), applied = minor(p.prepaymentApplied, '本次预付抵扣', true);
      const available = purchasePrepaymentAvailableMinor(root, st.purchaseId);
      if (applied > available) fail(`本次预付抵扣超过合同剩余可抵扣预付 ${fx(major(available))} ${st.currency}`);
      if (applied > gross - deduction) fail('本次预付抵扣不能超过扣后结算净额');
      const adjustReason = text(p.adjustReason, '调整原因', applied !== suggested, 500);
      st.state = 'confirmed'; st.confirmation = { actorId: c.actorId, actor: c.actorName, at: c.now, suggestedPrepayment: major(suggested), prepaymentApplied: major(applied), adjustReason: applied !== suggested ? adjustReason : '', note, ...(disputeDecisions.length ? { disputeDecisions } : {}), ...(deduction ? { deductionAmount: major(deduction), deductionFileIds: deductionFiles } : {}) };
      event(root,c,st.id,`确认结算 ${st.code}（${fx(st.amount)} ${st.currency}${deduction ? `，确认扣款 ${fx(major(deduction))}，扣后 ${fx(major(gross - deduction))}` : ''}${applied ? `，预付抵扣 ${fx(major(applied))}` : ''}${applied !== suggested ? `，调整原因：${adjustReason}` : ''}）`,[st.submitterId,...notificationOwners(root,'procurement',st.purchaseId)]);
      return { id: st.id };
    }
    case 'payable.settlement.reverse': {
      if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
      const st = s.settlements.find(x => x.id === text(p.id, '结算')) || fail('结算不存在', 'NOT_FOUND');
      if (st.state !== 'confirmed') fail('只有已确认的结算可以冲回', 'PRECONDITION');
      if (settlementInvoicedMinor(root, st.id) > 0) fail(`${st.code} 已关联供应商票据，请先作废关联票据再冲回结算`, 'PRECONDITION');
      if (s.requests.some(r => r.purpose === 'settlement' && r.settlementId === st.id && LIVE_REQUEST.includes(r.state))) fail(`${st.code} 有按结算的付款申请或付款，请先撤回申请、冲回付款再冲回结算`, 'PRECONDITION');
      if (!st.final && confirmedSettlements(root, st.purchaseId).some(x => x.final)) fail(`${st.purchaseCode} 已完成最终结算，请先冲回最终结算再冲回此前结算`, 'PRECONDITION');
      if (st.final && purchasePrepaymentMovedOutMinor(root, st.purchaseId) > 0) fail(`${st.purchaseCode} 的剩余预付已登记退款或转抵，请先冲回这些记录再冲回最终结算`, 'PRECONDITION');
      if (purchasePrepaidMinor(root, st.purchaseId) - purchasePrepaymentAppliedMinor(root, st.purchaseId, st.id) < purchasePrepaymentMovedOutMinor(root, st.purchaseId)) fail('冲回后可抵扣预付会小于已退款 / 转出金额，请先冲回相关记录', 'PRECONDITION');
      const po = (root.fulfillment?.purchases || []).find(x => x.id === st.purchaseId);
      if (po) {
        const remainingConfirmed = confirmedSettlements(root, po.id).filter(x => x.id !== st.id);
        const nextLimit = remainingConfirmed.some(x => x.final)
          ? Math.max(0, safeSumMinor(remainingConfirmed.map(x => settlementNetMinor(x)), '最终结算净额'))
          : Math.max(0, purchaseContractMinor(po) - safeSumMinor(remainingConfirmed.map(x => settlementDeductionMinor(x)), '确认扣款合计'));
        if (BigInt(purchaseInvoicedMinor(root, po.id)) > BigInt(nextLimit)) {
          fail(`${st.purchaseCode} 冲回后合同开票上限低于已开票金额，请先核对或作废关联票据`, 'PRECONDITION');
        }
      }
      const reason = text(p.reason, '冲回原因', true, 500);
      st.state = 'reversed'; st.reversed = { at: c.now, actor: c.actorName, actorId: c.actorId, reason };
      event(root, c, st.id, `冲回结算 ${st.code}：${st.reversed.reason}；收货记录与预付抵扣释放`);
      return { id: st.id };
    }
    case 'payable.bill.link': {
      const bill = s.bills.find(b => b.id === text(p.id, '应付票据')) || fail('应付票据不存在', 'NOT_FOUND');
      if (bill.state === 'void') fail('该票据已作废', 'PRECONDITION');
      if (!billHeld(bill)) fail(`${bill.code} 没有待关联结算的合同行`, 'PRECONDITION');
      if (!Array.isArray(p.links) || !p.links.length || p.links.length > 50) fail('请选择要关联的结算');
      const seen = new Set<string>();
      const pending: Array<{ line: typeof bill.lines[number]; st: SupplierSettlement }> = [];
      for (const row of p.links as Array<{ purchaseId: string; settlementId: string }>) {
        const purchaseId = text(row?.purchaseId, '来源合同'); if (seen.has(purchaseId)) fail('同一张合同重复出现'); seen.add(purchaseId);
        const line = bill.lines.find(l => l.purchaseId === purchaseId && l.awaitingSettlement && !l.settlementId) || fail('该合同行不在待关联状态', 'PRECONDITION');
        const st = s.settlements.find(x => x.id === text(row.settlementId, '关联结算')) || fail('关联结算不存在', 'NOT_FOUND');
        if (st.purchaseId !== purchaseId) fail(`${st.code} 不属于 ${line.purchaseCode}`);
        if (st.state !== 'confirmed') fail(`${st.code} 尚未经财务确认，不能关联票据`, 'PRECONDITION');
        const left = settlementNetMinor(st) - settlementInvoicedMinor(root, st.id);
        if (mistMoneyMinor(line.amount) > left) fail(`${st.code} 未开票金额 ${fx(major(Math.max(0, left)))} ${st.currency}，不足以关联 ${line.purchaseCode} 的 ${fx(line.amount)}；如票额跨多笔结算，请取消登记后按结算分行重新登记`);
        pending.push({ line, st });
      }
      const directLinkSettlements = [
        ...(bill.lines.map(l => l.settlementId).filter(Boolean) as string[]),
        ...pending.map(x => x.st.id),
      ];
      const affectedSettlementIds = connectedSettlementIds(
        root,
        directLinkSettlements,
        pending.map(x => ({ billId: bill.id, settlementId: x.st.id })),
      );
      const closedSnapshots = snapshotClosedSiblings(root, bill.id, affectedSettlementIds);
      const lineSnapshots = pending.map(({ line }) => ({
        line,
        hasSettlementId: Object.prototype.hasOwnProperty.call(line, 'settlementId'),
        settlementId: line.settlementId,
        hasSettlementCode: Object.prototype.hasOwnProperty.call(line, 'settlementCode'),
        settlementCode: line.settlementCode,
        hasLinkedAt: Object.prototype.hasOwnProperty.call(line, 'linkedAt'),
        linkedAt: line.linkedAt,
        hasLinkedBy: Object.prototype.hasOwnProperty.call(line, 'linkedBy'),
        linkedBy: line.linkedBy,
      }));
      const linked: string[] = [];
      try {
        for (const { line, st } of pending) {
          line.settlementId = st.id; line.settlementCode = st.code; line.linkedAt = c.now; line.linkedBy = c.actorName; linked.push(st.code);
        }
        assertClosedSiblingsUnchanged(root, closedSnapshots, '关联结算');
        for (const other of s.bills) {
          if (other.state !== 'open') continue;
          if (!other.lines.some(l => l.settlementId && affectedSettlementIds.has(l.settlementId))) continue;
          const committed = BigInt(billPaidMinor(root, other.id))
            + BigInt(billPrepaymentCreditMinor(root, other))
            + BigInt(billAdvanceCreditMinor(root, other))
            + BigInt(billDeductedMinor(root, other.id))
            + BigInt(billRequestedUnpaidMinor(root, other.id));
          if (committed > BigInt(mistMoneyMinor(other.amount))) {
            fail(`关联后结算预付或先付抵扣将导致 ${other.code} 超付，请先冲回相关付款、扣款或撤回付款申请再关联`, 'PRECONDITION');
          }
        }
      } catch (err) {
        for (const snap of lineSnapshots) {
          if (snap.hasSettlementId) snap.line.settlementId = snap.settlementId; else delete snap.line.settlementId;
          if (snap.hasSettlementCode) snap.line.settlementCode = snap.settlementCode; else delete snap.line.settlementCode;
          if (snap.hasLinkedAt) snap.line.linkedAt = snap.linkedAt; else delete snap.line.linkedAt;
          if (snap.hasLinkedBy) snap.line.linkedBy = snap.linkedBy; else delete snap.line.linkedBy;
        }
        throw err;
      }
      event(root, c, bill.id, `票据 ${bill.code} 关联结算 ${linked.join('、')}${billHeld(bill) ? '（仍有合同行待关联）' : '，已形成可付应付'}`);
      return { id: bill.id };
    }
    case 'payable.deduction.register': {
      if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
      const recoveryId = text(p.recoveryId, '工厂追偿'), bill = s.bills.find(b => b.id === text(p.billId, '应付票据')) || fail('应付票据不存在', 'NOT_FOUND');
      let claim: ClaimLike | undefined, recovery: NonNullable<ClaimLike['coordination']>['recoveries'][number] | undefined;
      for (const row of claimsOf(root)) { const r = row.coordination?.recoveries.find(x => x.id === recoveryId); if (r) { claim = row; recovery = r; break; } }
      if (!claim || !recovery) return fail('工厂追偿记录不存在', 'NOT_FOUND');
      if (claim.state === 'Closed' || claim.state === 'Cancelled') fail('索赔案件已结束', 'PRECONDITION');
      if (recovery.state !== 'Agreed') fail('须工厂已同意承担、尚未落实的追偿才能从货款中扣', 'PRECONDITION');
      if (recovery.method !== 'deduction' && recovery.method !== 'mixed') fail('工厂同意的补偿方式不是从货款中扣', 'PRECONDITION');
      if (bill.state === 'void') fail(`${bill.code} 已作废`, 'PRECONDITION');
      if (billHeld(bill)) fail(`${bill.code} 还在等待关联已确认结算，暂不能扣款`, 'PRECONDITION');
      if (bill.supplierId !== recovery.supplierId) fail(`${bill.code} 不是追偿工厂的票据`);
      if (bill.currency !== recovery.currency) fail(`${bill.code} 币种为 ${bill.currency}，与追偿币种 ${recovery.currency} 不同；当前不做汇率换算`);
      if (typeof recovery.agreed !== 'number' || !Number.isFinite(recovery.agreed) || recovery.agreed <= 0) fail('工厂已同意的追偿金额缺失或无效，请核对追偿记录', 'DATA_INVALID');
      const agreedMinor = mistMoneyMinor(recovery.agreed);
      const amount = minor(p.amount, '扣款金额'), left = agreedMinor - recoveryDeductedMinor(root, recovery.id) - recoveryOtherFulfilledMinor(recovery);
      if (amount > left) fail(`该追偿还可扣 ${fx(major(Math.max(0, left)))} ${recovery.currency}，本次扣款超出`);
      const room = billOpenMinor(root, bill) - billRequestedUnpaidMinor(root, bill.id);
      if (amount > room) fail(`${bill.code} 可扣金额 ${fx(major(Math.max(0, room)))} ${bill.currency}（未付扣除待付申请），本次扣款超出`);
      const id = c.id(), code = nextCode('DD', s.deductions, c.now), reference = text(p.reference, '扣款依据（扣款通知 / 对账单）', true, 200);
      const done = amount === left;
      const isTerminalDeduction = done || amount === billOpenMinor(root, bill);
      if (!isTerminalDeduction && s.deductions.length >= 10000) fail('供应商扣款台账已达上限（最多 10000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      s.deductions.push({ id, code, supplierId: bill.supplierId, supplier: bill.supplier, currency: bill.currency, amount: major(amount), claimId: claim.id, claimCode: claim.code, recoveryId: recovery.id, billId: bill.id, billCode: bill.code, reference, note: text(p.note, '备注', false, 500), at: c.now, actor: c.actorName, actorId: c.actorId });
      recovery.settled = major(recoveryDeductedMinor(root, recovery.id) + recoveryOtherFulfilledMinor(recovery));
      if (done) {
        const codes = s.deductions.filter(d => !d.reversed && d.recoveryId === recovery!.id).map(d => d.code);
        const receiptRefs = (recovery.settlements || []).filter(x => !x.reversed).map(x => (x.reference || '').trim()).filter(Boolean);
        const refParts: string[] = [];
        if (codes.length) refParts.push('应付扣款 ' + codes.join('、'));
        if (receiptRefs.length) refParts.push(receiptRefs.join('、'));
        recovery.state = 'Settled'; recovery.settled = recovery.agreed; recovery.settledRef = refParts.join('；'); recovery.settledDate = today;
        recovery.events.push({ at: c.now, by: c.actorName, action: 'settle', note: '从货款中扣满 ' + recovery.currency + ' ' + fx(major(agreedMinor)) + ' · ' + codes.join('、') });
        for (const t of root.tasks) if (t.kind === 'claim-recovery:' + recovery.id && t.target.id === claim.id) t.done = true;
      } else recovery.events.push({ at: c.now, by: c.actorName, action: 'deduct', note: `应付扣款 ${code} · ${bill.code} · ${recovery.currency} ${fx(major(amount))}` });
      root.events.unshift({ id: c.id(), entityType: 'claim', entityId: claim.id, at: c.now, actor: c.actorName, text: `财务从 ${bill.code} 扣工厂补偿 ${recovery.currency} ${fx(major(amount))}（${code}）${done ? '，追偿已落实' : ''}`, fileIds: [] });
      event(root, c, bill.id, `登记索赔扣款 ${code}：${claim.code} · ${fx(major(amount))} ${bill.currency}`);
      return { id };
    }
    case 'payable.deduction.reverse': {
      if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
      const d = s.deductions.find(x => x.id === text(p.id, '索赔扣款')) || fail('索赔扣款不存在', 'NOT_FOUND');
      if (d.reversed) fail(`${d.code} 已冲回`, 'PRECONDITION');
      const claim = claimsOf(root).find(x => x.id === d.claimId), recovery = claim?.coordination?.recoveries.find(r => r.id === d.recoveryId);
      if (claim && (claim.state === 'Closed' || claim.state === 'Cancelled')) fail('索赔案件已结束，不能冲回扣款；请人工核对与工厂的往来', 'PRECONDITION');
      if(recovery?.state==='Waived'||recovery?.state==='Withdrawn')fail('追偿已结束，请核对原决定','PRECONDITION');
      if (recovery?.state === 'Settled') {
        const settledRef = (recovery.settledRef || '').trim();
        const activeDeductionCodes = s.deductions
          .filter(x => !x.reversed && x.recoveryId === recovery.id)
          .map(x => x.code);
        const activeSettlements = (recovery.settlements || []).filter(x => !x.reversed);
        const hasNonCash = activeSettlements.some(x => x.kind === 'noncash');
        const activeReceiptRefs = activeSettlements
          .filter(x => x.kind === 'receipt')
          .map(x => (x.reference || '').trim())
          .filter(Boolean);
        const deductionRef = activeDeductionCodes.length > 0 ? '应付扣款 ' + activeDeductionCodes.join('、') : '';
        const receiptJoinedRef = activeReceiptRefs.join('、');
        const mixedAutoRef = deductionRef && receiptJoinedRef ? `${deductionRef}；${receiptJoinedRef}` : '';
        const isAutoDeductionRef = Boolean(deductionRef && settledRef === deductionRef);
        const isAutoReceiptRef = Boolean(
          settledRef &&
          activeReceiptRefs.length > 0 &&
          (activeReceiptRefs.includes(settledRef) || settledRef === receiptJoinedRef)
        );
        const isAutoMixedRef = Boolean(mixedAutoRef && settledRef === mixedAutoRef);
        if (hasNonCash || (!isAutoDeductionRef && !isAutoReceiptRef && !isAutoMixedRef)) {
          fail('该追偿已由协调人登记实际落实（含本笔扣款），不能单独冲回扣款；请人工核对与工厂的往来', 'PRECONDITION');
        }
      }
      const reason = text(p.reason, '冲回原因', true, 500);
      const bill = s.bills.find(b => b.id === d.billId);
      const affectedSettlementIds = connectedSettlementIds(root, (bill?.lines || []).map(l => l.settlementId).filter(Boolean) as string[]);
      const excludeIds = bill ? new Set([bill.id]) : new Set<string>();
      const closedSnapshots = snapshotClosedSiblings(root, excludeIds, affectedSettlementIds);
      const openAdvanceSnapshots = snapshotOpenAdvanceSiblings(root, excludeIds, affectedSettlementIds);
      d.reversed = { at: c.now, actor: c.actorName, actorId: c.actorId, reason };
      try {
        assertClosedSiblingsUnchanged(root, closedSnapshots, `冲回索赔扣款 ${d.code}`);
        assertOpenAdvanceSiblingsNotStolen(root, openAdvanceSnapshots, `冲回索赔扣款 ${d.code}`);
      } catch (err) {
        delete d.reversed;
        throw err;
      }
      if (recovery) {
        recovery.state = 'Agreed';
        const remaining = recoveryDeductedMinor(root, recovery.id) + recoveryOtherFulfilledMinor(recovery);
        if (remaining) {
          recovery.settled = major(remaining);
          const remDeductions = s.deductions.filter(x => !x.reversed && x.recoveryId === recovery.id);
          const remSettlements = (recovery.settlements || []).filter(x => !x.reversed);
          const refParts: string[] = [];
          if (remDeductions.length) refParts.push('应付扣款 ' + remDeductions.map(x => x.code).join('、'));
          const receiptRefs = remSettlements.map(x => (x.reference || '').trim()).filter(Boolean);
          if (receiptRefs.length) refParts.push(receiptRefs.join('、'));
          if (refParts.length) recovery.settledRef = refParts.join('；');
          else delete recovery.settledRef;
          const dates = [
            ...remDeductions.map(x => x.at ? platformBusinessDate(x.at) : ''),
            ...remSettlements.map(x => x.date || ''),
          ].filter(Boolean).sort();
          if (dates.length) recovery.settledDate = dates[dates.length - 1];
          else delete recovery.settledDate;
        } else {
          delete recovery.settled;
          delete recovery.settledRef;
          delete recovery.settledDate;
        }
        root.tasks.filter(task=>task.kind==='claim-recovery:'+recovery.id).forEach(task=>task.done=false);
        recovery.events.push({ at: c.now, by: c.actorName, action: 'deduct-reverse', note: `冲回应付扣款 ${d.code}：${reason}` });
        root.events.unshift({ id: c.id(), entityType: 'claim', entityId: d.claimId, at: c.now, actor: c.actorName, text: `冲回应付扣款 ${d.code}：${reason}；追偿回到工厂已同意、待落实`, fileIds: [] });
      }
      event(root, c, d.billId, `冲回索赔扣款 ${d.code}：${reason}`);
      return { id: d.id };
    }
    case 'payable.prepayment.refund':
    case 'payable.prepayment.transfer': {
      if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
      const po = (root.fulfillment?.purchases || []).find(x => x.id === text(p.purchaseId, '来源合同')) || fail('来源合同不存在', 'NOT_FOUND');
      if (po.state !== 'cancelled' && !confirmedSettlements(root, po.id).some(x => x.final)) fail(`${po.code} 还没有已确认的最终结算，也未取消；剩余预付须在最终结算或合同取消后才能退款或转抵`, 'PRECONDITION');
      const available = purchasePrepaymentAvailableMinor(root, po.id), amount = minor(p.amount, command.type === 'payable.prepayment.refund' ? '退款金额' : '转抵金额');
      if (amount > available) fail(`${po.code} 剩余预付 ${fx(major(available))} ${po.currency}，本次超出`);
      const reason = text(p.reason, command.type === 'payable.prepayment.refund' ? '退款说明' : '转抵依据', true, 500), id = c.id(), code = nextCode('PM', s.prepaymentMoves, c.now);
      const base = { id, code, purchaseId: po.id, purchaseCode: po.code, supplierId: po.supplierId, supplier: po.supplier, currency: po.currency, amount: major(amount), reason, at: c.now, actor: c.actorName, actorId: c.actorId };
      if (command.type === 'payable.prepayment.refund') {
        const date = day(p.date, '到账日期'); if (date > today) fail('到账日期不能在未来');
        const sources = [
          ...s.payments.filter(x => x.purpose === 'prepayment' && x.purchaseId === po.id && !paymentReversed(root, x.id)).map(x => ({ date: x.date, amount: mistMoneyMinor(x.amount) })),
          ...s.prepaymentMoves.filter(m => m.kind === 'transfer' && !m.reversed && m.targetPurchaseId === po.id).map(m => ({ date: m.date, amount: mistMoneyMinor(m.amount) })),
        ].filter(x => !!x.date).sort((a, b) => a.date.localeCompare(b.date));
        const needed = BigInt(purchasePrepaymentAppliedMinor(root, po.id)) + BigInt(purchasePrepaymentMovedOutMinor(root, po.id)) + BigInt(amount);
        let minDate = '';
        if (sources.length) {
          let running = BigInt(0);
          for (const src of sources) {
            running += BigInt(src.amount);
            if (running >= needed) { minDate = src.date; break; }
          }
          if (!minDate) minDate = sources[sources.length - 1].date;
        } else if (po.decision?.at && Number.isFinite(Date.parse(po.decision.at))) {
          minDate = platformBusinessDate(po.decision.at);
        }
        if (minDate && date < minDate) fail(`到账日期不能早于预付或合同批准日期（${minDate}）`);
        const reference = text(p.reference, '银行流水号 / 参考号', true, 120);
        if (s.prepaymentMoves.some(m => m.kind === 'refund' && !m.reversed && m.supplierId === po.supplierId && key(m.reference) === key(reference))) fail(`流水号 ${reference} 已登记过这家供应商的退款`, 'CONFLICT');
        const isFullPrepaymentClear = amount > 0 && amount === available;
        if (!isFullPrepaymentClear && s.prepaymentMoves.length >= 10000) fail('预付退款/转抵记录已达上限（最多 10000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
        const paymentId = c.id();
        root.payments.push({ id: paymentId, code: nextCode('PAY', root.payments, c.now), date, payee: po.supplier, amount: -major(amount), currency: po.currency, ref: `供应商退回预付 ${po.code} · ${reference}`, ...payingAccount(root, p.accountId, po.currency, date) } as MistPayment);
        s.prepaymentMoves.push({ ...base, kind: 'refund', date, reference, paymentId });
        event(root, c, id, `登记 ${po.code} 剩余预付退款 ${code}（${fx(major(amount))} ${po.currency} · ${reference}）`);
      } else {
        const target = prepaymentTransferTargets(root, po.id).find(x => x.id === text(p.targetPurchaseId, '转入合同')) || fail('转入合同须为同一供应商、同币种、已批准且未最终结算的在用合同', 'PRECONDITION');
        assertPrepaymentSupplierAvailable(root, target.supplierId, c.now, target.supplier);
        const targetRoomBig = purchasePrepaymentTransferRoomMinorBig(root, target);
        if (BigInt(amount) > targetRoomBig) {
          const roomDisplay = targetRoomBig > BigInt(0) ? fx(major(toSafeMinor(targetRoomBig, '转入合同可承接预付空间'))) : '0.00';
          fail(`${target.code} 剩余可承接预付空间为 ${roomDisplay} ${target.currency}，本次转抵 ${fx(major(amount))} ${po.currency} 超出目标合同净额上限`, 'PRECONDITION');
        }
        const isFullPrepaymentClear = amount > 0 && amount === available;
        if (!isFullPrepaymentClear && s.prepaymentMoves.length >= 10000) fail('预付退款/转抵记录已达上限（最多 10000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
        s.prepaymentMoves.push({ ...base, kind: 'transfer', targetPurchaseId: target.id, targetPurchaseCode: target.code, date: today, reference: '' });
        event(root, c, id, `${po.code} 剩余预付 ${fx(major(amount))} ${po.currency} 转抵到 ${target.code}（${code}）`);
      }
      return { id };
    }
    case 'payable.prepayment.reverse': {
      if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
      const m = s.prepaymentMoves.find(x => x.id === text(p.id, '剩余预付处理')) || fail('剩余预付处理记录不存在', 'NOT_FOUND');
      if (m.reversed) fail(`${m.code} 已冲回`, 'PRECONDITION');
      if (m.kind === 'transfer' && m.targetPurchaseId && purchasePrepaymentAvailableMinor(root, m.targetPurchaseId) < mistMoneyMinor(m.amount)) fail(`${m.targetPurchaseCode} 已使用转入的预付（结算抵扣、退款或再转出），请先冲回这些记录`, 'PRECONDITION');
      const reason = text(p.reason, '冲回原因', true, 500);
      const refundAccount = root.payments.find(v => v.id === m.paymentId)?.accountId;
      if (m.kind === 'refund' && refundAccount) {
        const acc = (root.bankAccounts || []).find(a => a.id === refundAccount);
        if (acc?.closed) fail(`退款账户 ${acc.code} 已销户，不能再记入反向凭证；如确需冲回请先恢复该账户`, 'PRECONDITION');
        if (acc) assertFxSoldAccountNonNegative({ receipts: root.receipts, payments: root.payments, fxRecords: root.fxRecords }, acc, BigInt(mistMoneyMinor(m.amount)), m.date || today);
      }
      m.reversed = { at: c.now, actor: c.actorName, actorId: c.actorId, reason };
      if (m.kind === 'refund') root.payments.push({ id: c.id(), code: nextCode('PAY', root.payments, c.now), date: today, payee: m.supplier, amount: m.amount, currency: m.currency, ref: `冲回退款登记 ${m.code} · ${reason}`, ...(refundAccount ? { accountId: refundAccount } : {}), ...(m.paymentId ? { reversalOf: m.paymentId } : {}) } as MistPayment);
      event(root, c, m.id, `冲回剩余预付${m.kind === 'refund' ? '退款' : '转抵'} ${m.code}：${reason}`);
      return { id: m.id };
    }
    case 'payable.payment.backfill': {
      // 系统上线前已付、没有付款申请的款：按凭证补登到付款计划的对应一期，不再补走审批，留操作人记录；错了可冲回付款。
      if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
      const plan = s.plans.find(x => x.id === text(p.planId, '付款计划')) || fail('付款计划不存在', 'NOT_FOUND');
      if (plan.state !== 'active') fail(`${plan.code} 已取消`, 'PRECONDITION');
      const po = (root.fulfillment?.purchases || []).find(x => x.id === plan.purchaseId) || fail('来源合同不存在', 'NOT_FOUND');
      if (po.state !== 'approved') fail(`${po.code} 不在已批准状态，不能补登付款`, 'PRECONDITION');
      const date = day(p.date, '实际付款日期'); if (date > today) fail('付款日期不能在未来');
      const amount = minor(p.amount, '补登金额'), used = planRequestedMinor(root, plan.id);
      if (BigInt(used) + BigInt(amount) > BigInt(mistMoneyMinor(plan.amount))) fail(`${plan.code} 剩余 ${fx(major(mistMoneyMinor(plan.amount) - used))} ${plan.currency}（已扣除申请和已补登），本次补登超出`);
      const reference = text(p.reference, '付款凭证号 / 银行流水号', true, 120);
      if (s.payments.some(x => x.supplierId === plan.supplierId && key(x.reference) === key(reference) && !paymentReversed(root, x.id))) fail(`凭证号 ${reference} 已登记过这家供应商的付款，请核对是否重复`, 'CONFLICT');
      const stage = planStage(plan); let bill: SupplierBill | undefined;
      if (stage === 'prepayment') {
        if (confirmedSettlements(root, po.id).some(x => x.final)) fail(`${po.code} 已完成最终结算，不能补登预付款`, 'PRECONDITION');
        if (p.billId) fail('预付款补登挂在合同上，不分配到票据');
      }
      else {
        bill = s.bills.find(b => b.id === text(p.billId, '对应票据（进度款 / 尾款须对应已登记的供应商票据）')) || fail('应付票据不存在', 'NOT_FOUND');
        assertBillAllocatable(bill, plan.supplierId, plan.currency);
        if (!billAllForPurchase(bill, po.id)) fail(`${bill.code} 须全部属于合同 ${po.code}，才能对应付款计划补登`);
        const room = billOpenMinor(root, bill) - billRequestedUnpaidMinor(root, bill.id);
        if (amount > room) fail(`${bill.code} 可补登 ${fx(major(Math.max(0, room)))} ${bill.currency}（未付扣除待付申请），本次超出`);
      }
      const isFinalBackfillClearing = amount > 0 && (
        Boolean(bill && amount === billOpenMinor(root, bill))
        || BigInt(planPaidMinor(root, plan.id)) + BigInt(amount) >= BigInt(mistMoneyMinor(plan.amount))
      );
      if (!isFinalBackfillClearing && s.payments.length >= 20000) fail('供应商付款记录已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      const account = payingAccount(root, p.accountId, plan.currency, date, amount);
      const fileIds = files(root, p.fileIds);
      const note = text(p.note, '补登说明', false, 1000);
      const id = c.id(), paymentId = c.id(), code = nextCode('PAY', root.payments, c.now);
      const payment: SupplierPayment = { id, paymentId, code, supplierId: plan.supplierId, supplier: plan.supplier, date, amount: major(amount), currency: plan.currency, reference, fileIds, note, createdAt: c.now, actor: c.actorName, actorId: c.actorId, purpose: stage === 'prepayment' ? 'prepayment' : 'bill', planId: plan.id, backfill: true, ...(stage === 'prepayment' ? { purchaseId: po.id } : {}) };
      const prevRootPaymentsLen = root.payments.length;
      const prevPayablesPaymentsLen = s.payments.length;
      const prevAllocationsLen = s.allocations.length;
      try {
        root.payments.push({ id: paymentId, code, date, payee: plan.supplier, amount: major(amount), currency: plan.currency, ref: reference, ...account } as MistPayment);
        s.payments.push(payment);
        if (bill) allocate(root, c, payment, [{ billId: bill.id, amount: major(amount) }]);
      } catch (err) {
        root.payments.length = prevRootPaymentsLen;
        s.payments.length = prevPayablesPaymentsLen;
        s.allocations.length = prevAllocationsLen;
        throw err;
      }
      const held = relationHoldReason(root, { supplierId: plan.supplierId });
      event(root, c, id, `历史补登付款 ${code}：${plan.code} ${PLAN_STAGE_LABEL[stage]} · ${fx(major(amount))} ${plan.currency} · 凭证 ${reference} · 付款日 ${date}（系统上线前已付，未走付款申请）${held ? `；登记时：${held}` : ''}`);
      return { id };
    }
    case 'payable.payment.plan': {
      if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
      const payment = s.payments.find(x => x.id === text(p.supplierPaymentId, '供应商付款')) || fail('供应商付款不存在', 'NOT_FOUND');
      if (payment.requestId || payment.backfill) fail('按申请付款或历史补登的付款已随申请 / 补登对应计划', 'PRECONDITION');
      if (paymentReversed(root, payment.id)) fail(`${payment.code} 已冲回`, 'PRECONDITION');
      if (p.planId === null || p.planId === '') {
        if (!payment.planLinked) fail(`${payment.code} 没有对应付款计划`, 'PRECONDITION');
        const old = s.plans.find(x => x.id === payment.planId); delete payment.planId; delete payment.planLinked;
        event(root, c, payment.id, `取消旧付款 ${payment.code} 与计划 ${old?.code || ''} 的对应`);
        return { id: payment.id };
      }
      if (payment.planId) fail(`${payment.code} 已对应计划，请先取消对应`, 'PRECONDITION');
      const plan = s.plans.find(x => x.id === text(p.planId, '付款计划')) || fail('付款计划不存在', 'NOT_FOUND');
      if (plan.state !== 'active') fail(`${plan.code} 已取消`, 'PRECONDITION');
      if (plan.supplierId !== payment.supplierId || plan.currency !== payment.currency) fail(`${plan.code} 与这笔付款的供应商或币种不同`);
      if (planStage(plan) === 'prepayment') { if (payment.purpose !== 'prepayment' || payment.purchaseId !== plan.purchaseId) fail(`${payment.code} 不是合同 ${plan.purchaseCode} 的预付款`); }
      else if (payment.purpose === 'prepayment') fail(`${payment.code} 没有分配到合同 ${plan.purchaseCode} 的票据，不能对应${PLAN_STAGE_LABEL[planStage(plan)]}计划`);
      else {
        const paymentAllocs = activeAllocations(root).filter(a => a.supplierPaymentId === payment.id);
        if (!paymentAllocs.length) fail(`${payment.code} 没有分配到合同 ${plan.purchaseCode} 的票据，不能对应${PLAN_STAGE_LABEL[planStage(plan)]}计划`);
        if (!paymentAllocs.every(a => billAllForPurchase(s.bills.find(b => b.id === a.billId), plan.purchaseId))) fail(`${payment.code} 所分配票据须全部属于合同 ${plan.purchaseCode}，不能对应${PLAN_STAGE_LABEL[planStage(plan)]}计划`);
      }
      const used = planRequestedMinor(root, plan.id);
      if (BigInt(used) + BigInt(mistMoneyMinor(payment.amount)) > BigInt(mistMoneyMinor(plan.amount))) fail(`${plan.code} 剩余 ${fx(major(mistMoneyMinor(plan.amount) - used))} ${plan.currency}，这笔付款 ${fx(payment.amount)} 超出`);
      payment.planId = plan.id; payment.planLinked = { at: c.now, actor: c.actorName, actorId: c.actorId, note: text(p.note, '对应说明', false, 500) };
      event(root, c, payment.id, `旧付款 ${payment.code} 对应到${PLAN_STAGE_LABEL[planStage(plan)]}计划 ${plan.code}`);
      return { id: payment.id };
    }
    case 'payable.purchase.cancel': {
      // 合同未执行即取消：没有收货、结算、票据和在途付款申请；已付预付须选择让工厂退款或转抵到其他合同。
      if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
      const po = (root.fulfillment?.purchases || []).find(x => x.id === text(p.purchaseId, '采购合同')) || fail('采购合同不存在', 'NOT_FOUND');
      if (hasMaterialAtFactory(root, po.id)) fail('已有物料交给该加工分支，请先按原交接退回', 'PRECONDITION');
      if (po.state === 'draft' || po.state === 'rejected') {
        // 未生效的草稿 / 被退回单据（重复起草、不再采购）：直接作废留痕，不涉及收货与资金。
        const reason = text(p.reason, '作废原因', true, 1000);
        po.state = 'cancelled'; po.cancellation = { at: c.now, actor: c.actorName, actorId: c.actorId, reason, prepaid: 0 };
        root.events.unshift({ id: c.id(), entityType: 'procurement', entityId: po.id, at: c.now, actor: c.actorName, text: `${po.code} 作废未生效采购单：${reason}`, fileIds: [] });
        return { id: po.id };
      }
      if (po.state !== 'approved') fail(po.state === 'cancelled' ? `${po.code} 已取消` : `${po.code} 待审批，请审批人先退回再作废`, 'PRECONDITION');
      if (po.amendments?.some(a => a.state === 'pending')) fail(`${po.code} 有待审批的合同变更，请先处理或撤回后再取消`, 'PRECONDITION');
      if (po.warehouseTransfers?.length) fail(`${po.code} 已有发往仓库的在途记录，请先核实处理后再取消`, 'PRECONDITION');
      if ((root.fulfillment?.receipts || []).some(r => r.purchaseId === po.id && !r.reversed)) fail(`${po.code} 已有收货记录，不能直接取消；请先冲回误登记收货，或走结算 / 拒收退换`, 'PRECONDITION');
      const branchIds = new Set(root.productions.filter(branch => branch.sourcePurchaseId === po.id).map(branch => branch.id));
      if ((root.fulfillment?.productionFacts || []).some(fact => branchIds.has(fact.productionId) && fact.completion)) fail(`${po.code} 已有最终完工记录，不能按未执行合同取消；请先处理履约与结算`, 'PRECONDITION');
      if ((root.fulfillment?.productionFacts || []).some(fact => branchIds.has(fact.productionId) && fact.intakes?.some(r => r.status === 'pending'))) fail(`${po.code} 关联的生产分支有待审批的在制承接，请先处理后再取消`, 'PRECONDITION');
      if (branchIds.size > 0 && (root.internalDeliveries || []).some(d => !d.cancelled && branchIds.has(d.productionId))) fail(`${po.code} 关联的生产分支已有未取消的内部交付记录，请先处理或取消后再取消合同`, 'PRECONDITION');
      if (branchIds.size > 0 && (root.fulfillment?.qcTasks || []).some(q => q.source?.kind === 'orderLine' && !!q.source.productionId && branchIds.has(q.source.productionId) && (q.state === 'pending' || q.state === 'working' || q.state === 'awaiting_business'))) fail(`${po.code} 关联的生产分支仍有未完成的 QC 任务，请先取消或处理 QC 任务后再取消合同`, 'PRECONDITION');
      if (branchIds.size > 0 && (root.fulfillment?.shippingPlans || []).some(sp => sp.state === 'planned' && sp.lines.some(l => !!l.productionId && branchIds.has(l.productionId)))) fail(`${po.code} 关联的生产分支已有待转出运计划，请先调整或取消出运计划`, 'PRECONDITION');
      if (branchIds.size > 0 && (root.fulfillment?.shipments || []).some(sh => sh.state !== 'cancelled' && sh.lines.some(l => !!l.productionId && branchIds.has(l.productionId)))) fail(`${po.code} 关联的生产分支已有未取消出运单，不能直接取消`, 'PRECONDITION');
      if (openQcChargebacks(root, po.id).length > 0) fail(`${po.code} 有未结 QC 质量扣款，请先完成结算或处置后再取消`, 'PRECONDITION');
      if (s.settlements.some(x => x.purchaseId === po.id && (x.state === 'pending' || x.state === 'confirmed'))) fail(`${po.code} 有待复核或已确认的结算，不能取消`, 'PRECONDITION');
      if (s.bills.some(b => b.state === 'open' && b.lines.some(l => l.purchaseId === po.id))) fail(`${po.code} 已登记供应商票据，请先由财务作废票据`, 'PRECONDITION');
      const planIds = new Set(s.plans.filter(x => x.purchaseId === po.id).map(x => x.id));
      if (s.requests.some(r => (r.state === 'pending' || r.state === 'approved') && (r.purchaseId === po.id || (r.planId && planIds.has(r.planId))))) fail(`${po.code} 有待审批或已批准未付的付款申请，请先撤回`, 'PRECONDITION');
      const pendingInbound = (root.fulfillment?.purchases || []).find(x =>
        x.id !== po.id
        && x.state === 'cancelled'
        && x.cancellation?.prepayment === 'transfer'
        && x.cancellation.targetPurchaseId === po.id
        && purchasePrepaymentAvailableMinor(root, x.id) > 0,
      );
      if (pendingInbound) fail(`${po.code} 仍被已取消合同 ${pendingInbound.code} 指定为待转抵目标，请先完成或处理该笔预付转抵后再取消`, 'PRECONDITION');
      const reason = text(p.reason, '取消原因', true, 1000), prepaid = purchasePrepaymentAvailableMinor(root, po.id);
      let disposition: Pick<NonNullable<typeof po.cancellation>, 'prepayment' | 'targetPurchaseId' | 'targetPurchaseCode'> = {};
      if (prepaid > 0) {
        if (p.prepayment !== 'refund' && p.prepayment !== 'transfer') fail(`${po.code} 已付预付 ${fx(major(prepaid))} ${po.currency}，请选择让工厂退款，或转抵到这家工厂的其他合同`);
        if (p.prepayment === 'transfer') {
          const target = prepaymentTransferTargets(root, po.id).find(x => x.id === text(p.targetPurchaseId, '转抵合同')) || fail('转抵合同须为同一供应商、同币种、已批准且未最终结算的在用合同', 'PRECONDITION');
          const targetRoomBig = purchasePrepaymentTransferRoomMinorBig(root, target);
          if (BigInt(prepaid) > targetRoomBig) {
            const roomDisplay = targetRoomBig > BigInt(0) ? fx(major(toSafeMinor(targetRoomBig, '转抵合同可承接预付空间'))) : '0.00';
            fail(`${target.code} 剩余可承接预付空间为 ${roomDisplay} ${target.currency}，待转抵预付 ${fx(major(prepaid))} ${po.currency} 超出目标合同净额上限`, 'PRECONDITION');
          }
          disposition = { prepayment: 'transfer', targetPurchaseId: target.id, targetPurchaseCode: target.code };
        } else disposition = { prepayment: 'refund' };
      }
      po.state = 'cancelled'; po.cancellation = { at: c.now, actor: c.actorName, actorId: c.actorId, reason, prepaid: major(prepaid), ...disposition };
      for (const branch of root.productions.filter(x => x.sourcePurchaseId === po.id && !x.closed)) { branch.closed = { at: c.now, actor: c.actorName, reason: `合同 ${po.code} 取消：${reason}` }; branch.risk = '合同已取消，生产分支关闭'; }
      if (branchIds.size > 0) {
        for (const task of root.fulfillment?.qcTasks || []) {
          if (task.source?.kind !== 'orderLine' || !task.source.productionId || !branchIds.has(task.source.productionId)) continue;
          for (const disp of task.dispositions || []) {
            if (disp.kind === 'concession' && disp.status === 'pending') {
              disp.status = 'rejected';
              disp.decision = { actorId: c.actorId, actor: c.actorName, at: c.now, decision: 'rejected', note: '关联采购合同已取消，原申请自动失效' };
            }
          }
        }
      }
      for (const plan of s.plans.filter(x => x.purchaseId === po.id && x.state === 'active')) { plan.state = 'cancelled'; plan.cancelled = { at: c.now, actor: c.actorName, reason: '合同取消：' + reason }; }
      const tail = prepaid <= 0 ? '' : disposition.prepayment === 'refund' ? `；已付预付 ${fx(major(prepaid))} ${po.currency} 待工厂退回，到账后由财务登记` : `；已付预付 ${fx(major(prepaid))} ${po.currency} 待财务转抵到 ${disposition.targetPurchaseCode}`;
      root.events.unshift({ id: c.id(), entityType: 'procurement', entityId: po.id, at: c.now, actor: c.actorName, text: `合同取消：${reason}${tail}`, fileIds: [] });
      return { id: po.id };
    }
    case 'payable.payment.allocate': {
      const payment = s.payments.find(x => x.id === text(p.supplierPaymentId, '供应商付款')) || fail('供应商付款不存在', 'NOT_FOUND');
      if (paymentReversed(root, payment.id)) fail(`${payment.code} 已冲回，不能再分配`, 'PRECONDITION');
      if (payment.purpose === 'prepayment') fail('预付款等结算确认后抵扣，不能直接分配到票据', 'PRECONDITION');
      if (payment.purpose === 'settlement') fail('按结算先付的款等票据关联结算后自动抵扣，不能直接分配', 'PRECONDITION');
      if (!Array.isArray(p.allocations) || !p.allocations.length) fail('请选择要分配的票据');
      // 绑定付款计划或经审批按票付款申请的付款，冲回后重新分配时不得改配到其他采购合同的未批准票据。
      const boundPlan = payment.planId ? (s.plans.find(x => x.id === payment.planId) || fail('付款绑定的付款计划不存在，无法重新分配', 'PRECONDITION')) : undefined;
      const boundRequest = payment.requestId ? s.requests.find(x => x.id === payment.requestId) : undefined;
      const requestPlanPurchaseId = boundRequest?.purpose === 'bill' && boundRequest.planId
        ? (s.plans.find(x => x.id === boundRequest.planId)?.purchaseId ?? boundRequest.purchaseId)
        : undefined;
      const approvedBillIds = boundRequest?.purpose === 'bill' ? new Set(boundRequest.lines.map(l => l.billId)) : undefined;
      const approvedPurchaseIds = boundRequest?.purpose === 'bill'
        ? new Set(boundRequest.lines.flatMap(l => s.bills.find(b => b.id === l.billId)?.lines.map(bl => bl.purchaseId) ?? []))
        : undefined;
      for (const row of p.allocations as AllocationInput) {
        const billId = text(row?.billId, '应付票据');
        const bill = s.bills.find(b => b.id === billId) || fail('应付票据不存在', 'NOT_FOUND');
        if (boundPlan && !billAllForPurchase(bill, boundPlan.purchaseId)) {
          fail(`${payment.code} 绑定付款计划 ${boundPlan.code}，所分配票据 ${bill.code} 须全部属于合同 ${boundPlan.purchaseCode}`, 'PRECONDITION');
        }
        if (requestPlanPurchaseId && !billAllForPurchase(bill, requestPlanPurchaseId)) {
          fail(`${payment.code} 对应已批准付款申请 ${boundRequest!.code}，所分配票据 ${bill.code} 须全部属于原合同`, 'PRECONDITION');
        }
        if (boundRequest?.purpose === 'bill' && approvedPurchaseIds) {
          const matchesApprovedBill = approvedBillIds?.has(bill.id) ?? false;
          const matchesApprovedContracts = bill.lines.length > 0 && bill.lines.every(bl => approvedPurchaseIds.has(bl.purchaseId));
          if (!matchesApprovedBill && !matchesApprovedContracts) {
            fail(`${payment.code} 对应已批准付款申请 ${boundRequest.code}，不能改配到其他采购合同的票据 ${bill.code}`, 'PRECONDITION');
          }
        }
      }
      const applied = allocate(root, c, payment, p.allocations);
      event(root, c, payment.id, `分配付款 ${payment.code} 到 ${applied} 张票据`);
      return { id: payment.id, applied };
    }
  }
  return fail('未知应付操作');
}
