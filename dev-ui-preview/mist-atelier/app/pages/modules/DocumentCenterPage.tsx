import { addToMap } from '../../../../../server/src/shared/numericMap';
import { isCalendarDay, parseStrictBusinessInstant } from '../../../../../server/src/shared/mistBusinessClock';
import { businessInputInstant, businessNow } from '../../runtime/businessClock';
import {MistPresentedErrorContext} from '../../runtime/errorPresentation';
import {fulfillmentDocumentFamily} from '../../../../../server/src/shared/mistFulfillment';
import {BL_KIND_LABEL,DOCUMENT_TYPE_LABEL,DOCUMENT_TYPES,OWN_DOCUMENT_TYPES,PER_ORDER_TYPES,POST_DEPARTURE_TYPES,isOwnDocumentType,type BillOfLadingKind,type OwnDocumentType} from '../../../../../server/src/shared/mistDocumentTypes';
import {documentGenerationBlocker,generatedDocumentIssueProblem,cdDocumentIssueBasis} from '../../../../../server/src/shared/mistDocumentGeneration';
import {isDomesticShipment} from '../../../../../server/src/shared/mistDomesticTrade';
import {suggestedReceivableDue,shipmentReceivableDueCondition} from '../../../../../server/src/shared/mistTradeTerms';
import { isEnglishCatalogueLoaded, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { View } from '../../../../../types';
/** 单据中心：按准确出运与合同保留单据版本（新版本不覆盖旧版本）、正式文件与签发 / 归档记录；我方签发 CI / PL，外部机构单据只归档原件；CI 签发回到财务应收。 */
import React from 'react';
import { Anchor, Archive, Building2, Download, FileText, FilePlus2, Pencil, Plus, Receipt, SearchX, Stamp, XCircle } from 'lucide-react';
import { Button, Card, DataTable, Dropdown, EmptyState, Facts, MistPage, Mono, PageHeader, Pagination, Pill, Pipeline, SearchField, Segmented, Tabs, TextLink, Toolbar, useToast, type Column } from '../../../../../components/mist';
import type { MistCommand, MistFile, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { isCreditApplicationActive, isPendingFinanceMistInvoice, isRecognizedMistInvoice, lineAmountMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import type { FulfillmentDocument, FulfillmentShipment } from '../../../../../server/src/shared/mistFulfillment';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { preferredDomain, rememberPreferredDomain } from '../../runtime/domainPreference';
import { useNav } from '../../nav';
import { fmt } from '../../data';
import { ModuleEditorDialog, type ModuleEditorSpec, type ModuleField } from './ModuleWorkbench';
import { SEAL_KIND_LABEL, usableSeals } from './CompanySeals';
import { documentStatus, useRecordAttachment, type RecordAttachmentRun, documentTypeLabel, choices, emptyOption, Events, exportRecords, field, localNow, RecordFiles, text } from './fulfillmentKit';
export { documentStatus };
import { useRouteDraft, useRouteScope } from './useRouteDraft';
import { workspaceFileBundle } from '../../runtime/workspaceFileBundle';
import { downloadGeneratedBlob, requestGeneratedExport } from '../../runtime/exportRequests';
import { ActionBar, DetailBlock, DetailBody, ListDetail, shortWhen, useTablePagination, type ReasonedAction } from './pageKit';
import { MODE_LABEL, packingMatched } from './ShipmentsPage';
import { DOCUMENT_ISSUERS } from '../../runtime/tradeOptions';
import { FailureNotice } from '../../runtime/FailureNotice';
import { usePdfPreviewPrint } from '../../runtime/pdfPreviewPrint';
import { maxValidRevision, useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

type Tab = 'documents' | 'letterhead';
type Domain = FulfillmentShipment['domain'];
type DocType = FulfillmentDocument['type'];
type StatusFilter = 'active' | 'draft' | 'issued' | 'void';
type TypeFilter = 'all' | DocType;
const TYPE_LABEL: Record<DocType, string> = DOCUMENT_TYPE_LABEL;
const OWN = isOwnDocumentType;
/** Own documents bound to the shipment's open state; post-departure notices stay editable after sailing. */
const shipmentBound = (type: DocType) => OWN(type) && !POST_DEPARTURE_TYPES.includes(type);
const family = fulfillmentDocumentFamily;
const issuedShipmentDocuments = (state: MistState, shipmentId: string) =>
  state.fulfillment.documents.filter(d => d.shipmentId === shipmentId && d.status === 'issued');
const bundleBasis = (docs: FulfillmentDocument[]) => JSON.stringify(docs.map(d => [d.id, d.fileIds]));
/** Why the backend would refuse to issue / archive this draft, checked up-front so the reason is visible. */
export function issueBlocker(root: MistState, d: FulfillmentDocument) {
  const s = root.fulfillment.shipments.find(row => row.id === d.shipmentId);
  if (!s) return '出运不可用';
  if (shipmentBound(d.type) ? s.state === 'departed' || s.state === 'cancelled' : s.state === 'cancelled') return shipmentBound(d.type) ? '出运已离港或已取消' : '出运已取消';
  if (!d.fileIds.length) return OWN(d.type) ? '请先生成或上传正式单据文件' : '请先上传外部机构签发的原件';
  if (root.fulfillment.documents.some(o => o.id !== d.id && family(o) === family(d) && o.status === 'issued')) return '相同来源已有有效版本，请先作废';
  if(d.type==='CI'&&root.orders.find(o=>o.id===d.orderId)?.replacementSource&&!root.fulfillment.customs.some(c=>c.shipmentId===s.id&&c.replacementReviews?.some(r=>r.orderId===d.orderId&&r.unitPrice>0)))return '补发申报货值尚未核定';
  const genIssueProblem=generatedDocumentIssueProblem(root,d);if(genIssueProblem)return genIssueProblem;
  if (d.type === 'PL' && !packingMatched(root, s)) return '装箱分配与计划数量不一致';
  return '';
}
export function voidBlocker(root: MistState, d: FulfillmentDocument, canVoidRecognizedInvoice = true) {
  const s = root.fulfillment.shipments.find(row => row.id === d.shipmentId);
  if (!s || s.state === 'cancelled' || s.state === 'departed' && shipmentBound(d.type)) return '出运已离港或已取消，单据保留为历史';
  if (d.type === 'CI' && root.fulfillment.documents.some(o => o.shipmentId === d.shipmentId && o.orderId === d.orderId && o.type === 'DFT' && o.status === 'issued')) return '该订单已有已签发汇票，请先作废对应汇票';
  const inv = d.invoiceId ? root.invoices.find(row => row.id === d.invoiceId) : undefined;
  if (inv) {
    if (isRecognizedMistInvoice(inv) && !canVoidRecognizedInvoice) return '应收已财务确认，作废 CI 需要财务开票权限';
    if ((isRecognizedMistInvoice(inv) && inv.open !== inv.amount) || root.allocations.some(a => a.invoiceId === inv.id)) return 'CI 已有收款，请先走财务更正';
    const claimIds = new Set((root.platform?.claims || []).filter(c => c.invoiceId === inv.id && c.state !== 'Cancelled').map(c => c.id));
    const hasCredit = (root.platform?.credits || []).some(c => claimIds.has(c.claimId) || c.sourceInvoiceId === inv.id);
    const hasCreditApplication = (root.platform?.creditApplications || []).some(a => a.invoiceId === inv.id && isCreditApplicationActive(root, a));
    if (claimIds.size || hasCredit || hasCreditApplication) return 'CI 已有索赔或贷项事实，请先走财务更正';
  }
  return '';
}

const PAGE_SIZE = 20;

export function DocumentCenterPage() {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const attachExecRef = React.useRef<RecordAttachmentRun | null>(null);
  const presentedError = React.useContext(MistPresentedErrorContext);
  const { state, run, error, refresh, loading, saving, pending, pendingCreate, downloadFile, readFile, workspace, getLiveRevision } = useMistWorkspace(), session = useMistSession(), { go, route } = useNav(), toast = useToast();
  const attachFiles = useRecordAttachment((command, options) =>
    attachExecRef.current ? attachExecRef.current(command, options) : run(command, options),
  );
  const scope = useRouteScope();
  const pdfPreview = usePdfPreviewPrint(`${session.sessionKey}:${workspace?.id || ''}`);
  const [fileFailure, setFileFailure] = useRouteDraft('');
  const [bundling, setBundling] = React.useState(false);
  const bundleBusyRef = React.useRef(false);
  const bundleDispatchRef = React.useRef(false);
  const bundleRunIdRef = React.useRef(0);
  const bundleDispatchTimerRef = React.useRef<number | null>(null);
  const printBusyRef = React.useRef(false);
  const [pendingGeneratedDownload, setPendingGeneratedDownload] = React.useState<{ fileId: string; fallbackName: string; workspaceId?: string } | null>(null);
  React.useEffect(() => {
    bundleRunIdRef.current += 1;
    bundleBusyRef.current = false;
    bundleDispatchRef.current = false;
    if (bundleDispatchTimerRef.current !== null) {
      window.clearTimeout(bundleDispatchTimerRef.current);
      bundleDispatchTimerRef.current = null;
    }
    setBundling(false);
    return () => {
      if (bundleDispatchTimerRef.current !== null) {
        window.clearTimeout(bundleDispatchTimerRef.current);
        bundleDispatchTimerRef.current = null;
      }
    };
  }, [workspace?.id, route.section]);
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const hiddenCounterparties = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskDocText = React.useCallback(
    (raw?: string) => (raw && hiddenCounterparties.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterparties) : (raw || '')),
    [hiddenCounterparties],
  );
  const stripDocHiddenForSearch = React.useCallback(
    (raw?: string) => stripHiddenCounterpartyNames(raw, hiddenCounterparties, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenCounterparties, canReadCustomers, canReadSuppliers],
  );
  React.useEffect(() => {
    if (!pendingGeneratedDownload) return;
    if (pendingGeneratedDownload.workspaceId !== workspace?.id) {
      setPendingGeneratedDownload(null);
      return;
    }
    const found = state?.files.find(file => file.id === pendingGeneratedDownload.fileId);
    if (!found) return;
    const rawName = found.name || pendingGeneratedDownload.fallbackName;
    const fileToDownload = { ...found, name: maskDocText(rawName) };
    setPendingGeneratedDownload(null);
    const handleDownloadError = (cause: unknown) => {
      if (!scope.isCurrent()) return;
      const message = cause instanceof Error && cause.message ? cause.message : uiText('下载失败');
      setFileFailure(message);
      toast(message, 'bad');
    };
    try {
      void Promise.resolve(downloadFile(fileToDownload)).catch(handleDownloadError);
    } catch (cause) {
      handleDownloadError(cause);
    }
  }, [pendingGeneratedDownload, state?.files, workspace?.id, downloadFile, scope, setFileFailure, toast, maskDocText]);
  const can = session.hasPermission('customs:write'), canInvoices = session.hasPermission('invoices:read') && (!session.canAccessView || session.canAccessView(View.Invoices));
  const canVoidRecognizedInvoice = session.hasPermission('invoices:write');
  const canReadOrders = session.hasPermission('orders:read') && (!session.canAccessView || session.canAccessView(View.Orders));
  const [dialog, setDialog] = useRouteDraft<ModuleEditorSpec | null>(null);
  const [tab, setTab] = React.useState<Tab>('documents'), [domainChoice, setDomainChoice] = React.useState<Domain | null>(null);
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('active'), [typeFilter, setTypeFilter] = React.useState<TypeFilter>('all'), [query, setQuery] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [picked, setPicked] = React.useState<string | null>(route.id || null), [drawer, setDrawer] = React.useState(!!route.id);
  const scopeKey = `${workspace?.id ?? ''}\0${session.sessionKey || ''}\0${session.user?.id || ''}`;
  const computeDocLiveRevision = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const liveCdIssue = React.useRef({ state, workspaceId: workspace?.id, revision: computeDocLiveRevision(), loading, error, getLiveRevision });
  const routeIdRef = React.useRef(route.id);
  React.useLayoutEffect(() => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(workspace?.revision);
    const mergedRev = g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
    liveCdIssue.current = { state, workspaceId: workspace?.id, revision: mergedRev, loading, error, getLiveRevision };
    routeIdRef.current = route.id;
  }, [state, workspace?.id, workspace?.revision, loading, error, route.id, getLiveRevision]);
  const revLock = useRevisionLock(scopeKey, workspace?.revision, () => {
    bundleRunIdRef.current += 1;
    bundleBusyRef.current = false;
    bundleDispatchRef.current = false;
    printBusyRef.current = false;
    if (bundleDispatchTimerRef.current !== null) {
      window.clearTimeout(bundleDispatchTimerRef.current);
      bundleDispatchTimerRef.current = null;
    }
    setBundling(false);
    setPendingGeneratedDownload(null);
    setDialog(null);
    setFileFailure('');
    setTab('documents');
    setDomainChoice(null);
    setStatusFilter('active');
    setTypeFilter('all');
    setQuery('');
    setPicked(routeIdRef.current || null);
    setDrawer(!!routeIdRef.current);
  }, () => {
    const g = validRevision(liveCdIssue.current.getLiveRevision?.());
    const p = validRevision(liveCdIssue.current.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  });
  const canRef = React.useRef(can);
  canRef.current = can;
  const dialogSubmittingRef = React.useRef(false);
  const runWithLock = async (command: MistCommand, snap: LockSnapshot) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面状态已切换，请重新打开后操作');
    if (!canRef.current) throw new Error('当前账号没有单据维护权限');
    dialogSubmittingRef.current = true;
    try {
      const receipt = snap.expectedRevision !== undefined
        ? await run(command, { expectedRevision: snap.expectedRevision })
        : await run(command);
      revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      revLock.refreshOnConflict(snap, err);
      throw err;
    } finally {
      dialogSubmittingRef.current = false;
    }
  };
  React.useLayoutEffect(() => {
    attachExecRef.current = async (command, options) => {
      const snap = revLock.capture();
      if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面状态已切换，请重新打开后关联附件');
      if (!canRef.current) throw new Error('当前账号没有单据维护权限');
      const checkedRev = revLock.resolveRevision(options?.expectedRevision);
      if (checkedRev === undefined) throw new Error('单据资料未读取，请重新打开后核对');
      try {
        const receipt = await run(command, { expectedRevision: checkedRev });
        revLock.recordReceipt(checkedRev, receipt, snap.scope, snap.epoch);
        return receipt;
      } catch (err) {
        revLock.refreshOnConflict(snap, err);
        throw err;
      }
    };
  });
  React.useEffect(() => {
    if (route.id) {
      setPicked(route.id);
      setDrawer(true);
      setDomainChoice(null);
      setTab('documents');
    } else {
      setPicked(null);
      setDrawer(false);
    }
  }, [route.id]);
  React.useEffect(() => { if (!can && !dialogSubmittingRef.current) setDialog(null); }, [can, saving]);
  const f = state?.fulfillment, locked = saving || !!pending || !!pendingCreate;

  const { familyCountByKey, shipmentById, orderById, orderCodeById, conditionalDueOrderIds, conditionalDueOrderIdSet, fixedDueOrderIds } = React.useMemo(() => {
    const familyCount = new Map<string, number>();
    for (const d of f?.documents || []) {
      const k = family(d);
      addToMap(familyCount, k, 1);
    }
    const shipMap = new Map<string, FulfillmentShipment>();
    for (const s of f?.shipments || []) {
      if (!shipMap.has(s.id)) shipMap.set(s.id, s);
    }
    const ordMap = new Map<string, MistState['orders'][number]>();
    const ordCodeMap = new Map<string, string>();
    const condIds: string[] = [];
    const condSet = new Set<string>();
    const fixedIds: string[] = [];
    for (const o of state?.orders || []) {
      if (!ordMap.has(o.id)) {
        ordMap.set(o.id, o);
        ordCodeMap.set(o.id, o.code);
      }
      if (!o.replacementSource) {
        if (shipmentReceivableDueCondition(o.governance?.contract)) {
          condIds.push(o.id);
          condSet.add(o.id);
        } else {
          fixedIds.push(o.id);
        }
      }
    }
    return {
      familyCountByKey: familyCount,
      shipmentById: shipMap,
      orderById: ordMap,
      orderCodeById: ordCodeMap,
      conditionalDueOrderIds: condIds,
      conditionalDueOrderIdSet: condSet,
      fixedDueOrderIds: fixedIds,
    };
  }, [f?.documents, f?.documents.length, f?.shipments, f?.shipments.length, state?.orders, state?.orders.length]);

  const shipmentOf = (d: FulfillmentDocument) => shipmentById.get(d.shipmentId);
  const contextShipment = route.section ? shipmentById.get(route.section) : undefined;
  const hasContext = !!route.section, invalidContext = hasContext && !!state && !contextShipment;
  const docs = React.useMemo(
    () => (f?.documents || []).filter(d => !hasContext || d.shipmentId === route.section),
    [f?.documents, f?.documents.length, hasContext, route.section],
  );
  const routed = React.useMemo(() => route.id ? docs.find(d => d.id === route.id) : undefined, [docs, route.id]);
  const domainOf = React.useCallback((d: FulfillmentDocument): Domain => shipmentById.get(d.shipmentId)?.domain || 'garment', [shipmentById]);
  const domainCounts = React.useMemo(() => {
    let active = 0, garment = 0, fabric = 0, hasGarment = false, hasFabric = false;
    for (const d of docs) {
      const dom = domainOf(d);
      if (dom === 'garment') hasGarment = true; else hasFabric = true;
      if (d.status !== 'void') {
        active++;
        if (dom === 'garment') garment++; else fabric++;
      }
    }
    return { active, garment, fabric, hasGarment, hasFabric };
  }, [docs, domainOf]);
  const domain: Domain = domainChoice || (routed ? domainOf(routed) : undefined) || contextShipment?.domain || preferredDomain({ userId: session.user?.id, workspaceId: workspace?.id, state }) || (domainCounts.hasGarment || !domainCounts.hasFabric ? 'garment' : 'fabric');
  const inDomain = React.useMemo(() => hasContext ? docs : docs.filter(d => domainOf(d) === domain), [hasContext, docs, domainOf, domain]);
  const hiddenSections = React.useMemo(() => new Set(workspace?.access?.hidden?.map(section => section.key) ?? []), [workspace?.access?.hidden]);
  const canSeeReceivables = canInvoices && !hiddenSections.has('receivables');
  const canReadCustomersRef = React.useRef(canReadCustomers);
  canReadCustomersRef.current = canReadCustomers;
  const canReadSuppliersRef = React.useRef(canReadSuppliers);
  canReadSuppliersRef.current = canReadSuppliers;
  const prevCanReadCustomersRef = React.useRef(canReadCustomers);
  const prevCanReadSuppliersRef = React.useRef(canReadSuppliers);
  const editingDraftMaskedRef = React.useRef(false);
  React.useEffect(() => {
    const hadCust = prevCanReadCustomersRef.current;
    const hadSup = prevCanReadSuppliersRef.current;
    prevCanReadCustomersRef.current = canReadCustomers;
    prevCanReadSuppliersRef.current = canReadSuppliers;
    if (((hadCust && !canReadCustomers) || (hadSup && !canReadSuppliers)) && editingDraftMaskedRef.current && !dialogSubmittingRef.current) {
      editingDraftMaskedRef.current = false;
      setDialog(null);
    }
  }, [canReadCustomers, canReadSuppliers, setDialog]);
  const isDraftProtectedForCustomer = React.useCallback(
    (d: FulfillmentDocument) =>
      (!canReadCustomers || !canReadSuppliers) && (
        maskDocText(d.title) !== (d.title || '')
        || maskDocText(d.content) !== (d.content || '')
        || maskDocText(d.externalIssue?.issuer) !== (d.externalIssue?.issuer || '')
        || maskDocText(d.externalIssue?.evidence) !== (d.externalIssue?.evidence || '')
      ),
    [canReadCustomers, canReadSuppliers, maskDocText],
  );
  const displayCustomer = (raw?: string) => (canReadCustomers ? (raw || '') : (raw ? uiText('已隐藏') : ''));
  const needle = query.trim().toLowerCase();
  const orderCode = (id: string) => orderCodeById.get(id) || '';
  const searched = React.useMemo(() => inDomain.filter(d => {
    if (typeFilter !== 'all' && d.type !== typeFilter) return false;
    if (!needle) return true;
    const ship = shipmentById.get(d.shipmentId);
    return `${d.number} ${stripDocHiddenForSearch(d.externalRef || '')} ${stripDocHiddenForSearch(d.title)} ${d.type} ${ship?.code || ''} ${canReadCustomers ? (ship?.customer || '') : ''} ${orderCodeById.get(d.orderId) || ''} ${stripDocHiddenForSearch(d.externalIssue?.issuer || '')}`.toLowerCase().includes(needle);
  }), [inDomain, typeFilter, needle, shipmentById, orderCodeById, canReadCustomers, stripDocHiddenForSearch]);
  const statusCounts = React.useMemo(() => {
    const out: Record<StatusFilter, number> = { active: 0, draft: 0, issued: 0, void: 0 };
    for (const d of searched) {
      out[d.status]++;
      if (d.status !== 'void') out.active++;
    }
    return out;
  }, [searched]);
  const count = (value: StatusFilter) => statusCounts[value];
  const rows = React.useMemo(() => {
    const order: Record<FulfillmentDocument['status'], number> = { draft: 0, issued: 1, void: 2 };
    return searched.filter(d => statusFilter === 'active' ? d.status !== 'void' : d.status === statusFilter)
      .sort((a, b) => order[a.status] - order[b.status] || (shipmentById.get(a.shipmentId)?.code || '').localeCompare(shipmentById.get(b.shipmentId)?.code || '') || a.type.localeCompare(b.type) || b.version - a.version);
  }, [searched, statusFilter, shipmentById]);
  const pageFilterKey = `${session.sessionKey}\0${workspace?.id ?? ''}\0${tab}\0${domain}\0${statusFilter}\0${typeFilter}\0${query}\0${route.section ?? ''}`;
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
  const selected = rows.find(d => d.id === picked) || (picked ? docs.find(d => d.id === picked) : undefined);
  const issuedForBundle = React.useMemo(
    () => state && contextShipment && !contextShipment.hiddenCount ? issuedShipmentDocuments(state, contextShipment.id) : [],
    [state, contextShipment, contextShipment?.hiddenCount, f?.documents, f?.documents.length],
  );

  function downloadBundle() {
    if (!state || !contextShipment || !issuedForBundle.length || bundleBusyRef.current || bundleDispatchRef.current) return;
    // 防同 tick 同步双击重复派发确认事件；实际执行期由 bundleBusyRef 锁住，取消确认弹窗后下一事件循环即可重试。
    bundleDispatchRef.current = true;
    const runId = ++bundleRunIdRef.current;
    const snap = revLock.capture();
    const shipmentId = contextShipment.id, workspaceId = workspace?.id, basis = bundleBasis(issuedForBundle);
    const isCurrent = () => {
      const current = liveCdIssue.current;
      return revLock.isCurrent(snap.scope, snap.epoch) && bundleRunIdRef.current === runId && scope.isCurrent() && current.workspaceId === workspaceId && !!current.state &&
        current.state.fulfillment.shipments.some(s => s.id === shipmentId && !s.hiddenCount) &&
        bundleBasis(issuedShipmentDocuments(current.state, shipmentId)) === basis;
    };
    setFileFailure('');
    try {
      const incomplete = issuedForBundle.find(d => !d.fileIds.length);
      if (incomplete) throw new Error(ui`${maskDocText(incomplete.number || incomplete.title)} 缺少正式原件`);
      const refs = [...new Set(issuedForBundle.flatMap(d => d.fileIds))]
        .map(fileId => ({ fileId, name: maskDocText(state.files.find(f => f.id === fileId)?.name || '正式单据') }));
      const name = contextShipment.code + '-正式单据';
      requestGeneratedExport({ filename: name + '.zip', rowCount: refs.length, run: async () => {
        if (!revLock.isCurrent(snap.scope, snap.epoch) || bundleRunIdRef.current !== runId || !scope.isCurrent() || bundleBusyRef.current) return;
        bundleBusyRef.current = true;
        setBundling(true);
        try {
          const result = await workspaceFileBundle(refs, state.files, readFile, {
            name, date: issuedForBundle[0].issuedAt || issuedForBundle[0].createdAt, isCurrent, formatName: maskDocText,
          });
          if (!isCurrent()) return;
          downloadGeneratedBlob(new Blob([new Uint8Array(result.bytes).buffer], { type: 'application/zip' }), result.name);
        } catch (cause) {
          if (revLock.isCurrent(snap.scope, snap.epoch) && bundleRunIdRef.current === runId && scope.isCurrent()) setFileFailure(cause instanceof Error ? cause.message : String(cause));
        } finally {
          if (revLock.isCurrent(snap.scope, snap.epoch) && bundleRunIdRef.current === runId) {
            bundleBusyRef.current = false;
            setBundling(false);
          }
        }
      } });
      if (bundleDispatchTimerRef.current !== null) window.clearTimeout(bundleDispatchTimerRef.current);
      bundleDispatchTimerRef.current = window.setTimeout(() => {
        if (revLock.isCurrent(snap.scope, snap.epoch) && bundleRunIdRef.current === runId) {
          bundleDispatchRef.current = false;
          bundleDispatchTimerRef.current = null;
        }
      }, 0);
    } catch (cause) {
      if (revLock.isCurrent(snap.scope, snap.epoch) && bundleRunIdRef.current === runId) {
        bundleDispatchRef.current = false;
        bundleBusyRef.current = false;
        setBundling(false);
        setFileFailure(cause instanceof Error ? cause.message : String(cause));
      }
    }
  }

  async function printOriginal(file: MistFile) {
    if (printBusyRef.current) return;
    const snap = revLock.capture();
    const workspaceId = workspace?.id;
    const isCurrent = () => revLock.isCurrent(snap.scope, snap.epoch) && scope.isCurrent() && liveCdIssue.current.workspaceId === workspaceId;
    printBusyRef.current = true;
    setFileFailure('');
    try {
      const safeFileName = maskDocText(file.name);
      await pdfPreview.open({
        title: safeFileName || '单据预览',
        filename: safeFileName || 'document.pdf',
        loadBlob: () => readFile(file),
        isCurrent,
      });
    } catch (cause) {
      if (isCurrent()) setFileFailure(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (revLock.isCurrent(snap.scope, snap.epoch)) {
        printBusyRef.current = false;
      }
    }
  }

  const pick = (d: FulfillmentDocument) => { setPicked(d.id); setDrawer(true); const { view, id: _id, ...target } = route; go(view, d.id, target, { keepScroll: true }); };
  const changeDomain = (value: Domain) => { setDomainChoice(value); rememberPreferredDomain(value, { userId: session.user?.id, workspaceId: workspace?.id }); setStatusFilter('active'); setPicked(null); };
  const meUserId = session.user?.id || '';
  const isShipmentWritableForDocs = React.useCallback(
    (s: FulfillmentShipment | undefined): boolean =>
      Boolean(
        s &&
        !s.hiddenCount &&
        (!Array.isArray(workspace?.access?.manageableCustomerIds) ||
          ((s.lines?.length ?? 0) > 0 &&
            (!state || s.lines.every(l => isOrderWritableInScope(orderById.get(l.orderId), state, workspace?.access, meUserId))))),
      ),
    [state, orderById, workspace?.access, meUserId],
  );
  const shipments = React.useMemo(
    () => (f?.shipments || []).filter(s => s.state !== 'cancelled' && !isDomesticShipment({ orders: state?.orders || [] }, s) && (!hasContext || s.id === route.section) && isShipmentWritableForDocs(s)),
    [f?.shipments, state?.orders, hasContext, route.section, isShipmentWritableForDocs],
  );
  const shipmentsRef = React.useRef(shipments);
  shipmentsRef.current = shipments;
  const shipmentSelectOptions = () => [
    emptyOption,
    ...shipmentsRef.current.map(row => ({
      value: row.id,
      label: row.customer ? `${row.code} · ${canReadCustomersRef.current ? row.customer : uiText('已隐藏')}` : row.code,
    })),
  ];
  const contractDueTerms=(orderId:string)=>{
    const liveState = liveCdIssue.current.state ?? state;
    const ord = liveState?.orders.find(o => o.id === orderId) ?? orderById.get(orderId);
    return shipmentReceivableDueCondition(ord?.governance?.contract)?.terms||'';
  };
  const isLiveConditionalDueOrder = (orderId: string): boolean => {
    const liveState = liveCdIssue.current.state ?? state;
    const ord = liveState?.orders.find(o => o.id === orderId) ?? orderById.get(orderId);
    return Boolean(ord && !ord.replacementSource && shipmentReceivableDueCondition(ord.governance?.contract));
  };
  const isLiveReplacementOrder = (orderId: string): boolean => {
    const liveState = liveCdIssue.current.state ?? state;
    const ord = liveState?.orders.find(o => o.id === orderId) ?? orderById.get(orderId);
    return Boolean(ord?.replacementSource);
  };
  const ciDueFields:ModuleField[]=[
    {...field('dueDate','应收到期日','date'),when:[{key:'type',values:['CI']},{key:'orderId',match:id=>Boolean(id)&&!isLiveReplacementOrder(id)&&!isLiveConditionalDueOrder(id)}]},
    {...field('conditionalDueTerms','合同账期','text',false),readonly:true,when:[{key:'type',values:['CI']},{key:'orderId',match:id=>Boolean(id)&&isLiveConditionalDueOrder(id)}]},
  ];
  const orderOptionsForShipment=(shipmentId:string)=>{
    const liveState = liveCdIssue.current.state ?? state;
    const ship = liveState?.fulfillment.shipments.find(row => row.id === shipmentId) ?? shipmentById.get(shipmentId);
    const ids = ship ? [...new Set(ship.lines.map(line => line.orderId))] : [];
    const codeOf = (id: string) => liveState?.orders.find(o => o.id === id)?.code || orderCode(id) || '订单不可用';
    return [emptyOption,...(ids.length?ids.map(id=>({value:id,label:codeOf(id)})):(liveState?.orders||[]).filter(o => !liveState || isOrderWritableInScope(o, liveState, workspace?.access, meUserId)).map(o=>({value:o.id,label:o.code})))];
  };
  const dueOrderChange=(key:string,value:unknown,values:Record<string,unknown>)=>{
    const liveState = liveCdIssue.current.state ?? state;
    if(key==='shipmentId'){
      const shipId=String(value||'');
      const ship=liveState?.fulfillment.shipments.find(row=>row.id===shipId)??shipmentById.get(shipId);
      const ids=ship?[...new Set(ship.lines.map(line=>line.orderId))]:[];
      const currentOrder=String(values.orderId||'');
      const nextOrder=ids.length===1?ids[0]:ids.includes(currentOrder)?currentOrder:'';
      const contract=(liveState?.orders.find(o=>o.id===nextOrder)??orderById.get(nextOrder))?.governance?.contract;
      const firstCi=(liveState?.fulfillment.documents||f?.documents||[]).find(d=>d.shipmentId===shipId&&d.type==='CI');
      const nextDue=isLiveConditionalDueOrder(nextOrder)?'':firstCi?.dueDate||suggestedReceivableDue(contract?.paymentNote,ship?.transport?.etd||ship?.plannedDate);
      return {orderId:nextOrder,conditionalDueTerms:contractDueTerms(nextOrder),dueDate:nextDue};
    }
    const orderId=key==='orderId'?String(value):String(values.orderId||'');
    const shipId=String(values.shipmentId||'');
    const ship=liveState?.fulfillment.shipments.find(row=>row.id===shipId)??shipmentById.get(shipId);
    const contract=(liveState?.orders.find(o=>o.id===orderId)??orderById.get(orderId))?.governance?.contract;
    const autoDue=key==='orderId'&&!String(values.dueDate||'')?suggestedReceivableDue(contract?.paymentNote,ship?.transport?.etd||ship?.plannedDate):undefined;
    return {conditionalDueTerms:contractDueTerms(orderId),...(isLiveConditionalDueOrder(orderId)?{dueDate:''}:autoDue?{dueDate:autoDue}:{})};
  };
  const docSpec = (d?: FulfillmentDocument, base?: FulfillmentDocument): ModuleEditorSpec => {
    const snap = revLock.capture();
    const src = d || base, fixed = !!src;
    const s = src ? f?.shipments.find(row => row.id === src.shipmentId) : contextShipment;
    editingDraftMaskedRef.current = Boolean(src);
    return { title: d ? '编辑单据草稿' : base ? `基于 V${base.version} 建立新版本` : '新建单据', submitLabel: d ? '保存草稿' : '保存为草稿',
      fields: [
        ...(fixed ? [] : [{ ...field('shipmentId', '准确出运', 'select', true, shipmentSelectOptions()), optionsOf: () => shipmentSelectOptions() }, field('type', '单据类型', 'select', true, (DOCUMENT_TYPES as readonly DocType[]).map(value => ({ value, label: TYPE_LABEL[value] })))]),
        ...(fixed ? [] : [{ ...field('orderId', '对应订单', 'select', true), optionsOf: values => orderOptionsForShipment(String(values.shipmentId || s?.id || '')), when: {key:'type',values:[...PER_ORDER_TYPES]} }]),
        field('number', '实际单据编号'),
        ...(!fixed || src?.type === 'CI' ? [{ ...field('externalRef', '外部/自编发票号', 'text', false), placeholder: '如 PRLS2612005（选填）', ...(!fixed ? { when: { key: 'type', values: ['CI'] } } : {}) }] : []),
        field('title', '标题'),
        ...(!fixed || src?.type === 'CI' ? ciDueFields : []),
        field('content', '单据正文', 'textarea'),
      ],
      initialValues: { shipmentId: src?.shipmentId || (hasContext ? route.section || '' : ''), type: src?.type || 'PL', orderId: src?.orderId || '', number: d?.number || '', externalRef: src?.externalRef || '', title: src?.title || '', dueDate: isLiveConditionalDueOrder(src?.orderId||'')?'':src?.dueDate||'',conditionalDueTerms:contractDueTerms(src?.orderId||''), content: src?.content || '' },
      derive:dueOrderChange,
      submit: v => {
        const docType = (src?.type || text(v, 'type')) as DocType;
        const resolvedOrderId = src ? src.orderId : text(v, 'orderId');
        const conditionalDue = isLiveConditionalDueOrder(resolvedOrderId);
        const rawDueDate = text(v, 'dueDate').trim();
        if (docType === 'CI' && !conditionalDue && !isLiveReplacementOrder(resolvedOrderId) && rawDueDate && !isCalendarDay(rawDueDate)) {
          throw new Error('应收到期日格式无效');
        }
        const extRef = docType === 'CI' ? text(v, 'externalRef').trim() : undefined;
        return runWithLock({ type: 'fulfillment.documents.save', payload: { ...(d ? { id: d.id } : {}), ...(base ? { baseDocumentId: base.id } : {}), shipmentId: src?.shipmentId || text(v, 'shipmentId'), orderId: resolvedOrderId, type: docType, number: text(v, 'number'), ...(docType === 'CI' ? { externalRef: extRef } : {}), title: text(v, 'title'), dueDate: conditionalDue ? '' : rawDueDate, content: text(v, 'content'), fileIds: d?.fileIds || [] } }, snap);
      } };
  };
  const generateSpec = (s?: FulfillmentShipment, presetType?: OwnDocumentType, presetOrder?: string): ModuleEditorSpec => {
    const snap = revLock.capture();
    const target = s || contextShipment, orderOptions = (target ? [...new Set(target.lines.map(line => line.orderId))] : []).map(id => ({ value: id, label: orderCode(id) || '订单不可用' }));
    const firstCi = (f?.documents || []).find(d => d.shipmentId === target?.id && d.type === 'CI');
    const draftCiOf = (shipId: string, ordId: string) =>
      (f?.documents || []).find(d => d.shipmentId === shipId && d.type === 'CI' && d.orderId === ordId && d.status === 'draft');
    const defaultCiExternalRef = (shipId: string, ordId: string) => {
      if (!shipId || !ordId) return '';
      const draft = draftCiOf(shipId, ordId);
      if (draft) return draft.externalRef || '';
      const ordered = (f?.documents || [])
        .filter(d => d.shipmentId === shipId && d.type === 'CI' && d.orderId === ordId)
        .sort((a, b) => b.version - a.version);
      return (ordered.find(d => d.status !== 'void') || ordered[0])?.externalRef || '';
    };
    return { title: '生成单据', submitLabel: '生成',
      fields: [
        ...(target ? [] : [{ ...field('shipmentId', '准确出运', 'select', true, shipmentSelectOptions()), optionsOf: () => shipmentSelectOptions() }]),
        field('type', '单据类型', 'select', true, (OWN_DOCUMENT_TYPES as readonly OwnDocumentType[]).map(value => ({ value, label: TYPE_LABEL[value] }))),
        { ...field('orderId', '对应订单', 'select', true), optionsOf: values => orderOptionsForShipment(String(target?.id || values.shipmentId || '')), when: { key: 'type', values: [...PER_ORDER_TYPES] } },
        ...ciDueFields,
        { ...field('externalRef', '外部/自编发票号', 'text', false), placeholder: '如 PRLS2612005（选填）', when: { key: 'type', values: ['CI'] } },
      ],
      initialValues: (() => {
        const orderId = presetOrder || (orderOptions.length === 1 ? orderOptions[0].value : ''), contract = state?.orders.find(o => o.id === orderId)?.governance?.contract;
        const matchedDraftCi = target?.id && orderId ? draftCiOf(target.id, orderId) : undefined;
        return { shipmentId: target?.id || '', type: presetType || 'CI', orderId, dueDate: conditionalDueOrderIds.includes(orderId)?'':matchedDraftCi?.dueDate || firstCi?.dueDate || suggestedReceivableDue(contract?.paymentNote, target?.transport?.etd || target?.plannedDate),conditionalDueTerms:contractDueTerms(orderId), externalRef: target?.id && orderId ? defaultCiExternalRef(target.id, orderId) : '' };
      })(),
      derive: (key, value, values) => {
        const next = dueOrderChange(key, value, values);
        if (key === 'shipmentId' || key === 'orderId') {
          const shipId = target?.id || (key === 'shipmentId' ? String(value || '') : String(values.shipmentId || ''));
          const nextOrderId = key === 'shipmentId' ? String(next.orderId || '') : String(value || '');
          return { ...next, externalRef: defaultCiExternalRef(shipId, nextOrderId) };
        }
        return next;
      },
      submit: async v => {
        const liveState = liveCdIssue.current.state ?? state;
        const shipmentId = target?.id || text(v, 'shipmentId'), type = text(v, 'type') as OwnDocumentType, orderId = PER_ORDER_TYPES.includes(type) ? text(v, 'orderId') : undefined;
        const blocked = liveState ? documentGenerationBlocker(liveState, liveState.fulfillment.shipments.find(row => row.id === shipmentId), type, orderId) : null;
        if (blocked) throw new Error(blocked);
        const conditionalDue = isLiveConditionalDueOrder(orderId || '');
        const rawDueDate = text(v, 'dueDate').trim();
        if (type === 'CI' && !conditionalDue && !isLiveReplacementOrder(orderId || '') && rawDueDate && !isCalendarDay(rawDueDate)) {
          throw new Error('应收到期日格式无效');
        }
        const extRef = type === 'CI' ? text(v, 'externalRef').trim() : '';
        const existingCiDraft = type === 'CI' && orderId ? draftCiOf(shipmentId, orderId) : undefined;
        const includeExternalRef = type === 'CI' && (!!extRef || !!existingCiDraft?.externalRef);
        const sourceWorkspaceId = workspace?.id;
        const receipt = await runWithLock({
          type: 'fulfillment.documents.generate',
          payload: {
            shipmentId,
            type,
            ...(orderId ? { orderId } : {}),
            ...(type === 'CI' && !conditionalDue && rawDueDate ? { dueDate: rawDueDate } : {}),
            ...(includeExternalRef ? { externalRef: extRef } : {}),
          },
        }, snap);
        if (!revLock.isCurrent(snap.scope, snap.epoch) || !scope.isCurrent() || liveCdIssue.current.workspaceId !== sourceWorkspaceId) return;
        const id = String(receipt?.result?.id || ''), fileId = receipt?.result?.fileId;
        if (id) { setPicked(id); setDrawer(true); }
        if (typeof fileId === 'string') {
          setFileFailure('');
          const shipmentCode = f?.shipments.find(row => row.id === shipmentId)?.code || target?.code || '';
          const fallbackName = shipmentCode ? `${TYPE_LABEL[type]}-${shipmentCode}.pdf` : `${TYPE_LABEL[type]}.pdf`;
          const realFile = liveCdIssue.current.state?.files.find(file => file.id === fileId);
          if (realFile) {
            const handleDownloadError = (cause: unknown) => {
              if (!scope.isCurrent() || liveCdIssue.current.workspaceId !== sourceWorkspaceId) return;
              const message = cause instanceof Error && cause.message ? cause.message : uiText('下载失败');
              setFileFailure(message);
              toast(uiText(message), 'bad');
            };
            try {
              void Promise.resolve(downloadFile({ ...realFile, name: maskDocText(realFile.name || fallbackName) })).catch(handleDownloadError);
            } catch (cause) {
              handleDownloadError(cause);
            }
          } else if (fileId) {
            setPendingGeneratedDownload({ fileId, fallbackName, workspaceId: sourceWorkspaceId });
          }
        }
      } };
  };
  const blSpec = (d: FulfillmentDocument): ModuleEditorSpec => {
    const snap = revLock.capture();
    const si = (f?.documents || []).filter(x => x.shipmentId === d.shipmentId && x.type === 'SI' && x.status !== 'void');
    const currentSiId = d.bl?.siDocumentId && si.some(x => x.id === d.bl!.siDocumentId) ? d.bl.siDocumentId : '';
    const isIssued = d.status === 'issued';
    const isReleased = !!d.bl?.released;
    const lockBlNo = isIssued;
    const lockKind = (isIssued && !!d.bl) || isReleased;
    const lockOriginals = isIssued && !!d.bl;
    return { title: `提单 ${d.bl?.blNo || d.number}`, submitLabel: '保存',
      fields: [
        { ...field('blNo', '提单号'), ...(lockBlNo ? { readonly: true } : {}) },
        { ...field('kind', '放货方式', 'select', true, (Object.keys(BL_KIND_LABEL) as BillOfLadingKind[]).map(value => ({ value, label: BL_KIND_LABEL[value] }))), ...(lockKind ? { readonly: true } : {}) },
        { ...field('originals', '正本份数', 'number'), min: 1, max: 6, step: '1', when: { key: 'kind', values: ['original'] }, ...(lockOriginals ? { readonly: true } : {}) },
        ...(si.length ? [field('siDocumentId', '提单补料', 'select', false, [{ value: '', label: '未关联' }, ...si.map(x => ({ value: x.id, label: `${x.number} · V${x.version}` }))])] : []),
        ...(!d.bl?.draftConfirmed ? [field('confirmDraft', '提单草稿核对依据', 'textarea', false)] : []),
        ...(d.bl?.draftConfirmed && !d.bl.released ? [{ ...field('release', '电放 / 放货依据', 'textarea', false), when: { key: 'kind', values: ['telex', 'seaway'] } }] : [])],
      initialValues: { blNo: d.bl?.blNo || d.number || '', kind: d.bl?.kind || 'original', originals: d.bl?.originals || 3, siDocumentId: d.bl ? currentSiId : (si.length === 1 ? si[0].id : ''), confirmDraft: '', release: '' },
      submit: v => {
        const siDocumentId = text(v, 'siDocumentId');
        const kind = text(v, 'kind') as BillOfLadingKind;
        let originals = 0;
        if (kind === 'original') {
          const rawOriginals = text(v, 'originals').trim();
          if (!/^[1-6]$/.test(rawOriginals)) throw new Error('正本份数须为 1 至 6 的整数');
          originals = Number(rawOriginals);
        }
        return runWithLock({ type: 'fulfillment.documents.bl', payload: { id: d.id, blNo: text(v, 'blNo'), kind, originals, ...(siDocumentId ? { siDocumentId } : d.bl?.siDocumentId ? { siDocumentId: '' } : {}), ...(text(v, 'confirmDraft').trim() ? { confirmDraft: text(v, 'confirmDraft') } : {}), ...(text(v, 'release').trim() ? { release: text(v, 'release') } : {}) } }, snap);
      } };
  };
  const issueSpec = (d: FulfillmentDocument): ModuleEditorSpec => {
    const snap = revLock.capture();
    const sourceWorkspaceId=workspace?.id,cdSource=d.type==='CD'&&state?cdDocumentIssueBasis(state,d):'';
    const order = state?.orders.find(o => o.id === d.orderId), s = f?.shipments.find(row => row.id === d.shipmentId);
    const ciLines = d.type === 'CI' && order && s && !order.replacementSource ? s.lines.filter(l => l.orderId === order.id) : null;
    const ciHasMissingPrice = !!ciLines && ciLines.some(l => { const price = state?.orderLines.find(x => x.id === l.lineId)?.price; return typeof price !== 'number' || !Number.isFinite(price); });
    let ciAmountInvalid = false;
    let amount: number | null = null;
    if (ciLines && !ciHasMissingPrice) {
      let totalMinor = 0;
      for (const l of ciLines) {
        const line = state?.orderLines.find(x => x.id === l.lineId);
        if (!line) { ciAmountInvalid = true; break; }
        try {
          totalMinor += lineAmountMinor(l.quantity, line.price);
        } catch {
          ciAmountInvalid = true;
          break;
        }
      }
      if (!ciAmountInvalid && Number.isSafeInteger(totalMinor)) {
        amount = totalMinor / 100;
      } else {
        ciAmountInvalid = true;
      }
    }
    // 指定用印人签发系统生成的单据时可选章盖印；其他人签发不带章，不显示这两项。
    const sealSelectOptions = (currentState: MistState | null | undefined) => {
      const list = d.generated?.length ? usableSeals(currentState, session.user?.id) : [];
      return [{ value: '', label: '不盖章' }, ...list.map(seal => ({ value: seal.id, label: `${seal.name} · ${SEAL_KIND_LABEL[seal.kind]}` }))];
    };
    const seals = d.generated?.length ? usableSeals(state, session.user?.id) : [];
    const sealFields: ModuleField[] = seals.length
      ? [
          { ...field('sealId', '加盖印章', 'select', false, sealSelectOptions(state)), optionsOf: () => sealSelectOptions(liveCdIssue.current.state) },
          { ...field('sealReason', '用印事由', 'text', true), when: { key: 'sealId', notEmpty: true } },
        ]
      : [];
    const condition = d.receivableDueCondition;
    const dueText = condition?.terms || (d.dueDate ? ui`到期 ${d.dueDate}` : uiText('到期日未填写'));
    const review = uiText(condition?.kind === 'deliveryAcceptance' ? '待财务核对验收资料' : '待财务确认金额');
    return { title: `签发 ${d.number} · V${d.version}`, submitLabel: '确认签发', ...(ciLines ? { description: ciHasMissingPrice ? ui`将生成应收：${uiText('待核对（缺行单价）')}，${dueText}，${review}。` : ciAmountInvalid || amount === null ? ui`将生成应收：${uiText('待核对（行金额异常）')}，${dueText}，${review}。` : ui`将生成应收 ${order!.currency} ${fmt(amount, 2)}，${dueText}，${review}。` } : {}), fields: sealFields, initialValues: seals.length ? { sealId: '', sealReason: '' } : {},
      submit: async v => {
        if (!canRef.current) throw new Error('当前账号没有单据维护权限');
        const chosenSealId = text(v, 'sealId');
        const command={type:'fulfillment.documents.issue' as const,payload:{id:d.id,...(chosenSealId?{sealId:chosenSealId,sealReason:text(v,'sealReason').trim()}:{})}};
        const checked=liveCdIssue.current;
        const checkedRev=revLock.resolveRevision(maxValidRevision(checked.getLiveRevision?.(),checked.revision));
        if(!revLock.isCurrent(snap.scope,snap.epoch)||!checked.state||!checked.workspaceId||checked.loading||checked.error||checkedRev===undefined)throw new Error('单据资料未读取，请重新打开后核对');
        const current=checked.state.fulfillment.documents.find(row=>row.id===d.id);
        if(checked.workspaceId!==sourceWorkspaceId||!current||current.status!=='draft')throw new Error('单据已更新，请重新打开后核对');
        if (chosenSealId && !usableSeals(checked.state, session.user?.id).some(seal => seal.id === chosenSealId)) {
          throw new Error('所选印章当前不可用，请重新选择');
        }
        const problem=generatedDocumentIssueProblem(checked.state,current);if(problem)throw new Error(problem);
        if(d.type==='CD'&&cdDocumentIssueBasis(checked.state,current)!==cdSource)throw new Error('报关资料或原件已更新，请重新打开后核对');
        dialogSubmittingRef.current = true;
        try {
          const receipt=await run(command,{expectedRevision:checkedRev});
          revLock.recordReceipt(checkedRev,receipt,snap.scope,snap.epoch);
          return receipt;
        } catch (err) {
          revLock.refreshOnConflict(snap, err);
          throw err;
        } finally {
          dialogSubmittingRef.current = false;
        }
      } };
  };
  const archiveSpec = (d: FulfillmentDocument): ModuleEditorSpec => {
    const sourceWorkspaceId = workspace?.id;
    const snap = revLock.capture();
    return {
      title: '归档外部机构原件', submitLabel: '归档原件', description: `${uiText(TYPE_LABEL[d.type])} ${d.number} · 以外部机构签发的原件为准。`, fields: [field('issuer', '外部签发机构', 'choice', true, DOCUMENT_ISSUERS), field('at', '实际签发时间', 'datetime-local'), field('evidence', '原件来源依据', 'textarea')], initialValues: { issuer: '', at: localNow(), evidence: '' },
      submit: v => {
        const checked = liveCdIssue.current;
        if (!revLock.isCurrent(snap.scope, snap.epoch) || !checked.state || !checked.workspaceId || checked.loading || checked.error) throw new Error('单据资料未读取，请重新打开后核对');
        const current = checked.state.fulfillment.documents.find(row => row.id === d.id);
        if (checked.workspaceId !== sourceWorkspaceId || !current || current.status !== 'draft') throw new Error('单据已更新，请重新打开后核对');
        const rawAt = text(v, 'at').trim();
        if (!rawAt || parseStrictBusinessInstant(rawAt) === null) throw new Error('实际签发时间格式无效');
        const atIso = businessInputInstant(rawAt);
        const atMs = parseStrictBusinessInstant(atIso);
        if (atMs === null) throw new Error('实际签发时间格式无效');
        if (atMs > businessNow().getTime() + 1000) throw new Error('实际签发时间不能晚于当前时间');
        const command = { type: 'fulfillment.documents.archiveExternal' as const, payload: { id: d.id, issuer: text(v, 'issuer'), at: atIso, evidence: text(v, 'evidence') } };
        return runWithLock(command, snap);
      },
    };
  };
  const voidSpec = (d: FulfillmentDocument): ModuleEditorSpec => {
    const sourceWorkspaceId = workspace?.id;
    const sourceStatus = d.status;
    const snap = revLock.capture();
    return {
      title: `作废 ${d.number} · V${d.version}`, submitLabel: '确认作废', description: d.status === 'draft' ? '作废后该草稿不再显示在有效单据中；原记录保留为历史。' : d.invoiceId ? '作废 CI 会同时作废其财务应收，出运回到单证处理中；已对客发送的需重新发送。' : ['CI','PL','BL','CO','OTHER'].includes(d.type)?'作废后出运回到单证处理中；原版本保留为历史。':undefined, fields: [field('reason', '作废原因', 'textarea')], initialValues: { reason: '' },
      submit: v => {
        const checked = liveCdIssue.current;
        if (!revLock.isCurrent(snap.scope, snap.epoch) || !checked.state || !checked.workspaceId || checked.loading || checked.error) throw new Error('单据资料未读取，请重新打开后核对');
        const current = checked.state.fulfillment.documents.find(row => row.id === d.id);
        if (checked.workspaceId !== sourceWorkspaceId || !current || current.status !== sourceStatus) throw new Error('单据已更新，请重新打开后核对');
        const command = { type: 'fulfillment.documents.void' as const, payload: { id: d.id, reason: text(v, 'reason') } };
        return runWithLock(command, snap);
      },
    };
  };

  const columns: Column<FulfillmentDocument>[] = React.useMemo(() => [
    { key: 'number', header: '单据', width: 'minmax(120px,1.5fr)', render: d => { const safeTitle = maskDocText(d.title); return <div className="mist-col" style={{ gap: 2 }}><Mono>{d.number}</Mono><small className="mist-muted">{d.externalRef ? `${d.externalRef} · ${safeTitle}` : safeTitle}</small></div>; } },
    { key: 'type', header: '类型 · 版本', width: 'minmax(80px,0.9fr)', render: d => { const n = familyCountByKey.get(family(d)) ?? 0; return <div className="mist-col" style={{ gap: 2 }}><span>{documentTypeLabel(d.type)} · V{d.version}</span><small className="mist-muted">{uiText(OWN(d.type) ? '我方出具' : '外部机构')}{n > 1 ? ` ${ui`· 共 ${n} 版`}` : ''}</small></div>; } },
    { key: 'shipment', header: '出运 / 订单', width: 'minmax(108px,1.2fr)', hideOnMobile: true, render: d => { const ship = shipmentById.get(d.shipmentId); return <div className="mist-col" style={{ gap: 2 }}><Mono>{ship?.code || uiText('出运不可用')}</Mono><small className="mist-muted">{displayCustomer(ship?.customer)}{d.orderId && orderCodeById.get(d.orderId) ? ` · ${orderCodeById.get(d.orderId)}` : ''}</small></div>; } },
    { key: 'date', header: '签发 / 创建', width: 'minmax(88px,0.85fr)', hideOnMobile: true, render: d => <div className="mist-col" style={{ gap: 2 }}><span>{uiText(d.issuedAt ? shortWhen(d.issuedAt) : '未签发')}</span><small className="mist-muted">{d.actor} · {shortWhen(d.createdAt)}</small></div> },
    { key: 'status', header: '状态', width: 'minmax(80px,0.8fr)', render: d => { const st = documentStatus(d); return <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}><Pill tone={st.tone}>{uiText(st.label)}</Pill>{d.status === 'draft' && !d.fileIds.length && <small className="mist-muted">{uiText("缺正式文件")}</small>}</div>; } },
  ], [familyCountByKey, shipmentById, orderCodeById, locale, englishReady, canReadCustomers, maskDocText]);
  const canReadShipments = session.hasPermission('shipments:read') && (!session.canAccessView || session.canAccessView(View.Shipments));
  const createTitle = uiText(invalidContext ? '来源出运不存在' : !state || shipments.length ? undefined : '没有可出具单据的出运');
  const createButton = can ? <><Button icon={Plus} disabled={locked || invalidContext || !shipments.length} title={createTitle} data-ai-guide="documents.register" data-ai-guide-label={uiText("登记单据")} data-ai-sensitive="false" onClick={() => setDialog(docSpec())}>{uiText("登记单据")}</Button><Button variant="primary" icon={FilePlus2} disabled={locked || invalidContext || !shipments.length} title={createTitle} data-ai-guide="documents.generate" data-ai-guide-label={uiText("生成单据")} data-ai-sensitive="false" onClick={() => setDialog(generateSpec())}>{uiText("生成单据")}</Button></> : undefined;
  const empty = inDomain.length
    ? <EmptyState icon={SearchX} title={uiText("没有符合条件的单据")} description={uiText("换个关键词或清除筛选。")} action={<Button onClick={() => { setQuery(''); setTypeFilter('all'); setStatusFilter('active'); }}>{uiText("清除筛选")}</Button>} />
    : <EmptyState icon={FileText} title={uiText(invalidContext ? '来源出运不存在' : hasContext ? '本票还没有单据' : domain === 'fabric' ? '还没有面料出运单据' : '还没有成衣出运单据')} description={invalidContext ? uiText('来源出运不可用') : !hasContext && !shipments.length ? uiText('需先建立出运批次再生成单据') : undefined} action={createButton && !invalidContext && shipments.length ? <Button icon={FilePlus2} disabled={locked} title={uiText(locked ? '正在处理' : undefined)} data-ai-sensitive="false" onClick={() => setDialog(generateSpec())}>{uiText("生成单据")}</Button> : !invalidContext && !hasContext && !shipments.length && canReadShipments ? <Button onClick={() => go('shipments')}>{uiText("前往货运管理")}</Button> : undefined} />;
  const detail = selected && state
    ? <DocumentDetail doc={selected} state={state} workspaceKey={`${session.sessionKey}:${workspace?.id || ''}`} can={can && isShipmentWritableForDocs(shipmentById.get(selected.shipmentId))} canInvoices={canSeeReceivables} canVoidRecognizedInvoice={canVoidRecognizedInvoice} canReadCustomers={canReadCustomers} canReadSuppliers={canReadSuppliers} draftProtected={isDraftProtectedForCustomer(selected)} maskText={maskDocText} locked={locked} onPick={pick} onPrint={file=>void printOriginal(file)}
        onEdit={() => { if (isDraftProtectedForCustomer(selected)) return; setDialog(docSpec(selected)); }} onVersion={() => { if (isDraftProtectedForCustomer(selected)) return; setDialog(docSpec(undefined, selected)); }} onArchive={() => setDialog(archiveSpec(selected))} onVoid={() => setDialog(voidSpec(selected))}
        onIssue={() => setDialog(issueSpec(selected))} onBl={() => setDialog(blSpec(selected))} onRegenerate={() => setDialog(generateSpec(f?.shipments.find(row => row.id === selected.shipmentId), selected.type as OwnDocumentType, selected.orderId || undefined))}
        onAttach={added => attachFiles(root=>root.fulfillment.documents.find(row=>row.id===selected.id),(current,fileIds)=>{if(current.status!=='draft')throw new Error('单据已不在草稿状态，请重新打开后核对附件');return {type:'fulfillment.documents.save',payload:{id:current.id,shipmentId:current.shipmentId,orderId:current.orderId,type:current.type,number:current.number,...(current.externalRef?{externalRef:current.externalRef}:{}),title:current.title,dueDate:current.dueDate,content:current.content,fileIds}};},added)}
        onShipment={canReadShipments ? () => go('shipments', selected.shipmentId) : undefined} onInvoice={id => go('invoices', id)} onOrder={canReadOrders ? order => go('orders/detail', order.id, { customerId: order.customerId, section: order.type }) : undefined} />
    : <EmptyState icon={FileText} title={uiText("单据详情")} description={uiText(loading ? '正在读取单据' : '从列表选择一份单据，查看版本、正式文件与签发记录')} compact />;
  const profile = state?.settings.companyProfile;

  return <MistPage width="wide">
    <PageHeader description={invalidContext ? uiText('出运记录不存在') : contextShipment ? <span>{contextShipment.code}{contextShipment.customer ? ` · ${displayCustomer(contextShipment.customer)}` : ''}</span> : undefined} eyebrow={uiText("订单履约 · 单证")} title={uiText("单据中心")}
      actions={<>
        {contextShipment && canReadShipments && <Button data-ai-sensitive="false" onClick={() => go('shipments', contextShipment.id)}>{uiText("返回出运")}</Button>}
        {hasContext && <Button data-ai-sensitive="false" onClick={() => go('document-center')}>{uiText("查看全部单据")}</Button>}
        {!!issuedForBundle.length && <Button icon={Archive} loading={bundling} disabled={bundling} onClick={downloadBundle}>{uiText("打包本票正式单据")}</Button>}
        {tab === 'documents' && <Button icon={Download} disabled={!rows.length} title={uiText(!rows.length ? '当前筛选下没有可导出的单据' : undefined)} data-ai-guide="documents.export" data-ai-guide-label={uiText("导出")} onClick={() => exportRecords(uiText('单据目录'), ['编号', '外部发票号', '标题', '类型', '版本', '出运', '订单', '状态', '签发时间'].map(uiText), rows.map(d => [d.number, d.externalRef || '', maskDocText(d.title), d.type, d.version, shipmentOf(d)?.code || '', orderCode(d.orderId), uiText(documentStatus(d).label), d.issuedAt || '']))}>{uiText("导出")}</Button>}
        {tab === 'documents' && createButton}
      </>} />
    {error && error !== presentedError && <FailureNotice title={state ? "单据操作未完成" : "单据未读取"} detail={error} retry={() => void refresh()} />}
    {fileFailure && <FailureNotice title="原件操作未完成" detail={fileFailure} />}
    {!hasContext && <Tabs<Tab> value={tab} onChange={value => { setTab(value); setDrawer(false); }} options={[{ value: 'documents', label: '出运单据', count: state ? domainCounts.active : undefined, guideKey: 'documents.tab.list', guideLabel: uiText('出运单据') }, { value: 'letterhead', label: '公司抬头', guideKey: 'documents.tab.letterhead', guideLabel: uiText('公司抬头') }]} />}
    {!state ? <EmptyState icon={FileText} title={uiText(error && !loading ? '单据资料未读取' : '正在读取单据')} compact />
    : tab === 'letterhead' && !hasContext ? <Card><div className="mist-col" style={{ padding: 20, gap: 16 }}>
        {profile?.legalName ? <Facts items={[
          { label: '中文抬头', value: profile.legalName }, { label: '英文抬头', value: profile.englishName || uiText('未填写') },
          { label: '中文地址', value: profile.address || uiText('未填写') }, { label: '英文地址', value: profile.englishAddress || uiText('未填写') },
          { label: '电话 / 邮箱', value: [profile.phone, profile.email].filter(Boolean).join(' · ') || uiText('未填写') }, { label: '税号', value: profile.taxId || uiText('未填写') },
          { label: '海关编码', value: profile.customsCode || uiText('未填写') }, { label: '开户行 / SWIFT', value: [profile.bankName, profile.swift].filter(Boolean).join(' · ') || uiText('未填写') },
        ]} /> : <EmptyState icon={Building2} title={uiText("尚未填写公司抬头")}  compact />}
        {session.canAccessView(View.SystemSettings)&&<div className="mist-row"><Button icon={Pencil} onClick={() => go('system-settings', undefined, { section: 'company' })}>{uiText("公司资料")}</Button></div>}
      </div></Card>
    : <>
      <Pipeline<StatusFilter> value={statusFilter} onChange={setStatusFilter} items={[
        { value: 'active', label: '当前单据', count: count('active'), color: 'var(--mist-ink-2)' },
        { value: 'draft', label: '草稿', count: count('draft'), color: 'var(--mist-warn)' },
        { value: 'issued', label: '有效签发 / 归档', count: count('issued'), color: 'var(--mist-ok)' },
        { value: 'void', label: '已作废', count: count('void'), color: 'var(--mist-ink-3)' },
      ]} />
      <Toolbar>
        <span data-ai-guide="documents.search" data-ai-guide-label={uiText("搜索单据")} style={{ display: 'inline-flex', minWidth: 0, maxWidth: '100%' }}><SearchField value={query} onChange={setQuery} placeholder={uiText("搜索单据编号、外部发票号、标题、出运号、客户、订单或签发机构")} /></span>
        {!hasContext && <Segmented<Domain> ariaLabel={uiText("业务板块")} value={domain} onChange={changeDomain} options={[{ value: 'garment', label: ui`成衣业务 · ${domainCounts.garment}` }, { value: 'fabric', label: ui`面料业务 · ${domainCounts.fabric}` }]} />}
        <Dropdown<TypeFilter> label={uiText("类型")} value={typeFilter} onChange={setTypeFilter} options={[{ value: 'all', label: '全部类型' }, ...(DOCUMENT_TYPES as readonly DocType[]).map(value => ({ value, label: TYPE_LABEL[value] }))]} />
      </Toolbar>
      <ListDetail freezeLayout={!!dialog} drawerOpen={drawer && !!selected} onDrawerClose={() => setDrawer(false)} drawerTitle={selected ? <span>{`${selected.number} · V${selected.version}`}</span> : uiText('单据详情')} drawerSub={selected ? <span>{`${uiText(TYPE_LABEL[selected.type])} · ${shipmentOf(selected)?.code || ''}`}</span> : undefined}
        list={<Card><DataTable ariaLabel={uiText("单据列表")} loading={loading} rows={pageRows} rowKey={d => d.id} selectedKey={selected?.id} density="comfy" onRowClick={pick} columns={columns} empty={empty} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>}
        detail={detail} />
    </>}
    <ModuleEditorDialog spec={can || dialogSubmittingRef.current ? dialog : null} onClose={() => { editingDraftMaskedRef.current = false; setDialog(null); }} />
    {pdfPreview.dialog}
  </MistPage>;
}

function DocumentDetail({ doc: d, state, workspaceKey, can, canInvoices, canVoidRecognizedInvoice, canReadCustomers = true, canReadSuppliers = true, draftProtected = false, maskText = raw => raw || '', locked, onPick, onEdit, onVersion, onIssue, onArchive, onVoid, onAttach, onShipment, onInvoice, onOrder, onBl, onRegenerate, onPrint }: {
  doc: FulfillmentDocument; state: MistState; workspaceKey: string; can: boolean; canInvoices: boolean; canVoidRecognizedInvoice: boolean; canReadCustomers?: boolean; canReadSuppliers?: boolean; draftProtected?: boolean; maskText?: (raw?: string) => string; locked: boolean; onPick: (d: FulfillmentDocument) => void; onPrint: (file: MistFile) => void;
  onBl: () => void; onRegenerate: () => void;
  onEdit: () => void; onVersion: () => void; onIssue: () => void; onArchive: () => void; onVoid: () => void; onAttach: (ids: string[]) => Promise<unknown>; onShipment?: () => void; onInvoice: (id: string) => void; onOrder?: (order: MistState['orders'][number]) => void;
}) {
  useInterfaceLanguage();
  const s = state.fulfillment.shipments.find(row => row.id === d.shipmentId), st = documentStatus(d);
  const versions = state.fulfillment.documents.filter(o => family(o) === family(d)).sort((a, b) => b.version - a.version);
  const versionPagination = useTablePagination(versions.length, `${workspaceKey}\0${family(d)}`, 20);
  const invoice = d.invoiceId ? state.invoices.find(row => row.id === d.invoiceId) : undefined;
  const order = state.orders.find(o => o.id === d.orderId);
  const blocker = d.status === 'draft' ? issueBlocker(state, d) : '';
  const editableShipment = !!s && (shipmentBound(d.type) ? s.state !== 'departed' && s.state !== 'cancelled' : s.state !== 'cancelled');
  const regenerateReason = d.status === 'draft' && OWN(d.type) ? documentGenerationBlocker(state, s, d.type, d.orderId || undefined) : null;
  const voidReason = d.status === 'issued' ? voidBlocker(state, d, canVoidRecognizedInvoice) : '';
  return <DetailBody data-document-detail={d.id} heading={<div>
      <span className="mist-mono mist-muted">{uiText(TYPE_LABEL[d.type])} · V{d.version}</span>
      <div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{d.number}</div>
    </div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={st.tone}>{uiText(st.label)}</Pill><Pill>{uiText(OWN(d.type) ? '我方出具' : '外部机构')}</Pill>{s && <Pill>{uiText(s.domain === 'fabric' ? '面料业务' : '成衣业务')}</Pill>}</div>
    {can ? <ActionBar busy={locked} actions={[
      { label: '签发', icon: Stamp, onClick: onIssue, primary: true, guideKey: 'documents.issue', reason: blocker || false, hidden: d.status !== 'draft' || !OWN(d.type) },
      { label: '归档外部签发原件', icon: Archive, onClick: onArchive, primary: true, guideKey: 'documents.archive-external', reason: blocker || false, hidden: d.status !== 'draft' || OWN(d.type) },
      { label: d.generated?.length ? '重新生成' : '生成文件', icon: FilePlus2, onClick: onRegenerate, reason: regenerateReason || false, hidden: d.status !== 'draft' || !OWN(d.type) },
      { label: '提单信息', icon: Anchor, onClick: onBl, reason: false, hidden: d.type !== 'BL' || d.status === 'void' },
      { label: '编辑草稿', icon: Pencil, onClick: onEdit, reason: !editableShipment ? '出运已离港或已取消' : draftProtected ? (!canReadCustomers && !canReadSuppliers ? '需要客户与供应商查看权限以编辑含保密信息的草稿' : !canReadCustomers ? '需要客户关系查看权限以编辑含客户信息的草稿' : '需要供应商查看权限以编辑含供应商信息的草稿') : false, hidden: d.status !== 'draft' },
      { label: d.status === 'draft' ? '作废草稿' : '作废当前版本', icon: XCircle, onClick: onVoid, reason: voidReason || false, hidden: d.status === 'void' },
      { label: '建立新版本', icon: FilePlus2, onClick: onVersion, reason: !editableShipment ? '出运已离港或已取消' : draftProtected ? (!canReadCustomers && !canReadSuppliers ? '需要客户与供应商查看权限以基于含保密信息的单据新建版本' : !canReadCustomers ? '需要客户关系查看权限以基于含客户信息的单据新建版本' : '需要供应商查看权限以基于含供应商信息的单据新建版本') : false, hidden: d.status === 'draft' || versions[0]?.id !== d.id },
    ] as ReasonedAction[]} /> : <span className="mist-note" data-document-owner-hint>{uiText('由单证人员签发或归档')}</span>}
    <Facts items={[
      { label: '出运', value: s ? (onShipment ? <TextLink onClick={onShipment}>{s.code}</TextLink> : <Mono preserve>{s.code}</Mono>) : uiText('出运不可用') },
      { label: '客户', value: s?.customer ? (canReadCustomers ? s.customer : uiText('已隐藏')) : '—' },
      { label: '运输', value: s ? `${uiText(MODE_LABEL[s.mode])} · ${maskText(maskSupplierLocation(s.portOfLoading, state, canReadSuppliers))} → ${maskText(maskSupplierLocation(s.portOfDischarge, state, canReadSuppliers))}` : '—' },
      { label: '对应订单', value: order ? (onOrder ? <TextLink onClick={() => onOrder(order)}>{order.code}</TextLink> : order.code) : uiText(d.orderId ? '订单不可用' : '整票出运') },
      ...(d.type === 'CI' || d.externalRef ? [{ label: '外部/自编发票号', value: maskText(d.externalRef) || uiText('未填写') }] : []),
      ...(d.type === 'CI'&&!order?.replacementSource ? [{ label: d.receivableDueCondition?'合同账期':'CI 合同应收日', value: d.receivableDueCondition?.terms || d.dueDate || uiText('未填写') }] : []),
      { label: '标题', value: maskText(d.title) },
      { label: '创建', value: `${d.actor} · ${shortWhen(d.createdAt)}` },
      { label: '签发 / 归档', value: d.issuedAt ? shortWhen(d.issuedAt) : uiText('尚未签发') },
    ]} />
    {d.externalIssue && <p className="mist-sub">{uiText("原件来源：")}{maskText(d.externalIssue.evidence)}</p>}
    {d.bl && <DetailBlock title={uiText('提单')}><Facts items={[{ label: '提单号', value: d.bl.blNo }, { label: '放货方式', value: uiText(BL_KIND_LABEL[d.bl.kind]) + (d.bl.kind === 'original' ? ` · ${ui`正本 ${d.bl.originals} 份`}` : '') }, { label: '补料', value: state.fulfillment.documents.find(x => x.id === d.bl!.siDocumentId && x.status !== 'void')?.number || uiText('未关联') }, { label: '草稿核对', value: d.bl.draftConfirmed ? `${d.bl.draftConfirmed.actor} · ${shortWhen(d.bl.draftConfirmed.at)}` : uiText('待核对') }, ...(d.bl.kind !== 'original' ? [{ label: '电放 / 放货', value: d.bl.released ? `${d.bl.released.actor} · ${shortWhen(d.bl.released.at)}` : uiText('未放货') }] : [])]} /></DetailBlock>}
    <DetailBlock title={uiText("单据正文")}><p className="mist-sub" style={{ whiteSpace: 'pre-wrap' }}>{maskText(d.content)}</p></DetailBlock>
    {d.type==='CI'&&order?.replacementSource&&<DetailBlock title={uiText('补发CI')}><Facts items={[{label:'客户收款',value:uiText('无需收款')},{label:'申报货值',value:d.replacementDeclaredAmount!==undefined?order.currency+' '+fmt(d.replacementDeclaredAmount,2):uiText('待签发')}]}/></DetailBlock>}
    {d.type === 'CI' && !order?.replacementSource && canInvoices && <DetailBlock title={uiText("财务应收")} aside={invoice ? <TextLink icon={Receipt} onClick={() => onInvoice(invoice.id)}>{uiText("查看应收 ")}{invoice.code}</TextLink> : undefined}>
      {invoice ? <Facts items={[{ label: '应收金额', value: `${invoice.currency} ${fmt(invoice.amount, 2)}` }, { label: '未收', value: invoice.voidedAt ? uiText('已随 CI 作废') : isPendingFinanceMistInvoice(invoice) ? uiText('待财务确认') : `${invoice.currency} ${fmt(invoice.open, 2)}` }, { label: '到期日', value: invoice.due || (invoice.receivableDueCondition ? uiText('待核对账期') : '—') }]} />
        : <span className="mist-note">{uiText(d.status === 'draft' ? '待签发' : '未找到对应应收')}</span>}
    </DetailBlock>}
    <DetailBlock title={ui`版本（${versions.length}）`}>
      <DataTable ariaLabel={ui`${d.number} 版本`} rows={versions.slice(versionPagination.start, versionPagination.end)} rowKey={v => v.id} selectedKey={d.id} onRowClick={onPick} footer={versionPagination.pages > 1 ? <Pagination page={versionPagination.page} pages={versionPagination.pages} onChange={versionPagination.setPage} /> : undefined} columns={[
        { key: 'v', header: '版本', width: '64px', render: v => `V${v.version}` },
        { key: 'number', header: '编号', render: v => <Mono>{v.number}</Mono> },
        { key: 'status', header: '状态', render: v => <Pill tone={documentStatus(v).tone}>{uiText(documentStatus(v).label)}</Pill> },
        { key: 'at', header: '签发 / 创建', hideOnMobile: true, render: v => <span>{v.issuedAt ? shortWhen(v.issuedAt) : shortWhen(v.createdAt)}</span> },
      ]} />
    </DetailBlock>
    <DetailBlock title={uiText("正式文件")}><RecordFiles key={d.id} ids={d.fileIds} onPrint={d.status !== 'draft' ? onPrint : undefined} onAttach={can && d.status === 'draft' && editableShipment ? onAttach : undefined} /></DetailBlock>
    <DetailBlock title={uiText("处理记录")}><Events entity="document" id={d.id} /></DetailBlock>
  </DetailBody>;
}
