import React from 'react';
import {Button,Facts} from '../../../../../components/mist';
import {uiText,ui,uiUnit} from '../../../../../services/interfaceLanguage';
import type {MistCommand,MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {FulfillmentCustoms} from '../../../../../server/src/shared/mistFulfillment';
import {emptyOption,field,RecordFiles,text} from './fulfillmentKit';
import {DetailBlock} from './pageKit';
import type {ModuleEditorSpec} from './ModuleWorkbench';
import {isRevisionConflictError} from './useRevisionLock';
import {useOptionalMistWorkspace} from '../../runtime/workspace';
import {useOptionalMistSession} from '../../runtime/auth';

const validRevision=(revision:unknown):number|undefined=>
 typeof revision==='number'&&Number.isSafeInteger(revision)&&revision>=0?revision:undefined;

const MAX_REPLACEMENT_UNIT_PRICE=1e9;
const MAX_UNIT_PRICE_SCALED4=BigInt(MAX_REPLACEMENT_UNIT_PRICE)*BigInt(10000);
const UNIT_PRICE_ERROR='申报单价须为正数，最多四位小数';
const UNIT_PRICE_LIMIT_ERROR='申报单价不能超过 1000000000';
function checkReplacementUnitPrice(raw:unknown):{value:number;error:''}|{value:null;error:string}{
 const source=typeof raw==='number'?(Number.isFinite(raw)?String(raw):''):typeof raw==='string'?raw.trim():'';
 if(!source)return{value:null,error:UNIT_PRICE_ERROR};
 const match=/^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source);
 if(!match)return{value:null,error:UNIT_PRICE_ERROR};
 const fracPart=match[2]??'',exp=match[3]?Number(match[3]):0;
 if(!Number.isSafeInteger(exp))return{value:null,error:UNIT_PRICE_ERROR};
 const digits=(match[1]+fracPart).replace(/^0+/,'')||'0';
 if(digits==='0')return{value:null,error:UNIT_PRICE_ERROR};
 const shift=exp-fracPart.length+4;
 let scaled:bigint;
 if(shift>=0){
  if(shift>14)return{value:null,error:UNIT_PRICE_LIMIT_ERROR};
  scaled=BigInt(digits)*BigInt(10)**BigInt(shift);
 }else{
  const k=-shift;
  if(k>digits.length||/[^0]/.test(digits.slice(-k)))return{value:null,error:UNIT_PRICE_ERROR};
  scaled=BigInt(digits.slice(0,-k));
 }
 if(scaled>MAX_UNIT_PRICE_SCALED4)return{value:null,error:UNIT_PRICE_LIMIT_ERROR};
 const value=Number(source);
 if(!Number.isFinite(value)||value<=0||value>MAX_REPLACEMENT_UNIT_PRICE)return{value:null,error:UNIT_PRICE_ERROR};
 return{value,error:''};
}
export function parseReplacementUnitPrice(raw:unknown):number|null{return checkReplacementUnitPrice(raw).value;}

export function ReplacementExportReviewBlock({state,customs,can,busy,open,run,scopeKey,workspaceRevision}:{state:MistState;customs:FulfillmentCustoms;can:boolean;busy:boolean;open:(spec:ModuleEditorSpec)=>void;run:(command:MistCommand,options?:{expectedRevision?:number})=>Promise<unknown>;scopeKey?:string;workspaceRevision?:number}){
 const optionalWorkspace=useOptionalMistWorkspace();
 const optionalSession=useOptionalMistSession();
 const optionalWorkspaceRef=React.useRef(optionalWorkspace);
 optionalWorkspaceRef.current=optionalWorkspace;
 const runRef=React.useRef(run);
 runRef.current=run;
 const effectiveScopeKey=scopeKey??`${optionalSession?.sessionKey||optionalSession?.user?.id||''}\0${optionalWorkspace?.workspace?.id??''}`;
 const renderedRevision=validRevision(workspaceRevision??optionalWorkspace?.workspace?.revision);
 const mountedRef=React.useRef(true);
 const activeScopeRef=React.useRef(effectiveScopeKey);
 const prevScopeRef=React.useRef(effectiveScopeKey);
 const scopeEpochRef=React.useRef(0);
 const renderedRevisionRef=React.useRef<number|undefined>(renderedRevision);
 const ackRevisionRef=React.useRef<number|undefined>(undefined);
 const consumedRevisionRef=React.useRef<number|undefined>(undefined);

 React.useLayoutEffect(()=>{
  mountedRef.current=true;
  return()=>{mountedRef.current=false;};
 },[]);
 React.useLayoutEffect(()=>{
  if(prevScopeRef.current!==effectiveScopeKey){
   prevScopeRef.current=effectiveScopeKey;
   activeScopeRef.current=effectiveScopeKey;
   scopeEpochRef.current+=1;
   ackRevisionRef.current=undefined;
   consumedRevisionRef.current=undefined;
   renderedRevisionRef.current=renderedRevision;
   return;
  }
  renderedRevisionRef.current=renderedRevision;
  if(consumedRevisionRef.current!==undefined&&renderedRevision!==undefined&&renderedRevision>consumedRevisionRef.current){
   consumedRevisionRef.current=undefined;
  }
 },[effectiveScopeKey,renderedRevision]);

 const isCurrent=(boundScope:string,boundEpoch:number)=>
  mountedRef.current&&activeScopeRef.current===boundScope&&scopeEpochRef.current===boundEpoch;

 const resolveRevision=(liveInput:number|undefined):number|undefined=>{
  const live=validRevision(liveInput);
  const consumed=consumedRevisionRef.current;
  const activeConsumed=consumed!==undefined&&live!==undefined&&live>consumed?undefined:consumed;
  const ack=ackRevisionRef.current;
  const candidate=live!==undefined&&ack!==undefined?Math.max(live,ack):(ack??live);
  if(activeConsumed!==undefined&&candidate!==undefined&&candidate<=activeConsumed)return undefined;
  return candidate;
 };

 const capture=()=>{
  const fromGetter=validRevision(optionalWorkspaceRef.current?.getLiveRevision?.());
  const fromRendered=renderedRevisionRef.current;
  const liveNow=fromGetter!==undefined&&fromRendered!==undefined?Math.max(fromGetter,fromRendered):(fromGetter??fromRendered);
  return{
   scope:activeScopeRef.current,
   epoch:scopeEpochRef.current,
   expectedRevision:resolveRevision(liveNow),
  };
 };

 const recordReceipt=(sentRevision:number|undefined,receipt:unknown,boundScope:string,boundEpoch:number)=>{
  if(!isCurrent(boundScope,boundEpoch))return;
  const nextRev=validRevision((receipt as {revision?:unknown}|undefined)?.revision);
  if(nextRev!==undefined){
   const consumed=consumedRevisionRef.current;
   if(consumed!==undefined){
    if(nextRev>consumed){
     consumedRevisionRef.current=undefined;
    }else{
     return;
    }
   }
   const prevAck=ackRevisionRef.current;
   ackRevisionRef.current=prevAck!==undefined&&prevAck>nextRev?prevAck:nextRev;
  }else if(sentRevision!==undefined){
   const nextConsumed=consumedRevisionRef.current!==undefined?Math.max(consumedRevisionRef.current,sentRevision):sentRevision;
   consumedRevisionRef.current=nextConsumed;
   if(ackRevisionRef.current!==undefined&&ackRevisionRef.current<=nextConsumed){
    ackRevisionRef.current=undefined;
   }
  }
 };

 const shipment=customs.shipmentId?state.fulfillment.shipments.find(s=>s.id===customs.shipmentId):undefined;
 if(!shipment)return null;
 const ids=new Set(shipment.lines.map(line=>line.orderId)),orders=state.orders.filter(order=>ids.has(order.id)&&order.replacementSource);
 if(!orders.length)return null;
 return <>{orders.map(order=>{const review=customs.replacementReviews?.find(row=>row.orderId===order.id),line=state.orderLines.find(line=>line.orderId===order.id),issued=!!shipment&&state.fulfillment.documents.some(d=>d.shipmentId===shipment.id&&d.orderId===order.id&&d.type==='CI'&&d.status==='issued');
 const edit=()=>{const snap=capture();open({title:'核对补发出口',fields:[{...field('unitPrice',ui`申报单价（${order.currency}/${uiUnit(line?.unit??'件')}）`,'number'),min:0.0001,step:'0.0001',validate:v=>checkReplacementUnitPrice(v).error},field('originalDeclarationNo','原出口单号'),field('returnReference','退运依据'),field('taxHandling','退税处理','textarea'),field('basis','估价依据','textarea'),field('fileId','核对附件','select',true,[emptyOption,...state.files.map(file=>({value:file.id,label:file.name}))])],initialValues:{unitPrice:review?.unitPrice??'',originalDeclarationNo:review?.originalDeclarationNo??'',returnReference:review?.returnReference??'',taxHandling:review?.taxHandling??'',basis:review?.basis??'',fileId:review?.fileIds[0]??''},submit:v=>{const checked=checkReplacementUnitPrice(v.unitPrice);if(checked.value===null)return Promise.reject(new Error(checked.error));if(!isCurrent(snap.scope,snap.epoch))return Promise.reject(new Error('当前账号或公司已变化，请重新打开核对'));const cmd:MistCommand={type:'fulfillment.customs.reviewReplacement',payload:{id:customs.id,orderId:order.id,unitPrice:checked.value,originalDeclarationNo:text(v,'originalDeclarationNo'),returnReference:text(v,'returnReference'),taxHandling:text(v,'taxHandling'),basis:text(v,'basis'),fileIds:[text(v,'fileId')]}};const usedRev=snap.expectedRevision;const pending=usedRev!==undefined?runRef.current(cmd,{expectedRevision:usedRev}):runRef.current(cmd);return Promise.resolve(pending).then(result=>{recordReceipt(usedRev,result,snap.scope,snap.epoch);return result;}).catch(err=>{if(isCurrent(snap.scope,snap.epoch)&&isRevisionConflictError(err)){consumedRevisionRef.current=undefined;const refreshed=capture().expectedRevision;if(refreshed!==undefined)snap.expectedRevision=refreshed;}throw err;});}});};
 return <DetailBlock key={order.id} title={uiText('补发出口')} aside={can&&customs.status==='draft'&&!['departed','cancelled'].includes(shipment.state)?<Button disabled={busy||issued} onClick={edit}>{uiText(review?'修改核对':'核对出口')}</Button>:undefined}><Facts items={[{label:'补发订单',value:order.code},{label:'客户收款',value:uiText('无需收款')},{label:'申报单价',value:review?review.unitPrice+' '+order.currency+'/'+uiUnit(line?.unit??''):uiText('待核定')},...(review?[{label:'原出口单号',value:review.originalDeclarationNo},{label:'退运依据',value:review.returnReference},{label:'退税处理',value:review.taxHandling},{label:'估价依据',value:review.basis},{label:'核对人',value:review.actor}]:[])]}/>{review&&<RecordFiles ids={review.fileIds}/>}</DetailBlock>;
 })}</>;
}
