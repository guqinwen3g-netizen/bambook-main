import {SAMPLE_SEND_PURPOSES,type SampleSendPurpose} from '../../../../server/src/shared/mistSampleSending';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/** BB-DEV-6 / BB-DEV-8：本版实物形态（同一样品仓库档案多行余额）与从本版准确实物寄样。 */
import React from 'react';
import { PackagePlus, Send } from 'lucide-react';
import { Banner, Button, Card, CardFooter, CardHeader, DataTable, Dialog, EmptyState, Field, FormGrid, Mono, Select, TextArea, TextInput, TextLink, useToast } from '../../../../components/mist';
import { validFabricSample, developmentDomain, developmentInitiator, sampleUnitAllowsDecimal, sampleUnitsFor } from '../../../../server/src/shared/mistDevelopmentDomain';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';
import { developmentVersionSamples, sampleDispatchBlocker, sampleFormBlocker, type MistSampleDispatch } from '../../../../server/src/shared/mistDevelopmentSamples';
import { fulfillmentPositions } from '../../../../server/src/shared/mistFulfillment';
import type { MistCommand, MistDev, MistState, MistVersion } from '../../../../server/src/shared/mistWorkspace';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { OptionInput } from './OptionInput';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { today } from './modules/fulfillmentKit';
import { businessDate } from '../runtime/businessClock';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { CURRENCIES, FABRIC_SAMPLE_FORMS } from '../runtime/tradeOptions';
import * as workspaceRuntime from '../runtime/workspace';
import * as authRuntime from '../runtime/auth';

const resolveStaticHook = <T,>(
  mod: object,
  primaryKey: string,
  fallbackKey: string,
  empty: () => T,
): (() => T) => {
  try {
    if (Object.prototype.hasOwnProperty.call(mod, primaryKey)) {
      const fn = (mod as Record<string, unknown>)[primaryKey];
      if (typeof fn === 'function') return fn as () => T;
    }
    if (Object.prototype.hasOwnProperty.call(mod, fallbackKey)) {
      const fn = (mod as Record<string, unknown>)[fallbackKey];
      if (typeof fn === 'function') return fn as () => T;
    }
  } catch {
    // Legacy test mocks may omit optional exports behind strict namespace proxies.
  }
  return empty;
};
const useWorkspaceHook = resolveStaticHook<workspaceRuntime.MistWorkspaceContext | undefined>(
  workspaceRuntime,
  'useOptionalMistWorkspace',
  'useMistWorkspace',
  () => undefined,
);
const useSessionHook = resolveStaticHook<authRuntime.MistSession | null>(
  authRuntime,
  'useOptionalMistSession',
  'useMistSession',
  () => null,
);

type Props = { state: MistState; dev: MistDev; version: MistVersion; disabled?: boolean; pending?: boolean; canWrite?: boolean; run: (command: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown> };
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const FORMS = FABRIC_SAMPLE_FORMS.map(option => option.value);
const emptyForm = () => ({ form: '米样', quantity: '', unit: '米', location: '', color: '' });
const emptyDispatch = () => ({ purpose:'confirmation' as SampleSendPurpose,sampleId: '', sourceLocation: '__choose__', quantity: '', recipient: '', trackingNo: '', feeAmount: '', feeCurrency: 'CNY', note: '' });
const sampleDialogSnapshot = (
  kind: 'form' | 'dispatch' | 'fee' | 'receipt' | null,
  form: ReturnType<typeof emptyForm>,
  dispatch: ReturnType<typeof emptyDispatch>,
  fee: { row: MistSampleDispatch | null; amount: string; currency: string },
  receipt: { row: MistSampleDispatch | null; date: string; feedback: string },
) => {
  if (kind === 'form') return stableJson({ kind, form });
  if (kind === 'dispatch') return stableJson({ kind, dispatch });
  if (kind === 'fee') return stableJson({ kind, rowId: fee.row?.id ?? '', amount: fee.amount, currency: fee.currency });
  if (kind === 'receipt') return stableJson({ kind, rowId: receipt.row?.id ?? '', date: receipt.date, feedback: receipt.feedback });
  return '';
};
/** 寄样数量校验（涵盖非正数、非整数、超总可用余额）；通过时返回 null。 */
export function dispatchQuantityError(sample: { unit: string; available: number } | undefined, rawQuantity: string): string | null {
  if (!sample) return null;
  const quantity = Number(rawQuantity);
  if (!rawQuantity.trim() || !Number.isFinite(quantity) || quantity <= 0) return uiText('请填写寄出数量');
  const unit = uiUnit(sample.unit);
  if (!sampleUnitAllowsDecimal(sample.unit) && !Number.isInteger(quantity)) {
    return unit ? ui`按${unit}计的实物须整数寄出` : uiText('该实物须整数寄出');
  }
  if (quantity > sample.available) return unit ? ui`寄出数量超过可用余额 ${sample.available} ${unit}` : ui`寄出数量超过可用余额 ${sample.available}`;
  return null;
}
/** 寄样表单的前端校验（服务端仍按可用余额复核）；通过时返回 null。 */
export function dispatchFormError(sample: { unit: string; available: number } | undefined, value: { quantity: string; recipient: string; feeAmount: string; feeCurrency: string }): string | null {
  if (!sample) return uiText('请选择本版的准确实物');
  const quantityError = dispatchQuantityError(sample, value.quantity);
  if (quantityError) return quantityError;
  if (!value.recipient.trim()) return uiText('请填写收件方');
  if (value.feeAmount.trim() && (!/^\d{1,12}(\.\d{1,2})?$/.test(value.feeAmount.trim()) || !/^[A-Za-z]{3}$/.test(value.feeCurrency.trim()))) return uiText('寄样费须为最多两位小数的金额和三位币种代码');
  return null;
}

export function DevSampleFormsCard({ state, dev, version, disabled, pending, canWrite, run }: Props) {
  useInterfaceLanguage();
  const toast = useToast();
  const ws = useWorkspaceHook();
  const session = useSessionHook();
  const effectivePending = Boolean(pending || ws?.pending || ws?.pendingCreate);
  const effectiveCanWrite = canWrite ?? (typeof session?.hasPermission === 'function' ? session.hasPermission('products:write') : true);
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read') === true;
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read') === true;
  const hiddenPartyNames = React.useMemo(() => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms), [state, canReadCustomers, canReadSuppliers]);
  const isInternalDev = developmentInitiator(dev.values) === 'internal';
  const maskSampleText = (raw: string | undefined) => (raw && hiddenPartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenPartyNames, uiText('已隐藏')) : (raw || ''));
  const maskSampleLoc = (loc: string | undefined) => {
    const base = maskSupplierLocation(loc, state, canReadSuppliers);
    return base === uiText('已隐藏') ? base : maskSampleText(base);
  };
  const maskDispatchRecipient = (row: MistSampleDispatch) => {
    if (!row.recipient) return '';
    if (!canReadCustomers && !isInternalDev && (!row.purpose || row.purpose === 'confirmation')) return uiText('已隐藏');
    if (!canReadSuppliers && row.purpose === 'rework') return uiText('已隐藏');
    return maskSampleText(row.recipient);
  };
  const workspaceScopeKey = JSON.stringify([session?.sessionKey ?? '', session?.user?.id ?? '', session?.user?.companyId ?? '', ws?.workspace?.id ?? '']);
  const scopeKey = JSON.stringify([workspaceScopeKey, dev.id, version.id]);
  const workspaceRevision = validRevision(ws?.workspace?.revision);
  const workspaceRevisionRef = React.useRef(workspaceRevision);
  const fabric = developmentDomain(dev.values) === 'fabric';
  const samples = developmentVersionSamples(state, version);
  const dispatches = version.dispatches || [];
  const formBlocker = fabric ? sampleFormBlocker(state, dev, version) : null;
  const dispatchBlocker = sampleDispatchBlocker(state, dev, version,'other');
  const [dialog, setDialog] = React.useState<'form' | 'dispatch' | 'fee' | 'receipt' | null>(null), [busy, setBusy] = React.useState(false), [failure, setFailure] = React.useState('');
  const [form, setForm] = React.useState(emptyForm), [dispatch, setDispatch] = React.useState(emptyDispatch), [fee, setFee] = React.useState<{ row: MistSampleDispatch | null; amount: string; currency: string }>({ row: null, amount: '', currency: 'CNY' });
  const [receipt, setReceipt] = React.useState<{ row: MistSampleDispatch | null; date: string; feedback: string }>({ row: null, date: '', feedback: '' });
  const [initialSnapshot, setInitialSnapshot] = React.useState<string | null>(null);
  const dirty = !!dialog && effectiveCanWrite && !effectivePending && initialSnapshot !== null && sampleDialogSnapshot(dialog, form, dispatch, fee, receipt) !== initialSnapshot;
  const unsaved = useUnsavedGuard({ dirty });
  const dirtyRef = React.useRef(dirty);
  const unsavedReleaseRef = React.useRef(unsaved.release);
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  React.useLayoutEffect(() => {
    dirtyRef.current = dirty;
    unsavedReleaseRef.current = unsaved.release;
    unsavedRestoreRef.current = unsaved.restore;
  }, [dirty, unsaved.release, unsaved.restore]);
  const mountedRef = React.useRef(false);
  const busyRef = React.useRef(false);
  const scopeEpochRef = React.useRef(0);
  const activeWorkspaceScopeRef = React.useRef(workspaceScopeKey);
  const activeScopeRef = React.useRef(scopeKey);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const dialogRevisionRef = React.useRef<number | undefined>(undefined);
  const computeLiveRevision = () => {
    const liveGetter = validRevision(ws?.getLiveRevision?.());
    const fromWorkspace = workspaceRevisionRef.current !== undefined && liveGetter !== undefined
      ? Math.max(workspaceRevisionRef.current, liveGetter)
      : (liveGetter ?? workspaceRevisionRef.current);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined ? Math.max(fromWorkspace, fromReceipt) : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const noteReceiptRevision = (result: unknown, usedRevision: number | undefined) => {
    if (usedRevision === undefined && workspaceRevisionRef.current === undefined) return;
    const rev = validRevision((result as { revision?: unknown } | null)?.revision);
    if (rev !== undefined) {
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined ? rev : Math.max(lastReceiptRevisionRef.current, rev);
      if (consumedRevisionRef.current !== undefined && rev > consumedRevisionRef.current) consumedRevisionRef.current = undefined;
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined ? usedRevision : Math.max(consumedRevisionRef.current, usedRevision);
    }
  };
  const runWithRevision = (command: MistCommand, expectedRevision: number | undefined) =>
    expectedRevision !== undefined ? run(command, { expectedRevision }) : run(command);
  const openDialog = (next: 'form' | 'dispatch' | 'fee' | 'receipt', snapshot: string) => {
    dialogRevisionRef.current = computeLiveRevision();
    unsavedRestoreRef.current();
    setInitialSnapshot(snapshot);
    setFailure('');
    setDialog(next);
  };
  const closeDialog = () => {
    if (dirtyRef.current) unsavedReleaseRef.current();
    dialogRevisionRef.current = undefined;
    setInitialSnapshot(null);
    setDialog(null);
    setFailure('');
  };
  const requestClose = () => {
    if (busy || busyRef.current) return;
    unsaved.guard(closeDialog);
  };
  const closeOnDisabled = canWrite === undefined ? Boolean(disabled && !effectivePending) : false;
  React.useEffect(() => {
    if ((effectiveCanWrite && !closeOnDisabled) || !dialog || busy || busyRef.current) return;
    if (dirtyRef.current) unsavedReleaseRef.current();
    dialogRevisionRef.current = undefined;
    setInitialSnapshot(null);
    setDialog(null);
    setFailure('');
  }, [effectiveCanWrite, closeOnDisabled, dialog, busy]);
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    workspaceRevisionRef.current = workspaceRevision;
    if (activeWorkspaceScopeRef.current !== workspaceScopeKey) {
      activeWorkspaceScopeRef.current = workspaceScopeKey;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
    }
    if (workspaceRevision !== undefined && consumedRevisionRef.current !== undefined && workspaceRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
    if (activeScopeRef.current !== scopeKey) {
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      dialogRevisionRef.current = undefined;
      busyRef.current = false;
      if (dirtyRef.current) unsavedReleaseRef.current();
      setInitialSnapshot(null);
      setBusy(false);
      setDialog(null);
      setFailure('');
    }
  }, [workspaceScopeKey, workspaceRevision, scopeKey]);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
    };
  }, []);
  const picked = samples.find(sample => sample.id === dispatch.sampleId);
  const positions = picked ? fulfillmentPositions(picked) : [];
  const position = positions.find(item => item.location === dispatch.sourceLocation);
  const qualityBlocker=sampleDispatchBlocker(state,dev,version,dispatch.purpose,dispatch.sampleId);
  const pickedUnit = picked ? uiUnit(picked.unit) : '';
  const positionSelectionError = picked && positions.length > 1 && !position ? uiText('请选择本次实际出库位置') : null;
  const positionQuantityError = picked && positions.length > 1 && position && Number(dispatch.quantity) > position.available
    ? (pickedUnit ? ui`所选位置可用数量不足：${position.available} ${pickedUnit}` : ui`所选位置可用数量不足：${position.available}`)
    : null;
  const quantityError = dispatchQuantityError(picked, dispatch.quantity) || positionQuantityError;
  const dispatchError = dispatchFormError(picked, dispatch)
    || positionSelectionError
    || positionQuantityError
    || qualityBlocker
    || (dispatch.purpose !== 'confirmation' && !dispatch.note.trim() ? uiText('请填写本次寄送用途说明') : null);
  const formError = !validFabricSample(Number(form.quantity), form.form, form.unit) ? uiText('请填写形态、数量和单位：米样按米或码，按份 / 张 / 个 / 色位计须为整数') : null;
  const off = Boolean(disabled || effectivePending || !effectiveCanWrite || busy);
  const submit = async (kind: 'form' | 'dispatch' | 'fee' | 'receipt') => {
    if (off || busyRef.current) return;
    const capturedRevision = dialogRevisionRef.current;
    const capturedEpoch = scopeEpochRef.current;
    const capturedScope = activeScopeRef.current;
    const isSameScope = () => mountedRef.current && scopeEpochRef.current === capturedEpoch && activeScopeRef.current === capturedScope;
    busyRef.current = true; setBusy(true); setFailure('');
    try {
      let res: unknown;
      let toastMessage = '';
      if (kind === 'form') {
        if (formError) throw Error(formError);
        res = await runWithRevision({ type: 'development.version.addSampleForm', payload: { devId: dev.id, versionId: version.id, form: form.form.trim(), quantity: Number(form.quantity), unit: form.unit.trim(), location: form.location, color: form.color } }, capturedRevision);
        const fUnit = uiUnit(form.unit);
        toastMessage = fUnit ? ui`已追加 ${uiText(form.form)} ${form.quantity} ${fUnit}，样品仓库同一档案新增一行` : ui`已追加 ${uiText(form.form)} ${form.quantity}，样品仓库同一档案新增一行`;
      } else if (kind === 'dispatch') {
        if (dispatchError) throw Error(dispatchError);
        if (!isInternalDev && dev.customerId && dispatch.purpose !== 'testing' && dispatch.purpose !== 'rework') {
          if ((state.market?.relations || []).some(r => r.customerId === dev.customerId && r.status === 'archived')) {
            throw Error(uiText('客户已停用，请先恢复客户档案再寄送样品'));
          }
          const held = relationHoldReason(state, { customerId: dev.customerId }, !canReadCustomers);
          if (held) throw Error(uiText(held));
        }
        res = await runWithRevision({ type: 'development.sample.dispatch', payload: { devId: dev.id, versionId: version.id, purpose:dispatch.purpose,sampleId: dispatch.sampleId, quantity: Number(dispatch.quantity), recipient: dispatch.recipient, trackingNo: dispatch.trackingNo, note: dispatch.note, fee: dispatch.feeAmount.trim() ? { amount: Number(dispatch.feeAmount), currency: dispatch.feeCurrency.trim().toUpperCase() } : null, ...(positions.length > 1 ? { sourceLocation: dispatch.sourceLocation } : {}) } }, capturedRevision);
        const dUnit = uiUnit(picked!.unit);
        toastMessage = dUnit ? ui`已寄出 ${dispatch.quantity} ${dUnit}，样品仓库已出库并扣减余额` : ui`已寄出 ${dispatch.quantity}，样品仓库已出库并扣减余额`;
      } else if (kind === 'receipt') {
        if (!receipt.row) throw Error(uiText('请选择寄样记录'));
        const recDate = receipt.date.trim();
        const nowDay = today();
        if (!isCalendarDay(recDate)) throw Error(uiText('签收日期格式无效'));
        if (recDate > nowDay) throw Error(uiText('签收日期不能晚于今天'));
        const recordedDay = receipt.row.recordedAt
          ? (isCalendarDay(receipt.row.recordedAt) ? receipt.row.recordedAt : (Number.isFinite(Date.parse(receipt.row.recordedAt)) ? businessDate(receipt.row.recordedAt) : ''))
          : '';
        if (recordedDay && recDate < recordedDay) throw Error(uiText('签收日期不能早于寄出日期'));
        res = await runWithRevision({ type: 'development.sample.dispatchReceived', payload: { devId: dev.id, versionId: version.id, dispatchId: receipt.row.id, date: recDate, feedback: receipt.feedback } }, capturedRevision);
        toastMessage = uiText('已登记签收');
      } else {
        if (dev.billing?.request) throw Error(uiText('原费用申请处理中，请先撤回或完成核对后再登记费用'));
        if (!fee.row || !/^\d{1,12}(\.\d{1,2})?$/.test(fee.amount.trim()) || !/^[A-Za-z]{3}$/.test(fee.currency.trim())) throw Error(uiText('请填写最多两位小数的金额和三位币种代码'));
        res = await runWithRevision({ type: 'development.sample.dispatchFee', payload: { devId: dev.id, versionId: version.id, dispatchId: fee.row.id, fee: { amount: Number(fee.amount), currency: fee.currency.trim().toUpperCase() } } }, capturedRevision);
        toastMessage = uiText('已补登寄样费');
      }
      if (isSameScope()) {
        noteReceiptRevision(res, capturedRevision);
        toast(toastMessage);
        closeDialog();
      }
    } catch (cause) {
      if (isSameScope()) {
        const errObj = cause as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
        if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
          consumedRevisionRef.current = undefined;
          dialogRevisionRef.current = computeLiveRevision();
        }
        setFailure(cause instanceof Error ? cause.message : uiText('操作失败，原内容已保留'));
      }
    } finally {
      if (scopeEpochRef.current === capturedEpoch) {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  };
  return <Card id="mist-dev-physical">
    <CardHeader title={uiText("本版实物与寄样")} />
    {samples.length ? <DataTable ariaLabel={uiText("本版实物")} rows={samples} rowKey={sample => sample.id} density="compact" columns={[
      { key: 'form', header: '形态', render: sample => uiText(sample.form) },
      { key: 'code', header: '样品编号', render: sample => <Mono>{sample.code}</Mono> },
      { key: 'balance', header: '可用 / 入库', align: 'right', render: sample => `${sample.available} / ${sample.quantity} ${uiUnit(sample.unit)}`.trim() },
      { key: 'location', header: '位置', render: sample => <span>{maskSampleLoc(sample.location) || '—'}</span> },
    ]} /> : <EmptyState compact title={uiText("本版尚无入库实物")} />}
    {!!dispatches.length && <div className="mist-section"><CardHeader title={uiText("寄样记录")} />
      <DataTable ariaLabel={uiText("寄样记录")} rows={dispatches.slice().reverse()} rowKey={row => row.id} density="compact" columns={[
        { key: 'sample', header: '实物', render: row => <>{uiText(row.form)} <Mono>{row.sampleCode}</Mono></> },
        { key: 'quantity', header: '数量', align: 'right', render: row => `${row.quantity} ${uiUnit(row.unit)}`.trim() },
        {key:'purpose',header:'用途',render:row=>row.purpose?uiText(SAMPLE_SEND_PURPOSES[row.purpose]):uiText('未注明')},
        { key: 'recipient', header: '收件方', render: row => <span>{maskDispatchRecipient(row)}</span> },
        { key: 'tracking', header: '运单号', render: row => <span>{row.trackingNo || '—'}</span> },
        { key: 'fee', header: '寄样费', render: row => row.fee ? `${row.fee.amount} ${row.fee.currency}` : <TextLink disabled={off || Boolean(dev.billing?.request)} title={dev.billing?.request ? uiText('原费用申请处理中，请先撤回或完成核对后再登记费用') : undefined} onClick={() => { if (dev.billing?.request) return; const nextFee = { row, amount: '', currency: 'CNY' }; setFee(nextFee); openDialog('fee', sampleDialogSnapshot('fee', form, dispatch, nextFee, receipt)); }}>{uiText("补登费用")}</TextLink> },
        { key: 'receipt', header: '客户签收', render: row => { const safeFeedback = row.receipt?.feedback ? maskSampleText(row.receipt.feedback) : ''; return row.receipt ? <span title={safeFeedback || undefined}>{row.receipt.date}{safeFeedback ? ` · ${safeFeedback}` : ''}</span> : <TextLink disabled={off} onClick={() => { const nextReceipt = { row, date: '', feedback: '' }; setReceipt(nextReceipt); openDialog('receipt', sampleDialogSnapshot('receipt', form, dispatch, fee, nextReceipt)); }}>{uiText("登记签收")}</TextLink>; } },
      ]} /></div>}
    <Dialog open={dialog === 'receipt'} onClose={requestClose} title={uiText("登记客户签收")} footer={<><Button variant="quiet" disabled={busy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={off || !receipt.date} onClick={() => void submit('receipt')}>{uiText("保存")}</Button></>}>
      {failure && dialog === 'receipt' && <Banner tone="bad" title={uiText("尚未保存")}>{uiText(failure)}</Banner>}
      <fieldset className="mist-form-lock" disabled={off}><FormGrid>
        <Field label={uiText("签收日期")} required><TextInput disabled={off} type="date" max={today()} value={receipt.date} onChange={event => setReceipt(previous => ({ ...previous, date: event.target.value }))} /></Field>
        <Field label={uiText("客户对样品的意见")} full><TextArea disabled={off} value={receipt.feedback} onChange={event => setReceipt(previous => ({ ...previous, feedback: event.target.value }))} /></Field>
      </FormGrid></fieldset>
    </Dialog>
    <CardFooter>
      {(dispatchBlocker || formBlocker) && <span className="mist-note">{uiText(dispatchBlocker || formBlocker)}</span>}<span className="mist-spacer" />
      {fabric && <Button size="sm" icon={PackagePlus} disabled={off || !!formBlocker} title={uiText(formBlocker || undefined)} onClick={() => { const nextForm = emptyForm(); setForm(nextForm); openDialog('form', sampleDialogSnapshot('form', nextForm, dispatch, fee, receipt)); }}>{uiText("追加形态")}</Button>}
      <Button size="sm" icon={Send} disabled={off || !!dispatchBlocker} title={uiText(dispatchBlocker || undefined)} onClick={() => { const nextDispatch = { ...emptyDispatch(), sampleId: samples.find(sample => sample.available > 0)?.id || '' }; setDispatch(nextDispatch); openDialog('dispatch', sampleDialogSnapshot('dispatch', form, nextDispatch, fee, receipt)); }}>{uiText("寄样")}</Button>
    </CardFooter>
    <Dialog open={dialog === 'form'} onClose={requestClose} title={ui`为 ${version.label} 追加实物形态`} footer={<><Button variant="quiet" disabled={busy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={off || !!formError} onClick={() => void submit('form')}>{uiText("保存形态")}</Button></>}>
      {failure && dialog === 'form' && <Banner tone="bad" title={uiText("形态尚未保存")}>{uiText(failure)}</Banner>}
      <fieldset className="mist-form-lock" disabled={off}><FormGrid>
        <Field label={uiText("实物形态")} required><Select disabled={off} value={FORMS.includes(form.form) ? form.form : ''} options={FORMS.map(value => ({ value, label: uiText(value) }))} onChange={event => { const value = event.target.value; setForm(previous => ({ ...previous, form: value, unit: value === '米样' ? '米' : '份' })); }} /></Field>
        <Field label={uiText("单位")} required><Select disabled={off} aria-label={uiText("单位")} value={form.unit} options={sampleUnitsFor('fabric', form.form).map(u => ({ value: u, label: uiUnit(u) }))} onChange={event => { const unit = event.target.value; setForm(previous => ({ ...previous, unit })); }} /></Field>
        <Field label={uiUnit(form.unit) ? ui`数量（${uiUnit(form.unit)}）` : uiText('数量')} required ><TextInput disabled={off} type="number" min={sampleUnitAllowsDecimal(form.unit) ? '0.01' : '1'} step={sampleUnitAllowsDecimal(form.unit) ? 'any' : '1'} value={form.quantity} onChange={event => setForm(previous => ({ ...previous, quantity: event.target.value }))} /></Field>
        <Field label={uiText("存放位置")}><TextInput disabled={off} value={form.location} onChange={event => setForm(previous => ({ ...previous, location: event.target.value }))} /></Field>
        <Field label={uiText("颜色")}><TextInput disabled={off} value={form.color} placeholder={version.sampleColor || dev.values.color || ''} onChange={event => setForm(previous => ({ ...previous, color: event.target.value }))} /></Field>
      </FormGrid></fieldset>
    </Dialog>
    <Dialog open={dialog === 'dispatch'} onClose={requestClose} title={ui`从 ${version.label} 寄样`} description={uiText("确认后扣减库存")} footer={<><Button variant="quiet" disabled={busy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={off || !!dispatchError} onClick={() => void submit('dispatch')}>{uiText("确认寄出")}</Button></>}>
      {qualityBlocker&&dialog==='dispatch'&&<Banner tone="warn" title={uiText(qualityBlocker)}/>}
      {failure && dialog === 'dispatch' && <Banner tone="bad" title={uiText("尚未寄出")}>{uiText(failure)}</Banner>}
      <fieldset className="mist-form-lock" disabled={off}><FormGrid>
        <Field label={uiText('寄送用途')} required><Select disabled={off} aria-label={uiText('寄送用途')} value={dispatch.purpose} options={Object.entries(SAMPLE_SEND_PURPOSES).map(([value,label])=>({value,label:uiText(label)}))} onChange={event=>setDispatch(previous=>({...previous,purpose:event.target.value as SampleSendPurpose}))}/></Field>
        <Field label={uiText("寄出实物")} required full><Select disabled={off} value={dispatch.sampleId} placeholder={uiText("选择本版实物")} options={samples.map(sample => ({ value: sample.id, label: ui`${uiText(sample.form)} · ${sample.code} · 可用 ${sample.available} ${uiUnit(sample.unit)}`.trim(), preserveLabel: true }))} onChange={event => { const value = event.target.value; setDispatch(previous => ({ ...previous, sampleId: value, sourceLocation: '__choose__' })); }} /></Field>
        {positions.length > 1 && <Field label={uiText("本次出库位置")} required><Select disabled={off} value={dispatch.sourceLocation} options={[{ value: '__choose__', label: uiText('请选择位置') }, ...positions.map(item => ({ value: item.location, label: ui`${maskSampleLoc(item.location) || uiText('位置未记录')} · 可用 ${item.available} ${uiUnit(picked!.unit)}`.trim(), preserveLabel: true }))]} onChange={event => { const value = event.target.value; setDispatch(previous => ({ ...previous, sourceLocation: value })); }} /></Field>}
        <Field label={picked && uiUnit(picked.unit) ? ui`寄出数量（${uiUnit(picked.unit)}）` : uiText('寄出数量')} required error={dispatch.quantity && quantityError ? quantityError : undefined}><TextInput disabled={off} type="number" min="0" step={picked && sampleUnitAllowsDecimal(picked.unit) ? 'any' : '1'} value={dispatch.quantity} onChange={event => setDispatch(previous => ({ ...previous, quantity: event.target.value }))} /></Field>
        <Field label={uiText("收件方")} required><TextInput disabled={off} value={dispatch.recipient} onChange={event => setDispatch(previous => ({ ...previous, recipient: event.target.value }))} placeholder={uiText("客户 / 联系人")} /></Field>
        <Field label={uiText("运单号")}><TextInput disabled={off} value={dispatch.trackingNo} onChange={event => setDispatch(previous => ({ ...previous, trackingNo: event.target.value }))} /></Field>
        <Field label={uiText("寄样费")} hint={uiText("可留空，之后补登")}><TextInput disabled={off} inputMode="decimal" value={dispatch.feeAmount} onChange={event => setDispatch(previous => ({ ...previous, feeAmount: event.target.value }))} /></Field>
        <Field label={uiText("币种")}><OptionInput ariaLabel="币种" strict disabled={off} options={CURRENCIES} value={dispatch.feeCurrency} onChange={feeCurrency => setDispatch(previous => ({ ...previous, feeCurrency }))} /></Field>
        <Field label={uiText("用途说明")} required={dispatch.purpose!=='confirmation'} full><TextInput disabled={off} value={dispatch.note} onChange={event => setDispatch(previous => ({ ...previous, note: event.target.value }))} /></Field>
      </FormGrid></fieldset>
    </Dialog>
    <Dialog open={dialog === 'fee'} onClose={requestClose} title={uiText("补登寄样费")} description={fee.row ? (uiUnit(fee.row.unit) ? ui`${uiText(fee.row.form)} ${fee.row.sampleCode} · ${fee.row.quantity} ${uiUnit(fee.row.unit)} → ${maskDispatchRecipient(fee.row)}；只补费用，不改寄出数量。` : ui`${uiText(fee.row.form)} ${fee.row.sampleCode} · ${fee.row.quantity} → ${maskDispatchRecipient(fee.row)}；只补费用，不改寄出数量。`) : undefined} footer={<><Button variant="quiet" disabled={busy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={off} onClick={() => void submit('fee')}>{uiText("保存费用")}</Button></>}>
      {failure && dialog === 'fee' && <Banner tone="bad" title={uiText("费用尚未保存")}>{uiText(failure)}</Banner>}
      <fieldset className="mist-form-lock" disabled={off}><FormGrid>
        <Field label={uiText("寄样费")} required><TextInput disabled={off} inputMode="decimal" value={fee.amount} onChange={event => setFee(previous => ({ ...previous, amount: event.target.value }))} /></Field>
        <Field label={uiText("币种")} required><OptionInput ariaLabel="币种" strict disabled={off} options={CURRENCIES} value={fee.currency} onChange={currency => setFee(previous => ({ ...previous, currency }))} /></Field>
      </FormGrid></fieldset>
    </Dialog>
    {unsaved.dialog}
  </Card>;
}
