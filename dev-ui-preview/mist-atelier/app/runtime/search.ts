import type {MistOrderLine,MistState} from '../../../../server/src/shared/mistWorkspace';
import {uiText} from '../../../../services/interfaceLanguage';
import type {RouteTarget} from '../nav';
export type MistSearchRecord={view:string;id:string;group:string;label:string;hint:string;keywords:string;target?:RouteTarget};
/** Search follows the current workspace only; the caller applies effective view permission. */
export function moduleSearchRecords(s:MistState,canAccessView?:(view:string)=>boolean):MistSearchRecord[]{
 const records:MistSearchRecord[]=[];
 const canCrm=!canAccessView||canAccessView('crm');
 const orderCodeById=new Map<string,string>();
 if(!canAccessView||canAccessView('orders')){
  for(const o of s.orders||[])if(o?.id&&o.code)orderCodeById.set(o.id,o.code);
 }
 const add=(view:string,group:string,rows:ReadonlyArray<any>,label:(r:any)=>string,hint:(r:any)=>string,extra?:(r:any)=>Array<string|undefined>)=>{
  if(canAccessView&&!canAccessView(view))return;
  rows.forEach(r=>records.push({
   view,
   id:r.id,
   group,
   label:label(r),
   hint:hint(r),
   keywords:[r.code,r.name,r.title,canCrm?r.customer:undefined,r.supplier,r.description,...(extra?extra(r):[])].filter(Boolean).join(' '),
  }));
 };
 add('products','数字档案',s.market?.products||[],r=>r.name,r=>r.sku,r=>[r.sku,r.nameEn,r.composition,r.color,r.season,...(canCrm&&Array.isArray(r.customerCodes)?r.customerCodes.map((c:any)=>c?.code):[])]);
 add('suppliers','供应商',s.market?.suppliers||[],r=>r.name,r=>r.code,r=>[r.type,r.country,r.capabilities]);
 add('relations','关系档案',s.market?.relations||[],r=>r.name,r=>r.category);
 add('quotations','报价',s.market?.quotations||[],r=>r.code,r=>r.status);
 add('marketing','营销活动',s.market?.campaigns||[],r=>r.name,r=>r.code);
 add('seasons','季节',s.market?.seasons||[],r=>r.name,r=>r.code);
 add('samples','样品',s.fulfillment?.samples||[],r=>r.name,r=>r.code);
 add('qc-workbench','QC任务',s.fulfillment?.qcTasks||[],r=>r.code,r=>r.factory);
 add('procurement','采购',s.fulfillment?.purchases||[],r=>r.code,r=>r.supplier,r=>[r.groupCode,r.orderId?orderCodeById.get(r.orderId):undefined]);
 add('shipments','出运',s.fulfillment?.shipments||[],r=>r.code,r=>canCrm?r.customer:'',r=>[r.booking,canCrm?r.consignee:undefined,r.portOfLoading,r.portOfDischarge]);
 add('document-center','单据',s.fulfillment?.documents||[],r=>r.title,r=>r.number);
 add('invoices','发票',s.invoices,r=>r.code,r=>canCrm?r.customer:'',r=>[r.externalRef]);
 add('bom','BOM',s.platform?.boms||[],r=>r.name||r.code,r=>r.code||'');
 add('risks','风险',s.platform?.risks||[],r=>r.title,r=>r.state);
 add('claims','索赔',s.platform?.claims||[],r=>r.title||r.code,r=>r.code||'');
 return records;
}
export type MistSearchOptions={canCreateDevelopment?:boolean};
/** 命令面板与搜索结果页共用的记录源：开发案、草稿、订单、客户 + 各模块记录，按当前账号可进入的页面与创建权限过滤。 */
export function workspaceSearchRecords(s:MistState,canAccessView:(view:string)=>boolean,options?:MistSearchOptions):MistSearchRecord[]{
 const can={dev:canAccessView('development'),devDraft:canAccessView('development')&&!!options?.canCreateDevelopment,orders:canAccessView('orders'),crm:canAccessView('crm')};
 const customerCodeById=new Map<string,string>();
 if(can.orders&&can.crm){
  for(const c of s.customers||[])if(c?.id&&c.code)customerCodeById.set(c.id,c.code);
 }
 const linesByOrderId=new Map<string,MistOrderLine[]>();
 if(can.orders){
  for(const line of s.orderLines||[]){
   const list=linesByOrderId.get(line.orderId);
   if(list)list.push(line);
   else linesByOrderId.set(line.orderId,[line]);
  }
 }
 return [
  ...(can.dev?s.devs:[]).map(d=>({view:'development/detail',id:d.id,group:'开发案',label:d.name,hint:d.code,keywords:[d.style,d.customer].filter(Boolean).join(' '),target:{versionId:d.currentVersionId||undefined}})),
  ...(can.devDraft?s.drafts:[]).map(d=>({view:'development/new',id:d.id,group:'草稿',label:d.values.name||'未命名开发案',hint:'',keywords:[d.values.style,d.values.customer].filter(Boolean).join(' ')})),
  ...(can.orders?s.orders:[]).map(o=>{
   const lineTerms=(linesByOrderId.get(o.id)||[]).flatMap(line=>[line.style,line.name,line.nameEn]);
   return {
    view:'orders/detail',
    id:o.id,
    group:'订单',
    label:o.code,
    hint:o.customer,
    keywords:[o.season,o.owner,o.governance?.contract?.poNumber,customerCodeById.get(o.customerId),...lineTerms].filter(Boolean).join(' '),
   };
  }),
  ...(can.crm?s.customers:[]).map(c=>({view:'crm',id:c.id,group:'客户',label:c.name,hint:c.code,keywords:[c.country,c.city,c.owner].filter(Boolean).join(' '),target:{customerId:c.id}})),
  ...moduleSearchRecords(s,canAccessView),
 ];
}
export type MistSearchHit=MistSearchRecord&{score:number};
/** 空格分词，全部命中才算结果；名称完全一致 > 名称开头 > 名称包含 > 编号/摘要 > 其他关键词。 */
export function rankSearchRecords(records:ReadonlyArray<MistSearchRecord>,query:string):MistSearchHit[]{
 const q=query.trim().toLowerCase(),tokens=q.split(/\s+/).filter(Boolean);
 if(!tokens.length)return [];
 return records.flatMap(r=>{
  const label=(r.label||'').toLowerCase(),hint=(r.hint||'').toLowerCase(),groupText=uiText(r.group).toLowerCase(),all=`${label} ${hint} ${(r.keywords||'').toLowerCase()} ${r.group.toLowerCase()} ${groupText}`;
  if(!tokens.every(t=>all.includes(t)))return [];
  const score=label===q?100:label.startsWith(q)?80:label.includes(q)?60:hint.includes(q)?40:tokens.every(t=>label.includes(t))?50:20;
  return [{...r,score}];
 }).sort((a,b)=>b.score-a.score||a.label.localeCompare(b.label,'zh-CN'));
}
