import React from 'react';
import {uiText,uiUnit} from '../../../../services/interfaceLanguage';
import {Banner,Button,Card,CardHeader,Checkbox,DataTable,Dialog,EmptyState,Field,FormGrid,KeyValue,Mono,ObjectCell,Pagination,Pill,Select,TextArea,TextInput,TextLink,type Column} from '../../../../components/mist';
import type {MistDev,MistState} from '../../../../server/src/shared/mistWorkspace';
import {developmentDomain,sampleUnitAllowsDecimal,sampleUnitsFor} from '../../../../server/src/shared/mistDevelopmentDomain';
import {developmentIncomingSamples,developmentIncomingDispatches,developmentIncomingReadKeys,type DevelopmentIncomingCommand,type DevelopmentIncomingAccess} from '../../../../server/src/shared/mistDevelopmentIncoming';
import {fulfillmentPositions,sampleLoanRemaining,type FulfillmentSample,type IncomingDelivery} from '../../../../server/src/shared/mistFulfillment';
import {relationHoldReason,supplierRelationArchivedReason} from '../../../../server/src/shared/mistRelationHold';
import {isCalendarDay} from '../../../../server/src/shared/mistBusinessClock';
import {productionSupplierUnavailableReason} from '../../../../server/src/shared/mistSupplierStatus';
import {stableJson} from '../../../../server/src/shared/stableJson';
import {collectHiddenTextTokens,maskSupplierLocation,replaceHiddenCounterpartyNames} from '../runtime/riskPrivacy';
import {hiddenSideContactData} from './ConfirmationEmailPicker';
import {useMistWorkspace} from '../runtime/workspace';
import {useOptionalMistSession} from '../runtime/auth';
import {useNav} from '../nav';
import {CURRENCIES} from '../runtime/tradeOptions';
import {RecordFiles,today,useRecordAttachment} from './modules/fulfillmentKit';
import {useRouteScope} from './modules/useRouteDraft';
import {isRevisionConflictError, validRevision} from './modules/useRevisionLock';
import {useUnsavedGuard} from './modules/useUnsavedGuard';
import {useTablePagination} from './modules/pageKit';
import {View} from '../../../../types';

type Mode='receive'|'dispatch'|'return';
type Item={key:number;id:string;quantity:string;location:string};
type Parcel={taskId:string;dispatchId:string;date:string;returnExpected:boolean;expectedReturn:string;delivery:IncomingDelivery;amount:string;currency:string;zeroReason:string;note:string;items:Item[]};
const emptyDelivery=():IncomingDelivery=>({kind:'courier',recipient:'',address:'',carrier:'',trackingNo:'',evidence:''});
const emptyParcel=():Parcel=>({taskId:'',dispatchId:'',date:today(),returnExpected:true,expectedReturn:'',delivery:emptyDelivery(),amount:'',currency:'CNY',zeroReason:'',note:'',items:[]});
type ReceiptForm={name:string;form:string;quantity:string;unit:string;size:string;color:string;location:string;contact:string;date:string;note:string};
const incomingDraftSnapshot=(mode:Mode|null,receipt:ReceiptForm,parcel:Parcel)=>mode==='receive'?stableJson({mode,receipt}):mode?stableJson({mode,parcel:{...parcel,items:parcel.items.map(({id,quantity,location})=>({id,quantity,location}))}}):'';
/** Keep only source collections needed by an open dialog, never a second inventory. */
function checkedState(state:MistState,dev:MistDev):MistState{
 const samples=developmentIncomingSamples(state,dev.id),ids=new Set(samples.map(s=>s.id)),versions=state.versions.filter(v=>v.devId===dev.id),factories=new Set(versions.map(v=>v.factoryId));
 return{...state,devs:[structuredClone(dev)],versions:structuredClone(versions),market:{...state.market,suppliers:structuredClone(state.market.suppliers.filter(s=>factories.has(s.id))),relations:structuredClone(state.market.relations)},fulfillment:{...state.fulfillment,samples:structuredClone(samples),sampleMovements:structuredClone(state.fulfillment.sampleMovements.filter(m=>ids.has(m.sampleId)))}};
}
function sourceValue(state:MistState,path:string[]){let value:any=state;for(const part of path){if(part.startsWith('k:'))value=value?.[part.slice(2)];else value=Array.isArray(value)?value.find(row=>row?.id===part.slice(2)):undefined;}return value;}
export function incomingSourceChanged(before:MistState,current:MistState,command:DevelopmentIncomingCommand){return developmentIncomingReadKeys(before,command).some(path=>stableJson(sourceValue(before,path))!==stableJson(sourceValue(current,path)));}
export function DevelopmentDeliveryFields({value,onChange}:{value:IncomingDelivery;onChange:(next:IncomingDelivery)=>void}){
 const set=(key:keyof IncomingDelivery,next:string)=>onChange({...value,[key]:next});
 return <FormGrid><Field label={uiText('交接方式')} required><Select aria-label={uiText('交接方式')} value={value.kind} options={[{value:'courier',label:'快递'},{value:'handover',label:'当面交接'}]} onChange={e=>onChange({...emptyDelivery(),kind:e.target.value as IncomingDelivery['kind'],recipient:value.recipient,address:value.address})}/></Field><Field label={uiText('收件人')} required><TextInput aria-label={uiText('收件人')} value={value.recipient} onChange={e=>set('recipient',e.target.value)}/></Field><Field label={uiText('收件地址')} required full><TextInput aria-label={uiText('收件地址')} value={value.address} onChange={e=>set('address',e.target.value)}/></Field>{value.kind==='courier'?<><Field label={uiText('快递公司')} required><TextInput aria-label={uiText('快递公司')} value={value.carrier} onChange={e=>set('carrier',e.target.value)}/></Field><Field label={uiText('运单号')} required><TextInput aria-label={uiText('运单号')} value={value.trackingNo} onChange={e=>set('trackingNo',e.target.value)}/></Field></>:<Field label={uiText('交接依据')} required full><TextArea aria-label={uiText('交接依据')} value={value.evidence} onChange={e=>set('evidence',e.target.value)}/></Field>}</FormGrid>;
}

type IncomingProps={state:MistState;dev:MistDev;access?:DevelopmentIncomingAccess;disabled?:boolean;onEditingChange?:(editing:boolean)=>void};
export function DevIncomingSamplesCard(props:IncomingProps){
 const workspace=useMistWorkspace(),session=useOptionalMistSession();
 const ownPending=Boolean(workspace.pending?.kind==='command'&&workspace.pending.command?.type.startsWith('development.incoming.')&&(workspace.pending.command.payload as {devId?:string}).devId===props.dev.id);
 const mountedRef=React.useRef(false);
 const readable=Boolean(props.access?.readableDevIds.includes(props.dev.id)&&session?.hasPermission('products:read')===true);
 const keepMounted=Boolean(readable||(mountedRef.current&&(workspace.saving||ownPending)));
 mountedRef.current=keepMounted;
 // An absent capability is unread scope, not an empty incoming ledger.
 if(!keepMounted)return null;
 return <ReadableIncomingSamplesCard {...props}/>;
}
function ReadableIncomingSamplesCard({state,dev,access,disabled=false,onEditingChange}:IncomingProps){
 const workspace=useMistWorkspace(),session=useOptionalMistSession(),{go,route}=useNav(),routeScope=useRouteScope(),attach=useRecordAttachment();
 const workspaceRef=React.useRef(workspace);workspaceRef.current=workspace;
 const readLiveRevision=()=>{const g=validRevision(workspaceRef.current.getLiveRevision?.()),p=validRevision(workspaceRef.current.workspace?.revision);return g!==undefined&&p!==undefined?Math.max(g,p):(g??p);};
 const canRead=!!access?.readableDevIds.includes(dev.id)&&session?.hasPermission('products:read')===true,canWrite=canRead&&!!access?.writableDevIds.includes(dev.id)&&session?.hasPermission('products:write')===true,canReadCustomers=!session||typeof session.hasPermission!=='function'||session.hasPermission('relations:read')===true,canReadSuppliers=!session||typeof session.hasPermission!=='function'||session.hasPermission('suppliers:read')===true,canDispatch=canWrite&&canReadSuppliers;
 const key=workspace.workspace?.id+':'+session?.user?.id+':'+session?.sessionKey+':'+dev.id,keyRef=React.useRef(key);keyRef.current=key;
 const [mode,setMode]=React.useState<Mode|null>(null),[basis,setBasis]=React.useState<{state:MistState;revision:number;key:string}|null>(null),[busy,setBusy]=React.useState(false),[failure,setFailure]=React.useState(''),[selected,setSelected]=React.useState('');
 const [receipt,setReceipt]=React.useState<ReceiptForm>({name:'',form:'',quantity:'',unit:'',size:'',color:'',location:'',contact:'',date:today(),note:''}),[parcel,setParcel]=React.useState<Parcel>(emptyParcel),itemKey=React.useRef(0);
 const scopeEpochRef=React.useRef(0),prevKeyRef=React.useRef(key),inFlightEpochRef=React.useRef<number|null>(null);
 const [initialSnapshot,setInitialSnapshot]=React.useState<string|null>(null);
 const hasPending=Boolean(workspace.pending||workspace.pendingCreate);
 const ownPending=workspace.pending?.kind==='command'&&workspace.pending.command?.type.startsWith('development.incoming.')&&(workspace.pending.command.payload as {devId?:string}).devId===dev.id;
 const dirty=Boolean(canWrite&&!hasPending&&mode&&initialSnapshot!==null&&incomingDraftSnapshot(mode,receipt,parcel)!==initialSnapshot);
 const unsaved=useUnsavedGuard({dirty});
 const dirtyRef=React.useRef(dirty);
 const unsavedReleaseRef=React.useRef(unsaved.release),unsavedRestoreRef=React.useRef(unsaved.restore);
 React.useLayoutEffect(()=>{if(prevKeyRef.current!==key){prevKeyRef.current=key;scopeEpochRef.current+=1;}},[key]);
 React.useLayoutEffect(()=>{dirtyRef.current=dirty;unsavedReleaseRef.current=unsaved.release;unsavedRestoreRef.current=unsaved.restore;},[dirty,unsaved.release,unsaved.restore]);
 const records=developmentIncomingSamples(state,dev.id),chosen=records.find(s=>s.id===selected)||records[0],groups=developmentIncomingDispatches(state,dev.id),domain=developmentDomain(dev.values),locked=disabled||busy||workspace.saving||hasPending||workspace.loading||!!workspace.error;
 const hiddenPartyNames=React.useMemo(()=>collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers},hiddenSideContactData(state,canReadCustomers,canReadSuppliers).hiddenTerms),[state,canReadCustomers,canReadSuppliers]);
 const maskIncomingText=(raw:string|undefined)=>(raw&&hiddenPartyNames.length?replaceHiddenCounterpartyNames(raw,hiddenPartyNames,uiText('已隐藏')):(raw||''));
 const maskIncomingLoc=(loc:string|undefined)=>{const base=maskSupplierLocation(loc,state,canReadSuppliers);return base===uiText('已隐藏')?base:maskIncomingText(base);};
 const incomingPagination=useTablePagination(records.length,key,5);
 React.useEffect(()=>{if(dirtyRef.current)unsavedReleaseRef.current();setMode(null);setInitialSnapshot(null);setBasis(null);setSelected('');setFailure('');setBusy(false);},[key]);
 React.useEffect(()=>{onEditingChange?.(!!mode);return()=>onEditingChange?.(false);},[mode,onEditingChange]);
 React.useEffect(()=>{if((!canRead||(!canDispatch&&mode==='dispatch'))&&!busy&&!workspace.saving&&!ownPending&&inFlightEpochRef.current!==scopeEpochRef.current){if(dirtyRef.current)unsavedReleaseRef.current();setMode(null);setInitialSnapshot(null);}},[canRead,canDispatch,mode,busy,workspace.saving,ownPending]);
 React.useEffect(()=>{if(route.section?.startsWith('incoming:')){const id=route.section.slice(9);if(records.some(s=>s.id===id))setSelected(id);}else if(route.section?.startsWith('incoming-receipt:')){const id=records.find(s=>s.source.kind==='developmentIncoming'&&s.source.receiptId===route.section!.slice(17))?.id;if(id)setSelected(id);}},[route.section,records.map(s=>s.id).join('|')]);
 React.useEffect(()=>{const id=route.section?.startsWith('incoming-dispatch:')?'mist-incoming-dispatch-'+route.section.slice(18):route.section?.startsWith('incoming:')?'mist-incoming-'+route.section.slice(9):route.section?.startsWith('incoming-receipt:')?'mist-dev-incoming':'';if(!id)return;const timer=window.setTimeout(()=>document.getElementById(id)?.scrollIntoView?.({block:'start',behavior:'smooth'}),0);return()=>window.clearTimeout(timer);},[route.section,chosen?.id,groups.length]);
 const open=(action:Mode,sample?:FulfillmentSample,dispatchId?:string)=>{
  const liveRev=readLiveRevision();
  if(!canWrite||(action==='dispatch'&&!canDispatch)||locked||liveRev===undefined)return;if(action!=='return'&&dev.closure)return;
  const snapshot=checkedState(state,dev);setBasis({state:snapshot,revision:liveRev,key});setFailure('');
  if(action==='receive'){const safeDevName=maskIncomingText(dev.name);const nextReceipt:ReceiptForm={name:safeDevName===dev.name?dev.name:'',form:domain==='garment'?'原样':'',quantity:'',unit:domain==='garment'?'件':'',size:'',color:'',location:'',contact:'',date:today(),note:''};setReceipt(nextReceipt);setInitialSnapshot(incomingDraftSnapshot(action,nextReceipt,parcel));}
  else{const form=emptyParcel();if(action==='dispatch'&&sample)form.items=[{key:++itemKey.current,id:sample.id,quantity:sample.unit==='件'?'1':'',location:fulfillmentPositions(sample).length===1?fulfillmentPositions(sample)[0].location:'__choose__'}];if(action==='return'){form.dispatchId=dispatchId||'';const group=groups.find(g=>g.id===dispatchId);form.items=(group?.movements||[]).filter(m=>m.kind==='lend'&&sampleLoanRemaining(state,m.id)>0).map(m=>({key:++itemKey.current,id:m.id,quantity:'',location:''}));}setParcel(form);setInitialSnapshot(incomingDraftSnapshot(action,receipt,form));}
  unsavedRestoreRef.current();
  setMode(action);
 };
 const closeDialog=()=>{if(dirtyRef.current)unsavedReleaseRef.current();setMode(null);setInitialSnapshot(null);setFailure('');};
 const requestClose=()=>{if(busy||inFlightEpochRef.current===scopeEpochRef.current)return;unsaved.guard(closeDialog);};
 const source=basis?.state||state,sourceRecords=developmentIncomingSamples(source,dev.id),day=today();
 const tasks=source.versions.filter(v=>{if(!(v.devId===dev.id&&v.task&&!v.minor&&!v.archivedAt&&!v.taskEnd&&(!v.qcDecision||v.qcDecision.kind==='rework')))return false;const supplier=source.market.suppliers.find(s=>s.id===v.factoryId);return Boolean(supplier&&!productionSupplierUnavailableReason(supplier,day)&&!relationHoldReason(source,{supplierId:supplier.id})&&!supplierRelationArchivedReason(source,supplier.id));});
 const command:DevelopmentIncomingCommand|null=mode==='receive'?{type:'development.incoming.receive',payload:{devId:dev.id,receivedAt:receipt.date,name:receipt.name,form:receipt.form,quantity:Number(receipt.quantity),unit:receipt.unit,size:receipt.size,color:receipt.color,location:receipt.location,contact:receipt.contact,fileIds:[],note:receipt.note}}:mode==='dispatch'?{type:'development.incoming.dispatch',payload:{devId:dev.id,taskVersionId:parcel.taskId,items:parcel.items.map(item=>({sampleId:item.id,quantity:Number(item.quantity),sourceLocation:item.location})),sentAt:parcel.date,returnExpected:parcel.returnExpected,...(parcel.expectedReturn?{expectedReturn:parcel.expectedReturn}:{}),delivery:parcel.delivery,postage:{amount:Number(parcel.amount),currency:parcel.currency,zeroReason:parcel.zeroReason},note:parcel.note}}:mode==='return'?{type:'development.incoming.return',payload:{devId:dev.id,dispatchId:parcel.dispatchId,items:parcel.items.filter(item=>item.quantity.trim()).map(item=>({loanId:item.id,quantity:Number(item.quantity),location:item.location})),receivedAt:parcel.date,delivery:parcel.delivery,note:parcel.note}}:null;
 const changed=!!(command&&basis&&incomingSourceChanged(basis.state,state,command));
 const submit=async()=>{
  if(!command||!basis||locked||inFlightEpochRef.current===scopeEpochRef.current||!canWrite||(mode==='dispatch'&&!canDispatch))return;setFailure('');
  const invalid=mode==='receive'?!receipt.quantity.trim()?'请填写实际数量':!receipt.form.trim()?'请填写来样形态':!receipt.unit.trim()?'请选择实际单位':'':mode==='dispatch'?!parcel.amount.trim()?'请填写我方邮费':!parcel.items.length||parcel.items.some(i=>!i.id||!i.quantity.trim())?'请选择实物并填写本次数量':'':!parcel.items.some(i=>i.quantity.trim())?'请填写本次退回数量':'';
  if(invalid){setFailure(invalid);return;}
  const nowDay=today();
  if(mode==='receive'){
   if(!isCalendarDay(receipt.date)){setFailure('实际收样日格式无效');return;}
   if(receipt.date>nowDay){setFailure('实际收样日不能晚于今天');return;}
   const rawQty=receipt.quantity.trim();
   if(!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty)||!(Number(rawQty)>0)){setFailure('实际数量须为正数且最多四位小数');return;}
   if(receipt.unit&&!sampleUnitAllowsDecimal(receipt.unit)&&!Number.isInteger(Number(rawQty))){setFailure('按件计量的来样数量须为正整数');return;}
  }else if(mode==='dispatch'){
   if(!isCalendarDay(parcel.date)){setFailure('实际寄送日格式无效');return;}
   if(parcel.date>nowDay){setFailure('实际寄送日不能晚于今天');return;}
   if(parcel.returnExpected&&parcel.expectedReturn.trim()){
    if(!isCalendarDay(parcel.expectedReturn.trim())){setFailure('预计归还日格式无效');return;}
    if(parcel.expectedReturn.trim()<parcel.date){setFailure('预计归还日不能早于实际寄送日');return;}
   }
   if(!tasks.some(t=>t.id===parcel.taskId)){setFailure('所选工厂任务关联供应商已暂停、停用、归档或冻结，请重新选择');return;}
   const rawAmount=parcel.amount.trim();
   if(!/^\d{1,12}(\.\d{1,2})?$/.test(rawAmount)){setFailure('我方邮费须为非负有效数字（最多两位小数）');return;}
   const sampleQtyTicks=new Map<string,number>();
   const posQtyTicks=new Map<string,number>();
   for(const itemRow of parcel.items){
    const rawQty=itemRow.quantity.trim();
    if(!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty)||!(Number(rawQty)>0)){setFailure('本次寄送数量须为正数且最多四位小数');return;}
    const parsedQty=Number(rawQty);
    const sampleRec=sourceRecords.find(s=>s.id===itemRow.id);
    if(sampleRec?.incoming?.receivedAt&&isCalendarDay(sampleRec.incoming.receivedAt)&&parcel.date<sampleRec.incoming.receivedAt){setFailure('实际寄送日不能早于来样收样日');return;}
    if(sampleRec&&!sampleUnitAllowsDecimal(sampleRec.unit)&&!Number.isInteger(parsedQty)){setFailure('按件计量的来样数量须为正整数');return;}
    const ticks=Math.round(parsedQty*10000);
    const nextSampleTicks=(sampleQtyTicks.get(itemRow.id)??0)+ticks;
    sampleQtyTicks.set(itemRow.id,nextSampleTicks);
    if(sampleRec&&nextSampleTicks>Math.round(sampleRec.available*10000)){setFailure('本次寄送数量不能超过来样当前可用数量');return;}
    if(sampleRec&&itemRow.location!=='__choose__'){
     const pos=fulfillmentPositions(sampleRec).find(p=>p.location===itemRow.location);
     const posKey=`${itemRow.id}\0${itemRow.location}`;
     const nextPosTicks=(posQtyTicks.get(posKey)??0)+ticks;
     posQtyTicks.set(posKey,nextPosTicks);
     if(pos&&nextPosTicks>Math.round(pos.available*10000)){setFailure('本次寄送数量不能超过所选位置当前可用数量');return;}
    }
   }
  }else if(mode==='return'){
   if(!isCalendarDay(parcel.date)){setFailure('实际退回日格式无效');return;}
   if(parcel.date>nowDay){setFailure('实际退回日不能晚于今天');return;}
   for(const itemRow of parcel.items){
    const rawQty=itemRow.quantity.trim();
    if(!rawQty)continue;
    if(!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty)||!(Number(rawQty)>0)){setFailure('本次退回数量须为正数且最多四位小数');return;}
    const parsedQty=Number(rawQty);
    const loan=source.fulfillment.sampleMovements.find(m=>m.id===itemRow.id);
    const occurredAt=loan?.incomingTransfer?.occurredAt;
    if(occurredAt&&isCalendarDay(occurredAt)&&parcel.date<occurredAt){setFailure('实际退回日不能早于实际寄送日');return;}
    const sampleRec=sourceRecords.find(s=>s.id===loan?.sampleId);
    if(sampleRec&&!sampleUnitAllowsDecimal(sampleRec.unit)&&!Number.isInteger(parsedQty)){setFailure('按件计量的来样数量须为正整数');return;}
    if(loan&&Math.round(parsedQty*10000)>Math.round(sampleLoanRemaining(source,loan.id)*10000)){setFailure('本次退回数量不能超过当前未还数量');return;}
   }
  }
  const deliveryMissing=mode!=='receive'&&(!parcel.delivery.recipient.trim()||!parcel.delivery.address.trim()||(parcel.delivery.kind==='courier'?(!parcel.delivery.carrier.trim()||!parcel.delivery.trackingNo.trim()):!parcel.delivery.evidence.trim()));if(mode==='receive'&&(!receipt.name.trim()||!receipt.date)||mode==='dispatch'&&(!parcel.taskId||parcel.items.some(item=>item.location==='__choose__')||!parcel.date)||mode==='return'&&!parcel.date||deliveryMissing){setFailure('请补齐本次来样与交接的必填资料');return;}if(mode==='dispatch'&&Number(parcel.amount)===0&&!parcel.zeroReason.trim()){setFailure('请填写零支出原因');return;}if(changed){setFailure('来样或工厂任务已变化，请重新打开核对');return;}
  const bound=key,boundEpoch=scopeEpochRef.current,boundScope=routeScope;inFlightEpochRef.current=boundEpoch;setBusy(true);
  try{const result=await workspace.run(command,{expectedRevision:basis.revision});if(keyRef.current===bound&&scopeEpochRef.current===boundEpoch&&boundScope.isCurrent()){if(Array.isArray(result.result.sampleIds))setSelected(String(result.result.sampleIds[0]||''));if(dirtyRef.current)unsavedReleaseRef.current();setMode(null);setInitialSnapshot(null);}}
  catch(e){if(keyRef.current===bound&&scopeEpochRef.current===boundEpoch&&boundScope.isCurrent()){if(isRevisionConflictError(e)){const refreshed=readLiveRevision();if(refreshed!==undefined)setBasis(cur=>cur?{...cur,revision:refreshed}:cur);}const message=e instanceof Error?e.message:String(e);setFailure(message);workspace.dismissError?.(message);}}
  finally{if(inFlightEpochRef.current===boundEpoch)inFlightEpochRef.current=null;if(keyRef.current===bound&&scopeEpochRef.current===boundEpoch&&boundScope.isCurrent())setBusy(false);}
 };
 const recover=async()=>{if(!ownPending||busy||inFlightEpochRef.current===scopeEpochRef.current)return;const bound=key,boundEpoch=scopeEpochRef.current,boundScope=routeScope;inFlightEpochRef.current=boundEpoch;setBusy(true);try{const result=await workspace.recover();if(result&&keyRef.current===bound&&scopeEpochRef.current===boundEpoch&&boundScope.isCurrent()){if(Array.isArray(result.result.sampleIds))setSelected(String(result.result.sampleIds[0]||''));if(dirtyRef.current)unsavedReleaseRef.current();setFailure('');setMode(null);setInitialSnapshot(null);}}catch(e){if(keyRef.current===bound&&scopeEpochRef.current===boundEpoch&&boundScope.isCurrent())setFailure(e instanceof Error?e.message:String(e));}finally{if(inFlightEpochRef.current===boundEpoch)inFlightEpochRef.current=null;if(keyRef.current===bound&&scopeEpochRef.current===boundEpoch&&boundScope.isCurrent())setBusy(false);}};
 const chooseTask=(id:string)=>{const task=tasks.find(v=>v.id===id),supplier=source.market.suppliers.find(s=>s.id===task?.factoryId),contact=supplier?.contacts?.find(c=>c.primary)||supplier?.contacts?.[0];setParcel(p=>({...p,taskId:id,delivery:{...emptyDelivery(),kind:p.delivery.kind,recipient:contact?.name||'',address:supplier?.address||''},amount:'',zeroReason:''}));};
 const updateItem=(key:number,patch:Partial<Item>)=>setParcel(p=>({...p,items:p.items.map(item=>item.key===key?{...item,...patch}:item)}));
 const columns:Column<FulfillmentSample>[]=[{key:'sample',header:'来样',render:s=><ObjectCell name={maskIncomingText(s.name)} meta={<><Mono>{s.code}</Mono> · {s.form}</>}/>},{key:'balance',header:'可用 / 收样',render:s=><span className="mist-num">{s.available} / {s.quantity} {uiUnit(s.unit)}</span>}];
 const canOpenSamples=!session?.canAccessView||session.canAccessView(View.Samples);
 if(!canRead&&!busy&&!workspace.saving&&!ownPending)return null;
 return <Card id="mist-dev-incoming"><CardHeader title={uiText('开发来样')} tools={canWrite?<Button size="sm" disabled={locked||!!dev.closure} title={uiText(dev.closure?'开发案已结束，请先恢复':undefined)} onClick={()=>open('receive')}>{uiText('登记来样')}</Button>:undefined}/>
  <DataTable ariaLabel={uiText('开发来样')} rows={records.slice(incomingPagination.start,incomingPagination.end)} columns={columns} rowKey={s=>s.id} selectedKey={chosen?.id} onRowClick={s=>setSelected(s.id)} loading={workspace.loading} empty={<EmptyState compact title={uiText(workspace.loading?'正在读取来样':'暂无来样')}/>} footer={incomingPagination.pages>1?<Pagination page={incomingPagination.page} pages={incomingPagination.pages} onChange={incomingPagination.setPage}/>:undefined}/>
  {chosen&&<div className="mist-section" id={'mist-incoming-'+chosen.id}><KeyValue items={[{label:'实际收样日',value:chosen.incoming?.receivedAt||uiText('未记录')},{label:'提供方',value:chosen.incoming?.providerName?((chosen.incoming.providerKind==='internal'||canReadCustomers)?chosen.incoming.providerName:uiText('已隐藏')):uiText('未记录')},{label:'联系人',value:chosen.incoming?.contact?((chosen.incoming.providerKind==='internal'||canReadCustomers)?chosen.incoming.contact:uiText('已隐藏')):uiText('未记录')},{label:'尺码 / 颜色',value:[chosen.size,chosen.color].filter(Boolean).join(' / ')||uiText('未记录')},{label:'位置',value:fulfillmentPositions(chosen).map(p=>`${maskIncomingLoc(p.location)||uiText('位置未记录')} ${p.available} ${uiUnit(chosen.unit)}`).join('；')||uiText('无可用')}]}/><div className="mist-row">{canOpenSamples&&<TextLink onClick={()=>go('samples',chosen.id)}>{uiText('打开仓库台账')}</TextLink>}{canDispatch&&<Button size="sm" disabled={locked||!!dev.closure||!chosen.available} onClick={()=>open('dispatch',chosen)}>{uiText('寄工厂')}</Button>}</div><RecordFiles key={chosen.id} ids={chosen.fileIds} onAttach={canWrite?ids=>attach(s=>s.fulfillment.samples.find(row=>row.id===chosen.id&&row.source.kind==='developmentIncoming'&&row.source.devId===dev.id),(sample,fileIds)=>({type:'fulfillment.samples.edit',payload:{id:sample.id,location:sample.location,note:sample.note,fileIds}}),ids):undefined}/></div>}
  {groups.map(group=><div className="mist-section" id={'mist-incoming-dispatch-'+group.id} key={group.id}><div className="mist-row"><strong>{source.versions.find(v=>v.id===group.transfer.taskVersionId)?.label||uiText('工厂任务')} · {canReadSuppliers?group.transfer.supplierName:uiText('已隐藏')}</strong><Pill>{uiText(group.transfer.returnExpected?(group.movements.some(m=>sampleLoanRemaining(state,m.id)>0)?'待退回':'已退回'):'不需退回')}</Pill></div>{group.movements.map(move=>{const sample=records.find(s=>s.id===move.sampleId);const unitLabel=sample?.unit?uiUnit(sample.unit):'';return <p key={move.id}><Mono>{sample?.code||uiText('样品不可见')}</Mono> · {move.quantity} {unitLabel}{move.kind==='lend'?` · ${uiText('未还')} ${sampleLoanRemaining(state,move.id)} ${unitLabel}`:''}</p>;})}<KeyValue items={[{label:'实际寄送日',value:group.transfer.occurredAt},{label:'收件',value:canReadSuppliers?(group.transfer.delivery.recipient+' · '+group.transfer.delivery.address):uiText('已隐藏')},{label:'快递 / 交接',value:group.transfer.delivery.kind==='courier'?group.transfer.delivery.carrier+' · '+group.transfer.delivery.trackingNo:maskIncomingText(group.transfer.delivery.evidence)},{label:'我方邮费',value:group.movements[0].incomingTransfer?.postage?`${group.movements[0].incomingTransfer!.postage!.amount} ${group.movements[0].incomingTransfer!.postage!.currency}${group.movements[0].incomingTransfer!.postage!.zeroReason?' · '+maskIncomingText(group.movements[0].incomingTransfer!.postage!.zeroReason):''}`:uiText('未记录')}]}/>{canWrite&&group.transfer.returnExpected&&group.movements.some(m=>sampleLoanRemaining(state,m.id)>0)&&<Button size="sm" disabled={locked} onClick={()=>open('return',undefined,group.id)}>{uiText('登记原样退回')}</Button>}</div>)}
  <Dialog open={!!mode} onClose={requestClose} title={uiText(mode==='receive'?'登记来样':mode==='dispatch'?'来样寄工厂':'原样退回')} width={760} footer={<>{workspace.error&&!workspace.pending&&<Button disabled={busy} onClick={()=>void workspace.refresh()}>{uiText('重新读取')}</Button>}{ownPending&&<Button disabled={busy||workspace.saving} onClick={()=>void recover()}>{uiText('核对原操作结果')}</Button>}<Button disabled={busy} onClick={requestClose}>{uiText('取消')}</Button><Button variant="primary" disabled={locked||!canWrite||changed} loading={busy} onClick={()=>void submit()}>{uiText(mode==='receive'?'登记入库':mode==='dispatch'?'登记寄厂':'登记退回')}</Button></>}>
   {(failure||workspace.error||changed||mode&&!canWrite)&&<Banner tone="bad" title={uiText(ownPending?'原操作结果尚待核对':'尚未保存')}>{uiText(failure||workspace.error||(!canWrite?'当前账号不能办理来样':'来样或工厂任务已变化，请重新打开核对'))}</Banner>}
   <fieldset disabled={locked||!canWrite} style={{border:0,padding:0,margin:0,minWidth:0}}>
   {mode==='receive'?<FormGrid><Field label={uiText('来样名称')} required><TextInput aria-label={uiText('来样名称')} value={receipt.name} onChange={e=>setReceipt(p=>({...p,name:e.target.value}))}/></Field><Field label={uiText('实际收样日')} required><TextInput aria-label={uiText('实际收样日')} type="date" max={day} value={receipt.date} onChange={e=>setReceipt(p=>({...p,date:e.target.value}))}/></Field><Field label={uiText('来样形态')} required><TextInput aria-label={uiText('来样形态')} value={receipt.form} onChange={e=>setReceipt(p=>({...p,form:e.target.value,unit:domain==='garment'?'件':''}))}/></Field><Field label={uiText('实际数量')} required><TextInput aria-label={uiText('实际数量')} type="number" min="0.0001" step={domain==='garment'?1:'0.0001'} value={receipt.quantity} onChange={e=>setReceipt(p=>({...p,quantity:e.target.value}))}/></Field><Field label={uiText('实际单位')} required><Select aria-label={uiText('实际单位')} value={receipt.unit} options={[{value:'',label:'请选择单位'},...sampleUnitsFor(domain,receipt.form).map(unit=>({value:unit,label:uiUnit(unit)}))]} disabled={domain==='garment'} onChange={e=>setReceipt(p=>({...p,unit:e.target.value}))}/></Field><Field label={uiText('尺码')}><TextInput aria-label={uiText('尺码')} value={receipt.size} onChange={e=>setReceipt(p=>({...p,size:e.target.value}))}/></Field><Field label={uiText('颜色')}><TextInput aria-label={uiText('颜色')} value={receipt.color} onChange={e=>setReceipt(p=>({...p,color:e.target.value}))}/></Field><Field label={uiText('存放位置')}><TextInput aria-label={uiText('存放位置')} value={receipt.location} onChange={e=>setReceipt(p=>({...p,location:e.target.value}))}/></Field><Field label={uiText('提供方联系人')}><TextInput aria-label={uiText('提供方联系人')} value={receipt.contact} onChange={e=>setReceipt(p=>({...p,contact:e.target.value}))}/></Field><Field label={uiText('备注')} full><TextArea aria-label={uiText('备注')} value={receipt.note} onChange={e=>setReceipt(p=>({...p,note:e.target.value}))}/></Field></FormGrid>:<>
    <FormGrid>{mode==='dispatch'&&<Field label={uiText('工厂任务')} required full><Select aria-label={uiText('工厂任务')} value={parcel.taskId} options={[{value:'',label:'请选择工厂任务'},...tasks.map(v=>({value:v.id,label:v.label+' · '+(canReadSuppliers?v.factory:uiText('已隐藏')),preserveLabel:true}))]} onChange={e=>chooseTask(e.target.value)}/></Field>}<Field label={uiText(mode==='dispatch'?'实际寄送日':'实际退回日')} required><TextInput aria-label={uiText(mode==='dispatch'?'实际寄送日':'实际退回日')} type="date" max={day} value={parcel.date} onChange={e=>setParcel(p=>({...p,date:e.target.value}))}/></Field>{mode==='dispatch'&&<><Checkbox label={uiText('需退原样')} checked={parcel.returnExpected} onChange={value=>setParcel(p=>({...p,returnExpected:value,expectedReturn:value?p.expectedReturn:''}))}/>{parcel.returnExpected&&<Field label={uiText('预计归还日')}><TextInput aria-label={uiText('预计归还日')} type="date" value={parcel.expectedReturn} onChange={e=>setParcel(p=>({...p,expectedReturn:e.target.value}))}/></Field>}</>}</FormGrid>
    {parcel.items.map((item,index)=>{const loan=mode==='return'?source.fulfillment.sampleMovements.find(m=>m.id===item.id):undefined,sample=sourceRecords.find(s=>s.id===(loan?.sampleId||item.id)),positions=sample?fulfillmentPositions(sample):[];return <div className="mist-section" key={item.key}><FormGrid><Field label={uiText(mode==='dispatch'?'来样实物':'原借出')} required full>{mode==='dispatch'?<Select aria-label={uiText('来样实物')+' '+(index+1)} value={item.id} options={[{value:'',label:'请选择来样'},...sourceRecords.filter(s=>s.available>0).map(s=>({value:s.id,label:s.code+' · '+maskIncomingText(s.name)+' · '+s.available+' '+uiUnit(s.unit),preserveLabel:true}))]} onChange={e=>{const s=sourceRecords.find(s=>s.id===e.target.value),places=s?fulfillmentPositions(s):[];updateItem(item.key,{id:e.target.value,quantity:s?.unit==='件'?'1':'',location:places.length===1?places[0].location:'__choose__'});}}/>:<span><Mono>{sample?.code}</Mono> · {loan?sampleLoanRemaining(source,loan.id):0} {sample?.unit?uiUnit(sample.unit):''} {uiText('未还')}</span>}</Field>{mode==='dispatch'?<Field label={uiText('本次出库位置')} required><Select aria-label={uiText('本次出库位置')+' '+(index+1)} value={item.location} options={[{value:'__choose__',label:'请选择位置'},...positions.map(p=>({value:p.location,label:(maskIncomingLoc(p.location)||uiText('位置未记录'))+' · '+p.available+' '+uiUnit(sample?.unit||''),preserveLabel:true}))]} onChange={e=>updateItem(item.key,{location:e.target.value})}/></Field>:<Field label={uiText('归还位置')}><TextInput aria-label={uiText('归还位置')+' '+(index+1)} value={item.location} onChange={e=>updateItem(item.key,{location:e.target.value})}/></Field>}<Field label={uiText('本次数量')+(sample?` (${uiUnit(sample.unit)})`:'')} required><TextInput aria-label={uiText('本次数量')+' '+(index+1)} type="number" step="0.0001" min="0.0001" value={item.quantity} onChange={e=>updateItem(item.key,{quantity:e.target.value})}/></Field></FormGrid>{mode==='dispatch'&&parcel.items.length>1&&<TextLink onClick={()=>setParcel(p=>({...p,items:p.items.filter(i=>i.key!==item.key)}))}>{uiText('移除')}</TextLink>}</div>;})}
    {mode==='dispatch'&&<Button size="sm" onClick={()=>setParcel(p=>({...p,items:[...p.items,{key:++itemKey.current,id:'',quantity:'',location:'__choose__'}]}))}>{uiText('添加实物')}</Button>}
    <DevelopmentDeliveryFields value={parcel.delivery} onChange={delivery=>setParcel(p=>({...p,delivery}))}/>
    {mode==='dispatch'&&<FormGrid><Field label={uiText('我方邮费')} required><TextInput aria-label={uiText('我方邮费')} type="number" min="0" step="0.01" value={parcel.amount} onChange={e=>setParcel(p=>({...p,amount:e.target.value}))}/></Field><Field label={uiText('币种')} required><Select aria-label={uiText('币种')} value={parcel.currency} options={CURRENCIES.map(c=>({value:c.value,label:c.label}))} onChange={e=>setParcel(p=>({...p,currency:e.target.value}))}/></Field>{parcel.amount.trim()&&Number(parcel.amount)===0&&<Field label={uiText('零支出原因')} required full><TextArea aria-label={uiText('零支出原因')} value={parcel.zeroReason} onChange={e=>setParcel(p=>({...p,zeroReason:e.target.value}))}/></Field>}</FormGrid>}
    <Field label={uiText(mode==='dispatch'?'寄送说明':'退回说明')} full><TextArea aria-label={uiText(mode==='dispatch'?'寄送说明':'退回说明')} value={parcel.note} onChange={e=>setParcel(p=>({...p,note:e.target.value}))}/></Field>
   </>}
   </fieldset>
  </Dialog>
  {unsaved.dialog}
 </Card>;
}
