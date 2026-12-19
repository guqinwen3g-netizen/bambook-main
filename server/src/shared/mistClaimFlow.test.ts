import {describe,it,expect} from 'vitest';
import {applyMistCommand,createMistState,type MistContext,type MistCommand,type MistState,type MistCompanyProfile} from './mistWorkspace';
import {getRequiredBusinessNumberPlan,getPlatformClaimSourceOptions,platformCreditRemaining,platformCreditEffectiveAmount,getExecutedClaimGoodsSource,type PlatformCredit} from './mistPlatform';
import {testClaimNumberConsumer,seedIssuedClaimSource} from './mistClaimTestFixtures';
import {prepareCreditDocumentSnapshot,creditDocumentFingerprint,creditSourceFingerprint,type MistCreditDocumentIssue} from './mistCreditDocuments';

function fixture(twoLines=false){
 let id=0;const ctx:MistContext={id:()=>`claim-flow-${++id}`,now:'2026-10-13T08:00:00Z',actorId:'business',actorName:'实际业务员',members:[{id:'business',name:'实际业务员',active:true,groups:['fabric','garment']}],consumeBusinessNumber:testClaimNumberConsumer('2026-10-13T08:00:00Z'),authority:{supplier:{},claimReviewerId:'reviewer',orderReviewerIds:{garment:['reviewer'],fabric:['reviewer']}}};let state=createMistState(ctx,'empty');
 const run=(command:MistCommand,actor=ctx)=>{const result=applyMistCommand(state,command,actor);state=result.state;return result.result;};
 run({type:'market.customer.create',payload:{input:{name:'实际客户',country:'CN',city:'上海',industry:'成衣',ownerId:'business',grade:'',currency:'USD',terms:'OA 30天',incoterm:'FOB',categories:'成衣',creditLimit:0,since:'2026-10-13'}}});
 run({type:'files.add',payload:{file:{id:'po',name:'PO.pdf',mimeType:'application/pdf',size:10,storageKey:'fixture/po',createdAt:ctx.now}}});
 const orderId=run({type:'order.create',payload:{type:'garment',customerId:state.customers[0].id,season:'AW',currency:'USD',due:'2026-12-01',ownerId:'business',governance:{kind:'external',poNumber:'WRITTEN-PO',confirmationFileIds:['po'],internalPurpose:'',receiver:'',paymentMethod:'OA',depositPercent:null,paymentNote:'发票后30天',incoterm:'FOB',deliveryPlace:'上海'},lines:[{fulfillmentMode:'cmt',cmtIncludedItems:[],name:'外套',style:'A',img:'coat',qty:twoLines?2:4,unit:'件',price:15},...(twoLines?[{fulfillmentMode:'cmt' as const,cmtIncludedItems:[],name:'衬衫',style:'B',img:'coat' as const,qty:2,unit:'件',price:15}]:[])]}}).orderId!;
 run({type:'order.governance.submit',payload:{orderId}});run({type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'核对书面合同和全部条目'}},{...ctx,actorId:'reviewer',actorName:'实际负责人'});
 const draft=run({type:'platform.invoice.save',payload:{orderId,due:'2026-12-31',amount:60,note:'原票未收款'}}).id!;const invoiceId=run({type:'platform.invoice.issue',payload:{id:draft}}).invoiceId!;seedIssuedClaimSource(state,invoiceId);
 const warehouseId=run({type:'fulfillment.claimInventory.warehouse.save',payload:{code:'WH-RET',name:'上海退货仓',address:'上海实际隔离区',active:true}}).id!;
 const claimId=run({type:'platform.claim.create',payload:{orderId,invoiceId,problem:'客户实际退回',fileIds:['po']}}).id!;
 const disposition=(amount:number,quantity:number,kind:'Allowance'|'ReturnRefund'='ReturnRefund',lineId?:string,productionId?:string)=>run({type:'platform.claim.disposition',payload:{claimId,kind,amount,quantity,unit:kind==='Allowance'?'':'件',returnDisposition:kind==='Allowance'?'':'Scrap',basis:'双方书面确认处置 '+amount,fileIds:['po'],...(lineId?{sourceLineId:lineId}:{}),...(productionId?{sourceProductionId:productionId}:{})}}).id!;
 const approve=(dispositionId:string)=>{run({type:'platform.claim.submit',payload:{id:dispositionId}});run({type:'platform.claim.decide',payload:{id:dispositionId,decision:'approved',note:'核对冻结来源并批准'}},{...ctx,actorId:'reviewer',actorName:'实际负责人'});};
 const execute=(dispositionId:string,warehouse=warehouseId)=>run({type:'platform.claim.execute',payload:{id:dispositionId,warehouseId:warehouse}});
 const receive=(goodsId:string,quantity:number,batch:string)=>run({type:'fulfillment.claimInventory.receive',payload:{goodsId,quantity,unit:'件',warehouseId,location:'退货隔离区',batchNumber:batch,ownership:'Owned',ownershipDate:'2026-10-13',ownershipEvidence:'客户书面确认货权转回我方',receivedAt:'2026-10-13',basis:'逐件点数签收',fileIds:['po']}});
 return{ctx,run,disposition,approve,execute,receive,orderId,invoiceId,warehouseId,claimId,get state(){return state;}};
}
function archive(f:ReturnType<typeof fixture>,credit:PlatformCredit):MistCreditDocumentIssue{
 const source=credit.sourceVersions!.at(-1)!,snapshot=prepareCreditDocumentSnapshot(f.state,credit.id,source.id,f.ctx),id=f.ctx.id(),fileId=f.ctx.id();return{creditId:credit.id,versionId:source.id,requestId:'issued-'+id,file:{id:fileId,name:credit.code+'-v'+source.version+'.pdf',mimeType:'application/pdf',size:20,storageKey:'fixture/'+fileId,createdAt:f.ctx.now},printVersion:{id,version:source.version,sourceVersionId:source.id,sourceFingerprint:creditSourceFingerprint(source),templateId:'mist.credit-note',templateVersion:snapshot.templateVersion,snapshot,snapshotFingerprint:creditDocumentFingerprint(snapshot),issuedAt:f.ctx.now,issuedById:f.ctx.actorId!,issuedBy:f.ctx.actorName,fileId,fileName:credit.code+'-v'+source.version+'.pdf',sha256:'a'.repeat(64),bytes:20}};
}
const profile:MistCompanyProfile={legalName:'实际出口公司',englishName:'ACTUAL EXPORTER',address:'上海实际地址',englishAddress:'Shanghai actual address',phone:'',email:'',taxId:'',customsCode:'',bankName:'实际银行',bankAccount:'实际账户',swift:'',defaultCurrency:'USD'};

describe('professional Claims source, common CN and return integration',()=>{
 it('fails closed when professional numbering is unavailable, never falls back to UUID',()=>{
  const f=fixture(),before=structuredClone(f.state);expect(()=>applyMistCommand(f.state,{type:'platform.claim.create',payload:{orderId:f.orderId,invoiceId:f.invoiceId,problem:'未配号段',fileIds:[]}},{...f.ctx,consumeBusinessNumber:undefined})).toThrow(/编号未配置/);expect(f.state).toEqual(before);
 });
 it('requires an exact physical source when same-unit lines or production branches are ambiguous',()=>{
  const f=fixture(true),draft=f.disposition(15,1),before=structuredClone(f.state);expect(()=>f.approve(draft)).toThrow(/准确商品/);expect(f.state).toEqual(before);
  const options=getPlatformClaimSourceOptions(f.state,f.claimId);expect(options).toHaveLength(2);expect(options.map(o=>o.style)).toEqual(['A','B']);
  const selected=f.disposition(15,1,'ReturnRefund',options[1].lineId,options[1].productionId);f.approve(selected);const d=f.state.platform.claims[0].dispositions.find(row=>row.id===selected)!;expect(d.goodsSource).toMatchObject({lineId:options[1].lineId,productionId:options[1].productionId,unit:'件',unitPrice:15,sourceQuantity:2,quantity:1});expect(JSON.parse(d.snapshot!).goodsSource).toEqual(d.goodsSource);
 });
 it('caps physical quantities on the exact CI branch rather than the same-unit order sum',()=>{
  const f=fixture(true),selected=getPlatformClaimSourceOptions(f.state,f.claimId)[0],first=f.disposition(15,2,'ReturnRefund',selected.lineId,selected.productionId);f.approve(first);f.execute(first);
  const next=f.disposition(15,1,'ReturnRefund',selected.lineId,selected.productionId),before=structuredClone(f.state);expect(()=>f.approve(next)).toThrow(/来源票准确条目/);expect(f.state).toEqual(before);expect(f.state.fulfillment.returnReceipts).toHaveLength(1);
 });
 it('rechecks the exact source capacity at execution after separate dispositions were approved',()=>{
  const f=fixture(),first=f.disposition(30,3),second=f.disposition(30,3);f.approve(first);f.approve(second);f.execute(first);const before=structuredClone(f.state);expect(()=>f.execute(second)).toThrow(/来源票准确条目/);expect(f.state).toEqual(before);expect(f.state.platform.claims[0].dispositions.find(row=>row.id===second)!.state).toBe('approved');expect(f.state.platform.credits[0].sourceVersions).toHaveLength(1);
 });
 it('rolls back all CN, RT and goods facts when execute selects no real active warehouse',()=>{
  const f=fixture(),d=f.disposition(30,2);f.approve(d);const before=structuredClone(f.state);expect(()=>f.execute(d,'missing')).toThrow(/真实启用的仓库/);expect(f.state).toEqual(before);expect(f.state.platform.credits).toEqual([]);expect(f.state.platform.claimGoods).toEqual([]);expect(f.state.fulfillment.stock).toEqual([]);
 });
 it('plans only the numbers actually needed and appends V2 to the same stable CN and RT accounts',()=>{
  const f=fixture(),first=f.disposition(15,1);f.approve(first);expect(getRequiredBusinessNumberPlan(f.state,{type:'platform.claim.execute',payload:{id:first}})).toEqual([{kind:'newGoods',prefix:'RT'},{kind:'newCommonCN',prefix:'CLM'}]);f.execute(first);
  const original=structuredClone(f.state.platform.credits[0]),rt=structuredClone(f.state.fulfillment.returnReceipts[0]),second=f.disposition(15,1);f.approve(second);expect(getRequiredBusinessNumberPlan(f.state,{type:'platform.claim.execute',payload:{id:second}})).toEqual([]);f.execute(second);
  const credit=f.state.platform.credits[0];expect(f.state.platform.credits).toHaveLength(1);expect(credit.id).toBe(original.id);expect(credit.code).toBe(original.code);expect(credit.amount).toBe(15);expect(platformCreditEffectiveAmount(credit)).toBe(30);expect(platformCreditRemaining(f.state,credit.id)).toBe(30);expect(credit.sourceVersions).toHaveLength(2);expect(credit.sourceVersions![0]).toEqual(original.sourceVersions![0]);expect(credit.sourceVersions![1]).toMatchObject({version:2,previousVersionId:original.currentVersionId,amount:30});expect(credit.sourceVersions![1].lines).toHaveLength(2);expect(f.state.fulfillment.returnReceipts).toHaveLength(1);expect(f.state.fulfillment.returnReceipts[0].id).toBe(rt.id);expect(f.state.fulfillment.returnReceipts[0].goodsIds).toHaveLength(2);expect(f.state.fulfillment.stock).toEqual([]);expect(getRequiredBusinessNumberPlan(f.state,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:1,date:'2026-10-13',reference:'bank'}})).toEqual([{kind:'refundPV',prefix:'PV'}]);
 });
 it('blocks partial-return refunds, accepts complete return for an unpaid CI and records exact PV without print prerequisite',()=>{
  const f=fixture(),d=f.disposition(30,2);f.approve(d);f.execute(d);const credit=f.state.platform.credits[0],goods=f.state.platform.claimGoods[0];f.receive(goods.id,1,'LOT-1');expect(f.state.platform.claimGoods[0].state).toBe('PartiallyReceived');expect(f.state.fulfillment.stock[0]).toMatchObject({sourceKind:'claimReturn',available:0,onHand:1,locked:1});
  const refund={type:'platform.credit.refund' as const,payload:{creditId:credit.id,amount:30,date:'2026-10-13',reference:'实际银行付款凭据'}};expect(()=>f.run(refund)).toThrow(/尚未收齐/);expect(f.state.payments).toEqual([]);f.receive(goods.id,1,'LOT-2');expect(f.state.platform.claimGoods[0].state).toBe('Received');expect(f.state.invoices[0].open).toBe(60);expect(f.state.allocations).toEqual([]);expect(f.state.receipts).toEqual([]);expect(credit.printVersions).toEqual([]);
  f.run(refund);expect(f.state.payments).toHaveLength(1);expect(f.state.payments[0]).toMatchObject({amount:30,currency:'USD'});expect(f.state.payments[0].code).toMatch(/^PV-2026-\d{4}$/);expect(platformCreditRemaining(f.state,credit.id)).toBe(0);expect(()=>f.run(refund)).toThrow(/余额/);expect(()=>f.run({type:'platform.claim.close',payload:{id:f.claimId}})).toThrow(/尚未报废/);
  for(const batch of [...f.state.fulfillment.receivedRecords])f.run({type:'fulfillment.claimInventory.scrap',payload:{goodsId:goods.id,receivedEventId:batch.id,basis:'批准报废执行',fileIds:['po']}});f.run({type:'platform.claim.close',payload:{id:f.claimId}});expect(f.state.platform.claims[0].state).toBe('Closed');expect(f.state.fulfillment.stock.every(stock=>stock.available===0&&stock.locked===0&&stock.onHand===0)).toBe(true);
 });
 it('keeps issued V1 company/customer/amount facts while V2 appends newly approved financial source',()=>{
  const f=fixture();f.state.settings.companyProfile=structuredClone(profile);const first=f.disposition(15,0,'Allowance');f.approve(first);f.execute(first);const original=f.state.platform.credits[0],artifact=archive(f,original);
  expect(()=>f.run({type:'platform.credit.issue',payload:{creditId:original.id,versionId:original.currentVersionId!}})).toThrow(/服务端归档/);
  f.run({type:'platform.credit.issue',payload:{creditId:original.id,versionId:original.currentVersionId!}},{...f.ctx,creditDocumentIssue:artifact} as MistContext);const issued=structuredClone(f.state.platform.credits[0].printVersions![0]);
  f.state.settings.companyProfile.legalName='变更后的公司';f.state.customers[0].name='变更后的客户';const second=f.disposition(10,0,'Allowance');f.approve(second);f.execute(second);
  const current=f.state.platform.credits[0];expect(current.sourceVersions).toHaveLength(2);expect(platformCreditEffectiveAmount(current)).toBe(25);expect(current.printVersions![0]).toEqual(issued);expect(issued.snapshot.issuer.legalName).toBe(profile.legalName);expect(issued.snapshot.customer.name).toBe('实际客户');expect(issued.snapshot.amount).toBe(15);expect(f.state.files.find(file=>file.id===issued.fileId)).toEqual(artifact.file);
  const v2=archive(f,current);f.run({type:'platform.credit.issue',payload:{creditId:current.id,versionId:current.currentVersionId!}},{...f.ctx,creditDocumentIssue:v2} as MistContext);expect(f.state.platform.credits[0].printVersions).toHaveLength(2);expect(f.state.platform.credits[0].printVersions![1].snapshot.amount).toBe(25);expect(f.state.platform.credits[0].printVersions![0]).toEqual(issued);
 });
 it('accepts unchanged frozen physical facts after JSON storage reorders object keys',()=>{
  const f=fixture(),d=f.disposition(15,1);f.approve(d);f.execute(d);const goods=f.state.platform.claimGoods[0];const sorted=(value:any):any=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,sorted(value[key])])):value;
  const stored=sorted(f.state) as MistState;expect(getExecutedClaimGoodsSource(stored,goods.id).source).toEqual(goods.source);const result=applyMistCommand(stored,{type:'fulfillment.claimInventory.receive',payload:{goodsId:goods.id,quantity:1,unit:'件',warehouseId:f.warehouseId,location:'真实隔离区',batchNumber:'DB-LOT',ownership:'Owned',ownershipDate:'2026-10-13',ownershipEvidence:'客户货权确认',receivedAt:'2026-10-13',basis:'实际签收',fileIds:['po']}},f.ctx);expect(result.state.platform.claimGoods[0].state).toBe('Received');
 });
 it('deducts an unambiguous executed legacy quantity without rewriting its source or making stock history',()=>{
  const f=fixture(),legacyClaim={id:'legacy-case',code:'CLM-HIST',orderId:f.orderId,invoiceId:f.invoiceId,problem:'历史已退回一件',fileIds:[],state:'Closed' as const,createdAt:f.ctx.now,dispositions:[{id:'legacy-d',kind:'ReturnRefund' as const,amount:15,quantity:1,unit:'件',returnDisposition:'Scrap' as const,basis:'历史事实',fileIds:[],state:'Executed' as const,goodsId:'legacy-g'}]},legacyGoods={id:'legacy-g',claimId:legacyClaim.id,dispositionId:'legacy-d',orderId:f.orderId,quantity:1,unit:'件',destination:'Scrap' as const,state:'Scrapped' as const,events:[]};f.state.platform.claims.push(legacyClaim);f.state.platform.claimGoods.push(legacyGoods);const original=structuredClone(legacyGoods);
  const oversized=f.disposition(60,4);expect(()=>f.approve(oversized)).toThrow(/来源票准确条目/);const valid=f.disposition(30,2);f.approve(valid);f.execute(valid);expect(f.state.platform.claimGoods.find(row=>row.id===legacyGoods.id)).toEqual(original);expect(f.state.fulfillment.stock).toEqual([]);expect(f.state.fulfillment.returnReceipts[0].goodsIds).toEqual([f.state.platform.claims.find(row=>row.id===f.claimId)!.dispositions.find(row=>row.id===valid)!.goodsId]);
 });
 it('refuses ambiguous or invalid historical quantities instead of picking a same-unit line',()=>{
  const f=fixture(true);f.state.platform.claims.push({id:'legacy-case',code:'HISTORY',orderId:f.orderId,invoiceId:f.invoiceId,problem:'历史退回缺少条目',fileIds:[],state:'Closed',createdAt:f.ctx.now,dispositions:[{id:'legacy-d',kind:'ReturnRefund',amount:15,quantity:1,unit:'件',returnDisposition:'Scrap',basis:'历史',fileIds:[],state:'Executed',goodsId:'legacy-g'}]});f.state.platform.claimGoods.push({id:'legacy-g',claimId:'legacy-case',dispositionId:'legacy-d',orderId:f.orderId,quantity:1,unit:'件',destination:'Scrap',state:'Scrapped',events:[]});const source=getPlatformClaimSourceOptions(f.state,f.claimId)[0],next=f.disposition(15,1,'ReturnRefund',source.lineId,source.productionId),before=structuredClone(f.state);expect(()=>f.approve(next)).toThrow(/多个同单位分支/);expect(f.state).toEqual(before);
  f.state.platform.claimGoods[0].quantity=-1;expect(()=>f.approve(next)).toThrow(/历史已执行数量/);
 });
 it('does not settle a tampered common-account amount or version projection',()=>{
  const f=fixture(),d=f.disposition(15,0,'Allowance');f.approve(d);f.execute(d);const credit=f.state.platform.credits[0];credit.currentAmount=30;const before=structuredClone(f.state);expect(()=>f.run({type:'platform.credit.refund',payload:{creditId:credit.id,amount:20,date:'2026-10-13',reference:'不能以坏投影超付'}})).toThrow(/冻结版本链/);expect(f.state).toEqual(before);expect(f.state.payments).toEqual([]);
 });
 it.each([true,false])('refuses status-only fulfillment with accurateSource=%s and preserves saved history',hasSource=>{
  const f=fixture(),d=f.disposition(15,1);f.approve(d);f.execute(d);const goods=f.state.platform.claimGoods[0];if(!hasSource)delete goods.source;const original=structuredClone(f.state);
  for(const state of ['Received','PartiallyReceived','Scrapped','Repairing','Ready','Dispatched'] as const)expect(()=>f.run({type:'platform.goods.transition',payload:{id:goods.id,state,basis:'备注不能制造仓储或放行事实',fileIds:['po']}} as any)).toThrow(/未知平台操作/);
  expect(f.state).toEqual(original);expect(f.state.fulfillment.stock).toEqual([]);expect(f.state.payments).toEqual([]);
 });
 it('keeps an oversized unsubmitted draft, corrects the same ID and only then freezes the approved quantity',()=>{
  const f=fixture();f.state.platform.claims.push({id:'previous-case',code:'HISTORY',orderId:f.orderId,invoiceId:f.invoiceId,problem:'历史退回1件',fileIds:[],state:'Closed',createdAt:f.ctx.now,dispositions:[{id:'previous-d',kind:'ReturnRefund',amount:15,quantity:1,unit:'件',returnDisposition:'Scrap',basis:'历史已完成',fileIds:[],state:'Executed',goodsId:'previous-g'}]});f.state.platform.claimGoods.push({id:'previous-g',claimId:'previous-case',dispositionId:'previous-d',orderId:f.orderId,quantity:1,unit:'件',destination:'Scrap',state:'Scrapped',events:[]});
  const source=getPlatformClaimSourceOptions(f.state,f.claimId)[0],id=f.disposition(30,4,'ReturnRefund',source.lineId,source.productionId),before=structuredClone(f.state);expect(()=>f.run({type:'platform.claim.submit',payload:{id}})).toThrow(/来源票准确条目/);expect(f.state).toEqual(before);expect(f.state.platform.claims[0].dispositions[0]).toMatchObject({id,state:'Draft',quantity:4});
  f.run({type:'platform.claim.updateDraft',payload:{id,kind:'ReturnRefund',amount:30,quantity:2,unit:'件',sourceLineId:source.lineId,sourceProductionId:source.productionId,returnDisposition:'Scrap',basis:'修正真实退回量为2件',fileIds:['po']}});
  expect(f.state.platform.claims.find(c=>c.id===f.claimId)!.dispositions).toHaveLength(1);expect(f.state.platform.claims.find(c=>c.id===f.claimId)!.dispositions[0]).toMatchObject({id,state:'Draft',quantity:2,amount:30});const audit=f.state.events.find(e=>(e as any).audit?.dispositionId===id) as any;expect(audit.audit).toMatchObject({action:'claim.disposition.updateDraft',actorId:'business',before:{quantity:4,amount:30},after:{quantity:2,amount:30}});expect(audit.actor).toBe('实际业务员');expect(f.state.platform.credits).toEqual([]);expect(f.state.platform.claims.find(c=>c.id===f.claimId)!.dispositions[0].snapshot).toBeUndefined();
  f.approve(id);f.execute(id);const d=f.state.platform.claims.find(c=>c.id===f.claimId)!.dispositions[0];expect(d.goodsSource).toMatchObject({quantity:2,unitPrice:15,sourceQuantity:4});expect(JSON.parse(d.snapshot!).quantity).toBe(2);expect(f.state.platform.credits[0].amount).toBe(30);
 });
 it.each(['pending','approved','rejected','Executed'] as const)('refuses editing a %s disposition and retains its real submitted/decision facts',status=>{
  const f=fixture(),id=f.disposition(30,2);f.run({type:'platform.claim.submit',payload:{id}});if(status!=='pending')f.run({type:'platform.claim.decide',payload:{id,decision:status==='rejected'?'rejected':'approved',note:'真实审批决定'}},{...f.ctx,actorId:'reviewer',actorName:'实际负责人'});if(status==='Executed')f.execute(id);const before=structuredClone(f.state);expect(()=>f.run({type:'platform.claim.updateDraft',payload:{id,kind:'ReturnRefund',amount:30,quantity:1,unit:'件',returnDisposition:'Scrap',basis:'不能覆盖历史',fileIds:['po']}})).toThrow(/未提交.*草稿|审批/);expect(f.state).toEqual(before);
 });
 it('retains the unsubmitted draft when attachment validation fails',()=>{
  const f=fixture(),id=f.disposition(30,2),before=structuredClone(f.state);expect(()=>f.run({type:'platform.claim.updateDraft',payload:{id,kind:'ReturnRefund',amount:30,quantity:1,unit:'件',returnDisposition:'Scrap',basis:'新依据',fileIds:['foreign-file']}})).toThrow(/附件/);expect(f.state).toEqual(before);
 });
 it('preserves legacy financial records without implicit common-account or inventory migration',()=>{
  const f=fixture(),legacy={id:'legacy-cn',code:'CN-HISTORY',claimId:f.claimId,dispositionId:'historical-d',customerId:f.state.customers[0].id,currency:'USD',amount:7,createdAt:f.ctx.now};f.state.platform.credits.push(legacy);const original=structuredClone(legacy),next=f.disposition(10,0,'Allowance');f.approve(next);const before=structuredClone(f.state);expect(()=>f.execute(next)).toThrow(/旧版贷项账户/);expect(f.state).toEqual(before);expect(f.state.platform.credits[0]).toEqual(original);expect(platformCreditEffectiveAmount(legacy)).toBe(7);
 });
 it('W92 B1: rejects unsupported kind/returnDisposition combinations across draft, updateDraft, submit, and execute',()=>{
  const f=fixture(),before=structuredClone(f.state);
  const badCases:Array<['ReturnRefund'|'Replace'|'Repair','Scrap'|'Replace'|'Repair']>=[
   ['ReturnRefund','Replace'],['ReturnRefund','Repair'],
   ['Replace','Replace'],['Replace','Repair'],
   ['Repair','Scrap'],['Repair','Replace'],
  ];
  for(const [kind,returnDisposition] of badCases){
   expect(()=>f.run({type:'platform.claim.disposition',payload:{claimId:f.claimId,kind,amount:kind==='ReturnRefund'?15:0,quantity:1,unit:'件',returnDisposition,basis:'不兼容去向',fileIds:['po']}})).toThrow(/退回去向|报废去向/);
  }
  expect(f.state).toEqual(before);
  // Allowance clears returnDisposition cleanly; supported pairs succeed
  const aId=f.run({type:'platform.claim.disposition',payload:{claimId:f.claimId,kind:'Allowance',amount:10,quantity:0,unit:'',returnDisposition:'Scrap',basis:'折让不退货',fileIds:['po']}}).id!;
  expect(f.state.platform.claims[0].dispositions.find(d=>d.id===aId)!.returnDisposition).toBe('');
  const rId=f.run({type:'platform.claim.disposition',payload:{claimId:f.claimId,kind:'Replace',amount:0,quantity:1,unit:'件',returnDisposition:'Scrap',basis:'换货报废',fileIds:['po']}}).id!;
  expect(()=>f.run({type:'platform.claim.updateDraft',payload:{id:rId,kind:'Replace',amount:0,quantity:1,unit:'件',returnDisposition:'Replace',basis:'改为不兼容',fileIds:['po']}})).toThrow(/报废/);
  // Historical incompatible Draft/approved records are blocked on submit and execute without mutation
  const claim=f.state.platform.claims[0];
  claim.dispositions.push({id:'hist-draft',kind:'Replace',amount:0,quantity:1,unit:'件',returnDisposition:'Replace',basis:'历史草稿',fileIds:['po'],state:'Draft'});
  const snapBeforeSubmit=structuredClone(f.state);
  expect(()=>f.run({type:'platform.claim.submit',payload:{id:'hist-draft'}})).toThrow(/报废/);
  expect(f.state).toEqual(snapBeforeSubmit);
  claim.dispositions.push({id:'hist-approved',kind:'Repair',amount:0,quantity:1,unit:'件',returnDisposition:'Scrap',basis:'历史已批',fileIds:['po'],state:'approved',reviewDecision:'approved',requesterId:'business',reviewerId:'reviewer',submittedAt:f.ctx.now,snapshot:JSON.stringify({kind:'Repair',amount:0,quantity:1,unit:'件',destination:'Scrap',basis:'历史已批'})});
  const snapBeforeExec=structuredClone(f.state);
  expect(()=>f.execute('hist-approved')).toThrow(/返修/);
  expect(f.state).toEqual(snapBeforeExec);
 });
 it('W92 R2 B1: allows repairing historical incompatible Draft dispositions via updateDraft while preserving real before audit values',()=>{
  const f=fixture(),claim=f.state.platform.claims[0];
  claim.dispositions.push(
   {id:'hist-rep',kind:'Replace',amount:0,quantity:1,unit:'件',returnDisposition:'Replace',basis:'旧换货草稿',fileIds:['po'],state:'Draft'},
   {id:'hist-fix',kind:'Repair',amount:0,quantity:2,unit:'件',returnDisposition:'Scrap',basis:'旧返修草稿',fileIds:['po'],state:'Draft'},
   {id:'hist-allow',kind:'Allowance',amount:10,quantity:0,unit:'',returnDisposition:'Scrap',basis:'旧折让草稿',fileIds:['po'],state:'Draft'},
  );
  f.run({type:'platform.claim.updateDraft',payload:{id:'hist-rep',kind:'Replace',amount:0,quantity:1,unit:'件',returnDisposition:'Scrap',basis:'修正为报废去向',fileIds:['po']}});
  f.run({type:'platform.claim.updateDraft',payload:{id:'hist-fix',kind:'Repair',amount:0,quantity:2,unit:'件',returnDisposition:'Repair',basis:'修正为返修去向',fileIds:['po']}});
  f.run({type:'platform.claim.updateDraft',payload:{id:'hist-allow',kind:'Allowance',amount:12,quantity:0,unit:'',returnDisposition:'',basis:'修正折让金额',fileIds:['po']}});
  const updated=f.state.platform.claims[0];
  expect(updated.dispositions.find(d=>d.id==='hist-rep')!.returnDisposition).toBe('Scrap');
  expect(updated.dispositions.find(d=>d.id==='hist-fix')!.returnDisposition).toBe('Repair');
  expect(updated.dispositions.find(d=>d.id==='hist-allow')!.returnDisposition).toBe('');
  const repAudit=f.state.events.find(e=>(e as any).audit?.dispositionId==='hist-rep') as any;
  const fixAudit=f.state.events.find(e=>(e as any).audit?.dispositionId==='hist-fix') as any;
  const allowAudit=f.state.events.find(e=>(e as any).audit?.dispositionId==='hist-allow') as any;
  expect(repAudit.audit.before).toMatchObject({kind:'Replace',returnDisposition:'Replace',quantity:1,basis:'旧换货草稿'});
  expect(fixAudit.audit.before).toMatchObject({kind:'Repair',returnDisposition:'Scrap',quantity:2,basis:'旧返修草稿'});
  expect(allowAudit.audit.before).toMatchObject({kind:'Allowance',returnDisposition:'Scrap',amount:10,basis:'旧折让草稿'});
 });
 it('W92 N3: platform.bom.save copies only whitelisted PlatformBomLine fields and trims strings',()=>{
  const f=fixture();
  const id=f.run({type:'platform.bom.save',payload:{orderId:f.orderId,description:'白名单测试BOM',currency:'USD',lines:[{description:'  主面料  ',quantity:2,unit:'  米  ',wastagePercent:3,unitCost:10,extraSecret:'should-drop'} as any],labor:5,overhead:2}}).id!;
  const saved=f.state.platform.boms.find(b=>b.id===id)!;
  expect(saved.lines).toEqual([{description:'主面料',quantity:2,unit:'米',wastagePercent:3,unitCost:10}]);
  expect(Object.keys(saved.lines[0]).sort()).toEqual(['description','quantity','unit','unitCost','wastagePercent']);
 });
});
