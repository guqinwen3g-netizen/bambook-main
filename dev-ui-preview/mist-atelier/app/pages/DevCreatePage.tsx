import { activeCustomers } from '../runtime/activeCustomers';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/** T9: the original five-step Mist composition, backed by the shared workspace. */
import React from 'react';
import { View } from '../../../../types';
import {DEVELOPMENT_REQUEST_TYPES,developmentCharged,developmentInitiator,developmentInitiatorLabel,developmentDomain,emptyFabricRequirements,fabricRequirementError,validFabricSample,type DevelopmentDomain,type FabricDevelopmentRequirements} from '../../../../server/src/shared/mistDevelopmentDomain';
import { ArrowLeft, ArrowRight, Building2, CalendarDays, Download, Factory, Palette, Ruler, Tag, Trash2, Users } from 'lucide-react';
import { FormFooter, BackLink, Banner, Button, Card, Checkbox, ChoiceCards, Dialog, Field, FormGrid, FormSection, KeyValue, MistPage, PageHeader, Select, TextArea, TextInput, TextLink, UploadZone, VerticalSteps, useToast } from '../../../../components/mist';
import { isServiceSupplier, productionSupplierUnavailableReason, supplierBusinessDay, supplierStatusOn } from '../../../../server/src/shared/mistSupplierStatus';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../server/src/shared/mistRelationHold';
import type { DevelopmentValues, MistFile, MistState } from '../../../../server/src/shared/mistWorkspace';
import { useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import {useEditorStepFocus} from '../runtime/editorFocus';
import {usePageNavigationGuard} from '../../../../components/mist/pageNavigation';
import { ImageRoleTag, imageRole } from './modules/PrimaryImage';
import { withPrimaryImage } from '../../../../server/src/shared/mistPrimaryImage';
import { useNav } from '../nav';
import { FileName } from '../runtime/files';
import { OptionInput } from './OptionInput';
import { CompositionInput, PresetTextInput } from './modules/SpecInputs';
import { DevSampleModeChoice, DevStageChainEditor, emptyStagePlan } from './DevStageChain';
import { devStageChainText, devStagePlanError, devStagesOf } from '../../../../server/src/shared/mistDevelopmentStages';
import { businessDate, businessNow } from '../runtime/businessClock';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { COMMON_COLORS, CURRENCIES, DEV_SIZE_BASES, FABRIC_CATEGORIES, FABRIC_HANDLES, FABRIC_PRICE_UNITS, FABRIC_SAMPLE_FORMS, FABRIC_WEIGHT_PRESETS, FABRIC_WIDTH_PRESETS, FINISHES, GARMENT_CATEGORIES, WEAVES, WEIGHT_UNITS, WIDTH_UNITS, YARN_COUNTS, sampleFormUnit, seasonOptions } from '../runtime/tradeOptions';
import { FailureNotice } from '../runtime/FailureNotice';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { isOrderWritableInScope } from './modules/PricingPage';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const createFormSnapshot = (values: DevelopmentFormValues, fileIds: string[]) =>
  stableJson({ values, fileIds });

const STEPS = [{id:'basic',label:'基本信息'},{id:'style',label:'款式与面料'},{id:'plan',label:'工厂与计划'},{id:'files',label:'附件'},{id:'review',label:'确认提交'}];
type DevelopmentFormValues = Omit<DevelopmentValues,'collaborators'|'sampleQuantity'> & {collaborators:string;sampleQuantity:string};
const emptyForm = (customer='',domain:DevelopmentDomain='garment'):DevelopmentFormValues => ({...(domain==='fabric'?{domain,sampleForm:'米样',sampleUnit:'米',targetCurrency:'',targetUnit:'',fabricRequirements:emptyFabricRequirements()}:{}),initiator:'customer',name:'',customer,style:'',season:'AW27',category:domain==='fabric'?'':'大衣',fabric:'',color:'',target:'',factories:[],due:'',kind:'new',goal:'',sizeBase:domain==='fabric'?'':'M（常规）',collaborators:'',sampleQuantity:'2'});
function formFromProduct(product:MistState['market']['products'][number], customerId:string, canReadCustomers=true):DevelopmentFormValues {
  const domain=product.category==='fabric'?'fabric':'garment', form=emptyForm(customerId,domain), specs=product.specs||{};
  const result={...form,sourceProductId:product.id,name:product.name,color:product.color,season:product.season,
    style:canReadCustomers?(product.customerCodes?.find(c=>c.customerId===customerId)?.code||''):'',
    category:domain==='garment'?specs.garmentCategory||'':'',fabric:domain==='garment'?specs.mainFabric||'':''};
  if(domain==='fabric'){
    const requirements=emptyFabricRequirements();
    if(product.composition&&!fabricRequirementError({...requirements,composition:product.composition}))requirements.composition=product.composition;
    result.fabricRequirements={...requirements,yarn:specs.yarn||requirements.yarn,weave:specs.weave||requirements.weave,finish:specs.finish||'',
      weightValue:specs.weight||'',weightUnit:specs.weight?'g/m²':'',widthValue:specs.width||'',widthUnit:specs.width?'cm':''};
  }
  return result;
}
const fromValues = (values:DevelopmentValues):DevelopmentFormValues => ({...values,factories:[...(values.factories||[])],collaborators:(values.collaborators||[]).join('、'),sampleQuantity:String(values.sampleQuantity??'')});
const toValues = (values:DevelopmentFormValues):DevelopmentValues => ({...values,collaborators:values.collaborators.split(/[、,，\n]/).map(value=>value.trim()).filter(Boolean),sampleQuantity:Number(values.sampleQuantity)});

export function developmentFormErrors(values: DevelopmentFormValues, step: string) {
  const errors:Record<string,string>={};
  if(step==='basic'){
    if(!values.name.trim())errors.name='请填写开发对象名称';
    if(developmentInitiator(values)==='customer'){
      if(!values.customer.trim())errors.customer='请选择客户';
      if(values.initiator&&!values.requestType)errors.requestType='请选择客户要求类型';
      if(values.requestType==='other'&&!values.requestNote?.trim())errors.requestNote='请说明具体要求';
    }else if(!values.requester?.trim())errors.requester='请填写内部需求方';
    if(developmentDomain(values)==='garment'&&!values.style.trim())errors.style='请填写客户款号';
    if(values.kind!=='new'&&!values.sourceDevId)errors.sourceDevId='请选择参考开发案';
  }
  if(step==='style'){
    if(developmentDomain(values)==='garment'&&!values.fabric.trim())errors.fabric='请填写面料，或注明待寻样';
    if(values.target&&(!/^\d+(\.\d+)?$/.test(values.target)||Number(values.target)<=0))errors.target='请输入大于 0 的目标单价';
  }
  if(step==='style'&&developmentDomain(values)==='fabric'){const problem=fabricRequirementError({...emptyFabricRequirements(),...values.fabricRequirements});if(problem)errors.fabricRequirements=problem;if(values.target&&(!values.targetCurrency?.trim()||!values.targetUnit?.trim()))errors.target='目标价须同时填写币种与计价单位';}
  if(step==='plan'){
    if(values.stages){const problem=values.stages.some(row=>!row.factoryId)?'请为每道工序选择工厂':devStagePlanError(values.stages);if(problem)errors.factories=problem;}
    else if(!values.factories.length)errors.factories='请至少选择一家打样工厂';
    if(!isCalendarDay(values.due))errors.due='请选择有效的目标日期';
    if(developmentDomain(values)==='fabric'){if(!validFabricSample(Number(values.sampleQuantity),values.sampleForm||'',values.sampleUnit||''))errors.sampleQuantity='米样按米记录，其他剪片类按整数份；形态与单位须完整';}else if(!/^[1-9]\d*$/.test(values.sampleQuantity))errors.sampleQuantity='首样数量须为正整数';
  }
  return errors;
}
export function firstInvalidDevelopmentStep(values:DevelopmentFormValues){return STEPS.find(step=>Object.keys(developmentFormErrors(values,step.id)).length>0)?.id??null;}

/** 开发工厂选项：按供应商 ID 引用（显示当前供应商名称）。只列有效且对口的供应商，另含本案 / 草稿已选或历史参与、现已不可用的供应商。 */
export function developmentFactoryOptions(state:MistState|null,selected:string[]=[],domain:DevelopmentDomain='garment',day:string=supplierBusinessDay(businessNow())){
  const suppliers=state?.market?.suppliers||[];
  const relevant=(supplier:{type:string;capabilities:string})=>!isServiceSupplier(supplier)&&(domain==='fabric'?/面料|纺织|织造|染整|fabric|textile|weav|dye/i.test(supplier.type+' '+supplier.capabilities):/成衣|服装|制衣|缝制|裁剪|加工|garment|apparel|sew|manufactur|process/i.test(supplier.type+' '+supplier.capabilities));
  const isAvailable=(s:NonNullable<MistState['market']>['suppliers'][number])=>!productionSupplierUnavailableReason(s,day)&&!(state&&relationHoldReason(state,{supplierId:s.id}))&&!(state&&supplierRelationArchivedReason(state,s.id));
  const active=suppliers.filter(s=>isAvailable(s)&&relevant(s)).map(s=>s.id);
  const relevantIds=new Set((state?.devs||[]).filter(d=>developmentDomain(d.values)===domain).map(d=>d.id));const historic=[...(state?.versions||[]).filter(v=>domain==='garment'&&!state?.devs||relevantIds.has(v.devId)).flatMap(v=>[v.factoryId,...(v.stages||[]).map(s=>s.factoryId)]),...(state?.rounds||[]).filter(r=>domain==='garment'&&!state?.devs||relevantIds.has(r.devId)).flatMap(r=>r.factories||[]),...(state?.drafts||[]).filter(d=>developmentDomain(d.values)===domain).flatMap(d=>d.values.factories),...selected];
  return [...new Set([...active,...historic].filter(Boolean))].map(id=>{const supplier=suppliers.find(s=>s.id===id);return{id,name:supplier?.name||'供应商档案已不存在',historical:!active.includes(id),unavailable:!supplier||!isAvailable(supplier)};});
}
/** 工厂供应商 ID → 当前显示名。 */
export const developmentFactoryName=(state:MistState|null|undefined,id:string)=>state?.market?.suppliers.find(s=>s.id===id)?.name||id;
const EMPTY_FACTORY_FORM = { code: '', name: '', capabilities: '' };
const factoryFormSnapshot = (form: typeof EMPTY_FACTORY_FORM) => stableJson(form);
export function InlineDevelopmentFactoryDialog({open,onClose,onCreated,onCommittedRevision,domain='garment'}:{open:boolean;onClose:()=>void;onCreated:(name:string,id:string)=>void;onCommittedRevision?:(nextRevision:number)=>void;domain?:DevelopmentDomain}){
  const {run,saving,pending,pendingCreate,recover,workspace,getLiveRevision}=useMistWorkspace();
  const hasPending=Boolean(pending||pendingCreate);
  const session=useOptionalMistSession();
  const canAddFactory=session?session.hasPermission('suppliers:write'):true;
  const [form,setForm]=React.useState(EMPTY_FACTORY_FORM),[error,setError]=React.useState(''),[busy,setBusy]=React.useState(false);
  const [initialSnapshot,setInitialSnapshot]=React.useState<string|null>(null);
  const formLocked=busy||saving||hasPending||!canAddFactory;
  const dirty=open&&canAddFactory&&!hasPending&&initialSnapshot!==null&&factoryFormSnapshot(form)!==initialSnapshot;
  const unsaved=useUnsavedGuard({dirty});
  const dirtyRef=React.useRef(dirty),unsavedReleaseRef=React.useRef(unsaved.release),unsavedRestoreRef=React.useRef(unsaved.restore);
  const active=React.useRef(false),lock=React.useRef(false),onCloseRef=React.useRef(onClose);
  const workspaceScopeKey=JSON.stringify([session?.sessionKey??'',session?.user?.id??'',session?.user?.companyId??'',workspace?.id??'']);
  const scopeKey=JSON.stringify([workspaceScopeKey,domain]);
  const workspaceRevision=validRevision(workspace?.revision);
  const workspaceRevisionRef=React.useRef(workspaceRevision);
  const scopeEpochRef=React.useRef(0),activeWorkspaceScopeRef=React.useRef(workspaceScopeKey),activeScopeRef=React.useRef(scopeKey),wasOpenRef=React.useRef(false);
  const lastReceiptRevisionRef=React.useRef<number|undefined>(undefined),consumedRevisionRef=React.useRef<number|undefined>(undefined),dialogRevisionRef=React.useRef<number|undefined>(undefined);
  const computeLiveRevision=()=>{
    const liveGetter=validRevision(getLiveRevision?.());
    const fromWorkspace=workspaceRevisionRef.current!==undefined&&liveGetter!==undefined?Math.max(workspaceRevisionRef.current,liveGetter):(liveGetter??workspaceRevisionRef.current);
    const fromReceipt=lastReceiptRevisionRef.current;
    const candidate=fromWorkspace!==undefined&&fromReceipt!==undefined?Math.max(fromWorkspace,fromReceipt):(fromReceipt??fromWorkspace);
    const consumed=consumedRevisionRef.current;
    if(candidate!==undefined&&consumed!==undefined&&candidate<=consumed)return undefined;
    return candidate;
  };
  const noteReceiptRevision=(result:unknown,usedRevision:number|undefined)=>{
    if(usedRevision===undefined&&workspaceRevisionRef.current===undefined)return;
    const rev=validRevision((result as {revision?:unknown}|null)?.revision);
    if(rev!==undefined){
      lastReceiptRevisionRef.current=lastReceiptRevisionRef.current===undefined?rev:Math.max(lastReceiptRevisionRef.current,rev);
      if(consumedRevisionRef.current!==undefined&&rev>consumedRevisionRef.current)consumedRevisionRef.current=undefined;
      return;
    }
    if(usedRevision!==undefined){
      consumedRevisionRef.current=consumedRevisionRef.current===undefined?usedRevision:Math.max(consumedRevisionRef.current,usedRevision);
    }
  };
  const runWithRevision=(command:Parameters<typeof run>[0],expectedRevision:number|undefined)=>expectedRevision!==undefined?run(command,{expectedRevision}):run(command);
  React.useLayoutEffect(()=>{onCloseRef.current=onClose;});
  React.useEffect(()=>{active.current=true;return()=>{active.current=false;scopeEpochRef.current+=1;};},[]);
  React.useLayoutEffect(()=>{
    active.current=true;
    unsavedReleaseRef.current=unsaved.release;
    unsavedRestoreRef.current=unsaved.restore;
    workspaceRevisionRef.current=workspaceRevision;
    if(activeWorkspaceScopeRef.current!==workspaceScopeKey){
      activeWorkspaceScopeRef.current=workspaceScopeKey;
      lastReceiptRevisionRef.current=undefined;
      consumedRevisionRef.current=undefined;
    }
    if(workspaceRevision!==undefined&&consumedRevisionRef.current!==undefined&&workspaceRevision>consumedRevisionRef.current){
      consumedRevisionRef.current=undefined;
    }
    const scopeChanged=activeScopeRef.current!==scopeKey;
    if(scopeChanged){
      if(dirty)unsavedReleaseRef.current();
      dirtyRef.current=false;
      activeScopeRef.current=scopeKey;
      scopeEpochRef.current+=1;
      lock.current=false;
      setBusy(false);
      setError('');
      setInitialSnapshot(null);
      setForm(EMPTY_FACTORY_FORM);
      dialogRevisionRef.current=undefined;
      wasOpenRef.current=false;
      if(open)onCloseRef.current();
      return;
    }
    if(open&&!wasOpenRef.current){
      wasOpenRef.current=true;
      unsavedRestoreRef.current();
      dialogRevisionRef.current=computeLiveRevision();
      setInitialSnapshot(factoryFormSnapshot(EMPTY_FACTORY_FORM));
      setForm(EMPTY_FACTORY_FORM);
      setError('');
    }else if(!open&&wasOpenRef.current){
      dirtyRef.current=false;
      wasOpenRef.current=false;
      dialogRevisionRef.current=undefined;
      setInitialSnapshot(null);
    }else{
      dirtyRef.current=dirty;
    }
  },[open,workspaceScopeKey,workspaceRevision,scopeKey,dirty,unsaved.release,unsaved.restore]);
  React.useEffect(()=>{
    if(!open||!wasOpenRef.current||canAddFactory||busy||lock.current||saving)return;
    wasOpenRef.current=false;
    if(dirtyRef.current){unsavedReleaseRef.current();dirtyRef.current=false;}
    setInitialSnapshot(null);
    dialogRevisionRef.current=undefined;
    onCloseRef.current();
  },[open,canAddFactory,busy,saving]);
  const closeNow=()=>{if(busy||lock.current){unsavedRestoreRef.current();return;}wasOpenRef.current=false;if(dirtyRef.current){unsavedReleaseRef.current();dirtyRef.current=false;}setInitialSnapshot(null);dialogRevisionRef.current=undefined;onClose();};
  const requestClose=()=>{if(!busy&&!lock.current)unsaved.guard(closeNow);};
  const save=async()=>{if(lock.current||saving||hasPending)return;if(!canAddFactory){setError('需要供应商维护权限');return;}if(!form.code.trim()||!form.name.trim()||!form.capabilities.trim()){setError('请填写供应商编码、名称与实际制作能力');return;}
    const capturedRevision=dialogRevisionRef.current,capturedEpoch=scopeEpochRef.current,capturedScope=activeScopeRef.current,isSameScope=()=>active.current&&scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope;
    lock.current=true;setBusy(true);setError('');try{const receipt=await runWithRevision({type:'market.supplier.save',payload:{input:{code:form.code.trim(),name:form.name.trim(),type:domain==='fabric'?'面料工厂':'成衣加工',capabilities:form.capabilities.trim(),country:'',address:'',capacity:0,capacityUnit:domain==='fabric'?'米':'件',leadDays:0,note:'从开发计划建立，其他供应商资料待补充'}}},capturedRevision);const id=receipt.result.id;if(typeof id!=='string'||!id)throw new Error('保存回执没有供应商编号，请核对原操作');if(isSameScope()){wasOpenRef.current=false;if(dirtyRef.current){unsavedReleaseRef.current();dirtyRef.current=false;}setInitialSnapshot(null);noteReceiptRevision(receipt,capturedRevision);dialogRevisionRef.current=undefined;const nextRev=validRevision((receipt as {revision?:unknown}|null)?.revision);if(nextRev!==undefined)onCommittedRevision?.(nextRev);onCreated(form.name.trim(),id);onClose();}}catch(problem){if(isSameScope()){const errObj=problem as {status?:unknown;statusCode?:unknown;code?:unknown}|null;if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){consumedRevisionRef.current=undefined;dialogRevisionRef.current=computeLiveRevision();}unsavedRestoreRef.current();setError(problem instanceof Error?problem.message:'供应商未保存');}}finally{if(scopeEpochRef.current===capturedEpoch){lock.current=false;if(active.current)setBusy(false);}}
  };
  const recoverFactory=async()=>{if(lock.current||pending?.command?.type!=='market.supplier.save')return;const name=pending.command.payload.input.name,expectedRevision=validRevision(pending.expectedRevision),capturedEpoch=scopeEpochRef.current,capturedScope=activeScopeRef.current,isSameScope=()=>active.current&&scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope;lock.current=true;setBusy(true);setError('');try{const receipt=await recover();const id=receipt?.result.id;if(typeof id!=='string'||!id)throw new Error('尚未取得原工厂保存回执');if(isSameScope()){wasOpenRef.current=false;if(dirtyRef.current){unsavedReleaseRef.current();dirtyRef.current=false;}setInitialSnapshot(null);noteReceiptRevision(receipt,expectedRevision);dialogRevisionRef.current=undefined;const nextRev=validRevision((receipt as {revision?:unknown}|null)?.revision);if(nextRev!==undefined)onCommittedRevision?.(nextRev);onCreated(name,id);onClose();}}catch(problem){if(isSameScope()){unsavedRestoreRef.current();setError(problem instanceof Error?problem.message:'原保存结果仍待核对');}}finally{if(scopeEpochRef.current===capturedEpoch){lock.current=false;if(active.current)setBusy(false);}}};
  return <><Dialog open={open} onClose={requestClose} title={uiText(domain==='fabric'?'新增面料工厂':'新增成衣加工供应商')} footer={<>{pending?.command?.type==='market.supplier.save'&&<Button loading={busy} onClick={()=>void recoverFactory()}>{uiText("核对工厂保存结果")}</Button>}<Button disabled={busy} onClick={requestClose}>{uiText(hasPending?"关闭":"取消")}</Button><Button variant="primary" loading={busy} disabled={saving||hasPending} onClick={()=>void save()}>{uiText("保存并选择")}</Button></>}>
    {error&&<Banner tone="bad" title={uiText("供应商未保存")}>{uiText(error)}</Banner>}<fieldset className="mist-form-lock" disabled={formLocked}><FormGrid cols={1}>
      <Field label={uiText("供应商编码")} required><TextInput disabled={formLocked} aria-label={uiText("供应商编码")} value={form.code} onChange={e=>setForm(v=>({...v,code:e.target.value}))}/></Field>
      <Field label={uiText("供应商名称")} required><TextInput disabled={formLocked} aria-label={uiText("供应商名称")} value={form.name} onChange={e=>setForm(v=>({...v,name:e.target.value}))}/></Field>
      <Field label={uiText("实际制作能力")} required><TextInput disabled={formLocked} aria-label={uiText("实际制作能力")} placeholder={uiText(domain==='fabric'?'例如：织造、染整、面料试样':'例如：大衣缝制、样衣制作')} value={form.capabilities} onChange={e=>setForm(v=>({...v,capabilities:e.target.value}))}/></Field>
    </FormGrid></fieldset><p className="mist-note">{uiText("产能、交期及联系资料可随后在供应商档案补充。")}</p>
  </Dialog>{unsaved.dialog}</>;
}

export function DevCreatePage(){
  const locale=useInterfaceLanguage();
  const {go,route}=useNav();const {state,loading,error,run,uploadFile,downloadFile,pending,pendingCreate,recover,saving,workspace,getLiveRevision}=useMistWorkspace();const session=useOptionalMistSession();const toast=useToast();
  const hasPending=Boolean(pending||pendingCreate);
  const [step,setStep]=React.useState('basic'),[done,setDone]=React.useState<Record<string,boolean>>({});
  const stepRef=useEditorStepFocus(step);
  const [f,setF]=React.useState<DevelopmentFormValues>(()=>emptyForm());const [fileIds,setFileIds]=React.useState<string[]>([]);
  const productRoute=route.id?.startsWith('product:')||false;
  const routeProductId=productRoute?route.id!.slice('product:'.length):undefined;
  const [draftId,setDraftId]=React.useState<string|undefined>(productRoute?undefined:route.id),[touched,setTouched]=React.useState(false),[busy,setBusy]=React.useState(false),[message,setMessage]=React.useState(''),[dirty,setDirtyState]=React.useState(false),[leave,setLeave]=React.useState(false),[factoryDialog,setFactoryDialog]=React.useState(false);
  const workspaceScopeKey=JSON.stringify([session?.sessionKey??'',session?.user?.id??'',session?.user?.companyId??'',workspace?.id??'']);
  const routeScopeKey=JSON.stringify([route.id||'new',route.customerId||'',route.section||'']);
  const scopeKey=JSON.stringify([workspaceScopeKey,routeScopeKey]);
  const workspaceRevision=validRevision(workspace?.revision);
  const workspaceRevisionRef=React.useRef(workspaceRevision);
  const scopeEpochRef=React.useRef(0),activeWorkspaceScopeRef=React.useRef(workspaceScopeKey),activeScopeRef=React.useRef(scopeKey);
  const lastReceiptRevisionRef=React.useRef<number|undefined>(undefined),consumedRevisionRef=React.useRef<number|undefined>(undefined);
  const initialSnapshotRef=React.useRef<string|null>(null),formRevisionRef=React.useRef<number|undefined>(undefined),selfMutationStepsRef=React.useRef(0);
  const loaded=React.useRef<string|undefined>(undefined);const busyRef=React.useRef(false);const active=React.useRef(false);
  const dirtyNow=React.useRef(false),pendingNavigation=React.useRef<(()=>void)|undefined>(undefined),pendingCancel=React.useRef<(()=>void)|undefined>(undefined);
  const cancelPendingNavigation=()=>{const cancel=pendingCancel.current;pendingNavigation.current=undefined;pendingCancel.current=undefined;cancel?.();};
  const computeLiveRevision=()=>{
    const liveGetter=validRevision(getLiveRevision?.());
    const fromWorkspace=workspaceRevisionRef.current!==undefined&&liveGetter!==undefined?Math.max(workspaceRevisionRef.current,liveGetter):(liveGetter??workspaceRevisionRef.current);
    const fromReceipt=lastReceiptRevisionRef.current;
    const candidate=fromWorkspace!==undefined&&fromReceipt!==undefined?Math.max(fromWorkspace,fromReceipt):(fromReceipt??fromWorkspace);
    const consumed=consumedRevisionRef.current;
    if(candidate!==undefined&&consumed!==undefined&&candidate<=consumed)return undefined;
    return candidate;
  };
  const noteReceiptRevision=(result:unknown,usedRevision:number|undefined)=>{
    if(usedRevision===undefined&&workspaceRevisionRef.current===undefined)return;
    const rev=validRevision((result as {revision?:unknown}|null)?.revision);
    if(rev!==undefined){
      lastReceiptRevisionRef.current=lastReceiptRevisionRef.current===undefined?rev:Math.max(lastReceiptRevisionRef.current,rev);
      if(consumedRevisionRef.current!==undefined&&rev>consumedRevisionRef.current)consumedRevisionRef.current=undefined;
      return;
    }
    if(usedRevision!==undefined){
      consumedRevisionRef.current=consumedRevisionRef.current===undefined?usedRevision:Math.max(consumedRevisionRef.current,usedRevision);
    }
  };
  const runWithRevision=(command:Parameters<typeof run>[0],expectedRevision:number|undefined)=>expectedRevision!==undefined?run(command,{expectedRevision}):run(command);
  const canWrite=session?session.hasPermission('products:write'):true;
  const canWriteRef=React.useRef(canWrite);canWriteRef.current=canWrite;
  const pendingRef=React.useRef(hasPending);pendingRef.current=hasPending;
  const currentSnapshot=createFormSnapshot(f,fileIds);
  const revisionDirty=initialSnapshotRef.current!==null?currentSnapshot!==initialSnapshotRef.current:dirty;
  const setDirty=(value:boolean)=>{dirtyNow.current=value;setDirtyState(value);};
  const requestLeave=(proceed:()=>void,onCancel?:()=>void)=>{if(dirtyNow.current&&canWriteRef.current&&!pendingRef.current){pendingNavigation.current=proceed;pendingCancel.current=onCancel;setLeave(true);}else proceed();};
  usePageNavigationGuard(requestLeave,(dirty&&canWrite&&!hasPending)||leave);
  React.useEffect(()=>{if(!canWrite&&!busyRef.current&&!saving){cancelPendingNavigation();setLeave(false);setFactoryDialog(false);setDirty(false);}},[canWrite,saving]);
  React.useEffect(()=>{const prevent=(event:BeforeUnloadEvent)=>{if(dirtyNow.current&&canWriteRef.current&&!pendingRef.current){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',prevent);return()=>window.removeEventListener('beforeunload',prevent);},[]);
  React.useEffect(()=>{active.current=true;return()=>{active.current=false;scopeEpochRef.current+=1;cancelPendingNavigation();};},[]);
  React.useLayoutEffect(()=>{
    active.current=true;
    workspaceRevisionRef.current=workspaceRevision;
    if(activeWorkspaceScopeRef.current!==workspaceScopeKey){
      activeWorkspaceScopeRef.current=workspaceScopeKey;
      lastReceiptRevisionRef.current=undefined;
      consumedRevisionRef.current=undefined;
    }
    if(workspaceRevision!==undefined&&consumedRevisionRef.current!==undefined&&workspaceRevision>consumedRevisionRef.current){
      consumedRevisionRef.current=undefined;
    }
    if(activeScopeRef.current!==scopeKey){
      activeScopeRef.current=scopeKey;
      scopeEpochRef.current+=1;
      loaded.current=undefined;
      initialSnapshotRef.current=null;
      formRevisionRef.current=undefined;
      selfMutationStepsRef.current=0;
      cancelPendingNavigation();
      busyRef.current=false;
      setBusy(false);
      setLeave(false);
      setFactoryDialog(false);
      setMessage('');
      setTouched(false);
      setDirty(false);
      return;
    }
    // Clean forms track the latest revision; dirty forms stay locked to the revision they started editing from.
    // Keep `dirty` / `dirtyNow` independent so existing navigation/beforeunload guard semantics stay unchanged.
    if(!revisionDirty){
      formRevisionRef.current=computeLiveRevision();
      selfMutationStepsRef.current=0;
    }else if(formRevisionRef.current===undefined&&consumedRevisionRef.current===undefined){
      formRevisionRef.current=computeLiveRevision();
    }
  },[workspaceScopeKey,workspaceRevision,scopeKey,revisionDirty]);
  const sourceId=routeProductId||f.sourceProductId;
  const sourceProduct=sourceId?state?.market?.products?.find(p=>p.id===sourceId):undefined;
  const sourceBlocked=!!(productRoute||sourceId)&&(!sourceProduct||sourceProduct.status!=='active'||sourceProduct.category==='trimming');
  const devAccess=workspace?.access;
  const rawManageableCustomers=devAccess?.manageableCustomerIds;
  const meId=session?.user?.id||'';
  const manageableCustomers=React.useMemo(()=>{
    if(!Array.isArray(rawManageableCustomers))return undefined;
    const ids=new Set(rawManageableCustomers);
    if(state&&devAccess?.teamViews!==undefined){
      const inTeamViews=(kind:string,recId?:string)=>Boolean(recId&&Object.values(devAccess.teamViews??{}).some(refs=>refs?.some(r=>r.kind===kind&&r.id===recId)));
      const collabOpps=(state.crm?.opportunities??[]).filter(o=>(Boolean(meId)&&o.ownerId===meId)||inTeamViews('opportunity',o.id)||(o.customerId&&ids.has(o.customerId)));
      for(const o of collabOpps)if(o.customerId)ids.add(o.customerId);
      const writableDevIds=new Set<string>();
      for(const d of state.devs??[]){
        if((Boolean(meId)&&d.ownerId===meId)||inTeamViews('development',d.id)||collabOpps.some(o=>(o.devIds??[]).includes(d.id))){
          writableDevIds.add(d.id);
          if(d.customerId)ids.add(d.customerId);
        }
      }
      for(const q of state.market?.quotations??[]){
        if(q.customerId&&(inTeamViews('quotation',q.id)||collabOpps.some(o=>(o.quotationIds??[]).includes(q.id))||(q.lines??[]).some(l=>Boolean(l.sourceDevId&&!l.productId&&writableDevIds.has(l.sourceDevId))))){
          ids.add(q.customerId);
        }
      }
      for(const o of state.orders??[])if(o.customerId&&isOrderWritableInScope(o,state,devAccess,meId))ids.add(o.customerId);
    }
    return [...ids];
  },[rawManageableCustomers,state,devAccess,meId]);
  const canReadCustomers=!session||typeof session.hasPermission!=='function'||session.hasPermission('relations:read');
  const canReadSuppliers=!session||typeof session.hasPermission!=='function'||session.hasPermission('suppliers:read');
  const devCreateHiddenTokens=React.useMemo(
    ()=>state?collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers},hiddenSideContactData(state,canReadCustomers,canReadSuppliers).hiddenTerms):[],
    [state,canReadCustomers,canReadSuppliers],
  );
  const maskDevCreateFileName=React.useCallback(
    (name:string)=>name&&devCreateHiddenTokens.length?replaceHiddenCounterpartyNames(name,devCreateHiddenTokens,uiText('已隐藏')):name,
    [devCreateHiddenTokens],
  );
  const canReadCustomersRef=React.useRef(canReadCustomers);
  canReadCustomersRef.current=canReadCustomers;
  const inManageableScope=React.useCallback((id:string)=>!manageableCustomers||manageableCustomers.includes(id),[manageableCustomers]);
  const scopedRouteCustomerId=route.customerId&&inManageableScope(route.customerId)?route.customerId:undefined;
  React.useEffect(()=>{
    if(!state)return;
    const scopeTag=manageableCustomers?manageableCustomers.join(','):'*';
    const key=(route.id||'new')+':'+(route.customerId||'')+':'+(route.section||'')+':'+scopeTag;
    if(loaded.current===key)return;
    const draft=productRoute?undefined:state.drafts.find(item=>item.id===route.id);
    if(route.id&&!productRoute&&!draft){setMessage('这份草稿已不存在，请从开发列表重新选择。');return;}
    const product=productRoute?state.market?.products?.find(p=>p.id===routeProductId):undefined;
    if(productRoute&&(!product||product.status!=='active'||product.category==='trimming')){setMessage('来源产品档案不可用');return;}
    loaded.current=key;
    const rawDraftCustomer=draft?(state.customers.find(c=>c.id===draft.values.customer)||state.customers.filter(c=>c.name===draft.values.customer).length===1&&state.customers.find(c=>c.name===draft.values.customer)):undefined;
    const draftCustomer=rawDraftCustomer&&inManageableScope(rawDraftCustomer.id)?rawDraftCustomer:undefined;
    const defaultScopedCustomer=canReadCustomersRef.current?activeCustomers(state).find(c=>inManageableScope(c.id)):undefined;
    const sourceCustomer=route.customerId?state.customers.find(c=>c.id===route.customerId&&inManageableScope(c.id)):product?undefined:defaultScopedCustomer;
    const customerId=sourceCustomer?.id||'';
    const nextForm=draft?{...fromValues(draft.values),customer:draftCustomer?draftCustomer.id:''}:product?formFromProduct(product,customerId,canReadCustomersRef.current):emptyForm(customerId,route.section==='fabric'?'fabric':'garment');
    const nextFiles=draft?.fileIds||[];
    initialSnapshotRef.current=createFormSnapshot(nextForm,nextFiles);
    formRevisionRef.current=computeLiveRevision();
    selfMutationStepsRef.current=0;
    setF(nextForm);
    setMessage(route.customerId&&!sourceCustomer?(manageableCustomers&&state.customers.some(c=>c.id===route.customerId)?'指定客户不在当前账号可管理范围内，请重新选择客户。':'指定客户不存在，请在本公司重新选择客户。'):draft&&!draftCustomer&&developmentInitiator(draft.values)==='customer'?(rawDraftCustomer?'草稿原客户不在当前账号可管理范围内，请重新选择客户。':'草稿客户无法唯一匹配，请重新选择准确客户。'):'');
    setFileIds(nextFiles);setDraftId(draft?.id);setStep('basic');setDone({});setDirty(false);
  },[state,route.id,route.customerId,route.section,productRoute,routeProductId,workspaceScopeKey,manageableCustomers,inManageableScope]);
  const set=<K extends keyof DevelopmentFormValues>(key:K,value:DevelopmentFormValues[K])=>{setF(previous=>({...previous,[key]:value}));setDirty(true);setMessage('');};
  const fabricDomain=developmentDomain(f)==='fabric',domain=developmentDomain(f);
  const requirements={...emptyFabricRequirements(),...f.fabricRequirements};
  const setRequirement=(key:keyof FabricDevelopmentRequirements,value:string)=>set('fabricRequirements',{...requirements,[key]:value});
  const steps=STEPS.map(item=>({...item,label:item.id==='style'&&fabricDomain?'面料目标与规格':item.label}));
  const idx=STEPS.findIndex(item=>item.id===step);const errors=developmentFormErrors(f,step);const err=(key:string)=>touched?errors[key]:undefined;
  const next=()=>{setTouched(true);if(Object.keys(errors).length)return;setDone(previous=>({...previous,[step]:true}));setTouched(false);setStep(STEPS[idx+1].id);};
  const selectedFiles=fileIds.map(id=>state?.files.find(file=>file.id===id)).filter((file):file is MistFile=>!!file);
  const selectedFactoryIds=f.stages?[...new Set([...f.factories,...f.stages.map(row=>row.factoryId).filter(Boolean)])]:f.factories;
  const rawFactories=developmentFactoryOptions(state,selectedFactoryIds,domain);
  const factories=canReadSuppliers?rawFactories:rawFactories.filter(fac=>selectedFactoryIds.includes(fac.id)).map(fac=>({...fac,name:uiText('已隐藏')}));
  const garmentFabricPresets=[...((state?.market?.products||[]).filter(p=>p.status==='active'&&p.category==='fabric').slice(0,6).map(p=>({value:p.name,label:p.name}))),{value:'待寻样',label:'待寻样'}];
  const yarnPresets=[{value:'待工厂分析',label:'待工厂分析'},...YARN_COUNTS];
  const rawSelectableCustomers=activeCustomers(state,f.customer&&inManageableScope(f.customer)?f.customer:undefined).filter(c=>inManageableScope(c.id));
  const selectableCustomers=canReadCustomers?rawSelectableCustomers:rawSelectableCustomers.filter(c=>c.id===f.customer);
  const canOpenView=(view:View)=>!session?.canAccessView||session.canAccessView(view);
  const canOpenProducts=canOpenView(View.Products);
  const canOpenCrm=canOpenView(View.CRM);
  const canCreateCustomer=!!session?.hasPermission('relations:write')&&canOpenCrm;
  const canAddFactory=!!session?.hasPermission('suppliers:write');
  const writeLocked=!canWrite||busy||saving||hasPending;
  const customerName=canReadCustomers?(state?.customers.find(c=>c.id===f.customer)?.name||f.customer):(f.customer?uiText('已隐藏'):'');
  const customerArchived=developmentInitiator(f)==='customer'&&Boolean(state&&f.customer&&(state.market?.relations||[]).some(r=>r.customerId===f.customer&&r.status==='archived'));
  const canReturnToCustomer=Boolean(!sourceProduct&&!productRoute&&scopedRouteCustomerId&&canOpenCrm);
  const backToSource=()=>sourceProduct&&canOpenProducts?go('products',sourceProduct.id,{detail:'full'}):productRoute&&canOpenProducts?go('products'):scopedRouteCustomerId&&canOpenCrm?go('crm',scopedRouteCustomerId,{customerId:scopedRouteCustomerId}):go('development',undefined,{section:domain});
  const continueEditing=()=>{cancelPendingNavigation();setLeave(false);};
  const leaveRequested=()=>{const proceed=pendingNavigation.current;pendingNavigation.current=undefined;pendingCancel.current=undefined;setDirty(false);setLeave(false);if(proceed)proceed();else backToSource();};
  const navCustomerExtra=()=>scopedRouteCustomerId&&developmentInitiator(f)==='customer'&&f.customer&&inManageableScope(f.customer)?{customerId:f.customer}:{};
  const save=async(submit:boolean,options?:{closeLeaveOnInvalid?:boolean}):Promise<boolean>=>{
    const dismissLeave=()=>{if(options?.closeLeaveOnInvalid){cancelPendingNavigation();setLeave(false);}};
    if(!canWriteRef.current||!state||busyRef.current||saving||hasPending){if(!state||!canWriteRef.current)dismissLeave();return false;}
    if(sourceBlocked){setMessage('来源产品档案不可用');dismissLeave();return false;}
    if(developmentInitiator(f)==='customer'&&(!state.customers.some(c=>c.id===f.customer)||!inManageableScope(f.customer))){setStep('basic');setTouched(true);setMessage(!inManageableScope(f.customer)&&state.customers.some(c=>c.id===f.customer)?'指定客户不在当前账号可管理范围内，请重新选择客户。':'请重新选择准确客户');dismissLeave();return false;}
    if(submit&&customerArchived){setStep('basic');setTouched(true);setMessage('客户已停用，不能创建开发案');dismissLeave();return false;}
    if(submit&&factories.some(factory=>factory.unavailable&&selectedFactoryIds.includes(factory.id))){setStep('plan');setMessage('已停用工厂不能用于本次开发，请选择其他工厂');dismissLeave();return false;}
    if(!submit&&Object.keys(developmentFormErrors(f,'basic')).length){setStep('basic');setTouched(true);dismissLeave();return false;}
    if(submit){const invalid=firstInvalidDevelopmentStep(f);if(invalid){setStep(invalid);setTouched(true);dismissLeave();return false;}}
    const liveRev=computeLiveRevision();
    const baseLocked=formRevisionRef.current;
    const capturedRevision=revisionDirty
      ?(baseLocked!==undefined&&selfMutationStepsRef.current>0&&liveRev===baseLocked+selfMutationStepsRef.current?liveRev:baseLocked)
      :liveRev;
    const capturedEpoch=scopeEpochRef.current,capturedScope=activeScopeRef.current,isSameScope=()=>active.current&&scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope;
    busyRef.current=true;setBusy(true);setMessage('');try{const receipt=await runWithRevision({type:submit?'development.submit':'development.saveDraft',payload:{draftId,values:toValues(f),fileIds}},capturedRevision);if(!isSameScope())return true;noteReceiptRevision(receipt,capturedRevision);initialSnapshotRef.current=createFormSnapshot(f,fileIds);formRevisionRef.current=computeLiveRevision();selfMutationStepsRef.current=0;setDirty(false);toast(submit?(fabricDomain?'面料开发案与工厂计划版本已创建':'开发案已创建，工厂任务已保存'):'草稿已保存');if(submit&&receipt.result.devId)go('development/detail',receipt.result.devId,{versionId:receipt.result.versionId,...navCustomerExtra()});else if(pendingNavigation.current){const proceed=pendingNavigation.current;pendingNavigation.current=undefined;pendingCancel.current=undefined;setLeave(false);proceed();}else go('development',undefined,{section:domain,...navCustomerExtra()});return true;}
    catch(cause){if(isSameScope()){const errObj=cause as {status?:unknown;statusCode?:unknown;code?:unknown}|null;if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){selfMutationStepsRef.current=0;consumedRevisionRef.current=undefined;formRevisionRef.current=computeLiveRevision();}setMessage(cause instanceof Error?cause.message:'保存失败，请重试');}return false;}finally{if(scopeEpochRef.current===capturedEpoch){busyRef.current=false;if(active.current)setBusy(false);}}
  };
  const upload=async(files:File[])=>{if(!canWriteRef.current||busyRef.current||saving||hasPending)return;if(formRevisionRef.current===undefined)formRevisionRef.current=computeLiveRevision();const capturedEpoch=scopeEpochRef.current,capturedScope=activeScopeRef.current,isSameScope=()=>active.current&&scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope;busyRef.current=true;setBusy(true);setMessage('');try{for(const file of files){if(file.size>50*1024*1024)throw Error(`${file.name} 超过 50MB`);const stored=await uploadFile(file);if(!isSameScope())return;selfMutationStepsRef.current+=1;setFileIds(previous=>[...new Set([...previous,stored.id])]);setDirty(true);}}catch(cause){if(isSameScope())setMessage(cause instanceof Error?cause.message:'附件上传失败');}finally{if(scopeEpochRef.current===capturedEpoch){busyRef.current=false;if(active.current)setBusy(false);}}};
  const removeFile=async(id:string)=>{if(!canWriteRef.current||busyRef.current||saving||hasPending)return;const next=fileIds.filter(value=>value!==id);if(!draftId){setFileIds(next);setDirty(true);return;}const liveRev=computeLiveRevision(),baseLocked=formRevisionRef.current,capturedRevision=revisionDirty?(baseLocked!==undefined&&selfMutationStepsRef.current>0&&liveRev===baseLocked+selfMutationStepsRef.current?liveRev:baseLocked):liveRev,capturedEpoch=scopeEpochRef.current,capturedScope=activeScopeRef.current,isSameScope=()=>active.current&&scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope;busyRef.current=true;setBusy(true);setMessage('');try{const receipt=await runWithRevision({type:'development.saveDraft',payload:{draftId,values:toValues(f),fileIds:next}},capturedRevision);if(isSameScope()){noteReceiptRevision(receipt,capturedRevision);initialSnapshotRef.current=createFormSnapshot(f,next);formRevisionRef.current=computeLiveRevision();selfMutationStepsRef.current=0;setFileIds(next);setDirty(false);toast('已从草稿移除附件');}}catch(cause){if(isSameScope()){const errObj=cause as {status?:unknown;statusCode?:unknown;code?:unknown}|null;if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){selfMutationStepsRef.current=0;consumedRevisionRef.current=undefined;formRevisionRef.current=computeLiveRevision();}setMessage(cause instanceof Error?cause.message:'附件未能移除');}}finally{if(scopeEpochRef.current===capturedEpoch){busyRef.current=false;if(active.current)setBusy(false);}}};
  const autofill=()=>{const source=state?.devs.find(dev=>dev.id===f.sourceDevId);if(!source)return;setF(previous=>({...previous,style:source.style,category:source.values.category,fabric:source.fabric,color:source.values.color,target:source.values.target,sizeBase:source.values.sizeBase,...(fabricDomain?{fabricRequirements:source.values.fabricRequirements,targetCurrency:source.values.targetCurrency,targetUnit:source.values.targetUnit}:{}),goal:source.goal,sourceVersionId:source.currentVersionId||undefined}));setDirty(true);toast('已从所选开发案带入本次要求');};
  const recoverWrite=async()=>{const original=pending;if(!original||busyRef.current)return;const capturedEpoch=scopeEpochRef.current,capturedScope=activeScopeRef.current,isSameScope=()=>active.current&&scopeEpochRef.current===capturedEpoch&&activeScopeRef.current===capturedScope;busyRef.current=true;setBusy(true);try{const receipt=await recover();if(!receipt||!isSameScope())return;if(original.kind==='upload'){noteReceiptRevision(receipt,validRevision(original.expectedRevision));selfMutationStepsRef.current+=1;const id=receipt.result.fileId||receipt.result.id;if(id)setFileIds(previous=>[...new Set([...previous,id])]);setDirty(true);setMessage('');}else if(original.command?.type==='development.submit'&&receipt.result.devId){noteReceiptRevision(receipt,validRevision(original.expectedRevision));selfMutationStepsRef.current=0;setDirty(false);go('development/detail',receipt.result.devId,{versionId:receipt.result.versionId,...navCustomerExtra()});}else if(original.command?.type==='development.saveDraft'){noteReceiptRevision(receipt,validRevision(original.expectedRevision));selfMutationStepsRef.current=0;setDirty(false);if(pendingNavigation.current){const proceed=pendingNavigation.current;pendingNavigation.current=undefined;pendingCancel.current=undefined;setLeave(false);proceed();}else go('development',undefined,{section:domain,...navCustomerExtra()});}}catch(cause){if(isSameScope())setMessage(String(cause));}finally{if(scopeEpochRef.current===capturedEpoch){busyRef.current=false;if(active.current)setBusy(false);}}};
  const recovery=pending?<Button loading={busy||saving} onClick={()=>void recoverWrite()}>{uiText("核对原操作结果")}</Button>:null;
  const back=()=>requestLeave(backToSource);
  return <MistPage>
    <BackLink onClick={back} onTopbarBack={back}>{sourceProduct&&canOpenProducts?<>{uiText('来源产品档案')} · {sourceProduct.sku} · {sourceProduct.name}</>:uiText(productRoute&&canOpenProducts?'数字档案':canReturnToCustomer?'返回客户档案':'开发与寻样')}</BackLink>
    <PageHeader eyebrow={ui`订单履约 · ${uiText(fabricDomain?'面料开发':'成衣开发')}`} title={uiText(draftId?'继续开发草稿':fabricDomain?'新建面料开发案':'新建成衣开发案')} actions={<Button variant="quiet" loading={busy} disabled={!state||sourceBlocked||writeLocked} data-ai-guide="dev-create.save-draft" data-ai-guide-label={uiText("存为草稿")} onClick={()=>void save(false)}>{uiText("存为草稿")}</Button>} />
    {(message||error||(state&&sourceBlocked))&&<FailureNotice title={"暂时无法保存"} detail={message||error||'来源产品档案不可用'} />}
    {pending&&!saving&&<div className="mist-section"><Banner tone="warn" title={uiText("原操作结果尚待核对")} actions={recovery}>{uiText("请先核对已发出的请求，避免重复创建。")}</Banner></div>}
    <div ref={stepRef} className="mist-wizard" role="group" aria-label={uiText(steps[idx]?.label||STEPS[0].label)} tabIndex={-1}>
      <div data-ai-guide="dev-create.steps" data-ai-guide-label={uiText("开发建档步骤")}><VerticalSteps steps={steps.map(item=>({...item,done:done[item.id]}))} current={step} onSelect={id=>{if(writeLocked)return;setStep(id);setTouched(false);}} /></div>
      <Card><fieldset disabled={writeLocked||loading||!state} style={{border:0,padding:0,margin:0,minWidth:0}}>
        {step==='basic'&&<>
          <FormSection title={uiText("基本信息")}><FormGrid>
            <Field label={uiText("开发对象名称")} required error={err('name')} full><TextInput icon={Tag} data-ai-guide="dev-create.name" data-ai-guide-label={uiText("开发对象名称")} value={f.name} onChange={event=>set('name',event.target.value)} placeholder={uiText(fabricDomain?'例如：羊毛混纺斜纹面料':'例如：双面羊毛城市大衣')} /></Field>
            <Field group label={uiText("发起方")} required full><ChoiceCards ariaLabel={uiText("发起方")} cols={2} value={developmentInitiator(f)} onChange={value=>{setF(previous=>({...previous,initiator:value,charged:value==='customer',...(value==='internal'?{customer:'',requestType:undefined,requestNote:undefined}:{requester:undefined,requesterId:undefined})}));setDirty(true);setMessage('');}} options={[{value:'customer',title:'客户要求',},{value:'internal',title:'内部需求',}]} /></Field>
            {developmentInitiator(f)==='customer'?<>
              <Field label={uiText("客户")} required error={err('customer')}><Select icon={Building2} data-ai-guide="dev-create.customer" data-ai-guide-label={uiText("选择客户")} value={f.customer} onChange={event=>set('customer',event.target.value)} options={[{value:'',label:'请选择客户'},...selectableCustomers.map(customer=>({value:customer.id,label:canReadCustomers?customer.name:uiText('已隐藏'),preserveLabel:true}))]} />{state&&!selectableCustomers.length&&<Banner tone="warn" title={uiText('当前暂无可选客户')} actions={canCreateCustomer?<Button size="sm" onClick={()=>requestLeave(()=>go('crm'))}>{uiText('去建立客户')}</Button>:undefined}>{canCreateCustomer?uiText('可先建立客户档案，或改选「内部需求」。'):uiText('请业务负责人先建立客户档案，或改选「内部需求」。')}</Banner>}</Field>
              <Field group label={uiText("客户要求类型")} required error={err('requestType')} full><div data-ai-guide="dev-create.request-type" data-ai-guide-label={uiText("客户要求类型")}><ChoiceCards ariaLabel={uiText("客户要求类型")} value={f.requestType||('' as never)} onChange={value=>set('requestType',value)} options={(Object.keys(DEVELOPMENT_REQUEST_TYPES) as Array<keyof typeof DEVELOPMENT_REQUEST_TYPES>).map(value=>({value,title:DEVELOPMENT_REQUEST_TYPES[value].label}))} /></div></Field>
              {f.requestType==='other'&&<Field label={uiText("要求说明")} required error={err('requestNote')} full><TextArea value={f.requestNote||''} onChange={event=>set('requestNote',event.target.value)} placeholder={uiText("写明客户的具体要求")} /></Field>}
            </>:<Field label={uiText("内部需求方")} required error={err('requester')}><TextInput icon={Users} list="mist-dev-requesters" value={f.requester||''} onChange={event=>{const name=event.target.value,employee=(state?.platform?.employees||[]).find(item=>item.active&&item.name===name);setF(previous=>({...previous,requester:name,requesterId:employee?.id}));setDirty(true);setMessage('');}} placeholder={uiText("员工姓名")} /><datalist id="mist-dev-requesters">{(state?.platform?.employees||[]).filter(item=>item.active).map(item=><option key={item.id} value={item.name}>{item.department}</option>)}</datalist></Field>}
            <Field label={uiText("是否收费")}><Checkbox checked={developmentCharged(f)} label={uiText(developmentCharged(f)?'收费开发':'不收费')} onChange={checked=>set('charged',checked)} /></Field>
            <Field label={uiText(fabricDomain?'客户面料标识':'客户款号')} required={!fabricDomain} error={err('style')}><TextInput value={f.style} onChange={event=>set('style',event.target.value)} placeholder="CC-AW27-…" className="mist-mono" /></Field>
            <Field label={uiText("季节")}><OptionInput ariaLabel="季节" options={seasonOptions(Number(businessDate(businessNow()).slice(0, 4)),state?.market?.seasons)} value={f.season} onChange={value=>set('season',value)} /></Field>
            <Field label={uiText(fabricDomain?'面料分类':'品类')}><OptionInput ariaLabel={fabricDomain?'面料分类':'品类'} options={fabricDomain?FABRIC_CATEGORIES:GARMENT_CATEGORIES} value={f.category} onChange={value=>set('category',value)} /></Field>
            <Field label={uiText("参考开发案")} error={err('sourceDevId')} full><Select value={f.sourceDevId||''} onChange={event=>set('sourceDevId',event.target.value||undefined)} options={[{value:'',label:'不引用已有开发案'},...(state?.devs.filter(dev=>developmentDomain(dev.values)===domain).map(dev=>({value:dev.id,label:`${dev.code} · ${dev.name}`,preserveLabel:true}))||[])]} />{f.sourceDevId&&<Button size="sm" onClick={autofill}>{uiText("带入要求")}</Button>}</Field>
          </FormGrid></FormSection>
          <FormSection title={uiText("开发类型")}><ChoiceCards ariaLabel={uiText("开发类型")} value={f.kind} onChange={value=>set('kind',value)} options={[{value:'new',title:'全新开发'},{value:'rev',title:'基于已有改版'},{value:'copy',title:'复制其他客户款'}]} /></FormSection>
        </>}
        {step==='style'&&!fabricDomain&&<FormSection title={uiText("款式与面料")}><FormGrid>
          <Field label={uiText("面料")} required error={err('fabric')}><PresetTextInput icon={Palette} ariaLabel="面料" presets={garmentFabricPresets} value={f.fabric} onChange={value=>set('fabric',value)} placeholder="成分 / 克重 / 名称，或点选在用面料" /></Field>
          <Field label={uiText("颜色")}><PresetTextInput ariaLabel="颜色" presets={COMMON_COLORS} value={f.color} onChange={value=>set('color',value)} placeholder="例如：浅石色" /></Field>
          <Field label={uiText("目标 FOB 单价")} error={err('target')}><TextInput value={f.target} onChange={event=>set('target',event.target.value)} suffix={`USD / ${uiUnit('件')}`} placeholder="0.00" inputMode="decimal" /></Field>
          <Field label={uiText("尺码基准")}><OptionInput ariaLabel="尺码基准" options={DEV_SIZE_BASES} value={f.sizeBase} onChange={value=>set('sizeBase',value)} /></Field>
          <Field label={uiText("开发目标")} full><TextArea value={f.goal} onChange={event=>set('goal',event.target.value)} rows={4} placeholder={uiText("要验证的版型、手感、工艺重点…")} /></Field>
        </FormGrid></FormSection>}
        {step==='style'&&fabricDomain&&<>
          <FormSection title={uiText("面料目标与规格")}>
            {err('fabricRequirements')&&<Banner tone="bad" title={uiText("规格尚未完整")}>{err('fabricRequirements')}</Banner>}
            <FormGrid>
              <Field label={uiText("面料描述")} full><TextInput value={f.fabric} onChange={e=>set('fabric',e.target.value)} placeholder={uiText("名称、手感或参考来源；未知可注明待寻样")}/></Field>
              <Field label={uiText("目标成分")} full><CompositionInput ariaLabel="目标成分" format="colon" allowPending defaultExpanded value={requirements.composition} onChange={value=>setRequirement('composition',value)}/></Field>
              <Field label={uiText("目标克重")}><PresetTextInput ariaLabel="目标克重" inputMode="decimal" presets={FABRIC_WEIGHT_PRESETS} value={requirements.weightValue} onChange={value=>set('fabricRequirements',{...requirements,weightValue:value,...(value.trim()&&!requirements.weightUnit?{weightUnit:'g/m²'}:{})})}/></Field>
              <Field label={uiText("克重原单位")}><OptionInput ariaLabel="克重原单位" options={WEIGHT_UNITS} value={requirements.weightUnit} onChange={value=>setRequirement('weightUnit',value)}/></Field>
              <Field label={uiText("目标幅宽")}><PresetTextInput ariaLabel="目标幅宽" inputMode="decimal" presets={FABRIC_WIDTH_PRESETS} value={requirements.widthValue} onChange={value=>set('fabricRequirements',{...requirements,widthValue:value,...(value.trim()&&!requirements.widthUnit?{widthUnit:'cm'}:{})})}/></Field>
              <Field label={uiText("幅宽原单位")}><OptionInput ariaLabel="幅宽原单位" options={WIDTH_UNITS} value={requirements.widthUnit} onChange={value=>setRequirement('widthUnit',value)}/></Field>
              <Field label={uiText("纱支要求")}><PresetTextInput ariaLabel="纱支要求" presets={yarnPresets} value={requirements.yarn} onChange={value=>setRequirement('yarn',value)}/></Field>
              <Field label={uiText("组织 / 花型")}><OptionInput ariaLabel="组织 / 花型" options={WEAVES} value={requirements.weave} onChange={value=>setRequirement('weave',value)}/></Field>
              <Field label={uiText("颜色参考")}><PresetTextInput ariaLabel="颜色参考" presets={COMMON_COLORS} value={f.color} onChange={value=>set('color',value)}/></Field>
              <Field label={uiText("用途")}><OptionInput ariaLabel="用途" options={GARMENT_CATEGORIES} value={requirements.usage} onChange={value=>setRequirement('usage',value)}/></Field>
              <Field label={uiText("手感要求")}><PresetTextInput ariaLabel="手感要求" presets={FABRIC_HANDLES} value={requirements.handle} onChange={value=>setRequirement('handle',value)}/></Field>
              <Field label={uiText("后整理")}><OptionInput ariaLabel="后整理" options={FINISHES} value={requirements.finish} onChange={value=>setRequirement('finish',value)}/></Field>
              <Field label={uiText("性能要求")} full><TextArea value={requirements.performance} onChange={e=>setRequirement('performance',e.target.value)}/></Field>
              <Field label={uiText("目标单价")} error={err('target')}><TextInput value={f.target} inputMode="decimal" onChange={e=>set('target',e.target.value)}/></Field>
              <Field label={uiText("目标价币种")}><OptionInput ariaLabel="目标价币种" strict options={CURRENCIES} value={f.targetCurrency||''} onChange={value=>set('targetCurrency',value)}/></Field>
              <Field label={uiText("计价单位")}><OptionInput ariaLabel="计价单位" strict options={FABRIC_PRICE_UNITS} value={f.targetUnit||''} onChange={value=>set('targetUnit',value)}/></Field>
              <Field label={uiText("开发目标")} full><TextArea value={f.goal} onChange={e=>set('goal',e.target.value)} rows={3}/></Field>
            </FormGrid>
          </FormSection>
        </>}
        {step==='plan'&&<FormSection title={uiText("工厂与计划")}>
          {fabricDomain&&<Field label={uiText("打样方式")} full><DevSampleModeChoice value={f.stages?'staged':'parallel'} onChange={mode=>{if(mode===(f.stages?'staged':'parallel'))return;setF(previous=>{const next={...previous};if(mode==='staged'){next.stages=previous.stages||emptyStagePlan();next.factories=[];}else{delete next.stages;next.factories=[];}return next;});setDirty(true);setMessage('');}}/></Field>}
          {f.stages?<div style={{marginBottom:18}}><DevStageChainEditor state={state} value={f.stages} options={factories} onChange={stages=>{setF(previous=>({...previous,stages,factories:stages.map(row=>row.factoryId).filter(Boolean)}));setDirty(true);setMessage('');}}/></div>:<div style={{display:'flex',flexDirection:'column',gap:12,marginBottom:18}}>{factories.map(factory=><Checkbox key={factory.id} checked={f.factories.includes(factory.id)} disabled={factory.unavailable&&!f.factories.includes(factory.id)} onChange={checked=>set('factories',checked?[...f.factories,factory.id]:f.factories.filter(id=>id!==factory.id))} label={<><b style={{fontWeight:500}}>{factory.name}</b>{uiText(factory.unavailable?' · 当前不可用':factory.historical?' · 历史工厂':'')}</>} />)}{!factories.length&&<p className="mist-note">{uiText("尚无可用的")}{uiText(fabricDomain?'面料工厂':'成衣加工供应商')}{uiText("，请先在此添加实际工厂。")}</p>}{canAddFactory&&<Button style={{alignSelf:'flex-start'}} onClick={()=>{if(formRevisionRef.current===undefined)formRevisionRef.current=computeLiveRevision();setFactoryDialog(true);}}>{uiText("新增工厂")}</Button>}</div>}
          {err('factories')&&<p className="mist-field-hint" role="alert">{err('factories')}</p>}
          <FormGrid>
            <Field label={uiText("目标日期")} required error={err('due')}><TextInput icon={CalendarDays} type="date" value={f.due} onChange={event=>set('due',event.target.value)} /></Field>
            <Field label={uiText("协作人")}><TextInput icon={Users} value={f.collaborators} onChange={event=>set('collaborators',event.target.value)} placeholder={uiText("使用顿号或逗号分隔")} /></Field>
            {fabricDomain&&<><Field label={uiText("计划样品形态")} required><OptionInput ariaLabel="计划样品形态" options={FABRIC_SAMPLE_FORMS} value={f.sampleForm||''} onChange={value=>{set('sampleForm',value);set('sampleUnit',sampleFormUnit(value));}}/></Field><Field label={uiText("计划样品单位")}><TextInput readOnly value={f.sampleUnit||''}/></Field></>}
            <Field label={uiText("首样数量")} required error={err('sampleQuantity')}><TextInput icon={Factory} value={f.sampleQuantity} onChange={event=>set('sampleQuantity',event.target.value)} inputMode={fabricDomain?'decimal':'numeric'} suffix={`${uiUnit(fabricDomain?(f.sampleUnit||''):'件')} / ${uiText('工厂')}`} /></Field>
          </FormGrid>
        </FormSection>}
        {step==='files'&&<FormSection title={uiText("附件")}>
          <UploadZone disabled={writeLocked||loading||!state} title={uiText("上传附件")} hint={uiText("PDF、图片、Excel · ≤50MB")} onFiles={files=>{if(!writeLocked&&!loading&&state)void upload(files);}} />
          {selectedFiles.map(file=><div className="mist-row mist-section" key={file.id}><FileName file={file} files={selectedFiles} formatName={maskDevCreateFileName} /><ImageRoleTag files={state?.files} ids={fileIds} id={file.id}/><span className="mist-spacer" />{canWrite&&imageRole(state?.files,fileIds,file.id)==='supplement'&&<TextLink disabled={writeLocked} onClick={()=>{if(writeLocked)return;setFileIds(previous=>withPrimaryImage(previous,file.id));setDirty(true);}}>{uiText("设为主图")}</TextLink>}<TextLink icon={Download} onClick={()=>void downloadFile({...file,name:maskDevCreateFileName(file.name)}).catch(cause=>setMessage(cause instanceof Error?cause.message:'下载失败'))}>{uiText("下载")}</TextLink>{canWrite&&<TextLink icon={Trash2} disabled={writeLocked} data-ai-sensitive="true" onClick={()=>{if(!writeLocked)void removeFile(file.id);}}>{uiText("移除")}</TextLink>}</div>)}
        </FormSection>}
        {step==='review'&&<FormSection title={uiText("确认提交")}><KeyValue items={[{label:'开发对象',value:f.name||'—'},{label:'发起方',value:uiText(developmentInitiatorLabel(f))},{label:'费用',value:uiText(developmentCharged(f)?'收费':'不收费')},{label:developmentInitiator(f)==='internal'?'款号':'客户 / 款号',value:developmentInitiator(f)==='internal'?(f.style||'—'):`${customerName} · ${f.style||'—'}`},{label:'季节 / 品类',value:`${f.season} · ${uiText(f.category)}`},{label:'面料 / 颜色',value:`${f.fabric||'—'} · ${f.color||'—'}`},{label:fabricDomain?'目标单价':'目标 FOB 单价',value:f.target?`${f.target} ${fabricDomain?f.targetCurrency:'USD'} / ${uiUnit(fabricDomain?(f.targetUnit||''):'件')}`:'—'},...(fabricDomain?[{label:'目标成分',value:requirements.composition},{label:'克重 / 幅宽原值',value:`${requirements.weightValue||uiText('待分析')} ${requirements.weightUnit} / ${requirements.widthValue||uiText('待分析')} ${requirements.widthUnit}`},{label:'纱支 / 组织',value:`${requirements.yarn} / ${uiText(requirements.weave)}`},{label:'用途 / 手感',value:`${uiText(requirements.usage)||'—'} / ${uiText(requirements.handle)||'—'}`},{label:'后整理 / 性能',value:`${uiText(requirements.finish)||'—'} / ${requirements.performance||'—'}`},{label:'计划形态',value:uiText(f.sampleForm)||'—'}]:[{label:'尺码基准',value:uiText(f.sizeBase)}]),{label:'开发目标',value:f.goal||'—'},{label:f.stages?'工序链':'工厂',value:f.stages&&state?devStageChainText(canReadSuppliers?devStagesOf(state,f.stages):devStagesOf(state,f.stages).map(st=>({...st,factory:st.factory?uiText('已隐藏'):''}))):f.factories.map(id=>canReadSuppliers?developmentFactoryName(state,id):uiText('已隐藏')).join(locale==='en-US'?', ':'、')||'—'},{label:'协作人',value:f.collaborators||'—'},{label:'首样数量',value:`${f.sampleQuantity} ${uiUnit(fabricDomain?(f.sampleUnit||''):'件')} / ${uiText('工厂')}`},{label:'目标日期',value:f.due||'—'},{label:'附件',value:ui`${selectedFiles.length} 个`}]} /></FormSection>}
        <FormFooter><span className="mist-note">{locale==='en-US'?`Step ${idx+1} / ${STEPS.length}`:`第 ${idx+1} / ${STEPS.length} 步`}</span><span className="mist-spacer" />{idx>0&&<Button variant="quiet" icon={ArrowLeft} data-ai-guide="dev-create.prev" onClick={()=>{setStep(STEPS[idx-1].id);setTouched(false);}}>{uiText("上一步")}</Button>}{idx<STEPS.length-1?<Button variant="primary" iconRight={ArrowRight} data-ai-guide="dev-create.next" data-ai-guide-label={uiText("下一步")} onClick={next}>{uiText("下一步")}</Button>:<Button variant="primary" loading={busy} iconRight={ArrowRight} data-ai-guide="dev-create.submit" data-ai-guide-label={uiText("创建开发案")} data-ai-sensitive="true" onClick={()=>void save(true)}>{uiText("创建开发案")}</Button>}</FormFooter>
      </fieldset></Card>
    </div>
    <InlineDevelopmentFactoryDialog open={factoryDialog} domain={domain} onClose={()=>setFactoryDialog(false)} onCommittedRevision={nextRev=>{noteReceiptRevision({revision:nextRev},formRevisionRef.current);}} onCreated={(_name,id)=>{if(formRevisionRef.current===undefined)formRevisionRef.current=computeLiveRevision();selfMutationStepsRef.current+=1;set('factories',[...new Set([...f.factories,id])]);}}/>
    <Dialog open={leave} onClose={()=>{if(!busy)continueEditing();}} title={uiText("离开未保存的开发案？")} footer={<>{recovery}<Button variant="quiet" disabled={busy} data-ai-guide="unsaved.stay" data-ai-guide-label={uiText("继续编辑")} onClick={continueEditing}>{uiText("继续编辑")}</Button><Button variant="quiet" disabled={busy} data-ai-guide="unsaved.discard" data-ai-guide-label={uiText("放弃并返回")} onClick={leaveRequested}>{uiText("放弃并返回")}</Button><Button variant="primary" loading={busy} disabled={writeLocked} data-ai-sensitive="true" onClick={()=>void save(false,{closeLeaveOnInvalid:true})}>{uiText("保存草稿")}</Button></>} />
  </MistPage>;
}
