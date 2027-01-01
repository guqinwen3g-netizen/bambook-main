/** ord30：订单拆分与合并入口。订单还没有任何后续业务时才显示；已批准订单办理后回到草稿，重新提交主单审批。 */
import React from 'react';
import type { MistCommand, MistOrder, MistState } from '../../../../server/src/shared/mistWorkspace';
import { orderDownstreamFacts } from '../../../../server/src/shared/mistOrderSplit';
import { orderTradeScope } from '../../../../server/src/shared/mistDomesticTrade';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';
import type { OrderGovernanceFields } from '../../../../server/src/shared/mistOrderGovernance';
import { Button } from '../../../../components/mist';
import { ModuleEditorDialog, type ModuleEditorSpec } from './modules/ModuleWorkbench';
import { uiText } from '../../../../services/interfaceLanguage';
import { useOptionalMistSession } from '../runtime/auth';
import { useOptionalMistWorkspace } from '../runtime/workspace';
import { isRevisionConflictError } from './modules/useRevisionLock';
import { isOrderWritableInScope } from './modules/PricingPage';

type Governed = MistOrder & { governance?: OrderGovernanceFields };
type SplitMergeRun = (command: MistCommand, options?: { expectedRevision?: number }) => Promise<{ result: { id?: unknown }; revision?: number }>;
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const open = (o: Governed) => { const g = o.governance; return !!g && !o.replacementSource && g.contract.kind !== 'internal' && ['draft', 'rejected', 'approved'].includes(g.status) && g.changeDraft?.status !== 'pending' && g.cancellation?.status !== 'pending'; };

export function OrderSplitMerge({ state, order, busy, run, go, workspaceRevision }: { state: MistState; order: Governed; busy: boolean; run: SplitMergeRun; go: (view: string, id?: string) => void; workspaceRevision?: number }) {
  const optionalSession = useOptionalMistSession();
  const optionalWorkspace = useOptionalMistWorkspace();
  const sessionKey = optionalSession?.sessionKey ?? '';
  const userId = optionalSession?.user?.id != null ? String(optionalSession.user.id) : '';
  const workspaceId = optionalWorkspace?.workspace?.id ?? '';
  const workspaceScopeKey = `${sessionKey}:${userId}:${workspaceId}`;
  const renderedRevision = validRevision(workspaceRevision ?? optionalWorkspace?.workspace?.revision);
  const [spec, setSpec] = React.useState<ModuleEditorSpec | null>(null);
  const aliveRef = React.useRef(true);
  const activeWsScopeRef = React.useRef(workspaceScopeKey);
  const activeOrderIdRef = React.useRef(order.id);
  const prevWsScopeRef = React.useRef(workspaceScopeKey);
  const prevOrderIdRef = React.useRef(order.id);
  const epochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const openedRevisionRef = React.useRef<number | undefined>(undefined);
  const submitLockRef = React.useRef<symbol | null>(null);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      epochRef.current += 1;
      submitLockRef.current = null;
    };
  }, []);
  React.useLayoutEffect(() => {
    const wsChanged = prevWsScopeRef.current !== workspaceScopeKey;
    const orderChanged = prevOrderIdRef.current !== order.id;
    prevWsScopeRef.current = workspaceScopeKey;
    prevOrderIdRef.current = order.id;
    activeWsScopeRef.current = workspaceScopeKey;
    activeOrderIdRef.current = order.id;
    renderedRevisionRef.current = renderedRevision;
    if (wsChanged) {
      epochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      openedRevisionRef.current = undefined;
      submitLockRef.current = null;
      setSpec(null);
      return;
    }
    if (orderChanged) {
      epochRef.current += 1;
      openedRevisionRef.current = undefined;
      submitLockRef.current = null;
      setSpec(null);
    }
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
    if (ackRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
  }, [workspaceScopeKey, order.id, renderedRevision]);
  const latestWsScopeRef = React.useRef(workspaceScopeKey);
  const latestOrderIdRef = React.useRef(order.id);
  const latestRenderedRef = React.useRef<number | undefined>(renderedRevision);
  latestWsScopeRef.current = workspaceScopeKey;
  latestOrderIdRef.current = order.id;
  latestRenderedRef.current = renderedRevision;
  const readLiveRevision = (): number | undefined => {
    const g = validRevision(optionalWorkspace?.getLiveRevision?.());
    const p = activeWsScopeRef.current === latestWsScopeRef.current
      ? (renderedRevisionRef.current !== undefined && latestRenderedRef.current !== undefined
        ? Math.max(renderedRevisionRef.current, latestRenderedRef.current)
        : (latestRenderedRef.current ?? renderedRevisionRef.current))
      : latestRenderedRef.current;
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const captureRevision = (): number | undefined => {
    if (activeWsScopeRef.current !== latestWsScopeRef.current) {
      return validRevision(optionalWorkspace?.getLiveRevision?.()) ?? latestRenderedRef.current;
    }
    const live = readLiveRevision();
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  };
  const resolveSubmitRevision = (openedRevision: number | undefined): number | undefined => {
    if (openedRevision === undefined) return undefined;
    if (activeWsScopeRef.current !== latestWsScopeRef.current) return openedRevision;
    const consumed = consumedRevisionRef.current;
    if (consumed !== undefined && openedRevision <= consumed) return undefined;
    return openedRevision;
  };
  const recordCommitted = (usedRevision: number | undefined, receipt: unknown) => {
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    if (nextRev !== undefined) {
      if (consumedRevisionRef.current !== undefined) {
        if (nextRev > consumedRevisionRef.current) consumedRevisionRef.current = undefined;
        else return;
      }
      const live = renderedRevisionRef.current;
      const effective = Math.max(nextRev, live ?? 0, ackRevisionRef.current ?? 0);
      ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined ? usedRevision : Math.max(consumedRevisionRef.current, usedRevision);
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= consumedRevisionRef.current) ackRevisionRef.current = undefined;
    }
  };
  const closeDialog = () => {
    openedRevisionRef.current = undefined;
    setSpec(null);
  };
  const hasOrderWrite = optionalSession?.hasPermission('orders:write') !== false;
  const canRelationsAdmin = !optionalSession || Boolean(optionalSession.localMode) || optionalSession.hasPermission('relations:admin');
  const orderWritable = isOrderWritableInScope(order, state, optionalWorkspace?.workspace?.access, userId);
  const canSplitOrMerge = hasOrderWrite && orderWritable;
  const hasOrderWriteRef = React.useRef(canSplitOrMerge);
  hasOrderWriteRef.current = canSplitOrMerge;
  const customerArchived = (state.market?.relations || []).some(r => r.customerId === order.customerId && r.status === 'archived');
  const customerHeld = Boolean(relationHoldReason(state, { customerId: order.customerId }));
  const eligible = canSplitOrMerge && open(order) && !customerArchived && !customerHeld && !orderDownstreamFacts(state as never, order.id).length;
  const inFlight = Boolean(submitLockRef.current || busy || optionalWorkspace?.saving || optionalWorkspace?.pending || optionalWorkspace?.pendingCreate);
  React.useEffect(() => {
    if (!eligible && spec && !submitLockRef.current && !busy && !optionalWorkspace?.saving && !optionalWorkspace?.pending && !optionalWorkspace?.pendingCreate) {
      openedRevisionRef.current = undefined;
      setSpec(null);
    }
  }, [eligible, spec, busy, optionalWorkspace?.saving, optionalWorkspace?.pending, optionalWorkspace?.pendingCreate]);
  if (!eligible && !(spec && inFlight)) return null;
  const lines = state.orderLines.filter(l => l.orderId === order.id);
  const singleBreakdownOnly = lines.length === 1 && Boolean((lines[0] as { breakdown?: unknown }).breakdown);
  const partners = (state.orders as Governed[]).filter(o => o.id !== order.id && o.customerId === order.customerId && o.type === order.type && o.currency === order.currency && orderTradeScope(o) === orderTradeScope(order) && open(o) && isOrderWritableInScope(o, state, optionalWorkspace?.workspace?.access, userId) && (canRelationsAdmin || o.ownerId === order.ownerId) && !orderDownstreamFacts(state as never, o.id).length && lines.length + state.orderLines.filter(l => l.orderId === o.id).length <= 200);
  const approved = order.governance?.status === 'approved';
  const CONTINUOUS_UNITS = new Set(['米', '码', '公斤']);
  const split = (): ModuleEditorSpec => ({ title: `拆分 ${order.code}`, submitLabel: '拆分', description: approved ? '原订单与新订单都需重新提交主单审批。' : undefined,
    sections: [{ id: 'lines', label: '移出的条目', fields: lines.map(l => 'q:' + l.id) }, { id: 'new', label: '新订单', fields: ['due', 'reason'] }],
    fields: [...lines.map(l => ({ key: 'q:' + l.id, label: `${l.style} · ${l.name}（共 ${l.qty} ${l.unit}）`, type: 'number' as const, min: 0, max: l.qty, step: CONTINUOUS_UNITS.has(l.unit) ? 'any' : 1, ...((l as { breakdown?: unknown }).breakdown ? { hint: '分色分码条目只能整条移出' } : {}) })),
      { key: 'due', label: '新订单交期', type: 'date', required: true }, { key: 'reason', label: '拆分原因', type: 'textarea', required: true }],
    initialValues: { ...Object.fromEntries(lines.map(l => ['q:' + l.id, ''])), due: order.due, reason: '' },
    issue: v => {
      let movedAll = lines.length > 0;
      let anyMoved = false;
      for (const l of lines) {
        const raw = String(v['q:' + l.id] ?? '').trim();
        if (!raw) { movedAll = false; continue; }
        if (!/^\d+(?:\.\d{1,4})?$/.test(raw)) return `${l.style} 移出数量最多支持四位小数`;
        const q = Number(raw);
        if (!Number.isFinite(q) || q < 0) return `${l.style} 移出数量须为非负有效数字`;
        if (q > l.qty) return `${l.style} 移出数量不能超过原条目数量（${l.qty} ${l.unit}）`;
        if (q > 0 && Boolean((l as { breakdown?: unknown }).breakdown) && q < l.qty) return `${l.style} 为分色分码条目，只能整条移出`;
        if (q > 0 && q < l.qty && !CONTINUOUS_UNITS.has(l.unit) && !Number.isInteger(q)) return `${l.style}（${l.unit}）部分移出数量须为整数`;
        if (q > 0) anyMoved = true;
        if (q < l.qty) movedAll = false;
      }
      if (anyMoved && movedAll) return '不能将全部条目整单移出，原订单须至少保留部分数量';
      return '';
    },
    submit: async v => {
      if (submitLockRef.current) return;
      if (!hasOrderWriteRef.current) throw new Error('当前账号无订单拆分或合并权限');
      const picks: Array<{ lineId: string; qty: number }> = [];
      let movedAll = lines.length > 0;
      for (const l of lines) {
        const raw = String(v['q:' + l.id] ?? '').trim();
        if (!raw) { movedAll = false; continue; }
        if (!/^\d+(?:\.\d{1,4})?$/.test(raw)) throw new Error(`${l.style} 移出数量最多支持四位小数`);
        const q = Number(raw);
        if (!Number.isFinite(q) || q < 0) throw new Error(`${l.style} 移出数量须为非负有效数字`);
        if (q > l.qty) throw new Error(`${l.style} 移出数量不能超过原条目数量（${l.qty} ${l.unit}）`);
        if (q > 0 && Boolean((l as { breakdown?: unknown }).breakdown) && q < l.qty) throw new Error(`${l.style} 为分色分码条目，只能整条移出`);
        if (q > 0 && q < l.qty && !CONTINUOUS_UNITS.has(l.unit) && !Number.isInteger(q)) throw new Error(`${l.style}（${l.unit}）部分移出数量须为整数`);
        if (q > 0) picks.push({ lineId: l.id, qty: q });
        if (q < l.qty) movedAll = false;
      }
      if (!picks.length) throw new Error('请填写至少一个条目的移出数量');
      if (movedAll) throw new Error('不能将全部条目整单移出，原订单须至少保留部分数量');
      const token = Symbol('order.split');
      const boundWsScope = activeWsScopeRef.current;
      const boundOrderId = activeOrderIdRef.current;
      const boundEpoch = epochRef.current;
      const usedRevision = resolveSubmitRevision(openedRevisionRef.current);
      submitLockRef.current = token;
      try {
        const command = { type: 'order.split', payload: { orderId: order.id, lines: picks, due: String(v.due ?? ''), reason: String(v.reason ?? '') } } as MistCommand;
        const r = usedRevision === undefined ? await run(command) : await run(command, { expectedRevision: usedRevision });
        if (!aliveRef.current || activeWsScopeRef.current !== boundWsScope || activeOrderIdRef.current !== boundOrderId || epochRef.current !== boundEpoch) return;
        recordCommitted(usedRevision, r);
        openedRevisionRef.current = undefined;
        const id = String(r.result.id || '');
        if (id) go('orders/detail', id);
      } catch (err) {
        if (
          aliveRef.current &&
          activeWsScopeRef.current === boundWsScope &&
          activeWsScopeRef.current === latestWsScopeRef.current &&
          activeOrderIdRef.current === boundOrderId &&
          activeOrderIdRef.current === latestOrderIdRef.current &&
          epochRef.current === boundEpoch &&
          isRevisionConflictError(err)
        ) {
          consumedRevisionRef.current = undefined;
          const refreshed = readLiveRevision();
          if (refreshed !== undefined) {
            renderedRevisionRef.current = refreshed;
            openedRevisionRef.current = refreshed;
          }
        }
        throw err;
      } finally {
        if (submitLockRef.current === token) submitLockRef.current = null;
      }
    } });
  const merge = (): ModuleEditorSpec => ({ title: `合并到 ${order.code}`, submitLabel: '合并', submitVariant: 'danger', description: `来源订单的条目并入本单，来源订单作废。${approved ? '本单需重新提交主单审批。' : ''}`,
    fields: [{ key: 'sourceOrderId', label: '并入的订单', type: 'select', required: true, options: [{ value: '', label: '请选择' }, ...partners.map(o => ({ value: o.id, label: `${o.code} · ${o.lines} 个条目 · 交期 ${o.due}` }))] }, { key: 'reason', label: '合并原因', type: 'textarea', required: true }],
    initialValues: { sourceOrderId: '', reason: '' },
    submit: async v => {
      if (submitLockRef.current) return;
      if (!hasOrderWriteRef.current) throw new Error('当前账号无订单拆分或合并权限');
      const token = Symbol('order.merge');
      const boundWsScope = activeWsScopeRef.current;
      const boundOrderId = activeOrderIdRef.current;
      const boundEpoch = epochRef.current;
      const usedRevision = resolveSubmitRevision(openedRevisionRef.current);
      submitLockRef.current = token;
      try {
        const command = { type: 'order.merge', payload: { orderId: order.id, sourceOrderId: String(v.sourceOrderId ?? ''), reason: String(v.reason ?? '') } } as MistCommand;
        const r = usedRevision === undefined ? await run(command) : await run(command, { expectedRevision: usedRevision });
        if (!aliveRef.current || activeWsScopeRef.current !== boundWsScope || activeOrderIdRef.current !== boundOrderId || epochRef.current !== boundEpoch) return;
        recordCommitted(usedRevision, r);
        openedRevisionRef.current = undefined;
      } catch (err) {
        if (
          aliveRef.current &&
          activeWsScopeRef.current === boundWsScope &&
          activeWsScopeRef.current === latestWsScopeRef.current &&
          activeOrderIdRef.current === boundOrderId &&
          activeOrderIdRef.current === latestOrderIdRef.current &&
          epochRef.current === boundEpoch &&
          isRevisionConflictError(err)
        ) {
          consumedRevisionRef.current = undefined;
          const refreshed = readLiveRevision();
          if (refreshed !== undefined) {
            renderedRevisionRef.current = refreshed;
            openedRevisionRef.current = refreshed;
          }
        }
        throw err;
      } finally {
        if (submitLockRef.current === token) submitLockRef.current = null;
      }
    } });
  return <>
    {eligible && <Button disabled={busy || lines.length === 0 || singleBreakdownOnly} title={singleBreakdownOnly ? uiText('分色分码条目只能整条移出，单条目订单无法拆分') : undefined} onClick={() => { openedRevisionRef.current = captureRevision(); setSpec(split()); }}>{uiText('拆分订单')}</Button>}
    {eligible && partners.length > 0 && <Button disabled={busy} onClick={() => { openedRevisionRef.current = captureRevision(); setSpec(merge()); }}>{uiText('合并订单')}</Button>}
    <ModuleEditorDialog spec={spec} onClose={closeDialog} />
  </>;
}
