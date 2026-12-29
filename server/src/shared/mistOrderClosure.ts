/** BB-ORD-5：溢短装比例与条目"按实际结案"。
 * 比例是合同商业条款（溢装上限 % / 短装下限 %，0–10），批准后修改走变更审批；未填按 0，显示"未约定，按足量"。
 * 结案数量 = 已离港数量；须无未离港的有效出运；在允许范围内业务员直接结案，超出范围生成审批（审批人=订单审批人配置，申请人不能自批）。
 * 财务应收不在此自动变更。 */
import { MistCommandError, isActiveMistInvoice, lineAmountMinor, mistMoneyMinor } from './mistWorkspacePure';
import type { MistOrder, MistOrderLine, MistState } from './mistWorkspace';
import type {OrderLineBreakdown} from './mistOrderBreakdown';

export type OrderTolerance={overPercent?:number|null;shortPercent?:number|null};
export type OrderLineClosureSource={orderId:string;lineId:string;orderCode:string;poNumber:string;style:string;name:string;unit:string;breakdown?:OrderLineBreakdown;tolerance:OrderTolerance};
export type OrderLineClosure={id:string;status:'pending'|'closed'|'rejected';quantity:number;ordered:number;min:number;max:number;reason:string;requesterId:string;requesterName:string;requestedAt:string;reviewerIds:string[];decidedBy?:string;decidedName?:string;decidedAt?:string;note?:string;source?:OrderLineClosureSource};
/** BB-ORD-6：超量出运申请。quantity 为批准后该条目累计可出（含已排出运）的上限。 */
export type OverShipRequest={id:string;status:'pending'|'approved'|'rejected';quantity:number;ordered:number;max:number;excess:number;reason:string;requesterId:string;requesterName:string;requestedAt:string;reviewerIds:string[];decidedBy?:string;decidedName?:string;decidedAt?:string;note?:string};
export type ClosableLine=MistOrderLine&{closure?:OrderLineClosure;closureHistory?:OrderLineClosure[];overShips?:OverShipRequest[]};
/** A previous request remains a submitted record; neither current contract edits nor display names rebuild it. */
export function orderLineClosures(line:ClosableLine){return [...(line.closureHistory||[]).filter(c=>c.status==='rejected'&&c.id!==line.closure?.id),...(line.closure?[line.closure]:[])];}
export function closureSource(line:ClosableLine,c:OrderLineClosure){const s=c.source;return s?.orderId===line.orderId&&s.lineId===line.id?s:undefined;}
export const TOLERANCE_NONE='未约定，按足量';
export const CLOSE_SETTLEMENT_HINT='请到发票/收款核对结算金额';

const r4=(v:number)=>Math.round(v*10000)/10000;
function fail(message:string,code='VALIDATION'):never{throw new MistCommandError(code,message);}

export function normalizeTolerancePercent(value:unknown,label:string):number|null{
 if(value===undefined||value===null||value==='')return null;const v=Number(value);
 if(!Number.isFinite(v)||v<0||v>10)fail(label+'须为 0 至 10 之间的百分数');return r4(v);
}
export function toleranceOf(contract:OrderTolerance|undefined|null){const over=contract?.overPercent??null,short=contract?.shortPercent??null;return{over:over??0,short:short??0,agreed:over!==null||short!==null};}
export function toleranceText(contract:OrderTolerance|undefined|null){const t=toleranceOf(contract);return t.agreed?`溢装 +${t.over}% / 短装 −${t.short}%`:TOLERANCE_NONE;}
const TOL_SCALE4=BigInt(10000);
const TOL_PCT_BASE=BigInt(1000000);
const TOL_PCT_HALF=BigInt(500000);
const TOL_MAX_SAFE=BigInt(Number.MAX_SAFE_INTEGER);
export const tolScaled4=(v:number)=>{
 if(!Number.isFinite(v))fail('数量或溢短装比例无效');
 const s=String(v);
 if(/^-?\d+(\.\d{1,4})?$/.test(s)){
  const neg=s.startsWith('-');
  const [w,f='']=(neg?s.slice(1):s).split('.');
  const raw=BigInt(w)*TOL_SCALE4+BigInt(f.padEnd(4,'0'));
  if(raw>TOL_MAX_SAFE||raw<-TOL_MAX_SAFE)fail('溢短装数量超出支持范围');
  return neg?-raw:raw;
 }
 const scaled=Math.round(v*10000);
 if(!Number.isFinite(scaled)||!Number.isSafeInteger(scaled))fail('溢短装数量超出支持范围');
 return BigInt(scaled);
};
const scaled4ToNumber=(scaled:bigint)=>{
 if(scaled>TOL_MAX_SAFE||scaled<-TOL_MAX_SAFE)fail('溢短装数量超出支持范围');
 return Number(scaled)/10000;
};
const sumScaled4=(values:number[])=>values.reduce((s,v)=>s+tolScaled4(v),BigInt(0));
const tolMulPct=(qtyScaled:bigint,factorPctScaled:bigint)=>{
 const num=qtyScaled*factorPctScaled;
 const out=num>=BigInt(0)?(num+TOL_PCT_HALF)/TOL_PCT_BASE:-((-num+TOL_PCT_HALF)/TOL_PCT_BASE);
 if(out>TOL_MAX_SAFE||out<-TOL_MAX_SAFE)fail('溢短装数量超出支持范围');
 return Number(out)/10000;
};
export function toleranceRange(qty:number,contract:OrderTolerance|undefined|null){
 const t=toleranceOf(contract),q=tolScaled4(qty);
 const short=tolScaled4(t.short),over=tolScaled4(t.over);
 if(short<BigInt(0)||short>TOL_PCT_BASE||over<BigInt(0))fail('溢短装比例无效');
 return{min:tolMulPct(q,TOL_PCT_BASE-short),max:tolMulPct(q,TOL_PCT_BASE+over)};
}

/** 条目出运事实：已排（非取消，含已离港）、已离港、未离港有效出运。 */
export function lineShipmentFacts(root:MistState,lineId:string){
 const live=(root.fulfillment?.shipments||[]).filter(s=>s.state!=='cancelled'&&s.lines.some(l=>l.lineId===lineId));
 const qtyScaled=(s:typeof live[number])=>sumScaled4(s.lines.filter(l=>l.lineId===lineId).map(l=>l.quantity));
 const open=live.filter(s=>s.state!=='departed');
 const planned=live.reduce((acc,s)=>acc+qtyScaled(s),BigInt(0));
 const departed=live.filter(s=>s.state==='departed').reduce((acc,s)=>acc+qtyScaled(s),BigInt(0));
 return{planned:scaled4ToNumber(planned),departed:scaled4ToNumber(departed),open:open.map(s=>({id:s.id,code:s.code,quantity:scaled4ToNumber(qtyScaled(s))}))};
}
/** "分批与尾数"展示：允许范围、已排、已离港、剩余待出、是否在范围内（已排未离港也预判）。 */
export function lineToleranceStatus(root:MistState,order:Pick<MistOrder,'id'>&{governance?:{contract?:OrderTolerance}},line:MistOrderLine){
 const contract=order.governance?.contract,range=toleranceRange(line.qty,contract),facts=lineShipmentFacts(root,line.id);
 const plannedScaled=tolScaled4(facts.planned),maxScaled=tolScaled4(range.max),minScaled=tolScaled4(range.min),lineQtyScaled=tolScaled4(line.qty);
 const verdict=plannedScaled>maxScaled?'over':plannedScaled<minScaled?'short':'within';
 const remaining=plannedScaled>=lineQtyScaled?0:scaled4ToNumber(lineQtyScaled-plannedScaled);
 return{...range,...facts,agreed:toleranceOf(contract).agreed,text:toleranceText(contract),remaining,verdict:verdict as 'over'|'short'|'within',closure:(line as ClosableLine).closure};
}
export function closureLabel(c:OrderLineClosure|undefined){if(!c)return '';return c.status==='closed'?`已结案（实际 ${c.quantity} / 订单 ${c.ordered}，${c.reason}）`:c.status==='pending'?`结案待审批（实际 ${c.quantity} / 订单 ${c.ordered}，${c.reason}）`:`结案申请已退回（${c.note||c.reason}）`;}
export function isLineClosed(line:MistOrderLine|undefined){return (line as ClosableLine|undefined)?.closure?.status==='closed';}
/** 出运 / 采购等下游调用：已结案或结案待审批的条目不能再建出运或变更采购。 */
export function assertOrderLineOpen(line:MistOrderLine,action='建出运'){const c=(line as ClosableLine).closure;if(c?.status==='closed')fail(`条目「${line.style} · ${line.name}」已结案，不能再${action}`,'PRECONDITION');if(c?.status==='pending')fail(`条目「${line.style} · ${line.name}」结案审批中，不能再${action}`,'PRECONDITION');}
/** 订单履约完成：所有条目已出足（离港 ≥ 订单数量）或已结案。 */
export function orderLinesComplete(root:MistState,lines:MistOrderLine[]){return lines.length>0&&lines.every(line=>isLineClosed(line)||lineShipmentFacts(root,line.id).departed>=line.qty);}

/* ── BB-ORD-6：出运超出溢装上限须经理审批 ── */
export const OVER_SHIP_REQUIRED='超出允许溢装，须经理审批';
export const SHORT_SHIP_HINT='本条目预计短装';
/** 已批准的超量额度（取当前合同数量基线下的最大批准数量）；没有或订单数量变更后旧基线失效则为 0。 */
export function approvedOverShip(line:MistOrderLine|undefined){if(!line||!Number.isFinite(line.qty)||line.qty<0)return 0;const currentScaled=tolScaled4(line.qty);return Math.max(0,...((line as ClosableLine).overShips||[]).filter(r=>r.status==='approved'&&(r.ordered===undefined||(typeof r.ordered==='number'&&Number.isFinite(r.ordered)&&r.ordered>=0&&tolScaled4(r.ordered)===currentScaled))).map(r=>r.quantity));}
export function pendingOverShip(line:MistOrderLine|undefined){return ((line as ClosableLine|undefined)?.overShips||[]).find(r=>r.status==='pending');}
/** 条目累计可出上限 = max(溢装上限, 已批准超量数量)。 */
export function lineShipLimit(line:MistOrderLine,contract:OrderTolerance|undefined|null){const range=toleranceRange(line.qty,contract);return{...range,approved:approvedOverShip(line),limit:Math.max(range.max,approvedOverShip(line))};}
/** 出运保存预判（前后端共用）：cumulative = 本票 + 其他未取消出运。超出上限 → over；低于短装下限 → short（不拦截，仅提示）。 */
export function shipmentToleranceCheck(line:MistOrderLine,contract:OrderTolerance|undefined|null,cumulative:number){const l=lineShipLimit(line,contract),totalScaled=tolScaled4(cumulative),limitScaled=tolScaled4(l.limit),minScaled=tolScaled4(l.min),total=scaled4ToNumber(totalScaled);return{...l,cumulative:total,excess:totalScaled>limitScaled?scaled4ToNumber(totalScaled-limitScaled):0,verdict:(totalScaled>limitScaled?'over':totalScaled<minScaled?'short':'within') as 'over'|'short'|'within'};}
export function assertShipmentWithinTolerance(line:MistOrderLine,contract:OrderTolerance|undefined|null,cumulative:number){const c=shipmentToleranceCheck(line,contract,cumulative);if(c.verdict==='over')fail(`${OVER_SHIP_REQUIRED}：条目「${line.style} · ${line.name}」累计出运 ${c.cumulative}，${c.approved>c.max?`已批准上限 ${c.limit}`:`溢装上限 ${c.max}`}，超出 ${c.excess} ${line.unit}`,'PRECONDITION');return c;}
export function overShipLabel(r:OverShipRequest,unit?:string){const s=r.status==='approved'?'已批准':r.status==='pending'?'待审批':'已退回';const fmt=(n:number)=>Number.isFinite(n)?n.toLocaleString('en-US',{maximumFractionDigits:4}):String(n);const u=unit?.trim()?` ${unit.trim()}`:'';return `${s}：累计可出 ${fmt(r.quantity)}${u}（溢装上限 ${fmt(r.max)}${u}，超出 ${fmt(r.excess)}${u}），${r.reason}${r.note?`；审批意见：${r.note}`:''}`;}

/* ── 开票上限与出运上限同口径：条目累计可开票 = lineShipLimit(...).limit × 单价 ── */
type InvoiceShipLine={lineId:string;quantity:number};
type InvoiceCapOrder=Pick<MistOrder,'id'>&{governance?:{contract?:OrderTolerance}};
/**
 * 已开有效销售发票按条目归属：数量取来源 CI 出运的本订单条目数量；金额按发票实际金额分摊，
 * 权重为“数量 × 开票时单价”（旧记录无开票时单价则用当前单价），整数分最大余数法处理尾差，分摊合计恒等于发票金额。
 * 旧独立开票（无来源 CI）只有订单级金额，计入 unattributed。
 */
export function orderInvoicedByLine(root:MistState,orderId:string){
 const qtyScaled=new Map<string,bigint>(),amount=new Map<string,bigint>();let unattributed=BigInt(0);
 for(const invoice of root.invoices.filter(i=>i.orderId===orderId&&isActiveMistInvoice(i))){
  const total=BigInt(mistMoneyMinor(invoice.amount));
  const doc=invoice.sourceDocumentId?(root.fulfillment?.documents||[]).find(d=>d.id===invoice.sourceDocumentId&&d.type==='CI'):undefined;
  const shipment=doc?(root.fulfillment?.shipments||[]).find(s=>s.id===doc.shipmentId):undefined;
  const weights=new Map<string,bigint>();
  for(const l of shipment?.lines.filter(l=>l.orderId===orderId)||[]){
   const row=root.orderLines.find(x=>x.id===l.lineId);if(!row)continue;
   qtyScaled.set(l.lineId,(qtyScaled.get(l.lineId)||BigInt(0))+tolScaled4(l.quantity));
   const price=(invoice.issuedLinePrices&&Object.prototype.hasOwnProperty.call(invoice.issuedLinePrices,l.lineId)?invoice.issuedLinePrices[l.lineId]:undefined)??row.price;
   weights.set(l.lineId,(weights.get(l.lineId)||BigInt(0))+BigInt(lineAmountMinor(l.quantity,price)));
  }
  const weight=[...weights.values()].reduce((n,v)=>n+v,BigInt(0));
  if(!weights.size||weight===BigInt(0)){unattributed+=total;continue;}
  const shares=[...weights].map(([lineId,w])=>{const exact=total*w;return{lineId,minor:exact/weight,rest:exact%weight};});
  let left=total-shares.reduce((n,x)=>n+x.minor,BigInt(0));
  for(const x of [...shares].sort((a,b)=>a.rest===b.rest?0:a.rest>b.rest?-1:1)){if(left<=BigInt(0))break;x.minor+=BigInt(1);left-=BigInt(1);}
  for(const x of shares)amount.set(x.lineId,(amount.get(x.lineId)||BigInt(0))+x.minor);
 }
 const qty=new Map<string,number>();
 for(const [lineId,q] of qtyScaled)qty.set(lineId,scaled4ToNumber(q));
 return{qty,amount,unattributed};
}
/**
 * 销售发票额度校验（CI、纯内销国内发票与旧独立开票共用）。
 * - CI：lines 为本出运的本订单条目数量；每条目累计开票数量不超过 lineShipLimit（溢装上限 / 已批准超量），
 *   无条目归属的旧独立开票只能占用各条目上限金额扣除已归属开票后的剩余。
 * - 纯内销国内发票（allowShippedOverTolerance: true，无 lines）：按条目基于合法实发溢装事实计算上限
 *   max(row.qty, min(planned, limit)) × price（BigInt 精准累加）；无溢装发运事实时严格等于 100% 原合同额。
 * - 旧独立开票（无 lines 且未启用 allowShippedOverTolerance）：没有数量依据，不能使用溢装或超量额度；有效发票实际合计 + 本次不超过合同金额。
 * 已开发票一律按实际 invoice.amount 计，单价事后调整不改变已开金额。
 * 返回 'total' 表示订单级额度不足（调用方保留原提示），其他字符串为条目超限提示。
 */
export function orderInvoiceCapProblem(root:MistState,order:InvoiceCapOrder,next:{lines?:InvoiceShipLine[];amount:number;allowShippedOverTolerance?:boolean}):string|null{
 const contract=order.governance?.contract,rows=root.orderLines.filter(l=>l.orderId===order.id);
 if(!next.lines){
  const issued=root.invoices.filter(i=>i.orderId===order.id&&isActiveMistInvoice(i)).reduce((n,i)=>n+BigInt(mistMoneyMinor(i.amount)),BigInt(0));
  const cap=rows.reduce((n,row)=>{
   const qty=next.allowShippedOverTolerance?r4(Math.max(row.qty,Math.min(lineShipmentFacts(root,row.id).departed,lineShipLimit(row,contract).limit))):row.qty;
   return n+BigInt(lineAmountMinor(qty,row.price));
  },BigInt(0));
  return issued+BigInt(mistMoneyMinor(next.amount))>cap?'total':null;
 }
 const used=orderInvoicedByLine(root,order.id);
 const usedQtyScaled=new Map<string,bigint>();
 for(const [lineId,q] of used.qty)usedQtyScaled.set(lineId,tolScaled4(q));
 for(const l of next.lines){const row=rows.find(x=>x.id===l.lineId);if(!row)return '开票条目不属于来源订单';usedQtyScaled.set(row.id,(usedQtyScaled.get(row.id)||BigInt(0))+tolScaled4(l.quantity));used.amount.set(row.id,(used.amount.get(row.id)||BigInt(0))+BigInt(lineAmountMinor(l.quantity,row.price)));}
 let room=BigInt(0);
 for(const row of rows){
  const limit=lineShipLimit(row,contract).limit,totalScaled=usedQtyScaled.get(row.id)||BigInt(0),total=scaled4ToNumber(totalScaled);
  if(totalScaled>tolScaled4(limit))return `条目「${row.style} · ${row.name}」累计开票 ${total} ${row.unit}，超过可开票上限 ${limit} ${row.unit}（${limit>toleranceRange(row.qty,contract).max?'已批准超量':'合同溢装上限'}）`;
  const usedAmount=used.amount.get(row.id)||BigInt(0);
  const lineRoom=BigInt(lineAmountMinor(limit,row.price))-usedAmount;
  room+=lineRoom;
 }
 return used.unattributed>TOL_MAX_SAFE||(used.unattributed>BigInt(0)&&used.unattributed>room)?'total':null;
}
