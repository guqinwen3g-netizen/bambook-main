import React from 'react';
import {Button,Facts} from '../../../../../components/mist';
import {uiText,ui} from '../../../../../services/interfaceLanguage';
import type {MistCommand,MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {FulfillmentCustoms} from '../../../../../server/src/shared/mistFulfillment';
import {emptyOption,field,RecordFiles,text} from './fulfillmentKit';
import {DetailBlock} from './pageKit';
import type {ModuleEditorSpec} from './ModuleWorkbench';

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

export function ReplacementExportReviewBlock({state,customs,can,busy,open,run}:{state:MistState;customs:FulfillmentCustoms;can:boolean;busy:boolean;open:(spec:ModuleEditorSpec)=>void;run:(command:MistCommand)=>Promise<unknown>}){
 const shipment=customs.shipmentId?state.fulfillment.shipments.find(s=>s.id===customs.shipmentId):undefined;
 if(!shipment)return null;
 const ids=new Set(shipment.lines.map(line=>line.orderId)),orders=state.orders.filter(order=>ids.has(order.id)&&order.replacementSource);
 if(!orders.length)return null;
 return <>{orders.map(order=>{const review=customs.replacementReviews?.find(row=>row.orderId===order.id),line=state.orderLines.find(line=>line.orderId===order.id),issued=!!shipment&&state.fulfillment.documents.some(d=>d.shipmentId===shipment.id&&d.orderId===order.id&&d.type==='CI'&&d.status==='issued');
 const edit=()=>open({title:'核对补发出口',fields:[{...field('unitPrice',ui`申报单价（${order.currency}/${uiText(line?.unit??'件')}）`,'number'),min:0.0001,step:'0.0001',validate:v=>checkReplacementUnitPrice(v).error},field('originalDeclarationNo','原出口单号'),field('returnReference','退运依据'),field('taxHandling','退税处理','textarea'),field('basis','估价依据','textarea'),field('fileId','核对附件','select',true,[emptyOption,...state.files.map(file=>({value:file.id,label:file.name}))])],initialValues:{unitPrice:review?.unitPrice??'',originalDeclarationNo:review?.originalDeclarationNo??'',returnReference:review?.returnReference??'',taxHandling:review?.taxHandling??'',basis:review?.basis??'',fileId:review?.fileIds[0]??''},submit:v=>{const checked=checkReplacementUnitPrice(v.unitPrice);if(checked.value===null)return Promise.reject(new Error(checked.error));return run({type:'fulfillment.customs.reviewReplacement',payload:{id:customs.id,orderId:order.id,unitPrice:checked.value,originalDeclarationNo:text(v,'originalDeclarationNo'),returnReference:text(v,'returnReference'),taxHandling:text(v,'taxHandling'),basis:text(v,'basis'),fileIds:[text(v,'fileId')]}});}});
 return <DetailBlock key={order.id} title={uiText('补发出口')} aside={can&&customs.status==='draft'&&!['departed','cancelled'].includes(shipment.state)?<Button disabled={busy||issued} onClick={edit}>{uiText(review?'修改核对':'核对出口')}</Button>:undefined}><Facts items={[{label:'补发订单',value:order.code},{label:'客户收款',value:uiText('无需收款')},{label:'申报单价',value:review?review.unitPrice+' '+order.currency+'/'+uiText(line?.unit??''):uiText('待核定')},...(review?[{label:'原出口单号',value:review.originalDeclarationNo},{label:'退运依据',value:review.returnReference},{label:'退税处理',value:review.taxHandling},{label:'估价依据',value:review.basis},{label:'核对人',value:review.actor}]:[])]}/>{review&&<RecordFiles ids={review.fileIds}/>}</DetailBlock>;
 })}</>;
}
