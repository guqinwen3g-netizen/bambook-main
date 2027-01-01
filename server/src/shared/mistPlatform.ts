import {shipmentReceivableDueCondition} from './mistTradeTerms';
import {isDomesticOrder} from './mistDomesticTrade';
import {notifyMist} from './mistNotifications';
import { isCreditApplicationActive, isDomesticShipmentPure, marketLineAmount, marketSum, platformCreditAppliedMinor } from './mistWorkspacePure';
export { isCreditApplicationActive, platformCreditAppliedMinor } from './mistWorkspacePure';
import { mistInvoiceCustomerId } from './mistOpeningBalance';
import {createClaimReplacementOrder,assertClaimReplacementShipped,type ClaimReplacementOrderCommand} from './mistClaimReplacement';
import {mistBusinessDate,isCalendarDay} from './mistBusinessClock';
import type {ClaimRepairJob,ClaimRepairDispatch} from './mistClaimInventory';
import {claimReviewDisplay} from './mistClaimReview';
import {orderInvoiceCapProblem} from './mistOrderClosure';
/** Business records for Mist platform modules. No legacy or fabricated identities. */
import { MistCommandError, isRecord, mistOrderOwnerIds, mistMoneyMinor, lineAmount, isActiveMistInvoice, isRecognizedMistInvoice, mistInvoiceBankChargeMinor, mistInvoiceWriteoffMinor, assertAccountUsable, assertFxSoldAccountNonNegative } from './mistWorkspacePure';
import { assertMistOrderApproved, assertMistOrderOpen } from './mistOrderGovernance';
import type { MistContext, MistState, MistCommandResult } from './mistWorkspace';
import { resolveEffectiveReviewers, reviewDecision, type MistReviewTask } from './mistReview';
import { applyRiskCommand, getRiskReviews, riskCommandPermission, type RiskCommand, type RiskRecord } from './mistRisk';
import { appendClaimCreditSourceVersion, assertCreditSourceVersions, canonicalCreditDocument, assertCreditIssuePayload,assertCreditDocumentIssue, type MistCreditPrintVersion, type MistCreditDocumentIssue } from './mistCreditDocuments';
import { applyClaimCoordinationCommand, claimCoordinationPermission, assertClaimRecoveriesSettled, withdrawClaimRecoveries, CLAIM_COORDINATION_COMMANDS, type ClaimCoordination, type ClaimCoordinationCommand } from './mistClaimCoordination';
import { applicablePricingParams, freezePricingParams, markupBelowStandard, normalizePricingPercent, PRICING_PARAM_FAMILY_LABEL, PRICING_PARAM_MAX, type FrozenPricingParams, type PricingParamVersion } from './mistPricingParams';
import { calculateFabricCost, FabricCostError, normalizeFabricCostMaterialInput, normalizeFabricCostStandardInput, type FabricCostCalcInput, type FabricCostMaterial, type FabricCostMaterialInput, type FabricCostSnapshot, type FabricCostStandard, type FabricCostStandardInput } from './mistFabricCosting';
import { productionSupplierUnavailableReason, supplierBusinessDay } from './mistSupplierStatus';
import { relationHoldReason, supplierRelationArchivedReason } from './mistRelationHold';
import { stableJson } from './stableJson';
import { createClaimReturnReceipt, assertClaimGoodsFullyReturned, assertClaimGoodsInventorySettled } from './mistClaimInventory';
/** A selected, issued CI branch. This is frozen before review and never rebuilt from a later price. */
export type PlatformClaimGoodsSource={schemaVersion:1;claimId:string;dispositionId:string;invoiceId:string;documentId:string;orderId:string;lineId:string;shipmentId:string;productionId:string;customerId:string;currency:string;name:string;style:string;unit:string;quantity:number;unitPrice:number;sourceQuantity:number;sourceAmount:number;orderApprovedVersion:number};
export type PlatformCreditSourceLine={dispositionId:string;kind:'Allowance'|'ReturnRefund';amount:number;currency:string;basis:string;requesterId:string;reviewerId:string;submittedAt:string;decidedById:string;decidedBy:string;decidedAt:string;decisionNote:string;approvalSnapshot:string;reviewFileIds:string[];goodsSource?:PlatformClaimGoodsSource};
export type PlatformCreditSourceVersion={id:string;version:number;previousVersionId?:string;amount:number;currency:string;claimId:string;claimCode:string;invoiceId:string;invoiceCode:string;orderId:string;orderCode:string;customerId:string;customerName:string;orderApprovedVersion:number;lines:PlatformCreditSourceLine[];createdAt:string;createdById:string;createdBy:string;reason:string};
export type MistBusinessNumberNeed={kind:'newCase'|'newCommonCN'|'newGoods'|'refundPV';prefix:'CLM'|'RT'|'PV'};
export type PlatformInvoiceDraft={id:string;orderId:string;due:string;amount:number;note:string;state:'Draft'|'Issued';invoiceId?:string;createdAt:string};
export type PlatformBomLine={description:string;quantity:number;unit:string;wastagePercent:number;unitCost:number};
/** Reference cost for one finished unit. Anchored to an order line, a product file or a development version (P1-8); old records only have orderId. */
export type PlatformBom={id:string;code:string;orderId:string;lineId?:string;productId?:string;devId?:string;versionId?:string;unit?:string;description:string;currency:string;lines:PlatformBomLine[];labor:number;overhead:number;total:number;costMasked?:boolean;state:'Draft'|'Confirmed'|'Archived';createdAt:string};
/** Pricing trial. Source is an order or one quotation line; price is in `currency` (default USD) at `exchangeRate` CNY per unit of it. */
export type PlatformPricing={id:string;orderId:string;quotationId?:string;lineId?:string;unit?:string;currency?:string;appliedAt?:string;appliedBy?:string;purchaseCostCny?:number;refundRate?:number;exchangeRate?:number;profitMargin?:number;commissionRate?:number;basis:string;netUsdCost?:number;profitAmount?:number;commissionAmount?:number;finalUnitPrice:number;createdAt:string;profitMasked?:boolean;costMasked?:boolean;
 /** 保存当天按订单类型适用的标准参数版本（冻结）；未设置标准参数时没有。 */
 params?:FrozenPricingParams;
 /** 成本加成率低于标准时必填的偏离理由。 */
 deviationReason?:string;
 /** 可选：由面料工艺核价带入时关联的核价快照编号。 */
 fabricCostSnapshotId?:string};
export type PlatformRisk=RiskRecord;
export type PlatformEmployee={id:string;name:string;department:string;position:string;contact:string;startDate:string;note:string;active:boolean;history:Array<{at:string;actor:string;note:string}>};
export type PlatformClaimDisposition={id:string;kind:'Allowance'|'ReturnRefund'|'Replace'|'Repair';amount:number;quantity:number;unit:string;returnDisposition:'Scrap'|'Replace'|'Repair'|'';basis:string;fileIds:string[];state:'Draft'|'pending'|'approved'|'rejected'|'Executed'|'Cancelled';requesterId?:string;reviewerId?:string;submittedAt?:string;decisionNote?:string;reviewDecision?:'approved'|'rejected';decidedById?:string;decidedBy?:string;decidedAt?:string;cancelledAt?:string;cancelReason?:string;snapshot?:string;reviewFileIds?:string[];sourceLineId?:string;sourceProductionId?:string;goodsSource?:PlatformClaimGoodsSource;creditNoteId?:string;goodsId?:string;replacementOrderId?:string;replacementShipments?:Array<{shipmentId:string;code:string;quantity:number;departedAt:string}>;supersedesId?:string;supersededById?:string};
export type PlatformClaim={id:string;code:string;orderId:string;invoiceId:string;problem:string;fileIds:string[];state:'Registered'|'Processing'|'Closed'|'Cancelled';cancelReason?:string;createdAt:string;dispositions:PlatformClaimDisposition[];coordination?:ClaimCoordination};
export type PlatformCredit={id:string;code:string;claimId:string;dispositionId:string;customerId:string;currency:string;amount:number;createdAt:string;schemaVersion?:1;sourceInvoiceId?:string;originalAmount?:number;currentAmount?:number;currentVersionId?:string;sourceVersions?:PlatformCreditSourceVersion[];printVersions?:MistCreditPrintVersion[]};
export type PlatformCreditApplication={id:string;creditId:string;invoiceId?:string;paymentId?:string;amount:number;at:string;actor:string;actorId?:string};
export type PlatformClaimGoods={id:string;claimId:string;dispositionId:string;orderId:string;quantity:number;unit:string;destination:'Scrap'|'Replace'|'Repair';source?:PlatformClaimGoodsSource;returnReceiptId?:string;receivedQuantity?:number;repairs?:ClaimRepairJob[];repairDispatches?:ClaimRepairDispatch[];state:'AwaitingReturn'|'PartiallyReceived'|'Received'|'Scrapped'|'Repairing'|'Ready'|'Dispatched'|'HandedBack';events:Array<{at:string;actor:string;action:string;basis:string;fileIds:string[]}>};
export type PlatformState={invoiceDrafts:PlatformInvoiceDraft[];boms:PlatformBom[];pricing:PlatformPricing[];risks:PlatformRisk[];employees:PlatformEmployee[];claims:PlatformClaim[];credits:PlatformCredit[];creditApplications:PlatformCreditApplication[];claimGoods:PlatformClaimGoods[];assistantDrafts:Array<{id:string;title:string;content:string;orderId:string;createdAt:string;ownerId?:string;createdById?:string}>;
 /** 定价标准参数版本，只追加不改写。 */
 pricingParams:PricingParamVersion[];
 /** 本公司私密：常用原料参考单价表。 */
 fabricCostMaterials?:FabricCostMaterial[];
 /** 本公司私密：供应商面料核价标准表（按供应商/版本号维护）。 */
 fabricCostStandards?:FabricCostStandard[];
 /** 本公司私密：面料工艺核价快照留档。 */
 fabricCostSnapshots?:FabricCostSnapshot[]};
export type PlatformClaimDispositionInput={sourceLineId?:string;sourceProductionId?:string;kind:PlatformClaimDisposition['kind'];amount:number;quantity:number;unit:string;returnDisposition:PlatformClaimDisposition['returnDisposition'];basis:string;fileIds:string[]};
export type PlatformCommand=
 |ClaimReplacementOrderCommand
 |{type:'platform.invoice.save';payload:{id?:string;orderId:string;due:string;amount:number;note:string}}
 |{type:'platform.invoice.issue';payload:{id:string}}
 |{type:'platform.bom.save';payload:{id?:string;orderId?:string;lineId?:string;productId?:string;devId?:string;versionId?:string;unit?:string;description:string;currency:string;lines:PlatformBomLine[];labor:number;overhead:number}}
 |{type:'platform.bom.transition';payload:{id:string;state:'Confirmed'|'Archived'}}
 |{type:'platform.pricing.save';payload:{orderId?:string;quotationId?:string;lineId?:string;currency?:string;purchaseCostCny:number;refundRate:number;exchangeRate:number;profitMargin:number;commissionRate:number;basis:string;deviationReason?:string;fabricCostSnapshotId?:string}}
 |{type:'platform.pricing.apply';payload:{id:string;note:string}}
 |{type:'platform.pricingParams.set';payload:{family:'garment'|'fabric';profitMargin:number|string;commissionRate:number|string;effectiveFrom:string;reason:string}}
 |{type:'platform.fabricCost.material.save';payload:FabricCostMaterialInput}
 |{type:'platform.fabricCost.material.delete';payload:{id:string}}
 |{type:'platform.fabricCost.standard.save';payload:FabricCostStandardInput}
 |{type:'platform.fabricCost.standard.status';payload:{id:string;active:boolean}}
 |{type:'platform.fabricCost.snapshot.save';payload:{standardId:string;fabricName?:string;input:FabricCostCalcInput;note?:string}}
 |RiskCommand
 |{type:'platform.employee.save';payload:{id?:string;name:string;department:string;position:string;contact:string;startDate:string;note:string;active:boolean}}
 |{type:'platform.claim.create';payload:{orderId:string;invoiceId:string;problem:string;fileIds:string[]}}
 |{type:'platform.claim.attachFiles';payload:{id:string;fileIds:string[]}}
 |{type:'platform.claim.disposition';payload:PlatformClaimDispositionInput&{claimId:string;revisesId?:string}}
 |{type:'platform.claim.updateDraft';payload:PlatformClaimDispositionInput&{id:string}}
 |{type:'platform.claim.submit';payload:{id:string}}
 |{type:'platform.claim.decide';payload:{id:string;decision:'approved'|'rejected';note:string}}
 |{type:'platform.claim.execute';payload:{id:string;warehouseId?:string}}
 |{type:'platform.claim.cancel';payload:{id:string;reason:string}}
 |{type:'platform.claim.close';payload:{id:string}}
 |ClaimCoordinationCommand
 |{type:'platform.credit.apply';payload:{creditId:string;invoiceId:string;amount:number}}
 |{type:'platform.credit.refund';payload:{creditId:string;amount:number;date:string;reference:string;accountId?:string}}
 |{type:'platform.credit.issue';payload:{creditId:string;versionId:string;correctsPrintId?:string;reason?:string}}
 |{type:'platform.assistant.saveDraft';payload:{title:string;content:string;orderId:string}};
type Root=MistState&{platform?:PlatformState};
/** Portable business-date projection for this shared browser/server domain. */
export function isBomOrderTerminated(order:Pick<MistState['orders'][number],'governance'|'state'>):boolean{
 const status=order.governance?.status;
 return status==='cancelled'||status==='void'||order.state==='已取消'||order.state==='已作废';
}
export function platformBusinessDate(instant:string|Date){return mistBusinessDate(instant);}
export function createPlatformState(_context:MistContext,_rootState:MistState):PlatformState{return {invoiceDrafts:[],boms:[],pricing:[],risks:[],employees:[],claims:[],credits:[],creditApplications:[],claimGoods:[],assistantDrafts:[],pricingParams:[],fabricCostMaterials:[],fabricCostStandards:[],fabricCostSnapshots:[]};}
export const MAX_FABRIC_COST_SNAPSHOTS=500;
export const MAX_ASSISTANT_DRAFTS_PER_USER=50;
export const MAX_ASSISTANT_DRAFTS=2000;
export const MAX_PLATFORM_BOMS=5000;
export const MAX_PLATFORM_PRICING=5000;
export const MAX_EMPLOYEE_HISTORY=500;
function referencedFabricCostFiberKeys(std:Pick<FabricCostStandard,'baseFeeMatrix'|'specialBlendAddons'|'orderTiers'>):string[]{
 const keys=new Set<string>();
 for(const k of std.baseFeeMatrix?.primaryFiberKeys??[]){const n=k.trim().toLowerCase();if(n)keys.add(n);}
 for(const r of std.specialBlendAddons??[]){const p=r.primaryFiberKey?.trim().toLowerCase(),s=r.secondaryFiberKey?.trim().toLowerCase();if(p)keys.add(p);if(s)keys.add(s);}
 for(const t of std.orderTiers??[]){for(const k of Object.keys(t.specialFiberYieldFactors??{})){const n=k.trim().toLowerCase();if(n)keys.add(n);}}
 return [...keys];
}
function fabricCostStandardGroupKey(std:Pick<FabricCostStandard,'supplierId'|'supplierName'>):string{
 const sid=typeof std.supplierId==='string'?std.supplierId.trim():'';
 const sname=typeof std.supplierName==='string'?std.supplierName.trim():'';
 return sid?`id:${sid}`:`name:${sname}`;
}
function assertFabricCostStandardMaterialsExist(p:PlatformState,std:Pick<FabricCostStandard,'supplierName'|'version'|'baseFeeMatrix'|'specialBlendAddons'|'orderTiers'>){
 const existingKeys=new Set((p.fabricCostMaterials??[]).map(m=>m.fiberKey.trim().toLowerCase()));
 const missing=referencedFabricCostFiberKeys(std).filter(k=>!existingKeys.has(k));
 if(missing.length)fail(`核价标准「${std.supplierName} V${std.version}」引用的原料（${missing.join('、')}）不存在，请先补齐原料参考单价后再启用`,'PRECONDITION');
}
function fabricCostStandardDefinitionKey(std:Pick<FabricCostStandard,'supplierId'|'supplierName'|'effectiveFrom'|'orderTiers'|'baseFeeMatrix'|'weightRules'|'selvedgeTextFee'|'seriesAddons'|'specialBlendAddons'|'finishAddons'>){
 return stableJson({
  supplierId:std.supplierId??'',
  supplierName:std.supplierName,
  effectiveFrom:std.effectiveFrom,
  orderTiers:std.orderTiers,
  baseFeeMatrix:std.baseFeeMatrix,
  weightRules:std.weightRules,
  selvedgeTextFee:std.selvedgeTextFee??0,
  seriesAddons:std.seriesAddons,
  specialBlendAddons:std.specialBlendAddons,
  finishAddons:std.finishAddons,
 });
}
function projectFabricCostCalcInput(raw:FabricCostCalcInput,result:ReturnType<typeof calculateFabricCost>):FabricCostCalcInput{
 const compositions=raw.compositions.map((item,idx)=>{
  const materialId=typeof item.materialId==='string'&&item.materialId.trim()?item.materialId.trim():undefined;
  const fiberKey=typeof item.fiberKey==='string'&&item.fiberKey.trim()?item.fiberKey.trim().toLowerCase():result.rawMaterialLines[idx].fiberKey;
  const label=typeof item.label==='string'&&item.label.trim()?item.label.trim().slice(0,200):undefined;
  return {
   ...(materialId?{materialId}:{}),
   fiberKey,
   ...(label?{label}:{}),
   ratioPercent:item.ratioPercent,
   ...(typeof item.overridePricePerKg==='number'?{overridePricePerKg:item.overridePricePerKg}:{}),
   ...(typeof item.isSpecialFiber==='boolean'?{isSpecialFiber:item.isSpecialFiber}:{}),
  };
 });
 const finishAddonIds=Array.isArray(raw.finishAddonIds)
  ?[...new Set(raw.finishAddonIds.map(id=>id.trim()).filter(Boolean))]
  :[];
 const percentAddonIds=new Set(result.percentFinishFees.map(f=>f.id));
 let finishAddonBackingPrices:Record<string,number>|undefined;
 if(raw.finishAddonBackingPrices&&typeof raw.finishAddonBackingPrices==='object'&&!Array.isArray(raw.finishAddonBackingPrices)&&percentAddonIds.size){
  for(const id of percentAddonIds){
   if(Object.prototype.hasOwnProperty.call(raw.finishAddonBackingPrices,id)){
    const price=raw.finishAddonBackingPrices[id];
    if(typeof price==='number'&&Number.isFinite(price)){
     (finishAddonBackingPrices??={})[id]=price;
    }
   }
  }
 }
 const customSpecialAddons=Array.isArray(raw.customSpecialAddons)&&raw.customSpecialAddons.length
  ?raw.customSpecialAddons.map(c=>({name:c.name.trim(),feePerMeter:c.feePerMeter}))
  :undefined;
 const seriesAddonId=typeof raw.seriesAddonId==='string'&&raw.seriesAddonId.trim()?raw.seriesAddonId.trim():undefined;
 return {
  meterWeightGsm:raw.meterWeightGsm,
  yarnCount:raw.yarnCount,
  colorCount:raw.colorCount,
  orderMeters:raw.orderMeters,
  compositions,
  ...(typeof raw.hasSelvedgeText==='boolean'?{hasSelvedgeText:raw.hasSelvedgeText}:{}),
  ...(seriesAddonId?{seriesAddonId}:{}),
  ...(finishAddonIds.length?{finishAddonIds}:{}),
  ...(typeof raw.backingMaterialPrice==='number'&&Number.isFinite(raw.backingMaterialPrice)&&raw.backingMaterialPrice>=0?{backingMaterialPrice:raw.backingMaterialPrice}:{}),
  ...(finishAddonBackingPrices?{finishAddonBackingPrices}:{}),
  ...(customSpecialAddons?{customSpecialAddons}:{}),
  ...(typeof raw.supplierQuoteCny==='number'&&Number.isFinite(raw.supplierQuoteCny)&&raw.supplierQuoteCny>0?{supplierQuoteCny:raw.supplierQuoteCny}:{}),
 };
}
function fail(message:string,code='VALIDATION'):never{throw new MistCommandError(code,message);}
function text(v:unknown,label:string,required=true,max=4000){if(typeof v!=='string'||v.length>max||(required&&!v.trim()))fail(label+'未填写或格式无效');return (v as string).trim();}
function day(v:unknown,label='日期'){const s=text(v,label);if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s+'T00:00:00Z'))||!isCalendarDay(s))fail(label+'无效');return s;}
function item<T extends{id:string}>(rows:T[],id:string,label:string){const row=rows.find(r=>r.id===id);if(!row)fail(label+'不存在','NOT_FOUND');return row!;}
function money(v:number,positive=false){const n=mistMoneyMinor(v);if(positive&&n<=0)fail('金额必须大于零');return n/100;}
function dec(v:number,label:string,positive=false){if(typeof v!=='number'||!Number.isFinite(v)||v<0||(positive&&v===0)||!/^\d{1,9}(\.\d{1,4})?$/.test(String(v)))fail(label+'须为最多四位小数的非负数');return BigInt(Math.round(v*10000));}
function rounded(n:bigint,d:bigint){return (n+d/BigInt("2"))/d;}
function amount4(v:bigint){if(v>BigInt(Number.MAX_SAFE_INTEGER))fail('金额超出安全范围');return Number(v)/10000;}
/** Decimal half-up rounding to two decimal places via exact BigInt scaling (no IEEE-754 *100 drift). */
export function roundHalfUpToCentsText(value:number|string):string{
 const raw=typeof value==='number'?(Number.isFinite(value)?String(value):fail('金额无效')):(typeof value==='string'?value.trim():fail('金额无效'));
 const match=/^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw);
 if(!match)fail('金额无效');
 const negative=match[1]==='-',intPart=match[2],fracPart=match[3]??'',exp=match[4]?Number(match[4]):0;
 if(!Number.isSafeInteger(exp))fail('金额超出安全范围');
 const digits=(intPart+fracPart).replace(/^0+/,'')||'0';
 if(digits==='0')return'0.00';
 const shift=exp-fracPart.length+2;
 let cents:bigint;
 if(shift>=0){
  if(shift>100)fail('金额超出安全范围');
  cents=BigInt(digits)*BigInt('1'+'0'.repeat(shift));
 }else{
  const k=-shift;
  if(k>digits.length+1){cents=BigInt(0);}
  else{const divisor=BigInt('1'+'0'.repeat(k));cents=rounded(BigInt(digits),divisor);}
 }
 const whole=cents/BigInt(100),frac=String(cents%BigInt(100)).padStart(2,'0');
 return`${negative&&cents>BigInt(0)?'-':''}${whole}.${frac}`;
}
function files(root:Root,ids:string[]){if(!Array.isArray(ids)||ids.length>100)fail('附件无效');for(const id of ids)item(root.files,id,'来源附件');return [...new Set(ids)];}
function enumValue<T extends string>(value:T,allowed:readonly T[],label:string){if(!allowed.includes(value))fail(label+'无效');return value;}
function source(root:Root,id:string){return item(root.orders,id,'来源订单');}
function emit(root:Root,c:MistContext,type:string,id:string,message:string,fileIds:string[]=[]){root.events.unshift({id:c.id(),entityType:type,entityId:id,at:c.now,actor:c.actorName,text:message,fileIds:[...fileIds]});}
function completeCoordinationWork(root:Root,claimId:string){for(const task of root.tasks)if(task.target.view==='claims'&&task.target.id===claimId&&/^claim-(verify|factory|recovery):/.test(task.kind))task.done=true;}
function completeClaimWork(root:Root,claimId:string,kind?:string){for(const task of root.tasks)if(task.target.view==='claims'&&task.target.id===claimId&&(kind?task.kind===kind:task.kind.startsWith('claim-execution:')||task.kind.startsWith('claim-revision:')))task.done=true;}
function claimDecisionReturn(root:Root,claim:PlatformClaim,row:PlatformClaimDisposition,c:MistContext){
 const target={view:'claims',id:claim.id},approved=row.state==='approved',type={Allowance:'折让',ReturnRefund:'退货退款',Replace:'换货补发',Repair:'返修'}[row.kind];
 notifyMist(root,c,{title:claim.code+' · '+type+(approved?'已批准':'已退回'),detail:'实际审批人 '+c.actorName+' · '+row.decisionNote,target,category:'general'},[row.requesterId]);
 const kind=(approved?'claim-execution:':'claim-revision:')+row.id;
 completeClaimWork(root,claim.id,(approved?'claim-revision:':'claim-execution:')+row.id);
 const existing=root.tasks.find(task=>task.kind===kind&&task.target.view==='claims'&&task.target.id===claim.id),title=(approved?'生成售后履行单据':'按意见修订售后处置')+' · '+claim.code+' · '+type;
 if(existing){existing.title=title;existing.due='';existing.done=false;}else root.tasks.unshift({id:c.id(),title,due:'',done:false,kind,target,assigneeIds:row.requesterId?[row.requesterId]:mistOrderOwnerIds(root,claim.orderId)});
}
export function calculatePlatformBom(lines:PlatformBomLine[],labor:number,overhead:number){if(!Array.isArray(lines)||!lines.length||lines.length>200)fail('请填写1至200条物料');let total=BigInt("0");for(const line of lines){if(!line||typeof line!=='object'||Array.isArray(line))fail('物料格式无效');text(line.description,'物料');text(line.unit,'单位');const q=dec(line.quantity,'用量',true),w=dec(line.wastagePercent,'损耗'),cost=dec(line.unitCost,'单价');if(w>BigInt("1000000"))fail('损耗率不得超过100%');const effective=rounded(q*(BigInt("1000000")+w),BigInt("1000000"));total+=rounded(effective*cost,BigInt("10000"));}return amount4(total+dec(labor,'人工成本')+dec(overhead,'费用'));}
/** Track B established basis: net cost × (1 + markup + commission); four-decimal half-up steps. */
export function calculatePlatformPricing(p:{purchaseCostCny:number;refundRate:number;exchangeRate:number;profitMargin:number;commissionRate:number;vatRate?:number}){const cost=dec(p.purchaseCostCny,'采购成本',true),refund=dec(p.refundRate,'退税率'),vat=dec(p.vatRate??13,'增值税率'),fx=dec(p.exchangeRate,'汇率',true),margin=dec(p.profitMargin,'利润加成率'),commission=dec(p.commissionRate,'佣金率');if(refund>BigInt("160000")||vat>BigInt("160000")||commission>BigInt("1000000"))fail('退税率与增值税率须在0–16%，佣金率须在0–100%');const vatBase=BigInt("1000000")+vat,net=rounded(cost*(vatBase-refund)*BigInt("10000"),vatBase*fx),profit=rounded(net*margin,BigInt("1000000")),fee=rounded(net*commission,BigInt("1000000"));return{netUsdCost:amount4(net),profitAmount:amount4(profit),commissionAmount:amount4(fee),finalUnitPrice:amount4(net+profit+fee)};}
export function platformCommandPermission(command:PlatformCommand):string|null{if(command.type.startsWith('platform.invoice.'))return'invoices:write';if(command.type.startsWith('platform.bom.'))return command.type==='platform.bom.transition'?'bom:admin':'bom:write';if(command.type==='platform.pricingParams.set')return'pricing:admin';if(command.type==='platform.fabricCost.snapshot.save')return'pricing:write';if(command.type.startsWith('platform.fabricCost.'))return'pricing:admin';if(command.type.startsWith('platform.pricing.'))return'pricing:write';if(command.type.startsWith('platform.risk.'))return riskCommandPermission(command as RiskCommand);if(command.type.startsWith('platform.employee.'))return'hr:write';if((CLAIM_COORDINATION_COMMANDS as readonly string[]).includes(command.type))return claimCoordinationPermission(command.type as ClaimCoordinationCommand['type']);if(command.type==='platform.claim.decide')return'aftersales:approve';if(command.type.startsWith('platform.claim.')||command.type==='platform.credit.issue')return'aftersales:write';if(command.type.startsWith('platform.credit.'))return'invoices:reconcile';if(command.type==='platform.assistant.saveDraft')return'ai:chat';return fail('未知平台操作');}
export function platformCreditEffectiveAmount(note:PlatformCredit){
 if(note.schemaVersion===1){if(note.currentAmount===undefined)fail('共案贷项缺少当前金额，请核对正式来源');const versions=note.sourceVersions??[];assertCreditSourceVersions(versions);const first=versions[0],latest=versions[versions.length-1];if(note.currentVersionId!==latest.id||note.sourceInvoiceId!==latest.invoiceId||note.customerId!==latest.customerId||note.currency!==latest.currency||mistMoneyMinor(note.currentAmount)!==mistMoneyMinor(latest.amount)||mistMoneyMinor(note.amount)!==mistMoneyMinor(first.amount)||mistMoneyMinor(note.originalAmount??note.amount)!==mistMoneyMinor(first.amount))fail('共案贷项账户金额与冻结版本链不一致');return money(note.currentAmount);}return money(note.amount);
}
export function platformCreditRemainingMinor(root:Root,id:string){const p=root.platform!;return mistMoneyMinor(platformCreditEffectiveAmount(item(p.credits,id,'贷项通知单')))-p.creditApplications.filter(a=>a.creditId===id&&isCreditApplicationActive(root,a)).reduce((s,a)=>s+mistMoneyMinor(a.amount),0);}
export function platformCreditRemaining(root:Root,id:string){return platformCreditRemainingMinor(root,id)/100;}
function activeClaim(claim:PlatformClaim){if(claim.state==='Cancelled'||claim.state==='Closed')fail('\u6848\u4ef6\u5df2\u7ed3\u675f\uff0c\u4e0d\u80fd\u518d\u5904\u7406\u5904\u7f6e');}
function disposition(root:Root,id:string){const claim=root.platform!.claims.find(c=>c.dispositions.some(d=>d.id===id));if(!claim)fail('索赔处置不存在','NOT_FOUND');return {claim:claim!,row:claim!.dispositions.find(d=>d.id===id)!};}
function assertReturned(root:Root,n:PlatformCredit){const p=root.platform!;const rows=p.claims.find(c=>c.id===n.claimId)?.dispositions.filter(d=>d.creditNoteId===n.id||d.id===n.dispositionId)??[];for(const row of rows)if(row.kind==='ReturnRefund'){const goods=p.claimGoods.find(g=>g.id===row.goodsId);if(!goods)fail('退货退款缺少准确履行来源');if(goods.source)assertClaimGoodsFullyReturned(root,goods.id);else if(['AwaitingReturn','PartiallyReceived'].includes(goods.state))fail('退货退款须先记录实物收货事实');}}
function consumeNumber(c:MistContext,prefix:MistBusinessNumberNeed['prefix']){const consumer=(c as MistContext&{consumeBusinessNumber?:(prefix:MistBusinessNumberNeed['prefix'])=>string}).consumeBusinessNumber;if(!consumer)fail('专业业务编号未配置，不能生成业务单据','PRECONDITION');const code=consumer(prefix);if(typeof code!=='string'||!new RegExp('^'+prefix+'-'+platformBusinessDate(c.now).slice(0,4)+'-\\d{4,}$').test(code))fail('专业业务编号与当前年度或单据类型不一致','PRECONDITION');return code;}
/** Repo prepares this exact queue inside the original workspace transaction, after replay checks. */
export function getRequiredBusinessNumberPlan(root:MistState,command:{type:string;payload:unknown}):MistBusinessNumberNeed[]{
 if(command.type==='platform.claim.create')return[{kind:'newCase',prefix:'CLM'}];
 if(command.type==='platform.credit.refund')return[{kind:'refundPV',prefix:'PV'}];
 if(command.type!=='platform.claim.execute')return[];
 const payload=command.payload as {id:string},found=root.platform?.claims.find(claim=>claim.dispositions.some(d=>d.id===payload.id)),row=found?.dispositions.find(d=>d.id===payload.id);if(!found||!row||row.state!=='approved')return[];
 const needs:MistBusinessNumberNeed[]=[];
 const receipts=(root.fulfillment as typeof root.fulfillment&{returnReceipts?:Array<{claimId:string}>})?.returnReceipts??[];if(row.kind!=='Allowance'&&!receipts.some(r=>r.claimId===found.id))needs.push({kind:'newGoods',prefix:'RT'});if(['Allowance','ReturnRefund'].includes(row.kind)&&!root.platform?.credits.some(n=>n.claimId===found.id))needs.push({kind:'newCommonCN',prefix:'CLM'});return needs;
}
export type PlatformClaimSourceOption=Omit<PlatformClaimGoodsSource,'dispositionId'|'quantity'>;
function approvedRoundAtOrBefore(order:MistState['orders'][number],anchor:string){
 const rounds=(order.governance?.rounds??[]).filter(r=>{
  if(r.status!=='approved'||!r.decidedAt)return false;
  const decidedMs=Date.parse(r.decidedAt);
  if(!Number.isFinite(decidedMs))return false;
  if(anchor.includes('T')){const anchorMs=Date.parse(anchor);return Number.isFinite(anchorMs)&&decidedMs<=anchorMs;}
  return isCalendarDay(anchor)&&mistBusinessDate(r.decidedAt)<=anchor;
 });
 return {rounds,round:rounds[rounds.length-1]};
}
function parsePositiveQty4(v:unknown):bigint|null{
 if(typeof v!=='number'||!Number.isFinite(v)||v<=0)return null;
 const s=String(v);
 if(!/^\d{1,9}(\.\d{1,4})?$/.test(s))return null;
 const [whole,frac='']=s.split('.');
 const out=BigInt(whole)*BigInt(10000)+BigInt(frac.padEnd(4,'0'));
 return out>BigInt(0)?out:null;
}
function claimBranchProductionId(root:MistState,order:MistState['orders'][number],lineId:string,branch:{productionId?:string}):string|null{
 if(branch.productionId){
  const production=root.productions.find(p=>p.id===branch.productionId);
  return production&&production.orderId===order.id&&production.lineId===lineId?production.id:null;
 }
 if(order.type!=='fabric')return null;
 if((root.productions??[]).some(p=>p.orderId===order.id&&p.lineId===lineId&&!p.closed))return null;
 return '';
}
/** Only issued CI branches (or departed domestic shipment branches for domestic VAT invoices) are eligible; no first-row or live-price guess. */
export function getPlatformClaimSourceOptions(root:MistState,claimId:string):PlatformClaimSourceOption[]{
 const claim=root.platform?.claims.find(row=>row.id===claimId);if(!claim)return[];const invoice=root.invoices.find(i=>i.id===claim.invoiceId),order=root.orders.find(o=>o.id===claim.orderId);if(!invoice||!isActiveMistInvoice(invoice)||invoice.financeStatus==='rejected'||!order||invoice.orderId!==order.id)return[];
 if(invoice.invoiceKind==='domestic_vat'){
  if(order.tradeScope!=='domestic')return[];
  const allShipments=root.fulfillment?.shipments??[];
  const candidates=invoice.domesticShipmentId?allShipments.filter(s=>s.id===invoice.domesticShipmentId):allShipments;
  const shipments=candidates.filter(s=>s.state==='departed'&&s.customerId===order.customerId&&isDomesticShipmentPure(root,s)&&s.lines.some(l=>l.orderId===order.id));
  if(!shipments.length)return[];
  const documentId=`domestic:${invoice.id}`;
  const grouped=new Map<string,{option:PlatformClaimSourceOption;qty4:bigint;conflict:boolean}>();
  for(const shipment of shipments){
   const anchor=shipment.departedAt||invoice.issuedAt;
   if(!anchor)return[];
   const {rounds,round}=approvedRoundAtOrBefore(order,anchor);
   if(!round||round.snapshot.currency!==invoice.currency||round.snapshot.customerId!==order.customerId)return[];
   for(const branch of shipment.lines.filter(l=>l.orderId===order.id)){
    const line=round.snapshot.lines.find(l=>l.id===branch.lineId),qty4=parsePositiveQty4(branch.quantity);
    if(!line||qty4===null)continue;
    const productionId=claimBranchProductionId(root,order,line.id,branch);
    if(productionId===null)continue;
    const key=`${line.id}\0${productionId}`,existing=grouped.get(key);
    if(!existing){
     grouped.set(key,{option:{schemaVersion:1 as const,claimId:claim.id,invoiceId:invoice.id,documentId,orderId:order.id,lineId:line.id,shipmentId:shipment.id,productionId,customerId:order.customerId,currency:invoice.currency,name:line.name,style:line.style,unit:line.unit,unitPrice:line.price,sourceQuantity:Number(qty4)/10000,sourceAmount:lineAmount(Number(qty4)/10000,line.price),orderApprovedVersion:rounds.length},qty4,conflict:false});
    }else if(existing.conflict||existing.option.unitPrice!==line.price||existing.option.currency!==invoice.currency||existing.option.unit!==line.unit||existing.option.name!==line.name||existing.option.style!==line.style||existing.qty4+qty4>BigInt('9999999999999')){
     existing.conflict=true;
    }else{
     existing.qty4+=qty4;
     const totalQty=Number(existing.qty4)/10000;
     existing.option.sourceQuantity=totalQty;
     existing.option.sourceAmount=lineAmount(totalQty,existing.option.unitPrice);
     existing.option.orderApprovedVersion=Math.max(existing.option.orderApprovedVersion,rounds.length);
    }
   }
  }
  return [...grouped.values()].filter(entry=>!entry.conflict).map(entry=>entry.option);
 }
 const documents=root.fulfillment?.documents.filter(d=>d.type==='CI'&&d.invoiceId===invoice.id&&d.orderId===order.id&&d.status==='issued')??[];if(documents.length!==1)return[];const document=documents[0],shipment=root.fulfillment?.shipments.find(s=>s.id===document.shipmentId);if(!shipment||shipment.state!=='departed'||shipment.customerId!==order.customerId||!document.issuedAt)return[];
 const {rounds,round}=approvedRoundAtOrBefore(order,document.issuedAt);if(!round||round.snapshot.currency!==invoice.currency||round.snapshot.customerId!==order.customerId)return[];
 return shipment.lines.filter(l=>l.orderId===order.id).flatMap(branch=>{const line=round.snapshot.lines.find(l=>l.id===branch.lineId);if(!line)return[];const productionId=claimBranchProductionId(root,order,line.id,branch);if(productionId===null)return[];return[{schemaVersion:1 as const,claimId:claim.id,invoiceId:invoice.id,documentId:document.id,orderId:order.id,lineId:line.id,shipmentId:shipment.id,productionId,customerId:order.customerId,currency:invoice.currency,name:line.name,style:line.style,unit:line.unit,unitPrice:line.price,sourceQuantity:branch.quantity,sourceAmount:lineAmount(branch.quantity,line.price),orderApprovedVersion:rounds.length}];});
}
function freezeGoodsSource(root:Root,claim:PlatformClaim,row:PlatformClaimDisposition):PlatformClaimGoodsSource{
 const options=getPlatformClaimSourceOptions(root,claim.id),hasLine=row.sourceLineId!==undefined&&row.sourceLineId!=='',hasProd=row.sourceProductionId!==undefined;
 const selected=options.filter(s=>(!hasLine||s.lineId===row.sourceLineId)&&(!hasProd||(s.productionId||'')===(row.sourceProductionId||'')));if(selected.length!==1)fail('请选择来源单据中的准确商品和出运分支；缺少正式来源不能推定退货');const selectedSource=selected[0];if(row.unit!==selectedSource.unit)fail('退回单位必须与来源票条目一致，不自动换算');const frozen={...selectedSource,dispositionId:row.id,quantity:row.quantity};assertSourceQuantity(root,frozen);return frozen;
}
function assertSourceQuantity(root:Root,selected:PlatformClaimGoodsSource){
 const selectedProductionId=selected.productionId||'';
 let used=BigInt('0'),orderBranchUsed=BigInt('0');for(const goods of root.platform?.claimGoods??[]){
  if(goods.source){if(goods.source.lineId===selected.lineId&&(goods.source.productionId||'')===selectedProductionId){const qty=dec(goods.quantity,'历史已执行数量',true);if(goods.source.invoiceId===selected.invoiceId||goods.source.shipmentId===selected.shipmentId)used+=qty;if(goods.source.orderId===selected.orderId)orderBranchUsed+=qty;}continue;}
  const historicalClaim=root.platform?.claims.find(claim=>claim.id===goods.claimId);if(!historicalClaim)continue;
  const sameInvoice=historicalClaim.invoiceId===selected.invoiceId,sameOrder=historicalClaim.orderId===selected.orderId;if(!sameInvoice&&!sameOrder)continue;
  const historicalDisposition=historicalClaim.dispositions.find(row=>row.id===goods.dispositionId);if(!historicalDisposition||historicalDisposition.state!=='Executed'||!goods.unit)fail('来源票有无法核实的历史实物处置，请人工核对数量');
  const quantity=dec(goods.quantity,'历史已执行数量',true),matches=getPlatformClaimSourceOptions(root,historicalClaim.id).filter(source=>source.unit===goods.unit);if(matches.length!==1)fail('来源票历史实物处置缺少准确条目映射，不能在多个同单位分支中自动分配，请人工核对');
  if(matches[0].lineId===selected.lineId&&(matches[0].productionId||'')===selectedProductionId){if(sameInvoice)used+=quantity;if(sameOrder)orderBranchUsed+=quantity;}
 }
 const requested=dec(selected.quantity,'退回数量',true);
 if(used+requested>dec(selected.sourceQuantity,'来源票条目数量',true))fail('累计退回处置数量超过来源票准确条目及出运分支数量');
 const orderBranchDeparted=(root.fulfillment?.shipments??[]).filter(s=>s.state==='departed').flatMap(s=>s.lines).filter(l=>l.orderId===selected.orderId&&l.lineId===selected.lineId&&(l.productionId||'')===selectedProductionId).reduce((sum,l)=>sum+dec(l.quantity,'已离港出运数量',true),BigInt('0'));
 if(orderBranchUsed+requested>orderBranchDeparted)fail('累计退回处置数量超过该订单出运分支实际已离港总量');
}
export function frozenDisposition(row:PlatformClaimDisposition){if(!row.snapshot||!row.requesterId||!row.reviewerId||!row.submittedAt)fail('处置缺少可核实的提交审批快照');let frozen:any;try{frozen=JSON.parse(row.snapshot!);}catch{fail('处置审批快照已损坏');}if(frozen.kind!==row.kind||frozen.amount!==row.amount||frozen.quantity!==row.quantity||frozen.unit!==row.unit||frozen.destination!==row.returnDisposition||frozen.basis!==row.basis||canonicalCreditDocument(frozen.goodsSource??null)!==canonicalCreditDocument(row.goodsSource??null))fail('处置内容与批准快照不一致','CONFLICT');return frozen;}
function assertGoodsSourceDocumentId(invoice:Pick<MistState['invoices'][number],'id'|'invoiceKind'>|undefined,source:Pick<PlatformClaimGoodsSource,'documentId'>){
 if(!invoice)return;
 if(invoice.invoiceKind==='domestic_vat'){if(source.documentId!==`domestic:${invoice.id}`)fail('内销实物处置来源标识与国内发票不一致');}
 else if(source.documentId.startsWith('domestic:'))fail('出口实物处置来源不能使用内销单据标识');
}
export function getExecutedClaimGoodsSource(root:MistState,goodsId:string){const p=root.platform;if(!p)fail('售后履行来源不存在');const goods=item(p!.claimGoods,goodsId,'退回履行单'),claim=item(p!.claims,goods.claimId,'客诉案件'),row=item(claim.dispositions,goods.dispositionId,'来源处置');if(claim.state==='Cancelled'||row.state!=='Executed'||row.reviewDecision!=='approved'||row.goodsId!==goods.id||!goods.source||!row.goodsSource)fail('退回履行缺少真实已批准执行来源');frozenDisposition(row);const source=goods.source!;if(canonicalCreditDocument(source)!==canonicalCreditDocument(row.goodsSource)||source.claimId!==claim.id||source.dispositionId!==row.id||source.invoiceId!==claim.invoiceId||source.orderId!==claim.orderId||source.quantity!==goods.quantity||source.unit!==goods.unit)fail('退回履行与冻结审批来源不一致');assertGoodsSourceDocumentId(root.invoices.find(i=>i.id===claim.invoiceId),source);return{claim,disposition:row,goods,source};}
function appendCommonCredit(root:Root,claim:PlatformClaim,row:PlatformClaimDisposition,frozen:any,c:MistContext):PlatformCredit{
 if(!c.actorId||!row.decidedById||row.decidedById!==row.reviewerId||!row.decidedBy||!row.decidedAt)fail('共案贷项缺少真实审批决定主体');
 const p=root.platform!,same=p.credits.filter(n=>n.claimId===claim.id);if(same.length>1||same.some(n=>n.schemaVersion!==1))fail('案件已有旧版贷项账户，不能自动选择、合并或迁移；请人工核对');
 const previous=same[0],versions=previous?.sourceVersions??[];if(previous){assertCreditSourceVersions(versions);if(previous.sourceInvoiceId!==claim.invoiceId||previous.customerId!==frozen.customerId||previous.currency!==frozen.currency||previous.currentVersionId!==versions[versions.length-1].id||mistMoneyMinor(platformCreditEffectiveAmount(previous))!==mistMoneyMinor(versions[versions.length-1].amount))fail('共案贷项账户与冻结来源不一致');}
 const line:PlatformCreditSourceLine={dispositionId:row.id,kind:row.kind as PlatformCreditSourceLine['kind'],amount:row.amount,currency:frozen.currency,basis:row.basis,requesterId:row.requesterId!,reviewerId:row.reviewerId!,submittedAt:row.submittedAt!,decidedById:row.decidedById,decidedBy:row.decidedBy,decidedAt:row.decidedAt,decisionNote:row.decisionNote!,approvalSnapshot:row.snapshot!,reviewFileIds:[...(row.reviewFileIds??[])],...(row.goodsSource?{goodsSource:structuredClone(row.goodsSource)}:{})};
 const latest=versions[versions.length-1],lines=[...(latest?.lines??[]),line];if(latest?.lines.some(l=>l.dispositionId===row.id))fail('批准处置已计入共案账户，不能重复增加金额');
 const amount=lines.reduce((sum,l)=>sum+mistMoneyMinor(l.amount),0)/100;
 const version:PlatformCreditSourceVersion={id:c.id(),version:versions.length+1,...(latest?{previousVersionId:latest.id}:{}),amount,currency:frozen.currency,claimId:claim.id,claimCode:claim.code,invoiceId:claim.invoiceId,invoiceCode:frozen.invoice,orderId:claim.orderId,orderCode:frozen.order,customerId:frozen.customerId,customerName:frozen.customerName,orderApprovedVersion:frozen.orderApprovedVersion,lines,createdAt:c.now,createdById:c.actorId,createdBy:c.actorName,reason:'新增已批准处置 '+row.id};
 const sourceVersions=appendClaimCreditSourceVersion(versions,version);
 if(previous){previous.sourceVersions=sourceVersions;previous.currentAmount=amount;previous.currentVersionId=version.id;return previous;}
 const note:PlatformCredit={id:c.id(),code:consumeNumber(c,'CLM'),claimId:claim.id,dispositionId:row.id,customerId:frozen.customerId,currency:frozen.currency,amount:row.amount,originalAmount:row.amount,currentAmount:amount,sourceInvoiceId:claim.invoiceId,schemaVersion:1,sourceVersions,currentVersionId:version.id,createdAt:c.now,printVersions:[]};p.credits.push(note);return note;
}
export function canEditPlatformClaimDraft(row:PlatformClaimDisposition){return row.state==='Draft'&&!row.submittedAt&&!row.snapshot&&!row.requesterId&&!row.reviewerId&&!row.reviewDecision&&!row.decidedById&&!row.decidedAt&&!row.cancelledAt&&!row.cancelReason&&!row.goodsSource&&!row.reviewFileIds?.length&&!row.creditNoteId&&!row.goodsId&&!row.supersededById;}
export function allowedClaimReturnDispositions(kind:PlatformClaimDisposition['kind']):ReadonlyArray<'Scrap'|'Repair'>{
 if(kind==='Repair')return['Repair'];
 if(kind==='ReturnRefund'||kind==='Replace')return['Scrap'];
 return[];
}
function assertClaimReturnDispositionSupported(kind:PlatformClaimDisposition['kind'],returnDisposition:PlatformClaimDisposition['returnDisposition']){
 if(kind==='Allowance')return;
 enumValue(returnDisposition,['Scrap','Replace','Repair'],'退回去向');
 if(!allowedClaimReturnDispositions(kind).includes(returnDisposition as 'Scrap'|'Repair')){
  fail(kind==='Repair'?'返修处置的退回去向须为返修':'当前闭环仅支持退货退款与换货补发采用报废去向，请先修改或重新修订处置');
 }
}
function claimDraftValues(root:Root,v:PlatformClaimDispositionInput):PlatformClaimDispositionInput{
 const kind=enumValue(v.kind,['Allowance','ReturnRefund','Replace','Repair'],'处置方式'),needsMoney=['Allowance','ReturnRefund'].includes(kind),needsGoods=kind!=='Allowance';
 if(needsMoney)money(v.amount,true);else if(v.amount!==0)fail('换货补发及返修不直接产生金额');
 if(needsGoods){dec(v.quantity,'数量',true);text(v.unit,'单位');assertClaimReturnDispositionSupported(kind,v.returnDisposition);}else if(v.quantity!==0)fail('折让不产生退货数量');
 const returnDisposition=needsGoods?v.returnDisposition:'';
 const sourceLineId=v.sourceLineId?text(v.sourceLineId,'来源条目'):undefined;
 const sourceProductionId=v.sourceProductionId===undefined?undefined:v.sourceProductionId===''?'':text(v.sourceProductionId,'来源生产分支');
 return{kind,amount:v.amount,quantity:v.quantity,unit:text(v.unit,'单位',false),returnDisposition,basis:text(v.basis,'处置依据'),fileIds:files(root,v.fileIds),...(sourceLineId!==undefined?{sourceLineId}:{}),...(sourceProductionId!==undefined?{sourceProductionId}:{})};
}
export function getPlatformReviews(root:Root):MistReviewTask[]{return[...getClaimReviews(root),...getRiskReviews(root as MistState)];}
function getClaimReviews(root:Root):MistReviewTask[]{return(root.platform?.claims??[]).flatMap(claim=>claim.dispositions.filter(d=>d.submittedAt&&d.reviewerId&&d.requesterId&&d.snapshot&&!(d.state==='Cancelled'&&!d.reviewDecision)&&!(d.state==='pending'&&['Cancelled','Closed'].includes(claim.state))).map(d=>{const display=claimReviewDisplay(d.snapshot!);return {id:'claim:'+d.id,kind:'claim' as const,entityId:d.id,title:display.title,requesterId:d.requesterId!,reviewerIds:[d.reviewerId!],status:d.state==='pending'?'pending' as const:d.reviewDecision??(d.state==='rejected'||d.state==='Cancelled'?'rejected' as const:'approved' as const),submittedAt:d.submittedAt!,decision:d.state==='pending'?undefined:reviewDecision(d.decidedBy,d.decidedAt,d.decisionNote),requiredPermission:'aftersales:approve',fileIds:[...(d.reviewFileIds??d.fileIds)],target:{view:'claims',id:claim.id},details:[...(d.cancelReason?[{label:'\u64a4\u9500\u8bf4\u660e',value:d.cancelReason}]:[]),...display.details]};}));}
export function applyPlatformCommand(root:Root,command:PlatformCommand,c:MistContext):MistCommandResult{if(!command||typeof command.type!=='string')fail('未知平台操作');platformCommandPermission(command);if(!isRecord(command.payload))fail('操作格式无效');const actorId=typeof c.actorId==='string'?c.actorId.trim():'';if(!actorId)fail('无法确认当前账号','PRECONDITION');const trimmedCtx:MistContext={...c,actorId};const hadOwnPlatform=Object.prototype.hasOwnProperty.call(root,'platform');const prevPlatform=root.platform;const p=root.platform??(root.platform=createPlatformState(trimmedCtx,root));const v=command.payload;try{switch(command.type){
// 旧独立 CI 草稿 / 签发：页面已停用、不向 Agent 登记（scripts/gen-mist-command-catalog.mjs#AGENT_EXCLUDED_COMMANDS），保留以兼容历史草稿与既有开票校验。
case'platform.invoice.save':{const v=command.payload;const owner=source(root,v.orderId);assertMistOrderOpen(root as MistState,owner.id);if(owner.replacementSource)fail('补发订单不生成客户应收');if(owner.governance?.contract.kind==='internal')fail('内部订单不生成销售发票');if(isDomesticOrder(owner))fail('纯内销订单请通过国内发票流程开票');const row=v.id?item(p.invoiceDrafts,v.id,'发票草稿'):undefined;if(row?.state==='Issued')fail('已签发发票不可修改');if(!row&&p.invoiceDrafts.length>=2000)fail('发票草稿已达上限（最多 2000 条），请清理后再试','LIMIT_EXCEEDED');const value={id:row?.id??c.id(),orderId:v.orderId,due:day(v.due,'到期日'),amount:money(v.amount,true),note:text(v.note,'说明',false),state:'Draft' as const,createdAt:row?.createdAt??c.now};if(row)Object.assign(row,value);else p.invoiceDrafts.unshift(value);return{id:value.id};}
case'platform.invoice.issue':{const draft=item(p.invoiceDrafts,command.payload.id,'发票草稿');if(draft.state!=='Draft')fail('草稿已签发，请勿重复开票','CONFLICT');const draftOrder=source(root,draft.orderId);if(draftOrder.replacementSource)fail('补发订单不生成客户应收');if(draftOrder.governance?.contract.kind==='internal')fail('内部订单不生成销售发票');if(isDomesticOrder(draftOrder))fail('纯内销订单请通过国内发票流程开票');const order=assertMistOrderApproved(root,draft.orderId);const condition=shipmentReceivableDueCondition(order.governance?.contract);if(condition)fail(condition.kind==='letterOfCredit'?'信用证订单请从出运单据中心签发CI':'验收账期订单请从出运单据中心签发CI');const due=day(draft.due,'到期日'),issuedAt=platformBusinessDate(c.now);if(due<issuedAt)fail('到期日不能早于开票日期');if(root.invoices.some(i=>i.orderId===order.id&&!i.voidedAt&&i.financeStatus!=='rejected'&&i.currency!==order.currency))fail('该订单已存在其他币种的有效发票，不能混币种开票','CONFLICT');const capProblem=orderInvoiceCapProblem(root as MistState,order,{amount:draft.amount});if(capProblem)fail(capProblem==='total'?'开票金额超过订单尚未开票金额':capProblem);if(root.invoices.length>=20000)fail('应收发票台账已达上限（最多 20000 条），请联系管理员归档后再建','LIMIT_EXCEEDED');const id=c.id(),code='CI-'+issuedAt.slice(0,4)+'-'+id;root.invoices.push({id,code,orderId:order.id,order:order.code,customerId:order.customerId,customer:order.customer,due,amount:draft.amount,open:draft.amount,currency:order.currency,issuedById:actorId,issuedAt});draft.state='Issued';draft.invoiceId=id;emit(root,trimmedCtx,'invoice',id,'签发商业发票 '+code);return{id,invoiceId:id};}
case'platform.bom.save':{const v=command.payload;if(!Array.isArray(v.lines))fail('请填写1至200条物料');const old=v.id?item(p.boms,v.id,'BOM'):undefined;if(old&&old.state!=='Draft')fail('只有草稿BOM可以修改');if(!old&&p.boms.length>=MAX_PLATFORM_BOMS)fail(`BOM 记录已达上限（最多 ${MAX_PLATFORM_BOMS} 条），请联系管理员清理后再试`,'LIMIT_EXCEEDED');
 // Anchor: an order (optionally one of its lines), a product file, or a development version. At least one is required.
 const order=v.orderId?source(root,v.orderId):undefined,line=v.lineId?(root.orderLines.find(l=>l.id===v.lineId&&l.orderId===order?.id)||fail('订单条目不属于来源订单')):undefined;
 const product=v.productId?item(root.market.products,v.productId,'产品档案'):undefined,version=v.versionId?(root.versions.find(x=>x.id===v.versionId&&(!v.devId||x.devId===v.devId))||fail('开发版本不存在')):undefined;
 if(!order&&!product&&!version)fail('请选择来源订单条目、产品档案或开发版本');
 const orderChanged=!old||old.orderId!==(order?.id||'');
 if(order&&orderChanged&&isBomOrderTerminated(order)){
  const voided=order.governance?.status==='void'||order.state==='已作废';
  fail(voided?'来源订单已作废，不能关联参考成本':'来源订单已取消，不能关联参考成本','PRECONDITION');
 }
 const productChanged=!old||(old.productId||'')!==(product?.id||'');
 if(product&&productChanged&&product.status==='archived')fail('来源产品档案已归档，不能关联参考成本','PRECONDITION');
 const currency=text(v.currency,'币种').toUpperCase();if(!/^[A-Z]{3}$/.test(currency))fail('币种须为三位字母');if(order&&currency!==order.currency&&currency!=='CNY')fail('成本币种须为订单币种或CNY，不自动假定换算汇率');
 const versionChanged=!old||(old.versionId||'')!==(version?.id||'');
 if(version&&versionChanged){
  const dev=root.devs.find(d=>d.id===version.devId);
  if(dev&&(dev as {closure?:{kind?:string}}).closure?.kind==='cancelled')fail('来源开发案已取消，不能关联参考成本','PRECONDITION');
 }
 const unit=v.unit!==undefined?text(v.unit,'成品计价单位',true,20):line?.unit||product?.unit||(!orderChanged&&!productChanged&&!versionChanged?old?.unit:undefined);
 const total=calculatePlatformBom(v.lines,v.labor,v.overhead);
 const row:PlatformBom={id:old?.id??c.id(),code:old?old.code:'BOM-'+platformBusinessDate(c.now).slice(0,4)+'-'+c.id(),orderId:order?.id||'',...(line?{lineId:line.id}:{}),...(product?{productId:product.id}:{}),...(version?{devId:version.devId,versionId:version.id}:{}),...(unit?{unit}:{}),description:text(v.description,'BOM说明'),currency,lines:v.lines.map(l=>({description:l.description.trim(),quantity:l.quantity,unit:l.unit.trim(),wastagePercent:l.wastagePercent,unitCost:l.unitCost})),labor:v.labor,overhead:v.overhead,total,state:'Draft',createdAt:old?.createdAt??c.now};
 if(old){delete old.lineId;delete old.productId;delete old.devId;delete old.versionId;delete old.unit;Object.assign(old,row);}else p.boms.unshift(row);return{id:row.id};}
case'platform.bom.transition':{const v=command.payload,row=item(p.boms,v.id,'BOM');enumValue(v.state,['Confirmed','Archived'],'BOM状态');if(row.state==='Archived'||(v.state==='Confirmed'&&row.state!=='Draft'))fail('BOM状态转换无效');if(v.state==='Confirmed'){const ord=row.orderId?root.orders.find(o=>o.id===row.orderId):undefined;if(ord&&isBomOrderTerminated(ord))fail(ord.governance?.status==='void'||ord.state==='已作废'?'来源订单已作废，不能确认BOM':'来源订单已取消，不能确认BOM','PRECONDITION');const prod=row.productId?root.market?.products?.find(pr=>pr.id===row.productId):undefined;if(prod&&prod.status==='archived')fail('来源产品档案已归档，不能确认BOM','PRECONDITION');const dev=row.devId?root.devs.find(d=>d.id===row.devId):undefined;if(dev&&(dev as {closure?:{kind?:string}}).closure?.kind==='cancelled')fail('来源开发案已取消，不能确认BOM','PRECONDITION');}row.state=v.state;emit(root,c,'bom',row.id,'BOM状态 '+v.state);return{id:row.id};}
case'platform.pricing.save':{const v=command.payload;
 if(p.pricing.length>=MAX_PLATFORM_PRICING)fail(`定价试算记录已达上限（最多 ${MAX_PLATFORM_PRICING} 条），请联系管理员清理后再试`,'LIMIT_EXCEEDED');
 // Source: exactly one approved order or one quotation line. The quotation's family gives the standard parameters.
 const quote=v.quotationId?item(root.market.quotations,v.quotationId,'来源报价'):undefined,qline=quote?(quote.lines.find(l=>l.id===v.lineId)||fail('报价条目不存在')):undefined;
 if(!!v.orderId===!!quote)fail('请选择来源订单或来源报价条目之一');
 if(quote&&(quote.status!=='Draft'||quote.convertedOrderId))fail('仅未转单的报价草稿可保存定价试算','PRECONDITION');
 const order=v.orderId?source(root,v.orderId):undefined,family:'garment'|'fabric'=order?order.type:(qline!.family==='fabric'?'fabric':'garment');
 if(order&&isBomOrderTerminated(order))fail(order.governance?.status==='void'||order.state==='已作废'?'来源订单已作废，不能保存定价试算':'来源订单已取消，不能保存定价试算','PRECONDITION');
 const currency=(v.currency?text(v.currency,'报价币种',true,3):quote?.currency||'USD').toUpperCase();if(!/^[A-Z]{3}$/.test(currency)||currency==='CNY')fail('试算币种须为外币三位代码');
 if(quote&&currency!==quote.currency)fail(`报价币种为 ${quote.currency}，试算须按同一币种`);
 const calc=calculatePlatformPricing(v),current=applicablePricingParams(p.pricingParams,family,platformBusinessDate(c.now)),params=current?freezePricingParams(current):undefined,deviation=text(v.deviationReason??'','偏离理由',false,1000);
 const fabricCostSnapshotId=v.fabricCostSnapshotId?text(v.fabricCostSnapshotId,'面料核价快照编号',true,120):undefined;
 if(fabricCostSnapshotId&&!(p.fabricCostSnapshots??[]).some(s=>s.id===fabricCostSnapshotId))fail('关联的面料核价快照不存在','NOT_FOUND');
 if(markupBelowStandard(v.profitMargin,params)&&!deviation)fail(`成本加成率 ${v.profitMargin}% 低于${PRICING_PARAM_FAMILY_LABEL[family]}标准 ${params!.profitMargin}%（V${params!.version}），请填写偏离理由`);
 const frozenUnit=qline?.unit?.trim()||undefined;
 const row:PlatformPricing={orderId:order?.id||'',...(quote?{quotationId:quote.id,lineId:qline!.id}:{}),...(frozenUnit?{unit:frozenUnit}:{}),...(currency!=='USD'?{currency}:{}),purchaseCostCny:v.purchaseCostCny,refundRate:v.refundRate,exchangeRate:v.exchangeRate,profitMargin:v.profitMargin,commissionRate:v.commissionRate,id:c.id(),basis:text(v.basis,'汇率及退税依据'),...calc,createdAt:c.now,...(params?{params}:{}),...(markupBelowStandard(v.profitMargin,params)?{deviationReason:deviation}:{}),...(fabricCostSnapshotId?{fabricCostSnapshotId}:{})};
 p.pricing.unshift(row);
 const sourceCode=order?.code||`${quote!.code} · ${qline!.style||qline!.name}`;
 if(row.deviationReason)emit(root,c,'pricing',row.id,`定价试算 ${sourceCode} 成本加成 ${v.profitMargin}% 低于标准 ${params!.profitMargin}%（V${params!.version}）；理由：${row.deviationReason}`);
 return{id:row.id};}
case'platform.pricing.apply':{
 // Write a quote-line trial back as the line's proposed price. Like costing, this resets approval on the draft.
 const row=item(p.pricing,command.payload.id,'定价记录');if(!row.quotationId||!row.lineId)fail('只有来源为报价条目的试算可以带回报价');
 const q=item(root.market.quotations,row.quotationId,'来源报价'),line=q.lines.find(l=>l.id===row.lineId)||fail('报价条目不存在');
 if(q.status!=='Draft'||q.approval?.status==='pending'||q.convertedOrderId)fail('仅未提交的报价草稿可写入价格','PRECONDITION');
 if((row.currency||'USD')!==q.currency)fail('试算币种与报价不一致','CONFLICT');
 if(row.unit&&row.unit!==line.unit?.trim())fail(`试算计价单位（${row.unit}）与当前报价条目单位（${line.unit||'未填写'}）不一致`,'CONFLICT');
 // Quote prices carry two decimals; the trial's four-decimal price is rounded half up.
 const price=roundHalfUpToCentsText(row.finalUnitPrice);
 if(price==='0.00'||price.startsWith('-'))fail('试算单价四舍五入后须大于 0.00，不能写入报价','VALIDATION');
 const note=text(command.payload.note,'写入说明',true,500);
 if(q.approval&&(q.approvalHistory?.length||0)>=100)fail('单份报价审批历史已达上限（最多 100 条），请新建报价版本','LIMIT_EXCEEDED');
 line.price=price;line.amount=marketLineAmount(line.qty,line.price);line.pricingTrialId=row.id;
 if(typeof row.netUsdCost==='number'&&Number.isFinite(row.netUsdCost)&&row.netUsdCost>=0){
  line.cost=row.netUsdCost.toFixed(4);
  line.costBasis='unverified';
 }
 q.total=marketSum(q.lines.map(l=>l.amount));
 if(q.approval){q.approvalHistory=[...(q.approvalHistory||[]),q.approval];q.approval=null;}q.requiresApproval=true;q.updatedAt=c.now;
 row.appliedAt=c.now;row.appliedBy=c.actorName;
 emit(root,c,'quotation',q.id,`按定价试算写入 ${line.style||line.name} 单价 ${price} ${q.currency}：${note}`);
 return{id:q.id};}
case'platform.pricingParams.set':{const v=command.payload,family=enumValue(v.family,['garment','fabric'] as const,'板块'),profitMargin=normalizePricingPercent(v.profitMargin,PRICING_PARAM_MAX.profitMargin),commissionRate=normalizePricingPercent(v.commissionRate,PRICING_PARAM_MAX.commissionRate);if(profitMargin===null)fail(`标准成本加成率须为 0–${PRICING_PARAM_MAX.profitMargin} 之间的数字，最多两位小数`);if(commissionRate===null)fail(`标准佣金率须为 0–${PRICING_PARAM_MAX.commissionRate} 之间的数字，最多两位小数`);const effectiveFrom=day(v.effectiveFrom);if(effectiveFrom<platformBusinessDate(c.now))fail('生效日不能早于今天；参数不追溯已保存的定价记录');const reason=text(v.reason,'调整原因',true,1000);if(p.pricingParams.length>=2000)fail('定价标准参数版本已达上限（最多 2000 条），请联系管理员归档后再建','LIMIT_EXCEEDED');const version=p.pricingParams.filter(r=>r.family===family).length+1;const row:PricingParamVersion={id:c.id(),family,version,profitMargin,commissionRate,effectiveFrom,reason,createdAt:c.now,createdBy:c.actorName,createdById:actorId};p.pricingParams.push(row);emit(root,c,'pricing',row.id,`设置${PRICING_PARAM_FAMILY_LABEL[family]}定价标准参数 V${version}：成本加成 ${profitMargin}%、佣金 ${commissionRate}%，${effectiveFrom} 起生效；原因：${reason}`);return{id:row.id};}
case'platform.fabricCost.material.save':{
 const mats=Array.isArray(p.fabricCostMaterials)?p.fabricCostMaterials:[];
 let norm:ReturnType<typeof normalizeFabricCostMaterialInput>;
 try{norm=normalizeFabricCostMaterialInput(command.payload);}catch(err){if(err instanceof FabricCostError)fail(err.message,err.code);throw err;}
 const existing=norm.id?item(mats,norm.id,'原料参考单价'):undefined;
 if(!existing&&mats.length>=2000)fail('面料原料目录已达上限（最多 2000 条），请联系管理员清理后再建','LIMIT_EXCEEDED');
 if(existing&&existing.fiberKey.toLowerCase()!==norm.fiberKey.toLowerCase()){
  const oldFiberKey=existing.fiberKey.toLowerCase();
  const hasSameFiberBackup=mats.some(m=>m.id!==existing.id&&m.fiberKey.toLowerCase()===oldFiberKey);
  const referencingStandards=hasSameFiberBackup?[]:(p.fabricCostStandards??[]).filter(std=>std.active&&referencedFabricCostFiberKeys(std).includes(oldFiberKey));
  if(referencingStandards.length){
   const names=referencingStandards.slice(0,3).map(s=>`${s.supplierName} V${s.version}`).join('、');
   fail(`原料「${existing.name}（${existing.fiberKey}）」正被启用中的核价标准（${names}${referencingStandards.length>3?' 等':''}）引用，请先停用或调整相关核价标准后再更改纤维键`,'PRECONDITION');
  }
 }
 const row:FabricCostMaterial={...norm,id:existing?.id??c.id(),updatedAt:c.now,updatedBy:c.actorName};
 const targetMats=(p.fabricCostMaterials??=[]);
 if(existing){const idx=targetMats.indexOf(existing);targetMats[idx]=row;}else targetMats.unshift(row);
 emit(root,c,'pricing',row.id,`${existing?'更新':'新增'}原料参考单价 ${row.name}（${row.fiberKey}）：${row.pricePerKg} CNY/kg`);
 return{id:row.id};
}
case'platform.fabricCost.material.delete':{
 const mats=Array.isArray(p.fabricCostMaterials)?p.fabricCostMaterials:[];
 const row=item(mats,text(command.payload.id,'原料编号',true,120),'原料参考单价');
 const fiberKey=row.fiberKey.toLowerCase();
 const hasSameFiberBackup=mats.some(m=>m.id!==row.id&&m.fiberKey.toLowerCase()===fiberKey);
 const referencingStandards=hasSameFiberBackup?[]:(p.fabricCostStandards??[]).filter(std=>std.active&&referencedFabricCostFiberKeys(std).includes(fiberKey));
 if(referencingStandards.length){
  const names=referencingStandards.slice(0,3).map(s=>`${s.supplierName} V${s.version}`).join('、');
  fail(`原料「${row.name}（${row.fiberKey}）」正被启用中的核价标准（${names}${referencingStandards.length>3?' 等':''}）引用，请先停用或调整相关核价标准后再删除`,'PRECONDITION');
 }
 p.fabricCostMaterials=mats.filter(m=>m.id!==row.id);
 emit(root,c,'pricing',row.id,`删除原料参考单价 ${row.name}（${row.fiberKey}）`);
 return{id:row.id};
}
case'platform.fabricCost.standard.save':{
 const standards=Array.isArray(p.fabricCostStandards)?p.fabricCostStandards:[];
 let norm:ReturnType<typeof normalizeFabricCostStandardInput>;
 try{norm=normalizeFabricCostStandardInput(command.payload);}catch(err){if(err instanceof FabricCostError)fail(err.message,err.code);throw err;}
 const existing=norm.id?item(standards,norm.id,'面料核价标准'):undefined;
 if(norm.supplierId){
  const sup=root.market.suppliers.find(s=>s.id===norm.supplierId);
  if(!sup)fail('关联的供应商不存在','NOT_FOUND');
  if(norm.supplierId!==existing?.supplierId){
   const unavail=sup.status?productionSupplierUnavailableReason(sup,mistBusinessDate(c.now)):'';
   if(unavail)fail(unavail,'PRECONDITION');
   const archivedRel=(root.market.relations??[]).find(r=>r.supplierId===norm.supplierId&&r.status==='archived');
   if(archivedRel)fail(`${archivedRel.name||sup.name} 关系档案已归档，不能新建或改挂面料核价标准`,'PRECONDITION');
   const holdReason=relationHoldReason(root,{supplierId:norm.supplierId});
   if(holdReason)fail(holdReason,'PRECONDITION');
  }
 }
 if(!existing&&standards.length>=2000)fail('面料核价标准已达上限（最多 2000 条），请联系管理员清理后再建','LIMIT_EXCEEDED');
 const {id:_dropId,version:_dropVer,...rest}=norm;
 if(existing&&(p.fabricCostSnapshots??[]).some(s=>s.standardId===existing.id)){
  const requestedBump=norm.version!==undefined&&norm.version!==existing.version;
  if(requestedBump||fabricCostStandardDefinitionKey(existing)!==fabricCostStandardDefinitionKey(rest)){
   fail(`核价标准「${existing.supplierName} V${existing.version}」已被历史核价快照引用，不能原地修改费率、规则或版本号；请使用“复制新版”保存为新版本`,'CONFLICT');
  }
 }
 const targetGroupKey=fabricCostStandardGroupKey(norm);
 const groupChanged=Boolean(existing)&&fabricCostStandardGroupKey(existing!)!==targetGroupKey;
 const sameGroup=standards.filter(s=>s.id!==existing?.id&&fabricCostStandardGroupKey(s)===targetGroupKey);
 const nextVersion=existing&&!groupChanged?existing.version:(sameGroup.reduce((m,s)=>Math.max(m,s.version),0)+1);
 const row:FabricCostStandard={...rest,id:existing?.id??c.id(),version:nextVersion,updatedAt:c.now,updatedBy:c.actorName};
 if(row.active)assertFabricCostStandardMaterialsExist(p,row);
 const targetStandards=(p.fabricCostStandards??=[]);
 if(existing){const idx=targetStandards.indexOf(existing);targetStandards[idx]=row;}else targetStandards.unshift(row);
 emit(root,c,'pricing',row.id,`${existing?'更新':'新增'}面料核价标准 ${row.supplierName} V${row.version}`);
 return{id:row.id,version:row.version};
}
case'platform.fabricCost.standard.status':{
 const standards=Array.isArray(p.fabricCostStandards)?p.fabricCostStandards:[];
 const row=item(standards,text(command.payload.id,'核价标准编号',true,120),'面料核价标准');
 if(typeof command.payload.active!=='boolean')fail('启用状态无效');
 if(command.payload.active&&!row.active&&row.supplierId){
  const sup=root.market.suppliers.find(s=>s.id===row.supplierId);
  if(!sup)fail('关联的供应商不存在','NOT_FOUND');
  const unavail=sup!.status?productionSupplierUnavailableReason(sup!,mistBusinessDate(c.now)):'';
  if(unavail)fail(unavail,'PRECONDITION');
  const archived=supplierRelationArchivedReason(root,row.supplierId);
  if(archived)fail(archived,'PRECONDITION');
  const holdReason=relationHoldReason(root,{supplierId:row.supplierId});
  if(holdReason)fail(holdReason,'PRECONDITION');
 }
 if(command.payload.active)assertFabricCostStandardMaterialsExist(p,row);
 row.active=command.payload.active;row.updatedAt=c.now;row.updatedBy=c.actorName;
 emit(root,c,'pricing',row.id,`${row.active?'启用':'停用'}面料核价标准 ${row.supplierName} V${row.version}`);
 return{id:row.id,active:row.active};
}
case'platform.fabricCost.snapshot.save':{
 const standards=Array.isArray(p.fabricCostStandards)?p.fabricCostStandards:[];
 const mats=Array.isArray(p.fabricCostMaterials)?p.fabricCostMaterials:[];
 const snapshots=Array.isArray(p.fabricCostSnapshots)?p.fabricCostSnapshots:[];
 const v=command.payload;
 const canViewFabricCost=!c.can||c.can('sensitive:cost')||c.can('pricing:admin');
 if(!canViewFabricCost&&Array.isArray(v?.input?.compositions)&&v.input.compositions.some((item:any)=>item&&typeof item==='object'&&item.overridePricePerKg!==undefined)){
  fail('当前账号无权覆盖原料单价执行差价试算（需核价成本查看权限）','FORBIDDEN');
 }
 const std=item(standards,text(v.standardId,'核价标准编号',true,120),'面料核价标准');
 if(!std.active)fail(canViewFabricCost?`核价标准「${std.supplierName} V${std.version}」已停用，无法用于新建核价快照`:`核价标准「V${std.version}」已停用，无法用于新建核价快照`,'PRECONDITION');
 if(std.supplierId){
  const canSeeSuppliers=!c.can||c.can('suppliers:read');
  const sup=root.market.suppliers.find(s=>s.id===std.supplierId);
  if(!sup)fail(canSeeSuppliers?`核价标准关联的供应商「${std.supplierName}」不存在`:'核价标准关联的供应商不存在','PRECONDITION');
  const rawUnavail=productionSupplierUnavailableReason({...sup!,status:sup!.status||'active'},supplierBusinessDay(c.now));
  if(rawUnavail){
   const safeUnavail=!canSeeSuppliers&&sup!.name?rawUnavail.split(sup!.name).join('该供应商'):rawUnavail;
   fail(safeUnavail,'PRECONDITION');
  }
  const archived=supplierRelationArchivedReason(root,std.supplierId,!canSeeSuppliers);
  if(archived)fail(archived,'PRECONDITION');
  const holdReason=relationHoldReason(root,{supplierId:std.supplierId},!canSeeSuppliers);
  if(holdReason)fail(holdReason,'PRECONDITION');
 }
 let result:ReturnType<typeof calculateFabricCost>;
 try{result=calculateFabricCost(std,mats,v.input,{redactSensitiveNames:!canViewFabricCost});}catch(err){if(err instanceof FabricCostError)fail(err.message,err.code);throw err;}
 const fabricName=v.fabricName!==undefined?text(v.fabricName,'面料品名或布号',false,120):'';
 const note=v.note!==undefined?text(v.note,'核价备注',false,1000):'';
 const evictIndices:number[]=[];
 if(snapshots.length>=MAX_FABRIC_COST_SNAPSHOTS){
  const referencedIds=new Set<string>();
  for(const row of p.pricing??[]){
   if(typeof row.fabricCostSnapshotId==='string'&&row.fabricCostSnapshotId){
    referencedIds.add(row.fabricCostSnapshotId);
   }
  }
  for(const proposal of root.agentProposals??[]){
   if(proposal?.state!=='pending'||proposal.command?.type!=='platform.pricing.save')continue;
   const snapId=(proposal.command.payload as {fabricCostSnapshotId?:unknown}|undefined)?.fabricCostSnapshotId;
   if(typeof snapId==='string'&&snapId){
    referencedIds.add(snapId);
   }
  }
  let idx=snapshots.length-1;
  while(snapshots.length-evictIndices.length>=MAX_FABRIC_COST_SNAPSHOTS&&idx>=0){
   const candidate=snapshots[idx];
   // 仅淘汰本人创建的未引用旧快照：createdById===actorId 恒在受限账号数据范围内，
   // 既避免 scopedWriteViolation 触发 404 永久死锁，也避免跨团队静默删除他人核价草稿。
   if(candidate.createdById===actorId&&!referencedIds.has(candidate.id)){
    evictIndices.push(idx);
   }
   idx--;
  }
  if(snapshots.length-evictIndices.length>=MAX_FABRIC_COST_SNAPSHOTS){
   fail(`面料核价快照已达上限（最多 ${MAX_FABRIC_COST_SNAPSHOTS} 条），且当前账号下没有可自动清理的未引用历史快照；请联系管理员清理后再试`,'LIMIT_EXCEEDED');
  }
 }
 const targetSnapshots=(p.fabricCostSnapshots??=[]);
 for(const evictIdx of evictIndices){
  targetSnapshots.splice(evictIdx,1);
 }
 const id=c.id(),code='FC-'+platformBusinessDate(c.now).slice(0,4)+'-'+id;
 const input=projectFabricCostCalcInput(v.input,result);
 const snap:FabricCostSnapshot={id,code,standardId:std.id,standardName:std.supplierName,standardVersion:std.version,...(std.supplierId?{supplierId:std.supplierId}:{}),...(fabricName?{fabricName}:{}),input,result,createdAt:c.now,createdBy:c.actorName,createdById:actorId,...(note?{note}:{})};
 targetSnapshots.unshift(snap);
 emit(root,c,'pricing',snap.id,`保存面料工艺核价 ${code}${fabricName?' · '+fabricName:''}：含税出厂价 ${result.finalExFactoryPriceCny.toFixed(2)} CNY/米（标准 ${canViewFabricCost?`${std.supplierName} `:''}V${std.version}）`);
 return{id:snap.id,code:snap.code,finalExFactoryPriceCny:result.finalExFactoryPriceCny};
}
case'platform.claim.notify':case'platform.claim.verify':case'platform.claim.recovery.open':case'platform.claim.recovery.agree':case'platform.claim.recovery.method':case'platform.claim.recovery.settle':case'platform.claim.recovery.receipt.allocate':case'platform.claim.recovery.settlement.reverse':case'platform.claim.recovery.withdraw':case'platform.claim.recovery.waive':return applyClaimCoordinationCommand(root,p.claims,command,trimmedCtx);
case'platform.risk.save':case'platform.risk.transition':case'platform.risk.plan':case'platform.risk.escalate':case'platform.risk.withdraw':case'platform.risk.decide':return applyRiskCommand(root,p.risks,command,trimmedCtx);
case'platform.employee.save':{const v=command.payload,old=v.id?item(p.employees,v.id,'业务人员档案'):undefined;if(typeof v.active!=='boolean')fail('在职标记无效');if(!old&&p.employees.length>=5000)fail('业务人员档案已达上限（最多 5000 条），请联系管理员归档后再建','LIMIT_EXCEEDED');const note=text(v.note,'变更说明');const history=[...(old?.history??[]),{at:c.now,actor:c.actorName,note}].slice(-MAX_EMPLOYEE_HISTORY);const row:PlatformEmployee={id:old?.id??c.id(),name:text(v.name,'姓名'),department:text(v.department,'部门'),position:text(v.position,'岗位'),contact:text(v.contact,'业务联系方式',false),startDate:day(v.startDate),note,active:v.active,history};if(old)Object.assign(old,row);else p.employees.push(row);return{id:row.id};}
case'platform.claim.replacement.createOrder':return createClaimReplacementOrder(root,command.payload,trimmedCtx);
case'platform.claim.create':{const v=command.payload,order=source(root,v.orderId),invoice=item(root.invoices,v.invoiceId,'来源发票');if(!isActiveMistInvoice(invoice))fail('已作废发票不能创建客诉');if(!isRecognizedMistInvoice(invoice))fail('应收待财务确认，确认前不能创建客诉','PRECONDITION');if(invoice.orderId!==order.id)fail('发票不属于来源订单');if(p.claims.length>=10000)fail('客诉案件台账已达上限（最多 10000 条），请联系管理员归档后再建','LIMIT_EXCEEDED');const id=c.id();p.claims.unshift({id,code:consumeNumber(c,'CLM'),orderId:order.id,invoiceId:invoice.id,problem:text(v.problem,'客诉问题'),fileIds:files(root,v.fileIds),state:'Registered',createdAt:c.now,dispositions:[]});emit(root,c,'claim',id,'登记客诉案件');return{id};}
case'platform.claim.attachFiles':{const claim=item(p.claims,command.payload.id,'客诉案件');activeClaim(claim);const requested=files(root,command.payload.fileIds);if(!requested.length)fail('请选择已上传的事实附件');const added=requested.filter(id=>!claim.fileIds.includes(id));if(added.length){claim.fileIds=files(root,[...claim.fileIds,...added]);emit(root,c,'claim',claim.id,'补充 '+added.length+' 份案件事实附件',added);}return{id:claim.id,claimId:claim.id,added:added.length};}
case'platform.claim.disposition':{
 const v=command.payload,claim=item(p.claims,v.claimId,'客诉案件');activeClaim(claim);const value=claimDraftValues(root,v);
 const prior=v.revisesId?item(claim.dispositions,v.revisesId,'原处置'):undefined;if(prior&&(prior.state!=='rejected'||prior.supersededById))fail('仅可修订当前被退回的处置');
 if(claim.dispositions.length>=200)fail('单起客诉案件处置记录已达上限（最多 200 条）','LIMIT_EXCEEDED');
 const id=c.id();claim.dispositions.push({id,...(prior?{supersedesId:prior.id}:{}),...value,state:'Draft'});
 if(prior){prior.supersededById=id;completeClaimWork(root,claim.id,'claim-revision:'+prior.id);}claim.state='Processing';return{id};
}
case'platform.claim.updateDraft':{
 const {claim,row}=disposition(root,command.payload.id);activeClaim(claim);if(!canEditPlatformClaimDraft(row))fail('仅可编辑没有提交、审批或产出事实的未提交处置草稿','PRECONDITION');
 const before:PlatformClaimDispositionInput={kind:row.kind,amount:row.amount,quantity:row.quantity,unit:row.unit,returnDisposition:row.returnDisposition,basis:row.basis,fileIds:[...row.fileIds],...(row.sourceLineId!==undefined?{sourceLineId:row.sourceLineId}:{}),...(row.sourceProductionId!==undefined?{sourceProductionId:row.sourceProductionId}:{})};
 const after=claimDraftValues(root,command.payload);delete row.sourceLineId;delete row.sourceProductionId;Object.assign(row,after);
 const audit={id:c.id(),entityType:'claim',entityId:claim.id,at:c.now,actor:c.actorName,text:'编辑未提交处置草稿 · 数量 '+before.quantity+' → '+after.quantity+' · 金额 '+before.amount+' → '+after.amount,fileIds:[...after.fileIds],audit:{action:'claim.disposition.updateDraft',dispositionId:row.id,actorId,before,after:structuredClone(after)}};root.events.unshift(audit);return{id:row.id,claimId:claim.id};
}
case'platform.claim.submit':{
 const{claim,row}=disposition(root,command.payload.id);activeClaim(claim);if(row.supersededById)fail('原处置已修订，请提交新处置');if(!['Draft','rejected'].includes(row.state))fail('当前处置不能提交');
 const reviewerId=c.authority?.claimReviewerId;if(!reviewerId)fail('当前未配置可核实的索赔审批人');if(reviewerId===actorId)fail('当前未配置除申请人外的可核实索赔审批人','PRECONDITION');
 const order=source(root,claim.orderId),invoice=item(root.invoices,claim.invoiceId,'发票');if(!isActiveMistInvoice(invoice)||!isRecognizedMistInvoice(invoice)||invoice.orderId!==order.id)fail('来源发票已作废、未确认应收或与订单不一致','PRECONDITION');
 let nextGoodsSource=row.goodsSource;
 if(row.kind!=='Allowance'){assertClaimReturnDispositionSupported(row.kind,row.returnDisposition);nextGoodsSource=freezeGoodsSource(root,claim,row);}
 const reviewFileIds=files(root,[...new Set([...claim.fileIds,...row.fileIds])]);
 const attachmentNames=reviewFileIds.map(id=>item(root.files,id,'审批附件').name);
 if(row.kind!=='Allowance')row.goodsSource=nextGoodsSource;
 delete row.reviewDecision;delete row.decisionNote;delete row.decidedById;delete row.decidedBy;delete row.decidedAt;
 row.requesterId=actorId;row.reviewerId=reviewerId;row.submittedAt=c.now;row.state='pending';row.reviewFileIds=reviewFileIds;
 row.snapshot=JSON.stringify({case:claim.code,claimId:claim.id,order:order.code,orderId:order.id,customerId:order.customerId,customerName:order.customer,orderApprovedVersion:row.goodsSource?.orderApprovedVersion??order.governance?.effectiveVersion??0,invoice:invoice.code,invoiceId:invoice.id,problem:claim.problem,kind:row.kind,amount:row.amount,currency:invoice.currency,quantity:row.quantity,unit:row.unit,destination:row.returnDisposition,basis:row.basis,...(row.goodsSource?{goodsSource:row.goodsSource}:{}),attachments:attachmentNames});
 emit(root,c,'claim',claim.id,'提交处置审批');return{id:row.id};
}
case'platform.claim.decide':{
 const{claim,row}=disposition(root,command.payload.id);activeClaim(claim);if(row.state!=='pending')fail('处置不在待审批状态');
 const currentClaimReviewers=c.authority?.claimReviewerIds?.length?c.authority.claimReviewerIds:(c.authority?.claimReviewerId?[c.authority.claimReviewerId]:[]);
 const effective=resolveEffectiveReviewers(row.reviewerId?[row.reviewerId]:[],currentClaimReviewers,{excludedIds:[row.requesterId]});
 if(actorId===row.requesterId||!effective.reviewerIds.includes(actorId))fail('仅当前有效的指定审批人可决定','FORBIDDEN');frozenDisposition(row);
 const decision=enumValue(command.payload.decision,['approved','rejected'],'审批决定');
 const decisionNote=text(command.payload.note,'审批意见');
 if(effective.fallbackActive&&row.reviewerId!==actorId)row.reviewerId=actorId;
 row.state=decision;row.reviewDecision=decision;row.decisionNote=decisionNote;row.decidedById=actorId;row.decidedBy=c.actorName;row.decidedAt=c.now;emit(root,trimmedCtx,'claim',claim.id,'审批 '+row.state+'：'+row.decisionNote);claimDecisionReturn(root,claim,row,trimmedCtx);return{id:row.id};
}
case'platform.claim.execute':{
 const{claim,row}=disposition(root,command.payload.id);activeClaim(claim);if(row.state!=='approved'||row.reviewDecision!=='approved')fail('处置须经过真实审批且不能重复执行');const frozen=frozenDisposition(row),invoice=item(root.invoices,claim.invoiceId,'来源发票');if(!isActiveMistInvoice(invoice)||!isRecognizedMistInvoice(invoice))fail('来源发票已作废或未确认应收，不能生成新的履行单据','PRECONDITION');
 let warehouseId='';
 if(row.kind!=='Allowance'){
  assertClaimReturnDispositionSupported(row.kind,row.returnDisposition);if(!row.goodsSource)fail('实物处置缺少准确批准来源');assertGoodsSourceDocumentId(invoice,row.goodsSource);assertSourceQuantity(root,row.goodsSource);
  warehouseId=text(command.payload.warehouseId,'正式退货单仓库');
  const wh=(root.fulfillment?.warehouses||[]).find(w=>w.id===warehouseId);
  if(!wh||!wh.active)fail('请选择本公司真实启用的仓库','PRECONDITION');
  const linkedReceipts=(root.fulfillment?.returnReceipts||[]).filter(r=>r.claimId===claim.id);
  if(linkedReceipts.length>1)fail('案件有多张退货单，不能自动选择其中一张','INVALID_STATE');
  if(linkedReceipts[0]){if(linkedReceipts[0].warehouseId!==warehouseId)fail('同一案件退货单不能混入第二个仓库');}
  else{
   if((root.fulfillment?.returnReceipts||[]).length>=20000)fail('退货单台账已达上限（最多 20000 条），请联系管理员归档后再建','LIMIT_EXCEEDED');
   if(!(trimmedCtx as MistContext&{consumeBusinessNumber?:unknown}).consumeBusinessNumber)fail('正式RT号段尚未准备，不能建立退货单','PRECONDITION');
  }
 }
 if(['Allowance','ReturnRefund'].includes(row.kind)){
  const previous=p.credits.filter(n=>(n.sourceInvoiceId||p.claims.find(a=>a.id===n.claimId)?.invoiceId)===claim.invoiceId).reduce((sum,n)=>sum+mistMoneyMinor(platformCreditEffectiveAmount(n)),0);
  const corrections=(invoice.writeoffs||[]).filter(w=>!w.reversed&&w.kind==='correction').reduce((sum,w)=>sum+mistMoneyMinor(w.amount),0);
  if(previous+corrections+mistMoneyMinor(row.amount)>mistMoneyMinor(invoice.amount))fail('案件累计贷项与红冲更正合计超出来源发票金额');
 }
 const prevClaimGoods=structuredClone(p.claimGoods),prevCredits=structuredClone(p.credits),prevReturnReceipts=root.fulfillment?.returnReceipts?structuredClone(root.fulfillment.returnReceipts):undefined,prevTasks=structuredClone(root.tasks),prevEvents=structuredClone(root.events),prevNotifications=root.notifications?structuredClone(root.notifications):undefined,prevRow=structuredClone(row);
 try{
  if(row.kind!=='Allowance'){const id=c.id();p.claimGoods.push({id,claimId:claim.id,dispositionId:row.id,orderId:claim.orderId,quantity:row.quantity,unit:row.unit,destination:row.returnDisposition as PlatformClaimGoods['destination'],source:structuredClone(row.goodsSource!),state:'AwaitingReturn',events:[]});row.goodsId=id;}
  row.state='Executed';
  if(row.goodsId)createClaimReturnReceipt(root,row.goodsId,warehouseId,trimmedCtx);
  if((row.kind==='ReturnRefund'||row.kind==='Replace')&&row.goodsSource?.shipmentId){
   const returnShipmentId=row.goodsSource.shipmentId;
   const matchingCustomsIds=new Set((root.fulfillment?.customs??[]).filter(cu=>cu.shipmentId===returnShipmentId).map(cu=>cu.id));
   const affectedRebates=(root.exportRebate?.claims??[]).filter(rc=>rc.state!=='withdrawn'&&(rc.shipmentId===returnShipmentId||(Boolean(rc.customsId)&&matchingCustomsIds.has(rc.customsId))));
   const dispLabel=row.kind==='ReturnRefund'?'退货退款':'换货补发';
   for(const rebateClaim of affectedRebates){
    const rebateTarget={view:'customs',id:rebateClaim.customsId,section:'rebate'};
    const reviewKind='rebate-post-return-review:'+rebateClaim.id;
    const taxAssignees=[...new Set([rebateClaim.actorId,rebateClaim.approved?.actorId].filter((id):id is string=>Boolean(id)))];
    const taskAssignees=taxAssignees.length?taxAssignees:mistOrderOwnerIds(root,claim.orderId);
    const notifyIds=[...new Set([...taxAssignees,...mistOrderOwnerIds(root,claim.orderId)])];
    const taskTitle=`售后退货影响已申报退税 · ${rebateClaim.code}（${claim.code} ${dispLabel} ${row.quantity} ${row.unit}，请核对并撤回或更正退税申报）`;
    const existingTask=root.tasks.find(t=>t.kind===reviewKind);
    if(existingTask){
     existingTask.title=taskTitle;
     existingTask.due=platformBusinessDate(c.now);
     existingTask.done=false;
     existingTask.target=rebateTarget;
     existingTask.assigneeIds=taskAssignees;
     delete existingTask.doneAt;
     delete existingTask.doneBy;
    }else{
     root.tasks.unshift({id:c.id(),title:taskTitle,due:platformBusinessDate(c.now),done:false,kind:reviewKind,target:rebateTarget,assigneeIds:taskAssignees});
    }
    notifyMist(root,trimmedCtx,{title:`售后退货影响已申报退税 ${rebateClaim.code}`,detail:`${claim.code} 已执行${dispLabel} ${row.quantity} ${row.unit}，请财务核对并撤回或更正退税申报`,target:rebateTarget,category:'general'},notifyIds);
    emit(root,trimmedCtx,'claim',claim.id,`关联出运已存在出口退税申报 ${rebateClaim.code}，已生成财务退税复核待办`);
    emit(root,trimmedCtx,'rebate',rebateClaim.id,`售后案件 ${claim.code} 执行${dispLabel} ${row.quantity} ${row.unit}，影响本票已申报退税，请核对撤回或更正`);
   }
  }
  if(['Allowance','ReturnRefund'].includes(row.kind)){
   row.creditNoteId=appendCommonCredit(root,claim,row,frozen,trimmedCtx).id;
  }
  completeClaimWork(root,claim.id,'claim-execution:'+row.id);emit(root,trimmedCtx,'claim',claim.id,'批准处置已落为共案贷项来源版本及退回履行记录');return{id:row.id,claimId:claim.id,creditId:row.creditNoteId,goodsId:row.goodsId};
 }catch(err){
  p.claimGoods=prevClaimGoods;p.credits=prevCredits;
  if(root.fulfillment){if(prevReturnReceipts!==undefined)root.fulfillment.returnReceipts=prevReturnReceipts;else delete (root.fulfillment as Partial<typeof root.fulfillment>).returnReceipts;}
  root.tasks=prevTasks;root.events=prevEvents;
  if(prevNotifications!==undefined)root.notifications=prevNotifications;else delete (root as Partial<MistState>).notifications;
  const idx=claim.dispositions.indexOf(row);if(idx>=0)claim.dispositions[idx]=prevRow;
  throw err;
 }
}
case'platform.claim.cancel':{const claim=item(p.claims,command.payload.id,'案件');if(claim.dispositions.some(d=>d.state==='Executed'))fail('存在已执行处置，不能直接撤销案件');if(claim.state==='Closed'||claim.state==='Cancelled')fail('案件已结束');const cancelReason=text(command.payload.reason,'撤销原因');withdrawClaimRecoveries(root,claim,cancelReason,trimmedCtx);claim.cancelReason=cancelReason;completeCoordinationWork(root,claim.id);claim.state='Cancelled';for(const d of claim.dispositions){if(d.state==='Executed')continue;if(d.state==='approved'||d.state==='rejected')d.reviewDecision=d.reviewDecision??d.state;d.state='Cancelled';d.cancelledAt=c.now;d.cancelReason=cancelReason;}completeClaimWork(root,claim.id);emit(root,trimmedCtx,'claim',claim.id,'撤销案件：'+cancelReason);return{id:claim.id};}
case'platform.claim.close':{const claim=item(p.claims,command.payload.id,'案件');if(claim.state!=='Processing'||!claim.dispositions.length||claim.dispositions.some(d=>!['Executed','rejected'].includes(d.state)))fail('仍有待执行或待审批处置');if(p.credits.filter(n=>n.claimId===claim.id).some(n=>platformCreditRemainingMinor(root,n.id)>0))fail('贷项通知单尚未结清');for(const goods of p.claimGoods.filter(g=>g.claimId===claim.id)){if(goods.source)assertClaimGoodsInventorySettled(root,goods.id);else if(!['Scrapped','Dispatched'].includes(goods.state))fail('退回货物尚未完成履行');}assertClaimRecoveriesSettled(claim);for(const row of claim.dispositions.filter(d=>d.state==='Executed'))assertClaimReplacementShipped(root,row);claim.state='Closed';completeClaimWork(root,claim.id);completeCoordinationWork(root,claim.id);emit(root,c,'claim',claim.id,'关闭已结清案件');return{id:claim.id};}
case'platform.credit.apply':{const v=command.payload,n=item(p.credits,v.creditId,'贷项通知单'),invoice=item(root.invoices,v.invoiceId,'发票'),amount=money(v.amount,true);if(!isActiveMistInvoice(invoice))fail('已作废发票不能抵扣');if(!isRecognizedMistInvoice(invoice))fail('应收待财务确认，确认前不能抵扣贷项','PRECONDITION');assertReturned(root,n);const invoiceCustomerId=mistInvoiceCustomerId(root,invoice);if(!invoiceCustomerId||n.customerId!==invoiceCustomerId||n.currency!==invoice.currency)fail('贷项只能抵扣同客户同币种发票');const allocated=root.allocations.filter(a=>a.invoiceId===invoice.id).reduce((s,a)=>s+mistMoneyMinor(a.amount),0),open=Math.max(0,mistMoneyMinor(invoice.amount)-allocated-platformCreditAppliedMinor(root,invoice.id)-mistInvoiceBankChargeMinor(invoice)-mistInvoiceWriteoffMinor(invoice)),amountMinor=mistMoneyMinor(amount),remainingMinor=platformCreditRemainingMinor(root,n.id);if(amountMinor>open||amountMinor>remainingMinor)fail('抵扣超出发票或贷项余额');if(amountMinor<remainingMinor&&amountMinor<open&&p.creditApplications.length>=50000)fail('贷项抵扣记录已达上限（最多 50000 条），请先清理历史记录或整笔结清','LIMIT_EXCEEDED');p.creditApplications.push({id:c.id(),creditId:n.id,invoiceId:invoice.id,amount,at:c.now,actor:c.actorName,actorId});invoice.open=(open-amountMinor)/100;emit(root,c,'invoice',invoice.id,'贷项抵扣 '+n.code);return{id:n.id};}
case'platform.credit.refund':{const v=command.payload,n=item(p.credits,v.creditId,'贷项通知单'),amount=money(v.amount,true);assertReturned(root,n);const amountMinor=mistMoneyMinor(amount),remainingMinor=platformCreditRemainingMinor(root,n.id);if(amountMinor>remainingMinor)fail('退款超过贷项余额');const reference=text(v.reference,'实际付款凭据'),date=day(v.date),customer=item(root.customers,n.customerId,'客户');if(date>platformBusinessDate(c.now))fail('实际退款日期不能在未来');const latestVersionAt=n.sourceVersions?.[n.sourceVersions.length-1]?.createdAt||n.createdAt;const creditDay=/^\d{4}-\d{2}-\d{2}/.test(latestVersionAt)?platformBusinessDate(latestVersionAt):'';const sourceInv=n.sourceInvoiceId?root.invoices.find(inv=>inv.id===n.sourceInvoiceId):undefined;const invoiceDay=sourceInv?.issuedAt&&/^\d{4}-\d{2}-\d{2}$/.test(sourceInv.issuedAt)?sourceInv.issuedAt:'';const earliestRefundDay=[creditDay,invoiceDay].filter(Boolean).sort().at(-1)||'';if(earliestRefundDay&&date<earliestRefundDay)fail('实际退款日期不能早于贷项通知单成立或来源发票开票日期 '+earliestRefundDay);const from=v.accountId===undefined||v.accountId===''?undefined:item(root.bankAccounts||[],text(v.accountId,'退款账户'),'退款账户');if(from){assertAccountUsable(from,n.currency,date);assertFxSoldAccountNonNegative(root,from,BigInt(amountMinor),date);}if(amountMinor<remainingMinor&&(root.payments.length>=30000||p.creditApplications.length>=50000))fail('退款或贷项结清记录已达上限，请整笔结清或联系管理员归档后再建','LIMIT_EXCEEDED');const id=c.id();root.payments.push({id,code:consumeNumber(c,'PV'),date,payee:customer.name,amount,currency:n.currency,ref:n.code+' · '+reference,...(from?{accountId:from.id}:{})});p.creditApplications.push({id:c.id(),creditId:n.id,paymentId:id,amount,at:c.now,actor:c.actorName,actorId});return{id};}
case'platform.credit.issue':{const v=assertCreditIssuePayload(command.payload),n=item(p.credits,v.creditId,'贷项通知单');if(!v.correctsPrintId&&n.printVersions?.some(version=>version.sourceVersionId===v.versionId))fail('该准确来源版本已签发，请读取归档版本','CONFLICT');const artifact=(c as MistContext&{creditDocumentIssue?:MistCreditDocumentIssue}).creditDocumentIssue,archive=assertCreditDocumentIssue(root,v,artifact,trimmedCtx);if((n.printVersions?.length||0)>=100)fail('单张贷项通知单签发版本已达上限（最多 100 版）','LIMIT_EXCEEDED');if(p.credits.some(other=>other.printVersions?.some(version=>version.id===archive.id||version.fileId===archive.fileId)))fail('正式CN归档版本或原件ID已使用','CONFLICT');const existingFile=root.files.find(file=>file.id===artifact!.file.id);if(existingFile&&canonicalCreditDocument(existingFile)!==canonicalCreditDocument(artifact!.file))fail('正式CN原件ID已有不同归档文件','CONFLICT');if(!existingFile)root.files.push(structuredClone(artifact!.file));n.printVersions=[...(n.printVersions??[]),archive];emit(root,trimmedCtx,'claim',n.claimId,(v.correctsPrintId?'更正贷项文书 ':'签发正式贷项通知单 ')+n.code+' V'+archive.version+(v.reason?' · '+v.reason:''));return{id:n.id,creditId:n.id,versionId:archive.id,fileId:archive.fileId};}
case'platform.assistant.saveDraft':{
 const v=command.payload;
 if(v.orderId)source(root,v.orderId);
 const title=text(v.title,'草稿标题'),content=text(v.content,'可审阅草稿',true,20000);
 const canSafelyEvict=(d:PlatformState['assistantDrafts'][number])=>(!d.orderId&&d.ownerId===actorId)||(Boolean(d.orderId)&&Boolean(v.orderId)&&d.orderId===v.orderId&&(d.createdById===actorId||d.ownerId===actorId));
 const ownIndices:number[]=[];
 for(let i=p.assistantDrafts.length-1;i>=0;i--){
  if(canSafelyEvict(p.assistantDrafts[i]))ownIndices.push(i);
 }
 const needPerUser=Math.max(0,ownIndices.length-(MAX_ASSISTANT_DRAFTS_PER_USER-1));
 const needGlobal=Math.max(0,p.assistantDrafts.length-(MAX_ASSISTANT_DRAFTS-1));
 const evictCount=Math.max(needPerUser,needGlobal);
 if(evictCount>ownIndices.length)fail(`草稿数量已达上限（最多 ${MAX_ASSISTANT_DRAFTS} 条），请联系管理员清理后再试`,'LIMIT_EXCEEDED');
 const toDrop=new Set(ownIndices.slice(0,evictCount));
 if(toDrop.size>0)p.assistantDrafts=p.assistantDrafts.filter((_,idx)=>!toDrop.has(idx));
 const id=c.id();
 p.assistantDrafts.unshift({id,title,content,orderId:v.orderId,createdAt:c.now,createdById:actorId,...(!v.orderId?{ownerId:actorId}:{})});
 return{id};
}
default:return fail('未知平台操作');}}catch(err){if(prevPlatform==null){if(hadOwnPlatform)(root as any).platform=prevPlatform;else delete (root as Partial<Root>).platform;}throw err;}}
