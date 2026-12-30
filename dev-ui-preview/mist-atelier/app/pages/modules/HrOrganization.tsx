import { businessToday } from '../../runtime/businessClock';
import { shiftCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 人事管理：组织架构（部门 / 小组）与人员名册；员工档案与在职变动见 EmployeeFile。账号与岗位权限在“公司管理”，岗位即其中的公司岗位。范围按 2026-10-15 决定：不含考勤、请假、薪资、绩效、培训。 */
import React from 'react';
import { Building2, Plus, RefreshCw, UserPlus, Users } from 'lucide-react';
import { Banner, Button, Card, CardHeader, Checkbox, DataTable, Dialog, Drawer, EmptyState, Field, FormGrid, KeyValue, MistPage, PageHeader, Pagination, Pill, Select, sortTableRows, Tabs, TextArea, TextInput, Toolbar, useToast, type Column, type DataTableSort, TextLink } from '../../../../../components/mist';
import { PageNavigationGuardContext, runPageNavigationGuards, type PageNavigationGuard } from '../../../../../components/mist/pageNavigation';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { EmployeeFile } from './EmployeeFile';
import { useMistSession } from '../../runtime/auth';
import { useMistWorkspace } from '../../runtime/workspace';
import { useNav } from '../../nav';
import { canOpenCompanyAdmin } from '../../routeAccess';
import { attributeLabel, BUSINESS_ATTRIBUTES, departmentOptions, EMPLOYMENT_STATUS, organizationApi, OrganizationRequestError, ACCOUNT_STATUS, type BusinessAttribute, type EmployeeProfile, type OrgDepartment, type OrgJob, type OrgPerson, type OrgTeam } from '../../runtime/organization';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useUnsavedGuard } from './useUnsavedGuard';
import { useTablePagination } from './pageKit';

const message = (e: unknown, fallback: string) => e instanceof Error ? e.message : fallback;
type Directory = { people: OrgPerson[]; departments: OrgDepartment[]; jobs: OrgJob[]; positionNames: Record<string, string>; teams: OrgTeam[]; employees: EmployeeProfile[] };
type Open = { kind: 'dept' | 'team' | 'person'; id: string } | null;
type DeptForm = { kind: 'dept'; id?: string; name: string; attributes: BusinessAttribute[];headId:string;originalHeadId:string|null;originalUpdatedAt?:string };
type TeamForm = { kind: 'team'; id?: string; departmentId: string; name: string; description: string; originalUpdatedAt?: string };
type Form = DeptForm | TeamForm;
type Confirm = { kind: 'retire'; department: OrgDepartment; target: string } | { kind: 'dissolve'; team: OrgTeam } | { kind: 'remove'; team: OrgTeam; person: OrgPerson | { id: string; displayName: string } } | null;

function formSnapshot(f: Form): string {
  if (f.kind === 'dept') {
    return stableJson({
      kind: 'dept',
      id: f.id ?? null,
      name: f.name,
      attributes: [...f.attributes].sort(),
      headId: f.headId,
    });
  }
  return stableJson({
    kind: 'team',
    id: f.id ?? null,
    departmentId: f.departmentId,
    name: f.name,
    description: f.description,
  });
}

const STATUS_TONE: Record<string, 'ok' | 'warn' | 'neutral' | 'bad'> = { Probation: 'warn', Regular: 'ok', Suspended: 'bad', Resigned: 'neutral', Terminated: 'neutral' };
const STALE_CONFIRM_CODES = new Set(['ORG_VERSION_CONFLICT', 'ORG_STATUS_CONFLICT', 'TEAM_VERSION_CONFLICT', 'TEAM_DISSOLVED']);

function AttributePills({ values }: { values?: string[] }) {
  return values?.length ? <span className="mist-row" style={{ flexWrap: 'wrap', gap: 4 }}>{values.map(v => <Pill key={v} plain>{attributeLabel(v)}</Pill>)}</span> : <span className="mist-note">{uiText("未设业务属性")}</span>;
}

export function HrOrganizationPage() {
  useInterfaceLanguage();
  const session = useMistSession(), { route, go } = useNav();
  const tab = route.section === 'teams' ? 'org' : route.section === 'people' || route.section === 'positions' || route.id ? 'people' : 'org';
  return <MistPage><PageHeader title={uiText("人事管理")} />
    {!session.localMode && <Tabs<'org' | 'people'> value={tab} onChange={next => go('hr', undefined, { section: next })} options={[{ value: 'org', label: '组织架构', icon: Building2 }, { value: 'people', label: '人员', icon: Users, guideKey: 'hr.tab.people', guideLabel: uiText('人员') }]} />}
    <section className="mist-section"><HrOrganization part={tab} /></section>
  </MistPage>;
}

const DEPT_SORT_COLS: Array<Pick<Column<OrgDepartment>, 'key' | 'sortValue'>> = [
  { key: 'name', sortValue: d => d.name },
];

export function HrOrganization({ part }: { part: 'org' | 'people' }) {
  const locale = useInterfaceLanguage();
  const listSep = locale === 'en-US' ? ', ' : '、';
  const session = useMistSession(), workspace = useMistWorkspace(), { route, go } = useNav(), toast = useToast();
  const canRead = session.hasPermission('hr:read') || session.hasPermission('hr:write'), canWrite = session.hasPermission('hr:write');
  const canAssignHead=session.hasPermission('users:admin');
  const [data, setData] = React.useState<Directory | null>(null), [loading, setLoading] = React.useState(true), [error, setError] = React.useState('');
  const [open, setOpen] = React.useState<Open>(null), [form, setForm] = React.useState<Form | null>(null), [initialFormSnapshot, setInitialFormSnapshot] = React.useState<string | null>(null), [formError, setFormError] = React.useState(''), [refreshNotice, setRefreshNotice] = React.useState('');
  const [confirm, setConfirm] = React.useState<Confirm>(null), [busy, setBusy] = React.useState(false);
  const [operationError, setOperationError] = React.useState('');
  const [confirmConflict, setConfirmConflict] = React.useState(false);
  const [confirmRefreshNotice, setConfirmRefreshNotice] = React.useState('');
  const submitLock = React.useRef(false);
  const runLock = React.useRef(false);
  const submitSeq = React.useRef(0);
  const confirmSeqRef = React.useRef(0);
  const confirmOpenRef = React.useRef<Confirm>(null);
  confirmOpenRef.current = confirm;
  const aliveRef = React.useRef(true);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      submitSeq.current += 1;
      submitLock.current = false;
      runLock.current = false;
    };
  }, []);
  const [formConflict, setFormConflict] = React.useState(false);
  const currentFormSnapshot = React.useMemo(() => (form ? formSnapshot(form) : null), [form]);
  const dirty = Boolean(form && !formConflict && initialFormSnapshot !== null && currentFormSnapshot !== initialFormSnapshot);
  const unsaved = useUnsavedGuard({ dirty });
  const openForm = (next: Form) => {
    if (busy || submitLock.current || runLock.current) return;
    setFormConflict(false);
    setFormError('');
    setRefreshNotice('');
    setForm(next);
    setInitialFormSnapshot(formSnapshot(next));
    unsaved.restore();
  };
  const closeFormImmediate = () => {
    submitSeq.current += 1;
    submitLock.current = false;
    runLock.current = false;
    setBusy(false);
    setFormConflict(false);
    setForm(null);
    setInitialFormSnapshot(null);
    setFormError('');
    setRefreshNotice('');
  };
  const requestCloseForm = () => {
    if (!busy && !submitLock.current && !runLock.current) unsaved.guard(closeFormImmediate);
  };
  React.useEffect(() => { confirmSeqRef.current += 1; setOperationError(''); setConfirmConflict(false); setConfirmRefreshNotice(''); }, [open?.kind, open?.id, confirm?.kind]);
  const [query, setQuery] = React.useState(''), [deptFilter, setDeptFilter] = React.useState('');
  const [candidates, setCandidates] = React.useState<Array<{ id: string; displayName: string; email: string }> | null>(null), [candidate, setCandidate] = React.useState('');
  const serial = React.useRef(0);
  const loadAbortRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => { loadAbortRef.current?.abort(); loadAbortRef.current = null; }, []);
  const load = React.useCallback(async (opts?: { keepExistingOnError?: boolean }): Promise<boolean> => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const run = ++serial.current; setLoading(true);
    if (!opts?.keepExistingOnError) setError('');
    try {
      const [personnel, teams, employees] = await Promise.all([organizationApi.personnel(controller.signal), organizationApi.teams(controller.signal), organizationApi.employees(controller.signal)]);
      if (run === serial.current && !controller.signal.aborted) {
        setError('');
        setData({ people: personnel.personnel ?? [], departments: personnel.departments ?? [], jobs: personnel.jobs ?? [], positionNames: personnel.positionNames ?? {}, teams: (teams.teams ?? []).filter(t => t.status !== 'dissolved'), employees: employees.employees ?? [] });
        return true;
      }
      return false;
    } catch (e) {
      if (run === serial.current && !controller.signal.aborted && !opts?.keepExistingOnError) { setData(null); setError(message(e, '组织架构读取失败')); }
      return false;
    }
    finally {
      if (loadAbortRef.current === controller) loadAbortRef.current = null;
      if (run === serial.current && !controller.signal.aborted) setLoading(false);
    }
  }, []);
  const linkedPerson = React.useRef<string | undefined>(undefined);
  const linkedTeam = React.useRef<string | undefined>(undefined);
  React.useEffect(() => {
    submitSeq.current += 1;
    submitLock.current = false;
    runLock.current = false;
    linkedPerson.current = undefined;
    linkedTeam.current = undefined;
    setBusy(false);
    setError('');
    setData(null);
    setOpen(null);
    setFormConflict(false);
    setForm(null);
    setInitialFormSnapshot(null);
    setFormError('');
    setRefreshNotice('');
    setConfirm(null);
    setOperationError('');
    setConfirmConflict(false);
    setConfirmRefreshNotice('');
    setQuery('');
    setDeptFilter('');
    setCandidates(null);
    setCandidate('');
    setCandidatesError('');
    if (!session.localMode && canRead) void load();
    else setLoading(false);
    return () => { serial.current++; };
  }, [session.sessionKey, session.localMode, canRead, load]);

  React.useEffect(() => {
    if (route.section === 'teams') { linkedPerson.current = undefined; return; }
    if (!route.id) { linkedPerson.current = undefined; return; }
    if (route.id !== linkedPerson.current && data?.people.some(person => person.id === route.id)) {
      linkedPerson.current = route.id; setOpen({ kind: 'person', id: route.id });
    }
  }, [route.id, route.section, data]);
  React.useEffect(() => {
    if (route.section !== 'teams' || !route.id) { linkedTeam.current = undefined; return; }
    if (route.id !== linkedTeam.current && data?.teams.some(team => team.id === route.id)) {
      linkedTeam.current = route.id; setOpen({ kind: 'team', id: route.id });
    }
  }, [route.id, route.section, data]);
  const root = data?.departments.find(d => !d.parentId) ?? null;
  const departments = React.useMemo(() => (data?.departments ?? []).filter(d => d.parentId), [data?.departments]);
  const person = (userId: string) => data?.people.find(p => p.id === userId);
  const headCandidates=(data?.people??[]).filter(p=>{
    const profiles=data?.employees.filter(e=>e.userId===p.id)??[];
    return p.status==='active'&&(!profiles.length||profiles.some(e=>e.employmentStatus==='Probation'||e.employmentStatus==='Regular'));
  });
  const selectedHead=form?.kind==='dept'&&form.headId?person(form.headId):undefined;
  const hasOldMainReviews=form?.kind==='dept'&&!!form.id&&canAssignHead&&session.hasPermission('orders:read')&&(form.headId||null)!==form.originalHeadId&&(workspace.state?.orders??[]).some(order=>order.governance?.rounds?.some(round=>{
    if(round.status!=='pending')return false;
    const source=round.approvalSource;
    return source?.schemaVersion===1&&!!session.user?.companyId&&source.companyId===session.user.companyId&&source.departmentSnapshotId===form.id||!!form.originalHeadId&&round.reviewerIds.includes(form.originalHeadId);
  }));
  const headRoleHint = selectedHead ? uiText('设为部门负责人后，自动获得本部门全部视野与部门主管审批权限') : '';
  const headHint=[selectedHead?.department&&form?.kind==='dept'&&selectedHead.departmentId!==form.id?ui`负责人来自${selectedHead.department}`:'',headRoleHint,hasOldMainReviews?uiText('原主单待审保留原指派'):''].filter(Boolean).join(' · ');
  const headOptions=headCandidates.map(p=>({value:p.id,label:p.displayName+(p.department?' · '+p.department:''),preserveLabel:true}));
  if(form?.kind==='dept'&&form.headId&&!headOptions.some(o=>o.value===form.headId))headOptions.unshift({value:form.headId,label:ui`${selectedHead?.displayName||uiText('原负责人')}（已不可用）`,preserveLabel:true});
  const activeMembers = (team: OrgTeam) => team.members.filter(m => !m.leftAt);
  const teamsOf = (userId: string) => (data?.teams ?? []).filter(t => activeMembers(t).some(m => m.userId === userId));
  const teamNamesOf = (userId: string) => teamsOf(userId).map(t => t.name).join(listSep);
  const openDept = open?.kind === 'dept' ? departments.find(d => d.id === open.id) ?? null : null;
  const openTeam = open?.kind === 'team' ? data?.teams.find(t => t.id === open.id) ?? null : null;
  const teamScope = workspace.state?.teamScopes?.find(scope => scope.teamId === openTeam?.id);
  const hasAccessHiddenMeta = Array.isArray(workspace.workspace?.access?.hidden);
  const canReadCustomersInOrg = session.hasPermission('relations:read') || (!hasAccessHiddenMeta && session.hasPermission('hr:read'));
  const canReadSuppliersInOrg = session.hasPermission('suppliers:read') || (!hasAccessHiddenMeta && session.hasPermission('hr:read'));
  const scopeConditions = (teamScope?.conditions ?? []).map(condition => [
    condition.customerId ? (canReadCustomersInOrg ? (workspace.state?.customers.find(customer => customer.id === condition.customerId)?.name ?? uiText('指定客户')) : uiText('指定客户')) : '',
    condition.line === 'fabric' ? uiText('面料') : condition.line === 'garment' ? uiText('成衣') : '',
    condition.season ?? '',
    condition.supplierId ? (canReadSuppliersInOrg ? (workspace.state?.market?.suppliers.find(supplier => supplier.id === condition.supplierId)?.name ?? uiText('指定供应商/工厂')) : uiText('指定供应商/工厂')) : '',
  ].filter(Boolean).join(' · '));
  const openPerson = open?.kind === 'person' ? person(open.id) ?? null : null;
  const employeeByUserId = React.useMemo(() => {
    const map = new Map<string, EmployeeProfile>();
    for (const e of data?.employees ?? []) {
      if (!map.has(e.userId)) map.set(e.userId, e);
    }
    return map;
  }, [data?.employees]);
  const employeeOf = (userId: string) => employeeByUserId.get(userId) ?? null;
  const scopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${workspace.workspace?.id ?? ''}`;
  const [deptSort, setDeptSort] = React.useState<DataTableSort | null>(null);
  const [peopleSort, setPeopleSort] = React.useState<DataTableSort | null>(null);
  const prevSortScopeRef = React.useRef(scopeKey);
  const effectiveDeptSort = prevSortScopeRef.current !== scopeKey ? null : deptSort;
  const effectivePeopleSort = prevSortScopeRef.current !== scopeKey ? null : peopleSort;
  React.useEffect(() => {
    if (prevSortScopeRef.current !== scopeKey) {
      prevSortScopeRef.current = scopeKey;
      setDeptSort(null);
      setPeopleSort(null);
    }
  }, [scopeKey]);
  const people = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const namesOf = (userId: string) => (data?.teams ?? []).filter(t => t.members.some(m => !m.leftAt && m.userId === userId)).map(t => t.name).join(' ');
    return (data?.people ?? []).filter(p => (!deptFilter || p.departmentId === deptFilter) && (!q || [p.displayName, p.email, p.department ?? '', namesOf(p.id)].join(' ').toLowerCase().includes(q)));
  }, [data?.people, data?.teams, deptFilter, query]);
  const peopleSortCols = React.useMemo<Array<Pick<Column<OrgPerson>, 'key' | 'sortValue'>>>(() => [
    { key: 'name', sortValue: p => p.displayName },
    { key: 'position', sortValue: p => p.roles.join() },
    { key: 'employment', sortValue: p => employeeByUserId.get(p.id)?.employmentStatus ?? '' },
  ], [employeeByUserId]);
  const sortedDepartments = React.useMemo(() => sortTableRows(departments, DEPT_SORT_COLS, effectiveDeptSort), [departments, effectiveDeptSort]);
  const sortedPeople = React.useMemo(() => sortTableRows(people, peopleSortCols, effectivePeopleSort), [people, peopleSortCols, effectivePeopleSort]);
  const deptPagination = useTablePagination(sortedDepartments.length, scopeKey);
  const peoplePagination = useTablePagination(sortedPeople.length, JSON.stringify([scopeKey, query, deptFilter]));

  const [candidatesError, setCandidatesError] = React.useState('');
  React.useEffect(() => {
    setCandidates(null); setCandidate(''); setCandidatesError('');
    if (!openTeam || !canWrite) return;
    let live = true;
    const controller = new AbortController();
    organizationApi.memberCandidates(openTeam.id, controller.signal).then(
      r => { if (live && !controller.signal.aborted) setCandidates(r.users ?? []); },
      err => { if (live && !controller.signal.aborted) { setCandidates([]); setCandidatesError(message(err, '候选成员读取失败，请重试')); } },
    );
    return () => { live = false; controller.abort(); };
  }, [openTeam?.id, openTeam?.memberCount, canWrite]);

  const run = async (action: () => Promise<unknown>, done: string, onError?: (err: unknown) => void) => {
    if (busy || runLock.current || submitLock.current) return false;
    const seq = ++submitSeq.current;
    runLock.current = true;
    setBusy(true); setOperationError('');
    try {
      await action();
      if (!aliveRef.current || seq !== submitSeq.current) return false;
      toast(done);
      await load();
      return aliveRef.current && seq === submitSeq.current;
    } catch (e) {
      if (aliveRef.current && seq === submitSeq.current) {
        setOperationError(message(e, '操作未完成'));
        onError?.(e);
      }
      return false;
    } finally {
      if (seq === submitSeq.current) {
        runLock.current = false;
        if (aliveRef.current) setBusy(false);
      }
    }
  };
  React.useEffect(() => {
    if (!canWrite && !busy && !submitLock.current && !runLock.current) {
      unsaved.release();
      setForm(null);
      setInitialFormSnapshot(null);
      setFormConflict(false);
      setConfirm(null);
      setConfirmConflict(false);
    }
  }, [canWrite, busy, unsaved]);
  const submit = async () => {
    if (!canWrite || !form || busy || submitLock.current || runLock.current) return;
    setFormError('');
    if (form.kind === 'dept' && !form.name.trim()) return setFormError('请填写部门名称');
    if (form.kind === 'dept' && !form.id && !root) return setFormError('没有找到公司根部门，无法新建');
    if(form.kind==='dept'&&(form.headId||null)!==form.originalHeadId&&!canAssignHead)return setFormError('当前账号不能设置部门负责人');
    if(form.kind==='dept'&&form.id&&!form.originalUpdatedAt)return setFormError('部门资料不可用，请重新打开后核对。');
    if (form.kind === 'team' && (!form.name.trim() || !form.departmentId)) return setFormError('请填写小组名称并选择所属部门');
    if (form.kind === 'team' && form.id && !form.originalUpdatedAt) return setFormError('小组资料不可用，请重新打开后核对。');
    const seq = ++submitSeq.current;
    const submittedForm = form;
    submitLock.current = true;
    setBusy(true);
    unsaved.release();
    try {
      if (submittedForm.kind === 'dept') {
        // An unrelated HR edit must preserve any newer appointment made after this form opened.
        const head=canAssignHead&&(submittedForm.headId||null)!==submittedForm.originalHeadId?{headId:submittedForm.headId||null,...(submittedForm.id?{expectedHeadId:submittedForm.originalHeadId}:{})}:{};
        if (submittedForm.id) await organizationApi.updateDepartment(submittedForm.id, { name: submittedForm.name.trim(), businessAttributes: submittedForm.attributes,expectedUpdatedAt:submittedForm.originalUpdatedAt!,...head });
        else await organizationApi.createDepartment({ name: submittedForm.name.trim(), parentId: root!.id, businessAttributes: submittedForm.attributes,...head });
      } else if (submittedForm.kind === 'team') {
        if (submittedForm.id) await organizationApi.updateTeam(submittedForm.id, {
          name: submittedForm.name.trim(),
          description: submittedForm.description.trim(),
          expectedUpdatedAt: submittedForm.originalUpdatedAt!,
        });
        else await organizationApi.createTeam({ name: submittedForm.name.trim(), departmentId: submittedForm.departmentId, description: submittedForm.description.trim() || undefined });
      }
      if (!aliveRef.current || seq !== submitSeq.current) return;
      toast(submittedForm.id ? '已保存' : submittedForm.kind === 'dept' ? '部门已新建' : '小组已新建');
      setForm(null); setInitialFormSnapshot(null); await load();
    } catch (e) {
      if (!aliveRef.current || seq !== submitSeq.current) return;
      const msg = message(e, '保存未完成');
      // 部门/小组乐观锁冲突（409 / 重新打开后核对）无法在当前陈旧版本上重提，释放守卫避免阻拦用户取消重开。
      const isEditingEntity = (submittedForm.kind === 'dept' || submittedForm.kind === 'team') && !!submittedForm.id;
      const staleConflict = isEditingEntity && ((e instanceof OrganizationRequestError && e.status === 409) || msg.includes('重新打开后核对'));
      if (!staleConflict) unsaved.restore();
      setFormError(msg);
      // 保留当前输入与版本并释放提交锁，允许在刷新期间取消关闭；load() 期间 loading=true 仍禁用保存与修改部门/小组。
      // finally 按 submitSeq 校验归属，避免旧刷新结束后误释放新一轮提交锁。
      setRefreshNotice('');
      if (isEditingEntity && staleConflict) {
        setFormConflict(true);
        if (seq === submitSeq.current) {
          submitLock.current = false;
          if (aliveRef.current) setBusy(false);
        }
        const refreshed = await load({ keepExistingOnError: true });
        if (refreshed && !msg.includes('重新打开后核对') && aliveRef.current && seq === submitSeq.current) {
          setRefreshNotice('资料已刷新，请关闭后重新打开。');
        }
      }
    } finally {
      if (seq === submitSeq.current) {
        submitLock.current = false;
        if (aliveRef.current) setBusy(false);
      }
    }
  };
  const decide = async () => {
    if (!canWrite || !confirm || confirmConflict) return;
    let conflictError: unknown = null;
    const ok = confirm.kind === 'retire'
      ? await run(() => organizationApi.retireDepartment(confirm.department.id, confirm.target || undefined, confirm.department.updatedAt), '部门已裁撤', e => { conflictError = e; })
      : confirm.kind === 'dissolve'
        ? await run(() => organizationApi.dissolveTeam(confirm.team.id, confirm.team.updatedAt), '小组已解散，成员保留在原部门', e => { conflictError = e; })
        : await run(() => organizationApi.removeMember(confirm.team.id, confirm.person.id), '已移出小组');
    if (ok) { if (confirm.kind !== 'remove') setOpen(null); setConfirm(null); return; }
    if (conflictError && (confirm.kind === 'retire' || confirm.kind === 'dissolve')) {
      const msg = message(conflictError, '操作未完成');
      const code = conflictError instanceof OrganizationRequestError ? conflictError.code : undefined;
      const isStaleVersion = conflictError instanceof OrganizationRequestError
        && conflictError.status === 409
        && typeof code === 'string'
        && STALE_CONFIRM_CODES.has(code);
      if (isStaleVersion) {
        const myConfirmSeq = confirmSeqRef.current;
        setConfirmConflict(true);
        setConfirmRefreshNotice('');
        const refreshed = await load();
        if (refreshed && aliveRef.current && confirmSeqRef.current === myConfirmSeq && confirmOpenRef.current && !msg.includes('重新打开后核对')) {
          setConfirmRefreshNotice('资料已刷新，请关闭后重新打开。');
        }
      }
    }
  };

  const parentRegisterGuard = React.useContext(PageNavigationGuardContext);
  const employeeGuardsRef = React.useRef<PageNavigationGuard[]>([]);
  const registerEmployeeGuard = React.useCallback((guard: PageNavigationGuard) => {
    employeeGuardsRef.current.push(guard);
    const unregisterParent = parentRegisterGuard?.(guard);
    return () => {
      employeeGuardsRef.current = employeeGuardsRef.current.filter(g => g !== guard);
      unregisterParent?.();
    };
  }, [parentRegisterGuard]);
  const guardEmployeeLeave = React.useCallback((proceed: () => void) => {
    runPageNavigationGuards(employeeGuardsRef.current, proceed);
  }, []);
  const selectOpen = React.useCallback((next: Open) => {
    if (open?.kind === 'person' && (next?.kind !== 'person' || next.id !== open.id)) {
      guardEmployeeLeave(() => setOpen(next));
      return;
    }
    setOpen(next);
  }, [open, guardEmployeeLeave]);

  if (session.localMode) return <Banner variant="status" tone="neutral" title={uiText("本机演示模式没有组织架构")}>{uiText("连接公司服务器后维护。")}</Banner>;
  if (!canRead && !busy && !submitLock.current && !runLock.current) return <Banner variant="status" tone="neutral" title={uiText("当前账号没有人事查看权限")} />;
  if (error) return <><FailureNotice title="组织架构读取失败" detail={error} retry={() => void load()} />{unsaved.dialog}</>;
  const refresh = <Button icon={RefreshCw} loading={loading} onClick={() => void load()}>{uiText("重新读取")}</Button>;

  const deptColumns: Column<OrgDepartment>[] = [
    { key: 'name', header: '部门', width: 'minmax(160px,1.2fr)', render: d => <b>{d.name}</b>, sortValue: d => d.name },
    { key: 'head', header: '部门负责人', width: '120px', render: d => { const name = d.headId ? person(d.headId)?.displayName : undefined; return d.headId ? (name ? <span>{name}</span> : <span className="mist-note">{uiText("已不可用")}</span>) : <span className="mist-note">{uiText("未指定")}</span>; } },
    { key: 'attributes', header: '业务属性', width: 'minmax(200px,2fr)', render: d => <AttributePills values={d.businessAttributes} /> },
    { key: 'teams', header: '小组', width: '80px', align: 'right', render: d => data?.teams.filter(t => t.departmentId === d.id).length ?? 0 },
    { key: 'people', header: '人员', width: '80px', align: 'right', render: d => data?.people.filter(p => p.departmentId === d.id && p.status === 'active').length ?? 0 },
  ];
  const personColumns: Column<OrgPerson>[] = [
    { key: 'name', header: '姓名 / 邮箱', width: 'minmax(200px,2fr)', render: p => <><b>{p.displayName}</b><div className="mist-note">{p.email}</div></>, sortValue: p => p.displayName },
    { key: 'department', header: '任职部门', width: 'minmax(112px,1fr)', render: p => p.department ? <span>{p.department}</span> : <span className="mist-note">{uiText("未分配")}</span> },
    { key: 'team', header: '小组', width: 'minmax(112px,1fr)', hideOnMobile: true, render: p => { const names = teamNamesOf(p.id); return names ? <span>{names}</span> : <span className="mist-note">{uiText("未入组")}</span>; } },
    { key: 'position', header: '岗位', width: 'minmax(120px,1.2fr)', render: p => p.roles.length ? <span>{p.roles.join(listSep)}</span> : <span className="mist-note">{uiText("未设岗位")}</span>, sortValue: p => p.roles.join() },
    { key: 'employment', header: '在职', width: '90px', render: p => { const e = employeeOf(p.id); return e ? <Pill tone={STATUS_TONE[e.employmentStatus] ?? 'neutral'}>{uiText(EMPLOYMENT_STATUS[e.employmentStatus] ?? e.employmentStatus)}</Pill> : <span className="mist-note">{uiText("未建档")}</span>; }, sortValue: p => employeeOf(p.id)?.employmentStatus ?? '' },
    { key: 'status', header: '账号', width: '90px', render: p => <Pill tone={ACCOUNT_STATUS[p.status]?.tone ?? 'neutral'}>{uiText(ACCOUNT_STATUS[p.status]?.label ?? p.status)}</Pill> },
  ];
  const teamsIn = (departmentId: string) => (data?.teams ?? []).filter(t => t.departmentId === departmentId);
  // fin69：30 天内到期（含已过期未续）的劳动合同，排除已停用账号与离职员工。
  const today = businessToday(), soon = shiftCalendarDay(today, 30);
  const canOpenAdmin = !session.canAccessView || canOpenCompanyAdmin(session.canAccessView, session.hasPermission);
  const expiring = (data?.employees ?? []).filter(e => {
    const account = person(e.userId);
    if (!account || account.status !== 'active') return false;
    return e.contractEnd && e.contractEnd <= soon && !['Resigned', 'Terminated'].includes(e.employmentStatus);
  }).sort((a, b) => (a.contractEnd || '').localeCompare(b.contractEnd || ''));
  return <>
    {part === 'people' && expiring.length > 0 && <Banner tone="warn" title={ui`劳动合同 30 天内到期 · ${expiring.length} 人`} preserveTitle>{expiring.slice(0, 6).map(e => <span key={e.userId} className="mist-row" style={{ gap: 6 }}><TextLink preserveLabel onClick={() => selectOpen({ kind: 'person', id: e.userId })}>{e.displayName || e.employeeNo}</TextLink><span className={e.contractEnd! < today ? 'mist-tone-bad' : 'mist-note'}>{e.contractEnd}</span></span>)}</Banner>}
    <section className="mist-section">{part === 'org' ? <>
      <Toolbar right={<>{refresh}{canWrite && <Button variant="primary" icon={Plus} disabled={!data} title={uiText(!data ? '正在读取组织架构' : undefined)} data-ai-guide="hr.create-dept" data-ai-guide-label={uiText("新建部门")} onClick={() => openForm({ kind: 'dept', name: '', attributes: [],headId:'',originalHeadId:null })}>{uiText("新建部门")}</Button>}</>}>
        <span />
      </Toolbar>
      <Card><DataTable ariaLabel={uiText("部门")} rows={sortedDepartments.slice(deptPagination.start, deptPagination.end)} rowKey={d => d.id} loading={loading && !data} selectedKey={openDept?.id ?? null} onRowClick={d => setOpen({ kind: 'dept', id: d.id })} columns={deptColumns} sort={effectiveDeptSort} onSortChange={next => { setDeptSort(next); deptPagination.setPage(1); }} sortRowsExternally
        empty={<EmptyState title={uiText("还没有部门")} />} footer={deptPagination.pages > 1 ? <Pagination page={deptPagination.page} pages={deptPagination.pages} onChange={deptPagination.setPage} /> : undefined} /></Card>

    </> : <>
      <Toolbar right={<>{refresh}{session.hasPermission('users:admin') && canOpenAdmin && <Button variant="primary" icon={Plus} onClick={() => go('company-settings', 'new', { section: 'accounts' })}>{uiText("新建账号")}</Button>}</>}>
        <Field label={uiText("搜索")}><TextInput aria-label={uiText("搜索人员")} placeholder={uiText("姓名、邮箱、部门或小组")} value={query} onChange={e => setQuery(e.target.value)} /></Field>
        <Field label={uiText("部门")}><Select aria-label={uiText("部门筛选")} value={deptFilter} onChange={e => setDeptFilter(e.target.value)} options={[{ value: '', label: '全部部门' }, ...departmentOptions(data?.departments ?? [])]} /></Field>
      </Toolbar>
      <Card><DataTable ariaLabel={uiText("全部人员")} rows={sortedPeople.slice(peoplePagination.start, peoplePagination.end)} rowKey={p => p.id} loading={loading && !data} selectedKey={openPerson?.id ?? null} onRowClick={p => selectOpen({ kind: 'person', id: p.id })} columns={personColumns} sort={effectivePeopleSort} onSortChange={next => { setPeopleSort(next); peoplePagination.setPage(1); }} sortRowsExternally
        empty={<EmptyState title={uiText(data?.people.length ? '没有符合条件的人员' : '还没有公司人员')} />} footer={peoplePagination.pages > 1 ? <Pagination page={peoplePagination.page} pages={peoplePagination.pages} onChange={peoplePagination.setPage} /> : undefined} /></Card>
    </>}</section>

    <Drawer open={!!openDept && !form} onClose={() => setOpen(null)} title={openDept?.name ? <span>{openDept.name}</span> : ''} sub={uiText("部门")}
      footer={openDept && canWrite && <div className="mist-row">
        <Button variant="primary" icon={Plus} data-ai-guide="hr.create-team" data-ai-guide-label={uiText("新建小组")} data-ai-sensitive="false" onClick={() => openForm({ kind: 'team', departmentId: openDept.id, name: '', description: '' })}>{uiText("新建小组")}</Button>
        <Button disabled={loading} onClick={() => openForm({ kind: 'dept', id: openDept.id, name: openDept.name, attributes: [...(openDept.businessAttributes ?? [])],headId:openDept.headId??'',originalHeadId:openDept.headId??null,originalUpdatedAt:openDept.updatedAt })}>{uiText("修改部门")}</Button>
        <Button variant="danger" disabled={loading} onClick={() => setConfirm({ kind: 'retire', department: openDept, target: '' })}>{uiText("裁撤部门")}</Button>
      </div>}>
      {openDept && <>
        {operationError && <Banner tone="bad" title={uiText("操作未完成")} preserveText>{uiText(operationError)}</Banner>}
        <KeyValue items={[{ label: '业务属性', value: <AttributePills values={openDept.businessAttributes} /> },{label:'部门负责人',value:openDept.headId?person(openDept.headId)?.displayName||uiText('负责人已不可用'):uiText('未指定')}, { label: '启用人员', value: data?.people.filter(p => p.departmentId === openDept.id && p.status === 'active').length ?? 0 }]} />
        <CardHeader title={uiText("小组")} sub={ui`${teamsIn(openDept.id).length} 个`} />
        {teamsIn(openDept.id).length ? <DataTable ariaLabel={uiText("部门小组")} rows={teamsIn(openDept.id)} rowKey={t => t.id} onRowClick={t => setOpen({ kind: 'team', id: t.id })} columns={[
          { key: 'name', header: '小组', render: t => <><b>{t.name}</b>{t.description && <div className="mist-note">{t.description}</div>}</> },
          { key: 'members', header: '成员', width: '72px', align: 'right', render: t => t.memberCount },
        ]} /> : <EmptyState compact title={uiText("还没有小组")} />}
        <CardHeader title={uiText("人员")} />
        {(data?.people ?? []).filter(p => p.departmentId === openDept.id).map(p => <p key={p.id} className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}><Button variant="quiet" size="sm" onClick={() => setOpen({ kind: 'person', id: p.id })}><span>{p.displayName}</span></Button>{openDept.headId === p.id && <Pill tone="accent">{uiText("部门负责人")}</Pill>}<span className="mist-note">{[p.roles.join(listSep), teamNamesOf(p.id) || uiText('未入组'), p.status !== 'active' ? uiText(ACCOUNT_STATUS[p.status]?.label ?? p.status) : ''].filter(Boolean).join(' · ')}</span></p>)}
      </>}
    </Drawer>

    <Drawer open={!!openTeam && !form} onClose={() => setOpen(null)} title={openTeam?.name ? <span>{openTeam.name}</span> : ''} sub={openTeam ? (openTeam.department ? <span>{uiText('小组')} · {openTeam.department}</span> : uiText('小组')) : undefined}
      footer={openTeam && canWrite && <div className="mist-row">
        <Button disabled={loading} onClick={() => openForm({ kind: 'team', id: openTeam.id, departmentId: openTeam.departmentId, name: openTeam.name, description: openTeam.description ?? '', originalUpdatedAt: openTeam.updatedAt })}>{uiText("修改小组")}</Button>
        <Button variant="danger" disabled={loading} onClick={() => setConfirm({ kind: 'dissolve', team: openTeam })}>{uiText("解散小组")}</Button>
        <Button variant="quiet" onClick={() => setOpen({ kind: 'dept', id: openTeam.departmentId })}>{uiText("返回部门")}</Button>
      </div>}>
      {openTeam && <>
        {operationError && <Banner tone="bad" title={uiText("操作未完成")} preserveText>{uiText(operationError)}</Banner>}
        <KeyValue items={[{ label: '所属部门', value: openTeam.department ?? '—' }, { label: '业务属性', value: <AttributePills values={openTeam.businessAttributes} /> }, { label: '说明', value: openTeam.description || '—' }]} />
        {canWrite && workspace.workspace?.access?.companyLibrary && <>
          <CardHeader title={uiText('业务范围')} tools={canOpenAdmin ? <Button size="sm" variant="quiet" onClick={() => go('company-settings', openTeam.id, { section: 'teams' })}>{uiText('配置业务范围')}</Button> : undefined} />
          {teamScope ? <KeyValue items={[
            { label: '范围条件', value: scopeConditions.length ? <div className="mist-col">{scopeConditions.map((label, index) => <span key={index}>{label}</span>)}</div> : uiText('无') },
            { label: '手选业务', value: ui`${teamScope.picks.length} 笔` }, { label: '排除业务', value: ui`${teamScope.exclusions.length} 笔` },
          ]} /> : <p className="mist-note">{uiText('未设置范围')}</p>}
        </>}
        <CardHeader title={uiText("成员")} sub={ui`${openTeam.memberCount} 人`} />
        {activeMembers(openTeam).length ? activeMembers(openTeam).map(m => { const p = person(m.userId); const displayName = p?.displayName ?? uiText('已移除成员'); return <p key={m.id} className="mist-row"><b style={{ flexShrink: 0 }}>{displayName}</b><span className="mist-note" style={{ flex: 1 }}>{p?.email}</span>{canWrite && <Button size="sm" variant="quiet" disabled={busy} onClick={() => setConfirm({ kind: 'remove', team: openTeam, person: p ?? { id: m.userId, displayName } })}>{uiText("移出")}</Button>}</p>; }) : <EmptyState compact title={uiText("还没有成员")} />}
        {canWrite && <div className="mist-section"><Field label={uiText("加入成员")}>
          {candidatesError && <Banner tone="bad" title={uiText('候选成员读取失败，请重试')} preserveText>{uiText(candidatesError)}</Banner>}
          <div className="mist-row" style={{ flexWrap: 'wrap' }}><span style={{ display: 'flex', flexDirection: 'column', flex: '1 1 180px', minWidth: 0 }}><Select aria-label={uiText("选择成员")} value={candidate} disabled={busy || !candidates?.length} placeholder={uiText(candidates === null ? '读取中' : candidatesError ? '读取失败' : candidates.length ? '选择人员' : '没有可加入的人员')} onChange={e => setCandidate(e.target.value)} options={(candidates ?? []).map(c => ({ value: c.id, label: `${c.displayName}（${c.email}）`, preserveLabel: true }))} /></span>
            <Button icon={UserPlus} disabled={!candidate || busy} title={uiText(busy ? '正在处理' : !candidate ? '请先选择人员' : undefined)} data-ai-sensitive="true" onClick={() => void run(() => organizationApi.addMember(openTeam.id, candidate), '已加入小组')}>{uiText("加入")}</Button></div>
        </Field></div>}
      </>}
    </Drawer>


    <Drawer open={!!openPerson && !form} onClose={() => selectOpen(null)} title={openPerson?.displayName ? <span>{openPerson.displayName}</span> : ''} sub={openPerson?.email ? <span>{openPerson.email}</span> : undefined}>
      {openPerson && <>
        {operationError && <Banner tone="bad" title={uiText("操作未完成")} preserveText>{uiText(operationError)}</Banner>}
        {session.hasPermission('users:admin') && canOpenAdmin && <Button size="sm" onClick={() => go('company-settings', openPerson.id, { section: 'accounts' })}>{uiText("账号与岗位")}</Button>}
        <KeyValue items={[{ label: '任职部门', value: openPerson.department ?? uiText('未分配') }, { label: '小组', value: teamNamesOf(openPerson.id) || uiText('未入组') }, { label: '岗位', value: openPerson.roles.join(listSep) || uiText('未设岗位') }, { label: '账号状态', value: uiText(ACCOUNT_STATUS[openPerson.status]?.label ?? openPerson.status) }]} />
        <PageNavigationGuardContext.Provider value={registerEmployeeGuard}>
          <EmployeeFile person={openPerson} departments={data?.departments ?? []} jobs={data?.jobs ?? []} positionNames={data?.positionNames ?? {}} nameOf={id => person(id)?.displayName} onChanged={load} />
        </PageNavigationGuardContext.Provider>
      </>}
    </Drawer>

    <Drawer open={!!form} onClose={requestCloseForm} title={uiText(form?.kind === 'dept' ? (form.id ? '修改部门' : '新建部门') : form?.id ? '修改小组' : '新建小组')}
      footer={<div className="mist-row"><Button variant="primary" loading={busy} disabled={loading || formConflict} onClick={() => void submit()}>{uiText('保存')}</Button><Button disabled={busy} onClick={requestCloseForm}>{uiText("取消")}</Button></div>}>
      {form && <>
        {formError && <Banner tone="bad" title={uiText("未保存")} preserveText>{uiText(formError)}</Banner>}
        {refreshNotice && <Banner tone="warn" title={uiText(refreshNotice)} preserveTitle />}
        {form.kind === 'dept' ? <FormGrid>
          <Field label={uiText("部门名称")} required full><TextInput maxLength={100} value={form.name} disabled={busy || formConflict} onChange={e => setForm({ ...form, name: e.target.value })} /></Field>
          {canAssignHead&&<Field label={uiText('部门负责人')} full hint={headHint||undefined}><Select aria-label={uiText('部门负责人')} value={form.headId} disabled={busy || formConflict} placeholder={uiText('未指定')} options={headOptions} onChange={e=>setForm({...form,headId:e.target.value})}/></Field>}
          <Field group label={uiText("业务属性")} full hint={uiText("影响本部门全部成员")}><div className="mist-col">{BUSINESS_ATTRIBUTES.map(a => <Checkbox key={a.value} label={uiText(a.label)} checked={form.attributes.includes(a.value)} disabled={busy || formConflict} onChange={on => setForm({ ...form, attributes: on ? [...form.attributes, a.value] : form.attributes.filter(v => v !== a.value) })} />)}</div></Field>
        </FormGrid> : <FormGrid>
          <Field label={uiText("小组名称")} required><TextInput maxLength={100} value={form.name} disabled={busy || formConflict} onChange={e => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label={uiText("所属部门")} required><Select aria-label={uiText("所属部门")} value={form.departmentId} disabled={busy || formConflict || !!form.id} placeholder={uiText("选择部门")} onChange={e => setForm({ ...form, departmentId: e.target.value })} options={departmentOptions(data?.departments ?? [])} /></Field>
          <Field label={uiText("说明")} full><TextArea maxLength={200} value={form.description} disabled={busy || formConflict} onChange={e => setForm({ ...form, description: e.target.value })} /></Field>
        </FormGrid>}
      </>}
    </Drawer>

    <Dialog open={!!confirm} onClose={() => !busy && setConfirm(null)} tone="bad"
      title={confirm?.kind === 'retire' ? ui`裁撤「${confirm.department.name}」` : confirm?.kind === 'dissolve' ? ui`解散「${confirm.team.name}」` : confirm ? ui`把 ${confirm.person.displayName} 移出小组` : ''} preserveTitle
      description={confirm?.kind === 'retire' ? uiText('有关联记录时请选择承接部门。') : confirm?.kind === 'dissolve' ? uiText('成员退出，撤销小组共享。') : confirm ? uiText('保留部门归属。') : undefined} preserveDescription
      footer={<div className="mist-row"><Button variant="danger" loading={busy} disabled={loading || confirmConflict} onClick={() => void decide()}>{uiText("确认")}</Button><Button disabled={busy} onClick={() => setConfirm(null)}>{uiText("取消")}</Button></div>}>
      {operationError && <Banner tone="bad" title={uiText("操作未完成")} preserveText>{uiText(operationError)}</Banner>}
      {confirmRefreshNotice && <Banner tone="warn" title={uiText(confirmRefreshNotice)} preserveTitle />}
      {confirm?.kind === 'retire' && <Field label={uiText("承接部门")}><Select aria-label={uiText("承接部门")} disabled={busy || loading || confirmConflict} value={confirm.target} onChange={e => setConfirm({ ...confirm, target: e.target.value })} options={[{ value: '', label: '不转入（仅限空部门）' }, ...departmentOptions(data?.departments ?? []).filter(o => o.value !== confirm.department.id)]} /></Field>}
    </Dialog>
    {unsaved.dialog}
  </>;
}
