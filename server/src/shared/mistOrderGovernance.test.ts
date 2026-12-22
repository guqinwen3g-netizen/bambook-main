import {describe,it,expect} from 'vitest';
import {applyMistCommand,createMistState,type MistContext,type MistState} from './mistWorkspace';
import { MistCommandError } from './mistWorkspacePure';
import {createOrderGovernance,applyOrderGovernanceCommand,assertOrderApproved,closureReviewEntity,getOrderGovernanceReviews,type OrderGovernanceFields,type OrderGovernanceInput,type OrderGovernanceCommand} from './mistOrderGovernance';
import {assertOrderFundingIntegrity,orderFundingCoveredAmount} from './mistOrderFunding';
function fixture(){let n=0;const c:MistContext={id:()=>`gov-${++n}`,now:'2026-10-13T08:00:00Z',actorName:'业务员',actorId:'sales',authority:{supplier:{},orderReviewerIds:{garment:['leader','sales'],fabric:['fabric-leader']}}};const state=createMistState(c,'empty');state.customers.push({id:'customer',name:'客户',code:'C',country:'CN',city:'',industry:'',owner:'业务员',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:''});state.files.push({id:'contract-file',name:'confirmed.pdf',mimeType:'application/pdf',size:10,storageKey:'workspace/contract-file',createdAt:c.now});const contract:OrderGovernanceInput={kind:'external',poNumber:'PO-001',confirmationFileIds:['contract-file'],internalPurpose:'',receiver:'',paymentMethod:'TT',depositPercent:30,preShipmentPercent:30,paymentNote:'30%定金，余款按合同',incoterm:'FOB',deliveryPlace:'上海'};const order={id:'order',code:'SO-1',type:'garment' as const,customerId:'customer',customer:'客户',season:'AW26',lines:1,qty:10,amount:100,currency:'USD',due:'2026-12-01',progress:0,state:'订单草稿',tone:'neutral' as const,owner:'业务员',img:'coat' as const,checklist:[],handoffAt:null,createdAt:c.now,updatedAt:c.now,governance:createOrderGovernance(c,contract)};state.orders.push(order);state.orderLines.push({id:'line',orderId:order.id,fulfillmentMode:'cmt' as const,cmtIncludedItems:[],name:'外套',style:'A',img:'coat',qty:10,unit:'件',price:10,made:0,qc:0});const run=(command:OrderGovernanceCommand,actor=c)=>applyOrderGovernanceCommand(state,command,actor);return{state,c,contract,order,run};}
describe('submitted main review organization source',()=>{
 const source=()=>({schemaVersion:1,mode:'organization',companyId:'company-a',businessLine:'garment',requesterId:'sales',departmentSnapshotId:'original-department'});
 it('freezes only the trusted server source and does not keep a mutable authority reference',()=>{
  const f=fixture(),origin=source();(f.c.authority as any).orderMainApprovalSources={garment:origin};
  f.run({type:'order.governance.submit',payload:{orderId:'order',approvalSource:{...origin,departmentSnapshotId:'forged-client-department'}}} as any);
  expect((f.order.governance.rounds[0] as any).approvalSource).toEqual(source());origin.departmentSnapshotId='later-department';expect((f.order.governance.rounds[0] as any).approvalSource.departmentSnapshotId).toBe('original-department');
 });
 it('does not accept a client source when no server source was supplied',()=>{
  const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order',approvalSource:source()}} as any);expect((f.order.governance.rounds[0] as any).approvalSource).toBeUndefined();
 });
 it.each([{schemaVersion:0},{companyId:''},{businessLine:'fabric'},{requesterId:'someone-else'},{departmentSnapshotId:''},{mode:{toString:null}},{reviewerIds:['forged-reviewer']}])('rejects a mismatched or incomplete trusted source %j without a partial round',patch=>{
  const f=fixture(),before=structuredClone(f.state);(f.c.authority as any).orderMainApprovalSources={garment:{...source(),...patch}};expect(()=>f.run({type:'order.governance.submit',payload:{orderId:'order'}})).toThrow('审批归属');expect(f.state).toEqual(before);
 });
 it('keeps the old returned source when a new submission uses a different department',()=>{
  const f=fixture();(f.c.authority as any).orderMainApprovalSources={garment:source()};f.run({type:'order.governance.submit',payload:{orderId:'order'}});f.run({type:'order.governance.decide',payload:{id:'order',decision:'rejected',note:'补充书面确认'}},{...f.c,actorId:'leader'});const old=structuredClone(f.order.governance.rounds[0]);(f.c.authority as any).orderMainApprovalSources={garment:{...source(),departmentSnapshotId:'new-department'}};f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract}});f.run({type:'order.governance.submit',payload:{orderId:'order'}});expect(f.order.governance.rounds[0]).toEqual(old);expect((f.order.governance.rounds[1] as any).approvalSource.departmentSnapshotId).toBe('new-department');
 });
});
describe('formal order governance',()=>{
 it.each([undefined,null,0,{},[],'',' '])('rejects an invalid approval identifier %s before interpreting review variants',id=>{
  const f=fixture(),before=structuredClone(f.state);let error:unknown;
  try{f.run({type:'order.governance.decide',payload:{id,decision:'rejected',note:'Invalid identifier'}} as any);}catch(caught){error=caught;}
  expect(error).toMatchObject({code:'VALIDATION',status:422,message:'订单审批标识无效'});expect(f.state).toEqual(before);
 });
 it('shows the frozen total for the original contract and a proposed change without taking the live order amount',()=>{
  const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'Approved'}},{...f.c,actorId:'leader'});
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,lines:[{...f.state.orderLines[0],qty:200,price:86.8}],reason:'客户确认新增数量与单价'}});f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  f.order.amount=1;
  const rows=getOrderGovernanceReviews(f.state);
  expect(rows[0].details).toContainEqual({label:'合同金额',value:'USD 100.00'});
  expect(rows[1].details).toContainEqual({label:'合同金额',value:'USD 17,360.00'});
  expect(f.order.governance.approvedSnapshot!.lines[0].price).toBe(10);
 });
 it('totals the individually rounded fabric lines instead of multiplying or rounding their combined quantities',()=>{
  const f=fixture();f.order.type='fabric' as never;Object.assign(f.state.orderLines[0],{qty:.1,price:.05,unit:'米'});f.state.orderLines.push({...f.state.orderLines[0],id:'line-2'});
  f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  expect(getOrderGovernanceReviews(f.state)[0].details).toContainEqual({label:'合同金额',value:'USD 0.02'});
 });
 it('does not call an unpriced internal order a zero budget',()=>{
  const f=fixture();f.order.governance=createOrderGovernance(f.c,{...f.contract,kind:'internal',internalPurpose:'展厅试穿',receiver:'样品团队'});f.state.orderLines[0].price=0;f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  expect(getOrderGovernanceReviews(f.state)[0].details).toContainEqual({label:'内部预算',value:'未定价'});
 });
 it('keeps a damaged historical amount explicit without making the whole review queue unreadable',()=>{
  const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});f.order.governance.rounds[0].snapshot.lines[0].price=NaN;
  expect(getOrderGovernanceReviews(f.state)[0].details).toContainEqual({label:'合同金额',value:'金额待核对'});
 });
 it.each(['invoice','funding'] as const)('does not turn an external order with %s into an internal budget',fact=>{
  const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'Approved'}},{...f.c,actorId:'leader'});
  if(fact==='invoice')f.state.invoices.push({id:'issued',orderId:'order',amount:100,currency:'USD'} as never);
  else f.state.orderFunding={assignments:[{id:'assignment',orderId:'order',state:'active',amount:30} as never]};
  expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,kind:'internal',internalPurpose:'Internal supply',receiver:'Production team'},reason:'Change purpose'}})).toThrow('已有销售发票或资金归属');
  expect(f.order.governance.approvedSnapshot!.contract.kind).toBe('external');
 });
 it('rechecks external money arriving after an internal-purpose change was submitted',()=>{
  const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'Approved'}},{...f.c,actorId:'leader'});
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,kind:'internal',internalPurpose:'Internal use',receiver:'Production team'},reason:'Change purpose'}});f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  f.state.invoices.push({id:'arrived-invoice',orderId:'order',amount:100,currency:'USD'} as never);const before=structuredClone(f.state);
  expect(()=>applyMistCommand(f.state,{type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'Review'}},{...f.c,actorId:'leader'})).toThrow('已有销售发票或资金归属');
  expect(f.state).toEqual(before);expect(f.order.governance.approvedSnapshot!.contract.kind).toBe('external');
 });
 it('summarizes the submitted internal purpose and receiver rather than retained external customer and PO fields',()=>{
  const f=fixture();f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,internalPurpose:'旧内部用途',receiver:'旧内部团队'}}});f.run({type:'order.governance.submit',payload:{orderId:'order'}});f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'核对原外部合同'}},{...f.c,actorId:'leader'});
  const original=structuredClone(f.order.governance.approvedSnapshot),internal={...f.contract,kind:'internal' as const,internalPurpose:'展厅试穿',receiver:'样品团队 / 负责人乙'};
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:internal,reason:'改为内部展厅试穿'}});f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  const reviews=getOrderGovernanceReviews(f.state),oldDetails=Object.fromEntries(reviews[0].details.map(item=>[item.label,item.value])),newDetails=Object.fromEntries(reviews[1].details.map(item=>[item.label,item.value]));
  expect(oldDetails).toMatchObject({'订单用途':'外部客户订单','客户':'客户','合同':'PO-001'});
  expect(newDetails).toMatchObject({'订单用途':'内部用途订单','接收负责人':'样品团队 / 负责人乙','内部用途':'展厅试穿'});
  expect(f.order.customerId).toBe('customer');expect(f.order.customer).toBe('客户');expect(f.order.governance.approvedSnapshot).toEqual(original);
  f.run({type:'order.governance.decide',payload:{id:'order',decision:'rejected',note:'请更正接收团队'}},{...f.c,actorId:'leader'});
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...internal,internalPurpose:'修订试穿用途',receiver:'修订团队 / 负责人丙'},reason:'更正内部交接资料'}});f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  const resubmitted=getOrderGovernanceReviews(f.state),retained=Object.fromEntries(resubmitted[1].details.map(item=>[item.label,item.value])),current=Object.fromEntries(resubmitted[2].details.map(item=>[item.label,item.value]));
  expect(retained).toMatchObject({'接收负责人':'样品团队 / 负责人乙','内部用途':'展厅试穿'});expect(current).toMatchObject({'接收负责人':'修订团队 / 负责人丙','内部用途':'修订试穿用途'});
  expect(resubmitted.map(review=>review.status)).toEqual(['approved','rejected','pending']);
 });
 it('approves after a storage round-trip that reorders object keys (PostgreSQL jsonb)',()=>{const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  const reorder=(v:unknown):unknown=>Array.isArray(v)?v.map(reorder):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).reverse().map(([k,x])=>[k,reorder(x)])):v;
  const g=(f.state.orders.find(o=>o.id==='order') as unknown as {governance:{rounds:Array<{snapshot:unknown}>}}).governance;g.rounds[0].snapshot=reorder(g.rounds[0].snapshot);
  f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'核对PO通过'}},{...f.c,actorId:'leader'});expect(assertOrderApproved(f.state,'order').id).toBe('order');});
 it('blocks downstream fulfillment until the order main approval is complete',()=>{const f=fixture();expect(()=>assertOrderApproved(f.state,'order')).toThrow(/尚未批准/);f.run({type:'order.governance.submit',payload:{orderId:'order'}});expect(()=>assertOrderApproved(f.state,'order')).toThrow(/尚未批准/);f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'核对PO通过'}},{...f.c,actorId:'leader'});expect(assertOrderApproved(f.state,'order').id).toBe('order');});
 it('requires external written evidence and the current domain approval list',()=>{const f=fixture();f.order.governance.contract.confirmationFileIds=[];expect(()=>f.run({type:'order.governance.submit',payload:{orderId:'order'}})).toThrow(/客户 PO 原件或已同步确认邮件/);f.order.governance.contract=f.contract;expect(()=>f.run({type:'order.governance.submit',payload:{orderId:'order'}},{...f.c,authority:{supplier:{}}})).toThrow(/审批负责人/);});
 it('allows an explicitly authorized requester to review their own order and resolves only once',()=>{const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'本人授权范围内核对'}});expect(f.order.governance.approvedBy).toBe('sales');expect(()=>f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'重复'}},{...f.c,actorId:'leader'})).toThrow(/没有待决定/);});
 it('locks pending content and preserves a rejected round when edited and resubmitted',()=>{const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract}})).toThrow(/锁定/);f.run({type:'order.governance.decide',payload:{id:'order',decision:'rejected',note:'修改交期'}},{...f.c,actorId:'leader'});f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,orderPatch:{due:'2026-12-03'}}});f.run({type:'order.governance.submit',payload:{orderId:'order'}});const reviews=getOrderGovernanceReviews(f.state);expect(reviews.map(r=>r.status)).toEqual(['rejected','pending']);expect(reviews.map(r=>r.roundNumber)).toEqual([1,2]);expect(f.order.governance.rounds[0].snapshot.due).toBe('2026-12-01');});
 it('keeps approved content active while a change is drafted, and applies it only after approval',()=>{const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'通过'}},{...f.c,actorId:'leader'});f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,orderPatch:{due:'2026-12-10'},reason:'客户书面调整交期'}});expect(f.order.due).toBe('2026-12-01');f.run({type:'order.governance.submit',payload:{orderId:'order'}});expect(assertOrderApproved(f.state,'order').due).toBe('2026-12-01');f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'变更批准'}},{...f.c,actorId:'leader'});expect(f.order.due).toBe('2026-12-10');expect(f.order.governance.effectiveVersion).toBe(2);});
 it('does not accept a forged reviewer or material mutation after submission',()=>{const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});expect(()=>f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'越权'}},{...f.c,actorId:'stranger'})).toThrow(/名单/);f.state.orderLines[0].price=11;expect(()=>f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'已核对'}},{...f.c,actorId:'leader'})).toThrow(/快照不一致/);});
});

describe.each(['customer.update','market.customer.update'] as const)('%s preserves contractual customer identity',type=>{
 it('does not invalidate approval when the existing customer is renamed',()=>{
  const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'通过'}},{...f.c,actorId:'leader'});
  const next=applyMistCommand(f.state,{type,payload:{id:'customer',patch:{name:'客户新名称'}}},f.c).state;
  expect(assertOrderApproved(next,'order').customer).toBe('客户新名称');
  expect(next.orders[0].governance?.approvedSnapshot?.customer).toBe('客户');
  expect(next.orders[0].governance?.rounds[0].snapshot.customer).toBe('客户');
 });
 it.each(['approved','rejected'] as const)('allows a pending round to be %s after a customer rename',decision=>{
  const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  const renamed=applyMistCommand(f.state,{type,payload:{id:'customer',patch:{name:'客户新名称'}}},f.c).state;
  const next=applyMistCommand(renamed,{type:'order.governance.decide',payload:{id:'order',decision,note:'核对相同客户身份'}},{...f.c,actorId:'leader'}).state;
  expect(next.orders[0].governance?.status).toBe(decision);
  expect(next.orders[0].governance?.rounds[0].snapshot.customer).toBe('客户');
  if(decision==='approved')expect(assertOrderApproved(next,'order').customerId).toBe('customer');
 });
});

it('continues to reject an actual customer identity change before or after approval',()=>{
 const pending=fixture();pending.run({type:'order.governance.submit',payload:{orderId:'order'}});
 pending.order.customerId='different-customer';
 expect(()=>pending.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'不得绕过重审'}},{...pending.c,actorId:'leader'})).toThrow(/快照不一致/);
 const approved=fixture();approved.run({type:'order.governance.submit',payload:{orderId:'order'}});
 approved.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'通过'}},{...approved.c,actorId:'leader'});
 approved.order.customerId='different-customer';
 expect(()=>assertOrderApproved(approved.state,'order')).toThrow(/快照不一致/);
});

it.each(['amount','currency'] as const)('atomically refuses a funded order %s change until the original funds become customer balance',mode=>{
 const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});
 f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'原合同批准'}},{...f.c,actorId:'leader'});
 let state=applyMistCommand(f.state,{type:'finance.importReceipts',payload:{receipts:[{date:'2026-10-13',payer:'客户',amount:80,currency:'USD',ref:'REAL-BANK-REF'}]}},f.c).state;
 const receiptId=state.receipts[0].id;
 const funded=applyMistCommand(state,{type:'funding.assign',payload:{receiptId,customerId:'customer',orderId:'order',amount:80,note:'客户确认原合同归属'}},f.c);state=funded.state;
 const assignmentId=funded.result.id!;
 state=applyMistCommand(state,{type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,reason:'客户书面修订',...(mode==='amount'?{lines:[{id:'line',fulfillmentMode:'cmt' as const,cmtIncludedItems:[],name:'外套',style:'A',img:'coat' as const,qty:10,unit:'件',price:5}]}:{orderPatch:{currency:'EUR'}})}},f.c).state;
 state=applyMistCommand(state,{type:'order.governance.submit',payload:{orderId:'order'}},f.c).state;
 const before=structuredClone(state),decide:OrderGovernanceCommand={type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'批准修订合同'}};
 expect(()=>applyMistCommand(state,decide,{...f.c,actorId:'leader'})).toThrow(mode==='amount'?/超过合同金额/:/币种不一致/);
 expect(state).toEqual(before);expect(state.orders[0].amount).toBe(100);expect(state.orders[0].currency).toBe('USD');
 expect(state.orders[0].governance?.changeDraft?.status).toBe('pending');
 state=applyMistCommand(state,{type:'funding.release',payload:{id:assignmentId,note:'客户确认解除原订单归属'}},f.c).state;
 state=applyMistCommand(state,{type:'funding.assign',payload:{receiptId,customerId:'customer',orderId:null,amount:80,note:'暂列客户USD余额'}},f.c).state;
 state=applyMistCommand(state,decide,{...f.c,actorId:'leader'}).state;
 expect(state.orders[0]).toMatchObject(mode==='amount'?{amount:50,currency:'USD'}:{amount:100,currency:'EUR'});
 expect(state.orders[0].governance?.changeDraft).toBeUndefined();expect(orderFundingCoveredAmount(state,'order')).toBe(0);
 expect(state.receipts[0].remaining).toBe(80);expect(state.allocations).toEqual([]);expect(()=>assertOrderFundingIntegrity(state)).not.toThrow();
});

it('allows preparation of a procurement draft but blocks commitment and production until the main order is approved',()=>{
 const f=fixture();f.state.market.suppliers.push({id:'supplier',code:'S1',name:'真实供应商',type:'成衣加工',country:'CN',address:'上海',capabilities:'成衣加工',capacity:10,capacityUnit:'件',leadDays:3,status:'active',blockReason:'',contacts:[],fileIds:[],note:'',createdAt:f.c.now,updatedAt:f.c.now});
 const command={type:'fulfillment.procurement.save',payload:{orderId:'order',lineId:'line',kind:'processing',supplierId:'supplier',supplier:'真实供应商',description:'成衣加工',quantity:10,unit:'件',price:5,currency:'CNY',due:'2026-11-01',terms:'按合同',destination:'上海',note:'',fileIds:[]}} as const;
 const prepared=applyMistCommand(f.state,command as any,f.c);let state=prepared.state;const purchaseId=prepared.result.id!;
 const context={...f.c,authority:{...f.c.authority!,supplier:{'supplierCommitment.approvers.processing.garment':{version:1,userIds:['leader']}}}};
 expect(state.fulfillment.purchases[0].state).toBe('draft');
 expect(()=>applyMistCommand(state,{type:'fulfillment.procurement.submit',payload:{id:purchaseId}},context)).toThrow(/主单|批准/);
 expect(()=>applyMistCommand(state,{type:'fulfillment.procurement.decide',payload:{id:purchaseId,decision:'approved',note:'不应通过'}},context)).toThrow(/主单|批准/);
 expect(()=>applyMistCommand(state,{type:'fulfillment.procurement.send',payload:{id:purchaseId,at:f.c.now,evidence:'不得发送未批准合同',fileIds:[]}},context)).toThrow(/已批准/);
 expect(()=>applyMistCommand(state,{type:'order.handoff',payload:{orderId:'order'}},context)).toThrow(/主单|批准/);
 expect(state.fulfillment.purchases[0].state).toBe('draft');expect(state.productions).toHaveLength(0);
 state=applyMistCommand(state,{type:'order.governance.submit',payload:{orderId:'order'}},context).state;
 expect(()=>applyMistCommand(state,{type:'fulfillment.procurement.submit',payload:{id:purchaseId}},context)).toThrow(/主单|批准/);
 expect(state.fulfillment.purchases[0].state).toBe('draft');
 state=applyMistCommand(state,{type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'已核对原件'}},{...context,actorId:'leader'}).state;
 state=applyMistCommand(state,{type:'fulfillment.procurement.submit',payload:{id:purchaseId}},context).state;
 expect(state.fulfillment.purchases[0].state).toBe('pending');expect(state.receipts).toHaveLength(0);
});

it('requires approval before a looser pre-shipment payment condition becomes effective',()=>{
 const f=fixture();f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,preShipmentPercent:100}}});
 f.run({type:'order.governance.submit',payload:{orderId:'order'}});f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'按合同收齐尾款'}},{...f.c,actorId:'leader'});
 f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,preShipmentPercent:30},reason:'客户申请延后尾款'}});
 expect(assertOrderApproved(f.state,'order').governance!.contract.preShipmentPercent).toBe(100);
 f.run({type:'order.governance.submit',payload:{orderId:'order'}});
 expect(getOrderGovernanceReviews(f.state).at(-1)?.details).toContainEqual({label:'出运前累计收款',value:'30%'});
 f.run({type:'order.governance.decide',payload:{id:'order',decision:'rejected',note:'维持原合同'}},{...f.c,actorId:'leader'});
 expect(assertOrderApproved(f.state,'order').governance!.contract.preShipmentPercent).toBe(100);
});
it.each([-1,101,30.001,NaN])('rejects an invalid pre-shipment percentage %s',preShipmentPercent=>{const f=fixture();expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,preShipmentPercent}}})).toThrow();});

it.each(['TT','LC','OA'] as const)('shows cumulative pre-shipment cash only for the TT approval snapshot (%s)',paymentMethod=>{
 const f=fixture();f.order.governance.contract={...f.order.governance.contract,paymentMethod,depositPercent:0,preShipmentPercent:100,paymentNote:'按原合同付款'};f.run({type:'order.governance.submit',payload:{orderId:'order'}});const details=getOrderGovernanceReviews(f.state)[0].details;expect(details.some(row=>row.label==='出运前累计收款')).toBe(paymentMethod==='TT');expect(details.find(row=>row.label==='付款')?.value).toContain(paymentMethod);
});

it('allows optional size, tolerance and deposit percentages to remain unset at main-order submission',()=>{
 const f=fixture();const contract={...f.contract,quantityBasis:undefined,quantityBasisNote:undefined,overPercent:undefined,shortPercent:undefined,depositPercent:null,preShipmentPercent:0};
 f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:contract}});
 expect(()=>f.run({type:'order.governance.submit',payload:{orderId:'order'}})).not.toThrow();
});
it('requires an explicit T/T pre-shipment percentage before submission, accepts 0 and exempts L/C',()=>{
 const missing=fixture();missing.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...missing.contract,preShipmentPercent:null}}});
 expect(()=>missing.run({type:'order.governance.submit',payload:{orderId:'order'}})).toThrow(/提交审批前请补齐：.*出运前累计收款比例/);
 expect(missing.order.governance.status).toBe('draft');expect(missing.order.governance.rounds).toHaveLength(0);
 const zero=fixture();zero.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...zero.contract,depositPercent:0,preShipmentPercent:0}}});
 expect(()=>zero.run({type:'order.governance.submit',payload:{orderId:'order'}})).not.toThrow();expect(zero.order.governance.status).toBe('pending');
 const lc=fixture();lc.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...lc.contract,paymentMethod:'LC',depositPercent:0,preShipmentPercent:null,paymentNote:'即期信用证'}}});
 expect(()=>lc.run({type:'order.governance.submit',payload:{orderId:'order'}})).not.toThrow();expect(lc.order.governance.status).toBe('pending');
});
it('reports all missing commercial approval fields together without changing the draft',()=>{
 const f=fixture();f.order.governance.contract={...f.contract,poNumber:'',confirmationFileIds:[],incoterm:'',deliveryPlace:'',paymentNote:''};const before=structuredClone(f.state);
 let message='';try{f.run({type:'order.governance.submit',payload:{orderId:'order'}});}catch(e){message=(e as Error).message;}
 for(const field of ['PO','客户 PO 原件或已同步确认邮件','贸易术语','指定地点','付款条款'])expect(message).toContain(field);
 expect(f.state).toEqual(before);
});


describe('order line external English name',()=>{
 it('accepts nameEn on order creation and trims it',()=>{
  const f=fixture(),line=f.state.orderLines[0];
  const next=applyMistCommand(f.state,{type:'order.create',payload:{type:'garment',customerId:'customer',ownerId:'sales',season:'AW26',currency:'USD',due:'2026-12-01',lines:[{...line,nameEn:'  COTTON COAT  '}] }},f.c).state;
  expect(next.orderLines.at(-1)?.nameEn).toBe('COTTON COAT');
 });
 it.each(['  COTTON COAT  ',' '+ 'A'.repeat(200)+' ','   '])('normalizes optional nameEn in drafts: %s',nameEn=>{
  const f=fixture();f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,lines:[{...f.state.orderLines[0],nameEn}]}});
  expect(f.state.orderLines[0].nameEn).toBe(nameEn.trim()||undefined);
 });
 it.each(['A'.repeat(201),123,null])('rejects invalid English names: %s',nameEn=>{
  const f=fixture();expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,lines:[{...f.state.orderLines[0],nameEn:nameEn as string}]}})).toThrow('英文品名');
 });
 it('requires change approval for nameEn and can clear the approved value',()=>{
  const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'通过'}},{...f.c,actorId:'leader'});
  for(const nameEn of ['COTTON COAT','   ']){
   const before=f.state.orderLines[0].nameEn;
   f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,reason:'修订英文品名',lines:[{...f.state.orderLines[0],nameEn}]}});
   expect(f.state.orderLines[0].nameEn).toBe(before);
   f.run({type:'order.governance.submit',payload:{orderId:'order'}});
   expect(f.order.governance.rounds.at(-1)?.kind).toBe('change');
   const review=getOrderGovernanceReviews(f.state).at(-1)!;expect(review.details.some(item=>item.value.includes('英文品名 COTTON COAT'))).toBe(nameEn.trim()==='COTTON COAT');
   expect(f.state.orderLines[0].nameEn).toBe(before);
   f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'通过'}},{...f.c,actorId:'leader'});
   expect(f.state.orderLines[0].nameEn).toBe(nameEn.trim()||undefined);
   expect(f.order.governance.approvedSnapshot?.lines[0].nameEn).toBe(nameEn.trim()||undefined);
  }
 });
 it('detects nameEn tampering after submission',()=>{
  const f=fixture();f.run({type:'order.governance.submit',payload:{orderId:'order'}});f.state.orderLines[0].nameEn='FORGED';
  expect(()=>f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'通过'}},{...f.c,actorId:'leader'})).toThrow('快照不一致');
 });
});

describe('external order confirmation email evidence',()=>{
 function seedEmails(state:MistState){
  state.email.accounts.push(
   {id:'acct-real',address:'sales@company.com',displayName:'业务邮箱',kind:'personal',ownerId:'sales',memberIds:[],ownerName:'业务员',memberNames:[],aliases:[],signature:'',connection:'connected',lastSyncAt:'2026-10-13T07:00:00Z',failedFolders:[],example:false},
   {id:'acct-other',address:'other@company.com',displayName:'他人邮箱',kind:'personal',ownerId:'other-user',memberIds:[],ownerName:'其他同事',memberNames:[],aliases:[],signature:'',connection:'connected',lastSyncAt:'2026-10-13T07:00:00Z',failedFolders:[],example:false},
   {id:'acct-demo',address:'demo@example.com',displayName:'示例邮箱',kind:'shared',ownerName:'演示',memberNames:[],aliases:[],signature:'',connection:'example',lastSyncAt:null,failedFolders:[],example:true},
  );
  state.email.messages.push(
   {id:'mail-real-1',accountId:'acct-real',folder:'inbox',threadId:'t1',from:{name:'Alice Buyer',address:'alice@client.com'},to:[{name:'Sales',address:'sales@company.com'}],cc:[],subject:'Confirmed PO-001 AW26 Coat',body:'Please proceed with PO-001.',at:'2026-10-12T10:30:00Z',attachments:[],read:true,starred:false,important:false,category:{label:'客户',source:'rule',detail:''},extracted:[],links:[{kind:'customer',id:'customer'}],followUpTaskIds:[],submissions:[],example:false},
   {id:'mail-example-flag',accountId:'acct-real',folder:'inbox',threadId:'t2',from:{name:'Sample',address:'sample@example.com'},to:[],cc:[],subject:'Example PO',body:'Example',at:'2026-10-12T10:00:00Z',attachments:[],read:true,starred:false,important:false,category:{label:'示例',source:'rule',detail:''},extracted:[],links:[],followUpTaskIds:[],submissions:[],example:true},
   {id:'mail-demo-account',accountId:'acct-demo',folder:'inbox',threadId:'t3',from:{name:'Demo',address:'demo@example.com'},to:[],cc:[],subject:'Demo Account PO',body:'Demo',at:'2026-10-12T10:00:00Z',attachments:[],read:true,starred:false,important:false,category:{label:'示例',source:'rule',detail:''},extracted:[],links:[],followUpTaskIds:[],submissions:[],example:false},
   {id:'mail-private-other',accountId:'acct-other',folder:'inbox',threadId:'t4',from:{name:'Private',address:'priv@client.com'},to:[],cc:[],subject:'Private Mail',body:'Private',at:'2026-10-12T10:00:00Z',attachments:[],read:true,starred:false,important:false,category:{label:'客户',source:'rule',detail:''},extracted:[],links:[],followUpTaskIds:[],submissions:[],example:false},
  );
 }
 it('allows submitting and approving an external order with synced confirmation email only and includes summary in review details',()=>{
  const f=fixture();seedEmails(f.state);
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,confirmationFileIds:[],confirmationEmailIds:['mail-real-1','mail-real-1']}}});
  expect(f.order.governance.contract.confirmationEmailIds).toEqual(['mail-real-1']);
  f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  const review=getOrderGovernanceReviews(f.state)[0];
  expect(review.details).toContainEqual({label:'确认邮件',value:'Confirmed PO-001 AW26 Coat · Alice Buyer <alice@client.com> · 2026-10-12'});
  // Reviewer approves even though the mail lives in the requester's personal mailbox
  f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'已核对确认邮件'}},{...f.c,actorId:'leader'});
  expect(assertOrderApproved(f.state,'order').governance?.contract.confirmationEmailIds).toEqual(['mail-real-1']);
 });
 it('rejects example emails, demo-account emails, missing emails, private other-user emails and >20 linked emails',()=>{
  const f=fixture();seedEmails(f.state);
  expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,confirmationFileIds:[],confirmationEmailIds:['mail-example-flag']}}})).toThrow(/示例邮件/);
  expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,confirmationFileIds:[],confirmationEmailIds:['mail-demo-account']}}})).toThrow(/示例邮件/);
  expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,confirmationFileIds:[],confirmationEmailIds:['no-such-mail']}}})).toThrow(/不存在/);
  expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,confirmationFileIds:[],confirmationEmailIds:['mail-private-other']}}})).toThrow(/可见邮箱/);
  const tooMany=Array.from({length:21},(_,i)=>`m-${i}`);
  expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,confirmationEmailIds:tooMany}}})).toThrow(/20 封/);
 });
 it('masks invisible or missing confirmation email IDs in review details without leaking raw UUIDs',()=>{
  const f=fixture();seedEmails(f.state);
  const privateEmailId='9f2c8e1a-4b7d-4e3f-8c1a-222233334444';
  f.state.email.messages.push({...f.state.email.messages[0],id:privateEmailId,subject:'Secret Private Mail'});
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:{...f.contract,confirmationFileIds:[],confirmationEmailIds:[privateEmailId]}}});
  f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  const projected=structuredClone(f.state);
  projected.email.messages=projected.email.messages.filter(m=>m.id!==privateEmailId);
  const review=getOrderGovernanceReviews(projected)[0];
  expect(review.details).toContainEqual({label:'确认邮件',value:'已关联确认邮件（当前不可查看）'});
  expect(JSON.stringify(review.details)).not.toContain(privateEmailId);
 });
});

describe('Wave 27 Track 1: 订单改单/取消与活跃出运计划闭环',()=>{
 function approvedOrderWithPlan(){
  const f=fixture();
  f.order.ownerId='sales';
  f.state.orderLines.push({id:'line-2',orderId:'order',fulfillmentMode:'trims_cmt',cmtIncludedItems:[],name:'长裤',style:'B',img:'coat',qty:20,unit:'件',price:8,made:0,qc:0});
  f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'通过'}},{...f.c,actorId:'leader'});
  f.state.fulfillment.shippingPlans=[
   {id:'plan-1',code:'SPL-202610-001',customerId:'customer',customer:'客户',domain:'garment',targetDate:'2026-11-25',lines:[{orderId:'order',lineId:'line',quantity:6}],state:'planned',ownerId:'planner',ownerName:'排期员',createdAt:f.c.now,updatedAt:f.c.now},
  ];
  return f;
 }

 it('blocks physical deletion of a line in an active shippingPlan, and dispatches review/due tasks on qty decrease below shipped+planned or due change',()=>{
  const f=approvedOrderWithPlan();
  const leader={...f.c,actorId:'leader'};
  const keepLine2={id:'line-2',fulfillmentMode:'trims_cmt' as const,cmtIncludedItems:[],name:'长裤',style:'B',img:'coat' as const,qty:20,unit:'件',price:8};
  const line1=(qty:number)=>({id:'line',fulfillmentMode:'trims_cmt' as const,cmtIncludedItems:[],name:'外套',style:'A',img:'coat' as const,qty,unit:'件',price:10});

  // 1) 活跃出运计划拦截物理删行
  expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,reason:'删掉外套行',lines:[keepLine2]}})).toThrow(/出运计划 SPL-202610-001.*调整或取消出运计划/);

  // 2) 已排出运 2 + 活跃计划 6 = 8；减量到 7（>= floor 2 但 < 8）且改交期，批准后派发数量核对与交期核对待办
  f.state.fulfillment.shipments.push({id:'sh-1',code:'SH-1',customerId:'customer',customer:'客户',domain:'garment',consignee:'客户',mode:'sea',portOfLoading:'上海',portOfDischarge:'汉堡',incoterm:'FOB',plannedDate:'2026-11-20',booking:'',lines:[{lineId:'line',orderId:'order',quantity:2}],note:'',fileIds:[],state:'preparing',requestedBy:'单证',requesterId:'docs',createdAt:f.c.now} as never);
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,reason:'客户减量并延后交期',orderPatch:{due:'2026-12-20'},lines:[line1(7),keepLine2]}});
  f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  const review=getOrderGovernanceReviews(f.state).find(r=>r.status==='pending')!;
  expect(review.details.find(d=>d.label==='影响清单 · A · 外套')?.value).toContain('出运计划 SPL-202610-001');
  f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'同意减量延交'}},leader);

  const qtyTask=f.state.tasks.find(t=>t.kind==='order-change-review:order:shippingPlan:plan-1');
  expect(qtyTask).toMatchObject({target:{view:'shipments',id:'plan-1',section:'plans',orderLineId:'line'}});
  expect(qtyTask?.title).toContain('SPL-202610-001');
  expect(qtyTask?.title).toContain('8');
  expect(qtyTask?.assigneeIds).toEqual(expect.arrayContaining(['sales','planner']));

  const dueTask=f.state.tasks.find(t=>t.kind==='order-change-due:order:shippingPlan:plan-1');
  expect(dueTask).toMatchObject({target:{view:'shipments',id:'plan-1',section:'plans'}});
  expect(dueTask?.title).toContain('2026-12-01 → 2026-12-20');
  expect(dueTask?.title).toContain('SPL-202610-001');
  expect(f.state.fulfillment.shippingPlans![0].targetDate).toBe('2026-11-25');

  // 3) 计划取消且无其他履约事实时，允许删行
  f.state.fulfillment.shipments[0].state='cancelled';
  f.state.fulfillment.shippingPlans![0].state='cancelled';
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,reason:'计划已取消，删除外套行',lines:[keepLine2]}});
  expect(f.order.governance.changeDraft?.lines.map(l=>l.id)).toEqual(['line-2']);
 });

 it('auto-cancels single-order planned shippingPlans and dispatches review task for consolidated planned shippingPlans on cancel approval',()=>{
  const f=approvedOrderWithPlan();
  const leader={...f.c,actorId:'leader'};
  f.state.orders.push({...structuredClone(f.order),id:'order-other',code:'SO-2'});
  f.state.orderLines.push({id:'line-other',orderId:'order-other',fulfillmentMode:'trims_cmt',cmtIncludedItems:[],name:'衬衫',style:'C',img:'coat',qty:15,unit:'件',price:9,made:0,qc:0});
  f.state.fulfillment.shippingPlans!.push(
   {id:'plan-combo',code:'SPL-202610-002',customerId:'customer',customer:'客户',domain:'garment',targetDate:'2026-11-28',lines:[{orderId:'order',lineId:'line-2',quantity:5},{orderId:'order-other',lineId:'line-other',quantity:10}],state:'planned',ownerId:'planner',ownerName:'排期员',createdAt:f.c.now,updatedAt:f.c.now},
   {id:'plan-already-cancelled',code:'SPL-202610-003',customerId:'customer',customer:'客户',domain:'garment',targetDate:'2026-11-30',lines:[{orderId:'order',lineId:'line',quantity:2}],state:'cancelled',ownerId:'planner',ownerName:'排期员',createdAt:f.c.now,updatedAt:f.c.now},
  );

  // 退回取消申请时，不改动任何出运计划也不派待办
  f.run({type:'order.governance.requestCancel',payload:{orderId:'order',reason:'客户暂缓'}});
  const rejectId='order#cancel:'+f.order.governance.cancellation!.id;
  f.run({type:'order.governance.decide',payload:{id:rejectId,decision:'rejected',note:'继续执行'}},leader);
  expect(f.state.fulfillment.shippingPlans!.find(p=>p.id==='plan-1')?.state).toBe('planned');
  expect(f.state.fulfillment.shippingPlans!.find(p=>p.id==='plan-combo')?.state).toBe('planned');
  expect(f.state.tasks.some(t=>t.kind.startsWith('order-cancelled:order:shippingPlan:'))).toBe(false);

  // 批准整单取消：仅含本单的 plan-1 自动置为 cancelled，拼单 plan-combo 保留 planned 并派发核对调整待办
  f.run({type:'order.governance.requestCancel',payload:{orderId:'order',reason:'客户书面撤单'}});
  const approveId='order#cancel:'+f.order.governance.cancellation!.id;
  f.run({type:'order.governance.decide',payload:{id:approveId,decision:'approved',note:'同意整单取消'}},leader);

  expect(f.state.fulfillment.shippingPlans!.find(p=>p.id==='plan-1')?.state).toBe('cancelled');
  expect(f.state.events.some(e=>e.entityType==='shippingPlan'&&e.entityId==='plan-1'&&e.text.includes('自动取消出运计划 SPL-202610-001'))).toBe(true);
  expect(f.state.fulfillment.shippingPlans!.find(p=>p.id==='plan-combo')?.state).toBe('planned');
  expect(f.state.fulfillment.shippingPlans!.find(p=>p.id==='plan-already-cancelled')?.state).toBe('cancelled');

  const comboTask=f.state.tasks.find(t=>t.kind==='order-cancelled:order:shippingPlan:plan-combo');
  expect(comboTask).toMatchObject({target:{view:'shipments',id:'plan-combo',section:'plans'}});
  expect(comboTask?.title).toContain('SO-1');
  expect(comboTask?.title).toContain('SPL-202610-002');
  expect(comboTask?.assigneeIds).toEqual(expect.arrayContaining(['sales','planner']));
 });

 it('Wave 28: blocks closeLine and decideClosure approval when line is in an active planned shippingPlan, while allowing rejection and closure after removal/cancellation',()=>{
  const f=approvedOrderWithPlan();
  const leader={...f.c,actorId:'leader',actorName:'主管'};
  // 跨 PO 合并出运计划包含 line
  f.state.orders.push({...structuredClone(f.order),id:'order-2',code:'SO-2'});
  f.state.orderLines.push({id:'line-o2',orderId:'order-2',fulfillmentMode:'trims_cmt',cmtIncludedItems:[],name:'衬衫',style:'C',img:'coat',qty:15,unit:'件',price:9,made:0,qc:0});
  f.state.fulfillment.shippingPlans=[
   {id:'plan-combo',code:'SPL-202610-009',customerId:'customer',customer:'客户',domain:'garment',targetDate:'2026-11-28',lines:[{orderId:'order',lineId:'line',quantity:4},{orderId:'order-2',lineId:'line-o2',quantity:10}],state:'planned',ownerId:'planner',ownerName:'排期员',createdAt:f.c.now,updatedAt:f.c.now},
   {id:'plan-converted',code:'SPL-202610-008',customerId:'customer',customer:'客户',domain:'garment',targetDate:'2026-11-20',lines:[{orderId:'order',lineId:'line-2',quantity:20}],state:'converted',shipmentId:'sh-done',ownerId:'planner',ownerName:'排期员',createdAt:f.c.now,updatedAt:f.c.now},
  ];
  f.state.fulfillment.shipments.push({id:'sh-done',code:'SH-DONE',customerId:'customer',customer:'客户',domain:'garment',consignee:'客户',mode:'sea',portOfLoading:'上海',portOfDischarge:'汉堡',incoterm:'FOB',plannedDate:'2026-11-20',booking:'',lines:[{lineId:'line-2',orderId:'order',quantity:20}],note:'',fileIds:[],state:'departed',requestedBy:'单证',requesterId:'docs',createdAt:f.c.now} as never);

  // 1) closeLine 拦截处于活跃 planned 合并出运计划的 line
  expect(()=>f.run({type:'order.governance.closeLine',payload:{orderId:'order',lineId:'line',reason:'剩余尾数不再出运'}})).toThrow(/活跃出运计划（SPL-202610-009）.*移出或取消/);

  // 2) 不在活跃 planned 计划中（仅 converted 且正式出运已离港）的 line-2 可正常直接结案
  const closedLine2=f.run({type:'order.governance.closeLine',payload:{orderId:'order',lineId:'line-2',reason:'已按实离港结案'}});
  expect(closedLine2).toMatchObject({closure:'closed'});

  // 3) 先移出计划提交超范围结案审批（pending），再模拟历史数据/并发残留活跃 planned 计划 → 批准拦截、退回放行
  f.state.fulfillment.shippingPlans[0].lines=[{orderId:'order-2',lineId:'line-o2',quantity:10}];
  const submitted=f.run({type:'order.governance.closeLine',payload:{orderId:'order',lineId:'line',reason:'客户同意 0 发货结案'}});
  expect(submitted).toMatchObject({closure:'pending'});

  // 挂回活跃 planned 计划（模拟历史遗留待批单）
  f.state.fulfillment.shippingPlans[0].lines.push({orderId:'order',lineId:'line',quantity:4});
  expect(()=>f.run({type:'order.governance.decide',payload:{id:closureReviewEntity('order','line'),decision:'approved',note:'同意结案'}},leader)).toThrow(/活跃出运计划（SPL-202610-009）.*移出或取消/);
  expect((f.state.orderLines.find(l=>l.id==='line') as any).closure?.status).toBe('pending');

  // 取消该活跃出运计划后，再次批准成功
  f.state.fulfillment.shippingPlans[0].state='cancelled';
  const approved=f.run({type:'order.governance.decide',payload:{id:closureReviewEntity('order','line'),decision:'approved',note:'计划已取消，同意结案'}},leader);
  expect(approved).toMatchObject({closure:'closed'});

  // 4) 验证 pending 状态下有活跃 planned 计划时，审批人仍可选择退回（不被死锁）
  const lineO2Pending=f.state.orderLines.find(l=>l.id==='line-o2')!;
  f.state.orders.find(o=>o.id==='order-2')!.governance=structuredClone(f.order.governance);
  f.run({type:'order.governance.closeLine',payload:{orderId:'order-2',lineId:lineO2Pending.id,reason:'短装结案'}});
  f.state.fulfillment.shippingPlans.push({id:'plan-o2',code:'SPL-202610-010',customerId:'customer',customer:'客户',domain:'garment',targetDate:'2026-11-29',lines:[{orderId:'order-2',lineId:lineO2Pending.id,quantity:5}],state:'planned',ownerId:'planner',ownerName:'排期员',createdAt:f.c.now,updatedAt:f.c.now});
  expect(()=>f.run({type:'order.governance.decide',payload:{id:closureReviewEntity('order-2',lineO2Pending.id),decision:'approved',note:'同意'}},leader)).toThrow(/SPL-202610-010/);
  const rejected=f.run({type:'order.governance.decide',payload:{id:closureReviewEntity('order-2',lineO2Pending.id),decision:'rejected',note:'请先取消出运计划再申请'}},leader);
  expect(rejected).toMatchObject({closure:'rejected'});
 });
});

describe('Wave 80 Red Team B1: domestic orders lock currency to CNY in governance',()=>{
 it('rejects non-CNY currency in saveDraft, changeDraft, submit, and decide for domestic orders',()=>{
  const f=fixture();
  const leader={...f.c,actorId:'leader',actorName:'主管'};
  (f.order as any).tradeScope='domestic';
  f.order.currency='CNY';
  const domContract:OrderGovernanceInput={...f.contract,incoterm:'',deliveryPlace:'上海青浦仓'};
  f.order.governance=createOrderGovernance(f.c,domContract);

  // 1) saveDraft rejects explicit non-CNY currency (including lowercase)
  expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:domContract,orderPatch:{currency:'USD'}}})).toThrow('纯内销订单币种须为人民币（CNY）');
  expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:domContract,orderPatch:{currency:'eur'}}})).toThrow('纯内销订单币种须为人民币（CNY）');
  // saveDraft with valid CNY passes
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:domContract,orderPatch:{currency:'CNY'}}});

  // 2) submit rejects tampered non-CNY domestic order currency
  f.order.currency='USD';
  expect(()=>f.run({type:'order.governance.submit',payload:{orderId:'order'}})).toThrow('纯内销订单币种须为人民币（CNY）');
  // Also saveDraft without orderPatch.currency rejects merged non-CNY
  expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:domContract}})).toThrow('纯内销订单币种须为人民币（CNY）');

  // 3) restore CNY, submit and approve
  f.order.currency='CNY';
  f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'批准'}},leader);

  // 4) change draft rejects non-CNY currency
  expect(()=>f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:domContract,orderPatch:{currency:'USD'},reason:'变更币种'}})).toThrow('纯内销订单币种须为人民币（CNY）');
  // change draft with valid CNY passes
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:domContract,orderPatch:{currency:'CNY',season:'SS27'},reason:'调整季节'}});

  // 5) submit with valid CNY, then verify decide rejects tampered pending round snapshot with non-CNY
  f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  const g=f.order.governance!;
  g.rounds[g.rounds.length-1].snapshot.currency='USD';
  g.changeDraft!.orderPatch.currency='USD';
  expect(()=>f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'尝试批准外币内销'}},leader)).toThrow('纯内销订单币种须为人民币（CNY）');
 });

 it('W81-Fix-A: distinguishes change-approval task/event/notification text and preserves fulfillment order.state on change approval',()=>{
  const f=fixture();
  const leader={...f.c,actorId:'leader',actorName:'主管'};
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract}});
  f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  expect(f.state.tasks[0].title).toBe('跟进订单主单审批 '+f.order.code);
  f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'主单通过'}},leader);
  expect(f.order.state).toBe('已批准待履约');
  expect(f.state.events[0].text).toContain('订单审批通过：主单通过');
  expect(f.state.notifications[0].title).toContain('主单审批通过');

  // 模拟订单已进入履约阶段
  f.order.state='生产中';
  f.order.tone='accent';
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,orderPatch:{season:'SS27'},reason:'客户改季'}});
  f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  expect(f.state.tasks[0].title).toBe('跟进订单变更审批 '+f.order.code);

  // 退回变更
  f.run({type:'order.governance.decide',payload:{id:'order',decision:'rejected',note:'需补确认函'}},leader);
  expect(f.state.events[0].text).toContain('订单变更审批退回：需补确认函');
  expect(f.state.notifications[0].title).toContain('变更审批退回');
  expect(f.order.state).toBe('生产中');

  // 修订并重新提交后批准变更，不得将 order.state 覆盖回「已批准待履约」
  f.run({type:'order.governance.saveDraft',payload:{orderId:'order',input:f.contract,orderPatch:{season:'AW27'},reason:'附确认函'}});
  f.run({type:'order.governance.submit',payload:{orderId:'order'}});
  f.run({type:'order.governance.decide',payload:{id:'order',decision:'approved',note:'同意变更'}},leader);
  expect(f.state.events[0].text).toContain('订单变更审批通过：同意变更');
  expect(f.state.notifications[0].title).toContain('变更审批通过');
  expect(f.order.state).toBe('生产中');
  expect(f.order.tone).toBe('accent');
  expect(f.order.season).toBe('AW27');
 });
});

describe('order governance payload guards (W111)', () => {
  const badValues: unknown[] = [undefined, null, [], 'bad'];
  it('rejects non-record payload and non-record saveDraft input without mutating state', () => {
    const f = fixture();
    delete f.order.governance;
    const before = structuredClone(f.state);
    for (const payload of badValues) {
      try {
        applyOrderGovernanceCommand(f.state, { type: 'order.governance.decide', payload } as unknown as OrderGovernanceCommand, f.c);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(f.state).toEqual(before);
    }
    for (const input of badValues) {
      try {
        applyOrderGovernanceCommand(f.state, { type: 'order.governance.saveDraft', payload: { orderId: 'order', input } } as unknown as OrderGovernanceCommand, f.c);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(f.state).toEqual(before);
    }
  });

  it('rejects non-record saveDraft orderPatch without mutating state (W112)', () => {
    const f = fixture();
    delete f.order.governance;
    const before = structuredClone(f.state);
    for (const orderPatch of ['x', 123, true, false, null, []]) {
      try {
        applyOrderGovernanceCommand(
          f.state,
          { type: 'order.governance.saveDraft', payload: { orderId: 'order', input: f.contract, orderPatch } } as unknown as OrderGovernanceCommand,
          f.c,
        );
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
        expect((err as MistCommandError).message).toBe('订单修改资料格式无效');
      }
      expect(f.state).toEqual(before);
    }
  });
});

describe('Wave 167 P1-2 & P2-9: over-ship fixed-point bounds, composite review IDs, and reviewAmount errors', () => {
  it('validates over-ship quantity with 4-decimal fixed-point BigInt <= 999999999 before comparing with limit', () => {
    const f = fixture();
    const leader = { ...f.c, actorId: 'leader', actorName: '主管' };
    f.order.governance = createOrderGovernance(f.c, { ...f.contract, overPercent: 3 });
    f.run({ type: 'order.governance.saveDraft', payload: { orderId: 'order', input: { ...f.contract, overPercent: 3 } } });
    f.run({ type: 'order.governance.submit', payload: { orderId: 'order' } });
    f.run({ type: 'order.governance.decide', payload: { id: 'order', decision: 'approved', note: '通过' } }, leader);
    // limit.limit = 10 * 1.03 = 10.3
    const before = structuredClone(f.state);
    for (const badQty of [10.30001, 1e9, 999999999.0001, 1000000000, 0, -5, NaN, Infinity]) {
      expect(() =>
        f.run({ type: 'order.governance.requestOverShip', payload: { orderId: 'order', lineId: 'line', quantity: badQty, reason: '超量申请' } }),
      ).toThrow(MistCommandError);
      expect(f.state).toEqual(before);
    }
    const ok = f.run({ type: 'order.governance.requestOverShip', payload: { orderId: 'order', lineId: 'line', quantity: 10.3001, reason: '最小步长超量' } });
    expect(ok.reviewId).toBeTruthy();
    const req = (f.state.orderLines[0] as any).overShips[0];
    expect(req).toMatchObject({ quantity: 10.3001, max: 10.3, excess: 0.0001 });
  });

  it('uses lastIndexOf for composite review entity IDs containing delimiters and rejects empty halves', () => {
    const f = fixture();
    const leader = { ...f.c, actorId: 'leader', actorName: '主管' };
    f.order.id = 'ord#close:1#overship:2#cancel:3';
    f.state.orderLines[0].orderId = f.order.id;
    f.run({ type: 'order.governance.saveDraft', payload: { orderId: f.order.id, input: { ...f.contract, shortPercent: 0 } } });
    f.run({ type: 'order.governance.submit', payload: { orderId: f.order.id } });
    f.run({ type: 'order.governance.decide', payload: { id: f.order.id, decision: 'approved', note: '通过' } }, leader);
    f.run({ type: 'order.governance.closeLine', payload: { orderId: f.order.id, lineId: 'line', reason: '短装结案' } });
    expect(() =>
      f.run({ type: 'order.governance.decide', payload: { id: '#close:line', decision: 'approved', note: '无效ID' } }, leader),
    ).toThrow('结案审批标识无效');
    expect(() =>
      f.run({ type: 'order.governance.decide', payload: { id: `${f.order.id}#close:`, decision: 'approved', note: '无效ID' } }, leader),
    ).toThrow('结案审批标识无效');
    const closed = f.run({ type: 'order.governance.decide', payload: { id: closureReviewEntity(f.order.id, 'line'), decision: 'approved', note: '同意' } }, leader);
    expect(closed).toMatchObject({ orderId: f.order.id, lineId: 'line', closure: 'closed' });
  });

  it('reviewAmount catches only MistCommandError and rethrows unexpected exceptions', () => {
    const f = fixture();
    f.run({ type: 'order.governance.submit', payload: { orderId: 'order' } });
    const round = f.order.governance!.rounds[0];
    // MistCommandError case (invalid line price precision) -> fallback string
    round.snapshot.lines[0].price = 1.2345;
    expect(getOrderGovernanceReviews(f.state)[0].details.find(d => d.label === '合同金额')?.value).toBe('金额待核对');
    // Unexpected TypeError / Error -> must propagate, not be swallowed
    Object.defineProperty(round.snapshot.lines[0], 'qty', {
      get() { throw new Error('unexpected boom'); },
      enumerable: true,
      configurable: true,
    });
    expect(() => getOrderGovernanceReviews(f.state)).toThrow('unexpected boom');
  });

  it('W167 Red Team #1: rejects reserved review delimiters in saveDraft line.id and resolves legacy dirty line IDs by known orderId prefix', () => {
    const f = fixture();
    const baseLine = { ...f.state.orderLines[0] };
    const before = structuredClone(f.state);
    for (const badId of ['line#close:1', 'line#overship:2', 'line#cancel:3']) {
      expect(() =>
        f.run({ type: 'order.governance.saveDraft', payload: { orderId: 'order', input: f.contract, lines: [{ ...baseLine, id: badId }] } }),
      ).toThrow('条目ID不能包含审批保留分隔符');
      expect(f.state).toEqual(before);
    }
    // Valid IDs with '#' or ':' alone remain allowed.
    expect(() =>
      f.run({ type: 'order.governance.saveDraft', payload: { orderId: 'order', input: f.contract, lines: [{ ...baseLine, id: 'line#1:a' }] } }),
    ).not.toThrow();

    // Legacy dirty line.id containing a delimiter must not self-lock during closure decide.
    const legacy = fixture();
    const leader = { ...legacy.c, actorId: 'leader', actorName: '主管' };
    legacy.state.orderLines[0].id = 'legacy#close:99';
    legacy.order.governance = createOrderGovernance(legacy.c, { ...legacy.contract, shortPercent: 0 });
    legacy.run({ type: 'order.governance.submit', payload: { orderId: 'order' } });
    legacy.run({ type: 'order.governance.decide', payload: { id: 'order', decision: 'approved', note: '通过' } }, leader);
    legacy.run({ type: 'order.governance.closeLine', payload: { orderId: 'order', lineId: 'legacy#close:99', reason: '历史脏ID结案' } });
    const decided = legacy.run({ type: 'order.governance.decide', payload: { id: closureReviewEntity('order', 'legacy#close:99'), decision: 'approved', note: '同意' } }, leader);
    expect(decided).toMatchObject({ orderId: 'order', lineId: 'legacy#close:99', closure: 'closed' });
  });
});

describe('W177 internalSupply.markupPercent write-side governance guards', () => {
  function internalFixture() {
    let n = 0;
    const members = [
      { id: 'fabric-sales', name: '面料业务', active: true, groups: ['fabric' as const] },
      { id: 'garment-recv', name: '成衣接收', active: true, groups: ['garment' as const] },
      { id: 'finance-user', name: '财务', active: true, groups: ['fabric' as const] },
      { id: 'leader', name: '审批主管', active: true, groups: ['fabric' as const, 'garment' as const] },
    ];
    const baseAuthority = { supplier: {}, orderReviewerIds: { garment: ['leader'], fabric: ['leader'] } };
    const salesCtx: MistContext = {
      id: () => `w177-${++n}`,
      now: '2026-10-20T08:00:00Z',
      actorName: '面料业务',
      actorId: 'fabric-sales',
      members,
      authority: baseAuthority,
      can: scope => scope === 'orders:read' || scope === 'orders:write',
    };
    const financeCtx: MistContext = {
      ...salesCtx,
      actorName: '财务',
      actorId: 'finance-user',
      can: scope => scope === 'orders:read' || scope === 'orders:write' || scope === 'sensitive:profit',
    };
    const leaderCtx: MistContext = {
      ...salesCtx,
      actorName: '审批主管',
      actorId: 'leader',
      can: scope => scope === 'orders:read' || scope === 'orders:write' || scope === 'sensitive:profit',
    };
    const state = createMistState(salesCtx, 'empty');
    const baseContract: OrderGovernanceInput = {
      kind: 'internal',
      poNumber: '',
      confirmationFileIds: [],
      internalPurpose: '成衣大货备料',
      receiver: '成衣 / 成衣接收',
      paymentMethod: 'OTHER',
      depositPercent: 0,
      paymentNote: '内部结算',
      incoterm: 'EXW',
      deliveryPlace: '仓库',
      internalSupply: { group: 'garment', receiverId: 'garment-recv', markupPercent: 12.5 },
    };
    const order = {
      id: 'fab-order',
      code: 'SO-F-W177',
      type: 'fabric' as const,
      customerId: '',
      customer: '成衣 / 成衣接收',
      season: 'AW27',
      lines: 1,
      qty: 100,
      amount: 2000,
      currency: 'CNY',
      due: '2026-12-01',
      progress: 0,
      state: '订单草稿',
      tone: 'neutral' as const,
      owner: '面料业务',
      ownerId: 'fabric-sales',
      img: 'fabric' as const,
      checklist: [],
      handoffAt: null,
      createdAt: salesCtx.now,
      updatedAt: salesCtx.now,
      governance: createOrderGovernance(financeCtx, baseContract),
    };
    state.orders.push(order);
    state.orderLines.push({
      id: 'fab-line',
      orderId: order.id,
      name: '精纺面料',
      style: 'FAB-1',
      img: 'clay',
      qty: 100,
      unit: '米',
      price: 20,
      made: 0,
      qc: 0,
    });
    const run = (command: OrderGovernanceCommand, actor = salesCtx) => applyOrderGovernanceCommand(state, command, actor);
    const strippedContract = (overrides: Partial<OrderGovernanceInput> = {}): OrderGovernanceInput => {
      const copy = structuredClone(order.governance!.contract);
      if (copy.internalSupply) delete copy.internalSupply.markupPercent;
      return { ...copy, ...overrides };
    };
    return { state, order, baseContract, salesCtx, financeCtx, leaderCtx, run, strippedContract };
  }

  it('rejects order.create / createOrderGovernance with explicit markupPercent when lacking sensitive:profit (403)', () => {
    const f = internalFixture();
    for (const badMarkup of [0, 12.5, null]) {
      expect(() =>
        createOrderGovernance(f.salesCtx, {
          ...f.baseContract,
          internalSupply: { group: 'garment', receiverId: 'garment-recv', markupPercent: badMarkup as any },
        }),
      ).toThrowError(expect.objectContaining({ code: 'FORBIDDEN', status: 403 }));
    }
    expect(() =>
      createOrderGovernance(f.salesCtx, {
        ...f.baseContract,
        internalSupply: { group: 'garment', receiverId: 'garment-recv' },
      }),
    ).not.toThrow();
    expect(
      createOrderGovernance(f.financeCtx, f.baseContract).contract.internalSupply?.markupPercent,
    ).toBe(12.5);
  });

  it('preserves markupPercent when unauthorized user edits draft, rejected, and approved->changeDraft orders without sending markupPercent', () => {
    const f = internalFixture();
    // 1) Draft edit omitting markupPercent preserves 12.5
    f.run({
      type: 'order.governance.saveDraft',
      payload: {
        orderId: 'fab-order',
        input: f.strippedContract({ internalPurpose: '修订用途' }),
        orderPatch: { due: '2026-12-10' },
        lines: [{ ...f.state.orderLines[0], qty: 120 }],
      },
    }, f.salesCtx);
    expect(f.order.governance!.contract.internalSupply?.markupPercent).toBe(12.5);
    expect(f.order.governance!.contract.internalPurpose).toBe('修订用途');
    expect(f.state.orderLines[0].qty).toBe(120);

    // 2) Rejected edit omitting markupPercent preserves 12.5
    f.run({ type: 'order.governance.submit', payload: { orderId: 'fab-order' } }, f.salesCtx);
    f.run({ type: 'order.governance.decide', payload: { id: 'fab-order', decision: 'rejected', note: '补充数量' } }, f.leaderCtx);
    expect(f.order.governance!.status).toBe('rejected');
    f.run({
      type: 'order.governance.saveDraft',
      payload: {
        orderId: 'fab-order',
        input: f.strippedContract({ internalPurpose: '退回后重填' }),
        lines: [{ ...f.state.orderLines[0], qty: 130 }],
      },
    }, f.salesCtx);
    expect(f.order.governance!.contract.internalSupply?.markupPercent).toBe(12.5);

    // 3) Submit & approve preserves 12.5
    f.run({ type: 'order.governance.submit', payload: { orderId: 'fab-order' } }, f.salesCtx);
    f.run({ type: 'order.governance.decide', payload: { id: 'fab-order', decision: 'approved', note: '通过' } }, f.leaderCtx);
    expect(f.order.governance!.contract.internalSupply?.markupPercent).toBe(12.5);
    expect(f.order.governance!.approvedSnapshot!.contract.internalSupply?.markupPercent).toBe(12.5);

    // 4) Approved -> changeDraft by unauthorized user omitting markupPercent preserves 12.5 through submit & approve
    f.run({
      type: 'order.governance.saveDraft',
      payload: {
        orderId: 'fab-order',
        input: f.strippedContract(),
        orderPatch: { due: '2026-12-20' },
        lines: [{ ...f.state.orderLines[0], qty: 140 }],
        reason: '调整交期与数量',
      },
    }, f.salesCtx);
    expect(f.order.governance!.changeDraft!.contract.internalSupply?.markupPercent).toBe(12.5);
    f.run({ type: 'order.governance.submit', payload: { orderId: 'fab-order' } }, f.salesCtx);
    f.run({ type: 'order.governance.decide', payload: { id: 'fab-order', decision: 'approved', note: '同意变更' } }, f.leaderCtx);
    expect(f.order.governance!.contract.internalSupply?.markupPercent).toBe(12.5);
    expect(f.order.governance!.approvedSnapshot!.contract.internalSupply?.markupPercent).toBe(12.5);
    expect(f.state.orderLines[0].qty).toBe(140);
  });

  it('preserves finance-edited or finance-cleared changeDraft markupPercent when unauthorized user later edits qty', () => {
    const f = internalFixture();
    f.run({ type: 'order.governance.submit', payload: { orderId: 'fab-order' } }, f.salesCtx);
    f.run({ type: 'order.governance.decide', payload: { id: 'fab-order', decision: 'approved', note: '通过' } }, f.leaderCtx);

    // Finance sets changeDraft markupPercent 12.5 -> 18
    f.run({
      type: 'order.governance.saveDraft',
      payload: {
        orderId: 'fab-order',
        input: { ...f.order.governance!.contract, internalSupply: { group: 'garment', receiverId: 'garment-recv', markupPercent: 18 } },
        reason: '调整内部加成',
      },
    }, f.financeCtx);
    expect(f.order.governance!.changeDraft!.contract.internalSupply?.markupPercent).toBe(18);
    // Unauthorized sales updates qty omitting markupPercent -> keeps 18 (not reverted to 12.5!)
    f.run({
      type: 'order.governance.saveDraft',
      payload: {
        orderId: 'fab-order',
        input: f.strippedContract(),
        lines: [{ ...f.state.orderLines[0], qty: 110 }],
        reason: '微调数量',
      },
    }, f.salesCtx);
    expect(f.order.governance!.changeDraft!.contract.internalSupply?.markupPercent).toBe(18);

    // Finance clears markupPercent in changeDraft
    f.run({
      type: 'order.governance.saveDraft',
      payload: {
        orderId: 'fab-order',
        input: { ...f.order.governance!.changeDraft!.contract, internalSupply: { group: 'garment', receiverId: 'garment-recv' } },
        reason: '改为按成本价',
      },
    }, f.financeCtx);
    expect(f.order.governance!.changeDraft!.contract.internalSupply?.markupPercent).toBeUndefined();
    // Unauthorized sales updates qty omitting markupPercent -> keeps undefined (does not resurrect 12.5!)
    f.run({
      type: 'order.governance.saveDraft',
      payload: {
        orderId: 'fab-order',
        input: f.strippedContract(),
        lines: [{ ...f.state.orderLines[0], qty: 115 }],
        reason: '再微调数量',
      },
    }, f.salesCtx);
    expect(f.order.governance!.changeDraft!.contract.internalSupply?.markupPercent).toBeUndefined();
  });

  it('rejects explicit markupPercent writes/clears or dropping internalSupply with configured markup by unauthorized user (403)', () => {
    const f = internalFixture();
    const before = structuredClone(f.state);
    for (const attempted of [0, 12.5, 25, null]) {
      expect(() =>
        f.run({
          type: 'order.governance.saveDraft',
          payload: {
            orderId: 'fab-order',
            input: { ...f.strippedContract(), internalSupply: { group: 'garment', receiverId: 'garment-recv', markupPercent: attempted as any } },
          },
        }, f.salesCtx),
      ).toThrowError(expect.objectContaining({ code: 'FORBIDDEN', status: 403 }));
    }
    // Switching to external / removing internalSupply when markupPercent is configured must also be rejected
    expect(() =>
      f.run({
        type: 'order.governance.saveDraft',
        payload: {
          orderId: 'fab-order',
          input: { ...f.strippedContract(), kind: 'external', internalSupply: undefined },
        },
      }, f.salesCtx),
    ).toThrowError(expect.objectContaining({ code: 'FORBIDDEN', status: 403 }));
    expect(f.state).toEqual(before);
  });

  it('rejects falsy/non-record internalSupply (false, "", 0, []) on draft, rejected, approved->changeDraft and normalize', () => {
    const f = internalFixture();
    const invalidValues: unknown[] = [false, '', 0, []];

    // 1) Draft state with configured markupPercent -> 403 FORBIDDEN, state untouched
    const draftBefore = structuredClone(f.state);
    for (const badSupply of invalidValues) {
      expect(() =>
        f.run({
          type: 'order.governance.saveDraft',
          payload: {
            orderId: 'fab-order',
            input: { ...f.strippedContract(), internalSupply: badSupply as any },
          },
        }, f.salesCtx),
      ).toThrowError(expect.objectContaining({ code: 'FORBIDDEN', status: 403 }));
      expect(f.state).toEqual(draftBefore);
    }

    // 2) Rejected state with configured markupPercent -> 403 FORBIDDEN, state untouched
    f.run({ type: 'order.governance.submit', payload: { orderId: 'fab-order' } }, f.salesCtx);
    f.run({ type: 'order.governance.decide', payload: { id: 'fab-order', decision: 'rejected', note: '退回核对' } }, f.leaderCtx);
    const rejectedBefore = structuredClone(f.state);
    for (const badSupply of invalidValues) {
      expect(() =>
        f.run({
          type: 'order.governance.saveDraft',
          payload: {
            orderId: 'fab-order',
            input: { ...f.strippedContract(), internalSupply: badSupply as any },
          },
        }, f.salesCtx),
      ).toThrowError(expect.objectContaining({ code: 'FORBIDDEN', status: 403 }));
      expect(f.state).toEqual(rejectedBefore);
    }

    // 3) Approved state -> changeDraft with configured markupPercent -> 403 FORBIDDEN, state untouched
    f.run({
      type: 'order.governance.saveDraft',
      payload: { orderId: 'fab-order', input: f.strippedContract({ internalPurpose: '重新提交' }) },
    }, f.salesCtx);
    f.run({ type: 'order.governance.submit', payload: { orderId: 'fab-order' } }, f.salesCtx);
    f.run({ type: 'order.governance.decide', payload: { id: 'fab-order', decision: 'approved', note: '通过' } }, f.leaderCtx);
    const approvedBefore = structuredClone(f.state);
    for (const badSupply of invalidValues) {
      expect(() =>
        f.run({
          type: 'order.governance.saveDraft',
          payload: {
            orderId: 'fab-order',
            input: { ...f.strippedContract(), internalSupply: badSupply as any },
            reason: '试图抹除',
          },
        }, f.salesCtx),
      ).toThrowError(expect.objectContaining({ code: 'FORBIDDEN', status: 403 }));
      expect(f.state).toEqual(approvedBefore);
    }

    // 4) Even with sensitive:profit (or createOrderGovernance), non-record internalSupply fails VALIDATION
    for (const badSupply of invalidValues) {
      expect(() =>
        createOrderGovernance(f.financeCtx, { ...f.baseContract, internalSupply: badSupply as any }),
      ).toThrowError(expect.objectContaining({ code: 'VALIDATION' }));
    }
  });
});

describe('Wave 6 P1-9: 退关重放行阻断整单取消 & closeLine / decideOverShip 并发状态复核', () => {
  it('退关后重新放行（带 withdraw 历史且当前 status=cleared）的报关单仍阻断整单取消', async () => {
    const { orderCancelBlockers } = await import('./mistOrderGovernance');
    const f = fixture();
    f.state.fulfillment = {
      ...(f.state.fulfillment || {}),
      shipments: [{ id: 'shp-c1', code: 'SHP-C1', state: 'preparing', lines: [{ orderId: 'order', lineId: 'line', quantity: 10 }] }],
      customs: [{
        id: 'cus-c1',
        code: 'CUS-C1',
        shipmentId: 'shp-c1',
        status: 'cleared',
        amendments: [{ id: 'am-1', kind: 'withdraw', reason: '曾退关更正', at: f.c.now, actor: '后勤' }],
      }],
    } as any;
    const blockers = orderCancelBlockers(f.state, f.order);
    expect(blockers.some(b => b.includes('CUS-C1'))).toBe(true);

    // 若仍处于退关后的草稿状态 (status='draft') 则不阻断
    (f.state.fulfillment as any).customs[0].status = 'draft';
    expect(orderCancelBlockers(f.state, f.order).some(b => b.includes('CUS-C1'))).toBe(false);
  });

  it('closeLine 存在待批超装时拦截；decideOverShip 通过前复核条目未结案、无待批变更且数量未变', async () => {
    const { overShipReviewEntity } = await import('./mistOrderGovernance');
    const f = fixture();
    f.run({ type: 'order.governance.submit', payload: { orderId: 'order' } });
    f.run({ type: 'order.governance.decide', payload: { id: 'order', decision: 'approved', note: '批准主单' } }, { ...f.c, actorId: 'leader' });

    // 提交超量出运申请（待批）
    const overRes = f.run({ type: 'order.governance.requestOverShip', payload: { orderId: 'order', lineId: 'line', quantity: 15, reason: '客户追加' } });
    const reqId = String(overRes.reviewId).replace(/^order-overship:/, '');

    // 1) 存在待批超装时禁止 closeLine
    expect(() => f.run({ type: 'order.governance.closeLine', payload: { orderId: 'order', lineId: 'line', reason: '提前结案' } })).toThrow(/待审批的超量出运申请/);

    // 2) 若订单条目数量在超装申请后被变更，decideOverShip 批准时必须拒绝（CONFLICT）
    const prevQty = f.state.orderLines[0].qty;
    f.state.orderLines[0].qty = 12;
    expect(() => f.run(
      { type: 'order.governance.decide', payload: { id: overShipReviewEntity('order', reqId), decision: 'approved', note: '批准超装' } },
      { ...f.c, actorId: 'leader' },
    )).toThrow(/数量在超量申请后已变更/);
    f.state.orderLines[0].qty = prevQty;

    // 3) 若期间订单有待审批变更，decideOverShip 批准时必须拒绝
    f.order.governance.changeDraft = { contract: f.contract, orderPatch: { season: 'AW26', currency: 'USD', due: '2026-12-05' }, lines: [], reason: '改交期', status: 'pending' };
    expect(() => f.run(
      { type: 'order.governance.decide', payload: { id: overShipReviewEntity('order', reqId), decision: 'approved', note: '批准超装' } },
      { ...f.c, actorId: 'leader' },
    )).toThrow(/待审批的变更/);
    delete f.order.governance.changeDraft;

    // 4) 若条目已被结案，decideOverShip 批准时必须拒绝
    (f.state.orderLines[0] as any).closure = { id: 'cl-1', status: 'closed', quantity: 10, ordered: 10 };
    expect(() => f.run(
      { type: 'order.governance.decide', payload: { id: overShipReviewEntity('order', reqId), decision: 'approved', note: '批准超装' } },
      { ...f.c, actorId: 'leader' },
    )).toThrow(/结案/);
    delete (f.state.orderLines[0] as any).closure;

    // 5) 恢复一致后批准通过
    f.run(
      { type: 'order.governance.decide', payload: { id: overShipReviewEntity('order', reqId), decision: 'approved', note: '核对一致通过' } },
      { ...f.c, actorId: 'leader' },
    );
    expect((f.state.orderLines[0] as any).overShips[0].status).toBe('approved');
  });
});
