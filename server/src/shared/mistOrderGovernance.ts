import {notifyMist} from './mistNotifications';
import { isCalendarDay, mistBusinessDate } from './mistBusinessClock';
import {assertReplacementOrder} from './mistClaimReplacement';
import {normalizeGarmentFulfillment,normalizeInternalSupply,assertInternalFabricOrderChange,GARMENT_FULFILLMENT_LABELS,CMT_INCLUDED_ITEM_LABELS,type InternalSupply} from './mistInternalFabric';
/** Formal order approval and proposed commercial changes, independent of the Mist view layer. */
import{stableJson}from'./stableJson';
import{parseOrderMainApprovalSource,type OrderMainApprovalSource}from'./mistOrderApprovalSource';
import {MistCommandError,isRecord,mistOrderOwnerIds,lineAmount,mistMoneyMinor,isActiveMistInvoice,orderDueSummary} from './mistWorkspacePure';
import type {MistContext,MistState,MistOrder,MistOrderLine,MistCommandResult} from './mistWorkspace';
import {resolveEffectiveReviewers,reviewDecision,type MistReviewTask} from './mistReview';
import {ownerChangeText,resolveMember} from './mistAccounts';
import {assertOrderLineSource,normalizeOrderLineSource} from './mistOrderSource';
import {normalizeOrderLineSampleGate,orderLineSampleGateSummary,type OrderLineSampleGate} from './mistOrderSampleGate';
import {breakdownSummary,lineQuantityFromBreakdown,type OrderLineBreakdown} from './mistOrderBreakdown';
import {CLOSE_SETTLEMENT_HINT,closureLabel,closureSource,orderLineClosures,lineShipmentFacts,normalizeTolerancePercent,toleranceRange,toleranceText,tolScaled4,type ClosableLine,type OrderLineClosure,lineShipLimit,overShipLabel,pendingOverShip,assertOrderLineOpen,type OverShipRequest} from './mistOrderClosure';
import {assertOrderChangeAllowed,createOrderChangeTasks,orderChangeImpact,orderChangeImpactDetails} from './mistOrderChangeImpact';
import {emailAccountAccessible,type EmailMessage} from './mistEmail';
import {domesticOrderContractRequiredFields,type TradeScope} from './mistDomesticTrade';
import {relationHoldReason} from './mistRelationHold';

export type OrderGovernanceInput={
 internalSupply?:InternalSupply;
 kind:'external'|'internal';poNumber:string;confirmationFileIds:string[];confirmationEmailIds?:string[];internalPurpose:string;receiver:string;
 paymentMethod:'TT'|'LC'|'OA'|'OTHER';depositPercent:number|null;paymentNote:string;incoterm:string;deliveryPlace:string;
 /** BB-ORD-5：溢装上限 % / 短装下限 %（0–10）；未填不写入，按「未约定，按足量」。 */
 overPercent?:number|null;shortPercent?:number|null;
 /** Explicit approved customer quantity basis; absence remains unknown. */
 quantityBasis?:'total'|'size';quantityBasisNote?:string;
 /** Cumulative customer cash required before any shipment, as a percentage of the order total. */
 preShipmentPercent?:number|null;
};
/** Shared submission requirements. Drafts may be saved without these fields. */
export function orderContractRequiredFields(contract: OrderGovernanceInput, tradeScope?: TradeScope): ReadonlyArray<keyof OrderGovernanceInput> {
 return domesticOrderContractRequiredFields(tradeScope, contract.kind) as ReadonlyArray<keyof OrderGovernanceInput>;
}
export function missingOrderContractFields(contract: OrderGovernanceInput, tradeScope?: TradeScope): string[] {
 const labels:Partial<Record<keyof OrderGovernanceInput,string>>={poNumber:'PO或合同号',confirmationFileIds:'客户 PO 原件或已同步确认邮件',incoterm:'合同贸易术语',deliveryPlace:tradeScope==='domestic'?'交货地点':'指定地点',paymentNote:contract.kind==='internal'?'内部交接约定':'实际付款条款',internalPurpose:'内部用途',receiver:'接收团队和负责人'};
 return orderContractRequiredFields(contract, tradeScope).filter(key=>key==='confirmationFileIds'?!contract.confirmationFileIds.length&&!(contract.confirmationEmailIds?.length):!String(contract[key]??'').trim()).map(key=>labels[key]!);
}
/** 主单首次提交审批的前置项（服务端校验与前端提示共用）：合同必填项，外部 T/T 订单另须确定出运前累计收款比例（0 有效）。 */
export function missingOrderSubmissionFields(contract: OrderGovernanceInput, replacement = false, tradeScope?: TradeScope): string[] {
 const missing=missingOrderContractFields(contract, tradeScope);
 if(contract.kind==='external'&&!replacement&&(contract.paymentMethod||'TT')==='TT'&&contract.preShipmentPercent==null)missing.push('出运前累计收款比例');
 return missing;
}
export type OrderGovernanceLine=Pick<MistOrderLine,'id'|'name'|'nameEn'|'style'|'img'|'qty'|'unit'|'price'|'due'|'note'|'fulfillmentMode'|'cmtIncludedItems'> & {sourceProductId?:string;sourceDevId?:string;sourceVersionId?:string;breakdown?:OrderLineBreakdown;sampleGate?:OrderLineSampleGate};
export type OrderGovernanceSnapshot={orderId:string;code:string;type:MistOrder['type'];customerId:string;customer:string;season:string;currency:string;due:string;orderDate?:string;contract:OrderGovernanceInput;lines:OrderGovernanceLine[]};
export type OrderGovernanceRound={id:string;kind:'initial'|'change';status:'pending'|'approved'|'rejected';requesterId:string;reviewerIds:string[];approvalSource?:OrderMainApprovalSource;submittedAt:string;snapshot:OrderGovernanceSnapshot;reason:string;decidedBy?:string;decidedName?:string;decidedAt?:string;note?:string};
export type OrderGovernanceProposal={contract:OrderGovernanceInput;orderPatch:{season:string;currency:string;due:string;orderDate?:string};lines:OrderGovernanceLine[];reason:string;status:'draft'|'pending'|'rejected'};
/** BB-ORD-7：整单取消申请与终止记录（作废 / 已取消）。 */
export type OrderCancellation={id:string;status:'pending'|'approved'|'rejected';reason:string;requesterId:string;requesterName:string;requestedAt:string;reviewerIds:string[];decidedBy?:string;decidedName?:string;decidedAt?:string;note?:string};
export type OrderTermination={kind:'void'|'cancelled';reason:string;at:string;byId:string;byName:string};
export type OrderGovernanceFields={contract:OrderGovernanceInput;status:'draft'|'pending'|'approved'|'rejected'|'void'|'cancelled';cancellation?:OrderCancellation;termination?:OrderTermination;rounds:OrderGovernanceRound[];effectiveVersion:number;approvedAt?:string;approvedBy?:string;approvedSnapshot?:OrderGovernanceSnapshot;changeDraft?:OrderGovernanceProposal};
export type OrderGovernanceCommand=
 |{type:'order.governance.saveDraft';payload:{orderId:string;input:OrderGovernanceInput;orderPatch?:Partial<Pick<MistOrder,'season'|'currency'|'due'|'orderDate'|'ownerId'>>;lines?:OrderGovernanceLine[];reason?:string}}
 |{type:'order.governance.submit';payload:{orderId:string}}
 |{type:'order.governance.decide';payload:{id:string;decision:'approved'|'rejected';note:string}}
 |{type:'order.governance.discardChange';payload:{orderId:string}}
 |{type:'order.governance.closeLine';payload:{orderId:string;lineId:string;reason:string}}
 |{type:'order.governance.requestOverShip';payload:{orderId:string;lineId:string;quantity:number;reason:string}}
 |{type:'order.governance.void';payload:{orderId:string;reason:string}}
 |{type:'order.governance.requestCancel';payload:{orderId:string;reason:string}};
type GovernedOrder=MistOrder&{governance?:OrderGovernanceFields};
function fail(message:string,code='VALIDATION'):never{throw new MistCommandError(code,message);}
function text(v:unknown,label:string,required=false,max=4000){if(typeof v!=='string'||v.length>max||required&&!v.trim())return fail(label+'未填写或格式无效');return v.trim();}
function date(v:unknown){const s=text(v,'交期',true);if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s+'T00:00:00Z'))||!isCalendarDay(s))return fail('交期格式无效');return s;}
function currency(v:unknown){const s=text(v,'币种',true).toUpperCase();return /^[A-Z]{3}$/.test(s)?s:fail('币种须为三位代码');}
function tolerance(i:Partial<OrderGovernanceInput>){const over=normalizeTolerancePercent(i.overPercent,'溢装上限'),short=normalizeTolerancePercent(i.shortPercent,'短装下限');return{...(over!==null?{overPercent:over}:{}),...(short!==null?{shortPercent:short}:{})};}
function normalize(input:Partial<OrderGovernanceInput>|undefined):OrderGovernanceInput{
 if(input!==undefined&&!isRecord(input))fail('合同资料格式无效');
 const i=input||{};if(i.quantityBasis!==undefined&&!['total','size'].includes(i.quantityBasis))fail('数量口径无效');if(i.quantityBasis)text(i.quantityBasisNote,'数量依据',true);if(i.kind!==undefined&&!['external','internal'].includes(i.kind))fail('订单用途无效');if(i.paymentMethod!==undefined&&!['TT','LC','OA','OTHER'].includes(i.paymentMethod))fail('付款方式无效');
 if(i.depositPercent!==undefined&&i.depositPercent!==null&&(typeof i.depositPercent!=='number'||!Number.isFinite(i.depositPercent)||i.depositPercent<0||i.depositPercent>100))fail('定金比例须为0至100之间的百分数');
 if(i.preShipmentPercent!==undefined&&i.preShipmentPercent!==null){if(typeof i.preShipmentPercent!=='number'||!Number.isFinite(i.preShipmentPercent)||i.preShipmentPercent<0||i.preShipmentPercent>100)fail('出运前累计收款比例须为0至100');mistMoneyMinor(i.preShipmentPercent);if((i.paymentMethod||'TT')==='TT'&&typeof i.depositPercent==='number'&&i.preShipmentPercent<i.depositPercent)fail('出运前累计收款比例不得低于定金比例');}
 if(i.confirmationFileIds!==undefined&&(!Array.isArray(i.confirmationFileIds)||i.confirmationFileIds.length>100))fail('合同附件格式无效');
 if(i.confirmationEmailIds!==undefined&&(!Array.isArray(i.confirmationEmailIds)||i.confirmationEmailIds.length>100))fail('确认邮件格式无效');
 const confirmationEmailIds=[...new Set((i.confirmationEmailIds||[]).map(id=>text(id,'邮件ID',true,200)))];
 if(confirmationEmailIds.length>20)fail('确认邮件最多关联 20 封');
 if(i.internalSupply!==undefined&&i.internalSupply!==null&&!isRecord(i.internalSupply))fail('内部面料接收方无效');
 if(i.internalSupply&&((i.kind||'external')!=='internal'||i.internalSupply.group!=='garment'||typeof i.internalSupply.receiverId!=='string'||!i.internalSupply.receiverId.trim()))fail('内部面料接收方无效');
 const markup=i.internalSupply?.markupPercent;if(markup!=null&&(typeof markup!=='number'||!Number.isFinite(markup)||markup<0||markup>100||!/^\d+(?:\.\d{1,2})?$/.test(String(markup))))fail('内部加成率须为 0–100，最多两位小数');
 return{...(i.internalSupply?{internalSupply:{group:'garment' as const,receiverId:i.internalSupply.receiverId,...(markup!=null?{markupPercent:markup}:{})}}:{}),kind:i.kind||'external',poNumber:text(i.poNumber||'','PO/合同号'),confirmationFileIds:[...new Set((i.confirmationFileIds||[]).map(id=>text(id,'附件ID',true,200)))],...(confirmationEmailIds.length?{confirmationEmailIds}:{}),internalPurpose:text(i.internalPurpose||'','内部用途'),receiver:text(i.receiver||'','接收团队或负责人'),paymentMethod:i.paymentMethod||'TT',depositPercent:i.depositPercent??null,paymentNote:text(i.paymentNote||'','付款条款'),incoterm:text(i.incoterm||'','贸易术语'),deliveryPlace:text(i.deliveryPlace||'','指定地点'),...tolerance(i),...(i.quantityBasis?{quantityBasis:i.quantityBasis,quantityBasisNote:text(i.quantityBasisNote,'数量依据',true)}:{}),...(i.preShipmentPercent!=null?{preShipmentPercent:i.preShipmentPercent}:{})};
}
export function isSyncedConfirmationEmail(root:MistState,message:EmailMessage|undefined):message is EmailMessage{
 if(!message||message.example)return false;
 const account=root.email?.accounts?.find(a=>a.id===message.accountId);
 return !!account&&!account.example&&account.connection!=='example'&&account.id!=='demo';
}
export function assertOrderConfirmationEmails(root:MistState,input:OrderGovernanceInput,context?:MistContext,existingEmailIds?:ReadonlySet<string>){
 for(const id of input.confirmationEmailIds||[]){
  const message=root.email?.messages?.find(m=>m.id===id);
  if(!message)fail('关联的确认邮件不存在');
  if(!isSyncedConfirmationEmail(root,message))fail('示例邮件不能作为订单确认依据，请关联已同步的真实客户邮件');
  if(existingEmailIds&&!existingEmailIds.has(id)){
   const account=root.email?.accounts?.find(a=>a.id===message.accountId);
   if(!account||!emailAccountAccessible(account,context?.actorId))fail('关联的确认邮件不在当前账号可见邮箱中','FORBIDDEN');
  }
 }
}
const hasOwnKey=(value:unknown,key:string)=>isRecord(value)&&Object.prototype.hasOwnProperty.call(value,key);
export function createOrderGovernance(context:MistContext,input?:Partial<OrderGovernanceInput>):OrderGovernanceFields{
 if(!context.can?.('sensitive:profit')&&hasOwnKey(input?.internalSupply,'markupPercent')&&(input!.internalSupply as Record<string,unknown>).markupPercent!==undefined){throw new MistCommandError('FORBIDDEN','无权设置内部加成率',403);}
 return{contract:normalize(input),status:'draft',rounds:[],effectiveVersion:0};
}
export function orderGovernancePermission(command:OrderGovernanceCommand){if(!['order.governance.saveDraft','order.governance.submit','order.governance.decide','order.governance.discardChange','order.governance.closeLine','order.governance.requestOverShip','order.governance.void','order.governance.requestCancel'].includes(command.type))fail('未知订单治理操作');return 'orders:write';}
function getOrder(root:MistState,id:string):GovernedOrder{return root.orders.find(o=>o.id===id)||fail('订单不存在','NOT_FOUND');}
function governance(order:GovernedOrder):OrderGovernanceFields{return order.governance||fail('订单合同与审批资料尚未初始化','PRECONDITION');}
function idsExist(root:MistState,input:OrderGovernanceInput,context?:MistContext,existingEmailIds?:ReadonlySet<string>){input.confirmationFileIds.forEach(id=>{if(!root.files.some(f=>f.id===id))fail('合同确认附件不属于本公司');});assertOrderConfirmationEmails(root,input,context,existingEmailIds);}
export function normalizeOrderLineNameEn(value:unknown):string|undefined{
 if(value===undefined)return undefined;
 if(typeof value!=='string'||value.trim().length>200)fail('英文品名格式无效（最多200字）');
 return (value as string).trim()||undefined;
}
export function normalizeOptionalOrderDate(value:unknown,label:string):string|undefined{
 if(value===undefined)return undefined;
 if(typeof value!=='string')fail(label+'格式无效');
 const s=value.trim();
 if(!s)return undefined;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s+'T00:00:00Z'))||!isCalendarDay(s))fail(label+'格式无效');
 return s;
}
export function normalizeOrderLineNote(value:unknown):string|undefined{
 if(value===undefined)return undefined;
 if(typeof value!=='string')fail('条目备注格式无效');
 const s=value.trim();
 if(s.length>300)fail('条目备注最多 300 字');
 return s||undefined;
}
function snapshotLine(line:MistOrderLine):OrderGovernanceLine{const r=line as MistOrderLine&OrderGovernanceLine;return{id:r.id,name:r.name,...(r.nameEn?{nameEn:r.nameEn}:{}),style:r.style,img:r.img,qty:r.qty,unit:r.unit,price:r.price,...(r.due?{due:r.due}:{}),...(r.note?{note:r.note}:{}),...(r.fulfillmentMode!==undefined?{fulfillmentMode:r.fulfillmentMode}:{}),...(r.cmtIncludedItems!==undefined?{cmtIncludedItems:[...r.cmtIncludedItems]}:{}),...(r.sourceProductId?{sourceProductId:r.sourceProductId}:{}),...(r.sourceDevId?{sourceDevId:r.sourceDevId}:{}),...(r.sourceVersionId?{sourceVersionId:r.sourceVersionId}:{}),...(r.breakdown?{breakdown:structuredClone(r.breakdown)}:{}),...(r.sampleGate?{sampleGate:structuredClone(r.sampleGate)}:{})};}
const CLOSE_MARK='#close:',OVER_MARK='#overship:',CANCEL_MARK='#cancel:';
function hasReservedReviewMark(id:string){return id.includes(CLOSE_MARK)||id.includes(OVER_MARK)||id.includes(CANCEL_MARK);}
function validateLines(root:MistState,order:GovernedOrder,lines:OrderGovernanceLine[]){
 if(!Array.isArray(lines)||!lines.length||lines.length>200)fail('至少需要一个订单条目');const seen=new Set<string>();
 return lines.map(input=>{if(!input||typeof input!=='object'||Array.isArray(input))fail('订单条目格式无效');const id=text(input.id,'条目ID',true,200);if(hasReservedReviewMark(id))fail('条目ID不能包含审批保留分隔符');const {breakdown:_raw,...plain}=input,fromBreakdown=lineQuantityFromBreakdown(order.type,input,`条目「${typeof input.name==='string'?input.name:id}」`),line:OrderGovernanceLine=fromBreakdown.breakdown?{...plain,qty:fromBreakdown.qty!,breakdown:fromBreakdown.breakdown}:plain;if(seen.has(id))fail('条目ID重复');seen.add(id);const existing=root.orderLines.find(l=>l.id===id);if(existing&&existing.orderId!==order.id)fail('条目不属于当前订单');if(!Number.isFinite(line.qty)||line.qty<=0)fail('条目数量须为正数');if(!Number.isFinite(line.price)||line.price<0)fail('条目单价无效');lineAmount(line.qty,line.price);const nameEn=normalizeOrderLineNameEn(line.nameEn),lineDue=normalizeOptionalOrderDate(line.due,'条目交期'),lineNote=normalizeOrderLineNote(line.note),sampleGate=normalizeOrderLineSampleGate(order.type,line.sampleGate);return{id,name:text(line.name,'品名',true),...(nameEn?{nameEn}:{}),style:text(line.style,'款号',true),unit:text(line.unit,'单位',true,40),img:line.img,qty:line.qty,price:line.price,...(lineDue?{due:lineDue}:{}),...(lineNote?{note:lineNote}:{}),...(order.type==='garment'?normalizeGarmentFulfillment(line,false):{}),...(line.sourceProductId?{sourceProductId:line.sourceProductId}:{}),...(line.sourceDevId?{sourceDevId:line.sourceDevId}:{}),...(line.sourceVersionId?{sourceVersionId:line.sourceVersionId}:{}),...(line.breakdown?{breakdown:line.breakdown}:{}),...(sampleGate?{sampleGate}:{})};});
}
/** A draft saved before closure is not permission to change the now-locked quantity when submitted or approved. */
function assertClosureQuantities(root:MistState,orderId:string,lines:OrderGovernanceLine[]){
 for(const line of root.orderLines.filter(l=>l.orderId===orderId) as ClosableLine[]){if(!line.closure||line.closure.status==='rejected')continue;const next=lines.find(l=>l.id===line.id);if(!next||next.qty!==line.qty||next.unit!==line.unit||stableJson(next.breakdown||null)!==stableJson((line as ClosableLine&{breakdown?:unknown}).breakdown||null))fail(`条目「${line.style} · ${line.name}」${line.closure.status==='closed'?'已结案':'结案审批中'}，不能再改数量`,'PRECONDITION');}
}
/** 仅当补发单条目来源与原批准订单条目完全一致时，豁免原产品已归档或原开发版本已留档阻断（仍保留存在性与归属校验）。 */
function isReplacementOriginSource(root:MistState,order:GovernedOrder,source:{sourceDevId?:string;sourceVersionId?:string;sourceProductId?:string}):boolean{
 if(!order.replacementSource)return false;
 const origin=root.orderLines.find(l=>l.id===order.replacementSource!.sourceLineId&&l.orderId===order.replacementSource!.sourceOrderId) as (MistOrderLine&OrderGovernanceLine)|undefined;
 if(!origin)return false;
 return JSON.stringify(normalizeOrderLineSource(origin))===JSON.stringify(normalizeOrderLineSource(source));
}
/** BB-ORD-2：保存草稿时校验新写入或改动过的来源；未改动的历史来源原样保留（历史订单只读兼容）。 */
function checkLineSources(root:MistState,order:GovernedOrder,lines:OrderGovernanceLine[],internal:boolean){
 const key=(v:{sourceDevId?:string;sourceVersionId?:string;sourceProductId?:string})=>JSON.stringify(normalizeOrderLineSource(v));
 return lines.map(line=>{const {sourceDevId,sourceVersionId,sourceProductId,...rest}=line,source=normalizeOrderLineSource({sourceDevId,sourceVersionId,sourceProductId}),existing=root.orderLines.find(l=>l.id===line.id&&l.orderId===order.id) as (MistOrderLine&OrderGovernanceLine)|undefined;
  if(!existing||key(existing)!==key(source))assertOrderLineSource(root,{type:order.type,customerId:order.customerId,internal,allowArchivedForReplacement:isReplacementOriginSource(root,order,source)},source,line.name);
  return {...rest,...source};});
}
function snapshot(root:MistState,order:GovernedOrder,proposal?:OrderGovernanceProposal):OrderGovernanceSnapshot{const orderDate=proposal?proposal.orderPatch.orderDate:order.orderDate;return{orderId:order.id,code:order.code,type:order.type,customerId:order.customerId,customer:order.customer,season:proposal?.orderPatch.season??order.season,currency:proposal?.orderPatch.currency??order.currency,due:proposal?.orderPatch.due??order.due,...(orderDate?{orderDate}:{}),contract:structuredClone(proposal?.contract||governance(order).contract),lines:structuredClone(proposal?.lines||root.orderLines.filter(l=>l.orderId===order.id).map(snapshotLine))};}
/** The customer id is contractual identity; its display name remains frozen only for historical presentation. */
function sameCommercialSnapshot(a:OrderGovernanceSnapshot,b:OrderGovernanceSnapshot){return stableJson({...a,customer:undefined})===stableJson({...b,customer:undefined});}
function assertOrderPurposeChangeAllowed(root:MistState,order:GovernedOrder,contract:OrderGovernanceInput){
 if(order.tradeScope==='domestic'&&contract.kind==='internal')fail('纯内销订单不能更改为内部用途');
 const previous=order.governance?.approvedSnapshot?.contract.kind||order.governance?.contract.kind;
 if(!previous||previous===contract.kind)return;
 if(root.invoices.some(invoice=>invoice.orderId===order.id&&isActiveMistInvoice(invoice))||(root.orderFunding?.assignments||[]).some(row=>row.orderId===order.id&&row.state==='active'))fail('已有销售发票或资金归属，不能更改订单用途');
}
function assertExternalCustomerActive(root:MistState,customerId:string){
 if((root.market?.relations||[]).some(r=>r.customerId===customerId&&r.status==='archived'))fail('客户已停用，不能提交或批准订单','PRECONDITION');
 const held=relationHoldReason(root,{customerId});
 if(held)fail(held,'PRECONDITION');
}
export function orderChangeIncreasesExposure(root:MistState,order:GovernedOrder,nextSnapshot:OrderGovernanceSnapshot):boolean{
 if(nextSnapshot.contract.kind!=='external')return false;
 const base=order.governance?.approvedSnapshot??snapshot(root,order);
 if(base.contract.kind!=='external')return true;
 if(nextSnapshot.currency!==base.currency)return true;
 const baseOver=typeof base.contract.overPercent==='number'&&Number.isFinite(base.contract.overPercent)?base.contract.overPercent:0;
 const nextOver=typeof nextSnapshot.contract.overPercent==='number'&&Number.isFinite(nextSnapshot.contract.overPercent)?nextSnapshot.contract.overPercent:0;
 if(nextOver>baseOver)return true;
 if(!order.replacementSource){
  const baseMethod=base.contract.paymentMethod;
  const nextMethod=nextSnapshot.contract.paymentMethod;
  const isLooserCredit=(m:OrderGovernanceInput['paymentMethod'])=>m==='OA'||m==='OTHER';
  if(!isLooserCredit(baseMethod)&&isLooserCredit(nextMethod))return true;
  if(typeof base.contract.preShipmentPercent==='number'&&Number.isFinite(base.contract.preShipmentPercent)){
   if(typeof nextSnapshot.contract.preShipmentPercent!=='number'||!Number.isFinite(nextSnapshot.contract.preShipmentPercent)||nextSnapshot.contract.preShipmentPercent<base.contract.preShipmentPercent)return true;
  }
 }
 const baseLines=new Map(base.lines.map(l=>[l.id,l]));
 let baseTotalMinor=BigInt(0);
 for(const bl of base.lines){
  baseTotalMinor+=BigInt(mistMoneyMinor(lineAmount(bl.qty,bl.price)));
 }
 let nextTotalMinor=BigInt(0);
 for(const nl of nextSnapshot.lines){
  const prev=baseLines.get(nl.id);
  if(!prev)return true;
  if(nl.unit!==prev.unit)return true;
  if(tolScaled4(nl.qty)>tolScaled4(prev.qty))return true;
  if(BigInt(mistMoneyMinor(nl.price))>BigInt(mistMoneyMinor(prev.price)))return true;
  const nlMinor=BigInt(mistMoneyMinor(lineAmount(nl.qty,nl.price)));
  const prevMinor=BigInt(mistMoneyMinor(lineAmount(prev.qty,prev.price)));
  if(nlMinor>prevMinor)return true;
  nextTotalMinor+=nlMinor;
 }
 return nextTotalMinor>baseTotalMinor;
}
function validateSubmission(root:MistState,s:OrderGovernanceSnapshot,context:MistContext,checkCustomerStatus=false){
 assertClosureQuantities(root,s.orderId,s.lines);
 if(s.type==='garment')s.lines.forEach(line=>normalizeGarmentFulfillment(line));
 const order=getOrder(root,s.orderId);assertReplacementOrder(root,order,s);assertOrderPurposeChangeAllowed(root,order,s.contract);normalizeInternalSupply(s.contract,order,context,false);assertInternalFabricOrderChange(root,order,s.lines,s.contract);
 idsExist(root,s.contract);if(!s.lines.length)fail('至少需要一个条目');date(s.due);const nextCurrency=currency(s.currency);if(order.tradeScope==='domestic'&&nextCurrency!=='CNY')fail('纯内销订单币种须为人民币（CNY）');
 if(s.orderDate!==undefined)normalizeOptionalOrderDate(s.orderDate,'下单日期');
 s.lines.forEach(line=>{if(line.due!==undefined)normalizeOptionalOrderDate(line.due,'条目交期');if(line.note!==undefined)normalizeOrderLineNote(line.note);});
 if(s.contract.kind==='external'&&(!s.customerId||!root.customers.some(c=>c.id===s.customerId)))fail('请选择实际客户');
 if(checkCustomerStatus&&s.contract.kind==='external'&&s.customerId)assertExternalCustomerActive(root,s.customerId);
 // 外部 T/T 订单的出运放行依赖出运前比例（0 有效），须在审批前确定，不能拖到出运时才被拦下。
 const missing=missingOrderSubmissionFields(s.contract,!!order.replacementSource,order.tradeScope);
 if(missing.length)fail('提交审批前请补齐：'+missing.join('、'));
 // 信用证付款：客户通常在订单确认后开证，来证由单证员在信用证台账登记与审核，不阻断订单审批。
}
function reviewers(context:MistContext,type:MistOrder['type']){const authority=context.authority as (MistContext['authority']&{orderReviewerIds?:Record<'garment'|'fabric',string[]>})|undefined;return [...new Set((authority?.orderReviewerIds?.[type]||[]).filter(id=>typeof id==='string'&&id.trim()))];}
function applySnapshot(root:MistState,order:GovernedOrder,s:OrderGovernanceSnapshot){
 const qtyScaled=s.lines.reduce((sum,l)=>sum+tolScaled4(l.qty),BigInt(0));
 const amountMinor=s.lines.reduce((sum,l)=>sum+BigInt(mistMoneyMinor(lineAmount(l.qty,l.price))),BigInt(0));
 if(amountMinor>BigInt(Number.MAX_SAFE_INTEGER))fail('订单金额超出安全范围');
 const prior=root.orderLines.filter(l=>l.orderId===order.id);root.orderLines=root.orderLines.filter(l=>l.orderId!==order.id).concat(s.lines.map(l=>{const next={...prior.find(p=>p.id===l.id),...l,orderId:order.id,made:prior.find(p=>p.id===l.id)?.made||0,qc:prior.find(p=>p.id===l.id)?.qc||0} as MistOrderLine&OrderGovernanceLine;if(!l.nameEn)delete next.nameEn;if(!l.due)delete next.due;if(!l.note)delete next.note;if(!l.breakdown)delete next.breakdown;if(!l.sampleGate)delete next.sampleGate;if(l.fulfillmentMode===undefined)delete next.fulfillmentMode;if(l.cmtIncludedItems===undefined)delete next.cmtIncludedItems;return next;}));
 order.season=s.season;order.currency=s.currency;order.due=s.due;if(s.orderDate)order.orderDate=s.orderDate;else delete order.orderDate;order.lines=s.lines.length;
 order.qty=Number(qtyScaled)/10000;order.amount=Number(amountMinor)/100;
}
function event(root:MistState,c:MistContext,order:GovernedOrder,message:string){root.events.unshift({id:c.id(),entityType:'order',entityId:order.id,actor:c.actorName,at:c.now,text:message,fileIds:[]});}
export function assertOrderApproved(root:MistState,orderId:string){const order=getOrder(root,orderId);assertOrderNotTerminated(order);if(order.governance?.status!=='approved'||!order.governance.approvedSnapshot)fail('订单主单尚未批准，不能进入采购或履约','PRECONDITION');if(!sameCommercialSnapshot(snapshot(root,order),order.governance.approvedSnapshot))fail('订单生效内容与批准快照不一致，不能进入履约','PRECONDITION');return order;}
function reviewLine(snapshot:OrderGovernanceSnapshot,line:OrderGovernanceLine):string{
 const parts=[snapshot.contract.kind==='internal'&&!line.price?`${line.qty} ${line.unit} · 未定价`:`${line.qty} ${line.unit} × ${line.price} ${snapshot.currency}`];
 if(line.nameEn)parts.push('英文品名 '+line.nameEn);
 if(line.due)parts.push('交期 '+line.due);
 if(line.note)parts.push('备注 '+line.note);
 if(line.breakdown)parts.push(breakdownSummary(line.breakdown,line.unit));
 if(snapshot.type==='garment'){
  parts.push(line.fulfillmentMode?GARMENT_FULFILLMENT_LABELS[line.fulfillmentMode]:'履约模式未记录');
  parts.push('CMT 包含：'+(line.cmtIncludedItems===undefined?'未记录':line.cmtIncludedItems.length?line.cmtIncludedItems.map(item=>CMT_INCLUDED_ITEM_LABELS[item]).join('、'):'无'));
 }
 if(line.sampleGate)parts.push('样品要求：'+orderLineSampleGateSummary(snapshot.type,line.sampleGate));
 return parts.join('；');
}
/** Review the submitted lines, never a live order amount or a later change. */
function reviewAmount(snapshot:OrderGovernanceSnapshot):string{
 try{
  if(!snapshot.lines.length)return '金额待核对';
  const minor=snapshot.lines.reduce((sum,line)=>sum+BigInt(mistMoneyMinor(lineAmount(line.qty,line.price))),BigInt(0));
  if(snapshot.contract.kind==='internal'&&snapshot.lines.every(line=>line.price===0))return '未定价';
  return `${snapshot.currency} ${(minor/BigInt(100)).toLocaleString('en-US')}.${String(minor%BigInt(100)).padStart(2,'0')}`;
 }catch(error){
  if(error instanceof MistCommandError)return '金额待核对';
  throw error;
 }
}
function confirmationEmailSummary(root:MistState,id:string):string{
 const message=root.email?.messages?.find(m=>m.id===id);
 if(!message)return '已关联确认邮件（当前不可查看）';
 const from=message.from?.name&&message.from?.address?`${message.from.name} <${message.from.address}>`:(message.from?.name||message.from?.address||'未知发件人');
 const rawAt=(message.at||'').trim();
 const day=/^\d{4}-\d{2}-\d{2}$/.test(rawAt)?rawAt:(rawAt&&Number.isFinite(Date.parse(rawAt))?mistBusinessDate(new Date(rawAt)):rawAt.slice(0,10));
 return [message.subject||'（无主题）',from,day].filter(Boolean).join(' · ');
}
export function getOrderGovernanceReviews(root:MistState):MistReviewTask[]{
 const tasks=root.orders.flatMap(source=>{
  const order=source as GovernedOrder;
  return(order.governance?.rounds||[]).map((round,index)=>{
   const snapshot=round.snapshot,contract=snapshot.contract,internal=contract.kind==='internal',replacement=!!order.replacementSource;
   const sourceCase=replacement?root.platform?.claims.find(claim=>claim.id===order.replacementSource!.claimId):undefined;
   const confirmationEmails=contract.confirmationEmailIds||[];
   return{id:'order:'+round.id,roundNumber:index+1,kind:'order' as const,entityId:order.id,title:order.code+(round.kind==='change'?' 订单变更审批':' 订单主单审批'),requesterId:round.requesterId,reviewerIds:round.reviewerIds,status:round.status,submittedAt:round.submittedAt,decision:reviewDecision(round.decidedName,round.decidedAt,round.note),requiredPermission:'orders:write',target:{view:'orders/detail',id:order.id},fileIds:contract.confirmationFileIds,details:[
    {label:'订单用途',value:replacement?'换货补发':internal?'内部用途订单':'外部客户订单'},
    ...(sourceCase?[{label:'来源案件',value:sourceCase.code}]:[]),
    {label:internal?'接收负责人':'客户',value:internal?contract.receiver:snapshot.customer},
    {label:internal?'内部用途':'合同',value:internal?contract.internalPurpose:contract.poNumber},
    ...(confirmationEmails.length?confirmationEmails.map((id,i)=>({label:confirmationEmails.length>1?`确认邮件 ${i+1}`:'确认邮件',value:confirmationEmailSummary(root,id)})):[]),
    ...(!replacement?[{label:internal?'内部预算':'合同金额',value:reviewAmount(snapshot)}]:[]),
    ...(internal?[{label:'交接约定',value:contract.paymentNote}]:replacement?[{label:'客户收款',value:'无需收款'}]:[{label:'付款',value:(contract.paymentMethod==='OTHER'?'其他':contract.paymentMethod)+' · '+contract.paymentNote},...(contract.paymentMethod==='TT'?[{label:'出运前累计收款',value:contract.preShipmentPercent==null?'待核对':contract.preShipmentPercent+'%'}]:[])]),
    ...(snapshot.orderDate?[{label:'下单日期',value:snapshot.orderDate}]:[]),
    {label:'交期',value:orderDueSummary(snapshot,snapshot.lines)},{label:internal?'交付方式 / 地点':'贸易条件',value:internal?[contract.incoterm,contract.deliveryPlace].filter(Boolean).join(' / '):contract.incoterm+' '+contract.deliveryPlace},{label:'溢短装',value:replacement?'按批准数量':toleranceText(contract)},...(snapshot.type==='garment'?[{label:'数量口径',value:contract.quantityBasis==='size'?'按尺码':contract.quantityBasis==='total'?'按总量':'待核对'},{label:'数量依据',value:contract.quantityBasisNote||'待核对'}]:[]),
    ...(round.reason?[{label:'变更原因',value:round.reason}]:[]),...(round.kind==='change'&&round.status==='pending'?orderChangeImpactDetails(orderChangeImpact(root,order,snapshot.lines)):[]),
    ...snapshot.lines.map(line=>({label:line.style+' · '+line.name,value:reviewLine(snapshot,line)})),
   ]};
  });
 });
 return[...tasks,...closureReviews(root),...overShipReviews(root),...cancelReviews(root)];
}
export function applyOrderGovernanceCommand(root:MistState,command:OrderGovernanceCommand,context:MistContext):MistCommandResult{
 if(!command||typeof command.type!=='string'||!isRecord(command.payload))fail('操作格式无效');
 if(command.type==='order.governance.decide'&&(typeof command.payload.id!=='string'||!command.payload.id.trim()))fail('订单审批标识无效');
 if(command.type==='order.governance.decide'){
  const decisionId=command.payload.id;
  if(!root.orders.some(o=>o.id===decisionId)){
   const matched=matchReviewDecisionEntity(root,decisionId);
   if(matched){
    if(matched.mark===CLOSE_MARK)return decideClosure(root,command.payload,context);
    if(matched.mark===OVER_MARK)return decideOverShip(root,command.payload,context);
    return decideCancel(root,command.payload,context);
   }
   const closeAt=decisionId.lastIndexOf(CLOSE_MARK),overAt=decisionId.lastIndexOf(OVER_MARK),cancelAt=decisionId.lastIndexOf(CANCEL_MARK);
   const lastAt=Math.max(closeAt,overAt,cancelAt);
   if(lastAt>=0){
    if(lastAt===closeAt)return decideClosure(root,command.payload,context);
    if(lastAt===overAt)return decideOverShip(root,command.payload,context);
    return decideCancel(root,command.payload,context);
   }
  }
 }
 if(command.type==='order.governance.closeLine')return closeLine(root,command.payload,context);
 if(command.type==='order.governance.requestOverShip'&&getOrder(root,command.payload.orderId).replacementSource)fail('补发数量按批准处置执行，不能另增溢装');
 if(command.type==='order.governance.requestOverShip')return requestOverShip(root,command.payload,context);
 if(command.type==='order.governance.void')return voidOrder(root,command.payload,context);
 if(command.type==='order.governance.requestCancel')return requestCancel(root,command.payload,context);
 if(command.type==='order.governance.saveDraft'&&!isRecord(command.payload.input))fail('合同资料格式无效');
 if(command.type==='order.governance.saveDraft'&&command.payload.orderPatch!==undefined&&!isRecord(command.payload.orderPatch))fail('订单修改资料格式无效');
 const id=command.type==='order.governance.decide'?command.payload.id:command.payload.orderId,order=getOrder(root,id);const initialGov=!order.governance&&command.type==='order.governance.saveDraft'?createOrderGovernance(context):undefined;const g=initialGov??governance(order);orderGovernancePermission(command);assertOrderWritable(order);
 if(command.type==='order.governance.saveDraft'){
  if(g.status==='pending'||g.changeDraft?.status==='pending')fail('审批中订单内容已锁定');const p=command.payload;
  const canEditMarkup=Boolean(context.can?.('sensitive:profit'));
  const baseContract=g.status==='approved'&&g.changeDraft?g.changeDraft.contract:g.contract;
  const existingMarkup=baseContract.internalSupply?.markupPercent;
  let effectiveInput:OrderGovernanceInput=p.input;
  if(!canEditMarkup){
   const rawSupply=isRecord(p.input.internalSupply)?p.input.internalSupply:undefined;
   if(rawSupply&&hasOwnKey(rawSupply,'markupPercent')&&rawSupply.markupPercent!==undefined)throw new MistCommandError('FORBIDDEN','无权修改内部加成率',403);
   if(existingMarkup!=null&&!rawSupply)throw new MistCommandError('FORBIDDEN','当前订单已配置内部加成率，无权取消内部供料',403);
   if(existingMarkup!=null&&rawSupply)effectiveInput={...p.input,internalSupply:{...rawSupply,markupPercent:existingMarkup} as OrderGovernanceInput['internalSupply']};
  }
  if((p.orderPatch as Record<string,unknown>|undefined)?.owner!==undefined)fail('负责人须按账号选择');
  if(g.status==='approved'&&p.orderPatch?.ownerId!==undefined&&p.orderPatch.ownerId!==order.ownerId)fail('已批准订单不能在变更草稿中直接修改负责人，请使用独立的负责人变更操作','PRECONDITION');
  const contract=normalizeInternalSupply(normalize(effectiveInput),{type:order.type,ownerId:g.status==='approved'?order.ownerId:(p.orderPatch?.ownerId??order.ownerId)},context);assertOrderPurposeChangeAllowed(root,order,contract);const existingEmailIds=new Set([...(g.contract.confirmationEmailIds||[]),...(g.changeDraft?.contract.confirmationEmailIds||[])]);idsExist(root,contract,context,existingEmailIds);
  const nextOrderDate=p.orderPatch&&'orderDate' in p.orderPatch?normalizeOptionalOrderDate(p.orderPatch.orderDate,'下单日期'):order.orderDate;
  const orderPatch={season:p.orderPatch?.season===undefined?order.season:text(p.orderPatch.season,'季节'),currency:p.orderPatch?.currency===undefined?order.currency:currency(p.orderPatch.currency),due:p.orderPatch?.due===undefined?order.due:date(p.orderPatch.due),...(nextOrderDate?{orderDate:nextOrderDate}:{})};
  if(order.tradeScope==='domestic'&&orderPatch.currency!=='CNY')fail('纯内销订单币种须为人民币（CNY）');
  const lines=checkLineSources(root,order,validateLines(root,order,p.lines||root.orderLines.filter(l=>l.orderId===id).map(snapshotLine)),contract.kind==='internal');
  assertReplacementOrder(root,order,{contract,lines,currency:orderPatch.currency});
  assertInternalFabricOrderChange(root,order,lines,contract);
  const draftAmountMinor=lines.reduce((sum,l)=>sum+BigInt(mistMoneyMinor(lineAmount(l.qty,l.price))),BigInt(0));
  if(draftAmountMinor>BigInt(Number.MAX_SAFE_INTEGER))fail('订单金额超出安全范围');
  const nextOwner=g.status!=='approved'&&p.orderPatch?.ownerId!==undefined&&p.orderPatch.ownerId!==order.ownerId?resolveMember(context,p.orderPatch.ownerId,'订单负责人'):undefined;
  if(initialGov&&!order.governance)order.governance=initialGov;
  if(g.status==='approved'){
   const reason=text(p.reason||'','变更原因',true);
   // BB-ORD-4：已有履约事实时允许改数量/单价/交期/新增条目，但守住下限、不删有事实的条目、有票/收款/归属/有效信用证不改币种或非信用证付款方式
   assertOrderChangeAllowed(root,order,lines,orderPatch.currency,contract.paymentMethod);
   assertClosureQuantities(root,id,lines);
   g.changeDraft={contract,orderPatch,lines,reason,status:'draft'};event(root,context,order,'保存订单变更草稿，原批准内容继续生效');
  }else{g.contract=contract;g.status='draft';const base=snapshot(root,order);delete base.orderDate;applySnapshot(root,order,{...base,...orderPatch,contract,lines});order.state='订单草稿';order.tone='neutral';event(root,context,order,'保存订单合同草稿');
   if(nextOwner){event(root,context,order,ownerChangeText('负责人',order.owner,nextOwner.name));order.owner=nextOwner.name;order.ownerId=nextOwner.id;notifyMist(root,context,{title:order.code+' 负责人已变更',detail:context.actorName,target:{view:'orders/detail',id:order.id}},[nextOwner.id]);}}
  order.updatedAt=context.now;return{id,orderId:id};
 }
 if(command.type==='order.governance.discardChange'){if(g.changeDraft?.status==='pending')fail('审批中的变更不能直接删除');delete g.changeDraft;event(root,context,order,'放弃尚未生效的变更草稿');return{id,orderId:id};}
 if(command.type==='order.governance.submit'){
  if(g.status==='pending'||g.changeDraft?.status==='pending')fail('订单已有待处理审批');if(g.status==='rejected'||g.changeDraft?.status==='rejected')fail('请先修订退回内容并保存草稿，再重新提交');if(g.status==='approved'&&!g.changeDraft)fail('订单已批准，请先建立变更草稿');
  const proposal=g.status==='approved'?g.changeDraft:undefined,s=snapshot(root,order,proposal);
  const checkCustomerStatus=!proposal||orderChangeIncreasesExposure(root,order,s);
  validateSubmission(root,s,context,checkCustomerStatus);
  // BB-ORD-2：主单提交审批时再核一次全部条目来源仍有效（版本未撤销认可 / 未归档，产品档案仍有效）
  if(proposal)assertOrderChangeAllowed(root,order,s.lines,s.currency,s.contract.paymentMethod);
  if(!proposal)for(const line of s.lines)assertOrderLineSource(root,{type:order.type,customerId:order.customerId,internal:s.contract.kind==='internal',allowArchivedForReplacement:isReplacementOriginSource(root,order,line)},line,line.name);const eligible=reviewers(context,order.type);if(!context.actorId||!eligible.length)fail('尚未配置当前业务域的有效订单审批负责人','PRECONDITION');
  const suppliedSource=context.authority?.orderMainApprovalSources?.[order.type],source=suppliedSource===undefined?undefined:parseOrderMainApprovalSource(suppliedSource,{requesterId:context.actorId,businessLine:order.type});
  if(suppliedSource!==undefined&&!source)fail('订单审批归属不可核验','PRECONDITION');
  if(g.rounds.length>=200)fail('单张订单审批轮次已达上限（最多 200 轮），请联系管理员处理','LIMIT_EXCEEDED');
  const round:OrderGovernanceRound={id:context.id(),kind:proposal?'change':'initial',status:'pending',requesterId:context.actorId,reviewerIds:eligible,...(source?{approvalSource:structuredClone(source)}:{}),submittedAt:context.now,snapshot:s,reason:proposal?.reason||''};g.rounds.push(round);if(proposal)proposal.status='pending';else{g.status='pending';order.state='待主单审批';order.tone='warn';}
  root.tasks.unshift({id:context.id(),title:(proposal?'跟进订单变更审批 ':'跟进订单主单审批 ')+order.code,due:order.due,done:false,kind:'order-approval',target:{view:'orders/detail',id},assigneeIds:[context.actorId]});event(root,context,order,proposal?'提交订单变更审批':'提交订单主单审批');order.updatedAt=context.now;return{id,orderId:id,reviewId:'order:'+round.id};
 }
 if(command.type!=='order.governance.decide')fail('未知订单治理操作');
 const round=[...g.rounds].reverse().find(r=>r.status==='pending');if(!round)fail('没有待决定的订单审批');
 const effective=resolveEffectiveReviewers(round!.reviewerIds,reviewers(context,order.type),{fallbackExcludedIds:[round!.requesterId]});
 if(!context.actorId||!effective.reviewerIds.includes(context.actorId))fail('当前账号不在本次及当前有效审批名单','FORBIDDEN');
 const p=command.payload;if(!['approved','rejected'].includes(p.decision))fail('审批决定无效');const note=text(p.note,'审批意见',true);
 if(!sameCommercialSnapshot(snapshot(root,order,round!.kind==='change'?g.changeDraft:undefined),round!.snapshot))fail('订单内容与提交快照不一致，请重新提交','CONFLICT');
 if(p.decision==='approved'){const checkCustomerStatus=round!.kind==='initial'||orderChangeIncreasesExposure(root,order,round!.snapshot);validateSubmission(root,round!.snapshot,context,checkCustomerStatus);const before=root.orderLines.filter(l=>l.orderId===id).map(snapshotLine),beforeDue=order.due;if(round!.kind==='change')assertOrderChangeAllowed(root,order,round!.snapshot.lines,round!.snapshot.currency,round!.snapshot.contract.paymentMethod);applySnapshot(root,order,round!.snapshot);if(round!.kind==='change')createOrderChangeTasks(root,context,order,before,round!.snapshot.lines,beforeDue);g.contract=structuredClone(round!.snapshot.contract);g.status='approved';g.effectiveVersion++;g.approvedAt=context.now;g.approvedBy=context.actorId;g.approvedSnapshot=structuredClone(round!.snapshot);delete g.changeDraft;if(round!.kind==='initial'){order.state='已批准待履约';order.tone='ok';}}
 else if(round!.kind==='change'){if(g.changeDraft)g.changeDraft.status='rejected';}else{g.status='rejected';order.state='主单已退回';order.tone='bad';}
 if(effective.fallbackActive&&!round!.reviewerIds.includes(context.actorId))round!.reviewerIds=[...round!.reviewerIds,context.actorId];
 const isChangeRound=round!.kind==='change',approvalWord=p.decision==='approved'?'通过':'退回';
 round!.status=p.decision;round!.decidedBy=context.actorId;round!.decidedName=context.actorName;round!.decidedAt=context.now;round!.note=note;root.tasks.filter(t=>t.kind==='order-approval'&&t.target.id===id).forEach(t=>t.done=true);event(root,context,order,(isChangeRound?'订单变更审批':'订单审批')+approvalWord+'：'+note);notifyMist(root,context,{title:order.code+(isChangeRound?' 变更审批':' 主单审批')+approvalWord,detail:note,target:{view:'orders/detail',id}},[round!.requesterId]);order.updatedAt=context.now;return{id,orderId:id};
}
function splitReviewEntity(id:string,mark:string,label:string):[string,string]{
 const index=id.lastIndexOf(mark);
 if(index<=0||index+mark.length>=id.length)fail(label+'审批标识无效');
 return[id.slice(0,index),id.slice(index+mark.length)];
}
function matchReviewDecisionEntity(root:MistState,id:string):{mark:typeof CLOSE_MARK|typeof OVER_MARK|typeof CANCEL_MARK;orderId:string;entityId:string}|null{
 const marks=[CLOSE_MARK,OVER_MARK,CANCEL_MARK] as const;
 const matched=root.orders
  .flatMap(o=>marks.filter(mark=>id.startsWith(o.id+mark)).map(mark=>({mark,orderId:o.id,entityId:id.slice(o.id.length+mark.length)})))
  .sort((a,b)=>b.orderId.length-a.orderId.length)[0];
 return matched&&matched.entityId?matched:null;
}
function resolveReviewEntity(root:MistState,id:string,mark:string,label:string):[string,string]{
 const matched=root.orders
  .filter(o=>id.startsWith(o.id+mark))
  .sort((a,b)=>b.id.length-a.id.length)[0];
 if(matched){
  const entityId=id.slice(matched.id.length+mark.length);
  if(!entityId)fail(label+'审批标识无效');
  return[matched.id,entityId];
 }
 return splitReviewEntity(id,mark,label);
}
const OVER_SHIP_SCALE4=BigInt(10000);
const OVER_SHIP_MAX_SCALED4=BigInt(999999999)*OVER_SHIP_SCALE4;
function parseOverShipQtyScaled4(value:unknown):bigint{
 if(typeof value!=='number'&&typeof value!=='string')fail('拟出数量须为正数，最多四位小数且不超过 999999999');
 if(typeof value==='string'&&!value.trim())fail('拟出数量须为正数，最多四位小数且不超过 999999999');
 const num=Number(value);
 if(!Number.isFinite(num)||num<=0)fail('拟出数量须为正数');
 const s=typeof value==='string'?value.trim():String(num);
 if(!/^\d{1,9}(\.\d{1,4})?$/.test(s))fail('拟出数量须为正数，最多四位小数且不超过 999999999');
 const [whole,frac='']=s.split('.');
 const scaled=BigInt(whole)*OVER_SHIP_SCALE4+BigInt(frac.padEnd(4,'0'));
 if(scaled<=BigInt(0)||scaled>OVER_SHIP_MAX_SCALED4)fail('拟出数量须为正数，最多四位小数且不超过 999999999');
 return scaled;
}
/* ── BB-ORD-5：条目按实际结案 ── */
export const closureReviewEntity=(orderId:string,lineId:string)=>orderId+CLOSE_MARK+lineId;
function closableLine(root:MistState,order:GovernedOrder,lineId:string){const line=root.orderLines.find(l=>l.id===lineId&&l.orderId===order.id) as ClosableLine|undefined;return line||fail('条目不存在','NOT_FOUND');}
function activeLineShippingPlans(root:MistState,lineId:string){return (root.fulfillment?.shippingPlans||[]).filter(plan=>plan.state==='planned'&&Array.isArray(plan.lines)&&plan.lines.some(l=>l.lineId===lineId));}
function closeLine(root:MistState,p:{orderId:string;lineId:string;reason:string},context:MistContext):MistCommandResult{
 const order=getOrder(root,p.orderId),g=governance(order),line=closableLine(root,order,p.lineId);assertOrderWritable(order);
 if(g.status!=='approved')fail('订单主单尚未批准，不能结案','PRECONDITION');if(g.changeDraft?.status==='pending')fail('订单有待审批的变更，请先处理变更审批','PRECONDITION');
 if(line.closure?.status==='closed')fail('条目已结案','PRECONDITION');if(line.closure?.status==='pending')fail('条目已有待审批的结案申请','PRECONDITION');
 if(pendingOverShip(line))fail('该条目有待审批的超量出运申请，请先处理超量审批后再结案','PRECONDITION');
 const reason=text(p.reason,'结案原因',true,500),facts=lineShipmentFacts(root,line.id);
 if(order.replacementSource&&Math.round(facts.departed*10000)!==Math.round(line.qty*10000))fail('补发货物尚未发齐，不能结案','PRECONDITION');
 if(facts.open.length)fail(`该条目还有未离港的有效出运（${facts.open.map(s=>s.code).join('、')}），须先离港或取消后再结案`,'PRECONDITION');
 const activePlans=activeLineShippingPlans(root,line.id);
 if(activePlans.length)fail(`该条目还有活跃出运计划（${activePlans.map(s=>s.code).join('、')}），请先从对应出运计划移出或取消后再按实际结案`,'PRECONDITION');
 const range=toleranceRange(line.qty,g.contract),within=facts.departed>=range.min&&facts.departed<=range.max;
 const breakdown=(line as ClosableLine&{breakdown?:OrderLineBreakdown}).breakdown;
 const closure:OrderLineClosure={id:context.id(),status:within?'closed':'pending',quantity:facts.departed,ordered:line.qty,min:range.min,max:range.max,reason,requesterId:context.actorId||'',requesterName:context.actorName,requestedAt:context.now,reviewerIds:[],source:{orderId:order.id,lineId:line.id,orderCode:order.code,poNumber:g.contract.poNumber,style:line.style,name:line.name,unit:line.unit,...(breakdown?{breakdown:structuredClone(breakdown)}:{}),tolerance:{overPercent:g.contract.overPercent??null,shortPercent:g.contract.shortPercent??null}}};
 if(!within){
  if(line.closure?.status==='rejected'&&!line.closureHistory?.some(c=>c.id===line.closure!.id)&&(line.closureHistory?.length||0)>=50)fail('单条目结案审批重提次数已达上限（最多 50 次），请联系管理员处理','LIMIT_EXCEEDED');
  const eligible=reviewers(context,order.type).filter(id=>id!==context.actorId);if(!context.actorId||!eligible.length)fail('超出允许溢短装范围须审批，但尚未配置除申请人外的订单审批负责人','PRECONDITION');closure.reviewerIds=eligible;
 }
 else{closure.decidedBy=context.actorId;closure.decidedName=context.actorName;closure.decidedAt=context.now;}
 if(line.closure?.status==='rejected'&&!line.closureHistory?.some(c=>c.id===line.closure!.id))line.closureHistory=[...(line.closureHistory||[]),structuredClone(line.closure)];
 line.closure=closure;event(root,context,order,(within?'条目按实际结案：':'提交条目结案审批：')+`${line.style} 实际 ${facts.departed} / 订单 ${line.qty} ${line.unit}（允许 ${range.min}–${range.max}），${reason}；${CLOSE_SETTLEMENT_HINT}`);order.updatedAt=context.now;
 return{id:order.id,orderId:order.id,lineId:line.id,closure:closure.status,...(within?{}:{reviewId:'order-close:'+closure.id})};
}
function decideClosure(root:MistState,p:{id:string;decision:'approved'|'rejected';note:string},context:MistContext):MistCommandResult{
 const [orderId,lineId]=resolveReviewEntity(root,p.id,CLOSE_MARK,'结案'),order=getOrder(root,orderId),line=closableLine(root,order,lineId),c=line.closure;
 assertOrderWritable(order);
 if(!c||c.status!=='pending')fail('没有待决定的结案申请');
 if(!context.actorId||context.actorId===c!.requesterId)fail('申请人不能审批自己的结案申请','FORBIDDEN');
 const effective=resolveEffectiveReviewers(c!.reviewerIds,reviewers(context,order.type),{excludedIds:[c!.requesterId]});
 if(!effective.reviewerIds.includes(context.actorId))fail('当前账号不在本次及当前有效审批名单','FORBIDDEN');
 if(!['approved','rejected'].includes(p.decision))fail('审批决定无效');const note=text(p.note,'审批意见',true);
 const facts=lineShipmentFacts(root,line.id);const g=governance(order);if(p.decision==='approved'&&g.status!=='approved')fail('订单主单未处于已批准状态，不能通过结案','PRECONDITION');if(p.decision==='approved'&&g.changeDraft?.status==='pending')fail('订单有待审批的变更，请先处理变更审批','PRECONDITION');if(p.decision==='approved'&&pendingOverShip(line))fail('该条目有待审批的超量出运申请，请先处理超量审批后再结案','PRECONDITION');if(p.decision==='approved'&&Math.round(line.qty*10000)!==Math.round(c!.ordered*10000))fail('订单条目数量在结案申请后已变更，请退回后重新申请结案','CONFLICT');if(order.replacementSource&&p.decision==='approved'&&Math.round(facts.departed*10000)!==Math.round(line.qty*10000))fail('补发货物尚未发齐，不能结案','PRECONDITION');const activePlans=activeLineShippingPlans(root,line.id);if(p.decision==='approved'&&activePlans.length)fail(`该条目还有活跃出运计划（${activePlans.map(s=>s.code).join('、')}），请先从对应出运计划移出或取消后再按实际结案`,'PRECONDITION');if(p.decision==='approved'&&(facts.open.length||facts.departed!==c!.quantity))fail('条目出运事实已变化，请退回后重新申请结案','CONFLICT');
 if(effective.fallbackActive&&!c!.reviewerIds.includes(context.actorId))c!.reviewerIds=[...c!.reviewerIds,context.actorId];
 c!.status=p.decision==='approved'?'closed':'rejected';c!.decidedBy=context.actorId;c!.decidedName=context.actorName;c!.decidedAt=context.now;c!.note=note;
 event(root,context,order,`条目结案审批${p.decision==='approved'?'通过':'退回'}：${line.style}，${note}`);notifyMist(root,context,{title:`${order.code} · ${line.style} 结案审批${p.decision==='approved'?'通过':'退回'}`,detail:note,target:{view:'orders/detail',id:order.id}},[c!.requesterId]);order.updatedAt=context.now;
 return{id:order.id,orderId:order.id,lineId:line.id,closure:c!.status};
}
function closureReviews(root:MistState):MistReviewTask[]{
 return (root.orderLines as ClosableLine[]).flatMap(line=>orderLineClosures(line).filter(c=>c.reviewerIds.length).map(c=>{const source=closureSource(line,c),unit=source?' '+source.unit:'';
  return{id:'order-close:'+c.id,kind:'order' as const,entityId:closureReviewEntity(line.orderId,line.id),title:`${source?.orderCode||root.orders.find(o=>o.id===line.orderId)?.code||''} 条目结案审批${source?' · '+source.style:''}`,requesterId:c.requesterId,reviewerIds:c.reviewerIds,status:c.status==='pending'?'pending':c.status==='closed'?'approved':'rejected',submittedAt:c.requestedAt,decision:reviewDecision(c.decidedName,c.decidedAt,c.note),requiredPermission:'orders:write',target:{view:'orders/detail',id:line.orderId},
   details:[...(source?[{label:'条目',value:`${source.style} · ${source.name}`},{label:'合同',value:source.poNumber},{label:'溢短装',value:toleranceText(source.tolerance)},...(source.breakdown?[{label:'规格 / 分色分码',value:breakdownSummary(source.breakdown,source.unit)}]:[])]:[{label:'原申请资料',value:'未留存'}]),{label:'订单数量',value:`${c.ordered}${unit}`},{label:'允许范围',value:`${c.min}–${c.max}${unit}`},{label:'实际离港（结案数量）',value:`${c.quantity}${unit}`},{label:'差异',value:`${Math.round((c.quantity-c.ordered)*10000)/10000}${unit}`},{label:'结案原因',value:c.reason},{label:'申请人',value:c.requesterName},{label:'结算',value:CLOSE_SETTLEMENT_HINT},{label:'状态',value:closureLabel(c)}]};}));
}

/* ── BB-ORD-6：超量出运申请 ── */
export const overShipReviewEntity=(orderId:string,requestId:string)=>orderId+OVER_MARK+requestId;
function requestOverShip(root:MistState,p:{orderId:string;lineId:string;quantity:number;reason:string},context:MistContext):MistCommandResult{
 const order=getOrder(root,p.orderId),g=governance(order),line=closableLine(root,order,p.lineId);
 assertOrderWritable(order);if(g.status!=='approved')fail('订单主单尚未批准，不能申请超量出运','PRECONDITION');if(g.contract.kind==='external'&&order.customerId)assertExternalCustomerActive(root,order.customerId);assertOrderLineOpen(line);
 if(pendingOverShip(line))fail('该条目已有待审批的超量出运申请','PRECONDITION');
 const quantityScaled=parseOverShipQtyScaled4(p.quantity);
 const reason=text(p.reason,'超量原因',true,500),limit=lineShipLimit(line,g.contract);
 const limitScaled=tolScaled4(limit.limit),maxScaled=tolScaled4(limit.max);
 if(quantityScaled<=limitScaled)fail(`拟出数量未超出当前可出上限 ${limit.limit}，无需申请`);
 const eligible=reviewers(context,order.type).filter(id=>id!==context.actorId);if(!context.actorId||!eligible.length)fail('超量出运须审批，但尚未配置除申请人外的订单审批负责人','PRECONDITION');
 if((line.overShips?.length||0)>=50)fail('单条目超量出运申请已达上限（最多 50 次），请联系管理员处理','LIMIT_EXCEEDED');
 const r:OverShipRequest={id:context.id(),status:'pending',quantity:Number(quantityScaled)/10000,ordered:line.qty,max:limit.max,excess:Number(quantityScaled-maxScaled)/10000,reason,requesterId:context.actorId,requesterName:context.actorName,requestedAt:context.now,reviewerIds:eligible};
 line.overShips=[...(line.overShips||[]),r];
 event(root,context,order,`提交超量出运申请：${line.style} 拟累计出运 ${r.quantity} ${line.unit}（订单 ${line.qty}，溢装上限 ${r.max}，超出 ${r.excess}），${reason}`);order.updatedAt=context.now;
 return{id:order.id,orderId:order.id,lineId:line.id,reviewId:'order-overship:'+r.id};
}
function findOverShip(root:MistState,order:GovernedOrder,requestId:string){for(const line of root.orderLines as ClosableLine[]){if(line.orderId!==order.id)continue;const r=(line.overShips||[]).find(x=>x.id===requestId);if(r)return{line,r};}return fail('超量出运申请不存在','NOT_FOUND');}
function decideOverShip(root:MistState,p:{id:string;decision:'approved'|'rejected';note:string},context:MistContext):MistCommandResult{
 const [orderId,requestId]=resolveReviewEntity(root,p.id,OVER_MARK,'超量出运'),order=getOrder(root,orderId),{line,r}=findOverShip(root,order,requestId);
 assertOrderWritable(order);
 if(r.status!=='pending')fail('没有待决定的超量出运申请');
 if(!context.actorId||context.actorId===r.requesterId)fail('申请人不能审批自己的超量出运申请','FORBIDDEN');
 const effective=resolveEffectiveReviewers(r.reviewerIds,reviewers(context,order.type),{excludedIds:[r.requesterId]});
 if(!effective.reviewerIds.includes(context.actorId))fail('当前账号不在本次及当前有效审批名单','FORBIDDEN');
 if(!['approved','rejected'].includes(p.decision))fail('审批决定无效');const note=text(p.note,'审批意见',true);
 if(p.decision==='approved'){const g=governance(order);if(g.status!=='approved')fail('订单主单尚未批准，不能通过超量出运申请','PRECONDITION');if(g.contract.kind==='external'&&order.customerId)assertExternalCustomerActive(root,order.customerId);if(g.changeDraft?.status==='pending')fail('订单有待审批的变更，请先处理变更审批','PRECONDITION');assertOrderLineOpen(line);if(Math.round(line.qty*10000)!==Math.round(r.ordered*10000))fail('订单条目数量在超量申请后已变更，请退回后重新申请','CONFLICT');}
 if(effective.fallbackActive&&!r.reviewerIds.includes(context.actorId))r.reviewerIds=[...r.reviewerIds,context.actorId];
 r.status=p.decision==='approved'?'approved':'rejected';r.decidedBy=context.actorId;r.decidedName=context.actorName;r.decidedAt=context.now;r.note=note;
 event(root,context,order,`超量出运审批${r.status==='approved'?'通过':'退回'}：${line.style} 累计可出 ${r.quantity} ${line.unit}，${note}`);notifyMist(root,context,{title:`${order.code} · ${line.style} 超量出运审批${r.status==='approved'?'通过':'退回'}`,detail:note,target:{view:'orders/detail',id:order.id}},[r.requesterId]);order.updatedAt=context.now;
 return{id:order.id,orderId:order.id,lineId:line.id,overShip:r.status};
}
function overShipReviews(root:MistState):MistReviewTask[]{
 return (root.orderLines as ClosableLine[]).flatMap(line=>(line.overShips||[]).map(r=>{const order=root.orders.find(o=>o.id===line.orderId) as GovernedOrder|undefined;
  return{id:'order-overship:'+r.id,kind:'order' as const,entityId:overShipReviewEntity(line.orderId,r.id),title:`${order?.code||''} 超量出运审批 · ${line.style}`,requesterId:r.requesterId,reviewerIds:r.reviewerIds,status:r.status,submittedAt:r.requestedAt,decision:reviewDecision(r.decidedName,r.decidedAt,r.note),requiredPermission:'orders:write',target:{view:'orders/detail',id:line.orderId},
   details:[{label:'条目',value:`${line.style} · ${line.name}`},{label:'订单数量',value:`${r.ordered} ${line.unit}`},{label:'溢短装',value:toleranceText(order?.governance?.contract)},{label:'溢装上限',value:`${r.max} ${line.unit}`},{label:'拟出数量（累计）',value:`${r.quantity} ${line.unit}`},{label:'超出量',value:`${r.excess} ${line.unit}`},{label:'超量原因',value:r.reason},{label:'申请人',value:r.requesterName},{label:'状态',value:overShipLabel(r)}]};}));
}

/* ── BB-ORD-7：作废草稿 / 取消已批准订单 ── */
export const cancelReviewEntity=(orderId:string,cancelId:string)=>orderId+CANCEL_MARK+cancelId;
export const ORDER_TERMINAL_STATES=['已作废','已取消'];
/** 已作废 / 已取消订单只读；取消审批中锁定。 */
export function assertOrderWritable(order:MistOrder){const g=(order as GovernedOrder).governance;if(g?.status==='void')fail('订单已作废，只读','PRECONDITION');if(g?.status==='cancelled')fail('订单已取消，只读','PRECONDITION');if(g?.cancellation?.status==='pending')fail('订单取消审批中，内容已锁定','PRECONDITION');}
/** 履约侧（采购 / 生产 / 出运）入口：已取消或作废订单不能再进入；取消审批中暂停。 */
export function assertOrderNotTerminated(order:GovernedOrder){const g=order.governance;if(g?.status==='cancelled')fail(`订单 ${order.code} 已取消，不能再进行采购、生产或出运`,'PRECONDITION');if(g?.status==='void')fail(`订单 ${order.code} 已作废，不能进入采购或履约`,'PRECONDITION');if(g?.cancellation?.status==='pending')fail(`订单 ${order.code} 取消审批中，暂停新的采购、生产或出运`,'PRECONDITION');}
/** Existing unverified records remain readable, but cannot authorize new fulfillment. */
export function assertMistOrderApproved(state:MistState,orderId:string):MistOrder {
  return assertOrderApproved(state,orderId);
}
/** BB-ORD-7：已取消 / 作废 / 取消审批中订单不能新建采购或生产安排（草稿也不行）。 */
export function assertMistOrderOpen(state:MistState,orderId:string):void {
  const order=state.orders.find(o=>o.id===orderId);if(order)assertOrderNotTerminated(order as never);
}
export function isOrderTerminated(order:MistOrder){const st=(order as GovernedOrder).governance?.status;return st==='void'||st==='cancelled';}
/** 不能整单取消的事实：已有离港出运、已开票（未作废）、已放行报关、未注销信用证、未释放预收定金或未解除的内部面料分配。 */
export function orderCancelBlockers(root:MistState,order:Pick<MistOrder,'id'>){
 const lineIds=new Set(root.orderLines.filter(l=>l.orderId===order.id).map(l=>l.id));
 const orderShipments=(root.fulfillment?.shipments||[]).filter(s=>s.lines.some(l=>l.orderId===order.id||lineIds.has(l.lineId)));
 const shipmentIds=new Set(orderShipments.map(s=>s.id));
 const departed=orderShipments.filter(s=>s.state==='departed');
 const invoices=root.invoices.filter(i=>i.orderId===order.id&&!i.voidedAt);
 const nonDraftCustoms=(root.fulfillment?.customs||[]).filter(c=>c.status!=='draft'&&shipmentIds.has(c.shipmentId));
 const activeLcs=(root.letterOfCredits||[]).filter(lc=>!lc.cancelled&&lc.orderIds.includes(order.id));
 const activeFunding=(root.orderFunding?.assignments||[]).filter(a=>a.state==='active'&&a.orderId===order.id);
 const activeInternal=(root.internalFabricAllocations||[]).filter(a=>a.status==='active'&&(a.orderId===order.id||a.fabricOrderId===order.id));
 const activeInternalDeliveries=(root.internalDeliveries||[]).filter(d=>!d.cancelled&&d.orderId===order.id);
 const activeSpecialStockHolds=(root.fulfillment?.stock||[]).flatMap(st=>(st.reservations||[]).filter(r=>r.orderId===order.id&&!r.releasedAt&&(r.quantity-(r.issued||0))>0&&(!!r.shipmentId||!!r.sampleLoan||Boolean(r.sampleLoanAllocations?.length))));
 const activeSamples=(root.sampleRequests||[]).filter(r=>r.state!=='cancelled'&&r.orderId===order.id);
 const activeBoundStock=(root.fulfillment?.stock||[]).filter(st=>st.orderId===order.id&&(st.available>0||(st.onHand??0)>0||(st.locked??0)>0));
 const activeExpenses=(((root as unknown as {orderCosts?:{expenses?:Array<{code?:string;orderId?:string;voided?:unknown;shares?:Array<{orderId?:string}>}>}}).orderCosts?.expenses)||[]).filter(e=>!e.voided&&(e.orderId===order.id||(Array.isArray(e.shares)&&e.shares.some(sh=>sh.orderId===order.id))));
 const activeClaims=(root.platform?.claims||[]).filter(c=>c.orderId===order.id&&c.state!=='Cancelled');
 return [
  ...(departed.length?[`已有离港出运（${departed.map(s=>s.code).join('、')}）`]:[]),
  ...(invoices.length?[`已开票（${invoices.map(i=>i.code).join('、')}）`]:[]),
  ...(nonDraftCustoms.length?[`已有已申报或放行报关单（${nonDraftCustoms.map(c=>c.code).join('、')}）`]:[]),
  ...(activeLcs.length?[`已有有效信用证（${activeLcs.map(lc=>lc.code).join('、')}）`]:[]),
  ...(activeFunding.length?[`已有未释放客户预收归属（${activeFunding.length} 笔），请先由财务释放归属`]:[]),
  ...(activeInternal.length?[`已有未取消的内部面料供料分配（${activeInternal.length} 项），请先处理内部供料`]:[]),
  ...(activeInternalDeliveries.length?[`已有未取消的内部交付记录（${activeInternalDeliveries.length} 项），请先处理后再取消订单`]:[]),
  ...(activeSpecialStockHolds.length?[`已有未释放出运预留或商业借样占用（${activeSpecialStockHolds.length} 项），请先释放`]:[]),
  ...(activeSamples.length?[`已有未取消的索样申请（${activeSamples.length} 条），请先取消后再取消订单`]:[]),
  ...(activeBoundStock.length?[`已有在库或锁定库存（${activeBoundStock.length} 批），请先清退处理后再取消订单`]:[]),
  ...(activeExpenses.length?[`已有未作废的订单费用（${activeExpenses.length} 笔），请先作废费用后再取消订单`]:[]),
  ...(activeClaims.length?[`已有未取消的售后索赔（${activeClaims.map(c=>c.code).join('、')}），请先处理或取消后再取消订单`]:[]),
 ];
}
export const ORDER_CANCEL_ALTERNATIVE='不能整单取消，请改用条目结案';
function voidOrder(root:MistState,p:{orderId:string;reason:string},context:MistContext):MistCommandResult{
 const order=getOrder(root,p.orderId),g=governance(order);orderGovernancePermission({type:'order.governance.void',payload:p});
 if(order.replacementSource)fail('补发订单不能单独作废','PRECONDITION');
 if(g.status==='void')fail('订单已作废','PRECONDITION');if(g.status==='cancelled')fail('订单已取消','PRECONDITION');
 if(g.status==='pending')fail('订单审批中，请先撤回或等待审批决定后再作废','PRECONDITION');
 if(g.status==='approved')fail('已批准订单不能作废，请发起取消订单申请','PRECONDITION');
 if(order.ownerId!==context.actorId)fail('仅订单负责人可作废','FORBIDDEN');
 if((root.orderFunding?.assignments||[]).some(a=>a.state==='active'&&a.orderId===order.id))fail('订单已有未释放的客户预收归属，请先由财务释放归属后再作废','PRECONDITION');
 if((root.internalFabricAllocations||[]).some(a=>a.status==='active'&&(a.orderId===order.id||a.fabricOrderId===order.id)))fail('订单已有未取消的内部面料供料分配，请先取消后再作废','PRECONDITION');
 const activeInternalDeliveries=(root.internalDeliveries||[]).filter(d=>!d.cancelled&&d.orderId===order.id);
 if(activeInternalDeliveries.length)fail(`订单已有未取消的内部交付记录（${activeInternalDeliveries.length} 项），请先处理后再作废`,'PRECONDITION');
 if((root.letterOfCredits||[]).some(lc=>!lc.cancelled&&lc.orderIds.includes(order.id)))fail('订单已有有效信用证，请先注销后再作废','PRECONDITION');
 if((root.sampleRequests||[]).some(r=>r.state!=='cancelled'&&r.orderId===order.id))fail('订单已有未取消的索样申请，请先取消后再作废','PRECONDITION');
 if((root.fulfillment?.purchases||[]).some(po=>po.state!=='cancelled'&&po.orderId===order.id))fail('订单已有未取消的采购单，请先取消后再作废','PRECONDITION');
 if((((root as unknown as {rfqs?:Array<{orderId?:string;state?:string}>}).rfqs)||[]).some(r=>r.state!=='cancelled'&&r.orderId===order.id))fail('订单已有未取消的询价单，请先取消后再作废','PRECONDITION');
 if((((root as unknown as {orderCosts?:{expenses?:Array<{orderId?:string;voided?:unknown;shares?:Array<{orderId?:string}>}>}}).orderCosts?.expenses)||[]).some(e=>!e.voided&&(e.orderId===order.id||(Array.isArray(e.shares)&&e.shares.some(sh=>sh.orderId===order.id)))))fail('订单已有未作废的订单费用，请先作废费用后再作废订单','PRECONDITION');
 if((root.invoices||[]).some(i=>i.orderId===order.id&&!i.voidedAt))fail('订单已有有效发票，请先处理后再作废','PRECONDITION');
 const activeSpecialStockHolds=(root.fulfillment?.stock||[]).flatMap(st=>(st.reservations||[]).filter(r=>r.orderId===order.id&&!r.releasedAt&&(r.quantity-(r.issued||0))>0&&(!!r.shipmentId||!!r.sampleLoan||Boolean(r.sampleLoanAllocations?.length))));
 if(activeSpecialStockHolds.length)fail(`订单已有未释放出运预留或商业借样占用（${activeSpecialStockHolds.length} 项），请先释放后再作废`,'PRECONDITION');
 const activeBoundStock=(root.fulfillment?.stock||[]).filter(st=>st.orderId===order.id&&(st.available>0||(st.onHand??0)>0||(st.locked??0)>0));
 if(activeBoundStock.length)fail(`订单已有在库或锁定库存（${activeBoundStock.length} 批），请先清退处理后再作废`,'PRECONDITION');
 const reason=text(p.reason,'作废原因',true,500);
 let releasedReservations=0;
 for(const stock of (root.fulfillment?.stock||[])){
  for(const res of (stock.reservations||[])){
   if(res.orderId!==order.id||res.releasedAt||res.shipmentId||res.sampleLoan||res.sampleLoanAllocations?.length)continue;
   const openQty=Math.max(0,Math.round((res.quantity-(res.issued||0))*10000)/10000);
   if(!(openQty>0))continue;
   res.releasedAt=context.now;res.releasedBy=context.actorName;res.releaseReason=`订单 ${order.code} 作废：${reason}`;
   // 订单作废自动释放普通预留属纠错释放，不因库存流水上限卡死
   root.fulfillment.stockMovements.push({id:context.id(),stockId:stock.id,kind:'release',quantity:openQty,location:stock.location,person:context.actorName,note:`订单 ${order.code} 作废自动释放预留：${reason}`,at:context.now,actor:context.actorName});
   releasedReservations++;
  }
 }
 let removedInvoiceDrafts=0;
 if(root.platform?.invoiceDrafts?.length){
  const beforeLen=root.platform.invoiceDrafts.length;
  root.platform.invoiceDrafts=root.platform.invoiceDrafts.filter(d=>!(d.orderId===order.id&&d.state==='Draft'));
  removedInvoiceDrafts=beforeLen-root.platform.invoiceDrafts.length;
 }
 g.status='void';g.termination={kind:'void',reason,at:context.now,byId:context.actorId||'',byName:context.actorName};delete g.changeDraft;
 order.state='已作废';order.tone='neutral';
 root.tasks.filter(t=>t.target?.id===order.id&&t.kind==='order-approval'&&!t.done).forEach(t=>t.done=true);
 const quotes=(((root as unknown as {market?:{quotations?:Array<{code:string;convertedOrderId?:string}>}}).market?.quotations)||[]).filter(q=>q.convertedOrderId===order.id);
 event(root,context,order,`作废订单：${reason}`+(releasedReservations?`；自动释放普通库存预留 ${releasedReservations} 项`:'')+(removedInvoiceDrafts?`；清理未签发发票草稿 ${removedInvoiceDrafts} 份`:'')+(quotes.length?`；来源报价 ${quotes.map(q=>q.code).join('、')} 仍记为已转单，报价侧未回退，请在报价模块另行协调`:''));
 order.updatedAt=context.now;return{id:order.id,orderId:order.id,status:'void'};
}
function requestCancel(root:MistState,p:{orderId:string;reason:string},context:MistContext):MistCommandResult{
 const order=getOrder(root,p.orderId),g=governance(order);orderGovernancePermission({type:'order.governance.requestCancel',payload:p});
 if(order.replacementSource)fail('补发订单不能单独取消','PRECONDITION');
 if(g.status==='cancelled')fail('订单已取消','PRECONDITION');if(g.status==='void')fail('订单已作废','PRECONDITION');
 if(g.status!=='approved')fail('仅已批准订单可申请取消；草稿或已退回订单请直接作废','PRECONDITION');
 if(g.cancellation?.status==='pending')fail('订单已有待审批的取消申请','PRECONDITION');
 if(g.changeDraft?.status==='pending')fail('订单有待审批的变更，请先处理变更审批','PRECONDITION');
 const blockers=orderCancelBlockers(root,order);if(blockers.length)fail(`${blockers.join('；')}，${ORDER_CANCEL_ALTERNATIVE}`,'PRECONDITION');
 const reason=text(p.reason,'取消原因',true,500),eligible=reviewers(context,order.type).filter(id=>id!==context.actorId);
 if(!context.actorId||!eligible.length)fail('取消订单须审批，但尚未配置除申请人外的订单审批负责人','PRECONDITION');
 const c:OrderCancellation={id:context.id(),status:'pending',reason,requesterId:context.actorId,requesterName:context.actorName,requestedAt:context.now,reviewerIds:eligible};g.cancellation=c;
 event(root,context,order,`提交取消订单申请：${reason}；审批期间订单锁定`);order.state='取消审批中';order.tone='warn';order.updatedAt=context.now;
 return{id:order.id,orderId:order.id,reviewId:'order-cancel:'+c.id};
}
function decideCancel(root:MistState,p:{id:string;decision:'approved'|'rejected';note:string},context:MistContext):MistCommandResult{
 const [orderId,cancelId]=resolveReviewEntity(root,p.id,CANCEL_MARK,'取消订单'),order=getOrder(root,orderId),g=governance(order),c=g.cancellation;
 if(!c||c.id!==cancelId||c.status!=='pending')fail('没有待决定的取消订单申请');
 if(!context.actorId||context.actorId===c!.requesterId)fail('申请人不能审批自己的取消订单申请','FORBIDDEN');
 const effective=resolveEffectiveReviewers(c!.reviewerIds,reviewers(context,order.type),{excludedIds:[c!.requesterId]});
 if(!effective.reviewerIds.includes(context.actorId))fail('当前账号不在本次及当前有效审批名单','FORBIDDEN');
 if(!['approved','rejected'].includes(p.decision))fail('审批决定无效');const note=text(p.note,'审批意见',true);
 if(order.replacementSource&&p.decision==='approved')fail('补发订单不能单独取消','PRECONDITION');
 if(p.decision==='approved'){
  const blockers=orderCancelBlockers(root,order);if(blockers.length)fail(`${blockers.join('；')}，${ORDER_CANCEL_ALTERNATIVE}；请退回本申请`,'CONFLICT');
 }
 if(effective.fallbackActive&&!c!.reviewerIds.includes(context.actorId))c!.reviewerIds=[...c!.reviewerIds,context.actorId];
 c!.status=p.decision;c!.decidedBy=context.actorId;c!.decidedName=context.actorName;c!.decidedAt=context.now;c!.note=note;
 let created=0;
 if(p.decision==='approved'){
  g.status='cancelled';g.termination={kind:'cancelled',reason:c!.reason,at:context.now,byId:context.actorId,byName:context.actorName};delete g.changeDraft;order.state='已取消';order.tone='bad';
  // 订单取消后同步关闭条目上挂起的结案/超量出运审批，避免已取消订单在审批中心永久残留无法处理的待审任务。
  for(const line of root.orderLines as ClosableLine[]){
   if(line.orderId!==order.id)continue;
   if(line.closure?.status==='pending'){
    line.closure.status='rejected';line.closure.decidedBy=context.actorId;line.closure.decidedName=context.actorName;line.closure.decidedAt=context.now;line.closure.note='订单已取消，原申请自动失效';
   }
   for(const overShip of line.overShips||[]){
    if(overShip.status==='pending'){
     overShip.status='rejected';overShip.decidedBy=context.actorId;overShip.decidedName=context.actorName;overShip.decidedAt=context.now;overShip.note='订单已取消，原申请自动失效';
    }
   }
  }
  for(const task of root.fulfillment?.qcTasks||[]){
   if(task.source.kind!=='orderLine'||task.source.orderId!==order.id)continue;
   for(const disp of task.dispositions||[]){
    if(disp.kind==='concession'&&disp.status==='pending'){
     disp.status='rejected';
     disp.decision={actorId:context.actorId,actor:context.actorName,at:context.now,decision:'rejected',note:'订单已取消，原申请自动失效'};
    }
   }
  }
  // ord33：批准取消时冻结尚未生效的采购草稿 / 退回单，关闭尚未开工（未登记进度与完工）的生产分支；
  // 仅含本单条目的活跃出运计划自动取消，含其他订单的拼单计划保留并派发核对调整待办；已生效的采购与已开工生产仍由负责人逐条处理。
  let voidedPurchases=0,closedBranches=0,cancelledPlans=0,releasedReservations=0;
  for(const stock of (root.fulfillment?.stock||[])){
   for(const res of (stock.reservations||[])){
    if(res.orderId!==order.id||res.releasedAt||res.shipmentId||res.sampleLoan||res.sampleLoanAllocations?.length)continue;
    const openQty=Math.max(0,Math.round((res.quantity-(res.issued||0))*10000)/10000);
    if(!(openQty>0))continue;
    res.releasedAt=context.now;res.releasedBy=context.actorName;res.releaseReason=`订单 ${order.code} 取消：${c!.reason}`;
    root.fulfillment.stockMovements.push({id:context.id(),stockId:stock.id,kind:'release',quantity:openQty,location:stock.location,person:context.actorName,note:`订单 ${order.code} 取消自动释放预留：${c!.reason}`,at:context.now,actor:context.actorName});
    releasedReservations++;
   }
  }
  for(const po of (root.fulfillment?.purchases||[]).filter(x=>x.orderId===order.id&&(x.state==='draft'||x.state==='rejected'))){po.state='cancelled';po.cancellation={at:context.now,actor:context.actorName,reason:`订单 ${order.code} 取消：${c!.reason}`,prepaid:0};voidedPurchases++;}
  const hasActiveProductionCommitment=(branchId:string)=>{
   const fact=(root.fulfillment?.productionFacts||[]).find(f=>f.productionId===branchId);
   if(fact?.completion!==undefined&&fact.completion.quantity>0)return true;
   if(fact?.release)return true;
   if(fact?.intakes?.some(r=>r.status!=='rejected'))return true;
   if(fact?.observations?.length)return true;
   if((root.fulfillment?.receipts||[]).some(r=>!r.reversed&&r.materialDelivery?.productionId===branchId&&r.quantity>0))return true;
   const stockMovements=root.fulfillment?.stockMovements||[];
   if(stockMovements.some(m=>{
    if(m.kind!=='issue'||m.materialDelivery?.productionId!==branchId)return false;
    const returned=stockMovements.filter(r=>r.kind==='return'&&r.issueId===m.id).reduce((sum,r)=>sum+Number(r.quantity||0),0);
    return Number(m.quantity||0)-returned>1e-6;
   }))return true;
   if((root.fulfillment?.qcTasks||[]).some(q=>(q.state as string)!=='cancelled'&&q.source?.kind==='orderLine'&&q.source.productionId===branchId))return true;
   if((root.fulfillment?.shipments||[]).some(s=>s.state!=='cancelled'&&s.lines.some(l=>l.productionId===branchId)))return true;
   if((root.internalDeliveries||[]).some(d=>!d.cancelled&&d.productionId===branchId))return true;
   return false;
  };
  for(const job of root.productions.filter(x=>x.orderId===order.id&&!x.closed&&!(x.pct>0)&&!hasActiveProductionCommitment(x.id))){job.closed={at:context.now,actor:context.actorName,reason:`订单 ${order.code} 取消：${c!.reason}`};job.risk='订单已取消，生产分支关闭';closedBranches++;}
  const orderLineIds=new Set(root.orderLines.filter(l=>l.orderId===order.id).map(l=>l.id));
  const lineBelongsToOrder=(l:{orderId?:string;lineId?:string})=>l.orderId===order.id||(!!l.lineId&&orderLineIds.has(l.lineId));
  const owners=mistOrderOwnerIds(root,order.id);
  const consolidatedPlans:NonNullable<MistState['fulfillment']['shippingPlans']>[number][]=[];
  for(const plan of (root.fulfillment?.shippingPlans||[]).filter(x=>x.state==='planned'&&Array.isArray(x.lines)&&x.lines.some(lineBelongsToOrder))){
   if(plan.lines.every(lineBelongsToOrder)){
    plan.state='cancelled';plan.updatedAt=context.now;cancelledPlans++;
    root.events.unshift({id:context.id(),entityType:'shippingPlan',entityId:plan.id,actor:context.actorName,at:context.now,text:`订单 ${order.code} 取消，自动取消出运计划 ${plan.code}：${c!.reason}`,fileIds:[]});
   }else{
    consolidatedPlans.push(plan);
   }
  }
  let removedInvoiceDrafts=0,cancelledRfqs=0;
  if(root.platform?.invoiceDrafts?.length){
   const beforeLen=root.platform.invoiceDrafts.length;
   root.platform.invoiceDrafts=root.platform.invoiceDrafts.filter(d=>!(d.orderId===order.id&&d.state==='Draft'));
   removedInvoiceDrafts=beforeLen-root.platform.invoiceDrafts.length;
  }
  for(const rfq of (((root as unknown as {rfqs?:Array<{id:string;code?:string;orderId?:string;state?:string;cancelled?:unknown}>}).rfqs)||[])){
   if(rfq.orderId!==order.id||rfq.state!=='open')continue;
   rfq.state='cancelled';
   rfq.cancelled={reason:`订单 ${order.code} 取消：${c!.reason}`,at:context.now,actor:context.actorName};
   cancelledRfqs++;
  }
  if(voidedPurchases||closedBranches||cancelledPlans||releasedReservations||removedInvoiceDrafts||cancelledRfqs){
   const parts=[...(voidedPurchases||closedBranches?[`作废采购草稿 ${voidedPurchases} 张`,`关闭未开工生产 ${closedBranches} 个`]:[]),...(cancelledPlans?[`取消出运计划 ${cancelledPlans} 份`]:[]),...(releasedReservations?[`释放库存预留 ${releasedReservations} 项`]:[]),...(removedInvoiceDrafts?[`清理未签发发票草稿 ${removedInvoiceDrafts} 份`]:[]),...(cancelledRfqs?[`取消进行中询价 ${cancelledRfqs} 单`]:[])];
   event(root,context,order,`取消订单：${parts.join('、')}`);
  }
  const impact=orderChangeImpact(root,order,[]);
  for(const line of impact.lines){
   for(const x of line.purchases.filter(p=>p.state!=='cancelled')){root.tasks.unshift({id:context.id(),title:`订单 ${order.code} 已取消，请处理采购 ${x.code}（${line.label}）`,due:order.due,done:false,kind:`order-cancelled:${order.id}:purchase:${x.id}`,target:{view:'procurement',id:x.id,orderLineId:line.lineId},assigneeIds:owners});created++;}
   for(const x of line.productions.filter(p=>!root.productions.find(job=>job.id===p.id)?.closed)){root.tasks.unshift({id:context.id(),title:`订单 ${order.code} 已取消，请处理生产 ${x.code}（${line.label}）`,due:order.due,done:false,kind:`order-cancelled:${order.id}:production:${x.id}`,target:{view:'production-board',productionId:x.id,orderLineId:line.lineId},assigneeIds:owners});created++;}
   for(const x of line.shipments.filter(s=>s.state!=='cancelled')){root.tasks.unshift({id:context.id(),title:`订单 ${order.code} 已取消，请处理出运 ${x.code}（${line.label}）`,due:order.due,done:false,kind:`order-cancelled:${order.id}:shipment:${x.id}`,target:{view:'shipments',id:x.id},assigneeIds:owners});created++;}
  }
  for(const plan of consolidatedPlans){
   const kind=`order-cancelled:${order.id}:shippingPlan:${plan.id}`,assignees=[...new Set([...owners,...(plan.ownerId?[plan.ownerId]:[])])];
   root.tasks=root.tasks.filter(t=>!(t.kind===kind&&!t.done));
   root.tasks.unshift({id:context.id(),title:`订单 ${order.code} 已取消，请核对调整拼单出运计划 ${plan.code}`,due:order.due,done:false,kind,target:{view:'shipments',id:plan.id,section:'plans'},assigneeIds:assignees});
   created++;
  }
 }
 else if(order.state==='取消审批中'){order.state='已批准待履约';order.tone='ok';}
 event(root,context,order,`取消订单审批${p.decision==='approved'?'通过，订单已取消':'退回，订单恢复'}：${note}`+(created?`；已生成 ${created} 条关联处理待办`:''));
 notifyMist(root,context,{title:`${order.code} 取消订单审批${p.decision==='approved'?'通过':'退回'}`,detail:note,target:{view:'orders/detail',id:order.id}},[c!.requesterId]);order.updatedAt=context.now;
 return{id:order.id,orderId:order.id,cancellation:c!.status,tasks:created};
}
function cancelReviews(root:MistState):MistReviewTask[]{
 return root.orders.flatMap(source=>{const order=source as GovernedOrder,c=order.governance?.cancellation;if(!c)return [];
  return [{id:'order-cancel:'+c.id,kind:'order' as const,entityId:cancelReviewEntity(order.id,c.id),title:`${order.code} 取消订单审批`,requesterId:c.requesterId,reviewerIds:c.reviewerIds,status:c.status,submittedAt:c.requestedAt,decision:reviewDecision(c.decidedName,c.decidedAt,c.note),requiredPermission:'orders:write',target:{view:'orders/detail',id:order.id},
   details:[{label:'订单',value:`${order.code} · ${order.customer}`},{label:'取消原因',value:c.reason},{label:'申请人',value:c.requesterName},...(c.status==='pending'?orderChangeImpactDetails(orderChangeImpact(root,order,[])):[]),...(c.note?[{label:'审批意见',value:c.note}]:[])]}];});
}
