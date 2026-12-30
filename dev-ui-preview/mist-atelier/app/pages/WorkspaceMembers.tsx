import { interfaceLocale, uiText, ui } from '../../../../services/interfaceLanguage';
/** 设置 · 公司：授权访问。只管“谁能进公司”，不授予任何业务权限。 */
import React from 'react';
import { UserPlus } from 'lucide-react';
import { Banner, Button, Checkbox, Field, FormSection, Select, SettingRow, TextInput } from '../../../../components/mist';
import { MIST_BUSINESS_GROUPS, MIST_BUSINESS_GROUP_LABEL, type MistBusinessGroup } from '../../../../server/src/shared/mistAccounts';
import { accountOwnedObjects, workspaceMembers } from '../runtime/members';
import { useMistSession } from '../runtime/auth';
import { useMistWorkspace } from '../runtime/workspace';
import { MemberHandover } from './MemberHandover';
import { businessWhen } from './modules/pageKit';
import { isRevisionConflictError } from './modules/useRevisionLock';
import { FailureNotice } from '../runtime/FailureNotice';

type RevisionToken = { scope: string; epoch: number; expectedRevision: number | undefined };
const validRevision = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

const when = (at: string) => businessWhen(at);
export function WorkspaceMembers({ busy: outerBusy }: { busy: boolean }) {
  const workspace = useMistWorkspace(), session = useMistSession();
  const workspaceRef = React.useRef(workspace);
  workspaceRef.current = workspace;
  const envelope = workspace.workspace, state = workspace.state, owner = envelope?.access?.canManageMembers === true, company = envelope?.access?.companyLibrary === true, manager = envelope?.access?.canManageCompany ?? owner;
  const [account, setAccount] = React.useState(''), [busy, setBusy] = React.useState(false), [error, setError] = React.useState(''), [groupError, setGroupError] = React.useState('');
  const scope = `${session.sessionKey || session.user?.id || ''}\0${envelope?.id ?? ''}`;
  const renderedRevision = validRevision(envelope?.revision);
  const liveScope = React.useRef(scope), scopeEpochRef = React.useRef(0), mounted = React.useRef(true), inFlight = React.useRef(false);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; inFlight.current = false; };
  }, []);
  React.useLayoutEffect(() => {
    if (liveScope.current !== scope) {
      liveScope.current = scope;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = renderedRevision;
      inFlight.current = false;
      setAccount('');
      setError('');
      setGroupError('');
      setBusy(false);
      return;
    }
    renderedRevisionRef.current = renderedRevision;
    if (ackRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scope, renderedRevision]);
  const captureRevision = (): RevisionToken => {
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
    return { scope: liveScope.current, epoch: scopeEpochRef.current, expectedRevision };
  };
  const isTokenCurrent = (token: RevisionToken) =>
    mounted.current && liveScope.current === token.scope && scopeEpochRef.current === token.epoch;
  const runWithLock = async (command: Parameters<typeof workspace.run>[0], token: RevisionToken) => {
    const consumed = consumedRevisionRef.current;
    const effectiveRevision =
      token.expectedRevision !== undefined && (consumed === undefined || token.expectedRevision > consumed)
        ? token.expectedRevision
        : undefined;
    let receipt: Awaited<ReturnType<typeof workspace.run>>;
    try {
      receipt = effectiveRevision !== undefined
        ? await workspaceRef.current.run(command, { expectedRevision: effectiveRevision })
        : await workspaceRef.current.run(command);
    } catch (err) {
      if (isTokenCurrent(token) && isRevisionConflictError(err)) {
        consumedRevisionRef.current = undefined;
        const refreshed = captureRevision().expectedRevision;
        if (refreshed !== undefined) token.expectedRevision = refreshed;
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
  if (!envelope || !state) return null;
  const members = state.members ?? [], log = state.memberLog ?? [];
  const candidates = (session.localProfiles ?? []).filter(p => p.id !== envelope.ownerId && !members.some(m => m.userId === p.id));
  const wsLocked = outerBusy || busy || workspace.saving || !!workspace.pending || !!workspace.pendingCreate;
  const disabled = wsLocked || !workspace.changeMember;
  const directory = workspaceMembers(envelope, state, session.user);
  const ownerEntry = directory.find(m => m.id === envelope.ownerId);
  const ownerDisplay = envelope.ownerId === session.user?.id
    ? (session.user?.displayName || ownerEntry?.name || envelope.ownerId)
    : (ownerEntry?.name || envelope.ownerId);
  const setGroups = async (userId: string, groups: MistBusinessGroup[]) => {
    if (!manager || wsLocked || inFlight.current) return;
    const token = captureRevision();
    inFlight.current = true; setBusy(true); setGroupError('');
    try { await runWithLock({ type: 'member.groups.set', payload: { userId, groups } }, token); }
    catch (failure) { if (isTokenCurrent(token)) setGroupError(failure instanceof Error ? failure.message : '管理业务线未保存'); }
    finally { if (isTokenCurrent(token)) { inFlight.current = false; setBusy(false); } }
  };
  /** 管理业务线（面料 / 成衣，可多选）：主管按线看到并管理本线全部业务；只有公司管理人员可改。 */
  const groupControl = (userId: string) => {
    const groups = directory.find(m => m.id === userId)?.groups ?? [];
    return <span className="mist-row" style={{ flexWrap: 'wrap' }} role="group" aria-label={uiText("管理业务线")} data-ai-sensitive="true">{MIST_BUSINESS_GROUPS.map(g => <Checkbox key={g} label={uiText(MIST_BUSINESS_GROUP_LABEL[g])} checked={groups.includes(g)} disabled={!manager || wsLocked}
      onChange={on => void setGroups(userId, MIST_BUSINESS_GROUPS.filter(x => x === g ? on : groups.includes(x)))} />)}</span>;
  };
  const ownedSummary = (userId: string) => {
    const owned = accountOwnedObjects(state, userId);
    const sep = interfaceLocale() === 'en-US' ? '; ' : '；';
    return owned.length ? ui`名下 ${owned.length} 项：${owned.slice(0, 3).map(o => `${o.role} ${o.label}`).join(sep)}${owned.length > 3 ? uiText(' 等') : ''}` : uiText('名下暂无负责对象');
  };
  const change = async (action: 'add' | 'remove', target: string) => {
    if (!owner || disabled || inFlight.current) return;
    const boundScope = liveScope.current, boundEpoch = scopeEpochRef.current;
    const current = () => mounted.current && liveScope.current === boundScope && scopeEpochRef.current === boundEpoch;
    inFlight.current = true; setBusy(true); setError('');
    try { await workspace.changeMember!(action, target); if (current() && action === 'add') setAccount(''); }
    catch (failure) { if (current()) setError(failure instanceof Error ? failure.message : '授权未完成'); }
    finally { if (current()) { inFlight.current = false; setBusy(false); } }
  };
  return <>{company ? <FormSection title={uiText("公司成员")}><p className="mist-note">{ui`当前在职成员 ${directory.length} 人。`}</p></FormSection> : <FormSection title={uiText("授权访问")}>
    {!owner && <Banner variant="status" tone="neutral" title={uiText("你是被授权成员")}>{uiText("公司成员管理与授权由公司管理人员办理；你可以按本人岗位权限查看和办理业务。")}</Banner>}
    {error && <FailureNotice title={"授权未完成"} detail={error} />}
    <SettingRow title={uiText("公司管理人员")} description={uiText(envelope.ownerId === session.user?.id ? '当前账号' : '创建公司的账号')} control={ownerDisplay === envelope.ownerId ? <span className="mist-mono">{ownerDisplay}</span> : <span>{ownerDisplay}</span>} />
    {members.map(m => <SettingRow key={m.userId} title={m.name} preserveTitle description={ui`${m.addedByName} 于 ${when(m.addedAt)} 授权`} preserveDescription control={owner ? <Button size="sm" disabled={disabled} onClick={() => void change('remove', m.userId)}>{uiText("撤销授权")}</Button> : <span className="mist-note">{uiText(m.userId === session.user?.id ? '当前账号' : '已授权')}</span>} />)}
    {!members.length && <p className="mist-note">{uiText("尚未授权其他账号。")}</p>}
    {owner && <div className="mist-row" style={{ flexWrap: 'wrap' }}>
      <Field label={uiText(session.localMode ? '本地工作身份' : '员工账号')} hint={uiText(session.localMode ? '本地测试身份的权限取自现有岗位' : '填写登录邮箱或账号编号')}>
        {session.localMode
          ? <Select aria-label={uiText("要授权的本地工作身份")} disabled={disabled || !candidates.length} value={account} onChange={event => setAccount(event.target.value)} placeholder={uiText(candidates.length ? '选择身份' : '没有可授权的身份')} options={candidates.map(p => ({ value: p.id, label: p.name, preserveLabel: true }))} />
          : <TextInput aria-label={uiText("要授权的员工账号")} disabled={disabled} value={account} onChange={event => setAccount(event.target.value)} />}
      </Field>
      <Button icon={UserPlus} data-ai-sensitive="true" disabled={disabled || !account.trim()} loading={busy} onClick={() => void change('add', account)}>{uiText("授权进入")}</Button>
    </div>}
    {log.length > 0 && <div className="mist-col"><b>{uiText("授权记录")}</b>{log.slice(0, 20).map(l => <small key={l.id}>{when(l.at)} · {l.actorName}{uiText(l.action === 'add' ? ' 授权 ' : ' 撤销 ')}{l.name}</small>)}</div>}
  </FormSection>}
  <FormSection title={uiText("管理业务线")} description={uiText("只对主管岗位生效。")}>
    {groupError && <FailureNotice title={"管理业务线未保存"} detail={groupError} />}
    {!manager && <p className="mist-note">{uiText("管理业务线只能由公司管理人员设置。")}</p>}
    {directory.map(m => <SettingRow key={m.id} title={m.owner ? ui`${m.name}（公司管理人员）` : m.name} preserveTitle description={ownedSummary(m.id)} preserveDescription control={groupControl(m.id)} />)}
  </FormSection>
  {manager && <MemberHandover state={state} directory={directory} busy={outerBusy || busy} />}</>;
}