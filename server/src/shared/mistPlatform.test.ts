import {describe,it,expect} from 'vitest';
import {seedIssuedClaimSource,testClaimNumberConsumer} from './mistClaimTestFixtures';
import {applyMistCommand,createMistState,mistPaymentReverseBlock,type MistContext,type MistState} from './mistWorkspace';
import { MistCommandError } from './mistWorkspacePure';
import {applyPlatformCommand,calculatePlatformBom,calculatePlatformPricing,getExecutedClaimGoodsSource,getPlatformClaimSourceOptions,isCreditApplicationActive,platformBusinessDate,getPlatformReviews,platformCommandPermission,platformCreditAppliedMinor,platformCreditRemaining,roundHalfUpToCentsText,type PlatformCommand} from './mistPlatform';
function fixture(){let i=0;const c:MistContext={id:()=>`platform-${++i}`,now:'2026-10-13T08:00:00.000Z',actorName:'业务员',actorId:'sales',members:[{id:'sales',name:'业务员',active:true,groups:['fabric','garment']}],consumeBusinessNumber:testClaimNumberConsumer('2026-10-13T08:00:00.000Z'),authority:{supplier:{},claimReviewerId:'leader',orderReviewerIds:{garment:['leader'],fabric:['leader']}}};let state=createMistState(c,'empty');state.customers.push({id:'customer',name:'真实客户',code:'C1',country:'CN',city:'',industry:'',owner:'业务员',ownerId:'sales',grade:'A',currency:'USD',terms:'',incoterm:'FOB',categories:'',creditLimit:1000,since:'2026-01-01'});state=applyMistCommand(state,{type:'order.create',payload:{type:'garment',customerId:'customer',season:'AW',currency:'USD',due:'2026-11-10',ownerId:'sales',lines:[{fulfillmentMode:'cmt',cmtIncludedItems:[],name:'成衣',style:'A',img:'coat',qty:10,unit:'件',price:10}]}},c).state;return{c,state,orderId:state.orders[0].id};}
const run=(state:MistState,command:PlatformCommand,c:MistContext)=>applyMistCommand(state,command,c);
function orderApprovalFixture(status:'draft'|'pending'|'approved'='approved'){
 const f=fixture();f.state.files.push({id:'written-po',name:'po.pdf',mimeType:'application/pdf',size:4,storageKey:'workspace/written-po',createdAt:f.c.now});
 let state=applyMistCommand(f.state,{type:'order.governance.saveDraft',payload:{orderId:f.orderId,input:{kind:'external',poNumber:'PLATFORM-PO',confirmationFileIds:['written-po'],internalPurpose:'',receiver:'',paymentMethod:'TT',depositPercent:30,preShipmentPercent:30,paymentNote:'T/T 30/70',incoterm:'FOB',deliveryPlace:'上海'}}},f.c).state;
 if(status!=='draft')state=applyMistCommand(state,{type:'order.governance.submit',payload:{orderId:f.orderId}},f.c).state;
 if(status==='approved')state=applyMistCommand(state,{type:'order.governance.decide',payload:{id:f.orderId,decision:'approved',note:'核对PO与全部条目'}},{...f.c,actorId:'leader',actorName:'授权负责人'}).state;
 return{...f,state};
}
function invoiceFixture(){const f=orderApprovalFixture();let r=run(f.state,{type:'platform.invoice.save',payload:{orderId:f.orderId,due:'2026-11-11',amount:100,note:''}},f.c);r=run(r.state,{type:'platform.invoice.issue',payload:{id:r.result.id!}},f.c);seedIssuedClaimSource(r.state,r.result.invoiceId as string);const prepared=applyMistCommand(r.state,{type:'fulfillment.claimInventory.warehouse.save',payload:{code:'WAREHOUSE',name:'真实退回仓',address:'上海退回现场',active:true}},f.c);return{...f,state:prepared.state,invoiceId:r.result.invoiceId as string,warehouseId:prepared.result.id!};}
describe('platform order invoice issuance governance',()=>{
 it('does not create sales invoices or issue retained drafts for internal orders',()=>{
  const f=fixture(),contract=f.state.orders[0].governance!.contract;contract.kind='internal';contract.internalPurpose='Internal supply';contract.receiver='Production team';
  const before=structuredClone(f.state);
  expect(()=>run(f.state,{type:'platform.invoice.save',payload:{orderId:f.orderId,due:'2026-11-11',amount:100,note:''}},f.c)).toThrow('内部订单不生成销售发票');
  expect(f.state).toEqual(before);
  f.state.platform.invoiceDrafts.push({id:'retained-internal',orderId:f.orderId,due:'2026-11-11',amount:100,note:'',state:'Draft',createdAt:f.c.now});
  expect(()=>run(f.state,{type:'platform.invoice.issue',payload:{id:'retained-internal'}},f.c)).toThrow('内部订单不生成销售发票');
  expect(f.state.invoices).toEqual([]);expect(f.state.platform.invoiceDrafts[0].state).toBe('Draft');
 });
 it.each(['draft','pending'] as const)('permits preparation but atomically refuses issuing against a %s order',status=>{
  const f=orderApprovalFixture(status);
  const prepared=run(f.state,{type:'platform.invoice.save',payload:{orderId:f.orderId,due:'2026-11-11',amount:100,note:'预备票据'}},f.c);
  const before=structuredClone(prepared.state);
  expect(prepared.state.platform.invoiceDrafts[0].state).toBe('Draft');
  expect(()=>run(prepared.state,{type:'platform.invoice.issue',payload:{id:prepared.result.id!}},f.c)).toThrow(/主单尚未批准/);
  expect(prepared.state).toEqual(before);expect(prepared.state.invoices).toEqual([]);
 });
 it('refuses a historical order without a verified main approval',()=>{
  const f=fixture();delete f.state.orders[0].governance;
  const prepared=run(f.state,{type:'platform.invoice.save',payload:{orderId:f.orderId,due:'2026-11-11',amount:100,note:'历史订单票据草稿'}},f.c);
  expect(()=>run(prepared.state,{type:'platform.invoice.issue',payload:{id:prepared.result.id!}},f.c)).toThrow(/主单尚未批准/);
  expect(prepared.state.platform.invoiceDrafts[0].state).toBe('Draft');expect(prepared.state.invoices).toEqual([]);
 });
 it('refuses stale approved commercial facts without creating AR or consuming the invoice draft',()=>{
  const f=orderApprovalFixture();f.state.orderLines[0].price=11;
  const prepared=run(f.state,{type:'platform.invoice.save',payload:{orderId:f.orderId,due:'2026-11-11',amount:100,note:'已批准来源但商业事实过期'}},f.c);
  const before=structuredClone(prepared.state);
  expect(()=>run(prepared.state,{type:'platform.invoice.issue',payload:{id:prepared.result.id!}},f.c)).toThrow(/批准快照不一致/);
  expect(prepared.state).toEqual(before);expect(prepared.state.platform.invoiceDrafts[0].invoiceId).toBeUndefined();
 });
 it('issues AR for the canonically approved order exactly once, preserving actual currency and invoice due',()=>{
  const f=orderApprovalFixture();const prepared=run(f.state,{type:'platform.invoice.save',payload:{orderId:f.orderId,due:'2026-11-11',amount:100,note:'真实批准合同票据'}},f.c);
  const issued=run(prepared.state,{type:'platform.invoice.issue',payload:{id:prepared.result.id!}},f.c);
  expect(issued.state.invoices).toHaveLength(1);expect(issued.state.invoices[0]).toMatchObject({orderId:f.orderId,amount:100,open:100,currency:'USD',due:'2026-11-11'});
  expect(issued.state.platform.invoiceDrafts[0]).toMatchObject({state:'Issued',invoiceId:issued.result.invoiceId});
  expect(()=>run(issued.state,{type:'platform.invoice.issue',payload:{id:prepared.result.id!}},f.c)).toThrow(/重复/);
  expect(issued.state.invoices).toHaveLength(1);expect(issued.state.receipts).toEqual([]);
 });
});

describe('case fact files and frozen review evidence',()=>{
 function evidenceFixture(){
  const f=invoiceFixture();f.state.files.push({id:'refund-proof',name:'refund-proof.pdf',mimeType:'application/pdf',size:8,storageKey:'fixture/refund-proof',createdAt:f.c.now},{id:'later-proof',name:'later-proof.pdf',mimeType:'application/pdf',size:8,storageKey:'fixture/later-proof',createdAt:f.c.now});
  const created=run(f.state,{type:'platform.claim.create',payload:{orderId:f.orderId,invoiceId:f.invoiceId,problem:'实物退货事实',fileIds:['written-po']}},f.c);
  return{...f,state:created.state,claimId:created.result.id!};
 }
 it('appends existing workspace files once, preserves the old facts and records only actual additions',()=>{
  const f=evidenceFixture(),command:PlatformCommand={type:'platform.claim.attachFiles',payload:{id:f.claimId,fileIds:['refund-proof','refund-proof','written-po']}};
  const added=run(f.state,command,f.c),repeated=run(added.state,command,f.c);
  expect(added.result.added).toBe(1);expect(repeated.result.added).toBe(0);expect(repeated.state.platform.claims[0].fileIds).toEqual(['written-po','refund-proof']);
  const events=repeated.state.events.filter(event=>event.entityId===f.claimId&&event.text.startsWith('补充 '));expect(events).toHaveLength(1);expect(events[0].fileIds).toEqual(['refund-proof']);
  expect(platformCommandPermission(command)).toBe('aftersales:write');
 });
 it.each(['Closed','Cancelled'] as const)('refuses new attachments for a %s case and missing files without partial append',state=>{
  const f=evidenceFixture();f.state.platform.claims[0].state=state;const before=structuredClone(f.state);
  expect(()=>run(f.state,{type:'platform.claim.attachFiles',payload:{id:f.claimId,fileIds:['refund-proof']}},f.c)).toThrow(/已结束/);expect(f.state).toEqual(before);
  f.state.platform.claims[0].state='Registered';expect(()=>run(f.state,{type:'platform.claim.attachFiles',payload:{id:f.claimId,fileIds:['refund-proof','foreign-file']}},f.c)).toThrow(/附件不存在/);
  expect(f.state.platform.claims[0].fileIds).toEqual(['written-po']);
 });
 it('freezes case plus disposition evidence at submit and excludes later case additions from the pending review',()=>{
  const f=evidenceFixture();let next=run(f.state,{type:'platform.claim.attachFiles',payload:{id:f.claimId,fileIds:['refund-proof']}},f.c);
  next=run(next.state,{type:'platform.claim.disposition',payload:{claimId:f.claimId,kind:'ReturnRefund',amount:15,quantity:1,unit:'件',returnDisposition:'Scrap',basis:'客户已核实退款1件',fileIds:['written-po']}},f.c);const id=next.result.id!;
  next=run(next.state,{type:'platform.claim.submit',payload:{id}},f.c);const submitted=structuredClone(next.state.platform.claims[0].dispositions[0]);
  expect(submitted.fileIds).toEqual(['written-po']);expect(submitted.reviewFileIds).toEqual(['written-po','refund-proof']);expect(JSON.parse(submitted.snapshot!).attachments).toEqual(['po.pdf','refund-proof.pdf']);
  next=run(next.state,{type:'platform.claim.attachFiles',payload:{id:f.claimId,fileIds:['later-proof']}},f.c);
  expect(next.state.platform.claims[0].dispositions[0]).toEqual(submitted);expect(getPlatformReviews(next.state)[0].fileIds).toEqual(['written-po','refund-proof']);
  next=run(next.state,{type:'platform.claim.decide',payload:{id,decision:'approved',note:'仅依据提交时冻结的事实'}},{...f.c,actorId:'leader'});
  expect(next.state.platform.claims[0].dispositions[0].basis).toBe(submitted.basis);expect(next.state.platform.claims[0].dispositions[0].snapshot).toBe(submitted.snapshot);
 });
});

describe('claim approval return notifications and business work',()=>{
 function pending(){
  const f=invoiceFixture();let next=run(f.state,{type:'platform.claim.create',payload:{orderId:f.orderId,invoiceId:f.invoiceId,problem:'审批回程验收',fileIds:['written-po']}},f.c);const claimId=next.result.id!;
  next=run(next.state,{type:'platform.claim.disposition',payload:{claimId,kind:'ReturnRefund',amount:15,quantity:1,unit:'件',returnDisposition:'Scrap',basis:'客户确认退货退款',fileIds:['written-po']}},f.c);const dispositionId=next.result.id!;
  next=run(next.state,{type:'platform.claim.submit',payload:{id:dispositionId}},f.c);
  return{...f,state:next.state,claimId,dispositionId,reviewer:{...f.c,actorId:'leader',actorName:'实际售后负责人'}};
 }
 it('emits one exact approval return and an undated execution task without creating financial facts',()=>{
  const f=pending(),before=structuredClone(f.state.platform.claims[0].dispositions[0]),result=run(f.state,{type:'platform.claim.decide',payload:{id:f.dispositionId,decision:'approved',note:'核对退货事实通过'}},f.reviewer);
  const notifications=result.state.notifications.filter(row=>row.target.view==='claims'&&row.target.id===f.claimId),tasks=result.state.tasks.filter(row=>row.kind==='claim-execution:'+f.dispositionId);
  expect(notifications).toHaveLength(1);expect(notifications[0]).toMatchObject({category:'general',readAt:null,at:f.c.now,target:{view:'claims',id:f.claimId}});expect(notifications[0].detail).toContain('实际售后负责人');expect(notifications[0].detail).toContain('核对退货事实通过');
  expect(tasks).toHaveLength(1);expect(tasks[0]).toMatchObject({due:'',done:false,target:{view:'claims',id:f.claimId}});expect(tasks[0].title).toContain('生成售后履行单据');
  expect(result.state.platform.credits).toEqual([]);expect(result.state.payments).toEqual([]);expect(result.state.platform.claims[0].dispositions[0].snapshot).toBe(before.snapshot);
  expect(()=>run(result.state,{type:'platform.claim.decide',payload:{id:f.dispositionId,decision:'approved',note:'重复决定'}},f.reviewer)).toThrow(/不在待审批/);
  expect(result.state.tasks.filter(row=>row.kind==='claim-execution:'+f.dispositionId)).toHaveLength(1);
 });
 it('keeps rejection work until the actual rejected disposition is revised, not merely another draft added',()=>{
  const f=pending();let result=run(f.state,{type:'platform.claim.decide',payload:{id:f.dispositionId,decision:'rejected',note:'请修订退货依据'}},f.reviewer);
  const revisionKind='claim-revision:'+f.dispositionId;expect(result.state.tasks.find(task=>task.kind===revisionKind)?.done).toBe(false);expect(result.state.notifications[0].detail).toContain('请修订退货依据');
  const input={claimId:f.claimId,kind:'ReturnRefund' as const,amount:15,quantity:1,unit:'件',returnDisposition:'Scrap' as const,basis:'补全的退货事实',fileIds:['written-po']};
  result=run(result.state,{type:'platform.claim.disposition',payload:input},f.c);expect(result.state.tasks.find(task=>task.kind===revisionKind)?.done).toBe(false);
  result=run(result.state,{type:'platform.claim.disposition',payload:{...input,revisesId:f.dispositionId}},f.c);expect(result.state.tasks.find(task=>task.kind===revisionKind)?.done).toBe(true);expect(result.state.platform.claims[0].dispositions[0].supersededById).toBe(result.result.id);
 });
 it('completes execution work only after successful fulfillment creation',()=>{
  const f=pending();let result=run(f.state,{type:'platform.claim.decide',payload:{id:f.dispositionId,decision:'approved',note:'通过'}},f.reviewer);
  result=run(result.state,{type:'platform.claim.execute',payload:{id:f.dispositionId,warehouseId:f.warehouseId}},f.c);expect(result.state.tasks.find(task=>task.kind==='claim-execution:'+f.dispositionId)?.done).toBe(true);expect(result.state.platform.credits[0].amount).toBe(15);expect(result.state.payments).toEqual([]);
 });
 it('cancels approved unexecuted work without creating a credit or refund',()=>{
  const f=pending();let result=run(f.state,{type:'platform.claim.decide',payload:{id:f.dispositionId,decision:'approved',note:'仅审批回程验收'}},f.reviewer);
  result=run(result.state,{type:'platform.claim.cancel',payload:{id:f.claimId,reason:'验收后撤销未执行案件'}},f.c);expect(result.state.tasks.filter(task=>task.target.id===f.claimId).every(task=>task.done)).toBe(true);expect(result.state.platform.credits).toEqual([]);expect(result.state.payments).toEqual([]);
 });
 it('completes the remaining revision work when a rejected-only case is legally closed',()=>{
  const f=pending();let result=run(f.state,{type:'platform.claim.decide',payload:{id:f.dispositionId,decision:'rejected',note:'不采纳该处置'}},f.reviewer);
  result=run(result.state,{type:'platform.claim.close',payload:{id:f.claimId}},f.c);expect(result.state.platform.claims[0].state).toBe('Closed');expect(result.state.tasks.find(task=>task.kind==='claim-revision:'+f.dispositionId)?.done).toBe(true);
 });
 it('does not synthesize historical approval notifications or work during an unrelated command',()=>{
  const f=pending();let result=run(f.state,{type:'platform.claim.decide',payload:{id:f.dispositionId,decision:'approved',note:'历史已批准'}},f.reviewer);result.state.notifications=[];result.state.tasks=[];
  result=run(result.state,{type:'platform.claim.attachFiles',payload:{id:f.claimId,fileIds:['written-po']}},f.c);expect(result.state.notifications).toEqual([]);expect(result.state.tasks).toEqual([]);
 });
});
function approvedClaim(kind:'Allowance'|'ReturnRefund'|'Replace'|'Repair'='Allowance'){const f=invoiceFixture();let r=run(f.state,{type:'platform.claim.create',payload:{orderId:f.orderId,invoiceId:f.invoiceId,problem:'实物缺陷',fileIds:[]}},f.c),claimId=r.result.id!;r=run(r.state,{type:'platform.claim.disposition',payload:{claimId,kind,amount:kind==='Allowance'||kind==='ReturnRefund'?20:0,quantity:kind==='Allowance'?0:2,unit:kind==='Allowance'?'':'件',returnDisposition:kind==='Allowance'?'':kind==='Repair'?'Repair':'Scrap',basis:'双方确认凭据',fileIds:[]}},f.c);const dispositionId=r.result.id!;r=run(r.state,{type:'platform.claim.submit',payload:{id:dispositionId}},f.c);r=run(r.state,{type:'platform.claim.decide',payload:{id:dispositionId,decision:'approved',note:'核实同意'}},{...f.c,actorId:'leader'});return{...f,state:r.state,claimId,dispositionId};}
describe('Mist platform business evidence',()=>{
 it('links a revised rejected disposition and prevents resubmitting the superseded proposal',()=>{const f=approvedClaim();let state=structuredClone(f.state);const old=state.platform.claims[0].dispositions[0];old.state='rejected';old.reviewDecision='rejected';old.decisionNote='调整折让金额';const revised=run(state,{type:'platform.claim.disposition',payload:{claimId:f.claimId,revisesId:old.id,kind:'Allowance',amount:10,quantity:0,unit:'',returnDisposition:'',basis:'按退回意见修订',fileIds:[]}} as any,f.c);state=revised.state;const previous=state.platform.claims[0].dispositions[0];expect(previous.supersededById).toBe(revised.result.id);expect(state.platform.claims[0].dispositions[1].supersedesId).toBe(old.id);expect(()=>run(state,{type:'platform.claim.submit',payload:{id:old.id}},f.c)).toThrow(/修订/);const submitted=run(state,{type:'platform.claim.submit',payload:{id:revised.result.id!}},f.c);expect(submitted.state.platform.claims[0].dispositions[1].state).toBe('pending');expect(getPlatformReviews(submitted.state).find(t=>t.entityId===old.id)?.status).toBe('rejected');});
 it('cancels all unexecuted child dispositions and retains their approval evidence',()=>{const f=approvedClaim();let r:ReturnType<typeof run>={state:f.state,result:{id:f.dispositionId}};const add=()=>run(r.state,{type:'platform.claim.disposition',payload:{claimId:f.claimId,kind:'Allowance',amount:5,quantity:0,unit:'',returnDisposition:'',basis:'后续处置依据',fileIds:[]}},f.c);r=add();const draft=r.result.id!;r=add();const pending=r.result.id!;r=run(r.state,{type:'platform.claim.submit',payload:{id:pending}},f.c);const before=f.state.platform.claims[0].dispositions[0];r=run(r.state,{type:'platform.claim.cancel',payload:{id:f.claimId,reason:'客户撤销诉求'}},f.c);const claim=r.state.platform.claims[0];expect(claim.state).toBe('Cancelled');expect(claim.dispositions.map(d=>d.state)).toEqual(['Cancelled','Cancelled','Cancelled']);expect(claim.dispositions[0]).toMatchObject({snapshot:before.snapshot,decisionNote:before.decisionNote});expect(getPlatformReviews(r.state).some(t=>t.status==='pending')).toBe(false);expect(getPlatformReviews(r.state).find(t=>t.entityId===f.dispositionId)?.status).toBe('approved');expect(getPlatformReviews(r.state).find(t=>t.entityId===pending)).toBeUndefined();for(const id of [f.dispositionId,draft,pending]){expect(()=>run(r.state,{type:'platform.claim.execute',payload:{id}},f.c)).toThrow();expect(()=>run(r.state,{type:'platform.claim.submit',payload:{id}},f.c)).toThrow();}expect(()=>run(r.state,{type:'platform.claim.disposition',payload:{claimId:f.claimId,kind:'Allowance',amount:1,quantity:0,unit:'',returnDisposition:'',basis:'不可新增',fileIds:[]}},f.c)).toThrow();expect(r.state.platform.credits).toHaveLength(0);});
 it.each(['Cancelled','Closed'] as const)('refuses legacy approved or pending children of a %s case',state=>{const f=approvedClaim();f.state.platform.claims[0].state=state;expect(()=>run(f.state,{type:'platform.claim.execute',payload:{id:f.dispositionId,warehouseId:f.warehouseId}},f.c)).toThrow();expect(f.state.platform.credits).toHaveLength(0);f.state.platform.claims[0].dispositions[0].state='pending';expect(()=>run(f.state,{type:'platform.claim.decide',payload:{id:f.dispositionId,decision:'approved',note:'不可审批'}},{...f.c,actorId:'leader'})).toThrow();});
 it('does not erase executed credit facts through case cancellation',()=>{const f=approvedClaim();const r=run(f.state,{type:'platform.claim.execute',payload:{id:f.dispositionId,warehouseId:f.warehouseId}},f.c);const before=JSON.stringify(r.state.platform);expect(()=>run(r.state,{type:'platform.claim.cancel',payload:{id:f.claimId,reason:'撤销已执行案件'}},f.c)).toThrow(/已执行/);expect(JSON.stringify(r.state.platform)).toBe(before);expect(r.state.platform.credits[0].amount).toBe(20);expect(r.state.platform.claims[0].dispositions[0].state).toBe('Executed');});
 it('uses the Shanghai business day across UTC midnight',()=>{expect(platformBusinessDate('2026-10-12T20:00:00Z')).toBe('2026-10-13');});
 it('uses deterministic four-decimal BOM and statutory VAT-inclusive export-rebate pricing without binary drift',()=>{expect(calculatePlatformBom([{description:'面料',quantity:0.1,unit:'m',wastagePercent:0,unitCost:0.2}],0.1,0.2)).toBe(0.32);expect(calculatePlatformPricing({purchaseCostCny:113,refundRate:13,exchangeRate:7.2,profitMargin:0,commissionRate:0})).toEqual({netUsdCost:13.8889,profitAmount:0,commissionAmount:0,finalUnitPrice:13.8889});expect(calculatePlatformPricing({purchaseCostCny:100,refundRate:13,exchangeRate:7.2,profitMargin:20,commissionRate:5})).toEqual({netUsdCost:12.2911,profitAmount:2.4582,commissionAmount:0.6146,finalUnitPrice:15.3639});expect(()=>calculatePlatformPricing({purchaseCostCny:100,refundRate:17,exchangeRate:7,profitMargin:20,commissionRate:0})).toThrow(/退税/);expect(()=>calculatePlatformBom([{description:'坏值',quantity:1,unit:'m',wastagePercent:101,unitCost:1}],0,0)).toThrow(/损耗/);});
 it('issues only against a real order and prevents duplicate or excess invoicing atomically',()=>{const f=invoiceFixture();expect(f.state.invoices).toHaveLength(1);expect(()=>run(f.state,{type:'platform.invoice.issue',payload:{id:f.state.platform.invoiceDrafts[0].id}},f.c)).toThrow(/重复/);const d=run(f.state,{type:'platform.invoice.save',payload:{orderId:f.orderId,due:'2026-11-11',amount:0.01,note:''}},f.c);expect(()=>run(d.state,{type:'platform.invoice.issue',payload:{id:d.result.id!}},f.c)).toThrow(/超过/);expect(d.state.invoices).toHaveLength(1);expect(()=>run(f.state,{type:'platform.invoice.save',payload:{orderId:'missing',due:'2026-11-11',amount:10,note:''}},f.c)).toThrow(/不存在/);});
 it('rejects foreign invoice and missing attachment identities',()=>{const f=invoiceFixture();expect(()=>run(f.state,{type:'platform.claim.create',payload:{orderId:f.orderId,invoiceId:f.invoiceId,problem:'test',fileIds:['missing']}},f.c)).toThrow(/附件/);expect(()=>run(f.state,{type:'platform.claim.create',payload:{orderId:f.orderId,invoiceId:'missing',problem:'test',fileIds:[]}},f.c)).toThrow(/发票/);});
 it('freezes a review snapshot and rejects forged or outdated approval authority',()=>{const f=approvedClaim();const task=getPlatformReviews(f.state)[0];expect(task.reviewerIds).toEqual(['leader']);expect(task.details.find(d=>d.label==='处置依据')?.value).toContain('双方确认凭据');expect(task.requiredPermission).toBe('aftersales:approve');expect(task.status).toBe('approved');const mutable=JSON.parse(JSON.stringify(f.state));mutable.platform.claims[0].dispositions[0].state='pending';for(const c of [{...f.c,actorId:'intruder'},{...f.c,actorId:'leader',authority:{supplier:{},claimReviewerId:'new-leader'}}])expect(()=>run(mutable,{type:'platform.claim.decide',payload:{id:f.dispositionId,decision:'approved',note:'伪审批'}},c)).toThrow(/指定审批人/);});
 it('refuses submission without an actual server-resolved reviewer',()=>{const f=approvedClaim();const s=JSON.parse(JSON.stringify(f.state));s.platform.claims[0].dispositions[0].state='Draft';expect(()=>run(s,{type:'platform.claim.submit',payload:{id:f.dispositionId}},{...f.c,authority:{supplier:{}}})).toThrow(/未配置/);});
 it('creates independent credit and allocates it without manufacturing a cash receipt',()=>{const f=approvedClaim();let r=run(f.state,{type:'platform.claim.execute',payload:{id:f.dispositionId,warehouseId:f.warehouseId}},f.c);const credit=r.state.platform.credits[0];expect(r.state.receipts).toHaveLength(0);expect(()=>run(r.state,{type:'platform.claim.execute',payload:{id:f.dispositionId,warehouseId:f.warehouseId}},f.c)).toThrow(/重复/);r=run(r.state,{type:'platform.credit.apply',payload:{creditId:credit.id,invoiceId:f.invoiceId,amount:20}},f.c);expect(r.state.invoices[0].open).toBe(80);expect(platformCreditRemaining(r.state,credit.id)).toBe(0);expect(r.state.receipts).toHaveLength(0);expect(()=>run(r.state,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:0.01,date:'2026-10-13',reference:'bank'}},f.c)).toThrow(/超过/);expect(run(r.state,{type:'platform.claim.close',payload:{id:f.claimId}},f.c).state.platform.claims[0].state).toBe('Closed');});
 it('requires complete physical return through the real isolated stock ledger before refund',()=>{
  const f=approvedClaim('ReturnRefund');let r=run(f.state,{type:'platform.claim.execute',payload:{id:f.dispositionId,warehouseId:f.warehouseId}},f.c);const credit=r.state.platform.credits[0],goods=r.state.platform.claimGoods[0];
  expect(()=>run(r.state,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:20,date:'2026-10-13',reference:'bank'}},f.c)).toThrow(/收齐/);
  expect(()=>run(r.state,{type:'platform.goods.transition',payload:{id:goods.id,state:'Dispatched',basis:'skip',fileIds:[]}} as any,f.c)).toThrow(/未知平台操作/);
  const received=applyMistCommand(r.state,{type:'fulfillment.claimInventory.receive',payload:{goodsId:goods.id,quantity:2,unit:'件',warehouseId:f.warehouseId,location:'退回隔离区',batchNumber:'RT-BATCH',ownership:'Owned',ownershipDate:'2026-10-13',ownershipEvidence:'客户确认我方货权',receivedAt:'2026-10-13',basis:'退货点数与签收凭据',fileIds:['written-po']}},f.c);
  r=run(received.state,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:20,date:'2026-10-13',reference:'真实银行回单'}},f.c);expect(r.state.payments[0].ref).toContain('真实银行回单');expect(r.state.payments[0].code).toMatch(/^PV-2026-\d{4}$/);expect(r.state.allocations).toEqual([]);
  expect(()=>run(r.state,{type:'platform.claim.close',payload:{id:f.claimId}},f.c)).toThrow(/尚未报废/);
  const scrapped=applyMistCommand(r.state,{type:'fulfillment.claimInventory.scrap',payload:{goodsId:goods.id,receivedEventId:received.result.receivedEventId as string,basis:'已批准报废执行凭证',fileIds:['written-po']}},f.c);
  expect(scrapped.state.fulfillment.stock[0]).toMatchObject({available:0,onHand:0,locked:0});expect(run(scrapped.state,{type:'platform.claim.close',payload:{id:f.claimId}},f.c).state.platform.claims[0].state).toBe('Closed');
 });
 it.each(['Replace','Repair'] as const)('refuses fake %s release states without actual professional fulfillment',kind=>{
  const f=approvedClaim(kind),r=run(f.state,{type:'platform.claim.execute',payload:{id:f.dispositionId,warehouseId:f.warehouseId}},f.c);expect(r.state.platform.credits).toHaveLength(0);const id=r.state.platform.claimGoods[0].id;
  for(const state of ['Received','Ready','Dispatched'] as const)expect(()=>run(r.state,{type:'platform.goods.transition',payload:{id,state,basis:'不能以备注制造履行事实',fileIds:[]}} as any,f.c)).toThrow(/未知平台操作/);
  expect(r.state.platform.claimGoods[0].state).toBe('AwaitingReturn');expect(()=>run(r.state,{type:'platform.claim.close',payload:{id:f.claimId}},f.c)).toThrow();
 });
 it('preserves business archive events without modifying authentication identity',()=>{const f=fixture();const r=run(f.state,{type:'platform.employee.save',payload:{name:'林',department:'业务',position:'跟单',contact:'',startDate:'2026-10-01',note:'入组记录',active:true}},f.c);expect(r.state.platform.employees[0].history[0].actor).toBe('业务员');expect(r.state.platform.employees[0]).not.toHaveProperty('permissions');expect(platformCommandPermission({type:'platform.employee.save',payload:{} as any})).toBe('hr:write');expect(platformCommandPermission({type:'platform.credit.refund',payload:{} as any})).toBe('invoices:reconcile');});
 it('does not resolve risk without first acknowledging it and providing evidence',()=>{const f=fixture();const rc={...f.c,authority:{...f.c.authority!,risk:{all:true,orders:true,customers:true}}};const r=run(f.state,{type:'platform.risk.save',payload:{orderId:f.orderId,title:'交期风险',level:'warning',basis:'厂方回复',owner:'业务员'}},rc);expect(()=>run(r.state,{type:'platform.risk.transition',payload:{id:r.result.id!,state:'Resolved',resolution:'done'}},rc)).toThrow(/先确认/);});
 it('guards credit.apply against pending invoices and bankCharges/writeoffs, and validates optional accountId on credit.refund',()=>{
  const f=approvedClaim('Allowance');
  let r=run(f.state,{type:'platform.claim.execute',payload:{id:f.dispositionId,warehouseId:f.warehouseId}},f.c);
  const credit=r.state.platform.credits[0];
  // 1) 待财务确认发票不能抵扣
  const pendingState=structuredClone(r.state);
  pendingState.invoices.push({...pendingState.invoices[0],id:'inv-pending',code:'CI-PEND',financeStatus:'pending',amount:100,open:100});
  expect(()=>run(pendingState,{type:'platform.credit.apply',payload:{creditId:credit.id,invoiceId:'inv-pending',amount:10}},f.c)).toThrow(/确认|作废/);
  // 2) 已确认发票扣除银行扣费(15)与冲销(75)后，实际未结仅剩 10，抵扣 15 必须被拦截，抵扣 10 允许
  const adjState=structuredClone(r.state);
  const targetInv=adjState.invoices.find(i=>i.id===f.invoiceId)!;
  targetInv.amount=100;targetInv.open=100;
  targetInv.bankCharges=[{id:'bc-1',amount:15,date:'2026-10-13',reason:'银行扣费',at:f.c.now,actor:'财务'}];
  targetInv.writeoffs=[{id:'wo-1',kind:'difference',amount:75,date:'2026-10-13',reason:'尾差核销',at:f.c.now,actor:'财务'}];
  expect(()=>run(adjState,{type:'platform.credit.apply',payload:{creditId:credit.id,invoiceId:f.invoiceId,amount:15}},f.c)).toThrow(/超出发票或贷项余额/);
  const applied=run(adjState,{type:'platform.credit.apply',payload:{creditId:credit.id,invoiceId:f.invoiceId,amount:10}},f.c);
  expect(applied.state.platform.creditApplications).toHaveLength(1);
  // 3) credit.refund 校验可选 accountId：错币种 / 已停用账户拒绝，同币种有效账户写入 payment.accountId
  const refundBase=structuredClone(r.state);
  refundBase.bankAccounts=[
    {id:'ba-usd',code:'BA-USD',name:'美元户',bankName:'中行',accountNo:'111',currency:'USD',openingDate:'2026-01-01',openingBalance:1000},
    {id:'ba-cny',code:'BA-CNY',name:'人民币户',bankName:'中行',accountNo:'222',currency:'CNY',openingDate:'2026-01-01',openingBalance:1000},
    {id:'ba-closed',code:'BA-CLS',name:'停用美元户',bankName:'中行',accountNo:'333',currency:'USD',openingDate:'2026-01-01',openingBalance:1000,closed:{date:'2026-10-01',reason:'销户',at:'2026-10-01T00:00:00Z',actor:'财务'}},
  ];
  expect(()=>run(refundBase,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:10,date:'2026-10-13',reference:'R1',accountId:'ba-cny'}},f.c)).toThrow(/币种/);
  expect(()=>run(refundBase,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:10,date:'2026-10-13',reference:'R2',accountId:'ba-closed'}},f.c)).toThrow(/销户|停用|关闭/);
  const refunded=run(refundBase,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:10,date:'2026-10-13',reference:'R3',accountId:'ba-usd'}},f.c);
  expect(refunded.state.payments[0].accountId).toBe('ba-usd');
 });
 it('rounds half-up to cents with exact BigInt arithmetic without IEEE-754 drift in roundHalfUpToCentsText and platform.pricing.apply',()=>{
  expect(roundHalfUpToCentsText(1.005)).toBe('1.01');
  expect(roundHalfUpToCentsText(35.855)).toBe('35.86');
  expect(roundHalfUpToCentsText(0.005)).toBe('0.01');
  expect(roundHalfUpToCentsText(0.0049)).toBe('0.00');
  expect(roundHalfUpToCentsText(-1.005)).toBe('-1.01');
  expect(roundHalfUpToCentsText(-0.004)).toBe('0.00');
  expect(roundHalfUpToCentsText(5e-3)).toBe('0.01');
  expect(roundHalfUpToCentsText(1e-7)).toBe('0.00');
  expect(roundHalfUpToCentsText(1.005e2)).toBe('100.50');
  expect(roundHalfUpToCentsText('1.005')).toBe('1.01');
  expect(()=>roundHalfUpToCentsText(Number.NaN)).toThrow(/金额无效/);
  expect(()=>roundHalfUpToCentsText(Number.POSITIVE_INFINITY)).toThrow(/金额无效/);

  const f=fixture();
  const qLine={id:'ql-1',family:'garment' as const,name:'外套',style:'ST-1',qty:'100',unit:'件',price:'1.00',amount:'100.00',cost:'0.50'};
  const qLine2={id:'ql-2',family:'garment' as const,name:'大衣',style:'ST-2',qty:'10',unit:'件',price:'35.00',amount:'350.00',cost:'20.00'};
  f.state.market.quotations.push({id:'q-1',code:'QT-2026-001',customerId:'customer',customerName:'真实客户',currency:'USD',incoterm:'FOB',validUntil:'2026-12-31',status:'Draft',lines:[qLine,qLine2],total:'450.00',createdAt:f.c.now,updatedAt:f.c.now} as any);
  f.state.platform.pricing.push(
    {id:'pr-1',orderId:'',quotationId:'q-1',lineId:'ql-1',currency:'USD',purchaseCostCny:5,refundRate:13,exchangeRate:7.2,profitMargin:10,commissionRate:0,basis:'边界1.005',netUsdCost:0.9,profitAmount:0.105,commissionAmount:0,finalUnitPrice:1.005,createdAt:f.c.now},
    {id:'pr-2',orderId:'',quotationId:'q-1',lineId:'ql-2',currency:'USD',purchaseCostCny:200,refundRate:13,exchangeRate:7.2,profitMargin:10,commissionRate:0,basis:'边界35.855',netUsdCost:32,profitAmount:3.855,commissionAmount:0,finalUnitPrice:35.855,createdAt:f.c.now},
  );
  let r=run(f.state,{type:'platform.pricing.apply',payload:{id:'pr-1',note:'带回1.005边界价'}},f.c);
  expect(r.state.market.quotations[0].lines[0].price).toBe('1.01');
  expect(r.state.market.quotations[0].lines[0].amount).toBe('101.00');
  r=run(r.state,{type:'platform.pricing.apply',payload:{id:'pr-2',note:'带回35.855边界价'}},f.c);
  expect(r.state.market.quotations[0].lines[1].price).toBe('35.86');
  expect(r.state.market.quotations[0].lines[1].amount).toBe('358.60');
  expect(r.state.market.quotations[0].total).toBe('459.60');
 });

 it('restores credit balance and blocks zero-payout claim closure after reversing a credit refund payment, allowing re-refund or invoice apply',()=>{
  const f=approvedClaim('Allowance');
  let r=run(f.state,{type:'platform.claim.execute',payload:{id:f.dispositionId,warehouseId:f.warehouseId}},f.c);
  const credit=r.state.platform.credits[0];
  expect(platformCreditRemaining(r.state,credit.id)).toBe(20);

  // 全额现金退款后余额清零
  r=run(r.state,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:20,date:'2026-10-13',reference:'BANK-REFUND-1'}},f.c);
  const firstPaymentId=r.result.id!;
  const firstApp=r.state.platform.creditApplications[0];
  expect(isCreditApplicationActive(r.state,firstApp)).toBe(true);
  expect(platformCreditRemaining(r.state,credit.id)).toBe(0);

  // 财务冲回该笔退款凭证：原退款释放，余额立刻恢复 20，严禁零赔付状态下误关案
  const reversed=applyMistCommand(r.state,{type:'finance.payment.reverse',payload:{paymentId:firstPaymentId,reason:'银行退票，重新付款'}},f.c);
  expect(isCreditApplicationActive(reversed.state,firstApp)).toBe(false);
  expect(platformCreditRemaining(reversed.state,credit.id)).toBe(20);
  expect(()=>run(reversed.state,{type:'platform.claim.close',payload:{id:f.claimId}},f.c)).toThrow(/贷项通知单尚未结清/);

  // 仅凭 financeReversals（如受限视野未返回负额反向凭证）以及旧版无 reversalOf 的负额「冲回 <编号>」均识别为已释放；币种/金额不符的伪冲回不释放
  const revOnlyState={payments:[r.state.payments[0]],financeReversals:reversed.state.financeReversals};
  expect(isCreditApplicationActive(revOnlyState,firstApp)).toBe(false);
  const legacyReversedState={payments:[r.state.payments[0],{id:'legacy-rev',code:'PAY-LEGACY',date:'2026-10-13',payee:'真实客户',amount:-20,currency:'USD',ref:`冲回 ${r.state.payments[0].code} · 银行退票`}]};
  expect(isCreditApplicationActive(legacyReversedState,firstApp)).toBe(false);
  const mismatchedLegacyState={payments:[r.state.payments[0],{id:'bad-rev',code:'PAY-BAD',date:'2026-10-13',payee:'真实客户',amount:-10,currency:'USD',ref:`冲回 ${r.state.payments[0].code} · 错额`}]};
  expect(isCreditApplicationActive(mismatchedLegacyState,firstApp)).toBe(true);
  expect(platformCreditAppliedMinor({platform:{...reversed.state.platform,creditApplications:[{...firstApp,invoiceId:f.invoiceId}]},payments:reversed.state.payments,financeReversals:reversed.state.financeReversals},f.invoiceId)).toBe(0);

  // 余额恢复后可先重退 12，再把剩余 8 改抵应收，超额仍拦阻；全部结清后方可关案
  r=run(reversed.state,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:12,date:'2026-10-13',reference:'BANK-REFUND-2'}},f.c);
  expect(platformCreditRemaining(r.state,credit.id)).toBe(8);
  expect(()=>run(r.state,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:8.01,date:'2026-10-13',reference:'OVER'}},f.c)).toThrow(/退款超过贷项余额/);
  expect(()=>run(r.state,{type:'platform.claim.close',payload:{id:f.claimId}},f.c)).toThrow(/贷项通知单尚未结清/);

  r=run(r.state,{type:'platform.credit.apply',payload:{creditId:credit.id,invoiceId:f.invoiceId,amount:8}},f.c);
  expect(platformCreditRemaining(r.state,credit.id)).toBe(0);
  expect(r.state.invoices.find(i=>i.id===f.invoiceId)!.open).toBe(92);
  r=run(r.state,{type:'platform.claim.close',payload:{id:f.claimId}},f.c);
  expect(r.state.platform.claims[0].state).toBe('Closed');
 });

 it('applies customer credit note to same-customer opening receivables and development-fee receivables while rejecting mismatches',()=>{
  const f=invoiceFixture();
  // 新增同客户期初应收（USD + EUR）及其他客户期初应收（USD）
  f.state.customers.push({id:'other-cust',name:'其他客户',code:'C2',country:'CN',city:'',industry:'',owner:'业务员',ownerId:'sales',grade:'A',currency:'USD',terms:'',incoterm:'FOB',categories:'',creditLimit:1000,since:'2026-01-01'});
  let state=applyMistCommand(f.state,{type:'opening.receivable.import',payload:{rows:[
   {customer:'C1',reference:'OPEN-USD-01',issuedAt:'2026-09-01',due:'2026-11-01',currency:'USD',originalAmount:'40',amount:'30',note:'期初未结'},
   {customer:'C1',reference:'OPEN-EUR-01',issuedAt:'2026-09-01',due:'2026-11-01',currency:'EUR',originalAmount:'30',amount:'30',note:'不同币种期初'},
   {customer:'C2',reference:'OPEN-C2-USD',issuedAt:'2026-09-01',due:'2026-11-01',currency:'USD',originalAmount:'30',amount:'30',note:'他客期初'},
  ]}},f.c).state;
  const openUsdId=state.invoices.find(i=>i.code==='OPEN-USD-01')!.id;
  const openEurId=state.invoices.find(i=>i.code==='OPEN-EUR-01')!.id;
  const openOtherId=state.invoices.find(i=>i.code==='OPEN-C2-USD')!.id;

  // 新增开发打样应收（先 pending，再财务确认）与旧版仅挂 devId 无 customerId 的开发费应收及无归属孤儿票
  state.devs.push({id:'dev-1',code:'DEV-2026-001',customerId:'customer',customer:'真实客户',title:'开发打样',owner:'业务员',ownerId:'sales',due:'2026-11-01',stage:0,state:'开发计划',tone:'neutral',values:{},createdAt:f.c.now,updatedAt:f.c.now} as any);
  state.invoices.push(
   {id:'inv-dev-1',code:'DEV-INV-01',orderId:'',order:'DEV-2026-001',customer:'真实客户',customerId:'customer',devId:'dev-1',due:'2026-11-15',amount:25,open:0,currency:'USD',issuedAt:'2026-10-13',financeStatus:'pending'},
   {id:'inv-dev-legacy',code:'DEV-INV-LEGACY',orderId:'',order:'DEV-2026-001',customer:'真实客户',devId:'dev-1',due:'2026-11-15',amount:15,open:15,currency:'USD',issuedAt:'2026-10-13',financeStatus:'confirmed'},
   {id:'inv-orphan',code:'ORPHAN-01',orderId:'',order:'',customer:'无归属',due:'2026-11-15',amount:20,open:20,currency:'USD',issuedAt:'2026-10-13',financeStatus:'confirmed'},
  );

  // 建立 50 USD 折让贷项通知单
  let r=run(state,{type:'platform.claim.create',payload:{orderId:f.orderId,invoiceId:f.invoiceId,problem:'折让抵扣非订单应收',fileIds:['written-po']}},f.c);
  const claimId=r.result.id!;
  r=run(r.state,{type:'platform.claim.disposition',payload:{claimId,kind:'Allowance',amount:50,quantity:0,unit:'',returnDisposition:'',basis:'客户确认折让50美元',fileIds:['written-po']}},f.c);
  const dispId=r.result.id!;
  r=run(r.state,{type:'platform.claim.submit',payload:{id:dispId}},f.c);
  r=run(r.state,{type:'platform.claim.decide',payload:{id:dispId,decision:'approved',note:'同意折让'}},{...f.c,actorId:'leader'});
  r=run(r.state,{type:'platform.claim.execute',payload:{id:dispId,warehouseId:f.warehouseId}},f.c);
  const creditId=r.state.platform.credits[0].id;

  // 跨客户、跨币种、无客户归属、待确认开发应收均严格拒抵
  expect(()=>run(r.state,{type:'platform.credit.apply',payload:{creditId,invoiceId:openEurId,amount:10}},f.c)).toThrow(/同客户同币种/);
  expect(()=>run(r.state,{type:'platform.credit.apply',payload:{creditId,invoiceId:openOtherId,amount:10}},f.c)).toThrow(/同客户同币种/);
  expect(()=>run(r.state,{type:'platform.credit.apply',payload:{creditId,invoiceId:'inv-orphan',amount:10}},f.c)).toThrow(/同客户同币种/);
  expect(()=>run(r.state,{type:'platform.credit.apply',payload:{creditId,invoiceId:'inv-dev-1',amount:10}},f.c)).toThrow(/确认前不能抵扣/);

  // 1) 抵扣同客户同币种期初未结应收 20 USD（不再报来源订单 404）
  r=run(r.state,{type:'platform.credit.apply',payload:{creditId,invoiceId:openUsdId,amount:20}},f.c);
  expect(r.state.invoices.find(i=>i.id===openUsdId)!.open).toBe(10);
  expect(platformCreditRemaining(r.state,creditId)).toBe(30);
  expect(()=>applyMistCommand(r.state,{type:'opening.receivable.void',payload:{invoiceId:openUsdId,reason:'尝试作废已抵扣期初'}},f.c)).toThrow(/已有贷项抵扣/);

  // 2) 财务确认开发费应收后抵扣 20 USD
  state=applyMistCommand(r.state,{type:'finance.receivable.confirm',payload:{invoiceId:'inv-dev-1',note:'核对打样费'}},f.c).state;
  r=run(state,{type:'platform.credit.apply',payload:{creditId,invoiceId:'inv-dev-1',amount:20}},f.c);
  expect(r.state.invoices.find(i=>i.id==='inv-dev-1')!.open).toBe(5);
  expect(platformCreditRemaining(r.state,creditId)).toBe(10);

  // 3) 抵扣旧版仅挂 devId 的开发费应收剩余 10 USD，贷项结清可关案
  r=run(r.state,{type:'platform.credit.apply',payload:{creditId,invoiceId:'inv-dev-legacy',amount:10}},f.c);
  expect(r.state.invoices.find(i=>i.id==='inv-dev-legacy')!.open).toBe(5);
  expect(platformCreditRemaining(r.state,creditId)).toBe(0);
  r=run(r.state,{type:'platform.claim.close',payload:{id:claimId}},f.c);
  expect(r.state.platform.claims[0].state).toBe('Closed');
 });

 it('resolves physical claim sources for domestic_vat invoices via departed domestic shipments and enforces domestic documentId & split-invoice caps',()=>{
  const f=fixture();
  f.state.customers.push({id:'cust-dom',name:'华东品牌服饰',code:'CN-DOM',country:'中国',city:'上海',industry:'女装',owner:'业务员',ownerId:'sales',grade:'A',currency:'CNY',terms:'月结30天',incoterm:'',categories:'成衣',creditLimit:500000,since:'2026-01-01'});
  f.state.files.push({id:'dom-po',name:'dom-po.pdf',mimeType:'application/pdf',size:12,storageKey:'fixture/dom-po',createdAt:f.c.now});
  let state=applyMistCommand(f.state,{type:'order.create',payload:{type:'garment',tradeScope:'domestic',customerId:'cust-dom',season:'26AW',currency:'CNY',due:'2026-11-30',ownerId:'sales',governance:{kind:'external',poNumber:'CN-PO-1',confirmationFileIds:['dom-po'],internalPurpose:'',receiver:'',paymentMethod:'OA',depositPercent:null,paymentNote:'月结30天',incoterm:'',deliveryPlace:'上海青浦仓'},lines:[{fulfillmentMode:'full_package',cmtIncludedItems:[],name:'双面呢大衣',style:'CN-COAT-1',img:'coat',qty:10,unit:'件',price:1130}]}},f.c).state;
  const domOrderId=state.orders[0].id;
  const domLineId=state.orderLines.find(l=>l.orderId===domOrderId)!.id;
  state=applyMistCommand(state,{type:'order.governance.submit',payload:{orderId:domOrderId}},f.c).state;
  state=applyMistCommand(state,{type:'order.governance.decide',payload:{id:domOrderId,decision:'approved',note:'批准内销订单'}},{...f.c,actorId:'leader',actorName:'审批主管'}).state;

  // 建立生产分支与内销发运（未离港前不得产出客诉实物来源）
  state.productions.push({id:'prod-dom-1',code:'PROD-DOM-1',orderId:domOrderId,lineId:domLineId,order:state.orders[0].code,name:'双面呢大衣',factory:'苏州工厂',qty:10,due:'2026-11-15',pct:100,img:'coat',col:'done'});
  state.fulfillment.shipments.push({id:'shp-dom-1',code:'SHP-DOM-001',tradeScope:'domestic',customerId:'cust-dom',customer:'华东品牌服饰',domain:'garment',consignee:'上海青浦仓',mode:'sea',portOfLoading:'',portOfDischarge:'',incoterm:'',plannedDate:'2026-10-13',booking:'SF001',lines:[{orderId:domOrderId,lineId:domLineId,productionId:'prod-dom-1',quantity:10,factoryConfirmedAt:'2026-10-13'}],note:'内销直发',fileIds:[],state:'ready',requestedBy:'业务员',requesterId:'sales',createdAt:f.c.now});

  // 开具两张国内含税发票：一张显式绑定 domesticShipmentId，一张不绑 shipmentId（走订单匹配已离港内销发运）
  const dvi1Res=applyMistCommand(state,{type:'finance.domesticInvoice.issue',payload:{orderId:domOrderId,shipmentId:'shp-dom-1',amount:5650,vatRate:13,due:'2026-11-30',issuedAt:'2026-10-13'}},f.c);
  state=applyMistCommand(dvi1Res.state,{type:'finance.receivable.confirm',payload:{invoiceId:dvi1Res.result.invoiceId as string,note:'确认内销票1'}},f.c).state;
  const dvi2Res=applyMistCommand(state,{type:'finance.domesticInvoice.issue',payload:{orderId:domOrderId,amount:5650,vatRate:13,due:'2026-11-30',issuedAt:'2026-10-13'}},f.c);
  state=applyMistCommand(dvi2Res.state,{type:'finance.receivable.confirm',payload:{invoiceId:dvi2Res.result.invoiceId as string,note:'确认内销票2'}},f.c).state;
  const dvi1Id=dvi1Res.result.invoiceId as string,dvi2Id=dvi2Res.result.invoiceId as string;

  const whRes=applyMistCommand(state,{type:'fulfillment.claimInventory.warehouse.save',payload:{code:'WH-DOM',name:'内销退货仓',address:'上海松江',active:true}},f.c);
  state=whRes.state;
  const whId=whRes.result.id!;

  // 内销发运尚未离港时，getPlatformClaimSourceOptions 为空且提交实物处置被拒绝
  const c1Res=run(state,{type:'platform.claim.create',payload:{orderId:domOrderId,invoiceId:dvi1Id,problem:'领口瑕疵退货',fileIds:['dom-po']}},f.c);
  state=c1Res.state;
  const claim1Id=c1Res.result.id!;
  expect(getPlatformClaimSourceOptions(state,claim1Id)).toEqual([]);
  let disp1Res=run(state,{type:'platform.claim.disposition',payload:{claimId:claim1Id,kind:'ReturnRefund',amount:2260,quantity:6,unit:'件',returnDisposition:'Scrap',basis:'退货6件',fileIds:['dom-po']}},f.c);
  expect(()=>run(disp1Res.state,{type:'platform.claim.submit',payload:{id:disp1Res.result.id!}},f.c)).toThrow(/准确商品和出运分支/);

  // 内销发运同日离港（验证同日审批+离港无时区/Date.parse截断问题），随后再批准一次改价变更，来源仍冻结离港时原单价 1130
  const shp=disp1Res.state.fulfillment.shipments.find(s=>s.id==='shp-dom-1')!;
  shp.state='departed';shp.departedAt='2026-10-13T09:00:00.000Z';
  const laterOrder=disp1Res.state.orders.find(o=>o.id===domOrderId)!;
  laterOrder.governance!.rounds.push({id:'later-round',kind:'change',status:'approved',requesterId:'sales',reviewerIds:['leader'],submittedAt:'2026-10-14T08:00:00.000Z',decidedAt:'2026-10-14T09:00:00.000Z',reason:'后续涨价',snapshot:{...structuredClone(laterOrder.governance!.approvedSnapshot!),lines:[{...laterOrder.governance!.approvedSnapshot!.lines[0],price:1500}]}});

  const opts1=getPlatformClaimSourceOptions(disp1Res.state,claim1Id);
  expect(opts1).toHaveLength(1);
  expect(opts1[0]).toMatchObject({documentId:`domestic:${dvi1Id}`,invoiceId:dvi1Id,shipmentId:'shp-dom-1',productionId:'prod-dom-1',currency:'CNY',unitPrice:1130,sourceQuantity:10,orderApprovedVersion:1});

  // 提交 -> 审批 -> 执行 -> 退货入库 -> 退款 -> 报废 -> 结案
  let r=run(disp1Res.state,{type:'platform.claim.submit',payload:{id:disp1Res.result.id!}},f.c);
  expect(r.state.platform.claims.find(c=>c.id===claim1Id)!.dispositions[0].goodsSource?.documentId).toBe(`domestic:${dvi1Id}`);
  r=run(r.state,{type:'platform.claim.decide',payload:{id:disp1Res.result.id!,decision:'approved',note:'同意退货退款'}},{...f.c,actorId:'leader'});
  r=run(r.state,{type:'platform.claim.execute',payload:{id:disp1Res.result.id!,warehouseId:whId}},f.c);
  const goodsId=r.result.goodsId as string,creditId=r.result.creditId as string;
  expect(getExecutedClaimGoodsSource(r.state,goodsId).source.documentId).toBe(`domestic:${dvi1Id}`);

  // 篡改 documentId 必须被 getExecutedClaimGoodsSource 拦截
  const tampered=structuredClone(r.state);
  const tDisp=tampered.platform.claims.find(c=>c.id===claim1Id)!.dispositions[0];
  tDisp.goodsSource!.documentId='forged-doc';
  tDisp.snapshot=JSON.stringify({...JSON.parse(tDisp.snapshot!),goodsSource:tDisp.goodsSource});
  tampered.platform.claimGoods.find(g=>g.id===goodsId)!.source!.documentId='forged-doc';
  expect(()=>getExecutedClaimGoodsSource(tampered,goodsId)).toThrow(/内销实物处置来源标识与国内发票不一致/);

  const rec=applyMistCommand(r.state,{type:'fulfillment.claimInventory.receive',payload:{goodsId,quantity:6,unit:'件',warehouseId:whId,location:'A1',batchNumber:'DOM-RT-1',ownership:'Owned',ownershipDate:'2026-10-13',ownershipEvidence:'客户退回签收单',receivedAt:'2026-10-13',basis:'点数签收',fileIds:['dom-po']}},f.c);
  r=run(rec.state,{type:'platform.credit.refund',payload:{creditId,amount:2260,date:'2026-10-13',reference:'CNY-REFUND-1'}},f.c);
  const scr=applyMistCommand(r.state,{type:'fulfillment.claimInventory.scrap',payload:{goodsId,receivedEventId:rec.result.receivedEventId as string,basis:'报废完成',fileIds:['dom-po']}},f.c);
  r=run(scr.state,{type:'platform.claim.close',payload:{id:claim1Id}},f.c);
  expect(r.state.platform.claims.find(c=>c.id===claim1Id)!.state).toBe('Closed');

  // 第二张未显式绑 shipmentId 的拆票国内发票：仍能解析到已离港内销发运，但累计退回受同一发运批次 10 件上限约束（6+5>10 被拒，6+4=10 放行）
  const c2Res=run(r.state,{type:'platform.claim.create',payload:{orderId:domOrderId,invoiceId:dvi2Id,problem:'第二批客诉',fileIds:['dom-po']}},f.c);
  const claim2Id=c2Res.result.id!;
  expect(getPlatformClaimSourceOptions(c2Res.state,claim2Id)).toHaveLength(1);
  expect(getPlatformClaimSourceOptions(c2Res.state,claim2Id)[0].documentId).toBe(`domestic:${dvi2Id}`);
  const overDisp=run(c2Res.state,{type:'platform.claim.disposition',payload:{claimId:claim2Id,kind:'ReturnRefund',amount:2000,quantity:5,unit:'件',returnDisposition:'Scrap',basis:'超量退货',fileIds:['dom-po']}},f.c);
  expect(()=>run(overDisp.state,{type:'platform.claim.submit',payload:{id:overDisp.result.id!}},f.c)).toThrow(/累计退回处置数量超过/);
  const okDisp=run(c2Res.state,{type:'platform.claim.disposition',payload:{claimId:claim2Id,kind:'ReturnRefund',amount:2000,quantity:4,unit:'件',returnDisposition:'Scrap',basis:'剩余4件退货',fileIds:['dom-po']}},f.c);
  expect(()=>run(okDisp.state,{type:'platform.claim.submit',payload:{id:okDisp.result.id!}},f.c)).not.toThrow();

  // 非内销订单即使 invoiceKind 为 domestic_vat 也不得绕过出口 CI 校验
  const forgedExport=structuredClone(c2Res.state);
  delete forgedExport.orders.find(o=>o.id===domOrderId)!.tradeScope;
  expect(getPlatformClaimSourceOptions(forgedExport,claim2Id)).toEqual([]);
 });

 it('aggregates multi-shipment domestic_vat claim sources without duplicate-key 422 deadlock, rejects cross-price ambiguity, and enforces order-level departed return cap across invoices',()=>{
  const f=fixture();
  f.state.customers.push({id:'cust-multi',name:'华东多批客户',code:'CN-MULTI',country:'中国',city:'上海',industry:'女装',owner:'业务员',ownerId:'sales',grade:'A',currency:'CNY',terms:'月结30天',incoterm:'',categories:'成衣',creditLimit:500000,since:'2026-01-01'});
  f.state.files.push({id:'multi-po',name:'multi-po.pdf',mimeType:'application/pdf',size:12,storageKey:'fixture/multi-po',createdAt:f.c.now});
  let state=applyMistCommand(f.state,{type:'order.create',payload:{type:'garment',tradeScope:'domestic',customerId:'cust-multi',season:'26AW',currency:'CNY',due:'2026-11-30',ownerId:'sales',governance:{kind:'external',poNumber:'CN-MULTI-PO',confirmationFileIds:['multi-po'],internalPurpose:'',receiver:'',paymentMethod:'OA',depositPercent:null,paymentNote:'月结30天',incoterm:'',deliveryPlace:'上海青浦仓'},lines:[{fulfillmentMode:'full_package',cmtIncludedItems:[],name:'羊绒大衣',style:'CN-M-1',img:'coat',qty:100,unit:'件',price:100}]}},f.c).state;
  const orderId=state.orders[0].id;
  const lineId=state.orderLines.find(l=>l.orderId===orderId)!.id;
  state=applyMistCommand(state,{type:'order.governance.submit',payload:{orderId}},f.c).state;
  state=applyMistCommand(state,{type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'批准内销订单'}},{...f.c,actorId:'leader',actorName:'审批主管'}).state;

  // 同一生产分支分 2 批已离港国内发运（S1=50 件, S2=50 件，整单实际已发运 100 件）
  state.productions.push({id:'prod-multi-1',code:'PROD-M-1',orderId,lineId,order:state.orders[0].code,name:'羊绒大衣',factory:'苏州工厂',qty:100,due:'2026-11-15',pct:100,img:'coat',col:'done'});
  state.fulfillment.shipments.push(
   {id:'shp-m-1',code:'SHP-M-001',tradeScope:'domestic',customerId:'cust-multi',customer:'华东多批客户',domain:'garment',consignee:'青浦仓',mode:'sea',portOfLoading:'',portOfDischarge:'',incoterm:'',plannedDate:'2026-10-13',booking:'SF1',lines:[{orderId,lineId,productionId:'prod-multi-1',quantity:50,factoryConfirmedAt:'2026-10-13'}],note:'第一批',fileIds:[],state:'departed',departedAt:'2026-10-13T09:00:00.000Z',requestedBy:'业务员',requesterId:'sales',createdAt:f.c.now},
   {id:'shp-m-2',code:'SHP-M-002',tradeScope:'domestic',customerId:'cust-multi',customer:'华东多批客户',domain:'garment',consignee:'青浦仓',mode:'sea',portOfLoading:'',portOfDischarge:'',incoterm:'',plannedDate:'2026-10-13',booking:'SF2',lines:[{orderId,lineId,productionId:'prod-multi-1',quantity:50,factoryConfirmedAt:'2026-10-13'}],note:'第二批',fileIds:[],state:'departed',departedAt:'2026-10-13T10:00:00.000Z',requestedBy:'业务员',requesterId:'sales',createdAt:f.c.now},
  );

  // INV-1 不传 shipmentId（两批合并开票 5000 元），INV-2 显式绑定 S2（分批开票 5000 元）
  const inv1Res=applyMistCommand(state,{type:'finance.domesticInvoice.issue',payload:{orderId,amount:5000,vatRate:13,due:'2026-11-30',issuedAt:'2026-10-13'}},f.c);
  state=applyMistCommand(inv1Res.state,{type:'finance.receivable.confirm',payload:{invoiceId:inv1Res.result.invoiceId as string,note:'确认合并票'}},f.c).state;
  const inv2Res=applyMistCommand(state,{type:'finance.domesticInvoice.issue',payload:{orderId,shipmentId:'shp-m-2',amount:5000,vatRate:13,due:'2026-11-30',issuedAt:'2026-10-13'}},f.c);
  state=applyMistCommand(inv2Res.state,{type:'finance.receivable.confirm',payload:{invoiceId:inv2Res.result.invoiceId as string,note:'确认分批票'}},f.c).state;
  const inv1Id=inv1Res.result.invoiceId as string,inv2Id=inv2Res.result.invoiceId as string;

  const whId=applyMistCommand(state,{type:'fulfillment.claimInventory.warehouse.save',payload:{code:'WH-M',name:'内销多批退货仓',address:'上海',active:true}},f.c);
  state=whId.state;

  // 1) INV-1 聚合 S1+S2 为唯一 1 条 (lineId, productionId) 来源（sourceQuantity=100, sourceAmount=10000），提交与执行不死锁
  const c1=run(state,{type:'platform.claim.create',payload:{orderId,invoiceId:inv1Id,problem:'合并票客诉退80件',fileIds:['multi-po']}},f.c);
  const claim1Id=c1.result.id!;
  const mergedOpts=getPlatformClaimSourceOptions(c1.state,claim1Id);
  expect(mergedOpts).toHaveLength(1);
  expect(mergedOpts[0]).toMatchObject({documentId:`domestic:${inv1Id}`,lineId,productionId:'prod-multi-1',sourceQuantity:100,sourceAmount:10000,unitPrice:100});

  // 若两批跨越不同改价版本（S1=100 元, S2=120 元）且未指定 domesticShipmentId，拒绝盲猜返回空
  const priceConflictState=structuredClone(c1.state);
  const conflictedOrder=priceConflictState.orders.find(o=>o.id===orderId)!;
  conflictedOrder.governance!.rounds.push({id:'mid-change',kind:'change',status:'approved',requesterId:'sales',reviewerIds:['leader'],submittedAt:'2026-10-13T09:20:00.000Z',decidedAt:'2026-10-13T09:30:00.000Z',reason:'两批间调价',snapshot:{...structuredClone(conflictedOrder.governance!.approvedSnapshot!),lines:[{...conflictedOrder.governance!.approvedSnapshot!.lines[0],price:120}]}});
  expect(getPlatformClaimSourceOptions(priceConflictState,claim1Id)).toEqual([]);

  // INV-1 顺利提交、审批、执行 80 件退货
  let r=run(c1.state,{type:'platform.claim.disposition',payload:{claimId:claim1Id,kind:'ReturnRefund',amount:4000,quantity:80,unit:'件',returnDisposition:'Scrap',basis:'合并票退80件',fileIds:['multi-po'],sourceLineId:lineId,sourceProductionId:'prod-multi-1'}},f.c);
  const d1Id=r.result.id!;
  r=run(r.state,{type:'platform.claim.submit',payload:{id:d1Id}},f.c);
  r=run(r.state,{type:'platform.claim.decide',payload:{id:d1Id,decision:'approved',note:'同意退80件'}},{...f.c,actorId:'leader'});
  r=run(r.state,{type:'platform.claim.execute',payload:{id:d1Id,warehouseId:whId.result.id!}},f.c);

  // 2) INV-2 绑定 S2（sourceQuantity=50），再试退 21/50 件：整单累计 80+21=101 > 100 必拦；退剩余 20 件（80+20=100）放行
  const c2=run(r.state,{type:'platform.claim.create',payload:{orderId,invoiceId:inv2Id,problem:'分批票客诉',fileIds:['multi-po']}},f.c);
  const claim2Id=c2.result.id!;
  expect(getPlatformClaimSourceOptions(c2.state,claim2Id)).toHaveLength(1);
  expect(getPlatformClaimSourceOptions(c2.state,claim2Id)[0]).toMatchObject({documentId:`domestic:${inv2Id}`,shipmentId:'shp-m-2',sourceQuantity:50});

  const overOrderCap=run(c2.state,{type:'platform.claim.disposition',payload:{claimId:claim2Id,kind:'ReturnRefund',amount:2100,quantity:21,unit:'件',returnDisposition:'Scrap',basis:'跨票超整单已发运量',fileIds:['multi-po'],sourceLineId:lineId,sourceProductionId:'prod-multi-1'}},f.c);
  expect(()=>run(overOrderCap.state,{type:'platform.claim.submit',payload:{id:overOrderCap.result.id!}},f.c)).toThrow(/实际已离港总量/);

  const exactOrderCap=run(c2.state,{type:'platform.claim.disposition',payload:{claimId:claim2Id,kind:'ReturnRefund',amount:2000,quantity:20,unit:'件',returnDisposition:'Scrap',basis:'剩余20件',fileIds:['multi-po'],sourceLineId:lineId,sourceProductionId:'prod-multi-1'}},f.c);
  expect(()=>run(exactOrderCap.state,{type:'platform.claim.submit',payload:{id:exactOrderCap.result.id!}},f.c)).not.toThrow();
 });

 it('Wave 28: blocks reversing a credit refund payment after its claim is Closed while allowing reversal before close and for unrelated payments',()=>{
  const f=approvedClaim('Allowance');
  let r=run(f.state,{type:'platform.claim.execute',payload:{id:f.dispositionId,warehouseId:f.warehouseId}},f.c);
  const credit=r.state.platform.credits[0];

  // 1) 未关闭客诉（Processing）时：允许冲回现金退款凭证并恢复贷项余额
  r=run(r.state,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:20,date:'2026-10-13',reference:'REFUND-OPEN'}},f.c);
  const firstPaymentId=r.result.id!;
  expect(mistPaymentReverseBlock(r.state,r.state.payments.find(p=>p.id===firstPaymentId)!)).toBeNull();
  const revOpen=applyMistCommand(r.state,{type:'finance.payment.reverse',payload:{paymentId:firstPaymentId,reason:'银行退票'}},f.c);
  expect(platformCreditRemaining(revOpen.state,credit.id)).toBe(20);

  // 2) 重退并关闭客诉（Closed）后：禁止 finance.payment.reverse 冲回该笔现金退款凭证，杜绝凭空复活未结清贷项余额
  r=run(revOpen.state,{type:'platform.credit.refund',payload:{creditId:credit.id,amount:20,date:'2026-10-13',reference:'REFUND-FINAL'}},f.c);
  const finalPaymentId=r.result.id!;
  r=run(r.state,{type:'platform.claim.close',payload:{id:f.claimId}},f.c);
  expect(r.state.platform.claims[0].state).toBe('Closed');
  expect(platformCreditRemaining(r.state,credit.id)).toBe(0);

  const finalPayment=r.state.payments.find(p=>p.id===finalPaymentId)!;
  expect(mistPaymentReverseBlock(r.state,finalPayment)).toBe('索赔案件已结束，不能冲回客户退款凭证；请人工核对与客户的往来');
  const beforeBlocked=structuredClone(r.state);
  expect(()=>applyMistCommand(r.state,{type:'finance.payment.reverse',payload:{paymentId:finalPaymentId,reason:'误点冲回'}},f.c)).toThrow(/索赔案件已结束/);
  expect(r.state).toEqual(beforeBlocked);
  expect(platformCreditRemaining(r.state,credit.id)).toBe(0);

  // 3) 关案前已冲回的旧凭证仍精确报「已冲回」；普通无关付款凭证仍允许正常冲回；缺 platform 的最小态仍兼容
  const firstPayment=r.state.payments.find(p=>p.id===firstPaymentId)!;
  expect(mistPaymentReverseBlock(r.state,firstPayment)).toContain('已冲回');
  const savedNormal=applyMistCommand(r.state,{type:'finance.payment.save',payload:{date:'2026-10-13',payee:'普通收款方',amount:50,currency:'USD',ref:'MISC-1'}},f.c);
  const normalId=savedNormal.result.id as string;
  expect(mistPaymentReverseBlock({payments:savedNormal.state.payments,payables:savedNormal.state.payables},savedNormal.state.payments.find(p=>p.id===normalId)!)).toBeNull();
  const revNormal=applyMistCommand(savedNormal.state,{type:'finance.payment.reverse',payload:{paymentId:normalId,reason:'重复入账'}},f.c);
  expect(revNormal.state.payments.some(p=>p.reversalOf===normalId)).toBe(true);
 });

 it('Wave 80-Fix-B: clears stale decision fields on claim resubmission and hardens pricing save/apply guards',()=>{
  // 1) Resubmitting a rejected claim disposition clears stale decision fields
  const f=invoiceFixture();
  let r=run(f.state,{type:'platform.claim.create',payload:{orderId:f.orderId,invoiceId:f.invoiceId,problem:'退回重提测试',fileIds:['written-po']}},f.c);
  const claimId=r.result.id!;
  r=run(r.state,{type:'platform.claim.disposition',payload:{claimId,kind:'Allowance',amount:10,quantity:0,unit:'',returnDisposition:'',basis:'初稿',fileIds:['written-po']}},f.c);
  const dispId=r.result.id!;
  r=run(r.state,{type:'platform.claim.submit',payload:{id:dispId}},f.c);
  r=run(r.state,{type:'platform.claim.decide',payload:{id:dispId,decision:'rejected',note:'需补证据'}},{...f.c,actorId:'leader',actorName:'审批负责人'});
  r=run(r.state,{type:'platform.claim.submit',payload:{id:dispId}},f.c);
  const resubmitted=r.state.platform.claims[0].dispositions[0];
  expect(resubmitted.state).toBe('pending');
  expect(resubmitted.reviewDecision).toBeUndefined();
  expect(resubmitted.decisionNote).toBeUndefined();
  expect(resubmitted.decidedById).toBeUndefined();
  expect(resubmitted.decidedBy).toBeUndefined();
  expect(resubmitted.decidedAt).toBeUndefined();
  expect(getPlatformReviews(r.state).find(t=>t.entityId===dispId)?.decision).toBeUndefined();

  // 2) pricing.save rejects non-Draft quotations and cancelled/void orders; freezes line unit
  const pf=fixture();
  const qLine={id:'ql-u',family:'fabric' as const,name:'面料',style:'F-1',qty:'10',unit:'米',price:'1.00',amount:'10.00',cost:'0.50'};
  pf.state.market.quotations.push(
   {id:'q-draft',code:'QT-D',customerId:'customer',customerName:'真实客户',currency:'USD',incoterm:'FOB',validUntil:'2026-12-31',status:'Draft',lines:[structuredClone(qLine)],total:'10.00',createdAt:pf.c.now,updatedAt:pf.c.now} as any,
   {id:'q-sent',code:'QT-S',customerId:'customer',customerName:'真实客户',currency:'USD',incoterm:'FOB',validUntil:'2026-12-31',status:'Sent',lines:[structuredClone(qLine)],total:'10.00',createdAt:pf.c.now,updatedAt:pf.c.now} as any,
   {id:'q-void',code:'QT-V',customerId:'customer',customerName:'真实客户',currency:'USD',incoterm:'FOB',validUntil:'2026-12-31',status:'Voided',lines:[structuredClone(qLine)],total:'10.00',createdAt:pf.c.now,updatedAt:pf.c.now} as any,
  );
  const basePricing={purchaseCostCny:10,refundRate:13,exchangeRate:7.2,profitMargin:10,commissionRate:0,basis:'核价测试'};
  expect(()=>run(pf.state,{type:'platform.pricing.save',payload:{...basePricing,quotationId:'q-sent',lineId:'ql-u',currency:'USD'}},pf.c)).toThrow(/报价草稿/);
  expect(()=>run(pf.state,{type:'platform.pricing.save',payload:{...basePricing,quotationId:'q-void',lineId:'ql-u',currency:'USD'}},pf.c)).toThrow(/报价草稿/);
  const cancelledOrderState=structuredClone(pf.state);
  cancelledOrderState.orders[0].governance!.status='cancelled';
  cancelledOrderState.orders[0].state='已取消';
  expect(()=>run(cancelledOrderState,{type:'platform.pricing.save',payload:{...basePricing,orderId:pf.orderId,currency:'USD'}},pf.c)).toThrow(/已取消/);
  const voidOrderState=structuredClone(pf.state);
  voidOrderState.orders[0].governance!.status='void';
  voidOrderState.orders[0].state='已作废';
  expect(()=>run(voidOrderState,{type:'platform.pricing.save',payload:{...basePricing,orderId:pf.orderId,currency:'USD'}},pf.c)).toThrow(/已作废/);

  const saved=run(pf.state,{type:'platform.pricing.save',payload:{...basePricing,quotationId:'q-draft',lineId:'ql-u',currency:'USD'}},pf.c);
  expect(saved.state.platform.pricing[0].unit).toBe('米');

  // 3) pricing.apply rejects unit mismatch and rounded '0.00' price
  const unitMismatchState=structuredClone(saved.state);
  unitMismatchState.market.quotations[0].lines[0].unit='码';
  expect(()=>run(unitMismatchState,{type:'platform.pricing.apply',payload:{id:saved.result.id!,note:'单位不匹配'}},pf.c)).toThrow(/单位/);

  const zeroPriceState=structuredClone(saved.state);
  zeroPriceState.platform.pricing.push({id:'pr-zero',orderId:'',quotationId:'q-draft',lineId:'ql-u',unit:'米',currency:'USD',purchaseCostCny:0.01,refundRate:0,exchangeRate:7.2,profitMargin:0,commissionRate:0,basis:'过小',netUsdCost:0.004,profitAmount:0,commissionAmount:0,finalUnitPrice:0.004,createdAt:pf.c.now});
  expect(()=>run(zeroPriceState,{type:'platform.pricing.apply',payload:{id:'pr-zero',note:'零价'}},pf.c)).toThrow(/0\.00/);
 });
});

describe('platform command payload guards (W111)', () => {
  it('rejects non-record payloads without initializing platform state, and rejects non-array BOM lines', () => {
    const f = fixture();
    delete (f.state as any).platform;
    const before = structuredClone(f.state);
    for (const payload of [undefined, null, [], 'bad']) {
      try {
        applyPlatformCommand(f.state, { type: 'platform.invoice.save', payload } as unknown as PlatformCommand, f.c);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(f.state).toEqual(before);
    }
    const fBom = fixture();
    const beforeBom = structuredClone(fBom.state);
    for (const lines of [undefined, null, {}, 'bad']) {
      try {
        applyPlatformCommand(fBom.state, { type: 'platform.bom.save', payload: { orderId: fBom.orderId, currency: 'CNY', description: 'x', labor: 0, overhead: 0, lines } } as unknown as PlatformCommand, fBom.c);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(fBom.state).toEqual(beforeBom);
    }
  });

  it('Wave 150 BE Pack B: uses Shanghai business year for CI/BOM codes and stores trimmed employee history note', () => {
    const f = orderApprovalFixture();
    const boundaryCtx = { ...f.c, now: '2026-12-31T18:00:00.000Z' }; // 2027-01-01 in Asia/Shanghai
    const invDraft = run(f.state, { type: 'platform.invoice.save', payload: { orderId: f.orderId, due: '2027-02-01', amount: 100, note: '跨年测试' } }, boundaryCtx);
    const invIssued = run(invDraft.state, { type: 'platform.invoice.issue', payload: { id: invDraft.result.id! } }, boundaryCtx);
    expect(invIssued.state.invoices.find(i => i.id === invIssued.result.invoiceId)?.code).toMatch(/^CI-2027-/);

    const bom = run(invIssued.state, { type: 'platform.bom.save', payload: { orderId: f.orderId, currency: 'USD', description: '跨年BOM', labor: 1, overhead: 1, lines: [{ description: '面料', quantity: 1, unit: '米', wastagePercent: 0, unitCost: 10 }] } }, boundaryCtx);
    const savedBom = bom.state.platform.boms.find(b => b.id === bom.result.id)!;
    expect(savedBom.code).toMatch(/^BOM-2027-/);

    const emp = run(bom.state, { type: 'platform.employee.save', payload: { name: '测试员工', department: '业务', position: '跟单', contact: '', startDate: '2027-01-01', note: '  入职核对  ', active: true } }, boundaryCtx);
    const savedEmp = emp.state.platform.employees.find(e => e.id === emp.result.id)!;
    expect(savedEmp.note).toBe('入职核对');
    expect(savedEmp.history[0].note).toBe('入职核对');
  });
});

describe('W160 platform hardening', () => {
  it('fills customerId, blocks domestic orders on save & issue, and validates due format and due >= issuedAt while preserving open=amount contract', () => {
    const f = orderApprovalFixture();
    const okDraft = run(f.state, { type: 'platform.invoice.save', payload: { orderId: f.orderId, due: '2026-10-13', amount: 100, note: '同日到期' } }, f.c);
    const issued = run(okDraft.state, { type: 'platform.invoice.issue', payload: { id: okDraft.result.id! } }, f.c);
    expect(issued.state.invoices[0]).toMatchObject({ customerId: 'customer', due: '2026-10-13', issuedAt: '2026-10-13', amount: 100, open: 100 });

    const fEarly = orderApprovalFixture();
    const earlyDraft = run(fEarly.state, { type: 'platform.invoice.save', payload: { orderId: fEarly.orderId, due: '2026-10-12', amount: 100, note: '早于开票日' } }, fEarly.c);
    expect(() => run(earlyDraft.state, { type: 'platform.invoice.issue', payload: { id: earlyDraft.result.id! } }, fEarly.c)).toThrow('到期日不能早于开票日期');

    // 历史草稿若存在非法到期日（如 'TBD'），签发必须拒绝
    const fBadDue = orderApprovalFixture();
    fBadDue.state.platform.invoiceDrafts.push({ id: 'bad-due-draft', orderId: fBadDue.orderId, due: 'TBD', amount: 100, note: '待定', state: 'Draft', createdAt: fBadDue.c.now });
    expect(() => run(fBadDue.state, { type: 'platform.invoice.issue', payload: { id: 'bad-due-draft' } }, fBadDue.c)).toThrow(/到期日/);

    const fDom = orderApprovalFixture();
    fDom.state.orders[0].tradeScope = 'domestic';
    expect(() => run(fDom.state, { type: 'platform.invoice.save', payload: { orderId: fDom.orderId, due: '2026-12-01', amount: 100, note: '内销草稿' } }, fDom.c)).toThrow('内销');
    fDom.state.platform.invoiceDrafts.push({ id: 'dom-draft', orderId: fDom.orderId, due: '2026-12-01', amount: 100, note: '内销旧草稿', state: 'Draft', createdAt: fDom.c.now });
    expect(() => run(fDom.state, { type: 'platform.invoice.issue', payload: { id: 'dom-draft' } }, fDom.c)).toThrow('内销');
  });

  it('requires actorId (trimmed), propagates trimmedCtx to downstream helpers, records actorId on creditApplications, evicts oldest assistantDrafts, and slides employee history', () => {
    const f = approvedClaim('Allowance');
    expect(() => run(f.state, { type: 'platform.assistant.saveDraft', payload: { title: 't', content: 'c', orderId: f.orderId } }, { ...f.c, actorId: '   ' })).toThrow('无法确认当前账号');
    expect(() => run(f.state, { type: 'platform.employee.save', payload: { name: 'A', department: 'D', position: 'P', contact: '', startDate: '2026-10-01', note: 'n', active: true } }, { ...f.c, actorId: '' })).toThrow('无法确认当前账号');

    // 下游 appendCommonCredit 收到的是 trim 后的 actorId
    const executed = run(f.state, { type: 'platform.claim.execute', payload: { id: f.dispositionId, warehouseId: f.warehouseId } }, { ...f.c, actorId: ' exec-1 ' });
    expect(executed.state.platform.credits[0].sourceVersions![0].createdById).toBe('exec-1');
    const creditId = executed.state.platform.credits[0].id;
    const applied = run(executed.state, { type: 'platform.credit.apply', payload: { creditId, invoiceId: f.invoiceId, amount: 5 } }, { ...f.c, actorId: ' fin-1 ' });
    expect(applied.state.platform.creditApplications[0].actorId).toBe('fin-1');
    const refunded = run(applied.state, { type: 'platform.credit.refund', payload: { creditId, amount: 5, date: '2026-10-13', reference: 'REF-1' } }, { ...f.c, actorId: 'fin-2' });
    expect(refunded.state.platform.creditApplications[1].actorId).toBe('fin-2');

    // assistantDrafts：本人配额 50 自动滑窗淘汰本人最旧；绝不跨用户或跨订单淘汰他人/失权订单草稿；全局 2000 触顶且本人无可淘汰草稿时报 LIMIT_EXCEEDED
    const draftState = structuredClone(f.state);
    draftState.platform.assistantDrafts = [
      { id: 'gm-draft', title: '总经理草稿', content: 'important', orderId: '', ownerId: 'gm', createdById: 'gm', createdAt: f.c.now },
      ...Array.from({ length: 50 }, (_, i) => ({
        id: `ad-${i}`, title: 't', content: 'c', orderId: '', ownerId: 'sales', createdById: 'sales', createdAt: f.c.now,
      })),
    ];
    const savedOwnEvict = run(draftState, { type: 'platform.assistant.saveDraft', payload: { title: 'new-1', content: 'c', orderId: '' } }, { ...f.c, actorId: 'sales' });
    expect(savedOwnEvict.state.platform.assistantDrafts).toHaveLength(51);
    expect(savedOwnEvict.state.platform.assistantDrafts.some(d => d.id === 'ad-49')).toBe(false);
    expect(savedOwnEvict.state.platform.assistantDrafts.some(d => d.id === 'gm-draft')).toBe(true);
    expect(savedOwnEvict.state.platform.assistantDrafts[0]).toMatchObject({ title: 'new-1', ownerId: 'sales', createdById: 'sales' });

    // 订单草稿：保留不写 ownerId，写入 createdById，本人同订单超过 50 条滑窗淘汰，其他订单草稿不受影响
    const orderDraftState = structuredClone(f.state);
    orderDraftState.platform.assistantDrafts = [
      { id: 'other-order-own', title: '旧订单草稿', content: 'c', orderId: 'other-order', createdById: 'sales', createdAt: f.c.now },
      ...Array.from({ length: 50 }, (_, i) => ({
        id: `od-${i}`, title: 't', content: 'c', orderId: f.orderId, createdById: 'sales', createdAt: f.c.now,
      })),
    ];
    const savedOrderDraft = run(orderDraftState, { type: 'platform.assistant.saveDraft', payload: { title: 'new-od', content: 'c', orderId: f.orderId } }, { ...f.c, actorId: 'sales' });
    expect(savedOrderDraft.state.platform.assistantDrafts).toHaveLength(51);
    expect(savedOrderDraft.state.platform.assistantDrafts.some(d => d.id === 'od-49')).toBe(false);
    expect(savedOrderDraft.state.platform.assistantDrafts.some(d => d.id === 'other-order-own')).toBe(true);
    expect(savedOrderDraft.state.platform.assistantDrafts[0].ownerId).toBeUndefined();
    expect(savedOrderDraft.state.platform.assistantDrafts[0].createdById).toBe('sales');

    // 全局满 2000 条且本人 0 条可淘汰草稿时，必须抛 LIMIT_EXCEEDED，绝不删除他人草稿
    const globalFullState = structuredClone(f.state);
    globalFullState.platform.assistantDrafts = Array.from({ length: 2000 }, (_, i) => ({
      id: `gm-${i}`, title: 't', content: 'c', orderId: '', ownerId: 'gm', createdById: 'gm', createdAt: f.c.now,
    }));
    let limitErr: any;
    try {
      run(globalFullState, { type: 'platform.assistant.saveDraft', payload: { title: 'blocked', content: 'c', orderId: '' } }, { ...f.c, actorId: 'sales' });
    } catch (err) {
      limitErr = err;
    }
    expect(limitErr?.code).toBe('LIMIT_EXCEEDED');
    expect(globalFullState.platform.assistantDrafts).toHaveLength(2000);
    expect(globalFullState.platform.assistantDrafts[1999].id).toBe('gm-1999');

    // boms / pricing 上限
    const bomState = structuredClone(f.state);
    bomState.platform.boms = Array.from({ length: 5000 }, (_, i) => ({
      id: `b-${i}`, code: `BOM-${i}`, orderId: f.orderId, description: 'd', currency: 'USD', lines: [], labor: 0, overhead: 0, total: 0, state: 'Draft' as const, createdAt: f.c.now,
    }));
    expect(() => run(bomState, { type: 'platform.bom.save', payload: { orderId: f.orderId, currency: 'USD', description: 'over', labor: 0, overhead: 0, lines: [{ description: 'x', quantity: 1, unit: 'm', wastagePercent: 0, unitCost: 1 }] } }, f.c)).toThrow('已达上限');

    const pricingState = structuredClone(f.state);
    pricingState.platform.pricing = Array.from({ length: 5000 }, (_, i) => ({
      id: `pr-${i}`, orderId: f.orderId, purchaseCostCny: 10, refundRate: 13, exchangeRate: 7.2, profitMargin: 10, commissionRate: 0, basis: 'b', netUsdCost: 1, profitAmount: 0.1, commissionAmount: 0, finalUnitPrice: 1.1, createdAt: f.c.now,
    }));
    expect(() => run(pricingState, { type: 'platform.pricing.save', payload: { orderId: f.orderId, purchaseCostCny: 10, refundRate: 13, exchangeRate: 7.2, profitMargin: 10, commissionRate: 0, basis: 'b' } }, f.c)).toThrow('已达上限');

    // employees.history 满 500 条仍可正常离职停用，滑动保留最新 500 条
    const empState = structuredClone(f.state);
    empState.platform.employees = [{ id: 'emp-1', name: '张', department: 'D', position: 'P', contact: '', startDate: '2026-01-01', note: 'n', active: true, history: Array.from({ length: 500 }, (_, i) => ({ at: f.c.now, actor: 'a', note: `h-${i}` })) }];
    const deactivated = run(empState, { type: 'platform.employee.save', payload: { id: 'emp-1', name: '张', department: 'D', position: 'P', contact: '', startDate: '2026-01-01', note: '离职停用', active: false } }, f.c);
    const emp = deactivated.state.platform.employees.find(e => e.id === 'emp-1')!;
    expect(emp.active).toBe(false);
    expect(emp.history).toHaveLength(500);
    expect(emp.history[0].note).toBe('h-1');
    expect(emp.history[499].note).toBe('离职停用');
  });

  it('recomputes fabricCost standard version when rebinding supplier group and checks referenced fiberKeys on both status re-enable and standard.save(active=true)', () => {
    const f = fixture();
    f.state.market.suppliers.push(
      { id: 'sup-a', code: 'SA', name: 'A厂', type: '工厂', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '', leadDays: 1, status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: f.c.now, updatedAt: f.c.now },
      { id: 'sup-b', code: 'SB', name: 'B厂', type: '工厂', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '', leadDays: 1, status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: f.c.now, updatedAt: f.c.now },
    );
    let r = run(f.state, { type: 'platform.fabricCost.material.save', payload: { name: '羊毛', fiberKey: 'wool', pricePerKg: 100 } }, f.c);
    const woolId = r.result.id!;
    const stdPayload = {
      active: true,
      effectiveFrom: '2026-10-01',
      orderTiers: [{ id: 't1', label: '常规', colorCondition: { minColors: 1 }, minMeters: 100, processingAdjustment: 0, normalYieldFactor: 1.1 }],
      baseFeeMatrix: { primaryFiberThreshold: 60, primaryFiberKeys: ['wool'], yarnCountTiers: [{ yarnCount: 20, highTierFee: 30, blendTierFee: 25 }] },
      weightRules: { baseMinGsm: 300, baseMaxGsm: 500, heavyTiers: [] },
      seriesAddons: [],
      specialBlendAddons: [],
      finishAddons: [],
    };
    r = run(r.state, { type: 'platform.fabricCost.standard.save', payload: { ...stdPayload, supplierId: 'sup-a', supplierName: 'A厂' } }, f.c);
    const stdAId = r.result.id!;
    r = run(r.state, { type: 'platform.fabricCost.standard.save', payload: { ...stdPayload, supplierId: 'sup-b', supplierName: 'B厂' } }, f.c);
    expect(r.result.version).toBe(1);
    // 将未引用的 A 厂 V1 改绑到 B 厂：必须重算版本号为 V2，防止同组重号
    r = run(r.state, { type: 'platform.fabricCost.standard.save', payload: { ...stdPayload, id: stdAId, supplierId: 'sup-b', supplierName: 'B厂' } }, f.c);
    expect(r.result.version).toBe(2);
    expect(r.state.platform.fabricCostStandards!.find(s => s.id === stdAId)?.version).toBe(2);

    // 停用全部标准后删除原料 wool，再通过 standard.status 或 standard.save(active: true) 重新启用时均必须拒绝并列出缺失键
    r = run(r.state, { type: 'platform.fabricCost.standard.status', payload: { id: stdAId, active: false } }, f.c);
    const stdBId = r.state.platform.fabricCostStandards!.find(s => s.id !== stdAId)!.id;
    r = run(r.state, { type: 'platform.fabricCost.standard.status', payload: { id: stdBId, active: false } }, f.c);
    r = run(r.state, { type: 'platform.fabricCost.material.delete', payload: { id: woolId } }, f.c);
    expect(() => run(r.state, { type: 'platform.fabricCost.standard.status', payload: { id: stdAId, active: true } }, f.c)).toThrow(/wool/);
    expect(() => run(r.state, { type: 'platform.fabricCost.standard.save', payload: { ...stdPayload, id: stdAId, supplierId: 'sup-b', supplierName: 'B厂', active: true } }, f.c)).toThrow(/wool/);
    // 补回原料后允许重新启用
    r = run(r.state, { type: 'platform.fabricCost.material.save', payload: { name: '羊毛', fiberKey: 'wool', pricePerKg: 110 } }, f.c);
    r = run(r.state, { type: 'platform.fabricCost.standard.status', payload: { id: stdAId, active: true } }, f.c);
    expect(r.state.platform.fabricCostStandards!.find(s => s.id === stdAId)?.active).toBe(true);
  });

  it('W161-NIT: validates title and content before evicting existing assistantDrafts', () => {
    const f = fixture();
    const state = structuredClone(f.state);
    state.platform.assistantDrafts = Array.from({ length: 50 }, (_, i) => ({
      id: `keep-${i}`, title: `草稿-${i}`, content: 'preserved', orderId: '', ownerId: 'sales', createdById: 'sales', createdAt: f.c.now,
    }));

    expect(() => applyPlatformCommand(state, {
      type: 'platform.assistant.saveDraft',
      payload: { title: '   ', content: 'valid', orderId: '' },
    }, { ...f.c, actorId: 'sales' })).toThrow('草稿标题');
    expect(state.platform.assistantDrafts).toHaveLength(50);
    expect(state.platform.assistantDrafts[49].id).toBe('keep-49');

    expect(() => applyPlatformCommand(state, {
      type: 'platform.assistant.saveDraft',
      payload: { title: 'valid', content: '   ', orderId: '' },
    }, { ...f.c, actorId: 'sales' })).toThrow('可审阅草稿');
    expect(state.platform.assistantDrafts).toHaveLength(50);
    expect(state.platform.assistantDrafts[49].id).toBe('keep-49');

    expect(() => applyPlatformCommand(state, {
      type: 'platform.assistant.saveDraft',
      payload: { title: 'valid', content: 'x'.repeat(20_001), orderId: '' },
    }, { ...f.c, actorId: 'sales' })).toThrow('可审阅草稿');
    expect(state.platform.assistantDrafts).toHaveLength(50);
    expect(state.platform.assistantDrafts[49].id).toBe('keep-49');
  });
});
