import React from 'react';
import {Button,Facts,Mono,Pill} from '../../../../../components/mist';
import {uiText,uiUnit,ui} from '../../../../../services/interfaceLanguage';
import type {MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {PlatformClaimGoods} from '../../../../../server/src/shared/mistPlatform';
import {productionSupplierUnavailableReason} from '../../../../../server/src/shared/mistSupplierStatus';
import {relationHoldReason,supplierRelationArchivedReason} from '../../../../../server/src/shared/mistRelationHold';
import {isCalendarDay} from '../../../../../server/src/shared/mistBusinessClock';
import {safeBusinessDate} from '../../runtime/businessClock';
import {latestClaimRepair,pendingRepairDispatch,unrecordedRepairDispatch,type ClaimInventoryCommand,type ClaimReceivedRecord,type ClaimRepairJob,type ClaimRepairDispatch} from '../../../../../server/src/shared/mistClaimInventory';
import {field,text,today,RecordFiles} from './fulfillmentKit';
import {RecordDisclosure} from './pageKit';
import type {ModuleEditorSpec,ModuleValues} from './ModuleWorkbench';
import {useOptionalMistWorkspace} from '../../runtime/workspace';
import {useOptionalMistSession} from '../../runtime/auth';
import {isRevisionConflictError} from './useRevisionLock';
import {collectHiddenTextTokens,replaceHiddenCounterpartyNames} from '../../runtime/riskPrivacy';
import {hiddenSideContactData} from '../ConfirmationEmailPicker';

type Command=(command:ClaimInventoryCommand,options?:{expectedRevision?:number})=>Promise<unknown>;
const validRevision=(revision:unknown):number|undefined=>typeof revision==='number'&&Number.isSafeInteger(revision)&&revision>=0?revision:undefined;
const runWithRevision=(command:Command,cmd:ClaimInventoryCommand,expectedRevision?:number)=>expectedRevision!==undefined?command(cmd,{expectedRevision}):command(cmd);
const roundOf=(rows:ReadonlyArray<{id:string;receivedEventId:string}>,row:{id:string;receivedEventId:string})=>rows.filter(item=>item.receivedEventId===row.receivedEventId).findIndex(item=>item.id===row.id)+1;
const ids=(v:ModuleValues)=>text(v,'fileId')?[text(v,'fileId')]:[];
const evidence=(state:MistState,goods:PlatformClaimGoods)=>{
 const claim=state.platform.claims.find(row=>row.id===goods.claimId),allowed=new Set([...claim?.fileIds??[],...claim?.dispositions.find(row=>row.id===goods.dispositionId)?.fileIds??[]]);
 return field('fileId','凭据附件','select',false,[{value:'',label:'无附件'},...state.files.filter(row=>allowed.has(row.id)).map(row=>({value:row.id,label:row.name,preserveLabel:true}))]);
};
const isHostedWarehouse=(w?:{supplierId?:string;custodian?:string}|null)=>Boolean(w&&(w.supplierId||w.custodian==='supplier'));
const assertRepairDate=(value:string,label:string,opts?:{min?:string;minLabel?:string;max?:string;maxLabel?:string})=>{
 const curDay=today();
 if(!isCalendarDay(value)||value>curDay)throw new Error(`${label}不能晚于今天`);
 if(opts?.min&&isCalendarDay(opts.min)&&value<opts.min)throw new Error(`${label}不能早于${opts.minLabel||'前置节点日期'}`);
 if(opts?.max&&isCalendarDay(opts.max)&&value>opts.max)throw new Error(`${label}不能晚于${opts.maxLabel||'后续节点日期'}`);
};
export function repairRecordSpec(state:MistState,goods:PlatformClaimGoods,record:ClaimReceivedRecord,command:Command,expectedRevision?:number,canReadSuppliers=true,canReadSuppliersLive?:()=>boolean,getLiveState?:()=>MistState|undefined):ModuleEditorSpec{
 const lockedRevision=validRevision(expectedRevision);
 const day=today();
 const factory=state.productions.find(row=>row.id===goods.source?.productionId)?.factory,external=unrecordedRepairDispatch(goods,record.id);
 const getCanSup=()=>canReadSuppliersLive?canReadSuppliersLive():canReadSuppliers;
 const readState=()=>getLiveState?.()??state;
 const buildSupplierChoices=()=>{
  const liveCanSup=getCanSup();
  const liveState=readState();
  const curDay=today();
  const list=external
   ? (liveCanSup ? liveState.market.suppliers : [{ id: external.supplierId, name: uiText('已隐藏') }])
   : (!liveCanSup?[]:liveState.market.suppliers.filter(row=>!productionSupplierUnavailableReason({...row,status:row.status||'active'},curDay)&&!relationHoldReason(liveState,{supplierId:row.id})&&!supplierRelationArchivedReason(liveState,row.id)));
  return [{value:'',label:'请选择'},...list.map(row=>({value:row.id,label:row.name,preserveLabel:true}))];
 };
 const initialSuppliers=external
  ? (canReadSuppliers ? state.market.suppliers : [{ id: external.supplierId, name: uiText('已隐藏') }])
  : (!canReadSuppliers?[]:state.market.suppliers.filter(row=>!productionSupplierUnavailableReason({...row,status:row.status||'active'},day)&&!relationHoldReason(state,{supplierId:row.id})&&!supplierRelationArchivedReason(state,row.id)));
 const matches=initialSuppliers.filter(row=>row.name===factory);
 const originWarehouse=state.fulfillment.warehouses.find(row=>row.id===record.warehouseId);
 const originHidden=isHostedWarehouse(originWarehouse)&&!canReadSuppliers;
 const originName=originWarehouse?(originHidden?uiText('已隐藏'):originWarehouse.name):'';
 const receivedDay=safeBusinessDate(record.receivedAt);
 return{title:'维修登记',description:record.batchNumber+' · '+record.quantity+' '+record.unit,preserveDescription:true,fields:[{...field('batch','返修批次','text',false),readonly:true},{...field('place','维修地点','text',false),readonly:true},{...field('supplierId','维修工厂','select',true,buildSupplierChoices()),optionsOf:()=>buildSupplierChoices(),readonly:!!external,hint:!external&&!canReadSuppliers?'需要供应商档案查看权限':undefined},field('technician','维修人员'),field('completedAt','维修日期','date'),field('basis','维修记录','textarea'),evidence(state,goods)],initialValues:{batch:record.batchNumber+' · '+record.quantity+' '+record.unit,place:external?(canReadSuppliers?external.warehouseName+' · '+external.location:uiText('已隐藏')):(originHidden?uiText('已隐藏'):originName+' · '+record.location),supplierId:external?.supplierId||(matches.length===1?matches[0].id:''),technician:'',completedAt:external?.returned?.date||day,basis:'',fileId:''},submit:v=>{
  if(!external&&!getCanSup())throw new Error('需要供应商档案查看权限');
  const liveState=readState(),curDay=today();
  const pickedSupplierId=text(v,'supplierId');
  if(!external&&pickedSupplierId){
   const sup=liveState.market.suppliers.find(row=>row.id===pickedSupplierId);
   if(!sup)throw new Error('所选维修工厂不存在');
   const unavail=productionSupplierUnavailableReason({...sup,status:sup.status||'active'},curDay);
   if(unavail)throw new Error(unavail);
   const archived=supplierRelationArchivedReason(liveState,pickedSupplierId);
   if(archived)throw new Error(archived);
   const held=relationHoldReason(liveState,{supplierId:pickedSupplierId});
   if(held)throw new Error(held);
  }
  const completedAt=text(v,'completedAt');
  const prevRepair=latestClaimRepair(goods,record.id);
  const lastReturned=(goods.repairDispatches??[]).filter(row=>row.receivedEventId===record.id).at(-1)?.returned?.date||'';
  const earliestDay=[receivedDay,prevRepair?.qc?.checkedAt||'',external?external.date:lastReturned].filter(isCalendarDay).sort().at(-1)||receivedDay;
  assertRepairDate(completedAt,'维修日期',{
   min:earliestDay,
   minLabel:external&&earliestDay===external.date?'送修日期':prevRepair?.qc?.checkedAt&&earliestDay===prevRepair.qc.checkedAt?'上次复检日期':lastReturned&&earliestDay===lastReturned?'上次返库日期':'收货日期',
   ...(external?.returned?.date?{max:external.returned.date,maxLabel:'返库日期'}:{}),
  });
  return runWithRevision(command,{type:'fulfillment.claimInventory.repair.record',payload:{goodsId:goods.id,receivedEventId:record.id,supplierId:pickedSupplierId,technician:text(v,'technician'),completedAt,basis:text(v,'basis'),fileIds:ids(v)}},lockedRevision);
 }};
}
export function repairDispatchSpec(state:MistState,goods:PlatformClaimGoods,record:ClaimReceivedRecord,command:Command,expectedRevision?:number,canReadSuppliers=true,canReadSuppliersLive?:()=>boolean,getLiveState?:()=>MistState|undefined):ModuleEditorSpec{
 const lockedRevision=validRevision(expectedRevision);
 const getCanSup=()=>canReadSuppliersLive?canReadSuppliersLive():canReadSuppliers;
 const readState=()=>getLiveState?.()??state;
 const activeSites=()=>{
  if(!getCanSup())return [];
  const liveState=readState(),curDay=today();
  return liveState.fulfillment.warehouses.filter(row=>{
   const supplier=liveState.market.suppliers.find(s=>s.id===row.supplierId);
   return row.active&&row.id!==record.warehouseId&&supplier&&!productionSupplierUnavailableReason({...supplier,status:supplier.status||'active'},curDay)&&!relationHoldReason(liveState,{supplierId:supplier.id})&&!supplierRelationArchivedReason(liveState,supplier.id);
  });
 };
 const buildSiteOptions=()=>{
  const liveState=readState();
  return [{value:'',label:'请选择'},...activeSites().map(row=>({value:row.id,label:(liveState.market.suppliers.find(s=>s.id===row.supplierId)?.name||uiText('保管单位不可用'))+' · '+row.name,preserveLabel:true}))];
 };
 const initialSites=activeSites();
 const originWarehouse=state.fulfillment.warehouses.find(row=>row.id===record.warehouseId);
 const originHidden=isHostedWarehouse(originWarehouse)&&!canReadSuppliers;
 const originName=originWarehouse?(originHidden?uiText('已隐藏'):originWarehouse.name):'';
 const receivedDay=safeBusinessDate(record.receivedAt);
 return{title:'外送维修',fields:[{...field('batch','返修批次','text',false),readonly:true},{...field('origin','送出地点','text',false),readonly:true},{...field('warehouseId','外修地点','select',true,buildSiteOptions()),optionsOf:()=>buildSiteOptions(),hint:!canReadSuppliers?'需要供应商档案查看权限':initialSites.length?undefined:'暂无可用外修地点'},field('location','外修库位'),field('date','送修日期','date'),field('recipient','接收人'),field('reference','交接凭据'),field('basis','送修依据','textarea'),evidence(state,goods)],initialValues:{batch:record.batchNumber+' · '+record.quantity+' '+record.unit,origin:originHidden?uiText('已隐藏'):originName+' · '+record.location,warehouseId:'',location:'',date:today(),recipient:'',reference:'',basis:'',fileId:''},submit:v=>{
  if(!getCanSup())throw new Error('需要供应商档案查看权限');
  const sites=activeSites();
  const site=sites.find(row=>row.id===text(v,'warehouseId'));
  if(!site)throw new Error('所选外修地点不可用或关联供应商已暂停、停用、归档或冻结');
  const dispatchDate=text(v,'date');
  const prevRepair=latestClaimRepair(goods,record.id);
  const lastReturned=(goods.repairDispatches??[]).filter(row=>row.receivedEventId===record.id).at(-1)?.returned?.date||'';
  const earliestDispatch=[receivedDay,prevRepair?.qc?.checkedAt||'',lastReturned].filter(isCalendarDay).sort().at(-1)||receivedDay;
  assertRepairDate(dispatchDate,'送修日期',{min:earliestDispatch,minLabel:prevRepair?.qc?.checkedAt&&earliestDispatch===prevRepair.qc.checkedAt?'上次复检日期':lastReturned&&earliestDispatch===lastReturned?'上次返库日期':'收货日期'});
  return runWithRevision(command,{type:'fulfillment.claimInventory.repair.dispatch',payload:{goodsId:goods.id,receivedEventId:record.id,supplierId:site.supplierId||'',warehouseId:site.id,location:text(v,'location'),date:dispatchDate,recipient:text(v,'recipient'),reference:text(v,'reference'),basis:text(v,'basis'),fileIds:ids(v)}},lockedRevision);
 }};
}
export function repairReturnSpec(state:MistState,goods:PlatformClaimGoods,record:ClaimReceivedRecord,trip:ClaimRepairDispatch,command:Command,expectedRevision?:number,canReadSuppliers=true):ModuleEditorSpec{
 const lockedRevision=validRevision(expectedRevision);
 const returnWh=state.fulfillment.warehouses.find(row=>row.id===record.warehouseId);
 const returnHidden=isHostedWarehouse(returnWh)&&!canReadSuppliers;
 const returnWhName=returnWh?(returnHidden?uiText('已隐藏'):returnWh.name):'';
 return{title:'送修返库',fields:[{...field('batch','返修批次','text',false),readonly:true},{...field('supplier','维修单位','text',false),readonly:true},{...field('place','返库地点','text',false),readonly:true},field('date','返库日期','date'),field('recipient','收货人'),field('reference','返库凭据'),field('basis','返库依据','textarea'),evidence(state,goods)],initialValues:{batch:record.batchNumber+' · '+record.quantity+' '+record.unit,supplier:canReadSuppliers?trip.supplierName:uiText('已隐藏'),place:returnHidden?uiText('已隐藏'):returnWhName+' · '+record.location,date:today(),recipient:'',reference:'',basis:'',fileId:''},submit:v=>{
  const returnDate=text(v,'date');
  assertRepairDate(returnDate,'返库日期',{min:trip.date,minLabel:'送修日期'});
  return runWithRevision(command,{type:'fulfillment.claimInventory.repair.return',payload:{goodsId:goods.id,dispatchId:trip.id,date:returnDate,recipient:text(v,'recipient'),reference:text(v,'reference'),basis:text(v,'basis'),fileIds:ids(v)}},lockedRevision);
 }};
}
export function repairHandbackSpec(state:MistState,goods:PlatformClaimGoods,job:ClaimRepairJob,command:Command,expectedRevision?:number,canReadCustomers=true):ModuleEditorSpec{
 const lockedRevision=validRevision(expectedRevision);
 const rawCustomer=state.customers.find(row=>row.id===goods.source?.customerId)?.name||'';
 return{title:'返修交还',description:job.batchNumber+' · '+job.quantity+' '+job.unit,preserveDescription:true,fields:[{...field('batch','返修批次','text',false),readonly:true},{...field('customer','客户','text',false),readonly:true},field('recipient','客户接收人'),field('date','交还日期','date'),field('reference','交接凭据'),field('basis','交接记录','textarea'),evidence(state,goods)],initialValues:{batch:job.batchNumber+' · '+job.quantity+' '+job.unit,customer:canReadCustomers?rawCustomer:(rawCustomer?uiText('已隐藏'):''),recipient:'',date:today(),reference:'',basis:'',fileId:''},submit:v=>{
  const handbackDate=text(v,'date');
  assertRepairDate(handbackDate,'交还日期',{min:job.qc?.checkedAt||job.completedAt,minLabel:job.qc?.checkedAt?'复检日期':'维修日期'});
  return runWithRevision(command,{type:'fulfillment.claimInventory.repair.handback',payload:{goodsId:goods.id,repairId:job.id,date:handbackDate,recipient:text(v,'recipient'),reference:text(v,'reference'),basis:text(v,'basis'),fileIds:ids(v)}},lockedRevision);
 }};
}
export function ClaimRepairWork({goods,state,receivedEventId,busy,canInspect,openEditor,command}:{goods:PlatformClaimGoods;state:MistState;receivedEventId?:string;busy:boolean;canInspect?:(domain:'fabric'|'garment')=>boolean;openEditor?:(spec:ModuleEditorSpec)=>void;command?:Command}){
 const workspaceCtx=useOptionalMistWorkspace();
 const sessionCtx=useOptionalMistSession();
 const canReadSuppliers=!sessionCtx||sessionCtx.hasPermission('suppliers:read');
 const canReadCustomers=!sessionCtx||sessionCtx.hasPermission('relations:read');
 const maskSupplier=(name?:string)=>canReadSuppliers?(name||'—'):uiText('已隐藏');
 const hiddenCounterparties=collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers},hiddenSideContactData(state,canReadCustomers,canReadSuppliers).hiddenTerms);
 const maskText=(raw?:string)=>(raw&&hiddenCounterparties.length?replaceHiddenCounterpartyNames(raw,hiddenCounterparties):raw||'');
 const supplierWarehouseNames=new Set((state.fulfillment.warehouses||[]).filter(w=>Boolean(w.supplierId)||w.custodian==='supplier').map(w=>w.name).filter(Boolean));
 const maskPlace=(place?:string,isExternal?:boolean)=>{
  if(!place)return '';
  if(canReadSuppliers)return maskText(place);
  if(isExternal)return uiText('已隐藏');
  let out=maskText(place);
  for(const whName of supplierWarehouseNames){
   if(out.includes(whName))out=out.split(whName).join(uiText('已隐藏'));
  }
  return out;
 };
 const maxRev=(a?:number,b?:number)=>{const g=validRevision(a),p=validRevision(b);return g!==undefined&&p!==undefined?Math.max(g,p):(g??p);};
 const workspaceId=workspaceCtx?.workspace?.id??'';
 const workspaceScope=`${sessionCtx?.sessionKey??''}\0${sessionCtx?.user?.id??''}\0${workspaceId}`;
 const workspaceRevision=validRevision(workspaceCtx?.workspace?.revision);
 const scopeKey=JSON.stringify([workspaceScope,goods.id,goods.claimId,receivedEventId??'']);
 const liveRef=React.useRef(true);
 const scopeEpochRef=React.useRef(0);
 const activeScopeRef=React.useRef(scopeKey);
 const activeWorkspaceScopeRef=React.useRef(workspaceScope);
 const lastReceiptRevisionRef=React.useRef<number|undefined>(undefined);
 const consumedRevisionRef=React.useRef<number|undefined>(undefined);
 React.useLayoutEffect(()=>{
  if(activeWorkspaceScopeRef.current!==workspaceScope){activeWorkspaceScopeRef.current=workspaceScope;lastReceiptRevisionRef.current=undefined;consumedRevisionRef.current=undefined;}
  if(activeScopeRef.current!==scopeKey){scopeEpochRef.current+=1;activeScopeRef.current=scopeKey;}
 },[workspaceScope,scopeKey]);
 React.useEffect(()=>{liveRef.current=true;return()=>{liveRef.current=false;};},[]);
 const liveRevision=()=>{
  const liveWs=maxRev(workspaceCtx?.getLiveRevision?.(),workspaceRevision);
  const fromReceipt=lastReceiptRevisionRef.current;
  const candidate=liveWs!==undefined&&fromReceipt!==undefined?Math.max(liveWs,fromReceipt):(fromReceipt??liveWs);
  const consumed=consumedRevisionRef.current;
  if(candidate!==undefined&&consumed!==undefined&&candidate<=consumed)return undefined;
  return candidate;
 };
 const noteReceiptRevision=(result:unknown,usedRevision:number|undefined)=>{
  if(usedRevision===undefined&&workspaceRevision===undefined)return;
  const rev=validRevision((result as {revision?:unknown}|null)?.revision);
  if(rev!==undefined){lastReceiptRevisionRef.current=lastReceiptRevisionRef.current===undefined?rev:Math.max(lastReceiptRevisionRef.current,rev);return;}
  if(usedRevision!==undefined)consumedRevisionRef.current=consumedRevisionRef.current===undefined?usedRevision:Math.max(consumedRevisionRef.current,usedRevision);
 };
 const jobs=(goods.repairs??[]).filter(row=>!receivedEventId||row.receivedEventId===receivedEventId),trips=(goods.repairDispatches??[]).filter(row=>!receivedEventId||row.receivedEventId===receivedEventId);
 if(!jobs.length&&!trips.length)return null;
 const inspect=(job:ClaimRepairJob)=>{
  if(!openEditor||!command)return;
  let openedRevision=liveRevision();
  const epoch=scopeEpochRef.current;
  const scope=activeScopeRef.current;
  openEditor({title:'返修复检',description:job.batchNumber+' · '+job.quantity+' '+job.unit,fields:[{...field('batch','受检批次','text',false),readonly:true},field('result','复检结果','select',true,[{value:'',label:'请选择'},{value:'pass',label:'合格'},{value:'fail',label:'不合格'}]),field('checkedAt','复检日期','date'),field('basis','复检记录','textarea'),evidence(state,goods)],initialValues:{batch:job.batchNumber+' · '+job.quantity+' '+job.unit,result:'',checkedAt:today(),basis:'',fileId:''},submit:v=>{const checkedAt=text(v,'checkedAt');assertRepairDate(checkedAt,'复检日期',{min:job.completedAt,minLabel:'维修日期'});return Promise.resolve(runWithRevision(command,{type:'fulfillment.claimInventory.repair.qc',payload:{goodsId:goods.id,repairId:job.id,result:text(v,'result') as 'pass'|'fail',checkedAt,basis:text(v,'basis'),fileIds:ids(v)}},openedRevision)).then(result=>{if(liveRef.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===scope)noteReceiptRevision(result,openedRevision);return result;},err=>{if(liveRef.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===scope&&isRevisionConflictError(err)){consumedRevisionRef.current=undefined;const refreshed=maxRev(workspaceCtx?.getLiveRevision?.(),liveRevision());if(refreshed!==undefined)openedRevision=refreshed;}throw err;});}});
 };
 const formatTripSite=(whId:string|undefined,whName:string,loc:string)=>{
  const wh=state.fulfillment.warehouses.find(w=>w.id===whId);
  const hosted=isHostedWarehouse(wh)||supplierWarehouseNames.has(whName);
  if(hosted&&!canReadSuppliers)return uiText('已隐藏');
  return maskPlace(whName)+' · '+maskPlace(loc);
 };
 return <div className="mist-col">{trips.map(trip=>{return <div className="mist-col" key={trip.id}>
  <div className="mist-row"><strong>{ui`送修 ${roundOf(goods.repairDispatches??[],trip)}`}</strong><Mono>{trip.batchNumber}</Mono><span>{trip.quantity} {uiUnit(trip.unit)}</span><Pill tone={trip.returned?'ok':'warn'}>{uiText(trip.returned?'已返库':'外修中')}</Pill></div>
  <RecordDisclosure title="送修记录"><Facts items={[{label:'维修单位',value:maskSupplier(trip.supplierName)},{label:'送出地点',value:formatTripSite(trip.originWarehouseId,trip.originWarehouseName,trip.originLocation)},{label:'外修地点',value:canReadSuppliers?maskText(trip.warehouseName)+' · '+maskText(trip.location):uiText('已隐藏')},{label:'地址',value:canReadSuppliers?maskText(trip.address):uiText('已隐藏')},{label:'送修日期',value:trip.date},{label:'接收人',value:canReadSuppliers?maskText(trip.recipient):uiText('已隐藏')},{label:'交接凭据',value:maskText(trip.reference)},{label:'送修依据',value:maskText(trip.basis)},{label:'经办人',value:trip.actor}]}/><RecordFiles ids={trip.fileIds}/></RecordDisclosure>
  {trip.returned&&<RecordDisclosure title="返库记录"><Facts items={[{label:'返库日期',value:trip.returned.date},{label:'返库地点',value:formatTripSite(trip.returned.warehouseId,trip.returned.warehouseName,trip.returned.location)},{label:'收货人',value:maskText(trip.returned.recipient)},{label:'返库凭据',value:maskText(trip.returned.reference)},{label:'返库依据',value:maskText(trip.returned.basis)},{label:'经办人',value:trip.returned.actor}]}/><RecordFiles ids={trip.returned.fileIds}/></RecordDisclosure>}
 </div>;})}{jobs.map(job=>{const current=latestClaimRepair(goods,job.receivedEventId)?.id===job.id&&!pendingRepairDispatch(goods,job.receivedEventId)&&!unrecordedRepairDispatch(goods,job.receivedEventId),terminal=['Closed','Cancelled'].includes(state.platform.claims.find(row=>row.id===goods.claimId)?.state||''),jobWarehouse=state.fulfillment.warehouses.find(w=>w.id===job.warehouseId),isExternalJob=Boolean(job.externalDispatchId)||Boolean(jobWarehouse&&(jobWarehouse.supplierId||jobWarehouse.custodian==='supplier'))||(goods.repairDispatches??[]).some(t=>t.receivedEventId===job.receivedEventId&&Boolean(t.warehouseName)&&job.place.startsWith(t.warehouseName));return <div className="mist-col" key={job.id}>
  <div className="mist-row"><strong>{ui`维修 ${roundOf(goods.repairs??[],job)}`}</strong><Mono>{job.batchNumber}</Mono><span>{job.quantity} {uiUnit(job.unit)}</span><Pill tone={job.handback?'ok':job.qc?.result==='fail'?'bad':job.qc?.result==='pass'?'ok':'warn'}>{uiText(job.handback?'已交还':job.qc?.result==='pass'?'复检合格':job.qc?.result==='fail'?'复检不合格':'待复检')}</Pill>{current&&!job.qc&&!terminal&&canInspect?.(job.domain)&&openEditor&&command&&<Button size="sm" disabled={busy} onClick={()=>inspect(job)}>{uiText('登记复检')}</Button>}</div>
  <RecordDisclosure title={uiText('维修记录')}><Facts items={[{label:'维修工厂',value:maskSupplier(job.supplierName)},{label:'维修人员',value:canReadSuppliers?maskText(job.technician):(job.technician?uiText('已隐藏'):'')},{label:'维修地点',value:maskPlace(job.place,isExternalJob)},{label:'维修日期',value:job.completedAt},{label:'维修记录',value:maskText(job.basis)},{label:'登记人',value:job.actor}]} /><RecordFiles ids={job.fileIds}/></RecordDisclosure>
  {job.qc&&<RecordDisclosure title={uiText('复检记录')}><Facts items={[{label:'复检日期',value:job.qc.checkedAt},{label:'复检记录',value:maskText(job.qc.basis)},{label:'复检人',value:job.qc.actor}]} /><RecordFiles ids={job.qc.fileIds}/></RecordDisclosure>}
  {job.handback&&<RecordDisclosure title={uiText('交接记录')}><Facts items={[{label:'交还日期',value:job.handback.date},{label:'客户接收人',value:canReadCustomers?maskText(job.handback.recipient):(job.handback.recipient?uiText('已隐藏'):'')},{label:'交接凭据',value:maskText(job.handback.reference)},{label:'交接记录',value:maskText(job.handback.basis)},{label:'经办人',value:job.handback.actor}]} /><RecordFiles ids={job.handback.fileIds}/></RecordDisclosure>}
 </div>;})}</div>;
}
