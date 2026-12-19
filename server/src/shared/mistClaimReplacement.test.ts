import {getOrderGovernanceReviews} from './mistOrderGovernance';
import {describe,it,expect} from 'vitest';
import {applyMistCommand,createMistState,type MistCommand,type MistContext} from './mistWorkspace';
import {seedIssuedClaimSource,testClaimNumberConsumer} from './mistClaimTestFixtures';
import {assertClaimReplacementShipped,assertReplacementOrder,replacementDeclaredUnitPrice,syncClaimReplacementShipments} from './mistClaimReplacement';
import {getPlatformClaimSourceOptions} from './mistPlatform';
import {claimLedger} from './mistClaimCoordination';
import {draftCustomsDeclaration} from './mistCustomsDeclaration';
import {declaredLineAmountMinor,lineAmountMinor,mistMoneyMinor} from './mistWorkspacePure';
import {declaredPriceText,prepareGeneratedSnapshot} from './mistDocumentGeneration';
import {renderGeneratedDocumentHtml} from '../templates/generatedDocument';
function fixture(){
 let id=0;const c:MistContext={id:()=>`replacement-${++id}`,now:'2026-10-13T08:00:00Z',actorId:'business',actorName:'业务员',can:()=>true,members:[{id:'business',name:'业务员',active:true,groups:['garment']}],consumeBusinessNumber:testClaimNumberConsumer('2026-10-13T08:00:00Z'),authority:{supplier:{},claimReviewerId:'leader',orderReviewerIds:{garment:['leader'],fabric:['leader']}}};let state=createMistState(c,'empty');
 const run=(command:MistCommand,context=c)=>{const result=applyMistCommand(state,command,context);state=result.state;return result.result;};
 run({type:'market.customer.create',payload:{input:{name:'客户',country:'DE',city:'柏林',industry:'成衣',ownerId:'business',grade:'A',currency:'USD',terms:'OA30',incoterm:'FOB',categories:'成衣',creditLimit:0,since:'2026-10-13'}}});
 run({type:'files.add',payload:{file:{id:'proof',name:'补发确认.pdf',mimeType:'application/pdf',size:10,storageKey:'test/proof',createdAt:c.now}}});
 const original=run({type:'order.create',payload:{type:'garment',customerId:state.customers[0].id,season:'AW',currency:'USD',due:'2026-11-01',ownerId:'business',governance:{kind:'external',poNumber:'PO1',confirmationFileIds:['proof'],internalPurpose:'',receiver:'',paymentMethod:'OA',depositPercent:null,preShipmentPercent:100,paymentNote:'OA30',incoterm:'FOB',deliveryPlace:'上海'},lines:[{name:'羊毛大衣',style:'CT1',img:'coat',qty:10,unit:'件',price:90,fulfillmentMode:'full_package',cmtIncludedItems:[]}]}}).orderId!;
 const approve=(orderId:string)=>{run({type:'order.governance.submit',payload:{orderId}});run({type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'核对合同及补发确认'}},{...c,actorId:'leader'});};approve(original);
 const invoice=run({type:'platform.invoice.save',payload:{orderId:original,due:'2026-12-01',amount:900,note:'原单'}}).id!,invoiceId=run({type:'platform.invoice.issue',payload:{id:invoice}}).invoiceId!;seedIssuedClaimSource(state,invoiceId);
 const warehouseId=run({type:'fulfillment.claimInventory.warehouse.save',payload:{code:'SH',name:'上海仓',address:'上海',active:true}}).id!;
 const claimId=run({type:'platform.claim.create',payload:{orderId:original,invoiceId,problem:'一件破损',fileIds:['proof']}}).id!;
 const dispositionId=run({type:'platform.claim.disposition',payload:{claimId,kind:'Replace',amount:0,quantity:1,unit:'件',returnDisposition:'Scrap',basis:'退回报废并补发同款一件',fileIds:['proof']}}).id!;
 run({type:'platform.claim.submit',payload:{id:dispositionId}});run({type:'platform.claim.decide',payload:{id:dispositionId,decision:'approved',note:'按书面确认执行'}},{...c,actorId:'leader'});run({type:'platform.claim.execute',payload:{id:dispositionId,warehouseId}});
 const createCommand={type:'platform.claim.replacement.createOrder' as const,payload:{id:dispositionId,due:'2026-11-01',incoterm:'CPT',deliveryPlace:'柏林',confirmationFileIds:['proof']}};
 const create=()=>run(createCommand).orderId!;
 const declaration=(orderId:string)=>{const line=state.orderLines.find(l=>l.orderId===orderId)!,source=structuredClone(state.fulfillment.shipments[0]);source.id='new-shipment';source.code='NEW';source.state='draft';source.lines=[{orderId,lineId:line.id,quantity:1,productionId:'new-production'}];state.fulfillment.shipments.push(source);const id=run({type:'fulfillment.customs.save',payload:{shipmentId:source.id,status:'draft',declarationNo:'',broker:'',hsCode:'',origin:'',tradeMode:'',declaredAt:'',clearedAt:'',evidence:'',fileIds:[],note:''}}).id!;return{id,orderId,lineId:line.id,shipmentId:source.id};};
 return{c,run,approve,create,createCommand,original,claimId,dispositionId,declaration,get state(){return state;}};
}
const reviewPayload=(id:string,orderId:string)=>({id,orderId,unitPrice:90,originalDeclarationNo:'OLD-EXPORT',returnReference:'RETURN-1',taxHandling:'原出口税务资料核对',basis:'同款原出口价',fileIds:['proof']});
describe('claim replacement sources and commercial separation',()=>{
 it('prints reviewed replacement value as customs-only with no payment due',()=>{
  const f=fixture(),id=f.create();f.approve(id);const scope=f.declaration(id);
  f.state.settings.companyProfile={legalName:'测试贸易公司',englishName:'Example Trading Co.',address:'上海',englishAddress:'Shanghai',phone:'',email:'',taxId:'',customsCode:'',bankName:'',bankAccount:'',swift:'',defaultCurrency:'USD'};
  f.run({type:'fulfillment.customs.reviewReplacement',payload:reviewPayload(scope.id,id)});
  const before=structuredClone(f.state),snapshot=prepareGeneratedSnapshot(f.state,{type:'fulfillment.documents.generate',payload:{shipmentId:scope.shipmentId,orderId:id,type:'CI'}},f.c),html=renderGeneratedDocumentHtml(snapshot);
  expect(snapshot.table!.totals!.amount).toBe('USD 90.00');
  expect(html).toContain('免费补发');
  expect(html).toMatch(/no charge/i);
  expect(html).toMatch(/value for customs purposes only/i);
  expect(f.state).toEqual(before);
 });
 it('creates one zero receivable draft from exact approved quantity, preserving original records',()=>{const f=fixture(),before=structuredClone({orders:f.state.orders,lines:f.state.orderLines,invoices:f.state.invoices,payments:f.state.payments}),id=f.create(),order=f.state.orders.find(o=>o.id===id)!;expect(order).toMatchObject({amount:0,qty:1,state:'订单草稿',replacementSource:{claimId:f.claimId,dispositionId:f.dispositionId,sourceOrderId:f.original,createdById:'business'}});expect(order.governance).toMatchObject({status:'draft',effectiveVersion:0,rounds:[],contract:{kind:'external',paymentMethod:'OTHER',preShipmentPercent:0}});expect(f.state.orders.filter(o=>o.id!==id)).toEqual(before.orders);expect(f.state.orderLines.filter(l=>l.orderId!==id)).toEqual(before.lines);expect(f.state.invoices).toEqual(before.invoices);expect(f.state.payments).toEqual(before.payments);expect(()=>f.create()).toThrow('已生成');});
 it.each(['orders:write','aftersales:write'])('requires both scopes, denying missing %s without mutation',scope=>{const f=fixture(),before=structuredClone(f.state);expect(()=>f.run(f.createCommand,{...f.c,can:value=>value!==scope})).toThrow('权限');expect(f.state).toEqual(before);});
 it('fails closed without authority or an executed approved disposition',()=>{const f=fixture();expect(()=>f.run(f.createCommand,{...f.c,can:undefined})).toThrow('权限');f.state.platform.claims[0].dispositions[0].state='approved';expect(()=>f.create()).toThrow('已执行');});
 it('rejects missing, unrelated, or overlong (>200 chars) confirmation file IDs',()=>{const f=fixture();for(const confirmationFileIds of [[],['foreign'],['x'.repeat(201)]])expect(()=>f.run({...f.createCommand,payload:{...f.createCommand.payload,confirmationFileIds}})).toThrow(/确认附件/);});
 it('requires a new actual order approval',()=>{const f=fixture(),id=f.create();f.approve(id);const order=f.state.orders.find(o=>o.id===id)!;expect(order.governance).toMatchObject({status:'approved',approvedBy:'leader',effectiveVersion:1});expect(order.governance!.rounds[0].requesterId).toBe('business');expect(assertReplacementOrder(f.state,order)).toBeTruthy();});
 it.each(['price','qty','style','unit'] as const)('rejects replacement %s changes before submission',key=>{const f=fixture(),id=f.create(),order=f.state.orders.find(o=>o.id===id)!,lines=f.state.orderLines.filter(l=>l.orderId===id).map(l=>({...l,[key]:key==='price'?1:key==='qty'?2:'other'})),before=structuredClone(f.state);expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:id,input:order.governance!.contract,lines}})).toThrow('批准来源');expect(f.state).toEqual(before);});
 it('rejects purpose/currency changes and extra overship allowances',()=>{const f=fixture(),id=f.create(),order=f.state.orders.find(o=>o.id===id)!;expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:id,input:{...order.governance!.contract,kind:'internal',receiver:'组',internalPurpose:'内部'}}})).toThrow('批准来源');expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:id,input:order.governance!.contract,orderPatch:{currency:'CNY'}}})).toThrow('批准来源');expect(()=>f.run({type:'order.governance.requestOverShip',payload:{orderId:id,lineId:f.state.orderLines.at(-1)!.id,quantity:1,reason:'多补'}})).toThrow('不能另增溢装');});
 it('keeps the claim open before the replacement shipment departs in full',()=>{const f=fixture(),row=f.state.platform.claims[0].dispositions[0];expect(()=>assertClaimReplacementShipped(f.state,row)).toThrow('尚未生成');const id=f.create();expect(()=>assertClaimReplacementShipped(f.state,row)).toThrow('尚未发齐');const scope=f.declaration(id);f.state.fulfillment.shipments.find(s=>s.id===scope.shipmentId)!.state='departed';expect(()=>assertClaimReplacementShipped(f.state,row)).not.toThrow();expect(f.state.fulfillment.shipments[0].lines[0].orderId).toBe(f.original);});
 it('requires a positive declared value and dedicated customs authority with traceable facts',()=>{const f=fixture(),id=f.create(),scope=f.declaration(id),payload=reviewPayload(scope.id,id);expect(()=>replacementDeclaredUnitPrice(f.state,scope.shipmentId,id,scope.lineId)).toThrow('尚未核定');expect(()=>f.run({type:'fulfillment.customs.reviewReplacement',payload},{...f.c,can:scope=>scope!=='customs:clear'})).toThrow('单证');expect(()=>f.run({type:'fulfillment.customs.reviewReplacement',payload:{...payload,unitPrice:0}})).toThrow('正数');f.run({type:'fulfillment.customs.reviewReplacement',payload},{...f.c,actorId:'logistics',actorName:'单证员'});expect(replacementDeclaredUnitPrice(f.state,scope.shipmentId,id,scope.lineId)).toBe(90);expect(f.state.fulfillment.customs[0].replacementReviews![0]).toMatchObject({actorId:'logistics',originalDeclarationNo:'OLD-EXPORT',returnReference:'RETURN-1'});});
 it('issues customs CI without a zero receivable and locks valuation after issue',()=>{const f=fixture(),id=f.create();f.approve(id);const scope=f.declaration(id),payload=reviewPayload(scope.id,id),doc=f.run({type:'fulfillment.documents.save',payload:{shipmentId:scope.shipmentId,orderId:id,type:'CI',number:'CI-REPLACEMENT',title:'商业发票',dueDate:'',content:'Replacement, no charge; customs value USD90',fileIds:['proof']}}).id!;expect(()=>f.run({type:'fulfillment.documents.issue',payload:{id:doc}})).toThrow('尚未核定');f.run({type:'fulfillment.customs.reviewReplacement',payload});const before=structuredClone(f.state.invoices);f.run({type:'fulfillment.documents.issue',payload:{id:doc}});expect(f.state.invoices).toEqual(before);expect(f.state.fulfillment.documents.find(d=>d.id===doc)).toMatchObject({status:'issued',replacementDeclaredAmount:90});expect(f.state.fulfillment.documents.find(d=>d.id===doc)!.invoiceId).toBeUndefined();expect(()=>f.run({type:'fulfillment.customs.reviewReplacement',payload:{...payload,unitPrice:100}})).toThrow('作废原补发CI');expect(()=>f.run({type:'platform.invoice.save',payload:{orderId:id,amount:1,due:'2026-12-01',note:'不得开票'}})).toThrow();});
});

it('uses reviewed customs value instead of zero order price and refuses unreviewed external declaration facts',()=>{
 const f=fixture(),orderId=f.create();f.approve(orderId);const scope=f.declaration(orderId);
 f.run({type:'fulfillment.customs.classify.save',payload:{family:'garment',hsCode:'6203310000',declaredName:'羊毛外套',brandType:'0',preference:'0',elements:['机织','外套','男式','羊毛混纺','无'],styles:['CT1'],legalUnit:'件',secondUnit:''}});
 let shipment=f.state.fulfillment.shipments.find(s=>s.id===scope.shipmentId)!;expect(draftCustomsDeclaration(f.state,shipment).blockers).toContain('补发申报货值尚未核定');
 const before=structuredClone(f.state);expect(()=>f.run({type:'fulfillment.customs.save',payload:{id:scope.id,shipmentId:scope.shipmentId,status:'submitted',declarationNo:'NEW',broker:'报关行',hsCode:'6203310000',origin:'CN',tradeMode:'无代价抵偿',declaredAt:'2026-10-13',clearedAt:'',evidence:'',fileIds:[],note:''}})).toThrow('尚未核定');expect(f.state).toEqual(before);
 f.run({type:'fulfillment.customs.reviewReplacement',payload:reviewPayload(scope.id,orderId)});shipment=f.state.fulfillment.shipments.find(s=>s.id===scope.shipmentId)!;const draft=draftCustomsDeclaration(f.state,shipment);expect(draft.items[0]).toMatchObject({quantity:1,amount:90,unitPrice:90,currency:'USD'});expect(f.state.orderLines.find(l=>l.orderId===orderId)!.price).toBe(0);
});
it('returns actual shipment facts to claim readers and does not call old goods disposal customer completion',()=>{
 const f=fixture(),orderId=f.create();f.approve(orderId);f.state.platform.claimGoods[0].state='Scrapped';let claim=f.state.platform.claims[0];expect(claimLedger(f.state,claim).customerGoodsOpen).toBe(true);
 const scope=f.declaration(orderId),shipment=f.state.fulfillment.shipments.find(s=>s.id===scope.shipmentId)!;shipment.state='departed';shipment.departedAt=f.c.now;
 f.run({type:'order.checklist',payload:{orderId,itemId:f.state.orders.find(o=>o.id===orderId)!.checklist[0].id,done:true}},{...f.c,actorId:'logistics'});
 claim=f.state.platform.claims[0];expect(claim.dispositions[0].replacementShipments).toEqual([{shipmentId:scope.shipmentId,code:'NEW',quantity:1,departedAt:f.c.now}]);expect(claimLedger(f.state,claim).customerGoodsOpen).toBe(false);expect(f.state.notifications.filter(n=>n.title==='补发已出运')).toHaveLength(1);expect(f.state.notifications.find(n=>n.title==='补发已出运')!.recipientIds).toEqual(['business']);
 f.run({type:'order.checklist',payload:{orderId,itemId:f.state.orders.find(o=>o.id===orderId)!.checklist[1].id,done:true}});expect(f.state.notifications.filter(n=>n.title==='补发已出运')).toHaveLength(1);
});

it('rejects combining free replacement with ordinary sale goods before creating a shipment',()=>{
 const f=fixture(),id=f.create(),line=f.state.orderLines.find(l=>l.orderId===id)!,before=structuredClone(f.state);expect(()=>f.run({type:'fulfillment.shipments.save',payload:{lines:[f.state.fulfillment.shipments[0].lines[0],{orderId:id,lineId:line.id,productionId:'new-production',quantity:1}]}} as never)).toThrow('分开出运');expect(f.state).toEqual(before);
});

it('does not silently reuse ordinary export tax filing for a free replacement',()=>{
 const f=fixture(),id=f.create(),scope=f.declaration(id);f.state.fulfillment.customs[0].status='cleared';f.state.fulfillment.shipments.find(s=>s.id===scope.shipmentId)!.state='departed';f.state.fulfillment.shipments.find(s=>s.id===scope.shipmentId)!.departedAt=f.c.now;expect(()=>f.run({type:'rebate.claim.file',payload:{customsId:scope.id}} as never)).toThrow('不支持补发单独申报退税');
});

it('invalidates generated customs items when a draft valuation changes, retaining the prior review audit',()=>{
 const f=fixture(),id=f.create(),scope=f.declaration(id);f.run({type:'fulfillment.customs.classify.save',payload:{family:'garment',hsCode:'6203310000',declaredName:'羊毛外套',brandType:'0',preference:'0',elements:['机织','外套','男式','羊毛混纺','无'],styles:['CT1'],legalUnit:'件',secondUnit:''}});
 f.run({type:'fulfillment.customs.reviewReplacement',payload:reviewPayload(scope.id,id)});f.run({type:'fulfillment.customs.items',payload:{id:scope.id}});expect(f.state.fulfillment.customs[0].items![0].amount).toBe(90);
 f.run({type:'fulfillment.customs.reviewReplacement',payload:{...reviewPayload(scope.id,id),unitPrice:95}});expect(f.state.fulfillment.customs[0].items).toBeUndefined();expect(f.state.fulfillment.customs[0].itemsAt).toBeUndefined();expect(f.state.fulfillment.customs[0].itemsBy).toBeUndefined();expect(draftCustomsDeclaration(f.state,f.state.fulfillment.shipments.find(s=>s.id===scope.shipmentId)!).items[0].amount).toBe(95);expect(f.state.events.filter(e=>(e as any).audit?.action==='replacement.export.review').map(e=>(e as any).audit.review.unitPrice)).toEqual([95,90]);
});

it.each(['void','requestCancel','closeLine'] as const)('does not let a source-bound replacement bypass its obligation via %s',action=>{
 const f=fixture(),id=f.create();if(action!=='void')f.approve(id);const before=structuredClone(f.state),line=f.state.orderLines.find(l=>l.orderId===id)!;
 const command=action==='closeLine'?{type:'order.governance.closeLine' as const,payload:{orderId:id,lineId:line.id,reason:'结束补发'}}:{type:('order.governance.'+action) as 'order.governance.void'|'order.governance.requestCancel',payload:{orderId:id,reason:'结束补发'}};
 expect(()=>f.run(command)).toThrow(action==='closeLine'?'补发货物尚未发齐':'补发订单不能单独');expect(f.state).toEqual(before);
});

it('refuses approval of a previously pending replacement cancellation, while allowing its rejection to unlock fulfillment',()=>{
 const f=fixture(),id=f.create();f.approve(id);const g=f.state.orders.find(o=>o.id===id)!.governance!;g.cancellation={id:'old-cancel',status:'pending',reason:'撤回补发',requesterId:'business',requesterName:'业务员',requestedAt:f.c.now,reviewerIds:['leader']};const before=structuredClone(f.state),actor={...f.c,actorId:'leader',actorName:'负责人'};
 expect(()=>f.run({type:'order.governance.decide',payload:{id:id+'#cancel:old-cancel',decision:'approved',note:'批准'}},actor)).toThrow('补发订单不能单独取消');expect(f.state).toEqual(before);f.run({type:'order.governance.decide',payload:{id:id+'#cancel:old-cancel',decision:'rejected',note:'继续批准的补发'}},actor);expect(f.state.orders.find(o=>o.id===id)!.governance!.cancellation!.status).toBe('rejected');expect(f.state.orders.find(o=>o.id===id)!.governance!.status).toBe('approved');
});
it('refuses a previously pending short close but permits rejection without changing approved quantities',()=>{
 const f=fixture(),id=f.create();f.approve(id);const line=f.state.orderLines.find(l=>l.orderId===id)! as typeof f.state.orderLines[number]&{closure:any};line.closure={id:'old-close',status:'pending',quantity:0,ordered:1,min:1,max:1,reason:'少发结案',requesterId:'business',requesterName:'业务员',requestedAt:f.c.now,reviewerIds:['leader']};const before=structuredClone(f.state),actor={...f.c,actorId:'leader',actorName:'负责人'},reviewId=id+'#close:'+line.id;
 expect(()=>f.run({type:'order.governance.decide',payload:{id:reviewId,decision:'approved',note:'批准'}},actor)).toThrow('补发货物尚未发齐');expect(f.state).toEqual(before);f.run({type:'order.governance.decide',payload:{id:reviewId,decision:'rejected',note:'继续发齐补发'}},actor);expect((f.state.orderLines.find(l=>l.id===line.id) as typeof line).closure.status).toBe('rejected');expect(f.state.orderLines.find(l=>l.id===line.id)!.qty).toBe(1);
});
it('allows the replacement line to close after its full actual shipment',()=>{
 const f=fixture(),id=f.create();f.approve(id);const scope=f.declaration(id),shipment=f.state.fulfillment.shipments.find(s=>s.id===scope.shipmentId)!;shipment.state='departed';shipment.departedAt=f.c.now;f.run({type:'order.governance.closeLine',payload:{orderId:id,lineId:scope.lineId,reason:'已按批准数量发齐'}});expect((f.state.orderLines.find(l=>l.id===scope.lineId) as any).closure).toMatchObject({status:'closed',quantity:1,ordered:1});
});

it('presents a source-bound replacement review in business terms without changing its frozen contract',()=>{
 const f=fixture(),id=f.create();f.run({type:'order.governance.submit',payload:{orderId:id}});const snapshot=structuredClone(f.state.orders.find(o=>o.id===id)!.governance!.rounds[0].snapshot),review=getOrderGovernanceReviews(f.state).find(r=>r.entityId===id)!,details=Object.fromEntries(review.details.map(d=>[d.label,d.value]));expect(details).toMatchObject({'订单用途':'换货补发','来源案件':f.state.platform.claims[0].code,'客户收款':'无需收款','溢短装':'按批准数量'});expect(details['付款']).toBeUndefined();expect(details['出运前累计收款']).toBeUndefined();expect(JSON.stringify(review.details)).not.toContain('OTHER');expect(review.fileIds).toEqual(['proof']);expect(f.state.orders.find(o=>o.id===id)!.governance!.rounds[0].snapshot).toEqual(snapshot);
});

it('completes end-to-end domestic claim replacement without incoterm or customs and enforces tradeScope consistency',()=>{
 let id=0;
 const c:MistContext={
  id:()=>`dom-rep-${++id}`,
  now:'2026-10-15T12:00:00Z',
  actorId:'business',
  actorName:'内销业务员',
  can:()=>true,
  members:[{id:'business',name:'内销业务员',active:true,groups:['fabric','garment']}],
  consumeBusinessNumber:testClaimNumberConsumer('2026-10-15T12:00:00Z'),
  authority:{supplier:{},claimReviewerId:'leader',orderReviewerIds:{garment:['leader'],fabric:['leader']}},
 };
 let state=createMistState(c,'empty');
 const run=(command:MistCommand,context=c)=>{const r=applyMistCommand(state,command,context);state=r.state;return r.result;};

 // 1) 建立纯内销客户与纯内销面料订单（无 incoterm）并审批生效
 run({type:'market.customer.create',payload:{input:{name:'华东品牌服饰',country:'中国',city:'上海',industry:'女装',ownerId:'business',grade:'A',currency:'CNY',terms:'月结30天',incoterm:'',categories:'面料',creditLimit:0,since:'2026-10-01'}}});
 run({type:'files.add',payload:{file:{id:'dom-proof',name:'内销补发确认.pdf',mimeType:'application/pdf',size:12,storageKey:'test/dom-proof',createdAt:c.now}}});
 const originalOrderId=run({type:'order.create',payload:{
  type:'fabric',tradeScope:'domestic',customerId:state.customers[0].id,season:'26AW',currency:'CNY',due:'2026-11-30',ownerId:'business',
  governance:{kind:'external',poNumber:'CN-PO-100',confirmationFileIds:['dom-proof'],internalPurpose:'',receiver:'',paymentMethod:'OA',depositPercent:null,paymentNote:'验收后30天人民币转账',incoterm:'',deliveryPlace:'上海青浦仓'},
  lines:[{name:'双面羊绒面料',style:'CN-FAB-1',img:'fabric',qty:100,unit:'米',price:113,sampleGate:{pilotRequired:false,headRequired:false,note:'内销翻单'}}],
 }}).orderId!;
 const approve=(orderId:string)=>{
  run({type:'order.governance.submit',payload:{orderId}});
  run({type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'批准内销订单'}},{...c,actorId:'leader',actorName:'审批主管'});
 };
 approve(originalOrderId);

 // 2) 登记原内销生产分支与已离港内销发运，并开具国内含税发票（无出口 CI）
 const origLineId=state.orderLines.find(l=>l.orderId===originalOrderId)!.id;
 state.productions.push({id:'dom-prod-1',code:'PROD-CN-1',orderId:originalOrderId,lineId:origLineId,order:state.orders.find(o=>o.id===originalOrderId)!.code,name:'双面羊绒面料',factory:'苏州面料厂',qty:100,due:'2026-10-14',pct:100,img:'fabric',col:'done'});
 state.fulfillment.shipments.push({id:'dom-shp-1',code:'SHP-CN-001',tradeScope:'domestic',customerId:state.customers[0].id,customer:'华东品牌服饰',domain:'fabric',consignee:'华东品牌青浦仓',mode:'sea',portOfLoading:'',portOfDischarge:'',incoterm:'',plannedDate:'2026-10-15',booking:'SF-ORIG',lines:[{orderId:originalOrderId,lineId:origLineId,productionId:'dom-prod-1',quantity:100,factoryConfirmedAt:'2026-10-15'}],note:'内销直发',fileIds:[],state:'departed',departedAt:'2026-10-15T12:00:00Z',requestedBy:'内销业务员',requesterId:'business',createdAt:c.now});
 const invoiceId=run({type:'finance.domesticInvoice.issue',payload:{orderId:originalOrderId,shipmentId:'dom-shp-1',amount:11300,vatRate:13,due:'2026-11-30',issuedAt:'2026-10-15'}}).invoiceId as string;
 run({type:'finance.receivable.confirm',payload:{invoiceId,note:'核对内销增值税票'}});

 // 3) 建立客诉与换货补发处置，确认国内发票来源识别为 domestic:${invoiceId}
 const warehouseId=run({type:'fulfillment.claimInventory.warehouse.save',payload:{code:'WH-CN',name:'上海内销仓',address:'上海松江',active:true}}).id!;
 const claimId=run({type:'platform.claim.create',payload:{orderId:originalOrderId,invoiceId,problem:'10米色差需换货补发',fileIds:['dom-proof']}}).id!;
 const options=getPlatformClaimSourceOptions(state,claimId);
 expect(options).toHaveLength(1);
 expect(options[0]).toMatchObject({documentId:`domestic:${invoiceId}`,shipmentId:'dom-shp-1',productionId:'dom-prod-1',currency:'CNY',unitPrice:113});

 const dispositionId=run({type:'platform.claim.disposition',payload:{claimId,kind:'Replace',amount:0,quantity:10,unit:'米',returnDisposition:'Scrap',basis:'客户确认退回报废并免费补发10米',fileIds:['dom-proof']}}).id!;
 run({type:'platform.claim.submit',payload:{id:dispositionId}});
 run({type:'platform.claim.decide',payload:{id:dispositionId,decision:'approved',note:'同意内销换货补发'}},{...c,actorId:'leader',actorName:'审批主管'});
 const execRes=run({type:'platform.claim.execute',payload:{id:dispositionId,warehouseId}});
 const goodsId=execRes.goodsId as string;
 expect(state.platform.claims[0].dispositions[0].goodsSource?.documentId).toBe(`domestic:${invoiceId}`);

 // 退货入库并报废
 const rec=run({type:'fulfillment.claimInventory.receive',payload:{goodsId,quantity:10,unit:'米',warehouseId,location:'隔离区',batchNumber:'CN-RET-1',ownership:'Owned',ownershipDate:'2026-10-15',ownershipEvidence:'退回签收单',receivedAt:'2026-10-15',basis:'点数入库',fileIds:['dom-proof']}});
 run({type:'fulfillment.claimInventory.scrap',payload:{goodsId,receivedEventId:rec.receivedEventId as string,basis:'批准报废',fileIds:['dom-proof']}});

 // 4) 创建纯内销补发订单：允许 incoterm: ''，自动继承 tradeScope: 'domestic'
 const repOrderId=run({type:'platform.claim.replacement.createOrder',payload:{id:dispositionId,due:'2026-11-10',incoterm:'',deliveryPlace:'上海青浦仓',confirmationFileIds:['dom-proof']}}).orderId!;
 const repOrder=state.orders.find(o=>o.id===repOrderId)!;
 expect(repOrder).toMatchObject({tradeScope:'domestic',currency:'CNY',amount:0,qty:10,governance:{contract:{incoterm:'',deliveryPlace:'上海青浦仓',paymentMethod:'OTHER'}}});

 // 校验 tradeScope 双向防篡改：内销补发单不可改为出口，出口补发单不可改为内销且仍强制贸易术语
 const tamperedDomestic=structuredClone(state);
 delete tamperedDomestic.orders.find(o=>o.id===repOrderId)!.tradeScope;
 expect(()=>assertReplacementOrder(tamperedDomestic,tamperedDomestic.orders.find(o=>o.id===repOrderId)!)).toThrow(/补发订单与批准来源不一致/);
 const expFixture=fixture();
 expect(()=>expFixture.run({...expFixture.createCommand,payload:{...expFixture.createCommand.payload,incoterm:''}})).toThrow(/请填写贸易术语/);
 const expRepId=expFixture.create();
 const tamperedExport=structuredClone(expFixture.state);
 tamperedExport.orders.find(o=>o.id===expRepId)!.tradeScope='domestic';
 expect(()=>assertReplacementOrder(tamperedExport,tamperedExport.orders.find(o=>o.id===expRepId)!)).toThrow(/补发订单与批准来源不一致/);

 // 5) 内销补发订单无需贸易术语即可提交并审批生效
 approve(repOrderId);
 const repLineId=state.orderLines.find(l=>l.orderId===repOrderId)!.id;

 // 6) 准备内销补发库存与发货条款，走纯内销轻路径发运（免报关、免 CI/PL）
 state.fulfillment.shippingTerms.push({orderId:repOrderId,consignee:'华东品牌青浦仓',partialAllowed:true,mode:'sea',confirmedAt:'2026-10-15',evidence:'内销补发直发'});
 state.orders.find(o=>o.id===repOrderId)!.handoffAt='2026-10-15T08:00:00Z';
 state.fulfillment.purchases.push({id:'po-dom-rep',code:'CG-F-2610-REP',orderId:repOrderId,lineId:repLineId,kind:'material',materialKind:'fabric',supplierId:'sup-cn',supplier:'苏州面料厂',description:'双面羊绒面料',quantity:10,unit:'米',price:80,currency:'CNY',due:'2026-10-15',terms:'月结',destination:'warehouse',note:'',fileIds:[],state:'approved',requesterId:'business',createdBy:'内销业务员',createdAt:c.now,reviewerIds:[],configVersions:{},received:10} as any);
 state.fulfillment.receipts.push({id:'rec-dom-rep',purchaseId:'po-dom-rep',orderId:repOrderId,lineId:repLineId,quantity:10,unit:'米',destination:'warehouse',receivedAt:'2026-10-15',actor:'内销业务员',at:c.now,note:''} as any);
 state.fulfillment.stock.push({id:'stk-dom-rep',orderId:repOrderId,lineId:repLineId,purchaseId:'po-dom-rep',receiptId:'rec-dom-rep',domain:'fabric',name:'双面羊绒面料',batchNumber:'LOT-REP-1',unit:'米',quantity:10,onHand:10,available:10,reserved:0,locked:0,location:'A01',warehouseId} as any);

 const repShipmentId=run({type:'fulfillment.shipments.save',payload:{consignee:'华东品牌青浦仓',mode:'sea',portOfLoading:'',portOfDischarge:'',incoterm:'',plannedDate:'2026-10-16',booking:'SF-REP-01',note:'内销免费补发直发',fileIds:[],lines:[{orderId:repOrderId,lineId:repLineId,quantity:10,factoryConfirmedAt:'2026-10-15'}]}}).id!;
 expect(state.fulfillment.shipments.find(s=>s.id===repShipmentId)?.tradeScope).toBe('domestic');
 expect(()=>run({type:'fulfillment.customs.save',payload:{shipmentId:repShipmentId,status:'draft',declarationNo:'',broker:'',hsCode:'',origin:'',tradeMode:'',declaredAt:'',clearedAt:'',evidence:'',fileIds:[],note:''}})).toThrow(/纯内销发运无需报关/);

 // 装箱 -> 准备完毕（免 CI/PL）-> 实际发货（免清关/免 CI/PL）-> 自动同步 syncClaimReplacementShipments
 state.fulfillment.packing.push({id:'pkg-dom-rep',shipmentId:repShipmentId,lineId:repLineId,carton:'C01',quantity:10,netWeight:5,grossWeight:5.5,volume:0.1,assortment:[]});
 run({type:'fulfillment.shipments.ready',payload:{id:repShipmentId}});
 expect(()=>run({type:'platform.claim.close',payload:{id:claimId}})).toThrow(/补发货物尚未发齐/);
 run({type:'fulfillment.shipments.depart',payload:{id:repShipmentId,at:'2026-10-15T10:00:00Z',evidence:'顺丰内销补发揽收',fileIds:[]}},{...c,actorId:'logistics',actorName:'后勤经手人'});

 const syncedClaim=state.platform.claims.find(row=>row.id===claimId)!;
 expect(syncedClaim.dispositions[0].replacementShipments).toEqual([{shipmentId:repShipmentId,code:state.fulfillment.shipments.find(s=>s.id===repShipmentId)!.code,quantity:10,departedAt:'2026-10-15T10:00:00.000Z'}]);
 expect(state.notifications.some(n=>n.title==='补发已出运'&&n.target.id===claimId)).toBe(true);
 expect(claimLedger(state,syncedClaim).customerGoodsOpen).toBe(false);

 // 7) 结案成功
 run({type:'platform.claim.close',payload:{id:claimId}});
 expect(state.platform.claims.find(row=>row.id===claimId)!.state).toBe('Closed');
});

it('Wave 80-Fix-B: exact 4-decimal validation, fileIds guard, and BigInt 0.3+0.3+0.3===0.9 replacement tracking',()=>{
 const f=fixture();
 const id=f.create(),scope=f.declaration(id);
 // Reject oversized/high-precision unitPrice and invalid fileIds array/cap
 for(const badPrice of [1e12+0.00001,1e16,1.14001]){
  expect(()=>f.run({type:'fulfillment.customs.reviewReplacement',payload:{...reviewPayload(scope.id,id),unitPrice:badPrice}})).toThrow(/四位小数|正数/);
 }
 expect(()=>f.run({type:'fulfillment.customs.reviewReplacement',payload:{...reviewPayload(scope.id,id),fileIds:'proof' as any}})).toThrow(/出口核对附件/);
 expect(()=>f.run({type:'fulfillment.customs.reviewReplacement',payload:{...reviewPayload(scope.id,id),fileIds:Array.from({length:51},()=>'proof')}})).toThrow(/出口核对附件/);

 // Configure replacement quantity = 0.9 with three departed shipments of 0.3 each
 const claim=f.state.platform.claims[0],disp=claim.dispositions[0],line=f.state.orderLines.find(l=>l.orderId===id)!;
 disp.quantity=0.9;line.qty=0.9;
 const frozen=JSON.parse(disp.snapshot!);frozen.quantity=0.9;disp.snapshot=JSON.stringify(frozen);
 disp.replacementShipments=[];
 f.state.fulfillment.shipments=f.state.fulfillment.shipments.filter(s=>s.id!==scope.shipmentId);
 for(const idx of [1,2,3]){
  f.state.fulfillment.shipments.push({id:`rep-s-${idx}`,code:`SHP-${idx}`,customerId:f.state.customers[0].id,customer:'客户',domain:'garment',consignee:'柏林',mode:'sea',portOfLoading:'',portOfDischarge:'',incoterm:'CPT',plannedDate:'2026-10-15',booking:'',lines:[{orderId:id,lineId:line.id,quantity:0.3,productionId:'p'}],note:'',fileIds:[],state:'departed',departedAt:`2026-10-15T1${idx}:00:00Z`,requestedBy:'业务员',requesterId:'business',createdAt:f.c.now});
 }
 syncClaimReplacementShipments(f.state,{...f.c,actorId:'logistics',actorName:'后勤经手人'});
 expect(f.state.notifications.some(n=>n.title==='补发已出运'&&n.target.id===claim.id)).toBe(true);
 expect(()=>assertClaimReplacementShipped(f.state,disp)).not.toThrow();
 f.state.platform.claimGoods.forEach(g=>{g.state='Scrapped';});
 expect(claimLedger(f.state,claim).customerGoodsOpen).toBe(false);
});

it('Wave 89: 4-decimal replacement unitPrice flows end-to-end through customs draft, CI snapshot, and CI issue without relaxing ordinary 2-decimal guards',()=>{
 // Ordinary sales helpers keep strict 2-decimal guard; declared helper requires positive <=4 decimals
 expect(()=>mistMoneyMinor(1.2345)).toThrow('两位小数');
 expect(()=>lineAmountMinor(100,1.2345)).toThrow('两位小数');
 expect(()=>declaredLineAmountMinor(100,0)).toThrow('正数');
 expect(()=>declaredLineAmountMinor(100,-1.2345)).toThrow('正数');
 expect(()=>declaredLineAmountMinor(100,1.23456)).toThrow('四位小数');
 expect(()=>declaredLineAmountMinor(1000,999999999999)).toThrow('超出支持范围');
 expect(declaredLineAmountMinor(100,1.2345)).toBe(12345);
 expect(declaredLineAmountMinor(3,0.005)).toBe(2); // 0.015 half-up -> 0.02
 expect(declaredPriceText(1.2000)).toBe('1.20');
 expect(declaredPriceText(1.2345)).toBe('1.2345');
 expect(declaredPriceText(0.005)).toBe('0.005');

 for(const {qty,unitPrice,expectedPriceText,expectedCdPriceText,expectedAmount,expectedTotalText} of [
  {qty:100,unitPrice:1.2345,expectedPriceText:'1.2345',expectedCdPriceText:'1.2345',expectedAmount:123.45,expectedTotalText:'USD 123.45'},
  {qty:3,unitPrice:0.005,expectedPriceText:'0.005',expectedCdPriceText:'0.0067',expectedAmount:0.02,expectedTotalText:'USD 0.02'},
 ]){
  const f=fixture(),id=f.create();
  f.approve(id);
  const scope=f.declaration(id);
  // Align claim/order/shipment quantity to test qty while keeping replacement source invariant intact
  const disp=f.state.platform.claims[0].dispositions[0];
  disp.quantity=qty;
  const frozen=JSON.parse(disp.snapshot!);frozen.quantity=qty;disp.snapshot=JSON.stringify(frozen);
  const line=f.state.orderLines.find(l=>l.orderId===id)!;line.qty=qty;
  const ship=f.state.fulfillment.shipments.find(s=>s.id===scope.shipmentId)!;ship.lines[0].quantity=qty;
  const order=f.state.orders.find(o=>o.id===id)!;
  order.governance!.approvedSnapshot!.lines[0].qty=qty;
  f.state.settings.companyProfile={legalName:'测试贸易公司',englishName:'Example Trading Co.',address:'上海',englishAddress:'Shanghai',phone:'',email:'',taxId:'',customsCode:'',bankName:'',bankAccount:'',swift:'',defaultCurrency:'USD'};

  f.run({type:'fulfillment.customs.classify.save',payload:{family:'garment',hsCode:'6203310000',declaredName:'羊毛外套',brandType:'0',preference:'0',elements:['机织','外套','男式','羊毛混纺','无'],styles:['CT1'],legalUnit:'件',secondUnit:''}});
  f.run({type:'fulfillment.customs.reviewReplacement',payload:{...reviewPayload(scope.id,id),unitPrice}});

  // 1) Customs declaration draft & persisted items
  const draft=draftCustomsDeclaration(f.state,ship);
  expect(draft.blockers).toEqual([]);
  expect(draft.items[0]).toMatchObject({quantity:qty,amount:expectedAmount,currency:'USD'});
  f.run({type:'fulfillment.customs.items',payload:{id:scope.id}});
  expect(f.state.fulfillment.customs.find(c=>c.id===scope.id)!.items![0].amount).toBe(expectedAmount);

  // 2) CI snapshot preserves 3-4 decimal unit price while totals are exact rounded cents
  const snapshot=prepareGeneratedSnapshot(f.state,{type:'fulfillment.documents.generate',payload:{shipmentId:scope.shipmentId,orderId:id,type:'CI'}},f.c);
  expect(snapshot.table!.rows[0].price).toBe(expectedPriceText);
  expect(snapshot.table!.rows[0].amount).toBe(expectedAmount.toFixed(2));
  expect(snapshot.table!.totals!.amount).toBe(expectedTotalText);

  // 2b) CD snapshot preserves up to 4 decimals in unit price column (not rounded to 2 decimals)
  const cdSnapshot=prepareGeneratedSnapshot(f.state,{type:'fulfillment.documents.generate',payload:{shipmentId:scope.shipmentId,type:'CD'}},f.c);
  expect(cdSnapshot.table!.rows[0].price).toBe(expectedCdPriceText);
  expect(cdSnapshot.table!.rows[0].amount).toBe(`${expectedAmount.toFixed(2)} USD`);
  expect(cdSnapshot.table!.totals!.amount).toBe(`${expectedAmount.toFixed(2)} USD`);

  // 3) CI issue persists replacementDeclaredAmount using declaredLineAmountMinor / 100
  const beforeInvoices=structuredClone(f.state.invoices);
  const docId=f.run({type:'fulfillment.documents.save',payload:{shipmentId:scope.shipmentId,orderId:id,type:'CI',number:`CI-REP-${qty}`,title:'商业发票',dueDate:'',content:'Replacement, no charge',fileIds:['proof']}}).id!;
  f.run({type:'fulfillment.documents.issue',payload:{id:docId}});
  expect(f.state.invoices).toEqual(beforeInvoices);
  expect(f.state.fulfillment.documents.find(d=>d.id===docId)).toMatchObject({status:'issued',replacementDeclaredAmount:expectedAmount});
 }
});

it('Wave 89: splitAmountMinor allocates 4-decimal replacement value across multiple colour-split cartons without drift',()=>{
 const f=fixture(),id=f.create();
 f.approve(id);
 const scope=f.declaration(id);
 const disp=f.state.platform.claims[0].dispositions[0];
 disp.quantity=3;disp.unit='米';
 disp.goodsSource!.unit='米';disp.goodsSource!.style='FAB-REP-3';
 const frozen=JSON.parse(disp.snapshot!);frozen.quantity=3;frozen.unit='米';frozen.goodsSource.unit='米';frozen.goodsSource.style='FAB-REP-3';disp.snapshot=JSON.stringify(frozen);
 const origOrder=f.state.orders.find(o=>o.id===f.original)!;origOrder.type='fabric';
 const order=f.state.orders.find(o=>o.id===id)!;order.type='fabric';
 const line=f.state.orderLines.find(l=>l.orderId===id)!;
 Object.assign(line,{style:'FAB-REP-3',unit:'米',qty:3,breakdown:{kind:'fabric',composition:'棉',width:150,weight:140,rows:[{color:'本白',quantity:1},{color:'藏蓝',quantity:1},{color:'浅灰',quantity:1}]}});
 order.governance!.approvedSnapshot!.lines[0].qty=3;
 const ship=f.state.fulfillment.shipments.find(s=>s.id===scope.shipmentId)!;
 Object.assign(ship,{domain:'fabric',packingColorVersion:1});
 ship.lines[0].quantity=3;
 f.state.fulfillment.packing=[
  {id:'p1',shipmentId:ship.id,lineId:line.id,productionId:ship.lines[0].productionId,carton:'R1',quantity:1,netWeight:1,grossWeight:1.2,volume:0.01,note:'',fabricColor:'本白'},
  {id:'p2',shipmentId:ship.id,lineId:line.id,productionId:ship.lines[0].productionId,carton:'R2',quantity:1,netWeight:1,grossWeight:1.2,volume:0.01,note:'',fabricColor:'藏蓝'},
  {id:'p3',shipmentId:ship.id,lineId:line.id,productionId:ship.lines[0].productionId,carton:'R3',quantity:1,netWeight:1,grossWeight:1.2,volume:0.01,note:'',fabricColor:'浅灰'},
 ] as any;
 const common={family:'fabric',brandType:'0',preference:'0',styles:['FAB-REP-3'],legalUnit:'米',secondUnit:'千克'};
 f.run({type:'fulfillment.customs.classify.save',payload:{...common,hsCode:'5513110000',declaredName:'漂白棉布',elements:['机织','漂白','棉100%','150cm','无'],colors:['本白']}});
 f.run({type:'fulfillment.customs.classify.save',payload:{...common,hsCode:'5513210000',declaredName:'染色棉布',elements:['机织','染色','棉100%','150cm','无'],colors:['藏蓝']}});
 f.run({type:'fulfillment.customs.classify.save',payload:{...common,hsCode:'5513310000',declaredName:'色织棉布',elements:['机织','色织','棉100%','150cm','无'],colors:['浅灰']}});
 f.run({type:'fulfillment.customs.reviewReplacement',payload:{...reviewPayload(scope.id,id),unitPrice:0.005}});
 const draft=draftCustomsDeclaration(f.state,ship);
 expect(draft.blockers).toEqual([]);
 expect(draft.items).toHaveLength(3);
 // 3 × 0.005 = 0.015 half-up -> 0.02; remainder allocation splits into [0.01, 0.01, 0.00]
 expect(draft.items.map(i=>i.amount)).toEqual([0.01,0.01,0]);
 expect(Math.round(draft.items.reduce((s,i)=>s+i.amount*100,0))).toBe(2);
});

it('W92 S4: qty4 throws controlled DATA_INVALID instead of RangeError in assertClaimReplacementShipped and syncClaimReplacementShipments',()=>{
 const f=fixture(),id=f.create();
 f.approve(id);
 const scope=f.declaration(id);
 const ship=f.state.fulfillment.shipments.find(s=>s.id===scope.shipmentId)!;
 ship.state='departed';
 ship.departedAt=f.c.now;
 ship.lines[0].quantity=1.23456;
 const disp=f.state.platform.claims[0].dispositions[0];
 expect(()=>assertClaimReplacementShipped(f.state,disp)).toThrow(expect.objectContaining({code:'DATA_INVALID'}));
 expect(()=>syncClaimReplacementShipments(f.state,f.c)).toThrow(expect.objectContaining({code:'DATA_INVALID'}));
 ship.lines[0].quantity=Number.NaN;
 expect(()=>assertClaimReplacementShipped(f.state,disp)).toThrow(expect.objectContaining({code:'DATA_INVALID'}));
 expect(()=>syncClaimReplacementShipments(f.state,f.c)).toThrow(expect.objectContaining({code:'DATA_INVALID'}));
});

it('W114: createClaimReplacementOrder rejects non-array, oversized, non-string or blank confirmationFileIds with VALIDATION',()=>{
 const f=fixture(),before=structuredClone(f.state);
 for(const bad of ['proof',123,null,{},Array(51).fill('proof'),[123],[''],['   ']]){
  expect(()=>f.run({...f.createCommand,payload:{...f.createCommand.payload,confirmationFileIds:bad as any}})).toThrow(expect.objectContaining({code:'VALIDATION'}));
 }
 expect(f.state).toEqual(before);
 const orderId=f.run({...f.createCommand,payload:{...f.createCommand.payload,confirmationFileIds:[' proof ','proof']}}).orderId!;
 expect(f.state.orders.find(o=>o.id===orderId)?.governance?.contract.confirmationFileIds).toEqual(['proof']);
});
