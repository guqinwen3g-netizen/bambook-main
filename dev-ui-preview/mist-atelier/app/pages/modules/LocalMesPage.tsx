import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 公司历史加工记录：只汇总本公司已批准的加工合同及其实际交付（只读）；办理在采购管理，跟单在生产进度。 */
import React from 'react';
import { View } from '../../../../../types';
import { useMistSession } from '../../runtime/auth';
import { preferredDomain, rememberPreferredDomain } from '../../runtime/domainPreference';
import { Download, Factory, History, SearchX } from 'lucide-react';
import { Banner, Button, Card, DataTable, Dropdown, EmptyState, Facts, MistPage, Mono, PageHeader, Pagination, Pill, Pipeline, SearchField, Segmented, Toolbar, type Column, type Tone } from '../../../../../components/mist';
import type { FulfillmentPurchase } from '../../../../../server/src/shared/mistFulfillment';
import { useMistWorkspace } from '../../runtime/workspace';
import { useNav } from '../../nav';
import { downloadModuleCsv } from './ModuleWorkbench';
import { sanitizeExportFilename } from '../../runtime/exportRequests';
import { FailureNotice } from '../../runtime/FailureNotice';
import { today } from './fulfillmentKit';
import { DetailBlock, DetailBody, ListDetail } from './pageKit';
import { safeBusinessDate } from '../../runtime/businessClock';
import { fabricStageBalance } from '../../../../../server/src/shared/mistFabricStage';
import { collectHiddenCounterpartyNames, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';

const PAGE_SIZE = 20;
type Domain = FulfillmentPurchase['domain'];
type Stage = 'open' | 'done' | 'variance';
type StageFilter = 'all' | Stage;
type MesState = NonNullable<ReturnType<typeof useMistWorkspace>['state']>;
const STAGE: Record<Stage, { label: string; tone: Tone }> = { open: { label: '履行中', tone: 'accent' }, done: { label: '已交付', tone: 'ok' }, variance: { label: '数量差异', tone: 'warn' } };
/**
 * 三态判定，超耗口径与采购详情一致（fabricStageBalance）：
 * - 数量差异：超收、实际损耗超出约定，或合同已最终结算但实收少于合同数量（短交已结案）。
 * - 已交付：实收等于合同数量且没有超约定损耗。
 * - 履行中：实收少于合同数量且合同尚未最终结算，供应商仍可能交货。
 * 本页只列已批准合同，已取消合同不出现；拒收数量不计入实收，短交按实收与合同数量比较。
 */
const stageOfContract = (p: FulfillmentPurchase, state: MesState): Stage => {
  if (p.received > p.quantity) return 'variance';
  if (fabricStageBalance(state, p.id)?.overAllowance) return 'variance';
  if (p.received === p.quantity) return 'done';
  return (state.payables?.settlements || []).some(row => row.purchaseId === p.id && row.state === 'confirmed' && row.final) ? 'variance' : 'open';
};

export function LocalMesPage() {
  useInterfaceLanguage();
  const { state, workspace, loading, error, refresh } = useMistWorkspace(), { go, route } = useNav(), session = useMistSession();
  const all = (state?.fulfillment?.purchases || []).filter(p => p.kind === 'processing' && p.state === 'approved');
  const [domainChoice, setDomainChoice] = React.useState<Domain | null>(null), [stage, setStage] = React.useState<StageFilter>('all'), [supplier, setSupplier] = React.useState('all'), [year, setYear] = React.useState('all'), [query, setQuery] = React.useState('');
  const [picked, setPicked] = React.useState<string | null>(route.id || null), [drawer, setDrawer] = React.useState(!!route.id);
  const curSessionKey = session.sessionKey ?? '';
  const curUserId = session.user?.id ?? '';
  const curWorkspaceId = workspace?.id ?? '';
  const scopeKey = `${curSessionKey}\0${curUserId}\0${curWorkspaceId}`;
  const prevScopeRef = React.useRef({ sessionKey: curSessionKey, userId: curUserId, workspaceId: workspace?.id });
  React.useEffect(() => {
    const prev = prevScopeRef.current;
    prevScopeRef.current = { sessionKey: curSessionKey, userId: curUserId, workspaceId: workspace?.id };
    const isColdHydrate = prev.workspaceId === undefined && workspace?.id !== undefined && prev.userId === curUserId && prev.sessionKey === curSessionKey;
    const changed = prev.workspaceId !== workspace?.id || prev.userId !== curUserId || prev.sessionKey !== curSessionKey;
    if (changed && !isColdHydrate) {
      setDomainChoice(null);
      setStage('all');
      setSupplier('all');
      setYear('all');
      setQuery('');
      setPicked(null);
      setDrawer(false);
    }
  }, [curSessionKey, curUserId, workspace?.id]);
  React.useEffect(() => { if (route.id) { setPicked(route.id); setDrawer(true); setDomainChoice(null); } }, [route.id]);
  const canReadSuppliers = typeof session.hasPermission === 'function' ? session.hasPermission('suppliers:read') : true;
  const canReadCustomers = typeof session.hasPermission === 'function' ? session.hasPermission('relations:read') : true;
  const hiddenMesNames = React.useMemo(
    () => collectHiddenCounterpartyNames(state, { canReadCustomers, canReadSuppliers }),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskMesText = React.useCallback(
    (raw?: string | null) => (raw && hiddenMesNames.length ? replaceHiddenCounterpartyNames(raw, hiddenMesNames) : (raw || '')),
    [hiddenMesNames],
  );
  const stripMesSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, hiddenMesNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenMesNames, canReadCustomers, canReadSuppliers],
  );
  const supplierLabel = (p: FulfillmentPurchase) => (canReadSuppliers ? maskMesText(p.supplier) : uiText('已隐藏'));
  const routed = all.find(p => p.id === route.id), day = today();
  const domain: Domain = domainChoice || routed?.domain || preferredDomain({ userId: session.user?.id, workspaceId: workspace?.id, state }) || (all.some(p => p.domain === 'garment') || !all.some(p => p.domain === 'fabric') ? 'garment' : 'fabric');
  const inDomain = all.filter(p => (p.domain || 'garment') === domain);
  const stageOf = (p: FulfillmentPurchase): Stage => state ? stageOfContract(p, state) : 'open';
  const orderCode = (id: string) => state?.orders.find(o => o.id === id)?.code || '';
  const suppliers = canReadSuppliers ? [...new Set(inDomain.map(p => p.supplier))].sort() : [], years = [...new Set(inDomain.map(p => (p.due || '').slice(0, 4)).filter(Boolean))].sort().reverse();
  const needle = query.trim().toLowerCase();
  const searched = inDomain.filter(p => (!canReadSuppliers || supplier === 'all' || p.supplier === supplier) && (year === 'all' || (p.due || '').startsWith(year)) && (!needle || `${p.code} ${canReadSuppliers ? stripMesSearch(p.supplier) : ''} ${stripMesSearch(p.description)} ${orderCode(p.orderId)}`.toLowerCase().includes(needle)));
  const count = (value: StageFilter) => value === 'all' ? searched.length : searched.filter(p => stageOf(p) === value).length;
  const order: Record<Stage, number> = { variance: 0, open: 1, done: 2 };
  const rows = searched.filter(p => stage === 'all' || stageOf(p) === stage).sort((a, b) => order[stageOf(a)] - order[stageOf(b)] || (b.due || '').localeCompare(a.due || ''));
  const [page, setPage] = React.useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([scopeKey, domain, stage, canReadSuppliers ? supplier : 'all', year, query]);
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
  const selected = rows.find(p => p.id === picked) || (picked ? all.find(p => p.id === picked) : undefined);
  const pick = (p: FulfillmentPurchase) => { setPicked(p.id); setDrawer(true); go('mes', p.id, undefined, { keepScroll: true }); };
  const overdue = (p: FulfillmentPurchase) => stageOf(p) === 'open' && !!p.due && p.due < day;
  const columns: Column<FulfillmentPurchase>[] = [
    { key: 'code', header: '加工合同', width: 'minmax(128px,1.2fr)', render: p => <div className="mist-col" style={{ gap: 2 }}><Mono>{p.code}</Mono><small className="mist-muted">{orderCode(p.orderId) || uiText('来源订单不可用')}</small></div> },
    { key: 'supplier', header: '加工方', width: 'minmax(88px,1fr)', hideOnMobile: true, render: p => <span>{supplierLabel(p)}</span> },
    { key: 'name', header: '加工内容', width: 'minmax(112px,1.4fr)', hideOnMobile: true, render: p => <span>{maskMesText(p.description)}</span> },
    { key: 'qty', header: '已交付 / 合同', width: '124px', align: 'right', render: p => <span className={stageOf(p) === 'variance' ? 'mist-tone-bad' : undefined}>{p.received} / {p.quantity} {uiUnit(p.unit)}</span> },
    { key: 'due', header: '交期', width: '96px', hideOnMobile: true, render: p => <span className={overdue(p) ? 'mist-tone-bad' : undefined}>{p.due || uiText('未定')}</span> },
    { key: 'state', header: '状态', width: '92px', render: p => <Pill tone={STAGE[stageOf(p)].tone}>{uiText(STAGE[stageOf(p)].label)}</Pill> },
  ];
  const empty = error ? <EmptyState icon={History} title={uiText('加工记录暂不可读')} description={uiText('请稍后重新读取')} /> : inDomain.length
    ? <EmptyState icon={SearchX} title={uiText("没有符合条件的加工记录")} action={<Button onClick={() => { setQuery(''); setSupplier('all'); setYear('all'); setStage('all'); }}>{uiText("清除筛选")}</Button>} />
    : <EmptyState icon={History} title={uiText("暂无加工记录")} action={session.canAccessView(View.Procurement) ? <Button onClick={() => go('procurement')}>{uiText("前往采购管理")}</Button> : undefined} />;
  const detail = selected && state ? <LocalMesDetail purchase={selected} state={state} orderCode={orderCode} go={go} canReadSuppliers={canReadSuppliers} canReadCustomers={canReadCustomers} maskText={maskMesText} />
    : <EmptyState icon={History} title={uiText("加工记录详情")} description={uiText(loading ? '正在读取加工记录' : '从列表选择一份加工合同，查看实际交付与来源')} compact />;
  return <MistPage width="wide">
    <PageHeader eyebrow={uiText("管理与工具")} title={uiText("历史加工记录")}
      actions={<>
        <Button icon={Download} disabled={!rows.length} onClick={() => downloadModuleCsv(sanitizeExportFilename(`${uiText('加工履行记录')}.csv`, '加工履行记录.csv'), ['合同', '订单', '加工方', '加工内容', '合同数量', '单位', '已交付', '交期', '状态'].map(uiText), rows.map(p => [p.code, orderCode(p.orderId), supplierLabel(p), maskMesText(p.description), p.quantity, uiUnit(p.unit), p.received, p.due, uiText(STAGE[stageOf(p)].label)]))}>{uiText("导出")}</Button>
        {session.canAccessView(View.ProductionBoard) && <Button icon={Factory} variant="primary" onClick={() => go('production-board')}>{uiText("前往生产进度")}</Button>}
      </>} />
    {error && <FailureNotice title={uiText('加工记录暂不可读')} detail={error} retry={() => void refresh()} retryLabel={uiText('重新读取')} />}
    <div className="mist-section"><Segmented<Domain> ariaLabel={uiText("业务板块")} value={domain} onChange={value => { setDomainChoice(value); rememberPreferredDomain(value, { userId: session.user?.id, workspaceId: workspace?.id }); setStage('all'); setSupplier('all'); setYear('all'); setPicked(null); }} options={[{ value: 'garment', label: state ? `${uiText('成衣业务')} · ${all.filter(p => (p.domain || 'garment') === 'garment').length}` : uiText('成衣业务') }, { value: 'fabric', label: state ? `${uiText('面料业务')} · ${all.filter(p => p.domain === 'fabric').length}` : uiText('面料业务') }]} /></div>
    <Toolbar>
      <SearchField value={query} onChange={setQuery} placeholder={uiText("搜索加工合同、加工方、加工内容或来源订单")} />
      {suppliers.length > 1 && <Dropdown label={uiText("加工方")} value={supplier} onChange={setSupplier} options={[{ value: 'all', label: '全部加工方' }, ...suppliers.map(value => ({ value, label: value, preserveLabel: true }))]} />}
      {years.length > 1 && <Dropdown label={uiText("交期年份")} value={year} onChange={setYear} options={[{ value: 'all', label: '全部年份' }, ...years.map(value => ({ value, label: ui`${value} 年` }))]} />}
    </Toolbar>
    {state && <Pipeline<StageFilter> value={stage} onChange={setStage} items={[
      { value: 'all', label: '全部合同', count: count('all'), color: 'var(--mist-ink-2)' },
      { value: 'open', label: '履行中', count: count('open'), color: 'var(--mist-accent)' },
      { value: 'done', label: '已交付', count: count('done'), color: 'var(--mist-ok)' },
      { value: 'variance', label: '数量差异', count: count('variance'), color: 'var(--mist-warn)' },
    ]} />}
    {route.id && !selected && !loading && !error && <Banner tone="bad" title={uiText('加工合同不存在或无权查看')} actions={<Button onClick={()=>go('mes')}>{uiText('返回列表')}</Button>}/> }
    <ListDetail drawerOpen={drawer && !!selected} onDrawerClose={() => setDrawer(false)} drawerTitle={selected ? `${selected.code} · ${supplierLabel(selected)}` : uiText('加工记录详情')} preserveDrawerTitle={!!selected} drawerSub={selected ? maskMesText(selected.description) : undefined} preserveDrawerSub={!!selected}
      list={<Card><DataTable ariaLabel={uiText("历史加工记录")} loading={loading} rows={pagedRows} rowKey={p => p.id} selectedKey={selected?.id} density="comfy" onRowClick={pick} columns={columns} empty={empty} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>}
      detail={detail} />
  </MistPage>;
}

function LocalMesDetail({ purchase: p, state, orderCode, go, canReadSuppliers, canReadCustomers, maskText }: { purchase: FulfillmentPurchase; state: NonNullable<ReturnType<typeof useMistWorkspace>['state']>; orderCode: (id: string) => string; go: ReturnType<typeof useNav>['go']; canReadSuppliers: boolean; canReadCustomers: boolean; maskText: (raw?: string | null) => string }) {
  const session=useMistSession();
  const maskLocation = (raw?: string | null) => {
    if (!raw) return '';
    const loc = maskSupplierLocation(raw, state, canReadSuppliers, { factory: p.supplier });
    const masked = maskText(loc);
    if (!canReadCustomers && masked !== raw && masked.includes(uiText('已隐藏'))) return masked;
    return masked;
  };
  const receipts = state.fulfillment.receipts.filter(receipt => receipt.purchaseId === p.id && !receipt.reversed), production = state.productions.find(row => row.sourcePurchaseId === p.id);
  const rejected = Math.round(receipts.reduce((sum, receipt) => sum + (receipt.rejected || 0), 0) * 10000) / 10000, st = STAGE[stageOfContract(p, state)];
  return <DetailBody data-mes-detail={p.id} heading={<div>
      <span className="mist-mono mist-muted">{p.code}</span>
      <div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskText(p.description)}</div>
    </div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={st.tone}>{uiText(st.label)}</Pill><Pill>{uiText(p.domain === 'fabric' ? '面料业务' : '成衣业务')}</Pill></div>
    <Facts items={[
      { label: '加工方', value: canReadSuppliers ? maskText(p.supplier) : uiText('已隐藏') },
      { label: '来源订单', value: orderCode(p.orderId) || uiText('来源订单不可用') },
      { label: '实际交付', value: `${p.received} / ${p.quantity} ${uiUnit(p.unit)}` },
      { label: '拒收合计', value: `${rejected} ${uiUnit(p.unit)}` },
      { label: '交期', value: p.supplierConfirmation?.confirmedDue && p.supplierConfirmation.confirmedDue !== p.due ? ui`${p.due} · 加工方确认 ${p.supplierConfirmation.confirmedDue}` : p.due || uiText('未定') },
      { label: '交付地点', value: maskLocation(p.destination) || uiText('未填写') },
      { label: '条款', value: maskText(p.terms) || uiText('未填写') },
      { label: '批准', value: p.decision ? `${p.decision.actor} · ${safeBusinessDate(p.decision.at)}` : uiText('已批准') },
    ]} />
    <DetailBlock title={ui`实际交付（${receipts.length}）`}>
      {receipts.length ? <DataTable ariaLabel={uiText("加工实际交付")} rows={receipts} rowKey={receipt => receipt.id} columns={[
        { key: 'date', header: '日期', render: receipt => receipt.date },
        { key: 'quantity', header: '实收 / 拒收', align: 'right', render: receipt => ui`实收 ${receipt.quantity} · 拒收 ${receipt.rejected || 0} ${uiUnit(p.unit)}` },
        { key: 'location', header: '实际地点', hideOnMobile: true, render: receipt => <span>{maskLocation(receipt.location)}</span> },
        { key: 'evidence', header: '交付依据', hideOnMobile: true, render: receipt => <span>{maskText(receipt.evidence)}</span> },
      ]} /> : <span className="mist-note">{uiText("还没有登记实际交付。")}</span>}
    </DetailBlock>
    <div className="mist-row mist-module-actions" style={{ flexWrap: 'wrap' }}>
      {session.canAccessView(View.Procurement) && <Button onClick={() => go('procurement', p.id)}>{uiText("打开加工合同")}</Button>}
      {session.canAccessView(View.Orders) && state.orders.some(order=>order.id===p.orderId) && <Button onClick={() => go('orders/detail', p.orderId, { orderLineId: p.lineId, productionId: production?.id })}>{uiText("返回来源条目")}</Button>}
      {session.canAccessView(View.ProductionBoard) && production && <Button onClick={() => go('production-board', undefined, { productionId: production.id })}>{uiText("查看生产跟单")}</Button>}
    </div>
  </DetailBody>;
}
