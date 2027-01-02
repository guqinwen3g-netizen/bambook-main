import { addToMapRounded } from '../../../../../server/src/shared/numericMap';
import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
/** 季节性与趋势：季节时间线（SS / AW + 年份，里程碑与今日），本季实时业务；趋势标签关联面料档案与（由报价推出的）客户；展会线索一键转 CRM 客户或商机。 */
import React from 'react';
import { CalendarRange, Download, Flag, Pencil, Plus, RefreshCw, Sparkles, Tent, UserCheck, UserPlus, UserX } from 'lucide-react';
import { Banner, Button, Card, Checklist, DataTable, EmptyState, Facts, MistPage, Mono, ObjectCell, PageHeader, Pagination, Pill, Skeleton, Tabs, Timeline, type Column, type Tone } from '../../../../../components/mist';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { marketBusinessDate, type MarketLead, type MarketSeason, type MarketShow, type MarketTrend } from '../../../../../server/src/shared/mistMarket';
import { relationHoldReason } from '../../../../../server/src/shared/mistRelationHold';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const SEASONS_MONEY_2DP_RE = /^\d{1,12}(\.\d{1,2})?$/;
function validateSeasonsMoney2(raw: unknown, label: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!SEASONS_MONEY_2DP_RE.test(trimmed)) throw new Error(`${label}须为非负有效数字（最多两位小数）`);
  return trimmed;
}
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { View } from '../../../../../types';
import { ModuleEditorDialog, downloadModuleCsv, type ModuleEditorSpec } from './ModuleWorkbench';
/** 记跟进时默认一周后再跟进（营业日）。 */
const nextFollowUpDefault = () => new Date(Date.parse(marketBusinessDate(businessNow()) + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
import { useRouteDraft, useRouteScope } from './useRouteDraft';
import { ActionBar, DetailBlock, DetailBody, ListDetail, ListDetailPage, PreviewSummary, businessWhen, shortWhen, useListDetailRoute, useTablePagination } from './pageKit';
import { quotationStage } from './QuotationsPage';
import { CURRENCIES } from '../../runtime/tradeOptions';
import { FailureNotice } from '../../runtime/FailureNotice';
import { isMarketRevisionConflict } from './marketShared';
import { useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './useRevisionLock';

const PAGE_SIZE = 20;
type Tab = 'seasons' | 'trends' | 'shows';
const SEASON_STATUS: Record<MarketSeason['status'], { label: string; tone: Tone }> = { Planning: { label: '规划中', tone: 'neutral' }, Active: { label: '进行中', tone: 'accent' }, Closed: { label: '已结束', tone: 'neutral' } };
const SHOW_STATUS: Record<MarketShow['status'], { label: string; tone: Tone }> = { Planned: { label: '计划中', tone: 'neutral' }, Ongoing: { label: '展会中', tone: 'accent' }, Completed: { label: '已结束', tone: 'ok' }, Cancelled: { label: '已取消', tone: 'neutral' } };
const LEAD_STATUS: Record<MarketLead['status'], { label: string; tone: Tone }> = { New: { label: '新线索', tone: 'accent' }, Contacted: { label: '已联系', tone: 'neutral' }, Qualified: { label: '已确认需求', tone: 'neutral' }, Following: { label: '跟进中', tone: 'neutral' }, Converted: { label: '已转 CRM', tone: 'ok' }, Lost: { label: '已流失', tone: 'neutral' } };
const TREND_TYPE: Record<MarketTrend['type'], string> = { fabric: '面料', color: '颜色', craft: '工艺', composition: '成分' };
const daysBetween = (from: string, to: string): number | null => { const a = Date.parse(from + 'T00:00:00Z'), b = Date.parse(to + 'T00:00:00Z'); return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86400000) : null; };
const dayNum = (d: string) => Date.parse(d + 'T00:00:00Z');

/** 本季实时业务（按季节编码匹配）：订单按币种分别合计、开发、数字档案、未关闭报价、趋势与展会。 */
export function seasonBusiness(state: MistState | null, s: MarketSeason) {
  const code = s.code.toUpperCase(), same = (v: string) => (v || '').toUpperCase() === code;
  const orders = (state?.orders || []).filter(o => same(o.season));
  const amounts = new Map<string, number>(); for (const o of orders) addToMapRounded(amounts, o.currency, o.amount, 2);
  return {
    orders, amounts: [...amounts.entries()],
    devs: (state?.devs || []).filter(d => same(d.values.season)),
    products: (state?.market.products || []).filter(p => same(p.season)),
    quotations: (state?.market.quotations || []).filter(q => same(q.season) && ['draft', 'pending', 'sent', 'accepted'].includes(quotationStage(q))),
    trends: (state?.market.trends || []).filter(t => t.seasonId === s.id),
    shows: (state?.market.shows || []).filter(x => x.seasonId === s.id),
  };
}
/** 趋势关联的客户：报价条目引用了该趋势关联档案的客户（推导，不另行登记）。 */
export function trendCustomers(state: MistState | null, t: MarketTrend, options?: { canReadCustomers?: boolean }) {
  const canReadCustomers = options?.canReadCustomers ?? true;
  const ids = new Set(t.productIds), hits = new Map<string, string[]>();
  for (const q of state?.market.quotations || []) if (q.lines.some(l => ids.has(l.productId))) hits.set(q.customerId, [...(hits.get(q.customerId) || []), q.code]);
  return [...hits.entries()].map(([id, codes]) => ({ id, name: canReadCustomers ? (state?.customers.find(c => c.id === id)?.name || '未知客户') : uiText('已隐藏'), codes }));
}

export function SeasonTimeline({ seasons, day, selected, onPick, maskText }: { seasons: MarketSeason[]; day: string; selected?: string; onPick: (s: MarketSeason) => void; maskText?: (raw?: string | null) => string }) {
  const safeLabel = (raw?: string | null) => (maskText ? maskText(raw) : (raw || ''));
  const validSeasons = seasons.filter(s => Number.isFinite(dayNum(s.startDate)) && Number.isFinite(dayNum(s.endDate)));
  if (!validSeasons.length || !Number.isFinite(dayNum(day))) return null;
  const rows = [...validSeasons].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const start = Math.min(...rows.map(s => Math.min(dayNum(s.startDate), dayNum(s.endDate))), dayNum(day)), end = Math.max(...rows.map(s => Math.max(dayNum(s.startDate), dayNum(s.endDate))), dayNum(day)), span = Math.max(end - start, 86400000);
  const pos = (d: string) => `${((dayNum(d) - start) / span) * 100}%`;
  const months: string[] = []; {
    const totalMonths = Math.max(1, (end - start) / (30 * 86400000));
    const stepMonths = Math.max(3, Math.ceil(totalMonths / 80));
    const c = new Date(start);
    c.setUTCDate(1);
    while (c.getTime() <= end && months.length < 120) {
      if (c.getTime() >= start) months.push(c.toISOString().slice(0, 10));
      const prevTime = c.getTime();
      c.setUTCMonth(c.getUTCMonth() + stepMonths);
      if (!Number.isFinite(c.getTime()) || c.getTime() <= prevTime) break;
    }
  }
  return <Card><div className="mist-card-body mist-season-timeline" data-season-timeline aria-label={uiText("季节时间线")}>
    <div className="mist-season-axis">{months.filter(m => Math.abs(dayNum(m) - dayNum(day)) / span > 0.06).map(m => <span key={m} style={{ left: pos(m) }}>{m.slice(0, 7).replace('-', '/')}</span>)}<i className="mist-season-today" style={{ left: pos(day) }} title={ui`今天 ${day}`}><b>{uiText("今天")}</b></i></div>
    {rows.map(s => { const sStart = Math.min(dayNum(s.startDate), dayNum(s.endDate)), sEnd = Math.max(dayNum(s.startDate), dayNum(s.endDate)); return <button key={s.id} type="button" className="mist-season-row" aria-pressed={s.id === selected} onClick={() => onPick(s)}>
      <span className="mist-season-label"><Mono>{s.code}</Mono><small className="mist-muted">{uiText((SEASON_STATUS[s.status] ?? { label: s.status || '未知状态', tone: 'neutral' as const }).label)}</small></span>
      <span className="mist-season-track"><span className="mist-season-bar" data-status={s.status} style={{ left: `${((sStart - start) / span) * 100}%`, width: `${Math.max(0, ((sEnd - sStart) / span) * 100)}%` }} />
        {s.milestones.filter(m => Number.isFinite(dayNum(m.date))).map(m => <span key={m.label + m.date} className="mist-season-dot" data-done={m.date < day || undefined} style={{ left: pos(m.date) }} title={`${uiText(safeLabel(m.label))} · ${m.date}`} />)}
        <i className="mist-season-today" style={{ left: pos(day) }} /></span>
    </button>; })}
  </div></Card>;
}

export type SeasonWorkbenchProps = { attachments: (kind: 'season' | 'trend' | 'show' | 'showLead', row: { id: string; fileIds: string[] }, locked: boolean) => React.ReactNode; history: (id: string) => React.ReactNode };

const MILESTONE_ROWS = 6;
export function SeasonWorkbench({ attachments, history }: SeasonWorkbenchProps) {
  useInterfaceLanguage();
  const work = useMistWorkspace(), { state, workspace, error, refresh, loading, saving, pending, pendingCreate } = work, session = useMistSession(), { go, route } = useNav(), scope = useRouteScope();
  const liveWorkRef = React.useRef(work);
  React.useLayoutEffect(() => { liveWorkRef.current = work; }, [work]);
  const legacyShow = route.section?.startsWith('show-leads:') ? route.section.slice('show-leads:'.length) : '';
  const tab: Tab = legacyShow || route.section === 'shows' ? 'shows' : route.section === 'trends' ? 'trends' : 'seasons';
  const [picked, setPicked] = React.useState<string | null>(legacyShow || route.id || null), [drawer, setDrawer] = React.useState(!!(legacyShow || route.id));
  const [dialog, setDialog] = useRouteDraft<ModuleEditorSpec | null>(null);
  const scopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${workspace?.id ?? ''}`;
  const revLock = useRevisionLock(scopeKey, validRevision(workspace?.revision), () => setDialog(null), work.getLiveRevision);
  const runWithLock = async (command: Parameters<typeof work.run>[0], snap: LockSnapshot) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前账号或公司已变化，请重新打开操作');
    try {
      const receipt = snap.expectedRevision !== undefined
        ? await liveWorkRef.current.run(command, { expectedRevision: snap.expectedRevision })
        : await liveWorkRef.current.run(command);
      revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      revLock.refreshOnConflict(snap, err);
      throw err;
    }
  };
  const full = useListDetailRoute();
  React.useEffect(() => {
    const targetId = legacyShow || route.id;
    if (targetId) {
      setPicked(targetId);
      setDrawer(true);
    } else {
      setPicked(null);
      setDrawer(false);
    }
  }, [route.id, legacyShow]);
  const day = marketBusinessDate(businessNow());
  const m = state?.market, seasons = m?.seasons || [], trends = m?.trends || [], shows = m?.shows || [], leads = m?.leads || [];
  const can = session.hasPermission('seasons:write'), canCrm = session.hasPermission('relations:write'), canReadCustomers = session.hasPermission('relations:read'), canReadSuppliers = session.hasPermission('suppliers:read'), canMarketing = session.hasPermission('marketing:write'), canReviewReports = session.hasPermission('reports:admin'), canReadOrders = session.hasPermission('orders:read'), locked = saving || !!pending || !!pendingCreate;
  const seasonHiddenNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskSeasonText = React.useCallback(
    (raw?: string | null) => (raw && seasonHiddenNames.length ? replaceHiddenCounterpartyNames(raw, seasonHiddenNames) : (raw || '')),
    [seasonHiddenNames],
  );
  const hasHiddenInList = (raw: string | null | undefined, hiddenNames: string[]) =>
    Boolean(raw && hiddenNames.length && replaceHiddenCounterpartyNames(raw, hiddenNames, '__HIDDEN__') !== raw);
  const seasonContainsHidden = (s: MarketSeason, hiddenNames = seasonHiddenNames) =>
    [s.name, s.note, ...(s.milestones || []).map(x => x.label)].some(v => hasHiddenInList(v, hiddenNames));
  const trendContainsHidden = (t: MarketTrend, hiddenNames = seasonHiddenNames) =>
    [t.name, t.source, t.note].some(v => hasHiddenInList(v, hiddenNames));
  const showContainsHidden = (x: MarketShow, hiddenNames = seasonHiddenNames) =>
    [x.name, x.location, x.note].some(v => hasHiddenInList(v, hiddenNames));
  const showLeadContainsHidden = (l: MarketLead, hiddenNames = seasonHiddenNames) =>
    [l.name, l.company, l.email, l.demand, l.note, ...(l.followUps || []).map(f => f.note)].some(v => hasHiddenInList(v, hiddenNames));
  const liveHiddenNames = () => {
    const liveState = liveWorkRef.current.state ?? state;
    const liveCust = sessionRef.current.hasPermission('relations:read');
    const liveSup = sessionRef.current.hasPermission('suppliers:read');
    return liveState ? collectHiddenTextTokens(liveState, {
      canReadCustomers: liveCust,
      canReadSuppliers: liveSup,
    }, hiddenSideContactData(liveState, liveCust, liveSup).hiddenTerms) : seasonHiddenNames;
  };
  const canOpenQuotations = session.canAccessView?.(View.Quotations) !== false;
  const canOpenProducts = session.canAccessView?.(View.Products) !== false;
  const canOpenCrm = canReadCustomers && session.canAccessView?.(View.CRM) !== false;
  const canOpenOrders = canReadOrders && session.canAccessView?.(View.Orders) !== false;
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);
  const dialogPermRef = React.useRef<'seasons' | 'review' | 'convert' | 'void' | null>(null);
  const openDialog = React.useCallback((spec: ModuleEditorSpec, perm: 'seasons' | 'review' | 'convert' | 'void') => {
    dialogPermRef.current = perm;
    setDialog(spec);
  }, [setDialog]);
  const closeDialog = React.useCallback(() => {
    dialogPermRef.current = null;
    setDialog(null);
  }, [setDialog]);
  React.useEffect(() => {
    if (!dialog || saving) return;
    const perm = dialogPermRef.current;
    const allowed = perm === 'convert'
      ? (canCrm && canMarketing)
      : perm === 'review'
        ? (can && canReviewReports && canReadOrders)
        : perm === 'void'
          ? (can && !isRowScoped)
          : can;
    if (!allowed) closeDialog();
  }, [dialog, saving, can, isRowScoped, canCrm, canMarketing, canReviewReports, canReadOrders, closeDialog]);
  const seasonName = (id: string) => { const s = seasons.find(x => x.id === id); return s ? s.code : uiText('未关联季节'); };
  const seasonOptions = [{ value: '', label: uiText('未关联季节') }, ...seasons.map(s => ({ value: s.id, label: `${s.code} · ${maskSeasonText(s.name)}` }))];
  const switchTab = (t: Tab) => { setPicked(null); setDrawer(false); go('seasons', undefined, { section: t }); };
  const pick = (id: string) => { setPicked(id); setDrawer(true); go('seasons', id, { section: tab }, { keepScroll: true }); };
  // mar47：里程碑按行录入名称与日期，空行忽略。
  const seasonSpec = (s?: MarketSeason): ModuleEditorSpec => {
    const snap = revLock.capture();
    const rows = Math.min(12, Math.max(MILESTONE_ROWS, (s?.milestones.length || 0) + 2)), slots = Array.from({ length: rows }, (_, i) => i);
    return {
    title: s ? `编辑 ${s.code}` : '新建季节', submitLabel: '保存',
    sections: [{ id: 'season', label: '季节', fields: ['code', 'name', 'startDate', 'endDate', 'status', 'note'] }, { id: 'milestones', label: '里程碑', fields: slots.flatMap(i => [`m${i}`, `d${i}`]) }],
    initialValues: { ...(s ? { code: s.code, name: s.name, startDate: s.startDate, endDate: s.endDate, status: s.status, note: s.note } : { code: '', name: '', startDate: '', endDate: '', status: 'Planning', note: '' }), ...Object.fromEntries(slots.flatMap(i => [[`m${i}`, s?.milestones[i]?.label || ''], [`d${i}`, s?.milestones[i]?.date || '']])) },
    fields: [{ key: 'code', label: '季节编码', required: true, readonly: !!s, hint: 'SS27 或 AW27；保存后不可改' }, { key: 'name', label: '季节名称', required: true },
      { key: 'startDate', label: '开始日期', type: 'date', required: true }, { key: 'endDate', label: '结束日期', type: 'date', required: true },
      { key: 'status', label: '状态', type: 'select', options: (['Planning', 'Active', 'Closed'] as const).map(v => ({ value: v, label: SEASON_STATUS[v].label })) },
      { key: 'note', label: '备注', type: 'textarea' },
      ...slots.flatMap(i => [{ key: `m${i}`, label: `里程碑 ${i + 1}` }, { key: `d${i}`, label: `日期 ${i + 1}`, type: 'date' as const }])],
    submit: v => {
      if (!sessionRef.current.hasPermission('seasons:write')) throw new Error('当前账号没有季节与趋势写权限');
      if (s) {
        const liveSeason = liveWorkRef.current.state?.market?.seasons?.find(x => x.id === s.id) ?? s;
        if (seasonContainsHidden(liveSeason, liveHiddenNames())) throw new Error('当前账号无权查看该季节包含的保密信息，暂不可编辑');
      }
      const startDate = String(v.startDate ?? '').trim();
      const endDate = String(v.endDate ?? '').trim();
      if (!isCalendarDay(startDate)) throw new Error('开始日期须为有效日期（YYYY-MM-DD）');
      if (!isCalendarDay(endDate)) throw new Error('结束日期须为有效日期（YYYY-MM-DD）');
      if (startDate > endDate) throw new Error('开始日期不能晚于结束日期');
      const milestones = slots.flatMap(i => { const label = String(v[`m${i}`] ?? '').trim(), date = String(v[`d${i}`] ?? '').trim(); if (!label && !date) return []; if (!label || !date) throw new Error(`里程碑 ${i + 1} 须同时填写名称与日期`); if (!isCalendarDay(date)) throw new Error(`里程碑 ${i + 1} 日期须为有效日期（YYYY-MM-DD）`); return [{ label, date }]; });
      return runWithLock({ type: 'market.season.save', payload: { id: s?.id, input: { code: String(v.code ?? ''), name: String(v.name ?? ''), startDate, endDate, status: String(v.status) as MarketSeason['status'], milestones, note: String(v.note ?? ''), fileIds: s?.fileIds || [] } } }, snap);
    },
  }; };
  const fabricProducts = (m?.products || []).filter(p => p.category === 'fabric');
  // mar47：趋势关联面料改为勾选（使用中的面料档案及已关联的）。
  const trendSpec = (t?: MarketTrend): ModuleEditorSpec => { const snap = revLock.capture(); const pickable = fabricProducts.filter(p => p.status === 'active' || t?.productIds.includes(p.id)); return {
    title: t ? `编辑趋势 ${maskSeasonText(t.name)}` : '记录趋势', submitLabel: '保存',
    sections: [{ id: 'trend', label: '趋势', fields: ['name', 'type', 'seasonId', 'source', 'note'] }, { id: 'products', label: '关联面料', fields: pickable.map(p => `p:${p.id}`) }],
    initialValues: { ...(t ? { name: t.name, type: t.type, seasonId: t.seasonId, source: t.source, note: t.note } : { name: '', type: 'fabric', seasonId: seasons.find(s => s.status === 'Active')?.id || seasons[0]?.id || '', source: '', note: '' }), ...Object.fromEntries(pickable.map(p => [`p:${p.id}`, !!t?.productIds.includes(p.id)])) },
    fields: [{ key: 'name', label: '趋势名称', required: true }, { key: 'type', label: '类别', type: 'select', options: (Object.keys(TREND_TYPE) as MarketTrend['type'][]).map(k => ({ value: k, label: TREND_TYPE[k] })) },
      { key: 'seasonId', label: '季节', type: 'select', required: true, options: seasonOptions.slice(1) }, { key: 'source', label: '来源依据', required: true },
      { key: 'note', label: '观察内容', type: 'textarea' }, ...pickable.map(p => ({ key: `p:${p.id}`, label: `${p.sku} · ${maskSeasonText(p.name)}`, type: 'checkbox' as const }))],
    submit: v => { if (!sessionRef.current.hasPermission('seasons:write')) throw new Error('当前账号没有季节与趋势写权限'); if (t) { const liveTrend = liveWorkRef.current.state?.market?.trends?.find(x => x.id === t.id) ?? t; if (trendContainsHidden(liveTrend, liveHiddenNames())) throw new Error('当前账号无权查看该趋势包含的保密信息，暂不可编辑'); } const productIds = pickable.filter(p => v[`p:${p.id}`] === true).map(p => p.id);
      return runWithLock({ type: 'market.trend.save', payload: { id: t?.id, input: { name: String(v.name ?? ''), type: String(v.type) as MarketTrend['type'], seasonId: String(v.seasonId ?? ''), source: String(v.source ?? ''), productIds, note: String(v.note ?? ''), fileIds: t?.fileIds || [] } } }, snap); },
  }; };
  const showSpec = (x?: MarketShow): ModuleEditorSpec => {
    const snap = revLock.capture();
    return {
    title: x ? `编辑 ${maskSeasonText(x.name)}` : '新建展会', submitLabel: '保存',
    initialValues: x ? { name: x.name, location: x.location, seasonId: x.seasonId, startDate: x.startDate, endDate: x.endDate, booth: x.booth, attendees: x.attendees, cost: x.cost, currency: x.currency, status: x.status, note: x.note } : { name: '', location: '', seasonId: '', startDate: '', endDate: '', booth: '', attendees: '', cost: '0', currency: 'USD', status: 'Planned', note: '' },
    fields: [{ key: 'name', label: '展会名称', required: true }, { key: 'location', label: '地点', required: true }, { key: 'seasonId', label: '季节', type: 'select', options: seasonOptions },
      { key: 'startDate', label: '开始日期', type: 'date', required: true }, { key: 'endDate', label: '结束日期', type: 'date', required: true }, { key: 'booth', label: '展位' }, { key: 'attendees', label: '参与人' },
      { key: 'cost', label: '费用', required: true, hint: '最多两位小数' }, { key: 'currency', label: '币种', type: 'choice', options: CURRENCIES, strict: true, required: true }, { key: 'status', label: '状态', type: 'select', options: (Object.keys(SHOW_STATUS) as MarketShow['status'][]).map(k => ({ value: k, label: SHOW_STATUS[k].label })) }, { key: 'note', label: '备注', type: 'textarea' }],
    submit: v => {
      if (!sessionRef.current.hasPermission('seasons:write')) throw new Error('当前账号没有季节与趋势写权限');
      if (x) {
        const liveShow = liveWorkRef.current.state?.market?.shows?.find(item => item.id === x.id) ?? x;
        if (showContainsHidden(liveShow, liveHiddenNames())) throw new Error('当前账号无权查看该展会包含的保密信息，暂不可编辑');
      }
      const startDate = String(v.startDate ?? '').trim();
      const endDate = String(v.endDate ?? '').trim();
      if (!isCalendarDay(startDate)) throw new Error('开始日期须为有效日期（YYYY-MM-DD）');
      if (!isCalendarDay(endDate)) throw new Error('结束日期须为有效日期（YYYY-MM-DD）');
      if (startDate > endDate) throw new Error('开始日期不能晚于结束日期');
      const cost = validateSeasonsMoney2(v.cost, '费用');
      return runWithLock({ type: 'market.show.save', payload: { id: x?.id, input: { name: String(v.name ?? ''), location: String(v.location ?? ''), seasonId: String(v.seasonId ?? ''), startDate, endDate, booth: String(v.booth ?? ''), attendees: String(v.attendees ?? ''), cost, currency: String(v.currency ?? '').toUpperCase(), status: String(v.status) as MarketShow['status'], note: String(v.note ?? ''), fileIds: x?.fileIds || [] } } }, snap);
    },
  }; };
  const leadSpec = (show: MarketShow, l?: MarketLead): ModuleEditorSpec => {
    const manageable = workspace?.access?.manageableCustomerIds;
    const archivedCustomerIds = new Set((state?.market?.relations || []).filter(rel => rel.status === 'archived' && rel.customerId).map(rel => rel.customerId));
    const selectableCustomers = canReadCustomers
      ? (state?.customers || []).filter(c => c.id === l?.customerId || (!archivedCustomerIds.has(c.id) && !(state && relationHoldReason(state, { customerId: c.id })) && (!manageable || manageable.includes(c.id))))
      : [];
    const customerFieldOptions = canReadCustomers
      ? [{ value: '', label: '尚未关联' }, ...selectableCustomers.map(c => ({ value: c.id, label: c.name, preserveLabel: true }))]
      : [{ value: '', label: '尚未关联' }, ...(l?.customerId ? [{ value: l.customerId, label: uiText('已隐藏'), preserveLabel: true }] : [])];
    const snap = revLock.capture();
    return {
    title: l ? `编辑线索 ${canReadCustomers ? maskSeasonText(l.name) : uiText('已隐藏')}` : `录入 ${maskSeasonText(show.name)} 线索`, submitLabel: '保存',
    initialValues: l ? { name: canReadCustomers ? l.name : '', company: canReadCustomers ? l.company : '', email: canReadCustomers ? l.email : '', phone: canReadCustomers ? l.phone : '', demand: l.demand, customerId: l.customerId || '', followUpDate: l.followUpDate, estimatedValue: l.estimatedValue, currency: l.currency, note: l.note } : { name: '', company: '', email: '', phone: '', demand: '', customerId: '', followUpDate: '', estimatedValue: '0', currency: show.currency, note: '' },
    fields: [{ key: 'name', label: '联系人', required: true }, { key: 'company', label: '公司', required: true }, { key: 'email', label: '邮箱' }, { key: 'phone', label: '电话' }, { key: 'demand', label: '采购需求', type: 'textarea', required: true },
      ...(canReadCustomers || l?.customerId ? [{ key: 'customerId', label: '关联现有客户', type: 'select' as const, options: customerFieldOptions }] : []),
      { key: 'followUpDate', label: '下次跟进日期', type: 'date' }, { key: 'estimatedValue', label: '预计金额', required: true }, { key: 'currency', label: '币种', type: 'choice', options: CURRENCIES, strict: true, required: true }, { key: 'note', label: '跟进说明', type: 'textarea' }],
    submit: v => {
      if (!sessionRef.current.hasPermission('seasons:write')) throw new Error('当前账号没有季节与趋势写权限');
      if (l) {
        if (!sessionRef.current.hasPermission('relations:read')) throw new Error('需要业务伙伴查看权限才能编辑线索');
        const liveLead = liveWorkRef.current.state?.market?.leads?.find(item => item.id === l.id) ?? l;
        if (showLeadContainsHidden(liveLead, liveHiddenNames())) throw new Error('当前账号无权查看该线索包含的保密信息，暂不可编辑');
      }
      const followUpDate = String(v.followUpDate ?? '').trim();
      if (followUpDate && !isCalendarDay(followUpDate)) throw new Error('下次跟进日期须为有效日期（YYYY-MM-DD）');
      const estimatedValue = validateSeasonsMoney2(v.estimatedValue, '预计金额');
      const pickedCustomerId = canReadCustomers ? String(v.customerId ?? '').trim() : (l?.customerId || '');
      const liveState = liveWorkRef.current.state ?? state;
      if (canReadCustomers && pickedCustomerId && pickedCustomerId !== (l?.customerId || '') && liveState) {
        if ((liveState.market?.relations || []).some(rel => rel.customerId === pickedCustomerId && rel.status === 'archived')) {
          throw new Error('所选客户已停用，不能关联到线索');
        }
        const held = relationHoldReason(liveState, { customerId: pickedCustomerId });
        if (held) throw new Error(held);
      }
      return runWithLock({ type: 'market.showLead.save', payload: { id: l?.id, input: { name: String(v.name ?? ''), company: String(v.company ?? ''), email: String(v.email ?? ''), phone: String(v.phone ?? ''), demand: String(v.demand ?? ''), customerId: pickedCustomerId, followUpDate, estimatedValue, actualValue: l?.actualValue || '0', currency: String(v.currency ?? '').toUpperCase(), note: String(v.note ?? ''), source: 'show', parentId: show.id, fileIds: l?.fileIds || [] } } }, snap);
    },
  }; };
  const convertSpec = (l: MarketLead): ModuleEditorSpec => {
    const manageable = workspace?.access?.manageableCustomerIds;
    const archivedIds = new Set((state?.market?.relations || []).filter(rel => rel.status === 'archived' && rel.customerId).map(rel => rel.customerId));
    const activeCusts = canReadCustomers ? (state?.customers || []).filter(c => !archivedIds.has(c.id) && !(state && relationHoldReason(state, { customerId: c.id })) && (!manageable || manageable.includes(c.id))) : [];
    const same = canReadCustomers ? activeCusts.find(c => c.name.trim().toLowerCase() === l.company.trim().toLowerCase()) : undefined;
    const archivedSame = canReadCustomers && !same ? (state?.customers || []).find(c => archivedIds.has(c.id) && (!manageable || manageable.includes(c.id)) && c.name.trim().toLowerCase() === l.company.trim().toLowerCase()) : undefined;
    const heldSame = canReadCustomers && !same && !archivedSame ? (state?.customers || []).find(c => Boolean(state && relationHoldReason(state, { customerId: c.id })) && (!manageable || manageable.includes(c.id)) && c.name.trim().toLowerCase() === l.company.trim().toLowerCase()) : undefined;
    const archivedLinked = Boolean(l.customerId && archivedIds.has(l.customerId));
    const heldLinked = l.customerId && state ? relationHoldReason(state, { customerId: l.customerId }, !canReadCustomers) : '';
    const initialCustomerId = canReadCustomers ? ((l.customerId && activeCusts.some(c => c.id === l.customerId)) ? l.customerId : (same?.id || '')) : (l.customerId && !archivedLinked && !heldLinked ? l.customerId : '');
    const convertIssue = (v: Parameters<NonNullable<ModuleEditorSpec['issue']>>[0]) => {
      const picked = String(v.customerId ?? '').trim();
      const liveState = liveWorkRef.current.state ?? state;
      const liveCanRead = sessionRef.current.hasPermission('relations:read');
      const liveManageable = liveWorkRef.current.workspace?.access?.manageableCustomerIds;
      if (picked && liveState) {
        if ((liveState.market?.relations || []).some(rel => rel.customerId === picked && rel.status === 'archived')) {
          return '所选客户已停用，请先在关系档案恢复该客户或改选其他在用客户';
        }
        const held = relationHoldReason(liveState, { customerId: picked }, !liveCanRead);
        if (held) return held;
      }
      if (!picked && liveState) {
        const liveArchivedIds = new Set((liveState.market?.relations || []).filter(rel => rel.status === 'archived' && rel.customerId).map(rel => rel.customerId));
        if (liveCanRead) {
          const liveVisible = liveState.customers || [];
          const liveSameActive = liveVisible.find(c => !liveArchivedIds.has(c.id) && !relationHoldReason(liveState, { customerId: c.id }) && (!liveManageable || liveManageable.includes(c.id)) && c.name.trim().toLowerCase() === l.company.trim().toLowerCase());
          if (!liveSameActive) {
            const liveArchivedSame = liveVisible.find(c => liveArchivedIds.has(c.id) && (!liveManageable || liveManageable.includes(c.id)) && c.name.trim().toLowerCase() === l.company.trim().toLowerCase());
            if (liveArchivedSame) return `已有同名已停用客户「${liveArchivedSame.name}」，请先在关系档案恢复该客户或改选其他在用客户`;
            const liveHeldSame = liveVisible.find(c => Boolean(relationHoldReason(liveState, { customerId: c.id })) && (!liveManageable || liveManageable.includes(c.id)) && c.name.trim().toLowerCase() === l.company.trim().toLowerCase());
            if (liveHeldSame) return relationHoldReason(liveState, { customerId: liveHeldSame.id }) || `已有同名已冻结客户「${liveHeldSame.name}」，请先解冻后再转入`;
          }
        }
        if (l.customerId && liveArchivedIds.has(l.customerId)) return '原关联客户已停用，请先编辑线索取消停用客户关联或改选其他在用客户';
        const liveHeldLinked = l.customerId ? relationHoldReason(liveState, { customerId: l.customerId }, !liveCanRead) : '';
        if (liveHeldLinked) return liveHeldLinked;
      }
      return '';
    };
    const convertCustomerOptions = canReadCustomers
      ? [...(same ? [] : [{ value: '', label: `新建客户：${l.company}` }]), ...activeCusts.map(c => ({ value: c.id, label: `${c.name} · ${c.code}` }))]
      : [{ value: '', label: `新建客户：${uiText('已隐藏')}` }, ...(l.customerId && !archivedLinked && !heldLinked ? [{ value: l.customerId, label: uiText('已隐藏') }] : [])];
    const snap = revLock.capture();
    const safeCompany = canReadCustomers && !hasHiddenInList(l.company, seasonHiddenNames) ? l.company : '';
    const safeDemand = !hasHiddenInList(l.demand, seasonHiddenNames) ? l.demand.slice(0, 24) : '';
    const defaultOppTitle = safeCompany && safeDemand ? `${safeCompany} · ${safeDemand}` : (safeCompany || safeDemand || '');
    return { title: `把 ${canReadCustomers ? maskSeasonText(l.name) : uiText('已隐藏')} · ${canReadCustomers ? maskSeasonText(l.company) : uiText('已隐藏')} 转入 CRM`, submitLabel: '转入 CRM', description: same ? `已有同名客户 ${same.name}，默认关联该客户，不重复建档。` : undefined,
      initialValues: { customerId: initialCustomerId, withOpportunity: true, title: defaultOppTitle, domain: /面料|米|码|fabric/i.test(l.demand) ? 'fabric' : 'garment', amount: l.estimatedValue || '0', currency: l.currency, expectedDate: Number.isFinite(dayNum(day)) ? new Date(dayNum(day) + 30 * 86400000).toISOString().slice(0, 10) : '' },
      fields: [{ key: 'customerId', label: '客户', type: 'select', options: convertCustomerOptions },
        { key: 'withOpportunity', label: '同时建立商机', type: 'checkbox' }, { key: 'title', label: '商机名称' }, { key: 'domain', label: '业务板块', type: 'select', options: [{ value: 'garment', label: '成衣' }, { value: 'fabric', label: '面料' }] },
        { key: 'amount', label: '预计金额' }, { key: 'currency', label: '币种', type: 'choice', options: CURRENCIES, strict: true }, { key: 'expectedDate', label: '预计成交日', type: 'date' }],
      issue: convertIssue,
      submit: async v => { if (!sessionRef.current.hasPermission('relations:write') || !sessionRef.current.hasPermission('marketing:write')) throw new Error('当前账号没有线索转入 CRM 权限');
        if (!sessionRef.current.hasPermission('relations:read')) throw new Error('需要业务伙伴查看权限才能将线索转入 CRM');
        const liveLead = liveWorkRef.current.state?.market?.leads?.find(item => item.id === l.id) ?? l;
        if (showLeadContainsHidden(liveLead, liveHiddenNames())) throw new Error('当前账号无权查看该线索包含的保密信息，暂不可转入 CRM');
        const block = convertIssue(v);
        if (block) throw new Error(block);
        const opp = v.withOpportunity ? { title: String(v.title ?? '').trim(), domain: String(v.domain) as 'garment' | 'fabric', amount: validateSeasonsMoney2(v.amount, '预计金额'), currency: String(v.currency ?? '').toUpperCase(), expectedDate: String(v.expectedDate ?? '').trim() } : null;
        if (opp && (!opp.title || !opp.expectedDate)) throw new Error('建立商机须填写商机名称与预计成交日');
        if (opp && !isCalendarDay(opp.expectedDate)) throw new Error('预计成交日须为有效日期（YYYY-MM-DD）');
        try {
          await runWithLock({ type: 'market.lead.convertToCrm', payload: { id: l.id, customerId: String(v.customerId ?? '').trim() || undefined, opportunity: opp } }, snap);
        } catch (err) {
          if (isMarketRevisionConflict(err)) {
            liveWorkRef.current.dismissError?.(err instanceof Error ? err.message : '');
            throw new Error('资料已刷新，请关闭后重新打开。');
          }
          throw err;
        } } };
  };
  const progressSpec = (l: MarketLead, next: 'Following' | 'Lost'): ModuleEditorSpec => { const snap = revLock.capture(); return { title: next === 'Lost' ? `标记 ${canReadCustomers ? maskSeasonText(l.name) : uiText('已隐藏')} 已流失` : `记录 ${canReadCustomers ? maskSeasonText(l.name) : uiText('已隐藏')} 跟进`, submitLabel: '保存', initialValues: { note: '', followUpDate: next === 'Lost' ? '' : nextFollowUpDefault() }, fields: [{ key: 'note', label: next === 'Lost' ? '流失原因' : '跟进内容', type: 'textarea', required: true }, ...(next === 'Lost' ? [] : [{ key: 'followUpDate', label: '下次跟进', type: 'date' as const, required: true }])], submit: v => { if (!sessionRef.current.hasPermission('seasons:write')) throw new Error('当前账号没有季节与趋势写权限'); const nextFollowUp = String(v.followUpDate ?? '').trim(); if (next !== 'Lost' && !isCalendarDay(nextFollowUp)) throw new Error('下次跟进日期须为有效日期（YYYY-MM-DD）'); return runWithLock({ type: 'market.showLead.transition', payload: { id: l.id, status: next, note: String(v.note ?? ''), ...(next === 'Lost' ? {} : { followUpDate: nextFollowUp }) } }, snap); } }; };

  const seasonRows = [...seasons].sort((a, b) => ({ Active: 0, Planning: 1, Closed: 2 })[a.status] - ({ Active: 0, Planning: 1, Closed: 2 })[b.status] || a.startDate.localeCompare(b.startDate));
  const trendRows = [...trends].sort((a, b) => seasonName(a.seasonId).localeCompare(seasonName(b.seasonId)) || a.type.localeCompare(b.type));
  const showLeads = (x: MarketShow) => leads.filter(l => l.source === 'show' && l.parentId === x.id);
  const showRows = [...shows].sort((a, b) => b.startDate.localeCompare(a.startDate));
  const [page, setPage] = React.useState(1);
  const activeRows = tab === 'seasons' ? seasonRows : tab === 'trends' ? trendRows : showRows;
  const pages = Math.max(1, Math.ceil(activeRows.length / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([scopeKey, tab]);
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
  const pagedSeasonRows = seasonRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const pagedTrendRows = trendRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const pagedShowRows = showRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const paginationFooter = pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined;
  const selSeason = tab === 'seasons' ? seasons.find(s => s.id === picked) : undefined, selTrend = tab === 'trends' ? trends.find(t => t.id === picked) : undefined, selShow = tab === 'shows' ? shows.find(s => s.id === picked) : undefined;
  const seasonCols: Column<MarketSeason>[] = [
    { key: 'code', header: '季节', width: 'minmax(150px,1fr)', render: s => <ObjectCell name={<><Mono>{s.code}</Mono> {maskSeasonText(s.name)}</>} meta={`${s.startDate} — ${s.endDate}`} /> },
    { key: 'next', header: '下一个里程碑', width: 'minmax(130px,1fr)', hideOnMobile: true, render: s => { const n = [...s.milestones].sort((a, b) => a.date.localeCompare(b.date)).find(x => x.date >= day); if (!n) return <span className="mist-muted">—</span>; const delta = daysBetween(day, n.date); return <span className="mist-col" style={{ gap: 2 }}><span>{maskSeasonText(n.label)}</span><small className={delta !== null && delta <= 7 ? 'mist-tone-warn' : 'mist-muted'}>{delta === null ? n.date.slice(5) : <>{delta === 0 ? uiText('今天') : ui`${delta} 天后`} · {n.date.slice(5)}</>}</small></span>; } },
    { key: 'biz', header: '订单 / 开发', width: '96px', align: 'right', render: s => { const b = seasonBusiness(state, s); return <span className="mist-num">{b.orders.length} / {b.devs.length}</span>; } },
    { key: 'status', header: '状态', width: '84px', render: s => { const st = SEASON_STATUS[s.status] ?? { label: s.status || '未知状态', tone: 'neutral' as const }; return <Pill tone={st.tone}>{uiText(st.label)}</Pill>; } },
  ];
  const trendCols: Column<MarketTrend>[] = [
    { key: 'name', header: '趋势', width: 'minmax(170px,1.3fr)', render: t => <ObjectCell name={maskSeasonText(t.name)} meta={maskSeasonText(t.source)} /> },
    { key: 'type', header: '类别', width: '72px', render: t => <Pill>{uiText(TREND_TYPE[t.type])}</Pill> },
    { key: 'season', header: '季节', width: '64px', render: t => <Mono><span>{seasonName(t.seasonId)}</span></Mono> },
    { key: 'links', header: '档案 / 客户', width: '96px', align: 'right', render: t => <span className="mist-num">{t.productIds.length} / {trendCustomers(state, t, { canReadCustomers }).length}</span> },
  ];
  const showCols: Column<MarketShow>[] = [
    { key: 'name', header: '展会', width: 'minmax(170px,1.3fr)', render: x => <ObjectCell name={maskSeasonText(x.name)} meta={`${maskSeasonText(x.location)}${x.booth ? ' · ' + x.booth : ''}`} /> },
    { key: 'date', header: '日期', width: '104px', render: x => <span className="mist-col" style={{ gap: 2 }}><span className="mist-num">{x.startDate.slice(5)} — {x.endDate.slice(5)}</span><small className="mist-muted">{seasonName(x.seasonId)}</small></span> },
    { key: 'leads', header: '线索 / 转化', width: '96px', align: 'right', render: x => { const ls = showLeads(x); return <span className="mist-num">{ls.length} / {ls.filter(l => l.status === 'Converted').length}</span>; } },
    { key: 'status', header: '状态', width: '84px', render: x => { const st = SHOW_STATUS[x.status] ?? { label: x.status || '未知状态', tone: 'neutral' as const }; return <Pill tone={st.tone}>{uiText(st.label)}</Pill>; } },
  ];
  const detail = tab === 'seasons' ? (selSeason && <SeasonDetail s={selSeason} workspaceId={workspace?.id ?? ''} state={state} day={day} can={can} canReviewReports={canReviewReports} canReadOrders={canReadOrders} canReadCustomers={canReadCustomers} canOpenOrders={canOpenOrders} canOpenQuotations={canOpenQuotations} maskText={maskSeasonText} editHidden={seasonContainsHidden(selSeason)} locked={locked} onEdit={() => openDialog(seasonSpec(selSeason), 'seasons')} onReview={() => { const snap = revLock.capture(); openDialog({ title: selSeason.review ? `更新 ${maskSeasonText(selSeason.name)} 回顾` : `生成 ${maskSeasonText(selSeason.name)} 回顾`, submitLabel: selSeason.review ? '更新回顾' : '生成回顾', description: selSeason.review ? `将替换 ${selSeason.review.at.slice(0, 10)} 的回顾快照。` : undefined, fields: [], initialValues: {}, submit: () => { if (!sessionRef.current.hasPermission('seasons:write') || !sessionRef.current.hasPermission('reports:admin') || !sessionRef.current.hasPermission('orders:read')) throw new Error('当前账号没有生成季节回顾权限'); return runWithLock({ type: 'market.season.review', payload: { id: selSeason.id } }, snap); } }, 'review'); }} onOpen={(view, id, extra) => go(view, id, extra)} onTab={(t, id) => { go('seasons', id, { section: t }); setPicked(id); }} attachments={attachments('season', selSeason, !can)} history={history(selSeason.id)} />)
    : tab === 'trends' ? (selTrend && <TrendDetail t={selTrend} state={state} season={seasonName(selTrend.seasonId)} can={can} canReadCustomers={canReadCustomers} canOpenProducts={canOpenProducts} canOpenCrm={canOpenCrm} maskText={maskSeasonText} editHidden={trendContainsHidden(selTrend)} locked={locked} onEdit={() => openDialog(trendSpec(selTrend), 'seasons')} onOpen={(view, id, extra) => go(view, id, extra)} attachments={attachments('trend', selTrend, !can)} history={history(selTrend.id)} />)
    : (selShow && <ShowDetail x={selShow} workspaceId={workspace?.id ?? ''} leads={showLeads(selShow)} day={day} season={seasonName(selShow.seasonId)} can={can} canCrm={canCrm} canMarketing={canMarketing} canReadCustomers={canReadCustomers} canOpenCrm={canOpenCrm} maskText={maskSeasonText} editHidden={showContainsHidden(selShow)} leadHasHidden={l => showLeadContainsHidden(l)} manageableCustomerIds={workspace?.access?.manageableCustomerIds} locked={locked} onEdit={() => openDialog(showSpec(selShow), 'seasons')} onLead={l => openDialog(leadSpec(selShow, l), 'seasons')} onConvert={l => openDialog(convertSpec(l), 'convert')} onProgress={(l, n) => openDialog(progressSpec(l, n), 'seasons')} onOpen={(view, id, extra) => go(view, id, extra)} attachments={attachments('show', selShow, !can)} history={history(selShow.id)} />);
  // mar49：未被引用的季节、趋势、展会可作废（服务端校验引用；行级范围不可作废公司级字典）。
  const voidTarget = tab === 'seasons' ? selSeason && { kind: 'season' as const, id: selSeason.id, name: selSeason.name } : tab === 'trends' ? selTrend && { kind: 'trend' as const, id: selTrend.id, name: selTrend.name } : selShow && { kind: 'show' as const, id: selShow.id, name: selShow.name };
  const voidBar = can && !isRowScoped && voidTarget ? <div className="mist-row mist-module-actions"><Button variant="quiet" disabled={locked} onClick={() => { const snap = revLock.capture(); openDialog({ title: `作废 ${maskSeasonText(voidTarget.name)}`, submitLabel: '作废此条', submitVariant: 'danger', fields: [{ key: 'reason', label: '作废原因（录入错误等）', type: 'textarea', required: true }], initialValues: { reason: '' }, submit: async v => { if (!sessionRef.current.hasPermission('seasons:write') || Array.isArray(liveWorkRef.current.workspace?.access?.manageableCustomerIds)) throw new Error('当前账号没有季节与趋势作废权限'); await runWithLock({ type: 'market.season.void', payload: { kind: voidTarget.kind, id: voidTarget.id, reason: String(v.reason || '') } }, snap); if (scope.isCurrent() && revLock.isCurrent(snap.scope, snap.epoch)) { setPicked(null); setDrawer(false); go('seasons', undefined, { section: tab }); } } }, 'void'); }}>{uiText('作废此条')}</Button></div> : null;
  const placeholder = <EmptyState icon={tab === 'seasons' ? CalendarRange : tab === 'trends' ? Sparkles : Tent} title={uiText(tab === 'seasons' ? '季节详情' : tab === 'trends' ? '趋势详情' : '展会与线索')} description={uiText(tab === 'seasons' ? '从时间线或列表选择一个季节，查看里程碑与本季业务。' : tab === 'trends' ? '选择一条趋势，查看关联面料与客户。' : '选择一个展会，查看线索并转入 CRM。')} compact />;
  const exportRows = () => tab === 'seasons' ? downloadModuleCsv('季节.csv', ['编码', '名称', '开始', '结束', '状态', '订单', '开发', '数字档案', '订单金额（原币）'], seasonRows.map(s => { const b = seasonBusiness(state, s); return [s.code, maskSeasonText(s.name), s.startDate, s.endDate, (SEASON_STATUS[s.status] ?? { label: s.status || '未知状态' }).label, b.orders.length, b.devs.length, b.products.length, b.amounts.map(([c, v]) => `${c} ${v}`).join(' / ')]; }))
    : tab === 'trends' ? downloadModuleCsv('趋势.csv', ['趋势', '类别', '季节', '来源', '关联档案', '关联客户'], trendRows.map(t => [maskSeasonText(t.name), TREND_TYPE[t.type], seasonName(t.seasonId), maskSeasonText(t.source), t.productIds.map(id => m?.products.find(p => p.id === id)?.sku).join('、'), trendCustomers(state, t, { canReadCustomers }).map(c => c.name).join('、')]))
    : downloadModuleCsv('展会线索.csv', ['展会', '联系人', '公司', '邮箱', '需求', '下次跟进', '预计金额', '币种', '状态'], showRows.flatMap(x => showLeads(x).map(l => [maskSeasonText(x.name), canReadCustomers ? maskSeasonText(l.name) : uiText('已隐藏'), canReadCustomers ? maskSeasonText(l.company) : uiText('已隐藏'), canReadCustomers ? maskSeasonText(l.email) : uiText('已隐藏'), maskSeasonText(l.demand), l.followUpDate, l.estimatedValue, l.currency, (LEAD_STATUS[l.status] ?? { label: l.status || '未知状态' }).label])));
  const summary = selSeason ? (() => {
    const b = seasonBusiness(state, selSeason), next = [...selSeason.milestones].sort((a, b) => a.date.localeCompare(b.date)).find(x => x.date >= day), st = SEASON_STATUS[selSeason.status] ?? { label: selSeason.status || '未知状态', tone: 'neutral' as const };
    return <PreviewSummary openLabel="打开季节详情" onOpen={() => full.open(selSeason.id)} data={{ code: selSeason.code, status: <Pill tone={st.tone}>{uiText(st.label)}</Pill>, title: maskSeasonText(selSeason.name), description: `${selSeason.startDate} — ${selSeason.endDate}`,
      facts: [{ label: '订单', value: ui`${b.orders.length} 单` }, { label: '开发', value: ui`${b.devs.length} 个` }, { label: '里程碑', value: ui`${selSeason.milestones.length} 个` }, { label: '下一个里程碑', value: next ? `${uiText(maskSeasonText(next.label))} · ${next.date.slice(5)}` : uiText('无') }] }} />;
  })() : selTrend ? <PreviewSummary openLabel="打开趋势详情" onOpen={() => full.open(selTrend.id)} data={{ code: seasonName(selTrend.seasonId), status: <Pill>{uiText(TREND_TYPE[selTrend.type])}</Pill>, title: maskSeasonText(selTrend.name), description: maskSeasonText(selTrend.source),
      facts: [{ label: '关联面料档案', value: ui`${selTrend.productIds.length} 个` }, { label: '关联客户', value: ui`${trendCustomers(state, selTrend, { canReadCustomers }).length} 个` }] }} />
    : selShow ? (() => { const ls = showLeads(selShow), st = SHOW_STATUS[selShow.status] ?? { label: selShow.status || '未知状态', tone: 'neutral' as const }; return <PreviewSummary openLabel="打开展会与线索" onOpen={() => full.open(selShow.id)} data={{ code: seasonName(selShow.seasonId), status: <Pill tone={st.tone}>{uiText(st.label)}</Pill>, title: maskSeasonText(selShow.name), description: `${maskSeasonText(selShow.location)}${selShow.booth ? ' · ' + selShow.booth : ''}`,
      facts: [{ label: '日期', value: `${selShow.startDate} — ${selShow.endDate}` }, { label: '费用', value: `${selShow.currency} ${selShow.cost}` }, { label: '线索', value: ui`${ls.length} 条` }, { label: '已转入 CRM', value: ui`${ls.filter(l => l.status === 'Converted').length} 条` }] }} />; })() : null;
  if (full.active && detail) return <ListDetailPage backLabel="季节性与趋势" onBack={full.back} after={<ModuleEditorDialog spec={dialog} onClose={closeDialog} />}>{detail}{voidBar}</ListDetailPage>;
  const createLabel = tab === 'seasons' ? '新建季节' : tab === 'trends' ? '记录趋势' : '新建展会';
  return <MistPage>
    <PageHeader eyebrow={uiText("客户与市场 · 季节与趋势")} title={uiText("季节性与趋势")}
      actions={<><Button icon={Download} disabled={!state} data-ai-guide="seasons.export" data-ai-guide-label={uiText("导出")} onClick={exportRows}>{uiText("导出")}</Button>{can && <Button variant="primary" icon={Plus} disabled={!state || locked} data-ai-guide="seasons.create" data-ai-guide-label={uiText(createLabel)} onClick={() => openDialog(tab === 'seasons' ? seasonSpec() : tab === 'trends' ? trendSpec() : showSpec(), 'seasons')}>{uiText(createLabel)}</Button>}</>} />
    {!can && <div className="mist-section"><Banner variant="status" tone="neutral" title={uiText("只读查看")}>{uiText("你的账号没有季节与趋势写权限。")}</Banner></div>}
    {error && <FailureNotice title={"数据未加载"} detail={error} retry={() => void refresh()} />}
    <Tabs<Tab> value={tab} onChange={switchTab} options={[{ value: 'seasons', label: '季节', count: state ? seasons.length : undefined, guideKey: 'seasons.tab.seasons', guideLabel: uiText('季节') }, { value: 'trends', label: '趋势', count: state ? trends.length : undefined, guideKey: 'seasons.tab.trends', guideLabel: uiText('趋势') }, { value: 'shows', label: '展会与线索', count: state ? shows.length : undefined, guideKey: 'seasons.tab.shows', guideLabel: uiText('展会与线索') }]} />
    {state && tab === 'seasons' && <div className="mist-section"><SeasonTimeline seasons={seasons} day={day} selected={selSeason?.id} onPick={s => pick(s.id)} maskText={maskSeasonText} /></div>}
    {!state && loading && <div className="mist-col" style={{ gap: 12, padding: '16px 0', maxWidth: 680 }} role="status" aria-busy="true" aria-label={uiText('正在加载…')}><Skeleton height={18} width="36%" /><Skeleton height={12} /><Skeleton height={12} width="72%" /></div>}
    {state && <ListDetail drawerOpen={drawer && !!detail} onDrawerClose={() => setDrawer(false)} drawerTitle={selSeason ? `${selSeason.code} · ${maskSeasonText(selSeason.name)}` : maskSeasonText(selTrend?.name) || maskSeasonText(selShow?.name) || ''} preserveDrawerTitle={!!(selSeason || selTrend || selShow)}
      list={<Card>{tab === 'seasons' ? <DataTable ariaLabel={uiText("季节列表")} loading={loading} rows={pagedSeasonRows} rowKey={s => s.id} selectedKey={selSeason?.id} density="comfy" onRowClick={s => pick(s.id)} columns={seasonCols} empty={<EmptyState icon={CalendarRange} title={uiText("还没有季节")} />} footer={paginationFooter} />
        : tab === 'trends' ? <DataTable ariaLabel={uiText("趋势列表")} loading={loading} rows={pagedTrendRows} rowKey={t => t.id} selectedKey={selTrend?.id} density="comfy" onRowClick={t => pick(t.id)} columns={trendCols} empty={<EmptyState icon={Sparkles} title={uiText("还没有趋势记录")} />} footer={paginationFooter} />
        : <DataTable ariaLabel={uiText("展会列表")} loading={loading} rows={pagedShowRows} rowKey={x => x.id} selectedKey={selShow?.id} density="comfy" onRowClick={x => pick(x.id)} columns={showCols} empty={<EmptyState icon={Tent} title={uiText("还没有展会")} />} footer={paginationFooter} />}</Card>}
      detail={detail ? <>{detail}{voidBar}</> : placeholder} summary={summary} />}
    <ModuleEditorDialog spec={dialog} onClose={closeDialog} />
  </MistPage>;
}

function SeasonDetail({ s, workspaceId, state, day, can, canReviewReports, canReadOrders, canReadCustomers, canOpenOrders, canOpenQuotations, maskText, editHidden, locked, onEdit, onReview, onOpen, onTab, attachments, history }: { s: MarketSeason; workspaceId: string; state: MistState | null; day: string; can: boolean; canReviewReports: boolean; canReadOrders: boolean; canReadCustomers: boolean; canOpenOrders: boolean; canOpenQuotations: boolean; maskText: (raw?: string | null) => string; editHidden?: boolean; locked: boolean; onEdit: () => void; onReview: () => void; onOpen: (view: string, id?: string, extra?: Record<string, string | undefined>) => void; onTab: (t: Tab, id: string) => void; attachments: React.ReactNode; history: React.ReactNode }) {
  const b = seasonBusiness(state, s), left = daysBetween(day, s.endDate), toStart = daysBetween(day, s.startDate);
  const ordersPagination = useTablePagination(b.orders.length, `${workspaceId}\0orders\0${s.id}`, 6);
  const pagedOrders = b.orders.slice(ordersPagination.start, ordersPagination.end);
  const quotesPagination = useTablePagination(b.quotations.length, `${workspaceId}\0quotations\0${s.id}`, PAGE_SIZE);
  const pagedQuotations = b.quotations.slice(quotesPagination.start, quotesPagination.end);
  const seasonTiming = toStart !== null && toStart > 0 ? ui`${toStart} 天后开始` : left !== null && left >= 0 ? ui`还剩 ${left} 天` : left !== null ? ui`已结束 ${-left} 天` : null;
  const writeReason = !can ? '没有季节写权限' : editHidden ? '当前账号无权查看该季节包含的保密信息，暂不可编辑' : false;
  const reviewReason = !can ? '没有季节写权限' : !canReviewReports ? '需要报表管理权限' : !canReadOrders ? '需要订单查看权限' : false;
  return <DetailBody data-season-detail={s.id} heading={<div><span className="mist-mono mist-muted">{s.code}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskText(s.name)}</div></div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={(SEASON_STATUS[s.status] ?? { label: s.status || '未知状态', tone: 'neutral' as const }).tone}>{uiText((SEASON_STATUS[s.status] ?? { label: s.status || '未知状态', tone: 'neutral' as const }).label)}</Pill>{seasonTiming && <Pill>{seasonTiming}</Pill>}</div>
    {s.status === 'Active' && left !== null && left < 0 && <Banner tone="warn" title={uiText("季节已过结束日")}>{uiText("状态仍为进行中；确认收尾后改为已结束，并生成季末回顾。")}</Banner>}
    <ActionBar busy={locked} actions={[{ label: '编辑季节', icon: Pencil, onClick: onEdit, reason: writeReason }, { label: s.review ? '更新回顾' : '生成回顾', icon: RefreshCw, onClick: onReview, reason: reviewReason, primary: s.status === 'Closed' && !s.review }]} />
    <Facts items={[{ label: '期间', value: `${s.startDate} — ${s.endDate}` }, { label: '订单（进行中 + 已完成）', value: <span className="mist-num">{b.orders.length}{uiText(" 单")}</span> },
      { label: '订单金额（原币）', value: <span className="mist-num">{b.amounts.length ? b.amounts.map(([c, v]) => `${c} ${v.toLocaleString('en-US', { minimumFractionDigits: 2 })}`).join(' · ') : '—'}</span> },
      { label: '开发 / 数字档案', value: <span className="mist-num">{b.devs.length} / {b.products.length}</span> }, { label: '未关闭报价', value: <span className="mist-num">{b.quotations.length}</span> }, { label: '趋势 / 展会', value: <span className="mist-num">{b.trends.length} / {b.shows.length}</span> }]} />
    {s.note && <p className="mist-sub">{maskText(s.note)}</p>}
    <DetailBlock title={uiText("里程碑")}>{s.milestones.length ? <Checklist items={[...s.milestones].sort((a, c) => a.date.localeCompare(c.date)).map(x => { const delta = daysBetween(day, x.date); return { label: maskText(x.label), done: x.date < day, note: x.date < day || delta === null ? x.date : `${x.date} · ${delta === 0 ? uiText('今天') : ui`${delta} 天后`}` }; })} /> : <span className="mist-muted">{uiText("未设里程碑。")}</span>}</DetailBlock>
    {!!(b.orders.length || b.quotations.length) && <DetailBlock title={uiText("本季业务")}>
      <div className="mist-col" style={{ gap: 12 }} data-season-business>
        {!!b.orders.length && <div className="mist-col" style={{ gap: 0 }} data-season-orders>
          <span className="mist-note" style={{ paddingBottom: 4 }}>{uiText("订单")} · {b.orders.length}</span>
          {pagedOrders.map(o => <div key={o.id} className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0' }}><Pill tone="accent">{uiText("订单")}</Pill><Mono preserve>{o.code}</Mono><span style={{ flex: '1 1 8em', minWidth: 0 }} className="mist-muted">{o.customer ? (canReadCustomers ? o.customer : uiText('已隐藏')) : ''} · {uiText(o.state)}</span>{canOpenOrders && <Button variant="quiet" onClick={() => onOpen('orders/detail', o.id)}>{uiText("打开")}</Button>}</div>)}
          {ordersPagination.pages > 1 && <div className="mist-row" style={{ paddingTop: 8 }}><Pagination page={ordersPagination.page} pages={ordersPagination.pages} onChange={ordersPagination.setPage} /></div>}
        </div>}
        {!!b.quotations.length && <div className="mist-col" style={{ gap: 0 }} data-season-quotations>
          <span className="mist-note" style={{ paddingBottom: 4 }}>{uiText("报价")} · {b.quotations.length}</span>
          {pagedQuotations.map(q => <div key={q.id} className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0' }}><Pill>{uiText("报价")}</Pill><Mono preserve>{q.code}</Mono><span style={{ flex: '1 1 8em', minWidth: 0 }} className="mist-muted mist-num">{q.currency} {q.total}</span>{canOpenQuotations && <Button variant="quiet" onClick={() => onOpen('quotations', q.id)}>{uiText("打开")}</Button>}</div>)}
          {quotesPagination.pages > 1 && <div className="mist-row" style={{ paddingTop: 8 }}><Pagination page={quotesPagination.page} pages={quotesPagination.pages} onChange={quotesPagination.setPage} /></div>}
        </div>}
      </div>
    </DetailBlock>}
    {!!(b.trends.length || b.shows.length) && <DetailBlock title={uiText("趋势与展会")}><div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>
      {b.trends.map(t => <Button key={t.id} variant="quiet" icon={Sparkles} onClick={() => onTab('trends', t.id)}>{maskText(t.name)}</Button>)}
      {b.shows.map(x => <Button key={x.id} variant="quiet" icon={Tent} onClick={() => onTab('shows', x.id)}>{maskText(x.name)}</Button>)}
    </div></DetailBlock>}
    <DetailBlock title={uiText("季末回顾")}>{s.review ? <><Facts cols={3} items={[{ label: '订单', value: s.review.orderCount }, { label: '开发', value: s.review.developmentCount }, { label: '数字档案', value: s.review.productCount }]} /><span className="mist-note">{uiText("金额（原币，分别合计）：")}{s.review.amounts.map(x => `${x.currency} ${x.amount}`).join(' · ') || uiText('无')}{uiText("；快照生成于 ")}{(() => { const dt = new Date(s.review.at); return Number.isFinite(dt.getTime()) ? dt.toLocaleString(interfaceLocale(), { timeZone: 'Asia/Shanghai', hour12: false }) : '—'; })()}{uiText("，之后的变化需点“更新回顾”。")}</span></> : <span className="mist-muted">{uiText("尚未生成。回顾会保存生成时刻的订单、开发、档案数量与原币金额快照。")}</span>}</DetailBlock>
    <DetailBlock title={uiText("附件")}>{attachments}</DetailBlock>
    <DetailBlock title={uiText("处理记录")}>{history}</DetailBlock>
  </DetailBody>;
}

function TrendDetail({ t, state, season, can, canReadCustomers, canOpenProducts, canOpenCrm, maskText, editHidden, locked, onEdit, onOpen, attachments, history }: { t: MarketTrend; state: MistState | null; season: string; can: boolean; canReadCustomers: boolean; canOpenProducts: boolean; canOpenCrm: boolean; maskText: (raw?: string | null) => string; editHidden?: boolean; locked: boolean; onEdit: () => void; onOpen: (view: string, id?: string, extra?: Record<string, string | undefined>) => void; attachments: React.ReactNode; history: React.ReactNode }) {
  const products = t.productIds.map(id => state?.market.products.find(p => p.id === id)).filter(Boolean) as NonNullable<MistState['market']['products'][number]>[];
  const customers = trendCustomers(state, t, { canReadCustomers });
  return <DetailBody data-trend-detail={t.id} heading={<div><span className="mist-muted">{uiText(TREND_TYPE[t.type])} · {season}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskText(t.name)}</div></div>}>
    <ActionBar busy={locked} actions={[{ label: '编辑趋势', icon: Pencil, onClick: onEdit, reason: !can ? '没有季节写权限' : editHidden ? '当前账号无权查看该趋势包含的保密信息，暂不可编辑' : false }]} />
    <Facts items={[{ label: '来源依据', value: maskText(t.source) }, { label: '季节', value: season }]} />
    {t.note && <p className="mist-sub">{maskText(t.note)}</p>}
    <DetailBlock title={ui`关联面料档案 · ${products.length}`}>{products.length ? <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>{products.map(p => canOpenProducts ? <Button key={p.id} variant="quiet" onClick={() => onOpen('products', p.id)}><Mono preserve>{p.sku}</Mono> {maskText(p.name)}</Button> : <Pill key={p.id} tone="neutral"><Mono preserve>{p.sku}</Mono> {maskText(p.name)}</Pill>)}</div> : <span className="mist-muted">{uiText("未关联面料档案。")}</span>}</DetailBlock>
    <DetailBlock title={ui`关联客户 · ${customers.length}`}>{customers.length ? <div className="mist-col" style={{ gap: 0 }} data-trend-customers>{customers.map(c => <div key={c.id} className="mist-row mist-quote-line" style={{ gap: 8, padding: '8px 0' }}><span style={{ flex: 1, minWidth: 0 }}>{c.name}<small className="mist-cell-sub">{uiText("报价 ")}{c.codes.join('、')}</small></span>{canReadCustomers && canOpenCrm && <Button variant="quiet" onClick={() => onOpen('crm', c.id, { customerId: c.id })}>{uiText("客户业务")}</Button>}</div>)}</div> : <span className="mist-muted">{uiText("还没有客户的报价引用这些面料。")}</span>}</DetailBlock>
    <DetailBlock title={uiText("附件")}>{attachments}</DetailBlock>
    <DetailBlock title={uiText("处理记录")}>{history}</DetailBlock>
  </DetailBody>;
}

function ShowDetail({ x, workspaceId, leads, day, season, can, canCrm, canMarketing, canReadCustomers, canOpenCrm, maskText, editHidden, leadHasHidden, manageableCustomerIds, locked, onEdit, onLead, onConvert, onProgress, onOpen, attachments, history }: { x: MarketShow; workspaceId: string; leads: MarketLead[]; day: string; season: string; can: boolean; canCrm: boolean; canMarketing: boolean; canReadCustomers: boolean; canOpenCrm: boolean; maskText: (raw?: string | null) => string; editHidden?: boolean; leadHasHidden?: (l: MarketLead) => boolean; manageableCustomerIds?: string[]; locked: boolean; onEdit: () => void; onLead: (l?: MarketLead) => void; onConvert: (l: MarketLead) => void; onProgress: (l: MarketLead, n: 'Following' | 'Lost') => void; onOpen: (view: string, id?: string, extra?: Record<string, string | undefined>) => void; attachments: React.ReactNode; history: React.ReactNode }) {
  const converted = leads.filter(l => l.status === 'Converted').length, overdue = leads.filter(l => l.status !== 'Converted' && l.status !== 'Lost' && l.followUpDate && l.followUpDate < day).length;
  const writeReason = !can ? '没有季节写权限' : false, editShowReason = !can ? '没有季节写权限' : editHidden ? '当前账号无权查看该展会包含的保密信息，暂不可编辑' : false, convertReason = !canCrm ? '没有客户关系写权限' : !canMarketing ? '需要营销写权限' : !canReadCustomers ? '需要业务伙伴查看权限才能将线索转入 CRM' : false;
  const order: Record<MarketLead['status'], number> = { New: 0, Following: 1, Contacted: 1, Qualified: 1, Converted: 2, Lost: 3 };
  const sortedLeads = [...leads].sort((a, b) => order[a.status] - order[b.status] || (a.followUpDate || '9').localeCompare(b.followUpDate || '9'));
  const leadsPagination = useTablePagination(sortedLeads.length, `${workspaceId}\0leads\0${x.id}`, PAGE_SIZE);
  const pagedLeads = sortedLeads.slice(leadsPagination.start, leadsPagination.end);
  return <DetailBody data-show-detail={x.id} heading={<div><span className="mist-muted">{maskText(x.location)}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskText(x.name)}</div></div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={(SHOW_STATUS[x.status] ?? { label: x.status || '未知状态', tone: 'neutral' as const }).tone}>{uiText((SHOW_STATUS[x.status] ?? { label: x.status || '未知状态', tone: 'neutral' as const }).label)}</Pill><Pill>{season}</Pill>{overdue > 0 && <Pill tone="warn">{overdue}{uiText(" 条线索跟进逾期")}</Pill>}</div>
    <ActionBar busy={locked} actions={[{ label: '录入线索', icon: UserPlus, onClick: () => onLead(), reason: writeReason, primary: x.status !== 'Planned', guideKey: 'seasons.add-lead' }, { label: '编辑展会', icon: Pencil, onClick: onEdit, reason: editShowReason }]} />
    <Facts items={[{ label: '日期', value: `${x.startDate} — ${x.endDate}` }, { label: '展位', value: x.booth || '—' }, { label: '参与人', value: x.attendees || '—' }, { label: '费用', value: <span className="mist-num">{x.currency} {x.cost}</span> }, { label: '线索 / 已转 CRM', value: <span className="mist-num">{leads.length} / {converted}</span> }, { label: '转化率', value: leads.length ? `${Math.round(converted / leads.length * 100)}%` : '—' }]} />
    {x.note && <p className="mist-sub">{maskText(x.note)}</p>}
    <DetailBlock title={ui`展会线索 · ${leads.length}`}>
      {leads.length ? <div className="mist-col" style={{ gap: 0 }} role="list" aria-label={uiText("展会线索")} data-show-leads>{pagedLeads.map(l => { const late = l.status !== 'Converted' && l.status !== 'Lost' && l.followUpDate && l.followUpDate < day; const overdueDays = late ? daysBetween(l.followUpDate, day) : null; const open = l.status !== 'Converted' && l.status !== 'Lost'; const customerOutOfScope = Boolean(manageableCustomerIds && l.customerId && !manageableCustomerIds.includes(l.customerId)); const leadWriteOutOfScope = customerOutOfScope && !l.ownerId; const hiddenLead = Boolean(leadHasHidden?.(l)); const leadConvertReason = convertReason || (hiddenLead ? '当前账号无权查看该线索包含的保密信息，暂不可转入 CRM' : customerOutOfScope ? '线索关联客户不在当前可维护范围内' : false); const leadEditBlockedReason = !canReadCustomers ? '需要业务伙伴查看权限才能编辑线索' : hiddenLead ? '当前账号无权查看该线索包含的保密信息，暂不可编辑' : leadWriteOutOfScope ? '线索关联客户不在当前可维护范围内' : undefined; const leadScopeTitle = leadWriteOutOfScope ? uiText('线索关联客户不在当前可维护范围内') : undefined; return <div key={l.id} role="listitem" className="mist-col mist-quote-line" style={{ gap: 4, padding: '10px 0' }}>
        <div className="mist-row" style={{ gap: 8 }}><strong>{canReadCustomers ? maskText(l.name) : uiText('已隐藏')}</strong><span className="mist-muted">{canReadCustomers ? maskText(l.company) : uiText('已隐藏')}</span><span className="mist-spacer" /><Pill tone={(LEAD_STATUS[l.status] ?? { label: l.status || '未知状态', tone: 'neutral' as const }).tone}>{uiText((LEAD_STATUS[l.status] ?? { label: l.status || '未知状态', tone: 'neutral' as const }).label)}</Pill></div>
        <small className="mist-muted">{maskText(l.demand)}{uiText(" · 预计 ")}<span className="mist-num">{l.currency} {l.estimatedValue}</span>{canReadCustomers && l.email ? ' · ' + maskText(l.email) : ''}</small>
        {open && <small className={late ? 'mist-tone-warn' : 'mist-muted'}>{l.followUpDate ? <>{ui`下次跟进 ${l.followUpDate}`}{overdueDays !== null && overdueDays > 0 ? ui`（逾期 ${overdueDays} 天）` : ''}</> : uiText('未计划跟进')}</small>}
        <div className="mist-row" style={{ gap: 4, flexWrap: 'wrap' }}>
          {open && <Button variant="secondary" icon={UserCheck} disabled={locked || !!leadConvertReason} title={uiText(leadConvertReason || undefined)} data-ai-guide="seasons.convert-lead" data-ai-guide-label={uiText("转入 CRM")} onClick={() => onConvert(l)}>{uiText("转入 CRM")}</Button>}
          {open && can && <Button variant="quiet" icon={Flag} disabled={locked || leadWriteOutOfScope} title={leadScopeTitle} onClick={() => onProgress(l, 'Following')}>{uiText("记录跟进")}</Button>}
          {open && can && <Button variant="quiet" icon={UserX} disabled={locked || leadWriteOutOfScope} title={leadScopeTitle} onClick={() => onProgress(l, 'Lost')}>{uiText("已流失")}</Button>}
          {open && can && <Button variant="quiet" disabled={locked || !!leadEditBlockedReason} title={leadEditBlockedReason ? uiText(leadEditBlockedReason) : undefined} onClick={() => onLead(l)}>{uiText("编辑")}</Button>}
          {l.status === 'Lost' && can && <Button variant="quiet" icon={Flag} disabled={locked || leadWriteOutOfScope} title={leadScopeTitle} onClick={() => onProgress(l, 'Following')}>{uiText("恢复跟进")}</Button>}
          {l.status === 'Converted' && canOpenCrm && <Button variant="quiet" onClick={() => onOpen('crm', l.customerId, { customerId: l.customerId })}>{uiText("客户业务")}{uiText(l.opportunityId ? ' · 商机' : '')}</Button>}
        </div>
        {l.note && <small className="mist-note" style={{ whiteSpace: 'pre-line' }}>{maskText(l.note)}</small>}
        {!!l.followUps?.length && <div className="mist-col" style={{ gap: 2 }} data-lead-followups>{l.followUps.map((f, i) => <small key={i} className="mist-note">{f.actor} · {businessWhen(f.at)} · {uiText(LEAD_STATUS[f.status as MarketLead['status']]?.label || f.status)}{f.note ? ' · ' + maskText(f.note) : ''}</small>)}</div>}
      </div>; })}</div> : <span className="mist-muted">{uiText("还没有线索。")}</span>}
      {leadsPagination.pages > 1 && <div className="mist-row" style={{ paddingTop: 8 }}><Pagination page={leadsPagination.page} pages={leadsPagination.pages} onChange={leadsPagination.setPage} /></div>}
      {!canCrm && <span className="mist-note">{uiText("转入 CRM 需要客户关系写权限。")}</span>}
      {canCrm && !canMarketing && <span className="mist-note">{uiText("需要营销写权限")}</span>}
    </DetailBlock>
    <DetailBlock title={uiText("附件")}>{attachments}</DetailBlock>
    <DetailBlock title={uiText("处理记录")}>{history}</DetailBlock>
  </DetailBody>;
}
