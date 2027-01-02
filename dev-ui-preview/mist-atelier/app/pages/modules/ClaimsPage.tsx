import React from 'react';
import { isEnglishCatalogueLoaded, ui, uiText, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { safeBusinessDate } from '../../runtime/businessClock';
import { View } from '../../../../../types';
import { Banner, Button, Card, CardHeader, KeyValue, Mono, Pill, UploadZone, useToast } from '../../../../../components/mist';
import { allowedClaimReturnDispositions, canEditPlatformClaimDraft, getPlatformClaimSourceOptions, platformCreditEffectiveAmount, platformCreditRemaining, type PlatformClaim, type PlatformClaimDisposition, type PlatformCommand } from '../../../../../server/src/shared/mistPlatform';
import type { ClaimInventoryCommand } from '../../../../../server/src/shared/mistClaimInventory';
import { isRecognizedMistInvoice, mistMoneyMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { sampleUnitAllowsDecimal } from '../../../../../server/src/shared/mistDevelopmentDomain';
import { parseMoneyMinor } from '../../../../../server/src/shared/mistReconcileMath';
import { mistInvoiceCustomerId } from '../../../../../server/src/shared/mistOpeningBalance';
import type { MistInvoice } from '../../../../../server/src/shared/mistWorkspace';
import { payableBills, billRequestedUnpaidMinor } from '../../../../../server/src/shared/mistPayables';
import { canVerifyClaim, type ClaimRecovery } from '../../../../../server/src/shared/mistClaimCoordination';
import { ClaimReplacementWork } from './ClaimReplacementWork';
import { ClaimRepairWork } from './ClaimRepairWork';
import { ClaimCreditDocuments } from './ClaimCreditDocuments';
import { ClaimCoordinationPanel } from './ClaimCoordination';
import { RecordDisclosure } from './pageKit';
import { useRouteDraft } from './useRouteDraft';
import { downloadModuleCsv, ModuleEditorDialog, ModuleEditorPage, ModuleWorkbench, type ModuleEditorSpec, type ModuleValues } from './ModuleWorkbench';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useMistWorkspace } from '../../runtime/workspace';
import { isRevisionConflictError } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { platformField, platformLabel, platformMoney, platformNum, PlatformSourceFiles, PlatformSourceOrder, platformStatus, platformStr, platformToday, usePlatform } from './platformShared';

function ClaimFactFiles({ claim, writable = true }: { claim: PlatformClaim; writable?: boolean }) {
  const locale = useInterfaceLanguage();
  const rawWs = useMistWorkspace();
  const w = usePlatform(), toast = useToast(), key = 'bambook.mist.claim-files:' + w.session.user?.id + ':' + w.workspace?.id + ':' + claim.id, pageScope = JSON.stringify(w.route);
  const readLiveRevision = () => {
    const g = validRevision(rawWs.getLiveRevision?.());
    const p = validRevision(rawWs.workspace?.revision ?? w.workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const workspaceRevision = readLiveRevision();
  const liveRevisionRef = React.useRef<number | undefined>(workspaceRevision);
  liveRevisionRef.current = workspaceRevision;
  const baseRevisionRef = React.useRef<number | undefined>(workspaceRevision);
  const selfUploadStepsRef = React.useRef(0);
  const [staged, setStaged] = React.useState<string[]>([]), [error, setError] = React.useState(''), [busy, setBusy] = React.useState(false);
  const alive = React.useRef(true), lock = React.useRef(false), runId = React.useRef(0), stagedRef = React.useRef<string[]>([]), currentKey = React.useRef(key); currentKey.current = key;
  const tenantRef = React.useRef(`${w.session.sessionKey ?? w.session.user?.id ?? ''}\0${w.workspace?.id ?? ''}`);
  tenantRef.current = `${w.session.sessionKey ?? w.session.user?.id ?? ''}\0${w.workspace?.id ?? ''}`;
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; runId.current += 1; lock.current = false; }; }, []);
  const persistToStorage = (targetKey: string, ids: string[], updateLocal: boolean) => {
    const next = [...new Set(ids)];
    try { if (next.length) localStorage.setItem(targetKey, JSON.stringify(next)); else localStorage.removeItem(targetKey); } catch { if (updateLocal && alive.current && currentKey.current === targetKey) setError('本机暂未保存附件关联恢复记录，请保留页面重试'); }
    if (updateLocal && alive.current && currentKey.current === targetKey) { stagedRef.current = next; setStaged(next); }
  };
  const remember = (ids: string[]) => {
    if (!alive.current || currentKey.current !== key) return;
    persistToStorage(key, ids, true);
  };
  React.useEffect(() => { runId.current += 1; setError(''); let ids: string[] = []; try { const raw = localStorage.getItem(key); if (raw) { const saved = JSON.parse(raw); if (!Array.isArray(saved) || saved.some(id => typeof id !== 'string' || !id)) throw new Error(); ids = [...new Set(saved)].filter(id => !claim.fileIds.includes(id)); } } catch { setError('附件关联恢复记录无法读取，请核对公司文件'); } stagedRef.current = ids; setStaged(ids); baseRevisionRef.current = liveRevisionRef.current; selfUploadStepsRef.current = 0; setBusy(false); lock.current = false; }, [key, pageScope]);
  React.useEffect(() => { const remaining = stagedRef.current.filter(id => !claim.fileIds.includes(id)); if (remaining.length !== stagedRef.current.length) { remember(remaining); if (!remaining.length) { baseRevisionRef.current = liveRevisionRef.current; selfUploadStepsRef.current = 0; } } }, [key, claim.fileIds.join('|')]);
  const can = writable && w.session.hasPermission('aftersales:write') && !['Closed', 'Cancelled'].includes(claim.state), disabled = busy || w.saving || !!w.pending || !!w.pendingCreate;
  const canRef = React.useRef(can);
  canRef.current = can;
  const add = async (selected: File[]) => {
    if (!canRef.current || disabled || lock.current || !w.isCurrent()) return;
    const token = ++runId.current;
    const boundKey = key;
    const boundTenant = tenantRef.current;
    if (selfUploadStepsRef.current === 0) {
      baseRevisionRef.current = readLiveRevision() ?? liveRevisionRef.current;
    }
    lock.current = true; setBusy(true); setError('');
    try {
      let ids = [...stagedRef.current];
      for (const file of selected) {
        if (!alive.current || currentKey.current !== boundKey || runId.current !== token || !w.isCurrent() || !canRef.current) return;
        const saved = await w.uploadFile(file, { claimId: claim.id });
        if (currentKey.current === boundKey && tenantRef.current === boundTenant) {
          selfUploadStepsRef.current += 1;
        }
        ids = [...new Set([...ids, saved.id])];
        if (alive.current && currentKey.current === boundKey && runId.current === token && w.isCurrent()) {
          remember(ids);
        } else {
          if (tenantRef.current === boundTenant) {
            let existing: string[] = [];
            try { const raw = localStorage.getItem(boundKey); if (raw) { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) existing = parsed.filter((id): id is string => typeof id === 'string' && !!id); } } catch {}
            persistToStorage(boundKey, [...existing, saved.id], false);
          }
          return;
        }
      }
      if (!alive.current || currentKey.current !== boundKey || runId.current !== token || !w.isCurrent() || !canRef.current) return;
      ids = ids.filter(id => !claim.fileIds.includes(id)); if (!ids.length) return;
      const baseRev = baseRevisionRef.current;
      const liveNow = readLiveRevision() ?? liveRevisionRef.current;
      const steps = selfUploadStepsRef.current;
      const expectedRevision = baseRev !== undefined && steps > 0 && liveNow === baseRev + steps ? liveNow : baseRev;
      await (expectedRevision !== undefined
        ? w.command({ type: 'platform.claim.attachFiles', payload: { id: claim.id, fileIds: ids } }, { expectedRevision })
        : w.command({ type: 'platform.claim.attachFiles', payload: { id: claim.id, fileIds: ids } }));
      if (!alive.current || currentKey.current !== boundKey || runId.current !== token) return;
      selfUploadStepsRef.current = 0;
      baseRevisionRef.current = readLiveRevision() ?? liveRevisionRef.current;
      remember([]); if (w.isCurrent()) toast('案件附件已保存');
    } catch (failure) {
      if (isRevisionConflictError(failure) && currentKey.current === boundKey && tenantRef.current === boundTenant) {
        selfUploadStepsRef.current = 0;
        baseRevisionRef.current = readLiveRevision() ?? liveRevisionRef.current;
      }
      if (alive.current && currentKey.current === boundKey && runId.current === token && w.isCurrent()) setError(failure instanceof Error ? failure.message : '事实附件未保存');
    }
    finally { if (runId.current === token) lock.current = false; if (alive.current && currentKey.current === boundKey && runId.current === token && w.isCurrent()) setBusy(false); }
  };
  return <div className="mist-section"><PlatformSourceFiles ids={claim.fileIds} />{error && <FailureNotice title={"事实附件关联尚未完成"} detail={error} />}{can && <UploadZone title={uiText("上传案件事实附件")} disabled={disabled} onFiles={files => void add(files)} />}{staged.length > 0 && <><p className="mist-note">{uiText("已上传待关联：")}{staged.map(id => w.state?.files.find(file => file.id === id)?.name || uiText('附件待核对')).join(locale === 'en-US' ? ', ' : '、')}</p>{can && <Button disabled={disabled} onClick={() => void add([])}>{uiText("重试关联已上传附件")}</Button>}</>}</div>;
}

type RevisionBox = { current: number | undefined };
const ids = (v: ModuleValues) => platformStr(v, 'fileId') ? [platformStr(v, 'fileId')] : [];
const validRevision = (revision: unknown): number | undefined => typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export function ClaimsPage() {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const hostRef = React.useRef<HTMLDivElement>(null);
  const rawWs = useMistWorkspace();
  const w = usePlatform(), [editor, setEditor] = useRouteDraft<ModuleEditorSpec | null>(null), [forceDialog, setForceDialog] = useRouteDraft(false), [failure, setFailure] = useRouteDraft(''), [busy, setBusy] = React.useState(false); const actionLock = React.useRef(false);
  type ClaimEditorPerm = 'write' | 'write_suppliers' | 'qc' | 'approve' | 'finance' | 'refund' | 'replacement' | 'repair_qc';
  const [editorPerm, setEditorPerm] = React.useState<ClaimEditorPerm | null>(null);
  const editorPermRef = React.useRef<ClaimEditorPerm | null>(null);
  const openEditor = React.useCallback((spec: ModuleEditorSpec, perm?: ClaimEditorPerm) => {
    const resolved = perm ?? editorPermRef.current ?? 'write';
    editorPermRef.current = resolved;
    setEditorPerm(resolved);
    setForceDialog(false);
    setEditor(spec);
  }, [setEditor, setForceDialog]);
  const openDialog = React.useCallback((spec: ModuleEditorSpec, perm?: ClaimEditorPerm) => {
    const resolved = perm ?? editorPermRef.current ?? 'write';
    editorPermRef.current = resolved;
    setEditorPerm(resolved);
    setForceDialog(true);
    setEditor(spec);
  }, [setEditor, setForceDialog]);
  const closeEditor = React.useCallback(() => { editorPermRef.current = null; setEditorPerm(null); setEditor(null); setForceDialog(false); }, [setEditor, setForceDialog]);
  const openCoordinationEditor = React.useCallback((spec: ModuleEditorSpec, perm: 'write' | 'qc' | 'finance' | 'approve' = 'write') => {
    const resolvedPerm: ClaimEditorPerm = (spec as { requiresSuppliersRead?: boolean }).requiresSuppliersRead && perm === 'write'
      ? 'write_suppliers'
      : perm;
    openEditor(spec, resolvedPerm);
  }, [openEditor]);
  const openReplacementEditor = React.useCallback((spec: ModuleEditorSpec) => openEditor(spec, 'replacement'), [openEditor]);
  const openCreditEditor = React.useCallback((spec: ModuleEditorSpec) => openEditor(spec, 'write'), [openEditor]);
  const openRepairEditor = React.useCallback((spec: ModuleEditorSpec) => openEditor(spec, 'repair_qc'), [openEditor]);
  const commandRef = React.useRef(w.command); commandRef.current = w.command;
  const stateRef = React.useRef(w.state); stateRef.current = w.state;
  const readClaimLiveRevision = React.useCallback(() => {
    const g = validRevision(rawWs.getLiveRevision?.());
    const p = validRevision(rawWs.workspace?.revision ?? w.workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  }, [rawWs, w.workspace?.revision]);
  const revisionRef = React.useRef<number | undefined>(readClaimLiveRevision());
  revisionRef.current = readClaimLiveRevision();
  const captureRevBox = (): RevisionBox => {
    const g = validRevision(rawWs.getLiveRevision?.());
    const p = validRevision(revisionRef.current);
    return { current: g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p) };
  };
  const workspaceScopeKey = `${w.session.sessionKey ?? w.session.user?.id ?? ''}\0${w.workspace?.id ?? ''}`;
  const prevScopeKeyRef = React.useRef(workspaceScopeKey);
  const scopeEpochRef = React.useRef(0);
  if (prevScopeKeyRef.current !== workspaceScopeKey) {
    prevScopeKeyRef.current = workspaceScopeKey;
    scopeEpochRef.current += 1;
  }
  const aliveRef = React.useRef(true);
  const performEpochRef = React.useRef(0);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      performEpochRef.current += 1;
      actionLock.current = false;
    };
  }, []);
  const lastResetScopeRef = React.useRef(workspaceScopeKey);
  React.useEffect(() => {
    if (lastResetScopeRef.current !== workspaceScopeKey) {
      lastResetScopeRef.current = workspaceScopeKey;
      performEpochRef.current += 1;
      actionLock.current = false;
      setBusy(false);
      closeEditor();
      setFailure('');
    }
  }, [workspaceScopeKey, closeEditor, setFailure]);
  const lastRouteIdRef = React.useRef(w.route.id ?? '');
  React.useEffect(() => {
    const nextRouteId = w.route.id ?? '';
    if (lastRouteIdRef.current !== nextRouteId) {
      lastRouteIdRef.current = nextRouteId;
      performEpochRef.current += 1;
      actionLock.current = false;
      setBusy(false);
    }
  }, [w.route.id]);
  const can = w.session.hasPermission('aftersales:write'), canApprove = w.session.hasPermission('aftersales:approve'), finance = w.session.hasPermission('invoices:reconcile'), canRefund = finance && w.session.hasPermission('vouchers:write'), inventory = w.session.hasPermission('inventory:write'), read = w.session.hasPermission('aftersales:read'), canPayables = w.session.canAccessView(View.PaymentVouchers);
  const canReadSuppliers = w.session.hasPermission('suppliers:read');
  const canReadCustomers = w.session.hasPermission('relations:read');
  const claimHiddenNames = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskClaimText = React.useCallback(
    (raw?: string | null) => (raw && claimHiddenNames.length ? replaceHiddenCounterpartyNames(raw, claimHiddenNames) : (raw || '')),
    [claimHiddenNames],
  );
  const stripClaimSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, claimHiddenNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [claimHiddenNames, canReadCustomers, canReadSuppliers],
  );
  const canOrders = w.session.canAccessView?.(View.Orders) !== false;
  const canOrderWrite = w.session.hasPermission('orders:write');
  const canQcInspect = w.session.hasPermission('qc:inspect');
  const canRepairQc = canQcInspect && (w.session.hasPermission('qc:fabric_chain:write') || w.session.hasPermission('qc:garment_chain:write'));
  const canVerifyAny = w.session.hasPermission('qc:inspect') || w.session.hasPermission('qc:fabric_chain:write') || w.session.hasPermission('qc:garment_chain:write');
  const canInventoryView = w.session.canAccessView?.(View.Inventory) !== false;
  const isPermAllowed = React.useCallback((req: ClaimEditorPerm | null): boolean => {
    if (req === 'write') return can;
    if (req === 'write_suppliers') return can && canReadSuppliers;
    if (req === 'qc') return canVerifyAny;
    if (req === 'approve') return canApprove;
    if (req === 'finance') return finance;
    if (req === 'refund') return canRefund;
    if (req === 'replacement') return can && canOrderWrite;
    if (req === 'repair_qc') return canRepairQc;
    return false;
  }, [can, canReadSuppliers, canApprove, finance, canRefund, canOrderWrite, canRepairQc, canVerifyAny]);
  const permAllowedRef = React.useRef(isPermAllowed);
  permAllowedRef.current = isPermAllowed;
  const liveStateRef = React.useRef(w.state);
  liveStateRef.current = w.state;
  const ownSubmitRef = React.useRef(false);
  const runWithRevision = React.useCallback(
    async (cmd: PlatformCommand | ClaimInventoryCommand, openRevision: number | undefined | RevisionBox, perm?: ClaimEditorPerm, boundScope?: string, boundEpoch?: number) => {
      if (boundScope !== undefined && (prevScopeKeyRef.current !== boundScope || scopeEpochRef.current !== boundEpoch)) {
        throw new Error('当前上下文已切换，请重新打开后操作');
      }
      const targetScope = boundScope ?? prevScopeKeyRef.current;
      const targetEpoch = boundEpoch ?? scopeEpochRef.current;
      const requiredPerm = perm ?? editorPermRef.current;
      if (requiredPerm && !permAllowedRef.current(requiredPerm)) {
        throw new Error('当前账号没有该售后操作权限');
      }
      const box: RevisionBox | null = typeof openRevision === 'object' && openRevision !== null ? openRevision : null;
      const targetRevision: number | undefined = box ? box.current : (typeof openRevision === 'number' ? openRevision : undefined);
      ownSubmitRef.current = true;
      try {
        return await (targetRevision !== undefined ? commandRef.current(cmd, { expectedRevision: targetRevision }) : commandRef.current(cmd));
      } catch (err) {
        if (box && aliveRef.current && prevScopeKeyRef.current === targetScope && scopeEpochRef.current === targetEpoch && isRevisionConflictError(err)) {
          const g = validRevision(rawWs.getLiveRevision?.());
          const p = validRevision(revisionRef.current);
          const refreshed = g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
          if (refreshed !== undefined) box.current = refreshed;
        }
        throw err;
      } finally {
        ownSubmitRef.current = false;
      }
    },
    [rawWs],
  );
  const runSubpanelCommand = React.useCallback(
    (cmd: PlatformCommand | ClaimInventoryCommand, options?: { expectedRevision?: number }) =>
      runWithRevision(cmd, validRevision(options?.expectedRevision), undefined, workspaceScopeKey, scopeEpochRef.current),
    [runWithRevision, workspaceScopeKey],
  );
  React.useEffect(() => {
    if (!editor || busy || ownSubmitRef.current) return;
    const needsSuppliers = Boolean((editor as { requiresSuppliersRead?: boolean }).requiresSuppliersRead);
    if (!isPermAllowed(editorPerm ?? editorPermRef.current) || (needsSuppliers && !canReadSuppliers)) {
      closeEditor();
    }
  }, [editor, editorPerm, busy, isPermAllowed, canReadSuppliers, closeEditor]);
  const rows = w.platform?.claims ?? [];
  const attachments = React.useMemo(() => [{ value: '', label: '暂不关联附件' }, ...(w.state?.files ?? []).map(file => ({ value: file.id, label: file.name, preserveLabel: true }))], [w.state?.files, w.state?.files.length]);
  const evidence = React.useMemo(() => platformField('fileId', '事实附件', 'select', { required: false, options: attachments }), [attachments]);
  const warehouses = React.useMemo(() => (w.state?.fulfillment.warehouses ?? []).filter(row => row.active), [w.state?.fulfillment.warehouses, w.state?.fulfillment.warehouses.length]);
  const selectedCredit = read && !w.loading && w.route.section?.startsWith('credit:') && rows.some(row => row.id === w.route.id) ? (w.platform?.credits ?? []).find(note => note.id === w.route.section!.slice(7) && note.claimId === w.route.id) : undefined;
  React.useEffect(() => {
    if (!selectedCredit || editor || !w.isCurrent()) return;
    const card = document.getElementById('mist-claim-credit-' + selectedCredit.claimId + '-' + selectedCredit.id);
    if (card && typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'start' });
  }, [w.workspace?.id, w.session.sessionKey, w.route.id, w.route.section, w.loading, selectedCredit?.id, !!editor]);
  const locked = busy || w.saving || !!w.pending || !!w.pendingCreate;
  const perform = async (action: () => Promise<unknown>) => {
    if (actionLock.current || locked) return;
    const epoch = performEpochRef.current;
    actionLock.current = true;
    setBusy(true);
    setFailure('');
    try {
      await action();
    } catch (error) {
      if (aliveRef.current && performEpochRef.current === epoch && w.isCurrent()) {
        setFailure(error instanceof Error ? error.message : '操作失败');
      }
    } finally {
      if (performEpochRef.current === epoch) {
        actionLock.current = false;
        if (aliveRef.current) setBusy(false);
      }
    }
  };
  const newDisposition = (claim: PlatformClaim, previous?: PlatformClaimDisposition, editing = false) => {
    if (previous?.basis && claimHiddenNames.length > 0 && replaceHiddenCounterpartyNames(previous.basis, claimHiddenNames, '__HIDDEN__') !== previous.basis) {
      setFailure(editing ? '该处置草稿包含当前权限不可见的往来方信息，不能直接编辑' : '该处置记录包含当前权限不可见的往来方信息，不能直接修订');
      return;
    }
    const openRevision = captureRevBox();
    const key = (source: { lineId: string; productionId: string }) => source.lineId + '|' + (source.productionId || '');
    const getLiveSources = () => {
      const s = liveStateRef.current;
      return s ? getPlatformClaimSourceOptions(s, claim.id) : [];
    };
    const sources = getLiveSources();
    const initial = previous?.sourceLineId
      ? (() => {
          const matched = sources.filter(source => source.lineId === previous.sourceLineId && (previous.sourceProductionId === undefined || (source.productionId || '') === (previous.sourceProductionId || '')));
          return matched.length === 1 ? matched[0] : undefined;
        })()
      : sources.length === 1 ? sources[0] : undefined;
    const sourceBranchLabel = (source: { productionId: string }) => source.productionId ? (liveStateRef.current?.productions.find(row => row.id === source.productionId)?.code ?? source.productionId) : uiText('直采成品');
    const sourceSelectOptions = () => [{ value: '', label: '请选择商品' }, ...getLiveSources().map(source => ({ value: key(source), label: maskClaimText(source.style) + ' · ' + maskClaimText(source.name) + ' · ' + sourceBranchLabel(source), preserveLabel: true }))];
    const returnDispositionLabel: Record<'Scrap' | 'Repair', string> = { Scrap: '报废', Repair: '返修' };
    editorPermRef.current = 'write';
    openEditor({
      title: editing ? '编辑处置' : previous ? '修订处置' : '新增处置',
      fields: [
        platformField('kind', '处置方式', 'select', { options: [{ value: 'Allowance', label: '折让' }, { value: 'ReturnRefund', label: '退货退款' }, { value: 'Replace', label: '换货补发' }, { value: 'Repair', label: '返修' }] }),
        platformField('amount', '补偿金额', 'number', { required: true, min: 0.01, step: '0.01', when: { key: 'kind', values: ['Allowance', 'ReturnRefund'] } }),
        platformField('sourceKey', '来源商品', 'select', { required: true, when: { key: 'kind', values: ['ReturnRefund', 'Replace', 'Repair'] }, options: sourceSelectOptions(), optionsOf: sourceSelectOptions }),
        platformField('quantity', '数量', 'number', { required: true, min: 0.0001, step: '0.0001', when: { key: 'kind', values: ['ReturnRefund', 'Replace', 'Repair'] } }),
        platformField('returnDisposition', '退回去向', 'select', { required: true, when: { key: 'kind', values: ['ReturnRefund', 'Replace', 'Repair'] }, optionsOf: v => [{ value: '', label: '请选择去向' }, ...allowedClaimReturnDispositions(platformStr(v, 'kind') as PlatformClaimDisposition['kind']).map(value => ({ value, label: returnDispositionLabel[value] }))] }),
        platformField('basis', '处置依据', 'textarea'), evidence,
      ],
      initialValues: { kind: previous?.kind ?? 'Allowance', amount: previous?.amount ?? 0, sourceKey: initial ? key(initial) : '', quantity: previous?.quantity ?? 0, returnDisposition: previous?.returnDisposition ?? '', basis: previous?.basis ?? '', fileId: previous?.fileIds[0] ?? '' },
      derive: (fieldKey, value, all) => {
        if (fieldKey !== 'kind') return {};
        const nextKind = String(value ?? '') as PlatformClaimDisposition['kind'];
        if (nextKind === 'Allowance') return { returnDisposition: '' };
        const allowed = allowedClaimReturnDispositions(nextKind);
        const cur = String(all.returnDisposition ?? '');
        if (allowed.includes(cur as 'Scrap' | 'Repair')) return {};
        return { returnDisposition: allowed.length === 1 ? allowed[0] : '' };
      },
      submit: v => {
        const kind = platformStr(v, 'kind') as PlatformClaimDisposition['kind'], liveSources = getLiveSources(), selected = liveSources.find(source => key(source) === platformStr(v, 'sourceKey'));
        if (kind !== 'Allowance' && !selected) throw new Error('请选择准确来源商品');
        let amountVal = 0;
        if (['Allowance', 'ReturnRefund'].includes(kind)) {
          const rawAmt = String(v.amount ?? '').trim();
          const minor = /^\d{1,12}(?:\.\d{1,2})?$/.test(rawAmt) ? parseMoneyMinor(rawAmt) : null;
          if (minor === null || minor <= 0) throw new Error('补偿金额须为大于 0 的有效数字（最多两位小数）');
          amountVal = minor / 100;
        }
        let qtyVal = 0;
        if (kind !== 'Allowance') {
          const rawQty = String(v.quantity ?? '').trim();
          if (!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty)) {
            throw new Error('数量须为大于 0 的有效数字（最多四位小数）');
          }
          const parsedQty = Number(rawQty);
          if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
            throw new Error('数量须为大于 0 的有效数字（最多四位小数）');
          }
          if (!sampleUnitAllowsDecimal(selected!.unit) && !Number.isInteger(parsedQty)) {
            throw new Error(`单位「${selected!.unit}」的数量须为正整数`);
          }
          if (Number.isFinite(selected!.sourceQuantity) && Math.round(parsedQty * 10000) > Math.round(selected!.sourceQuantity * 10000)) {
            throw new Error(`数量不能超过来源可索赔数量 ${selected!.sourceQuantity}`);
          }
          qtyVal = parsedQty;
        }
        const fileIds = previous ? [...new Set([...previous.fileIds.slice(1), ...ids(v)])] : ids(v), payload = { kind, amount: amountVal, quantity: qtyVal, unit: kind === 'Allowance' ? '' : selected!.unit, ...(kind !== 'Allowance' ? { sourceLineId: selected!.lineId, sourceProductionId: selected!.productionId } : {}), returnDisposition: (kind === 'Allowance' ? '' : platformStr(v, 'returnDisposition')) as PlatformClaimDisposition['returnDisposition'], basis: platformStr(v, 'basis'), fileIds };
        return editing ? runWithRevision({ type: 'platform.claim.updateDraft', payload: { id: previous!.id, ...payload } }, openRevision) : runWithRevision({ type: 'platform.claim.disposition', payload: { claimId: claim.id, revisesId: previous?.id, ...payload } }, openRevision);
      },
    });
  };
  const generate = (claim: PlatformClaim, d: PlatformClaimDisposition) => {
    const openRevision = captureRevBox();
    editorPermRef.current = 'write';
    if (d.kind === 'Allowance') {
      openDialog({ title: '生成履行单据', submitLabel: '确认提交', fields: [], initialValues: {}, submit: () => runWithRevision({ type: 'platform.claim.execute', payload: { id: d.id } }, openRevision) });
      return;
    }
    openEditor({ title: '生成退货单', fields: [platformField('warehouseId', '收货仓库', 'select', { options: warehouses.map(row => ({ value: row.id, label: row.code + ' · ' + ((row.supplierId || row.custodian === 'supplier') && !canReadSuppliers ? uiText('已隐藏') : row.name), preserveLabel: true })) })], initialValues: { warehouseId: '' }, submit: v => runWithRevision({ type: 'platform.claim.execute', payload: { id: d.id, warehouseId: platformStr(v, 'warehouseId') } }, openRevision) });
  };
  const openPayablesForClaim = (recovery: ClaimRecovery) => {
    if (!w.state) return;
    let bill: ReturnType<typeof payableBills>[number] | undefined;
    try {
      bill = payableBills(w.state, '').find(b => {
        if (b.supplierId !== recovery.supplierId || b.currency !== recovery.currency || b.status === 'void' || b.held || b.dataError) return false;
        try {
          return mistMoneyMinor(b.open) - billRequestedUnpaidMinor(w.state!, b.id) > 0;
        } catch {
          return false;
        }
      });
    } catch {
      bill = undefined;
    }
    w.go('payment-vouchers', bill?.id, { section: 'payables' });
  };
  const claimAccess = w.workspace?.access;
  const meUserId = w.session.user?.id || '';
  const isClaimOrderWritable = React.useCallback(
    (orderId?: string): boolean => {
      if (!orderId || !w.state) return !Array.isArray(claimAccess?.manageableCustomerIds);
      const ord = w.state.orders.find(o => o.id === orderId);
      return isOrderWritableInScope(ord, w.state, claimAccess, meUserId);
    },
    [w.state, claimAccess, meUserId],
  );
  const isClaimInvoiceWritable = React.useCallback(
    (inv: MistInvoice): boolean => {
      if (!w.state || !Array.isArray(claimAccess?.manageableCustomerIds)) return true;
      if (inv.orderId) return isClaimOrderWritable(inv.orderId);
      const cid = mistInvoiceCustomerId(w.state, inv);
      if (cid && claimAccess.manageableCustomerIds.includes(cid)) return true;
      const inTeamViews = (kind: string, recId?: string) =>
        Boolean(recId && Object.values(claimAccess?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === kind && r.id === recId)));
      if (inv.devId) {
        const dev = w.state.devs.find(d => d.id === inv.devId);
        if (!dev) return false;
        if (meUserId && dev.ownerId === meUserId) return true;
        if (inTeamViews('development', dev.id)) return true;
        return (w.state.crm?.opportunities ?? []).some(
          o => ((Boolean(meUserId) && o.ownerId === meUserId) || inTeamViews('opportunity', o.id)) && (o.devIds ?? []).includes(dev.id),
        );
      }
      if (inv.sampleRequestId) {
        const sr = (w.state.sampleRequests ?? []).find(r => r.id === inv.sampleRequestId);
        if (!sr) return false;
        return Boolean((meUserId && sr.requesterId === meUserId) || (sr.orderId && isClaimOrderWritable(sr.orderId)));
      }
      return false;
    },
    [w.state, claimAccess, meUserId, isClaimOrderWritable],
  );
  const detail = (claim: PlatformClaim) => {
    const claimWritable = isClaimOrderWritable(claim.orderId);
    const canClaimWrite = can && claimWritable;
    const canClaimFinance = finance && claimWritable;
    const canClaimRefund = canRefund && claimWritable;
    const hasAssignedPendingDecision = Boolean(w.session.user?.id && claim.dispositions.some(d => d.state === 'pending' && d.reviewerId === w.session.user?.id));
    return <>
    <PlatformSourceOrder id={claim.orderId} />
    <KeyValue items={[{ label: '客诉问题', value: maskClaimText(claim.problem) }, { label: '状态', value: platformStatus(claim.state) }]} />
    <ClaimFactFiles key={claim.id} claim={claim} writable={claimWritable} />
    {failure && !w.error?.startsWith(failure) && <FailureNotice title={"操作未完成"} detail={failure} />}
    {w.state && <ClaimCoordinationPanel onPayables={canPayables ? openPayablesForClaim : undefined} onReceipt={canPayables ? id => w.go('payment-vouchers', id, { section: 'receivables' }) : undefined} claim={claim} state={w.state} actorId={w.session.user?.id} busy={locked} can={{ write: canClaimWrite, qc: claimWritable && canVerifyClaim(w.state, claim, scope => w.session.hasPermission(scope)), finance: canClaimFinance, approve: (claimWritable || hasAssignedPendingDecision) && canApprove }} command={runSubpanelCommand} openEditor={openCoordinationEditor} />}
    {w.state && <ClaimReplacementWork state={w.state} claim={claim} canCreate={canClaimWrite && w.session.hasPermission('orders:write')} busy={locked} open={openReplacementEditor} command={runSubpanelCommand} onOrder={canOrders ? id => w.go('orders/detail', id, { section: w.state?.orders.find(o => o.id === id)?.type }) : undefined} />}
    {claim.dispositions.map(d => { const dispCurrency = d.goodsSource?.currency ?? w.state?.invoices.find(i => i.id === claim.invoiceId)?.currency ?? w.state?.orders.find(o => o.id === claim.orderId)?.currency ?? ''; const dispUnit = uiUnit(d.unit); const srcUnit = d.goodsSource ? uiUnit(d.goodsSource.unit) : ''; return <Card key={d.id}><CardHeader title={uiText(d.kind === 'Allowance' ? '折让' : d.kind === 'ReturnRefund' ? '退货退款' : d.kind === 'Replace' ? '换货补发' : '返修')} tools={platformStatus(d.state)} /><div className="mist-card-body"><KeyValue items={[...(['Allowance', 'ReturnRefund'].includes(d.kind) ? [{ label: '金额', value: platformMoney(d.amount) + ' ' + dispCurrency }] : []), { label: '货物', value: d.quantity ? `${d.quantity}${dispUnit ? ` ${dispUnit}` : ''}` : uiText('不涉及货物') }, ...(d.goodsSource ? [{ label: '批准实物来源', value: `${maskClaimText(d.goodsSource.style)} · ${maskClaimText(d.goodsSource.name)} · ${uiText('原单价')} ${platformMoney(d.goodsSource.unitPrice)} ${d.goodsSource.currency} · ${uiText('CI条目')} ${d.goodsSource.sourceQuantity}${srcUnit ? ` ${srcUnit}` : ''}` }] : []), { label: '依据', value: maskClaimText(d.basis) }, { label: '审批意见', value: d.decisionNote ? maskClaimText(d.decisionNote) : '—' }]} /><PlatformSourceFiles ids={d.fileIds} /><div className="mist-row" data-wrap="">{d.supersededById && <Pill>{uiText("已修订处置")}</Pill>}{canClaimWrite && !['Closed', 'Cancelled'].includes(claim.state) && canEditPlatformClaimDraft(d) && <Button disabled={locked} onClick={() => newDisposition(claim, d, true)}>{uiText("编辑草稿")}</Button>}{canClaimWrite && d.state === 'rejected' && !d.supersededById && <Button disabled={locked} onClick={() => newDisposition(claim, d)}>{uiText("按意见修订处置")}</Button>}{canClaimWrite && ['Draft', 'rejected'].includes(d.state) && !d.supersededById && <Button disabled={locked} data-ai-guide="claims.submit-approval" data-ai-guide-label={uiText("提交审批")} data-ai-sensitive="false" onClick={() => { const openRevision = captureRevBox(); editorPermRef.current = 'write'; openDialog({ title: '提交索赔处置审批', submitLabel: '确认提交', fields: [], initialValues: {}, submit: () => runWithRevision({ type: 'platform.claim.submit', payload: { id: d.id } }, openRevision) }); }}>{uiText("提交审批")}</Button>}{canApprove && d.state === 'pending' && !!w.session.user?.id && d.reviewerId === w.session.user?.id && <Button disabled={locked} data-ai-sensitive="false" onClick={() => { const openRevision = captureRevBox(); editorPermRef.current = 'approve'; openDialog({ title: '决定索赔处置', fields: [platformField('decision', '决定', 'select', { options: [{ value: 'approved', label: '批准' }, { value: 'rejected', label: '退回' }] }), platformField('note', '审批意见', 'textarea')], initialValues: { decision: '', note: '' }, submit: v => runWithRevision({ type: 'platform.claim.decide', payload: { id: d.id, decision: platformStr(v, 'decision') as 'approved' | 'rejected', note: platformStr(v, 'note') } }, openRevision) }); }}>{uiText("记录审批决定")}</Button>}{canClaimWrite && d.state === 'approved' && !['Closed', 'Cancelled'].includes(claim.state) && <Button disabled={locked} data-ai-guide="claims.execute" data-ai-guide-label={uiText("生成履行单据")} data-ai-sensitive="false" onClick={() => generate(claim, d)}>{uiText("生成履行单据")}</Button>}{canClaimWrite && canInventoryView && d.state === 'approved' && !['Closed', 'Cancelled'].includes(claim.state) && d.kind !== 'Allowance' && !warehouses.length && <Button data-ai-sensitive="false" onClick={() => w.go('inventory', undefined, { section: 'claim:' + claim.id })}>{uiText("登记真实仓库")}</Button>}</div></div></Card>; })}
    {(w.platform?.credits ?? []).filter(n => n.claimId === claim.id).map(n => {
      let effectiveAmount: number | null = null;
      let remaining: number | null = null;
      let creditDataError = '';
      try {
        effectiveAmount = platformCreditEffectiveAmount(n);
        if (w.state) remaining = platformCreditRemaining(w.state, n.id);
      } catch (err) {
        creditDataError = err instanceof Error && err.message.trim() ? err.message : '数据待核对';
      }
      const canUseCredit = !creditDataError && remaining !== null && remaining > 0;
      const maxCreditAmount = remaining ?? 0;
      const canPreviewCreditDoc = read && w.session.hasPermission('relations:read') && w.session.hasPermission('invoices:read');
      return <Card key={n.id} id={'mist-claim-credit-' + claim.id + '-' + n.id}><CardHeader title={ui`贷项通知单 ${n.code}`} /><div className="mist-card-body">{creditDataError && <Banner tone="bad" title={uiText("数据待核对")}>{uiText(creditDataError)}</Banner>}<KeyValue items={[{ label: '当前面额', value: effectiveAmount !== null ? platformMoney(effectiveAmount) + ' ' + n.currency : uiText('数据待核对') }, { label: '未结清余额', value: remaining !== null ? platformMoney(remaining) + ' ' + n.currency : uiText('数据待核对') }]} />{n.schemaVersion === 1 ? <ClaimCreditDocuments credit={n} cancelled={claim.state === 'Cancelled'} read={read} canPreview={canPreviewCreditDoc} write={canClaimWrite} busy={locked} perform={perform} prepare={w.prepareCreditDocument} issue={w.issueCreditDocument} download={w.downloadCreditDocument} openEditor={openCreditEditor} /> : <Banner title={uiText("历史贷项记录")}>{uiText("保留原金融事实；缺少完整正式来源版本，不自动补造打印或库存历史。")}</Banner>}<div className="mist-row" data-wrap="">
      {canClaimFinance && w.state && canUseCredit && <Button disabled={locked} data-ai-guide="claims.credit-apply" data-ai-guide-label={uiText("抵扣发票")} data-ai-sensitive="false" onClick={() => { const openRevision = captureRevBox(); editorPermRef.current = 'finance'; openDialog({
        title: '用贷项抵扣发票',
        fields: [
          platformField('invoiceId', '同客户同币种发票', 'select', {
            options: (w.state?.invoices ?? [])
              .filter(i => isRecognizedMistInvoice(i) && i.currency === n.currency && mistInvoiceCustomerId(w.state!, i) === n.customerId && i.open > 0 && isClaimInvoiceWritable(i))
              .map(i => {
                const sourceTag = i.opening ? uiText('期初应收') : i.sampleRequestId ? uiText('样品费') : i.devId ? uiText('开发费用') : '';
                return { value: i.id, label: `${i.code}${sourceTag ? ' · ' + sourceTag : ''} · ${uiText('未收 ')}${platformMoney(i.open)}`, preserveLabel: true };
              }),
          }),
          platformField('amount', '抵扣金额', 'number', { min: 0.01, max: maxCreditAmount, step: '0.01' }),
        ],
        initialValues: { invoiceId: '', amount: '' },
        submit: v => {
          const invoiceId = platformStr(v, 'invoiceId');
          const rawAmount = String(v.amount ?? '').trim();
          if (!/^\d{1,12}(\.\d{1,2})?$/.test(rawAmount)) throw new Error('抵扣金额须为大于 0 的有效数字（最多两位小数）');
          const amountMinor = mistMoneyMinor(Number(rawAmount));
          if (!(amountMinor > 0)) throw new Error('抵扣金额须大于 0');
          const liveState = stateRef.current ?? w.state;
          const liveCreditRem = liveState ? platformCreditRemaining(liveState, n.id) : maxCreditAmount;
          if (amountMinor > mistMoneyMinor(liveCreditRem)) throw new Error('抵扣金额不能超过贷项未结清余额');
          const targetInvoice = liveState?.invoices.find(i => i.id === invoiceId);
          if (!targetInvoice || !isRecognizedMistInvoice(targetInvoice) || targetInvoice.open <= 0) throw new Error('请选择有效未收发票');
          if (amountMinor > mistMoneyMinor(targetInvoice.open)) throw new Error('抵扣金额不能超过发票未收余额');
          return runWithRevision({ type: 'platform.credit.apply', payload: { creditId: n.id, invoiceId, amount: amountMinor / 100 } }, openRevision);
        },
      }); }}>{uiText("抵扣发票")}</Button>}
      {canClaimRefund && w.state && canUseCredit && <Button disabled={locked} data-ai-guide="claims.credit-refund" data-ai-guide-label={uiText("登记实际退款")} data-ai-sensitive="false" onClick={() => {
        const openRevision = captureRevBox();
        editorPermRef.current = 'refund';
        const refundDate = platformToday();
        const usableAccounts = (date: string) => {
          if (date && !isCalendarDay(date)) return [];
          return (stateRef.current?.bankAccounts ?? []).filter(a => !a.closed && a.currency === n.currency && (!date || !a.openingDate || a.openingDate <= date));
        };
        const initialAccounts = usableAccounts(refundDate);
        openDialog({
          title: '登记退款',
          fields: [
            platformField('amount', '退款金额', 'number', { min: 0.01, max: maxCreditAmount, step: '0.01' }),
            platformField('date', '付款日期', 'date'),
            platformField('accountId', '付款账户', 'select', {
              required: false,
              optionsOf: v => [{ value: '', label: '暂不指定' }, ...usableAccounts(platformStr(v, 'date')).map(a => ({ value: a.id, label: `${a.code} · ${a.name}${a.bankName ? ' · ' + a.bankName : ''}` }))],
            }),
            platformField('reference', '付款凭据'),
          ],
          initialValues: { amount: '', date: refundDate, accountId: initialAccounts.length === 1 ? initialAccounts[0].id : '', reference: '' },
          derive: (key, value, all) => {
            if (key !== 'date') return {};
            const nextUsable = usableAccounts(String(value ?? ''));
            const cur = String(all.accountId ?? '');
            if (cur && nextUsable.some(a => a.id === cur)) return {};
            return { accountId: nextUsable.length === 1 ? nextUsable[0].id : '' };
          },
          submit: v => {
            const rawAmount = String(v.amount ?? '').trim();
            if (!/^\d{1,12}(\.\d{1,2})?$/.test(rawAmount)) throw new Error('退款金额须为大于 0 的有效数字（最多两位小数）');
            const amountMinor = mistMoneyMinor(Number(rawAmount));
            if (!(amountMinor > 0)) throw new Error('退款金额须大于 0');
            const dateVal = platformStr(v, 'date');
            if (!isCalendarDay(dateVal)) throw new Error('付款日期须为有效日期（YYYY-MM-DD）');
            if (dateVal > platformToday()) throw new Error('付款日期不能晚于今日');
            const liveState = stateRef.current ?? w.state;
            const liveCreditRem = liveState ? platformCreditRemaining(liveState, n.id) : maxCreditAmount;
            if (amountMinor > mistMoneyMinor(liveCreditRem)) throw new Error('退款金额不能超过贷项未结清余额');
            const accountId = platformStr(v, 'accountId');
            if (accountId && !usableAccounts(dateVal).some(a => a.id === accountId)) {
              throw new Error('所选付款账户已销户、币种不符或开户日晚于付款日期，请重新选择');
            }
            return runWithRevision({
              type: 'platform.credit.refund',
              payload: {
                creditId: n.id,
                amount: amountMinor / 100,
                date: dateVal,
                reference: platformStr(v, 'reference'),
                ...(accountId ? { accountId } : {}),
              },
            }, openRevision);
          },
        });
      }}>{uiText("登记实际退款")}</Button>}</div></div></Card>;
    })}
    {(w.platform?.claimGoods ?? []).filter(g => g.claimId === claim.id).map(g => { const receipt = w.state?.fulfillment.returnReceipts.find(row => row.id === g.returnReceiptId), returnWh = w.state?.fulfillment.warehouses.find(row => row.id === receipt?.warehouseId), returnWhLabel = returnWh ? ((returnWh.supplierId || returnWh.custodian === 'supplier') && !w.session.hasPermission('suppliers:read') ? uiText('已隐藏') : returnWh.name) : '—', disp = claim.dispositions.find(d => d.id === g.dispositionId), incompatible = !!g.source && !!disp && !allowedClaimReturnDispositions(disp.kind).includes(g.destination as 'Scrap' | 'Repair'), gUnit = uiUnit(g.unit); return <Card key={g.id}><CardHeader title={ui`退回履行 · ${g.quantity} ${gUnit}`.trim()} tools={platformStatus(g.state === 'Ready' && g.destination === 'Repair' ? 'RepairReady' : g.state)} /><div className="mist-card-body">{incompatible && <Banner tone="warn" title={uiText("历史履行记录")}>{uiText("该历史退回去向暂不支持自动完成库存结案，请人工核对处理。")}</Banner>}{g.source ? <><KeyValue items={[{ label: '来源商品', value: maskClaimText(g.source.style) + ' · ' + maskClaimText(g.source.name) }, { label: '计划 / 实收', value: `${g.quantity} / ${g.receivedQuantity ?? 0}${gUnit ? ` ${gUnit}` : ''}` }, ...(w.session.hasPermission('inventory:read') ? [{ label: '退货单', value: <Mono>{receipt?.code ?? uiText('退货单缺失')}</Mono> }, { label: '仓库', value: returnWhLabel }] : [])]} /><div className="mist-row">{inventory && claimWritable && canInventoryView && receipt && <Button onClick={() => w.go('inventory', receipt.id, { section: 'claim:' + claim.id })}>{uiText("退货办理")}</Button>}</div>{w.state && g.destination === 'Repair' && !incompatible && <ClaimRepairWork goods={g} state={w.state} busy={locked} canInspect={domain => claimWritable && w.session.hasPermission('qc:inspect') && w.session.hasPermission(`qc:${domain}_chain:write`)} openEditor={openRepairEditor} command={runSubpanelCommand} />}</> : <Banner title={uiText("历史履行记录")}>{uiText("保留既有签收 / 报废事实；本轮不补造库存流水。")}</Banner>}{g.events.length > 0 && <RecordDisclosure title={uiText('履行记录')}>{g.events.map((event, index) => <p key={index}>{safeBusinessDate(event.at)} · {uiText(platformLabel[event.action as keyof typeof platformLabel] || event.action)} · {maskClaimText(event.basis)}<PlatformSourceFiles ids={event.fileIds} /></p>)}</RecordDisclosure>}</div></Card>; })}
  </>;
  };
  // P2-7：来源发票只列所选订单的有效发票（每个订单一组选项，随订单显示）。
  // openRevision 依赖 ModuleWorkbench 点击「新建」瞬间通过 setEditor(create) 快照当前 spec。
  const currentRevision = readClaimLiveRevision();
  const claimCreateSpec = React.useMemo<ModuleEditorSpec | undefined>(() => {
    if (!can) return undefined;
    const openRevision: RevisionBox = { current: currentRevision };
    const invoicesByOrder = new Map<string, MistInvoice[]>();
    for (const invoice of w.state?.invoices ?? []) {
      if (!isRecognizedMistInvoice(invoice) || !invoice.orderId) continue;
      const list = invoicesByOrder.get(invoice.orderId);
      if (list) list.push(invoice);
      else invoicesByOrder.set(invoice.orderId, [invoice]);
    }
    const orders = (w.state?.orders ?? []).filter(o => invoicesByOrder.has(o.id) && (w.state ? isOrderWritableInScope(o, w.state, claimAccess, meUserId) : true));
    const canReadCustomers = w.session.hasPermission('relations:read');
    return {
      title: '登记客诉案件',
      fields: [
        platformField('orderId', '来源订单', 'select', { options: [{ value: '', label: '请选择' }, ...orders.map(o => ({ value: o.id, label: canReadCustomers && o.customer ? o.code + ' · ' + o.customer : o.code }))] }),
        ...orders.map(o => platformField('invoice:' + o.id, '来源发票', 'select', { options: [{ value: '', label: '请选择' }, ...invoicesByOrder.get(o.id)!.slice().sort((a, b) => a.code.localeCompare(b.code)).map(i => ({ value: i.id, label: i.code }))], when: { key: 'orderId', values: [o.id] } })),
        platformField('problem', '客诉问题', 'textarea'), evidence,
      ],
      initialValues: { orderId: '', ...Object.fromEntries(orders.map(o => ['invoice:' + o.id, ''])), problem: '', fileId: '' },
      submit: v => runWithRevision({ type: 'platform.claim.create', payload: { orderId: platformStr(v, 'orderId'), invoiceId: platformStr(v, 'invoice:' + platformStr(v, 'orderId')), problem: platformStr(v, 'problem'), fileIds: ids(v) } }, openRevision, 'write', workspaceScopeKey, scopeEpochRef.current),
    };
  }, [can, currentRevision, runWithRevision, workspaceScopeKey, w.state, w.state?.invoices, w.state?.invoices.length, w.state?.orders, w.state?.orders.length, claimAccess, meUserId, evidence, locale, englishReady]);
  React.useLayoutEffect(() => {
    const root = hostRef.current;
    if (!root) return;
    const tag = (el: Element | null, key: string, label: string, kind?: string) => {
      if (!el) return;
      if (el.getAttribute('data-ai-guide') !== key) el.setAttribute('data-ai-guide', key);
      if (el.getAttribute('data-ai-guide-label') !== label) el.setAttribute('data-ai-guide-label', label);
      if (kind && el.getAttribute('data-ai-guide-kind') !== kind) el.setAttribute('data-ai-guide-kind', kind);
    };
    const sync = () => {
      if (root.querySelector('.mist-wizard')) return;
      const searchEl = root.querySelector('.mist-toolbar .mist-search');
      if (searchEl) {
        tag(root.querySelector('.mist-page-head-acts button[data-variant="primary"]'), 'claims.create', uiText('登记客诉案件'));
        tag(root.querySelector('.mist-page-head-acts button:not([data-variant="primary"])'), 'claims.export', uiText('导出'));
        tag(searchEl, 'claims.search', uiText('搜索售后索赔'), 'input');
      }
    };
    sync();
    if (typeof MutationObserver === 'undefined') return;
    let observer: MutationObserver;
    const attach = () => {
      observer.disconnect();
      observer.observe(root, { childList: true });
      const pageEl = root.querySelector('.mist-page');
      if (pageEl) observer.observe(pageEl, { childList: true });
      const headEl = root.querySelector('.mist-page-head');
      if (headEl) observer.observe(headEl, { childList: true });
      const actsEl = root.querySelector('.mist-page-head-acts');
      if (actsEl) observer.observe(actsEl, { childList: true });
      const toolbarEl = root.querySelector('.mist-toolbar');
      if (toolbarEl) observer.observe(toolbarEl, { childList: true });
    };
    observer = new MutationObserver(() => {
      sync();
      attach();
    });
    attach();
    return () => observer.disconnect();
  }, [locale, englishReady, can, editor]);
  const visibleEditor = editor && (isPermAllowed(editorPerm ?? editorPermRef.current) || ownSubmitRef.current) ? editor : null;
  if (visibleEditor && !forceDialog && visibleEditor.fields.length > 3) return <ModuleEditorPage spec={visibleEditor} onClose={closeEditor} />;
  return <>
    <div ref={hostRef} style={{ display: 'contents' }}><ModuleWorkbench
      title="售后索赔"
      rows={rows}
      searchText={row => JSON.stringify([row.code, stripClaimSearch(row.problem), platformLabel[row.state]])}
      columns={[
        { key: 'code', header: '案件', render: row => <Mono>{row.code}</Mono> },
        { key: 'problem', header: '客诉问题', width: 'minmax(180px, 1.8fr)', render: row => { const text = maskClaimText(row.problem); return <span title={text} style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-word' }}>{text}</span>; } },
        { key: 'count', header: '处置', render: row => ui`${row.dispositions.length} 条` },
        { key: 'state', header: '状态', render: row => platformStatus(row.state) },
      ]}
      create={claimCreateSpec}
      detail={detail}
      rowActions={[
        { label: '新增处置', disabled: row => !can || !isClaimOrderWritable(row.orderId) || ['Cancelled', 'Closed'].includes(row.state), disabledReason: row => !can ? '没有售后写权限' : !isClaimOrderWritable(row.orderId) ? '不在可写范围' : ['Cancelled', 'Closed'].includes(row.state) ? '案件已结束' : undefined, run: row => newDisposition(row) },
        { label: '关闭已结清案件', disabled: row => !can || !isClaimOrderWritable(row.orderId) || row.state !== 'Processing', disabledReason: row => !can ? '没有售后写权限' : !isClaimOrderWritable(row.orderId) ? '不在可写范围' : row.state !== 'Processing' ? '仅处理中案件可关闭' : undefined, run: row => { const openRevision = captureRevBox(); openDialog({ title: ui`关闭案件 ${row.code}`, submitLabel: '关闭已结清案件', fields: [], initialValues: {}, submit: () => runWithRevision({ type: 'platform.claim.close', payload: { id: row.id } }, openRevision) }, 'write'); } },
        { label: '撤销案件', disabled: row => !can || !isClaimOrderWritable(row.orderId) || ['Cancelled', 'Closed'].includes(row.state), disabledReason: row => !can ? '没有售后写权限' : !isClaimOrderWritable(row.orderId) ? '不在可写范围' : ['Cancelled', 'Closed'].includes(row.state) ? '案件已结束' : undefined, run: row => { const openRevision = captureRevBox(); openDialog({ title: '撤销客诉案件', fields: [platformField('reason', '撤销原因', 'textarea')], initialValues: { reason: '' }, submit: v => runWithRevision({ type: 'platform.claim.cancel', payload: { id: row.id, reason: platformStr(v, 'reason') } }, openRevision) }, 'write'); } },
      ]}
      exportRows={(filtered = rows) => downloadModuleCsv('客诉案件.csv', ['案件', '问题', '状态', '处置条数', '登记时间'], filtered.map(row => [row.code, maskClaimText(row.problem), platformLabel[row.state] ?? row.state, row.dispositions.length, row.createdAt]))}
    /></div>
    <ModuleEditorDialog spec={visibleEditor} onClose={closeEditor} />
  </>;
}
