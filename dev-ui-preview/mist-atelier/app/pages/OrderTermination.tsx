import { uiText, ui } from '../../../../services/interfaceLanguage';
/** BB-ORD-7：草稿 / 已退回订单作废，已批准订单申请取消；终止后只读。 */
import React from 'react';
import { Ban, XCircle } from 'lucide-react';
import { Banner, Button, Dialog, Field, KeyValue, TextArea } from '../../../../components/mist';
import type { MistCommand, MistOrder, MistState } from '../../../../server/src/shared/mistWorkspace';
import { ORDER_CANCEL_ALTERNATIVE, orderCancelBlockers, type OrderGovernanceFields } from '../../../../server/src/shared/mistOrderGovernance';
import { isLineClosed } from '../../../../server/src/shared/mistOrderClosure';
import { OrderChangeImpactList } from './OrderChangeImpactList';
import { businessWhen } from './modules/pageKit';
import * as mistWorkspace from '../runtime/workspace';
import { useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { isRevisionConflictError } from './modules/useRevisionLock';
import { isOrderWritableInScope } from './modules/PricingPage';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';

function useSafeOptionalMistWorkspace() {
  return Object.prototype.hasOwnProperty.call(mistWorkspace, 'useOptionalMistWorkspace')
    ? mistWorkspace.useOptionalMistWorkspace()
    : undefined;
}

type Go = (view: string, id?: string, target?: Record<string, string | undefined>) => void;
type Governed = MistOrder & { governance?: OrderGovernanceFields };

const validRevision = (rev: unknown): number | undefined =>
  typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 0 ? rev : undefined;
const maxValidRevision = (...values: unknown[]): number | undefined => {
  let best: number | undefined;
  for (const v of values) {
    const rev = validRevision(v);
    if (rev !== undefined && (best === undefined || rev > best)) best = rev;
  }
  return best;
};

/** 订单是否已终止（作废 / 取消）或取消审批中：页面所有编辑入口据此锁定。 */
export function orderLocked(order: Governed) {
  const g = order.governance;
  return g?.status === 'void' || g?.status === 'cancelled' || g?.cancellation?.status === 'pending';
}

/** Order termination state as one status line under the header: what happened, why, who and when (Beijing time). */
export function OrderTerminationBanner({ order, state: propState }: { order: Governed; state?: MistState | null }) {
  const session = useOptionalMistSession();
  const ws = useSafeOptionalMistWorkspace();
  const state = propState ?? ws?.state;
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskReason = (raw?: string | null) => {
    if (!raw) return '';
    return hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : raw;
  };
  const g = order.governance, t = g?.termination, c = g?.cancellation;
  const line = (tone: 'neutral' | 'bad' | 'warn', title: string, reason: string, role: string, name: string, at?: string) =>
    <Banner variant="status" tone={tone} title={uiText(title)} preserveText>{[maskReason(reason), name && `${uiText(role)} ${name}`, at && businessWhen(at)].filter(Boolean).join(' · ')}</Banner>;
  if (g?.status === 'void') return line('neutral', '已作废', t?.reason || '', '作废人', t?.byName || '', t?.at);
  if (g?.status === 'cancelled') return line('bad', '已取消', t?.reason || c?.reason || '', '批准人', c?.decidedName || t?.byName || '', t?.at);
  if (c?.status === 'pending') return line('warn', '取消审批中', c.reason, '申请人', c.requesterName, c.requestedAt);
  if (c?.status === 'rejected') return line('neutral', '取消已退回', c.note || '', '审批人', c.decidedName || '', c.decidedAt);
  return null;
}

/** 所有条目已出足（离港 ≥ 订单数量）或已结案：订单已履约完成，取消无意义，不再提供入口。 */
export function orderFulfilled(state: MistState, order: Pick<MistOrder, 'id'>) {
  const lines = state.orderLines.filter(line => line.orderId === order.id);
  const departed = (state.fulfillment?.shipments || []).filter(s => s.state === 'departed');
  return lines.length > 0 && lines.every(line => isLineClosed(line) || departed.reduce((sum, s) => sum + s.lines.filter(item => item.lineId === line.id).reduce((n, item) => n + Math.round(item.quantity * 10000), 0), 0) >= Math.round(line.qty * 10000));
}

/** Lines not closed and not fully departed, with the quantity still to ship. */
function openLines(state: MistState, order: Pick<MistOrder, 'id'>) {
  const departed = (state.fulfillment?.shipments || []).filter(s => s.state === 'departed');
  return state.orderLines.filter(line => line.orderId === order.id && !isLineClosed(line)).map(line => {
    const shipped = departed.reduce((sum, s) => sum + s.lines.filter(item => item.lineId === line.id).reduce((n, item) => n + Math.round(item.quantity * 10000), 0), 0);
    return { line, left: Math.max(0, Math.round(line.qty * 10000) - shipped) / 10000 };
  }).filter(row => row.left > 0);
}

export function OrderTerminationButton({ state, order, busy, run, go }: { state: MistState; order: Governed; busy: boolean; run: (command: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown>; go: Go }) {
  const { workspace, pending, pendingCreate, getLiveRevision } = useMistWorkspace();
  const session = useOptionalMistSession();
  const workspaceId = workspace?.id ?? '';
  const sessionScope = `${session?.sessionKey ?? ''}:${session?.user?.id ?? ''}`;
  const g = order.governance, [open, setOpen] = React.useState(false), [reason, setReason] = React.useState(''), [failure, setFailure] = React.useState(''), [working, setWorking] = React.useState(false), [failedAfterSubmit, setFailedAfterSubmit] = React.useState(false);
  const busyRef = React.useRef(false);
  const opEpochRef = React.useRef(0);
  const expectedRevisionRef = React.useRef<number | undefined>(undefined);
  const mountedRef = React.useRef(true);
  const prevTargetRef = React.useRef({ workspaceId, sessionScope, orderId: order.id });
  const orderInScope = isOrderWritableInScope(order, state, workspace?.access, session?.user?.id || '');
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskText = React.useCallback((raw?: string | null) => {
    if (!raw) return '';
    return hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : raw;
  }, [hiddenNames]);
  const hasWritePermission = session?.hasPermission('orders:write') !== false && orderInScope;
  const hadWritePermissionRef = React.useRef(hasWritePermission);
  if (hasWritePermission) hadWritePermissionRef.current = true;
  const revokedWriteMidSession = hadWritePermissionRef.current && !hasWritePermission;
  const mode: 'void' | 'cancel' | null =
    order.replacementSource || !g || g.status === 'void' || g.status === 'cancelled' || g.cancellation?.status === 'pending'
      ? null
      : g.status === 'draft' || g.status === 'rejected'
        ? 'void'
        : g.status === 'approved'
          ? 'cancel'
          : null;
  const lastModeRef = React.useRef<'void' | 'cancel'>('void');
  if (mode) lastModeRef.current = mode;
  const canTerminate = Boolean(hasWritePermission && !revokedWriteMidSession && mode && !(mode === 'cancel' && orderFulfilled(state, order)));
  const unsaved = useUnsavedGuard({ dirty: canTerminate && open && reason.trim() !== '' && !working && !pending && !pendingCreate });
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opEpochRef.current += 1;
      busyRef.current = false;
    };
  }, []);
  React.useEffect(() => {
    const prev = prevTargetRef.current;
    if (prev.workspaceId === workspaceId && prev.sessionScope === sessionScope && prev.orderId === order.id) return;
    const isColdHydrate = prev.workspaceId === '' && workspaceId !== '' && prev.sessionScope === sessionScope && prev.orderId === order.id;
    prevTargetRef.current = { workspaceId, sessionScope, orderId: order.id };
    if (isColdHydrate) return;
    opEpochRef.current += 1;
    busyRef.current = false;
    expectedRevisionRef.current = undefined;
    unsaved.release();
    setWorking(false);
    setFailedAfterSubmit(false);
    setOpen(false);
    setReason('');
    setFailure('');
  }, [workspaceId, sessionScope, order.id]);
  React.useEffect(() => {
    if (!canTerminate && !working && !busyRef.current && !failedAfterSubmit) {
      expectedRevisionRef.current = undefined;
      unsaved.release();
      setOpen(false);
      setReason('');
      setFailure('');
    }
  }, [canTerminate, working, failedAfterSubmit, unsaved.release]);
  if ((!canTerminate || !mode || !g) && !(open && (working || busyRef.current || failedAfterSubmit))) return null;
  const activeMode = mode ?? lastModeRef.current;
  const blockers = activeMode === 'cancel' ? orderCancelBlockers(state, order) : [], changePending = g?.changeDraft?.status === 'pending';
  const requestClose = () => {
    if (working || busyRef.current) return;
    unsaved.guard(() => {
      expectedRevisionRef.current = undefined;
      setFailedAfterSubmit(false);
      setOpen(false);
      setReason('');
      setFailure('');
    });
  };
  const submit = async () => {
    if (busy || busyRef.current || working) return; setFailure(''); setFailedAfterSubmit(false);
    if (session?.hasPermission('orders:write') === false) { setFailure('当前账号无订单作废或取消权限'); return; }
    if (!canTerminate || !mode || !g) { setFailure('当前订单状态已变更，不能提交'); return; }
    if (!reason.trim()) { setFailure(mode === 'void' ? '请填写作废原因' : '请填写取消原因'); return; }
    const epoch = opEpochRef.current;
    const expectedRevision = expectedRevisionRef.current;
    busyRef.current = true;
    setWorking(true);
    try {
      const cmd = (mode === 'void' ? { type: 'order.governance.void', payload: { orderId: order.id, reason: reason.trim() } } : { type: 'order.governance.requestCancel', payload: { orderId: order.id, reason: reason.trim() } }) as MistCommand;
      await (expectedRevision !== undefined ? run(cmd, { expectedRevision }) : run(cmd));
      if (!mountedRef.current || opEpochRef.current !== epoch) return;
      unsaved.release();
      expectedRevisionRef.current = undefined;
      setFailedAfterSubmit(false);
      setOpen(false); setReason('');
    }
    catch (problem) {
      if (!mountedRef.current || opEpochRef.current !== epoch) return;
      if (isRevisionConflictError(problem)) {
        const liveNow = maxValidRevision(getLiveRevision?.(), workspace?.revision);
        if (liveNow !== undefined) {
          expectedRevisionRef.current = liveNow;
        }
      }
      setFailedAfterSubmit(true);
      setFailure(problem instanceof Error ? problem.message : '提交失败，请重试');
    }
    finally {
      if (opEpochRef.current === epoch) {
        busyRef.current = false;
        if (mountedRef.current) setWorking(false);
      }
    }
  };
  const title = activeMode === 'void' ? '作废订单' : '申请取消订单';
  const submitDisabledReason = working
    ? '正在提交，请稍候'
    : busy
      ? '正在保存，请稍候'
      : !canTerminate
        ? '当前账号无订单作废或取消权限'
        : blockers.length > 0
          ? ORDER_CANCEL_ALTERNATIVE
          : changePending
            ? '请先处理变更审批，再申请取消。'
            : undefined;
  return <>
    {canTerminate && mode && g && <Button icon={mode === 'void' ? Ban : XCircle} variant="danger" disabled={busy} title={busy ? uiText('正在保存，请稍候') : undefined} onClick={() => { expectedRevisionRef.current = maxValidRevision(getLiveRevision?.(), workspace?.revision); unsaved.restore(); setFailedAfterSubmit(false); setOpen(true); setFailure(''); }}>{uiText(title)}</Button>}
    <Dialog open={open} onClose={requestClose} title={`${uiText(title)} · ${order.code}`} preserveTitle width={720}
      footer={<><Button disabled={working} title={working ? uiText('正在提交，请稍候') : undefined} onClick={requestClose}>{uiText("返回")}</Button><Button variant="danger" loading={working} disabled={busy || working || !canTerminate || blockers.length > 0 || changePending} title={submitDisabledReason ? uiText(submitDisabledReason) : undefined} onClick={() => void submit()}>{uiText(activeMode === 'void' ? '确认作废' : '提交取消审批')}</Button></>}>
      {failure && <Banner tone="bad" title={uiText("未能提交")} preserveText>{uiText(failure)}</Banner>}
      {activeMode === 'void'
        ? <Banner variant="notice" tone="warn" title={uiText("作废后订单只读")}>{uiText("记录保留，停止采购与履约。")}</Banner>
        : blockers.length
          ? <><Banner variant="notice" tone="bad" title={uiText(ORDER_CANCEL_ALTERNATIVE)}>{ui`${blockers.map(b => maskText(b)).join('；')}。`}</Banner>
            {/* ord34：列出尚未出足的条目，直接到条目详情结案。 */}
            <div className="mist-col">{openLines(state, order).map(row => <div key={row.line.id} className="mist-row mist-module-actions"><span>{maskText(row.line.name)} · {maskText(row.line.style)}</span><span className="mist-note">{ui`未出运 ${row.left} ${row.line.unit}`}</span><span className="mist-spacer" /><Button size="sm" disabled={working || busy} onClick={() => { unsaved.release(); expectedRevisionRef.current = undefined; setFailedAfterSubmit(false); setOpen(false); go('orders/detail', order.id, { orderLineId: row.line.id }); }}>{uiText('去结案')}</Button></div>)}</div></>
          : <Banner variant="notice" tone="warn" title={uiText("取消须经订单审批人批准")}>{uiText("审批期间暂停新的采购、生产与出运。")}</Banner>}
      {changePending && <Banner variant="notice" tone="warn" title={uiText("有待审批的变更")}>{uiText("请先处理变更审批，再申请取消。")}</Banner>}
      {activeMode === 'cancel' && <KeyValue items={[{ label: '订单', value: `${order.code} · ${canReadCustomers ? order.customer : uiText('已隐藏')}` }, { label: '交期', value: order.due }]} />}
      {activeMode === 'cancel' && !blockers.length && <OrderChangeImpactList state={state} order={order} lines={[]} go={go} note={uiText("批准取消后，下列采购、生产、出运各生成一条“订单已取消，请处理”待办；不会自动改动这些记录。")} />}
      <fieldset className="mist-form-lock" disabled={working || busy || !canTerminate}><Field label={uiText(activeMode === 'void' ? '作废原因' : '取消原因')} required full><TextArea aria-label={uiText(activeMode === 'void' ? '作废原因' : '取消原因')} disabled={working || busy || !canTerminate} value={reason} onChange={e => setReason(e.target.value)} /></Field></fieldset>
    </Dialog>
    {unsaved.dialog}
  </>;
}
