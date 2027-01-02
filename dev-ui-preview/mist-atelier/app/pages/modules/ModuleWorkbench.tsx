import { uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** Shared T2/T3 lists and T4 editors. Domain pages own fields, transitions and authority. */
import React from 'react';
import {useEditorStepFocus} from '../../runtime/editorFocus';
import { ArrowLeft, ArrowRight, Download, Edit3, Plus } from 'lucide-react';
import { UploadZone, FormFooter, BackLink, Banner, Button, Card, Checkbox, ChoiceCards, DataTable, Dialog, EmptyState, Field, FormGrid, FormSection, KeyValue, MistPage, Mono, PageHeader, Pagination, SearchField, Select, SignaturePad, TextArea, TextInput, Toolbar, VerticalSteps, sortTableRows, useToast, type Column, type DataTableSort } from '../../../../../components/mist';
import { useMistWorkspace,type MistWorkspaceContext,type MistCommandRecovery } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import {MistPresentedErrorContext} from '../../runtime/errorPresentation';
import { useNav } from '../../nav';
import { PreviewSummary, useCompactLayout, useTablePagination, type PreviewSummaryData } from './pageKit';
import { IncotermPlaceInput, OptionInput } from '../OptionInput';
import { FabricRollsInput } from './FabricRollsInput';
import { SizeQuantitiesInput } from './SizeQuantitiesInput';
import { CompositionInput, PresetTextInput, SizeRangeInput } from './SpecInputs';
import { buildSafeCsv, downloadGeneratedBlob, requestGeneratedExport, sanitizeExportFilename } from '../../runtime/exportRequests';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useUnsavedGuard } from './useUnsavedGuard';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { isCalendarDay, parseStrictBusinessInstant } from '../../../../../server/src/shared/mistBusinessClock';
const STRICT_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
function temporalFieldError(f: ModuleField, value: ModuleValue | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (f.type === 'date' && !isCalendarDay(trimmed)) return ui`请填写有效的${uiText(f.label)}`;
  if (f.type === 'month' && !STRICT_MONTH_RE.test(trimmed)) return ui`请填写有效的${uiText(f.label)}`;
  if (f.type === 'datetime-local' && parseStrictBusinessInstant(trimmed) === null) return ui`请填写有效的${uiText(f.label)}`;
  return undefined;
}
export type ModuleValue = string | number | boolean;
export const moduleFileIds = (value: ModuleValue | undefined): string[] => typeof value === 'string' && value ? value.split(',').filter(Boolean) : [];
export const moduleSignature = (value: ModuleValue | undefined): { svg: string } | undefined => typeof value === 'string' && value.startsWith('<svg') ? { svg: value } : undefined;
/** 合同与资金类批准的手写签字字段（必填，整行）。 */
export const signatureField = (label = '批准签字'): ModuleField => ({ key: 'signature', label, type: 'signature', required: true });
export type ModuleValues = Record<string, ModuleValue>;
type ModuleFieldCondition = {key:string;values?:string[];notEmpty?:boolean;match?:(value:string,values:ModuleValues)=>boolean};
/** files：上传后的附件 ID 以逗号分隔存入取值，用 moduleFileIds 读取。 */
/** signature：当场手写签字，取值为签字 SVG；用 moduleSignature 读取，作为命令的 signature 选项发送（不进命令 payload）。 */
export const fieldRequired=(f:ModuleField,values:ModuleValues)=>!!f.required||!!f.requiredIf?.(values);
export type ModuleField = {key:string;label:string;type?:'text'|'number'|'date'|'month'|'datetime-local'|'select'|'radio'|'choice'|'preset'|'composition'|'sizeRange'|'incoterm'|'textarea'|'rolls'|'sizes'|'checkbox'|'files'|'signature';options?:Array<{value:string;label:string;preserveLabel?:boolean}>;optionsOf?:(values:ModuleValues)=>Array<{value:string;label:string;preserveLabel?:boolean}>;/** choice：常用选项 + 手动填写；strict 时只能选列表内的值。 */strict?:boolean;required?:boolean;/** 按其他字段取值决定必填（如生产分支的成衣产前样须记尺码）。 */requiredIf?:(values:ModuleValues)=>boolean;hint?:string;placeholder?:string;suffix?:string;inputMode?:React.HTMLAttributes<HTMLInputElement>['inputMode'];readonly?:boolean;sensitive?:boolean;min?:number;max?:number;maxLength?:number;step?:number|string;syncQuantityKey?:string;defaultQuantity?:string;validate?:(value:ModuleValue|undefined,values:ModuleValues)=>string|undefined;when?:ModuleFieldCondition|ModuleFieldCondition[]};
export type ModuleEditorSection = {id:string;label:string;description?:string;fields:string[]};
export type ModuleEditorSpec = {title:string;preserveTitle?:boolean;openRecoveredRecord?:(id:string)=>void;onFilesUploaded?:(addedCount:number)=>void;review?:(values:ModuleValues,state:MistWorkspaceContext['state'],change:(key:string,value:ModuleValue)=>void)=>{content:React.ReactNode;submitLabel:string}|undefined;description?:string;preserveDescription?:boolean;sections?:ModuleEditorSection[];fields:ModuleField[];initialValues:ModuleValues;submit:(values:ModuleValues)=>Promise<unknown>;submitLabel?:string;submitVariant?:'primary'|'danger';/** 跨字段业务前提（如来源条目的履约模式不允许此采购内容）：返回原因即阻止下一步与保存；服务端仍做同样校验。 */issue?:(values:ModuleValues)=>string;/** 字段联动：返回需要同步改写的其他字段（如选来源条目后带出数量、单位）。 */derive?:(key:string,value:ModuleValue,values:ModuleValues)=>Partial<ModuleValues>};
/** Domain-owned sections preserve the Mist T9 geometry without arbitrary six-field business boundaries.
 * Any unassigned fields remain visible in fallback sections; a partial declaration can never hide data. */
/** Applicability only: authorization and transaction constraints remain server-owned. */
export function moduleVisibleFields(spec:ModuleEditorSpec,values:ModuleValues=spec.initialValues){
  const current={...spec.initialValues,...values};return spec.fields.filter(field=>!field.when||(Array.isArray(field.when)?field.when:[field.when]).every(condition=>{const v=String(current[condition.key]??'');if(condition.match)return condition.match(v,current);if(condition.notEmpty)return v.trim().length>0;return (condition.values||[]).includes(v);}));
}
function applicableValues(spec:ModuleEditorSpec,values:ModuleValues){
  const result={...values},active=new Set(moduleVisibleFields(spec,values).map(field=>field.key));
  for(const field of spec.fields)if(!active.has(field.key))delete result[field.key];return result;
}
export function moduleEditorSections(spec:ModuleEditorSpec,values:ModuleValues=spec.initialValues){
  const visible=moduleVisibleFields(spec,values);
  const groups:Array<{id:string;label:string;description?:string;fields:ModuleField[]}>=[],used=new Set<string>();
  for(const section of spec.sections||[]){
    const fields=section.fields.flatMap(key=>{const field=visible.find(item=>item.key===key);if(!field||used.has(key))return[];used.add(key);return[field];});
    if(fields.length)groups.push({...section,fields});
  }
  const remaining=visible.filter(field=>!used.has(field.key));
  for(let i=0;i<remaining.length;i+=6){const chunk=remaining.slice(i,i+6);const label=groups.length===0?'基本信息':groups.length===1?'业务信息':groups.length===2?'补充信息':chunk.every(f=>f.type==='textarea'||/note|remark|desc|memo/i.test(f.key))?'备注与说明':`更多信息 ${groups.length-1}`;groups.push({id:'fallback-'+i,label,fields:chunk});}
  groups.push({id:'review',label:'确认提交',fields:[]});
  return groups;
}
function fieldOptions(field:ModuleField,values:ModuleValues){return field.optionsOf?field.optionsOf(values):field.options||[];}
function selectValue(field:ModuleField,value:ModuleValue|undefined,values:ModuleValues){const current=String(value??'');return fieldOptions(field,values).some(option=>option.value===current)?current:'';}
function selectError(field:ModuleField,value:ModuleValue|undefined,values:ModuleValues){const current=String(value??'');return field.type==='select'&&current!==''&&!fieldOptions(field,values).some(option=>option.value===current)?ui`请重新选择${uiText(field.label)}`:'';}
function selectPlaceholder(field:ModuleField,values:ModuleValues){return fieldOptions(field,values).some(option=>option.value==='')||(fieldRequired(field,values)&&selectValue(field,values[field.key],values)!=='')?undefined:'请选择';}
/** A recovered acknowledgement belongs to one failed form submission, never to another open form. */
function useRecoveredModuleCommand(spec:ModuleEditorSpec|null,workspace:MistWorkspaceContext){
  const [attempt,setAttempt]=React.useState<{form:ModuleEditorSpec;key:Pick<MistCommandRecovery,'requestId'|'workspaceId'|'actorId'>}|null>(null),[completedForm,setCompletedForm]=React.useState<{form:ModuleEditorSpec;resultId?:string}|null>(null);
  React.useEffect(()=>{setAttempt(null);setCompletedForm(null);},[spec,workspace.workspace?.id]);
  const acknowledgement=workspace.commandRecovery;
  const matched=!!spec&&attempt?.form===spec&&!!acknowledgement&&attempt.key.requestId===acknowledgement.requestId&&attempt.key.workspaceId===acknowledgement.workspaceId&&attempt.key.actorId===acknowledgement.actorId&&workspace.workspace?.id===acknowledgement.workspaceId;
  React.useEffect(()=>{if(matched&&spec)setCompletedForm({form:spec,resultId:acknowledgement?.resultId});},[matched,spec]);
  const failed=(problem:unknown)=>{
    const key=problem&&typeof problem==='object'?(problem as {mistPendingCommand?:Partial<MistCommandRecovery>}).mistPendingCommand:undefined;
    if(spec&&key&&typeof key.requestId==='string'&&typeof key.workspaceId==='string'&&typeof key.actorId==='string')setAttempt({form:spec,key:{requestId:key.requestId,workspaceId:key.workspaceId,actorId:key.actorId}});
  };
  // Derive immediately as well as latch, so clearing pending cannot briefly re-enable Save.
  const retained=completedForm?.form===spec&&attempt?.key.workspaceId===workspace.workspace?.id&&attempt?.key.actorId===acknowledgement?.actorId;
  return {completed:!!spec&&(matched||retained),resultId:matched?acknowledgement?.resultId:retained?completedForm?.resultId:undefined,failed};
}
function ModuleFilesInput({label,ids,disabled,scopeKey,onChange,onUploaded,onError,onBusyChange}:{label:string;ids:string[];disabled:boolean;scopeKey?:unknown;onChange:(ids:string[])=>void;onUploaded?:(addedCount:number)=>void;onError:(message:string)=>void;onBusyChange?:(busy:boolean)=>void}){
  const {state,uploadFile}=useMistWorkspace(),[busy,setBusy]=React.useState(false);
  const mounted=React.useRef(true),idsRef=React.useRef(ids),busyRef=React.useRef(false),epochRef=React.useRef(0);
  const onBusyChangeRef=React.useRef(onBusyChange);
  onBusyChangeRef.current=onBusyChange;
  const onUploadedRef=React.useRef(onUploaded);
  onUploadedRef.current=onUploaded;
  idsRef.current=ids;
  React.useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;epochRef.current++;if(busyRef.current){busyRef.current=false;onBusyChangeRef.current?.(false);}};},[]);
  React.useEffect(()=>{epochRef.current++;if(busyRef.current){busyRef.current=false;setBusy(false);onBusyChangeRef.current?.(false);}},[scopeKey]);
  const add=async(files:File[])=>{
    if(busyRef.current||busy||!files.length)return;
    const epoch=epochRef.current;
    busyRef.current=true;setBusy(true);onBusyChangeRef.current?.(true);onError('');
    const added:string[]=[];
    try{
      for(const file of files){
        const uploaded=await uploadFile(file);
        if(!mounted.current||epoch!==epochRef.current)return;
        added.push(uploaded.id);
      }
      if(mounted.current&&epoch===epochRef.current&&added.length){
        onUploadedRef.current?.(added.length);
        onChange([...idsRef.current,...added]);
      }
    }catch(e){
      if(mounted.current&&epoch===epochRef.current){
        if(added.length){
          onUploadedRef.current?.(added.length);
          onChange([...idsRef.current,...added]);
        }
        onError(e instanceof Error?e.message:'附件上传失败');
      }
    }finally{
      if(epoch===epochRef.current){
        busyRef.current=false;
        if(mounted.current)setBusy(false);
        onBusyChangeRef.current?.(false);
      }
    }
  };
  return <div className="mist-col">{!disabled&&!busy&&<UploadZone title={uiText(label)} onFiles={files=>void add(files)} />}{busy&&<span className="mist-note">{uiText('上传中…')}</span>}
    {ids.map(id=><div key={id} className="mist-row"><span>{state?.files.find(f=>f.id===id)?.name||uiText('附件不可读')}</span><span className="mist-spacer" />{!disabled&&!busy&&<Button size="sm" variant="quiet" onClick={()=>onChange(idsRef.current.filter(x=>x!==id))}>{uiText('移除')}</Button>}</div>)}</div>;
}
export function ModuleEditorDialog({spec,onClose,onSaved}:{spec:ModuleEditorSpec|null;onClose:()=>void;onSaved?:()=>void}){
  useInterfaceLanguage();
  const workspace=useMistWorkspace(),{saving,pending,pendingCreate}=workspace,toast=useToast(),recovery=useRecoveredModuleCommand(spec,workspace);
  const [values,setValues]=React.useState<ModuleValues>(()=>(spec?{...spec.initialValues}:{})),[initialSnapshot,setInitialSnapshot]=React.useState<string|null>(()=>(spec?stableJson({...spec.initialValues}):null)),[error,setError]=React.useState(''),[errorKind,setErrorKind]=React.useState<'validate'|'save'>('save'),[busy,setBusy]=React.useState(false),[uploadingCount,setUploadingCount]=React.useState(0);
  const clearError=React.useCallback(()=>{setError('');setErrorKind('save');},[]);
  const reportValidationError=(message:string)=>{setError(message);setErrorKind('validate');};
  const reportSaveError=(message:string)=>{setError(message);setErrorKind('save');};
  const mounted=React.useRef(true),lock=React.useRef(false),generation=React.useRef(0),prevSpec=React.useRef(spec);
  const handleUploadBusy=React.useCallback((next:boolean)=>{setUploadingCount(c=>Math.max(0,c+(next?1:-1)));},[]);
  const currentSnapshot=React.useMemo(()=>stableJson(values),[values]);
  const dirty=!!spec&&!recovery.completed&&!pending&&!pendingCreate&&initialSnapshot!==null&&currentSnapshot!==initialSnapshot;
  const unsaved=useUnsavedGuard({dirty});
  React.useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;generation.current++;};},[]);
  React.useEffect(()=>{
    if(prevSpec.current===spec)return;
    prevSpec.current=spec;
    generation.current++;
    const next=spec?{...spec.initialValues}:{};
    setValues(next);
    setInitialSnapshot(spec?stableJson(next):null);
    clearError();
    setBusy(false);
    setUploadingCount(0);
    lock.current=false;
    if(spec)unsaved.restore();
  },[spec,unsaved.restore,clearError]);
  const visible=spec?moduleVisibleFields(spec,values):[];
  const uploading=uploadingCount>0;
  const disabled=busy||uploading||saving||!!pending||!!pendingCreate||recovery.completed;
  const submit=async()=>{
    if(!spec||disabled||lock.current)return;
    for(const f of visible){if(fieldRequired(f,values)&&(values[f.key]===undefined||String(values[f.key]).trim()==='')){reportValidationError(f.type==='signature'?'请先手写签字':ui`请填写${uiText(f.label)}`);return;}const invalid=selectError(f,values[f.key],values);if(invalid){reportValidationError(invalid);return;}const fieldIssue=f.validate?.(values[f.key],values);if(fieldIssue){reportValidationError(fieldIssue);return;}const temporalIssue=temporalFieldError(f,values[f.key]);if(temporalIssue){reportValidationError(temporalIssue);return;}}
    {const issue=spec.issue?.(values);if(issue){reportValidationError(issue);return;}}
    const isBlank=(v:unknown)=>v===undefined||v===null||(typeof v==='string'&&v.trim()==='');
    const converted=applicableValues(spec,values);for(const f of visible)if(f.type==='number'){
      const val=converted[f.key];
      if(isBlank(val)&&!fieldRequired(f,values))continue; const raw=typeof val==='string'?val.trim():val; const n=Number(raw);
      if(raw===''||!Number.isFinite(n)||(f.min!==undefined&&n<f.min)||(f.max!==undefined&&n>f.max)){reportValidationError(ui`${uiText(f.label)}无效`);return;}converted[f.key]=n;
    }
    const run=++generation.current;lock.current=true;setBusy(true);clearError();
    const wasDirty=dirty;
    if(wasDirty)unsaved.release();
    try{await spec.submit(converted);if(mounted.current&&run===generation.current){onSaved?.();onClose();toast('已保存');}}
    catch(problem){if(wasDirty)unsaved.restore();if(mounted.current&&run===generation.current){recovery.failed(problem);const message=problem instanceof Error?problem.message:'保存未完成，请重试';reportSaveError(message);workspace.dismissError?.(message);}}
    finally{if(mounted.current&&run===generation.current){lock.current=false;setBusy(false);}}
  };
  const change=(key:string,value:ModuleValue)=>{setValues(v=>{const next={...v,[key]:value};return spec?.derive?{...next,...spec.derive(key,value,next)} as ModuleValues:next;});clearError();};
  const requestClose=()=>{if(busy||uploading||lock.current)return;unsaved.guard(onClose);};
  return <><Dialog open={!!spec} title={spec?.preserveTitle ? spec.title : uiText(spec?.title||'编辑')} preserveTitle onClose={requestClose} width={760}
    footer={<><Button disabled={busy||uploading} data-ai-guide="dialog.close" onClick={requestClose}>{uiText(recovery.completed?"关闭":"取消")}</Button>{recovery.completed?<Button variant="primary" onClick={()=>{onClose();if(recovery.resultId)spec?.openRecoveredRecord?.(recovery.resultId);}}>{uiText("查看记录")}</Button>:<Button variant={spec?.submitVariant||'primary'} loading={busy} disabled={disabled} data-ai-sensitive="true" onClick={()=>void submit()}>{uiText(spec?.submitLabel||'保存')}</Button>}</>}>
    {spec?.description&&<p className="mist-sub" style={{margin:'0 0 12px'}}>{spec.preserveDescription?spec.description:uiText(spec.description)}</p>}
    {recovery.completed?<Banner variant="status" tone="ok" title={uiText("原操作已保存")}/>:error&&<Banner tone="bad" title={uiText(errorKind==='validate'?'操作未完成':'未能保存')} preserveText>{uiText(error)}</Banner>}
    {(pending||pendingCreate)&&!saving&&<Banner tone="warn" title={uiText("请先核对上次操作的结果")}>{uiText("输入会保留；使用页面上的原请求核对入口后继续。")}</Banner>}
    <FormGrid>{visible.map(f=>{const control=f.type==='choice'?<OptionInput ariaLabel={f.label} options={fieldOptions(f,values)} strict={f.strict} value={String(values[f.key]??'')} disabled={disabled||f.readonly} onChange={v=>change(f.key,v)} />
      :f.type==='radio'?<ChoiceCards ariaLabel={f.label} cols={2} value={String(values[f.key]??'')} disabled={disabled||f.readonly} options={fieldOptions(f,values).map(o=>({value:o.value,title:o.label}))} onChange={v=>change(f.key,v)} />
      :f.type==='preset'?<PresetTextInput ariaLabel={f.label} presets={fieldOptions(f,values)} value={String(values[f.key]??'')} suffix={f.suffix} inputMode={f.inputMode} placeholder={f.placeholder} disabled={disabled||f.readonly} onChange={v=>change(f.key,v)} />
      :f.type==='composition'?<CompositionInput ariaLabel={f.label} value={String(values[f.key]??'')} disabled={disabled||f.readonly} onChange={v=>change(f.key,v)} />
      :f.type==='sizeRange'?<SizeRangeInput ariaLabel={f.label} value={String(values[f.key]??'')} placeholder={f.placeholder} disabled={disabled||f.readonly} onChange={v=>change(f.key,v)} />
      :f.type==='incoterm'?<IncotermPlaceInput ariaLabel={f.label} value={String(values[f.key]??'')} disabled={disabled||f.readonly} onChange={v=>change(f.key,v)} />
      :f.type==='select'?<Select name={f.key} data-ai-sensitive={f.sensitive?'true':undefined} aria-label={uiText(f.label)} placeholder={uiText(selectPlaceholder(f,values))} value={selectValue(f,values[f.key],values)} options={fieldOptions(f,values)} disabled={disabled||f.readonly} onChange={e=>change(f.key,e.target.value)} />
      :f.type==='textarea'?<TextArea name={f.key} data-ai-sensitive={f.sensitive?'true':undefined} rows={4} maxLength={f.maxLength} aria-label={uiText(f.label)} value={String(values[f.key]??'')} disabled={disabled||f.readonly} onChange={e=>change(f.key,e.target.value)} />
      :f.type==='rolls'?<FabricRollsInput ariaLabel={f.label} value={String(values[f.key]??'')} disabled={disabled||f.readonly} onChange={v=>change(f.key,v)} currentQuantity={f.syncQuantityKey?Number(values[f.syncQuantityKey]):undefined} onSyncTotal={f.syncQuantityKey?total=>change(f.syncQuantityKey!,total):undefined} />
      :f.type==='sizes'?<SizeQuantitiesInput ariaLabel={f.label} value={String(values[f.key]??'')} disabled={disabled||f.readonly} onChange={v=>change(f.key,v)} currentQuantity={f.syncQuantityKey?Number(values[f.syncQuantityKey]):undefined} onSyncTotal={f.syncQuantityKey?total=>change(f.syncQuantityKey!,total):undefined} suggestedSizes={fieldOptions(f,values).map(o=>o.value).filter(Boolean)} defaultQuantity={f.defaultQuantity} />
      :f.type==='checkbox'?<Checkbox label={uiText(f.label)} preserveLabel checked={!!values[f.key]} disabled={disabled||f.readonly} onChange={v=>change(f.key,v)} />
      :f.type==='signature'?<SignaturePad ariaLabel={f.label} disabled={disabled||!!f.readonly} onChange={v=>change(f.key,v?.svg??'')} />
      :f.type==='files'?<ModuleFilesInput label={f.label} scopeKey={spec} ids={moduleFileIds(values[f.key])} disabled={disabled||!!f.readonly} onBusyChange={handleUploadBusy} onUploaded={spec?.onFilesUploaded} onChange={ids=>change(f.key,ids.join(','))} onError={message=>{if(message)reportValidationError(message);else clearError();}} />
      :<TextInput name={f.key} data-ai-sensitive={f.sensitive?'true':undefined} aria-label={uiText(f.label)} type={f.type||'text'} min={f.min} max={f.max} maxLength={f.maxLength} step={f.step} value={String(values[f.key]??'')} disabled={disabled||f.readonly} onChange={e=>change(f.key,e.target.value)} />;
      return <Field key={f.key} label={f.type==='checkbox'?undefined:uiText(f.label)} required={fieldRequired(f,values)} hint={uiText(f.hint)} group={f.type==='radio'} full={f.type==='textarea'||f.type==='rolls'||f.type==='sizes'||f.type==='composition'||f.type==='files'||f.type==='signature'||f.type==='radio'}>{f.sensitive?<div data-ai-sensitive="true" style={{display:'contents'}}>{control}</div>:control}</Field>;})}</FormGrid>
  </Dialog>{unsaved.dialog}</>;
}
/** confirmTitle：点按后先弹确认（mar52 / mar58 等归档类动作），确认后才执行 run。 */
export type ModuleRowAction<T>={label:string|((row:T)=>string);run:(row:T)=>Promise<unknown>|void;disabled?:(row:T)=>boolean;disabledReason?:(row:T)=>string|undefined;confirmTitle?:(row:T)=>string;sensitive?:boolean};
/** T2 quick preview: only what is needed to recognise the record and decide whether to open it.
 * Long sections (tables, attachments, history) belong to the full detail page, never to the 340px column. */
export type ModulePreviewSummary=PreviewSummaryData;
export type ModuleWorkbenchProps<T extends {id:string}>={title:string;eyebrow?:string;description?:string;detailDescription?:(row:NoInfer<T>)=>React.ReactNode;rows:T[];/** All records the detail may show, so a record filtered out by its own action (e.g. archived) stays open. */allRows?:T[];columns:Column<NoInfer<T>>[];searchText?:(row:NoInfer<T>)=>string;rowKey?:(row:NoInfer<T>)=>string;exportRows?:(filtered:NoInfer<T>[])=>void;create?:ModuleEditorSpec;edit?:(row:NoInfer<T>)=>ModuleEditorSpec|undefined;detail?:(row:NoInfer<T>)=>React.ReactNode;detailSurface?:'card'|'sections';rowActions?:ModuleRowAction<NoInfer<T>>[];headerActions?:React.ReactNode;tabs?:React.ReactNode;filters?:React.ReactNode;toolbar?:React.ReactNode;/** Local parent-owned filters can join search/page reset; never changes a business record. */filtersActive?:boolean;filterKey?:string;onClearFilters?:()=>void;preview?:boolean;summary?:(row:NoInfer<T>)=>ModulePreviewSummary;openLabel?:string;showWorkspaceError?:boolean;pageSize?:number};
export function ModuleWorkbench<T extends {id:string}>({title,eyebrow,description,detailDescription,rows,allRows,columns,searchText,rowKey,exportRows,create,edit,detail,detailSurface='card',rowActions=[],headerActions,tabs,filters,toolbar,filtersActive=false,filterKey,onClearFilters,preview,summary,openLabel='打开完整详情',showWorkspaceError=true,pageSize=12}:ModuleWorkbenchProps<T>){
  useInterfaceLanguage();
  const workspace=useMistWorkspace(),session=useOptionalMistSession(),toast=useToast(),{route,go}=useNav(),compact=useCompactLayout();
  const presentedError=React.useContext(MistPresentedErrorContext);
  const hasSnapshot=!!workspace.state;
  const workspaceScopeKey=`${session?.sessionKey??''}\0${session?.user?.id??''}\0${workspace.workspace?.id??''}`;
  const [query,setQuery]=React.useState(''),[selected,setSelected]=React.useState<string|null>(route.id||null),[editor,setEditor]=React.useState<ModuleEditorSpec|null>(null),[editorOrigin,setEditorOrigin]=React.useState<'create'|'edit'|'action'|null>(null),[editorActionMeta,setEditorActionMeta]=React.useState<{index:number;label:string;rowKey:string}|null>(null),[failure,setFailure]=React.useState(''),[acting,setActing]=React.useState(false);
  const closeEditor=React.useCallback(()=>{setEditor(null);setEditorOrigin(null);setEditorActionMeta(null);},[]);
  const actionLock=React.useRef(false);
  const actionEpochRef=React.useRef(0);
  const prevScopeKeyRef=React.useRef(workspaceScopeKey);
  React.useEffect(()=>{setSelected(route.id||null);setFailure('');},[route.id]);
  const routeContext=JSON.stringify(route);
  React.useEffect(()=>{closeEditor();},[routeContext,closeEditor]);
  React.useEffect(()=>{
    if(prevScopeKeyRef.current===workspaceScopeKey)return;
    prevScopeKeyRef.current=workspaceScopeKey;
    actionEpochRef.current+=1;
    actionLock.current=false;
    setActing(false);
    setQuery('');
    setSelected(route.id||null);
    setFailure('');
    closeEditor();
  },[workspaceScopeKey,route.id,closeEditor]);
  const selectionKey=route.id??selected;
  const active=React.useRef(true),currentContext=React.useRef(routeContext),currentSelection=React.useRef(selectionKey),currentScope=React.useRef(workspaceScopeKey);
  currentContext.current=routeContext;currentSelection.current=selectionKey;currentScope.current=workspaceScopeKey;
  React.useEffect(()=>{active.current=true;return()=>{active.current=false;actionEpochRef.current+=1;actionLock.current=false;};},[]);
  const getKey=rowKey||((r:T)=>r.id);
  const filtering=!!query||filtersActive;
  const filtered=rows.filter(r=>!query||(searchText?searchText(r):Object.values(r).filter(v=>typeof v==='string'||typeof v==='number').join(' ')).toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const sortScopeKey=`${workspaceScopeKey}\0${route.view}\0${route.section??''}`;
  const [sort,setSort]=React.useState<DataTableSort|null>(null);
  const prevSortScopeRef=React.useRef(sortScopeKey);
  const effectiveSort=prevSortScopeRef.current!==sortScopeKey?null:sort;
  React.useEffect(()=>{
    if(prevSortScopeRef.current!==sortScopeKey){
      prevSortScopeRef.current=sortScopeKey;
      setSort(null);
    }
  },[sortScopeKey]);
  const sortedFiltered=React.useMemo(()=>sortTableRows(filtered,columns,effectiveSort),[filtered,columns,effectiveSort]);
  const pagination=useTablePagination(sortedFiltered.length,`${workspaceScopeKey}\0${route.view}\0${route.section??''}\0${query}\0${filtersActive?1:0}\0${filterKey??''}`,pageSize);
  const {page:visiblePage,pages,start,end,setPage}=pagination;
  const clearFilters=()=>{setQuery('');setPage(1);onClearFilters?.();};
  const current=hasSnapshot?(rows.find(r=>getKey(r)===selectionKey)||allRows?.find(r=>getKey(r)===selectionKey)||null):null;
  const locked=acting||workspace.saving||!!workspace.pending||!!workspace.pendingCreate||!hasSnapshot||workspace.loading;
  const act=async(action:ModuleRowAction<T>,row:T)=>{if(locked||actionLock.current)return;const origin=routeContext,rowId=getKey(row),boundScope=workspaceScopeKey,boundEpoch=actionEpochRef.current;actionLock.current=true;setActing(true);setFailure('');try{await action.run(row);}catch(problem){if(active.current&&currentScope.current===boundScope&&actionEpochRef.current===boundEpoch&&currentContext.current===origin&&currentSelection.current===rowId)setFailure(problem instanceof Error?problem.message:'操作未完成');}finally{if(actionEpochRef.current===boundEpoch){actionLock.current=false;if(active.current&&currentScope.current===boundScope)setActing(false);}}};
  const editSpec=current?edit?.(current):undefined;
  const hasCreate=Boolean(create);
  const hasEditSpec=Boolean(editSpec);
  const activeConfirmActionAllowed=React.useMemo(()=>{
    if(!editorActionMeta||!current)return false;
    if(getKey(current)!==editorActionMeta.rowKey)return false;
    const action=rowActions[editorActionMeta.index];
    if(!action||!action.confirmTitle)return false;
    const label=typeof action.label==='function'?action.label(current):action.label;
    if(label!==editorActionMeta.label)return false;
    return !action.disabled?.(current);
  },[editorActionMeta,current,rowActions]);
  React.useEffect(()=>{
    if(!editor||workspace.saving)return;
    const allowed=editorOrigin==='create'?hasCreate:editorOrigin==='edit'?hasEditSpec:editorOrigin==='action'?activeConfirmActionAllowed:true;
    if(!allowed)closeEditor();
  },[editor,editorOrigin,workspace.saving,hasCreate,hasEditSpec,activeConfirmActionAllowed,closeEditor]);
  const controls=current&&(editSpec||rowActions.length)?<div className="mist-row mist-module-actions">{editSpec&&<Button icon={Edit3} disabled={locked} onClick={()=>{setEditorOrigin('edit');setEditorActionMeta(null);setEditor(editSpec);}}>{uiText("编辑")}</Button>}{rowActions.map((a,index)=>{const label=typeof a.label==='function'?a.label(current):a.label;const disabled=!!a.disabled?.(current);const reason=disabled?a.disabledReason?.(current):undefined;const aiSensitive=a.sensitive===true?'true':a.sensitive===false?'false':undefined;return <Button key={index} disabled={locked||disabled} title={reason?uiText(reason):undefined} data-ai-sensitive={aiSensitive} onClick={()=>{if(a.confirmTitle){setEditorOrigin('action');setEditorActionMeta({index,label,rowKey:getKey(current)});setEditor({title:a.confirmTitle(current),submitLabel:uiText(label),fields:[],initialValues:{},submit:async()=>{await a.run(current);}});return;}void act(a,current);}}>{uiText(label)}</Button>;})}</div>:null;
  const recordDetail=!hasSnapshot?<EmptyState title={uiText(workspace.error?'读取失败':'正在读取记录')} compact/>:current?detail?.(current):<EmptyState title={uiText(workspace.loading?'正在读取记录':selectionKey?'未找到这条记录':'选择一条记录')} compact />;
  const body=<div className="mist-col" data-module-detail>{controls}{recordDetail}</div>;
  const previewSummary=preview&&current&&summary?summary(current):null;
  // Compact layouts hide the preview column, so a selected record opens as its full page instead.
  const fullDetail=!!route.id&&(!preview||compact||route.detail==='full');
  const returnToList=()=>{const {view,id,detail:detailMode,...target}=route;setSelected(null);setFailure('');go(view,undefined,target);};
  const openFullDetail=()=>{if(current){const {view,id,...target}=route;go(view,getKey(current),{...target,detail:'full'});}};
  const publicCode=current?Object.entries(current).find(([key,value])=>['code','number','sku'].includes(key)&&typeof value==='string'&&value.trim())?.[1]:undefined;
  const publicName=current?Object.entries(current).find(([key,value])=>['name','title'].includes(key)&&typeof value==='string'&&value.trim())?.[1]:undefined;
  if(editor&&editor.fields.length>3)return <ModuleEditorPage spec={editor} onClose={closeEditor} />;
  if(fullDetail)return <MistPage>
    <BackLink onClick={returnToList}>{ui`返回${uiText(title)}`}</BackLink>
    <PageHeader description={detailDescription&&current?detailDescription(current):publicName?<span>{String(publicName)}</span>:undefined} eyebrow={publicCode?<Mono preserve>{String(publicCode)}</Mono>:uiText(eyebrow)} title={uiText(title+'详情')} actions={controls}/>
    {failure&&!workspace.error?.startsWith(failure)&&<FailureNotice title={"操作未完成"} detail={failure} />}
    {showWorkspaceError&&workspace.error&&workspace.error!==presentedError&&<FailureNotice title="读取失败" detail={workspace.error} retry={()=>void workspace.refresh()} retryLabel="重新读取" />}
    {detailSurface==='sections'&&current?<div className="mist-col" data-module-detail data-detail-surface="sections">{recordDetail}</div>:<Card><div className="mist-card-body mist-col" data-module-detail>{recordDetail}</div></Card>}
    <ModuleEditorDialog spec={editor} onClose={closeEditor}/>
  </MistPage>;
  return <MistPage><PageHeader  eyebrow={uiText(eyebrow)} title={uiText(title)} actions={<>{headerActions}{exportRows&&<Button icon={Download} disabled={locked||!sortedFiltered.length} onClick={()=>exportRows(sortedFiltered)}>{uiText("导出")}</Button>}{create&&<Button variant="primary" icon={Plus} disabled={locked} onClick={()=>{setEditorOrigin('create');setEditor(create);}}>{uiText("新建")}</Button>}</>} />
    {failure&&!workspace.error?.startsWith(failure)&&<FailureNotice title={"操作未完成"} detail={failure} />}
    {showWorkspaceError&&workspace.error&&workspace.error!==presentedError&&<FailureNotice title="读取失败" detail={workspace.error} retry={()=>void workspace.refresh()} retryLabel="重新读取" />}
    {hasSnapshot?(()=>{const showPreview=!!preview&&!compact&&!!selectionKey;return <>{tabs}<Toolbar right={toolbar}><SearchField value={query} onChange={setQuery} placeholder={uiText('搜索'+title)} />{filters}</Toolbar>
    <section className={showPreview?'mist-split':'mist-grid'} data-preview-summary={showPreview?'':undefined}><Card className={showPreview?undefined:'mist-col-12'}><DataTable loading={workspace.loading} rows={sortedFiltered.slice(start,end)} columns={columns} rowKey={getKey} selectedKey={selectionKey} sort={effectiveSort} onSortChange={next=>{setSort(next);setPage(1);}} sortRowsExternally onRowClick={r=>{setSelected(getKey(r));const {view,id,detail:detailMode,...target}=route;if(preview&&!compact)go(view,getKey(r),target,{keepScroll:true});else go(view,getKey(r),target);}} ariaLabel={uiText(title)} empty={<EmptyState title={uiText(filtering?'没有匹配的记录':'还没有'+title+(title.endsWith('记录')?'':'记录'))} action={filtering?<Button variant="quiet" onClick={clearFilters}>{uiText('清除筛选')}</Button>:create?<Button disabled={locked} onClick={()=>{setEditorOrigin('create');setEditor(create);}}>{uiText("新建")}</Button>:undefined} />} footer={<div className="mist-row"><span className="mist-note">{sortedFiltered.length}{uiText(" 条记录")}</span><span className="mist-spacer"/><Pagination page={visiblePage} pages={pages} onChange={setPage}/></div>} /></Card>
      {showPreview&&<Card as="aside" className="mist-preview" aria-label={uiText("记录预览")}>{current&&previewSummary?<PreviewSummary data={previewSummary} actions={controls} openLabel={openLabel} onOpen={openFullDetail} data-module-detail=""/>
      :<div className="mist-preview-b">{body}{current&&<Button variant="primary" block iconRight={ArrowRight} onClick={openFullDetail}>{uiText(openLabel)}</Button>}</div>}</Card>}</section></>;})():<EmptyState title={uiText(workspace.error?'读取失败':'正在读取记录')} compact/>}
    <ModuleEditorDialog spec={editor} onClose={closeEditor} />
  </MistPage>;
}
const FORMULA_INJECTION_PREFIX = /^\s*[=+\-@\t\r]/;
const SAFE_NEGATIVE_NUMBER = /^-(?:\d+(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/;

/** Neutralize spreadsheet formula triggers (including leading-whitespace bypasses) while keeping finite numbers and valid negative amounts intact. */
export function safeSheetCell(input: unknown): string | number {
  if (input == null) return '';
  if (typeof input === 'number') return Number.isFinite(input) ? input : '';
  const value = String(input);
  return FORMULA_INJECTION_PREFIX.test(value) && !SAFE_NEGATIVE_NUMBER.test(value) ? `'${value}` : value;
}

/** Explicit field rows only; no internal identifiers or raw JSON are exported by default. */
export function downloadModuleCsv(filename:string,headers:string[],rows:Array<Array<unknown>>){
  const data=buildSafeCsv(headers,rows);
  requestGeneratedExport({filename,rowCount:rows.length,run:()=>downloadGeneratedBlob(new Blob([data],{type:'text/csv;charset=utf-8'}),filename)});
}

/** Excel workbook export (one or more sheets). Text that a spreadsheet would run as a formula is kept as text. */
/** fin63：生成 xlsx 文件对象（不下载），供附到邮件；单元格同样防公式注入。 */
export async function buildModuleXlsxFile(filename:string,sheets:Array<{name:string;headers:string[];rows:Array<Array<unknown>>}>):Promise<File>{
  const XLSX=await import('xlsx'),book=XLSX.utils.book_new();
  // Count wide characters when sizing raw export columns; do not stringify numbers
  // or truncate identifiers/content to make them fit. Excel limits column width.
  const textWidth=(value:unknown)=>String(value??'').split(/\r?\n/).reduce((max,line)=>Math.max(max,Array.from(line).reduce((n,char)=>n+(char==='\t'?4:char.codePointAt(0)!>255?2:1),0)),0);
  const usedSheetNames = new Set<string>();
  const safeUniqueSheetName = (raw: string, fallbackIndex: number): string => {
    const cleaned = String(raw ?? '')
      .replace(/[\\/?*[\]:]/g, '_')
      .trim()
      .replace(/^'+|'+$/g, '')
      .slice(0, 31)
      .replace(/^'+|'+$/g, '')
      .trim() || `Sheet${fallbackIndex + 1}`;
    let candidate = cleaned;
    let suffix = 2;
    while (usedSheetNames.has(candidate.toLowerCase())) {
      const tag = ` (${suffix})`;
      candidate = `${cleaned.slice(0, Math.max(1, 31 - tag.length)).replace(/'+$/, '')}${tag}`;
      suffix += 1;
    }
    usedSheetNames.add(candidate.toLowerCase());
    return candidate;
  };
  for (let sheetIndex = 0; sheetIndex < sheets.length; sheetIndex++) {
    const sheet = sheets[sheetIndex];
    const values=[sheet.headers.map(safeSheetCell),...sheet.rows.map(row=>row.map(safeSheetCell))],worksheet=XLSX.utils.aoa_to_sheet(values);
    worksheet['!cols']=sheet.headers.map((_,index)=>({wch:Math.min(240,values.reduce((max,row)=>Math.max(max,textWidth(row[index])),10)+2)}));
    XLSX.utils.book_append_sheet(book,worksheet,safeUniqueSheetName(sheet.name, sheetIndex));
  }
  const bytes=XLSX.write(book,{type:'array',bookType:'xlsx',cellStyles:true});
  return new File([bytes],sanitizeExportFilename(filename,'export.xlsx'),{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
export function downloadModuleXlsx(filename:string,sheets:Array<{name:string;headers:string[];rows:Array<Array<unknown>>}>){
  requestGeneratedExport({filename,rowCount:sheets.reduce((n,s)=>n+s.rows.length,0),run:async()=>{
    downloadGeneratedBlob(await buildModuleXlsxFile(filename,sheets),filename);
  }});
}
export function ModuleEditorPage({spec,onClose}:{spec:ModuleEditorSpec;onClose:()=>void}){
  const locale=useInterfaceLanguage();
  const presentedError=React.useContext(MistPresentedErrorContext);
  const workspace=useMistWorkspace(),toast=useToast(),recovery=useRecoveredModuleCommand(spec,workspace);
  const [values,setValues]=React.useState<ModuleValues>({...spec.initialValues}),[step,setStep]=React.useState(0),[error,setError]=React.useState(''),[errorKind,setErrorKind]=React.useState<'validate'|'save'>('save'),[busy,setBusy]=React.useState(false),[dirty,setDirty]=React.useState(false),[uploadingCount,setUploadingCount]=React.useState(0);
  const clearError=React.useCallback(()=>{setError('');setErrorKind('save');},[]);
  const reportValidationError=(message:string)=>{setError(message);setErrorKind('validate');};
  const reportSaveError=(message:string)=>{setError(message);setErrorKind('save');};
  const unsaved=useUnsavedGuard({dirty:dirty&&!recovery.completed&&!workspace.pending&&!workspace.pendingCreate});
  const specKey=React.useMemo(()=>JSON.stringify([spec.title,spec.initialValues]),[spec.title,spec.initialValues]);
  const live=React.useRef(true),lock=React.useRef(false),generation=React.useRef(0),prevSpecKey=React.useRef(specKey);
  const handleUploadBusy=React.useCallback((next:boolean)=>{setUploadingCount(c=>Math.max(0,c+(next?1:-1)));},[]);
  React.useEffect(()=>{live.current=true;return()=>{live.current=false;generation.current++;};},[]);
  React.useEffect(()=>{
    if(prevSpecKey.current===specKey)return;
    prevSpecKey.current=specKey;
    generation.current++;
    setValues({...spec.initialValues});
    setStep(0);
    setDirty(false);
    clearError();
    setBusy(false);
    setUploadingCount(0);
    lock.current=false;
    unsaved.restore();
  },[specKey,unsaved.restore,clearError]);
  const visible=moduleVisibleFields(spec,values),groups=moduleEditorSections(spec,values),shownStep=Math.min(step,groups.length-1);
  React.useEffect(()=>{setStep(previous=>Math.min(previous,groups.length-1));},[groups.length]);
  const uploading=uploadingCount>0;
  const current=groups[shownStep],last=shownStep===groups.length-1,blocked=busy||uploading||workspace.saving||!!workspace.pending||!!workspace.pendingCreate||recovery.completed;
  const stepRef=useEditorStepFocus(shownStep);
  const isBlankNumber=(v:unknown)=>v===undefined||v===null||(typeof v==='string'&&v.trim()==='');
  const validate=(fields:ModuleField[])=>{for(const f of fields){if(fieldRequired(f,values)&&(values[f.key]===undefined||String(values[f.key]).trim()===''))return f.type==='signature'?'请先手写签字':ui`请填写${uiText(f.label)}`;const invalid=selectError(f,values[f.key],values);if(invalid)return invalid;if(f.type==='number'&&!isBlankNumber(values[f.key])){const raw=typeof values[f.key]==='string'?String(values[f.key]).trim():values[f.key];const n=Number(raw);if(!Number.isFinite(n)||(f.min!==undefined&&n<f.min)||(f.max!==undefined&&n>f.max))return ui`${uiText(f.label)}无效`;}const fieldIssue=f.validate?.(values[f.key],values);if(fieldIssue)return fieldIssue;const temporalIssue=temporalFieldError(f,values[f.key]);if(temporalIssue)return temporalIssue;}return spec.issue?.({...spec.initialValues,...values})||'';};
  const save=async()=>{if(blocked||lock.current)return;const problem=validate(visible);if(problem){reportValidationError(problem);return;}const run=++generation.current;lock.current=true;setBusy(true);clearError();const converted=applicableValues(spec,values);for(const f of visible)if(f.type==='number'&&!isBlankNumber(values[f.key]))converted[f.key]=Number(typeof values[f.key]==='string'?String(values[f.key]).trim():values[f.key]);unsaved.release();try{await spec.submit(converted);if(live.current&&run===generation.current){setDirty(false);onClose();toast('已保存');}}catch(e){if(live.current&&run===generation.current){unsaved.restore();recovery.failed(e);reportSaveError(e instanceof Error?e.message:'保存未完成');}}finally{if(live.current&&run===generation.current){lock.current=false;setBusy(false);}}};
  const set=(key:string,v:ModuleValue)=>{setDirty(true);setValues(old=>{const next={...old,[key]:v};return spec.derive?{...next,...spec.derive(key,v,next)} as ModuleValues:next;});clearError();};
  const review=last&&!recovery.completed?spec.review?.(values,workspace.state,set):undefined;
  const requestClose=()=>{if(busy||uploading||lock.current)return;unsaved.guard(onClose);};
  return <MistPage><BackLink guideKey="editor.back" onClick={requestClose}>{uiText("返回列表")}</BackLink><PageHeader title={spec.preserveTitle ? spec.title : uiText(spec.title)} preserveTitle description={spec.description?(spec.preserveDescription?<span>{spec.description}</span>:uiText(spec.description)):undefined}/>{recovery.completed?<Banner tone="ok" title={uiText("原操作已保存")}/>:error&&presentedError!==error&&<FailureNotice title={errorKind==='validate'?'操作未完成':'未能保存'} detail={error} />}<div ref={stepRef} className="mist-wizard" role="group" aria-label={uiText(current.label)} tabIndex={-1}><VerticalSteps current={String(shownStep)} onSelect={id=>{const target=Number(id);if(!blocked&&target<=step){setStep(target);clearError();}}} steps={groups.map((g,i)=>({id:String(i),label:g.label,done:i<step}))}/><Card>
    <FormSection title={uiText(current.label)}>{last?<KeyValue items={visible.map(f=>({label:f.label,value:f.sensitive?(String(values[f.key]??'').trim()?'****':'—'):f.type==='files'?(moduleFileIds(values[f.key]).map(id=>workspace.state?.files.find(file=>file.id===id)?.name||uiText('附件不可读')).join(locale==='en-US'?', ':'、')||'—'):f.type==='signature'?(String(values[f.key]??'').trim()?uiText('已签字'):'—'):f.type==='checkbox'?(values[f.key]?uiText('是'):uiText('否')):f.type==='select'||f.type==='choice'||f.type==='radio'?(()=>{const opt=fieldOptions(f,values).find(o=>o.value===values[f.key]);return opt?(opt.preserveLabel?opt.label:uiText(opt.label)):String(values[f.key]??'—');})():String(values[f.key]??'—')}))}/>:<FormGrid>{current.fields.map(f=>{const control=f.type==='choice'?<OptionInput ariaLabel={f.label} options={fieldOptions(f,values)} strict={f.strict} value={String(values[f.key]??'')} disabled={blocked||f.readonly} onChange={v=>set(f.key,v)}/>:f.type==='radio'?<ChoiceCards ariaLabel={f.label} cols={2} value={String(values[f.key]??'')} disabled={blocked||f.readonly} options={fieldOptions(f,values).map(o=>({value:o.value,title:o.label}))} onChange={v=>set(f.key,v)}/>:f.type==='preset'?<PresetTextInput ariaLabel={f.label} presets={fieldOptions(f,values)} value={String(values[f.key]??'')} suffix={f.suffix} inputMode={f.inputMode} placeholder={f.placeholder} disabled={blocked||f.readonly} onChange={v=>set(f.key,v)}/>:f.type==='composition'?<CompositionInput ariaLabel={f.label} value={String(values[f.key]??'')} disabled={blocked||f.readonly} onChange={v=>set(f.key,v)}/>:f.type==='sizeRange'?<SizeRangeInput ariaLabel={f.label} value={String(values[f.key]??'')} placeholder={f.placeholder} disabled={blocked||f.readonly} onChange={v=>set(f.key,v)}/>:f.type==='incoterm'?<IncotermPlaceInput ariaLabel={f.label} value={String(values[f.key]??'')} disabled={blocked||f.readonly} onChange={v=>set(f.key,v)}/>:f.type==='select'?<Select name={f.key} data-ai-sensitive={f.sensitive?'true':undefined} aria-label={uiText(f.label)} placeholder={uiText(selectPlaceholder(f,values))} value={selectValue(f,values[f.key],values)} options={fieldOptions(f,values)} disabled={blocked||f.readonly} onChange={e=>set(f.key,e.target.value)}/>:f.type==='textarea'?<TextArea name={f.key} data-ai-sensitive={f.sensitive?'true':undefined} rows={4} maxLength={f.maxLength} aria-label={uiText(f.label)} value={String(values[f.key]??'')} disabled={blocked||f.readonly} onChange={e=>set(f.key,e.target.value)}/>:f.type==='rolls'?<FabricRollsInput ariaLabel={f.label} value={String(values[f.key]??'')} disabled={blocked||f.readonly} onChange={v=>set(f.key,v)} currentQuantity={f.syncQuantityKey?Number(values[f.syncQuantityKey]):undefined} onSyncTotal={f.syncQuantityKey?total=>set(f.syncQuantityKey!,total):undefined}/>:f.type==='sizes'?<SizeQuantitiesInput ariaLabel={f.label} value={String(values[f.key]??'')} disabled={blocked||f.readonly} onChange={v=>set(f.key,v)} currentQuantity={f.syncQuantityKey?Number(values[f.syncQuantityKey]):undefined} onSyncTotal={f.syncQuantityKey?total=>set(f.syncQuantityKey!,total):undefined} suggestedSizes={fieldOptions(f,values).map(o=>o.value).filter(Boolean)} defaultQuantity={f.defaultQuantity}/>:f.type==='checkbox'?<Checkbox label={uiText(f.label)} preserveLabel checked={!!values[f.key]} disabled={blocked||f.readonly} onChange={v=>set(f.key,v)}/>:f.type==='signature'?<SignaturePad ariaLabel={f.label} disabled={blocked||!!f.readonly} onChange={v=>set(f.key,v?.svg??'')} />:f.type==='files'?<ModuleFilesInput label={f.label} scopeKey={specKey} ids={moduleFileIds(values[f.key])} disabled={blocked||!!f.readonly} onBusyChange={handleUploadBusy} onUploaded={spec.onFilesUploaded} onChange={ids=>set(f.key,ids.join(','))} onError={message=>{if(message)reportValidationError(message);else clearError();}}/>:<TextInput name={f.key} data-ai-sensitive={f.sensitive?'true':undefined} aria-label={uiText(f.label)} type={f.type||'text'} min={f.min} max={f.max} maxLength={f.maxLength} step={f.step} value={String(values[f.key]??'')} disabled={blocked||f.readonly} onChange={e=>set(f.key,e.target.value)}/>;return <Field key={f.key} label={f.type==='checkbox'?undefined:uiText(f.label)} required={fieldRequired(f,values)} hint={uiText(f.hint)} group={f.type==='radio'} full={f.type==='textarea'||f.type==='rolls'||f.type==='sizes'||f.type==='composition'||f.type==='files'||f.type==='signature'||f.type==='radio'}>{f.sensitive?<div data-ai-sensitive="true" style={{display:'contents'}}>{control}</div>:control}</Field>;})}</FormGrid>}</FormSection>
    {review?.content}
    <FormFooter><span className="mist-note">{locale==='en-US'?`Step ${shownStep+1} / ${groups.length}`:`第 ${shownStep+1} / ${groups.length} 步`}</span><span className="mist-spacer"/>{step>0&&<Button icon={ArrowLeft} disabled={blocked} data-ai-guide="editor.prev" onClick={()=>{setStep(i=>i-1);clearError();}}>{uiText("上一步")}</Button>}{recovery.completed?<Button variant="primary" onClick={()=>{onClose();if(recovery.resultId)spec?.openRecoveredRecord?.(recovery.resultId);}}>{uiText("查看记录")}</Button>:last?<Button aria-label={uiText(review?.submitLabel||spec.submitLabel||'确认保存')} variant={spec.submitVariant||'primary'} loading={busy} disabled={blocked} data-ai-guide="editor.submit" data-ai-sensitive="true" onClick={()=>void save()}>{uiText(review?.submitLabel||spec.submitLabel||'确认保存')}</Button>:<Button variant="primary" iconRight={ArrowRight} disabled={blocked} data-ai-guide="editor.next" onClick={()=>{const problem=validate(current.fields);if(problem)reportValidationError(problem);else{clearError();setStep(i=>i+1);}}}>{uiText("下一步")}</Button>}</FormFooter>
  </Card></div>{unsaved.dialog}</MistPage>;
}
