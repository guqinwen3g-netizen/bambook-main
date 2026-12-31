/**
 * fin63 报表定时发送：本人订阅报表按周 / 月发送。到期后在「待我处理」提醒；
 * 「生成并发送」按当前数据生成 Excel、附到智能邮箱草稿，本人确认发出后登记本期已发。
 */
import React from 'react';
import { Mail, Plus, Square } from 'lucide-react';
import { Button, Card, CardHeader, DataTable, EmptyState, Pagination, Pill } from '../../../../../components/mist';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { dueReportSchedules, readReportSchedules, REPORT_SCHEDULE_ADMIN_KINDS, REPORT_SCHEDULE_KINDS, reportSchedulePeriod, type MistReportSchedule, type ReportScheduleKind } from '../../../../../server/src/shared/mistReportSchedules';
import { monthlyFinanceSummary } from '../../../../../server/src/shared/mistFinanceReports';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { View } from '../../../../../types';
import { composeIntentScope, setComposeIntent } from '../../runtime/composeIntent';
import { buildModuleXlsxFile, ModuleEditorDialog, type ModuleEditorSpec } from './ModuleWorkbench';
import { AGING_BUCKETS, buildCustomerSales, buildOrderMargin, buildOrderProgress, buildReceivableAging, PROGRESS_STATUS } from './PlatformReports';
import { REBATE_ACCESS_TEXT, rebateAccess } from './RebatePanel';
import { ui, uiText, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useTablePagination } from './pageKit';
import { isRevisionConflictError } from './useRevisionLock';

const PAGE_SIZE = 20;
const WEEKDAY = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const scheduleKindLabel = (kind: string): string =>
  Object.hasOwn(REPORT_SCHEDULE_KINDS, kind) ? uiText(REPORT_SCHEDULE_KINDS[kind as ReportScheduleKind]) : kind;
const scheduleWhenLabel = (r: MistReportSchedule): string =>
  r.every === 'week'
    ? (Number.isInteger(r.day) && r.day >= 1 && r.day <= WEEKDAY.length ? ui`每${uiText(WEEKDAY[r.day - 1])}` : ui`每周第 ${r.day} 天`)
    : ui`每月 ${r.day} 号`;
type RevisionToken = { scope: string; epoch: number; expectedRevision: number | undefined };
type ScheduleEditorSpec = ModuleEditorSpec & { restricted?: boolean | 'margin' };
const validRevision = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
/** 与页面导出相同的列；毛利按原币口径（含成本，只给报表管理者）；资金月报遵循退税权限，避免将裁剪后的 0 退税误发。 */
export function reportSheet(state: MistState, kind: ReportScheduleKind, asOf: string, hidden?: ReadonlyArray<{ key: string }>, canReadTaxBase?: boolean, canReadCustomers = true): { name: string; headers: string[]; rows: unknown[][] } {
  const maskCust = (raw: string) => (canReadCustomers ? raw : (raw ? uiText('已隐藏') : ''));
  if (kind === 'sales') return { name: uiText('客户销售额'), headers: ['客户', '币种', '订单数', '订单金额', '已开票', '已收', '非现金冲减', '未收'].map(h => uiText(h)), rows: buildCustomerSales(state).map(r => [maskCust(r.customer), r.currency, r.orders, r.amount, r.invoiced, r.received, r.adjusted, r.open]) };
  if (kind === 'aging') return { name: uiText('应收账龄'), headers: ['客户', '币种', ...AGING_BUCKETS.map(b => b.label), '未收合计'].map(h => uiText(h)), rows: buildReceivableAging(state, asOf).map(r => [maskCust(r.customer), r.currency, ...AGING_BUCKETS.map(b => (r as Record<string, unknown>)[b.key]), r.total]) };
  if (kind === 'orders') return { name: uiText('订单进度'), headers: ['订单', '客户', '交期', '进度%', '交期状态', '逾期天数', '当前环节'].map(h => uiText(h)), rows: buildOrderProgress(state, asOf).map(r => [r.code, maskCust(r.customer), r.due, r.progress, uiText(PROGRESS_STATUS[r.status].label), r.lateDays, uiText(r.state)]) };
  if (kind === 'cash') {
    const access = rebateAccess(state, hidden, canReadTaxBase);
    const rebateFallback = access === 'full' ? null : uiText(REBATE_ACCESS_TEXT[access]);
    return { name: uiText('资金月报'), headers: ['月份', '币种', '收款', '付款', '净流入', '结汇转入', '结汇转出', '退税到账', '汇兑损益', '费用'].map(h => uiText(h)), rows: monthlyFinanceSummary(state, '', '').map(r => [r.month, r.currency, r.cashIn, r.cashOut, r.net, r.fxTransferIn ?? 0, r.fxTransferOut ?? 0, rebateFallback ?? r.rebate, r.fx, r.expense]) };
  }
  return { name: uiText('订单毛利'), headers: ['订单', '客户', '币种', '销售收入', '采购成本', '毛利', '毛利率%'].map(h => uiText(h)), rows: buildOrderMargin(state).map(r => [r.code, maskCust(r.customer), r.currency, r.revenue, r.status === 'masked' ? uiText('已隐藏') : (r.purchases && r.status !== 'dataerror' ? r.cost : ''), r.status === 'masked' ? uiText('已隐藏') : (r.margin ?? ''), r.status === 'masked' ? uiText('已隐藏') : (r.rate === null ? '' : Math.round(r.rate * 1000) / 10)]) };
}

export function ReportSchedules({ state, canAdmin, asOf }: { state: MistState; canAdmin: boolean; asOf: string }) {
  useInterfaceLanguage();
  const { workspace, run, uploadFile, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), session = useMistSession(), { go } = useNav();
  const getLiveRevisionRef = React.useRef(getLiveRevision);
  getLiveRevisionRef.current = getLiveRevision;
  const [dialog, setDialog] = React.useState<ScheduleEditorSpec | null>(null), [busy, setBusy] = React.useState(''), [error, setError] = React.useState('');
  const canSeeMargin = canAdmin && session.hasPermission('sensitive:profit');
  const canKind = React.useCallback((k: ReportScheduleKind) => {
    if (k === 'margin') return canSeeMargin;
    return canAdmin || !REPORT_SCHEDULE_ADMIN_KINDS.includes(k);
  }, [canAdmin, canSeeMargin]);
  const canKindRef = React.useRef(canKind);
  canKindRef.current = canKind;
  const me = session.user?.id || '', canEmail = session.hasPermission('emails:write') && (session.canAccessView ? session.canAccessView(View.Emails) : true);
  const canEmailRef = React.useRef(canEmail);
  canEmailRef.current = canEmail;
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  const workspaceRef = React.useRef(workspace);
  workspaceRef.current = workspace;
  const authKey = `${session.sessionKey || ''}\0${me}`;
  const workspaceId = workspace?.id ?? '';
  const scopeKey = `${authKey}\0${workspaceId}`;
  const renderedRevision = validRevision(workspace?.revision);
  const scopeRef = React.useRef(scopeKey);
  const latestScopeRef = React.useRef(scopeKey);
  latestScopeRef.current = scopeKey;
  const authRef = React.useRef(authKey);
  const workspaceIdRef = React.useRef(workspaceId);
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const latestRenderedRef = React.useRef<number | undefined>(renderedRevision);
  latestRenderedRef.current = renderedRevision;
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const runSeqRef = React.useRef(0);
  const sendingLockRef = React.useRef<symbol | null>(null);
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runSeqRef.current += 1;
      sendingLockRef.current = null;
    };
  }, []);
  React.useLayoutEffect(() => {
    if (scopeRef.current !== scopeKey) {
      const isColdHydrate = authRef.current === authKey && workspaceIdRef.current === '' && workspaceId !== '';
      scopeRef.current = scopeKey;
      authRef.current = authKey;
      workspaceIdRef.current = workspaceId;
      renderedRevisionRef.current = renderedRevision;
      if (isColdHydrate) return;
      scopeEpochRef.current += 1;
      runSeqRef.current += 1;
      sendingLockRef.current = null;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      setDialog(null);
      setBusy('');
      setError('');
      return;
    }
    renderedRevisionRef.current = renderedRevision;
    if (ackRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision]);
  const readLiveRevision = () => {
    const fromGetter = validRevision(getLiveRevisionRef.current?.());
    const fromProp = scopeRef.current === latestScopeRef.current
      ? (renderedRevisionRef.current !== undefined && latestRenderedRef.current !== undefined
        ? Math.max(renderedRevisionRef.current, latestRenderedRef.current)
        : (latestRenderedRef.current ?? renderedRevisionRef.current))
      : latestRenderedRef.current;
    return fromGetter !== undefined && fromProp !== undefined ? Math.max(fromGetter, fromProp) : (fromGetter ?? fromProp);
  };
  const captureRevision = (): RevisionToken => {
    if (scopeRef.current !== latestScopeRef.current) {
      const isColdHydrate = authRef.current === authKey && workspaceIdRef.current === '' && workspaceId !== '';
      return {
        scope: latestScopeRef.current,
        epoch: isColdHydrate ? scopeEpochRef.current : scopeEpochRef.current + 1,
        expectedRevision: validRevision(getLiveRevisionRef.current?.()) ?? latestRenderedRef.current,
      };
    }
    const live = readLiveRevision();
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
  const runWithLock = async (command: Parameters<typeof run>[0], token: RevisionToken) => {
    const consumed = scopeRef.current === latestScopeRef.current ? consumedRevisionRef.current : undefined;
    const effectiveRevision =
      token.expectedRevision !== undefined && (consumed === undefined || token.expectedRevision > consumed)
        ? token.expectedRevision
        : undefined;
    let receipt: Awaited<ReturnType<typeof run>>;
    try {
      receipt = effectiveRevision !== undefined
        ? await run(command, { expectedRevision: effectiveRevision })
        : await run(command);
    } catch (err) {
      if (isTokenCurrent(token) && isRevisionConflictError(err)) {
        consumedRevisionRef.current = undefined;
        const live = readLiveRevision();
        if (live !== undefined) {
          renderedRevisionRef.current = renderedRevisionRef.current === undefined ? live : Math.max(renderedRevisionRef.current, live);
          if (ackRevisionRef.current !== undefined && live >= ackRevisionRef.current) ackRevisionRef.current = undefined;
          token.expectedRevision = live;
        } else {
          const refreshed = captureRevision().expectedRevision;
          if (refreshed !== undefined) token.expectedRevision = refreshed;
        }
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
  const rows = readReportSchedules(state).filter(s => s.ownerId === me && s.active && canKind(s.kind));
  const pagination = useTablePagination(rows.length, JSON.stringify([workspace?.id ?? '', me, canAdmin, canSeeMargin]), PAGE_SIZE);
  const pagedRows = rows.slice(pagination.start, pagination.end);
  const due = new Map(dueReportSchedules(state, me, asOf, canAdmin, canSeeMargin).map(d => [d.schedule.id, d]));
  const kinds = (Object.keys(REPORT_SCHEDULE_KINDS) as ReportScheduleKind[]).filter(canKind);
  const locked = saving || !!pending || !!pendingCreate || !!busy;
  React.useEffect(() => {
    if (!locked) {
      setDialog(cur => {
        if (!cur) return null;
        const hasDisallowedOption = cur.fields.some(f => f.key === 'kind' && f.options?.some(o => !canKind(o.value as ReportScheduleKind)));
        const initKind = String(cur.initialValues?.kind ?? '') as ReportScheduleKind;
        const disallowedInit = Boolean(initKind) && !canKind(initKind);
        const disallowedRestricted = Boolean(cur.restricted) && (!canAdmin || (cur.restricted === 'margin' && !canSeeMargin));
        return disallowedRestricted || hasDisallowedOption || disallowedInit ? null : cur;
      });
    }
  }, [canAdmin, canSeeMargin, canKind, locked]);
  const spec = (s: MistReportSchedule | undefined, token: RevisionToken): ModuleEditorSpec => ({ title: s ? '修改报表订阅' : '订阅报表', submitLabel: '保存',
    fields: [{ key: 'kind', label: '报表', type: 'select', required: true, options: kinds.map(k => ({ value: k, label: REPORT_SCHEDULE_KINDS[k] })) },
      { key: 'every', label: '频率', type: 'select', required: true, options: [{ value: 'week', label: '每周' }, { value: 'month', label: '每月' }] },
      { key: 'weekday', label: '星期', type: 'select', required: true, options: WEEKDAY.map((label, i) => ({ value: String(i + 1), label })), when: { key: 'every', values: ['week'] } },
      { key: 'monthday', label: '每月几号', type: 'number', required: true, min: 1, max: 28, step: 1, when: { key: 'every', values: ['month'] }, validate: (val, values) => values.every === 'month' && (!Number.isInteger(Number(val)) || Number(val) < 1 || Number(val) > 28) ? '每月日期须为 1–28 号' : undefined },
      { key: 'to', label: '收件人', required: true, hint: '多个邮箱用逗号分隔', maxLength: 5200, validate: val => {
        const raw = String(val ?? '');
        if (/[\u0000-\u001f\u007f]/.test(raw)) return '收件人邮箱包含非法控制字符';
        const list = raw.split(/[,;，；\s]+/).map(x => x.trim()).filter(Boolean);
        if (!list.length) return '请填写收件人邮箱';
        if (list.length > 20) return '收件人最多 20 个';
        for (const x of list) {
          if (x.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)) return ui`邮箱格式无效：${x}`;
        }
        return undefined;
      } }, { key: 'note', label: '邮件说明', type: 'textarea', maxLength: 500 }],
    initialValues: { kind: s?.kind || kinds[0], every: s?.every || 'week', weekday: String(s?.every === 'week' ? s.day : 1), monthday: s?.every === 'month' ? s.day : 1, to: s?.to || '', note: s?.note || '' },
    submit: v => {
      if (!isTokenCurrent(token)) return Promise.reject(new Error('工作区已切换，请重新打开后核对'));
      const kind = String(v.kind) as ReportScheduleKind;
      if (!canKindRef.current(kind)) return Promise.reject(new Error('无权管理此报表订阅'));
      return runWithLock({ type: 'report.schedule.save', payload: { ...(s ? { id: s.id } : {}), kind, every: v.every === 'month' ? 'month' : 'week', day: Number(v.every === 'month' ? v.monthday : v.weekday), to: String(v.to ?? ''), note: String(v.note ?? '') } }, token);
    } });
  const canReadReportScheduleKind = (live: typeof session, kind: ReportScheduleKind): boolean => {
    if (!live.hasPermission('reports:read')) return false;
    if (kind === 'orders') return live.hasPermission('orders:read');
    if (kind === 'aging') return live.hasPermission('invoices:read');
    if (kind === 'sales') return live.hasPermission('orders:read') || live.hasPermission('invoices:read');
    if (kind === 'cash') return live.hasPermission('reports:admin') && live.hasPermission('vouchers:read');
    if (kind === 'margin') return live.hasPermission('reports:admin') && live.hasPermission('sensitive:profit') && live.hasPermission('orders:read');
    return true;
  };
  const send = async (s: MistReportSchedule) => {
    if (sendingLockRef.current || locked || !canEmailRef.current || !canKindRef.current(s.kind) || !canReadReportScheduleKind(sessionRef.current, s.kind)) return;
    const lockToken = Symbol('report-schedule-send');
    sendingLockRef.current = lockToken;
    const seq = ++runSeqRef.current;
    const boundScope = scopeRef.current, boundEpoch = scopeEpochRef.current;
    const targetScope = composeIntentScope(sessionRef.current, workspaceRef.current?.id);
    if (!targetScope) {
      sendingLockRef.current = null;
      return;
    }
    const TRACKED_PERMS = ['reports:read', 'reports:admin', 'orders:read', 'invoices:read', 'vouchers:read', 'tax:read', 'sensitive:tax_base', 'relations:read', 'sensitive:cost', 'sensitive:profit', 'procurement:read', 'procurement:write'] as const;
    const startPermSnapshot = TRACKED_PERMS.map(perm => [perm, sessionRef.current.hasPermission(perm)] as const);
    const hadTaxBase = sessionRef.current.hasPermission('sensitive:tax_base');
    const hadRelations = sessionRef.current.hasPermission('relations:read');
    const startHiddenKey = (workspaceRef.current?.access?.hidden ?? []).map(item => item.key).sort().join(',');
    const permsStillIntact = (live: typeof session) =>
      canEmailRef.current
      && canKindRef.current(s.kind)
      && canReadReportScheduleKind(live, s.kind)
      && startPermSnapshot.every(([perm, had]) => !had || live.hasPermission(perm))
      && ((workspaceRef.current?.access?.hidden ?? []).map(item => item.key).sort().join(',') === startHiddenKey);
    setBusy(s.id); setError('');
    try {
      const period = reportSchedulePeriod(s, asOf).period, sheet = reportSheet(state, s.kind, asOf, workspaceRef.current?.access?.hidden, hadTaxBase, hadRelations);
      const xlsx = await buildModuleXlsxFile(`${sheet.name}-${period}.xlsx`, [sheet]);
      if (!mountedRef.current || scopeRef.current !== boundScope || scopeEpochRef.current !== boundEpoch || runSeqRef.current !== seq) return;
      if (!permsStillIntact(sessionRef.current)) return;
      const file = await uploadFile(xlsx);
      if (!mountedRef.current || scopeRef.current !== boundScope || scopeEpochRef.current !== boundEpoch || runSeqRef.current !== seq) return;
      if (!permsStillIntact(sessionRef.current)) return;
      setComposeIntent({ to: s.to, subject: `${sheet.name} · ${period}`, body: `${s.note ? s.note + '\n\n' : ''}${ui`附件为截至 ${asOf} 的${sheet.name}。`}\n`, fileIds: [file.id], afterSent: { type: 'report.schedule.sent', payload: { id: s.id, period } } }, targetScope);
      go('emails');
    } catch (e) { if (mountedRef.current && scopeRef.current === boundScope && scopeEpochRef.current === boundEpoch && runSeqRef.current === seq) setError(e instanceof Error ? e.message : uiText('未能生成报表')); } finally { if (sendingLockRef.current === lockToken) sendingLockRef.current = null; if (mountedRef.current && scopeRef.current === boundScope && scopeEpochRef.current === boundEpoch && runSeqRef.current === seq) setBusy(''); }
  };
  return <Card className="mist-section">
    <CardHeader title={uiText('定时发送')} tools={<Button size="sm" icon={Plus} disabled={locked} onClick={() => setDialog(spec(undefined, captureRevision()))}>{uiText('订阅报表')}</Button>} />
    {error && <FailureNotice title={'未完成'} detail={error} />}
    {rows.length === 0 ? <EmptyState compact title={uiText('还没有订阅')} /> : <DataTable ariaLabel={uiText('报表订阅')} rows={pagedRows} rowKey={r => r.id} density="compact" footer={pagination.pages > 1 ? <Pagination page={pagination.page} pages={pagination.pages} onChange={pagination.setPage} /> : undefined} columns={[
      { key: 'kind', header: '报表', width: 'minmax(120px,1fr)', render: r => scheduleKindLabel(r.kind) },
      { key: 'when', header: '频率', width: '110px', render: r => scheduleWhenLabel(r) },
      { key: 'to', header: '收件人', width: 'minmax(160px,1.6fr)', render: r => <span className="mist-cell-sub">{r.to}</span> },
      { key: 'state', header: '本期', width: '100px', render: r => due.has(r.id) ? <Pill tone="warn">{uiText('待发送')}</Pill> : <Pill tone="ok">{uiText(r.lastPeriod ? '已发' : '未到期')}</Pill> },
      { key: 'act', header: '', width: '260px', render: r => <span className="mist-row" style={{ flexWrap: 'wrap' }}>
        {due.has(r.id) && <Button size="sm" variant="primary" icon={Mail} loading={busy === r.id} disabled={locked || !canEmail} title={!canEmail ? uiText('需要邮件写权限') : undefined} onClick={() => void send(r)}>{uiText('生成并发送')}</Button>}
        <Button size="sm" variant="quiet" disabled={locked} onClick={() => setDialog(spec(r, captureRevision()))}>{uiText('修改')}</Button>
        <Button size="sm" variant="quiet" icon={Square} disabled={locked} onClick={() => { const token = captureRevision(); const restricted = r.kind === 'margin' ? 'margin' as const : REPORT_SCHEDULE_ADMIN_KINDS.includes(r.kind); setDialog({ restricted, title: ui`停用 ${scheduleKindLabel(r.kind)}`, submitLabel: '停用', submitVariant: 'danger', fields: [], initialValues: {}, submit: () => { if (!isTokenCurrent(token)) return Promise.reject(new Error('工作区已切换，请重新打开后核对')); if (!canKindRef.current(r.kind)) return Promise.reject(new Error('无权管理此报表订阅')); return runWithLock({ type: 'report.schedule.stop', payload: { id: r.id } }, token); } }); }}>{uiText('停用')}</Button>
      </span> },
    ]} />}
    <ModuleEditorDialog spec={dialog} onClose={() => setDialog(null)} />
  </Card>;
}
