import { exactSignedMinor } from './FinanceWorkspace';
import { addToMap } from '../../../../server/src/shared/numericMap';
import {CUSTOMER_GRADE_SCOPE,CUSTOMER_CREDIT_SCOPE} from '../../../../server/src/shared/mistCustomerFieldAuthority';
import { isRecognizedMistInvoice } from '../../../../server/src/shared/mistWorkspacePure';
import { mistInvoiceCustomerId } from '../../../../server/src/shared/mistOpeningBalance';
import { CustomerList } from './CustomerList';
import { interfaceLocale } from '../../../../services/interfaceLanguage';
import { uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { businessDate, businessNow, safeBusinessDate } from '../runtime/businessClock';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import {formatMoneyText} from '../../../../lib/moneyFormat';
/** T7 客户档案：原 Mist 构图，所有 Tab 读取同一客户的关联实体。 */
import { BaseDataImportButton } from './modules/BaseDataImport';
import React from 'react';
import { View } from '../../../../types';
import { ArrowLeft, BadgeDollarSign, CalendarClock, ClipboardList, Download, Ellipsis, FileText, Layers, Mail, MessageSquarePlus, Plus, Ship, ShoppingBag, Sparkles, TrendingUp, Wallet } from 'lucide-react';
import { Avatar, Banner, Button, Card, Checkbox, CardHeader, DataTable, Dialog, Drawer, EmptyState, Field, FormGrid, IconButton, IdentityHeader, KeyValue, MistPage, Mono, ObjectCell, PageHeader, Pagination, Pill, Select, StageProgress, StatCard, StatGrid, Tabs, TextInput, Thumb, Timeline, useToast, type Tone } from '../../../../components/mist';
import type { MistCommand, MistContact, MistCustomer, MistState } from '../../../../server/src/shared/mistWorkspace';
import { IMG, STAGES, fmt } from '../data';
import { rememberMistSource, useNav } from '../nav';
import { composeIntentScope, setComposeIntent } from '../runtime/composeIntent';
import { useMistWorkspace } from '../runtime/workspace';
import { useMistSession } from '../runtime/auth';
import { defaultMemberId, memberSelectOptions, workspaceMembers } from '../runtime/members';
import { ModuleEditorPage, type ModuleEditorSpec } from './modules/ModuleWorkbench';
import { CustomerMailPanel, FollowUpPanel, OpportunityPanel, quoteOriginStorageKey } from './CustomerRelations';
import { useFilePreview } from '../runtime/files';
import { useDevice } from '../runtime/devicePreferences';
import { IncotermPlaceInput, OptionInput } from './OptionInput';
import { COUNTRIES, CURRENCIES, CUSTOMER_GRADES, CUSTOMER_PAYMENT_TERMS, INDUSTRIES, PRODUCT_CATEGORIES, withCurrent, type TradeOption } from '../runtime/tradeOptions';
import { FailureNotice } from '../runtime/FailureNotice';
import { useRouteScope } from './modules/useRouteDraft';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { quotationStage, quotationStageLabel, isQuotationWriteOutOfScope } from './modules/QuotationsPage';
import { isOrderWritableInScope } from './modules/PricingPage';
import { useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './modules/useRevisionLock';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';
import { parseMoneyMinor } from '../../../../server/src/shared/mistReconcileMath';
import { visibleEntityEvents } from '../runtime/eventVisibility';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData, messageTouchesHiddenSide } from './ConfirmationEmailPicker';
const CUSTOMER_CREDIT_LIMIT_RE = /^\d{1,12}(?:\.\d{1,2})?$/;
function parseCustomerCreditLimit(raw: string): number | null {
  const trimmed = raw.trim();
  if (!CUSTOMER_CREDIT_LIMIT_RE.test(trimmed)) return null;
  const minor = parseMoneyMinor(trimmed);
  if (minor === null || minor < 0) return null;
  return minor / 100;
}
const CUSTOMER_CHOICES: Partial<Record<string, TradeOption[]>> = { country: COUNTRIES, industry: INDUSTRIES, grade: CUSTOMER_GRADES, terms: CUSTOMER_PAYMENT_TERMS, categories: PRODUCT_CATEGORIES };
const CUSTOMER_TABS = ['overview', 'quotes', 'orders', 'shipments', 'dev', 'followups', 'opportunities', 'mail', 'contacts', 'files'];
const QUOTE_TONE: Record<ReturnType<typeof quotationStage>, Tone> = { draft: 'neutral', pending: 'warn', sent: 'accent', accepted: 'ok', closed: 'neutral', converted: 'ok' };
const SHIPMENT_STATE_LABEL: Record<string, { label: string; tone: Tone }> = { preparing: { label: '备货中', tone: 'neutral' }, ready: { label: '已备妥', tone: 'accent' }, departed: { label: '已出运', tone: 'ok' } };
const PAGE_SIZE = 20;
function useTablePagination(rowCount: number, pageFilterKey: string) {
  const [page, setPage] = React.useState(1);
  const pages = Math.max(1, Math.ceil(rowCount / PAGE_SIZE));
  const prevKeyRef = React.useRef(pageFilterKey);
  const currentPage = prevKeyRef.current !== pageFilterKey ? 1 : Math.min(page, pages);
  React.useEffect(() => {
    if (prevKeyRef.current !== pageFilterKey) {
      prevKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const start = (currentPage - 1) * PAGE_SIZE;
  return { currentPage, pages, setPage, start, end: start + PAGE_SIZE };
}
type CustomerCurrencyTotal = { currency:string;minor:number };
function customerCurrencyTotals(rows:Array<{currency:string;amount:number}>,fallback:string):CustomerCurrencyTotal[]{
  const amounts=new Map<string,number>();
  for(const row of rows){
    const minor=exactSignedMinor(row.amount);
    if(minor!==null)addToMap(amounts,row.currency,minor);
  }
  const totals=[...amounts].filter(([,minor])=>minor!==0).map(([currency,minor])=>({currency,minor})).sort((a,b)=>Number(b.currency===fallback)-Number(a.currency===fallback)||a.currency.localeCompare(b.currency));
  return totals.length?totals:[{currency:fallback,minor:0}];
}
function CustomerCurrencyValues({totals}:{totals:CustomerCurrencyTotal[]}){return <span className="mist-col" style={{gap:6,width:'100%',fontSize:'min(1em, 14cqi)'}}>{totals.map(row=><span key={row.currency} className="mist-row" style={{gap:6,alignItems:'baseline',flexWrap:'wrap',minWidth:0}}>{formatMoneyText(row.minor/100)}<small>{row.currency}</small></span>)}</span>;}

const customerProfileSource = (value: MistCustomer) => JSON.stringify([value.id, value.name, value.country, value.city, value.industry, value.ownerId, value.grade, value.currency, value.terms, value.incoterm, value.categories, value.creditLimit, value.since]);
type CustomerContactDraft = Partial<MistContact> & { primary?: boolean };
const contactSource = (value: CustomerContactDraft) => JSON.stringify([value.id, value.customerId, value.name, value.role, value.email, value.phone, !!value.primary]);
function currentContact(state: MistState, customerId: string, id: string) {
  const value = state.contacts.find(item => item.customerId === customerId && item.id === id);
  if (!value) return undefined;
  const linked = state.market.relations.find(item => item.customerId === customerId)?.contacts.find(item => item.id === id);
  return { ...value, primary: !!linked?.primary };
}

const formatEventTime = (at: string) => {
  const d = new Date(at);
  return Number.isFinite(d.getTime()) ? d.toLocaleString(interfaceLocale(), { timeZone: 'Asia/Shanghai', hour12: false }) : '—';
};

export function CustomerPage() {
  useInterfaceLanguage();
  const density = useDevice('density');
  const { go, route, openAI } = useNav(), toast = useToast(), session = useMistSession();
  const { state, loading, saving, error, run, refresh, downloadFile, workspace, pending, pendingCreate, dismissError, getLiveRevision } = useMistWorkspace();
  const hasPending = Boolean(pending || pendingCreate);
  const unavailable = loading || !state;
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const hiddenSide = React.useMemo(
    () => hiddenSideContactData(state, canReadCustomers, canReadSuppliers),
    [state, canReadCustomers, canReadSuppliers],
  );
  const hiddenSupplierTokens = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers: true, canReadSuppliers }, hiddenSide.hiddenTerms),
    [state, canReadSuppliers, hiddenSide.hiddenTerms],
  );
  const maskCustomerSupplierText = React.useCallback((raw?: string | null) => {
    if (!raw) return '';
    return hiddenSupplierTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenSupplierTokens) : raw;
  }, [hiddenSupplierTokens]);
  const filePreview = useFilePreview({ formatName: maskCustomerSupplierText });
  const members = workspaceMembers(workspace, state, session.user);
  const requestedId = route.id ?? route.customerId;
  const customer = requestedId ? state?.customers.find(item => item.id === requestedId) : undefined;
  const [tab, setTab] = React.useState('overview');
  const [createSpec, setCreateSpec] = React.useState<ModuleEditorSpec | null>(null);
  const creating = createSpec !== null;
  const canChangeOwner = session.localMode || session.hasPermission('relations:admin');
  const canGrade = session.hasPermission(CUSTOMER_GRADE_SCOPE), canCredit = session.hasPermission(CUSTOMER_CREDIT_SCOPE);
  const canOpenView = (view: View) => !session.canAccessView || session.canAccessView(view);
  const canCreate = session.hasPermission('relations:write'), canDevelop=session.hasPermission('products:write')&&canOpenView(View.Development), canQuote=session.hasPermission('quotations:write')&&canOpenView(View.Quotations), canOrder=session.hasPermission('orders:write')&&canOpenView(View.Orders), canShipments=session.hasPermission('shipments:read')&&canOpenView(View.Shipments), canMail=session.hasPermission('emails:write')&&canOpenView(View.Emails);
  const canReadFinance = canOpenView(View.PaymentVouchers), canReadQuotes = canOpenView(View.Quotations) && session.hasPermission('quotations:read'), canReadOrders = canOpenView(View.Orders) && session.hasPermission('orders:read'), canReadShipments = canOpenView(View.Shipments) && session.hasPermission('shipments:read'), canReadDev = canOpenView(View.Development) && session.hasPermission('products:read');
  const canReadCrm = session.hasPermission('crm:read');
  const [followUpSignal, setFollowUpSignal] = React.useState(0);
  const manageableCustomers = workspace?.access?.manageableCustomerIds;
  const canMaintainCustomer = Boolean(customer) && canCreate && (manageableCustomers ? manageableCustomers.includes(customer!.id) : !!session.localMode || canChangeOwner || customer?.ownerId === session.user?.id);
  const detailMounted = Boolean(customer) && !(createSpec && canCreate);
  const [contact, setContact] = React.useState<CustomerContactDraft | null>(null);
  const [contactOrigin, setContactOrigin] = React.useState<string | null>(null);
  const [contactInitialSnapshot, setContactInitialSnapshot] = React.useState<string | null>(null);
  const relation = state?.market.relations.find(r => r.customerId === customer?.id);
  const customerArchived = relation?.status === 'archived';
  const customerHeld = state && customer ? relationHoldReason(state, { customerId: customer.id }) : '';
  const canMaintainContacts = canMaintainCustomer && !customerArchived;
  const primaryContactIds = new Set(relation?.contacts.filter(c => c.primary).map(c => c.id) ?? []);
  const [edit, setEdit] = React.useState<MistCustomer | null>(null);
  const [editCreditLimit, setEditCreditLimit] = React.useState('');
  const [editOrigin, setEditOrigin] = React.useState<string | null>(null);
  const contactDirty = Boolean(detailMounted && canMaintainContacts && !hasPending && contact && contactInitialSnapshot !== null && contactSource(contact) !== contactInitialSnapshot);
  const editSnapshot = React.useMemo(() => {
    if (!edit) return null;
    const rawLimit = editCreditLimit.trim();
    const effectiveLimit = rawLimit === '' ? Number.NaN : Number(rawLimit);
    return customerProfileSource({ ...edit, creditLimit: Number.isFinite(effectiveLimit) ? effectiveLimit : edit.creditLimit }) + '|' + rawLimit;
  }, [edit, editCreditLimit]);
  const [editInitialSnapshot, setEditInitialSnapshot] = React.useState<string | null>(null);
  const profileDirty = Boolean(detailMounted && canMaintainCustomer && !hasPending && edit && editInitialSnapshot !== null && editSnapshot !== editInitialSnapshot);
  const contactUnsaved = useUnsavedGuard({ dirty: contactDirty });
  const profileUnsaved = useUnsavedGuard({ dirty: profileDirty });
  const [deleteContact, setDeleteContact] = React.useState(false), [frequency, setFrequency] = React.useState(false);
  const [busy, setBusy] = React.useState(false), [failure, setFailure] = React.useState('');
  const busyRef = React.useRef<symbol | null>(null);
  React.useEffect(() => {
    if (busy || busyRef.current) return;
    if (!canCreate) setCreateSpec(null);
    if (!canMaintainCustomer || !detailMounted) {
      contactUnsaved.release();
      profileUnsaved.release();
      setEdit(null);
      setEditInitialSnapshot(null);
      setDeleteContact(false);
      if (!detailMounted) {
        setContact(null);
        setContactOrigin(null);
        setContactInitialSnapshot(null);
      } else {
        setContact(prev => {
          if (!prev) return null;
          if (!prev.id) return null;
          const persisted = state?.contacts.find(c => c.id === prev.id && c.customerId === customer?.id);
          if (!persisted) return null;
          return {
            id: persisted.id,
            name: persisted.name,
            role: persisted.role,
            email: persisted.email,
            phone: persisted.phone,
            primary: primaryContactIds.has(persisted.id),
          };
        });
        setContactOrigin(null);
        setContactInitialSnapshot(null);
      }
    } else if (!canMaintainContacts) {
      contactUnsaved.release();
      setDeleteContact(false);
      setContact(prev => {
        if (!prev) return null;
        if (!prev.id) return null;
        const persisted = state?.contacts.find(c => c.id === prev.id && c.customerId === customer?.id);
        if (!persisted) return null;
        return {
          id: persisted.id,
          name: persisted.name,
          role: persisted.role,
          email: persisted.email,
          phone: persisted.phone,
          primary: primaryContactIds.has(persisted.id),
        };
      });
      setContactOrigin(null);
      setContactInitialSnapshot(null);
    }
  }, [busy, canCreate, canMaintainCustomer, canMaintainContacts, detailMounted, contactUnsaved.release, profileUnsaved.release]);
  const localFailure = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => { if (failure) localFailure.current?.scrollIntoView?.({ block: 'nearest' }); }, [failure]);
  const showFailure = (message: string) => { if (message === failure) localFailure.current?.scrollIntoView?.({ block: 'nearest' }); setFailure(message); };
  const routeScope = useRouteScope();
  const actionScope = JSON.stringify([session.sessionKey, session.user?.id, workspace?.id, customer?.id]);
  const activeScope = React.useRef(actionScope);
  const live = React.useRef({ state, workspace, pending, run, dismissError, go, getLiveRevision, session });
  React.useLayoutEffect(() => {
    activeScope.current = actionScope;
    live.current = { state, workspace, pending, run, dismissError, go, getLiveRevision, session };
  }, [actionScope, state, workspace, pending, run, dismissError, go, getLiveRevision, session]);
  const lock = useRevisionLock(actionScope, validRevision(workspace?.revision), () => {
    setCreateSpec(null);
    busyRef.current = null;
    setBusy(false);
  }, () => {
    const g = validRevision(live.current.getLiveRevision?.());
    const p = validRevision(live.current.workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  });
  const runWithLock = async (command: MistCommand, snap: LockSnapshot) => {
    if (!lock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前上下文已切换，请重新操作');
    const runFn = live.current.run;
    try {
      const receipt = snap.expectedRevision !== undefined
        ? await runFn(command, { expectedRevision: snap.expectedRevision })
        : await runFn(command);
      if (!lock.isCurrent(snap.scope, snap.epoch)) return undefined;
      lock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      lock.refreshOnConflict(snap, err);
      throw err;
    }
  };
  React.useEffect(() => { busyRef.current = null; setBusy(false); }, [routeScope.version]);
  React.useEffect(() => { const position=route.sourcePosition;const saved=position?.view==='crm'&&position.scope===actionScope&&position.customerId===customer?.id&&CUSTOMER_TABS.includes(position.tab)?position.tab:undefined;setTab(saved||(route.section&&CUSTOMER_TABS.includes(route.section)?route.section:'overview')); setContact(null); setContactOrigin(null); setContactInitialSnapshot(null); setEdit(null); setEditCreditLimit(''); setEditOrigin(null); setEditInitialSnapshot(null); setDeleteContact(false); busyRef.current = null; setBusy(false); setFailure(''); }, [customer?.id, route.section, route.sourcePosition, actionScope]);
  const selectTab = (next:string) => { setTab(next); if(customer&&(requestedId||state?.customers.length===1))rememberMistSource(route,{view:'crm',scope:actionScope,customerId:customer.id,tab:next}); };
  const orders = (state?.orders ?? []).filter(item => item.customerId === customer?.id);
  const devs = (state?.devs ?? []).filter(item => item.customerId === customer?.id);
  const contacts = (state?.contacts ?? []).filter(item => item.customerId === customer?.id);
  const invoices = state && customer
    ? state.invoices.filter(invoice => mistInvoiceCustomerId(state, invoice) === customer.id && isRecognizedMistInvoice(invoice) && invoice.open > 0)
    : [];
  const active = orders.filter(order => !['已出运', '履约完成', '已完成', '已取消', '已作废', '待收尾款'].includes(order.state));
  const effectiveTab = !canReadCrm && (tab === 'followups' || tab === 'opportunities') ? 'overview' : tab;
  const eventMs = (at: string) => { const t = new Date(at).getTime(); return Number.isFinite(t) ? t : 0; };
  const events = visibleEntityEvents(
    state,
    event => event.entityId === customer?.id
      || (canReadOrders && orders.some(order => order.id === event.entityId))
      || (canReadDev && devs.some(dev => dev.id === event.entityId))
      || contacts.some(contact => contact.id === event.entityId),
    { canReadCustomers, canReadSuppliers },
  ).sort((a, b) => eventMs(b.at) - eventMs(a.at));
  // mar25：客户文件汇总开发案、动态、报价、订单、关系档案与关联邮件的附件。
  const quotes = (state?.market.quotations ?? []).filter(q => q.customerId === customer?.id);
  const shipments = (state?.fulfillment?.shipments ?? []).filter(s => s.customerId === customer?.id && s.state !== 'cancelled');
  const plannedShippingPlans = (((state?.fulfillment as { shippingPlans?: Array<{ id: string; customerId: string; state: string; domain: string; lines: Array<{ orderId: string; lineId: string }> }> } | undefined)?.shippingPlans) ?? []).filter(p => p.customerId === customer?.id && p.state === 'planned');
  const canReadEmails = typeof session?.hasPermission !== 'function' || session.hasPermission('emails:read');
  const mails = canReadEmails
    ? (state?.email?.messages ?? []).filter(m =>
        m.folder !== 'trash'
        && m.links.some(l => l.kind === 'customer' && l.id === customer?.id)
        && !messageTouchesHiddenSide(state, m, canReadCustomers, canReadSuppliers, hiddenSide)
      )
    : [];
  const fileIds = new Set([
    ...(canReadDev ? devs.flatMap(dev => dev.fileIds) : []),
    ...events.flatMap(event => event.fileIds),
    ...(canReadQuotes ? quotes.flatMap(q => [...q.fileIds, ...(q.documents || []).map(d => d.fileId)]) : []),
    ...(canReadOrders ? orders.flatMap(o => (o as { fileIds?: string[] }).fileIds || []) : []),
    ...(relation?.fileIds || []),
    ...mails.flatMap(m => (m.attachments || []).map(a => a.fileId).filter((id): id is string => !!id)),
  ]);
  const files = (state?.files ?? []).filter(file => fileIds.has(file.id));
  const listPageFilterKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${workspace?.id ?? ''}\0${customer?.id ?? ''}\0${effectiveTab}`;
  const quotesPagination = useTablePagination(quotes.length, listPageFilterKey);
  const ordersPagination = useTablePagination(orders.length, listPageFilterKey);
  const shipmentsPagination = useTablePagination(shipments.length, listPageFilterKey);
  const devsPagination = useTablePagination(devs.length, listPageFilterKey);
  const filesPagination = useTablePagination(files.length, listPageFilterKey);
  const openContact = (value: CustomerContactDraft) => { setFailure(''); setContact(value); setContactOrigin(value.id ? contactSource(value) : null); setContactInitialSnapshot(contactSource(value)); contactUnsaved.restore(); };
  const clearContact = () => { setContact(null); setContactOrigin(null); setContactInitialSnapshot(null); setFailure(''); };
  const clearProfile = () => { setEdit(null); setEditCreditLimit(''); setEditOrigin(null); setEditInitialSnapshot(null); setFailure(''); };
  const closeContact = () => { if (!busy && !busyRef.current) contactUnsaved.guard(clearContact); };
  const closeProfile = () => { if (!busy && !busyRef.current) profileUnsaved.guard(clearProfile); };
  const closeDelete = () => { if (!busy && !busyRef.current) { setDeleteContact(false); setFailure(''); } };
  const execute = async (command: MistCommand, done: () => void, expectedRevision: number, onError?: () => void) => {
    if (busyRef.current || busy || saving || hasPending || live.current.pending) { onError?.(); return; }
    const bound = actionScope;
    const snap = lock.capture();
    const token = Symbol('customer-execute');
    const available = () => routeScope.isCurrent() && activeScope.current === bound && lock.isCurrent(snap.scope, snap.epoch);
    busyRef.current = token;
    setBusy(true); setFailure('');
    try {
      const receipt = await live.current.run(command, { expectedRevision });
      if (lock.isCurrent(snap.scope, snap.epoch)) {
        lock.recordReceipt(expectedRevision, receipt, snap.scope, snap.epoch);
      }
      if (available()) done();
    }
    catch (problem) {
      lock.refreshOnConflict(snap, problem);
      if (available()) {
        onError?.();
        const message = problem instanceof Error ? problem.message : '操作失败，请重试'; showFailure(message);
        // Only the live modal owns this confirmed failure. Unknown results keep their original recovery notice.
        if (!(problem as { mistPendingCommand?: unknown })?.mistPendingCommand) live.current.dismissError?.(message); // The provider checks its synchronous durable intent; rendered pending can lag a rejection.
      }
    } finally { if (available() && busyRef.current === token) { busyRef.current = null; setBusy(false); } }
  };
  const checkedWorkspace = () => {
    const current = live.current.workspace;
    const g = validRevision(live.current.getLiveRevision?.());
    const p = validRevision(current?.revision);
    const liveRev = g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
    if (!current || liveRev === undefined) { showFailure('公司资料尚未读取，请重试。'); return null; }
    return { ...current, revision: liveRev };
  };
  const checkedContact = () => {
    const current = checkedWorkspace(); if (!current || !customer || !contact) return null;
    if (contact.id) {
      const source = currentContact(current.state, customer.id, contact.id);
      if (!source || contactOrigin !== contactSource(source)) { showFailure('联系人资料已更新，请重新打开后核对。'); return null; }
    }
    return current;
  };
  const saveContact = async () => {
    if (!canMaintainContacts || !contact || !customer || busy || busyRef.current) return;
    if (!contact.name?.trim()) { showFailure('请填写联系人姓名'); return; }
    if (contact.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) { showFailure('请填写有效邮箱'); return; }
    const current = checkedContact(); if (!current) return;
    const wasDirty = contactDirty;
    contactUnsaved.release();
    await execute({ type: 'market.contact.save', payload: { kind:'customer',parentId:customer.id,id: contact.id,primary:!!contact.primary, name: contact.name, role: contact.role ?? '', email: contact.email ?? '', phone: contact.phone ?? '' } }, () => { if (!wasDirty) contactUnsaved.restore(); setContact(null); setContactOrigin(null); setContactInitialSnapshot(null); toast('联系人已保存'); }, current.revision, () => { contactUnsaved.restore(); });
  };
  const saveProfile = async () => {
    if (!canMaintainCustomer || !edit || busy || busyRef.current) return;
    if (!edit.name.trim()) { showFailure(uiText('请填写客户名称')); return; }
    const sinceTrimmed = (edit.since ?? '').trim();
    if (sinceTrimmed && !isCalendarDay(sinceTrimmed)) {
      showFailure(uiText('合作起始日须为有效日期'));
      return;
    }
    const rawLimit = editCreditLimit.trim();
    if (canCredit && rawLimit === '') {
      showFailure(uiText('信用额度须为大于或等于 0 的有效数字（最多两位小数）'));
      return;
    }
    const parsedLimit = canCredit ? parseCustomerCreditLimit(rawLimit) : null;
    if (canCredit && parsedLimit === null) {
      showFailure(uiText('信用额度须为大于或等于 0 的有效数字（最多两位小数）'));
      return;
    }
    const current = checkedWorkspace(); if (!current) return;
    const source = current.state.customers.find(item => item.id === edit.id);
    if (!source || editOrigin !== customerProfileSource(source)) { showFailure('客户资料已更新，请重新打开后核对。'); return; }
    if (canChangeOwner && edit.ownerId && edit.ownerId !== source.ownerId) {
      const liveMembers = workspaceMembers(current, current.state, live.current.session.user);
      if (liveMembers.length > 0 && !liveMembers.some(m => m.id === edit.ownerId)) {
        showFailure(uiText('所选客户经理不可用，请重新选择'));
        return;
      }
    }
    const { id, owner: _owner, ...rest } = edit;
    const creditLimit = canCredit && parsedLimit !== null ? parsedLimit : source.creditLimit;
    const liveCanReadCustomers = live.current.session.hasPermission('relations:read');
    const liveHeld = relationHoldReason(current.state, { customerId: source.id }, !liveCanReadCustomers);
    if (liveHeld && (creditLimit !== source.creditLimit || (edit.currency !== source.currency && (source.creditLimit > 0 || creditLimit > 0)))) {
      showFailure(liveHeld);
      return;
    }
    const patch = { ...rest, name: edit.name.trim(), since: sinceTrimmed, creditLimit };
    const wasDirty = profileDirty;
    profileUnsaved.release();
    await execute({ type: 'market.customer.update', payload: { id, patch } }, () => { if (!wasDirty) profileUnsaved.restore(); setEdit(null); setEditCreditLimit(''); setEditOrigin(null); setEditInitialSnapshot(null); toast('客户资料已保存'); }, current.revision, () => { profileUnsaved.restore(); });
  };
  const removeContact = async () => {
    if (!canMaintainContacts || !contact?.id || !customer || busy || busyRef.current) return;
    const current = checkedContact(); if (!current) return;
    const wasDirty = contactDirty;
    contactUnsaved.release();
    await execute({ type: 'market.contact.delete', payload: { kind:'customer',parentId:customer.id,id:contact.id } }, () => { if (!wasDirty) contactUnsaved.restore(); setDeleteContact(false); setContact(null); setContactOrigin(null); setContactInitialSnapshot(null); toast('联系人已删除'); }, current.revision, () => { contactUnsaved.restore(); });
  };
  const buildCreateSpec = (snap: LockSnapshot): ModuleEditorSpec => {
    const selfOwner = defaultMemberId(members, session.user?.id);
    const ownerOptions = canChangeOwner
      ? memberSelectOptions(members)
      : memberSelectOptions(members).filter(option => option.value === selfOwner);
    return {
    title:'新建客户',submitLabel:'创建客户档案',
    initialValues:{name:'',code:'',country:'',city:'',industry:'',ownerId:selfOwner,grade:'',currency:state?.settings.companyProfile?.defaultCurrency||'USD',terms:'',incoterm:'',categories:'',since:'',creditLimit:canCredit?'':0},
    fields:[
      {key:'name',label:'客户名称',required:true},{key:'code',label:'客户编码',hint:'留空时由公司自动生成唯一编码'},
      {key:'country',label:'国家',type:'choice',options:COUNTRIES},{key:'city',label:'城市'},{key:'industry',label:'行业',type:'choice',options:INDUSTRIES},
      {key:'ownerId',label:'客户经理',type:'select',required:true,readonly:!canChangeOwner,options:ownerOptions.length?ownerOptions:memberSelectOptions(members),optionsOf:()=>{const curSession=live.current.session;const liveCanChange=curSession.localMode||curSession.hasPermission('relations:admin');const liveMembers=workspaceMembers(live.current.workspace,live.current.state,curSession.user);const liveSelf=defaultMemberId(liveMembers,curSession.user?.id);const opts=liveCanChange?memberSelectOptions(liveMembers):memberSelectOptions(liveMembers).filter(option=>option.value===liveSelf);return opts.length?opts:memberSelectOptions(liveMembers);}},...(canGrade?[{key:'grade',label:'等级',type:'choice' as const,options:CUSTOMER_GRADES}]:[]),
      {key:'currency',label:'结算币种',type:'select',required:true,options:withCurrent(CURRENCIES,state?.settings.companyProfile?.defaultCurrency||'USD')},
      {key:'terms',label:'付款条款',type:'choice',options:CUSTOMER_PAYMENT_TERMS},{key:'incoterm',label:'贸易术语',type:'incoterm'},{key:'categories',label:'主要品类',type:'choice',options:PRODUCT_CATEGORIES},
      {key:'since',label:'合作起始日',type:'date',validate:(val:unknown)=>{const s=String(val??'').trim();return s&&!isCalendarDay(s)?'合作起始日须为有效日期':undefined;}},...(canCredit?[{key:'creditLimit',label:'信用额度（结算币种）',type:'number' as const,required:true,min:0,step:'0.01',validate:(val:unknown)=>parseCustomerCreditLimit(String(val??''))===null?'信用额度须为大于或等于 0 的有效数字（最多两位小数）':undefined}]:[]),
    ],
    submit:async values=>{
      const value=(key:string)=>String(values[key]??'');
      const liveSession = live.current.session;
      if(!liveSession.hasPermission('relations:write'))throw new Error('当前账号无创建客户权限');
      const sinceVal=value('since').trim();
      if(sinceVal&&!isCalendarDay(sinceVal))throw new Error('合作起始日须为有效日期');
      const liveCanCredit = liveSession.hasPermission(CUSTOMER_CREDIT_SCOPE);
      const liveCanGrade = liveSession.hasPermission(CUSTOMER_GRADE_SCOPE);
      const liveCanChangeOwner = liveSession.localMode || liveSession.hasPermission('relations:admin');
      const parsedCredit=liveCanCredit?parseCustomerCreditLimit(value('creditLimit')):0;
      if(liveCanCredit&&parsedCredit===null)throw new Error('信用额度须为大于或等于 0 的有效数字（最多两位小数）');
      const creditLimit=parsedCredit??0;
      const liveMembers = workspaceMembers(live.current.workspace, live.current.state, liveSession.user);
      const liveSelfOwner = defaultMemberId(liveMembers, liveSession.user?.id);
      const chosenOwnerId = liveCanChangeOwner ? value('ownerId') : (liveSelfOwner || selfOwner || value('ownerId'));
      if(liveCanChangeOwner && liveMembers.length > 0 && chosenOwnerId && !liveMembers.some(m => m.id === chosenOwnerId)){
        throw new Error('所选客户经理不可用，请重新选择');
      }
      const chosenGrade = liveCanGrade ? value('grade') : '';
      const receipt=await runWithLock({type:'market.customer.create',payload:{input:{name:value('name'),code:value('code'),country:value('country'),city:value('city'),industry:value('industry'),ownerId:chosenOwnerId,grade:chosenGrade,currency:value('currency'),terms:value('terms'),incoterm:value('incoterm'),categories:value('categories'),since:sinceVal,creditLimit}}},snap);
      if(!lock.isCurrent(snap.scope,snap.epoch))return;
      const id=(receipt as {result?:{customerId?:unknown}}|undefined)?.result?.customerId;
      if(typeof id!=='string'||!id)throw new Error('保存回执没有客户编号，请核对原操作结果');
      setCreateSpec(null);live.current.go('crm',id,{customerId:id});
    },
  };
  };
  React.useEffect(() => {
    if (!canCreate && !saving) setCreateSpec(null);
  }, [canCreate, saving]);
  const custAccess = workspace?.access;
  const meUserId = session.user?.id || '';
  const inCustomerTradeScope = React.useMemo(() => {
    if (!customer) return false;
    if (!Array.isArray(manageableCustomers)) return true;
    if (manageableCustomers.includes(customer.id)) return true;
    if (!state) return false;
    const inTeamViews = (k: string, recId?: string) =>
      Boolean(recId && Object.values(custAccess?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === k && r.id === recId)));
    for (const o of state.crm?.opportunities ?? []) {
      const oppWritable = (Boolean(meUserId) && o.ownerId === meUserId) || inTeamViews('opportunity', o.id);
      if (!oppWritable) continue;
      if (o.customerId === customer.id) return true;
      if ((o.devIds ?? []).some(did => state.devs.some(d => d.id === did && d.customerId === customer.id))) return true;
    }
    for (const d of state.devs ?? []) {
      if (d.customerId === customer.id && ((Boolean(meUserId) && d.ownerId === meUserId) || inTeamViews('development', d.id))) return true;
    }
    for (const ord of state.orders ?? []) {
      if (ord.customerId === customer.id && (!ord.governance || ord.governance.status === 'approved') && isOrderWritableInScope(ord, state, custAccess, meUserId)) return true;
    }
    for (const qt of state.market?.quotations ?? []) {
      if (qt.customerId === customer.id && qt.approval?.status === 'approved' && !isQuotationWriteOutOfScope(qt, state, custAccess, meUserId)) return true;
    }
    return false;
  }, [customer, manageableCustomers, state, custAccess, meUserId]);
  const canCollabFollowUp = canMaintainCustomer || Boolean(canCreate && inCustomerTradeScope);
  const openCreate = () => { setCreateSpec(buildCreateSpec(lock.capture())); };
  const createCustomerButton = canCreate ? <Button variant="primary" icon={Plus} disabled={unavailable} data-ai-guide="crm.create" data-ai-guide-label={uiText("新建客户")} onClick={openCreate}>{uiText("新建客户")}</Button> : null;
  const listActions = <>{(canCreate || saving) && <BaseDataImportButton kind="customer" disabled={unavailable} />}</>;
  const calendarSource = route.sourcePosition?.view === 'calendar' && !!session.sessionKey && route.sourcePosition.scope === `${session.sessionKey}:${workspace?.id || ''}` && canOpenView(View.Calendar) ? route.sourcePosition : undefined;
  const detailBackButton = calendarSource
    ? <Button variant="quiet" icon={ArrowLeft} onClick={() => go('calendar', undefined, { sourcePosition: calendarSource })}>{uiText("返回日历")}</Button>
    : <Button variant="quiet" icon={ArrowLeft} onClick={() => go('crm')}>{uiText("客户列表")}</Button>;
  const detailCustomerActions = <>{detailBackButton}<Select aria-label={uiText("选择客户")} value={customer?.id || ''} disabled={unavailable || creating} onChange={event => { if (event.target.value) go('crm', event.target.value, { customerId: event.target.value }); }} options={[{ value: '', label: '选择客户' }, ...(state?.customers || []).map(c => ({ value: c.id, label: c.name + ' · ' + c.code, preserveLabel: true }))]} /></>;
  const customerActions = <>{detailCustomerActions}{(canCreate || saving) && <BaseDataImportButton kind="customer" disabled={unavailable} />}{canCreate && <Button icon={Plus} disabled={unavailable} onClick={openCreate}>{uiText("新建客户")}</Button>}</>;
  if(createSpec&&(canCreate||saving))return <ModuleEditorPage spec={createSpec} onClose={()=>setCreateSpec(null)}/>;
  // 未指定客户时始终先进入客户管理列表主页（0 / 1 / N 个客户统一入口），不再因单客户自动跳入详情。
  if(!requestedId&&state)return <CustomerList state={state} currentUserId={session.user?.id} actions={listActions} createAction={createCustomerButton} onCreate={canCreate ? openCreate : undefined} createDisabled={unavailable} onOpen={id=>go('crm',id,{customerId:id})}/>;
  const emailValid = (email?:string):email is string => !!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const customerEmail = contacts.find(item=>emailValid(item.email))?.email;
  // Mail goes out through the smart mailbox so it stays with the customer; the mailbox opens a draft linked to this customer.
  const writeMail = (email?: string) => { if (!emailValid(email)) { setFailure('请先为联系人填写有效邮箱'); return; } setComposeIntent({ to: email!, subject: '', links: customer ? [{ kind: 'customer', id: customer.id }] : [] }, composeIntentScope(session, workspace?.id)); go('emails'); };
  const openNewQuoteForCustomer = (customerId: string) => {
    const key = quoteOriginStorageKey(session.user?.id, workspace?.id);
    try { if (key && typeof sessionStorage !== 'undefined') sessionStorage.removeItem(key); } catch { /* ignore */ }
    go('quotations', undefined, { customerId, section: 'new-for-customer' });
  };
  if (!customer) return <MistPage><PageHeader title={uiText("客户管理")} actions={customerActions}/><EmptyState title={uiText(!state ? loading ? '正在读取客户' : '客户资料未读取' : requestedId ? '没有找到指定客户' : '还没有客户档案')} action={!error && requestedId && state ? <Button onClick={() => void refresh()}>{uiText("重新读取")}</Button> : undefined} />{error && <FailureNotice title="客户资料未读取" detail={error} retry={() => void refresh()} retryLabel="重新读取" />}</MistPage>;
  const currentBizYear = businessDate(businessNow()).slice(0, 4);
  const yearOrders=orders.filter(order=>{ if(['已作废','已取消'].includes(order.state)) return false; const day=safeBusinessDate(order.createdAt); return isCalendarDay(day)&&day.slice(0,4)===currentBizYear; }),orderTotals=customerCurrencyTotals(yearOrders,customer.currency),receivableTotals=customerCurrencyTotals(invoices.map(invoice=>({currency:invoice.currency,amount:invoice.open})),customer.currency),receivableText=receivableTotals.map(row=>`${formatMoneyText(row.minor/100)} ${row.currency}`).join(' · ');
  const start = new Date(customer.since).getTime(), years = Number.isFinite(start) ? Math.max(0, (businessNow().getTime() - start) / (365.25 * 24 * 3600 * 1000)).toFixed(1) : '—';
  const contactList = <div className="mist-related">{contacts.length ? contacts.map(item => {
    const isPrimary = primaryContactIds.has(item.id);
    return <button key={item.id} type="button" onClick={() => { openContact({ ...item, primary: isPrimary }); setFailure(''); }}><Avatar name={item.name} identityKey={`contact:${item.id}`} tone={item.tone} /><span><b style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>{item.name}{isPrimary && <Pill tone="accent" plain>{uiText('主联系人')}</Pill>}</b><small>{item.role} · {item.email || item.phone || uiText('待补充联系方式')}</small></span></button>;
  }) : <EmptyState compact title={uiText("还没有联系人")} action={canMaintainContacts?<Button onClick={() => openContact({ name: '', role: '', email: '', phone: '' })}>{uiText("添加联系人")}</Button>:undefined} />}</div>;
  const outOfScopeBlocked = !inCustomerTradeScope ? '所选客户不在当前可维护范围内' : '';
  const newTradeBlocked = outOfScopeBlocked || (customerArchived ? '客户已停用，请先在关系档案恢复后再新建业务' : customerHeld || '');
  const newDevBlocked = outOfScopeBlocked || (customerArchived ? '客户已停用，请先在关系档案恢复后再新建开发案' : '');
  return <MistPage>
    <IdentityHeader thumb={<span className="mist-thumb" data-size="lg" style={{ fontSize: 22, fontWeight: 300, color: 'var(--mist-accent-ink)', background: 'var(--mist-accent-tint)' }}>{customer.name.slice(0, 2)}</span>}
      meta={[[customer.country, customer.city].filter(Boolean).join(' · '), customer.industry, <Mono key="code">{customer.code}</Mono>].filter(Boolean)} title={<>{customer.name}</>}
      facts={[{ label: '客户经理', value: <><Avatar name={customer.owner} identityKey={customer.ownerId} size="xs" />{customer.owner}</> }, { label: '等级', value: <Pill tone={customer.grade ? "accent" : "neutral"}>{customer.grade || uiText('未评级')}</Pill> }, ...(canShipments && plannedShippingPlans.length > 0 ? [{ label: uiText('出运计划'), value: <Pill tone="accent">{ui`${plannedShippingPlans.length} 项`}</Pill> }] : [])]}
      actions={<>{detailCustomerActions}{canQuote&&<Button icon={FileText} disabled={!!newTradeBlocked} title={newTradeBlocked ? uiText(newTradeBlocked) : undefined} data-ai-guide="crm.detail.new-quote" data-ai-guide-label={uiText("新建报价")} onClick={() => openNewQuoteForCustomer(customer.id)}>{uiText("新建报价")}</Button>}{canOrder&&<Button icon={ShoppingBag} disabled={!!newTradeBlocked} title={newTradeBlocked ? uiText(newTradeBlocked) : undefined} onClick={() => go('orders/new', undefined, { customerId: customer.id })}>{uiText("新建订单")}</Button>}{canShipments&&<Button icon={Ship} onClick={() => go('shipments', undefined, { section: 'plans', customerId: customer.id })}>{uiText("出运计划")}{plannedShippingPlans.length > 0 && <Pill tone="accent" plain>{plannedShippingPlans.length}</Pill>}</Button>}{canReadCrm&&canCollabFollowUp&&<Button icon={MessageSquarePlus} disabled={!!customerArchived} title={customerArchived ? uiText('客户已停用，请先恢复客户档案') : undefined} onClick={() => { selectTab('followups'); setFollowUpSignal(n => n + 1); }}>{uiText("记跟进")}</Button>}{canMail&&<Button icon={Mail} disabled={!customerEmail} title={customerEmail ? undefined : uiText('请先添加含有效邮箱的联系人')} onClick={() => writeMail(customerEmail)}>{uiText("写邮件")}</Button>}{canDevelop&&<Button variant="primary" icon={Plus} disabled={!!newDevBlocked} title={newDevBlocked ? uiText(newDevBlocked) : undefined} onClick={() => go('development/new', undefined, { customerId: customer.id })}>{uiText("新建开发案")}</Button>}{canMaintainCustomer&&<IconButton icon={Ellipsis} label={uiText("编辑客户资料")} onClick={() => { const limitText = Number.isFinite(customer.creditLimit) ? String(customer.creditLimit) : ''; const origin = customerProfileSource(customer); setEdit({ ...customer }); setEditCreditLimit(limitText); setEditOrigin(origin); setEditInitialSnapshot(origin + '|' + limitText); setFailure(''); profileUnsaved.restore(); }} />}</>} />
    {customerArchived && <Banner variant="status" tone="bad" title={uiText('客户档案已停用')}>{uiText('客户已停用，新建报价、订单、开发案及联系人维护已暂停，请先在关系档案中恢复。')}</Banner>}
    {customerHeld && <Banner variant="status" tone="bad" title={uiText('客户往来已冻结')}>{uiText(customerHeld)}</Banner>}
    {!edit && !contact && !deleteContact && !pending && (error || failure) && <FailureNotice title={"操作尚未完成"} detail={failure || error} />}
    <Tabs value={effectiveTab} onChange={selectTab} options={[{ value: 'overview', label: '概览' }, { value: 'quotes', label: '报价', count: quotes.length }, { value: 'orders', label: '订单', count: orders.length }, { value: 'shipments', label: '在途出运', count: shipments.length }, { value: 'dev', label: '开发', count: devs.length }, ...(canReadCrm ? [{ value: 'followups', label: '跟进', count: (state?.crm?.followUps ?? []).filter(row => row.customerId === customer.id).length }, { value: 'opportunities', label: '商机', count: (state?.crm?.opportunities ?? []).filter(row => row.customerId === customer.id && !['won', 'lost'].includes(row.stage)).length }] : []), { value: 'mail', label: '邮件' }, { value: 'contacts', label: '联系人', count: contacts.length }, { value: 'files', label: '文件', count: files.length }]} />
    <StatGrid>
      <StatCard icon={BadgeDollarSign} label={uiText("今年下单")} value={<CustomerCurrencyValues totals={orderTotals}/>} foot={`共 ${yearOrders.length} 个订单`} />
      <StatCard icon={ClipboardList} label={uiText("在途订单")} value={active.length} unit={uiText("单")} foot={active.map(order => order.code).join(' · ')} onClick={() => selectTab('orders')} />
      <StatCard icon={Wallet} label={uiText("应收余额")} value={<CustomerCurrencyValues totals={receivableTotals}/>} foot={ui`${invoices.length} 张发票`} onClick={canReadFinance ? () => go('payment-vouchers', undefined, { section: 'open', customerId: customer.id }) : undefined} />
      <StatCard icon={CalendarClock} label={uiText("合作时长")} value={years} unit={uiText("年")} foot={customer.since ? `${uiText("起始")} ${customer.since}` : undefined} />
    </StatGrid>
    <div className="mist-detail" data-layout="main-rail">
      <div>
        {effectiveTab === 'overview' && <Banner tone="ai" icon={Sparkles} title={uiText("小竹洞察")} actions={<Button size="sm" variant="ai" onClick={() => openAI(`仅根据以下已读取事实概括客户 ${customer.name}（${customer.code}）：${active.length} 个在途订单，${devs.length} 个开发案，待收 ${receivableText}。说明缺失信息，不要推断未提供的对客沟通或承诺。`)}>{uiText("展开")}</Button>}>{customer.name}{uiText(" 当前有 ")}{active.length}{uiText(" 个在途订单、")}{devs.length}{uiText(" 个开发案；待收 ")}{receivableText}。</Banner>}
        {effectiveTab === 'quotes' && <Card><CardHeader title={uiText("报价")} tools={canReadQuotes ? <Button variant="quiet" size="sm" onClick={() => go('quotations', undefined, { customerId: customer.id })}>{uiText("全部报价")}</Button> : undefined} />
          <DataTable density={density} ariaLabel={uiText("客户报价")} rows={quotes.slice(quotesPagination.start, quotesPagination.end)} rowKey={q => q.id} onRowClick={canReadQuotes ? q => go('quotations', q.id, { customerId: customer.id, detail: 'full' }) : undefined} empty={<EmptyState compact icon={FileText} title={uiText("还没有报价")} action={canQuote && !newTradeBlocked ? <Button onClick={() => openNewQuoteForCustomer(customer.id)}>{uiText("新建报价")}</Button> : undefined} />} columns={[
            { key: 'code', header: '报价单', width: 'minmax(160px,1.4fr)', render: q => <ObjectCell name={<Mono>{q.code}</Mono>} meta={maskCustomerSupplierText(q.season || q.deliveryTerms)} /> },
            { key: 'lines', header: '条目', width: 'minmax(120px,1.2fr)', hideOnMobile: true, render: q => <span className="mist-col" style={{ gap: 2 }}><span>{maskCustomerSupplierText(q.lines[0]?.name) || '—'}</span>{q.lines.length > 1 && <small className="mist-muted">{uiText(`等 ${q.lines.length} 项`)}</small>}</span> },
            { key: 'total', header: '金额', width: '120px', align: 'right', render: q => { const total = Number(q.total); return <b className="mist-cell-strong mist-num">{Number.isFinite(total) ? formatMoneyText(total) : '—'} <span className="mist-muted">{q.currency}</span></b>; } },
            { key: 'valid', header: '有效期', width: '96px', hideOnMobile: true, render: q => <span className="mist-num">{q.validUntil}</span> },
            { key: 'stage', header: '状态', width: '112px', render: q => <Pill tone={QUOTE_TONE[quotationStage(q)]}>{quotationStageLabel(q)}</Pill> },
          ]} footer={quotesPagination.pages > 1 ? <Pagination page={quotesPagination.currentPage} pages={quotesPagination.pages} onChange={quotesPagination.setPage} /> : undefined} /></Card>}
        {(effectiveTab === 'overview' || effectiveTab === 'orders') && <Card><CardHeader title={uiText("订单")} tools={canReadOrders ? <Button variant="quiet" size="sm" onClick={() => go('orders', undefined, { customerId: customer.id })}>{uiText("全部订单")}</Button> : undefined} />
          <DataTable density={density} ariaLabel={uiText("客户订单")} rows={orders.slice(ordersPagination.start, ordersPagination.end)} rowKey={order => order.id} onRowClick={canReadOrders ? order => go('orders/detail', order.id, { customerId: customer.id }) : undefined} empty={<EmptyState compact title={uiText("还没有订单")} action={canOrder && !newTradeBlocked ? <Button onClick={() => go('orders/new', undefined, { customerId: customer.id })}>{uiText("新建订单")}</Button> : undefined} />} columns={[
            { key: 'id', header: '订单', width: 'minmax(180px,1.6fr)', render: order => <ObjectCell thumb={<Thumb src={IMG[order.img]} icon={Layers} size="sm" />} name={<Mono>{order.code}</Mono>} meta={order.season} /> },
            { key: 'a', header: '金额', width: '120px', align: 'right', render: order => <b className="mist-cell-strong mist-num">{fmt(order.amount, 2)} <span className="mist-muted">{order.currency}</span></b> },
            { key: 'd', header: '交期', width: '88px', hideOnMobile: true, render: order => <span className="mist-num">{order.due}</span> },
            { key: 's', header: '状态', width: '120px', render: order => <Pill tone={order.tone}>{order.state}</Pill> },
          ]} footer={ordersPagination.pages > 1 ? <Pagination page={ordersPagination.currentPage} pages={ordersPagination.pages} onChange={ordersPagination.setPage} /> : undefined} /></Card>}
        {effectiveTab === 'shipments' && <Card><CardHeader title={uiText("在途出运")} tools={canReadShipments ? <Button variant="quiet" size="sm" onClick={() => go('shipments', undefined, { customerId: customer.id })}>{uiText("货运管理")}</Button> : undefined} />
          <DataTable density={density} ariaLabel={uiText("客户在途出运")} rows={shipments.slice(shipmentsPagination.start, shipmentsPagination.end)} rowKey={s => s.id} onRowClick={canReadShipments ? s => go('shipments', s.id, { detail: 'full', customerId: customer.id }) : undefined} empty={<EmptyState compact icon={Ship} title={uiText("还没有在途出运")} />} columns={[
            { key: 'code', header: '出运单', width: 'minmax(160px,1.3fr)', render: s => <ObjectCell name={<Mono>{s.code}</Mono>} meta={uiText(s.domain === 'fabric' ? '面料业务' : '成衣业务')} /> },
            { key: 'route', header: '收货方 / 路线', width: 'minmax(150px,1.4fr)', hideOnMobile: true, render: s => { const portText = [maskSupplierLocation(s.portOfLoading, state, canReadSuppliers), maskSupplierLocation(s.portOfDischarge, state, canReadSuppliers)].filter(Boolean).join(' → '); return <span className="mist-col" style={{ gap: 2 }}><span>{maskCustomerSupplierText(s.consignee) || '—'}</span>{portText && <small className="mist-muted">{portText}</small>}</span>; } },
            { key: 'date', header: '计划日期', width: '100px', hideOnMobile: true, render: s => <span className="mist-num">{s.plannedDate || uiText('待定')}</span> },
            { key: 'state', header: '状态', width: '104px', render: s => { const info = s.delivered ? { label: '已签收', tone: 'ok' as Tone } : (Object.hasOwn(SHIPMENT_STATE_LABEL, s.state) ? SHIPMENT_STATE_LABEL[s.state] : { label: s.state, tone: 'neutral' as Tone }); return <Pill tone={info.tone}>{uiText(info.label)}</Pill>; } },
          ]} footer={shipmentsPagination.pages > 1 ? <Pagination page={shipmentsPagination.currentPage} pages={shipmentsPagination.pages} onChange={shipmentsPagination.setPage} /> : undefined} /></Card>}
        {(effectiveTab === 'overview' || effectiveTab === 'dev') && <Card><CardHeader title={uiText("进行中的开发")} sub={ui`${devs.length} 个开发案`} tools={canReadDev ? <Button variant="quiet" size="sm" onClick={() => go('development', undefined, { customerId: customer.id })}>{uiText("开发与寻样")}</Button> : undefined} />
          <DataTable density={density} ariaLabel={uiText("客户开发案")} rows={devs.slice(devsPagination.start, devsPagination.end)} rowKey={dev => dev.id} onRowClick={canReadDev ? dev => go('development/detail', dev.id, { customerId: customer.id, versionId: dev.currentVersionId ?? undefined }) : undefined} empty={<EmptyState compact title={uiText("还没有开发案")} />} columns={[
            { key: 'n', header: '开发对象', width: 'minmax(200px,2fr)', render: dev => <ObjectCell thumb={<Thumb src={IMG[dev.img]} size="sm" />} name={maskCustomerSupplierText(dev.name)} meta={<Mono>{dev.code}</Mono>} /> },
            { key: 'st', header: '阶段', width: '120px', hideOnMobile: true, render: dev => <><StageProgress total={5} current={dev.stage} /><span className="mist-cell-sub" style={{ marginTop: 6 }}>{uiText(STAGES[dev.stage])}</span></> },
            { key: 's', header: '状态', width: '118px', render: dev => <Pill tone={dev.tone}>{dev.state}</Pill> },
          ]} footer={devsPagination.pages > 1 ? <Pagination page={devsPagination.currentPage} pages={devsPagination.pages} onChange={devsPagination.setPage} /> : undefined} /></Card>}
        {canReadCrm && state?.crm && (effectiveTab === 'overview' || effectiveTab === 'opportunities') && <OpportunityPanel customer={customer} state={state} can={canMaintainCustomer} canCollaborate={canCreate} />}
        {canReadCrm && state?.crm && effectiveTab === 'followups' && <FollowUpPanel customer={customer} state={state} can={canMaintainCustomer} canCollaborate={canCreate} openSignal={followUpSignal} onOpenSignalConsumed={() => setFollowUpSignal(0)} />}
        {state && effectiveTab === 'mail' && <CustomerMailPanel customer={customer} state={state} />}
        {effectiveTab === 'contacts' && <Card><CardHeader title={uiText("联系人")} tools={canMaintainContacts?<IconButton icon={Plus} label={uiText("添加联系人")} onClick={() => { openContact({ name: '', role: '', email: '', phone: '' }); setFailure(''); }} />:undefined} />{contactList}</Card>}
        {effectiveTab === 'files' && <Card><CardHeader title={uiText("客户关联文件")} /><DataTable ariaLabel={uiText("客户关联文件")} density={density} rows={files.slice(filesPagination.start, filesPagination.end)} rowKey={file => file.id} onRowClick={file => filePreview.open(file, files)} empty={<EmptyState compact title={uiText("还没有关联文件")} description={uiText("开发案及沟通记录的附件会汇总到这里。")} />} columns={[
          { key: 'name', header: '文件', render: file => <span className="mist-file"><span>{maskCustomerSupplierText(file.name)}</span></span> }, { key: 'size', header: '大小', render: file => `${Math.ceil(file.size / 1024)} KB` }, { key: 'download', header: '下载', render: file => <IconButton icon={Download} size="sm" label={ui`下载 ${maskCustomerSupplierText(file.name)}`} onClick={event => { event.stopPropagation(); void downloadFile({ ...file, name: maskCustomerSupplierText(file.name) }).catch(problem => setFailure(problem instanceof Error ? problem.message : '下载失败')); }} /> },
        ]} footer={filesPagination.pages > 1 ? <Pagination page={filesPagination.currentPage} pages={filesPagination.pages} onChange={filesPagination.setPage} /> : undefined} />{filePreview.node}</Card>}
      </div>
      <div className="mist-detail-rail">
        <Card><CardHeader title={uiText("档案")} /><KeyValue items={[{ label: '结算币种', value: customer.currency }, { label: '付款条款', value: customer.terms }, { label: '贸易术语', value: customer.incoterm }, { label: '主要品类', value: customer.categories }, { label: '信用额度', value: `${fmt(customer.creditLimit, 2)} ${customer.currency}` }]} /></Card>
        {effectiveTab !== 'contacts' && <Card><CardHeader title={uiText("联系人")} tools={canMaintainContacts?<IconButton icon={Plus} label={uiText("添加联系人")} size="sm" onClick={() => { openContact({ name: '', role: '', email: '', phone: '' }); setFailure(''); }} />:undefined} />{contactList}</Card>}
        {canReadCrm && state?.crm && effectiveTab !== 'followups' && <FollowUpPanel customer={customer} state={state} can={canMaintainCustomer} canCollaborate={canCreate} compact />}
        <Card><CardHeader title={uiText("沟通动态")} tools={<IconButton icon={TrendingUp} label={uiText("业务动态统计")} size="sm" onClick={() => setFrequency(true)} />} /><Timeline events={events.map(event => ({ who: event.actor, when: formatEventTime(event.at), text: event.text }))} />{!events.length && <EmptyState compact title={uiText("暂无动态")} />}</Card>
      </div>
    </div>
    <Drawer open={!!contact} onClose={closeContact} title={uiText(!canMaintainContacts?'联系人':contact?.id ? '编辑联系人' : '添加联系人')} footer={<><Button disabled={busy} onClick={closeContact}>{uiText(canMaintainContacts && !hasPending ? '取消' : '关闭')}</Button>{canMaintainContacts&&contact?.id && <Button variant="danger" disabled={busy || saving || hasPending} onClick={() => { setFailure(''); setDeleteContact(true); }}>{uiText("删除")}</Button>}{canMaintainContacts&&<Button variant="primary" loading={busy} disabled={busy || saving || hasPending} onClick={() => void saveContact()}>{uiText("保存")}</Button>}</>}>
      {failure && !deleteContact && <div ref={localFailure}><Banner tone={hasPending ? 'warn' : 'bad'} title={uiText(hasPending ? '结果待核对' : '联系人未保存')}>{failure}</Banner></div>}<fieldset className="mist-form-lock" disabled={busy || saving || hasPending}><FormGrid>{(['name', 'role', 'email', 'phone'] as const).map((key, index) => <Field key={key} label={uiText(['姓名', '职责', '邮箱', '电话'][index])} required={key === 'name'}><TextInput aria-label={uiText(['姓名', '职责', '邮箱', '电话'][index])} disabled={busy || saving || hasPending} readOnly={!canMaintainContacts} type={key === 'email' ? 'email' : 'text'} value={contact?.[key] ?? ''} onChange={event => setContact(value => ({ ...value, [key]: event.target.value }))} /></Field>)}{canMaintainContacts ? <Checkbox label={uiText('主联系人')} disabled={busy || saving || hasPending} checked={!!contact?.primary} onChange={primary => setContact(value => ({ ...value, primary }))} /> : contact?.primary ? <span className="mist-note">{uiText('主联系人')}</span> : null}</FormGrid></fieldset>
      {canMail&&contact?.id&&contact?.email && <Button icon={Mail} disabled={busy || saving || hasPending || !emailValid(contact.email)} onClick={() => writeMail(contact.email)}>{uiText("写邮件")}</Button>}
    </Drawer>
    <Dialog open={deleteContact} onClose={closeDelete} title={uiText("删除联系人？")} description={contact?.name ? <>{contact.name}</> : undefined} footer={<><Button disabled={busy} onClick={closeDelete}>{uiText("取消")}</Button><Button variant="danger" loading={busy} disabled={busy || saving || hasPending} onClick={() => void removeContact()}>{uiText("删除联系人")}</Button></>}>
      {failure && <div ref={localFailure}><Banner tone={hasPending ? 'warn' : 'bad'} title={uiText(hasPending ? '结果待核对' : '删除未完成')}>{failure}</Banner></div>}
    </Dialog>
    <Drawer open={!!edit} onClose={closeProfile} title={uiText("编辑客户资料")} size="lg" footer={<><Button disabled={busy} onClick={closeProfile}>{uiText(hasPending ? "关闭" : "取消")}</Button><Button variant="primary" loading={busy} disabled={busy || saving || hasPending} onClick={() => void saveProfile()}>{uiText("保存资料")}</Button></>}>
      {failure && <div ref={localFailure}><Banner tone={hasPending ? 'warn' : 'bad'} title={uiText(hasPending ? '结果待核对' : '资料未保存')}>{failure}</Banner></div>}<fieldset className="mist-form-lock" disabled={busy || saving || hasPending}><FormGrid>{(['name', 'country', 'city', 'industry', 'grade', 'terms', 'incoterm', 'categories', 'since'] as const).map((key, index) => <Field key={key} label={uiText(['客户名称', '国家', '城市', '行业', '等级', '付款条款', '贸易术语', '主要品类', '合作起始日'][index])} required={key === 'name'} group={key === 'incoterm'}>{key === 'incoterm' ? <IncotermPlaceInput disabled={busy || saving || hasPending} value={edit?.incoterm ?? ''} onChange={incoterm => setEdit(value => value ? { ...value, incoterm } : value)} /> : CUSTOMER_CHOICES[key] ? <OptionInput disabled={busy || saving || hasPending || (key==='grade'&&!canGrade)} ariaLabel={['客户名称', '国家', '城市', '行业', '等级', '付款条款', '贸易术语', '主要品类', '合作起始日'][index]} options={CUSTOMER_CHOICES[key]!} value={edit?.[key] ?? ''} onChange={next => setEdit(value => value ? { ...value, [key]: next } : value)} /> : <TextInput disabled={busy || saving || hasPending} type={key === 'since' ? 'date' : 'text'} value={edit?.[key] ?? ''} onChange={event => setEdit(value => value ? { ...value, [key]: event.target.value } : value)} />}</Field>)}<Field label={uiText("客户经理")}><Select aria-label={uiText("客户经理")} disabled={busy || saving || hasPending || !canChangeOwner} value={edit?.ownerId ?? ''} onChange={event => setEdit(value => value ? { ...value, ownerId: event.target.value } : value)} options={memberSelectOptions(members, { current: { id: edit?.ownerId, name: edit?.owner } })} /></Field><Field label={uiText("结算币种")}><Select disabled={busy || saving || hasPending || (!canCredit&&Number(editCreditLimit)>0) || (Boolean(customerHeld)&&(customer.creditLimit>0||Number(editCreditLimit)>0))} aria-label={uiText("结算币种")} value={edit?.currency ?? 'USD'} onChange={event => setEdit(value => value ? { ...value, currency: event.target.value } : value)} options={withCurrent(CURRENCIES, edit?.currency || 'USD')} /></Field><Field label={uiText("信用额度（结算币种）")}><TextInput disabled={busy || saving || hasPending} readOnly={!canCredit || (Boolean(customerHeld) && (editCreditLimit.trim() === String(customer.creditLimit) || Number(editCreditLimit) === customer.creditLimit))} type="number" min={0} step="0.01" value={editCreditLimit} onChange={event => setEditCreditLimit(event.target.value)} /></Field></FormGrid></fieldset>
    </Drawer>
    <Dialog open={frequency} onClose={() => setFrequency(false)} title={uiText("业务动态统计")}><KeyValue items={[{ label: '全部业务动态', value: events.length }, { label: '最近 30 天业务动态', value: events.filter(event => { const t = new Date(event.at).getTime(); return Number.isFinite(t) && businessNow().getTime() - t <= 30 * 86400000; }).length }, { label: '最近业务动态', value: events[0] ? formatEventTime(events[0].at) : uiText('暂无记录') }]} /></Dialog>
    {contactUnsaved.dialog}
    {profileUnsaved.dialog}
  </MistPage>;
}
