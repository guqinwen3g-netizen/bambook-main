import { openingAdjustmentVoidBlock } from '../../../../../server/src/shared/mistOpeningBalance';
import {stableJson} from '../../../../../server/src/shared/stableJson';
import { businessDate, businessInputInstant, businessInputValue, businessNow } from '../../runtime/businessClock';
import { uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** Finance reads existing receivables; CI creation belongs to the source business, never this ledger. */
import { BaseDataImportButton } from './BaseDataImport';
import { AccessHiddenNotice } from '../AccessHiddenNotice';
import { MIST_FINANCE_WRITE_PERMISSIONS } from '../../../../../server/src/shared/mistFinancePermissions';
import React from 'react';
import { Download, RefreshCw, ArrowLeft, Receipt, Clock, FileText, ArrowUpRight, ShieldCheck } from 'lucide-react';
import { isOrderWritableInScope } from './PricingPage';
import { View } from '../../../../../types';
import { Banner, Button, Card, DataTable, EmptyState, Facts, MistPage, Mono, ObjectCell, PageHeader, Pagination, Pill, SearchField, Segmented, Select, StatCard, StatGrid, Tabs, Toolbar, type Column } from '../../../../../components/mist';
import type { MistCommand, MistInvoice, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { MIST_BANK_CHARGE_LIMIT, MIST_WRITEOFF_DIFFERENCE_LIMIT, WRITEOFF_LABEL, isActiveMistInvoice, isPendingFinanceMistInvoice, mistInvoiceWriteoffMinor, mistMoneyMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { isCalendarDay, parseStrictBusinessInstant } from '../../../../../server/src/shared/mistBusinessClock';
import { CRM_COLLECTION_LEVEL_LABEL, CRM_METHOD_LABEL, invoiceCollectionStatus, type CrmCollectionLevel, type CrmFollowUp } from '../../../../../server/src/shared/mistCrm';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { exactSignedMinor, financeCurrencyTotals } from '../FinanceWorkspace';
import { platformBusinessDate } from '../../../../../server/src/shared/mistPlatform';
import { supplierPayableSummary } from '../../../../../server/src/shared/mistPayables';
import { downloadModuleCsv, ModuleEditorDialog, moduleSignature, signatureField, type ModuleEditorSpec } from './ModuleWorkbench';
import { sanitizeExportFilename } from '../../runtime/exportRequests';
import { ActionBar, RecordDisclosure, DetailBlock, todayIso,businessWhen } from './pageKit';
import { useRouteDraft, useRouteScope } from './useRouteDraft';
import { isRevisionConflictError } from './useRevisionLock';
import { activeCustomers } from '../../runtime/activeCustomers';
import { CustomerStatementCard } from './CustomerStatements';
import { FileName } from '../../runtime/files';
import { RecordFiles } from './fulfillmentKit';
import { FailureNotice } from '../../runtime/FailureNotice';
import { LinkedEmailsBlock } from './LinkedEmailsBlock';
import { visibleEntityEvents } from '../../runtime/eventVisibility';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const PAGE_SIZE = 20;
type Age = 'unknown' | 'not-due' | '1-30' | '31-60' | '61-90' | '90+';
type Status = 'all' | 'pending' | 'open' | 'overdue' | 'settled' | 'void' | 'draft';
type InvoiceDialogPerm = 'invoice' | 'reconcile' | 'writeoff' | 'collect';
type InvoiceEditorSpec = ModuleEditorSpec & { requiredPerm?: InvoiceDialogPerm };
export type InvoiceLedgerRow = MistInvoice & { draft: boolean; note?: string; state: Exclude<Status, 'all' | 'overdue'> };
function adjustmentSource(state: MistState | null, invoiceId: string) {
  const invoice = state?.invoices.find(i => i.id === invoiceId);
  if (!invoice || !state) return null;
  return stableJson({
    invoice,
    allocations: (state.allocations || []).filter(a => a.invoiceId === invoiceId),
    credits: (state.platform?.creditApplications || []).filter(a => a.invoiceId === invoiceId),
    collections: (state.crm?.followUps || []).filter(f => f.link?.kind === 'invoice' && f.link.id === invoiceId && f.collection),
  });
}
const dueDeliveryAt=(state:MistState|null,row:InvoiceLedgerRow)=>{if(row.receivableDueSource)return row.receivableDueSource.sourceCurrent?row.receivableDueSource.deliveryAt:undefined;const document=state?.fulfillment.documents.find(d=>d.id===row.sourceDocumentId&&d.invoiceId===row.id);return state?.fulfillment.shipments.find(s=>s.id===document?.shipmentId)?.delivered?.at;};
const dueSourceBasis=(state:MistState|null,invoiceId:string)=>{const invoice=state?.invoices.find(i=>i.id===invoiceId),document=state?.fulfillment.documents.find(d=>d.id===invoice?.sourceDocumentId),shipment=state?.fulfillment.shipments.find(s=>s.id===document?.shipmentId);return stableJson({source:invoice?.receivableDueSource,condition:invoice?.receivableDueCondition,due:invoice?.due,confirmation:invoice?.dueConfirmation,voidedAt:invoice?.voidedAt,document:document?{id:document.id,status:document.status,invoiceId:document.invoiceId,condition:document.receivableDueCondition}:null,shipment:shipment?{id:shipment.id,delivered:shipment.delivered}:null});};
const invoiceDueLabel=(row:InvoiceLedgerRow)=>{
  if(row.due)return row.due;
  const condition=row.receivableDueCondition;
  if(condition?.kind==='deliveryAcceptance')return ui`验收后${condition.days}天`;
  return uiText(condition?.kind==='letterOfCredit'?'待银行确认':'未记录');
};
const labels = { pending: '待财务确认', open: '未结应收', settled: '已结清', void: '已作废', draft: '历史草稿' };
const ageLabels: Record<Age, string> = { unknown: '待核对账期', 'not-due': '未逾期', '1-30': '逾期 1–30 天', '31-60': '逾期 31–60 天', '61-90': '逾期 61–90 天', '90+': '逾期 90 天以上' };
const invoiceWhen=(value?:string)=>value?(/^\d{4}-\d{2}-\d{2}$/.test(value)?value:businessWhen(value)):uiText('未记录');
const invoiceExternalRef=(row:Pick<MistInvoice,'id'>)=>((row as {externalRef?:string}).externalRef||'').trim();
const money = (amount: number, currency: string) => Number.isFinite(amount) ? `${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency || uiText('币种未确认')}` : '—';
const validDay = (value: string) => { const ms = Date.parse(value + 'T00:00:00Z'); return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value; };
const validRevision = (revision: unknown): number | undefined => typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
export function invoiceAge(due: string, today = todayIso()): { days: number | null; group: Age } {
  if (!validDay(due) || !validDay(today)) return { days: null, group: 'unknown' };
  const days = Math.max(0, Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(due + 'T00:00:00Z')) / 86400000));
  return { days, group: days === 0 ? 'not-due' : days <= 30 ? '1-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '90+' };
}
export function invoiceLedgerRows(state: MistState | null): InvoiceLedgerRow[] {
  return [...(state?.invoices || []).map(i => ({ ...i, draft: false, state: (!isActiveMistInvoice(i) ? 'void' : isPendingFinanceMistInvoice(i) ? 'pending' : i.open > 0 ? 'open' : 'settled') as InvoiceLedgerRow['state'] })),
    ...(state?.platform?.invoiceDrafts || []).filter(d => d.state === 'Draft').map(d => { const order = state?.orders.find(o => o.id === d.orderId); return { id: d.id, code: '历史草稿', orderId: d.orderId, order: order?.code || '来源订单未找到', customer: order?.customer || '来源客户未找到', currency: order?.currency || '', due: d.due, amount: d.amount, open: 0, draft: true, note: d.note, state: 'draft' as const }; })];
}
export function invoiceSource(state: MistState | null, row: InvoiceLedgerRow) {
  if (row.devId) return { document: undefined, problem: '', label: '开发费用', devId: row.devId as string | undefined };
  if (row.sampleRequestId) return { document: undefined, problem: '', label: '样品费', devId: undefined as string | undefined };
  if (row.opening) return { document: undefined, problem: '', label: '期初未结应收', devId: undefined as string | undefined };
  const docs = (state?.fulfillment?.documents || []).filter(d => d.type === 'CI' && d.invoiceId === row.id);
  const document = docs.length === 1 && docs[0].orderId === row.orderId ? docs[0] : undefined;
  return { document, problem: docs.length > 1 ? '存在多个 CI 关联，请核对准确来源，不能猜版本。' : docs.length === 1 && !document ? 'CI 与应收来源订单不一致，不能跳转到错误来源。' : '', label: document ? '出运 CI' : row.draft ? '历史独立草稿' : '历史应收（无准确 CI 关联）', devId: undefined as string | undefined };
}
export function invoiceFinancialFacts(state: MistState | null, row: InvoiceLedgerRow) {
  const allocations = (state?.allocations || []).filter(a => a.invoiceId === row.id), credits = (state?.platform?.creditApplications || []).filter(a => a.invoiceId === row.id);
  const sumMinor = (rows: Array<{ amount: number; currency?: string }>): number | null => {
    let total = 0;
    for (const r of rows) {
      const m = exactSignedMinor(r.amount);
      if (m === null || !Number.isSafeInteger(total + m)) return null;
      total += m;
    }
    return total;
  };
  const cashMinor = sumMinor(allocations.filter(a => a.currency === row.currency)), creditMinor = sumMinor(credits);
  const cash = cashMinor === null ? NaN : cashMinor / 100, credit = creditMinor === null ? NaN : creditMinor / 100;
  // 已登记的扣费和核销都解释余额变化；冲回的调整不能再次抵减。
  const invoice = state?.invoices.find(i => i.id === row.id), bankCharges = invoice?.bankCharges || [], chargedMinor = sumMinor(bankCharges.filter(c => !c.reversed));
  const charged = chargedMinor === null ? NaN : chargedMinor / 100;
  let writtenOffMinor: number | null = 0;
  let writtenOff: number | null = 0;
  let writeoffError = '';
  try {
    writtenOffMinor = mistInvoiceWriteoffMinor(invoice || row);
    writtenOff = writtenOffMinor / 100;
  } catch (err) {
    writtenOffMinor = null;
    writtenOff = null;
    writeoffError = err instanceof Error && err.message.trim() ? err.message : '数据待核对';
  }
  const amountMinor = exactSignedMinor(row.amount);
  const openMinor = exactSignedMinor(row.open);
  const unexplained = row.draft || row.state === 'void' || row.state === 'pending' || writtenOffMinor === null
    ? 0
    : (amountMinor !== null && openMinor !== null && cashMinor !== null && creditMinor !== null && chargedMinor !== null
      && Number.isSafeInteger(amountMinor - cashMinor - creditMinor - chargedMinor - writtenOffMinor - openMinor)
        ? (amountMinor - cashMinor - creditMinor - chargedMinor - writtenOffMinor - openMinor) / 100
        : NaN);
  return { allocations, credits, cash, credit, bankCharges, charged, writtenOff, writeoffError, unexplained };
}
const PROMISE_LABEL = { pending: '待兑现', kept: '已兑现', broken: '承诺未兑现', settled: '已结清', voided: '已作废', needsReview: '同刻回款待核对' } as const;
const localNow = () => businessInputValue();
export function invoiceCustomerId(state: MistState | null, row: Pick<MistInvoice, 'orderId' | 'devId' | 'customerId'>) { return row.customerId ? row.customerId : row.devId ? state?.devs.find(d => d.id === row.devId)?.customerId : state?.orders.find(o => o.id === row.orderId)?.customerId; }
/** 催收摘要（列表用）：已催次数与最近承诺。 */
export function collectionSummary(state: MistState | null, row: InvoiceLedgerRow, today: string) {
  if (!state || row.state !== 'open') return '';
  const c = invoiceCollectionStatus(state, row.id, today);
  return [c.count ? ui`已催 ${c.count} 次` : '', c.promise ? ui`承诺 ${c.promise.date} ${uiText(PROMISE_LABEL[c.promise.state])}` : ''].filter(Boolean).join(' · ');
}
export function InvoicePage() {
  const locale = useInterfaceLanguage();
  const w = useMistWorkspace(), session = useMistSession(), { route, go } = useNav(), scope = useRouteScope();
  const rows = invoiceLedgerRows(w.state).filter(row=>!route.customerId||invoiceCustomerId(w.state,row)===route.customerId), [selected, setSelected] = React.useState(route.id || '');
  const [tab, setTab] = React.useState<'ar' | 'ap'>('ar'), [query, setQuery] = React.useState(''), [currency, setCurrency] = React.useState('all'), [status, setStatus] = React.useState<Status>('all'), [age, setAge] = React.useState<string>('all');
  const [fileError, setFileError] = useRouteDraft('');
  const [dialog, setDialog] = useRouteDraft<InvoiceEditorSpec | null>(null);
  // CI 签发只形成待确认应收；确认 / 驳回由财务应收写权限执行，服务端同样校验。
  const canConfirm = session.hasPermission('invoices:write' as any), canReconcile = session.hasPermission('invoices:reconcile' as any), canWriteoff = session.hasPermission('invoices:approve:writeoff' as any);
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomersRef = React.useRef(canReadCustomers);
  canReadCustomersRef.current = canReadCustomers;
  const prevCanReadCustomersRef = React.useRef(canReadCustomers);
  const hiddenSections = React.useMemo(() => new Set(w.workspace?.access?.hidden?.map(section => section.key) ?? []), [w.workspace?.access?.hidden]);
  const hiddenCounterparties = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskInvoiceText = React.useCallback(
    (raw?: string) => (raw && hiddenCounterparties.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterparties) : (raw || '')),
    [hiddenCounterparties],
  );
  const stripInvoiceSearch = React.useCallback(
    (raw?: string) => stripHiddenCounterpartyNames(raw, hiddenCounterparties, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenCounterparties, canReadCustomers, canReadSuppliers],
  );
  const displayCustomer = (name?: string) => canReadCustomers ? (name || '') : (name ? uiText('已隐藏') : '');
  const canOpenView = (view: View) => (session.canAccessView ? session.canAccessView(view) : true);
  const canVouchers = canOpenView(View.PaymentVouchers), canDev = canOpenView(View.Development), canSamples = canOpenView(View.Samples), canCrm = canOpenView(View.CRM), canOrders = canOpenView(View.Orders), canDocCenter = canOpenView(View.DocumentCenter), canShipments = canOpenView(View.Shipments), canClaims = canOpenView(View.Claims), canProcurement = canOpenView(View.Procurement);
  const canReadPayables = canVouchers && session.hasPermission('vouchers:read' as any) && !hiddenSections.has('payables');
  const activeTab: 'ar' | 'ap' = canReadPayables ? tab : 'ar';
  const wRef = React.useRef(w);
  wRef.current = w;
  const readLiveRevision = () => {
    const cur = wRef.current;
    const fromGetter = validRevision(cur.getLiveRevision?.());
    const fromProp = validRevision(cur.workspace?.revision);
    if (fromGetter !== undefined && fromProp !== undefined) return Math.max(fromGetter, fromProp);
    return fromGetter ?? fromProp;
  };
  const liveWorkspace=React.useRef({state:w.state,workspaceId:w.workspace?.id,revision:readLiveRevision()});liveWorkspace.current={state:w.state,workspaceId:w.workspace?.id,revision:readLiveRevision()};
  const locked = w.saving || !!w.pending || !!w.pendingCreate;
  const workspaceId=w.workspace?.id||'',activeWorkspace=React.useRef(workspaceId);activeWorkspace.current=workspaceId;
  React.useEffect(()=>{setFileError('');setQuery('');setCurrency('all');setAge('all');setStatus(route.section==='open'||route.section==='overdue'||route.section==='pending'?route.section:'all');},[workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { setSelected(route.id || ''); if (route.id) setTab('ar'); }, [route.id, w.workspace?.id]);
  React.useEffect(() => { setTab(route.section === 'payables' && canReadPayables ? 'ap' : 'ar'); if (route.section === 'open') setStatus('open'); else if (route.section === 'overdue') setStatus('overdue'); else if (route.section === 'pending') setStatus('pending'); else setStatus('all'); }, [route.section, canReadPayables]);
  const currencies = [...new Set(rows.filter(r => r.currency).map(r => r.currency))].sort(), today = todayIso();
  const shown = rows.filter(r => { const a = invoiceAge(r.due, today), source = invoiceSource(w.state, r); return (currency === 'all' || r.currency === currency) && (status === 'all' || status === 'overdue' ? status !== 'overdue' || r.state === 'open' && (a.days || 0) > 0 : r.state === status) && (age === 'all' || r.state === 'open' && a.group === age) && (!query.trim() || `${r.code} ${stripInvoiceSearch(invoiceExternalRef(r))} ${r.order} ${canReadCustomers ? stripInvoiceSearch(r.customer) : ''} ${r.currency} ${source.document?.number || ''}`.toLowerCase().includes(query.trim().toLowerCase())); }).sort((a, b) => Number(a.state !== 'pending') - Number(b.state !== 'pending') || Number(a.state !== 'open') - Number(b.state !== 'open') || (a.due || '9999').localeCompare(b.due || '9999') || a.code.localeCompare(b.code));
  const [page, setPage] = React.useState(1);
  const scopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${workspaceId}`;
  const prevScopeKeyRef = React.useRef(scopeKey);
  React.useEffect(() => {
    if (prevScopeKeyRef.current !== scopeKey) {
      prevScopeKeyRef.current = scopeKey;
      setDialog(null);
    }
  }, [scopeKey, setDialog]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([scopeKey, route.customerId || '', route.section || '', query, currency, status, age]);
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
  const pagedShown = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const current = rows.find(r => r.id === selected), missing = !!selected && !current && !w.loading;
  const pendingRows = rows.filter(r => r.state === 'pending'), open = rows.filter(r => r.state === 'open'), overdue = open.filter(r => { const days = invoiceAge(r.due, today).days; return typeof days === 'number' && days > 0; }), totals = financeCurrencyTotals(open.map(r => ({ currency: r.currency, amount: r.open }))), overdueTotals = financeCurrencyTotals(overdue.map(r => ({ currency: r.currency, amount: r.open })));
  const payableOpen = canReadPayables && w.state ? supplierPayableSummary(w.state, platformBusinessDate(businessNow())).filter(r => r.open > 0) : [];
  const payableTotals = canReadPayables ? financeCurrencyTotals(payableOpen.map(r => ({ currency: r.currency, amount: r.open }))) : [];
  const totalsText = (values: typeof totals) => values.map(t => money(t.amount, t.currency)).join(' · ') || uiText('暂无未结金额');
  const listContext={...(route.section?{section:route.section}:{}),...(route.customerId?{customerId:route.customerId}:{})};
  const pick = (id: string) => { setSelected(id); go('invoices', id, listContext); }, back = () => { setSelected(''); go('invoices',undefined,listContext); };
  const columns: Column<InvoiceLedgerRow>[] = [
    { key: 'code', header: '票据 / 对方', width: 'minmax(160px,1.5fr)', render: r => { const extRef = maskInvoiceText(invoiceExternalRef(r)); return <ObjectCell name={<span className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}><Mono>{r.code}</Mono>{extRef && <Pill tone="neutral" plain><Mono>{extRef}</Mono></Pill>}</span>} meta={displayCustomer(r.customer)} />; } },
    { key: 'source', header: '来源', width: 'minmax(110px,1fr)', hideOnMobile: true, render: r => <ObjectCell name={<Mono>{r.order}</Mono>} meta={uiText(invoiceSource(w.state, r).label)} /> },
    { key: 'amount', header: '原币票面', width: '130px', align: 'right', render: r => <span className="mist-num">{money(r.amount, r.currency)}</span> },
    { key: 'open', header: '未收余额', width: '130px', align: 'right', render: r => r.draft ? uiText('未形成应收') : r.state === 'pending' ? uiText('待财务确认') : <span className="mist-num">{money(r.open, r.currency)}</span> },
    { key: 'due', header: '到期 / 账龄 / 催收', width: 'minmax(128px,1.1fr)', hideOnMobile: true, render: r => <ObjectCell name={invoiceDueLabel(r)} meta={r.state === 'open' ? [uiText(ageLabels[invoiceAge(r.due, today).group]), collectionSummary(w.state, r, today)].filter(Boolean).join(' · ') : '—'} /> },
    { key: 'state', header: '状态', width: 'minmax(120px,auto)', render: r => <Pill tone={r.state === 'void' ? 'bad' : r.state === 'settled' ? 'ok' : r.state === 'pending' ? 'accent' : r.state === 'open' && (invoiceAge(r.due, today).days || 0) > 0 ? 'warn' : 'neutral'}>{uiText(labels[r.state])}</Pill> },
  ];
  const exportRows = () => downloadModuleCsv(sanitizeExportFilename(`${uiText('应收票据当前台账')}.csv`, '应收票据当前台账.csv'), ['票据', '对方', '来源订单', '来源类型', '票面金额', '币种', '到账核销', '贷项抵扣', '银行扣费', '核销调整', '未收余额', '待核对差额', '到期', '账龄', '状态', '账期依据', '客户验收日'].map(uiText), shown.map(r => { const f = invoiceFinancialFacts(w.state, r); return [r.draft ? uiText(r.code) : r.code, displayCustomer(r.customer), r.order, uiText(invoiceSource(w.state, r).label), r.amount, r.currency, r.draft ? '' : f.cash, r.draft ? '' : f.credit, r.draft ? '' : f.charged, r.draft ? '' : (f.writtenOff ?? ''), r.draft ? '' : r.open, r.draft ? '' : (f.writtenOff === null ? uiText('数据待核对') : f.unexplained), r.due, r.state === 'open' ? uiText(ageLabels[invoiceAge(r.due, today).group]) : '', uiText(labels[r.state]), maskInvoiceText(r.receivableDueCondition?.terms), r.dueConfirmation?.acceptanceDate || '']; }));
  const canInvoice = session.hasPermission('invoices:write' as any);
  const canCollect = session.hasPermission('relations:write' as any), customerId = current ? invoiceCustomerId(w.state, current) : undefined;
  const manageableCustomerIds = w.workspace?.access?.manageableCustomerIds;
  const teamViews = w.workspace?.access?.teamViews;
  const meId = session.user?.id || '';
  const isInvoiceWritable = React.useCallback(
    (inv: InvoiceLedgerRow | null | undefined) => {
      if (!inv) return false;
      if (!w.state || !Array.isArray(manageableCustomerIds)) return true;
      const invCustId = invoiceCustomerId(w.state, inv);
      if (inv.opening && !inv.orderId && !inv.devId && !inv.sampleRequestId) {
        return Boolean(invCustId && manageableCustomerIds.includes(invCustId));
      }
      if (invCustId && manageableCustomerIds.includes(invCustId)) return true;
      const inTeamViews = (kind: string, id?: string) =>
        Boolean(id && Object.values(teamViews ?? {}).some(refs => refs?.some(r => r.kind === kind && r.id === id)));
      const collabOpps = (w.state.crm?.opportunities ?? []).filter(
        o => (Boolean(meId) && o.ownerId === meId) || inTeamViews('opportunity', o.id),
      );
      const isDevWritable = (devId?: string) => {
        if (!devId) return false;
        const dev = w.state?.devs?.find(d => d.id === devId);
        if (!dev) return false;
        if (dev.customerId && manageableCustomerIds.includes(dev.customerId)) return true;
        if (meId && dev.ownerId === meId) return true;
        if (inTeamViews('development', dev.id)) return true;
        return collabOpps.some(o => (o.devIds ?? []).includes(dev.id));
      };
      if (inv.sampleRequestId) {
        const sr = (w.state.sampleRequests ?? []).find(r => r.id === inv.sampleRequestId);
        if (!sr) return false;
        return Boolean(
          (sr.customerId && manageableCustomerIds.includes(sr.customerId))
          || (meId && sr.requesterId === meId)
          || (sr.orderId && isOrderWritableInScope(w.state.orders.find(o => o.id === sr.orderId), w.state, w.workspace?.access, meId)),
        );
      }
      if (inv.devId) return isDevWritable(inv.devId);
      if (inv.orderId) return isOrderWritableInScope(w.state.orders.find(o => o.id === inv.orderId), w.state, w.workspace?.access, meId);
      return Boolean(invCustId && manageableCustomerIds.includes(invCustId));
    },
    [manageableCustomerIds, meId, teamViews, w.state, w.workspace?.access],
  );
  const currentInvoiceWritable = React.useMemo(() => isInvoiceWritable(current), [current, isInvoiceWritable]);
  const collectionOutOfScope = !currentInvoiceWritable;
  const customerArchived = Boolean(customerId && (w.state?.market?.relations || []).some(r => r.customerId === customerId && r.status === 'archived'));
  const isPermAllowed = React.useCallback((perm?: InvoiceEditorSpec['requiredPerm']) => {
    if (!perm) return true;
    return perm === 'invoice' ? canInvoice
      : perm === 'reconcile' ? canReconcile
      : perm === 'writeoff' ? canWriteoff
      : canCollect;
  }, [canInvoice, canReconcile, canWriteoff, canCollect]);
  const permAllowedRef = React.useRef(isPermAllowed);
  permAllowedRef.current = isPermAllowed;
  const scopeEpochRef = React.useRef(0);
  const prevInvoiceScopeRef = React.useRef(scopeKey);
  if (prevInvoiceScopeRef.current !== scopeKey) {
    prevInvoiceScopeRef.current = scopeKey;
    scopeEpochRef.current += 1;
  }
  type RevisionBox = { current: number | undefined };
  const ownSubmitRef = React.useRef(false);
  const runWithOpenRevision = async (
    command: MistCommand,
    openRevision: RevisionBox | number | undefined,
    perm?: InvoiceEditorSpec['requiredPerm'],
    boundScope = scopeKey,
    boundEpoch = scopeEpochRef.current,
  ) => {
    if (prevInvoiceScopeRef.current !== boundScope || scopeEpochRef.current !== boundEpoch) {
      throw new Error('当前上下文已切换，请重新打开后操作');
    }
    if (perm && !permAllowedRef.current(perm)) {
      throw new Error('当前账号没有该票据操作权限');
    }
    const box: RevisionBox | null = typeof openRevision === 'object' && openRevision !== null ? openRevision : null;
    const rev = validRevision(box ? box.current : openRevision);
    ownSubmitRef.current = true;
    try {
      return await (rev !== undefined ? w.run(command, { expectedRevision: rev }) : w.run(command));
    } catch (err) {
      if (box && isRevisionConflictError(err) && prevInvoiceScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch) {
        const refreshed = readLiveRevision();
        if (refreshed !== undefined) box.current = refreshed;
      }
      throw err;
    } finally {
      ownSubmitRef.current = false;
    }
  };
  const voidOpeningSpec = (row: InvoiceLedgerRow): InvoiceEditorSpec => { const openRevision: RevisionBox = { current: readLiveRevision() }; const bScope = scopeKey, bEpoch = scopeEpochRef.current; return { requiredPerm: 'invoice', title: '作废期初应收', submitLabel: '作废此条', description: `${row.code} · ${displayCustomer(row.customer)} · ${money(row.amount, row.currency)}。作废后不再计入应收余额。`,
    fields: [{ key: 'reason', label: '作废原因', type: 'textarea', required: true }], initialValues: { reason: '' },
    submit: v => runWithOpenRevision({ type: 'opening.receivable.void', payload: { invoiceId: row.id, reason: String(v.reason ?? '').trim() } }, openRevision, 'invoice', bScope, bEpoch) }; };
  const rejectSpec = (row: InvoiceLedgerRow): InvoiceEditorSpec => { const openRevision: RevisionBox = { current: readLiveRevision() }; const bScope = scopeKey, bEpoch = scopeEpochRef.current; return { requiredPerm: 'invoice', title: row.devId ? '驳回开发应收' : row.sampleRequestId ? '驳回样品费应收' : '驳回 CI 应收', submitLabel: '驳回并退回更正', description: `${row.code} · ${money(row.amount, row.currency)}`,
    fields: [{ key: 'reason', label: '驳回原因', type: 'textarea', required: true }], initialValues: { reason: '' },
    submit: v => runWithOpenRevision({ type: 'finance.receivable.reject', payload: { invoiceId: row.id, reason: String(v.reason ?? '').trim() } }, openRevision, 'invoice', bScope, bEpoch) }; };
  const confirmSpec=(row:InvoiceLedgerRow):InvoiceEditorSpec=>{const openRevision:RevisionBox={current:readLiveRevision()};const bScope=scopeKey,bEpoch=scopeEpochRef.current;return{requiredPerm:'invoice',title:`确认应收 · ${row.code}`,submitLabel:'确认应收',description:row.receivableDueCondition?`${money(row.amount,row.currency)} · ${maskInvoiceText(row.receivableDueCondition.terms)}，到期日另行核对。`:`${money(row.amount,row.currency)}，到期 ${row.due}。确认后计入应收余额、账龄和报表，并可核销。`,fields:[{key:'note',label:'确认备注 / 依据',type:'textarea',required:false}],initialValues:{note:''},submit:v=>{const note=String(v.note??'').trim();return runWithOpenRevision({type:'finance.receivable.confirm',payload:{invoiceId:row.id,...(note?{note}:{})}},openRevision,'invoice',bScope,bEpoch);}};};
  const dueSpec=(row:InvoiceLedgerRow):InvoiceEditorSpec=>{
    const source=dueSourceBasis(w.state,row.id),sourceWorkspaceId=w.workspace?.id,correction=!!row.dueConfirmation;
    const openRevision:RevisionBox={current:readLiveRevision()};
    const bScope=scopeKey,bEpoch=scopeEpochRef.current;
    return {requiredPerm:'invoice',title:correction?ui`更正验收日 · ${row.code}`:ui`核对账期 · ${row.code}`,submitLabel:correction?'保存更正':'核对账期',description:`${maskInvoiceText(row.receivableDueCondition!.terms)} · 签收 ${invoiceWhen(dueDeliveryAt(w.state,row))}`,fields:[{key:'acceptanceDate',label:'客户验收日',type:'date',required:true},{key:'acceptanceBasis',label:'验收依据',type:'textarea',required:true},...(correction?[{key:'reason',label:'更正原因',type:'textarea' as const,required:true}]:[])],initialValues:{acceptanceDate:row.dueConfirmation?.acceptanceDate||'',acceptanceBasis:'',reason:''},submit:async v=>{
      if(prevInvoiceScopeRef.current!==bScope||scopeEpochRef.current!==bEpoch)throw new Error('当前上下文已切换，请重新打开后操作');
      if(!permAllowedRef.current('invoice'))throw new Error('当前账号没有该票据操作权限');
      const checked=liveWorkspace.current,checkedRev=openRevision.current??readLiveRevision()??checked.revision;if(!checked.state||!checked.workspaceId||typeof checkedRev!=='number'||!Number.isSafeInteger(checkedRev)||checkedRev<0)throw new Error('账期资料未读取，请重新打开后核对');
      if(checked.workspaceId!==sourceWorkspaceId||dueSourceBasis(checked.state,row.id)!==source)throw new Error('账期来源已更新，请重新打开后核对');
      openRevision.current=checkedRev;
      return runWithOpenRevision({type:'finance.receivable.due',payload:{invoiceId:row.id,acceptanceDate:String(v.acceptanceDate||''),acceptanceBasis:String(v.acceptanceBasis||'').trim(),...(correction?{reason:String(v.reason||'').trim()}:{})}},openRevision,'invoice',bScope,bEpoch);
    }};
  };
  React.useEffect(() => {
    const hadCustomers = prevCanReadCustomersRef.current;
    prevCanReadCustomersRef.current = canReadCustomers;
    if (ownSubmitRef.current) return;
    if (hadCustomers && !canReadCustomers && dialog?.requiredPerm === 'collect') {
      setDialog(null);
      return;
    }
    if (!dialog?.requiredPerm) return;
    if (!isPermAllowed(dialog.requiredPerm) || (current && !currentInvoiceWritable)) setDialog(null);
  }, [dialog, isPermAllowed, current, currentInvoiceWritable, canReadCustomers, w.saving, setDialog]);
  const collection = current && w.state ? invoiceCollectionStatus(w.state, current.id, today) : null;
  const collectionRows: CrmFollowUp[] = current ? (w.state?.crm?.followUps || []).filter(f => f.link?.kind === 'invoice' && f.link.id === current.id).sort((a, b) => b.at.localeCompare(a.at)) : [];
  // 收汇银行扣费：客户汇款被中间行 / 收款行扣费造成的小额短收，须已把该笔到账核销到本票；单票累计不超过上限，更大的短收走贷项或索赔。
  const parseBoundedMoneyMinor = (raw: unknown, max: number, label: string): number => {
    const str = String(raw ?? '').trim();
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(str)) throw new Error(`${label}须为大于 0 的有效数字（最多两位小数）`);
    const minor = mistMoneyMinor(Number(str));
    if (!(minor > 0)) throw new Error(`${label}须大于 0`);
    const maxMinor = mistMoneyMinor(max);
    if (minor > maxMinor) throw new Error(`${label}不能超过当前可用上限 ${max}`);
    return minor;
  };
  const chargeSpec = (row: InvoiceLedgerRow, receipts: Array<{ id: string; label: string }>, left: number): InvoiceEditorSpec => {
    const openRevision: RevisionBox = { current: readLiveRevision() };
    const bScope = scopeKey, bEpoch = scopeEpochRef.current;
    const maxCharge = Math.max(0, Math.min(row.open, left));
    return {
    requiredPerm: 'reconcile',
    title: `登记银行扣费 · ${row.code}`, submitLabel: '登记扣费', description: `未收 ${money(row.open, row.currency)} · 本票还可登记扣费 ${money(left, row.currency)}`,
    initialValues: { receiptId: receipts[0]?.id || '', amount: String(maxCharge), reason: '' },
    fields: [{ key: 'receiptId', label: '被扣费的到账', type: 'select', required: true, options: receipts.map(x => ({ value: x.id, label: x.label, preserveLabel: true })) }, { key: 'amount', label: `扣费金额（${row.currency}）`, type: 'number', min: 0.01, max: maxCharge, step: '0.01', required: true },
      { key: 'reason', label: '扣费依据', type: 'textarea', required: true, hint: '如：中转行扣费 30 USD，见银行入账通知' }],
    submit: v => {
      const minor = parseBoundedMoneyMinor(v.amount, maxCharge, '扣费金额');
      return runWithOpenRevision({ type: 'finance.receivable.bankCharge', payload: { invoiceId: row.id, receiptId: String(v.receiptId ?? ''), amount: minor / 100, reason: String(v.reason ?? '') } }, openRevision, 'reconcile', bScope, bEpoch);
    },
    };
  };
  const reverseChargeSpec = (row: InvoiceLedgerRow, chargeId: string): InvoiceEditorSpec => {
    const openRevision: RevisionBox = { current: readLiveRevision() };
    const bScope = scopeKey, bEpoch = scopeEpochRef.current;
    return {
    requiredPerm: 'reconcile',
    title: `冲回银行扣费 · ${row.code}`, submitLabel: '冲回', submitVariant: 'danger', description: '原记录保留，发票未收按冲回金额恢复。',
    initialValues: { reason: '' }, fields: [{ key: 'reason', label: '冲回原因', type: 'textarea', required: true }],
    submit: v => runWithOpenRevision({ type: 'finance.receivable.bankCharge.reverse', payload: { invoiceId: row.id, chargeId, reason: String(v.reason ?? '') } }, openRevision, 'reconcile', bScope, bEpoch),
    };
  };
  const collectSpec = (row: InvoiceLedgerRow): InvoiceEditorSpec => { const openRevision: RevisionBox = { current: readLiveRevision() }; const bScope = scopeKey, bEpoch = scopeEpochRef.current; const ageState=invoiceAge(row.due,today),days=ageState.days||0; return { requiredPerm: 'collect', title: `登记催收 · ${row.code}`, submitLabel: '保存催收', description: ui`${displayCustomer(row.customer)} · 未收 ${money(row.open, row.currency)}${ageState.group==='unknown'?` · ${uiText('待核对账期')}`:days ? ` · ${ui`已逾期 ${days} 天`}` : ` · ${uiText('未逾期')}`}`,
    fields: [{ key: 'level', label: '催收级别', type: 'select', required: true, options: ([1, 2, 3] as CrmCollectionLevel[]).map(l => ({ value: String(l), label: CRM_COLLECTION_LEVEL_LABEL[l] })) },
      { key: 'method', label: '方式', type: 'select', required: true, options: Object.entries(CRM_METHOD_LABEL).map(([value, label]) => ({ value, label })) },
      { key: 'at', label: '实际时间', type: 'datetime-local', required: true, validate: v => { const s = String(v ?? '').trim(); return s && parseStrictBusinessInstant(s) === null ? '请填写有效的跟进时间' : undefined; } }, { key: 'content', label: '沟通内容', type: 'textarea', required: true },
      { key: 'promisedDate', label: '客户承诺付款日', type: 'date', hint: '无承诺留空' }, { key: 'promisedAmount', label: `承诺金额（${row.currency}）`, type: 'text', hint: '不超过当前未收' },
      { key: 'nextDate', label: '下次跟进日', type: 'date', hint: '填写后生成催收待办' }],
    initialValues: { level: days > 60 ? '3' : days > 0 ? '2' : '1', method: 'email', at: localNow(), content: '', promisedDate: '', promisedAmount: '', nextDate: '' },
    submit: v => {
      if (!permAllowedRef.current('collect')) throw new Error('当前账号没有催收登记权限');
      let atIso = '';
      try { atIso = businessInputInstant(String(v.at ?? '').trim()); } catch { throw new Error('请填写有效的跟进时间'); }
      const atMs = Date.parse(atIso);
      if (!Number.isFinite(atMs) || atMs > businessNow().getTime() + 5 * 60 * 1000) {
        throw new Error('实际跟进时间不能晚于当前时间');
      }
      const curDay = platformBusinessDate(businessNow());
      const promisedDate = String(v.promisedDate ?? '').trim();
      const promisedAmount = String(v.promisedAmount ?? '').trim();
      if (Boolean(promisedDate) !== Boolean(promisedAmount)) {
        throw new Error('客户承诺付款日与承诺金额须同时填写或同时留空');
      }
      if (promisedDate) {
        if (!isCalendarDay(promisedDate)) throw new Error('请填写有效的客户承诺付款日');
        if (promisedDate < curDay) throw new Error('客户承诺付款日不能早于今天');
        parseBoundedMoneyMinor(promisedAmount, row.open, '承诺金额');
      }
      const nextDate = String(v.nextDate ?? '').trim();
      if (nextDate && (!isCalendarDay(nextDate) || nextDate < curDay)) {
        throw new Error('下次跟进日须为有效日期且不能早于今天');
      }
      return runWithOpenRevision({ type: 'crm.followUp.save', payload: { customerId: customerId || '', method: String(v.method) as CrmFollowUp['method'], content: String(v.content ?? ''), at: atIso, nextDate, link: { kind: 'invoice', id: row.id }, collection: { level: Number(v.level) as CrmCollectionLevel, promisedDate, promisedAmount } } }, openRevision, 'collect', bScope, bEpoch);
    } }; };
  const source = current ? invoiceSource(w.state, current) : null, facts = current ? invoiceFinancialFacts(w.state, current) : null, document = source?.document;
  const reviewedAdjustment = current ? adjustmentSource(w.state, current.id) : null;
  const adjustmentRevisionRef = React.useRef<number | undefined>(undefined);
  React.useLayoutEffect(() => {
    adjustmentRevisionRef.current = readLiveRevision();
  }, [current?.id, scopeKey, w.workspace?.revision]);
  async function runAdjustment(command: Extract<MistCommand, { type: 'finance.receivable.writeoff' | 'finance.receivable.writeoff.reverse' }>, options?: { signature?: { svg: string } }) {
    const neededPerm: InvoiceDialogPerm =
      command.type === 'finance.receivable.writeoff' && command.payload.kind === 'difference'
        ? 'reconcile'
        : 'writeoff';
    if (!permAllowedRef.current(neededPerm)) {
      throw new Error(neededPerm === 'reconcile' ? '当前账号没有核销权限' : '当前账号没有核销调整权限');
    }
    const latest = liveWorkspace.current;
    const liveRev = readLiveRevision() ?? latest.revision;
    const latestRev = adjustmentRevisionRef.current !== undefined && liveRev !== undefined ? Math.max(adjustmentRevisionRef.current, liveRev) : (liveRev ?? adjustmentRevisionRef.current);
    if (!reviewedAdjustment || latest.workspaceId !== workspaceId || typeof latestRev !== 'number' ||
        !Number.isSafeInteger(latestRev) || latestRev < 0 || adjustmentSource(latest.state, command.payload.invoiceId) !== reviewedAdjustment) {
      throw new Error('应收资料已更新，请重新打开后核对');
    }
    ownSubmitRef.current = true;
    try {
      const receipt = await w.run(command, { ...options, expectedRevision: latestRev });
      const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
      if (nextRev !== undefined) adjustmentRevisionRef.current = nextRev;
      return receipt;
    } catch (err) {
      if (isRevisionConflictError(err)) {
        const refreshed = readLiveRevision();
        if (refreshed !== undefined) adjustmentRevisionRef.current = refreshed;
      }
      throw err;
    } finally {
      ownSubmitRef.current = false;
    }
  }
  const order = w.state?.orders.find(o => o.id === current?.orderId), shipment = w.state?.fulfillment.shipments.find(s => s.id === document?.shipmentId), devRecord = source?.devId ? w.state?.devs.find(d => d.id === source.devId) : undefined;
  const sampleRequest = current?.sampleRequestId && w.state?.sampleRequests?.find(r => r.id === current.sampleRequestId && r.customerId === current.customerId);
  const events = visibleEntityEvents(
    w.state,
    e => (e.entityType === 'invoice' && e.entityId === current?.id) || (!!document && e.entityType === 'document' && e.entityId === document.id),
    { canReadCustomers, canReadSuppliers },
  ).sort((a, b) => b.at.localeCompare(a.at));
  if(!w.state)return <MistPage><PageHeader eyebrow={uiText('财务与成本 · 票据')} title={uiText('发票管理')} actions={<Button icon={RefreshCw} disabled={w.loading} onClick={()=>void w.refresh()}>{uiText('刷新')}</Button>}/>{w.error&&<FailureNotice title={'票据读取未完成'} detail={w.error} retry={()=>void w.refresh()}/>}<EmptyState title={uiText(w.loading?'正在读取票据':'票据未读取')} compact/></MistPage>;
  return <MistPage>
    <PageHeader eyebrow={uiText("财务与成本 · 票据")} title={current ? <span>{current.code}</span> : uiText('发票管理')} actions={current ? <Button icon={ArrowLeft} onClick={back}>{uiText("返回发票台账")}</Button> : <>{activeTab === 'ar' && (canInvoice || w.saving) && <span data-ai-guide="invoices.import" data-ai-guide-label={uiText("导入期初应收")} style={{ display: 'inline-flex' }}><BaseDataImportButton kind="openingReceivable" label={uiText("导入期初应收")} disabled={locked} /></span>}<Button icon={Download} disabled={activeTab !== 'ar' || w.loading} data-ai-guide="invoices.export" data-ai-guide-label={uiText("导出当前台账 CSV")} onClick={exportRows}>{uiText("导出当前台账 CSV")}</Button><Button icon={RefreshCw} disabled={w.loading || w.saving} onClick={() => void w.refresh()}>{uiText("刷新")}</Button></>} />
    {w.error && <FailureNotice title={"票据读取未完成"} detail={w.error} retry={() => void w.refresh()} />}
    <AccessHiddenNotice keys={['receivables','receipts','payments']} />
    {!MIST_FINANCE_WRITE_PERMISSIONS.some(scope=>session.hasPermission(scope as any)) && <Banner variant="status" title={uiText("财务结果只读")} />}
    {missing && <Banner tone="warn" title={uiText("未找到指定票据")} actions={<Button onClick={back}>{uiText("返回台账")}</Button>} />}
    {current && facts ? <div className="mist-col" data-module-detail>
      <Card><div className="mist-card-body mist-col"><Pill tone={current.state === 'void' ? 'bad' : current.state === 'settled' ? 'ok' : current.state === 'pending' ? 'accent' : 'neutral'}>{uiText(labels[current.state])}</Pill>

        {current.state === 'pending' && canConfirm && currentInvoiceWritable && <ActionBar busy={locked} actions={[{ label: '确认应收', icon: ShieldCheck, primary: true, guideKey: 'invoices.confirm', sensitive: false, onClick:()=>setDialog(confirmSpec(current)) }, { label: current.devId || current.sampleRequestId ? '驳回发票' : '驳回 CI', sensitive: false, onClick: () => setDialog(rejectSpec(current)) }]} />}
        {current.receivableDueCondition?.kind==='deliveryAcceptance'&&current.state!=='void'&&canConfirm&&currentInvoiceWritable&&<ActionBar busy={locked} actions={[{label:current.dueConfirmation?'更正验收日':'核对账期',primary:current.state!=='pending'&&!current.dueConfirmation,reason:current.receivableDueSource&&!current.receivableDueSource.sourceCurrent?'账期来源不可用，请核对原CI':!dueDeliveryAt(w.state,current)?'待客户签收后核对验收资料':false,onClick:()=>setDialog(dueSpec(current))}]} />}
        {current.draft && <Banner tone="warn" title={uiText("历史独立草稿只读")}>{uiText("未签发，未形成应收。")}</Banner>}
        {source?.problem && <Banner tone="warn" title={uiText("单据关联待核对")}>{uiText(source.problem)}</Banner>}
        {facts.writeoffError && <Banner tone="bad" title={uiText("数据待核对")}>{uiText(facts.writeoffError)}</Banner>}
        {facts.unexplained !== 0 && <Banner tone="warn" title={uiText("票款明细待核对")}>{ui`票款明细相差 ${money(facts.unexplained, current.currency)}，请核对原始记录。`}</Banner>}
        <Facts items={[{ label: '对方', value: displayCustomer(current.customer) }, ...(invoiceExternalRef(current) ? [{ label: uiText('外部发票号'), value: <Mono>{maskInvoiceText(invoiceExternalRef(current))}</Mono> }] : []), { label: '准确来源', value: uiText(source?.label || '未找到') }, { label: current.devId ? '来源开发案' : current.sampleRequestId ? '来源索样单' : '来源订单', value: current.order }, { label: '原币票面', value: money(current.amount, current.currency) }, { label: '实际到账核销', value: current.draft ? uiText('未形成应收') : money(facts.cash, current.currency) }, { label: '贷项抵扣', value: current.draft ? '—' : money(facts.credit, current.currency) }, { label: '银行扣费', value: current.draft ? '—' : money(facts.charged, current.currency) }, { label: '核销调整', value: current.draft ? '—' : facts.writtenOff === null ? uiText('数据待核对') : money(facts.writtenOff, current.currency) }, { label: '当前未收', value: current.draft ? uiText('未形成应收') : current.state === 'pending' ? uiText('待财务确认') : money(current.open, current.currency) }, { label: '到期 / 账龄', value: `${invoiceDueLabel(current)} · ${uiText(current.state === 'open' ? ageLabels[invoiceAge(current.due, today).group] : '不计当前未结账龄')}` }]} />
        <ActionBar busy={locked} actions={[{ label: '收款与核销', guideKey: 'invoices.reconcile', hidden: !canVouchers || !currentInvoiceWritable, onClick: () => go('payment-vouchers', undefined, {section:'invoice:'+current.id}), primary: current.state!=='pending'&&!(current.receivableDueCondition?.kind==='deliveryAcceptance'&&!current.dueConfirmation), reason: current.draft ? '历史草稿未形成应收' : current.state === 'pending' ? '应收待财务确认，确认前不能登记收款核销' : current.state === 'void' ? '已作废票据不可新增核销' : false }, source?.devId ? { label: '来源开发案', hidden: !canDev, onClick: () => go('development/detail', source.devId), reason: !devRecord && '来源开发案不可见' } : current.sampleRequestId ? { label: '来源索样单', hidden: !canSamples, onClick: () => sampleRequest && go('samples', sampleRequest.id, { section: 'requests' }), reason: (!sampleRequest || !session.hasPermission('products:read')) && '来源索样单不可见' } : current.opening ? { label: '客户档案', hidden: !canCrm, onClick: () => go('crm', current.customerId, { customerId: current.customerId }), reason: !current.customerId && '未记录客户' } : { label: '来源订单', hidden: !canOrders, onClick: () => go('orders/detail', current.orderId), reason: !order && '准确来源订单不可见' }, ...(!current.devId && !current.sampleRequestId ? [{ label: '来源 CI / 作废回程', hidden: !canDocCenter, onClick: () => go('document-center', document?.id), reason: !document && (source?.problem || '没有准确 CI 关联，不能从票据号猜来源') }, { label: '来源出运', hidden: !canShipments, onClick: () => go('shipments', shipment?.id), reason: !shipment && '没有准确出运关联' }] : [])]} />
        {(current.devId || current.sampleRequestId) && !!current.fileIds?.length && <DetailBlock title={uiText('发票原件')}><RecordFiles ids={current.fileIds} /></DetailBlock>}
        {current.opening && <DetailBlock title={uiText("期初登记")}><Facts items={[{ label: '原票面金额', value: money(current.opening.originalAmount, current.currency) }, { label: '启用时未收', value: money(current.amount, current.currency) }, { label: '登记', value: `${current.opening.registeredBy} · ${Number.isFinite(Date.parse(current.opening.registeredAt)) ? businessDate(current.opening.registeredAt) : current.opening.registeredAt.slice(0, 10)}` }, ...(current.opening.note ? [{ label: '备注', value: maskInvoiceText(current.opening.note) }] : [])]} />{current.state !== 'void' && canInvoice && currentInvoiceWritable && <ActionBar busy={locked} actions={[{ label: '作废期初登记', sensitive: false, onClick: () => setDialog(voidOpeningSpec(current)), reason: facts.allocations.length ? '已有收款核销，须先冲回核销' : facts.credits.length ? '已有贷项抵扣' : uiText(openingAdjustmentVoidBlock(current)) }]} />}</DetailBlock>}
        {current.note && <DetailBlock title={uiText("历史草稿说明")}><p className="mist-note">{maskInvoiceText(current.note)}</p></DetailBlock>}
        {current.dueConfirmation&&<DetailBlock title={uiText('账期核对')}><Facts items={[{label:'客户验收日',value:current.dueConfirmation.acceptanceDate},{label:'应收到期日',value:current.due},{label:'核对人',value:current.dueConfirmation.actor},{label:'核对时间',value:invoiceWhen(current.dueConfirmation.at)}]}/><p>{maskInvoiceText(current.dueConfirmation.basis)}</p></DetailBlock>}
        {!!current.dueHistory?.length&&<RecordDisclosure title="账期核对历史"><div className="mist-col">{current.dueHistory.map((entry,index)=><div key={entry.at+':'+index}><Facts items={[{label:'客户验收日',value:entry.acceptanceDate},{label:'应收到期日',value:entry.due},{label:'核对人',value:entry.actor},{label:'核对时间',value:invoiceWhen(entry.at)},{label:'更正人',value:entry.replacedBy},{label:'更正时间',value:invoiceWhen(entry.replacedAt)}]}/><p>{maskInvoiceText(entry.basis)}</p><p>{maskInvoiceText(entry.replacementReason)}</p></div>)}</div></RecordDisclosure>}
        {(current.financeConfirmedAt || current.financeRejectedAt) && <DetailBlock title={uiText("财务确认")}><Facts items={current.financeRejectedAt ? [{ label: '结果', value: uiText('财务驳回') }, { label: '驳回时间', value: invoiceWhen(current.financeRejectedAt) }, { label: '经办', value: current.financeRejectedBy || uiText('未记录') }, { label: '驳回原因', value: maskInvoiceText(current.financeRejectReason) || uiText('未记录') }] : [{ label: '结果', value: uiText('已确认入账') }, { label: '确认时间', value: invoiceWhen(current.financeConfirmedAt) }, { label: '确认人', value: current.financeConfirmedBy || uiText('未记录') }]} />{current.financeRejectedAt && <span className="mist-note">{uiText(current.devId || current.sampleRequestId ? '已退回业务更正' : '已退回后勤更正')}</span>}</DetailBlock>}
        {current.voidedAt && <DetailBlock title={uiText("保留作废事实")}><Facts items={[{ label: '作废时间', value: businessWhen(current.voidedAt) }, { label: '经办', value: current.voidedBy || uiText('未记录') }, { label: '依据', value: maskInvoiceText(current.voidReason) || uiText('未记录') }]} /></DetailBlock>}
      </div></Card>
      {document && <Card><div className="mist-card-body mist-col"><DetailBlock title={uiText("准确 CI 来源与原件")}><Facts items={[{ label: 'CI 号', value: document.number }, { label: '单据状态', value: document.status === 'issued' ? uiText('已签发') : document.status === 'void' ? uiText('已作废') : uiText('草稿') }, { label: '签发时间', value: invoiceWhen(document.issuedAt) }, { label: '来源出运', value: shipment?.code || uiText('来源出运未找到') }]} /><p className="mist-note">{maskInvoiceText(document.content) || uiText('正文未记录')}</p>{fileError && <FailureNotice title={"原件读取失败"} detail={fileError} />}<div className="mist-row mist-module-actions">{document.fileIds.map(id => { const file = w.state?.files.find(f => f.id === id); return file ? <span key={id} className="mist-file-row"><FileName file={file} files={document.fileIds.map(x => w.state?.files.find(f => f.id === x))} formatName={maskInvoiceText} /><Button variant="quiet" onClick={() => { setFileError(''); void w.downloadFile({ ...file, name: maskInvoiceText(file.name) }).catch(e => { if (scope.isCurrent() && activeWorkspace.current===workspaceId) setFileError(e instanceof Error ? e.message : '原件读取失败'); }); }}>{uiText("下载")}</Button></span> : <span className="mist-note" key={id}>{uiText("原件不可见：")}{id}</span>; })}</div></DetailBlock></div></Card>}
      <Card><div className="mist-card-body mist-col"><DetailBlock title={uiText("到账核销记录")}>{facts.allocations.length ? facts.allocations.map(a => { const receipt = w.state?.receipts.find(r => r.id === a.receiptId); return <div className="mist-col" key={a.id}><div className="mist-row mist-module-actions"><Mono>{receipt?.code || uiText('来源到账未找到')}</Mono><span>{money(a.amount, a.currency)}</span>{canVouchers && <Button disabled={!receipt} onClick={() => go('payment-vouchers', a.receiptId, { section: 'records' })}>{uiText("查看到账流水")}</Button>}</div><span className="mist-note">{invoiceWhen(a.createdAt)} · {a.actor}{a.payerBasis ? ` · ${maskInvoiceText(a.payerBasis)}` : ''}</span></div>; }) : <EmptyState compact title={uiText("尚无到账核销")} />}</DetailBlock></div></Card>
      {(facts.bankCharges.length > 0 || (current.state === 'open' && facts.allocations.length > 0)) && (() => {
        const partialReceiptIds = new Set((w.state?.partialReceipts ?? []).map(r => r.id));
        const allocatedReceipts = facts.allocations
          .filter(a => !partialReceiptIds.has(a.receiptId))
          .map(a => w.state?.receipts.find(r => r.id === a.receiptId))
          .filter((r): r is NonNullable<typeof r> => !!r);
        const receipts = allocatedReceipts.filter(r => r.currency === current.currency)
          .filter((r, i, all) => all.findIndex(x => x.id === r.id) === i).map(r => ({ id: r.id, label: `${r.code || maskInvoiceText(r.ref)} · ${money(r.amount, r.currency)}` }));
        const hasCrossCurrencyOnly = !receipts.length && allocatedReceipts.some(r => r.currency !== current.currency);
        const left = Math.max(0, (Math.round(MIST_BANK_CHARGE_LIMIT * 100) - Math.round(facts.charged * 100)) / 100);
        return <Card><div className="mist-card-body mist-col"><DetailBlock title={uiText("银行扣费")}>
          {facts.bankCharges.length ? facts.bankCharges.map(c => { const receipt = w.state?.receipts.find(r => r.id === c.receiptId); const receiptPartial = partialReceiptIds.has(c.receiptId) || !receipt; return <div className="mist-col" key={c.id} data-bank-charge={c.id}>
            <div className="mist-row mist-module-actions"><Mono>{receipt?.code || maskInvoiceText(receipt?.ref) || uiText('来源到账未找到')}</Mono><span>{money(c.amount, c.currency)}</span>{c.reversed ? <Pill tone="neutral">{uiText('已冲回')}</Pill> : canReconcile && currentInvoiceWritable && !receiptPartial && <Button disabled={locked} data-ai-sensitive="false" onClick={() => setDialog(reverseChargeSpec(current, c.id))}>{uiText('冲回')}</Button>}</div>
            <span className="mist-note">{invoiceWhen(c.at)} · {c.actor} · {maskInvoiceText(c.reason)}{c.reversed ? ` · ${ui`冲回：${maskInvoiceText(c.reversed.reason)}`}` : ''}</span></div>; }) : <EmptyState compact title={uiText("尚无银行扣费")} />}
          {current.state === 'open' && currentInvoiceWritable && <ActionBar busy={locked} actions={[{ label: '登记银行扣费', sensitive: false, onClick: () => setDialog(chargeSpec(current, receipts, left)), reason: !canReconcile ? '需要核销权限（财务）' : !receipts.length ? (hasCrossCurrencyOnly ? (locale === 'en-US' ? `Receipt and invoice currencies differ; allocate a same-currency (${current.currency}) receipt first` : `到账和发票币种不同，请先核销同币种（${current.currency}）到账`) : '先把到账核销到本票') : left <= 0 ? `本票银行扣费已达 ${MIST_BANK_CHARGE_LIMIT} ${current.currency} 上限` : undefined }]} />}
        </DetailBlock></div></Card>;
      })()}
      {((current.state === 'open' && currentInvoiceWritable && (canReconcile || canWriteoff || facts.allocations.length > 0)) || !!current.writeoffs?.length) && (() => {
        const existingDiffMinor = (() => {
          try {
            return mistInvoiceWriteoffMinor({ writeoffs: (current.writeoffs || []).filter(w => w.kind === 'difference') });
          } catch {
            return null;
          }
        })();
        const diffLeft = existingDiffMinor === null
          ? MIST_WRITEOFF_DIFFERENCE_LIMIT
          : Math.max(0, (Math.round(MIST_WRITEOFF_DIFFERENCE_LIMIT * 100) - existingDiffMinor) / 100);
        const diffMax = Math.max(0, Math.min(current.open, diffLeft));
        return (
        <Card><div className="mist-card-body mist-col"><DetailBlock title={uiText('核销调整')}>
          {current.state === 'open' && currentInvoiceWritable && <ActionBar busy={locked} actions={[
            { label: '尾差核销', sensitive: false, onClick: () => setDialog({ requiredPerm: 'reconcile', title: `尾差核销 · ${current.code}`, submitLabel: '核销', description: `未收 ${money(current.open, current.currency)}`, initialValues: { amount: String(diffMax), reason: '' }, fields: [{ key: 'amount', label: `金额（${current.currency}）`, type: 'number', min: 0.01, max: diffMax, step: '0.01', required: true }, { key: 'reason', label: '尾差说明', type: 'textarea', required: true }], submit: v => { const minor = parseBoundedMoneyMinor(v.amount, diffMax, '尾差核销金额'); return runAdjustment({ type: 'finance.receivable.writeoff', payload: { invoiceId: current.id, kind: 'difference', amount: minor / 100, reason: String(v.reason ?? '') } }); } }), reason: !canReconcile ? '需要核销权限（财务）' : diffLeft <= 0 ? '该发票累计尾差核销已达上限' : current.open > MIST_WRITEOFF_DIFFERENCE_LIMIT ? `未收超过 ${MIST_WRITEOFF_DIFFERENCE_LIMIT} ${current.currency}，不属于尾差` : undefined },
            { label: '坏账核销', sensitive: false, onClick: () => setDialog({ requiredPerm: 'writeoff', title: `坏账核销 · ${current.code}`, submitLabel: '核销', submitVariant: 'danger', description: `未收 ${money(current.open, current.currency)}`, initialValues: { amount: String(current.open), reason: '', confirm: false, signature: '' }, fields: [{ key: 'amount', label: `金额（${current.currency}）`, type: 'number', min: 0.01, max: current.open, step: '0.01', required: true }, { key: 'reason', label: '坏账依据', type: 'textarea', required: true }, { key: 'confirm', label: '确认按坏账核销', type: 'checkbox', required: false }, signatureField('核销签字')], submit: v => { if (v.confirm !== true) throw new Error('请勾选确认'); const minor = parseBoundedMoneyMinor(v.amount, current.open, '坏账核销金额'); return runAdjustment({ type: 'finance.receivable.writeoff', payload: { invoiceId: current.id, kind: 'badDebt', amount: minor / 100, reason: String(v.reason ?? '') } }, { signature: moduleSignature(v.signature) }); } }), reason: !canWriteoff ? '需要坏账核销审批权限' : !facts.cash && !collection?.count ? uiText('须有催收记录或部分收款') : undefined },
            { label: '红冲更正', onClick: () => setDialog({ requiredPerm: 'writeoff', title: `红冲更正 · ${current.code}`, submitLabel: '红冲', submitVariant: 'danger', description: `未收 ${money(current.open, current.currency)}`, initialValues: { amount: '', reason: '', signature: '' }, fields: [{ key: 'amount', label: `红冲金额（${current.currency}）`, type: 'number', min: 0.01, max: current.open, step: '0.01', required: true }, { key: 'reason', label: '更正原因', type: 'textarea', required: true }, signatureField('红冲签字')], submit: v => { const minor = parseBoundedMoneyMinor(v.amount, current.open, '红冲更正金额'); return runAdjustment({ type: 'finance.receivable.writeoff', payload: { invoiceId: current.id, kind: 'correction', amount: minor / 100, reason: String(v.reason ?? '') } }, { signature: moduleSignature(v.signature) }); } }), reason: !canWriteoff ? '需要核销审批权限' : !facts.cash ? uiText('红冲更正须有本票到账核销记录') : undefined },
          ]} />}
          {(current.writeoffs || []).map(wo => <div key={wo.id} className="mist-row mist-module-actions"><Pill tone={wo.kind === 'difference' ? 'neutral' : 'bad'}>{uiText(WRITEOFF_LABEL[wo.kind])}</Pill><span>{money(wo.amount, wo.currency)}</span><span className="mist-note">{wo.actor} · {maskInvoiceText(wo.reason)}</span>{wo.reversed ? <Pill tone="neutral">{uiText('已冲回')}</Pill> : canWriteoff && currentInvoiceWritable && <Button size="sm" disabled={locked} data-ai-sensitive="false" onClick={() => setDialog({ requiredPerm: 'writeoff', title: '冲回核销', submitLabel: '冲回', submitVariant: 'danger', fields: [{ key: 'reason', label: '冲回原因', type: 'textarea', required: true }], initialValues: { reason: '' }, submit: v => runAdjustment({ type: 'finance.receivable.writeoff.reverse', payload: { invoiceId: current.id, writeoffId: wo.id, reason: String(v.reason ?? '') } }) })}>{uiText('冲回')}</Button>}</div>)}
        </DetailBlock></div></Card>
        );
      })()}
      <Card><div className="mist-card-body mist-col"><DetailBlock title={uiText("贷项抵扣记录")}>{facts.credits.length ? facts.credits.map(a => { const credit = w.state?.platform?.credits.find(c => c.id === a.creditId); return <div className="mist-col" key={a.id}><div className="mist-row mist-module-actions"><Mono>{credit?.code || uiText('贷项来源未找到')}</Mono><span>{money(a.amount, current.currency)}</span>{canClaims && <Button disabled={!credit || !w.state?.platform?.claims.some(c=>c.id===credit.claimId)} onClick={() => go('claims', credit?.claimId, {section:'credit:'+a.creditId})}>{uiText("查看贷项来源案件")}</Button>}</div><span className="mist-note">{invoiceWhen(a.at)} · {a.actor}</span></div>; }) : <EmptyState compact title={uiText("尚无贷项抵扣")} />}</DetailBlock></div></Card>
      {current.state === 'open' || collectionRows.length ? <Card><div className="mist-card-body mist-col"><DetailBlock title={collection?.count ? ui`催收记录 · ${collection.count} 次` : uiText('催收记录')}>
        {collection?.promise && <Banner variant="status" tone={collection.promise.state === 'broken' ? 'bad' : collection.promise.state === 'kept' ? 'ok' : collection.promise.state === 'pending' ? 'accent' : 'neutral'} title={ui`客户承诺 ${collection.promise.date} 付 ${collection.promise.amount} ${collection.promise.currency} · ${uiText(PROMISE_LABEL[collection.promise.state])}`}>{uiText(collection.promise.state === 'needsReview' ? '可确认的承诺后核销额 ' : '承诺之后已核销 ')}{money(collection.promise.paidSince, collection.promise.currency)}{locale === 'en-US' ? '.' : '。'}</Banner>}
        {collectionRows.length ? collectionRows.map(f => <div className="mist-col" key={f.id} style={{ gap: 2 }}>
          <span className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {f.voided && <Pill tone="neutral">{uiText('已作废')}</Pill>}
            {f.collection && <Pill tone={f.voided ? 'neutral' : f.collection.level === 3 ? 'bad' : f.collection.level === 2 ? 'warn' : 'neutral'}>{uiText(CRM_COLLECTION_LEVEL_LABEL[f.collection.level])}</Pill>}
            <span>{uiText(CRM_METHOD_LABEL[f.method])}</span>
            {f.collection?.promisedDate && <Pill tone={f.voided ? 'neutral' : 'accent'}>{uiText(f.voided ? '原承诺 ' : '承诺 ')}{f.collection.promisedDate} · {f.collection.promisedAmount} {f.collection.currency}</Pill>}
            {f.nextDate && <Pill tone="neutral">{uiText(f.voided ? '原跟进日 ' : '下次 ')}{f.nextDate}</Pill>}
          </span>
          <span style={{ whiteSpace: 'pre-wrap' }}>{maskInvoiceText(f.content)}</span>
          {f.voided && <span className="mist-note">{maskInvoiceText(f.voided.reason)}</span>}
          <span className="mist-note">{businessWhen(f.at)} · {f.actor}{f.collection ? ` ${ui`· 登记时未收 ${money(f.collection.openAtLog, f.collection.currency)}`}` : ''}</span>
        </div>) : <span className="mist-note">{uiText("暂无催收记录")}</span>}
        {current.state === 'open' && <ActionBar busy={locked} actions={[{ label: '登记催收', guideKey: 'invoices.collect', sensitive: false, onClick: () => setDialog(collectSpec(current)), reason: !canCollect ? '需要客户关系登记权限（业务员）' : !customerId ? '未找到来源客户，不能登记催收' : collectionOutOfScope ? '关联客户不在当前账号可维护范围内' : customerArchived ? '客户已停用，请先恢复客户档案' : false }]} />}
      </DetailBlock></div></Card> : null}
      {w.state && !current.draft && <Card><div className="mist-card-body mist-col"><LinkedEmailsBlock state={w.state} link={{ kind: 'invoice', id: current.id }} defaultTo={canReadCustomers && customerId ? ((w.state.contacts || []).find(c => c.customerId === customerId && c.email)?.email || '') : ''} defaultSubject={canReadCustomers && current.customer ? maskInvoiceText(`${current.code} · ${current.customer}`) : current.code} extraLinks={[...(customerId ? [{ kind: 'customer' as const, id: customerId }] : []), ...(current.orderId ? [{ kind: 'order' as const, id: current.orderId }] : [])]} /></div></Card>}
      <Card><div className="mist-card-body mist-col"><DetailBlock title={uiText("票据与来源操作记录")}>{events.length ? events.map(e => <div className="mist-col" key={e.id}><span>{uiText(e.text)}</span><span className="mist-note">{invoiceWhen(e.at)} · {e.actor}</span></div>) : <span className="mist-note">{uiText("暂无操作记录")}</span>}</DetailBlock></div></Card>
    </div> : <>
      <StatGrid><StatCard icon={ShieldCheck} label={uiText("待财务确认")} value={pendingRows.length} unit={uiText("笔")} onClick={() => { setTab('ar'); setStatus('pending'); }} /><StatCard icon={Receipt} label={uiText("未结票据")} value={open.length} unit={uiText("笔")} onClick={() => { setTab('ar'); setStatus('open'); }} foot={totalsText(totals)} /><StatCard icon={Clock} label={uiText("逾期应收")} value={overdue.length} unit={uiText("笔")} onClick={() => { setTab('ar'); setStatus('overdue'); }} foot={totalsText(overdueTotals)} /><StatCard icon={FileText} label={uiText("历史草稿")} value={rows.filter(r => r.draft).length} unit={uiText("笔")} onClick={() => { setTab('ar'); setStatus('draft'); }} />{canReadPayables && <StatCard icon={ArrowUpRight} label={uiText("供应商应付")} value={canReadSuppliers ? new Set(payableOpen.map(r => r.supplierId)).size : payableOpen.length} unit={uiText(canReadSuppliers ? "家" : "笔")} foot={payableOpen.length ? ui`${totalsText(payableTotals)} · 在财务管理办理` : uiText('暂无未付')} onClick={() => setTab('ap')} />}</StatGrid>
      <Tabs<'ar' | 'ap'> value={activeTab} onChange={value => { if (value === 'ap' && !canReadPayables) return; setTab(value); go('invoices', undefined, value === 'ap' ? { section: 'payables' } : {}); }} options={[{ value: 'ar', label: '应收票据', count: rows.length, guideKey: 'invoices.tab.ar', guideLabel: uiText('应收票据') }, ...(canReadPayables ? [{ value: 'ap' as const, label: '供应商应付', guideKey: 'invoices.tab.ap', guideLabel: uiText('供应商应付') }] : [])]} />
      {activeTab === 'ap' ? <div className="mist-col"><ActionBar actions={[{ label: '打开应付台账', primary: true, guideKey: 'invoices.open-payables', hidden: !canVouchers, onClick: () => go('payment-vouchers', undefined, { section: 'payables' }) }, { label: '查看采购来源', hidden: !canProcurement, onClick: () => go('procurement') }]} /></div> : <div className="mist-col">
        <Toolbar><span data-ai-guide="invoices.search" data-ai-guide-label={uiText("搜索票据")} style={{ display: 'inline-flex', minWidth: 0, maxWidth: '100%' }}><SearchField value={query} onChange={setQuery} placeholder={uiText("搜索票据、外部发票号、对方、来源订单或币种")} /></span><Select aria-label={uiText("票据币种")} value={currency} onChange={e => setCurrency(e.target.value)} options={[{ value: 'all', label: '全部币种' }, ...currencies.map(c => ({ value: c, label: c }))]} /><Select aria-label={uiText("票据账龄")} value={age} onChange={e => setAge(e.target.value)} options={[{ value: 'all', label: '全部账龄' }, ...Object.entries(ageLabels).map(([value, label]) => ({ value, label }))]} /></Toolbar>
        <Segmented<Status> ariaLabel={uiText("票据状态")} value={status} onChange={setStatus} options={[{ value: 'all', label: '全部' }, { value: 'pending', label: '待财务确认', guideKey: 'invoices.filter.pending', guideLabel: uiText('待财务确认') }, { value: 'open', label: '未结' }, { value: 'overdue', label: '逾期', guideKey: 'invoices.filter.overdue', guideLabel: uiText('逾期') }, { value: 'settled', label: '已结清' }, { value: 'void', label: '已作废' }, { value: 'draft', label: '历史草稿' }]} />
        <Card><DataTable ariaLabel={uiText("应收票据台账")} rows={pagedShown} columns={columns} rowKey={r => r.id} loading={w.loading} onRowClick={r => pick(r.id)} empty={<EmptyState title={uiText(rows.length ? '没有符合条件的票据' : '暂无应收票据')} description={!rows.length ? uiText('签发出口 CI 或开具国内发票后生成') : undefined} action={rows.length ? <Button onClick={() => { setQuery(''); setCurrency('all'); setAge('all'); setStatus('all'); if (route.customerId) go('invoices'); }}>{uiText("清除筛选")}</Button> : (session.canAccessView ? session.canAccessView(View.DocumentCenter) : true) ? <Button onClick={() => go('document-center')}>{uiText("查看来源单据")}</Button> : (session.canAccessView ? session.canAccessView(View.PaymentVouchers) : false) ? <Button onClick={() => go('payment-vouchers')}>{uiText("前往财务管理")}</Button> : undefined} />} footer={<><span>{shown.length} / {rows.length}{uiText(" 笔")}</span>{pages > 1 && <Pagination page={currentPage} pages={pages} onChange={setPage} />}</>} /></Card>
        <CustomerStatementCard customerId={route.customerId} />
      </div>}
    </>}
    <ModuleEditorDialog spec={dialog && (isPermAllowed(dialog.requiredPerm) || ownSubmitRef.current) ? dialog : null} onClose={() => setDialog(null)} />
  </MistPage>;
}
