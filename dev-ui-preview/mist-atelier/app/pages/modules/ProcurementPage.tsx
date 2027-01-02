import { addToMap } from '../../../../../server/src/shared/numericMap';
import { isCalendarDay, parseStrictBusinessInstant } from '../../../../../server/src/shared/mistBusinessClock';
import { businessInputInstant } from '../../runtime/businessClock';
import { MaterialDeliveryPanel } from '../MaterialDeliveryPanel';
import {isDomesticSupplier, procurementCurrencyProblem} from '../../../../../server/src/shared/mistProcurementCurrency';
export {isDomesticSupplier} from '../../../../../server/src/shared/mistProcurementCurrency';
import { assertGarmentProcurement, garmentFinishedPurchaseProblem, garmentDeliveryQuantityProblem, deliveryContractId, hasMaterialAtFactory, materialDeliveryRequired, materialDeliveryTargets, materialDeliveryRows } from '../../../../../server/src/shared/mistInternalFabric';
import { purchaseName } from '../businessNames';
import { fabricStageBalance, fabricStageLinks, fabricStageTermsText, type FabricStageBalance } from '../../../../../server/src/shared/mistFabricStage';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
/** 采购管理：面料 / 成衣业务组下分“采购订单”“委外加工单”两个入口；阶段流水线 + 单据详情轨迹，所有对外动作都登记真实依据。 */
import React from 'react';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { ArrowRight, BadgeCheck, CalendarClock, CheckCircle2, Download, Factory, FileSignature, Layers, PackageCheck, Pencil, Plus, SearchX, Send, ShoppingCart, Trash2, Truck, Undo2, Wallet, Workflow } from 'lucide-react';
import { Banner, Button, Card, Checklist, DataTable, Dropdown, EmptyState, Facts, MistPage, Mono, PageHeader, Pagination, Pill, Pipeline, SearchField, Segmented, Tabs, TextLink, Timeline, Toolbar, useToast, type Column, type Tone } from '../../../../../components/mist';
import type { MistCommand, MistOrderLine, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { MistCommandError, mistMoneyMinor, purchaseLineAmountMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { breakdownSummary, type OrderLineBreakdown } from '../../../../../server/src/shared/mistOrderBreakdown';
import { orderLineSampleGateSummary } from '../../../../../server/src/shared/mistOrderSampleGate';
import type { FulfillmentPurchase, FulfillmentReceipt, FulfillmentReceiptReturn } from '../../../../../server/src/shared/mistFulfillment';
import { fulfillmentPositions, fulfillmentProductionFact, fulfillmentProductionQcPassed, fulfillmentSourceLabel, purchaseAmendmentText, purchaseDeleteBlocker, purchaseGroupMembers, receiptRejectionBlocker, receiptReversalBlocker, receiptReturnedQuantity } from '../../../../../server/src/shared/mistFulfillment';
import { prepaymentTransferTargets, purchaseContractMinor, purchasePayableReadback, purchasePrepaymentReadback, SETTLEMENT_SCOPES, supplierSettlements, type PayablesCommand } from '../../../../../server/src/shared/mistPayables';
import { supplierBusinessDay, productionSupplierUnavailableReason } from '../../../../../server/src/shared/mistSupplierStatus';
import { useMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistReviews } from '../../runtime/reviews';
import { useMistSession } from '../../runtime/auth';
import { preferredDomain, rememberPreferredDomain } from '../../runtime/domainPreference';
import { useNav } from '../../nav';
import { ModuleEditorDialog, ModuleEditorPage, moduleFileIds, moduleSignature, signatureField, type ModuleEditorSpec, type ModuleValues } from './ModuleWorkbench';
import { useRecordAttachment, type RecordAttachmentRun, choiceField, deliveryTargetPayload, emptyOption, Events, exportRecords, field, localNow, number, parseRolls, parseSource, RecordFiles, SourceLink, sourceOptions, status, text, today, useEditor } from './fulfillmentKit';
import { useRouteDraft } from './useRouteDraft';
import { ActionBar, DetailBlock, DetailBody, ListDetail, ListDetailPage, PreviewSummary, RecordDisclosure, shortWhen, useListDetailRoute } from './pageKit';
import { RfqLedger, rfqLedgerExport, rfqLedgerRows } from './SourcingRequests';
import { purchaseTransferBlocker, readRfqs } from '../../../../../server/src/shared/mistSourcing';
import { parsePurchaseContent, purchaseChoices, purchaseContent, sourceOrderBlocker } from './purchaseContent';
import { CURRENCIES, SUPPLIER_PAYMENT_TERMS, UNITS, localizedUnitOptions } from '../../runtime/tradeOptions';
import { businessWhen } from './pageKit';
import { LinkedEmailsBlock } from './LinkedEmailsBlock';
import { usePageFailure } from '../../runtime/errorPresentation';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../../server/src/shared/mistRelationHold';
import { View as AppView } from '../../../../../types';
import { BatchPurchaseEditor } from './BatchPurchaseEditor';
import { InlineReviewBar, matchingPendingReviews } from '../InlineReviewBar';
import { SettlementSubmitDialog } from '../FinanceSettlements';
import { PayableDialogRecovery } from '../PayableDialog';
import { isDomesticOrder } from '../../../../../server/src/shared/mistDomesticTrade';
import { isDirectFabricLine, isDirectFabricPurchase, isDirectIqcTaskPassed, isSupersededIncomingTask } from '../orderLineTrack';
import { useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

type ProcurementEditorSpec = ModuleEditorSpec & { approvalFor?: string };
const AMENDMENT_STATE = { pending: '待审批', approved: '已生效', rejected: '已退回', withdrawn: '已撤回' } as const;
type Domain = FulfillmentPurchase['domain'];
type Entry = 'purchase' | 'processing';
type Stage = 'draft' | 'pending' | 'supplier' | 'fulfilling' | 'done' | 'cancelled';
type StageFilter = 'all' | Stage;
type FlagFilter = 'all' | 'overdue' | 'variance' | 'returned';
const EMPTY_PREPAY_READBACK: ReturnType<typeof purchasePrepaymentReadback> = {
  plans: [], schedule: [], planned: 0, paid: 0, transferredIn: 0, applied: 0, refunded: 0, transferredOut: 0, available: 0, residualAfterFinal: 0,
  moves: [], cancelled: undefined, refundDue: 0,
};
const safePurchasePrepaymentReadback = (state: MistState, purchaseId: string): { data: ReturnType<typeof purchasePrepaymentReadback>; error: boolean } => {
  try { return { data: purchasePrepaymentReadback(state, purchaseId), error: false }; }
  catch { return { data: EMPTY_PREPAY_READBACK, error: true }; }
};
const safePurchasePayableReadback = (state: MistState, purchaseId: string, day: string): { data: ReturnType<typeof purchasePayableReadback>; error: boolean } => {
  try { return { data: purchasePayableReadback(state, purchaseId, day), error: false }; }
  catch { return { data: [], error: true }; }
};
const purchaseClosureSource = (state:MistState,p:FulfillmentPurchase,day:string) => {
  const prepay = safePurchasePrepaymentReadback(state, p.id);
  const payable = safePurchasePayableReadback(state, p.id, day);
  return stableJson({
    purchase:p,prepayment:prepay.data,prepaymentError:prepay.error,payable:payable.data,payableError:payable.error,
    transferBlocker:purchaseTransferBlocker(state,p),hasProduction:state.productions.some(j=>j.sourcePurchaseId===p.id&&!j.closed),
  });
};

const ENTRY_LABEL: Record<Entry, string> = { purchase: '采购订单', processing: '委外加工单' };
const STAGE_LABEL: Record<Stage, string> = { draft: '草稿', pending: '待审批', supplier: '待供应商确认', fulfilling: '供应履约中', done: '已完成', cancelled: '已取消' };
const STAGE_TONE: Record<Stage, Tone> = { draft: 'neutral', pending: 'warn', supplier: 'accent', fulfilling: 'accent', done: 'ok', cancelled: 'neutral' };
const entryOf = (purchase: FulfillmentPurchase): Entry => purchase.kind === 'processing' ? 'processing' : 'purchase';
/** Approval state plus real offline facts; never infers supplier progress that was not recorded. */
/** 新采购的要求交期默认取订单交期前 10 天（留出尾期检验与订舱出运），且不早于今天；可改。 */
export function factoryDueFor(orderDue: string | undefined, today: string) {
  if (!orderDue || !isCalendarDay(orderDue)) return today;
  const ms = Date.parse(orderDue + 'T00:00:00Z');
  if (!Number.isFinite(ms)) return today;
  const due = new Date(ms - 10 * 86400000).toISOString().slice(0, 10);
  return due > today ? due : today;
}
export function purchaseStage(purchase: FulfillmentPurchase): Stage {
  if (purchase.state === 'draft' || purchase.state === 'rejected') return 'draft';
  if (purchase.state === 'pending') return 'pending';
  if (purchase.state === 'cancelled') return 'cancelled';
  if (purchase.quantity > 0 && purchase.received === purchase.quantity) return 'done';
  return purchase.supplierConfirmation || purchase.received > 0 ? 'fulfilling' : 'supplier';
}
function purchaseFlags(purchase: FulfillmentPurchase, day: string) {
  const stage = purchaseStage(purchase), flags: Array<{ key: Exclude<FlagFilter, 'all'>; label: string }> = [];
  if (purchase.state === 'rejected') flags.push({ key: 'returned', label: '审批退回' });
  if (stage !== 'done' && stage !== 'cancelled' && stage !== 'draft' && purchase.due && purchase.due < day) flags.push({ key: 'overdue', label: '已过要求交期' });
  if (purchase.received > purchase.quantity) flags.push({ key: 'variance', label: `超收 ${round(purchase.received - purchase.quantity)} ${purchase.unit}` });
  return flags;
}
function deliveryOnHold(state: MistState | null, purchase: FulfillmentPurchase) {
  if (!state || !(purchase.kind === 'processing' || purchase.domain === 'garment' && purchase.kind === 'finished')) return false;
  const branch = state.productions.find(row => row.sourcePurchaseId === purchase.id);
  return !!branch && !!state.fulfillment.productionFacts?.find(fact => fact.productionId === branch.id)?.hold;
}
const round = (value: number) => Math.round(value * 10000) / 10000;
const formatPurchaseUnitPrice = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
/** 精确十进制转有符号整数分（优先复用 mistMoneyMinor，支持负数与 3+ 位小数半入；异常值或超界返回 null）。 */
export function safeExactMinor(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value === 0) return 0;
  if (Math.abs(value) > Number.MAX_SAFE_INTEGER / 100) return null;
  if (value > 0 && /^\d{1,12}(\.\d{1,2})?$/.test(String(value))) {
    try { return mistMoneyMinor(value); } catch { return null; }
  }
  const sign = value < 0 ? -1 : 1;
  const source = String(Math.abs(value));
  const [mantissa, expPart] = source.toLowerCase().split('e');
  const exp = (expPart ? Number(expPart) : 0) + 2;
  if (!Number.isSafeInteger(exp)) return null;
  const dot = mantissa.indexOf('.');
  const digits = (dot === -1 ? mantissa : mantissa.slice(0, dot) + mantissa.slice(dot + 1)).replace(/^0+/, '') || '0';
  const fracLen = dot === -1 ? 0 : mantissa.length - dot - 1;
  const shift = exp - fracLen;
  if (digits === '0') return 0;
  if (shift > 20) return null;
  let intStr: string;
  let fracStr: string;
  if (shift >= 0) {
    intStr = digits + '0'.repeat(shift);
    fracStr = '';
  } else {
    const cut = digits.length + shift;
    if (cut > 0) {
      intStr = digits.slice(0, cut);
      fracStr = digits.slice(cut);
    } else {
      intStr = '0';
      fracStr = '0'.repeat(-cut) + digits;
    }
  }
  if (!/^\d+$/.test(intStr)) return null;
  let cents = BigInt(intStr);
  if (fracStr.length > 0 && fracStr[0] >= '5') cents += BigInt(1);
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const num = Number(cents);
  return num === 0 ? 0 : sign * num;
}
/** 精确按票据行占比分摊到整数分（BigInt 半入，异常值或分母非正返回 null）。 */
export function safeProratedMinor(partValue: unknown, lineAmount: unknown, billAmount: unknown): number | null {
  const partMinor = safeExactMinor(partValue);
  const lineMinor = safeExactMinor(lineAmount);
  const billMinor = safeExactMinor(billAmount);
  if (partMinor === null || lineMinor === null || billMinor === null || billMinor <= 0) return null;
  const numerator = BigInt(partMinor) * BigInt(lineMinor);
  const denom = BigInt(billMinor);
  const neg = numerator < BigInt(0);
  const absNum = neg ? -numerator : numerator;
  const absCents = (absNum * BigInt(2) + denom) / (denom * BigInt(2));
  if (absCents > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const num = Number(absCents);
  return num === 0 ? 0 : neg ? -num : num;
}
/** 安全采购行金额（分）：复用 purchaseLineAmountMinor，异常值或超界返回 null。 */
export function safePurchaseLineMinor(qty: unknown, price: unknown): number | null {
  if (typeof qty !== 'number' || typeof price !== 'number') return null;
  try { return purchaseLineAmountMinor(qty, price); } catch { return null; }
}
export function formatSafeMinor(minor: bigint | null): string {
  if (minor === null) return '—';
  const neg = minor < BigInt(0);
  const abs = (neg ? -minor : minor).toString().padStart(3, '0');
  const whole = abs.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${whole}.${abs.slice(-2)}`;
}
type PurchaseDerived = {
  stage: Stage;
  flags: ReturnType<typeof purchaseFlags>;
  hasFlags: boolean;
  isOverdue: boolean;
  varianceFlags: ReturnType<typeof purchaseFlags>;
  lineLabel: string;
  displayName: string;
  groupCount: number;
  searchText: string;
};

const PAGE_SIZE = 20;

export function ProcurementPage() {
  useInterfaceLanguage();
  const { state, workspace, run, recover, error, refresh, loading, saving, pending, pendingCreate, downloadFile, getLiveRevision } = useMistWorkspace(), session = useMistSession(), reviews = useOptionalMistReviews(), editor = useEditor(), { go, route } = useNav();
  const toast = useToast();
  const attachExecRef = React.useRef<RecordAttachmentRun | null>(null);
  const attachFiles = useRecordAttachment((command, options) =>
    attachExecRef.current ? attachExecRef.current(command, options) : run(command, options),
  );
  const curWorkspaceId = workspace?.id ?? '';
  const curUserId = session.user?.id ?? '';
  const curAuthKey = `${session.sessionKey || ''}\0${curUserId}`;
  const scopeKey = `${curWorkspaceId}\0${curAuthKey}`;
  const liveSource = React.useRef({ state, revision: workspace?.revision });
  const scopeRef = React.useRef(scopeKey);
  const settleLockRef = React.useRef<LockSnapshot | null>(null);
  React.useLayoutEffect(() => {
    liveSource.current = { state, revision: workspace?.revision };
    scopeRef.current = scopeKey;
  }, [state, workspace?.revision, scopeKey]);
  const stripExpectedRevision = (options?: Parameters<typeof run>[1]) => {
    if (!options || !('expectedRevision' in options)) return options;
    const { expectedRevision: _drop, ...rest } = options;
    return Object.keys(rest).length ? rest : undefined;
  };
  const [domainChoice, setDomainChoice] = React.useState<Domain | null>(null), [entryChoice, setEntryChoice] = React.useState<Entry | null>(null);
  const [stageFilter, setStageFilter] = React.useState<StageFilter>('all'), [flagFilter, setFlagFilter] = React.useState<FlagFilter>('all'), [query, setQuery] = React.useState('');
  const [page, setPage] = React.useState(1);
  const full = useListDetailRoute();
  const [picked, setPicked] = React.useState<string | null>(route.id || null), [drawer, setDrawer] = React.useState(!!route.id);
  const [batchOpen, setBatchOpen] = useRouteDraft(false);
  const [settlePurchaseId, setSettlePurchaseId] = useRouteDraft<string | null>(null);
  const [settleWorking, setSettleWorking] = React.useState(false);
  const [settleFailure, setSettleFailure] = useRouteDraft('');
  const [dialog, setDialog] = useRouteDraft<ProcurementEditorSpec | null>(null), [failure, setFailure] = useRouteDraft('');
  const mountedRef = React.useRef(true);
  const busyRef = React.useRef(false);
  const opEpochRef = React.useRef(0);
  const prevScopeRef = React.useRef({ workspaceId: curWorkspaceId, authKey: curAuthKey });
  const isCurrentOp = (epoch: number, expectedScope: string) =>
    mountedRef.current && opEpochRef.current === epoch && scopeRef.current === expectedScope;
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opEpochRef.current += 1;
    };
  }, []);
  // The shell already shows a workspace read error; this card only carries the page's own operation failure.
  usePageFailure('采购操作未完成', failure);
  const [rfqTab, setRfqTab] = React.useState(!!route.section?.startsWith('rfq'));
  const routedRfq=state?readRfqs(state).find(r=>r.id===route.id):undefined;
  const routedPurchase=state&&route.id?(state.fulfillment.purchases||[]).find(p=>p.id===route.id):undefined;
  const prevRouteIdRef = React.useRef(route.id);
  const prevRouteSectionRef = React.useRef(route.section);
  React.useEffect(()=>{
    const prevSection = prevRouteSectionRef.current;
    prevRouteSectionRef.current = route.section;
    if(route.section?.startsWith('rfq')||routedRfq) setRfqTab(true);
    else if(routedPurchase || (route.id && state && !routedRfq) || (prevSection?.startsWith('rfq') && !route.section?.startsWith('rfq'))) setRfqTab(false);
  },[route.id,route.section,!!routedRfq,!!routedPurchase,!!state]);
  const presetSupplierId = route.section?.startsWith('rfq:') ? route.section.slice(4) : undefined;
  React.useEffect(() => {
    const prevId = prevRouteIdRef.current;
    prevRouteIdRef.current = route.id;
    settleLockRef.current = null;
    if (route.id) {
      setPicked(route.id); setDrawer(true); setDomainChoice(null); setEntryChoice(null);
    } else if (prevId) {
      setPicked(null); setDrawer(false);
    }
  }, [route.id]);
  const day = supplierBusinessDay(businessNow());
  const canReadSuppliers = typeof session?.hasPermission === 'function' ? session.hasPermission('suppliers:read') : true;
  const canReadCustomers = typeof session?.hasPermission === 'function' ? session.hasPermission('relations:read') : true;
  const canReadSuppliersRef = React.useRef(canReadSuppliers);
  canReadSuppliersRef.current = canReadSuppliers;
  const procHiddenNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskProcText = React.useCallback(
    (raw?: string | null) => (raw && procHiddenNames.length ? replaceHiddenCounterpartyNames(raw, procHiddenNames) : (raw || '')),
    [procHiddenNames],
  );
  const stripProcSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, procHiddenNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [procHiddenNames, canReadCustomers, canReadSuppliers],
  );
  const liveStateRef = React.useRef(state);
  liveStateRef.current = state;
  const prevCanReadSuppliersRef = React.useRef(canReadSuppliers);
  React.useEffect(() => {
    if (saving) return;
    const had = prevCanReadSuppliersRef.current;
    prevCanReadSuppliersRef.current = canReadSuppliers;
    if (had && !canReadSuppliers) {
      if (dialog) setDialog(null);
      if (editor.spec) editor.open(null);
    }
  }, [saving, canReadSuppliers, dialog, setDialog, editor]);
  const maskSupplierName = (raw?: string) => (canReadSuppliers ? (raw || '') : uiText('已隐藏'));
  const procIndex = React.useMemo(() => {
    const orderById = new Map<string, MistState['orders'][number]>();
    const orderLineById = new Map<string, MistOrderLine>();
    const orderLineByOrderAndId = new Map<string, MistOrderLine>();
    const productBySku = new Map<string, MistState['market']['products'][number]>();
    const groupCountByGroupId = new Map<string, number>();
    const purchaseById = new Map<string, FulfillmentPurchase>();
    const purchaseDerivedById = new Map<string, PurchaseDerived>();
    let hasAvailableSupplier = false;
    if (!state) {
      return { orderById, orderLineById, purchaseById, purchaseDerivedById, hasAvailableSupplier };
    }
    for (const o of state.orders) {
      if (!orderById.has(o.id)) orderById.set(o.id, o);
    }
    for (const line of state.orderLines) {
      if (!orderLineById.has(line.id)) orderLineById.set(line.id, line);
      const key = `${line.orderId}\0${line.id}`;
      if (!orderLineByOrderAndId.has(key)) orderLineByOrderAndId.set(key, line);
    }
    for (const product of state.market.products) {
      if (!productBySku.has(product.sku)) productBySku.set(product.sku, product);
    }
    hasAvailableSupplier = (state.market.suppliers || []).some(s => !productionSupplierUnavailableReason(s, day) && !relationHoldReason(state, { supplierId: s.id }, !canReadSuppliers) && !supplierRelationArchivedReason(state, s.id, !canReadSuppliers));
    const purchases = state.fulfillment.purchases || [];
    for (const p of purchases) {
      if (!purchaseById.has(p.id)) purchaseById.set(p.id, p);
      if (p.groupId && p.state !== 'cancelled') {
        addToMap(groupCountByGroupId, p.groupId, 1);
      }
    }
    for (const p of purchases) {
      const stage = purchaseStage(p);
      const flags = purchaseFlags(p, day);
      const orderCode = orderById.get(p.orderId)?.code || p.orderId;
      const rawLineStyle = orderLineById.get(p.lineId)?.style || p.lineId;
      const lineLabel = [orderCode, maskProcText(rawLineStyle)].filter(Boolean).join(' · ');
      let rawDisplayName = p.description;
      if (p.kind === 'finished') {
        const line = orderLineByOrderAndId.get(`${p.orderId}\0${p.lineId}`);
        if (line) rawDisplayName = (productBySku.get(line.style)?.name || line.name) || p.description;
      }
      const displayName = maskProcText(rawDisplayName);
      const groupCount = p.groupId ? (groupCountByGroupId.get(p.groupId) || 1) : 1;
      const maskedDestForSearch = canReadSuppliers ? p.destination : maskSupplierLocation(p.destination, state, false, { factory: p.supplier });
      const searchableDest = !maskedDestForSearch || maskedDestForSearch === uiText('已隐藏') || maskedDestForSearch === '已隐藏' ? '' : stripProcSearch(maskedDestForSearch);
      const searchLineLabel = [orderCode, stripProcSearch(rawLineStyle)].filter(Boolean).join(' ');
      const searchText = `${p.code} ${canReadSuppliers ? p.supplier : ''} ${stripProcSearch(p.description)} ${stripProcSearch(rawDisplayName)} ${searchableDest} ${stripProcSearch(p.terms)} ${searchLineLabel}`.toLowerCase();
      purchaseDerivedById.set(p.id, {
        stage,
        flags,
        hasFlags: flags.length > 0,
        isOverdue: flags.some(flag => flag.key === 'overdue'),
        varianceFlags: flags.filter(flag => flag.key === 'variance'),
        lineLabel,
        displayName,
        groupCount,
        searchText,
      });
    }
    return { orderById, orderLineById, purchaseById, purchaseDerivedById, hasAvailableSupplier };
  }, [state, day, canReadSuppliers, maskProcText, stripProcSearch]);
  const expectedOrderId = route.section?.startsWith('order:') ? route.section.slice(6) : undefined;
  const incomingLine = route.orderLineId ? procIndex.orderLineById.get(route.orderLineId) : undefined;
  const incomingOrder = incomingLine?.orderId ? procIndex.orderById.get(incomingLine.orderId) : undefined;
  const sourceLine = incomingLine && incomingOrder && (!expectedOrderId || incomingLine.orderId === expectedOrderId) && (!route.customerId || incomingOrder.customerId === route.customerId) ? incomingLine : undefined;
  const sourceOrder = sourceLine ? incomingOrder : undefined, invalidSource = !!state && !!route.orderLineId && !sourceLine;
  const blockedSource = sourceOrder ? sourceOrderBlocker(sourceOrder) : '';
  const sourceHint = invalidSource ? '指定来源不存在或不属于当前订单，请重新选择准确订单条目。' : undefined;
  const all = state?.fulfillment.purchases || [];
  const inScope = React.useMemo(
    () => all.filter(p => !route.orderLineId || (!!sourceLine && p.lineId === sourceLine.id && p.orderId === sourceLine.orderId)),
    [all, route.orderLineId, sourceLine],
  );
  const inScopeDomainCounts = React.useMemo(() => {
    let garment = 0, fabric = 0;
    for (const p of inScope) {
      if (p.domain === 'fabric') fabric++;
      else if (p.domain === 'garment') garment++;
    }
    return { garment, fabric };
  }, [inScope]);
  const routed = route.id ? procIndex.purchaseById.get(route.id) : undefined;
  const domain: Domain = domainChoice || routedRfq?.domain || routed?.domain || sourceOrder?.type || preferredDomain({ userId: session.user?.id, workspaceId: workspace?.id, state }) || (inScopeDomainCounts.garment > 0 || inScopeDomainCounts.fabric === 0 ? 'garment' : 'fabric');
  const domainRows = React.useMemo(
    () => inScope.filter(p => p.domain === domain),
    [inScope, domain],
  );
  const domainEntryCounts = React.useMemo(() => {
    let purchase = 0, processing = 0;
    for (const p of domainRows) {
      if (entryOf(p) === 'processing') processing++;
      else purchase++;
    }
    return { purchase, processing };
  }, [domainRows]);
  const openRfqCount = React.useMemo(
    () => (state ? readRfqs(state).filter(r => r.domain === domain && r.state === 'open' && (!route.orderLineId || r.lineId === route.orderLineId)).length : 0),
    [state, domain, route.orderLineId],
  );
  const entry: Entry = entryChoice || (routed && routed.domain === domain ? entryOf(routed) : domainEntryCounts.purchase > 0 || domainEntryCounts.processing === 0 ? 'purchase' : 'processing');
  const entryRows = React.useMemo(
    () => domainRows.filter(p => entryOf(p) === entry),
    [domainRows, entry],
  );
  const needle = query.trim().toLowerCase();
  const searched = React.useMemo(
    () => entryRows.filter(p => {
      const d = procIndex.purchaseDerivedById.get(p.id);
      if (needle && !(d?.searchText || '').includes(needle)) return false;
      if (flagFilter !== 'all' && !(d?.flags ?? purchaseFlags(p, day)).some(flag => flag.key === flagFilter)) return false;
      return true;
    }),
    [entryRows, needle, flagFilter, procIndex, day],
  );
  const stageCounts = React.useMemo(() => {
    const counts: Record<StageFilter, number> = { all: searched.length, draft: 0, pending: 0, supplier: 0, fulfilling: 0, done: 0, cancelled: 0 };
    for (const p of searched) counts[procIndex.purchaseDerivedById.get(p.id)?.stage ?? purchaseStage(p)]++;
    return counts;
  }, [searched, procIndex]);
  const rows = React.useMemo(
    () => searched
      .filter(p => stageFilter === 'all' || (procIndex.purchaseDerivedById.get(p.id)?.stage ?? purchaseStage(p)) === stageFilter)
      .sort((a, b) => {
        const da = procIndex.purchaseDerivedById.get(a.id), db = procIndex.purchaseDerivedById.get(b.id);
        return Number(db ? db.hasFlags : purchaseFlags(b, day).length > 0) - Number(da ? da.hasFlags : purchaseFlags(a, day).length > 0)
          || Number((da?.stage ?? purchaseStage(a)) === 'done') - Number((db?.stage ?? purchaseStage(b)) === 'done')
          || (a.due || '9').localeCompare(b.due || '9');
      }),
    [searched, stageFilter, procIndex, day],
  );
  const pageFilterKey = `${session.sessionKey}\0${scopeKey}\0${domain}\0${entry}\0${rfqTab ? 'rfq' : 'list'}\0${stageFilter}\0${flagFilter}\0${query}\0${route.orderLineId ?? ''}\0${sourceLine?.id ?? ''}`;
  const prevPageFilterKeyRef = React.useRef(pageFilterKey);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE)), currentPage = Math.min(page, pages), pageRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  React.useEffect(() => {
    if (prevPageFilterKeyRef.current !== pageFilterKey) {
      prevPageFilterKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const selected = rows.find(p => p.id === picked) || (picked ? (() => { const candidate = procIndex.purchaseById.get(picked); return candidate && candidate.domain === domain && entryOf(candidate) === entry ? candidate : undefined; })() : undefined);
  const can = session.hasPermission('procurement:write'), canSettle = session.hasPermission(SETTLEMENT_SCOPES.submit as any), canApprove = session.hasPermission('procurement:approve'), me = session.user?.id || '';
  const canOpenView = (view: AppView) => session.canAccessView ? session.canAccessView(view) : true;
  const canProduction = canOpenView(AppView.ProductionBoard), canQc = canOpenView(AppView.QcWorkbench), canShipments = canOpenView(AppView.Shipments), canSuppliers = canOpenView(AppView.Suppliers), canInventory = canOpenView(AppView.Inventory), canOrders = canOpenView(AppView.Orders);
  const locked = !state || saving || !!pending || !!pendingCreate;
  const dialogApproval = dialog?.approvalFor ? all.find(p=>p.id===dialog.approvalFor) : undefined;
  const canDialog = dialog?.approvalFor ? canApprove && !!dialogApproval && dialogApproval.state==='pending' && (dialogApproval.reviewerIds || []).includes(me) : can;
  React.useEffect(()=>{if(saving||settleWorking||busyRef.current)return;if(!can){editor.open(null);setBatchOpen(false);}if(!canSettle){settleLockRef.current=null;setSettlePurchaseId(null);setSettleFailure('');}if(dialog&&!canDialog)setDialog(null);},[saving,settleWorking,can,canSettle,canDialog,dialog]);
  // ord12：从辅料档案「采购下单」进入时，按档案预填辅料采购（来源订单条目由采购选择）。
  const trimId = route.section?.startsWith('trim:') ? route.section.slice(5) : '', trimOpened = React.useRef('');
  const revLock = useRevisionLock(scopeKey, workspace?.revision, () => {
    const prev = prevScopeRef.current;
    const isColdHydrate = prev.workspaceId === '' && curWorkspaceId !== '' && prev.authKey === curAuthKey;
    prevScopeRef.current = { workspaceId: curWorkspaceId, authKey: curAuthKey };
    if (isColdHydrate) return;
    opEpochRef.current += 1;
    busyRef.current = false;
    settleLockRef.current = null;
    setPicked(null);
    setDrawer(false);
    setDomainChoice(null);
    setEntryChoice(null);
    setStageFilter('all');
    setFlagFilter('all');
    setQuery('');
    setBatchOpen(false);
    setSettlePurchaseId(null);
    setSettleWorking(false);
    setSettleFailure('');
    trimOpened.current = '';
    setDialog(null);
    setFailure('');
    editor.open(null);
  }, () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(liveSource.current.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  });
  const readProcurementLiveRevision = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(liveSource.current.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const isPurchaseGroupWritable = React.useCallback(
    (p: FulfillmentPurchase | undefined): boolean => {
      if (!p || !state) return false;
      const members = purchaseGroupMembers(state.fulfillment.purchases, p);
      return members.every(m => isOrderWritableInScope(state.orders.find(o => o.id === m.orderId), state, workspace?.access, me));
    },
    [state, workspace?.access, me],
  );
  const advanceUploadLock = (baseSnap: LockSnapshot, selfUploaded: number): LockSnapshot => {
    if (baseSnap.expectedRevision === undefined || selfUploaded <= 0) return baseSnap;
    const liveRev = revLock.resolveRevision(readProcurementLiveRevision());
    if (liveRev === baseSnap.expectedRevision + selfUploaded) {
      baseSnap.expectedRevision = liveRev;
    }
    return baseSnap;
  };
  const runWithLock = async (command: MistCommand, snap: LockSnapshot, options?: Parameters<typeof run>[1], onConflictReset?: () => void) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面状态已切换，请重新打开后操作');
    const baseOptions = stripExpectedRevision(options);
    const sendOptions = snap.expectedRevision !== undefined
      ? { ...baseOptions, expectedRevision: snap.expectedRevision }
      : baseOptions;
    try {
      const receipt = sendOptions ? await run(command, sendOptions) : await run(command);
      revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      if (revLock.refreshOnConflict(snap, err, readProcurementLiveRevision())) {
        onConflictReset?.();
      }
      throw err;
    }
  };
  const runWithChecked = async (command: MistCommand, checkedRevision: unknown, snap: LockSnapshot, options?: Parameters<typeof run>[1], onConflictReset?: () => void) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面状态已切换，请重新打开后操作');
    const g = validRevision(getLiveRevision?.());
    const c = validRevision(checkedRevision);
    const mergedChecked = g !== undefined && c !== undefined ? Math.max(g, c) : (g ?? c);
    const expectedRevision = revLock.resolveRevision(mergedChecked);
    const baseOptions = stripExpectedRevision(options);
    const sendOptions = expectedRevision !== undefined
      ? { ...baseOptions, expectedRevision }
      : baseOptions;
    try {
      const receipt = sendOptions ? await run(command, sendOptions) : await run(command);
      revLock.recordReceipt(expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      if (revLock.refreshOnConflict(snap, err, readProcurementLiveRevision())) {
        onConflictReset?.();
      }
      throw err;
    }
  };
  const childRun = async (command: MistCommand, options?: Parameters<typeof run>[1]) => {
    if (!mountedRef.current || scopeRef.current !== scopeKey) throw new Error('页面状态已切换，请重新打开后操作');
    const snap = revLock.capture();
    const receipt = options ? await run(command, options) : await run(command);
    revLock.recordReceipt(validRevision(options?.expectedRevision), receipt, snap.scope, snap.epoch);
    return receipt;
  };
  React.useLayoutEffect(() => {
    attachExecRef.current = (command, options) => {
      const snap = revLock.capture();
      return runWithChecked(command, options?.expectedRevision, snap);
    };
  });
  React.useEffect(() => { const prod = trimId && state ? state.market.products.find(x => x.id === trimId && x.category === 'trimming') : undefined; if (!prod || !can || trimOpened.current === trimId) return; trimOpened.current = trimId;
    const rawPrice = prod.refPrice?.trim() || prod.cost?.trim() || '';
    const parsedPrice = rawPrice ? Number(rawPrice) : NaN;
    const priceDraft: string | number = rawPrice && Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : '';
    const base = purchaseSpec(); editor.open({ ...base, initialValues: { ...base.initialValues, kind: 'material:trims', supplierId: prod.supplierId, description: `${prod.sku} ${prod.name}${prod.color ? ' · ' + prod.color : ''}`, unit: prod.unit, price: priceDraft, currency: prod.currency } }); }, [trimId, state, can]);
  if (batchOpen && (can || saving) && state) return <BatchPurchaseEditor key={`${scopeKey}\0${domain}\0${entry}\0${sourceOrder?.id ?? ''}\0${sourceLine?.id ?? ''}`} state={state} domain={domain} entry={entry} day={day} initialOrderId={sourceOrder?.id} initialLineId={sourceLine?.id} run={childRun} onCancel={() => setBatchOpen(false)} onCreated={(id, kind) => { setBatchOpen(false); setPicked(id); setDrawer(true); setEntryChoice(kind === 'processing' ? 'processing' : 'purchase'); }} />;
  if (editor.spec && (can || saving)) return editor.view;
  if (dialog?.sections?.length && (canDialog || saving)) return <ModuleEditorPage spec={dialog} onClose={()=>setDialog(null)}/>;

  const pick = (purchase: FulfillmentPurchase) => { setPicked(purchase.id); setDrawer(true); const { view, id: _id, ...target } = route; go(view, purchase.id, target, { keepScroll: true }); };
  const changeDomain = (value: Domain) => { setDomainChoice(value); rememberPreferredDomain(value, { userId: session.user?.id, workspaceId: workspace?.id }); setEntryChoice(null); setStageFilter('all'); setPicked(null); };
  const changeEntry = (value: Entry) => { setEntryChoice(value); setStageFilter('all'); setPicked(null); };
  // sup16：直接动作成功后给出提示。
  const act = async (work: () => Promise<unknown>, done?: string) => {
    if (locked || busyRef.current) return;
    const epoch = opEpochRef.current;
    const expectedScope = scopeRef.current;
    busyRef.current = true;
    setFailure('');
    try {
      await work();
      if (done && isCurrentOp(epoch, expectedScope)) toast(done);
    } catch (e) {
      if (isCurrentOp(epoch, expectedScope)) setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      if (opEpochRef.current === epoch) busyRef.current = false;
    }
  };
  const executeSettle = async (command: PayablesCommand, done: (result: Record<string, unknown>) => void) => {
    if (!canSettle) { setSettleFailure('需要采购经办权限'); return; }
    if (locked || settleWorking || busyRef.current) return;
    const snap = settleLockRef.current ?? revLock.capture();
    const epoch = opEpochRef.current;
    const expectedScope = scopeRef.current;
    busyRef.current = true;
    setSettleWorking(true); setSettleFailure('');
    try {
      const receipt = await runWithLock(command as unknown as MistCommand, snap);
      if (isCurrentOp(epoch, expectedScope) && revLock.isCurrent(snap.scope, snap.epoch)) done(receipt.result as Record<string, unknown>);
    } catch (e) {
      if (isCurrentOp(epoch, expectedScope) && revLock.isCurrent(snap.scope, snap.epoch)) setSettleFailure(e instanceof Error ? e.message : '操作失败，请重试');
    } finally {
      if (opEpochRef.current === epoch) {
        busyRef.current = false;
        if (mountedRef.current) setSettleWorking(false);
      }
    }
  };
  const recoverSettle = async () => {
    if (!pending || saving || settleWorking || busyRef.current) return;
    const epoch = opEpochRef.current;
    const expectedScope = scopeRef.current;
    busyRef.current = true;
    setSettleWorking(true);
    setSettleFailure('');
    try {
      const receipt = await recover();
      if (!isCurrentOp(epoch, expectedScope)) return;
      if (receipt) {
        settleLockRef.current = null;
        setSettlePurchaseId(null);
        setSettleFailure('');
        toast('结算已提交，等待财务复核');
      }
    } catch (e) {
      if (isCurrentOp(epoch, expectedScope)) setSettleFailure(e instanceof Error ? e.message : '原操作仍待核对');
    } finally {
      if (opEpochRef.current === epoch) {
        busyRef.current = false;
        if (mountedRef.current) setSettleWorking(false);
      }
    }
  };
  const settleDialog = (
    <PayableDialogRecovery value={{
      pending: !!pending && !saving,
      failure: settleFailure || '上一次操作结果待核对，请核对原请求后再继续。',
      busy: settleWorking || saving || loading,
      recover: () => void recoverSettle(),
    }}>
      <SettlementSubmitDialog
        open={!!settlePurchaseId}
        state={state}
        initialPurchaseId={settlePurchaseId || undefined}
        busy={locked || settleWorking}
        inFlight={saving || settleWorking}
        canSettle={canSettle}
        canReadSuppliers={canReadSuppliers}
        failure={settleFailure}
        onClose={() => { settleLockRef.current = null; setSettlePurchaseId(null); setSettleFailure(''); }}
        execute={(command, done) => void executeSettle(command, done)}
        onDone={() => { settleLockRef.current = null; setSettlePurchaseId(null); setSettleFailure(''); toast('结算已提交，等待财务复核'); }}
      />
    </PayableDialogRecovery>
  );
  const supplierOptions = (currentId?: string) => (state?.market.suppliers || [])
    .filter(s => (canReadSuppliers ? (s.id === currentId || (!productionSupplierUnavailableReason(s, day) && !(state && relationHoldReason(state, { supplierId: s.id }, !canReadSuppliers)) && !(state && supplierRelationArchivedReason(state, s.id, !canReadSuppliers)))) : s.id === currentId))
    .map(s => { const reason = productionSupplierUnavailableReason(s, day) || (state ? relationHoldReason(state, { supplierId: s.id }, !canReadSuppliers) : '') || (state ? supplierRelationArchivedReason(state, s.id, !canReadSuppliers) : ''); const displayName = canReadSuppliers ? s.name : uiText('已隐藏'); return { value: s.id, label: reason ? `${displayName} · 原供应商（${reason}）` : displayName }; });
  const destinationPresets = [...new Set([...(state?.fulfillment.warehouses || []).filter(w => w.active && (canReadSuppliers || !(w.supplierId || w.custodian === 'supplier'))).map(w => w.name), '指定仓库', '直送加工厂', '工厂交货'])].map(v => ({ value: v, label: v }));
  const defaultPurchaseDescription = (line: MistOrderLine | undefined): string => {
    if (!line) return '';
    const style = (line.style || '').trim();
    const name = (line.name || '').trim();
    if (!style) return name;
    if (!name) return style;
    return name.includes(style) ? name : `${style} ${name}`;
  };
  const purchaseSpec = (p?: FulfillmentPurchase): ModuleEditorSpec => {
    const snap = revLock.capture();
    const baseline=p?stableJson(p):undefined;
    const purchaseSourceOptions = sourceOptions(state, false, canReadSuppliers)
      .filter(option => !option.value || (!!p && option.value === `line:${p.lineId}`) || state?.orderLines.some(line => option.value === `line:${line.id}` && state.orders.some(order => order.id === line.orderId && order.type === domain && !sourceOrderBlocker(order) && isOrderWritableInScope(order, state, workspace?.access, me))));
    const sourceLineDue = typeof (sourceLine as { due?: string } | undefined)?.due === 'string' ? (sourceLine as { due?: string }).due!.trim() : '';
    return {
    title: p ? `编辑 ${p.code}` : `新建${domain === 'fabric' ? '面料' : '成衣'}${ENTRY_LABEL[entry]}`, submitLabel: p ? '保存草稿' : '保存为草稿',
    sections: [
      { id: 'source', label: '来源与供应商', fields: ['source', 'kind', 'supplierId', 'description'] },
      { id: 'commercial', label: '数量与费用', fields: ['quantity', 'unit', 'kgPerMetre', 'lossPercent', 'intermediate', 'price', 'currency'] },
      { id: 'delivery', label: '交付约定', fields: ['due', 'terms', 'deliverToSupplierId', 'destination', 'iqcRequired', 'note'] },
    ],
    fields: [{ ...field('source', '来源条目', 'select', true, purchaseSourceOptions), hint: sourceHint || `当前为${domain === 'fabric' ? '面料' : '成衣'}业务；如需选择${domain === 'fabric' ? '成衣' : '面料'}订单，请先在列表顶部切换业务板块` }, field('kind', '采购内容', 'select', true, [emptyOption, ...purchaseChoices(domain)]), field('supplierId', '供应商', 'select', true, [emptyOption, ...supplierOptions(p?.supplierId)]), field('description', '采购品名'), field('quantity', '承诺数量', 'number'), { ...choiceField('unit', '计量单位', undefined), optionsOf: () => localizedUnitOptions(UNITS) }, ...(domain === 'fabric' ? [{ ...field('kgPerMetre', '每米重量（公斤/米）', 'number'), when: [{ key: 'kind', values: ['material:greige'] }, { key: 'unit', values: ['公斤', '千克', 'kg', 'KG', 'kgs'] }] }, { ...field('lossPercent', '约定加工损耗（%）', 'number', false), when: { key: 'kind', values: ['processing'] } }, { ...field('intermediate', '前道加工（成品交下一道加工厂）', 'checkbox', false), when: { key: 'kind', values: ['processing'] } }] : []), field('price', '含税 / 约定单价', 'number'), choiceField('currency', '币种', CURRENCIES, true, true), field('due', '交期', 'date'), choiceField('terms', '付款条件', SUPPLIER_PAYMENT_TERMS), ...(domain === 'fabric' ? [{ ...field('deliverToSupplierId', '收货加工厂', 'select', false, [{ value: '', label: '不指定' }, ...supplierOptions(p?.stageTerms?.deliverToSupplierId)]), when: { key: 'kind', values: ['material:greige'] } }, { ...field('deliverToSupplierId', '收货加工厂', 'select', false, [{ value: '', label: '不指定' }, ...supplierOptions(p?.stageTerms?.deliverToSupplierId)]), when: [{ key: 'kind', values: ['processing'] }, { key: 'intermediate', values: ['true'] }] }] : []), field('destination', '主要交付地点', 'preset', true, destinationPresets), { ...field('iqcRequired', '入库前来料检验', 'checkbox', false), when: { key: 'kind', values: purchaseChoices(domain).filter(o => o.value.startsWith('material:')).map(o => o.value) } }, field('note', '规格与交付要求', 'textarea', false)],
    initialValues: { source: p ? 'line:' + p.lineId : sourceLine ? 'line:' + sourceLine.id : '', kind: p ? (p.kind === 'material' ? p.materialKind ? `material:${p.materialKind}` : '' : p.kind) : entry === 'processing' ? 'processing' : sourceLine?.fulfillmentMode === 'full_package' && domain === 'garment' ? 'finished' : '', supplierId: p?.supplierId || '', description: p?.description || defaultPurchaseDescription(sourceLine), quantity: p?.quantity || sourceLine?.qty || 1, unit: p?.unit || sourceLine?.unit || '', kgPerMetre: p?.stageTerms?.kgPerMetre ?? '', lossPercent: p?.stageTerms?.lossPercent ?? '', intermediate: !!p?.stageTerms?.intermediate, deliverToSupplierId: (p?.kind === 'material' && p.materialKind === 'greige') || (p?.kind === 'processing' && !!p.stageTerms?.intermediate) ? (p?.stageTerms?.deliverToSupplierId || '') : '', iqcRequired: !!p?.iqcRequired, price: p?.price || 0, currency: p?.currency || 'CNY', due: p?.due || factoryDueFor(sourceLineDue || sourceOrder?.due, today()), terms: p?.terms || '', destination: p?.destination || '', note: p?.note || '' },
    // 直接调用服务端同一校验（assertGarmentProcurement）：纯 CMT 不另购物料、CMT 已含项不重复、全包成品与物料 / 加工 / 内部供料不混用。
    derive: (key, value, values) => {
      if (key === 'kind') {
        const nextKind = String(value || '');
        const nextIntermediate = nextKind === 'processing' && values.intermediate === true;
        const patch: Partial<ModuleValues> = {};
        if (nextKind !== 'processing' && values.intermediate) patch.intermediate = false;
        if (nextKind !== 'material:greige' && !nextIntermediate && values.deliverToSupplierId) {
          patch.deliverToSupplierId = '';
        }
        return patch;
      }
      if (key === 'intermediate') {
        if (value !== true && String(values.kind || '') !== 'material:greige' && values.deliverToSupplierId) {
          return { deliverToSupplierId: '' };
        }
        return {};
      }
      if (p || key !== 'source') return {};
      const line = state?.orderLines.find(l => 'line:' + l.id === String(value || '')), order = state?.orders.find(o => o.id === line?.orderId);
      if (!line) return {};
      const lineDue = typeof (line as { due?: string } | undefined)?.due === 'string' ? (line as { due?: string }).due!.trim() : '';
      const currentDesc = String(values.description ?? '').trim();
      const isAutoDesc = !currentDesc || (state?.orderLines || []).some(item => defaultPurchaseDescription(item) === currentDesc);
      return {
        quantity: line.qty,
        unit: line.unit,
        due: factoryDueFor(lineDue || order?.due, today()),
        ...(isAutoDesc ? { description: defaultPurchaseDescription(line) } : {}),
      };
    },
    issue: values => {
      const nextSupId = String(values.supplierId || '');
      if (state && nextSupId && (!p || nextSupId !== p.supplierId)) {
        if (relationHoldReason(state, { supplierId: nextSupId }, !canReadSuppliersRef.current)) return '供应商往来已冻结';
        const archived = supplierRelationArchivedReason(state, nextSupId, !canReadSuppliersRef.current);
        if (archived) return archived;
      }
      const nextDeliverTo = String(values.deliverToSupplierId || '');
      if (state && nextDeliverTo && (!p || nextDeliverTo !== (p.stageTerms?.deliverToSupplierId || ''))) {
        if (relationHoldReason(state, { supplierId: nextDeliverTo }, !canReadSuppliersRef.current)) return '发往工厂往来已冻结';
        const destArchived = supplierRelationArchivedReason(state, nextDeliverTo, !canReadSuppliersRef.current);
        if (destArchived) return destArchived;
      }
      const line = state?.orderLines.find(l => 'line:' + l.id === String(values.source || '')), order = state?.orders.find(o => o.id === line?.orderId), choice = String(values.kind || '');
      if (!state || !line || !order || !choice) return '';
      try { const c = parsePurchaseContent(choice, domain); assertGarmentProcurement(order, line, c.kind, c.kind === 'material' ? c.materialKind : undefined, state, p?.id); return ''; }
      catch (error) { return error instanceof MistCommandError ? error.message : ''; }
    },
    submit: async values => {
      // This long-lived form validates and submits against the same live source snapshot.
      const checked=liveSource.current,state=checked.state;
      if (!state) throw new Error('采购资料不可用，请重新打开后核对');
      if(p){const current=state.fulfillment.purchases.find(row=>row.id===p.id);if(!current||stableJson(current)!==baseline)throw new Error('采购草稿已更新，请重新打开后核对');}
      const source = parseSource(state, text(values, 'source'));
      if (source.kind !== 'orderLine') throw new Error('采购必须关联订单条目');
      const supplier = state.market.suppliers.find(s => s.id === text(values, 'supplierId'));
      if (!supplier) throw new Error('请选择当前供应商');
      const unavail = productionSupplierUnavailableReason(supplier, today());
      if (unavail) throw new Error(unavail);
      if (!p || supplier.id !== p.supplierId) {
        const held = relationHoldReason(state, { supplierId: supplier.id }, !canReadSuppliersRef.current);
        if (held) throw new Error(held);
        const archived = supplierRelationArchivedReason(state, supplier.id, !canReadSuppliersRef.current);
        if (archived) throw new Error(archived);
      }
      const currencyProblem = procurementCurrencyProblem(supplier, text(values, 'currency'), !canReadSuppliersRef.current);
      if (currencyProblem) throw new Error(currencyProblem);
      const rawQty = String(values.quantity ?? '').trim();
      const rawPrice = String(values.price ?? '').trim();
      if (!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty) || !(Number(rawQty) > 0)) throw new Error('采购数量须为正数且最多四位小数');
      if (!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawPrice) || !(Number(rawPrice) > 0)) throw new Error('采购单价须为正数且最多四位小数');
      const parsedQty = Number(rawQty), parsedPrice = Number(rawPrice);
      purchaseLineAmountMinor(parsedQty, parsedPrice);
      const choice = text(values, 'kind');
      const { kind, materialKind } = parsePurchaseContent(choice, domain);
      const order=state.orders.find(order=>order.id===source.orderId),line=state.orderLines.find(line=>line.id===source.lineId&&line.orderId===source.orderId);
      if(!order||!line)throw new Error('来源订单条目不可用');
      const finishedProblem=garmentFinishedPurchaseProblem(order,line,kind,text(values,'unit'),parsedQty);
      if(finishedProblem)throw new Error(finishedProblem);
      const optional = (key: string) => values[key] === '' || values[key] === undefined ? undefined : number(values, key);
      const kgPerMetre = optional('kgPerMetre'), lossPercent = optional('lossPercent');
      const deliverTo = text(values, 'deliverToSupplierId'), deliverable = kind === 'material' && materialKind === 'greige' || kind === 'processing' && values.intermediate === true;
      if (deliverable && deliverTo && (!p || deliverTo !== (p.stageTerms?.deliverToSupplierId || ''))) {
        const destSup = state.market.suppliers.find(s => s.id === deliverTo);
        if (!destSup) throw new Error('发往工厂不存在');
        const destUnavail = productionSupplierUnavailableReason(destSup, today());
        if (destUnavail) throw new Error(destUnavail);
        const destHeld = relationHoldReason(state, { supplierId: deliverTo }, !canReadSuppliersRef.current);
        if (destHeld) throw new Error(destHeld);
        const destArchived = supplierRelationArchivedReason(state, deliverTo, !canReadSuppliersRef.current);
        if (destArchived) throw new Error(destArchived);
      }
      const dueVal = text(values, 'due');
      if (!isCalendarDay(dueVal)) throw new Error('交期须为有效日期（YYYY-MM-DD）');
      const stageTerms = { ...(kgPerMetre !== undefined ? { kgPerMetre } : {}), ...(lossPercent !== undefined ? { lossPercent } : {}), ...(values.intermediate === true ? { intermediate: true } : {}), ...(deliverable && deliverTo ? { deliverToSupplierId: deliverTo } : {}) };
      const command: MistCommand = { type: 'fulfillment.procurement.save', payload: { ...(p ? { id: p.id } : {}), orderId: source.orderId, lineId: source.lineId, kind, ...(kind === 'material' ? { materialKind } : {}), ...(Object.keys(stageTerms).length ? { stageTerms } : {}), ...(kind === 'material' && values.iqcRequired === true ? { iqcRequired: true } : {}), supplierId: supplier.id, supplier: supplier.name, description: text(values, 'description'), quantity: number(values, 'quantity'), unit: text(values, 'unit'), price: number(values, 'price'), currency: text(values, 'currency'), due: dueVal, terms: text(values, 'terms'), destination: text(values, 'destination'), note: text(values, 'note'), fileIds: p?.fileIds || [] } };
      const epoch = opEpochRef.current;
      const expectedScope = scopeRef.current;
      const saved = await (p ? runWithChecked(command, checked.revision, snap) : runWithLock(command, snap));
      const id = String(saved?.result?.id || p?.id || '');
      if (id && isCurrentOp(epoch, expectedScope)) { setPicked(id); setEntryChoice(text(values, 'kind') === 'processing' ? 'processing' : 'purchase'); }
    },
    };
  };
  const sendSpec = (p: FulfillmentPurchase): ModuleEditorSpec => {
    const snap = revLock.capture();
    let selfUploaded = 0;
    return { title: '登记批准合同线下发出', submitLabel: '登记发出', onFilesUploaded: count => { if (revLock.isCurrent(snap.scope, snap.epoch) && count > 0) selfUploaded += count; }, fields: [field('at', '实际发出时间', 'datetime-local'), field('evidence', '发出方式与依据', 'textarea'), field('files', '发出的合同 / 回签件', 'files', false)], initialValues: { at: localNow(), evidence: '', files: '' }, submit: values => {
      const rawAt = text(values, 'at').trim();
      if (parseStrictBusinessInstant(rawAt) === null) throw new Error('实际发出时间格式无效');
      const atIso = businessInputInstant(rawAt);
      const atMs = parseStrictBusinessInstant(atIso);
      if (atMs === null) throw new Error('实际发出时间格式无效');
      if (atMs > businessNow().getTime() + 5 * 60 * 1000) throw new Error('实际发出时间不能晚于当前时间');
      return runWithLock({ type: 'fulfillment.procurement.send', payload: { id: p.id, at: atIso, evidence: text(values, 'evidence'), fileIds: moduleFileIds(values.files) } }, advanceUploadLock(snap, selfUploaded));
    } };
  };
  const confirmSpec = (p: FulfillmentPurchase): ModuleEditorSpec => {
    const snap = revLock.capture();
    let selfUploaded = 0;
    return { title: '登记供应商线下确认', submitLabel: '登记确认', onFilesUploaded: count => { if (revLock.isCurrent(snap.scope, snap.epoch) && count > 0) selfUploaded += count; }, fields: [field('at', '实际确认时间', 'datetime-local'), field('confirmedDue', '确认交期', 'date'), field('evidence', '供应商确认依据', 'textarea'), { ...field('dueChangeReason', '交期变更原因', 'textarea', false), hint: '确认交期与合同不同时填写' }, field('files', '供应商回签 / 确认件', 'files', false)], initialValues: { at: localNow(), confirmedDue: p.due, evidence: '', dueChangeReason: '', files: '' }, submit: values => {
      const rawAt = text(values, 'at').trim();
      if (parseStrictBusinessInstant(rawAt) === null) throw new Error('实际确认时间格式无效');
      const atIso = businessInputInstant(rawAt);
      const atMs = parseStrictBusinessInstant(atIso);
      if (atMs === null) throw new Error('实际确认时间格式无效');
      if (atMs > businessNow().getTime() + 5 * 60 * 1000) throw new Error('实际确认时间不能晚于当前时间');
      const confirmedDue = text(values, 'confirmedDue');
      if (!isCalendarDay(confirmedDue)) throw new Error('确认交期须为有效日期（YYYY-MM-DD）');
      return runWithLock({ type: 'fulfillment.procurement.confirm', payload: { id: p.id, at: atIso, confirmedDue, evidence: text(values, 'evidence'), ...(confirmedDue !== p.due ? { dueChangeReason: text(values, 'dueChangeReason') } : {}), fileIds: moduleFileIds(values.files) } }, advanceUploadLock(snap, selfUploaded));
    } };
  };
  const isSupplierHostedWh = (w?: { supplierId?: string; custodian?: string } | null) => Boolean(w && (w.supplierId || w.custodian === 'supplier'));
  const maskProcWhName = (w?: { name: string; supplierId?: string; custodian?: string } | null) => !w ? '' : (isSupplierHostedWh(w) && !canReadSuppliers ? uiText('已隐藏') : w.name);
  const maskProcLocation = (loc?: string | null, dest?: string, extraFactory?: string | null) => {
    const raw = (loc || '').trim();
    if (!raw) return '';
    if (!canReadSuppliers && dest === 'supplier') return uiText('已隐藏');
    const locMasked = canReadSuppliers ? raw : maskSupplierLocation(raw, state, canReadSuppliers, { factory: extraFactory });
    return locMasked === uiText('已隐藏') || locMasked === '已隐藏' ? locMasked : maskProcText(locMasked);
  };
  const sendWarehouseSpec = (p: FulfillmentPurchase): ModuleEditorSpec => {
    const snap = revLock.capture();
    const liveWarehouseOptions = () => {
      const liveState = liveStateRef.current;
      const liveCanReadSup = canReadSuppliersRef.current;
      return [
        emptyOption,
        ...(liveState?.fulfillment.warehouses || []).filter(w => w.active).map(w => ({
          value: w.id,
          label: `${w.code} · ${(isSupplierHostedWh(w) && !liveCanReadSup ? uiText('已隐藏') : w.name)}`,
          preserveLabel: true,
        })),
      ];
    };
    const initialWarehouses = liveWarehouseOptions().slice(1);
    return {
      title: '发往仓库', submitLabel: '确认发往仓库',
      fields: [
        { ...field('warehouseId', '目标仓库', 'select', true, [emptyOption, ...initialWarehouses]), optionsOf: liveWarehouseOptions },
        field('quantity', uiUnit(p.unit) ? `发往仓库数量（${uiUnit(p.unit)}）` : '发往仓库数量', 'number'),
        field('evidence', '发往仓库依据', 'textarea'),
      ],
      initialValues: { warehouseId: initialWarehouses.length === 1 ? initialWarehouses[0].value : '', quantity: Math.max(0, round(p.quantity - p.received)), evidence: '' },
      submit: values => runWithLock({ type: 'fulfillment.procurement.sendWarehouse', payload: { id: p.id, warehouseId: text(values, 'warehouseId'), quantity: number(values, 'quantity'), evidence: text(values, 'evidence') } }, snap),
    };
  };
  const receiveSpec = (p: FulfillmentPurchase): ModuleEditorSpec => {
    const snap = revLock.capture();
    let selfUploaded = 0;
    const scopedTargets=workspace?.materialDeliveryTargets?.[p.id];
    const linked = scopedTargets!==undefined || !!state && materialDeliveryRequired(state, p.id), targets = (scopedTargets??(linked?materialDeliveryTargets(state!,p.id):[])).map(target=>target.blocker?{...target,label:`${target.label} · ${target.blocker}`} : target);
    // Dyed/finished fabric is physical goods: it can enter our warehouse or go straight on; garment processing stays a service handover.
    const fabricProcessing = p.kind === 'processing' && p.domain === 'fabric';
    const liveWarehouseOptions = () => {
      const liveState = liveStateRef.current;
      const liveCanReadSup = canReadSuppliersRef.current;
      return [
        emptyOption,
        ...(liveState?.fulfillment.warehouses || []).filter(w => w.active).map(w => ({
          value: w.id,
          label: `${w.code} · ${(isSupplierHostedWh(w) && !liveCanReadSup ? uiText('已隐藏') : w.name)}`,
          preserveLabel: true,
        })),
      ];
    };
    const livePendingTransferOptions = () => {
      const liveState = liveStateRef.current;
      const liveCanReadSup = canReadSuppliersRef.current;
      const livePurchase = liveState?.fulfillment.purchases.find(x => x.id === p.id) || p;
      return [
        emptyOption,
        ...(livePurchase.warehouseTransfers || []).flatMap(t => {
          const used = (liveState?.fulfillment.receipts || []).filter(r => r.purchaseId === p.id && !r.reversed && r.factoryTransferId === t.id).reduce((n, r) => round(n + r.quantity + r.rejected), 0);
          const left = round(t.quantity - used);
          if (left <= 0) return [];
          const whObj = liveState?.fulfillment.warehouses.find(w => w.id === t.warehouseId);
          const wh = whObj ? (isSupplierHostedWh(whObj) && !liveCanReadSup ? uiText('已隐藏') : whObj.name) : t.warehouseId;
          return [{ value: t.id, label: `${wh} · ${uiText('在途')} ${left} ${uiUnit(p.unit)} · ${t.evidence}`, preserveLabel: true }];
        }),
      ];
    };
    const warehouses = (state?.fulfillment.warehouses || []).filter(w => w.active).map(w => ({ value: w.id, label: `${w.code} · ${maskProcWhName(w)}`, preserveLabel: true })), inWarehouse = { key: 'destination', values: ['warehouse'] };
    const pendingTransfers = (p.warehouseTransfers || []).flatMap(t => {
      const used = (state?.fulfillment.receipts || []).filter(r => r.purchaseId === p.id && !r.reversed && r.factoryTransferId === t.id).reduce((n, r) => round(n + r.quantity + r.rejected), 0);
      const left = round(t.quantity - used);
      if (left <= 0) return [];
      const whObj = state?.fulfillment.warehouses.find(w => w.id === t.warehouseId);
      const wh = whObj ? maskProcWhName(whObj) : t.warehouseId;
      return [{ value: t.id, label: `${wh} · ${uiText('在途')} ${left} ${uiUnit(p.unit)} · ${t.evidence}`, preserveLabel: true, warehouseId: t.warehouseId, left }];
    });
    const destinations = p.kind === 'processing' && !fabricProcessing ? [{ value: 'supplier', label: '加工服务交付' }, { value: 'warehouse', label: '成品入我方仓库' }] : [{ value: 'warehouse', label: '入我方仓库' }, { value: 'supplier', label: fabricProcessing && !linked ? '加工厂直送客户或指定地点' : p.kind === 'finished' && !linked ? '工厂或指定地点交接' : fabricProcessing ? '直送下一道加工厂' : '供应商直送加工方' }];
    const safeInitialLocation = (() => {
      const raw = (p.destination || '').trim();
      if (!raw) return p.destination;
      const locMasked = canReadSuppliers ? raw : maskSupplierLocation(raw, state, canReadSuppliers, { factory: p.supplier });
      if (!locMasked || locMasked === uiText('已隐藏') || locMasked === '已隐藏') return '';
      const cleaned = maskProcText(locMasked);
      return !cleaned || cleaned !== raw ? '' : p.destination;
    })();
    return { title: p.kind === 'processing' ? '登记加工回交' : p.kind === 'finished' && !linked ? '登记成品交接' : '登记收料', submitLabel: '登记本次交付',
      onFilesUploaded: count => { if (revLock.isCurrent(snap.scope, snap.epoch) && count > 0) selfUploaded += count; },
      issue:values=>text(values,'destination')==='supplier'?targets.find(target=>target.value===text(values,'targetProductionId'))?.blocker||'':'',
      fields: [field('quantity', uiUnit(p.unit) ? `接收数量（${uiUnit(p.unit)}）` : '接收数量', 'number'), field('rejected', uiUnit(p.unit) ? `拒收数量（${uiUnit(p.unit)}）` : '拒收数量', 'number'), field('destination', '交付路径', 'select', true, destinations), ...(linked ? [field('targetProductionId', '直送加工单', 'select', false, [emptyOption, ...targets])] : []),
        ...(pendingTransfers.length ? [{ ...field('factoryTransferId', '对应工厂发仓在途', 'select', false, [emptyOption, ...pendingTransfers.map(t => ({ value: t.value, label: t.label, preserveLabel: true }))]), optionsOf: livePendingTransferOptions, when: inWarehouse }] : []),
        ...(warehouses.length ? [{ ...field('warehouseId', '入库仓库', 'select', true, [emptyOption, ...warehouses]), optionsOf: liveWarehouseOptions, when: inWarehouse }] : []), field('location', '实际交接地点'), field('date', '实际交付日', 'date'),
        ...(p.domain === 'fabric' ? [{ ...field('dyeLot', '缸号', 'text', false), when: inWarehouse }, { ...field('shade', '色号', 'text', false), when: inWarehouse }, { ...field('rolls', '码单（逐卷明细）', 'rolls', false), syncQuantityKey: 'quantity', when: inWarehouse }] : []),
        field('evidence', '点数与交接依据', 'textarea'), field('files', '送货单 / 码单', 'files', false),
        ...(p.kind === 'material' && p.iqcRequired === true ? [{ ...field('contact', '现场联系人', 'text', false), when: inWarehouse }] : [])],
      initialValues: { quantity: pendingTransfers.length === 1 ? pendingTransfers[0].left : Math.max(0, round(p.quantity - p.received)), rejected: 0, destination: (p.kind === 'processing' && !fabricProcessing) || (!!p.stageTerms?.deliverToSupplierId && linked && targets.length > 0) ? 'supplier' : 'warehouse', location: safeInitialLocation, date: today(), evidence: '', files: '', contact: '', targetProductionId: targets.length === 1 ? targets[0].value : '', factoryTransferId: pendingTransfers.length === 1 ? pendingTransfers[0].value : '', warehouseId: pendingTransfers.length === 1 ? pendingTransfers[0].warehouseId : warehouses.length === 1 ? warehouses[0].value : '', dyeLot: '', shade: '', rolls: '' },
      derive: (key, value, all) => {
        const warehouseName = (id: string) => {
          const found = state?.fulfillment.warehouses.find(w => w.id === id);
          if (!found) return '';
          if (isSupplierHostedWh(found) && !session.hasPermission('suppliers:read')) return '';
          return found.name;
        };
        if (key === 'factoryTransferId') {
          const transfer = pendingTransfers.find(item => item.value === String(value || ''));
          if (transfer) {
            return {
              warehouseId: transfer.warehouseId,
              location: warehouseName(transfer.warehouseId) || safeInitialLocation || '',
              quantity: transfer.left,
            };
          }
          return {};
        }
        if (key === 'destination') {
          if (value === 'warehouse') {
            const wh = warehouseName(String(all.warehouseId || '')) || (warehouses.length === 1 ? warehouseName(warehouses[0].value) : '');
            return wh ? { location: wh } : {};
          }
          const supLoc = session.hasPermission('suppliers:read') && p.supplier && p.supplier !== '已隐藏' ? p.supplier : '';
          return { location: supLoc || safeInitialLocation || '' };
        }
        if (key === 'warehouseId') {
          const wh = warehouseName(String(value || ''));
          return wh ? { location: wh } : {};
        }
        return {};
      },
      submit: values => {
        if (deliveryOnHold(liveSource.current.state, p)) throw new Error('生产分支已暂停');
        const rawQty = String(values.quantity ?? '').trim();
        const rawRej = String(values.rejected ?? '').trim();
        const quantity = rawQty === '' ? 0 : Number(rawQty), rejected = rawRej === '' ? 0 : Number(rawRej), destination = text(values, 'destination') as 'warehouse' | 'supplier';
        if (!Number.isFinite(quantity) || !Number.isFinite(rejected) || quantity < 0 || rejected < 0) throw new Error('接收数量与拒收数量须为非负有效数字');
        if (quantity === 0 && rejected === 0) throw new Error('接收数量与拒收数量不能同时为 0');
        if (quantity > 0 && !/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty)) throw new Error('接收数量最多支持四位小数');
        if (rejected > 0 && !/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawRej)) throw new Error('拒收数量最多支持四位小数');
        const receiveDate = text(values, 'date');
        if (!isCalendarDay(receiveDate) || receiveDate > today()) throw new Error('实际交付日不能晚于今天');
        for (const [value,label] of [[quantity,'接收数量'],[rejected,'拒收数量']] as const) {
          const problem=garmentDeliveryQuantityProblem({type:p.domain},p.kind,value,label);if(problem)throw new Error(problem);
        }
        if (linked && destination === 'supplier' && quantity > 0 && !text(values, 'targetProductionId')) throw new Error('请选择直送加工单');
        const payload = { id: p.id, quantity, rejected, location: text(values, 'location'), date: receiveDate, evidence: text(values, 'evidence'), fileIds: moduleFileIds(values.files) };
        const rolls = destination === 'warehouse' ? parseRolls(text(values, 'rolls')) : undefined;
        const transferId = destination === 'warehouse' ? text(values, 'factoryTransferId') : '';
        const lot = destination !== 'warehouse' ? {} : { ...(transferId ? { factoryTransferId: transferId } : {}), ...(text(values, 'warehouseId') ? { warehouseId: text(values, 'warehouseId') } : {}), ...(text(values, 'dyeLot').trim() ? { dyeLot: text(values, 'dyeLot').trim() } : {}), ...(text(values, 'shade').trim() ? { shade: text(values, 'shade').trim() } : {}), ...(rolls ? { rolls } : {}) };
        const effectiveSnap = advanceUploadLock(snap, selfUploaded);
        const resetUpload = () => { selfUploaded = 0; };
        return linked && destination === 'supplier' && quantity > 0 ? runWithLock({ type: 'fulfillment.materials.deliver', payload: { ...payload, ...deliveryTargetPayload(text(values, 'targetProductionId')) } }, effectiveSnap, undefined, resetUpload) : runWithLock({ type: 'fulfillment.procurement.receive', payload: { ...payload, destination, ...lot, ...(destination === 'warehouse' && text(values, 'contact').trim() ? { contact: text(values, 'contact').trim() } : {}) } }, effectiveSnap, undefined, resetUpload);
      },
    };
  };
  const rejectReceivedSpec = (p: FulfillmentPurchase, r: FulfillmentReceipt): ModuleEditorSpec => {
    const snap = revLock.capture();
    const stock = state?.fulfillment.stock.find(row => row.receiptId === r.id && row.purchaseId === p.id);
    const positions = stock ? fulfillmentPositions(stock) : [];
    return { title: '收货后转为拒收', submitLabel: '确认拒收',
      fields: [{ ...field('quantity', uiUnit(p.unit) ? `转拒收数量（${uiUnit(p.unit)}）` : '转拒收数量', 'number'), min: 0.0001 }, ...(positions.length > 1 ? [field('sourceLocation', '原库存位置', 'select', true, [emptyOption, ...positions.map(row => ({ value: row.location, label: `${maskProcLocation(row.location, undefined, p.supplier) || uiText('位置未记录')} · ${row.available} ${uiUnit(p.unit)}`.trim(), preserveLabel: true }))])] : []), field('location', '拒收货物位置'), field('evidence', '拒收依据', 'textarea')],
      initialValues: { quantity: Math.min(r.quantity, stock?.available || 0, Math.max(0, round(p.received - p.quantity))) || '', sourceLocation: '', location: '', evidence: '' },
      submit: values => {const quantity=number(values,'quantity'),problem=garmentDeliveryQuantityProblem({type:p.domain},p.kind,quantity,'转拒收数量');if(problem)throw new Error(problem);return runWithLock({ type: 'fulfillment.procurement.rejectReceived', payload: { receiptId: r.id, quantity, location: text(values, 'location'), evidence: text(values, 'evidence'), ...(positions.length > 1 ? { sourceLocation: text(values, 'sourceLocation') } : {}) } }, snap);} };
  };
  const returnSpec = (p: FulfillmentPurchase, r: FulfillmentReceipt): ModuleEditorSpec => {
    const snap = revLock.capture();
    const baseline = stableJson({ purchaseState: p.state, receipt: r });
    const freightPositive = (values: ModuleValues) => {
      const raw = String(values.freight ?? '').trim();
      const n = raw === '' ? 0 : Number(raw);
      return Number.isFinite(n) && n > 0;
    };
    return {
      title: '登记拒收货物退换', submitLabel: '登记退换',
      fields: [
        { ...field('quantity', uiUnit(p.unit) ? `退回数量（${uiUnit(p.unit)}）` : '退回数量', 'number'), min: 0.0001 },
        field('disposition', '供应商处理', 'select', true, [{ value: 'replace', label: '供应商补发（补货另行收货）' }, { value: 'noReplace', label: '不再补发' }]),
        field('date', '退回日期', 'date'),
        field('returnNo', '退货单号', 'text', false),
        { ...field('freight', `退货运费（${p.currency}）`, 'number', false), min: 0 },
        { ...field('freightBy', '运费承担', 'select', false, [emptyOption, { value: 'supplier', label: '供应商承担' }, { value: 'us', label: '我方承担' }]), requiredIf: freightPositive },
        { ...field('deduction', `扣款金额（${p.currency}）`, 'number', false), min: 0 },
        field('evidence', '供应商确认依据', 'textarea'),
      ],
      initialValues: { quantity: round(r.rejected - receiptReturnedQuantity(r)), disposition: 'replace', date: today(), returnNo: '', freight: '', freightBy: '', deduction: '', evidence: '' },
      submit: values => {
        const checked = liveSource.current;
        const currentPurchase = checked.state?.fulfillment.purchases.find(row => row.id === p.id);
        const currentReceipt = checked.state?.fulfillment.receipts.find(row => row.id === r.id);
        if (!currentPurchase || !currentReceipt || stableJson({ purchaseState: currentPurchase.state, receipt: currentReceipt }) !== baseline) {
          throw new Error('单据已更新，请重新打开后核对');
        }
        const rawQty = String(values.quantity ?? '').trim();
        if (!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty) || !(Number(rawQty) > 0)) throw new Error('退回数量须为正数且最多四位小数');
        const quantity = Number(rawQty), problem = garmentDeliveryQuantityProblem({ type: p.domain }, p.kind, quantity, '退换数量');
        if (problem) throw new Error(problem);
        const maxReturnable = round(currentReceipt.rejected - receiptReturnedQuantity(currentReceipt));
        if (Math.round(quantity * 10000) > Math.round(maxReturnable * 10000)) throw new Error('退回数量不能超过当前可退拒收数量');
        const returnDate = text(values, 'date');
        if (!isCalendarDay(returnDate) || returnDate > today()) throw new Error('退回日期不能晚于今天');
        if (currentReceipt.date && isCalendarDay(currentReceipt.date) && returnDate < currentReceipt.date) throw new Error('退回日期不能早于收货日期');
        const freightRaw = String(values.freight ?? '').trim(), deductionRaw = String(values.deduction ?? '').trim();
        if (freightRaw !== '' && !/^\d{1,12}(\.\d{1,2})?$/.test(freightRaw)) throw new Error('退货运费须为非负有效数字（最多两位小数）');
        if (deductionRaw !== '' && !/^\d{1,12}(\.\d{1,2})?$/.test(deductionRaw)) throw new Error('扣款金额须为非负有效数字（最多两位小数）');
        const freight = freightRaw === '' ? 0 : Number(freightRaw);
        const deduction = deductionRaw === '' ? 0 : Number(deductionRaw);
        if (!Number.isFinite(freight) || freight < 0) throw new Error('退货运费不能为负数');
        if (!Number.isFinite(deduction) || deduction < 0) throw new Error('扣款金额不能为负数');
        const freightBy = text(values, 'freightBy');
        if (freight > 0 && freightBy !== 'supplier' && freightBy !== 'us') throw new Error('请填写运费承担');
        const returnNo = text(values, 'returnNo').trim();
        const command: MistCommand = {
          type: 'fulfillment.procurement.return',
          payload: {
            receiptId: r.id,
            quantity,
            disposition: text(values, 'disposition') as FulfillmentReceiptReturn['disposition'],
            date: returnDate,
            evidence: text(values, 'evidence'),
            ...(returnNo ? { returnNo } : {}),
            ...(freight > 0 ? { freight, freightBy: freightBy as 'supplier' | 'us' } : {}),
            ...(deduction > 0 ? { deduction } : {}),
          },
        };
        return runWithChecked(command, checked.revision, snap);
      },
    };
  };
  const returnReverseSpec = (p: FulfillmentPurchase, r: FulfillmentReceipt, row: FulfillmentReceiptReturn): ModuleEditorSpec => {
    const snap = revLock.capture();
    return { title: '冲回退换登记', description: `${row.date} 退回 ${row.quantity} ${p.unit}（${row.disposition === 'replace' ? '供应商补发' : '不再补发'}）。原记录保留并标记已冲回。`, submitLabel: '确认冲回',
      fields: [field('reason', '冲回原因', 'textarea')], initialValues: { reason: '' }, submit: values => runWithLock({ type: 'fulfillment.procurement.return.reverse', payload: { receiptId: r.id, returnId: row.id, reason: text(values, 'reason') } }, snap) };
  };
  const reverseReceiptSpec = (p: FulfillmentPurchase, r: FulfillmentReceipt): ModuleEditorSpec => {
    const snap = revLock.capture();
    return { title: '冲回误登记交付', description: `${r.date} · 实收 ${r.quantity} / 拒收 ${r.rejected} ${p.unit}（${maskProcLocation(r.location, r.destination)}）。原记录保留并标记已冲回。`, submitLabel: '确认冲回',
      fields: [field('reason', '冲回原因', 'textarea')], initialValues: { reason: '' }, submit: values => runWithLock({ type: 'fulfillment.procurement.receive.reverse', payload: { receiptId: r.id, reason: text(values, 'reason') } }, snap) };
  };
  const cancelSpec = (p: FulfillmentPurchase): ModuleEditorSpec => {
    const snap = revLock.capture();
    const isDraft = p.state === 'draft' || p.state === 'rejected';
    const source=state?purchaseClosureSource(state,p,day):'';
    const prepayRes = state ? safePurchasePrepaymentReadback(state, p.id) : null;
    const r = prepayRes?.data ?? null, prepaid = isDraft || prepayRes?.error ? 0 : (r?.available || 0), targets = state && prepaid > 0 ? prepaymentTransferTargets(state, p.id).filter(t => { const tp = state.fulfillment.purchases.find(x => x.id === t.id); return Boolean(tp && isPurchaseGroupWritable(tp)); }) : [];
    const amount = prepaid.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + p.currency;
    return { title: isDraft ? '作废草稿' : '取消合同', description: isDraft ? `${p.code} · ${maskSupplierName(p.supplier)}。作废后移出在手草稿并保留记录，不再采购。` : `${p.code} · ${maskSupplierName(p.supplier)}。只适用于还没收货、没有结算和票据的合同；取消后不恢复，需要时重新建单。${prepaid > 0 ? `已付预付 ${amount}，须选择让工厂退款（到账前算待退回），或转抵到这家工厂的其他合同。` : ''}`, submitLabel: isDraft ? '确认作废' : '确认取消',
      fields: [field('reason', isDraft ? '作废原因' : '取消原因与工厂确认依据', 'textarea'), ...(prepaid > 0 ? [field('prepayment', '已付预付怎么处理', 'select', true, [{ value: 'refund', label: `让工厂退款 ${amount}` }, ...(targets.length ? [{ value: 'transfer', label: '转抵到这家工厂的其他合同' }] : [])]), ...(targets.length ? [{ ...field('target', '转抵合同（选转抵时填写）', 'select', false, [{ value: '', label: '不转抵' }, ...targets.map(t => ({ value: t.id, label: `${t.code} · ${maskProcText(t.description)}`, preserveLabel: true }))]) }] : [])] : [])],
      initialValues: { reason: '', prepayment: 'refund', target: '' },
      submit: values => {
        const checked=liveSource.current,current=checked.state?.fulfillment.purchases.find(row=>row.id===p.id);
        if(!current||!checked.state||purchaseClosureSource(checked.state,current,day)!==source)throw new Error('采购合同已更新，请重新打开后核对');
        const command:MistCommand={type:'payable.purchase.cancel',payload:{purchaseId:p.id,reason:text(values,'reason'),...(prepaid>0?{prepayment:text(values,'prepayment') as 'refund'|'transfer',...(text(values,'prepayment')==='transfer'?{targetPurchaseId:text(values,'target')}:{})}:{})}};
        return runWithChecked(command,checked.revision,snap);
      } };
  };
  const transferSpec = (p: FulfillmentPurchase): ModuleEditorSpec => {
    const snap = revLock.capture();
    const source=state?purchaseClosureSource(state,p,day):'';
    const prepayRes = state ? safePurchasePrepaymentReadback(state, p.id) : null;
    const prepaid = prepayRes && !prepayRes.error ? prepayRes.data.available : 0;
    const buildTransferSupplierOptions = () => {
      const liveState = liveSource.current.state;
      const liveCanSup = canReadSuppliersRef.current;
      const curDay = today();
      const opts = !liveCanSup ? [] : (liveState?.market.suppliers || []).filter(s => s.id !== p.supplierId && !productionSupplierUnavailableReason(s, curDay) && !(liveState && relationHoldReason(liveState, { supplierId: s.id }, !liveCanSup)) && !(liveState && supplierRelationArchivedReason(liveState, s.id, !liveCanSup))).map(s => ({ value: s.id, label: `${s.name} · ${s.type}`, preserveLabel: true }));
      return [emptyOption, ...opts];
    };
    return { title: '转给其他供应商', submitLabel: '确认转移',
      description: `${p.code} · ${maskSupplierName(p.supplier)} · ${p.quantity} ${p.unit}。原合同按“未执行即取消”办理${prepaid > 0 ? `，已付预付 ${prepaid.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${p.currency} 由原供应商退回` : ''}${state?.productions.some(j => j.sourcePurchaseId === p.id && !j.closed) ? '，对应生产分支关闭（样品与 QC 记录保留）' : ''}；同时按新供应商报价生成采购草稿，须重新提交审批、线下发出并取得供应商确认。请先取得原供应商同意取消的书面确认。`,
      fields: [{ ...field('supplierId', '新供应商', 'select', true, buildTransferSupplierOptions()), optionsOf: buildTransferSupplierOptions }, { ...field('price', uiUnit(p.unit) ? ui`新单价（每${uiUnit(p.unit)}）` : uiText('新单价'), 'number'), min: 0.0001 }, choiceField('currency', '币种', CURRENCIES, true, true), field('due', '新供应商交期', 'date'), choiceField('terms', '付款条件', SUPPLIER_PAYMENT_TERMS), field('reason', '转移原因与原供应商确认依据', 'textarea')],
      initialValues: { supplierId: '', price: p.price, currency: p.currency, due: p.due, terms: p.terms, reason: '' },
      submit: async values => {
        if (!canReadSuppliersRef.current) throw new Error('需要供应商档案查看权限');
        const checked=liveSource.current,current=checked.state?.fulfillment.purchases.find(row=>row.id===p.id);
        if(!current||!checked.state||purchaseClosureSource(checked.state,current,day)!==source)throw new Error('采购合同已更新，请重新打开后核对');
        const targetSupplierId = text(values, 'supplierId');
        const targetSupplier = checked.state.market.suppliers.find(s => s.id === targetSupplierId);
        if (!targetSupplier || targetSupplier.id === current.supplierId) throw new Error('请选择有效的新供应商');
        const unavail = productionSupplierUnavailableReason(targetSupplier, today());
        if (unavail) throw new Error(unavail);
        const held = relationHoldReason(checked.state, { supplierId: targetSupplier.id }, !canReadSuppliersRef.current);
        if (held) throw new Error(held);
        const archived = supplierRelationArchivedReason(checked.state, targetSupplier.id, !canReadSuppliersRef.current);
        if (archived) throw new Error(archived);
        const currencyProblem = procurementCurrencyProblem(targetSupplier, text(values, 'currency'), !canReadSuppliersRef.current);
        if (currencyProblem) throw new Error(currencyProblem);
        const rawPrice = String(values.price ?? '').trim();
        if (!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawPrice) || !(Number(rawPrice) > 0)) throw new Error('新单价须为正数且最多四位小数');
        const parsedPrice = Number(rawPrice);
        purchaseLineAmountMinor(current.quantity, parsedPrice);
        const transferDue = text(values, 'due');
        if (!isCalendarDay(transferDue)) throw new Error('新供应商交期须为有效日期（YYYY-MM-DD）');
        const command:MistCommand={type:'sourcing.purchase.transfer',payload:{purchaseId:p.id,supplierId:targetSupplier.id,price:parsedPrice,currency:text(values,'currency'),due:transferDue,terms:text(values,'terms'),reason:text(values,'reason')}};
        const epoch = opEpochRef.current;
        const expectedScope = scopeRef.current;
        const r=await runWithChecked(command,checked.revision,snap);const id=String((r.result as {id?:string}).id||'');if(id&&isCurrentOp(epoch,expectedScope))go('procurement',id);
      } };
  };
  // sup11：已批准合同变更数量、单价或交期，审批通过后生效。
  const amendSpec = (p: FulfillmentPurchase): ModuleEditorSpec => {
    const snap = revLock.capture();
    let selfUploaded = 0;
    const baseline=stableJson(p);
    return { title: `变更合同 ${p.code}`, submitLabel: '提交审批',
    fields: [{ ...field('quantity', uiUnit(p.unit) ? `数量（${uiUnit(p.unit)}）` : '数量', 'number'), min: 0.0001 }, field('price', `单价（${p.currency}）`, 'number'), field('due', '交期', 'date'), field('reason', '变更原因', 'textarea'), field('evidence', '供应商同意依据', 'textarea'), field('files', '供应商确认件', 'files', false)],
    initialValues: { quantity: p.quantity, price: p.price, due: p.due, reason: '', evidence: '', files: '' },
    onFilesUploaded: count => { selfUploaded += count; },
    submit: values => {
      const checked=liveSource.current,current=checked.state?.fulfillment.purchases.find(row=>row.id===p.id);
      if(!current||stableJson(current)!==baseline)throw new Error('采购合同已更新，请重新打开后核对');
      const checkedRev = validRevision(checked.revision);
      const baseRev = checkedRev !== undefined && snap.expectedRevision !== undefined
        ? Math.max(checkedRev, snap.expectedRevision)
        : (checkedRev ?? snap.expectedRevision);
      if (baseRev !== undefined) snap.expectedRevision = baseRev;
      advanceUploadLock(snap, selfUploaded);
      const rawQty = String(values.quantity ?? '').trim();
      const rawPrice = String(values.price ?? '').trim();
      if (!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty) || !(Number(rawQty) > 0)) throw new Error('变更数量须为正数且最多四位小数');
      if (!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawPrice) || !(Number(rawPrice) > 0)) throw new Error('变更单价须为正数且最多四位小数');
      const parsedQty = Number(rawQty), parsedPrice = Number(rawPrice);
      purchaseLineAmountMinor(parsedQty, parsedPrice);
      const amendDue = text(values, 'due');
      if (!isCalendarDay(amendDue)) throw new Error('交期须为有效日期（YYYY-MM-DD）');
      const command:MistCommand={ type: 'fulfillment.procurement.amend', payload: { id: p.id, quantity: parsedQty, price: parsedPrice, due: amendDue, reason: text(values, 'reason'), evidence: text(values, 'evidence'), fileIds: moduleFileIds(values.files) } };
      return runWithChecked(command,snap.expectedRevision ?? checked.revision,snap,undefined,()=>{ selfUploaded = 0; });
    } };
  };
  const decideSpec = (p: FulfillmentPurchase, decision: 'approved' | 'rejected'): ProcurementEditorSpec => {
    const snap = revLock.capture();
    return { approvalFor:p.id, title: decision === 'approved' ? '批准采购承诺' : '退回采购', submitLabel: decision === 'approved' ? '批准' : '退回修改', fields: [field('note', '审批意见', 'textarea'), ...(decision === 'approved' ? [signatureField()] : [])], initialValues: { note: '', signature: '' }, submit: async values => { const res = await runWithLock({ type: 'fulfillment.procurement.decide', payload: { id: p.id, decision, note: text(values, 'note') } }, snap, { signature: moduleSignature(values.signature) }); void reviews?.refresh(); return res; } };
  };

  const stageCount = (value: StageFilter) => stageCounts[value];
  const lineLabel = (p: FulfillmentPurchase) => procIndex.purchaseDerivedById.get(p.id)?.lineLabel ?? (state ? fulfillmentSourceLabel(state, { kind: 'orderLine', orderId: p.orderId, lineId: p.lineId }) : '');
  const columns: Column<FulfillmentPurchase>[] = [
    { key: 'code', header: ENTRY_LABEL[entry], width: 'minmax(200px,2.2fr)', render: p => { const d = procIndex.purchaseDerivedById.get(p.id), grpLen = d ? d.groupCount : state && p.groupId ? purchaseGroupMembers(state.fulfillment.purchases, p).length : 0; return <div className="mist-col" style={{ gap: 2 }}><span><Mono preserve>{p.code}</Mono> · {d ? d.displayName : maskProcText(state ? purchaseName(state, p) : p.description)}{grpLen > 1 && <> <Pill tone="accent">{ui`合单 ${p.groupCode || p.code} · ${grpLen} 项`}</Pill></>}</span><small className="mist-muted">{uiText(purchaseContent(p))} · {d ? d.lineLabel : maskProcText(lineLabel(p))}</small></div>; } },
    { key: 'supplier', header: '供应商', width: 'minmax(120px,1fr)', hideOnMobile: true, render: p => <div className="mist-col" style={{ gap: 2 }}><span>{maskSupplierName(p.supplier)}</span></div> },
    { key: 'due', header: '要求 / 承诺交期', width: '128px', hideOnMobile: true, render: p => { const d = procIndex.purchaseDerivedById.get(p.id); return <div className="mist-col" style={{ gap: 2 }}><span className={(d ? d.isOverdue : purchaseFlags(p, day).some(flag => flag.key === 'overdue')) ? 'mist-tone-bad' : undefined}>{p.due || uiText('未填')}</span><small className="mist-muted">{p.supplierConfirmation ? ui`承诺 ${p.supplierConfirmation.confirmedDue}` : uiText('供应商未确认')}</small></div>; } },
    { key: 'received', header: entry === 'processing' ? '累计回交' : '累计交付', width: '136px', align: 'right', hideOnMobile: true, render: p => { const d = procIndex.purchaseDerivedById.get(p.id), vFlags = d ? d.varianceFlags : purchaseFlags(p, day).filter(flag => flag.key === 'variance'); return <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span className="mist-num" style={{ whiteSpace: 'nowrap' }}>{p.received} / {p.quantity} {uiText(p.unit)}</span>{vFlags.map(flag => <small key={flag.key} className="mist-tone-bad">{uiText(flag.label)}</small>)}</div>; } },
    { key: 'state', header: '审批 / 阶段', width: '104px', render: p => { const st = procIndex.purchaseDerivedById.get(p.id)?.stage ?? purchaseStage(p); return <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}><Pill tone={p.state === 'approved' ? STAGE_TONE[st] : p.state === 'rejected' ? 'bad' : p.state === 'pending' ? 'warn' : 'neutral'}>{status[p.state]}</Pill>{p.state === 'approved' && <small className="mist-muted">{uiText(STAGE_LABEL[st])}</small>}</div>; } },
  ];
  const batchButton = can ? <Button icon={Layers} disabled={locked || !!blockedSource} title={uiText(blockedSource || undefined)} data-ai-guide="procurement.batch-create" data-ai-guide-label={uiText('合并多条建单')} onClick={() => setBatchOpen(true)}>{uiText('合并多条建单')}</Button> : undefined;
  const createButton = can ? <Button variant="primary" icon={Plus} disabled={locked || !!blockedSource} title={uiText(blockedSource || undefined)} data-ai-guide="procurement.create" data-ai-guide-label={ui`新建${uiText(ENTRY_LABEL[entry])}`} onClick={() => editor.open(purchaseSpec())}>{ui`新建${uiText(ENTRY_LABEL[entry])}`}</Button> : undefined;
  const empty = entryRows.length
    ? <EmptyState icon={SearchX} title={uiText("没有符合条件的单据")} description={uiText("换个关键词或清除筛选。")} action={<Button onClick={() => { setQuery(''); setStageFilter('all'); setFlagFilter('all'); }}>{uiText("清除筛选")}</Button>} />
    : <EmptyState icon={entry === 'processing' ? Workflow : ShoppingCart} title={sourceLine ? ui`本条目还没有${uiText(ENTRY_LABEL[entry])}` : ui`还没有${uiText(domain === 'fabric' ? '面料' : '成衣')}${uiText(ENTRY_LABEL[entry])}`} preserveTitle action={can ? <Button icon={Plus} disabled={locked || !!blockedSource} title={uiText(blockedSource || undefined)} onClick={() => editor.open(purchaseSpec())}>{ui`新建${uiText(ENTRY_LABEL[entry])}`}</Button> : undefined} />;
  const selectedWritable = selected ? isPurchaseGroupWritable(selected) : false;
  const detail = selected && state
    ? <PurchaseDetail purchase={selected} state={state} workspaceId={workspace?.id} incoming={Object.values(workspace?.scopedFabricAccess||{}).flatMap(a=>a.deliveries)} day={day} me={me} can={can && selectedWritable} canReadSuppliers={canReadSuppliers} canReadCustomers={canReadCustomers} maskText={maskProcText} canSeePrice={(can || session.hasPermission('reports:admin')) && !selected.priceMasked} canApprove={canApprove} inventory={session.hasPermission('inventory:read') && canInventory} finance={session.hasPermission('invoices:read')&&session.hasPermission('vouchers:read')} locked={locked}
        onEdit={() => editor.open(purchaseSpec(selected))}
        onSubmit={() => { const snap = revLock.capture(); void act(() => runWithLock({ type: 'fulfillment.procurement.submit', payload: { id: selected.id } }, snap), '已提交审批'); }}
        onWithdraw={() => { const snap = revLock.capture(); void act(() => runWithLock({ type: 'fulfillment.procurement.withdraw', payload: { id: selected.id } }, snap), '已撤回申请，可修改后重新提交'); }}
        onDecide={decision => setDialog(decideSpec(selected, decision))} onAmend={() => setDialog(amendSpec(selected))} onAmendWithdraw={id => { const snap = revLock.capture(); void act(() => runWithLock({ type: 'fulfillment.procurement.amend.withdraw', payload: { id } }, snap), '已撤回变更'); }}
        onSend={() => setDialog(sendSpec(selected))} onConfirm={() => setDialog(confirmSpec(selected))} onSendWarehouse={() => setDialog(sendWarehouseSpec(selected))} onReceive={() => setDialog(receiveSpec(selected))} onReverseReceipt={r => setDialog(reverseReceiptSpec(selected, r))} onRejectReceived={r => setDialog(rejectReceivedSpec(selected, r))}
        onReturn={r => setDialog(returnSpec(selected, r))} onReturnReverse={(r, row) => setDialog(returnReverseSpec(selected, r, row))}
        onDownload={() => {
          const snap = revLock.capture();
          const members = purchaseGroupMembers(state.fulfillment.purchases, selected);
          const customerPos = [...new Set(members.map(m => state.orders.find(o => o.id === m.orderId)?.governance?.contract.poNumber?.trim()).filter(Boolean) as string[])];
          const runGenerate = async (includeCustomerPo?: boolean) => {
            const receipt = await runWithLock({ type: 'fulfillment.procurement.document', payload: includeCustomerPo ? { id: selected.id, includeCustomerPo: true } : { id: selected.id } }, snap);
            const fileId = receipt.result.fileId;
            if (typeof fileId === 'string') await downloadFile({ id: fileId, name: `${selected.groupCode || selected.code}.pdf`, mimeType: 'application/pdf', size: 0, storageKey: '', createdAt: '' });
          };
          if (!customerPos.length) { void act(() => runGenerate(false), '采购单已生成'); return; }
          setDialog({
            title: members.length > 1 ? `生成合并${ENTRY_LABEL[entryOf(selected)]}` : `生成${ENTRY_LABEL[entryOf(selected)]}`,
            submitLabel: '生成并下载',
            fields: [{ ...field('includeCustomerPo', '在合同中显示客户 PO 号（供工厂包装唛头）', 'checkbox', false), hint: `来源客户 PO：${maskProcText(customerPos.join(' / '))}` }],
            initialValues: { includeCustomerPo: false },
            submit: async values => {
              if (locked || busyRef.current) throw new Error('正在处理其他操作，请稍后重试');
              const epoch = opEpochRef.current;
              busyRef.current = true;
              try {
                await runGenerate(values.includeCustomerPo === true);
              } finally {
                if (opEpochRef.current === epoch) busyRef.current = false;
              }
            },
          });
        }}
        onAttach={async added => {
          if (locked || busyRef.current) throw new Error('正在处理其他操作，请稍后重试关联附件');
          const epoch = opEpochRef.current;
          const targetId = selected.id;
          busyRef.current = true;
          try {
            return await attachFiles(root => root.fulfillment.purchases.find(row => row.id === targetId), (current, fileIds) => { if (!['draft', 'rejected'].includes(current.state)) throw new Error('采购已不在草稿状态，请重新打开后关联附件'); return { type: 'fulfillment.procurement.save', payload: { ...current, fileIds } }; }, added);
          } finally {
            if (opEpochRef.current === epoch) busyRef.current = false;
          }
        }}
        onInventory={canInventory ? () => go('inventory', undefined, { section: selected.id }) : undefined} onSupplier={canSuppliers && canReadSuppliers ? () => go('suppliers', selected.supplierId) : undefined}
        onProduction={canProduction ? (productionId, lineId) => go('production-board', undefined, { productionId, orderLineId: lineId }) : undefined}
        onQc={canQc ? (qcTaskId, lineId) => go('qc-workbench', qcTaskId, { orderLineId: lineId, section: 'incoming' }) : undefined}
        onShipping={canShipments && (can || session.hasPermission('orders:write') || session.hasPermission('shipments:write')) ? (orderId, customerId, lineId, domestic, productionId) => go('shipments', undefined, { section: domestic ? 'order:' + orderId : 'plans', customerId, orderLineId: lineId, ...(productionId ? { productionId } : {}) }) : undefined}
        onCancel={() => setDialog(cancelSpec(selected))}
        onDelete={() => {
          const snap = revLock.capture();
          const branchIds = new Set(state.productions.filter(b => b.sourcePurchaseId === selected.id).map(b => b.id));
          const qcCount = branchIds.size ? state.fulfillment.qcTasks.filter(t => t.source.kind === 'orderLine' && t.source.productionId && branchIds.has(t.source.productionId)).length : 0;
          setDialog({
            title: `删除已取消单据 ${selected.code}`,
            description: `${maskProcText(purchaseName(state, selected))} · ${qcCount ? `将一并清理关联的已关闭生产分支及 ${qcCount} 条 QC 记录，` : ''}删除后不可恢复。`,
            submitLabel: '确认删除',
            submitVariant: 'danger',
            fields: [],
            initialValues: {},
            submit: async () => {
              if (busyRef.current) throw new Error('正在处理其他操作，请稍候重试');
              const epoch = opEpochRef.current;
              const expectedScope = scopeRef.current;
              const targetId = selected.id;
              const targetCode = selected.code;
              busyRef.current = true;
              try {
                await runWithLock({ type: 'fulfillment.procurement.delete', payload: { id: targetId } }, snap);
                if (!isCurrentOp(epoch, expectedScope) || !revLock.isCurrent(snap.scope, snap.epoch)) return;
                setDialog(null); setPicked(null); setDrawer(false); toast(`已删除 ${targetCode}`);
              } finally {
                if (opEpochRef.current === epoch) busyRef.current = false;
              }
            },
          });
        }}
        onTransfer={() => setDialog(transferSpec(selected))} onOpenPurchase={id => go('procurement', id, route.detail ? { detail: route.detail } : undefined)} onPayables={() => { const plan = state.payables?.plans?.find(x => x.purchaseId === selected.id && (x.stage || 'prepayment') === 'prepayment'); go('payment-vouchers', plan?.id, { section: 'payables' }); }}
        canOpenPayables={session.canAccessView(AppView.PaymentVouchers)}
        onOpenPayableTarget={id => go('payment-vouchers', id, { section: 'payables' })}
        onSettle={canSettle && selectedWritable ? () => { settleLockRef.current = revLock.capture(); setSettleFailure(''); setSettlePurchaseId(selected.id); } : undefined} />
    : <EmptyState icon={entry === 'processing' ? Workflow : ShoppingCart} title={uiText(loading ? '正在读取采购' : '未选择单据')} compact />;

  const canSeePrice = can || session.hasPermission('reports:admin');
  const summary = selected && state ? (() => { const p = selected, d = procIndex.purchaseDerivedById.get(p.id), stage = d?.stage ?? purchaseStage(p), flags = (d?.flags ?? purchaseFlags(p, day)).filter(flag => flag.key !== 'returned');
    return <PreviewSummary openLabel={`打开${ENTRY_LABEL[entryOf(p)]}`} onOpen={() => full.open(p.id)} data={{
      code: p.code, status: <Pill tone={p.state === 'rejected' ? 'bad' : p.state === 'cancelled' ? 'neutral' : STAGE_TONE[stage]}>{uiText(p.state === 'rejected' ? '已退回' : p.state === 'cancelled' ? '已取消' : STAGE_LABEL[stage])}</Pill>,
      title: d ? d.displayName : maskProcText(purchaseName(state, p)), description: `${uiText(purchaseContent(p))} · ${d ? d.lineLabel : maskProcText(lineLabel(p))}`,
      facts: [
        { label: '供应商', value: maskSupplierName(p.supplier) }, { label: '数量', value: `${p.quantity} ${uiText(p.unit)}` },
        { label: '单价', value: canSeePrice && !p.priceMasked ? `${formatPurchaseUnitPrice(p.price)} ${p.currency}` : uiText('已隐藏') }, { label: '要求交期', value: p.due || uiText('未填') },
        { label: entryOf(p) === 'processing' ? '累计回交' : '累计交付', value: `${p.received} / ${p.quantity} ${uiText(p.unit)}` }, { label: '付款条件', value: maskProcText(p.terms) || uiText('未填') },
      ],
      extra: flags.length ? <div className="mist-row" style={{ flexWrap: 'wrap' }}>{flags.map(flag => <Pill key={flag.key} tone="bad">{uiText(flag.label)}</Pill>)}</div> : undefined,
    }} />; })() : null;
  const readOnlyBanner = !can ? <div className="mist-section"><Banner variant="status" tone="neutral" title={uiText("只读查看")} /></div> : null;
  const exportCount=rfqTab?rfqLedgerRows(state||undefined,domain,needle,route.orderLineId,canReadSuppliers,canReadCustomers).length:rows.length;
  const exportRfq=()=>{if(!state)return;const data=rfqLedgerExport(state,domain,needle,day,route.orderLineId,canSeePrice,canReadSuppliers,canReadCustomers);exportRecords(data.name,data.headers,data.rows);};
  // 新公司还没有可合作的供应商时，采购单无从选择供应商：在列表页给出去处，而不是让人填到一半才发现。
  const noSupplierBanner = can && state && !procIndex.hasAvailableSupplier ? <div className="mist-section"><Banner variant="status" tone="warn" title={uiText('还没有可下采购单的供应商')} actions={session.hasPermission('suppliers:write') && canSuppliers ? <Button onClick={() => go('suppliers')}>{uiText('去建立供应商')}</Button> : undefined}>{session.hasPermission('suppliers:write') && canSuppliers ? undefined : uiText('请业务负责人先建立供应商档案')}</Banner></div> : null;
  if (full.active && selected && state) return <ListDetailPage backLabel="采购管理" onBack={full.back} before={readOnlyBanner} after={<><ModuleEditorDialog spec={canDialog || saving ? dialog : null} onClose={() => setDialog(null)} />{settleDialog}</>}>{detail}</ListDetailPage>;
  return <MistPage width="wide">
    <PageHeader description={sourceHint ? uiText(sourceHint) : sourceLine && sourceOrder ? ui`${sourceOrder.code} · ${maskProcText(sourceLine.style)}` : undefined} eyebrow={uiText("订单履约 · 采购与委外")} title={uiText("采购管理")}
      actions={<>
        {sourceOrder && sourceLine && canOrders && <Button onClick={() => go('orders/detail', sourceOrder.id, { orderLineId: sourceLine.id, customerId: sourceOrder.customerId, section: sourceOrder.type })}>{uiText("返回来源订单")}</Button>}
        {route.orderLineId && <Button onClick={() => go('procurement')}>{uiText("查看全部采购")}</Button>}
        <Button icon={Download} disabled={!state || !exportCount} onClick={() => rfqTab?exportRfq():exportRecords('采购台账', ['编号', '入口', '供应商', '内容', '数量', '单位', '单价', '币种', '要求交期', '承诺交期', '审批', '阶段', '累计交付'], rows.map(p => [p.code, ENTRY_LABEL[entryOf(p)], canReadSuppliers ? p.supplier : '已隐藏', maskProcText(p.description), p.quantity, p.unit, canSeePrice && !p.priceMasked ? p.price : '已隐藏', p.currency, p.due, p.supplierConfirmation?.confirmedDue || '', status[p.state], STAGE_LABEL[purchaseStage(p)], p.received]))}>{uiText("导出")}</Button>
        {!rfqTab && batchButton}
        {!rfqTab && createButton}
      </>} />
    {readOnlyBanner}
    {noSupplierBanner}
    {!state ? <Card><EmptyState icon={ShoppingCart} title={uiText(loading ? '正在读取采购资料' : '采购资料未读取')} /></Card> : <>
    <Tabs<Entry | 'rfq'> value={rfqTab ? 'rfq' : entry} onChange={value => { if (value === 'rfq') setRfqTab(true); else { setRfqTab(false); changeEntry(value); } }} options={[{ value: 'purchase', label: '采购订单', count: domainEntryCounts.purchase, guideKey: 'procurement.tab.purchase', guideLabel: uiText('采购订单') }, { value: 'processing', label: '委外加工单', count: domainEntryCounts.processing, guideKey: 'procurement.tab.processing', guideLabel: uiText('委外加工单') }, { value: 'rfq', label: '询价比价', count: openRfqCount, guideKey: 'procurement.tab.rfq', guideLabel: uiText('询价比价') }]} />
    {rfqTab ? <>
      <Toolbar>
        <SearchField value={query} onChange={setQuery} placeholder={uiText("搜索询价单号、内容、来源订单或供应商")} />
        <Segmented<Domain> ariaLabel={uiText("业务板块")} value={domain} onChange={changeDomain} options={[{ value: 'garment', label: `成衣业务 · ${inScopeDomainCounts.garment}` }, { value: 'fabric', label: `面料业务 · ${inScopeDomainCounts.fabric}` }]} />
      </Toolbar>
      <RfqLedger key={JSON.stringify([workspace?.id,session.sessionKey,session.user?.id,domain,route.orderLineId])} selectedId={route.id} state={state || undefined} day={day} domain={domain} needle={needle} can={can} locked={locked} loading={loading} open={setDialog} run={childRun} presetSupplierId={presetSupplierId} sourceLineId={route.orderLineId} blockedSource={blockedSource || sourceHint}
        onPurchase={id => { setRfqTab(false); setPicked(id); setDrawer(true); setEntryChoice(null); go('procurement', id); }} onSupplier={canSuppliers ? id => go('suppliers', id) : undefined} onClearFilter={() => setQuery('')} />
    </> : <>
    <Pipeline<StageFilter> value={stageFilter} onChange={setStageFilter} items={[
      { value: 'all', label: '全部', count: stageCount('all'), color: 'var(--mist-ink-2)' },
      { value: 'draft', label: '草稿', count: stageCount('draft'), color: 'var(--mist-ink-3)' },
      { value: 'pending', label: '待审批', count: stageCount('pending'), color: 'var(--mist-warn)' },
      { value: 'supplier', label: '待供应商确认', count: stageCount('supplier'), color: 'var(--mist-accent)' },
      { value: 'fulfilling', label: entry === 'processing' ? '加工 / 回交中' : '供应履约中', count: stageCount('fulfilling'), color: 'var(--mist-accent)' },
      { value: 'done', label: '已完成', count: stageCount('done'), color: 'var(--mist-ok)' },
      { value: 'cancelled', label: '已取消', count: stageCount('cancelled'), color: 'var(--mist-ink-3)' },
    ]} />
    <Toolbar>
      <SearchField value={query} onChange={setQuery} placeholder={uiText("搜索单据号、供应商、内容或来源订单")} />
      <Segmented<Domain> ariaLabel={uiText("业务板块")} value={domain} onChange={changeDomain} options={[{ value: 'garment', label: `成衣业务 · ${inScopeDomainCounts.garment}` }, { value: 'fabric', label: `面料业务 · ${inScopeDomainCounts.fabric}` }]} />
      <Dropdown<FlagFilter> label={uiText("异常")} value={flagFilter} onChange={setFlagFilter} options={[{ value: 'all', label: '全部' }, { value: 'overdue', label: '已过要求交期' }, { value: 'variance', label: '数量差异' }, { value: 'returned', label: '审批退回' }]} />
    </Toolbar>
    <ListDetail drawerOpen={drawer && !!selected} onDrawerClose={() => setDrawer(false)} drawerTitle={selected ? `${selected.code} · ${maskProcText(selected.description)}` : '单据详情'} preserveDrawerTitle={!!selected} drawerSub={selected ? maskSupplierName(selected.supplier) : undefined} preserveDrawerSub={!!selected}
      list={<Card><DataTable ariaLabel={ui`${uiText(ENTRY_LABEL[entry])}列表`} loading={loading} rows={pageRows} rowKey={p => p.id} selectedKey={selected?.id} density="comfy" onRowClick={pick} columns={columns} empty={empty} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>}
      detail={detail} summary={summary} />
    </>}
    </>}
    <ModuleEditorDialog spec={canDialog || saving ? dialog : null} onClose={() => setDialog(null)} />
    {settleDialog}
  </MistPage>;
}

/** Greige accepted at the dyer against processed fabric returned: the dyer is paid on output, loss is checked against the agreed rate. */
function FabricStageBalancePanel({ balance: b, canSeePrice, canReadSuppliers = true }: { balance: FabricStageBalance; canSeePrice: boolean; canReadSuppliers?: boolean }) {
  const locale = useInterfaceLanguage();
  const unitLabel = uiUnit(b.unit);
  const qty = (n: number | null) => n === null ? '—' : `${n} ${unitLabel}`.trim();
  const loss = b.lossPercent === null ? '—' : `${b.lossPercent}%`;
  return <DetailBlock title={uiText('投入与产出')}>
    {b.input === null && <Banner variant="notice" tone="warn" title={ui`来料数量无法折算为${unitLabel}`} preserveTitle>{uiText('来料单须按米、码或公斤计量')}</Banner>}
    {b.outputExceedsInput && <Banner variant="notice" tone="warn" title={uiText('回交多于投入来料')}>{uiText('核对点收和回交数量')}</Banner>}
    {b.overAllowance && <Banner variant="notice" tone="warn" title={uiText('损耗超出约定')} preserveText>{ui`实际 ${loss}，约定 ${b.agreedLossPercent}%`}</Banner>}
    <Facts cols={2} items={[
      { label: '投入来料', value: qty(b.input) },
      { label: '回交成品', value: qty(b.output) },
      { label: '实际损耗', value: loss },
      { label: '约定损耗', value: b.agreedLossPercent === undefined ? uiText('未约定') : `${b.agreedLossPercent}%` },
      ...(b.plannedInput !== null ? [{ label: '按约定应投来料', value: b.input !== null && b.input < b.plannedInput ? (locale === 'en-US' ? `${qty(b.plannedInput)} (${uiText('当前已投')} ${qty(b.input)}, ${uiText('尚差')} ${qty(round(b.plannedInput - b.input))})` : `${qty(b.plannedInput)}（当前已投 ${qty(b.input)}，尚差 ${qty(round(b.plannedInput - b.input))}）`) : qty(b.plannedInput) }] : []),
      ...(b.lossCost && canSeePrice ? [{ label: '损耗货值', value: `${b.lossCost.amount.toLocaleString()} ${b.lossCost.currency}` }, ...(b.lossCost.overAmount > 0 ? [{ label: '超耗扣款建议', value: locale === 'en-US' ? `${b.lossCost.overAmount.toLocaleString()} ${b.lossCost.currency} (${b.lossCost.overQuantity} ${unitLabel} · ${uiText('按实投 × (实耗% − 约定损耗%)')})` : `${b.lossCost.overAmount.toLocaleString()} ${b.lossCost.currency}（${b.lossCost.overQuantity} ${unitLabel} · 按实投 × (实耗% − 约定损耗%)）` }] : [])] : []),
    ]} />
    {b.inputs.length > 0 && <DataTable ariaLabel={uiText('投入来料')} rows={b.inputs} rowKey={row => row.purchaseId} columns={[
      { key: 'code', header: '来料单', render: row => <Mono preserve>{row.code}</Mono> },
      { key: 'supplier', header: '供应商', hideOnMobile: true, preserveCell: true, render: row => canReadSuppliers ? row.supplier : uiText('已隐藏') },
      { key: 'accepted', header: '已点收', align: 'right', render: row => `${row.accepted} ${uiUnit(row.unit)}`.trim() },
      { key: 'converted', header: ui`折合${unitLabel}`, align: 'right', render: row => row.converted === null ? '—' : `${row.converted} ${unitLabel}`.trim() },
    ]} />}
  </DetailBlock>;
}
function PurchaseDetail({ purchase: p, state, workspaceId, incoming, day, me, can, canReadSuppliers = true, canReadCustomers = true, maskText: maskTextProp, canSeePrice, canApprove, inventory, finance, locked, canOpenPayables, onEdit, onSubmit, onWithdraw, onDecide, onAmend, onAmendWithdraw, onSend, onConfirm, onSendWarehouse, onReceive, onReverseReceipt, onRejectReceived, onReturn, onReturnReverse, onDownload, onAttach, onInventory, onSupplier, onProduction, onQc, onShipping, onCancel, onDelete, onTransfer, onOpenPurchase, onPayables, onOpenPayableTarget, onSettle }: {
  purchase: FulfillmentPurchase; state: MistState; workspaceId?: string; incoming:import('../../../../../server/src/shared/mistInternalFabric').MaterialDeliveryRow[]; day: string; me: string; can: boolean; canReadSuppliers?: boolean; canReadCustomers?: boolean; maskText?: (raw?: string | null) => string; canSeePrice: boolean; canApprove: boolean; inventory: boolean; finance: boolean; locked: boolean; canOpenPayables: boolean;
  onEdit: () => void; onSubmit: () => void; onWithdraw: () => void; onDecide: (decision: 'approved' | 'rejected') => void; onAmend: () => void; onAmendWithdraw: (id: string) => void; onSend: () => void; onConfirm: () => void; onSendWarehouse: () => void; onReceive: () => void; onDownload: () => void;
  onReverseReceipt: (receipt: FulfillmentReceipt) => void; onRejectReceived: (receipt: FulfillmentReceipt) => void; onReturn: (receipt: FulfillmentReceipt) => void; onReturnReverse: (receipt: FulfillmentReceipt, row: FulfillmentReceiptReturn) => void;
  onAttach: (ids: string[]) => Promise<unknown>; onInventory?: () => void; onSupplier?: () => void; onProduction?: (productionId: string, lineId: string) => void; onQc?: (qcTaskId: string | undefined, lineId: string) => void; onShipping?: (orderId: string, customerId: string, lineId: string, domestic: boolean, productionId?: string) => void; onCancel: () => void; onDelete: () => void; onTransfer: () => void; onOpenPurchase: (id: string) => void; onPayables: () => void; onOpenPayableTarget: (id?: string) => void; onSettle?: () => void;
}) {
  const locale = useInterfaceLanguage();
  const detailHiddenNames = React.useMemo(
    () => (maskTextProp ? [] : collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms)),
    [maskTextProp, state, canReadCustomers, canReadSuppliers],
  );
  const maskText = React.useCallback(
    (raw?: string | null) => (maskTextProp ? maskTextProp(raw) : (raw && detailHiddenNames.length ? replaceHiddenCounterpartyNames(raw, detailHiddenNames) : (raw || ''))),
    [maskTextProp, detailHiddenNames],
  );
  const showPrice = canSeePrice && !p.priceMasked;
  const stage = purchaseStage(p), flags = purchaseFlags(p, day), processing = p.kind === 'processing';
  const reviews = useOptionalMistReviews();
  const groupMembers = purchaseGroupMembers(state.fulfillment.purchases, p);
  const isGroup = groupMembers.length > 1;
  const groupShowPrice = showPrice && groupMembers.every(item => !item.priceMasked);
  const purchaseReviewIds = isGroup ? groupMembers.map(item => item.id) : [p.id];
  const hasInlinePurchaseReview = p.state === 'pending' && !!reviews?.loaded && !reviews.readError
    && matchingPendingReviews(reviews.rows, { workspaceId, entityIds: purchaseReviewIds, kinds: ['procurement'] }).length > 0;
  const groupTotalMinor = groupMembers.reduce<bigint | null>((sum, item) => { if (sum === null) return null; const m = safePurchaseLineMinor(item.quantity, item.price); return m === null ? null : sum + BigInt(m); }, BigInt(0));
  const groupDocs = isGroup ? groupMembers.flatMap(item => item.documents || []).sort((a, b) => b.generatedAt.localeCompare(a.generatedAt)) : (p.documents || []).slice().reverse();
  const groupCanSubmit = !isGroup ? p.state === 'draft' : groupMembers.every(m => m.state === 'draft' || m.state === 'rejected') && groupMembers.some(m => m.state === 'draft');
  const receipts = state.fulfillment.receipts.filter(receipt => receipt.purchaseId === p.id);
  const activeReceipts = receipts.filter(receipt => !receipt.reversed);
  const activeReceiptIds = new Set(activeReceipts.map(r => r.id));
  const sourceBranch = state.productions.find(branch => branch.sourcePurchaseId === p.id);
  const activeBranch = sourceBranch && !sourceBranch.closed ? sourceBranch : undefined;
  const closedBranches = p.state === 'cancelled'
    ? state.productions.filter(branch => branch.sourcePurchaseId === p.id && !!branch.closed)
    : [];
  const srcOrder = state.orders.find(o => o.id === p.orderId);
  const srcLine = state.orderLines.find(l => l.id === p.lineId && l.orderId === p.orderId);
  const isDirectFabric = !!srcOrder && !!srcLine && isDirectFabricPurchase(srcOrder, srcLine, p) && isDirectFabricLine(state, srcOrder, srcLine);
  const incomingIqcTasks = state.fulfillment.qcTasks.filter(t => t.kind === 'incoming' && t.source.kind === 'orderLine' && t.source.lineId === p.lineId && !isSupersededIncomingTask(state, t) && (!t.incoming || activeReceiptIds.has(t.incoming.receiptId)));
  const iqcNeeded = !!p.iqcRequired || incomingIqcTasks.length > 0;
  const pendingIqc = iqcNeeded && p.received > 0 ? incomingIqcTasks.find(t => !isDirectIqcTaskPassed(state, t)) : undefined;
  const directIqcReady = !iqcNeeded || (incomingIqcTasks.length > 0 && incomingIqcTasks.every(t => isDirectIqcTaskPassed(state, t)));
  const branchCompletedAndQcPassed = !!activeBranch && !!fulfillmentProductionFact(state, activeBranch.id)?.completion && fulfillmentProductionQcPassed(state, activeBranch);
  const canGoShipping = stage === 'done' && !!srcOrder && srcOrder.governance?.status === 'approved' && srcOrder.governance.contract.kind !== 'internal' && !!onShipping
    && ((isDirectFabric && directIqcReady) || branchCompletedAndQcPassed);
  const hasFinalCompletion = !!sourceBranch && !!fulfillmentProductionFact(state, sourceBranch.id)?.completion;
  const held = deliveryOnHold(state, p);
  const stockIds = new Set(state.fulfillment.stock.filter(stock=>stock.purchaseId===p.id).map(stock=>stock.id));
  const disposed = inventory ? state.fulfillment.stockMovements.filter(m=>stockIds.has(m.stockId)&&m.quarantineDisposition&&m.quarantineDisposition.decision!=='release') : [];
  const prepayRes = safePurchasePrepaymentReadback(state, p.id);
  const prepay = prepayRes.data;
  const settled = supplierSettlements(state, p.id), confirmedSt = settled.filter(x => x.state === 'confirmed'), pendingSt = settled.filter(x => x.state === 'pending').length;
  const settledQty = round(confirmedSt.reduce((n, x) => n + x.quantity, 0)), finalSt = confirmedSt.some(x => x.final);
  const billedRes = safePurchasePayableReadback(state, p.id, day);
  const billed = billedRes.data.filter(r => r.bill.status !== 'void');
  const financeDataError = prepayRes.error || billedRes.error;
  const invoicedMinor = billedRes.error ? null : billed.reduce<bigint | null>((n, r) => { if (n === null) return null; const m = safeExactMinor(r.lineAmount); return m === null ? null : n + BigInt(m); }, BigInt(0));
  let contractMinorRaw: number | null = null;
  if (showPrice && !p.priceMasked) {
    try { contractMinorRaw = purchaseContractMinor(p); } catch { contractMinorRaw = null; }
  }
  const contractMinor = contractMinorRaw !== null ? BigInt(contractMinorRaw) : null;
  const rejectedQty = round(activeReceipts.reduce((sum, receipt) => sum + receipt.rejected, 0));
  const replaceQty = round(activeReceipts.reduce((n, r) => n + receiptReturnedQuantity(r, 'replace'), 0)), noReplaceQty = round(activeReceipts.reduce((n, r) => n + receiptReturnedQuantity(r, 'noReplace'), 0)), openRejected = round(rejectedQty - replaceQty - noReplaceQty);
  const amt = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const writeReason = can ? false : '需要采购写权限';
  const canReview = canApprove && (p.reviewerIds || []).includes(me);
  const pendingAmendment = p.amendments?.find(a => a.state === 'pending');
  const cancelReason = writeReason || (financeDataError ? '数据待核对，暂不能取消合同' : false) || (hasMaterialAtFactory(state, p.id) ? '已有物料交给该分支，须先退回' : false) || (activeReceipts.length ? '已有收货记录，请先冲回误登记收货，或走结算 / 拒收退换' : hasFinalCompletion ? '已有最终完工记录，请先在生产进度撤回完工' : settled.some(x => x.state === 'pending' || x.state === 'confirmed') ? '有待复核或已确认的结算，不能取消' : billed.length ? '已登记供应商票据，请先由财务作废票据' : false);
  const transferReason = writeReason || (!canReadSuppliers ? '需要供应商档案查看权限' : false) || (financeDataError ? '数据待核对，暂不能转移合同' : false) || purchaseTransferBlocker(state, p) || (settled.some(x => x.state === 'pending' || x.state === 'confirmed') ? '有待复核或已确认的结算，不能转移' : billed.length ? '已登记供应商票据，请先由财务作废票据' : false);
  const rawCancelReason = (p.cancellation?.reason || '').trim();
  const normalizedCancelReason = rawCancelReason.replace(/([。.]\s*)+$/, m => (m.includes('。') ? '。' : '.'));
  const cancelReasonPart = normalizedCancelReason
    ? (/[。!！?？.]$/.test(normalizedCancelReason) ? normalizedCancelReason : `${normalizedCancelReason}。`)
    : '';
  const sentenceSep = locale === 'en-US' ? ' ' : '';
  const cancelPrepaymentText = p.cancellation?.prepayment === 'refund'
    ? (showPrice
      ? (prepay.available > 0
        ? ui`已付预付 ${amt(p.cancellation.prepaid)} ${p.currency} 选择让工厂退款，待退回 ${amt(prepay.available)}，到账后由财务登记。`
        : ui`已付预付 ${amt(p.cancellation.prepaid)} ${p.currency} 选择让工厂退款，已全部退回。`)
      : uiText(prepay.available > 0 ? '已付预付选择让工厂退款，待退回，到账后由财务登记。' : '已付预付选择让工厂退款，已全部退回。'))
    : p.cancellation?.prepayment === 'transfer'
      ? (showPrice
        ? (prepay.available > 0
          ? ui`已付预付 ${amt(p.cancellation.prepaid)} ${p.currency} 选择转抵到 ${p.cancellation.targetPurchaseCode}，待财务办理。`
          : ui`已付预付 ${amt(p.cancellation.prepaid)} ${p.currency} 选择转抵到 ${p.cancellation.targetPurchaseCode}，已处理。`)
        : (prepay.available > 0
          ? ui`已付预付选择转抵到 ${p.cancellation.targetPurchaseCode}，待财务办理。`
          : ui`已付预付选择转抵到 ${p.cancellation.targetPurchaseCode}，已处理。`))
      : uiText('取消时没有已付预付。');
  const waitingRelease = processing && !p.stageTerms?.intermediate && !state.fulfillment.productionFacts?.some(fact => state.productions.some(branch => branch.id === fact.productionId && branch.sourcePurchaseId === p.id) && fact.release);
  const displayUnit = uiUnit(p.unit);
  const maskSup = (raw?: string) => (canReadSuppliers ? (raw || '') : uiText('已隐藏'));
  const next: { tone: Tone; title: string; text: string } = p.state === 'cancelled' ? { tone: 'neutral', title: p.transferredTo ? ui`已转给 ${maskSup(p.transferredTo.supplier)}（${p.transferredTo.purchaseCode}）` : uiText('合同已取消'), text: `${p.cancellation?.actor || ''} · ${p.cancellation ? shortWhen(p.cancellation.at) : ''} · ${[cancelReasonPart, cancelPrepaymentText, uiText('取消后不恢复，需要时重新建单。')].filter(Boolean).join(sentenceSep)}` }
    : p.state === 'rejected' ? { tone: 'bad', title: uiText('审批退回'), text: ui`${p.decision?.actor || uiText('审批人')}：${p.decision?.note || uiText('未写明原因')}。修订草稿后重新提交。` }
    : stage === 'draft' ? { tone: 'neutral', title: uiText('草稿'), text: '' }
    : stage === 'pending' ? { tone: 'warn', title: uiText('等待审批'), text: p.submittedAt ? shortWhen(p.submittedAt) : '' }
    : !p.offlineSend ? { tone: 'accent', title: uiText('已批准 · 待线下发出'), text: '' }
    : !p.supplierConfirmation ? { tone: 'accent', title: uiText('合同已发出 · 待供应商确认'), text: '' }
    : p.received > p.quantity ? { tone: 'warn', title: ui`超收 ${round(p.received - p.quantity)} ${displayUnit}`, text: uiText('不接受的部分在收货记录上转为拒收并登记退回；接受的须先变更合同数量，结算以合同金额为上限。') }
    : stage === 'done' ? { tone: 'ok', title: uiText(processing ? '已全部回交' : '已全部交付'), text: `${p.received} / ${p.quantity}${displayUnit ? ` ${displayUnit}` : ''}` }
    : waitingRelease ? { tone: 'accent', title: uiText('待放行'), text: '' }
    : held ? { tone: 'warn', title: uiText('已暂停'), text: '' }
    : { tone: 'accent', title: uiText(processing ? '加工中' : '供应履约中'), text: processing ? ui`供应商承诺 ${p.supplierConfirmation.confirmedDue}；已回交 ${p.received} / ${p.quantity} ${displayUnit}。` : ui`供应商承诺 ${p.supplierConfirmation.confirmedDue}；已交付 ${p.received} / ${p.quantity} ${displayUnit}。` };
  const stageBalance = fabricStageBalance(state, p.id), links = fabricStageLinks(state, p.id);
  // A fabric intermediate contract both receives (from the previous step) and sends (to the next step).
  const deliveries = [...new Map([...materialDeliveryRows(state),...incoming].filter(row => processing ? deliveryContractId(state, row.delivery) === p.id || p.stageTerms?.intermediate && row.purchaseId === p.id : row.purchaseId === p.id).map(row=>[row.id,row])).values()];
  const activeDeliveries = deliveries.filter(row => row.outstanding !== '0');
  const receivedDeliveries = activeDeliveries.filter(row => row.pending === '0' && row.rejected === row.returned && row.accepted !== '0');
  const pendingDeliveries = activeDeliveries.filter(row => row.pending !== '0');
  const rejectedDeliveries = activeDeliveries.filter(row => Number(row.rejected) > Number(row.returned));
  const track = [
    { label: '提交审批', done: !!p.submittedAt || stage !== 'draft', note: p.submittedAt ? shortWhen(p.submittedAt) : uiText('未提交') },
    { label: '审批', done: p.state === 'approved', note: p.decision ? `${p.decision.actor} · ${uiText(p.decision.decision === 'approved' ? '批准' : '退回')} · ${shortWhen(p.decision.at)}` : uiText('待审批'), noteTone: p.state === 'rejected' ? 'bad' as const : undefined },
    { label: '合同线下发出', done: !!p.offlineSend, note: p.offlineSend ? `${p.offlineSend.actor} · ${shortWhen(p.offlineSend.at)}` : uiText('未登记') },
    { label: '供应商确认', done: !!p.supplierConfirmation, note: p.supplierConfirmation ? ui`承诺 ${p.supplierConfirmation.confirmedDue}` : uiText('未登记') },
    ...(processing ? [{ label: '物料接收', done: receivedDeliveries.length > 0 && receivedDeliveries.length === activeDeliveries.length, note: activeDeliveries.length ? `${ui`${receivedDeliveries.length} 笔已收`} · ${ui`${pendingDeliveries.length} 笔待收`}${rejectedDeliveries.length ? ` · ${ui`${rejectedDeliveries.length} 笔拒收待退`}` : ''}` : uiText('待交接') }] : []),
    { label: processing ? '分批回交' : '分批交付', done: stage === 'done', note: `${p.received} / ${p.quantity} ${displayUnit}`.trim() },
    { label: '拒收退换', done: rejectedQty > 0 && openRejected <= 0, note: rejectedQty ? `${ui`已拒收 ${rejectedQty} ${displayUnit}`.trim()}${replaceQty ? ` · ${ui`供应商补发 ${replaceQty}`}` : ''}${noReplaceQty ? ` · ${ui`不再补发 ${noReplaceQty}`}` : ''}${openRejected > 0 ? ` · ${ui`${openRejected} 待登记退换`}` : ''}` : uiText('没有拒收'), noteTone: openRejected > 0 ? 'bad' as const : undefined },
    ...(prepay.plans.length || prepay.transferredIn ? [{ label: '合同预付款', done: prepay.paid >= prepay.planned && prepay.available <= 0, note: showPrice ? `${ui`计划 ${amt(prepay.planned)}`} · ${ui`已付 ${amt(prepay.paid)}`}${prepay.transferredIn ? ` · ${ui`转入 ${amt(prepay.transferredIn)}`}` : ''} · ${ui`已抵扣 ${amt(prepay.applied)}`}${prepay.refunded ? ` · ${ui`已退款 ${amt(prepay.refunded)}`}` : ''}${prepay.transferredOut ? ` · ${ui`已转出 ${amt(prepay.transferredOut)}`}` : ''} ${p.currency}${prepay.residualAfterFinal > 0 ? ` · ${ui`最终结算后剩余 ${amt(prepay.residualAfterFinal)} 待退款或转抵（财务在结算详情登记）`}` : prepay.available > 0 ? ` · ${ui`待抵扣 ${amt(prepay.available)}`}` : ''}` : uiText(prepay.paid >= prepay.planned && prepay.available <= 0 ? '已结清' : '已登记'), noteTone: prepay.residualAfterFinal > 0 ? 'bad' as const : undefined }] : []),
    { label: '结算确认', done: finalSt, note: settled.length ? `${ui`已确认 ${settledQty} / ${p.quantity} ${displayUnit}`.trim()}${pendingSt ? ` · ${ui`${pendingSt} 笔待财务复核`}` : ''}${finalSt ? ` · ${uiText('已最终结算')}` : ''}` : uiText('待提交') },
    { label: '票据与付款', done: billed.length > 0 && invoicedMinor !== null && contractMinor !== null && invoicedMinor >= contractMinor && billed.every(r => !r.bill.dataError && !r.bill.held && r.bill.open <= 0), note: (() => {
      if (!billed.length) return uiText('待登记');
      const errCount = billed.filter(r => r.bill.dataError).length;
      const heldCount = billed.filter(r => !r.bill.dataError && r.bill.held).length;
      const openCount = billed.filter(r => !r.bill.dataError && !r.bill.held && r.bill.open > 0).length;
      const statusText = [errCount ? ui`${errCount} 张数据待核对` : '', openCount ? ui`${openCount} 张未付清` : '', heldCount ? ui`${heldCount} 张待关联结算` : ''].filter(Boolean).join(' · ') || uiText('已付清');
      return showPrice ? `${ui`已登记票据 ${formatSafeMinor(invoicedMinor)} / 合同 ${formatSafeMinor(contractMinor)} ${p.currency}`} · ${statusText}` : `${ui`${billed.length} 张票据`} · ${statusText}`;
    })(), noteTone: billed.some(r => r.bill.dataError) ? 'bad' as const : undefined },
  ];
  return <DetailBody data-purchase-detail={p.id} heading={<div>
      <span className="mist-mono mist-muted">{p.code}</span>
      <div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskText(purchaseName(state, p))}</div>
    </div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={p.state === 'rejected' ? 'bad' : p.state === 'cancelled' ? 'neutral' : STAGE_TONE[stage]}>{uiText(p.state === 'rejected' ? '已退回' : p.state === 'cancelled' ? '已取消' : STAGE_LABEL[stage])}</Pill><Pill>{uiText(purchaseContent(p))}</Pill><Pill>{uiText(p.domain === 'fabric' ? '面料业务' : '成衣业务')}</Pill>{flags.filter(flag => flag.key !== 'returned').map(flag => <Pill key={flag.key} tone="bad">{uiText(flag.label)}</Pill>)}</div>
    <Banner variant="status" tone={next.tone} title={next.title} preserveTitle preserveText actions={p.transferredTo ? <Button variant="quiet" onClick={() => onOpenPurchase(p.transferredTo!.purchaseId)}>{uiText("查看 ")}{p.transferredTo.purchaseCode}</Button> : activeBranch && onProduction && (waitingRelease || (p.state === 'approved' && !!p.supplierConfirmation && stage === 'fulfilling')) ? <Button size="sm" icon={Factory} iconRight={ArrowRight} onClick={() => onProduction(activeBranch.id, p.lineId)}>{uiText('进入生产进度')}</Button> : pendingIqc && onQc ? <Button size="sm" icon={BadgeCheck} iconRight={ArrowRight} onClick={() => onQc(pendingIqc.id, p.lineId)}>{uiText('查看来料 QC')}</Button> : stage === 'done' && ((canGoShipping && srcOrder) || canOpenPayables) ? <>{canGoShipping && srcOrder && <Button size="sm" icon={CalendarClock} iconRight={ArrowRight} onClick={() => onShipping!(srcOrder.id, srcOrder.customerId, p.lineId, isDomesticOrder(srcOrder), activeBranch?.id)}>{uiText(isDomesticOrder(srcOrder) ? '去安排发货' : '排入出运计划')}</Button>}{canOpenPayables && <Button size="sm" variant={canGoShipping && srcOrder ? 'quiet' : undefined} icon={Wallet} iconRight={ArrowRight} onClick={() => onOpenPayableTarget(settled[0]?.id ?? billed[0]?.bill.id ?? prepay.plans[0]?.id)}>{uiText('前往应付结算')}</Button>}</> : undefined}>{next.text}</Banner>
    {pendingAmendment && <Banner variant="status" tone="warn" title={uiText('合同变更待审批')} actions={can && pendingAmendment.requesterId === me ? <Button variant="quiet" disabled={locked} onClick={() => onAmendWithdraw(pendingAmendment.id)}>{uiText('撤回')}</Button> : undefined}>{purchaseAmendmentText(p, pendingAmendment) || uiText('单价变更（已隐藏）')}</Banner>}
    {p.state === 'pending' && <InlineReviewBar entityIds={purchaseReviewIds} kinds={['procurement']} compact />}
    {pendingAmendment && <InlineReviewBar entityId={pendingAmendment.id} kinds={['procurementAmendment']} compact />}
    <ActionBar busy={locked} groupReasons actions={[
      { label: '编辑草稿', icon: Pencil, onClick: onEdit, reason: writeReason, hidden: !can || stage !== 'draft' },
      { label: '变更合同', icon: Pencil, onClick: onAmend, reason: writeReason || (pendingAmendment ? '已有待审批的变更' : false), hidden: !can || p.state !== 'approved' },
      { label: isGroup ? `提交整单审批（${groupMembers.length} 项）` : '提交审批', icon: Send, onClick: onSubmit, primary: true, reason: writeReason || (!groupCanSubmit ? '退回的单据请先修订草稿再提交' : false), hidden: !can || stage !== 'draft' },
      { label: isGroup ? '撤回整单申请' : '撤回申请', icon: Undo2, onClick: onWithdraw, reason: writeReason, hidden: !can || stage !== 'pending' || !me || !p.requesterId || p.requesterId !== me },
      { label: isGroup ? `批准整份合同（${groupMembers.length} 项）` : '批准承诺', icon: CheckCircle2, onClick: () => onDecide('approved'), primary: true, hidden: !canReview || stage !== 'pending' || hasInlinePurchaseReview },
      { label: isGroup ? '退回整份合同' : '退回修改', icon: Undo2, onClick: () => onDecide('rejected'), hidden: !canReview || stage !== 'pending' || hasInlinePurchaseReview },
      { label: isGroup ? `登记整单线下发出（${groupMembers.length} 项）` : '登记合同线下发出', icon: Send, onClick: onSend, primary: !p.offlineSend, reason: writeReason, hidden: !can || p.state !== 'approved' || !!p.offlineSend },
      { label: isGroup ? `登记整单供应商确认（${groupMembers.length} 项）` : '登记供应商确认', icon: FileSignature, onClick: onConfirm, primary: true, reason: writeReason, hidden: !can || p.state !== 'approved' || !p.offlineSend || !!p.supplierConfirmation },
      { label: '发往仓库', icon: Truck, onClick: onSendWarehouse, reason: writeReason || (finalSt ? '合同已完成最终结算' : !p.offlineSend ? '请先登记合同线下发出和供应商确认' : !p.supplierConfirmation ? '请先登记供应商确认' : held ? '生产分支已暂停' : !state.fulfillment.warehouses.some(w => w.active) ? '请先在库存管理启用仓库' : false), hidden: !can || p.state !== 'approved' },
      { label: processing ? '登记加工回交' : '登记本次交付', icon: PackageCheck, onClick: onReceive, primary: !!p.supplierConfirmation && stage !== 'done' && !finalSt, reason: writeReason || (finalSt ? '合同已完成最终结算' : !p.offlineSend ? '请先登记合同线下发出和供应商确认' : !p.supplierConfirmation ? '请先登记供应商确认' : held ? '生产分支已暂停' : false), hidden: !can || p.state !== 'approved' },
      { label: isGroup ? `${processing ? '生成合并加工合同' : '生成合并采购单'}（${groupMembers.length} 项）` : (processing ? '生成加工合同' : '生成采购单'), icon: Download, onClick: onDownload, reason: writeReason, hidden: !can || p.state !== 'approved', sensitive: true },
      { label: p.state === 'draft' || p.state === 'rejected' ? '作废草稿' : '取消合同', icon: Undo2, onClick: onCancel, reason: p.state === 'draft' || p.state === 'rejected' ? writeReason : cancelReason, hidden: !can || !['draft', 'rejected', 'approved'].includes(p.state) || (p.state === 'approved' && (stage === 'done' || activeReceipts.length > 0)) },
      { label: '转给其他供应商', onClick: onTransfer, reason: transferReason, hidden: !can || p.state !== 'approved' || stage === 'done' || activeReceipts.length > 0 },
      // 交付后由采购发起结算（按实收），财务复核确认后才能关联票据付款。
      { label: '提交结算', icon: FileSignature, onClick: () => onSettle?.(), primary: stage === 'done' && !settled.length, hidden: !onSettle || p.state !== 'approved' || p.received <= 0 || finalSt },
      { label: '查看预付去向', onClick: onPayables, hidden: !canOpenPayables || p.state !== 'cancelled' || !(prepay.plans.length || prepay.moves.length || p.cancellation?.prepaid) },
      { label: '删除', icon: Trash2, onClick: onDelete, reason: writeReason || purchaseDeleteBlocker(state, p) || false, hidden: !can || p.state !== 'cancelled', hoverOnly: true },
    ]} />
    {isGroup && <DetailBlock title={groupShowPrice ? ui`同合同明细 · ${p.groupCode || p.code}（共 ${groupMembers.length} 项 · 合计 ${formatSafeMinor(groupTotalMinor)} ${p.currency}）` : ui`同合同明细 · ${p.groupCode || p.code}（共 ${groupMembers.length} 项）`}>
      <DataTable ariaLabel={uiText('同合同明细')} rows={groupMembers} rowKey={item => item.id} columns={[
        { key: 'code', header: '明细编号', render: item => item.id === p.id ? <b><Mono preserve>{item.code}</Mono>{locale === 'en-US' ? ' (' : '（'}{uiText('当前')}{locale === 'en-US' ? ')' : '）'}</b> : <TextLink onClick={() => onOpenPurchase(item.id)}><Mono preserve>{item.code}</Mono></TextLink> },
        { key: 'desc', header: '品名 / 规格', preserveCell: true, render: item => maskText(purchaseName(state, item)) },
        { key: 'qty', header: showPrice ? '数量 × 单价' : '数量', align: 'right', render: item => showPrice && !item.priceMasked ? `${item.quantity} ${item.unit} × ${formatPurchaseUnitPrice(item.price)}` : `${item.quantity} ${item.unit}` },
        ...(showPrice ? [{ key: 'amt', header: '小计', align: 'right' as const, render: (item: FulfillmentPurchase) => { if (item.priceMasked) return uiText('已隐藏'); const m = safePurchaseLineMinor(item.quantity, item.price); return `${formatSafeMinor(m === null ? null : BigInt(m))} ${item.currency}`; } }] : []),
      ]} />
    </DetailBlock>}
    <Facts items={(() => {
      const srcOrder = state.orders.find(o => o.id === p.orderId);
      const srcLine = state.orderLines.find(l => l.id === p.lineId && l.orderId === p.orderId) as (MistOrderLine & { breakdown?: OrderLineBreakdown }) | undefined;
      const customerPo = srcOrder?.governance?.contract.poNumber?.trim();
      const specText = srcLine?.breakdown ? breakdownSummary(srcLine.breakdown, srcLine.unit) : '';
      return [
      { label: '来源条目', value: <SourceLink source={{ kind: 'orderLine', orderId: p.orderId, lineId: p.lineId }} /> },
      ...(srcLine?.style ? [{ label: '品号 / 款号', value: <Mono preserve>{maskText(srcLine.style)}</Mono> }] : []),
      ...(customerPo ? [{ label: '客户 PO 号', value: <Mono preserve>{maskText(customerPo)}</Mono> }] : []),
      ...(specText ? [{ label: '色号与规格', value: maskText(specText) }] : []),
      ...(p.kind !== 'material' && srcLine ? [{ label: '样品要求', value: orderLineSampleGateSummary(p.domain, srcLine.sampleGate) }] : []),
      { label: '供应商', value: maskSup(p.supplier) },
      { label: showPrice ? '数量 × 单价' : '数量', value: showPrice ? `${p.quantity} ${p.unit} × ${formatPurchaseUnitPrice(p.price)} ${p.currency}` : `${p.quantity} ${p.unit}` },
      { label: '付款条件', value: maskText(p.terms) || uiText('未填') },
      ...(fabricStageTermsText(p) ? [{ label: '工序约定', value: fabricStageTermsText(p) }] : []),
      ...(links.feeds.length ? [{ label: '交给加工单', value: <span className="mist-row" style={{ flexWrap: 'wrap' }}>{links.feeds.map(x => <TextLink key={x.id} onClick={() => onOpenPurchase(x.id)}>{x.code} · {maskSup(x.supplier)}</TextLink>)}</span> }] : []),
      ...(links.fedBy.length ? [{ label: '来料坯布 / 前道', value: <span className="mist-row" style={{ flexWrap: 'wrap' }}>{links.fedBy.map(x => <TextLink key={x.id} onClick={() => onOpenPurchase(x.id)}>{x.code} · {maskSup(x.supplier)}</TextLink>)}</span> }] : []),
      ...(closedBranches.length ? [{ label: '生产分支', value: <span className="mist-row" data-cancelled-branches={p.id} style={{ flexWrap: 'wrap', gap: 6 }}>{closedBranches.map(branch => <span key={branch.id}><Mono preserve>{branch.code}</Mono> · {uiText('生产分支已关闭')}</span>)}</span> }] : []),
      ...(p.iqcRequired ? [{ label: '来料检验', value: uiText('入库前检验，合格后放行') }] : []),
      { label: '交付地点', value: (() => {
        const raw = (p.destination || '').trim();
        if (!raw) return uiText('未填');
        const loc = canReadSuppliers ? raw : maskSupplierLocation(raw, state, false, { factory: p.supplier });
        return loc === uiText('已隐藏') ? loc : maskText(loc);
      })() },
      { label: '要求交期', value: <span className={flags.some(flag => flag.key === 'overdue') ? 'mist-tone-bad' : undefined}>{p.due || uiText('未填')}</span> },
      { label: '供应商承诺日', value: p.supplierConfirmation?.confirmedDue || uiText('未确认') },
      { label: processing ? '累计回交' : '累计交付', value: `${p.received} / ${p.quantity}${displayUnit ? ` ${displayUnit}` : ''}${p.received > p.quantity ? ` · ${uiText('超出待处理')}` : p.received < p.quantity && p.received > 0 ? ` · ${ui`尚差 ${round(p.quantity - p.received)}`}` : ''}` },
    ]; })()} />
    {p.transferredFrom && <Banner variant="status" tone="accent" title={ui`由 ${p.transferredFrom.purchaseCode}（${maskSup(p.transferredFrom.supplier)}）转入`} preserveTitle preserveText actions={<Button variant="quiet" onClick={() => onOpenPurchase(p.transferredFrom!.purchaseId)}>{uiText("查看原合同")}</Button>}>{maskText(p.transferredFrom.reason)}</Banner>}
    {showPrice && p.state === 'approved' && (() => {
      const settledMinor = confirmedSt.reduce<bigint | null>((sum, x) => {
        if (sum === null) return null;
        const amountM = safeExactMinor(x.amount);
        const deductionM = x.confirmation?.deductionAmount === undefined ? 0 : safeExactMinor(x.confirmation.deductionAmount);
        return amountM === null || deductionM === null ? null : sum + BigInt(amountM) - BigInt(deductionM);
      }, BigInt(0));
      const pPaid = prepayRes.error ? null : safeExactMinor(prepay.paid), pIn = prepayRes.error ? null : safeExactMinor(prepay.transferredIn), pRef = prepayRes.error ? null : safeExactMinor(prepay.refunded), pOut = prepayRes.error ? null : safeExactMinor(prepay.transferredOut);
      const prepayNetMinor = pPaid !== null && pIn !== null && pRef !== null && pOut !== null
        ? (() => { const net = BigInt(pPaid) + BigInt(pIn) - BigInt(pRef) - BigInt(pOut); return net > BigInt(0) ? net : BigInt(0); })()
        : null;
      const reversedPayments = new Set((state.payables?.reversals || []).filter(r => r.kind === 'payment').map(r => r.targetId));
      const settlementIds = new Set(settled.map(x => x.id));
      const advancePaidMinor = (state.payables?.payments || []).filter(pay => pay.purpose === 'settlement' && !reversedPayments.has(pay.id) && (pay.purchaseId === p.id || (!!pay.settlementId && settlementIds.has(pay.settlementId)))).reduce<bigint | null>((sum, pay) => {
        if (sum === null) return null;
        const m = safeExactMinor(pay.amount);
        return m === null ? null : sum + BigInt(m);
      }, BigInt(0));
      const billPaidMinor = billedRes.error ? null : billed.reduce<bigint | null>((sum, r) => {
        if (sum === null) return null;
        if (r.bill.amount === 0) return sum;
        const m = safeProratedMinor(r.bill.paid, r.lineAmount, r.bill.amount);
        return m === null ? null : sum + BigInt(m);
      }, BigInt(0));
      const billDeductedMinor = billedRes.error ? null : billed.reduce<bigint | null>((sum, r) => {
        if (sum === null) return null;
        if (r.bill.amount === 0) return sum;
        const m = safeProratedMinor(r.bill.deducted, r.lineAmount, r.bill.amount);
        return m === null ? null : sum + BigInt(m);
      }, BigInt(0));
      const paidTotalMinor = prepayNetMinor !== null && advancePaidMinor !== null && billPaidMinor !== null ? prepayNetMinor + advancePaidMinor + billPaidMinor : null;
      const baseMinor = finalSt ? settledMinor : contractMinor;
      const unpaidMinor = baseMinor !== null && paidTotalMinor !== null && billDeductedMinor !== null
        ? (() => { const left = baseMinor - paidTotalMinor - billDeductedMinor; return left > BigInt(0) ? left : BigInt(0); })()
        : null;
      const firstPlan = prepay.plans[0] || prepay.schedule[0];
      return <DetailBlock title={uiText('结算与付款概览')}>
        <div className="mist-col" data-procurement-finance-summary={p.id} style={{ gap: 10 }}>
          {financeDataError && <Banner variant="status" tone="bad" title={uiText('数据待核对')}>{uiText('预付或应付回读数据异常，已暂缓取消与转移操作。')}</Banner>}
          <Facts cols={3} items={[
            { label: '合同总额', value: `${formatSafeMinor(contractMinor)} ${p.currency}` },
            { label: '已结算', value: `${formatSafeMinor(settledMinor)} ${p.currency}${pendingSt ? ` · ${ui`${pendingSt} 笔待复核`}` : finalSt ? ` · ${uiText('最终结算')}` : ''}` },
            { label: '已收票', value: `${formatSafeMinor(invoicedMinor)} ${p.currency}${billed.length ? ` · ${ui`${billed.length} 张`}` : ''}` },
            { label: '已付（含预付）', value: `${formatSafeMinor(paidTotalMinor)} ${p.currency}${prepayNetMinor !== null && prepayNetMinor > BigInt(0) ? (locale === 'en-US' ? ` (${ui`含预付 ${formatSafeMinor(prepayNetMinor)}`})` : `（${ui`含预付 ${formatSafeMinor(prepayNetMinor)}`}）`) : ''}` },
            { label: '未付余额', value: `${formatSafeMinor(unpaidMinor)} ${p.currency}` },
            ...(prepay.planned > 0 ? [{ label: '预付计划', value: `${amt(prepay.planned)} ${p.currency} · ${uiText('已付')} ${amt(prepay.paid)}` }] : []),
          ]} />
          {canOpenPayables && <div className="mist-row mist-module-actions">
            {settled.length > 0 && <Button size="sm" variant="quiet" onClick={() => onOpenPayableTarget(settled[0].id)}>{uiText('查看结算')}</Button>}
            {billed.length > 0 && <Button size="sm" variant="quiet" onClick={() => onOpenPayableTarget(billed[0].bill.id)}>{uiText('查看票据')}</Button>}
            {firstPlan && <Button size="sm" variant="quiet" onClick={() => onOpenPayableTarget(firstPlan.id)}>{uiText('查看预付计划')}</Button>}
            {!settled.length && !billed.length && !firstPlan && <Button size="sm" variant="quiet" onClick={() => onOpenPayableTarget()}>{uiText('前往应付台账')}</Button>}
          </div>}
        </div>
      </DetailBlock>;
    })()}
    {(p.note || p.description !== purchaseName(state, p)) && <RecordDisclosure title="规格与约定">{p.description !== purchaseName(state, p) && <p>{maskText(p.description)}</p>}{p.note && <p>{maskText(p.note)}</p>}</RecordDisclosure>}
    <DetailBlock title={uiText("阶段轨迹")}><Checklist items={track} /></DetailBlock>
    {!!p.warehouseTransfers?.length && <DetailBlock title={uiText('发往仓库在途')}>
      <DataTable ariaLabel={ui`${p.code} 发往仓库在途`} rows={p.warehouseTransfers} rowKey={t => t.id} columns={[
        { key: 'wh', header: '目标仓库', preserveCell: true, render: t => { const wh = state.fulfillment.warehouses.find(w => w.id === t.warehouseId); return wh ? ((wh.supplierId || wh.custodian === 'supplier') && !canReadSuppliers ? uiText('已隐藏') : wh.name) : t.warehouseId; } },
        { key: 'qty', header: '发往 / 已收', align: 'right', render: t => { const got = activeReceipts.filter(r => r.factoryTransferId === t.id).reduce((n, r) => round(n + r.quantity + r.rejected), 0); return `${t.quantity} / ${got} ${uiUnit(p.unit)}`.trim(); } },
        { key: 'evidence', header: '依据', hideOnMobile: true, preserveCell: true, render: t => maskText(t.evidence) },
      ]} />
    </DetailBlock>}
    <DetailBlock title={uiText(processing ? '回交记录' : '交付记录')}>
      {receipts.length ? <DataTable ariaLabel={ui`${p.code} 交付记录`} rows={receipts} rowKey={receipt => receipt.id} columns={[
        { key: 'date', header: '日期', render: receipt => receipt.date },
        { key: 'qty', header: '实收 / 拒收', align: 'right', render: receipt => receipt.reversed ? <span className="mist-row" style={{ justifyContent: 'flex-end', gap: 6 }}><span className="mist-muted">{`${receipt.quantity} / ${receipt.rejected} ${uiUnit(p.unit)}`.trim()}</span><Pill tone="neutral">{uiText('已冲回')}</Pill></span> : `${receipt.quantity} / ${receipt.rejected} ${uiUnit(p.unit)}`.trim() },
        { key: 'loc', header: '实际地点', hideOnMobile: true, render: receipt => {
          const prefix = uiText(receipt.destination === 'warehouse' ? '入库' : processing ? '加工交付' : p.kind === 'finished' && !materialDeliveryRequired(state, p.id) ? '工厂或指定地点交接' : '直送加工方');
          const rawLoc = receipt.location?.trim() || '';
          const loc = !rawLoc ? '' : (canReadSuppliers ? maskText(rawLoc) : (receipt.destination === 'supplier' ? uiText('已隐藏') : (() => { const m = maskSupplierLocation(rawLoc, state, false, { factory: p.supplier }); return m === uiText('已隐藏') || m === '已隐藏' ? m : maskText(m); })()));
          return <span>{loc ? `${prefix} · ${loc}` : prefix}</span>;
        } },
        { key: 'evidence', header: '依据', hideOnMobile: true, render: receipt => <RecordDisclosure title="查看依据">{maskText(receipt.evidence)}{receipt.reversed && <div className="mist-note">{uiText('已冲回')}：{receipt.reversed.actor} · {shortWhen(receipt.reversed.at)} · {maskText(receipt.reversed.reason)}</div>}</RecordDisclosure> },
        { key: 'action', header: '操作', align: 'right', width: 'minmax(140px, 180px)', render: receipt => {
          if (receipt.reversed) return <span className="mist-note">{receipt.reversed.actor}</span>;
          if (!can) return null;
          const rejectReason = receiptRejectionBlocker(state, receipt);
          const reverseReason = receiptReversalBlocker(state, receipt);
          return <span className="mist-row" style={{ justifyContent: 'flex-end', gap: 4, flexWrap: 'wrap' }}>
            {receipt.quantity > 0 && receipt.destination === 'warehouse' && <Button size="sm" variant="quiet" disabled={locked || !!rejectReason} title={uiText(rejectReason || (locked ? '正在处理' : undefined))} onClick={() => onRejectReceived(receipt)}>{uiText('转为拒收')}</Button>}
            <Button size="sm" variant="quiet" disabled={locked || !!reverseReason} title={uiText(reverseReason || (locked ? '正在处理' : undefined))} onClick={() => onReverseReceipt(receipt)}>{uiText('冲回')}</Button>
          </span>;
        } },
      ]} /> : <span className="mist-note">{uiText("还没有")}{uiText(processing ? '回交' : '交付')}{uiText("记录")}</span>}
    </DetailBlock>
    {disposed.length>0&&<DetailBlock title={uiText('隔离料处置')}><Timeline events={disposed.map(row=>({who:row.quarantineDisposition!.actor,when:shortWhen(row.quarantineDisposition!.at),text:`${row.quarantineDisposition!.decision==='scrap'?'报废':'退供应商'} ${row.quarantinedQuantity} ${p.unit} · ${maskText(row.quarantineDisposition!.evidence)}${finance?` · ${uiText(row.quarantineDisposition!.financeReviews?.some(r=>!r.reversed)?'财务已核对':'采购结算待核对')}`:''}`}))}/></DetailBlock>}
    {receipts.some(r => r.postReceiptRejections?.length) && <DetailBlock title={uiText('收货后拒收记录')}><Timeline events={receipts.flatMap(r => (r.postReceiptRejections || []).map(row => {
      const rawLoc = (row.location || '').trim();
      const maskedLoc = !rawLoc ? '' : (canReadSuppliers ? maskText(rawLoc) : (r.destination === 'supplier' ? uiText('已隐藏') : maskText(maskSupplierLocation(rawLoc, state, false, { factory: p.supplier }))));
      return { who: row.actor, when: shortWhen(row.at), text: `${row.quantity} ${p.unit} · ${maskedLoc} · ${maskText(row.evidence)}` };
    }))} /></DetailBlock>}
    {rejectedQty > 0 && <DetailBlock title={uiText("拒收退换")}>{activeReceipts.filter(r => r.rejected > 0).map(r => { const left = round(r.rejected - receiptReturnedQuantity(r)); return <div className="mist-col" key={r.id} data-receipt-returns={r.id} style={{ gap: 4 }}>
      <div className="mist-row mist-module-actions"><span>{r.date}{uiText(" 收货拒收 ")}{r.rejected} {uiText(p.unit)}</span><span className="mist-spacer" />{left > 0 ? <Pill tone="warn">{left} {uiText(p.unit)}{uiText(" 待登记退换")}</Pill> : <Pill tone="ok">{uiText("已登记退换")}</Pill>}{left > 0 && can && !locked && p.state === 'approved' && <Button size="sm" onClick={() => onReturn(r)}>{uiText("登记退货 / 换货")}</Button>}</div>
      {(r.returns || []).map(row => {
        const carriedBy = (state.payables?.settlements || []).find(s => (s.state === 'pending' || s.state === 'confirmed') && (s.disputes || []).some(d => d.returnId === row.id));
        const returnReverseReason = p.state !== 'approved'
          ? uiText('当前状态不能办理该变动。')
          : carriedBy
            ? `${uiText('请先撤回或冲回对应结算')} · ${carriedBy.code}`
            : locked
              ? uiText('正在处理')
              : undefined;
        const reversedColon = locale === 'en-US' ? ': ' : '：';
        const reversedMeta = row.reversed
          ? [row.reversed.actor?.trim(), row.reversed.at ? shortWhen(row.reversed.at) : '', maskText(row.reversed.reason?.trim())].filter(Boolean).join(' · ')
          : '';
        return <div className="mist-row mist-module-actions" key={row.id} data-receipt-return={row.id} style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}><div className="mist-col" style={{ flex: '1 1 0%', minWidth: 0, gap: 2 }}><div className="mist-note" style={{ display: 'block' }}>{row.date}{uiText(" 退回 ")}{row.quantity} {uiText(p.unit)} · {uiText(row.disposition === 'replace' ? '供应商补发' : '不再补发')}{row.returnNo ? ` · ${maskText(row.returnNo)}` : ''}{row.freight ? ` · ${uiText('运费')} ${row.freight} ${p.currency}（${uiText(row.freightBy === 'supplier' ? '供应商承担' : '我方承担')}）` : ''}{row.deduction ? ` · ${uiText('扣款')} ${row.deduction} ${p.currency}` : ''} · {maskText(row.evidence)}</div>{row.reversed && <div className="mist-note" style={{ display: 'block' }}>{uiText('已冲回')}{reversedMeta ? `${reversedColon}${reversedMeta}` : ''}</div>}</div>{row.reversed ? <span style={{ flex: '0 0 auto' }}><Pill>{uiText("已冲回")}</Pill></span> : can && <span style={{ flex: '0 0 auto' }}><Button size="sm" variant="quiet" disabled={!!returnReverseReason} title={returnReverseReason} onClick={() => { if (!returnReverseReason) onReturnReverse(r, row); }}>{uiText("冲回")}</Button></span>}</div>;
      })}
    </div>; })}</DetailBlock>}
    <div className="mist-row mist-module-actions" style={{ flexWrap: 'wrap' }}>
      {activeBranch && onProduction && <Button icon={Factory} onClick={() => onProduction(activeBranch.id, p.lineId)}>{uiText('进入生产进度')}</Button>}
      {pendingIqc && onQc && <Button icon={BadgeCheck} onClick={() => onQc(pendingIqc.id, p.lineId)}>{uiText('查看来料 QC')}</Button>}
      {canGoShipping && srcOrder && <Button icon={CalendarClock} onClick={() => onShipping!(srcOrder.id, srcOrder.customerId, p.lineId, isDomesticOrder(srcOrder), activeBranch?.id)}>{uiText(isDomesticOrder(srcOrder) ? '去安排发货' : '排入出运计划')}</Button>}
      {inventory && onInventory && <Button onClick={onInventory}>{uiText("查看来源库存")}</Button>}
      {onSupplier && <Button onClick={onSupplier}>{uiText("供应商档案")}</Button>}
    </div>
    {!!groupDocs.length && <DetailBlock title={uiText("合同文件")}><RecordFiles ids={groupDocs.map(d => d.fileId)} /></DetailBlock>}
    {stageBalance && <FabricStageBalancePanel balance={stageBalance} canSeePrice={showPrice} canReadSuppliers={canReadSuppliers} />}
    <MaterialDeliveryPanel rows={deliveries} />
    <DetailBlock title={uiText("附件")}>
      <RecordFiles key={p.id} ids={p.fileIds} onAttach={can && stage === 'draft' ? onAttach : undefined} />
    </DetailBlock>
    {!!p.revisionHistory?.length && <RecordDisclosure title="审批版本">
      <Timeline events={p.revisionHistory.slice().reverse().map(revision => {
        const rawDest = (revision.snapshot.destination || '').trim();
        const safeRevDest = !rawDest || canReadSuppliers
          ? maskText(revision.snapshot.destination)
          : maskText(maskSupplierLocation(rawDest, state, false, { factory: revision.snapshot.supplier || p.supplier }));
        return { who: revision.decision?.actor || p.createdBy, when: businessWhen(revision.decision?.at || revision.submittedAt), text: <><div>{uiText("第 ")}{revision.revision}{uiText(" 版 · ")}{uiText(revision.decision ? status[revision.decision.decision] : '待审批')}</div><div>{maskSup(revision.snapshot.supplier)} · {maskText(revision.snapshot.description)} · {showPrice ? `${revision.snapshot.quantity} ${uiText(revision.snapshot.unit)} × ${formatPurchaseUnitPrice(revision.snapshot.price)} ${revision.snapshot.currency}` : `${revision.snapshot.quantity} ${uiText(revision.snapshot.unit)}`}</div><div>{maskText(revision.snapshot.terms)} · {safeRevDest} · {revision.snapshot.due}</div>{revision.decision && <div>{maskText(revision.decision.note)}</div>}<RecordFiles ids={revision.snapshot.fileIds} /></> };
      })} />
    </RecordDisclosure>}
    {!!p.amendments?.length && <RecordDisclosure title="合同变更">
      <Timeline events={p.amendments.slice().reverse().map(a => ({ who: a.decision?.actor || a.requester, when: shortWhen(a.decision?.at || a.withdrawnAt || a.submittedAt), text: <><div>{uiText(AMENDMENT_STATE[a.state])} · {purchaseAmendmentText(p, a) || uiText('单价变更（已隐藏）')}</div><div>{maskText(a.reason)}</div>{a.decision && <div>{maskText(a.decision.note)}</div>}<RecordFiles ids={a.fileIds} /></> }))} />
    </RecordDisclosure>}
    {(() => {
      const sup = canReadSuppliers ? (state.market?.suppliers || []).find(s => s.id === p.supplierId || s.name === p.supplier) : undefined;
      const email = (sup?.contacts || []).find(c => c.primary && c.email)?.email || (sup?.contacts || []).find(c => c.email)?.email || '';
      return <LinkedEmailsBlock state={state} link={{ kind: 'purchase', id: p.id }} defaultTo={email} defaultSubject={canReadSuppliers ? `${p.code} · ${p.supplier}` : p.code} extraLinks={sup ? [{ kind: 'supplier', id: sup.id }] : []} />;
    })()}
    <RecordDisclosure title="处理记录"><Events entity="procurement" id={p.id} /></RecordDisclosure>
  </DetailBody>;
}
