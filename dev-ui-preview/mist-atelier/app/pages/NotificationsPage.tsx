import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/** 通知中心（菜单外，从顶栏通知抽屉进入）：未读 / 全部、按类型筛选、全部已读、直达对象；订阅设置跳到设置 · 通知。
 *  通知来自本公司的业务记录；按当前账号可查看的模块和已开启的通知类别显示，不发送邮件或外部消息。 */
import React from 'react';
import { ArrowUpRight, CheckCheck, Settings2 } from 'lucide-react';
import { Banner, Button, Card, DataTable, EmptyState, MistPage, ObjectCell, PageHeader, Pagination, Pill, SearchField, Segmented, Tabs, Toolbar, useToast, type Column, type Tone } from '../../../../components/mist';
import type { MistNotification } from '../../../../server/src/shared/mistWorkspace';
import type { View } from '../../../../types';
import { useNav } from '../nav';
import { useMistSession } from '../runtime/auth';
import { useMistWorkspace, type MistCommandRecovery } from '../runtime/workspace';
import { notificationPermissionView,visibleMistNotifications } from '../runtime/notificationPreferences';
import { openMistNotice, opensOriginalAgentTask, readAllMistNotices } from '../runtime/agentTaskNotices';
import { canOpenCompanyAdmin, canOpenMistView } from '../routeAccess';
import { FailureNotice } from '../runtime/FailureNotice';

export type NotificationTab = 'unread' | 'all';
type Category = NonNullable<MistNotification['category']>;
export const NOTIFICATION_CATEGORY_LABEL: Record<Category, string> = { qc: 'QC 报告', shipping: '出运', suggestion: '小竹建议', general: '工作' };
const PAGE_SIZE = 20;
const TONE: Record<Category, Tone> = { qc: 'accent', shipping: 'ok', suggestion: 'neutral', general: 'neutral' };
const category = (n: MistNotification): Category => n.category ?? 'general';
const when = (at: string) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? at : d.toLocaleString(interfaceLocale(), { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }); };

export function notificationRows(rows: Array<MistNotification & { searchText?: string }>, tab: NotificationTab, kind: 'all' | Category, query: string) {
  const q = query.trim().toLowerCase();
  return rows.filter(n => (tab === 'all' || !n.readAt) && (kind === 'all' || category(n) === kind) && (!q || (n.searchText !== undefined ? n.searchText : (n.title + ' ' + n.detail)).toLowerCase().includes(q)))
    .slice().sort((a, b) => b.at.localeCompare(a.at));
}

export function NotificationsPage() {
  useInterfaceLanguage();
  const workspace = useMistWorkspace(), session = useMistSession(), { route, go } = useNav(), toast = useToast(), state = workspace.state;
  const scopeKey = `${session.sessionKey}:${workspace.workspace?.id ?? ''}`;
  const alive = React.useRef(true);
  const activeScope = React.useRef(scopeKey);
  const busyRef = React.useRef(false);
  const lockTokenRef = React.useRef<symbol | null>(null);
  if (activeScope.current !== scopeKey) {
    activeScope.current = scopeKey;
    busyRef.current = false;
    lockTokenRef.current = null;
  }
  React.useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const tab: NotificationTab = route.section === 'all' ? 'all' : 'unread';
  const [kind, setKind] = React.useState<'all' | Category>('all'), [query, setQuery] = React.useState(''), [error, setError] = React.useState('');
  const [failedCommand, setFailedCommand] = React.useState<Omit<MistCommandRecovery, 'revision'> | null>(null);
  const prevResetScopeRef = React.useRef(scopeKey);
  React.useEffect(() => {
    if (prevResetScopeRef.current === scopeKey) return;
    prevResetScopeRef.current = scopeKey;
    setKind('all');
    setQuery('');
    setError('');
    setFailedCommand(null);
  }, [scopeKey]);
  const recovered = workspace.commandRecovery;
  // An acknowledgement settles only the failed read which produced this notice.
  React.useEffect(() => {
    if (failedCommand && recovered && failedCommand.requestId === recovered.requestId
      && failedCommand.workspaceId === recovered.workspaceId && failedCommand.actorId === recovered.actorId
      && recovered.workspaceId === workspace.workspace?.id && recovered.actorId === session.user?.id) {
      setError(''); setFailedCommand(null);
    }
  }, [failedCommand, recovered, workspace.workspace?.id, session.user?.id]);
  const hiddenSectionKeys = React.useMemo(() => new Set(workspace.workspace?.access?.hidden?.map(section => section.key) ?? []), [workspace.workspace?.access?.hidden]);
  const visible = visibleMistNotifications(state, view => session.canAccessView(view as View), workspace.agentTaskNotices?.items, {
    me: session.user?.id ?? '',
    can: permission => session.hasPermission(permission),
    canReadCustomers: session.hasPermission('relations:read'),
    canReadSuppliers: session.hasPermission('suppliers:read'),
    hiddenSections: hiddenSectionKeys,
  });
  const unread = visible.filter(n => !n.readAt).length;
  const shown = notificationRows(visible, tab, kind, query);
  const [page, setPage] = React.useState(1);
  const pageFilterKey = `${scopeKey}\0${tab}\0${kind}\0${query}`;
  const prevPageFilterKeyRef = React.useRef(pageFilterKey);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE)), currentPage = Math.min(page, pages), pagedShown = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  React.useEffect(() => {
    if (prevPageFilterKeyRef.current !== pageFilterKey) {
      prevPageFilterKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const kinds = (Object.keys(NOTIFICATION_CATEGORY_LABEL) as Category[]).filter(c => visible.some(n => category(n) === c));
  const isEn = interfaceLocale() === 'en-US';
  const prefs = state?.settings.notifications, off = prefs ? [!prefs.qc && uiText('QC 报告回传'), !prefs.shipping && uiText('出运准备提醒'), !prefs.suggestions && uiText('小竹主动建议')].filter(Boolean) as string[] : [];
  const busy = workspace.saving || !!workspace.pending || !!workspace.pendingCreate || !!workspace.agentTaskNotices?.reading;
  const clearFailure = () => { setError(''); setFailedCommand(null); };
  const report = (failure: unknown) => {
    const message = failure instanceof Error ? failure.message : '操作未完成，请重试';
    const pending = failure && typeof failure === 'object' ? (failure as { mistPendingCommand?: Partial<MistCommandRecovery> }).mistPendingCommand : undefined;
    setFailedCommand(pending && typeof pending.requestId === 'string' && pending.requestId && typeof pending.workspaceId === 'string' && pending.workspaceId && typeof pending.actorId === 'string' && pending.actorId
      ? { requestId: pending.requestId, workspaceId: pending.workspaceId, actorId: pending.actorId } : null);
    setError(message); toast(message, 'bad');
  };
  const canOpenTarget = (target: MistNotification['target']) => {
    if (!target?.view) return false;
    if (!session.canAccessView(notificationPermissionView(target.view) as View)) return false;
    if (target.section === 'agent-proposal') {
      const me = session.user?.id;
      return Boolean(
        target.id
        && (state?.agentProposals ?? []).some(p => p.id === target.id && p.state === 'pending' && (!(p as { ownerId?: string }).ownerId || !me || (p as { ownerId?: string }).ownerId === me))
        && canOpenMistView(
          { view: target.view },
          {
            canAccessView: session.canAccessView,
            hasPermission: session.hasPermission,
            platformOperator: session.user?.platformRole === 'platform_admin',
            platformCompany: Boolean(session.user?.platformCompany),
            hiddenSections: hiddenSectionKeys,
          },
          false,
        ),
      );
    }
    return canOpenMistView(
      target,
      {
        canAccessView: session.canAccessView,
        hasPermission: session.hasPermission,
        platformOperator: session.user?.platformRole === 'platform_admin',
        platformCompany: Boolean(session.user?.platformCompany),
        hiddenSections: hiddenSectionKeys,
      },
      false,
    );
  };
  const canOpen = (n: MistNotification) => canOpenTarget(n.target);
  const open = (n: MistNotification) => {
    if (!canOpen(n) || busyRef.current || (busy && !opensOriginalAgentTask(n))) return;
    const token = Symbol('notice-open'), bound = scopeKey;
    busyRef.current = true; lockTokenRef.current = token;
    clearFailure();
    void openMistNotice(workspace, n, target => {
      if (alive.current && activeScope.current === bound && canOpenTarget(target)) go(target.view, target.id, target);
    }).catch(failure => {
      if (alive.current && activeScope.current === bound) report(failure);
    }).finally(() => {
      if (lockTokenRef.current === token) { lockTokenRef.current = null; busyRef.current = false; }
    });
  };
  const readAll = () => {
    if (busy || busyRef.current || !unread) return;
    const token = Symbol('notice-read-all'), bound = scopeKey;
    busyRef.current = true; lockTokenRef.current = token;
    clearFailure();
    void readAllMistNotices(workspace, visible)
      .then(() => { if (alive.current && activeScope.current === bound) toast('已全部标为已读'); })
      .catch(failure => { if (alive.current && activeScope.current === bound) report(failure); })
      .finally(() => {
        if (lockTokenRef.current === token) { lockTokenRef.current = null; busyRef.current = false; }
      });
  };
  const canConfigureNotifications = canOpenCompanyAdmin(view => session.canAccessView(view));
  const columns: Column<MistNotification>[] = [
    { key: 'title', header: '通知', width: 'minmax(240px,3fr)', render: n => { const t = when(n.at); const title = uiText(n.title); return <><ObjectCell name={n.readAt ? title : <strong>{title}</strong>} meta={uiText(n.detail)} /><span className="mist-cell-sm-label mist-muted"><time className="mist-num" dateTime={n.at} title={t}>{t}</time></span></>; } },
    { key: 'kind', header: '类型', width: '104px', hideOnMobile: true, render: n => <Pill tone={TONE[category(n)]}>{uiText(NOTIFICATION_CATEGORY_LABEL[category(n)])}</Pill> },
    { key: 'at', header: '时间', width: '120px', hideOnMobile: true, render: n => { const t = when(n.at); return <time className="mist-num" dateTime={n.at} title={t}>{t}</time>; } },
    { key: 'state', header: '状态', width: '88px', render: n => <Pill tone={n.readAt ? 'neutral' : 'warn'}>{uiText(n.readAt ? '已读' : '未读')}</Pill> },
    { key: 'open', header: '', width: '96px', render: n => <Button size="sm" variant="quiet" iconRight={ArrowUpRight} disabled={!canOpen(n)||(busy&&!opensOriginalAgentTask(n))} title={canOpen(n) ? undefined : uiText('当前账号没有该对象的查看权限')} onClick={event => { event.stopPropagation(); open(n); }}>{uiText(canOpen(n) ? '打开' : '无权限')}</Button> },
  ];
  return <MistPage>
    <style>{`[data-notifications-table] .mist-table[data-fit="stack"] .mist-cell-sm-label { display: block; font-size: 12px; }`}</style>
    <PageHeader eyebrow={uiText("我的事务 · 通知")} title={uiText("通知中心")}
      actions={<>{canConfigureNotifications && <Button icon={Settings2} onClick={() => go('settings', undefined, { section: 'notify' })}>{uiText("通知订阅")}</Button>}
        <Button variant="primary" icon={CheckCheck} disabled={busy || !unread} loading={workspace.saving} data-ai-sensitive="true" onClick={readAll}>{uiText("全部标为已读")}</Button></>} />
    {error && <FailureNotice title="通知操作未完成" detail={error} retry={clearFailure} retryLabel="知道了" />}
    {workspace.agentTaskNotices?.error && <FailureNotice title={uiText("Agent 通知读取失败")} detail={workspace.agentTaskNotices.error} retry={() => void workspace.agentTaskNotices?.refresh()} retryLabel="重新加载" />}
    {!!off.length && <Banner variant="status" tone="neutral" title={ui`已关闭：${off.join(isEn ? ', ' : '、')}`} actions={canConfigureNotifications ? <Button size="sm" onClick={() => go('settings', undefined, { section: 'notify' })}>{uiText("去设置")}</Button> : undefined}>{uiText("这些类别的通知不在这里显示，重新开启后会恢复显示。")}</Banner>}
    <Tabs<NotificationTab> value={tab} onChange={next => go('notifications', undefined, { section: next })} options={[{ value: 'unread', label: '未读', count: unread }, { value: 'all', label: '全部', count: visible.length }]} />
    <Toolbar right={kinds.length > 1 ? <Segmented<'all' | Category> ariaLabel={uiText("通知类型")} value={kind} onChange={setKind} options={[{ value: 'all', label: '全部' }, ...kinds.map(c => ({ value: c, label: NOTIFICATION_CATEGORY_LABEL[c] }))]} /> : undefined}>
      <SearchField value={query} onChange={setQuery} placeholder={uiText("搜索通知标题或内容")} />
    </Toolbar>
    <Card><div data-notifications-table><DataTable ariaLabel={uiText("通知")} rows={pagedShown} columns={columns} loading={!state && workspace.loading} rowKey={n => n.id} onRowClick={n => { if (canOpen(n)) open(n); }}
      empty={<EmptyState title={uiText(query || kind !== 'all' ? '没有符合条件的通知' : tab === 'unread' ? '没有未读通知' : '暂无通知')}
        action={query || kind !== 'all' ? <Button onClick={() => { setQuery(''); setKind('all'); }}>{uiText("清除筛选")}</Button> : tab === 'unread' && visible.length ? <Button onClick={() => go('notifications', undefined, { section: 'all' })}>{uiText("查看全部")}</Button> : undefined} />}
      footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></div></Card>
  </MistPage>;
}
