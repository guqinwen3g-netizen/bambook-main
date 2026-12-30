import { addToMapRounded } from './numericMap';
/** BB-ORD-4：开工后的订单数量变更——影响清单与下限。
 * 下限：每条目新数量 ≥ max(已完工登记数, 已排非取消出运数)；成衣有分色分码且完工按尺码登记时，每个尺码各色合计 ≥ 该尺码已完工数。
 * 现有完工/出运事实只记录到"条目 / 尺码"，没有按颜色记录，所以颜色维度无法单独设下限（如实说明，不臆造）。
 * 低于生产分配总量只提示"需同步调整生产分配"，不阻止；不自动改采购或生产数据。 */
import{stableJson}from'./stableJson';
import { MistCommandError, MIST_LOGISTICS_DUTY, mistOrderOwnerIds } from './mistWorkspacePure';
import type { MistContext, MistOrder, MistState, MistTask } from './mistWorkspace';
import {breakdownSizeTotals,type OrderLineBreakdown} from './mistOrderBreakdown';

type ChangeLine={id:string;name:string;style:string;qty:number;unit:string;breakdown?:OrderLineBreakdown};
export type OrderChangeImpactLine={
 lineId:string;label:string;unit:string;before:number|null;after:number|null;removed:boolean;added:boolean;
 completed:number;shipped:number;planned:number;allocated:number;floor:number;sizeCompleted:Array<{size:string;quantity:number}>;
 warning:string;
 purchases:Array<{id:string;code:string;state:string;quantity:number;unit:string;supplier:string}>;
 productions:Array<{id:string;code:string;factory:string;qty:number;col:string;completed:number}>;
 shipments:Array<{id:string;code:string;state:string;quantity:number}>;
 shippingPlans:Array<{id:string;code:string;state:string;targetDate:string;quantity:number}>;
};
export type OrderChangeImpact={lines:OrderChangeImpactLine[];invoices:Array<{id:string;code:string;amount:number;open:number;currency:string;voided:boolean}>;receipts:number;hasFacts:boolean};

const r4=(v:number)=>Math.round(v*10000)/10000;
const sum=(values:number[])=>r4(values.reduce((s,v)=>s+(Number.isFinite(v)?v:0),0));
function fail(message:string,code='VALIDATION'):never{throw new MistCommandError(code,message,422);}

/** 条目当前的履约事实（与订单是否在变更无关）。 */
export function orderLineFacts(root:MistState,lineId:string){
 const f=root.fulfillment,jobs=root.productions.filter(job=>job.lineId===lineId&&!job.closed);
 const facts=jobs.map(job=>({job,completion:(f?.productionFacts||[]).find(fact=>fact.productionId===job.id)?.completion}));
 const completed=sum(facts.map(x=>x.completion?.quantity||0));
 const sizeMap=new Map<string,number>();for(const x of facts)for(const s of x.completion?.sizeQuantities||[])addToMapRounded(sizeMap,s.size,s.quantity,4);
 const shipments=(f?.shipments||[]).filter(s=>s.state!=='cancelled'&&s.lines.some(l=>l.lineId===lineId)).map(s=>({id:s.id,code:s.code,state:s.state,quantity:sum(s.lines.filter(l=>l.lineId===lineId).map(l=>l.quantity))}));
 const shipped=sum(shipments.map(s=>s.quantity));
 const shippingPlans=(f?.shippingPlans||[]).filter(p=>p.state==='planned'&&p.lines.some(l=>l.lineId===lineId)).map(p=>({id:p.id,code:p.code,state:p.state,targetDate:p.targetDate,quantity:sum(p.lines.filter(l=>l.lineId===lineId).map(l=>l.quantity))}));
 const planned=sum(shippingPlans.map(p=>p.quantity));
 const purchases=(f?.purchases||[]).filter(p=>p.lineId===lineId&&p.state!=='cancelled').map(p=>({id:p.id,code:p.code,state:p.state,quantity:p.quantity,unit:p.unit,supplier:p.supplier}));
 const productions=facts.map(x=>({id:x.job.id,code:x.job.code,factory:x.job.factory,qty:x.job.qty,col:x.job.col,completed:x.completion?.quantity||0}));
 return {completed,shipped,planned,allocated:sum(jobs.map(job=>job.qty)),floor:Math.max(completed,shipped),sizeCompleted:[...sizeMap].map(([size,quantity])=>({size,quantity})).filter(s=>s.quantity>0),purchases,productions,shipments,shippingPlans};
}

export function orderChangeImpact(root:MistState,order:Pick<MistOrder,'id'>,proposed:ChangeLine[]):OrderChangeImpact{
 const current=root.orderLines.filter(l=>l.orderId===order.id),ids=new Set([...current.map(l=>l.id),...proposed.map(l=>l.id)]);
 const lines=[...ids].map(id=>{const before=current.find(l=>l.id===id),after=proposed.find(l=>l.id===id),facts=orderLineFacts(root,id),ref=after||before!;
  const afterQty=after?after.qty:null,committed=r4(facts.shipped+facts.planned);
  const warnings=[
   afterQty!==null&&facts.allocated>0&&afterQty<facts.allocated?`新数量低于生产分配总量 ${r4(facts.allocated)} ${ref.unit}，需同步调整生产分配`:'',
   afterQty!==null&&facts.planned>0&&afterQty<committed?`新数量低于已排出运与出运计划合计 ${committed} ${ref.unit}，需同步调整出运计划`:'',
  ].filter(Boolean);
  return {lineId:id,label:`${ref.style} · ${ref.name}`,unit:ref.unit,before:before?before.qty:null,after:afterQty,removed:!after,added:!before,...facts,warning:warnings.join('；')};});
 const invoices=root.invoices.filter(i=>i.orderId===order.id).map(i=>({id:i.id,code:i.code,amount:i.amount,open:i.open,currency:i.currency,voided:!!i.voidedAt}));
 const live=new Set(invoices.filter(i=>!i.voided).map(i=>i.id)),receipts=root.allocations.filter(a=>live.has(a.invoiceId)).length;
 return {lines,invoices,receipts,hasFacts:lines.some(l=>l.purchases.length||l.productions.length||l.shipments.length||l.shippingPlans.length)||invoices.length>0};
}

/** 保存变更草稿、提交审批、审批通过时都调用：期间可能又完工或出运，所以每次都用最新事实重核。 */
export function assertOrderChangeAllowed(root:MistState,order:Pick<MistOrder,'id'|'currency'>,proposed:ChangeLine[],nextCurrency:string,nextPaymentMethod?:string){
 const impact=orderChangeImpact(root,order,proposed);
 const activeLcs=(root.letterOfCredits||[]).filter(lc=>!lc.cancelled&&lc.orderIds.includes(order.id));
 if(nextCurrency!==order.currency){
  const open=impact.invoices.filter(i=>!i.voided);
  if(open.length||impact.receipts)fail(`已有发票${open.length?`（${open.map(i=>i.code).join('、')}）`:''}${impact.receipts?'或收款核销':''}，不能变更币种；如需更换币种请先作废发票并撤销核销`,'PRECONDITION');
  if(activeLcs.length)fail(`已有有效信用证（${activeLcs.map(lc=>lc.code).join('、')}），不能变更币种；请先注销对应信用证`,'PRECONDITION');
  const draftInvoices=(root.platform?.invoiceDrafts||[]).filter(d=>d.state==='Draft'&&d.orderId===order.id);
  if(draftInvoices.length)fail(`已有未签发发票草稿（${draftInvoices.length} 份），不能变更币种；请先作废对应发票草稿`,'PRECONDITION');
 }
 if(activeLcs.length&&nextPaymentMethod!==undefined&&nextPaymentMethod!=='LC'){
  fail(`已有有效信用证（${activeLcs.map(lc=>lc.code).join('、')}），不能将付款方式改为非信用证；请先注销对应信用证`,'PRECONDITION');
 }
 for(const line of impact.lines){
  if(line.removed){
   const samples=(root.fulfillment?.samples||[]).filter(s=>s.source?.kind==='orderLine'&&s.source.lineId===line.lineId);
   const sampleRequests=(root.sampleRequests||[]).filter(r=>r.state!=='cancelled'&&((r as any).lineId===line.lineId||(r as any).orderLineId===line.lineId));
   const qcTasks=(root.fulfillment?.qcTasks||[]).filter(t=>t.source?.kind==='orderLine'&&t.source.lineId===line.lineId);
   const stock=(root.fulfillment?.stock||[]).filter(s=>s.lineId===line.lineId||(s.reservations||[]).some(res=>res.lineId===line.lineId));
   const priorLine=root.orderLines.find(l=>l.id===line.lineId&&l.orderId===order.id) as (MistState['orderLines'][number]&{overShips?:Array<{status?:string}>})|undefined;
   const activeOverShips=(priorLine?.overShips||[]).filter(o=>o.status==='pending'||o.status==='approved');
   const activeInternal=(root.internalFabricAllocations||[]).filter(a=>a.status==='active'&&(a.lineId===line.lineId||a.fabricLineId===line.lineId));
   const activeRfqs=(root.rfqs||[]).filter(r=>r.lineId===line.lineId&&r.state!=='cancelled');
   const activeDeliveries=(root.internalDeliveries||[]).filter(d=>d.lineId===line.lineId&&!d.cancelled);
   const activeBoms=(root.platform?.boms||[]).filter(b=>b.lineId===line.lineId&&b.state!=='Archived');
   const facts=[
    line.purchases.length&&'采购 '+line.purchases.map(p=>p.code).join('、'),
    line.productions.length&&'生产 '+line.productions.map(p=>p.code).join('、'),
    line.shipments.length&&'出运 '+line.shipments.map(s=>s.code).join('、'),
    line.shippingPlans.length&&'出运计划 '+line.shippingPlans.map(p=>p.code).join('、'),
    samples.length&&`样品（${samples.length} 项）`,
    sampleRequests.length&&`索样申请（${sampleRequests.length} 项）`,
    qcTasks.length&&`QC 任务（${qcTasks.length} 项）`,
    stock.length&&`库存 / 预留（${stock.length} 项）`,
    activeOverShips.length&&`超装审批（${activeOverShips.length} 项）`,
    activeInternal.length&&`内部面料分配（${activeInternal.length} 项）`,
    activeRfqs.length&&`询价（${activeRfqs.length} 项）`,
    activeDeliveries.length&&`内部交付（${activeDeliveries.length} 项）`,
    activeBoms.length&&`物料清单（${activeBoms.length} 项）`,
   ].filter(Boolean);
   if(facts.length){
    const onlyShippingPlans=line.shippingPlans.length&&facts.length===1;
    const hint=onlyShippingPlans
     ?'，请先调整或取消出运计划后再删行'
     :line.shippingPlans.length
      ?'，不能删除，只能减量（涉及活跃出运计划请先调整或取消出运计划）'
      :'，不能删除，只能减量';
    fail(`条目「${line.label}」已有${facts.join('；')}${hint}`,'PRECONDITION');
   }
   continue;
  }
  const next=proposed.find(l=>l.id===line.lineId),prior=root.orderLines.find(l=>l.id===line.lineId&&l.orderId===order.id) as (ChangeLine&{orderId:string})|undefined;
  // 数量、单位与分色分码都没动的条目不重核下限（避免历史溢装让交期等无关修改也被卡住）
  if(prior&&next&&prior.qty===next.qty&&prior.unit===next.unit&&stableJson(prior.breakdown||null)===stableJson(next.breakdown||null))continue;
  if(line.after!==null&&line.after<line.floor)fail(`条目「${line.label}」新数量 ${line.after} ${line.unit} 低于下限 ${line.floor} ${line.unit}（已完工 ${line.completed}、已排出运 ${line.shipped}）`);
  if(line.sizeCompleted.length&&prior?.breakdown?.kind==='garment'&&!next?.breakdown)fail(`条目「${line.label}」已有按尺码完工记录，不能清除分色分码`);
  if(next?.breakdown?.kind==='garment'&&line.sizeCompleted.length){const totals=breakdownSizeTotals(next.breakdown);for(const done of line.sizeCompleted){const planned=totals.find(t=>t.size.toLowerCase()===done.size.toLowerCase())?.quantity??0;if(planned<done.quantity)fail(`条目「${line.label}」${done.size} 码各色合计 ${planned} 低于已完工 ${done.quantity}`);}}
 }
 return impact;
}

/** 变更审批通过后：对受影响的采购单、生产分支各生成一条核对待办（不改采购或生产数据）。 */
type ChangeLineFull=ChangeLine&{price?:number};
/**
 * 变更批准后给下游发核对待办（ord31）：数量 / 分码变化通知采购与生产；减量低于已排出运与活跃计划合计时通知出运计划；单价变化通知发票（财务）；
 * 新增或删除条目通知订单负责人安排采购与出运；交期变化（beforeDue → order.due）通知该单全部未关闭的采购、生产、未离港出运与活跃出运计划（ord32，交期不自动改写）。
 * 同一对象同类未完成待办只保留最新一条。
 */
export function createOrderChangeTasks(root:MistState,context:MistContext,order:Pick<MistOrder,'id'|'code'|'due'>,before:ChangeLineFull[],after:ChangeLineFull[],beforeDue?:string){
 let created=0;const owners=mistOrderOwnerIds(root,order.id);
 const put=(kind:string,title:string,target:MistTask['target'],extra:Partial<MistTask>={})=>{root.tasks=root.tasks.filter(t=>!(t.kind===kind&&!t.done));root.tasks.unshift({id:context.id(),title,due:order.due,done:false,kind,target,assigneeIds:owners,...extra});created++;};
 const changed=after.filter(line=>{const prior=before.find(l=>l.id===line.id);return prior&&(prior.qty!==line.qty||prior.unit!==line.unit||stableJson(prior.breakdown||null)!==stableJson(line.breakdown||null));});
 const planAlerts=new Map<string,{plan:NonNullable<MistState['fulfillment']['shippingPlans']>[number];details:string[];lineId:string}>();
 for(const line of changed){const facts=orderLineFacts(root,line.id),prior=before.find(l=>l.id===line.id)!,what=prior.unit!==line.unit?`${prior.qty} ${prior.unit} → ${line.qty} ${line.unit}`:`${prior.qty} → ${line.qty} ${line.unit}`;
  for(const p of facts.purchases)put(`order-change-review:${order.id}:purchase:${p.id}`,`订单 ${order.code} 数量已变更，请核对采购 ${p.code}（${line.style} ${what}）`,{view:'procurement',id:p.id,orderLineId:line.id});
  for(const job of facts.productions)put(`order-change-review:${order.id}:production:${job.id}`,`订单 ${order.code} 数量已变更，请核对生产 ${job.code}（${line.style} ${what}）`,{view:'production-board',productionId:job.id,orderLineId:line.id});
  const committed=r4(facts.shipped+facts.planned);
  if(facts.shippingPlans.length&&((line.qty<prior.qty&&line.qty<committed)||prior.unit!==line.unit)){
   const detail=line.qty<committed?`${line.style} ${what}，低于已排出运与计划合计 ${committed} ${line.unit}`:`${line.style} ${what}`;
   for(const sp of facts.shippingPlans){
    const fullPlan=(root.fulfillment?.shippingPlans||[]).find(item=>item.id===sp.id);
    if(!fullPlan)continue;
    const entry=planAlerts.get(fullPlan.id)??{plan:fullPlan,details:[],lineId:line.id};
    entry.details.push(detail);
    planAlerts.set(fullPlan.id,entry);
   }
  }
 }
 for(const {plan,details,lineId} of planAlerts.values()){
  const assignees=[...new Set([...owners,...(plan.ownerId?[plan.ownerId]:[])])];
  put(`order-change-review:${order.id}:shippingPlan:${plan.id}`,`订单 ${order.code} 数量已变更，请核对调整出运计划 ${plan.code}（${details.join('；')}）`,{view:'shipments',id:plan.id,section:'plans',orderLineId:lineId},{assigneeIds:assignees});
 }
 const repriced=after.filter(line=>{const prior=before.find(l=>l.id===line.id);return prior&&prior.price!==undefined&&line.price!==undefined&&prior.price!==line.price;});
 if(repriced.length&&root.invoices.some(i=>i.orderId===order.id&&!i.voidedAt))put(`order-change-review:${order.id}:invoice`,`订单 ${order.code} 单价已变更，请核对已开发票（${repriced.map(l=>`${l.style} ${before.find(b=>b.id===l.id)!.price} → ${l.price}`).join('；')}）`,{view:'invoices',section:'order:'+order.id},{assigneeIds:[],permission:'invoices:write'});
 const added=after.filter(l=>!before.some(b=>b.id===l.id)),removed=before.filter(l=>!after.some(a=>a.id===l.id));
 if(added.length||removed.length)put(`order-change-review:${order.id}:lines`,`订单 ${order.code} 条目已变更（${[added.length?`新增 ${added.map(l=>l.style).join('、')}`:'',removed.length?`删除 ${removed.map(l=>l.style).join('、')}`:''].filter(Boolean).join('；')}），请安排采购与出运`,{view:'orders/detail',id:order.id});
 if(beforeDue&&beforeDue!==order.due){const lineIds=new Set(root.orderLines.filter(l=>l.orderId===order.id).map(l=>l.id));
  for(const p of (root.fulfillment?.purchases||[]).filter(x=>x.orderId===order.id&&x.state!=='cancelled'))put(`order-change-due:${order.id}:purchase:${p.id}`,`订单 ${order.code} 交期 ${beforeDue} → ${order.due}，请核对采购 ${p.code} 交期（当前 ${p.due}）`,{view:'procurement',id:p.id,orderLineId:p.lineId});
  for(const job of root.productions.filter(x=>x.orderId===order.id&&!x.closed))put(`order-change-due:${order.id}:production:${job.id}`,`订单 ${order.code} 交期 ${beforeDue} → ${order.due}，请核对生产 ${job.code} 交期（当前 ${job.due}）`,{view:'production-board',productionId:job.id,orderLineId:job.lineId});
  for(const s of (root.fulfillment?.shipments||[]).filter(x=>x.state!=='cancelled'&&x.state!=='departed'&&x.lines.some(l=>lineIds.has(l.lineId))))put(`order-change-due:${order.id}:shipment:${s.id}`,`订单 ${order.code} 交期 ${beforeDue} → ${order.due}，请核对出运 ${s.code}`,{view:'shipments',id:s.id},{assigneeIds:[],permission:MIST_LOGISTICS_DUTY});
  for(const plan of (root.fulfillment?.shippingPlans||[]).filter(x=>x.state==='planned'&&x.lines.some(l=>l.orderId===order.id||lineIds.has(l.lineId)))){
   const assignees=[...new Set([...owners,...(plan.ownerId?[plan.ownerId]:[])])];
   put(`order-change-due:${order.id}:shippingPlan:${plan.id}`,`订单 ${order.code} 交期 ${beforeDue} → ${order.due}，请核对出运计划 ${plan.code} 船期（当前 ${plan.targetDate}）`,{view:'shipments',id:plan.id,section:'plans'},{assigneeIds:assignees});
  }
 }
 return created;
}

const STATE:Record<string,string>={draft:'草稿',pending:'待审批',approved:'已批准',rejected:'已退回',cancelled:'已取消',planned:'计划中',converted:'已转出运',preparing:'准备中',ready:'待出运',departed:'已离港',cut:'开裁',sew:'车缝',finish:'后整',qc:'检验',done:'完成'};
export const impactStateLabel=(state:string)=>STATE[state]||state;
/** 审批页用的文字版影响清单（审批详情只支持文字）。 */
export function orderChangeImpactDetails(impact:OrderChangeImpact):Array<{label:string;value:string}>{
 const rows=impact.lines.filter(l=>l.purchases.length||l.productions.length||l.shipments.length||l.shippingPlans.length).map(l=>({label:'影响清单 · '+l.label,value:[
  l.purchases.length&&'采购 '+l.purchases.map(p=>`${p.code}（${impactStateLabel(p.state)}，${p.quantity} ${p.unit}）`).join('、'),
  l.productions.length&&'生产 '+l.productions.map(p=>`${p.code}（${p.factory}，${impactStateLabel(p.col)}，分配 ${p.qty}，已完工 ${p.completed}）`).join('、'),
  l.shipments.length&&'出运 '+l.shipments.map(s=>`${s.code}（${impactStateLabel(s.state)}，${s.quantity} ${l.unit}）`).join('、'),
  l.shippingPlans.length&&'出运计划 '+l.shippingPlans.map(p=>`${p.code}（${impactStateLabel(p.state)}，${p.quantity} ${l.unit}）`).join('、'),
  `下限 ${l.floor} ${l.unit}`,l.warning].filter(Boolean).join('；')}));
 if(impact.invoices.length)rows.push({label:'影响清单 · 发票',value:impact.invoices.map(i=>`${i.code}（${i.voided?'已作废':'有效'}，${i.amount} ${i.currency}，未收 ${i.open}）`).join('、')});
 return rows;
}
