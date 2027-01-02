import React from 'react';
import { uiText, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { Banner, Button, Card, CardHeader, Checkbox, Dialog, Field, FormGrid, Mono, Pill, Select, TextArea, TextInput, TextLink } from '../../../../components/mist';
import { developmentCharged, developmentInitiator } from '../../../../server/src/shared/mistDevelopmentDomain';
import { developmentBillingInvoices, developmentBillingStage, developmentFeeSummary, developmentSamplesOf, makingFeeBlocker, unbilledDevelopmentCharges } from '../../../../server/src/shared/mistDevelopmentBilling';
import type { MistCommand, MistDev, MistState } from '../../../../server/src/shared/mistWorkspace';
import { isActiveMistInvoice } from '../../../../server/src/shared/mistWorkspacePure';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';
import { useNav } from '../nav';
import { useOptionalMistSession } from '../runtime/auth';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { DraftFiles, today } from './modules/fulfillmentKit';
import { RecordDisclosure } from './modules/pageKit';
import { OptionInput } from './OptionInput';
import { CURRENCIES } from '../runtime/tradeOptions';
import { usePageFailure } from '../runtime/errorPresentation';
import * as workspaceRuntime from '../runtime/workspace';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { isDevWritableInScope } from './DevListPage';
import { View } from '../../../../types';

const resolveOptionalWorkspaceHook = (): (() => workspaceRuntime.MistWorkspaceContext | undefined) => {
  try {
    if (Object.prototype.hasOwnProperty.call(workspaceRuntime, 'useOptionalMistWorkspace')) {
      const fn = (workspaceRuntime as Record<string, unknown>).useOptionalMistWorkspace;
      if (typeof fn === 'function') return fn as () => workspaceRuntime.MistWorkspaceContext | undefined;
    }
    if (Object.prototype.hasOwnProperty.call(workspaceRuntime, 'useMistWorkspace')) {
      const fn = (workspaceRuntime as Record<string, unknown>).useMistWorkspace;
      if (typeof fn === 'function') return fn as () => workspaceRuntime.MistWorkspaceContext | undefined;
    }
  } catch {
    // Legacy test mocks may omit optional exports behind strict namespace proxies.
  }
  return () => undefined;
};
const useBillingWorkspaceHook = resolveOptionalWorkspaceHook();
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

type Props = { state: MistState; dev: MistDev; disabled?: boolean; pending?: boolean; run: (command: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown> };
type Action = 'making' | 'expense' | 'charge' | 'invoice' | 'withdraw' | 'void';
type BillingForm = { sampleId: string; version: string; amount: string; currency: string; description: string; evidence: string; date: string; number: string };
const billingDraftSnapshot = (action: Action, form: BillingForm, fileIds: string[]) => stableJson({ action, form, fileIds });
const money = (amount: number, currency: string) => Number.isFinite(amount) ? `${amount.toFixed(2)} ${currency}` : '—';
const billingRowStyle: React.CSSProperties = { flexWrap: 'wrap', rowGap: 6, columnGap: 10, alignItems: 'center' };
const billingDescStyle: React.CSSProperties = { flex: '1 1 180px', minWidth: 0, overflowWrap: 'anywhere' };
const billingMetaStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flexShrink: 0, marginLeft: 'auto', flexWrap: 'wrap', maxWidth: '100%' };
const billingAmountStyle: React.CSSProperties = { whiteSpace: 'nowrap', flexShrink: 0 };
const billingPillWrapStyle: React.CSSProperties = { display: 'inline-flex', flexShrink: 0, maxWidth: '100%' };
export function DevBillingCard({ state, dev, disabled, pending, run }: Props) {
  useInterfaceLanguage();
  const ws = useBillingWorkspaceHook();
  const incomingAccess = ws?.workspace?.developmentIncomingAccess;
  const { go } = useNav(), session = useOptionalMistSession();
  const workspaceScopeKey = JSON.stringify([session?.sessionKey ?? '', session?.user?.id ?? '', ws?.workspace?.id ?? '']);
  const scopeKey = JSON.stringify([workspaceScopeKey, dev.id]);
  const workspaceRevision = validRevision(ws?.workspace?.revision);
  const [action, setAction] = React.useState<Action | null>(null), [selected, setSelected] = React.useState<string[]>([]);
  const [form, setForm] = React.useState({ sampleId: '', version: '*', amount: '', currency: 'USD', description: '', evidence: '', date: today(), number: '' });
  const [voidId, setVoidId] = React.useState('');
  const [fileIds, setFileIds] = React.useState<string[]>([]), [uploading, setUploading] = React.useState(false), [busy, setBusy] = React.useState(false), [failure, setFailure] = React.useState('');
  const [initialSnapshot, setInitialSnapshot] = React.useState<string | null>(null);
  const devWritable = isDevWritableInScope(dev, state, ws?.workspace?.access, session?.user?.id || '');
  const canWrite = !!session?.hasPermission('products:write') && devWritable;
  const canOpenInvoices = !session?.canAccessView || session.canAccessView(View.Invoices);
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenCounterparties = React.useMemo(
    () => collectHiddenTextTokens(ws?.state ?? state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(ws?.state ?? state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [ws?.state, state, canReadCustomers, canReadSuppliers],
  );
  const maskBillingText = React.useCallback(
    (raw?: string) => (raw && hiddenCounterparties.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterparties) : (raw || '')),
    [hiddenCounterparties],
  );
  const liveStateRef = React.useRef(ws?.state ?? state);
  React.useLayoutEffect(() => { liveStateRef.current = ws?.state ?? state; }, [ws?.state, state]);
  const liveCanReadCustomersRef = React.useRef(canReadCustomers);
  liveCanReadCustomersRef.current = canReadCustomers;
  const invoiceCustomerBlocker = (liveState: MistState | null | undefined, hideName: boolean, forCharge = false): string => {
    if (!dev.customerId || !liveState) return '';
    if ((liveState.market?.relations || []).some(rel => rel.customerId === dev.customerId && rel.status === 'archived')) {
      return forCharge ? '客户档案已停用，不能登记客户收费' : '客户档案已停用，不能开具开发发票';
    }
    return relationHoldReason(liveState, { customerId: dev.customerId }, hideName);
  };
  const hasPending = !!pending || !!ws?.pending || !!ws?.pendingCreate;
  const dirty = canWrite && !hasPending && !!action && (uploading || (initialSnapshot !== null && billingDraftSnapshot(action, form, fileIds) !== initialSnapshot));
  const unsaved = useUnsavedGuard({ dirty });
  const dirtyRef = React.useRef(dirty);
  const unsavedReleaseRef = React.useRef(unsaved.release);
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  // Dialog failures stay in the dialog; a failure with no dialog open goes to the shell card.
  usePageFailure('未能保存', action ? '' : failure);
  const lock = React.useRef<object | null>(null), live = React.useRef(false);
  const workspaceRevisionRef = React.useRef<number | undefined>(workspaceRevision);
  const activeWorkspaceScopeRef = React.useRef(workspaceScopeKey);
  const activeScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const dialogRevisionRef = React.useRef<number | undefined>(undefined);
  const dialogGenRef = React.useRef(0);
  const fileIdsRef = React.useRef<string[]>([]);
  const seenFileIdsRef = React.useRef<Set<string>>(new Set());
  const pendingSelfUploadRef = React.useRef<{ expectedBefore: number; addedCount: number; epoch: number; dialogGen: number } | null>(null);
  const computeLiveRevision = () => {
    const fromGetter = validRevision(ws?.getLiveRevision?.());
    const fromWorkspace = workspaceRevisionRef.current !== undefined && fromGetter !== undefined
      ? Math.max(workspaceRevisionRef.current, fromGetter)
      : (fromGetter ?? workspaceRevisionRef.current);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined ? Math.max(fromWorkspace, fromReceipt) : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const noteReceiptRevision = (receipt: unknown, usedRevision: number | undefined) => {
    if (usedRevision === undefined && workspaceRevisionRef.current === undefined) return;
    const nextRev = validRevision((receipt as { revision?: unknown } | null)?.revision);
    if (nextRev !== undefined) {
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined ? nextRev : Math.max(lastReceiptRevisionRef.current, nextRev);
      if (consumedRevisionRef.current !== undefined && nextRev > consumedRevisionRef.current) consumedRevisionRef.current = undefined;
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined ? usedRevision : Math.max(consumedRevisionRef.current, usedRevision);
    }
  };
  React.useEffect(() => { live.current = true; return () => { live.current = false; lock.current = null; }; }, []);
  React.useLayoutEffect(() => {
    live.current = true;
    unsavedReleaseRef.current = unsaved.release;
    unsavedRestoreRef.current = unsaved.restore;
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
      if (dirty) unsavedReleaseRef.current();
      dirtyRef.current = false;
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      dialogGenRef.current += 1;
      dialogRevisionRef.current = undefined;
      fileIdsRef.current = [];
      seenFileIdsRef.current = new Set();
      pendingSelfUploadRef.current = null;
      lock.current = null;
      setInitialSnapshot(null);
      setBusy(false);
      setAction(null);
      setSelected([]);
      setFileIds([]);
      setFailure('');
      return;
    }
    dirtyRef.current = dirty;
    fileIdsRef.current = fileIds;
    const pendingUpload = pendingSelfUploadRef.current;
    if (
      pendingUpload
      && pendingUpload.epoch === scopeEpochRef.current
      && pendingUpload.dialogGen === dialogGenRef.current
      && workspaceRevision !== undefined
    ) {
      if (workspaceRevision === pendingUpload.expectedBefore + pendingUpload.addedCount) {
        // 本弹窗自己发起的附件上传推进了精确的 +addedCount 版本：仅此时原子推进打开版本，防止开票自我 409 死锁。
        dialogRevisionRef.current = workspaceRevision;
        pendingSelfUploadRef.current = null;
      } else if (workspaceRevision > pendingUpload.expectedBefore + pendingUpload.addedCount) {
        // 期间存在他人并发推进：禁止静默覆盖 dialogRevisionRef，交由服务端 NON_REBASABLE 409 拦截。
        pendingSelfUploadRef.current = null;
      }
    }
  }, [workspaceScopeKey, scopeKey, workspaceRevision, fileIds, dirty, unsaved.release, unsaved.restore]);
  const inFlight = !!disabled || busy || uploading;
  const blocked = inFlight || hasPending;
  React.useEffect(() => {
    if (!canWrite && action && !busy && !uploading && !lock.current) {
      if (dirtyRef.current) { unsavedReleaseRef.current(); dirtyRef.current = false; }
      dialogGenRef.current += 1;
      dialogRevisionRef.current = undefined;
      fileIdsRef.current = [];
      seenFileIdsRef.current = new Set();
      pendingSelfUploadRef.current = null;
      setInitialSnapshot(null);
      setAction(null);
      setFailure('');
    }
  }, [canWrite, action, busy, uploading]);
  const charged = developmentCharged(dev.values) && developmentInitiator(dev.values) !== 'internal';
  let summary: ReturnType<typeof developmentFeeSummary> = { lines: [], totals: [], missing: [] };
  let summaryDataError = false;
  try {
    summary = developmentFeeSummary(state, dev);
  } catch {
    summaryDataError = true;
  }
  const invoices = developmentBillingInvoices(state, dev), stage = developmentBillingStage(state, dev);
  const available = unbilledDevelopmentCharges(state, dev), chosen = available.filter(row => selected.includes(row.id));
  const samples = developmentSamplesOf(state, dev), unrecorded = samples.filter(row => !makingFeeBlocker(state, dev, row.id));
  const update = (key: keyof typeof form, value: string) => setForm(previous => ({ ...previous, [key]: value }));
  const closeDialogNow = () => {
    if (dirtyRef.current) unsavedReleaseRef.current();
    dialogGenRef.current += 1;
    dialogRevisionRef.current = undefined;
    fileIdsRef.current = [];
    seenFileIdsRef.current = new Set();
    pendingSelfUploadRef.current = null;
    setInitialSnapshot(null);
    setAction(null);
    setFailure('');
  };
  const requestClose = () => {
    if (inFlight) return;
    unsaved.guard(closeDialogNow);
  };
  const open = (kind: Action, sampleId = unrecorded[0]?.id || '') => {
    unsavedRestoreRef.current();
    dialogGenRef.current += 1;
    dialogRevisionRef.current = computeLiveRevision();
    fileIdsRef.current = [];
    seenFileIdsRef.current = new Set();
    pendingSelfUploadRef.current = null;
    const year = today().slice(0, 4), prefix = `DI-${year}-`;
    const next = state.invoices.filter(row => row.code.startsWith(prefix)).reduce((n, row) => {
      const parsed = Number(row.code.slice(prefix.length));
      return Number.isSafeInteger(parsed) && parsed > n ? parsed : n;
    }, 0) + 1;
    const nextForm: BillingForm = { sampleId, version: '*', amount: '', currency: kind === 'charge' ? 'USD' : 'CNY', description: '', evidence: '', date: today(), number: prefix + String(next).padStart(4, '0') };
    setInitialSnapshot(billingDraftSnapshot(kind, nextForm, []));
    setForm(nextForm); setFileIds([]); setFailure(''); setAction(kind);
  };
  const handleInvoiceFilesChange = (nextIds: string[]) => {
    const addedCount = nextIds.filter(id => !seenFileIdsRef.current.has(id)).length;
    for (const id of nextIds) seenFileIdsRef.current.add(id);
    fileIdsRef.current = nextIds;
    if (addedCount > 0 && action === 'invoice' && dialogRevisionRef.current !== undefined) {
      const existing = pendingSelfUploadRef.current;
      if (existing && existing.epoch === scopeEpochRef.current && existing.dialogGen === dialogGenRef.current) {
        existing.addedCount += addedCount;
      } else {
        pendingSelfUploadRef.current = {
          expectedBefore: dialogRevisionRef.current,
          addedCount,
          epoch: scopeEpochRef.current,
          dialogGen: dialogGenRef.current,
        };
      }
    }
    setFileIds(nextIds);
  };
  const amountValid = /^\d{1,12}(\.\d{1,2})?$/.test(form.amount) && Number(form.amount) > 0 && /^[A-Za-z]{3}$/.test(form.currency);
  const mixed = new Set(chosen.map(row => row.currency)).size > 1;
  const valid = action === 'invoice' ? chosen.length > 0 && !mixed && !!form.date && !!form.number.trim() && fileIds.length > 0
    : action === 'withdraw' || action === 'void' ? !!form.evidence.trim()
    : amountValid && (action === 'making' ? !!form.sampleId : !!form.description.trim() && (action !== 'expense' || !!form.date) && (action !== 'charge' || !!form.evidence.trim()));
  const submit = async () => {
    if (blocked || !canWrite || !valid || lock.current || (action === 'invoice' && summaryDataError)) return;
    const currentDay = today();
    const liveDev = liveStateRef.current?.devs?.find(d => d.id === dev.id);
    if (action !== 'void' && action !== 'withdraw') {
      if (liveDev?.closure?.kind === 'cancelled') { setFailure('开发案已取消，不能继续登记费用或开票'); return; }
    }
    if (action === 'charge' && developmentInitiator(dev.values) !== 'internal') {
      const chargeCustBlocker = invoiceCustomerBlocker(liveStateRef.current, !liveCanReadCustomersRef.current, true);
      if (chargeCustBlocker) { setFailure(chargeCustBlocker); return; }
    }
    const trimmedDate = form.date.trim();
    if (action === 'invoice') {
      if (liveDev?.billing?.request?.state === 'pending') { setFailure('原申请尚未撤回，请先撤回原申请后再开票'); return; }
      const custBlocker = invoiceCustomerBlocker(liveStateRef.current, !liveCanReadCustomersRef.current);
      if (custBlocker) { setFailure(custBlocker); return; }
      if (!isCalendarDay(trimmedDate)) { setFailure('发票到期日格式无效'); return; }
      if (trimmedDate < currentDay) { setFailure('发票到期日不能早于今天'); return; }
      const numberKey = form.number.trim().toUpperCase();
      if ((liveStateRef.current?.invoices || []).some(inv => !inv.voidedAt && inv.code.trim().toUpperCase() === numberKey)) {
        setFailure('发票编号已被有效发票使用，请更换编号');
        return;
      }
    } else if (action === 'expense') {
      if (!isCalendarDay(trimmedDate)) { setFailure('费用发生日期格式无效'); return; }
      if (trimmedDate > currentDay) { setFailure('费用发生日期不能晚于今天'); return; }
    }
    let command: MistCommand;
    if (action === 'making') command = { type: 'development.fee.recordMaking', payload: { devId: dev.id, sampleId: form.sampleId, amount: Number(form.amount), currency: form.currency.toUpperCase() } };
    else if (action === 'expense') command = { type: 'development.expense.add', payload: { devId: dev.id, amount: Number(form.amount), currency: form.currency.toUpperCase(), description: form.description, date: trimmedDate, ...(form.version !== '*' ? { versionId: form.version } : {}) } };
    else if (action === 'charge') command = { type: 'development.charge.add', payload: { devId: dev.id, versionIds: form.version === '*' ? [...dev.versionIds] : [form.version], description: form.description, amount: Number(form.amount), currency: form.currency.toUpperCase(), evidence: form.evidence } };
    else if (action === 'invoice') command = { type: 'development.billing.issue', payload: { devId: dev.id, chargeIds: chosen.map(row => row.id), number: form.number.trim(), due: trimmedDate, fileIds } };
    else if (action === 'void') command = { type: 'development.charge.void', payload: { devId: dev.id, chargeId: voidId, reason: form.evidence } };
    else command = { type: 'development.billing.withdraw', payload: { devId: dev.id, reason: form.evidence } };
    const token = {};
    const boundEpoch = scopeEpochRef.current;
    const boundWsScope = activeWorkspaceScopeRef.current;
    const pendingUpload = pendingSelfUploadRef.current;
    const currentLive = computeLiveRevision();
    if (
      pendingUpload
      && pendingUpload.epoch === boundEpoch
      && pendingUpload.dialogGen === dialogGenRef.current
      && currentLive !== undefined
      && currentLive === pendingUpload.expectedBefore + pendingUpload.addedCount
    ) {
      dialogRevisionRef.current = currentLive;
      pendingSelfUploadRef.current = null;
    }
    const expectedRevision = validRevision(dialogRevisionRef.current);
    const submittedAction = action;
    lock.current = token; setBusy(true); setFailure('');
    try {
      const receipt = await (expectedRevision !== undefined ? run(command, { expectedRevision }) : run(command));
      if (activeWorkspaceScopeRef.current === boundWsScope && scopeEpochRef.current === boundEpoch) noteReceiptRevision(receipt, expectedRevision);
      if (live.current && scopeEpochRef.current === boundEpoch) {
        if (dirtyRef.current) { unsavedReleaseRef.current(); dirtyRef.current = false; }
        dialogGenRef.current += 1;
        dialogRevisionRef.current = undefined;
        fileIdsRef.current = [];
        seenFileIdsRef.current = new Set();
        pendingSelfUploadRef.current = null;
        setInitialSnapshot(null);
        setAction(null);
        if (submittedAction === 'invoice') setSelected([]);
      }
    }
    catch (error) {
      if (live.current && scopeEpochRef.current === boundEpoch) {
        const errObj = error as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
        if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
          pendingSelfUploadRef.current = null;
          consumedRevisionRef.current = undefined;
          const refreshed = computeLiveRevision();
          if (refreshed !== undefined) dialogRevisionRef.current = refreshed;
        }
        unsavedRestoreRef.current();
        setFailure(error instanceof Error ? error.message : '未能保存');
      }
    }
    finally { if (lock.current === token) lock.current = null; if (live.current && scopeEpochRef.current === boundEpoch) setBusy(false); }
  };
  const title = action === 'making' ? '登记制作费' : action === 'expense' ? '添加额外费用' : action === 'charge' ? '添加客户收费' : action === 'invoice' ? '开具开发发票' : action === 'void' ? '作废收费项' : '撤回原费用申请';
  const versionOptions = [{ value: '*', label: '整案' }, ...dev.versionIds.flatMap(id => { const v = state.versions.find(row => row.id === id); return v ? [{ value: id, label: maskBillingText(v.label) }] : []; })];
  const cancelled = dev.closure?.kind === 'cancelled';
  const cancelledReason = cancelled ? '开发案已取消，不能新增费用或开票' : '';
  const invoiceCustBlocker = invoiceCustomerBlocker(ws?.state ?? state, !canReadCustomers);
  const chargeCustBlocker = developmentInitiator(dev.values) !== 'internal' ? invoiceCustomerBlocker(ws?.state ?? state, !canReadCustomers, true) : '';
  const chargeBlocker = cancelledReason || chargeCustBlocker || (!dev.versionIds.length ? '请先建立开发版本后再登记客户收费' : '');
  return <Card><CardHeader title={uiText('开发费用')} tools={stage ? <Pill tone={stage.tone}>{uiText(stage.label)}</Pill> : <Pill>{uiText('不向客户收费')}</Pill>} />
    <div className="mist-card-body mist-col">
      {summaryDataError && <Banner variant="status" tone="bad" title={uiText('数据待核对')}>{uiText('开发费用汇总数据异常，请核对费用记录后再开票。')}</Banner>}
      {dev.billing?.request?.state === 'pending' && <Banner variant="notice" tone="warn" title={uiText('原申请需重新核对收费')} actions={canWrite ? <Button disabled={blocked} onClick={() => open('withdraw')}>{uiText('撤回原申请')}</Button> : undefined} />}
      {charged && <><div className="mist-row"><b>{uiText('客户收费')}</b><span className="mist-spacer" />{canWrite && <Button disabled={blocked || !!chargeBlocker} title={uiText(chargeBlocker || undefined)} onClick={() => open('charge')}>{uiText('添加收费项')}</Button>}</div>
        {(dev.billing?.charges || []).filter(row => !row.voided).map(row => { const unbilled = available.some(item => item.id === row.id); const safeDesc = maskBillingText(row.description); return <div className="mist-row" key={row.id} style={billingRowStyle}>
          <div style={{ ...billingDescStyle, display: 'flex', alignItems: 'center' }}>{canWrite && unbilled ? <Checkbox label={safeDesc} preserveLabel checked={selected.includes(row.id)} disabled={blocked} onChange={checked => setSelected(ids => checked ? [...ids, row.id] : ids.filter(id => id !== row.id))} /> : <span>{safeDesc}</span>}</div>
          <div style={billingMetaStyle}><span style={billingAmountStyle}>{money(row.amount, row.currency)}</span><span style={billingPillWrapStyle}><Pill>{uiText(unbilled ? '未开票' : '已开票')}</Pill></span>{canWrite && unbilled && <Button size="sm" variant="quiet" disabled={blocked} onClick={() => { setVoidId(row.id); open('void'); }}>{uiText('作废此条')}</Button>}</div>
        </div>; })}
        {!(dev.billing?.charges || []).length && <span className="mist-note">{uiText('暂无收费项')}</span>}
        {canWrite && <Button variant="primary" disabled={blocked || cancelled || !!invoiceCustBlocker || summaryDataError || !chosen.length || dev.billing?.request?.state === 'pending'} title={uiText(cancelledReason || invoiceCustBlocker || undefined)} onClick={() => open('invoice')}>{uiText('开具发票')}</Button>}
      </>}
      {invoices.map(invoice => <div className="mist-row" key={invoice.id} style={billingRowStyle}><span style={billingDescStyle}>{canOpenInvoices ? <TextLink onClick={() => go('invoices', invoice.id)}><Mono preserve>{invoice.code}</Mono></TextLink> : <Mono preserve>{invoice.code}</Mono>}</span><div style={billingMetaStyle}><span style={billingAmountStyle}>{money(invoice.amount, invoice.currency)}</span><span style={billingPillWrapStyle}><Pill tone={invoice.voidedAt ? 'bad' : invoice.financeStatus === 'pending' ? 'warn' : invoice.open > 0 ? 'accent' : 'ok'}>{uiText(!isActiveMistInvoice(invoice) ? '已作废' : invoice.financeStatus === 'pending' ? '待财务确认' : invoice.open > 0 ? '待收款' : '已结清')}</Pill></span></div></div>)}
      <RecordDisclosure title="本案支出">
        {summary.totals.map(row => <p key={row.currency}>{money(row.amount, row.currency)}</p>)}
        {samples.map(sample => { const fee = dev.billing?.makingFees.find(row => row.sampleId === sample.id); const feeBlocker = cancelledReason || makingFeeBlocker(state, dev, sample.id) || ''; return <div className="mist-row" key={sample.id} style={billingRowStyle}><span style={billingDescStyle}>{sample.form} <Mono preserve>{sample.code}</Mono></span>{(fee || canWrite) && <span style={{ ...billingAmountStyle, marginLeft: 'auto' }}>{fee ? money(fee.amount, fee.currency) : <Button size="sm" disabled={blocked || !!feeBlocker} title={uiText(feeBlocker || undefined)} onClick={() => open('making', sample.id)}>{uiText('登记制作费')}</Button>}</span>}</div>; })}
        {summary.lines.filter(row => row.kind !== 'making').map(row => {const expense=dev.billing?.expenses?.find(expense=>expense.id===row.refId),source=expense?.sourceDispatchId;const visible=source&&incomingAccess?.readableDevIds.includes(dev.id)&&state.fulfillment.sampleMovements.some(move=>move.incomingTransfer?.dispatchId===source&&move.incomingTransfer.devId===dev.id);return <p key={row.refId} style={{ overflowWrap: 'anywhere' }}>{row.versionLabel} · {maskBillingText(row.label)} · <span style={{ whiteSpace: 'nowrap' }}>{money(row.amount, row.currency)}</span>{visible&&<TextLink onClick={()=>document.getElementById('mist-incoming-dispatch-'+source)?.scrollIntoView({block:'center',behavior:'smooth'})}>{uiText('查看来样寄单')}</TextLink>}</p>;})}
        {canWrite && <Button disabled={blocked || cancelled} title={uiText(cancelledReason || undefined)} onClick={() => open('expense')}>{uiText('添加额外费用')}</Button>}
      </RecordDisclosure>
    </div>
    <Dialog open={!!action} title={uiText(title)} onClose={requestClose} footer={<><Button disabled={inFlight} onClick={requestClose}>{uiText(hasPending ? '关闭' : '取消')}</Button><Button variant="primary" disabled={blocked || !valid || !canWrite} loading={busy} onClick={() => void submit()}>{uiText(action === 'invoice' ? '确认开票' : action === 'withdraw' ? '确认撤回' : action === 'void' ? '确认作废' : '保存')}</Button></>}>
      {failure && <Banner tone="bad" title={uiText('未能保存')} preserveText>{uiText(failure)}</Banner>}
      <FormGrid>
        {action === 'making' && <Field label={uiText('实物')} required><Select aria-label={uiText('实物')} value={form.sampleId} disabled={!canWrite || blocked} options={unrecorded.map(row => ({ value: row.id, label: `${row.form} ${row.code}`, preserveLabel: true }))} onChange={e => update('sampleId', e.target.value)} /></Field>}
        {(action === 'charge' || action === 'expense') && <><Field label={uiText('范围')}><Select aria-label={uiText('范围')} value={form.version} disabled={!canWrite || blocked} options={versionOptions} onChange={e => update('version', e.target.value)} /></Field><Field label={uiText(action === 'charge' ? '收费内容' : '费用说明')} required><TextInput aria-label={uiText(action === 'charge' ? '收费内容' : '费用说明')} value={form.description} disabled={!canWrite || blocked} onChange={e => update('description', e.target.value)} /></Field></>}
        {(action === 'making' || action === 'expense' || action === 'charge') && <><Field label={uiText('金额')} required><TextInput aria-label={uiText('金额')} inputMode="decimal" value={form.amount} disabled={!canWrite || blocked} onChange={e => update('amount', e.target.value)} /></Field><Field label={uiText('币种')} required><OptionInput ariaLabel="币种" strict options={CURRENCIES} value={form.currency} disabled={!canWrite || blocked} onChange={value => update('currency', value)} /></Field></>}
        {(action === 'charge' || action === 'withdraw' || action === 'void') && <Field label={uiText(action === 'charge' ? '收费约定依据' : action === 'void' ? '作废原因' : '撤回原因')} required full><TextArea aria-label={uiText(action === 'charge' ? '收费约定依据' : action === 'void' ? '作废原因' : '撤回原因')} value={form.evidence} disabled={!canWrite || blocked} onChange={e => update('evidence', e.target.value)} /></Field>}
        {action === 'invoice' && <><Field label={uiText('发票编号')} required><TextInput aria-label={uiText('发票编号')} value={form.number} disabled={!canWrite || blocked} onChange={e => update('number', e.target.value)} /></Field><Field label={uiText('到期日')} required><TextInput aria-label={uiText('到期日')} type="date" value={form.date} disabled={!canWrite || blocked} onChange={e => update('date', e.target.value)} /></Field>{mixed && <Banner tone="warn" title={uiText('不同币种须分别开票')} />}<Field label={uiText('发票原件')} required full><DraftFiles ids={fileIds} onChange={handleInvoiceFilesChange} onBusyChange={setUploading} disabled={blocked || !canWrite} hint="上传开发发票" /></Field></>}
        {action === 'expense' && <Field label={uiText('费用日期')} required><TextInput aria-label={uiText('费用日期')} type="date" value={form.date} disabled={!canWrite || blocked} onChange={e => update('date', e.target.value)} /></Field>}
      </FormGrid>
    </Dialog>
    {unsaved.dialog}
  </Card>;
}
