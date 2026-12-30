import React from 'react';
import {Banner,Button,Card,CardHeader,Facts,TextLink} from '../../../../../components/mist';
import {uiText,uiUnit} from '../../../../../services/interfaceLanguage';
import type {MistCommand,MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {PlatformClaim} from '../../../../../server/src/shared/mistPlatform';
import {choiceField,field,text,today} from './fulfillmentKit';
import {moduleFileIds,type ModuleEditorSpec} from './ModuleWorkbench';
import { INCOTERMS } from '../../runtime/tradeOptions';
import { useOptionalMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import { isRevisionConflictError, maxValidRevision } from './useRevisionLock';

const validRevision=(revision:unknown):number|undefined=>typeof revision==='number'&&Number.isSafeInteger(revision)&&revision>=0?revision:undefined;

export function ClaimReplacementWork({state,claim,canCreate,busy,open,command,onOrder}:{state:MistState;claim:PlatformClaim;canCreate:boolean;busy:boolean;open:(spec:ModuleEditorSpec)=>void;command:(c:MistCommand,options?:{expectedRevision?:number})=>Promise<unknown>;onOrder?:(id:string)=>void}){
 const workspaceCtx=useOptionalMistWorkspace();
 const sessionCtx=useOptionalMistSession();
 const workspaceId=workspaceCtx?.workspace?.id??'';
 const workspaceRevision=validRevision(workspaceCtx?.workspace?.revision);
 const workspaceRevisionRef=React.useRef<number|undefined>(workspaceRevision);
 workspaceRevisionRef.current=workspaceRevision;
 const workspaceIdentity=JSON.stringify([sessionCtx?.sessionKey??'',sessionCtx?.user?.id??'',sessionCtx?.user?.companyId??'',workspaceId]);
 const scopeKey=JSON.stringify([workspaceIdentity,claim.id]);
 const liveRef=React.useRef(true);
 const canCreateRef=React.useRef(canCreate);
 canCreateRef.current=canCreate;
 const scopeEpochRef=React.useRef(0);
 const activeScopeRef=React.useRef(scopeKey);
 const activeWorkspaceIdRef=React.useRef(workspaceIdentity);
 const lastReceiptRevisionRef=React.useRef<number|undefined>(undefined);
 const consumedRevisionRef=React.useRef<number|undefined>(undefined);
 React.useLayoutEffect(()=>{
  if(activeWorkspaceIdRef.current!==workspaceIdentity){activeWorkspaceIdRef.current=workspaceIdentity;lastReceiptRevisionRef.current=undefined;consumedRevisionRef.current=undefined;}
  if(activeScopeRef.current!==scopeKey){scopeEpochRef.current+=1;activeScopeRef.current=scopeKey;}
 },[workspaceIdentity,scopeKey]);
 React.useEffect(()=>{liveRef.current=true;return()=>{liveRef.current=false;};},[]);
 const liveRevision=()=>{
  if(activeWorkspaceIdRef.current!==workspaceIdentity){
   return validRevision(workspaceCtx?.getLiveRevision?.())??validRevision(workspaceCtx?.workspace?.revision);
  }
  const liveWsRev=maxValidRevision(workspaceCtx?.getLiveRevision?.(),workspaceRevisionRef.current);
  const fromReceipt=lastReceiptRevisionRef.current;
  const candidate=liveWsRev!==undefined&&fromReceipt!==undefined?Math.max(liveWsRev,fromReceipt):(fromReceipt??liveWsRev);
  const consumed=consumedRevisionRef.current;
  if(candidate!==undefined&&consumed!==undefined&&candidate<=consumed)return undefined;
  return candidate;
 };
 const noteReceiptRevision=(result:unknown,usedRevision:number|undefined)=>{
  if(usedRevision===undefined&&workspaceRevisionRef.current===undefined)return;
  const rev=validRevision((result as {revision?:unknown}|null)?.revision);
  if(rev!==undefined){lastReceiptRevisionRef.current=lastReceiptRevisionRef.current===undefined?rev:Math.max(lastReceiptRevisionRef.current,rev);return;}
  if(usedRevision!==undefined)consumedRevisionRef.current=consumedRevisionRef.current===undefined?usedRevision:Math.max(consumedRevisionRef.current,usedRevision);
 };
 const openLocked=(build:(submit:(cmd:MistCommand)=>Promise<unknown>,noteSelfUpload:(addedCount:number)=>void)=>ModuleEditorSpec)=>{
  let openedRevision=liveRevision();
  let selfUploadedSteps=0;
  const epoch=scopeEpochRef.current;
  const scope=activeScopeRef.current;
  const noteSelfUpload=(addedCount:number)=>{
   if(liveRef.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===scope&&addedCount>0){
    selfUploadedSteps+=addedCount;
   }
  };
  const submit=(cmd:MistCommand)=>{
   if(!liveRef.current||scopeEpochRef.current!==epoch||activeScopeRef.current!==scope){
    return Promise.reject(new Error('页面状态已切换，请重新打开后操作'));
   }
   if(!canCreateRef.current){
    return Promise.reject(new Error('没有办理补发操作的权限'));
   }
   const currentLive=liveRevision();
   const effectiveRevision=openedRevision!==undefined&&selfUploadedSteps>0&&currentLive===openedRevision+selfUploadedSteps
    ?currentLive
    :openedRevision;
   const pending=effectiveRevision!==undefined?command(cmd,{expectedRevision:effectiveRevision}):command(cmd);
   return Promise.resolve(pending).then(result=>{
    if(liveRef.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===scope)noteReceiptRevision(result,effectiveRevision);
    return result;
   },err=>{
    if(liveRef.current&&scopeEpochRef.current===epoch&&activeScopeRef.current===scope&&isRevisionConflictError(err)){
     consumedRevisionRef.current=undefined;
     selfUploadedSteps=0;
     const refreshed=maxValidRevision(workspaceCtx?.getLiveRevision?.(),liveRevision());
     if(refreshed!==undefined)openedRevision=refreshed;
    }
    throw err;
   });
  };
  open(build(submit,noteSelfUpload));
 };
 const rows=claim.dispositions.filter(row=>row.kind==='Replace'&&row.state==='Executed');
 if(!rows.length)return null;
 return <>{rows.map(row=>{
  const order=state.orders.find(order=>order.replacementSource?.dispositionId===row.id);
  const original=state.orders.find(order=>order.id===claim.orderId);
  const files=[...new Set([...claim.fileIds,...row.fileIds])].flatMap(id=>{const file=state.files.find(file=>file.id===id);return file?[{value:id,label:file.name,preserveLabel:true}]:[];});
  const canAct=!row.replacementOrderId&&!order&&canCreate&&claim.state!=='Closed'&&claim.state!=='Cancelled';
  const missingFiles=files.length===0;
  const attach=()=>openLocked((submit,noteSelfUpload)=>({
   title:'上传案件事实附件',
   onFilesUploaded:noteSelfUpload,
   fields:[{key:'fileIds',label:'补发确认',type:'files',required:true}],
   initialValues:{fileIds:''},
   submit:v=>{const fileIds=moduleFileIds(v.fileIds);if(!fileIds.length)throw new Error('请选择案件中的补发确认附件');return submit({type:'platform.claim.attachFiles',payload:{id:claim.id,fileIds}});}
  }));
  const domestic=original?.tradeScope==='domestic';
  const create=()=>openLocked(submit=>({
   title:'生成补发订单',
   fields:[field('due','交期','date'),choiceField('incoterm','贸易术语',INCOTERMS,!domestic,true),field('deliveryPlace','指定地点'),field('fileId','补发确认','select',true,files)],
   initialValues:{due:today(),incoterm:original?.governance?.contract.incoterm??'',deliveryPlace:original?.governance?.contract.deliveryPlace??'',fileId:files.length===1?files[0].value:''},
   submit:v=>submit({type:'platform.claim.replacement.createOrder',payload:{id:row.id,due:text(v,'due'),incoterm:text(v,'incoterm'),deliveryPlace:text(v,'deliveryPlace'),confirmationFileIds:[text(v,'fileId')]}})
  }));
  const tools=canAct?(
   missingFiles
    ?<div className="mist-row"><Button disabled={busy} onClick={attach}>{uiText('上传案件事实附件')}</Button><Button disabled title={uiText('请选择案件中的补发确认附件')}>{uiText('生成补发订单')}</Button></div>
    :<Button disabled={busy} onClick={create}>{uiText('生成补发订单')}</Button>
  ):undefined;
  return <Card key={row.id} data-claim-replacement={row.id}><CardHeader title={uiText('换货补发')} tools={tools}/><div className="mist-card-body">{canAct&&missingFiles&&<Banner tone="warn" title={uiText('请选择案件中的补发确认附件')}/>}<Facts items={[{label:'商品',value:row.goodsSource?.name??'—'},{label:'数量',value:`${row.quantity} ${uiUnit(row.unit)}`.trim()},{label:'客户收款',value:uiText('无需收款')},{label:'补发订单',value:order?(onOrder?<TextLink onClick={()=>onOrder(order.id)}>{order.code}</TextLink>:<span>{order.code}</span>):uiText(row.replacementOrderId?'已生成':'待生成')}]}/></div></Card>;
 })}</>;
}
