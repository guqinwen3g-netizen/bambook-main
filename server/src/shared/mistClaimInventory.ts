import {notifyMist,notificationOwners} from './mistNotifications';
import { isCalendarDay } from './mistBusinessClock';
/** Physical customer returns use the sole Mist stock ledger; approval is owned by Claims. */
import { assertStockMovementCapacity, MistCommandError, mistOrderOwnerIds } from './mistWorkspacePure';
import type { MistState, MistContext, MistCommandResult } from './mistWorkspace';
import { mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { getExecutedClaimGoodsSource, type PlatformClaimGoodsSource, type PlatformClaimGoods } from './mistPlatform';
import {canVerifyClaim,claimQcPermission} from './mistClaimCoordination';
import {productionSupplierUnavailableReason,supplierBusinessDay,supplierUnavailableReason} from './mistSupplierStatus';
import {relationHoldReason,supplierRelationArchivedReason} from './mistRelationHold';
import {sampleLoanHoldOpen} from './mistStockSampleLoan';
import type {FulfillmentStock,FulfillmentStockMovement} from './mistFulfillment';

export type ClaimInventoryWarehouse={id:string;code:string;name:string;address:string;active:boolean;supplierId?:string;custodian?:'company'|'supplier';createdAt:string;updatedAt:string};
export type ClaimReturnReceipt={id:string;code:string;claimId:string;warehouseId:string;goodsIds:string[];createdAt:string;actorId:string;actor:string};
type RepairActor={at:string;actorId:string;actor:string};
export type ClaimRepairDispatch=RepairActor&{id:string;receivedEventId:string;stockId:string;batchNumber:string;originWarehouseId:string;originWarehouseName:string;originLocation:string;quantity:number;unit:string;supplierId:string;supplierName:string;warehouseId:string;warehouseName:string;address:string;location:string;date:string;recipient:string;reference:string;basis:string;fileIds:string[];movementId:string;returned?:RepairActor&{id:string;date:string;warehouseId:string;warehouseName:string;location:string;recipient:string;reference:string;basis:string;fileIds:string[];movementId:string}};
/** Latest physical custody for one original received batch; the formal RT source stays immutable. */
export const latestRepairDispatch=(goods:Pick<PlatformClaimGoods,'repairDispatches'>,recordId:string)=>goods.repairDispatches?.filter(row=>row.receivedEventId===recordId).at(-1);
export function pendingRepairDispatch(goods:Pick<PlatformClaimGoods,'repairDispatches'>,recordId:string){const latest=latestRepairDispatch(goods,recordId);return latest&&!latest.returned?latest:undefined;}
export function unrecordedRepairDispatch(goods:Pick<PlatformClaimGoods,'repairDispatches'|'repairs'>,recordId:string){const latest=latestRepairDispatch(goods,recordId);return latest?.returned&&!goods.repairs?.some(job=>job.externalDispatchId===latest.id)?latest:undefined;}

/** Repair work is shared with Claims/QC; physical stock and movement records remain in Inventory. */
export type ClaimRepairJob=RepairActor&{id:string;receivedEventId:string;stockId:string;batchNumber:string;quantity:number;unit:string;domain:'fabric'|'garment';warehouseId:string;place:string;supplierId:string;supplierName:string;externalDispatchId?:string;technician:string;completedAt:string;basis:string;fileIds:string[];qc?:RepairActor&{id:string;result:'pass'|'fail';checkedAt:string;basis:string;fileIds:string[]};handback?:RepairActor&{id:string;date:string;customerId:string;recipient:string;reference:string;basis:string;fileIds:string[];unlockMovementId:string;outboundMovementId:string}};
export type ClaimReceivedRecord={id:string;returnReceiptId:string;goodsId:string;stockId:string;source:PlatformClaimGoodsSource;quantity:number;unit:string;warehouseId:string;batchNumber:string;location:string;ownership:'Owned'|'Transferred';ownerCustomerId?:string;ownershipDate:string;ownershipEvidence:string;receivedAt:string;basis:string;fileIds:string[];at:string;actorId:string;actor:string;inboundMovementId:string;holdMovementId:string;releasedRepairId?:string;disposal?:{id:string;basis:string;fileIds:string[];at:string;actorId:string;actor:string;unlockMovementId:string;outboundMovementId:string}};
export type ClaimInventoryCommand=
 |{type:'fulfillment.claimInventory.warehouse.save';payload:{id?:string;code:string;name:string;address:string;active:boolean;supplierId?:string;custodian?:'company'|'supplier'}}
 |{type:'fulfillment.claimInventory.receive';payload:{goodsId:string;quantity:number;unit:string;warehouseId:string;location:string;batchNumber:string;ownership:'Owned'|'Transferred';ownershipDate:string;ownershipEvidence:string;receivedAt:string;basis:string;fileIds:string[]}}
 |{type:'fulfillment.claimInventory.scrap';payload:{goodsId:string;receivedEventId:string;basis:string;fileIds:string[]}}
 |{type:'fulfillment.claimInventory.repair.dispatch';payload:{goodsId:string;receivedEventId:string;supplierId:string;warehouseId:string;location:string;date:string;recipient:string;reference:string;basis:string;fileIds:string[]}}
 |{type:'fulfillment.claimInventory.repair.return';payload:{goodsId:string;dispatchId:string;date:string;recipient:string;reference:string;basis:string;fileIds:string[]}}
 |{type:'fulfillment.claimInventory.repair.record';payload:{goodsId:string;receivedEventId:string;supplierId:string;technician:string;completedAt:string;basis:string;fileIds:string[]}}
 |{type:'fulfillment.claimInventory.repair.qc';payload:{goodsId:string;repairId:string;result:'pass'|'fail';checkedAt:string;basis:string;fileIds:string[]}}
 |{type:'fulfillment.claimInventory.repair.handback';payload:{goodsId:string;repairId:string;date:string;recipient:string;reference:string;basis:string;fileIds:string[]}};
type NumberContext=MistContext&{consumeBusinessNumber?:(prefix:'RT')=>string};
const fail=(message:string,code='VALIDATION'):never=>{throw new MistCommandError(code,message);};
const text=(value:unknown,label:string,max=4000)=>typeof value==='string'&&!!value.trim()&&value.length<=max?value.trim():fail(label+'未填写或格式无效');
const EXACT_DEC4_RE=/^\d+(?:\.\d{1,4})?$/;
const amount=(value:unknown,label='数量'):number=>typeof value==='number'&&Number.isFinite(value)&&value>0&&value<=1e9&&EXACT_DEC4_RE.test(String(value))?value:fail(label+'须为正数，最多四位小数');
const units=(value:number)=>Math.round(value*10000);
const total=(values:number[])=>values.reduce((sum,value)=>sum+units(value),0)/10000;
const same=(a:unknown,b:unknown)=>JSON.stringify(a&&typeof a==='object'?Object.entries(a).sort(([x],[y])=>x.localeCompare(y)):a)===JSON.stringify(b&&typeof b==='object'?Object.entries(b).sort(([x],[y])=>x.localeCompare(y)):b);
function day(value:unknown,label:string){const result=text(value,label,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(result)||!Number.isFinite(Date.parse(result+'T00:00:00Z'))||!isCalendarDay(result))fail(label+'须为有效日期');return result;}
function files(root:MistState,ids:unknown){if(!Array.isArray(ids)||ids.length>100)fail('凭据附件格式无效');return [...new Set((ids as unknown[]).map(id=>{const value=text(id,'附件编号',200);if(!root.files.some(file=>file.id===value))fail('凭据附件不属于本公司');return value;}))];}
function repairEvidence(root:MistState,ids:unknown,allowed:string[]){const result=files(root,ids);if(result.some(id=>!allowed.includes(id)))fail('返修凭据须已归入本案件');return result;}
function actor(context:MistContext){return {actorId:text(context.actorId,'实际登录账号',200),actor:text(context.actorName,'实际经手业务员',200)};}
function readData(root:MistState){const f=root.fulfillment;return{...f,warehouses:f.warehouses??[],returnReceipts:f.returnReceipts??[],receivedRecords:f.receivedRecords??[]};}
function data(root:MistState){const f=root.fulfillment;f.warehouses||=[];f.returnReceipts||=[];f.receivedRecords||=[];return f;}
function warehouse(root:MistState,id:string){const row=data(root).warehouses.find(item=>item.id===id);if(!row||!row.active)fail('请选择本公司真实启用的仓库','PRECONDITION');return row!;}
function active(root:MistState,goodsId:string){const scope=getExecutedClaimGoodsSource(root,goodsId);if(['Closed','Cancelled'].includes(scope.claim.state))fail('案件已结束，不能再办理实物收货或处置','PRECONDITION');return scope;}
function receiptFor(root:MistState,goodsId:string){const {goods,source}=getExecutedClaimGoodsSource(root,goodsId),f=data(root),receipt=f.returnReceipts.find(row=>row.id===goods.returnReceiptId);if(!receipt||receipt.claimId!==source.claimId||!receipt.goodsIds.includes(goodsId)||new Set(receipt.goodsIds).size!==receipt.goodsIds.length||!f.warehouses.some(row=>row.id===receipt.warehouseId))fail('退回履行缺少准确正式退货单或仓库，请核对来源','INVALID_STATE');return receipt!;}
export function claimInventoryPermission(command:ClaimInventoryCommand){return command.type==='fulfillment.claimInventory.repair.qc'?'qc:inspect':'inventory:write';}
export function latestClaimRepair(goods:Pick<PlatformClaimGoods,'repairs'>,receivedEventId:string){return goods.repairs?.filter(row=>row.receivedEventId===receivedEventId).at(-1);}
/** 解析库存具体库位所属仓库（跨仓分仓库位以 `<warehouseName> · ` 或 `<warehouseId> · ` 为前缀，与 mistStockOperations.ts 对齐）。 */
export function warehouseIdOfStockPosition(
  warehouses: ReadonlyArray<Pick<ClaimInventoryWarehouse, 'id' | 'name'>>,
  stock: Pick<FulfillmentStock, 'warehouseId'>,
  location: string,
  explicitWarehouseId?: string,
): string | undefined {
  if (explicitWarehouseId) return explicitWarehouseId;
  const candidates = [...warehouses]
    .flatMap(w => [
      ...(w.name ? [{ id: w.id, prefix: `${w.name} · ` }] : []),
      { id: w.id, prefix: `${w.id} · ` },
    ])
    .sort((a, b) => b.prefix.length - a.prefix.length);
  const matched = candidates.find(entry => location.startsWith(entry.prefix));
  if (matched) {
    const tiedIds = new Set(
      candidates
        .filter(entry => entry.prefix === matched.prefix)
        .map(entry => entry.id),
    );
    if (tiedIds.size > 1) fail('仓库名称存在重名冲突，无法确定库位所属仓库', 'CONFLICT');
    return matched.id;
  }
  return stock.warehouseId;
}
function repairDate(value:unknown,label:string,earliest:string,context:MistContext){const date=day(value,label);if(date<earliest||date>platformBusinessDate(context.now))fail(label+'须在前序业务日期与当前业务日之间');return date;}

/** Called only by the executed disposition producer, in the same cloned state/transaction. */
export function createClaimReturnReceipt(root:MistState,goodsId:string,warehouseId:string,context:MistContext):ClaimReturnReceipt{
 const {goods,source,claim,disposition}=active(root,goodsId),f=data(root);warehouse(root,warehouseId);const who=actor(context);
 const linked=f.returnReceipts.filter(row=>row.claimId===source.claimId);if(linked.length>1)fail('案件有多张退货单，不能自动选择其中一张','INVALID_STATE');
 let receipt=linked[0];
 if(receipt){if(receipt.warehouseId!==warehouseId)fail('同一案件退货单不能混入第二个仓库');if(goods.returnReceiptId&&goods.returnReceiptId!==receipt.id)fail('退回履行关联的正式退货单不一致','INVALID_STATE');if(!receipt.goodsIds.includes(goodsId))receipt.goodsIds.push(goodsId);}
 else{if(f.returnReceipts.length>=20000)fail('退货单台账已达上限（最多 20000 条），请联系管理员归档后再建','LIMIT_EXCEEDED');const consume=(context as NumberContext).consumeBusinessNumber;if(!consume)fail('正式RT号段尚未准备，不能建立退货单','PRECONDITION');const code=consume!('RT');if(typeof code!=='string'||!code.startsWith('RT-')||f.returnReceipts.some(row=>row.code===code))fail('正式RT编号无效或重复','INVALID_STATE');receipt={id:context.id(),code,claimId:source.claimId,warehouseId,goodsIds:[goodsId],createdAt:context.now,...who};f.returnReceipts.push(receipt);}
 goods.returnReceiptId=receipt.id;
 const kind='claim-inventory:'+goodsId;if(!root.tasks.some(task=>task.kind===kind&&!task.done))root.tasks.unshift({id:context.id(),kind,title:'退货处理 · '+receipt.code,due:'',done:false,target:{view:'inventory',id:receipt.id,section:'claim:'+claim.id},permission:'inventory:write',assigneeIds:disposition.requesterId?[disposition.requesterId]:mistOrderOwnerIds(root,claim.orderId)});
 return receipt;
}

function verifyRepairCustody(root:MistState,goods:PlatformClaimGoods,record:ClaimReceivedRecord){
 const journeys=(goods.repairDispatches??[]).filter(row=>row.receivedEventId===record.id),f=data(root),movementIds:string[]=[];
 let warehouseId=record.warehouseId,location=record.location,earliest=record.receivedAt;
 for(const journey of journeys){
  if(warehouseId!==record.warehouseId||journey.stockId!==record.stockId||journey.batchNumber!==record.batchNumber||journey.originWarehouseId!==record.warehouseId||!journey.originWarehouseName||journey.originLocation!==record.location||journey.quantity!==record.quantity||journey.unit!==record.unit||journey.warehouseId===record.warehouseId||!journey.supplierId||!journey.supplierName||!journey.warehouseName||!journey.address||!journey.location||!journey.actorId||!journey.actor||journey.date<earliest)fail('外修移交与原收货批次不一致','INVALID_STATE');
  files(root,journey.fileIds);
  const verify=(fact:RepairActor&{movementId:string;recipient:string;basis:string},targetWarehouseId:string,targetLocation:string,sourceLocation:string)=>{
   const m=f.stockMovements.find(row=>row.id===fact.movementId);
   if(!m||m.stockId!==record.stockId||m.kind!=='move'||m.goodsId!==goods.id||m.receivedEventId!==record.id||m.quantity!==record.quantity||m.unit!==record.unit||m.warehouseId!==targetWarehouseId||m.location!==targetLocation||m.sourceLocation!==sourceLocation||m.person!==fact.recipient||m.note!==fact.basis||m.at!==fact.at||m.actor!==fact.actor||m.onHandBefore!==record.quantity||m.onHandAfter!==record.quantity||m.lockedBefore!==record.quantity||m.lockedAfter!==record.quantity)fail('外修缺少准确送出或返库流水','INVALID_STATE');
   movementIds.push(m!.id);
  };
  verify(journey,journey.warehouseId,journey.location,record.location);warehouseId=journey.warehouseId;location=journey.location;
  if(journey.returned){
   const back=journey.returned;if(!back.actorId||!back.actor||back.date<journey.date||back.warehouseId!==record.warehouseId||!back.warehouseName||back.location!==record.location)fail('外修返库记录无效','INVALID_STATE');files(root,back.fileIds);
   verify(back,record.warehouseId,record.location,journey.location);warehouseId=record.warehouseId;location=record.location;earliest=back.date;
  }
 }
 if(new Set(movementIds).size!==movementIds.length)fail('外修移交流水重复','INVALID_STATE');
 return{warehouseId,location,movementIds};
}

function ledger(root:MistState,goodsId:string){
 const {goods,source,disposition}=getExecutedClaimGoodsSource(root,goodsId),f=data(root),receipt=receiptFor(root,goodsId),records=f.receivedRecords.filter(row=>row.goodsId===goodsId);
 if(goods.repairDispatches?.length&&(goods.destination!=='Repair'||disposition.kind!=='Repair'||new Set(goods.repairDispatches.map(row=>row.id)).size!==goods.repairDispatches.length||goods.repairDispatches.some(row=>!records.some(record=>record.id===row.receivedEventId))))fail('外修记录与批准处置或收货来源不一致','INVALID_STATE');
 if(goods.repairs?.length&&(goods.destination!=='Repair'||disposition.kind!=='Repair'||new Set(goods.repairs.map(row=>row.id)).size!==goods.repairs.length||goods.repairs.some(job=>!records.some(record=>record.id===job.receivedEventId))))fail('返修记录与批准处置或收货来源不一致','INVALID_STATE');
 if(new Set(records.map(row=>row.id)).size!==records.length||new Set(records.map(row=>row.stockId)).size!==records.length)fail('实际退货批次编号或库存关联重复','INVALID_STATE');
 for(const record of records){
  amount(record.quantity);const stock=f.stock.find(row=>row.id===record.stockId),jobs=(goods.repairs??[]).filter(job=>job.receivedEventId===record.id),released=jobs.find(job=>job.id===record.releasedRepairId),handback=released?.handback,remaining=record.disposal||handback?0:record.quantity,custody=verifyRepairCustody(root,goods,record);
  if(record.releasedRepairId&&!handback||record.disposal&&handback||jobs.some(job=>job.handback&&job!==released))fail('返修交还与收货批次关联不一致','INVALID_STATE');
  if((handback||record.disposal)&&(custody.warehouseId!==record.warehouseId||unrecordedRepairDispatch(goods,record.id)))fail('外修尚未完成返库及本次复检','INVALID_STATE');
  for(const job of jobs){
   if(job.stockId!==record.stockId||job.quantity!==record.quantity||job.unit!==record.unit||job.warehouseId!==record.warehouseId||job.batchNumber!==record.batchNumber||!job.actorId||!job.actor)fail('维修记录与真实收货批次不一致','INVALID_STATE');
   if(job.externalDispatchId){const journey=goods.repairDispatches?.find(row=>row.id===job.externalDispatchId);if(!journey?.returned||journey.receivedEventId!==record.id||journey.supplierId!==job.supplierId||job.place!==journey.warehouseName+' · '+journey.location||job.completedAt<journey.date||job.completedAt>journey.returned.date||jobs.filter(other=>other.externalDispatchId===journey.id).length!==1)fail('外修结果与准确移交批次不一致','INVALID_STATE');}
   files(root,job.fileIds);if(job.qc)files(root,job.qc.fileIds);
   if(job.handback){files(root,job.handback.fileIds);if(job!==latestClaimRepair(goods,record.id)||job.qc?.result!=='pass'||record.ownership!=='Transferred'||record.ownerCustomerId!==source.customerId||job.handback.customerId!==source.customerId||!job.handback.actorId||!job.handback.actor)fail('返修交还缺少准确客户货权或合格复检','INVALID_STATE');}
  }
  if(!same(record.source,source)||record.returnReceiptId!==receipt.id||record.warehouseId!==receipt.warehouseId||record.unit!==source.unit||!stock||stock.sourceKind!=='claimReturn'||stock.goodsId!==goodsId||stock.claimId!==source.claimId||stock.dispositionId!==source.dispositionId||stock.invoiceId!==source.invoiceId||stock.orderId!==source.orderId||stock.lineId!==source.lineId||stock.returnReceiptId!==receipt.id||stock.receivedEventId!==record.id||stock.warehouseId!==custody.warehouseId||stock.batchNumber!==record.batchNumber||stock.unit!==record.unit||stock.location!==custody.location||stock.ownership!==record.ownership||stock.ownerCustomerId!==record.ownerCustomerId||stock.ownershipDate!==record.ownershipDate||stock.ownershipEvidence!==record.ownershipEvidence||stock.quantity!==record.quantity||stock.onHand!==remaining||stock.locked!==remaining||stock.available!==0||stock.purchaseId||stock.receiptId)fail('退货库存、隔离余额或冻结来源与实收事实不一致','INVALID_STATE');
  files(root,record.fileIds);if(record.disposal)files(root,record.disposal.fileIds);
  const verify=(id:string,kind:FulfillmentStockMovement['kind'],onHandBefore:number,onHandAfter:number,lockedBefore:number,lockedAfter:number)=>{const movement=f.stockMovements.find(row=>row.id===id),fact=kind==='unlock'||kind==='scrap'||kind==='issue'?record.disposal??handback:record;if(!movement||!fact||movement.stockId!==stock!.id||movement.kind!==kind||movement.quantity!==record.quantity||movement.unit!==record.unit||movement.goodsId!==goodsId||movement.receivedEventId!==record.id||movement.warehouseId!==record.warehouseId||movement.location!==record.location||movement.actor!==fact.actor||movement.at!==fact.at||movement.note!==fact.basis||movement.onHandBefore!==onHandBefore||movement.onHandAfter!==onHandAfter||movement.lockedBefore!==lockedBefore||movement.lockedAfter!==lockedAfter)fail('退回库存缺少完整入库、隔离或处置流水','INVALID_STATE');};
  verify(record.inboundMovementId,'receive',0,record.quantity,0,0);verify(record.holdMovementId,'lock',record.quantity,record.quantity,0,record.quantity);
  if(record.disposal){verify(record.disposal.unlockMovementId,'unlock',record.quantity,record.quantity,record.quantity,0);verify(record.disposal.outboundMovementId,'scrap',record.quantity,0,0,0);}
  if(handback){verify(handback.unlockMovementId,'unlock',record.quantity,record.quantity,record.quantity,0);verify(handback.outboundMovementId,'issue',record.quantity,0,0,0);}
  const known=new Set([record.inboundMovementId,record.holdMovementId,...custody.movementIds,...(record.disposal?[record.disposal.unlockMovementId,record.disposal.outboundMovementId]:[]),...(handback?[handback.unlockMovementId,handback.outboundMovementId]:[])]);if(f.stockMovements.some(row=>row.stockId===stock!.id&&!known.has(row.id)))fail('退回库存存在未绑定真实收货批次的流水','INVALID_STATE');
 }
 const received=total(records.map(row=>row.quantity));if(units(received)>units(source.quantity)||goods.receivedQuantity!==undefined&&goods.receivedQuantity!==received)fail('实际收货汇总超过批准量或与退回履行不一致','INVALID_STATE');
 return {goods,source,disposition,receipt,records,received};
}
export function getClaimGoodsReceivedQuantity(root:MistState,goodsId:string){return ledger(root,goodsId).received;}
export function assertClaimGoodsFullyReturned(root:MistState,goodsId:string){const {source,records,received}=ledger(root,goodsId);if(!records.length||units(received)!==units(source.quantity))fail('退货尚未收齐','PRECONDITION');}
export function assertClaimGoodsInventorySettled(root:MistState,goodsId:string){const scope=ledger(root,goodsId);assertClaimGoodsFullyReturned(root,goodsId);const settled=scope.goods.destination==='Scrap'&&scope.disposition.kind!=='Repair'?scope.records.every(record=>record.disposal):scope.goods.destination==='Repair'&&scope.disposition.kind==='Repair'&&scope.records.every(record=>record.releasedRepairId);if(!settled)fail(scope.goods.destination==='Scrap'&&scope.disposition.kind!=='Repair'?'退货尚未报废，不能结案':scope.disposition.kind==='Repair'&&scope.goods.destination==='Repair'?'返修货物尚未交还，不能结案':'退回货物尚未完成处置（当前历史退回去向需人工核对），不能结案','PRECONDITION');}
function event(root:MistState,context:MistContext,claimId:string,stockId:string,message:string,fileIds:string[],recipientIds:string[]=[]){root.events.unshift({id:context.id(),entityType:'inventory',entityId:stockId,actor:context.actorName,at:context.now,text:message,fileIds});notifyMist(root,context,{category:'general',title:message,detail:'',target:{view:'claims',id:claimId}},recipientIds);}

type CustodyCommand=Extract<ClaimInventoryCommand,{type:'fulfillment.claimInventory.repair.dispatch'|'fulfillment.claimInventory.repair.return'}>;
function applyRepairCustodyCommand(root:MistState,command:CustodyCommand,context:MistContext):MistCommandResult{
 if(!context.can?.('inventory:write'))throw new MistCommandError('FORBIDDEN','外修移交须由仓储经手人办理',403);
 const p=command.payload,{goods,claim,disposition}=active(root,p.goodsId),scope=ledger(root,p.goodsId),f=data(root),who=actor(context);
 if(goods.destination!=='Repair'||disposition.kind!=='Repair')fail('批准处置不是返修交还','PRECONDITION');
 const trip=command.type==='fulfillment.claimInventory.repair.return'?goods.repairDispatches?.find(row=>row.id===command.payload.dispatchId):undefined;
 const record=scope.records.find(row=>row.id===(command.type==='fulfillment.claimInventory.repair.dispatch'?command.payload.receivedEventId:trip?.receivedEventId));
 if(!record)fail('请选择本案真实返修批次','NOT_FOUND');
 if(record!.releasedRepairId||record!.disposal)fail('本批已经处置或交还','PRECONDITION');
 if(record!.ownership!=='Transferred'||record!.ownerCustomerId!==scope.source.customerId)fail('返修交还须保留来源客户货权','PRECONDITION');
 const stock=f.stock.find(row=>row.id===record!.stockId)!,fileIds=repairEvidence(root,p.fileIds,[...claim.fileIds,...disposition.fileIds]);
 const move=(fact:RepairActor&{recipient:string;basis:string},id:string,warehouseId:string,location:string)=>{
  f.stockMovements.push({id,stockId:stock.id,kind:'move',quantity:record!.quantity,unit:record!.unit,goodsId:goods.id,receivedEventId:record!.id,warehouseId,location,sourceLocation:stock.location,person:fact.recipient,note:fact.basis,at:fact.at,actor:fact.actor,onHandBefore:record!.quantity,onHandAfter:record!.quantity,lockedBefore:record!.quantity,lockedAfter:record!.quantity});
  stock.warehouseId=warehouseId;stock.location=location;
 };
 if(command.type==='fulfillment.claimInventory.repair.dispatch'){
  const v=command.payload,previous=latestClaimRepair(goods,record!.id);
  if(pendingRepairDispatch(goods,record!.id))fail('本批外修尚未返库','PRECONDITION');
  if(unrecordedRepairDispatch(goods,record!.id))fail('请先登记上次外修结果','PRECONDITION');
  if(previous&&!previous.qc)fail('本批维修尚待复检','PRECONDITION');
  const site=warehouse(root,v.warehouseId),home=warehouse(root,record!.warehouseId),supplier=root.market.suppliers.find(row=>row.id===v.supplierId);
  if(!supplier||!site.supplierId||site.supplierId!==supplier.id||site.id===record!.warehouseId)fail('请选择对应维修单位的外部保管点');
  const unavailable=productionSupplierUnavailableReason({...supplier!,status:supplier!.status||'active'},supplierBusinessDay(context.now));if(unavailable)fail(unavailable,'PRECONDITION');
  const archived=supplierRelationArchivedReason(root,supplier!.id);if(archived)fail(archived,'PRECONDITION');
  const held=relationHoldReason(root,{supplierId:supplier!.id});if(held)fail(held,'PRECONDITION');
  const earliest=[record!.receivedAt,previous?.qc?.checkedAt||'',latestRepairDispatch(goods,record!.id)?.returned?.date||''].sort().at(-1)!;
  if((goods.repairDispatches?.length||0)>=200)fail('该退货外修移交记录已达上限（最多 200 条），请联系管理员处理','LIMIT_EXCEEDED');
  assertStockMovementCapacity(root,1);
  const id=context.id(),movementId=context.id(),date=repairDate(v.date,'送修日期',earliest,context),location=text(v.location,'外修位置',500),recipient=text(v.recipient,'接收人',200),reference=text(v.reference,'交接凭据',300),basis=text(v.basis,'送修依据');
  const next:ClaimRepairDispatch={id,receivedEventId:record!.id,stockId:stock.id,batchNumber:record!.batchNumber,originWarehouseId:record!.warehouseId,originWarehouseName:home.name,originLocation:record!.location,quantity:record!.quantity,unit:record!.unit,supplierId:supplier!.id,supplierName:supplier!.name,warehouseId:site.id,warehouseName:site.name,address:site.address,location,date,recipient,reference,basis,fileIds,movementId,at:context.now,...who};
  const prevStock=structuredClone(f.stock),prevMovements=structuredClone(f.stockMovements),prevClaimGoods=structuredClone(root.platform!.claimGoods),prevTasks=structuredClone(root.tasks);
  try{
   (goods.repairDispatches??=[]).push(next);move(next,movementId,site.id,next.location);refreshRepairProgress(root,goods);ledger(root,goods.id);
  }catch(err){
   f.stock=prevStock;f.stockMovements=prevMovements;root.platform!.claimGoods=prevClaimGoods;root.tasks=prevTasks;
   throw err;
  }
  root.tasks.unshift({id:context.id(),kind:'claim-repair-return:'+id,title:'外修返库 · '+claim.code,due:'',done:false,permission:'inventory:write',assigneeIds:[],target:{view:'inventory',id:stock.id}});
  event(root,context,claim.id,stock.id,claim.code+' 外送维修 · '+record!.batchNumber,fileIds,notificationOwners(root,'claim',claim.id));return{id,claimId:claim.id,stockId:stock.id,receivedEventId:record!.id};
 }
 if(!trip||trip!==pendingRepairDispatch(goods,record!.id))fail('请办理本批尚未返库的外修移交','PRECONDITION');
 // 外修返库属实物归位释放，不因库存流水上限卡死
 const v=command.payload,home=warehouse(root,record!.warehouseId),id=context.id(),movementId=context.id(),date=repairDate(v.date,'返库日期',trip!.date,context),recipient=text(v.recipient,'收货人',200),reference=text(v.reference,'返库凭据',300),basis=text(v.basis,'返库依据');
 const returnedFact={id,date,warehouseId:home.id,warehouseName:home.name,location:record!.location,recipient,reference,basis,fileIds,movementId,at:context.now,...who};
 const prevStock=structuredClone(f.stock),prevMovements=structuredClone(f.stockMovements),prevClaimGoods=structuredClone(root.platform!.claimGoods),prevTasks=structuredClone(root.tasks);
 try{
  trip!.returned=returnedFact;
  move(trip!.returned,movementId,home.id,record!.location);refreshRepairProgress(root,goods);ledger(root,goods.id);
 }catch(err){
  f.stock=prevStock;f.stockMovements=prevMovements;root.platform!.claimGoods=prevClaimGoods;root.tasks=prevTasks;
  throw err;
 }
 root.tasks.filter(task=>task.kind==='claim-repair-return:'+trip!.id).forEach(task=>task.done=true);
 event(root,context,claim.id,stock.id,claim.code+' 外修返库 · '+record!.batchNumber,fileIds,notificationOwners(root,'claim',claim.id));return{id,claimId:claim.id,stockId:stock.id,receivedEventId:record!.id,dispatchId:trip!.id};
}

type RepairCommand=Extract<ClaimInventoryCommand,{type:'fulfillment.claimInventory.repair.record'|'fulfillment.claimInventory.repair.qc'|'fulfillment.claimInventory.repair.handback'}>;
function refreshRepairProgress(root:MistState,goods:PlatformClaimGoods){
 const rows=data(root).receivedRecords.filter(row=>row.goodsId===goods.id),complete=units(total(rows.map(row=>row.quantity)))===units(goods.quantity);
 goods.state=complete&&rows.every(row=>row.releasedRepairId)?'HandedBack':complete&&rows.every(row=>row.releasedRepairId||!pendingRepairDispatch(goods,row.id)&&!unrecordedRepairDispatch(goods,row.id)&&latestClaimRepair(goods,row.id)?.qc?.result==='pass')?'Ready':'Repairing';
 if(goods.state==='HandedBack')root.tasks.filter(task=>task.kind==='claim-inventory:'+goods.id).forEach(task=>task.done=true);
}
function applyRepairCommand(root:MistState,command:RepairCommand,context:MistContext):MistCommandResult{
 const p=command.payload,{goods,source,claim,disposition}=active(root,p.goodsId),scope=ledger(root,p.goodsId),who=actor(context);
 if(goods.destination!=='Repair'||disposition.kind!=='Repair')fail('批准处置不是返修交还','PRECONDITION');
 const job=command.type==='fulfillment.claimInventory.repair.record'?undefined:goods.repairs?.find(row=>row.id===command.payload.repairId);
 const record=scope.records.find(row=>row.id===(command.type==='fulfillment.claimInventory.repair.record'?command.payload.receivedEventId:job?.receivedEventId));
 if(!record)fail('请选择本案真实返修批次','NOT_FOUND');
 if(record!.disposal||record!.releasedRepairId)fail('本批已处置或交还，不能重复办理','PRECONDITION');
 if(record!.ownership!=='Transferred'||record!.ownerCustomerId!==source.customerId)fail('返修交还须保留来源客户货权','PRECONDITION');
 warehouse(root,record!.warehouseId);
 if(pendingRepairDispatch(goods,record!.id))fail('外修尚未返库','PRECONDITION');
 const returned=unrecordedRepairDispatch(goods,record!.id);
 if(returned&&command.type!=='fulfillment.claimInventory.repair.record')fail('请先登记本次外修结果','PRECONDITION');
 const latest=latestClaimRepair(goods,record!.id);
 if(command.type==='fulfillment.claimInventory.repair.record'){
  const v=command.payload;if(latest&&!latest.qc)fail('本批维修尚待复检，请勿重复登记','PRECONDITION');
  const supplier=root.market.suppliers.find(row=>row.id===text(v.supplierId,'维修工厂'));
  if(!supplier)fail('请选择本公司维修工厂','NOT_FOUND');
  if(!returned){
   const unavailable=productionSupplierUnavailableReason({...supplier!,status:supplier!.status||'active'},supplierBusinessDay(context.now));if(unavailable)fail(unavailable,'PRECONDITION');
   const archived=supplierRelationArchivedReason(root,supplier!.id);if(archived)fail(archived,'PRECONDITION');
   const held=relationHoldReason(root,{supplierId:supplier!.id});if(held)fail(held,'PRECONDITION');
  }
  const domain=root.orders.find(row=>row.id===source.orderId)?.type;if(domain!=='fabric'&&domain!=='garment')fail('返修来源业务线无法核实','INVALID_STATE');
  if(returned&&supplier!.id!==returned.supplierId)fail('维修单位须与本次外修移交一致');
  const earliest=[record!.receivedAt,latest?.qc?.checkedAt||'',returned?.date||latestRepairDispatch(goods,record!.id)?.returned?.date||''].sort().at(-1)!;
  const completedAt=repairDate(v.completedAt,'维修日期',earliest,context),basis=text(v.basis,'维修记录'),fileIds=repairEvidence(root,v.fileIds,[...claim.fileIds,...disposition.fileIds]);
  if(returned&&completedAt>returned.returned!.date)fail('外修完成日不能晚于返库日');
  if(!returned&&(goods.repairs?.length||0)>=200)fail('该退货返修记录已达上限（最多 200 条），请联系管理员处理','LIMIT_EXCEEDED');
  const next:ClaimRepairJob={id:context.id(),receivedEventId:record!.id,stockId:record!.stockId,batchNumber:record!.batchNumber,quantity:record!.quantity,unit:record!.unit,domain:domain!,warehouseId:record!.warehouseId,place:returned?returned.warehouseName+' · '+returned.location:warehouse(root,record!.warehouseId).name+' · '+record!.location,supplierId:supplier!.id,supplierName:supplier!.name,...(returned?{externalDispatchId:returned.id}:{}),technician:text(v.technician,'维修人员',200),completedAt,basis,fileIds,at:context.now,...who};
  (goods.repairs??=[]).push(next);refreshRepairProgress(root,goods);
  root.tasks.unshift({id:context.id(),kind:'claim-repair-qc:'+next.id,title:'返修复检 · '+claim.code,due:'',done:false,assigneeIds:[],permission:claimQcPermission(root,claim)??'qc:inspect',target:{view:'claims',id:claim.id}});
  goods.events.push({at:context.now,actor:who.actor,action:'Repairing',basis,fileIds});event(root,context,claim.id,record!.stockId,claim.code+' 返修待复检 · '+record!.batchNumber,fileIds,notificationOwners(root,'claim',claim.id));return{id:next.id,claimId:claim.id,receivedEventId:record!.id};
 }
 if(!job||job!==latest)fail('请办理本批最新维修记录','PRECONDITION');
 if(command.type==='fulfillment.claimInventory.repair.qc'){
  if(!canVerifyClaim(root,claim,context.can))throw new MistCommandError('FORBIDDEN','仅对应业务线QC可复检返修',403);
  const v=command.payload;if(job!.qc)fail('本次复检已登记，原记录不能覆盖','PRECONDITION');if(!['pass','fail'].includes(v.result))fail('复检结果无效');
  const checkedAt=repairDate(v.checkedAt,'复检日期',job!.completedAt,context),basis=text(v.basis,'复检记录'),fileIds=repairEvidence(root,v.fileIds,[...claim.fileIds,...disposition.fileIds]);
  job!.qc={id:context.id(),result:v.result,checkedAt,basis,fileIds,at:context.now,...who};root.tasks.filter(task=>task.kind==='claim-repair-qc:'+job!.id).forEach(task=>task.done=true);refreshRepairProgress(root,goods);
  goods.events.push({at:context.now,actor:who.actor,action:v.result==='pass'?'Ready':'Repairing',basis,fileIds});event(root,context,claim.id,record!.stockId,claim.code+(v.result==='pass'?' 返修复检合格 · ':' 返修复检不合格 · ')+record!.batchNumber,fileIds,notificationOwners(root,'claim',claim.id));return{id:job!.qc.id,claimId:claim.id,repairId:job!.id};
 }
 const v=command.payload;if(job!.qc?.result!=='pass')fail('最新维修须经对应业务线QC复检合格','PRECONDITION');
 // 返修交还属客供隔离货权清退完结，不因库存流水上限卡死
 const date=repairDate(v.date,'交还日期',job!.qc!.checkedAt,context),recipient=text(v.recipient,'客户接收人',200),reference=text(v.reference,'交接凭据',300),basis=text(v.basis,'交接记录'),fileIds=repairEvidence(root,v.fileIds,[...claim.fileIds,...disposition.fileIds]),id=context.id(),unlockMovementId=context.id(),outboundMovementId=context.id(),f=data(root),stock=f.stock.find(row=>row.id===record!.stockId)!;
 const movement=(movementId:string,kind:'unlock'|'issue',onHandAfter:number,lockedBefore:number):FulfillmentStockMovement=>({id:movementId,stockId:stock.id,kind,quantity:record!.quantity,unit:record!.unit,warehouseId:record!.warehouseId,goodsId:goods.id,receivedEventId:record!.id,location:record!.location,person:recipient,note:basis,at:context.now,actor:who.actor,onHandBefore:record!.quantity,onHandAfter,lockedBefore,lockedAfter:0});
 const prevStock=structuredClone(f.stock),prevMovements=structuredClone(f.stockMovements),prevReceived=structuredClone(f.receivedRecords),prevClaimGoods=structuredClone(root.platform!.claimGoods),prevTasks=structuredClone(root.tasks);
 try{
  job!.handback={id,date,customerId:source.customerId,recipient,reference,basis,fileIds,at:context.now,...who,unlockMovementId,outboundMovementId};record!.releasedRepairId=job!.id;
  f.stockMovements.push(movement(unlockMovementId,'unlock',record!.quantity,record!.quantity),movement(outboundMovementId,'issue',0,0));stock.onHand=0;stock.locked=0;stock.available=0;refreshRepairProgress(root,goods);ledger(root,goods.id);
 }catch(err){
  f.stock=prevStock;f.stockMovements=prevMovements;f.receivedRecords=prevReceived;root.platform!.claimGoods=prevClaimGoods;root.tasks=prevTasks;
  throw err;
 }
 goods.events.push({at:context.now,actor:who.actor,action:'HandedBack',basis,fileIds});event(root,context,claim.id,stock.id,claim.code+' 返修交还 · '+record!.batchNumber,fileIds,notificationOwners(root,'claim',claim.id));return{id,claimId:claim.id,stockId:stock.id,repairId:job!.id};
}

export function applyClaimInventoryCommand(root:MistState,command:ClaimInventoryCommand,context:MistContext):MistCommandResult{
 if(!command||typeof command.type!=='string'||!command.payload||typeof command.payload!=='object'||Array.isArray(command.payload))fail('请求参数格式无效');
 const f0=root.fulfillment;
 const hadWh=Object.prototype.hasOwnProperty.call(f0,'warehouses')&&f0.warehouses!==undefined;
 const hadRr=Object.prototype.hasOwnProperty.call(f0,'returnReceipts')&&f0.returnReceipts!==undefined;
 const hadRec=Object.prototype.hasOwnProperty.call(f0,'receivedRecords')&&f0.receivedRecords!==undefined;
 const cleanupEmpty=()=>{
  if(!hadWh&&Array.isArray(f0.warehouses)&&f0.warehouses.length===0)delete (f0 as any).warehouses;
  if(!hadRr&&Array.isArray(f0.returnReceipts)&&f0.returnReceipts.length===0)delete (f0 as any).returnReceipts;
  if(!hadRec&&Array.isArray(f0.receivedRecords)&&f0.receivedRecords.length===0)delete (f0 as any).receivedRecords;
 };
 try{
  const who=actor(context);
  if(command.type==='fulfillment.claimInventory.repair.dispatch'||command.type==='fulfillment.claimInventory.repair.return')return applyRepairCustodyCommand(root,command,context);
  if(command.type==='fulfillment.claimInventory.repair.record'||command.type==='fulfillment.claimInventory.repair.qc'||command.type==='fulfillment.claimInventory.repair.handback')return applyRepairCommand(root,command,context);
  const f=readData(root);
  if(command.type==='fulfillment.claimInventory.warehouse.save'){
  const p=command.payload,code=text(p.code,'仓库代码',80),name=text(p.name,'仓库名称',200),address=text(p.address,'实际仓库地址',1000);if(typeof p.active!=='boolean')fail('仓库启用状态无效');if(f.warehouses.some(row=>row.id!==p.id&&row.code.toLocaleLowerCase()===code.toLocaleLowerCase()))fail('仓库代码已被使用');
  const old=p.id?f.warehouses.find(row=>row.id===p.id):undefined;if(p.id&&!old)fail('仓库不存在','NOT_FOUND');
  const nameChanged=!old||old.name!==name;
  if(nameChanged&&f.warehouses.some(row=>row.id!==p.id&&(row.name.toLocaleLowerCase()===name.toLocaleLowerCase()||row.id===name)))fail('仓库名称已被使用');
  const renameMutations:Array<()=>void>=[];
  if(nameChanged){
   const oldPrefix=old?`${old.name} · `:'',newPrefix=`${name} · `;
   const hasOldNameCollision=!!old&&f.warehouses.some(row=>row.id!==old.id&&(row.name===old.name||row.id===old.name));
   const isOwner=(stock:FulfillmentStock|undefined,location:string,explicitWarehouseId?:string)=>{
    if(!old)return false;
    if(explicitWarehouseId)return explicitWarehouseId===old.id;
    return !!stock&&warehouseIdOfStockPosition(f.warehouses,stock,location)===old.id;
   };
   const shouldRewrite=(stock:FulfillmentStock|undefined,location:string,explicitWarehouseId?:string)=>!!old&&location.startsWith(oldPrefix)&&isOwner(stock,location,explicitWarehouseId);
   const checkNewPrefix=(label:string,stock:FulfillmentStock|undefined,location:string,explicitWarehouseId?:string)=>{
    if(!location.startsWith(newPrefix))return;
    // Block new warehouses and renames from hijacking any existing bare or foreign-warehouse position carrying "<newName> · ".
    if(!old||!isOwner(stock,location,explicitWarehouseId)||!location.startsWith(oldPrefix)){
     fail(`新仓库名称与现有${label}前缀冲突，请先核对库位`,'CONFLICT');
    }
   };
   const checkOldCollision=(location:string)=>{
    if(hasOldNameCollision&&location.startsWith(oldPrefix))fail('旧仓库名称与其他仓库冲突，无法安全改名，请先核对库存位置','CONFLICT');
   };
   const replacePrefix=(location:string)=>newPrefix+location.slice(oldPrefix.length);
   const stockById=new Map(f.stock.map(row=>[row.id,row]));
   const QTY_SCALE=BigInt(10000);
   const quantityScaled4=(value:number):bigint=>{
    if(!Number.isFinite(value))fail('库存变动数量无效');
    const negative=value<0;
    let source=String(Math.abs(value));
    if(source.includes('e')||source.includes('E')){
     const [mantissa,expStr]=source.toLowerCase().split('e');
     const exp=Number(expStr),[mInt,mFrac='']=mantissa.split('.');
     const digits=mInt+mFrac,point=mInt.length+exp;
     if(point<=0)source='0.'+'0'.repeat(-point)+digits;
     else if(point>=digits.length)source=digits+'0'.repeat(point-digits.length);
     else source=digits.slice(0,point)+'.'+digits.slice(point);
    }
    const [whole,fraction='']=source.split('.'),padded=fraction.padEnd(5,'0');
    let scaled=BigInt(whole||'0')*QTY_SCALE+BigInt(padded.slice(0,4));
    if(Number(padded[4])>=5)scaled+=BigInt(1);
    return negative?-scaled:scaled;
   };
   const returnedByIssue=new Map<string,bigint>();
   for(const mv of f.stockMovements||[]){
    if(mv.kind==='return'&&mv.issueId)returnedByIssue.set(mv.issueId,(returnedByIssue.get(mv.issueId)??BigInt(0))+quantityScaled4(mv.quantity));
   }
   const issueRemainingScaled=(mv:FulfillmentStockMovement)=>quantityScaled4(mv.quantity)-(returnedByIssue.get(mv.id)??BigInt(0));
   const holdsByReservation=new Map<string,Array<{stockId:string;reservationId:string;quantity:number;sourceLocation:string}>>();
   for(const mv of f.sampleMovements||[]){
    if(mv.kind!=='lend'||mv.commercialLoan?.kind!=='warehouse')continue;
    for(const hold of mv.commercialLoan.holds||[]){
     const key=hold.stockId+'\u0000'+hold.reservationId;
     let list=holdsByReservation.get(key);
     if(!list){list=[];holdsByReservation.set(key,list);}
     list.push(hold);
    }
   }
   const visitedHoldKeys=new Set<string>();
   for(const row of f.stock){
    if(row.positions?.length){
     const seenAfter=new Set<string>();
     const pendingPos:Array<{pos:typeof row.positions[number];nextLocation:string}>=[];
     for(const pos of row.positions){
      const explicit=(pos as {warehouseId?:string}).warehouseId;
      checkOldCollision(pos.location);
      checkNewPrefix('库存库位',row,pos.location,explicit);
      const nextLocation=shouldRewrite(row,pos.location,explicit)?replacePrefix(pos.location):pos.location;
      if(seenAfter.has(nextLocation))fail('改名后库位与现有库位重复，请先整理库位','CONFLICT');
      seenAfter.add(nextLocation);
      if(nextLocation!==pos.location)pendingPos.push({pos,nextLocation});
     }
     if(pendingPos.length)renameMutations.push(()=>{for(const item of pendingPos)item.pos.location=item.nextLocation;});
    }
    checkOldCollision(row.location);
    checkNewPrefix('库存库位',row,row.location);
    if(shouldRewrite(row,row.location)){
     const nextLocation=replacePrefix(row.location);
     renameMutations.push(()=>{row.location=nextLocation;});
    }
    for(const reservation of row.reservations||[]){
     if(!reservation.sampleLoan||sampleLoanHoldOpen(reservation)<=0)continue;
     const loanLoc=reservation.sampleLoan.sourceLocation;
     const holdKey=row.id+'\u0000'+reservation.id;
     visitedHoldKeys.add(holdKey);
     const linkedHolds=holdsByReservation.get(holdKey)||[];
     checkOldCollision(loanLoc);
     checkNewPrefix('商业借样库位',row,loanLoc);
     for(const hold of linkedHolds){
      checkOldCollision(hold.sourceLocation);
      checkNewPrefix('商业借样库位',row,hold.sourceLocation);
     }
     if(shouldRewrite(row,loanLoc)){
      if(linkedHolds.some(hold=>hold.sourceLocation!==loanLoc))fail('原商业借样库存占用记录不一致，请先核对原借样','CONFLICT');
      const nextLocation=replacePrefix(loanLoc);
      renameMutations.push(()=>{
       reservation.sampleLoan!.sourceLocation=nextLocation;
       for(const hold of linkedHolds)hold.sourceLocation=nextLocation;
      });
     }else if(linkedHolds.some(hold=>shouldRewrite(row,hold.sourceLocation))){
      fail('原商业借样库存占用记录不一致，请先核对原借样','CONFLICT');
     }
    }
   }
   for(const [holdKey,holds] of holdsByReservation.entries()){
    if(visitedHoldKeys.has(holdKey))continue;
    for(const hold of holds){
     const stock=stockById.get(hold.stockId);
     const reservation=stock?.reservations?.find(r=>r.id===hold.reservationId);
     // Skip closed commercial sample loans whose hold is already fully returned.
     if(reservation&&sampleLoanHoldOpen(reservation)<=0)continue;
     checkOldCollision(hold.sourceLocation);
     checkNewPrefix('商业借样库位',stock,hold.sourceLocation);
     if(shouldRewrite(stock,hold.sourceLocation))fail('原商业借样库存占用记录缺失，无法安全改名，请先核对原借样','CONFLICT');
    }
   }
   for(const transfer of f.stockTransfers||[]){
    if(transfer.state!=='inTransit')continue;
    const stock=stockById.get(transfer.stockId);
    checkOldCollision(transfer.fromLocation);
    checkNewPrefix('在途调拨库位',stock,transfer.fromLocation,transfer.fromWarehouseId);
    if(shouldRewrite(stock,transfer.fromLocation,transfer.fromWarehouseId)){
     const nextLocation=replacePrefix(transfer.fromLocation);
     renameMutations.push(()=>{transfer.fromLocation=nextLocation;});
    }
    if(stock&&transfer.toWarehouseId===stock.warehouseId){
     checkNewPrefix('在途调拨调入库位',stock,transfer.toLocation,transfer.toWarehouseId);
    }
   }
   for(const count of f.stockCounts||[]){
    if(count.state!=='pending')continue;
    for(const line of count.lines){
     const stock=stockById.get(line.stockId);
     checkOldCollision(line.location);
     checkNewPrefix('待审盘点库位',stock,line.location,count.warehouseId);
     if(shouldRewrite(stock,line.location,count.warehouseId)){
      const nextLocation=replacePrefix(line.location);
      renameMutations.push(()=>{line.location=nextLocation;});
     }
    }
   }
   for(const movement of f.stockMovements||[]){
    if(movement.kind!=='issue'||typeof movement.sourceLocation!=='string')continue;
    if(movement.shipmentLink&&(f.shipments||[]).some(s=>s.id===movement.shipmentLink!.shipmentId&&(s.state==='departed'||s.state==='cancelled')))continue;
    if(issueRemainingScaled(movement)<=BigInt(0))continue;
    const stock=stockById.get(movement.stockId);
    checkOldCollision(movement.sourceLocation);
    checkNewPrefix('未完结出库库位',stock,movement.sourceLocation,movement.warehouseId);
    if(shouldRewrite(stock,movement.sourceLocation,movement.warehouseId)){
     const nextLocation=replacePrefix(movement.sourceLocation);
     renameMutations.push(()=>{movement.sourceLocation=nextLocation;});
    }
   }
  }
  // Ordinary purchase lots track available/locked rather than the claim-return onHand field.
  const hasStock=!!old&&f.stock.some(row=>{
    if(row.warehouseId===old.id&&(row.available>0||(row.onHand??0)>0||(row.locked??0)>0))return true;
    const positions=row.positions?.length?row.positions:(row.available>0?[{location:row.location,available:row.available}]:[]);
    return positions.some(pos=>pos.available>0&&warehouseIdOfStockPosition(f.warehouses,row,pos.location,(pos as {warehouseId?:string}).warehouseId)===old.id);
  });
  const hasInTransitTransfer=!!old&&(f.stockTransfers||[]).some(t=>{
    if(t.state!=='inTransit')return false;
    if(t.fromWarehouseId===old.id||t.toWarehouseId===old.id)return true;
    if(!t.fromWarehouseId){
      const stock=f.stock.find(row=>row.id===t.stockId);
      if(stock&&warehouseIdOfStockPosition(f.warehouses,stock,t.fromLocation)===old.id)return true;
    }
    return false;
  });
  if(old&&!p.active&&hasStock)fail('仓库仍有实际库存或隔离数量，不能停用');
  if(old&&!p.active&&hasInTransitTransfer)fail('仓库仍有在途调拨单，不能停用');
  const awaitingHome=!!old&&f.receivedRecords.some(record=>record.warehouseId===old.id&&!record.releasedRepairId&&!record.disposal&&root.platform.claimGoods.some(goods=>goods.id===record.goodsId&&pendingRepairDispatch(goods,record.id)));
  if(awaitingHome&&!p.active)fail('仓库仍有待返库批次，不能停用');
  const hasOpenReturnReceipt=!!old&&(f.returnReceipts||[]).some(receipt=>receipt.warehouseId===old.id&&root.platform.claimGoods.some(goods=>receipt.goodsIds.includes(goods.id)&&!['Scrapped','Dispatched'].includes(goods.state)&&units(goods.receivedQuantity??0)<units(goods.quantity)));
  if(hasOpenReturnReceipt&&!p.active)fail('仓库仍有尚未收齐的退货单，不能停用');
  const hasOpenFactoryTransfer=!!old&&(f.purchases||[]).some(po=>(po.warehouseTransfers||[]).some(tr=>{
    if(tr.warehouseId!==old.id)return false;
    const receivedQty=(f.receipts||[]).filter(r=>!r.reversed&&r.factoryTransferId===tr.id).reduce((n,r)=>n+units(r.quantity)+units(r.rejected||0),0);
    return receivedQty<units(tr.quantity);
  }));
  if(hasOpenFactoryTransfer&&!p.active)fail('仓库仍有尚未收齐的工厂发仓在途货物，不能停用');
  const hasPendingStockCount=!!old&&(f.stockCounts||[]).some(cnt=>{
    if(cnt.state!=='pending')return false;
    if(cnt.warehouseId===old.id)return true;
    return (cnt.lines||[]).some(line=>{
      const stock=f.stock.find(row=>row.id===line.stockId);
      if(!stock)return false;
      if(stock.warehouseId===old.id)return true;
      return warehouseIdOfStockPosition(f.warehouses,stock,line.location)===old.id;
    });
  });
  if(hasPendingStockCount&&!p.active)fail('仓库仍有待审批的库存盘点单，不能停用');
  const hasOpenSampleLoan=!!old&&f.stock.some(stock=>(stock.reservations||[]).some(res=>{
    if(sampleLoanHoldOpen(res)<=0)return false;
    if(stock.warehouseId===old.id)return true;
    const srcLoc=res.sampleLoan?.sourceLocation;
    return Boolean(srcLoc&&warehouseIdOfStockPosition(f.warehouses,stock,srcLoc)===old.id);
  }));
  if(hasOpenSampleLoan&&!p.active)fail('仓库仍有未归还的商业借样占用，不能停用');
  if(p.custodian!==undefined&&!['company','supplier'].includes(p.custodian))fail('请选择保管方');
  const custodian=p.custodian??(p.supplierId?'supplier':p.supplierId===undefined?old?.custodian:'company');
  if(custodian==='company'&&p.supplierId)fail('公司保管点不能选择合作方');
  const supplierId=custodian==='supplier'?text(p.supplierId??old?.supplierId,'保管单位'):'';
  const supplier=supplierId?root.market.suppliers.find(row=>row.id===supplierId):undefined;
  if(supplierId&&!supplier)fail('请选择本公司已建档的保管单位');
  const retainingSupplier=Boolean(old&&old.active&&old.custodian==='supplier'&&old.supplierId===supplierId);
  if(p.active&&custodian==='supplier'&&supplier&&!retainingSupplier){
   const unavailable=supplierUnavailableReason({...supplier,status:supplier.status||'active'},supplierBusinessDay(context.now));
   if(unavailable)fail(unavailable,'PRECONDITION');
   if((root.market.relations||[]).some(r=>r.supplierId===supplier.id&&r.status==='archived'))fail('保管单位关系档案已归档，请先恢复后再关联','PRECONDITION');
   const held=relationHoldReason(root,{supplierId:supplier.id});
   if(held)fail(held,'PRECONDITION');
  }
  if(old&&(old.supplierId||'')!==supplierId&&(awaitingHome||hasStock||hasInTransitTransfer||hasOpenReturnReceipt||hasOpenFactoryTransfer||hasPendingStockCount||hasOpenSampleLoan))fail(hasInTransitTransfer&&!hasStock&&!awaitingHome&&!hasOpenReturnReceipt?'仓库仍有在途调拨单，不能变更保管单位':hasOpenReturnReceipt&&!hasStock&&!awaitingHome?'仓库仍有尚未收齐的退货单，不能变更保管单位':hasOpenFactoryTransfer&&!hasStock&&!awaitingHome?'仓库仍有尚未收齐的工厂发仓在途货物，不能变更保管单位':hasPendingStockCount&&!hasStock&&!awaitingHome?'仓库仍有待审批的库存盘点单，不能变更保管单位':hasOpenSampleLoan&&!hasStock&&!awaitingHome?'仓库仍有未归还的商业借样占用，不能变更保管单位':'仓库仍有实际库存，不能变更保管单位');
  if(!old&&f.warehouses.length>=500)fail('仓库档案已达上限（最多 500 个），请停用或整理后再建','LIMIT_EXCEEDED');
  const live=data(root);
  const id=old?.id||context.id();if(old){for(const applyRename of renameMutations)applyRename();Object.assign(old,{code,name,address,active:p.active,updatedAt:context.now,...(custodian?{custodian}:{})});if(supplierId)old.supplierId=supplierId;else delete old.supplierId;}else live.warehouses.push({id,code,name,address,active:p.active,...(supplierId?{supplierId}:{}),...(custodian?{custodian}:{}),createdAt:context.now,updatedAt:context.now});root.events.unshift({id:context.id(),entityType:'inventory',entityId:id,actor:who.actor,at:context.now,text:'保存真实仓库资料 '+name,fileIds:[]});return{id};
 }
 if(command.type==='fulfillment.claimInventory.receive'){
  const live=data(root);
  const p=command.payload,{goods,source,claim,disposition}=active(root,p.goodsId),current=ledger(root,p.goodsId),place=warehouse(root,p.warehouseId);if(p.warehouseId!==current.receipt.warehouseId)fail('实际收货仓库必须与正式退货单一致');const quantity=amount(p.quantity);if(p.unit!==source.unit)fail('实收单位必须保持批准来源单位，本次不自动换算');if(units(current.received)+units(quantity)>units(source.quantity))fail('累计实收超过批准退回数量');if(!['Owned','Transferred'].includes(p.ownership))fail('请明确选择我方或客户货权');const location=text(p.location,'实际仓内位置',500),batchNumber=text(p.batchNumber,'真实退回批号',200),basis=text(p.basis,'实际点数与交接依据'),ownershipDate=day(p.ownershipDate,'货权确认日期'),ownershipEvidence=text(p.ownershipEvidence,'货权确认依据'),receivedAt=day(p.receivedAt,'实际收货日期'),fileIds=files(root,p.fileIds);if(p.ownership==='Transferred'&&!root.customers.some(row=>row.id===source.customerId))fail('客户货权缺少实际来源客户','INVALID_STATE');
  if(receivedAt>platformBusinessDate(context.now))fail('收货日期不能在未来');if(ownershipDate>platformBusinessDate(context.now))fail('货权确认日期不能在未来');if(disposition.kind==='Repair'&&p.ownership!=='Transferred')fail('返修交还须保留来源客户货权');
  const isFinalFullReceive=units(quantity)>BigInt(0)&&units(current.received)+units(quantity)>=units(source.quantity);
  if(!isFinalFullReceive){
   if(f.stock.length>=20000)fail('库存台账已达上限（最多 20000 条），请联系管理员归档后再建','LIMIT_EXCEEDED');
   if(f.receivedRecords.length>=30000)fail('退货实收记录已达上限（最多 30000 条），请联系管理员归档后再建','LIMIT_EXCEEDED');
   assertStockMovementCapacity(root,2);
  }
  const id=context.id(),stockId=context.id(),inboundMovementId=context.id(),holdMovementId=context.id(),ownerCustomerId=p.ownership==='Transferred'?source.customerId:undefined;
  const stock:FulfillmentStock={id:stockId,sourceKind:'claimReturn',claimId:source.claimId,dispositionId:source.dispositionId,goodsId:goods.id,invoiceId:source.invoiceId,returnReceiptId:current.receipt.id,receivedEventId:id,orderId:source.orderId,lineId:source.lineId,name:source.name,unit:source.unit,quantity,onHand:quantity,locked:quantity,available:0,warehouseId:place.id,batchNumber,location,ownership:p.ownership,...(ownerCustomerId?{ownerCustomerId}:{}),ownershipDate,ownershipEvidence,owner:p.ownership==='Owned'?'我方货权':root.customers.find(row=>row.id===source.customerId)!.name+' · 客户货权',createdAt:context.now};
  const record:ClaimReceivedRecord={id,returnReceiptId:current.receipt.id,goodsId:goods.id,stockId,source:structuredClone(source),quantity,unit:source.unit,warehouseId:place.id,batchNumber,location,ownership:p.ownership,...(ownerCustomerId?{ownerCustomerId}:{}),ownershipDate,ownershipEvidence,receivedAt,basis,fileIds,at:context.now,...who,inboundMovementId,holdMovementId};
  const movement=(movementId:string,kind:'receive'|'lock',onHandBefore:number,lockedAfter:number):FulfillmentStockMovement=>({id:movementId,stockId,kind,quantity,unit:source.unit,warehouseId:place.id,goodsId:goods.id,receivedEventId:id,location,person:claim.code,note:basis,at:context.now,actor:who.actor,onHandBefore,onHandAfter:quantity,lockedBefore:0,lockedAfter});
  const prevStock=structuredClone(f.stock),prevMovements=structuredClone(f.stockMovements),prevReceived=structuredClone(f.receivedRecords),prevClaimGoods=structuredClone(root.platform!.claimGoods),prevTasks=structuredClone(root.tasks);
  try{
   live.stock.push(stock);live.stockMovements.push(movement(inboundMovementId,'receive',0,0),movement(holdMovementId,'lock',quantity,quantity));live.receivedRecords.push(record);goods.receivedQuantity=total([current.received,quantity]);const receiveAction:'Received'|'PartiallyReceived'=units(goods.receivedQuantity)===units(source.quantity)?'Received':'PartiallyReceived';if(goods.destination==='Repair'&&((goods.repairs?.length??0)>0||(goods.repairDispatches?.length??0)>0)){refreshRepairProgress(root,goods);}else{goods.state=receiveAction;}goods.events.push({at:context.now,actor:who.actor,action:receiveAction,basis,fileIds});ledger(root,goods.id);
  }catch(err){
   live.stock=prevStock;live.stockMovements=prevMovements;live.receivedRecords=prevReceived;root.platform!.claimGoods=prevClaimGoods;root.tasks=prevTasks;
   throw err;
  }
  event(root,context,claim.id,stockId,claim.code+' 实际退货入库并隔离 '+quantity+source.unit,fileIds,notificationOwners(root,'claim',claim.id));return{id,stockId,receivedEventId:id,receivedQuantity:goods.receivedQuantity,returnReceiptId:current.receipt.id};
 }
 if(command.type==='fulfillment.claimInventory.scrap'){
  const p=command.payload,{goods,claim,disposition}=active(root,p.goodsId),current=ledger(root,p.goodsId);if(goods.destination!=='Scrap'||disposition.kind==='Repair')fail('批准退回去向不是报废，不能用备注替代审批');const record=current.records.find(row=>row.id===p.receivedEventId);if(!record)fail('请选择本退回履行单的真实收货批次','NOT_FOUND');if(record!.disposal)fail('该真实收货批次已经报废，不能重复处置');warehouse(root,record!.warehouseId);const basis=text(p.basis,'批准报废执行依据'),fileIds=files(root,p.fileIds),id=context.id(),unlockMovementId=context.id(),outboundMovementId=context.id(),stock=f.stock.find(row=>row.id===record!.stockId)!;
  const movement=(movementId:string,kind:'unlock'|'scrap',onHandAfter:number,lockedBefore:number):FulfillmentStockMovement=>({id:movementId,stockId:stock.id,kind,quantity:record!.quantity,unit:record!.unit,warehouseId:record!.warehouseId,goodsId:goods.id,receivedEventId:record!.id,location:record!.location,person:claim.code,note:basis,at:context.now,actor:who.actor,onHandBefore:record!.quantity,onHandAfter,lockedBefore,lockedAfter:0});
  // 退货报废清退隔离库存，不因库存流水上限卡死
  const prevStock=structuredClone(f.stock),prevMovements=structuredClone(f.stockMovements),prevReceived=structuredClone(f.receivedRecords),prevClaimGoods=structuredClone(root.platform!.claimGoods),prevTasks=structuredClone(root.tasks);
  const live=data(root);
  try{
   live.stockMovements.push(movement(unlockMovementId,'unlock',record!.quantity,record!.quantity),movement(outboundMovementId,'scrap',0,0));stock.onHand=0;stock.locked=0;stock.available=0;record!.disposal={id,basis,fileIds,at:context.now,...who,unlockMovementId,outboundMovementId};if(units(current.received)===units(current.source.quantity)&&current.records.every(row=>row.disposal)){goods.state='Scrapped';root.tasks.filter(task=>task.kind==='claim-inventory:'+goods.id).forEach(task=>task.done=true);}goods.events.push({at:context.now,actor:who.actor,action:'Scrapped',basis,fileIds});ledger(root,goods.id);
  }catch(err){
   live.stock=prevStock;live.stockMovements=prevMovements;live.receivedRecords=prevReceived;root.platform!.claimGoods=prevClaimGoods;root.tasks=prevTasks;
   throw err;
  }
  event(root,context,claim.id,stock.id,claim.code+' 本批退货已实际报废 '+record!.quantity+record!.unit,fileIds,notificationOwners(root,'claim',claim.id));return{id,stockId:stock.id,disposedEventId:id,receivedEventId:record!.id,returnReceiptId:current.receipt.id};
 }
 return fail('未知退货库存操作');
 }catch(err){
  cleanupEmpty();
  throw err;
 }
}
