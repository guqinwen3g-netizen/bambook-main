import { uiText, ui } from '../../../../../services/interfaceLanguage';
/** Production NOK handling chosen by the order owner: rework, customer-approved concession or factory chargeback. */
import React from 'react';
import { Download } from 'lucide-react';
import { Banner, Button, ChoiceCards, Dialog, Field, FormGrid, Pill, TextArea, TextInput, TextLink, UploadZone, useToast, type Tone } from '../../../../../components/mist';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { FulfillmentQcTask } from '../../../../../server/src/shared/mistFulfillment';
import { QC_DISPOSITION_LABEL, currentQcDisposition, qcDispositions, type QcDisposition, type QcDispositionKind } from '../../../../../server/src/shared/mistQcDisposition';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { useMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import { FileName } from '../../runtime/files';
import { RecordFiles, today } from './fulfillmentKit';
import { DetailBlock, shortWhen } from './pageKit';
import { isOrderWritableInScope } from './PricingPage';
import { useUnsavedGuard } from './useUnsavedGuard';
import { InlineReviewBar } from '../InlineReviewBar';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';

const STATUS: Record<QcDisposition['status'], { label: string; tone: Tone }> = { open: { label: '已登记', tone: 'neutral' }, pending: { label: '待审批', tone: 'warn' }, approved: { label: '已批准', tone: 'ok' }, rejected: { label: '已退回', tone: 'bad' } };
const statusMeta = (status: string) => STATUS[status as QcDisposition['status']] ?? { label: status || '未知状态', tone: 'neutral' as const };
const detail = (
  d: QcDisposition,
  canReadSuppliers = true,
  canReadCustomers = true,
  canSeeChargeback = true,
  maskText: (raw?: string) => string = raw => raw || '',
) =>
  d.kind === 'rework'
    ? `${canReadSuppliers ? d.factory : uiText('已隐藏')} · ${d.due} 前完成`
    : d.kind === 'concession'
      ? `${canReadCustomers ? maskText(d.scope) : uiText('已隐藏')} · ${canReadCustomers ? maskText(d.customerEvidence) : uiText('已隐藏')}`
      : !canSeeChargeback || d.amountMasked
        ? `${d.purchaseCode} · ${uiText('已隐藏')}`
        : `${d.purchaseCode} · ${d.amount} ${d.currency}`;
type DispositionForm = { kind: QcDispositionKind; note: string; factory: string; due: string; scope: string; customerEvidence: string; amount: string; fileIds: string[] };

const validRevision = (revision: unknown): number | undefined => typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export function QcDispositionPanel({ task, state, canDispose, locked }: { task: FulfillmentQcTask; state: MistState; canDispose: boolean; locked: boolean }) {
  const { run, uploadFile, downloadFile, workspace, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), toast = useToast();
  const session = useOptionalMistSession();
  const rows = qcDispositions(task), current = currentQcDisposition(task);
  const latest = state.fulfillment.qcReports.find(report => report.id === task.reportIds.at(-1));
  const orderSource = task.source.kind === 'orderLine' ? task.source : undefined;
  const production = orderSource ? state.productions.find(job => job.id === orderSource.productionId) : undefined;
  const contract = orderSource
    ? state.fulfillment.purchases.find(p => p.id === production?.sourcePurchaseId && p.orderId === orderSource.orderId && p.lineId === orderSource.lineId)
    : undefined;
  const open = (task.kind === 'production' || task.kind === 'patrol') && latest?.result === 'reject'
    && (task.state === 'blocked' || task.state === 'reported' && current?.kind === 'concession' && current.status === 'approved');
  const chosen = current && current.status !== 'rejected' && current.kind !== 'chargeback';
  const canBranchAction = !chosen && !production?.closed;
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const hiddenCounterparties = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskText = React.useCallback(
    (raw?: string) => (raw && hiddenCounterparties.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterparties) : (raw || '')),
    [hiddenCounterparties],
  );
  const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);
  const contractGroupMembers = contract
    ? (contract.groupId
        ? state.fulfillment.purchases.filter(p => p.groupId === contract.groupId && p.state !== 'cancelled')
        : [contract])
    : [];
  const contractGroupWritable = Boolean(
    contract && (
      !isRowScoped || (
        contractGroupMembers.length > 0 &&
        contractGroupMembers.every(m => isOrderWritableInScope(state.orders.find(o => o.id === m.orderId), state, workspace?.access, session?.user?.id ?? ''))
      )
    ),
  );
  const contractFinalSettled = Boolean(contract && (state.payables?.settlements || []).some(s => s.purchaseId === contract.id && s.state === 'confirmed' && s.final));
  const canSeeChargeback = !session || session.hasPermission('procurement:write') || session.hasPermission('reports:admin');
  const canChargeback = Boolean(
    canSeeChargeback
    && contract && contract.state === 'approved' && !contractFinalSettled && contractGroupWritable,
  );
  const canDisposeRef = React.useRef(canDispose);
  canDisposeRef.current = canDispose;
  const openRef = React.useRef(open);
  openRef.current = open;
  const canBranchActionRef = React.useRef(canBranchAction);
  canBranchActionRef.current = canBranchAction;
  const canChargebackRef = React.useRef(canChargeback);
  canChargebackRef.current = canChargeback;
  const canReadSuppliersRef = React.useRef(canReadSuppliers);
  canReadSuppliersRef.current = canReadSuppliers;
  const prevCanReadSuppliersRef = React.useRef(canReadSuppliers);
  const kinds: QcDispositionKind[] = [
    ...(canBranchAction ? (['rework', 'concession'] as const) : []),
    ...(canChargeback ? (['chargeback'] as const) : []),
  ];
  const [form, setForm] = React.useState<DispositionForm | null>(null);
  const [initialForm, setInitialForm] = React.useState('');
  const [error, setError] = React.useState(''), [busy, setBusy] = React.useState(false);
  const mountedRef = React.useRef(true);
  const actionScope = `${session?.sessionKey ?? ''}\0${session?.user?.id ?? ''}\0${workspace?.id ?? ''}\0${task.id}`;
  const activeScopeRef = React.useRef(actionScope);
  const scopeEpochRef = React.useRef(0);
  const busyRef = React.useRef<symbol | null>(null);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
      busyRef.current = null;
    };
  }, []);
  const openRevisionRef = React.useRef<number | undefined>(undefined);
  const selfUploadStepsRef = React.useRef(0);
  const workspaceRevision = validRevision(workspace?.revision);
  const liveRevisionRef = React.useRef<number | undefined>(workspaceRevision);
  React.useLayoutEffect(() => {
    liveRevisionRef.current = workspaceRevision;
  }, [workspaceRevision]);
  const readLiveRevision = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(liveRevisionRef.current);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const panelMounted = rows.length > 0 || open || !!form;
  const dirty = panelMounted && !!form && canDispose && !locked && !pending && !pendingCreate && stableJson(form) !== initialForm;
  const unsaved = useUnsavedGuard({ dirty });
  React.useLayoutEffect(() => {
    if (activeScopeRef.current === actionScope) return;
    activeScopeRef.current = actionScope;
    scopeEpochRef.current += 1;
    busyRef.current = null;
    openRevisionRef.current = undefined;
    selfUploadStepsRef.current = 0;
    setForm(null);
    setInitialForm('');
    setError('');
    setBusy(false);
    unsaved.release();
  }, [actionScope]);
  React.useEffect(() => {
    if ((!canDispose || !open) && form && !busy && !busyRef.current) {
      unsaved.release();
      openRevisionRef.current = undefined;
      selfUploadStepsRef.current = 0;
      setForm(null);
      setInitialForm('');
      setError('');
    }
  }, [canDispose, open, form, busy]);
  React.useEffect(() => {
    if (!form || busy || busyRef.current) return;
    if (!kinds.includes(form.kind)) {
      const nextKind = kinds[0];
      if (nextKind) {
        setForm(prev => (prev && !kinds.includes(prev.kind) ? { ...prev, kind: nextKind, amount: '', factory: nextKind === 'rework' && canReadSuppliers ? task.factory : '' } : prev));
        setError('');
      } else {
        unsaved.release();
        openRevisionRef.current = undefined;
        selfUploadStepsRef.current = 0;
        setForm(null);
        setInitialForm('');
        setError('');
      }
    }
  }, [canChargeback, canBranchAction, canReadSuppliers, form, busy, kinds, task.factory]);
  React.useEffect(() => {
    const hadSup = prevCanReadSuppliersRef.current;
    prevCanReadSuppliersRef.current = canReadSuppliers;
    if (hadSup && !canReadSuppliers && form && form.kind === 'rework' && form.factory === task.factory && !busy && !busyRef.current) {
      setForm(prev => (prev && prev.kind === 'rework' && prev.factory === task.factory ? { ...prev, factory: '' } : prev));
    }
  }, [canReadSuppliers, form, task.factory, busy]);
  if (!rows.length && !open && !form) return null;
  if (!rows.length && open && !canDispose && !form) {
    return <DetailBlock title={uiText('不合格处置')}><span className="mist-note">{uiText('待订单负责人处置')}</span></DetailBlock>;
  }
  const closeModal = () => {
    if (busy || busyRef.current) return;
    unsaved.guard(() => {
      openRevisionRef.current = undefined;
      selfUploadStepsRef.current = 0;
      setForm(null);
      setInitialForm('');
      setError('');
    });
  };
  const start = () => {
    if (locked || busy || busyRef.current || !kinds.length) return;
    const next: DispositionForm = { kind: kinds[0], note: '', factory: canReadSuppliers ? task.factory : '', due: today(), scope: '', customerEvidence: '', amount: '', fileIds: [] };
    openRevisionRef.current = readLiveRevision();
    selfUploadStepsRef.current = 0;
    unsaved.restore();
    setError('');
    setInitialForm(stableJson(next));
    setForm(next);
  };
  const save = async () => {
    if (!canDispose || !canDisposeRef.current || !open || !openRef.current || !form || locked || busy || busyRef.current) return;
    if ((form.kind === 'rework' || form.kind === 'concession') && !canBranchActionRef.current) return setError(uiText('当前不可登记返工或让步接收处置'));
    if (form.kind === 'chargeback' && !canChargebackRef.current) return setError(uiText('当前账号没有工厂扣款权限'));
    if (!form.note.trim()) return setError(uiText('请填写处置说明'));
    if (form.kind === 'rework') {
      if (canReadSuppliersRef.current && !form.factory.trim()) return setError(uiText('请填写返工工厂'));
      if (!isCalendarDay(form.due.trim())) return setError(uiText('请填写有效的返工完成日'));
    }
    if (form.kind === 'concession' && (!form.scope.trim() || !form.customerEvidence.trim() || !form.fileIds.length)) return setError(uiText('让步接收须写明范围、客户书面同意依据并附文件'));
    const rawChargeback = form.amount.trim();
    const chargebackAmt = Number(rawChargeback);
    if (form.kind === 'chargeback' && (!/^\d+(?:\.\d{1,2})?$/.test(rawChargeback) || !Number.isFinite(chargebackAmt) || !(chargebackAmt > 0) || chargebackAmt > 1e9)) {
      return setError(uiText('请填写大于零且最多两位小数的有效扣款金额'));
    }
    const token = Symbol('qc-disposition-save');
    const capturedScope = actionScope;
    const capturedEpoch = scopeEpochRef.current;
    const boundTaskId = task.id;
    const baseRevision = validRevision(openRevisionRef.current);
    const currentLive = readLiveRevision();
    const expectedRevision = baseRevision !== undefined && selfUploadStepsRef.current > 0 && currentLive === baseRevision + selfUploadStepsRef.current
      ? currentLive
      : baseRevision;
    const isCurrent = () => mountedRef.current && activeScopeRef.current === capturedScope && scopeEpochRef.current === capturedEpoch;
    busyRef.current = token;
    setBusy(true); setError('');
    unsaved.release();
    try {
      const command = { type: 'fulfillment.qc.dispose' as const, payload: { id: boundTaskId, kind: form.kind, note: form.note.trim(), fileIds: form.fileIds,
        ...(form.kind === 'rework' ? { factory: form.factory.trim(), due: form.due.trim() } : form.kind === 'concession' ? { scope: form.scope.trim(), customerEvidence: form.customerEvidence.trim() } : { amount: chargebackAmt }) } };
      await (expectedRevision !== undefined ? run(command, { expectedRevision }) : run(command));
      if (isCurrent()) {
        toast(form.kind === 'concession' ? uiText('让步接收已提交审批') : ui`已登记${uiText(QC_DISPOSITION_LABEL[form.kind])}`);
        openRevisionRef.current = undefined;
        selfUploadStepsRef.current = 0;
        setForm(null);
        setInitialForm('');
      }
    } catch (cause) {
      if (isCurrent()) {
        const errObj = cause as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
        if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
          selfUploadStepsRef.current = 0;
          const refreshed = readLiveRevision();
          if (refreshed !== undefined) openRevisionRef.current = refreshed;
        }
        unsaved.restore();
        setError(cause instanceof Error && cause.message.trim() ? cause.message.trim() : uiText('处置尚未保存'));
      }
    } finally {
      if (busyRef.current === token && scopeEpochRef.current === capturedEpoch) busyRef.current = null;
      if (isCurrent()) setBusy(false);
    }
  };
  const upload = async (files: File[]) => {
    if (!form || locked || busy || busyRef.current || !files.length) return;
    const token = Symbol('qc-disposition-upload');
    const capturedScope = actionScope;
    const capturedEpoch = scopeEpochRef.current;
    const isCurrent = () => mountedRef.current && activeScopeRef.current === capturedScope && scopeEpochRef.current === capturedEpoch;
    busyRef.current = token;
    setBusy(true); setError('');
    try {
      for (const file of files) {
        const added = await uploadFile(file);
        if (!isCurrent()) return;
        selfUploadStepsRef.current += 1;
        setForm(previous => previous && { ...previous, fileIds: [...previous.fileIds, added.id] });
      }
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof Error && cause.message.trim() ? cause.message.trim() : uiText('附件上传失败'));
    } finally {
      if (busyRef.current === token && scopeEpochRef.current === capturedEpoch) busyRef.current = null;
      if (isCurrent()) setBusy(false);
    }
  };
  const disabled = busy || locked;
  return <DetailBlock title={uiText('不合格处置')}>
    {rows.slice().reverse().map(d => <div key={d.id} className="mist-col" data-qc-disposition={d.kind} style={{ gap: 4 }}>
      <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}><b style={{ fontWeight: 500 }}>{uiText(QC_DISPOSITION_LABEL[d.kind])}</b><Pill tone={statusMeta(d.status).tone}>{uiText(statusMeta(d.status).label)}</Pill><span className="mist-note">{d.requester} · {shortWhen(d.at)}</span></div>
      <span className="mist-note">{detail(d, canReadSuppliers, canReadCustomers, canSeeChargeback, maskText)}</span><p className="mist-sub">{maskText(d.note)}</p>
      {d.kind === 'rework' && d.status === 'open' && task.state === 'blocked' && <span className="mist-note">{uiText('已登记返工，待复验报告')}</span>}
      {d === current && d.kind === 'concession' && d.status === 'pending' && <>
        <span className="mist-note">{uiText('让步接收待审批')}</span>
        <InlineReviewBar entityId={d.id} kinds={['qcConcession']} compact />
      </>}
      {d.decision && <span className="mist-note">{d.decision.actor} · {maskText(d.decision.note)}</span>}
      {d.fileIds.length > 0 && <RecordFiles ids={d.fileIds} />}
    </div>)}
    {open && canDispose && kinds.length > 0 && <div className="mist-row"><Button disabled={disabled} onClick={start}>{uiText(kinds.length === 1 && kinds[0] === 'chargeback' ? '登记工厂扣款' : '选择处置方式')}</Button></div>}
    <Dialog open={!!form} onClose={closeModal} title={uiText('不合格处置')} width={640} footer={<><Button variant="quiet" disabled={busy} onClick={closeModal}>{uiText('取消')}</Button><Button variant="primary" loading={busy} disabled={disabled} onClick={() => void save()}>{uiText(form?.kind === 'concession' ? '提交审批' : '保存')}</Button></>}>
      {form && <div className="mist-col">
        {error && <Banner tone="bad" title={uiText('处置尚未保存')}><span>{error}</span></Banner>}
        <ChoiceCards ariaLabel={uiText('处置方式')} disabled={disabled} cols={kinds.length} value={form.kind} onChange={kind => { if (!busy && !busyRef.current) setForm({ ...form, kind }); }} options={kinds.map(kind => ({ value: kind, title: QC_DISPOSITION_LABEL[kind], description: kind === 'rework' ? '工厂返修后复验' : kind === 'concession' ? '客户书面同意，经审批放行' : contract ? `${contract.code} 结算时扣除` : '工厂合同结算时扣除' }))} />
        <FormGrid>
          {form.kind === 'rework' && <><Field label={uiText('返工工厂')} required={canReadSuppliers}><TextInput aria-label={uiText('返工工厂')} disabled={disabled || !canReadSuppliers} placeholder={!canReadSuppliers ? uiText('自动沿用原生产工厂') : undefined} value={canReadSuppliers ? form.factory : ''} onChange={e => setForm({ ...form, factory: e.target.value })} /></Field>
            <Field label={uiText('返工完成日')} required><TextInput aria-label={uiText('返工完成日')} type="date" disabled={disabled} value={form.due} onChange={e => setForm({ ...form, due: e.target.value })} /></Field></>}
          {form.kind === 'concession' && <><Field label={uiText('让步范围')} required full><TextInput aria-label={uiText('让步范围')} disabled={disabled} value={form.scope} onChange={e => setForm({ ...form, scope: e.target.value })} /></Field>
            <Field label={uiText('客户书面同意依据')} required full><TextInput aria-label={uiText('客户书面同意依据')} disabled={disabled} value={form.customerEvidence} onChange={e => setForm({ ...form, customerEvidence: e.target.value })} /></Field></>}
          {form.kind === 'chargeback' && <Field label={ui`扣款金额（${contract?.currency || ''}）`} required><TextInput aria-label={uiText('扣款金额')} type="number" min={0.01} step="0.01" disabled={disabled} value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} /></Field>}
          <Field label={uiText('处置说明')} required full><TextArea aria-label={uiText('处置说明')} disabled={disabled} value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} /></Field>
        </FormGrid>
        <UploadZone title={uiText(form.kind === 'concession' ? '客户同意邮件或文件' : '附件')} disabled={disabled} onFiles={files => void upload(files)} />
        {form.fileIds.length > 0 && <div className="mist-col" style={{ gap: 6 }}>
          {form.fileIds.map((id, i) => {
            const f = state.files.find(file => file.id === id);
            return <div className="mist-row" key={`${id}:${i}`}>
              {f ? <FileName file={f} files={form.fileIds.map(x => state.files.find(y => y.id === x))} formatName={maskText} /> : <span>{uiText('附件已不可见')}</span>}
              {f && <TextLink icon={Download} onClick={() => { const capturedScope = actionScope; const capturedEpoch = scopeEpochRef.current; void downloadFile({ ...f, name: maskText(f.name) }).catch(e => { if (mountedRef.current && activeScopeRef.current === capturedScope && scopeEpochRef.current === capturedEpoch) setError(e instanceof Error && e.message.trim() ? e.message.trim() : uiText('附件下载失败')); }); }}>{uiText('下载')}</TextLink>}
              <TextLink aria-label={ui`移除 ${maskText(f?.name) || id}`} disabled={disabled} onClick={() => setForm(previous => previous && { ...previous, fileIds: previous.fileIds.filter((_, idx) => idx !== i) })}>{uiText('移除')}</TextLink>
            </div>;
          })}
        </div>}
      </div>}
    </Dialog>
    {unsaved.dialog}
  </DetailBlock>;
}
