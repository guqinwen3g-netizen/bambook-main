import { LoadingRows } from '../../PageLoading';
import { uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
/** 员工档案与在职变动：人员详情里的人事部分，账号与人事两处共用同一份。 */
import React from 'react';
import { TextLink, Banner, Button, CardHeader, Checkbox, Drawer, EmptyState, Field, FormGrid, KeyValue, Select, TextArea, TextInput, useToast } from '../../../../../components/mist';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { useMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { canOpenCompanyAdmin } from '../../routeAccess';
import { ACTIVE_EMPLOYMENT, CONTRACT_TYPES, departmentOptions, EMPLOYMENT_EVENTS, EMPLOYMENT_STATUS, eventLabel, organizationApi, type EmployeeProfile, type EmploymentEvent, type OrgDepartment, type OrgJob } from '../../runtime/organization';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useUnsavedGuard } from './useUnsavedGuard';

export type EmployeePerson = { id: string; displayName: string; departmentId: string | null; roleIds?: string[]; roles: string[] };
type ProfileForm = { kind: 'profile'; exists: boolean; hireDate: string; regularDate: string; contractType: string; contractEnd: string; phone: string; emergencyContact: string; workLocation: string; notes: string };
type EventForm = { kind: 'event'; fromStatus: string; type: string; effectiveDate: string; toDeptId: string; toRoleId: string; reason: string; acknowledged: boolean };

const message = (e: unknown, fallback: string) => e instanceof Error ? e.message : fallback;
const today = () => businessNow().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai',});
const eventChoices = (status: string) => EMPLOYMENT_EVENTS.filter(e => e.from.includes(status));
const TOP_LEVEL_ROLE_CODES = new Set(['role-super-admin', 'role-admin', 'role-finance', 'role-qc', 'role-logistics']);
const allowsCompanyTopLevelRole = (roleId?: string | null) => TOP_LEVEL_ROLE_CODES.has(roleId?.split('@')[0] ?? '');
const profileForm = (p: EmployeeProfile | null): ProfileForm => ({ kind: 'profile', exists: !!p, hireDate: p?.hireDate ?? '', regularDate: p?.regularDate ?? '', contractType: p?.contractType ?? '', contractEnd: p?.contractEnd ?? '', phone: p?.phone ?? '', emergencyContact: p?.emergencyContact ?? '', workLocation: p?.workLocation ?? '', notes: p?.notes ?? '' });

export function EmployeeFile({ person, departments, jobs, positionNames, nameOf, onChanged }: {
  person: EmployeePerson; departments: OrgDepartment[]; jobs: OrgJob[]; positionNames: Record<string, string>;
  nameOf: (userId: string) => string | undefined; onChanged?: () => unknown;
}) {
  useInterfaceLanguage();
  const nav = useNav();
  const session = useMistSession(), toast = useToast();
  const canWrite = session.hasPermission('hr:write'), canAssignJobs = session.hasPermission('users:admin'), company = !!session.user?.companyId;
  const livePermsRef = React.useRef({ canWrite, canAssignJobs, departments, jobs, person });
  livePermsRef.current = { canWrite, canAssignJobs, departments, jobs, person };
  const canOpenAdmin = !session.canAccessView || canOpenCompanyAdmin(session.canAccessView);
  const [profile, setProfile] = React.useState<{ userId: string; value: EmployeeProfile | null; pending?: true; error?: string } | null>(null);
  const [events, setEvents] = React.useState<{ userId: string; rows: EmploymentEvent[] | null; error?: string } | null>(null), [tick, setTick] = React.useState(0);
  const [form, setForm] = React.useState<ProfileForm | EventForm | null>(null), [initialFormSnapshot, setInitialFormSnapshot] = React.useState<string | null>(null), [formError, setFormError] = React.useState(''), [busy, setBusy] = React.useState(false);
  const [historyRetry, setHistoryRetry] = React.useState(0);
  const submitLock = React.useRef(false);
  const submitSeqRef = React.useRef(0);
  const aliveRef = React.useRef(true);
  const activePersonIdRef = React.useRef(person.id);
  activePersonIdRef.current = person.id;
  const activeSessionRef = React.useRef(session.sessionKey);
  activeSessionRef.current = session.sessionKey;
  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      submitSeqRef.current += 1;
      submitLock.current = false;
    };
  }, []);
  const currentFormSnapshot = React.useMemo(() => (form ? stableJson(form) : null), [form]);
  const dirty = Boolean(form && initialFormSnapshot !== null && currentFormSnapshot !== initialFormSnapshot);
  const unsaved = useUnsavedGuard({ dirty });
  const openForm = (next: ProfileForm | EventForm) => {
    setFormError('');
    setForm(next);
    setInitialFormSnapshot(stableJson(next));
    unsaved.restore();
  };
  const closeFormImmediate = () => {
    setForm(null);
    setInitialFormSnapshot(null);
    setFormError('');
  };
  const requestCloseForm = () => {
    if (!busy && !submitLock.current) unsaved.guard(closeFormImmediate);
  };
  React.useEffect(() => {
    if (!canWrite && !busy && !submitLock.current) {
      unsaved.release();
      setForm(null);
      setInitialFormSnapshot(null);
      setFormError('');
    }
  }, [canWrite, busy, unsaved]);
  React.useEffect(() => {
    let live = true;
    const controller = new AbortController();
    setProfile({ userId: person.id, value: null, pending: true });
    organizationApi.profile(person.id, controller.signal).then(value => { if (live && !controller.signal.aborted) setProfile({ userId: person.id, value }); }, e => { if (live && !controller.signal.aborted) setProfile({ userId: person.id, value: null, error: message(e, '档案读取失败') }); });
    return () => { live = false; controller.abort(); };
  }, [session.sessionKey, person.id, tick]);
  React.useEffect(() => {
    let live = true;
    const controller = new AbortController();
    setEvents({ userId: person.id, rows: null });
    organizationApi.employmentEvents(person.id, controller.signal).then(r => { if (live && !controller.signal.aborted) setEvents({ userId: person.id, rows: r.events ?? [] }); }, e => { if (live && !controller.signal.aborted) setEvents({ userId: person.id, rows: [], error: message(e, '变动记录读取失败') }); });
    return () => { live = false; controller.abort(); };
  }, [session.sessionKey, person.id, tick, historyRetry]);
  React.useEffect(() => {
    submitSeqRef.current += 1;
    submitLock.current = false;
    setBusy(false);
    setForm(null);
    setInitialFormSnapshot(null);
    setFormError('');
  }, [session.sessionKey, person.id]);

  const current = profile?.userId === person.id ? profile : null;
  const positionTitle = (id: string | null) => id ? positionNames[id] ?? uiText('（已删除岗位）') : '—';
  const deptName = (id: string | null) => id ? departments.find(d => d.id === id)?.name ?? '—' : '—';
  const deptLabel = (id: string | null) => id ? departments.find(d => d.id === id)?.name ?? '—' : uiText('公司顶层');
  const done = async (text: string, isCurrent: () => boolean) => {
    if (!isCurrent()) return;
    toast(text);
    setForm(null);
    setInitialFormSnapshot(null);
    setTick(t => t + 1);
    await onChanged?.();
  };
  const submit = async () => {
    const live = livePermsRef.current;
    if (!live.canWrite || !form || busy || submitLock.current) return;
    setFormError('');
    const def = form.kind === 'event' ? EMPLOYMENT_EVENTS.find(e => e.value === form.type) : undefined;
    if (form.kind === 'profile') {
      const hireDate = form.hireDate.trim();
      const regularDate = form.regularDate.trim();
      const contractEnd = form.contractEnd.trim();
      const effectiveHireDate = hireDate || (form.exists ? (current?.value?.hireDate ?? '').trim() : '');
      if (!form.exists && !hireDate) return setFormError('建档须填写入职日期');
      if (hireDate && !isCalendarDay(hireDate)) return setFormError('入职日期须为有效日期（YYYY-MM-DD）');
      if (regularDate && !isCalendarDay(regularDate)) return setFormError('转正日期须为有效日期（YYYY-MM-DD）');
      if (contractEnd && !isCalendarDay(contractEnd)) return setFormError('合同到期日须为有效日期（YYYY-MM-DD）');
      if (regularDate && effectiveHireDate && regularDate < effectiveHireDate) return setFormError('转正日期不能早于入职日期');
      if (contractEnd && effectiveHireDate && contractEnd < effectiveHireDate) return setFormError('合同到期日不能早于入职日期');
    }
    if (form.kind === 'event') {
      const effectiveDate = form.effectiveDate.trim();
      const liveEmploymentStatus = current?.value?.employmentStatus ?? '';
      if (form.fromStatus && liveEmploymentStatus && liveEmploymentStatus !== form.fromStatus) return setFormError('员工在职状态已更新，请关闭后重新核对');
      if (!form.type || !effectiveDate) return setFormError('请选择变动类型并填写生效日期');
      if (!isCalendarDay(effectiveDate)) return setFormError('生效日期须为有效日期（YYYY-MM-DD）');
      if (def?.position && !live.canAssignJobs && form.toRoleId !== (live.person.roleIds?.[0] ?? '')) return setFormError('调整岗位需要账号与岗位管理权限');
      if (def?.position && (!form.toRoleId || (!allowsCompanyTopLevelRole(form.toRoleId) && !form.toDeptId))) return setFormError('请选择岗位和任职部门');
      if (def?.position && live.jobs.length > 0 && !live.jobs.some(j => j.id === form.toRoleId)) return setFormError('所选岗位已不存在，请重新选择');
      if (def?.position && form.toDeptId && live.departments.length > 0 && !live.departments.some(d => d.id === form.toDeptId)) return setFormError('所选部门已不存在，请重新选择');
      if (def?.position && form.toRoleId === (live.person.roleIds?.[0] ?? '') && form.toDeptId === (live.person.departmentId ?? '')) return setFormError('请选择新的岗位或部门');
      if ((def?.terminal || company && form.type === 'Suspend') && !form.acknowledged) return setFormError(company ? '请确认暂停本公司访问。' : '请先勾选确认：办理后该员工的系统账号会立即停用');
    }
    const targetPersonId = live.person.id;
    const boundSession = session.sessionKey;
    const submittedForm = form;
    const seq = ++submitSeqRef.current;
    const isCurrent = () => aliveRef.current && activePersonIdRef.current === targetPersonId && activeSessionRef.current === boundSession && seq === submitSeqRef.current;
    submitLock.current = true;
    setBusy(true);
    unsaved.release();
    try {
      if (submittedForm.kind === 'event') {
        const effectiveDateTrimmed = submittedForm.effectiveDate.trim();
        const result = await organizationApi.recordEvent({ userId: targetPersonId, type: submittedForm.type, effectiveDate: effectiveDateTrimmed, reason: submittedForm.reason.trim() || null,
          fromDeptId: live.person.departmentId ?? null, fromPositionId: live.person.roleIds?.[0] ?? current?.value?.positionId ?? null, ...(def?.position ? { toRoleId: submittedForm.toRoleId, toDeptId: submittedForm.toDeptId || null } : {}) });
        if (!isCurrent()) return;
        const labelText = uiText(def?.label ?? '变动');
        await done(
          result.jobChanged && def?.position
            ? ui`已办理${uiText(def.label)}，新岗位权限已生效`
            : result.accountDisabled
              ? (company ? ui`已办理${labelText}，本公司访问已停用` : ui`已办理${labelText}，系统账号已停用`)
              : result.leftTeams
                ? ui`已办理${labelText}，部门已调整并退出原小组`
                : submittedForm.type === 'Onboard'
                  ? uiText('已办理返聘，账号已恢复启用')
                  : ui`已办理${labelText}`,
          isCurrent,
        );
      } else {
        const hireDateTrimmed = submittedForm.hireDate.trim();
        const regularDateTrimmed = submittedForm.regularDate.trim();
        const contractEndTrimmed = submittedForm.contractEnd.trim();
        let onboarded = submittedForm.exists || Boolean((submittedForm as { onboarded?: boolean }).onboarded);
        let regularized = submittedForm.exists || Boolean((submittedForm as { regularized?: boolean }).regularized);
        try {
          if (!company) {
            // 新建档案按入职事件写入（留下在职变动记录）；填了转正日期则同时记一次转正；分步失败重试时跳过已完成阶段防止 409 死锁。
            if (!onboarded) {
              await organizationApi.recordEvent({ userId: targetPersonId, type: 'Onboard', effectiveDate: hireDateTrimmed, fromDeptId: null, reason: '建立员工档案' });
              onboarded = true;
              if (!isCurrent()) return;
            }
            if (!submittedForm.exists && regularDateTrimmed && !regularized) {
              await organizationApi.recordEvent({ userId: targetPersonId, type: 'Regularize', effectiveDate: regularDateTrimmed, reason: '建档时已转正' });
              regularized = true;
              if (!isCurrent()) return;
            }
          }
          const { profile: saved } = await organizationApi.saveProfile(targetPersonId, { ...(hireDateTrimmed ? { hireDate: hireDateTrimmed } : {}), ...(!submittedForm.exists && regularDateTrimmed ? { regularDate: regularDateTrimmed } : {}), contractType: submittedForm.contractType || null, contractEnd: contractEndTrimmed || null, phone: submittedForm.phone || null, emergencyContact: submittedForm.emergencyContact || null, workLocation: submittedForm.workLocation || null, notes: submittedForm.notes || null });
          if (!isCurrent()) return;
          setProfile({ userId: targetPersonId, value: saved });
          await done(uiText(submittedForm.exists ? '员工档案已保存' : '已建立员工档案'), isCurrent);
        } catch (profileErr) {
          if (isCurrent() && !submittedForm.exists && (onboarded || regularized)) {
            setForm(prev => (prev && prev.kind === 'profile' ? { ...prev, exists: prev.exists || onboarded, ...(onboarded ? { onboarded: true } : {}), ...(regularized ? { regularized: true } : {}) } as typeof prev : prev));
          }
          throw profileErr;
        }
      }
    } catch (e) {
      if (!isCurrent()) return;
      unsaved.restore();
      setFormError(message(e, '保存未完成'));
      if (submittedForm.kind === 'profile' && !submittedForm.exists) { setTick(t => t + 1); void onChanged?.(); }
    } finally {
      if (seq === submitSeqRef.current) {
        submitLock.current = false;
        if (aliveRef.current && activePersonIdRef.current === targetPersonId && activeSessionRef.current === boundSession) setBusy(false);
      }
    }
  };
  const value = current?.value ?? null;
  const def = form?.kind === 'event' ? EMPLOYMENT_EVENTS.find(e => e.value === form.type) : undefined;
  const optionalDept = form?.kind === 'event' && Boolean(def?.position) && allowsCompanyTopLevelRole(form.toRoleId);
  const deptSelectOptions = optionalDept
    ? [{ value: '', label: uiText('公司顶层（不限业务部门）') }, ...departmentOptions(departments)]
    : departmentOptions(departments);
  const stopsAccess = form?.kind === 'event' && (def?.terminal || company && form.type === 'Suspend');

  return <>
    <CardHeader title={uiText("员工档案")} sub={value ? value.employeeNo : undefined} tools={canWrite && current && !current.pending && !current.error ? <div className="mist-row">
      {(!value || ACTIVE_EMPLOYMENT.includes(value.employmentStatus)) && <Button size="sm" variant={value ? 'secondary' : 'primary'} onClick={() => openForm(profileForm(value))}>{uiText(value ? '修改员工档案' : '建立员工档案')}</Button>}
      {value && eventChoices(value.employmentStatus).length > 0 && <Button size="sm" onClick={() => { const first = eventChoices(value.employmentStatus)[0]; openForm({ kind: 'event', fromStatus: value.employmentStatus, type: first.value, effectiveDate: today(), toDeptId: person.departmentId ?? '', toRoleId: person.roleIds?.[0] ?? '', reason: '', acknowledged: false }); }}>{uiText("办理在职变动")}</Button>}
    </div> : undefined} />
    {!current || current.pending ? <LoadingRows label={uiText("正在读取员工档案")} /> : current.error ? <FailureNotice title={"档案读取失败"} detail={current.error} retry={() => setTick(t => t + 1)} /> : value ? <KeyValue items={[
      { label: '在职状态', value: uiText(EMPLOYMENT_STATUS[value.employmentStatus] ?? value.employmentStatus) },
      { label: '入职日期', value: value.hireDate ?? '—' }, { label: '转正日期', value: value.regularDate ?? '—' },
      { label: '合同类型', value: uiText(CONTRACT_TYPES.find(c => c.value === value.contractType)?.label ?? '—') }, { label: '合同到期', value: value.contractEnd ?? '—' },
      { label: '联系电话', value: value.phone ?? '—' }, { label: '紧急联系人', value: value.emergencyContact ?? '—' },
      { label: '工作地点', value: value.workLocation ?? '—' }, { label: '备注', value: value.notes ?? '—' },
    ]} /> : <EmptyState compact title={uiText("尚未建立员工档案")} />}
    {value && <>
      <CardHeader title={uiText("在职变动记录")} sub={events?.userId === person.id && events.rows && !events.error ? ui`${events.rows.length} 条` : undefined} />
      {events?.userId !== person.id || !events.rows ? <LoadingRows label="读取中…" /> : events.error ? <FailureNotice title="变动记录读取失败" detail={events.error} retry={() => setHistoryRetry(value => value + 1)} /> : events.rows.length ? <div className="mist-col" style={{ gap: 0 }} role="list" aria-label={uiText("在职变动记录")}>
        {events.rows.map(e => {
          const hasPosition = e.type === 'Transfer' || e.type === 'Promote';
          const hasDeptChange = Boolean(e.toDeptId || e.fromDeptId) && (e.toDeptId ?? null) !== (e.fromDeptId ?? null);
          const operator = e.operatorId ? nameOf(e.operatorId) ?? '—' : '—';
          return (
            <div key={e.id} role="listitem" className="mist-col mist-quote-line" style={{ gap: 4, padding: '10px 0' }}>
              <div className="mist-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <b style={{ fontWeight: 'var(--mist-fw-medium)' }}>{uiText(eventLabel(e.type, e.fromStatus))}</b>
                <span className="mist-mono mist-muted">{e.effectiveDate}</span>
              </div>
              {hasPosition && <div style={{ fontSize: 'var(--mist-text-sm)', overflowWrap: 'anywhere' }}>{positionTitle(e.fromPositionId)} → {positionTitle(e.toPositionId)}</div>}
              {hasDeptChange && <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap', fontSize: 'var(--mist-text-sm)', overflowWrap: 'anywhere' }}><span>{uiText("部门")}</span>{' '}<span>{hasPosition ? deptLabel(e.fromDeptId) : deptName(e.fromDeptId)} → {hasPosition ? deptLabel(e.toDeptId) : deptName(e.toDeptId)}</span></div>}
              {e.reason && <div className="mist-note" style={{ overflowWrap: 'anywhere' }}>{e.reason}</div>}
              <div className="mist-note">
                <span>{uiText("办理人")}</span>{' '}
                <span className="mist-secondary" style={{ overflowWrap: 'anywhere' }}>{operator}</span>
              </div>
            </div>
          );
        })}
      </div> : <EmptyState compact title={uiText("还没有变动记录")} />}
    </>}

    <Drawer open={!!form} onClose={requestCloseForm} title={uiText(form?.kind === 'event' ? '办理在职变动' : form?.exists ? '修改员工档案' : '建立员工档案')} sub={person.displayName ? <span>{person.displayName}</span> : undefined}
      footer={<div className="mist-row"><Button variant="primary" loading={busy} disabled={busy} onClick={() => void submit()}>{form?.kind === 'event' ? ui`确认${uiText(def?.label ?? '办理')}` : uiText('保存')}</Button><Button disabled={busy} onClick={requestCloseForm}>{uiText("取消")}</Button></div>}>
      {form && <>
        {formError && <Banner tone="bad" title={uiText("未保存")}>{uiText(formError)}</Banner>}
        {form.kind === 'event' ? <FormGrid>
          <Field label={uiText("当前状态")}><span>{uiText(EMPLOYMENT_STATUS[form.fromStatus] ?? form.fromStatus)}{person.roles.length ? ` · ${person.roles.join('、')}` : ''}</span></Field>
          <Field label={uiText("变动类型")} required><Select aria-label={uiText("变动类型")} value={form.type} disabled={busy} onChange={e => setForm({ ...form, type: e.target.value, acknowledged: false })} options={eventChoices(form.fromStatus).map(e => ({ value: e.value, label: uiText(e.label) }))} /></Field>
          <Field label={uiText("生效日期")} required><TextInput type="date" value={form.effectiveDate} disabled={busy} onChange={e => setForm({ ...form, effectiveDate: e.target.value })} /></Field>
          {def?.position && <Field label={uiText("岗位")} required hint={canAssignJobs ? undefined : uiText("调整岗位需要账号与岗位管理权限")}><Select aria-label={uiText("新岗位")} value={form.toRoleId} disabled={busy || !canAssignJobs} placeholder={uiText("选择岗位")} onChange={e => setForm({ ...form, toRoleId: e.target.value })} options={jobs.map(job => ({ value: job.id, label: job.name, preserveLabel: true }))} /></Field>}
          {def?.position && <Field label={uiText("任职部门")} required={!optionalDept}><Select aria-label={uiText("调入部门")} value={form.toDeptId} disabled={busy} placeholder={optionalDept ? undefined : uiText("选择部门")} onChange={e => setForm({ ...form, toDeptId: e.target.value })} options={deptSelectOptions} /></Field>}
          <Field label={uiText("原因 / 说明")} full><TextArea value={form.reason} disabled={busy} onChange={e => setForm({ ...form, reason: e.target.value })} /></Field>
          {def?.position && (form.toDeptId || optionalDept) && form.toDeptId !== (person.departmentId ?? '') && <div style={{ gridColumn: '1 / -1' }}><Banner tone="warn" title={ui`部门将从 ${deptLabel(person.departmentId)} 调为 ${deptLabel(form.toDeptId || null)}`}>{uiText("同时退出原部门的小组。")}</Banner></div>}
          {stopsAccess && <div style={{ gridColumn: '1 / -1' }} data-ai-sensitive="true"><Banner tone="bad" title={uiText(company ? "办理后暂停本公司访问" : "办理后系统账号立即停用")}>{uiText("请先完成业务交接。")}{canOpenAdmin && <> <TextLink onClick={() => unsaved.guard(() => nav.go('settings', undefined, { section: 'workspace' }))}>{uiText('去办理交接')}</TextLink></>}</Banner>
            <Checkbox label={uiText(company ? "我已确认，暂停此人在本公司的访问" : "我已确认，办理后立即停用该员工的系统账号")} checked={form.acknowledged} disabled={busy} onChange={on => setForm({ ...form, acknowledged: on })} /></div>}
          {form.type === 'Onboard' && <div style={{ gridColumn: '1 / -1' }}><Banner tone="warn" title={uiText(company ? "返聘将恢复本公司访问" : "返聘会恢复系统账号")}>{uiText("原有岗位保留。")}</Banner></div>}
        </FormGrid> : <FormGrid>
          <Field label={uiText("入职日期")} required={!form.exists}><TextInput type="date" value={form.hireDate} disabled={busy} onChange={e => setForm({ ...form, hireDate: e.target.value })} /></Field>
          {form.exists ? <Field label={uiText("转正日期")} hint={uiText("转正请用“办理在职变动 · 转正”，会同时更新在职状态。")}><span>{form.regularDate || '—'}</span></Field>
            : <Field label={uiText("转正日期")}><TextInput type="date" value={form.regularDate} disabled={busy} onChange={e => setForm({ ...form, regularDate: e.target.value })} /></Field>}
          <Field label={uiText("合同类型")}><Select aria-label={uiText("合同类型")} value={form.contractType} disabled={busy} onChange={e => setForm({ ...form, contractType: e.target.value })} options={[{ value: '', label: uiText('未填写') }, ...CONTRACT_TYPES.map(c => ({ value: c.value, label: uiText(c.label) }))]} /></Field>
          <Field label={uiText("合同到期")}><TextInput type="date" value={form.contractEnd} disabled={busy} onChange={e => setForm({ ...form, contractEnd: e.target.value })} /></Field>
          <Field label={uiText("联系电话")}><TextInput value={form.phone} disabled={busy} onChange={e => setForm({ ...form, phone: e.target.value })} /></Field>
          <Field label={uiText("紧急联系人")}><TextInput value={form.emergencyContact} disabled={busy} onChange={e => setForm({ ...form, emergencyContact: e.target.value })} /></Field>
          <Field label={uiText("工作地点")}><TextInput value={form.workLocation} disabled={busy} onChange={e => setForm({ ...form, workLocation: e.target.value })} /></Field>
          <Field label={uiText("备注")} full><TextArea value={form.notes} disabled={busy} onChange={e => setForm({ ...form, notes: e.target.value })} /></Field>
        </FormGrid>}
      </>}
    </Drawer>
    {unsaved.dialog}
  </>;
}
