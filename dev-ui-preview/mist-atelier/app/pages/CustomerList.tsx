import { addToMap } from '../../../../server/src/shared/numericMap';
import { exactSignedMinor } from './FinanceWorkspace';
import { formatMoneyText } from '../../../../lib/moneyFormat';
/** mar17：客户列表（按国家、等级、客户经理、最近下单筛选排序，可导出）。点行进入原客户详情。 */
import React from 'react';
import { Download, Plus, Target } from 'lucide-react';
import { Button, Card, DataTable, Dropdown, EmptyState, MistPage, Mono, ObjectCell, PageHeader, Pagination, Pill, SearchField, sortTableRows, StatCard, StatGrid, Tabs, Toolbar, type Column, type DataTableSort } from '../../../../components/mist';
import { CRM_STAGE_LABEL, type CrmOpportunity, type CrmStage } from '../../../../server/src/shared/mistCrm';
import { uiText, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import type { MistCustomer, MistState } from '../../../../server/src/shared/mistWorkspace';
import { downloadModuleCsv } from './modules/ModuleWorkbench';
import { businessToday, safeBusinessDate } from '../runtime/businessClock';
import { sanitizeExportFilename } from '../runtime/exportRequests';
import { useOptionalMistSession } from '../runtime/auth';
import { useOptionalMistWorkspace } from '../runtime/workspace';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';

type Row = MistCustomer & { lastOrder: string; openOrders: number; archived: boolean };
const FINISHED_ORDER_STATES = new Set(['已作废', '已取消', '已出运', '履约完成', '已完成', '待收尾款', '内部交付完成', '已交接']);
export function customerRows(state: MistState): Row[] {
  const archived = new Set<string>();
  for (const r of state.market?.relations || []) {
    if (r.status === 'archived' && r.customerId) archived.add(r.customerId);
  }
  const lastOrderByCustomer = new Map<string, string>();
  const openOrdersByCustomer = new Map<string, number>();
  for (const o of state.orders) {
    if (!o.customerId) continue;
    const day = safeBusinessDate(o.createdAt);
    const prev = lastOrderByCustomer.get(o.customerId);
    if (!prev || day > prev) lastOrderByCustomer.set(o.customerId, day);
    if (!FINISHED_ORDER_STATES.has(o.state)) {
      addToMap(openOrdersByCustomer, o.customerId, 1);
    }
  }
  return state.customers.map(c => ({
    ...c,
    lastOrder: lastOrderByCustomer.get(c.id) || '',
    openOrders: openOrdersByCustomer.get(c.id) || 0,
    archived: archived.has(c.id),
  }));
}

const PAGE_SIZE = 20;
const CRM_STAGES: CrmStage[] = ['intent', 'sampling', 'quoting', 'won', 'lost'];
const OPPORTUNITY_SORT_COLS: Pick<Column<CrmOpportunity>, 'key' | 'sortValue'>[] = [
  { key: 't', sortValue: o => o.title },
  { key: 's', sortValue: o => o.stage },
  { key: 'a', sortValue: o => { const amount = Number(o.amount); return Number.isFinite(amount) ? amount : Number.NEGATIVE_INFINITY; } },
  { key: 'd', sortValue: o => o.expectedDate || '' },
  { key: 'o', sortValue: o => o.owner },
];
const CUSTOMER_SORT_COLS: Pick<Column<Row>, 'key' | 'sortValue'>[] = [
  { key: 'name', sortValue: c => c.name },
  { key: 'country', sortValue: c => c.country },
  { key: 'grade', sortValue: c => c.grade },
  { key: 'owner', sortValue: c => c.owner },
  { key: 'open', sortValue: c => c.openOrders },
  { key: 'last', sortValue: c => c.lastOrder },
];
const opts = (values: string[]) => [{ value: 'all', label: '全部' }, ...[...new Set(values.filter(Boolean))].sort().map(v => ({ value: v, label: v }))];

/** mar22：全公司商机漏斗，按阶段、负责人、预计成交月看；金额按币种分开，不合计。 */
function OpportunityBoard({ state, scopeKey, onOpen }: { state: MistState; scopeKey?: string; onOpen: (customerId: string) => void }) {
  useInterfaceLanguage();
  const [owner, setOwner] = React.useState('all'), [month, setMonth] = React.useState('all'), [stage, setStage] = React.useState<'open' | CrmStage>('open');
  const [page, setPage] = React.useState(1);
  const [sort, setSort] = React.useState<DataTableSort | null>(null);
  const nextScope = scopeKey ?? '';
  const prevScopeRef = React.useRef(nextScope);
  const scopeChanged = prevScopeRef.current !== nextScope;
  const effectiveSort = scopeChanged ? null : sort;
  const effectiveOwner = scopeChanged ? 'all' : owner;
  const effectiveMonth = scopeChanged ? 'all' : month;
  const effectiveStage: 'open' | CrmStage = scopeChanged ? 'open' : stage;
  React.useEffect(() => {
    if (prevScopeRef.current !== nextScope) {
      prevScopeRef.current = nextScope;
      setSort(null);
      setOwner('all');
      setMonth('all');
      setStage('open');
      setPage(1);
    }
  }, [nextScope]);
  const all = state.crm?.opportunities || [];
  const customerNameById = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const c of state.customers) {
      if (!map.has(c.id)) map.set(c.id, c.name);
    }
    return map;
  }, [state.customers]);
  const name = (id: string) => customerNameById.get(id) || '—';
  const filtered = effectiveOwner !== 'all' || effectiveMonth !== 'all' || effectiveStage !== 'open';
  const clearFilters = () => { setOwner('all'); setMonth('all'); setStage('open'); };
  const expectedMonth = (o: CrmOpportunity) => typeof o.expectedDate === 'string' ? o.expectedDate.slice(0, 7) : '';
  const rows = React.useMemo(
    () => all.filter(o => (effectiveOwner === 'all' || o.ownerId === effectiveOwner) && (effectiveMonth === 'all' || expectedMonth(o) === effectiveMonth) && (effectiveStage === 'open' ? !['won', 'lost'].includes(o.stage) : o.stage === effectiveStage)),
    [all, effectiveOwner, effectiveMonth, effectiveStage],
  );
  const sortedRows = React.useMemo(() => sortTableRows(rows, OPPORTUNITY_SORT_COLS, effectiveSort), [rows, effectiveSort]);
  const pages = Math.max(1, Math.ceil(sortedRows.length / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([scopeKey ?? '', effectiveOwner, effectiveMonth, effectiveStage]);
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
  const pagedRows = sortedRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const funnel = React.useMemo(() => {
    const byStage = new Map<CrmStage, { count: number; currencyMinorSums: Map<string, number> }>(
      CRM_STAGES.map(st => [st, { count: 0, currencyMinorSums: new Map<string, number>() }]),
    );
    for (const o of all) {
      if (effectiveOwner !== 'all' && o.ownerId !== effectiveOwner) continue;
      const bucket = byStage.get(o.stage);
      if (!bucket) continue;
      bucket.count++;
      const minor = exactSignedMinor(Number(o.amount));
      if (minor !== null) addToMap(bucket.currencyMinorSums, o.currency, minor);
    }
    return CRM_STAGES.map(st => {
      const bucket = byStage.get(st)!;
      const sums = [...bucket.currencyMinorSums]
        .map(([c, minor]) => `${minor % 100 === 0 ? (minor / 100).toLocaleString() : formatMoneyText(minor / 100)} ${c}`)
        .join(' / ');
      return { st, count: bucket.count, sums };
    });
  }, [all, effectiveOwner]);
  const { owners, months } = React.useMemo(() => ({
    owners: [...new Map(all.map(o => [o.ownerId, o.owner])).entries()],
    months: [...new Set(all.map(expectedMonth).filter(Boolean))].sort(),
  }), [all]);
  const boardSession = useOptionalMistSession();
  const canReadSuppliers = !boardSession || boardSession.hasPermission('suppliers:read');
  const hiddenSupNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers: true, canReadSuppliers }, hiddenSideContactData(state, true, canReadSuppliers).hiddenTerms),
    [state, canReadSuppliers],
  );
  const maskOppTitle = (raw: string) => (hiddenSupNames.length ? replaceHiddenCounterpartyNames(raw, hiddenSupNames, uiText('已隐藏')) : raw);
  const columns: Column<CrmOpportunity>[] = [
    { key: 't', header: '商机', width: 'minmax(180px,2fr)', render: o => <ObjectCell name={maskOppTitle(o.title)} meta={name(o.customerId)} />, sortValue: OPPORTUNITY_SORT_COLS[0].sortValue },
    { key: 's', header: '阶段', width: '90px', render: o => <Pill>{CRM_STAGE_LABEL[o.stage]}</Pill>, sortValue: OPPORTUNITY_SORT_COLS[1].sortValue },
    { key: 'a', header: '预计金额', width: '140px', align: 'right', render: o => { const amount = Number(o.amount); return Number.isFinite(amount) ? `${amount.toLocaleString()} ${o.currency}` : '—'; }, sortValue: OPPORTUNITY_SORT_COLS[2].sortValue },
    { key: 'd', header: '预计成交', width: '110px', render: o => o.expectedDate, sortValue: OPPORTUNITY_SORT_COLS[3].sortValue },
    { key: 'o', header: '负责人', width: '100px', render: o => <span>{o.owner}</span>, sortValue: OPPORTUNITY_SORT_COLS[4].sortValue },
  ];
  return <>
    <StatGrid>{funnel.map(f => <StatCard key={f.st} icon={Target} label={uiText(CRM_STAGE_LABEL[f.st])} value={String(f.count)} foot={f.sums || undefined} onClick={() => setStage(f.st)} />)}</StatGrid>
    <Toolbar>
      <Dropdown label={uiText('阶段')} value={stage} onChange={v => setStage(v as 'open' | CrmStage)} options={[{ value: 'open', label: '进行中' }, ...CRM_STAGES.map(v => ({ value: v, label: CRM_STAGE_LABEL[v] }))]} />
      <Dropdown label={uiText('负责人')} value={owner} onChange={setOwner} options={[{ value: 'all', label: '全部' }, ...owners.map(([id, n]) => ({ value: id, label: n, preserveLabel: true }))]} />
      <Dropdown label={uiText('预计成交月')} value={month} onChange={setMonth} options={[{ value: 'all', label: '全部' }, ...months.map(m => ({ value: m, label: m, preserveLabel: true }))]} />
    </Toolbar>
    <Card><DataTable ariaLabel={uiText('商机总览')} rows={pagedRows} rowKey={o => o.id} columns={columns} sort={effectiveSort} onSortChange={next => { setSort(next); setPage(1); }} sortRowsExternally onRowClick={o => onOpen(o.customerId)} empty={!all.length ? <EmptyState title={uiText('还没有商机记录')} description={uiText('在客户档案的商机页签中新建商机')} /> : <EmptyState title={uiText('没有符合条件的商机')} action={filtered && <Button variant="quiet" onClick={clearFilters}>{uiText('清除筛选')}</Button>} />} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>
  </>;
}

export function CustomerList({ state, actions, createAction, onCreate, createDisabled, currentUserId, onOpen }: { state: MistState; actions: React.ReactNode; createAction?: React.ReactNode; onCreate?: () => void; createDisabled?: boolean; currentUserId?: string; onOpen: (id: string) => void }) {
  useInterfaceLanguage();
  const workspace = useOptionalMistWorkspace();
  const session = useOptionalMistSession();
  const canReadCrm = !session || session.hasPermission('crm:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenCustomerExportTokens = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers: true, canReadSuppliers }, hiddenSideContactData(state, true, canReadSuppliers).hiddenTerms),
    [state, canReadSuppliers],
  );
  const maskCustomerExportText = React.useCallback(
    (raw?: string) => (raw && hiddenCustomerExportTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenCustomerExportTokens, uiText('已隐藏')) : (raw || '')),
    [hiddenCustomerExportTokens],
  );
  const scopeKey = `${session?.sessionKey ?? session?.user?.id ?? currentUserId ?? ''}\0${workspace?.workspace?.id ?? ''}`;
  const [view, setView] = React.useState<'customers' | 'opportunities'>('customers');
  const effectiveView: 'customers' | 'opportunities' = canReadCrm ? view : 'customers';
  const [query, setQuery] = React.useState(''), [country, setCountry] = React.useState('all'), [grade, setGrade] = React.useState('all'), [owner, setOwner] = React.useState('all'), [status, setStatus] = React.useState('active');
  const [page, setPage] = React.useState(1);
  const [sort, setSort] = React.useState<DataTableSort | null>(null);
  const prevScopeRef = React.useRef(scopeKey);
  const scopeChanged = prevScopeRef.current !== scopeKey;
  const effectiveSort = scopeChanged ? null : sort;
  const effectiveQuery = scopeChanged ? '' : query;
  const effectiveCountry = scopeChanged ? 'all' : country;
  const effectiveGrade = scopeChanged ? 'all' : grade;
  const effectiveOwner = scopeChanged ? 'all' : owner;
  const effectiveStatus = scopeChanged ? 'active' : status;
  React.useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      setSort(null);
      setQuery('');
      setCountry('all');
      setGrade('all');
      setOwner('all');
      setStatus('active');
      setPage(1);
    }
  }, [scopeKey]);
  const stripCustomerSearch = React.useCallback(
    (raw?: string) => stripHiddenCounterpartyNames(raw, hiddenCustomerExportTokens, { stripPlaceholders: !canReadSuppliers }),
    [hiddenCustomerExportTokens, canReadSuppliers],
  );
  const all = React.useMemo(() => customerRows(state), [state]);
  const searchTextById = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const c of all) map.set(c.id, `${c.code} ${stripCustomerSearch(c.name)} ${stripCustomerSearch(c.city)} ${stripCustomerSearch(c.industry)} ${stripCustomerSearch(c.categories)}`.toLowerCase());
    return map;
  }, [all, stripCustomerSearch]);
  const needle = effectiveQuery.trim().toLowerCase();
  const filtered = !!needle || effectiveCountry !== 'all' || effectiveGrade !== 'all' || effectiveOwner !== 'all' || effectiveStatus !== 'active';
  const clearFilters = () => { setQuery(''); setCountry('all'); setGrade('all'); setOwner('all'); setStatus('active'); };
  const rows = React.useMemo(() => {
    const ownerMatches = (c: Row) => effectiveOwner === 'all' || (effectiveOwner === '__mine__' ? !!currentUserId && c.ownerId === currentUserId : c.ownerId === effectiveOwner);
    return all
      .filter(c => (!needle || (searchTextById.get(c.id) || '').includes(needle)) && (effectiveCountry === 'all' || c.country === effectiveCountry) && (effectiveGrade === 'all' || c.grade === effectiveGrade) && ownerMatches(c) && (effectiveStatus === 'all' || (effectiveStatus === 'archived') === c.archived))
      .sort((a, b) => Number(!!currentUserId && b.ownerId === currentUserId) - Number(!!currentUserId && a.ownerId === currentUserId) || b.lastOrder.localeCompare(a.lastOrder) || a.name.localeCompare(b.name, 'zh-CN'));
  }, [all, searchTextById, needle, effectiveCountry, effectiveGrade, effectiveOwner, effectiveStatus, currentUserId]);
  const sortedRows = React.useMemo(() => sortTableRows(rows, CUSTOMER_SORT_COLS, effectiveSort), [rows, effectiveSort]);
  const pages = Math.max(1, Math.ceil(sortedRows.length / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([scopeKey, view, effectiveQuery, effectiveCountry, effectiveGrade, effectiveOwner, effectiveStatus]);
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
  const pagedRows = sortedRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const countryOptions = React.useMemo(() => opts(all.map(c => c.country)), [all]);
  const gradeOptions = React.useMemo(() => opts(all.map(c => c.grade)), [all]);
  const ownerOptions = React.useMemo(() => {
    const owners = [...new Map(all.filter(c => c.ownerId).map(c => [c.ownerId, c.owner])).entries()];
    return [{ value: 'all', label: '全部' }, ...(currentUserId ? [{ value: '__mine__', label: '我负责的' }] : []), ...owners.map(([id, name]) => ({ value: id, label: name, preserveLabel: true }))];
  }, [all, currentUserId]);
  const openOpportunityCount = React.useMemo(
    () => (canReadCrm ? (state.crm?.opportunities || []).filter(o => !['won', 'lost'].includes(o.stage)).length : 0),
    [state, canReadCrm],
  );
  const columns: Column<Row>[] = [
    { key: 'name', header: '客户', width: 'minmax(200px,2fr)', render: c => <ObjectCell name={maskCustomerExportText(c.name)} meta={<Mono>{c.code}</Mono>} />, sortValue: CUSTOMER_SORT_COLS[0].sortValue },
    { key: 'country', header: '国家 / 城市', width: '140px', hideOnMobile: true, render: c => { const text = [c.country, maskCustomerExportText(c.city)].filter(Boolean).join(' · '); return text ? <span>{text}</span> : '—'; }, sortValue: CUSTOMER_SORT_COLS[1].sortValue },
    { key: 'grade', header: '等级', width: '72px', hideOnMobile: true, render: c => c.grade || uiText('未评级'), sortValue: CUSTOMER_SORT_COLS[2].sortValue },
    { key: 'owner', header: '客户经理', width: '110px', hideOnMobile: true, render: c => c.owner ? <span>{c.owner}</span> : '—', sortValue: CUSTOMER_SORT_COLS[3].sortValue },
    { key: 'open', header: '在手订单', width: '88px', align: 'right', hideOnMobile: true, render: c => c.openOrders || '—', sortValue: CUSTOMER_SORT_COLS[4].sortValue },
    { key: 'last', header: '最近下单', width: '110px', hideOnMobile: true, render: c => c.lastOrder || '—', sortValue: CUSTOMER_SORT_COLS[5].sortValue },
    { key: 'st', header: '状态', width: '80px', render: c => c.archived ? <Pill>{uiText('已停用')}</Pill> : <Pill tone="ok">{uiText('合作中')}</Pill> },
  ];
  const emptyNode = !all.length
    ? <EmptyState title={uiText('还没有客户档案')} description={uiText(onCreate ? '建档后可跟进报价、开发与订单' : '当前账号仅只读，请联系业务建档')} action={onCreate ? <Button variant="primary" icon={Plus} disabled={createDisabled} data-ai-guide="crm.create" data-ai-guide-label={uiText('新建客户')} onClick={onCreate}>{uiText('新建客户')}</Button> : undefined} />
    : owner === '__mine__' && !needle && country === 'all' && grade === 'all' && status === 'active'
      ? <EmptyState title={uiText('还没有我负责的客户')} action={<Button variant="quiet" onClick={clearFilters}>{uiText('查看全部客户')}</Button>} />
      : <EmptyState title={uiText('没有符合条件的客户')} action={filtered && <Button variant="quiet" onClick={clearFilters}>{uiText('清除筛选')}</Button>} />;
  return <MistPage>
    <PageHeader title={uiText('客户管理')} actions={<>{actions}{(all.length > 0 || effectiveView !== 'customers') ? createAction : null}{effectiveView === 'customers' && <Button icon={Download} onClick={() => downloadModuleCsv(sanitizeExportFilename(`客户清单-${businessToday()}.csv`, '客户清单.csv'), ['编码', '客户', '国家', '城市', '行业', '等级', '客户经理', '币种', '付款条款', '在手订单', '最近下单', '状态'], sortedRows.map(c => [c.code, maskCustomerExportText(c.name), c.country, maskCustomerExportText(c.city), maskCustomerExportText(c.industry), c.grade, c.owner, c.currency, maskCustomerExportText(c.terms), c.openOrders, c.lastOrder, c.archived ? '已停用' : '合作中']))}>{uiText('导出')}</Button>}</>} />
    <Tabs<'customers' | 'opportunities'> value={effectiveView} onChange={next => { if (next === 'opportunities' && !canReadCrm) return; setView(next); setSort(null); setPage(1); }} options={[{ value: 'customers', label: '客户' }, ...(canReadCrm ? [{ value: 'opportunities' as const, label: '商机总览', count: openOpportunityCount || undefined, guideKey: 'crm.tab.opportunities', guideLabel: uiText('商机总览') }] : [])]} />
    {effectiveView === 'opportunities' ? <OpportunityBoard state={state} scopeKey={scopeKey} onOpen={onOpen} /> : <>
    <Toolbar>
      <span data-ai-guide="crm.search" data-ai-guide-label={uiText('搜索客户')} style={{ display: 'inline-flex', maxWidth: '100%' }}><SearchField value={query} onChange={setQuery} placeholder={uiText('搜索客户、编码、城市、行业或品类')} /></span>
      <Dropdown label={uiText('国家')} value={country} onChange={setCountry} options={countryOptions} />
      <Dropdown label={uiText('等级')} value={grade} onChange={setGrade} options={gradeOptions} />
      <Dropdown label={uiText('客户经理')} value={owner} onChange={setOwner} options={ownerOptions} />
      <Dropdown label={uiText('状态')} value={status} onChange={setStatus} options={[{ value: 'active', label: '合作中' }, { value: 'archived', label: '已停用' }, { value: 'all', label: '全部' }]} />
    </Toolbar>
    <Card><DataTable ariaLabel={uiText('客户清单')} rows={pagedRows} rowKey={c => c.id} columns={columns} sort={effectiveSort} onSortChange={next => { setSort(next); setPage(1); }} sortRowsExternally onRowClick={c => onOpen(c.id)} empty={emptyNode} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>
    </>}
  </MistPage>;
}
