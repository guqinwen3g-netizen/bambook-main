import { addToMap } from '../../../../server/src/shared/numericMap';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { useTeamOriginLookup } from '../runtime/teamView';
import {businessDate,businessNow,businessToday} from '../runtime/businessClock';
import {OrderProductThumb} from './OrderProductThumb';
/**
 * T3 宽表列表模板 —— 对应真实模块：订单管理（OrderManager）及所有纯记录列表。
 * 结构：页头 → 汇总统计卡（可选）→ Tabs → 工具栏 → 全宽数据表（可排序）
 */
import React from 'react';
import {orderLocked} from './OrderTermination';
import { ChevronRight, ClipboardList, Download, Plus, SearchX, Ship, Upload, Wallet, AlertTriangle } from 'lucide-react';
import { Avatar, Banner, Button, Card, DataTable, Dropdown, EmptyState, Icon, MistPage, Mono, ObjectCell, PageHeader, Pagination, Pill, SearchField, sortTableRows, StatCard, StatGrid, Tabs, TextLink, Thumb, Toolbar, type Column, type DataTableSort } from '../../../../components/mist';
import { fmt } from '../data';
import { formatOrderQuantity } from './orderAmounts';
import type { MistOrder, MistOrderLine } from '../../../../server/src/shared/mistWorkspace';
import { isOverdueMistInvoice, orderDueSummary } from '../../../../server/src/shared/mistWorkspacePure';
import { useMistWorkspace } from '../runtime/workspace';
import { useNav } from '../nav';
import type {OrderGovernanceFields} from '../../../../server/src/shared/mistOrderGovernance';
import { useMistSession } from '../runtime/auth';
import { preferredDomain, rememberPreferredDomain } from '../runtime/domainPreference';
import { OrderSourceDialog } from './OrderSourceDialog';
import { FailureNotice } from '../runtime/FailureNotice';
import { loadWithTransientRetry } from '../runtime/chunkRecovery';
const LazyOrderExcelImportDialog = React.lazy(() => loadWithTransientRetry(() => import('./OrderExcelImportDialog').then(module => ({ default: module.OrderExcelImportDialog }))));
import { InternalDeliveryInbox } from './InternalDeliveryPanel';
import { internalDeliveryTotals } from '../../../../server/src/shared/mistInternalDelivery';
import { View } from '../../../../types';
import { currentLineStage, orderLineFlags } from './orderLineTrack';
import { useDevice } from '../runtime/devicePreferences';
import { buildSafeCsv, downloadGeneratedBlob, requestGeneratedExport, sanitizeExportFilename } from '../runtime/exportRequests';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
const approvalOf=(order:MistOrder)=>(order as MistOrder&{governance?:OrderGovernanceFields}).governance?.status;
/** BB-ORD-7：已作废 / 已取消订单默认不在列表与统计中，可按主单审批筛选查看。 */
/** Internal fabric supply without an agreed transfer price has no external amount. */
const internalUnpriced = (order: MistOrder) => !!(order as MistOrder&{governance?:OrderGovernanceFields}).governance?.contract?.internalSupply && order.amount === 0;

export const isTerminatedOrder=(order:MistOrder)=>['void','cancelled'].includes(approvalOf(order)||'');
const approvalLabel=(order:MistOrder)=>({draft:'订单草稿',pending:'待主单审批',approved:'主单已批准',rejected:'主单已退回',void:'已作废',cancelled:'已取消'}[approvalOf(order)||'']||'待补主单审批');

/** Export the displayed records as a real UTF-8 spreadsheet-compatible file. */
export function downloadMistCsv(filename: string, headings: string[], rows: Array<Array<string | number | null | undefined>>, options: { direct?: boolean } = {}) {
  const safeName = sanitizeExportFilename(filename, 'export.csv');
  const blob = new Blob([buildSafeCsv(headings, rows)], { type: 'text/csv;charset=utf-8' });
  const run = () => downloadGeneratedBlob(blob, safeName);
  if (options.direct) run(); else requestGeneratedExport({ filename: safeName, rowCount: rows.length, run });
  return blob;
}

export function mistDate(value: string): Date | null {
  const normalized = /^\d{2}\/\d{2}$/.test(value) ? `${businessDate(businessNow()).slice(0, 4)}-${value.replace('/', '-')}` : value;
  const date = new Date(normalized.includes('T') ? normalized : `${normalized}T12:00:00+08:00`);
  return Number.isFinite(date.getTime()) ? date : null;
}

const isValidMonthDay = (month: string, day: string) => {
  const m = Number(month), d = Number(day);
  return m >= 1 && m <= 12 && d >= 1 && d <= 31;
};

export function formatOrderDueLabel(summary: string): string {
  const trimmed = summary.trim();
  if (!trimmed) return '';
  const single = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (single) {
    const [, , month, day] = single;
    return isValidMonthDay(month, day) ? `${month}/${day}` : trimmed;
  }
  const range = /^(\d{4})-(\d{2})-(\d{2})\s*~\s*(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (range) {
    const [, y1, m1, d1, y2, m2, d2] = range;
    if (!isValidMonthDay(m1, d1) || !isValidMonthDay(m2, d2)) return trimmed;
    return y1 === y2 ? `${m1}/${d1} ~ ${m2}/${d2}` : `${y1.slice(2)}/${m1}/${d1} ~ ${y2.slice(2)}/${m2}/${d2}`;
  }
  return trimmed;
}
const EMPTY_ORDERS: MistOrder[] = [];
const EMPTY_ORDER_LINES: MistOrderLine[] = [];
type OrderListFilterDraft = {
  q: string;
  status: string;
  approvalFilter: string;
  page: number;
};
const DEFAULT_ORDER_LIST_FILTERS: OrderListFilterDraft = {
  q: '',
  status: 'all',
  approvalFilter: 'all',
  page: 1,
};
const VALID_APPROVAL_FILTERS = new Set(['all', 'draft', 'pending', 'approved', 'rejected', 'void', 'cancelled']);
const orderListFilterKey = (scopeKey: string) => `mist.orders.filters.${scopeKey}`;
function readOrderListFilters(scopeKey: string): OrderListFilterDraft {
  try {
    if (typeof sessionStorage === 'undefined') return DEFAULT_ORDER_LIST_FILTERS;
    const raw = sessionStorage.getItem(orderListFilterKey(scopeKey));
    if (!raw) return DEFAULT_ORDER_LIST_FILTERS;
    const parsed = JSON.parse(raw) as Partial<OrderListFilterDraft>;
    const page = typeof parsed?.page === 'number' && Number.isInteger(parsed.page) && parsed.page >= 1 ? parsed.page : 1;
    return {
      q: typeof parsed?.q === 'string' ? parsed.q : '',
      status: typeof parsed?.status === 'string' && parsed.status ? parsed.status : 'all',
      approvalFilter: typeof parsed?.approvalFilter === 'string' && VALID_APPROVAL_FILTERS.has(parsed.approvalFilter) ? parsed.approvalFilter : 'all',
      page,
    };
  } catch {
    return DEFAULT_ORDER_LIST_FILTERS;
  }
}
function writeOrderListFilters(scopeKey: string, filters: OrderListFilterDraft) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (!filters.q && filters.status === 'all' && filters.approvalFilter === 'all' && filters.page === 1) {
      sessionStorage.removeItem(orderListFilterKey(scopeKey));
    } else {
      sessionStorage.setItem(orderListFilterKey(scopeKey), JSON.stringify(filters));
    }
  } catch {
    /* ignore storage quota/unavailable errors */
  }
}

export function OrderListPage() {
  const locale = useInterfaceLanguage();
  const countUnit = (count: number, zh: string, enSingular: string, enPlural: string) =>
    locale === 'en-US' ? (count === 1 ? enSingular : enPlural) : zh;
  const density = useDevice('density');
  const { go, route } = useNav();
  const { state, loading, saving, error, refresh, workspace } = useMistWorkspace();
  const session = useMistSession(), canWrite = session.hasPermission('orders:write');
  const filterScopeKey = `${session.user?.id || 'anon'}:${workspace?.id || 'default'}`;
  const filterResetKey = `${session.sessionKey}:${filterScopeKey}`;
  const [tab, setTab] = React.useState<'garment' | 'fabric'>(() => route.section === 'fabric' ? 'fabric' : route.section === 'garment' ? 'garment' : (preferredDomain({ userId: session.user?.id, workspaceId: workspace?.id, state }) || 'garment'));
  const [filterDraft, setFilterDraft] = React.useState<OrderListFilterDraft>(() => readOrderListFilters(filterScopeKey));
  const [sort, setSort] = React.useState<DataTableSort | null>(null);
  const { q, status, approvalFilter, page } = filterDraft;
  const setQ = React.useCallback((value: string) => setFilterDraft(prev => ({ ...prev, q: value })), []);
  const setStatus = React.useCallback((value: string) => setFilterDraft(prev => ({ ...prev, status: value })), []);
  const setApprovalFilter = React.useCallback((value: string) => setFilterDraft(prev => ({ ...prev, approvalFilter: value })), []);
  const setPage = React.useCallback((value: number) => setFilterDraft(prev => ({ ...prev, page: value })), []);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [importOpen, setImportOpen] = React.useState(false);
  const createBusyRef = React.useRef(false);
  const importKeepOpenRef = React.useRef(false);
  const allOrders = state?.orders ?? EMPTY_ORDERS;
  const prevFilterResetRef = React.useRef(filterResetKey);
  const ready = Boolean(state) && !loading;
  React.useEffect(() => {
    if (prevFilterResetRef.current !== filterResetKey) {
      prevFilterResetRef.current = filterResetKey;
      setFilterDraft(readOrderListFilters(filterScopeKey));
      setSort(null);
      setCreateOpen(false);
      setImportOpen(false);
    } else if (ready && session.user?.id) {
      writeOrderListFilters(filterScopeKey, filterDraft);
    }
  }, [filterResetKey, filterScopeKey, filterDraft, ready, session.user?.id]);
  React.useEffect(() => {
    if (!canWrite && !saving) {
      if (!createBusyRef.current) setCreateOpen(false);
      if (!importKeepOpenRef.current) setImportOpen(false);
    }
  }, [canWrite, saving]);
  React.useEffect(() => {
    if ((route.section === 'fabric' || route.section === 'garment') && route.section !== tab) {
      setTab(route.section);
      setStatus('all');
    }
  }, [route.section, tab, setStatus]);
  const customerId = route.customerId;
  const orderIndex = React.useMemo(() => {
    const linesByOrderId = new Map<string, MistOrderLine[]>();
    for (const line of state?.orderLines ?? EMPTY_ORDER_LINES) {
      const list = linesByOrderId.get(line.orderId);
      if (list) list.push(line); else linesByOrderId.set(line.orderId, [line]);
    }
    const unitTotalsByOrderId = new Map<string, Array<[string, number]>>();
    const lineNotesByOrderId = new Map<string, string>();
    for (const [oid, lines] of linesByOrderId) {
      const totals = new Map<string, number>();
      const notes: string[] = [];
      for (const line of lines) {
        addToMap(totals, line.unit, line.qty);
        if (line.note) notes.push(line.note);
      }
      unitTotalsByOrderId.set(oid, [...totals]);
      if (notes.length) lineNotesByOrderId.set(oid, notes.join(' '));
    }
    const dueSummaryByOrderId = new Map<string, string>();
    for (const order of allOrders) {
      dueSummaryByOrderId.set(order.id, orderDueSummary(order, linesByOrderId.get(order.id) ?? EMPTY_ORDER_LINES));
    }
    const customerNameById = new Map<string, string>();
    for (const customer of state?.customers ?? []) customerNameById.set(customer.id, customer.name);
    return { linesByOrderId, unitTotalsByOrderId, lineNotesByOrderId, dueSummaryByOrderId, customerNameById };
  }, [state, allOrders]);
  const today = businessToday();
  const { garmentCount, fabricCount, family, active, amounts, shipped, partialShipped, unitTotals, overdue, statusOptions } = React.useMemo(() => {
    let garmentCount = 0, fabricCount = 0;
    const family: MistOrder[] = [];
    for (const order of allOrders) {
      if (customerId && order.customerId !== customerId) continue;
      if (!isTerminatedOrder(order)) {
        if (order.type === 'garment') garmentCount++;
        else if (order.type === 'fabric') fabricCount++;
      }
      if (order.type === tab) family.push(order);
    }
    const familyIds = new Set<string>();
    const active: MistOrder[] = [];
    const shipped: MistOrder[] = [];
    let partialShipped = 0;
    const amountByCurrency = new Map<string, number>();
    const unitTotals = new Map<string, number>();
    const states = new Set<string>();
    const DONE_STATES = new Set(['已出运', '履约完成', '已完成', '已取消', '已作废', '待收尾款', '内部交付完成', '已交接']);
    const SHIPPED_STATES = new Set(['已出运', '履约完成', '待收尾款']);
    for (const order of family) {
      familyIds.add(order.id);
      states.add(order.state);
      if (SHIPPED_STATES.has(order.state)) shipped.push(order);
      if (order.state === '部分出运') partialShipped++;
      if (approvalOf(order) === 'approved' && !DONE_STATES.has(order.state)) {
        active.push(order);
        if (!internalUnpriced(order)) {
          addToMap(amountByCurrency, order.currency, order.amount);
        }
        for (const [unit, qty] of orderIndex.unitTotalsByOrderId.get(order.id) ?? []) {
          addToMap(unitTotals, unit, qty);
        }
      }
    }
    const amounts = [...amountByCurrency]
      .map(([currency, amount]) => ({ currency, amount }))
      .sort((a, b) => (a.currency === 'USD' ? -1 : b.currency === 'USD' ? 1 : a.currency.localeCompare(b.currency)));
    const overdue = (state?.invoices ?? []).filter(invoice => familyIds.has(invoice.orderId) && isOverdueMistInvoice(invoice, today));
    const statusOptions = [...states].map(value => ({ value, label: value }));
    return { garmentCount, fabricCount, family, active, amounts, shipped, partialShipped, unitTotals, overdue, statusOptions };
  }, [allOrders, tab, customerId, orderIndex.unitTotalsByOrderId, state?.invoices, today]);
  const dueText = React.useCallback(
    (order: MistOrder) => orderIndex.dueSummaryByOrderId.get(order.id) ?? orderDueSummary(order, EMPTY_ORDER_LINES),
    [orderIndex.dueSummaryByOrderId],
  );
  const orderSortCols = React.useMemo<readonly Pick<Column<MistOrder>, 'key' | 'sortValue'>[]>(() => [
    { key: 'id', sortValue: order => order.code },
    { key: 'qty', sortValue: order => order.qty },
    { key: 'amt', sortValue: order => order.amount },
    { key: 'due', sortValue: order => dueText(order).slice(0, 10) },
  ], [dueText]);
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const orderHiddenNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskOrderListText = React.useCallback(
    (raw?: string) => (raw && orderHiddenNames.length ? replaceHiddenCounterpartyNames(raw, orderHiddenNames) : (raw || '')),
    [orderHiddenNames],
  );
  const stripOrderListSearch = React.useCallback(
    (raw?: string) => stripHiddenCounterpartyNames(raw, orderHiddenNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [orderHiddenNames, canReadCustomers, canReadSuppliers],
  );
  const displayCustomer = (name?: string) => canReadCustomers ? (name || '') : (name ? uiText('已隐藏') : '');
  const rows = React.useMemo(() => {
    const needle = q.toLowerCase();
    return family.filter(order => {
      if (approvalFilter === 'all' ? isTerminatedOrder(order) : approvalOf(order) !== approvalFilter) return false;
      if (status !== 'all' && order.state !== status) return false;
      if (!needle) return true;
      const po = (order as MistOrder & { governance?: OrderGovernanceFields }).governance?.contract?.poNumber || '';
      const notes = orderIndex.lineNotesByOrderId.get(order.id) || '';
      return `${order.code} ${canReadCustomers ? stripOrderListSearch(order.customer) : ''} ${stripOrderListSearch(order.season)} ${stripOrderListSearch(po)} ${stripOrderListSearch(notes)}`.toLowerCase().includes(needle);
    });
  }, [family, approvalFilter, status, q, orderIndex.lineNotesByOrderId, canReadCustomers, stripOrderListSearch]);
  const filtersActive=!!q||status!=='all'||approvalFilter!=='all';
  const clearFilters=()=>{setFilterDraft(DEFAULT_ORDER_LIST_FILTERS);writeOrderListFilters(filterScopeKey,DEFAULT_ORDER_LIST_FILTERS);};
  const pageFilterKey = `${filterScopeKey}\0${tab}\0${q}\0${status}\0${customerId || ''}\0${approvalFilter}`;
  const pages = Math.max(1, Math.ceil(rows.length / 20));
  const prevPageFilterKeyRef = React.useRef({ scope: filterScopeKey, key: pageFilterKey });
  const prevFilterRef = prevPageFilterKeyRef.current;
  const currentPage = prevFilterRef.scope === filterScopeKey && prevFilterRef.key !== pageFilterKey ? 1 : Math.min(Math.max(1, page), pages);
  React.useEffect(() => {
    const prev = prevPageFilterKeyRef.current;
    prevPageFilterKeyRef.current = { scope: filterScopeKey, key: pageFilterKey };
    if (prev.scope === filterScopeKey && prev.key !== pageFilterKey) {
      setPage(1);
    } else if (prev.scope === filterScopeKey && page < 1) {
      setPage(1);
    } else if (ready && prev.scope === filterScopeKey && page > pages) {
      setPage(pages);
    }
  }, [filterScopeKey, pageFilterKey, page, pages, ready, setPage]);
  const quantityLabel=(order:MistOrder)=>{const totals=orderIndex.unitTotalsByOrderId.get(order.id);return totals?.length?totals.map(([unit,total])=>{const u=uiUnit(unit);return u?`${formatOrderQuantity(total)} ${u}`:formatOrderQuantity(total);}).join(' · '):uiText('未记录数量');};
  const teamsOf = useTeamOriginLookup();
  const { incoming, incomingPending } = React.useMemo(() => {
    const list = (state?.internalDeliveries || []).filter(row => row.receiverId === session.user?.id);
    const pending = list.filter(row => !row.cancelled && internalDeliveryTotals(row).pending > 0).length;
    return { incoming: list, incomingPending: pending };
  }, [state?.internalDeliveries, session.user?.id]);
  const canReadFinance = !session.canAccessView || session.canAccessView(View.PaymentVouchers);
  const sortedRows = React.useMemo(() => sortTableRows(rows, orderSortCols, sort), [rows, orderSortCols, sort]);
  // 8-column min grid width: 176+82+118+148+96+48+120+16 = 804px + gap(7*14=98px) + padding(36px) = 938px <= 940px
  const cols: Column<MistOrder>[] = [
    { key: 'id', header: '订单', width: 'minmax(176px,2fr)', sortValue: orderSortCols[0].sortValue, render: order => <ObjectCell thumb={<OrderProductThumb orderId={order.id} category={order.type}/>} name={<Mono>{order.code}</Mono>} meta={<>{`${displayCustomer(order.customer)} · ${maskOrderListText(order.season)}`}{teamsOf('order', order.id).length ? <span className="mist-team-origin">{` · ${teamsOf('order', order.id).join(locale === 'en-US' ? ', ' : '、')}`}</span> : null}</>} /> },
    { key: 'qty', header: '数量', width: '82px', align: 'right', hideOnMobile: true, sortValue: orderSortCols[1].sortValue, render: order => { const hasQty = !!orderIndex.unitTotalsByOrderId.get(order.id)?.length; const label = quantityLabel(order); return <>{hasQty ? <span className="mist-num" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }} title={label}>{label}</span> : <span className="mist-muted">{label}</span>}<span className="mist-cell-sub">{order.lines} {countUnit(order.lines, '个条目', 'line item', 'line items')}</span></>; } },
    { key: 'amt', header: '金额', width: '118px', align: 'right', sortValue: orderSortCols[2].sortValue, render: order => internalUnpriced(order) ? <span className="mist-muted">{uiText('内部供给')}</span> : <><b className="mist-cell-strong mist-num">{fmt(order.amount, 2)}</b><span className="mist-cell-sub">{order.currency}</span></> },
    { key: 'prog', header: '条目阶段', width: 'minmax(148px,1.5fr)', hideOnMobile: true, render: order => { if (!state) return null;if(orderLocked(order))return <span className="mist-muted">—</span>; const flags = orderLineFlags(state, order), shown = flags.tracks.slice(0, 2); const notes = [flags.business && ui`待业务动作 ${flags.business}`, flags.nok && `QC NOK ${flags.nok}`, flags.toShip && ui`待出运 ${flags.toShip}`, flags.toDeliver && ui`待内部交付 ${flags.toDeliver}`].filter(Boolean) as string[];
      return <div className="mist-col" style={{ gap: 4 }} data-order-stages={order.id}><div className="mist-row" style={{ gap: 4, flexWrap: 'wrap' }}>{shown.map(({ line, stages }) => { const stage = currentLineStage(stages); return <Pill key={line.id} tone={!stage ? 'ok' : stage.state === 'blocked' ? 'bad' : stage.state === 'now' ? 'accent' : 'neutral'}>{maskOrderListText(line.style)} · {uiText(stage ? stage.label : order.governance?.contract.kind==='internal'?'内部交付完成':'已出运')}</Pill>; })}{flags.tracks.length > 2 && <span className="mist-muted">+{uiText(flags.tracks.length - 2)}</span>}</div>{notes.length > 0 && <span className={flags.nok ? 'mist-cell-sub mist-tone-bad' : 'mist-cell-sub'}>{notes.join(' · ')}</span>}</div>; } },
    { key: 'due', header: '交期', width: 'minmax(96px,140px)', hideOnMobile: true, sortValue: orderSortCols[3].sortValue, render: order => { const summary = dueText(order); return <b className="mist-cell-strong mist-num" style={{ display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={uiText(summary)}>{uiText(formatOrderDueLabel(summary))}</b>; } },
    { key: 'owner', header: '负责人', width: '48px', hideOnMobile: true, render: order => <Avatar name={order.owner} identityKey={order.ownerId} size="sm" /> },
    { key: 'state', header: '状态', width: '120px', render: order => <><Pill tone={approvalOf(order)==='approved'||isTerminatedOrder(order)?order.tone:'warn'}>{uiText(approvalOf(order)==='approved'?order.state:approvalLabel(order))}</Pill>{approvalOf(order)==='approved'&&<span className="mist-cell-sub">{uiText("主单已批准")}</span>}</> },
    { key: 'go', header: '', width: '16px', hideOnMobile: true, render: () => <span className="mist-go"><Icon icon={ChevronRight} size="sm" /></span> },
  ];
  if(!state)return <MistPage><PageHeader eyebrow={uiText('订单履约 · 订单')} title={uiText('订单管理')} actions={<>{canWrite&&<Button icon={Upload} disabled>{uiText('批量导入')}</Button>}<Button icon={Download} disabled>{uiText('导出')}</Button>{canWrite&&<Button variant="primary" icon={Plus} disabled>{uiText('新建订单')}</Button>}</>}/>{error&&<FailureNotice title={uiText('订单资料未读取')} detail={error} retry={()=>void refresh()}/>}<Card><EmptyState title={uiText(loading?'正在读取订单资料':'订单资料未读取')}/></Card></MistPage>;
  if(route.section==='internal-deliveries')return <InternalDeliveryInbox/>;
  return <MistPage>
    <PageHeader description={customerId ? displayCustomer(orderIndex.customerNameById.get(customerId)) : undefined} preserveDescription eyebrow={uiText("订单履约 · 订单")} title={uiText("订单管理")}
      actions={<>{canWrite&&<Button icon={Upload} disabled={!state} onClick={() => setImportOpen(true)} data-ai-guide="orders.bulk-import" data-ai-guide-label={uiText("批量导入订单")}>{uiText("批量导入")}</Button>}<Button icon={Download} disabled={!state} data-ai-guide="orders.export" data-ai-guide-label={uiText("导出订单台账")} onClick={() => { downloadMistCsv(`订单台账-${businessToday()}.csv`, ['订单', '客户', '季节', '数量', '币种', '金额', '交期', '负责人', '主单审批', '状态'], sortedRows.map(order => [order.code, displayCustomer(order.customer), maskOrderListText(order.season), quantityLabel(order), internalUnpriced(order) ? uiText('内部供给') : order.currency, internalUnpriced(order) ? '' : order.amount, dueText(order), order.owner, approvalLabel(order), order.state])); }}>{uiText("导出")}</Button>{canWrite&&<Button variant="primary" icon={Plus} onClick={() => setCreateOpen(true)} data-ai-guide="orders.create" data-ai-guide-label={uiText("新建订单")}>{uiText("新建订单")}</Button>}</>} />
    {error && <FailureNotice title={uiText('订单资料未读取')} detail={error} retry={() => void refresh()} />}
    <OrderSourceDialog open={createOpen} onClose={() => setCreateOpen(false)} type={tab} customerId={customerId} canWrite={canWrite} onBusyChange={b => { createBusyRef.current = b; }} />
    {importOpen && <React.Suspense fallback={<div className="mist-row" role="status" aria-live="polite" style={{ padding: '8px 0' }}><span className="mist-muted">{uiText('正在加载批量导入…')}</span></div>}><LazyOrderExcelImportDialog open={importOpen} onClose={() => setImportOpen(false)} defaultType={tab} canWrite={canWrite} onKeepOpenChange={k => { importKeepOpenRef.current = k; }} /></React.Suspense>}
    {incoming.length>0&&<Button onClick={()=>go('orders',undefined,{section:'internal-deliveries'})}>{uiText('内部接收')} · {incomingPending}</Button>}
    <StatGrid>
      <StatCard icon={ClipboardList} label={uiText("在途订单")} value={active.length} unit={countUnit(active.length, '单', 'order', 'orders')} foot={[...unitTotals].map(([unit, quantity]) => { const u = uiUnit(unit); return u ? `${formatOrderQuantity(quantity)} ${u}` : formatOrderQuantity(quantity); }).join(' · ') || '暂无在途条目'} />
      <StatCard icon={Ship} label={uiText("已出运")} value={shipped.length} unit={countUnit(shipped.length, '单', 'order', 'orders')} foot={[shipped.map(order => order.code).join(' · '), partialShipped === 1 ? uiText('另有 1 单部分出运') : partialShipped ? ui`另有 ${partialShipped} 单部分出运` : ''].filter(Boolean).join(' · ') || '暂无已出运订单'} />
      <StatCard icon={Wallet} label={uiText("在途金额")} value={amounts.length ? fmt(amounts[0].amount, 2) : '—'} unit={amounts.length ? uiText(amounts[0].currency) : ''} foot={amounts.length > 1 ? amounts.slice(1).map(item => `${fmt(item.amount, 2)} ${item.currency}`).join(' · ') : amounts.length ? uiText('按原币种统计') : uiText('暂无在途金额')} />
      <StatCard icon={AlertTriangle} label={uiText("逾期收款")} value={overdue.length} unit={countUnit(overdue.length, '笔', 'item', 'items')} foot={overdue.length ? '需跟进' : '暂无逾期'} onClick={canReadFinance ? () => go('payment-vouchers',undefined,{section:`overdue:${tab}`,customerId}) : undefined} />
    </StatGrid>
    <Tabs<'garment' | 'fabric'> value={tab} onChange={value=>{setTab(value);rememberPreferredDomain(value,{userId:session.user?.id,workspaceId:workspace?.id});setStatus('all');}} options={[{ value: 'garment', label: '成衣订单', count: garmentCount, guideKey: 'orders.tab.garment', guideLabel: uiText('成衣订单') }, { value: 'fabric', label: '面料订单', count: fabricCount, guideKey: 'orders.tab.fabric', guideLabel: uiText('面料订单') }]} />
    <Toolbar><span data-ai-guide="orders.search" data-ai-guide-label={uiText("搜索订单")}><SearchField value={q} onChange={setQ} placeholder={uiText("订单号、客户或季节")} /></span><Dropdown label={uiText("主单审批")} value={approvalFilter} onChange={setApprovalFilter} options={[{value:'all',label:'全部有效'},{value:'draft',label:'草稿'},{value:'pending',label:'待审批'},{value:'approved',label:'已批准'},{value:'rejected',label:'已退回'},{value:'void',label:'已作废'},{value:'cancelled',label:'已取消'}]}/><span data-ai-guide="orders.status-filter" data-ai-guide-label={uiText("按状态筛选")} style={{ display: 'inline-flex' }}><Dropdown label={uiText("状态")} value={status} onChange={setStatus} options={[{ value: 'all', label: '全部' }, ...statusOptions]} /></span>{customerId && <TextLink onClick={() => go('orders')}>{uiText("清除客户筛选")}</TextLink>}</Toolbar>
    <Card><DataTable density={density} ariaLabel={uiText("订单")} columns={cols} rows={sortedRows.slice((currentPage - 1) * 20, currentPage * 20)} rowKey={order => order.id} sort={sort} onSortChange={next => { setSort(next); setPage(1); }} sortRowsExternally loading={loading} onRowClick={order => go('orders/detail', order.id,{customerId,section:tab})}
      empty={<EmptyState icon={SearchX} title={uiText(filtersActive ? '没有匹配的订单' : `还没有${tab === 'garment' ? '成衣' : '面料'}订单`)} description={!filtersActive && !canWrite ? uiText('当前账号仅只读，暂不能新建订单') : undefined} action={filtersActive ? <TextLink onClick={clearFilters}>{uiText("清除筛选")}</TextLink> : canWrite ? <Button icon={Plus} onClick={() => setCreateOpen(true)}>{uiText("新建订单")}</Button> : undefined} />}
      footer={<><span>{rows.length} {countUnit(rows.length, '个订单', 'order', 'orders')}</span><Pagination page={currentPage} pages={pages} onChange={setPage} /></>} /></Card>
  </MistPage>;
}
