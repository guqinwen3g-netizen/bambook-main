import { addToMap } from '../../../../../server/src/shared/numericMap';
import { isEnglishCatalogueLoaded, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
/** Marketing workbench: existing workspace commands, reasoned transitions and source-preserving CRM handoff. */
import React from 'react';
import { Download, Pencil, Plus, RefreshCw, Users } from 'lucide-react';
import { Banner, Button, Card, DataTable, EmptyState, Facts, Kanban, MistPage, Mono, ObjectCell, PageHeader, Pagination, Pill, SearchField, Segmented, Toolbar, type Column, type Tone } from '../../../../../components/mist';
import type { MarketCampaign, MarketLead } from '../../../../../server/src/shared/mistMarket';
import { marketBusinessDate } from '../../../../../server/src/shared/mistMarket';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { View } from '../../../../../types';
import { composeIntentScope, setComposeIntent } from '../../runtime/composeIntent';
import { ModuleEditorDialog, downloadModuleCsv, type ModuleEditorSpec } from './ModuleWorkbench';
import { useRouteDraft } from './useRouteDraft';
import { ActionBar, DetailBlock, DetailBody, ListDetail } from './pageKit';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './useRevisionLock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const PAGE_SIZE = 20;
export const CAMPAIGN_STATUS: Record<MarketCampaign['status'], { label: string; tone: Tone }> = {
  Draft: { label: '策划中', tone: 'neutral' }, Active: { label: '进行中', tone: 'accent' }, Paused: { label: '已暂停', tone: 'warn' }, Completed: { label: '已完成', tone: 'ok' }, Cancelled: { label: '已取消', tone: 'neutral' },
};
/** Mirrors the existing command's transition contract; no drag can skip a gate. Server remains authoritative. */
export const CAMPAIGN_NEXT: Record<MarketCampaign['status'], MarketCampaign['status'][]> = {
  Draft: ['Active', 'Cancelled'], Active: ['Paused', 'Completed', 'Cancelled'], Paused: ['Active', 'Completed', 'Cancelled'], Completed: [], Cancelled: [],
};
const transitionLabel: Partial<Record<MarketCampaign['status'], string>> = { Active: '开始活动', Paused: '暂停活动', Completed: '完成活动', Cancelled: '取消活动' };
const transitionText = (from: MarketCampaign['status'], next: MarketCampaign['status']) => next === 'Active' && from === 'Paused' ? '恢复活动' : transitionLabel[next]!;
export function campaignLeads(leads: MarketLead[], id: string) { return leads.filter(l => l.source === 'campaign' && l.parentId === id); }
export function leadOverdue(l: MarketLead, day: string) { return !['Converted', 'Lost'].includes(l.status) && !!l.followUpDate && l.followUpDate < day; }
export function campaignReminder(c: MarketCampaign, leads: MarketLead[], day: string) {
  const overdue = campaignLeads(leads, c.id).filter(l => leadOverdue(l, day)).length;
  const actual = Number(c.actualCost), budget = Number(c.budget);
  return { overdue, ended: ['Active', 'Paused'].includes(c.status) && c.endDate < day, overBudget: Number.isFinite(actual) && Number.isFinite(budget) && actual > budget };
}

export function CampaignWorkbench({ tabs, input, onEdit, products, attachments, history }: {
  tabs: React.ReactNode; input: (c?: MarketCampaign) => ModuleEditorSpec; onEdit: (spec: ModuleEditorSpec) => void;
  products: (c: MarketCampaign, can: boolean) => React.ReactNode;
  attachments: (c: MarketCampaign, locked: boolean) => React.ReactNode; history: (id: string) => React.ReactNode;
}) {
  const w = useMistWorkspace(), session = useMistSession(), { route, go } = useNav();
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const [query, setQuery] = React.useState(''), [stage, setStage] = React.useState<'all' | MarketCampaign['status']>('all'), [mode, setMode] = React.useState<'list' | 'board'>('list');
  const [reminder, setReminder] = React.useState<'all' | 'overdue' | 'ended' | 'budget'>('all');
  const [dialog, setDialog] = useRouteDraft<ModuleEditorSpec | null>(null);
  const [drawer, setDrawer] = React.useState(!!route.id);
  React.useEffect(() => setDrawer(!!route.id), [route.id]);
  const campaigns = w.state?.market.campaigns || [], leads = w.state?.market.leads || [];
  const current = campaigns.find(c => c.id === route.id), day = marketBusinessDate(businessNow()), can = session.hasPermission('marketing:write'), busy = w.saving || !!w.pending || !!w.pendingCreate;
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const campaignHiddenNames = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskCampaignText = React.useCallback(
    (raw?: string | null) => (raw && campaignHiddenNames.length ? replaceHiddenCounterpartyNames(raw, campaignHiddenNames) : (raw || '')),
    [campaignHiddenNames],
  );
  const stripCampaignSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, campaignHiddenNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [campaignHiddenNames, canReadCustomers, canReadSuppliers],
  );
  const campaignContainsHidden = React.useCallback(
    (c: MarketCampaign) =>
      campaignHiddenNames.length > 0 && [c.name, c.target, c.note].some(val => Boolean(val && replaceHiddenCounterpartyNames(val, campaignHiddenNames, '__HIDDEN__') !== val)),
    [campaignHiddenNames],
  );
  const canOpenEmails = session.canAccessView?.(View.Emails) !== false;
  const canOpenSeasons = session.canAccessView?.(View.Seasons) !== false;
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  React.useEffect(() => {
    if (!can && !w.saving && !w.pending && !w.pendingCreate && dialog) setDialog(null);
  }, [can, w.saving, w.pending, w.pendingCreate, dialog, setDialog]);
  const shown = campaigns.filter(c => {
    const r = campaignReminder(c, leads, day);
    return (stage === 'all' || c.status === stage) && (reminder === 'all' || (reminder === 'overdue' ? r.overdue > 0 : reminder === 'ended' ? r.ended : r.overBudget)) &&
      (!query.trim() || `${stripCampaignSearch(c.name)} ${c.code} ${stripCampaignSearch(c.target)} ${c.owner}`.toLowerCase().includes(query.trim().toLowerCase()));
  }).sort((a, b) => campaignReminder(b, leads, day).overdue - campaignReminder(a, leads, day).overdue || a.endDate.localeCompare(b.endDate));
  const [page, setPage] = React.useState(1);
  const scopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${w.workspace?.id ?? ''}`;
  const renderedRevision = validRevision(w.workspace?.revision);
  const liveWorkRef = React.useRef(w);
  React.useLayoutEffect(() => { liveWorkRef.current = w; }, [w]);
  const lock = useRevisionLock(scopeKey, renderedRevision, () => { setDialog(null); }, w.getLiveRevision);
  const runWithLock = async (command: Parameters<typeof w.run>[0], snap: LockSnapshot) => {
    if (!lock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前上下文已切换，请重新操作');
    const runFn = liveWorkRef.current.run;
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
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([scopeKey, query, stage, reminder]);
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
  const pick = (c: MarketCampaign) => { setDrawer(true); go('marketing', c.id, { section: 'campaigns' }, { keepScroll: true }); };
  const reset = () => { setQuery(''); setStage('all'); setReminder('all'); };
  const stageOptions = React.useMemo(
    () => [
      { value: 'all' as const, label: `${uiText('全部')} · ${campaigns.length}` },
      ...(Object.keys(CAMPAIGN_STATUS) as MarketCampaign['status'][]).map(s => ({
        value: s,
        label: `${uiText(CAMPAIGN_STATUS[s].label)} · ${campaigns.filter(c => c.status === s).length}`,
      })),
    ],
    [campaigns, locale, englishReady],
  );
  const campaignStatusMeta = (status: string) => CAMPAIGN_STATUS[status as MarketCampaign['status']] ?? { label: status || '未知状态', tone: 'neutral' as const };
  const campaignNext = (status: string) => CAMPAIGN_NEXT[status as MarketCampaign['status']] ?? [];
  const transition = (c: MarketCampaign, next: MarketCampaign['status']) => {
    if (!can || busy || !campaignNext(c.status).includes(next)) return;
    const snap = lock.capture();
    setDialog({ title: `${uiText(transitionText(c.status, next))} · ${maskCampaignText(c.name)}`, submitLabel: '确认', description: next === 'Completed' || next === 'Cancelled' ? '这是活动记录的终态，不能直接恢复。线索与客户业务仍保留；本操作不发送邮件或代表外部推广已执行。' : '只更新本公司的活动状态，不发送邮件或启动外部推广。',
      initialValues: {}, fields: [], submit: () => { if (!sessionRef.current.hasPermission('marketing:write')) throw new Error('当前账号没有营销写权限'); return runWithLock({ type: 'market.campaign.status', payload: { id: c.id, status: next } }, snap); } });
  };
  const columns: Column<MarketCampaign>[] = [
    { key: 'name', header: '活动 / 负责人', width: 'minmax(180px,1.4fr)', render: c => <ObjectCell name={maskCampaignText(c.name)} meta={<><Mono>{c.code}</Mono> · {c.owner}</>} /> },
    { key: 'dates', header: '期间', width: 'minmax(168px,1.15fr)', hideOnMobile: true, render: c => <span className={campaignReminder(c, leads, day).ended ? 'mist-num mist-tone-warn' : 'mist-num'}>{c.startDate} — {c.endDate}</span> },
    { key: 'leads', header: '线索 / 转 CRM', width: '98px', align: 'right', render: c => { const ls = campaignLeads(leads, c.id); return `${ls.length} / ${ls.filter(l => l.status === 'Converted').length}`; } },
    { key: 'status', header: '状态与提醒', width: '130px', render: c => { const r = campaignReminder(c, leads, day); const meta = campaignStatusMeta(c.status); return <span className="mist-col"><Pill tone={meta.tone}>{uiText(meta.label)}</Pill>{r.overdue > 0 && <small className="mist-tone-bad">{r.overdue}{uiText(" 条跟进逾期")}</small>}{r.overBudget && <small className="mist-tone-warn">{uiText("费用超预算")}</small>}</span>; } },
  ];
  const empty = <EmptyState title={uiText(campaigns.length ? '没有符合条件的活动' : '尚无营销活动')} description={uiText(campaigns.length ? '调整搜索、状态或提醒筛选。' : '创建活动，登记实际预算、负责人和来源线索。')} action={campaigns.length ? <Button onClick={reset}>{uiText("清除筛选")}</Button> : can ? <Button data-ai-sensitive="false" onClick={() => onEdit(input())}>{uiText("创建活动")}</Button> : undefined} />;
  const table = <Card><DataTable ariaLabel={uiText("营销活动列表")} loading={w.loading} rows={pagedShown} columns={columns} rowKey={c => c.id} selectedKey={current?.id} onRowClick={pick} empty={empty} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>;
  const board = <Card>{shown.length ? <Kanban<MarketCampaign> columns={(Object.keys(CAMPAIGN_STATUS) as MarketCampaign['status'][]).map(s => ({ id: s, title: uiText(CAMPAIGN_STATUS[s].label), color: s === 'Active' ? 'var(--mist-accent)' : s === 'Completed' ? 'var(--mist-ok)' : 'var(--mist-ink-3)', items: shown.filter(c => c.status === s) }))} itemKey={c => c.id} onOpen={pick}
    renderCard={c => { const r = campaignReminder(c, leads, day); return <><b>{maskCampaignText(c.name)}</b><div className="mist-obj-meta"><Mono>{c.code}</Mono> · {c.owner}</div><p>{maskCampaignText(c.target)}</p><div className="mist-kb-card-foot">{c.endDate} · {campaignLeads(leads, c.id).length}{uiText(" 条线索")}</div>{r.overdue > 0 && <small className="mist-tone-bad">{r.overdue}{uiText(" 条跟进逾期")}</small>}</>; }} /> : empty}</Card>;
  const detail = current ? <DetailBody data-campaign-detail={current.id} heading={<div className="mist-col"><span className="mist-eyebrow">{current.code}</span><h2 className="mist-h2">{maskCampaignText(current.name)}</h2></div>}>
    <Pill tone={campaignStatusMeta(current.status).tone}>{uiText(campaignStatusMeta(current.status).label)}</Pill>
    {campaignReminder(current, leads, day).ended && <Banner tone="warn" title={uiText("活动已过结束日期")}>{uiText("核对费用与线索结果后再完成活动；不会按日期自动结案。")}</Banner>}
    <ActionBar busy={busy} actions={(() => {
      const hiddenSupplierEmails = w.state && !canReadSuppliers ? hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).supplierEmails : null;
      const validBroadcastEmails = canReadCustomers
        ? campaignLeads(leads, current.id)
            .filter(l => l.email && l.status !== 'Lost' && (!hiddenSupplierEmails || !hiddenSupplierEmails.has(l.email.trim().toLowerCase())) && maskCampaignText(l.email) === l.email)
            .map(l => l.email)
        : [];
      return [
      { label: '编辑活动', icon: Pencil, sensitive: false, onClick: () => onEdit(input(current)), reason: !can ? '没有营销写权限' : !['Draft', 'Paused'].includes(current.status) ? '仅策划中或暂停的活动可编辑' : campaignContainsHidden(current) ? '当前账号无权查看该活动包含的保密信息，暂不可编辑' : false },
      { label: '管理线索', icon: Users, sensitive: false, onClick: () => go('marketing', undefined, { section: `campaign-leads:${current.id}` }), guideKey: 'marketing.leads' },
      ...campaignNext(current.status).map(next => ({ label: transitionText(current.status, next), sensitive: false, onClick: () => transition(current, next), reason: !can && '没有营销写权限' })),
      { label: '发送推广邮件', sensitive: false, hidden: !canOpenEmails, onClick: () => { if (!canReadCustomers || !validBroadcastEmails.length) return; setComposeIntent({ subject: maskCampaignText(current.name), body: current.target ? maskCampaignText(current.target) + '\n' : '', bcc: validBroadcastEmails.join(', ') }, composeIntentScope(session, w.workspace?.id)); go('emails'); }, reason: !can ? '没有营销写权限' : !canReadCustomers ? '需要业务伙伴查看权限以使用线索邮箱' : !session.hasPermission('emails:write') ? '需要邮件权限' : !validBroadcastEmails.length ? '本活动线索没有可用邮箱' : false },
    ];
    })()} />
    <DetailBlock title={uiText("实际费用与目标")}><Facts items={[{ label: '预算', value: `${current.currency} ${current.budget}` }, { label: '实际费用', value: `${current.currency} ${current.actualCost}` }, { label: '负责人', value: current.owner }, { label: '期间', value: `${current.startDate} — ${current.endDate}` }, { label: '目标客户群', value: maskCampaignText(current.target) }, { label: '说明', value: maskCampaignText(current.note) || uiText('未填写') }]} />
      {(() => { const diff = Number(current.actualCost) - Number(current.budget); return campaignReminder(current, leads, day).overBudget && Number.isFinite(diff) ? <Banner tone="warn" title={uiText("实际费用超出预算")}>{ui`超出 ${current.currency} ${diff.toFixed(2)}`}</Banner> : null; })()}
    </DetailBlock>
    <DetailBlock title={uiText("来源与产品")}>{canOpenSeasons && (current.seasonId || current.showId) && <div className="mist-row">{current.seasonId && <Button data-ai-sensitive="false" onClick={() => go('seasons', current.seasonId)}>{uiText("关联季节")}</Button>}{current.showId && <Button data-ai-sensitive="false" onClick={() => go('seasons', current.showId, { section: 'shows' })}>{uiText("关联展会")}</Button>}</div>}{products(current, can && ['Draft', 'Paused'].includes(current.status))}</DetailBlock>
    {/* mar54：投入产出（原币）：实际费用对比已转 CRM 线索的实际成交额与转出商机的预计金额，币种不同不合计。 */}
    {(() => { const ls = campaignLeads(leads, current.id), won = ls.filter(l => l.status === 'Converted'), opps = (w.state?.crm?.opportunities || []).filter(o => won.some(l => l.opportunityId === o.id));
      const sum = (rows: Array<{ currency: string; amount: number }>) => { const totals = new Map<string, number>(); for (const r of rows) addToMap(totals, r.currency, r.amount); return [...totals].map(([c, n]) => `${c} ${n.toLocaleString()}`).join(' / ') || '—'; };
      const actual = sum(won.map(l => ({ currency: l.currency, amount: Number(l.actualValue) })).filter(r => Number.isFinite(r.amount) && r.amount > 0)), pipeline = sum(opps.filter(o => o.stage !== 'lost').map(o => ({ currency: o.currency, amount: Number(o.amount) })).filter(r => Number.isFinite(r.amount)));
      const sameCurrency = won.filter(l => l.currency === current.currency).reduce((n, l) => { const value = Number(l.actualValue); return Number.isFinite(value) ? n + value : n; }, 0);
      const parsedCost = Number(current.actualCost), cost = Number.isFinite(parsedCost) ? parsedCost : 0;
      return <DetailBlock title={uiText('投入产出')}><Facts items={[{ label: '实际费用', value: `${current.currency} ${current.actualCost}` }, { label: '已成交（线索实际额）', value: actual }, { label: '转出商机（预计）', value: pipeline }, ...(cost > 0 && sameCurrency > 0 ? [{ label: `同币种产出 / 费用`, value: ui`${(sameCurrency / cost).toFixed(1)} 倍` }] : [])]} /></DetailBlock>; })()}
    <DetailBlock title={uiText("线索接续")}><Facts items={[{ label: '来源线索', value: campaignLeads(leads, current.id).length }, { label: '已转 CRM', value: campaignLeads(leads, current.id).filter(l => l.status === 'Converted').length }, { label: '跟进逾期', value: campaignReminder(current, leads, day).overdue }]} /></DetailBlock>
    {attachments(current, !can || ['Completed', 'Cancelled'].includes(current.status))}{history(current.id)}
  </DetailBody> : <EmptyState compact title={uiText("活动详情")} description={uiText("选择活动，核对费用、线索与下一步操作。")} />;
  return <MistPage width="wide"><PageHeader eyebrow={uiText("客户与市场 · 营销")} title={uiText("营销推广")} actions={<><Button icon={Download} disabled={!shown.length} data-ai-guide="marketing.export" data-ai-guide-label={uiText("导出")} onClick={() => downloadModuleCsv('营销活动.csv', ['活动', '状态', '负责人', '预算', '费用', '币种'], shown.map(c => [maskCampaignText(c.name), campaignStatusMeta(c.status).label, c.owner, c.budget, c.actualCost, c.currency]))}>{uiText("导出")}</Button><Button icon={RefreshCw} disabled={busy} onClick={() => void w.refresh()}>{uiText("刷新")}</Button>{can && <Button variant="primary" icon={Plus} disabled={busy} data-ai-guide="marketing.create" data-ai-guide-label={uiText("创建活动")} data-ai-sensitive="false" onClick={() => onEdit(input())}>{uiText("创建活动")}</Button>}</>} />
    {tabs}{!can && <Banner variant="status" tone="neutral" title={uiText("只读查看")}>{uiText("没有营销写权限，活动和线索仍可阅读。")}</Banner>}{w.error && <FailureNotice title={"读取或操作未完成"} detail={w.error} retry={() => void w.refresh()} />}
    <Toolbar><span data-ai-guide="marketing.search" data-ai-guide-label={uiText("搜索活动")} style={{ display: 'inline-flex', minWidth: 0, maxWidth: '100%' }}><SearchField value={query} onChange={setQuery} placeholder={uiText("搜索活动、编号、负责人或目标群体")} /></span><Segmented<'list' | 'board'> ariaLabel={uiText("视图")} value={mode} onChange={setMode} options={[{ value: 'list', label: '列表', guideKey: 'marketing.view.list', guideLabel: uiText('列表') }, { value: 'board', label: '看板', guideKey: 'marketing.view.board', guideLabel: uiText('看板') }]} /></Toolbar>
    <div className="mist-section mist-filter-bar"><Segmented<'all' | MarketCampaign['status']> ariaLabel={uiText("活动状态")} value={stage} onChange={setStage} options={stageOptions} />
      <Segmented<'all' | 'overdue' | 'ended' | 'budget'> ariaLabel={uiText("活动提醒")} value={reminder} onChange={setReminder} options={[{ value: 'all', label: '全部提醒' }, { value: 'overdue', label: '跟进逾期', guideKey: 'marketing.filter.overdue', guideLabel: uiText('跟进逾期') }, { value: 'ended', label: '到期未复盘' }, { value: 'budget', label: '费用超预算' }]} /></div>
    <ListDetail list={mode === 'list' || w.loading ? table : board} detail={detail} drawerOpen={drawer && !!current} drawerTitle={current ? maskCampaignText(current.name) : uiText('活动详情')} preserveDrawerTitle={!!current} onDrawerClose={() => { setDrawer(false); go('marketing', undefined, { section: 'campaigns' }); }} />
    <ModuleEditorDialog spec={dialog} onClose={() => setDialog(null)} />
  </MistPage>;
}
