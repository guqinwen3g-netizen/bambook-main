import { addToMapRounded } from '../../../../../server/src/shared/numericMap';
import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { businessNow, safeBusinessDate } from '../../runtime/businessClock';
/** 全景看板 · 团队：业务主管看下属名下在手的事，并对具体订单 / 客户 / 开发案 / 发票督办。 */
import React from 'react';
import { AlertTriangle, Archive, BellRing, ChevronLeft, ChevronRight, ClipboardList, Copy, Download, Package, Receipt, Ship, Users, Wallet } from 'lucide-react';
import { Banner, Button, Card, CardHeader, DataTable, Drawer, EmptyState, Pill, Segmented, StatCard, StatGrid, TextLink, useToast, type Column, type Tone } from '../../../../../components/mist';
import type { MistCommand, MistState, MistTarget } from '../../../../../server/src/shared/mistWorkspace';
import { MIST_BUSINESS_GROUP_LABEL, type MistBusinessGroup } from '../../../../../server/src/shared/mistAccounts';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { useOptionalMistSession } from '../../runtime/auth';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useMistWorkspace } from '../../runtime/workspace';
import { canOpenCompanyAdmin, canOpenMistView } from '../../routeAccess';
import { View } from '../../../../../types';
import { addBusinessDays, myTeamReport, teamOverview, teamWeeklyReport, teamWeeklyText, formatTeamShipmentQuantities, weekStartOf, type TeamAttention, type TeamMoney, type TeamRow, type TeamWeekRow } from '../../../../../server/src/shared/mistTeam';
import { platformBusinessDate } from '../../../../../server/src/shared/mistPlatform';
import type { MistMemberOption } from '../../runtime/members';
import { ModuleEditorDialog, downloadModuleCsv, type ModuleEditorSpec, type ModuleValues } from './ModuleWorkbench';
import { DetailBlock, businessWhen } from './pageKit';
import { isRevisionConflictError } from './useRevisionLock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const money = (n: number) => Number.isFinite(n) ? n.toLocaleString(interfaceLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
const sums = (rows: Array<{ currency: string; amount: number }>) => rows.map(r => `${r.currency} ${money(r.amount)}`).join(' / ');
const ATTENTION: Record<TeamAttention, { tone: Tone; label: string }> = { bad: { tone: 'bad', label: '需介入' }, warn: { tone: 'warn', label: '需关注' }, ok: { tone: 'ok', label: '正常' } };
const ORDER_STATUS = { overdue: { tone: 'bad', label: '已过交期' }, soon: { tone: 'warn', label: '7 天内到期' }, ontrack: { tone: 'ok', label: '正常' }, nodue: { tone: 'neutral', label: '未填交期' } } as const;
const TEAM_PREVIEW_LIMIT = 20;
const addDays = (d: string, n: number) => {
  const base = Date.parse(d + 'T00:00:00Z');
  if (!Number.isFinite(base) || !Number.isFinite(n)) return '';
  const next = new Date(base + n * 86400000);
  return Number.isFinite(next.getTime()) ? next.toISOString().slice(0, 10) : '';
};
type Group = MistBusinessGroup | 'all';
type Nudge = { target: MistTarget; label: string; title: string };
type RunCommand = (c: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown>;
type RevisionToken = { scope: string; epoch: number; expectedRevision: number | undefined };
const validRevision = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

const NUDGE_TITLE_MAX = 60;
export function clampNudgeTitle(text: string): string {
  const normalized = text.trim().replace(/\s+/g, ' ');
  return normalized.length <= NUDGE_TITLE_MAX ? normalized : normalized.slice(0, NUDGE_TITLE_MAX).trimEnd();
}

export function nudgeSpec(row: TeamRow, n: Nudge, today: string, run: (c: MistCommand) => Promise<unknown>): ModuleEditorSpec {
  return {
    title: ui`督办 ${row.name}`, submitLabel: '发出督办',
    description: ui`对象：${n.label}。同一对象未完成前不能重复督办。`,
    fields: [
      { key: 'title', label: '督办事项', required: true, hint: '写清要对方做什么，2–60 字', maxLength: NUDGE_TITLE_MAX, validate: val => { const s = String(val ?? '').trim().replace(/\s+/g, ' '); return s.length < 2 || s.length > NUDGE_TITLE_MAX ? '督办事项请写 2–60 个字' : undefined; } },
      { key: 'due', label: '完成期限', type: 'date', required: true },
      { key: 'note', label: '说明', type: 'textarea', required: false, maxLength: 200, validate: val => String(val ?? '').trim().length > 200 ? '说明不超过 200 字' : undefined },
    ],
    initialValues: { title: clampNudgeTitle(n.title), due: addDays(today, 2), note: '' },
    submit: async (v: ModuleValues) => {
      const due = String(v.due ?? '').trim();
      if (!isCalendarDay(due)) throw new Error('完成期限日期无效');
      return run({ type: 'team.nudge', payload: { assigneeId: row.id, title: String(v.title ?? ''), due, note: String(v.note ?? ''), target: n.target } } as MistCommand);
    },
  };
}

export function TeamBoard({ state, members, viewer, can, busy, run, go, initialMode = 'now', initialWeek }: {
  state: MistState; members: MistMemberOption[]; viewer: { id: string; owner: boolean }; can: boolean; busy: boolean;
  /** 从“我的工作”周报提醒进入时直接打开周报并定位到上周。 */
  initialMode?: 'now' | 'week'; initialWeek?: string;
  run: RunCommand; go: (view: string, id?: string, extra?: Record<string, unknown>) => void;
}) {
  useInterfaceLanguage();
  const isEn = interfaceLocale() === 'en-US';
  const session = useOptionalMistSession();
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const canReadCrm = !session || session.hasPermission('crm:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskText = (raw?: string) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenNames) : '');
  const displayCustomer = (raw?: string) => (canReadCustomers ? (raw || '') : (raw ? uiText('已隐藏') : ''));
  const { workspace, getLiveRevision } = useMistWorkspace();
  const today = platformBusinessDate(businessNow());
  const group: Group = 'all', [mode, setMode] = React.useState<'now' | 'week'>(initialMode), [open, setOpen] = React.useState<string | null>(null), [dialog, setDialog] = React.useState<ModuleEditorSpec | null>(null);
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
  React.useEffect(() => { setExpanded({}); }, [open]);
  const isExpanded = (key: string) => !!expanded[key];
  const toggleExpanded = (key: string) => setExpanded(prev => ({ ...prev, [key]: !prev[key] }));
  const sliceList = <T,>(key: string, items: T[]) => isExpanded(key) ? items : items.slice(0, TEAM_PREVIEW_LIMIT);
  const renderOverflow = (key: string, totalCount: number, prefix?: string) => totalCount > TEAM_PREVIEW_LIMIT ? (
    <div className="mist-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
      {!isExpanded(key) ? <span className="mist-note">{prefix ? <>{uiText(prefix)}{' · '}</> : null}{ui`另有 ${totalCount - TEAM_PREVIEW_LIMIT} 条。`}</span> : <span />}
      <Button size="sm" variant="quiet" onClick={() => toggleExpanded(key)}>{uiText(isExpanded(key) ? '收起' : '显示全部')}</Button>
    </div>
  ) : null;
  const userKey = `${session?.sessionKey || session?.user?.id || ''}:${viewer.id}`;
  const scopeKey = `${userKey}\0${workspace?.id ?? ''}`;
  const wsId = workspace?.id ?? '';
  const renderedRevision = validRevision(workspace?.revision);
  const scopeRef = React.useRef(scopeKey);
  const latestScopeRef = React.useRef(scopeKey);
  const latestRenderedRef = React.useRef<number | undefined>(renderedRevision);
  latestScopeRef.current = scopeKey;
  latestRenderedRef.current = renderedRevision;
  const prevScopePartsRef = React.useRef({ userKey, wsId });
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const initialModeRef = React.useRef(initialMode);
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  React.useLayoutEffect(() => {
    initialModeRef.current = initialMode;
  }, [initialMode]);
  React.useLayoutEffect(() => {
    if (scopeRef.current !== scopeKey) {
      const prev = prevScopePartsRef.current;
      const isColdHydrate = prev.wsId === '' && wsId !== '' && prev.userKey === userKey;
      prevScopePartsRef.current = { userKey, wsId };
      scopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = renderedRevision;
      setDialog(null);
      if (!isColdHydrate) {
        setOpen(null);
        setExpanded({});
        setMode(initialModeRef.current);
      }
      return;
    }
    renderedRevisionRef.current = renderedRevision;
    if (ackRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision, userKey, wsId]);
  const captureRevision = (): RevisionToken => {
    if (scopeRef.current !== latestScopeRef.current) {
      return {
        scope: latestScopeRef.current,
        epoch: scopeEpochRef.current + 1,
        expectedRevision: validRevision(getLiveRevision?.()) ?? latestRenderedRef.current,
      };
    }
    const liveGetter = validRevision(getLiveRevision?.());
    const liveProp = renderedRevisionRef.current !== undefined && latestRenderedRef.current !== undefined
      ? Math.max(renderedRevisionRef.current, latestRenderedRef.current)
      : (latestRenderedRef.current ?? renderedRevisionRef.current);
    const live = liveProp !== undefined && liveGetter !== undefined
      ? Math.max(liveProp, liveGetter)
      : (liveGetter ?? liveProp);
    const ack = ackRevisionRef.current;
    const consumed = consumedRevisionRef.current;
    let expectedRevision: number | undefined;
    if (ack !== undefined && (consumed === undefined || ack > consumed)) {
      expectedRevision = live !== undefined && live > ack ? live : ack;
    } else if (consumed !== undefined) {
      expectedRevision = live !== undefined && live > consumed ? live : undefined;
    } else {
      expectedRevision = live;
    }
    return { scope: scopeRef.current, epoch: scopeEpochRef.current, expectedRevision };
  };
  const isTokenCurrent = (token: RevisionToken) =>
    mountedRef.current && scopeRef.current === token.scope && latestScopeRef.current === token.scope && scopeEpochRef.current === token.epoch;
  const runWithLock = async (executor: RunCommand, command: MistCommand, token: RevisionToken) => {
    const consumed = scopeRef.current === latestScopeRef.current ? consumedRevisionRef.current : undefined;
    const effectiveRevision =
      token.expectedRevision !== undefined && (consumed === undefined || token.expectedRevision > consumed)
        ? token.expectedRevision
        : undefined;
    let receipt: unknown;
    try {
      receipt = effectiveRevision !== undefined
        ? await executor(command, { expectedRevision: effectiveRevision })
        : await executor(command);
    } catch (err) {
      if (isTokenCurrent(token) && scopeRef.current === latestScopeRef.current && isRevisionConflictError(err)) {
        consumedRevisionRef.current = undefined;
        const liveGetter = validRevision(getLiveRevision?.());
        const liveProp = renderedRevisionRef.current !== undefined && latestRenderedRef.current !== undefined
          ? Math.max(renderedRevisionRef.current, latestRenderedRef.current)
          : (latestRenderedRef.current ?? renderedRevisionRef.current);
        const liveNow = liveProp !== undefined && liveGetter !== undefined ? Math.max(liveProp, liveGetter) : (liveGetter ?? liveProp);
        if (liveNow !== undefined) renderedRevisionRef.current = liveNow;
        token.expectedRevision = captureRevision().expectedRevision;
      }
      throw err;
    }
    if (isTokenCurrent(token)) {
      const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
      const currentConsumed = consumedRevisionRef.current;
      if (nextRev !== undefined) {
        if (currentConsumed === undefined || nextRev > currentConsumed) {
          if (currentConsumed !== undefined) consumedRevisionRef.current = undefined;
          const live = renderedRevisionRef.current;
          const effective = Math.max(nextRev, ackRevisionRef.current ?? 0, live ?? 0);
          ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
        }
      } else if (effectiveRevision !== undefined) {
        consumedRevisionRef.current = currentConsumed === undefined
          ? effectiveRevision
          : Math.max(currentConsumed, effectiveRevision);
        if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= consumedRevisionRef.current) {
          ackRevisionRef.current = undefined;
        }
      }
    }
    return receipt;
  };
  const rows = teamOverview(state, members, viewer, today, group);
  const row = rows.find(r => r.id === open);
  const total = (f: (r: TeamRow) => number) => rows.reduce((n, r) => n + f(r), 0);
  const ar = new Map<string, number>(); for (const r of rows) for (const x of r.overdueReceivable) addToMapRounded(ar, x.currency, x.amount, 2);
  const mainAr = [...ar].sort((a, b) => b[1] - a[1])[0];
  const nudgeable = (r: TeamRow) => can && !r.former && !r.self;
  const [dialogTargetRowId, setDialogTargetRowId] = React.useState<string | null>(null);
  const canNudgeRowRef = React.useRef<(rowId: string) => boolean>(() => false);
  canNudgeRowRef.current = (rowId: string) => can && rows.some(item => item.id === rowId && !item.former && !item.self);
  React.useEffect(() => {
    if (!dialog || busy) return;
    if (!dialogTargetRowId || !canNudgeRowRef.current(dialogTargetRowId)) {
      setDialog(null);
      setDialogTargetRowId(null);
    }
  }, [dialog, dialogTargetRowId, busy, can, rows]);
  const nudge = (r: TeamRow, n: Nudge) => {
    if (!canNudgeRowRef.current(r.id)) return;
    const token = captureRevision();
    setDialogTargetRowId(r.id);
    setDialog(nudgeSpec(r, n, today, command => {
      if (!canNudgeRowRef.current(r.id)) return Promise.reject(new Error('当前无权发起督办'));
      if (!isTokenCurrent(token)) return Promise.reject(new Error('工作区已切换，请重新打开后核对'));
      return runWithLock(run, command, token);
    }));
  };
  const nudgeOpen = (r: TeamRow, target: MistTarget) => r.nudges.some(x => x.target?.view === target.view && x.target?.id === target.id);
  const nudgeButton = (r: TeamRow, n: Nudge) => nudgeable(r) ? (nudgeOpen(r, n.target) ? <span className="mist-muted">{uiText("督办中")}</span> : <Button size="sm" icon={BellRing} disabled={busy} aria-label={ui`督办 ${n.label}`} onClick={() => nudge(r, n)}>{uiText("督办")}</Button>) : null;
  const hiddenSections = React.useMemo(() => new Set((workspace?.access?.hidden ?? []).map(sec => sec.key)), [workspace?.access?.hidden]);
  const canOpenAdmin = !session?.canAccessView || canOpenCompanyAdmin(session.canAccessView);
  const canOpenView = (target: string | { view: string; id?: string; section?: string }) =>
    !session?.canAccessView || canOpenMistView(target, {
      canAccessView: session.canAccessView,
      platformOperator: session.user?.platformRole === 'platform_admin',
      hasPermission: session.hasPermission,
      hiddenSections,
    }, false);
  const canOpenOrders = canOpenView(View.Orders);
  const canOpenInvoices = canOpenView(View.Invoices);
  const canOpenDev = canOpenView(View.Development);
  const canOpenCrm = canOpenView(View.CRM);
  const goTo = (t: MistTarget) => { const { view, id, ...extra } = t; go(view, id, extra); };
  const lines = members.find(m => m.id === viewer.id)?.groups ?? [], scopeNote = viewer.owner || !lines.length ? uiText('全部成员') : ui`全部成员（你管理${lines.map(g => uiText(MIST_BUSINESS_GROUP_LABEL[g])).join(interfaceLocale() === 'en-US' ? ', ' : '、')}业务线）`;
  const columns: Column<TeamRow>[] = [
    { key: 'name', header: '成员', width: 'minmax(132px,1.2fr)', render: r => <div className="mist-col" style={{ gap: 2 }}><b>{r.name}{uiText(r.self ? '（本人）' : '')}</b><small className="mist-muted">{r.former ? uiText('已不在本公司') : r.groups.length ? ui`管理 ${r.groups.map(g => uiText(MIST_BUSINESS_GROUP_LABEL[g])).join(' · ')}` : ''}</small></div> },
    { key: 'attention', header: '状态', width: 'minmax(148px,1.5fr)', render: r => <div className="mist-col" style={{ gap: 2 }}><Pill tone={ATTENTION[r.attention].tone}>{uiText(ATTENTION[r.attention].label)}</Pill>{r.reasons[0] && <small className="mist-muted">{uiText(r.reasons[0])}{r.reasons.length > 1 ? ui` 等 ${r.reasons.length} 项` : ''}</small>}</div> },
    { key: 'customers', header: '客户', width: '60px', align: 'right', render: r => r.customers },
    { key: 'orders', header: '在手订单', width: 'minmax(112px,1fr)', render: r => <div className="mist-col" style={{ gap: 2 }}><span>{r.orders.length}{uiText(" 单")}</span><small className="mist-muted">{[r.orders.filter(o => o.status === 'overdue').length && ui`逾期 ${r.orders.filter(o => o.status === 'overdue').length}`, r.orders.filter(o => o.status === 'soon').length && ui`临近 ${r.orders.filter(o => o.status === 'soon').length}`].filter(Boolean).join(' · ') || sums(r.openAmount) || '—'}</small></div> },
    { key: 'dev', header: '开发 / 寻样', width: '92px', align: 'right', render: r => `${r.devs.length} / ${r.fabrics.length}` },
    ...(canReadCustomers && canReadCrm ? [{ key: 'opp', header: '商机', width: '60px', align: 'right' as const, render: (r: TeamRow) => r.opportunities.length }] : []),
    { key: 'tasks', header: '待办', width: '92px', render: r => <span>{r.tasks.length}{r.tasks.some(t => t.overdue) ? <b>{ui`（逾期 ${r.tasks.filter(t => t.overdue).length}）`}</b> : null}</span> },
    { key: 'ar', header: '逾期应收', width: 'minmax(112px,1fr)', align: 'right', render: r => r.overdueReceivable.length ? sums(r.overdueReceivable) : '—' },
    { key: 'nudges', header: '督办中', width: '68px', align: 'right', render: r => r.nudges.length || '—' },
  ];
  return <>
    <div className="mist-section mist-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <span className="mist-note">{uiText("范围：")}{scopeNote}</span>
      <span className="mist-row"><Segmented<'now' | 'week'> ariaLabel={uiText("团队视图")} value={mode} onChange={setMode} options={[{ value: 'now', label: '在手' }, { value: 'week', label: '周报' }]} />
</span>
    </div>
    {mode === 'week' ? <TeamWeekly state={state} members={members} viewer={viewer} group={group} today={today} initialWeek={initialWeek} canArchive={can} busy={busy} run={run} /> : <>
    <StatGrid>
      <StatCard icon={Users} label={uiText("需介入 / 需关注")} value={`${rows.filter(r => r.attention === 'bad').length} / ${rows.filter(r => r.attention === 'warn').length}`} unit={uiText("人")} foot={ui`共 ${rows.length} 人`} />
      <StatCard icon={Package} label={uiText("过交期订单")} value={total(r => r.orders.filter(o => o.status === 'overdue').length)} unit={uiText("单")} foot={ui`7 天内到期 ${total(r => r.orders.filter(o => o.status === 'soon').length)} 单`} />
      <StatCard icon={ClipboardList} label={uiText("逾期待办")} value={total(r => r.tasks.filter(t => t.overdue).length)} unit={uiText("条")} foot={ui`督办中 ${total(r => r.nudges.length)} 条`} />
      <StatCard icon={Receipt} label={uiText("逾期应收")} value={mainAr ? money(mainAr[1]) : '—'} unit={mainAr?.[0] || ''} foot={ar.size > 1 ? sums([...ar].map(([currency, amount]) => ({ currency, amount }))) : uiText('按订单负责人归属')} />
    </StatGrid>
    <section className="mist-section"><Card>
      <CardHeader title={uiText("团队在手")} />
      <DataTable ariaLabel={uiText("团队在手")} rows={rows} rowKey={r => r.id} selectedKey={open || undefined} onRowClick={r => setOpen(r.id)} columns={columns} minWidth={1040}
        empty={<EmptyState icon={Users} title={uiText("范围内没有成员")} description={uiText("所有者可在 设置 · 公司 授权成员并设置业务组。")} action={viewer.owner && canOpenAdmin ? <Button size="sm" onClick={() => go('settings', undefined, { section: 'workspace' })}>{uiText("前往公司设置")}</Button> : undefined} compact />} />
    </Card></section>
    <Drawer open={!!row} onClose={() => setOpen(null)} size="xl" title={row ? <span>{row.name}{row.self ? uiText('（本人）') : ''}</span> : uiText('成员')} sub={row ? ui`${uiText(ATTENTION[row.attention].label)} · 客户 ${row.customers} · 在手订单 ${row.orders.length}` : undefined}>
      {row && <div className="mist-col" data-team-member={row.id}>
        {row.former && <Banner tone="bad" icon={AlertTriangle} title={uiText("该账号已不在本公司")} actions={viewer.owner && canOpenAdmin ? <Button size="sm" onClick={() => go('settings', undefined, { section: 'workspace' })}>{uiText("去办理成员交接")}</Button> : undefined}>{uiText("名下客户、订单与待办没有人跟进。")}{viewer.owner && canOpenAdmin ? null : <>{isEn ? ' ' : ''}{uiText('请公司所有者在 设置 · 公司 办理成员交接。')}</>}</Banner>}
        {row.reasons.length > 0 && !row.former && <Banner tone={row.attention === 'bad' ? 'bad' : 'warn'} title={uiText("需要关注")}>{row.reasons.map(uiText).join(interfaceLocale() === 'en-US' ? '; ' : '；')}</Banner>}
        {!can && !row.former && !row.self && <span className="mist-note">{uiText("督办需要客户管理主管权限。")}</span>}
        <DetailBlock title={ui`在手订单 · ${row.orders.length}`} aside={row.openAmount.length ? <span className="mist-muted">{sums(row.openAmount)}</span> : undefined}>
          {row.orders.length ? <DataTable ariaLabel={ui`${row.name} 在手订单`} minWidth={660} rows={row.orders} rowKey={o => o.id} onRowClick={canOpenOrders ? o => go('orders/detail', o.id) : undefined} columns={[
            { key: 'code', header: '订单', render: o => <div className="mist-col" style={{ gap: 2 }}><b>{o.code}</b><small className="mist-muted">{displayCustomer(o.customer)}</small></div> },
            { key: 'due', header: '交期', width: '150px', render: o => <div className="mist-col" style={{ gap: 2 }}><span>{o.due || '—'}</span><Pill tone={ORDER_STATUS[o.status].tone}>{o.status === 'overdue' ? ui`逾期 ${o.lateDays} 天` : uiText(ORDER_STATUS[o.status].label)}</Pill></div> },
            { key: 'progress', header: '进度', width: '80px', align: 'right', render: o => `${o.progress}%` },
            { key: 'amount', header: '金额', width: '130px', align: 'right', render: o => `${o.currency} ${money(o.amount)}` },
            { key: 'act', header: '', width: '96px', align: 'right', render: o => o.pending ? <span className="mist-muted">{uiText("审批中")}</span> : nudgeButton(row, { target: { view: 'orders/detail', id: o.id }, label: ui`订单 ${o.code}`, title: clampNudgeTitle(o.status === 'overdue' ? (isEn ? `Past due ${o.code}: check ship & reply` : ui`订单 ${o.code} 已过交期，核对出货安排并回复客户`) : (isEn ? `Order ${o.code}: check progress & ETA` : ui`核对订单 ${o.code} 生产进度与交期`)) }) },
          ]} /> : <span className="mist-note">{uiText("没有在手订单。")}</span>}
        </DetailBlock>
        {row.receivables.length > 0 && <DetailBlock title={ui`逾期应收 · ${row.receivables.length}`} aside={<span className="mist-muted">{sums(row.overdueReceivable)}</span>}>
          <DataTable ariaLabel={ui`${row.name} 逾期应收`} minWidth={560} rows={row.receivables} rowKey={i => i.id} onRowClick={canOpenInvoices ? i => go('invoices', i.id) : undefined} columns={[
            { key: 'code', header: '发票', render: i => <div className="mist-col" style={{ gap: 2 }}><b>{i.code}</b><small className="mist-muted">{displayCustomer(i.customer)}</small></div> },
            { key: 'due', header: '到期', width: '140px', render: i => <div className="mist-col" style={{ gap: 2 }}><span>{i.due}</span><Pill tone={i.days > 30 ? 'bad' : 'warn'}>{ui`逾期 ${i.days} 天`}</Pill></div> },
            { key: 'open', header: '未收', width: '130px', align: 'right', render: i => `${i.currency} ${money(i.open)}` },
            { key: 'act', header: '', width: '96px', align: 'right', render: i => nudgeButton(row, { target: { view: 'invoices', id: i.id }, label: ui`发票 ${i.code}`, title: clampNudgeTitle(isEn ? `Invoice ${i.code}: follow up payment date` : ui`催收 ${i.code}，登记客户承诺付款日`) }) },
          ]} />
        </DetailBlock>}
        <DetailBlock title={ui`未完成待办 · ${row.tasks.length}`}>
          {row.tasks.length ? <div className="mist-col">{sliceList('tasks', row.tasks).map(t => <div key={t.id} className="mist-row" style={{ justifyContent: 'space-between' }}>
            {canOpenView(t.target) ? <TextLink preserveLabel onClick={() => goTo(t.target)}>{maskText(t.title)}</TextLink> : <span>{maskText(t.title)}</span>}
            <span className="mist-row">{t.nudge && <Pill tone="accent">{ui`${t.nudge.by} 督办`}</Pill>}<Pill tone={t.overdue ? 'bad' : 'neutral'}>{t.due ? (t.overdue ? ui`已逾期 · ${t.due}` : t.due) : uiText('未定期限')}</Pill></span>
          </div>)}{renderOverflow('tasks', row.tasks.length)}</div> : <span className="mist-note">{uiText("没有未完成待办。")}</span>}
        </DetailBlock>
        {(row.devs.length > 0 || row.fabrics.length > 0) && <DetailBlock title={ui`在途开发 · ${row.devs.length} · 寻样 · ${row.fabrics.length}`}>
          <div className="mist-col">
            {sliceList('devs', row.devs).map(d => <div key={d.id} className="mist-row" style={{ justifyContent: 'space-between' }}>{canOpenDev ? <TextLink preserveLabel onClick={() => go('development/detail', d.id)}>{d.code} · {maskText(d.name)}</TextLink> : <span>{d.code} · {maskText(d.name)}</span>}<span className="mist-row"><Pill tone={d.overdue ? 'bad' : 'neutral'}>{uiText(d.due || '未定期限')}</Pill>{nudgeButton(row, { target: { view: 'development/detail', id: d.id }, label: ui`开发案 ${d.code}`, title: clampNudgeTitle(isEn ? `Dev ${d.code}: update sample progress` : ui`推进开发案 ${d.code}，更新打样进度`) })}</span></div>)}
            {renderOverflow('devs', row.devs.length, '在途开发案')}
            {sliceList('fabrics', row.fabrics).map(f => <div key={f.id} className="mist-row" style={{ justifyContent: 'space-between' }}><span>{f.code} · {maskText(f.name)}</span><Pill tone={f.overdue ? 'bad' : 'neutral'}>{uiText(f.due || '未定期限')}</Pill></div>)}
            {renderOverflow('fabrics', row.fabrics.length, '面料寻样')}
          </div>
        </DetailBlock>}
        {canReadCustomers && row.dormant.length > 0 && <DetailBlock title={ui`久未跟进客户 · ${row.dormant.length}`}>
          <div className="mist-col">{sliceList('dormant', row.dormant).map(c => <div key={c.id} className="mist-row" style={{ justifyContent: 'space-between' }}>{canOpenCrm ? <TextLink onClick={() => go('crm', c.id, { customerId: c.id })}>{c.code} · {c.name}</TextLink> : <span>{c.code} · {c.name}</span>}<span className="mist-row"><span className="mist-muted">{c.lastAt ? ui`上次跟进 ${safeBusinessDate(c.lastAt)}` : uiText('没有跟进记录')}</span>{nudgeButton(row, { target: { view: 'crm', id: c.id, customerId: c.id }, label: ui`客户 ${c.name}`, title: clampNudgeTitle(isEn ? `Client ${c.name}: follow up & log notes` : ui`跟进客户 ${c.name}，登记跟进记录`) })}</span></div>)}{renderOverflow('dormant', row.dormant.length)}</div>
        </DetailBlock>}
        {canReadCustomers && canReadCrm && row.opportunities.length > 0 && <DetailBlock title={ui`进行中商机 · ${row.opportunities.length}`}>
          <div className="mist-col">{sliceList('opportunities', row.opportunities).map(o => <div key={o.id} className="mist-row" style={{ justifyContent: 'space-between' }}><span>{maskText(o.name)}</span><Pill tone={o.overdue ? 'warn' : 'neutral'}>{o.due ? ui`预计 ${o.due}` : uiText('未定预计日期')}</Pill></div>)}{renderOverflow('opportunities', row.opportunities.length)}</div>
        </DetailBlock>}
      </div>}
    </Drawer>
    </>}
    <ModuleEditorDialog spec={dialog} onClose={() => { setDialog(null); setDialogTargetRowId(null); }} />
  </>;
}

const moneyCell = (rows: TeamMoney) => rows.length ? sums(rows) : '—';
/** 周报：周一至周日的流量（新单、出运、回款、跟进、督办）+ 当前快照；可复制文字版或导出 CSV，由主管自行发送。 */
export function TeamWeekly({ state, members, viewer, group, today, initialWeek, canArchive = false, busy = false, run }: {
  state: MistState; members: MistMemberOption[]; viewer: { id: string; owner: boolean }; group: Group; today: string;
  initialWeek?: string; canArchive?: boolean; busy?: boolean; run?: RunCommand;
}) {
  useInterfaceLanguage();
  const session = useOptionalMistSession();
  const { workspace, getLiveRevision } = useMistWorkspace();
  const toast = useToast(), current = weekStartOf(today);
  const validInitialWeek = initialWeek && isCalendarDay(initialWeek) && weekStartOf(initialWeek) === initialWeek && initialWeek <= current ? initialWeek : current;
  const [week, setWeek] = React.useState(validInitialWeek);
  const [archiveError, setArchiveError] = React.useState('');
  const userKey = `${session?.sessionKey || session?.user?.id || ''}:${viewer.id}`;
  const scopeKey = `${userKey}\0${workspace?.id ?? ''}`;
  const wsId = workspace?.id ?? '';
  const renderedRevision = validRevision(workspace?.revision);
  const aliveRef = React.useRef(true);
  const activeScopeRef = React.useRef(scopeKey);
  const latestScopeRef = React.useRef(scopeKey);
  const latestRenderedRef = React.useRef<number | undefined>(renderedRevision);
  latestScopeRef.current = scopeKey;
  latestRenderedRef.current = renderedRevision;
  const prevScopePartsRef = React.useRef({ userKey, wsId });
  const scopeEpochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const archiveLockRef = React.useRef(false);
  const archiveTokenRef = React.useRef<symbol | null>(null);
  const initialWeekRef = React.useRef(validInitialWeek);
  const prevInitialWeekRef = React.useRef(validInitialWeek);
  React.useLayoutEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; archiveLockRef.current = false; archiveTokenRef.current = null; };
  }, []);
  React.useLayoutEffect(() => {
    initialWeekRef.current = validInitialWeek;
    if (prevInitialWeekRef.current !== validInitialWeek) {
      prevInitialWeekRef.current = validInitialWeek;
      setWeek(validInitialWeek);
    }
  }, [validInitialWeek]);
  React.useLayoutEffect(() => {
    if (activeScopeRef.current !== scopeKey) {
      const prev = prevScopePartsRef.current;
      const isColdHydrate = prev.wsId === '' && wsId !== '' && prev.userKey === userKey;
      prevScopePartsRef.current = { userKey, wsId };
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = renderedRevision;
      archiveLockRef.current = false;
      archiveTokenRef.current = null;
      setArchiveError('');
      if (!isColdHydrate) setWeek(initialWeekRef.current);
      return;
    }
    renderedRevisionRef.current = renderedRevision;
    if (ackRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision, userKey, wsId]);
  const captureRevision = (): RevisionToken => {
    if (activeScopeRef.current !== latestScopeRef.current) {
      return {
        scope: latestScopeRef.current,
        epoch: scopeEpochRef.current + 1,
        expectedRevision: validRevision(getLiveRevision?.()) ?? latestRenderedRef.current,
      };
    }
    const liveGetter = validRevision(getLiveRevision?.());
    const liveProp = renderedRevisionRef.current !== undefined && latestRenderedRef.current !== undefined
      ? Math.max(renderedRevisionRef.current, latestRenderedRef.current)
      : (latestRenderedRef.current ?? renderedRevisionRef.current);
    const live = liveProp !== undefined && liveGetter !== undefined
      ? Math.max(liveProp, liveGetter)
      : (liveGetter ?? liveProp);
    const ack = ackRevisionRef.current;
    const consumed = consumedRevisionRef.current;
    let expectedRevision: number | undefined;
    if (ack !== undefined && (consumed === undefined || ack > consumed)) {
      expectedRevision = live !== undefined && live > ack ? live : ack;
    } else if (consumed !== undefined) {
      expectedRevision = live !== undefined && live > consumed ? live : undefined;
    } else {
      expectedRevision = live;
    }
    return { scope: activeScopeRef.current, epoch: scopeEpochRef.current, expectedRevision };
  };
  const isTokenCurrent = (token: RevisionToken) =>
    aliveRef.current && activeScopeRef.current === token.scope && latestScopeRef.current === token.scope && scopeEpochRef.current === token.epoch;
  const runWithLock = async (executor: RunCommand, command: MistCommand, token: RevisionToken) => {
    const consumed = activeScopeRef.current === latestScopeRef.current ? consumedRevisionRef.current : undefined;
    const effectiveRevision =
      token.expectedRevision !== undefined && (consumed === undefined || token.expectedRevision > consumed)
        ? token.expectedRevision
        : undefined;
    let receipt: unknown;
    try {
      receipt = effectiveRevision !== undefined
        ? await executor(command, { expectedRevision: effectiveRevision })
        : await executor(command);
    } catch (err) {
      if (isTokenCurrent(token) && activeScopeRef.current === latestScopeRef.current && isRevisionConflictError(err)) {
        consumedRevisionRef.current = undefined;
        const liveGetter = validRevision(getLiveRevision?.());
        const liveProp = renderedRevisionRef.current !== undefined && latestRenderedRef.current !== undefined
          ? Math.max(renderedRevisionRef.current, latestRenderedRef.current)
          : (latestRenderedRef.current ?? renderedRevisionRef.current);
        const liveNow = liveProp !== undefined && liveGetter !== undefined ? Math.max(liveProp, liveGetter) : (liveGetter ?? liveProp);
        if (liveNow !== undefined) renderedRevisionRef.current = liveNow;
        token.expectedRevision = captureRevision().expectedRevision;
      }
      throw err;
    }
    if (isTokenCurrent(token)) {
      const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
      const currentConsumed = consumedRevisionRef.current;
      if (nextRev !== undefined) {
        if (currentConsumed === undefined || nextRev > currentConsumed) {
          if (currentConsumed !== undefined) consumedRevisionRef.current = undefined;
          const live = renderedRevisionRef.current;
          const effective = Math.max(nextRev, ackRevisionRef.current ?? 0, live ?? 0);
          ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
        }
      } else if (effectiveRevision !== undefined) {
        consumedRevisionRef.current = currentConsumed === undefined
          ? effectiveRevision
          : Math.max(currentConsumed, effectiveRevision);
        if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= consumedRevisionRef.current) {
          ackRevisionRef.current = undefined;
        }
      }
    }
    return receipt;
  };
  /** 已结束的周：本人存档过就显示存档版本（数据冻结在生成那一刻），否则显示实时计算并可存档。 */
  const archived = myTeamReport(state, viewer.id, week);
  if (archived?.unavailable) return <div className="mist-col" data-team-weekly={week}><div className="mist-row" style={{flexWrap:'wrap'}}><Button size="sm" icon={ChevronLeft} aria-label={uiText('上一周')} onClick={()=>setWeek(addBusinessDays(week,-7))}/><b>{ui`${archived.weekStart} 至 ${archived.weekEnd}`}</b><Button size="sm" icon={ChevronRight} aria-label={uiText('下一周')} disabled={week>=current} onClick={()=>setWeek(addBusinessDays(week,7))}/></div><Banner tone="warn" title={uiText('存档当前不可查看')}/></div>;
  const live = teamWeeklyReport(state, members, viewer, week, today, group);
  const report = archived ? archived.report : live, t = report.totals;
  const text = archived ? archived.text : teamWeeklyText(report);
  const ended = week < current;
  const copy = async () => { try { await navigator.clipboard.writeText(text); toast(uiText('周报文字已复制')); } catch { toast(uiText('复制失败，请改用导出'), 'bad'); } };
  const archive = async () => {
    if (!run || archiveLockRef.current) return;
    const revToken = captureRevision();
    const token = Symbol('team-archive');
    archiveLockRef.current = true;
    archiveTokenRef.current = token;
    setArchiveError('');
    try {
      const r = await runWithLock(run, { type: 'team.weekly.archive', payload: { weekStart: week } } as MistCommand, revToken);
      if (r !== undefined && isTokenCurrent(revToken) && archiveTokenRef.current === token) toast(uiText('周报已生成并存档'));
    } catch (failure) {
      if (isTokenCurrent(revToken) && archiveTokenRef.current === token) {
        setArchiveError(failure instanceof Error ? failure.message : uiText('周报存档失败'));
      }
    } finally {
      if (archiveTokenRef.current === token) {
        archiveTokenRef.current = null;
        archiveLockRef.current = false;
      }
    }
  };
  const exportCsv = () => downloadModuleCsv(
    `${uiText('团队周报')}-${report.weekStart}.csv`,
    ['成员', '新接订单', '新单金额', '出运票数', '出运数量', '回款', '新开发案', '客户跟进', '赢单', '流失', '完成待办', '收到督办', '完成督办', '逾期督办', '当前过交期订单', '当前逾期应收'].map(h => uiText(h)),
    report.rows.map(r => [r.name + (r.former ? uiText('（已不在本公司）') : ''), r.newOrders, sums(r.newOrderAmount), r.shipments, formatTeamShipmentQuantities(r.shippedQuantities, uiText), sums(r.collected), r.newDevs, r.followUps, r.won, r.lost, r.tasksDone, r.nudgesIn, r.nudgesDone, r.nudgesOpenLate, r.lateOrders, sums(r.overdueReceivable)]),
  );
  const columns: Column<TeamWeekRow>[] = [
    { key: 'name', header: '成员', width: 'minmax(102px,1.1fr)', render: r => <b>{r.name}{uiText(r.former ? '（已不在本公司）' : '')}</b> },
    { key: 'orders', header: '新接订单', width: 'minmax(100px,1fr)', render: r => <div className="mist-col" style={{ gap: 2 }}><span>{r.newOrders}{uiText(" 单")}</span>{r.newOrderAmount.length > 0 && <small className="mist-muted">{sums(r.newOrderAmount)}</small>}</div> },
    { key: 'ship', header: '出运', width: '80px', align: 'right', render: r => r.shipments ? ui`${r.shipments} 票 · ${formatTeamShipmentQuantities(r.shippedQuantities, uiText)}` : '—' },
    { key: 'collected', header: '回款', width: 'minmax(96px,1fr)', align: 'right', render: r => moneyCell(r.collected) },
    { key: 'follow', header: '跟进 / 新开发', width: '84px', align: 'right', render: r => `${r.followUps} / ${r.newDevs}` },
    { key: 'opp', header: '赢单 / 流失', width: '78px', align: 'right', render: r => `${r.won} / ${r.lost}` },
    { key: 'tasks', header: '完成待办', width: '72px', align: 'right', render: r => r.tasksDone },
    { key: 'nudge', header: '督办 收到/完成', width: 'minmax(148px,1.2fr)', align: 'right', render: r => <span>{r.nudgesIn} / {r.nudgesDone}{r.nudgesOpenLate ? <b>{ui`（逾期 ${r.nudgesOpenLate}）`}</b> : null}</span> },
    { key: 'late', header: '当前过交期', width: '76px', align: 'right', render: r => r.lateOrders || '—' },
    { key: 'ar', header: '当前逾期应收', width: 'minmax(96px,1fr)', align: 'right', render: r => moneyCell(r.overdueReceivable) },
  ];
  return <div data-team-weekly={report.weekStart}>
    <div className="mist-section mist-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <span className="mist-row" style={{ flexWrap: 'wrap' }}>
        <Button size="sm" icon={ChevronLeft} aria-label={uiText("上一周")} onClick={() => setWeek(addBusinessDays(week, -7))} />
        <b style={{ whiteSpace: 'nowrap' }}>{ui`${report.weekStart} 至 ${report.weekEnd}`}</b>
        {week === current && <Pill tone="accent">{ui`本周 · 统计到 ${today}`}</Pill>}
        <Button size="sm" icon={ChevronRight} aria-label={uiText("下一周")} disabled={week >= current} onClick={() => setWeek(addBusinessDays(week, 7))} />
        {archived && <>
          <Pill tone="ok">{ui`已存档 · ${uiText(archived.scope)}`}</Pill>
          <small className="mist-muted">{ui`由 ${archived.generatedBy} 于 ${businessWhen(archived.generatedAt)}`}</small>
        </>}
      </span>
      <span className="mist-row" style={{ flexWrap: 'wrap' }}>
        {ended && !archived && canArchive && run && <>
          <Pill tone="warn">{uiText("尚未存档")}</Pill>
          <Button size="sm" variant="primary" icon={Archive} disabled={busy} data-ai-sensitive="true" onClick={() => void archive()}>{uiText("生成并存档")}</Button>
        </>}
        <Button size="sm" icon={Copy} onClick={() => void copy()}>{uiText("复制周报文字")}</Button>
        <Button size="sm" icon={Download} disabled={!report.rows.length} onClick={exportCsv}>{uiText("导出 CSV")}</Button>
      </span>
    </div>
    {archiveError && <FailureNotice title={uiText('周报存档失败')} detail={archiveError} retry={() => setArchiveError('')} retryLabel="知道了" />}
    <StatGrid>
      <StatCard icon={Package} label={uiText("新接订单")} value={t.newOrders} unit={uiText("单")} foot={sums(t.newOrderAmount) || uiText(ended ? '暂无记录' : '本周没有新单')} />
      <StatCard icon={Ship} label={uiText("出运")} value={t.shipments} unit={uiText("票")} foot={Array.isArray(t.shippedQuantities) && !t.shippedQuantities.length ? uiText(t.shipments ? '按离港日统计' : ended ? '暂无记录' : '本周暂无出运') : formatTeamShipmentQuantities(t.shippedQuantities, uiText)} />
      <StatCard icon={Wallet} label={uiText("回款")} value={t.collected[0] ? money(t.collected[0].amount) : '—'} unit={t.collected[0]?.currency || ''} foot={t.collected.length > 1 ? sums(t.collected) : uiText('按到账日、已核销到发票')} />
      <StatCard icon={BellRing} label={uiText("督办 完成 / 发出")} value={`${t.nudgesDone} / ${t.nudgesIn}`} unit={uiText("条")} foot={ui`逾期未完成 ${t.nudgesOpenLate} 条`} />
    </StatGrid>
    <section className="mist-section"><Card>
      <CardHeader title={uiText(ended ? '团队周报' : '成员本周')} sub={ui`新单按建单日、出运按离港日、回款按到账日（已核销到该成员订单的发票）；${uiText(archived ? '“当前”两列是存档时的状态。' : '“当前”两列是此刻的状态，不是当周历史值。')}`} />
      <DataTable ariaLabel={uiText("团队周报")} rows={report.rows} rowKey={r => r.id} columns={columns} minWidth={1108} empty={<EmptyState icon={Users} title={uiText("范围内没有成员")} compact />} />
    </Card></section>
  </div>;
}
