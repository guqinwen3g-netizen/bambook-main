import { businessInputValue } from '../../runtime/businessClock';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow,businessToday} from '../../runtime/businessClock';
/** Shared fulfillment page helpers: exact sources, files, positions and editor plumbing. */
import React from 'react';
import { Download } from 'lucide-react';
import { View } from '../../../../../types';
import { Banner, Button, DataTable, Pill, TextLink, Timeline, UploadZone, type Tone } from '../../../../../components/mist';
import type { MistState, MistFile, MistCommand } from '../../../../../server/src/shared/mistWorkspace';
import type { FulfillmentCustoms, FulfillmentDocument, FulfillmentSource, FulfillmentSampleSource, FulfillmentSample, FulfillmentShipment, FulfillmentStock, StockRoll } from '../../../../../server/src/shared/mistFulfillment';
import { fulfillmentBranchCode, fulfillmentPositions, fulfillmentSourceLabel, fulfillmentSourceObjectTitle } from '../../../../../server/src/shared/mistFulfillment';
import { useMistWorkspace } from '../../runtime/workspace';
import * as mistAuth from '../../runtime/auth';
import { useUploadRecoveryClaim } from '../../runtime/errorPresentation';
import { Nav, useNav } from '../../nav';
import { useRouteDraft, useRouteScope } from './useRouteDraft';
import { ModuleEditorDialog, ModuleEditorPage, downloadModuleCsv, type ModuleEditorSpec, type ModuleField, type ModuleValues } from './ModuleWorkbench';
import { FileName } from '../../runtime/files';
import { businessWhen } from './pageKit';
import { FailureNotice } from '../../runtime/FailureNotice';
import { visibleEntityEvents } from '../../runtime/eventVisibility';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
export const documentTypeLabel = (type: FulfillmentDocument['type']) => type === 'OTHER' ? uiText('其他') : type;
export const today = businessToday;
export const localNow = () => businessInputValue();
export const CUSTOMS_LABEL: Record<FulfillmentCustoms['status'], string> = { draft: '未申报', submitted: '已申报', cleared: '已放行' };
export const CUSTOMS_TONE: Record<FulfillmentCustoms['status'], Tone> = { draft: 'warn', submitted: 'accent', cleared: 'ok' };
export function documentStatus(d: FulfillmentDocument): { label: string; tone: Tone } {
  if (d.status === 'void') return { label: '已作废', tone: 'neutral' };
  if (d.status === 'issued') return d.externalIssue ? { label: '外部原件已归档', tone: 'ok' } : { label: '已签发', tone: 'ok' };
  return { label: '草稿', tone: 'warn' };
}
export const status: Record<string, string> = { draft: '草稿', pending: '待审批', approved: '已批准', rejected: '已退回', preparing: '单证处理中', ready: '待实际出运', departed: '已出运', cancelled: '已取消', submitted: CUSTOMS_LABEL.submitted, cleared: CUSTOMS_LABEL.cleared, issued: '已签发', void: '已作废', working: '处理中', reported: '报告已回传', blocked: '质量阻断', awaiting_business: '待业务恢复' };
export const pill = (s: string) => <Pill tone={['approved', 'issued', 'cleared', 'departed', 'reported'].includes(s) ? 'ok' : ['rejected', 'blocked', 'void'].includes(s) ? 'bad' : ['pending', 'awaiting_business'].includes(s) ? 'warn' : 'neutral'}>{uiText(status[s] || s)}</Pill>;
export const field = (key: string, label: string, type: ModuleField['type'] = 'text', required = true, options?: ModuleField['options']): ModuleField => ({ key, label, type, required, ...(type === 'number' ? { min: 0, step: '0.0001' } : {}), ...(options ? { options } : {}) });
export const choices = (values: string[]) => values.map(value => ({ value, label: value }));
/** 常用选项字段（见 runtime/tradeOptions）：strict 时只能选列表内的值，否则可手动填写。 */
export const choiceField = (key: string, label: string, options: ModuleField['options'], required = true, strict = false): ModuleField => ({ key, label, type: 'choice', required, options, ...(strict ? { strict } : {}) });
export const emptyOption = { value: '', label: '请选择' };
export const text = (v: ModuleValues, key: string) => String(v[key] ?? '');
export const number = (v: ModuleValues, key: string) => Number(v[key]);
/** Packing list as typed or pasted from a spreadsheet: one roll per line, "roll quantity [kg]" split by spaces, tabs or commas. */
export function parseRolls(raw: string): StockRoll[] | undefined {
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) return undefined;
  return lines.map((line, i) => {
    const [roll, rawQty, rawWeight, ...rest] = line.split(/[\s,，\t]+/);
    const clean = (s: string) => s.replace(/(?:kg|kgs|公斤|米|码|m|yd|yds)$/i, '');
    const q = Number(rawQty ? clean(rawQty) : NaN), w = rawWeight === undefined ? undefined : Number(clean(rawWeight));
    if (!roll || !Number.isFinite(q) || q <= 0 || rest.length || (w !== undefined && (!Number.isFinite(w) || w <= 0))) throw new Error(`码单第 ${i + 1} 行格式无效`);
    return { roll, quantity: q, ...(w !== undefined ? { weightKg: w } : {}) };
  });
}
/** A delivery target select holds a production branch id, or `contract:<id>` for an intermediate fabric processing contract. */
export const deliveryTargetPayload = (value: string): { targetProductionId: string } | { targetPurchaseId: string } => value.startsWith('contract:') ? { targetPurchaseId: value.slice('contract:'.length) } : { targetProductionId: value };
export function useEditor() { const [spec, set] = useRouteDraft<ModuleEditorSpec | null>(null); return { open: set, view: spec ? (spec.fields.length > 3 ? <ModuleEditorPage spec={spec} onClose={() => set(null)}/> : <ModuleEditorDialog spec={spec} onClose={() => set(null)}/>) : null, spec }; }
function orderLineDistinguishers(line: MistState['orderLines'][number] | undefined): string[] {
  if (!line) return [];
  const extra = line as { due?: string; note?: string };
  const due = typeof extra.due === 'string' ? extra.due.trim() : '';
  const note = typeof extra.note === 'string' ? extra.note.trim().replace(/^[\s·]+|[\s·]+$/g, '') : '';
  const shortNote = note
    ? (note.length > 24 ? `${note.slice(0, 24).replace(/[\s·]+$/g, '')}…` : note)
    : '';
  return [
    due ? ui`交期 ${due}` : '',
    shortNote,
  ].filter(Boolean);
}
export function productionOptionLabel(s: MistState, p: MistState['productions'][number], canReadSuppliers = true, canReadCustomers = true): string {
  const hidden = collectHiddenTextTokens(s, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(s, canReadCustomers, canReadSuppliers).hiddenTerms);
  const maskText = (raw: string) => (hidden.length ? replaceHiddenCounterpartyNames(raw, hidden) : raw);
  const objectTitle = maskText(fulfillmentSourceObjectTitle(s, { kind: 'orderLine', orderId: p.orderId, lineId: p.lineId, productionId: p.id }));
  const branchCode = fulfillmentBranchCode(s, p.id);
  const line = s.orderLines.find(row => row.id === p.lineId);
  const factoryPart = canReadSuppliers && p.factory && p.factory !== '已隐藏' ? maskText(p.factory) : '';
  return [objectTitle, branchCode, factoryPart, ...orderLineDistinguishers(line).map(maskText)].filter(Boolean).join(' · ');
}
export function sourceOptions(s: MistState | null, versions = true, canReadSuppliers = true, canReadCustomers = true) {
  const hidden = collectHiddenTextTokens(s, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(s, canReadCustomers, canReadSuppliers).hiddenTerms);
  const maskText = (raw?: string | null) => (raw && hidden.length ? replaceHiddenCounterpartyNames(raw, hidden) : raw || '');
  return [
    emptyOption,
    ...(versions ? s?.versions.filter(v => v.returnedAt).map(v => ({ value: 'version:' + v.id, label: [s.devs.find(d => d.id === v.devId)?.code, v.label, canReadSuppliers && v.factory && v.factory !== '已隐藏' ? maskText(v.factory) : ''].filter(Boolean).join(' · ') })) || [] : []),
    ...(s?.orderLines.map(l => ({ value: 'line:' + l.id, label: [s.orders.find(o => o.id === l.orderId)?.code, maskText(l.style), maskText(l.name), ...orderLineDistinguishers(l).map(maskText)].filter(Boolean).join(' · ') })) || []),
    ...(s?.productions.filter(p => !p.closed).map(p => ({ value: 'production:' + p.id, label: productionOptionLabel(s, p, canReadSuppliers, canReadCustomers) })) || []),
  ];
}
export function parseSource(s: MistState, value: string): Exclude<FulfillmentSource, {
    kind: 'manual';
}> { const [type, id] = value.split(':'); if (type === 'version') {
    const v = s.versions.find(v => v.id === id);
    if (v)
        return { kind: 'version', devId: v.devId, versionId: v.id };
} if (type === 'line') {
    const l = s.orderLines.find(l => l.id === id);
    if (l)
        return { kind: 'orderLine', orderId: l.orderId, lineId: l.id };
} if (type === 'production') {
    const p = s.productions.find(p => p.id === id);
    if (p)
        return { kind: 'orderLine', orderId: p.orderId, lineId: p.lineId, productionId: p.id };
} throw new Error('请重新选择本公司的准确来源'); }
export function sourceValue(source: FulfillmentSource) { return source.kind === 'version' ? 'version:' + source.versionId : source.kind === 'orderLine' ? source.productionId ? 'production:' + source.productionId : 'line:' + source.lineId : 'manual'; }
function useSafeOptionalMistSession() {
  if (Object.prototype.hasOwnProperty.call(mistAuth, 'useOptionalMistSession')) {
    return mistAuth.useOptionalMistSession();
  }
  if (Object.prototype.hasOwnProperty.call(mistAuth, 'useMistSession')) {
    return mistAuth.useMistSession();
  }
  return null;
}

export function SourceLink({ source,sampleId }: {
    source: FulfillmentSampleSource;sampleId?:string;
}) { const { state } = useMistWorkspace(), { go } = useNav(), session = useSafeOptionalMistSession();
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskText = (raw: string) => (hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : raw);
  if (!state) return null;
  if (source.kind === 'manual') return <span>{maskText(source.description)}</span>;
  const targetView = source.kind === 'orderLine' ? View.Orders : View.Development;
  const canOpen = !session?.canAccessView || session.canAccessView(targetView);
  const label = maskText(fulfillmentSourceLabel(state, source));
  if (!canOpen) return <span>{label}</span>;
  if(source.kind==='developmentIncoming')return <TextLink onClick={()=>go('development/detail',source.devId,{section:sampleId?'incoming:'+sampleId:'incoming-receipt:'+source.receiptId})}>{label}</TextLink>; return <TextLink onClick={() => source.kind === 'version' ? go('development/detail', source.devId, { versionId: source.versionId }) : go('orders/detail', source.orderId, { orderLineId: source.lineId, productionId: source.productionId })}>{label}</TextLink>; }
export function shipmentReturnTarget(state:MistState|null,shipment:FulfillmentShipment){
    const orderIds=new Set(shipment.lines.map(line=>line.orderId));
    const order=state?.orders.find(order=>orderIds.size===1&&orderIds.has(order.id)&&order.customerId===shipment.customerId);
    return order?{section:'order:'+order.id,customerId:order.customerId,detail:'full' as const}:{customerId:shipment.customerId,detail:'full' as const};
}
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const maxValidRevision = (...values: unknown[]): number | undefined => {
  let best: number | undefined;
  for (const v of values) {
    const rev = validRevision(v);
    if (rev !== undefined && (best === undefined || rev > best)) best = rev;
  }
  return best;
};
const isRevisionConflict = (err: unknown): boolean =>
  Boolean(err && typeof err === 'object' && ((err as { code?: unknown }).code === 'REVISION_CONFLICT' || (err as { status?: unknown }).status === 409));
type RecordUploadStepState = { workspaceId: string; baseRevision: number | undefined; steps: number };
let activeRecordUploadFrame: RecordUploadStepState | null = null;
const recordUploadStepByWs = new Map<string, RecordUploadStepState>();
function getTrackedRecordUpload(workspaceId: string): RecordUploadStepState | undefined {
  if (activeRecordUploadFrame && activeRecordUploadFrame.workspaceId === workspaceId) {
    return activeRecordUploadFrame;
  }
  return recordUploadStepByWs.get(workspaceId);
}
function setTrackedRecordUpload(workspaceId: string, state: { baseRevision: number | undefined; steps: number }): void {
  recordUploadStepByWs.set(workspaceId, { workspaceId, ...state });
}
function clearTrackedRecordUpload(workspaceId: string): void {
  if (activeRecordUploadFrame?.workspaceId === workspaceId) activeRecordUploadFrame = null;
  recordUploadStepByWs.delete(workspaceId);
}

export type RecordAttachmentRun = (command:MistCommand,options?:{expectedRevision?:number})=>Promise<unknown>;
/** Merge only this upload's IDs into the same committed source snapshot used for the write. */
export function useRecordAttachment(execute?:RecordAttachmentRun){
  const workspace=useMistWorkspace(),scope=useRouteScope();
  const workspaceId = workspace.workspace?.id ?? '';
  const activeWorkspaceIdRef = React.useRef(workspaceId);
  activeWorkspaceIdRef.current = workspaceId;
  const source=React.useRef({state:workspace.state,revision:workspace.workspace?.revision});
  React.useLayoutEffect(()=>{source.current={state:workspace.state,revision:workspace.workspace?.revision};},[workspace.state,workspace.workspace?.revision]);
  return async function attach<T extends {fileIds?:string[]}>(resolve:(state:MistState)=>T|undefined,command:(record:T,fileIds:string[],state:MistState)=>MistCommand,addedIds:string[]){
    if(!scope.isCurrent())throw new Error('页面目标已变更，请重新打开后关联附件');
    const boundWsId = workspaceId;
    const checked=source.current;
    if(!checked.state||!Number.isSafeInteger(checked.revision))throw new Error('业务资料尚未就绪，请稍后重试');
    const record=resolve(checked.state);
    if(!record)throw new Error('记录已变化，请重新打开后关联附件');
    if(addedIds.some(id=>typeof id!=='string'||!id))throw new Error('附件回执缺少文件，请核对原上传');
    const added=[...new Set(addedIds)].filter(id=>!record.fileIds?.includes(id));
    if(!added.length)return;
    const fileIds=[...new Set([...(record.fileIds||[]),...added])];
    const tracked = getTrackedRecordUpload(boundWsId);
    const baseRev = validRevision(tracked?.baseRevision ?? checked.revision);
    const liveRev = maxValidRevision(workspace.getLiveRevision?.(), workspace.workspace?.revision);
    const expectedRevision =
      baseRev !== undefined && tracked && tracked.steps > 0 && liveRev === baseRev + tracked.steps
        ? liveRev
        : (baseRev ?? checked.revision);
    try {
      const res = await (execute||workspace.run)(command(record,fileIds,checked.state),{expectedRevision});
      if (scope.isCurrent() && activeWorkspaceIdRef.current === boundWsId) {
        const postRev = validRevision((res as { revision?: unknown } | undefined)?.revision) ?? maxValidRevision(workspace.getLiveRevision?.(), workspace.workspace?.revision);
        if (postRev !== undefined) source.current = { state: source.current.state, revision: postRev };
      }
      return res;
    } catch (err) {
      if (isRevisionConflict(err) && scope.isCurrent() && activeWorkspaceIdRef.current === boundWsId) {
        const refreshed = maxValidRevision(workspace.getLiveRevision?.(), workspace.workspace?.revision);
        if (refreshed !== undefined) source.current = { state: workspace.state ?? source.current.state, revision: refreshed };
      }
      throw err;
    }
  };
}

const UPLOADING_WAIT_MSG = '正在上传附件，请稍候再试';

/** Recover only uploads initiated on the current record. A confirmed association clears its draft. */
export function useRecordFileUpload(ids:string[], onAttach?: (addedIds:string[])=>Promise<unknown>, onUploaded?: () => void) {
  const { workspace, uploadFile, recover, pending, saving, getLiveRevision } = useMistWorkspace();
  const workspaceId = workspace?.id ?? '';
  const scope=useRouteScope();
  const [failure, setFailure] = useRouteDraft(''), [busy, setBusy] = React.useState(false), [staged, setStaged] = useRouteDraft<MistFile[]>([]);
  // 本记录发起、回执丢失的上传；只在同一记录页内核对后关联，换页即不再自动关联。
  const [lost, setLost] = useRouteDraft('');
  const prevScopeRef = React.useRef({ workspaceId, version: scope.version });
  const workspaceIdRef = React.useRef(workspaceId);
  workspaceIdRef.current = workspaceId;
  const busyRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const opEpochRef = React.useRef(0);
  const baseRevisionRef = React.useRef<number | undefined>(undefined);
  const selfUploadStepsRef = React.useRef(0);
  const readLiveRevision = () => maxValidRevision(getLiveRevision?.(), workspace?.revision);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opEpochRef.current += 1;
      busyRef.current = false;
      clearTrackedRecordUpload(workspaceIdRef.current);
    };
  }, []);
  React.useEffect(() => {
    const prev = prevScopeRef.current;
    if (prev.workspaceId === workspaceId && prev.version === scope.version) return;
    clearTrackedRecordUpload(prev.workspaceId);
    const isColdHydrate = prev.workspaceId === '' && workspaceId !== '' && prev.version === scope.version;
    prevScopeRef.current = { workspaceId, version: scope.version };
    if (isColdHydrate) return;
    opEpochRef.current += 1;
    busyRef.current = false;
    baseRevisionRef.current = undefined;
    selfUploadStepsRef.current = 0;
    setBusy(false);
    setStaged([]);
    setFailure('');
    setLost('');
  }, [workspaceId, scope.version, setStaged, setFailure, setLost]);
  const isOpCurrent = (epoch: number, startWorkspaceId: string) =>
    mountedRef.current && opEpochRef.current === epoch && workspaceIdRef.current === startWorkspaceId && scope.isCurrent();
  const owned = !!lost && pending?.kind === 'upload' && pending.requestId === lost;
  useUploadRecoveryClaim(owned ? lost : null);
  // A shell-level receipt recovery can confirm association after this widget saw a lost reply.
  React.useEffect(()=>{
    if(scope.isCurrent()&&workspaceIdRef.current===workspaceId&&!busy&&!pending&&staged.length&&staged.every(file=>ids.includes(file.id))){setFailure('');setStaged([]);}
  },[busy,pending,staged,ids,workspaceId,scope.isCurrent]);
  const attach = async (added: MistFile[], epoch: number, startWorkspaceId: string) => {
    if (!isOpCurrent(epoch, startWorkspaceId)) throw new Error('页面目标已变更，请重新打开后关联附件');
    setStaged(added);
    if (!onAttach) throw new Error('当前记录不能关联附件，请重新打开后核对');
    const frame: RecordUploadStepState = { workspaceId: startWorkspaceId, baseRevision: baseRevisionRef.current, steps: selfUploadStepsRef.current };
    setTrackedRecordUpload(startWorkspaceId, frame);
    activeRecordUploadFrame = frame;
    let attachPromise: Promise<unknown>;
    try {
      attachPromise = onAttach([...new Set(added.map(f => f.id))]);
    } finally {
      if (activeRecordUploadFrame === frame) activeRecordUploadFrame = null;
    }
    try {
      await attachPromise;
      if (isOpCurrent(epoch, startWorkspaceId)) {
        selfUploadStepsRef.current = 0;
        baseRevisionRef.current = readLiveRevision();
        clearTrackedRecordUpload(startWorkspaceId);
        setStaged([]);
      }
    } catch (err) {
      if (isRevisionConflict(err) && isOpCurrent(epoch, startWorkspaceId)) {
        selfUploadStepsRef.current = 0;
        baseRevisionRef.current = readLiveRevision();
        clearTrackedRecordUpload(startWorkspaceId);
      }
      throw err;
    }
  };
  const add = async (files: File[]) => {
    if (busyRef.current) {
      if (mountedRef.current && scope.isCurrent()) setFailure(UPLOADING_WAIT_MSG);
      return;
    }
    const epoch = opEpochRef.current;
    const startWorkspaceId = workspaceId;
    if (selfUploadStepsRef.current === 0) {
      baseRevisionRef.current = readLiveRevision();
    }
    busyRef.current = true;
    setBusy(true); setFailure('');
    const added = [...staged];
    try {
      for (const file of files) {
        const uploaded = await uploadFile(file);
        if (!isOpCurrent(epoch, startWorkspaceId)) return;
        selfUploadStepsRef.current += 1;
        setTrackedRecordUpload(startWorkspaceId, {
          baseRevision: baseRevisionRef.current,
          steps: selfUploadStepsRef.current,
        });
        onUploaded?.();
        added.push(uploaded);
        setStaged([...added]);
      }
      if (!isOpCurrent(epoch, startWorkspaceId)) return;
      setLost(''); await attach(added, epoch, startWorkspaceId);
      if (isOpCurrent(epoch, startWorkspaceId)) setFailure(current => current === UPLOADING_WAIT_MSG ? '' : current);
    } catch (e) {
      if (isOpCurrent(epoch, startWorkspaceId)) {
        setFailure(e instanceof Error ? e.message : '附件保存失败');
        if (!isRevisionConflict(e)) setLost(current => current || 'pending');
      }
    } finally {
      if (opEpochRef.current === epoch) {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  };
  // 上传失败后待核对记录才落定：把本组件刚触发的那一笔认领下来。
  React.useEffect(() => { if (lost === 'pending' && pending?.kind === 'upload') setLost(pending.requestId); else if (lost === 'pending' && !saving) setLost(''); }, [lost, pending, saving]);
  const verify = async () => {
    if (busyRef.current) {
      if (mountedRef.current && scope.isCurrent()) setFailure(UPLOADING_WAIT_MSG);
      return;
    }
    const epoch = opEpochRef.current;
    const startWorkspaceId = workspaceId;
    if (selfUploadStepsRef.current === 0) {
      baseRevisionRef.current = readLiveRevision();
    }
    busyRef.current = true;
    setBusy(true); setFailure('');
    try {
      const receipt = await recover(), id = receipt?.result.fileId || receipt?.result.id;
      if (!isOpCurrent(epoch, startWorkspaceId)) return;
      setLost('');
      if(typeof id!=='string'||!id)throw new Error('附件回执缺少文件，请核对原上传');
      selfUploadStepsRef.current += 1;
      setTrackedRecordUpload(startWorkspaceId, {
        baseRevision: baseRevisionRef.current,
        steps: selfUploadStepsRef.current,
      });
      onUploaded?.();
      await attach([...staged, { id } as MistFile], epoch, startWorkspaceId);
      if (isOpCurrent(epoch, startWorkspaceId)) setFailure(current => current === UPLOADING_WAIT_MSG ? '' : current);
    } catch (e) {
      if (isOpCurrent(epoch, startWorkspaceId)) {
        setFailure(e instanceof Error && 'status' in e && (e as { status: number }).status === 404 ? '服务器未收到原附件，请重新选择同一附件' : e instanceof Error ? e.message : '核对未完成');
      }
    } finally {
      if (opEpochRef.current === epoch) {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  };
  const clearStaged=()=>{selfUploadStepsRef.current=0;baseRevisionRef.current=readLiveRevision();clearTrackedRecordUpload(workspaceId);setStaged([]);setFailure('');};
  return { failure, setFailure, busy, staged, owned, add, verify, clearStaged };
}

export function RecordFiles({ ids, onAttach, onPrint }: {
    ids: string[];
    /** Newly uploaded/recovered IDs only; the owner merges against its current record. */
    onAttach?: (addedIds: string[]) => Promise<unknown>;
    onPrint?: (file: MistFile) => void;
}) {
  useInterfaceLanguage();
  const { state, downloadFile, pending, pendingCreate, saving } = useMistWorkspace();
  const session = useSafeOptionalMistSession();
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const formatFileName = React.useCallback(
    (name: string) => hiddenNames.length ? replaceHiddenCounterpartyNames(name, hiddenNames) : name,
    [hiddenNames],
  );
  const { failure, setFailure, busy, staged, owned, add, verify } = useRecordFileUpload(ids, onAttach);
  const unavailable = state ? [...new Set(ids)].filter(id => !state.files.some(file => file.id === id)).length : 0;
  return <div className="mist-section">
    {owned && !saving && <Banner tone="warn" title={uiText("附件上传结果待核对")} actions={<Button disabled={busy} onClick={() => void verify()}>{uiText("核对并关联")}</Button>}>{uiText(failure || '核对后关联到本记录，不会重复上传。')}</Banner>}
    {failure && !owned && <FailureNotice title={"附件未完成保存"} detail={failure} />}
    {unavailable > 0 && <Pill tone="neutral">{ui`${unavailable}份附件不可读`}</Pill>}
    {ids.map(id => { const f = state?.files.find(f => f.id === id); const maskedName = f ? formatFileName(f.name) : ''; const safeFile = f ? { ...f, name: maskedName } : null; return f && safeFile ? <div className="mist-row" key={id}><FileName file={f} files={ids.map(x => state?.files.find(y => y.id === x))} formatName={formatFileName} /><TextLink icon={Download} onClick={() => void downloadFile(safeFile).catch(e => setFailure(String(e)))}>{uiText("下载")}</TextLink>{onPrint&&f.mimeType==='application/pdf'&&<TextLink aria-label={ui`打印 ${maskedName}`} onClick={()=>onPrint(safeFile)}>{uiText("打印")}</TextLink>}</div> : null; })}
    {onAttach && <UploadZone disabled={busy || saving || !!pendingCreate || (!!pending && !owned)} onFiles={files => { if (!busy && !saving && !pendingCreate && (!pending || owned)) void add(files); }}/>}
    {!!staged.length && <Button disabled={busy || saving || !!pending || !!pendingCreate || !onAttach} onClick={() => void add([])}>{uiText("重试关联已上传附件")}</Button>}
  </div>;
}
/** 表单草稿附件：上传新文件或移除，变化只写回草稿 ids，随表单一并提交。 */
export function DraftFiles({ ids, onChange, onBusyChange, onFilesUploaded, disabled, hint = '上传报价单、邮件截图等原始凭据', max = 20 }: { ids: string[]; onChange: (ids: string[]) => void; onBusyChange?: (busy: boolean) => void; onFilesUploaded?: (addedCount: number) => void; disabled?: boolean; hint?: string; max?: number }) {
    useInterfaceLanguage();
    const { state, workspace, uploadFile, downloadFile, saving, pending, pendingCreate } = useMistWorkspace();
    const session = useSafeOptionalMistSession();
    const nav = React.useContext(Nav);
    const routeKey = nav ? JSON.stringify(nav.route) : '';
    const scopeKey = `${session?.sessionKey ?? ''}\0${session?.user?.id ?? ''}\0${workspace?.id ?? ''}:${routeKey}`;
    const scopeKeyRef = React.useRef(scopeKey);
    const mountedRef = React.useRef(true);
    const busyRef = React.useRef(false);
    const opEpochRef = React.useRef(0);
    const idsRef = React.useRef(ids);
    idsRef.current = ids;
    const [failure, setFailure] = React.useState(''), [busy, setBusy] = React.useState(false);
    const onBusyChangeRef = React.useRef(onBusyChange);
    onBusyChangeRef.current = onBusyChange;
    const onFilesUploadedRef = React.useRef(onFilesUploaded);
    onFilesUploadedRef.current = onFilesUploaded;
    React.useEffect(() => {
      mountedRef.current = true;
      return () => {
        const wasBusy = busyRef.current;
        mountedRef.current = false;
        opEpochRef.current += 1;
        busyRef.current = false;
        if (wasBusy) onBusyChangeRef.current?.(false);
      };
    }, []);
    React.useEffect(() => {
      if (scopeKeyRef.current === scopeKey) return;
      scopeKeyRef.current = scopeKey;
      opEpochRef.current += 1;
      busyRef.current = false;
      setBusy(false);
      setFailure('');
      onBusyChangeRef.current?.(false);
    }, [scopeKey]);
    const isCurrent = (epoch: number) => mountedRef.current && opEpochRef.current === epoch;
    const lockedByWorkspace = Boolean(saving || pending || pendingCreate);
    const zoneDisabled = Boolean(disabled || lockedByWorkspace);
    const removeDisabled = Boolean(disabled || busy || lockedByWorkspace);
    const add = async (files: File[]) => {
      if (busyRef.current) {
        if (mountedRef.current) setFailure(UPLOADING_WAIT_MSG);
        return;
      }
      if (zoneDisabled) return;
      if (idsRef.current.length + files.length > max) { setFailure(`附件不得超过 ${max} 个`); return; }
      const epoch = opEpochRef.current;
      busyRef.current = true;
      setBusy(true); onBusyChange?.(true); setFailure('');
      const added: string[] = [];
      let stale = false;
      try {
        for (const file of files) {
          const uploaded = await uploadFile(file);
          if (!isCurrent(epoch)) { stale = true; return; }
          added.push(uploaded.id);
        }
        if (isCurrent(epoch)) setFailure(current => current === UPLOADING_WAIT_MSG ? '' : current);
      } catch (e) {
        if (isCurrent(epoch)) setFailure(e instanceof Error ? e.message : '附件上传失败');
        else stale = true;
      } finally {
        if (opEpochRef.current === epoch) {
          busyRef.current = false;
          if (mountedRef.current) {
            setBusy(false);
            onBusyChangeRef.current?.(false);
          }
        }
        if (!stale && isCurrent(epoch) && added.length) {
          onFilesUploadedRef.current?.(added.length);
          onChange([...new Set([...idsRef.current, ...added])]);
        }
      }
    };
    const canReadCustomers = !session || session.hasPermission('relations:read');
    const canReadSuppliers = !session || session.hasPermission('suppliers:read');
    const hiddenDraftNames = React.useMemo(
      () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
      [state, canReadCustomers, canReadSuppliers],
    );
    const maskDraftFileName = React.useCallback(
      (name: string) => (hiddenDraftNames.length ? replaceHiddenCounterpartyNames(name, hiddenDraftNames) : name),
      [hiddenDraftNames],
    );
    return <div className="mist-col" style={{ gap: 6 }}>{failure && <FailureNotice title={"附件未上传"} detail={failure} />}
        {ids.map(id => { const f = state?.files.find(file => file.id === id); const safeFile = f ? { ...f, name: maskDraftFileName(f.name) } : null; return <div className="mist-row" key={id}>{f ? <FileName file={f} files={ids.map(x => state?.files.find(y => y.id === x))} formatName={maskDraftFileName} /> : <span>{uiText("附件已不可见")}</span>}{safeFile && <TextLink icon={Download} onClick={() => void downloadFile(safeFile).catch(e => setFailure(String(e)))}>{uiText("下载")}</TextLink>}{!removeDisabled && <TextLink onClick={() => onChange(idsRef.current.filter(x => x !== id))}>{uiText("移除")}</TextLink>}</div>; })}
        {!disabled && <UploadZone disabled={zoneDisabled} hint={uiText(busy ? '正在上传…' : hint)} onFiles={files => { if (!zoneDisabled) void add(files); }} />}</div>;
}
const CUSTOMS_EVENT_STATUS: Record<string, string> = {
  draft: '报关资料已保存',
  '草稿': '报关资料已保存',
  submitted: '已登记申报',
  '已申报': '已登记申报',
  cleared: '已登记放行',
  '已清关': '已登记放行',
  '已放行': '已登记放行',
};
export function Events({ entity, id }: {
    entity: string | string[];
    id: string;
}) {
    useInterfaceLanguage();
    const { state } = useMistWorkspace();
    const session = mistAuth.useOptionalMistSession?.();
    const canReadCustomers = !session || session.hasPermission('relations:read');
    const canReadSuppliers = !session || session.hasPermission('suppliers:read');
    const types = Array.isArray(entity) ? entity : [entity];
    const events = visibleEntityEvents(
        state,
        e => types.includes(e.entityType) && e.entityId === id,
        { canReadCustomers, canReadSuppliers },
    );
    return <Timeline events={events.map(e => ({ who: e.actor, when: businessWhen(e.at), text: uiText(e.text.replace(/^登记外部报关事实：(draft|submitted|cleared|草稿|已申报|已清关|已放行)$/,(_,status:string)=>CUSTOMS_EVENT_STATUS[status]||status)) }))}/>;
}
export function PositionSummary({ row, formatLocation }: { row: FulfillmentSample | FulfillmentStock; formatLocation?: (location: string) => string }) {
    useInterfaceLanguage();
    const positions = fulfillmentPositions(row);
    if (positions.length < 2) return null;
    return <DataTable ariaLabel={uiText("实际位置余额")} rows={positions} rowKey={position => position.location} columns={[
        { key: 'location', header: '实际位置', render: position => (formatLocation ? formatLocation(position.location) : position.location) || uiText('位置未记录') },
        { key: 'available', header: '可用数量', align: 'right', render: position => `${position.available} ${uiUnit(row.unit)}` },
    ]}/>;
}
export function exportRecords(name: string, headers: string[], rows: unknown[][]) { downloadModuleCsv(name + '.csv', headers, rows); }
