import type {MistState} from './mistWorkspace';
import type {FulfillmentPacking,FulfillmentShipment} from './mistFulfillment';
import {lineShipLimit,toleranceOf} from './mistOrderClosure';
import type {FabricBreakdown,GarmentBreakdown,OrderLineBreakdown} from './mistOrderBreakdown';

export type PackingSku={color:string;size:string;quantity:number};
const label=(s:string)=>s.normalize('NFC').trim().toLowerCase();
const key=(color:string,size:string)=>JSON.stringify([label(color),label(size)]);
export function packingSpecification(root:MistState,lineId:string):GarmentBreakdown|undefined{
 const line=root.orderLines.find(l=>l.id===lineId);
 const breakdown=(line as typeof line & {breakdown?:OrderLineBreakdown})?.breakdown;
 return breakdown?.kind==='garment'?breakdown:undefined;
}
export function packingFabricSpecification(root:MistState,lineId:string):FabricBreakdown|undefined{
 const line=root.orderLines.find(l=>l.id===lineId);
 const breakdown=(line as typeof line & {breakdown?:OrderLineBreakdown})?.breakdown;
 return breakdown?.kind==='fabric'?breakdown:undefined;
}
/** A package row represents one actual fabric colour; an unrecorded colour is never inferred. */
export function packingFabricColorError(root:MistState,lineId:string,color:unknown):string{
 const spec=packingFabricSpecification(root,lineId);
 if(!spec)return color===undefined||color===''?'':'当前条目没有可核对的面料颜色';
 if(typeof color!=='string'||!color.trim())return '请填写每件面料的颜色';
 return spec.rows.some(row=>label(row.color)===label(color))?'':'装箱颜色不在当前订单中';
}
function fabricColorBlocker(root:MistState,shipment:FulfillmentShipment,packing:FulfillmentPacking[]):string{
 if(shipment.packingColorVersion!==1)return '';
 for(const source of shipment.lines){
  const spec=packingFabricSpecification(root,source.lineId),line=root.orderLines.find(l=>l.id===source.lineId);if(!spec||!line)continue;
  const relevant=packing.filter(row=>row.lineId===line.id&&root.fulfillment.shipments.some(s=>s.id===row.shipmentId&&s.state!=='cancelled'));
  for(const row of relevant){const error=packingFabricColorError(root,row.lineId,row.fabricColor);if(error)return `${row.carton}：${error}`;}
  const order=root.orders.find(o=>o.id===line.orderId),contract=order?.governance?.contract;
  const tolerance=toleranceOf(contract),limit=lineShipLimit(line,contract),extra=Math.max(0,limit.approved-limit.max);
  let excess=0,first='';
  for(const row of spec.rows){
   const actual=Math.round(relevant.filter(r=>label(r.fabricColor||'')===label(row.color)).reduce((sum,r)=>sum+r.quantity,0)*10000)/10000;
   const max=Math.round(row.quantity*(1+tolerance.over/100)*10000)/10000;
   if(actual>max){excess+=actual-max;first ||= `${row.color} 累计装箱 ${actual} 超出合同上限 ${max}`;}
  }
  if(Math.round(excess*10000)>Math.round(extra*10000))return first;
 }
 return '';
}
/** Returns a validation message; never infers an assortment from the ordered ratio. */
export function packingSkuError(root:MistState,lineId:string,quantity:number,raw:unknown):string{
 const spec=packingSpecification(root,lineId);
 if(!spec)return raw===undefined||Array.isArray(raw)&&!raw.length?'':'该订单条目未登记分色分码，无法核对本箱颜色尺码：装箱请不填分色分码，或先在订单条目补登分色分码';
 if(!Array.isArray(raw)||!raw.length)return '请填写每箱分色分码数量';
 if(raw.length>1800)return '每箱分色分码明细过多';
 const seen=new Set<string>();let total=0;
 for(const cell of raw){
  if(!cell||typeof cell.color!=='string'||!spec.rows.some(r=>label(r.color)===label(cell.color)))return '装箱颜色不在当前订单中';
  if(typeof cell.size!=='string'||!spec.sizes.some(s=>label(s)===label(cell.size)))return '装箱尺码不在当前订单中';
  const k=key(cell.color,cell.size);if(seen.has(k))return '同一箱的颜色尺码不能重复';seen.add(k);
  if(typeof cell.quantity!=='number'||!Number.isSafeInteger(cell.quantity)||cell.quantity<0)return '分色分码数量须为非负整数';
  total+=cell.quantity;
 }
 return total===quantity?'':`分色分码合计 ${total} 与本箱数量 ${quantity} 不一致`;
}
/** Versioned detailed packing leaves old issued consignments intact until explicitly supplemented. */
export function packingBreakdownBlocker(root:MistState,shipment:FulfillmentShipment,packing=root.fulfillment.packing):string{
 const fabricError=fabricColorBlocker(root,shipment,packing);if(fabricError)return fabricError;
 if(shipment.packingDetailVersion!==2)return '';
 const rows=packing.filter(r=>r.shipmentId===shipment.id);
 for(const row of rows){const error=packingSkuError(root,row.lineId,row.quantity,row.assortment);if(error)return `${row.carton}：${error}`;}
 for(const source of shipment.lines){
  const line=root.orderLines.find(l=>l.id===source.lineId),spec=packingSpecification(root,source.lineId);
  if(!line||!spec)continue;
  const relevant=packing.filter(r=>r.lineId===line.id&&root.fulfillment.shipments.some(s=>s.id===r.shipmentId&&s.state!=='cancelled'));
  for(const row of relevant){const error=packingSkuError(root,row.lineId,row.quantity,row.assortment);if(error)return `出运 ${root.fulfillment.shipments.find(s=>s.id===row.shipmentId)?.code||''}：${row.carton} ${error}`;}
  const branchRows=relevant.filter(r=>r.productionId===source.productionId);
  const completion=root.fulfillment.productionFacts.find(f=>f.productionId===source.productionId)?.completion;
  if(completion?.sizeQuantities.length){
   for(const actual of completion.sizeQuantities){const packed=branchRows.flatMap(r=>r.assortment||[]).filter(c=>label(c.size)===label(actual.size)).reduce((n,c)=>n+c.quantity,0);if(packed>actual.quantity)return `${actual.size} 累计装箱 ${packed} 超出本分支完工 ${actual.quantity}`;}
   if(branchRows.flatMap(r=>r.assortment||[]).some(c=>!completion.sizeQuantities.some(a=>label(a.size)===label(c.size))))return '装箱尺码不在本分支完工明细中';
  }
  const order=root.orders.find(o=>o.id===line.orderId),contract=order?.governance?.contract;
  if(contract?.quantityBasis!=='size')continue;
  const tolerance=toleranceOf(contract),limit=lineShipLimit(line,contract),extra=Math.max(0,limit.approved-limit.max);
  let excess=0;let first='';
  for(const row of spec.rows)for(let i=0;i<spec.sizes.length;i++){
   const actual=relevant.flatMap(r=>r.assortment||[]).filter(c=>key(c.color,c.size)===key(row.color,spec.sizes[i])).reduce((n,c)=>n+c.quantity,0);
   const max=Math.floor(row.quantities[i]*(1+tolerance.over/100)+1e-8);
   if(actual>max){excess+=actual-max;first ||= `${row.color} · ${spec.sizes[i]} 累计装箱 ${actual} 超出合同上限 ${max}`;}
  }
  // A separately approved extra-shipment quota is shared, not multiplied per SKU.
  if(excess>extra)return first;
 }
 return '';
}
export const packingPhysicalKey=(row:Omit<FulfillmentPacking,'id'|'shipmentId'>)=>JSON.stringify([row.lineId,row.productionId||'',row.carton,row.quantity,row.netWeight,row.grossWeight,row.volume,row.note]);

export function canonicalPackingSkus(root:MistState,lineId:string,cells:PackingSku[]):PackingSku[]{
 const spec=packingSpecification(root,lineId);if(!spec)return [];
 return cells.filter(cell=>cell.quantity>0).map(cell=>({color:spec.rows.find(row=>label(row.color)===label(cell.color))!.color,size:spec.sizes.find(size=>label(size)===label(cell.size))!,quantity:cell.quantity}));
}
export function canSupplementPacking(root:MistState,shipment:FulfillmentShipment){
 const needsGarment=shipment.packingDetailVersion!==2&&shipment.lines.some(line=>!!packingSpecification(root,line.lineId));
 const needsFabric=shipment.domain==='fabric'&&shipment.packingColorVersion!==1&&shipment.lines.some(line=>!!packingFabricSpecification(root,line.lineId));
 return (needsGarment||needsFabric)&&shipment.state!=='departed'&&shipment.state!=='cancelled'
  &&root.fulfillment.documents.some(d=>d.shipmentId===shipment.id&&d.status==='issued'&&['CI','PL'].includes(d.type))
  &&!root.fulfillment.customs.some(c=>c.shipmentId===shipment.id&&c.status!=='draft');
}
const PACKING_RANGE_RE=/^([A-Za-z_-]*?)(\d+)\s*([-–—~～])\s*([A-Za-z_-]*?)(\d+)$/;
const PACKING_SINGLE_RE=/^([A-Za-z_-]*?)(\d+)$/;
const PACKING_RANGE_PREFIXES=new Set(['C','CTN','CARTON','BOX','BX','B','R','RL','ROLL','P','PK','PKG','PACK','PLT','PALLET','BAG','BALE','CASE','NO']);
const PACKING_NON_RANGE_PREFIXES=new Set(['LOT','BATCH','PO','SO','INV','SKU','STYLE','ITEM','YR','YEAR','ORDER','JOB','WO','DEV']);
const MAX_PACKING_RANGE_SPAN=100_000;

function parsePackingRange(text:string):{prefix:string;start:number;end:number}|null{
 const m=text.match(PACKING_RANGE_RE);
 if(!m)return null;
 const [,rawLeftPrefix,s1,sep,rawRightPrefix,s2]=m;
 const leftPrefix=rawLeftPrefix.toUpperCase(),rightPrefix=rawRightPrefix.toUpperCase();
 if(rightPrefix&&rightPrefix!==leftPrefix)return null;
 // 右侧带前导零且位数与左侧不同（如 A1-005、CTN1-05）属层级单箱号，不视作区间。
 if(s2.startsWith('0')&&s2.length!==s1.length)return null;
 const start=Number(s1),end=Number(s2);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<start)return null;
 if(end-start+1>MAX_PACKING_RANGE_SPAN)return null;
 if(leftPrefix&&!rightPrefix&&sep==='-'){
  const basePrefix=leftPrefix.replace(/[_-]+$/,'');
  if(PACKING_NON_RANGE_PREFIXES.has(basePrefix))return null;
  if(PACKING_RANGE_PREFIXES.has(basePrefix)){
   // 合理包装前缀（如 CTN01-10、C1-10、CTN01-100），但拦截 1–2 位连字符直跳 4 位年份/批次号（如 B1-2026、C1-1005）。
   if(s2.length>=4&&s2.length-s1.length>1)return null;
  }else if(/^[A-Z]$/.test(basePrefix)){
   // 单字母分款/分色箱头唛（如 A1-10、A01-10、A11-20、A01-100、A0001-0050），拦截 A1-1005、A01-1005、A1-2026、A1001-2026。
   if(!((s2.length<=3&&s2.length-s1.length<=1)||(s1.length===s2.length&&s1.startsWith('0'))))return null;
  }else if(!((s1.length===s2.length&&s2.length<=3)||(s1.length===s2.length&&s1.startsWith('0')))){
   // 未知多字母前缀仅放行同位数短区间或同位数补零区间（如 GAR01-10 + GAR11-20），拦截 GAR1-2026、GAR01-1005、GAR1001-2026。
   return null;
  }
 }
 return {prefix:leftPrefix,start,end};
}

/** 统一统计装箱总箱数 / 总包件数：支持逐箱号及区间写法（如 CTN01-25、R01-R10、1-25），区间与单箱按规范化前缀合并去重，确保货运、CI/PL 与报关单口径完全一致。 */
export function countPackingPackages(rows: Array<{ carton: string }>): number {
 const rangesByPrefix=new Map<string,Array<[number,number]>>();
 const opaqueSingles=new Set<string>();
 for(const row of rows){
  const text=row.carton.trim();
  if(!text)continue;
  const range=parsePackingRange(text);
  if(range){
   const list=rangesByPrefix.get(range.prefix)||[];
   list.push([range.start,range.end]);
   rangesByPrefix.set(range.prefix,list);
   continue;
  }
  const single=text.match(PACKING_SINGLE_RE);
  if(single){
   const num=Number(single[2]);
   if(Number.isSafeInteger(num)){
    const prefix=single[1].toUpperCase();
    const list=rangesByPrefix.get(prefix)||[];
    list.push([num,num]);
    rangesByPrefix.set(prefix,list);
    continue;
   }
  }
  opaqueSingles.add(text.toUpperCase());
 }
 let total=opaqueSingles.size;
 for(const list of rangesByPrefix.values()){
  list.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  let curStart=list[0][0],curEnd=list[0][1];
  for(let i=1;i<list.length;i++){
   const [start,end]=list[i];
   if(start<=curEnd+1){if(end>curEnd)curEnd=end;}
   else{total+=curEnd-curStart+1;curStart=start;curEnd=end;}
  }
  total+=curEnd-curStart+1;
 }
 return total;
}
