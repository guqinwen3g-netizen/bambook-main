import { LoadingRows } from '../../PageLoading';
import { useNav } from '../../nav';
import { permissionLabel } from '../../runtime/permissionLabels';
import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 管理后台 · 账号：公司成员身份只在这里新建或经注册审批产生（2026-10-08 决定）；岗位即权限角色，每人一个岗位，岗位权限仅老板可调整（2026-10-16 起），审计只读。 */
import React from 'react';
import { Download, KeyRound, Pencil, Plus, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { View } from '../../../../../types';
import { Banner, Button, Card, CardHeader, Checkbox, DataTable, Dialog, Drawer, EmptyState, Field, FormGrid, KeyValue, Mono, Pagination, Pill, Select, sortTableRows, TextArea, TextInput, Toolbar, useToast, type Column, type DataTableSort } from '../../../../../components/mist';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { useMistSession } from '../../runtime/auth';
import { useMistWorkspace } from '../../runtime/workspace';
import { businessToday } from '../../runtime/businessClock';
import { downloadGeneratedBlob, flushPendingDownloadBlobs, sanitizeExportFilename } from '../../runtime/exportRequests';
import { ACCOUNT_STATUS, departmentOptions, organizationApi, type AccountInvitation, type AdminAccount, type AdminRole, type AuditLogRow, type OrgDepartment, type OrgTeam } from '../../runtime/organization';
import { passwordOk } from '../../runtime/passwordRule';
import { JOB_TEMPLATES } from '../../runtime/jobPermissions';
import { JobPermissionEditor, jobSummary } from './JobPermissionEditor';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useUnsavedGuard } from './useUnsavedGuard';
import { isRevisionConflictError } from './useRevisionLock';
import { useTablePagination } from './pageKit';

const SUPER_ADMIN = new Set(['role-super-admin', '老板', '超级管理员', 'SuperAdmin', 'super-admin']);
const isSuperAdmin = (role: AdminRole) => SUPER_ADMIN.has(role.id.split('@')[0]) || SUPER_ADMIN.has(role.name);
const when = (at: string | null | undefined) => {
  if (!at) return '—';
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString(interfaceLocale(), {timeZone:'Asia/Shanghai', hour12: false }) : '—';
};
const message = (e: unknown, fallback: string) => e instanceof Error ? e.message : fallback;
type NoticeText = { text: string; dynamic: boolean };
const errorNotice = (e: unknown, fallback: string): NoticeText =>
  e instanceof Error && e.message
    ? { text: e.message, dynamic: true }
    : { text: fallback, dynamic: false };
const staticNotice = (text: string): NoticeText => ({ text, dynamic: false });
const renderNotice = (notice: NoticeText) => <span>{notice.dynamic ? notice.text : uiText(notice.text)}</span>;

type Directory = { users: AdminAccount[]; departments: OrgDepartment[]; roles: AdminRole[]; teams: OrgTeam[]; canAppointInitialGeneralManager: boolean };
function useDirectory() {
  const session = useMistSession();
  const [data, setData] = React.useState<Directory | null>(null), [loading, setLoading] = React.useState(true), [error, setError] = React.useState(''), [teamsError, setTeamsError] = React.useState('');
  const serial = React.useRef(0);
  const loadAbortRef = React.useRef<AbortController | null>(null);
  const canAdminAccounts = session.hasPermission('users:admin');
  const canReadTeams = session.hasPermission('hr:write') || session.hasPermission('hr:read');
  const load = React.useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const run = ++serial.current; setLoading(true); setError(''); setTeamsError('');
    try {
      let nextTeamsError = '';
      const [accounts, roles, teamRes] = await Promise.all([
        organizationApi.listAccounts(controller.signal),
        canAdminAccounts ? organizationApi.listRoles(controller.signal) : Promise.resolve({ roles: [] as AdminRole[] }),
        canReadTeams ? organizationApi.teams(controller.signal).catch(e => { nextTeamsError = message(e, '小组信息读取失败'); return { teams: [] as OrgTeam[] }; }) : Promise.resolve({ teams: [] as OrgTeam[] }),
      ]);
      if (run === serial.current && !controller.signal.aborted) {
        setTeamsError(nextTeamsError);
        setData({ users: accounts.users ?? [], departments: accounts.departments ?? [], roles: roles.roles ?? [], teams: teamRes.teams ?? [], canAppointInitialGeneralManager: accounts.capabilities?.canAppointInitialGeneralManager === true });
      }
    }
    catch (e) { if (run === serial.current && !controller.signal.aborted) setError(message(e, '账号读取失败')); }
    finally {
      if (loadAbortRef.current === controller) loadAbortRef.current = null;
      if (run === serial.current && !controller.signal.aborted) setLoading(false);
    }
  }, [canAdminAccounts, canReadTeams]);
  React.useEffect(() => { setData(null); setTeamsError(''); void load(); return () => { serial.current++; loadAbortRef.current?.abort(); loadAbortRef.current = null; }; }, [session.sessionKey, load]);
  return { data, loading, error, teamsError, load };
}

type RoleLayer = 'company' | 'shared' | 'business' | 'custom';
const ROLE_LAYER_LABEL: Record<RoleLayer, string> = { company: '公司级', shared: '共享职能', business: '业务线', custom: '自定义' };
const ROLE_LAYER_ORDER: Record<RoleLayer, number> = { company: 0, shared: 1, business: 2, custom: 3 };
const ROLE_LAYER_TONE: Record<RoleLayer, 'accent' | 'ok' | 'neutral'> = { company: 'accent', shared: 'ok', business: 'neutral', custom: 'neutral' };
const RETIRED_SYSTEM_ROLES = new Set(['role-admin', 'role-sales-manager']);
function isRetiredSystemRole(role?: { id?: string; code?: string | null }): boolean {
  const key = role?.code || role?.id?.split('@')[0] || '';
  return RETIRED_SYSTEM_ROLES.has(key);
}
function roleLayer(role?: { id?: string; code?: string | null }): RoleLayer {
  const key = role?.code || role?.id?.split('@')[0] || '';
  if (key === 'role-super-admin' || key === 'role-admin') return 'company';
  if (key === 'role-finance' || key === 'role-logistics' || key === 'role-qc') return 'shared';
  if (key === 'role-sales' || key === 'role-sales-manager') return 'business';
  return 'custom';
}
function departmentOptionalForRole(role?: { id?: string; code?: string | null }): boolean {
  const layer = roleLayer(role);
  return layer === 'company' || layer === 'shared';
}
function departmentHintForRole(role?: AdminRole): string | undefined {
  if (!role) return undefined;
  const layer = roleLayer(role);
  if (layer === 'company') return '公司级岗位可归属公司顶层（无需绑定具体业务部）；如需主抓某条线，仅作组织挂靠。';
  if (layer === 'shared') return '跨部门共享职能，可归属公司顶层或挂靠对应职能部门。';
  if (layer === 'business') return '按任职部门划分业务线；设为部门负责人后自动获得主管审批与本部门全视野。';
  return undefined;
}
function dataScopePreview(args: { role?: AdminRole; userId?: string; departmentName?: string | null; departments: OrgDepartment[]; teamNames: string[]; isDepartmentHead?: boolean }): string {
  const layer = roleLayer(args.role);
  if (layer === 'company') return uiText('全公司业务（公司级总览与管理）');
  if (layer === 'shared') return uiText('全公司相关业务（跨部门共享职能）');
  const led = args.isDepartmentHead !== undefined
    ? (args.isDepartmentHead && args.departmentName ? [args.departmentName] : [])
    : (args.userId ? args.departments.filter(d => d.parentId && d.headId === args.userId).map(d => d.name) : []);
  const sep = interfaceLocale() === 'en-US' ? ', ' : '、';
  const parts: string[] = [];
  if (led.length) parts.push(ui`整个「${led.join(sep)}」及下级部门（部门主管自动派生审批与管理权限）`);
  else if (args.role && (args.role.id.split('@')[0] === 'role-sales-manager') && args.departmentName) parts.push(ui`本人及「${args.departmentName}」业务线`);
  else parts.push(uiText('本人负责的业务'));
  if (args.teamNames.length) parts.push(ui`小组（${args.teamNames.join(sep)}）`);
  return parts.join(' + ');
}

/** 岗位单选：只呈现纯粹的职能岗位（总经理 / 财务 / QC / 后勤 / 业务员 / 自定义）；已退役的“领导 / 销售主管”仅对存量已绑定账号兼容保留。 */
function JobSelect({ roles, value, onChange, owner, disabled }: { roles: AdminRole[]; value: string[]; onChange: (v: string[]) => void; owner: boolean; disabled?: boolean }) {
  const options = roles
    .filter(role => (owner || !isSuperAdmin(role) || value.includes(role.id)) && (!isRetiredSystemRole(role) || value.includes(role.id)))
    .sort((a, b) => Number(isRetiredSystemRole(a)) - Number(isRetiredSystemRole(b)) || ROLE_LAYER_ORDER[roleLayer(a)] - ROLE_LAYER_ORDER[roleLayer(b)])
    .map(role => ({
      value: role.id,
      label: isRetiredSystemRole(role)
        ? (interfaceLocale() === 'en-US' ? `${role.name} (Legacy role)` : `${role.name}（历史岗位，建议切换）`)
        : `${uiText(ROLE_LAYER_LABEL[roleLayer(role)])} · ${role.name}`,
      preserveLabel: true,
    }));
  return <Select aria-label={uiText("岗位")} value={value[0] ?? ''} disabled={disabled} placeholder={uiText("选择岗位")} onChange={e => onChange(e.target.value ? [e.target.value] : [])} options={options} />;
}

type Form = { mode: 'create' | 'approve' | 'edit'; account?: AdminAccount; displayName: string; email: string; deliveryMode: 'password' | 'invite'; password: string; departmentId: string; isDepartmentHead: boolean; roles: string[]; teamIds: string[]; originalTeamIds: string[]; grant: boolean };
function blank(): Form { return { mode: 'create', displayName: '', email: '', deliveryMode: 'password', password: '', departmentId: '', isDepartmentHead: false, roles: [], teamIds: [], originalTeamIds: [], grant: true }; }
function formSnapshot(f: Form): string {
  return stableJson({
    mode: f.mode,
    accountId: f.account?.id ?? null,
    displayName: f.displayName,
    email: f.email,
    deliveryMode: f.deliveryMode,
    password: f.password,
    departmentId: f.departmentId,
    isDepartmentHead: f.isDepartmentHead,
    roles: [...f.roles].sort(),
    teamIds: [...f.teamIds].sort(),
    grant: f.grant,
  });
}

const ACCOUNT_SORT_COLS: Array<Pick<Column<AdminAccount>, 'key' | 'sortValue'>> = [
  { key: 'name', sortValue: u => u.displayName },
  { key: 'login', sortValue: u => u.lastLoginAt ?? '' },
];
type RevisionToken = { scope: string; epoch: number; expectedRevision: number | undefined };
const validRevision = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export function AdminAccounts() {
  const locale = useInterfaceLanguage();
  const colonSep = locale === 'en-US' ? ': ' : '：';
  const semiSep = locale === 'en-US' ? '; ' : '；';
  const listSep = locale === 'en-US' ? ', ' : '、';
  const session = useMistSession(), workspace = useMistWorkspace(), toast = useToast(), { route, go } = useNav();
  const workspaceRef = React.useRef(workspace);
  workspaceRef.current = workspace;
  const { data, loading, error, teamsError, load } = useDirectory();
  const owner = session.hasRole('owner'), canAdminAccounts = session.hasPermission('users:admin'), canOpenHr = !session.canAccessView || session.canAccessView(View.HR), hrRead = session.hasPermission('hr:read') || session.hasPermission('hr:write'), hrWrite = session.hasPermission('hr:write');
  const [query, setQuery] = React.useState(''), [status, setStatus] = React.useState('');
  const [selected, setSelected] = React.useState<string | null>(null), [form, setForm] = React.useState<Form | null>(null);
  const [initialFormSnapshot, setInitialFormSnapshot] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false), [formError, setFormError] = React.useState<NoticeText | null>(null);
  const [confirmInitialManager, setConfirmInitialManager] = React.useState(false);
  const submitLock = React.useRef(false);
  const scopeKey = `${session.sessionKey ?? ''}\0${session.user?.id ?? ''}\0${session.user?.companyId ?? ''}\0${workspace.workspace?.id ?? ''}`;
  const renderedRevision = validRevision(workspace.workspace?.revision);
  const scopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const formRevisionRef = React.useRef<RevisionToken | null>(null);
  const captureRevision = React.useCallback((): RevisionToken => {
    const fromGetter = validRevision(workspaceRef.current.getLiveRevision?.());
    const fromProp = renderedRevisionRef.current;
    const live = fromGetter !== undefined && fromProp !== undefined ? Math.max(fromGetter, fromProp) : (fromGetter ?? fromProp);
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
  }, []);
  const isTokenCurrent = React.useCallback((token: RevisionToken) =>
    mountedRef.current && scopeRef.current === token.scope && scopeEpochRef.current === token.epoch, []);
  const runWithLock = async (
    executor: NonNullable<typeof workspace.run>,
    command: Parameters<NonNullable<typeof workspace.run>>[0],
    token: RevisionToken,
  ) => {
    const consumed = consumedRevisionRef.current;
    const effectiveRevision =
      token.expectedRevision !== undefined && (consumed === undefined || token.expectedRevision > consumed)
        ? token.expectedRevision
        : undefined;
    let receipt: Awaited<ReturnType<NonNullable<typeof workspace.run>>>;
    try {
      receipt = effectiveRevision !== undefined
        ? await executor(command, { expectedRevision: effectiveRevision })
        : await executor(command);
    } catch (err) {
      if (isTokenCurrent(token) && isRevisionConflictError(err)) {
        consumedRevisionRef.current = undefined;
        const refreshed = captureRevision().expectedRevision;
        if (refreshed !== undefined) {
          token.expectedRevision = refreshed;
          if (formRevisionRef.current && formRevisionRef.current.scope === token.scope && formRevisionRef.current.epoch === token.epoch) {
            formRevisionRef.current.expectedRevision = refreshed;
          }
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
  const currentFormSnapshot = React.useMemo(() => (form ? formSnapshot(form) : null), [form]);
  const dirty = Boolean(form && initialFormSnapshot !== null && currentFormSnapshot !== initialFormSnapshot);
  const unsaved = useUnsavedGuard({ dirty });
  const openForm = React.useCallback((next: Form) => {
    formRevisionRef.current = captureRevision();
    setFormError(null);
    setForm(next);
    setInitialFormSnapshot(formSnapshot(next));
    unsaved.restore();
  }, [captureRevision, unsaved.restore]);
  const closeFormImmediate = React.useCallback(() => {
    formRevisionRef.current = null;
    setForm(null);
    setInitialFormSnapshot(null);
    setFormError(null);
    setConfirmInitialManager(false);
  }, []);
  const requestCloseForm = React.useCallback(() => {
    if (!busy && !submitLock.current) unsaved.guard(closeFormImmediate);
  }, [busy, unsaved.guard, closeFormImmediate]);
  const autoCreate = route.section === 'accounts-new' || route.id === 'new';
  const autoOpened = React.useRef(false);
  React.useEffect(() => { setSelected(route.id && route.id !== 'new' ? route.id : null); }, [route.id]);
  React.useEffect(() => {
    if (autoCreate && canAdminAccounts && data && !autoOpened.current) {
      autoOpened.current = true;
      openForm(blank());
    } else if (!autoCreate) {
      autoOpened.current = false;
    }
  }, [autoCreate, canAdminAccounts, !!data, openForm]);
  const [confirm, setConfirm] = React.useState<{ kind: 'disable' | 'enable' | 'reset' | 'reject'; account: AdminAccount } | null>(null), [reason, setReason] = React.useState('');
  const [decisionError, setDecisionError] = React.useState<NoticeText | null>(null);
  const openConfirm = (next: { kind: 'disable' | 'enable' | 'reset' | 'reject'; account: AdminAccount }) => { setReason(''); setDecisionError(null); setConfirm(next); };
  const closeConfirm = () => { if (!busy && !submitLock.current) { setConfirm(null); setReason(''); setDecisionError(null); } };
  React.useEffect(() => { setDecisionError(null); setReason(''); }, [confirm?.kind, confirm?.account.id]);
  const [temporary, setTemporary] = React.useState<{ name: string; password: string } | null>(null);
  const [invited, setInvited] = React.useState<{ name: string; email: string; invitation: AccountInvitation } | null>(null);
  const companyMode = !!session.user?.companyId;
  const envelope = workspace.workspace, canGrant = !companyMode && envelope?.access?.canManageMembers === true && !!workspace.changeMember;
  const memberIds = new Set((workspace.state?.members ?? []).map(m => m.userId));
  const roleName = (roleId: string) => data?.roles.find(r => r.id === roleId)?.name ?? roleId;
  const departments = data ? departmentOptions(data.departments) : [];
  const selectableDepartmentIds = new Set(departments.map(d => d.value));
  const normalizeFormDepartmentId = (deptId: string | null | undefined): string => {
    if (!deptId) return '';
    if (selectableDepartmentIds.has(deptId)) return deptId;
    const matched = data?.departments.find(d => d.id === deptId);
    return matched && !matched.parentId ? '' : deptId;
  };
  const [sort, setSort] = React.useState<DataTableSort | null>(null);
  const prevSortScopeRef = React.useRef(scopeKey);
  const effectiveSort = prevSortScopeRef.current !== scopeKey ? null : sort;
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      submitLock.current = false;
    };
  }, []);
  React.useLayoutEffect(() => {
    if (scopeRef.current !== scopeKey) {
      scopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      prevSortScopeRef.current = scopeKey;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      formRevisionRef.current = null;
      renderedRevisionRef.current = renderedRevision;
      submitLock.current = false;
      setBusy(false);
      setForm(null);
      setInitialFormSnapshot(null);
      setFormError(null);
      setConfirmInitialManager(false);
      setConfirm(null);
      setReason('');
      setDecisionError(null);
      setTemporary(null);
      setInvited(null);
      setSort(null);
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
  const users = React.useMemo(
    () => (data?.users ?? []).filter(u => (!status || u.status === status) && (!query.trim() || [u.displayName, u.email, u.department ?? ''].join(' ').toLowerCase().includes(query.trim().toLowerCase()))),
    [data?.users, status, query],
  );
  const sortedUsers = React.useMemo(() => sortTableRows(users, ACCOUNT_SORT_COLS, effectiveSort), [users, effectiveSort]);
  const { page, pages, setPage, start, end } = useTablePagination(sortedUsers.length, JSON.stringify([scopeKey, query, status]));
  const pagedUsers = sortedUsers.slice(start, end);
  const pending = (data?.users ?? []).filter(u => u.status === 'pending');
  const current = data?.users.find(u => u.id === selected) ?? null;

  const grant = async (userId: string, name: string, onError?: (text: string) => void, isCurrent: () => boolean = () => mountedRef.current) => {
    try { await workspace.changeMember!('add', userId); return true; }
    catch (e) {
      if (!isCurrent()) return false;
      const errDetail = e instanceof Error && e.message ? e.message : uiText('请稍后在账号详情重试');
      const text = `${ui`账号已生效，但授权进入「${envelope?.name}」未完成`}${colonSep}${errDetail}`;
      if (onError) onError(text);
      else toast(text, 'bad');
      return false;
    }
  };
  React.useEffect(() => {
    if (!canAdminAccounts && !busy && !submitLock.current) {
      unsaved.release();
      formRevisionRef.current = null;
      setConfirmInitialManager(false);
      setForm(null);
      setInitialFormSnapshot(null);
      setConfirm(null);
    }
  }, [canAdminAccounts, busy, unsaved]);
  const submit = async (initialManagerConfirmed = false) => {
    if (!canAdminAccounts || !form || busy || submitLock.current) return;
    const f = form;
    const selectedRole = data?.roles.find(r => r.id === f.roles[0]);
    const deptOptional = departmentOptionalForRole(selectedRole);
    if (!f.roles.length) return setFormError(staticNotice('请选择岗位'));
    if (!deptOptional && !f.departmentId) return setFormError(staticNotice('请选择任职部门（不能直接归属公司）'));
    const identityEditable = f.mode === 'create' || (f.mode === 'edit' && f.account?.identityEditable !== false);
    if (identityEditable && !f.displayName.trim()) return setFormError(staticNotice('请填写姓名'));
    if (identityEditable && !f.email.trim()) return setFormError(staticNotice('请填写登录邮箱'));
    if (f.mode === 'create' && f.deliveryMode === 'password' && !passwordOk(f.password)) return setFormError(staticNotice('初始密码须包含字母和数字，且至少 8 位'));
    const initialAppointment = (f.mode === 'create' || f.mode === 'edit') && !owner && data?.canAppointInitialGeneralManager === true &&
      data.roles.some(role => f.roles.includes(role.id) && isSuperAdmin(role));
    if (initialAppointment && !initialManagerConfirmed) { setConfirmInitialManager(true); return; }
    const lockToken = formRevisionRef.current ?? captureRevision();
    submitLock.current = true;
    setBusy(true); setFormError(null);
    unsaved.release();
    try {
      let userId = f.account?.id ?? '', invitation: AccountInvitation | undefined;
      const departmentId = f.departmentId || null;
      if (f.mode === 'create') {
        const created = await organizationApi.createAccount({ displayName: f.displayName.trim(), email: f.email.trim(), deliveryMode: f.deliveryMode, ...(f.deliveryMode === 'password' ? { password: f.password } : {}), roles: f.roles, departmentId, ...(initialAppointment ? { appointInitialGeneralManager: true } : {}) });
        userId = created.userId; invitation = created.invitation;
      }
      else if (f.mode === 'approve') await organizationApi.approve(userId, f.roles, departmentId);
      else if (session.user?.companyId) {
        await organizationApi.saveAccountAssignment(userId, { displayName: f.displayName.trim(), email: f.email.trim(), departmentId, roles: f.roles });
      } else {
        await organizationApi.updateAccount(userId, { displayName: f.displayName.trim(), email: f.email.trim(), departmentId });
        if (!isTokenCurrent(lockToken)) return;
        await organizationApi.setRoles(userId, f.roles, departmentId);
      }
      if (!isTokenCurrent(lockToken)) return;
      const partialErrors: string[] = [];
      const granted = f.mode !== 'edit' && f.grant && canGrant ? await grant(userId, f.displayName, err => partialErrors.push(err), () => isTokenCurrent(lockToken)) : false;
      if (!isTokenCurrent(lockToken)) return;
      if (hrWrite && userId) {
        const before = new Set(f.originalTeamIds), after = new Set(f.teamIds);
        const toAdd = f.teamIds.filter(tid => !before.has(tid));
        const toRemove = f.originalTeamIds.filter(tid => !after.has(tid));
        if (toAdd.length || toRemove.length) {
          const results = await Promise.allSettled([
            ...toAdd.map(tid => organizationApi.addMember(tid, userId)),
            ...toRemove.map(tid => organizationApi.removeMember(tid, userId)),
          ]);
          if (!isTokenCurrent(lockToken)) return;
          if (results.some(r => r.status === 'rejected')) partialErrors.push(uiText('账号已保存，但部分小组同步未完成，请在人事管理确认'));
        }
      }
      if (userId && session.hasPermission('users:admin') && hrWrite) {
        const usedCompanyAssignment = f.mode === 'edit' && Boolean(session.user?.companyId);
        const prevDeptId = f.mode === 'edit' ? (f.account?.departmentId || null) : null;
        const cachedPrevDept = prevDeptId ? data?.departments.find(d => d.id === prevDeptId) : undefined;
        const cachedTargetDept = departmentId ? data?.departments.find(d => d.id === departmentId) : undefined;
        const roleChanged = f.mode === 'edit' && ((f.account?.roleIds?.[0] ?? '') !== (f.roles[0] ?? ''));
        const needPrevHeadCheck = Boolean(
          prevDeptId
          && (prevDeptId !== departmentId || roleLayer(selectedRole) === 'company')
          && cachedPrevDept?.parentId
          && cachedPrevDept?.updatedAt
          && cachedPrevDept.headId === userId,
        );
        const explicitlyChangedTargetHead = Boolean(cachedTargetDept && f.isDepartmentHead !== (cachedTargetDept.headId === userId));
        const needTargetHeadCheck = Boolean(
          departmentId
          && roleLayer(selectedRole) !== 'company'
          && cachedTargetDept?.updatedAt
          && (explicitlyChangedTargetHead || (usedCompanyAssignment && roleChanged && f.isDepartmentHead)),
        );
        const latestAccounts = usedCompanyAssignment && (needPrevHeadCheck || needTargetHeadCheck)
          ? await organizationApi.listAccounts().catch(() => null)
          : null;
        if (!isTokenCurrent(lockToken)) return;
        const freshDepartments = latestAccounts?.departments ?? data?.departments ?? [];
        if (needPrevHeadCheck && prevDeptId) {
          const prevDept = freshDepartments.find(d => d.id === prevDeptId);
          if (prevDept?.parentId && prevDept?.updatedAt && prevDept.headId === userId) {
            try {
              await organizationApi.updateDepartment(prevDept.id, {
                headId: null,
                expectedHeadId: userId,
                expectedUpdatedAt: prevDept.updatedAt,
              });
            } catch (headErr) {
              if (!isTokenCurrent(lockToken)) return;
              const errDetail = headErr instanceof Error && headErr.message ? headErr.message : uiText('请在人事管理重试');
              partialErrors.push(`${uiText('账号已保存，但原部门主管卸任未完成')}${colonSep}${errDetail}`);
            }
            if (!isTokenCurrent(lockToken)) return;
          }
        }
        if (needTargetHeadCheck && departmentId) {
          const targetDept = freshDepartments.find(d => d.id === departmentId);
          if (targetDept?.updatedAt) {
            const wasHead = targetDept.headId === userId;
            const safeRestoreAfterRoleChange = !explicitlyChangedTargetHead ? (!targetDept.headId || targetDept.headId === userId) : true;
            if (f.isDepartmentHead !== wasHead && safeRestoreAfterRoleChange) {
              try {
                await organizationApi.updateDepartment(targetDept.id, {
                  headId: f.isDepartmentHead ? userId : null,
                  expectedHeadId: targetDept.headId ?? null,
                  expectedUpdatedAt: targetDept.updatedAt,
                });
              } catch (headErr) {
                if (!isTokenCurrent(lockToken)) return;
                const errDetail = headErr instanceof Error && headErr.message ? headErr.message : uiText('请在人事管理重试');
                partialErrors.push(`${uiText('账号已保存，但部门主管设置未完成')}${colonSep}${errDetail}`);
              }
            }
          }
        }
      }
      let groupAssignNotice: NoticeText | null = null;
      if (userId && !session.user?.platformCompany && workspace.workspace?.id && workspace.run && (owner || hrWrite) && isTokenCurrent(lockToken)) {
        const hasConfiguredGroups = (workspace.state?.memberGroups ?? []).some(g => g.userId === userId && g.groups.length > 0);
        if (!hasConfiguredGroups) {
          const deptAttrs = data?.departments.find(d => d.id === f.departmentId)?.businessAttributes ?? [];
          const teamAttrs = (data?.teams ?? []).filter(t => f.teamIds.includes(t.id)).flatMap(t => t.businessAttributes ?? []);
          const attrs = new Set([...deptAttrs, ...teamAttrs]);
          const inferred: Array<'fabric' | 'garment'> = [
            ...(attrs.has('fabric_business') || attrs.has('fabric_qc') ? ['fabric' as const] : []),
            ...(attrs.has('garment_business') || attrs.has('garment_qc') ? ['garment' as const] : []),
          ];
          if (inferred.length) {
            try {
              await runWithLock(workspace.run, { type: 'member.groups.set', payload: { userId, groups: inferred } }, lockToken);
            } catch (groupErr) {
              groupAssignNotice = errorNotice(groupErr, '请前往小组范围补配');
            }
          }
        }
      }
      if (!isTokenCurrent(lockToken)) return;
      if (groupAssignNotice) {
        const detail = groupAssignNotice.dynamic ? groupAssignNotice.text : uiText(groupAssignNotice.text);
        partialErrors.push(`${uiText('账号已创建，但自动分配业务小组失败，请前往小组范围补配')}${locale === 'en-US' ? ` (${detail})` : `（${detail}）`}`);
      }
      const savedMessage = f.mode === 'create'
        ? `${granted ? ui`账号已创建并授权进入「${envelope?.name}」` : uiText('账号已创建')}${semiSep}${uiText('对方首次登录须先修改初始密码')}`
        : f.mode === 'approve'
          ? (granted ? ui`已通过审批并授权进入「${envelope?.name}」` : uiText('已通过注册审批'))
          : uiText('账号已更新');
      if (invitation) {
        setInvited({ name: f.displayName.trim(), email: f.email.trim(), invitation });
        if (partialErrors.length) toast(partialErrors.join(semiSep), 'bad');
      } else if (partialErrors.length) {
        toast(partialErrors.join(semiSep), 'bad');
      } else {
        toast(savedMessage);
      }
      formRevisionRef.current = null;
      setConfirmInitialManager(false); setForm(null); setInitialFormSnapshot(null); setSelected(userId); await load();
      if (!isTokenCurrent(lockToken)) return;
      if (f.mode === 'edit' && userId === session.user?.id) await session.refresh?.();
    } catch (e) { if (isTokenCurrent(lockToken)) { unsaved.restore(); setConfirmInitialManager(false); setFormError(errorNotice(e, '保存未完成')); } }
    finally { if (isTokenCurrent(lockToken)) { submitLock.current = false; setBusy(false); } }
  };
  const decide = async () => {
    if (!canAdminAccounts || !confirm || busy || submitLock.current) return;
    const { kind, account } = confirm;
    if (kind === 'reject' && !reason.trim()) return;
    const lockToken = captureRevision();
    submitLock.current = true;
    setBusy(true); setDecisionError(null);
    try {
      if (kind === 'disable') await organizationApi.disable(account.id);
      else if (kind === 'enable') await organizationApi.updateAccount(account.id, { status: 'active' });
      else if (kind === 'reject') await organizationApi.reject(account.id, reason.trim());
      else {
        const result = await organizationApi.resetPassword(account.id);
        if (!isTokenCurrent(lockToken)) return;
        if (result.temporaryPassword) setTemporary({ name: account.displayName, password: result.temporaryPassword });
      }
      if (!isTokenCurrent(lockToken)) return;
      toast(uiText({ disable: '账号已停用，历史记录保留', enable: '账号已重新启用', reject: '已拒绝注册申请', reset: '密码已重置' }[kind]));
      setConfirm(null); setReason(''); await load();
    } catch (e) { if (isTokenCurrent(lockToken)) setDecisionError(errorNotice(e, '操作未完成')); }
    finally { if (isTokenCurrent(lockToken)) { submitLock.current = false; setBusy(false); } }
  };

  const ledDepartmentsOf = (userId: string) => (data?.departments ?? []).filter(d => d.parentId && d.headId === userId);
  const departmentDisplay = (u: AdminAccount) => {
    const primaryRole = data?.roles.find(r => r.id === u.roleIds[0]);
    const led = ledDepartmentsOf(u.id);
    const base = u.department ?? (departmentOptionalForRole(primaryRole) ? null : led.length ? led.map(d => d.name).join(listSep) : null);
    const display = base ?? (departmentOptionalForRole(primaryRole) ? uiText('公司顶层') : null);
    if (!display && !led.length) return <span className="mist-note">{uiText("未分配")}</span>;
    return <span className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}><span>{display || uiText('未分配')}</span>{led.length > 0 && <Pill tone="accent">{uiText("部门主管")}</Pill>}</span>;
  };
  const columns: Column<AdminAccount>[] = [
    { key: 'name', header: '姓名 / 邮箱', width: 'minmax(200px,2fr)', render: u => <><b>{u.displayName}</b><div className="mist-note">{u.email}</div></>, sortValue: u => u.displayName },
    { key: 'department', header: uiText('组织归属'), render: departmentDisplay },
    { key: 'roles', header: '岗位', width: 'minmax(180px,1.6fr)', render: u => u.roleIds.length ? <span className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>{u.roleIds.map(id => { const r = data?.roles.find(item => item.id === id); const layer = roleLayer(r); return <span key={id} className="mist-row" style={{ gap: 4, flexWrap: 'wrap' }}><span>{r?.name ?? id}</span>{(layer === 'company' || layer === 'shared') && <Pill tone={ROLE_LAYER_TONE[layer]}>{uiText(ROLE_LAYER_LABEL[layer])}</Pill>}</span>; })}</span> : <span className="mist-note">{uiText("未设岗位")}</span> },
    { key: 'status', header: '状态', width: '96px', render: u => <Pill tone={ACCOUNT_STATUS[u.status]?.tone ?? 'neutral'}>{uiText(ACCOUNT_STATUS[u.status]?.label ?? u.status)}</Pill> },
    { key: 'login', header: '最近登录', width: '150px', render: u => when(u.lastLoginAt), sortValue: u => u.lastLoginAt ?? '' },
  ];
  const userTeamIds = (userId: string) => (data?.teams ?? []).filter(t => t.status === 'active' && t.members.some(m => m.userId === userId && !m.leftAt)).map(t => t.id);
  const availableTeams = (data?.teams ?? []).filter(t => t.status === 'active' && (!form?.departmentId || t.departmentId === form.departmentId || form.teamIds.includes(t.id)));
  const self = current?.id === session.user?.id;
  return <>
    {error && <FailureNotice title={uiText("账号读取失败")} detail={error} retry={() => void load()} />}
    {teamsError && !error && <FailureNotice title={uiText("小组归属读取未完成")} detail={teamsError} retry={() => void load()} />}
    {pending.length > 0 && <Banner tone="warn" title={ui`${pending.length} 个注册申请待审批`} preserveTitle>{uiText("审批时确定任职部门与岗位；通过后对方才能登录。")}</Banner>}
    <Toolbar right={canAdminAccounts ? <Button variant="primary" icon={UserPlus} disabled={!data} data-ai-guide="admin.create-account" data-ai-guide-label={uiText("新建账号")} data-ai-sensitive="false" onClick={() => openForm(blank())}>{uiText("新建账号")}</Button> : undefined}>
      <div style={{ minWidth: 'min(260px, 100%)', maxWidth: '100%' }}>
        <Field label={uiText("搜索")}><TextInput aria-label={uiText("搜索账号")} placeholder={uiText("姓名、邮箱或部门")} value={query} onChange={e => setQuery(e.target.value)} /></Field>
      </div>
      <Field label={uiText("状态")}><Select aria-label={uiText("账号状态")} value={status} onChange={e => setStatus(e.target.value)} options={[{ value: '', label: '全部状态' }, ...Object.entries(ACCOUNT_STATUS).map(([value, s]) => ({ value, label: s.label }))]} /></Field>
    </Toolbar>
    <Card><DataTable ariaLabel={uiText("公司账号")} rows={pagedUsers} rowKey={u => u.id} loading={loading && !data} selectedKey={selected} onRowClick={u => setSelected(u.id)} columns={columns} sort={effectiveSort} onSortChange={next => { setSort(next); setPage(1); }} sortRowsExternally
      empty={<EmptyState title={uiText(data?.users.length ? '没有符合条件的账号' : '还没有公司账号')} action={(query||status)&&<Button variant="quiet" onClick={()=>{setQuery('');setStatus('');}}>{uiText('清除筛选')}</Button>} />} footer={pages > 1 ? <Pagination page={page} pages={pages} onChange={setPage} /> : undefined} /></Card>
    <Drawer open={!!current && !form} onClose={() => setSelected(null)} title={current?.displayName ? <span>{current.displayName}</span> : ''} sub={current?.email ? <span>{current.email}</span> : undefined}
      footer={current && <>
        {canAdminAccounts && current.status === 'pending' && <><Button variant="primary" data-ai-sensitive="false" onClick={() => openForm({ ...blank(), mode: 'approve', account: current, displayName: current.displayName, email: current.email, departmentId: normalizeFormDepartmentId(current.departmentId), roles: current.roleIds })}>{uiText("审批通过")}</Button><Button data-ai-sensitive="false" onClick={() => openConfirm({ kind: 'reject', account: current })}>{uiText("拒绝")}</Button></>}
        {canAdminAccounts && current.status === 'active' && <><Button data-ai-sensitive="false" onClick={() => { const existingTeams = userTeamIds(current.id); const normalizedDepartmentId = normalizeFormDepartmentId(current.departmentId); const dept = normalizedDepartmentId ? data?.departments.find(d => d.id === normalizedDepartmentId) : undefined; openForm({ ...blank(), mode: 'edit', account: current, displayName: current.displayName, email: current.email, departmentId: normalizedDepartmentId, isDepartmentHead: !!dept && !!dept.parentId && dept.headId === current.id, roles: current.roleIds, teamIds: existingTeams, originalTeamIds: existingTeams }); }}>{uiText("修改资料与岗位")}</Button><Button icon={KeyRound} disabled={current.identityEditable === false} title={current.identityEditable === false ? uiText('跨公司账号资料由本人或平台管理员维护。') : undefined} data-ai-sensitive="false" onClick={() => openConfirm({ kind: 'reset', account: current })}>{uiText("重置密码")}</Button><Button variant="danger" disabled={self} data-ai-sensitive="false" onClick={() => openConfirm({ kind: 'disable', account: current })}>{uiText(self ? '不能停用自己' : '停用账号')}</Button></>}
        {canAdminAccounts && current.status === 'disabled' && <Button data-ai-sensitive="false" onClick={() => openConfirm({ kind: 'enable', account: current })}>{uiText("重新启用")}</Button>}
        {hrRead && canOpenHr && current.status !== 'pending' && <Button data-ai-sensitive="false" onClick={() => go('hr', current.id, { section: 'people' })}>{uiText("员工档案")}</Button>}
      </>}>
      {current && <>
        <KeyValue items={[
          { label: '状态', value: uiText(ACCOUNT_STATUS[current.status]?.label ?? current.status) },
          { label: uiText('组织归属'), value: departmentDisplay(current) },
          { label: '岗位', value: current.roleIds.length ? <span>{current.roleIds.map(roleName).join(listSep)}</span> : uiText('未设岗位') },
          { label: '生效数据视野', value: dataScopePreview({ role: data?.roles.find(r => r.id === current.roleIds[0]), userId: current.id, departmentName: current.department, departments: data?.departments ?? [], teamNames: (data?.teams ?? []).filter(t => t.status === 'active' && t.members.some(m => m.userId === current.id && !m.leftAt)).map(t => t.name) }) },
          { label: '创建时间', value: when(current.createdAt) },
          { label: '最近登录', value: when(current.lastLoginAt) },
        ]} />
        {!companyMode && envelope && current.status === 'active' && <div className="mist-section">{envelope.ownerId === current.id ? <Banner tone="neutral" title={ui`「${envelope.name}」的所有者`} preserveTitle /> : memberIds.has(current.id)
          ? <Banner tone="ok" title={ui`已授权进入「${envelope.name}」`} preserveTitle>{uiText("能办理哪些业务仍按其岗位与任职部门决定。")}</Banner>
          : <Banner tone="warn" title={ui`尚未授权进入「${envelope.name}」`} preserveTitle actions={canGrant ? <Button size="sm" disabled={busy} data-ai-sensitive="true" onClick={async () => { if (busy || submitLock.current) return; const lockToken = captureRevision(); submitLock.current = true; setBusy(true); try { if (await grant(current.id, current.displayName, undefined, () => isTokenCurrent(lockToken)) && isTokenCurrent(lockToken)) toast(uiText('已授权进入本公司')); } finally { if (isTokenCurrent(lockToken)) { submitLock.current = false; setBusy(false); } } }}>{uiText("授权进入")}</Button> : undefined}>{uiText(canGrant ? '授权只让对方进入这家公司，不增加任何业务权限。' : '请公司所有者在“公司管理 · 数据访问”中授权。')}</Banner>}</div>}
      </>}
    </Drawer>
    <Drawer open={!!form && !confirmInitialManager} onClose={requestCloseForm} title={uiText(form?.mode === 'create' ? '新建账号' : form?.mode === 'approve' ? '审批注册申请' : '修改资料与岗位')} sub={form?.account?.email ? <span>{form.account.email}</span> : undefined}
      footer={<div className="mist-row"><Button variant="primary" loading={busy} onClick={() => void submit()}>{uiText(form?.mode === 'create' ? '创建账号' : form?.mode === 'approve' ? '通过审批' : '保存')}</Button><Button disabled={busy} onClick={requestCloseForm}>{uiText("取消")}</Button></div>}>
      {form && data && <>
        {formError && <Banner tone="bad" title={uiText("未保存")}>{renderNotice(formError)}</Banner>}
        <FormGrid>
          <Field label={uiText("姓名")} required><TextInput aria-label={uiText("姓名")} maxLength={120} value={form.displayName} disabled={busy || form.mode === 'approve' || form.account?.identityEditable === false} onChange={e => setForm({ ...form, displayName: e.target.value })} /></Field>
          <Field label={uiText("登录邮箱")} required><TextInput aria-label={uiText("登录邮箱")} type="email" maxLength={254} value={form.email} disabled={busy || form.mode === 'approve' || form.account?.identityEditable === false} onChange={e => setForm({ ...form, email: e.target.value })} /></Field>
          {form.mode === 'create' && <Field label={uiText("账号开通方式")} required hint={uiText(form.deliveryMode === 'invite' ? '员工通过邮件链接自己设置密码，链接 48 小时内有效。' : '员工首次登录后须先修改初始密码。')}><Select aria-label={uiText("账号开通方式")} value={form.deliveryMode} disabled={busy} onChange={e => setForm({ ...form, deliveryMode: e.target.value === 'invite' ? 'invite' : 'password', password: '' })} options={[{ value: 'password', label: '设置初始密码' }, { value: 'invite', label: '发送邀请邮件' }]} /></Field>}
          {form.mode === 'create' && form.deliveryMode === 'password' && <Field label={uiText("初始密码")} required hint={uiText("至少 8 位，含字母和数字")}><TextInput aria-label={uiText("初始密码")} type="password" autoComplete="new-password" value={form.password} disabled={busy} onChange={e => setForm({ ...form, password: e.target.value })} /></Field>}
          {(() => {
            const formRole = data.roles.find(r => r.id === form.roles[0]);
            const optionalDept = departmentOptionalForRole(formRole);
            const deptOptions = optionalDept ? [{ value: '', label: '公司顶层（不限业务部门）' }, ...departments] : departments;
            const formTeamNames = (data.teams ?? []).filter(t => form.teamIds.includes(t.id)).map(t => t.name);
            const selectedDept = data.departments.find(d => d.id === form.departmentId);
            const formDeptName = selectedDept?.name ?? null;
            const canAssignDeptHead = session.hasPermission('users:admin') && hrWrite && !!selectedDept && roleLayer(formRole) !== 'company';
            const currentDeptHeadName = selectedDept?.headId && selectedDept.headId !== form.account?.id ? data.users.find(u => u.id === selectedDept.headId)?.displayName : undefined;
            return <>
              <Field label={uiText("岗位")} required><JobSelect roles={data.roles} value={form.roles} owner={owner || ((form.mode === 'create' || form.mode === 'edit') && data.canAppointInitialGeneralManager)} disabled={busy} onChange={roles => { const nextRole = data.roles.find(r => r.id === roles[0]); setForm({ ...form, roles, ...(roleLayer(nextRole) === 'company' ? { isDepartmentHead: false } : {}) }); }} /></Field>
              <Field label={uiText("任职部门")} required={!optionalDept} hint={uiText(departmentHintForRole(formRole))}>{deptOptions.length ? <Select aria-label={uiText("任职部门")} value={form.departmentId} disabled={busy} placeholder={optionalDept ? undefined : uiText("选择部门")} onChange={e => { const nextDeptId = e.target.value; const nextDept = data.departments.find(d => d.id === nextDeptId); setForm({ ...form, departmentId: nextDeptId, isDepartmentHead: !!nextDept && !!form.account?.id && nextDept.headId === form.account.id }); }} options={deptOptions} />
                : <Banner tone="warn" title={uiText('还没有可任职的部门')}>{session.hasPermission('hr:write') && canOpenHr ? <Button size="sm" onClick={() => unsaved.guard(() => go('hr', undefined, { section: 'org' }))}>{uiText('去建立部门')}</Button> : uiText('请人事先建立部门')}</Banner>}</Field>
              {canAssignDeptHead && <Field label={uiText("部门主管")} full hint={currentDeptHeadName ? ui`当前主管为「${currentDeptHeadName}」，勾选后将替换为本账号` : undefined}><Checkbox checked={form.isDepartmentHead} disabled={busy} label={ui`设为「${formDeptName}」部门主管（保留上方岗位，自动叠加本部门全视野与主管审批权限）`} preserveLabel onChange={isDepartmentHead => setForm({ ...form, isDepartmentHead })} /></Field>}
              {formRole && <Field label={uiText("生效数据视野")} full><div className="mist-note" style={{ paddingTop: 6 }}>{dataScopePreview({ role: formRole, userId: form.account?.id, departmentName: formDeptName, departments: data.departments, teamNames: formTeamNames, isDepartmentHead: canAssignDeptHead ? form.isDepartmentHead : undefined })}</div></Field>}
            </>;
          })()}
          {hrWrite && availableTeams.length > 0 && <Field label={uiText("加入小组（选填，可多选）")} full><div className="mist-row" style={{ flexWrap: 'wrap', gap: 12 }}>{availableTeams.map(team => <Checkbox key={team.id} checked={form.teamIds.includes(team.id)} disabled={busy} label={<span>{team.department && team.departmentId !== form.departmentId ? `${team.name} · ${team.department}` : team.name}</span>} onChange={checked => setForm({ ...form, teamIds: checked ? [...form.teamIds, team.id] : form.teamIds.filter(id => id !== team.id) })} />)}</div></Field>}
          {!companyMode && form.mode !== 'edit' && envelope && <Field label={uiText("公司")} full>{canGrant ? <Checkbox checked={form.grant} disabled={busy} onChange={grant => setForm({ ...form, grant })} label={ui`同时授权进入「${envelope.name}」`} preserveLabel /> : <span className="mist-note">{uiText("你不是「")}{envelope.name}{uiText("」的所有者；账号生效后请所有者授权。")}</span>}</Field>}
        </FormGrid>
      </>}
    </Drawer>
    <Dialog open={confirmInitialManager} onClose={() => !busy && !submitLock.current && setConfirmInitialManager(false)} tone="warn" title={uiText('指定首位总经理')}
      description={<span>{ui`${form?.displayName ?? ''} 将获得全公司业务与审批权限。后续总经理岗位由总经理维护。`}</span>}
      footer={<div className="mist-row"><Button variant="primary" loading={busy} onClick={() => void submit(true)}>{uiText('确认指定')}</Button><Button disabled={busy} onClick={() => !busy && !submitLock.current && setConfirmInitialManager(false)}>{uiText('取消')}</Button></div>}>
      <KeyValue items={[{ label: '登录邮箱', value: form?.email }, { label: uiText('组织归属'), value: data?.departments.find(department => department.id === form?.departmentId)?.name || uiText('公司顶层') }]} />
    </Dialog>
    <Dialog open={!!confirm} onClose={closeConfirm} tone={confirm?.kind === 'disable' || confirm?.kind === 'reject' ? 'bad' : 'warn'}
      title={uiText(confirm ? { disable: '停用账号', enable: '重新启用账号', reset: '重置密码', reject: '拒绝注册申请' }[confirm.kind] : '')}
      description={confirm ? <span>{confirm.kind === 'disable' ? ui`${confirm.account.displayName} 将无法登录，已登录的会话随即失效；历史单据与小组记录保留。` : confirm.kind === 'enable' ? ui`${confirm.account.displayName} 可以再次登录，岗位与部门保持不变。` : confirm.kind === 'reset' ? ui`将为 ${confirm.account.displayName} 生成临时密码，只显示一次，请当面或经内部渠道转交，并提醒对方登录后在“设置 · 安全”中修改。` : ui`${confirm.account.displayName} 的申请将被拒绝，请写明原因。`}</span> : undefined}
      footer={<div className="mist-row"><Button variant={confirm?.kind === 'disable' || confirm?.kind === 'reject' ? 'danger' : 'primary'} loading={busy} disabled={confirm?.kind === 'reject' && !reason.trim()} onClick={() => void decide()}>{uiText("确认")}</Button><Button disabled={busy} onClick={closeConfirm}>{uiText("取消")}</Button></div>}>
      {decisionError && <Banner tone="bad" title={uiText("操作未完成")}>{renderNotice(decisionError)}</Banner>}
      {confirm?.kind === 'reject' && <Field label={uiText("拒绝原因")} required><TextArea aria-label={uiText("拒绝原因")} disabled={busy} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></Field>}
    </Dialog>
    <Dialog open={!!invited} onClose={() => setInvited(null)} tone={invited?.invitation.status === 'sent' ? undefined : 'warn'} title={uiText(invited?.invitation.status === 'sent' ? '邀请邮件已提交发送' : '账号已创建，邀请邮件未发出')} description={invited?.invitation.message ? <span>{invited.invitation.message}</span> : undefined} footer={<Button variant="primary" onClick={() => setInvited(null)}>{uiText("知道了")}</Button>}>
      <KeyValue items={[{ label: '账号', value: invited ? `${invited.name} · ${invited.email}` : '' }, { label: '邮件状态', value: uiText(invited?.invitation.status === 'sent' ? '已提交给邮件服务，请对方查收（含垃圾邮件）' : invited?.invitation.status === 'cooldown' ? '发送过于频繁，稍后可重发' : '未确认发出；可改用“重置密码”生成临时密码当面转交') }]} />
    </Dialog>
    <Dialog open={!!temporary} onClose={() => setTemporary(null)} title={uiText("临时密码")} description={<span>{ui`请转交 ${temporary?.name ?? ''}；对方用它登录后会被要求先设置新密码。关闭后不再显示。`}</span>} footer={<Button variant="primary" onClick={() => setTemporary(null)}>{uiText("已转交")}</Button>}>
      <Mono preserve>{temporary?.password}</Mono>
    </Dialog>
    {unsaved.dialog}
  </>;
}

const scopeLabel = permissionLabel;

/** 权限勾选：按模块分组，可按模块、名称或代码筛选。 */
type RoleDraft = { mode: 'create' | 'rename'; role?: AdminRole; name: string; description: string; template: string; permissions: string[] };
const TEMPLATE_PREFIX = 'template:';
function roleDraftSnapshot(d: RoleDraft): string {
  return stableJson({
    mode: d.mode,
    roleId: d.role?.id ?? null,
    name: d.name,
    description: d.description,
    template: d.template,
    permissions: [...d.permissions].sort(),
  });
}

/** 岗位与权限：老板按公司实际岗位新建 / 改名 / 删除自定义岗位，并按模块调整非总经理岗位的权限（服务器同样只许老板办理、并记审计）。 */
export function AdminRoles() {
  const locale = useInterfaceLanguage();
  const session = useMistSession(), toast = useToast(), owner = session.hasRole('owner');
  const { data, loading, error, load } = useDirectory();
  const roleScopeKey = `${session.sessionKey ?? ''}\0${session.user?.id ?? ''}\0${session.user?.companyId ?? ''}`;
  const mountedRef = React.useRef(true);
  const scopeRef = React.useRef(roleScopeKey);
  const scopeEpochRef = React.useRef(0);
  const submitLock = React.useRef(false);
  const catalogSeq = React.useRef(0);
  const captureScope = React.useCallback(() => ({ scope: scopeRef.current, epoch: scopeEpochRef.current }), []);
  const isScopeCurrent = React.useCallback((token: { scope: string; epoch: number }) =>
    mountedRef.current && scopeRef.current === token.scope && scopeEpochRef.current === token.epoch, []);
  const [catalog, setCatalog] = React.useState<Array<{ scope: string; description: string | null }> | null>(null), [catalogError, setCatalogError] = React.useState<NoticeText | null>(null);
  const [editing, setEditing] = React.useState<{ role: AdminRole; next: string[] } | null>(null);
  const [draft, setDraft] = React.useState<RoleDraft | null>(null), [initialDraftSnapshot, setInitialDraftSnapshot] = React.useState<string | null>(null), [removing, setRemoving] = React.useState<AdminRole | null>(null);
  const [confirming, setConfirming] = React.useState(false), [busy, setBusy] = React.useState(false), [saveError, setSaveError] = React.useState<NoticeText | null>(null);
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      catalogSeq.current += 1;
      submitLock.current = false;
    };
  }, []);
  React.useLayoutEffect(() => {
    if (scopeRef.current !== roleScopeKey) {
      scopeRef.current = roleScopeKey;
      scopeEpochRef.current += 1;
      catalogSeq.current += 1;
      submitLock.current = false;
      setBusy(false);
      setCatalog(null);
      setCatalogError(null);
      setEditing(null);
      setDraft(null);
      setInitialDraftSnapshot(null);
      setRemoving(null);
      setConfirming(false);
      setSaveError(null);
    }
  }, [roleScopeKey]);
  const counts = (roleId: string) => (data?.users ?? []).filter(u => u.status === 'active' && u.roleIds.includes(roleId)).length;
  const holders = (roleId: string) => (data?.users ?? []).filter(u => (u.status === 'active' || u.status === 'pending') && u.roleIds.includes(roleId));
  const catalogAbortRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => { catalogAbortRef.current?.abort(); catalogAbortRef.current = null; }, [roleScopeKey]);
  const loadCatalog = async () => {
    if (catalog) return;
    catalogAbortRef.current?.abort();
    const controller = new AbortController();
    catalogAbortRef.current = controller;
    const token = captureScope();
    const seq = ++catalogSeq.current;
    try {
      setCatalogError(null);
      const result = await organizationApi.listPermissions(controller.signal);
      if (isScopeCurrent(token) && seq === catalogSeq.current && !controller.signal.aborted) setCatalog(result.permissions ?? []);
    }
    catch (e) {
      if (isScopeCurrent(token) && seq === catalogSeq.current && !controller.signal.aborted) setCatalogError(errorNotice(e, '权限目录读取失败'));
    }
    finally {
      if (catalogAbortRef.current === controller) catalogAbortRef.current = null;
    }
  };
  const added = editing ? editing.next.filter(p => !editing.role.permissions.includes(p)) : [];
  const removed = editing ? editing.role.permissions.filter(p => !editing.next.includes(p)) : [];
  const editingDirty = Boolean(editing && owner && !isSuperAdmin(editing.role) && (added.length > 0 || removed.length > 0));
  const editUnsaved = useUnsavedGuard({ dirty: editingDirty });
  const currentDraftSnapshot = React.useMemo(() => (draft ? roleDraftSnapshot(draft) : null), [draft]);
  const draftDirty = Boolean(draft && initialDraftSnapshot !== null && currentDraftSnapshot !== initialDraftSnapshot);
  const draftUnsaved = useUnsavedGuard({ dirty: draftDirty });
  const openEditor = async (role: AdminRole) => { setSaveError(null); setEditing({ role, next: [...role.permissions] }); editUnsaved.restore(); await loadCatalog(); };
  const openCreate = async () => {
    const next: RoleDraft = { mode: 'create', name: '', description: '', template: '', permissions: [] };
    setSaveError(null); setDraft(next); setInitialDraftSnapshot(roleDraftSnapshot(next)); draftUnsaved.restore(); await loadCatalog();
  };
  const openRename = (role: AdminRole) => {
    const next: RoleDraft = { mode: 'rename', role, name: role.name, description: role.description ?? '', template: '', permissions: [] };
    setSaveError(null); setDraft(next); setInitialDraftSnapshot(roleDraftSnapshot(next)); draftUnsaved.restore();
  };
  const requestCloseEditing = () => { if (!busy && !submitLock.current) editUnsaved.guard(() => { setConfirming(false); setEditing(null); setSaveError(null); }); };
  const requestCloseDraft = () => { if (!busy && !submitLock.current) draftUnsaved.guard(() => { setDraft(null); setInitialDraftSnapshot(null); setSaveError(null); }); };
  const describe = (scope: string) => scopeLabel(scope, catalog?.find(c => c.scope === scope)?.description);
  const templates = (data?.roles ?? []).filter(r => !isSuperAdmin(r));
  const scopes = React.useMemo(() => (catalog ?? []).map(c => c.scope).filter(sc => sc !== '*'), [catalog]);
  const applyTemplate = (id: string) => {
    if (id.startsWith(TEMPLATE_PREFIX)) { const preset = JOB_TEMPLATES.find(t => TEMPLATE_PREFIX + t.id === id); return preset ? preset.permissions.filter(sc => scopes.includes(sc)) : []; }
    return templates.find(r => r.id === id)?.permissions.filter(sc => sc !== '*') ?? [];
  };
  React.useEffect(() => {
    if (!owner && !submitLock.current) {
      draftUnsaved.release();
      setConfirming(false);
      setDraft(null);
      setInitialDraftSnapshot(null);
      setRemoving(null);
    }
  }, [owner, draftUnsaved]);
  const save = async () => {
    if (!owner || !editing || busy || submitLock.current) return;
    const token = captureScope();
    const targetRole = editing.role;
    submitLock.current = true;
    setBusy(true); setSaveError(null);
    editUnsaved.release();
    try {
      await organizationApi.updateRolePermissions(targetRole.id, { addPermissions: added, removePermissions: removed });
      if (!isScopeCurrent(token)) return;
      toast(ui`已调整「${targetRole.name}」的权限`); setConfirming(false); setEditing(null); await load();
    } catch (e) { if (isScopeCurrent(token)) { editUnsaved.restore(); setSaveError(errorNotice(e, '权限未保存')); setConfirming(false); } }
    finally { if (isScopeCurrent(token)) { submitLock.current = false; setBusy(false); } }
  };
  const saveDraft = async () => {
    if (!owner || !draft || busy || submitLock.current) return;
    const name = draft.name.trim();
    if (!name) return setSaveError(staticNotice('请填写岗位名称'));
    if (draft.mode === 'create' && !draft.permissions.length) return setSaveError(staticNotice('请至少选择一项权限'));
    const token = captureScope();
    const currentDraft = draft;
    submitLock.current = true;
    setBusy(true); setSaveError(null);
    draftUnsaved.release();
    try {
      if (currentDraft.mode === 'create') {
        await organizationApi.createRole({ name, description: currentDraft.description.trim(), permissions: currentDraft.permissions });
        if (!isScopeCurrent(token)) return;
        toast(ui`已新建岗位「${name}」，可在“账号”中分配给成员`);
      } else if (currentDraft.role) {
        await organizationApi.updateRole(currentDraft.role.id, { name, description: currentDraft.description.trim() });
        if (!isScopeCurrent(token)) return;
        toast(ui`已保存岗位「${name}」`);
      }
      setDraft(null); setInitialDraftSnapshot(null); await load();
    } catch (e) { if (isScopeCurrent(token)) { draftUnsaved.restore(); setSaveError(errorNotice(e, '岗位未保存')); } }
    finally { if (isScopeCurrent(token)) { submitLock.current = false; setBusy(false); } }
  };
  const remove = async () => {
    if (!owner || !removing || busy || submitLock.current) return;
    const token = captureScope();
    const targetRole = removing;
    submitLock.current = true;
    setBusy(true); setSaveError(null);
    try {
      await organizationApi.deleteRole(targetRole.id);
      if (!isScopeCurrent(token)) return;
      toast(ui`已删除岗位「${targetRole.name}」`); setRemoving(null); await load();
    } catch (e) { if (isScopeCurrent(token)) setSaveError(errorNotice(e, '岗位未删除')); }
    finally { if (isScopeCurrent(token)) { submitLock.current = false; setBusy(false); } }
  };
  const removingHolders = removing ? holders(removing.id) : [];
  const visibleRoles = (data?.roles ?? []).filter(r => !isRetiredSystemRole(r) || holders(r.id).length > 0);
  const rolePagination = useTablePagination(visibleRoles.length, roleScopeKey);
  return <>
    {error && <FailureNotice title={"岗位读取失败"} detail={error} retry={() => void load()} />}
    {!owner && <div className="mist-section"><Pill plain>{uiText("只读")}</Pill></div>}
    {owner && <Toolbar right={<Button variant="primary" icon={Plus} onClick={() => void openCreate()}>{uiText("新建岗位")}</Button>}><span className="mist-note">{uiText("共 ")}{visibleRoles.length}{uiText(" 个岗位 · 自定义 ")}{visibleRoles.filter(r => !r.isSystem).length}{uiText(" 个")}</span></Toolbar>}
    <Card><DataTable ariaLabel={uiText("岗位")} rows={visibleRoles.slice(rolePagination.start, rolePagination.end)} rowKey={r => r.id} loading={loading && !data} onRowClick={r => void openEditor(r)} columns={[
      { key: 'name', header: '岗位', width: 'minmax(160px,1fr)', render: r => <><b>{r.name}</b> <Pill plain>{uiText(isRetiredSystemRole(r) ? '历史' : r.isSystem ? '系统' : '自定义')}</Pill></> },
      { key: 'users', header: '在岗', width: '80px', align: 'right', render: r => counts(r.id) },
      { key: 'permissions', header: '权限', width: 'minmax(260px,3fr)', render: r => r.permissions.includes('*') ? <span className="mist-note">{uiText("全部权限")}</span> : r.permissions.length ? <span>{jobSummary(r.permissions) || ui`${r.permissions.length} 项权限`}</span> : <span className="mist-note">{uiText("无")}</span> },
      ...(owner ? [{ key: 'edit', header: '', width: '260px', render: (r: AdminRole) => isSuperAdmin(r) ? <span className="mist-note">{uiText("不可调整")}</span> : <div className="mist-row" style={{ flexWrap: 'wrap' }} onClick={e => e.stopPropagation()}>
        <Button size="sm" icon={ShieldCheck} onClick={() => void openEditor(r)}>{uiText("调整权限")}</Button>
        {!r.isSystem && <><Button size="sm" icon={Pencil} aria-label={ui`编辑「${r.name}」`} onClick={() => openRename(r)}>{uiText("编辑")}</Button><Button size="sm" variant="quiet" icon={Trash2} aria-label={ui`删除「${r.name}」`} onClick={() => { setSaveError(null); setRemoving(r); }}>{uiText("删除")}</Button></>}
      </div> }] : [{ key: 'view', header: '', width: '120px', render: (r: AdminRole) => <Button size="sm" onClick={() => void openEditor(r)}>{uiText("查看权限")}</Button> }]),
    ]} empty={<EmptyState title={uiText("没有岗位")} />} footer={rolePagination.pages > 1 ? <Pagination page={rolePagination.page} pages={rolePagination.pages} onChange={rolePagination.setPage} /> : undefined} /></Card>

    <Drawer open={!!editing} onClose={requestCloseEditing} title={editing ? <span>{ui`${editing.role.name} · 权限`}</span> : ''} size="lg" sub={uiText(editing ? `${counts(editing.role.id)} 人在岗` : undefined)}
      footer={<div className="mist-row">{owner && editing && !isSuperAdmin(editing.role) && <Button variant="primary" disabled={!catalog || (!added.length && !removed.length)} onClick={() => setConfirming(true)}>{ui`保存（新增 ${added.length} · 移除 ${removed.length}）`}</Button>}<Button disabled={busy} onClick={requestCloseEditing}>{uiText("取消")}</Button></div>}>
      {editing && <>
        {saveError && <Banner tone="bad" title={uiText("未保存")}>{renderNotice(saveError)}</Banner>}
        {isSuperAdmin(editing.role) ? <Pill plain>{uiText("全部权限")}</Pill> : catalogError ? <Banner tone="bad" title={uiText("权限目录读取失败")} actions={<Button size="sm" onClick={() => void loadCatalog()}>{uiText("重试")}</Button>}>{renderNotice(catalogError)}</Banner> : !catalog ? <LoadingRows label="读取权限目录…" /> :
          <JobPermissionEditor catalog={scopes} value={editing.next} readOnly={busy || !owner} onChange={next => setEditing({ ...editing, next })} />}
      </>}
    </Drawer>
    <Dialog open={confirming} onClose={() => !busy && !submitLock.current && setConfirming(false)} tone="warn" title={editing ? <span>{ui`确认调整「${editing.role.name}」的权限`}</span> : ''}
      description={editing ? ui`影响 ${counts(editing.role.id)} 名在岗人员。` : undefined} preserveDescription
      footer={<div className="mist-row"><Button variant="primary" loading={busy} onClick={() => void save()}>{uiText("确认调整")}</Button><Button disabled={busy} onClick={() => setConfirming(false)}>{uiText("返回修改")}</Button></div>}>
      {added.length > 0 && <><b>{uiText("新增")}</b><ul>{added.map(sc => <li key={sc}>{describe(sc)}</li>)}</ul></>}
      {removed.length > 0 && <><b>{uiText("移除")}</b><ul>{removed.map(sc => <li key={sc}>{describe(sc)}</li>)}</ul></>}
    </Dialog>

    <Drawer open={!!draft} size={draft?.mode === 'create' ? 'lg' : undefined} onClose={requestCloseDraft} title={draft?.mode === 'create' ? uiText('新建岗位') : draft?.role ? <span>{ui`编辑「${draft.role.name}」`}</span> : ''}
      footer={<div className="mist-row"><Button variant="primary" loading={busy} disabled={busy || (draft?.mode === 'create' && !catalog)} onClick={() => void saveDraft()}>{draft?.mode === 'create' ? ui`创建岗位（${draft.permissions.length} 项权限）` : uiText('保存')}</Button><Button disabled={busy} onClick={requestCloseDraft}>{uiText("取消")}</Button></div>}>
      {draft && <>
        {saveError && <Banner tone="bad" title={uiText("未保存")}>{renderNotice(saveError)}</Banner>}
        <FormGrid cols={1}>
          <Field label={uiText("岗位名称")} required><TextInput aria-label={uiText("岗位名称")} disabled={busy} value={draft.name} maxLength={40} onChange={e => setDraft({ ...draft, name: e.target.value })} /></Field>
          <Field label={uiText("说明")}><TextArea aria-label={uiText("岗位说明")} disabled={busy} value={draft.description} maxLength={200} onChange={e => setDraft({ ...draft, description: e.target.value })} /></Field>
          {draft.mode === 'create' && <Field label={uiText("参照")}><Select aria-label={uiText("参照岗位")} disabled={busy || !catalog} value={draft.template} onChange={e => setDraft({ ...draft, template: e.target.value, permissions: e.target.value ? applyTemplate(e.target.value) : [] })} options={[{ value: '', label: uiText('从空白开始') }, ...templates.map(r => ({ value: r.id, label: r.name, preserveLabel: true })), ...JOB_TEMPLATES.filter(t => !templates.some(r => r.name === t.name)).map(t => ({ value: TEMPLATE_PREFIX + t.id, label: locale === 'en-US' ? `Common role · ${uiText(t.name)}` : `常见岗位 · ${t.name}`, preserveLabel: true }))]} /></Field>}
        </FormGrid>
        {draft.mode === 'create' && (catalogError ? <Banner tone="bad" title={uiText("权限目录读取失败")} actions={<Button size="sm" onClick={() => void loadCatalog()}>{uiText("重试")}</Button>}>{renderNotice(catalogError)}</Banner> : !catalog ? <LoadingRows label="读取权限目录…" /> :
          <JobPermissionEditor catalog={scopes} value={draft.permissions} readOnly={busy} onChange={permissions => setDraft({ ...draft, permissions })} />)}
      </>}
    </Drawer>
    <Dialog open={!!removing} onClose={() => !busy && !submitLock.current && setRemoving(null)} tone="warn" title={removing ? <span>{ui`删除岗位「${removing.name}」？`}</span> : ''}
      description={uiText(removingHolders.length ? `还有 ${removingHolders.length} 人在此岗位，请先为他们调岗后再删除。` : '删除后不可恢复；该岗位的权限组合一并移除，记入审计。')}
      footer={<div className="mist-row"><Button variant="danger" loading={busy} disabled={removingHolders.length > 0} onClick={() => void remove()}>{uiText("删除岗位")}</Button><Button disabled={busy} onClick={() => setRemoving(null)}>{uiText("取消")}</Button></div>}>
      {saveError && <Banner tone="bad" title={uiText("未删除")}>{renderNotice(saveError)}</Banner>}
      {removingHolders.length > 0 && <ul>{removingHolders.slice(0, 8).map(u => { const st = uiText(ACCOUNT_STATUS[u.status]?.label ?? u.status); return <li key={u.id}>{locale === 'en-US' ? `${u.displayName} (${st})` : `${u.displayName}（${st}）`}</li>; })}</ul>}
    </Dialog>
    {editUnsaved.dialog}
    {draftUnsaved.dialog}
  </>;
}

const AUDIT_ACTIONS: Record<string, string> = { login: '登录', register: '提交注册', create_user: '新建账号', reactivate_user: '重新启用账号', update_user: '修改账号', update_profile: '修改个人资料', reset_password: '重置密码', disable_account: '停用账号', enable_company_account: '启用公司账号', disable_company_account: '停用公司账号', update_account_assignment: '调整账号归属', appoint_initial_general_manager: '指定首位总经理', platform_company_enter: '进入公司后台', platform_company_exit: '退出公司后台', 'platform.company.settings.update': '调整公司设置', platform_company_settings_update: '调整公司设置', approve_register: '通过注册', reject_register: '拒绝注册', update_roles: '调整岗位', update_role_permissions: '调整岗位权限', create_role: '新建岗位', update_role: '编辑岗位', delete_role: '删除岗位', reset_mfa: '重置两步验证', enable_mfa: '开启两步验证', disable_mfa: '关闭两步验证', login_mfa_recovery: '用恢复码登录', logout_all_sessions: '退出所有设备', erase_personal_data: '清除个人数据', create_department: '新建部门', edit_department: '修改部门', retire_department: '裁撤部门', create_team: '新建小组', update_team: '修改小组', delete_team: '解散小组', add_team_member: '加入小组', remove_team_member: '移出小组', upsert_employee: '保存员工档案', delete_employee: '删除员工档案' };
const AUDIT_TARGETS: Record<string, string> = { UserAccount: '账号', Company: '公司', Department: '部门', Team: '小组', TeamMember: '小组成员', EmployeeProfile: '员工档案', Role: '岗位' };
type AuditLogRead =
  | { key: string; logs: AuditLogRow[]; total: number; error?: never }
  | { key: string; error: string; logs?: never; total?: never };

export function AdminAuditLog() {
  const session = useMistSession(), sessionKey = session.sessionKey;
  const liveSession = React.useRef(sessionKey);
  liveSession.current = sessionKey;
  const mountedRef = React.useRef(true);
  const exportLockRef = React.useRef<string | undefined>(undefined);
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      exportLockRef.current = undefined;
      flushPendingDownloadBlobs();
    };
  }, []);
  React.useLayoutEffect(() => {
    flushPendingDownloadBlobs();
    setPage(0);
    setTargetType('');
  }, [sessionKey]);
  // Keep actor names bound to the directory of the active session.
  const [directory, setDirectory] = React.useState<{ sessionKey: string; names: Record<string, string>; error?: NoticeText }>();
  React.useEffect(() => {
    let live = true;
    const controller = new AbortController();
    organizationApi.listAccounts(controller.signal).then(result => {
      if (live && !controller.signal.aborted) setDirectory({ sessionKey, names: Object.fromEntries((result.users ?? []).map(user => [user.id, user.displayName])) });
    }).catch(err => {
      if (live && !controller.signal.aborted) setDirectory({ sessionKey, names: {}, error: errorNotice(err, '操作人名单读取失败，暂显示编号') });
    });
    return () => { live = false; controller.abort(); };
  }, [sessionKey]);
  const directoryError = directory?.sessionKey === sessionKey ? directory.error : undefined;
  const person = (id: string | null | undefined) => {
    if (!id) return '—';
    const name = directory?.sessionKey === sessionKey ? directory.names[id] : undefined;
    return name ? <span title={id}>{name}</span> : <span title={directoryError ? uiText('操作人名单读取失败，暂显示编号') : undefined}><Mono preserve>{id}</Mono></span>;
  };

  const [page, setPage] = React.useState(0), [targetType, setTargetType] = React.useState('');
  const readKey = JSON.stringify([sessionKey, page, targetType]);
  const [read, setRead] = React.useState<AuditLogRead | null>(null);
  const listing = read?.key === readKey ? read : null;
  const size = 50, serial = React.useRef(0), loadAbortRef = React.useRef<AbortController | null>(null), exportAbortRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => {
    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
  }, [sessionKey]);
  const load = React.useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const run = ++serial.current;
    setRead(null);
    try {
      const result = await organizationApi.auditLogs({ limit: size, offset: page * size, targetType }, controller.signal);
      if (!Array.isArray(result.logs) || !Number.isSafeInteger(result.total) || result.total < 0) throw new Error('审计日志读取失败');
      if (run === serial.current && !controller.signal.aborted) setRead({ key: readKey, logs: result.logs, total: result.total });
    } catch (failure) {
      if (run === serial.current && !controller.signal.aborted) setRead({ key: readKey, error: message(failure, '审计日志读取失败') });
    } finally {
      if (loadAbortRef.current === controller) loadAbortRef.current = null;
    }
  }, [page, readKey, targetType]);
  React.useEffect(() => { void load(); return () => { serial.current++; loadAbortRef.current?.abort(); loadAbortRef.current = null; }; }, [load]);
  const loading = !listing, total = listing?.total;

  const [exportingFor, setExportingFor] = React.useState<string>();
  const [exportError, setExportError] = React.useState<{ key: string; error: string }>();
  const exporting = exportingFor === sessionKey;
  const canExportAudit = session.hasPermission('users:admin') && session.hasPermission('audit:export');
  const canExportAuditRef = React.useRef(canExportAudit);
  canExportAuditRef.current = canExportAudit;
  React.useEffect(() => {
    if (!canExportAudit && !exporting) setExportError(undefined);
  }, [canExportAudit, exporting]);
  const exportCsv = async () => {
    if (!canExportAuditRef.current || exporting || exportLockRef.current === sessionKey) return;
    exportLockRef.current = sessionKey;
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExportingFor(sessionKey);
    setExportError(undefined);
    try {
      const blob = await organizationApi.exportAuditLogs({ targetType }, controller.signal);
      if (!mountedRef.current || controller.signal.aborted || liveSession.current !== sessionKey) return;
      const filename = sanitizeExportFilename(`审计日志-${businessToday()}.csv`, 'audit-log.csv');
      downloadGeneratedBlob(blob, filename, { attach: true });
    } catch (failure) {
      if (mountedRef.current && !controller.signal.aborted && liveSession.current === sessionKey) setExportError({ key: readKey, error: message(failure, '审计日志导出未完成') });
    } finally {
      if (exportAbortRef.current === controller) exportAbortRef.current = null;
      if (exportLockRef.current === sessionKey) exportLockRef.current = undefined;
      if (mountedRef.current) setExportingFor(current => current === sessionKey ? undefined : current);
    }
  };

  return <>
    {listing?.error && <FailureNotice title="审计日志读取失败" detail={listing.error} retry={() => void load()} />}
    {directoryError && !listing?.error && <Banner tone="warn" title={uiText('操作人名单读取失败，暂显示编号')}>{renderNotice(directoryError)}</Banner>}
    {exportError?.key === readKey && <FailureNotice title="审计日志导出未完成" detail={exportError.error} retry={canExportAudit ? () => void exportCsv() : undefined} />}
    <Toolbar right={total === undefined ? undefined : <span className="mist-note">{uiText("共 ")}{total}{uiText(" 条 · 第 ")}{page + 1} / {Math.max(1, Math.ceil(total / size))}{uiText(" 页")}</span>}>
      <Field label={uiText("对象")}><Select aria-label={uiText("审计对象")} value={targetType} onChange={e => { setPage(0); setTargetType(e.target.value); }} options={[{ value: '', label: '全部对象' }, ...Object.entries(AUDIT_TARGETS).map(([value, label]) => ({ value, label }))]} /></Field>
      {canExportAudit && <Button icon={Download} loading={exporting} disabled={loading || exporting} onClick={() => void exportCsv()}>{uiText("导出 CSV")}</Button>}
      <Button disabled={total === undefined || page === 0} onClick={() => setPage(page - 1)}>{uiText("上一页")}</Button><Button disabled={total === undefined || (page + 1) * size >= total} onClick={() => setPage(page + 1)}>{uiText("下一页")}</Button>
    </Toolbar>
    {!listing?.error && <Card><DataTable ariaLabel={uiText("审计日志")} rows={listing?.logs ?? []} rowKey={r => r.id} loading={loading} columns={[
      { key: 'at', header: '时间', width: '170px', render: r => when(r.createdAt) },
      { key: 'actor', header: '操作人', width: 'minmax(140px,1fr)', preserveCell: true, render: r => person(r.actorId) },
      { key: 'action', header: '动作', width: 'minmax(120px,1fr)', render: r => Object.hasOwn(AUDIT_ACTIONS, r.action) ? AUDIT_ACTIONS[r.action] : r.action },
      { key: 'target', header: '对象', width: 'minmax(180px,2fr)', render: r => <>{Object.hasOwn(AUDIT_TARGETS, r.targetType) ? uiText(AUDIT_TARGETS[r.targetType]) : r.targetType} {r.targetType === 'UserAccount' ? person(r.targetId) : <Mono preserve>{r.targetId ?? ''}</Mono>}</> },
    ]} empty={<EmptyState title={uiText("没有审计记录")} description={uiText("调整对象筛选后再看。")} />} /></Card>}
  </>;
}
