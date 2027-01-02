import {GarmentMaterials} from './GarmentMaterials';
import { GarmentTrimTasks } from './GarmentTrimTasks';
import {DevReferenceSamplesCard} from './DevReferenceSamples';
import {DevTaskEndDialog,FactoryTaskEndFacts,physicalFactoryTask} from './DevTaskLifecycle';
import {developmentFactoryWorkBlocker} from '../../../../server/src/shared/mistDevelopmentTaskLifecycle';
import { businessInputInstant, businessInputValue } from '../runtime/businessClock';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import {DevIncomingSamplesCard} from './DevIncomingSamples';
import {developmentReopenSource} from '../../../../server/src/shared/mistDevelopmentLifecycle';
import {requestMistAuthRecheck,useOptionalMistSession} from '../runtime/auth';
import {withRequestDeadline} from '../runtime/requestDeadline';
import {View} from '../../../../types';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import {fabricQcFacts,type FabricFactDraft} from './fabricQcFacts';
export {fabricQcFacts} from './fabricQcFacts';
import {isServiceSupplier,productionSupplierUnavailableReason,supplierBusinessDay} from '../../../../server/src/shared/mistSupplierStatus';
import {businessNow} from '../runtime/businessClock';
import { interfaceLocale } from '../../../../services/interfaceLanguage';
import { DevStageChainCard } from './DevStageChain';
import { devStagePendingHandovers } from '../../../../server/src/shared/mistDevelopmentStages';
/** T4: the original three-column Mist detail; every action targets an exact saved version. */
import React from 'react';
import {developmentCharged,developmentDomain,developmentInitiator,developmentInitiatorLabel,validFabricSample} from '../../../../server/src/shared/mistDevelopmentDomain';
import { getAuthHeaders } from '../../../../services/authHeaders';
import { Archive, ArrowRight, Building2, CircleCheck, ClipboardList, Clock, Download, Ellipsis, FileCheck, FileText, History, Layers, Shirt, PackageCheck, Paperclip, Pencil, Plus, ShieldCheck, Trash2, Users, X } from 'lucide-react';
import { Avatar, BackLink, Banner, Button, Card, CardFooter, CardHeader, Checkbox, ChoiceCards, Dialog, EmptyState, Field, FormGrid, IconButton, IdentityHeader, KeyValue, MeasurementTable, MistPage, Mono, ObjectStage, Pill, RelatedList, Select, Stepper, SummaryNumbers, TextArea, TextInput, TextLink, Thumb, Timeline, UploadZone, useToast, type StepState } from '../../../../components/mist';
import { PageNavigationGuardContext, runPageNavigationGuards, type PageNavigationGuard } from '../../../../components/mist/pageNavigation';
import type { MistConfirmation, MistDev, MistQc, MistRound, MistState, MistVersion } from '../../../../server/src/shared/mistWorkspace';
import { STAGES } from '../data';
import { useMistWorkspace } from '../runtime/workspace';
import { useMyDisplayName } from '../runtime/me';
import { useNav } from '../nav';
import { developmentFactoryOptions, InlineDevelopmentFactoryDialog } from './DevCreatePage';
import { devVersions, developmentRoundBlocker, minorParent, minorVersionBlocker, minorVersions } from '../../../../server/src/shared/mistDevelopmentRounds';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../server/src/shared/mistRelationHold';
import { DevNoticeCard } from './DevNotices';
import { DevRoundsCard, NewRoundDialog, RoundRequirementsDialog, versionQcFlag, type NewRoundInput } from './DevRounds';
import { ToProductDialog, developmentVersionLinks, productConversionBlocker } from './DevVersionLinks';
import { DevSampleFormsCard } from './DevSampleForms';
import { DEVELOPMENT_BILLING_LOCK } from '../../../../server/src/shared/mistDevelopmentBilling';
import { DevBillingCard } from './DevBilling';
import { isDevWritableInScope } from './DevListPage';
import { LinkedEmailsBlock } from './modules/LinkedEmailsBlock';
import { DevCompareCard, readCompareIds, writeCompareIds } from './DevCompare';
import { versionSource } from '../../../../server/src/shared/mistDevelopmentCompare';
import { confirmationNeedsForms, developmentVersionSamples, sampleRef } from '../../../../server/src/shared/mistDevelopmentSamples';
import { firstWorkspaceImage, useWorkspaceImage } from '../runtime/useWorkspaceImage';
import { ImageRoleTag } from './modules/PrimaryImage';
import { FileName } from '../runtime/files';
import { usePdfPreviewPrint } from '../runtime/pdfPreviewPrint';
import { OptionInput } from './OptionInput';
import { FABRIC_SAMPLE_FORMS, sampleFormUnit, sampleUnitAllowsDecimal, sampleUnitsFor } from '../runtime/tradeOptions';
import { businessWhen } from './modules/pageKit';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { FailureNotice } from '../runtime/FailureNotice';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { visibleEntityEvents } from '../runtime/eventVisibility';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';

export function localConfirmationTime(date=businessNow()){return businessInputValue(date);}
function parseBusinessInputMs(raw:string):number{
  const trimmed=(raw||'').trim();
  if(!trimmed)return Number.NaN;
  const normalized=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(trimmed)?`${trimmed}+08:00`:trimmed;
  const ms=Date.parse(normalized);
  return Number.isFinite(ms)?ms:Number.NaN;
}
function safeLocalConfirmationTime(raw?:string|Date|null):string{
  if(!raw)return localConfirmationTime();
  const date=raw instanceof Date?raw:new Date(raw);
  return Number.isFinite(date.getTime())?localConfirmationTime(date):localConfirmationTime();
}
export function confirmationFormError(values:{confirmer:string;organization:string;confirmedAt:string;basis:string;originalText:string}){
  if(!values.confirmer.trim())return '请填写实际确认人';
  if(!values.confirmedAt||Number.isNaN(parseBusinessInputMs(values.confirmedAt)))return '请填写有效的确认时间';
  if(!values.basis.trim())return '请填写确认依据';return null;
}
export function developmentStepStates(dev:MistDev,version:MistVersion|undefined):StepState[]{
  const confirmation=version?.confirmations.at(-1);
  return [dev.values.name&&(developmentDomain(dev.values)==='fabric'||dev.values.style)?'done':'now',version?.returnedAt?'done':version?'now':'todo',version?.qc?(version.qc.result==='reject'?'blocked':'done'):version?.returnedAt?'now':'todo',confirmation?(confirmation.result==='approved'?'done':'blocked'):version?.qc&&version.qc.result!=='reject'&&!version.qcDecision?'now':'todo',version?.archivedAt?'done':confirmation?.result==='approved'&&version?.qc&&version.qc.result!=='reject'?'now':'todo'];
}
const resultLabel={approved:'认可',needs_adjustment:'需修改',rejected:'不采用'};
const qcLabel={pass:'通过',conditional:'有保留通过',reject:'不通过'};
const safeResultLabel=(key:string)=>Object.hasOwn(resultLabel,key)?resultLabel[key as keyof typeof resultLabel]:key;
const safeQcLabel=(key:string)=>Object.hasOwn(qcLabel,key)?qcLabel[key as keyof typeof qcLabel]:key;
const validRevision=(revision:unknown):number|undefined=>typeof revision==='number'&&Number.isSafeInteger(revision)&&revision>=0?revision:undefined;
type Form={confirmer:string;organization:string;confirmedAt:string;basis:string;originalText:string;result:MistConfirmation['result']};
const emptyForm=(organization='',confirmer=''):Form=>({confirmer,organization,confirmedAt:localConfirmationTime(),basis:'',originalText:'',result:'approved'});
const confirmationSnapshot=(values:Form,sampleIds:string[])=>stableJson({...values,sampleIds:[...sampleIds].sort()});
type MeasurementDraft={key:string;point:string;standard:string;actual:string;tolerance:string};
type QcForm=Omit<MistQc,'measurements'|'appearanceDefects'|'fabricMeasurements'> & {measurements:MeasurementDraft[];fabricMeasurements:FabricFactDraft[];appearanceDefects:string};
let draftKeySeq=0;
const newDraftKey=()=>{draftKeySeq+=1;return typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function'?crypto.randomUUID():`${Date.now()}-${draftKeySeq}-${Math.random().toString(36).slice(2)}`;};
const newMeasurement=():MeasurementDraft=>({key:newDraftKey(),point:'',standard:'',actual:'',tolerance:''});
const sampleForm=(version:MistVersion|undefined,dev:MistDev|undefined)=>({sample:!version||version.sample==='—'?'':version.sample,quantity:String(version?.sampleQuantity||1),form:version?.sampleForm||dev?.values.sampleForm||'',unit:version?.sampleUnit||dev?.values.sampleUnit||'',location:version?.sampleLocation||'',color:version?.sampleColor||dev?.values.color||'',returnedAt:localConfirmationTime()});
const qcForm=(value:MistQc|null|undefined,reviewer=''):QcForm=>({result:value?.result||'pass',reviewer:value?.reviewer||reviewer,reviewedAt:value?safeLocalConfirmationTime(value.reviewedAt):localConfirmationTime(),report:value?.report||'',opinion:value?.opinion||'',measurements:(value?.measurements||[]).map(row=>({...row,key:newDraftKey(),standard:String(row.standard),actual:String(row.actual),tolerance:String(row.tolerance)})),fabricMeasurements:(value?.fabricMeasurements||[]).map(row=>({...row,key:newDraftKey(),actual:String(row.actual)})),appearanceDefects:value?.appearanceDefects===undefined?'':String(value.appearanceDefects)});
export function qcMeasurementFacts(form:QcForm):Pick<MistQc,'measurements'|'appearanceDefects'>{
  if(form.measurements.length>200)throw Error('测量记录最多支持200行');
  const measurements=form.measurements.map((row,index)=>{
    const values=[row.standard,row.actual,row.tolerance];
    if(!row.point.trim()||values.some(value=>!value.trim()||!Number.isFinite(Number(value))||Number(value)<0))throw Error(`请完整填写第 ${index+1} 个测量点，数值须为有限非负数`);
    return{point:row.point.trim(),standard:Number(row.standard),actual:Number(row.actual),tolerance:Number(row.tolerance)};
  });
  if(form.appearanceDefects.trim()&&(!Number.isSafeInteger(Number(form.appearanceDefects))||Number(form.appearanceDefects)<0))throw Error('外观缺陷数量须为非负整数');
  return{measurements,...(form.appearanceDefects.trim()?{appearanceDefects:Number(form.appearanceDefects)}:{})};
}

/** Mounted per identity/company/record; a dismissed shell notice is not a successful read. */
function DevelopmentDetailReadState({state,loading,error,refresh}:{state:MistState|null;loading:boolean;error:string;refresh:()=>Promise<void>}){
  const [observed,setObserved]=React.useState({snapshot:state,loading,failure:error});
  let current=observed;
  if(observed.snapshot!==state||observed.loading!==loading||!!error&&observed.failure!==error){
    const readSucceeded=!!state&&(observed.snapshot!==state||observed.loading&&!loading);
    current={snapshot:state,loading,failure:error||(readSucceeded?'':observed.failure)};
    setObserved(current);
  }
  const failure=error||current.failure;
  const retry=async()=>{try{await refresh();}catch(problem){setObserved(previous=>({...previous,failure:problem instanceof Error?problem.message:'开发案读取失败'}));}};
  return <EmptyState icon={Shirt} title={uiText(loading?'正在读取开发案':failure?'开发案读取失败':state?'未找到开发案':'开发案资料未读取')} description={!loading&&failure?uiText(failure):undefined} preserveDescription action={!loading&&(!!failure||!state)?<Button onClick={()=>void retry()}>{uiText('重新读取')}</Button>:undefined}/>;
}

export function DevDetailPage(){
  useInterfaceLanguage();
  const qcSession=useOptionalMistSession();
  const {go,route}=useNav();const {state,workspace,loading,error,dismissError,refresh,run,uploadFile,downloadFile,readFile,fileUrl,pending,pendingCreate,recover,saving,getLiveRevision}=useMistWorkspace();const myName=useMyDisplayName(workspace,state);const toast=useToast();
  const printAbortRef=React.useRef<Set<AbortController>>(new Set());
  const abortPendingPrints=React.useCallback(()=>{
    for(const controller of printAbortRef.current)controller.abort();
    printAbortRef.current.clear();
  },[]);
  React.useEffect(()=>()=>abortPendingPrints(),[abortPendingPrints]);
  const hasPending=Boolean(pending||pendingCreate);
  const dev=state?.devs.find(item=>item.id===route.id),versions=state&&dev?devVersions(state,dev):[]; // 按开发案版本顺序，小版本紧跟所属大版本
  const fabricDomain=!!dev&&developmentDomain(dev.values)==='fabric';
  const [versionId,setVersionId]=React.useState(route.versionId||''),[form,setForm]=React.useState<Form>(()=>emptyForm()),[dialog,setDialog]=React.useState<'confirm'|'actions'|'revise'|'minor'|'archive'|'sample'|'qc'|'edit'|'round'|'qcDecide'|'close'|'reopen'|'taskEnd'|'taskReopen'|'product'|null>(null),[busy,setBusy]=React.useState(false),[failure,setFailure]=React.useState('');
  const [reopenForm,setReopenForm]=React.useState<{devId:string;closureId:string;expectedVersionId:string|null;expectedRevision:number;reason:string}|null>(null);
  const [incomingEditing,setIncomingEditing]=React.useState(false),[referenceEditing,setReferenceEditing]=React.useState(false);
  const devWritable=!dev||isDevWritableInScope(dev,state,workspace?.access,qcSession?.user?.id||'');
  const canReadCustomers=!qcSession||qcSession.hasPermission('relations:read');
  const canReadProductSuppliers=qcSession?qcSession.hasPermission('suppliers:read'):true;
  const canReadCustomersRef=React.useRef(canReadCustomers);
  canReadCustomersRef.current=canReadCustomers;
  const canReadSuppliersRef=React.useRef(canReadProductSuppliers);
  canReadSuppliersRef.current=canReadProductSuppliers;
  const prevCanReadCustomersRef=React.useRef(canReadCustomers);
  const prevCanReadSuppliersRef=React.useRef(canReadProductSuppliers);
  const devHiddenNames=React.useMemo(()=>collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers:canReadProductSuppliers},state?hiddenSideContactData(state,canReadCustomers,canReadProductSuppliers).hiddenTerms:undefined),[state,canReadCustomers,canReadProductSuppliers]);
  const maskDevText=(raw?:string)=>(raw&&devHiddenNames.length?replaceHiddenCounterpartyNames(raw,devHiddenNames):raw||'');
  const devGoalHasHidden=Boolean(dev?.goal&&devHiddenNames.length&&maskDevText(dev.goal)!==dev.goal);
  const devGoalHasHiddenRef=React.useRef(devGoalHasHidden);
  devGoalHasHiddenRef.current=devGoalHasHidden;
  const reopenSource=state&&dev?developmentReopenSource(state,dev):null,canWrite=qcSession?.hasPermission('products:write')===true&&devWritable,canReopen=canWrite,canAddFactory=qcSession?.hasPermission('suppliers:write')===true;
  const reopenCustomerArchived=Boolean(dev&&state&&dev.customerId&&(state.market?.relations||[]).some(r=>r.customerId===dev.customerId&&r.status==='archived'));
  const canRecordQcEarly=qcSession?.hasPermission(fabricDomain?'qc:fabric_chain:write':'qc:garment_chain:write')===true;
  React.useEffect(()=>{
    if(!canWrite&&!busy&&!busyRef.current){
      setDialog(curr=>curr&&curr!=='qc'?null:curr);
      setRoundEdit(null);
      setFactoryDialog(false);
    }
  },[canWrite,busy]);
  React.useEffect(()=>{
    if(!canRecordQcEarly&&!busy&&!busyRef.current){
      setDialog(curr=>curr==='qc'?null:curr);
    }
  },[canRecordQcEarly,busy]);
  const writeLocked=busy||saving||hasPending;
  const reopenChanged=!!reopenForm&&(reopenForm.devId!==dev?.id||reopenForm.closureId!==reopenSource?.closureId||reopenForm.expectedVersionId!==reopenSource?.expectedVersionId);
  const [note,setNote]=React.useState(''),[sample,setSample]=React.useState({sample:'',quantity:'1',form:'',unit:'',location:'',color:'',returnedAt:localConfirmationTime()}),[qc,setQc]=React.useState<QcForm>(()=>qcForm(null)),[edit,setEdit]=React.useState({goal:'',due:'',factories:''}),[factoryDialog,setFactoryDialog]=React.useState(false),[roundInitial,setRoundInitial]=React.useState<Partial<NewRoundInput>|undefined>(),[decision,setDecision]=React.useState<{kind:'rework'|'abandon';note:string}>({kind:'rework',note:''}),[closure,setClosure]=React.useState<{kind:'archived'|'cancelled';reason:string}>({kind:'cancelled',reason:''});
  React.useEffect(()=>{
    if(devGoalHasHidden)setEdit(previous=>previous.goal?{...previous,goal:''}:previous);
  },[devGoalHasHidden]);
  const version=versions.find(item=>item.id===(versionId||dev?.currentVersionId)),legacyScopeValue=`${dev?.id||''}:${version?.id||''}`,scope=React.useRef(legacyScopeValue);
  const workspaceScopeKey=JSON.stringify([qcSession?.sessionKey||'',qcSession?.user?.id||'',qcSession?.user?.companyId||'',workspace?.id||'']);
  const scopeKey=JSON.stringify([workspaceScopeKey,dev?.id||'',version?.id||'']);
  const workspaceRevision=validRevision(workspace?.revision);
  const workspaceRevisionRef=React.useRef(workspaceRevision);
  const fabricRequirements=version?.fabricRequirements||dev?.values.fabricRequirements;
  const reportUploadScope=React.useRef<string|null>(null);
  const live=React.useRef(true),busyRef=React.useRef(false);
  const scopeEpochRef=React.useRef(0),activeScopeRef=React.useRef(scopeKey),activeWorkspaceScopeRef=React.useRef(workspaceScopeKey);
  const lastReceiptRevisionRef=React.useRef<number|undefined>(undefined),consumedRevisionRef=React.useRef<number|undefined>(undefined);
  const dialogRevisionRef=React.useRef<number|undefined>(undefined),dialogSelfStepsRef=React.useRef(0),roundEditRevisionRef=React.useRef<number|undefined>(undefined),handoverRevisionRef=React.useRef<number|undefined>(undefined),handoverOpenedRef=React.useRef(false),confirmRevisionRef=React.useRef<number|undefined>(undefined);
  const [roundAddedFactory,setRoundAddedFactory]=React.useState<{id:string;seq:number}|null>(null);
  const computeLiveRevision=()=>{
    const liveGetter=validRevision(getLiveRevision?.());
    const fromWorkspace=workspaceRevisionRef.current!==undefined&&liveGetter!==undefined?Math.max(workspaceRevisionRef.current,liveGetter):(liveGetter??workspaceRevisionRef.current);
    const fromReceipt=lastReceiptRevisionRef.current;
    const candidate=fromWorkspace!==undefined&&fromReceipt!==undefined?Math.max(fromWorkspace,fromReceipt):(fromReceipt??fromWorkspace);
    const consumed=consumedRevisionRef.current;
    if(candidate!==undefined&&consumed!==undefined&&candidate<=consumed)return undefined;
    return candidate;
  };
  const [revState,setRevState]=React.useState<{scope:string;receipt:number|undefined;consumed:number|undefined}>({scope:workspaceScopeKey,receipt:undefined,consumed:undefined});
  const sameWorkspaceScope=revState.scope===workspaceScopeKey;
  const renderReceiptRevision=sameWorkspaceScope?revState.receipt:undefined;
  const renderConsumedRevision=sameWorkspaceScope?revState.consumed:undefined;
  const renderCandidateRevision=workspaceRevision!==undefined&&renderReceiptRevision!==undefined?Math.max(workspaceRevision,renderReceiptRevision):(renderReceiptRevision??workspaceRevision);
  const renderLiveRevision=renderCandidateRevision!==undefined&&renderConsumedRevision!==undefined&&renderCandidateRevision<=renderConsumedRevision?undefined:renderCandidateRevision;
  const liveRevision=computeLiveRevision;
  const noteReceiptRevision=(result:unknown,usedRevision:number|undefined)=>{
    if(usedRevision===undefined&&workspaceRevisionRef.current===undefined)return;
    const rev=validRevision((result as {revision?:unknown}|null)?.revision);
    if(rev!==undefined){
      const nextReceipt=lastReceiptRevisionRef.current===undefined?rev:Math.max(lastReceiptRevisionRef.current,rev);
      lastReceiptRevisionRef.current=nextReceipt;
      setRevState(prev=>({
        scope:activeWorkspaceScopeRef.current,
        receipt:prev.scope===activeWorkspaceScopeRef.current&&prev.receipt!==undefined?Math.max(prev.receipt,nextReceipt):nextReceipt,
        consumed:prev.scope===activeWorkspaceScopeRef.current?prev.consumed:undefined,
      }));
      return;
    }
    if(usedRevision!==undefined){
      const nextConsumed=consumedRevisionRef.current===undefined?usedRevision:Math.max(consumedRevisionRef.current,usedRevision);
      consumedRevisionRef.current=nextConsumed;
      setRevState(prev=>({
        scope:activeWorkspaceScopeRef.current,
        receipt:prev.scope===activeWorkspaceScopeRef.current?prev.receipt:undefined,
        consumed:prev.scope===activeWorkspaceScopeRef.current&&prev.consumed!==undefined?Math.max(prev.consumed,nextConsumed):nextConsumed,
      }));
    }
  };
  const runWithRevision=(command:Parameters<typeof run>[0],expectedRevision:number|undefined)=>expectedRevision!==undefined?run(command,{expectedRevision}):run(command);
  const resolveDialogRevision=()=>{const base=dialogRevisionRef.current,live=liveRevision();return base!==undefined&&dialogSelfStepsRef.current>0&&live===base+dialogSelfStepsRef.current?live:base;};
  const closeDialog=()=>{dialogRevisionRef.current=undefined;dialogSelfStepsRef.current=0;setRoundAddedFactory(null);setDialog(null);};
  const openReopen=()=>{const rev=liveRevision();if(!dev||!reopenSource||!canReopen||reopenCustomerArchived||rev===undefined)return;setReopenForm({devId:dev.id,closureId:reopenSource.closureId,expectedVersionId:reopenSource.expectedVersionId,expectedRevision:rev,reason:''});setFailure('');setDialog('reopen');};
  React.useEffect(()=>{live.current=true;return()=>{live.current=false;scopeEpochRef.current+=1;};},[]);
  React.useEffect(()=>{
    busyRef.current=false;
    setBusy(false);
    setDialog(null);
    dialogSelfStepsRef.current=0;
    setRoundAddedFactory(null);
    setReopenForm(null);
    setFactoryDialog(false);
    setRoundEdit(null);
    setRoundInitial(undefined);
    setIncomingEditing(false);
    setReferenceEditing(false);
    setFailure('');
    abortPendingPrints();
  },[scopeKey,abortPendingPrints]);
  React.useEffect(()=>{if(dialog===null){dialogRevisionRef.current=undefined;dialogSelfStepsRef.current=0;setRoundAddedFactory(null);}},[dialog]);
  const pdfPreview=usePdfPreviewPrint(scopeKey);
  React.useEffect(()=>{setVersionId(route.versionId||dev?.currentVersionId||'');},[route.id,route.versionId,dev?.id]);
  const [confirmSampleIds,setConfirmSampleIds]=React.useState<string[]>([]);
  const [confirmBaseline,setConfirmBaseline]=React.useState<{versionId:string;snapshot:string}|null>(null);
  React.useEffect(()=>{
    setTouched(false);
    if(!version){setQc(qcForm(null,myName));setConfirmSampleIds([]);setConfirmBaseline(null);return;}
    const last=version.confirmationDraft||version.confirmations.at(-1);
    const isCustomerInit=!dev||developmentInitiator(dev.values)!=='internal';
    const nextForm:Form=isCustomerInit&&!canReadCustomers
      ?{...emptyForm(''),...(last?{confirmedAt:safeLocalConfirmationTime(last.confirmedAt),result:last.result}:{})}
      :last
        ?{confirmer:last.confirmer,organization:last.organization,confirmedAt:safeLocalConfirmationTime(last.confirmedAt),basis:last.basis,originalText:last.originalText,result:last.result}
        :dev&&developmentInitiator(dev.values)==='internal'
          ?emptyForm('内部需求方',dev.values.requester||'')
          :emptyForm(canReadCustomers?dev?.customer:'');
    const nextSampleIds=last?.samples?.map(sample=>sample.sampleId)||[];
    setForm(nextForm);
    setConfirmSampleIds(nextSampleIds);
    setConfirmBaseline({versionId:version.id,snapshot:confirmationSnapshot(nextForm,nextSampleIds)});
    setSample(sampleForm(version,dev));
    setQc(qcForm(version.qc,myName));
    setFailure('');
  },[version?.id]);
  React.useEffect(()=>{
    const hadCustomers=prevCanReadCustomersRef.current;
    prevCanReadCustomersRef.current=canReadCustomers;
    if(hadCustomers&&!canReadCustomers&&dev&&developmentInitiator(dev.values)!=='internal'){
      const cleared:Form={...emptyForm(''),confirmedAt:form.confirmedAt,result:form.result};
      setForm(cleared);
      if(version)setConfirmBaseline({versionId:version.id,snapshot:confirmationSnapshot(cleared,confirmSampleIds)});
      if(!busy&&!busyRef.current&&dialog==='confirm')closeDialog();
    }
  },[canReadCustomers,dev?.id,version?.id,dialog,busy]);
  React.useEffect(()=>{
    const hadSuppliers=prevCanReadSuppliersRef.current;
    prevCanReadSuppliersRef.current=canReadProductSuppliers;
    if(hadSuppliers&&!canReadProductSuppliers&&!busy&&!busyRef.current){
      if(dialog==='edit'||dialog==='round')closeDialog();
      setFactoryDialog(false);
    }
  },[canReadProductSuppliers,dialog,busy]);
  const currentConfirmSnapshot=React.useMemo(()=>confirmationSnapshot(form,confirmSampleIds),[form,confirmSampleIds]);
  const currentConfirmSnapshotRef=React.useRef(currentConfirmSnapshot);
  const [editBaseline,setEditBaseline]=React.useState<string|null>(null),[noteBaseline,setNoteBaseline]=React.useState(''),[sampleBaseline,setSampleBaseline]=React.useState<string|null>(null),[qcBaseline,setQcBaseline]=React.useState<string|null>(null);
  const confirmEditable=Boolean(dev&&version&&canWrite&&!(version.qc?.result==='reject'||version.qcDecision));
  const confirmDirty=Boolean(confirmEditable&&confirmBaseline&&confirmBaseline.versionId===version?.id&&currentConfirmSnapshot!==confirmBaseline.snapshot);
  const confirmDirtyRef=React.useRef(confirmDirty);
  React.useLayoutEffect(()=>{
    scope.current=legacyScopeValue;
    workspaceRevisionRef.current=workspaceRevision;
    currentConfirmSnapshotRef.current=currentConfirmSnapshot;
    confirmDirtyRef.current=confirmDirty;
    let scopeResetPending=false;
    if(activeWorkspaceScopeRef.current!==workspaceScopeKey){
      activeWorkspaceScopeRef.current=workspaceScopeKey;
      lastReceiptRevisionRef.current=undefined;
      consumedRevisionRef.current=undefined;
      setRevState({scope:workspaceScopeKey,receipt:undefined,consumed:undefined});
    }
    if(activeScopeRef.current!==scopeKey){
      scopeEpochRef.current+=1;
      activeScopeRef.current=scopeKey;
      dialogRevisionRef.current=undefined;
      roundEditRevisionRef.current=undefined;
      handoverOpenedRef.current=false;
      handoverRevisionRef.current=undefined;
      confirmRevisionRef.current=computeLiveRevision();
      scopeResetPending=true;
    }
    if(!confirmDirty||scopeResetPending){
      confirmRevisionRef.current=liveRevision();
    }
  },[workspaceScopeKey,scopeKey,workspaceRevision,legacyScopeValue,currentConfirmSnapshot,confirmDirty]);
  const dialogDirty=Boolean(
    dev&&(
      (dialog==='edit'&&editBaseline!==null&&stableJson(edit)!==editBaseline)
      ||((dialog==='revise'||dialog==='minor')&&note!==noteBaseline)
      ||(dialog==='sample'&&sampleBaseline!==null&&stableJson(sample)!==sampleBaseline)
      ||(dialog==='qc'&&qcBaseline!==null&&stableJson(qc)!==qcBaseline)
      ||(dialog==='reopen'&&Boolean(reopenForm?.reason.trim()))
      ||(dialog==='qcDecide'&&Boolean(decision.note.trim()))
    )
  );
  const dialogDirtyRef=React.useRef(dialogDirty);
  dialogDirtyRef.current=dialogDirty;
  const unsaved=useUnsavedGuard({dirty:Boolean(dev)&&!hasPending&&(confirmDirty||dialogDirty)});
  const closeGuardedDialog=()=>{if(busy)return;if(dialogDirty)unsaved.guard(()=>{closeDialog();unsaved.restore();});else closeDialog();};
  React.useEffect(()=>{unsaved.restore();},[version?.id,unsaved.restore]);
  React.useEffect(()=>{
    if(!dev&&!busy&&!busyRef.current&&!saving){
      unsaved.release();
      closeDialog();
      setRoundEdit(null);
      setFactoryDialog(false);
    }
  },[dev,busy,saving,unsaved.release]);
  const versionSamples=state&&version?developmentVersionSamples(state,version):[],needsForms=!!(state&&dev&&version&&confirmationNeedsForms(state,dev,version));
  const compareScope=`${qcSession?.user?.id||''}:${workspace?.id||''}`;
  const [compareIds,setCompareIds]=React.useState<string[]>([]),[compareOpen,setCompareOpen]=React.useState(false);
  React.useEffect(()=>{setCompareIds(dev?readCompareIds(dev,compareScope):[]);setCompareOpen(false);},[dev?.id,compareScope]);
  const updateCompare=(ids:string[])=>{if(!dev)return;setCompareIds(ids);writeCompareIds(dev.id,ids,compareScope);if(ids.length<2)setCompareOpen(false);};
  const revealTimerRef=React.useRef<number|null>(null);
  React.useEffect(()=>()=>{if(revealTimerRef.current!==null){window.clearTimeout(revealTimerRef.current);revealTimerRef.current=null;}},[]);
  const reveal=(id:string,always=false)=>{
    if(revealTimerRef.current!==null)window.clearTimeout(revealTimerRef.current);
    revealTimerRef.current=window.setTimeout(()=>{
      revealTimerRef.current=null;
      if(always||window.matchMedia?.('(max-width: 760px)').matches)document.getElementById(id)?.scrollIntoView?.({behavior:'smooth',block:'start'});
    },0);
  };
  const locateInTimeline=(label:string)=>{const card=document.querySelector(`#mist-dev-rounds [data-version="${CSS.escape(label)}"]`);card?.scrollIntoView?.({behavior:'smooth',block:'center'});card?.querySelector<HTMLButtonElement>('.mist-rtl-open')?.focus({preventScroll:true});};
  const [touched,setTouched]=React.useState(false);
  const set=<K extends keyof Form>(key:K,value:Form[K])=>{setTouched(true);setForm(previous=>({...previous,[key]:value}));};
  const parentRegisterGuard = React.useContext(PageNavigationGuardContext);
  const childGuardsRef = React.useRef<PageNavigationGuard[]>([]);
  const registerChildGuard = React.useCallback((guard: PageNavigationGuard) => {
    childGuardsRef.current.push(guard);
    const unregisterParent = parentRegisterGuard?.(guard);
    return () => {
      childGuardsRef.current = childGuardsRef.current.filter(g => g !== guard);
      unregisterParent?.();
    };
  }, [parentRegisterGuard]);
  const guardChildLeave = React.useCallback((proceed: () => void, onCancel?: () => void) => {
    runPageNavigationGuards(childGuardsRef.current, proceed, onCancel);
  }, []);
  const chooseVersion=(id:string,after?:()=>void)=>{if(busy||!dev||id===version?.id)return;unsaved.guard(()=>guardChildLeave(()=>{setVersionId(id);closeDialog();go('development/detail',dev.id,{versionId:id,...(route.customerId?{customerId:route.customerId}:{})});after?.();},()=>unsaved.restore()));};
  const finish=(message:string)=>{closeDialog();setFailure('');toast(message);};
  const act=async(kind:'confirm'|'draft'|'revise'|'minor'|'archive'|'sample'|'qc'|'edit'|'qcDecide'|'reopen')=>{
    if(kind==='qc'?!canRecordQcEarly:!canWrite)return;
    if(!dev||busyRef.current||saving||pending||(!version&&kind!=='edit'&&kind!=='reopen'))return;
    const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current;
    const isSameScope=()=>live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope;
    const submittedConfirmSnapshot=kind==='draft'||kind==='confirm'?currentConfirmSnapshotRef.current:null;
    const usedRevision=kind==='reopen'?validRevision(reopenForm?.expectedRevision):kind==='draft'?confirmRevisionRef.current:resolveDialogRevision();
    busyRef.current=true;setBusy(true);setFailure('');
    try{
      let receipt:Awaited<ReturnType<typeof run>>|undefined;
      if(kind==='draft'){receipt=await runWithRevision({type:'development.saveConfirmationDraft',payload:{devId:dev.id,versionId:version!.id,draft:{...form,...(confirmSampleIds.length?{samples:versionSamples.filter(sample=>confirmSampleIds.includes(sample.id)).map(sampleRef)}:{}),confirmedAt:!Number.isNaN(parseBusinessInputMs(form.confirmedAt))?businessInputInstant(form.confirmedAt):''}}},usedRevision);}
      else if(kind==='confirm'){
        const invalid=confirmationFormError(form);if(invalid)throw Error(invalid);
        if(needsForms&&!confirmSampleIds.length)throw Error('本版有多种实物形态，请选择本次确认针对的形态');
        receipt=await runWithRevision({type:'development.confirm',payload:{devId:dev.id,versionId:version!.id,...form,confirmedAt:businessInputInstant(form.confirmedAt),...(confirmSampleIds.length?{sampleIds:confirmSampleIds}:{})}},usedRevision);
      }else if(kind==='revise'){
        if(!note.trim())throw Error('请填写本次修改要求');
        receipt=await runWithRevision({type:'development.revise',payload:{devId:dev.id,versionId:version!.id,note}},usedRevision);
        if(isSameScope())noteReceiptRevision(receipt,usedRevision);
        if(isSameScope()&&receipt.result.versionId){if(confirmDirtyRef.current||dialogDirtyRef.current)unsaved.release();setVersionId(receipt.result.versionId);go('development/detail',dev.id,{versionId:receipt.result.versionId,...(route.customerId?{customerId:route.customerId}:{})});}
      }else if(kind==='minor'){
        if(!note.trim())throw Error('请写明本次调整了什么');
        receipt=await runWithRevision({type:'development.version.recordMinor',payload:{devId:dev.id,versionId:version!.id,change:note}},usedRevision);
        if(isSameScope())noteReceiptRevision(receipt,usedRevision);
        if(isSameScope()&&receipt.result.versionId){if(confirmDirtyRef.current||dialogDirtyRef.current)unsaved.release();setVersionId(receipt.result.versionId);go('development/detail',dev.id,{versionId:receipt.result.versionId,...(route.customerId?{customerId:route.customerId}:{})});}
      }else if(kind==='archive')receipt=await runWithRevision({type:'development.archive',payload:{devId:dev.id,versionId:version!.id}},usedRevision);
      else if(kind==='sample'){
        if(!sample.sample.trim()||(fabricDomain?!validFabricSample(Number(sample.quantity),sample.form,sample.unit):!/^[1-9]\d*$/.test(sample.quantity))||Number.isNaN(parseBusinessInputMs(sample.returnedAt)))throw Error(fabricDomain?'请填写准确实物编号、形态、数量、单位和返样时间；米样按米，剪片按整数份':'请填写实物编号、正整数数量和有效返样时间');
        receipt=await runWithRevision({type:'development.recordSample',payload:{devId:dev.id,versionId:version!.id,sample:sample.sample,quantity:Number(sample.quantity),returnedAt:businessInputInstant(sample.returnedAt),...(fabricDomain?{form:sample.form,unit:sample.unit,location:sample.location,color:sample.color}:{})}},usedRevision);
      }else if(kind==='qc'){
        if(!qc.reviewer.trim()||!qc.report.trim()||Number.isNaN(parseBusinessInputMs(qc.reviewedAt)))throw Error('请填写评审人、报告和有效评审时间');
        const facts=fabricDomain?{measurements:[],fabricMeasurements:fabricQcFacts(qc.fabricMeasurements)}:qcMeasurementFacts(qc);
        receipt=await runWithRevision({type:'development.recordQc',payload:{devId:dev.id,versionId:version!.id,...(fabricDomain?{domain:'fabric' as const}:{}),qc:{result:qc.result,reviewer:qc.reviewer,report:qc.report,opinion:qc.opinion,reviewedAt:businessInputInstant(qc.reviewedAt),...facts}}},usedRevision);
      }else if(kind==='reopen'){
        if(!canReopen)throw Error('当前账号不能恢复开发案');
        if(!reopenForm||reopenChanged)throw Error('关闭记录或当前版本已变化，请重新打开窗口核对');
        if(!reopenForm.reason.trim())throw Error('请填写恢复原因');
        const {expectedRevision,reason,devId,closureId,expectedVersionId}=reopenForm;
        receipt=await run({type:'development.reopen',payload:{devId,closureId,expectedVersionId,reason:reason.trim()}},{expectedRevision});
      }else if(kind==='qcDecide'){
        if(decision.kind==='abandon'&&!decision.note.trim())throw Error('请填写放弃原因');
        receipt=await runWithRevision({type:'development.qc.decide',payload:{devId:dev.id,versionId:version!.id,decision:decision.kind,note:decision.note}},usedRevision);
      }else{
        const trimmedDue=edit.due.trim();
        if(trimmedDue&&!isCalendarDay(trimmedDue))throw Error('目标日期无效');
        receipt=await runWithRevision({type:'development.update',payload:{devId:dev.id,patch:{goal:devGoalHasHiddenRef.current?dev.goal:edit.goal,due:trimmedDue,factories:canReadSuppliersRef.current?edit.factories.split(/[、,，\n]/).map(value=>value.trim()).filter(Boolean):dev.values.factories}}},usedRevision);
      }
      if(kind!=='revise'&&kind!=='minor'&&isSameScope())noteReceiptRevision(receipt,usedRevision);
      if((kind==='draft'||kind==='confirm')&&isSameScope()&&version&&submittedConfirmSnapshot!==null){
        confirmRevisionRef.current=usedRevision===undefined&&workspaceRevisionRef.current===undefined?undefined:liveRevision();
        setConfirmBaseline({versionId:version.id,snapshot:submittedConfirmSnapshot});
        unsaved.restore();
      }
      if(isSameScope())finish(({draft:'本版确认草稿已保存',confirm:'已保存本版需求方确认',revise:'新版本已建立，原版记录已保留',minor:'小版本已生成，沿用大版本实物与 QC；需求方确认请对小版本单独记录',archive:'已保存本版成果留档',sample:'已保存本版返样实物',qc:'已保存本版 QC 报告',edit:'开发计划已更新',close:closure.kind==='cancelled'?'开发案已取消':'开发案已归档',reopen:'开发案已恢复',qcDecide:decision.kind==='rework'?'已转为整改复检，原 QC 记录已保留':'本版已标记不采用，其他版本不受影响'})[kind]);
    }catch(cause){if(isSameScope()){const errObj=cause as {status?:unknown;statusCode?:unknown;code?:unknown;mistPendingCommand?:unknown}|null;if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){dialogSelfStepsRef.current=0;consumedRevisionRef.current=undefined;const refreshed=liveRevision();if(kind==='reopen'&&refreshed!==undefined)setReopenForm(prev=>prev?{...prev,expectedRevision:refreshed}:prev);else if(kind==='draft')confirmRevisionRef.current=refreshed;else dialogRevisionRef.current=refreshed;}const msg=cause instanceof Error?cause.message:'操作失败，原内容已保留';if(!errObj?.mistPendingCommand)dismissError?.(msg);setFailure(msg);}}finally{if(scopeEpochRef.current===epoch){busyRef.current=false;if(live.current)setBusy(false);}}
  };
  const uploadReport=async(files:File[])=>{if(!canRecordQcEarly||busyRef.current||saving||pending)return;if(files.length!==1){setFailure('每次请选择一份 QC 报告');return;}const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current;reportUploadScope.current=scope.current;busyRef.current=true;setBusy(true);try{const file=await uploadFile(files[0]);if(live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope){dialogSelfStepsRef.current+=1;setQc(previous=>({...previous,report:file.id}));reportUploadScope.current=null;}}catch(cause){if(live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope){reportUploadScope.current=null;setFailure(String(cause));}}finally{if(scopeEpochRef.current===epoch){busyRef.current=false;if(live.current)setBusy(false);}}};
  const mediaFile=state?(firstWorkspaceImage(state.files,version?.fileIds)||firstWorkspaceImage(state.files,dev?.fileIds)):undefined;
  const image=useWorkspaceImage(mediaFile,'cutout-display'),picture=image.src,pictureError=image.failed;
  const recoverWrite=async()=>{
    if(!pending||busyRef.current)return;
    const original=pending,epoch=scopeEpochRef.current,originalScope=activeScopeRef.current,legacyScope=scope.current;
    const isSameScope=()=>live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope;
    busyRef.current=true;setBusy(true);
    try{
      const receipt=await recover();if(!receipt||!live.current)return;
      const expected=validRevision(original.expectedRevision);
      if(isSameScope())noteReceiptRevision(receipt,expected);
      let feedback='';
      if(original.kind==='upload'){
        if(isSameScope()&&dialog!==null&&dialogRevisionRef.current!==undefined&&(expected===undefined||expected>=dialogRevisionRef.current)){
          dialogSelfStepsRef.current+=1;
        }
        const id=receipt.result.fileId||receipt.result.id;
        if(id&&reportUploadScope.current===legacyScope&&isSameScope())setQc(previous=>({...previous,report:id}));
        else if(id)feedback=`已恢复附件 ${id}；未自动关联当前版本，请核对后填写报告附件。`;
        if(isSameScope())reportUploadScope.current=null;
      }else if(isSameScope()){
        closeDialog();
        if(original.command?.type==='development.stage.handover'){
          handoverOpenedRef.current=false;
          handoverRevisionRef.current=undefined;
        }
        if((original.command?.type==='development.confirm'||original.command?.type==='development.saveConfirmationDraft')&&version){
          confirmRevisionRef.current=expected===undefined&&workspaceRevisionRef.current===undefined?undefined:liveRevision();
          setConfirmBaseline({versionId:version.id,snapshot:currentConfirmSnapshotRef.current});
          unsaved.restore();
        }
        if((original.command?.type==='development.revise'||original.command?.type==='development.version.recordMinor')&&receipt.result.devId&&receipt.result.versionId){if(confirmDirtyRef.current||dialogDirtyRef.current)unsaved.release();setVersionId(receipt.result.versionId);go('development/detail',receipt.result.devId,{versionId:receipt.result.versionId,...(route.customerId?{customerId:route.customerId}:{})});}
        toast('原操作已核对并更新');
      }
      if(isSameScope())setFailure(feedback);
    }catch(cause){if(isSameScope())setFailure(String(cause));}finally{if(scopeEpochRef.current===epoch){busyRef.current=false;if(live.current)setBusy(false);}}
  };
  const toProduct=async(input:{sku:string;name:string;supplierCode:string})=>{
    if(!canWrite||!dev||!version||busyRef.current||saving||pending)return;
    const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current,usedRevision=dialogRevisionRef.current;
    const isSameScope=()=>live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope;
    busyRef.current=true;setBusy(true);setFailure('');
    try{const canReadSuppliers=qcSession?qcSession.hasPermission('suppliers:read'):true;
      const supplier=state?.market?.suppliers?.find(item=>item.id===version.factoryId);
      const supplierUnavailable=supplier?(
        (supplier.status?productionSupplierUnavailableReason(supplier,supplierBusinessDay(businessNow())):(isServiceSupplier(supplier)?'服务商不能作为生产供应商':''))
        ||(state?supplierRelationArchivedReason(state,supplier.id,!canReadSuppliers):'')
        ||(state?relationHoldReason(state,{supplierId:supplier.id},!canReadSuppliers):'')
      ):'';
      const canAttachSupplier=canReadSuppliers&&Boolean(supplier&&!supplierUnavailable);
      const receipt=await runWithRevision({type:'market.product.fromVersion',payload:{devId:dev.id,versionId:version.id,sku:input.sku,name:input.name,...(canAttachSupplier&&supplier?{supplierId:supplier.id}:{}),...(canAttachSupplier&&input.supplierCode?{supplierCode:input.supplierCode}:{})}},usedRevision);
      if(isSameScope()){noteReceiptRevision(receipt,usedRevision);finish(`已从 ${version.label} 建立产品档案 ${input.sku}`);}}
    catch(cause){if(isSameScope()){const errObj=cause as {status?:unknown;statusCode?:unknown;code?:unknown;mistPendingCommand?:unknown}|null;if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){dialogSelfStepsRef.current=0;consumedRevisionRef.current=undefined;dialogRevisionRef.current=liveRevision();}const msg=cause instanceof Error?cause.message:'档案尚未建立，原内容已保留';if(!errObj?.mistPendingCommand)dismissError?.(msg);setFailure(msg);}}finally{if(scopeEpochRef.current===epoch){busyRef.current=false;if(live.current)setBusy(false);}}
  };
  const createRound=async(input:NewRoundInput,releaseGuard?:()=>void)=>{
    if(!canWrite||!dev||busyRef.current||saving||pending)return;
    const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current,usedRevision=resolveDialogRevision();
    const isSameScope=()=>live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope;
    busyRef.current=true;setBusy(true);setFailure('');
    try{const receipt=await runWithRevision({type:'development.round.create',payload:{devId:dev.id,...input}},usedRevision);
      if(isSameScope()){noteReceiptRevision(receipt,usedRevision);setRoundInitial(undefined);const id=receipt.result.versionId;releaseGuard?.();closeDialog();toast('新一轮已建立，之前各轮记录保持不变');if(id){if(confirmDirtyRef.current)unsaved.release();setVersionId(id);go('development/detail',dev.id,{versionId:id,...(route.customerId?{customerId:route.customerId}:{})});}}}
    catch(cause){if(isSameScope()){const errObj=cause as {status?:unknown;statusCode?:unknown;code?:unknown;mistPendingCommand?:unknown}|null;if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){dialogSelfStepsRef.current=0;consumedRevisionRef.current=undefined;dialogRevisionRef.current=liveRevision();}const msg=cause instanceof Error?cause.message:'本轮尚未建立，原内容已保留';if(!errObj?.mistPendingCommand)dismissError?.(msg);setFailure(msg);}}finally{if(scopeEpochRef.current===epoch){busyRef.current=false;if(live.current)setBusy(false);}}
  };
  const [roundEdit,setRoundEdit]=React.useState<MistRound|null>(null);
  React.useEffect(()=>{if(roundEdit===null)roundEditRevisionRef.current=undefined;},[roundEdit]);
  const saveRoundRequirements=async(requirements:string)=>{
    if(!canWrite||!dev||!roundEdit||busyRef.current||saving||pending)return;
    const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current,usedRevision=roundEditRevisionRef.current;
    const isSameScope=()=>live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope;
    busyRef.current=true;setBusy(true);setFailure('');
    try{const receipt=await runWithRevision({type:'development.round.updateRequirements',payload:{devId:dev.id,roundId:roundEdit.id,requirements}},usedRevision);if(isSameScope()){noteReceiptRevision(receipt,usedRevision);roundEditRevisionRef.current=undefined;setRoundEdit(null);toast('共同要求已修改；各工厂任务需逐厂同步后才更新');}}
    catch(cause){if(isSameScope()){const errObj=cause as {status?:unknown;statusCode?:unknown;code?:unknown;mistPendingCommand?:unknown}|null;if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){consumedRevisionRef.current=undefined;roundEditRevisionRef.current=liveRevision();}const msg=cause instanceof Error?cause.message:'共同要求尚未保存，原内容已保留';if(!errObj?.mistPendingCommand)dismissError?.(msg);setFailure(msg);}}finally{if(scopeEpochRef.current===epoch){busyRef.current=false;if(live.current)setBusy(false);}}
  };
  const syncRoundTask=async(target:MistVersion)=>{
    if(!canWrite||!dev||busyRef.current||saving||pending)return;
    const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current,usedRevision=liveRevision();
    const isSameScope=()=>live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope;
    busyRef.current=true;setBusy(true);setFailure('');
    try{const receipt=await runWithRevision({type:'development.version.syncRequirements',payload:{devId:dev.id,versionId:target.id}},usedRevision);if(isSameScope()){noteReceiptRevision(receipt,usedRevision);toast(`${target.label} 已同步共同要求`);}}
    catch(cause){if(isSameScope())toast(cause instanceof Error?cause.message:`${target.label} 尚未同步`);}finally{if(scopeEpochRef.current===epoch){busyRef.current=false;if(live.current)setBusy(false);}}
  };
  const openHandover=()=>{handoverOpenedRef.current=true;handoverRevisionRef.current=liveRevision();};
  const closeHandover=()=>{handoverOpenedRef.current=false;handoverRevisionRef.current=undefined;};
  const recordHandover=async(input:{stageIndex:number;quantity:number;unit:string;date:string;note:string})=>{
    if(!canWrite||!dev||!version||busyRef.current||saving||pending)return;
    const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current;
    if(!handoverOpenedRef.current){handoverOpenedRef.current=true;handoverRevisionRef.current=liveRevision();}
    const usedRevision=handoverRevisionRef.current;
    const isSameScope=()=>live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope;
    busyRef.current=true;setBusy(true);setFailure('');
    try{const receipt=await runWithRevision({type:'development.stage.handover',payload:{devId:dev.id,versionId:version.id,...input}},usedRevision);if(isSameScope()){closeHandover();noteReceiptRevision(receipt,usedRevision);toast('前道交接已登记');}}
    catch(cause){
      if(isSameScope()){
        const errObj=cause as {status?:unknown;statusCode?:unknown;code?:unknown;mistPendingCommand?:unknown}|null;
        if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){
          consumedRevisionRef.current=undefined;
          handoverRevisionRef.current=liveRevision();
        }
        const msg=cause instanceof Error?cause.message:'交接尚未保存';
        if(!errObj?.mistPendingCommand)dismissError?.(msg);
        setFailure(msg);
      }
      // Re-throw so DevStageChainCard keeps its form open and displays the inline error notice.
      throw cause;
    }
    finally{if(scopeEpochRef.current===epoch){busyRef.current=false;if(live.current)setBusy(false);}}
  };
  const generateNotice=async()=>{
    if(!canWrite||!dev||!version||busyRef.current||saving||pending)return;
    const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current,usedRevision=liveRevision();
    const isSameScope=()=>live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope;
    busyRef.current=true;setBusy(true);setFailure('');
    try{const receipt=await runWithRevision({type:'development.notice.generate',payload:{devId:dev.id,versionId:version.id}},usedRevision);if(isSameScope()){noteReceiptRevision(receipt,usedRevision);toast(`${version.label} 通知单已生成，旧版保留`);}}
    catch(cause){if(isSameScope())toast(cause instanceof Error?cause.message:'通知单尚未生成');}finally{if(scopeEpochRef.current===epoch){busyRef.current=false;if(live.current)setBusy(false);}}
  };
  const noticeFile=(fileId:string)=>state?.files.find(file=>file.id===fileId);
  const downloadScopedFile=(file:NonNullable<ReturnType<typeof noticeFile>>)=>{
    const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current;
    void downloadFile({...file,name:maskDevText(file.name)}).catch(cause=>{if(live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope)setFailure(cause instanceof Error?cause.message:String(cause));});
  };
  const downloadNotice=(fileId:string)=>{const file=noticeFile(fileId);if(!file){toast('通知单文件不可用或无权读取');return;}const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current;void downloadFile({...file,name:maskDevText(file.name)}).catch(cause=>{if(live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope)toast(cause instanceof Error?cause.message:'通知单下载失败');});};
  /** 打印：取归档原件，新窗口预览打印；弹窗受限或桌面端自动回退应用内 PDF 预览与打印。 */
  const printNotice=(fileId:string)=>{
    const file=noticeFile(fileId);if(!file){toast('通知单文件不可用或无权读取');return;}
    const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current,legacyScope=scope.current;
    const isSameScope=()=>live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope&&scope.current===legacyScope;
    const controller=new AbortController();
    printAbortRef.current.add(controller);
    const safeNoticeName=maskDevText(file.name);
    void pdfPreview.open({
      title:safeNoticeName||'开发通知单',
      filename:safeNoticeName||'development-notice.pdf',
      isCurrent:isSameScope,
      loadBlob:async()=>{
        if(typeof readFile==='function'){
          const blob=await readFile(file,{signal:controller.signal});
          return blob.type==='application/pdf'?blob:new Blob([blob],{type:'application/pdf'});
        }
        return await withRequestDeadline(controller,60_000,'通知单文件读取超时，请重试',async signal=>{
          const response=await fetch(fileUrl(file),{headers:getAuthHeaders(),credentials:'include',signal});
          if(response.status===401&&!signal.aborted&&!controller.signal.aborted)requestMistAuthRecheck();
          if(!response.ok)throw new Error('通知单文件读取失败');
          return new Blob([await response.arrayBuffer()],{type:'application/pdf'});
        });
      },
    }).catch(cause=>{
      if(isSameScope()&&!controller.signal.aborted){
        toast(cause instanceof Error?cause.message:'通知单打印失败');
      }else if(isSameScope()&&cause instanceof Error&&cause.message==='通知单文件读取超时，请重试'){
        toast(cause.message);
      }
    }).finally(()=>{
      printAbortRef.current.delete(controller);
    });
  };
  const uploadRoundFiles=async(files:File[])=>{
    if(!canWrite||busyRef.current||saving||hasPending)return [];
    const epoch=scopeEpochRef.current,originalScope=activeScopeRef.current;
    const isSameScope=()=>live.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===originalScope;
    busyRef.current=true;setBusy(true);setFailure('');const ids:string[]=[];
    try{
      for(const file of files){
        if(!isSameScope())return [];
        if(file.size>50*1024*1024)throw Error(`${file.name} 超过 50MB`);
        const saved=await uploadFile(file);
        if(!isSameScope())return [];
        dialogSelfStepsRef.current+=1;
        ids.push(saved.id);
      }
    }catch(cause){if(isSameScope())setFailure(cause instanceof Error?cause.message:'附件上传失败');return [];}
    finally{if(scopeEpochRef.current===epoch){busyRef.current=false;if(live.current)setBusy(false);}}
    return isSameScope()?ids:[];
  };
  const canOpenView=(view:View)=>!qcSession?.canAccessView||qcSession.canAccessView(view);
  const canReturnToCustomer=Boolean(route.customerId&&canOpenView(View.CRM));
  const backToSource=()=>unsaved.guard(()=>canReturnToCustomer?go('crm',route.customerId,{customerId:route.customerId}):go('development',undefined,dev?{section:developmentDomain(dev.values)}:undefined));
  const editFactories=edit.factories.split(/[、,，\n]/).map(value=>value.trim()).filter(Boolean);
  const factoryOptions=developmentFactoryOptions(state,editFactories,dev?developmentDomain(dev.values):'garment');
  const recovery=pending?<Button loading={busy||saving} onClick={()=>void recoverWrite()}>{uiText("核对原操作结果")}</Button>:null;
  if(!dev)return <MistPage><BackLink onClick={backToSource}>{uiText(canReturnToCustomer?'返回客户档案':'开发与寻样')}</BackLink><Card><DevelopmentDetailReadState key={JSON.stringify([qcSession?.sessionKey,qcSession?.user?.id,qcSession?.user?.companyId,workspace?.id,route.id])} state={state} loading={loading} error={error} refresh={refresh}/></Card></MistPage>;
  const files=(version?.fileIds||dev.fileIds).map(id=>state?.files.find(file=>file.id===id)).filter(file=>!!file),last=version?.confirmations.at(-1),steps=developmentStepStates(dev,version),history=visibleEntityEvents(state,event=>event.entityId===dev.id||event.entityId===version?.id,{canReadCustomers,canReadSuppliers:canReadProductSuppliers}).slice().sort((a,b)=>b.at.localeCompare(a.at));
  const openEdit=()=>{const nextEdit={goal:devGoalHasHidden?'':dev.goal,due:dev.due,factories:dev.values.factories.join('、')};setEdit(nextEdit);setEditBaseline(stableJson(nextEdit));dialogRevisionRef.current=liveRevision();dialogSelfStepsRef.current=0;setFailure('');setDialog('edit');};
  const openSample=()=>{const nextSample=sampleForm(version,dev);setSample(nextSample);setSampleBaseline(stableJson(nextSample));dialogRevisionRef.current=liveRevision();dialogSelfStepsRef.current=0;setFailure('');setDialog('sample');};
  const openArchive=()=>{dialogRevisionRef.current=liveRevision();dialogSelfStepsRef.current=0;setFailure('');setDialog('archive');};
  const currentFormError=confirmationFormError(form)||(needsForms&&!confirmSampleIds.length?'请选择本次确认针对的形态':null);
  const sameForms=JSON.stringify([...(last?.samples||[]).map(sample=>sample.sampleId)].sort())===JSON.stringify([...confirmSampleIds].sort());
  const sameConfirmation=last&&sameForms&&last.result===form.result&&last.confirmer===form.confirmer&&last.organization===form.organization&&last.basis===form.basis&&last.originalText===form.originalText&&(()=>{const a=Date.parse(last.confirmedAt),b=parseBusinessInputMs(form.confirmedAt);return Number.isFinite(a)&&Number.isFinite(b)&&a===b;})();
  const measurements=version?.qc?.measurements||[],measureStats=measurements.reduce((counts,row)=>{const difference=Math.abs(row.actual-row.standard),epsilon=row.tolerance===0?0:Number.EPSILON*Math.max(1,row.actual,row.standard,row.tolerance)*4;return{within:counts.within+(difference<=row.tolerance+epsilon?1:0),attention:counts.attention+(difference>row.tolerance*.5+epsilon?1:0)};},{within:0,attention:0});
  const links=developmentVersionLinks(state,version),productBlocker=productConversionBlocker(version,dev);
  const versionProductSupplier=version?state?.market?.suppliers?.find(item=>item.id===version.factoryId):undefined;
  const versionProductSupplierUnavailable=versionProductSupplier?(
    (versionProductSupplier.status?productionSupplierUnavailableReason(versionProductSupplier,supplierBusinessDay(businessNow())):(isServiceSupplier(versionProductSupplier)?'服务商不能作为生产供应商':''))
    ||(state?supplierRelationArchivedReason(state,versionProductSupplier.id,!canReadProductSuppliers):'')
    ||(state?relationHoldReason(state,{supplierId:versionProductSupplier.id},!canReadProductSuppliers):'')
  ):'';
  const canAttachProductSupplier=canReadProductSuppliers&&Boolean(versionProductSupplier&&!versionProductSupplierUnavailable);
  const productSupplierNotice=!canReadProductSuppliers?'无供应商查看权限，建立档案时不关联供应商':versionProductSupplierUnavailable?`本版工厂当前不可用（${versionProductSupplierUnavailable}），建立档案时不自动关联供应商`:!versionProductSupplier&&version?.factoryId?'本版工厂档案不可见，建立档案时不自动关联供应商':undefined;
  const qcFailed=version?.qc?.result==='reject'&&!version.qcDecision,qcAllowsConfirm=!!version?.qc&&version.qc.result!=='reject'&&!version.qcDecision;
  const resampleRound=version?.qcDecision?.roundId?state?.rounds?.find(round=>round.id===version.qcDecision!.roundId):undefined;
  const roundBlocker=developmentRoundBlocker(state!,dev);
  const parentVersion=version&&state?minorParent(state,version):undefined,childMinors=version&&state?minorVersions(state,version):[],minorBlocker=version&&state?minorVersionBlocker(state,dev,version):'请先选择版本';
  const stagePending=version?devStagePendingHandovers(version):[];
  const taskTarget=state?physicalFactoryTask(state,dev,version):undefined,taskPlan=workspace?.developmentTaskClosePlans?.[dev.id],factoryWorkBlocker=state&&version?developmentFactoryWorkBlocker(state,dev,version):null;
  const sampleBlocker=factoryWorkBlocker||(stagePending.length&&version?.stages?`请先登记前道交接：${stagePending.map(i=>`${canReadProductSuppliers?version.stages![i].factory:'已隐藏'} → ${canReadProductSuppliers?version.stages![i+1].factory:'已隐藏'}`).join('、')}`:version?.minor?`小版本沿用 ${parentVersion?.label||'大版本'} 实物，不登记新实物`:dev.billing?.request?DEVELOPMENT_BILLING_LOCK:undefined),qcBlocker=version?.minor?`小版本沿用 ${parentVersion?.label||'大版本'} QC 结论`:childMinors.length?`已有小版本 ${childMinors.map(item=>item.label).join('、')} 沿用本版 QC 结论，不能改写`:undefined;
  const sourceProduct=dev.values.sourceProductId?state?.market?.products.find(product=>product.id===dev.values.sourceProductId):undefined;
  const openResample=()=>{if(!version?.qc)return;dialogRevisionRef.current=liveRevision();dialogSelfStepsRef.current=0;setRoundAddedFactory(null);setFailure('');const chain=version.stages?.map(({factoryId,process})=>({factoryId,process}));const rawOpinion=version.qc.opinion||'';const safeOpinion=rawOpinion&&maskDevText(rawOpinion)===rawOpinion?rawOpinion:'见 QC 报告';setRoundInitial({factories:chain?chain.map(row=>row.factoryId):[version.factoryId],...(chain?{stages:chain}:{}),referenceVersionIds:[version.id],requirements:`QC 意见（${version.label}）：${safeOpinion}`,targetDate:dev.due||'',fileIds:[],resampleFromVersionId:version.id});setDialog('round');};
  const openDecision=(kind:'rework'|'abandon')=>{if(kind==='rework'&&factoryWorkBlocker){setFailure(factoryWorkBlocker);return;}dialogRevisionRef.current=liveRevision();dialogSelfStepsRef.current=0;setDecision({kind,note:''});setFailure('');setDialog('qcDecide');};
  const qcGate=!version?null:version.qcDecision?.kind==='abandon'?<Banner variant="status" tone="bad" title={uiText("本版已放弃 · 不采用")}>{maskDevText(version.qcDecision.note)||uiText('未填写原因')}{uiText("；其他版本不受影响。")}</Banner>
    :version.qcDecision?.kind==='resample'?<Banner variant="status" tone="neutral" title={uiText("本版 QC 不通过 · 已重新打样")} preserveText>{resampleRound?ui`已开第 ${resampleRound.number} 轮，请在新版本上记录 QC 与确认。`:uiText('已开新一轮。')}</Banner>
    :qcFailed?<><Banner tone="bad" title={uiText("QC 不通过 · 不能记录确认")} preserveText>{maskDevText(version.qc!.opinion)||uiText('请查看 QC 报告')}</Banner>{canWrite&&<div className="mist-row" role="group" aria-label={uiText("QC 不通过处理")} style={{flexWrap:'wrap',gap:8,marginTop:10}}>{!fabricDomain&&<Button size="sm" disabled={busy||!!factoryWorkBlocker} title={uiText(factoryWorkBlocker||undefined)} onClick={()=>openDecision('rework')}>{uiText("整改复检")}</Button>}<Button size="sm" disabled={busy||!!roundBlocker} title={uiText(roundBlocker||undefined)} onClick={openResample}>{uiText("重新打样")}</Button><Button size="sm" variant="danger" disabled={busy} onClick={()=>openDecision('abandon')}>{uiText("放弃本版")}</Button>{roundBlocker&&<span className="mist-note">{uiText(roundBlocker)}</span>}</div>}</>
    :version.qc?.result==='conditional'?<Banner variant="status" tone="warn" title={uiText("需关注 · QC 有保留通过")} preserveText>{maskDevText(version.qc.opinion)||uiText('请查看 QC 报告')}</Banner>
    :!version.qc?<Banner variant="status" tone="neutral" title={uiText(version.qcHistory?.length?'整改中 · 待复检':'QC 待评审')}>{uiText("QC 通过或有保留通过后才能记录需求方确认。")}</Banner>:null;
  const qcReviewedAt=version?.qc?safeLocalConfirmationTime(version.qc.reviewedAt):'';
  const canRecordQc=qcSession?.hasPermission(fabricDomain?'qc:fabric_chain:write':'qc:garment_chain:write')===true;
  const canQuote=qcSession?.hasPermission('quotations:write')===true&&canOpenView(View.Quotations),canOrder=qcSession?.hasPermission('orders:write')===true&&canOpenView(View.Orders);
  const versionApproved=!!version&&last?.result==='approved';
  const devAccess=workspace?.access;
  const myUserId=qcSession?.user?.id||'';
  const inDevTeamViews=(kind:string,recId?:string)=>Boolean(recId&&Object.values(devAccess?.teamViews??{}).some(refs=>refs?.some(r=>r.kind===kind&&r.id===recId)));
  const isDevCollabWritable=!Array.isArray(devAccess?.manageableCustomerIds)||(!!dev.customerId&&devAccess.manageableCustomerIds.includes(dev.customerId))||(!!myUserId&&dev.ownerId===myUserId)||inDevTeamViews('development',dev.id)||(state?.crm?.opportunities??[]).some(o=>((!!myUserId&&o.ownerId===myUserId)||inDevTeamViews('opportunity',o.id))&&(o.devIds??[]).includes(dev.id));
  const tradeBlockedReason=developmentInitiator(dev.values)==='customer'&&dev.customerId?(reopenCustomerArchived?'客户已停用':(state?relationHoldReason(state,{customerId:dev.customerId},!canReadCustomers):'')||(!isDevCollabWritable?'所选客户不在当前可维护范围内':'')):'';
  const openQc=()=>{if(!canRecordQc)return;if(version?.qc&&((version.qc.opinion&&maskDevText(version.qc.opinion)!==version.qc.opinion)||(version.qc.report&&maskDevText(version.qc.report)!==version.qc.report))){setFailure('当前 QC 报告含无权查看的往来方信息，暂不能修改');return;}const nextQc=qcForm(version?.qc,myName);setQc(nextQc);setQcBaseline(stableJson(nextQc));dialogRevisionRef.current=liveRevision();dialogSelfStepsRef.current=0;setFailure('');setDialog('qc');};
  const dialogShowsFailure=dialog==='confirm'||dialog==='revise'||dialog==='minor'||dialog==='archive'||dialog==='sample'||dialog==='qc'||dialog==='edit'||dialog==='qcDecide'||dialog==='reopen'||dialog==='close'||dialog==='taskEnd'||dialog==='taskReopen'||dialog==='product'||dialog==='round'||!!roundEdit;
  const pageFailure=(failure&&!dialogShowsFailure)?failure:(error&&dialog!=='reopen'&&dialog!=='close'&&dialog!=='taskEnd'&&dialog!=='taskReopen')?error:'';
  const setMeasurement=(key:string,patch:Partial<MeasurementDraft>)=>setQc(previous=>({...previous,measurements:previous.measurements.map(row=>row.key===key?{...row,...patch}:row)}));
  return <PageNavigationGuardContext.Provider value={registerChildGuard}><MistPage>
    <BackLink onClick={backToSource} onTopbarBack={backToSource}>{uiText(canReturnToCustomer?'返回客户档案':'开发与寻样')}</BackLink>
    <IdentityHeader thumb={<Thumb src={picture} icon={fabricDomain?Layers:Shirt} size="lg" />} meta={[developmentInitiator(dev.values)==='internal'?uiText(developmentInitiatorLabel(dev.values)):(canReadCustomers?dev.customer:(dev.customer?uiText('已隐藏'):'')),<Mono key="code"><span>{dev.code}</span></Mono>,<Mono key="style"><span>{maskDevText(dev.style)}</span></Mono>]} title={<span>{maskDevText(dev.name)}</span>} facts={[{label:'负责人',value:<><Avatar name={dev.owner} identityKey={dev.ownerId} size="xs" />{dev.owner}</>},{label:'目标日期',value:dev.due},{label:'发起方',value:uiText(developmentInitiatorLabel(dev.values))},{label:'费用',value:uiText(developmentCharged(dev.values)?'收费':'不收费')},{label:'状态',value:<Pill tone={dev.tone}>{dev.state}</Pill>}]} actions={<>{versionApproved&&canQuote&&<Button icon={FileText} disabled={busy||!!tradeBlockedReason} title={tradeBlockedReason?uiText(tradeBlockedReason):undefined} data-ai-guide="dev-detail.quote" data-ai-guide-label={uiText("发起报价")} onClick={()=>go('quotations',undefined,{section:'version:'+version.id,customerId:dev.customerId||undefined})}>{uiText("发起报价")}</Button>}{versionApproved&&canOrder&&<Button icon={ClipboardList} disabled={busy||!!tradeBlockedReason} title={tradeBlockedReason?uiText(tradeBlockedReason):undefined} data-ai-guide="dev-detail.order" data-ai-guide-label={uiText("直接下单")} onClick={()=>go('orders/new',undefined,{versionId:version.id,customerId:dev.customerId||undefined,section:fabricDomain?'fabric':'garment'})}>{uiText("直接下单")}</Button>}{canWrite&&<IconButton icon={Ellipsis} label={uiText("更多")} onClick={()=>setDialog('actions')} />}</>} />
    {sourceProduct&&(canOpenView(View.Products)?<TextLink onClick={()=>go('products',sourceProduct.id,{detail:'full'})}>{uiText('来源产品档案')} · {sourceProduct.sku} · {maskDevText(sourceProduct.name)}</TextLink>:<span className="mist-note">{uiText('来源产品档案')} · {sourceProduct.sku} · {maskDevText(sourceProduct.name)}</span>)}
    <Stepper steps={STAGES.map((label,index)=>({label,state:steps[index]}))} onSelect={index=>document.getElementById(['mist-dev-goal','mist-dev-sample','mist-dev-qc','mist-dev-confirmation','mist-dev-archive'][index])?.scrollIntoView({behavior:'smooth',block:'start'})} />
    {pageFailure&&!incomingEditing&&!referenceEditing&&<FailureNotice title={"操作未完成"} detail={pageFailure} />}
    {pending&&!saving&&dialog!=='close'&&dialog!=='taskEnd'&&dialog!=='taskReopen'&&!incomingEditing&&!referenceEditing&&<div className="mist-section"><Banner tone="warn" title={uiText("原操作结果尚待核对")} actions={recovery}>{uiText("已保留原请求，核对前请勿重复提交。")}</Banner></div>}
    {state&&compareOpen&&compareIds.length>=2&&<div className="mist-section"><DevCompareCard state={state} dev={dev} versionIds={compareIds} currentId={version?.id} canReadSuppliers={canReadProductSuppliers} onOpen={id=>chooseVersion(id,()=>reveal('mist-dev-version',true))} onClose={()=>setCompareOpen(false)}/></div>}
    <div className="mist-detail" data-dev-detail={dev.id}>
      <div>
        <Card clip id="mist-dev-version">
          {!picture?<div className="mist-stage" data-size="lg"><EmptyState icon={Layers} title={uiText(!mediaFile?'暂无图片':pictureError?'图片读取失败':'正在读取图片')} description={mediaFile?maskDevText(mediaFile.name):undefined} preserveDescription action={pictureError?<TextLink onClick={image.retry}>{uiText("重试")}</TextLink>:undefined} /></div>:<ObjectStage size="lg" src={picture} alt={maskDevText(dev.name)} preserveAlt caption={version?ui`${uiText(version.returnedAt?'返样实物':'计划版本')} · ${version.label}`:uiText('开发计划')} preserveCaption />}
          <div className="mist-vers" role="group" aria-label={uiText("版本")}>{versions.map(item=><button key={item.id} type="button" aria-pressed={version?.id===item.id} disabled={busy} onClick={()=>chooseVersion(item.id)}>{uiText(item.label)}{(flag=>flag&&<> <Pill tone={flag.tone}>{uiText(flag.label)}</Pill></>)(versionQcFlag(item))}</button>)}</div>
          {state&&version&&(source=><div className="mist-row" data-selection={version.label} style={{padding:'10px 22px 0',gap:8,flexWrap:'wrap',fontSize:12.5}}><span className="mist-muted">{uiText("正在查看")}</span><span>{uiText(source.roundLabel)} · {canReadProductSuppliers?source.factory:uiText('已隐藏')} · <Mono preserve>{version.label}</Mono></span><span className="mist-spacer" /><TextLink onClick={()=>locateInTimeline(version.label)}>{uiText("在时间线中定位")}</TextLink></div>)(versionSource(state,dev,version))}
          <KeyValue items={[{label:'工厂',value:!canReadProductSuppliers&&version?.factory?uiText('已隐藏'):(version?.factory||uiText('待安排'))},{label:'样品',value:version?(()=>{const unit=uiUnit(fabricDomain?version.sampleUnit||dev.values.sampleUnit||'单位待登记':(!version.returnedAt&&version.task?.sampleUnit)||'件');return `${version.sample||uiText('未登记')} · ${unit?`${version.sampleQuantity} ${unit}`:version.sampleQuantity}`;})():uiText('未建立版本')},...(fabricDomain?[{label:'实物形态',value:uiText(version?.sampleForm||dev.values.sampleForm||'待登记')}]:[{label:'尺码',value:version?.size||dev.values.sizeBase}]),{label:'面料',value:maskDevText(version?.fabric||dev.fabric)}]} />
          {version&&<DevStageChainCard state={state} version={version} today={localConfirmationTime().slice(0,10)} canWrite={canWrite&&!factoryWorkBlocker} canReadSuppliers={canReadProductSuppliers} busy={busy} onHandover={recordHandover} onHandoverOpen={openHandover} onHandoverClose={closeHandover}/>}
          {canWrite&&<CardFooter><span className="mist-spacer" /><Button size="sm" disabled={!version||busy||!!sampleBlocker} title={uiText(sampleBlocker)} icon={PackageCheck} data-ai-guide="dev-detail.sample" data-ai-guide-label={uiText("登记返样")} data-ai-sensitive="false" onClick={openSample}>{uiText("登记返样")}</Button></CardFooter>}
          {version?.minor&&<div className="mist-section" data-minor={version.label}><Banner variant="status" tone="neutral" title={ui`小版本 · 沿用 ${parentVersion?.label||uiText('大版本')} 实物与 QC 结论`} preserveTitle>{uiText("本次调整：")}{maskDevText(version.minor.change)}{uiText("。需求方确认须对 ")}{uiText(version.label)}{uiText(" 单独记录，不继承 ")}{parentVersion?.label||uiText('大版本')}{uiText(" 的确认。")}</Banner></div>}
          {!!childMinors.length&&<p className="mist-note" style={{padding:'0 22px 12px'}}>{uiText("本版小调整：")}{childMinors.map(item=>`${item.label}（${maskDevText(item.minor!.change)}）`).join('；')}</p>}
          {state&&<FactoryTaskEndFacts state={state} dev={dev} version={version}/>}
        </Card>
        {state&&<DevIncomingSamplesCard state={state} dev={dev} access={workspace?.developmentIncomingAccess} disabled={busy||referenceEditing} onEditingChange={setIncomingEditing}/>}
        {state&&<DevReferenceSamplesCard state={state} dev={dev} access={workspace?.developmentReferenceAccess} disabled={busy||incomingEditing} onEditingChange={setReferenceEditing}/>}
        {state&&<DevRoundsCard state={state} dev={dev} versionId={version?.id} busy={busy} writeLocked={writeLocked} canReadSuppliers={canReadProductSuppliers} onSelect={id=>chooseVersion(id,()=>reveal('mist-dev-version'))} compareIds={compareIds} onToggleCompare={(id,checked)=>updateCompare(checked?[...compareIds.filter(item=>item!==id),id]:compareIds.filter(item=>item!==id))} onCompare={()=>{setCompareOpen(true);reveal('mist-dev-compare',true);}} onClearCompare={()=>updateCompare([])} onCreate={canWrite?()=>{dialogRevisionRef.current=liveRevision();dialogSelfStepsRef.current=0;setRoundAddedFactory(null);setFailure('');setRoundInitial(undefined);setDialog('round');}:undefined} onEditRequirements={canWrite?round=>{roundEditRevisionRef.current=liveRevision();setFailure('');setRoundEdit(round);}:undefined} onSync={canWrite?target=>void syncRoundTask(target):undefined}/>}
        {fabricDomain&&<Card><CardHeader title={uiText("面料开发目标规格")}/><KeyValue items={[{label:'分类',value:maskDevText(dev.values.category)||uiText('待核实')},{label:'本版工厂要求',value:maskDevText(version?.note)||uiText('待记录')},{label:'目标成分',value:maskDevText(fabricRequirements?.composition)||uiText('待工厂分析')},{label:'克重原值',value:`${fabricRequirements?.weightValue||uiText('待分析')} ${fabricRequirements?.weightUnit||''}`},{label:'幅宽原值',value:`${fabricRequirements?.widthValue||uiText('待分析')} ${fabricRequirements?.widthUnit||''}`},{label:'纱支 / 组织',value:`${maskDevText(fabricRequirements?.yarn)||uiText('待分析')} / ${maskDevText(fabricRequirements?.weave)||uiText('待分析')}`},{label:'用途 / 手感',value:`${maskDevText(fabricRequirements?.usage)||'—'} / ${maskDevText(fabricRequirements?.handle)||'—'}`},{label:'后整理 / 性能',value:`${maskDevText(fabricRequirements?.finish)||'—'} / ${maskDevText(fabricRequirements?.performance)||'—'}`}]}/></Card>}
        <Card id="mist-dev-goal"><CardHeader title={uiText("开发目标")} /><p className="mist-sub" style={{padding:'10px 22px 20px',fontSize:13.5}}>{maskDevText(dev.goal)||uiText('尚未填写开发目标')}</p></Card>
        <Card id="mist-dev-sample"><CardHeader title={uiText("版本附件")} />{files.length?files.map(file=><div className="mist-row" key={file!.id} style={{padding:'10px 22px'}}><FileName file={file!} files={files} label={maskDevText(file!.name)} formatName={maskDevText} /><ImageRoleTag files={state?.files} ids={version?.fileIds||dev.fileIds} id={file!.id} /><span className="mist-spacer" /><TextLink icon={Download} onClick={()=>downloadScopedFile(file!)}>{uiText("下载")}</TextLink></div>):<EmptyState compact title={uiText("本版暂无附件")} />}</Card>
      </div>
      <div>
        <Card clip id="mist-dev-confirmation" style={version&&!version.qc&&!version.qcDecision?{order:1}:undefined}>
          <div className="mist-action-top"><span className="mist-eyebrow">{uiText("04 · 需求方确认")}</span><h2 className="mist-h1">{uiText("确认这一版。")}</h2><div className="mist-action-src"><b style={{fontWeight:500,color:'var(--mist-ink)'}}>{(!canReadProductSuppliers&&version?.factory?uiText('已隐藏'):(version?.factory||uiText('待安排工厂')))} · {version?.label||uiText('未建立版本')}</b><span className="mist-sep" /><Pill tone={version?.qc?.result==='reject'?'bad':version?.qc?.result==='conditional'?'warn':version?.qc?'ok':'neutral'}>{version?.qc?ui`QC ${uiText(safeQcLabel(version.qc.result))}`:uiText('QC 待评审')}</Pill>{version?.qc?.result==='conditional'&&<Pill tone="warn">{uiText("需关注")}</Pill>}</div></div>
          {qcGate&&<div style={{padding:'4px 24px 8px'}}>{qcGate}</div>}
          {!(qcFailed||version?.qcDecision)&&(canWrite?<><fieldset className="mist-form-lock" disabled={writeLocked}><div style={{padding:'4px 24px 0'}}><ChoiceCards ariaLabel={uiText("确认结论")} disabled={writeLocked} value={form.result} onChange={value=>set('result',value)} options={[{value:'approved',title:'认可',icon:CircleCheck},{value:'needs_adjustment',title:'需修改',icon:Pencil},{value:'rejected',title:'不采用',icon:X}]} /></div>
          <div style={{padding:'18px 24px 6px'}}><FormGrid>
            <Field label={uiText("实际确认人")} required error={touched&&!form.confirmer.trim()?'请填写确认人':undefined}><TextInput icon={Users} disabled={writeLocked} value={form.confirmer} onChange={event=>set('confirmer',event.target.value)} placeholder={uiText("客户或需求方联系人")} /></Field>
            <Field label={uiText("所属组织")}><TextInput icon={Building2} disabled={writeLocked} value={form.organization} onChange={event=>set('organization',event.target.value)} /></Field>
            <Field label={uiText("确认时间")} required><TextInput icon={Clock} disabled={writeLocked} type="datetime-local" value={form.confirmedAt} onChange={event=>set('confirmedAt',event.target.value)} /></Field>
            <Field label={uiText("确认依据")} required><TextInput icon={Paperclip} disabled={writeLocked} value={form.basis} onChange={event=>set('basis',event.target.value)} /></Field>
            {needsForms&&<div className="mist-field" data-full="true" role="group" aria-label={uiText("确认针对的形态")}><span className="mist-field-label">{uiText("确认针对的形态 ")}<span className="mist-muted">{uiText("（必选）")}</span></span>{versionSamples.map(item=><Checkbox key={item.id} disabled={writeLocked} checked={confirmSampleIds.includes(item.id)} label={ui`${uiText(item.form)} · ${item.code} · ${item.quantity} ${uiUnit(item.unit)}`.trim()} preserveLabel onChange={checked=>setConfirmSampleIds(previous=>checked?[...previous.filter(id=>id!==item.id),item.id]:previous.filter(id=>id!==item.id))} />)}</div>}
            <Field label={uiText("需求方原文")} full><TextArea disabled={writeLocked} value={form.originalText} onChange={event=>set('originalText',event.target.value)} placeholder={uiText("记录认可意见、修改要求或不采用原因")} /></Field>
          </FormGrid></div></fieldset>
          <CardFooter><span className="mist-note"><ShieldCheck className="mist-icon" data-size="xs" />{myName}{uiText("登记")}</span><span className="mist-spacer" /><Button variant="quiet" disabled={!version||writeLocked} data-ai-sensitive="true" onClick={()=>void act('draft')}>{uiText("存为草稿")}</Button><Button variant="primary" iconRight={ArrowRight} disabled={!version||writeLocked||!qcAllowsConfirm||!!currentFormError||!!sameConfirmation} data-ai-guide="dev-detail.confirm" data-ai-guide-label={uiText(sameConfirmation?'本版已记录':'保存确认')} onClick={()=>{dialogRevisionRef.current=confirmDirtyRef.current?confirmRevisionRef.current:liveRevision();setFailure('');setDialog('confirm');}}>{uiText(sameConfirmation?'本版已记录':'保存确认')}</Button></CardFooter></>:<div style={{padding:'8px 24px 18px'}}><span className="mist-note">{uiText('只读查看')}</span></div>)}
        </Card>
        <Card id="mist-dev-qc"><CardHeader title={uiText("QC 评审")} tools={<><span className="mist-muted" style={{fontSize:12.5}}>{version?.qc?ui`${version.qc.reviewer} · ${qcReviewedAt.slice(5,10).replace('-','/')} ${qcReviewedAt.slice(11)}`:uiText('待评审')}</span><Button size="sm" disabled={!canRecordQc||!version||busy||qcFailed||!!version?.qcDecision||!!version?.confirmations.length||!!qcBlocker} title={uiText(!canRecordQc?"需要对应业务线QC权限":qcBlocker)} data-ai-guide="dev-detail.qc" data-ai-guide-label={uiText(version?.qc?'更新报告':version?.qcHistory?.length?'提交复检':'录入报告')} data-ai-sensitive="false" onClick={openQc}>{uiText(version?.qc?'更新报告':version?.qcHistory?.length?'提交复检':'录入报告')}</Button></>}>{version?.qc&&<Pill tone={version.qc.result==='reject'?'bad':version.qc.result==='conditional'?'warn':'ok'}>{safeQcLabel(version.qc.result)}</Pill>}</CardHeader>
          {!fabricDomain&&<><SummaryNumbers items={[{label:'测量点',value:measurements.length},{label:'公差内',value:measureStats.within},{label:'需关注',value:measureStats.attention,tone:'warn'},{label:'外观缺陷',value:version?.qc?.appearanceDefects??'—'}]} />
          <MeasurementTable rows={measurements} /></>}
          {fabricDomain&&<KeyValue items={(version?.qc?.fabricMeasurements||[]).map(row=>({label:row.property,preserveLabel:true,value:`${row.actual} ${row.unit}`}))}/>}
          {/* Workbench reports retain generic measurements; do not hide them or assume a garment unit for fabric. */}
          {fabricDomain&&measurements.length>0&&<MeasurementTable rows={measurements} unit="" />}
          {fabricDomain&&!version?.qc?.fabricMeasurements?.length&&!measurements.length&&<p className="mist-note">{uiText("暂无实测记录")}</p>}
          {version?.qc?<><KeyValue items={[{label:'报告',value:maskDevText(state?.files.find(file=>file.id===version.qc!.report)?.name||version.qc.report)},{label:'评审意见',value:maskDevText(version.qc.opinion)||uiText('未记录')}]} />{state?.files.find(file=>file.id===version.qc!.report)&&<CardFooter><FileName file={state.files.find(file=>file.id===version.qc!.report)!} label={uiText("预览本版报告")} formatName={maskDevText} /><TextLink icon={Download} onClick={()=>downloadScopedFile(state.files.find(file=>file.id===version.qc!.report)!)}>{uiText("下载本版报告")}</TextLink></CardFooter>}</>:<CardFooter><span className="mist-note">{uiText("暂无 QC 报告")}</span></CardFooter>}
          {!!version?.qcHistory?.length&&<div className="mist-section"><CardHeader title={uiText("历次 QC")} /><Timeline events={version.qcHistory.slice().reverse().map(item=>({who:item.reviewer,when:businessWhen(item.reviewedAt),text:`${safeQcLabel(item.result)} · ${maskDevText(item.report)}\n${maskDevText(item.opinion)||uiText('未记录意见')}${item.decision?`\n${uiText('处理')}${interfaceLocale()==='en-US'?': ':'：'}${uiText(item.decision.kind==='rework'?'整改复检':item.decision.kind==='abandon'?'放弃本版':'重新打样')}${item.decision.note?` · ${maskDevText(item.decision.note)}`:''}`:''}`}))} /></div>}
        </Card>
        {state&&version&&<DevSampleFormsCard state={state} dev={dev} version={version} disabled={busy} pending={hasPending} canWrite={canWrite} run={run}/>}
        {state&&<div data-dev-billing><DevBillingCard state={state} dev={dev} disabled={busy} pending={hasPending} run={run}/></div>}
      </div>
      <div className="mist-detail-rail">
        <Card><CardHeader title={uiText("动态")} tools={<IconButton icon={History} label={uiText("定位动态记录")} size="sm" onClick={()=>document.getElementById('mist-dev-history')?.scrollIntoView({behavior:'smooth'})} />} /><div id="mist-dev-history">{history.length?<Timeline events={history.map(event=>({who:event.actor,when:businessWhen(event.at),text:event.text}))} />:<EmptyState compact title={uiText("暂无业务动态")} />}</div></Card>
        <Card><CardHeader title={uiText("确认记录")} />{version?.confirmations.length?<Timeline events={version.confirmations.slice().reverse().map(item=>{const hideCustomerConfirm=developmentInitiator(dev.values)!=='internal'&&!canReadCustomers;const who=hideCustomerConfirm?uiText('已隐藏'):maskDevText(item.confirmer);const org=hideCustomerConfirm?uiText('已隐藏'):maskDevText(item.organization);const basisText=hideCustomerConfirm?uiText('已隐藏'):maskDevText(item.basis);const origText=hideCustomerConfirm?(item.originalText?uiText('已隐藏'):''):maskDevText(item.originalText);return{who,when:businessWhen(item.confirmedAt),text:`${safeResultLabel(item.result)} · ${org}${item.samples?.length?`\n${uiText('针对形态')}${interfaceLocale()==='en-US'?': ':'：'}${item.samples.map(ref=>`${uiText(ref.form)} ${ref.code}`).join(interfaceLocale()==='en-US'?', ':'、')}`:''}\n${basisText}${origText?`\n${origText}`:''}`};})} />:<EmptyState compact title={uiText("本版暂无确认记录")} />}</Card>
        <Card id="mist-dev-archive"><CardHeader title={uiText("关联")} /><RelatedList items={[
            ...(links.product?[{icon:Archive,title:links.product.sku,sub:`${uiText('产品档案')} · ${maskDevText(links.product.name)}`,preserveSub:true,...(canOpenView(View.Products)?{onClick:()=>go('products',links.product!.id)}:{})}]:[]),
            ...links.samples.map(sample=>({icon:PackageCheck,title:sample.code,sub:`${uiText('本版实物样品')} · ${maskDevText(sample.name)}`,preserveSub:true,...(canOpenView(View.Samples)?{onClick:()=>go('samples',sample.id)}:{})})),
            ...links.qcTasks.map(task=>({icon:ShieldCheck,title:task.code,sub:`${uiText('QC 任务')} · ${canReadProductSuppliers?task.factory:uiText('已隐藏')}`,preserveSub:true,...(canOpenView(View.QcWorkbench)?{onClick:()=>go('qc-workbench',task.id,{section:task.kind})}:{})})),
            ...links.quotations.map(quote=>({icon:FileText,title:quote.code,sub:'引用本版的报价',...(canOpenView(View.Quotations)?{onClick:()=>go('quotations',quote.id)}:{})})),
            ...links.orders.map(order=>({icon:ClipboardList,title:order.code,sub:'引用本版的订单',...(canOpenView(View.Orders)?{onClick:()=>go('orders/detail',order.id)}:{})})),
            ...(dev.customerId?[{icon:Users,title:canReadCustomers?dev.customer:uiText('已隐藏'),sub:'客户档案',...(canReadCustomers&&canOpenView(View.CRM)?{onClick:()=>go('crm',dev.customerId,{customerId:dev.customerId})}:{})}]:[])]} />
          {links.product?<div className="mist-row" style={{padding:'6px 22px 10px',gap:8}}><span className="mist-note">{uiText("本版产品档案")}</span>{canOpenView(View.Products)?<TextLink onClick={()=>go('products',links.product!.id)}><Mono preserve>{links.product.sku}</Mono></TextLink>:<Mono preserve>{links.product.sku}</Mono>}</div>
            :canWrite?<div className="mist-row" style={{padding:'6px 22px 10px',gap:8,flexWrap:'wrap'}}><Button size="sm" icon={Archive} disabled={!version||busy||!!productBlocker} title={uiText(productBlocker||undefined)} data-ai-guide="dev-detail.to-product" data-ai-guide-label={uiText("转为产品档案")} onClick={()=>{dialogRevisionRef.current=liveRevision();setFailure('');setDialog('product');}}>{uiText("转为产品档案")}</Button>{productBlocker&&<span className="mist-note">{uiText(productBlocker)}</span>}</div>:null}<CardFooter><span className="mist-note">{version?.archivedAt?(()=>{const d=new Date(version.archivedAt);return Number.isFinite(d.getTime())?ui`本版已留档 · ${d.toLocaleDateString(interfaceLocale(),{timeZone:'Asia/Shanghai'})}`:uiText('本版已留档');})():uiText('本版尚未留档')}</span>{canWrite&&<Button size="sm" disabled={!version||busy||!!version.archivedAt} data-ai-guide="dev-detail.archive" data-ai-guide-label={uiText("成果留档")} onClick={openArchive}>{uiText("成果留档")}</Button>}</CardFooter></Card>
        {state&&<LinkedEmailsBlock state={state} variant="card" link={{kind:'development',id:dev.id}} defaultTo={canReadCustomers?((state.contacts||[]).find(c=>c.customerId===dev.customerId&&c.email)?.email||''):''} defaultSubject={`${dev.code} · ${maskDevText(dev.name)}`} extraLinks={dev.customerId?[{kind:'customer',id:dev.customerId}]:[]} />}
        {state&&!fabricDomain&&<GarmentTrimTasks key={dev.id} dev={dev}/>}
        {state&&version&&!fabricDomain&&<GarmentMaterials key={version.id} dev={dev} version={version}/>}
        {state&&version&&!version.minor&&<DevNoticeCard state={state} dev={dev} version={version} busy={writeLocked} onGenerate={canWrite?()=>void generateNotice():undefined} onDownload={downloadNotice} onPrint={printNotice}/>}
      </div>
    </div>
    <Dialog open={dialog==='confirm'} onClose={()=>!busy&&closeDialog()} icon={form.result==='rejected'?X:CircleCheck} tone={form.result==='rejected'?'bad':form.result==='needs_adjustment'?'warn':'ok'} title={ui`记录 ${version?.label||''}：${safeResultLabel(form.result)}？`} preserveTitle description={uiText("本次决定只记录在当前准确版本；原有报告和历史记录继续保留。")} footer={<>{recovery}<Button variant="quiet" disabled={busy} onClick={closeDialog}>{uiText("取消")}</Button><Button variant={form.result==='rejected'?'danger':'primary'} loading={busy} disabled={writeLocked} onClick={()=>void act('confirm')}>{uiText("确认提交")}</Button></>}>{failure&&<Banner tone="bad" title={uiText("确认尚未保存")} preserveText>{uiText(failure)}</Banner>}<KeyValue items={[{label:'实际确认人',value:form.confirmer},{label:'组织',value:form.organization},{label:'确认依据',value:form.basis}]} /></Dialog>
    <Dialog open={canWrite&&dialog==='actions'} onClose={closeDialog} title={uiText("开发版本操作")}><div className="mist-col"><Button disabled={!version||!!roundBlocker} title={uiText(roundBlocker||undefined)} onClick={()=>{dialogRevisionRef.current=liveRevision();setNote('');setNoteBaseline('');setFailure('');setDialog('revise');}}>{uiText("基于本版发起修改")}</Button>{!fabricDomain&&<><Button disabled={!!minorBlocker} title={uiText(minorBlocker||undefined)} onClick={()=>{dialogRevisionRef.current=liveRevision();setNote('');setNoteBaseline('');setFailure('');setDialog('minor');}}>{uiText("记录小调整")}</Button>{minorBlocker&&<p className="mist-note">{uiText(minorBlocker)}</p>}</>}<Button disabled={!version||!!version.archivedAt} onClick={openArchive}>{uiText("成果留档")}</Button><Button disabled={!!roundBlocker} title={uiText(roundBlocker||undefined)} onClick={()=>{dialogRevisionRef.current=liveRevision();dialogSelfStepsRef.current=0;setRoundAddedFactory(null);setFailure('');setDialog('round');}}>{uiText("开新一轮")}</Button><Button onClick={openEdit}>{uiText("编辑开发计划")}</Button>{!dev.closure&&<Button variant="quiet" disabled={busy||saving||loading||!!pending||!taskPlan||!taskTarget||!taskPlan.tasks.some(t=>t.versionId===taskTarget.id)} onClick={()=>setDialog('taskEnd')}>{uiText('结束工厂任务')}</Button>}{taskTarget?.taskEnd&&<Button variant="quiet" disabled={busy||saving||loading||!!pending||!taskPlan||!!dev.closure||!!taskTarget.archivedAt||taskTarget.qcDecision?.kind==='abandon'||taskTarget.qcDecision?.kind==='resample'} title={uiText(dev.closure?'请先恢复开发案':undefined)} onClick={()=>setDialog('taskReopen')}>{uiText('恢复工厂任务')}</Button>}{roundBlocker&&<p className="mist-note">{uiText(roundBlocker)}</p>}{dev.closure&&canReopen&&<Button variant="quiet" disabled={busy||saving||loading||!!pending||!!error||!reopenSource||reopenCustomerArchived||renderLiveRevision===undefined} title={uiText(reopenCustomerArchived?'客户已停用，请先恢复关系档案后再恢复开发案':!reopenSource?'关闭记录无法核对，暂不能恢复':undefined)} onClick={openReopen}>{uiText('恢复开发案')}</Button>}{!dev.closure&&<><Button variant="quiet" disabled={busy||saving||loading||!!pending||!taskPlan} onClick={()=>{setClosure({kind:'cancelled',reason:''});setFailure('');setDialog('close');}}>{uiText("取消开发案")}</Button><Button variant="quiet" disabled={busy||saving||loading||!!pending||!taskPlan} onClick={()=>{setClosure({kind:'archived',reason:''});setFailure('');setDialog('close');}}>{uiText("归档开发案")}</Button></>}</div></Dialog>
    <Dialog open={dialog==='reopen'} onClose={closeGuardedDialog} title={uiText('恢复开发案')} footer={<>{recovery}<Button variant="quiet" disabled={busy} onClick={closeGuardedDialog}>{uiText('取消')}</Button><Button variant="primary" loading={busy} disabled={!canReopen||writeLocked||loading||!!error||reopenCustomerArchived||!reopenForm?.reason.trim()||reopenChanged} onClick={()=>void act('reopen')}>{uiText('确认恢复')}</Button></>}>
      {(failure||error||reopenChanged||reopenCustomerArchived)&&<Banner tone="bad" title={uiText('尚未恢复')} preserveText>{uiText(failure||error||(reopenCustomerArchived?'客户已停用，不能恢复该客户名下的开发案':'关闭记录或当前版本已变化，请重新打开窗口核对'))}</Banner>}
      <Field label={uiText('恢复原因')} required full><TextArea aria-label={uiText('恢复原因')} aria-required disabled={writeLocked} value={reopenForm?.reason||''} onChange={event=>setReopenForm(previous=>previous?{...previous,reason:event.target.value}:null)} /></Field>
    </Dialog>
    {state&&<DevTaskEndDialog open={dialog==='close'||dialog==='taskEnd'||dialog==='taskReopen'} mode={dialog==='taskEnd'?'task':dialog==='taskReopen'?'reopenTask':'case'} caseKind={closure.kind} state={state} dev={dev} version={version} onClose={closeDialog}/>}
    <Dialog open={dialog==='qcDecide'} onClose={closeGuardedDialog} icon={decision.kind==='rework'?Pencil:X} tone={decision.kind==='rework'?'warn':'bad'} title={decision.kind==='rework'?ui`整改复检 ${version?.label||''}`:ui`放弃 ${version?.label||''}`} preserveTitle description={uiText(decision.kind==='rework'?'工厂在同一版本上整改，再提交 QC；本次不通过记录会保留。':'本版标记为不采用，其他版本不受影响。')} footer={<><Button variant="quiet" disabled={busy} onClick={closeGuardedDialog}>{uiText("取消")}</Button><Button variant={decision.kind==='abandon'?'danger':'primary'} loading={busy} disabled={writeLocked||(decision.kind==='abandon'&&!decision.note.trim())} onClick={()=>void act('qcDecide')}>{uiText(decision.kind==='rework'?'确认整改复检':'确认放弃本版')}</Button></>}>
      {failure&&<Banner tone="bad" title={uiText("尚未保存")} preserveText>{uiText(failure)}</Banner>}
      <Field label={uiText(decision.kind==='rework'?'整改要求':'放弃原因')} required={decision.kind==='abandon'} full><TextArea disabled={writeLocked} value={decision.note} onChange={event=>setDecision(previous=>({...previous,note:event.target.value}))} placeholder={uiText(decision.kind==='rework'?'例如：袖长按 QC 意见改短 1cm':'例如：工厂工艺无法达到要求')} /></Field>
    </Dialog>
    <ToProductDialog open={dialog==='product'} version={version} busy={busy} writeLocked={writeLocked} canSupplierCode={canAttachProductSupplier} supplierNotice={productSupplierNotice} failure={failure} onClose={closeDialog} onSubmit={input=>void toProduct(input)} />
    <RoundRequirementsDialog round={roundEdit} state={state} busy={busy} writeLocked={writeLocked} failure={roundEdit?failure:''} onClose={()=>{roundEditRevisionRef.current=undefined;setRoundEdit(null);}} onSubmit={value=>void saveRoundRequirements(value)}/>
    {state&&<NewRoundDialog open={canWrite&&dialog==='round'} initial={roundInitial} addedFactory={roundAddedFactory} state={state} dev={dev} busy={busy} writeLocked={writeLocked} canAddFactory={canAddFactory&&canReadProductSuppliers} canReadSuppliers={canReadProductSuppliers} failure={failure} factoryOptions={developmentFactoryOptions(state,[...dev.values.factories,...(roundInitial?.factories||[]),...(roundInitial?.stages||[]).map(row=>row.factoryId)],fabricDomain?'fabric':'garment')} onClose={()=>{closeDialog();setRoundInitial(undefined);}} onAddFactory={()=>setFactoryDialog(true)} onSubmit={(input,releaseGuard)=>void createRound(input,releaseGuard)} onUpload={uploadRoundFiles}/>}
    <Dialog open={dialog==='revise'} onClose={closeGuardedDialog} title={ui`基于 ${version?.label||''} 发起新一版`} preserveTitle description={uiText("原版与其确认、报告继续保留。")} footer={<>{recovery}<Button variant="quiet" disabled={busy} onClick={closeGuardedDialog}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={writeLocked||!note.trim()} onClick={()=>void act('revise')}>{uiText("建立新版本")}</Button></>}>{failure&&<Banner tone="bad" title={uiText("新版本尚未建立")} preserveText>{uiText(failure)}</Banner>}<Field label={uiText("本次修改要求")} required><TextArea disabled={writeLocked} value={note} onChange={event=>setNote(event.target.value)} /></Field></Dialog>
    <Dialog open={dialog==='minor'} onClose={closeGuardedDialog} title={ui`在 ${version?.label||''} 上记录小调整`} preserveTitle description={ui`生成 ${version?`${version.label}.${childMinors.length+1}`:''}：沿用 ${version?.label||''} 实物与 QC 结论，不登记新实物、不新建封样；需求方确认须对小版本单独记录。`} preserveDescription footer={<>{recovery}<Button variant="quiet" disabled={busy} onClick={closeGuardedDialog}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={writeLocked||!note.trim()} onClick={()=>void act('minor')}>{uiText("生成小版本")}</Button></>}>{failure&&dialog==='minor'&&<Banner tone="bad" title={uiText("未生成")} preserveText>{uiText(failure)}</Banner>}<Field label={uiText("改了什么")} required><TextArea disabled={writeLocked} value={note} onChange={event=>setNote(event.target.value)} placeholder={uiText("例如：领口改小 0.5cm")} /></Field></Dialog>
    <Dialog open={dialog==='archive'} onClose={()=>!busy&&closeDialog()} title={ui`将 ${version?.label||''} 留档？`} preserveTitle description={uiText("按当前版本记录保存成果，保留所依据的实物、报告和需求方决定。")} footer={<>{recovery}<Button variant="quiet" disabled={busy} onClick={closeDialog}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={writeLocked} onClick={()=>void act('archive')}>{uiText("确认留档")}</Button></>}>{failure&&<Banner tone="bad" title={uiText("尚未留档")} preserveText>{uiText(failure)}</Banner>}</Dialog>
    <Dialog open={dialog==='sample'} onClose={closeGuardedDialog} title={ui`登记 ${version?.label||''} 返样实物`} preserveTitle footer={<>{recovery}<Button variant="quiet" disabled={busy} onClick={closeGuardedDialog}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={writeLocked} onClick={()=>void act('sample')}>{uiText("保存返样")}</Button></>}>{failure&&<Banner tone="bad" title={uiText("返样尚未保存")} preserveText>{uiText(failure)}</Banner>}<fieldset className="mist-form-lock" disabled={writeLocked}><FormGrid><Field label={uiText("实物编号")} required><TextInput disabled={writeLocked} value={sample.sample} onChange={event=>setSample(previous=>({...previous,sample:event.target.value}))} /></Field><Field label={uiText(fabricDomain?"数量 / 长度":"数量")} required><TextInput disabled={writeLocked} type="number" min={fabricDomain?"0.0001":"1"} step={fabricDomain&&sampleUnitAllowsDecimal(sample.unit)?"any":"1"} value={sample.quantity} onChange={event=>setSample(previous=>({...previous,quantity:event.target.value}))} /></Field>{fabricDomain&&<><Field label={uiText("实际样品形态")} required><OptionInput ariaLabel="实际样品形态" disabled={writeLocked} options={FABRIC_SAMPLE_FORMS} value={sample.form} onChange={form=>setSample(v=>({...v,form,unit:sampleFormUnit(form)}))}/></Field><Field label={uiText("实际单位")} required><Select aria-label={uiText("实际单位")} disabled={writeLocked} value={sample.unit} options={sampleUnitsFor("fabric",sample.form).map(u=>({value:u,label:uiUnit(u)}))} onChange={e=>setSample(v=>({...v,unit:e.target.value}))}/></Field><Field label={uiText("实际位置")}><TextInput disabled={writeLocked} value={sample.location} onChange={e=>setSample(v=>({...v,location:e.target.value}))}/></Field><Field label={uiText("实际颜色")}><TextInput disabled={writeLocked} value={sample.color} onChange={e=>setSample(v=>({...v,color:e.target.value}))}/></Field></>}<Field label={uiText("返样时间")} required full><TextInput disabled={writeLocked} type="datetime-local" value={sample.returnedAt} onChange={event=>setSample(previous=>({...previous,returnedAt:event.target.value}))} /></Field></FormGrid></fieldset></Dialog>
    <Dialog open={dialog==='qc'} onClose={closeGuardedDialog} width={860} title={ui`录入 ${version?.label||''} QC 报告`} preserveTitle footer={<>{recovery}<Button variant="quiet" disabled={busy} onClick={closeGuardedDialog}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={writeLocked} onClick={()=>void act('qc')}>{uiText("保存报告")}</Button></>}>
      {failure&&<Banner tone="bad" title={uiText("报告尚未保存")} preserveText>{uiText(failure)}</Banner>}
      <fieldset className="mist-form-lock" disabled={writeLocked}>
      <FormGrid><Field label={uiText("总体结论")} required hint={uiText(fabricDomain?"由评审人独立填写，不由实测数值自动判定":"由评审人独立填写，不由尺寸或公差自动判定")}><Select disabled={writeLocked} value={qc.result} onChange={event=>setQc(previous=>({...previous,result:event.target.value as MistQc['result']}))} options={[{value:'pass',label:'通过'},{value:'conditional',label:'有保留通过'},{value:'reject',label:'不通过'}]} /></Field><Field label={uiText("评审人")} required><TextInput disabled={writeLocked} value={qc.reviewer} onChange={event=>setQc(previous=>({...previous,reviewer:event.target.value}))} /></Field><Field label={uiText("评审时间")} required><TextInput disabled={writeLocked} type="datetime-local" value={qc.reviewedAt} onChange={event=>setQc(previous=>({...previous,reviewedAt:event.target.value}))} /></Field><Field label={uiText("报告编号或附件")} required><TextInput disabled={writeLocked} value={qc.report} onChange={event=>setQc(previous=>({...previous,report:event.target.value}))} /></Field><Field label={uiText("评审意见")} full><TextArea disabled={writeLocked} value={qc.opinion} onChange={event=>setQc(previous=>({...previous,opinion:event.target.value}))} /></Field>{!fabricDomain&&<Field label={uiText("外观缺陷数量")} hint={uiText("未记录请留空，已检查且无缺陷请填 0")}><TextInput disabled={writeLocked} type="number" min="0" step="1" value={qc.appearanceDefects} onChange={event=>setQc(previous=>({...previous,appearanceDefects:event.target.value}))} /></Field>}</FormGrid>
      {!fabricDomain&&<div className="mist-section"><CardHeader title={uiText("尺寸测量")} />{qc.measurements.map((row,index)=><div key={row.key} className="mist-section"><div className="mist-row"><span className="mist-h2">{uiText("测量点 ")}{uiText(index+1)}</span><span className="mist-spacer" /><IconButton icon={Trash2} label={ui`删除测量点 ${index+1}`} disabled={writeLocked} onClick={()=>setQc(previous=>({...previous,measurements:previous.measurements.filter(item=>item.key!==row.key)}))} /></div><FormGrid><Field label={ui`部位 ${index+1}`} required full><TextInput disabled={writeLocked} value={row.point} onChange={event=>setMeasurement(row.key,{point:event.target.value})} /></Field><Field label={ui`标准 ${index+1}（cm）`} required><TextInput disabled={writeLocked} type="number" min="0" step="any" value={row.standard} onChange={event=>setMeasurement(row.key,{standard:event.target.value})} /></Field><Field label={ui`实测 ${index+1}（cm）`} required><TextInput disabled={writeLocked} type="number" min="0" step="any" value={row.actual} onChange={event=>setMeasurement(row.key,{actual:event.target.value})} /></Field><Field label={ui`公差 ${index+1}（±cm）`} required><TextInput disabled={writeLocked} type="number" min="0" step="any" value={row.tolerance} onChange={event=>setMeasurement(row.key,{tolerance:event.target.value})} /></Field></FormGrid></div>)}<Button icon={Plus} disabled={writeLocked||qc.measurements.length>=200} data-ai-guide="dev-detail.qc.add-measurement" data-ai-guide-label={uiText("添加测量点")} onClick={()=>setQc(previous=>({...previous,measurements:[...previous.measurements,newMeasurement()]}))}>{uiText("添加测量点")}</Button></div>}
      {fabricDomain&&<div className="mist-section"><CardHeader title={uiText("面料实测")}/>{qc.fabricMeasurements.map((row,index)=><div key={row.key} className="mist-section"><FormGrid><Field label={ui`实测项目 ${index+1}`}><TextInput disabled={writeLocked} value={row.property} onChange={e=>setQc(v=>({...v,fabricMeasurements:v.fabricMeasurements.map(r=>r.key===row.key?{...r,property:e.target.value}:r)}))}/></Field><Field label={ui`实测值 ${index+1}`}><TextInput disabled={writeLocked} inputMode="decimal" value={row.actual} onChange={e=>setQc(v=>({...v,fabricMeasurements:v.fabricMeasurements.map(r=>r.key===row.key?{...r,actual:e.target.value}:r)}))}/></Field><Field label={ui`原单位 ${index+1}`}><TextInput disabled={writeLocked} value={row.unit} onChange={e=>setQc(v=>({...v,fabricMeasurements:v.fabricMeasurements.map(r=>r.key===row.key?{...r,unit:e.target.value}:r)}))}/></Field><Button variant="quiet" disabled={writeLocked} onClick={()=>setQc(v=>({...v,fabricMeasurements:v.fabricMeasurements.filter(r=>r.key!==row.key)}))}>{uiText("移除此项")}</Button></FormGrid></div>)}<Button className="mist-section" icon={Plus} disabled={writeLocked||qc.fabricMeasurements.length>=200} onClick={()=>setQc(v=>({...v,fabricMeasurements:[...v.fabricMeasurements,{key:newDraftKey(),property:'',actual:'',unit:''}]}))}>{uiText("添加面料实测")}</Button></div>}
      </fieldset>
      <UploadZone disabled={writeLocked || !canRecordQc} hint={uiText("可选择一份 QC 报告文件")} onFiles={files=>{if(!writeLocked&&canRecordQc)void uploadReport(files);}} />
    </Dialog>
    <InlineDevelopmentFactoryDialog open={factoryDialog} domain={fabricDomain?'fabric':'garment'} onClose={()=>setFactoryDialog(false)} onCommittedRevision={nextRev=>{noteReceiptRevision({revision:nextRev},dialogRevisionRef.current);}} onCreated={(_name,id)=>{dialogSelfStepsRef.current+=1;if(dialog==='round')setRoundAddedFactory(prev=>({id,seq:(prev?.seq??0)+1}));else setEdit(previous=>({...previous,factories:[...new Set([...editFactories,id])].join('、')}));}}/>
    <Dialog open={dialog==='edit'} onClose={closeGuardedDialog} title={uiText("编辑开发计划")} footer={<>{recovery}<Button variant="quiet" disabled={busy} onClick={closeGuardedDialog}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={writeLocked} onClick={()=>void act('edit')}>{uiText("保存计划")}</Button></>}>{failure&&<Banner tone="bad" title={uiText("计划尚未保存")} preserveText>{uiText(failure)}</Banner>}<fieldset className="mist-form-lock" disabled={writeLocked}><FormGrid><Field label={uiText("目标日期")}><TextInput disabled={writeLocked} type="date" value={edit.due} onChange={event=>setEdit(previous=>({...previous,due:event.target.value}))} /></Field>{canReadProductSuppliers&&<div className="mist-field" data-full="true" role="group" aria-label={uiText("参与工厂")}><span className="mist-field-label">{uiText("参与工厂")}</span>{factoryOptions.map(factory=><Checkbox key={factory.id} checked={editFactories.includes(factory.id)} disabled={writeLocked||(factory.unavailable&&!editFactories.includes(factory.id))} label={factory.unavailable?ui`${factory.name} · 当前不可用`:factory.historical?ui`${factory.name} · 历史工厂`:factory.name} preserveLabel onChange={checked=>setEdit(previous=>({...previous,factories:(checked?[...editFactories,factory.id]:editFactories.filter(id=>id!==factory.id)).join('、')}))}/>)}{!factoryOptions.length&&<p className="mist-note">{uiText("尚无实际工厂，请先添加。")}</p>}{canAddFactory&&<Button disabled={writeLocked} style={{alignSelf:'flex-start'}} onClick={()=>setFactoryDialog(true)}>{uiText("新增工厂")}</Button>}</div>}<Field label={uiText("开发目标")} full><TextArea disabled={writeLocked||devGoalHasHidden} placeholder={devGoalHasHidden?uiText("含保密信息，当前不可改写"):undefined} value={devGoalHasHidden?'':edit.goal} onChange={event=>setEdit(previous=>({...previous,goal:event.target.value}))} /></Field></FormGrid></fieldset></Dialog>
    {unsaved.dialog}
    {pdfPreview.dialog}
  </MistPage></PageNavigationGuardContext.Provider>;
}
