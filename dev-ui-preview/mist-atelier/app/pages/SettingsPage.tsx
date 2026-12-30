import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/**
 * 公司管理：账号、岗位与权限、公司资料、数据访问、通知与记录集中在一处（2026-10-27 合并原公司设置与公司后台；人事管理保留独立页面）。
 * 旧地址（system-settings / admin-panel 及其分区）仍打开本页对应分区；各分区按本人权限出现，服务端照常复核。
 */
import React from 'react';
import { Bell, Bot, Briefcase, History, Landmark, Laptop, ScrollText, ShieldCheck, Stamp, Users, UsersRound } from 'lucide-react';
import { Banner, Button, Card, DataTable, Dialog, EmptyState, Field, FormGrid, FormSection, MistPage, PageHeader, Pagination, Select, SettingRow, Skeleton, Switch, TextInput, VerticalSteps, useToast } from '../../../../components/mist';
import { PageNavigationGuardContext, type PageNavigationGuard } from '../../../../components/mist/pageNavigation';
import type { MistCommand, MistSettings } from '../../../../server/src/shared/mistWorkspace';
import { View } from '../../../../types';
import { useMistSession } from '../runtime/auth';
import { useMistWorkspace } from '../runtime/workspace';
import { useNav } from '../nav';
import { WorkspaceMembers } from './WorkspaceMembers';
import { TeamScopesSection } from './TeamScopesSection';
import { CompanyProfileSection } from './CompanyProfileSection';
import { AdminAccounts, AdminAuditLog, AdminRoles } from './modules/AdminAccounts';
import { AdminApprovalAuthorities } from './modules/AdminApprovalAuthorities';
import { LocalAdminPanel } from './modules/LocalAdminPanel';
import { CompanySealsSection } from './modules/CompanySeals';
import {AgentIdentities} from './AgentIdentities';
import { FailureNotice } from '../runtime/FailureNotice';
import { businessEventText } from './businessNames';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { isRevisionConflictError } from './modules/useRevisionLock';
import { useTablePagination } from './modules/pageKit';

const PAGE_SIZE = 20;
const validRevision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function SettingsUnsavedBridge({ dirty }: { dirty: boolean }) {
  return useUnsavedGuard({ dirty }).dialog;
}

type TextKey = 'workspaceName';
type TextValues = Pick<MistSettings, TextKey>;
type SettingsPatch = Extract<MistCommand, { type: 'settings.update' }>['payload'];
export type CompanySection = 'accounts' | 'jobs' | 'approvals' | 'profile' | 'seals' | 'access' | 'teams' | 'notify' | 'activity' | 'audit' | 'local'|'agents';
const SECTIONS: CompanySection[] = ['accounts', 'jobs', 'approvals', 'profile', 'seals', 'access', 'teams', 'notify', 'activity', 'audit', 'local','agents'];
/** 旧页面与分区地址 → 公司管理分区。 */
export function companySection(view: string, section?: string, id?: string): CompanySection | undefined {
  if (section && (SECTIONS as string[]).includes(section)) return section as CompanySection;
  if (view === 'admin-panel') return ({ roles: 'jobs', approvals: 'approvals', audit: 'audit', profile: 'profile' } as Record<string, CompanySection>)[section ?? ''] ?? 'accounts';
  const mapped = ({ company: 'profile', workspace: 'access', notify: 'notify', activity: 'activity' } as Record<string, CompanySection>)[section ?? ''];
  if (mapped) return mapped;
  if (id) return 'accounts';
  return undefined;
}

export function SettingsPage() {
  useInterfaceLanguage();
  const workspace = useMistWorkspace(), session = useMistSession(), toast = useToast(), nav = useNav();
  const { state, loading, saving, pending } = workspace;
  const [error, setError] = React.useState('');
  const [nameError, setNameError] = React.useState('');
  const validateWorkspaceName = (raw: string) => {
    const length = raw.trim().length;
    return !length || length > 120 ? '公司显示名称须为1至120字' : '';
  };
  React.useEffect(() => {
    const section = nav?.route?.section;
    if (section && ['appearance', 'account', 'security'].includes(section)) nav?.go('account', undefined, { section: section === 'account' ? 'profile' : section });
  }, [nav?.route?.section]);
  const scope = `${session.sessionKey}:${workspace.workspace?.id ?? ''}`, activeScope = React.useRef(scope); activeScope.current = scope;
  const workspaceRef = React.useRef(workspace);
  workspaceRef.current = workspace;
  const readLiveRevision = () => {
    const ws = workspaceRef.current;
    const rawGetter = ws.getLiveRevision?.();
    const fromGetter = validRevision(rawGetter) ? rawGetter : undefined;
    const rawProp = ws.workspace?.revision;
    const fromProp = validRevision(rawProp) ? rawProp : undefined;
    if (fromGetter !== undefined && fromProp !== undefined) return Math.max(fromGetter, fromProp);
    return fromGetter ?? fromProp;
  };
  const currentRevision = readLiveRevision();
  const currentRevisionRef = React.useRef<number | undefined>(undefined);
  currentRevisionRef.current = currentRevision;
  const expectedRevisionRef = React.useRef<number | undefined>(undefined);
  const lastSeenRevisionRef = React.useRef<number | undefined>(undefined);
  const baseWorkspaceNameRef = React.useRef<string | undefined>(state?.settings?.workspaceName);
  const liveWorkspaceNameRef = React.useRef<string | undefined>(state?.settings?.workspaceName);
  liveWorkspaceNameRef.current = state?.settings?.workspaceName;
  const [draft, setDraft] = React.useState<{ scope: string; values: TextValues } | null>(null);
  const dirty = React.useRef<Partial<Record<TextKey, boolean>>>({}), working = React.useRef(false);
  const hasDirtyText = () => Object.values(dirty.current).some(Boolean);
  const latest = React.useRef(draft); latest.current = draft;
  React.useEffect(() => {
    dirty.current = {}; working.current = false;
    expectedRevisionRef.current = undefined;
    lastSeenRevisionRef.current = undefined;
    baseWorkspaceNameRef.current = state?.settings?.workspaceName;
    setError('');
    setNameError('');
    setDraft(state?.settings ? { scope, values: { workspaceName: state.settings.workspaceName } } : null);
  }, [scope]);
  React.useEffect(() => {
    if (!state?.settings) return;
    if (!dirty.current.workspaceName) {
      baseWorkspaceNameRef.current = state.settings.workspaceName;
    }
    // 严格区分 clean sync 与 dirty pin：
    // - clean（无脏文本编辑且无进行中写入）时，随外部 currentRevision 变化（含 undefined）同步更新，避免永久 409 死循环；
    // - dirty 或保存中锁定打开/编辑时刻版本，不被后台推送覆盖。
    // lastSeenRevisionRef 用于防止保存刚返回 receipt.revision 时、React 尚未重渲染导致的旧 workspace.revision 回退覆盖。
    const revisionChanged = currentRevision !== lastSeenRevisionRef.current;
    if (revisionChanged) lastSeenRevisionRef.current = currentRevision;
    if (!hasDirtyText() && !working.current && (revisionChanged || expectedRevisionRef.current === undefined)) {
      expectedRevisionRef.current = currentRevision;
    }
    setDraft(previous => {
      const values = { workspaceName: state.settings.workspaceName };
      if (previous?.scope === scope) for (const key of Object.keys(dirty.current) as TextKey[]) if (dirty.current[key]) values[key] = previous.values[key];
      return { scope, values };
    });
  }, [state?.settings, scope, currentRevision]);
  const settings = state?.settings;
  const values = draft?.scope === scope ? draft.values : settings;
  const access = workspace.workspace?.access, member = !(access?.canManageCompany ?? access?.role !== 'member');
  const busy = loading || saving || !!pending || !!workspace.pendingCreate;
  /** 公司设置写入整个公司库，只有公司管理员（本机空间为所有者）可改；服务端同样拒绝其他成员修改。 */
  const settingsLocked = busy || member;
  const edit = (key: TextKey, value: string) => {
    if (!values) return;
    if (key === 'workspaceName' && !dirty.current.workspaceName) {
      baseWorkspaceNameRef.current = settings?.workspaceName;
    }
    const liveRev = readLiveRevision();
    if (expectedRevisionRef.current === undefined && liveRev !== undefined) {
      expectedRevisionRef.current = liveRev;
      lastSeenRevisionRef.current = liveRev;
    }
    dirty.current[key] = true; setDraft({ scope, values: { ...values, [key]: value } });
    if (key === 'workspaceName' && nameError) setNameError(validateWorkspaceName(value));
  };
  const save = async (patch: SettingsPatch, success?: string) => {
    if (!state || busy || working.current) return false;
    if (patch.workspaceName !== undefined) {
      const invalid = validateWorkspaceName(patch.workspaceName);
      if (invalid) { setNameError(invalid); return false; }
      setNameError('');
    }
    if (expectedRevisionRef.current === undefined && currentRevision !== undefined) {
      expectedRevisionRef.current = currentRevision;
      lastSeenRevisionRef.current = currentRevision;
    }
    const expectedRevision = expectedRevisionRef.current;
    working.current = true; const current = scope; setError('');
    try {
      const receipt = expectedRevision !== undefined
        ? await workspace.run({ type: 'settings.update', payload: patch }, { expectedRevision })
        : await workspace.run({ type: 'settings.update', payload: patch });
      if (activeScope.current !== current) return false;
      for (const key of Object.keys(patch) as Array<keyof SettingsPatch>) {
        if (key in dirty.current) {
          const textKey = key as TextKey;
          const expected = patch[textKey];
          const currentVal = latest.current?.values[textKey];
          if (typeof expected === 'string' && typeof currentVal === 'string' && currentVal.trim() === expected.trim()) {
            delete dirty.current[textKey];
          }
        }
      }
      // 在清理 dirty.current 之后按当前状态更新锁版本：
      // - 回到 clean 态时取 receiptRevision 与最新已知版本的较大值，防飞行期后台推进被旧回执倒退覆盖；
      // - 飞行期继续键入仍处 dirty 态时锚定 receiptRevision，保留并发冲突检测。
      const receiptRevision = validRevision(receipt?.revision) ? receipt.revision : undefined;
      if (!hasDirtyText()) {
        const latestRevision = currentRevisionRef.current;
        if (receiptRevision !== undefined && latestRevision !== undefined) {
          expectedRevisionRef.current = Math.max(receiptRevision, latestRevision);
        } else {
          expectedRevisionRef.current = receiptRevision ?? latestRevision;
        }
      } else {
        expectedRevisionRef.current = receiptRevision;
      }
      if (success) toast(success);
      return true;
    } catch (failure) {
      if (activeScope.current === current) {
        const refreshed = readLiveRevision() ?? currentRevisionRef.current;
        // clean 态即时操作（notify / saveCurrency）失败时同步最新已知版本，避免飞行期间后台推进导致的 409 死锁；
        // dirty 态若触发 409 但后台并未修改公司名称（仅其他业务切片推进），同步刷新锁版本允许一键重试；若公司名称已被他人修改则保持旧锁防静默覆盖。
        if (!hasDirtyText()) {
          expectedRevisionRef.current = refreshed;
          lastSeenRevisionRef.current = refreshed;
        } else if (isRevisionConflictError(failure)) {
          const latestWorkspaceName = workspaceRef.current.state?.settings?.workspaceName ?? liveWorkspaceNameRef.current;
          if (refreshed !== undefined && latestWorkspaceName === baseWorkspaceNameRef.current) {
            expectedRevisionRef.current = refreshed;
            lastSeenRevisionRef.current = refreshed;
          }
        }
        const message = failure instanceof Error ? failure.message : '设置保存失败'; setError(message); toast(message, 'bad');
      }
      return false;
    } finally { if (activeScope.current === current) working.current = false; }
  };
  const saveField = (key: TextKey) => { if (dirty.current[key] && values) void save({ [key]: values[key].trim() }); };
  const finish = () => {
    if (!values) return;
    const patch: Partial<MistSettings> = {};
    for (const key of Object.keys(dirty.current) as TextKey[]) if (dirty.current[key]) patch[key] = values[key].trim();
    if (Object.keys(patch).length) void save(patch, '公司设置已保存'); else toast('当前设置已同步');
  };
  const saveCurrency=(defaultCurrency:string)=>{if(!settings)return;void save({companyProfile:{defaultCurrency}});};
  const notify = (key: keyof MistSettings['notifications'], value: boolean) => settings && void save({ notifications: { [key]: value } });

  const local = !!session.localMode, platformCompany = !!session.user?.platformCompany;
  const manager = !local && session.hasPermission('users:admin');
  const canReadAccounts = !local && (manager || session.hasPermission('users:read'));
  const settingsAccess = platformCompany || session.canAccessView(View.SystemSettings);
  const steps = ([
    canReadAccounts && { id: 'accounts', label: '账号', icon: Users, guideKey: 'admin.section.accounts', guideLabel: uiText('账号') },
    manager && { id: 'jobs', label: '岗位与权限', icon: Briefcase, guideKey: 'admin.section.jobs', guideLabel: uiText('岗位与权限') },
    manager && { id: 'approvals', label: '审批资格', icon: Stamp, guideKey: 'admin.section.approvals', guideLabel: uiText('审批资格') },
    settingsAccess && { id: 'profile', label: '公司资料与单据抬头', icon: Landmark, guideKey: 'admin.section.profile', guideLabel: uiText('公司资料与单据抬头') },
    settingsAccess && !platformCompany && { id: 'seals', label: '印章', icon: Stamp, guideKey: 'admin.section.seals', guideLabel: uiText('印章') },
    settingsAccess && !platformCompany && { id: 'access', label: '数据访问', icon: ShieldCheck },
    !platformCompany && !local && session.hasPermission('hr:write') && { id: 'teams', label: '小组范围', icon: UsersRound },
    !platformCompany&&(session.hasPermission('users:write')||local&&access?.role==='owner')&&{id:'agents',label:'Agent服务',icon:Bot},
    settingsAccess && { id: 'notify', label: '通知', icon: Bell },
    settingsAccess && !member && { id: 'activity', label: '设置记录', icon: History },
    manager && { id: 'audit', label: '审计日志', icon: ScrollText },
    local && { id: 'local', label: '本机设置', icon: Laptop },
  ].filter(Boolean)) as Array<{ id: CompanySection; label: string; icon: typeof Users; guideKey?: string; guideLabel?: string }>;
  const parentRegisterGuard = React.useContext(PageNavigationGuardContext);
  const activeGuardsRef = React.useRef<Array<{ guard: PageNavigationGuard; onConfirmedLeave?: () => void }>>([]);
  const unregisterParentRef = React.useRef<(() => void) | null>(null);
  const bypassParentOnceRef = React.useRef(false);
  const pendingLeaveRef = React.useRef<(() => void) | null>(null);
  const pendingCancelRef = React.useRef<(() => void) | null>(null);
  const [leaveDialogOpen, setLeaveDialogOpen] = React.useState(false);
  const [profileResetKey, setProfileResetKey] = React.useState(0);
  const hasActiveChildGuard = React.useCallback(
    () => activeGuardsRef.current.some(entry => (entry.guard.isActive ? entry.guard.isActive() : true)),
    [],
  );
  const aggregatedGuard = React.useMemo<PageNavigationGuard>(() => {
    const fn = ((proceed: () => void, onCancel?: () => void) => {
      if (bypassParentOnceRef.current || !hasActiveChildGuard()) {
        proceed();
        return;
      }
      pendingLeaveRef.current = proceed;
      pendingCancelRef.current = onCancel ?? null;
      setLeaveDialogOpen(true);
    }) as PageNavigationGuard;
    fn.isActive = () => !bypassParentOnceRef.current && hasActiveChildGuard();
    fn.restore = () => {
      bypassParentOnceRef.current = false;
      for (const entry of activeGuardsRef.current) entry.guard.restore?.();
    };
    return fn;
  }, [hasActiveChildGuard]);
  const syncParentGuard = React.useCallback(() => {
    if (activeGuardsRef.current.length > 0) {
      if (!unregisterParentRef.current && parentRegisterGuard) {
        unregisterParentRef.current = parentRegisterGuard(aggregatedGuard);
      }
    } else if (unregisterParentRef.current) {
      unregisterParentRef.current();
      unregisterParentRef.current = null;
      pendingLeaveRef.current = null;
      pendingCancelRef.current = null;
      setLeaveDialogOpen(false);
    }
  }, [parentRegisterGuard, aggregatedGuard]);
  React.useEffect(() => {
    if (unregisterParentRef.current) {
      unregisterParentRef.current();
      unregisterParentRef.current = null;
    }
    if (activeGuardsRef.current.length > 0 && parentRegisterGuard) {
      unregisterParentRef.current = parentRegisterGuard(aggregatedGuard);
    }
    return () => {
      if (unregisterParentRef.current) {
        unregisterParentRef.current();
        unregisterParentRef.current = null;
      }
    };
  }, [parentRegisterGuard, aggregatedGuard]);
  const stayLeave = React.useCallback(() => {
    const cancel = pendingCancelRef.current;
    pendingLeaveRef.current = null;
    pendingCancelRef.current = null;
    setLeaveDialogOpen(false);
    cancel?.();
  }, []);
  const confirmLeave = React.useCallback(() => {
    const proceed = pendingLeaveRef.current;
    pendingLeaveRef.current = null;
    pendingCancelRef.current = null;
    setLeaveDialogOpen(false);
    const leaves = new Set<() => void>();
    for (const entry of activeGuardsRef.current) {
      if (entry.onConfirmedLeave) leaves.add(entry.onConfirmedLeave);
    }
    for (const fn of leaves) fn();
    bypassParentOnceRef.current = true;
    try {
      proceed?.();
    } finally {
      bypassParentOnceRef.current = false;
    }
  }, []);
  const makeGuardRegistrar = React.useCallback((onConfirmedLeave?: () => void) => (guard: PageNavigationGuard) => {
    const entry = { guard, onConfirmedLeave };
    activeGuardsRef.current.push(entry);
    syncParentGuard();
    return () => {
      activeGuardsRef.current = activeGuardsRef.current.filter(item => item !== entry);
      syncParentGuard();
    };
  }, [syncParentGuard]);
  const registerSectionGuard = React.useMemo(() => makeGuardRegistrar(), [makeGuardRegistrar]);
  const settingsRef = React.useRef(state?.settings);
  settingsRef.current = state?.settings;
  const resetWorkspaceName = React.useCallback(() => {
    delete dirty.current.workspaceName;
    expectedRevisionRef.current = currentRevisionRef.current;
    lastSeenRevisionRef.current = currentRevisionRef.current;
    setError('');
    setNameError('');
    setDraft(settingsRef.current ? { scope: activeScope.current, values: { workspaceName: settingsRef.current.workspaceName } } : null);
  }, []);
  const registerProfileGuard = React.useMemo(
    () => makeGuardRegistrar(() => {
      setProfileResetKey(key => key + 1);
      resetWorkspaceName();
    }),
    [makeGuardRegistrar, resetWorkspaceName],
  );
  const requested = companySection(nav?.route?.view ?? '', nav?.route?.section, nav?.route?.id);
  const [chosen, setChosen] = React.useState<CompanySection | undefined>(requested);
  const syncedRouteRef = React.useRef(nav?.route);
  const syncedRequestedRef = React.useRef(requested);
  React.useEffect(() => {
    if (syncedRouteRef.current === nav?.route && syncedRequestedRef.current === requested) return;
    syncedRouteRef.current = nav?.route;
    syncedRequestedRef.current = requested;
    setChosen(requested);
  }, [nav?.route, requested]);
  const sec: CompanySection | undefined = steps.find(step => step.id === chosen)?.id ?? steps[0]?.id;
  const selectSection = (next: CompanySection) => {
    if (next === sec) return;
    const apply = () => {
      setChosen(next);
      if (nav?.go) nav.go(nav.route?.view || 'company-settings', undefined, { section: next });
    };
    if (hasActiveChildGuard()) {
      aggregatedGuard(apply);
      return;
    }
    apply();
  };
  const workspaceSection = sec === 'profile' || sec === 'access' || sec === 'teams' || sec === 'notify' || sec === 'activity';
  const showsWorkspaceError = workspaceSection || sec === 'seals' || sec === 'accounts' || sec === 'agents' || sec === 'local';
  const displayError = (workspaceSection ? error : '') || (showsWorkspaceError ? workspace.error : '');
  const workspaceNameDirty = !member && !!settings && !workspace.pending && !workspace.pendingCreate && draft?.scope === scope && (draft.values.workspaceName ?? '').trim() !== (settings.workspaceName ?? '').trim();
  const activityEvents = React.useMemo(
    () => (sec === 'activity' ? state?.events.filter(item => item.entityType === 'settings') ?? [] : []),
    [sec, state?.events],
  );
  const activityPagination = useTablePagination(activityEvents.length, scope, PAGE_SIZE);

  return (
    <MistPage>
      <PageHeader title={uiText("公司管理")} />
      {displayError && <FailureNotice title="设置未完成" detail={displayError} retry={() => { setError(''); if (!working.current && (!hasDirtyText() || liveWorkspaceNameRef.current === baseWorkspaceNameRef.current)) { const refreshed = readLiveRevision() ?? currentRevisionRef.current; expectedRevisionRef.current = refreshed; lastSeenRevisionRef.current = refreshed; } void workspace.refresh(); }} retryLabel="重新读取" />}
      {!sec ? <Banner variant="status" tone="neutral" title={uiText("当前账号没有公司管理权限")} /> : <PageNavigationGuardContext.Provider value={registerSectionGuard}><div className="mist-wizard">
        <VerticalSteps mode="page" ariaLabel="设置分区" current={sec} onSelect={id => selectSection(id as CompanySection)} steps={steps} />
        <div className="mist-col" style={{ minWidth: 0 }}>
          {sec === 'accounts' && <AdminAccounts />}
          {sec === 'jobs' && <AdminRoles />}
          {sec==='agents'&&<Card><FormSection title={uiText('Agent服务身份')}><AgentIdentities management/></FormSection></Card>}
          {sec === 'approvals' && <AdminApprovalAuthorities />}
          {sec === 'audit' && <AdminAuditLog />}
          {sec === 'local' && <LocalAdminPanel embedded />}
          {sec === 'seals' && <Card><CompanySealsSection canManage={!member} /></Card>}
          {workspaceSection && <Card>
            {!settings || !values ? <div className="mist-col" style={{ gap: 12, padding: '12px 0', maxWidth: 680 }} role="status" aria-busy="true" aria-label={uiText('正在读取设置')}><Skeleton height={18} width="36%" /><Skeleton height={12} /><Skeleton height={12} width="72%" /></div> : <>
            {member && sec === 'notify' && <Banner variant="status" tone="neutral" title={uiText("公司设置由管理人员维护")}>{uiText("这些设置作用于整个公司，当前账号只能查看。")}</Banner>}
            {sec === 'profile' && <FormSection title={uiText("公司基本设置")}>
            <FormGrid><Field label={uiText("名称")} required error={nameError || undefined}><TextInput aria-label={uiText("公司显示名称")} data-ai-sensitive="true" required maxLength={120} aria-invalid={nameError ? true : undefined} value={values.workspaceName} disabled={settingsLocked} onChange={event => edit('workspaceName', event.target.value)} onBlur={() => saveField('workspaceName')} /></Field><Field label={uiText("默认币种")} hint={uiText("用于新建资料；客户与来源单据的币种优先")}><Select aria-label={uiText("默认币种")} data-ai-sensitive="true" disabled={settingsLocked} value={settings.companyProfile?.defaultCurrency||'USD'} options={[...new Set(['USD','EUR','CNY','GBP','HKD',settings.companyProfile?.defaultCurrency||'USD'])]} onChange={event=>saveCurrency(event.target.value)} /></Field>
            </FormGrid>
            </FormSection>}
            {sec === 'activity' && <FormSection title={uiText("公司设置变更记录")}>
            <DataTable ariaLabel={uiText("公司设置变更记录")} minWidth={560} rows={activityEvents.slice(activityPagination.start, activityPagination.end)} rowKey={item=>item.id} columns={[{key:'time',header:'时间',render:item=>{const dt=new Date(item.at);return Number.isFinite(dt.getTime())?dt.toLocaleString(interfaceLocale(),{timeZone:'Asia/Shanghai',hour12:false}):'—';}},{key:'actor',header:'操作人',render:item=><span>{item.actor}</span>},{key:'text',header:'变更内容',render:item=>{const formatted=businessEventText(item.text);return <span>{formatted!==item.text?uiText(formatted):formatted}</span>;}}]} empty={<EmptyState title={uiText("暂无设置变更记录")} description={uiText("之后保存的公司设置将记录在这里。")} compact/>} footer={activityPagination.pages > 1 ? <Pagination page={activityPagination.page} pages={activityPagination.pages} onChange={activityPagination.setPage} /> : undefined}/>
          </FormSection>}
            {sec === 'notify' && <FormSection title={uiText("通知")}>
            <SettingRow title={uiText("QC 报告回传")} control={<Switch ariaLabel={uiText("QC 报告回传")} data-ai-sensitive="true" checked={settings.notifications.qc} disabled={settingsLocked} onChange={value => notify('qc', value)} />} />
            <SettingRow title={uiText("出运准备提醒")} control={<Switch ariaLabel={uiText("出运准备提醒")} data-ai-sensitive="true" checked={settings.notifications.shipping} disabled={settingsLocked} onChange={value => notify('shipping', value)} />} />
            <SettingRow title={uiText("小竹主动建议")} control={<Switch ariaLabel={uiText("小竹主动建议")} data-ai-sensitive="true" checked={settings.notifications.suggestions} disabled={settingsLocked} onChange={value => notify('suggestions', value)} />} />
            <SettingRow title={uiText("站内每日摘要")} control={<Switch ariaLabel={uiText("站内每日摘要")} data-ai-sensitive="true" checked={settings.notifications.digest} disabled={settingsLocked} onChange={value => notify('digest', value)} />} />
          </FormSection>}
            {sec === 'access' && <WorkspaceMembers busy={busy} />}
            {sec === 'teams' && <TeamScopesSection key={nav?.route?.id || 'all'} canEdit={session.hasPermission('hr:write')} initialTeamId={nav?.route?.id} onReturnToTeam={nav?.route?.id && (!session.canAccessView || session.canAccessView(View.HR)) ? teamId => nav.go('hr', teamId, { section: 'teams' }) : undefined} />}
            {/* 常驻挂载：在分区间切换不丢公司资料草稿；保存按钮在其自身吸底栏。 */}
            <div hidden={sec !== 'profile'}><PageNavigationGuardContext.Provider value={registerProfileGuard}><SettingsUnsavedBridge dirty={workspaceNameDirty} /><CompanyProfileSection key={profileResetKey} member={member} active={sec === 'profile'} /></PageNavigationGuardContext.Provider></div>
            </>}
          </Card>}
        </div>
      </div></PageNavigationGuardContext.Provider>}
      <Dialog
        open={leaveDialogOpen}
        onClose={stayLeave}
        title={uiText('离开此页面？')}
        description={uiText('当前未保存的填写内容将会丢失')}
        footer={
          <>
            <Button variant="quiet" data-ai-guide="unsaved.stay" data-ai-guide-label={uiText('继续编辑')} onClick={stayLeave}>{uiText('继续编辑')}</Button>
            <Button variant="danger" data-ai-guide="unsaved.discard" data-ai-guide-label={uiText('放弃更改离开')} onClick={confirmLeave}>{uiText('放弃更改离开')}</Button>
          </>
        }
      />
    </MistPage>
  );
}
