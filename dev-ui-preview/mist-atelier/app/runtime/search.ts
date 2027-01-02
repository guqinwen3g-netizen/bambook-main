import type {MistOrderLine,MistState} from '../../../../server/src/shared/mistWorkspace';
import {uiText} from '../../../../services/interfaceLanguage';
import type {RouteTarget} from '../nav';
import {collectHiddenTextTokens,isRiskSourceHidden,maskSupplierLocation,replaceHiddenCounterpartyNames,stripHiddenCounterpartyNames} from './riskPrivacy';
import {hiddenSideContactData} from '../pages/ConfirmationEmailPicker';
export type MistSearchRecord={view:string;id:string;group:string;label:string;hint:string;keywords:string;searchText?:string;target?:RouteTarget};
export type MistSearchOptions={canCreateDevelopment?:boolean;canReadCustomers?:boolean;canReadSuppliers?:boolean;hiddenSections?:ReadonlySet<string>};
/** Search follows the current workspace only; callers must supply canAccessView (fail-closed if missing). */
export function moduleSearchRecords(s:MistState,canAccessView:(view:string)=>boolean,options?:Pick<MistSearchOptions,'canReadCustomers'|'canReadSuppliers'|'hiddenSections'>):MistSearchRecord[]{
 if(typeof canAccessView!=='function')return [];
 const records:MistSearchRecord[]=[];
 const hidden=options?.hiddenSections;
 const isHidden=(key:string)=>Boolean(hidden?.has(key));
 // Customer master (`customers` / `market.relations`) is projected under `relations:read` (server/src/mist/access.ts:48);
 // `crm:read` (access.ts:52) only covers follow-ups. Built-in QC holds `relations:read` without `crm:read` (rolePermissionMatrix.ts:730).
 const canCustomer=(options?.canReadCustomers!==undefined?options.canReadCustomers:(canAccessView('relations')||canAccessView('crm')))&&!isHidden('relations');
 const canSupplier=(options?.canReadSuppliers!==undefined?options.canReadSuppliers:canAccessView('suppliers'))&&!isHidden('suppliers');
 const safeSup=(val:unknown)=>canSupplier&&typeof val==='string'&&val&&val!=='已隐藏'?val:'';
 const hiddenContactTerms=hiddenSideContactData(s,canCustomer,canSupplier).hiddenTerms;
 const hiddenNames=collectHiddenTextTokens(s,{canReadCustomers:canCustomer,canReadSuppliers:canSupplier},hiddenContactTerms);
 const maskText=(val:unknown)=>{
  const str=typeof val==='string'?val:'';
  return str&&hiddenNames.length?replaceHiddenCounterpartyNames(str,hiddenNames,uiText('已隐藏')):str;
 };
 const stripText=(val:unknown)=>stripHiddenCounterpartyNames(typeof val==='string'?val:'',hiddenNames,{stripPlaceholders:!canCustomer||!canSupplier});
 const safeShipmentPlace=(val:unknown)=>{
  const str=typeof val==='string'?val:'';
  if(!str)return '';
  if(!canSupplier){
   const masked=maskSupplierLocation(str,s,false);
   if(masked===uiText('已隐藏')||masked==='已隐藏')return '';
   return stripText(masked);
  }
  return stripText(str);
 };
 const orderCodeById=new Map<string,string>();
 if(canAccessView('orders')&&!isHidden('orders')){
  for(const o of s.orders||[])if(o?.id&&o.code)orderCodeById.set(o.id,o.code);
 }
 const add=(view:string,group:string,rows:ReadonlyArray<any>,label:(r:any)=>string,hint:(r:any)=>string,extra?:(r:any)=>Array<string|undefined>,hiddenKey?:string)=>{
  if(!canAccessView(view)||(hiddenKey&&isHidden(hiddenKey)))return;
  rows.forEach(r=>{
   const rawExtra=extra?extra(r):[];
   const rawParts=[r.code,r.name,r.title,canCustomer?r.customer:undefined,safeSup(r.supplier)||undefined,r.description,...rawExtra].filter(Boolean).map(v=>String(v));
   const rawLabel=label(r),rawHint=hint(r);
   const rawKeywords=rawParts.map(v=>maskText(v)).join(' ');
   const searchParts=[stripText(rawLabel),stripText(rawHint),...rawParts.map(v=>stripText(v))].filter(Boolean).join(' ');
   records.push({
    view,
    id:r.id,
    group,
    label:maskText(rawLabel),
    hint:maskText(rawHint),
    keywords:maskText(rawKeywords),
    searchText:searchParts,
   });
  });
 };
 add('products','数字档案',s.market?.products||[],r=>r.name,r=>r.sku,r=>[r.sku,r.nameEn,r.composition,r.color,r.season,...(canCustomer&&Array.isArray(r.customerCodes)?r.customerCodes.map((c:any)=>c?.code):[])],'products');
 add('suppliers','供应商',canSupplier?(s.market?.suppliers||[]):[],r=>r.name,r=>r.code,r=>[r.type,r.country,r.capabilities],'suppliers');
 add('relations','关系档案',(s.market?.relations||[]).filter(r=>(canSupplier||(!r.supplierId&&r.category!=='Supplier'))&&(canCustomer||(!r.customerId&&r.category!=='Customer'))),r=>r.name,r=>r.category,undefined,'relations');
 add('quotations','报价',s.market?.quotations||[],r=>r.code,r=>r.status,undefined,'quotations');
 add('marketing','营销活动',s.market?.campaigns||[],r=>r.name,r=>r.code,undefined,'marketing');
 add('seasons','季节',s.market?.seasons||[],r=>r.name,r=>r.code,undefined,'seasons');
 add('samples','样品',s.fulfillment?.samples||[],r=>r.name,r=>r.code,undefined,'products');
 add('qc-workbench','QC任务',s.fulfillment?.qcTasks||[],r=>r.code,r=>safeSup(r.factory),undefined,'qc');
 add('procurement','采购',s.fulfillment?.purchases||[],r=>r.code,r=>safeSup(r.supplier),r=>[r.groupCode,r.orderId?orderCodeById.get(r.orderId):undefined],'procurement');
 add('shipments','出运',s.fulfillment?.shipments||[],r=>r.code,r=>canCustomer?r.customer:'',r=>[r.booking,canCustomer?safeShipmentPlace(r.consignee):undefined,safeShipmentPlace(r.portOfLoading),safeShipmentPlace(r.portOfDischarge)],'shipments');
 add('document-center','单据',s.fulfillment?.documents||[],r=>r.title,r=>r.number,undefined,'customs');
 add('invoices','发票',s.invoices,r=>r.code,r=>canCustomer?r.customer:'',r=>[r.externalRef],'receivables');
 add('bom','BOM',s.platform?.boms||[],r=>r.name||r.code,r=>r.code||'',undefined,'bom');
 const visibleRisks=(s.platform?.risks||[])
  .filter(r=>!isRiskSourceHidden(s,r.source,{canReadCustomers:canCustomer,canReadSuppliers:canSupplier},r.signalKey));
 add('risks','风险',visibleRisks,r=>r.title,r=>r.state,undefined,'risks');
 add('claims','索赔',s.platform?.claims||[],r=>r.title||r.code,r=>r.code||'',undefined,'claims');
 return records;
}
/** 命令面板与搜索结果页共用的记录源：开发案、草稿、订单、客户 + 各模块记录，按当前账号可进入的页面与创建权限过滤。 */
export function workspaceSearchRecords(s:MistState,canAccessView:(view:string)=>boolean,options?:MistSearchOptions):MistSearchRecord[]{
 if(typeof canAccessView!=='function')return [];
 const hidden=options?.hiddenSections;
 const isHidden=(key:string)=>Boolean(hidden?.has(key));
 const canCustomer=(options?.canReadCustomers!==undefined?options.canReadCustomers:(canAccessView('relations')||canAccessView('crm')))&&!isHidden('relations');
 const canSupplier=(options?.canReadSuppliers!==undefined?options.canReadSuppliers:canAccessView('suppliers'))&&!isHidden('suppliers');
 const hiddenContactTerms=hiddenSideContactData(s,canCustomer,canSupplier).hiddenTerms;
 const hiddenNames=collectHiddenTextTokens(s,{canReadCustomers:canCustomer,canReadSuppliers:canSupplier},hiddenContactTerms);
 const maskText=(val:unknown)=>{
  const str=typeof val==='string'?val:'';
  return str&&hiddenNames.length?replaceHiddenCounterpartyNames(str,hiddenNames,uiText('已隐藏')):str;
 };
 const stripText=(val:unknown)=>stripHiddenCounterpartyNames(typeof val==='string'?val:'',hiddenNames,{stripPlaceholders:!canCustomer||!canSupplier});
 const can={
  dev:canAccessView('development')&&!isHidden('products'),
  devDraft:canAccessView('development')&&!isHidden('products')&&!!options?.canCreateDevelopment,
  orders:canAccessView('orders')&&!isHidden('orders'),
  crm:canAccessView('crm')&&canCustomer&&!isHidden('relations'),
  customer:canCustomer,
 };
 const customerCodeById=new Map<string,string>();
 const customerNameById=new Map<string,string>();
 if(can.customer){
  for(const c of s.customers||[]){
   if(!c?.id)continue;
   if(c.code)customerCodeById.set(c.id,c.code);
   if(c.name)customerNameById.set(c.id,c.name);
  }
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
  ...(can.dev?s.devs:[]).map(d=>{
   const kwParts=[d.style,...(can.customer?[d.customer,customerNameById.get(d.customerId||''),customerNameById.get(d.values?.customer||''),customerCodeById.get(d.customerId||''),customerCodeById.get(d.values?.customer||'')]:[])].filter(Boolean);
   return {view:'development/detail',id:d.id,group:'开发案',label:maskText(d.name),hint:maskText(d.code),keywords:maskText(kwParts.join(' ')),searchText:[stripText(d.name),stripText(d.code),...kwParts.map(stripText)].filter(Boolean).join(' '),target:{versionId:d.currentVersionId||undefined}};
  }),
  ...(can.devDraft?s.drafts:[]).map(d=>{
   const kwParts=[d.values.style,...(can.customer?[customerNameById.get(d.values.customer||''),customerCodeById.get(d.values.customer||''),d.values.customer]:[])].filter(Boolean);
   return {view:'development/new',id:d.id,group:'草稿',label:maskText(d.values.name||uiText('未命名开发案')),hint:'',keywords:maskText(kwParts.join(' ')),searchText:[stripText(d.values.name||uiText('未命名开发案')),...kwParts.map(stripText)].filter(Boolean).join(' ')};
  }),
  ...(can.orders?s.orders:[]).map(o=>{
   const lineTerms=(linesByOrderId.get(o.id)||[]).flatMap(line=>[line.style,line.name,line.nameEn]);
   const kwParts=[o.season,o.owner,o.governance?.contract?.poNumber,customerCodeById.get(o.customerId),...lineTerms].filter(Boolean);
   return {
    view:'orders/detail',
    id:o.id,
    group:'订单',
    label:maskText(o.code),
    hint:can.customer?maskText(o.customer):'',
    keywords:maskText(kwParts.join(' ')),
    searchText:[stripText(o.code),can.customer?stripText(o.customer):'',...kwParts.map(stripText)].filter(Boolean).join(' '),
   };
  }),
  ...(can.crm?s.customers:[]).map(c=>{
   const kwParts=[c.country,c.city,c.owner].filter(Boolean);
   return {view:'crm',id:c.id,group:'客户',label:maskText(c.name),hint:maskText(c.code),keywords:maskText(kwParts.join(' ')),searchText:[stripText(c.name),stripText(c.code),...kwParts.map(stripText)].filter(Boolean).join(' '),target:{customerId:c.id}};
  }),
  ...moduleSearchRecords(s,canAccessView,{canReadCustomers:options?.canReadCustomers,canReadSuppliers:options?.canReadSuppliers,hiddenSections:options?.hiddenSections}),
 ];
}
function matchesGroupToken(groupText:string,token:string):boolean{
 if(!groupText||!token)return false;
 if(/[^\x00-\x7f]/.test(token))return groupText.includes(token);
 // ASCII tokens match at word boundaries in translated group labels to avoid mid-word false positives (e.g. "ship" vs "Relationship records").
 return groupText.split(/[^a-z0-9]+/).some(word=>word.startsWith(token));
}
export type MistSearchHit=MistSearchRecord&{score:number};
/** 空格分词，全部命中才算结果；名称完全一致 > 名称开头 > 名称包含 > 编号/摘要 > 其他关键词。 */
export function rankSearchRecords(records:ReadonlyArray<MistSearchRecord>,query:string):MistSearchHit[]{
 const q=query.trim().toLowerCase(),tokens=q.split(/\s+/).filter(Boolean);
 if(!tokens.length)return [];
 const groupCache=new Map<string,string>();
 const groupTextFor=(group:string)=>{
  let cached=groupCache.get(group);
  if(cached===undefined){cached=uiText(group).toLowerCase();groupCache.set(group,cached);}
  return cached;
 };
 return records.flatMap(r=>{
  const label=(r.label||'').toLowerCase(),hint=(r.hint||'').toLowerCase(),groupText=groupTextFor(r.group);
  const base=r.searchText!==undefined?`${r.searchText.toLowerCase()} ${r.group.toLowerCase()}`:`${label} ${hint} ${(r.keywords||'').toLowerCase()} ${r.group.toLowerCase()}`;
  if(!tokens.every(t=>base.includes(t)||matchesGroupToken(groupText,t)))return [];
  const score=label===q?100:label.startsWith(q)?80:label.includes(q)?60:tokens.every(t=>label.includes(t))?50:hint.includes(q)?40:20;
  return [{...r,score}];
 }).sort((a,b)=>b.score-a.score||(a.label||'').localeCompare(b.label||'','zh-CN'));
}
