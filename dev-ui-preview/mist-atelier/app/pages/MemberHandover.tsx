import { addToRecord } from '../../../../server/src/shared/numericMap';
import { uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/** 设置 · 公司：成员离职 / 调岗时按账号整体交接名下业务（所有者办理）。 */
import React from 'react';
import { Banner, Button, Field, FormSection, Select, TextArea } from '../../../../components/mist';
import { accountOwnedObjects } from '../../../../server/src/shared/mistAccounts';
import { emailAccountAccessible } from '../../../../server/src/shared/mistEmail';
import { MIST_OWNED_KIND_LABEL, accountHandoverBlockers, accountHandovers, accountOwners } from '../../../../server/src/shared/mistHandover';
import { internalDeliveryTotals } from '../../../../server/src/shared/mistInternalDelivery';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import type { MistMemberOption } from '../runtime/members';
import { useOptionalMistSession } from '../runtime/auth';
import { useMistWorkspace } from '../runtime/workspace';
import { businessWhen } from './modules/pageKit';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { FailureNotice } from '../runtime/FailureNotice';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { maxValidRevision } from './modules/useRevisionLock';

type RevisionToken = { scope: string; epoch: number; expectedRevision: number | undefined };
const validRevision = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const isRevisionConflictError = (error: unknown): boolean =>
  !!error && typeof error === 'object' && (
    (error as { code?: unknown }).code === 'REVISION_CONFLICT'
    || (error as { status?: unknown }).status === 409
  );

const when = (at: string) => businessWhen(at);
export function MemberHandover({ state, directory, busy: outerBusy }: { state: MistState; directory: MistMemberOption[]; busy: boolean }) {
  const locale = useInterfaceLanguage();
  const workspace = useMistWorkspace();
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskText = React.useCallback((raw?: string | null) => {
    if (!raw) return '';
    return hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : raw;
  }, [hiddenNames]);
  const scopeKey = `${session?.sessionKey || session?.user?.id || ''}\0${workspace.workspace?.id ?? ''}`;
  const renderedRevision = validRevision(workspace.workspace?.revision);
  const scopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const draftRevisionRef = React.useRef<RevisionToken | null>(null);
  const busyRef = React.useRef(false);
  const [fromId, setFromId] = React.useState(''), [toId, setToId] = React.useState(''), [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState(''), [done, setDone] = React.useState('');
  const dirty = Boolean((fromId || toId || reason.trim()) && !workspace.pending && !workspace.pendingCreate);
  const unsaved = useUnsavedGuard({ dirty });
  const unsavedReleaseRef = React.useRef(unsaved.release);
  unsavedReleaseRef.current = unsaved.release;
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      busyRef.current = false;
    };
  }, []);
  React.useLayoutEffect(() => {
    if (scopeRef.current !== scopeKey) {
      scopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      draftRevisionRef.current = null;
      renderedRevisionRef.current = renderedRevision;
      busyRef.current = false;
      unsavedReleaseRef.current();
      setFromId('');
      setToId('');
      setReason('');
      setBusy(false);
      setError('');
      setDone('');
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
  const captureRevision = (): RevisionToken => {
    if (scopeRef.current !== scopeKey) {
      return {
        scope: scopeKey,
        epoch: scopeEpochRef.current + 1,
        expectedRevision: validRevision(workspace.getLiveRevision?.()) ?? renderedRevision,
      };
    }
    const live = maxValidRevision(workspace.getLiveRevision?.(), renderedRevisionRef.current, renderedRevision);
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
    mountedRef.current && scopeRef.current === token.scope && scopeEpochRef.current === token.epoch;
  const runWithLock = async (command: Parameters<typeof workspace.run>[0], token: RevisionToken) => {
    const consumed = consumedRevisionRef.current;
    const effectiveRevision =
      token.expectedRevision !== undefined && (consumed === undefined || token.expectedRevision > consumed)
        ? token.expectedRevision
        : undefined;
    const receipt = effectiveRevision !== undefined
      ? await workspace.run(command, { expectedRevision: effectiveRevision })
      : await workspace.run(command);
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
  const isHandoverableTask = (t: MistState['tasks'][number], fromUserId: string, toUserId?: string): boolean => {
    if (t.done || !t.assigneeIds.includes(fromUserId)) return false;
    if (t.kind === 'personal' || t.kind === 'supervision') return false;
    if (t.target?.view === 'emails') {
      const msg = t.target.id ? (state.email?.messages || []).find(m => m.id === t.target!.id) : undefined;
      const acc = msg ? (state.email?.accounts || []).find(a => a.id === msg.accountId) : undefined;
      if (!acc || acc.removed) return false;
      if (toUserId) {
        const handedOverShared = !acc.example && acc.kind === 'shared' && acc.ownerId === fromUserId;
        if (!handedOverShared && !emailAccountAccessible(acc, toUserId)) return false;
      }
    }
    return true;
  };
  const owners = accountOwners(state), taskOwners = new Set(state.tasks.flatMap(t => t.assigneeIds.filter(uid => isHandoverableTask(t, uid))));
  const fromOptions = [...owners.filter(o => o.count > 0), ...directory.filter(m => taskOwners.has(m.id) && !owners.some(o => o.id === m.id && o.count > 0)).map(m => ({ id: m.id, name: m.name, count: 0 }))];
  const member = (id: string) => directory.find(m => m.id === id);
  const owned = fromId ? accountOwnedObjects(state, fromId) : [];
  const selectedOwnerCount = fromId ? (owners.find(o => o.id === fromId)?.count ?? owned.length) : 0;
  const extraOwnedCount = Math.max(0, selectedOwnerCount - owned.length);
  const tasks = fromId ? state.tasks.filter(t => isHandoverableTask(t, fromId, toId || undefined)).length : 0;
  const deliveries = fromId ? (state.internalDeliveries || []).filter(row => row.receiverId === fromId && !row.cancelled && internalDeliveryTotals(row).pending > 0).length : 0;
  const to = member(toId);
  const blockers = fromId ? accountHandoverBlockers(state, fromId, to ? { id: to.id, name: to.name, groups: to.groups } : undefined) : [];
  const counts = owned.reduce<Record<string, number>>((m, o) => { addToRecord(m, o.kind, 1); return m; }, {});
  const controlsLocked = Boolean(outerBusy || busy || workspace.saving || workspace.pending || workspace.pendingCreate);
  const blocked = !fromId ? '请选择原负责人' : !toId ? '请选择新负责人' : toId === fromId ? '新负责人不能与原负责人相同' : !selectedOwnerCount && !tasks ? '该账号名下没有负责对象或未完成待办' : blockers.length ? '先处理下列阻断项' : !reason.trim() ? '请填写交接原因' : controlsLocked ? '正在处理，请稍候' : '';
  const submit = async () => {
    if (blocked || busyRef.current) return;
    const token = draftRevisionRef.current ?? captureRevision();
    const targetName = to?.name || toId;
    busyRef.current = true;
    setBusy(true); setError(''); setDone('');
    const wasDirty = dirty;
    if (wasDirty) unsaved.release();
    try {
      await runWithLock({ type: 'handover.account', payload: { fromUserId: fromId, toUserId: toId, reason: reason.trim() } }, token);
      if (isTokenCurrent(token)) { draftRevisionRef.current = null; setDone(ui`已交给 ${targetName}，并生成接手待办`); setFromId(''); setToId(''); setReason(''); }
    }
    catch (failure) {
      if (wasDirty) unsaved.restore();
      if (isTokenCurrent(token)) {
        if (isRevisionConflictError(failure)) draftRevisionRef.current = captureRevision();
        setError(failure instanceof Error ? failure.message : '交接未完成');
      }
    }
    finally { if (isTokenCurrent(token)) { busyRef.current = false; setBusy(false); } }
  };
  const records = [...accountHandovers(state)].reverse().slice(0, 10);
  return <FormSection title={uiText("成员交接")} description={uiText("审批中的订单须审批后再交接。")}>
    {done && <Banner variant="status" tone="ok" title={uiText("交接完成")}>{done}</Banner>}
    <div className="mist-row" data-member-handover>
      <Field label={uiText("原负责人")} hint={uiText("含已撤销授权的前成员")}><Select aria-label={uiText("交接原负责人")} value={fromId} disabled={controlsLocked} placeholder={uiText(fromOptions.length ? '选择账号' : '没有需要交接的账号')} options={fromOptions.map(o => ({ value: o.id, label: locale === 'en-US' ? `${o.name} (${o.count} items${member(o.id) ? '' : ', left company'})` : `${o.name}（${o.count} 项${member(o.id) ? '' : '，已不在本公司'}）`, preserveLabel: true }))} onChange={e => { const nextFrom = e.target.value; const nextTo = nextFrom && nextFrom === toId ? '' : toId; draftRevisionRef.current = (nextFrom || nextTo || reason) ? captureRevision() : null; setFromId(nextFrom); if (nextFrom && nextFrom === toId) setToId(''); setDone(''); }} /></Field>
      <Field label={uiText("新负责人")} hint={uiText("须为在用成员")}><Select aria-label={uiText("交接新负责人")} value={toId} disabled={controlsLocked} placeholder={uiText("选择成员")} options={directory.filter(m => m.id !== fromId).map(m => ({ value: m.id, label: m.name, preserveLabel: true }))} onChange={e => { const nextTo = e.target.value; if (!fromId && !nextTo && !reason) draftRevisionRef.current = null; else if (draftRevisionRef.current === null && nextTo) draftRevisionRef.current = captureRevision(); setToId(nextTo); }} /></Field>
    </div>
    {fromId && <div className="mist-col" data-handover-preview>
      <span className="mist-note">{uiText("将交接：")}{[...Object.entries(counts).map(([k, n]) => `${uiText(MIST_OWNED_KIND_LABEL[k as keyof typeof MIST_OWNED_KIND_LABEL])} ${n}`), ...(extraOwnedCount > 0 ? [ui`其他协作资产 ${extraOwnedCount}`] : [])].join(locale === 'en-US' ? ', ' : '、') || uiText('无负责对象')}{uiText("；未完成待办 ")}{tasks}{uiText(" 条")}{deliveries > 0 && ui`；待接收内部交付 ${deliveries} 笔`}</span>
      {owned.slice(0, 12).map(o => <small key={o.kind + o.id + o.role}>{uiText(o.role)} · {maskText(o.label)}</small>)}
      {owned.length > 12 && <small>{locale === 'en-US' ? `…and ${owned.length - 12} more` : `…另有 ${owned.length - 12} 项`}</small>}
      {blockers.length > 0 && <Banner tone="warn" title={uiText("须先处理")}>{blockers.map(b => maskText(uiText(b))).join(locale === 'en-US' ? '; ' : '；')}</Banner>}
    </div>}
    <Field label={uiText("交接原因")} full><TextArea aria-label={uiText("成员交接原因")} value={reason} disabled={controlsLocked} onChange={e => { const nextReason = e.target.value; if (!fromId && !toId && !nextReason) draftRevisionRef.current = null; else if (draftRevisionRef.current === null && nextReason) draftRevisionRef.current = captureRevision(); setReason(nextReason); }} /></Field>
    {error && <FailureNotice title={"交接未完成"} detail={error} />}
    <div className="mist-row"><span className="mist-note" data-handover-reason>{uiText(blocked || '交接后新负责人收到“接手业务”待办')}</span><span className="mist-spacer" /><Button variant="primary" loading={busy} disabled={!!blocked} title={uiText(blocked || undefined)} data-ai-sensitive="true" onClick={() => void submit()}>{uiText("整体交接")}</Button></div>
    {records.length > 0 && <div className="mist-col"><b>{uiText("交接记录")}</b>{records.map(r => <small key={r.id}>{locale === 'en-US' ? `${when(r.at)} · ${r.actor}: ${r.from} → ${r.to}, ${r.objects.length} items, ${r.tasks} tasks · ${maskText(r.reason)}` : `${when(r.at)} · ${r.actor}：${r.from} → ${r.to}，${r.objects.length} 项、待办 ${r.tasks} 条 · ${maskText(r.reason)}`}</small>)}</div>}
    {unsaved.dialog}
  </FormSection>;
}
