import {stableJson} from './stableJson';
import {garmentMaterialUses,type GarmentMaterialUse} from './mistGarmentMaterials';
import {saveTrimProfile,trimQuoteTerms,sourcePriceLabel,type TrimCatalogProfile,type TrimProfileInput,type TrimQuoteTerms} from './mistTrimCatalog';
import {assertCustomerFieldAuthority} from './mistCustomerFieldAuthority';
import { MAX_CRM_FOLLOWUPS, scheduleCrmFollowUp } from './mistCrm';
import { isCalendarDay, nextSerialCode, nextYearCode } from './mistBusinessClock';
import { primaryImageId } from './mistPrimaryImage';
import type { GeneratedDocRecord } from './mistGeneratedDocument';
import {freezeQuotationHistoryEvidence,type QuoteHistoryReference} from './mistQuotationHistoryEvidence';
import {mistImportPermission,mistImportRun,type MistImportKind,type MistImportRow} from './mistImport';
import {quotationFeedbackTarget,validateQuoteFeedback,type QuoteFeedbackInput,type QuoteFeedbackRecord} from './mistQuotationFeedback';
import {activeQuoteCostSnapshots,calculateQuoteCosting,quoteCostTarget,quotationCostingTarget,quoteCostModelVersion,quoteCostDecimal,type QuoteCostInput,type QuoteCostSnapshot} from './mistQuotationCosting';
import {developmentDomain} from './mistDevelopmentDomain';
import {orderLineSourceProblem} from './mistOrderSource';
import {applicableMarginFloor,freezeMarginFloor,lineBelowMarginFloor,marginFloorText,normalizeMarginPercent,quoteLineMarginPercent,MARGIN_FLOOR_FAMILY_LABEL,type FrozenMarginFloor,type QuoteMarginFloor} from './mistQuotationMarginFloor';
import {quoteLineConversionStatus,quotationConversionStarted,quotationPendingLines,type QuoteLineConversion,type QuoteLineSkip} from './mistQuotationLineConversion';
import {normalizeQuoteSpecs,quoteMoqStatus,quoteSpecSummary,type QuoteLineSpecs} from './mistQuotationSpecs';
import {buildQuotationDocumentSnapshot,quotationDocumentBlocker,quotationFormalDocumentBlocker,quoteDocumentFingerprint,quoteDocumentVersionLabel,type QuoteDocumentArtifact,type QuoteDocumentRecord,type QuoteDocumentSnapshot} from './mistQuotationDocument';
/** Market-side business records owned by the current Mist workspace. No fixture records are created. */
import { marketLineAmount, marketSum, MistCommandError, mistMoneyMinor, MIST_ORDER_CHECKLIST, mistPlaceholderImage } from './mistWorkspacePure';
export { marketLineAmount, marketSum } from './mistWorkspacePure';
import type { MistState, MistContext, MistCommandResult, MistCustomer, MistImage } from './mistWorkspace';
import { resolveEffectiveReviewers, reviewDecision, type MistReviewTask } from './mistReview';
import { notifyMist } from './mistNotifications';
import { pricingParamsText } from './mistPricingParams';
import { supplierBusinessDay, supplierUnavailableReason, productionSupplierUnavailableReason, isServiceSupplier } from './mistSupplierStatus';
import { relationHoldReason } from './mistRelationHold';
import { relationBusiness } from './mistRelationBusiness';
import { MIST_BUSINESS_GROUPS, MIST_BUSINESS_GROUP_LABEL, ownerChangeText, resolveMember, type MistAccountRef, type MistBusinessGroup } from './mistAccounts';
import { assertOrderConfirmationEmails, createOrderGovernance, normalizeOrderLineNameEn } from './mistOrderGovernance';
import { quotationContract } from './mistTradeTerms';
import { breakdownTotal, normalizeOrderBreakdown, parseColors, parseSizeRange, type OrderLineBreakdown } from './mistOrderBreakdown';

type RecordBase = { id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string };
/** ord27: an order line converted from a quotation shows the source development picture key, else the product's own source dev, else a placeholder by order type. */
function quoteLineImage(root: MistState, m: { products: Array<{ id: string; sourceDevId: string }> }, line: { productId?: string; sourceDevId?: string }, type: 'garment' | 'fabric'): MistImage {
 if (type === 'fabric') return 'fabric';
 const devId = line.sourceDevId || m.products.find(p => p.id === line.productId)?.sourceDevId;
 return (devId && root.devs.find(d => d.id === devId)?.img) || mistPlaceholderImage(type);
}
/** 将报价条目结构化 specs 尽量无损映射为合法的订单条目 breakdown；无法保证合法且无臆造时返回 undefined。 */
function quoteLineOrderBreakdown(root: MistState, m: MarketState, l: MarketQuoteLine, type: 'garment' | 'fabric', qty: number): OrderLineBreakdown | undefined {
 const specs = l.specs;
 if (!specs || !Object.values(specs).some(v => typeof v === 'string' && v.trim())) return undefined;
 const product = l.productId ? m.products.find(p => p.id === l.productId) : undefined;
 const version = l.sourceVersionId ? root.versions.find(v => v.id === l.sourceVersionId) : undefined;
 const dev = l.sourceDevId ? root.devs.find(d => d.id === l.sourceDevId) : undefined;
 const colors = parseColors(product?.color || version?.sampleColor || dev?.values.color);
 const colorLabel = colors.length === 1 ? colors[0] : colors.length > 1 ? colors.join(' / ').slice(0, 60) : '待分色';
 let candidate: OrderLineBreakdown | undefined;
 if (type === 'fabric') {
  const composition = (specs.composition || '').trim();
  const weight = specs.weight && Number.isFinite(Number(specs.weight)) && Number(specs.weight) > 0 ? Number(specs.weight) : null;
  const width = specs.width && Number.isFinite(Number(specs.width)) && Number(specs.width) > 0 ? Number(specs.width) : null;
  if (!composition && weight === null && width === null) return undefined;
  candidate = { kind: 'fabric', composition, width, weight, rows: [{ color: colorLabel, quantity: qty }] };
 } else {
  if (!Number.isInteger(qty) || qty <= 0) return undefined;
  const sizes = parseSizeRange(specs.sizeRange);
  if (sizes.length !== 1) return undefined;
  candidate = { kind: 'garment', sizes, rows: [{ color: colorLabel, quantities: [qty] }] };
 }
 try {
  const normalized = normalizeOrderBreakdown(type, candidate);
  if (normalized && Math.abs(breakdownTotal(normalized) - qty) <= 1e-9) return normalized;
 } catch {
  return undefined;
 }
 return undefined;
}
export type MarketProduct = RecordBase & { materialUses?:GarmentMaterialUse[]; trimProfile?:TrimCatalogProfile; sku:string; name:string; nameEn?:string; category:'garment'|'fabric'|'trimming'; status:'active'|'archived'; season:string; supplierId:string; supplierCode:string; /** 服务端读投影脱敏标记（不落库）。 */ supplierMasked?:boolean; composition:string; specification:string; color:string; unit:string; cost:string; /** 服务端读投影脱敏标记（不落库）。 */ costMasked?:boolean; /** 服务端读投影标记：当前档案存在大于零的核定成本，无成本权时不可变更币种/单位（不落库）。 */ hasApprovedCost?:boolean; currency:string; sourceDevId:string; sourceVersionId:string; specs?:Record<string,string>; customerCodes?:Array<{customerId:string;code:string}>; refPrice?:string; /** mar56：同一档案的其他可供工厂与各自报价；价格变动留历史。 */ sources?:ProductSource[]; priceHistory?:ProductPriceChange[] };
export type ProductSource={quoteTerms?:TrimQuoteTerms;supplierId:string;supplierCode:string;/** 服务端读投影脱敏标记（不落库）。 */ supplierMasked?:boolean;price:string;/** 服务端读投影脱敏标记（不落库）。 */ priceMasked?:boolean;currency:string;moq:string;leadDays:number;note:string;updatedAt:string;updatedBy:string};
export type ProductPriceChange={previousTerms?:TrimQuoteTerms;newTerms?:TrimQuoteTerms;supplierId:string;/** 服务端读投影脱敏标记（不落库）。 */ supplierMasked?:boolean;from:string;to:string;currency:string;at:string;actor:string;note:string};
/** 数字档案按板块的结构化规格；面料不预设“件”，单位以实际计价单位为准。 */
export const PRODUCT_SPEC_FIELDS:Record<MarketProduct['category'],Array<{key:string;label:string;unit?:string}>>={
 fabric:[{key:'weight',label:'克重',unit:'g/m²'},{key:'width',label:'门幅',unit:'cm'},{key:'weave',label:'组织'},{key:'yarn',label:'纱支 / 原料'},{key:'finish',label:'后整理'}],
 garment:[{key:'style',label:'款号'},{key:'garmentCategory',label:'品类'},{key:'sizeRange',label:'尺码段'},{key:'mainFabric',label:'主面料'}],
 trimming:[{key:'trimType',label:'辅料类型'},{key:'size',label:'规格尺寸'},{key:'moq',label:'起订量'}],
};
/** Archive/export all registered specifications, unlike the UI's abbreviated three-field preview. */
export function marketProductSpecification(p: MarketProduct): string {
 if(p.specification.trim())return p.specification;
 return [p.composition,productSpecFields(p)].filter(Boolean).join(' · ');
}
function productSpecFields(p: MarketProduct): string {
 return PRODUCT_SPEC_FIELDS[p.category].map(field=>{const value=p.specs?.[field.key];return value?`${field.label} ${value}${field.unit?' '+field.unit:''}`:'';}).filter(Boolean).join(' · ');
}
export function lookbookSnapshot(p: MarketProduct, customerId: string, imageFileId?: string): LookbookSnapshot {
 const customerCode=customerId?p.customerCodes?.find(c=>c.customerId===customerId)?.code||'':'';
 return {id:p.id,sku:p.sku,name:p.name,specification:p.specification.trim()||productSpecFields(p),...(customerCode?{customerCode}:{}),...(p.composition?{composition:p.composition}:{}),...(p.color?{color:p.color}:{}),...(imageFileId?{imageFileId}:{})};
}
/** Migrate communication history before appending the conversion action itself. */
function continueLeadFollowUp(root:MistState,lead:MarketLead,customerId:string,ctx:MistContext){
 const recorded=root.events.filter(e=>e.entityType==='lead'&&e.entityId===lead.id&&e.at<=lead.updatedAt).sort((a,b)=>b.at.localeCompare(a.at))[0];
 const entries=lead.followUps?.length?lead.followUps:[{note:lead.note.trim()||lead.demand,at:lead.communication?.at||recorded?.at||lead.updatedAt,actor:lead.communication?.actor||recorded?.actor||lead.owner||ctx.actorName,actorId:lead.communication?.actorId}];
 if((root.crm.followUps?.length||0)+entries.length>MAX_CRM_FOLLOWUPS)fail(`跟进记录将超过上限（${MAX_CRM_FOLLOWUPS} 条），请联系管理员归档后再转入 CRM`,'LIMIT_EXCEEDED');
 const ownerId=lead.ownerId||ctx.actorId,owner=lead.owner||ctx.members?.find(m=>m.id===ownerId)?.name||ctx.actorName;
 const customer=find(root.customers,customerId,'客户');
 entries.forEach((entry,index)=>{
  const id=ctx.id(),nextDate=index===entries.length-1?lead.followUpDate:'';
  const nextTaskId=nextDate?scheduleCrmFollowUp(root,{...ctx,actorId:ownerId,actorName:owner},{title:`跟进客户：${customer.name}`,content:entry.note,nextDate,target:{view:'crm',id:customerId,customerId}},{skipCalendarWhenFull:true}):'';
  root.crm.followUps.unshift({id,customerId,method:'other',content:entry.note,at:entry.at,actor:entry.actor,...(entry.actorId?{actorId:entry.actorId}:{}),createdAt:ctx.now,nextDate,nextTaskId,link:null});
  root.events.unshift({id:ctx.id(),entityType:'customer',entityId:customerId,actor:ctx.actorName,at:ctx.now,text:'接续线索跟进：'+entry.note,fileIds:[...lead.fileIds],businessRef:{kind:'followUp',id}});
 });
}
function productSpecs(category:MarketProduct['category'],value:unknown):Record<string,string>{if(value!==undefined&&(typeof value!=='object'||value===null||Array.isArray(value)))fail('规格格式无效');const out:Record<string,string>={};for(const f of PRODUCT_SPEC_FIELDS[category]){const v=(value as Record<string,unknown>|undefined)?.[f.key];if(v===undefined||v==='')continue;if(typeof v!=='string'||v.length>200)fail(f.label+'格式无效');if(v.trim())out[f.key]=v.trim();}if((category==='fabric')&&out.weight&&(!/^\d{1,4}(\.\d{1,2})?$/.test(out.weight)||!(Number(out.weight)>0)))fail('克重须为大于零的数字（g/m²）');if(category==='fabric'&&out.width&&(!/^\d{1,4}(\.\d{1,2})?$/.test(out.width)||!(Number(out.width)>0)))fail('门幅须为大于零的数字（cm）');return out;}
export type MarketSupplier = RecordBase & { code:string; name:string; type:string; country:string; defaultCurrency?:string; address:string; capabilities:string; capacity:number; capacityUnit:string; leadDays:number; status:'active'|'paused'|'blocked'; blockReason:string; statusFrom?:string; statusHistory?:SupplierStatusChange[]; certificates?:SupplierCertificate[]; ratings?:SupplierRating[]; /** 包 A / P5：每个业务组一名经手人（账号 ID + 显示名快照），须为本公司有效成员且属于该组。 */ handlers?:Partial<Record<MistBusinessGroup,MistAccountRef>>; bankAccounts?:SupplierBankAccount[]; contacts:Array<{id:string;name:string;role:string;email:string;phone:string;primary:boolean}> };
/** 供应商收款账户：财务登记并核实；更换时原账户保留为已替换，付款申请提交时冻结当时的账户。 */
export type SupplierBankAccount={id:string;currency:string;accountName:string;bankName:string;accountNo:string;swift?:string;verification:string;addedAt:string;addedBy:string;state:'active'|'replaced'|'disabled';replacedAt?:string;disabledAt?:string;disabledBy?:string;disableReason?:string};
export type RelationHoldChange={action:'freeze'|'release';reason:string;at:string;actor:string};
export const SUPPLIER_TYPES=['织造','染整','印花','成衣加工','工厂','辅料','面料贸易','服务商'] as const;
export const SUPPLIER_GRADES=['A','B','C','D'] as const;
export type SupplierCertificate={id:string;name:string;number:string;issuer:string;validUntil:string;fileIds:string[];updatedAt:string};
export type SupplierRating={id:string;grade:typeof SUPPLIER_GRADES[number];period:string;note:string;at:string;actor:string};
export type SupplierStatusChange={status:MarketSupplier['status'];reason:string;effectiveDate:string;at:string;actor:string};
/** fin40：合规筛查记录（制裁名单、出口管制等）；结论与依据由人工登记，到复查日进风险预警。 */
export type RelationScreening = { id:string; kind:'sanctions'|'export_control'|'annual'|'other'; result:'clear'|'hit'|'review'; basis:string; screenedOn:string; nextReview:string; fileIds:string[]; at:string; actor:string };
export type SupplierRelationSource = {
 supplierId:string;supplierName:string;
 relation:Pick<RecordBase,'id'|'createdAt'|'fileIds'|'note'>&{aliases:string[];status:'active'|'archived';screenings?:RelationScreening[];holdHistory?:RelationHoldChange[];holdHistoryKeys?:string[];mergedRelationIds?:string[]};
 customerAliases:string[];customerFileIds:string[];customerScreeningIds:string[];combinedHoldHistoryKeys:string[];
};
export type MarketRelation = RecordBase & { screenings?:RelationScreening[]; name:string; category:'Customer'|'Supplier'|'Agent'|'Partner'|'Government'|'Internal'|'Other'; customerId:string; supplierId:string; country:string; address:string; aliases:string[]; status:'active'|'archived'; hold?:{reason:string;at:string;actor:string}|null; holdHistory?:RelationHoldChange[]; /** Parallel provenance keys preserve identical independent facts and avoid duplicate shared facts after relinking. */ holdHistoryKeys?:string[]; /** Only the server records pre-link ownership; callers cannot supply or replace it. */ supplierRelationSource?:SupplierRelationSource; /** 合并来源的关系 ID；历史事件保留原归属，由服务端维护。 */ mergedRelationIds?:string[]; contacts:Array<{id:string;name:string;role:string;email:string;phone:string;primary:boolean}> };
export type MarketSeason = RecordBase & { code:string; name:string; startDate:string; endDate:string; status:'Planning'|'Active'|'Closed'; milestones:Array<{label:string;date:string}>; review?:{at:string;orderCount:number;developmentCount:number;productCount:number;amounts:Array<{currency:string;amount:string}>} };
export type MarketTrend = RecordBase & { name:string; type:'fabric'|'color'|'craft'|'composition'; seasonId:string; source:string; productIds:string[] };
export type MarketShow = RecordBase & { name:string; location:string; seasonId:string; startDate:string; endDate:string; booth:string; attendees:string; cost:string; currency:string; status:'Planned'|'Ongoing'|'Completed'|'Cancelled' };
export type MarketCampaign = RecordBase & { code:string; name:string; type:string; seasonId:string; showId:string; startDate:string; endDate:string; target:string; budget:string; actualCost:string; currency:string; status:'Draft'|'Active'|'Paused'|'Completed'|'Cancelled'; owner:string; productIds:string[] };
/** ownerId / owner：线索负责人（mar53），旧线索没有时按活动负责人显示。 */
export type MarketLead = RecordBase & { ownerId?:string; owner?:string; name:string; company:string; email:string; phone:string; demand:string; source:'campaign'|'show'; parentId:string; customerId:string; status:'New'|'Contacted'|'Qualified'|'Following'|'Converted'|'Lost'; followUpDate:string; estimatedValue:string; actualValue:string; currency:string; convertedAt:string|null; opportunityId?:string; communication?:{actor:string;actorId?:string;at:string}; followUps?:Array<{at:string;actor:string;actorId?:string;status:string;note:string}> };
export type MarketQuoteLine = { id:string; productId:string; sourceDevId:string; sourceVersionId:string; name:string; style:string; specification:string; qty:string; unit:string; price:string; cost:string; /** 服务端读投影脱敏标记（不落库）。 */ costMasked?:boolean; amount:string; costBasis?:'product'|'unverified'; /** Last trial applied to this exact saved line. */ pricingTrialId?:string; /** BB-QUO-2 结构化规格与 MOQ；历史条目可能没有。 */ specs?:QuoteLineSpecs; /** BB-QUO-3 保存时冻结的最低毛利率版本；历史条目没有则不按底价线判断。 */ marginFloor?:FrozenMarginFloor; /** BB-QUO-3 服务端保存时按当时来源判定的板块（null=当时不属面料/成衣）；历史条目没有，编辑时按已保存单位兼容推断。不随产品档案之后改类别变化。 */ family?:QuoteFamily|null; /** BB-QUO-5 条目转单去向；仅转单命令写入。 */ conversion?:QuoteLineConversion; /** BB-QUO-5 标记不再转及原因。 */ skipped?:QuoteLineSkip };
export type MarketQuoteApproval = { id:string; requesterId:string; reviewerId:string; reviewerIds?:string[]; status:'pending'|'approved'|'rejected'; submittedAt:string; decidedAt?:string; decidedBy?:string; decidedByName?:string; note?:string; details:Array<{label:string;value:string}>; fileIds:string[]; /** Immutable audit links, separate from human-readable approval text. */ costingRefs?:Array<{lineId:string;snapshotId:string;modelVersion:string}>; pricingTrialRefs?:Array<{lineId:string;trialId:string;position:number;unit:string}> };
export type MarketQuotation = RecordBase & { code:string; customerId:string; currency:string; season:string; validUntil:string; deliveryTerms:string; paymentTerms:string; status:'Draft'|'Sent'|'Accepted'|'Rejected'|'Expired'|'Voided'; lines:MarketQuoteLine[]; total:string; deliveryEvidence:string; responseEvidence:string; approval:MarketQuoteApproval|null; approvalHistory?:MarketQuoteApproval[]; requiresApproval?:boolean; /** 服务端读投影脱敏标记（不落库）。 */ costMasked?:boolean; convertedOrderId:string|null; /** 报价汇率：1 单位报价币种折人民币（报价时预计的结汇汇率，非人民币报价才有）；随报价版本冻结，已发送版本不可改，报表“报价预计”口径取此值。 */ fxRate?:string; /** 版本链：V1 无 previousId；新版本不覆盖旧版本。 */ revision?:number; rootId?:string; previousId?:string;costingSnapshots?:QuoteCostSnapshot[];feedback?:QuoteFeedbackRecord[]; /** BB-QUO-6 生成的报价单文件记录；只追加，仅由生成命令写入。 */ documents?:QuoteDocumentRecord[] };
export type MarketLookbook = RecordBase & { name:string; customerId:string; productIds:string[]; status:'Draft'|'Prepared'|'Archived'; preparedAt:string|null; snapshots:LookbookSnapshot[]; /** Immutable generated originals, retained when a draft is revised. */ documents?:GeneratedDocRecord[]; /** Set only by PDF generation; a new draft/preparation has no current PDF. */ currentDocumentId?:string };
/** 画册准备时冻结的产品资料：客户款号按目标客户取；成分、颜色单列，规格不重复成分。 */
export type LookbookSnapshot = {id:string;sku:string;name:string;specification:string;customerCode?:string;composition?:string;color?:string;/** 准备时的产品主图 */imageFileId?:string};
export type MarketState = { products:MarketProduct[]; suppliers:MarketSupplier[]; relations:MarketRelation[]; seasons:MarketSeason[]; trends:MarketTrend[]; shows:MarketShow[]; campaigns:MarketCampaign[]; leads:MarketLead[]; quotations:MarketQuotation[]; lookbooks:MarketLookbook[]; /** BB-QUO-3 定价参数：最低毛利率版本，只追加不改写。 */ marginFloors?:QuoteMarginFloor[] };
type Input<T extends RecordBase> = Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string};
export type MarketCommand =
 | {type:'market.customer.update';payload:{id:string;patch:Partial<Omit<MistCustomer,'id'|'code'|'owner'>>}}
 | {type:'market.contact.delete';payload:{kind:'customer'|'supplier'|'relation';parentId:string;id:string}}
 | {type:'market.import';payload:{kind:MistImportKind;rows:MistImportRow[]}}
 | {type:'market.customer.create';payload:{input:Omit<MistCustomer,'id'|'code'|'owner'|'creditLimit'>&{code?:string;creditLimit?:number}}}
 | {type:'market.attachment.set';payload:{kind:'product'|'supplier'|'relation'|'season'|'trend'|'show'|'campaign'|'lead'|'showLead'|'quotation'|'lookbook';id:string;fileIds:string[]}}
 | {type:'market.showLead.save';payload:Extract<MarketCommand,{type:'market.lead.save'}>['payload']}
 | {type:'market.showLead.transition';payload:Extract<MarketCommand,{type:'market.lead.transition'}>['payload']}
 | {type:'market.product.save';payload:{id?:string;input:Omit<Input<MarketProduct>,'supplierMasked'>}}
 | {type:'market.product.trimProfile.save';payload:TrimProfileInput}
 | {type:'market.product.source.save';payload:{quoteTerms?:TrimQuoteTerms|null;productId:string;supplierId:string;supplierCode?:string;price:string;currency:string;moq?:string;leadDays?:number;note?:string}}
 | {type:'market.product.source.remove';payload:{productId:string;supplierId:string;reason:string}}
 | {type:'market.product.fromVersion';payload:{devId:string;versionId:string;sku:string;name?:string;supplierId?:string;supplierCode?:string}}
 | {type:'market.product.status';payload:{id:string;status:MarketProduct['status']}}
 | {type:'market.supplier.save';payload:{id?:string;input:Pick<MarketSupplier,'name'|'type'>&Partial<Omit<Input<MarketSupplier>,'name'|'type'|'contacts'|'blockReason'|'statusFrom'|'statusHistory'|'certificates'|'ratings'|'handlers'>>&{/** 各业务组经手人账号 ID；省略的组保持不变，空字符串表示清除。 */handlerIds?:Partial<Record<MistBusinessGroup,string>>}}}
 | {type:'market.supplier.status';payload:{id:string;status:MarketSupplier['status'];reason:string;effectiveDate?:string}}
 | {type:'market.supplier.bank.save';payload:{supplierId:string;currency:string;accountName:string;bankName:string;accountNo:string;swift?:string;verification:string}}
 | {type:'market.supplier.bank.disable';payload:{supplierId:string;accountId:string;reason:string}}
 | {type:'market.supplier.certificate.save';payload:{supplierId:string;id?:string;name:string;number:string;issuer:string;validUntil:string;fileIds:string[]}}
 | {type:'market.supplier.certificate.delete';payload:{supplierId:string;id:string}}
 | {type:'market.supplier.rate';payload:{supplierId:string;grade:SupplierRating['grade'];period:string;note:string}}
 | {type:'market.relation.save';payload:{id?:string;input:Omit<Input<MarketRelation>,'contacts'|'hold'|'holdHistory'|'holdHistoryKeys'|'supplierRelationSource'|'screenings'|'mergedRelationIds'>}}
 | {type:'market.relation.status';payload:{id:string;status:MarketRelation['status']}}
 | {type:'market.relation.hold';payload:{id:string;frozen:boolean;reason:string}}
 | {type:'market.relation.linkSupplier';payload:{id:string;supplierId:string}}
 | {type:'market.relation.linkCustomer';payload:{id:string;customerId:string}}
 | {type:'market.relation.unlinkSupplier';payload:{id:string;reason:string}}
 | {type:'market.contact.save';payload:{kind:'customer'|'supplier'|'relation';parentId:string;id?:string;name:string;role:string;email:string;phone:string;primary:boolean}}
 | {type:'market.season.save';payload:{id?:string;input:Input<MarketSeason>&{status:MarketSeason['status']}}}
 | {type:'market.season.void';payload:{kind:'season'|'trend'|'show';id:string;reason:string}}
 | {type:'market.relation.screening';payload:{id:string;kind:RelationScreening['kind'];result:RelationScreening['result'];basis:string;screenedOn:string;nextReview:string;fileIds?:string[]}}
 | {type:'market.season.review';payload:{id:string}}
 | {type:'market.trend.save';payload:{id?:string;input:Input<MarketTrend>}}
 | {type:'market.show.save';payload:{id?:string;input:Input<MarketShow>&{status:MarketShow['status']}}}
 | {type:'market.campaign.save';payload:{id?:string;input:Omit<Input<MarketCampaign>,'code'>}}
 | {type:'market.campaign.status';payload:{id:string;status:MarketCampaign['status']}}
 | {type:'market.lead.save';payload:{id?:string;input:Omit<Input<MarketLead>,'convertedAt'|'communication'|'followUps'>}}
 | {type:'market.lead.transition';payload:{id:string;status:MarketLead['status'];customerId?:string;actualValue?:string;note:string;followUpDate?:string}}
 | {type:'market.lead.convertToCrm';payload:{id:string;customerId?:string;opportunity?:{title:string;domain:'garment'|'fabric';amount:string;currency:string;expectedDate:string}|null}}
 | {type:'market.quotation.save';payload:{id?:string;input:Omit<Input<MarketQuotation>,'documents'|'code'|'total'|'deliveryEvidence'|'responseEvidence'|'approval'|'convertedOrderId'|'lines'|'revision'|'rootId'|'previousId'|'costingSnapshots'|'feedback'>&{lines:Array<Omit<MarketQuoteLine,'id'|'amount'|'pricingTrialId'>&{id?:string}>;/** 仅新建时：基于此报价建立新版本（续期或改价）。 */previousId?:string}}}
 | {type:'market.quotation.submit';payload:{id:string}}
 | {type:'market.quotation.decide';payload:{id:string;decision:'approved'|'rejected';note:string}}
 | {type:'market.quotation.feedback.add';payload:{quotationId:string;expectedTarget:string;input:QuoteFeedbackInput}}
 | {type:'market.quotation.costing.save';payload:{quotationId:string;lineId:string;expectedTarget:string;input:QuoteCostInput;applyPrice:boolean;historyReference?:QuoteHistoryReference}}
 | {type:'market.quotation.status';payload:{id:string;status:MarketQuotation['status'];evidence:string;/** ord22：客户只接受部分条目时列出接受的条目，其余标记不再转。 */acceptLineIds?:string[]}}
 | {type:'market.quotation.void';payload:{id:string;reason:string}}
 | {type:'market.quotation.convert';payload:{id:string;type:'garment'|'fabric';due:string;ownerId:string;/** BB-QUO-5 本次转单的条目；缺省为全部未处理条目（兼容旧调用）。 */lineIds?:string[];season?:string;tradeScope?:'export'|'domestic';poNumber?:string;confirmationFileIds?:string[];confirmationEmailIds?:string[]}}
 | {type:'market.quotation.skipLines';payload:{id:string;lineIds:string[];reason:string}}
 | {type:'market.quotation.document';payload:{id:string;draft:boolean}}
 | {type:'market.marginFloor.set';payload:{family:'fabric'|'garment';minMarginPercent:string;effectiveFrom:string;reason:string}}
 | {type:'market.lookbook.save';payload:{id?:string;input:Omit<Input<MarketLookbook>,'preparedAt'|'snapshots'|'documents'|'currentDocumentId'>}}
 | {type:'market.lookbook.status';payload:{id:string;status:MarketLookbook['status']}};

export function createMarketState(_context:MistContext,_rootState:Partial<MistState>):MarketState { return {products:[],suppliers:[],relations:[],seasons:[],trends:[],shows:[],campaigns:[],leads:[],quotations:[],lookbooks:[]}; }
/** 报价转订单：建订单需 orders:write（主门禁），还须持有报价转化权 quotations:convert（2026-11 补判定点）。
 *  线索转 CRM 统一走 market.lead.convertToCrm，刻意按 relations:write + marketing:write 放行而不额外要求 seasons:write：
 *  内置业务/主管/超管三者同持；若自定义岗位只负责跟进并转化线索而不负责排展季，仍可合法转化展会来源线索。 */
export const QUOTATION_CONVERT_SCOPE='quotations:convert';
export const marketCommandExtraPermissions=(command:{type:string}):string[]=>command.type==='market.quotation.convert'?[QUOTATION_CONVERT_SCOPE]:command.type==='market.lead.convertToCrm'?['marketing:write']:command.type==='market.season.review'?['reports:admin','orders:read']:[];
export function marketCommandPermission(command:MarketCommand):string|null {
 // Restoring a hold must not let an archive editor bypass controlled shipment release.
 if(command.type==='market.relation.hold')return 'relations:admin';
 if(command.type==='market.import'){try{if(command.payload?.kind==='openingReceivable'||command.payload?.kind==='openingPayable')throw 0;return mistImportPermission(command.payload?.kind);}catch{throw new MistCommandError('VALIDATION','导入类型无效');}}
 // 建档/关联客户归 relations:write；配合 marketCommandExtraPermissions 中的 marketing:write，不再叠加 seasons:write。
 if(command.type.startsWith('market.customer.')||command.type==='market.lead.convertToCrm')return 'relations:write';
 if(command.type==='market.contact.delete')return command.payload?.kind==='supplier'?'suppliers:write':'relations:write';
 if(command.type==='market.attachment.set'){const scopes:Record<string,string>={product:'products',supplier:'suppliers',relation:'relations',season:'seasons',trend:'seasons',show:'seasons',campaign:'marketing',lead:'marketing',showLead:'seasons',quotation:'quotations',lookbook:'marketing'};const kind=command.payload?.kind;const scope=typeof kind==='string'&&Object.prototype.hasOwnProperty.call(scopes,kind)?scopes[kind]:undefined;if(!scope)throw new MistCommandError('VALIDATION','附件对象类型无效');return scope+':write';}
 if(command.type==='market.quotation.decide')return 'quotations:approve';
 if(command.type==='market.quotation.convert')return 'orders:write';
 if(command.type==='market.marginFloor.set')return 'pricing:admin';
 if(command.type.startsWith('market.quotation.'))return 'quotations:write';
 // 包 A / P6：评级、暂停、停用、恢复须 suppliers:admin（并须填原因）；档案、认证、联系人维护为 suppliers:write。
 if(command.type==='market.supplier.rate'||command.type==='market.supplier.status')return 'suppliers:admin';
 // 收款账户由财务登记与核实，与供应商档案维护分岗。
 if(command.type.startsWith('market.supplier.bank.'))return 'invoices:write';
 if(command.type.startsWith('market.supplier.'))return 'suppliers:write';
 if(command.type==='market.contact.save'&&command.payload?.kind==='supplier')return 'suppliers:write';
 if(command.type.startsWith('market.relation.')||command.type==='market.contact.save')return 'relations:write';
 if(command.type.startsWith('market.showLead.'))return 'seasons:write';
 if(command.type.startsWith('market.season.')||command.type.startsWith('market.trend.')||command.type.startsWith('market.show.'))return 'seasons:write';
 if(command.type.startsWith('market.campaign.')||command.type.startsWith('market.lead.')||command.type.startsWith('market.lookbook.'))return 'marketing:write';
 if(command.type.startsWith('market.product.'))return 'products:write';
 throw new MistCommandError('VALIDATION','未知市场操作');
}
export function getMarketReviews(rootState:MistState):MistReviewTask[] {
 const trials = new Map(rootState.platform?.pricing?.map(trial=>[trial.id,trial]));
 const fabricSnapshots = new Map(rootState.platform?.fabricCostSnapshots?.map(snap=>[snap.id,snap]));
 return (rootState.market?.quotations||[]).flatMap(q=>[...(q.approvalHistory||[]),...(q.approval?[q.approval]:[])].map((approval,index)=>({
  id:approval.id,roundNumber:index+1,kind:'quotation' as const,entityId:q.id,title:q.code+' 报价审批',requesterId:approval.requesterId,
  reviewerIds:approval.reviewerIds?.length?approval.reviewerIds:[approval.reviewerId],status:approval.status,submittedAt:approval.submittedAt,
  decision:approval.status==='pending'?undefined:reviewDecision(approval.decidedByName||rootState.members?.find(m=>m.userId===(approval.decidedBy||approval.reviewerId))?.name||approval.decidedBy||approval.reviewerId,approval.decidedAt,approval.note),
  requiredPermission:'quotations:approve',target:{view:'quotations',id:q.id},fileIds:approval.fileIds,
  details:[...quoteApprovalDisplayDetails(approval.details),...(approval.pricingTrialRefs||[]).flatMap(ref=>{
   const trial = trials.get(ref.trialId), label = '定价试算 · 第 '+ref.position+' 行';
   if (!trial || trial.quotationId!==q.id || trial.lineId!==ref.lineId || typeof trial.netUsdCost!=='number' || !Number.isFinite(trial.netUsdCost) || !Number.isFinite(trial.finalUnitPrice)) return [{label,value:'原试算记录不可用'}];
   const currency = trial.currency||'USD';
   const fabricSnap = trial.fabricCostSnapshotId ? fabricSnapshots.get(trial.fabricCostSnapshotId) : undefined;
   const reviewReasonText = fabricSnap?.result?.reviewReasons?.filter(Boolean).join('；') || '';
   const fabricParts = fabricSnap
    ? [
       '面料核价 '+fabricSnap.code,
       ...(fabricSnap.result?.needsManualReview ? ['需人工复核'+(reviewReasonText ? '：'+reviewReasonText : '')] : []),
      ]
    : [];
   const value = [
    '净成本 '+trial.netUsdCost.toFixed(4)+' '+currency+'/'+ref.unit,
    '成本加成 '+trial.profitMargin+'%', '佣金 '+trial.commissionRate+'%',
    '建议单价 '+trial.finalUnitPrice.toFixed(4)+' '+currency+'/'+ref.unit,
    ...(trial.params?[pricingParamsText(trial.params)]:[]),
    ...fabricParts,
    '依据：'+trial.basis, ...(trial.deviationReason?['偏离理由：'+trial.deviationReason]:[]),
   ].join('；');
   return [
    {label,value},
    ...(fabricSnap?.result?.needsManualReview
     ? [{label:'需人工复核',value:`第 ${ref.position} 行 · ${fabricSnap.code}${reviewReasonText ? '：'+reviewReasonText : ''}`}]
     : []),
   ];
  })],
 })));
}
/** Present old frozen evidence without changing its stored facts or audit identifiers. */
function quoteApprovalDisplayDetails(details:MarketQuoteApproval['details']):MarketQuoteApproval['details']{
 return details.map(row=>{
  if(row.label==='核算快照')return {label:'核算依据',value:row.value.replace(/^[^;\n]+ \/ quote-cost-[^;\n]+;\s*(supplier|breakdown);\s*/,(_,mode)=>mode==='supplier'?'供应商报价；':'分项核算；').replace(/;\s*margin\s+([^;]+);/,'；目标销售毛利率 $1；').replace(/;\s*markup\s+([^;]+);/,'；成本加成率 $1；')};
  if(row.label==='本行整笔费用分摊')return {...row,value:row.value.replace(/^[A-Za-z0-9_-]+;\s*(?=\d)/,'')};
  return row;
 });
}
export type MarketCommandOptions = {
 /** 仅限服务端内部由已确认辅料开发任务转档（development.trimTask.catalog）传入，核验保留任务原绑定历史供应商。 */
 confirmedTrimTask?: { devId: string; taskId: string };
 /** 仅限服务端内部由线索转 CRM（convertLeadToCrm）传入，允许将线索状态流转为 Converted 并接续客户跟进与待办。 */
 allowLeadConvert?: boolean;
};
export function applyMarketCommand(rootState:MistState,command:MarketCommand,context:MistContext,options?:MarketCommandOptions):MistCommandResult { return execute(rootState,command,context,options); }

function fail(message:string,code='VALIDATION'):never { throw new MistCommandError(code,message); }
const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function requireRecord<T>(value:T,label:string):T{if(!isRecord(value))fail(label+'格式无效');return value;}
const str=(value:unknown,label:string,required=true,max=8000):string=>{if(typeof value!=='string'||value.length>max||required&&!value.trim())return fail(label+'未填写或格式无效');return value.trim();};
const one=<T extends string>(value:unknown,values:readonly T[],label:string):T=>values.includes(value as T)?value as T:fail(label+'无效');
const find=<T extends {id:string}>(items:T[],id:unknown,label:string):T=>items.find(r=>r.id===id)||fail(label+'不存在','NOT_FOUND');
const arr=(value:unknown,label:string):string[]=>{if(!Array.isArray(value)||value.length>200)return fail(label+'格式无效');return [...new Set(value.map(v=>str(v,label)))];};
const day=(value:unknown,label:string,optional=false)=>{const v=str(value,label,!optional);if(!v&&optional)return '';if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v+'T00:00:00Z'))||!isCalendarDay(v))return fail(label+'格式无效');return v;};
const span=(start:unknown,end:unknown)=>{const startDate=day(start,'开始日期'),endDate=day(end,'结束日期');if(endDate<startDate)fail('结束日期不能早于开始日期');return {startDate,endDate};};
const currency=(v:unknown)=>{const s=str(v,'币种').toUpperCase();return /^[A-Z]{3}$/.test(s)?s:fail('币种必须为三个英文字母');};
const decimal=(v:unknown,label:string,precision=2,positive=false)=>{if(typeof v!=='string'||!new RegExp('^\\d{1,10}(\\.\\d{1,'+precision+'})?$').test(v))return fail(label+'须为最多'+precision+'位小数的非负数字');const [a,b='']=v.split('.');const minor=BigInt(a)*BigInt(10)**BigInt(precision)+BigInt(b.padEnd(precision,'0'));if(positive&&minor<=BigInt(0))return fail(label+'必须大于0');return {minor,text:a.replace(/^0+(?=\d)/,'')+(b?'.'+b:'')};};
const display=(n:bigint,precision=2)=>`${n/BigInt(10)**BigInt(precision)}.${String(n%BigInt(10)**BigInt(precision)).padStart(precision,'0')}`;
const MARKET_SHANGHAI_DAY_FORMAT=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
export function marketBusinessDate(instant:string|Date){const parts=MARKET_SHANGHAI_DAY_FORMAT.formatToParts(new Date(instant));const get=(key:string)=>parts.find(p=>p.type===key)!.value;return get('year')+'-'+get('month')+'-'+get('day');}
const count=(value:unknown,label:string)=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1e9?value:fail(label+'须为非负数');
function attachmentIds(root:MistState,value:unknown){const ids=arr(value||[],'附件');ids.forEach(id=>find(root.files,id,'附件'));return ids;}
function base(root:MistState,context:MistContext,input:{fileIds?:string[];note?:string},old?:RecordBase):RecordBase{return {id:old?.id||context.id(),createdAt:old?.createdAt||context.now,updatedAt:context.now,fileIds:attachmentIds(root,input.fileIds),note:str(input.note||'','备注',false)};}
type RelationHistoryRow={key:string;change:RelationHoldChange};
function relationHistoryRows(r:Pick<MarketRelation,'id'|'holdHistory'|'holdHistoryKeys'>):RelationHistoryRow[]{return(r.holdHistory||[]).map((change,index)=>({key:r.holdHistoryKeys?.[index]||`relation:${r.id}:${index}`,change}));}
function setRelationHistory(r:MarketRelation,rows:RelationHistoryRow[]){const seen=new Set<string>(),unique=rows.filter(row=>{if(seen.has(row.key))return false;seen.add(row.key);return true;});r.holdHistory=unique.map(row=>({...row.change}));r.holdHistoryKeys=unique.map(row=>row.key);}
function put<T extends RecordBase>(rows:T[],row:T,old?:T){if(old)rows[rows.indexOf(old)]=row;else rows.unshift(row);}
function history(root:MistState,ctx:MistContext,kind:string,id:string,text:string,fileIds:string[]=[]){root.events.unshift({id:ctx.id(),entityType:kind,entityId:id,actor:ctx.actorName,at:ctx.now,text,fileIds});}
function supplierRef(root:MistState,m:MarketState,id:string,now:string|false,retainedSupplierId?:string){
 if(!id)return '';
 const s=find(m.suppliers,id,'供应商');
 if(now){
  if(retainedSupplierId&&s.id===retainedSupplierId){
   if(isServiceSupplier(s))fail('服务商不能作为生产供应商','PRECONDITION');
  }else{
   const unavailable=productionSupplierUnavailableReason(s,supplierBusinessDay(now));
   if(unavailable)fail(unavailable,'PRECONDITION');
   if(m.relations.some(r=>r.supplierId===s.id&&r.status==='archived'))fail('供应商关系档案已归档，请先恢复后再关联','PRECONDITION');
   const held=relationHoldReason(root,{supplierId:s.id});
   if(held)fail(held,'PRECONDITION');
  }
 }
 return s.id;
}
function validateSource(root:MistState,devId:string,versionId:string,pass=false){if(!devId&&!versionId)return;const d=find(root.devs,devId,'来源开发案'),v=find(root.versions,versionId,'来源版本');if(v.devId!==d.id||!d.versionIds.includes(v.id))fail('来源版本不属于该开发案');if(d.closure?.kind==='cancelled')fail('来源开发案已取消，不能转产品档案或新建报价','PRECONDITION');if(pass&&(!v.qc||v.qc.result==='reject'||v.qcDecision))fail('只有 QC 通过或有保留通过的准确版本可以转产品档案','PRECONDITION');}
function productRefs(m:MarketState,ids:unknown,retainedIds?:readonly string[]){const unique=arr(ids||[],'产品'),retained=retainedIds?new Set(retainedIds):undefined;unique.forEach(id=>{if(find(m.products,id,'产品').status!=='active'&&!retained?.has(id))fail('已归档产品不可用于新活动');});return unique;}
/** 报价计价单位：面料只能 米 / 码 / 公斤，成衣只能 件 / 套；不换算、不预填。辅料等其他类别不在两个板块内，不限定。 */
export const QUOTE_UNITS={fabric:['米','码','公斤'],garment:['件','套']} as const;
export type QuoteFamily=keyof typeof QUOTE_UNITS;
export const QUOTE_FAMILY_LABEL:Record<QuoteFamily,string>={fabric:'面料',garment:'成衣'};
/** 条目所属板块：产品档案按类别，开发版本按开发案业务域。 */
export function quoteLineFamily(state:{devs:Array<{id:string;values:{domain?:'fabric'|'garment';category?:string}}>},market:{products:MarketProduct[]},line:{productId?:string;sourceDevId?:string}):QuoteFamily|undefined{
 if(line.productId){const p=market.products.find(x=>x.id===line.productId);return p?.category==='fabric'||p?.category==='garment'?p.category:undefined;}
 const d=line.sourceDevId?state.devs.find(x=>x.id===line.sourceDevId):undefined;return d?developmentDomain(d.values):undefined;
}
/** 某板块的合法计价单位；不在板块内返回 undefined（不限定）。 */
export function quoteUnitOptions(family:QuoteFamily|undefined):readonly string[]|undefined{return family?QUOTE_UNITS[family]:undefined;}
/** 单位对该板块合法时原样返回，否则返回空（留空由人工选择）。 */
export function legalQuoteUnit(family:QuoteFamily|undefined,unit:string|undefined):string{const options=quoteUnitOptions(family),u=(unit||'').trim();return !options||options.includes(u)?u:'';}
/** Archive unit cost is usable only on the same currency and pricing unit; no implicit FX or unit conversion. */
export function quotationProductCost(product:Pick<MarketProduct,'cost'|'currency'|'unit'>|undefined,quoteCurrency:string,quoteUnit:string):string|null{
 if(!product||product.currency!==quoteCurrency.trim().toUpperCase()||!quoteUnit.trim()||product.unit.trim()!==quoteUnit.trim())return null;
 try{return decimal(product.cost,'产品成本',4).minor>BigInt(0)?product.cost:null;}catch{return null;}
}
/** 客户专属开发案（开发案有客户）只能报给该客户；与转订单校验（mistOrderSource）同一口径，避免报价走完审批、发送、接受后才在转单时被拒。 */
export function quoteSourceCustomerProblem(root:Pick<MistState,'devs'>,customerId:string,sourceDevId:string,label:string):string|null{const d=sourceDevId?root.devs.find(x=>x.id===sourceDevId):undefined;return d?.customerId&&d.customerId!==customerId?`条目「${label}」的来源开发案 ${d.code} 属于 ${d.customer||'其他客户'}，不能报给本报价客户`:null;}
function sourceLine(root:MistState,m:MarketState,input:Omit<MarketQuoteLine,'id'|'amount'|'pricingTrialId'>&{id?:string},ctx:MistContext,quoteCurrency:string,customerId:string,guard?:{canEditCost:boolean;canReadProductCost:boolean;oldLine?:MarketQuoteLine;skipProductCostFallback?:boolean;preserveMaskedTrialCost?:boolean},reuseLineId?:string):MarketQuoteLine{
 requireRecord(input,'报价条目');
 const productId=str(input.productId||'','产品',false);let sourceDevId=str(input.sourceDevId||'','来源开发案',false),sourceVersionId=str(input.sourceVersionId||'','来源版本',false);
 if(!productId&&!sourceVersionId)fail('报价条目须选择产品档案或准确开发版本');
 if(productId){const p=find(m.products,productId,'产品');if(p.status!=='active')fail('归档产品不可新增报价');if(sourceVersionId&&sourceVersionId!==p.sourceVersionId||sourceDevId&&sourceDevId!==p.sourceDevId)fail('产品与来源版本不一致');sourceDevId=p.sourceDevId;sourceVersionId=p.sourceVersionId;}
 validateSource(root,sourceDevId,sourceVersionId);
 {const p=quoteSourceCustomerProblem(root,customerId,sourceDevId,String(input.name||input.style||''));if(p)fail(p,'PRECONDITION');}
 const price=decimal(input.price,'单价').text,qty=decimal(input.qty,'数量',4,true).text,product=productId?find(m.products,productId,'产品'):undefined;
 const unit=str(input.unit,'单位'),family=quoteLineFamily(root,m,{productId,sourceDevId}),units=quoteUnitOptions(family);
 if(units&&!units.includes(unit))fail(`${QUOTE_FAMILY_LABEL[family!]}条目「${str(input.name,'品名')}」计价单位只能是 ${units.join(' / ')}，不能用“${unit}”；不自动换算`);
 const productCost=quotationProductCost(product,quoteCurrency,unit);
 let cost:string,costBasis:'product'|'unverified',preservedTrialId:string|undefined;
 if(guard&&!guard.canEditCost){
  const rawCost=input.cost?decimal(input.cost,'参考成本价',4).text:'';
  if(rawCost&&!(guard.canReadProductCost&&productCost!==null&&rawCost===productCost))throw new MistCommandError('FORBIDDEN','没有报价成本修改权限',403);
  const oldLine=guard.oldLine;
  if(oldLine&&oldLine.cost){cost=oldLine.cost;costBasis=oldLine.costBasis||(productCost!==null?'product':'unverified');}
  else if(!guard.skipProductCostFallback&&productCost!==null){cost=productCost;costBasis='product';}
  else{cost='';costBasis=oldLine?.costBasis||'unverified';}
  if(oldLine?.pricingTrialId&&oldLine.price===price&&oldLine.qty===qty&&oldLine.unit===unit&&oldLine.productId===productId&&oldLine.sourceDevId===sourceDevId&&oldLine.sourceVersionId===sourceVersionId)preservedTrialId=oldLine.pricingTrialId;
 }else{
  const oldLine=guard?.oldLine;
  const rawCostText=typeof input.cost==='string'?input.cost.trim():'';
  if(guard?.preserveMaskedTrialCost&&oldLine?.pricingTrialId&&!rawCostText){
   cost=oldLine.cost;
   costBasis=oldLine.costBasis||(productCost!==null?'product':'unverified');
   if(oldLine.price===price&&oldLine.qty===qty&&oldLine.unit===unit&&oldLine.productId===productId&&oldLine.sourceDevId===sourceDevId&&oldLine.sourceVersionId===sourceVersionId)preservedTrialId=oldLine.pricingTrialId;
  }else{
   costBasis=productCost!==null?'product':'unverified';
   cost=productCost??(input.cost?decimal(input.cost,'参考成本价',4).text:'');
  }
 }
 const name=str(input.name,'品名'),specs=family?normalizeQuoteSpecs(family,(input as {specs?:unknown}).specs,QUOTE_UNITS[family],name,fail):{};
 return {id:reuseLineId||ctx.id(),productId,sourceDevId,sourceVersionId,name,style:str(input.style,'款号'),specification:str(input.specification,'规格',false),qty,unit,price,cost,costBasis,amount:marketLineAmount(qty,price),...(preservedTrialId?{pricingTrialId:preservedTrialId}:{}),...(Object.keys(specs).length?{specs}:{}),family:family||null};
}
/**
 * 编辑已保存报价时，按服务端已保存的条目判断各板块当时冻结的底价线状态（#72 修改参数不影响已保存报价）：
 * - 该板块已有冻结版本 → 沿用该版本（不因之后的参数调整放宽或收紧）；
 * - 该板块当时已有条目但无适用底价线 → 沿用“无底价线”（之后首次设线或预设版本到期都不追溯）；
 * - 该板块是本次新加入的 → 返回 undefined，由调用方取当日适用版本。新报价 / 新版本不经过这里。
 * 只读已保存的 old.lines，客户端提交的 marginFloor 不参与判断（sourceLine 不接收该字段）。
 */
function keptMarginFloor(old:MarketQuotation,family:QuoteFamily):{floor:FrozenMarginFloor|undefined}|undefined{
 const f=old.lines.find(x=>x.marginFloor&&x.marginFloor.family===family)?.marginFloor;if(f)return {floor:{...f}};
 return old.lines.some(x=>!x.marginFloor&&savedLineFamily(x)===family)?{floor:undefined}:undefined;
}
/**
 * 已保存条目保存时所属板块，只看条目上保存时冻结的事实，不从产品档案当前类别回推（类别可合法修改）：
 * 冻结底价线的板块 → 保存时记录的 family（null=当时不属两板块）。缺少 family 的条目不推断（不按单位猜），
 * 返回 undefined：编辑时按新加入板块取当日适用底价线。旧数据由 backfillQuoteLineFamilies 统一补齐。
 */
export function savedLineFamily(x:Pick<MarketQuoteLine,'marginFloor'|'family'|'unit'>):QuoteFamily|undefined{
 if(x.marginFloor)return x.marginFloor.family;
 return x.family||undefined;
}
/**
 * 一次性数据更新（开发 / 测试环境均为模拟数据，按新规则统一改数据，不保留旧数据兼容推断）：
 * 给缺少 family、也没有冻结底价线的报价条目，按条目来源（产品档案 / 开发案）当前类别写入板块事实；
 * 辅料等不属两板块的写 null；来源已不存在的保持缺省（编辑时按新加入板块取当日底价线）。幂等：已有 family 的条目不改。
 */
export function backfillQuoteLineFamilies(root:{devs:Array<{id:string;values:{domain?:'fabric'|'garment';category?:string}}>},m:{products:MarketProduct[];quotations:MarketQuotation[]}):number{
 let changed=0;
 for(const q of m.quotations||[])for(const l of q.lines||[]){
  if(l.family!==undefined||l.marginFloor)continue;
  const known=l.productId?m.products.some(p=>p.id===l.productId):!!(l.sourceDevId&&root.devs.some(d=>d.id===l.sourceDevId));
  if(!known)continue;
  l.family=quoteLineFamily(root,m,l)??null;changed++;
 }
 return changed;
}
/** 审批详情里的条目来源：产品档案款号或“开发案编号 / 准确版本号”，查不到时退回原始编号。 */
function quoteLineSourceLabel(root:MistState,m:MarketState,l:MarketQuoteLine){
 if(l.productId){const p=m.products.find(x=>x.id===l.productId);return p?`产品档案 ${p.sku}`:l.productId;}
 const d=root.devs.find(x=>x.id===l.sourceDevId),v=root.versions.find(x=>x.id===l.sourceVersionId);return d&&v?`开发 ${d.code} / ${v.label}`:`${l.sourceDevId}/${l.sourceVersionId}`;
}
/** 新版本只能基于同一客户、已离开草稿且尚无后续版本的报价；已转单的报价不再出新版本。 */
function quotationPrevious(m:MarketState,old:MarketQuotation|undefined,previousId:string|undefined,customerId:string){
 if(!previousId)return undefined;
 if(old)fail('已有报价不能改挂版本来源');
 const previous=find(m.quotations,previousId,'来源报价');
 if(previous.status==='Draft')fail('草稿报价请直接编辑，无需新建版本');
 if(previous.status==='Voided')fail('已作废报价不能作为新版本来源','PRECONDITION');
 // ord20：部分条目已转订单时可对剩余条目出新版本；已转条目留在原版本，全部处理完的报价不再出新版本。
 if(quotationConversionStarted(previous)&&!quotationPendingLines(previous).length)fail('报价条目已全部转订单或不再转，不能再出新版本');
 if(previous.customerId!==customerId)fail('新版本须沿用原报价客户');
 const next=m.quotations.find(q=>q.previousId===previous.id&&q.status!=='Voided');
 if(next)fail(`此报价已有新版本 ${next.code}，请基于最新版本修改`);
 return previous;
}
function quotationRootCode(m:MarketState,q:MarketQuotation){const root=q.rootId?m.quotations.find(x=>x.id===q.rootId):q;return root?.code||q.code.replace(/-V\d+$/,'');}
/** 报价所在版本链（按版本号升序）。 */
/** 报价汇率校验：人民币报价不记；外币报价可填，须为正数、最多 6 位小数。 */
export function quoteFxRate(cur:string,raw:unknown):string|undefined{if(cur==='CNY'||raw===undefined||raw===null||raw==='')return undefined;if(typeof raw!=='string'||!/^\d{1,6}(\.\d{1,6})?$/.test(raw.trim())||!(Number(raw)>0))fail('报价汇率须为正数，最多 6 位小数（1 单位报价币种折人民币）');return raw.trim();}
export function quotationVersions(m:MarketState,q:MarketQuotation){const rootId=q.rootId||q.id;return m.quotations.filter(x=>x.id===rootId||x.rootId===rootId).sort((a,b)=>(a.revision||1)-(b.revision||1));}
/** BB-QUO-6 从当前报价版本冻结报价单快照；服务端渲染前与命令落库时各算一次，指纹必须一致。 */
export function prepareQuotationDocumentSnapshot(root:MistState,payload:{id:unknown;draft:unknown},ctx:MistContext):QuoteDocumentSnapshot{
 if(!isRecord(payload)||Object.keys(payload).some(k=>k!=='id'&&k!=='draft'))fail('报价单内容只能由服务端按当前报价生成');
 const m=(root as MistState&{market?:MarketState}).market;if(!m)fail('报价不存在','NOT_FOUND');const q=find(m!.quotations,payload.id,'报价');if(q.status==='Voided')fail('已作废报价不能生成报价单','PRECONDITION');if((q.documents?.length||0)>=100)fail('单张报价单文件生成记录已达上限（最多 100 份），请直接下载已有文件或新建版本','LIMIT_EXCEEDED');if(typeof payload.draft!=='boolean')fail('请选择生成正式版或草稿版');
 const customer=root.customers.find(c=>c.id===q.customerId),issuer=root.settings.companyProfile,blocked=quotationDocumentBlocker({issuer,customerFound:!!customer,lineCount:q.lines.length});if(blocked)fail(blocked,'PRECONDITION');
 if(!payload.draft){const formal=quotationFormalDocumentBlocker(q,quotationNeedsApproval(q));if(formal)fail(formal,'PRECONDITION');}
 if(!ctx.actorId)fail('缺少真实生成人');
 return buildQuotationDocumentSnapshot({q,issuer:issuer!,customer:customer!,family:l=>quoteLineFamily(root,m!,l),draft:payload.draft as boolean,date:marketBusinessDate(ctx.now),now:ctx.now,actorName:ctx.actorName,actorId:ctx.actorId!});
}
export function quotationNeedsApproval(q:MarketQuotation){if(q.costMasked)return q.requiresApproval===true;return q.requiresApproval===true||q.lines.some(l=>l.costBasis==='unverified'||!l.cost||decimal(l.price,'单价',4).minor<decimal(l.cost,'成本',4).minor||lineBelowMarginFloor(l));}
/** 低于保存时冻结的最低毛利率的条目（与“低于成本 / 成本未核实”并存）。 */
export function quotationMarginFloorBreaches(q:Pick<MarketQuotation,'lines'>){return q.lines.filter(l=>lineBelowMarginFloor(l)).map(l=>({line:l,margin:quoteLineMarginPercent(l.price,l.cost),floor:l.marginFloor!}));}
function archiveApproval(q:MarketQuotation){
 if(q.approval&&!q.approvalHistory?.some(a=>a.id===q.approval!.id)){
  if((q.approvalHistory?.length||0)>=100)fail('单份报价审批历史已达上限（最多 100 条），请新建报价版本','LIMIT_EXCEEDED');
  q.approvalHistory=[...(q.approvalHistory||[]),{...q.approval,details:q.approval.details.map(d=>({...d})),fileIds:[...q.approval.fileIds],...(q.approval.costingRefs?{costingRefs:q.approval.costingRefs.map(ref=>({...ref}))}:{}),...(q.approval.pricingTrialRefs?{pricingTrialRefs:q.approval.pricingTrialRefs.map(ref=>({...ref}))}:{})}];
 }
}
function peekCustomerRelation(root:MistState,m:MarketState,customerId:string){
 const customer=find(root.customers,customerId,'客户');const relation=m.relations.find(r=>r.customerId===customerId);
 const prevContacts=relation?.contacts||[];
 const contacts=root.contacts.filter(c=>c.customerId===customerId).map(c=>({id:c.id,name:c.name,role:c.role,email:c.email,phone:c.phone,primary:prevContacts.find(old=>old.id===c.id)?.primary||false}));
 return {customer,relation,contacts};
}
function customerRelation(root:MistState,m:MarketState,customerId:string,ctx:MistContext){
 const customer=find(root.customers,customerId,'客户');let relation=m.relations.find(r=>r.customerId===customerId);
 if(!relation){relation={...base(root,ctx,{}),name:customer.name,category:'Customer',customerId,supplierId:'',country:customer.country,address:customer.city,aliases:[],status:'active',contacts:[]};m.relations.push(relation);}
 relation.name=customer.name;relation.country=customer.country;relation.address=customer.city;
 relation.contacts=root.contacts.filter(c=>c.customerId===customerId).map(c=>({id:c.id,name:c.name,role:c.role,email:c.email,phone:c.phone,primary:relation!.contacts.find(old=>old.id===c.id)?.primary||false}));
 return relation;
}
function parseDecimalToCentsBigInt(raw:number|string|undefined):bigint|null{
 if(raw===undefined||raw===null)return null;
 let text:string;
 if(typeof raw==='number'){
  if(!Number.isFinite(raw))return null;
  text=String(raw);
 }else if(typeof raw==='string'){
  text=raw.trim();
  if(!text)return null;
 }else{
  return null;
 }
 const match=/^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(text);
 if(!match)return null;
 const neg=match[1]==='-';
 const intPart=match[2]||'0';
 const fracPart=match[3]??match[4]??'';
 const expStr=match[5];
 const rawDigits=intPart+fracPart;
 let start=0;
 while(start<rawDigits.length&&rawDigits.charCodeAt(start)===48)start++;
 if(start===rawDigits.length)return BigInt(0);
 let exp=0;
 if(expStr!==undefined){
  const expNeg=expStr.startsWith('-');
  const expDigits=expStr.replace(/^[+-]?0*/,'');
  if(expDigits.length>6){
   if(expNeg)return BigInt(0);
   fail('季节复盘订单金额超出支持范围');
  }
  exp=expDigits?(expNeg?-Number(expDigits):Number(expDigits)):0;
 }
 let end=rawDigits.length;
 while(end>start&&rawDigits.charCodeAt(end-1)===48)end--;
 const digits=rawDigits.slice(start,end);
 const shift=2+exp-fracPart.length+(rawDigits.length-end);
 if(digits.length+shift>1000)fail('季节复盘订单金额超出支持范围');
 if(shift>=0){
  const cents=BigInt(digits)*(BigInt(10)**BigInt(shift));
  return neg&&cents>BigInt(0)?-cents:cents;
 }
 const drop=-shift;
 if(drop>digits.length)return BigInt(0);
 const keepLen=digits.length-drop;
 const keepStr=keepLen>0?digits.slice(0,keepLen):'0';
 const firstDropped=digits.charCodeAt(keepLen)-48;
 let cents=BigInt(keepStr);
 if(firstDropped>=5)cents+=BigInt(1);
 return neg&&cents>BigInt(0)?-cents:cents;
}
function reviewAmountSum(amounts:Array<number|string|undefined>):string{
 let total=BigInt(0);
 for(const raw of amounts){
  const minor=parseDecimalToCentsBigInt(raw);
  if(minor!==null)total+=minor;
 }
 return total<BigInt(0)?'-'+display(-total):display(total);
}
function execute(root:MistState,command:MarketCommand,ctx:MistContext,options?:MarketCommandOptions):MistCommandResult {
 marketCommandPermission(command);const m=(root as MistState&{market:MarketState}).market;if(!m)fail('市场公司未初始化','INVALID_STATE');
 if(!isRecord(command.payload))fail('操作参数格式无效');
 let result:MistCommandResult={};const eventsBefore=root.events.length;
 if(command.type==='market.showLead.save'){requireRecord(command.payload.input,'展会线索内容');if(command.payload.input.source!=='show')fail('展会线索的来源类型无效');return execute(root,{type:'market.lead.save',payload:command.payload},ctx);}
 if(command.type==='market.showLead.transition'){if(command.payload?.status==='Converted')throw new MistCommandError('FORBIDDEN','线索转客户请通过「转入 CRM」操作完成',403);if(find(m.leads,command.payload.id,'线索').source!=='show')fail('此线索不属于展会');return execute(root,{type:'market.lead.transition',payload:command.payload},ctx);}
 switch(command.type){
  case 'market.customer.update': {
   const {id,patch}=command.payload;requireRecord(patch,'客户更新内容');const customer=find(root.customers,id,'客户'),next={...customer};
   if(m.relations.some(r=>r.customerId===id&&r.status==='archived'))fail('客户已停用，请先恢复关系档案后再编辑','PRECONDITION');
   if((patch as Record<string,unknown>).owner!==undefined)fail('负责人须按账号选择');
   for(const key of ['name','country','city','industry','grade','terms','incoterm','categories'] as const)if(patch[key]!==undefined)next[key]=str(patch[key],key,key==='name');
   let ownerText='';if(patch.ownerId!==undefined&&patch.ownerId!==customer.ownerId){const owner=resolveMember(ctx,patch.ownerId,'客户负责人');ownerText=' · '+ownerChangeText('负责人',customer.owner,owner.name);next.owner=owner.name;next.ownerId=owner.id;}
   if(patch.currency!==undefined)next.currency=currency(patch.currency);
   if(patch.since!==undefined)next.since=day(patch.since,'合作起始日',true);
   if(patch.creditLimit!==undefined){if(typeof patch.creditLimit!=='number'||!Number.isFinite(patch.creditLimit))fail('信用额度格式无效');mistMoneyMinor(patch.creditLimit);next.creditLimit=patch.creditLimit;}
   const changesCredit=customer.creditLimit!==next.creditLimit||(customer.currency!==next.currency&&(customer.creditLimit>0||next.creditLimit>0));
   if(changesCredit){const held=relationHoldReason(root,{customerId:id});if(held)fail('客户已冻结，请先解冻后再调整信用额度','PRECONDITION');}
   assertCustomerFieldAuthority(ctx,customer,next);
   Object.assign(customer,next);customerRelation(root,m,id,ctx).updatedAt=ctx.now;
   root.devs.filter(d=>d.customerId===id).forEach(d=>{d.customer=next.name;d.values.customer=next.name;});root.orders.filter(o=>o.customerId===id).forEach(o=>o.customer=next.name);
   history(root,ctx,'customer',id,'更新客户档案 '+customer.name+ownerText);return{id,customerId:id};
  }
  case 'market.contact.delete': {
   const i=command.payload;
   if(i.kind==='customer'){
    const peek=peekCustomerRelation(root,m,i.parentId);
    if(peek.relation?.status==='archived')fail('已归档关系档案的联系人已冻结','PRECONDITION');
    find(peek.contacts,i.id,'当前组织联系人');
   }
   let parent=i.kind==='customer'?customerRelation(root,m,i.parentId,ctx):i.kind==='supplier'?find(m.suppliers,i.parentId,'供应商'):find(m.relations,i.parentId,'关系档案');
   if(i.kind==='relation'&&((parent as MarketRelation).supplierId||(parent as MarketRelation).category==='Supplier')&&!(parent as MarketRelation).customerId&&typeof ctx.can==='function'&&!ctx.can('suppliers:write'))throw new MistCommandError('FORBIDDEN','维护供应商联系人需要供应商编辑权限',403);
   if(i.kind!=='supplier'&&(parent as MarketRelation).status==='archived')fail('已归档关系档案的联系人已冻结','PRECONDITION');
   const removed=find(parent.contacts,i.id,'当前组织联系人');parent.contacts=parent.contacts.filter(c=>c.id!==i.id);parent.updatedAt=ctx.now;
   if(i.kind==='supplier'){const relation=m.relations.find(r=>r.supplierId===parent.id&&!r.customerId);if(relation)relation.contacts=parent.contacts.map(c=>({...c}));}
   else {const relation=parent as MarketRelation;if(relation.supplierId&&!relation.customerId)find(m.suppliers,relation.supplierId,'供应商').contacts=parent.contacts.map(c=>({...c}));if(relation.customerId)root.contacts=root.contacts.filter(c=>c.id!==i.id||c.customerId!==relation.customerId);}
   const linked=parent as MarketRelation;history(root,ctx,linked.customerId?'customer':'relation',linked.customerId||linked.supplierId||parent.id,'删除联系人 '+removed.name);return{id:parent.id,contactId:i.id};
  }
  case 'market.import': {
   const {kind,rows}=command.payload;
   const snapCustomers=structuredClone(root.customers);
   const snapContacts=structuredClone(root.contacts);
   const snapMarket=structuredClone(m);
   const prevEventsLen=root.events.length;
   try {
    return mistImportRun(kind,rows,ctx,m,next=>execute(root,next as MarketCommand,ctx) as {id?:string;customerId?:string},fail);
   } catch (err) {
    root.customers=snapCustomers;
    root.contacts=snapContacts;
    Object.assign(m,snapMarket);
    if (root.events.length > prevEventsLen) root.events.splice(0, root.events.length - prevEventsLen);
    throw err;
   }
  }
  case 'market.customer.create': {
   const input=requireRecord(command.payload.input,'客户信息');
   const suppliedCode=str(input.code||'','客户编码',false,120);
   let code=suppliedCode;
   if(!code){code=nextSerialCode('CUS-',root.customers.map(c=>c.code.toUpperCase()),4);}
   if(root.customers.some(c=>c.code.toLowerCase()===code.toLowerCase()))fail('客户编码已存在');
   const creditLimit=input.creditLimit===undefined?0:input.creditLimit;
   if(typeof creditLimit!=='number'||!Number.isFinite(creditLimit))fail('信用额度格式无效');
   mistMoneyMinor(creditLimit);
   const customer:MistCustomer={id:ctx.id(),code,name:str(input.name,'客户名称'),country:str(input.country,'国家',false),city:str(input.city,'城市',false),industry:str(input.industry,'行业',false),...(()=>{if((input as Record<string,unknown>).owner!==undefined)fail('负责人须按账号选择');const owner=resolveMember(ctx,input.ownerId,'客户负责人');return{owner:owner.name,ownerId:owner.id};})(),grade:str(input.grade,'等级',false),currency:currency(input.currency),terms:str(input.terms,'付款条款',false),incoterm:str(input.incoterm,'贸易术语',false),categories:str(input.categories,'主要品类',false),creditLimit,since:day(input.since,'合作起始日',true)};
   const relation:MarketRelation={...base(root,ctx,{}),name:customer.name,category:'Customer',customerId:customer.id,supplierId:'',country:customer.country,address:customer.city,aliases:[],status:'active',contacts:[]};
   assertCustomerFieldAuthority(ctx,undefined,customer);
   if(root.customers.length>=10000)fail('客户档案已达上限（最多 10000 条）','LIMIT_EXCEEDED');
   if(m.relations.length>=20000)fail('关系档案已达上限（最多 20000 条）','LIMIT_EXCEEDED');
   root.customers.push(customer);m.relations.push(relation);
   history(root,ctx,'customer',customer.id,'创建客户档案 '+customer.name);
   return {id:customer.id,customerId:customer.id,relationId:relation.id};
  }
  case 'market.attachment.set':{const i=command.payload;const collections={product:m.products,supplier:m.suppliers,relation:m.relations,season:m.seasons,trend:m.trends,show:m.shows,campaign:m.campaigns,lead:m.leads,quotation:m.quotations,lookbook:m.lookbooks,showLead:m.leads};if(typeof i.kind!=='string'||!Object.prototype.hasOwnProperty.call(collections,i.kind))fail('附件对象类型无效');if(i.kind==='showLead'&&find(m.leads,i.id,'展会线索').source!=='show')fail('该附件不属于展会线索');const row=find<RecordBase>(collections[i.kind],i.id,'附件所属对象');if(i.kind==='relation'&&((row as MarketRelation).supplierId||(row as MarketRelation).category==='Supplier')&&typeof ctx.can==='function'&&!ctx.can('suppliers:write'))throw new MistCommandError('FORBIDDEN','维护供应商关系附件需要供应商编辑权限',403);if(i.kind==='product'&&(row as MarketProduct).status==='archived')fail('归档产品须先恢复再编辑','PRECONDITION');if(i.kind==='supplier'&&m.relations.some(r=>r.supplierId===row.id&&r.status==='archived'))fail('供应商关系档案已归档，附件已冻结','PRECONDITION');if(i.kind==='relation'&&(row as MarketRelation).status==='archived')fail('已归档关系档案的附件已冻结','PRECONDITION');if(i.kind==='lookbook'&&(row as MarketLookbook).status!=='Draft')fail('已准备或归档画册的附件已冻结','PRECONDITION');if((i.kind==='lead'||i.kind==='showLead')&&(row as MarketLead).status==='Converted')fail('已转化线索的附件已冻结','PRECONDITION');if(i.kind==='campaign'&&['Completed','Cancelled'].includes((row as MarketCampaign).status))fail('已完成或已取消活动的附件已冻结','PRECONDITION');if(i.kind==='quotation'){const q=row as MarketQuotation;if(q.status!=='Draft'||q.approval?.status==='pending')fail('审批中或已发送的报价附件已冻结');}const fileIds=attachmentIds(root,i.fileIds);if(i.kind==='quotation'){const q=row as MarketQuotation;archiveApproval(q);q.approval=null;}row.fileIds=fileIds;row.updatedAt=ctx.now;result={id:row.id};break;}
  case 'market.product.save':{const {id,input}=command.payload;requireRecord(input,'产品信息');const old=id?find(m.products,id,'产品'):undefined;if(old?.status==='archived')fail('归档产品须先恢复再编辑');if(!old&&m.products.length>=20000)fail('产品档案已达上限（最多 20000 条）','LIMIT_EXCEEDED');
   const sku=str(input.sku,'公司产品编码');if(m.products.some(x=>x.id!==id&&x.sku.toLowerCase()===sku.toLowerCase()))fail('公司产品编码已存在');
   const sourceDevId=str(input.sourceDevId||'','来源开发案',false),sourceVersionId=str(input.sourceVersionId||'','来源版本',false);validateSource(root,sourceDevId,sourceVersionId,true);
   if(old&&(old.sourceDevId!==sourceDevId||old.sourceVersionId!==sourceVersionId))fail('产品来源版本不可替换，请另建产品档案');
   if(sourceVersionId&&m.products.some(x=>x.id!==id&&x.sourceVersionId===sourceVersionId))fail('该准确版本已有产品档案');
   const retainedTrimSupplierId=(()=>{
    const ref=!old&&input.category==='trimming'?options?.confirmedTrimTask:undefined;
    if(!ref)return '';
    const dev=root.devs.find(d=>d.id===ref.devId);
    const task=dev?.trimTasks?.find(t=>t.id===ref.taskId);
    if(!dev||!task||!task.confirmed||task.catalogProductId||!task.supplierId)return '';
    return task.supplierId;
   })();
   const retainedSupplierId=old?.supplierId||retainedTrimSupplierId||undefined;
   const hasCan=typeof ctx.can==='function';
   const canEditProductCost=!hasCan||ctx.can!('procurement:write')||ctx.can!('reports:admin')||ctx.can!('pricing:read')||ctx.can!('sensitive:cost');
   let productCost:string;
   const nextCurrency=currency(input.currency),nextUnit=str(input.unit,'单位');
   if(!canEditProductCost){
    const rawCost=input.cost===undefined||input.cost===null?'':String(input.cost).trim();
    if(old){
     if(rawCost!=='')throw new MistCommandError('FORBIDDEN','没有产品成本修改权限',403);
     if(old.cost&&decimal(old.cost,'成本').minor>BigInt(0)&&(nextCurrency!==old.currency||nextUnit!==old.unit))throw new MistCommandError('FORBIDDEN','该产品已有核定成本，变更币种或计价单位需要成本修改权限',403);
     productCost=old.cost;
    }else{
     if(rawCost!==''&&!/^0+(?:\.0+)?$/.test(rawCost))throw new MistCommandError('FORBIDDEN','没有产品成本修改权限',403);
     productCost='0';
    }
   }else{productCost=decimal(input.cost,'成本').text;}
   const canReadSuppliers=!hasCan||ctx.can!('suppliers:read');
   const requestedSupplierId=typeof input.supplierId==='string'?input.supplierId.trim():'';
   const requestedSupplierCode=str(input.supplierCode,'供应商编码',false);
   if(!canReadSuppliers){
    if(requestedSupplierId&&requestedSupplierId!==retainedSupplierId)throw new MistCommandError('FORBIDDEN','关联产品供应商需要供应商查看权限',403);
    if(!old&&requestedSupplierCode)throw new MistCommandError('FORBIDDEN','关联产品供应商需要供应商查看权限',403);
    if(old&&requestedSupplierCode&&requestedSupplierCode!==old.supplierCode)throw new MistCommandError('FORBIDDEN','关联产品供应商需要供应商查看权限',403);
   }
   const nextSupplierId=!canReadSuppliers&&old?old.supplierId:supplierRef(root,m,input.supplierId||'',ctx.now,retainedSupplierId);
   const nextSupplierCode=!canReadSuppliers&&old?old.supplierCode:requestedSupplierCode;
   const row:MarketProduct={...base(root,ctx,input,old),sku,name:str(input.name,'名称'),category:one(input.category,['garment','fabric','trimming'],'类别'),status:old?.status||'active',season:str(input.season,'季节',false),supplierId:nextSupplierId,supplierCode:nextSupplierCode,composition:str(input.composition,'成分',false),specification:str(input.specification,'规格',false),color:str(input.color,'颜色',false),unit:nextUnit,cost:productCost,currency:nextCurrency,sourceDevId,sourceVersionId};
   if(old?.materialUses?.length&&row.category!=='garment')fail('已有归档用料的成衣档案不能改类','PRECONDITION');
   const specs=productSpecs(row.category,input.specs===undefined?(old?.category===row.category?old?.specs:undefined):input.specs);if(Object.keys(specs).length)row.specs=specs;
   if(input.customerCodes!==undefined){if(!Array.isArray(input.customerCodes)||input.customerCodes.length>50)fail('客户编码表格式无效');const seen=new Set<string>();const codes:Array<{customerId:string;code:string}>=[];for(const c of input.customerCodes as unknown[]){const r=c as {customerId?:unknown;code?:unknown};if(!r||typeof r.customerId!=='string'||!root.customers.some(x=>x.id===r.customerId))fail('客户编码引用的客户不存在');if(seen.has(r.customerId as string))fail('同一客户只能登记一个客户编码');seen.add(r.customerId as string);codes.push({customerId:r.customerId as string,code:str(r.code,'客户编码',true,80)});}if(codes.length)row.customerCodes=codes;}else if(old?.customerCodes)row.customerCodes=old.customerCodes.map(c=>({...c}));
   // 客户货号在该客户的全部产品（含归档档案）内唯一，保留历史对应关系。
   for(const c of row.customerCodes||[])if(m.products.some(p=>p.id!==id&&p.customerCodes?.some(other=>other.customerId===c.customerId&&other.code.toLowerCase()===c.code.toLowerCase())))fail('客户编码已存在');
   const refPrice=input.refPrice===undefined?(old?.refPrice||''):String(input.refPrice).trim();if(refPrice)row.refPrice=decimal(refPrice,'参考价').text;
   if(old?.materialUses&&row.category==='garment')row.materialUses=structuredClone(old.materialUses);
   if(old?.trimProfile&&row.category==='trimming')row.trimProfile=structuredClone(old.trimProfile);
   if(old?.sources)row.sources=structuredClone(old.sources);if(old?.priceHistory)row.priceHistory=structuredClone(old.priceHistory);
   put(m.products,row,old);result={id:row.id};break;}
  case 'market.product.trimProfile.save':{
   const product=find(m.products,command.payload.productId,'辅料档案');
   saveTrimProfile(root,ctx,product,command.payload);
   history(root,ctx,'product',product.id,'更新辅料资料');result={id:product.id};break;
  }
  case 'market.product.source.save':{
   if(typeof ctx.can==='function'&&!(ctx.can('suppliers:read')&&(ctx.can('procurement:write')||ctx.can('reports:admin')||ctx.can('pricing:read')||ctx.can('sensitive:cost'))))throw new MistCommandError('FORBIDDEN','没有产品供应报价维护权限',403);
   const i=command.payload,p=find(m.products,i.productId,'数字档案');if(p.status==='archived')fail('归档产品须先恢复再编辑');
   const rawSupplierId=str(i.supplierId,'供应商');
   const priceDec=decimal(i.price,'报价'),price=priceDec.text;if(!(Number(price)>0))fail('报价须大于零');const cur=currency(i.currency);
   const list=p.sources||[],existingSource=list.find(x=>x.supplierId===rawSupplierId);
   const supplierId=supplierRef(root,m,rawSupplierId,ctx.now,existingSource?.supplierId);
   const moq=i.moq===undefined||i.moq===''?'':decimal(i.moq,'MOQ').text;const leadRaw:unknown=i.leadDays;const lead=leadRaw===undefined?0:typeof leadRaw==='number'?leadRaw:typeof leadRaw==='string'&&/^\d+$/.test(leadRaw.trim())?Number(leadRaw.trim()):NaN;if(!Number.isInteger(lead)||lead<0||lead>365)fail('交期天数无效');
   const old=list.find(x=>x.supplierId===supplierId);
   if(!old&&list.length>=100)fail('单个产品供应来源已达上限（最多 100 条）','LIMIT_EXCEEDED');
   if((old?.quoteTerms||i.quoteTerms!==undefined)&&!ctx.can?.('suppliers:read'))throw new MistCommandError('FORBIDDEN','没有供应商资料读取权限',403);
   const row:ProductSource={supplierId,supplierCode:str(i.supplierCode||'','供应商编码',false,80),price,currency:cur,moq,leadDays:lead,note:str(i.note||'','备注',false,500),updatedAt:ctx.now,updatedBy:ctx.actorName};
   if(i.quoteTerms!=null){
    if(p.category!=='trimming')fail('只有辅料供应报价可以登记此报价依据');
    row.quoteTerms=trimQuoteTerms(root,i.quoteTerms,!!moq);
   }else if(i.quoteTerms===undefined&&old?.quoteTerms&&old.price===price&&old.currency===cur&&old.moq===moq){
    row.quoteTerms=structuredClone(old.quoteTerms);
   }
   const termsChanged=stableJson(old?.quoteTerms??null)!==stableJson(row.quoteTerms??null);
   if(!old||old.price!==price||old.currency!==cur||termsChanged){
    if((p.priceHistory?.length||0)>=500)fail('单个产品报价变动历史已达上限（最多 500 条），请联系管理员归档后再建','LIMIT_EXCEEDED');
    p.priceHistory=[...(p.priceHistory||[]),{supplierId,from:old?sourcePriceLabel(old):'',to:sourcePriceLabel(row),currency:cur,at:ctx.now,actor:ctx.actorName,note:row.note,
     ...(old?.quoteTerms?{previousTerms:structuredClone(old.quoteTerms)}:{}),...(row.quoteTerms?{newTerms:structuredClone(row.quoteTerms)}:{})}];
   }
   p.sources=old?list.map(x=>x===old?row:x):[...list,row];p.updatedAt=ctx.now;
   const sup=find(m.suppliers,supplierId,'供应商');history(root,ctx,'product',p.id,`${old?'更新':'登记'}供应来源 ${sup.name}：${price} ${cur}/${row.quoteTerms?.unit||p.unit}${moq?` · MOQ ${moq}`:''}${lead?` · ${lead} 天`:''}`);result={id:p.id};break;}
  case 'market.product.source.remove':{
   if(typeof ctx.can==='function'&&!(ctx.can('suppliers:read')&&(ctx.can('procurement:write')||ctx.can('reports:admin')||ctx.can('pricing:read')||ctx.can('sensitive:cost'))))throw new MistCommandError('FORBIDDEN','没有产品供应报价维护权限',403);
   const i=command.payload,p=find(m.products,i.productId,'数字档案');if(p.status==='archived')fail('归档产品须先恢复再编辑');const old=(p.sources||[]).find(x=>x.supplierId===i.supplierId)||fail('该供应来源不存在');const reason=str(i.reason,'移除原因');
   if(old.quoteTerms){if(!ctx.can?.('suppliers:read'))throw new MistCommandError('FORBIDDEN','没有供应商资料读取权限',403);p.priceHistory=[...(p.priceHistory||[]),{supplierId:i.supplierId,from:sourcePriceLabel(old),to:'',currency:old.currency,at:ctx.now,actor:ctx.actorName,note:reason,previousTerms:structuredClone(old.quoteTerms)}];}
   p.sources=(p.sources||[]).filter(x=>x!==old);p.updatedAt=ctx.now;history(root,ctx,'product',p.id,`移除供应来源 ${find(m.suppliers,old!.supplierId,'供应商').name}：${reason}`);result={id:p.id};break;}
  case 'market.product.fromVersion':{const {devId,versionId}=command.payload;validateSource(root,devId,versionId,true);const previous=m.products.find(x=>x.sourceVersionId===versionId);if(previous)return {id:previous.id,devId,versionId};const d=find(root.devs,devId,'开发案'),v=find(root.versions,versionId,'版本');
   const isFabric=developmentDomain(d.values)==='fabric',fr=v.fabricRequirements||d.values.fabricRequirements,known=(x:string|undefined)=>x&&x!=='待工厂分析'?x:'';
   const specs:Record<string,string>=isFabric?{weight:fr&&(!fr.weightUnit||fr.weightUnit==='g/m²')&&/^\d{1,4}(\.\d{1,2})?$/.test(fr.weightValue)&&Number(fr.weightValue)>0?fr.weightValue:'',width:fr&&(!fr.widthUnit||fr.widthUnit==='cm')&&/^\d{1,4}(\.\d{1,2})?$/.test(fr.widthValue)&&Number(fr.widthValue)>0?fr.widthValue:'',weave:known(fr?.weave),yarn:known(fr?.yarn),finish:known(fr?.finish)}:{style:d.values.style||'',garmentCategory:d.values.category||'',sizeRange:v.size||'',mainFabric:v.fabric||''};
   const composition=isFabric&&known(fr?.composition)?fr!.composition.split('\n').map(x=>x.trim()).filter(Boolean).join(' / '):v.fabric;
   const saved=execute(root,{type:'market.product.save',payload:{input:{sku:command.payload.sku,name:command.payload.name===undefined?d.name:str(command.payload.name,'产品名称',true,80),category:isFabric?'fabric':'garment',season:d.values.season,supplierId:command.payload.supplierId||'',supplierCode:command.payload.supplierCode||'',composition,specification:v.size,color:d.values.color,specs,refPrice:'',unit:d.values.targetUnit||(isFabric?'米':'件'),cost:'0',currency:d.values.targetCurrency||'USD',sourceDevId:devId,sourceVersionId:versionId,fileIds:v.fileIds,note:`来源 ${d.code} / ${v.label}；成本待核实`}}},ctx);const materialUses=isFabric?[]:garmentMaterialUses(root,v);
   if(materialUses.length){const archive=find(m.products,String(saved.id),'产品档案');archive.materialUses=structuredClone(materialUses);}
   result={...saved,devId,versionId};break;}
  case 'market.product.status':{const row=find(m.products,command.payload.id,'产品'),next=one(command.payload.status,['active','archived'],'产品状态');if(next===row.status)fail(next==='archived'?'该产品档案已归档':'该产品档案已在使用中','CONFLICT');row.status=next;row.updatedAt=ctx.now;history(root,ctx,'product',row.id,(row.status==='archived'?'归档产品档案 ':'恢复产品档案 ')+row.sku);result={id:row.id};break;}
  case 'market.supplier.save':{const {id,input:supplied}=command.payload;requireRecord(supplied,'供应商信息');const old=id?find(m.suppliers,id,'供应商'):undefined,input={...old,...supplied};if(old&&m.relations.some(x=>x.supplierId===old.id&&x.status==='archived'))fail('供应商关系档案已归档，请先恢复后再编辑','PRECONDITION');if(!old&&m.suppliers.length>=10000)fail('供应商档案已达上限（最多 10000 条）','LIMIT_EXCEEDED');
   // Allocate inside the workspace command transaction; replay returns the existing receipt.
   let code=str(input.code??'','供应商编码',false)||old?.code||'';
   if(!code){code=nextSerialCode('SUP-',m.suppliers.map(x=>x.code.toUpperCase()),4);}
   if(m.suppliers.some(x=>x.id!==id&&x.code.toLowerCase()===code.toLowerCase()))fail('供应商编码已存在');
   const type=str(input.type,'供应商类型'),service=isServiceSupplier({type});
   const defaultCurrency=str(input.defaultCurrency??'','默认结算币种',false).toUpperCase();
   if(defaultCurrency&&!/^[A-Z]{3}$/.test(defaultCurrency))fail('默认结算币种无效');
   const row:MarketSupplier={...base(root,ctx,input,old),code,name:str(input.name,'供应商名称'),type,country:str(input.country??'','国家地区',false),...(defaultCurrency?{defaultCurrency}:{}),address:str(input.address??'',service?'经营地址':'生产地址',false),capabilities:str(input.capabilities??'',service?'服务内容':'生产能力',false),capacity:service?0:count(input.capacity??0,'月产能'),capacityUnit:service?'':str(input.capacityUnit??'','产能单位',false),leadDays:service?0:count(input.leadDays??0,'交付周期'),status:old?.status||'active',blockReason:old?.blockReason||'',statusFrom:old?.statusFrom,statusHistory:old?.statusHistory?structuredClone(old.statusHistory):undefined,certificates:old?.certificates?structuredClone(old.certificates):undefined,ratings:old?.ratings?structuredClone(old.ratings):undefined,bankAccounts:old?.bankAccounts?structuredClone(old.bankAccounts):undefined,...(old?.handlers?{handlers:structuredClone(old.handlers)}:{}),contacts:old?.contacts?structuredClone(old.contacts):[]};
   const handlerTexts=supplierHandlers(row,old,input.handlerIds,ctx);
   const relation=m.relations.find(x=>x.supplierId===row.id);
   if(!relation&&m.relations.length>=20000)fail('关系档案已达上限（最多 20000 条）','LIMIT_EXCEEDED');
   put(m.suppliers,row,old);
   if(old&&old.name!==row.name)renameDevelopmentFactory(root,row);
   if(handlerTexts.length)history(root,ctx,'supplier',row.id,handlerTexts.join('；'));
   if(relation){if(!relation.customerId){relation.name=row.name;relation.country=row.country;relation.address=row.address;}relation.updatedAt=ctx.now;}else{m.relations.push({...base(root,ctx,{}),name:row.name,category:'Supplier',customerId:'',supplierId:row.id,country:row.country,address:row.address,aliases:[],status:'active',contacts:[]});}result={id:row.id};break;}
  case 'market.supplier.status':{const row=find(m.suppliers,command.payload.id,'供应商'),today=marketBusinessDate(ctx.now);const status=one(command.payload.status,['active','paused','blocked'],'供应商状态');const reason=str(command.payload.reason,status==='active'?'恢复原因':status==='paused'?'暂停原因':'停用原因',true);
   const effectiveDate=status==='active'?today:command.payload.effectiveDate?day(command.payload.effectiveDate,'生效日'):today;if(effectiveDate<today)fail('生效日不能早于今天');if(status===row.status&&(row.statusFrom||today)===effectiveDate&&status==='active')fail('供应商已在使用中');
   if(status!=='blocked'&&(row.statusHistory?.length||0)>=500)fail('单个供应商合作状态历史已达上限（最多 500 条），请联系管理员处理','LIMIT_EXCEEDED');
   row.status=status;row.blockReason=status==='active'?'':reason;row.statusFrom=status==='active'?undefined:effectiveDate;row.statusHistory=[...(row.statusHistory||[]),{status,reason,effectiveDate,at:ctx.now,actor:ctx.actorName}];row.updatedAt=ctx.now;
   history(root,ctx,'supplier',row.id,(status==='active'?'恢复合作':status==='paused'?'暂停合作':'停用')+'（'+effectiveDate+' 生效）'+(reason?'：'+reason:''));result={id:row.id};break;}
  case 'market.supplier.bank.save':{const i=command.payload,row=find(m.suppliers,i.supplierId,'供应商'),list=row.bankAccounts||[];if(row.status==='blocked')fail('已停用供应商不能新增或变更收款账户','PRECONDITION');if(m.relations.some(r=>r.supplierId===row.id&&r.status==='archived'))fail('供应商关系档案已归档，不能新增或变更收款账户','PRECONDITION');if(list.length>=100)fail('单个供应商收款账户记录已达上限（最多 100 条）','LIMIT_EXCEEDED');
   const currency=str(i.currency,'币种').toUpperCase();if(!/^[A-Z]{3}$/.test(currency))fail('币种无效');
   const accountName=str(i.accountName,'账户名称'),bankName=str(i.bankName,'开户行'),accountNo=str(i.accountNo,'账号').replace(/\s+/g,'');
   if(!/^[A-Za-z0-9-]{6,40}$/.test(accountNo))fail('账号格式无效');
   const swift=str(i.swift??'','SWIFT',false).toUpperCase();if(swift&&!/^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(swift))fail('SWIFT 代码格式无效');
   const verification=str(i.verification,'核实记录');if(verification.length<6)fail('请写明核实方式：向谁、通过已知电话或回签函核实');
   const current=list.find(a=>a.state==='active'&&a.currency===currency);
   if(current&&current.accountNo===accountNo&&current.bankName===bankName&&current.accountName===accountName&&(current.swift||'')===swift)fail('与现有收款账户相同');
   const account:SupplierBankAccount={id:ctx.id(),currency,accountName,bankName,accountNo,...(swift?{swift}:{}),verification,addedAt:ctx.now,addedBy:ctx.actorName,state:'active'};
   row.bankAccounts=[...list.map(a=>a===current?{...a,state:'replaced' as const,replacedAt:ctx.now}:a),account];row.updatedAt=ctx.now;
   history(root,ctx,'supplier',row.id,`${current?'变更':'登记'}收款账户（${currency}）：${accountName} · ${bankName} · 尾号 ${accountNo.slice(-4)}；核实：${verification}`);result={id:account.id};break;}
  case 'market.supplier.bank.disable':{const i=command.payload,row=find(m.suppliers,i.supplierId,'供应商'),list=row.bankAccounts||[];
   const account=list.find(a=>a.id===i.accountId);if(!account)fail('收款账户不存在');if(account!.state!=='active')fail('该收款账户已不在使用中');
   const reason=str(i.reason,'停用原因');if(reason.length<4)fail('请写明停用原因');
   row.bankAccounts=list.map(a=>a===account?{...a,state:'disabled' as const,disabledAt:ctx.now,disabledBy:ctx.actorName,disableReason:reason}:a);row.updatedAt=ctx.now;
   history(root,ctx,'supplier',row.id,`停用收款账户（${account!.currency}）：${account!.accountName} · ${account!.bankName} · 尾号 ${account!.accountNo.slice(-4)}；原因：${reason}`);result={id:account!.id};break;}
  case 'market.supplier.certificate.save':{const i=command.payload,row=find(m.suppliers,i.supplierId,'供应商'),list=row.certificates||[],old=i.id?find(list,i.id,'认证'):undefined;if(m.relations.some(r=>r.supplierId===row.id&&r.status==='archived'))fail('供应商关系档案已归档，不能维护认证资料','PRECONDITION');if(!old&&list.length>=200)fail('单个供应商认证记录已达上限（最多 200 条）','LIMIT_EXCEEDED');
   const cert:SupplierCertificate={id:old?.id||ctx.id(),name:str(i.name,'认证名称'),number:str(i.number,'证书编号',false),issuer:str(i.issuer,'发证机构',false),validUntil:day(i.validUntil,'有效期至'),fileIds:attachmentIds(root,i.fileIds),updatedAt:ctx.now};
   if(list.some(c=>c.id!==cert.id&&c.name.toLowerCase()===cert.name.toLowerCase()&&c.number===cert.number))fail('该认证已登记');row.certificates=old?list.map(c=>c===old?cert:c):[...list,cert];row.updatedAt=ctx.now;history(root,ctx,'supplier',row.id,(old?'更新认证 ':'登记认证 ')+cert.name+'（有效期至 '+cert.validUntil+'）',cert.fileIds);result={id:row.id,certificateId:cert.id};break;}
  case 'market.supplier.certificate.delete':{const i=command.payload,row=find(m.suppliers,i.supplierId,'供应商'),cert=find(row.certificates||[],i.id,'认证');row.certificates=(row.certificates||[]).filter(c=>c!==cert);row.updatedAt=ctx.now;const certMeta=[cert.number?`编号 ${cert.number}`:'',cert.issuer?`发证机构 ${cert.issuer}`:'',`有效期至 ${cert.validUntil}`].filter(Boolean).join('，');history(root,ctx,'supplier',row.id,`删除认证 ${cert.name}（${certMeta}）`,[...(cert.fileIds||[])]);result={id:row.id};break;}
  case 'market.supplier.rate':{const i=command.payload,row=find(m.suppliers,i.supplierId,'供应商');if(row.status==='blocked')fail('已停用供应商不能新增评级','PRECONDITION');if(m.relations.some(r=>r.supplierId===row.id&&r.status==='archived'))fail('供应商关系档案已归档，不能新增评级','PRECONDITION');{const supHeld=relationHoldReason(root,{supplierId:row.id});if(supHeld)fail(supHeld,'PRECONDITION');}if((row.ratings?.length||0)>=500)fail('单个供应商评级记录已达上限（最多 500 条）','LIMIT_EXCEEDED');const rating:SupplierRating={id:ctx.id(),grade:one(i.grade,[...SUPPLIER_GRADES],'评级'),period:str(i.period,'评级周期'),note:str(i.note,'评级依据'),at:ctx.now,actor:ctx.actorName};row.ratings=[...(row.ratings||[]),rating];row.updatedAt=ctx.now;history(root,ctx,'supplier',row.id,'评级 '+rating.grade+'（'+rating.period+'）：'+rating.note);result={id:row.id};break;}
  case 'market.relation.save':{const {id,input}=command.payload;requireRecord(input,'关系档案信息');const old=id?find(m.relations,id,'关系档案'):undefined;if(old?.status==='archived')fail('已归档关系档案请先恢复后再编辑','PRECONDITION');if(!old&&m.relations.length>=20000)fail('关系档案已达上限（最多 20000 条）','LIMIT_EXCEEDED');const category=one(input.category,['Customer','Supplier','Agent','Partner','Government','Internal','Other'],'关系类别');if((category==='Supplier'||old?.category==='Supplier'||Boolean(old?.supplierId)||Boolean(input.supplierId))&&typeof ctx.can==='function'&&!ctx.can('suppliers:write'))throw new MistCommandError('FORBIDDEN','维护供应商关系档案需要供应商编辑权限',403);const customerId=category==='Customer'?find(root.customers,input.customerId,'现有客户').id:'',supplierId=category==='Supplier'?supplierRef(root,m,input.supplierId,false):category==='Customer'&&old?.customerId&&old.supplierId?old.supplierId:'';if(category==='Supplier'&&!supplierId)fail('供应商关系须引用现有供应商');if(m.relations.some(r=>r.id!==id&&((customerId&&r.customerId===customerId)||(supplierId&&r.supplierId===supplierId))))fail('该组织已有关联关系档案');
   if(old&&(old.customerId||old.supplierId)&&(old.customerId!==customerId||old.supplierId!==supplierId||old.category!==category))fail('已关联组织身份不可改绑，请创建独立关系档案');
   const customer=customerId?find(root.customers,customerId,'客户'):undefined,supplier=supplierId&&!customerId?find(m.suppliers,supplierId,'供应商'):undefined;const row:MarketRelation={...base(root,ctx,input,old),hold:old?.hold?structuredClone(old.hold):old?.hold,holdHistory:old?.holdHistory?structuredClone(old.holdHistory):undefined,holdHistoryKeys:old?.holdHistoryKeys?structuredClone(old.holdHistoryKeys):undefined,supplierRelationSource:old?.supplierRelationSource?structuredClone(old.supplierRelationSource):undefined,screenings:old?.screenings?structuredClone(old.screenings):undefined,mergedRelationIds:old?.mergedRelationIds?structuredClone(old.mergedRelationIds):undefined,category,customerId,supplierId,name:customer?customer.name:supplier?supplier.name:str(input.name,'组织名称'),country:customer?customer.country||'':supplier?supplier.country||'':str(input.country,'国家地区',false),address:customer?customer.city||'':supplier?supplier.address||'':str(input.address,'地址',false),aliases:arr(input.aliases||[],'组织别名'),status:old?.status||'active',contacts:old?.contacts?structuredClone(old.contacts):supplier?.contacts?structuredClone(supplier.contacts):[]};put(m.relations,row,old);result={id:row.id};break;}
  case 'market.relation.status':{const r=find(m.relations,command.payload.id,'关系档案'),next=one(command.payload.status,['active','archived'],'关系状态') as MarketRelation['status'];
    if((r.supplierId||r.category==='Supplier')&&typeof ctx.can==='function'&&!ctx.can('suppliers:write'))throw new MistCommandError('FORBIDDEN','维护供应商关系状态需要供应商编辑权限',403);
    if(next===r.status)fail(next==='archived'?'该关系档案已归档':'该关系档案已在使用中','CONFLICT');
    // 还有在手业务（订单、报价、商机、未收/待确认发票、待处理索样、未到齐采购、未结/暂挂应付票据）时不能归档，与关系智库页面同一口径；智能体或接口同样受限。
    if(next==='archived'){const b=relationBusiness(root,r);if(b.total){const items=[`订单 ${b.orders.length}`,`报价 ${b.quotations.length}`,`商机 ${b.opportunities.length}`,...(b.invoices.length?[`未收/待确认发票 ${b.invoices.length}`]:[]),...(b.sampleRequests.length?[`待处理索样 ${b.sampleRequests.length}`]:[]),...(b.devs.length?[`进行中开发案 ${b.devs.length}`]:[]),...(b.letterOfCredits.length?[`有效信用证 ${b.letterOfCredits.length}`]:[]),...(b.claims.length?[`未结索赔 ${b.claims.length}`]:[]),...(b.credits.length?[`未用完贷项 ${b.credits.length}`]:[]),...(b.shippingPlans.length?[`计划中出运计划 ${b.shippingPlans.length}`]:[]),...(b.orderFundings.length?[`未释放预收归属 ${b.orderFundings.length}`]:[]),`采购 ${b.purchases.length}`,...(b.payableBills.length?[`未结/暂挂应付票据 ${b.payableBills.length}`]:[]),...(b.payableSettlements.length?[`未结/未开票结算 ${b.payableSettlements.length}`]:[]),...(b.payableRequests.length?[`待处理付款申请 ${b.payableRequests.length}`]:[]),...(b.supplierPrepayments.length?[`未抵扣预付/未分配付款 ${b.supplierPrepayments.length}`]:[]),...(b.rfqs.length?[`进行中询价 ${b.rfqs.length}`]:[]),...(b.supplierRecoveries.length?[`未结工厂追偿 ${b.supplierRecoveries.length}`]:[])];fail(`还有在手业务 ${b.total} 项（${items.join('、')}），完成或交接后再归档`,'PRECONDITION');}}
    r.status=next;r.updatedAt=ctx.now;history(root,ctx,'relation',r.id,(next==='archived'?'归档关系档案 ':'恢复关系档案 ')+r.name);result={id:r.id};break;}
  case 'market.relation.hold':{const r=find(m.relations,command.payload.id,'关系档案');if((r.supplierId||r.category==='Supplier')&&typeof ctx.can==='function'&&!ctx.can('suppliers:write'))throw new MistCommandError('FORBIDDEN','维护供应商关系冻结状态需要供应商编辑权限',403);if(typeof command.payload.frozen!=='boolean')fail('冻结状态无效');const frozen=command.payload.frozen,reason=str(command.payload.reason,frozen?'冻结原因':'解冻说明');if(frozen===!!r.hold)fail(frozen?'该往来已冻结':'该往来未冻结');
   if(frozen&&(r.holdHistory?.length||0)>=500)fail('单个关系档案冻结记录已达上限（最多 500 条），请联系管理员处理','LIMIT_EXCEEDED');
   r.hold=frozen?{reason,at:ctx.now,actor:ctx.actorName}:null;setRelationHistory(r,[...relationHistoryRows(r),{key:`hold:${ctx.id()}`,change:{action:frozen?'freeze':'release',reason,at:ctx.now,actor:ctx.actorName}}]);r.updatedAt=ctx.now;history(root,ctx,'relation',r.id,(frozen?'冻结往来：':'解冻往来：')+reason);result={id:r.id};break;}
  case 'market.relation.linkSupplier':{if(typeof ctx.can==='function'&&!ctx.can('suppliers:write'))throw new MistCommandError('FORBIDDEN','关联供应商身份需要供应商编辑权限',403);const r=find(m.relations,command.payload.id,'关系档案');if(!r.customerId)fail('只有客户关系档案可以关联供应商身份');if(r.status==='archived')fail('客户关系档案已归档，请先恢复后再关联供应商','PRECONDITION');if(r.supplierId)fail('该组织已关联供应商身份');if(r.hold)fail('客户关系档案已冻结，请先解冻','PRECONDITION');const supplier=find(m.suppliers,command.payload.supplierId,'供应商');
   const unavailable=supplierUnavailableReason(supplier,marketBusinessDate(ctx.now));if(unavailable)fail(unavailable,'PRECONDITION');
   const other=m.relations.find(x=>x.supplierId===supplier.id);if(other?.customerId)fail('该供应商已关联到其它客户');if(other&&other.hold)fail('该供应商的关系档案已冻结，请先解冻');
   const source=other?structuredClone({id:other.id,createdAt:other.createdAt,fileIds:other.fileIds,note:other.note,aliases:other.aliases,status:other.status,screenings:other.screenings,holdHistory:other.holdHistory,holdHistoryKeys:relationHistoryRows(other).map(row=>row.key),mergedRelationIds:other.mergedRelationIds}):{id:'',createdAt:ctx.now,fileIds:[],note:'',aliases:[],status:'active' as const};
   const origin:SupplierRelationSource={supplierId:supplier.id,supplierName:supplier.name,relation:source,customerAliases:[...r.aliases],customerFileIds:[...r.fileIds],customerScreeningIds:(r.screenings||[]).map(row=>row.id),combinedHoldHistoryKeys:[]};
   setRelationHistory(r,[...relationHistoryRows(r),...(other?relationHistoryRows(other):[])].sort((a,b)=>Date.parse(a.change.at)-Date.parse(b.change.at)));origin.combinedHoldHistoryKeys=[...(r.holdHistoryKeys||[])];r.supplierRelationSource=origin;
   r.supplierId=supplier.id;r.aliases=[...new Set([...r.aliases,...(other?.aliases||[]),...(supplier.name!==r.name?[supplier.name]:[])])];r.fileIds=[...new Set([...r.fileIds,...(other?.fileIds||[])])];r.updatedAt=ctx.now;
   if(other?.screenings?.length){const ids=new Set((r.screenings||[]).map(row=>row.id));r.screenings=[...(r.screenings||[]),...structuredClone(other.screenings.filter(row=>!ids.has(row.id)))];}
   if(other){r.mergedRelationIds=[...new Set([...(r.mergedRelationIds||[]),other.id,...(other.mergedRelationIds||[])])].filter(id=>id!==r.id);m.relations.splice(m.relations.indexOf(other),1);}history(root,ctx,'relation',r.id,'关联供应商身份 '+supplier.code+' '+supplier.name);result={id:r.id};break;}
  // mar32：从供应商一侧关联客户身份——并入该客户的关系档案（同一合并规则）；撤销关联把供应商拆回独立关系档案。
  case 'market.relation.linkCustomer':{if(typeof ctx.can==='function'&&!ctx.can('suppliers:write'))throw new MistCommandError('FORBIDDEN','关联供应商与客户身份需要供应商编辑权限',403);const r=find(m.relations,command.payload.id,'关系档案');if(r.customerId)fail('该组织已关联客户身份');if(!r.supplierId)fail('只有供应商关系档案可以关联客户身份');
   if(r.status==='archived')fail('该供应商的关系档案已归档，请先恢复后再关联','PRECONDITION');
   if(r.hold)fail('该供应商的关系档案已冻结，请先解冻','PRECONDITION');
   const prevRelations=structuredClone(m.relations);
   const prevEvents=structuredClone(root.events);
   try {
    const target=customerRelation(root,m,command.payload.customerId,ctx);if(target.supplierId)fail('该客户已关联其它供应商');
    result=execute(root,{type:'market.relation.linkSupplier',payload:{id:target.id,supplierId:r.supplierId}},ctx);
   } catch (err) {
    m.relations=prevRelations;
    root.events=prevEvents;
    throw err;
   }
   break;}
  case 'market.relation.unlinkSupplier':{if(typeof ctx.can==='function'&&!ctx.can('suppliers:write'))throw new MistCommandError('FORBIDDEN','撤销关联供应商身份需要供应商编辑权限',403);const r=find(m.relations,command.payload.id,'关系档案');if(!r.customerId||!r.supplierId)fail('该组织没有同时关联客户与供应商身份');if(r.status==='archived')fail('关系档案已归档，请先恢复后再撤销关联','PRECONDITION');if(r.hold)fail('关系档案已冻结，请先解冻');
   const reason=str(command.payload.reason,'撤销原因');const supplier=find(m.suppliers,r.supplierId,'供应商'),origin=r.supplierRelationSource;
   if((origin&&origin.supplierId!==supplier.id)||(!origin&&r.mergedRelationIds?.length))fail('关联前资料不完整，请先核对原供应商资料','PRECONDITION');
   const source=origin?.relation,supplierFiles=(source?.fileIds||[]).filter(id=>r.fileIds.includes(id)),supplierAliases=(source?.aliases||[]).filter(alias=>r.aliases.includes(alias)),supplierScreenings=(r.screenings||[]).filter(row=>source?.screenings?.some(s=>s.id===row.id));
   const split:MarketRelation={...base(root,ctx,{fileIds:supplierFiles,note:source?.note||''}),createdAt:source?.createdAt||ctx.now,name:supplier.name,category:'Supplier',customerId:'',supplierId:supplier.id,country:supplier.country,address:supplier.address,aliases:supplierAliases,status:source?.status||'active',contacts:supplier.contacts.map(c=>({...c})),...(supplierScreenings.length?{screenings:structuredClone(supplierScreenings)}:{})};
   if(source){const priorKeys=new Set(origin!.combinedHoldHistoryKeys);setRelationHistory(split,[...relationHistoryRows(source),...relationHistoryRows(r).filter(row=>!priorKeys.has(row.key))]);split.mergedRelationIds=[...new Set([source.id,...(source.mergedRelationIds||[])])].filter(id=>id&&id!==split.id);}
   r.supplierId='';r.aliases=r.aliases.filter(a=>origin?origin.customerAliases.includes(a)||!source!.aliases.includes(a)&&a!==origin.supplierName:a!==supplier.name);r.fileIds=r.fileIds.filter(id=>!supplierFiles.includes(id)||origin!.customerFileIds.includes(id));
   if(source?.screenings?.length){const ids=new Set(source.screenings.map(row=>row.id));r.screenings=(r.screenings||[]).filter(row=>!ids.has(row.id)||origin!.customerScreeningIds.includes(row.id));}
   const addedDuringMergeCount=origin?(()=>{const priorCustomerIds=new Set(origin.customerScreeningIds),priorSupplierIds=new Set((source?.screenings||[]).map(s=>s.id));return (r.screenings||[]).filter(row=>!priorCustomerIds.has(row.id)&&!priorSupplierIds.has(row.id)).length;})():0;
   delete r.supplierRelationSource;r.updatedAt=ctx.now;m.relations.push(split);
   const screeningReminder=addedDuringMergeCount>0?`；合并期间新增合规筛查 ${addedDuringMergeCount} 条（当前保留在客户档案，请核对是否需同步补登至供应商档案）`:'';
   history(root,ctx,'relation',r.id,`撤销关联供应商身份 ${supplier.code} ${supplier.name}：${reason}${screeningReminder}`);history(root,ctx,'relation',split.id,`由 ${r.name} 拆出为独立供应商关系档案：${reason}${screeningReminder}`);result={id:split.id};break;}
  case 'market.contact.save':{
   const i=command.payload;if(!['customer','supplier','relation'].includes(i.kind))fail('联系人所属类型无效');
   const customerPeek=i.kind==='customer'?peekCustomerRelation(root,m,i.parentId):undefined;
   const rawParent=i.kind==='customer'?customerPeek!.relation:i.kind==='supplier'?find(m.suppliers,i.parentId,'供应商'):find(m.relations,i.parentId,'关系档案');
   if(i.kind==='relation'&&((rawParent as MarketRelation).supplierId||(rawParent as MarketRelation).category==='Supplier')&&!(rawParent as MarketRelation).customerId&&typeof ctx.can==='function'&&!ctx.can('suppliers:write'))throw new MistCommandError('FORBIDDEN','维护供应商联系人需要供应商编辑权限',403);
   if(i.kind!=='supplier'&&rawParent&&(rawParent as MarketRelation).status==='archived')fail('已归档关系档案不能维护联系人','PRECONDITION');
   if(i.kind==='supplier'&&m.relations.some(r=>r.supplierId===(rawParent as MarketSupplier).id&&r.status==='archived'))fail('已归档供应商关系档案不能维护联系人','PRECONDITION');
   const relCustomerId=i.kind==='customer'?i.parentId:(i.kind==='relation'?(rawParent as MarketRelation).customerId:'');
   const currentContacts=relCustomerId?peekCustomerRelation(root,m,relCustomerId).contacts:(rawParent as MarketSupplier|MarketRelation).contacts;
   const email=str(i.email,'邮箱',false);if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))fail('邮箱格式无效');
   const oldPeek=i.id?find(currentContacts,i.id,'联系人'):undefined;
   if(!oldPeek&&currentContacts.length>=200)fail('单个组织联系人数量已达上限（最多 200 条）','LIMIT_EXCEEDED');
   const row={id:oldPeek?.id||ctx.id(),name:str(i.name,'联系人姓名'),role:str(i.role,'岗位',false),email,phone:str(i.phone,'电话',false),primary:!!i.primary};
   if(relCustomerId&&!root.contacts.some(c=>c.id===row.id)&&root.contacts.length>=20000)fail('客户联系人数量已达上限（最多 20000 条），请联系管理员归档后再建','LIMIT_EXCEEDED');
   const parent=i.kind==='customer'?customerRelation(root,m,i.parentId,ctx):(i.kind==='relation'&&relCustomerId?customerRelation(root,m,relCustomerId,ctx):(rawParent as MarketSupplier|MarketRelation));
   const old=oldPeek?parent.contacts.find(c=>c.id===oldPeek.id):undefined;
   if(row.primary)parent.contacts.forEach(c=>c.primary=false);if(old)parent.contacts[parent.contacts.indexOf(old)]=row;else parent.contacts.push(row);parent.updatedAt=ctx.now;
   if(i.kind==='supplier'){const related=m.relations.find(r=>r.supplierId===parent.id&&!r.customerId);if(related)related.contacts=parent.contacts.map(c=>({...c}));}else{const relation=parent as MarketRelation;if(relation.supplierId&&!relation.customerId)find(m.suppliers,relation.supplierId,'供应商').contacts=parent.contacts.map(c=>({...c}));if(relation.customerId){const existing=root.contacts.find(c=>c.id===row.id);const saved={id:row.id,customerId:relation.customerId,name:row.name,role:row.role,email:row.email,phone:row.phone,tone:'neutral' as const};if(existing)Object.assign(existing,saved);else root.contacts.push(saved);}}const linked=parent as MarketRelation;history(root,ctx,linked.customerId?'customer':'relation',linked.customerId||linked.supplierId||parent.id,'保存联系人 '+row.name);result={id:parent.id,contactId:row.id};break;}
  case 'market.relation.screening':{
   const p=command.payload,r=find(m.relations,p.id,'关系档案');if((r.supplierId||r.category==='Supplier')&&typeof ctx.can==='function'&&!ctx.can('suppliers:write'))throw new MistCommandError('FORBIDDEN','登记供应商合规筛查需要供应商编辑权限',403);if(r.status==='archived')fail('已停用的关系档案不能登记合规筛查','PRECONDITION');if((r.screenings?.length||0)>=500)fail('单个关系档案合规筛查记录已达上限（最多 500 条）','LIMIT_EXCEEDED');const kind=one(p.kind,['sanctions','export_control','annual','other'],'筛查类型') as RelationScreening['kind'],outcome=one(p.result,['clear','hit','review'],'筛查结论') as RelationScreening['result'];
   const screenedOn=day(p.screenedOn,'筛查日期'),nextReview=day(p.nextReview,'下次复查日');if(nextReview<=screenedOn)fail('下次复查日须晚于筛查日期');if(screenedOn>marketBusinessDate(ctx.now))fail('筛查日期不能在未来');
   const row:RelationScreening={id:ctx.id(),kind,result:outcome,basis:str(p.basis,'筛查依据（名单来源、查询结果）'),screenedOn,nextReview,fileIds:attachmentIds(root,p.fileIds||[]),at:ctx.now,actor:ctx.actorName};
   r.screenings=[...(r.screenings||[]),row];r.updatedAt=ctx.now;history(root,ctx,'relation',r.id,`登记合规筛查：${({sanctions:'制裁名单',export_control:'出口管制',annual:'年度合规检查',other:'其他'})[kind]} · ${({clear:'未命中',hit:'命中',review:'待人工复核'})[outcome]}`,row.fileIds);
   result={id:row.id};break;}
  case 'market.season.void':{
   // mar49：录错的季节、趋势、展会在没有被引用时作废（从列表移除并留历史）；已被订单、报价、活动、线索或趋势引用的不能作废。
   const {kind,id}=command.payload,reason=str(command.payload.reason,'作废原因');
   const list=kind==='season'?m.seasons:kind==='trend'?m.trends:kind==='show'?m.shows:fail('作废对象无效');
   const row=find(list as Array<{id:string;name:string}>,id,kind==='season'?'季节':kind==='trend'?'趋势':'展会');
   const seasonCode=kind==='season'?(row as MarketSeason).code.toUpperCase():'';
   const matchesSeason=(val:unknown)=>{if(typeof val!=='string')return false;const trimmed=val.trim();return trimmed===id||(!!seasonCode&&trimmed.toUpperCase()===seasonCode);};
   const refs=kind==='season'?[
    ...m.trends.filter(t=>t.seasonId===id).map(t=>'趋势 '+t.name),
    ...m.shows.filter(x=>x.seasonId===id).map(x=>'展会 '+x.name),
    ...m.campaigns.filter(c=>c.seasonId===id).map(c=>'活动 '+c.name),
    ...root.orders.filter(o=>matchesSeason(o.season)).map(o=>'订单 '+o.code),
    ...m.quotations.filter(q=>matchesSeason(q.season)).map(q=>'报价 '+q.code),
    ...m.products.filter(p=>matchesSeason(p.season)).map(p=>'产品 '+p.sku),
    ...root.devs.filter(d=>matchesSeason(d.values?.season)).map(d=>'开发案 '+(d.code||d.name)),
   ]
     :kind==='show'?[...m.leads.filter(l=>l.source==='show'&&l.parentId===id).map(l=>'线索 '+l.name),...m.campaigns.filter(c=>c.showId===id).map(c=>'活动 '+c.name)]:[];
   if(refs.length)fail(`已被引用：${refs.slice(0,3).join('、')}${refs.length>3?' 等':''}，不能作废`,'PRECONDITION');
   (list as Array<{id:string}>).splice((list as Array<{id:string}>).findIndex(x=>x.id===id),1);
   history(root,ctx,kind==='season'?'season':kind==='trend'?'trend':'show',id,`作废${kind==='season'?'季节':kind==='trend'?'趋势':'展会'} ${row.name}：${reason}`);result={id};break;}
  case 'market.season.save':{const {id,input}=command.payload;requireRecord(input,'季节信息');const old=id?find(m.seasons,id,'季节'):undefined;if(!old&&m.seasons.length>=2000)fail('季节档案已达上限（最多 2000 条）','LIMIT_EXCEEDED');const code=str(input.code,'季节编码').toUpperCase();if(!/^(SS|AW)\d{2}$/.test(code))fail('季节编码格式为 SS26 或 AW26');if(old&&old.code!==code)fail('季节编码创建后不可更改');if(m.seasons.some(x=>x.id!==id&&x.code===code))fail('季节编码已存在');if(!Array.isArray(input.milestones))fail('里程碑无效');if(input.milestones.length>50)fail('里程碑最多 50 条');const dates=span(input.startDate,input.endDate);const milestones=input.milestones.map(x=>{if(!x||typeof x!=='object'||Array.isArray(x))fail('里程碑无效');return {label:str(x.label,'里程碑名称'),date:day(x.date,'里程碑日期')};});if(milestones.some(x=>x.date<dates.startDate||x.date>dates.endDate))fail('里程碑须在季节日期范围内');const row:MarketSeason={...base(root,ctx,input,old),code,name:str(input.name,'季节名称'),...dates,milestones,status:one(input.status,['Planning','Active','Closed'],'季节状态'),review:old?.review?structuredClone(old.review):undefined};put(m.seasons,row,old);result={id:row.id};break;}
  case 'market.season.review':{if(!ctx.can?.('seasons:write')||!ctx.can?.('reports:admin')||!ctx.can?.('orders:read'))throw new MistCommandError('FORBIDDEN','生成季节复盘需要报表管理与订单查看权限',403);const row=find(m.seasons,command.payload.id,'季节'),orders=root.orders.filter(o=>(o.season||'').toUpperCase()===row.code&&o.governance?.status!=='void'&&o.governance?.status!=='cancelled');row.review={at:ctx.now,orderCount:orders.length,developmentCount:root.devs.filter(d=>(d.values?.season||'').toUpperCase()===row.code&&d.closure?.kind!=='cancelled').length,productCount:m.products.filter(d=>(d.season||'').toUpperCase()===row.code).length,amounts:[...new Set(orders.map(o=>o.currency))].map(c=>({currency:c,amount:reviewAmountSum(orders.filter(o=>o.currency===c).map(o=>o.amount))}))};row.updatedAt=ctx.now;result={id:row.id};break;}
  case 'market.trend.save':{const {id,input}=command.payload;requireRecord(input,'趋势信息');const old=id?find(m.trends,id,'趋势'):undefined;if(!old&&m.trends.length>=2000)fail('趋势档案已达上限（最多 2000 条）','LIMIT_EXCEEDED');find(m.seasons,input.seasonId,'季节');const productIds=productRefs(m,input.productIds);if(productIds.some(id=>find(m.products,id,'产品').category!=='fabric'))fail('趋势面料仅关联面料档案');const row:MarketTrend={...base(root,ctx,input,old),name:str(input.name,'趋势名称'),type:one(input.type,['fabric','color','craft','composition'],'趋势类型'),seasonId:input.seasonId,source:str(input.source,'来源依据'),productIds};put(m.trends,row,old);result={id:row.id};break;}
  case 'market.show.save':{const {id,input}=command.payload;requireRecord(input,'展会信息');const old=id?find(m.shows,id,'展会'):undefined;if(!old&&m.shows.length>=2000)fail('展会档案已达上限（最多 2000 条）','LIMIT_EXCEEDED');if(input.seasonId)find(m.seasons,input.seasonId,'季节');const row:MarketShow={...base(root,ctx,input,old),name:str(input.name,'展会名称'),location:str(input.location,'展会地点'),seasonId:input.seasonId||'',...span(input.startDate,input.endDate),booth:str(input.booth,'展位',false),attendees:str(input.attendees,'参与人',false),cost:decimal(input.cost,'展会费用').text,currency:currency(input.currency),status:one(input.status,['Planned','Ongoing','Completed','Cancelled'],'展会状态')};put(m.shows,row,old);result={id:row.id};break;}
  case 'market.campaign.save':{const {id,input}=command.payload;requireRecord(input,'活动信息');const old=id?find(m.campaigns,id,'活动'):undefined;if(!old&&m.campaigns.length>=5000)fail('营销活动已达上限（最多 5000 条）','LIMIT_EXCEEDED');if(old&&old.status!=='Draft'&&old.status!=='Paused')fail('运行中的活动须暂停后编辑');if(input.seasonId)find(m.seasons,input.seasonId,'季节');if(input.showId)find(m.shows,input.showId,'展会');const row:MarketCampaign={...base(root,ctx,input,old),code:old?.code||nextYearCode('MKT',m.campaigns.map(x=>x.code),ctx.now,3),name:str(input.name,'活动名称'),type:str(input.type,'活动类型'),seasonId:input.seasonId||'',showId:input.showId||'',...span(input.startDate,input.endDate),target:str(input.target,'目标客户群'),budget:decimal(input.budget,'预算').text,actualCost:decimal(input.actualCost,'实际费用').text,currency:currency(input.currency),status:old?.status||'Draft',owner:str(input.owner,'负责人'),productIds:productRefs(m,input.productIds,old?.productIds)};put(m.campaigns,row,old);result={id:row.id};break;}
  case 'market.campaign.status':{const row=find(m.campaigns,command.payload.id,'活动'),next=one(command.payload.status,['Draft','Active','Paused','Completed','Cancelled'],'活动状态');const allowed:Record<MarketCampaign['status'],string[]>={Draft:['Active','Cancelled'],Active:['Paused','Completed','Cancelled'],Paused:['Active','Completed','Cancelled'],Completed:[],Cancelled:[]};if(next!==row.status&&!allowed[row.status].includes(next))fail('此活动状态不可直接转换','PRECONDITION');if(next==='Active')productRefs(m,row.productIds);const labels={Draft:'策划中',Active:'进行中',Paused:'已暂停',Completed:'已完成',Cancelled:'已取消'};history(root,ctx,'campaign',row.id,next==='Paused'?'暂停活动':row.status==='Paused'&&next==='Active'?'恢复活动':`活动 ${labels[row.status]} → ${labels[next]}`);row.status=next;row.updatedAt=ctx.now;result={id:row.id};break;}
  case 'market.lead.save':{const {id,input}=command.payload;requireRecord(input,'线索信息');const old=id?find(m.leads,id,'线索'):undefined;if(!old&&m.leads.length>=20000)fail('营销线索已达上限（最多 20000 条）','LIMIT_EXCEEDED');if(old?.status==='Converted')fail('已转化线索须保留原始来源');const source=one(input.source,['campaign','show'],'线索来源');if(old&&(old.source!==source||old.parentId!==input.parentId))fail('已记录线索的来源活动不可改绑');find<{id:string}>(source==='campaign'?m.campaigns:m.shows,input.parentId,'来源活动或展会');if(input.customerId){find(root.customers,input.customerId,'客户');if(!old||old.customerId!==input.customerId){if(m.relations.some(r=>r.status==='archived'&&r.customerId===input.customerId))fail('客户已停用，不能关联线索','PRECONDITION');const held=relationHoldReason(root,{customerId:input.customerId});if(held)fail(held,'PRECONDITION');}}const row:MarketLead={...base(root,ctx,input,old),name:str(input.name,'联系人'),company:str(input.company,'公司'),email:str(input.email,'邮箱',false),phone:str(input.phone,'电话',false),demand:str(input.demand,'需求'),source,parentId:input.parentId,customerId:input.customerId||'',status:old?.status||'New',followUpDate:day(input.followUpDate,'跟进日期',true),estimatedValue:decimal(input.estimatedValue,'预计金额').text,actualValue:old?.actualValue||'0',currency:currency(input.currency),convertedAt:null,...((input as {ownerId?:string}).ownerId?(()=>{const o=resolveMember(ctx,(input as {ownerId:string}).ownerId,'线索负责人');return{ownerId:o.id,owner:o.name};})():old?.ownerId?{ownerId:old.ownerId,owner:old.owner}:{})};row.followUps=old?.followUps?.map(entry=>({...entry}));row.communication=old?.communication?structuredClone(old.communication):undefined;if(row.note&&row.note!==old?.note)row.communication={actor:ctx.actorName,...(ctx.actorId?{actorId:ctx.actorId}:{}),at:ctx.now};if(row.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email))fail('邮箱格式无效');put(m.leads,row,old);result={id:row.id};break;}
  case 'market.lead.transition':{const i=command.payload;if(i?.status==='Converted'&&!options?.allowLeadConvert)throw new MistCommandError('FORBIDDEN','线索转客户请通过「转入 CRM」操作完成',403);const row=find(m.leads,i?.id,'线索'),status=one(i?.status,row.source==='show'?['New','Following','Converted','Lost']:['New','Contacted','Qualified','Converted','Lost'],'线索状态');if(row.status==='Converted')fail('已转化线索不可改状态');const note=str(i.note,'状态说明');
   let convertedCustomerId='',convertedActualValue='';
   if(status==='Converted'){convertedCustomerId=find(root.customers,i.customerId||row.customerId,'转化客户').id;if(m.relations.some(r=>r.status==='archived'&&r.customerId===convertedCustomerId))fail('客户已停用，不能转化线索','PRECONDITION');const held=relationHoldReason(root,{customerId:convertedCustomerId});if(held)fail(held,'PRECONDITION');convertedActualValue=decimal(i.actualValue||'0','转化金额').text;}
   let nextFollowUpDate:string|undefined;
   if(status!=='Lost'&&status!=='Converted'){
    if((row.followUps?.length||0)>=500)fail('该线索跟进记录已达上限（最多 500 条），请直接转入 CRM 或标记流失','LIMIT_EXCEEDED');
    if(i.followUpDate!==undefined){const next=day(i.followUpDate,'下次跟进日',true);if(next&&next<marketBusinessDate(ctx.now))fail('下次跟进日不能早于今天');nextFollowUpDate=next;}
   }
   if(status==='Converted'){continueLeadFollowUp(root,row,convertedCustomerId,ctx);row.customerId=convertedCustomerId;row.actualValue=convertedActualValue;row.convertedAt=ctx.now;}// 记跟进时同步约定下次跟进日；流失、转化的线索不计逾期（保留日期，恢复跟进或转 CRM 时沿用）。
   if(nextFollowUpDate!==undefined)row.followUpDate=nextFollowUpDate;
   row.followUps=[...(row.followUps||[]),{at:ctx.now,actor:ctx.actorName,...(ctx.actorId?{actorId:ctx.actorId}:{}),status,note}];row.status=status;row.updatedAt=ctx.now;result={id:row.id,customerId:row.customerId};break;}
  case 'market.quotation.save':{const {id,input}=command.payload;requireRecord(input,'报价信息');const old=id?find(m.quotations,id,'报价'):undefined;if(!old&&m.quotations.length>=20000)fail('报价台账已达上限（最多 20000 条）','LIMIT_EXCEEDED');if(old&&(old.status!=='Draft'||old.approval?.status==='pending'))fail('已发送或审批中的报价不可改写，请另建报价');find(root.customers,input.customerId,'客户');if(old?.previousId&&old.customerId!==input.customerId)fail('新版本须沿用原报价客户');if(!old||old.customerId!==input.customerId){if(m.relations.some(r=>r.status==='archived'&&r.customerId===input.customerId))fail('客户已停用，不能创建或改挂报价','PRECONDITION');const held=relationHoldReason(root,{customerId:input.customerId});if(held)fail(held,'PRECONDITION');}if(!Array.isArray(input.lines)||!input.lines.length||input.lines.length>200)fail('报价至少需要一个条目');const quoteCur=currency(input.currency),hasCan=typeof ctx.can==='function',canEditQuoteCost=!hasCan||ctx.can!('pricing:read')||ctx.can!('reports:admin')||ctx.can!('quotations:approve')||ctx.can!('sensitive:cost'),canReadProdCost=!hasCan||ctx.can!('procurement:write')||ctx.can!('reports:admin')||ctx.can!('pricing:read')||ctx.can!('sensitive:cost'),canReadProfit=!hasCan||ctx.can!('sensitive:profit'),strKey=(v:unknown)=>typeof v==='string'?v.trim():'',sameSourceUnitFilter=(pool:MarketQuoteLine[],l:Record<string,unknown>)=>{const pid=strKey(l.productId),did=strKey(l.sourceDevId),vid=strKey(l.sourceVersionId),unit=strKey(l.unit);return pool.filter(x=>(pid?x.productId===pid:!x.productId&&x.sourceDevId===did&&x.sourceVersionId===vid)&&x.unit===unit);},lineTiers=(l:Record<string,unknown>):Array<(x:MarketQuoteLine)=>boolean>=>[x=>x.style===strKey(l.style)&&x.name===strKey(l.name)&&x.specification===strKey(l.specification)&&x.qty===strKey(l.qty)&&x.price===strKey(l.price),x=>x.style===strKey(l.style)&&x.name===strKey(l.name)&&x.specification===strKey(l.specification),x=>x.style===strKey(l.style)&&x.name===strKey(l.name)],identityMatches=(l:Record<string,unknown>,x:MarketQuoteLine)=>x.style===strKey(l.style)&&x.name===strKey(l.name)&&x.specification===strKey(l.specification),matchedOldLines:Array<MarketQuoteLine|undefined>=input.lines.map(()=>undefined);if(old&&!input.previousId){const unusedOldLines=[...old.lines];const consumeOld=(picked:MarketQuoteLine)=>{const i=unusedOldLines.indexOf(picked);if(i>=0)unusedOldLines.splice(i,1);return picked;};for(let idx=0;idx<input.lines.length;idx++){const l=input.lines[idx];if(!isRecord(l))continue;const rawId=strKey(l.id);if(!rawId)continue;const exact=sameSourceUnitFilter(unusedOldLines,l).find(x=>x.id===rawId);if(exact)matchedOldLines[idx]=consumeOld(exact);}for(let idx=0;idx<input.lines.length;idx++){const l=input.lines[idx];if(matchedOldLines[idx]||!isRecord(l)||strKey(l.id))continue;const sameSourceUnit=sameSourceUnitFilter(unusedOldLines,l);if(!sameSourceUnit.length)continue;let matched:MarketQuoteLine|undefined;let decided=false;for(const pred of lineTiers(l)){const filtered=sameSourceUnit.filter(pred);if(!filtered.length)continue;if(filtered.length===1)matched=filtered[0];decided=true;break;}if(!decided&&sameSourceUnit.length===1)matched=sameSourceUnit[0];if(matched)matchedOldLines[idx]=consumeOld(matched);}}const floorDay=marketBusinessDate(ctx.now),sameCurrency=!!old&&old.currency===quoteCur,lines=input.lines.map((l,idx)=>{let matched=matchedOldLines[idx],skipProductCostFallback=false;if(matched&&!canEditQuoteCost&&sameCurrency&&isRecord(l)){const sameSourceUnitOld=sameSourceUnitFilter(old!.lines,l);const hasDistinctCostSiblings=sameSourceUnitOld.some(x=>x.cost!==matched!.cost||x.costBasis!==matched!.costBasis);if(hasDistinctCostSiblings&&!identityMatches(l,matched)){matched=undefined;skipProductCostFallback=true;}}const costOldLine=sameCurrency?matched:undefined,reuseLineId=matched?.id;const lineGuard=!canEditQuoteCost?{canEditCost:false,canReadProductCost:canReadProdCost,oldLine:costOldLine,...(skipProductCostFallback?{skipProductCostFallback:true}:{})}:(!canReadProfit&&costOldLine?.pricingTrialId?{canEditCost:true,canReadProductCost:canReadProdCost,oldLine:costOldLine,preserveMaskedTrialCost:true}:undefined);const line=sourceLine(root,m,l,ctx,quoteCur,input.customerId,lineGuard,reuseLineId),family=quoteLineFamily(root,m,line),kept=old&&family?keptMarginFloor(old,family):undefined,current=!kept&&family?applicableMarginFloor(m.marginFloors,family,floorDay):undefined,floor=kept?kept.floor:current?freezeMarginFloor(current):undefined;return floor?{...line,marginFloor:floor}:line;});const fxRate=quoteFxRate(quoteCur,(input as {fxRate?:unknown}).fxRate);const previous=quotationPrevious(m,old,input.previousId,input.customerId);const nextSeason=str(input.season,'季节',false),nextValidUntil=day(input.validUntil,'有效期'),nextDeliveryTerms=str(input.deliveryTerms,'贸易术语'),nextPaymentTerms=str(input.paymentTerms,'付款条件'),baseRow=base(root,ctx,input,old);if(old)archiveApproval(old);const maxRev=previous?Math.max(previous.revision||1,...m.quotations.filter(q=>(q.rootId||q.id)===(previous.rootId||previous.id)).map(q=>q.revision||1)):0;const chain=previous?{revision:maxRev+1,rootId:previous.rootId||previous.id,previousId:previous.id}:old?{revision:old.revision,rootId:old.rootId,previousId:old.previousId}:{};const row:MarketQuotation={...baseRow,...chain,code:old?.code||(previous?`${quotationRootCode(m,previous)}-V${chain.revision}`:nextYearCode('QT',m.quotations.filter(q=>!q.previousId).map(q=>q.code),ctx.now,3)),customerId:input.customerId,currency:quoteCur,season:nextSeason,validUntil:nextValidUntil,deliveryTerms:nextDeliveryTerms,paymentTerms:nextPaymentTerms,...(fxRate?{fxRate}:{}),status:'Draft',lines,total:marketSum(lines.map(l=>l.amount)),deliveryEvidence:'',responseEvidence:'',approval:null,approvalHistory:old?.approvalHistory?structuredClone(old.approvalHistory):[],requiresApproval:old?.requiresApproval||false,costingSnapshots:old?.costingSnapshots?structuredClone(old.costingSnapshots):[],feedback:old?.feedback?structuredClone(old.feedback):[],...(old?.documents?{documents:structuredClone(old.documents)}:{}),convertedOrderId:null};put(m.quotations,row,old);if(previous&&(previous.status==='Accepted'||quotationConversionStarted(previous)))for(const l of quotationPendingLines(previous))l.skipped={reason:`剩余条目转入新版本 ${row.code}`,at:ctx.now,by:ctx.actorName,byId:ctx.actorId||''};result={id:row.id};break;}
  case 'market.quotation.feedback.add':{
   const v=command.payload,q=find(m.quotations,v.quotationId,'报价');if(!['Sent','Accepted','Rejected','Expired'].includes(q.status))fail(q.status==='Voided'?'已作废报价不能登记客户反馈':'报价尚未登记已发送，不能补造客户反馈','PRECONDITION');if((q.feedback?.length??0)>=200)fail('单份报价客户反馈记录已达上限（200 条）','LIMIT_EXCEEDED');if(v.expectedTarget!==quotationFeedbackTarget(q))fail('报价或反馈记录已变化，请重新核对准确版本','CONFLICT');let input:QuoteFeedbackInput;try{input=validateQuoteFeedback(v.input,q,marketBusinessDate(ctx.now));}catch(e){fail(e instanceof Error?e.message:'反馈输入无效');}
   const fileIds=attachmentIds(root,input!.fileIds),customer=find(root.customers,q.customerId,'客户');const row:QuoteFeedbackRecord={id:ctx.id(),quotationId:q.id,createdAt:ctx.now,actorId:ctx.actorId||'',actor:ctx.actorName,input:{...structuredClone(input!),fileIds:[...fileIds]},target:{code:q.code,revision:q.revision||1,customerId:q.customerId,customerName:customer.name,status:q.status,convertedOrderId:q.convertedOrderId,currency:q.currency,total:q.total,validUntil:q.validUntil,deliveryTerms:q.deliveryTerms,paymentTerms:q.paymentTerms,lines:structuredClone(q.lines),costingSnapshotIds:activeQuoteCostSnapshots(q).map(x=>x.id)},files:fileIds.map(id=>{const f=find(root.files,id,'反馈凭据');return{id:f.id,name:f.name,size:f.size,createdAt:f.createdAt};})};q.feedback=[...(q.feedback||[]),row];q.updatedAt=ctx.now;history(root,ctx,'quotation',q.id,(input!.correctionOfId?'追加反馈更正 ':'登记报价反馈 ')+row.id+'（不改价、不改状态、不转单）');result={id:q.id,feedbackId:row.id};break;
  }
  case 'market.quotation.costing.save':{
   const hasCanCost=typeof ctx.can==='function',canEditQuoteCost=!hasCanCost||ctx.can!('pricing:read')||ctx.can!('reports:admin')||ctx.can!('quotations:approve')||ctx.can!('sensitive:cost'),canReadProfit=!hasCanCost||ctx.can!('sensitive:profit');
   if(!canEditQuoteCost)throw new MistCommandError('FORBIDDEN','保存报价成本核算需要成本查看或审批权限',403);
   const v=command.payload,q=find(m.quotations,v.quotationId,'报价');if(q.status!=='Draft'||q.approval?.status==='pending'||q.convertedOrderId)fail('仅未提交的报价草稿可核算；已发送或审批中的版本不可改写','PRECONDITION');if((q.costingSnapshots?.length??0)>=200)fail('单份报价成本核算快照已达上限（200 条）','LIMIT_EXCEEDED');const line=q.lines.find(l=>l.id===v.lineId);if(!line)fail('准确报价条目不存在');if(v.expectedTarget!==quotationCostingTarget(q,line!,{hideTrialCost:!canReadProfit}))fail('报价条目或商业条件已变化，请重新载入后核算','CONFLICT');if(typeof v.applyPrice!=='boolean')fail('请明确是否写入人工拟报价');if(v.input?.mode==='supplier'&&hasCanCost&&!ctx.can!('suppliers:read'))throw new MistCommandError('FORBIDDEN','按供应商报价核算需要供应商查看权限',403);
   let calculated:ReturnType<typeof calculateQuoteCosting>;try{calculated=calculateQuoteCosting(v.input);}catch(e){fail(e instanceof Error?e.message:'报价核算输入无效');}const {input,result:costResult}=calculated!;
   if(input.allocationQuantity!==undefined&&quoteCostDecimal(input.allocationQuantity,'分摊数量')!==quoteCostDecimal(line!.qty,'准确报价行数量'))fail('费用分摊数量须等于当前准确报价行数量；不跨行分摊或沿用旧数量','CONFLICT');
   let historyEvidence:ReturnType<typeof freezeQuotationHistoryEvidence>;try{historyEvidence=freezeQuotationHistoryEvidence(root,q,line!,v.historyReference,{hideTrialCost:!canReadProfit,hideCustomerName:hasCanCost&&!ctx.can!('relations:read')});}catch(e){fail(e instanceof Error?e.message:'历史依据无效','CONFLICT');}
   {const target=quoteCostTarget(input);if(target.currency!==q.currency||target.unit!==line!.unit)fail(input.conversion?'折算后的币种与单位须为本报价行的币种和计价单位':'成本来源与本报价行币种或计价单位不同，请填写折算汇率与单位换算');}if(input.mode==='supplier'&&hasCanCost&&!ctx.can!('suppliers:read'))throw new MistCommandError('FORBIDDEN','按供应商报价核算需要供应商查看权限',403);const supplier=input.mode==='supplier'?find(m.suppliers,input.supplierId,'来源供应商'):null;if(supplier){if(isServiceSupplier(supplier))fail('服务商不能作为生产供应商','PRECONDITION');const unavailable=supplier.status?productionSupplierUnavailableReason(supplier,supplierBusinessDay(ctx.now)):'';if(unavailable)fail(unavailable,'PRECONDITION');if(m.relations.some(r=>r.supplierId===supplier.id&&r.status==='archived'))fail('供应商关系档案已归档，请先恢复后再用于报价核算','PRECONDITION');const heldSup=relationHoldReason(root,{supplierId:supplier.id});if(heldSup)fail(heldSup,'PRECONDITION');}const fileIds=attachmentIds(root,input.fileIds);const snapshot:QuoteCostSnapshot={...(historyEvidence?{historyEvidence:structuredClone(historyEvidence)}:{}),id:ctx.id(),quotationId:q.id,lineId:line!.id,modelVersion:quoteCostModelVersion(input),createdAt:ctx.now,actorId:ctx.actorId||'',actor:ctx.actorName,input:{...structuredClone(input),fileIds:[...fileIds]},result:structuredClone(costResult),appliedPrice:v.applyPrice,target:{customerId:q.customerId,quoteCode:q.code,currency:q.currency,deliveryTerms:q.deliveryTerms,paymentTerms:q.paymentTerms,validUntil:q.validUntil,line:structuredClone(line!)},supplier:supplier?{id:supplier.id,name:supplier.name,code:supplier.code}:null,files:fileIds.map(id=>{const f=find(root.files,id,'凭据附件');return{id:f.id,name:f.name,createdAt:f.createdAt,size:f.size};})};
   if(v.applyPrice&&decimal(costResult.proposedPrice,'人工拟报价').minor<=BigInt(0))fail('写入报价的人工拟报价必须大于0');archiveApproval(q);q.approval=null;q.requiresApproval=true;line!.cost=costResult.approvalCost;line!.costBasis='unverified';if(v.applyPrice){delete line!.pricingTrialId;line!.price=costResult.proposedPrice;line!.amount=marketLineAmount(line!.qty,line!.price);q.total=marketSum(q.lines.map(l=>l.amount));}q.costingSnapshots=[...(q.costingSnapshots||[]),snapshot];q.updatedAt=ctx.now;history(root,ctx,'quotation',q.id,'保存条目专业核算 '+line!.style+' / '+snapshot.id+'（人工依据，成本待审批核实）');result={id:q.id,lineId:line!.id,snapshotId:snapshot.id};break;
  }
  case 'market.quotation.submit': {
   const q = find(m.quotations, command.payload.id, '报价');
   if (q.status !== 'Draft' || q.approval?.status === 'pending') fail('仅未提交的草稿可申请审批');
   if (m.relations.some(r => r.status === 'archived' && r.customerId === q.customerId)) fail('客户已停用，不能提交报价审批', 'PRECONDITION');
   const heldCustomer = relationHoldReason(root, { customerId: q.customerId });
   if (heldCustomer) fail(heldCustomer, 'PRECONDITION');
   const requesterId = ctx.actorId, chain = [...new Set((ctx.authority?.businessReviewerIds?.length ? ctx.authority.businessReviewerIds : ctx.authority?.businessReviewerId ? [ctx.authority.businessReviewerId] : []).filter(id => id && id !== requesterId))];
   const reviewerId = chain[0];
   if (!requesterId || !reviewerId) fail('未能解析独立的业务审批负责人', 'PRECONDITION');
   const costing=activeQuoteCostSnapshots(q);
   // Bind the applied trial by identity. The approval endpoint reads the frozen inputs without exposing them on the ordinary quotation payload.
   const pricingTrialRefs=q.lines.flatMap((line,index)=>line.pricingTrialId?[{lineId:line.id,trialId:line.pricingTrialId,position:index+1,unit:line.unit}]:[]);
   const approval: MarketQuoteApproval = {
    id: ctx.id(), requesterId, reviewerId, reviewerIds: chain, status: 'pending', submittedAt: ctx.now, fileIds: [...new Set([...q.fileIds,...activeQuoteCostSnapshots(q).flatMap(x=>x.input.fileIds)])],
    costingRefs:costing.map(x=>({lineId:x.lineId,snapshotId:x.id,modelVersion:x.modelVersion})),
    ...(pricingTrialRefs.length?{pricingTrialRefs}:{}),
    details: [
     {label:'报价',value:q.code}, {label:'客户',value:find(root.customers,q.customerId,'客户').name},
     {label:'金额',value:q.currency+' '+q.total}, {label:'贸易与付款',value:q.deliveryTerms+' / '+q.paymentTerms},
     {label:'有效期',value:q.validUntil},
     ...costing.map(x=>{const target=quoteCostTarget(x.input);return {label:'核算依据',value:`${x.input.mode==='supplier'?'供应商报价':'分项核算'}；单位参考成本 ${x.result.cost} ${target.currency}/${target.unit}${x.input.conversion?`（原币 ${x.input.currency}/${x.input.unit}，汇率 ${x.input.conversion.rate}，单位系数 ${x.input.conversion.unitFactor}；${x.input.conversion.basis}）`:''}；${x.input.method==='margin'?'目标销售毛利率':'成本加成率'} ${x.input.targetPercent}%；人工拟报价 ${x.result.proposedPrice} ${target.currency}/${target.unit}；依据 ${x.input.basis}；策略 ${x.input.strategyBasis}`};}),
     ...costing.filter(x=>x.result.allocation).map(x=>({label:'本行整笔费用分摊',value:`${x.result.allocation!.total} ${x.input.currency} ÷ ${x.result.allocation!.quantity} ${x.input.unit} = ${x.result.allocation!.unitCost} ${x.input.currency}/${x.input.unit}；仅本报价行`})),
     ...activeQuoteCostSnapshots(q).filter(x=>x.historyEvidence).map(x=>({label:'人工历史依据',value:`${x.id}; ${x.historyEvidence!.version}; ${x.historyEvidence!.source.quoteCode} / ${x.historyEvidence!.source.lineId}; ${x.historyEvidence!.source.status}; ${x.historyEvidence!.source.line.price} ${x.historyEvidence!.source.currency}/${x.historyEvidence!.source.line.unit}; 采用理由与差异处理 ${x.historyEvidence!.reason}`})),
     ...q.lines.map(l=>{const family=quoteLineFamily(root,m,l);return {label:l.name+' / '+l.style,value:`${l.qty} ${l.unit} × ${l.price} = ${l.amount}; 成本 ${l.cost||'未填写'}; 来源 ${quoteLineSourceLabel(root,m,l)}${family?'; 规格 '+quoteSpecSummary(family,l.specs):''}`};}),
     ...[...new Map(q.lines.filter(l=>l.marginFloor).map(l=>[l.marginFloor!.id,l.marginFloor!])).values()].map(f=>({label:'适用最低毛利率',value:marginFloorText(f)})),
     ...q.lines.map(l=>({label:'条目毛利率 · '+l.name+' / '+l.style,value:`${quoteLineMarginPercent(l.price,l.cost)??'成本未填写，无法计算'}${quoteLineMarginPercent(l.price,l.cost)!==null?'%':''}${l.marginFloor?`；底价线 ${l.marginFloor.minMarginPercent}%（V${l.marginFloor.version}）`:'；保存时无适用底价线'}`})),
     ...quotationMarginFloorBreaches(q).map(b=>({label:'低于最低毛利率',value:`${b.line.name} / ${b.line.style}：毛利率 ${b.margin}% 低于${marginFloorText(b.floor)}，须审批`})),
     ...q.lines.flatMap(l=>{const moq=quoteMoqStatus(quoteLineFamily(root,m,l),l);return moq.state==='below'?[{label:'低于 MOQ',value:`${l.name} / ${l.style}：${moq.text}`}]:[];}),
    ],
   };
   archiveApproval(q); q.requiresApproval = true;
   q.approval = approval; q.updatedAt = ctx.now;
   result = {id:q.id,reviewId:approval.id}; break;
  }
  case 'market.quotation.decide': {
   const q = find(m.quotations, command.payload.id, '报价'), approval = q.approval;
   if (!approval || approval.status !== 'pending') fail('没有待决定的报价审批');
   const submittedReviewers = approval.reviewerIds?.length ? approval.reviewerIds : [approval.reviewerId];
   const currentReviewers = ctx.authority?.businessReviewerIds?.length ? ctx.authority.businessReviewerIds : ctx.authority?.businessReviewerId ? [ctx.authority.businessReviewerId] : [];
   const effective = resolveEffectiveReviewers(submittedReviewers, currentReviewers, { excludedIds: [approval.requesterId] });
   if (!ctx.actorId || ctx.actorId === approval.requesterId || !effective.reviewerIds.includes(ctx.actorId)) fail('当前账号不是本次报价的指定审批人','FORBIDDEN');
   const decision = one(command.payload.decision, ['approved','rejected'], '审批结果');
   if (decision === 'approved') {
    if (m.relations.some(r => r.status === 'archived' && r.customerId === q.customerId)) fail('客户已停用，不能批准该报价，请退回', 'PRECONDITION');
    const held = relationHoldReason(root, { customerId: q.customerId });
    if (held) fail(held, 'PRECONDITION');
   }
   const note = str(command.payload.note, '审批意见');
   approval.status = decision;
   approval.note = note; approval.decidedAt = ctx.now; approval.decidedBy = ctx.actorId; approval.decidedByName = ctx.actorName;
   if (effective.fallbackActive && !submittedReviewers.includes(ctx.actorId)) approval.reviewerIds = [...submittedReviewers, ctx.actorId];
   q.updatedAt = ctx.now;
   notifyMist(root, ctx, { title: `${q.code} 报价审批${approval.status === 'approved' ? '已批准' : '已退回'}`, detail: `${ctx.actorName}：${approval.note}`, target: { view: 'quotations', id: q.id }, category: 'general' }, [approval.requesterId]);
   result = {id:q.id}; break;
  }
  case 'market.quotation.status':{const q=find(m.quotations,command.payload.id,'报价'),next=one(command.payload.status,['Draft','Sent','Accepted','Rejected','Expired'],'报价状态');if(next==='Sent'||next==='Accepted'){if(m.relations.some(r=>r.status==='archived'&&r.customerId===q.customerId))fail(next==='Sent'?'客户已停用，不能登记报价已发送':'客户已停用，不能登记客户已接受','PRECONDITION');const held=relationHoldReason(root,{customerId:q.customerId});if(held)fail(held,'PRECONDITION');}const allowed:Record<MarketQuotation['status'],string[]>={Draft:['Sent'],Sent:['Accepted','Rejected','Expired'],Accepted:[],Rejected:[],Expired:[],Voided:[]};if(!allowed[q.status].includes(next))fail('不允许此报价状态转换','PRECONDITION');if(next==='Accepted'){const newer=m.quotations.find(x=>x.status!=='Voided'&&(x.previousId===q.id||((x.rootId||x.id)===(q.rootId||q.id)&&(x.revision||1)>(q.revision||1))));if(newer)fail(`此报价已有新版本 ${newer.code}，请基于最新版本确认接受`,'PRECONDITION');}if(next==='Accepted'&&q.validUntil<marketBusinessDate(ctx.now))fail('报价已过有效期，请新建版本后重新确认','PRECONDITION');const evidence=str(command.payload.evidence,'实际操作凭据');const keep=next==='Accepted'&&command.payload.acceptLineIds!==undefined?new Set(pickQuoteLines(root,q,command.payload.acceptLineIds).map(l=>l.id)):undefined;if(next==='Sent'){if(q.approval?.status==='pending'||q.approval?.status==='rejected'||quotationNeedsApproval(q)&&q.approval?.status!=='approved')fail('此报价须先取得业务负责人审批','PRECONDITION');if(q.validUntil<marketBusinessDate(ctx.now))fail('报价已超过有效期');q.deliveryEvidence=evidence;}else{if(next==='Expired'&&q.validUntil>=marketBusinessDate(ctx.now))fail('报价尚未到期');q.responseEvidence=evidence;}if(keep){const rest=q.lines.filter(l=>!keep.has(l.id));for(const l of rest)l.skipped={reason:`客户未接受（${evidence}）`,at:ctx.now,by:ctx.actorName,byId:ctx.actorId||''};if(rest.length)history(root,ctx,'quotation',q.id,`客户部分接受：${q.lines.filter(l=>keep.has(l.id)).map(l=>l.name).join('、')}；未接受 ${rest.map(l=>l.name).join('、')}`);}q.status=next;q.updatedAt=ctx.now;result={id:q.id};break;}
  case 'market.quotation.void':{const q=find(m.quotations,command.payload.id,'报价');if(q.status!=='Draft'||q.approval?.status==='pending')fail('仅未提交审批的草稿报价可作废','PRECONDITION');const reason=str(command.payload.reason,'作废原因',true,1000);q.status='Voided';q.responseEvidence=reason;q.updatedAt=ctx.now;if(q.previousId){const prev=m.quotations.find(x=>x.id===q.previousId);const marker=`剩余条目转入新版本 ${q.code}`;if(prev)for(const l of prev.lines)if(l.skipped?.reason===marker)delete l.skipped;}history(root,ctx,'quotation',q.id,`作废报价草稿：${reason}`);result={id:q.id};break;}
  case 'market.marginFloor.set':{const p=command.payload,family=one(p.family,['fabric','garment'],'板块') as 'fabric'|'garment',min=normalizeMarginPercent(p.minMarginPercent);if(min===null)fail('最低毛利率须为 0–99.99 之间的数字，最多两位小数');const effectiveFrom=day(p.effectiveFrom,'生效日');if(effectiveFrom<marketBusinessDate(ctx.now))fail('生效日不能早于今天；参数不追溯已保存报价');const reason=str(p.reason,'调整原因');const existingFloors=m.marginFloors||[];if(existingFloors.length>=2000)fail('最低毛利率规则记录已达上限（最多 2000 条）','LIMIT_EXCEEDED');const list=(m.marginFloors||=[]);const version=list.filter(f=>f.family===family).length+1;const row:QuoteMarginFloor={id:ctx.id(),family,version,minMarginPercent:min,effectiveFrom,reason,createdAt:ctx.now,createdBy:ctx.actorName,createdById:ctx.actorId||''};list.push(row);history(root,ctx,'pricing',row.id,`设置${MARGIN_FLOOR_FAMILY_LABEL[family]}最低毛利率 V${version}：${min}%，${effectiveFrom} 起生效；原因：${reason}`);result={id:row.id};break;}
  case 'market.quotation.convert':{const q=find(m.quotations,command.payload.id,'报价');if(q.status!=='Accepted')fail('仅客户已接受的报价可转订单');const asked=command.payload.lineIds,pending=quotationPendingLines(q);
   // 旧调用（不带 lineIds）在整单已转同一订单时保持幂等返回。
   if(asked===undefined&&!pending.length&&q.convertedOrderId&&q.lines.every(l=>!l.skipped&&(!l.conversion||l.conversion.orderId===q.convertedOrderId))){find(root.orders,q.convertedOrderId,'已转订单');return {id:q.id,orderId:q.convertedOrderId};}
   const newer=m.quotations.find(x=>x.status!=='Voided'&&(x.previousId===q.id||((x.rootId||x.id)===(q.rootId||q.id)&&(x.revision||1)>(q.revision||1))));
   if(newer)fail(`此报价已有新版本 ${newer.code}，请基于最新版本转订单`,'PRECONDITION');
   const selected=asked===undefined?pending:pickQuoteLines(root,q,asked);if(!selected.length)fail('报价条目已全部处理，没有可转的条目','PRECONDITION');
   if(m.relations.some(r=>r.status==='archived'&&r.customerId===q.customerId))fail('客户已停用，不能转正式订单','PRECONDITION');
   {const held=relationHoldReason(root,{customerId:q.customerId});if(held)fail(held,'PRECONDITION');}const type=one(command.payload.type,['garment','fabric'],'订单类型');
   const tradeScope=command.payload.tradeScope;if(tradeScope!==undefined&&tradeScope!=='export'&&tradeScope!=='domestic')fail('贸易类型无效');
   if(tradeScope==='domestic'&&q.currency!=='CNY')fail('纯内销订单币种须为人民币（CNY）');
   const season=command.payload.season!==undefined?(str(command.payload.season,'季节',false,200)||q.season):q.season;
   for(const line of selected){const product=line.productId?find(m.products,line.productId,'报价产品'):undefined;const family=product?.category||(line.sourceDevId?developmentDomain(find(root.devs,line.sourceDevId,'来源开发案').values)==='fabric'?'fabric':'garment':undefined);if(family&&family!==type)fail('订单类型与报价来源不一致，请按业务类型分别转单');}{const blocked=quotationConversionBlockers(root,{lines:selected});if(blocked.length)fail(`${blocked.map(quotationConversionBlockerText).join('；')}，不能转订单。请先在开发模块记录需求方认可`,'PRECONDITION');}for(const line of selected){const problem=orderLineSourceProblem(root,{type,customerId:q.customerId,internal:false},{sourceProductId:line.productId,sourceDevId:line.sourceDevId,sourceVersionId:line.sourceVersionId},line.name||line.style||'未命名');if(problem)fail(`${problem}，不能转订单`,'PRECONDITION');}const due=day(command.payload.due,'订单交期'),owner=resolveMember(ctx,command.payload.ownerId,'订单负责人'),customer=find(root.customers,q.customerId,'客户');const id=ctx.id(),code=nextYearCode(`SO-${type==='fabric'?'F':'G'}`,root.orders.map(o=>o.code),ctx.now,3);
   // Existing order consumers use numeric money; reject any value that cannot round-trip exactly.
   selected.forEach(l=>{if(decimal(String(Number(l.price)),'单价').minor!==decimal(l.price,'单价').minor||decimal(String(Number(l.qty)),'数量',4).minor!==decimal(l.qty,'数量',4).minor)fail('报价数量或金额超出现有订单可精确承接的范围');});
   const confirmationFileIds=command.payload.confirmationFileIds!==undefined?attachmentIds(root,command.payload.confirmationFileIds):undefined;
   const baseContract=quotationContract(q);
   const domesticDeliveryPlace=tradeScope==='domestic'&&!baseContract.deliveryPlace?.trim()?(q.deliveryTerms?.trim()||customer.city?.trim()||''):'';
   const governance=createOrderGovernance(ctx,{...baseContract,...(domesticDeliveryPlace?{deliveryPlace:domesticDeliveryPlace}:{}),...(command.payload.poNumber!==undefined?{poNumber:command.payload.poNumber}:{}),...(confirmationFileIds!==undefined?{confirmationFileIds}:{}),...(command.payload.confirmationEmailIds!==undefined?{confirmationEmailIds:command.payload.confirmationEmailIds}:{})});
   assertOrderConfirmationEmails(root,governance.contract,ctx,new Set());
   const totalQty4=selected.reduce((n,l)=>n+decimal(l.qty,'数量',4,true).minor,BigInt(0));
   if(totalQty4>BigInt(Number.MAX_SAFE_INTEGER))fail('报价数量超出现有订单可精确承接的范围');
   const totalQty=Number(totalQty4)/10000;
   const totalAmountStr=marketSum(selected.map(l=>l.amount));
   const totalAmount=mistMoneyMinor(totalAmountStr)/100;
   if(root.orders.length>=20000)fail('订单台账已达上限（最多 20000 条），请联系管理员归档后再转单','LIMIT_EXCEEDED');
   root.orders.unshift({id,code,type,...(tradeScope==='domestic'?{tradeScope:'domestic' as const}:{}),customerId:customer.id,customer:customer.name,governance,season,lines:selected.length,qty:totalQty,amount:totalAmount,currency:q.currency,due,progress:0,state:'订单草稿',tone:'neutral',owner:owner.name,ownerId:owner.id,img:mistPlaceholderImage(type),checklist:MIST_ORDER_CHECKLIST.map((label,index)=>({id:id+'-check-'+index,label,done:false,note:''})),handoffAt:null,createdAt:ctx.now,updatedAt:ctx.now});
   selected.forEach(l=>{const qtyNum=Number(l.qty),product=l.productId?m.products.find(p=>p.id===l.productId):undefined,nameEn=normalizeOrderLineNameEn(product?.nameEn),breakdown=quoteLineOrderBreakdown(root,m,l,type,qtyNum),specParts=[l.specification?.trim(),!breakdown&&l.specs?.sizeRange&&!(l.specification||'').includes(l.specs.sizeRange)?`尺码段 ${l.specs.sizeRange}`:'',!breakdown&&l.specs?.mainFabric&&!(l.specification||'').includes(l.specs.mainFabric)?`主面料 ${l.specs.mainFabric}`:''].filter(Boolean);root.orderLines.push(Object.assign({id:ctx.id(),orderId:id,name:l.name,...(nameEn?{nameEn}:{}),style:l.style,img:quoteLineImage(root,m,l,type),qty:qtyNum,unit:l.unit,price:Number(l.price),made:0,qc:0,...(breakdown?{breakdown}:{})},{sourceQuotationId:q.id,sourceQuotationLineId:l.id,sourceProductId:l.productId,sourceDevId:l.sourceDevId,sourceVersionId:l.sourceVersionId,quantityExact:l.qty,unitPriceExact:l.price,amountExact:l.amount,specification:specParts.join(' · ')}));l.conversion={orderId:id,orderCode:code,at:ctx.now,by:ctx.actorName,byId:ctx.actorId||''};});
   // convertedOrderId 保留为首次转出的订单指针（其它模块按它反查来源）；“已转单”按条目全部处理判断。
   if(!q.convertedOrderId)q.convertedOrderId=id;q.updatedAt=ctx.now;const part=selected.length===q.lines.length?'':`（${selected.length}/${q.lines.length} 个条目）`;history(root,ctx,'order',id,'从已接受报价 '+q.code+' 创建订单'+part);history(root,ctx,'quotation',q.id,`条目转入订单 ${code}：${selected.map(l=>l.name).join('、')}`);result={id:q.id,orderId:id};break;}
  case 'market.quotation.document':{const q=find(m.quotations,command.payload.id,'报价'),snapshot=prepareQuotationDocumentSnapshot(root,command.payload,ctx),artifact=(ctx as MistContext&{quotationDocument?:QuoteDocumentArtifact}).quotationDocument;
   if(!artifact||artifact.record.quotationId!==q.id||artifact.record.draft!==snapshot.draft||artifact.record.snapshotFingerprint!==quoteDocumentFingerprint(snapshot)||quoteDocumentFingerprint(artifact.record.snapshot)!==artifact.record.snapshotFingerprint||artifact.record.fileId!==artifact.file.id)fail('报价单须由服务端按当前报价版本生成并归档');
   if((q.documents?.length||0)>=100)fail('单张报价单文件生成记录已达上限（最多 100 份），请直接下载已有文件或新建版本','LIMIT_EXCEEDED');
   const record=artifact!.record;if(m.quotations.some(other=>other.documents?.some(d=>d.id===record.id||d.fileId===record.fileId)))fail('报价单记录或文件已存在','CONFLICT');if(root.files.some(f=>f.id===artifact!.file.id))fail('报价单文件编号已被占用','CONFLICT');
   root.files.push(structuredClone(artifact!.file));q.documents=[...(q.documents||[]),structuredClone(record)];history(root,ctx,'quotation',q.id,`生成${record.draft?'草稿水印版':'正式'}报价单 ${q.code} ${quoteDocumentVersionLabel(q)}（${record.fileName}）`,[record.fileId]);result={id:q.id,documentId:record.id,fileId:record.fileId};break;}
  case 'market.quotation.skipLines':{if(typeof ctx.can==='function'&&!ctx.can('quotations:write'))throw new MistCommandError('FORBIDDEN','标记报价条目不再转需要报价办理权限',403);const q=find(m.quotations,command.payload.id,'报价');if(q.status!=='Accepted')fail('仅客户已接受的报价可标记条目不再转');const newer=m.quotations.find(x=>x.status!=='Voided'&&(x.previousId===q.id||((x.rootId||x.id)===(q.rootId||q.id)&&(x.revision||1)>(q.revision||1))));if(newer)fail(`此报价已有新版本 ${newer.code}，请基于最新版本标记条目不再转`,'PRECONDITION');const lines=pickQuoteLines(root,q,command.payload.lineIds),reason=str(command.payload.reason,'不再转原因');lines.forEach(l=>{l.skipped={reason,at:ctx.now,by:ctx.actorName,byId:ctx.actorId||''};});q.updatedAt=ctx.now;history(root,ctx,'quotation',q.id,`条目标记不再转：${lines.map(l=>l.name).join('、')}；原因：${reason}`);result={id:q.id};break;}
  case 'market.lookbook.save':{const {id,input}=command.payload;requireRecord(input,'画册信息');const old=id?find(m.lookbooks,id,'画册'):undefined;if(!old&&m.lookbooks.length>=5000)fail('画册台账已达上限（最多 5000 条）','LIMIT_EXCEEDED');if(old&&old.status!=='Draft')fail('已准备或归档画册不可改写');if(input.customerId){find(root.customers,input.customerId,'客户');if(!old||old.customerId!==input.customerId){if(m.relations.some(r=>r.status==='archived'&&r.customerId===input.customerId))fail('客户已停用，不能创建或改挂画册','PRECONDITION');const held=relationHoldReason(root,{customerId:input.customerId});if(held)fail(held,'PRECONDITION');}}const row:MarketLookbook={...base(root,ctx,input,old),name:str(input.name,'画册名称'),customerId:input.customerId||'',productIds:productRefs(m,input.productIds,old?.productIds),status:'Draft',preparedAt:null,snapshots:[],...(old?.documents?{documents:structuredClone(old.documents)}:{})};put(m.lookbooks,row,old);result={id:row.id};break;}
  case 'market.lookbook.status':{const row=find(m.lookbooks,command.payload.id,'画册'),next=one(command.payload.status,['Draft','Prepared','Archived'],'画册状态');if(row.status==='Archived')fail('归档画册不可修改');if(next===row.status)return{id:row.id};if(next==='Prepared'){if(row.status!=='Draft')fail('请先退回草稿再重新准备画册');if(row.customerId){if(m.relations.some(r=>r.status==='archived'&&r.customerId===row.customerId))fail('客户已停用，不能准备画册','PRECONDITION');const held=relationHoldReason(root,{customerId:row.customerId});if(held)fail(held,'PRECONDITION');}if(!row.productIds.length)fail('准备画册至少选择一个产品');productRefs(m,row.productIds);row.snapshots=row.productIds.map(id=>{const p=find(m.products,id,'产品');return lookbookSnapshot(p,row.customerId,primaryImageId(root.files??[],p.fileIds));});row.preparedAt=ctx.now;delete row.currentDocumentId;}if(next==='Draft'){row.preparedAt=null;row.snapshots=[];delete row.currentDocumentId;}row.status=next;row.updatedAt=ctx.now;result={id:row.id};break;}
 }
 if(!result.id)fail('市场操作没有返回业务对象','INVALID_STATE');const described=root.events.slice(0,root.events.length-eventsBefore).some(e=>e.entityId===String(result.id));if(!described){
  const [,kind,action]=command.type.split('.');
  const labels:Record<string,string>={product:'产品档案',supplier:'供应商档案',relation:'关系档案',season:'季节',trend:'趋势',show:'展会',campaign:'活动',lead:'线索',quotation:'报价',lookbook:'画册',attachment:'附件',contact:'联系人'};
  const special:Record<string,string>={'market.season.review':'登记季节复盘','market.relation.linkCustomer':'关联客户身份','market.lead.transition':'变更线索状态','market.quotation.submit':'提交报价审批','market.quotation.decide':'登记报价审批结果','market.quotation.status':'变更报价状态','market.quotation.void':'作废报价草稿','market.lookbook.status':({Draft:'画册退回草稿',Prepared:'准备画册',Archived:'归档画册'} as Record<string,string>)[(command.payload as {status?:string}).status||'']};
  const operation=special[command.type]||(action==='save'?((command.payload as {id?:string}).id?'更新':'创建')+(labels[kind]||'业务档案'):'更新'+(labels[kind]||'业务记录'));
  history(root,ctx,kind,String(result.id),operation);
 }return result;
}

/** 当前评级（最近一次）与当前生效状态，供列表与其它页面使用。 */
/** 包 A / P5：按业务组设置经手人。只校验变更的组（未变的保留原快照）；不能清除后不留记录。返回“面料经手人：A→B”事件文本。 */
function supplierHandlers(row:MarketSupplier,old:MarketSupplier|undefined,raw:unknown,ctx:MistContext):string[]{
 if(raw===undefined)return [];
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!(MIST_BUSINESS_GROUPS as readonly string[]).includes(k)))fail('经手人只能按面料、成衣业务组设置');
 const texts:string[]=[],next:Partial<Record<MistBusinessGroup,MistAccountRef>>={...(old?.handlers||{})};
 for(const group of MIST_BUSINESS_GROUPS){
  const value=(raw as Record<string,unknown>)[group];if(value===undefined)continue;
  if(typeof value!=='string')fail(MIST_BUSINESS_GROUP_LABEL[group]+'经手人格式无效');
  const before=old?.handlers?.[group];if((before?.id||'')===value)continue;
  const after=value?resolveMember(ctx,value,MIST_BUSINESS_GROUP_LABEL[group]+'经手人',group):undefined;
  if(after)next[group]=after;else delete next[group];
  texts.push(ownerChangeText(MIST_BUSINESS_GROUP_LABEL[group]+'经手人',before?.name,after?.name));
 }
 if(Object.keys(next).length)row.handlers=next;else delete row.handlers;
 return texts;
}
/** 供应商改名：开发引用按供应商 ID 不变，只同步显示名（工厂名、版本工厂名）；已生成的通知单等快照不改。 */
function renameDevelopmentFactory(root:MistState,row:MarketSupplier){
 for(const v of root.versions||[]){if(v.factoryId===row.id)v.factory=row.name;for(const stage of v.stages||[])if(stage.factoryId===row.id)stage.factory=row.name;}
 for(const d of root.devs||[]){if(!d.values.factories.includes(row.id))continue;const current=(root.versions||[]).find(v=>v.id===d.currentVersionId);d.factory=current?.factory||(d.values.factories[0]===row.id?row.name:d.factory);}
}
export function supplierGrade(s:MarketSupplier){return s.ratings?.length?s.ratings[s.ratings.length-1]:undefined;}

/** BB-QUO-4：转订单前，引用开发版本（含经产品档案引用）的条目，其准确版本最新需求方确认必须为“认可”。 */
export type QuoteConversionBlocker = { lineId:string; name:string; style:string; devCode:string; versionLabel:string; reason:string };
const CONFIRMATION_GAP:Record<string,string>={needs_adjustment:'需求方要求调整',rejected:'需求方未认可'};
// 产品档案条目按档案记载的开发来源校验，与订单提交（mistOrderSource）口径一致，避免转单成功后订单卡在提交审批。
export function quotationConversionBlockers(state:Pick<MistState,'devs'|'versions'>,q:Pick<MarketQuotation,'lines'>):QuoteConversionBlocker[]{
  const out:QuoteConversionBlocker[]=[];
  for(const line of q.lines){
    if(!line.sourceVersionId)continue; // 报价保存时已把产品档案的开发来源写入条目
    const version=state.versions.find(v=>v.id===line.sourceVersionId);
    const dev=state.devs.find(d=>d.id===(line.sourceDevId||version?.devId));
    const latest=version?.confirmations.at(-1);
    if(latest?.result==='approved')continue;
    out.push({lineId:line.id,name:line.name,style:line.style,devCode:dev?.code||'',versionLabel:version?.label||line.sourceVersionId,reason:!version?'引用的开发版本不存在':latest?CONFIRMATION_GAP[latest.result]||'需求方未认可':'尚无需求方确认'});
  }
  return out;
}
export function quotationConversionBlockerText(b:QuoteConversionBlocker){return `条目「${b.name||b.style||'未命名'}」引用的开发版本 ${b.devCode?b.devCode+' ':''}${b.versionLabel} 尚未获得需求方认可（${b.reason}）`;}

/** BB-QUO-5 按 id 取本次处理的条目（按报价原顺序）；已转或已标记不再转的条目拒绝。 */
function pickQuoteLines(root:Pick<MistState,'orders'>,q:MarketQuotation,lineIds:unknown):MarketQuoteLine[]{
  if(!Array.isArray(lineIds)||!lineIds.length)fail('请至少选择一个条目');
  if(lineIds.length>200)fail('单次最多选择 200 个报价条目');
  const byId=new Map(q.lines.map(l=>[l.id,l]));
  const ids=new Set<string>();
  for(const raw of lineIds){
    if(typeof raw!=='string'||!raw.trim()||raw.length>120)fail('所选条目格式无效');
    if(!byId.has(raw))fail('所选条目不在此报价中');
    ids.add(raw);
  }
  const lines=q.lines.filter(l=>ids.has(l.id));
  for(const l of lines){const s=quoteLineConversionStatus(q,l,root.orders);if(s.state==='converted')fail(`条目「${l.name}」已转入订单 ${s.orderCode||s.orderId}，不能再转`,'PRECONDITION');if(s.state==='skipped')fail(`条目「${l.name}」已标记不再转，不能再处理`,'PRECONDITION');}
  return lines;
}
