import { addToMapRounded } from '../../../../../server/src/shared/numericMap';
import {ReplacementExportReviewBlock} from './ReplacementExportReviewBlock';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 外贸与报关：后勤单证按出运登记外部申报与放行事实（本系统不代替海关 / 单一窗口申报）；退税由财务按退税率版本配单申报、登记核准与到账勾稽；信用证由单证员按来证登记条款、修改书、交单与银行审单结果。 */
import React from 'react';
import { Download, FileText, Pencil, Plus, Receipt, SearchX, Ship, Stamp } from 'lucide-react';
import { View } from '../../../../../types';
import { Button, Card, CardHeader, Checklist, DataTable, Dropdown, EmptyState, Facts, MistPage, Mono, PageHeader, Pagination, Pill, Pipeline, SearchField, Segmented, Tabs, TextLink, Toolbar, type Column } from '../../../../../components/mist';
import type { MistCommand, MistInvoice, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { isRecognizedMistInvoice } from '../../../../../server/src/shared/mistWorkspacePure';
import type { FulfillmentCustoms, FulfillmentShipment } from '../../../../../server/src/shared/mistFulfillment';
import { useMistWorkspace, type MistWorkspaceContext } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { preferredDomain, rememberPreferredDomain } from '../../runtime/domainPreference';
import { useNav } from '../../nav';
import { fmt } from '../../data';
import { ModuleEditorDialog, ModuleEditorPage, moduleFileIds, type ModuleEditorSpec } from './ModuleWorkbench';
import { CUSTOMS_LABEL, CUSTOMS_TONE, documentStatus, useRecordAttachment, documentTypeLabel, emptyOption, Events, exportRecords, field, RecordFiles, SourceLink, text, today } from './fulfillmentKit';
export { CUSTOMS_LABEL };
import { useRouteDraft } from './useRouteDraft';
import { ActionBar, DetailBlock, DetailBody, ListDetail, shortWhen, type ReasonedAction } from './pageKit';
import { CustomsClassificationLedger, CustomsItemsBlock } from './CustomsDeclarationPanel';
import { readCustomsClassifications, draftCustomsDeclaration } from '../../../../../server/src/shared/mistCustomsDeclaration';
import { countPackingPackages } from '../../../../../server/src/shared/mistPackingBreakdown';
import { generatedDocFingerprint } from '../../../../../server/src/shared/mistGeneratedDocument';
import { REBATE_TONE, RebateClaimBlock, RebateDeadlinesCard, RebateRatesCard, customsCandidateTaxMasked, rebateSummary } from './RebatePanel';
import { REBATE_STATE_LABEL } from '../../../../../server/src/shared/mistExportRebate';
import { isDomesticOrder } from '../../../../../server/src/shared/mistDomesticTrade';
import { LetterOfCreditLedger, lcOrderDomain } from './LetterOfCredits';
import { readLetterOfCredits } from '../../../../../server/src/shared/mistLetterOfCredit';
import { MODE_LABEL, packedFor, packingMatched, shipmentStage, STAGE_LABEL, STAGE_TONE } from './ShipmentsPage';
import { COUNTRIES, CUSTOMS_TRADE_MODES } from '../../runtime/tradeOptions';
import { FailureNotice } from '../../runtime/FailureNotice';
import { MistPresentedErrorContext } from '../../runtime/errorPresentation';
import { safeBusinessDate } from '../../runtime/businessClock';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { buildSafeCsv, downloadGeneratedBlob, requestGeneratedExport, sanitizeExportFilename } from '../../runtime/exportRequests';
import { isRevisionConflictError } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const PAGE_SIZE = 20;
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
export function createDialogRevisionStack() {
  let entries: Array<{ token: symbol; revision: number | undefined }> = [];
  return {
    push(revision: number | undefined) {
      const token = Symbol('customs-dialog-submit');
      entries.push({ token, revision });
      return token;
    },
    remove(token: symbol) {
      const index = entries.findIndex(entry => entry.token === token);
      if (index !== -1) entries.splice(index, 1);
    },
    top(): number | undefined {
      return entries.length > 0 ? entries[entries.length - 1].revision : undefined;
    },
    clear() {
      entries = [];
    },
  };
}
type Tab = 'declarations' | 'lc' | 'rebate' | 'hs';
type Domain = FulfillmentShipment['domain'];
type CustomsStatus = FulfillmentCustoms['status'];
type StatusFilter = 'all' | CustomsStatus;
type FlagKey = 'awaiting' | 'unpacked' | 'packing' | 'cancelled';
type FlagFilter = 'all' | 'attention' | 'awaiting' | 'packing';
type CustomsDialogPerm = 'customs' | 'customsCompany' | 'clear' | 'customsClear' | 'rebateWrite' | 'rebateRate' | 'rebateApprove' | 'reconcile';
type CustomsEditorSpec = ModuleEditorSpec & { requiredPerm?: CustomsDialogPerm };
const round = (value: number) => Math.round(value * 10000) / 10000;
const isOpenShipment = (s: FulfillmentShipment) => s.state === 'preparing' || s.state === 'ready';

const STATUS_ORDER: Record<CustomsStatus, number> = { draft: 0, submitted: 1, cleared: 2 };

function customsFlagsWithContext(root: MistState, c: FulfillmentCustoms, s: FulfillmentShipment | undefined, hasPacking: boolean) {
  const flags: Array<{ key: FlagKey; label: string }> = [];
  if (!s || c.status === 'cleared') return flags;
  if (s.state === 'cancelled') return [{ key: 'cancelled', label: '出运已取消' }];
  if (s.state === 'ready' && s.documentsSentAt) flags.push({ key: 'awaiting', label: '离港等待放行' });
  if (isOpenShipment(s)) {
    if (!hasPacking) flags.push({ key: 'unpacked', label: '尚未装箱' });
    else if (!packingMatched(root, s)) flags.push({ key: 'packing', label: '装箱与计划不符' });
  }
  return flags;
}

/** Reminders derived only from the shipment, packing and departure facts already recorded for the declaration. */
export function customsFlags(root: MistState, c: FulfillmentCustoms) {
  const s = root.fulfillment.shipments.find(row => row.id === c.shipmentId);
  return customsFlagsWithContext(root, c, s, !!s && root.fulfillment.packing.some(row => row.shipmentId === s.id));
}

function rebateEvidenceIndexed(
  root: MistState,
  c: FulfillmentCustoms,
  ciDocsByShipmentId: Map<string, MistState['fulfillment']['documents']>,
  invoiceById: Map<string, MistInvoice>,
  shipmentById: Map<string, FulfillmentShipment>,
  orderById: Map<string, MistState['orders'][number]>,
) {
  const cis = ciDocsByShipmentId.get(c.shipmentId) ?? [];
  const invoices: MistInvoice[] = [];
  for (const d of cis) {
    const invoice = d.invoiceId ? invoiceById.get(d.invoiceId) : undefined;
    if (invoice && isRecognizedMistInvoice(invoice)) invoices.push(invoice);
  }
  const open = new Map<string, number>();
  for (const invoice of invoices) if (invoice.open > 0) addToMapRounded(open, invoice.currency, invoice.open, 4);
  const released = c.status === 'cleared';
  const replacement = !!c.replacementReviews?.length || shipmentById.get(c.shipmentId)?.lines.some(line => orderById.get(line.orderId)?.replacementSource) === true;
  const collected = invoices.length > 0 && invoices.length === cis.length && open.size === 0;
  const vat = rebateSummary(root, c);
  return { replacement, released, cis, invoices, open: [...open].map(([currency, amount]) => ({ currency, amount })), collected, vat, ready: Number(released) + Number(collected) + Number(vat.vatReady) };
}

/** Export-rebate evidence: customs release, collection of this shipment's issued CI receivables, and VAT special invoices matched or available for matching. */
export function rebateEvidence(root: MistState, c: FulfillmentCustoms) {
  const cis = root.fulfillment.documents.filter(d => d.shipmentId === c.shipmentId && d.type === 'CI' && d.status === 'issued');
  const invoices = cis.flatMap(d => { const invoice = d.invoiceId ? root.invoices.find(row => row.id === d.invoiceId) : undefined; return invoice && isRecognizedMistInvoice(invoice) ? [invoice] : []; });
  const open = new Map<string, number>();
  for (const invoice of invoices) if (invoice.open > 0) addToMapRounded(open, invoice.currency, invoice.open, 4);
  const released = c.status === 'cleared';
  const replacement=!!c.replacementReviews?.length||root.fulfillment.shipments.find(s=>s.id===c.shipmentId)?.lines.some(line=>root.orders.find(o=>o.id===line.orderId)?.replacementSource)===true;
  const collected = invoices.length > 0 && invoices.length === cis.length && open.size === 0;
  const vat = rebateSummary(root, c);
  return { replacement,released, cis, invoices, open: [...open].map(([currency, amount]) => ({ currency, amount })), collected, vat, ready: Number(released) + Number(collected) + Number(vat.vatReady) };
}
const openText = (open: Array<{ currency: string; amount: number }>) => open.map(row => `${row.currency} ${fmt(row.amount, 2)}`).join(' / ');
/** Bind the reviewed record/originals and the declaration facts read by the form, without unrelated workspace changes. */
const customsActionBasis=(root:MistState,c:FulfillmentCustoms)=>{const shipment=root.fulfillment.shipments.find(s=>s.id===c.shipmentId);return generatedDocFingerprint({customs:c,shipment,declaration:shipment?draftCustomsDeclaration(root,shipment):null});};

export function CustomsPage() {
  useInterfaceLanguage();
  const presentedError = React.useContext(MistPresentedErrorContext);
  const attachFiles=useRecordAttachment();
  const { state, run, error, refresh, loading, saving, pending, pendingCreate, workspace, getLiveRevision } = useMistWorkspace(), session = useMistSession(), { go, route } = useNav();
  const canOpenView = (view: View) => (session.canAccessView ? session.canAccessView(view) : true);
  const can = session.hasPermission('customs:write'), canClear = session.hasPermission('customs:clear'), canInvoices = session.hasPermission('invoices:read'), canShipments = session.hasPermission('shipments:read') && canOpenView(View.Shipments);
  const canVouchers = canOpenView(View.PaymentVouchers), canInvoicesView = canInvoices && canOpenView(View.Invoices), canOrdersView = canOpenView(View.Orders);
  const canRebate = session.hasPermission('tax:write'), canRebateApprove = session.hasPermission('tax:approve'), canTaxRead = session.hasPermission('tax:read'), canReconcile = session.hasPermission('invoices:reconcile');
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const hiddenCounterpartyNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskCustomsText = React.useCallback(
    (raw?: string | null) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames) : ''),
    [hiddenCounterpartyNames],
  );
  const stripCustomsSearch = React.useCallback(
    (raw?: string | null) =>
      stripHiddenCounterpartyNames(raw, hiddenCounterpartyNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenCounterpartyNames, canReadCustomers, canReadSuppliers],
  );
  const maskPort = React.useCallback(
    (raw?: string | null) => maskCustomsText(maskSupplierLocation(raw, state, canReadSuppliers)),
    [maskCustomsText, state, canReadSuppliers],
  );
  const hasHiddenText = React.useCallback(
    (raw?: string | null) =>
      Boolean(raw && hiddenCounterpartyNames.length && replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames, '__HIDDEN__') !== raw),
    [hiddenCounterpartyNames],
  );
  const customsHasHiddenDraftText = React.useCallback(
    (c: FulfillmentCustoms) =>
      hasHiddenText(c.broker) || hasHiddenText(c.declarationNo) || hasHiddenText(c.note) || hasHiddenText(c.origin) || hasHiddenText(c.tradeMode) || hasHiddenText(c.evidence),
    [hasHiddenText],
  );
  const displayCustomer = (name?: string) => canReadCustomers ? (name || '') : (name ? uiText('已隐藏') : '');
  const displayBroker = (name?: string) => canReadSuppliers ? maskCustomsText(name) : (name ? uiText('已隐藏') : '');
  const [dialog, setDialog] = useRouteDraft<CustomsEditorSpec | null>(null);
  const [lcLinkDialog, setLcLinkDialog] = useRouteDraft<ModuleEditorSpec | null>(null);
  const routeTab: Tab | undefined = route.section === 'declarations' || route.section === 'lc' || route.section === 'rebate' || route.section === 'hs' ? route.section : undefined;
  const [tabChoice, setTab] = React.useState<Tab>(routeTab || 'declarations'), [domainChoice, setDomainChoice] = React.useState<Domain | null>(null);
  React.useEffect(() => {
    if (routeTab) setTab(routeTab);
    else if (route.id) setTab(prev => (prev === 'lc' || prev === 'hs') ? 'declarations' : prev);
  }, [routeTab, route.id]);
  React.useEffect(() => {
    const effectiveTab = routeTab || tabChoice;
    if (effectiveTab !== 'lc' && !saving && lcLinkDialog) setLcLinkDialog(null);
  }, [routeTab, tabChoice, saving, lcLinkDialog, setLcLinkDialog]);
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all'), [flagFilter, setFlagFilter] = React.useState<FlagFilter>('all'), [query, setQuery] = React.useState('');
  const [picked, setPicked] = React.useState<string | null>(route.id || null), [drawer, setDrawer] = React.useState(!!route.id), [allPending, setAllPending] = React.useState(false);
  const prevRouteIdRef = React.useRef(route.id);
  React.useEffect(() => {
    const prevId = prevRouteIdRef.current;
    prevRouteIdRef.current = route.id;
    if (route.id) {
      setPicked(route.id); setDrawer(true); setDomainChoice(null);
    } else if (prevId) {
      setPicked(null); setDrawer(false);
    }
  }, [route.id]);
  const curWorkspaceId = workspace?.id ?? '';
  const curUserId = session.user?.id ?? '';
  const curSessionKey = session.sessionKey ?? '';
  const scopeKey = `${curSessionKey || curUserId}\0${curWorkspaceId}`;
  const activeDialogRevisionStackRef = React.useRef<ReturnType<typeof createDialogRevisionStack> | null>(null);
  if (!activeDialogRevisionStackRef.current) activeDialogRevisionStackRef.current = createDialogRevisionStack();
  const dialogRevisionStack = activeDialogRevisionStackRef.current;
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const prevScopeRef = React.useRef({ workspaceId: curWorkspaceId, userId: curUserId, sessionKey: curSessionKey });
  React.useLayoutEffect(() => {
    const prev = prevScopeRef.current;
    if (
      prev.workspaceId === curWorkspaceId &&
      prev.userId === curUserId &&
      prev.sessionKey === curSessionKey
    ) return;
    const isColdHydrate =
      prev.workspaceId === '' &&
      curWorkspaceId !== '' &&
      prev.userId === curUserId &&
      prev.sessionKey === curSessionKey;
    prevScopeRef.current = { workspaceId: curWorkspaceId, userId: curUserId, sessionKey: curSessionKey };
    if (isColdHydrate) return;
    scopeEpochRef.current += 1;
    dialogRevisionStack.clear();
    setTab('declarations');
    setDomainChoice(null);
    setStatusFilter('all');
    setFlagFilter('all');
    setQuery('');
    setPicked(null);
    setDrawer(false);
    setAllPending(false);
    setDialog(null);
    setLcLinkDialog(null);
  }, [curWorkspaceId, curUserId, curSessionKey]);
  const f = state?.fulfillment, day = today(), locked = saving || !!pending || !!pendingCreate;
  const computeCustomsLiveRevision = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const liveCustoms=React.useRef({state,workspaceId:workspace?.id,revision:computeCustomsLiveRevision(),loading,scopeKey,getLiveRevision,access:workspace?.access,userId:curUserId,canReadCustomers,canReadSuppliers,routeSection:route.section});liveCustoms.current={state,workspaceId:workspace?.id,revision:computeCustomsLiveRevision(),loading,scopeKey,getLiveRevision,access:workspace?.access,userId:curUserId,canReadCustomers,canReadSuppliers,routeSection:route.section};
  const readLiveCustomsRevision = () => {
    const g = validRevision(liveCustoms.current.getLiveRevision?.());
    const p = validRevision(liveCustoms.current.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const wrapDialogSpec = <T extends ModuleEditorSpec>(spec: T, openedRevision: number | undefined): T => {
    const boundScopeKey = scopeKey;
    const boundEpoch = scopeEpochRef.current;
    let currentRevision = openedRevision;
    return {
      ...spec,
      submit: async values => {
        if (!mountedRef.current || liveCustoms.current.scopeKey !== boundScopeKey || scopeEpochRef.current !== boundEpoch) {
          throw new Error('报关资料或来源已更新，请重新打开后核对');
        }
        const token = dialogRevisionStack.push(currentRevision);
        try {
          return await spec.submit(values);
        } catch (err) {
          if (
            mountedRef.current &&
            liveCustoms.current.scopeKey === boundScopeKey &&
            scopeEpochRef.current === boundEpoch &&
            isRevisionConflictError(err)
          ) {
            const refreshed = readLiveCustomsRevision();
            if (refreshed !== undefined) currentRevision = refreshed;
          }
          throw err;
        } finally {
          if (scopeEpochRef.current === boundEpoch) {
            dialogRevisionStack.remove(token);
          }
        }
      },
    };
  };
  const openDialog = (spec: CustomsEditorSpec, defaultPerm?: CustomsDialogPerm) => {
    const openedRevision = readLiveCustomsRevision();
    const tagged: CustomsEditorSpec = defaultPerm && !spec.requiredPerm ? { ...spec, requiredPerm: defaultPerm } : spec;
    setDialog(wrapDialogSpec(tagged, openedRevision));
  };
  const closeDialog = () => {
    setDialog(null);
  };
  const openLcLinkDialog = (spec: ModuleEditorSpec) => {
    const openedRevision = readLiveCustomsRevision();
    setLcLinkDialog(wrapDialogSpec(spec, openedRevision));
  };
  const closeLcLinkDialog = () => {
    setLcLinkDialog(null);
  };
  const scopedRunner=(source?:FulfillmentCustoms)=>{
    const sourceWorkspaceId=workspace?.id,sourceScopeKey=scopeKey,sourceEpoch=scopeEpochRef.current,basis=source&&state?customsActionBasis(state,source):'';
    return(...args:Parameters<MistWorkspaceContext['run']>)=>{
      const [command,options]=args;
      const checked=liveCustoms.current;
      if(!checked.state||!checked.workspaceId||checked.loading)throw new Error('报关资料未读取，请重新打开后核对');
      const liveRevision=validRevision(checked.revision);
      const isCustomsRecordCommand=command.type.startsWith('fulfillment.customs.')&&!command.type.startsWith('fulfillment.customs.classify.');
      const capturedRevision=(source&&isCustomsRecordCommand)?undefined:validRevision(dialogRevisionStack.top());
      const expectedRevision=validRevision(options?.expectedRevision)??capturedRevision??liveRevision;
      if(source&&expectedRevision===undefined)throw new Error('报关资料未读取，请重新打开后核对');
      if(!mountedRef.current||checked.workspaceId!==sourceWorkspaceId||checked.scopeKey!==sourceScopeKey||scopeEpochRef.current!==sourceEpoch)throw new Error('报关资料或来源已更新，请重新打开后核对');
      if(source&&isCustomsRecordCommand){
        const current=checked.state.fulfillment.customs.find(c=>c.id===source.id);
        if(!current||customsActionBasis(checked.state,current)!==basis)throw new Error('报关资料或来源已更新，请重新打开后核对');
      }
      if(expectedRevision!==undefined)return run(command,{...options,expectedRevision});
      return options?run(command,options):run(command);
    };
  };
  const customsIndex = React.useMemo(() => {
    const shipmentById = new Map<string, FulfillmentShipment>();
    const orderById = new Map<string, MistState['orders'][number]>();
    const invoiceById = new Map<string, MistInvoice>();
    const ciDocsByShipmentId = new Map<string, MistState['fulfillment']['documents']>();
    const packingShipmentIds = new Set<string>();
    const customsShipmentIds = new Set<string>();
    const exportShipmentIds = new Set<string>();
    const customsFlagsById = new Map<string, ReturnType<typeof customsFlags>>();
    const domainByCustomsId = new Map<string, Domain>();
    const searchTextByCustomsId = new Map<string, string>();
    const exportCustoms: FulfillmentCustoms[] = [];
    const lcCounts: Record<Domain, number> = { garment: 0, fabric: 0 };
    const hsCounts: Record<Domain, number> = { garment: 0, fabric: 0 };
    if (!state) {
      return {
        shipmentById, orderById, invoiceById, ciDocsByShipmentId, packingShipmentIds, customsShipmentIds,
        exportShipmentIds, customsFlagsById, domainByCustomsId, searchTextByCustomsId, exportCustoms, lcCounts, hsCounts,
      };
    }
    for (const o of state.orders) {
      if (!orderById.has(o.id)) orderById.set(o.id, o);
    }
    for (const inv of state.invoices) {
      if (!invoiceById.has(inv.id)) invoiceById.set(inv.id, inv);
    }
    for (const s of state.fulfillment.shipments) {
      if (!shipmentById.has(s.id)) shipmentById.set(s.id, s);
      const lines = s.lines || [];
      const domestic = s.tradeScope === 'domestic'
        ? true
        : s.tradeScope === 'export'
          ? false
          : lines.length > 0 && lines.every(line => isDomesticOrder(orderById.get(line.orderId)));
      if (!domestic) exportShipmentIds.add(s.id);
    }
    for (const row of state.fulfillment.packing) packingShipmentIds.add(row.shipmentId);
    for (const doc of state.fulfillment.documents) {
      if (doc.type !== 'CI' || doc.status !== 'issued') continue;
      const list = ciDocsByShipmentId.get(doc.shipmentId);
      if (list) list.push(doc);
      else ciDocsByShipmentId.set(doc.shipmentId, [doc]);
    }
    for (const c of state.fulfillment.customs) {
      customsShipmentIds.add(c.shipmentId);
      const s = shipmentById.get(c.shipmentId);
      if (s && !exportShipmentIds.has(s.id)) continue;
      exportCustoms.push(c);
      domainByCustomsId.set(c.id, s?.domain || 'garment');
      customsFlagsById.set(c.id, customsFlagsWithContext(state, c, s, !!s && packingShipmentIds.has(s.id)));
      searchTextByCustomsId.set(
        c.id,
        [
          c.code,
          stripCustomsSearch(c.declarationNo),
          canReadSuppliers ? stripCustomsSearch(c.broker) : '',
          stripCustomsSearch(c.hsCode),
          stripCustomsSearch(c.tradeMode),
          stripCustomsSearch(c.origin),
          stripCustomsSearch(c.note),
          stripCustomsSearch(c.evidence),
          s?.code || '',
          canReadCustomers ? stripCustomsSearch(s?.customer || '') : '',
          (() => { const loc = maskSupplierLocation(s?.portOfLoading, state, canReadSuppliers); return !loc || loc === '已隐藏' || loc === uiText('已隐藏') ? '' : stripCustomsSearch(loc); })(),
          (() => { const loc = maskSupplierLocation(s?.portOfDischarge, state, canReadSuppliers); return !loc || loc === '已隐藏' || loc === uiText('已隐藏') ? '' : stripCustomsSearch(loc); })(),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase(),
      );
    }
    for (const lc of readLetterOfCredits(state)) {
      const t = lcOrderDomain(state, lc);
      if (t === 'fabric') lcCounts.fabric++; else lcCounts.garment++;
    }
    for (const lc of state.partialLettersOfCredit ?? []) {
      const order = state.orders.find(row => lc.orderIds.includes(row.id));
      if (order) {
        if (order.type === 'fabric') lcCounts.fabric++; else lcCounts.garment++;
      }
    }
    for (const c of readCustomsClassifications(state)) {
      if (c.voided) continue;
      if (c.family === 'fabric') hsCounts.fabric++; else hsCounts.garment++;
    }
    return {
      shipmentById, orderById, invoiceById, ciDocsByShipmentId, packingShipmentIds, customsShipmentIds,
      exportShipmentIds, customsFlagsById, domainByCustomsId, searchTextByCustomsId, exportCustoms, lcCounts, hsCounts,
    };
  }, [state, canReadCustomers, canReadSuppliers, stripCustomsSearch]);
  const shipmentOf = (c: FulfillmentCustoms) => customsIndex.shipmentById.get(c.shipmentId);
  const isExportShipment = (s?: FulfillmentShipment) => !s || !state || customsIndex.exportShipmentIds.has(s.id);
  const contextShipmentId = route.section && !routeTab ? route.section : undefined;
  const contextShipment = contextShipmentId ? customsIndex.shipmentById.get(contextShipmentId) : undefined;
  const hasContext = !!contextShipmentId, invalidContext = hasContext && !!state && !contextShipment;
  const records = React.useMemo(
    () => (hasContext ? customsIndex.exportCustoms.filter(c => c.shipmentId === contextShipmentId) : customsIndex.exportCustoms),
    [customsIndex, hasContext, contextShipmentId],
  );
  const routed = records.find(c => c.id === route.id);
  const domainOf = (c: FulfillmentCustoms): Domain => customsIndex.domainByCustomsId.get(c.id) ?? shipmentOf(c)?.domain ?? 'garment';
  const recordDomainCounts = React.useMemo(() => {
    const counts: Record<Domain, number> = { garment: 0, fabric: 0 };
    for (const c of records) counts[customsIndex.domainByCustomsId.get(c.id) ?? 'garment']++;
    return counts;
  }, [records, customsIndex]);
  const domain: Domain = domainChoice || (routed ? domainOf(routed) : undefined) || contextShipment?.domain || preferredDomain({ userId: session.user?.id, workspaceId: workspace?.id, state }) || (recordDomainCounts.garment > 0 || recordDomainCounts.fabric === 0 ? 'garment' : 'fabric');
  const tab: Tab = hasContext ? (tabChoice==='hs'?'hs':'declarations') : tabChoice === 'lc' || tabChoice === 'hs' || !routed ? tabChoice : routed.status === 'draft' ? 'declarations' : tabChoice;
  const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);
  const hasDialogPerm = (perm?: CustomsDialogPerm) => {
    if (perm === 'customs') return can;
    if (perm === 'customsCompany') return can && !isRowScoped;
    if (perm === 'clear') return canClear;
    if (perm === 'customsClear') return can && canClear;
    if (perm === 'rebateWrite') return canRebate;
    if (perm === 'rebateRate') return canRebate && !isRowScoped;
    if (perm === 'rebateApprove') return canRebateApprove;
    if (perm === 'reconcile') return canReconcile;
    return can || canClear || canRebate || canRebateApprove || canReconcile;
  };
  React.useEffect(() => {
    if (saving || !dialog) return;
    if (!hasDialogPerm(dialog.requiredPerm)) closeDialog();
    else if (tab === 'lc' && !can) closeDialog();
    else if (tab === 'hs' && (!can || isRowScoped)) closeDialog();
  }, [saving, dialog, tab, can, canClear, canRebate, canRebateApprove, canReconcile, isRowScoped]);
  React.useEffect(()=>{if(!saving&&(tab!=='lc'||!canReconcile))closeLcLinkDialog();},[saving,tab,canReconcile]);
  const inDomain = React.useMemo(
    () => (hasContext ? records : records.filter(c => (customsIndex.domainByCustomsId.get(c.id) ?? 'garment') === domain)),
    [hasContext, records, customsIndex, domain],
  );
  const inDomainRebateCount = React.useMemo(
    () => inDomain.reduce((n, c) => n + (c.status !== 'draft' ? 1 : 0), 0),
    [inDomain],
  );
  const rebateEvidenceById = React.useMemo(() => {
    const map = new Map<string, ReturnType<typeof rebateEvidence>>();
    if (!state || tab !== 'rebate') return map;
    for (const c of customsIndex.exportCustoms) {
      if (c.status === 'draft') continue;
      map.set(
        c.id,
        rebateEvidenceIndexed(
          state,
          c,
          customsIndex.ciDocsByShipmentId,
          customsIndex.invoiceById,
          customsIndex.shipmentById,
          customsIndex.orderById,
        ),
      );
    }
    return map;
  }, [state, tab, customsIndex]);
  const evidenceOf = (c: FulfillmentCustoms) => rebateEvidenceById.get(c.id) ?? rebateEvidence(state!, c);
  const needle = query.trim().toLowerCase();
  const flagsOf = (c: FulfillmentCustoms) => customsIndex.customsFlagsById.get(c.id) ?? (state ? customsFlags(state, c) : []);
  const searched = React.useMemo(
    () => inDomain.filter(c => {
      if (needle && !(customsIndex.searchTextByCustomsId.get(c.id) || '').includes(needle)) return false;
      if (flagFilter === 'all') return true;
      const flags = customsIndex.customsFlagsById.get(c.id) ?? [];
      return flagFilter === 'attention' ? flags.length > 0 : flags.some(flag => flag.key === flagFilter || (flagFilter === 'packing' && flag.key === 'unpacked'));
    }),
    [inDomain, needle, flagFilter, customsIndex],
  );
  const statusCounts = React.useMemo(() => {
    const counts: Record<StatusFilter, number> = { all: searched.length, draft: 0, submitted: 0, cleared: 0 };
    for (const c of searched) counts[c.status]++;
    return counts;
  }, [searched]);
  const declarationRows = React.useMemo(
    () => searched
      .filter(c => statusFilter === 'all' || c.status === statusFilter)
      .sort((a, b) => {
        const fa = customsIndex.customsFlagsById.get(a.id) ?? [];
        const fb = customsIndex.customsFlagsById.get(b.id) ?? [];
        return Number(fb.some(x => x.key === 'awaiting')) - Number(fa.some(x => x.key === 'awaiting'))
          || Number(fb.length > 0) - Number(fa.length > 0)
          || STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
          || (customsIndex.shipmentById.get(a.shipmentId)?.plannedDate || '9').localeCompare(customsIndex.shipmentById.get(b.shipmentId)?.plannedDate || '9');
      }),
    [searched, statusFilter, customsIndex],
  );
  const rebateRows = React.useMemo(
    () => (!state || tab !== 'rebate'
      ? []
      : inDomain
        .filter(c => c.status !== 'draft' && (!needle || (customsIndex.searchTextByCustomsId.get(c.id) || '').includes(needle)))
        .sort((a, b) => (rebateEvidenceById.get(a.id)?.ready ?? 0) - (rebateEvidenceById.get(b.id)?.ready ?? 0) || (b.clearedAt || b.declaredAt || '').localeCompare(a.clearedAt || a.declaredAt || ''))),
    [state, tab, inDomain, needle, customsIndex, rebateEvidenceById],
  );
  const isShipmentWritableForCustoms = React.useCallback(
    (s: FulfillmentShipment): boolean =>
      !s.hiddenCount &&
      (!Array.isArray(workspace?.access?.manageableCustomerIds) ||
        ((s.lines?.length ?? 0) > 0 &&
          (!state || s.lines.every(l => isOrderWritableInScope(customsIndex.orderById.get(l.orderId), state, workspace?.access, curUserId))))),
    [state, customsIndex.orderById, workspace?.access, curUserId],
  );
  const pendingShipments = React.useMemo(
    () => (f?.shipments || [])
      .filter(s => customsIndex.exportShipmentIds.has(s.id) && (hasContext ? s.id === route.section : s.domain === domain) && isOpenShipment(s) && !customsIndex.customsShipmentIds.has(s.id) && isShipmentWritableForCustoms(s))
      .sort((a, b) => (a.plannedDate || '9').localeCompare(b.plannedDate || '9')),
    [f?.shipments, customsIndex, hasContext, route.section, domain, isShipmentWritableForCustoms],
  );
  const eligible = React.useMemo(
    () => (f?.shipments || []).filter(s => customsIndex.exportShipmentIds.has(s.id) && isOpenShipment(s) && !customsIndex.customsShipmentIds.has(s.id) && (!hasContext || s.id === route.section) && isShipmentWritableForCustoms(s)),
    [f?.shipments, customsIndex, hasContext, route.section, isShipmentWritableForCustoms],
  );
  const rows = tab === 'rebate' ? rebateRows : declarationRows;
  const [page, setPage] = React.useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([scopeKey, tab, domain, contextShipmentId || '', statusFilter, flagFilter, query]);
  const prevPageFilterKeyRef = React.useRef(pageFilterKey);
  const currentPage = prevPageFilterKeyRef.current !== pageFilterKey ? 1 : Math.min(page, pages);
  React.useEffect(() => {
    if (prevPageFilterKeyRef.current !== pageFilterKey) {
      prevPageFilterKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const pagedRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const selected = tab === 'lc' ? undefined : rows.find(c => c.id === picked) || (picked ? records.find(c => c.id === picked) : undefined);

  const pick = (c: FulfillmentCustoms) => { setPicked(c.id); setDrawer(true); const { view, id: _id, ...target } = route; go(view, c.id, target, { keepScroll: true }); };
  const changeDomain = (value: Domain) => {
    setDomainChoice(value);
    rememberPreferredDomain(value, { userId: session.user?.id, workspaceId: workspace?.id });
    setStatusFilter('all');
    setPicked(null);
    setDrawer(false);
    closeDialog();
    closeLcLinkDialog();
    if (route.id) {
      const { view, id: _id, ...target } = route;
      go(view, undefined, target, { keepScroll: true });
    }
  };
  const changeTab = (value: Tab) => {
    setTab(value);
    setPicked(null);
    setDrawer(false);
    closeDialog();
    closeLcLinkDialog();
    if (route.id) {
      const { view, id: _id, ...target } = route;
      go(view, undefined, target, { keepScroll: true });
    }
  };
  const liveEligibleShipments = () => {
    const live = liveCustoms.current;
    const liveState = live.state;
    if (!liveState) return [];
    const orderById = new Map(liveState.orders.map(o => [o.id, o]));
    const takenShipmentIds = new Set(liveState.fulfillment.customs.map(c => c.shipmentId));
    const liveRouteTab = live.routeSection === 'declarations' || live.routeSection === 'lc' || live.routeSection === 'rebate' || live.routeSection === 'hs' ? live.routeSection : undefined;
    const liveCtxShipmentId = live.routeSection && !liveRouteTab ? live.routeSection : undefined;
    const liveRowScoped = Array.isArray(live.access?.manageableCustomerIds);
    return liveState.fulfillment.shipments.filter(s => {
      const lines = s.lines || [];
      const domestic = s.tradeScope === 'domestic'
        ? true
        : s.tradeScope === 'export'
          ? false
          : lines.length > 0 && lines.every(line => isDomesticOrder(orderById.get(line.orderId)));
      if (domestic || !isOpenShipment(s) || takenShipmentIds.has(s.id) || s.hiddenCount) return false;
      if (liveCtxShipmentId && s.id !== liveCtxShipmentId) return false;
      if (liveRowScoped && (lines.length === 0 || !lines.every(l => isOrderWritableInScope(orderById.get(l.orderId), liveState, live.access, live.userId)))) {
        return false;
      }
      return true;
    });
  };
  const buildEligibleShipmentOptions = () => {
    const live = liveCustoms.current;
    return [
      emptyOption,
      ...liveEligibleShipments().map(s => ({
        value: s.id,
        label: live.canReadCustomers && s.customer ? `${s.code} · ${s.customer}` : s.code,
        preserveLabel: true,
      })),
    ];
  };
  const payload = (c: FulfillmentCustoms | undefined, patch: Partial<FulfillmentCustoms>) => ({ ...(c ? { id: c.id } : {}), shipmentId: c?.shipmentId || '', status: c?.status || 'draft', declarationNo: c?.declarationNo || '', broker: c?.broker || '', hsCode: c?.hsCode || '', origin: c?.origin || '', tradeMode: c?.tradeMode || '', declaredAt: c?.declaredAt || '', clearedAt: c?.clearedAt || '', evidence: c?.evidence || '', fileIds: c?.fileIds || [], note: c?.note || '', ...(c?.channel ? { channel: c.channel } : {}), ...patch });
  const prepFields = [field('broker', '报关行', 'text', false), field('hsCode', 'HS 编码', 'text', false), field('origin', '原产地', 'choice', false, COUNTRIES), field('tradeMode', '贸易方式 / 成交方式', 'choice', false, CUSTOMS_TRADE_MODES), field('note', '备注', 'textarea', false)];
  const createSpec = (shipmentId = ''): CustomsEditorSpec => ({ requiredPerm: 'customs', title: '建立报关记录', submitLabel: '建立记录',
    fields: [{ ...field('shipmentId', '准确出运', 'select', true, buildEligibleShipmentOptions()), optionsOf: buildEligibleShipmentOptions }, field('channel', '报关方式', 'select', true, [{ value: 'general', label: '一般贸易报关' }, { value: 'express', label: '快件 / 邮寄' }]), ...prepFields],
    initialValues: { shipmentId: shipmentId || (hasContext ? route.section || '' : ''), channel: 'general', broker: '', hsCode: '', origin: '中国', tradeMode: '一般贸易', note: '' },
    submit: v => {
      const pickedShipmentId = text(v, 'shipmentId');
      if (!pickedShipmentId || !liveEligibleShipments().some(s => s.id === pickedShipmentId)) {
        throw new Error('所选出运当前不可建立报关记录（已离港、已取消、已有报关记录或不在可维护范围内），请重新选择');
      }
      return scopedRunner()({ type: 'fulfillment.customs.save', payload: payload(undefined, { shipmentId: pickedShipmentId, channel: text(v, 'channel') as 'general' | 'express', broker: text(v, 'broker'), hsCode: text(v, 'hsCode'), origin: text(v, 'origin'), tradeMode: text(v, 'tradeMode'), note: text(v, 'note') }) });
    } });
  const hsField = (c: FulfillmentCustoms) => c.items?.length ? { ...field('hsCode', 'HS 编码（按商品项汇总）', 'text', false), readonly: true } : field('hsCode', 'HS 编码', 'text', false);
  const editSpec = (c: FulfillmentCustoms): CustomsEditorSpec => ({ requiredPerm: 'customs', title: '编辑报关资料', fields: prepFields.map(f => f.key === 'hsCode' ? hsField(c) : f), initialValues: { broker: canReadSuppliers ? c.broker : '', hsCode: c.hsCode, origin: hasHiddenText(c.origin) ? '' : c.origin, tradeMode: hasHiddenText(c.tradeMode) ? '' : c.tradeMode, note: hasHiddenText(c.note) ? '' : c.note },
    submit: v => {
      const live = liveCustoms.current;
      const liveHidden = live.state ? collectHiddenTextTokens(live.state, { canReadCustomers: live.canReadCustomers, canReadSuppliers: live.canReadSuppliers }, hiddenSideContactData(live.state, live.canReadCustomers, live.canReadSuppliers).hiddenTerms) : [];
      const liveHasHidden = (raw?: string | null) => Boolean(raw && liveHidden.length && replaceHiddenCounterpartyNames(raw, liveHidden, '__HIDDEN__') !== raw);
      const liveC = live.state?.fulfillment?.customs?.find(x => x.id === c.id) ?? c;
      if (customsHasHiddenDraftText(c) || [liveC.broker, liveC.declarationNo, liveC.note, liveC.origin, liveC.tradeMode, liveC.evidence].some(liveHasHidden)) {
        throw new Error('当前账号无权查看该报关记录包含的保密信息，暂不可编辑');
      }
      return scopedRunner(c)({ type: 'fulfillment.customs.save', payload: payload(liveC, { broker: text(v, 'broker') || (!live.canReadSuppliers ? liveC.broker : ''), hsCode: text(v, 'hsCode'), origin: text(v, 'origin'), tradeMode: text(v, 'tradeMode'), note: text(v, 'note') }) });
    } });
  const declareSpec = (c: FulfillmentCustoms, correcting: boolean): CustomsEditorSpec => {
    const brokerRequired = canReadSuppliers || !c.broker;
    const hideDeclarationNo = hasHiddenText(c.declarationNo);
    const hideOrigin = hasHiddenText(c.origin);
    const hideTradeMode = hasHiddenText(c.tradeMode);
    const hideNote = hasHiddenText(c.note);
    return { requiredPerm: 'clear', title: correcting ? '更正申报信息' : '登记已向海关申报', submitLabel: correcting ? '保存更正' : '登记已申报',
      fields: c.channel === 'express' ? [field('declarationNo', '快件运单号', 'text', !hideDeclarationNo), field('broker', '快递 / 承运商', 'text', brokerRequired), field('declaredAt', '交寄日', 'date'), field('note', '备注', 'textarea', false)] : [field('declarationNo', '报关单号', 'text', !hideDeclarationNo), field('broker', '报关行', 'text', brokerRequired), c.items?.length ? hsField(c) : field('hsCode', 'HS 编码'), field('origin', '原产地', 'text', !hideOrigin), field('tradeMode', '贸易方式 / 成交方式', 'text', !hideTradeMode), field('declaredAt', '实际申报日', 'date'), field('note', '备注', 'textarea', false)],
      initialValues: { declarationNo: hideDeclarationNo ? '' : c.declarationNo, broker: canReadSuppliers && !hasHiddenText(c.broker) ? c.broker : '', hsCode: c.hsCode, origin: hideOrigin ? '' : c.origin, tradeMode: hideTradeMode ? '' : c.tradeMode, declaredAt: c.declaredAt || day, note: hideNote ? '' : c.note },
      submit: v => {
        const declaredAt = text(v, 'declaredAt');
        if (!isCalendarDay(declaredAt) || declaredAt > today()) {
          throw new Error(c.channel === 'express' ? '交寄日不能晚于今天' : '实际申报日不能晚于今天');
        }
        const live = liveCustoms.current;
        const liveHidden = live.state ? collectHiddenTextTokens(live.state, { canReadCustomers: live.canReadCustomers, canReadSuppliers: live.canReadSuppliers }, hiddenSideContactData(live.state, live.canReadCustomers, live.canReadSuppliers).hiddenTerms) : [];
        const liveHasHidden = (raw?: string | null) => Boolean(raw && liveHidden.length && replaceHiddenCounterpartyNames(raw, liveHidden, '__HIDDEN__') !== raw);
        const liveC = live.state?.fulfillment?.customs?.find(x => x.id === c.id) ?? c;
        const liveHideDeclNo = hideDeclarationNo || liveHasHidden(liveC.declarationNo);
        const liveHideBroker = !live.canReadSuppliers || liveHasHidden(liveC.broker);
        const liveHideOrigin = hideOrigin || liveHasHidden(liveC.origin);
        const liveHideTradeMode = hideTradeMode || liveHasHidden(liveC.tradeMode);
        const liveHideNote = hideNote || liveHasHidden(liveC.note);
        return scopedRunner(c)({ type: 'fulfillment.customs.save', payload: payload(liveC, { status: 'submitted', declarationNo: text(v, 'declarationNo') || (liveHideDeclNo ? liveC.declarationNo : ''), broker: text(v, 'broker') || (liveHideBroker ? liveC.broker : ''), hsCode: text(v, 'hsCode'), origin: text(v, 'origin') || (liveHideOrigin ? liveC.origin : ''), tradeMode: text(v, 'tradeMode') || (liveHideTradeMode ? liveC.tradeMode : ''), declaredAt, note: text(v, 'note') || (liveHideNote ? liveC.note : '') }) });
      } };
  };
  // sup50：已放行记录不覆盖，改单、退关、补附件各留一条记录。
  const amendSpec = (c: FulfillmentCustoms, kind: 'amend' | 'withdraw' | 'attach'): CustomsEditorSpec => ({ requiredPerm: 'clear', title: ({ amend: '登记改单', withdraw: '登记退关', attach: '补充附件' })[kind], submitLabel: '保存', submitVariant: kind === 'withdraw' ? 'danger' : 'primary',
    fields: [field('reason', ({ amend: '改单内容与海关回执', withdraw: '退关原因', attach: '附件说明' })[kind], 'textarea'), field('files', '附件', 'files', kind === 'attach')], initialValues: { reason: '', files: '' },
    submit: v => scopedRunner(c)({ type: 'fulfillment.customs.amend', payload: { id: c.id, kind, reason: text(v, 'reason'), fileIds: moduleFileIds(v.files) } }) });
  const releaseSpec = (c: FulfillmentCustoms): CustomsEditorSpec => {
    const hideEvidence = hasHiddenText(c.evidence);
    return { requiredPerm: 'clear', title: '登记海关放行', submitLabel: '登记放行',
    fields: [field('clearedAt', '实际放行日', 'date'), field('evidence', '放行依据', 'textarea', !hideEvidence)],
    initialValues: { clearedAt: day, evidence: hideEvidence ? '' : c.evidence },
    submit: v => {
      const clearedAt = text(v, 'clearedAt');
      if (!isCalendarDay(clearedAt) || clearedAt > today()) throw new Error('实际放行日不能晚于今天');
      if (c.declaredAt && isCalendarDay(c.declaredAt) && clearedAt < c.declaredAt) throw new Error('实际放行日不能早于实际申报日');
      const evidenceVal = text(v, 'evidence') || (hideEvidence ? c.evidence : '');
      if (!evidenceVal) throw new Error('请填写放行依据');
      return scopedRunner(c)({ type: 'fulfillment.customs.save', payload: payload(c, { status: 'cleared', clearedAt, evidence: evidenceVal }) });
    } };
  };

  const statusCount = (value: StatusFilter) => statusCounts[value];
  const declarationColumns: Column<FulfillmentCustoms>[] = [
    { key: 'code', header: '报关记录', width: 'minmax(180px,1.5fr)', render: c => { const s = shipmentOf(c); return <div className="mist-col" style={{ gap: 2 }}><span className="mist-mono" style={{ whiteSpace: 'nowrap' }}>{maskCustomsText(c.declarationNo) || c.code}</span><small className="mist-muted">{uiText(c.declarationNo ? c.code : '尚无报关单号')}{s ? ` · ${s.code}` : ''}</small></div>; } },
    { key: 'shipment', header: '出运', width: 'minmax(150px,1.3fr)', hideOnMobile: true, render: c => { const s = shipmentOf(c); return <div className="mist-col" style={{ gap: 2 }}><Mono>{s?.code || uiText('出运不可用')}</Mono><small className="mist-muted">{s ? `${displayCustomer(s.customer)} · ${uiText(MODE_LABEL[s.mode])} → ${maskPort(s.portOfDischarge)}` : ''}</small></div>; } },
    { key: 'hs', header: 'HS / 报关行', width: 'minmax(120px,1fr)', hideOnMobile: true, render: c => <div className="mist-col" style={{ gap: 2 }}><span>{c.hsCode || uiText('待核实')}</span><small className="mist-muted">{displayBroker(c.broker) || uiText('未定报关行')}</small></div> },
    { key: 'date', header: '申报 / 放行', width: '144px', hideOnMobile: true, render: c => <div className="mist-col" style={{ gap: 2 }}><span>{c.declaredAt || uiText('未申报')}</span><small className="mist-muted">{c.clearedAt ? ui`放行 ${c.clearedAt}` : shipmentOf(c)?.plannedDate ? ui`计划出运 ${shipmentOf(c)!.plannedDate}` : ''}</small></div> },
    { key: 'status', header: '状态', width: '148px', render: c => <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}><Pill tone={CUSTOMS_TONE[c.status]}>{uiText(CUSTOMS_LABEL[c.status])}</Pill>{flagsOf(c).map(flag => <small key={flag.key} className={flag.key === 'unpacked' ? 'mist-muted' : 'mist-tone-bad'}>{uiText(flag.label)}</small>)}</div> },
  ];
  const rebateColumns: Column<FulfillmentCustoms>[] = [
    { key: 'code', header: '报关单', width: 'minmax(180px,1.5fr)', render: c => <div className="mist-col" style={{ gap: 2 }}><span className="mist-mono" style={{ whiteSpace: 'nowrap' }}>{maskCustomsText(c.declarationNo)}</span><small className="mist-muted">{shipmentOf(c)?.code} · {displayCustomer(shipmentOf(c)?.customer)}</small></div> },
    { key: 'release', header: '报关单放行', width: '120px', hideOnMobile: true, render: c => c.status === 'cleared' ? <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}><Pill tone="ok">{uiText("已放行")}</Pill><small className="mist-muted">{c.clearedAt}</small></div> : <Pill tone="warn">{uiText("待放行")}</Pill> },
    { key: 'collect', header: '收汇', width: 'minmax(130px,1.1fr)', hideOnMobile: true, render: c => { const e = evidenceOf(c); return e.replacement?<Pill>{uiText("无需收款")}</Pill>:e.collected ? <Pill tone="ok">{uiText("已全部收汇")}</Pill> : !e.cis.length ? <span className="mist-muted">{uiText("未签发 CI")}</span> : e.open.length ? <span className="mist-tone-bad">{uiText("未收 ")}{openText(e.open)}</span> : <span className="mist-muted">{uiText("CI 应收不可用")}</span>; } },
    { key: 'vat', header: '增值税专票', width: '140px', hideOnMobile: true, render: c => { const v = evidenceOf(c).vat; return v.claim ? ui`已配 ${v.claim.lines.length} 张` : v.candidates.length ? ui`可配 ${v.candidates.length} 张` : <span className="mist-muted">{uiText("未登记")}</span>; } },
    { key: 'claim', header: '退税申报', width: 'minmax(130px,1.1fr)', render: c => { if (!canTaxRead) return <span className="mist-muted">{uiText('无权查看')}</span>; const taxBaseDenied = !session.hasPermission('sensitive:tax_base'); const v = evidenceOf(c).vat, candidateMasked = taxBaseDenied || (!!state && customsCandidateTaxMasked(state, c.id, shipmentOf(c), v.candidates)), hasRate = v.byItems ? (!!v.plan?.rates.length && !v.plan.blockers.some(b => b.includes('退税率'))) : !!v.rate; return v.claim ? <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}><Pill tone={REBATE_TONE[v.claim.state]}>{uiText(REBATE_STATE_LABEL[v.claim.state])}</Pill><small className="mist-muted">{uiText("应退 ")}{(taxBaseDenied || v.claim.taxMasked) ? uiText('已隐藏') : `${fmt(v.claim.expected, 2)} CNY`}</small></div> : hasRate && (v.candidates.length > 0 || candidateMasked) && (candidateMasked || v.preview > 0) ? <div className="mist-col" style={{ gap: 2 }}><span className="mist-muted">{uiText("未申报")}</span><small className="mist-muted">{uiText("预计 ")}{candidateMasked ? uiText('已隐藏') : `${fmt(v.preview, 2)} CNY`}</small></div> : <span className="mist-muted">{uiText(hasRate ? '未申报' : '缺退税率')}</span>; } },
    { key: 'ready', header: '资料', width: '90px', align: 'right', hideOnMobile: true, render: c => `${evidenceOf(c).ready} / 3` },
  ];

  const createButton = can ? <Button variant="primary" icon={Plus} disabled={locked || invalidContext || !eligible.length} title={uiText(invalidContext ? '来源出运不存在' : !state || eligible.length ? undefined : '没有尚无报关记录的进行中出运')} data-ai-guide="customs.create" data-ai-guide-label={uiText("建立报关记录")} data-ai-sensitive="false" onClick={() => openDialog(createSpec())}>{uiText("建立报关记录")}</Button> : undefined;
  const filtered = tab === 'rebate' ? !!needle && inDomainRebateCount > 0 : inDomain.length > 0;
  const empty = filtered
    ? <EmptyState icon={SearchX} title={uiText("没有符合条件的报关记录")} description={uiText("换个关键词或清除筛选。")} action={<Button onClick={() => { setQuery(''); setStatusFilter('all'); setFlagFilter('all'); }}>{uiText("清除筛选")}</Button>} />
    : tab === 'rebate'
      ? <EmptyState icon={Receipt} title={uiText("还没有可核对的退税资料")} description={uiText("报关单已申报或放行后，在此核对收汇、专票并登记退税。")} action={<Button onClick={() => changeTab('declarations')}>{uiText("查看报关单")}</Button>} />
      : <EmptyState icon={Stamp} title={invalidContext ? uiText('来源出运不存在') : hasContext ? uiText('本票还没有报关记录') : ui`还没有${uiText(domain === 'fabric' ? '面料' : '成衣')}报关记录`} description={invalidContext ? uiText('来源出运不可用') : !hasContext && !eligible.length ? uiText('需先有已建出运批次') : undefined} action={createButton && !invalidContext && eligible.length ? <Button icon={Plus} disabled={locked} data-ai-sensitive="false" onClick={() => openDialog(createSpec())}>{uiText("建立报关记录")}</Button> : !invalidContext && !hasContext && !eligible.length && canShipments ? <Button onClick={() => go('shipments')}>{uiText("前往货运管理")}</Button> : undefined} />;
  const selectedShipment = selected ? shipmentOf(selected) : undefined;
  const selectedShipmentWritable = selectedShipment ? isShipmentWritableForCustoms(selectedShipment) : false;
  const detail = selected && state
    ? <CustomsDetail record={selected} state={state} onAmend={kind => openDialog(amendSpec(selected, kind))} can={can && selectedShipmentWritable} canClear={canClear && selectedShipmentWritable} canInvoices={canInvoices} canTaxRead={canTaxRead} canRebate={canRebate && selectedShipmentWritable} canRebateApprove={canRebateApprove && selectedShipmentWritable} canReconcile={canReconcile && selectedShipmentWritable} canShipments={canShipments} locked={locked} open={openDialog} run={scopedRunner(selected)} scopeKey={scopeKey} workspaceRevision={workspace?.revision}
        onBill={canVouchers ? id => go('payment-vouchers', id, { section: 'payables' }) : undefined} onReceipt={canVouchers ? id => go('payment-vouchers', id) : undefined}
        onEdit={() => openDialog(editSpec(selected))} onDeclare={() => openDialog(declareSpec(selected, selected.status === 'submitted'))} onRelease={() => { if (canClear) openDialog(releaseSpec(selected)); }}
        onAttach={added => attachFiles(root=>root.fulfillment.customs.find(row=>row.id===selected.id),(current,fileIds)=>{if(current.status==='cleared')throw new Error('报关记录已放行，请重新打开后核对附件');return {type:'fulfillment.customs.save',payload:payload(current,{fileIds})};},added)}
        onClassify={() => {if(hasContext){setTab('hs');setDrawer(false);}else changeTab('hs');}} onShipment={() => go('shipments', selected.shipmentId)} onDocuments={() => go('document-center', undefined, { section: selected.shipmentId })} onInvoice={canInvoicesView ? id => go('invoices', id) : undefined} />
    : <EmptyState icon={Stamp} title={uiText("报关详情")} description={uiText(loading ? '正在读取报关记录' : tab === 'rebate' ? '从列表选择一张报关单，查看放行、收汇与退税资料' : '从列表选择一条报关记录，查看申报、放行与装箱核对')} compact />;
  const pendingShown = allPending ? pendingShipments : pendingShipments.slice(0, 3);
  const exportRows = () => {
    if (tab === 'rebate' && state) {
      const headers = ['报关记录', '报关单号', '出运', '客户', '放行状态', '放行日', '收汇状态', '增值税专票', '退税状态', '应退金额', '资料齐备'].map(uiText);
      const dataRows = rows.map(c => {
        const s = shipmentOf(c);
        const e = evidenceOf(c);
        const v = e.vat;
        const collectText = e.replacement
          ? uiText('无需收款')
          : e.collected
            ? uiText('已全部收汇')
            : !e.cis.length
              ? uiText('未签发 CI')
              : e.open.length
                ? ui`未收 ${openText(e.open)}`
                : uiText('CI 应收不可用');
        const vatText = v.claim
          ? ui`已配 ${v.claim.lines.length} 张`
          : v.candidates.length
            ? ui`可配 ${v.candidates.length} 张`
            : uiText('未登记');
        let rebateStateText = uiText('无权查看');
        let rebateAmountText = uiText('无权查看');
        if (canTaxRead) {
          const taxBaseDenied = !session.hasPermission('sensitive:tax_base');
          const hasRate = v.byItems
            ? (!!v.plan?.rates.length && !v.plan.blockers.some(b => b.includes('退税率')))
            : !!v.rate;
          if (v.claim) {
            rebateStateText = uiText(REBATE_STATE_LABEL[v.claim.state]);
            rebateAmountText = (taxBaseDenied || v.claim.taxMasked) ? uiText('已隐藏') : `${fmt(v.claim.expected, 2)} CNY`;
          } else {
            const candidateMasked = taxBaseDenied || customsCandidateTaxMasked(state, c.id, s, v.candidates);
            rebateStateText = uiText(hasRate ? '未申报' : '缺退税率');
            rebateAmountText = hasRate && (v.candidates.length > 0 || candidateMasked) && (candidateMasked || v.preview > 0)
              ? (candidateMasked ? uiText('已隐藏') : ui`预计 ${fmt(v.preview, 2)} CNY`)
              : '';
          }
        }
        return [
          c.code,
          maskCustomsText(c.declarationNo),
          s?.code || '',
          displayCustomer(s?.customer),
          uiText(c.status === 'cleared' ? '已放行' : '待放行'),
          c.clearedAt,
          collectText,
          vatText,
          rebateStateText,
          rebateAmountText,
          `${e.ready} / 3`,
        ];
      });
      const filename = sanitizeExportFilename(uiText('退税台账.csv'), 'export.csv');
      const blob = new Blob([buildSafeCsv(headers, dataRows)], { type: 'text/csv;charset=utf-8' });
      requestGeneratedExport({ filename, rowCount: dataRows.length, run: () => downloadGeneratedBlob(blob, filename) });
      return;
    }
    exportRecords(uiText('报关台账'), ['记录', '报关单号', '出运', '客户', 'HS编码', '报关行', '原产地', '成交方式', '状态', '申报日', '放行日'].map(uiText), rows.map(c => [c.code, maskCustomsText(c.declarationNo), shipmentOf(c)?.code || '', displayCustomer(shipmentOf(c)?.customer), c.hsCode, displayBroker(c.broker), maskCustomsText(c.origin), maskCustomsText(c.tradeMode), uiText(CUSTOMS_LABEL[c.status]), c.declaredAt, c.clearedAt]));
  };

  const activeDialog = dialog && (saving || (hasDialogPerm(dialog.requiredPerm) && !(tab === 'lc' && !can) && !(tab === 'hs' && (!can || isRowScoped)))) ? dialog : null;
  if(activeDialog?.sections?.length)return <ModuleEditorPage spec={activeDialog} onClose={closeDialog}/>;
  return <MistPage width="wide">
    <PageHeader description={invalidContext ? uiText('出运记录不存在') : contextShipment ? <span>{contextShipment.code} · {displayCustomer(contextShipment.customer)}</span> : undefined} eyebrow={uiText("订单履约 · 出口")} title={uiText("外贸与报关")}
      actions={<>
        {contextShipment && canShipments && <Button onClick={() => go('shipments', contextShipment.id)}>{uiText("返回出运")}</Button>}
        {hasContext&&tab==='hs'&&<Button onClick={()=>{setTab('declarations');setDrawer(true);}}>{uiText('返回本票报关')}</Button>}{hasContext && <Button onClick={() => go('customs')}>{uiText("查看全部报关")}</Button>}
        {tab !== 'lc' && tab !== 'hs' && <Button icon={Download} disabled={!rows.length} onClick={exportRows}>{uiText("导出")}</Button>}
        {tab === 'declarations' && createButton}
      </>} />
    {error && error !== presentedError && <FailureNotice title={state ? "报关操作未完成" : "报关数据未读取"} detail={error} retry={() => void refresh()} />}
    {!hasContext && <Tabs<Tab> value={tab} onChange={changeTab} options={[{ value: 'declarations', label: '报关', count: inDomain.length }, { value: 'lc', label: '信用证', count: customsIndex.lcCounts[domain], guideKey: 'customs.tab.lc', guideLabel: uiText('信用证') }, { value: 'rebate', label: '退税', count: inDomainRebateCount, guideKey: 'customs.tab.rebate', guideLabel: uiText('退税') }, { value: 'hs', label: '商品归类', count: customsIndex.hsCounts[domain] }]} />}
    {tab === 'declarations' && <>
      {pendingShipments.length > 0 && <div className="mist-section"><Card>
        <CardHeader title={ui`待建报关 · ${pendingShipments.length}`} />
        <DataTable ariaLabel={uiText("待建报关的出运")} rows={pendingShown} rowKey={s => s.id} columns={[
          { key: 'code', header: '出运', width: 'minmax(150px,1.4fr)', render: s => <div className="mist-col" style={{ gap: 2 }}><Mono>{s.code}</Mono><small className="mist-muted">{displayCustomer(s.customer)} · {uiText(MODE_LABEL[s.mode])} → {maskPort(s.portOfDischarge)}</small></div> },
          { key: 'stage', header: '出运阶段', width: '120px', hideOnMobile: true, render: s => <Pill tone={STAGE_TONE[shipmentStage(state!, s)]}>{uiText(STAGE_LABEL[shipmentStage(state!, s)])}</Pill> },
          { key: 'packing', header: '装箱', width: '120px', hideOnMobile: true, render: s => !customsIndex.packingShipmentIds.has(s.id) ? <span className="mist-muted">{uiText("未装箱")}</span> : packingMatched(state!, s) ? uiText('与计划一致') : <span className="mist-tone-bad">{uiText("与计划不符")}</span> },
          { key: 'date', header: '计划出运', width: '110px', hideOnMobile: true, render: s => <span className={s.plannedDate && s.plannedDate < day ? 'mist-tone-bad' : undefined}>{s.plannedDate || uiText('未定')}</span> },
          ...(can ? [{ key: 'act', header: '', width: '132px', align: 'right' as const, render: (s: FulfillmentShipment) => <Button size="sm" icon={Plus} disabled={locked} title={locked ? uiText('正在保存，请稍候') : undefined} data-ai-sensitive="false" onClick={() => openDialog(createSpec(s.id))} aria-label={ui`为 ${s.code} 建立报关记录`}>{uiText("建立记录")}</Button> }] : []),
        ]} />
        {pendingShipments.length > 3 && <div className="mist-row" style={{ padding: '8px 16px 12px' }}><TextLink onClick={() => setAllPending(v => !v)}>{allPending ? uiText('收起') : ui`显示全部 ${pendingShipments.length} 票`}</TextLink></div>}
      </Card></div>}
      <Pipeline<StatusFilter> value={statusFilter} onChange={setStatusFilter} items={[
        { value: 'all', label: '全部记录', count: statusCount('all'), color: 'var(--mist-ink-2)' },
        { value: 'draft', label: '未申报', count: statusCount('draft'), color: 'var(--mist-warn)' },
        { value: 'submitted', label: '已申报 · 待放行', count: statusCount('submitted'), color: 'var(--mist-accent)' },
        { value: 'cleared', label: '已放行', count: statusCount('cleared'), color: 'var(--mist-ok)' },
      ]} />
    </>}
    <Toolbar>
      <SearchField value={query} onChange={setQuery} placeholder={uiText(tab === 'lc' ? '搜索信用证号、客户或开证行' : '搜索报关单号、出运号、客户或 HS 编码')} />
      {!hasContext && <Segmented<Domain> ariaLabel={uiText("业务板块")} value={domain} onChange={changeDomain} options={[{ value: 'garment', label: ui`成衣业务 · ${tab === 'lc' ? customsIndex.lcCounts.garment : tab === 'hs' ? customsIndex.hsCounts.garment : recordDomainCounts.garment}` }, { value: 'fabric', label: ui`面料业务 · ${tab === 'lc' ? customsIndex.lcCounts.fabric : tab === 'hs' ? customsIndex.hsCounts.fabric : recordDomainCounts.fabric}` }]} />}
      {tab === 'declarations' && <Dropdown<FlagFilter> label={uiText("筛选")} value={flagFilter} onChange={setFlagFilter} options={[{ value: 'all', label: '全部' }, { value: 'attention', label: '需要关注' }, { value: 'awaiting', label: '离港等待放行' }, { value: 'packing', label: '装箱未完成或不符' }]} />}
    </Toolbar>
    {tab === 'rebate' && state && <div className="mist-section"><RebateDeadlinesCard state={state} today={today()} domain={hasContext ? undefined : domain} selectedId={selected?.id} scopeKey={scopeKey} onSelect={id => { const c = records.find(r => r.id === id); if (c) pick(c); }} /></div>}
    {tab === 'rebate' && state && <div className="mist-section"><RebateRatesCard state={state} canWrite={canRebate && !isRowScoped} locked={locked} open={spec => openDialog(spec, 'rebateRate')} run={scopedRunner()} scopeKey={scopeKey} workspaceRevision={workspace?.revision} /></div>}
    {tab === 'lc'
      ? <>
        <LetterOfCreditLedger state={state || undefined} domain={domain} needle={needle} can={can} locked={locked} loading={loading} open={spec => openDialog(spec, 'customs')} openLink={openLcLinkDialog} run={scopedRunner()} onOrder={canOrdersView ? o => go('orders/detail', o.id, { customerId: o.customerId, section: o.type }) : undefined} onShipment={canShipments ? id => go('shipments', id) : undefined} onClearFilter={() => setQuery('')} />
      </>
      : tab === 'hs' ? (state ? <CustomsClassificationLedger state={state} domain={domain} needle={needle} can={can && !isRowScoped} locked={locked} open={spec => openDialog(spec, 'customs')} run={scopedRunner()} onSwitchDomain={changeDomain} scopeKey={scopeKey} /> : null)
      : <ListDetail freezeLayout={!!activeDialog} drawerOpen={drawer && !!selected} onDrawerClose={() => setDrawer(false)} drawerTitle={selected ? <span>{`${maskCustomsText(selected.declarationNo) || selected.code} · ${displayCustomer(shipmentOf(selected)?.customer)}`}</span> : uiText('报关详情')} drawerSub={selected ? <span>{`${shipmentOf(selected)?.code || ''} · ${uiText(CUSTOMS_LABEL[selected.status])}`}</span> : undefined}
          list={<Card><DataTable ariaLabel={uiText(tab === 'rebate' ? '退税资料核对' : '报关列表')} loading={loading} rows={pagedRows} rowKey={c => c.id} selectedKey={selected?.id} density="comfy" onRowClick={pick} columns={tab === 'rebate' ? rebateColumns : declarationColumns} empty={empty} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>}
          detail={detail} />}
    <ModuleEditorDialog spec={activeDialog} onClose={closeDialog} />
    <ModuleEditorDialog spec={saving || (tab==='lc'&&canReconcile)?lcLinkDialog:null} onClose={closeLcLinkDialog} />
  </MistPage>;
}

function CustomsDetail({ record: c, state, onAmend, can, canClear, canInvoices, canTaxRead = false, canRebate, canRebateApprove = false, canReconcile, canShipments = false, locked, open, run, scopeKey, workspaceRevision, onBill, onReceipt, onEdit, onDeclare, onRelease, onAttach, onClassify, onShipment, onDocuments, onInvoice }: {
  record: FulfillmentCustoms; state: MistState; can: boolean; canClear: boolean; canInvoices: boolean; canTaxRead?: boolean; canRebate: boolean; canRebateApprove?: boolean; canReconcile: boolean; canShipments?: boolean; locked: boolean;
  open: (spec: CustomsEditorSpec, defaultPerm?: CustomsDialogPerm) => void; run: MistWorkspaceContext['run']; scopeKey?: string; workspaceRevision?: number; onBill?: (id: string) => void; onReceipt?: (id: string) => void;
  onAmend: (kind: 'amend' | 'withdraw' | 'attach') => void; onEdit: () => void; onDeclare: () => void; onRelease: () => void; onAttach: (ids: string[]) => Promise<unknown>; onClassify: () => void; onShipment: () => void; onDocuments: () => void; onInvoice?: (id: string) => void;
}) {
  const session = useMistSession();
  const canDocumentCenter = session.canAccessView(View.DocumentCenter);
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskText = (raw?: string | null) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenNames) : '');
  const maskDetailPort = (raw?: string | null) => maskText(maskSupplierLocation(raw, state, canReadSuppliers));
  const draftContainsHidden = Boolean(
    hiddenNames.length
    && [c.broker, c.declarationNo, c.note, c.origin, c.tradeMode, c.evidence].some(val => typeof val === 'string' && val.length > 0 && replaceHiddenCounterpartyNames(val, hiddenNames, '__HIDDEN__') !== val),
  );
  const f = state.fulfillment, s = f.shipments.find(row => row.id === c.shipmentId), flags = customsFlags(state, c);
  const packingRows = f.packing.filter(row => row.shipmentId === c.shipmentId), documents = f.documents.filter(row => row.shipmentId === c.shipmentId);
  const closed = !s || s.state === 'departed' || s.state === 'cancelled';
  const editReason = !can ? '需要报关单证权限' : closed ? '出运已离港或已取消，报关记录不能再修改' : draftContainsHidden ? '当前账号无权查看该报关记录包含的保密信息，暂不可编辑' : false;
  const clearReason = !canClear ? '需要报关清关权限' : closed ? '出运已离港或已取消，报关记录不能再修改' : false;
  const canAttach = (c.status === 'draft' ? can : c.status === 'submitted' ? canClear : false) && !closed;
  const evidence = rebateEvidence(state, c);
  const unit = (lineId: string) => state.orderLines.find(line => line.id === lineId)?.unit || '';
  const cartons = countPackingPackages(packingRows), net = round(packingRows.reduce((sum, row) => sum + row.netWeight, 0)), gross = round(packingRows.reduce((sum, row) => sum + row.grossWeight, 0)), volume = round(packingRows.reduce((sum, row) => sum + row.volume, 0));
  return <DetailBody data-customs-detail={c.id} heading={<div>
      <span className="mist-mono mist-muted">{c.code}</span>
      <div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{c.declarationNo ? ui`报关单 ${maskText(c.declarationNo)}` : ui`${s?.code || uiText('出运')} · 未申报`}</div>
    </div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={CUSTOMS_TONE[c.status]}>{uiText(CUSTOMS_LABEL[c.status])}</Pill>{s && <Pill>{uiText(s.domain === 'fabric' ? '面料业务' : '成衣业务')}</Pill>}{s && <Pill>{uiText(MODE_LABEL[s.mode])}</Pill>}{flags.map(flag => <Pill key={flag.key} tone={flag.key === 'unpacked' ? 'warn' : 'bad'}>{uiText(flag.label)}</Pill>)}</div>
    <ReplacementExportReviewBlock state={state} customs={c} can={canClear} busy={locked} open={spec => open(spec, 'clear')} run={run}/>
    {(can || canClear) && c.status !== 'cleared' && <ActionBar busy={locked} actions={[
      { label: '登记已申报', icon: Stamp, onClick: onDeclare, primary: true, sensitive: false, reason: clearReason, hidden: c.status !== 'draft' || !canClear },
      { label: '编辑报关资料', icon: Pencil, onClick: onEdit, sensitive: false, reason: editReason, hidden: c.status !== 'draft' || !can },
      // 已清关（海关放行）是后勤/单证专属事实：无 customs:clear 时不提供该选项，服务端同样拒绝。
      { label: '登记海关放行', icon: Stamp, onClick: onRelease, primary: true, sensitive: false, reason: clearReason, hidden: c.status !== 'submitted' || !canClear },
      { label: '更正申报信息', icon: Pencil, onClick: onDeclare, sensitive: false, reason: clearReason, hidden: c.status !== 'submitted' || !canClear },
    ] as ReasonedAction[]} />}
    {(c.status === 'draft' || c.status === 'submitted') && !canClear && <span className="mist-note" data-customs-clear-hint>{uiText("申报与清关须由后勤/单证登记")}</span>}
    {c.status === 'cleared' && !!s && s.state !== 'cancelled' && ((s.state !== 'departed' && canShipments) || canClear) && <ActionBar busy={locked} actions={[
      { label: '前往出运办理离港', icon: Ship, primary: true, sensitive: false, onClick: onShipment, hidden: s.state === 'departed' || !canShipments },
      { label: '补充附件', sensitive: false, onClick: () => onAmend('attach'), hidden: !canClear },
      { label: '登记改单', sensitive: false, onClick: () => onAmend('amend'), hidden: !canClear },
      { label: '登记退关', sensitive: false, onClick: () => onAmend('withdraw'), danger: true, hidden: !canClear || s.state === 'departed' },
    ] as ReasonedAction[]} />}
    {!!c.amendments?.length && <DetailBlock title={uiText('改单与补充')}>{c.amendments.map((a, i) => <div key={i} className="mist-note">{safeBusinessDate(a.at)} · {uiText(({ amend: '改单', withdraw: '退关', attach: '补充附件' })[a.kind])} · {maskText(a.reason)} · {a.actor}</div>)}</DetailBlock>}
    <Facts items={[
      { label: '出运', value: s ? (canShipments ? <TextLink onClick={onShipment}>{s.code}</TextLink> : <Mono preserve>{s.code}</Mono>) : uiText('出运不可用') },
      { label: '客户', value: s?.customer ? (canReadCustomers ? s.customer : uiText('已隐藏')) : '—' },
      { label: '运输', value: s ? `${uiText(MODE_LABEL[s.mode])} · ${maskDetailPort(s.portOfLoading)} → ${maskDetailPort(s.portOfDischarge)} · ${s.incoterm}` : '—' },
      ...(c.channel === 'express' ? [{ label: '报关方式', value: uiText('快件 / 邮寄') }] : []),
      { label: c.channel === 'express' ? '快件运单号' : '报关单号', value: maskText(c.declarationNo) || uiText('未申报') },
      { label: c.channel === 'express' ? '快递 / 承运商' : '报关行', value: c.broker ? (canReadSuppliers ? maskText(c.broker) : uiText('已隐藏')) : uiText('未填写') },
      { label: 'HS 编码', value: c.hsCode || uiText('待核实') },
      { label: '原产地', value: maskText(c.origin) || uiText('未填写') },
      { label: '贸易方式 / 成交方式', value: maskText(c.tradeMode) || uiText('未填写') },
      { label: '申报日', value: c.declaredAt || uiText('未申报') },
      { label: '放行日', value: c.clearedAt || (c.status === 'submitted' ? uiText('待放行') : '—') },
    ]} />
    {c.evidence && <p className="mist-sub">{uiText("放行依据：")}{maskText(c.evidence)}</p>}
    {c.note && <p className="mist-sub">{uiText("备注：")}{maskText(c.note)}</p>}
    <CustomsItemsBlock record={c} state={state} can={can} locked={locked} run={run} open={spec => open(spec, 'customs')} onClassify={onClassify} />
    <DetailBlock title={uiText("与装箱实货核对")}>
      {s ? <DataTable ariaLabel={ui`${c.code} 装箱核对`} rows={s.lines} rowKey={line => line.lineId + ':' + (line.productionId || '')} columns={[
        { key: 'source', header: '准确条目', render: line => <SourceLink source={{ kind: 'orderLine', orderId: line.orderId, lineId: line.lineId, productionId: line.productionId }} /> },
        { key: 'plan', header: '计划 / 已装箱', align: 'right', render: line => { const packed = packedFor(state, s, line); const unitLabel = uiUnit(unit(line.lineId)); return <span className={packingRows.length && packed !== line.quantity ? 'mist-tone-bad' : undefined}>{line.quantity} / {packed}{unitLabel ? ` ${unitLabel}` : ''}</span>; } },
      ]} /> : <span className="mist-note">{uiText("出运不可用，无法核对装箱。")}</span>}
      {packingRows.length > 0 ? <Facts cols={4} items={[{ label: s?.domain === 'fabric' ? '包件数' : '箱数', value: (() => { const unitLabel = uiUnit(s?.domain === 'fabric' ? '件' : '箱'); return unitLabel ? `${cartons} ${unitLabel}` : String(cartons); })() }, { label: '净重', value: `${net} kg` }, { label: '毛重', value: `${gross} kg` }, { label: '体积', value: `${volume} m³` }]} /> : s && <span className="mist-note">{uiText("后勤尚未装箱；申报数量与重量须以实际装箱为准。")}</span>}
    </DetailBlock>
    <DetailBlock title={uiText("本票单据")} aside={s && canDocumentCenter && <TextLink icon={FileText} onClick={onDocuments}>{uiText("处理本票单据")}</TextLink>}>
      {documents.length ? <DataTable ariaLabel={ui`${c.code} 本票单据`} rows={documents} rowKey={row => row.id} columns={[
        { key: 'type', header: '类型', render: row => documentTypeLabel(row.type) },
        { key: 'number', header: '编号 · 版本', render: row => <span>{`${row.number || uiText('未编号')} · v${row.version}`}</span> },
        { key: 'status', header: '状态', render: row => { const st = documentStatus(row); return <Pill tone={st.tone}>{uiText(st.label)}</Pill>; } },
      ]} /> : <span className="mist-note">{uiText("暂无单据")}</span>}
    </DetailBlock>
    {c.status !== 'draft'&&!evidence.replacement && <DetailBlock title={uiText("退税资料")} aside={<span className="mist-muted">{uiText("已具备 ")}{evidence.ready} / 3</span>}>
      <Checklist items={[
        { label: '报关单（海关放行）', done: evidence.released, note: evidence.released ? ui`${maskText(c.declarationNo)} · 放行 ${c.clearedAt}` : ui`${maskText(c.declarationNo)} · 待放行` },
        { label: '收汇（本票 CI 应收）', done: evidence.collected, note: !evidence.cis.length ? uiText('本票尚未签发 CI') : evidence.collected ? ui`${evidence.invoices.length} 张应收已全部收汇` : evidence.open.length ? ui`未收 ${openText(evidence.open)}` : uiText('CI 对应应收不可用'), noteTone: evidence.open.length ? 'bad' : undefined },
        { label: '增值税专用发票', done: evidence.vat.vatReady, note: evidence.vat.claim ? ui`已配单 ${evidence.vat.claim.lines.length} 张 · ${evidence.vat.claim.code}` : evidence.vat.candidates.length ? ui`可配单 ${evidence.vat.candidates.length} 张（本票订单的人民币专票）` : uiText('本票订单还没有登记人民币增值税专票（财务在应付登记）') },
      ]} />
      {canInvoices && onInvoice && evidence.invoices.length > 0 && <div className="mist-row" style={{ flexWrap: 'wrap' }}>{evidence.invoices.map((invoice: MistInvoice) => <TextLink key={invoice.id} icon={Receipt} onClick={() => onInvoice(invoice.id)}>{uiText("查看应收 ")}{invoice.code}</TextLink>)}</div>}
    </DetailBlock>}
    {c.status !== 'draft'&&!evidence.replacement && canTaxRead && <RebateClaimBlock state={state} customs={c} canWrite={canRebate} canApprove={canRebateApprove} canReconcile={canReconcile} locked={locked} open={open} run={run} onBill={onBill} onReceipt={onReceipt} scopeKey={scopeKey} workspaceRevision={workspaceRevision} />}
    <DetailBlock title={uiText("附件")}><RecordFiles key={c.id} ids={c.fileIds} onAttach={canAttach ? onAttach : undefined} /></DetailBlock>
    <DetailBlock title={uiText("处理记录")}><Events entity="customs" id={c.id} /></DetailBlock>
  </DetailBody>;
}
