import React from 'react';
import { ArrowRight, Package, Receipt, ShieldCheck, Users } from 'lucide-react';
import { isEnglishCatalogueLoaded, ui, uiText, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Button, Card, CardHeader, DataTable, EmptyState, Meter, MistPage, PageHeader, Pill, StatCard, StatGrid, Tabs } from '../../../../../components/mist';
import { isOverdueMistInvoice, isRecognizedMistInvoice, mistMoneyMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { addBusinessDays, weekStartOf } from '../../../../../server/src/shared/mistTeam';
import { workspaceMembers } from '../../runtime/members';
import type { useMistWorkspace } from '../../runtime/workspace';
import { TeamBoard } from './TeamBoard';
import { AGING_BUCKETS, buildOrderProgress, buildReceivableAging, ORDER_FINISHED_STATES } from './PlatformReports';
import { PlatformErrorNotice, platformMoney, PlatformSourceOrder, platformToday, usePlatform } from './platformShared';

export function buildPlatformReport(state: NonNullable<ReturnType<typeof useMistWorkspace>['state']>, from = '', to = '', currency = '') {
  const orders = state.orders.filter(o => (!from || o.createdAt.slice(0, 10) >= from) && (!to || o.createdAt.slice(0, 10) <= to) && (!currency || o.currency === currency));
  const invoices = state.invoices.filter(i => isRecognizedMistInvoice(i) && orders.some(o => o.id === i.orderId));
  return [...new Set(orders.map(o => o.currency))].map(currency => ({
    id: currency,
    currency,
    orders: orders.filter(o => o.currency === currency).length,
    amount: orders.filter(o => o.currency === currency).reduce((s, o) => s + mistMoneyMinor(o.amount), 0) / 100,
    invoiced: invoices.filter(i => i.currency === currency).reduce((s, i) => s + mistMoneyMinor(i.amount), 0) / 100,
    open: invoices.filter(i => i.currency === currency).reduce((s, i) => s + mistMoneyMinor(i.open), 0) / 100,
  }));
}

type DashboardTab = 'overview' | 'team';

/** 业务全景；业务主管（客户管理主管权限）与所有者多一个“团队”页签，看下属名下在手的事并督办。 */
export function DashboardPage() {
  const w = usePlatform();
  const owner = w.workspace?.access?.canManageCompany ?? w.workspace?.access?.role !== 'member', canTeam = owner || w.session.hasPermission('relations:admin');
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
    {tab === 'team' ? (w.state ? <TeamBoard state={w.state} members={members} viewer={viewer} can={w.session.hasPermission('relations:admin')} busy={w.loading || w.saving || !!w.pending} run={c => w.isCurrent() ? w.run(c) : Promise.resolve(undefined)} go={(view, id, extra) => w.go(view as any, id, extra as any)} key={weekly ? 'weekly' : 'team'} initialMode={weekly ? 'week' : 'now'} initialWeek={weekly ? addBusinessDays(weekStartOf(platformToday()), -7) : undefined} /> : <EmptyState title={uiText("正在读取团队数据")} compact />) : <DashboardOverview />}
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
  const active = w.state?.orders.filter(o => o.governance?.status === 'approved' && !ORDER_FINISHED_STATES.includes(o.state)) ?? [], due = w.state?.invoices.filter(i => isOverdueMistInvoice(i, today)) ?? [], risks = w.platform?.risks.filter(r => r.state !== 'Resolved') ?? [];
  const openPurchases = w.state?.fulfillment.purchases.filter(p => p.state === 'approved' && p.received < p.quantity).length ?? 0, openShipments = w.state?.fulfillment.shipments.filter(s => s.state !== 'departed' && s.state !== 'cancelled').length ?? 0, availableLots = w.state?.fulfillment.stock.filter(s => s.available > 0).length ?? 0;
  const late = w.state ? buildOrderProgress(w.state, today).filter(r => r.status === 'overdue') : [], aging = w.state ? buildReceivableAging(w.state, today) : [];
  const agingByCurrency = [...new Set(aging.map(r => r.currency))].map(currency => ({ id: currency, currency, ...Object.fromEntries([...AGING_BUCKETS.map(b => b.key), 'total'].map(k => [k, aging.filter(r => r.currency === currency).reduce((s, r) => s + mistMoneyMinor((r as any)[k]), 0) / 100])) })) as Array<{ id: string; currency: string } & Record<string, number>>;
  return <>
    <StatGrid>
      <div style={{ display: 'flex' }} data-ai-guide="dashboard.orders" data-ai-guide-label={uiText("履行中订单")} data-ai-guide-kind="button"><StatCard icon={Package} label={uiText("履行中订单")} value={active.length} onClick={() => w.go('orders')} /></div>
      <div style={{ display: 'flex' }} data-ai-guide="dashboard.overdue-orders" data-ai-guide-label={uiText("逾期未完成订单")} data-ai-guide-kind="button"><StatCard icon={Package} label={uiText("逾期未完成订单")} value={late.length} onClick={() => w.go('reports', undefined, { section: 'orders' })} /></div>
      <div style={{ display: 'flex' }} data-ai-guide="dashboard.overdue-invoices" data-ai-guide-label={uiText("逾期未收发票")} data-ai-guide-kind="button"><StatCard icon={Receipt} label={uiText("逾期未收发票")} value={due.length} onClick={() => w.go('reports', undefined, { section: 'aging' })} /></div>
      <div style={{ display: 'flex' }} data-ai-guide="dashboard.risks" data-ai-guide-label={uiText("待处理风险")} data-ai-guide-kind="button"><StatCard icon={ShieldCheck} label={uiText("待处理风险")} value={risks.length} onClick={() => w.go('risks')} /></div>
      <StatCard icon={Users} label={uiText("进行中客诉")} value={w.platform?.claims.filter(c => !['Closed', 'Cancelled'].includes(c.state)).length ?? 0} onClick={() => w.go('claims')} />
      <StatCard icon={Package} label={uiText("在手采购")} value={openPurchases} onClick={() => w.go('procurement')} />
      <StatCard icon={Package} label={uiText("待出运")} value={openShipments} onClick={() => w.go('shipments')} />
      <StatCard icon={Package} label={uiText("可用库存批次")} value={availableLots} onClick={() => w.go('inventory')} />
    </StatGrid>
    <section className="mist-section">
      <Card data-report-results>
        <CardHeader title={uiText("订单履行")} />
        <DataTable
          rows={active}
          rowKey={r => r.id}
          loading={w.loading}
          columns={[
            { key: 'order', header: '订单', render: r => <PlatformSourceOrder id={r.id} /> },
            { key: 'customer', header: '客户', render: r => r.customer },
            { key: 'due', header: '交期', render: r => r.due },
            { key: 'progress', header: '生产进度', render: r => <Meter segments={[{ value: r.progress, tone: "accent" }]} caption={uiText(r.progress + "%")} /> },
            { key: 'state', header: '当前状态', render: r => <Pill tone={r.tone}>{r.state}</Pill> },
          ]}
          empty={<EmptyState title={uiText("没有履行中的订单")} description={uiText("业务数据建立后将在这里汇总。")} />}
        />
      </Card>
    </section>
    <section className="mist-section">
      <Card>
        <CardHeader title={uiText("应收账龄")} sub={agingSubtitle} tools={<Button variant="quiet" data-ai-guide="dashboard.aging-detail" data-ai-guide-label={uiText("查看明细")} onClick={() => w.go('reports', undefined, { section: 'aging' })}>{uiText("查看明细")}<ArrowRight size={14} /></Button>} />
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
    </section>
  </>;
}
