import { uiText, ui, uiUnit } from '../../../../services/interfaceLanguage';
/** BB-ORD-5：条目按实际结案的确认弹窗。结案数量 = 已离港数量；范围内直接结案，超出范围提交审批。 */
import React from 'react';
import { Banner, Button, Dialog, Field, KeyValue, TextArea } from '../../../../components/mist';
import type { MistOrderLine } from '../../../../server/src/shared/mistWorkspace';
import type { lineToleranceStatus } from '../../../../server/src/shared/mistOrderClosure';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { formatOrderQuantity as q } from './orderAmounts';
import * as mistWorkspace from '../runtime/workspace';
import * as mistAuth from '../runtime/auth';

function useSafeOptionalMistWorkspace() {
  return Object.prototype.hasOwnProperty.call(mistWorkspace, 'useOptionalMistWorkspace')
    ? mistWorkspace.useOptionalMistWorkspace()
    : undefined;
}
function useSafeOptionalMistSession() {
  if (Object.prototype.hasOwnProperty.call(mistAuth, 'useOptionalMistSession')) return mistAuth.useOptionalMistSession();
  return null;
}

export function LineCloseDialog({ open, line, status, canSubmit = true, onClose, onSubmit }: { open: boolean; line: MistOrderLine; status: ReturnType<typeof lineToleranceStatus>; canSubmit?: boolean; onClose: () => void; onSubmit: (reason: string) => Promise<unknown> }) {
  const ws = useSafeOptionalMistWorkspace();
  const session = useSafeOptionalMistSession();
  const scopeKey = `${session?.sessionKey ?? ''}\0${session?.user?.id ?? ''}\0${ws?.workspace?.id ?? ''}`;
  const externalLocked = Boolean(ws?.saving || ws?.pending || ws?.pendingCreate);
  const [reason, setReason] = React.useState(''), [busy, setBusy] = React.useState(false), [failure, setFailure] = React.useState('');
  const submitLockRef = React.useRef(false);
  const opEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const formLocked = busy || externalLocked || !canSubmit;
  const unsaved = useUnsavedGuard({ dirty: open && canSubmit && !externalLocked && reason.trim() !== '' && !busy });
  const unsavedReleaseRef = React.useRef(unsaved.release);
  unsavedReleaseRef.current = unsaved.release;
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opEpochRef.current += 1;
      submitLockRef.current = false;
    };
  }, []);
  React.useEffect(() => {
    opEpochRef.current += 1;
    submitLockRef.current = false;
    unsavedReleaseRef.current();
    setReason('');
    setFailure('');
    setBusy(false);
  }, [open, line.id, scopeKey]);
  const requestClose = () => {
    if (busy || submitLockRef.current || ws?.saving) return;
    unsaved.guard(() => {
      setReason('');
      setFailure('');
      onClose();
    });
  };
  const within = status.departed >= status.min && status.departed <= status.max;
  const submit = async () => {
    if (busy || submitLockRef.current || externalLocked) return;
    if (!canSubmit) { setFailure('当前账号无条目结案权限'); return; }
    if (!reason.trim()) { setFailure('请写明结案原因'); return; }
    const epoch = opEpochRef.current;
    submitLockRef.current = true;
    setBusy(true); setFailure('');
    try {
      await onSubmit(reason.trim());
      if (!mountedRef.current || opEpochRef.current !== epoch) return;
      unsaved.release();
      setReason('');
      onClose();
    } catch (problem) {
      if (!mountedRef.current || opEpochRef.current !== epoch) return;
      setFailure(problem instanceof Error ? problem.message : '结案未成功，请重试');
    } finally {
      if (opEpochRef.current === epoch) {
        submitLockRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  };
  return <><Dialog open={open} onClose={requestClose} title={uiText("按实际完工结案")} description={`${line.style} · ${line.name}`} preserveDescription footer={<><Button disabled={busy || !!ws?.saving} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={formLocked} onClick={() => void submit()}>{uiText(within ? '确认结案' : '提交结案审批')}</Button></>}>
    <KeyValue items={[{ label: '订单数量', value: `${q(line.qty)} ${uiUnit(line.unit)}` }, { label: '溢短装条款', value: status.text }, { label: '允许范围', value: `${q(status.min)} – ${q(status.max)} ${uiUnit(line.unit)}` }, { label: '结案数量（已离港）', value: `${q(status.departed)} ${uiUnit(line.unit)}` }]} />
    {within ? <Banner variant="notice" tone="ok" title={uiText("在允许范围内")}>{uiText("确认后直接结案。")}</Banner> : <Banner variant="notice" tone="warn" title={uiText("超出允许范围")}>{uiText("将提交订单审批人审批，批准后才结案；申请人不能自批。")}</Banner>}
    <fieldset className="mist-form-lock" disabled={formLocked}><Field label={uiText("结案原因")} required full><TextArea aria-label={uiText("结案原因")} value={reason} disabled={formLocked} onChange={event => setReason(event.target.value)} /></Field></fieldset>
    {failure && <Banner tone="bad" title={uiText("未能结案")} preserveText>{uiText(failure)}</Banner>}
  </Dialog>{unsaved.dialog}</>;
}
