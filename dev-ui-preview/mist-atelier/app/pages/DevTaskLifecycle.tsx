import React from 'react';
import {Banner,Button,Checkbox,Dialog,Field,FormGrid,KeyValue,Pill,Select,TextArea,TextInput} from '../../../../components/mist';
import {uiText} from '../../../../services/interfaceLanguage';
import type {MistCommand,MistDev,MistState,MistVersion} from '../../../../server/src/shared/mistWorkspace';
import {developmentTaskHasFollowups,developmentTaskLifecycleReadKeys,type DevelopmentTaskClosePlan,type DevelopmentTaskEndKind,type DevelopmentTaskResolution} from '../../../../server/src/shared/mistDevelopmentTaskLifecycle';
import {stableJson} from '../../../../server/src/shared/stableJson';
import {useMistWorkspace} from '../runtime/workspace';
import {useOptionalMistSession} from '../runtime/auth';
import {collectHiddenTextTokens,replaceHiddenCounterpartyNames} from '../runtime/riskPrivacy';
import {useUnsavedGuard} from './modules/useUnsavedGuard';
import {useRouteScope} from './modules/useRouteDraft';
import {businessWhen} from './modules/pageKit';
export function physicalFactoryTask(state:MistState,dev:MistDev,version:MistVersion|undefined){if(!version)return;const root=version.minor?state.versions.find(v=>v.id===version.minor!.parentVersionId&&!v.minor):version;return root?.devId===dev.id&&dev.versionIds.includes(root.id)?root:undefined;}
function valueAt(state:MistState,path:string[]){let value:any=state;for(const p of path)value=p.startsWith('k:')?value?.[p.slice(2)]:Array.isArray(value)?value.find(v=>v?.id===p.slice(2)):undefined;return value;}
function signature(state:MistState,devId:string,target:MistVersion|undefined,mode:'task'|'case'|'reopenTask',plan:DevelopmentTaskClosePlan|undefined){const command={type:mode==='task'?'development.task.end':mode==='reopenTask'?'development.task.reopen':'development.close',payload:{devId,...(target?{versionId:target.id}:{})}};const review=mode==='task'?plan?.tasks.find(t=>t.versionId===target?.id):mode==='reopenTask'?{versionId:target?.id,end:target?.taskEnd}:plan;return stableJson([review,developmentTaskLifecycleReadKeys(state,command).map(path=>[path,valueAt(state,path)])]);}
export function FactoryTaskEndFacts({state,dev,version}:{state:MistState;dev:MistDev;version?:MistVersion}){
 const session=useOptionalMistSession();
 const canReadCustomers=!session||session.hasPermission('relations:read');
 const canReadSuppliers=!session||session.hasPermission('suppliers:read');
 const hiddenNames=React.useMemo(()=>collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers}),[state,canReadCustomers,canReadSuppliers]);
 const maskText=(raw?:string|null)=>{if(!raw)return '';return hiddenNames.length?replaceHiddenCounterpartyNames(raw,hiddenNames):raw;};
 const task=physicalFactoryTask(state,dev,version),end=task?.taskEnd;if(!task||!end)return null;
 return <div className="mist-section"><KeyValue items={[{label:'工厂任务',value:<>{task.label} <Pill tone={end.kind==='completed'?'ok':'neutral'}>{uiText(end.kind==='completed'?'已完成':'已终止')}</Pill></>},{label:'处理原因',value:maskText(end.reason)},{label:'办理',value:end.by+' · '+businessWhen(end.at)}]}/></div>;
}
export function DevTaskEndDialog({open,mode,caseKind='archived',state,dev,version,onClose}:{open:boolean;mode:'task'|'case'|'reopenTask';caseKind?:'archived'|'cancelled';state:MistState;dev:MistDev;version?:MistVersion;onClose:()=>void}){
 const w=useMistWorkspace(),session=useOptionalMistSession(),scope=useRouteScope(),target=physicalFactoryTask(state,dev,version),livePlan=w.workspace?.developmentTaskClosePlans?.[dev.id];
 const identity=w.workspace?.id+':'+session?.user?.id+':'+session?.sessionKey+':'+dev.id,token=identity+':'+mode+':'+(mode!=='case'?target?.id:caseKind),active=React.useRef(token);active.current=token;
 const canWrite=session?.hasPermission('products:read')===true&&session?.hasPermission('products:write')===true;
 const canReadCustomers=!session||session.hasPermission('relations:read');
 const canReadSuppliers=!session||session.hasPermission('suppliers:read');
 const canWriteRef=React.useRef(canWrite);
 canWriteRef.current=canWrite;
 const hiddenNames=React.useMemo(()=>collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers}),[state,canReadCustomers,canReadSuppliers]);
 const maskText=(raw?:string|null)=>{if(!raw)return '';return hiddenNames.length?replaceHiddenCounterpartyNames(raw,hiddenNames):raw;};
 const maskFactory=(name?:string)=>canReadSuppliers?(name||'—'):uiText('已隐藏');
 const ready=canWrite&&!!livePlan&&!livePlan.unavailable&&Number.isSafeInteger(w.workspace?.revision)&&(mode==='case'||mode==='task'&&!!livePlan.tasks.find(t=>t.versionId===target?.id)||mode==='reopenTask'&&!!target?.taskEnd&&!dev.closure&&!target.archivedAt&&target.qcDecision?.kind!=='abandon'&&target.qcDecision?.kind!=='resample');
 const [basis,setBasis]=React.useState<{revision:number;signature:string;plan:DevelopmentTaskClosePlan;token:string;endId?:string;end?:MistVersion['taskEnd']}|null>(null),[note,setNote]=React.useState(''),[kind,setKind]=React.useState<DevelopmentTaskEndKind|''>(''),[choices,setChoices]=React.useState<Record<string,{kind:DevelopmentTaskResolution['kind']|'';reason:string}>>({}),[retain,setRetain]=React.useState(false),[failure,setFailure]=React.useState(''),[busy,setBusy]=React.useState(false);const initialized=React.useRef(''),lock=React.useRef<symbol|null>(null);
 const busyRef=React.useRef(busy);
 busyRef.current=busy;
 const changed=!!basis&&(basis.token!==token||basis.signature!==signature(state,dev.id,target,mode,livePlan)),plan=basis?.plan,task=plan?.tasks.find(t=>t.versionId===target?.id),rows=plan?.tasks||[];
 const hasPending = Boolean(w.pending || w.pendingCreate);
 const dirty = open && canWrite && ready && !changed && !busy && !hasPending && (note.trim() !== '' || kind !== '' || retain || Object.values(choices).some(c => c.kind !== '' || c.reason.trim() !== ''));
 const unsaved = useUnsavedGuard({ dirty });
 const liveRev = (): number | undefined => {
  const fromGetter = typeof w.getLiveRevision === 'function' ? w.getLiveRevision() : undefined;
  const g = typeof fromGetter === 'number' && Number.isSafeInteger(fromGetter) && fromGetter >= 0 ? fromGetter : undefined;
  const fromProp = w.workspace?.revision;
  const p = typeof fromProp === 'number' && Number.isSafeInteger(fromProp) && fromProp >= 0 ? fromProp : undefined;
  return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
 };
 React.useEffect(()=>()=>{lock.current=null;},[]);
 React.useLayoutEffect(()=>{if(!open){initialized.current='';lock.current=null;setBasis(null);return;}const revNow=liveRev()??w.workspace?.revision??0;if(initialized.current!==token){initialized.current=token;lock.current=null;setNote('');setKind('');setChoices({});setRetain(false);setFailure('');setBusy(false);unsaved.restore();setBasis(ready?{revision:revNow,signature:signature(state,dev.id,target,mode,livePlan),plan:structuredClone(livePlan!),token,endId:target?.taskEnd?.id,end:target?.taskEnd?{...target.taskEnd}:undefined}:null);}else if(!basis&&ready)setBasis({revision:revNow,signature:signature(state,dev.id,target,mode,livePlan),plan:structuredClone(livePlan!),token,endId:target?.taskEnd?.id,end:target?.taskEnd?{...target.taskEnd}:undefined});},[open,token,ready]);
 React.useEffect(() => {
  if (open && !canWrite && !busy && !lock.current) {
   unsaved.release();
   onClose();
  }
 }, [open, canWrite, busy, unsaved.release, onClose]);
 const requestClose = () => { if (busy || lock.current) return; unsaved.guard(onClose); };
 const ownPending=w.pending?.kind==='command'&&((w.pending.command?.type==='development.task.end'&&mode==='task')||(w.pending.command?.type==='development.close'&&mode==='case')||(w.pending.command?.type==='development.task.reopen'&&mode==='reopenTask'))&&(w.pending.command.payload as {devId?:string})?.devId===dev.id;
 const followups=mode==='case'?plan?.followups:task?{qcCount:task.qcCount,originalLoanCount:task.originalLoanCount,financialPending:false}:undefined;
 const needsAck=mode==='case'&&!!plan&&developmentTaskHasFollowups(plan),completeChoices=mode==='reopenTask'?true:mode==='task'?!!kind:rows.every(row=>!!choices[row.versionId]?.kind);
 const locked=busy||w.loading||w.saving||hasPending||!!w.error;
 const controlsDisabled=locked||!canWrite||!ready||changed;
 const finish=async(recover=false)=>{if(lock.current||busyRef.current||busy||(!recover&&(!canWriteRef.current||locked||!basis||!ready||changed||!note.trim()||!completeChoices||needsAck&&!retain)))return;const bound=token,boundScope=scope,opToken=Symbol('dev-task-end');const wasDirty=dirty;lock.current=opToken;busyRef.current=true;setBusy(true);setFailure('');if(wasDirty)unsaved.release();try{if(recover){const result=await w.recover();if(!result){if(wasDirty)unsaved.restore();setFailure('原操作结果尚待核对');return;}}else{const command:MistCommand=mode==='task'?{type:'development.task.end',payload:{devId:dev.id,versionId:target!.id,kind:kind as DevelopmentTaskEndKind,reason:note.trim()}}:mode==='reopenTask'?{type:'development.task.reopen',payload:{devId:dev.id,versionId:target!.id,expectedTaskEndId:basis!.endId!,reason:note.trim()}}:{type:'development.close',payload:{devId:dev.id,kind:caseKind,reason:note.trim(),taskResolutions:rows.map(row=>({versionId:row.versionId,kind:choices[row.versionId].kind as DevelopmentTaskResolution['kind'],reason:choices[row.versionId].reason.trim()||note.trim()})),retainFollowups:retain}};await w.run(command,{expectedRevision:basis!.revision});}if(active.current===bound&&boundScope.isCurrent()){unsaved.release();onClose();}}catch(e){if(active.current===bound&&boundScope.isCurrent()){if(wasDirty)unsaved.restore();const errObj=e as {status?:unknown;statusCode?:unknown;code?:unknown}|null;if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){const refreshed=liveRev();if(refreshed!==undefined)setBasis(prev=>prev?{...prev,revision:refreshed}:prev);}const text=e instanceof Error?e.message:String(e);setFailure(text);w.dismissError?.(text);}}finally{if(lock.current===opToken){lock.current=null;busyRef.current=false;if(active.current===bound)setBusy(false);}}};
 const title=mode==='task'?'结束工厂任务':mode==='reopenTask'?'恢复工厂任务':caseKind==='cancelled'?'取消开发案':'归档开发案';
 return <><Dialog open={open} onClose={requestClose} title={uiText(title)} width={760} footer={<>{(w.error||failure||changed)&&!w.pending&&<Button disabled={busy} onClick={()=>void w.refresh()}>{uiText('重新读取')}</Button>}{ownPending&&<Button disabled={busy} onClick={()=>void finish(true)}>{uiText('核对原操作结果')}</Button>}<Button disabled={busy} onClick={requestClose}>{uiText('返回')}</Button><Button variant="primary" loading={busy} disabled={locked||!ready||!basis||changed||!note.trim()||!completeChoices||needsAck&&!retain} onClick={()=>void finish()}>{uiText(mode==='task'?'确认结束任务':mode==='reopenTask'?'确认恢复任务':caseKind==='cancelled'?'确认取消':'确认归档')}</Button></>}>
  {(failure||w.error||changed||!ready)&&<Banner tone={ownPending?'warn':'bad'} title={uiText(ownPending?'结果待核对':mode==='reopenTask'?'尚未恢复':'尚未结束')}>{uiText(failure||w.error||(changed?'任务或未结事项已变化，请重新打开核对':'任务资料尚不可读或当前账号不能办理'))}</Banner>}
  <KeyValue items={[{label:'开发案',value:dev.code+' · '+maskText(dev.name)},...(mode!=='case'&&target?[{label:'工厂任务',value:target.label+' · '+maskFactory(target.factory)},{label:'实物返样',value:uiText(target.returnedAt?'已登记':'未登记')}]:[])]}/>
  {mode!=='case'?<><FormGrid>{mode==='task'&&<Field label={uiText('结束方式')} required><Select aria-label={uiText('结束方式')} value={kind} disabled={controlsDisabled} onChange={e=>setKind(e.target.value as DevelopmentTaskEndKind)} options={[{value:'',label:'请选择处理'},...(task?.canComplete?[{value:'completed',label:'正常完成'}]:[]),{value:'terminated',label:'终止任务'}]}/></Field>}<Field label={uiText(mode==='reopenTask'?'恢复原因':'处理原因')} required full><TextArea aria-label={uiText(mode==='reopenTask'?'恢复原因':'处理原因')} value={note} disabled={controlsDisabled} onChange={e=>setNote(e.target.value)}/></Field></FormGrid>{mode==='reopenTask'&&basis?.end&&<KeyValue items={[{label:'原结束方式',value:uiText(basis.end.kind==='completed'?'已完成':'已终止')},{label:'原处理原因',value:maskText(basis.end.reason)},{label:'原办理',value:basis.end.by+' · '+businessWhen(basis.end.at)}]}/>}</>:<>
   <Field label={uiText('原因')} required full><TextArea aria-label={uiText('原因')} value={note} disabled={controlsDisabled} onChange={e=>setNote(e.target.value)}/></Field>
   {basis&&rows.length===0&&<p className="mist-note">{uiText('没有未结工厂任务')}</p>}
   {rows.map(row=><div className="mist-section" key={row.versionId}><FormGrid><Field label={<span>{row.label} · {maskFactory(row.factory)}</span>} required><Select aria-label={uiText('任务处理')+' '+row.label} value={choices[row.versionId]?.kind||''} disabled={controlsDisabled} onChange={e=>setChoices(old=>({...old,[row.versionId]:{kind:e.target.value as DevelopmentTaskResolution['kind'],reason:old[row.versionId]?.reason||''}}))} options={[{value:'',label:'请选择处理'},...(row.canComplete?[{value:'completed',label:'正常完成'}]:[]),{value:'terminated',label:'终止任务'},{value:'retained',label:'保留待续'}]}/></Field><Field label={uiText('处理说明')}><TextInput aria-label={uiText('任务说明')+' '+row.label} placeholder={uiText('使用本案原因')} value={choices[row.versionId]?.reason||''} disabled={controlsDisabled} onChange={e=>setChoices(old=>({...old,[row.versionId]:{kind:old[row.versionId]?.kind||'',reason:e.target.value}}))}/></Field></FormGrid></div>)}
   {Object.values(choices).some(row=>row.kind==='retained')&&<p className="mist-note">{uiText('保留的工厂任务在恢复开发案后继续。')}</p>}
  </>}
  {followups&&<>{followups.qcCount>0&&<p>{uiText('QC待处理')} · {followups.qcCount}</p>}{followups.originalLoanCount>0&&<p>{uiText('原物待归还')} · {followups.originalLoanCount}</p>}{followups.financialPending&&<p>{uiText('收费或账款待后续处理')}</p>}</>}
  {needsAck&&<Checkbox label={uiText('保留后续处理')} checked={retain} onChange={setRetain} disabled={controlsDisabled}/>}
 </Dialog>{unsaved.dialog}</>;
}
