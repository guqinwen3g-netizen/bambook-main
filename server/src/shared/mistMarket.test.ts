import {describe,it,expect} from 'vitest';
import {applyMistCommand,createMistState,type MistContext,type MistState} from './mistWorkspace';
import {MistCommandError} from './mistWorkspacePure';
import {createMarketState,applyMarketCommand,marketCommandPermission,marketCommandExtraPermissions,marketLineAmount,marketSum,getMarketReviews,prepareQuotationDocumentSnapshot,quotationNeedsApproval,quotationVersions,type MarketState,type MarketCommand} from './mistMarket';
const setup=()=>{let n=0;const ctx:MistContext={id:()=>`m-${++n}`,now:'2026-10-13T08:00:00.000Z',actorName:'业务员',actorId:'sales',can:()=>true,members:[{id:'sales',name:'业务员',active:true,groups:['fabric','garment']}],authority:{supplier:{},businessReviewerId:'leader'}};const s=createMistState(ctx,'empty') as MistState&{market:MarketState};s.market=createMarketState(ctx,s);s.customers.push({id:'c',name:'客户',code:'C',country:'CN',city:'',industry:'',owner:'业务员',ownerId:'sales',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:'2026-01-01'});return {ctx,s};};
const productInput={sku:'P1',name:'面料',category:'fabric' as const,season:'AW26',supplierId:'',supplierCode:'',composition:'棉',specification:'150cm',color:'蓝',unit:'米',cost:'0.10',currency:'USD',sourceDevId:'',sourceVersionId:''};
const quoteInput=(productId:string)=>({customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{productId,sourceDevId:'',sourceVersionId:'',name:'面料',style:'P1',specification:'150cm',qty:'3',unit:'米',price:'0.10',cost:'0.20'}]});
const run=(s:MistState,c:MarketCommand,ctx:MistContext)=>applyMarketCommand(s,c,ctx);
describe('Mist market business handoffs',()=>{
 it('creates a customer and linked identity exactly once without using a demo customer',()=>{const {ctx,s}=setup();s.customers=[];const before=0;const input={name:'新客户',country:'CN',city:'上海',industry:'服装',ownerId:'sales',grade:'',currency:'USD',terms:'T/T',incoterm:'FOB',categories:'成衣',creditLimit:1000,since:'2026-10-13'};const receipt=run(s,{type:'market.customer.create',payload:{input}},ctx);expect(s.customers).toHaveLength(before+1);expect(s.customers.find(c=>c.id===receipt.customerId)).toMatchObject({name:'新客户',currency:'USD',creditLimit:1000});expect(s.market.relations.find(r=>r.customerId===receipt.customerId)).toMatchObject({name:'新客户',category:'Customer'});expect(receipt.id).toBe(receipt.customerId);const code=s.customers.find(c=>c.id===receipt.customerId)!.code;expect(()=>run(s,{type:'market.customer.create',payload:{input:{...input,code}}},ctx)).toThrow(/编码已存在/);expect(s.customers).toHaveLength(before+1);});
 it('rejects invalid customer dates, currencies and credit amounts before adding records',()=>{const {ctx,s}=setup();const input={name:'新客户',country:'',city:'',industry:'',ownerId:'sales',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:''};for(const patch of [{since:'2026-02-30'},{currency:'美元'},{creditLimit:-1},{creditLimit:0.001},{name:''}])expect(()=>run(s,{type:'market.customer.create',payload:{input:{...input,...patch}}},ctx)).toThrow();expect(s.customers).toHaveLength(1);expect(s.market.relations).toHaveLength(0);});
 it('starts without invented market objects and uses decimal minor units',()=>{const {s}=setup();expect(Object.values(s.market).every(x=>x.length===0)).toBe(true);expect(marketLineAmount('3','0.10')).toBe('0.30');expect(marketLineAmount('0.125','0.20')).toBe('0.03');expect(marketSum(['0.10','0.20'])).toBe('0.30');});
 it('requires an exact passed or conditionally passed version for archive, independently of customer adoption',()=>{const {ctx,s}=setup();const demo=createMistState(ctx);s.devs=demo.devs;s.versions=demo.versions;const v=s.versions.find(v=>v.qc?.result==='pass')!;v.confirmations=[];const first=run(s,{type:'market.product.fromVersion',payload:{devId:v.devId,versionId:v.id,sku:'ARCH-1'}},ctx);expect(s.market.products[0].sourceVersionId).toBe(v.id);expect(run(s,{type:'market.product.fromVersion',payload:{devId:v.devId,versionId:v.id,sku:'ARCH-2'}},ctx).id).toBe(first.id);const other=s.versions.find(x=>x.id!==v.id&&!s.market.products.some(p=>p.sourceVersionId===x.id))!;other.confirmations=[];other.qc={...v.qc!,result:'reject'};expect(()=>run(s,{type:'market.product.fromVersion',payload:{devId:other.devId,versionId:other.id,sku:'ARCH-3'}},ctx)).toThrow(/QC 通过或有保留通过/);other.qc={...v.qc!,result:'conditional'};expect(run(s,{type:'market.product.fromVersion',payload:{devId:other.devId,versionId:other.id,sku:'ARCH-3'}},ctx).id).toBeTruthy();other.qc=null;const third=s.versions.find(x=>!s.market.products.some(p=>p.sourceVersionId===x.id))!;third.qc=null;expect(()=>run(s,{type:'market.product.fromVersion',payload:{devId:third.devId,versionId:third.id,sku:'ARCH-4'}},ctx)).toThrow(/QC 通过或有保留通过/);});
 it('blocks foreign source identities and duplicate SKU',()=>{const {ctx,s}=setup();run(s,{type:'market.product.save',payload:{input:productInput}},ctx);expect(()=>run(s,{type:'market.product.save',payload:{input:productInput}},ctx)).toThrow(/已存在/);expect(()=>run(s,{type:'market.product.save',payload:{input:{...productInput,sku:'P2',sourceDevId:'wrong',sourceVersionId:'missing'}}},ctx)).toThrow(/不存在/);});
 it('freezes independent approval identity, details and attachments before sending below cost',()=>{const {ctx,s}=setup();const p=run(s,{type:'market.product.save',payload:{input:{...productInput,cost:'0.20'}}},ctx).id!;const q=run(s,{type:'market.quotation.save',payload:{input:{...quoteInput(p),lines:quoteInput(p).lines.map(l=>({...l,cost:''}))}}},ctx).id!;expect(()=>run(s,{type:'market.quotation.status',payload:{id:q,status:'Sent',evidence:'实际交付'}},ctx)).toThrow(/审批/);run(s,{type:'market.quotation.submit',payload:{id:q}},ctx);const frozen=getMarketReviews(s)[0];expect(frozen.reviewerIds).toEqual(['leader']);expect(frozen.requiredPermission).toBe('quotations:approve');expect(frozen.details.some(d=>d.value.includes('0.30'))).toBe(true);expect(()=>run(s,{type:'market.quotation.decide',payload:{id:q,decision:'approved',note:'同意'}},ctx)).toThrow(/指定审批人/);expect(()=>run(s,{type:'market.quotation.save',payload:{id:q,input:quoteInput(p)}},ctx)).toThrow(/不可改写/);run(s,{type:'market.quotation.decide',payload:{id:q,decision:'approved',note:'核实成本后同意'}},{...ctx,actorId:'leader'});run(s,{type:'market.quotation.status',payload:{id:q,status:'Sent',evidence:'线下发送文件回执'}},ctx);expect(s.market.quotations[0].status).toBe('Sent');});
 it('rejects approval after the authoritative reviewer changes and rejects unknown attachments',()=>{const {ctx,s}=setup();const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;const q=run(s,{type:'market.quotation.save',payload:{input:quoteInput(p)}},ctx).id!;run(s,{type:'market.quotation.submit',payload:{id:q}},ctx);expect(()=>run(s,{type:'market.quotation.decide',payload:{id:q,decision:'approved',note:'同意'}},{...ctx,actorId:'leader',authority:{supplier:{},businessReviewerId:'replacement-leader'}})).toThrow(/指定审批人/);expect(()=>run(s,{type:'market.attachment.set',payload:{kind:'product',id:p,fileIds:['foreign-file']}},ctx)).toThrow(/附件不存在/);expect(s.market.products[0].fileIds).toEqual([]);});
 it('keeps quotation versions as separate records and only extends the latest non-draft version',()=>{const {ctx,s}=setup();const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;const input=quoteInput(p);input.lines[0].cost='0.01';const v1=run(s,{type:'market.quotation.save',payload:{input}},ctx).id!;
  expect(()=>run(s,{type:'market.quotation.save',payload:{input:{...input,previousId:v1}}},ctx)).toThrow(/草稿/);
  run(s,{type:'market.quotation.status',payload:{id:v1,status:'Sent',evidence:'线下已交付'}},ctx);run(s,{type:'market.quotation.status',payload:{id:v1,status:'Rejected',evidence:'客户还价'}},ctx);
  s.customers.push({...s.customers[0],id:'other'});expect(()=>run(s,{type:'market.quotation.save',payload:{input:{...input,customerId:'other',previousId:v1}}},ctx)).toThrow(/原报价客户/);
  const v2=run(s,{type:'market.quotation.save',payload:{input:{...input,previousId:v1,validUntil:'2026-12-01',lines:input.lines.map(l=>({...l,price:'0.09'}))}}},ctx).id!;
  const first=s.market.quotations.find(q=>q.id===v1)!,second=s.market.quotations.find(q=>q.id===v2)!;
  expect(first).toMatchObject({status:'Rejected',total:'0.30'});expect(second).toMatchObject({code:first.code+'-V2',revision:2,rootId:v1,previousId:v1,status:'Draft',total:'0.27'});
  expect(()=>run(s,{type:'market.quotation.save',payload:{input:{...input,previousId:v1}}},ctx)).toThrow(/已有新版本/);
  expect(quotationVersions(s.market,first).map(q=>q.id)).toEqual([v1,v2]);
  const next=run(s,{type:'market.quotation.save',payload:{input}},ctx).id!;expect(s.market.quotations.find(q=>q.id===next)!.code).toBe('QT-26-002');});
 it('never turns acceptance into an order and explicit conversion preserves exact line source once',()=>{const {ctx,s}=setup();const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;const input=quoteInput(p);input.lines[0].cost='0.01';const id=run(s,{type:'market.quotation.save',payload:{input}},ctx).id!;run(s,{type:'market.quotation.status',payload:{id,status:'Sent',evidence:'线下已交付'}},ctx);run(s,{type:'market.quotation.status',payload:{id,status:'Accepted',evidence:'客户签回'}},ctx);expect(s.orders).toHaveLength(0);const command={type:'market.quotation.convert',payload:{id,type:'fabric',due:'2026-12-01',ownerId:'sales'}} as const;const receipt=run(s,command,ctx);expect(s.orders[0].amount).toBe(0.3);expect(s.orderLines[0]).toMatchObject({sourceProductId:p,quantityExact:'3',unitPriceExact:'0.10',amountExact:'0.30'});expect(s.orders[0].img).toBe('fabric');expect(s.orderLines[0].img).toBe('fabric');expect(s.orders[0].checklist.map(c=>c.label)).toEqual(['拟发范围确认','收货与贸易条款确认','收款条件核对']);expect(run(s,command,ctx).orderId).toBe(receipt.orderId);expect(s.orders).toHaveLength(1);});
 it('creates a supplier identity once and keeps its contacts in the relation',()=>{const {ctx,s}=setup();const id=run(s,{type:'market.supplier.save',payload:{input:{code:'S1',name:'织造厂',type:'面料厂',country:'CN',address:'生产地',capabilities:'织造',capacity:10000,capacityUnit:'米',leadDays:20}}},ctx).id!;run(s,{type:'market.contact.save',payload:{kind:'supplier',parentId:id,name:'联系人',role:'业务',phone:'123',email:'person@example.com',primary:true}},ctx);expect(s.market.relations).toHaveLength(1);expect(s.market.relations[0].supplierId).toBe(id);expect(s.market.relations[0].contacts[0].name).toBe('联系人');run(s,{type:'market.supplier.status',payload:{id,status:'blocked',reason:'整改'}},ctx);expect(()=>run(s,{type:'market.product.save',payload:{input:{...productInput,supplierId:id}}},ctx)).toThrow(/停用/);});
 it('voids an unreferenced season and refuses one a trend still points to',()=>{const {ctx,s}=setup();const input={code:'SS28',name:'春夏',startDate:'2028-01-01',endDate:'2028-06-30',status:'Planning' as const,milestones:[]};const id=run(s,{type:'market.season.save',payload:{input}},ctx).id!;const used=run(s,{type:'market.season.save',payload:{input:{...input,code:'SS29',name:'春夏29'}}},ctx).id!;run(s,{type:'market.trend.save',payload:{input:{name:'亚麻',type:'fabric',seasonId:used,source:'展会',productIds:[],note:'',fileIds:[]}}} as never,ctx);expect(()=>run(s,{type:'market.season.void',payload:{kind:'season',id:used,reason:'录错'}},ctx)).toThrow(/已被引用/);run(s,{type:'market.season.void',payload:{kind:'season',id,reason:'录错'}},ctx);expect(s.market.seasons.some(x=>x.id===id)).toBe(false);});
 it('keeps season codes immutable and review totals separated by currency',()=>{const {ctx,s}=setup();const input={code:'AW26',name:'秋冬',startDate:'2026-01-01',endDate:'2026-12-31',status:'Active' as const,milestones:[]};const id=run(s,{type:'market.season.save',payload:{input}},ctx).id!;expect(()=>run(s,{type:'market.season.save',payload:{id,input:{...input,code:'SS27'}}},ctx)).toThrow(/不可更改/);run(s,{type:'market.season.review',payload:{id}},ctx);expect(s.market.seasons[0].review?.orderCount).toBe(0);expect(s.market.seasons[0].review?.amounts).toEqual([]);});
 it('requires existing customers on lead conversion without making a duplicate customer',()=>{const {ctx,s}=setup();const campaign=run(s,{type:'market.campaign.save',payload:{input:{name:'展品推广',type:'catalog',seasonId:'',showId:'',startDate:'2026-10-01',endDate:'2026-10-30',target:'新客户',budget:'100',actualCost:'10',currency:'USD',owner:'业务员',productIds:[]}}},ctx).id!;const id=run(s,{type:'market.lead.save',payload:{input:{name:'采购',company:'客户',email:'',phone:'',demand:'样布',source:'campaign',parentId:campaign,customerId:'',followUpDate:'2026-10-20',estimatedValue:'100',actualValue:'0',currency:'USD'}}},ctx).id!;expect(()=>run(s,{type:'market.lead.transition',payload:{id,status:'Converted',customerId:'c',actualValue:'30',note:'绕过转客户'}},ctx)).toThrow(/转入 CRM/);expect(()=>applyMistCommand(s,{type:'market.lead.convertToCrm',payload:{id,customerId:'missing'}},ctx)).toThrow(/不存在/);const converted=applyMistCommand(s,{type:'market.lead.convertToCrm',payload:{id,customerId:'c'}},ctx).state;expect(converted.market.leads[0].convertedAt).toBe(ctx.now);expect(converted.customers).toHaveLength(1);expect(()=>run(converted,{type:'market.lead.transition',payload:{id,status:'Lost',note:'变更'}},ctx)).toThrow(/不可/);});
 it('does not claim that preparing a lookbook externally publishes it',()=>{const {ctx,s}=setup();const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;const id=run(s,{type:'market.lookbook.save',payload:{input:{name:'秋冬画册',customerId:'c',productIds:[p]}}},ctx).id!;run(s,{type:'market.lookbook.status',payload:{id,status:'Prepared'}},ctx);expect(s.market.lookbooks[0].snapshots[0].sku).toBe('P1');expect(s.market.lookbooks[0].status).toBe('Prepared');});
});

describe('supplier certificates, ratings and cooperation status',()=>{
 const supplierInput={code:'S1',name:'织厂',type:'织造',country:'中国',address:'绍兴',capabilities:'平纹',capacity:1000,capacityUnit:'米/月',leadDays:20,fileIds:[],note:''};
 it('records certificates and rating history and keeps them across profile edits',()=>{const {ctx,s}=setup();const id=run(s,{type:'market.supplier.save',payload:{input:supplierInput}},ctx).id!;
  run(s,{type:'market.supplier.certificate.save',payload:{supplierId:id,name:'GOTS',number:'G-1',issuer:'CU',validUntil:'2026-12-01',fileIds:[]}},ctx);
  expect(()=>run(s,{type:'market.supplier.certificate.save',payload:{supplierId:id,name:'gots',number:'G-1',issuer:'',validUntil:'2027-01-01',fileIds:[]}},ctx)).toThrow(/已登记/);
  expect(()=>run(s,{type:'market.supplier.certificate.save',payload:{supplierId:id,name:'BSCI',number:'',issuer:'',validUntil:'2026-13-01',fileIds:[]}},ctx)).toThrow(/有效期/);
  expect(()=>run(s,{type:'market.supplier.rate',payload:{supplierId:id,grade:'E' as 'A',period:'Q3',note:'x'}},ctx)).toThrow(/评级/);
  run(s,{type:'market.supplier.rate',payload:{supplierId:id,grade:'B',period:'2026 Q2',note:'色差'}},ctx);run(s,{type:'market.supplier.rate',payload:{supplierId:id,grade:'A',period:'2026 Q3',note:'改善'}},ctx);
  run(s,{type:'market.supplier.save',payload:{id,input:{...supplierInput,name:'织厂二'}}},ctx);const row=s.market.suppliers.find(x=>x.id===id)!;
  expect(row.certificates!.map(c=>c.name)).toEqual(['GOTS']);expect(row.ratings!.map(r=>r.grade)).toEqual(['B','A']);
  run(s,{type:'market.supplier.certificate.delete',payload:{supplierId:id,id:row.certificates![0].id}},ctx);expect(s.market.suppliers.find(x=>x.id===id)!.certificates).toEqual([]);});
 it('pauses from an effective date: new business is blocked only once the date arrives',()=>{const {ctx,s}=setup();const id=run(s,{type:'market.supplier.save',payload:{input:supplierInput}},ctx).id!;
  expect(()=>run(s,{type:'market.supplier.status',payload:{id,status:'paused',reason:'',effectiveDate:'2026-10-20'}},ctx)).toThrow(/暂停原因/);
  expect(()=>run(s,{type:'market.supplier.status',payload:{id,status:'paused',reason:'整改',effectiveDate:'2026-10-01'}},ctx)).toThrow(/早于今天/);
  run(s,{type:'market.supplier.status',payload:{id,status:'paused',reason:'整改',effectiveDate:'2026-10-20'}},ctx);
  run(s,{type:'market.product.save',payload:{input:{...productInput,sku:'P2',supplierId:id}}},ctx);
  const later={...ctx,now:'2026-10-21T02:00:00.000Z'};expect(()=>run(s,{type:'market.product.save',payload:{input:{...productInput,sku:'P3',supplierId:id}}},later)).toThrow(/暂停合作：整改/);
  run(s,{type:'market.supplier.status',payload:{id,status:'active',reason:'整改完成，恢复合作'}},later);run(s,{type:'market.product.save',payload:{input:{...productInput,sku:'P3',supplierId:id}}},later);
  const row=s.market.suppliers.find(x=>x.id===id)!;expect(row).toMatchObject({status:'active',blockReason:''});expect(row.statusHistory!.map(h=>h.status+h.effectiveDate)).toEqual(['paused2026-10-20','active2026-10-21']);});
});
describe('relation holds and dual identity',()=>{
 it('preserves both hold histories and source event provenance when a released supplier relation is merged',()=>{
  const {ctx,s}=setup();
  const sid=run(s,{type:'market.supplier.save',payload:{input:{code:'S-HISTORY',name:'曾冻结供方',type:'面料贸易',country:'中国',address:'绍兴',capabilities:'现货',capacity:1,capacityUnit:'米/月',leadDays:3}}},ctx).id!;
  const source=s.market.relations.find(r=>r.supplierId===sid)!;
  const rid=run(s,{type:'market.relation.save',payload:{input:{name:'',category:'Customer',customerId:'c',supplierId:'',country:'',address:'',aliases:[],fileIds:[],note:''}}},ctx).id!;
  const at=(now:string,actorName:string)=>({...ctx,now,actorName});
  run(s,{type:'market.relation.hold',payload:{id:source.id,frozen:true,reason:'供方合同待复核'}},at('2026-10-13T09:00:00.000Z','供应商负责人'));
  expect(()=>run(s,{type:'market.relation.linkSupplier',payload:{id:rid,supplierId:sid}},ctx)).toThrow(/请先解冻/);
  run(s,{type:'market.relation.hold',payload:{id:rid,frozen:true,reason:'客户账期待复核'}},at('2026-10-13T10:00:00.000Z','客户负责人'));
  run(s,{type:'market.relation.hold',payload:{id:source.id,frozen:false,reason:'供方合同已确认'}},at('2026-10-13T11:00:00.000Z','供方复核人'));
  run(s,{type:'market.relation.hold',payload:{id:rid,frozen:false,reason:'客户账期已确认'}},at('2026-10-13T12:00:00.000Z','客户复核人'));
  source.mergedRelationIds=['older-supplier-relation','older-supplier-relation'];
  s.market.relations.find(r=>r.id===rid)!.mergedRelationIds=['older-customer-relation','older-supplier-relation'];
  s.events.push({id:'older-supplier-event',entityType:'relation',entityId:'older-supplier-relation',actor:'原供方经办人',at:'2026-09-01T08:00:00.000Z',text:'合并前供方往来记录',fileIds:[]});
  const sourceHistory=structuredClone(source.holdHistory!),sourceEvents=structuredClone(s.events.filter(e=>e.entityId===source.id||e.entityId==='older-supplier-relation'));
  const customerHistory=structuredClone(s.market.relations.find(r=>r.id===rid)!.holdHistory!);
  run(s,{type:'market.relation.linkSupplier',payload:{id:rid,supplierId:sid}},at('2026-10-13T13:00:00.000Z','业务员'));
  const merged=s.market.relations.find(r=>r.id===rid)!;
  expect(s.market.relations.find(r=>r.id===source.id)).toBeUndefined();
  expect(merged.holdHistory).toEqual([sourceHistory[0],customerHistory[0],sourceHistory[1],customerHistory[1]]);
  expect(merged.hold).toBeNull();
  expect(merged.mergedRelationIds).toEqual(['older-customer-relation','older-supplier-relation',source.id]);
  expect(s.events.filter(e=>e.entityId===source.id||e.entityId==='older-supplier-relation')).toEqual(sourceEvents);
  run(s,{type:'market.relation.save',payload:{id:rid,input:{name:'',category:'Customer',customerId:'c',supplierId:'',country:'',address:'',aliases:['合并后别名'],fileIds:[],note:'补充档案',mergedRelationIds:['forged-provenance']} as any}},ctx);
  const edited=s.market.relations.find(r=>r.id===rid)!;
  expect(edited.mergedRelationIds).toEqual(['older-customer-relation','older-supplier-relation',source.id]);
  expect(edited.holdHistory).toEqual(merged.holdHistory);
  expect(s.events.filter(e=>e.entityId===source.id||e.entityId==='older-supplier-relation')).toEqual(sourceEvents);
  const independent=run(s,{type:'market.relation.save',payload:{input:{name:'独立合作方',category:'Partner',customerId:'',supplierId:'',country:'',address:'',aliases:[],mergedRelationIds:[source.id]} as any}},ctx).id!;
  expect(s.market.relations.find(r=>r.id===independent)!.mergedRelationIds).toBeUndefined();
 });
 it('freezes a customer relation: no new quotation, sending or order until released, with history',()=>{const {ctx,s}=setup();const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;const draft=run(s,{type:'market.quotation.save',payload:{input:quoteInput(p)}},ctx).id!;
  const relId=run(s,{type:'market.relation.save',payload:{input:{name:'',category:'Customer',customerId:'c',supplierId:'',country:'',address:'',aliases:[],fileIds:[],note:''}}},ctx).id;const rel=s.market.relations.find(r=>r.id===relId)!;
  expect(()=>run(s,{type:'market.relation.hold',payload:{id:rel.id,frozen:true,reason:''}},ctx)).toThrow(/冻结原因/);
  run(s,{type:'market.relation.hold',payload:{id:rel.id,frozen:true,reason:'逾期未付'}},ctx);
  expect(()=>run(s,{type:'market.quotation.save',payload:{input:quoteInput(p)}},ctx)).toThrow(/往来已冻结：逾期未付/);
  expect(()=>run(s,{type:'market.quotation.status',payload:{id:draft,status:'Sent',evidence:'邮件'}},ctx)).toThrow(/往来已冻结/);
  expect(()=>run(s,{type:'market.relation.hold',payload:{id:rel.id,frozen:true,reason:'再次'}},ctx)).toThrow(/已冻结/);
  run(s,{type:'market.relation.hold',payload:{id:rel.id,frozen:false,reason:'已回款'}},ctx);run(s,{type:'market.quotation.status',payload:{id:draft,status:'Sent',evidence:'邮件'}},ctx);
  const after=s.market.relations.find(r=>r.id===rel.id)!;expect(after.hold).toBeNull();expect(after.holdHistory!.map(h=>h.action+h.reason)).toEqual(['freeze逾期未付','release已回款']);});
 it('mar32: links from the supplier side and splits a wrong merge back out',()=>{const {ctx,s}=setup();
  const sid=run(s,{type:'market.supplier.save',payload:{input:{code:'S10',name:'反向贸易行',type:'面料贸易',country:'中国',address:'绍兴',capabilities:'现货',capacity:1,capacityUnit:'米/月',leadDays:3,fileIds:[],note:''}}},ctx).id!;
  const supRel=s.market.relations.find(r=>r.supplierId===sid)!;
  run(s,{type:'market.relation.linkCustomer',payload:{id:supRel.id,customerId:'c'}},ctx);
  const merged=s.market.relations.find(r=>r.customerId==='c')!;
  expect(merged.supplierId).toBe(sid);expect(s.market.relations.some(r=>r.id===supRel.id)).toBe(false);
  expect(()=>run(s,{type:'market.relation.unlinkSupplier',payload:{id:merged.id,reason:''}},ctx)).toThrow(/撤销原因/);
  const split=run(s,{type:'market.relation.unlinkSupplier',payload:{id:merged.id,reason:'误合并，同名不同公司'}},ctx).id!;
  expect(s.market.relations.find(r=>r.id===merged.id)).toMatchObject({customerId:'c',supplierId:''});
  expect(s.market.relations.find(r=>r.id===merged.id)!.aliases).not.toContain('反向贸易行');
  expect(s.market.relations.find(r=>r.id===split)).toMatchObject({supplierId:sid,customerId:'',category:'Supplier',name:'反向贸易行'});
  expect(()=>run(s,{type:'market.relation.unlinkSupplier',payload:{id:merged.id,reason:'再次'}},ctx)).toThrow(/没有同时关联/);
 });
 it('mar56: several suppliers per archive with price history kept across product edits',()=>{const {ctx,s}=setup();
  const pid=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;
  const a=run(s,{type:'market.supplier.save',payload:{input:{code:'SA',name:'甲工厂',type:'面料工厂',country:'中国',address:'绍兴',capabilities:'',capacity:1,capacityUnit:'米/月',leadDays:3}}},ctx).id!;
  const b=run(s,{type:'market.supplier.save',payload:{input:{code:'SB',name:'乙工厂',type:'面料工厂',country:'中国',address:'嘉兴',capabilities:'',capacity:1,capacityUnit:'米/月',leadDays:3}}},ctx).id!;
  run(s,{type:'market.product.source.save',payload:{productId:pid,supplierId:a,price:'20',currency:'cny',moq:'500',leadDays:15}},ctx);
  run(s,{type:'market.product.source.save',payload:{productId:pid,supplierId:b,price:'21.5',currency:'CNY'}},ctx);
  run(s,{type:'market.product.source.save',payload:{productId:pid,supplierId:a,price:'19',currency:'CNY',note:'年度议价'}},ctx);
  expect(()=>run(s,{type:'market.product.source.save',payload:{productId:pid,supplierId:a,price:'0',currency:'CNY'}},ctx)).toThrow(/大于零/);
  const p=()=>s.market.products.find(x=>x.id===pid)!;
  expect(p().sources!.map(x=>[x.supplierId,x.price])).toEqual([[a,'19'],[b,'21.5']]);
  expect(p().priceHistory!.map(h=>h.from+'→'+h.to)).toEqual(['→20 CNY','→21.5 CNY','20 CNY→19 CNY']);
  run(s,{type:'market.product.save',payload:{id:pid,input:{...productInput,name:'改名'} as any}},ctx);
  expect(p().sources).toHaveLength(2);expect(p().priceHistory).toHaveLength(3);
  run(s,{type:'market.product.source.remove',payload:{productId:pid,supplierId:b,reason:'停产'}},ctx);
  expect(p().sources!.map(x=>x.supplierId)).toEqual([a]);
 });
 it('links an existing supplier identity into a customer relation, keeping both contact sets separate',()=>{const {ctx,s}=setup();
  const sid=run(s,{type:'market.supplier.save',payload:{input:{code:'S9',name:'某贸易行',type:'面料贸易',country:'中国',address:'绍兴',capabilities:'现货',capacity:1,capacityUnit:'米/月',leadDays:3,fileIds:[],note:''}}},ctx).id!;
  run(s,{type:'market.contact.save',payload:{kind:'supplier',parentId:sid,name:'供方联系人',role:'',email:'',phone:'',primary:true}},ctx);
  const rid=run(s,{type:'market.relation.save',payload:{input:{name:'',category:'Customer',customerId:'c',supplierId:'',country:'',address:'',aliases:[],fileIds:[],note:''}}},ctx).id!;
  const before=s.market.relations.length;run(s,{type:'market.relation.linkSupplier',payload:{id:rid,supplierId:sid}},ctx);
  expect(s.market.relations.length).toBe(before-1);const r=s.market.relations.find(x=>x.id===rid)!;expect(r).toMatchObject({customerId:'c',supplierId:sid,category:'Customer'});expect(r.aliases).toContain('某贸易行');
  expect(()=>run(s,{type:'market.relation.linkSupplier',payload:{id:rid,supplierId:sid}},ctx)).toThrow(/已关联供应商身份/);
  run(s,{type:'market.supplier.save',payload:{id:sid,input:{code:'S9',name:'某贸易行二',type:'面料贸易',country:'中国',address:'绍兴',capabilities:'现货',capacity:1,capacityUnit:'米/月',leadDays:3,fileIds:[],note:''}}},ctx);
  run(s,{type:'market.contact.save',payload:{kind:'supplier',parentId:sid,name:'供方二',role:'',email:'',phone:'',primary:false}},ctx);
  const linked=s.market.relations.find(x=>x.id===rid)!;expect(linked.name).toBe(s.customers.find(c=>c.id==='c')!.name);expect(linked.contacts.map(c=>c.name)).not.toContain('供方二');
  expect(s.market.suppliers.find(x=>x.id===sid)!.contacts.map(c=>c.name)).toEqual(['供方联系人','供方二']);
  run(s,{type:'market.relation.save',payload:{id:rid,input:{name:'',category:'Customer',customerId:'c',supplierId:'',country:'',address:'',aliases:['别名'],fileIds:[],note:''}}},ctx);expect(s.market.relations.find(x=>x.id===rid)!.supplierId).toBe(sid);});
});
describe('market action audit regressions',()=>{
 it('synchronizes CRM names and the same contact identity in relations',()=>{
  const {ctx,s}=setup();const c=run(s,{type:'market.contact.save',payload:{kind:'customer',parentId:'c',name:'采购主管',role:'采购',email:'buyer@example.com',phone:'123',primary:true}},ctx);const r=s.market.relations.find(r=>r.customerId==='c')!;
  expect(r.contacts[0].id).toBe(c.contactId);expect(s.contacts[0].id).toBe(c.contactId);
  run(s,{type:'market.customer.update',payload:{id:'c',patch:{name:'更名客户',city:'杭州'}}},ctx);expect(r.name).toBe('更名客户');expect(r.address).toBe('杭州');
  run(s,{type:'market.contact.save',payload:{kind:'relation',parentId:r.id,id:String(c.contactId),name:'采购主管',role:'总监',email:'new@example.com',phone:'456',primary:true}},ctx);expect(s.contacts[0]).toMatchObject({customerId:'c',role:'总监',email:'new@example.com'});
  run(s,{type:'market.contact.delete',payload:{kind:'customer',parentId:'c',id:String(c.contactId)}},ctx);expect(s.contacts).toEqual([]);expect(r.contacts).toEqual([]);
 });
 it('requires reapproval after a rejection and preserves the previous submitted facts',()=>{
  const {ctx,s}=setup();const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!,input=quoteInput(p);input.lines[0].price='1.00';const id=run(s,{type:'market.quotation.save',payload:{input}},ctx).id!;
  run(s,{type:'market.quotation.submit',payload:{id}},ctx);const old=s.market.quotations[0].approval!.id;run(s,{type:'market.quotation.decide',payload:{id,decision:'rejected',note:'请修改'}},{...ctx,actorId:'leader'});
  expect(()=>run(s,{type:'market.quotation.status',payload:{id,status:'Sent',evidence:'绕过'}},ctx)).toThrow(/审批/);
  input.lines[0].price='2.00';run(s,{type:'market.quotation.save',payload:{id,input}},ctx);expect(s.market.quotations[0].approvalHistory?.[0].id).toBe(old);expect(s.market.quotations[0].approvalHistory?.[0].details.some(d=>d.value.includes('1.00'))).toBe(true);
  expect(()=>run(s,{type:'market.quotation.status',payload:{id,status:'Sent',evidence:'仍未重审'}},ctx)).toThrow(/审批/);
  run(s,{type:'market.quotation.submit',payload:{id}},ctx);run(s,{type:'market.quotation.decide',payload:{id,decision:'approved',note:'新版已核对'}},{...ctx,actorId:'leader'});run(s,{type:'market.quotation.status',payload:{id,status:'Sent',evidence:'新版交付'}},ctx);expect(getMarketReviews(s).map(r=>r.status)).toEqual(['rejected','approved']);expect(getMarketReviews(s).map(r=>r.roundNumber)).toEqual([1,2]);
 });
 it('rejects quoting a customer-owned development (or its product) to another customer at save time',()=>{
  const {ctx,s}=setup(),demo=createMistState(ctx);s.devs=demo.devs;s.versions=demo.versions;const v=s.versions.find(v=>v.qc?.result==='pass')!,dev=s.devs.find(d=>d.id===v.devId)!;
  dev.customerId='someone-else';dev.customer='Cedar & Crown';
  const p=run(s,{type:'market.product.fromVersion',payload:{devId:v.devId,versionId:v.id,sku:'VER-X'}},ctx).id!,unit=s.market.products.find(x=>x.id===p)!.unit,base=quoteInput(p);
  const input={...base,lines:base.lines.map(l=>({...l,unit}))};
  expect(()=>run(s,{type:'market.quotation.save',payload:{input}},ctx)).toThrow(/属于 Cedar & Crown，不能报给本报价客户/);
  expect(s.market.quotations).toHaveLength(0);
  dev.customerId='c';
  expect(run(s,{type:'market.quotation.save',payload:{input}},ctx).id).toBeTruthy();
 });
 it('takes product version provenance from the archive and rejects the wrong order family',()=>{
  const {ctx,s}=setup(),demo=createMistState(ctx);s.devs=demo.devs;s.versions=demo.versions;const v=s.versions.find(v=>v.qc?.result==='pass')!;
  s.devs.find(d=>d.id===v.devId)!.customerId='c'; // 客户专属开发案只能报给该客户
  const p=run(s,{type:'market.product.fromVersion',payload:{devId:v.devId,versionId:v.id,sku:'VER-1'}},ctx).id!,base=quoteInput(p),id=run(s,{type:'market.quotation.save',payload:{input:{...base,lines:base.lines.map(l=>({...l,unit:s.market.products.find(x=>x.id===p)!.unit}))}}},ctx).id!;
  expect(s.market.quotations[0].lines[0]).toMatchObject({sourceDevId:v.devId,sourceVersionId:v.id});
  run(s,{type:'market.quotation.submit',payload:{id}},ctx);run(s,{type:'market.quotation.decide',payload:{id,decision:'approved',note:'已核对'}},{...ctx,actorId:'leader'});run(s,{type:'market.quotation.status',payload:{id,status:'Sent',evidence:'已交付'}},ctx);run(s,{type:'market.quotation.status',payload:{id,status:'Accepted',evidence:'已接受'}},ctx);
  expect(()=>run(s,{type:'market.quotation.convert',payload:{id,type:'fabric',due:'2026-12-01',ownerId:'sales'}},ctx)).toThrow(/类型与报价来源/);
  expect(()=>run(s,{type:'market.quotation.convert',payload:{id,type:'garment',due:'2026-12-01',ownerId:'sales'}},ctx)).toThrow(/尚无需求方确认|尚未获得需求方认可/);
  v.confirmations=[{id:'cf',result:'approved',confirmer:'客户',organization:'',confirmedAt:ctx.now,basis:'邮件',originalText:'',recordedAt:ctx.now,recordedBy:'业务员'}];
  const order=run(s,{type:'market.quotation.convert',payload:{id,type:'garment',due:'2026-12-01',ownerId:'sales'}},ctx);expect(s.orderLines.find(l=>l.orderId===order.orderId)).toMatchObject({sourceVersionId:v.id,sourceDevId:v.devId});
 });
 it('does not rebind a linked customer relation to a different customer',()=>{
  const {ctx,s}=setup();run(s,{type:'market.contact.save',payload:{kind:'customer',parentId:'c',name:'采购',role:'',email:'',phone:'',primary:true}},ctx);const r=s.market.relations[0];s.customers.push({...s.customers[0],id:'other',code:'OTHER'});
  expect(()=>run(s,{type:'market.relation.save',payload:{id:r.id,input:{...r,customerId:'other'}}},ctx)).toThrow(/不可改绑/);expect(r.customerId).toBe('c');
 });
});

describe('prepared marketing material snapshots',()=>{
 it('clears the previous snapshot on returning a prepared lookbook to draft',()=>{const {ctx,s}=setup(),p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!,id=run(s,{type:'market.lookbook.save',payload:{input:{name:'画册',customerId:'c',productIds:[p]}}},ctx).id!;run(s,{type:'market.lookbook.status',payload:{id,status:'Prepared'}},ctx);expect(s.market.lookbooks[0].snapshots).toHaveLength(1);run(s,{type:'market.lookbook.status',payload:{id,status:'Draft'}},ctx);expect(s.market.lookbooks[0].snapshots).toEqual([]);expect(s.market.lookbooks[0].preparedAt).toBeNull();});
});

describe('remaining market state guards',()=>{
 it('expires a sent quotation only after its actual validity date',()=>{const {ctx,s}=setup(),p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!,input=quoteInput(p);input.lines[0].price='1';const id=run(s,{type:'market.quotation.save',payload:{input}},ctx).id!;run(s,{type:'market.quotation.status',payload:{id,status:'Sent',evidence:'已线下交付'}},ctx);expect(()=>run(s,{type:'market.quotation.status',payload:{id,status:'Expired',evidence:'尚未到期'}},ctx)).toThrow(/尚未到期/);run(s,{type:'market.quotation.status',payload:{id,status:'Expired',evidence:'实际到期'}},{...ctx,now:'2026-11-02T08:00:00Z'});expect(s.market.quotations[0].status).toBe('Expired');});
 it('keeps a single primary contact while allowing another contact to become primary',()=>{const {ctx,s}=setup();run(s,{type:'market.contact.save',payload:{kind:'customer',parentId:'c',name:'甲',role:'',email:'',phone:'',primary:true}},ctx);run(s,{type:'market.contact.save',payload:{kind:'customer',parentId:'c',name:'乙',role:'',email:'',phone:'',primary:true}},ctx);expect(s.market.relations[0].contacts.filter(c=>c.primary).map(c=>c.name)).toEqual(['乙']);expect(s.contacts).toHaveLength(2);});
 it('validates per-category product specs, one customer code per customer and an optional decimal reference price',()=>{const {ctx,s}=setup();const id=run(s,{type:'market.product.save',payload:{input:{...productInput,specs:{weight:'180',width:'148',weave:' 斜纹 ',style:'不属于面料'},customerCodes:[{customerId:'c',code:' CUST-01 '}],refPrice:'2.35'}}},ctx).id!;const p=s.market.products.find(x=>x.id===id)!;expect(p.specs).toEqual({weight:'180',width:'148',weave:'斜纹'});expect(p.customerCodes).toEqual([{customerId:'c',code:'CUST-01'}]);expect(p.refPrice).toBe('2.35');
  const before=JSON.stringify(s.market);for(const patch of [{specs:{weight:'约180'}},{customerCodes:[{customerId:'ghost',code:'X'}]},{customerCodes:[{customerId:'c',code:'A'},{customerId:'c',code:'B'}]},{customerCodes:[{customerId:'c',code:''}]},{refPrice:'abc'}])expect(()=>run(s,{type:'market.product.save',payload:{id,input:{...productInput,...patch}}},ctx)).toThrow();expect(JSON.stringify(s.market)).toBe(before);
  run(s,{type:'market.product.save',payload:{id,input:{...productInput,name:'改名'}}},ctx);const kept=s.market.products.find(x=>x.id===id)!;expect(kept.customerCodes).toEqual([{customerId:'c',code:'CUST-01'}]);expect(kept.refPrice).toBe('2.35');expect(kept.specs).toEqual({weight:'180',width:'148',weave:'斜纹'});
  run(s,{type:'market.product.save',payload:{id,input:{...productInput,category:'trimming'}}},ctx);expect(s.market.products.find(x=>x.id===id)!.specs).toBeUndefined();});
});

it.each([true,false])('requires relation administration for hold mutation (frozen=%s)',frozen=>{expect(marketCommandPermission({type:'market.relation.hold',payload:{id:'relation',frozen,reason:'真实业务依据'}})).toBe('relations:admin');expect(marketCommandPermission({type:'market.relation.save',payload:{input:{}}} as any)).toBe('relations:write');});

it('generates supplier codes and accepts only name and type while preserving existing codes',()=>{
 const {ctx,s}=setup();
 const create=(name:string)=>run(s,{type:'market.supplier.save',payload:{input:{name,type:'成衣加工'}}},ctx).id!;
 const first=create('第一加工厂'),second=create('第二加工厂');
 const a=s.market.suppliers.find(x=>x.id===first)!,b=s.market.suppliers.find(x=>x.id===second)!;
 expect(a.code).toBe('SUP-0001');expect(b.code).toBe('SUP-0002');
 expect(a).toMatchObject({country:'',address:'',capabilities:'',capacity:0,capacityUnit:'',leadDays:0});
 run(s,{type:'market.supplier.save',payload:{id:first,input:{name:'第一加工厂改名',type:'成衣加工'}}},ctx);
 expect(s.market.suppliers.find(x=>x.id===first)!.code).toBe(a.code);
 expect(s.market.relations.find(x=>x.supplierId===first)?.name).toBe('第一加工厂改名');
});
it('skips occupied automatic supplier codes and still rejects missing identity or invalid supplied numbers',()=>{
 const {ctx,s}=setup();
 run(s,{type:'market.supplier.save',payload:{input:{name:'导入加工厂',type:'成衣加工',code:'SUP-0002'}}},ctx);
 const id=run(s,{type:'market.supplier.save',payload:{input:{name:'新加工厂',type:'成衣加工'}}},ctx).id!;
 expect(s.market.suppliers.find(x=>x.id===id)!.code).not.toBe('SUP-0002');
 for(const input of [{name:'',type:'成衣加工'},{name:'新厂',type:''},{name:'新厂',type:'成衣加工',capacity:-1},{name:'新厂',type:'成衣加工',leadDays:Number.NaN}]){
  const before=s.market.suppliers.length;expect(()=>run(s,{type:'market.supplier.save',payload:{input}},ctx)).toThrow();expect(s.market.suppliers).toHaveLength(before);
 }
});

describe('fin40 compliance screening',()=>{
 it('records a screening on a relation and raises a due re-check and a hit as risk signals',async()=>{
  const {riskSignals}=await import('./mistRisk');const {ctx,s}=setup();run(s,{type:'market.customer.create',payload:{input:{name:'筛查客户',country:'US',city:'',industry:'',ownerId:'sales',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:''}}} as never,ctx);const r=s.market.relations.find(x=>x.name==='筛查客户')!;
  expect(()=>run(s,{type:'market.relation.screening',payload:{id:r.id,kind:'sanctions',result:'clear',basis:'OFAC SDN',screenedOn:'2026-10-01',nextReview:'2026-09-01'}},ctx)).toThrow(/晚于/);
  run(s,{type:'market.relation.screening',payload:{id:r.id,kind:'sanctions',result:'clear',basis:'OFAC SDN 无命中',screenedOn:'2026-10-01',nextReview:'2026-10-10'}},ctx);
  expect(riskSignals(s,'2026-10-12').some(x=>x.key===`screening-due:${r.id}:sanctions`)).toBe(true);
  run(s,{type:'market.relation.screening',payload:{id:r.id,kind:'export_control',result:'hit',basis:'实体清单疑似同名',screenedOn:'2026-10-12',nextReview:'2027-10-12'}},ctx);
  expect(riskSignals(s,'2026-10-12').find(x=>x.key===`screening-hit:${r.id}:export_control`)).toMatchObject({level:'critical',type:'compliance'});
 });
});

describe('market history and lookbook specifications',()=>{
 it('records business actions rather than raw status commands',()=>{
  const {s,ctx}=setup();const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;
  expect(s.events[0].text).toBe('创建产品档案');
  for(const status of ['archived','active'] as const){run(s,{type:'market.product.status',payload:{id:p,status}},ctx);expect(s.events[0].text).toBe((status==='archived'?'归档':'恢复')+'产品档案 P1');}
  const id=run(s,{type:'market.campaign.save',payload:{input:{name:'展品推广',type:'catalog',seasonId:'',showId:'',startDate:'2026-10-01',endDate:'2026-10-30',target:'新客户',budget:'100',actualCost:'10',currency:'USD',owner:'业务员',productIds:[]}}},ctx).id!;
  for(const [status,text] of [['Active','活动 策划中 → 进行中'],['Paused','暂停活动'],['Active','恢复活动'],['Completed','活动 进行中 → 已完成']] as const){run(s,{type:'market.campaign.status',payload:{id,status}},ctx);expect(s.events[0].text).toBe(text);}
  expect(s.events.every(e=>!e.text.startsWith('market.'))).toBe(true);
 });
 it('freezes all structured fields for export and keeps an explicit specification authoritative',()=>{
  const {s,ctx}=setup();const ids=[run(s,{type:'market.product.save',payload:{input:{...productInput,specification:'',color:'藏青',customerCodes:[{customerId:'c',code:'C-01'}],specs:{weight:'240',width:'150',weave:'斜纹',yarn:'32S',finish:'磨毛'}}}},ctx).id!,run(s,{type:'market.product.save',payload:{input:{...productInput,sku:'P2',specification:'客户签认规格',specs:{weight:'240'}}}},ctx).id!];
  (s.files as any[]).push({id:'doc',name:'a.pdf',mimeType:'application/pdf',size:1,storageKey:'k1',createdAt:''},{id:'img',name:'a.png',mimeType:'image/png',size:1,storageKey:'k2',createdAt:''});s.market.products.find(p=>p.id===ids[0])!.fileIds=['doc','img'];
  const id=run(s,{type:'market.lookbook.save',payload:{input:{name:'画册',customerId:'c',productIds:ids}}},ctx).id!;
  run(s,{type:'market.lookbook.status',payload:{id,status:'Prepared'}},ctx);
  const snapshots=s.market.lookbooks[0].snapshots;
  expect(snapshots[0]).toMatchObject({specification:'克重 240 g/m² · 门幅 150 cm · 组织 斜纹 · 纱支 / 原料 32S · 后整理 磨毛',composition:'棉',color:'藏青',customerCode:'C-01'});expect(snapshots[1].customerCode).toBeUndefined();expect(snapshots[0].imageFileId).toBe('img');expect(snapshots[1].imageFileId).toBeUndefined();
  expect(snapshots[1].specification).toBe('客户签认规格');expect(s.events[0].text).toBe('准备画册');
  s.market.products.find(p=>p.id===ids[0])!.specs!.finish='防泼水';expect(snapshots[0].specification).toContain('磨毛');
 });
 it('blocks cancelled dev quotes and handles revision voiding / Accepted lock safely',()=>{
  const {s,ctx}=setup(),p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;
  const base=quoteInput(p);base.lines[0].price='12';
  const q1=run(s,{type:'market.quotation.save',payload:{input:base}},ctx).id!;
  // 1) 已接受未转单的报价建立修订版后，原版待转条目自动标为 skipped 防双转单；作废修订版后恢复原版条目并可再建 V3
  run(s,{type:'market.quotation.status',payload:{id:q1,status:'Sent',evidence:'发客户'}},ctx);
  run(s,{type:'market.quotation.status',payload:{id:q1,status:'Accepted',evidence:'客户先口头确认'}},ctx);
  const q2=run(s,{type:'market.quotation.save',payload:{input:{...base,previousId:q1,lines:[{...base.lines[0],price:'12.5'}]}}},ctx).id!;
  expect(s.market.quotations.find(x=>x.id===q1)!.lines[0].skipped?.reason).toContain('转入新版本');
  run(s,{type:'market.quotation.void',payload:{id:q2,reason:'客户改回原价'}},ctx);
  expect(s.market.quotations.find(x=>x.id===q1)!.lines[0].skipped).toBeUndefined();
  const q3=run(s,{type:'market.quotation.save',payload:{input:{...base,previousId:q1,lines:[{...base.lines[0],price:'12.2'}]}}},ctx).id!;
  expect(s.market.quotations.find(x=>x.id===q3)!.code).toMatch(/-V3$/);
  // 3) 已取消开发案不能再报价
  s.devs.push({id:'dev-cancel',code:'DV-C',name:'取消款',style:'DC-1',customerId:'c',customer:'客户',season:'AW26',stage:0,state:'已取消',tone:'neutral',owner:'业务员',due:'2026-11-01',img:'coat',values:{initiator:'customer',requestType:'replicate',name:'取消款',customer:'c',style:'DC-1',season:'AW26',category:'大衣',kind:'new',fabric:'棉',color:'黑',target:'',sizeBase:'M',goal:'',factories:[],due:'2026-11-01',collaborators:[],sampleQuantity:1},currentVersionId:'ver-cancel',versionIds:['ver-cancel'],fileIds:[],updatedAt:ctx.now,closure:{id:'cl-1',kind:'cancelled',at:ctx.now,by:'业务员',reason:'取消'}} as never);
  s.versions.push({id:'ver-cancel',devId:'dev-cancel',label:'R1-A-1',factoryId:'f1',factory:'A厂',sample:'S1',sampleQuantity:1,size:'M',fabric:'棉',img:'coat',fileIds:[],returnedAt:ctx.now,qc:{result:'pass',reviewer:'QC',reviewedAt:ctx.now,report:'Q1',opinion:'ok',measurements:[]},confirmations:[],archivedAt:null,note:''} as never);
  expect(()=>run(s,{type:'market.quotation.save',payload:{input:{...base,lines:[{productId:'',sourceDevId:'dev-cancel',sourceVersionId:'ver-cancel',name:'取消款',style:'DC-1',specification:'',qty:'10',unit:'件',price:'20',cost:'10'}]}} as never},ctx)).toThrow(/已取消/);
 });
 it('requires marketing:write extra permission for market.lead.convertToCrm',()=>{
  expect(marketCommandExtraPermissions({type:'market.lead.convertToCrm',payload:{id:'lead-1'}} as MarketCommand)).toEqual(['marketing:write']);
 });
});

describe('Wave 27 Track 1: 关系归档全链应收/索样/未结应付门禁',()=>{
 it('blocks archiving a customer with opening/dev/sample unpaid or pending-finance invoices or open sampleRequests, and allows after cleared',async()=>{
  const {relationBusiness}=await import('./mistRelationBusiness');
  const {s,ctx}=setup();
  run(s,{type:'market.contact.save',payload:{kind:'customer',parentId:'c',name:'采购',role:'',email:'',phone:'',primary:true}},ctx);
  const rel=s.market.relations.find(r=>r.customerId==='c')!;

  // 1) 期初未收应收（无 orderId）拦截归档
  s.invoices.push({id:'inv-open-1',code:'OPEN-1',orderId:'',order:'期初',customerId:'c',customer:'客户',due:'2026-11-01',amount:320,open:320,currency:'USD',financeStatus:'confirmed',opening:{originalAmount:320,note:'期初',registeredAt:ctx.now,registeredBy:'财务'}} as never);
  expect(relationBusiness(s,rel)).toMatchObject({receivable:[['USD',320]],total:1});
  expect(()=>run(s,{type:'market.relation.status',payload:{id:rel.id,status:'archived'}},ctx)).toThrow(/未收\/待确认发票 1/);
  s.invoices[0].open=0;

  // 2) 开发费待财务确认发票（无 orderId，仅通过 devId 归属客户，open 为 0、financeStatus 为 pending）拦截归档
  s.devs.push({id:'dev-ar-1',code:'DV-1',customerId:'c',customer:'客户'} as never);
  s.invoices.push({id:'inv-dev-1',code:'DI-1',orderId:'',order:'DV-1',devId:'dev-ar-1',customer:'客户',due:'2026-11-10',amount:180,open:0,currency:'EUR',financeStatus:'pending'} as never);
  expect(relationBusiness(s,rel)).toMatchObject({receivable:[['EUR',180]],total:1});
  expect(()=>run(s,{type:'market.relation.status',payload:{id:rel.id,status:'archived'}},ctx)).toThrow(/未收\/待确认发票 1/);
  s.invoices[1].financeStatus='rejected';s.invoices[1].voidedAt=ctx.now;

  // 3) 索样费待确认发票（sampleRequestId）拦截归档
  s.sampleRequests=[{id:'sr-1',code:'SR-1',customerId:'c',customer:'客户',description:'面料样',quantity:2,unit:'米',recipient:'客户',address:'地址',neededBy:'2026-10-20',note:'',state:'sent',requesterId:'sales',requester:'业务员',createdAt:ctx.now,shipments:[]}] as never;
  s.invoices.push({id:'inv-sr-1',code:'SF-1',orderId:'',order:'SR-1',sampleRequestId:'sr-1',customerId:'c',customer:'客户',due:'2026-11-15',amount:45,open:0,currency:'USD',financeStatus:'pending'} as never);
  expect(relationBusiness(s,rel)).toMatchObject({receivable:[['USD',45]],total:1});
  expect(()=>run(s,{type:'market.relation.status',payload:{id:rel.id,status:'archived'}},ctx)).toThrow(/未收\/待确认发票 1/);
  s.invoices[2].financeStatus='confirmed';s.invoices[2].open=0;

  // 4) 未寄出/处理中的索样申请（state === 'open'）拦截归档
  s.sampleRequests.push({id:'sr-open',code:'SR-2',customerId:'c',customer:'客户',description:'大货样',quantity:1,unit:'件',recipient:'客户',address:'地址',neededBy:'2026-10-25',note:'',state:'open',requesterId:'sales',requester:'业务员',createdAt:ctx.now,shipments:[]} as never);
  expect(relationBusiness(s,rel).sampleRequests.map(x=>x.id)).toEqual(['sr-open']);
  expect(()=>run(s,{type:'market.relation.status',payload:{id:rel.id,status:'archived'}},ctx)).toThrow(/待处理索样 1/);

  // 5) 索样取消后全部在手业务清零，允许归档
  s.sampleRequests[1].state='cancelled';
  expect(relationBusiness(s,rel).total).toBe(0);
  run(s,{type:'market.relation.status',payload:{id:rel.id,status:'archived'}},ctx);
  expect(rel.status).toBe('archived');
 });

 it('blocks archiving a supplier with unpaid or held payable bills and allows after paid or voided',async()=>{
  const {relationBusiness}=await import('./mistRelationBusiness');
  const {s,ctx}=setup();
  const supId=run(s,{type:'market.supplier.save',payload:{input:{name:'华纺染整',type:'面料工厂'}}},ctx).id!;
  const rel=s.market.relations.find(r=>r.supplierId===supId)!;

  // 1) 未结清应付票据（含期初应付，无采购单）拦截归档
  s.payables.bills.push({id:'bill-open',code:'AP-1',supplierId:supId,supplier:'华纺染整',invoiceNo:'INV-S1',invoiceDate:'2026-10-01',currency:'CNY',amount:5000,taxAmount:0,taxRate:'',lines:[],terms:[],due:'2026-11-01',dueBasis:'月结',fileIds:[],note:'',state:'open',registeredAt:ctx.now,registeredBy:'财务',opening:{originalAmount:5000}} as never);
  expect(relationBusiness(s,rel).payableBills.map(b=>b.id)).toEqual(['bill-open']);
  expect(()=>run(s,{type:'market.relation.status',payload:{id:rel.id,status:'archived'}},ctx)).toThrow(/未结\/暂挂应付票据 1/);

  // 2) 全额付款核销后，不再阻塞（即使 bill.state 仍为 'open'）
  s.payables.allocations.push({id:'alloc-1',supplierPaymentId:'spay-1',billId:'bill-open',amount:5000,currency:'CNY',at:ctx.now,actor:'财务'} as never);
  expect(relationBusiness(s,rel).payableBills).toEqual([]);

  // 3) 暂挂待关联结算票据（awaitingSettlement: true）拦截归档
  s.payables.bills.push({id:'bill-held',code:'AP-2',supplierId:supId,supplier:'华纺染整',invoiceNo:'INV-S2',invoiceDate:'2026-10-05',currency:'CNY',amount:1200,taxAmount:0,taxRate:'',lines:[{purchaseId:'po-x',purchaseCode:'PO-X',kind:'material',amount:1200,awaitingSettlement:true}],terms:[],due:'2026-11-05',dueBasis:'月结',fileIds:[],note:'',state:'open',registeredAt:ctx.now,registeredBy:'财务'} as never);
  expect(relationBusiness(s,rel).payableBills.map(b=>b.id)).toEqual(['bill-held']);
  expect(()=>run(s,{type:'market.relation.status',payload:{id:rel.id,status:'archived'}},ctx)).toThrow(/未结\/暂挂应付票据 1/);

  // 4) 暂挂票据作废后允许归档
  s.payables.bills[1].state='void';
  expect(relationBusiness(s,rel).total).toBe(0);
  run(s,{type:'market.relation.status',payload:{id:rel.id,status:'archived'}},ctx);
  expect(rel.status).toBe('archived');
 });
});

describe('Wave 29 Track 2: 季节复盘权限门禁（P0-1）',()=>{
 it('requires seasons:write + reports:admin + orders:read for market.season.review and blocks read-only finance/admin or ordinary sales',()=>{
  expect(marketCommandPermission({type:'market.season.review',payload:{id:'s1'}})).toBe('seasons:write');
  expect(marketCommandExtraPermissions({type:'market.season.review'})).toEqual(['reports:admin','orders:read']);
  expect(marketCommandPermission({type:'market.season.save',payload:{input:{}}} as any)).toBe('seasons:write');
  expect(marketCommandPermission({type:'market.season.void',payload:{kind:'season',id:'s1',reason:'错录'}})).toBe('seasons:write');

  const {ctx,s}=setup();
  const id=run(s,{type:'market.season.save',payload:{input:{code:'AW26',name:'秋冬',startDate:'2026-01-01',endDate:'2026-12-31',status:'Active',milestones:[]}}},ctx).id!;
  s.orders.push({id:'o-rev',code:'SO-1',season:'AW26',currency:'USD',amount:88000} as never);

  // 缺任一项权限（普通业务员缺 reports:admin、财务/只读管理员缺 seasons:write、或缺少 orders:read）均 403 拒绝且不写入 review
  const before=structuredClone(s);
  const insufficientScopes=[
   ['seasons:write'],
   ['seasons:write','orders:read'],
   ['seasons:write','reports:admin'],
   ['reports:admin','orders:read'], // 财务 / 只读管理员：对季节档案只读，不可横向写入
  ];
  for(const scopes of insufficientScopes){
   expect(()=>run(s,{type:'market.season.review',payload:{id}},{...ctx,can:scope=>scopes.includes(scope)})).toThrow(/报表管理与订单查看权限/);
  }
  expect(()=>run(s,{type:'market.season.review',payload:{id}},{...ctx,can:undefined})).toThrow(expect.objectContaining({code:'FORBIDDEN',status:403}));
  expect(s).toEqual(before);

  // 同时持有 seasons:write + reports:admin + orders:read 时允许生成季节复盘快照
  run(s,{type:'market.season.review',payload:{id}},{...ctx,can:scope=>['seasons:write','reports:admin','orders:read'].includes(scope)});
  expect(s.market.seasons[0].review).toMatchObject({orderCount:1,amounts:[{currency:'USD',amount:'88000.00'}]});
 });
});

describe('Wave 65-Fix-B P2-8: customer creditLimit optionality and finiteness alignment',()=>{
 it('defaults omitted creditLimit to 0 on create and rejects non-finite/negative values on both create and update',()=>{
  const {ctx,s}=setup();
  const baseInput={name:'测试客户甲',country:'CN',city:'',industry:'',ownerId:'sales',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',since:''};
  const created=run(s,{type:'market.customer.create',payload:{input:baseInput}},ctx);
  expect(s.customers.find(c=>c.id===created.customerId)?.creditLimit).toBe(0);
  for(const bad of [Number.NaN,Number.POSITIVE_INFINITY,Number.NEGATIVE_INFINITY,-1,0.001,'100' as any]){
   const before=structuredClone(s);
   expect(()=>run(s,{type:'market.customer.create',payload:{input:{...baseInput,name:'非法客户',creditLimit:bad}}},ctx)).toThrow(/信用额度|金额/);
   expect(()=>run(s,{type:'market.customer.update',payload:{id:created.customerId!,patch:{creditLimit:bad}}},ctx)).toThrow(/信用额度|金额/);
   expect(s).toEqual(before);
  }
 });
});

describe('Wave 80-Fix-B: prototype-key guard and exact BigInt conversion totals',()=>{
 it('rejects prototype keys in market.attachment.set permission and command handler',()=>{
  const {ctx,s}=setup();
  for(const kind of ['constructor','toString','__proto__','valueOf']){
   expect(()=>marketCommandPermission({type:'market.attachment.set',payload:{kind:kind as any,id:'x',fileIds:[]}})).toThrow(/附件对象类型无效/);
   expect(()=>run(s,{type:'market.attachment.set',payload:{kind:kind as any,id:'x',fileIds:[]}},ctx)).toThrow(/附件对象类型无效/);
  }
 });
 it('sums converted order.qty with exact 4-decimal BigInt and rejects order.amount exceeding 12-digit bounds',()=>{
  const {ctx,s}=setup();
  const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;
  const qLines=['0.1','0.2','0.3'].map((qty,i)=>({productId:p,sourceDevId:'',sourceVersionId:'',name:`面料${i+1}`,style:`P-${i+1}`,specification:'150cm',qty,unit:'米',price:'10.00',cost:'1.00'}));
  const qid=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:qLines}}},ctx).id!;
  run(s,{type:'market.quotation.status',payload:{id:qid,status:'Sent',evidence:'已发'}},ctx);
  run(s,{type:'market.quotation.status',payload:{id:qid,status:'Accepted',evidence:'客户确认'}},ctx);
  const res=run(s,{type:'market.quotation.convert',payload:{id:qid,type:'fabric',due:'2026-12-01',ownerId:'sales'}},ctx);
  expect(s.orders.find(o=>o.id===res.orderId)?.qty).toBe(0.6);
  expect(s.orders.find(o=>o.id===res.orderId)?.amount).toBe(6);

  // 累计金额超过 mistMoneyMinor 12 位整数上限时，convert 须明确拒绝
  const overflowLines=Array.from({length:101},(_,i)=>({id:`ov-${i}`,productId:p,sourceDevId:'',sourceVersionId:'',name:`大额${i+1}`,style:`B${i+1}`,specification:'',qty:'1',unit:'米',price:'9999999999.99',cost:'1.00',amount:'9999999999.99',family:'fabric' as const}));
  s.market.quotations.push({id:'q-overflow',code:'QT-OV',customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',status:'Accepted',lines:overflowLines,total:'9999999999.99',deliveryEvidence:'已发',responseEvidence:'确认',approval:null,convertedOrderId:null,createdAt:ctx.now,updatedAt:ctx.now,fileIds:[],note:''});
  expect(()=>run(s,{type:'market.quotation.convert',payload:{id:'q-overflow',type:'fabric',due:'2026-12-01',ownerId:'sales'}},ctx)).toThrow(/金额/);
 });
});

describe('Wave 80 Red Team B1: market.quotation.convert locks domestic orders to CNY',()=>{
 it('rejects converting non-CNY quotations with tradeScope domestic and allows CNY quotations',()=>{
  const {ctx,s}=setup();
  const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;
  const qLines=[{productId:p,sourceDevId:'',sourceVersionId:'',name:'内销面料',style:'DOM-F1',specification:'150cm',qty:'10',unit:'米',price:'100.00',cost:'50.00'}];
  const usdQid=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'上海仓',paymentTerms:'月结',lines:qLines}}},ctx).id!;
  run(s,{type:'market.quotation.status',payload:{id:usdQid,status:'Sent',evidence:'已发'}},ctx);
  run(s,{type:'market.quotation.status',payload:{id:usdQid,status:'Accepted',evidence:'客户确认'}},ctx);
  expect(()=>run(s,{type:'market.quotation.convert',payload:{id:usdQid,type:'fabric',tradeScope:'domestic',due:'2026-12-01',ownerId:'sales'}},ctx)).toThrow('纯内销订单币种须为人民币（CNY）');

  const cnyProduct=run(s,{type:'market.product.save',payload:{input:{...productInput,sku:'FAB-CNY',currency:'CNY',cost:'50.00'}}},ctx).id!;
  const cnyQid=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'CNY',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'上海仓',paymentTerms:'月结',lines:[{...qLines[0],productId:cnyProduct}]}}},ctx).id!;
  run(s,{type:'market.quotation.status',payload:{id:cnyQid,status:'Sent',evidence:'已发'}},ctx);
  run(s,{type:'market.quotation.status',payload:{id:cnyQid,status:'Accepted',evidence:'客户确认'}},ctx);
  const res=run(s,{type:'market.quotation.convert',payload:{id:cnyQid,type:'fabric',tradeScope:'domestic',due:'2026-12-01',ownerId:'sales'}},ctx);
  const created=s.orders.find(o=>o.id===res.orderId);
  expect(created).toMatchObject({tradeScope:'domestic',currency:'CNY'});
 });
});

describe('Wave 95 B1/S5: lead conversion guard and season review/save hardening',()=>{
 it('blocks direct Converted status on market.lead.transition and market.showLead.transition without side effects',()=>{
  const {ctx,s}=setup();
  const seasonId=run(s,{type:'market.season.save',payload:{input:{code:'SS27',name:'27春夏',startDate:'2027-01-01',endDate:'2027-06-30',status:'Active',milestones:[]}}},ctx).id!;
  const showId=run(s,{type:'market.show.save',payload:{input:{name:'面料展',location:'上海',seasonId,startDate:'2027-03-01',endDate:'2027-03-03',booth:'A1',attendees:'业务员',cost:'0',currency:'USD',status:'Ongoing'}}},ctx).id!;
  const campId=run(s,{type:'market.campaign.save',payload:{input:{name:'新品推广',type:'catalog',seasonId,showId:'',startDate:'2027-01-01',endDate:'2027-03-31',target:'欧洲',budget:'100',actualCost:'0',currency:'USD',owner:'业务员',productIds:[]}}},ctx).id!;
  const campLeadId=run(s,{type:'market.lead.save',payload:{input:{name:'甲',company:'甲公司',email:'',phone:'',demand:'样布',source:'campaign',parentId:campId,customerId:'c',followUpDate:'2027-03-10',estimatedValue:'500',actualValue:'0',currency:'USD'}}},ctx).id!;
  const showLeadId=run(s,{type:'market.showLead.save',payload:{input:{name:'乙',company:'乙公司',email:'',phone:'',demand:'样衣',source:'show',parentId:showId,customerId:'c',followUpDate:'2027-03-10',estimatedValue:'800',actualValue:'0',currency:'USD'}}},ctx).id!;

  const snap=structuredClone({followUps:s.crm.followUps,tasks:s.tasks,events:s.events,leads:s.market.leads});
  const mktOnly={...ctx,can:(scope:string)=>scope==='marketing:write'||scope==='seasons:write'};
  expect(()=>run(s,{type:'market.lead.transition',payload:{id:campLeadId,status:'Converted',customerId:'c',actualValue:'500',note:'越权直转'}},mktOnly)).toThrow(/转入 CRM/);
  expect(()=>run(s,{type:'market.lead.transition',payload:null as any},mktOnly)).toThrow(/操作参数格式无效/);
  expect(()=>run(s,{type:'market.showLead.transition',payload:{id:showLeadId,status:'Converted',customerId:'c',actualValue:'800',note:'越权直转'}},mktOnly)).toThrow(/转入 CRM/);
  expect(()=>applyMistCommand(s,{type:'market.lead.transition',payload:{id:campLeadId,status:'Converted',customerId:'c',actualValue:'500',note:'经统一入口越权直转'}},mktOnly)).toThrow(/转入 CRM/);
  expect(()=>applyMistCommand(s,{type:'market.showLead.transition',payload:{id:showLeadId,status:'Converted',customerId:'c',actualValue:'800',note:'经统一入口越权直转'}},mktOnly)).toThrow(/转入 CRM/);
  expect({followUps:s.crm.followUps,tasks:s.tasks,events:s.events,leads:s.market.leads}).toEqual(snap);

  // 非转化状态仍正常流转
  run(s,{type:'market.lead.transition',payload:{id:campLeadId,status:'Contacted',note:'已联系'}},mktOnly);
  run(s,{type:'market.showLead.transition',payload:{id:showLeadId,status:'Following',note:'跟进中'}},mktOnly);
  expect(s.market.leads.find(l=>l.id===campLeadId)?.status).toBe('Contacted');
  expect(s.market.leads.find(l=>l.id===showLeadId)?.status).toBe('Following');

  // 正常授权的 convertToCrm 路径完整通过
  const converted=applyMistCommand(s,{type:'market.lead.convertToCrm',payload:{id:campLeadId,customerId:'c'}},ctx).state;
  expect(converted.market.leads.find(l=>l.id===campLeadId)?.status).toBe('Converted');
  expect(converted.crm.followUps.some(f=>f.customerId==='c')).toBe(true);
 });

 it('handles empty season fields, float-tail and large BigInt amounts in market.season.review, and enforces milestones <= 50 in market.season.save',()=>{
  const {ctx,s}=setup();
  const baseInput={code:'AW27',name:'27秋冬',startDate:'2027-07-01',endDate:'2027-12-31',status:'Active' as const};
  const okMilestones=Array.from({length:50},(_,i)=>({label:`节点${i+1}`,date:'2027-08-01'}));
  const sid=run(s,{type:'market.season.save',payload:{input:{...baseInput,milestones:okMilestones}}},ctx).id!;
  expect(s.market.seasons.find(x=>x.id===sid)?.milestones).toHaveLength(50);

  expect(()=>run(s,{type:'market.season.save',payload:{id:sid,input:{...baseInput,milestones:[...okMilestones,{label:'超限',date:'2027-08-02'}]}}},ctx)).toThrow(/最多 50 条/);
  expect(()=>run(s,{type:'market.season.save',payload:{id:sid,input:{...baseInput,milestones:[null as any]}}},ctx)).toThrow(/里程碑无效/);
  expect(()=>run(s,{type:'market.season.save',payload:{id:sid,input:{...baseInput,milestones:[[] as any]}}},ctx)).toThrow(/里程碑无效/);

  // 空/undefined season 不抛 TypeError；浮点尾差与超 10 位 / 超 12 位整数金额安全累加
  s.orders.push(
   {id:'o-empty',code:'SO-0',season:undefined as any,currency:'USD',amount:10} as never,
   {id:'o-float-1',code:'SO-1',season:'aw27',currency:'USD',amount:100.123} as never,
   {id:'o-float-2',code:'SO-2',season:'AW27',currency:'USD',amount:0.1} as never,
   {id:'o-float-3',code:'SO-3',season:'AW27',currency:'USD',amount:0.2} as never,
   {id:'o-big-1',code:'SO-4',season:'AW27',currency:'CNY',amount:10000000000.25} as never,
   {id:'o-big-2',code:'SO-5',season:'AW27',currency:'CNY',amount:20000000000.5} as never,
   {id:'o-huge-1',code:'SO-6',season:'AW27',currency:'EUR',amount:999999999999.99} as never,
   {id:'o-huge-2',code:'SO-7',season:'AW27',currency:'EUR',amount:1.01} as never,
  );
  s.devs.push(
   {id:'d-empty',values:{season:undefined as any}} as never,
   {id:'d-match',values:{season:'aw27'}} as never,
  );
  s.market.products.push(
   {id:'p-empty',season:''} as never,
   {id:'p-match',season:'AW27'} as never,
  );
  run(s,{type:'market.season.review',payload:{id:sid}},ctx);
  const review=s.market.seasons.find(x=>x.id===sid)!.review!;
  expect(review.orderCount).toBe(7);
  expect(review.developmentCount).toBe(1);
  expect(review.productCount).toBe(1);
  expect(review.amounts).toEqual([
   {currency:'USD',amount:'100.42'},
   {currency:'CNY',amount:'30000000000.75'},
   {currency:'EUR',amount:'1000000000001.00'},
  ]);
 });
});

describe('W110: null/missing/non-object payload guard for market commands',()=>{
 const expectValidation=(fn:()=>unknown)=>{
  let caught:unknown;
  try{fn();}catch(err){caught=err;}
  expect(caught).toBeInstanceOf(MistCommandError);
  expect(caught).not.toBeInstanceOf(TypeError);
  expect(caught).toMatchObject({code:'VALIDATION',status:422});
 };

 it('rejects undefined, null, array, string, and missing/invalid nested input/patch without mutating state',()=>{
  const {ctx,s}=setup();
  const snap=structuredClone(s);
  const badValues:unknown[]=[undefined,null,[],'bad'];
  const commands=[
   'market.season.save',
   'market.show.save',
   'market.showLead.save',
   'market.trend.save',
   'market.campaign.save',
   'market.customer.create',
   'market.customer.update',
   'market.lead.save',
   'market.lookbook.save',
   'market.product.save',
   'market.quotation.save',
   'market.relation.save',
   'market.supplier.save',
  ] as const;

  for(const type of commands){
   for(const payload of badValues){
    expectValidation(()=>run(s,{type,payload} as unknown as MarketCommand,ctx));
   }
   expectValidation(()=>run(s,{type,payload:{}} as unknown as MarketCommand,ctx));
   const nestedKey=type==='market.customer.update'?'patch':'input';
   for(const nested of badValues){
    expectValidation(()=>run(s,{type,payload:{...(type==='market.customer.update'?{id:'c'}:{}),[nestedKey]:nested}} as unknown as MarketCommand,ctx));
   }
  }

  for(const badLine of badValues){
   expectValidation(()=>run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[badLine]}}} as unknown as MarketCommand,ctx));
  }

  expectValidation(()=>prepareQuotationDocumentSnapshot(s,[] as unknown as {id:unknown;draft:unknown},ctx));
  expectValidation(()=>prepareQuotationDocumentSnapshot(s,null as unknown as {id:unknown;draft:unknown},ctx));

  expect(s).toEqual(snap);
 });
});

describe('Wave 151 BE Pack A regressions (P0-2, P1-6, P2-12)',()=>{
 it('P0-2: re-checks relation hold when editing a draft to a frozen customer and locks customerId for revision drafts',()=>{
  const {s,ctx}=setup();
  const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;
  const frozenCustId=String(run(s,{type:'market.customer.create',payload:{input:{name:'冻结客户',country:'CN',city:'',industry:'',ownerId:'sales',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',since:'2026-01-01'}}},ctx).customerId);
  const frozenRel=s.market.relations.find(r=>r.customerId===frozenCustId)!;
  run(s,{type:'market.relation.hold',payload:{id:frozenRel.id,frozen:true,reason:'风控冻结'}},ctx);

  const otherCustId=String(run(s,{type:'market.customer.create',payload:{input:{name:'正常客户二',country:'CN',city:'',industry:'',ownerId:'sales',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',since:'2026-01-01'}}},ctx).customerId);
  const input=quoteInput(p);
  input.lines[0].cost='0.01';
  const v1=run(s,{type:'market.quotation.save',payload:{input}},ctx).id!;

  // 编辑态将客户更换为已冻结客户必须拦截
  expect(()=>run(s,{type:'market.quotation.save',payload:{id:v1,input:{...input,customerId:frozenCustId}}},ctx)).toThrowError(expect.objectContaining({code:'PRECONDITION',message:expect.stringMatching(/冻结/)}));
  expect(s.market.quotations.find(q=>q.id===v1)!.customerId).toBe('c');

  // 编辑态将普通草稿更换为正常客户二仍允许
  run(s,{type:'market.quotation.save',payload:{id:v1,input:{...input,customerId:otherCustId}}},ctx);
  expect(s.market.quotations.find(q=>q.id===v1)!.customerId).toBe(otherCustId);

  // 切回原客户并发送，再建草稿 V2
  run(s,{type:'market.quotation.save',payload:{id:v1,input:{...input,customerId:'c'}}},ctx);
  run(s,{type:'market.quotation.status',payload:{id:v1,status:'Sent',evidence:'已发客户'}},ctx);
  const v2=run(s,{type:'market.quotation.save',payload:{input:{...input,previousId:v1}}},ctx).id!;

  // 编辑态草稿 V2 禁止更换 customerId（无论目标是否冻结，统一抛出 VALIDATION）
  for(const targetCustomerId of [otherCustId,frozenCustId]){
   expect(()=>run(s,{type:'market.quotation.save',payload:{id:v2,input:{...input,customerId:targetCustomerId}}},ctx)).toThrowError(expect.objectContaining({code:'VALIDATION',message:'新版本须沿用原报价客户'}));
  }
  expect(s.market.quotations.find(q=>q.id===v2)!.customerId).toBe('c');
 });

 it('P1-6: blocks accepting or converting V1 while a non-voided revision V2 exists, and restores after voiding V2',()=>{
  const {s,ctx}=setup();
  const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;
  const input=quoteInput(p);
  input.lines[0].cost='0.01';
  const v1=run(s,{type:'market.quotation.save',payload:{input}},ctx).id!;
  run(s,{type:'market.quotation.status',payload:{id:v1,status:'Sent',evidence:'已发客户'}},ctx);
  const v2=run(s,{type:'market.quotation.save',payload:{input:{...input,previousId:v1,lines:input.lines.map(l=>({...l,price:'0.12'}))}}},ctx).id!;

  // 已有未作废 V2 时，Sent 状态的 V1 不允许直接 Accepted
  expect(()=>run(s,{type:'market.quotation.status',payload:{id:v1,status:'Accepted',evidence:'旧版口头确认'}},ctx)).toThrowError(expect.objectContaining({code:'PRECONDITION',message:expect.stringMatching(/已有新版本/)}));
  expect(s.market.quotations.find(q=>q.id===v1)!.status).toBe('Sent');

  // 即使历史数据里 V1 已是 Accepted，只要存在未作废 V2，convert 同样拦截
  s.market.quotations.find(q=>q.id===v1)!.status='Accepted';
  expect(()=>run(s,{type:'market.quotation.convert',payload:{id:v1,type:'fabric',due:'2026-12-01',ownerId:'sales'}},ctx)).toThrowError(expect.objectContaining({code:'PRECONDITION',message:expect.stringMatching(/已有新版本/)}));
  expect(s.orders).toHaveLength(0);
  s.market.quotations.find(q=>q.id===v1)!.status='Sent';

  // 作废 V2 后，V1 恢复允许 Accepted 与转单
  run(s,{type:'market.quotation.void',payload:{id:v2,reason:'客户撤回改价'}},ctx);
  run(s,{type:'market.quotation.status',payload:{id:v1,status:'Accepted',evidence:'客户确认 V1'}},ctx);
  const converted=run(s,{type:'market.quotation.convert',payload:{id:v1,type:'fabric',due:'2026-12-01',ownerId:'sales'}},ctx);
  expect(converted.orderId).toBeTruthy();
  expect(s.orders).toHaveLength(1);
 });

 it('P2-12: deep-clones nested arrays and objects across product, supplier, relation, and quotation commands',()=>{
  const {s,ctx}=setup();
  // 1) supplier.save + relation.save (contacts 不共享数组引用，嵌套历史/证书/评级/银行账号/经手人不共享引用)
  const sid=run(s,{type:'market.supplier.save',payload:{input:{code:'S-DC',name:'深拷贝供方',type:'辅料',country:'CN',address:'绍兴',capabilities:'辅料',capacity:100,capacityUnit:'打',leadDays:10}}},ctx).id!;
  run(s,{type:'market.contact.save',payload:{kind:'supplier',parentId:sid,name:'张联络',role:'业务',phone:'123456',email:'a@example.com',primary:true}},ctx);
  run(s,{type:'market.supplier.certificate.save',payload:{supplierId:sid,name:'OEKO',number:'C1',issuer:'O',validUntil:'2027-01-01',fileIds:[]}},ctx);
  run(s,{type:'market.supplier.rate',payload:{supplierId:sid,grade:'A',period:'2026 Q4',note:'稳定'}},ctx);
  run(s,{type:'market.supplier.bank.save',payload:{supplierId:sid,currency:'CNY',accountName:'深拷贝供方',bankName:'测试银行',accountNo:'6222021000001234',verification:'回签函核实无误'}},ctx);
  run(s,{type:'market.supplier.save',payload:{id:sid,input:{code:'S-DC',name:'深拷贝供方',type:'辅料',handlerIds:{fabric:'sales'}}}},ctx);
  const supBefore=s.market.suppliers.find(x=>x.id===sid)!;
  run(s,{type:'market.supplier.save',payload:{id:sid,input:{code:'S-DC',name:'深拷贝供方二',type:'辅料'}}},ctx);
  const supAfter=s.market.suppliers.find(x=>x.id===sid)!;
  expect(supAfter.certificates).not.toBe(supBefore.certificates);
  expect(supAfter.certificates![0]).not.toBe(supBefore.certificates![0]);
  expect(supAfter.ratings).not.toBe(supBefore.ratings);
  expect(supAfter.bankAccounts).not.toBe(supBefore.bankAccounts);
  expect(supAfter.handlers).not.toBe(supBefore.handlers);
  expect(supAfter.handlers!.fabric).not.toBe(supBefore.handlers!.fabric);
  expect(supAfter.contacts).not.toBe(supBefore.contacts);
  expect(supAfter.contacts[0]).not.toBe(supBefore.contacts[0]);

  // 构造独立 relation 场景：删除已有 supplier relation，再通过 market.relation.save 新建
  s.market.relations=s.market.relations.filter(r=>r.supplierId!==sid);
  const rid=run(s,{type:'market.relation.save',payload:{input:{name:'',category:'Supplier',customerId:'',supplierId:sid,country:'',address:'',aliases:[],fileIds:[],note:''}}},ctx).id!;
  const rel=s.market.relations.find(r=>r.id===rid)!;
  expect(rel.contacts).not.toBe(supAfter.contacts);
  expect(rel.contacts[0]).not.toBe(supAfter.contacts[0]);
  rel.contacts[0].name='仅改关系';
  expect(supAfter.contacts[0].name).toBe('张联络');

  run(s,{type:'market.relation.hold',payload:{id:rid,frozen:true,reason:'核查'}},ctx);
  const relBeforeEdit=s.market.relations.find(r=>r.id===rid)!;
  run(s,{type:'market.relation.save',payload:{id:rid,input:{name:'',category:'Supplier',customerId:'',supplierId:sid,country:'',address:'',aliases:['别名'],fileIds:[],note:'更新'}}},ctx);
  const relAfterEdit=s.market.relations.find(r=>r.id===rid)!;
  expect(relAfterEdit.hold).not.toBe(relBeforeEdit.hold);
  expect(relAfterEdit.holdHistory).not.toBe(relBeforeEdit.holdHistory);
  expect(relAfterEdit.holdHistory![0]).not.toBe(relBeforeEdit.holdHistory![0]);
  expect(relAfterEdit.holdHistoryKeys).not.toBe(relBeforeEdit.holdHistoryKeys);
  run(s,{type:'market.relation.hold',payload:{id:rid,frozen:false,reason:'核查通过恢复'}},ctx);

  // 2) product.save 深拷贝 sources / priceHistory 内的 quoteTerms / previousTerms / newTerms
  const pid=run(s,{type:'market.product.save',payload:{input:{...productInput,sku:'TR-DC',category:'trimming',unit:'打'}}},ctx).id!;
  const terms={date:'2026-10-01',unit:'打',moqUnit:'打',conditions:'常规',fileIds:[] as string[]};
  run(s,{type:'market.product.source.save',payload:{productId:pid,supplierId:sid,price:'5.00',currency:'CNY',moq:'10',quoteTerms:terms}},ctx);
  run(s,{type:'market.product.source.save',payload:{productId:pid,supplierId:sid,price:'6.00',currency:'CNY',moq:'10',quoteTerms:{...terms,conditions:'加急'}}},ctx);
  const prodBefore=s.market.products.find(p=>p.id===pid)!;
  run(s,{type:'market.product.save',payload:{id:pid,input:{...productInput,sku:'TR-DC',name:'改名辅料',category:'trimming',unit:'打'}}},ctx);
  const prodAfter=s.market.products.find(p=>p.id===pid)!;
  expect(prodAfter.sources![0].quoteTerms).not.toBe(prodBefore.sources![0].quoteTerms);
  expect(prodAfter.sources![0].quoteTerms!.fileIds).not.toBe(prodBefore.sources![0].quoteTerms!.fileIds);
  expect(prodAfter.priceHistory![1].previousTerms).not.toBe(prodBefore.priceHistory![1].previousTerms);
  expect(prodAfter.priceHistory![1].newTerms).not.toBe(prodBefore.priceHistory![1].newTerms);

  // 3) quotation.costing.save / quotation.save / quotation.feedback.add 深拷贝嵌套对象
  const fp=run(s,{type:'market.product.save',payload:{input:{...productInput,sku:'FB-DC'}}},ctx).id!;
  const qi=quoteInput(fp);
  qi.lines[0].price='2.00';qi.lines[0].cost='1.00';
  const qid=run(s,{type:'market.quotation.save',payload:{input:qi}},ctx).id!;
  const q=()=>s.market.quotations.find(x=>x.id===qid)!;
  const snapInput={mode:'breakdown' as const,currency:'USD',unit:'米',sourceSpecification:'150cm 棉布',supplierId:'',supplierPrice:'',sourceDate:'2026-10-13',sourceValidUntil:'2026-11-01',sourceTerms:'FOB',basis:'工艺单核定',fileIds:[] as string[],components:[{kind:'yarn' as const,description:'纱线',quantity:'1',unit:'米',lossPercent:'0',unitPrice:'1.10',basis:'单耗表',outsideSupplierPrice:true}],method:'margin' as const,targetPercent:'20',strategyBasis:'常规报价策略',proposedPrice:'1.50'};
  return import('./mistQuotationCosting').then(async ({quotationCostingTarget})=>{
   const {quotationFeedbackTarget}=await import('./mistQuotationFeedback');
   const cTarget=quotationCostingTarget(q(),q().lines[0]);
   run(s,{type:'market.quotation.costing.save',payload:{quotationId:qid,lineId:q().lines[0].id,expectedTarget:cTarget,input:snapInput,applyPrice:true}},ctx);
   const snap1=q().costingSnapshots![0];
   expect(snap1.input.components).not.toBe(snapInput.components);
   expect(snap1.input.components[0]).not.toBe(snapInput.components[0]);
   expect(snap1.result.components).not.toBe(undefined);
   expect(snap1.target.line).not.toBe(q().lines[0]);
   snapInput.components[0].description='外部篡改';
   expect(snap1.input.components[0].description).toBe('纱线');

   const qBeforeEdit=q();
   run(s,{type:'market.quotation.save',payload:{id:qid,input:{...qi,season:'SS27'}}},ctx);
   const qAfterEdit=q();
   expect(qAfterEdit.costingSnapshots).not.toBe(qBeforeEdit.costingSnapshots);
   expect(qAfterEdit.costingSnapshots![0]).not.toBe(qBeforeEdit.costingSnapshots![0]);
   expect(qAfterEdit.approvalHistory).not.toBe(qBeforeEdit.approvalHistory);
   expect(qAfterEdit.feedback).not.toBe(qBeforeEdit.feedback);

   // 发送后登记 feedback，验证 target.lines 嵌套字段不与 q.lines 共享引用
   run(s,{type:'market.quotation.submit',payload:{id:qid}},ctx);
   run(s,{type:'market.quotation.decide',payload:{id:qid,decision:'approved',note:'同意'}},{...ctx,actorId:'leader'});
   run(s,{type:'market.quotation.status',payload:{id:qid,status:'Sent',evidence:'邮件发客户'}},ctx);
   const fbInput={kind:'counteroffer' as const,receivedOn:'2026-10-13',channel:'邮件',contact:'采购',evidence:'回邮截图',reasonOrigin:'customer' as const,reasons:['price' as const],reasonDetail:'希望微调',nextAction:'复核报价',followUpOn:'2026-10-15',requestedTerms:'',lines:[{lineId:q().lines[0].id,price:'1.90',quantity:'3',conditions:''}],fileIds:[] as string[],correctionOfId:'',correctionReason:''};
   run(s,{type:'market.quotation.feedback.add',payload:{quotationId:qid,expectedTarget:quotationFeedbackTarget(q()),input:fbInput}},ctx);
   const fb=q().feedback![0];
   expect(fb.input.reasons).not.toBe(fbInput.reasons);
   expect(fb.input.lines).not.toBe(fbInput.lines);
   expect(fb.target.lines[0]).not.toBe(q().lines[0]);
   if(q().lines[0].specs&&fb.target.lines[0].specs)expect(fb.target.lines[0].specs).not.toBe(q().lines[0].specs);
  });
 });

 it('Wave 151 Pack A R2: prevents restricted writers from overwriting hidden product/quotation costs and keeps feedback target cost-agnostic',async()=>{
  const {quotationFeedbackTarget}=await import('./mistQuotationFeedback');
  const {s,ctx}=setup();
  const restrictedCtx:MistContext={...ctx,can:scope=>['products:read','products:write','quotations:read','quotations:write'].includes(scope)};

  // 1) 产品：成本 42.50，无成本权限的编辑员传 cost:'' 保留原成本，试图篡改则 403
  const pid=run(s,{type:'market.product.save',payload:{input:{...productInput,cost:'42.50'}}},ctx).id!;
  run(s,{type:'market.product.save',payload:{id:pid,input:{...productInput,name:'改名不改成本',cost:''}}},restrictedCtx);
  expect(s.market.products.find(p=>p.id===pid)!.cost).toBe('42.50');
  expect(()=>run(s,{type:'market.product.save',payload:{id:pid,input:{...productInput,cost:'1.00'}}},restrictedCtx)).toThrowError(expect.objectContaining({code:'FORBIDDEN'}));

  // 2) 报价：无成本权限的报价编辑员编辑时传 cost:'' 保留原成本与 costBasis，试图篡改则 403
  const qi={...quoteInput(pid),currency:'EUR',lines:[{productId:pid,sourceDevId:'',sourceVersionId:'',name:'面料',style:'P1',specification:'150cm',qty:'3',unit:'米',price:'60.00',cost:'40.00'}]};
  const qid=run(s,{type:'market.quotation.save',payload:{input:qi}},ctx).id!;
  const origCost=s.market.quotations.find(q=>q.id===qid)!.lines[0].cost;
  expect(origCost).toBe('40.00');
  run(s,{type:'market.quotation.save',payload:{id:qid,input:{...qi,season:'SS27',lines:[{...qi.lines[0],cost:''}]}}},restrictedCtx);
  const afterLine=s.market.quotations.find(q=>q.id===qid)!.lines[0];
  expect(afterLine.cost).toBe('40.00');
  expect(afterLine.costBasis).toBe('unverified');
  expect(()=>run(s,{type:'market.quotation.save',payload:{id:qid,input:{...qi,lines:[{...qi.lines[0],cost:'5.00'}]}}},restrictedCtx)).toThrowError(expect.objectContaining({code:'FORBIDDEN'}));

  // 3) 脱敏视图算出的 quotationFeedbackTarget 与服务端完整对象完全一致，登记反馈不会 409
  run(s,{type:'market.quotation.submit',payload:{id:qid}},ctx);
  run(s,{type:'market.quotation.decide',payload:{id:qid,decision:'approved',note:'同意'}},{...ctx,actorId:'leader'});
  run(s,{type:'market.quotation.status',payload:{id:qid,status:'Sent',evidence:'已发送'}},ctx);
  const fullQuote=s.market.quotations.find(q=>q.id===qid)!;
  const maskedQuote=structuredClone(fullQuote);
  maskedQuote.costMasked=true;
  maskedQuote.lines=maskedQuote.lines.map(({marginFloor:_mf,pricingTrialId:_pt,...l})=>({...l,cost:'',costMasked:true}));
  const targetFromMasked=quotationFeedbackTarget(maskedQuote);
  expect(targetFromMasked).toBe(quotationFeedbackTarget(fullQuote));
  const fbInput={kind:'considering' as const,receivedOn:'2026-10-13',channel:'邮件',contact:'采购',evidence:'客户考虑中',reasonOrigin:'unknown' as const,reasons:['unknown' as const],reasonDetail:'未说明',nextAction:'继续跟进',followUpOn:'2026-10-20',requestedTerms:'',lines:[],fileIds:[] as string[],correctionOfId:'',correctionReason:''};
  const fbRes=run(s,{type:'market.quotation.feedback.add',payload:{quotationId:qid,expectedTarget:targetFromMasked,input:fbInput}},restrictedCtx);
  expect(fbRes.feedbackId).toBeTruthy();
 });

 it('Wave 151 Pack A R3: blocks cross-currency cost reuse, disambiguates duplicate-source lines fail-closed, eliminates 200/403 cost oracle on both create and edit',()=>{
  const {s,ctx}=setup();
  const restrictedCtx:MistContext={...ctx,can:scope=>['products:read','products:write','quotations:read','quotations:write'].includes(scope)};
  const pid=run(s,{type:'market.product.save',payload:{input:{...productInput,cost:'42.50',currency:'USD'}}},ctx).id!;

  // 1) 盲试预言机消除：即使猜中 old.cost 也一律 403；新建报价无报价成本权传非空 cost 也一律 403
  expect(()=>run(s,{type:'market.product.save',payload:{id:pid,input:{...productInput,cost:'42.50'}}},restrictedCtx)).toThrowError(expect.objectContaining({code:'FORBIDDEN'}));
  expect(()=>run(s,{type:'market.quotation.save',payload:{input:{...quoteInput(pid),currency:'EUR',lines:[{productId:pid,sourceDevId:'',sourceVersionId:'',name:'面料',style:'P1',specification:'150cm',qty:'3',unit:'米',price:'60.00',cost:'40.00'}]}}},restrictedCtx)).toThrowError(expect.objectContaining({code:'FORBIDDEN'}));

  // 2) 跨币种编辑（USD -> CNY）：不复用旧币种成本，自动回落 productCost(null) -> '' / unverified
  const usdQuoteInput={...quoteInput(pid),currency:'USD',lines:[{productId:pid,sourceDevId:'',sourceVersionId:'',name:'面料',style:'P1',specification:'150cm',qty:'3',unit:'米',price:'60.00',cost:'42.50'}]};
  const usdQid=run(s,{type:'market.quotation.save',payload:{input:usdQuoteInput}},ctx).id!;
  run(s,{type:'market.quotation.save',payload:{id:usdQid,input:{...usdQuoteInput,currency:'CNY',lines:[{...usdQuoteInput.lines[0],cost:''}]}}},restrictedCtx);
  const cnyLine=s.market.quotations.find(q=>q.id===usdQid)!.lines[0];
  expect(cnyLine.cost).toBe('');
  expect(cnyLine.costBasis).toBe('unverified');

  // 3) 即使猜中 oldLine.cost (40.00) 编辑 EUR 报价也一律 403，不构成 200/403 预言机
  const eurQid=run(s,{type:'market.quotation.save',payload:{input:{...quoteInput(pid),currency:'EUR',lines:[{productId:pid,sourceDevId:'',sourceVersionId:'',name:'面料',style:'P1',specification:'150cm',qty:'3',unit:'米',price:'60.00',cost:'40.00'}]}}},ctx).id!;
  expect(()=>run(s,{type:'market.quotation.save',payload:{id:eurQid,input:{...quoteInput(pid),currency:'EUR',lines:[{productId:pid,sourceDevId:'',sourceVersionId:'',name:'面料',style:'P1',specification:'150cm',qty:'3',unit:'米',price:'60.00',cost:'40.00'}]}}},restrictedCtx)).toThrowError(expect.objectContaining({code:'FORBIDDEN'}));

  // 4) 同源同单位多行：区分规格时重排仍精准保留各自成本；同规格且成本不同时删行 fail-closed 不串行
  const multiQid=run(s,{type:'market.quotation.save',payload:{input:{...quoteInput(pid),currency:'EUR',lines:[
   {productId:pid,sourceDevId:'',sourceVersionId:'',name:'A款',style:'P1',specification:'厚款',qty:'2',unit:'米',price:'80.00',cost:'50.00'},
   {productId:pid,sourceDevId:'',sourceVersionId:'',name:'B款',style:'P1',specification:'薄款',qty:'3',unit:'米',price:'40.00',cost:'20.00'},
  ]}}},ctx).id!;
  run(s,{type:'market.quotation.save',payload:{id:multiQid,input:{...quoteInput(pid),currency:'EUR',lines:[
   {productId:pid,sourceDevId:'',sourceVersionId:'',name:'B款',style:'P1',specification:'薄款',qty:'3',unit:'米',price:'40.00',cost:''},
   {productId:pid,sourceDevId:'',sourceVersionId:'',name:'A款',style:'P1',specification:'厚款',qty:'2',unit:'米',price:'80.00',cost:''},
  ]}}},restrictedCtx);
  expect(s.market.quotations.find(q=>q.id===multiQid)!.lines.map(l=>[l.name,l.cost])).toEqual([['B款','20.00'],['A款','50.00']]);

  const ambigQid=run(s,{type:'market.quotation.save',payload:{input:{...quoteInput(pid),currency:'EUR',lines:[
   {productId:pid,sourceDevId:'',sourceVersionId:'',name:'同款',style:'P1',specification:'同规',qty:'2',unit:'米',price:'80.00',cost:'50.00'},
   {productId:pid,sourceDevId:'',sourceVersionId:'',name:'同款',style:'P1',specification:'同规',qty:'3',unit:'米',price:'80.00',cost:'20.00'},
  ]}}},ctx).id!;
  run(s,{type:'market.quotation.save',payload:{id:ambigQid,input:{...quoteInput(pid),currency:'EUR',lines:[
   {productId:pid,sourceDevId:'',sourceVersionId:'',name:'同款',style:'P1',specification:'同规',qty:'5',unit:'米',price:'80.00',cost:''},
  ]}}},restrictedCtx);
  const ambigLine=s.market.quotations.find(q=>q.id===ambigQid)!.lines[0];
  expect(ambigLine.cost).toBe('');
  expect(ambigLine.costBasis).toBe('unverified');
 });
});

describe('W156 Pack6 MarketP2 regressions (B3.2, B3.6, B3.7, B3.9)',()=>{
 it('B3.2: reviewAmountSum uses pure string BigInt precision with exact half-up rounding, scientific safety, and no -0.00',()=>{
  const {ctx,s}=setup();
  const sid=run(s,{type:'market.season.save',payload:{input:{code:'SS28',name:'28春夏',startDate:'2028-01-01',endDate:'2028-06-30',status:'Active',milestones:[]}}},ctx).id!;
  s.orders.push(
   // Classic JS float trap: Number('1.005').toFixed(2) === '1.00'
   {id:'o-half-1',code:'SO-H1',season:'SS28',currency:'USD',amount:'1.005'} as never,
   {id:'o-half-2',code:'SO-H2',season:'SS28',currency:'USD',amount:'00012.3000'} as never,
   {id:'o-half-3',code:'SO-H3',season:'SS28',currency:'USD',amount:'1.5e-2'} as never,
   {id:'o-half-4',code:'SO-H4',season:'SS28',currency:'USD',amount:1e-7} as never,
   {id:'o-half-5',code:'SO-H5',season:'SS28',currency:'USD',amount:''} as never,
   {id:'o-half-6',code:'SO-H6',season:'SS28',currency:'USD',amount:'  '} as never,
   {id:'o-half-7',code:'SO-H7',season:'SS28',currency:'USD',amount:undefined} as never,
   {id:'o-half-8',code:'SO-H8',season:'SS28',currency:'USD',amount:'not-a-number'} as never,
   {id:'o-half-9',code:'SO-H9',season:'SS28',currency:'USD',amount:Number.NaN} as never,
   {id:'o-half-10',code:'SO-H10',season:'SS28',currency:'USD',amount:Number.POSITIVE_INFINITY} as never,
   {id:'o-half-11',code:'SO-H11',season:'SS28',currency:'USD',amount:'1e-9999999'} as never,
   // Negative half-up away from zero
   {id:'o-neg-1',code:'SO-N1',season:'SS28',currency:'EUR',amount:'-1.005'} as never,
   // Negative rounding to zero must stay '0.00'
   {id:'o-neg-zero',code:'SO-NZ',season:'SS28',currency:'GBP',amount:'-0.001'} as never,
   {id:'o-neg-zero2',code:'SO-NZ2',season:'SS28',currency:'GBP',amount:'-0'} as never,
   // Beyond Number.MAX_SAFE_INTEGER decimal precision
   {id:'o-big-1',code:'SO-B1',season:'SS28',currency:'CNY',amount:'999999999999999999999.995'} as never,
   {id:'o-big-2',code:'SO-B2',season:'SS28',currency:'CNY',amount:'0.005'} as never,
   {id:'o-big-3',code:'SO-B3',season:'SS28',currency:'JPY',amount:'001e20'} as never,
  );
  run(s,{type:'market.season.review',payload:{id:sid}},ctx);
  expect(s.market.seasons.find(x=>x.id===sid)!.review!.amounts).toEqual([
   {currency:'USD',amount:'13.33'}, // 1.01 + 12.30 + 0.02
   {currency:'EUR',amount:'-1.01'},
   {currency:'GBP',amount:'0.00'},
   {currency:'CNY',amount:'1000000000000000000000.01'}, // 1000000000000000000000.00 + 0.01
   {currency:'JPY',amount:'100000000000000000000.00'},
  ]);

  // Unsafe huge positive exponents and >1000-digit decimals (even with shift < 0) fail cleanly instead of hanging/OOM
  s.orders.push({id:'o-exp-huge',code:'SO-EH',season:'SS28',currency:'CAD',amount:'1e9999999'} as never);
  expect(()=>run(s,{type:'market.season.review',payload:{id:sid}},ctx)).toThrow(/超出支持范围/);
  s.orders[s.orders.length-1].amount='1e1000' as never;
  expect(()=>run(s,{type:'market.season.review',payload:{id:sid}},ctx)).toThrow(/超出支持范围/);
  s.orders[s.orders.length-1].amount=('9'.repeat(2000)+'.001') as never;
  expect(()=>run(s,{type:'market.season.review',payload:{id:sid}},ctx)).toThrow(/超出支持范围/);
  s.orders[s.orders.length-1].amount=('9'.repeat(999)+'.99') as never;
  expect(()=>run(s,{type:'market.season.review',payload:{id:sid}},ctx)).toThrow(/超出支持范围/);
  s.orders[s.orders.length-1].amount=('1'+'0'.repeat(50000)) as never;
  expect(()=>run(s,{type:'market.season.review',payload:{id:sid}},ctx)).toThrow(/超出支持范围/);

  // Long trailing/leading zero strings scan in O(N) time without O(N^2) slicing
  s.orders.pop();
  s.orders.push(
   {id:'o-tz-1',code:'SO-TZ1',season:'SS28',currency:'CHF',amount:'1.'+'25'+'0'.repeat(50000)} as never,
   {id:'o-tz-2',code:'SO-TZ2',season:'SS28',currency:'CHF',amount:'0.'+'0'.repeat(50000)+'125'+'0'.repeat(50000)} as never,
  );
  run(s,{type:'market.season.review',payload:{id:sid}},ctx);
  expect(s.market.seasons.find(x=>x.id===sid)!.review!.amounts.find(a=>a.currency==='CHF')).toEqual({currency:'CHF',amount:'1.25'});
 });

 it('B3.6: unlinkSupplier reminds about screenings added during the merged period without altering split ownership',()=>{
  const {ctx,s}=setup();
  const sid=run(s,{type:'market.supplier.save',payload:{input:{code:'S-SCR',name:'筛查供方',type:'面料贸易',country:'中国',address:'绍兴',capabilities:'现货',capacity:1,capacityUnit:'米/月',leadDays:3}}},ctx).id!;
  const supRel=s.market.relations.find(r=>r.supplierId===sid)!;
  const custRelId=run(s,{type:'market.relation.save',payload:{input:{name:'',category:'Customer',customerId:'c',supplierId:'',country:'',address:'',aliases:[],fileIds:[],note:''}}},ctx).id!;
  run(s,{type:'market.relation.screening',payload:{id:custRelId,kind:'annual',result:'clear',basis:'合并前客户筛查',screenedOn:'2026-10-01',nextReview:'2027-10-01'}},ctx);
  run(s,{type:'market.relation.screening',payload:{id:supRel.id,kind:'sanctions',result:'clear',basis:'合并前供方筛查',screenedOn:'2026-10-01',nextReview:'2027-10-01'}},ctx);

  // Merge -> add 2 screenings during merged period -> split
  run(s,{type:'market.relation.linkSupplier',payload:{id:custRelId,supplierId:sid}},ctx);
  run(s,{type:'market.relation.screening',payload:{id:custRelId,kind:'export_control',result:'clear',basis:'合并期新增一',screenedOn:'2026-10-05',nextReview:'2027-10-05'}},ctx);
  run(s,{type:'market.relation.screening',payload:{id:custRelId,kind:'other',result:'review',basis:'合并期新增二',screenedOn:'2026-10-06',nextReview:'2027-10-06'}},ctx);
  const splitId=run(s,{type:'market.relation.unlinkSupplier',payload:{id:custRelId,reason:'拆分核对'}},ctx).id!;

  const custEvents=s.events.filter(e=>e.entityType==='relation'&&e.entityId===custRelId);
  const splitEvents=s.events.filter(e=>e.entityType==='relation'&&e.entityId===splitId);
  expect(custEvents[0].text).toContain('合并期间新增合规筛查 2 条');
  expect(splitEvents[0].text).toContain('合并期间新增合规筛查 2 条');
  // Ownership semantics unchanged: supplier gets only pre-merge supplier screening; customer retains its + merged-period screenings
  expect(s.market.relations.find(r=>r.id===splitId)!.screenings).toHaveLength(1);
  expect(s.market.relations.find(r=>r.id===custRelId)!.screenings).toHaveLength(3);

  // Re-link and split without adding new screenings -> no reminder appended
  run(s,{type:'market.relation.linkSupplier',payload:{id:custRelId,supplierId:sid}},ctx);
  const splitId2=run(s,{type:'market.relation.unlinkSupplier',payload:{id:custRelId,reason:'无新增拆分'}},ctx).id!;
  expect(s.events.find(e=>e.entityId===custRelId)!.text).not.toContain('合并期间新增合规筛查');
  expect(s.events.find(e=>e.entityId===splitId2)!.text).not.toContain('合并期间新增合规筛查');
 });

 it('B3.7: certificate.delete removes the certificate from the array and records full metadata and fileIds in history',()=>{
  const {ctx,s}=setup();
  (s.files as any[]).push({id:'cert-file-1',name:'gots.pdf',mimeType:'application/pdf',size:10,storageKey:'k-cert',createdAt:ctx.now});
  const sid=run(s,{type:'market.supplier.save',payload:{input:{code:'S-CERT',name:'认证厂',type:'织造',country:'中国',address:'绍兴',capabilities:'织造',capacity:100,capacityUnit:'米/月',leadDays:10}}},ctx).id!;
  run(s,{type:'market.supplier.certificate.save',payload:{supplierId:sid,name:'GOTS',number:'GOTS-889',issuer:'Control Union',validUntil:'2027-06-30',fileIds:['cert-file-1']}},ctx);
  const cert=s.market.suppliers.find(x=>x.id===sid)!.certificates![0];
  const origFileIds=cert.fileIds;
  run(s,{type:'market.supplier.certificate.delete',payload:{supplierId:sid,id:cert.id}},ctx);
  expect(s.market.suppliers.find(x=>x.id===sid)!.certificates).toEqual([]);
  const event=s.events.find(e=>e.entityType==='supplier'&&e.entityId===sid)!;
  expect(event.text).toBe('删除认证 GOTS（编号 GOTS-889，发证机构 Control Union，有效期至 2027-06-30）');
  expect(event.fileIds).toEqual(['cert-file-1']);
  expect(event.fileIds).not.toBe(origFileIds);

  // Empty number/issuer omits blank labels cleanly
  run(s,{type:'market.supplier.certificate.save',payload:{supplierId:sid,name:'GRS',number:'',issuer:'',validUntil:'2027-12-31',fileIds:[]}},ctx);
  const cert2=s.market.suppliers.find(x=>x.id===sid)!.certificates![0];
  run(s,{type:'market.supplier.certificate.delete',payload:{supplierId:sid,id:cert2.id}},ctx);
  const event2=s.events.find(e=>e.entityType==='supplier'&&e.entityId===sid)!;
  expect(event2.text).toBe('删除认证 GRS（有效期至 2027-12-31）');
  expect(event2.fileIds).toEqual([]);
 });

 it('B3.9: quotation.save reuses stable line.id only on draft edit without cross-quote theft, double reuse, or version reuse',()=>{
  const {ctx,s}=setup();
  const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;
  const lineA={productId:p,sourceDevId:'',sourceVersionId:'',name:'A款',style:'ST-A',specification:'厚款',qty:'2',unit:'米',price:'10.00',cost:'5.00'};
  const lineB={productId:p,sourceDevId:'',sourceVersionId:'',name:'B款',style:'ST-B',specification:'薄款',qty:'3',unit:'米',price:'20.00',cost:'8.00'};
  const q1=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[lineA,lineB]}}},ctx).id!;
  const getQ=(id:string)=>s.market.quotations.find(x=>x.id===id)!;
  const [idA,idB]=getQ(q1).lines.map(l=>l.id);

  // Other quotation for cross-quote theft guard
  const qOther=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[lineA]}}},ctx).id!;
  const foreignLineId=getQ(qOther).lines[0].id;

  // 1) Draft edit without id: unique reorder reuses both stable IDs
  run(s,{type:'market.quotation.save',payload:{id:q1,input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[lineB,lineA]}}},ctx);
  expect(getQ(q1).lines.map(l=>[l.name,l.id])).toEqual([['B款',idB],['A款',idA]]);

  // 2) Draft edit with explicit id: keeps id even when qty/price/specification change
  run(s,{type:'market.quotation.save',payload:{id:q1,input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{...lineA,id:idA,qty:'10',price:'12.00',specification:'加厚'},{...lineB,id:idB}]}}},ctx);
  expect(getQ(q1).lines.map(l=>l.id)).toEqual([idA,idB]);

  // 3) Two-pass reservation: line without id cannot steal another line's explicitly claimed id
  run(s,{type:'market.quotation.save',payload:{id:q1,input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{...lineA,specification:'复制'},{...lineA,id:idA,specification:'保留'}]}}},ctx);
  const afterTwoPass=getQ(q1).lines;
  expect(afterTwoPass[1].id).toBe(idA);
  expect(afterTwoPass[0].id).not.toBe(idA);

  // 4) Duplicate explicit id: only first consumes idA; second gets a fresh id
  run(s,{type:'market.quotation.save',payload:{id:q1,input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{...lineA,id:idA},{...lineA,id:idA}]}}},ctx);
  const afterDup=getQ(q1).lines;
  expect(afterDup[0].id).toBe(idA);
  expect(afterDup[1].id).not.toBe(idA);

  // 5) Cross-quotation id theft: foreign id is ignored and receives a brand new id
  run(s,{type:'market.quotation.save',payload:{id:q1,input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{...lineA,id:foreignLineId}]}}},ctx);
  const stolenAttemptId=getQ(q1).lines[0].id;
  expect(stolenAttemptId).not.toBe(foreignLineId);
  expect(stolenAttemptId).not.toBe(afterDup[0].id);

  // 6) Ambiguous identical lines without id generate distinct fresh IDs (never duplicate or steal)
  const dupSeed=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[lineA,lineA]}}},ctx).id!;
  const [dup1,dup2]=getQ(dupSeed).lines.map(l=>l.id);
  run(s,{type:'market.quotation.save',payload:{id:dupSeed,input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[lineA]}}},ctx);
  const ambigNewId=getQ(dupSeed).lines[0].id;
  expect(ambigNewId).not.toBe(dup1);
  expect(ambigNewId).not.toBe(dup2);

  // 7) New version via previousId NEVER reuses previous version line IDs, even when caller supplies id
  run(s,{type:'market.quotation.status',payload:{id:q1,status:'Sent',evidence:'已发'}},ctx);
  const prevLineId=getQ(q1).lines[0].id;
  const v2=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-12-01',deliveryTerms:'FOB',paymentTerms:'T/T',previousId:q1,lines:[{...lineA,id:prevLineId,price:'0'}]}}},ctx);
  expect(getQ(v2.id!).lines[0].id).not.toBe(prevLineId);
  // B3.1 untouched: zero price still allowed
  expect(getQ(v2.id!).lines[0].price).toBe('0');
 });

 it('Red team W156: keeps line.id reuse and restricted cost/pricingTrialId inheritance bound to the same two-pass match and blocks cross-line cost laundering',()=>{
  const {ctx,s}=setup();
  const restrictedCtx:MistContext={...ctx,can:scope=>['products:read','products:write','quotations:read','quotations:write'].includes(scope)};
  const p=run(s,{type:'market.product.save',payload:{input:{...productInput,currency:'USD',cost:'42.50'}}},ctx).id!;
  const lineA={productId:p,sourceDevId:'',sourceVersionId:'',name:'A款',style:'ST-A',specification:'厚款',qty:'2',unit:'米',price:'100.00',cost:'50.00'};
  const lineB={productId:p,sourceDevId:'',sourceVersionId:'',name:'B款',style:'ST-B',specification:'薄款',qty:'3',unit:'米',price:'25.00',cost:'10.00'};
  const getQ=(id:string)=>s.market.quotations.find(x=>x.id===id)!;

  // 1) BLOCKER repro: unified two-pass keeps id, cost, and pricingTrialId bound to the same matched oldLine
  const qTrial=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'EUR',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[lineA]}}},ctx).id!;
  getQ(qTrial).lines[0].pricingTrialId='trial-1';
  const idTrial=getQ(qTrial).lines[0].id;
  run(s,{type:'market.quotation.save',payload:{id:qTrial,input:{customerId:'c',currency:'EUR',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{...lineA,cost:''},{...lineA,id:idTrial,cost:''}]}}},restrictedCtx);
  expect(getQ(qTrial).lines[0].id).not.toBe(idTrial);
  expect(getQ(qTrial).lines[0].cost).toBe('');
  expect(getQ(qTrial).lines[0].costBasis).toBe('unverified');
  expect(getQ(qTrial).lines[0].pricingTrialId).toBeUndefined();
  expect(getQ(qTrial).lines[1].id).toBe(idTrial);
  expect(getQ(qTrial).lines[1].cost).toBe('50.00');
  expect(getQ(qTrial).lines[1].pricingTrialId).toBe('trial-1');

  // Foreign or duplicate explicit id must NEVER fall back to lineTiers to steal cost or pricingTrialId
  run(s,{type:'market.quotation.save',payload:{id:qTrial,input:{customerId:'c',currency:'EUR',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{...lineA,id:'foreign-id',cost:''}]}}},restrictedCtx);
  expect(getQ(qTrial).lines[0].id).not.toBe('foreign-id');
  expect(getQ(qTrial).lines[0].id).not.toBe(idTrial);
  expect(getQ(qTrial).lines[0].cost).toBe('');
  expect(getQ(qTrial).lines[0].pricingTrialId).toBeUndefined();

  const qDup=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'EUR',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[lineA]}}},ctx).id!;
  getQ(qDup).lines[0].pricingTrialId='trial-dup';
  const idDup=getQ(qDup).lines[0].id;
  run(s,{type:'market.quotation.save',payload:{id:qDup,input:{customerId:'c',currency:'EUR',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{...lineA,id:idDup,cost:''},{...lineA,id:idDup,cost:''}]}}},restrictedCtx);
  expect(getQ(qDup).lines[0].id).toBe(idDup);
  expect(getQ(qDup).lines[0].cost).toBe('50.00');
  expect(getQ(qDup).lines[0].pricingTrialId).toBe('trial-dup');
  expect(getQ(qDup).lines[1].id).not.toBe(idDup);
  expect(getQ(qDup).lines[1].cost).toBe('');
  expect(getQ(qDup).lines[1].pricingTrialId).toBeUndefined();

  // 2) SHOULD_FIX #2 repro: cross-line hidden-cost laundering via swapped/borrowed id is blocked
  const qLaunder=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'EUR',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[lineA,lineB]}}},ctx).id!;
  const [idA,idB]=getQ(qLaunder).lines.map(l=>l.id);
  run(s,{type:'market.quotation.save',payload:{id:qLaunder,input:{customerId:'c',currency:'EUR',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{...lineA,id:idB,price:'15.00',cost:''}]}}},restrictedCtx);
  const launderLine=getQ(qLaunder).lines[0];
  expect(launderLine.id).not.toBe(idB);
  expect(launderLine.cost).toBe('');
  expect(launderLine.costBasis).toBe('unverified');
  expect(quotationNeedsApproval(getQ(qLaunder))).toBe(true);

  const qSwap=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'EUR',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[lineA,lineB]}}},ctx).id!;
  const [swapA,swapB]=getQ(qSwap).lines.map(l=>l.id);
  run(s,{type:'market.quotation.save',payload:{id:qSwap,input:{customerId:'c',currency:'EUR',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{...lineA,id:swapB,cost:''},{...lineB,id:swapA,cost:''}]}}},restrictedCtx);
  expect(getQ(qSwap).lines.map(l=>l.cost)).toEqual(['','']);
  expect(getQ(qSwap).lines.map(l=>l.costBasis)).toEqual(['unverified','unverified']);
  expect(getQ(qSwap).lines[0].id).not.toBe(swapB);
  expect(getQ(qSwap).lines[1].id).not.toBe(swapA);
  expect(quotationNeedsApproval(getQ(qSwap))).toBe(true);

  // Legitimate edit keeping matching identity (style/name/specification) still preserves id & cost even with distinct-cost siblings
  const qLegit=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'EUR',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[lineA,lineB]}}},ctx).id!;
  const [legitA,legitB]=getQ(qLegit).lines.map(l=>l.id);
  run(s,{type:'market.quotation.save',payload:{id:qLegit,input:{customerId:'c',currency:'EUR',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{...lineA,id:legitA,qty:'5',price:'105.00',cost:''},{...lineB,id:legitB,cost:''}]}}},restrictedCtx);
  expect(getQ(qLegit).lines.map(l=>[l.id,l.cost])).toEqual([[legitA,'50.00'],[legitB,'10.00']]);

  // R2 residual: even if the product later gets a same-currency productCost (10.00), mismatched id with distinct-cost siblings skips productCost fallback and stays unverified
  const pNoCost=run(s,{type:'market.product.save',payload:{input:{...productInput,sku:'P-R2',currency:'USD',cost:'0'}}},ctx).id!;
  const r2A={productId:pNoCost,sourceDevId:'',sourceVersionId:'',name:'A款',style:'ST-A',specification:'厚款',qty:'2',unit:'米',price:'100.00',cost:'50.00'};
  const r2B={productId:pNoCost,sourceDevId:'',sourceVersionId:'',name:'B款',style:'ST-B',specification:'薄款',qty:'3',unit:'米',price:'25.00',cost:'10.00'};
  const qR2=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[r2A,r2B]}}},ctx).id!;
  const r2IdB=getQ(qR2).lines[1].id;
  run(s,{type:'market.product.save',payload:{id:pNoCost,input:{...productInput,sku:'P-R2',currency:'USD',cost:'10.00'}}},ctx);
  run(s,{type:'market.quotation.save',payload:{id:qR2,input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{...r2A,id:r2IdB,price:'15.00',cost:''}]}}},restrictedCtx);
  const r2Line=getQ(qR2).lines[0];
  expect(r2Line.id).not.toBe(r2IdB);
  expect(r2Line.cost).toBe('');
  expect(r2Line.costBasis).toBe('unverified');
  expect(quotationNeedsApproval(getQ(qR2))).toBe(true);
 });

 it('W169: validates attachmentIds before clearing approval, pickQuoteLines before responseEvidence, strict leadDays and boolean frozen',()=>{
  const {ctx,s}=setup();
  const p=run(s,{type:'market.product.save',payload:{input:productInput}},ctx).id!;
  const sup=run(s,{type:'market.supplier.save',payload:{input:{code:'S-W169',name:'校验工厂',type:'工厂',country:'CN',address:'',capabilities:'',capacity:100,capacityUnit:'米',leadDays:10}}},ctx).id!;
  // 1) leadDays rejects null / '' / false / true
  for(const bad of [null,'',false,true]){
   expect(()=>run(s,{type:'market.product.source.save',payload:{productId:p,supplierId:sup,price:'10.00',currency:'USD',leadDays:bad as any}},ctx)).toThrow('交期天数无效');
  }
  run(s,{type:'market.product.source.save',payload:{productId:p,supplierId:sup,price:'10.00',currency:'USD',leadDays:15}},ctx);
  expect(s.market.products.find(x=>x.id===p)!.sources![0].leadDays).toBe(15);

  // 2) market.relation.hold requires boolean frozen
  const rel=s.market.relations[0];
  for(const bad of ['true',1,0,null,undefined]){
   expect(()=>run(s,{type:'market.relation.hold',payload:{id:rel.id,frozen:bad as any,reason:'原因'}},ctx)).toThrow('冻结状态无效');
  }

  // 3) market.attachment.set validates fileIds BEFORE clearing q.approval
  const q=run(s,{type:'market.quotation.save',payload:{input:{customerId:'c',currency:'USD',season:'AW26',validUntil:'2026-11-01',deliveryTerms:'FOB',paymentTerms:'T/T',lines:[{productId:p,sourceDevId:'',sourceVersionId:'',name:'面料',style:'S1',specification:'常规',qty:'1',unit:'米',price:'20.00',cost:'10.00'}]}}},ctx).id!;
  const quot=s.market.quotations.find(x=>x.id===q)!;
  quot.approval={id:'ap-1',status:'approved',requesterId:'u1',requesterName:'业务',reviewerId:'r1',reviewerName:'负责人',reason:'测试',submittedAt:ctx.now,decidedAt:ctx.now,decidedBy:'r1',decidedByName:'负责人',note:'同意',snapshot:[]} as any;
  const prevApproval=structuredClone(quot.approval);
  expect(()=>run(s,{type:'market.attachment.set',payload:{kind:'quotation',id:q,fileIds:['missing-file-id']}},ctx)).toThrow('附件不存在');
  expect(quot.approval).toEqual(prevApproval);

  // 4) market.quotation.status validates acceptLineIds BEFORE mutating responseEvidence
  run(s,{type:'market.quotation.status',payload:{id:q,status:'Sent',evidence:'已发送'}},ctx);
  expect(()=>run(s,{type:'market.quotation.status',payload:{id:q,status:'Accepted',evidence:'误填证据',acceptLineIds:['missing-line']}},ctx)).toThrow('不在此报价中');
  expect(quot.responseEvidence).toBeFalsy();
  expect(quot.status).toBe('Sent');
 });
});

describe('Wave 6 P1-8 & P2-3: 新建产品成本权限、报价 skipLines 权限与版本守卫、季节作废全表引用扫描', () => {
  it('P1-8: market.product.save 新建产品无成本权限时拒绝非空非零 cost，允许空或 0 并落盘 0', () => {
    const { ctx, s } = setup();
    const noCostCtx: MistContext = { ...ctx, can: scope => scope === 'products:write' };
    expect(() => run(s, {
      type: 'market.product.save',
      payload: { input: { ...productInput, sku: 'W6-COST-DENY', cost: '12.50' } },
    }, noCostCtx)).toThrow(/没有产品成本修改权限/);
    expect(s.market.products).toHaveLength(0);

    const savedZero = run(s, {
      type: 'market.product.save',
      payload: { input: { ...productInput, sku: 'W6-COST-ZERO', cost: '0' } },
    }, noCostCtx).id!;
    expect(s.market.products.find(p => p.id === savedZero)?.cost).toBe('0');

    const savedEmpty = run(s, {
      type: 'market.product.save',
      payload: { input: { ...productInput, sku: 'W6-COST-EMPTY', cost: '' } },
    }, noCostCtx).id!;
    expect(s.market.products.find(p => p.id === savedEmpty)?.cost).toBe('0');
  });

  it('P2-3: market.quotation.skipLines 归属 quotations:write 并在存在更新版本时拦截', () => {
    expect(marketCommandPermission({ type: 'market.quotation.skipLines', payload: { id: 'q1', lineIds: ['l1'], reason: 'x' } })).toBe('quotations:write');
    expect(marketCommandExtraPermissions({ type: 'market.quotation.skipLines' })).toEqual([]);

    const { ctx, s } = setup();
    const p = run(s, { type: 'market.product.save', payload: { input: productInput } }, ctx).id!;
    const baseQuote = quoteInput(p);
    baseQuote.lines[0].cost = '0.01';
    const v1 = run(s, { type: 'market.quotation.save', payload: { input: baseQuote } }, ctx).id!;
    run(s, { type: 'market.quotation.status', payload: { id: v1, status: 'Sent', evidence: '已发' } }, ctx);
    run(s, { type: 'market.quotation.status', payload: { id: v1, status: 'Accepted', evidence: '已接受' } }, ctx);
    const lineId = s.market.quotations.find(q => q.id === v1)!.lines[0].id;

    // 无 quotations:write 权限拒绝
    expect(() => run(s, {
      type: 'market.quotation.skipLines',
      payload: { id: v1, lineIds: [lineId], reason: '越权测试' },
    }, { ...ctx, can: scope => scope === 'orders:write' })).toThrow(/报价办理权限/);

    // 若已存在未作废新版本 V2，旧版本 V1 不允许 skipLines
    const v2 = run(s, {
      type: 'market.quotation.save',
      payload: { input: { ...baseQuote, previousId: v1, validUntil: '2026-12-01' } },
    }, ctx).id!;
    expect(v2).toBeTruthy();
    expect(() => run(s, {
      type: 'market.quotation.skipLines',
      payload: { id: v1, lineIds: [lineId], reason: '旧版操作' },
    }, ctx)).toThrow(/已有新版本/);
  });

  it('P2-3: market.season.void 补扫 orders / quotations / products / devs 引用，存在任一引用均阻断作废', () => {
    const { ctx, s } = setup();
    const mkSeason = (code: string) => run(s, {
      type: 'market.season.save',
      payload: { input: { code, name: `季节-${code}`, startDate: '2027-01-01', endDate: '2027-06-30', status: 'Planning', milestones: [] } },
    }, ctx).id!;

    const sOrder = mkSeason('SS27');
    s.orders.push({ id: 'ord-s1', code: 'SO-S1', season: 'ss27' } as any);
    expect(() => run(s, { type: 'market.season.void', payload: { kind: 'season', id: sOrder, reason: '测试' } }, ctx)).toThrow(/订单 SO-S1/);

    const sQuote = mkSeason('AW27');
    s.market.quotations.push({ id: 'q-s1', code: 'QT-S1', season: 'AW27' } as any);
    expect(() => run(s, { type: 'market.season.void', payload: { kind: 'season', id: sQuote, reason: '测试' } }, ctx)).toThrow(/报价 QT-S1/);

    const sProd = mkSeason('SS28');
    s.market.products.push({ id: 'p-s1', sku: 'SKU-S1', season: 'SS28' } as any);
    expect(() => run(s, { type: 'market.season.void', payload: { kind: 'season', id: sProd, reason: '测试' } }, ctx)).toThrow(/产品 SKU-S1/);

    const sDev = mkSeason('AW28');
    s.devs.push({ id: 'd-s1', code: 'DEV-S1', name: '开发样', values: { season: 'aw28' } } as any);
    expect(() => run(s, { type: 'market.season.void', payload: { kind: 'season', id: sDev, reason: '测试' } }, ctx)).toThrow(/开发案 DEV-S1/);
  });
});
