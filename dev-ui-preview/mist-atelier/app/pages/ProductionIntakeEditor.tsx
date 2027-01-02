import {useEditorStepFocus} from '../runtime/editorFocus';
import React from 'react';
import { BackLink, Banner, Button, Card, Checkbox, Field, FormFooter, FormGrid, FormSection, KeyValue, MistPage, PageHeader, Select, TextArea, TextInput, VerticalSteps, useToast } from '../../../../components/mist';
import { OBSERVED_PRODUCTION_STAGES, observedProductionStages, productionIntake, productionObservation, type ProductionObservationInput } from '../../../../server/src/shared/mistProductionIntake';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { uiText, uiUnit } from '../../../../services/interfaceLanguage';
import { businessToday } from '../runtime/businessClock';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { useMistWorkspace } from '../runtime/workspace';
import { useMistSession } from '../runtime/auth';
import { DraftFiles, RecordFiles } from './modules/fulfillmentKit';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { MistPresentedErrorContext } from '../runtime/errorPresentation';
import { FailureNotice } from '../runtime/FailureNotice';
import { isOrderWritableInScope } from './modules/PricingPage';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
type IntakeValues = { asOf: string; startedOn: string; stage: string; percent: string; quantity: string; sourceName: string; evidence: string };
const intakeSnapshot = (values: IntakeValues, fileIds: string[]) =>
  stableJson({ values, fileIds: [...fileIds].sort() });

export function ProductionIntakeEditor({ productionId, initial, onClose }: { productionId: string; initial: boolean; onClose: () => void }) {
  const workspace = useMistWorkspace(), session = useMistSession(), toast = useToast();
  const liveWorkspaceRef = React.useRef(workspace);
  liveWorkspaceRef.current = workspace;
  const liveUserIdRef = React.useRef(session.user?.id || '');
  liveUserIdRef.current = session.user?.id || '';
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const hiddenFileNames = React.useMemo(
    () => (workspace.state ? collectHiddenTextTokens(workspace.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(workspace.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [workspace.state, canReadCustomers, canReadSuppliers],
  );
  const maskFileName = (raw: string) => (hiddenFileNames.length ? replaceHiddenCounterpartyNames(raw, hiddenFileNames) : raw);
  const presentedError=React.useContext(MistPresentedErrorContext);
  const previous = workspace.state && (productionObservation(workspace.state, productionId) || productionIntake(workspace.state, productionId)?.snapshot);
  const branch=workspace.state?.productions.find(p=>p.id===productionId),order=workspace.state?.orders.find(o=>o.id===branch?.orderId);
  const orderWritable = !workspace.state || !branch || isOrderWritableInScope(order, workspace.state, workspace.workspace?.access, session.user?.id || '');
  const canPlan = session.hasPermission('production:write') && orderWritable;
  const unit=workspace.state?.orderLines.find(line=>line.id===branch?.lineId&&line.orderId===branch?.orderId)?.unit||'';
  const unitDisplay = uiUnit(unit);
  const isGarment = order?.type === 'garment';
  const quantityLabel=uiText('本工序已完成数量')+'（'+(unitDisplay||uiText('单位未记录'))+'）';
  const labels=observedProductionStages(order?.type);
  const existingFiles=(order?.fileIds||[]).flatMap(id=>{const file=workspace.state?.files.find(f=>f.id===id);return file?[file]:[];});
  const [values, setValues] = React.useState<IntakeValues>(() => ({ asOf: businessToday(), startedOn: previous?.startedOn || '', stage: '', percent: '', quantity: '', sourceName: '', evidence: '' }));
  const [fileIds, setFileIds] = React.useState<string[]>([]), [step, setStep] = React.useState(0), [busy, setBusy] = React.useState(false), [uploading, setUploading] = React.useState(false), [failure, setFailure] = React.useState('');
  const [initialSnapshot, setInitialSnapshot] = React.useState(() => intakeSnapshot(values, fileIds));
  const dirty = canPlan && !workspace.pendingCreate && intakeSnapshot(values, fileIds) !== initialSnapshot;
  const unsaved = useUnsavedGuard({ dirty });
  const dirtyRef = React.useRef(dirty);
  const unsavedReleaseRef = React.useRef(unsaved.release);
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  React.useLayoutEffect(() => {
    dirtyRef.current = dirty;
    unsavedReleaseRef.current = unsaved.release;
    unsavedRestoreRef.current = unsaved.restore;
  }, [dirty, unsaved.release, unsaved.restore]);
  const stepRef=useEditorStepFocus(step);
  const alive = React.useRef(true), lock = React.useRef(false);
  const workspaceScopeKey = `${session.sessionKey ?? ''}|${workspace.workspace?.id ?? ''}|${session.user?.id ?? ''}`;
  const scope = `${workspaceScopeKey}|${productionId}`;
  const renderedRevision = validRevision(workspace.workspace?.revision);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const activeWorkspaceScopeRef = React.useRef(workspaceScopeKey);
  const activeScopeRef = React.useRef(scope);
  const scopeEpochRef = React.useRef(0);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const openedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const selfUploadStepsRef = React.useRef(0);
  const prevLayoutScopeRef = React.useRef(scope);
  const computeLiveRevision = () => {
    const liveGetter = validRevision(workspace.getLiveRevision?.());
    const fromWorkspace = renderedRevisionRef.current !== undefined && liveGetter !== undefined
      ? Math.max(renderedRevisionRef.current, liveGetter)
      : (liveGetter ?? renderedRevisionRef.current);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined
      ? Math.max(fromWorkspace, fromReceipt)
      : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const capturedRenderEpoch = activeScopeRef.current !== scope ? scopeEpochRef.current + 1 : scopeEpochRef.current;
  React.useLayoutEffect(() => {
    renderedRevisionRef.current = renderedRevision;
    if (activeWorkspaceScopeRef.current !== workspaceScopeKey) {
      activeWorkspaceScopeRef.current = workspaceScopeKey;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
    }
    if (
      renderedRevision !== undefined &&
      consumedRevisionRef.current !== undefined &&
      renderedRevision > consumedRevisionRef.current
    ) {
      consumedRevisionRef.current = undefined;
    }
    if (activeScopeRef.current !== scope) {
      activeScopeRef.current = scope;
      scopeEpochRef.current += 1;
      lock.current = false;
      openedRevisionRef.current = computeLiveRevision();
      selfUploadStepsRef.current = 0;
    }
    if (openedRevisionRef.current === undefined) {
      const nextLive = computeLiveRevision();
      if (nextLive !== undefined) openedRevisionRef.current = nextLive;
    }
  }, [workspaceScopeKey, scope, renderedRevision]);
  const noteReceiptRevision = (result: unknown, usedRevision: number | undefined) => {
    const rev = validRevision((result as { revision?: unknown } | null | undefined)?.revision);
    if (rev !== undefined) {
      if (consumedRevisionRef.current !== undefined && rev > consumedRevisionRef.current) {
        consumedRevisionRef.current = undefined;
      }
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined
        ? rev
        : Math.max(lastReceiptRevisionRef.current, rev);
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined
        ? usedRevision
        : Math.max(consumedRevisionRef.current, usedRevision);
    }
  };
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  React.useLayoutEffect(() => {
    if (prevLayoutScopeRef.current === scope) return;
    prevLayoutScopeRef.current = scope;
    lock.current = false;
    selfUploadStepsRef.current = 0;
    setBusy(false);
    setUploading(false);
    setFailure('');
    setStep(0);
    const nextValues: IntakeValues = { asOf: businessToday(), startedOn: previous?.startedOn || '', stage: '', percent: '', quantity: '', sourceName: '', evidence: '' };
    unsavedRestoreRef.current();
    setFileIds([]);
    setValues(nextValues);
    setInitialSnapshot(intakeSnapshot(nextValues, []));
  }, [scope]);
  React.useEffect(() => {
    if (!canPlan && !busy && !uploading && !lock.current && !workspace.saving) {
      if (dirtyRef.current) unsavedReleaseRef.current();
      onClose();
    }
  }, [canPlan, busy, uploading, workspace.saving, onClose]);
  const blocked = busy || uploading || workspace.saving || !!workspace.pending || !!workspace.pendingCreate || !canPlan;
  const change = (key: keyof typeof values, value: string) => { setValues(v => ({ ...v, [key]: value })); setFailure(''); };
  const validateProgress = () => {
    const todayStr = businessToday();
    if (!values.asOf) return '请填写进度截至日';
    if (!isCalendarDay(values.asOf)) return '进度截至日须为有效日期（YYYY-MM-DD）';
    if (values.asOf > todayStr) return '进度截至日不能晚于今日';
    if (values.startedOn) {
      if (!isCalendarDay(values.startedOn)) return '实际开产日须为有效日期（YYYY-MM-DD）';
      if (values.startedOn > todayStr) return '实际开产日不能晚于今日';
      if (values.startedOn > values.asOf) return '实际开产日不能晚于进度截至日';
    }
    if (values.percent !== '' && (!Number.isFinite(Number(values.percent)) || Number(values.percent) < 0 || Number(values.percent) > 100)) return '工厂进度须在0至100之间';
    if (values.quantity !== '') {
      const q = Number(values.quantity);
      const liveBranch = liveWorkspaceRef.current.state?.productions.find(p => p.id === productionId) ?? branch;
      if (!Number.isFinite(q) || q < 0 || (liveBranch && q > liveBranch.qty) || Math.abs(q * 10000 - Math.round(q * 10000)) > 0.00001) return '本工序数量须在分支计划范围内';
      if (isGarment && !Number.isSafeInteger(q)) return '成衣本工序数量须为整数';
    }
    return '';
  };
  const save = async () => {
    const capturedScope = activeScopeRef.current;
    const capturedEpoch = scopeEpochRef.current;
    const isCurrent = () => alive.current && scopeEpochRef.current === capturedEpoch && activeScopeRef.current === capturedScope;
    if (!canPlan || blocked || lock.current || !isCurrent()) return;
    const error = validateProgress() || (!values.sourceName.trim() ? '请填写资料来源' : !values.evidence.trim() ? '请填写事实依据' : '');
    if (error) { setFailure(error); return; }
    const liveWs = liveWorkspaceRef.current;
    const liveState = liveWs.state;
    if (liveState) {
      const liveBranch = liveState.productions.find(p => p.id === productionId);
      const liveOrder = liveBranch ? liveState.orders.find(o => o.id === liveBranch.orderId) : undefined;
      const liveFact = liveState.fulfillment?.productionFacts?.find(f => f.productionId === productionId);
      if (!liveBranch || liveBranch.closed || (liveOrder && ['cancelled', 'void'].includes(liveOrder.governance?.status || ''))) {
        setFailure('该生产分支已关闭或来源订单已取消，不能保存');
        return;
      }
      if (!isOrderWritableInScope(liveOrder, liveState, liveWs.workspace?.access, liveUserIdRef.current)) {
        setFailure('当前账号不在该订单可操作范围内');
        return;
      }
      if (liveFact?.hold) {
        setFailure('该生产分支已异常暂停，不能登记进度');
        return;
      }
      if (liveFact?.completion) {
        setFailure('该生产分支已登记完工，不能再登记过程进度');
        return;
      }
      if (initial && liveFact?.release) {
        setFailure('该生产分支已放行开产，不能重复登记线下在制');
        return;
      }
    }
    lock.current = true; setBusy(true); setFailure('');
    const baseRevision = validRevision(openedRevisionRef.current);
    const liveRevision = computeLiveRevision();
    const expectedRevision = baseRevision !== undefined
      ? (selfUploadStepsRef.current > 0 && liveRevision === baseRevision + selfUploadStepsRef.current ? liveRevision : baseRevision)
      : liveRevision;
    const payload: ProductionObservationInput = { productionId, asOf: values.asOf, ...(values.startedOn ? { startedOn: values.startedOn } : {}), stage: values.stage ? values.stage as ProductionObservationInput['stage'] : null, percent: values.percent === '' ? null : Number(values.percent), quantity: values.quantity === '' ? null : Number(values.quantity), sourceName: values.sourceName, evidence: values.evidence, fileIds };
    const command = { type: initial ? 'fulfillment.production.intake' as const : 'fulfillment.production.observe' as const, payload };
    try {
      const receipt = await (expectedRevision !== undefined ? workspace.run(command, { expectedRevision }) : workspace.run(command));
      if (isCurrent()) { noteReceiptRevision(receipt, expectedRevision); openedRevisionRef.current = computeLiveRevision(); selfUploadStepsRef.current = 0; if (dirtyRef.current) unsavedReleaseRef.current(); toast(initial ? '承接已提交' : '实际进度已登记'); onClose(); }
    }
    catch (problem) {
      if (isCurrent()) {
        const errObj = problem as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
        if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
          selfUploadStepsRef.current = 0;
          consumedRevisionRef.current = undefined;
          openedRevisionRef.current = computeLiveRevision();
        }
        setFailure(problem instanceof Error ? problem.message : '未能保存');
      }
    }
    finally {
      if (scopeEpochRef.current === capturedEpoch && activeScopeRef.current === capturedScope) lock.current = false;
      if (isCurrent()) setBusy(false);
    }
  };
  const recover=async()=>{
    const capturedScope = activeScopeRef.current;
    const capturedEpoch = scopeEpochRef.current;
    const isCurrent = () => alive.current && scopeEpochRef.current === capturedEpoch && activeScopeRef.current === capturedScope;
    if(lock.current||busy||!isCurrent())return;
    const pendingCreate = workspace.pendingCreate;
    if(!workspace.pending && pendingCreate){
      if(typeof workspace.createWorkspace !== 'function') return;
      lock.current=true;setBusy(true);
      try{await workspace.createWorkspace(pendingCreate.name, pendingCreate.seed);}
      catch(e){if(isCurrent())setFailure(e instanceof Error?e.message:'核对失败');}
      finally{
        if(scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope)lock.current=false;
        if(isCurrent())setBusy(false);
      }
      return;
    }
    const wasUpload=workspace.pending?.kind==='upload';
    const pendingExpectedRevision=validRevision(workspace.pending?.expectedRevision);
    const command=workspace.pending?.command;
    const mine=(command?.type==='fulfillment.production.intake'||command?.type==='fulfillment.production.observe')&&command.payload.productionId===productionId;
    lock.current=true;setBusy(true);
    try{
      const saved=await workspace.recover();
      if(saved&&isCurrent()){
        noteReceiptRevision(saved,pendingExpectedRevision);
        if(wasUpload){
          if(openedRevisionRef.current===undefined&&pendingExpectedRevision!==undefined)openedRevisionRef.current=pendingExpectedRevision;
          selfUploadStepsRef.current+=1;
          const recoveredFileId=typeof(saved.result as {fileId?:unknown;id?:unknown}|undefined)?.fileId==='string'
            ?(saved.result as {fileId:string}).fileId
            :typeof(saved.result as {id?:unknown}|undefined)?.id==='string'
              ?(saved.result as {id:string}).id
              :'';
          if(recoveredFileId)setFileIds(prev=>[...new Set([...prev,recoveredFileId])]);
          setFailure('');
        }else if(mine){
          if(dirtyRef.current)unsavedReleaseRef.current();
          onClose();
        }
      }
    }
    catch(e){if(isCurrent())setFailure(e instanceof Error?e.message:'核对失败');}
    finally{
      if(scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope)lock.current=false;
      if(isCurrent())setBusy(false);
    }
  };
  const requestClose = () => {
    if (busy || uploading || lock.current) return;
    unsaved.guard(() => {
      if (dirtyRef.current) unsavedReleaseRef.current();
      onClose();
    });
  };
  const branchFactoryDisplay = branch ? (canReadSuppliers ? branch.factory : uiText('已隐藏')) : '';
  return <MistPage><BackLink onClick={requestClose}>{uiText('返回生产单')}</BackLink>
    <PageHeader eyebrow={branch?[branch.code,branchFactoryDisplay].filter(Boolean).join(' · '):undefined} title={uiText(initial ? '登记线下在制' : '登记实际进度')} />
    {failure && presentedError!==failure && <FailureNotice title={'未能保存'} detail={failure} />}
    {(workspace.pending || workspace.pendingCreate) && <Banner tone="warn" title={uiText('请先核对上次操作')} actions={<Button disabled={busy || workspace.saving} onClick={()=>void recover()}>{uiText('核对原请求')}</Button>} />}
    <div ref={stepRef} className="mist-wizard" role="group" aria-label={uiText('第 ')+(step+1)+uiText(' 步')+' · '+uiText(['生产事实','来源依据','确认'][step])} tabIndex={-1}><VerticalSteps current={String(step)} onSelect={id => { if (!blocked && Number(id) < step) setStep(Number(id)); }} steps={[{ id: '0', label: '生产事实', done: step > 0 }, { id: '1', label: '来源依据', done: step > 1 }, { id: '2', label: '确认' }]} /><Card>
      <FormSection title={uiText(['生产事实','来源依据','确认'][step])}>{step === 2 ? <><KeyValue items={[{label:'生产单',value:branch?.code||''},{label:'工厂',value:branchFactoryDisplay},{label:'计划数量',value:branch?`${branch.qty}${unitDisplay ? ` ${unitDisplay}` : ''}`:''},{label:'进度截至日',value:values.asOf},{label:'实际开产日',value:values.startedOn||uiText('待核')},{label:'实际工序',value:values.stage?uiText(labels[values.stage as keyof typeof OBSERVED_PRODUCTION_STAGES]):uiText('待核')},{label:'工厂进度',value:values.percent===''?uiText('待核'):values.percent+'%'},{label:'本工序已完成数量',value:values.quantity?`${values.quantity}${unitDisplay ? ` ${unitDisplay}` : ''}`:uiText('待核')},{label:'资料来源',value:values.sourceName},{label:'事实依据',value:values.evidence}]}/><RecordFiles ids={fileIds}/></> : step === 0 ? <FormGrid>
        <Field label={uiText('进度截至日')} required><TextInput aria-label={uiText('进度截至日')} type="date" value={values.asOf} disabled={blocked} onChange={e => change('asOf', e.target.value)} /></Field>
        <Field label={uiText('实际开产日')}><TextInput aria-label={uiText('实际开产日')} type="date" value={values.startedOn} disabled={blocked} onChange={e => change('startedOn', e.target.value)} /></Field>
        <Field label={uiText('实际工序')}><Select aria-label={uiText('实际工序')} value={values.stage} disabled={blocked} options={[{ value: '', label: '待核' }, ...Object.entries(labels).map(([value, label]) => ({ value, label }))]} onChange={e => change('stage', e.target.value)} /></Field>
        <Field label={uiText('工厂进度（%）')}><TextInput aria-label={uiText('工厂进度（%）')} type="number" min={0} max={100} value={values.percent} placeholder={uiText('待核')} disabled={blocked} onChange={e => change('percent', e.target.value)} /></Field>
        <Field label={quantityLabel}><TextInput aria-label={quantityLabel} type="number" min={0} step={isGarment ? '1' : '0.0001'} value={values.quantity} placeholder={uiText('待核')} disabled={blocked} onChange={e => change('quantity', e.target.value)} /></Field>
      </FormGrid> : <FormGrid>
        <Field label={uiText('资料来源')} required full><TextInput aria-label={uiText('资料来源')} value={values.sourceName} disabled={blocked} onChange={e => change('sourceName', e.target.value)} /></Field>
        <Field label={uiText('事实依据')} required full><TextArea aria-label={uiText('事实依据')} value={values.evidence} disabled={blocked} onChange={e => change('evidence', e.target.value)} /></Field>
        {!!existingFiles.length&&<div className="mist-field" data-full role="group" aria-label={uiText('订单已有资料')}><span className="mist-field-label">{uiText('订单已有资料')}</span><div className="mist-col">{existingFiles.map(file=><Checkbox key={file.id} label={maskFileName(file.name)} preserveLabel checked={fileIds.includes(file.id)} disabled={blocked} onChange={checked=>setFileIds(ids=>checked?[...new Set([...ids,file.id])]:ids.filter(id=>id!==file.id))}/>)}</div></div>}
        <div className="mist-field" data-full role="group" aria-label={uiText('原始凭据')}><span className="mist-field-label">{uiText('原始凭据')}</span><DraftFiles ids={fileIds} onChange={ids => { if (alive.current && activeScopeRef.current === scope && scopeEpochRef.current === capturedRenderEpoch) setFileIds(ids); }} disabled={blocked} onBusyChange={next => { if (alive.current && activeScopeRef.current === scope && scopeEpochRef.current === capturedRenderEpoch) setUploading(next); }} onFilesUploaded={count => { if (alive.current && activeScopeRef.current === scope && scopeEpochRef.current === capturedRenderEpoch && count > 0) selfUploadStepsRef.current += count; }} hint={uiText("上传原始凭据")} /></div>
      </FormGrid>}</FormSection>
      <FormFooter><Button disabled={busy || uploading} onClick={requestClose}>{uiText(workspace.pending || workspace.pendingCreate ? '关闭' : '取消')}</Button><span className="mist-spacer" />{step > 0 && <Button disabled={blocked} onClick={() => setStep(step-1)}>{uiText('上一步')}</Button>}{step < 2 ? <Button variant="primary" disabled={blocked} onClick={() => { const error = validateProgress()||(step===1&&(!values.sourceName.trim()||!values.evidence.trim())?'请填写资料来源和事实依据':''); if (error) setFailure(error); else setStep(step+1); }}>{uiText('下一步')}</Button> : <Button variant="primary" disabled={blocked} loading={busy} onClick={() => void save()}>{uiText(initial ? '提交承接' : '保存实际进度')}</Button>}</FormFooter>
    </Card></div>
    {unsaved.dialog}
  </MistPage>;
}
