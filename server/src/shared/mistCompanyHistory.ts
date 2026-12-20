import {applyMistCommand,getMistReviewTasks,type MistCommand,type MistContext,type MistState} from './mistWorkspace';
import {demoFileRecord,type DemoFileTemplate} from './mistDemoFiles';
import {seedInternalFabricPlan} from './mistDemoInternalFabric';
import {shippingSampleSourceSnapshot} from './mistShipmentSampleCustody';

/** Completed seasonal business, with chronology and evidence generated from each exact source. */
export function seedCompanyHistory(initial:MistState,contexts:{sales:MistContext;fabric:MistContext;finance:MistContext;qc:MistContext;logistics:MistContext;reviewer:MistContext;manager:MistContext},input:{month:number;family:'fabric'|'garment';customerId:string;productId:string}):MistState{
 let state=initial;
 const year=contexts.sales.now.slice(0,4),month=String(input.month).padStart(2,'0');
 const date=(day:number)=>`${year}-${month}-${String(day).padStart(2,'0')}`;
 const run=(command:MistCommand,role:keyof typeof contexts,day:number)=>{const ctx={...contexts[role],now:date(day)+'T08:00:00.000Z'};const result=applyMistCommand(state,command,ctx);state=result.state;return result.result;};
 const product=state.market.products.find(p=>p.id===input.productId)!,customer=state.customers.find(c=>c.id===input.customerId)!,supplier=state.market.suppliers.find(s=>s.id===product.supplierId)!;
 if(!product||!customer||!supplier)throw new Error('Historical business master data missing');
 const family=input.family,qty=family==='fabric'?2400+input.month*100:300+input.month*20,price=Number((Number(product.cost)*1.4).toFixed(2)),amount=Number((qty*price).toFixed(2)),unit=product.unit;
 const proof=(template:DemoFileTemplate,ref:string,name:string,day:number)=>{const file=demoFileRecord(contexts.sales.id(),template,ref,name,date(day)+'T08:00:00.000Z');state.files.push(file);return file.id;};
 const quotationId=run({type:'market.quotation.save',payload:{input:{customerId:customer.id,currency:'USD',season:'AW26',validUntil:date(10),deliveryTerms:'FOB 上海',paymentTerms:'T/T 30% 定金，70% 见提单副本',lines:[{productId:product.id,sourceDevId:'',sourceVersionId:'',name:product.name,style:product.sku,specification:Object.values(product.specs||{}).join(' · '),qty:String(qty),unit,price:String(price),cost:product.cost}],fileIds:[],note:'季度补单，沿用已确认规格'}}},'sales',1).id!;
 run({type:'market.quotation.status',payload:{id:quotationId,status:'Sent',evidence:'采购负责人收到季度补单报价'}},'sales',2);
 run({type:'market.quotation.status',payload:{id:quotationId,status:'Accepted',evidence:'客户确认本批数量、价格及交期'}},'sales',3);
 const orderId=run({type:'market.quotation.convert',payload:{id:quotationId,type:family,due:date(25),ownerId:contexts.sales.actorId!}},'sales',3).orderId!;
 const order=state.orders.find(o=>o.id===orderId)!,line=state.orderLines.find(l=>l.orderId===orderId)!;
 const po=proof('customer-po',orderId,order.code+' 客户采购确认.pdf',3);
 run({type:'order.governance.saveDraft',payload:{orderId,...(family==='garment'?{lines:[{...line,fulfillmentMode:'full_package' as const,cmtIncludedItems:[]}]}:{}),input:{kind:'external',poNumber:`CP-${year}${month}-${family==='fabric'?'F':'G'}`,confirmationFileIds:[po],internalPurpose:'',receiver:'',quantityBasis:'total',quantityBasisNote:'客户无逐码允差约定，按条目总量足量核验',paymentMethod:'TT',depositPercent:30,preShipmentPercent:30,paymentNote:'30% 定金，70% 见提单副本',incoterm:'FOB',deliveryPlace:'上海'}}},'sales',3);
 run({type:'order.governance.submit',payload:{orderId}},'sales',3);
 run({type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'季度补单商务条款核对通过'}},'reviewer',4);
 if(family==='garment')state=seedInternalFabricPlan(state,{fabric:{...contexts.fabric,now:date(4)+'T08:00:00.000Z'},garment:{...contexts.sales,now:date(4)+'T08:00:00.000Z'},reviewer:{...contexts.reviewer,now:date(4)+'T08:00:00.000Z'}},orderId,[{lineId:line.id,name:product.specs?.mainFabric||product.composition||'成衣面料',style:product.sku+'-FAB',metres:qty*3}]).state;
 const purchaseId=run({type:'fulfillment.procurement.save',payload:{orderId,lineId:line.id,kind:family==='garment'?'processing':'finished',supplierId:supplier.id,supplier:supplier.name,description:product.name+(family==='garment'?' · 成衣加工':' · 成品面料'),quantity:qty,unit,price:Number((Number(product.cost)*7).toFixed(2)),currency:'CNY',due:date(18),terms:'验收后月结，价税合计',destination:supplier.name,note:'本批沿用确认样',fileIds:[]}},'sales',4).id!;
 run({type:'fulfillment.procurement.submit',payload:{id:purchaseId}},'sales',4);
 run({type:'fulfillment.procurement.decide',payload:{id:purchaseId,decision:'approved',note:'核对工厂产能与交付窗口'}},'reviewer',5);
 const contractFile=proof('supplier-contract',purchaseId,`${order.code} 供货合同.pdf`,5);
 run({type:'fulfillment.procurement.send',payload:{id:purchaseId,at:date(5)+'T08:00:00Z',evidence:'批准版供货合同交付工厂',fileIds:[contractFile]}},'sales',5);
 run({type:'fulfillment.procurement.confirm',payload:{id:purchaseId,at:date(6)+'T08:00:00Z',evidence:'工厂回签确认',confirmedDue:date(18),fileIds:[contractFile]}},'sales',6);
 const production=state.productions.find(p=>p.sourcePurchaseId===purchaseId)!;
 if(!production)throw new Error('Historical procurement did not produce a fulfillment branch');
 const source={kind:'orderLine' as const,orderId,lineId:line.id,productionId:production.id};
 const bank=state.bankAccounts!.find(a=>a.currency==='USD')!;
 const receipt=(fraction:number,day:number)=>{const ref=`${order.code}-${fraction===0.3?'DP':'BAL'}`;run({type:'finance.importReceipts',payload:{accountId:bank.id,receipts:[{date:date(day),payer:customer.name,amount:Number((amount*fraction).toFixed(2)),currency:'USD',ref}]}},'finance',day);return state.receipts.find(r=>r.ref===ref)!;};
 const deposit=receipt(0.3,6);run({type:'funding.assign',payload:{receiptId:deposit.id,customerId:customer.id,orderId,amount:deposit.amount,note:'银行附言与客户PO对应'}},'finance',6);
 const sizes=family==='garment'?[{size:'M',quantity:qty/2},{size:'L',quantity:qty/2}]:[];
 run({type:'fulfillment.production.plan',payload:{productionId:production.id,sizes}},'sales',6);
 const sample=(role:'pp'|'pioneer'|'shipping',day:number,shipmentId?:string)=>{
  const sampleId=run({type:'fulfillment.samples.create',payload:{name:product.name+' '+(role==='shipping'?'船样':family==='fabric'?'先锋样':'产前样'),category:family==='fabric'?'面料':'成衣',form:family==='fabric'?'米样':'实物',quantity:1,unit,size:family==='garment'?'M':'',color:product.color,location:'样品室 B-2',source,role,...(shipmentId?{shipmentId}:{}),note:'按本批确认样检验',fileIds:[]}},'sales',day).id!;
  const taskId=run({type:'fulfillment.qc.request',payload:{source,sampleId,kind:'sample',domain:family,factory:supplier.name,location:supplier.address,contact:supplier.contacts[0]?.name||'业务负责人',due:date(day)}},'sales',day).id!;
  run({type:'fulfillment.qc.claim',payload:{id:taskId,domain:family}},'qc',day);
  run({type:'fulfillment.qc.report',payload:{id:taskId,domain:family,result:'pass',report:`QC-${year}${month}-${role}-${family}`,opinion:'规格、外观与封样一致，达到客户要求。',measurements:[],fileIds:[],reviewedAt:date(day)+'T08:00:00Z'}},'qc',day);
  run({type:'fulfillment.qc.confirm',payload:{id:taskId,result:'approved',note:'客户采购确认本批样品'}},'sales',day);
  run({type:'fulfillment.qc.continue',payload:{id:taskId,note:'业务复核通过，继续主线'}},'sales',day);
  return sampleId;
 };
 sample(family==='fabric'?'pioneer':'pp',7);
 run({type:'fulfillment.production.release',payload:{productionId:production.id,note:'定金、封样与工厂回签齐全'}},'sales',8);
 run({type:'fulfillment.procurement.receive',payload:{id:purchaseId,quantity:qty,rejected:0,destination:'supplier',location:supplier.name+' 成品仓',date:date(18),evidence:'工厂成品逐批点数验收',fileIds:[contractFile]}},'sales',18);
 run({type:'fulfillment.production.complete',payload:{productionId:production.id,quantity:qty,sizeQuantities:sizes,date:date(18),evidence:'回交数量与合同一致',fileIds:[contractFile]}},'sales',18);
 const qcId=run({type:'fulfillment.qc.request',payload:{source,kind:'production',domain:family,factory:supplier.name,location:supplier.address,contact:supplier.contacts[0]?.name||'业务负责人',due:date(19)}},'sales',19).id!;
 run({type:'fulfillment.qc.claim',payload:{id:qcId,domain:family}},'qc',19);
 run({type:'fulfillment.qc.report',payload:{id:qcId,domain:family,result:'pass',report:`QC-${year}${month}-${family}-FINAL`,opinion:'批次抽检通过，外观和数量符合确认要求。',measurements:[],sizeChecks:family==='garment'?[{size:'M',inspected:20,result:'pass',evidence:'抽检20件'},{size:'L',inspected:20,result:'pass',evidence:'抽检20件'}]:[],fileIds:[],reviewedAt:date(19)+'T08:00:00Z'}},'qc',19);
 for(const check of state.orders.find(o=>o.id===orderId)!.checklist.filter(c=>['拟发范围确认','收货与贸易条款确认','收款条件核对'].includes(c.label)))run({type:'order.checklist',payload:{orderId,itemId:check.id,done:true}},'sales',20);
 run({type:'fulfillment.shipments.sourceTerms',payload:{orderId,consignee:customer.name,partialAllowed:false,mode:'sea',confirmedAt:date(3),evidence:'本批合同整票出运'}},'sales',20);
 run({type:'order.handoff',payload:{orderId,note:'交后勤办理订舱及出口单证'}},'sales',20);
 const shipmentId=run({type:'fulfillment.shipments.save',payload:{consignee:customer.name,mode:'sea',portOfLoading:'上海洋山',portOfDischarge:'汉堡',incoterm:'FOB',plannedDate:date(23),booking:`CPBK${year}${month}${family==='fabric'?'F':'G'}`,lines:[{orderId,lineId:line.id,productionId:production.id,quantity:qty,factoryConfirmedAt:date(18)}],note:'季度补单交付',fileIds:[]}},'sales',20).id!;
 const shippingSampleId=sample('shipping',21,shipmentId),shippingSample=state.fulfillment.samples.find(s=>s.id===shippingSampleId)!;
 // This fixture's separately held confirmation specimen is additional to the commercial quantity.
 run({type:'fulfillment.samples.shippingBasis',payload:{id:shippingSampleId,kind:'independent',sourceSnapshot:shippingSampleSourceSnapshot(state,shippingSample),independentSource:'工厂另行提供并留存在样品室 B-2 的独立确认样，不计入本票商业货物数量。',evidence:'本批确认样单独登记、送检并保管，商业货物按合同数量另行出运。',fileIds:[]}},'sales',21);
 run({type:'fulfillment.shipments.pack',payload:{id:shipmentId,lines:[{lineId:line.id,productionId:production.id,carton:'1-40',quantity:qty,netWeight:Number((qty*0.5).toFixed(4)),grossWeight:Number((qty*0.55).toFixed(4)),volume:4.8,note:'按合同唛头装箱'}]}},'logistics',21);
 let invoiceId='';
 for(const type of ['CI','PL'] as const){const fileId=proof(type==='CI'?'commercial-invoice':'packing-list',shipmentId,`${type}-${year}${month}-${family}.pdf`,22);const docId=run({type:'fulfillment.documents.save',payload:{shipmentId,orderId:type==='CI'?orderId:'',type,number:`${type}-${year}${month}-${family}`,title:product.name+' '+type,dueDate:type==='CI'?date(28):'',content:`${qty} ${unit} · FOB Shanghai`,fileIds:[fileId]}},'logistics',22).id!;const issued=run({type:'fulfillment.documents.issue',payload:{id:docId}},'logistics',22);if(type==='CI')invoiceId=String(issued.invoiceId);}
 run({type:'finance.receivable.confirm',payload:{invoiceId}},'finance',22);
 run({type:'fulfillment.shipments.ready',payload:{id:shipmentId}},'logistics',22);
 run({type:'fulfillment.shipments.sent',payload:{id:shipmentId,at:date(22)+'T08:00:00Z'}},'sales',22);
 const releaseFile=proof('customs-release',shipmentId,`${order.code} 海关放行通知.pdf`,23);
 run({type:'fulfillment.customs.save',payload:{shipmentId,status:'cleared',declarationNo:`2200${year}${month}${family==='fabric'?'01':'02'}780126`,broker:'澄港报关服务',hsCode:family==='fabric'?'5112190000':'6203310000',origin:'中国',tradeMode:'一般贸易',declaredAt:date(22),clearedAt:date(23),evidence:'出口申报放行通知归档',fileIds:[releaseFile],note:''}},'logistics',23);
 run({type:'fulfillment.shipments.depart',payload:{id:shipmentId,at:date(24)+'T08:00:00Z',evidence:'提单装船日确认',fileIds:[releaseFile]}},'logistics',24);
 run({type:'finance.reconcile',payload:{receiptId:deposit.id,invoiceId,amount:deposit.amount}},'finance',25);
 const balance=receipt(0.7,27);run({type:'finance.reconcile',payload:{receiptId:balance.id,invoiceId,amount:balance.amount}},'finance',27);
 const cny=state.bankAccounts!.find(a=>a.currency==='CNY')!;
 run({type:'finance.fx.settle',payload:{date:date(27),fromAccountId:bank.id,toAccountId:cny.id,amount,localAmount:Number((amount*(7.12-input.month*0.005)).toFixed(2)),ref:`FX-${order.code}`,note:'本批收汇按银行结汇水单登记',receipts:[{receiptId:deposit.id,amount:deposit.amount},{receiptId:balance.id,amount:balance.amount}]}},'finance',27);
 const purchase=state.fulfillment.purchases.find(p=>p.id===purchaseId)!,payAmount=Number((purchase.quantity*purchase.price).toFixed(2));
 const settlementId=run({type:'payable.settlement.submit',payload:{purchaseId,receiptIds:state.fulfillment.receipts.filter(r=>r.purchaseId===purchaseId).map(r=>r.id),final:true,note:'本批全部验收，按合同结算',fileIds:[contractFile]}},'sales',25).id!;
 run({type:'payable.settlement.confirm',payload:{id:settlementId,prepaymentApplied:0,note:'数量、单价与验收凭据一致'}},'finance',26);
 const vatFile=proof('vat-invoice',purchaseId,`${order.code} 供应商专票.pdf`,26);
 const billId=run({type:'payable.bill.register',payload:{invoiceType:'vat-special',supplierId:supplier.id,invoiceNo:`310026${month}${family==='fabric'?'01':'02'}8264`,invoiceDate:date(26),currency:'CNY',amount:payAmount,taxAmount:Number((payAmount*13/113).toFixed(2)),taxRate:'13%',lines:[{purchaseId,amount:payAmount,settlementId}],due:date(28),dueBasis:'本批交付验收后付清',fileIds:[vatFile]}},'finance',26).id!;
 const requestId=run({type:'payable.request.submit',payload:{purpose:'bill',supplierId:supplier.id,currency:'CNY',lines:[{billId,amount:payAmount}],reason:'本批结算与供应商发票均已确认',fileIds:[vatFile]}},'sales',27).id!;
 // 金额档由事业部经理审批，首笔付款加签由总经理审批：每一级由该级审批人各签一次。
 // 审批人名单按申请人重建（同服务端），因此决定时沿用申请人一侧的审批上下文。
 for(let level=0;level<3&&state.payables?.requests?.find(r=>r.id===requestId)?.state==='pending';level++){
  const task=getMistReviewTasks(state).find(t=>t.id==='payment:'+requestId),signer=([contexts.manager,contexts.reviewer] as const).find(c=>task?.reviewerIds.includes(c.actorId!));
  if(!signer)throw new Error('Payment approval reviewer missing from the company roster');
  state=applyMistCommand(state,{type:'payable.request.decide',payload:{id:requestId,decision:'approved',note:'批准按已确认票据付款'}},{...signer,authority:contexts.sales.authority,now:date(27)+'T08:00:00.000Z'}).state;
 }
 const reference=`PAY-${order.code}`;
 run({type:'payable.payment.register',payload:{requestId,date:date(28),amount:payAmount,reference,allocations:[{billId,amount:payAmount}],fileIds:[vatFile],note:'银行付款回单核对入账'}},'finance',28);
 const payment=state.payments.find(p=>p.ref===reference)!;
 run({type:'finance.account.assign',payload:{kind:'payment',id:payment.id,accountId:cny.id,reason:'人民币基本户付款'}},'finance',28);
 return state;
}
