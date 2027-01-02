import { parseMoneyMinor } from '../../../../server/src/shared/mistReconcileMath';
import { addToMap } from '../../../../server/src/shared/numericMap';
import {PayableDialog as Dialog,PayableDialogRecovery} from './PayableDialog';
import {SupplierInvoiceTypeDialog} from './SupplierInvoiceTypeDialog';
import {SUPPLIER_INVOICE_TYPES,billRebateLock,disposalReviewBlocker,supplierPayee,payeeText,type SupplierInvoiceType} from '../../../../server/src/shared/mistPayables';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';
import { isDomesticShipment } from '../../../../server/src/shared/mistDomesticTrade';
import { interfaceLocale, uiText, ui, uiUnit } from '../../../../services/interfaceLanguage';
import {businessNow, safeBusinessDate} from '../runtime/businessClock';
/** 应付待办：供应商票据 → 应付余额 → 付款申请（主管审批）→ 实际付款与多票分配。只用已登记事实，不用合同金额猜应付。
 *  预付款：财务按合同登记预付计划 → 申请 → 主管审批 → 实付；预付挂在合同上等结算抵扣。登记错误由财务冲回，原记录保留。 */
import { BaseDataImportButton } from './modules/BaseDataImport';
import { MIST_FINANCE_SCOPES } from '../../../../server/src/shared/mistFinancePermissions';
import React from 'react';
import { Banner, Button, Card, CardHeader, Checkbox, DataTable, EmptyState, Facts, Field, FormGrid, Mono, ObjectCell, Pagination, Pill, SearchField, Segmented, Select, TextArea, TextInput, Toolbar, useToast, type Column, type Tone } from '../../../../components/mist';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import { payableBills, payableSources, supplierPayableSummary, supplierPayments, payablesCommandPermissions, prepaymentPlans, paymentRequests, paymentTierDetails, billRequestedUnpaidMinor, PAYMENT_REQUEST_SCOPES, SETTLEMENT_SCOPES, supplierSettlements, invoiceableSettlements, purchaseRequiresSettlementLink, paymentPlanStageLabel, type PaymentPlanStage, type PayableBillView, type PayablesCommand, type SupplierPaymentView, type PaymentRequest, type PrepaymentPlanView, type SettlementView, purchaseContractMinor, purchasePrepaymentReadback, supplierDeductions, deductibleRecoveries, supplierSettlements as settlementsOf, type PrepaymentMove } from '../../../../server/src/shared/mistPayables';
import { useMistWorkspace } from '../runtime/workspace';
import { useMistSession } from '../runtime/auth';
import { useNav } from '../nav';
// 到期日按合同付款条件从发票日起算（“N 天”加天数，其余当日到期），财务可改。
import { suggestedReceivableDue } from '../../../../server/src/shared/mistTradeTerms';
import { View as AppView } from '../../../../types';
import { DraftFiles } from './modules/fulfillmentKit';
import { ActionBar, DetailBlock, DetailBody, ListDetail, RecordDisclosure, useTablePagination } from './modules/pageKit';
import { downloadMistCsv } from './OrderListPage';
import { SettlementConfirmDialog, SettlementDetail, SettlementSubmitDialog, settlementColumns } from './FinanceSettlements';
import { BillLinkDialog, DeductionDialog, DeductionList, PrepaymentMoveDialog, PrepaymentResidual } from './FinanceCloseout';
import { AdvanceRequestDialog, BackfillDialog, PlanLinkDialog, SettlementAdvance, advancePill, PayingAccountField, defaultPayingAccount, payingAccounts } from './FinancePayments';
import { maxValidRevision } from './modules/useRevisionLock';
import { InlineReviewBar } from './InlineReviewBar';
import { OptionInput } from './OptionInput';
import { SUPPLIER_PAYMENT_TRIGGERS, VAT_RATES } from '../runtime/tradeOptions';
import { usePageFailure } from '../runtime/errorPresentation';
import { FailureNotice } from '../runtime/FailureNotice';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { isOrderWritableInScope } from './modules/PricingPage';

type View = 'bills' | 'requests' | 'settlements' | 'prepay' | 'sources' | 'payments';
function payableTargetView(state: MistState | null | undefined, id?: string): View | undefined {
  if (!id) return;
  if (state?.payables?.payments?.some(row=>row.id===id)) return 'payments';
  if (state?.payables?.settlements?.some(row=>row.id===id)) return 'settlements';
  if (state?.payables?.requests?.some(row=>row.id===id)) return 'requests';
  if (state?.payables?.plans?.some(row=>row.id===id)) return 'prepay';
  if (state?.payables?.bills?.some(row=>row.id===id)) return 'bills';
}
/** 应付区内的视图深链：section 形如 payables:sources（财务首屏「待登记票据」卡）。 */
function payableSectionView(section?: string): View | undefined { return section?.split(':')[1] === 'sources' ? 'sources' : undefined; }
/** 应付区内的供应商筛选深链：section 形如 payables:supplier:<supplierId>（供应商 360「应付待办」入口）。 */
function payableSectionSupplierId(section?: string): string {
  return section?.startsWith('payables:supplier:') ? section.slice('payables:supplier:'.length).trim() : '';
}
const REQ: Record<PaymentRequest['state'], { tone: Tone; label: string }> = { pending: { tone: 'warn', label: '待主管审批' }, approved: { tone: 'accent', label: '已批准待付' }, rejected: { tone: 'bad', label: '已退回' }, paid: { tone: 'ok', label: '已付款' }, cancelled: { tone: 'neutral', label: '已撤回' } };
const requestBadge = (r: PaymentRequest): { tone: Tone; label: string } => r.state === 'pending' && (r.approvals || []).some(a => a.decision === 'approved') ? { tone: 'warn', label: '待二级审批' } : REQ[r.state];
const STATUS: Record<PayableBillView['status'], { tone: Tone; label: string }> = { unpaid: { tone: 'warn', label: '未付款' }, partial: { tone: 'accent', label: '部分付款' }, paid: { tone: 'ok', label: '已付清' }, void: { tone: 'neutral', label: '已作废' }, held: { tone: 'warn', label: '待关联结算' } };
const KIND = { material: '采购', finished: '成品采购', processing: '委外加工' } as const;
export const apMoney = (amount: number, currency: string) => `${Number.isFinite(amount) ? amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'} ${currency === 'UNKNOWN' ? uiText('待核对') : currency}`;
export const apUnitPrice = (amount: number, currency: string) => `${Number.isFinite(amount) ? amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) : '—'} ${currency}`;
const cents = (value: string) => parseMoneyMinor(value) ?? NaN;
// `paid` is direct allocation only; bill clearance also includes the recorded credit sources.
const billClearedMinor = (bill: PayableBillView) => bill.status === 'void' ? 0 : [bill.paid,bill.prepaymentCredit,bill.advanceCredit,bill.deducted].reduce((sum,value)=>sum+Math.round(value*100),0);
const today = () => platformBusinessDate(businessNow());
const validRevision = (revision: unknown): number | undefined => typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const PAGE_SIZE = 20;
const fmtDay = (at?: string) => safeBusinessDate(at);
const fmtQty = (qty: number, unit?: string | null) => { const u = uiUnit(unit); return u ? `${qty} ${u}` : `${qty}`; };

/** 供应商下拉：来自已批准合同或已登记票据，按供应商标识去重。 */
export function payableSupplierOptions(state: MistState | null, canReadSuppliers = true) {
  const map = new Map<string, string>();
  for (const p of state?.fulfillment.purchases || []) if (p.state === 'approved') map.set(p.supplierId, canReadSuppliers ? p.supplier : uiText('已隐藏'));
  for (const b of state?.payables?.bills || []) map.set(b.supplierId, canReadSuppliers ? b.supplier : uiText('已隐藏'));
  return [...map.entries()].map(([value, label]) => ({ value, label, preserveLabel: true })).sort((a, b) => a.label.localeCompare(b.label) || a.value.localeCompare(b.value));
}

type BillDraft = { invoiceType?:SupplierInvoiceType; supplierId: string; invoiceNo: string; invoiceDate: string; taxAmount: string; taxRate: string; due: string; dueBasis: string; note: string; lines: Record<string, string>; links: Record<string, string>; fileIds?: string[] };
/** mode：request = 申请票据付款；pay = 按已批准申请登记实付；allocate = 把未分配金额分到票据。 */
type PayDraft = { mode: 'request' | 'pay' | 'allocate'; paymentId?: string; requestId?: string; planId?: string; supplierId: string; currency: string; date: string; amount: string; reference: string; accountId?: string; note: string; allocations: Record<string, string>; fileIds?: string[] };
const billDraftSnapshot = (draft: BillDraft) =>
  stableJson({
    invoiceType: draft.invoiceType || '',
    supplierId: draft.supplierId,
    invoiceNo: draft.invoiceNo,
    invoiceDate: draft.invoiceDate,
    taxAmount: draft.taxAmount,
    taxRate: draft.taxRate,
    due: draft.due,
    dueBasis: draft.dueBasis,
    note: draft.note,
    lines: draft.lines,
    links: Object.fromEntries(Object.entries(draft.links).filter(([, v]) => v !== '')),
    fileIds: draft.fileIds || [],
  });
const payDraftSnapshot = (draft: PayDraft) =>
  stableJson({
    mode: draft.mode,
    paymentId: draft.paymentId || '',
    requestId: draft.requestId || '',
    planId: draft.planId || '',
    supplierId: draft.supplierId,
    currency: draft.currency,
    date: draft.date,
    amount: draft.amount,
    reference: draft.reference,
    accountId: draft.accountId || '',
    note: draft.note,
    allocations: Object.fromEntries(Object.entries(draft.allocations).filter(([, v]) => v !== '')),
    fileIds: draft.fileIds || [],
  });
type PlanDraft = { stage: PaymentPlanStage; purchaseId: string; amount: string; trigger: string; basis: string; due: string; note: string };
type PreDraft = { planId: string; amount: string; reason: string; fileIds?: string[] };
type ReasonKind = 'void' | 'reverse-payment' | 'reverse-allocation' | 'cancel-request' | 'cancel-plan' | 'return-settlement' | 'cancel-settlement' | 'reverse-settlement' | 'reverse-deduction' | 'reverse-prepayment';
/** 票据行关联选项中的“发票先到、结算确认后再关联”。 */
const HELD = '__held';
/** 合同付款条件写明“N% 预付 / 定金 / 订金”时，按合同金额 × N% 预填预付款计划金额（可改）。 */
export function termsPrepayment(po: { quantity: number; price: number; terms?: string; priceMasked?: boolean }) {
  if (po.priceMasked) return '';
  const match = (po.terms || '').match(/(\d+(?:\.\d+)?)\s*%\s*(?:的)?\s*(?:预付|定金|订金)|(?:预付|定金|订金)\s*(\d+(?:\.\d+)?)\s*%/);
  const rawPct = match ? (match[1] ?? match[2]) : '';
  const pct = rawPct ? Number(rawPct) : NaN;
  if (!(pct > 0 && pct <= 100)) return '';
  let rawMinor: number;
  try {
    rawMinor = purchaseContractMinor(po);
  } catch {
    return '';
  }
  const contractMinor = BigInt(rawMinor);
  const [whole, frac = ''] = rawPct.split('.');
  const scale = BigInt(10) ** BigInt(frac.length);
  const pctScaled = BigInt(whole) * scale + BigInt(frac || '0');
  const denom = BigInt(100) * scale;
  const prepayMinor = Number((contractMinor * pctScaled + denom / BigInt(2)) / denom);
  return String(prepayMinor / 100);
}
const REASON: Record<ReasonKind, { title: string; label: string; action: string; description: string; done: string }> = {
  void: { title: '作废供应商票据', label: '作废原因', action: '确认作废', description: '作废后不再计入应付，合同可重新登记票据；原记录保留，不删除。', done: '票据已作废' },
  'reverse-payment': { title: '付款冲回', label: '冲回原因', action: '确认冲回', description: '原付款记录保留，另记一笔反向记录；分到票据的金额一并冲回，票据恢复未付。对应付款申请回到“已批准待付”。', done: '付款已冲回' },
  'reverse-allocation': { title: '冲回分配', label: '冲回原因', action: '确认冲回', description: '原分配保留并另记反向记录；金额回到这笔付款的未分配，可重新分配。', done: '分配已冲回' },
  'cancel-request': { title: '撤回付款申请', label: '撤回原因', action: '确认撤回', description: '撤回后不能再按此申请付款；占用的票据或预付额度释放。', done: '付款申请已撤回' },
  'cancel-plan': { title: '取消付款计划', label: '取消原因', action: '确认取消', description: '仅在没有付款申请时可取消；原计划保留。', done: '付款计划已取消' },
  'return-settlement': { title: '退回结算', label: '退回原因', action: '确认退回', description: '退回给提交人修正；所选收货记录释放，可重新提交。', done: '结算已退回' },
  'cancel-settlement': { title: '撤回结算', label: '撤回原因', action: '确认撤回', description: '撤回待复核的结算；所选收货记录释放。', done: '结算已撤回' },
  'reverse-settlement': { title: '冲回结算', label: '冲回原因', action: '确认冲回', description: '原结算保留并标记已冲回；收货记录与预付抵扣释放，可重新结算。已关联票据时须先作废票据。', done: '结算已冲回' },
  'reverse-deduction': { title: '冲回索赔扣款', label: '冲回原因', action: '确认冲回', description: '原扣款保留并标记已冲回，票据未付恢复；若追偿因扣满而落实，回到“工厂已同意、待落实”。', done: '索赔扣款已冲回' },
  'reverse-prepayment': { title: '冲回剩余预付处理', label: '冲回原因', action: '确认冲回', description: '原记录保留并标记已冲回，金额回到来源合同的剩余预付；退款冲回另记一笔反向收付款。转入合同已使用转入预付时不能冲回。', done: '剩余预付处理已冲回' },
};

export function FinancePayables() {
  const { state, loading, error, refresh, run, saving, pending, pendingCreate, workspace, recover, dismissError, getLiveRevision } = useMistWorkspace(), session = useMistSession(), { route, go } = useNav(), toast = useToast();
  const hasPending = Boolean(pending || pendingCreate);
  const billStatusMeta = (status: string) => STATUS[status as PayableBillView['status']] ?? { label: status || '未知状态', tone: 'neutral' as const };
  const canBill = session.hasPermission(MIST_FINANCE_SCOPES.invoice), canPay = session.hasPermission(MIST_FINANCE_SCOPES.voucher), canAllocate = session.hasPermission(MIST_FINANCE_SCOPES.reconcile), canRequest = session.hasPermission(PAYMENT_REQUEST_SCOPES.create as any), canSettle = session.hasPermission(SETTLEMENT_SCOPES.submit as any), canConfirm = canAllocate, canReviewDisposal = canConfirm && session.hasPermission('invoices:read') && session.hasPermission('vouchers:read') && session.hasPermission('procurement:read'), canReadTaxBase = session.hasPermission('sensitive:tax_base'), canReadSuppliers = session.hasPermission('suppliers:read'), canReadCustomers = session.hasPermission('relations:read'), canReadSupplierBank = session.hasPermission('invoices:write') || session.hasPermission('vouchers:read') || session.hasPermission('vouchers:write'), day = today();
  const maskSupplier = (raw?: string) => (canReadSuppliers ? (raw || '') : uiText('已隐藏'));
  const payableHiddenNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskPayableText = React.useCallback(
    (raw?: string | null) => (raw && payableHiddenNames.length ? replaceHiddenCounterpartyNames(raw, payableHiddenNames) : (raw || '')),
    [payableHiddenNames],
  );
  const stripPayableSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, payableHiddenNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [payableHiddenNames, canReadCustomers, canReadSuppliers],
  );
  const routedView = payableTargetView(state, route.id), sectionView = payableSectionView(route.section), routedSupplierId = payableSectionSupplierId(route.section);
  const [view, setView] = React.useState<View>(() => routedView ?? sectionView ?? 'bills');
  const [selected, setSelected] = React.useState(route.id || ''), [drawer, setDrawer] = React.useState(!!route.id);
  const [filter, setFilter] = React.useState<'open' | 'overdue' | 'all'>('open');
  const [settlementFilter, setSettlementFilter] = React.useState<'all' | SettlementView['state']>('all');
  const [query, setQuery] = React.useState('');
  const [supplierFilter, setSupplierFilter] = React.useState(routedSupplierId);
  const [page, setPage] = React.useState(1);
  const workspaceScopeKey = `${session.sessionKey??session.user?.id??''}:${workspace?.id??''}`;
  const [billDraft, setBillDraft] = React.useState<BillDraft | null>(null), [payDraft, setPayDraft] = React.useState<PayDraft | null>(null), [reasonDraft, setReasonDraft] = React.useState<{ kind: ReasonKind; id: string; reason: string } | null>(null);
  const [billInitialSnapshot, setBillInitialSnapshot] = React.useState<string | null>(null), [payInitialSnapshot, setPayInitialSnapshot] = React.useState<string | null>(null);
  const billDirty = Boolean(billDraft && canBill && !hasPending && billInitialSnapshot !== null && billDraftSnapshot(billDraft) !== billInitialSnapshot);
  const payDirty = Boolean(payDraft && !hasPending && payInitialSnapshot !== null && payDraftSnapshot(payDraft) !== payInitialSnapshot);
  const billUnsaved = useUnsavedGuard({ dirty: billDirty });
  const payUnsaved = useUnsavedGuard({ dirty: payDirty });
  const [planDraft, setPlanDraft] = React.useState<PlanDraft | null>(null), [preDraft, setPreDraft] = React.useState<PreDraft | null>(null), [preInitialSnapshot, setPreInitialSnapshot] = React.useState<string | null>(null);
  const [settleOpen, setSettleOpen] = React.useState(false), [resubmitSettlement, setResubmitSettlement] = React.useState<SettlementView | null>(null), [confirmId, setConfirmId] = React.useState(''), [unlinkPlanId, setUnlinkPlanId] = React.useState('');
  const [linkId, setLinkId] = React.useState(''), [deductId, setDeductId] = React.useState(''), [moveDraft, setMoveDraft] = React.useState<{ kind: 'refund' | 'transfer'; purchaseId: string } | null>(null);
  const [advanceId, setAdvanceId] = React.useState(''), [backfillId, setBackfillId] = React.useState(''), [planLinkId, setPlanLinkId] = React.useState('');
  const [invoiceTypeId,setInvoiceTypeId]=React.useState('');
  const [disposalDraft,setDisposalDraft]=React.useState<{returnId:string;mode:'review'|'reverse';reason:string}|null>(null);
  const disposalUnsaved = useUnsavedGuard({ dirty: !!disposalDraft && canReviewDisposal && !hasPending && disposalDraft.reason.trim() !== '' });
  const planUnsaved = useUnsavedGuard({ dirty: !!planDraft && canBill && !hasPending && !!(planDraft.purchaseId || planDraft.amount.trim() || planDraft.trigger.trim() || planDraft.basis.trim() || planDraft.due || planDraft.note.trim()) });
  const preDirty = Boolean(preDraft && canRequest && !hasPending && preInitialSnapshot !== null && stableJson({ amount: preDraft.amount, reason: preDraft.reason, fileIds: preDraft.fileIds || [] }) !== preInitialSnapshot);
  const preUnsaved = useUnsavedGuard({ dirty: preDirty });
  const reasonUnsaved = useUnsavedGuard({ dirty: !!reasonDraft && !hasPending && reasonDraft.reason.trim() !== '' });
  const [working, setWorking] = React.useState(false), [billUploading, setBillUploading] = React.useState(false), [payUploading, setPayUploading] = React.useState(false), [preUploading, setPreUploading] = React.useState(false), [operationFailureState, setOperationFailureState] = React.useState<{ text: string; server: boolean } | null>(null), [recovering,setRecovering]=React.useState(false);
  const setFailure = (text: string) => setOperationFailureState(text ? { text, server: false } : null);
  const setServerFailure = (text: string) => setOperationFailureState(text ? { text, server: true } : null);
  const operationFailure = operationFailureState?.text ?? '';
  const inFlight = working || saving;
  const inFlightRef = React.useRef(inFlight);
  inFlightRef.current = inFlight;
  const busy = inFlight || loading || hasPending;
  const actionKey=`${session.sessionKey??session.user?.id??''}:${workspace?.id??''}:${route.id??''}`,actionScope=React.useRef(actionKey),scopeEpochRef=React.useRef(0),execLockRef=React.useRef(false),mounted=React.useRef(true);
  const dialogRevisions = React.useRef<Record<string, number | undefined>>({});
  const dialogUploadSteps = React.useRef<Record<string, number>>({});
  const propRevision = validRevision(workspace?.revision);
  const lastPropRevisionRef = React.useRef<{ scope: string; rev: number | undefined }>({ scope: actionKey, rev: propRevision });
  const liveRevisionRef = React.useRef<number | undefined>(propRevision);
  if (actionScope.current !== actionKey) {
    actionScope.current = actionKey;
    scopeEpochRef.current += 1;
    execLockRef.current = false;
    dialogRevisions.current = {};
    dialogUploadSteps.current = {};
  }
  if (lastPropRevisionRef.current.scope !== actionKey) {
    lastPropRevisionRef.current = { scope: actionKey, rev: propRevision };
    liveRevisionRef.current = propRevision;
  } else if (lastPropRevisionRef.current.rev !== propRevision) {
    lastPropRevisionRef.current = { scope: actionKey, rev: propRevision };
    if (propRevision === undefined) {
      liveRevisionRef.current = undefined;
    } else if (liveRevisionRef.current === undefined || propRevision > liveRevisionRef.current) {
      liveRevisionRef.current = propRevision;
    }
  }
  const captureRevision = (key: string) => {
    const latest = validRevision(getLiveRevision?.());
    if (latest !== undefined && (liveRevisionRef.current === undefined || latest > liveRevisionRef.current)) {
      liveRevisionRef.current = latest;
    }
    dialogRevisions.current[key] = liveRevisionRef.current;
    delete dialogUploadSteps.current[key];
  };
  const clearRevision = (key: string) => { delete dialogRevisions.current[key]; delete dialogUploadSteps.current[key]; };
  const noteDialogUpload = (key: string, addedCount: number) => {
    if (addedCount > 0 && Object.prototype.hasOwnProperty.call(dialogRevisions.current, key)) {
      dialogUploadSteps.current[key] = (dialogUploadSteps.current[key] || 0) + addedCount;
    }
  };
  const advanceRevision = (receiptRev: number | undefined, revisionKey?: string) => {
    if (receiptRev === undefined) return;
    if (liveRevisionRef.current === undefined || receiptRev > liveRevisionRef.current) {
      liveRevisionRef.current = receiptRev;
    }
    if (revisionKey && Object.prototype.hasOwnProperty.call(dialogRevisions.current, revisionKey)) {
      const currentDialogRev = dialogRevisions.current[revisionKey];
      if (currentDialogRev === undefined || receiptRev > currentDialogRev) {
        dialogRevisions.current[revisionKey] = receiptRev;
        delete dialogUploadSteps.current[revisionKey];
      }
    }
  };
  const unresolved=React.useRef<{epoch:number;scope:string;requestId:string;workspaceId:string;actorId:string;revisionKey?:string;expectedRevision?:number;done:(result:Record<string,unknown>)=>void}|null>(null);
  const billFailureRef=React.useRef<HTMLDivElement>(null);
  React.useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  React.useEffect(()=>{dialogRevisions.current={};dialogUploadSteps.current={};execLockRef.current=false;setWorking(false);setBillUploading(false);setPayUploading(false);setPreUploading(false);setRecovering(false);setFailure('');setQuery('');setBillDraft(null);setBillInitialSnapshot(null);setPayDraft(null);setPayInitialSnapshot(null);setReasonDraft(null);setPlanDraft(null);setPreDraft(null);setPreInitialSnapshot(null);setSettleOpen(false);setResubmitSettlement(null);setConfirmId('');setUnlinkPlanId('');setLinkId('');setDeductId('');setMoveDraft(null);setAdvanceId('');setBackfillId('');setPlanLinkId('');setInvoiceTypeId('');setDisposalDraft(null);},[actionKey]);
  const settlementPurchaseId = state?.fulfillment?.purchases?.find(purchase => purchase.id === route.id)?.id;
  React.useEffect(() => {
    if (!settlementPurchaseId) return;
    if (!canSettle) {
      if (!inFlightRef.current && !execLockRef.current) {
        clearRevision('settle');
        setSettleOpen(false);
      }
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(dialogRevisions.current, 'settle')) captureRevision('settle');
    setView('settlements'); setFailure(''); setSettleOpen(true);
  }, [settlementPurchaseId, canSettle, actionKey]);
  React.useEffect(() => {
    if (settlementPurchaseId && route.id === settlementPurchaseId) return;
    setSelected(route.id || ''); setDrawer(!!route.id); if (routedView) setView(routedView);
  }, [route.id, routedView, settlementPurchaseId]);
  // 财务首屏卡片带 section 深链进来时切到对应视图（route 每次导航都是新对象，重复点击仍生效）；带对象 ID 的深链仍按对象定位。
  React.useEffect(() => { if (sectionView && !route.id) { setView(sectionView); setSelected(''); setDrawer(false); } }, [sectionView, route]);
  React.useEffect(() => { setSupplierFilter(routedSupplierId); }, [routedSupplierId, route]);

  const derived = React.useMemo(() => {
    const bills = state ? payableBills(state, day) : [];
    const payments = state ? supplierPayments(state, day) : [];
    const sources = state ? payableSources(state) : [];
    const summary = state ? supplierPayableSummary(state, day) : [];
    const suppliers = payableSupplierOptions(state, canReadSuppliers);
    const requests = state ? paymentRequests(state) : [];
    let plans: PrepaymentPlanView[] = [];
    let plansDataError = false;
    if (state) {
      try { plans = prepaymentPlans(state); } catch { plans = []; plansDataError = true; }
    }
    const settlements = state ? supplierSettlements(state) : [];
    const approvedPurchases = (state?.fulfillment.purchases || []).filter(p => p.state === 'approved');
    const purchaseById = new Map((state?.fulfillment.purchases || []).map(p => [p.id, p]));
    const billById = new Map(bills.map(b => [b.id, b]));
    const paymentById = new Map(payments.map(p => [p.id, p]));
    const requestById = new Map(requests.map(r => [r.id, r]));
    const planById = new Map(plans.map(p => [p.id, p]));
    const settlementById = new Map(settlements.map(x => [x.id, x]));
    const sourceByPurchaseId = new Map(sources.map(s => [s.purchase.id, s]));
    const clearedBySupplier = new Map<string, number>();
    let openBillsCount = 0, overdueBillsCount = 0;
    for (const b of bills) {
      if (b.open > 0 || b.dataError) openBillsCount++;
      if (b.overdue) overdueBillsCount++;
      if (b.status !== 'void' && !b.held && !b.dataError) {
        const key = JSON.stringify([b.supplierId, b.currency]);
        addToMap(clearedBySupplier, key, billClearedMinor(b));
      }
    }
    const activeRequestsCount = requests.filter(r => r.state === 'pending' || r.state === 'approved').length;
    const pendingSettlementsCount = settlements.filter(x => x.state === 'pending').length;
    const returnedSettlementsCount = settlements.filter(x => x.state === 'returned').length;
    const activePlansCount = plans.filter(p => p.state === 'active').length;
    const uninvoicedSourcesCount = sources.filter(s => s.uninvoiced > 0 || !!s.ceilingMasked).length;
    const allocationReversalByTarget = new Map<string, NonNullable<NonNullable<NonNullable<typeof state>['payables']>['reversals']>[number]>();
    for (const r of state?.payables?.reversals || []) {
      if (r.kind === 'allocation' && !allocationReversalByTarget.has(r.targetId)) allocationReversalByTarget.set(r.targetId, r);
    }
    const allocationsByBill = new Map<string, NonNullable<NonNullable<typeof state>['payables']>['allocations']>();
    const allocationsByPayment = new Map<string, NonNullable<NonNullable<typeof state>['payables']>['allocations']>();
    for (const a of state?.payables?.allocations || []) {
      const bl = allocationsByBill.get(a.billId); if (bl) bl.push(a); else allocationsByBill.set(a.billId, [a]);
      const pl = allocationsByPayment.get(a.supplierPaymentId); if (pl) pl.push(a); else allocationsByPayment.set(a.supplierPaymentId, [a]);
    }
    const prepayReadbackByPurchase = new Map<string, ReturnType<typeof purchasePrepaymentReadback> | null>();
    if (state) {
      for (const p of payments) {
        if (p.purpose === 'prepayment' && p.purchaseId && !prepayReadbackByPurchase.has(p.purchaseId)) {
          try {
            prepayReadbackByPurchase.set(p.purchaseId, purchasePrepaymentReadback(state, p.purchaseId));
          } catch {
            prepayReadbackByPurchase.set(p.purchaseId, null);
          }
        }
      }
    }
    return {
      bills, payments, sources, summary, suppliers, requests, plans, plansDataError, settlements, approvedPurchases,
      purchaseById, billById, paymentById, requestById, planById, settlementById, sourceByPurchaseId,
      clearedBySupplier, openBillsCount, overdueBillsCount, activeRequestsCount, pendingSettlementsCount, returnedSettlementsCount,
      activePlansCount, uninvoicedSourcesCount, allocationReversalByTarget, allocationsByBill, allocationsByPayment,
      prepayReadbackByPurchase,
    };
  }, [state, day, canReadSuppliers]);
  const {
    bills, payments, sources, summary, suppliers, requests, plans, plansDataError, settlements, approvedPurchases,
    purchaseById, billById, paymentById, requestById, planById, settlementById, sourceByPurchaseId,
    clearedBySupplier, openBillsCount, overdueBillsCount, activeRequestsCount, pendingSettlementsCount, returnedSettlementsCount,
    activePlansCount, uninvoicedSourcesCount, allocationReversalByTarget, allocationsByBill, allocationsByPayment,
    prepayReadbackByPurchase,
  } = derived;
  const payableAccess = workspace?.access;
  const payableMeId = session.user?.id || '';
  const isPayableRowScoped = Array.isArray(payableAccess?.manageableCustomerIds);
  const isPurchaseGroupWritable = React.useCallback((purchaseId?: string) => {
    if (!isPayableRowScoped || !state) return true;
    if (!purchaseId) return false;
    const po = purchaseById.get(purchaseId);
    if (!po || (po.orderId && !isOrderWritableInScope(state.orders.find(o => o.id === po.orderId), state, payableAccess, payableMeId))) return false;
    const groupRows = po.groupId ? (state.fulfillment?.purchases || []).filter(p => p.groupId === po.groupId && p.state !== 'cancelled') : [po];
    return groupRows.every(row => !row.orderId || isOrderWritableInScope(state.orders.find(o => o.id === row.orderId), state, payableAccess, payableMeId));
  }, [isPayableRowScoped, state, purchaseById, payableAccess, payableMeId]);
  const isBillWritable = React.useCallback((b?: PayableBillView) => {
    if (!b) return false;
    if (!isPayableRowScoped || !state) return true;
    if (b.lines?.length) return b.lines.every(l => isPurchaseGroupWritable(l.purchaseId));
    if (b.expenseId) {
      const exp = (state.orderCosts?.expenses || []).find(e => e.id === b.expenseId);
      if (!exp || Boolean((exp as { hiddenCount?: number }).hiddenCount)) return false;
      if (exp.shipmentId) {
        const sh = (state.fulfillment?.shipments || []).find(s => s.id === exp.shipmentId);
        if (!sh || Boolean((sh as { hiddenCount?: number }).hiddenCount) || !sh.lines?.length) return false;
        if (sh.lines.some(l => !l.orderId || !isOrderWritableInScope(state.orders.find(o => o.id === l.orderId), state, payableAccess, payableMeId))) return false;
      }
      return Boolean(exp.shares?.length) && exp.shares.every(sh => Boolean(sh.orderId) && isOrderWritableInScope(state.orders.find(o => o.id === sh.orderId), state, payableAccess, payableMeId));
    }
    return false;
  }, [isPayableRowScoped, state, isPurchaseGroupWritable, payableAccess, payableMeId]);
  const isRequestWritable = React.useCallback((r?: PaymentRequest) => {
    if (!r) return false;
    if (!isPayableRowScoped || !state) return true;
    if (r.purpose === 'prepayment') {
      const pid = r.purchaseId || (r.planId ? planById.get(r.planId)?.purchaseId : undefined);
      return isPurchaseGroupWritable(pid);
    }
    if (r.purpose === 'settlement') {
      const pid = r.settlementId ? settlementById.get(r.settlementId)?.purchaseId : r.purchaseId;
      return isPurchaseGroupWritable(pid);
    }
    return (r.lines?.length ?? 0) > 0 && r.lines.every(l => {
      const tb = billById.get(l.billId);
      return Boolean(tb && isBillWritable(tb));
    });
  }, [isPayableRowScoped, state, planById, settlementById, billById, isPurchaseGroupWritable, isBillWritable]);
  const isPaymentWritable = React.useCallback((p?: SupplierPaymentView) => {
    if (!p) return false;
    if (!isPayableRowScoped || !state) return true;
    if (p.purpose === 'prepayment') return isPurchaseGroupWritable(p.purchaseId);
    if (p.purpose === 'settlement') return isPurchaseGroupWritable(p.settlementId ? settlementById.get(p.settlementId)?.purchaseId : p.purchaseId);
    if (p.requestId) {
      const rq = requestById.get(p.requestId);
      if (rq && !isRequestWritable(rq)) return false;
    }
    const allocs = allocationsByPayment.get(p.id) || [];
    if (allocs.length > 0 && !allocs.every(a => isBillWritable(billById.get(a.billId)))) return false;
    return true;
  }, [isPayableRowScoped, state, settlementById, requestById, allocationsByPayment, billById, isPurchaseGroupWritable, isRequestWritable, isBillWritable]);
  const disposals=workspace?.financialDisposals||[], disposal=disposals.find(d=>d.returnId===disposalDraft?.returnId);
  // Work-queue deep link to a decided return opens its review directly.
  const routedDisposal=disposals.find(d=>d.returnId===route.id&&(d.recovery||d.noRecovery)&&!d.review&&!!state&&!disposalReviewBlocker(state,d))?.returnId;
  React.useEffect(()=>{if(routedDisposal&&canConfirm){if(!Object.prototype.hasOwnProperty.call(dialogRevisions.current,'disposal'))captureRevision('disposal');setFailure('');setDisposalDraft({returnId:routedDisposal,mode:'review',reason:''});}},[routedDisposal,canConfirm,actionKey]);
  const filteredSupplierName = React.useMemo(() => {
    if (!supplierFilter) return '';
    if (!canReadSuppliers) return uiText('已隐藏');
    return (
      state?.market?.suppliers?.find(s => s.id === supplierFilter)?.name
      || summary.find(s => s.supplierId === supplierFilter)?.supplier
      || bills.find(b => b.supplierId === supplierFilter)?.supplier
      || payments.find(p => p.supplierId === supplierFilter)?.supplier
      || sources.find(s => s.purchase.supplierId === supplierFilter)?.purchase.supplier
      || suppliers.find(s => s.value === supplierFilter)?.label
      || supplierFilter
    );
  }, [supplierFilter, canReadSuppliers, state?.market?.suppliers, summary, bills, payments, sources, suppliers]);
  const payableSection = supplierFilter ? `payables:supplier:${supplierFilter}` : 'payables';
  const clearSupplierFilter = () => {
    setSupplierFilter('');
    if (routedSupplierId) go('payment-vouchers', route.id, { section: 'payables' }, { keepScroll: true });
  };
  const needle = query.trim().toLowerCase();
  const hasFilter = Boolean(needle || supplierFilter);
  const clearListFilters = () => {
    setQuery('');
    clearSupplierFilter();
  };
  const {
    shownSummary, shownBills, shownRequests, shownSettlements, shownPlans, shownSources, shownPayments,
    shownPartialPayableBills, tabCounts,
  } = React.useMemo(() => {
    const matchesQuery = (...parts: Array<string | undefined>) => !needle || parts.filter(Boolean).join(' ').toLowerCase().includes(needle);
    const scopedBills = supplierFilter ? bills.filter(b => b.supplierId === supplierFilter) : bills;
    const scopedRequests = supplierFilter ? requests.filter(r => r.supplierId === supplierFilter) : requests;
    const scopedSettlements = supplierFilter ? settlements.filter(s => s.supplierId === supplierFilter) : settlements;
    const scopedPlans = supplierFilter ? plans.filter(p => p.supplierId === supplierFilter) : plans;
    const scopedSources = supplierFilter ? sources.filter(s => s.purchase.supplierId === supplierFilter) : sources;
    const scopedPayments = supplierFilter ? payments.filter(p => p.supplierId === supplierFilter) : payments;
    const scopedPartial = (state?.partialPayableBills ?? []).filter(item =>
      !supplierFilter
      || item.lines.some(line => purchaseById.get(line.purchaseId)?.supplierId === supplierFilter)
      || (!!filteredSupplierName && item.supplier === filteredSupplierName),
    );
    return {
      shownSummary: supplierFilter ? summary.filter(r => r.supplierId === supplierFilter) : summary,
      shownBills: scopedBills.filter(b => (filter === 'all' || (filter === 'open' ? (b.open > 0 || !!b.dataError) : b.overdue)) && matchesQuery(b.code, canReadSuppliers ? b.supplier : undefined, stripPayableSearch(b.invoiceNo), ...b.lines.map(l => l.purchaseCode))),
      shownRequests: needle ? scopedRequests.filter(r => matchesQuery(r.code, canReadSuppliers ? r.supplier : undefined, r.purchaseCode, r.settlementCode, ...r.lines.map(l => l.billCode))) : scopedRequests,
      shownSettlements: scopedSettlements.filter(s => (settlementFilter === 'all' || s.state === settlementFilter) && matchesQuery(s.code, canReadSuppliers ? s.supplier : undefined, s.purchaseCode)),
      shownPlans: needle ? scopedPlans.filter(p => matchesQuery(p.code, canReadSuppliers ? p.supplier : undefined, p.purchaseCode, stripPayableSearch(p.trigger))) : scopedPlans,
      shownSources: needle ? scopedSources.filter(s => matchesQuery(s.purchase.code, canReadSuppliers ? s.purchase.supplier : undefined, stripPayableSearch(s.purchase.description))) : scopedSources,
      shownPayments: needle ? scopedPayments.filter(p => matchesQuery(p.code, canReadSuppliers ? p.supplier : undefined, stripPayableSearch(p.reference), p.requestCode, p.planCode)) : scopedPayments,
      shownPartialPayableBills: scopedPartial,
      tabCounts: supplierFilter ? {
        openBills: scopedBills.filter(b => b.open > 0 || !!b.dataError).length,
        overdueBills: scopedBills.filter(b => b.overdue).length,
        activeRequests: scopedRequests.filter(r => r.state === 'pending' || r.state === 'approved').length,
        pendingSettlements: scopedSettlements.filter(x => x.state === 'pending').length,
        returnedSettlements: scopedSettlements.filter(x => x.state === 'returned').length,
        activePlans: scopedPlans.filter(p => p.state === 'active').length,
        uninvoicedSources: scopedSources.filter(s => s.uninvoiced > 0 || !!s.ceilingMasked).length,
        payments: scopedPayments.length,
      } : {
        openBills: openBillsCount,
        overdueBills: overdueBillsCount,
        activeRequests: activeRequestsCount,
        pendingSettlements: pendingSettlementsCount,
        returnedSettlements: returnedSettlementsCount,
        activePlans: activePlansCount,
        uninvoicedSources: uninvoicedSourcesCount,
        payments: payments.length,
      },
    };
  }, [
    summary, bills, requests, settlements, plans, sources, payments, filter, settlementFilter, needle, supplierFilter, canReadSuppliers, stripPayableSearch,
    state?.partialPayableBills, purchaseById, filteredSupplierName,
    openBillsCount, overdueBillsCount, activeRequestsCount, pendingSettlementsCount, returnedSettlementsCount, activePlansCount, uninvoicedSourcesCount,
  ]);
  const bill = selected ? billById.get(selected) : undefined, payment = selected ? paymentById.get(selected) : undefined, request = selected ? requestById.get(selected) : undefined, plan = selected ? planById.get(selected) : undefined, settlement = selected ? settlementById.get(selected) : undefined;
  const open = (id: string) => { setSelected(id); setDrawer(true); go('payment-vouchers', id, { section: payableSection }, { keepScroll: true }); };

  const execute = async (command: PayablesCommand, done: (result: Record<string, unknown>) => void, signature?: { svg: string }, onError?: () => void, revisionKey?: string) => {
    if (payablesCommandPermissions(command).some(permission => !session.hasPermission(permission as any))) { onError?.(); setFailure('没有办理此项财务动作的权限。'); return; }
    if (execLockRef.current) { onError?.(); return; }
    if (busy) { onError?.(); return; }
    execLockRef.current = true; setWorking(true); setFailure('');
    const scope=actionScope.current,capturedEpoch=scopeEpochRef.current,available=()=>mounted.current&&scopeEpochRef.current===capturedEpoch;
    const latestLive = maxValidRevision(getLiveRevision?.(), liveRevisionRef.current);
    if (latestLive !== undefined && (liveRevisionRef.current === undefined || latestLive > liveRevisionRef.current)) {
      liveRevisionRef.current = latestLive;
    }
    const baseDialogRevision = revisionKey && Object.prototype.hasOwnProperty.call(dialogRevisions.current, revisionKey)
      ? dialogRevisions.current[revisionKey]
      : liveRevisionRef.current;
    const uploadedSteps = revisionKey ? (dialogUploadSteps.current[revisionKey] || 0) : 0;
    const expectedRevision = baseDialogRevision !== undefined && uploadedSteps > 0 && liveRevisionRef.current === baseDialogRevision + uploadedSteps
      ? liveRevisionRef.current
      : baseDialogRevision;
    const runOpts: { signature?: { svg: string }; expectedRevision?: number } = {};
    if (signature) runOpts.signature = signature;
    if (expectedRevision !== undefined) runOpts.expectedRevision = expectedRevision;
    unresolved.current=null;
    try {
      const receipt = await (Object.keys(runOpts).length ? run(command as any, runOpts) : run(command as any));
      if (available()) {
        const receiptRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
        if (expectedRevision !== undefined && receiptRev !== undefined) {
          advanceRevision(receiptRev, revisionKey);
        }
        done(receipt.result as Record<string, unknown>);
      }
    } catch (problem) { if(available()){
      onError?.();
      const intent=(problem as {mistPendingCommand?:{requestId:string;workspaceId:string;actorId:string}})?.mistPendingCommand;
      if(intent)unresolved.current={...intent,epoch:capturedEpoch,scope,revisionKey,expectedRevision,done};
      if (!intent) {
        const errObj = problem as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
        if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
          const refreshed = maxValidRevision(getLiveRevision?.(), liveRevisionRef.current);
          if (refreshed !== undefined) liveRevisionRef.current = refreshed;
          if (revisionKey) {
            delete dialogUploadSteps.current[revisionKey];
            if (Object.prototype.hasOwnProperty.call(dialogRevisions.current, revisionKey)) {
              dialogRevisions.current[revisionKey] = refreshed;
            }
          }
        }
      }
      const message=intent?'':problem instanceof Error ? problem.message : '操作失败，请重试';
      if (!intent && problem instanceof Error) setServerFailure(problem.message);
      else setFailure(message);
      // This page presents confirmed failures locally or through usePageFailure.
      // An uncertain command must keep its original workspace recovery notice.
      if(!intent)dismissError?.(message);
    } } finally {
      if (scopeEpochRef.current === capturedEpoch) execLockRef.current = false;
      if (available()) setWorking(false);
    }
  };
  const pendingPayable=pending?.kind==='command'&&!!pending.command?.type.startsWith('payable.');
  const failure=pendingPayable?'':operationFailure;
  const failureIsServer=!pendingPayable&&!!operationFailureState?.server;
  const renderFailure=()=>failure?<span>{failureIsServer?failure:uiText(failure)}</span>:null;
  const actionDialogOpen=!!(disposalDraft||billDraft||payDraft||reasonDraft||planDraft||preDraft||settleOpen||confirmId||linkId||deductId||moveDraft||advanceId||backfillId||planLinkId||invoiceTypeId||unlinkPlanId);
  React.useEffect(()=>{if(billDraft&&failure)billFailureRef.current?.scrollIntoView?.({block:'nearest'});},[!!billDraft,failure]);
  // Failures inside an open dialog stay there; otherwise they go to the shell card.
  usePageFailure('操作没有完成', failure && !actionDialogOpen ? failure : '');
  const recoverPayable=async()=>{
    if(!pendingPayable||saving||working||execLockRef.current)return;
    const scope=actionScope.current,capturedEpoch=scopeEpochRef.current,intent=pending,original=unresolved.current;
    const available=()=>mounted.current&&scopeEpochRef.current===capturedEpoch;
    execLockRef.current=true;setWorking(true);setRecovering(true);setFailure('');
    try{
      const receipt=await recover();
      if(!available())return;
      if(!receipt||receipt.requestId!==intent.requestId)return;
      if(original?.epoch===capturedEpoch&&original?.scope===scope&&original.requestId===intent.requestId&&original.workspaceId===intent.workspaceId&&original.actorId===session.user?.id){
        const receiptRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
        if (original.expectedRevision !== undefined && receiptRev !== undefined) {
          advanceRevision(receiptRev, original.revisionKey);
        }
        unresolved.current=null;original.done(receipt.result as Record<string,unknown>);
      }
      // A reload loses the form callback, while the persisted command still
      // identifies its exact source. Only this known create result has a route.
      else if(intent.command?.type==='payable.settlement.submit'&&intent.command.payload.purchaseId===route.id&&intent.workspaceId===workspace?.id&&intent.actorId===session.user?.id){clearRevision('settle');setSettleOpen(false);setView('settlements');open(String(receipt.result.id));}
    }catch(problem){if(available()){if(problem instanceof Error)setServerFailure(problem.message);else setFailure('原操作仍待核对');}}
    finally{
      if(scopeEpochRef.current===capturedEpoch)execLockRef.current=false;
      if(available()){setWorking(false);setRecovering(false);}
    }
  };

  /** 勾选合同时的默认关联：有可开票结算就关联第一笔，金额取结算未开票额。 */
  const lineDefault = (purchaseId: string, uninvoiced: number, settlementId = '', ceilingMasked = false) => {
    const options = state ? invoiceableSettlements(state, purchaseId) : [], pick = options.find(o => o.settlement.id === settlementId) || options[0];
    if (pick) return { amount: String(ceilingMasked ? pick.left : Math.min(uninvoiced, pick.left)), link: pick.settlement.id };
    if (ceilingMasked) return { amount: '', link: needsLink(purchaseId) ? HELD : '' };
    // 材料合同不关联结算时只能按已验收货值开票；还没有可开票验收额时默认“待关联结算”。
    const accepted = sourceByPurchaseId.get(purchaseId)?.acceptedUninvoiced;
    if (accepted !== undefined && accepted < uninvoiced) return accepted > 0 ? { amount: String(accepted), link: '' } : { amount: String(uninvoiced), link: HELD };
    return { amount: String(uninvoiced), link: '' };
  };
  const startBill = (supplierId = '', purchaseId = '', settlementId = '') => {
    const src = purchaseId ? sourceByPurchaseId.get(purchaseId) : undefined, d = src ? lineDefault(src.purchase.id, src.uninvoiced, settlementId, Boolean(src.ceilingMasked)) : null;
    const next: BillDraft = { supplierId: supplierId || src?.purchase.supplierId || '', invoiceNo: '', invoiceDate: day, taxAmount: '', taxRate: '13%', due: src ? suggestedReceivableDue(src.purchase.terms, day) : '', dueBasis: src ? '合同付款条件：' + (src.purchase.terms || '未填写') : '', note: '', lines: src && d ? { [src.purchase.id]: d.amount } : {}, links: src && d?.link ? { [src.purchase.id]: d.link } : {} };
    captureRevision('bill'); setFailure(''); setBillDraft(next); setBillInitialSnapshot(billDraftSnapshot(next)); billUnsaved.restore();
  };
  const closeBill = () => {
    if (inFlight || billUploading) return;
    billUnsaved.guard(() => { clearRevision('bill'); setBillUploading(false); setBillDraft(null); setBillInitialSnapshot(null); });
  };
  const needsLink = (purchaseId: string) => !!state && purchaseRequiresSettlementLink(state, purchaseId);
  /** 申请票据付款：按“未付余额 − 其他未付申请”预填，提交后进入主管审批。 */
  const billRequestCapMinor = (b: PayableBillView): number | null => {
    if (!state) return 0;
    try {
      return Math.max(0, Math.round(b.open * 100) - billRequestedUnpaidMinor(state, b.id));
    } catch {
      return null;
    }
  };
  const availableMinor = (b: PayableBillView) => billRequestCapMinor(b) ?? 0;
  const safeDeductibleRecoveries = (supplierId: string, currency?: string): { rows: ReturnType<typeof deductibleRecoveries>; dataError: boolean } => {
    if (!state) return { rows: [], dataError: false };
    try {
      return { rows: deductibleRecoveries(state, supplierId, currency), dataError: false };
    } catch {
      return { rows: [], dataError: true };
    }
  };
  const defaultPayCurrency = (supplierId: string, fallback = 'CNY') => {
    if (!supplierId) return fallback;
    const firstRequestable = bills.find(b => b.supplierId === supplierId && b.open > 0 && !b.held && availableMinor(b) > 0);
    if (firstRequestable) return firstRequestable.currency;
    const firstOpen = bills.find(b => b.supplierId === supplierId && b.open > 0 && !b.held);
    return firstOpen?.currency || bills.find(b => b.supplierId === supplierId)?.currency || fallback;
  };
  const openPayDraft = (next: PayDraft) => {
    captureRevision('pay'); setFailure(''); setPayDraft(next); setPayInitialSnapshot(payDraftSnapshot(next)); payUnsaved.restore();
  };
  const closePay = () => {
    if (inFlight || payUploading) return;
    payUnsaved.guard(() => { clearRevision('pay'); setPayUploading(false); setPayDraft(null); setPayInitialSnapshot(null); });
  };
  const startRequest = (supplierId = '', billId = '') => {
    const b = billId ? billById.get(billId) : undefined, pickedSupplier = supplierId || b?.supplierId || '';
    openPayDraft({ mode: 'request', supplierId: pickedSupplier, currency: b?.currency || defaultPayCurrency(pickedSupplier, 'CNY'), date: day, amount: '', reference: '', note: '', allocations: b ? { [b.id]: String(availableMinor(b) / 100) } : {} });
  };
  const startPayRequest = (r: PaymentRequest) => { openPayDraft({ mode: 'pay', requestId: r.id, supplierId: r.supplierId, currency: r.currency, date: day, amount: String(r.amount), reference: '', accountId: defaultPayingAccount(state, r.currency, day), note: '', allocations: Object.fromEntries(r.lines.map(l => [l.billId, String(l.amount)])) }); };
  const startAllocate = (p: SupplierPaymentView) => { openPayDraft({ mode: 'allocate', paymentId: p.id, supplierId: p.supplierId, currency: p.currency, date: p.date, amount: String(p.amount), reference: p.reference, note: '', allocations: {} }); };

  // —— 登记票据表单的派生数据
  const billSources = billDraft ? sources.filter(s => s.purchase.supplierId === billDraft.supplierId && (s.uninvoiced > 0 || s.ceilingMasked) && isPurchaseGroupWritable(s.purchase.id)) : [];
  const picked = billDraft ? Object.keys(billDraft.lines).filter(id => billSources.some(s => s.purchase.id === id)) : [];
  const billCurrency = picked.length ? sourceByPurchaseId.get(picked[0])!.purchase.currency : '';
  const billIsForeignCurrency = Boolean(billCurrency && billCurrency.toUpperCase() !== 'CNY');
  const invalidBillLine = !!billDraft && picked.some(id => { const raw = billDraft.lines[id] ?? ''; return raw.trim() !== '' && Number.isNaN(cents(raw)); });
  const billTotal = billDraft && !invalidBillLine ? picked.reduce((n, id) => { const raw = billDraft.lines[id] ?? ''; return n + (raw.trim() === '' ? 0 : cents(raw)); }, 0) : null;
  // 税额默认按价税合计与税率倒算（价税合计 ÷ (1+税率) × 税率），可改为票面金额；空着不再按 0 登记。外币票据固定为 0。
  const taxRateValue = billIsForeignCurrency ? 0 : (billDraft && /^\d+(\.\d+)?%$/.test(billDraft.taxRate) ? Number(billDraft.taxRate.slice(0, -1)) / 100 : billDraft?.taxRate === '免税' ? 0 : null);
  const suggestedTax = taxRateValue === null || billTotal === null ? null : Math.round(billTotal * taxRateValue / (1 + taxRateValue));
  const shownTax = billDraft ? (billIsForeignCurrency ? '0' : (billDraft.taxAmount !== '' ? billDraft.taxAmount : suggestedTax !== null && billTotal !== null && billTotal > 0 ? (suggestedTax / 100).toFixed(2) : '')) : '';
  const taxGap = !billIsForeignCurrency && billDraft && billDraft.taxAmount !== '' && suggestedTax !== null && !Number.isNaN(cents(billDraft.taxAmount)) && Math.abs(cents(billDraft.taxAmount) - suggestedTax) > 100;
  const submitBill = () => {
    if (!canBill || !billDraft || busy || billUploading || execLockRef.current) return;
    if (!billDraft.supplierId || !billDraft.invoiceNo.trim() || !billDraft.invoiceDate || !billDraft.due || !billDraft.dueBasis.trim()) return setFailure('请填写供应商、发票号、发票日期、到期日和到期日依据。');
    if (!isCalendarDay(billDraft.invoiceDate)) return setFailure('发票日期格式无效（须为有效 YYYY-MM-DD）。');
    if (!isCalendarDay(billDraft.due)) return setFailure('到期日格式无效（须为有效 YYYY-MM-DD）。');
    if (billDraft.invoiceDate > day) return setFailure('发票日期不能晚于今日。');
    if (billDraft.due < billDraft.invoiceDate) return setFailure('到期日不能早于发票日期。');
    if (!picked.length) return setFailure('请至少勾选一张来源合同，并写明本票对应金额。');
    if (billTotal === null || picked.some(id => !(cents(billDraft.lines[id]) > 0))) return setFailure('每张勾选合同的对应金额都要大于零。');
    const overAccepted = picked.find(id => { const src = sourceByPurchaseId.get(id); return !billDraft.links[id] && src?.acceptedUninvoiced !== undefined && cents(billDraft.lines[id]) > Math.round(src.acceptedUninvoiced * 100); });
    if (overAccepted) { const src = sourceByPurchaseId.get(overAccepted)!; return setFailure(`${src.purchase.code} 本票金额超过已验收未开票货值 ${apMoney(src.acceptedUninvoiced!, src.purchase.currency)}；请核对票面，或选择“待关联结算”。`); }
    if (picked.some(id => needsLink(id) && !billDraft.links[id])) return setFailure('已有已确认结算或已付预付的合同，票据须关联已确认结算；结算还没确认时，可选“待关联结算”先登记。');
    if (billIsForeignCurrency) {
      if (billDraft.invoiceType === 'vat-special') return setFailure('增值税专票须按人民币登记。');
    } else if (billDraft.invoiceType === 'vat-special' && (!shownTax.trim() || Number.isNaN(cents(shownTax)) || cents(shownTax) < 0)) {
      return setFailure('请填写专票有效税额');
    }
    const tax = billIsForeignCurrency ? 0 : (shownTax.trim() ? cents(shownTax) : 0);
    if (Number.isNaN(tax) || tax < 0) return setFailure('税额格式无效。');
    if (tax >= billTotal) return setFailure('税额须小于价税合计。');
    billUnsaved.release();
    void execute({ type: 'payable.bill.register', payload: { invoiceType:billDraft.invoiceType,supplierId: billDraft.supplierId, invoiceNo: billDraft.invoiceNo, invoiceDate: billDraft.invoiceDate, currency: billCurrency, amount: billTotal / 100, taxAmount: tax / 100, taxRate: billIsForeignCurrency ? '' : billDraft.taxRate, lines: picked.map(id => ({ purchaseId: id, amount: cents(billDraft.lines[id]) / 100, ...(billDraft.links[id] === HELD ? { awaitingSettlement: true } : billDraft.links[id] ? { settlementId: billDraft.links[id] } : {}) })), due: billDraft.due, dueBasis: billDraft.dueBasis, note: billDraft.note, fileIds: billDraft.fileIds || [] } }, r => { clearRevision('bill'); billUnsaved.release(); const held = picked.some(id => billDraft.links[id] === HELD); setBillDraft(null); setBillInitialSnapshot(null); setView('bills'); open(String(r.id)); toast(held ? '票据已登记，待关联结算' : '供应商票据已登记'); }, undefined, () => billUnsaved.restore(), 'bill');
  };

  // —— 申请 / 付款 / 分配表单
  const existing = payDraft?.mode === 'allocate' && payDraft.paymentId ? paymentById.get(payDraft.paymentId) : undefined;
  const payRequest = payDraft?.mode === 'pay' && payDraft.requestId ? requestById.get(payDraft.requestId) : undefined;
  const payBills = payDraft ? (payRequest ? payRequest.lines.map(l => billById.get(l.billId)!).filter(Boolean) : bills.filter(b => b.supplierId === payDraft.supplierId && b.currency === payDraft.currency && b.open > 0 && !b.held && isBillWritable(b) && (payDraft.mode !== 'request' || availableMinor(b) > 0))) : [];
  const payCurrencies = payDraft ? [...new Set([...bills.filter(b => b.supplierId === payDraft.supplierId).map(b => b.currency), payDraft.currency])].sort() : [];
  const allocRows = payDraft ? payBills.filter(b => (payDraft.allocations[b.id] || '').trim()).map(b => ({ billId: b.id, amount: cents(payDraft.allocations[b.id]) })) : [];
  const allocTotal = allocRows.some(r => Number.isNaN(r.amount)) ? null : allocRows.reduce((n, r) => n + r.amount, 0);
  const rowLimit = (b: PayableBillView) => payDraft?.mode === 'request' ? availableMinor(b) : Math.round(b.open * 100);
  const payable = existing ? Math.round(existing.unallocated * 100) : payRequest ? Math.round(payRequest.amount * 100) : (allocTotal === null ? 0 : allocTotal);
  const submitPay = () => {
    const allowed = payDraft?.mode === 'request' ? canRequest : payDraft?.mode === 'allocate' ? canAllocate : canPay;
    if (!payDraft || !allowed || busy || payUploading || execLockRef.current) return;
    if (allocTotal === null || allocRows.some(r => !(r.amount > 0))) return setFailure(payDraft.mode === 'request' ? '申请金额必须大于零。' : '分配金额必须大于零。');
    if (allocRows.some(r => r.amount > rowLimit(payBills.find(b => b.id === r.billId)!))) return setFailure(payDraft.mode === 'request' ? '申请金额不能超过可申请金额（未付余额扣除其他未付申请）。' : '分配金额不能超过票据未付余额。');
    const allocations = allocRows.map(r => ({ billId: r.billId, amount: r.amount / 100 }));
    if (payDraft.mode === 'allocate') { if (!existing) return; if (allocTotal > payable) return setFailure('分配合计超过付款金额。'); if (!allocations.length) return setFailure('请至少给一张票据填写分配金额。'); payUnsaved.release(); void execute({ type: 'payable.payment.allocate', payload: { supplierPaymentId: existing.id, allocations } }, () => { clearRevision('pay'); payUnsaved.release(); setPayDraft(null); setPayInitialSnapshot(null); toast('付款已分配到应付'); }, undefined, () => payUnsaved.restore(), 'pay'); return; }
    if (payDraft.mode === 'request') {
      if (!payDraft.supplierId || !allocations.length) return setFailure('请选择供应商，并至少给一张票据填写申请金额。');
      const held = state ? relationHoldReason(state, { supplierId: payDraft.supplierId }, !canReadSuppliers) : '';
      if (held) return setFailure(held);
      if (!payDraft.note.trim()) return setFailure('请填写付款依据');
      payUnsaved.release();
      const selectedBills = allocations.map(a => billById.get(a.billId));
      const validPlanId = payDraft.planId && selectedBills.every(b => b && b.lines.length > 0 && b.lines.every(l => l.purchaseId === planById.get(payDraft.planId!)?.purchaseId)) ? payDraft.planId : undefined;
      void execute({ type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: payDraft.supplierId, currency: payDraft.currency, lines: allocations, ...(validPlanId ? { planId: validPlanId } : {}), reason: payDraft.note, fileIds: payDraft.fileIds || [] } }, r => { clearRevision('pay'); payUnsaved.release(); setPayDraft(null); setPayInitialSnapshot(null); setView('requests'); open(String(r.id)); toast('付款申请已提交，等待主管审批'); }, undefined, () => payUnsaved.restore(), 'pay'); return;
    }
    if (!payRequest) return;
    if (!payDraft.date || !payDraft.reference.trim()) return setFailure('请填写付款日期和银行流水号。');
    if (!isCalendarDay(payDraft.date)) return setFailure('付款日期格式无效（须为有效 YYYY-MM-DD）。');
    if (payDraft.date > day) return setFailure('付款日期不能晚于今日。');
    const approvedDay = payRequest.decision?.at ? fmtDay(payRequest.decision.at) : '';
    if (approvedDay && payDraft.date < approvedDay) return setFailure('付款日期不能早于付款申请批准日。');
    const validAccountId = payDraft.accountId && payingAccounts(state, payRequest.currency, payDraft.date).some(a => a.id === payDraft.accountId) ? payDraft.accountId : '';
    payUnsaved.release();
    void execute({ type: 'payable.payment.register', payload: { requestId: payRequest.id, date: payDraft.date, amount: payRequest.amount, reference: payDraft.reference, ...(validAccountId ? { accountId: validAccountId } : {}), note: payDraft.note, fileIds: payDraft.fileIds || [], ...(payRequest.purpose === 'bill' ? { allocations } : {}) } }, r => { clearRevision('pay'); payUnsaved.release(); setPayDraft(null); setPayInitialSnapshot(null); setView('payments'); open(String(r.id)); toast(payRequest.purpose === 'prepayment' ? '预付款已登记，待结算抵扣' : payRequest.purpose === 'settlement' ? '先付款已登记，票到后自动抵扣' : '付款已登记并分配'); }, undefined, () => payUnsaved.restore(), 'pay');
  };
  const submitPlan = () => {
    if (!canBill || !planDraft || busy || execLockRef.current) return;
    const amount = cents(planDraft.amount);
    if (!planDraft.purchaseId || !(amount > 0) || !planDraft.trigger.trim() || !planDraft.basis.trim()) return setFailure('请选择合同，填写大于零的计划金额、付款触发条件和合同条款依据。');
    if (planDraft.due && !isCalendarDay(planDraft.due)) return setFailure('计划付款日格式无效（须为有效 YYYY-MM-DD）。');
    planUnsaved.release();
    void execute({ type: 'payable.plan.register', payload: { purchaseId: planDraft.purchaseId, stage: planDraft.stage, amount: amount / 100, trigger: planDraft.trigger, basis: planDraft.basis, due: planDraft.due || undefined, note: planDraft.note } }, r => { clearRevision('plan'); setPlanDraft(null); setView('prepay'); open(String(r.id)); toast(paymentPlanStageLabel(planDraft.stage) + '计划已登记'); }, undefined, () => planUnsaved.restore(), 'plan');
  };
  const prePlan = preDraft ? planById.get(preDraft.planId) : undefined;
  const submitPre = () => {
    if (!canRequest || !preDraft || !prePlan || busy || preUploading || execLockRef.current) return;
    const held = state ? relationHoldReason(state, { supplierId: prePlan.supplierId }, !canReadSuppliers) : '';
    if (held) return setFailure(held);
    const amount = cents(preDraft.amount);
    if (!(amount > 0)) return setFailure('申请金额必须大于零。');
    if (amount > Math.round(prePlan.available * 100)) return setFailure('申请金额超过该计划剩余可申请金额。');
    if (!preDraft.reason.trim()) return setFailure('请填写付款依据');
    preUnsaved.release();
    void execute({ type: 'payable.request.submit', payload: { purpose: 'prepayment', planId: prePlan.id, amount: amount / 100, reason: preDraft.reason, fileIds: preDraft.fileIds || [] } }, r => { clearRevision('pre'); setPreDraft(null); setPreInitialSnapshot(null); setView('requests'); open(String(r.id)); toast('预付款申请已提交，等待主管审批'); }, undefined, () => preUnsaved.restore(), 'pre');
  };
  const submitReason = () => {
    if (!reasonDraft || !reasonAllowed(reasonDraft.kind, reasonDraft.id) || busy || execLockRef.current) return; const { kind, id, reason } = reasonDraft;
    const command: PayablesCommand = kind === 'void' ? { type: 'payable.bill.void', payload: { id, reason } } : kind === 'reverse-payment' ? { type: 'payable.payment.reverse', payload: { supplierPaymentId: id, reason } } : kind === 'reverse-allocation' ? { type: 'payable.allocation.reverse', payload: { allocationId: id, reason } } : kind === 'cancel-request' ? { type: 'payable.request.cancel', payload: { id, reason } } : kind === 'return-settlement' ? { type: 'payable.settlement.return', payload: { id, reason } } : kind === 'cancel-settlement' ? { type: 'payable.settlement.cancel', payload: { id, reason } } : kind === 'reverse-settlement' ? { type: 'payable.settlement.reverse', payload: { id, reason } } : kind === 'reverse-deduction' ? { type: 'payable.deduction.reverse', payload: { id, reason } } : kind === 'reverse-prepayment' ? { type: 'payable.prepayment.reverse', payload: { id, reason } } : { type: 'payable.plan.cancel', payload: { id, reason } };
    reasonUnsaved.release();
    void execute(command, () => { clearRevision('reason'); setReasonDraft(null); toast(REASON[kind].done); }, undefined, () => reasonUnsaved.restore(), 'reason');
  };
  const askReason = (kind: ReasonKind, id: string) => { captureRevision('reason'); setFailure(''); setReasonDraft({ kind, id, reason: '' }); };
  const reasonAllowed = (kind: ReasonKind, targetId?: string) => {
    if (kind === 'void' || kind === 'cancel-plan') return canBill;
    if (kind === 'reverse-payment') return canPay && canAllocate;
    if (kind === 'reverse-prepayment') {
      const move = targetId && state ? (state.payables?.prepaymentMoves || []).find(m => m.id === targetId) : undefined;
      return move?.kind === 'refund' ? canPay && canConfirm : canConfirm;
    }
    if (kind === 'reverse-allocation' || kind === 'return-settlement' || kind === 'reverse-settlement' || kind === 'reverse-deduction') return canConfirm;
    if (kind === 'cancel-settlement') return canSettle;
    return canRequest;
  };
  const payDraftAllowed = !payDraft
    ? true
    : payDraft.mode === 'request'
      ? canRequest
      : payDraft.mode === 'allocate'
        ? canAllocate
        : canPay;
  const backfillPlan = backfillId ? planById.get(backfillId) : undefined;
  const backfillAllowed = canPay && (!backfillPlan || backfillPlan.stage === 'prepayment' || canAllocate);
  React.useEffect(() => {
    if (inFlight || execLockRef.current) return;
    if (!canBill) {
      if (billDraft) { billUnsaved.release(); clearRevision('bill'); setBillUploading(false); setBillDraft(null); setBillInitialSnapshot(null); }
      if (planDraft) { planUnsaved.release(); clearRevision('plan'); setPlanDraft(null); }
      if (linkId) { clearRevision('link'); setLinkId(''); }
      if (planLinkId) { clearRevision('planLink'); setPlanLinkId(''); }
      if (unlinkPlanId) { clearRevision('unlinkPlan'); setUnlinkPlanId(''); }
      if (invoiceTypeId) setInvoiceTypeId('');
    }
    if (payDraft && !payDraftAllowed) {
      payUnsaved.release(); clearRevision('pay'); setPayUploading(false); setPayDraft(null); setPayInitialSnapshot(null);
    }
    if (backfillId && !backfillAllowed) {
      clearRevision('backfill'); setBackfillId('');
    }
    if (!canAllocate) {
      if (deductId) { clearRevision('deduct'); setDeductId(''); }
    }
    if (!canRequest) {
      if (preDraft) { preUnsaved.release(); clearRevision('pre'); setPreUploading(false); setPreDraft(null); setPreInitialSnapshot(null); }
      if (advanceId) { clearRevision('advance'); setAdvanceId(''); }
    }
    if (!canSettle && settleOpen) {
      clearRevision('settle'); setSettleOpen(false); setResubmitSettlement(null);
    }
    if (!canConfirm) {
      if (confirmId) { clearRevision('confirm'); setConfirmId(''); }
      if (disposalDraft) { disposalUnsaved.release(); clearRevision('disposal'); setDisposalDraft(null); }
    }
    if (moveDraft && !(moveDraft.kind === 'refund' ? canPay && canConfirm : canConfirm)) {
      clearRevision('move'); setMoveDraft(null);
    }
    if (reasonDraft && !reasonAllowed(reasonDraft.kind, reasonDraft.id)) {
      reasonUnsaved.release(); clearRevision('reason'); setReasonDraft(null);
    }
  }, [inFlight, canBill, canPay, canAllocate, canRequest, canSettle, canConfirm, payDraftAllowed, backfillAllowed, billDraft, planDraft, linkId, planLinkId, unlinkPlanId, invoiceTypeId, payDraft, backfillId, deductId, preDraft, advanceId, settleOpen, confirmId, disposalDraft, moveDraft, reasonDraft, state, billUnsaved, planUnsaved, payUnsaved, preUnsaved, disposalUnsaved, reasonUnsaved]);

  const billColumns: Column<PayableBillView>[] = [
    { key: 'code', header: '应付 / 供应商', width: 'minmax(170px,1.4fr)', render: b => <ObjectCell name={<Mono>{b.code}</Mono>} meta={<>{maskSupplier(b.supplier)} · {ui`发票 ${maskPayableText(b.invoiceNo)}`}</>} /> },
    { key: 'due', header: '到期日', width: '112px', render: b => <span className="mist-col"><span>{b.due}</span>{b.overdue && <Pill tone="bad">{uiText("已逾期")}</Pill>}</span> },
    { key: 'amount', header: '票据金额', width: '140px', align: 'right', hideOnMobile: true, render: b => <span className="mist-num">{apMoney(b.amount, b.currency)}</span> },
    { key: 'open', header: '未付余额', width: '140px', align: 'right', render: b => b.dataError ? <span className="mist-note">—</span> : <span className="mist-num">{apMoney(b.open, b.currency)}</span> },
    { key: 'state', header: '状态', width: '96px', render: b => b.dataError ? <Pill tone="bad">{uiText('数据待核对')}</Pill> : <Pill tone={billStatusMeta(b.status).tone}>{uiText(billStatusMeta(b.status).label)}</Pill> },
  ];
  const sourceColumns: Column<(typeof sources)[number]>[] = [
    { key: 'code', header: '来源合同', width: 'minmax(160px,1.3fr)', render: r => <ObjectCell name={<Mono>{r.purchase.code}</Mono>} meta={maskSupplier(r.purchase.supplier) + ' · ' + uiText(KIND[r.purchase.kind])} /> },
    { key: 'terms', header: '合同付款条件', width: 'minmax(140px,1fr)', hideOnMobile: true, render: r => maskPayableText(r.purchase.terms) || uiText('未填写') },
    { key: 'contract', header: '合同金额', width: '140px', align: 'right', hideOnMobile: true, render: r => r.dataError ? <span className="mist-note">—</span> : r.priceMasked ? <span className="mist-note">{uiText('已隐藏')}</span> : <span className="mist-num">{apMoney(r.contract, r.purchase.currency)}</span> },
    { key: 'uninvoiced', header: '还没收到票', width: '140px', align: 'right', render: r => r.dataError ? <Pill tone="bad">{uiText("数据待核对")}</Pill> : r.ceilingMasked ? <Pill tone="neutral">{uiText("合同额已隐藏")}</Pill> : r.uninvoiced > 0 ? <span className="mist-num">{apMoney(r.uninvoiced, r.purchase.currency)}</span> : <Pill tone="ok">{uiText("已收齐")}</Pill> },
    { key: 'act', header: '', width: '112px', render: r => { const writable = isPurchaseGroupWritable(r.purchase.id); return <Button size="sm" disabled={busy || !canBill || !writable || !!r.dataError || (!r.ceilingMasked && r.uninvoiced <= 0)} title={uiText(!canBill ? '需要票据登记权限' : !writable ? '该合同不在当前可操作范围内' : r.dataError ? '合同结算数据待核对' : !r.ceilingMasked && r.uninvoiced <= 0 ? '本合同已全部登记票据' : undefined)} onClick={event => { event.stopPropagation(); startBill(r.purchase.supplierId, r.purchase.id); }}>{uiText("登记票据")}</Button>; } },
  ];
  /** 预付抵扣按合同累计（同一合同可有多笔预付），付款列表显示合同层面的抵扣进度。 */
  const prepayState = (purchaseId?: string) => {
    if (!purchaseId) return '预付 · 待结算抵扣';
    let r: ReturnType<typeof purchasePrepaymentReadback> | null = null;
    if (prepayReadbackByPurchase.has(purchaseId)) {
      r = prepayReadbackByPurchase.get(purchaseId) ?? null;
      if (r === null) return '数据待核对';
    } else if (state) {
      try { r = purchasePrepaymentReadback(state, purchaseId); } catch { return '数据待核对'; }
    }
    return !r || r.applied <= 0 ? '预付 · 待结算抵扣' : r.available > 0 ? '预付 · 部分已抵扣' : '预付 · 已全部抵扣';
  };
  const paymentColumns: Column<SupplierPaymentView>[] = [
    { key: 'code', header: '付款 / 供应商', width: 'minmax(170px,1.4fr)', render: p => <ObjectCell name={<Mono>{p.code}</Mono>} meta={maskSupplier(p.supplier) + ' · ' + maskPayableText(p.reference)} /> },
    { key: 'date', header: '付款日期', width: '108px', render: p => p.date },
    { key: 'amount', header: '付款金额', width: '140px', align: 'right', render: p => <span className="mist-num">{apMoney(p.amount, p.currency)}</span> },
    { key: 'un', header: '分配情况', width: '150px', align: 'right', render: p => p.reversed ? <Pill tone="neutral">{uiText("已冲回")}</Pill> : p.dataError ? <Pill tone="bad">{uiText("数据待核对")}</Pill> : p.purpose === 'settlement' ? advancePill(p) : p.purpose === 'prepayment' ? <Pill tone="accent">{uiText(prepayState(p.purchaseId))}</Pill> : p.unallocated > 0 ? <Pill tone="warn">{apMoney(p.unallocated, p.currency)}{uiText(" 未分配")}</Pill> : <span className="mist-note">{uiText("已分完")}</span> },
  ];
  const requestColumns: Column<PaymentRequest>[] = [
    { key: 'code', header: '申请 / 供应商', width: 'minmax(170px,1.4fr)', render: r => <ObjectCell name={<Mono>{r.code}</Mono>} meta={<>{maskSupplier(r.supplier)} · {r.purpose === 'prepayment' ? <>{uiText('预付款')}{r.purchaseCode ? ` ${r.purchaseCode}` : ''}</> : r.purpose === 'settlement' ? <>{uiText('不等票 · 结算')}{r.settlementCode ? ` ${r.settlementCode}` : ''}</> : r.lines.map(l => l.billCode).join(' / ')}</>} /> },
    { key: 'by', header: '申请人', width: '120px', hideOnMobile: true, render: r => <span className="mist-col"><span>{r.requester}</span><span className="mist-note">{fmtDay(r.submittedAt)}</span></span> },
    { key: 'amount', header: '申请金额', width: '140px', align: 'right', render: r => <span className="mist-num">{apMoney(r.amount, r.currency)}</span> },
    { key: 'state', header: '状态', width: '112px', render: r => { const badge = requestBadge(r); return <Pill tone={badge.tone}>{uiText(badge.label)}</Pill>; } },
  ];
  const planColumns: Column<PrepaymentPlanView>[] = [
    { key: 'code', header: '付款计划 / 合同', width: 'minmax(170px,1.4fr)', render: r => <ObjectCell name={<span className="mist-row"><Mono>{r.code}</Mono><Pill tone={r.stage === 'prepayment' ? 'accent' : 'neutral'}>{uiText(paymentPlanStageLabel(r.stage))}</Pill></span>} meta={r.purchaseCode + ' · ' + maskSupplier(r.supplier)} /> },
    { key: 'trigger', header: '付款触发条件', width: 'minmax(140px,1fr)', hideOnMobile: true, preserveCell: true, render: r => maskPayableText(r.trigger) },
    { key: 'amount', header: '计划金额', width: '140px', align: 'right', render: r => <span className="mist-num">{apMoney(r.amount, r.currency)}</span> },
    { key: 'paid', header: '已付', width: '140px', align: 'right', hideOnMobile: true, render: r => <span className="mist-num">{apMoney(r.paid, r.currency)}</span> },
    { key: 'state', header: '状态', width: '104px', render: r => r.state === 'cancelled' ? <Pill tone="neutral">{uiText("已取消")}</Pill> : r.paid >= r.amount ? <Pill tone="ok">{uiText("已付清")}</Pill> : r.available >= r.amount ? <Pill tone="warn">{uiText("待申请")}</Pill> : r.available > 0 ? <Pill tone="warn">{uiText(r.paid > 0 ? '部分已付' : '部分申请')}</Pill> : <Pill tone="accent">{uiText("已全部申请")}</Pill> },
  ];
  const allocationReversal = (id: string) => allocationReversalByTarget.get(id);

  const billAllocations = bill ? (allocationsByBill.get(bill.id) || []) : [];
  const paymentAllocations = payment ? (allocationsByPayment.get(payment.id) || []) : [];
  const canOpenCustoms = session.canAccessView ? session.canAccessView(AppView.Customs) : true;
  const canOpenRebate = canOpenCustoms && (session.hasPermission('tax:read') || session.hasPermission('tax:write'));
  const canOpenProcurement = session.canAccessView ? session.canAccessView(AppView.Procurement) : true;
  const canOpenClaims = session.canAccessView ? session.canAccessView(AppView.Claims) : true;
  const billRebateCustoms = (() => {
    if (!state || !bill || bill.status === 'void' || bill.held || bill.dataError || bill.currency !== 'CNY' || bill.invoiceType !== 'vat-special') return undefined;
    const orderIds = new Set(bill.lines.map(l => purchaseById.get(l.purchaseId)?.orderId).filter((id): id is string => !!id));
    if (!orderIds.size) return undefined;
    return (state.fulfillment?.customs || []).find(c => {
      if (c.status !== 'cleared') return false;
      const shipment = (state.fulfillment?.shipments || []).find(s => s.id === c.shipmentId);
      return !!shipment && shipment.state !== 'cancelled' && !isDomesticShipment(state, shipment) && shipment.lines.some(line => orderIds.has(line.orderId));
    });
  })();
  const selectedBillWritable = isBillWritable(bill);
  const selectedPaymentWritable = isPaymentWritable(payment);
  const selectedRequestWritable = isRequestWritable(request);
  const selectedPlanWritable = plan ? isPurchaseGroupWritable(plan.purchaseId) : false;
  const selectedSettlementWritable = settlement ? isPurchaseGroupWritable(settlement.purchaseId) : false;
  const detail = bill ? <DetailBody data-payable-bill={bill.id} heading={<h2 className="mist-h2">{bill.code}</h2>}>
    <InlineReviewBar entityIds={requests.filter(r => r.state === 'pending' && r.lines.some(l => l.billId === bill.id)).map(r => r.id)} kinds={['payment']} compact />
    <Facts items={[
      { label: '发票类型',value:bill.invoiceType?uiText(SUPPLIER_INVOICE_TYPES[bill.invoiceType]):uiText('待核对')},{ label: '供应商', value: maskSupplier(bill.supplier) }, { label: '供应商发票号', value: <Mono>{maskPayableText(bill.invoiceNo)}</Mono> }, { label: '发票日期', value: bill.invoiceDate },
      { label: '价税合计', value: apMoney(bill.amount, bill.currency) }, { label: '税额 / 税率', value: (bill.taxMasked || !canReadTaxBase) ? uiText('已隐藏') : apMoney(bill.taxAmount, bill.currency) + ' · ' + (bill.taxRate || uiText('未填写')) },
      ...(!bill.dataError && bill.prepaymentCredit > 0 ? [{ label: '预付抵扣（来自结算）', value: apMoney(bill.prepaymentCredit, bill.currency) }] : []),
      ...(!bill.dataError && bill.advanceCredit > 0 ? [{ label: '先付抵扣（不等票付款）', value: apMoney(bill.advanceCredit, bill.currency) }] : []),
      ...(!bill.dataError && bill.deducted > 0 ? [{ label: '索赔扣款', value: apMoney(bill.deducted, bill.currency) }] : []),
      { label: '已结清 / 未付', value: bill.dataError ? '— / —' : apMoney(billClearedMinor(bill)/100, bill.currency) + ' / ' + apMoney(bill.open, bill.currency) },
      { label: '到期日', value: bill.overdue ? <>{bill.due}{interfaceLocale() === 'en-US' ? ' ' : ''}{uiText('（已逾期）')}</> : bill.due }, { label: '到期日依据', value: maskPayableText(bill.dueBasis) }, { label: '登记', value: bill.registeredBy + ' · ' + fmtDay(bill.registeredAt) },
    ]} />
    {bill.dataError && <Banner variant="status" tone="bad" title={uiText('数据待核对')}>{bill.dataError}</Banner>}
    {!bill.dataError && bill.held && <Banner variant="status" tone="warn" title={uiText("待关联结算")}>{uiText("结算确认后关联。")}</Banner>}
    {bill.status === 'void' && <Banner variant="status" tone="neutral" title={uiText("已作废")}>{maskPayableText(bill.voided?.reason)}（{bill.voided?.actor} · {fmtDay(bill.voided?.at)}{uiText("），不再计入应付；原记录保留。")}</Banner>}
    <ActionBar busy={busy} actions={[
      {label:'核对票种',onClick:()=>setInvoiceTypeId(bill.id),reason:!canBill?'需要票据登记权限':state?billRebateLock(state,bill.id):'公司尚未读取',hidden: !(canBill && selectedBillWritable) || bill.status==='void'},
      { label: '关联结算', onClick: () => { captureRevision('link'); setFailure(''); setLinkId(bill.id); }, reason: !canBill ? '需要票据登记权限' : undefined, hidden: !(canBill && selectedBillWritable) || !bill.held || !!bill.dataError || bill.status === 'void' },
      { label: '申请付款', onClick: () => startRequest(bill.supplierId, bill.id), reason: !canRequest ? '需要付款申请权限' : bill.dataError ? '票据数据待核对，暂不能申请付款' : bill.held ? '待关联结算后才能申请付款' : (state && relationHoldReason(state, { supplierId: bill.supplierId }, !canReadSuppliers)) || (bill.open <= 0 ? '本票已无未付余额' : billRequestCapMinor(bill) === null ? '数据待核对' : availableMinor(bill) <= 0 ? '未付余额已全部在付款申请中' : undefined), hidden: !(canRequest && selectedBillWritable) || bill.status === 'void' },
      ...(() => {
        const sameCurrency = safeDeductibleRecoveries(bill.supplierId, bill.currency);
        const allSupplier = safeDeductibleRecoveries(bill.supplierId);
        const cap = billRequestCapMinor(bill);
        const recoveryDataError = sameCurrency.dataError || allSupplier.dataError || cap === null;
        return [{
          label: '登记索赔扣款',
          onClick: () => { captureRevision('deduct'); setFailure(''); setDeductId(bill.id); },
          reason: !canAllocate ? '需要核销权限（财务）'
            : bill.dataError ? '票据数据待核对，暂不能扣款'
            : bill.held ? '待关联结算后才能扣款'
            : recoveryDataError ? '数据待核对'
            : !state || !sameCurrency.rows.length ? (() => { const other = [...new Set(allSupplier.rows.map(x => x.recovery.currency || ''))].filter(Boolean); return other.length ? `追偿为 ${other.join(' / ')}，本票为 ${bill.currency}，不能直接扣` : '这家供应商没有工厂已同意从货款中扣的追偿'; })()
            : cap <= 0 ? '本票没有可扣的未付余额' : undefined,
          hidden: !(canAllocate && selectedBillWritable) || bill.status === 'void' || (!recoveryDataError && !!state && !allSupplier.rows.length),
        }];
      })(),
      { label: '前往退税申报', onClick: () => go('customs', billRebateCustoms!.id, { section: 'rebate' }), hidden: !billRebateCustoms || !canOpenRebate },
      { label: '作废票据', onClick: () => askReason('void', bill.id), reason: !canBill ? '需要票据登记权限' : state&&billRebateLock(state,bill.id)|| (bill.paid > 0 ? '已有付款分配，请先冲回分配或付款再作废' : bill.deducted > 0 ? '已有索赔扣款，请先冲回扣款再作废' : undefined), hidden: !(canBill && selectedBillWritable) || bill.status === 'void' },
    ]} />
    {!!bill.invoiceTypeHistory?.length&&<RecordDisclosure title="票种核对记录">{bill.invoiceTypeHistory.slice().reverse().map((row,index)=><div key={index}><span>{uiText(SUPPLIER_INVOICE_TYPES[row.invoiceType])} · {row.actor} · {fmtDay(row.at)}</span><p>{maskPayableText(row.reason)}</p></div>)}</RecordDisclosure>}
    {bill.fileIds.length > 0 && <DetailBlock title={uiText("发票附件")}><DraftFiles ids={bill.fileIds} onChange={() => undefined} disabled /></DetailBlock>}
    {bill.expenseId ? <DetailBlock title={uiText("费用转入")}><span className="mist-note">{maskPayableText(bill.dueBasis)}{uiText(" · 费用台账转入，成本已分摊至订单。")}</span></DetailBlock> : null}
    {bill.opening ? <DetailBlock title={uiText("期初登记")}><span className="mist-note">{ui`期初未付票据（原价税合计 ${bill.opening.originalAmount} ${bill.currency}，启用余额 ${bill.amount} ${bill.currency}）。`}</span></DetailBlock> : null}
    <DetailBlock title={uiText("来源合同")}>{bill.lines.map(l => <div className="mist-row mist-module-actions" key={l.purchaseId}><Mono>{l.purchaseCode}</Mono><span className="mist-note">{uiText(KIND[l.kind])}{l.settlementCode ? ui` · 结算 ${l.settlementCode}` : ''}</span>{l.awaitingSettlement && !l.settlementId && <Pill tone="warn">{uiText("待关联结算")}</Pill>}<span className="mist-spacer" /><span className="mist-num">{apMoney(l.amount, bill.currency)}</span>{l.settlementId && <Button size="sm" onClick={() => { setView('settlements'); open(l.settlementId!); }}>{uiText("查看结算")}</Button>}{canOpenProcurement && <Button size="sm" onClick={() => go('procurement', l.purchaseId)}>{uiText("查看合同")}</Button>}</div>)}
      <span className="mist-note">{uiText("合同付款条件：")}{bill.terms.map(t => maskPayableText(t)).join(interfaceLocale() === 'en-US' ? '; ' : '；') || uiText('未填写')}</span></DetailBlock>
    {billAllocations.length>0&&<DetailBlock title={uiText("直接付款分配")}>{billAllocations.map(a => { const p = paymentById.get(a.supplierPaymentId); return <div className="mist-row mist-module-actions" key={a.id}><Mono>{p?.code || '付款记录未找到'}</Mono><span className="mist-note">{p?.date}</span><span className="mist-spacer" /><span className="mist-num">{apMoney(a.amount, a.currency)}</span>{allocationReversal(a.id) && <Pill tone="neutral">{uiText("已冲回")}</Pill>}{p && <Button size="sm" onClick={() => { setView('payments'); open(p.id); }}>{uiText("查看付款")}</Button>}</div>; })}
      </DetailBlock>}
    {state && <DeductionList rows={supplierDeductions(state, bill.id)} state={state} busy={busy} canReverse={canConfirm && selectedBillWritable} onReverse={d => askReason('reverse-deduction', d.id)} onClaim={canOpenClaims ? id => go('claims', id) : undefined} />}
  </DetailBody> : payment ? <DetailBody data-supplier-payment={payment.id} heading={<h2 className="mist-h2">{payment.code}</h2>}>
    <Facts items={[{ label: '收款供应商', value: maskSupplier(payment.supplier) }, { label: '付款日期', value: payment.date }, { label: '付款金额', value: apMoney(payment.amount, payment.currency) }, { label: '银行流水号', value: <Mono>{maskPayableText(payment.reference)}</Mono> }, ...(() => { const account = state?.bankAccounts?.find(a => a.id === state.payments.find(x => x.id === payment.paymentId)?.accountId); return account ? [{ label: '付款账户', value: ui`${account.name} · 尾号 ${account.accountNo.slice(-4)}` }] : []; })(), { label: '付款申请', value: payment.requestCode ? <Mono>{payment.requestCode}</Mono> : payment.backfill ? uiText('历史补登（系统上线前已付，未走申请）') : uiText('旧记录（审批规则前登记）') }, ...(payment.planCode ? [{ label: '付款计划', value: <Mono>{payment.planCode}</Mono> }] : []), ...(payment.purpose === 'prepayment' ? (() => { const poCode = (payment.purchaseId ? purchaseById.get(payment.purchaseId)?.code : '') || ''; return [{ label: '用途', value: <>{uiText('合同预付款')}{poCode ? ` · ${poCode}` : ''}</> }]; })() : payment.purpose === 'settlement' ? (() => { const stCode = (payment.settlementId ? settlementById.get(payment.settlementId)?.code : '') || ''; return [{ label: '用途', value: <>{uiText('按结算先付（发票未到）')}{stCode ? ` · ${stCode}` : ''}</> }, { label: '其中未收票', value: payment.dataError ? '—' : apMoney(payment.aheadOpen, payment.currency) }]; })() : [{ label: '已分配 / 未分配', value: payment.dataError ? '— / —' : apMoney(payment.allocated, payment.currency) + ' / ' + apMoney(payment.unallocated, payment.currency) }]), { label: '登记', value: payment.actor + ' · ' + fmtDay(payment.createdAt) }, ...(payment.note ? [{ label: '备注', value: maskPayableText(payment.note) }] : [])]} />
    {payment.dataError && <Banner variant="status" tone="bad" title={uiText('数据待核对')}>{payment.dataError}</Banner>}
    {payment.reversed && <Banner variant="status" tone="neutral" title={uiText("已冲回")}>{maskPayableText(payment.reversed.reason)}（{payment.reversed.actor} · {fmtDay(payment.reversed.at)}{uiText("）")}</Banner>}
    {!payment.reversed && !payment.dataError && payment.purpose === 'settlement' && (payment.aheadOpen > 0 ? <Banner variant={payment.aheadOverdue ? 'notice' : 'status'} tone={payment.aheadOverdue ? 'bad' : 'warn'} title={uiText(payment.aheadOverdue ? '付款超 30 天仍未收票' : '已付未收票')}>{uiText("供应商票据到后按结算登记，这笔钱自动抵到票据；请跟进工厂开票。")}</Banner> : <Banner variant="status" tone="ok" title={uiText("已随票抵扣")}>{uiText("关联结算的供应商票据已登记，这笔先付款已抵到票据。")}</Banner>)}
    {payment.planLinked && <span className="mist-note">{ui`旧付款由 ${payment.planLinked.actor} 于 ${fmtDay(payment.planLinked.at)} 对应到计划`}{payment.planLinked.note ? `：${maskPayableText(payment.planLinked.note)}` : ''}</span>}
    {!payment.dataError && payment.unallocated > 0 && <Banner variant="status" tone="warn" title={uiText("付款待分配")}>{apMoney(payment.unallocated, payment.currency)}</Banner>}
    <ActionBar busy={busy} actions={[{ label: '分配到应付', onClick: () => startAllocate(payment), reason: !canAllocate ? '需要核销分配权限' : payment.dataError ? '付款数据待核对，暂不能分配' : payment.unallocated <= 0 ? '没有可分配的金额' : undefined, hidden: !(canAllocate && selectedPaymentWritable) || payment.purpose === 'prepayment' || payment.purpose === 'settlement' || !!payment.reversed },
      { label: '对应付款计划', onClick: () => { captureRevision('planLink'); setFailure(''); setPlanLinkId(payment.id); }, reason: !canBill ? '需要票据登记权限' : undefined, hidden: !(canBill && selectedPaymentWritable) || !!payment.requestId || !!payment.backfill || !!payment.planId || !!payment.reversed },
      { label: '取消计划对应', onClick: () => { captureRevision('unlinkPlan'); setFailure(''); setUnlinkPlanId(payment.id); }, reason: !canBill ? '需要票据登记权限' : undefined, hidden: !(canBill && selectedPaymentWritable) || !payment.planLinked || !!payment.reversed },
      { label: '付款冲回', onClick: () => askReason('reverse-payment', payment.id), reason: !(canPay && canAllocate) ? '需要付款登记和核销分配权限' : undefined, hidden: !(canPay && canAllocate && selectedPaymentWritable) || !!payment.reversed }]} />
    {payment.fileIds.length > 0 && <DetailBlock title={uiText("付款凭证")}><DraftFiles ids={payment.fileIds} onChange={() => undefined} disabled /></DetailBlock>}
    <DetailBlock title={uiText("分配到的票据")}>{paymentAllocations.map(a => { const b = billById.get(a.billId); const allocWritable = selectedPaymentWritable && isBillWritable(b); return <div className="mist-row mist-module-actions" key={a.id}><Mono>{b?.code || uiText('票据未找到')}</Mono><span className="mist-note">{b ? ui`发票 ${maskPayableText(b.invoiceNo)}` : ''}</span><span className="mist-spacer" /><span className="mist-num">{apMoney(a.amount, a.currency)}</span>{allocationReversal(a.id) ? <Pill tone="neutral">{uiText("已冲回")}</Pill> : canAllocate && allocWritable ? <Button size="sm" disabled={busy} onClick={() => askReason('reverse-allocation', a.id)}>{uiText("冲回分配")}</Button> : null}{b && <Button size="sm" onClick={() => { setView('bills'); open(b.id); }}>{uiText("查看票据")}</Button>}</div>; })}
      {!paymentAllocations.length && <span className="mist-note">{uiText(payment.purpose === 'prepayment' ? '预付款不分配到票据。' : payment.purpose === 'settlement' ? '按结算先付的款不分配，票到后自动抵到关联结算的票据。' : '尚未分配。')}</span>}</DetailBlock>
  </DetailBody> : request ? (() => {
    const requestPurchaseIds = [...new Set([
      request.purchaseId,
      request.planId ? planById.get(request.planId)?.purchaseId : undefined,
      request.settlementId ? settlementById.get(request.settlementId)?.purchaseId : undefined,
      ...request.lines.flatMap(l => billById.get(l.billId)?.lines.map(bl => bl.purchaseId) || []),
    ].filter((id): id is string => !!id))];
    const requestPurchases = requestPurchaseIds.map(id => purchaseById.get(id)).filter((p): p is NonNullable<typeof p> => !!p);
    return <DetailBody data-payment-request={request.id} heading={<h2 className="mist-h2">{request.code}</h2>}>
    <InlineReviewBar entityId={request.id} kinds={['payment']} compact />
    <div className="mist-row"><Pill tone={requestBadge(request).tone}>{uiText(requestBadge(request).label)}</Pill><span className="mist-note">{request.requester}{uiText(" · 提交于 ")}{fmtDay(request.submittedAt)}</span></div>
    {(() => { const tier = paymentTierDetails(request); return tier.length ? <Banner variant="status" tone={request.state === 'pending' ? 'warn' : 'neutral'} title={uiText('付款审批进度')}><span data-payment-tier>{tier.map(d => d.value).join('。')}</span></Banner> : null; })()}
    <DetailBlock title={uiText("申请依据")}><Facts items={request.snapshot.map(d => ({ label: d.label, value: !canReadSuppliers && d.label === '供应商' ? uiText('已隐藏') : maskPayableText(d.value) }))} /></DetailBlock>
    {request.fileIds.length > 0 && <DetailBlock title={uiText("申请附件")}><DraftFiles ids={request.fileIds} onChange={() => undefined} disabled /></DetailBlock>}
    {request.decision && <Banner variant="status" tone={request.decision.decision === 'approved' ? 'ok' : 'bad'} title={uiText(request.decision.decision === 'approved' ? '主管已批准' : '主管已退回')}>{maskPayableText(request.decision.note)}（{request.decision.actor} · {fmtDay(request.decision.at)}）</Banner>}
    {request.cancelled && <Banner variant="status" tone="neutral" title={uiText("已撤回")}>{maskPayableText(request.cancelled.reason)}（{request.cancelled.actor} · {fmtDay(request.cancelled.at)}）</Banner>}
    <ActionBar busy={busy} actions={[
      { label: '登记实付', onClick: () => startPayRequest(request), reason: !canPay ? '需要付款登记权限' : request.purpose === 'bill' && !canAllocate ? '票据付款需同时具备核销分配权限' : !request.payee ? '审批时未冻结收款账户，须由申请人撤回后重新提交审批' : undefined, hidden: !(canPay && selectedRequestWritable && (request.purpose !== 'bill' || canAllocate)) || request.state !== 'approved' },
      { label: '撤回申请', onClick: () => askReason('cancel-request', request.id), reason: !canRequest ? '需要付款申请权限' : undefined, hidden: !(canRequest && selectedRequestWritable && request.requesterId === session.user?.id) || request.state !== 'pending' && request.state !== 'approved' },
      { label: '查看付款', onClick: () => { setView('payments'); open(request.supplierPaymentId!); }, hidden: !request.supplierPaymentId },
      { label: '查看来源合同', onClick: () => go('procurement', requestPurchaseIds[0], { detail: 'full' }), hidden: !canOpenProcurement || !requestPurchaseIds.length },
    ]} />
    {canOpenProcurement && requestPurchases.length > 1 && <DetailBlock title={uiText('关联来源合同')}>
      {requestPurchases.map(po => <div className="mist-row mist-module-actions" key={po.id}><Mono>{po.code}</Mono><span className="mist-note">{maskPayableText(po.description)}</span><span className="mist-spacer" /><Button size="sm" onClick={() => go('procurement', po.id, { detail: 'full' })}>{uiText('查看来源合同')}</Button></div>)}
    </DetailBlock>}
    {request.paymentHistory.length > (request.supplierPaymentId ? 1 : 0) && <span className="mist-note">{uiText("此申请曾登记实付后冲回 ")}{uiText(request.paymentHistory.length - (request.supplierPaymentId ? 1 : 0))}{uiText(" 次，原记录保留在供应商付款中。")}</span>}
  </DetailBody>; })() : plan ? <DetailBody data-prepayment-plan={plan.id} heading={<h2 className="mist-h2">{plan.code}</h2>}>
    <Facts items={[{ label: '来源合同', value: <Mono>{plan.purchaseCode}</Mono> }, { label: '供应商', value: maskSupplier(plan.supplier) }, { label: '计划金额', value: apMoney(plan.amount, plan.currency) }, { label: '付款触发条件', value: maskPayableText(plan.trigger) }, { label: '合同条款依据', value: maskPayableText(plan.basis) }, ...(plan.due ? [{ label: '计划付款日', value: plan.due }] : []), { label: '已申请 / 已付', value: apMoney(plan.requested, plan.currency) + ' / ' + apMoney(plan.paid, plan.currency) }, { label: '登记', value: plan.registeredBy + ' · ' + fmtDay(plan.registeredAt) }]} />
    {plan.cancelled && <Banner variant="status" tone="neutral" title={uiText("已取消")}>{maskPayableText(plan.cancelled.reason)}（{plan.cancelled.actor} · {fmtDay(plan.cancelled.at)}）</Banner>}
    <ActionBar busy={busy} actions={[
      { label: '申请预付款', onClick: () => { captureRevision('pre'); setFailure(''); const nextPre = { planId: plan.id, amount: String(plan.available), reason: '' }; setPreDraft(nextPre); setPreInitialSnapshot(stableJson({ amount: nextPre.amount, reason: nextPre.reason, fileIds: [] })); preUnsaved.restore(); }, reason: !canRequest ? '需要付款申请权限' : (state && relationHoldReason(state, { supplierId: plan.supplierId }, !canReadSuppliers)) || (plan.available <= 0 ? '计划金额已全部申请' : undefined), hidden: !(canRequest && selectedPlanWritable) || plan.state !== 'active' || plan.stage !== 'prepayment' },
      { label: '历史付款补登', onClick: () => { captureRevision('backfill'); setFailure(''); setBackfillId(plan.id); }, reason: !canPay ? '需要付款登记权限（财务）' : plan.stage !== 'prepayment' && !canAllocate ? '进度款 / 尾款补登会分配到票据，需同时具备核销权限' : plan.available <= 0 ? '计划金额已全部申请或补登' : undefined, hidden: !(canPay && selectedPlanWritable && (plan.stage === 'prepayment' || canAllocate)) || plan.state !== 'active' },
      { label: '取消计划', onClick: () => askReason('cancel-plan', plan.id), reason: !canBill ? '需要票据登记权限' : plan.requested > 0 ? '已有付款申请，请先撤回申请或冲回付款' : undefined, hidden: !(canBill && selectedPlanWritable) || plan.state !== 'active' },
      { label: '查看合同', onClick: () => go('procurement', plan.purchaseId), hidden: !canOpenProcurement },
    ]} />
    {state && plan.stage === 'prepayment' && state.fulfillment.purchases.find(x => x.id === plan.purchaseId)?.state === 'cancelled' && <PrepaymentResidual state={state} purchaseId={plan.purchaseId} busy={busy} canRefund={canPay && canConfirm && selectedPlanWritable} canMove={canConfirm && selectedPlanWritable} onRefund={() => { captureRevision('move'); setFailure(''); setMoveDraft({ kind: 'refund', purchaseId: plan.purchaseId }); }} onTransfer={() => { captureRevision('move'); setFailure(''); setMoveDraft({ kind: 'transfer', purchaseId: plan.purchaseId }); }} onReverse={(m: PrepaymentMove) => askReason('reverse-prepayment', m.id)} />}
  </DetailBody> : settlement && state ? <SettlementDetail settlement={settlement} state={state} me={session.user?.id || ''} busy={busy} canSettle={canSettle && selectedSettlementWritable} canConfirm={canConfirm && selectedSettlementWritable} canBill={canBill && selectedSettlementWritable} canReadSuppliers={canReadSuppliers}
      onConfirm={() => { captureRevision('confirm'); setFailure(''); setConfirmId(settlement.id); }} onReason={kind => askReason(kind, settlement.id)} onResubmit={() => { captureRevision('settle'); setFailure(''); setResubmitSettlement(settlement); setSettleOpen(true); }} onBill={() => startBill(settlement.supplierId, settlement.purchaseId, settlement.id)} onLinkBill={id=>{captureRevision('link');setFailure('');setLinkId(id);}} onPurchase={canOpenProcurement ? () => go('procurement', settlement.purchaseId) : undefined}>
      {settlement.final && settlement.state === 'confirmed' && !settlement.dataError && <PrepaymentResidual state={state} purchaseId={settlement.purchaseId} busy={busy} canRefund={canPay && canConfirm && selectedSettlementWritable} canMove={canConfirm && selectedSettlementWritable} onRefund={() => { captureRevision('move'); setFailure(''); setMoveDraft({ kind: 'refund', purchaseId: settlement.purchaseId }); }} onTransfer={() => { captureRevision('move'); setFailure(''); setMoveDraft({ kind: 'transfer', purchaseId: settlement.purchaseId }); }} onReverse={(m: PrepaymentMove) => askReason('reverse-prepayment', m.id)} />}
      {!settlement.dataError && <SettlementAdvance state={state} settlement={settlement} busy={busy} canRequest={canRequest && selectedSettlementWritable} canReadSuppliers={canReadSuppliers} onRequest={() => { captureRevision('advance'); setFailure(''); setAdvanceId(settlement.id); }} />}
    </SettlementDetail>
  : <EmptyState compact title={uiText(loading || saving || working ? '正在读取应付记录' : view === 'sources' ? '待登记来源合同' : route.id && route.id !== settlementPurchaseId ? '未找到应付记录' : '应付详情')} />;

  const summaryPagination = useTablePagination(shownSummary.length, JSON.stringify([workspaceScopeKey, supplierFilter]), PAGE_SIZE);
  const pagedSummary = shownSummary.slice(summaryPagination.start, summaryPagination.end);
  const showAheadCol = shownSummary.some(x => x.ahead > 0);
  const showRefundCol = shownSummary.some(x => x.refundDue > 0);
  const summaryExtraCols = Number(showAheadCol) + Number(showRefundCol);
  const summaryMinWidth = 160 + 120 + (3 + summaryExtraCols) * 112 + (4 + summaryExtraCols) * 14 + 36;
  const activeRowsLength = view === 'bills' ? shownBills.length
    : view === 'requests' ? shownRequests.length
    : view === 'settlements' ? shownSettlements.length
    : view === 'prepay' ? shownPlans.length
    : view === 'sources' ? shownSources.length
    : shownPayments.length;
  const pages = Math.max(1, Math.ceil(activeRowsLength / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([view, filter, settlementFilter, query, supplierFilter, workspaceScopeKey]);
  const prevPageFilterKeyRef = React.useRef(pageFilterKey);
  React.useEffect(() => {
    if (prevPageFilterKeyRef.current !== pageFilterKey) {
      prevPageFilterKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const currentPage = Math.min(page, pages);
  const pageStart = (currentPage - 1) * PAGE_SIZE;
  const pageEnd = pageStart + PAGE_SIZE;
  const paginationFooter = pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined;
  const list = view === 'bills' ? <DataTable ariaLabel={uiText("应付票据")} rows={shownBills.slice(pageStart, pageEnd)} columns={billColumns} loading={loading} rowKey={b => b.id} selectedKey={selected} onRowClick={b => open(b.id)} footer={paginationFooter}
      empty={bills.length ? <EmptyState compact title={uiText("没有符合筛选的票据")} action={<Button onClick={() => { setFilter('all'); clearListFilters(); }}>{uiText(hasFilter ? "清空筛选" : "查看全部")}</Button>} /> : <EmptyState title={uiText("还没有登记供应商票据")} description={uiText("收到供应商发票后按来源合同登记")} action={<Button onClick={() => { setView('sources'); setPage(1); }}>{uiText("查看待登记来源")}</Button>} />} />
    : view === 'requests' ? <DataTable ariaLabel={uiText("付款申请")} rows={shownRequests.slice(pageStart, pageEnd)} columns={requestColumns} loading={loading} rowKey={r => r.id} selectedKey={selected} onRowClick={r => open(r.id)} footer={paginationFooter} empty={requests.length ? <EmptyState compact title={uiText("没有符合筛选的付款申请")} action={<Button onClick={clearListFilters}>{uiText(supplierFilter ? "清空筛选" : "清空搜索")}</Button>} /> : <EmptyState title={uiText("还没有付款申请")} description={uiText("有可付票据或预付计划后可发起申请")} action={<Button onClick={() => { setView('bills'); setPage(1); }}>{uiText("查看应付票据")}</Button>} />} />
    : view === 'settlements' ? <DataTable ariaLabel={uiText("供应商结算")} rows={shownSettlements.slice(pageStart, pageEnd)} columns={settlementColumns(canReadSuppliers)} loading={loading} rowKey={r => r.id} selectedKey={selected} onRowClick={r => open(r.id)} footer={paginationFooter} empty={settlements.length ? <EmptyState compact title={uiText("没有符合筛选的结算")} action={<Button onClick={() => { setSettlementFilter('all'); clearListFilters(); }}>{uiText(hasFilter || settlementFilter !== 'all' ? "清空筛选" : "查看全部")}</Button>} /> : <EmptyState title={uiText("还没有结算")} description={uiText("采购交付收货后可提交供应商结算")} action={canOpenProcurement ? <Button onClick={() => go('procurement')}>{uiText("前往采购管理")}</Button> : undefined} />} />
    : view === 'prepay' ? <DataTable ariaLabel={uiText("付款计划")} rows={shownPlans.slice(pageStart, pageEnd)} columns={planColumns} loading={loading} rowKey={r => r.id} selectedKey={selected} onRowClick={r => open(r.id)} footer={paginationFooter} empty={plans.length ? <EmptyState compact title={uiText("没有符合筛选的付款计划")} action={<Button onClick={clearListFilters}>{uiText(supplierFilter ? "清空筛选" : "清空搜索")}</Button>} /> : <EmptyState title={uiText("还没有付款计划")} description={uiText("按已批合同条款登记预付或节点计划")} action={<Button onClick={() => { setView('sources'); setPage(1); }}>{uiText("查看待登记来源")}</Button>} />} />
    : view === 'sources' ? <DataTable ariaLabel={uiText("待登记来源合同")} rows={shownSources.slice(pageStart, pageEnd)} columns={canBill ? sourceColumns : sourceColumns.filter(column=>column.key!=='act')} loading={loading} rowKey={r => r.purchase.id} onRowClick={canOpenProcurement ? r => go('procurement', r.purchase.id) : undefined} footer={paginationFooter} empty={sources.length ? <EmptyState compact title={uiText("没有符合筛选的来源合同")} action={<Button onClick={clearListFilters}>{uiText(supplierFilter ? "清空筛选" : "清空搜索")}</Button>} /> : <EmptyState title={uiText("暂无已批准的采购 / 加工合同")} description={uiText("合同批准后可在此登记供应商票据")} action={canOpenProcurement ? <Button onClick={() => go('procurement')}>{uiText("前往采购管理")}</Button> : undefined} />} />
    : <DataTable ariaLabel={uiText("供应商付款")} rows={shownPayments.slice(pageStart, pageEnd)} columns={paymentColumns} loading={loading} rowKey={p => p.id} selectedKey={selected} onRowClick={p => open(p.id)} footer={paginationFooter} empty={payments.length ? <EmptyState compact title={uiText("没有符合筛选的供应商付款")} action={<Button onClick={clearListFilters}>{uiText(supplierFilter ? "清空筛选" : "清空搜索")}</Button>} /> : <EmptyState title={uiText("还没有供应商付款")} description={uiText("付款申请获批后可登记银行实付")} action={<Button onClick={() => { setView('requests'); setPage(1); }}>{uiText("查看付款申请")}</Button>} />} />;

  return <PayableDialogRecovery value={{pending:Boolean(pendingPayable&&(!saving||recovering)),busy:working||saving||loading,locked:Boolean(pending||pendingCreate),failure:operationFailure,recover:()=>void recoverPayable()}}><div className="mist-col" data-finance-payables>
    {!pendingPayable && !actionDialogOpen && error && <FailureNotice title={uiText('应付数据读取失败')} detail={error} retry={refresh ? () => void refresh() : undefined} />}
    {plansDataError && <Banner variant="status" tone="bad" title={uiText('数据待核对')}>{uiText('部分付款计划金额数据待核对，暂不显示异常计划。')}</Banner>}
    {disposals.length>0&&<Card><CardHeader title={uiText('退料财务核对')}/><div className="mist-card-body"><DataTable ariaLabel={uiText('退料财务核对')} rows={disposals} rowKey={d=>d.returnId} columns={[
      {key:'purchase',header:'来源采购',render:d=><span>{`${d.purchaseCode} · ${maskSupplier(d.supplier)}`}</span>},
      {key:'decision',header:'处置',render:d=>`${uiText((d.disposalDecision??d.decision)==='scrap'?'报废':'退供应商')} ${fmtQty(d.quantity,d.unit)}`},
      {key:'value',header:'参考货值',align:'right',render:d=>apMoney(d.referenceAmount,d.currency)},
      {key:'status',header:'状态',render:d=>{const blocker=!d.review&&(d.recovery||d.noRecovery)?disposalReviewBlocker(state!,d):'';const blockerText=blocker?uiText(blocker):'';return d.review?(d.recovery?ui`已核对 · 追偿 ${apMoney(d.recovery.amount,d.recovery.currency)}`:uiText('已核对 · 无补偿')):d.recovery?<>{ui`追偿 ${apMoney(d.recovery.amount,d.recovery.currency)}`} · {blockerText||uiText('待财务核对')}</>:d.noRecovery?blockerText||uiText('待财务核对'):uiText('待负责人决定');}},
      {key:'action',header:'操作',render:d=>{if(!canReviewDisposal||!isPurchaseGroupWritable(d.purchaseId))return null;const blocker=!d.review&&state?disposalReviewBlocker(state,d):'';return <Button size="sm" disabled={busy||!(d.recovery||d.noRecovery)||!!blocker} title={blocker?uiText('来源采购结算确认后才能核对'):undefined} onClick={()=>{captureRevision('disposal');setFailure('');setDisposalDraft({returnId:d.returnId,mode:d.review?'reverse':'review',reason:''});}}>{uiText(d.review?'撤回核对':'核对')}</Button>;}},
    ]}/></div></Card>}
    <Dialog open={!!disposalDraft} onClose={()=>{if(!inFlight)disposalUnsaved.guard(()=>{clearRevision('disposal');setDisposalDraft(null);});}} title={uiText(disposalDraft?.mode==='reverse'?'撤回财务核对':'核对退料财务处理')} footer={<><Button disabled={inFlight} onClick={()=>disposalUnsaved.guard(()=>{clearRevision('disposal');setDisposalDraft(null);})}>{uiText('取消')}</Button><Button variant="primary" loading={inFlight} disabled={busy||!canReviewDisposal||!disposalDraft?.reason.trim()} onClick={()=>{if(!disposalDraft||!disposal)return;const command:PayablesCommand=disposalDraft.mode==='reverse'?{type:'payable.disposal.reverse',payload:{returnId:disposal.returnId,reviewId:disposal.review!.id,reason:disposalDraft.reason}}:{type:'payable.disposal.review',payload:{returnId:disposal.returnId,evidence:disposalDraft.reason}};disposalUnsaved.release();void execute(command,()=>{clearRevision('disposal');setDisposalDraft(null);toast('财务核对已保存');},undefined,()=>disposalUnsaved.restore(),'disposal');}}>{uiText('确认')}</Button></>}>
      {disposal&&disposalDraft&&<div className="mist-col">{failure&&<Banner tone="bad" title={uiText('核对未保存')}>{renderFailure()}</Banner>}<Facts items={[{label:'来源采购',value:disposal.purchaseCode},{label:'处置',value:`${uiText((disposal.disposalDecision??disposal.decision)==='scrap'?'报废':'退供应商')} ${fmtQty(disposal.quantity,disposal.unit)}`},{label:'参考货值',value:apMoney(disposal.referenceAmount,disposal.currency)},{label:'复检报告',value:maskPayableText(disposal.report)},{label:'处置依据',value:maskPayableText(disposal.disposalEvidence)},{label:'负责人决定',value:disposal.recovery?`${uiText('追偿')} ${apMoney(disposal.recovery.amount,disposal.recovery.currency)} · ${disposal.recovery.actor} · ${maskPayableText(disposal.recovery.reason)}`:disposal.noRecovery?`${uiText('不追偿')} · ${disposal.noRecovery.actor} · ${maskPayableText(disposal.noRecovery.evidence)}`:uiText('未决定')}]}/>{disposalDraft.mode==='review'&&<p>{uiText(disposal.recovery?'追偿金额随该采购下一次结算列入争议。':'确认无补偿；原采购成本和结算不变。')}</p>}<fieldset className="mist-form-lock" disabled={busy}><Field label={uiText(disposalDraft.mode==='review'?'核对依据':'撤回原因')} required><TextArea aria-label={uiText(disposalDraft.mode==='review'?'核对依据':'撤回原因')} disabled={busy} value={disposalDraft.reason} onChange={e=>setDisposalDraft({...disposalDraft,reason:e.target.value})}/></Field></fieldset></div>}
    </Dialog>
    {supplierFilter && <div data-supplier-filter={supplierFilter}><Banner variant="status" tone="neutral" title={<>{uiText('供应商')} · {filteredSupplierName}</>} actions={<Button onClick={clearSupplierFilter}>{uiText('查看全部供应商')}</Button>} /></div>}
    <Card>
      <CardHeader title={uiText(state?.partialPayableBills?.length ? "完整可见票据汇总（按原币）" : "供应商应付（按原币）")} tools={<div className="mist-row" style={{ flexWrap: 'wrap' }}>
        {canBill && <Button disabled={busy} data-ai-guide="finance.payables.register-bill" data-ai-guide-label={uiText("登记供应商票据")} data-ai-sensitive="false" onClick={() => startBill(supplierFilter)}>{uiText("登记供应商票据")}</Button>}
        {(canBill || saving) && <span style={{ display: 'inline-flex' }} data-ai-guide="finance.payables.import-opening" data-ai-guide-label={uiText("导入期初应付")} data-ai-guide-kind="button" data-ai-sensitive="false" data-disabled={busy || undefined}><BaseDataImportButton kind="openingPayable" label={uiText("导入期初应付")} disabled={busy} /></span>}
        {canBill && <Button disabled={busy} data-ai-guide="finance.payables.register-plan" data-ai-guide-label={uiText("登记付款计划")} data-ai-sensitive="false" onClick={() => { captureRevision('plan'); setFailure(''); setPlanDraft({ stage: 'prepayment', purchaseId: '', amount: '', trigger: '', basis: '', due: '', note: '' }); }}>{uiText("登记付款计划")}</Button>}
        {canSettle && <Button disabled={busy} data-ai-guide="finance.payables.submit-settlement" data-ai-guide-label={uiText("提交结算")} data-ai-sensitive="false" onClick={() => { captureRevision('settle'); setFailure(''); setResubmitSettlement(null); setSettleOpen(true); }}>{uiText("提交结算")}</Button>}
        {canRequest && <Button disabled={busy} data-ai-guide="finance.payables.request-payment" data-ai-guide-label={uiText("申请票据付款")} data-ai-sensitive="false" onClick={() => startRequest(supplierFilter)}>{uiText("申请票据付款")}</Button>}</div>} />
      <div className="mist-card-body mist-col">
      {shownSummary.length ? <DataTable ariaLabel={uiText("供应商应付汇总")} rows={pagedSummary} minWidth={summaryMinWidth} rowKey={r => r.supplierId + r.currency} footer={summaryPagination.pages > 1 ? <Pagination page={summaryPagination.page} pages={summaryPagination.pages} onChange={summaryPagination.setPage} /> : undefined} columns={[
        { key: 's', header: '供应商', width: 'minmax(160px,1.5fr)', render: r => { const errCount = r.dataErrorCount || 0; const parts: React.ReactNode[] = []; if (r.bills) { parts.push(ui`${r.bills} 张未付清`); if (r.overdue) parts.push(ui`${r.overdue} 张逾期`); } else if (r.heldBills) { parts.push(uiText('无可付应付')); } else if (!errCount) { parts.push(uiText('无未付票据')); } if (r.heldBills) parts.push(ui`${r.heldBills} 张待关联结算（${apMoney(r.held, r.currency)}）`); if (r.aheadOverdue) parts.push(ui`${r.aheadOverdue} 笔付款超 30 天未收票`); return <ObjectCell name={maskSupplier(r.supplier)} meta={<>{errCount > 0 && <Pill tone="bad">{ui`${errCount} 项数据待核对`}</Pill>}{parts.length > 0 && <span>{errCount > 0 ? ' ' : ''}{parts.map((part, idx) => <React.Fragment key={idx}>{idx > 0 ? ' · ' : ''}{part}</React.Fragment>)}</span>}</>} />; } },
        { key: 'open', header: '未付余额', width: '120px', align: 'right', render: r => <span className="mist-col"><span className="mist-note mist-cell-sm-label">{uiText("未付余额")}</span><span className="mist-num">{apMoney(r.open, r.currency)}</span></span> },
        { key: 'paid', header: '已结清', width: '112px', align: 'right', hideOnMobile: true, render: r => <span className="mist-num">{apMoney((clearedBySupplier.get(JSON.stringify([r.supplierId,r.currency]))||0)/100, r.currency)}</span> },
        { key: 'un', header: interfaceLocale() === 'en-US' ? <span title={uiText('未分配付款')}>Unallocated</span> : '未分配付款', width: '112px', align: 'right', hideOnMobile: true, render: r => r.unallocated > 0 ? <span className="mist-num">{apMoney(r.unallocated, r.currency)}</span> : '—' },
        { key: 'pre', header: interfaceLocale() === 'en-US' ? <span title={uiText('预付（待抵扣）')}>Prepaid</span> : '预付（待抵扣）', width: '112px', align: 'right', hideOnMobile: shownSummary.every(x => x.prepaid <= 0), render: r => <span className="mist-col"><span className="mist-note mist-cell-sm-label">{uiText("预付待抵扣")}</span>{r.prepaid > 0 ? <span className="mist-num">{apMoney(r.prepaid, r.currency)}</span> : <span>—</span>}</span> },
        ...(showAheadCol ? [{ key: 'ahead', header: interfaceLocale() === 'en-US' ? <span title={uiText('已付未收票')}>Paid, no inv.</span> : '已付未收票', width: '112px', align: 'right' as const, render: (r: (typeof summary)[number]) => <span className="mist-col"><span className="mist-note mist-cell-sm-label">{uiText("已付未收票")}</span>{r.ahead > 0 ? <span className={'mist-num' + (r.aheadOverdue ? ' mist-tone-bad' : '')}>{apMoney(r.ahead, r.currency)}</span> : <span>—</span>}</span> }] : []),
        ...(showRefundCol ? [{ key: 'refund', header: interfaceLocale() === 'en-US' ? <span title={uiText('待工厂退回')}>Refund due</span> : '待工厂退回', width: '112px', align: 'right' as const, render: (r: (typeof summary)[number]) => <span className="mist-col"><span className="mist-note mist-cell-sm-label">{uiText("待工厂退回")}</span>{r.refundDue > 0 ? <span className="mist-num">{apMoney(r.refundDue, r.currency)}</span> : <span>—</span>}</span> }] : []),
      ]} /> : <span className="mist-note">{uiText(state?.partialPayableBills?.length ? "没有完整可见的供应商票据" : "暂无供应商票据")}</span>}
    </div></Card>
    <div className="mist-col mist-payables-bar" style={{ gap: 10 }}>
      <div className="mist-row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <Segmented<View> value={view} onChange={v => { setView(v); setPage(1); setSelected(''); setDrawer(false); if (route.id) go('payment-vouchers', undefined, { section: payableSection }, { keepScroll: true }); }} options={[
          { value: 'bills', label: <>{uiText('应付票据')} · {tabCounts.openBills}</>, guideKey: 'finance.payables.tab.bills', guideLabel: uiText('应付票据') },
          { value: 'requests', label: <>{uiText('付款申请')} · {tabCounts.activeRequests}</>, guideKey: 'finance.payables.tab.requests', guideLabel: uiText('付款申请') },
          { value: 'settlements', label: tabCounts.returnedSettlements > 0 ? <>{uiText('结算')} · {tabCounts.pendingSettlements} / {ui`退回 ${tabCounts.returnedSettlements}`}</> : <>{uiText('结算')} · {tabCounts.pendingSettlements}</>, guideKey: 'finance.payables.tab.settlements', guideLabel: uiText('结算') },
          { value: 'prepay', label: <>{uiText('付款计划')} · {tabCounts.activePlans}</>, guideKey: 'finance.payables.tab.prepay', guideLabel: uiText('付款计划') },
          { value: 'sources', label: <>{uiText('待登记来源')} · {tabCounts.uninvoicedSources}</>, guideKey: 'finance.payables.tab.sources', guideLabel: uiText('待登记来源') },
          { value: 'payments', label: <>{uiText('供应商付款')} · {tabCounts.payments}</>, guideKey: 'finance.payables.tab.payments', guideLabel: uiText('供应商付款') },
        ]} />
      </div>
      <Toolbar right={view === 'bills' ? <Button className="mist-payables-export" onClick={() => downloadMistCsv(`供应商应付-${today()}.csv`, ['编号', '供应商', '发票号', '发票日期', '币种', '价税合计', '税额', '已结清', '未付', '到期日', '状态', '来源合同'].map(uiText), shownBills.map(b => [b.code, maskSupplier(b.supplier), maskPayableText(b.invoiceNo), b.invoiceDate, b.currency, b.amount, (b.taxMasked || !canReadTaxBase) ? uiText('已隐藏') : b.taxAmount, b.dataError ? '' : billClearedMinor(b)/100, b.dataError ? '' : b.open, b.due, uiText(b.dataError ? '数据待核对' : billStatusMeta(b.status).label), b.lines.map(l => l.purchaseCode + ':' + l.amount).join(' / ')]))}>{uiText("导出当前票据")}</Button> : undefined}>
        {view === 'bills' && <Segmented<'open' | 'overdue' | 'all'> value={filter} onChange={v => { setFilter(v); setPage(1); }} options={[{ value: 'open', label: '未付清' }, { value: 'overdue', label: <>{uiText('已逾期')} · {tabCounts.overdueBills}</> }, { value: 'all', label: '全部' }]} />}
        {view === 'settlements' && <Segmented<'all' | SettlementView['state']> value={settlementFilter} onChange={v => { setSettlementFilter(v); setPage(1); }} options={[{ value: 'all', label: '全部' }, { value: 'pending', label: <>{uiText('待财务复核')} · {tabCounts.pendingSettlements}</> }, { value: 'returned', label: <>{uiText('已退回')} · {tabCounts.returnedSettlements}</> }, { value: 'confirmed', label: '已确认' }]} />}
        <span className="mist-payables-search" data-ai-guide="finance.payables.search" data-ai-guide-label={uiText('搜索应付单据')} data-ai-guide-kind="input"><SearchField value={query} onChange={setQuery} placeholder={uiText('搜索编号、供应商、发票号或合同号')} style={{ width: '100%' }} /></span>
      </Toolbar>
    </div>
    <ListDetail freezeLayout={actionDialogOpen} drawerOpen={drawer && !!(bill || payment || request || plan || settlement)} drawerTitle={bill?.code || payment?.code || request?.code || plan?.code || settlement?.code || '应付详情'} preserveDrawerTitle={!!(bill || payment || request || plan || settlement)} onDrawerClose={() => setDrawer(false)} list={<Card>{list}</Card>} detail={detail} />
    {view === 'bills' && shownPartialPayableBills.length > 0 && <Card><CardHeader title={uiText('部分可见应付票据')}/><div className="mist-card-body mist-col" role="list" aria-label={uiText('部分可见应付票据')}>{shownPartialPayableBills.map(item=><div className="mist-col" role="listitem" key={item.id}><div className="mist-row"><Mono preserve>{item.code}</Mono><span>{maskSupplier(item.supplier)}</span><span className="mist-spacer"/><span>{uiText('另含其他范围业务')}</span></div>{item.lines.map(line=><div className="mist-row" key={line.purchaseId}><Mono preserve>{line.purchaseCode}</Mono><span className="mist-spacer"/><span>{apMoney(line.amount,item.currency)}</span></div>)}</div>)}</div></Card>}

    {invoiceTypeId&&billById.get(invoiceTypeId)&&<SupplierInvoiceTypeDialog key={invoiceTypeId} bill={billById.get(invoiceTypeId)!} onClose={()=>setInvoiceTypeId('')}/>}
    <Dialog open={!!billDraft} onClose={closeBill} width={760} title={uiText("登记供应商票据")}
      footer={<><Button disabled={inFlight || billUploading} onClick={closeBill}>{uiText("取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy || billUploading || !canBill} onClick={submitBill}>{uiText("登记应付")}</Button></>}>
      {billDraft && <div className="mist-col">
        {failure && <div ref={billFailureRef}><Banner tone="bad" title={uiText("还不能登记")}>{renderFailure()}</Banner></div>}
        <fieldset className="mist-form-lock mist-col" disabled={busy}>
        <FormGrid>
          <Field label={uiText("供应商")} required><Select aria-label={uiText("供应商")} disabled={busy} value={billDraft.supplierId} options={[{ value: '', label: '请选择供应商' }, ...suppliers]} onChange={e => setBillDraft({ ...billDraft, supplierId: e.target.value, lines: {}, links: {}, due: '', dueBasis: '' })} /></Field>
          <Field label={uiText('发票类型')}><Select aria-label={uiText('发票类型')} disabled={busy} value={billDraft.invoiceType||''} options={[{value:'',label:'待核对'},...Object.entries(SUPPLIER_INVOICE_TYPES).map(([value,label])=>({value,label}))]} onChange={event=>setBillDraft({...billDraft,invoiceType:event.target.value as SupplierInvoiceType||undefined})}/></Field>
          <Field label={uiText("供应商发票号")} required><TextInput aria-label={uiText("供应商发票号")} disabled={busy} value={billDraft.invoiceNo} onChange={e => setBillDraft({ ...billDraft, invoiceNo: e.target.value })} /></Field>
        </FormGrid>
        <Field label={uiText("这张票对应哪些合同")} required hint={billCurrency ? ui`同一张票只能对应同币种合同（${billCurrency}）` : uiText('勾选合同并写明本票对应金额，不能只挂供应商总额')}>
          <div className="mist-col">{billSources.map(s => { const on = s.purchase.id in billDraft.lines, other = !!billCurrency && s.purchase.currency !== billCurrency; return <div className="mist-row mist-module-actions" key={s.purchase.id} data-bill-source={s.purchase.id}>
            <span data-ai-guide={`payable-bill.pick.${s.purchase.code.replace(/[^a-zA-Z0-9._-]+/g, '-')}`} data-ai-guide-label={ui`选择合同 ${s.purchase.code}`}><Checkbox checked={on} disabled={busy || (other && !on)} onChange={v => { const lines = { ...billDraft.lines }, links = { ...billDraft.links }; if (v) { const d = lineDefault(s.purchase.id, s.ceilingMasked ? 0 : s.uninvoiced, '', Boolean(s.ceilingMasked)); lines[s.purchase.id] = d.amount; if (d.link) links[s.purchase.id] = d.link; } else { delete lines[s.purchase.id]; delete links[s.purchase.id]; } const hasLines = Object.keys(lines).length > 0; const nextCurrency = hasLines ? (sourceByPurchaseId.get(Object.keys(lines)[0])?.purchase.currency || '') : ''; const nextForeign = Boolean(nextCurrency && nextCurrency.toUpperCase() !== 'CNY'); setBillDraft({ ...billDraft, lines, links, taxAmount: nextForeign ? '' : billDraft.taxAmount, due: v ? (billDraft.due || suggestedReceivableDue(s.purchase.terms, billDraft.invoiceDate)) : (hasLines ? billDraft.due : ''), dueBasis: v ? (billDraft.dueBasis || '合同付款条件：' + (s.purchase.terms || '未填写')) : (hasLines ? billDraft.dueBasis : '') }); }} label={<span><Mono>{s.purchase.code}</Mono> · {s.purchase.description} · {fmtQty(s.purchase.quantity, s.purchase.unit)} × {s.priceMasked ? uiText('单价已隐藏') : apUnitPrice(s.purchase.price, s.purchase.currency)} · {uiText('已收货')} {fmtQty(s.purchase.received, s.purchase.unit)}{s.ceilingMasked ? uiText(' · 合同额已隐藏，按票面录入') : <>{uiText(" · 还没收到票 ")}{apMoney(s.uninvoiced, s.purchase.currency)}</>}{s.acceptedUninvoiced !== undefined && s.acceptedUninvoiced < s.uninvoiced && <span className="mist-note">{uiText(" · 已验收可开票 ")}{apMoney(s.acceptedUninvoiced, s.purchase.currency)}</span>}</span>} /></span>
            <span className="mist-spacer" />{on && <TextInput aria-label={ui`${s.purchase.code} 本票金额`} disabled={busy} type="number" min="0.01" step="0.01" style={{ width: 140 }} value={billDraft.lines[s.purchase.id]} onChange={e => setBillDraft({ ...billDraft, lines: { ...billDraft.lines, [s.purchase.id]: e.target.value } })} />}
            {on && state && (() => { const options = invoiceableSettlements(state, s.purchase.id), must = needsLink(s.purchase.id), finalDone = settlementsOf(state, s.purchase.id).some(x => x.state === 'confirmed' && x.final); const choices = [...(must ? (billDraft.links[s.purchase.id] ? [] : [{ value: '', label: '请选择结算' }]) : [{ value: '', label: '不关联结算' }]), ...options.map(o => ({ value: o.settlement.id, label: `${o.settlement.code} · ${uiText('未开票')} ${apMoney(o.left, o.settlement.currency)}${o.settlement.confirmation?.prepaymentApplied ? ` · ${uiText('含预付抵扣')}` : ''}`, preserveLabel: true })), ...(finalDone ? [] : [{ value: HELD, label: '待关联结算' }])]; return options.length || must || s.accepted !== undefined ? <Select aria-label={ui`${s.purchase.code} 关联结算`} disabled={busy} value={billDraft.links[s.purchase.id] || ''} options={choices} onChange={e => { const o = options.find(x => x.settlement.id === e.target.value); setBillDraft({ ...billDraft, links: { ...billDraft.links, [s.purchase.id]: e.target.value }, lines: o ? { ...billDraft.lines, [s.purchase.id]: String(s.ceilingMasked ? o.left : Math.min(s.uninvoiced, o.left)) } : billDraft.lines }); }} /> : null; })()}
          </div>; })}
          {billDraft.supplierId && !billSources.length && <span className="mist-note">{uiText("这家供应商没有还能登记票据的已批准合同。")}</span>}
          {!billDraft.supplierId && <span className="mist-note">{uiText("先选择供应商。")}</span>}</div>
        </Field>
        <FormGrid cols={3}>
          <Field label={uiText("价税合计")}><TextInput aria-label={uiText("价税合计")} readOnly value={billTotal === null ? uiText('存在无效金额，请核对') : picked.length ? apMoney(billTotal / 100, billCurrency) : '—'} /></Field>
          <Field label={uiText("税额")}><TextInput aria-label={uiText("税额")} disabled={busy || billIsForeignCurrency} type="number" min="0" step="0.01" value={shownTax} onChange={e => setBillDraft({ ...billDraft, taxAmount: e.target.value })} />{taxGap && <span className="mist-note mist-tone-warn">{ui`按 ${billDraft.taxRate} 应约为 ${apMoney(suggestedTax! / 100, billCurrency)}，请核对票面`}</span>}</Field>
          <Field label={uiText("税率")}><OptionInput ariaLabel="税率" disabled={busy || billIsForeignCurrency} options={VAT_RATES} value={billIsForeignCurrency ? '' : billDraft.taxRate} onChange={taxRate => setBillDraft({ ...billDraft, taxRate })} /></Field>
          <Field label={uiText("发票日期")} required><TextInput aria-label={uiText("发票日期")} disabled={busy} type="date" max={day} value={billDraft.invoiceDate} onChange={e => setBillDraft({ ...billDraft, invoiceDate: e.target.value })} /></Field>
          <Field label={uiText("到期日")} required><TextInput aria-label={uiText("到期日")} disabled={busy} type="date" value={billDraft.due} onChange={e => setBillDraft({ ...billDraft, due: e.target.value })} /></Field>
        </FormGrid>
        <Field label={uiText("到期日依据")} required><TextInput aria-label={uiText("到期日依据")} disabled={busy} value={billDraft.dueBasis} onChange={e => setBillDraft({ ...billDraft, dueBasis: e.target.value })} /></Field>
        <Field label={uiText("备注")}><TextArea aria-label={uiText("备注")} disabled={busy} rows={2} value={billDraft.note} onChange={e => setBillDraft({ ...billDraft, note: e.target.value })} /></Field>
        <Field label={uiText("发票附件")}><DraftFiles ids={billDraft.fileIds || []} onChange={fileIds => setBillDraft({ ...billDraft, fileIds })} onBusyChange={setBillUploading} onFilesUploaded={count => noteDialogUpload('bill', count)} disabled={busy} hint={uiText("上传供应商发票扫描件或电子发票")} /></Field>
        </fieldset>
      </div>}
    </Dialog>

    <Dialog open={!!payDraft} onClose={closePay} width={760}
      title={uiText(payDraft?.mode === 'allocate' ? '分配付款到应付' : payDraft?.mode === 'pay' ? '按已批准申请登记实付' : '申请票据付款')}
      description={existing ? ui`${existing.code} · 还有 ${apMoney(existing.unallocated, existing.currency)} 未分配` : payRequest ? `${payRequest.code} · ${maskSupplier(payRequest.supplier)}` : undefined}
      preserveDescription={Boolean(existing || payRequest)}
      footer={<><Button disabled={inFlight || payUploading} onClick={closePay}>{uiText("取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy || payUploading || !(existing ? canAllocate : payRequest ? canPay && !!payRequest.payee : canRequest && !!state && !!payDraft?.supplierId && !relationHoldReason(state, { supplierId: payDraft.supplierId }, !canReadSuppliers) && !!supplierPayee(state, payDraft.supplierId, payDraft.currency))} onClick={submitPay}>{uiText(existing ? '确认分配' : payRequest ? '登记实付' : '提交审批')}</Button></>}>
      {payDraft && <div className="mist-col">
        {failure && <Banner tone="bad" title={uiText("还不能保存")}>{renderFailure()}</Banner>}
        {payRequest && state && (() => {
          // 按申请冻结的收款账户付款；申请后账户被变更时服务端拒绝，这里先提示。
          const current = supplierPayee(state, payRequest.supplierId, payRequest.currency), frozen = payRequest.payee;
          if (!frozen) return <Banner tone="bad" title={uiText('审批时未冻结收款账户')}>{uiText('请申请人撤回后按供应商现有账户重新提交审批。')}</Banner>;
          if (current?.accountId !== frozen.accountId) return <Banner tone="bad" title={uiText('收款账户在申请后已变更')}>{uiText('请撤回申请，按新账户重新提交审批。')}</Banner>;
          return <Facts items={[{ label: '收款账户', value: (!canReadSuppliers || !canReadSupplierBank) ? uiText('已隐藏') : payeeText(frozen, businessNow().toISOString()) }]} />;
        })()}
        {payDraft.mode === 'request' && <fieldset className="mist-form-lock" disabled={busy}><FormGrid>
          <Field label={uiText("收款供应商")} required><Select aria-label={uiText("收款供应商")} disabled={busy} value={payDraft.supplierId} options={[{ value: '', label: '请选择供应商' }, ...suppliers]} onChange={e => { const supplierId = e.target.value; setPayDraft({ ...payDraft, supplierId, currency: defaultPayCurrency(supplierId, payDraft.currency), allocations: {}, planId: undefined }); }} /></Field>
          <Field label={uiText("币种")} required><Select aria-label={uiText("币种")} disabled={busy} value={payDraft.currency} options={payCurrencies} onChange={e => setPayDraft({ ...payDraft, currency: e.target.value, allocations: {}, planId: undefined })} /></Field>
        </FormGrid></fieldset>}
        {payDraft.mode === 'request' && state && payDraft.supplierId && <RequestPayee state={state} supplierId={payDraft.supplierId} currency={payDraft.currency} canReadSuppliers={canReadSuppliers} canReadSupplierBank={canReadSupplierBank} onOpenSupplier={canReadSuppliers && session.canAccessView(AppView.Suppliers) ? () => payUnsaved.guard(() => { clearRevision('pay'); setPayDraft(null); setPayInitialSnapshot(null); go('suppliers', payDraft.supplierId); }) : undefined} />}
        <fieldset className="mist-form-lock mist-col" disabled={busy}>
        {payDraft.mode === 'request' && (() => { const pickedBills = payBills.filter(b => (payDraft.allocations[b.id] || '').trim()), schedule = pickedBills.length ? plans.filter(x => x.state === 'active' && x.stage !== 'prepayment' && x.supplierId === payDraft.supplierId && x.currency === payDraft.currency && x.available > 0 && pickedBills.every(b => b.lines.length > 0 && b.lines.every(l => l.purchaseId === x.purchaseId))) : []; return schedule.length ? <Field label={uiText("对应付款计划")} hint={uiText("合同约定了进度款 / 尾款时选择，便于跟踪计划已申请和已付")}><Select aria-label={uiText("对应付款计划")} disabled={busy} value={payDraft.planId || ''} options={[{ value: '', label: '不对应计划' }, ...schedule.map(x => ({ value: x.id, label: `${x.code} · ${uiText(paymentPlanStageLabel(x.stage))} · ${x.purchaseCode} · ${uiText('可申请')} ${apMoney(x.available, x.currency)}`, preserveLabel: true }))]} onChange={e => setPayDraft({ ...payDraft, planId: e.target.value || undefined })} /></Field> : null; })()}
        {payRequest && <FormGrid cols={3}>
          <Field label={uiText("付款金额")}><TextInput aria-label={uiText("付款金额")} readOnly value={apMoney(payRequest.amount, payRequest.currency)} /></Field>
          <Field label={uiText("付款日期")} required><TextInput aria-label={uiText("付款日期")} disabled={busy} type="date" max={day} min={fmtDay(payRequest.decision?.at)} value={payDraft.date} onChange={e => { const nextDate = e.target.value; const nextAccountId = payDraft.accountId && payingAccounts(state, payRequest.currency, nextDate).some(a => a.id === payDraft.accountId) ? payDraft.accountId : ''; setPayDraft({ ...payDraft, date: nextDate, accountId: nextAccountId }); }} /></Field>
          <Field label={uiText("银行流水号 / 参考号")} required><TextInput aria-label={uiText("银行流水号")} disabled={busy} value={payDraft.reference} onChange={e => setPayDraft({ ...payDraft, reference: e.target.value })} /></Field>
        </FormGrid>}
        {payRequest && <PayingAccountField state={state} currency={payRequest.currency} date={payDraft.date} value={payDraft.accountId || ''} onChange={accountId => setPayDraft({ ...payDraft, accountId })} />}
        {(payDraft.mode !== 'pay' || payRequest?.purpose === 'bill') && <Field label={uiText(payDraft.mode === 'request' ? '申请付款的票据' : '分配到票据')} hint={allocTotal === null ? uiText('存在无效金额，请核对') : payDraft.mode === 'request' ? ui`本次申请合计 ${apMoney(allocTotal / 100, payDraft.currency)}` : ui`已分配 ${apMoney(allocTotal / 100, payDraft.currency)} · 未分配 ${apMoney(Math.max(0, payable - allocTotal) / 100, payDraft.currency)}`}>
          {payDraft.mode !== 'request' && !canAllocate && <span className="mist-note">{uiText("当前账号没有核销分配权限，不能分配到票据。")}</span>}
          <div className="mist-col">{payBills.map(b => {
            const otherAllocMinor = allocRows.filter(r => r.billId !== b.id).reduce((n, r) => n + (Number.isFinite(r.amount) ? Math.max(0, r.amount) : 0), 0);
            const fillMinor = payDraft.mode === 'request' ? availableMinor(b) : Math.min(Math.round(b.open * 100), Math.max(0, payable - otherAllocMinor));
            return <div className="mist-row mist-module-actions" key={b.id} data-pay-bill={b.id}><Mono>{b.code}</Mono><span className="mist-note">{uiText("发票 ")}{b.invoiceNo}{uiText(" · 到期 ")}{b.due}{b.overdue ? <>{interfaceLocale() === 'en-US' ? ' ' : ''}{uiText('（逾期）')}</> : null}{uiText(" · 未付 ")}{apMoney(b.open, b.currency)}{payDraft.mode === 'request' && availableMinor(b) < Math.round(b.open * 100) ? ui` · 可申请 ${apMoney(availableMinor(b) / 100, b.currency)}` : ''}</span><span className="mist-spacer" />
              {payDraft.mode !== 'pay' && <Button size="sm" variant="quiet" aria-label={ui`${b.code} 全额`} disabled={busy || fillMinor <= 0 || (payDraft.mode === 'allocate' && !canAllocate)} onClick={() => setPayDraft({ ...payDraft, allocations: { ...payDraft.allocations, [b.id]: String(fillMinor / 100) } })}>{uiText("全额")}</Button>}
              <TextInput aria-label={payDraft.mode === 'request' ? ui`${b.code} 申请金额` : ui`${b.code} 分配金额`} type="number" min="0.01" step="0.01" readOnly={payDraft.mode === 'pay'} disabled={busy || (payDraft.mode === 'allocate' && !canAllocate)} style={{ width: 140 }} value={payDraft.allocations[b.id] || ''} onChange={e => setPayDraft({ ...payDraft, allocations: { ...payDraft.allocations, [b.id]: e.target.value } })} /></div>;
          })}
          {!payBills.length && <span className="mist-note">{uiText(payDraft.supplierId ? '这家供应商没有该币种可申请的未付票据。' : '先选择供应商。')}</span>}</div>
        </Field>}
        {payRequest?.purpose === 'settlement' && <Banner title={uiText("按结算先付（发票未到）")}>{payRequest.settlementCode} · {payRequest.purchaseCode}{uiText(" · 登记后记为已付未收票，不分配到票据；票到后按结算登记，自动抵到票据。")}</Banner>}
        {payRequest?.purpose === 'prepayment' && <Banner title={uiText("合同预付款")}>{payRequest.purchaseCode}{uiText(" · 登记后挂在合同上，等结算确认后抵扣，不分配到票据。")}</Banner>}
        <Field label={uiText(payDraft.mode === 'request' ? '付款依据' : '备注')} required={payDraft.mode === 'request'}><TextArea aria-label={uiText(payDraft.mode === 'request' ? '付款依据' : '付款备注')} disabled={busy} rows={2} value={payDraft.note} onChange={e => setPayDraft({ ...payDraft, note: e.target.value })} /></Field>
        {payDraft.mode !== 'allocate' && <Field label={uiText(payDraft.mode === 'request' ? '申请附件' : '付款凭证')}><DraftFiles ids={payDraft.fileIds || []} onChange={fileIds => setPayDraft({ ...payDraft, fileIds })} onBusyChange={setPayUploading} onFilesUploaded={count => noteDialogUpload('pay', count)} disabled={busy} hint={uiText(payDraft.mode === 'request' ? '上传对账单、催款函等付款依据' : '上传银行回单')} /></Field>}
        </fieldset>
      </div>}
    </Dialog>

    <Dialog open={!!planDraft} onClose={() => { if (!inFlight) planUnsaved.guard(() => { clearRevision('plan'); setPlanDraft(null); }); }} width={680} title={uiText("登记付款计划")}
      footer={<><Button disabled={inFlight} onClick={() => planUnsaved.guard(() => { clearRevision('plan'); setPlanDraft(null); })}>{uiText("取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy || !canBill} onClick={submitPlan}>{uiText("登记计划")}</Button></>}>
      {planDraft && <div className="mist-col">
        {failure && <Banner tone="bad" title={uiText("还不能登记")}>{renderFailure()}</Banner>}
        <fieldset className="mist-form-lock mist-col" disabled={busy}>
        <Field label={uiText("来源合同")} required><Select aria-label={uiText("来源合同")} disabled={busy} value={planDraft.purchaseId} options={[{ value: '', label: '请选择已批准合同' }, ...approvedPurchases.filter(p => isPurchaseGroupWritable(p.id)).map(p => { let amountSuffix = '—'; if (p.priceMasked) { amountSuffix = uiText('金额已隐藏'); } else { try { amountSuffix = apMoney(purchaseContractMinor(p) / 100, p.currency); } catch { amountSuffix = '—'; } } return { value: p.id, label: `${p.code} · ${maskSupplier(p.supplier)} · ${amountSuffix}`, preserveLabel: true }; })]} onChange={e => { const po = approvedPurchases.find(p => p.id === e.target.value); setPlanDraft({ ...planDraft, purchaseId: e.target.value, basis: po ? '合同付款条件：' + (po.terms || '未填写') : '', amount: po && (planDraft.stage || 'prepayment') === 'prepayment' ? termsPrepayment(po) : '', due: '' }); }} /></Field>
        <FormGrid>
          <Field label={uiText("计划类型")} required><Select aria-label={uiText("计划类型")} disabled={busy} value={planDraft.stage} options={(['prepayment', 'progress', 'final'] as const).map(v => ({ value: v, label: paymentPlanStageLabel(v) }))} onChange={e => { const nextStage = e.target.value as PaymentPlanStage; const po = approvedPurchases.find(p => p.id === planDraft.purchaseId); const prevPrepay = po ? termsPrepayment(po) : ''; const nextAmount = nextStage === 'prepayment' ? (planDraft.amount || prevPrepay) : (planDraft.stage === 'prepayment' && planDraft.amount === prevPrepay ? '' : planDraft.amount); setPlanDraft({ ...planDraft, stage: nextStage, amount: nextAmount }); }} /></Field>
          <Field label={ui`${uiText(paymentPlanStageLabel(planDraft.stage))}金额`} required><TextInput aria-label={uiText("计划金额")} disabled={busy} type="number" min="0.01" step="0.01" value={planDraft.amount} onChange={e => setPlanDraft({ ...planDraft, amount: e.target.value })} /></Field>
          <Field label={uiText("计划付款日")}><TextInput aria-label={uiText("计划付款日")} disabled={busy} type="date" value={planDraft.due} onChange={e => setPlanDraft({ ...planDraft, due: e.target.value })} /></Field>
        </FormGrid>
        <Field label={uiText("付款触发条件")} required><OptionInput ariaLabel="付款触发条件" disabled={busy} options={SUPPLIER_PAYMENT_TRIGGERS} value={planDraft.trigger} onChange={trigger => setPlanDraft({ ...planDraft, trigger })} /></Field>
        <Field label={uiText("合同条款依据")} required><TextInput aria-label={uiText("合同条款依据")} disabled={busy} value={planDraft.basis} onChange={e => setPlanDraft({ ...planDraft, basis: e.target.value })} /></Field>
        <Field label={uiText("备注")}><TextArea aria-label={uiText("计划备注")} disabled={busy} rows={2} value={planDraft.note} onChange={e => setPlanDraft({ ...planDraft, note: e.target.value })} /></Field>
        </fieldset>
      </div>}
    </Dialog>

    <Dialog open={!!preDraft} onClose={() => { if (!inFlight && !preUploading) preUnsaved.guard(() => { clearRevision('pre'); setPreUploading(false); setPreDraft(null); setPreInitialSnapshot(null); }); }} width={600} title={uiText("申请预付款")} description={prePlan ? ui`${prePlan.code} · ${prePlan.purchaseCode} · ${maskSupplier(prePlan.supplier)} · 剩余可申请 ${apMoney(prePlan.available, prePlan.currency)}` : ''} preserveDescription={Boolean(prePlan)}
      footer={<><Button disabled={inFlight || preUploading} onClick={() => { if (!inFlight && !preUploading) preUnsaved.guard(() => { clearRevision('pre'); setPreUploading(false); setPreDraft(null); setPreInitialSnapshot(null); }); }}>{uiText("取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy || preUploading || !canRequest || !state || !prePlan || !!relationHoldReason(state, { supplierId: prePlan.supplierId }, !canReadSuppliers) || !supplierPayee(state, prePlan.supplierId, prePlan.currency)} onClick={submitPre}>{uiText("提交审批")}</Button></>}>
      {preDraft && prePlan && <div className="mist-col">
        {failure && <Banner tone="bad" title={uiText("还不能提交")}>{renderFailure()}</Banner>}
        <Facts items={[{ label: '付款触发条件', value: prePlan.trigger }, { label: '合同条款依据', value: prePlan.basis }]} />
        {state && <RequestPayee state={state} supplierId={prePlan.supplierId} currency={prePlan.currency} canReadSuppliers={canReadSuppliers} canReadSupplierBank={canReadSupplierBank} onOpenSupplier={canReadSuppliers && session.canAccessView(AppView.Suppliers) ? () => preUnsaved.guard(() => { clearRevision('pre'); setPreUploading(false); setPreDraft(null); setPreInitialSnapshot(null); go('suppliers', prePlan.supplierId); }) : undefined} />}
        <fieldset className="mist-form-lock mist-col" disabled={busy}>
        <Field label={uiText("申请金额")} required><TextInput aria-label={uiText("申请金额")} disabled={busy} type="number" min="0.01" step="0.01" value={preDraft.amount} onChange={e => setPreDraft({ ...preDraft, amount: e.target.value })} /></Field>
        <Field label={uiText("付款依据")} required><TextArea aria-label={uiText("付款依据")} disabled={busy} rows={3} value={preDraft.reason} onChange={e => setPreDraft({ ...preDraft, reason: e.target.value })} /></Field>
        <Field label={uiText("申请附件")}><DraftFiles ids={preDraft.fileIds || []} onChange={fileIds => setPreDraft({ ...preDraft, fileIds })} onBusyChange={setPreUploading} onFilesUploaded={count => noteDialogUpload('pre', count)} disabled={busy} hint={uiText("上传回签合同等付款依据")} /></Field>
        </fieldset>
      </div>}
    </Dialog>

    <SettlementSubmitDialog open={settleOpen} state={state} initialPurchaseId={settlementPurchaseId} initialSettlement={resubmitSettlement} busy={busy} inFlight={inFlight} canSettle={canSettle} canReadSuppliers={canReadSuppliers} isPurchaseWritable={isPurchaseGroupWritable} failure={settleOpen ? failure : ''} failureIsServer={failureIsServer} onClose={() => { clearRevision('settle'); setSettleOpen(false); setResubmitSettlement(null); setFailure(''); if (settlementPurchaseId) go('payment-vouchers', undefined, { section: 'payables' }); }} execute={(command, done) => void execute(command, done, undefined, undefined, 'settle')} onDone={id => { clearRevision('settle'); setSettleOpen(false); setResubmitSettlement(null); setView('settlements'); open(id); toast('结算已提交，等待财务复核'); }} />
    <SettlementConfirmDialog settlement={confirmId ? settlementById.get(confirmId) : undefined} busy={busy} inFlight={inFlight} canConfirm={Boolean(canConfirm && confirmId && isPurchaseGroupWritable(settlementById.get(confirmId)?.purchaseId))} failure={confirmId ? failure : ''} failureIsServer={failureIsServer} onClose={() => { clearRevision('confirm'); setConfirmId(''); setFailure(''); }} execute={(command, done, signature) => void execute(command, done, signature, undefined, 'confirm')} onDone={() => { clearRevision('confirm'); setConfirmId(''); toast('结算已确认'); }} onFilesUploaded={count => noteDialogUpload('confirm', count)} />
    {linkId && state && billById.get(linkId) && <BillLinkDialog bill={billById.get(linkId)!} state={state} busy={busy} inFlight={inFlight} allowed={canBill && isBillWritable(billById.get(linkId))} failure={failure} failureIsServer={failureIsServer} onClose={() => { clearRevision('link'); setLinkId(''); setFailure(''); }} execute={(command, done) => void execute(command, done, undefined, undefined, 'link')} onDone={() => { clearRevision('link'); setLinkId(''); toast('已关联结算'); }} />}
    {deductId && state && billById.get(deductId) && <DeductionDialog bill={billById.get(deductId)!} state={state} busy={busy} inFlight={inFlight} allowed={canAllocate && isBillWritable(billById.get(deductId))} canReadSuppliers={canReadSuppliers} failure={failure} failureIsServer={failureIsServer} onClose={() => { clearRevision('deduct'); setDeductId(''); setFailure(''); }} execute={(command, done) => void execute(command, done, undefined, undefined, 'deduct')} onDone={() => { clearRevision('deduct'); setDeductId(''); toast('索赔扣款已登记'); }} />}
    {moveDraft && state && <PrepaymentMoveDialog kind={moveDraft.kind} purchaseId={moveDraft.purchaseId} state={state} busy={busy} inFlight={inFlight} allowed={(moveDraft.kind === 'refund' ? canPay && canConfirm : canConfirm) && isPurchaseGroupWritable(moveDraft.purchaseId)} canReadSuppliers={canReadSuppliers} isPurchaseWritable={isPurchaseGroupWritable} failure={failure} failureIsServer={failureIsServer} onClose={() => { clearRevision('move'); setMoveDraft(null); setFailure(''); }} execute={(command, done) => void execute(command, done, undefined, undefined, 'move')} onDone={() => { clearRevision('move'); const k = moveDraft.kind; setMoveDraft(null); toast(k === 'refund' ? '剩余预付退款已登记' : '剩余预付已转抵'); }} />}
    {advanceId && state && settlementById.get(advanceId) && <AdvanceRequestDialog settlement={settlementById.get(advanceId)!} state={state} busy={busy} inFlight={inFlight} allowed={Boolean(canRequest && isPurchaseGroupWritable(settlementById.get(advanceId)?.purchaseId))} canReadSuppliers={canReadSuppliers} failure={failure} failureIsServer={failureIsServer} onClose={() => { clearRevision('advance'); setAdvanceId(''); setFailure(''); }} execute={(command, done) => void execute(command, done, undefined, undefined, 'advance')} onDone={r => { clearRevision('advance'); setAdvanceId(''); setView('requests'); open(String(r.id)); toast('不等票付款申请已提交，等待主管审批'); }} />}
    {backfillId && state && planById.get(backfillId) && <BackfillDialog plan={planById.get(backfillId)!} state={state} busy={busy} inFlight={inFlight} allowed={Boolean(backfillAllowed && isPurchaseGroupWritable(planById.get(backfillId)?.purchaseId))} isBillWritable={b => isBillWritable(billById.get(b.id) ?? (b as unknown as PayableBillView))} failure={failure} failureIsServer={failureIsServer} onClose={() => { clearRevision('backfill'); setBackfillId(''); setFailure(''); }} execute={(command, done) => void execute(command, done, undefined, undefined, 'backfill')} onDone={r => { clearRevision('backfill'); setBackfillId(''); setView('payments'); open(String(r.id)); toast('历史付款已补登'); }} />}
    {planLinkId && state && paymentById.get(planLinkId) && <PlanLinkDialog payment={paymentById.get(planLinkId)!} state={state} busy={busy} inFlight={inFlight} allowed={Boolean(canBill && isPaymentWritable(paymentById.get(planLinkId)))} canReadSuppliers={canReadSuppliers} isPurchaseWritable={isPurchaseGroupWritable} failure={failure} failureIsServer={failureIsServer} onClose={() => { clearRevision('planLink'); setPlanLinkId(''); setFailure(''); }} execute={(command, done) => void execute(command, done, undefined, undefined, 'planLink')} onDone={() => { clearRevision('planLink'); setPlanLinkId(''); toast('旧付款已对应到付款计划'); }} />}
    <Dialog open={!!unlinkPlanId} onClose={() => { if (!inFlight) { clearRevision('unlinkPlan'); setUnlinkPlanId(''); setFailure(''); } }} title={uiText('取消计划对应')} description={uiText('付款与计划解除后，计划重新显示为待付。')} footer={<><Button disabled={inFlight} onClick={() => { clearRevision('unlinkPlan'); setUnlinkPlanId(''); setFailure(''); }}>{uiText('取消')}</Button><Button variant="primary" loading={inFlight} disabled={busy || !canBill || (Boolean(unlinkPlanId) && !isPaymentWritable(paymentById.get(unlinkPlanId)))} onClick={() => { const id = unlinkPlanId; void execute({ type: 'payable.payment.plan', payload: { supplierPaymentId: id, planId: null } }, () => { clearRevision('unlinkPlan'); setUnlinkPlanId(''); toast('已取消与付款计划的对应'); }, undefined, undefined, 'unlinkPlan'); }}>{uiText('确认取消')}</Button></>}>
      {failure && <Banner tone="bad" title={uiText('未能完成')}>{renderFailure()}</Banner>}
    </Dialog>
    <Dialog open={!!reasonDraft} onClose={() => { if (!inFlight) reasonUnsaved.guard(() => { clearRevision('reason'); setReasonDraft(null); }); }} title={uiText(reasonDraft ? REASON[reasonDraft.kind].title : '')} tone="bad" description={uiText(reasonDraft ? REASON[reasonDraft.kind].description : '')}
      footer={<><Button disabled={inFlight} onClick={() => reasonUnsaved.guard(() => { clearRevision('reason'); setReasonDraft(null); })}>{uiText("取消")}</Button><Button variant="danger" loading={inFlight} disabled={busy || !reasonDraft || !reasonAllowed(reasonDraft.kind, reasonDraft.id) || !reasonDraft.reason.trim()} onClick={submitReason}>{uiText(reasonDraft ? REASON[reasonDraft.kind].action : '')}</Button></>}>
      {reasonDraft && <div className="mist-col">{failure && <Banner tone="bad" title={uiText("未能完成")}>{renderFailure()}</Banner>}<fieldset className="mist-form-lock" disabled={busy}><Field label={uiText(REASON[reasonDraft.kind].label)} required><TextArea aria-label={uiText(REASON[reasonDraft.kind].label)} disabled={busy} rows={3} value={reasonDraft.reason} onChange={e => setReasonDraft({ ...reasonDraft, reason: e.target.value })} /></Field></fieldset></div>}
    </Dialog>
    {billUnsaved.dialog}
    {payUnsaved.dialog}
    {disposalUnsaved.dialog}
    {planUnsaved.dialog}
    {preUnsaved.dialog}
    {reasonUnsaved.dialog}
  </div></PayableDialogRecovery>;
}

/** 提交申请时冻结的收款账户：申请人提交前核对；未登记不能提交，由财务先在供应商档案登记并核实。 */
function RequestPayee({ state, supplierId, currency, canReadSuppliers = true, canReadSupplierBank = true, onOpenSupplier }: { state: MistState; supplierId: string; currency: string; canReadSuppliers?: boolean; canReadSupplierBank?: boolean; onOpenSupplier?: () => void }) {
  const held = relationHoldReason(state, { supplierId }, !canReadSuppliers);
  const payee = supplierPayee(state, supplierId, currency);
  return <div className="mist-col">
    {held && <Banner tone="bad" title={uiText('供应商往来已冻结')}>{held}</Banner>}
    {payee ? <Facts items={[{ label: '收款账户', value: (!canReadSuppliers || !canReadSupplierBank) ? uiText('已隐藏') : payeeText(payee, businessNow().toISOString()) }]} />
      : <Banner tone="bad" title={ui`供应商未登记 ${currency} 收款账户`} actions={onOpenSupplier ? <Button size="sm" onClick={onOpenSupplier}>{uiText('打开供应商档案')}</Button> : undefined}>{uiText('由财务在供应商档案登记并核实后再申请付款。')}</Banner>}
  </div>;
}
