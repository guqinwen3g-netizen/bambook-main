import {shippingSampleSourceSnapshot} from './mistShipmentSampleCustody';
import { fixture as professionalFixture } from '../mist/__tests__/professionalFulfillment';
import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from './mistWorkspace';
import { canEscalateReview, resolveReviewQueueRole } from './mistReview';
import { MistCommandError } from './mistWorkspacePure';
import { createFulfillmentState, applyFulfillmentCommand, fulfillmentBranchCode, fulfillmentCommandPermission, fulfillmentSourceLabel, fulfillmentSourceObjectTitle, getFulfillmentReviews, fulfillmentPositions, assertProductionTransition, type FulfillmentCommand, type FulfillmentPurchase } from './mistFulfillment';
import { openReturnCharges } from './mistReturnCharges';
import { applyPlatformCommand } from './mistPlatform';

function setup(){let serial=0;const ctx:MistContext={id:()=>`id-${++serial}`,now:'2026-10-13T10:00:00Z',actorName:'业务员',actorId:'business',can:scope=>scope==='products:write'||scope==='sample:room:write',members:[{id:'business',name:'业务员',active:true,groups:['fabric','garment']}],authority:{supplier:{'supplierCommitment.approvers.purchase.garment':{version:3,userIds:['reviewer']},'supplierCommitment.approvers.processing.garment':{version:4,userIds:['reviewer']}}}};let root=createMistState(ctx,'empty');root.fulfillment=createFulfillmentState(ctx,root);root.customers.push({id:'customer',name:'真实客户',code:'C1',country:'',city:'',industry:'',owner:'业务员',ownerId:'business',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:''});root=applyMistCommand(root,{type:'order.create',payload:{type:'garment',customerId:'customer',season:'AW',currency:'USD',due:'2026-12-01',ownerId:'business',lines:[{fulfillmentMode:'trims_cmt',cmtIncludedItems:[],name:'衬衫',style:'SH1',img:'coat',qty:10,unit:'件',price:12}] }},ctx).state;root.orders[0].handoffAt=ctx.now;root.files.push({id:'contract-file',name:'contract.pdf',mimeType:'application/pdf',size:10,storageKey:'workspace/contract',createdAt:ctx.now});root=applyMistCommand(root,{type:'order.governance.saveDraft',payload:{orderId:root.orders[0].id,input:{kind:'external',poNumber:'TEST-PO',confirmationFileIds:['contract-file'],internalPurpose:'',receiver:'',quantityBasis:'total',quantityBasisNote:'客户按条目总量核验',paymentMethod:'TT',depositPercent:0,preShipmentPercent:0,paymentNote:'无定金要求',incoterm:'FOB',deliveryPlace:'上海'}}},ctx).state;const orderCtx={...ctx,authority:{...ctx.authority,orderReviewerIds:{garment:['reviewer'],fabric:['reviewer']}}};root=applyMistCommand(root,{type:'order.governance.submit',payload:{orderId:root.orders[0].id}},orderCtx).state;root=applyMistCommand(root,{type:'order.governance.decide',payload:{id:root.orders[0].id,decision:'approved',note:'核对主单'}},{...orderCtx,actorId:'reviewer'}).state;root.market.suppliers.push({id:'supplier',code:'SUP1',name:'真实供应商',type:'工厂',country:'',address:'上海',capabilities:'缝制',capacity:20,capacityUnit:'件',leadDays:5,status:'active',blockReason:'',contacts:[],fileIds:[],note:'',createdAt:ctx.now,updatedAt:ctx.now});const run=(command:FulfillmentCommand,actor=ctx)=>{const next=structuredClone(root);const result=applyFulfillmentCommand(next,command,actor);root=next;return result;};return{ctx,run,get root(){return root;},set root(value:MistState){root=value;}};}
function purchase(f:ReturnType<typeof setup>,kind:FulfillmentPurchase['kind']='material'){const o=f.root.orders[0],line=f.root.orderLines[0];const id=f.run({type:'fulfillment.procurement.save',payload:{orderId:o.id,lineId:line.id,kind,...(kind==='material'?{materialKind:'trims' as const}:{}),supplierId:'supplier',supplier:'伪造名称应被覆盖',description:'真实采购',quantity:10,unit:'件',price:2,currency:'USD',due:'2026-11-01',terms:'月结',destination:'上海仓',note:'',fileIds:[]}}).id!;return id;}
function approve(f:ReturnType<typeof setup>,id:string){f.run({type:'fulfillment.procurement.submit',payload:{id}});f.run({type:'fulfillment.procurement.decide',payload:{id,decision:'approved',note:'已核对'}},{...f.ctx,actorId:'reviewer',actorName:'批准人'});f.run({type:'fulfillment.procurement.send',payload:{id,at:f.ctx.now,evidence:'批准合同已线下发出',fileIds:[]}});f.run({type:'fulfillment.procurement.confirm',payload:{id,at:f.ctx.now,confirmedDue:f.root.fulfillment.purchases.find(p=>p.id===id)!.due,evidence:'供应商已书面确认',fileIds:[]}});const branch=f.root.productions.find(p=>p.sourcePurchaseId===id);if(branch)prepareBranch(f,branch.id);}
function terms(f:ReturnType<typeof setup>,partialAllowed=true){f.run({type:'fulfillment.shipments.sourceTerms',payload:{orderId:f.root.orders[0].id,consignee:'合同收货人',partialAllowed,mode:'sea',confirmedAt:'2026-10-12',evidence:'客户签订合同'}});}
function approveSample(f:ReturnType<typeof setup>,productionId:string,role:'pp'|'shipping',shipmentId?:string){const branch=f.root.productions.find(p=>p.id===productionId)!;const source={kind:'orderLine' as const,orderId:branch.orderId,lineId:branch.lineId,productionId};const sampleId=f.run({type:'fulfillment.samples.create',payload:{name:'实际样品',category:'成衣',form:'实物',quantity:1,unit:'件',size:'M',color:'蓝',location:'样品室',source,role,shipmentId,note:'',fileIds:[]}}).id!;if(role==='shipping')f.run({type:'fulfillment.samples.shippingBasis',payload:{id:sampleId,kind:'independent',sourceSnapshot:shippingSampleSourceSnapshot(f.root,f.root.fulfillment.samples.find(s=>s.id===sampleId)!),independentSource:'Factory supplied a separate QA specimen, held outside commercial goods',evidence:'Separate physical fixture specimen checked',fileIds:[]}});const task=f.run({type:'fulfillment.qc.request',payload:{source,sampleId,kind:'sample',domain:'garment',factory:'工厂',location:'现场',contact:'',due:'2026-10-13'}}).id!;f.run({type:'fulfillment.qc.claim',payload:{id:task,domain:'garment'}});f.run({type:'fulfillment.qc.report',payload:{id:task,domain:'garment',result:'pass',report:'SAMPLE',opinion:'实物已核对',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'实际抽检'}],fileIds:[],reviewedAt:f.ctx.now}});f.run({type:'fulfillment.qc.confirm',payload:{id:task,result:'approved',note:'需求方确认'}});f.run({type:'fulfillment.qc.continue',payload:{id:task,note:'业务核对后继续'}});return task;}
function prepareBranch(f:ReturnType<typeof setup>,productionId:string){if(f.root.fulfillment.productionFacts.find(x=>x.productionId===productionId)?.release)return;const branch=f.root.productions.find(p=>p.id===productionId)!,wasDone=branch.col==='done';f.run({type:'fulfillment.production.plan',payload:{productionId,sizes:[{size:'M',quantity:branch.qty}]}});approveSample(f,productionId,'pp');f.run({type:'fulfillment.production.release',payload:{productionId,note:'已核对全部开产条件'}});if(wasDone)f.run({type:'fulfillment.production.complete',payload:{productionId,quantity:branch.qty,sizeQuantities:[{size:'M',quantity:branch.qty}],date:'2026-10-13',evidence:'明确最终点数',fileIds:[]}});}
function shipment(f:ReturnType<typeof setup>,quantity=10){if(!f.root.productions.length){const order=f.root.orders[0],line=f.root.orderLines[0];f.root.productions.push({id:'ready-fixture',code:'PROD-READY',orderId:order.id,lineId:line.id,order:order.code,name:line.name,factory:'已确认工厂',qty:10,due:'2026-11-01',pct:100,img:'coat',col:'done'});}let branch=f.root.productions[0];prepareBranch(f,branch.id);branch=f.root.productions[0];if(!f.root.fulfillment.productionFacts.find(x=>x.productionId===branch.id)?.completion&&(branch.col==='done'||branch.sourcePurchaseId&&f.root.fulfillment.purchases.find(p=>p.id===branch.sourcePurchaseId)!.received>=10)){f.run({type:'fulfillment.production.complete',payload:{productionId:branch.id,quantity:10,sizeQuantities:[{size:'M',quantity:10}],date:'2026-10-13',evidence:'最终点数',fileIds:[]}});}const id=f.run({type:'fulfillment.shipments.save',payload:{consignee:'合同收货人',mode:'sea',portOfLoading:'上海',portOfDischarge:'伦敦',incoterm:'FOB',plannedDate:'2026-11-01',booking:'',lines:[{orderId:f.root.orders[0].id,lineId:f.root.orderLines[0].id,quantity,factoryConfirmedAt:'2026-10-12'}],note:'',fileIds:[]}}).id!;approveSample(f,branch.id,'shipping',id);return id;}

function document(f:ReturnType<typeof setup>,shipmentId:string,type:'CI'|'PL') {if(!f.root.files.some(file=>file.id==='official-file'))f.root.files.push({id:'official-file',name:'official.pdf',mimeType:'application/pdf',size:10,storageKey:'workspace/official-file',createdAt:f.ctx.now});return f.run({type:'fulfillment.documents.save',payload:{shipmentId,orderId:type==='CI'?f.root.orders[0].id:'',type,number:type+'-1',title:type,dueDate:type==='CI'?'2026-12-01':'',content:'实际已核对单据内容',fileIds:['official-file']}}).id!;}

describe('Mist actual fulfillment chain',()=>{
 it('creates empty domain state and no fabricated origins',()=>{const f=setup();expect(f.root.fulfillment.samples).toEqual([]);expect(f.root.fulfillment.shipments).toEqual([]);expect(f.root.fulfillment.stock).toEqual([]);});
 it('requires a real active supplier and does not trust client supplier names',()=>{const f=setup();const id=purchase(f);expect(f.root.fulfillment.purchases.find(p=>p.id===id)?.supplier).toBe('真实供应商');f.root.market.suppliers[0].status='blocked';expect(()=>purchase(f)).toThrow('停用');});
 it('freezes real eligible reviewers and rejects an unlisted owner',()=>{const f=setup(),id=purchase(f);f.run({type:'fulfillment.procurement.submit',payload:{id}});const task=getFulfillmentReviews(f.root)[0];expect(task.reviewerIds).toEqual(['reviewer']);expect(task.requesterId).toBe('business');expect(task.details.some(d=>d.value==='真实供应商')).toBe(true);expect(()=>f.run({type:'fulfillment.procurement.decide',payload:{id,decision:'approved',note:'我是owner'}})).toThrow('名单');expect(f.root.fulfillment.purchases[0].state).toBe('pending');});
 it('fails closed when approvers are missing or later revoked',()=>{const f=setup(),id=purchase(f);expect(()=>f.run({type:'fulfillment.procurement.submit',payload:{id}},{...f.ctx,authority:{supplier:{}}})).toThrow('尚未配置');f.run({type:'fulfillment.procurement.submit',payload:{id}});expect(()=>f.run({type:'fulfillment.procurement.decide',payload:{id,decision:'approved',note:'同意'}},{...f.ctx,actorId:'reviewer',authority:{supplier:{}}})).toThrow('名单');});
 it('shows submitted procurement requirements to the reviewer without replacing them with later live text',()=>{const f=setup(),id=purchase(f),p=f.root.fulfillment.purchases.find(item=>item.id===id)!;p.note='主料内供，加工含辅料与包装；先核对产前样。';f.run({type:'fulfillment.procurement.submit',payload:{id}});const snapshot=structuredClone(p.revisionHistory);expect(getFulfillmentReviews(f.root)[0].details).toContainEqual({label:'规格与交付要求',value:p.note});p.note='后续未提交的改动';expect(getFulfillmentReviews(f.root)[0].details).toContainEqual({label:'规格与交付要求',value:'主料内供，加工含辅料与包装；先核对产前样。'});expect(p.revisionHistory).toEqual(snapshot);});
 it('does not add an empty requirements placeholder to procurement reviews',()=>{const f=setup(),id=purchase(f);f.run({type:'fulfillment.procurement.submit',payload:{id}});expect(getFulfillmentReviews(f.root)[0].details.some(row=>row.label==='规格与交付要求')).toBe(false);});
 it('editing a rejected purchase clears its submitted revision',()=>{const f=setup(),id=purchase(f);f.run({type:'fulfillment.procurement.submit',payload:{id}});f.run({type:'fulfillment.procurement.decide',payload:{id,decision:'rejected',note:'修改交期'}},{...f.ctx,actorId:'reviewer'});const p=f.root.fulfillment.purchases[0];f.run({type:'fulfillment.procurement.save',payload:{...p,due:'2026-11-02'}});expect(getFulfillmentReviews(f.root)).toHaveLength(0);expect(f.root.fulfillment.purchases[0].decision).toBeUndefined();});
 it('approved warehouse receipt creates one actual source lot; over-receipt stays a visible fact',()=>{const f=setup(),id=purchase(f);expect(()=>f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:2,rejected:0,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'收货单',fileIds:[]}})).toThrow('已批准');approve(f,id);f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:11,rejected:1,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'实际点数11',fileIds:[]}});expect(f.root.fulfillment.stock[0].available).toBe(11);expect(f.root.fulfillment.purchases[0].quantity).toBe(10);expect(f.root.fulfillment.purchases[0].received).toBe(11);});
 it('warehouse receipt records warehouse, dye lot and roll list; partial moves keep the rest in place',()=>{const f=setup(),id=purchase(f);approve(f,id);f.root.fulfillment.warehouses.push({id:'w',code:'SH',name:'上海仓',address:'',active:true} as any);const base={id,quantity:10,rejected:0,destination:'warehouse' as const,location:'A-1',date:'2026-10-13',evidence:'实际点数',fileIds:[]};expect(()=>f.run({type:'fulfillment.procurement.receive',payload:{...base,warehouseId:'w',rolls:[{roll:'R1',quantity:4},{roll:'R2',quantity:4}]}})).toThrow('码单合计');expect(()=>f.run({type:'fulfillment.procurement.receive',payload:{...base,warehouseId:'nope'}})).toThrow('启用中的仓库');f.run({type:'fulfillment.procurement.receive',payload:{...base,warehouseId:'w',dyeLot:'D1',shade:'藏青',rolls:[{roll:'R1',quantity:6},{roll:'R2',quantity:4}]}});const stock=f.root.fulfillment.stock[0];expect(stock).toMatchObject({warehouseId:'w',dyeLot:'D1',shade:'藏青',rolls:[{roll:'R1',quantity:6},{roll:'R2',quantity:4}]});f.run({type:'fulfillment.inventory.move',payload:{id:stock.id,kind:'move',quantity:3,location:'B-2',person:'仓管',note:'理货'}});expect(fulfillmentPositions(f.root.fulfillment.stock[0])).toEqual([{location:'A-1',available:7},{location:'B-2',available:3}]);expect(()=>f.run({type:'fulfillment.inventory.move',payload:{id:stock.id,kind:'move',quantity:1,sourceLocation:'B-2',location:'B-2',person:'仓管',note:'理货'}})).toThrow('相同');});
 it('carries the receipt on-site contact into the incoming inspection task it opens',()=>{const f=setup(),o=f.root.orders[0],line=f.root.orderLines[0];const id=f.run({type:'fulfillment.procurement.save',payload:{orderId:o.id,lineId:line.id,kind:'material',materialKind:'trims',iqcRequired:true,supplierId:'supplier',supplier:'伪造名称应被覆盖',description:'真实采购',quantity:10,unit:'件',price:2,currency:'USD',due:'2026-11-01',terms:'月结',destination:'上海仓',note:'',fileIds:[]}}).id!;approve(f,id);f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:4,rejected:0,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'收货单',fileIds:[],contact:'  仓库王班长  '}});expect(f.root.fulfillment.qcTasks.find(t=>t.kind==='incoming')?.contact).toBe('仓库王班长');f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:4,rejected:0,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'收货单',fileIds:[]}});expect(f.root.fulfillment.qcTasks.filter(t=>t.kind==='incoming').map(t=>t.contact)).toEqual(['仓库王班长','']);});
 it('rejected goods returned to supplier: replace / no-replace is recorded per receipt, capped by rejected quantity, and reversible',()=>{const f=setup(),id=purchase(f);approve(f,id);const rid=f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:8,rejected:3,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'收货单',fileIds:[]}}).id;const ret=(quantity:number,disposition:any='replace',date='2026-10-13')=>f.run({type:'fulfillment.procurement.return',payload:{receiptId:rid,quantity,disposition,date,evidence:'退货单 RT-1'}});expect(()=>ret(4)).toThrow('尚可登记退换 3');expect(()=>ret(1,'x')).toThrow('补发');expect(()=>ret(1,'replace','2026-10-12')).toThrow('早于收货');const a=ret(2).id;ret(1,'noReplace');const receipt=f.root.fulfillment.receipts.find((r:any)=>r.id===rid)!;expect(receipt.returns!.map(r=>[r.quantity,r.disposition])).toEqual([[2,'replace'],[1,'noReplace']]);expect(()=>ret(0.5)).toThrow('尚可登记退换 0');f.run({type:'fulfillment.procurement.return.reverse',payload:{receiptId:rid,returnId:a,reason:'数量录错'}});expect(()=>f.run({type:'fulfillment.procurement.return.reverse',payload:{receiptId:rid,returnId:a,reason:'再冲'}})).toThrow('已冲回');expect(ret(2).id).toBeTruthy();expect(f.root.fulfillment.stock[0].quantity).toBe(8);});
 it('keeps routine release and delivery progress out of the production risk field',()=>{const f=setup(),id=purchase(f,'processing');f.run({type:'fulfillment.procurement.submit',payload:{id}});f.run({type:'fulfillment.procurement.decide',payload:{id,decision:'approved',note:'已核对'}},{...f.ctx,actorId:'reviewer'});expect(f.root.productions[0].risk).toBe('');});
 it('does not overwrite a genuine production risk when processing goods are delivered',()=>{const f=setup(),id=purchase(f,'processing');approve(f,id);const branch=f.root.productions[0];branch.risk='工厂设备检修，交期可能延后';f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:4,rejected:0,destination:'supplier',location:'加工厂',date:'2026-10-13',evidence:'加工回交凭据',fileIds:[]}});expect(branch.risk).toBe('工厂设备检修，交期可能延后');});
 it('direct delivery does not fabricate warehouse inventory, while garment CMT warehouse receipt creates finished stock',()=>{const f=setup(),id=purchase(f,'processing');approve(f,id);f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:4,rejected:0,destination:'supplier',location:'加工厂',date:'2026-10-13',evidence:'加工回交凭据',fileIds:[]}});expect(f.root.fulfillment.stock).toHaveLength(0);f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:1,rejected:0,destination:'warehouse',location:'成品仓',date:'2026-10-13',evidence:'CMT成品入仓',fileIds:[]}});expect(f.root.fulfillment.stock).toHaveLength(1);expect(f.root.fulfillment.stock[0]).toMatchObject({quantity:1,available:0,locked:1,pendingBranchQc:true,location:'成品仓'});});
 it.each(['processing','finished'] as const)('garment %s procurement follows the permitted service boundary',kind=>{const f=setup();if(kind==='finished'){expect(()=>purchase(f,kind)).toThrow('仅全包条目可采购成衣成品');expect(f.root.productions).toHaveLength(0);return;}const id=purchase(f,kind);approve(f,id);expect(f.root.productions).toHaveLength(1);expect(f.root.productions[0].sourcePurchaseId).toBe(id);expect(f.root.productions[0].factory).toBe('真实供应商');expect(f.root.productions[0].pct).toBe(0);expect(f.root.productions[0].col).not.toBe('done');expect(()=>f.run({type:'fulfillment.procurement.decide',payload:{id,decision:'approved',note:'重复审批'}},{...f.ctx,actorId:'reviewer'})).toThrow('待审批');expect(f.root.productions).toHaveLength(1);f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:4,rejected:0,destination:'supplier',location:'真实交付地',date:'2026-10-13',evidence:'实际交付4',fileIds:[]}});expect(f.root.productions[0].pct).toBe(40);expect(f.root.productions[0].col).toBe('qc');expect(f.root.productions[0].risk).toBe('');});
 it('does not ship the unreceived balance of a partially delivered purchase',()=>{const f=setup(),id=purchase(f,'processing');approve(f,id);f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:4,rejected:0,destination:'supplier',location:'工厂',date:'2026-10-13',evidence:'实际到货4',fileIds:[]}});terms(f);expect(()=>shipment(f,5)).toThrow('最终完工数量');const productionId=f.root.productions[0].id;f.run({type:'fulfillment.production.complete',payload:{productionId,quantity:4,sizeQuantities:[{size:'M',quantity:4}],date:'2026-10-13',evidence:'已确认本批最终4件',fileIds:[]}});f.run({type:'fulfillment.production.acceptCompletion',payload:{productionId,note:'客户接受短产4件作为最终交付'}});expect(shipment(f,4)).toBeTruthy();expect(()=>shipment(f,1)).toThrow('实际交付数量');});
 it('inventory issue / partial return conserves the original source lot',()=>{const f=setup(),id=purchase(f);approve(f,id);const processingId=purchase(f,'processing');approve(f,processingId);const targetProductionId=f.root.productions.find(p=>p.sourcePurchaseId===processingId)!.id;f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:10,rejected:0,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'已清点',fileIds:[]}});const stock=f.root.fulfillment.stock[0],issue=f.run({type:'fulfillment.inventory.move',payload:{id:stock.id,kind:'issue',targetProductionId,quantity:6,person:'工厂',location:'工厂',note:'领料'}}).id!;f.run({type:'fulfillment.inventory.move',payload:{id:stock.id,kind:'return',quantity:2,person:'工厂',location:'上海仓',note:'退回',issueId:issue}});expect(f.root.fulfillment.stock[0].available).toBe(6);expect(()=>f.run({type:'fulfillment.inventory.move',payload:{id:stock.id,kind:'return',quantity:5,person:'工厂',location:'上海仓',note:'超退',issueId:issue}})).toThrow('未还量');expect(f.root.fulfillment.stock[0].available).toBe(6);});
 it('garment samples are individual and loans can only return against their own history',()=>{const f=setup();const sample=f.run({type:'fulfillment.samples.create',payload:{name:'客户来样',category:'成衣',form:'参考样',quantity:1,unit:'件',location:'A',size:'M',color:'蓝',source:{kind:'manual',description:'客户交付'},fileIds:[],note:''}}).id!;expect(()=>f.run({type:'fulfillment.samples.create',payload:{name:'两件',category:'成衣',form:'参考样',quantity:2,unit:'件',location:'',size:'M',color:'',source:{kind:'manual',description:'客户'},fileIds:[],note:''}})).toThrow('逐码');const loan=f.run({type:'fulfillment.samples.move',payload:{id:sample,kind:'lend',quantity:1,person:'业务同事',location:'外借',note:''}}).id!;expect(f.root.fulfillment.samples[0].available).toBe(0);f.run({type:'fulfillment.samples.move',payload:{id:sample,kind:'return',quantity:1,person:'',location:'A',note:'',loanId:loan}});expect(f.root.fulfillment.samples[0].available).toBe(1);expect(()=>f.run({type:'fulfillment.samples.move',payload:{id:sample,kind:'return',quantity:1,person:'',location:'A',note:'',loanId:loan}})).toThrow('未还量');});
 it('requires source shipping terms and forbids split shipments when the contract forbids them',()=>{const f=setup();expect(()=>shipment(f)).toThrow('合同收货方');terms(f,false);expect(()=>shipment(f,5)).toThrow('禁止分批');expect(shipment(f,10)).toBeTruthy();});
 it('counts all effective shipment reservations and releases a cancelled request',()=>{const f=setup();terms(f);const id=shipment(f,6);expect(()=>shipment(f,5)).toThrow('预留');f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'BK-1',plannedDate:'2026-11-10',note:'已订舱'}});expect(()=>f.run({type:'fulfillment.shipments.cancel',payload:{id,reason:'客户取消本次'}})).toThrow('已有订舱号 BK-1，请后勤在运输安排中清空订舱号');f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'',plannedDate:'2026-11-10',note:'订舱已取消'}});f.run({type:'fulfillment.shipments.cancel',payload:{id,reason:'客户取消本次'}});expect(shipment(f,10)).toBeTruthy();});
 it('packing must conserve each exact line quantity without partial mutation',()=>{const f=setup();terms(f);const id=shipment(f);const lineId=f.root.orderLines[0].id;expect(()=>f.run({type:'fulfillment.shipments.pack',payload:{id,lines:[{lineId,carton:'1',quantity:9,netWeight:1,grossWeight:2,volume:1,note:''}]}})).toThrow('必须等于');expect(f.root.fulfillment.packing).toEqual([]);f.run({type:'fulfillment.shipments.pack',payload:{id,lines:[{lineId,carton:'1',quantity:4,netWeight:1,grossWeight:2,volume:1,note:''},{lineId,carton:'2',quantity:6,netWeight:1,grossWeight:2,volume:1,note:''}]}});expect(f.root.fulfillment.packing.reduce((n,p)=>n+p.quantity,0)).toBe(10);});
 it('keeps separate production branches inside one shipment and each carton allocation',()=>{const f=setup();terms(f,false);const order=f.root.orders[0],line=f.root.orderLines[0];for(const [id,quantity] of [['a',4],['b',6]] as const)f.root.productions.push({id,code:id,orderId:order.id,lineId:line.id,order:order.code,name:line.name,factory:'工厂'+id,qty:quantity,due:'2026-11-01',pct:100,img:'coat',col:'done'});prepareBranch(f,'a');prepareBranch(f,'b');const payload={consignee:'合同收货人',mode:'sea' as const,portOfLoading:'上海',portOfDischarge:'伦敦',incoterm:'FOB',plannedDate:'',booking:'',note:'',fileIds:[],lines:[{orderId:order.id,lineId:line.id,productionId:'a',quantity:4,factoryConfirmedAt:'2026-10-12'},{orderId:order.id,lineId:line.id,productionId:'b',quantity:6,factoryConfirmedAt:'2026-10-12'}]};const id=f.run({type:'fulfillment.shipments.save',payload}).id!;expect(()=>f.run({type:'fulfillment.shipments.pack',payload:{id,lines:[{lineId:line.id,carton:'1',quantity:10,netWeight:1,grossWeight:2,volume:1,note:''}]}})).toThrow('准确条目与生产分支');f.run({type:'fulfillment.shipments.pack',payload:{id,lines:[{lineId:line.id,productionId:'a',carton:'1',quantity:4,netWeight:1,grossWeight:2,volume:1,note:''},{lineId:line.id,productionId:'b',carton:'2',quantity:6,netWeight:1,grossWeight:2,volume:1,note:''}]}});expect(f.root.fulfillment.packing.map(p=>p.productionId)).toEqual(['a','b']);});
 it('cannot substitute a plan or a draft document for actual departure',()=>{const f=setup();terms(f);const id=shipment(f);expect(()=>f.run({type:'fulfillment.shipments.ready',payload:{id}})).toThrow('QC');expect(()=>f.run({type:'fulfillment.shipments.depart',payload:{id,at:f.ctx.now,evidence:'计划离港',fileIds:[]}})).toThrow('单据准备');expect(f.root.fulfillment.shipments[0].state).toBe('preparing');});
 it('source QC cannot be fabricated and inspector identity comes from context',()=>{const f=setup();terms(f);shipment(f);const sample=f.root.fulfillment.samples[0],id=f.root.fulfillment.qcTasks.find(t=>t.sampleId===sample.id)!.id;const qc={...f.ctx,actorName:'专业QC',actorId:'qc'};f.root.fulfillment.qcTasks.find(t=>t.id===id)!.assigneeId='qc';f.run({type:'fulfillment.qc.report',payload:{id,domain:'garment',result:'conditional',report:'QC-1',opinion:'测量偏差由QC保留意见',measurements:[{point:'胸围',standard:100,actual:110,tolerance:1}],fileIds:[],reviewedAt:f.ctx.now}},qc);expect(f.root.fulfillment.qcReports.at(-1)!.result).toBe('conditional');expect(f.root.fulfillment.qcReports.at(-1)!.reviewer).toBe('专业QC');expect(f.root.notifications[0].recipientIds).toEqual(['business']);expect(f.root.fulfillment.qcTasks.find(t=>t.id===id)!.businessConfirmation).toBeUndefined();f.run({type:'fulfillment.qc.confirm',payload:{id,result:'approved',note:'客户书面接受有保留意见'}});expect(f.root.fulfillment.qcTasks.find(t=>t.id===id)!.businessConfirmation?.result).toBe('approved');});
 it('a production hold blocks progress and completion until resumed with a reason',()=>{const f=setup();terms(f);const order=f.root.orders[0],line=f.root.orderLines[0];f.root.productions.push({id:'hold',code:'PROD-HOLD',orderId:order.id,lineId:line.id,order:order.code,name:line.name,factory:'已确认工厂',qty:10,due:'2026-11-01',pct:10,img:'coat',col:'cut'});
  expect(()=>f.run({type:'fulfillment.production.hold',payload:{productionId:'hold',category:'material',reason:'面料未到'}})).toThrow('尚未放行');
  prepareBranch(f,'hold');
  expect(()=>f.run({type:'fulfillment.production.hold',payload:{productionId:'hold',category:'material',reason:''}})).toThrow('暂停原因');
  f.run({type:'fulfillment.production.hold',payload:{productionId:'hold',category:'material',reason:'面料未到'}});
  const branch=()=>f.root.productions.find(p=>p.id==='hold')!,fact=()=>f.root.fulfillment.productionFacts.find(x=>x.productionId==='hold')!;
  expect(branch().risk).toBe('异常暂停（缺料 / 物料问题）：面料未到');
  expect(()=>assertProductionTransition(f.root,branch(),'sew',50)).toThrow('异常暂停');
  expect(()=>f.run({type:'fulfillment.production.complete',payload:{productionId:'hold',quantity:10,sizeQuantities:[{size:'M',quantity:10}],date:'2026-10-13',evidence:'点数',fileIds:[]}})).toThrow('异常暂停');
  expect(()=>f.run({type:'fulfillment.production.hold',payload:{productionId:'hold',category:'other',reason:'再停'}})).toThrow('暂停中');
  expect(()=>f.run({type:'fulfillment.production.resume',payload:{productionId:'hold',note:''}})).toThrow('恢复依据');
  f.run({type:'fulfillment.production.resume',payload:{productionId:'hold',note:'面料已到仓'}});
  expect(fact().hold).toBeUndefined();expect(fact().holdLog).toEqual([expect.objectContaining({category:'material',reason:'面料未到',resumeNote:'面料已到仓'})]);expect(branch().risk).toBe('');
  expect(()=>assertProductionTransition(f.root,branch(),'sew',50)).not.toThrow();});
 it('QC transfer and reschedule are reasoned, limited to the current QC and audited',()=>{const f=setup();terms(f);shipment(f);const id=f.root.fulfillment.qcTasks[0].id,task=()=>f.root.fulfillment.qcTasks.find(t=>t.id===id)!;const members=[{id:'business',name:'业务员',active:true,groups:['garment' as const]},{id:'qc',name:'专业QC',active:true,groups:['garment' as const]},{id:'qc2',name:'接手QC',active:true,groups:['garment' as const]},{id:'gone',name:'离职QC',active:false,groups:['garment' as const]}];const qc={...f.ctx,actorName:'专业QC',actorId:'qc',members,authority:{...f.ctx.authority!,qcAssigneeIds:{garment:['qc','qc2'],fabric:[]}}},other={...f.ctx,actorName:'接手QC',actorId:'qc2',members};
  Object.assign(task(),{assignee:'专业QC',assigneeId:'qc',state:'working'});
  const before=structuredClone(f.root);expect(()=>f.run({type:'fulfillment.qc.transfer',payload:{id,domain:'garment',assigneeId:'business',reason:'交接'}},qc)).toThrow('接收人不具备成衣QC权限');expect(f.root).toEqual(before);
  expect(()=>f.run({type:'fulfillment.qc.transfer',payload:{id,domain:'garment',assigneeId:'qc2',reason:'交接'}},{...qc,authority:{supplier:{}}})).toThrow('无法核对接收QC权限');expect(f.root).toEqual(before);
  expect(()=>f.run({type:'fulfillment.qc.transfer',payload:{id,domain:'garment',assigneeId:'qc2',reason:'交接'}},{...qc,authority:{supplier:{},qcAssigneeIds:{garment:[],fabric:['qc2']}}})).toThrow('接收人不具备成衣QC权限');expect(f.root).toEqual(before);
  expect(()=>f.run({type:'fulfillment.qc.transfer',payload:{id,domain:'garment',assigneeId:'qc2',reason:''}},qc)).toThrow('转交原因');
  expect(()=>f.run({type:'fulfillment.qc.transfer',payload:{id,domain:'garment',assigneeId:'gone',reason:'出差'}},qc)).toThrow('停用');
  expect(()=>f.run({type:'fulfillment.qc.transfer',payload:{id,domain:'garment',assigneeId:'qc2',reason:'出差'}},other)).toThrow('只有当前QC');
  expect(()=>f.run({type:'fulfillment.qc.reschedule',payload:{id,domain:'garment',due:'2026-10-01',reason:'工厂延期'}},qc)).toThrow('不能早于今天');
  f.run({type:'fulfillment.qc.reschedule',payload:{id,domain:'garment',due:'2026-10-20',reason:'工厂延期'}},qc);expect(task().due).toBe('2026-10-20');
  f.run({type:'fulfillment.qc.transfer',payload:{id,domain:'garment',assigneeId:'qc2',reason:'出差'}},qc);expect(task()).toMatchObject({assignee:'接手QC',assigneeId:'qc2'});expect(f.root.notifications[0].recipientIds).toEqual(['qc2']);
  expect(f.root.events.some(e=>e.entityId===id&&e.text==='QC转交：专业QC→接手QC（出差）')).toBe(true);expect(f.root.events.some(e=>e.entityId===id&&e.text.startsWith('QC改期：')&&e.text.endsWith('→2026-10-20（工厂延期）'))).toBe(true);
  expect(()=>f.run({type:'fulfillment.qc.reschedule',payload:{id,domain:'garment',due:'2026-10-21',reason:'再延'}},qc)).toThrow('只有当前QC');});
 it('repeat passed rechecks cannot bypass the explicit business resume after NOK',()=>{const f=setup();terms(f);shipment(f);const branch=f.root.productions[0];const id=f.run({type:'fulfillment.qc.request',payload:{source:{kind:'orderLine',orderId:branch.orderId,lineId:branch.lineId,productionId:branch.id},domain:'garment',kind:'production',factory:'工厂',location:'现场',contact:'',due:'2026-10-13'}}).id!;f.run({type:'fulfillment.qc.claim',payload:{id,domain:'garment'}});for(const result of ['reject','pass','pass'] as const)f.run({type:'fulfillment.qc.report',payload:{id,domain:'garment',result,report:'QC',opinion:'实际复验',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'实际抽检'}],fileIds:[],reviewedAt:f.ctx.now}});expect(f.root.fulfillment.qcTasks.find(t=>t.id===id)!.state).toBe('awaiting_business');f.run({type:'fulfillment.qc.continue',payload:{id,note:'工厂整改已确认'}});expect(f.root.fulfillment.qcTasks.find(t=>t.id===id)!.state).toBe('reported');expect(f.root.fulfillment.qcReports.filter(r=>r.taskId===id)).toHaveLength(3);});
 it('CI requires its exact shipment order, real file and contract due date',()=>{const f=setup();terms(f);const shipmentId=shipment(f);const id=f.run({type:'fulfillment.documents.save',payload:{shipmentId,orderId:f.root.orders[0].id,type:'CI',number:'CI-1',title:'商业发票',dueDate:'2026-12-01',content:'已核对正文',fileIds:[]}}).id!;expect(()=>f.run({type:'fulfillment.documents.issue',payload:{id}})).toThrow('正式单据文件');expect(f.root.invoices).toHaveLength(0);f.root.files.push({id:'file',name:'CI.pdf',mimeType:'application/pdf',size:100,storageKey:'workspace/file',createdAt:f.ctx.now});const d=f.root.fulfillment.documents[0];f.run({type:'fulfillment.documents.save',payload:{...d,fileIds:['file']}});f.run({type:'fulfillment.documents.issue',payload:{id}});expect(f.root.invoices[0].due).toBe('2026-12-01');expect(f.root.invoices[0].amount).toBe(120);expect(()=>f.run({type:'fulfillment.documents.issue',payload:{id}})).toThrow('仅草稿');});
 it('CI checks all invoice sources, including the platform invoice module',()=>{const f=setup();terms(f);const shipmentId=shipment(f);const draft=applyPlatformCommand(f.root,{type:'platform.invoice.save',payload:{orderId:f.root.orders[0].id,due:'2026-12-01',amount:120,note:'独立发票模块'}},f.ctx).id!;applyPlatformCommand(f.root,{type:'platform.invoice.issue',payload:{id:draft}},f.ctx);const id=document(f,shipmentId,'CI');expect(()=>f.run({type:'fulfillment.documents.issue',payload:{id}})).toThrow('尚未开票额度');expect(f.root.invoices).toHaveLength(1);expect(f.root.fulfillment.documents[0].status).toBe('draft');});
 it('an order-line sample report cannot replace a production branch QC report',()=>{const f=setup();terms(f);const shipmentId=shipment(f);expect(()=>f.run({type:'fulfillment.shipments.ready',payload:{id:shipmentId}})).toThrow('生产QC报告');});
 it('rejects unknown production quantity at creation even when a production QC report passed',()=>{const f=setup();terms(f);const order=f.root.orders[0],line=f.root.orderLines[0];f.root.productions.push({id:'incomplete',code:'P-10PCT',orderId:order.id,lineId:line.id,order:order.code,name:line.name,factory:'工厂',qty:10,due:'2026-11-01',pct:10,img:'coat',col:'qc'});prepareBranch(f,'incomplete');const task=f.run({type:'fulfillment.qc.request',payload:{source:{kind:'orderLine',orderId:order.id,lineId:line.id,productionId:'incomplete'},domain:'garment',kind:'production',factory:'工厂',location:'现场',contact:'',due:'2026-10-13'}}).id!;f.run({type:'fulfillment.qc.claim',payload:{id:task,domain:'garment'}});f.run({type:'fulfillment.qc.report',payload:{id:task,domain:'garment',result:'pass',report:'QC',opinion:'本次阶段抽查通过',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'实际抽检'}],fileIds:[],reviewedAt:f.ctx.now}});expect(()=>shipment(f,10)).toThrow('最终完工数量');expect(f.root.fulfillment.shipments).toHaveLength(0);});
 it.each(['ready','depart'] as const)('rejects old snapshots missing productionId during %s',action=>{const f=setup();terms(f);const id=shipment(f);const row=f.root.fulfillment.shipments[0];delete row.lines[0].productionId;if(action==='ready'){expect(()=>f.run({type:'fulfillment.shipments.ready',payload:{id}})).toThrow('缺少准确生产分支');expect(f.root.fulfillment.shipments[0].state).toBe('preparing');}else{row.state='ready';row.documentsSentAt='2026-10-13T08:00:00Z';f.root.fulfillment.customs.push({id:'c',shipmentId:id,code:'C',status:'cleared',declarationNo:'REAL',broker:'报关行',hsCode:'620530',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-12',clearedAt:'2026-10-13',evidence:'放行',fileIds:[],note:''});expect(()=>f.run({type:'fulfillment.shipments.depart',payload:{id,at:f.ctx.now,evidence:'实际离港',fileIds:[]}})).toThrow('缺少准确生产分支');expect(f.root.fulfillment.shipments[0].state).toBe('ready');}});
 it('preserves CI value when an executed credit or downstream application exists',()=>{const f=setup();terms(f);const shipmentId=shipment(f),id=document(f,shipmentId,'CI');f.run({type:'fulfillment.documents.issue',payload:{id}});const invoice=f.root.invoices[0];f.root.platform.claims.push({id:'claim',code:'CLAIM',orderId:invoice.orderId,invoiceId:invoice.id,problem:'实物问题',fileIds:[],state:'Processing',createdAt:f.ctx.now,dispositions:[]});f.root.platform.credits.push({id:'credit',code:'CN',claimId:'claim',dispositionId:'decision',customerId:'customer',currency:'USD',amount:20,createdAt:f.ctx.now});expect(()=>f.run({type:'fulfillment.documents.void',payload:{id,reason:'不能抹去退款来源'}})).toThrow('索赔或贷项');expect(f.root.invoices[0].amount).toBe(120);expect(f.root.fulfillment.documents[0].status).toBe('issued');});
 it('completes a production-QC, packing, CI/PL, customs and actual departure chain',()=>{const f=setup();terms(f);const o=f.root.orders[0],l=f.root.orderLines[0];f.root.productions.push({id:'prod',code:'PROD',orderId:o.id,lineId:l.id,order:o.code,name:l.name,factory:'工厂',qty:10,due:'2026-11-01',pct:100,img:'coat',col:'done'});prepareBranch(f,'prod');const qc=f.run({type:'fulfillment.qc.request',payload:{source:{kind:'orderLine',orderId:o.id,lineId:l.id,productionId:'prod'},domain:'garment',kind:'production',factory:'工厂',location:'现场',contact:'',due:'2026-10-13'}}).id!;f.run({type:'fulfillment.qc.claim',payload:{id:qc,domain:'garment'}});f.run({type:'fulfillment.qc.report',payload:{id:qc,domain:'garment',result:'pass',report:'QC-FINAL',opinion:'大货检查通过',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'实际抽检'}],fileIds:[],reviewedAt:f.ctx.now}});const shipmentId=shipment(f);f.run({type:'fulfillment.shipments.pack',payload:{id:shipmentId,lines:[{lineId:l.id,carton:'1',quantity:10,netWeight:1,grossWeight:2,volume:0.1,note:''}]}});for(const type of ['CI','PL'] as const){const id=document(f,shipmentId,type);f.run({type:'fulfillment.documents.issue',payload:{id}});}f.run({type:'fulfillment.shipments.ready',payload:{id:shipmentId}});f.run({type:'fulfillment.shipments.sent',payload:{id:shipmentId,at:'2026-10-13T08:00:00Z'}});expect(()=>f.run({type:'fulfillment.shipments.depart',payload:{id:shipmentId,at:f.ctx.now,evidence:'离港通知',fileIds:[]}})).toThrow('出口清关');const salesOnly={...f.ctx,can:(scope:string)=>scope==='customs:write'};expect(()=>f.run({type:'fulfillment.customs.save',payload:{shipmentId,status:'cleared',declarationNo:'CUSTOMS-REAL',broker:'真实报关行',hsCode:'620530',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-12',clearedAt:'2026-10-13',evidence:'海关放行回执',fileIds:[],note:''}},salesOnly)).toThrow('清关完成须由后勤/单证登记');expect(f.root.fulfillment.customs.some(c=>c.status==='cleared')).toBe(false);expect(()=>f.run({type:'fulfillment.shipments.depart',payload:{id:shipmentId,at:f.ctx.now,evidence:'离港通知',fileIds:[]}},salesOnly)).toThrow('出口清关');f.run({type:'fulfillment.customs.save',payload:{shipmentId,status:'cleared',declarationNo:'CUSTOMS-REAL',broker:'真实报关行',hsCode:'620530',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-12',clearedAt:'2026-10-13',evidence:'海关放行回执',fileIds:[],note:''}},{...f.ctx,can:(scope:string)=>scope==='customs:clear'});f.run({type:'fulfillment.shipments.depart',payload:{id:shipmentId,at:f.ctx.now,evidence:'实际离港通知',fileIds:[]}});expect(f.root.fulfillment.shipments[0].state).toBe('departed');expect(f.root.invoices[0].amount).toBe(120);expect(f.root.orderLines[0].qty).toBe(10);const issuedCi=f.root.fulfillment.documents.find(d=>d.type==='CI')!;expect(()=>f.run({type:'fulfillment.documents.void',payload:{id:issuedCi.id,reason:'不能抹掉已离港的原票'}})).toThrow('已出运');expect(()=>f.run({type:'fulfillment.shipments.cancel',payload:{id:shipmentId,reason:'不能取消实际离港'}})).toThrow('已出运');expect(f.root.invoices[0]).toMatchObject({amount:120,open:0,financeStatus:'pending'});f.root=applyMistCommand(f.root,{type:'finance.receivable.confirm',payload:{invoiceId:f.root.invoices[0].id}},{...f.ctx,actorName:'财务',actorId:'finance'}).state;expect(f.root.invoices[0]).toMatchObject({amount:120,open:120});expect(f.root.invoices[0].voidedAt).toBeUndefined();});
 it('信用冻结的客户：没有部门主管批准的带风险放行不能登记离港；批准一次只放行一票',()=>{const f=setup();terms(f);const o=f.root.orders[0],l=f.root.orderLines[0];f.root.productions.push({id:'prod',code:'PROD',orderId:o.id,lineId:l.id,order:o.code,name:l.name,factory:'工厂',qty:10,due:'2026-11-01',pct:100,img:'coat',col:'done'});prepareBranch(f,'prod');const qc=f.run({type:'fulfillment.qc.request',payload:{source:{kind:'orderLine',orderId:o.id,lineId:l.id,productionId:'prod'},domain:'garment',kind:'production',factory:'工厂',location:'现场',contact:'',due:'2026-10-13'}}).id!;f.run({type:'fulfillment.qc.claim',payload:{id:qc,domain:'garment'}});f.run({type:'fulfillment.qc.report',payload:{id:qc,domain:'garment',result:'pass',report:'QC-FINAL',opinion:'大货检查通过',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'实际抽检'}],fileIds:[],reviewedAt:f.ctx.now}});const shipmentId=shipment(f);f.run({type:'fulfillment.shipments.pack',payload:{id:shipmentId,lines:[{lineId:l.id,carton:'1',quantity:10,netWeight:1,grossWeight:2,volume:0.1,note:''}]}});for(const type of ['CI','PL'] as const){const id=document(f,shipmentId,type);f.run({type:'fulfillment.documents.issue',payload:{id}});}f.run({type:'fulfillment.shipments.ready',payload:{id:shipmentId}});f.run({type:'fulfillment.shipments.sent',payload:{id:shipmentId,at:'2026-10-13T08:00:00Z'}});expect(()=>f.run({type:'fulfillment.shipments.depart',payload:{id:shipmentId,at:f.ctx.now,evidence:'离港通知',fileIds:[]}})).toThrow('出口清关');const salesOnly={...f.ctx,can:(scope:string)=>scope==='customs:write'};expect(()=>f.run({type:'fulfillment.customs.save',payload:{shipmentId,status:'cleared',declarationNo:'CUSTOMS-REAL',broker:'真实报关行',hsCode:'620530',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-12',clearedAt:'2026-10-13',evidence:'海关放行回执',fileIds:[],note:''}},salesOnly)).toThrow('清关完成须由后勤/单证登记');expect(f.root.fulfillment.customs.some(c=>c.status==='cleared')).toBe(false);expect(()=>f.run({type:'fulfillment.shipments.depart',payload:{id:shipmentId,at:f.ctx.now,evidence:'离港通知',fileIds:[]}},salesOnly)).toThrow('出口清关');f.run({type:'fulfillment.customs.save',payload:{shipmentId,status:'cleared',declarationNo:'CUSTOMS-REAL',broker:'真实报关行',hsCode:'620530',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-12',clearedAt:'2026-10-13',evidence:'海关放行回执',fileIds:[],note:''}},{...f.ctx,can:(scope:string)=>scope==='customs:clear'});(f.root.market.relations as any[]).push({id:'rel-hold',customerId:o.customerId,supplierId:'',name:'冻结客户',hold:{reason:'尾款逾期',at:f.ctx.now,actor:'主管'}});const depart=()=>f.run({type:'fulfillment.shipments.depart',payload:{id:shipmentId,at:f.ctx.now,evidence:'实际离港通知',fileIds:[]}});expect(depart).toThrow('带风险放行');expect(f.root.fulfillment.shipments[0].state).toBe('ready');(f.root as any).platform.risks.push({id:'risk-hold',orderId:'',title:'冻结客户 往来已冻结',level:'warning',basis:'',owner:'财务',state:'InProgress',resolution:'',createdAt:f.ctx.now,signalKey:'relation-hold:rel-hold',release:{escalationId:'e1',approvedBy:'主管',at:f.ctx.now,note:'只放行这一票'}});depart();expect(f.root.fulfillment.shipments[0].state).toBe('departed');expect((f.root as any).platform.risks[0].release).toMatchObject({shipmentId,shipmentCode:f.root.fulfillment.shipments[0].code});expect(f.root.events.some(e=>e.entityId==='risk-hold'&&e.text.includes('下一票须重新申请'))).toBe(true);});
});

describe('sup11 approved contract amendment', () => {
  const reviewer = (f: ReturnType<typeof setup>) => ({ ...f.ctx, actorId: 'reviewer', actorName: '批准人' });
  const amend = (f: ReturnType<typeof setup>, id: string, change: Partial<{ quantity: number; price: number; due: string }>) => { const p = f.root.fulfillment.purchases.find(x => x.id === id)!; return f.run({ type: 'fulfillment.procurement.amend', payload: { id, quantity: p.quantity, price: p.price, due: p.due, reason: '客户追加数量', evidence: '供应商邮件同意', fileIds: [], ...change } }).id!; };
  it('goes to the commitment reviewers, takes effect only on approval and becomes a new contract revision', () => {
    const f = setup(), id = purchase(f); approve(f, id);
    expect(() => amend(f, id, {})).toThrow('没有变化');
    const a = amend(f, id, { quantity: 12, price: 2.5, due: '2026-11-05' });
    expect(f.root.fulfillment.purchases.find(x => x.id === id)).toMatchObject({ quantity: 10, price: 2 });
    expect(getFulfillmentReviews(f.root).find(r => r.entityId === a)).toMatchObject({ kind: 'procurementAmendment', status: 'pending', reviewerIds: ['reviewer'], requiredPermission: 'procurement:approve' });
    expect(() => amend(f, id, { quantity: 11 })).toThrow('待审批');
    expect(() => f.run({ type: 'fulfillment.procurement.amend.decide', payload: { id: a, decision: 'approved', note: '同意' } })).toThrow('审批名单');
    f.run({ type: 'fulfillment.procurement.amend.decide', payload: { id: a, decision: 'approved', note: '同意' } }, reviewer(f));
    const po = f.root.fulfillment.purchases.find(x => x.id === id)!;
    expect(po).toMatchObject({ quantity: 12, price: 2.5, due: '2026-11-05', supplierConfirmation: { confirmedDue: '2026-11-05' } });
    expect(po.revisionHistory!.at(-1)).toMatchObject({ revision: 2, snapshot: { quantity: 12, price: 2.5 }, decision: { decision: 'approved' } });
    expect(po.dueChanges!.at(-1)).toMatchObject({ from: '2026-11-01', to: '2026-11-05' });
  });
  it('keeps the signed purchase approval on the exact submitted terms after same-time amendments', () => {
    const f = setup(), id = purchase(f);
    const draft = f.root.fulfillment.purchases.find(p => p.id === id)!;
    f.root.files.push({ id: 'submitted-spec', name: '送审原件.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'submitted-spec', createdAt: f.ctx.now });
    draft.fileIds = ['submitted-spec'];
    approve(f, id);
    const first = amend(f, id, { quantity: 12, price: 2.5, due: '2026-11-05' });
    f.run({ type: 'fulfillment.procurement.amend.decide', payload: { id: first, decision: 'approved', note: '同意第一次变更' } }, reviewer(f));
    const second = amend(f, id, { price: 3, due: '2026-11-07' });
    f.run({ type: 'fulfillment.procurement.amend.decide', payload: { id: second, decision: 'approved', note: '同意第二次变更' } }, reviewer(f));
    const p = f.root.fulfillment.purchases.find(p => p.id === id)!;
    p.fileIds = [];
    const before = structuredClone(f.root);
    const reviews = getFulfillmentReviews(f.root);
    const main = reviews.find(r => r.id === 'procurement:' + id)!;
    expect(main).toMatchObject({ status:'approved', decision:{note:'已核对'}, fileIds:['submitted-spec'] });
    expect(main.details).toEqual(expect.arrayContaining([
      { label:'金额', value:'10 × 2 = 20.00 USD' },
      { label:'交期', value:'2026-11-01' },
    ]));
    expect(reviews.find(r => r.entityId === second)?.details).toContainEqual({ label:'合同金额', value:'30.00 → 36.00 USD' });
    expect(p).toMatchObject({ quantity:12, price:3, due:'2026-11-07' });
    expect(f.root).toEqual(before);
  });
  it('does not substitute amended terms when the original purchase snapshot is missing', () => {
    const f = setup(), id = purchase(f);
    approve(f,id);
    const change = amend(f,id,{price:3});
    f.run({type:'fulfillment.procurement.amend.decide',payload:{id:change,decision:'approved',note:'同意'}},reviewer(f));
    const p = f.root.fulfillment.purchases.find(p => p.id === id)!;
    p.revisionHistory!.shift();
    const task = getFulfillmentReviews(f.root).find(r => r.id === 'procurement:' + id)!;
    expect(task.details).toEqual([{label:'送审快照',value:'原审批快照不可用'}]);
    expect(task.fileIds).toEqual([]);
  });
  it('tells the requester to add another reviewer when they are the only commitment approver', () => {
    const f = setup(), id = purchase(f); approve(f, id);
    const key = Object.keys(f.ctx.authority!.supplier!).find(k => k.includes('purchase.garment'))!;
    f.ctx.authority!.supplier![key] = { ...f.ctx.authority!.supplier![key], userIds: ['business'] };
    expect(() => amend(f, id, { quantity: 12 })).toThrow('申请人以外');
  });
  it('keeps received and billed facts; withdraw and reject leave the contract unchanged', () => {
    const f = setup(), id = purchase(f); approve(f, id);
    f.run({ type: 'fulfillment.procurement.receive', payload: { id, quantity: 5, rejected: 0, destination: 'warehouse', location: '上海仓', date: '2026-10-13', evidence: '收货单', fileIds: [] } });
    expect(() => amend(f, id, { quantity: 4 })).toThrow('已收');
    f.root.payables!.bills.push({ id: 'bill', state: 'open', lines: [{ purchaseId: id, amount: 10 }] } as any);
    expect(() => amend(f, id, { price: 1.5 })).toThrow('单价不能再变更');
    const a = amend(f, id, { quantity: 8 });
    expect(() => f.run({ type: 'fulfillment.procurement.amend.withdraw', payload: { id: a } }, reviewer(f))).toThrow('申请人');
    f.run({ type: 'fulfillment.procurement.amend.withdraw', payload: { id: a } });
    expect(getFulfillmentReviews(f.root).some(r => r.entityId === a)).toBe(false);
    const b = amend(f, id, { quantity: 8 });
    f.run({ type: 'fulfillment.procurement.amend.decide', payload: { id: b, decision: 'rejected', note: '先确认客户追加' } }, reviewer(f));
    expect(getFulfillmentReviews(f.root).find(r => r.entityId === b)?.roundNumber).toBe(2);
    expect(f.root.fulfillment.purchases.find(x => x.id === id)).toMatchObject({ quantity: 10, price: 2 });
  });
  it('does not change the quantity of a released production branch', () => {
    const f = setup(), id = purchase(f, 'processing'); approve(f, id);
    expect(() => amend(f, id, { quantity: 9 })).toThrow('生产已放行');
    expect(() => amend(f, id, { due: '2026-11-03' })).not.toThrow();
  });
});

describe('fulfillment action audit',()=>{
 it('keeps partial sample returns and later moves at their real locations',()=>{const f=setup();const id=f.run({type:'fulfillment.samples.create',payload:{name:'面料实物',category:'面料',form:'米样',quantity:10,unit:'米',location:'A',size:'',color:'',source:{kind:'manual',description:'实际来样'},fileIds:[],note:''}}).id!;const loan=f.run({type:'fulfillment.samples.move',payload:{id,kind:'lend',quantity:4,person:'借用人',location:'借用地点',sourceLocation:'A',note:''}}).id!;f.run({type:'fulfillment.samples.move',payload:{id,kind:'return',quantity:2,person:'',location:'C',note:'分次返还',loanId:loan}});expect(fulfillmentPositions(f.root.fulfillment.samples[0])).toEqual([{location:'A',available:6},{location:'C',available:2}]);expect(()=>f.run({type:'fulfillment.samples.move',payload:{id,kind:'lend',quantity:7,person:'同事',location:'外借',sourceLocation:'A',note:''}})).toThrow('所选位置');f.run({type:'fulfillment.samples.move',payload:{id,kind:'move',quantity:0,person:'',location:'D',sourceLocation:'C',note:'实际移位'}});expect(fulfillmentPositions(f.root.fulfillment.samples[0])).toEqual([{location:'A',available:6},{location:'D',available:2}]);expect(f.root.fulfillment.sampleMovements.at(-1)).toMatchObject({sourceLocation:'C',location:'D',quantity:2});});
 it('rejects fractional garments and prevents editing locations outside the ledger',()=>{const f=setup();const id=f.run({type:'fulfillment.samples.create',payload:{name:'成衣',category:'成衣',form:'参考样',quantity:1,unit:'件',location:'A',size:'M',color:'蓝',source:{kind:'manual',description:'实际来源'},fileIds:[],note:''}}).id!;expect(()=>f.run({type:'fulfillment.samples.move',payload:{id,kind:'lend',quantity:0.5,person:'同事',location:'B',note:''}})).toThrow('整数');expect(()=>f.run({type:'fulfillment.samples.edit',payload:{id,location:'B',note:'',fileIds:[]}})).toThrow('移位');f.run({type:'fulfillment.samples.edit',payload:{id,location:'A',name:'更正名称',size:'L',note:'规格更正',fileIds:[]}});expect(f.root.fulfillment.samples[0]).toMatchObject({name:'更正名称',size:'L',quantity:1,available:1,location:'A'});});
 it('keeps existing stock at A when only returned goods arrive at C',()=>{const f=setup(),id=purchase(f);approve(f,id);const processingId=purchase(f,'processing');approve(f,processingId);const targetProductionId=f.root.productions.find(p=>p.sourcePurchaseId===processingId)!.id;f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:10,rejected:0,destination:'warehouse',location:'A',date:'2026-10-13',evidence:'实收',fileIds:[]}});const stockId=f.root.fulfillment.stock[0].id;const issue=f.run({type:'fulfillment.inventory.move',payload:{id:stockId,kind:'issue',targetProductionId,quantity:4,person:'工厂',location:'工厂',sourceLocation:'A',note:'发料'}}).id!;f.run({type:'fulfillment.inventory.move',payload:{id:stockId,kind:'return',quantity:2,person:'工厂',location:'C',note:'退回',issueId:issue}});expect(fulfillmentPositions(f.root.fulfillment.stock[0])).toEqual([{location:'A',available:6},{location:'C',available:2}]);expect(()=>f.run({type:'fulfillment.inventory.move',payload:{id:stockId,kind:'issue',targetProductionId,quantity:3,person:'工厂',location:'工厂',sourceLocation:'C',note:'超位置出库'}})).toThrow('所选位置');expect(()=>f.run({type:'fulfillment.inventory.move',payload:{id:stockId,kind:'issue',targetProductionId,quantity:1,person:'工厂',location:'工厂',note:'未选位置'}})).toThrow('请选择本次实际出库位置');});
 it('records a completely rejected delivery without inventing accepted stock',()=>{const f=setup(),id=purchase(f);approve(f,id);f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:0,rejected:10,destination:'warehouse',location:'拒收现场',date:'2026-10-13',evidence:'整批拒收依据',fileIds:[]}});expect(f.root.fulfillment.receipts[0]).toMatchObject({quantity:0,rejected:10});expect(f.root.fulfillment.stock).toHaveLength(0);expect(f.root.fulfillment.purchases[0].received).toBe(0);expect(()=>f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:0,rejected:0,destination:'warehouse',location:'现场',date:'2026-10-13',evidence:'空记录',fileIds:[]}})).toThrow('至少有一项');});
 it('keeps old rejected approval facts when a modified revision is submitted',()=>{const f=setup(),id=purchase(f);f.run({type:'fulfillment.procurement.submit',payload:{id}});f.run({type:'fulfillment.procurement.decide',payload:{id,decision:'rejected',note:'修改数量交期'}},{...f.ctx,actorId:'reviewer',actorName:'审批人'});f.run({type:'fulfillment.procurement.save',payload:{...f.root.fulfillment.purchases[0],quantity:12,due:'2026-12-01'}});f.run({type:'fulfillment.procurement.submit',payload:{id}});const history=f.root.fulfillment.purchases[0].revisionHistory!;expect(history).toHaveLength(2);expect(history[0]).toMatchObject({revision:1,snapshot:{quantity:10,due:'2026-11-01'},decision:{decision:'rejected',note:'修改数量交期'}});expect(history[1]).toMatchObject({revision:2,snapshot:{quantity:12,due:'2026-12-01'}});});
 it('lets the requester withdraw a pending purchase approval back to draft and resubmit cleanly',()=>{const f=setup(),id=purchase(f);f.run({type:'fulfillment.procurement.submit',payload:{id}});expect(getFulfillmentReviews(f.root).some(r=>r.entityId===id)).toBe(true);expect(()=>f.run({type:'fulfillment.procurement.withdraw',payload:{id}},{...f.ctx,actorId:'reviewer',actorName:'审批人'})).toThrow('只有申请人可以撤回');f.run({type:'fulfillment.procurement.withdraw',payload:{id}});const row=f.root.fulfillment.purchases[0];expect(row.state).toBe('draft');expect(row.reviewerIds).toEqual([]);expect(row.submittedAt).toBeUndefined();expect(getFulfillmentReviews(f.root).some(r=>r.entityId===id)).toBe(false);expect(()=>f.run({type:'fulfillment.procurement.withdraw',payload:{id}})).toThrow('不在待审批状态');f.run({type:'fulfillment.procurement.submit',payload:{id}});expect(f.root.fulfillment.purchases[0].state).toBe('pending');});
 it('freezes packing while the signed original PL is valid',()=>{const f=setup();terms(f);const id=shipment(f),line=f.root.fulfillment.shipments[0].lines[0],packed={lineId:line.lineId,productionId:line.productionId,carton:'ORIGINAL',quantity:10,netWeight:1,grossWeight:2,volume:1,note:''};f.run({type:'fulfillment.shipments.pack',payload:{id,lines:[packed]}});const docId=document(f,id,'PL');f.run({type:'fulfillment.documents.issue',payload:{id:docId}});expect(()=>f.run({type:'fulfillment.shipments.pack',payload:{id,lines:[{...packed,carton:'CHANGED'}]}})).toThrow('先作废原件');expect(f.root.fulfillment.packing[0].carton).toBe('ORIGINAL');});
 it('requires a new production QC report after another actual delivery',()=>{const f=setup(),id=purchase(f,'processing');approve(f,id);const receipt=(quantity:number)=>f.run({type:'fulfillment.procurement.receive',payload:{id,quantity,rejected:0,destination:'supplier',location:'现场',date:'2026-10-13',evidence:'实际批次',fileIds:[]}});receipt(4);const branch=f.root.productions[0],task=f.run({type:'fulfillment.qc.request',payload:{source:{kind:'orderLine',orderId:branch.orderId,lineId:branch.lineId,productionId:branch.id},domain:'garment',kind:'production',factory:'工厂',location:'现场',contact:'',due:'2026-10-13'}}).id!;f.run({type:'fulfillment.qc.claim',payload:{id:task,domain:'garment'}});f.run({type:'fulfillment.qc.report',payload:{id:task,domain:'garment',result:'pass',report:'FIRST',opinion:'首批通过',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'实际抽检'}],fileIds:[],reviewedAt:f.ctx.now}});expect(f.root.fulfillment.qcTasks.find(t=>t.id===task)!.state).toBe('reported');receipt(6);expect(f.root.fulfillment.qcTasks.find(t=>t.id===task)!.state).toBe('working');expect(f.root.fulfillment.qcReports.filter(r=>r.taskId===task)).toHaveLength(1);terms(f);const shipId=shipment(f);expect(()=>f.run({type:'fulfillment.shipments.ready',payload:{id:shipId}})).toThrow('质量门禁');});
});

it('keeps each sent document package when a PL is voided and replaced',()=>{const f=setup();terms(f);const shipmentId=shipment(f),line=f.root.fulfillment.shipments[0].lines[0];const task=f.run({type:'fulfillment.qc.request',payload:{source:{kind:'orderLine',orderId:line.orderId,lineId:line.lineId,productionId:line.productionId},domain:'garment',kind:'production',factory:'工厂',location:'现场',contact:'',due:'2026-10-13'}}).id!;f.run({type:'fulfillment.qc.claim',payload:{id:task,domain:'garment'}});f.run({type:'fulfillment.qc.report',payload:{id:task,domain:'garment',result:'pass',report:'FINAL',opinion:'实物通过',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'实际抽检'}],fileIds:[],reviewedAt:f.ctx.now}});f.run({type:'fulfillment.shipments.pack',payload:{id:shipmentId,lines:[{lineId:line.lineId,productionId:line.productionId,carton:'1',quantity:10,netWeight:1,grossWeight:2,volume:1,note:''}]}});const ci=document(f,shipmentId,'CI'),pl=document(f,shipmentId,'PL');f.run({type:'fulfillment.documents.issue',payload:{id:ci}});f.run({type:'fulfillment.documents.issue',payload:{id:pl}});f.run({type:'fulfillment.shipments.ready',payload:{id:shipmentId}});f.run({type:'fulfillment.shipments.sent',payload:{id:shipmentId,at:f.ctx.now}});f.run({type:'fulfillment.documents.void',payload:{id:pl,reason:'修订原件'}});expect(f.root.fulfillment.shipments[0].documentsSentAt).toBeUndefined();expect(f.root.fulfillment.shipments[0].documentDispatches?.[0].documentIds).toEqual([ci,pl]);const replacement=document(f,shipmentId,'PL');f.run({type:'fulfillment.documents.issue',payload:{id:replacement}});f.run({type:'fulfillment.shipments.ready',payload:{id:shipmentId}});f.run({type:'fulfillment.shipments.sent',payload:{id:shipmentId,at:f.ctx.now}});expect(f.root.fulfillment.shipments[0].documentDispatches?.map(dispatch=>dispatch.documentIds)).toEqual([[ci,pl],[ci,replacement]]);expect(f.root.fulfillment.documents.find(d=>d.id===pl)?.status).toBe('void');});

it('updates transportation arrangements without replacing locked source or packing facts',()=>{const f=setup();terms(f);const id=shipment(f),line=f.root.fulfillment.shipments[0].lines[0];f.run({type:'fulfillment.shipments.pack',payload:{id,lines:[{lineId:line.lineId,productionId:line.productionId,carton:'1',quantity:10,netWeight:1,grossWeight:2,volume:1,note:''}]}});f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'ACTUAL-BOOKING',plannedDate:'2026-11-10',note:'已取得订舱确认'}});expect(f.root.fulfillment.shipments[0]).toMatchObject({booking:'ACTUAL-BOOKING',plannedDate:'2026-11-10'});expect(f.root.fulfillment.packing[0].quantity).toBe(10);expect(()=>f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'',plannedDate:'2026-11-10',note:''}})).toThrow('运输安排说明');f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'',plannedDate:'2026-11-10',note:'收到订舱取消凭据'}});expect(f.root.fulfillment.shipments[0].booking).toBe('');expect(f.root.events[0].text).toContain('ACTUAL-BOOKING');});
it('blocks packing changes after an external customs declaration',()=>{const f=setup();terms(f);const id=shipment(f),line=f.root.fulfillment.shipments[0].lines[0];f.run({type:'fulfillment.customs.save',payload:{shipmentId:id,status:'submitted',declarationNo:'REAL-DECL',broker:'报关行',hsCode:'620530',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-13',clearedAt:'',evidence:'实际申报',fileIds:[],note:''}},{...f.ctx,can:()=>true});expect(()=>f.run({type:'fulfillment.shipments.pack',payload:{id,lines:[{lineId:line.lineId,productionId:line.productionId,carton:'CHANGED',quantity:10,netWeight:1,grossWeight:2,volume:1,note:''}]}})).toThrow('已有实际申报');expect(f.root.fulfillment.packing).toHaveLength(0);});

it('retains issued CI face value and explicit void history through later workspace recalculation',()=>{
 const f=setup();terms(f);const shipmentId=shipment(f),documentId=document(f,shipmentId,'CI');
 const issued=f.run({type:'fulfillment.documents.issue',payload:{id:documentId}}),invoiceId=String(issued.invoiceId);
 const original=structuredClone(f.root.invoices.find(invoice=>invoice.id===invoiceId)!);
 f.run({type:'fulfillment.documents.void',payload:{id:documentId,reason:'更正原件并保留旧票历史'}});
 expect(f.root.invoices.find(invoice=>invoice.id===invoiceId)).toMatchObject({id:original.id,code:original.code,amount:original.amount,open:0,currency:original.currency,voidedAt:f.ctx.now,voidReason:'更正原件并保留旧票历史',voidedBy:f.ctx.actorName,voidedById:f.ctx.actorId,voidSourceDocumentId:documentId});
 const recalculated=applyMistCommand(f.root,{type:'files.add',payload:{file:{id:'void-recalc-proof',name:'触发正常公司重算.txt',mimeType:'text/plain',size:1,storageKey:'test/void-recalc-proof',createdAt:f.ctx.now}}},f.ctx).state;
 expect(recalculated.invoices.find(invoice=>invoice.id===invoiceId)).toMatchObject({amount:original.amount,open:0});
 expect(recalculated.fulfillment.documents.find(record=>record.id===documentId)).toMatchObject({status:'void',fileIds:['official-file']});
});

it('reissues a new CI version without counting the retained void face value as active AR',()=>{
 const f=setup();terms(f);const shipmentId=shipment(f),v1=document(f,shipmentId,'CI');
 const originalId=String(f.run({type:'fulfillment.documents.issue',payload:{id:v1}}).invoiceId);
 f.run({type:'fulfillment.documents.void',payload:{id:v1,reason:'用更正版本替换'}});
 const v2=document(f,shipmentId,'CI');const currentId=String(f.run({type:'fulfillment.documents.issue',payload:{id:v2}}).invoiceId);
 f.root=applyMistCommand(f.root,{type:'finance.receivable.confirm',payload:{invoiceId:currentId}},f.ctx).state;
 expect(f.root.fulfillment.documents.find(d=>d.id===v1)).toMatchObject({version:1,status:'void',fileIds:['official-file']});
 expect(f.root.fulfillment.documents.find(d=>d.id===v2)).toMatchObject({version:2,status:'issued',invoiceId:currentId});
 expect(f.root.invoices.find(i=>i.id===originalId)).toMatchObject({amount:120,open:0,voidSourceDocumentId:v1});
 expect(f.root.invoices.find(i=>i.id===currentId)).toMatchObject({amount:120,open:120});
 expect(f.root.invoices.filter(i=>!i.voidedAt).reduce((total,i)=>total+i.amount,0)).toBe(120);
 const extra=applyPlatformCommand(f.root,{type:'platform.invoice.save',payload:{orderId:f.root.orders[0].id,due:'2026-12-01',amount:1,note:'不能重复应收'}},f.ctx);
 expect(()=>applyPlatformCommand(f.root,{type:'platform.invoice.issue',payload:{id:extra.id!}},f.ctx)).toThrow('超过');
});
it('uses active-only quota for the separate invoice module and rejects void invoice reconciliation or new claims',()=>{
 const f=setup();terms(f);const shipmentId=shipment(f),documentId=document(f,shipmentId,'CI');
 const oldId=String(f.run({type:'fulfillment.documents.issue',payload:{id:documentId}}).invoiceId);
 f.run({type:'fulfillment.documents.void',payload:{id:documentId,reason:'换用新的准确票据'}});
 const draft=applyPlatformCommand(f.root,{type:'platform.invoice.save',payload:{orderId:f.root.orders[0].id,due:'2026-12-01',amount:120,note:'正确替代'}},f.ctx);
 expect(()=>applyPlatformCommand(f.root,{type:'platform.invoice.issue',payload:{id:draft.id!}},f.ctx)).not.toThrow();
 let state=applyMistCommand(f.root,{type:'finance.importReceipts',payload:{receipts:[{date:'2026-10-13',payer:'真实客户',amount:10,currency:'USD',ref:'VOID-RECEIPT'}]}},f.ctx).state;
 const receipt=state.receipts[0];receipt.state='suggested';receipt.suggest=oldId;receipt.confidence=100;
 expect(()=>applyMistCommand(state,{type:'finance.reconcile',payload:{receiptId:receipt.id,invoiceId:oldId,amount:10}},f.ctx)).toThrow('已作废');
 const auto=applyMistCommand(state,{type:'finance.acceptSuggestions',payload:{receiptIds:[receipt.id]}},f.ctx);expect(auto.result.applied).toBe(0);expect(auto.state.allocations).toEqual([]);
 expect(()=>applyMistCommand(state,{type:'platform.claim.create',payload:{orderId:f.root.orders[0].id,invoiceId:oldId,problem:'不能对作废票建客诉',fileIds:[]}},f.ctx)).toThrow('已作废');
});
it('does not infer a void fact or recover an unknown face value from a legacy zero-amount row',()=>{
 const f=setup();f.root.invoices.push({id:'legacy-zero',code:'LEGACY',orderId:f.root.orders[0].id,order:f.root.orders[0].code,customer:'真实客户',due:'2026-12-01',amount:0,open:0,currency:'USD'});
 const result=applyMistCommand(f.root,{type:'files.add',payload:{file:{id:'legacy-no-backfill',name:'只触发重算.txt',mimeType:'text/plain',size:1,storageKey:'test/no-backfill',createdAt:f.ctx.now}}},f.ctx);
 expect(result.state.invoices.find(i=>i.id==='legacy-zero')).toMatchObject({amount:0,open:0});expect(result.state.invoices.find(i=>i.id==='legacy-zero')?.voidedAt).toBeUndefined();
});

it.each(['receipt','claim'] as const)('keeps the original void guard when a CI already has %s facts',kind=>{
 const f=setup();terms(f);const shipmentId=shipment(f),documentId=document(f,shipmentId,'CI');const invoiceId=String(f.run({type:'fulfillment.documents.issue',payload:{id:documentId}}).invoiceId);
 let state=f.root;
 state=applyMistCommand(state,{type:'finance.receivable.confirm',payload:{invoiceId}},f.ctx).state;
 if(kind==='receipt'){
  state=applyMistCommand(state,{type:'finance.importReceipts',payload:{receipts:[{date:'2026-10-13',payer:'真实客户',amount:10,currency:'USD',ref:'RECEIVED-NO-VOID'}]}},f.ctx).state;
  state=applyMistCommand(state,{type:'finance.reconcile',payload:{receiptId:state.receipts[0].id,invoiceId,amount:10}},f.ctx).state;
 }else state=applyMistCommand(state,{type:'platform.claim.create',payload:{orderId:state.orders[0].id,invoiceId,problem:'已存在真实客户问题',fileIds:[]}}, {...f.ctx,consumeBusinessNumber:(prefix:string)=>prefix+'-2026-00001'}).state;
 const before=structuredClone(state);
 expect(()=>applyMistCommand(state,{type:'fulfillment.documents.void',payload:{id:documentId,reason:'不能绕过下游事实'}},f.ctx)).toThrow('CI已有收款、索赔或贷项事实');
 expect(state).toEqual(before);expect(state.invoices.find(i=>i.id===invoiceId)?.voidedAt).toBeUndefined();expect(state.invoices.find(i=>i.id===invoiceId)?.amount).toBe(120);
});

it('BB-ORD-5 refuses to plan a shipment for an order line that has been closed at actual quantity',()=>{
 const f=setup();terms(f);(f.root.orderLines[0] as unknown as {closure:unknown}).closure={id:'c',status:'closed',quantity:8,ordered:10,min:10,max:10,reason:'客户接受',requesterId:'sales',requesterName:'业务员',requestedAt:f.ctx.now,reviewerIds:[]};
 expect(()=>shipment(f)).toThrow('已结案，不能再建出运');
});
it('BB-ORD-6 blocks a shipment above the over-ship cap until an over-ship request is approved',()=>{
 const f=setup();terms(f);const order=f.root.orders[0],line=f.root.orderLines[0];
 f.root.productions.push({id:'ready-fixture',code:'PROD-READY',orderId:order.id,lineId:line.id,order:order.code,name:line.name,factory:'已确认工厂',qty:12,due:'2026-11-01',pct:100,img:'coat',col:'done'});
 expect(()=>shipment(f,12)).toThrow('超出允许溢装，须经理审批');expect(f.root.fulfillment.shipments).toHaveLength(0);
 (f.root.orderLines[0] as unknown as {overShips:unknown[]}).overShips=[{id:'os',status:'approved',quantity:11,ordered:10,max:10,excess:1,reason:'客户要求多发',requesterId:'business',requesterName:'业务员',requestedAt:f.ctx.now,reviewerIds:['leader']}];
 expect(()=>shipment(f,12)).toThrow('已批准上限 11');
 (f.root.orderLines[0] as unknown as {overShips:{quantity:number}[]}).overShips[0].quantity=12;
 expect(shipment(f,12)).toBeTruthy();
});


it.each(['ready','depart'] as const)('rechecks a tightened over-shipment limit before %s',stage=>{
 const f=setup();
 const ctx={...f.ctx,authority:{...f.ctx.authority,orderReviewerIds:{garment:['reviewer'],fabric:['reviewer']}}};
 const gov=(command:any,actor=ctx)=>Object.assign(f.root,applyMistCommand(f.root,command,actor).state);
 const initial=f.root.orders[0],first=f.root.orderLines[0];
 gov({type:'order.governance.saveDraft',payload:{orderId:initial.id,input:{...initial.governance!.contract,overPercent:10},lines:[{fulfillmentMode:first.fulfillmentMode,cmtIncludedItems:first.cmtIncludedItems,id:first.id,name:first.name,style:first.style,img:first.img,qty:first.qty,unit:first.unit,price:first.price},{id:'line-other',fulfillmentMode:'cmt',cmtIncludedItems:[],name:'另一条目',style:'OTHER',img:'coat',qty:10,unit:'件',price:12}],reason:'两条目订单'}});
 gov({type:'order.governance.submit',payload:{orderId:initial.id}});
 gov({type:'order.governance.decide',payload:{id:initial.id,decision:'approved',note:'通过'}},{...ctx,actorId:'reviewer'});
 const o=f.root.orders[0];
 f.root.productions.push({id:'tolerance-branch',code:'PROD-T',orderId:o.id,lineId:f.root.orderLines[0].id,order:o.code,name:'衬衫',factory:'已确认工厂',qty:11,due:'2026-11-01',pct:100,img:'coat',col:'done'});
 terms(f);const id=shipment(f,11),line=f.root.fulfillment.shipments[0].lines[0];
 const task=f.run({type:'fulfillment.qc.request',payload:{source:{kind:'orderLine',orderId:line.orderId,lineId:line.lineId,productionId:line.productionId},domain:'garment',kind:'production',factory:'工厂',location:'现场',contact:'',due:'2026-10-13'}}).id!;
 f.run({type:'fulfillment.qc.claim',payload:{id:task,domain:'garment'}});
 f.run({type:'fulfillment.qc.report',payload:{id:task,domain:'garment',result:'pass',report:'FINAL',opinion:'实物通过',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'实际抽检'}],fileIds:[],reviewedAt:f.ctx.now}});
 f.run({type:'fulfillment.shipments.pack',payload:{id,lines:[{lineId:line.lineId,productionId:line.productionId,carton:'1',quantity:11,netWeight:1,grossWeight:2,volume:1,note:''}]}});
 for(const kind of ['CI','PL'] as const){const d=document(f,id,kind);f.run({type:'fulfillment.documents.issue',payload:{id:d}});}
 f.run({type:'fulfillment.shipments.ready',payload:{id}});
 if(stage==='depart'){f.run({type:'fulfillment.shipments.sent',payload:{id,at:f.ctx.now}});f.root.fulfillment.customs.push({shipmentId:id,status:'cleared'} as never);}
 const order=f.root.orders[0];
 gov({type:'order.governance.saveDraft',payload:{orderId:order.id,input:{...order.governance!.contract,overPercent:0},reason:'客户收紧溢装'}});
 gov({type:'order.governance.submit',payload:{orderId:order.id}});
 gov({type:'order.governance.decide',payload:{id:order.id,decision:'approved',note:'确认新溢装上限'}},{...ctx,actorId:'reviewer'});
 const before=structuredClone(f.root);
 expect(()=>f.run(stage==='ready'?{type:'fulfillment.shipments.ready',payload:{id}}:{type:'fulfillment.shipments.depart',payload:{id,at:f.ctx.now,evidence:'离港',fileIds:[]}})).toThrow('超出允许溢装');
 expect(f.root).toEqual(before);
});


it.each(['TT','LC'] as const)('applies the approved %s cash condition to actual departure without inventing receipts',paymentMethod=>{
 const f=setup();terms(f);const id=shipment(f),line=f.root.fulfillment.shipments[0].lines[0];
 const qc=f.run({type:'fulfillment.qc.request',payload:{source:{kind:'orderLine',orderId:line.orderId,lineId:line.lineId,productionId:line.productionId},domain:'garment',kind:'production',factory:'工厂',location:'现场',contact:'',due:'2026-10-13'}}).id!;
 f.run({type:'fulfillment.qc.claim',payload:{id:qc,domain:'garment'}});
 f.run({type:'fulfillment.qc.report',payload:{id:qc,domain:'garment',result:'pass',report:'FINAL',opinion:'通过',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'实测'}],fileIds:[],reviewedAt:f.ctx.now}});
 f.run({type:'fulfillment.shipments.pack',payload:{id,lines:[{lineId:line.lineId,productionId:line.productionId,carton:'1',quantity:10,netWeight:1,grossWeight:2,volume:1,note:''}]}});
 for(const type of ['CI','PL'] as const)f.run({type:'fulfillment.documents.issue',payload:{id:document(f,id,type)}});
 f.run({type:'fulfillment.shipments.ready',payload:{id}});f.run({type:'fulfillment.shipments.sent',payload:{id,at:f.ctx.now}});
 f.run({type:'fulfillment.customs.save',payload:{shipmentId:id,status:'cleared',declarationNo:'DECL',broker:'报关行',hsCode:'620530',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-12',clearedAt:'2026-10-13',evidence:'放行回执',fileIds:[],note:''}},{...f.ctx,can:()=>true});
 const order=f.root.orders[0];
 for(const contract of [order.governance!.contract,order.governance!.approvedSnapshot!.contract]){contract.paymentMethod=paymentMethod;if(paymentMethod==='LC')delete contract.preShipmentPercent;else contract.preShipmentPercent=100;}
 if(paymentMethod==='LC'){
  const beforeReceipts=structuredClone(f.root.receipts),beforeAllocations=structuredClone(f.root.allocations);
  f.run({type:'fulfillment.shipments.depart',payload:{id,at:f.ctx.now,evidence:'承运人离港通知',fileIds:[]}});
  expect(f.root.fulfillment.shipments[0].state).toBe('departed');expect(f.root.receipts).toEqual(beforeReceipts);expect(f.root.allocations).toEqual(beforeAllocations);return;
 }
 f.root.receipts.push({id:'funding',code:'BR',date:'2026-10-13',payer:'真实客户',amount:120,remaining:120,currency:'USD',ref:'actual',state:'unmatched'});
 f.root.orderFunding.assignments.push({id:'fund',receiptId:'funding',customerId:'customer',orderId:order.id,amount:36,currency:'USD',note:'合同定金',state:'active',createdAt:f.ctx.now,updatedAt:f.ctx.now,actor:'财务',history:[]});
 const depart={type:'fulfillment.shipments.depart' as const,payload:{id,at:f.ctx.now,evidence:'船公司离港通知',fileIds:[]}};
 const before=structuredClone(f.root);expect(()=>f.run(depart)).toThrow('尚差 84.00 USD');expect(f.root).toEqual(before);
 f.root.orderFunding.assignments[0].amount=119.99;expect(()=>f.run(depart)).toThrow('尚差 0.01 USD');
 f.root.orderFunding.assignments[0].amount=120;f.run(depart);expect(f.root.fulfillment.shipments[0].state).toBe('departed');
});

describe('ord5/6/15/16 sample warehouse',()=>{
 const make=(f:ReturnType<typeof setup>,payload:Record<string,unknown>)=>f.run({type:'fulfillment.samples.create',payload:{name:'样',category:'面料',form:'剪样',quantity:1,unit:'份',location:'A',size:'',color:'',source:{kind:'manual',description:'客户'},fileIds:[],note:'',...payload}} as never).id!;
 it('accepts measured units with decimals and count units only as integers',()=>{
  const f=setup();
  make(f,{quantity:0.5,unit:'米'});make(f,{quantity:1.2,unit:'码'});make(f,{quantity:9,unit:'色位'});
  expect(()=>make(f,{quantity:1.5,unit:'色位'})).toThrow('整数');
 });
 it('files a garment set as one entry and several pieces with a size breakdown',()=>{
  const f=setup();
  make(f,{category:'成衣',form:'销售样',quantity:1,unit:'套',size:'M'});
  expect(()=>make(f,{category:'成衣',form:'销售样',quantity:2,unit:'套',size:'M'})).toThrow('每档登记 1 套');
  expect(()=>make(f,{category:'成衣',form:'销售样',quantity:3,unit:'件',size:'M'})).toThrow('逐码');
  make(f,{category:'成衣',form:'销售样',quantity:3,unit:'件',size:'',sizeQuantities:[{size:'S',quantity:1},{size:'M',quantity:2}]});
 });
 it('records scrap and return-to-factory as permanent moves with a reason, and keeps courier fields apart',()=>{
  const f=setup(),id=make(f,{quantity:3,unit:'份'});
  expect(()=>f.run({type:'fulfillment.samples.move',payload:{id,kind:'scrap',quantity:1,person:'',location:'',note:''}} as never)).toThrow('原因');
  f.run({type:'fulfillment.samples.move',payload:{id,kind:'scrap',quantity:1,person:'',location:'',note:'测试撕坏'}} as never);
  f.run({type:'fulfillment.samples.move',payload:{id,kind:'returnFactory',quantity:1,person:'华盛毛纺',location:'',note:'退回重做'}} as never);
  f.run({type:'fulfillment.samples.move',payload:{id,kind:'send',quantity:1,person:'客户A',location:'',note:'',trackingNo:'SF123',carrier:'顺丰',destination:'伦敦'}} as never);
  const s=f.root.fulfillment.samples.find(x=>x.id===id)!;expect(s.available).toBe(0);
  expect(f.root.fulfillment.sampleMovements.filter(m=>m.sampleId===id).map(m=>m.kind)).toEqual(expect.arrayContaining(['scrap','returnFactory','send']));
  expect(f.root.fulfillment.sampleMovements.find(m=>m.sampleId===id&&m.kind==='send')).toMatchObject({trackingNo:'SF123',carrier:'顺丰',destination:'伦敦'});
 });
});

describe('P2-3 shipment transport, booking history, arrival and customs amendments',()=>{
 it('keeps transport fields and a booking change with its fee, and refuses ETA before ETD',()=>{
  const f=setup();terms(f);const id=shipment(f);
  f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'BK-1',plannedDate:'2026-10-30',note:'',transport:{vessel:'COSCO STAR',voyage:'012E',etd:'2026-10-30',eta:'2026-11-28',containers:[{type:'40HQ',number:'cbhu1234567',seal:'SL001'}],mainMark:'CEDAR\nPO 123'}}});
  const s=()=>f.root.fulfillment.shipments.find(x=>x.id===id)!;
  expect(s().transport).toMatchObject({vessel:'COSCO STAR',containers:[{type:'40HQ',number:'CBHU1234567',seal:'SL001'}],mainMark:'CEDAR\nPO 123'});
  expect(()=>f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'BK-1',plannedDate:'2026-10-30',note:'',transport:{etd:'2026-10-30',eta:'2026-10-01'}}})).toThrow('ETA');
  expect(()=>f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'BK-1',plannedDate:'2026-10-30',note:'',transport:{cutoff:'截'.repeat(41)}}})).toThrow('截关 / 截港时间不能超过 40 字');
  f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'BK-2',plannedDate:'2026-11-05',note:'原船甩柜改下一班',changeFee:{amount:150,currency:'usd'}}});
  expect(s().bookingChanges).toEqual([expect.objectContaining({from:'BK-1',to:'BK-2',reason:'原船甩柜改下一班',fee:{amount:150,currency:'USD'}})]);
 });
 it('records arrival and POD only after departure, in order',()=>{
  const f=setup();terms(f);const id=shipment(f),s=()=>f.root.fulfillment.shipments.find(x=>x.id===id)!;
  expect(()=>f.run({type:'fulfillment.shipments.arrive',payload:{id,at:'2026-10-13T08:00:00Z',evidence:'到港通知'}})).toThrow('尚未离港');
  s().state='departed';s().departedAt='2026-10-10T08:00:00Z';
  f.run({type:'fulfillment.shipments.arrive',payload:{id,at:'2026-10-12T08:00:00Z',evidence:'到港通知'}});
  expect(()=>f.run({type:'fulfillment.shipments.deliver',payload:{id,at:'2026-10-11T08:00:00Z',receiver:'仓库',evidence:'POD',fileIds:[]}})).toThrow('不得早于');
  f.run({type:'fulfillment.shipments.deliver',payload:{id,at:'2026-10-13T08:00:00Z',receiver:'客户仓库',evidence:'POD 签字',fileIds:[]}});
  expect(s().delivered).toMatchObject({receiver:'客户仓库'});
 });
 it('refuses a later arrival when POD was recorded first, but permits a truthful earlier backfill',()=>{
  const f=setup();terms(f);const id=shipment(f),s=()=>f.root.fulfillment.shipments.find(x=>x.id===id)!;
  s().state='departed';s().departedAt='2026-10-10T08:00:00.000Z';
  f.run({type:'fulfillment.shipments.deliver',payload:{id,at:'2026-10-12T08:00:00Z',receiver:'客户仓库',evidence:'客户签收原件',fileIds:[]}});
  const before=structuredClone(f.root),pod=structuredClone(s().delivered);
  expect(()=>f.run({type:'fulfillment.shipments.arrive',payload:{id,at:'2026-10-13T08:00:00Z',evidence:'时间矛盾的到港通知'}})).toThrow('到港不得晚于客户签收');
  expect(f.root).toEqual(before);
  f.run({type:'fulfillment.shipments.arrive',payload:{id,at:'2026-10-11T08:00:00Z',evidence:'后补承运到港原件'}});
  expect(s().arrival?.at).toBe('2026-10-11T08:00:00.000Z');expect(s().delivered).toEqual(pod);
 });
 it('adds amendments to a cleared declaration and lets a not-yet-departed shipment withdraw it',()=>{
  const f=setup();terms(f);const id=shipment(f);
  const logistics={...f.ctx,can:(scope:string)=>scope==='customs:clear'};
  f.root.fulfillment.customs.push({id:'cus',shipmentId:id,code:'CUS-1',status:'cleared',declarationNo:'D1',broker:'B',hsCode:'6203',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-12',clearedAt:'2026-10-12',evidence:'放行',fileIds:[],note:''} as never);
  expect(()=>f.run({type:'fulfillment.customs.amend',payload:{id:'cus',kind:'amend',reason:'无权改单',fileIds:[]}},{...f.ctx,can:(scope:string)=>scope==='customs:write'})).toThrow('后勤/单证');
  expect(()=>f.run({type:'fulfillment.customs.amend',payload:{id:'cus',kind:'attach',reason:'补放行单',fileIds:[]}},logistics)).toThrow('请上传');
  f.run({type:'fulfillment.customs.amend',payload:{id:'cus',kind:'amend',reason:'改毛重，海关回执 R-1',fileIds:[]}},logistics);
  f.run({type:'fulfillment.customs.amend',payload:{id:'cus',kind:'withdraw',reason:'客户取消本票',fileIds:[]}},logistics);
  const c=f.root.fulfillment.customs.find(x=>x.id==='cus')!;
  expect(c.status).toBe('draft');expect(c.amendments!.map(a=>a.kind)).toEqual(['amend','withdraw']);
 });
});

describe('procurement return accounting scenarios',()=>{
 it('multiple partial returns and reversal preserve counted stock and release only uncarried supplier charges',()=>{
  const f=setup(),id=purchase(f);approve(f,id);
  const receiptId=f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:8,rejected:3,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'点收',fileIds:[]}}).id!;
  const before=structuredClone({stock:f.root.fulfillment.stock,received:f.root.fulfillment.purchases[0].received});
  const ret=(quantity:number)=>f.run({type:'fulfillment.procurement.return',payload:{receiptId,quantity,disposition:'noReplace',date:'2026-10-13',evidence:'供应商拒收货退回',deduction:0.2,freight:0.1,freightBy:'supplier'}}).id!;
  const first=ret(1),second=ret(2);
  expect(()=>ret(1)).toThrow('尚可登记退换 0');
  expect(openReturnCharges(f.root,id).map(r=>Math.round(r.amount*100))).toEqual([30,30]);
  const settlement=applyMistCommand(f.root,{type:'payable.settlement.submit',payload:{purchaseId:id,receiptIds:[receiptId]}},f.ctx);f.root=settlement.state;
  expect(openReturnCharges(f.root,id)).toEqual([]);
  expect(()=>f.run({type:'fulfillment.procurement.return.reverse',payload:{receiptId,returnId:first,reason:'数量有误'}})).toThrow('已带入结算');
  f.root=applyMistCommand(f.root,{type:'payable.settlement.cancel',payload:{id:settlement.result.id!,reason:'先纠正退货'}},f.ctx).state;
  for(const returnId of [first,second])f.run({type:'fulfillment.procurement.return.reverse',payload:{receiptId,returnId,reason:'纠正退货登记'}});
  expect(openReturnCharges(f.root,id)).toEqual([]);
  expect({stock:f.root.fulfillment.stock,received:f.root.fulfillment.purchases[0].received}).toEqual(before);
  expect(f.root.fulfillment.receipts.find(r=>r.id===receiptId)).toMatchObject({quantity:8,rejected:3});
  expect(ret(3)).toBeTruthy();
 });
 it('refuses cancellation after processing delivery even when no warehouse stock was created',()=>{
  const f=setup(),id=purchase(f,'processing');approve(f,id);
  f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:4,rejected:0,destination:'supplier',location:'加工厂',date:'2026-10-13',evidence:'加工回交',fileIds:[]}});
  expect(f.root.fulfillment.stock).toEqual([]);
  expect(()=>applyMistCommand(f.root,{type:'payable.purchase.cancel',payload:{purchaseId:id,reason:'不能抹掉已执行合同'}},f.ctx)).toThrow('已有收货记录');
 });
 it('refuses cancellation after final production completion without a receipt',()=>{
  const f=setup(),id=purchase(f,'processing');approve(f,id);
  f.run({type:'fulfillment.production.complete',payload:{productionId:f.root.productions[0].id,quantity:10,sizeQuantities:[{size:'M',quantity:10}],date:'2026-10-13',evidence:'工厂最终完工',fileIds:[]}});
  expect(f.root.fulfillment.receipts).toEqual([]);
  expect(()=>applyMistCommand(f.root,{type:'payable.purchase.cancel',payload:{purchaseId:id,reason:'不能按未执行取消'}},f.ctx)).toThrow('已有最终完工记录');
 });
});

it('actual shipment save enforces overship approval, including rejection and reapplication',()=>{
 const f=professionalFixture(),{productionId,purchaseId}=f.released();
 f.receiveAndComplete(productionId,purchaseId,11);
 f.run({type:'fulfillment.production.acceptCompletion',payload:{productionId,note:'客户接受最终 11 件'}});
 const request=()=>f.run({type:'order.governance.requestOverShip',payload:{orderId:f.orderId,lineId:f.state.orderLines[0].id,quantity:11,reason:'客户追加接受'}});
 const decide=(decision:'approved'|'rejected')=>{
  const row=f.state.orderLines[0].overShips!.at(-1)!;
  f.run({type:'order.governance.decide',payload:{id:f.orderId+'#overship:'+row.id,decision,note:'核对客户要求'}},{...f.context,actorId:'reviewer'});
 };
 expect(()=>f.shipment(productionId,11)).toThrow('超出允许溢装');
 request();expect(()=>f.shipment(productionId,11)).toThrow('超出允许溢装');
 decide('rejected');expect(()=>f.shipment(productionId,11)).toThrow('超出允许溢装');
 request();decide('approved');expect(f.shipment(productionId,11)).toBeTruthy();
});

describe('往来冻结的下单与在途边界', () => {
 it('客户冻结拒绝新订单，解冻恢复；原订单保持不变', () => {
  const f=setup(),customerId=f.root.orders[0].customerId;
  const apply=(command:Parameters<typeof applyMistCommand>[1])=>{const next=applyMistCommand(f.root,command,f.ctx);f.root=next.state;return next.result;};
  const id=String(apply({type:'market.relation.save',payload:{input:{name:'',category:'Customer',customerId,supplierId:'',country:'',address:'',aliases:[]}}}).id);
  const existing=structuredClone(f.root.orders);
  const command={type:'order.create' as const,payload:{type:'garment' as const,customerId,season:'AW',currency:'USD',due:'2026-12-01',ownerId:'business',lines:[{fulfillmentMode:'trims_cmt' as const,cmtIncludedItems:[],name:'场景衬衫',style:'HOLD-1',img:'coat' as const,qty:10,unit:'件',price:12}]}};
  apply({type:'market.relation.hold',payload:{id,frozen:true,reason:'账期待核实'}});
  expect(()=>apply(command)).toThrow(/往来已冻结/);
  expect(f.root.orders).toEqual(existing);
  apply({type:'market.relation.hold',payload:{id,frozen:false,reason:'账期已核实'}});
  expect(apply(command).orderId).toBeTruthy();
  expect(f.root.orders).toHaveLength(existing.length+1);
 });
 it('供应商冻结拒绝新增采购，但已有合同仍可按既定规则收货；解冻恢复新增', () => {
  const f=setup(),purchaseId=purchase(f);approve(f,purchaseId);
  const supCtx={...f.ctx,can:(scope:string)=>scope==='products:write'||scope==='sample:room:write'||scope==='suppliers:write'};
  const apply=(command:Parameters<typeof applyMistCommand>[1])=>{const next=applyMistCommand(f.root,command,supCtx);f.root=next.state;return next.result;};
  const id=String(apply({type:'market.relation.save',payload:{input:{name:'',category:'Supplier',customerId:'',supplierId:'supplier',country:'',address:'',aliases:[]}}}).id);
  apply({type:'market.relation.hold',payload:{id,frozen:true,reason:'新增采购待核实'}});
  expect(()=>purchase(f)).toThrow(/往来已冻结/);
  f.run({type:'fulfillment.procurement.receive',payload:{id:purchaseId,quantity:2,rejected:0,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'冻结前合同实际收货',fileIds:[]}});
  expect(f.root.fulfillment.purchases.find(p=>p.id===purchaseId)?.received).toBe(2);
  const existing=structuredClone(f.root.fulfillment.purchases.find(p=>p.id===purchaseId));
  expect(existing?.state).toBe('approved');
  apply({type:'market.relation.hold',payload:{id,frozen:false,reason:'核实完成'}});
  expect(purchase(f)).toBeTruthy();
  expect(f.root.fulfillment.purchases.find(p=>p.id===purchaseId)).toEqual(existing);
 });
});

describe('sample borrower account binding',()=>{
 it('binds the borrower rather than the lending operator and leaves ambiguous names unbound',()=>{
  const f=setup();const id=f.run({type:'fulfillment.samples.create',payload:{name:'面料实物',category:'面料',form:'米样',quantity:10,unit:'米',location:'A',size:'',color:'',source:{kind:'manual',description:'实际来样'},fileIds:[],note:''}}).id!;
  const payload={id,kind:'lend' as const,quantity:1,person:'借用同事',location:'外借',note:'',expectedReturn:'2026-10-15'};
  const directory=[...f.ctx.members!,{id:'borrower',name:'借用同事',active:true,groups:[] as ('fabric'|'garment')[]}];
  const loan=f.run({type:'fulfillment.samples.move',payload},{...f.ctx,members:directory}).id!;
  expect(f.root.fulfillment.sampleMovements.find(m=>m.id===loan)).toMatchObject({borrowerId:'borrower',actor:'业务员',expectedReturn:'2026-10-15'});
  const ambiguous=f.run({type:'fulfillment.samples.move',payload},{...f.ctx,members:[...directory,{id:'duplicate',name:'借用同事',active:true,groups:[]}]}).id!;
  expect(f.root.fulfillment.sampleMovements.find(m=>m.id===ambiguous)?.borrowerId).toBe('');
  const sameNames=[...directory,{id:'duplicate',name:'借用同事',active:true,groups:[] as ('fabric'|'garment')[]}];
  const bound=f.run({type:'fulfillment.samples.move',payload:{...payload,borrowerId:'duplicate',person:'伪造显示名'}},{...f.ctx,members:sameNames}).id!;
  expect(f.root.fulfillment.sampleMovements.find(m=>m.id===bound)).toMatchObject({borrowerId:'duplicate',person:'借用同事'});
  const before=structuredClone(f.root);
  expect(()=>f.run({type:'fulfillment.samples.move',payload:{...payload,borrowerId:'foreign'}},{...f.ctx,members:directory})).toThrow(/本公司/);
  expect(()=>f.run({type:'fulfillment.samples.move',payload:{...payload,borrowerId:'duplicate'}},{...f.ctx,members:[...directory,{id:'duplicate',name:'停用人',active:false,groups:[]}]})).toThrow(/停用/);
  expect(f.root).toEqual(before);
 });
 it('deletes unmoved or scrapped samples without external custody/QC and blocks protected samples',()=>{
  const f=setup();
  const s1=f.run({type:'fulfillment.samples.create',payload:{name:'误登样',category:'面料',form:'米样',quantity:2,unit:'米',location:'A',size:'',color:'',source:{kind:'manual',description:'误登'},fileIds:[],note:''}}).id!;
  f.run({type:'fulfillment.samples.delete',payload:{id:s1,reason:'登记重复'}});
  expect(f.root.fulfillment.samples.some(s=>s.id===s1)).toBe(false);
  expect(f.root.fulfillment.sampleMovements.some(m=>m.sampleId===s1)).toBe(false);
  expect(f.root.events.some(e=>e.entityType==='sample'&&e.entityId===s1&&e.text.includes('删除样品'))).toBe(true);

  const s2=f.run({type:'fulfillment.samples.create',payload:{name:'废弃样',category:'面料',form:'色样',quantity:1,unit:'份',location:'A',size:'',color:'',source:{kind:'manual',description:'留样'},fileIds:[],note:''}}).id!;
  f.run({type:'fulfillment.samples.move',payload:{id:s2,kind:'scrap',quantity:1,person:'',location:'',note:'剪坏废弃'}});
  expect(f.root.fulfillment.samples.find(s=>s.id===s2)?.available).toBe(0);
  f.run({type:'fulfillment.samples.delete',payload:{id:s2,reason:'清理已报废'}});
  expect(f.root.fulfillment.samples.some(s=>s.id===s2)).toBe(false);
  expect(f.root.fulfillment.sampleMovements.some(m=>m.sampleId===s2)).toBe(false);

  const s3=f.run({type:'fulfillment.samples.create',payload:{name:'外借样',category:'面料',form:'米样',quantity:2,unit:'米',location:'A',size:'',color:'',source:{kind:'manual',description:'借出测试'},fileIds:[],note:''}}).id!;
  f.run({type:'fulfillment.samples.move',payload:{id:s3,kind:'lend',quantity:1,person:'同事',location:'外借',note:''}});
  expect(()=>f.run({type:'fulfillment.samples.delete',payload:{id:s3}})).toThrow(/借出/);

  const sQc=f.run({type:'fulfillment.samples.create',payload:{name:'有QC样',category:'面料',form:'米样',quantity:1,unit:'米',location:'A',size:'',color:'',source:{kind:'manual',description:'待检'},fileIds:[],note:''}}).id!;
  f.root.fulfillment.qcTasks.push({id:'qc-link',code:'QC-L',sampleId:sQc,domain:'fabric',kind:'sample',source:{kind:'version',devId:'d',versionId:'v'},factory:'厂',location:'A',contact:'',due:'2026-10-20',state:'waiting',reportIds:[],createdAt:f.ctx.now} as any);
  expect(()=>f.run({type:'fulfillment.samples.delete',payload:{id:sQc}})).toThrow(/QC/);

  const sBasis=f.run({type:'fulfillment.samples.create',payload:{name:'定口径样',category:'面料',form:'船样',quantity:1,unit:'米',location:'A',size:'',color:'',source:{kind:'manual',description:'船样'},fileIds:[],note:''}}).id!;
  f.root.fulfillment.samples.find(s=>s.id===sBasis)!.shippingQuantityBasis={kind:'independent',evidence:'ok',independentSource:'extra',fileIds:[],actor:'业务员',at:f.ctx.now,sourceSnapshot:{shipmentId:'sh',shipmentRevision:1}} as any;
  expect(()=>f.run({type:'fulfillment.samples.delete',payload:{id:sBasis}})).toThrow(/数量口径/);
 });
 it('disambiguates duplicate order line styles and exposes production and purchase codes in source labels',()=>{
  const f=setup();
  const orderId='ord-fab',lineA='line-a',lineB='line-b',lineC='line-c';
  f.root.orders.push({id:orderId,code:'SO-F-2026-0001',type:'fabric'} as any);
  f.root.orderLines.push(
   {id:lineA,orderId,name:'藏青斜纹',style:'144750',qty:100,unit:'米',price:20,img:'swatch',made:0,qc:0} as any,
   {id:lineB,orderId,name:'米白斜纹',style:'144750',qty:100,unit:'米',price:20,img:'swatch',made:0,qc:0} as any,
   {id:lineC,orderId,name:'米白斜纹',style:'144750',qty:100,unit:'米',price:20,img:'swatch',made:0,qc:0} as any,
  );
  f.root.fulfillment.purchases.push(
   {id:'po-1',code:'PO-2026-0001'} as any,
   {id:'po-2',code:'PO-2026-0002'} as any,
  );
  f.root.productions.push(
   {id:'prod-1',orderId,lineId:lineA,order:'SO-F-2026-0001',code:'PROD-1',sourcePurchaseId:'po-1',name:'藏青斜纹',factory:'华东染厂',qty:100,due:'2026-12-01',pct:0,img:'swatch',col:'cut'} as any,
   {id:'prod-2',orderId,lineId:lineB,order:'SO-F-2026-0001',code:'PROD-2',name:'米白斜纹',factory:'苏南染厂',qty:100,due:'2026-12-01',pct:0,img:'swatch',col:'cut'} as any,
  );
  expect(fulfillmentSourceObjectTitle(f.root,{kind:'orderLine',orderId,lineId:lineA,productionId:'prod-1'})).toBe('144750 · 藏青斜纹');
  expect(fulfillmentBranchCode(f.root,'prod-1')).toBe('PO-2026-0001');
  expect(fulfillmentBranchCode(f.root,'prod-2')).toBe('PROD-2');
  expect(fulfillmentSourceLabel(f.root,{kind:'orderLine',orderId,lineId:lineA,productionId:'prod-1'})).toBe('SO-F-2026-0001 · PO-2026-0001');
  expect(fulfillmentSourceLabel(f.root,{kind:'orderLine',orderId,lineId:lineB,productionId:'prod-2'})).toBe('SO-F-2026-0001 · PROD-2');
  expect(fulfillmentSourceLabel(f.root,{kind:'orderLine',orderId,lineId:lineC})).toBe('SO-F-2026-0001 · 144750');
 });
 it('blocks scrapping samples with active QC and allows cancelling unreported QC tasks to unlock scrap/delete',()=>{
  const f=setup();
  const sid=f.run({type:'fulfillment.samples.create',payload:{name:'待检样',category:'面料',form:'米样',quantity:2,unit:'米',location:'A',size:'',color:'',source:{kind:'manual',description:'留样'},fileIds:[],note:''}}).id!;
  f.root.devs.push({id:'dev-qc',code:'DEV-QC',values:{domain:'fabric'},versionIds:['ver-qc']} as any);
  f.root.versions.push({id:'ver-qc',devId:'dev-qc',label:'V1',returnedAt:f.ctx.now} as any);
  const sVer=f.run({type:'fulfillment.samples.create',payload:{name:'返样布',category:'面料',form:'米样',quantity:1,unit:'米',location:'A',size:'',color:'',source:{kind:'version',devId:'dev-qc',versionId:'ver-qc'},fileIds:[],note:''}}).id!;
  const qcId=f.run({type:'fulfillment.qc.request',payload:{source:{kind:'version',devId:'dev-qc',versionId:'ver-qc'},sampleId:sVer,domain:'fabric',kind:'sample',factory:'染厂',location:'A',contact:'',due:'2026-10-20'}}).id!;
  expect(()=>f.run({type:'fulfillment.samples.move',payload:{id:sVer,kind:'scrap',quantity:1,person:'',location:'',note:'误操作'}})).toThrow(/未完成的 QC/);
  expect(()=>f.run({type:'fulfillment.samples.delete',payload:{id:sVer}})).toThrow(/QC/);
  f.run({type:'fulfillment.qc.cancel',payload:{id:qcId,reason:'样品登记有误需清理',sourceKind:'version'}});
  expect(f.root.fulfillment.qcTasks.some(t=>t.id===qcId)).toBe(false);
  f.run({type:'fulfillment.samples.move',payload:{id:sVer,kind:'scrap',quantity:1,person:'',location:'',note:'报废'}});
  f.run({type:'fulfillment.samples.delete',payload:{id:sVer,reason:'清理'}});
  expect(f.root.fulfillment.samples.some(s=>s.id===sVer)).toBe(false);
  void sid;

  const qcReported=f.run({type:'fulfillment.qc.request',payload:{source:{kind:'version',devId:'dev-qc',versionId:'ver-qc'},sampleId:f.run({type:'fulfillment.samples.create',payload:{name:'返样布2',category:'面料',form:'米样',quantity:1,unit:'米',location:'A',size:'',color:'',source:{kind:'version',devId:'dev-qc',versionId:'ver-qc'},fileIds:[],note:''}}).id!,domain:'fabric',kind:'sample',factory:'染厂',location:'A',contact:'',due:'2026-10-20'}}).id!;
  f.root.fulfillment.qcTasks.find(t=>t.id===qcReported)!.state='reported';
  expect(()=>f.run({type:'fulfillment.qc.cancel',payload:{id:qcReported,sourceKind:'version'}})).toThrow(/当前状态/);
 });
 it('allows deleting a cancelled purchase with no external receipts, payables, or active production records',()=>{
  const f=setup();
  const id='po-del-1', branchId='prod-del-1';
  f.root.fulfillment.purchases.push({id,code:'CG-F-2612-099',orderId:'ord-1',lineId:'line-1',kind:'material',domain:'fabric',supplierId:'sup-1',supplier:'染厂',description:'测试面料',quantity:100,unit:'米',price:20,currency:'CNY',due:'2026-12-30',terms:'月结',destination:'仓库',note:'',fileIds:[],state:'approved',requesterId:'u1',createdBy:'业务员',createdAt:f.ctx.now,reviewerIds:[],configVersions:{},received:0});
  expect(()=>f.run({type:'fulfillment.procurement.delete',payload:{id}})).toThrow(/仅已取消/);
  f.root.fulfillment.purchases.find(p=>p.id===id)!.state='cancelled';
  f.root.productions.push({id:branchId,sourcePurchaseId:id,code:'FUL-CG-F-2612-099',orderId:'ord-1',lineId:'line-1',order:'SO-F-26-001',name:'测试面料',factory:'染厂',qty:100,due:'2026-12-30',pct:0,img:'swatch',col:'cut',closed:{at:f.ctx.now,actor:'业务员',reason:'取消'}} as any);
  f.root.fulfillment.receipts.push({id:'rcpt-1',purchaseId:id} as any);
  expect(()=>f.run({type:'fulfillment.procurement.delete',payload:{id}})).toThrow(/收货/);
  f.root.fulfillment.receipts=f.root.fulfillment.receipts.filter(r=>r.id!=='rcpt-1');
  // 关联的已关闭分支上存在 QC 与未流转样品时，删除已取消采购单应一并级联清理
  f.root.fulfillment.qcTasks.push({id:'qc-del-1',code:'QC-2612-099',kind:'production',domain:'fabric',source:{kind:'orderLine',orderId:'ord-1',lineId:'line-1',productionId:branchId},factory:'染厂',location:'A',contact:'',due:'2026-12-20',requestedBy:'业务员',assignee:'',state:'pending',reportIds:['qcr-del-1'],createdAt:f.ctx.now} as any);
  f.root.fulfillment.qcReports.push({id:'qcr-del-1',taskId:'qc-del-1',result:'pass'} as any);
  f.root.fulfillment.samples.push({id:'smp-del-1',code:'SMP-2612-099',source:{kind:'orderLine',orderId:'ord-1',lineId:'line-1',productionId:branchId}} as any);
  f.run({type:'fulfillment.procurement.delete',payload:{id}});
  expect(f.root.fulfillment.purchases.some(p=>p.id===id)).toBe(false);
  expect(f.root.productions.some(b=>b.id===branchId)).toBe(false);
  expect(f.root.fulfillment.qcTasks.some(t=>t.id==='qc-del-1')).toBe(false);
  expect(f.root.fulfillment.qcReports.some(r=>r.id==='qcr-del-1')).toBe(false);
  expect(f.root.fulfillment.samples.some(s=>s.id==='smp-del-1')).toBe(false);
 });
});

describe('Wave 1 supply chain & QC hardening',()=>{
 it('blocks procurement.rejectReceived beyond unreserved freeQuantity (P0-3)',()=>{
  const f=setup(),poId=purchase(f);approve(f,poId);
  const receiptId=f.run({type:'fulfillment.procurement.receive',payload:{id:poId,quantity:10,rejected:0,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'点收',fileIds:[]}}).id!;
  const stock=f.root.fulfillment.stock[0];
  f.run({type:'fulfillment.stock.reserve',payload:{stockId:stock.id,orderId:f.root.orders[0].id,lineId:f.root.orderLines[0].id,quantity:7,purpose:'大货预留'}});
  expect(()=>f.run({type:'fulfillment.procurement.rejectReceived',payload:{receiptId,quantity:4,location:'拒收区',evidence:'抽检不良'}})).toThrow('未预留可用库存不足');
  f.run({type:'fulfillment.procurement.rejectReceived',payload:{receiptId,quantity:3,location:'拒收区',evidence:'退回未预留部分'}});
  expect(f.root.fulfillment.stock[0].available).toBe(7);
 });

 it('prevents duplicate customs records on the same shipment and enforces customs:clear on submitted->draft and amend (P0-4, P1-2)',()=>{
  const f=setup();terms(f);const shId=shipment(f);
  const salesOnly={...f.ctx,can:(scope:string)=>scope==='customs:write'};
  const logistics={...f.ctx,can:(scope:string)=>scope==='customs:clear'};
  const cId=f.run({type:'fulfillment.customs.save',payload:{shipmentId:shId,status:'draft',declarationNo:'',broker:'报关行',hsCode:'',origin:'CN',tradeMode:'FOB',declaredAt:'',clearedAt:'',evidence:'',fileIds:[],note:''}},salesOnly).id!;
  expect(()=>f.run({type:'fulfillment.customs.save',payload:{shipmentId:shId,status:'draft',declarationNo:'',broker:'报关行2',hsCode:'',origin:'CN',tradeMode:'FOB',declaredAt:'',clearedAt:'',evidence:'',fileIds:[],note:''}},logistics)).toThrow(expect.objectContaining({code:'CONFLICT'}));
  f.run({type:'fulfillment.customs.save',payload:{id:cId,shipmentId:shId,status:'submitted',declarationNo:'D-1',broker:'报关行',hsCode:'6203',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-13',clearedAt:'',evidence:'已报',fileIds:[],note:''}},logistics);
  // Sales cannot revert submitted customs back to draft
  expect(()=>f.run({type:'fulfillment.customs.save',payload:{id:cId,shipmentId:shId,status:'draft',declarationNo:'D-1',broker:'报关行',hsCode:'6203',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-13',clearedAt:'',evidence:'',fileIds:[],note:''}},salesOnly)).toThrow('退回草稿须由后勤/单证');
  // Logistics can revert submitted customs back to draft
  f.run({type:'fulfillment.customs.save',payload:{id:cId,shipmentId:shId,status:'draft',declarationNo:'D-1',broker:'报关行',hsCode:'6203',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-13',clearedAt:'',evidence:'',fileIds:[],note:''}},logistics);
  expect(f.root.fulfillment.customs.find(c=>c.id===cId)!.status).toBe('draft');
 });

 it('blocks saving and issuing DFT for internal or free replacement orders (P1-5)',()=>{
  const f=setup();terms(f);const shId=shipment(f);
  f.root.files.push({id:'dft-file',name:'dft.pdf',mimeType:'application/pdf',size:10,storageKey:'ws/dft',createdAt:f.ctx.now});
  f.root.orders[0].governance!.contract.kind='internal';
  expect(()=>f.run({type:'fulfillment.documents.save',payload:{shipmentId:shId,orderId:f.root.orders[0].id,type:'DFT',number:'DFT-1',title:'汇票',dueDate:'',content:'汇票',fileIds:['dft-file']}})).toThrow('内部或免费补发');
  f.root.orders[0].governance!.contract.kind='external';
  const dftId=f.run({type:'fulfillment.documents.save',payload:{shipmentId:shId,orderId:f.root.orders[0].id,type:'DFT',number:'DFT-1',title:'汇票',dueDate:'',content:'汇票',fileIds:['dft-file']}}).id!;
  (f.root.orders[0] as any).replacementSource={claimId:'cl-1',dispositionId:'d-1',sourceOrderId:'orig'};
  expect(()=>f.run({type:'fulfillment.documents.issue',payload:{id:dftId}})).toThrow('内部或免费补发');
 });

 it('blocks production QC gate when a patrol is blocked, blocks qc.report on cancelled orders and departed shipping samples (P1-6)',()=>{
  const f=setup();terms(f);const poId=purchase(f,'processing');approve(f,poId);
  const branch=f.root.productions[0];
  f.run({type:'fulfillment.procurement.receive',payload:{id:poId,quantity:4,rejected:0,destination:'warehouse',location:'成品仓',date:'2026-10-13',evidence:'加工回交',fileIds:[]}});
  expect(f.root.fulfillment.stock[0]).toMatchObject({available:0,locked:4,pendingBranchQc:true});
  f.run({type:'fulfillment.production.complete',payload:{productionId:branch.id,quantity:10,sizeQuantities:[{size:'M',quantity:10}],date:'2026-10-13',evidence:'完工',fileIds:[]}});
  const patrolId=f.run({type:'fulfillment.qc.patrol',payload:{productionId:branch.id,purpose:'突击巡检',location:'车间',contact:'',due:'2026-10-13'}},{...f.ctx,can:scope=>scope==='qc:inspect'||scope==='qc:garment_chain:write'}).id!;
  f.run({type:'fulfillment.qc.report',payload:{id:patrolId,domain:'garment',result:'reject',report:'PATROL-NOK',opinion:'车缝不良',measurements:[],fileIds:[],reviewedAt:f.ctx.now}});

  // Failed patrol blocks requireProductionQc even after production QC passes (keeps processing return stock locked)
  const pqcId=f.run({type:'fulfillment.qc.request',payload:{source:{kind:'orderLine',orderId:branch.orderId,lineId:branch.lineId,productionId:branch.id},domain:'garment',kind:'production',factory:'工厂',location:'车间',contact:'',due:'2026-10-13'}}).id!;
  f.run({type:'fulfillment.qc.claim',payload:{id:pqcId,domain:'garment'}});
  f.run({type:'fulfillment.qc.report',payload:{id:pqcId,domain:'garment',result:'pass',report:'PQC-1',opinion:'尾检通过',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'抽检'}],fileIds:[],reviewedAt:f.ctx.now}});
  expect(f.root.fulfillment.stock[0]).toMatchObject({available:0,locked:4,pendingBranchQc:true});
  // Passing patrol + business continue releases the gate and unlocks processing return stock
  f.run({type:'fulfillment.qc.report',payload:{id:patrolId,domain:'garment',result:'pass',report:'PATROL-OK',opinion:'整改复验通过',measurements:[],fileIds:[],reviewedAt:f.ctx.now}});
  expect(f.root.fulfillment.stock[0]).toMatchObject({available:0,locked:4,pendingBranchQc:true});
  f.run({type:'fulfillment.qc.continue',payload:{id:patrolId,note:'业务确认恢复'}});
  expect(f.root.fulfillment.stock[0]).toMatchObject({available:4,locked:0});

  // Departed shipping sample cannot have its QC overwritten
  const shId=shipment(f);
  const shipSample=f.root.fulfillment.samples.find(s=>s.role==='shipping'&&s.shipmentId===shId)!;
  const shipQc=f.root.fulfillment.qcTasks.find(t=>t.sampleId===shipSample.id)!;
  f.root.fulfillment.shipments.find(s=>s.id===shId)!.state='departed';
  expect(()=>f.run({type:'fulfillment.qc.report',payload:{id:shipQc.id,domain:'garment',result:'reject',report:'LATE-EDIT',opinion:'事后改写',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'reject',evidence:'改写'}],fileIds:[],reviewedAt:f.ctx.now}})).toThrow('已离港');

  // Cancelled order blocks qc.report
  f.root.orders[0].governance!.status='cancelled';
  expect(()=>f.run({type:'fulfillment.qc.report',payload:{id:pqcId,domain:'garment',result:'pass',report:'CANCELLED-QC',opinion:'取消单补录',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'抽检'}],fileIds:[],reviewedAt:f.ctx.now}})).toThrow('已取消');
 });

 it('maintains onHand on inventory.move, permits post-departure external doc void without reverting departed state, and aligns IQC/quarantine conditional approval (P2-1, P2-3, P2-4)',()=>{
  const f=setup();terms(f);const poId=purchase(f);approve(f,poId);
  f.root.fulfillment.purchases.find(p=>p.id===poId)!.iqcRequired=true;
  f.run({type:'fulfillment.procurement.receive',payload:{id:poId,quantity:10,rejected:0,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'收货',fileIds:[]}});
  const stockId=f.root.fulfillment.stock[0].id;f.root.fulfillment.stock[0].onHand=10;
  const iqcTask=f.root.fulfillment.qcTasks.find(t=>t.kind==='incoming')!;
  f.run({type:'fulfillment.qc.claim',payload:{id:iqcTask.id,domain:'garment'}});
  // IQC conditional enters awaiting_business and requires business qc.continue before incoming.close
  f.run({type:'fulfillment.qc.report',payload:{id:iqcTask.id,domain:'garment',result:'conditional',report:'IQC-COND',opinion:'轻微色差有保留通过',measurements:[],fileIds:[],reviewedAt:f.ctx.now}});
  expect(f.root.fulfillment.qcTasks.find(t=>t.id===iqcTask.id)!.state).toBe('awaiting_business');
  expect(()=>f.run({type:'fulfillment.qc.incoming.close',payload:{id:iqcTask.id,evidence:'未经业务直接放行'}})).toThrow('有保留通过');
  f.run({type:'fulfillment.qc.continue',payload:{id:iqcTask.id,note:'业务确认接受'}});
  f.run({type:'fulfillment.qc.incoming.close',payload:{id:iqcTask.id,evidence:'业务同意后放行'}});
  expect(f.root.fulfillment.stock.find(s=>s.id===stockId)).toMatchObject({available:10,locked:0,onHand:10});

  // inventory.move maintains onHand on issue, return and move
  const procId=purchase(f,'processing');approve(f,procId);
  const targetProd=f.root.productions.find(p=>p.sourcePurchaseId===procId)!.id;
  const issueId=f.run({type:'fulfillment.inventory.move',payload:{id:stockId,kind:'issue',targetProductionId:targetProd,quantity:6,person:'工厂',location:'车间',note:'领料'}}).id!;
  expect(f.root.fulfillment.stock.find(s=>s.id===stockId)).toMatchObject({available:4,onHand:4});
  f.run({type:'fulfillment.inventory.move',payload:{id:stockId,kind:'move',quantity:2,location:'B-1',person:'仓管',note:'移位'}});
  expect(f.root.fulfillment.stock.find(s=>s.id===stockId)!.onHand).toBe(4);
  f.run({type:'fulfillment.inventory.move',payload:{id:stockId,kind:'return',issueId,quantity:2,person:'工厂',location:'上海仓',note:'余料退回'}});
  expect(f.root.fulfillment.stock.find(s=>s.id===stockId)).toMatchObject({available:6,onHand:6});

  // Post-departure external document void is allowed and never reverts departed state
  f.run({type:'fulfillment.production.complete',payload:{productionId:targetProd,quantity:10,sizeQuantities:[{size:'M',quantity:10}],date:'2026-10-13',evidence:'完工',fileIds:[]}});
  const shId=shipment(f);
  f.root.files.push({id:'bl-file',name:'bl.pdf',mimeType:'application/pdf',size:10,storageKey:'ws/bl',createdAt:f.ctx.now});
  const blId=f.run({type:'fulfillment.documents.save',payload:{shipmentId:shId,orderId:'',type:'BL',number:'BL-1',title:'提单',dueDate:'',content:'原件',fileIds:['bl-file']}}).id!;
  f.run({type:'fulfillment.documents.archiveExternal',payload:{id:blId,issuer:'COSCO',at:f.ctx.now,evidence:'船公司签发'}});
  const shBefore=f.root.fulfillment.shipments.find(s=>s.id===shId)!;
  shBefore.state='departed';shBefore.departedAt=f.ctx.now;shBefore.documentsSentAt=f.ctx.now;
  f.run({type:'fulfillment.documents.void',payload:{id:blId,reason:'船公司改单重发提单'}});
  const shAfter=f.root.fulfillment.shipments.find(s=>s.id===shId)!;
  expect(f.root.fulfillment.documents.find(d=>d.id===blId)!.status).toBe('void');
  expect(shAfter.state).toBe('departed');
  expect(shAfter.documentsSentAt).toBe(f.ctx.now);
 });

 it('blocks customs.amend on cancelled shipments, tightens changeFee and sample fee validation, and uses BigInt lineAmountMinor in purchase amendments',()=>{
  const f=setup();terms(f);const id=shipment(f);
  const logistics={...f.ctx,can:(scope:string)=>scope==='customs:clear'};
  // 1. updateTransport changeFee: reject invalid currency and >2 decimal or negative amounts
  f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'BK-1',plannedDate:'2026-10-30',note:'首次订舱'}});
  expect(()=>f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'BK-2',plannedDate:'2026-11-01',note:'改船',changeFee:{amount:150,currency:'US'}}})).toThrow('三位英文字母');
  expect(()=>f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'BK-2',plannedDate:'2026-11-01',note:'改船',changeFee:{amount:150,currency:'RMB1'}}})).toThrow('三位英文字母');
  expect(()=>f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'BK-2',plannedDate:'2026-11-01',note:'改船',changeFee:{amount:12.3456,currency:'USD'}}})).toThrow('两位小数');
  expect(()=>f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'BK-2',plannedDate:'2026-11-01',note:'改船',changeFee:{amount:-10,currency:'USD'}}})).toThrow('正数');
  f.run({type:'fulfillment.shipments.updateTransport',payload:{id,booking:'BK-2',plannedDate:'2026-11-01',note:'甩柜改船',changeFee:{amount:12.35,currency:'eur'}}});
  expect(f.root.fulfillment.shipments.find(s=>s.id===id)!.bookingChanges).toEqual([expect.objectContaining({from:'BK-1',to:'BK-2',fee:{amount:12.35,currency:'EUR'}})]);

  // 2. customs.amend blocked for cancelled shipments across amend / attach / withdraw
  f.root.files.push({id:'cus-att',name:'att.pdf',mimeType:'application/pdf',size:10,storageKey:'ws/att',createdAt:f.ctx.now});
  f.root.fulfillment.customs.push({id:'cus-cancel',shipmentId:id,code:'CUS-C',status:'cleared',declarationNo:'D-C',broker:'B',hsCode:'6203',origin:'CN',tradeMode:'FOB',declaredAt:'2026-10-12',clearedAt:'2026-10-12',evidence:'放行',fileIds:[],note:''} as never);
  f.root.fulfillment.shipments.find(s=>s.id===id)!.state='cancelled';
  const beforeCancel=structuredClone(f.root);
  for(const kind of ['amend','attach','withdraw'] as const){
   expect(()=>f.run({type:'fulfillment.customs.amend',payload:{id:'cus-cancel',kind,reason:'已取消出运尝试操作',fileIds:['cus-att']}},logistics)).toThrow('已取消出运');
  }
  expect(f.root).toEqual(beforeCancel);

  // 3. sample send fee rejects >2 decimal amounts without silent rounding
  const sampleId=f.run({type:'fulfillment.samples.create',payload:{name:'寄样校验样',category:'成衣',form:'参考样',quantity:1,unit:'件',location:'A',size:'M',color:'蓝',source:{kind:'manual',description:'测试'},fileIds:[],note:''}}).id!;
  expect(()=>f.run({type:'fulfillment.samples.move',payload:{id:sampleId,kind:'send',quantity:1,person:'客户',location:'',note:'',fee:{amount:12.3456,currency:'CNY'}} as never})).toThrow('两位小数');
  expect(()=>f.run({type:'fulfillment.samples.move',payload:{id:sampleId,kind:'send',quantity:1,person:'客户',location:'',note:'',fee:{amount:-5,currency:'CNY'}} as never})).toThrow('正数');
  f.run({type:'fulfillment.samples.move',payload:{id:sampleId,kind:'send',quantity:1,person:'客户',location:'',note:'',fee:{amount:25.5,currency:'usd'}} as never});
  expect(f.root.fulfillment.sampleMovements.find(m=>m.sampleId===sampleId&&m.kind==='send')!.fee).toEqual({amount:25.5,currency:'USD'});

  // 4. purchaseAmendmentProblem aligns with BigInt lineAmountMinor (1.005 * 7 = 7.04, not float 7.03)
  const poId=purchase(f,'material');approve(f,poId);
  const po=f.root.fulfillment.purchases.find(p=>p.id===poId)!;
  po.unit='米';po.quantity=2;po.price=7;
  f.root.payables={bills:[{id:'b-prec',code:'AP-1',supplierId:po.supplierId,supplier:po.supplier,invoiceNo:'INV-P',invoiceDate:'2026-10-12',currency:po.currency,amount:7.05,taxAmount:0,taxRate:'0%',lines:[{purchaseId:po.id,purchaseCode:po.code,kind:'material',amount:7.05}],terms:[],due:'2026-11-12',dueBasis:'',fileIds:[],note:'',state:'open',registeredAt:f.ctx.now,registeredBy:'林'}],payments:[],allocations:[],plans:[],requests:[],reversals:[],settlements:[],deductions:[],prepaymentMoves:[]};
  expect(()=>f.run({type:'fulfillment.procurement.amend',payload:{id:po.id,quantity:1.005,price:7,due:po.due,reason:'核减至 1.005 米',evidence:'供应商确认函',fileIds:[]}})).toThrow('低于已登记的供应商票据');
  f.root.payables.bills[0].amount=7.04;f.root.payables.bills[0].lines[0].amount=7.04;
  expect(()=>f.run({type:'fulfillment.procurement.amend',payload:{id:po.id,quantity:1.005,price:7,due:po.due,reason:'核减至 1.005 米',evidence:'供应商确认函',fileIds:[]}})).not.toThrow();
 });

 it('blocks procurement amendment after final settlement, below net prepaid (including transfers & in-flight requests), or below confirmed+pending settlements, and guards CI void with active credit check',()=>{
  const reviewer=(f:ReturnType<typeof setup>)=>({...f.ctx,actorId:'reviewer',actorName:'批准人'});
  const amendCmd=(id:string,quantity:number,price:number,due:string)=>({type:'fulfillment.procurement.amend',payload:{id,quantity,price,due,reason:'合同变更',evidence:'供应商确认',fileIds:[]}} as const);

  // 1) confirmed && final 最终结算阻断（提交与批准两道关，冲回最终结算后放行）
  {
   const f=setup();const id=purchase(f,'material');approve(f,id);
   const po=f.root.fulfillment.purchases.find(p=>p.id===id)!;
   po.quantity=10;po.price=100;
   const pendingAmendId=f.run(amendCmd(id,12,100,po.due)).id!;
   f.root.payables!.settlements!.push({
    id:'st-final',code:'ST-F1',purchaseId:id,purchaseCode:po.code,supplierId:po.supplierId,supplier:po.supplier,
    currency:po.currency,unit:po.unit,price:100,receiptIds:[],quantity:10,rejected:0,amount:1000,final:true,
    disputes:[],note:'',fileIds:[],state:'confirmed',submitterId:'business',submittedBy:'顾言',submittedAt:f.ctx.now,
    confirmation:{actorId:'fin',actor:'林舒',at:f.ctx.now,suggestedPrepayment:0,prepaymentApplied:0,adjustReason:'',note:''},
   });
   // 审批时重新核对：已有最终结算则拒绝批准
   expect(()=>f.run({type:'fulfillment.procurement.amend.decide',payload:{id:pendingAmendId,decision:'approved',note:'同意'}},reviewer(f))).toThrow('最终结算');
   f.run({type:'fulfillment.procurement.amend.withdraw',payload:{id:pendingAmendId}});
   // 提交时直接拦截（即使只改交期）
   expect(()=>f.run(amendCmd(id,10,100,'2026-11-15'))).toThrow('最终结算');
   // 财务冲回最终结算后恢复可变更
   f.root.payables!.settlements![0].state='reversed';
   expect(()=>f.run(amendCmd(id,10,100,'2026-11-15'))).not.toThrow();
  }

  // 2) 净持有预付款倒挂阻断（转入预付无计划、转入冲回/转出扣减、审批中/已批待付预付申请、已付不重复计算）
  {
   const f=setup();const id=purchase(f,'material');approve(f,id);
   const po=f.root.fulfillment.purchases.find(p=>p.id===id)!;
   po.quantity=10;po.price=100; // 合同总额 1000
   // 场景 A：无付款计划，仅由其他合同转入预付 600
   f.root.payables!.prepaymentMoves!.push({
    id:'pm-in',code:'PM-1',kind:'transfer',purchaseId:'po-old',purchaseCode:'PO-OLD',targetPurchaseId:id,targetPurchaseCode:po.code,
    supplierId:po.supplierId,supplier:po.supplier,currency:po.currency,amount:600,date:'2026-10-12',reference:'',reason:'旧单转入',at:f.ctx.now,actor:'林舒',
   });
   expect(()=>f.run(amendCmd(id,5,100,po.due))).toThrow('净持有预付款'); // 500 < 600 阻断
   // 场景 B：叠加一笔审批中预付申请 200 -> 净预付 800
   f.root.payables!.requests!.push({
    id:'pr-pending',code:'PR-1',purpose:'prepayment',supplierId:po.supplierId,supplier:po.supplier,currency:po.currency,amount:200,
    purchaseId:id,purchaseCode:po.code,lines:[],reason:'追加预付',fileIds:[],requesterId:'business',requester:'顾言',submittedAt:f.ctx.now,
    reviewerIds:['reviewer'],snapshot:[],state:'pending',paymentHistory:[],
   });
   expect(()=>f.run(amendCmd(id,7,100,po.due))).toThrow('净持有预付款'); // 700 < 800 阻断
   // 场景 C：该预付申请变为已付（paid）+ 登记对应实付 200（不可双倍算成 1000）+ 本合同转出 100 -> 净预付 = 600 + 200 - 100 = 700
   f.root.payables!.requests![0].state='paid';
   f.root.payables!.payments.push({
    id:'sp-pre-1',paymentId:'v-pre-1',code:'PAY-P1',supplierId:po.supplierId,supplier:po.supplier,date:'2026-10-13',
    amount:200,currency:po.currency,reference:'PRE-1',fileIds:[],note:'',createdAt:f.ctx.now,actor:'林舒',purpose:'prepayment',purchaseId:id,requestId:'pr-pending',
   });
   f.root.payables!.prepaymentMoves!.push({
    id:'pm-out',code:'PM-2',kind:'refund',purchaseId:id,purchaseCode:po.code,
    supplierId:po.supplierId,supplier:po.supplier,currency:po.currency,amount:100,date:'2026-10-13',reference:'REF-1',reason:'部分退回',at:f.ctx.now,actor:'林舒',
   });
   expect(()=>f.run(amendCmd(id,6,100,po.due))).toThrow('净持有预付款'); // 600 < 700 阻断
   expect(()=>f.run(amendCmd(id,7,100,po.due))).not.toThrow(); // 700 == 700 放行（验证无双倍计算）
  }

  // 3) pending 待复核结算：数量与金额均不得低于 已确认 + 待复核结算合计
  {
   const f=setup();const id=purchase(f,'material');approve(f,id);
   const po=f.root.fulfillment.purchases.find(p=>p.id===id)!;
   po.quantity=10;po.price=100;po.received=4;
   f.root.payables!.settlements!.push(
    {
     id:'st-c',code:'ST-C1',purchaseId:id,purchaseCode:po.code,supplierId:po.supplierId,supplier:po.supplier,
     currency:po.currency,unit:po.unit,price:100,receiptIds:[],quantity:4,rejected:0,amount:400,final:false,
     disputes:[],note:'',fileIds:[],state:'confirmed',submitterId:'business',submittedBy:'顾言',submittedAt:f.ctx.now,
     confirmation:{actorId:'fin',actor:'林舒',at:f.ctx.now,suggestedPrepayment:0,prepaymentApplied:0,adjustReason:'',note:''},
    },
    {
     id:'st-p',code:'ST-P1',purchaseId:id,purchaseCode:po.code,supplierId:po.supplierId,supplier:po.supplier,
     currency:po.currency,unit:po.unit,price:100,receiptIds:[],quantity:3,rejected:0,amount:350,final:false,
     disputes:[],note:'',fileIds:[],state:'pending',submitterId:'business',submittedBy:'顾言',submittedAt:f.ctx.now,
    },
   );
   // 数量 6 < 已确认(4) + 待复核(3) = 7（即使 p.received 仅 4）-> 阻断
   expect(()=>f.run(amendCmd(id,6,100,po.due))).toThrow('待复核结算合计');
   // 数量 7 满足数量，但金额 700 < 已确认(400) + 待复核(350) = 750 -> 阻断
   expect(()=>f.run(amendCmd(id,7,100,po.due))).toThrow('待复核结算合计');
   // 数量 8（金额 800 >= 750）-> 放行
   expect(()=>f.run(amendCmd(id,8,100,po.due))).not.toThrow();
  }

  // 4) fulfillment.documents.void：仅活跃贷项抵扣阻断 CI 作废，已冲回退款的失效记录不阻断
  {
   const f=setup();terms(f);const shId=shipment(f);
   const ciId=document(f,shId,'CI');
   const issued=f.run({type:'fulfillment.documents.issue',payload:{id:ciId}});
   const invId=issued.invoiceId!;
   f.root.payments.push(
    {id:'pay-ci-1',code:'PV-CI-1',date:'2026-10-13',payee:'客户',amount:50,currency:'USD',ref:'CN退款'},
    {id:'pay-ci-rev',code:'PAY-CI-REV',date:'2026-10-13',payee:'客户',amount:-50,currency:'USD',ref:'冲回 PV-CI-1 · 退票',reversalOf:'pay-ci-1'},
   );
   f.root.platform.creditApplications.push({id:'ca-ci-rev',creditId:'cn-ci',invoiceId:invId,paymentId:'pay-ci-1',amount:50,at:f.ctx.now,actor:'林舒'} as any);
   // 失效记录不阻断 CI 作废
   f.run({type:'fulfillment.documents.void',payload:{id:ciId,reason:'仅存在已冲回贷项记录，允许作废'}});
   expect(f.root.invoices.find(i=>i.id===invId)!.voidedAt).toBeTruthy();

   // 有效贷项抵扣仍严格阻断 CI 作废
   const ciId2=document(f,shId,'CI');
   const invId2=f.run({type:'fulfillment.documents.issue',payload:{id:ciId2}}).invoiceId!;
   f.root.platform.creditApplications.push({id:'ca-ci-live',creditId:'cn-ci',invoiceId:invId2,amount:50,at:f.ctx.now,actor:'林舒'} as any);
   expect(()=>f.run({type:'fulfillment.documents.void',payload:{id:ciId2,reason:'尝试作废已有贷项抵扣 CI'}})).toThrow('已有收款、索赔或贷项事实');
  }
 });

 it('采购 V1 提级后撤回改价重提 V2：旧提级自动清理且 V2 回到直管上属待办并支持重新提级',()=>{
  const f=setup();
  const multiCtx:MistContext={
   ...f.ctx,
   members:[
    {id:'business',name:'业务员',active:true,groups:['fabric','garment']},
    {id:'reviewer',name:'张主管',active:true,groups:['fabric','garment']},
    {id:'gm',name:'顾总',active:true,groups:['fabric','garment']},
   ],
   authority:{
    supplier:{
     'supplierCommitment.approvers.purchase.garment':{version:3,userIds:['reviewer','gm']},
     'supplierCommitment.approvers.processing.garment':{version:4,userIds:['reviewer','gm']},
    },
   },
  };
  const id=purchase(f,'material');
  const reviewId=`procurement:${id}`;
  const t1='2026-10-13T10:00:00Z';
  const t2='2026-10-13T11:00:00Z';

  // V1 提交并由直管审批人 reviewer 提级上报给 gm
  f.root=applyMistCommand(f.root,{type:'fulfillment.procurement.submit',payload:{id}},{...multiCtx,now:t1}).state;
  f.root=applyMistCommand(f.root,{type:'review.escalate',payload:{reviewId,reason:'V1 单价偏高请顾总审批'}},{...multiCtx,now:t1,actorId:'reviewer',actorName:'张主管'}).state;
  const escV1=f.root.reviewEscalations?.[reviewId];
  expect(escV1).toMatchObject({reviewId,escalatedBy:'reviewer',submittedAt:t1});
  const taskV1=getFulfillmentReviews(f.root).find(t=>t.id===reviewId)!;
  expect(resolveReviewQueueRole(taskV1,'gm',Date.parse(t1),escV1)).toBe('escalated');
  expect(canEscalateReview(taskV1,'reviewer',escV1)).toBe(false);

  // 申请人撤回 V1 -> 旧提级记录自动清理
  f.root=applyMistCommand(f.root,{type:'fulfillment.procurement.withdraw',payload:{id}},{...multiCtx,now:'2026-10-13T10:30:00Z'}).state;
  expect(f.root.reviewEscalations?.[reviewId]).toBeUndefined();

  // 修改单价后重提 V2 -> 回到直管上属 reviewer 主责、gm 退回 higher_standby 且可重新提级
  const p=f.root.fulfillment.purchases.find(item=>item.id===id)!;
  f.root=applyMistCommand(f.root,{type:'fulfillment.procurement.save',payload:{...p,price:1.8}},{...multiCtx,now:'2026-10-13T10:45:00Z'}).state;
  f.root=applyMistCommand(f.root,{type:'fulfillment.procurement.submit',payload:{id}},{...multiCtx,now:t2}).state;
  const taskV2=getFulfillmentReviews(f.root).find(t=>t.id===reviewId)!;
  expect(taskV2.submittedAt).toBe(t2);
  expect(resolveReviewQueueRole(taskV2,'reviewer',Date.parse(t2),f.root.reviewEscalations?.[reviewId])).toBe('primary');
  expect(resolveReviewQueueRole(taskV2,'gm',Date.parse(t2),f.root.reviewEscalations?.[reviewId])).toBe('higher_standby');
  expect(canEscalateReview(taskV2,'reviewer',f.root.reviewEscalations?.[reviewId])).toBe(true);

  // 即使历史残留一条旧轮次 submittedAt=t1 的提级记录，V2 也不受串扰且允许 review.escalate 覆盖
  expect(resolveReviewQueueRole(taskV2,'gm',Date.parse(t2),escV1)).toBe('higher_standby');
  expect(canEscalateReview(taskV2,'reviewer',escV1)).toBe(true);
  f.root.reviewEscalations={...(f.root.reviewEscalations||{}),[reviewId]:escV1!};
  f.root=applyMistCommand(f.root,{type:'review.escalate',payload:{reviewId,reason:'V2 仍需顾总确认'}},{...multiCtx,now:t2,actorId:'reviewer',actorName:'张主管'}).state;
  expect(f.root.reviewEscalations?.[reviewId]).toMatchObject({escalatedBy:'reviewer',submittedAt:t2,reason:'V2 仍需顾总确认'});

  // 退回重提 V3 时，procurement.submit 亦自动清理上一轮提级记录
  f.root=applyMistCommand(f.root,{type:'fulfillment.procurement.decide',payload:{id,decision:'rejected',note:'再议价'}},{...multiCtx,now:'2026-10-13T11:30:00Z',actorId:'gm',actorName:'顾总'}).state;
  const p2=f.root.fulfillment.purchases.find(item=>item.id===id)!;
  f.root=applyMistCommand(f.root,{type:'fulfillment.procurement.save',payload:{...p2,price:1.5}},{...multiCtx,now:'2026-10-13T11:40:00Z'}).state;
  f.root=applyMistCommand(f.root,{type:'fulfillment.procurement.submit',payload:{id}},{...multiCtx,now:'2026-10-13T12:00:00Z'}).state;
  expect(f.root.reviewEscalations?.[reviewId]).toBeUndefined();
 });

 it('Wave 29 Track 2 (P1-3): blocks customs amend on filed/approved/received rebate claims, dispatches finance review task on draft claims, and allows withdrawn claims',()=>{
  const f=setup();terms(f);const id=shipment(f);
  const logistics={...f.ctx,can:(scope:string)=>scope==='customs:clear'};
  f.root.files.push({id:'cus-att',name:'att.pdf',mimeType:'application/pdf',size:10,storageKey:'ws/att',createdAt:f.ctx.now});
  f.root.fulfillment.customs.push({id:'cus-reb',shipmentId:id,code:'DEC-2610-001',status:'cleared',declarationNo:'220120260001',broker:'报关行',hsCode:'6203310000',origin:'中国',tradeMode:'FOB',declaredAt:'2026-10-12',clearedAt:'2026-10-12',evidence:'海关放行',fileIds:[],note:''} as never);
  const makeClaim=(claimId:string,code:string,state:string,receipts:any[]=[])=>({
   id:claimId,code,customsId:'cus-reb',customsCode:'DEC-2610-001',declarationNo:'220120260001',shipmentId:id,shipmentCode:'SHP-1',
   orderIds:[f.orderId],hsCode:'6203310000',exportDate:'2026-10-12',rateId:'r1',rate:'13',lines:[],taxable:10000,expected:1300,
   filedAt:'2026-10-13',batchRef:'B-1',fileIds:[],note:'',state,receipts,createdAt:f.ctx.now,actor:'财务',
  });

  // 1) 已申报（filed）退税单阻断改单，不污染状态
  f.root.exportRebate={rates:[],claims:[makeClaim('rb-filed','RB-2026-0001','filed') as any]};
  const beforeFiled=structuredClone(f.root);
  expect(()=>f.run({type:'fulfillment.customs.amend',payload:{id:'cus-reb',kind:'amend',reason:'更正毛重',fileIds:[]}},logistics)).toThrow(/撤回退税申报后再办理改单/);
  expect(f.root).toEqual(beforeFiled);
  // 补充附件（attach）不受退税互锁误拦
  f.run({type:'fulfillment.customs.amend',payload:{id:'cus-reb',kind:'attach',reason:'补放行单扫描件',fileIds:['cus-att']}},logistics);

  // 2) 已核准（approved）退税单同样阻断改单
  f.root.exportRebate={rates:[],claims:[makeClaim('rb-approved','RB-2026-0002','approved') as any]};
  expect(()=>f.run({type:'fulfillment.customs.amend',payload:{id:'cus-reb',kind:'amend',reason:'更正品名',fileIds:[]}},logistics)).toThrow(/撤回退税申报后再办理改单/);

  // 3) 已收退税（received）退税单阻断改单，提示财务先冲回到账并撤回
  f.root.exportRebate={rates:[],claims:[makeClaim('rb-rec','RB-2026-0003','received',[{id:'rc-1',receiptId:'r-1',receiptCode:'BR-1',amount:1300,date:'2026-10-13',at:f.ctx.now,actor:'财务'}]) as any]};
  const beforeRec=structuredClone(f.root);
  expect(()=>f.run({type:'fulfillment.customs.amend',payload:{id:'cus-reb',kind:'amend',reason:'更正箱数',fileIds:[]}},logistics)).toThrow(/冲回到账并撤回退税申报后再办理改单/);
  expect(f.root).toEqual(beforeRec);

  // 4) 草稿（draft）退税单允许改单，并自动派发财务复核待办（tax:write），重复改单不重复建待办
  f.root.exportRebate={rates:[],claims:[makeClaim('rb-draft','RB-2026-0004','draft') as any]};
  f.run({type:'fulfillment.customs.amend',payload:{id:'cus-reb',kind:'amend',reason:'草稿期海关回执更正净重',fileIds:[]}},logistics);
  const reviewTasks=f.root.tasks.filter(t=>t.kind==='customs-amend-rebate:cus-reb:rb-draft');
  expect(reviewTasks).toHaveLength(1);
  expect(reviewTasks[0]).toMatchObject({done:false,permission:'tax:write',target:{view:'customs',id:'cus-reb',section:'rebate'}});
  expect(reviewTasks[0].title).toContain('RB-2026-0004');
  f.run({type:'fulfillment.customs.amend',payload:{id:'cus-reb',kind:'amend',reason:'再次更正',fileIds:[]}},logistics);
  expect(f.root.tasks.filter(t=>t.kind==='customs-amend-rebate:cus-reb:rb-draft')).toHaveLength(1);

  // 5) 已撤回（withdrawn）退税单不误拦，也不再新增退税复核待办
  f.root.exportRebate={rates:[],claims:[makeClaim('rb-withdrawn','RB-2026-0005','withdrawn') as any]};
  f.run({type:'fulfillment.customs.amend',payload:{id:'cus-reb',kind:'amend',reason:'退税已撤回后办理改单',fileIds:[]}},logistics);
  expect(f.root.tasks.some(t=>t.kind==='customs-amend-rebate:cus-reb:rb-withdrawn')).toBe(false);
 });

 it('Wave 65-Fix-B P1-5 & P2-13: clears documentsSentAt on shipment edit, rejects earlier sent timestamps, and rejects explicit zero move quantity',()=>{
  // 1) P1-5: shipments.save clears stale documentsSentAt while keeping documentDispatches for audit history
  const f=setup();terms(f);const shId=shipment(f);
  const sh=f.root.fulfillment.shipments.find(s=>s.id===shId)!;
  const oldSentAt='2026-10-13T06:00:00.000Z';
  const laterSentAt='2026-10-13T07:00:00.000Z';
  sh.state='ready';
  sh.documentsSentAt=oldSentAt;
  sh.documentDispatches=[{id:'disp-1',at:oldSentAt,actor:'顾言',documentIds:['doc-old']}];
  const line=sh.lines[0];
  f.run({type:'fulfillment.shipments.save',payload:{id:shId,consignee:sh.consignee,mode:sh.mode,portOfLoading:sh.portOfLoading,portOfDischarge:sh.portOfDischarge,incoterm:sh.incoterm,plannedDate:sh.plannedDate,booking:'BK-EDIT',lines:[{orderId:line.orderId,lineId:line.lineId,productionId:line.productionId,quantity:line.quantity,factoryConfirmedAt:line.factoryConfirmedAt}],note:'改订舱',fileIds:[]}});
  const shEdited=f.root.fulfillment.shipments.find(s=>s.id===shId)!;
  expect(shEdited.state).toBe('preparing');
  expect(shEdited.documentsSentAt).toBeUndefined();
  expect(shEdited.documentDispatches).toHaveLength(1);
  expect(()=>f.run({type:'fulfillment.shipments.depart',payload:{id:shId,at:laterSentAt,evidence:'尝试用旧发送时间离港',fileIds:[]}})).toThrow('对客发送');

  // 2) P2-13: shipments.sent refuses overwriting documentsSentAt with an earlier timestamp
  f.root.fulfillment.documents.push(
   {id:'doc-ci',shipmentId:shId,orderId:line.orderId,type:'CI',number:'CI-1',title:'CI',dueDate:'',content:'',fileIds:[],status:'issued',version:1} as any,
   {id:'doc-pl',shipmentId:shId,orderId:'',type:'PL',number:'PL-1',title:'PL',dueDate:'',content:'',fileIds:[],status:'issued',version:1} as any,
  );
  shEdited.state='ready';
  f.run({type:'fulfillment.shipments.sent',payload:{id:shId,at:laterSentAt,channel:'email'}});
  expect(f.root.fulfillment.shipments.find(s=>s.id===shId)!.documentsSentAt).toBe(laterSentAt);
  const dispatchesBefore=f.root.fulfillment.shipments.find(s=>s.id===shId)!.documentDispatches!.length;
  expect(()=>f.run({type:'fulfillment.shipments.sent',payload:{id:shId,at:oldSentAt,channel:'email'}})).toThrow('不得早于已登记发送时间');
  expect(f.root.fulfillment.shipments.find(s=>s.id===shId)!.documentsSentAt).toBe(laterSentAt);
  expect(f.root.fulfillment.shipments.find(s=>s.id===shId)!.documentDispatches).toHaveLength(dispatchesBefore);
  f.run({type:'fulfillment.shipments.sent',payload:{id:shId,at:f.ctx.now,channel:'email'}});
  expect(f.root.fulfillment.shipments.find(s=>s.id===shId)!.documentsSentAt).toBe(new Date(f.ctx.now).toISOString());
  expect(f.root.fulfillment.shipments.find(s=>s.id===shId)!.documentDispatches).toHaveLength(dispatchesBefore+1);

  // 3) P2-13: inventory.move (kind='move') rejects explicit quantity: 0 while preserving omitted quantity full-position move
  const poId=purchase(f);approve(f,poId);
  f.run({type:'fulfillment.procurement.receive',payload:{id:poId,quantity:10,rejected:0,destination:'warehouse',location:'A-1',date:'2026-10-13',evidence:'收货',fileIds:[]}});
  const stockId=f.root.fulfillment.stock[0].id;
  expect(()=>f.run({type:'fulfillment.inventory.move',payload:{id:stockId,kind:'move',quantity:0,location:'B-1',person:'仓管',note:'零数量'}})).toThrow('正数');
  expect(fulfillmentPositions(f.root.fulfillment.stock[0])).toEqual([{location:'A-1',available:10}]);
  f.run({type:'fulfillment.inventory.move',payload:{id:stockId,kind:'move',location:'B-1',person:'仓管',note:'整仓移位'}});
  expect(fulfillmentPositions(f.root.fulfillment.stock[0])).toEqual([{location:'B-1',available:10}]);
 });

 it('W93 B1/S4/NICE: rejects duplicate active external archive, rejects active invoice code collision while setting customerId, and avoids EX code reuse after deletion',()=>{
  const f=setup();terms(f);const shId=shipment(f);
  f.root.files.push({id:'ext-file',name:'ext.pdf',mimeType:'application/pdf',size:10,storageKey:'ws/ext',createdAt:f.ctx.now});

  // B1: archiveExternal enforces one active issued version per document family (BL/CO/OTHER)
  const bl1=f.run({type:'fulfillment.documents.save',payload:{shipmentId:shId,orderId:'',type:'BL',number:'BL-1',title:'提单1',dueDate:'',content:'原件1',fileIds:['ext-file']}}).id!;
  const bl2=f.run({type:'fulfillment.documents.save',payload:{shipmentId:shId,orderId:'',type:'BL',number:'BL-2',title:'提单2',dueDate:'',content:'原件2',fileIds:['ext-file'],baseDocumentId:bl1}}).id!;
  f.run({type:'fulfillment.documents.archiveExternal',payload:{id:bl1,issuer:'COSCO',at:f.ctx.now,evidence:'首次归档'}});
  expect(()=>f.run({type:'fulfillment.documents.archiveExternal',payload:{id:bl2,issuer:'COSCO',at:f.ctx.now,evidence:'重复归档'}})).toThrowError(expect.objectContaining({code:'PRECONDITION',message:'相同来源已有有效版本，请先作废'}));
  expect(f.root.fulfillment.documents.find(d=>d.id===bl2)?.status).toBe('draft');

  // Unrelated OTHER families may both be archived, while a second version of the same family is blocked
  const otherA=f.run({type:'fulfillment.documents.save',payload:{shipmentId:shId,orderId:'',type:'OTHER',number:'OTH-A1',title:'外部A',dueDate:'',content:'A',fileIds:['ext-file']}}).id!;
  const otherA2=f.run({type:'fulfillment.documents.save',payload:{shipmentId:shId,orderId:'',type:'OTHER',number:'OTH-A2',title:'外部A v2',dueDate:'',content:'A2',fileIds:['ext-file'],baseDocumentId:otherA}}).id!;
  const otherB=f.run({type:'fulfillment.documents.save',payload:{shipmentId:shId,orderId:'',type:'OTHER',number:'OTH-B1',title:'外部B',dueDate:'',content:'B',fileIds:['ext-file']}}).id!;
  f.run({type:'fulfillment.documents.archiveExternal',payload:{id:otherA,issuer:'SGS',at:f.ctx.now,evidence:'A归档'}});
  f.run({type:'fulfillment.documents.archiveExternal',payload:{id:otherB,issuer:'BV',at:f.ctx.now,evidence:'B归档'}});
  expect(()=>f.run({type:'fulfillment.documents.archiveExternal',payload:{id:otherA2,issuer:'SGS',at:f.ctx.now,evidence:'A2重复归档'}})).toThrow('相同来源已有有效版本，请先作废');
  f.run({type:'fulfillment.documents.void',payload:{id:bl1,reason:'改单重归档'}});
  f.run({type:'fulfillment.documents.archiveExternal',payload:{id:bl2,issuer:'COSCO',at:f.ctx.now,evidence:'作废后重归档'}});
  expect(f.root.fulfillment.documents.find(d=>d.id===bl2)?.status).toBe('issued');

  // S4: CI issue rejects active invoice code collision (case-insensitive) with CONFLICT and sets customerId
  const order=f.root.orders[0], line=f.root.orderLines[0];
  f.root.invoices.push({id:'existing-inv',code:'ci-dup',orderId:'other-order',order:'SO-OTHER',customer:'Other',due:'2026-11-01',amount:1,open:0,currency:'USD',financeStatus:'pending'});
  const ciDup=f.run({type:'fulfillment.documents.save',payload:{shipmentId:shId,orderId:order.id,type:'CI',number:'CI-DUP',title:'重复号CI',dueDate:'2026-11-01',content:'CI',fileIds:['ext-file']}}).id!;
  expect(()=>f.run({type:'fulfillment.documents.issue',payload:{id:ciDup}})).toThrowError(expect.objectContaining({code:'CONFLICT',message:'发票编号已使用'}));
  expect(f.root.fulfillment.documents.find(d=>d.id===ciDup)?.status).toBe('draft');
  // Voiding the colliding invoice allows issuing CI with the same code and populates customerId
  f.root.invoices.find(i=>i.id==='existing-inv')!.voidedAt=f.ctx.now;
  f.run({type:'fulfillment.documents.issue',payload:{id:ciDup}});
  const issuedInv=f.root.invoices.find(i=>i.sourceDocumentId===ciDup)!;
  expect(issuedInv.code).toBe('CI-DUP');
  expect(issuedInv.customerId).toBe(order.customerId);

  // NICE: EX-YYYY-NNNN uses max existing serial + 1 instead of length + 1
  const year=f.ctx.now.slice(0,4);
  (f.root as any).orderCosts={expenses:[{id:'ex-gap',code:`EX-${year}-0007`,category:'courier',amount:10,currency:'USD',shares:[]}]};
  const orderSample=f.run({type:'fulfillment.samples.create',payload:{name:'订单寄样费',category:'成衣',form:'样衣',quantity:1,unit:'件',location:'A',size:'M',color:'蓝',source:{kind:'orderLine',orderId:order.id,lineId:line.id,productionId:f.root.productions[0].id},role:'pp',fileIds:[],note:''}}).id!;
  f.run({type:'fulfillment.samples.move',payload:{id:orderSample,kind:'send',sendPurpose:'other',quantity:1,person:'客户',location:'',note:'寄送检测留样',fee:{amount:20,currency:'USD'}} as never});
  expect((f.root as any).orderCosts.expenses.at(-1).code).toBe(`EX-${year}-0008`);
 });
 it('preserves rejected vs approved review status when a purchase is subsequently cancelled',()=>{
  const f=setup();
  const rejectedId=purchase(f);
  f.run({type:'fulfillment.procurement.submit',payload:{id:rejectedId}});
  f.run({type:'fulfillment.procurement.decide',payload:{id:rejectedId,decision:'rejected',note:'单价需核对'}},{...f.ctx,actorId:'reviewer',actorName:'审批人'});
  const rejectedPo=f.root.fulfillment.purchases.find(p=>p.id===rejectedId)!;
  rejectedPo.state='cancelled';
  rejectedPo.cancellation={at:f.ctx.now,actor:'业务员',reason:'不再采购',prepaid:0};
  expect(getFulfillmentReviews(f.root).find(r=>r.entityId===rejectedId)?.status).toBe('rejected');

  const approvedId=purchase(f);
  f.run({type:'fulfillment.procurement.submit',payload:{id:approvedId}});
  f.run({type:'fulfillment.procurement.decide',payload:{id:approvedId,decision:'approved',note:'同意'}},{...f.ctx,actorId:'reviewer',actorName:'审批人'});
  const approvedPo=f.root.fulfillment.purchases.find(p=>p.id===approvedId)!;
  approvedPo.state='cancelled';
  approvedPo.cancellation={at:f.ctx.now,actor:'业务员',reason:'取消合同',prepaid:0};
  expect(getFulfillmentReviews(f.root).find(r=>r.entityId===approvedId)?.status).toBe('approved');

  // Cancelled purchase without any approval decision must not fabricate a fake rejected review task
  const undecId=purchase(f);
  const undecPo=f.root.fulfillment.purchases.find(p=>p.id===undecId)!;
  undecPo.submittedAt=f.ctx.now;
  undecPo.state='cancelled';
  delete undecPo.decision;
  expect(getFulfillmentReviews(f.root).some(r=>r.entityId===undecId)).toBe(false);

  // Merged group [p1 rejected+cancelled, p2 pending, p3 pending] uses active primary (p2) so it stays pending
  const g1=purchase(f),g2=purchase(f),g3=purchase(f);
  const baseLine=f.root.orderLines[0],baseSnapLine=f.root.orders[0].governance!.approvedSnapshot!.lines[0];
  [g1,g2,g3].forEach((id,idx)=>{
   const item=f.root.fulfillment.purchases.find(p=>p.id===id)!;
   item.groupId='grp-r2';item.groupCode='PO-GRP-R2';
   if(idx>0){
    const extraLineId=`${baseLine.id}-grp-r2-${idx}`;
    f.root.orderLines.push({...baseLine,id:extraLineId});
    f.root.orders[0].governance!.approvedSnapshot!.lines.push({...baseSnapLine,id:extraLineId});
    item.lineId=extraLineId;
   }
  });
  f.run({type:'fulfillment.procurement.submit',payload:{id:g1}});
  const p1=f.root.fulfillment.purchases.find(p=>p.id===g1)!;
  p1.state='cancelled';
  p1.decision={actorId:'reviewer',actor:'审批人',at:f.ctx.now,decision:'rejected',note:'退回首项'};
  p1.cancellation={at:f.ctx.now,actor:'业务员',reason:'移除首项',prepaid:0};
  const merged=getFulfillmentReviews(f.root).filter(r=>r.kind==='procurement'&&r.title.includes('PO-GRP-R2'));
  expect(merged).toHaveLength(1);
  expect(merged[0]).toMatchObject({id:`procurement:${g2}`,entityId:g2,status:'pending'});

  // When only p2 remains active in the merged group, single-item branch also uses p2 instead of cancelled p1
  const p3=f.root.fulfillment.purchases.find(p=>p.id===g3)!;
  p3.state='cancelled';
  p3.decision={actorId:'reviewer',actor:'审批人',at:f.ctx.now,decision:'rejected',note:'退回末项'};
  const narrowed=getFulfillmentReviews(f.root).filter(r=>r.kind==='procurement'&&(r.entityId===g1||r.entityId===g2||r.entityId===g3));
  expect(narrowed).toHaveLength(1);
  expect(narrowed[0]).toMatchObject({id:`procurement:${g2}`,entityId:g2,status:'pending'});
 });

 it('rejects invalid calendar dates, non-whitelisted formats, non-strings and pre-2000-Shanghai instants while normalizing valid formats',()=>{
  const f=setup(),id=purchase(f);
  f.run({type:'fulfillment.procurement.submit',payload:{id}});
  f.run({type:'fulfillment.procurement.decide',payload:{id,decision:'approved',note:'已核对'}},{...f.ctx,actorId:'reviewer',actorName:'批准人'});
  for(const badAt of ['2026-02-31','2026-02-31T10:00:00Z','2026-2-31','2026/02/31','+002026-02-31','2026-10-12 10:00:00 GMT+9900','2026-10-12T24:00:00Z','2026-10-12T00:00:00+23:59','2026',' 2026-2-31','1999-12-31T15:59:59Z','1999-12-30','0001-01-01']){
   expect(()=>f.run({type:'fulfillment.procurement.send',payload:{id,at:badAt,evidence:'边界测试',fileIds:[]}}),badAt).toThrow('实际线下发出时间格式无效');
  }
  for(const nonString of [null,undefined,12345,{}]){
   expect(()=>f.run({type:'fulfillment.procurement.send',payload:{id,at:nonString as any,evidence:'非字符串测试',fileIds:[]}}),String(nonString)).toThrow('实际线下发出时间未填写或格式无效');
  }
  expect(()=>f.run({type:'fulfillment.procurement.send',payload:{id,at:'a'.repeat(41),evidence:'超长测试',fileIds:[]}})).toThrow('不能超过 40 字');
  expect(()=>f.run({type:'fulfillment.procurement.send',payload:{id,at:'2026-10-13T10:02:00Z',evidence:'未来时间',fileIds:[]}})).toThrow('必须是已发生的实际时间');
  // Valid plain date YYYY-MM-DD, space timestamp, Shanghai 2000-01-01 lower bound, and ISO timestamp normalize cleanly
  const p2=purchase(f),p3=purchase(f),p4=purchase(f);
  for(const [pid,validAt,expected] of [
   [id,'2026-10-12','2026-10-12T00:00:00.000Z'],
   [p2,'2026-10-12 08:30:00Z','2026-10-12T08:30:00.000Z'],
   [p3,'2000-01-01T00:00:00+08:00','1999-12-31T16:00:00.000Z'],
   [p4,'2026-10-13T09:00:00Z','2026-10-13T09:00:00.000Z'],
  ] as const){
   if(pid!==id){
    f.run({type:'fulfillment.procurement.submit',payload:{id:pid}});
    f.run({type:'fulfillment.procurement.decide',payload:{id:pid,decision:'approved',note:'已核对'}},{...f.ctx,actorId:'reviewer',actorName:'批准人'});
   }
   f.run({type:'fulfillment.procurement.send',payload:{id:pid,at:validAt,evidence:'合法格式发出',fileIds:[]}});
   expect(f.root.fulfillment.purchases.find(p=>p.id===pid)?.offlineSend?.at).toBe(expected);
  }
 });

 it('includes QC task code and source label in report, confirm, continue, and incoming release notifications',()=>{
  const f=setup(),o=f.root.orders[0],line=f.root.orderLines[0];
  const qc={...f.ctx,actorId:'qc',actorName:'专业QC'};
  const follower={...f.ctx,actorId:'follower',actorName:'跟单员'};
  const poId=f.run({type:'fulfillment.procurement.save',payload:{orderId:o.id,lineId:line.id,kind:'material',materialKind:'trims',iqcRequired:true,supplierId:'supplier',supplier:'',description:'辅料来料',quantity:10,unit:'件',price:2,currency:'USD',due:'2026-11-01',terms:'月结',destination:'上海仓',note:'',fileIds:[]}}).id!;
  approve(f,poId);
  f.run({type:'fulfillment.procurement.receive',payload:{id:poId,quantity:4,rejected:0,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'收货单',fileIds:[]}});
  const task=f.root.fulfillment.qcTasks.find(t=>t.kind==='incoming')!;
  const sourceLabel=fulfillmentSourceLabel(f.root,task.source);
  f.run({type:'fulfillment.qc.claim',payload:{id:task.id,domain:'garment'}},qc);
  f.run({type:'fulfillment.qc.report',payload:{id:task.id,domain:'garment',result:'conditional',report:'IQC-1',opinion:'色差可接受',measurements:[],fileIds:[],reviewedAt:f.ctx.now}},qc);
  expect(f.root.notifications[0].detail).toBe(`专业QC · ${task.code} · ${sourceLabel}`);
  f.run({type:'fulfillment.qc.continue',payload:{id:task.id,note:'业务接受保留'}},follower);
  expect(f.root.notifications[0].detail).toBe(`跟单员 · ${task.code} · ${sourceLabel}`);
  f.run({type:'fulfillment.qc.incoming.close',payload:{id:task.id,evidence:'允许放行入库'}},qc);
  expect(f.root.notifications[0].detail).toBe(`专业QC · ${task.code} · ${sourceLabel}`);

  f.root.productions.push({id:'prod-notify',code:'PROD-NOTIFY',orderId:o.id,lineId:line.id,order:o.code,name:line.name,factory:'工厂',qty:10,due:'2026-11-01',pct:0,img:'coat',col:'cut'});
  const sampleSource={kind:'orderLine' as const,orderId:o.id,lineId:line.id,productionId:'prod-notify'};
  const sampleId=f.run({type:'fulfillment.samples.create',payload:{name:'确认样',category:'成衣',form:'实物',quantity:1,unit:'件',size:'M',color:'蓝',location:'样品室',source:sampleSource,role:'pp',note:'',fileIds:[]}}).id!;
  const sampleTaskId=f.run({type:'fulfillment.qc.request',payload:{source:sampleSource,sampleId,kind:'sample',domain:'garment',factory:'工厂',location:'现场',contact:'',due:'2026-10-13'}}).id!;
  const sampleTask=f.root.fulfillment.qcTasks.find(t=>t.id===sampleTaskId)!;
  f.run({type:'fulfillment.qc.claim',payload:{id:sampleTaskId,domain:'garment'}},qc);
  const transferCtx={...qc,members:[...(qc.members??[]),{id:'qc-2',name:'质检乙',active:true,groups:['garment']}],authority:{...qc.authority,qcAssigneeIds:{garment:['qc','qc-2']}}};
  f.run({type:'fulfillment.qc.reschedule',payload:{id:sampleTaskId,domain:'garment',due:'2026-10-15',reason:'排期调整'}},transferCtx);
  expect(f.root.notifications[0].detail).toBe(`专业QC · ${sampleTask.code} · ${fulfillmentSourceLabel(f.root,sampleTask.source)}`);
  f.run({type:'fulfillment.qc.transfer',payload:{id:sampleTaskId,domain:'garment',assigneeId:'qc-2',reason:'交接复检'}},transferCtx);
  expect(f.root.notifications[0].detail).toBe(`专业QC · ${sampleTask.code} · ${fulfillmentSourceLabel(f.root,sampleTask.source)}`);
  const qc2={...qc,actorId:'qc-2',actorName:'质检乙'};
  f.run({type:'fulfillment.qc.report',payload:{id:sampleTaskId,domain:'garment',result:'pass',report:'S-1',opinion:'合格',measurements:[],sizeChecks:[{size:'M',inspected:1,result:'pass',evidence:'抽检1件'}],fileIds:[],reviewedAt:f.ctx.now}},qc2);
  expect(f.root.notifications[0].detail).toBe(`质检乙 · ${sampleTask.code} · ${fulfillmentSourceLabel(f.root,sampleTask.source)}`);
  f.run({type:'fulfillment.qc.confirm',payload:{id:sampleTaskId,result:'approved',note:'客户确认'}},follower);
  expect(f.root.notifications[0].detail).toBe(`跟单员 · ${sampleTask.code} · ${fulfillmentSourceLabel(f.root,sampleTask.source)}`);
 });

 it('guards fulfillment.procurement.return.reverse against reversed receipts and unapproved purchases',()=>{
  const expectPrecondition=(fn:()=>unknown,snippet:string)=>{
   let caught:any;
   try{fn();}catch(err){caught=err;}
   expect(caught).toBeTruthy();
   expect(caught.code).toBe('PRECONDITION');
   expect(caught.message).toContain(snippet);
  };
  const f=setup(),id=purchase(f);
  approve(f,id);
  const rid=f.run({type:'fulfillment.procurement.receive',payload:{id,quantity:8,rejected:3,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'收货单',fileIds:[]}}).id!;
  const r1=f.run({type:'fulfillment.procurement.return',payload:{receiptId:rid,quantity:1,disposition:'replace',date:'2026-10-13',evidence:'退货单 RT-A'}}).id!;
  const r2=f.run({type:'fulfillment.procurement.return',payload:{receiptId:rid,quantity:1,disposition:'noReplace',date:'2026-10-13',evidence:'退货单 RT-B'}}).id!;

  // Happy path: approved purchase and active receipt can reverse return.
  f.run({type:'fulfillment.procurement.return.reverse',payload:{receiptId:rid,returnId:r1,reason:'录错数量'}});
  expect(f.root.fulfillment.receipts.find(r=>r.id===rid)!.returns!.find(x=>x.id===r1)!.reversed?.reason).toBe('录错数量');

  // Reversed receipt rejects return reversal with PRECONDITION.
  const receipt=f.root.fulfillment.receipts.find(r=>r.id===rid)!;
  receipt.reversed={at:'2026-10-14T10:00:00Z',actor:'经办人',reason:'误登记收货'};
  expectPrecondition(()=>f.run({type:'fulfillment.procurement.return.reverse',payload:{receiptId:rid,returnId:r2,reason:'尝试冲回'}}),'该收货记录已冲回');
  expect(f.root.fulfillment.receipts.find(r=>r.id===rid)!.returns!.find(x=>x.id===r2)!.reversed).toBeUndefined();

  // Unapproved purchase rejects return reversal with PRECONDITION.
  delete receipt.reversed;
  const p=f.root.fulfillment.purchases.find(x=>x.id===id)!;
  for(const badState of ['draft','pending','rejected','cancelled'] as const){
   p.state=badState;
   expectPrecondition(()=>f.run({type:'fulfillment.procurement.return.reverse',payload:{receiptId:rid,returnId:r2,reason:'非批准冲回'}}),'仅已批准采购可冲回退换');
   expect(f.root.fulfillment.receipts.find(r=>r.id===rid)!.returns!.find(x=>x.id===r2)!.reversed).toBeUndefined();
  }
 });
});

describe('fulfillment payload guards (W111)', () => {
  const badValues: unknown[] = [undefined, null, [], 'bad'];

  it('fails closed on invalid payloads and missing qc.request source in fulfillmentCommandPermission', () => {
    const checkValidation = (command: unknown) => {
      try {
        fulfillmentCommandPermission(command as FulfillmentCommand);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
    };
    for (const type of ['fulfillment.qc.claim', 'fulfillment.qc.report', 'fulfillment.qc.transfer', 'fulfillment.qc.reschedule', 'fulfillment.qc.cancel', 'fulfillment.customs.save'] as const) {
      for (const payload of badValues) checkValidation({ type, payload });
    }
    for (const payload of badValues) checkValidation({ type: 'fulfillment.qc.request', payload });
    for (const source of badValues) checkValidation({ type: 'fulfillment.qc.request', payload: { source, domain: 'garment' } });
    expect(fulfillmentCommandPermission({ type: 'fulfillment.qc.request', payload: { source: { kind: 'version' } } } as unknown as FulfillmentCommand)).toBe('products:write');
    expect(fulfillmentCommandPermission({ type: 'fulfillment.qc.request', payload: { source: { kind: 'orderLine' } } } as unknown as FulfillmentCommand)).toBe('orders:write');
    expect(fulfillmentCommandPermission({ type: 'fulfillment.customs.save', payload: { status: 'submitted' } } as unknown as FulfillmentCommand)).toBe('customs:clear');
    expect(fulfillmentCommandPermission({ type: 'fulfillment.customs.save', payload: { status: 'draft' } } as unknown as FulfillmentCommand)).toBe('customs:write');
  });

  it('rejects non-record payloads in applyFulfillmentCommand without mutating state', () => {
    const f = setup();
    delete (f.root as any).fulfillment;
    const before = structuredClone(f.root);
    for (const payload of badValues) {
      try {
        applyFulfillmentCommand(f.root, { type: 'fulfillment.qc.request', payload } as unknown as FulfillmentCommand, f.ctx);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(f.root).toEqual(before);
    }
  });
});

describe('Wave 151 Pack B: fulfillment state machine & safety hardening', () => {
  it('P0-1: blocks receive/sendWarehouse when all branches are closed, updates only active branch when mixed, and skips closed branch on rejectReceived', () => {
    const f = setup();
    f.root.fulfillment.warehouses.push({ id: 'wh-p01', code: 'SH', name: '上海仓', address: '', active: true } as any);
    const id = purchase(f, 'processing');
    approve(f, id);
    const activeBranch = f.root.productions.find(job => job.sourcePurchaseId === id)!;
    activeBranch.col = 'cut';
    activeBranch.pct = 15;

    // ① 全部分支均已关闭：拦截 receive 与 sendWarehouse
    activeBranch.closed = { at: f.ctx.now, actor: '主管', reason: '分支已关闭' };
    expect(() => f.run({
      type: 'fulfillment.procurement.receive',
      payload: { id, quantity: 5, rejected: 0, destination: 'warehouse', location: '上海仓', date: '2026-10-13', evidence: '实收5', fileIds: [] },
    })).toThrow('生产分支已关闭');
    expect(() => f.run({
      type: 'fulfillment.procurement.sendWarehouse',
      payload: { id, warehouseId: 'wh-p01', quantity: 5, evidence: '发仓5' },
    })).toThrow('生产分支已关闭');

    // ② 「旧已关闭分支 + 活跃分支」并存：仅更新活跃分支且委外终期 QC 仍生效锁定 pendingBranchQc
    delete activeBranch.closed;
    const closedLegacyId = 'prod-legacy-closed';
    f.root.productions.unshift({
      ...structuredClone(activeBranch),
      id: closedLegacyId,
      code: 'FUL-LEGACY-CLOSED',
      col: 'cut',
      pct: 10,
      closed: { at: f.ctx.now, actor: '主管', reason: '历史关闭分支' },
    });
    f.root.fulfillment.qcTasks.push(
      {
        id: 'qc-closed', code: 'QC-CL', kind: 'production', domain: 'garment',
        source: { kind: 'orderLine', orderId: activeBranch.orderId, lineId: activeBranch.lineId, productionId: closedLegacyId },
        factory: activeBranch.factory, location: '工厂', contact: '', due: '2026-10-13',
        requestedBy: '业务员', requesterId: 'business', assignee: '', state: 'reported', reportIds: [], createdAt: f.ctx.now,
      },
      {
        id: 'qc-active', code: 'QC-AC', kind: 'production', domain: 'garment',
        source: { kind: 'orderLine', orderId: activeBranch.orderId, lineId: activeBranch.lineId, productionId: activeBranch.id },
        factory: activeBranch.factory, location: '工厂', contact: '', due: '2026-10-13',
        requestedBy: '业务员', requesterId: 'business', assignee: '', state: 'reported', reportIds: [], createdAt: f.ctx.now,
      },
    );
    const receiptId = f.run({
      type: 'fulfillment.procurement.receive',
      payload: { id, quantity: 5, rejected: 0, destination: 'warehouse', location: '上海仓', date: '2026-10-13', evidence: '实收5', fileIds: [] },
    }).id!;
    expect(f.root.productions.find(j => j.id === closedLegacyId)).toMatchObject({ col: 'cut', pct: 10 });
    expect(f.root.fulfillment.qcTasks.find(t => t.id === 'qc-closed')!.state).toBe('reported');
    expect(f.root.productions.find(j => j.id === activeBranch.id)).toMatchObject({ col: 'qc', pct: 50 });
    expect(f.root.fulfillment.qcTasks.find(t => t.id === 'qc-active')!.state).toBe('working');
    expect(f.root.fulfillment.stock[0]).toMatchObject({ available: 0, locked: 5, pendingBranchQc: true });

    // ③ 收货后活跃分支也关闭，再执行 rejectReceived 不篡改已关闭分支
    const live = f.root.productions.find(j => j.id === activeBranch.id)!;
    live.col = 'cut';
    live.pct = 25;
    live.closed = { at: f.ctx.now, actor: '主管', reason: '收货后关闭' };
    f.root.fulfillment.qcTasks.find(t => t.id === 'qc-active')!.state = 'reported';
    f.root.fulfillment.stock[0].available = 5;
    f.root.fulfillment.stock[0].locked = 0;
    delete f.root.fulfillment.stock[0].pendingBranchQc;
    f.root.fulfillment.stock[0].positions = [{ location: '上海仓', available: 5 }];
    f.run({
      type: 'fulfillment.procurement.rejectReceived',
      payload: { receiptId, quantity: 2, sourceLocation: '上海仓', location: '待退区', evidence: '复检拒收2' },
    });
    expect(f.root.productions.find(j => j.id === activeBranch.id)).toMatchObject({ col: 'cut', pct: 25 });
    expect(f.root.productions.find(j => j.id === closedLegacyId)).toMatchObject({ col: 'cut', pct: 10 });
    expect(f.root.fulfillment.qcTasks.find(t => t.id === 'qc-active')!.state).toBe('reported');
    expect(f.root.fulfillment.qcTasks.find(t => t.id === 'qc-closed')!.state).toBe('reported');
  });

  it('P0-2/3: re-checks supplier status and relation hold across procurement save(switch), submit, decide(approve), send, amend, and amend.decide(approve)', () => {
    const f = setup();
    const o = f.root.orders[0], line = f.root.orderLines[0];
    f.root.market.suppliers.push({
      id: 'supplier-held', code: 'SUP2', name: '冻结供应商', type: '工厂', country: '', address: '上海',
      capabilities: '缝制', capacity: 20, capacityUnit: '件', leadDays: 5, status: 'active', blockReason: '',
      contacts: [], fileIds: [], note: '', createdAt: f.ctx.now, updatedAt: f.ctx.now,
    });
    const rel = { id: 'rel-1', customerId: 'customer', supplierId: 'supplier-held', name: '往来单位', hold: { reason: '合规审查中', at: f.ctx.now, actor: '主管' } };
    f.root.market.relations.push(rel as any);

    const id = purchase(f);
    // save switching to a held supplier is blocked
    const p = f.root.fulfillment.purchases[0];
    expect(() => f.run({ type: 'fulfillment.procurement.save', payload: { ...p, supplierId: 'supplier-held' } })).toThrow('往来已冻结');
    // save keeping the same supplier on an existing draft works even if supplier is held later
    f.root.market.relations.push({ id: 'rel-sup1', customerId: 'other-c', supplierId: 'supplier', name: '主供应商往来', hold: { reason: '尽调复核', at: f.ctx.now, actor: '主管' } } as any);
    const setHold = (reason: string | null) => {
      const r = f.root.market.relations.find(x => x.id === 'rel-sup1')!;
      r.hold = reason ? { reason, at: f.ctx.now, actor: '主管' } : null as any;
    };
    expect(() => f.run({ type: 'fulfillment.procurement.save', payload: { ...p, note: '仅改备注' } })).not.toThrow();

    // submit blocks when supplier is held or paused/blocked
    expect(() => f.run({ type: 'fulfillment.procurement.submit', payload: { id } })).toThrow('往来已冻结');
    setHold(null);
    f.root.market.suppliers[0].status = 'paused';
    expect(() => f.run({ type: 'fulfillment.procurement.submit', payload: { id } })).toThrow('已暂停合作');
    f.root.market.suppliers[0].status = 'active';
    f.run({ type: 'fulfillment.procurement.submit', payload: { id } });

    // decide(approve) blocks on hold/paused, while decide(rejected) remains allowed
    setHold('审批前冻结');
    expect(() => f.run({ type: 'fulfillment.procurement.decide', payload: { id, decision: 'approved', note: '尝试批准' } }, { ...f.ctx, actorId: 'reviewer' })).toThrow('往来已冻结');
    f.run({ type: 'fulfillment.procurement.decide', payload: { id, decision: 'rejected', note: '冻结期间退回' } }, { ...f.ctx, actorId: 'reviewer' });

    // Unhold -> resubmit & approve -> hold again -> send blocked
    setHold(null);
    f.run({ type: 'fulfillment.procurement.save', payload: { ...f.root.fulfillment.purchases[0], note: '重提备注' } });
    f.run({ type: 'fulfillment.procurement.submit', payload: { id } });
    f.run({ type: 'fulfillment.procurement.decide', payload: { id, decision: 'approved', note: '批准' } }, { ...f.ctx, actorId: 'reviewer' });
    f.root.market.suppliers[0].status = 'blocked';
    expect(() => f.run({ type: 'fulfillment.procurement.send', payload: { id, at: f.ctx.now, evidence: '发出', fileIds: [] } })).toThrow('已停用');
    f.root.market.suppliers[0].status = 'active';
    f.run({ type: 'fulfillment.procurement.send', payload: { id, at: f.ctx.now, evidence: '发出', fileIds: [] } });
    f.run({ type: 'fulfillment.procurement.confirm', payload: { id, at: f.ctx.now, confirmedDue: f.root.fulfillment.purchases[0].due, evidence: '确认', fileIds: [] } });

    // amend blocked on hold; amend.decide(approve) blocked if held/paused after submit, reject still allowed
    setHold('变更前冻结');
    expect(() => f.run({ type: 'fulfillment.procurement.amend', payload: { id, quantity: 12, price: 2, due: '2026-11-05', reason: '加量', evidence: '同意', fileIds: [] } })).toThrow('往来已冻结');
    setHold(null);
    const amendId = f.run({ type: 'fulfillment.procurement.amend', payload: { id, quantity: 12, price: 2, due: '2026-11-05', reason: '加量', evidence: '同意', fileIds: [] } }).id!;
    f.root.market.suppliers[0].status = 'paused';
    expect(() => f.run({ type: 'fulfillment.procurement.amend.decide', payload: { id: amendId, decision: 'approved', note: '批准变更' } }, { ...f.ctx, actorId: 'reviewer' })).toThrow('已暂停合作');
    f.run({ type: 'fulfillment.procurement.amend.decide', payload: { id: amendId, decision: 'rejected', note: '暂停期间退回' } }, { ...f.ctx, actorId: 'reviewer' });
  });

  it('P0-2/3 & P1-7: blocks sendWarehouse, receive, and ordinary CI issue when order is not approved or cancelled', () => {
    const f = setup();
    const id = purchase(f);
    approve(f, id);
    f.root.fulfillment.warehouses.push({ id: 'wh-1', code: 'SH', name: '上海仓', address: '', active: true } as any);
    terms(f);
    const shId = shipment(f);
    const ciId = document(f, shId, 'CI');

    const order = f.root.orders[0];
    const savedGov = structuredClone(order.governance);
    order.governance!.status = 'draft';
    expect(() => f.run({ type: 'fulfillment.procurement.sendWarehouse', payload: { id, warehouseId: 'wh-1', quantity: 2, evidence: '发仓' } })).toThrow('订单主单尚未批准');
    expect(() => f.run({ type: 'fulfillment.procurement.receive', payload: { id, quantity: 2, rejected: 0, destination: 'warehouse', location: '上海仓', date: '2026-10-13', evidence: '收货', fileIds: [] } })).toThrow('订单主单尚未批准');
    expect(() => f.run({ type: 'fulfillment.documents.issue', payload: { id: ciId } })).toThrow('订单主单尚未批准');

    order.governance = savedGov;
    order.governance!.status = 'cancelled';
    expect(() => f.run({ type: 'fulfillment.procurement.sendWarehouse', payload: { id, warehouseId: 'wh-1', quantity: 2, evidence: '发仓' } })).toThrow('已取消');
    expect(() => f.run({ type: 'fulfillment.procurement.receive', payload: { id, quantity: 2, rejected: 0, destination: 'warehouse', location: '上海仓', date: '2026-10-13', evidence: '收货', fileIds: [] } })).toThrow('已取消');
    expect(() => f.run({ type: 'fulfillment.documents.issue', payload: { id: ciId } })).toThrow('已取消');
  });

  it('P1-7: blocks shipments.depart when cleared customs items have become stale', () => {
    const f = setup();
    terms(f);
    const o = f.root.orders[0], l = f.root.orderLines[0];
    f.root.productions.push({ id: 'prod-stale', code: 'PROD-STALE', orderId: o.id, lineId: l.id, order: o.code, name: l.name, factory: '工厂', qty: 10, due: '2026-11-01', pct: 100, img: 'coat', col: 'done' });
    prepareBranch(f, 'prod-stale');
    const qc = f.run({ type: 'fulfillment.qc.request', payload: { source: { kind: 'orderLine', orderId: o.id, lineId: l.id, productionId: 'prod-stale' }, domain: 'garment', kind: 'production', factory: '工厂', location: '现场', contact: '', due: '2026-10-13' } }).id!;
    f.run({ type: 'fulfillment.qc.claim', payload: { id: qc, domain: 'garment' } });
    f.run({ type: 'fulfillment.qc.report', payload: { id: qc, domain: 'garment', result: 'pass', report: 'QC-STALE', opinion: '大货通过', measurements: [], sizeChecks: [{ size: 'M', inspected: 1, result: 'pass', evidence: '抽检' }], fileIds: [], reviewedAt: f.ctx.now } });
    const shId = shipment(f);
    f.run({ type: 'fulfillment.shipments.pack', payload: { id: shId, lines: [{ lineId: l.id, carton: '1', quantity: 10, netWeight: 1, grossWeight: 2, volume: 0.1, note: '' }] } });
    for (const type of ['CI', 'PL'] as const) f.run({ type: 'fulfillment.documents.issue', payload: { id: document(f, shId, type) } });
    f.run({ type: 'fulfillment.shipments.ready', payload: { id: shId } });
    f.run({ type: 'fulfillment.shipments.sent', payload: { id: shId, at: '2026-10-13T08:00:00Z' } });
    const logistics = { ...f.ctx, can: (scope: string) => scope === 'customs:clear' };
    f.run({ type: 'fulfillment.customs.classify.save', payload: { family: 'garment', hsCode: '6203310000', declaredName: '男式衬衫', brandType: '0', preference: '0', elements: ['机织', '衬衫', '男式', '棉', '无品牌'], styles: ['SH1'], legalUnit: '件', secondUnit: '' } }, logistics);
    const cusId = f.run({ type: 'fulfillment.customs.save', payload: { shipmentId: shId, status: 'draft', declarationNo: 'DEC-STALE', broker: '报关行', hsCode: '6203310000', origin: 'CN', tradeMode: 'FOB', declaredAt: '2026-10-12', clearedAt: '', evidence: '', fileIds: [], note: '' } }, logistics).id!;
    f.run({ type: 'fulfillment.customs.items', payload: { id: cusId } }, logistics);
    f.run({ type: 'fulfillment.customs.save', payload: { id: cusId, shipmentId: shId, status: 'cleared', declarationNo: 'DEC-STALE', broker: '报关行', hsCode: '6203310000', origin: 'CN', tradeMode: 'FOB', declaredAt: '2026-10-12', clearedAt: '2026-10-13', evidence: '放行回执', fileIds: [], note: '' } }, logistics);
    // Alter packing weight after clearance so customs items become stale
    f.root.fulfillment.packing[0].grossWeight = 99;
    expect(() => f.run({ type: 'fulfillment.shipments.depart', payload: { id: shId, at: f.ctx.now, evidence: '尝试离港', fileIds: [] } }, logistics)).toThrow('先办理退关并重新生成申报商品项');
    expect(f.root.fulfillment.shipments[0].state).toBe('ready');
  });

  it('P1-8 & P1-10: customs withdraw archives/clears dates and documentsSentAt; shipments.cancel requires actorId', () => {
    const f = setup();
    terms(f);
    const id = shipment(f);
    const sh = f.root.fulfillment.shipments[0];
    sh.state = 'ready';
    sh.documentsSentAt = '2026-10-13T08:00:00.000Z';
    const logistics = { ...f.ctx, can: (scope: string) => scope === 'customs:clear' };
    f.root.fulfillment.customs.push({
      id: 'cus-w151', shipmentId: id, code: 'CUS-W151', status: 'cleared',
      declarationNo: 'D-W151', broker: '报关行', hsCode: '6203', origin: 'CN', tradeMode: 'FOB',
      declaredAt: '2026-10-12', clearedAt: '2026-10-13', evidence: '放行', fileIds: [], note: '',
    } as never);
    f.run({ type: 'fulfillment.customs.amend', payload: { id: 'cus-w151', kind: 'amend', reason: '更正备注', fileIds: [] } }, logistics);
    expect(f.root.fulfillment.shipments[0].documentsSentAt).toBe('2026-10-13T08:00:00.000Z');
    expect(f.root.fulfillment.customs[0].declaredAt).toBe('2026-10-12');
    expect(f.root.fulfillment.customs[0].clearedAt).toBe('2026-10-13');

    f.run({ type: 'fulfillment.customs.amend', payload: { id: 'cus-w151', kind: 'withdraw', reason: '海关退关', fileIds: [] } }, logistics);
    expect(f.root.fulfillment.shipments[0].state).toBe('preparing');
    expect(f.root.fulfillment.shipments[0].documentsSentAt).toBeUndefined();
    expect(f.root.fulfillment.customs[0]).toMatchObject({ status: 'draft', declaredAt: '', clearedAt: '' });
    expect(f.root.fulfillment.customs[0].amendments!.at(-1)).toMatchObject({
      kind: 'withdraw', previousDeclaredAt: '2026-10-12', previousClearedAt: '2026-10-13',
    });

    // P1-10: shipments.cancel rejects missing actorId with FORBIDDEN
    try {
      f.run({ type: 'fulfillment.shipments.cancel', payload: { id, reason: '无账号取消' } }, { ...f.ctx, actorId: '' });
      throw new Error('expected FORBIDDEN');
    } catch (err) {
      expect(err).toBeInstanceOf(MistCommandError);
      expect((err as MistCommandError).code).toBe('FORBIDDEN');
    }
    expect(f.root.fulfillment.shipments[0].state).toBe('preparing');
  });

  it('W156 B3.3: accumulates multi-branch CI amount with BigInt lineAmountMinor matching mistOrderClosure', () => {
    const f = setup();
    const o = f.root.orders[0];
    // Create & approve a real fabric order so 4-decimal quantities like 1.005 match the approved snapshot.
    const orderCtx = { ...f.ctx, authority: { ...f.ctx.authority, orderReviewerIds: { garment: ['reviewer'], fabric: ['reviewer'] } } };
    const created = applyMistCommand(f.root, {
      type: 'order.create',
      payload: {
        type: 'fabric', customerId: o.customerId, season: 'AW', currency: 'USD', due: '2026-12-01', ownerId: 'business',
        lines: [{ fulfillmentMode: 'full_package', cmtIncludedItems: [], name: '斜纹面料', style: 'FB1', img: 'fabric', qty: 10, unit: '米', price: 3.33 }],
      },
    }, orderCtx);
    const foId = created.result.orderId!;
    let state = created.state;
    const fo = state.orders.find(x => x.id === foId)!;
    const fl = state.orderLines.find(x => x.orderId === foId)!;
    fo.handoffAt = f.ctx.now;
    state = applyMistCommand(state, { type: 'order.governance.saveDraft', payload: { orderId: foId, input: { kind: 'external', poNumber: 'FAB-B33', confirmationFileIds: ['contract-file'], internalPurpose: '', receiver: '', quantityBasis: 'total', quantityBasisNote: '总量核验', paymentMethod: 'TT', depositPercent: 0, preShipmentPercent: 0, paymentNote: '无定金', incoterm: 'FOB', deliveryPlace: '上海' } } }, orderCtx).state;
    state = applyMistCommand(state, { type: 'order.governance.submit', payload: { orderId: foId } }, orderCtx).state;
    state = applyMistCommand(state, { type: 'order.governance.decide', payload: { id: foId, decision: 'approved', note: '批准面料单' } }, { ...orderCtx, actorId: 'reviewer' }).state;
    f.root = state;
    // 3 branches × (1.005 × 3.33 = 3.34665 -> 3.35 rounded per branch -> 10.05 total)
    const branches = ['b1', 'b2', 'b3'].map((id, i) => ({
      id, code: `P-${i + 1}`, orderId: fo.id, lineId: fl.id, order: fo.code, name: fl.name,
      factory: '工厂', qty: 1.005, due: '2026-11-01', pct: 100, img: 'fabric', col: 'done' as const,
    }));
    f.root.productions = branches;
    f.run({ type: 'fulfillment.shipments.sourceTerms', payload: { orderId: fo.id, consignee: '合同收货人', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-12', evidence: '客户签订合同' } });
    for (const b of branches) {
      const sampleId = `pioneer-${b.id}`, sTaskId = `sqc-${b.id}`, sRepId = `srep-${b.id}`;
      f.root.fulfillment.samples.push({ id: sampleId, code: sampleId, name: '先锋样', category: '面料', form: '布样', unit: '米', quantity: 1, available: 1, location: '样品室', size: '', color: '本色', source: { kind: 'orderLine', orderId: fo.id, lineId: fl.id, productionId: b.id }, role: 'pioneer', qualityRevision: 1, fileIds: [], note: '', createdAt: f.ctx.now });
      f.root.fulfillment.qcTasks.push({ id: sTaskId, code: sTaskId, source: { kind: 'orderLine', orderId: fo.id, lineId: fl.id, productionId: b.id }, sampleId, domain: 'fabric', kind: 'sample', factory: '工厂', location: '现场', contact: '', due: '2026-10-13', requestedBy: '业务员', assignee: 'QC', state: 'reported', reportIds: [sRepId], createdAt: f.ctx.now, businessConfirmation: { result: 'approved', note: '已确认', actor: '业务员', at: f.ctx.now }, businessContinued: { reportId: sRepId, actor: '业务员', at: f.ctx.now, note: '继续' } });
      f.root.fulfillment.qcReports.push({ id: sRepId, taskId: sTaskId, result: 'pass', report: sRepId, opinion: '合格', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: f.ctx.now, scopeRevision: 1 });
      f.root.fulfillment.productionFacts.push({
        productionId: b.id, sizes: [], revision: 1,
        release: { at: f.ctx.now, actor: '业务员', note: '已放行' },
        completion: { id: `comp-${b.id}`, quantity: 1.005, sizeQuantities: [], date: '2026-10-13', at: f.ctx.now, actor: '业务员', evidence: '最终米数', fileIds: [] },
      });
      const qc = f.run({ type: 'fulfillment.qc.request', payload: { source: { kind: 'orderLine', orderId: fo.id, lineId: fl.id, productionId: b.id }, domain: 'fabric', kind: 'production', factory: '工厂', location: '现场', contact: '', due: '2026-10-13' } }).id!;
      f.run({ type: 'fulfillment.qc.claim', payload: { id: qc, domain: 'fabric' } });
      f.run({ type: 'fulfillment.qc.report', payload: { id: qc, domain: 'fabric', result: 'pass', report: `QC-${b.id}`, opinion: '通过', measurements: [{ point: '克重', standard: 200, actual: 200, tolerance: 5 }], sizeChecks: [], fileIds: [], reviewedAt: f.ctx.now } });
    }
    const shId = f.run({
      type: 'fulfillment.shipments.save',
      payload: {
        consignee: '合同收货人', mode: 'sea', portOfLoading: '上海', portOfDischarge: '纽约', incoterm: 'FOB',
        plannedDate: '2026-11-05', booking: 'BK-B33',
        lines: branches.map(b => ({ orderId: fo.id, lineId: fl.id, productionId: b.id, quantity: 1.005, factoryConfirmedAt: '2026-10-12' })),
        note: '', fileIds: [],
      },
    }).id!;
    const ciId = f.run({ type: 'fulfillment.documents.save', payload: { shipmentId: shId, orderId: fo.id, type: 'CI', number: 'CI-B33', title: 'CI', dueDate: '2026-12-01', content: '多分支CI', fileIds: ['contract-file'] } }).id!;
    const invoiceId = f.run({ type: 'fulfillment.documents.issue', payload: { id: ciId } }).invoiceId!;
    const inv = f.root.invoices.find(i => i.id === invoiceId)!;
    expect(inv.amount).toBe(10.05);
  });

  it('W156 B3.4: amend.decide preserves originalConfirmedDue across amendments and recalculates branch pct/col on qty change', () => {
    const f = setup();
    const o = f.root.orders[0], l = f.root.orderLines[0];
    const id = f.run({ type: 'fulfillment.procurement.save', payload: { orderId: o.id, lineId: l.id, kind: 'processing', supplierId: 'supplier', supplier: '真实供应商', description: '加工5件', quantity: 5, unit: '件', price: 2, currency: 'USD', due: '2026-11-01', terms: '月结', destination: '上海仓', note: '', fileIds: [] } }).id!;
    approve(f, id);
    let po = f.root.fulfillment.purchases.find(p => p.id === id)!;
    let branch = f.root.productions.find(p => p.sourcePurchaseId === id)!;
    // Simulate branch not yet released, qty=5, received=5, pct=100, col='qc' -> amend qty to 10 -> pct=50, col='sew'
    const fact = f.root.fulfillment.productionFacts.find(x => x.productionId === branch.id)!;
    delete fact.release;
    po.received = 5;
    branch.pct = 100;
    branch.col = 'qc';
    const initialConfirmedDue = po.supplierConfirmation!.confirmedDue;

    const am1 = f.run({ type: 'fulfillment.procurement.amend', payload: { id, quantity: 10, price: 2, due: '2026-11-20', reason: '加量延期', evidence: '厂方同意', fileIds: [] } }).id!;
    f.run({ type: 'fulfillment.procurement.amend.decide', payload: { id: am1, decision: 'approved', note: '批准1' } }, { ...f.ctx, actorId: 'reviewer', actorName: '批准人' });
    po = f.root.fulfillment.purchases.find(p => p.id === id)!;
    branch = f.root.productions.find(p => p.sourcePurchaseId === id)!;
    expect(po.supplierConfirmation!.confirmedDue).toBe('2026-11-20');
    expect(po.supplierConfirmation!.originalConfirmedDue).toBe(initialConfirmedDue);
    expect(branch.qty).toBe(10);
    expect(branch.pct).toBe(50);
    expect(branch.col).toBe('sew');
    const ev1 = f.root.events.find(e => e.entityId === id && e.text.includes('原供应商确认交期'));
    expect(ev1?.text).toContain(`原供应商确认交期 ${initialConfirmedDue} → 2026-11-20`);

    // Second amendment must keep the very first originalConfirmedDue intact
    const am2 = f.run({ type: 'fulfillment.procurement.amend', payload: { id, quantity: 10, price: 2, due: '2026-11-28', reason: '再次延期', evidence: '厂方书面同意', fileIds: [] } }).id!;
    f.run({ type: 'fulfillment.procurement.amend.decide', payload: { id: am2, decision: 'approved', note: '批准2' } }, { ...f.ctx, actorId: 'reviewer', actorName: '批准人' });
    po = f.root.fulfillment.purchases.find(p => p.id === id)!;
    expect(po.supplierConfirmation!.confirmedDue).toBe('2026-11-28');
    expect(po.supplierConfirmation!.originalConfirmedDue).toBe(initialConfirmedDue);
    expect(f.root.events.some(e => e.entityId === id && e.text.includes('原供应商确认交期 2026-11-20 → 2026-11-28'))).toBe(true);
  });

  it('W156 B3.4: amend.decide resets branch col from qc to cut when qty rises with zero received', () => {
    const f = setup();
    const o = f.root.orders[0], l = f.root.orderLines[0];
    const id = f.run({ type: 'fulfillment.procurement.save', payload: { orderId: o.id, lineId: l.id, kind: 'processing', supplierId: 'supplier', supplier: '真实供应商', description: '加工5件', quantity: 5, unit: '件', price: 2, currency: 'USD', due: '2026-11-01', terms: '月结', destination: '上海仓', note: '', fileIds: [] } }).id!;
    approve(f, id);
    let branch = f.root.productions.find(p => p.sourcePurchaseId === id)!;
    delete f.root.fulfillment.productionFacts.find(x => x.productionId === branch.id)!.release;
    branch.pct = 100;
    branch.col = 'qc';

    const am = f.run({ type: 'fulfillment.procurement.amend', payload: { id, quantity: 10, price: 2, due: '2026-11-01', reason: '增数量', evidence: '双方确认', fileIds: [] } }).id!;
    f.run({ type: 'fulfillment.procurement.amend.decide', payload: { id: am, decision: 'approved', note: '同意' } }, { ...f.ctx, actorId: 'reviewer', actorName: '批准人' });
    branch = f.root.productions.find(p => p.sourcePurchaseId === id)!;
    expect(branch.qty).toBe(10);
    expect(branch.pct).toBe(0);
    expect(branch.col).toBe('cut');
  });

  it('W156 B3.5: updateTransport logs ready hint in audit when preparing with booking and plannedDate without adding tasks', () => {
    const f = setup();
    terms(f);
    const shId = shipment(f);
    const taskCountBefore = f.root.tasks.length;
    const logistics = { ...f.ctx, can: (scope: string) => scope === 'logistics:operate' };

    // Only booking -> no ready hint
    f.run({ type: 'fulfillment.shipments.updateTransport', payload: { id: shId, booking: 'BK-01', plannedDate: '', note: '' } }, logistics);
    expect(f.root.events.find(e => e.entityId === shId)?.text).not.toContain('可核对单据并标记就绪');

    // Both booking & plannedDate in preparing -> ready hint, no new task
    f.run({ type: 'fulfillment.shipments.updateTransport', payload: { id: shId, booking: 'BK-01', plannedDate: '2026-11-10', note: '订舱确认' } }, logistics);
    expect(f.root.events.find(e => e.entityId === shId)?.text).toContain('订舱与计划日期已齐，可核对单据并标记就绪');
    expect(f.root.tasks.length).toBe(taskCountBefore);

    // Non-preparing state -> no ready hint
    f.root.fulfillment.shipments[0].state = 'ready';
    f.run({ type: 'fulfillment.shipments.updateTransport', payload: { id: shId, booking: 'BK-02', plannedDate: '2026-11-12', note: '改舱' } }, logistics);
    expect(f.root.events.find(e => e.entityId === shId)?.text).not.toContain('可核对单据并标记就绪');
  });

  it('W156 B3.8: acceptCompletion validates optional fileIds, deduplicates, stores them and records diff + note in audit', () => {
    const f = setup();
    const id = purchase(f, 'processing');
    approve(f, id);
    f.root.files.push({ id: 'accept-ev-1', name: 'accept.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k/1', createdAt: f.ctx.now });
    f.run({ type: 'fulfillment.procurement.receive', payload: { id, quantity: 4, rejected: 0, destination: 'supplier', location: '工厂', date: '2026-10-13', evidence: '到货4', fileIds: [] } });
    const branch = f.root.productions[0];
    f.run({ type: 'fulfillment.production.complete', payload: { productionId: branch.id, quantity: 4, sizeQuantities: [{ size: 'M', quantity: 4 }], date: '2026-10-13', evidence: '完工4件', fileIds: [] } });

    expect(() => f.run({ type: 'fulfillment.production.acceptCompletion', payload: { productionId: branch.id, note: '客户接受', fileIds: ['missing-file'] } })).toThrow('附件不存在');

    f.run({ type: 'fulfillment.production.acceptCompletion', payload: { productionId: branch.id, note: '客户邮件同意短交', fileIds: ['accept-ev-1', 'accept-ev-1'] } });
    const fact = f.root.fulfillment.productionFacts.find(x => x.productionId === branch.id)!;
    expect(fact.customerAcceptance?.fileIds).toEqual(['accept-ev-1']);
    const ev = f.root.events.find(e => e.entityId === branch.id && e.text.includes('登记客户接受最终数量差异'))!;
    expect(ev.text).toContain('计划 10');
    expect(ev.text).toContain('完工 4');
    expect(ev.text).toContain('差异 -6');
    expect(ev.text).toContain('客户邮件同意短交');
    expect(ev.text).toContain('附件 1 份');
  });

  it('W169: enforces exact 4dp qty(), atomic receive lot validation, and strict optMoney()', () => {
    const f = setup();
    const id = purchase(f, 'material');
    approve(f, id);

    // qty() rejects floating tolerance >4dp values and tiny scientific values instead of passing raw numbers
    expect(() => f.run({ type: 'fulfillment.procurement.receive', payload: { id, quantity: 1.0000001, rejected: 0, destination: 'warehouse', location: 'A1', date: '2026-10-13', evidence: '超精度', fileIds: [] } })).toThrow('最多四位小数');
    expect(() => f.run({ type: 'fulfillment.procurement.receive', payload: { id, quantity: 1, rejected: 1e-9, destination: 'warehouse', location: 'A1', date: '2026-10-13', evidence: '极小科学计数', fileIds: [] } })).toThrow('最多四位小数');

    // receive validates destination/warehouseId/rolls/dyeLot and receiptLot BEFORE mutating receipts/purchase/branch/qcTasks
    const procId = purchase(f, 'processing');
    approve(f, procId);
    const branch = f.root.productions.find(p => p.sourcePurchaseId === procId)!;
    f.root.fulfillment.qcTasks.push({ id: 'qc-pre', code: 'QC-PRE', source: { kind: 'orderLine', orderId: f.root.orders[0].id, lineId: f.root.orderLines[0].id, productionId: branch.id }, domain: 'garment', kind: 'production', factory: '厂', location: 'A', contact: '', due: '2026-10-13', requestedBy: '我', requesterId: 'me', assignee: '', state: 'reported', reportIds: [], createdAt: f.ctx.now } as any);
    const snapBefore = structuredClone(f.root);
    expect(() => f.run({ type: 'fulfillment.procurement.receive', payload: { id: procId, quantity: 2, rejected: 0, destination: 'supplier', location: '厂', date: '2026-10-13', evidence: '误填仓位', fileIds: [], warehouseId: 'missing-wh' } })).toThrow('仅入我方仓库');
    expect(f.root).toEqual(snapBefore);
    expect(() => f.run({ type: 'fulfillment.procurement.receive', payload: { id: procId, quantity: 2, rejected: 0, destination: 'warehouse', location: 'A1', date: '2026-10-13', evidence: '无效仓库', fileIds: [], warehouseId: 'missing-wh' } })).toThrow('请选择启用中的仓库');
    expect(f.root).toEqual(snapBefore);

    // Exact 4dp & scientific notation accepted (1e-4 === 0.0001)
    const recId = f.run({ type: 'fulfillment.procurement.receive', payload: { id, quantity: 0.0001, rejected: 1, destination: 'warehouse', location: 'A1', date: '2026-10-13', evidence: '精确四位', fileIds: [] } }).id!;
    expect(f.root.fulfillment.receipts.find(r => r.id === recId)!.quantity).toBe(0.0001);

    // optMoney() rejects 1e-8 instead of silently rounding to 0
    expect(() => f.run({ type: 'fulfillment.procurement.return', payload: { receiptId: recId, quantity: 1, disposition: 'noReplace', date: '2026-10-13', evidence: '退货', deduction: 1e-8 } })).toThrow('扣款金额须为不小于零的金额，最多两位小数');
  });
});

describe('Wave 6 P1-7 & P1-9: QC 取消按真实来源校验权限与出运取消按业务域过滤审批人', () => {
  it('P1-7: fulfillment.qc.cancel 拒绝矛盾 sourceKind，并按真实 t.source.kind 强制校验 products:write / orders:write', () => {
    const f = setup();
    const order = f.root.orders[0];
    const line = f.root.orderLines[0];
    f.root.fulfillment.qcTasks.push(
      {
        id: 'qc-order-1',
        code: 'QC-W6-ORD',
        source: { kind: 'orderLine', orderId: order.id, lineId: line.id, productionId: 'p-1' },
        domain: 'garment',
        kind: 'production',
        factory: '虚构工厂',
        location: '车间',
        contact: '',
        due: '2026-10-20',
        requestedBy: '业务员',
        requesterId: 'business',
        assignee: '',
        state: 'pending',
        reportIds: [],
        createdAt: f.ctx.now,
      } as any,
      {
        id: 'qc-ver-1',
        code: 'QC-W6-VER',
        source: { kind: 'version', devId: 'dev-1', versionId: 'ver-1' },
        domain: 'garment',
        kind: 'sample',
        factory: '打样间',
        location: '样衣房',
        contact: '',
        due: '2026-10-20',
        requestedBy: '业务员',
        requesterId: 'business',
        assignee: '',
        state: 'pending',
        reportIds: [],
        createdAt: f.ctx.now,
      } as any,
    );

    // 1) 传入与真实来源矛盾的 sourceKind 被拒绝
    expect(() => f.run(
      { type: 'fulfillment.qc.cancel', payload: { id: 'qc-order-1', sourceKind: 'version', reason: '误传来源' } as any },
      { ...f.ctx, can: () => true },
    )).toThrow(/来源类型不一致/);

    // 2) 仅持 products:write 不能取消 orderLine 类型的 QC 任务（必须 orders:write）
    expect(() => f.run(
      { type: 'fulfillment.qc.cancel', payload: { id: 'qc-order-1', reason: '尝试越权取消' } },
      { ...f.ctx, can: scope => scope === 'products:write' },
    )).toThrow(/订单办理权限/);
    // 缺 can 回调也 fail-closed
    expect(() => f.run(
      { type: 'fulfillment.qc.cancel', payload: { id: 'qc-order-1', reason: '缺权限回调' } },
      { ...f.ctx, can: undefined },
    )).toThrow(/订单办理权限/);

    // 3) 仅持 orders:write 不能取消 version 类型的 QC 任务（必须 products:write）
    expect(() => f.run(
      { type: 'fulfillment.qc.cancel', payload: { id: 'qc-ver-1', reason: '尝试越权取消版本QC' } },
      { ...f.ctx, can: scope => scope === 'orders:write' },
    )).toThrow(/产品权限/);

    // 4) 具备对应权限时正常取消
    expect(f.run(
      { type: 'fulfillment.qc.cancel', payload: { id: 'qc-order-1', reason: '正常取消' } },
      { ...f.ctx, can: scope => scope === 'orders:write' },
    )).toMatchObject({ id: 'qc-order-1', cancelled: true });
    expect(f.run(
      { type: 'fulfillment.qc.cancel', payload: { id: 'qc-ver-1', reason: '正常取消版本QC' } },
      { ...f.ctx, can: scope => scope === 'products:write' },
    )).toMatchObject({ id: 'qc-ver-1', cancelled: true });
  });

  it('P1-9: fulfillment.shipments.cancel 按涉及订单业务域过滤 orderReviewerIds，禁止跨业务域主管取消', () => {
    const f = setup();
    const garmentOrder = f.root.orders[0]; // type === 'garment'
    const line = f.root.orderLines[0];
    f.root.fulfillment.shipments.push({
      id: 'shp-w6-dom',
      code: 'SHP-W6-DOM',
      domain: 'garment',
      customerId: garmentOrder.customerId,
      customer: garmentOrder.customer,
      plannedDate: '2026-10-25',
      state: 'preparing',
      requesterId: 'business',
      lines: [{ orderId: garmentOrder.id, lineId: line.id, quantity: 5 }],
      fileIds: [],
      createdAt: f.ctx.now,
    } as any);

    const domainAuthority = {
      ...f.ctx.authority,
      orderReviewerIds: { garment: ['garment-head'], fabric: ['fabric-head'] },
    };
    // 面料主管不能取消成衣出运
    expect(() => f.run(
      { type: 'fulfillment.shipments.cancel', payload: { id: 'shp-w6-dom', reason: '跨域取消尝试' } },
      { ...f.ctx, actorId: 'fabric-head', actorName: '面料主管', authority: domainAuthority },
    )).toThrow(/仅原业务发起人、订单负责人或对应业务主管可取消/);
    expect(f.root.fulfillment.shipments.find(s => s.id === 'shp-w6-dom')!.state).toBe('preparing');

    // 成衣主管可正常取消成衣出运
    f.run(
      { type: 'fulfillment.shipments.cancel', payload: { id: 'shp-w6-dom', reason: '成衣主管取消' } },
      { ...f.ctx, actorId: 'garment-head', actorName: '成衣主管', authority: domainAuthority },
    );
    expect(f.root.fulfillment.shipments.find(s => s.id === 'shp-w6-dom')!.state).toBe('cancelled');
  });
});
