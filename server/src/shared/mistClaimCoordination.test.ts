import {describe,it,expect} from 'vitest';
import {applyMistCommand,createMistState,mistCommandPermission,type MistContext,type MistCommand} from './mistWorkspace';
import {testClaimNumberConsumer,seedIssuedClaimSource} from './mistClaimTestFixtures';
import {claimLedger,currentClaimVerification,assertClaimRecoveriesSettled} from './mistClaimCoordination';

function fixture(){
 let id=0;const ctx:MistContext={id:()=>`coord-${++id}`,now:'2026-10-14T08:00:00Z',actorId:'business',actorName:'业务员顾言',consumeBusinessNumber:testClaimNumberConsumer('2026-10-14T08:00:00Z'),authority:{supplier:{},claimReviewerId:'reviewer',orderReviewerIds:{garment:['reviewer'],fabric:['reviewer']}}};let state=createMistState(ctx,'empty');
 const run=(command:MistCommand,actor=ctx)=>{const result=applyMistCommand(state,command,actor);state=result.state;return result.result as Record<string,any>;};
 const qc={...ctx,actorId:'qc',actorName:'质检许言',can:(scope:string)=>['qc:inspect','qc:garment_chain:write'].includes(scope)},leader={...ctx,actorId:'reviewer',actorName:'负责人周敏'},finance={...ctx,actorId:'finance',actorName:'财务'};
 run({type:'market.customer.create',payload:{input:{name:'实际客户',country:'FR',city:'巴黎',industry:'成衣',ownerId:'business',grade:'',currency:'USD',terms:'OA 30天',incoterm:'FOB',categories:'成衣',creditLimit:0,since:'2026-10-13'}}});
 run({type:'files.add',payload:{file:{id:'photo',name:'客户照片.jpg',mimeType:'image/jpeg',size:10,storageKey:'fixture/photo',createdAt:ctx.now}}});
 const supplierId=run({type:'market.supplier.save',payload:{input:{code:'F1',name:'江南成衣',type:'成衣加工',country:'CN',address:'嘉兴',capabilities:'成衣',capacity:1,capacityUnit:'件',leadDays:10}}} as MistCommand).id;
 const orderId=run({type:'order.create',payload:{type:'garment',customerId:state.customers[0].id,season:'AW',currency:'USD',due:'2026-12-01',ownerId:'business',governance:{kind:'external',poNumber:'PO-1',confirmationFileIds:['photo'],internalPurpose:'',receiver:'',paymentMethod:'OA',depositPercent:null,paymentNote:'发票后30天',incoterm:'FOB',deliveryPlace:'上海'},lines:[{fulfillmentMode:'cmt',cmtIncludedItems:[],name:'外套',style:'A',img:'coat',qty:4,unit:'件',price:15}]}} as MistCommand).id;
 run({type:'order.governance.submit',payload:{orderId}} as MistCommand);run({type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'核对合同'}} as MistCommand,leader);
 const draft=run({type:'platform.invoice.save',payload:{orderId,due:'2026-12-31',amount:60,note:'原票'}}).id;const invoiceId=run({type:'platform.invoice.issue',payload:{id:draft}}).invoiceId;seedIssuedClaimSource(state,invoiceId);
 const claimId=run({type:'platform.claim.create',payload:{orderId,invoiceId,problem:'客户反映色差',fileIds:['photo']}}).id;
 return{ctx,qc,leader,finance,run,supplierId,claimId,get state(){return state;},claim(){return state.platform!.claims.find(c=>c.id===claimId)!;}};
}
const notify=(f:ReturnType<typeof fixture>)=>f.run({type:'platform.claim.notify',payload:{id:f.claimId,supplierId:f.supplierId,factoryChannel:'微信群',note:'客户要求赔 10000'}});
const allowance=(f:ReturnType<typeof fixture>,amount:number)=>{const id=f.run({type:'platform.claim.disposition',payload:{claimId:f.claimId,kind:'Allowance',amount,quantity:0,unit:'',returnDisposition:'',basis:'客户书面同意减款',fileIds:[]}}).id;f.run({type:'platform.claim.submit',payload:{id}});f.run({type:'platform.claim.decide',payload:{id,decision:'approved',note:'批准'}},f.leader);f.run({type:'platform.claim.execute',payload:{id}});return id;};

function bankReceipt(f:ReturnType<typeof fixture>,value:number,currency='USD',payer='江南成衣'){
 let account=f.state.bankAccounts?.find(row=>row.currency===currency);
 if(!account){f.run({type:'finance.account.save',payload:{name:'补偿到账户',bankName:'测试银行',accountNo:'TEST-'+currency,currency,openingDate:'2026-01-01',openingBalance:0}} as MistCommand,f.finance);account=f.state.bankAccounts!.at(-1)!;}
 f.run({type:'finance.importReceipts',payload:{accountId:account.id,receipts:[{date:'2026-10-14',payer,amount:value,currency,ref:'SUP-'+f.state.receipts.length}]}},f.finance);
 return f.state.receipts.at(-1)!.id;
}
function cashRecovery(f:ReturnType<typeof fixture>,value=100){const id=f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'USD',requested:value,basis:'质检与合同依据'}}).id;f.run({type:'platform.claim.recovery.agree',payload:{id,agreed:value,method:'payment',note:'工厂确认付款'}});return id;}
describe('售后索赔协同',()=>{
 it('fin44: the requester withdraws a wrong-factory recovery while negotiating; it does not count as company cost',()=>{
  const f=fixture();
  const id=f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'USD',requested:40,basis:'先按色差提出'}} as MistCommand).id;
  expect(()=>f.run({type:'platform.claim.recovery.withdraw',payload:{id,reason:'选错'}} as MistCommand,f.leader)).toThrow('提出人');
  f.run({type:'platform.claim.recovery.withdraw',payload:{id,reason:'选错工厂'}} as MistCommand);
  expect(f.claim().coordination!.recoveries[0]).toMatchObject({state:'Withdrawn'});
  expect(f.state.tasks.some(t=>t.kind==='claim-recovery:'+id&&!t.done)).toBe(false);
  const again=f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'USD',requested:40,basis:'重新提出'}} as MistCommand).id;
  f.run({type:'platform.claim.recovery.agree',payload:{id:again,agreed:40,method:'payment',note:'工厂同意'}} as MistCommand);
  expect(()=>f.run({type:'platform.claim.recovery.withdraw',payload:{id:again,reason:'x'}} as MistCommand)).toThrow('放弃追偿');
  expect(mistCommandPermission({type:'platform.claim.recovery.withdraw',payload:{}} as any)).toBe('aftersales:write');
 });
 it('maps permissions to the people who actually do each step',()=>{
  const p=(type:string)=>mistCommandPermission({type,payload:{}} as unknown as MistCommand);
  expect(p('platform.claim.notify')).toBe('aftersales:write');expect(p('platform.claim.verify')).toBe('qc:inspect');expect(p('platform.claim.recovery.open')).toBe('aftersales:write');
  expect(p('platform.claim.recovery.settle')).toBe('invoices:reconcile');expect(p('platform.claim.recovery.waive')).toBe('aftersales:approve');
 });
 it('records notification of internal parties and factory without sending anything externally, and creates follow-up work',()=>{
  const f=fixture(),before=structuredClone([f.claim().dispositions,f.state.platform.credits,f.state.payments,f.state.payables]),notificationsBefore=f.state.notifications.length;notify(f);const n=f.claim().coordination!.notices[0];
  expect(n).toMatchObject({supplierName:'江南成衣',factoryChannel:'微信群',note:'客户要求赔 10000',byId:'business'});
  const tasks=f.state.tasks.filter(t=>t.target.id===f.claimId&&!t.done).map(t=>t.kind);expect(tasks).toEqual(expect.arrayContaining(['claim-verify:'+f.claimId,'claim-factory:'+f.claimId]));
  expect(f.state.notifications).toHaveLength(notificationsBefore);expect([f.claim().dispositions,f.state.platform.credits,f.state.payments,f.state.payables]).toEqual(before);
  expect(()=>f.run({type:'platform.claim.notify',payload:{id:f.claimId,supplierId:'nope',factoryChannel:'电话',note:''}})).toThrow('准确工厂');
 });
 it('lets QC record facts, closes the QC task and flags safety issues',()=>{
  const f=fixture();notify(f);
  f.run({type:'platform.claim.verify',payload:{id:f.claimId,result:'partial',scope:'A款 第2批',affectedQuantity:120,unit:'件',goodsLocation:'customer',mitigation:'挑选后可降级销售',factoryResponse:'工厂确认染缸批次有偏差',safety:true,fileIds:['photo']}},f.qc);
  expect(currentClaimVerification(f.claim())).toMatchObject({result:'partial',affectedQuantity:120,goodsLocation:'customer',safety:true,byId:'qc'});
  expect(f.state.tasks.filter(t=>t.target.id===f.claimId&&!t.done)).toHaveLength(0);
  expect(f.state.notifications[0].detail).toContain('停售或召回');
  expect(()=>f.run({type:'platform.claim.verify',payload:{id:f.claimId,result:'maybe' as any,scope:'x',affectedQuantity:1,unit:'件',goodsLocation:'customer',mitigation:'',factoryResponse:'',safety:false,fileIds:[]}},f.qc)).toThrow('核实结论');
 });
 it('keeps customer settlement and factory recovery as two separate ledgers and blocks closing until the factory side is settled',()=>{
  const f=fixture();notify(f);allowance(f,50);
  const rid=f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'usd',requested:50,basis:'染色批次偏差，工厂责任'}}).id;
  expect(()=>f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'USD',requested:1,basis:'重复'}})).toThrow('未落实的追偿');
  expect(()=>f.run({type:'platform.claim.recovery.settle',payload:{id:rid,amount:1,reference:'x',date:'2026-10-14'}},f.finance)).toThrow('须先记录工厂同意');
  expect(()=>f.run({type:'platform.claim.recovery.agree',payload:{id:rid,agreed:30,method:'payment',note:'试图自行减免'}})).toThrow('售后审批权限');
  expect(()=>f.run({type:'platform.claim.recovery.agree',payload:{id:rid,agreed:30,method:'payment',note:'试图自行减免'}},{...f.ctx,can:(scope:string)=>scope==='aftersales:approve'})).toThrow('不能自行减免');
  f.run({type:'platform.claim.recovery.agree',payload:{id:rid,agreed:30,method:'payment',note:'工厂邮件确认承担 30'}},{...f.leader,can:(scope:string)=>scope==='aftersales:approve'});
  let ledger=claimLedger(f.state,f.claim() as any);expect(ledger).toMatchObject({currency:'USD',customer:50,recoveryAgreed:30,recoverySettled:0,companyLoss:20,customerSettled:true,recoveryOpen:true});
  f.state.platform!.credits.forEach(n=>{f.run({type:'platform.credit.refund',payload:{creditId:n.id,amount:50,date:'2026-10-14',reference:'TT-1'}},f.finance);});
  expect(()=>f.run({type:'platform.claim.close',payload:{id:f.claimId}})).toThrow('工厂补偿未落实');
  expect(()=>f.run({type:'platform.claim.recovery.settle',payload:{id:rid,amount:35,reference:'x',date:'2026-10-14'}},f.finance)).toThrow('超过工厂补偿未落实余额');
  const receiptId=bankReceipt(f,30);f.state.receipts.find(row=>row.id===receiptId)!.date='2026-12-01';expect(()=>f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id:rid,receiptId,amount:30}},f.finance)).toThrow('未来');f.state.receipts.find(row=>row.id===receiptId)!.date='2026-10-14';
  f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id:rid,receiptId,amount:30}},f.finance);
  ledger=claimLedger(f.state,f.claim() as any);expect(ledger).toMatchObject({recoverySettled:30,companyLoss:20,recoveryOpen:false});
  f.run({type:'platform.claim.close',payload:{id:f.claimId}});expect(f.claim().state).toBe('Closed');
  expect(f.state.tasks.filter(t=>t.target.id===f.claimId&&!t.done)).toHaveLength(0);
 });
 it('requires a different person to approve giving up recovery and does not compute loss across currencies',()=>{
  const f=fixture();allowance(f,10);const rid=f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'CNY',requested:500,basis:'工厂责任'}}).id;
  expect(claimLedger(f.state,f.claim() as any)).toMatchObject({sameCurrency:false,companyLoss:null});
  expect(()=>f.run({type:'platform.claim.recovery.waive',payload:{id:rid,reason:'长期合作'}})).toThrow('不能自己批准');
  f.run({type:'platform.claim.recovery.waive',payload:{id:rid,reason:'工厂已停业，追偿成本过高'}},f.leader);
  expect(f.claim().coordination!.recoveries[0]).toMatchObject({state:'Waived',waiveReason:'工厂已停业，追偿成本过高'});
 });
 it('withdraws open recoveries with the case but refuses to cancel once factory money was settled',()=>{
  const f=fixture();const rid=f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'USD',requested:50,basis:'先行登记'}}).id;
  f.run({type:'platform.claim.cancel',payload:{id:f.claimId,reason:'客户撤回投诉'}});expect(f.claim().coordination!.recoveries[0].state).toBe('Withdrawn');
  const g=fixture();const r2=g.run({type:'platform.claim.recovery.open',payload:{claimId:g.claimId,supplierId:g.supplierId,currency:'USD',requested:50,basis:'x'}}).id;g.run({type:'platform.claim.recovery.agree',payload:{id:r2,agreed:50,method:'payment',note:'工厂确认'}});g.run({type:'platform.claim.recovery.receipt.allocate',payload:{id:r2,receiptId:bankReceipt(g,50),amount:50}},g.finance);
  expect(()=>g.run({type:'platform.claim.cancel',payload:{id:g.claimId,reason:'撤回'}})).toThrow('已落实');expect(rid).toBeTruthy();
 });
});

 it('requires current QC authority for the source order business line and leaves denied evidence unchanged',()=>{
  for(const domain of ['garment','fabric'] as const){
   const f=fixture();f.state.orders.find(o=>o.id===f.claim().orderId)!.type=domain;
   const command={type:'platform.claim.verify',payload:{id:f.claimId,result:'confirmed',scope:'来源订单当前批次',affectedQuantity:1,unit:'件',goodsLocation:'customer',mitigation:'',factoryResponse:'',safety:false,fileIds:[]}} as MistCommand;
   const before=structuredClone(f.state),other=domain==='garment'?'fabric':'garment';
   for(const can of [undefined,()=>false,(scope:string)=>scope==='qc:inspect'||scope===`qc:${other}_chain:write`,(scope:string)=>scope===`qc:${domain}_chain:write`]){
    expect(()=>f.run(command,{...f.qc,can})).toThrow('对应业务线');expect(f.state).toEqual(before);
   }
   f.run(command,{...f.qc,can:scope=>scope==='qc:inspect'||scope===`qc:${domain}_chain:write`});
   expect(currentClaimVerification(f.claim())?.byId).toBe('qc');
  }
 });
 it('routes QC follow-up to the source line and retains claim currency when invoice access is hidden',()=>{
  const f=fixture();notify(f);expect(f.state.tasks.find(t=>t.kind==='claim-verify:'+f.claimId)?.permission).toBe('qc:garment_chain:write');
  f.state.invoices=[];expect(claimLedger(f.state,f.claim()).currency).toBe('USD');
 });

it('requires the dedicated approval scope for a claim decision',()=>{expect(mistCommandPermission({type:'platform.claim.decide',payload:{id:'pending',decision:'approved',note:'review'}})).toBe('aftersales:approve');});

describe('工厂补偿对应银行到账',()=>{
 it('rejects a text-only payment and retains partial receipts until the exact agreed amount is fulfilled',()=>{
  const f=fixture(),id=cashRecovery(f),receiptId=bankReceipt(f,100),before=JSON.stringify(f.state);
  expect(()=>f.run({type:'platform.claim.recovery.settle',payload:{id,amount:40,reference:'没有到账来源',date:'2026-10-14'}},f.finance)).toThrow('对应到账');expect(JSON.stringify(f.state)).toBe(before);
  f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId,amount:40}},f.finance);expect(f.claim().coordination!.recoveries[0]).toMatchObject({state:'Agreed',settled:40});expect(f.state.receipts.find(r=>r.id===receiptId)).toMatchObject({amount:100,remaining:60});expect(()=>assertClaimRecoveriesSettled(f.claim())).toThrow('工厂补偿未落实');
  expect(()=>f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId,amount:60.01}},f.finance)).toThrow('超过工厂补偿未落实余额');
  f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId,amount:60}},f.finance);expect(f.claim().coordination!.recoveries[0]).toMatchObject({state:'Settled',settled:100});expect(f.claim().coordination!.recoveries[0].settlements).toHaveLength(2);expect(f.state.receipts.find(r=>r.id===receiptId)).toMatchObject({amount:100,remaining:0,state:'matched'});expect(f.state.allocations).toHaveLength(0);expect(()=>assertClaimRecoveriesSettled(f.claim())).not.toThrow();
 });
 it('reverses only the correspondence, preserves bank cash and old facts, and permits a corrected allocation',()=>{
  const f=fixture(),id=cashRecovery(f),receiptId=bankReceipt(f,100);f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId,amount:100}},f.finance);const item=f.claim().coordination!.recoveries[0].settlements![0];
  expect(mistCommandPermission({type:'platform.claim.recovery.settlement.reverse',payload:{id,settlementId:item.id,reason:'错配'}})).toBe('invoices:reconcile');
  expect(()=>f.run({type:'finance.account.assign',payload:{kind:'receipt',id:receiptId,accountId:null,reason:'试图解除'}},f.finance)).toThrow('工厂补偿对应');
  f.run({type:'platform.claim.recovery.settlement.reverse',payload:{id,settlementId:item.id,reason:'对应有误'}},f.finance);expect(f.state.receipts.find(r=>r.id===receiptId)).toMatchObject({amount:100,remaining:100,state:'unmatched'});expect(f.claim().coordination!.recoveries[0]).toMatchObject({state:'Agreed'});expect(f.claim().coordination!.recoveries[0].settlements![0]).toMatchObject({id:item.id,reversed:{reason:'对应有误'}});
  expect(()=>f.run({type:'platform.claim.recovery.settlement.reverse',payload:{id,settlementId:item.id,reason:'重复冲回'}},f.finance)).toThrow('已冲回');f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId,amount:100}},f.finance);expect(f.state.receipts).toHaveLength(1);
 });
 it('recomputes settledRef and settledDate from remaining unreversed deductions and settlements on partial reversal (P2-3)',()=>{
  const f=fixture(),id=f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'USD',requested:100,basis:'质检偏差'}}).id;
  f.run({type:'platform.claim.recovery.agree',payload:{id,agreed:100,method:'mixed',note:'扣款+转账组合'}});
  const r1=bankReceipt(f,30);f.state.receipts.find(row=>row.id===r1)!.date='2026-10-12';f.state.receipts.find(row=>row.id===r1)!.ref='BANK-KEEP';
  const r2=bankReceipt(f,40);f.state.receipts.find(row=>row.id===r2)!.date='2026-10-14';f.state.receipts.find(row=>row.id===r2)!.ref='BANK-REV';
  (f.state as any).payables={bills:[],payments:[],allocations:[],deductions:[{id:'ded-1',code:'DED-001',supplierId:f.supplierId,supplier:'江南成衣',currency:'USD',amount:30,claimId:f.claimId,claimCode:'CLM-1',recoveryId:id,billId:'b-1',billCode:'B-1',reference:'DED-REF',note:'',at:'2026-10-13T02:00:00Z',actor:'财务'}]};
  f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId:r1,amount:30}},f.finance);
  f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId:r2,amount:40}},f.finance);
  let rec=f.claim().coordination!.recoveries[0];
  expect(rec).toMatchObject({state:'Settled',settled:100,settledRef:'BANK-REV',settledDate:'2026-10-14'});
  const revId=rec.settlements![1].id;
  f.run({type:'platform.claim.recovery.settlement.reverse',payload:{id,settlementId:revId,reason:'第二笔到账错配'}},f.finance);
  rec=f.claim().coordination!.recoveries[0];
  expect(rec).toMatchObject({state:'Agreed',settled:60,settledRef:'应付扣款 DED-001；BANK-KEEP',settledDate:'2026-10-13'});
  expect(rec.settledRef).not.toContain('BANK-REV');
  // Reverse the remaining receipt -> only the deduction remains
  f.run({type:'platform.claim.recovery.settlement.reverse',payload:{id,settlementId:rec.settlements![0].id,reason:'第一笔到账也错配'}},f.finance);
  rec=f.claim().coordination!.recoveries[0];
  expect(rec).toMatchObject({state:'Agreed',settled:30,settledRef:'应付扣款 DED-001',settledDate:'2026-10-13'});
  // Remove deduction and verify full-clear path
  (f.state as any).payables.deductions[0].reversed={at:'2026-10-14T09:00:00Z',actor:'财务',reason:'冲回'};
  const r3=bankReceipt(f,10);f.state.receipts.find(row=>row.id===r3)!.date='2026-10-14';f.state.receipts.find(row=>row.id===r3)!.ref='BANK-TMP';
  f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId:r3,amount:10}},f.finance);
  rec=f.claim().coordination!.recoveries[0];
  f.run({type:'platform.claim.recovery.settlement.reverse',payload:{id,settlementId:rec.settlements!.at(-1)!.id,reason:'全部撤回'}},f.finance);
  rec=f.claim().coordination!.recoveries[0];
  expect(rec.settled).toBeUndefined();expect(rec.settledRef).toBeUndefined();expect(rec.settledDate).toBeUndefined();
 });
 it('rejects currency, account, payer and customer-reservation conflicts without changing either ledger',()=>{
  const f=fixture(),id=cashRecovery(f),wrong=bankReceipt(f,50,'EUR'),unassigned=bankReceipt(f,50);delete f.state.receipts.find(r=>r.id===unassigned)!.accountId;
  expect(()=>f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId:wrong,amount:1}},f.finance)).toThrow('币种不同');expect(()=>f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId:unassigned,amount:1}},f.finance)).toThrow('归属公司账户');
  const alias=bankReceipt(f,50,'USD','工厂付款代理');expect(()=>f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId:alias,amount:1}},f.finance)).toThrow('付款方关系依据');
  const reserved=bankReceipt(f,30);f.run({type:'funding.assign',payload:{receiptId:reserved,customerId:f.state.customers[0].id,orderId:f.claim().orderId,amount:30,note:'已确认客户款项用途'}},f.finance);const before=JSON.stringify(f.state);expect(()=>f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId:reserved,amount:1}},f.finance)).toThrow('归属客户款项');expect(JSON.stringify(f.state)).toBe(before);
  f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId:alias,amount:1,payerBasis:'工厂书面确认由此代理付补偿款'}},f.finance);
 });
 it('does not let already-corresponded money fund a customer, and keeps received amounts after waiver of the remainder',()=>{
  const f=fixture(),id=cashRecovery(f),receiptId=bankReceipt(f,100);f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId,amount:40}},f.finance);
  expect(()=>f.run({type:'funding.assign',payload:{receiptId,customerId:f.state.customers[0].id,orderId:null,amount:61,note:'错误重复用途'}},f.finance)).toThrow();expect(()=>f.run({type:'platform.claim.cancel',payload:{id:f.claimId,reason:'有部分收款仍撤案'}})).toThrow('已落实');
  f.run({type:'platform.claim.recovery.waive',payload:{id,reason:'经核对放弃剩余60'}},f.leader);expect(f.state.receipts.find(r=>r.id===receiptId)?.remaining).toBe(60);expect(claimLedger(f.state,f.claim() as any)).toMatchObject({recoverySettled:40,recoveryAgreed:40,recoveryOpen:false});
 });
});

it('derives the posting date and reference from the exact bank receipt and refuses reuse after full correspondence',()=>{
 const f=fixture(),id=cashRecovery(f,50),receiptId=bankReceipt(f,50);const receipt=f.state.receipts.find(r=>r.id===receiptId)!;
 f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId,amount:50,date:'2099-01-01',reference:'伪造回单号'}},f.finance);expect(f.claim().coordination!.recoveries[0].settlements![0]).toMatchObject({date:receipt.date,reference:receipt.ref,receiptId,amount:50});
 const other=f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'USD',requested:50,basis:'另一项责任'}}).id;f.run({type:'platform.claim.recovery.agree',payload:{id:other,agreed:50,method:'payment',note:'确认'}});const before=JSON.stringify(f.state);expect(()=>f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id:other,receiptId,amount:1}},f.finance)).toThrow('可对应余额不足');expect(JSON.stringify(f.state)).toBe(before);
});

it('rejects allocating a bank receipt already linked to a letter of credit presentation for factory recovery',()=>{
 const f=fixture(),id=cashRecovery(f,50),receiptId=bankReceipt(f,50);
 (f.state as any).letterOfCredits=[{
  id:'lc-rec-1',code:'LC-2026-0088',lcNo:'LCUSD888',customerId:f.state.customers[0].id,customer:f.state.customers[0].name,
  orderIds:[f.claim().orderId],issuingBank:'Nordea Bank',advisingBank:'',confirmed:false,availableBy:'sight',usanceDays:0,
  currency:'USD',amount:500,tolerancePct:0,issueDate:'2026-09-20',latestShipmentDate:'2026-10-25',expiryDate:'2026-11-15',
  expiryPlace:'中国',presentationDays:21,partialShipment:true,transhipment:false,documentsRequired:'',note:'',fileIds:[],
  amendments:[],createdAt:'2026-09-20T00:00:00Z',actor:'单证',
  presentations:[{
   id:'p-rec-1',no:1,shipmentId:'shp-1',shipmentCode:'SHP-1',shipmentDate:'2026-10-10',presentedAt:'2026-10-11',deadline:'2026-11-01',
   amount:50,documents:'提单',autoDiscrepancies:[],discrepancies:'',result:'honoured',honouredAmount:50,receiptIds:[receiptId],
   history:[],createdAt:'2026-10-11T00:00:00Z',actor:'单证',
  }],
 }];
 const before=JSON.stringify(f.state);
 expect(()=>f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId,amount:50}},f.finance)).toThrow(/已关联信用证 LCUSD888/);
 expect(JSON.stringify(f.state)).toBe(before);
});

describe('Wave 61-Fix-A: 索赔追偿减免审批、浮点小数校验与缺失金额拦截',()=>{
 it('P1-6: platform.claim.verify 兼容 1.14 / 0.29 / 2.3 等合法四位小数并拒绝超精度小数',()=>{
  const f=fixture();notify(f);
  for(const qty of [1.14,0.29,2.3]){
   f.run({type:'platform.claim.verify',payload:{id:f.claimId,result:'partial',scope:'批次',affectedQuantity:qty,unit:'米',goodsLocation:'customer',mitigation:'',factoryResponse:'',safety:false,fileIds:[]}},f.qc);
   expect(currentClaimVerification(f.claim())?.affectedQuantity).toBe(qty);
  }
  expect(()=>f.run({type:'platform.claim.verify',payload:{id:f.claimId,result:'partial',scope:'批次',affectedQuantity:1.14001,unit:'米',goodsLocation:'customer',mitigation:'',factoryResponse:'',safety:false,fileIds:[]}},f.qc)).toThrow('影响数量须为非负数');
 });
 it('P1 Fail-Open: Agreed/Settled 追偿缺金额时 claimLedger 与关闭检查均抛 DATA_INVALID，撤案拒放 NaN settled',()=>{
  const f=fixture();
  const rid=f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'USD',requested:50,basis:'质量偏差'}}).id;
  const rec=f.claim().coordination!.recoveries.find(r=>r.id===rid)!;
  rec.state='Settled';delete rec.agreed;delete rec.settled;
  expect(()=>claimLedger(f.state,f.claim() as any)).toThrow('缺失或无效');
  expect(()=>assertClaimRecoveriesSettled(f.claim() as any)).toThrow('缺失或无效');
  rec.state='Negotiating';rec.settled=Number.NaN;
  expect(()=>f.run({type:'platform.claim.cancel',payload:{id:f.claimId,reason:'试图撤案'}})).toThrow('金额记录异常');
 });
 it('Wave 80-Fix-B: rejects huge/over-precision affectedQuantity and sums replacementShipments with BigInt (0.3+0.3+0.3===0.9)',()=>{
  const f=fixture();notify(f);
  for(const bad of [1e12+0.00001,1e16,1.00001]){
   expect(()=>f.run({type:'platform.claim.verify',payload:{id:f.claimId,result:'partial',scope:'批次',affectedQuantity:bad,unit:'米',goodsLocation:'customer',mitigation:'',factoryResponse:'',safety:false,fileIds:[]}},f.qc)).toThrow('影响数量须为非负数');
  }
  const claim=f.claim();
  claim.dispositions.push({id:'rep-d',kind:'Replace',amount:0,quantity:0.9,unit:'米',returnDisposition:'Replace',basis:'补发',fileIds:[],state:'Executed',replacementShipments:[{shipmentId:'s1',code:'S1',quantity:0.3,departedAt:f.ctx.now},{shipmentId:'s2',code:'S2',quantity:0.3,departedAt:f.ctx.now},{shipmentId:'s3',code:'S3',quantity:0.3,departedAt:f.ctx.now}]} as any);
  expect(claimLedger(f.state,claim as any).customerGoodsOpen).toBe(false);
 });
 it('W92 S4: qty4 throws controlled MistCommandError DATA_INVALID instead of RangeError on invalid shipment or disposition quantities',()=>{
  const f=fixture();notify(f);
  for(const bad of [1.23456,-1,Number.NaN,Number.POSITIVE_INFINITY]){
   const c1=structuredClone(f.claim());
   c1.dispositions.push({id:'rep-bad-s',kind:'Replace',amount:0,quantity:1,unit:'米',returnDisposition:'Scrap',basis:'补发',fileIds:[],state:'Executed',replacementShipments:[{shipmentId:'s1',code:'S1',quantity:bad,departedAt:f.ctx.now}]} as any);
   expect(()=>claimLedger(f.state,c1 as any)).toThrow(expect.objectContaining({code:'DATA_INVALID'}));
  }
  const c2=structuredClone(f.claim());
  c2.dispositions.push({id:'rep-bad-d',kind:'Replace',amount:0,quantity:1.23456,unit:'米',returnDisposition:'Scrap',basis:'补发',fileIds:[],state:'Executed',replacementShipments:[]} as any);
  expect(()=>claimLedger(f.state,c2 as any)).toThrow(expect.objectContaining({code:'DATA_INVALID'}));
 });
 it('W160: blocks unbacked settle on mixed recovery, closes via deduction+receipt, and trims actorId',()=>{
  const f=fixture();
  expect(()=>f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'USD',requested:100,basis:'空白账号'}},{...f.ctx,actorId:'   '})).toThrow('无法确认当前账号');
  const id=f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'USD',requested:100,basis:'扣款+转账'}},{...f.ctx,actorId:'  sales-1  '}).id;
  const getRec=()=>f.claim().coordination!.recoveries.find(r=>r.id===id)!;
  expect(getRec().createdById).toBe('sales-1');
  f.run({type:'platform.claim.recovery.agree',payload:{id,agreed:100,method:'mixed',note:'工厂确认 40 货款扣款 + 60 银行转账'}});

  // 严禁无 receiptId 的 settle 把 mixed 追偿 100% 虚假核销至 Settled
  const beforeSettle=JSON.stringify(f.state);
  expect(()=>f.run({type:'platform.claim.recovery.settle',payload:{id,amount:100,reference:'FAKE-NONCASH',date:'2026-10-14'}},f.finance)).toThrow('请使用对应到账办理工厂付款');
  expect(JSON.stringify(f.state)).toBe(beforeSettle);

  // 合法的「应付索赔扣款 + 银行到账」组合准确闭合至 Settled
  (f.state as any).payables={bills:[],payments:[],allocations:[],deductions:[{id:'ded-m1',code:'DED-M1',supplierId:f.supplierId,supplier:'江南成衣',currency:'USD',amount:40,claimId:f.claimId,claimCode:'CLM-1',recoveryId:id,billId:'b-1',billCode:'B-1',reference:'DED-REF',note:'',at:'2026-10-13T02:00:00Z',actor:'财务'}]};
  const receiptId=bankReceipt(f,60);
  f.run({type:'platform.claim.recovery.receipt.allocate',payload:{id,receiptId,amount:60}},{...f.finance,actorId:'  fin-1  '});
  expect(getRec()).toMatchObject({state:'Settled',settled:100});
  expect(getRec().settlements).toHaveLength(1);
  expect(getRec().settlements![0]).toMatchObject({kind:'receipt',amount:60,byId:'fin-1'});
  expect(()=>assertClaimRecoveriesSettled(f.claim())).not.toThrow();
 });
 it('W169: withdrawClaimRecoveries blocks cancel when active payable deduction exists even if recovery.settled is missing',()=>{
  const f=fixture();
  const rid=f.run({type:'platform.claim.recovery.open',payload:{claimId:f.claimId,supplierId:f.supplierId,currency:'USD',requested:50,basis:'质量扣款'}}).id;
  f.run({type:'platform.claim.recovery.agree',payload:{id:rid,agreed:50,method:'deduction',note:'同意扣款'}});
  (f.state as any).payables={bills:[],payments:[],allocations:[],deductions:[{id:'dd-w169',code:'DD-W169',supplierId:f.supplierId,supplier:'江南成衣',currency:'USD',amount:20,claimId:f.claimId,claimCode:'CLM-1',recoveryId:rid,billId:'b-1',billCode:'B-1',reference:'DN',note:'',at:'2026-10-14T01:00:00Z',actor:'财务'}]};
  // 模拟 recovery.settled 缺失
  delete f.claim().coordination!.recoveries.find(r=>r.id===rid)!.settled;
  expect(()=>f.run({type:'platform.claim.cancel',payload:{id:f.claimId,reason:'试图撤案'}})).toThrow('已落实');
 });
});
