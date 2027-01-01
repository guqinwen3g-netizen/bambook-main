import React from 'react';
import {uiText,uiUnit} from '../../../../services/interfaceLanguage';
import {Banner,Button,Card,CardHeader,Checkbox,DataTable,Dialog,Drawer,EmptyState,Field,FormGrid,KeyValue,Mono,Pill,Select,TextArea,TextInput,TextLink,type Column} from '../../../../components/mist';
import type {MistDev,MistState} from '../../../../server/src/shared/mistWorkspace';
import {developmentReferenceLoanRemaining,type DevelopmentReferenceAccess,type DevelopmentReferenceCommand} from '../../../../server/src/shared/mistDevelopmentSampleReferences';
import {fulfillmentPositions,type IncomingDelivery} from '../../../../server/src/shared/mistFulfillment';
import {relationHoldReason,supplierRelationArchivedReason} from '../../../../server/src/shared/mistRelationHold';
import {sampleUnitAllowsDecimal} from '../../../../server/src/shared/mistDevelopmentDomain';
import {productionSupplierUnavailableReason} from '../../../../server/src/shared/mistSupplierStatus';
import {isCalendarDay} from '../../../../server/src/shared/mistBusinessClock';
import {maskSupplierLocation} from '../runtime/riskPrivacy';
import {stableJson} from '../../../../server/src/shared/stableJson';
import {useMistWorkspace} from '../runtime/workspace';
import {useOptionalMistSession} from '../runtime/auth';
import {useNav} from '../nav';
import {useRouteScope} from './modules/useRouteDraft';
import {isRevisionConflictError, validRevision} from './modules/useRevisionLock';
import {useUnsavedGuard} from './modules/useUnsavedGuard';
import {today,RecordFiles} from './modules/fulfillmentKit';
import {CURRENCIES} from '../runtime/tradeOptions';
import {DevelopmentDeliveryFields} from './DevIncomingSamples';
import {developmentReferenceProposalDetails,developmentReferenceSourceFingerprint} from './developmentReferenceProposalDetails';
import {View} from '../../../../types';
type Mode='add'|'remove'|'dispatch'|'return';
type Item={key:number;id:string;quantity:string;location:string};
type Form={sampleId:string;purpose:string;fileIds:string[];reason:string;taskId:string;dispatchId:string;date:string;expected:string;delivery:IncomingDelivery;amount:string;currency:string;zeroReason:string;note:string;items:Item[]};
const blank=():Form=>({sampleId:'',purpose:'',fileIds:[],reason:'',taskId:'',dispatchId:'',date:today(),expected:'',delivery:{kind:'courier',recipient:'',address:'',carrier:'',trackingNo:'',evidence:''},amount:'',currency:'CNY',zeroReason:'',note:'',items:[]});
const referenceDraftSnapshot=(mode:Mode|null,form:Form)=>mode?stableJson({mode,...form,fileIds:[...form.fileIds].sort(),items:form.items.map(({id,quantity,location})=>({id,quantity,location}))}):'';
const titles={add:'引用参考实物',remove:'撤回参考实物',dispatch:'参考实物借送工厂',return:'参考实物归还'};
type Entry=DevelopmentReferenceAccess['referencesByDev'][string][number];
type Props={state:MistState;dev:MistDev;access?:DevelopmentReferenceAccess;disabled?:boolean;onEditingChange?:(value:boolean)=>void};
/** Only the source slice used by an open review is frozen; it is never another stock ledger. */
function checkedState(state:MistState):MistState{return structuredClone({devs:state.devs,versions:state.versions,rounds:state.rounds,files:state.files,settings:state.settings,orders:state.orders.map(o=>({id:o.id,code:o.code})),market:{suppliers:state.market.suppliers,relations:state.market.relations},fulfillment:{samples:state.fulfillment.samples,sampleMovements:state.fulfillment.sampleMovements}}) as MistState;}
export function DevReferenceSamplesCard(props:Props){
 const w=useMistWorkspace(),session=useOptionalMistSession();
 const ownPending=Boolean(w.pending?.kind==='command'&&w.pending.command?.type.startsWith('development.reference.')&&(w.pending.command.payload as {devId?:string})?.devId===props.dev.id);
 const mountedRef=React.useRef(false);
 const hasReadPerm=session?.hasPermission('products:read')===true;
 const keepCard=Boolean(hasReadPerm||(mountedRef.current&&(w.saving||ownPending)));
 if(!keepCard){mountedRef.current=false;return null;}
 const readable=Boolean(props.access?.readableDevIds.includes(props.dev.id));
 const keepReadable=Boolean(readable||(mountedRef.current&&(w.saving||ownPending)));
 mountedRef.current=keepReadable;
 if(!keepReadable)return<Card id="mist-dev-references"><CardHeader title={uiText('参考实物')} tools={<Button size="sm" disabled>{uiText('引用已有实物')}</Button>}/><Banner tone="warn" title={uiText(w.loading?'正在读取参考资料':'参考资料尚不可读')} actions={<Button disabled={w.loading} onClick={()=>void w.refresh()}>{uiText('重新读取')}</Button>}/></Card>;
 return <ReadableReferenceSamplesCard {...props}/>;
}
function ReadableReferenceSamplesCard({state,dev,access,disabled=false,onEditingChange}:Props){
 const w=useMistWorkspace(),session=useOptionalMistSession(),{route,go}=useNav(),scope=useRouteScope(),canRead=session?.hasPermission('products:read')===true,canWrite=canRead&&session?.hasPermission('products:write')===true&&access?.writableDevIds.includes(dev.id)===true,canReadSuppliers=!session||typeof session.hasPermission!=='function'||session.hasPermission('suppliers:read')===true,canDispatch=canWrite&&canReadSuppliers;
 const wRef=React.useRef(w);wRef.current=w;
 const readLiveRevision=()=>{const g=validRevision(wRef.current.getLiveRevision?.()),p=validRevision(wRef.current.workspace?.revision);return g!==undefined&&p!==undefined?Math.max(g,p):(g??p);};
 const key=w.workspace?.id+':'+session?.user?.id+':'+session?.sessionKey+':'+dev.id+':'+(route.versionId||'')+':'+(route.section||''),keyRef=React.useRef(key);keyRef.current=key;
 const [mode,setMode]=React.useState<Mode|null>(null),[selected,setSelected]=React.useState(''),[form,setForm]=React.useState<Form>(blank),[basis,setBasis]=React.useState<{state:MistState;access:DevelopmentReferenceAccess;revision:number}|null>(null),[busy,setBusy]=React.useState(false),[failure,setFailure]=React.useState('');const count=React.useRef(0);
 const scopeEpochRef=React.useRef(0),prevKeyRef=React.useRef(key),inFlightEpochRef=React.useRef<number|null>(null);
 const [initialSnapshot,setInitialSnapshot]=React.useState<string|null>(null);
 const hasPending=Boolean(w.pending||w.pendingCreate);
 const devPending=w.pending?.kind==='command'&&w.pending.command?.type.startsWith('development.reference.')&&(w.pending.command.payload as {devId?:string})?.devId===dev.id;
 const dirty=Boolean(canWrite&&!hasPending&&mode&&initialSnapshot!==null&&referenceDraftSnapshot(mode,form)!==initialSnapshot);
 const unsaved=useUnsavedGuard({dirty});
 const dirtyRef=React.useRef(dirty);
 const unsavedReleaseRef=React.useRef(unsaved.release),unsavedRestoreRef=React.useRef(unsaved.restore);
 React.useLayoutEffect(()=>{if(prevKeyRef.current!==key){prevKeyRef.current=key;scopeEpochRef.current+=1;}},[key]);
 React.useLayoutEffect(()=>{dirtyRef.current=dirty;unsavedReleaseRef.current=unsaved.release;unsavedRestoreRef.current=unsaved.restore;},[dirty,unsaved.release,unsaved.restore]);
 const entries=access?.referencesByDev[dev.id]||[],refs=dev.sampleReferences||[],chosen=entries.find(e=>e.referenceId===selected)||entries.find(e=>!e.withdrawn)||entries[0],ref=refs.find(r=>r.id===chosen?.referenceId),sample=ref&&state.fulfillment.samples.find(s=>s.id===ref.sampleId),locked=disabled||busy||w.loading||w.saving||hasPending||!!w.error;
 React.useEffect(()=>{if(dirtyRef.current)unsavedReleaseRef.current();setMode(null);setInitialSnapshot(null);setBasis(null);setBusy(false);setFailure('');},[key]);
 React.useEffect(()=>{
  const shouldClose=!canRead||(!canWrite&&!devPending)||(!canDispatch&&mode==='dispatch'&&!devPending)||(!!dev.closure&&(mode==='add'||mode==='dispatch')&&!devPending);
  if(shouldClose&&!busy&&!w.saving&&inFlightEpochRef.current!==scopeEpochRef.current){
    if(dirtyRef.current)unsavedReleaseRef.current();
    setMode(null);
    setInitialSnapshot(null);
  }
 },[canRead,canWrite,canDispatch,dev.closure,mode,busy,w.saving,devPending]);
 React.useEffect(()=>{onEditingChange?.(!!mode);return()=>onEditingChange?.(false);},[mode,onEditingChange]);
 React.useEffect(()=>{if(route.section?.startsWith('reference:')){const id=route.section.slice(10);if(entries.some(e=>e.referenceId===id))setSelected(id);const timer=setTimeout(()=>document.getElementById('mist-dev-references')?.scrollIntoView?.({block:'start'}),0);return()=>clearTimeout(timer);}},[route.section,entries.map(e=>e.referenceId).join('|')]);
 const loans=state.fulfillment.sampleMovements.filter(m=>m.kind==='lend'&&m.referenceTransfer?.devId===dev.id),groups=[...new Set(loans.map(m=>m.referenceTransfer!.dispatchId))].map(id=>({id,movements:loans.filter(m=>m.referenceTransfer!.dispatchId===id)}));
 const open=(next:Mode,e?:Entry,dispatchId?:string)=>{
  const liveRev=readLiveRevision();
  if(!canWrite||(next==='dispatch'&&!canDispatch)||locked||!access||liveRev===undefined||(next==='add'||next==='dispatch')&&dev.closure)return;const f=blank(),r=refs.find(r=>r.id===e?.referenceId),s=r&&state.fulfillment.samples.find(s=>s.id===r.sampleId);
  if(next==='add'&&r&&s){f.sampleId=s.id;f.purpose=r.purpose;f.fileIds=r.snapshots.at(-1)!.facts.fileIds.filter(id=>s.fileIds.includes(id)&&state.files.some(x=>x.id===id));}
  if(next==='remove'){if(!e?.canRemove)return;f.sampleId=e.referenceId;}
  if(next==='dispatch'){if(!e?.canDispatch||!s||s.available<=0)return;const positions=fulfillmentPositions(s);f.items=[{key:++count.current,id:e.referenceId,quantity:'',location:positions.length===1?positions[0].location:'__choose__'}];}
  if(next==='return'){f.dispatchId=dispatchId||'';f.items=loans.filter(m=>m.referenceTransfer!.dispatchId===dispatchId&&developmentReferenceLoanRemaining(state,m)>0&&entries.some(e=>e.referenceId===m.referenceTransfer!.referenceId&&e.canReturn)).map(m=>({key:++count.current,id:m.id,quantity:'',location:''}));if(!f.items.length)return;}
  setBasis({state:checkedState(state),access:structuredClone(access),revision:liveRev});setFailure('');setForm(f);setInitialSnapshot(referenceDraftSnapshot(next,f));unsavedRestoreRef.current();setMode(next);
 };
 const closeDialog=()=>{if(dirtyRef.current)unsavedReleaseRef.current();setInitialSnapshot(null);setMode(null);setFailure('');};
 const requestClose=()=>{if(busy||inFlightEpochRef.current===scopeEpochRef.current)return;unsaved.guard(closeDialog);};
 const source=basis?.state||state,sourceDev=source.devs.find(d=>d.id===dev.id)||dev,sourceRefs=sourceDev.sampleReferences||[],available=source.fulfillment.samples.filter(s=>basis?.access.writableSampleIds.includes(s.id)),day=today(),tasks=source.versions.filter(v=>{if(!(v.devId===dev.id&&v.task&&!v.minor&&!v.taskEnd&&!v.archivedAt&&(!v.qcDecision||v.qcDecision.kind==='rework')))return false;const supplier=source.market.suppliers.find(s=>s.id===v.factoryId);return Boolean(supplier&&!productionSupplierUnavailableReason(supplier,day)&&!relationHoldReason(source,{supplierId:supplier.id})&&!supplierRelationArchivedReason(source,supplier.id));});
 const command:DevelopmentReferenceCommand|null=mode==='add'?{type:'development.reference.add',payload:{devId:dev.id,sampleId:form.sampleId,purpose:form.purpose,fileIds:form.fileIds}}:mode==='remove'?{type:'development.reference.remove',payload:{devId:dev.id,referenceId:form.sampleId,reason:form.reason}}:mode==='dispatch'?{type:'development.reference.dispatch',payload:{devId:dev.id,taskVersionId:form.taskId,items:form.items.map(i=>({referenceId:i.id,quantity:Number(i.quantity),sourceLocation:i.location})),sentAt:form.date,...(form.expected?{expectedReturn:form.expected}:{}),delivery:form.delivery,postage:{amount:Number(form.amount),currency:form.currency,zeroReason:form.zeroReason},note:form.note}}:mode==='return'?{type:'development.reference.return',payload:{devId:dev.id,dispatchId:form.dispatchId,items:form.items.filter(i=>i.quantity.trim()).map(i=>({loanId:i.id,quantity:Number(i.quantity),location:i.location})),receivedAt:form.date,delivery:form.delivery,note:form.note}}:null;
 const changed=!!(command&&basis&&developmentReferenceSourceFingerprint(command,basis.state,basis.access)!==developmentReferenceSourceFingerprint(command,state,access)),ownPending=!!command&&w.pending?.kind==='command'&&w.pending.command?.type===command.type&&(w.pending.command.payload as {devId?:string})?.devId===dev.id;
 const finish=async(recover=false)=>{
  if(!command||!basis||inFlightEpochRef.current===scopeEpochRef.current||busy||recover&&!ownPending||!recover&&(!canWrite||(mode==='dispatch'&&!canDispatch)||locked))return;setFailure('');if(!recover){if(changed){setFailure('参考实物或工厂任务已变化，请重新打开核对');return;}
   if(mode==='add'&&(!form.sampleId||!form.purpose.trim())){setFailure(!form.sampleId?'请选择已有实物':'请填写参考用途');return;}
   if(mode==='remove'&&!form.reason.trim()){setFailure('请填写撤回理由');return;}
   if(mode==='dispatch'&&(!form.taskId||form.items.some(i=>!i.id||!i.quantity.trim()||i.location==='__choose__'))){setFailure(!form.taskId?'请选择准确工厂任务':'请选择实物、位置并填写本次数量');return;}
   if(mode==='dispatch'&&!tasks.some(t=>t.id===form.taskId)){setFailure('所选工厂任务关联供应商已暂停、停用、归档或冻结，请重新选择');return;}
   if(mode==='return'&&!form.items.some(i=>i.quantity.trim())){setFailure('请填写本次归还数量');return;}
   if(mode==='dispatch'||mode==='return'){
    const curDay=today();
    if(!isCalendarDay(form.date)||form.date>curDay){setFailure(mode==='dispatch'?'实际寄送日不能晚于今天':'实际归还日不能晚于今天');return;}
    if(mode==='dispatch'&&form.expected.trim()&&(!isCalendarDay(form.expected.trim())||form.expected.trim()<form.date)){setFailure('预计归还日不能早于实际寄送日');return;}
    if(mode==='return'){
     for(const itemRow of form.items){
      if(!itemRow.quantity.trim())continue;
      const loan=source.fulfillment.sampleMovements.find(m=>m.id===itemRow.id);
      const sentDay=loan?.referenceTransfer?.occurredAt;
      if(sentDay&&isCalendarDay(sentDay)&&form.date<sentDay){setFailure('实际归还日不能早于借送寄出日');return;}
     }
    }
    const sampleQtyTicks=new Map<string,number>();
    const posQtyTicks=new Map<string,number>();
    for(const itemRow of form.items){
     const rawQty=itemRow.quantity.trim();
     if(!rawQty)continue;
     if(!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty)){setFailure('数量须为正数且最多四位小数');return;}
     const parsedQty=Number(rawQty);
     if(!Number.isFinite(parsedQty)||parsedQty<=0){setFailure('请填写正数数量');return;}
     if(mode==='dispatch'){
      const refRec=sourceRefs.find(x=>x.id===itemRow.id);
      const sampleRec=refRec&&source.fulfillment.samples.find(x=>x.id===refRec.sampleId);
      const unit=sampleRec?.unit||'';
      if(unit&&!sampleUnitAllowsDecimal(unit)&&!Number.isInteger(parsedQty)){setFailure('按件计量的样品数量须为正整数');return;}
      const ticks=Math.round(parsedQty*10000);
      if(sampleRec){
       const nextSampleTicks=(sampleQtyTicks.get(sampleRec.id)??0)+ticks;
       sampleQtyTicks.set(sampleRec.id,nextSampleTicks);
       if(nextSampleTicks>Math.round(sampleRec.available*10000)){setFailure('本次寄送数量不能超过实物当前可用数量');return;}
       if(itemRow.location!=='__choose__'){
        const pos=fulfillmentPositions(sampleRec).find(p=>p.location===itemRow.location);
        const posKey=`${sampleRec.id}\0${itemRow.location}`;
        const nextPosTicks=(posQtyTicks.get(posKey)??0)+ticks;
        posQtyTicks.set(posKey,nextPosTicks);
        if(pos&&nextPosTicks>Math.round(pos.available*10000)){setFailure('本次寄送数量不能超过所选位置当前可用数量');return;}
       }
      }
     }else{
      const loan=source.fulfillment.sampleMovements.find(m=>m.id===itemRow.id);
      const refRec=sourceRefs.find(x=>x.id===loan?.referenceTransfer?.referenceId);
      const sampleRec=refRec&&source.fulfillment.samples.find(x=>x.id===refRec.sampleId);
      const unit=refRec?.snapshots.find(x=>x.id===loan?.referenceTransfer?.snapshotId)?.facts.unit||sampleRec?.unit||'';
      if(unit&&!sampleUnitAllowsDecimal(unit)&&!Number.isInteger(parsedQty)){setFailure('按件计量的样品数量须为正整数');return;}
      if(loan&&Math.round(parsedQty*10000)>Math.round(developmentReferenceLoanRemaining(source,loan)*10000)){setFailure('本次归还数量不能超过当前未归还数量');return;}
     }
    }
   }
   if(mode==='dispatch'){
    const rawAmount=form.amount.trim();
    if(!rawAmount){setFailure('请填写我方邮费');return;}
    if(!/^\d{1,12}(\.\d{1,2})?$/.test(rawAmount)){setFailure('我方邮费须为非负有效数字（最多两位小数）');return;}
   }
   const r=developmentReferenceProposalDetails(command,state,access);if(!r||r.reason){setFailure(r?.reason||'资料无法完整核对');return;}}
  const bound=key,boundEpoch=scopeEpochRef.current,boundScope=scope;inFlightEpochRef.current=boundEpoch;setBusy(true);try{const result=recover?await w.recover():await w.run(command,{expectedRevision:basis.revision});if(keyRef.current===bound&&scopeEpochRef.current===boundEpoch&&boundScope.isCurrent()){if(!result){setFailure('原操作结果尚待核对');return;}if(result.result.referenceId)setSelected(String(result.result.referenceId));if(dirtyRef.current)unsavedReleaseRef.current();setInitialSnapshot(null);setMode(null);}}
  catch(e){if(keyRef.current===bound&&scopeEpochRef.current===boundEpoch&&boundScope.isCurrent()){if(isRevisionConflictError(e)){const refreshed=readLiveRevision();if(refreshed!==undefined)setBasis(cur=>cur?{...cur,revision:refreshed}:cur);}const message=e instanceof Error?e.message:String(e);setFailure(message);w.dismissError?.(message);}}finally{if(inFlightEpochRef.current===boundEpoch)inFlightEpochRef.current=null;if(keyRef.current===bound&&scopeEpochRef.current===boundEpoch&&boundScope.isCurrent())setBusy(false);}
 };
 const update=(patch:Partial<Form>)=>setForm(f=>({...f,...patch})),item=(key:number,patch:Partial<Item>)=>setForm(f=>({...f,items:f.items.map(i=>i.key===key?{...i,...patch}:i)}));
 const columns:Column<Entry>[]=[{key:'sample',header:uiText('原实物'),width:'2fr',render:e=>{const r=refs.find(r=>r.id===e.referenceId),s=r&&state.fulfillment.samples.find(s=>s.id===r.sampleId);return s?<><Mono preserve>{s.code}</Mono> · {s.name}</>:uiText('来源不可读');}},{key:'purpose',header:uiText('参考用途'),width:'2fr',hideOnMobile:true,preserveCell:true,render:e=>refs.find(r=>r.id===e.referenceId)?.purpose||'—'},{key:'state',header:uiText('状态'),width:'110px',render:e=><Pill tone={e.withdrawn?'neutral':!e.readable?'warn':'accent'}>{uiText(e.withdrawn?'已撤回':e.readable?'引用中':'来源不可读')}</Pill>}];
 const canOpenSamples=!session?.canAccessView||session.canAccessView(View.Samples);
 if(!canRead&&!busy&&!w.saving&&!devPending)return null;
 const footer=<>{ownPending&&<Button disabled={busy} onClick={()=>void finish(true)}>{uiText('核对原操作结果')}</Button>}<Button disabled={busy} onClick={requestClose}>{uiText('返回')}</Button><Button variant="primary" loading={busy} disabled={locked||!canWrite||changed} onClick={()=>void finish()}>{uiText(mode==='add'?'保存引用':mode==='remove'?'确认撤回':mode==='dispatch'?'登记借送':'登记归还')}</Button></>;
 const feedback=<>{(failure||changed)&&<Banner tone="bad" title={uiText('本次操作尚未完成')} preserveText>{uiText(failure||(changed?'参考实物或工厂任务已变化，请重新打开核对':''))}</Banner>}{ownPending&&<Banner tone="warn" title={uiText('原操作结果尚待核对')}/>}</>;
 const maskRefLoc=(loc?:string)=>{if(!loc)return uiText('未记录位置');const m=maskSupplierLocation(loc,state,canReadSuppliers);return m||uiText('未记录位置');};
 const parcelBody=<>{feedback}<fieldset className="mist-form-lock" disabled={locked||!canWrite} style={{border:0,padding:0,margin:0}}><FormGrid>{mode==='dispatch'&&<Field label={uiText('工厂任务')} required full><Select aria-label={uiText('工厂任务')} value={form.taskId} onChange={e=>update({taskId:e.target.value})} options={[{value:'',label:'请选择准确工厂任务'},...tasks.map(v=>({value:v.id,label:v.label+' · '+(canReadSuppliers?v.factory:uiText('已隐藏')),preserveLabel:true}))]}/></Field>}<Field label={uiText(mode==='dispatch'?'实际寄送日':'实际归还日')} required><TextInput type="date" max={day} aria-label={uiText(mode==='dispatch'?'实际寄送日':'实际归还日')} value={form.date} onChange={e=>update({date:e.target.value})}/></Field>{mode==='dispatch'&&<Field label={uiText('预计归还日')}><TextInput type="date" aria-label={uiText('预计归还日')} value={form.expected} onChange={e=>update({expected:e.target.value})}/></Field>}</FormGrid>
  {form.items.map((i,index)=>{const loan=source.fulfillment.sampleMovements.find(m=>m.id===i.id),r=sourceRefs.find(r=>r.id===(mode==='dispatch'?i.id:loan?.referenceTransfer?.referenceId)),s=r&&source.fulfillment.samples.find(s=>s.id===r.sampleId),n=index+1,loanUnit=r?.snapshots.find(x=>x.id===loan?.referenceTransfer?.snapshotId)?.facts.unit||s?.unit||'';return<div className="mist-section" key={i.key}><FormGrid>{mode==='dispatch'?<Field label={uiText('参考实物 '+n)} required full><Select aria-label={uiText('参考实物 '+n)} value={i.id} onChange={e=>item(i.key,{id:e.target.value,location:'__choose__',quantity:''})} options={[{value:'',label:'请选择参考实物'},...(basis?.access.referencesByDev[dev.id]||[]).filter(e=>e.canDispatch).flatMap(e=>{const r=sourceRefs.find(r=>r.id===e.referenceId),s=r&&source.fulfillment.samples.find(s=>s.id===r.sampleId);return s?[{value:e.referenceId,label:s.code+' · '+s.name+' · '+s.available+' '+uiUnit(s.unit),preserveLabel:true}]:[];})]}/></Field>:<Field label={uiText('原借出')} full><span><Mono preserve>{s?.code}</Mono> · {loan?.referenceTransfer?.occurredAt} · {loan?developmentReferenceLoanRemaining(source,loan):0} {uiUnit(loanUnit)}</span></Field>}
   {mode==='dispatch'?<Field label={uiText('本次出库位置 '+n)} required><Select aria-label={uiText('本次出库位置 '+n)} value={i.location===''?'__unrecorded__':i.location} onChange={e=>item(i.key,{location:e.target.value==='__unrecorded__'?'':e.target.value})} options={[{value:'__choose__',label:'请选择本次位置'},...(s?fulfillmentPositions(s).map(p=>({value:p.location||'__unrecorded__',label:maskRefLoc(p.location)+' · '+uiText('可用')+' '+p.available+' '+uiUnit(s.unit),preserveLabel:true})):[])]}/></Field>:<Field label={uiText('归还位置 '+n)}><TextInput aria-label={uiText('归还位置 '+n)} value={i.location} onChange={e=>item(i.key,{location:e.target.value})}/></Field>}
   <Field label={uiText('本次数量 '+n)} required><TextInput type="number" min="0" step="any" aria-label={uiText('本次数量 '+n)} value={i.quantity} onChange={e=>item(i.key,{quantity:e.target.value})}/></Field></FormGrid>{mode==='dispatch'&&form.items.length>1&&<TextLink onClick={()=>update({items:form.items.filter(x=>x.key!==i.key)})}>{uiText('移除')}</TextLink>}</div>;})}
  {mode==='dispatch'&&<Button onClick={()=>update({items:[...form.items,{key:++count.current,id:'',quantity:'',location:'__choose__'}]})}>{uiText('添加实物')}</Button>}<DevelopmentDeliveryFields value={form.delivery} onChange={delivery=>update({delivery})}/>
  {mode==='dispatch'&&<FormGrid><Field label={uiText('我方邮费')} required><TextInput aria-label={uiText('我方邮费')} type="number" min="0" step="0.01" value={form.amount} onChange={e=>update({amount:e.target.value})}/></Field><Field label={uiText('币种')} required><Select aria-label={uiText('币种')} value={form.currency} onChange={e=>update({currency:e.target.value})} options={CURRENCIES}/></Field>{form.amount.trim()&&Number(form.amount)===0&&<Field label={uiText('零支出原因')} required full><TextArea aria-label={uiText('零支出原因')} value={form.zeroReason} onChange={e=>update({zeroReason:e.target.value})}/></Field>}</FormGrid>}
  <Field label={uiText(mode==='dispatch'?'寄送说明':'归还说明')} full><TextArea aria-label={uiText(mode==='dispatch'?'寄送说明':'归还说明')} value={form.note} onChange={e=>update({note:e.target.value})}/></Field></fieldset></>;
 return <Card id="mist-dev-references"><CardHeader title={uiText('参考实物')} tools={<Button size="sm" disabled={!canWrite||locked||!!dev.closure||!access} onClick={()=>open('add')}>{uiText('引用已有实物')}</Button>}/>
  {!access||!access.readableDevIds.includes(dev.id)?<Banner tone="warn" title={uiText(w.loading?'正在读取参考资料':'参考资料尚不可读')} actions={<Button disabled={w.loading} onClick={()=>void w.refresh()}>{uiText('重新读取')}</Button>}/>:<><DataTable loading={w.loading} columns={columns} rows={entries} rowKey={e=>e.referenceId} selectedKey={chosen?.referenceId} onRowClick={e=>setSelected(e.referenceId)} ariaLabel={uiText('参考实物列表')} empty={<EmptyState compact title={uiText('暂无参考实物')}/>}/>
  {chosen&&<div className="mist-section"><div className="mist-row">{sample&&canOpenSamples&&<TextLink onClick={()=>go('samples',sample.id)}>{uiText('查看原实物')}</TextLink>}{!chosen.withdrawn&&sample&&canWrite&&<Button size="sm" disabled={locked||!!dev.closure} onClick={()=>open('add',chosen)}>{uiText('重新核对引用')}</Button>}<span className="mist-spacer"/>{canWrite&&<>{canDispatch&&<Button size="sm" disabled={locked||!chosen.canDispatch||!!dev.closure||!sample?.available} onClick={()=>open('dispatch',chosen)}>{uiText('借送工厂')}</Button>}<Button size="sm" disabled={locked||!chosen.canRemove} onClick={()=>open('remove',chosen)}>{uiText('撤回引用')}</Button></>}</div>{sample&&<><KeyValue items={[{label:'当前可用',value:sample.available+' '+uiUnit(sample.unit)},{label:'位置',value:fulfillmentPositions(sample).map(p=>maskRefLoc(p.location)+' · '+p.available+' '+uiUnit(sample.unit)).join('；')||uiText('无在库余额')},{label:'参考用途',value:ref?.purpose||''}]}/><RecordFiles key={ref?.id} ids={ref?.snapshots.at(-1)?.facts.fileIds||[]}/></>}</div>}
  {groups.map(g=>{const open=g.movements.some(m=>developmentReferenceLoanRemaining(state,m)>0&&entries.some(e=>e.referenceId===m.referenceTransfer!.referenceId&&e.canReturn));return<div key={g.id} className="mist-section"><KeyValue items={[{label:'借送工厂',value:canReadSuppliers?g.movements[0].referenceTransfer!.supplierName:uiText('已隐藏')},{label:'实际寄送日',value:g.movements[0].referenceTransfer!.occurredAt},{label:'交接',value:g.movements[0].referenceTransfer!.delivery.kind==='courier'?g.movements[0].trackingNo||uiText('未记录'):g.movements[0].referenceTransfer!.delivery.evidence},{label:'未归还',value:g.movements.map(m=>{const r=refs.find(r=>r.id===m.referenceTransfer!.referenceId),s=state.fulfillment.samples.find(s=>s.id===m.sampleId),unit=r?.snapshots.find(x=>x.id===m.referenceTransfer!.snapshotId)?.facts.unit||s?.unit||'';return(s?.code||uiText('实物'))+' '+developmentReferenceLoanRemaining(state,m)+' '+uiUnit(unit);}).join('；')}]}/>{open&&canWrite&&<Button size="sm" disabled={locked} onClick={()=>openReturn(g.id)}>{uiText('归还参考实物')}</Button>}</div>;})}</>}
  <Dialog open={mode==='add'||mode==='remove'} title={uiText(mode?titles[mode]:'参考实物')} width={720} onClose={requestClose} footer={footer}>{feedback}<fieldset className="mist-form-lock" disabled={locked||!canWrite} style={{border:0,padding:0,margin:0}}>{mode==='add'?<FormGrid><Field label={uiText('已有实物')} required full><Select aria-label={uiText('已有实物')} value={form.sampleId} onChange={e=>update({sampleId:e.target.value,fileIds:[]})} options={[{value:'',label:'请选择已有实物'},...available.map(s=>({value:s.id,label:s.code+' · '+s.name+' · '+s.available+' '+uiUnit(s.unit),preserveLabel:true}))]}/></Field>{!available.length&&<EmptyState compact title={uiText('暂无可引用实物')}/>}<Field label={uiText('参考用途')} required full><TextArea aria-label={uiText('参考用途')} maxLength={1000} value={form.purpose} onChange={e=>update({purpose:e.target.value})}/></Field><Field label={uiText('选用原件')} full>{source.fulfillment.samples.find(s=>s.id===form.sampleId)?.fileIds.filter(id=>source.files.some(f=>f.id===id)).map(id=><Checkbox key={id} label={source.files.find(f=>f.id===id)!.name} preserveLabel checked={form.fileIds.includes(id)} onChange={checked=>update({fileIds:checked?[...form.fileIds,id]:form.fileIds.filter(x=>x!==id)})}/>)}</Field></FormGrid>:<Field label={uiText('撤回理由')} required full><TextArea aria-label={uiText('撤回理由')} maxLength={1000} value={form.reason} onChange={e=>update({reason:e.target.value})}/></Field>}</fieldset></Dialog>
  <Drawer open={mode==='dispatch'||mode==='return'} title={uiText(mode?titles[mode]:'参考实物')} size="lg" onClose={requestClose} footer={footer}>{parcelBody}</Drawer>
  {unsaved.dialog}
 </Card>;
 function openReturn(id:string){open('return',undefined,id);}
}
