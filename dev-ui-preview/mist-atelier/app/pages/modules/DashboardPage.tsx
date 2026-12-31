import React from 'react';
import { ArrowRight, Package, Receipt, ShieldCheck, Users } from 'lucide-react';
import { isEnglishCatalogueLoaded, ui, uiText, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Button, Card, CardHeader, DataTable, EmptyState, Meter, MistPage, PageHeader, Pill, StatCard, StatGrid, Tabs } from '../../../../../components/mist';
import { View } from '../../../../../types';
import { isOverdueMistInvoice, isRecognizedMistInvoice, mistMoneyMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { addBusinessDays, weekStartOf } from '../../../../../server/src/shared/mistTeam';
import { safeBusinessDate } from '../../runtime/businessClock';
import { workspaceMembers } from '../../runtime/members';
import type { useMistWorkspace } from '../../runtime/workspace';
import { TeamBoard } from './TeamBoard';
import { AGING_BUCKETS, buildOrderProgress, buildReceivableAging, ORDER_FINISHED_STATES } from './PlatformReports';
import { isRiskSourceHidden } from '../../runtime/riskPrivacy';
import { exactSignedMinor } from '../FinanceWorkspace';
import { PlatformErrorNotice, platformMoney, PlatformSourceOrder, platformToday, usePlatform } from './platformShared';

const safeMinor = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return exactSignedMinor(value) ?? 0;
};

export function buildPlatformReport(state: NonNullable<ReturnType<typeof useMistWorkspace>['state']>, from = '', to = '', currency = '') {
  const orders = state.orders.filter(o => { const d = safeBusinessDate(o.createdAt); return (!from || d >= from) && (!to || d <= to) && (!currency || o.currency === currency); });
  const invoices = state.invoices.filter(i => isRecognizedMistInvoice(i) && orders.some(o => o.id === i.orderId));
  return [...new Set(orders.map(o => o.currency))].map(currency => ({
    id: currency,
    currency,
    orders: orders.filter(o => o.currency === currency).length,
    amount: orders.filter(o => o.currency === currency).reduce((s, o) => s + safeMinor(o.amount), 0) / 100,
    invoiced: invoices.filter(i => i.currency === currency).reduce((s, i) => s + safeMinor(i.amount), 0) / 100,
    open: invoices.filter(i => i.currency === currency).reduce((s, i) => s + safeMinor(i.open), 0) / 100,
  }));
}

type DashboardTab = 'overview' | 'team';

/** 业务全景；业务主管（客户管理主管权限）与所有者多一个“团队”页签，看下属名下在手的事并督办。 */
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export function DashboardPage() {
  const w = usePlatform();
  const owner = w.workspace?.access?.canManageCompany ?? w.workspace?.access?.role === 'owner', canTeam = owner || w.session.hasPermission('relations:admin');
  const weekly = w.route.section === 'team-weekly', tab: DashboardTab = canTeam && (w.route.section === 'team' || weekly) ? 'team' : 'overview';
  const members = workspaceMembers(w.workspace, w.state, w.session.user), viewer = { id: w.session.user?.id ?? '', owner };
  if (!w.state) return <MistPage><PageHeader title={uiText('业务全景')} actions={<Button disabled={w.loading} data-ai-guide="dashboard.refresh" data-ai-guide-label={uiText('刷新')} onClick={() => void w.refresh()}>{uiText('刷新')}</Button>} /><PlatformErrorNotice /><EmptyState title={uiText(w.loading ? '正在读取业务数据' : '业务数据未读取')} compact /></MistPage>;
  return <MistPage>
    <PageHeader title={uiText("业务全景")} />
    <PlatformErrorNotice />
    {canTeam && <div className="mist-section"><Tabs<DashboardTab> value={tab} onChange={next => w.go('dashboard', undefined, { section: next })} options={[
      { value: 'overview', label: '业务全景', guideKey: 'dashboard.tab.overview', guideLabel: uiText('业务全景') },
      { value: 'team', label: '团队', guideKey: 'dashboard.tab.team', guideLabel: uiText('团队') },
    ]} /></div>}
    {tab === 'team' ? (w.state ? <TeamBoard state={w.state} members={members} viewer={viewer} can={w.session.hasPermission('relations:admin')} busy={w.loading || w.saving || !!w.pending || !!w.pendingCreate} run={(c, options?: { expectedRevision?: number }) => { if (!w.isCurrent()) return Promise.resolve(undefined); const expectedRevision = validRevision(options?.expectedRevision); return expectedRevision !== undefined ? w.run(c, { expectedRevision }) : w.run(c); }} go={(view, id, extra) => w.go(view as any, id, extra as any)} key={weekly ? 'weekly' : 'team'} initialMode={weekly ? 'week' : 'now'} initialWeek={weekly ? addBusinessDays(weekStartOf(platformToday()), -7) : undefined} /> : <EmptyState title={uiText("正在读取团队数据")} compact />) : <DashboardOverview />}
  </MistPage>;
}

function DashboardOverview() {
  const w = usePlatform();
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const today = platformToday();
  const agingSubtitle = React.useMemo(
    () => ui`截至 ${today} · 按币种分别统计`,
    [today, locale, englishReady],
  );
  const hidden = new Set(w.workspace?.access?.hidden?.map(section => section.key) ?? []);
  const canOpen = (view: View) => (w.session.canAccessView ? w.session.canAccessView(view) : true);
  const canOrders = !hidden.has('orders') && w.session.hasPermission('orders:read');
  const canReceivables = !hidden.has('receivables') && w.session.hasPermission('invoices:read');
  const canRisks = !hidden.has('risks') && w.session.hasPermission('risk:read');
  const canReadCustomers = w.session.hasPermission('relations:read');
  const canReadSuppliers = w.session.hasPermission('suppliers:read');
  const canClaims = !hidden.has('claims') && w.session.hasPermission('aftersales:read');
  const canProcurement = !hidden.has('procurement') && w.session.hasPermission('procurement:read');
  const canShipments = !hidden.has('shipments') && w.session.hasPermission('shipments:read');
  const canInventory = !hidden.has('inventory') && w.session.hasPermission('inventory:read');
  const canReports = w.session.hasPermission('reports:read') && canOpen(View.Reports);

  const active = canOrders ? (w.state?.orders.filter(o => o.governance?.status === 'approved' && !ORDER_FINISHED_STATES.includes(o.state)) ?? []) : [];
  const due = canReceivables ? (w.state?.invoices.filter(i => isOverdueMistInvoice(i, today)) ?? []) : [];
  const risks = canRisks ? (w.platform?.risks.filter(r => r.state !== 'Resolved' && !isRiskSourceHidden(w.state, r.source, { canReadCustomers, canReadSuppliers }, r.signalKey)) ?? []) : [];
  const openClaims = canClaims ? (w.platform?.claims.filter(c => !['Closed', 'Cancelled'].includes(c.state)).length ?? 0) : 0;
  const openPurchases = canProcurement ? (w.state?.fulfillment.purchases.filter(p => p.state === 'approved' && p.received < p.quantity).length ?? 0) : 0;
  const openShipments = canShipments ? (w.state?.fulfillment.shipments.filter(s => s.state !== 'departed' && s.state !== 'cancelled').length ?? 0) : 0;
  const availableLots = canInventory ? (w.state?.fulfillment.stock.filter(s => s.available > 0).length ?? 0) : 0;
  const late = canOrders && w.state ? buildOrderProgress(w.state, today).filter(r => r.status === 'overdue') : [];
  const aging = canReceivables && w.state ? buildReceivableAging(w.state, today) : [];
  const agingByCurrency = [...new Set(aging.map(r => r.currency))].map(currency => ({ id: currency, currency, ...Object.fromEntries([...AGING_BUCKETS.map(b => b.key), 'total'].map(k => [k, aging.filter(r => r.currency === currency).reduce((s, r) => s + safeMinor((r as any)[k]), 0) / 100])) })) as Array<{ id: string; currency: string } & Record<string, number>>;
  const statCount = (canOrders ? 2 : 0) + (canReceivables ? 1 : 0) + (canRisks ? 1 : 0) + (canClaims ? 1 : 0) + (canProcurement ? 1 : 0) + (canShipments ? 1 : 0) + (canInventory ? 1 : 0);

  if (!statCount && !canOrders && !canReceivables) {
    return <EmptyState title={uiText('当前范围没有记录')} compact />;
  }

  return <>
    {statCount > 0 && <StatGrid cols={Math.min(4, statCount)}>
      {canOrders && <div style={{ display: 'flex' }} data-ai-guide="dashboard.orders" data-ai-guide-label={uiText("履行中订单")} data-ai-guide-kind="button"><StatCard icon={Package} label={uiText("履行中订单")} value={active.length} onClick={canOpen(View.Orders) ? () => w.go('orders') : undefined} /></div>}
      {canOrders && <div style={{ display: 'flex' }} data-ai-guide="dashboard.overdue-orders" data-ai-guide-label={uiText("逾期未完成订单")} data-ai-guide-kind="button"><StatCard icon={Package} label={uiText("逾期未完成订单")} value={late.length} onClick={canReports ? () => w.go('reports', undefined, { section: 'orders' }) : undefined} /></div>}
      {canReceivables && <div style={{ display: 'flex' }} data-ai-guide="dashboard.overdue-invoices" data-ai-guide-label={uiText("逾期未收发票")} data-ai-guide-kind="button"><StatCard icon={Receipt} label={uiText("逾期未收发票")} value={due.length} onClick={canReports ? () => w.go('reports', undefined, { section: 'aging' }) : undefined} /></div>}
      {canRisks && <div style={{ display: 'flex' }} data-ai-guide="dashboard.risks" data-ai-guide-label={uiText("待处理风险")} data-ai-guide-kind="button"><StatCard icon={ShieldCheck} label={uiText("待处理风险")} value={risks.length} onClick={canOpen(View.Risks) ? () => w.go('risks') : undefined} /></div>}
      {canClaims && <StatCard icon={Users} label={uiText("进行中客诉")} value={openClaims} onClick={canOpen(View.Claims) ? () => w.go('claims') : undefined} />}
      {canProcurement && <StatCard icon={Package} label={uiText("在手采购")} value={openPurchases} onClick={canOpen(View.Procurement) ? () => w.go('procurement') : undefined} />}
      {canShipments && <StatCard icon={Package} label={uiText("待出运")} value={openShipments} onClick={canOpen(View.Shipments) ? () => w.go('shipments') : undefined} />}
      {canInventory && <StatCard icon={Package} label={uiText("可用库存批次")} value={availableLots} onClick={canOpen(View.Inventory) ? () => w.go('inventory') : undefined} />}
    </StatGrid>}
    {canOrders && <section className="mist-section">
      <Card data-report-results>
        <CardHeader title={uiText("订单履行")} />
        <DataTable
          rows={active}
          rowKey={r => r.id}
          loading={w.loading}
          columns={[
            { key: 'order', header: '订单', render: r => <PlatformSourceOrder id={r.id} /> },
            { key: 'customer', header: '客户', render: r => <span>{w.session.hasPermission('relations:read') ? r.customer : (r.customer ? uiText('已隐藏') : '')}</span> },
            { key: 'due', header: '交期', render: r => r.due },
            { key: 'progress', header: '生产进度', render: r => <Meter segments={[{ value: r.progress, tone: "accent" }]} caption={uiText(r.progress + "%")} /> },
            { key: 'state', header: '当前状态', render: r => <Pill tone={r.tone}>{r.state}</Pill> },
          ]}
          empty={<EmptyState title={uiText("没有履行中的订单")} description={uiText("业务数据建立后将在这里汇总。")} />}
        />
      </Card>
    </section>}
    {canReceivables && <section className="mist-section">
      <Card>
        <CardHeader title={uiText("应收账龄")} sub={agingSubtitle} tools={canReports ? <Button variant="quiet" data-ai-guide="dashboard.aging-detail" data-ai-guide-label={uiText("查看明细")} onClick={() => w.go('reports', undefined, { section: 'aging' })}>{uiText("查看明细")}<ArrowRight size={14} /></Button> : undefined} />
        <DataTable
          ariaLabel={uiText("应收账龄概览")}
          rows={agingByCurrency}
          rowKey={r => r.id}
          columns={[
            { key: 'currency', header: '币种', render: r => r.currency },
            ...AGING_BUCKETS.map(b => ({ key: b.key, header: b.label, align: 'right' as const, render: (r: Record<string, number | string>) => platformMoney(Number(r[b.key])) })),
            { key: 'total', header: '未收合计', align: 'right', render: r => <b>{platformMoney(r.total)}</b> },
          ]}
          empty={<EmptyState title={uiText("没有未收应收")} compact />}
        />
      </Card>
    </section>}
  </>;
}
