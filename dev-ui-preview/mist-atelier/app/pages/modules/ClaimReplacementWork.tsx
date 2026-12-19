import React from 'react';
import {Banner,Button,Card,CardHeader,Facts,TextLink} from '../../../../../components/mist';
import {uiText} from '../../../../../services/interfaceLanguage';
import type {MistCommand,MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {PlatformClaim} from '../../../../../server/src/shared/mistPlatform';
import {choiceField,field,text,today} from './fulfillmentKit';
import {moduleFileIds,type ModuleEditorSpec} from './ModuleWorkbench';
import { INCOTERMS } from '../../runtime/tradeOptions';

export function ClaimReplacementWork({state,claim,canCreate,busy,open,command,onOrder}:{state:MistState;claim:PlatformClaim;canCreate:boolean;busy:boolean;open:(spec:ModuleEditorSpec)=>void;command:(c:MistCommand)=>Promise<unknown>;onOrder:(id:string)=>void}){
 const rows=claim.dispositions.filter(row=>row.kind==='Replace'&&row.state==='Executed');
 if(!rows.length)return null;
 return <>{rows.map(row=>{
  const order=state.orders.find(order=>order.replacementSource?.dispositionId===row.id);
  const original=state.orders.find(order=>order.id===claim.orderId);
  const files=[...new Set([...claim.fileIds,...row.fileIds])].flatMap(id=>{const file=state.files.find(file=>file.id===id);return file?[{value:id,label:file.name}]:[];});
  const canAct=!row.replacementOrderId&&!order&&canCreate&&claim.state!=='Closed'&&claim.state!=='Cancelled';
  const missingFiles=files.length===0;
  const attach=()=>open({
   title:'上传案件事实附件',
   fields:[{key:'fileIds',label:'补发确认',type:'files',required:true}],
   initialValues:{fileIds:''},
   submit:v=>{const fileIds=moduleFileIds(v.fileIds);if(!fileIds.length)throw new Error('请选择案件中的补发确认附件');return command({type:'platform.claim.attachFiles',payload:{id:claim.id,fileIds}});}
  });
  const domestic=original?.tradeScope==='domestic';
  const create=()=>open({
   title:'生成补发订单',
   fields:[field('due','交期','date'),choiceField('incoterm','贸易术语',INCOTERMS,!domestic,true),field('deliveryPlace','指定地点'),field('fileId','补发确认','select',true,files)],
   initialValues:{due:today(),incoterm:original?.governance?.contract.incoterm??'',deliveryPlace:original?.governance?.contract.deliveryPlace??'',fileId:files.length===1?files[0].value:''},
   submit:v=>command({type:'platform.claim.replacement.createOrder',payload:{id:row.id,due:text(v,'due'),incoterm:text(v,'incoterm'),deliveryPlace:text(v,'deliveryPlace'),confirmationFileIds:[text(v,'fileId')]}})
  });
  const tools=canAct?(
   missingFiles
    ?<div className="mist-row"><Button disabled={busy} onClick={attach}>{uiText('上传案件事实附件')}</Button><Button disabled title={uiText('请选择案件中的补发确认附件')}>{uiText('生成补发订单')}</Button></div>
    :<Button disabled={busy} onClick={create}>{uiText('生成补发订单')}</Button>
  ):undefined;
  return <Card key={row.id} data-claim-replacement={row.id}><CardHeader title={uiText('换货补发')} tools={tools}/><div className="mist-card-body">{canAct&&missingFiles&&<Banner tone="warn" title={uiText('请选择案件中的补发确认附件')}/>}<Facts items={[{label:'商品',value:row.goodsSource?.name??'—'},{label:'数量',value:row.quantity+' '+uiText(row.unit)},{label:'客户收款',value:uiText('无需收款')},{label:'补发订单',value:order?<TextLink onClick={()=>onOrder(order.id)}>{order.code}</TextLink>:uiText(row.replacementOrderId?'已生成':'待生成')}]}/></div></Card>;
 })}</>;
}
