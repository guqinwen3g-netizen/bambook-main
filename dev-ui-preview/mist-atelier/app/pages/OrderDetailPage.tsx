import { interfaceLocale, uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { useTeamOrigins } from '../runtime/teamView';
import {MistPresentedErrorContext,usePendingRecoveryClaim,usePageFailure} from '../runtime/errorPresentation';
import {RecordDisclosure} from './modules/pageKit';
import {OrderProductThumb} from './OrderProductThumb';
/** T5 单据详情：沿用原 Mist 结构，全部内容属于当前订单。 */
import React from 'react';
import { ArrowRight, BadgeCheck, CalendarClock, ChevronDown, ChevronUp, Factory, FileText, Handshake, Package, Pencil, Ship, Wallet } from 'lucide-react';
import { BackLink, Banner, Button, Card, CardHeader, Checkbox, DataTable, Dialog, Donut, Drawer, EmptyState, Field, FlowSteps, FormGrid, KeyValue, Meter, MistPage, Mono, ObjectCell, PageHeader, Pill, Select, SummaryBar, TextArea, TextInput, Thumb, UploadZone, useToast } from '../../../../components/mist';
import { PageNavigationGuardContext, runPageNavigationGuards, type PageNavigationGuard } from '../../../../components/mist/pageNavigation';
import { View } from '../../../../types';
import { canOpenCompanyAdmin } from '../routeAccess';
import type { MistOrder, MistOrderLine } from '../../../../server/src/shared/mistWorkspace';
import { effectiveOrderLineDue, orderDueSummary } from '../../../../server/src/shared/mistWorkspacePure';
import { fmt } from '../data';
import { useNav } from '../nav';
import { useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import { memberSelectOptions, workspaceMembers } from '../runtime/members';
import { SEAL_KIND_LABEL, usableSeals } from './modules/CompanySeals';
import { formatOrderQuantity, orderAmounts, sumOrderMoney } from './orderAmounts';
import {createOrderGovernance,missingOrderSubmissionFields,orderContractRequiredFields,type OrderGovernanceInput,type OrderGovernanceFields,type OrderGovernanceLine} from '../../../../server/src/shared/mistOrderGovernance';
import { OrderLineFulfillment } from './OrderLineFulfillment';
import { OptionInput, incotermPlaces } from './OptionInput';
import { businessDate, businessNow, businessToday, safeBusinessDate } from '../runtime/businessClock';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { CUSTOMER_PAYMENT_TERMS, INCOTERMS, INTERNAL_DELIVERY, PAYMENT_METHODS, paymentMethodLabel, paymentTermPatch, seasonOptions, withCurrent } from '../runtime/tradeOptions';
import { OrderLineQuotationValue, OrderLineSourceValue, lineQuotation } from './orderLineSource';
import { normalizeOrderLineSampleGate, orderLineSampleGateSummary, orderLineSampleGateTags, type OrderLineSampleGate } from '../../../../server/src/shared/mistOrderSampleGate';
import { OrderBreakdownEditor } from './OrderBreakdownEditor';
import { OrderChangeImpactList } from './OrderChangeImpactList';
import { OrderTerminationBanner, OrderTerminationButton, orderLocked } from './OrderTermination';
import { OrderSplitMerge } from './OrderSplitMerge';
import { OrderHistory } from './OrderHistory';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { LinkedEmailsBlock } from './modules/LinkedEmailsBlock';
import { fulfillmentProductionQcPassed, fulfillmentProductionFact } from '../../../../server/src/shared/mistFulfillment';
import { isDirectFabricLine, isDirectFabricPurchase, isDirectIqcTaskPassed, isLineDepartedComplete, isSupersededIncomingTask, lineShipping, lineStages } from './orderLineTrack';
import { productionObservation, productionProgressText } from '../../../../server/src/shared/mistProductionIntake';
import { ORDER_DOCUMENT_LABEL, type OrderDocumentRecord } from '../../../../server/src/shared/mistDocumentGeneration';
import { isLineClosed } from '../../../../server/src/shared/mistOrderClosure';
import { orderLineFacts } from '../../../../server/src/shared/mistOrderChangeImpact';
import { toleranceText } from '../../../../server/src/shared/mistOrderClosure';
import { breakdownDiff, breakdownShort, breakdownTotal, NO_BREAKDOWN, normalizeOrderBreakdown, type OrderLineBreakdown } from '../../../../server/src/shared/mistOrderBreakdown';
import {orderFundingCoveredAmount} from '../../../../server/src/shared/mistOrderFunding';
import { FileName } from '../runtime/files';
import { ConfirmationEmailList, ConfirmationEmailPicker, confirmationEmailItem, hiddenSideContactData } from './ConfirmationEmailPicker';
import { InlineReviewBar } from './InlineReviewBar';
import { isDomesticOrder } from '../../../../server/src/shared/mistDomesticTrade';
import { DomesticInvoiceDialog, orderRemainingMinor } from './modules/DomesticInvoiceDialog';
import { useDevice } from '../runtime/devicePreferences';
import { GarmentFulfillmentFields, garmentFulfillmentLabel, cmtIncludedLabel } from './GarmentFulfillmentFields';
import type { GarmentFulfillmentFields as FulfillmentFields } from '../../../../server/src/shared/mistInternalFabric';
import { InternalSupplyFields } from './InternalSupplyFields';
import { InternalFabricPanel } from './InternalFabricPanel';
import { InternalDeliveryPanel, InternalDeliveryCreate } from './InternalDeliveryPanel';
import { RecordFiles, useRecordAttachment } from './modules/fulfillmentKit';
import { isOrderWritableInScope } from './modules/PricingPage';
import { readShippingPlans } from '../../../../server/src/shared/mistShippingPlan';
import type { ClosableLine } from '../../../../server/src/shared/mistOrderClosure';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { isRevisionConflictError } from './modules/useRevisionLock';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';

const DISCRETE_GARMENT_UNITS = new Set(['件', '套', '条', '双']);
function requiresIntegerGarmentQty(type: 'garment' | 'fabric', unit: string | undefined): boolean {
  return type === 'garment' && DISCRETE_GARMENT_UNITS.has((unit || '').trim());
}
function hasMoreThan2Decimals(value: number): boolean {
  if (!Number.isFinite(value)) return true;
  const s = String(value);
  const m = /^[+-]?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) return true;
  const intPart = m[1] || '';
  const fracPart = m[2] ?? m[3] ?? '';
  const exp = m[4] ? Number(m[4]) : 0;
  if (!Number.isSafeInteger(exp)) return true;
  const digits = `${intPart}${fracPart}`;
  const trimmed = digits.replace(/0+$/, '');
  if (!trimmed) return false;
  const removedRight = digits.length - trimmed.length;
  return Math.max(0, fracPart.length - removedRight - exp) > 2;
}
const LazyFabricCostSnapshotDetailCard = React.lazy(() =>
  import('./modules/FabricCostingPanel').then(m => ({ default: m.FabricCostSnapshotDetailCard })),
);

type SourceQuotationLineRef = MistOrderLine & { sourceQuotationId?: string; sourceQuotationLineId?: string };

function orderContractSource(order:MistOrder,lines:MistOrderLine[]){
 return stableJson({id:order.id,type:order.type,customerId:order.customerId,season:order.season,currency:order.currency,due:order.due,orderDate:order.orderDate,ownerId:order.ownerId,governance:order.governance,lines:lines.filter(line=>line.orderId===order.id).map(line=>({...editableLineSnapshot(line),closure:(line as ClosableLine).closure}))});
}

function stripHiddenMarkupFromContract(contract: OrderGovernanceInput, canEditMarkup: boolean): OrderGovernanceInput {
 if (!contract.internalSupply) return contract;
 const supply = contract.internalSupply as NonNullable<OrderGovernanceInput['internalSupply']> & { markupMasked?: boolean };
 const hasMaskedFlag = Object.prototype.hasOwnProperty.call(supply, 'markupMasked');
 const hasHiddenMarkup = !canEditMarkup && Object.prototype.hasOwnProperty.call(supply, 'markupPercent');
 if (!hasMaskedFlag && !hasHiddenMarkup) return contract;
 const { markupMasked: _masked, ...withoutMasked } = supply;
 if (hasHiddenMarkup) {
  const { markupPercent: _markup, ...safeSupply } = withoutMasked;
  return { ...contract, internalSupply: safeSupply };
 }
 return { ...contract, internalSupply: withoutMasked };
}

function formatOrderDateTime(raw?: string): string {
  if (!raw) return '—';
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) return '—';
  return parsed.toLocaleString(interfaceLocale(), { timeZone: 'Asia/Shanghai', hour12: false });
}

function OrderContractDialog({order,open,submit=false,onClose,onBusyChange}:{order:MistOrder&{governance?:OrderGovernanceFields};open:boolean;submit?:boolean;onClose:()=>void;onBusyChange?:(busy:boolean)=>void}){
 const w=useMistWorkspace(),toast=useToast(),session=useOptionalMistSession(),{go}=useNav(),members=workspaceMembers(w.workspace,w.state,session?.user);
 const orderWritable=!w.state||isOrderWritableInScope(order,w.state,w.workspace?.access,session?.user?.id||'');
 const canWriteOrders=(session?session.hasPermission('orders:write'):true)&&orderWritable;
 const canWriteRef=React.useRef(canWriteOrders);canWriteRef.current=canWriteOrders;
 const readContractLiveRevision=()=>{const g=validRevision(w.getLiveRevision?.()),p=validRevision(w.workspace?.revision);return g!==undefined&&p!==undefined?Math.max(g,p):(g??p);};
 const canReadCustomers=!session||typeof session.hasPermission!=='function'||session.hasPermission('relations:read');
 const canReadSuppliers=!session||typeof session.hasPermission!=='function'||session.hasPermission('suppliers:read');
 const hiddenContractTokens=React.useMemo(()=>collectHiddenTextTokens(w.state,{canReadCustomers,canReadSuppliers},w.state?hiddenSideContactData(w.state,canReadCustomers,canReadSuppliers).hiddenTerms:undefined),[w.state,canReadCustomers,canReadSuppliers]);
 const maskContractFileName=React.useCallback((raw:string)=>(raw&&hiddenContractTokens.length?replaceHiddenCounterpartyNames(raw,hiddenContractTokens):raw),[hiddenContractTokens]);
 const canEditMarkup=!!session?.hasPermission('sensitive:profit');const [contract,setContract]=React.useState<OrderGovernanceInput>(()=>createOrderGovernance({id:()=>'',now:'',actorName:''}).contract),[reason,setReason]=React.useState(''),[initialSnapshot,setInitialSnapshot]=React.useState<string|null>(null),[failure,setFailure]=React.useState(''),[saved,setSaved]=React.useState(false),[busy,setBusy]=React.useState(false);
 const active=React.useRef(true),lock=React.useRef(false),openEpochRef=React.useRef(0),openRef=React.useRef(open);openRef.current=open;React.useEffect(()=>{active.current=true;return()=>{active.current=false;openEpochRef.current+=1;lock.current=false;onBusyChange?.(false);};},[onBusyChange]);
 React.useEffect(()=>{onBusyChange?.(busy);},[busy,onBusyChange]);
 const source=React.useRef(''),savedRevisionRef=React.useRef<number|null>(null),liveSource=React.useRef({state:w.state,revision:readContractLiveRevision()});
 React.useLayoutEffect(()=>{
  const nextRev=readContractLiveRevision();
  liveSource.current={state:w.state,revision:nextRev};
  if(open&&savedRevisionRef.current!==null&&w.workspace?.revision===savedRevisionRef.current&&w.state){
   const refreshed=w.state.orders.find(row=>row.id===order.id);
   if(refreshed)source.current=orderContractSource(refreshed,w.state.orderLines);
   savedRevisionRef.current=null;
  }
 },[open,order.id,w.state,w.workspace?.revision]);
 const currentSnapshot=React.useMemo(()=>stableJson({contract,reason}),[contract,reason]);
 const dirty=open&&!w.pending&&!w.pendingCreate&&initialSnapshot!==null&&currentSnapshot!==initialSnapshot;
 const unsaved=useUnsavedGuard({dirty});
 React.useEffect(()=>{openEpochRef.current+=1;lock.current=false;setBusy(false);if(open){const nextContract=structuredClone(order.governance?.changeDraft?.contract||order.governance?.contract||createOrderGovernance({id:()=>'',now:'',actorName:''}).contract);const nextReason=order.governance?.changeDraft?.reason||'';source.current=orderContractSource(order,w.state?.orderLines||[]);savedRevisionRef.current=null;setContract(nextContract);setReason(nextReason);setInitialSnapshot(stableJson({contract:nextContract,reason:nextReason}));setFailure('');setSaved(false);unsaved.restore();}else{savedRevisionRef.current=null;setInitialSnapshot(null);}},[open,order.id,unsaved.restore]);
 const domesticOrder=isDomesticOrder(order);
 const existingSupply=(order.governance?.changeDraft?.contract||order.governance?.contract)?.internalSupply as (OrderGovernanceInput['internalSupply']&{markupMasked?:boolean})|undefined;
 const internalSupplyLockedByMarkup=!canEditMarkup&&Boolean(existingSupply?.markupMasked);
 const requiredFields=orderContractRequiredFields(contract,order.tradeScope),submitting=submit&&!order.governance?.changeDraft&&order.governance?.status!=='approved',missing=submitting?missingOrderSubmissionFields(contract,!!order.replacementSource,order.tradeScope):[];
 const customerArchived=contract.kind==='external'&&Boolean(w.state&&order.customerId&&(w.state.market?.relations||[]).some(r=>r.customerId===order.customerId&&r.status==='archived'));
 const customerHeld=contract.kind==='external'&&w.state&&order.customerId?relationHoldReason(w.state,{customerId:order.customerId},!canReadCustomers):'';
 const submitCustomerBlock=submitting?(customerArchived?'客户已停用，请先恢复关系档案后再提交主单审批':customerHeld||''):'';
 const disabled=busy||!canWriteOrders||w.loading||w.saving||!!w.pending||!!w.pendingCreate||orderLocked(order)||order.governance?.status==='pending'||order.governance?.changeDraft?.status==='pending';
 const requestClose=()=>{if(!busy)unsaved.guard(onClose);};
 const save=async()=>{
  if(lock.current||disabled||!active.current||!openRef.current||!canWriteRef.current)return;
  const checked=liveSource.current,current=checked.state?.orders.find(row=>row.id===order.id);
  if(savedRevisionRef.current!==null&&checked.revision===savedRevisionRef.current&&current&&checked.state){
   source.current=orderContractSource(current,checked.state.orderLines);
   savedRevisionRef.current=null;
  }
  // A synchronized workspace must not lend its new version to an older contract form.
  if(!current||!checked.state||source.current!==orderContractSource(current,checked.state.orderLines)){setFailure('订单合同资料已更新，请重新打开后核对');return;}
  const checkedRevision=(()=>{const g=validRevision(w.getLiveRevision?.()),p=validRevision(checked.revision);return g!==undefined&&p!==undefined?Math.max(g,p):(g??p);})();
  if(typeof checkedRevision!=='number'||!Number.isSafeInteger(checkedRevision)){setFailure('订单资料不可用，请重新打开后核对');return;}
  if(submitting&&contract.kind==='external'&&current.customerId){
   if((checked.state.market?.relations||[]).some(r=>r.customerId===current.customerId&&r.status==='archived')){setFailure('客户已停用，请先恢复关系档案后再提交主单审批');return;}
   const liveHeld=relationHoldReason(checked.state,{customerId:current.customerId},!canReadCustomers);
   if(liveHeld){setFailure(liveHeld);return;}
  }
  if(contract.kind==='external'&&!order.replacementSource){
   if(contract.depositPercent!==null&&contract.depositPercent!==undefined&&(!Number.isFinite(contract.depositPercent)||contract.depositPercent<0||contract.depositPercent>100)){setFailure('定金比例须在 0–100 之间');return;}
   if(contract.paymentMethod==='TT'){
    if(submitting&&(contract.preShipmentPercent===null||contract.preShipmentPercent===undefined||!Number.isFinite(contract.preShipmentPercent))){setFailure('请填写出运前累计收款比例（无需预收填 0）');return;}
    if(contract.preShipmentPercent!==null&&contract.preShipmentPercent!==undefined){
     if(!Number.isFinite(contract.preShipmentPercent)||contract.preShipmentPercent<0||contract.preShipmentPercent>100){setFailure('出运前累计收款比例须在 0–100 之间');return;}
     if(hasMoreThan2Decimals(contract.preShipmentPercent)){setFailure('出运前累计收款比例最多支持 2 位小数');return;}
     if(contract.depositPercent!==null&&contract.depositPercent!==undefined&&Number.isFinite(contract.depositPercent)&&contract.preShipmentPercent<contract.depositPercent){setFailure('出运前累计收款比例不得低于定金比例');return;}
    }
   }
  }
  if(!order.replacementSource){
   if(contract.overPercent!==null&&contract.overPercent!==undefined&&(!Number.isFinite(contract.overPercent)||contract.overPercent<0||contract.overPercent>10)){setFailure('溢装上限须在 0–10 之间');return;}
   if(contract.shortPercent!==null&&contract.shortPercent!==undefined&&(!Number.isFinite(contract.shortPercent)||contract.shortPercent<0||contract.shortPercent>10)){setFailure('短装下限须在 0–10 之间');return;}
  }
  if(order.type==='garment'&&contract.quantityBasis&&!contract.quantityBasisNote?.trim()){setFailure('请填写数量依据');return;}
  if(contract.internalSupply&&!members.some(member=>member.id===contract.internalSupply?.receiverId)){setFailure('请选择成衣接收负责人');return;}
  const epoch=openEpochRef.current;
  lock.current=true;setBusy(true);setFailure('');setSaved(false);
  unsaved.release();
  try{
   const safeContract=stripHiddenMarkupFromContract(contract,canEditMarkup);
   const receipt=await w.run({type:'order.governance.saveDraft',payload:{orderId:order.id,input:safeContract,...(current.governance?.changeDraft?{lines:current.governance.changeDraft.lines,orderPatch:current.governance.changeDraft.orderPatch}:{}),...(current.governance?.status==='approved'?{reason}: {})}},{expectedRevision:checkedRevision});
   if(!active.current||!openRef.current||openEpochRef.current!==epoch)return;
   if(liveSource.current.revision===receipt.revision&&liveSource.current.state){
    const refreshed=liveSource.current.state.orders.find(row=>row.id===order.id);
    if(refreshed)source.current=orderContractSource(refreshed,liveSource.current.state.orderLines);
    savedRevisionRef.current=null;
   }else{
    savedRevisionRef.current=receipt.revision;
   }
   if(submitting){
    setSaved(true);
    setInitialSnapshot(stableJson({contract,reason}));
    if(!canWriteRef.current){setFailure('当前账号订单写权限已失效，资料已保存但未提交审批');return;}
    try{await w.run({type:'order.governance.submit',payload:{orderId:order.id}},{expectedRevision:receipt.revision});}
    catch(e){if(active.current&&openRef.current&&openEpochRef.current===epoch){if(isRevisionConflictError(e))liveSource.current={state:liveSource.current.state,revision:readContractLiveRevision()};unsaved.restore();const message=e instanceof Error?e.message:'主单审批未提交';setFailure(message);w.dismissError?.(message);}return;}
    if(active.current&&openRef.current&&openEpochRef.current===epoch){savedRevisionRef.current=null;toast('已提交订单主单审批');onClose();}return;
   }
   savedRevisionRef.current=null;
   toast(current.governance?.status==='approved'?'变更草稿已保存，原批准内容继续生效':'合同资料已保存');onClose();
  }catch(e){if(active.current&&openRef.current&&openEpochRef.current===epoch){if(isRevisionConflictError(e))liveSource.current={state:liveSource.current.state,revision:readContractLiveRevision()};unsaved.restore();const message=e instanceof Error?e.message:'合同资料未保存';setFailure(message);w.dismissError?.(message);}}
  finally{if(openEpochRef.current===epoch){lock.current=false;if(active.current)setBusy(false);}}
 };
 const upload=async(files:File[])=>{if(lock.current||disabled||!openRef.current)return;const epoch=openEpochRef.current;lock.current=true;setBusy(true);setFailure('');try{for(const file of files){const stored=await w.uploadFile(file);if(!active.current||!openRef.current||openEpochRef.current!==epoch)return;setContract(c=>({...c,confirmationFileIds:[...new Set([...c.confirmationFileIds,stored.id])]}));}}catch(e){if(active.current&&openRef.current&&openEpochRef.current===epoch){const message=e instanceof Error?e.message:'原件上传未完成';setFailure(message);w.dismissError?.(message);}}finally{if(openEpochRef.current===epoch){lock.current=false;if(active.current)setBusy(false);}}};
 return <><Dialog open={open} onClose={requestClose} title={uiText(order.governance?.status==='approved'?'拟议合同变更':'合同与审批资料')} width={820} footer={<><Button disabled={busy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={disabled||missing.length>0||!!submitCustomerBlock} onClick={()=>void save()}>{uiText(submitting?'保存并提交主单审批':order.governance?.status==='approved'?'保存变更草稿':'保存合同资料')}</Button></>}>
  {failure&&<Banner tone="bad" title={uiText(saved?'资料已保存，审批未提交':'资料未保存')}>{failure.includes('订单审批负责人')?<>{uiText('还没有可审批本单的订单审批人')}{' '}{session?.hasPermission('users:admin')&&(!session?.canAccessView||canOpenCompanyAdmin(session.canAccessView,session.hasPermission))?<Button size="sm" onClick={()=>unsaved.guard(()=>{onClose();go('settings',undefined,{section:'approvals'});})}>{uiText('设置审批资格')}</Button>:uiText('请管理员在 设置 · 审批资格 中指定')}</>:failure}</Banner>}{submitCustomerBlock&&<Banner tone="bad" title={uiText('当前客户不可提交主单审批')}>{submitCustomerBlock}</Banner>}{missing.length>0&&<Banner tone="warn" title={uiText('提交审批前请补齐')}>{missing.join('、')}</Banner>}<fieldset className="mist-form-lock" disabled={disabled}><FormGrid>
   <Field label={uiText("订单用途")}><Select aria-label={uiText("订单用途")} value={contract.kind} disabled={disabled||!!order.replacementSource||domesticOrder||internalSupplyLockedByMarkup} onChange={e=>setContract(c=>{if(internalSupplyLockedByMarkup)return c;const kind=e.target.value as OrderGovernanceInput['kind'];if(kind===c.kind||(domesticOrder&&kind==='internal'))return c;const {internalSupply:_old,...rest}=c;return {...rest,kind,...(kind==='internal'?{paymentMethod:'OTHER' as const,depositPercent:0,preShipmentPercent:0,paymentNote:'',incoterm:'内部交接',deliveryPlace:''}:{paymentMethod:'TT' as const,depositPercent:null,preShipmentPercent:null,paymentNote:'',incoterm:'',deliveryPlace:''})};})} options={[{value:'external',label:'外部客户订单'},{value:'internal',label:'内部用途订单'}]}/></Field>
   {contract.kind==='external'?<Field label={uiText("PO / 合同号")} required={requiredFields.includes('poNumber')}><TextInput aria-label={uiText("PO / 合同号")} disabled={disabled} value={contract.poNumber} onChange={e=>setContract(c=>({...c,poNumber:e.target.value}))}/></Field>:<InternalSupplyFields type={order.type} value={contract} members={members} onChange={setContract} disabled={disabled} canEditMarkup={canEditMarkup} lockInternalSupply={internalSupplyLockedByMarkup}/>}
   {contract.kind==='external'&&!order.replacementSource&&<><Field label={uiText("付款条款")} required={requiredFields.includes('paymentNote')} full><OptionInput ariaLabel="付款条款" multiline disabled={disabled} options={CUSTOMER_PAYMENT_TERMS} value={contract.paymentNote} onChange={note=>setContract(c=>({...c,...paymentTermPatch(note)}))}/></Field><Field label={uiText("付款方式")}><Select aria-label={uiText("付款方式")} disabled={disabled} value={contract.paymentMethod} onChange={e=>{const method=e.target.value as OrderGovernanceInput['paymentMethod'];setContract(c=>({...c,paymentMethod:method,...(method!=='TT'?{preShipmentPercent:null}:{})}));}} options={withCurrent(PAYMENT_METHODS,contract.paymentMethod)}/></Field><Field label={uiText("定金比例（%）")}><TextInput aria-label={uiText("定金比例（%）")} disabled={disabled} type="number" min="0" max="100" step="0.01" value={contract.depositPercent??''} onChange={e=>setContract(c=>({...c,depositPercent:e.target.value===''?null:Number(e.target.value)}))}/></Field>
   {contract.paymentMethod==='TT'&&<Field label={uiText("出运前累计收款（%）")} required={contract.kind==='external'&&!order.replacementSource}><TextInput aria-label={uiText("出运前累计收款（%）")} disabled={disabled} type="number" min="0" max="100" step="0.01" value={contract.preShipmentPercent??''} onChange={e=>setContract(c=>({...c,preShipmentPercent:e.target.value===''?null:Number(e.target.value)}))}/></Field>}</>}
   <Field label={uiText(contract.kind==='internal'?'交付方式':domesticOrder?'国内交付方式':'贸易术语')} required={requiredFields.includes('incoterm')}><OptionInput ariaLabel={contract.kind==='internal'?'交付方式':domesticOrder?'国内交付方式':'贸易术语'} disabled={disabled} strict={contract.kind==='external'&&!domesticOrder} options={contract.kind==='internal'||domesticOrder?INTERNAL_DELIVERY:INCOTERMS} value={contract.incoterm} onChange={incoterm=>setContract(c=>({...c,incoterm}))}/></Field><Field label={uiText(contract.kind==='internal'?'交付地点':domesticOrder?'交货地点':'指定地点 / 港口')} required={requiredFields.includes('deliveryPlace')}>{contract.kind==='external'&&!domesticOrder&&incotermPlaces(contract.incoterm).length?<OptionInput ariaLabel="指定地点 / 港口" disabled={disabled} options={incotermPlaces(contract.incoterm)} value={contract.deliveryPlace} onChange={deliveryPlace=>setContract(c=>({...c,deliveryPlace}))}/>:<TextInput aria-label={uiText(contract.kind==='internal'?'交付地点':domesticOrder?'交货地点':'指定地点 / 港口')} disabled={disabled} value={contract.deliveryPlace} onChange={e=>setContract(c=>({...c,deliveryPlace:e.target.value}))}/>}</Field>{order.type==='garment'&&<><Field label={uiText("数量口径")}><Select aria-label={uiText("数量口径")} disabled={disabled} value={contract.quantityBasis||''} placeholder={uiText("待核对")} onChange={e=>setContract(c=>({...c,quantityBasis:(e.target.value||undefined) as OrderGovernanceInput['quantityBasis']}))} options={[{value:'total',label:'按总量'},{value:'size',label:'按尺码'}]}/></Field>{contract.quantityBasis&&<Field label={uiText("数量依据")} required><TextInput aria-label={uiText("数量依据")} disabled={disabled} value={contract.quantityBasisNote||''} onChange={e=>setContract(c=>({...c,quantityBasisNote:e.target.value}))}/></Field>}</>}{!order.replacementSource&&<><Field label={uiText("溢装上限 %")}><TextInput aria-label={uiText("溢装上限 %")} disabled={disabled} readOnly={!!order.replacementSource} type="number" min="0" max="10" step="0.1" value={contract.overPercent??''} onChange={e=>setContract(c=>({...c,overPercent:e.target.value===''?null:Number(e.target.value)}))}/></Field><Field label={uiText("短装下限 %")}><TextInput aria-label={uiText("短装下限 %")} disabled={disabled} readOnly={!!order.replacementSource} type="number" min="0" max="10" step="0.1" value={contract.shortPercent??''} onChange={e=>setContract(c=>({...c,shortPercent:e.target.value===''?null:Number(e.target.value)}))}/></Field></>}{(order.replacementSource||contract.kind==='internal')&&<Field label={uiText(order.replacementSource?'补发约定':'交接约定')} required={requiredFields.includes('paymentNote')} full><TextArea aria-label={uiText(order.replacementSource?'补发约定':'交接约定')} disabled={disabled} readOnly={!!order.replacementSource} value={contract.paymentNote} onChange={e=>setContract(c=>({...c,paymentNote:e.target.value}))}/></Field>}
   {order.governance?.status==='approved'&&<Field label={uiText("变更原因")} required full><TextArea disabled={disabled} value={reason} onChange={e=>setReason(e.target.value)}/></Field>}
  </FormGrid></fieldset><div className="mist-section"><Field label={uiText(contract.kind==='internal'?'内部依据':'客户 PO / 书面确认依据')} group required={requiredFields.includes('confirmationFileIds')&&!(contract.kind==='external'&&contract.confirmationEmailIds?.length)}><UploadZone title={uiText('上传文件')} disabled={disabled} onFiles={files=>void upload(files)}/></Field>{contract.confirmationFileIds.map(id=>{const file=w.state?.files.find(f=>f.id===id);return <div className="mist-row" key={id}>{file?<FileName file={file} formatName={maskContractFileName} files={contract.confirmationFileIds.map(x=>w.state?.files.find(f=>f.id===x))}/>:<span>{uiText("附件不可用")}</span>}<span className="mist-spacer"/>{file&&<Button variant="quiet" onClick={()=>void w.downloadFile({...file,name:maskContractFileName(file.name)}).catch(e=>setFailure(e.message))}>{uiText("下载")}</Button>}<Button variant="quiet" disabled={disabled} onClick={()=>setContract(c=>({...c,confirmationFileIds:c.confirmationFileIds.filter(f=>f!==id)}))}>{uiText("移除")}</Button></div>;})}{contract.kind==='external'&&<><div className="mist-note" style={{marginTop:10,marginBottom:4}}>{uiText('或（二选一）')}</div><ConfirmationEmailPicker state={w.state} customerId={order.customerId} value={contract.confirmationEmailIds||[]} disabled={disabled} onChange={ids=>setContract(c=>{const next={...c};if(ids.length)next.confirmationEmailIds=ids;else delete next.confirmationEmailIds;return next;})}/></>}</div>
 </Dialog>{unsaved.dialog}</>;
}

function editableLineSnapshot(line:MistOrderLine):OrderGovernanceLine{
 const source=line as MistOrderLine&Partial<OrderGovernanceLine>;
 return{id:line.id,name:line.name,...(line.nameEn?{nameEn:line.nameEn}:{}),style:line.style,img:line.img,qty:line.qty,unit:line.unit,price:line.price,...(line.due?{due:line.due}:{}),...(line.note?{note:line.note}:{}),...(source.sourceProductId?{sourceProductId:source.sourceProductId}:{}),...(source.sourceDevId?{sourceDevId:source.sourceDevId}:{}),...(source.sourceVersionId?{sourceVersionId:source.sourceVersionId}:{}),...(source.breakdown?{breakdown:structuredClone(source.breakdown)}:{}),...(source.sampleGate?{sampleGate:structuredClone(source.sampleGate)}:{}),...(source.fulfillmentMode?{fulfillmentMode:source.fulfillmentMode,cmtIncludedItems:source.cmtIncludedItems}: {})};
}
function OrderLineDialog({order,line,lines,onClose}:{order:MistOrder;line:MistOrderLine|null;lines:MistOrderLine[];onClose:()=>void}){
 const workspace=useMistWorkspace(),toast=useToast(),session=useOptionalMistSession(),orderWritable=!workspace.state||isOrderWritableInScope(order,workspace.state,workspace.workspace?.access,session?.user?.id||''),canWriteOrders=(session?session.hasPermission('orders:write'):true)&&orderWritable,canEditMarkup=!!session?.hasPermission('sensitive:profit');
 const canWriteRef=React.useRef(canWriteOrders);canWriteRef.current=canWriteOrders;
 const readLineLiveRevision=()=>{const g=validRevision(workspace.getLiveRevision?.()),p=validRevision(workspace.workspace?.revision);return g!==undefined&&p!==undefined?Math.max(g,p):(g??p);};
 const [fulfillment,setFulfillment]=React.useState<FulfillmentFields>({});
 const [sampleGate,setSampleGate]=React.useState<OrderLineSampleGate>({});
 const [values,setValues]=React.useState({quantity:'',price:'',nameEn:'',due:'',note:'',reason:''}),[breakdown,setBreakdown]=React.useState<OrderLineBreakdown|undefined>(),[initialSnapshot,setInitialSnapshot]=React.useState<string|null>(null),[failure,setFailure]=React.useState(''),[busy,setBusy]=React.useState(false);
 const live=React.useRef(true),lock=React.useRef(false),generation=React.useRef(0);
 const source=React.useRef(''),liveSource=React.useRef({state:workspace.state,revision:readLineLiveRevision()});
 React.useLayoutEffect(()=>{liveSource.current={state:workspace.state,revision:readLineLiveRevision()};},[workspace.state,workspace.workspace?.revision]);
 const failureRef=React.useRef<HTMLDivElement>(null);
 React.useEffect(()=>{if(failure)failureRef.current?.scrollIntoView?.({block:'nearest'});},[failure]);
 React.useEffect(()=>{live.current=true;return()=>{live.current=false;generation.current++;};},[]);
 const currentSnapshot=React.useMemo(()=>stableJson({values,fulfillment,sampleGate,breakdown}),[values,fulfillment,sampleGate,breakdown]);
 const dirty=!!line&&canWriteOrders&&!workspace.pending&&!workspace.pendingCreate&&initialSnapshot!==null&&currentSnapshot!==initialSnapshot;
 const unsaved=useUnsavedGuard({dirty});
 React.useEffect(()=>{generation.current++;source.current=orderContractSource(order,lines);if(!line){setInitialSnapshot(null);setFailure('');setBusy(false);lock.current=false;return;}const current=order.governance?.changeDraft?.lines.find(item=>item.id===line.id)||line;const closed=(line as ClosableLine|null)?.closure;const quantitySource=closed&&closed.status!=='rejected'?line:current;const nextFulfillment=current?.fulfillmentMode?{fulfillmentMode:current.fulfillmentMode,cmtIncludedItems:current.cmtIncludedItems}:{};const nextSampleGate=(current as Partial<OrderGovernanceLine>|null)?.sampleGate?structuredClone((current as Partial<OrderGovernanceLine>).sampleGate!):{};const nextValues={quantity:quantitySource?String(quantitySource.qty):'',price:current?String(current.price):'',nameEn:current?.nameEn||'',due:current?.due||'',note:current?.note||'',reason:order.governance?.changeDraft?.reason||''};const nextBreakdown=(quantitySource as Partial<OrderGovernanceLine>|null)?.breakdown?structuredClone((quantitySource as Partial<OrderGovernanceLine>).breakdown):undefined;setFulfillment(nextFulfillment);setSampleGate(nextSampleGate);setValues(nextValues);setBreakdown(nextBreakdown);setInitialSnapshot(stableJson({values:nextValues,fulfillment:nextFulfillment,sampleGate:nextSampleGate,breakdown:nextBreakdown}));setFailure('');setBusy(false);lock.current=false;unsaved.restore();},[order.id,line?.id,unsaved.restore]);
 const approved=order.governance?.status==='approved';
 const closure=(line as ClosableLine|null)?.closure,quantityLocked=!!closure&&closure.status!=='rejected';
 const priceLabel=uiText((order.governance?.changeDraft?.contract||order.governance?.contract)?.kind==='internal'?'预算单价':'销售单价');
 const unitLabel=uiUnit(line?.unit);
 const facts=line&&workspace.state?orderLineFacts(workspace.state,line.id):null,floor=approved&&facts&&facts.floor>0?facts:null;
 const disabled=busy||!canWriteOrders||workspace.loading||workspace.saving||!!workspace.pending||!!workspace.pendingCreate||orderLocked(order)||order.governance?.status==='pending'||order.governance?.changeDraft?.status==='pending';
 const requestClose=()=>{if(!busy)unsaved.guard(onClose);};
 const save=async()=>{
  if(!line||disabled||lock.current||!canWriteRef.current)return;
  const checked=liveSource.current,current=checked.state?.orders.find(row=>row.id===order.id);
  if(!current||!checked.state||source.current!==orderContractSource(current,checked.state.orderLines)){setFailure('订单条目资料已更新，请重新打开后核对');return;}
  const checkedRevision=(()=>{const g=validRevision(workspace.getLiveRevision?.()),p=validRevision(checked.revision);return g!==undefined&&p!==undefined?Math.max(g,p):(g??p);})();
  if(typeof checkedRevision!=='number'||!Number.isSafeInteger(checkedRevision)){setFailure('订单资料不可用，请重新打开后核对');return;}
  if(breakdown){try{normalizeOrderBreakdown(order.type,breakdown);}catch(error){setFailure(error instanceof Error?error.message:'分色分码填写有误');return;}}
  const quantity=breakdown?breakdownTotal(breakdown):Number(values.quantity),price=Number(values.price);
  if((!breakdown&&!values.quantity.trim())||!Number.isFinite(quantity)||quantity<=0||!values.price.trim()||!Number.isFinite(price)||price<0){setFailure('请填写大于零的订单数量及有效销售单价');return;}
  if(requiresIntegerGarmentQty(order.type,line.unit)&&!Number.isInteger(quantity)&&quantity!==line.qty){setFailure('成衣订单数量须为整数');return;}
  if(values.due.trim()&&!isCalendarDay(values.due.trim())){setFailure('条目交期格式无效');return;}
  if(values.nameEn.trim().length>200){setFailure('英文品名最多 200 字');return;}
  if(values.note.trim().length>300){setFailure('条目备注最多 300 字');return;}
  const proposal=current.governance?.changeDraft,baseLines=proposal?.lines||checked.state.orderLines.filter(row=>row.orderId===current.id).map(editableLineSnapshot);
  if(!baseLines.some(item=>item.id===line.id)){setFailure('当前条目已不可用，请返回订单重新核对');return;}
  const ticket=generation.current;lock.current=true;setBusy(true);setFailure('');
  unsaved.release();
  try{
   const safeInput=stripHiddenMarkupFromContract(proposal?.contract||current.governance?.contract||createOrderGovernance({id:()=>'',now:'',actorName:''}).contract,canEditMarkup);
   await workspace.run({type:'order.governance.saveDraft',payload:{orderId:order.id,input:safeInput,lines:baseLines.map(item=>{if(item.id!==line.id)return item;const {breakdown:_old,nameEn:_name,due:_due,note:_note,sampleGate:_oldGate,...rest}=item;const nameEn=values.nameEn.trim(),lineDue=values.due.trim(),lineNote=values.note.trim(),normalizedGate=normalizeOrderLineSampleGate(order.type,sampleGate);return {...rest,...(nameEn?{nameEn}:item.nameEn?{nameEn:''}:{}),...(lineDue?{due:lineDue}:{}),...(lineNote?{note:lineNote}:{}),qty:quantity,price,...(order.type==='garment'?fulfillment:{}),...(breakdown?{breakdown}:{}),...(normalizedGate?{sampleGate:normalizedGate}:{})};}),...(proposal?{orderPatch:proposal.orderPatch}:{}),...(approved?{reason:values.reason}:{})}},{expectedRevision:checkedRevision});
   if(live.current&&ticket===generation.current){toast(approved?'条目变更草稿已保存，原批准内容继续生效':'订单条目已保存');onClose();}
  }catch(error){if(live.current&&ticket===generation.current){if(isRevisionConflictError(error))liveSource.current={state:liveSource.current.state,revision:readLineLiveRevision()};unsaved.restore();const message=error instanceof Error?error.message:'条目未保存，请重试';setFailure(message);workspace.dismissError?.(message);}}
  finally{if(live.current&&ticket===generation.current){lock.current=false;setBusy(false);}}
 };
 return <><Dialog open={!!line} onClose={requestClose} title={uiText("编辑订单条目")} description={line?`${order.code} · ${line.style} · ${line.name}`:undefined} preserveDescription footer={<><Button disabled={busy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" disabled={disabled} loading={busy} data-ai-guide="order-detail.line-dialog.save" data-ai-guide-label={uiText("保存条目")} onClick={()=>void save()}>{uiText("保存条目")}</Button></>}>
  <div className="mist-col mist-order-line-dialog" style={{gap:'var(--mist-space-3)'}}>
  {failure&&<div ref={failureRef}><Banner tone="bad" title={uiText("条目未保存")} preserveText>{uiText(failure)}</Banner></div>}
  {approved&&<p className="mist-note">{uiText("保存为待审批变更；原批准数量与单价继续生效。")}</p>}
  <FormGrid>{(order.governance?.changeDraft?.contract||order.governance?.contract)?.kind!=='internal'&&!isDomesticOrder(order)&&<Field label={uiText("英文品名")} full><TextInput aria-label={uiText("英文品名")} maxLength={200} value={values.nameEn} disabled={disabled} onChange={event=>setValues(current=>({...current,nameEn:event.target.value}))}/></Field>}<Field label={uiText("订单数量")} required hint={<>{breakdown?uiText(order.type==='fabric'?'由面料规格与分色合计':'由分色分码合计'):unitLabel}{floor&&<span data-line-floor>{uiText(" · 不得低于 ")}{formatOrderQuantity(floor.floor)}{unitLabel?` ${unitLabel}`:''}{uiText("（已完工 ")}{formatOrderQuantity(floor.completed)}{uiText(" · 已排出运 ")}{formatOrderQuantity(floor.shipped)}）</span>}</>}><TextInput aria-label={uiText("订单数量")} data-ai-guide="order-detail.line-dialog.qty" data-ai-guide-label={uiText("订单数量")} readOnly={!!order.replacementSource} type="number" min="0" step={order.type==='garment'?'1':'any'} value={breakdown?String(breakdownTotal(breakdown)):values.quantity} disabled={disabled||quantityLocked||!!breakdown} onChange={event=>setValues(current=>({...current,quantity:event.target.value}))}/></Field><Field label={priceLabel} required hint={uiText(order.currency)}><TextInput aria-label={priceLabel} readOnly={!!order.replacementSource} type="number" min="0" step="0.01" value={values.price} disabled={disabled} onChange={event=>setValues(current=>({...current,price:event.target.value}))}/></Field><Field label={uiText("条目交期")}><TextInput aria-label={uiText("条目交期")} type="date" value={values.due} disabled={disabled} onChange={event=>setValues(current=>({...current,due:event.target.value}))}/></Field><Field label={uiText("条目备注 / 客户行号")} full><TextInput aria-label={uiText("条目备注 / 客户行号")} maxLength={300} placeholder={uiText("选填，如客户行号或参考去向")} value={values.note} disabled={disabled} onChange={event=>setValues(current=>({...current,note:event.target.value}))}/></Field>{order.type==='garment'&&<GarmentFulfillmentFields value={fulfillment} disabled={disabled} onChange={setFulfillment}/>}<div className="mist-field" role="group" aria-label={uiText("样品确认要求")} style={{gridColumn:'1 / -1'}}><span className="mist-field-label">{uiText("样品确认要求")}</span><div className="mist-col" style={{gap:8}}><div className="mist-row" style={{flexWrap:'wrap',gap:14}}>{order.type==='fabric'?<><Checkbox checked={sampleGate.pioneerRequired!==false} disabled={disabled} onChange={checked=>setSampleGate(current=>({...current,pioneerRequired:checked?undefined:false}))} label={uiText("需确认先锋样（放行大货）")} /><Checkbox checked={sampleGate.headSampleRequired===true} disabled={disabled} onChange={checked=>setSampleGate(current=>({...current,headSampleRequired:checked?true:undefined}))} label={uiText("需确认匹头样（放行发货）")} /></>:<Checkbox checked={sampleGate.ppRequired!==false} disabled={disabled} onChange={checked=>setSampleGate(current=>({...current,ppRequired:checked?undefined:false}))} label={uiText("需确认产前样（放行开产）")} />}<span className="mist-note">{uiText("船样默认必交")}</span></div><TextInput aria-label={uiText("样品要求说明")} maxLength={200} placeholder={uiText("豁免或补充说明（如：老客翻单免先锋样 / 免产前样）")} value={sampleGate.note||''} disabled={disabled} onChange={event=>setSampleGate(current=>({...current,note:event.target.value}))} /></div></div><div className="mist-field" role="group" aria-label={uiText(order.type==='fabric'?'面料规格与分色':'分色分码')} style={{gridColumn:'1 / -1'}}><span className="mist-field-label">{uiText(order.type==='fabric'?'面料规格与分色':'分色分码')}</span><OrderBreakdownEditor type={order.type} unit={unitLabel} value={breakdown} disabled={disabled||quantityLocked} onChange={setBreakdown}/></div>{approved&&<Field label={uiText("变更原因")} required full><TextArea aria-label={uiText("变更原因")} data-ai-guide="order-detail.line-dialog.reason" data-ai-guide-label={uiText("变更原因")} value={values.reason} disabled={disabled} onChange={event=>setValues(current=>({...current,reason:event.target.value}))}/></Field>}</FormGrid>
  </div>
 </Dialog>{unsaved.dialog}</>;
}

const normCmtItems = (items: ReadonlyArray<string> | undefined): string =>
 items === undefined ? '__undef__' : [...new Set(items)].sort().join('|');
function orderLineChangedInDraft(domain: MistOrder['type'], beforeLine: OrderGovernanceLine, afterLine: OrderGovernanceLine | undefined): boolean {
 if (!afterLine) return true;
 if (beforeLine.name !== afterLine.name) return true;
 if (beforeLine.style !== afterLine.style) return true;
 if ((beforeLine.nameEn || '') !== (afterLine.nameEn || '')) return true;
 if ((beforeLine.due || '') !== (afterLine.due || '')) return true;
 if ((beforeLine.note || '') !== (afterLine.note || '')) return true;
 if ((beforeLine.fulfillmentMode || '') !== (afterLine.fulfillmentMode || '')) return true;
 if (normCmtItems(beforeLine.cmtIncludedItems) !== normCmtItems(afterLine.cmtIncludedItems)) return true;
 if (orderLineSampleGateSummary(domain, beforeLine.sampleGate) !== orderLineSampleGateSummary(domain, afterLine.sampleGate)) return true;
 if (beforeLine.qty !== afterLine.qty || beforeLine.unit !== afterLine.unit) return true;
 if (beforeLine.price !== afterLine.price) return true;
 if (breakdownDiff(beforeLine.breakdown, afterLine.breakdown).length > 0) return true;
 return false;
}
const formatOrderQtyWithUnit = (qty: number, unit: string | undefined): string => {
  const unitLabel = uiUnit(unit);
  const formatted = formatOrderQuantity(qty);
  return unitLabel ? `${formatted} ${unitLabel}` : formatted;
};
const KNOWN_INCOTERM_VALUES = new Set([...INTERNAL_DELIVERY, ...INCOTERMS].map(option => option.value));
type OrderChangeRow={id:string;label:string;before:string;after:string};
function orderChangeRows(governance:OrderGovernanceFields|undefined,files:ReadonlyArray<{id:string;name:string}>,state?:import('../../../../server/src/shared/mistWorkspace').MistState|null,profitHidden=false,emailVisibility?:{canReadEmails?:boolean;canReadCustomers?:boolean;canReadSuppliers?:boolean},maskText:(raw?:string)=>string=raw=>raw||''):OrderChangeRow[]{
 const before=governance?.approvedSnapshot,after=governance?.changeDraft;if(!before||!after)return[];
 const rows:OrderChangeRow[]=[];
 const add=(id:string,label:string,oldValue:string,newValue:string,changed=oldValue!==newValue)=>{if(changed)rows.push({id,label,before:oldValue||'—',after:newValue||'—'});};
 const price=(value:number,currency:string)=>Number.isFinite(value)?`${fmt(value,2)} ${currency}`:uiText('无法核对');
 for(const id of new Set([...before.lines.map(line=>line.id),...after.lines.map(line=>line.id)])){
  const oldLine=before.lines.find(line=>line.id===id),newLine=after.lines.find(line=>line.id===id),label=maskText((newLine||oldLine)!.style||(newLine||oldLine)!.name);
  if(!oldLine||!newLine){const describe=(line:OrderGovernanceLine|undefined,currency:string)=>line?`${maskText(line.name)} · ${formatOrderQtyWithUnit(line.qty,line.unit)} × ${price(line.price,currency)}`:'—';add(id,label,describe(oldLine,before.currency),describe(newLine,after.orderPatch.currency),true);continue;}
  add(id+'-name',`${label} · ${uiText('品名')}`,maskText(oldLine.name),maskText(newLine.name),oldLine.name!==newLine.name);
  add(id+'-style',`${label} · ${uiText('款号')}`,maskText(oldLine.style),maskText(newLine.style),oldLine.style!==newLine.style);
  add(id+'-name-en',`${label} · ${uiText('英文品名')}`,maskText(oldLine.nameEn||''),maskText(newLine.nameEn||''),(oldLine.nameEn||'')!==(newLine.nameEn||''));
  add(id+'-due',`${label} · ${uiText('条目交期')}`,oldLine.due||'',newLine.due||'');
  add(id+'-note',`${label} · ${uiText('条目备注')}`,maskText(oldLine.note||''),maskText(newLine.note||''),(oldLine.note||'')!==(newLine.note||''));
  const formatCmt=(line:OrderGovernanceLine)=>line.cmtIncludedItems===undefined?uiText('待确认'):line.cmtIncludedItems.length?cmtIncludedLabel(line).split('、').map(item=>uiText(item)).join(interfaceLocale()==='en-US'?', ':'、'):uiText('无');
  add(id+'-fulfillment',`${label} · ${uiText('履约模式')}`,uiText(garmentFulfillmentLabel(oldLine)),uiText(garmentFulfillmentLabel(newLine)));
  add(id+'-cmt',`${label} · ${uiText('CMT 包含')}`,formatCmt(oldLine),formatCmt(newLine),normCmtItems(oldLine.cmtIncludedItems)!==normCmtItems(newLine.cmtIncludedItems));
  add(id+'-sample-gate',`${label} · ${uiText('样品要求')}`,orderLineSampleGateSummary(before.type,oldLine.sampleGate),orderLineSampleGateSummary(before.type,newLine.sampleGate));
  add(id+'-quantity',`${label} · ${uiText('数量')}`,formatOrderQtyWithUnit(oldLine.qty,oldLine.unit),formatOrderQtyWithUnit(newLine.qty,newLine.unit),oldLine.qty!==newLine.qty||oldLine.unit!==newLine.unit);
  for(const row of breakdownDiff(oldLine.breakdown,newLine.breakdown)){
   const breakdownLabel=row.key==='breakdown'||row.key==='composition'||row.key==='width'||row.key==='weight'
    ?uiText(row.label)
    :row.key.startsWith('color|')&&row.label.startsWith('颜色 ')
     ?`${uiText('颜色')} ${maskText(row.label.slice('颜色 '.length))}`
     :maskText(row.label);
   const breakdownValue=(value:string)=>row.key==='breakdown'&&value===NO_BREAKDOWN?uiText(NO_BREAKDOWN):maskText(value);
   add(id+'-cell-'+row.key,`${label} · ${breakdownLabel}`,breakdownValue(row.before),breakdownValue(row.after),true);
  }
  add(id+'-price',`${label} · ${uiText('单价')}`,price(oldLine.price,before.currency),price(newLine.price,after.orderPatch.currency),oldLine.price!==newLine.price||before.currency!==after.orderPatch.currency);
 }
 const oldTotal=orderAmounts(before.lines),newTotal=orderAmounts(after.lines);
 add('total',uiText('订单总额'),oldTotal.total===null?uiText('无法核对'):price(oldTotal.total,before.currency),newTotal.total===null?uiText('无法核对'):price(newTotal.total,after.orderPatch.currency));
 const purpose=(kind:OrderGovernanceInput['kind'])=>uiText(kind==='internal'?'内部用途订单':'外部客户订单');
 add('kind',uiText('订单用途'),purpose(before.contract.kind),purpose(after.contract.kind));
 add('internal-purpose',uiText('内部用途'),maskText(before.contract.internalPurpose),maskText(after.contract.internalPurpose),before.contract.internalPurpose!==after.contract.internalPurpose);
 add('receiver',uiText('接收团队 / 负责人'),maskText(before.contract.receiver),maskText(after.contract.receiver),before.contract.receiver!==after.contract.receiver||before.contract.internalSupply?.receiverId!==after.contract.internalSupply?.receiverId);
 if(!profitHidden){
  const markup=(value:number|undefined)=>value==null?uiText('未配置'):value+'%';
  add('internal-markup',uiText('内部加价比例'),markup(before.contract.internalSupply?.markupPercent),markup(after.contract.internalSupply?.markupPercent));
 }
 add('po',uiText('PO / 合同号'),maskText(before.contract.poNumber),maskText(after.contract.poNumber),before.contract.poNumber!==after.contract.poNumber);
 const oldFiles=before.contract.confirmationFileIds,newFiles=after.contract.confirmationFileIds,fileNames=(ids:string[])=>ids.map(id=>{const found=files.find(file=>file.id===id)?.name;return found?maskText(found):uiText('附件不可用');}).join(interfaceLocale()==='en-US'?', ':'、');
 add('files',uiText('合同附件'),fileNames(oldFiles),fileNames(newFiles),[...oldFiles].sort().join('|')!==[...newFiles].sort().join('|'));
 const formatEmailLabel=(id:string)=>{const item=confirmationEmailItem(state,id,undefined,emailVisibility);const subject=item.missing||item.subject==='（无主题）'?uiText(item.subject):item.subject;return [subject,item.from,item.date].filter(Boolean).join(' · ');};
 const oldEmails=before.contract.confirmationEmailIds||[],newEmails=after.contract.confirmationEmailIds||[],emailNames=(ids:string[])=>ids.map(formatEmailLabel).join('；');
 add('emails',uiText('确认邮件'),emailNames(oldEmails),emailNames(newEmails),[...oldEmails].sort().join('|')!==[...newEmails].sort().join('|'));
 add('payment-method',uiText('付款方式'),before.contract.paymentMethod,after.contract.paymentMethod);
 add('deposit',uiText('定金比例'),before.contract.depositPercent===null?uiText('未配置'):before.contract.depositPercent+'%',after.contract.depositPercent===null?uiText('未配置'):after.contract.depositPercent+'%');
 add('shipment-payment',uiText('出运前累计收款'),before.contract.preShipmentPercent==null?uiText('待核对'):before.contract.preShipmentPercent+'%',after.contract.preShipmentPercent==null?uiText('待核对'):after.contract.preShipmentPercent+'%');
 add('payment-note',uiText('合同付款条款'),maskText(before.contract.paymentNote),maskText(after.contract.paymentNote),before.contract.paymentNote!==after.contract.paymentNote);
 const formatIncoterm=(value:string)=>KNOWN_INCOTERM_VALUES.has(value)?uiText(value):value;
 add('incoterm',uiText('贸易术语'),formatIncoterm(before.contract.incoterm),formatIncoterm(after.contract.incoterm),before.contract.incoterm!==after.contract.incoterm);
 add('place',uiText('指定地点'),maskText(before.contract.deliveryPlace),maskText(after.contract.deliveryPlace),before.contract.deliveryPlace!==after.contract.deliveryPlace);
 add('quantity-basis',uiText('数量口径'),uiText(before.contract.quantityBasis==='size'?'按尺码':before.contract.quantityBasis==='total'?'按总量':'待核对'),uiText(after.contract.quantityBasis==='size'?'按尺码':after.contract.quantityBasis==='total'?'按总量':'待核对'));
 add('quantity-note',uiText('数量依据'),maskText(before.contract.quantityBasisNote||''),maskText(after.contract.quantityBasisNote||''),(before.contract.quantityBasisNote||'')!==(after.contract.quantityBasisNote||''));
 add('tolerance',uiText('溢短装'),uiText(toleranceText(before.contract)),uiText(toleranceText(after.contract)));
 add('order-date',uiText('下单日期'),before.orderDate||'',after.orderPatch.orderDate||'');
 add('due',uiText('交期'),before.due,after.orderPatch.due);add('season',uiText('季节'),maskText(before.season),maskText(after.orderPatch.season),before.season!==after.orderPatch.season);
 return rows;
}

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const revisionOptions = (revision: number | undefined): { expectedRevision: number } | undefined =>
  revision !== undefined ? { expectedRevision: revision } : undefined;

const safeDecimalText = (value: string | number | null | undefined, minDecimals = 2, maxDecimals = 4): string => {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const rawFrac = typeof value === 'string' && value.includes('.') ? (value.split('.')[1]?.length ?? 0) : minDecimals;
  const d = Math.max(minDecimals, Math.min(maxDecimals, rawFrac));
  return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
};

export function OrderDetailPage() {
  const isEn=useInterfaceLanguage()==='en-US';
  const attachFiles=useRecordAttachment();
  const presentedError=React.useContext(MistPresentedErrorContext);
  const density = useDevice('density');
  const { go, route } = useNav(), toast = useToast();
  const workspace=useMistWorkspace(),{ state, loading, error, run, refresh, saving, pending, pendingCreate, recover } = workspace;
  const readLiveRevision = () => {
    const g = validRevision(workspace.getLiveRevision?.());
    const p = validRevision(workspace.workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  usePendingRecoveryClaim(!!pending);
  const session = useOptionalMistSession(),members=workspaceMembers(workspace.workspace,state,session?.user);
  const order = state?.orders.find(item => item.id === route.id);
  const orderWritable = !state || !order || isOrderWritableInScope(order, state, workspace.workspace?.access, session?.user?.id || '');
  const canWriteOrders=!!session?.hasPermission('orders:write') && orderWritable;
  const canChangeOwner=!!session?.localMode||!!session?.hasPermission('relations:admin');
  const canViewProfit=!!session?.hasPermission('sensitive:profit');
  const canReadQuoteCost=!!session?.hasPermission('pricing:read')||!!session?.hasPermission('reports:admin')||!!session?.hasPermission('quotations:approve')||!!session?.hasPermission('sensitive:cost');
  const canReadFabricCost=!!session?.hasPermission('sensitive:cost')||!!session?.hasPermission('pricing:admin');
  const canReadSuppliers=!session||session.hasPermission('suppliers:read');
  const canReadCustomers=!session||session.hasPermission('relations:read');
  const canOpenView=(view:View)=>!!session?.canAccessView?.(view);
  const canReadShipping=canOpenView('shipments' as View);
  const canReadDocumentCenter=canOpenView('document-center' as View);
  const canReadProcurement=canOpenView('procurement' as View);
  const canReadProduction=canOpenView('production-board' as View);
  const canReadQc=canOpenView('qc-workbench' as View);
  const canReadSamples=canOpenView('samples' as View);
  const canReadFinance=canOpenView('payment-vouchers' as View);
  const canReadQuotations=!!session?.hasPermission('quotations:read')&&canOpenView('quotations' as View);
  const canReadPricing=!!session?.hasPermission('pricing:read')&&canOpenView('pricing' as View);
  const canReadReports=!!session?.hasPermission('reports:admin')&&canOpenView('reports' as View);
  const canReadClaims=canOpenView('claims' as View);
  const canReadEmails=!!session?.hasPermission('emails:read')&&canOpenView('emails' as View);
  const scope=`${workspace.workspace?.id||''}:${session?.sessionKey||''}:${session?.user?.id||''}:${route.id||''}`,activeScope=React.useRef(scope);activeScope.current=scope;
  const alive=React.useRef(true);React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const operation=React.useRef(false);
  const teams = useTeamOrigins('order', route.id ?? '');
  const lines = (state?.orderLines ?? []).filter(line => line.orderId === order?.id);
  const governance=(order as (MistOrder&{governance?:OrderGovernanceFields})|undefined)?.governance;
  const orderHiddenNames = React.useMemo(() => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, state ? hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms : undefined), [state, canReadCustomers, canReadSuppliers]);
  const maskOrderText = (raw?: string) => (raw && orderHiddenNames.length ? replaceHiddenCounterpartyNames(raw, orderHiddenNames) : (raw || ''));
  const changeRows=orderChangeRows(governance,state?.files||[],state,!canViewProfit,{canReadEmails,canReadCustomers,canReadSuppliers},maskOrderText);
  const approved=governance?.status==='approved';
  const internal=governance?.contract.kind==='internal';
  const locked=!!order&&orderLocked(order as MistOrder&{governance?:OrderGovernanceFields});
  const approvalPending=governance?.status==='pending'||governance?.changeDraft?.status==='pending'||locked;
  const terminated=governance?.status==='void'||governance?.status==='cancelled';
  // A merge retires its source after moving every current line. Keep the unknown
  // current amount as “—”; it is neither a collection task nor a historical zero.
  const mergedSourceWithoutLines=governance?.status==='void'&&governance.termination?.kind==='void'&&lines.length===0;
  const changeDraftStatus=governance?.changeDraft?.status;
  const changeDraftRejected=changeDraftStatus==='rejected';
  const latestRejectedChangeRound=changeDraftRejected?[...(governance?.rounds||[])].reverse().find(round=>round.kind==='change'&&round.status==='rejected'):undefined;
  const approvalTone=governance?.status==='void'?'neutral':governance?.status==='cancelled'?'bad':governance?.cancellation?.status==='pending'?'warn':changeDraftStatus==='pending'?'warn':changeDraftRejected?'bad':approved?'ok':approvalPending?'warn':governance?.status==='rejected'?'bad':'neutral';
  const approvalLabel=governance?.status==='void'?'已作废':governance?.status==='cancelled'?'已取消':governance?.cancellation?.status==='pending'?'取消审批中':changeDraftStatus==='pending'?'变更待审批':changeDraftRejected?'变更已退回':approved?'已批准':approvalPending?'待审批':governance?.status==='rejected'?'已退回':'草稿待补齐';
  const amounts = orderAmounts(lines);
  const lineAmounts = new Map(lines.map((line, index) => [line.id, amounts.items[index].amount]));
  const amountLabel = (amount: number | null | undefined) => amount == null ? '—' : fmt(amount, 2);
  const [lineId, setLineId] = React.useState<string | null>(route.orderLineId ?? null);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const [lineEditorId,setLineEditorId]=React.useState<string|null>(null);
  const [documentOpen, setDocumentOpen] = React.useState(false), [domesticInvoiceOpen, setDomesticInvoiceOpen] = React.useState(false), [editOpen, setEditOpen] = React.useState(false),[contractOpen,setContractOpen]=React.useState(false),[contractSubmit,setContractSubmit]=React.useState(false),[reviewRoundId,setReviewRoundId]=React.useState<string|null>(null),[traceExpanded,setTraceExpanded]=React.useState(false);
  const autoContractRef=React.useRef('');
  const selectedRound=governance?.rounds.find(round=>round.id===reviewRoundId);
  const [edit, setEdit] = React.useState({ season: '', due: '', orderDate: '', ownerId: '',reason:'' });
  const [editInitialSnapshot, setEditInitialSnapshot] = React.useState<string | null>(null);
  const editSource=React.useRef('');
  const editCurrentSnapshot = React.useMemo(() => stableJson(edit), [edit]);
  const detailMounted = Boolean(state && order) && route.section !== 'internal-delivery-new';
  const editDirty = detailMounted && editOpen && !pending && !workspace.pendingCreate && editInitialSnapshot !== null && editCurrentSnapshot !== editInitialSnapshot;
  const editUnsaved = useUnsavedGuard({ dirty: editDirty });
  const closeEdit = () => { setEditOpen(false); setEditInitialSnapshot(null); };
  const [working, setWorking] = React.useState(false), [failure, setFailure] = React.useState('');
  const discardRevisionRef = React.useRef<number | undefined>(undefined);
  const documentRevisionRef = React.useRef<number | undefined>(undefined);
  const domesticInvoiceRevisionRef = React.useRef<number | undefined>(undefined);
  // 用印人生成 PI / SC 时可选择加盖印章；其他人生成不带章（服务端同样校验用印人与事由）。
  const seals = usableSeals(state, session?.user?.id), [sealPick, setSealPick] = React.useState<{ kind: 'PI' | 'SC'; sealId: string; reason: string; revision?: number } | null>(null);
  const sealUnsaved = useUnsavedGuard({ dirty: detailMounted && !!sealPick && (Boolean(sealPick.sealId) || sealPick.reason.trim() !== '') && !working && !saving && !pending && !workspace.pendingCreate });
  React.useEffect(() => {
    if (!detailMounted && !working && !saving) {
      editUnsaved.release();
      sealUnsaved.release();
      setEditOpen(false);
      setEditInitialSnapshot(null);
      setSealPick(null);
    }
  }, [detailMounted, working, saving, editUnsaved.release, sealUnsaved.release]);
  const requestSealClose = () => {
    if (working || saving) return;
    sealUnsaved.guard(() => {
      setSealPick(null);
      setFailure('');
    });
  };
  const canIssueDomesticInvoice = !!order && orderWritable && isDomesticOrder(order) && approved && !locked && !!session?.hasPermission('invoices:write');
  const [contractBusy, setContractBusy] = React.useState(false);
  const parentRegisterGuard = React.useContext(PageNavigationGuardContext);
  const childGuardsRef = React.useRef<PageNavigationGuard[]>([]);
  const registerChildGuard = React.useCallback((guard: PageNavigationGuard) => {
    childGuardsRef.current.push(guard);
    const unregisterParent = parentRegisterGuard?.(guard);
    return () => {
      childGuardsRef.current = childGuardsRef.current.filter(g => g !== guard);
      unregisterParent?.();
    };
  }, [parentRegisterGuard]);
  const guardChildLeave = React.useCallback((proceed: () => void) => {
    runPageNavigationGuards(childGuardsRef.current, proceed);
  }, []);
  const inFlight=working||saving;
  // Page-level failures go to the shell's bottom-right card; dialog failures stay inside their dialog.
  usePageFailure('操作尚未完成', !editOpen && !discardOpen && !documentOpen && !sealPick && (failure || error) !== presentedError ? failure || error : '', failure ? undefined : () => void refresh());
  React.useEffect(()=>{if(inFlight)return;if(!canWriteOrders){discardRevisionRef.current=undefined;setSealPick(null);setEditOpen(false);setEditInitialSnapshot(null);if(!contractBusy){setContractOpen(false);setContractSubmit(false);}setLineEditorId(null);setDiscardOpen(false);}},[inFlight,contractBusy,canWriteOrders]);
  React.useEffect(()=>{if(inFlight)return;if(!governance?.changeDraft){discardRevisionRef.current=undefined;setDiscardOpen(false);}},[inFlight,!!governance?.changeDraft]);
  React.useEffect(()=>{if(inFlight)return;if(!canIssueDomesticInvoice){domesticInvoiceRevisionRef.current=undefined;setDomesticInvoiceOpen(false);}},[inFlight,canIssueDomesticInvoice]);
  const busy=working||loading||saving||!!pending||!!pendingCreate;
  const requestEditClose = () => { if (!inFlight) editUnsaved.guard(closeEdit); };
  React.useEffect(() => { setLineId(route.orderLineId ?? null); setFailure(''); }, [route.id, route.orderLineId]);
  React.useEffect(()=>{setLineEditorId(null);},[scope,lineId]);
  React.useEffect(()=>{operation.current=false;discardRevisionRef.current=undefined;documentRevisionRef.current=undefined;domesticInvoiceRevisionRef.current=undefined;setWorking(false);setDocumentOpen(false);setDomesticInvoiceOpen(false);setSealPick(null);setEditOpen(false);setEditInitialSnapshot(null);setContractOpen(false);setContractSubmit(false);setDiscardOpen(false);setReviewRoundId(null);setTraceExpanded(false);setFailure('');},[scope]);
  React.useEffect(()=>{
    if(route.section!=='contract-submit'||!order||!canWriteOrders||approved||approvalPending||locked||governance?.changeDraft)return;
    const key=`${scope}:contract-submit`;
    if(autoContractRef.current===key)return;
    autoContractRef.current=key;
    setContractSubmit(true);
    setContractOpen(true);
  },[route.section,scope,order?.id,canWriteOrders,approved,approvalPending,locked,!!governance?.changeDraft]);
  const selectedLine = lines.find(line => line.id === lineId);
  const productions = (state?.productions ?? []).filter(item => item.orderId === order?.id && !item.closed);
  const invoices = (state?.invoices ?? []).filter(item => item.orderId === order?.id);
  const logisticsHandoff = state?.events.find(event => event.entityType === 'order' && event.entityId === order?.id && /^交接后勤(?:[:：]|$)/.test(event.text));
  const sameCurrencyReceipts=(state?.receipts??[]).filter(receipt=>receipt.currency===order?.currency),receiptIds=new Set([...sameCurrencyReceipts,...(state?.partialReceipts??[]).filter(receipt=>receipt.currency===order?.currency)].map(receipt=>receipt.id));
  const sameCurrencyInvoices=invoices.filter(invoice=>invoice.currency===order?.currency);
  const orderAllocations=(state?.allocations??[]).filter(allocation=>allocation.currency===order?.currency&&receiptIds.has(allocation.receiptId)&&sameCurrencyInvoices.some(invoice=>invoice.id===allocation.invoiceId));
  const reconciled=sumOrderMoney(orderAllocations.map(allocation=>allocation.amount));
  const received=(()=>{
    if(!state||!order)return sumOrderMoney([]);
    try{return sumOrderMoney([orderFundingCoveredAmount({...state,receipts:sameCurrencyReceipts,invoices:sameCurrencyInvoices,allocations:orderAllocations,orderFunding:{assignments:(state.orderFunding?.assignments??[]).filter(row=>row.currency===order.currency&&row.customerId===order.customerId)}},order.id)]);}
    catch(problem){return{total:null,cents:null,error:problem instanceof Error?problem.message:'已确认到账金额无效'};}
  })();
  const purchases=(state?.fulfillment.purchases||[]).filter(purchase=>purchase.orderId===order?.id);
  const activeOrderPurchases=purchases.filter(purchase=>purchase.state!=='cancelled');
  const fullPackageOrder=order?.type==='garment'&&lines.length>0&&lines.every(line=>line.fulfillmentMode==='full_package');
  const coveredFullPackageLines=fullPackageOrder?lines.filter(line=>{
    const approvedQuantity=(kind:'finished'|'processing')=>purchases.filter(purchase=>purchase.lineId===line.id&&purchase.kind===kind&&purchase.state==='approved'&&purchase.unit===line.unit).reduce((sum,purchase)=>sum+purchase.quantity,0);
    if(approvedQuantity('finished')>=line.qty)return true;
    if(approvedQuantity('processing')<line.qty)return false;
    const allocation=state?.internalFabricAllocations?.find(row=>row.orderId===order?.id&&row.lineId===line.id&&row.status==='active');
    const source=state?.orders.find(row=>row.id===allocation?.fabricOrderId),sourceLine=state?.orderLines.find(row=>row.id===allocation?.fabricLineId&&row.orderId===source?.id);
    // Internal fabric plus approved processing covers this route; physical receipt stays a separate stage.
    return !!allocation&&!!sourceLine&&Number(allocation.metres)>0&&Number(allocation.metres)<=sourceLine.qty&&source?.type==='fabric'&&source.governance?.status==='approved'&&source.governance.cancellation?.status!=='pending'&&source.governance.contract.kind==='internal'&&source.governance.contract.internalSupply?.group==='garment';
  }).length:0;
  const openLines=lines.filter(line=>!isLineClosed(line));
  const directPurchaseRoute=productions.length===0&&activeOrderPurchases.length>0&&activeOrderPurchases.every(purchase=>purchase.kind==='finished'||isDirectFabricPurchase(order,lines.find(line=>line.id===purchase.lineId),purchase));
  const lineDirectPurchases=(lineId:string)=>activeOrderPurchases.filter(purchase=>purchase.lineId===lineId);
  const lineDirectApprovedQty=(lineId:string)=>lineDirectPurchases(lineId).filter(purchase=>purchase.state==='approved').reduce((sum,purchase)=>sum+purchase.quantity,0);
  const lineDirectReceivedQty=(lineId:string)=>lineDirectPurchases(lineId).filter(purchase=>purchase.state==='approved').reduce((sum,purchase)=>sum+purchase.received,0);
  const isLineDirectCovered=(line:MistOrderLine)=>{const rows=lineDirectPurchases(line.id);return rows.length>0&&rows.every(purchase=>purchase.state==='approved')&&Math.round(lineDirectApprovedQty(line.id)*10000)>=Math.round(line.qty*10000);};
  const isLineDirectReceived=(line:MistOrderLine)=>isLineDirectCovered(line)&&lineDirectPurchases(line.id).every(purchase=>Math.round(purchase.received*10000)>=Math.round(purchase.quantity*10000))&&Math.round(lineDirectReceivedQty(line.id)*10000)>=Math.round(line.qty*10000);
  const coveredDirectLines=directPurchaseRoute?openLines.filter(isLineDirectCovered).length:0;
  const procurementDone=fullPackageOrder?coveredFullPackageLines===lines.length:directPurchaseRoute?(activeOrderPurchases.every(purchase=>purchase.state==='approved')&&(openLines.length===0||coveredDirectLines===openLines.length)):activeOrderPurchases.length>0&&activeOrderPurchases.every(purchase=>purchase.state==='approved');
  const shipments=(state?.fulfillment.shipments||[]).filter(shipment=>shipment.lines.some(line=>line.orderId===order?.id));
  const orderShippingPlans=state&&order?readShippingPlans(state).filter(plan=>plan.state==='planned'&&plan.lines.some(line=>line.orderId===order.id)):[];
  const allOrderQcTasks=state&&order?(state.fulfillment.qcTasks||[]).filter(task=>task.source.kind==='orderLine'&&task.source.orderId===order.id&&!isSupersededIncomingTask(state,task)):[];
  const orderQcTasks=allOrderQcTasks.filter(task=>task.state!=='reported'||(task.kind==='incoming'&&!!task.incoming&&!task.incoming.releasedAt));
  const allDirectReceived=directPurchaseRoute&&procurementDone&&activeOrderPurchases.every(purchase=>purchase.state==='approved'&&Math.round(purchase.received*10000)>=Math.round(purchase.quantity*10000))&&openLines.every(isLineDirectReceived);
  const anyDirectReceived=directPurchaseRoute&&activeOrderPurchases.some(purchase=>purchase.received>0);
  const directReceivedPct=directPurchaseRoute&&openLines.length>0?Math.min(allDirectReceived?100:99,Math.round(openLines.reduce((sum,line)=>sum+(line.qty>0?Math.min(1,lineDirectReceivedQty(line.id)/line.qty):1),0)/openLines.length*100)):0;
  const directIqcTasks=allOrderQcTasks.filter(task=>task.kind==='incoming');
  const directIqcNeeded=directPurchaseRoute&&(activeOrderPurchases.some(purchase=>purchase.iqcRequired)||directIqcTasks.length>0);
  const directIqcBlocked=directIqcNeeded&&directIqcTasks.some(task=>task.state==='blocked'||task.state==='awaiting_business');
  const directIqcAwaitingRelease=directIqcNeeded&&directIqcTasks.some(task=>task.state==='reported'&&!!task.incoming&&!task.incoming.releasedAt);
  const directIqcPassed=directPurchaseRoute&&!!state&&directIqcTasks.length>0&&directIqcTasks.every(task=>isDirectIqcTaskPassed(state,task))&&activeOrderPurchases.filter(purchase=>purchase.iqcRequired).every(purchase=>directIqcTasks.some(task=>task.source.kind==='orderLine'&&task.source.lineId===purchase.lineId&&isDirectIqcTaskPassed(state,task)));
  const blockedProdQcTasks=allOrderQcTasks.filter(task=>(task.kind==='production'||task.kind==='patrol')&&(task.state==='blocked'||task.state==='awaiting_business'));
  const prodQcBlocked=blockedProdQcTasks.some(task=>task.state==='blocked');
  const prodQcAwaiting=!prodQcBlocked&&blockedProdQcTasks.some(task=>task.state==='awaiting_business');
  const productionQc=(productionId:string)=>{const job=productions.find(job=>job.id===productionId);return !!state&&!!job&&!!fulfillmentProductionFact(state,job.id)?.completion&&fulfillmentProductionQcPassed(state,job);};
  const lineProgress=(line:MistOrderLine)=>{const jobs=productions.filter(job=>job.lineId===line.id),total=jobs.reduce((sum,job)=>sum+job.qty,0);return total?{made:Math.round(jobs.reduce((sum,job)=>sum+job.qty*job.pct,0)/total),qc:Math.round(jobs.reduce((sum,job)=>sum+(productionQc(job.id)?job.qty*100:0),0)/total)}:{made:0,qc:0};};
  const allProductionCompleted=productions.length>0&&productions.every(item=>!!state&&!!fulfillmentProductionFact(state,item.id)?.completion);
  const allQcPassed=lines.length>0&&lines.every(line=>lineProgress(line).qc===100);
  const allDeparted=lines.length>0&&lines.every(line=>isLineClosed(line)||!!state&&isLineDepartedComplete(lineShipping(state,line).departed,line.qty));
  const fulfillmentReady=procurementDone&&(!productions.length||(allProductionCompleted&&allQcPassed))&&(!directPurchaseRoute||(allDirectReceived&&(!directIqcNeeded||directIqcPassed)));
  const readyToShip=approved&&!governance?.changeDraft&&!locked&&!allDeparted&&fulfillmentReady;
  const remaining = amounts.cents === null || received.cents === null ? null : Math.max(0, amounts.cents - received.cents) / 100;
  const quantities = [...new Set(lines.map(line => line.unit))].map(unit => ({ unit, quantity: lines.filter(line => line.unit === unit).reduce((sum, line) => sum + line.qty, 0) }));
  const act = async (command: Parameters<typeof run>[0], onSuccess?: (receipt: Awaited<ReturnType<typeof run>>) => void, options?:Parameters<typeof run>[1], onError?: (problem: unknown) => void) => {
    if (busy||operation.current) return; const bound=scope;operation.current=true;setWorking(true);setFailure('');
    try { const receipt = options ? await run(command, options) : await run(command); if(alive.current&&activeScope.current===bound)onSuccess?.(receipt); } catch (problem) { if(alive.current&&activeScope.current===bound){const message=problem instanceof Error ? problem.message : '保存失败，请重试';setFailure(message);if(editOpen||discardOpen||documentOpen||sealPick)workspace.dismissError?.(message);onError?.(problem);} } finally { if(alive.current&&activeScope.current===bound){operation.current=false;setWorking(false);} }
  };  const generateDocument = (kind: 'PI' | 'SC', seal?: { sealId: string; sealReason: string }, explicitRevision?: number, onDone?: () => void) => {
    const expectedRevision = explicitRevision !== undefined ? validRevision(explicitRevision) : documentRevisionRef.current;
    return act(
      { type: 'order.document.generate', payload: { orderId: order!.id, kind, ...(seal ?? {}) } } as Parameters<typeof run>[0],
      receipt => {
        const nextRevision = validRevision(receipt?.revision);
        if (nextRevision !== undefined && documentRevisionRef.current !== undefined) documentRevisionRef.current = nextRevision;
        toast(ORDER_DOCUMENT_LABEL[kind].zh + (seal ? '已生成并盖章' : '已生成'));
        onDone?.();
      },
      revisionOptions(expectedRevision),
      problem => {
        if (isRevisionConflictError(problem)) {
          const refreshed = readLiveRevision();
          if (refreshed !== undefined) {
            if (documentRevisionRef.current !== undefined) documentRevisionRef.current = refreshed;
            setSealPick(prev => (prev ? { ...prev, revision: refreshed } : prev));
          }
        }
      },
    );
  };

  const saveHeader=()=>{
    if(!order||busy||operation.current||approvalPending)return;
    if(editSource.current!==orderContractSource(order,lines)){setFailure('订单资料已更新，请重新打开后核对');return;}
    const revision=readLiveRevision();
    if(typeof revision!=='number'||!Number.isSafeInteger(revision)){setFailure('订单资料不可用，请重新打开后核对');return;}
    const nextOwnerId=canChangeOwner?edit.ownerId:order.ownerId;
    const baseSeason=governance?.changeDraft?.orderPatch?.season??order.season;
    const baseDue=governance?.changeDraft?.orderPatch?.due??order.due;
    const baseOrderDate=(governance?.changeDraft?.orderPatch?.orderDate??order.orderDate)||'';
    const baseReason=governance?.changeDraft?.reason||'';
    const commercialChanged=edit.season!==baseSeason||edit.due!==baseDue||(edit.orderDate||'')!==baseOrderDate||(!!governance?.changeDraft&&(edit.reason||'')!==baseReason);
    const ownerChanged=nextOwnerId!==order.ownerId;
    if(approved&&commercialChanged&&ownerChanged){
      setFailure('已批准订单修改负责人须与交期/季节变更分开保存');
      return;
    }
    const useOwnerUpdate=approved&&!commercialChanged;
    if(!useOwnerUpdate){
      const nextDue=edit.due.trim(),nextOrderDate=edit.orderDate.trim();
      if(!nextDue){setFailure('请填写交期');return;}
      if(!isCalendarDay(nextDue)){setFailure('交期格式无效');return;}
      if(nextOrderDate&&!isCalendarDay(nextOrderDate)){setFailure('下单日期格式无效');return;}
      if(nextOrderDate&&nextDue<nextOrderDate){setFailure('交期不得早于下单日期');return;}
    }
    const draftPatchBase={...governance?.changeDraft?.orderPatch} as Record<string,unknown>;
    if(approved)delete draftPatchBase.ownerId;
    const command:Parameters<typeof run>[0]=useOwnerUpdate
      ?{type:'order.update',payload:{orderId:order.id,ownerId:nextOwnerId}}
      :{type:'order.governance.saveDraft',payload:{orderId:order.id,input:stripHiddenMarkupFromContract(governance?.changeDraft?.contract||governance?.contract||createOrderGovernance({id:()=>'',now:'',actorName:''}).contract,canViewProfit),...(governance?.changeDraft?{lines:governance.changeDraft.lines}:{}),orderPatch:{...draftPatchBase,season:edit.season,due:edit.due,orderDate:edit.orderDate,...(!approved?{ownerId:nextOwnerId}:{})},...(approved?{reason:edit.reason}:{})}};
    editUnsaved.release();
    void act(command,()=>{closeEdit();toast(useOwnerUpdate||!approved?'订单资料已保存':'变更草稿已保存，原批准内容继续生效');},{expectedRevision:revision},()=>{editUnsaved.restore();});
  };

  const columns = [
    { key: 'n', header: order?.type === 'fabric' ? '品名 / 规格' : '款式', width: 'minmax(170px,1.6fr)', render: (line: MistOrderLine) => { const gateTags = order ? orderLineSampleGateTags(order.type, line.sampleGate) : []; return <ObjectCell thumb={<OrderProductThumb line={line} category={order?.type ?? 'garment'}/>} name={maskOrderText(line.name)} meta={<><Mono preserve>{maskOrderText(line.style)}</Mono> · <span data-line-breakdown={line.id}>{uiText(breakdownShort((line as MistOrderLine&{breakdown?:OrderLineBreakdown}).breakdown))}</span>{gateTags.map(tag => <React.Fragment key={tag}> · <Pill tone="neutral">{uiText(tag)}</Pill></React.Fragment>)}{line.note&&<span className="mist-cell-sub" data-line-note={line.id}>{maskOrderText(line.note)}</span>}</>} />; } },
    { key: 'q', header: '数量', width: '80px', align: 'right' as const, render: (line: MistOrderLine) => { const unitLabel = uiUnit(line.unit); return <span className="mist-num">{formatOrderQuantity(line.qty)}{unitLabel ? ` ${unitLabel}` : ''}</span>; } },
    { key: 'p', header: `单价 ${order?.currency ?? ''}`, width: '76px', align: 'right' as const, render: (line: MistOrderLine) => <span className="mist-num">{internal&&!line.price?uiText('未定价'):amountLabel(lineAmounts.get(line.id) == null ? null : line.price)}</span> },
    { key: 'd', header: '交期', width: '96px', render: (line: MistOrderLine) => { const due = order ? effectiveOrderLineDue(order, line) : line.due || ''; return line.due && line.due !== order?.due ? <Pill tone="accent" preserveLabel>{due}</Pill> : <span className="mist-num">{due}</span>; } },
    { key: 'g', header: directPurchaseRoute ? '履约进度' : '生产进度', width: 'minmax(110px,1.2fr)', render: (line: MistOrderLine) => {
      if(directPurchaseRoute&&state){
        const lineDirectPurchases=activeOrderPurchases.filter(purchase=>purchase.lineId===line.id);
        const receivedQty=lineDirectPurchases.reduce((sum,purchase)=>sum+purchase.received,0);
        const receivedPct=line.qty>0?Math.min(100,Math.round(receivedQty/line.qty*100)):0;
        const shippedPct=line.qty>0?Math.min(100,Math.round(lineShipping(state,line).departed/line.qty*100)):0;
        return <Meter segments={[{ value: shippedPct, tone: 'ok' as const }, { value: Math.max(0, receivedPct - shippedPct) }]} caption={ui`已收货 ${receivedPct}% · 已出运 ${shippedPct}%`} />;
      }
      const observedJobs=state?productions.filter(job=>job.lineId===line.id&&productionObservation(state,job.id)):[];
      if(state&&order&&observedJobs.length){const inspection=lineStages(state,order,line).find(stage=>stage.key==='inspection');return <>{observedJobs.map(job=>{const observed=productionObservation(state,job.id)!,completed=fulfillmentProductionFact(state,job.id)?.completion;return <div key={job.id}>{observedJobs.length>1?(canReadSuppliers?job.factory:uiText('已隐藏'))+' · ':''}{uiText(completed?'已完工':observed.percent===null?'进度待核':`工厂进度 ${observed.percent}%`)}</div>;})}<span className="mist-cell-sub"><Pill tone={inspection?.state==='blocked'?'bad':inspection?.state==='done'?'ok':'neutral'}>{uiText(inspection?.caption||'待检验')}</Pill></span></>;}
      const progress=lineProgress(line);return <Meter segments={[{ value: progress.qc, tone: 'ok' as const }, { value: Math.max(0, progress.made - progress.qc) }]} caption={ui`${progress.made}% · 已 QC ${progress.qc}%`} />;
    } },
    { key: 's', header: '小计', width: '90px', align: 'right' as const, render: (line: MistOrderLine) => <b className="mist-cell-strong mist-num">{amountLabel(internal&&!line.price?null:lineAmounts.get(line.id))}</b> },
  ];
  const canOpenCalendar = !session?.canAccessView || session.canAccessView(View.Calendar);
  const calendarSource=canOpenCalendar&&route.sourcePosition?.view==='calendar'&&!!session?.sessionKey&&route.sourcePosition.scope===`${session.sessionKey}:${workspace.workspace?.id||''}`?route.sourcePosition:undefined;
  const backLabel=uiText(calendarSource?'返回日历':'订单管理');
  const missingBack = () => calendarSource ? go('calendar', undefined, { sourcePosition: calendarSource }) : go('orders');
  if (!state || !order) return <MistPage><BackLink onClick={missingBack} onTopbarBack={missingBack}>{backLabel}</BackLink><Banner tone={error ? 'bad' : 'neutral'} title={uiText(loading ? '正在读取订单' : !state ? '订单资料未读取' : '没有找到此订单')} preserveText actions={<Button onClick={() => void refresh()}>{uiText("重新读取")}</Button>}>{error ? uiText(error) : undefined}</Banner></MistPage>;
  const lateDays = !locked && order.due && order.state !== '已出运' && (order.progress ?? 0) < 100 ? Math.round((Date.parse(businessToday() + 'T00:00:00Z') - Date.parse(order.due + 'T00:00:00Z')) / 86400000) : 0;
  const replacement=!!order.replacementSource;
  const quotationTrace=(()=>{
    if(!canReadQuotations&&!canReadPricing)return null;
    const linkedLines=(lines as SourceQuotationLineRef[]).filter(line=>!!line.sourceQuotationId);
    if(!linkedLines.length)return null;
    const byQuote=new Map<string,SourceQuotationLineRef[]>();
    for(const line of linkedLines){
      const qid=line.sourceQuotationId!;
      byQuote.set(qid,[...(byQuote.get(qid)??[]),line]);
    }
    const quotations=state.market?.quotations??[];
    const pricingRows=state.platform?.pricing??[];
    const fabricSnapshots=state.platform?.fabricCostSnapshots??[];
    const entries=[...byQuote.entries()].map(([quotationId,orderLines])=>{
      const quote=quotations.find(item=>item.id===quotationId);
      const sourceLineIds=new Set(orderLines.map(line=>line.sourceQuotationLineId).filter((id):id is string=>!!id));
      const quoteLines=quote?quote.lines.filter(item=>sourceLineIds.has(item.id)):[];
      const costingSnapshots=canReadQuotations&&quote?.costingSnapshots?.length
        ? quote.costingSnapshots.filter(snap=>sourceLineIds.has(snap.lineId))
        : [];
      const pricingMap=new Map<string,(typeof pricingRows)[number]>();
      if(canReadPricing){
        for(const qLine of quoteLines){
          if(qLine.pricingTrialId){
            const matched=pricingRows.find(row=>row.id===qLine.pricingTrialId);
            if(matched)pricingMap.set(matched.id,matched);
          }
        }
        for(const row of pricingRows){
          if(row.quotationId===quotationId&&(!row.lineId||sourceLineIds.size===0||sourceLineIds.has(row.lineId))){
            pricingMap.set(row.id,row);
          }
        }
      }
      const pricingTrials=[...pricingMap.values()];
      const fabricMap=new Map<string,{snapshot:(typeof fabricSnapshots)[number];lineLabel:string}>();
      if(canReadPricing&&canReadFabricCost&&canViewProfit){
        for(const trial of pricingTrials){
          if(!trial.fabricCostSnapshotId||trial.costMasked||trial.profitMasked)continue;
          const snap=fabricSnapshots.find(item=>item.id===trial.fabricCostSnapshotId);
          if(!snap||fabricMap.has(snap.id))continue;
          const matchedOrderLine=orderLines.find(line=>line.sourceQuotationLineId&&line.sourceQuotationLineId===trial.lineId)||orderLines[0];
          fabricMap.set(snap.id,{snapshot:snap,lineLabel:matchedOrderLine?`${matchedOrderLine.style} · ${matchedOrderLine.name}`:''});
        }
      }
      return {quotationId,quote,orderLines,quoteLines,costingSnapshots,pricingTrials,fabricItems:[...fabricMap.values()]};
    });
    const hasPricingContent=entries.some(entry=>entry.pricingTrials.length>0||entry.fabricItems.length>0);
    if(!canReadQuotations&&!hasPricingContent)return null;
    const totalCostingSnapshots=entries.reduce((sum,entry)=>sum+entry.costingSnapshots.length,0);
    const totalPricingTrials=entries.reduce((sum,entry)=>sum+entry.pricingTrials.length,0);
    const totalFabricSnapshots=entries.reduce((sum,entry)=>sum+entry.fabricItems.length,0);
    return {entries,totalCostingSnapshots,totalPricingTrials,totalFabricSnapshots};
  })();
  if(route.section==='internal-delivery-new')return <InternalDeliveryCreate key={scope} order={order} onClose={()=>go('orders/detail',order.id,{section:order.type})}/>;
  const lineCountLabel = lines.length === 1 ? uiText('1 个条目') : ui`${lines.length} 个条目`;
  const customerName = canReadCustomers ? (order.customer || '').trim() : (order.customer ? uiText('已隐藏') : '');
  const ownerName = (order.owner || '').trim();
  const renderRevision = readLiveRevision();
  const initialSubmitCustomerBlocked = !approved && !governance?.changeDraft && !internal && order.customerId
    ? ((state.market?.relations || []).some(r => r.customerId === order.customerId && r.status === 'archived')
      ? '客户已停用，请先恢复关系档案后再提交主单审批'
      : relationHoldReason(state, { customerId: order.customerId }, !canReadCustomers))
    : '';
  const detailBack = () => calendarSource ? go('calendar', undefined, { sourcePosition: calendarSource }) : go('orders', undefined, { customerId: route.customerId,section:order.type });
  return <PageNavigationGuardContext.Provider value={registerChildGuard}><MistPage><div data-order-detail="">
    <BackLink onClick={detailBack} onTopbarBack={detailBack}>{backLabel}</BackLink>
    <PageHeader description={<>{[customerName, (order.season || '').trim(), lineCountLabel, ownerName ? ui`负责人 ${ownerName}` : ''].filter(Boolean).join(' · ')}{isDomesticOrder(order) ? <>{' · '}<Pill tone="accent">{uiText('纯内销')}</Pill></> : null}{teams.length ? <span className="mist-team-origin" data-team-origin>{' '}{ui`· 所在小组 ${teams.join(isEn ? ', ' : '、')}`}</span> : null}</>} preserveDescription eyebrow={uiText("订单履约 · 订单")} title={order.code} preserveTitle
      actions={<>{canReadReports&&<Button onClick={()=>go('reports',order.id,{section:'actual'})}>{uiText('成本与利润')}</Button>}{canReadPricing&&<Button onClick={()=>go('pricing',undefined,{section:'snapshots',customerId:order.customerId})}>{uiText('定价记录')}</Button>}{canReadClaims&&order.replacementSource&&state?.platform.claims.some(c=>c.id===order.replacementSource!.claimId)&&<Button onClick={()=>go('claims',order.replacementSource!.claimId)}>{uiText('售后来源')}</Button>}{canWriteOrders&&<Button icon={Pencil} disabled={busy||approvalPending} title={approvalPending?uiText('审批中暂不可编辑'):undefined} data-ai-guide="order-detail.edit" data-ai-guide-label={uiText("编辑")} data-ai-sensitive="false" onClick={() => { editSource.current=orderContractSource(order,lines); const nextEdit={ season: governance?.changeDraft?.orderPatch.season??order.season, due: governance?.changeDraft?.orderPatch.due??order.due, orderDate: governance?.changeDraft?.orderPatch.orderDate??order.orderDate??'', ownerId: order.ownerId,reason:governance?.changeDraft?.reason||'' }; setEdit(nextEdit); setEditInitialSnapshot(stableJson(nextEdit)); editUnsaved.restore(); setEditOpen(true); setFailure(''); }}>{uiText("编辑")}</Button>}{!internal&&!isDomesticOrder(order)&&<Button icon={FileText} data-ai-guide="order-detail.docs" data-ai-guide-label={uiText("客户单据")} data-ai-sensitive="false" onClick={() => { documentRevisionRef.current = renderRevision; setFailure(''); setDocumentOpen(true); }}>{uiText("客户单据")}</Button>}{canIssueDomesticInvoice&&<Button icon={Wallet} disabled={busy} data-ai-guide="order-detail.docs" data-ai-guide-label={uiText("开具国内发票")} data-ai-sensitive="false" onClick={() => { domesticInvoiceRevisionRef.current = renderRevision; setDomesticInvoiceOpen(true); }}>{uiText("开具国内发票")}</Button>}{canWriteOrders&&<Button disabled={busy||approvalPending} title={approvalPending?uiText('审批中暂不可修改'):undefined} data-ai-guide="order-detail.contract" data-ai-guide-label={uiText("合同与审批资料")} data-ai-sensitive="false" onClick={()=>setContractOpen(true)}>{uiText("合同与审批资料")}</Button>}{!canWriteOrders||locked?null:!approved||governance?.changeDraft?<Button variant="primary" disabled={busy||approvalPending||governance?.changeDraft?.status==='rejected'||!!initialSubmitCustomerBlocked} title={approvalPending?uiText('审批处理中'):governance?.changeDraft?.status==='rejected'?uiText('变更已退回，请修改后重新提交'):initialSubmitCustomerBlocked?uiText(initialSubmitCustomerBlocked):undefined} data-ai-guide="order-detail.approval" data-ai-guide-label={uiText(approvalPending?'待审批':governance?.changeDraft?'提交变更审批':'提交主单审批')} data-ai-sensitive={governance?.changeDraft?'true':'false'} onClick={()=>{if(!governance?.changeDraft&&governance?.status!=='approved'){setContractSubmit(true);setContractOpen(true);return;}void act({type:'order.governance.submit',payload:{orderId:order.id}},()=>toast(governance?.changeDraft?'已提交订单变更审批':'已提交订单主单审批'),revisionOptions(renderRevision));}}>{uiText(approvalPending?'待审批':governance?.changeDraft?'提交变更审批':'提交主单审批')}</Button>:null}{!internal&&(approved||order.handoffAt)&&canReadShipping&&<Button variant={readyToShip?'primary':'secondary'} icon={Ship} data-ai-guide="order-detail.shipment" data-ai-guide-label={uiText(allDeparted?(isDomesticOrder(order)?'查看发货':'查看出运'):(isDomesticOrder(order)?'国内发货':'出运准备'))} onClick={()=>go('shipments',undefined,{section:'order:'+order.id,customerId:order.customerId})}>{uiText(allDeparted?(isDomesticOrder(order)?'查看发货':'查看出运'):(isDomesticOrder(order)?'国内发货':'出运准备'))}</Button>}{state&&canWriteOrders&&<OrderSplitMerge state={state} order={order as MistOrder&{governance?:OrderGovernanceFields}} busy={busy} run={run} go={go}/>}{state&&canWriteOrders&&<OrderTerminationButton state={state} order={order as MistOrder&{governance?:OrderGovernanceFields}} busy={busy} run={run} go={go}/>}</>} />
    <OrderTerminationBanner order={order as MistOrder&{governance?:OrderGovernanceFields}}/>
    <InlineReviewBar entityId={order.id} kinds={['order']} />
    {order.handoffAt && logisticsHandoff && <RecordDisclosure key={order.id+':handoff'} title="后勤交接记录"><KeyValue items={[{label:'经办人',value:logisticsHandoff.actor},{label:'时间',value:formatOrderDateTime(logisticsHandoff.at)}]} />{logisticsHandoff.text.replace(/^交接后勤[:：]?/,'').trim() && <p>{maskOrderText(logisticsHandoff.text.replace(/^交接后勤[:：]?/,'').trim())}</p>}</RecordDisclosure>}
    {pending&&!saving&&<Banner tone="warn" title={uiText("上一次操作结果待核对")} actions={<Button disabled={working||saving} onClick={()=>void recover().catch(problem=>setFailure(problem instanceof Error?problem.message:'原请求核对失败'))}>{uiText("核对原操作结果")}</Button>}/>}
    {amounts.error && <Banner variant="notice" tone="bad" title={uiText("订单金额无法核对")}>{amounts.error}{uiText("，请核对订单条目的数量与单价。")}</Banner>}
    {(received.error||reconciled.error) && <Banner variant="notice" tone="bad" title={uiText("收款金额无法核对")}>{received.error||reconciled.error}{uiText("，请核对到账归属与收款核销记录。")}</Banner>}
    <SummaryBar items={[
      {
        label: replacement?'客户收款':internal?'内部预算':'订单金额',
        value: replacement ? (
          <span className="whitespace-nowrap" style={{ whiteSpace: 'nowrap', display: 'inline-block', maxWidth: '100%', overflowX: 'auto', verticalAlign: 'bottom', fontSize: 'clamp(16px, 1.8vw, 26px)' }}>{uiText('无需收款')}</span>
        ) : internal && !amounts.total ? (
          <span className="whitespace-nowrap" style={{ whiteSpace: 'nowrap', display: 'inline-block', maxWidth: '100%', overflowX: 'auto', verticalAlign: 'bottom', fontSize: 'clamp(16px, 1.8vw, 26px)' }}>{uiText('未定价')}</span>
        ) : (
          <span className="mist-num whitespace-nowrap" style={{ whiteSpace: 'nowrap', display: 'inline-block', maxWidth: '100%', overflowX: 'auto', verticalAlign: 'bottom', fontSize: 'clamp(15px, 1.6vw, 24px)' }}>
            {amountLabel(amounts.total)}
            <small className="mist-muted whitespace-nowrap" style={{ whiteSpace: 'nowrap', marginLeft: 4 }}>{uiText(order.currency)}</small>
          </span>
        ),
        hint: customerName,
        preserveHint: true,
      },
      {
        label: '总数量',
        value: quantities.length === 1 ? (() => {
          const unitLabel = uiUnit(quantities[0].unit);
          return (
            <span className="mist-num whitespace-nowrap" style={{ whiteSpace: 'nowrap', display: 'inline-block', maxWidth: '100%', overflowX: 'auto', verticalAlign: 'bottom', fontSize: 'clamp(15px, 1.6vw, 24px)' }}>
              {formatOrderQuantity(quantities[0].quantity)}
              {unitLabel ? <small className="mist-muted whitespace-nowrap" style={{ whiteSpace: 'nowrap', marginLeft: 4 }}>{unitLabel}</small> : null}
            </span>
          );
        })() : quantities.map(item => formatOrderQtyWithUnit(item.quantity, item.unit)).join(' · '),
        hint: lineCountLabel,
      },
      ...(order.orderDate ? [{
        label: '下单日期',
        value: <span className="mist-num whitespace-nowrap" style={{ whiteSpace: 'nowrap', display: 'inline-block', maxWidth: '100%', overflowX: 'auto', verticalAlign: 'bottom', fontSize: 'clamp(15px, 1.6vw, 24px)' }}>{order.orderDate}</span>,
      }] : []),
      {
        label: '交期',
        value: (() => {
          const dueText = orderDueSummary(order, lines);
          const parts = dueText.split(' ~ ');
          if (parts.length > 1) {
            return (
              <span className="mist-num" style={{ fontSize: 'clamp(15px, 1.5vw, 22px)' }}>
                {parts.map((part, idx) => (
                  <React.Fragment key={idx}>
                    {idx > 0 && ' ~ '}
                    <span className="whitespace-nowrap" style={{ whiteSpace: 'nowrap' }}>{part}</span>
                  </React.Fragment>
                ))}
              </span>
            );
          }
          return <span className="mist-num whitespace-nowrap" style={{ whiteSpace: 'nowrap', display: 'inline-block', maxWidth: '100%', overflowX: 'auto', verticalAlign: 'bottom', fontSize: 'clamp(15px, 1.6vw, 24px)' }}>{dueText}</span>;
        })(),
        hint: locked ? undefined : lateDays > 0 ? ui`已过交期 ${lateDays} 天` : internal ? governance?.contract.deliveryPlace||uiText('内部交接') : order.handoffAt ? ui`交接于 ${formatOrderDateTime(order.handoffAt)}` : undefined,
      },
      { label: '当前状态', value: <Pill tone={order.tone}>{uiText(order.state)}</Pill> }]} />
    <Card className="mist-section"><CardHeader title={uiText("合同与主单审批")} tools={<Pill tone={approvalTone}>{uiText(approvalLabel)}</Pill>}/><KeyValue items={[{label:internal?'内部用途':'PO / 合同号',value:maskOrderText((internal?governance?.contract.internalPurpose:governance?.contract.poNumber)||'')||uiText('待填写')},...(internal?[{label:'接收负责人',value:governance?.contract.receiver||uiText('待确认')},{label:'交接约定',value:maskOrderText(governance?.contract.paymentNote)||uiText('待填写')}]:replacement?[{label:'客户收款',value:uiText('无需收款')},{label:'补发约定',value:maskOrderText(governance?.contract.paymentNote)||uiText('待填写')}]:[{label:'付款方式',value:paymentMethodLabel(governance?.contract.paymentMethod)?uiText(paymentMethodLabel(governance?.contract.paymentMethod)!):uiText('待填写')},{label:'定金比例',value:governance?.contract.depositPercent==null?uiText('未配置'):governance.contract.depositPercent+'%'},...(governance?.contract.paymentMethod==='TT'?[{label:'出运前累计收款',value:governance.contract.preShipmentPercent==null?uiText('待核对'):governance.contract.preShipmentPercent+'%'}]:[]),{label:'合同付款条款',value:maskOrderText(governance?.contract.paymentNote)||uiText('待填写')}]),{label:internal?'交付方式 / 地点':isDomesticOrder(order)?'国内交付方式 / 地点':'贸易术语 / 地点',value:(governance?.contract.incoterm?uiText(governance.contract.incoterm):uiText('待填写'))+' / '+(maskOrderText(governance?.contract.deliveryPlace)||uiText('待填写'))},{label:'溢短装',value:order.replacementSource?uiText('按批准数量'):uiText(toleranceText(governance?.contract))},...(order.type==='garment'?[{label:'数量口径',value:uiText(governance?.contract.quantityBasis==='size'?'按尺码':governance?.contract.quantityBasis==='total'?'按总量':'待核对')},{label:'数量依据',value:maskOrderText(governance?.contract.quantityBasisNote)||uiText('待核对')}]:[]),...(governance?.contract.confirmationEmailIds?.length?[{label:'确认邮件',value:<ConfirmationEmailList state={state} ids={governance.contract.confirmationEmailIds} onOpenEmail={canReadEmails?id=>go('emails',id):undefined}/>}]:[])]}/>{governance?.changeDraft&&<><Banner tone={changeDraftRejected?'bad':'warn'} title={uiText(changeDraftRejected?'变更已退回，请修改后重新提交':'存在尚未生效的变更')} actions={canWriteOrders&&governance.changeDraft.status!=='pending'?<Button data-ai-guide="order-detail.discard-change" data-ai-guide-label={uiText("放弃变更草稿")} onClick={()=>{discardRevisionRef.current=renderRevision;setFailure('');setDiscardOpen(true);}}>{uiText("放弃变更草稿")}</Button>:undefined}>{maskOrderText(governance.changeDraft.reason)}{latestRejectedChangeRound?.note?<span className="mist-note" style={{display:'block',marginTop:4}}>{uiText("退回意见：")}{maskOrderText(latestRejectedChangeRound.note)}</span>:null}</Banner>{governance.approvedSnapshot?(changeRows.length?<DataTable ariaLabel={uiText("订单变更前后差异")} minWidth={480} rows={changeRows} rowKey={row=>row.id} columns={[{key:'label',header:'变更项',render:row=><span>{row.label}</span>},{key:'before',header:'当前生效',render:row=><span>{maskOrderText(row.before)}</span>},{key:'after',header:'拟议变更',render:row=><span>{maskOrderText(row.after)}</span>}]}/>:<p className="mist-note">{uiText("没有改变当前生效条款。")}</p>):<p className="mist-note">{uiText("原批准快照不可用，暂不能列出变更差异。")}</p>}{state&&<OrderChangeImpactList state={state} order={order} lines={governance.changeDraft.lines} due={governance.changeDraft.orderPatch?.due} go={go} guideKey="order-detail.change-impact"/>}</>}{governance?.rounds.map((round,index)=><div className="mist-card-body mist-form-section" key={round.id}><b>{round.kind==='change'?ui`第 ${index+1} 轮变更审批`:ui`第 ${index+1} 轮主单审批`}</b><p>{uiText(round.status==='pending'?'待审批':round.status==='approved'?'已批准':'已退回')} · {round.decidedName||round.decidedBy||uiText('尚未决定')} · {maskOrderText(round.note||round.reason)||formatOrderDateTime(round.submittedAt)}</p><Button variant="quiet" size="sm" onClick={()=>setReviewRoundId(round.id)}>{uiText("查看提交快照")}</Button></div>)}</Card>
    <Card as="section" className="mist-section"><CardHeader title={uiText("订单资料")} /><RecordFiles key={scope} ids={order.fileIds||[]} onAttach={canWriteOrders?async ids=>{if(!alive.current||activeScope.current!==scope)throw new Error('订单已切换，请重新选择文件');return attachFiles(root=>root.orders.find(row=>row.id===order.id),(current,fileIds)=>({type:'order.files.add',payload:{orderId:current.id,fileIds}}),ids);}:undefined}/>{!order.fileIds?.length&&!canWriteOrders&&<EmptyState compact title={uiText("还没有订单资料")}/>}</Card>
    {quotationTrace&&<Card as="section" className="mist-section" data-order-quotation-cost-trace>
      <CardHeader
        title={uiText("来源报价与核价依据")}
        tools={<div className="mist-row" style={{gap:8,flexWrap:'wrap'}}>
          {canReadQuotations&&quotationTrace.entries.map(entry=><Pill key={entry.quotationId} tone="accent" preserveLabel><Mono preserve>{entry.quote?.code||entry.quotationId}</Mono></Pill>)}
          {canReadQuotations&&quotationTrace.totalCostingSnapshots>0&&<Pill tone="neutral">{ui`专业核算 ${quotationTrace.totalCostingSnapshots} 份`}</Pill>}
          {canReadPricing&&quotationTrace.totalPricingTrials>0&&<Pill tone="neutral">{ui`退税定价 ${quotationTrace.totalPricingTrials} 份`}</Pill>}
          {canReadPricing&&quotationTrace.totalFabricSnapshots>0&&<Pill tone="neutral">{ui`面料核价 ${quotationTrace.totalFabricSnapshots} 份`}</Pill>}
          <Button size="sm" variant="quiet" icon={traceExpanded?ChevronUp:ChevronDown} aria-expanded={traceExpanded} onClick={()=>setTraceExpanded(v=>!v)}>{uiText(traceExpanded?'收起追溯':'展开核价追溯')}</Button>
        </div>}
      />
      {traceExpanded&&<div className="mist-card-body mist-col" style={{gap:12}}>
        {quotationTrace.entries.map(entry=><div key={entry.quotationId} className="mist-col" style={{gap:10}} data-quotation-trace-entry={entry.quotationId}>
          {canReadQuotations&&<div className="mist-col" style={{gap:6}}>
            <div className="mist-row" style={{gap:8,flexWrap:'wrap'}}>
              <b><Mono preserve>{entry.quote?.code||entry.quotationId}</Mono></b>
              {entry.quote&&<Pill tone="neutral" preserveLabel>V{entry.quote.revision||1}</Pill>}
              {entry.quote&&<span className="mist-num mist-muted">{entry.quote.currency} {safeDecimalText(entry.quote.total,2,2)}</span>}
              {entry.quote?.fxRate&&entry.quote.currency!=='CNY'&&<span className="mist-num mist-muted">{ui`报价汇率 ${entry.quote.fxRate}`}</span>}
              <span className="mist-spacer"/>
              <Button size="sm" variant="quiet" iconRight={ArrowRight} onClick={()=>go('quotations',entry.quotationId)}>{uiText('查看来源报价')}</Button>
            </div>
            <span className="mist-note">{ui`关联条目：${entry.orderLines.map(line=>`${line.style} · ${line.name}`).join('、')}`}</span>
            {entry.costingSnapshots.map(snap=>{const snapUnit=uiUnit(snap.target.line.unit),snapUnitSuffix=snapUnit?`/${snapUnit}`:'',linkedQuoteLine=entry.quote?.lines?.find(l=>l.id===snap.lineId),hideQuoteCost=!canReadQuoteCost||Boolean((entry.quote as {costMasked?:boolean}|undefined)?.costMasked)||Boolean((snap.target?.line as {costMasked?:boolean}|undefined)?.costMasked)||Boolean((linkedQuoteLine as {costMasked?:boolean}|undefined)?.costMasked)||(!canViewProfit&&Boolean(linkedQuoteLine?.pricingTrialId||(linkedQuoteLine as {costFromPricingTrial?:boolean}|undefined)?.costFromPricingTrial)),rawMargin=snap.result.marginPercent,hasValidMargin=rawMargin!==null&&rawMargin!==undefined&&rawMargin!==''&&Number.isFinite(Number(rawMargin));return <div key={snap.id} className="mist-col" style={{gap:4,padding:'8px 10px',borderRadius:'var(--mist-r-md)',background:'var(--mist-card-2)'}} data-quote-costing-snapshot={snap.id}>
              <div className="mist-row" style={{gap:8,flexWrap:'wrap'}}>
                <Mono preserve>{snap.id}</Mono>
                <Pill tone="neutral">{uiText(snap.input.mode==='supplier'?'供应商直报':'分项成本拆解')}</Pill>
                <span className="mist-muted">{snap.actor} · {snap.createdAt.slice(0,10)}</span>
              </div>
              <KeyValue items={[
                {label:'核定成本',value:hideQuoteCost?<span className="mist-note">{uiText('已隐藏')}</span>:<span className="mist-num">{safeDecimalText(snap.result.approvalCost,2,4)} {snap.target.currency}{snapUnitSuffix}</span>},
                {label:'人工拟报价',value:<span className="mist-num">{safeDecimalText(snap.result.proposedPrice,2,4)} {snap.target.currency}{snapUnitSuffix}</span>},
                ...(canViewProfit&&!hideQuoteCost?(hasValidMargin?[{label:'预计毛利率',value:<span className="mist-num">{safeDecimalText(rawMargin,2,4)}%</span>}]:[]):[{label:'预计毛利率',value:<span className="mist-note">{uiText('已隐藏')}</span>}]),
                ...(canReadSuppliers&&snap.supplier?[{label:'参考供应商',value:snap.supplier.name}]:[]),
                ...(snap.input.basis?[{label:'核算依据',value:hideQuoteCost?<span className="mist-note">{uiText('已隐藏')}</span>:maskOrderText(snap.input.basis)}]:[]),
              ]}/>
            </div>;})}
          </div>}
          {canReadPricing&&entry.pricingTrials.length>0&&<div className="mist-col" style={{gap:6}} data-order-pricing-trials>
            {entry.pricingTrials.map(trial=>{
              const trialCurrency=trial.currency||'USD';
              const hideTrialSensitive=!canViewProfit||!canReadFabricCost||Boolean(trial.profitMasked)||Boolean(trial.costMasked);
              return <div key={trial.id} className="mist-col" style={{gap:4,padding:'8px 10px',borderRadius:'var(--mist-r-md)',background:'var(--mist-card-2)'}} data-pricing-trial={trial.id}>
                <div className="mist-row" style={{gap:8,flexWrap:'wrap'}}>
                  <b>{uiText('退税定价快照')}</b>
                  <Mono preserve>{trial.id}</Mono>
                  <span className="mist-spacer"/>
                  <Button size="sm" variant="quiet" iconRight={ArrowRight} onClick={()=>go('pricing',trial.id,{section:'snapshots'})}>{uiText('查看定价快照')}</Button>
                </div>
                <KeyValue items={[
                  {label:'采购成本',value:<span className="mist-num">{hideTrialSensitive||typeof trial.purchaseCostCny!=='number'?uiText('已隐藏'):`${fmt(trial.purchaseCostCny,2)} CNY`}</span>},
                  {label:'退税率 / 汇率',value:<span className="mist-num">{hideTrialSensitive||typeof trial.refundRate!=='number'||typeof trial.exchangeRate!=='number'?uiText('已隐藏'):`${trial.refundRate}% · ${trial.exchangeRate} CNY/${trialCurrency}`}</span>},
                  {label:'加成 / 佣金',value:<span className="mist-num">{hideTrialSensitive||typeof trial.profitMargin!=='number'?uiText('已隐藏'):`${trial.profitMargin}%`} / {hideTrialSensitive||typeof trial.commissionRate!=='number'?uiText('已隐藏'):`${trial.commissionRate}%`}</span>},
                  {label:'建议单价',value:<span className="mist-num">{fmt(trial.finalUnitPrice,2)} {trialCurrency}</span>},
                  ...(trial.basis?[{label:'定价依据',value:hideTrialSensitive?<span className="mist-note">{uiText('已隐藏')}</span>:maskOrderText(trial.basis)}]:[]),
                ]}/>
              </div>;
            })}
          </div>}
          {canReadPricing&&canReadFabricCost&&canViewProfit&&entry.fabricItems.length>0&&<div className="mist-col" style={{gap:8}} data-order-fabric-cost-snapshots>
            <React.Suspense fallback={<span className="mist-muted">{uiText('正在加载核价拆解…')}</span>}>
              {entry.fabricItems.map(item=><div key={item.snapshot.id} className="mist-col" style={{gap:4}}>
                {item.lineLabel&&<small className="mist-muted">{item.lineLabel}</small>}
                <LazyFabricCostSnapshotDetailCard snapshot={item.snapshot} collapsible defaultExpanded/>
              </div>)}
            </React.Suspense>
          </div>}
        </div>)}
        <span className="mist-note">{uiText('内部成本追溯仅限授权角色查看，绝不输出至对外客户单据。')}</span>
      </div>}
    </Card>}
    {!internal&&<Card as="section" className="mist-section"><CardHeader title={uiText("履约进度")} tools={<Pill tone={order.tone}>{uiText(order.state)}</Pill>} /><FlowSteps nodes={[
      { label: '主单审批', caption: approvalLabel, icon: Handshake, state: approved?'done':locked?'todo':'now' },
      { label: '采购', caption: fullPackageOrder?ui`已覆盖 ${coveredFullPackageLines}/${lines.length} 条目`:directPurchaseRoute&&openLines.length>0?ui`已覆盖 ${coveredDirectLines}/${openLines.length} 条目`:purchases.length?ui`${purchases.length} 张采购 · ${purchases.filter(p=>p.state==='approved').length} 已批`:locked?'未开始':'按条目计划', icon: Package, state: procurementDone ? 'done' : purchases.length?'now':'todo' },
      ...(directPurchaseRoute ? [
        { label: '直采收货', caption: allDirectReceived ? '已收齐入库' : anyDirectReceived ? (!procurementDone ? ui`已收 ${directReceivedPct}%` : ui`已收 ${activeOrderPurchases.filter(p=>Math.round(p.received*10000)>=Math.round(p.quantity*10000)).length}/${activeOrderPurchases.length} 笔`) : locked ? '未开始' : '待收货', icon: Package, state: (allDirectReceived ? 'done' : anyDirectReceived || procurementDone ? 'now' : 'todo') as 'done' | 'now' | 'todo' },
        { label: directIqcNeeded ? '来料 QC' : '质量检验', caption: !directIqcNeeded ? (allDirectReceived || shipments.length > 0 ? '直采免生产检' : '按直采验货') : directIqcBlocked ? (directIqcTasks.some(task => task.state === 'blocked') ? 'QC NOK' : '待业务恢复') : allDirectReceived && directIqcPassed ? '已通过' : directIqcAwaitingRelease ? '待仓库放行' : directIqcTasks.some(task => task.state === 'working') ? '检验中' : '待检验', icon: BadgeCheck, state: (!directIqcNeeded ? (allDirectReceived || shipments.length > 0 ? 'done' : 'todo') : directIqcBlocked ? 'blocked' : allDirectReceived && directIqcPassed ? 'done' : directIqcTasks.length > 0 ? 'now' : 'todo') as 'done' | 'now' | 'todo' | 'blocked' },
      ] : [
        { label: '生产', caption: productions.length ? ui`${productions.length} 个生产单` : locked?'未开始':'待安排', icon: Factory, state: (allProductionCompleted ? 'done' : productions.length ? 'now' : 'todo') as 'done' | 'now' | 'todo' },
        { label: '尾期 QC', caption: prodQcBlocked ? 'QC NOK' : prodQcAwaiting ? '待业务恢复' : allQcPassed ? '已完成' : locked?'未检验':'待检验', icon: BadgeCheck, state: (prodQcBlocked || prodQcAwaiting ? 'blocked' : allQcPassed ? 'done' : productions.some(item => item.col === 'qc') ? 'now' : 'todo') as 'done' | 'now' | 'todo' | 'blocked' },
      ]),
      { label: '出运', caption: shipments.length?ui`${shipments.filter(shipment=>shipment.state==='departed').length} / ${shipments.length} 票已出运`:locked?'未出运':order.handoffAt ? uiText('已交接后勤，请在“出运准备”按票发起出运交接') : order.due, icon: Ship, state: allDeparted ? 'done' : shipments.length||order.handoffAt ? 'now' : 'todo' },
      { label: '收款', caption: replacement?uiText('无需收款'):ui`已到账 ${amountLabel(received.total)} ${order.currency}`, icon: Wallet, state: replacement?'done':amounts.cents !== null && received.cents !== null && received.cents >= amounts.cents && amounts.cents > 0 ? 'done' : received.cents !== null && received.cents > 0 ? 'now' : 'todo' },
    ]} />{approved&&!locked&&(()=>{
      const activePurchases=purchases.filter(purchase=>purchase.state!=='cancelled');
      const firstLine=lines.find(line=>!isLineClosed(line))||lines[0];
      const uncoveredLine=openLines.find(line=>directPurchaseRoute?!isLineDirectCovered(line):!activePurchases.some(purchase=>purchase.lineId===line.id&&purchase.state==='approved'))||firstLine;
      const activeProd=productions.find(item=>!fulfillmentProductionFact(state,item.id)?.completion)||productions[0];
      const pendingProdQc=blockedProdQcTasks.find(task=>task.state==='blocked')||blockedProdQcTasks.find(task=>task.state==='awaiting_business')||orderQcTasks.find(task=>task.kind==='production'||task.kind==='patrol')||orderQcTasks[0];
      const qcProd=productions.find(item=>!productionQc(item.id))||productions[0];
      const unshippedLine=lines.find(line=>!isLineClosed(line)&&!isLineDepartedComplete(lineShipping(state,line).departed,line.qty))||firstLine;
      const domestic=isDomesticOrder(order);
      const domesticInvoiceRemaining=(()=>{
        if(!domestic||replacement||internal||order.currency!=='CNY'||governance?.cancellation?.status==='pending')return 0;
        try{return orderRemainingMinor(state,order)??0;}catch{return 0;}
      })();
      const headerHasPrimary=(canWriteOrders&&!locked&&(!approved||!!governance?.changeDraft))||(readyToShip&&canReadShipping);
      let primaryNext:null|{label:string;icon:typeof Package;primary:boolean;onClick:()=>void}=null;
      let ownershipHint='';
      if(!procurementDone&&uncoveredLine){
        if(canReadProcurement){
          if(activePurchases.length===1&&activePurchases[0].state!=='approved'){
            const only=activePurchases[0];
            primaryNext={label:'处理采购合同',icon:Package,primary:!headerHasPrimary,onClick:()=>go('procurement',only.id,{orderLineId:only.lineId,section:'order:'+order.id,customerId:order.customerId,detail:'full'})};
          }else{
            primaryNext={label:activePurchases.length?'查看采购进度':'新建采购合同',icon:Package,primary:!headerHasPrimary,onClick:()=>go('procurement',undefined,{orderLineId:uncoveredLine.id,section:'order:'+order.id,customerId:order.customerId})};
          }
        }else{
          ownershipHint=activePurchases.length?'待业务负责人推进':'待业务负责人建单';
        }
      }else if(directPurchaseRoute&&!allDirectReceived){
        if(canReadProcurement){
          const unreceived=activePurchases.filter(purchase=>Math.round(purchase.received*10000)<Math.round(purchase.quantity*10000));
          if(unreceived.length===1){
            const only=unreceived[0];
            primaryNext={label:'去采购收货',icon:Package,primary:!headerHasPrimary,onClick:()=>go('procurement',only.id,{orderLineId:only.lineId,section:'order:'+order.id,customerId:order.customerId,detail:'full'})};
          }else{
            const targetLineId=unreceived[0]?.lineId||firstLine?.id;
            primaryNext={label:'去采购收货',icon:Package,primary:!headerHasPrimary,onClick:()=>go('procurement',undefined,{...(targetLineId?{orderLineId:targetLineId}:{}),section:'order:'+order.id,customerId:order.customerId})};
          }
        }else{
          ownershipHint='待业务负责人收货';
        }
      }else if(directPurchaseRoute&&directIqcNeeded&&!directIqcPassed){
        if(canReadQc){
          const pendingDirectIqc=directIqcTasks.find(task=>task.state==='blocked')||directIqcTasks.find(task=>task.state==='awaiting_business')||directIqcTasks.find(task=>!isDirectIqcTaskPassed(state,task))||directIqcTasks[0];
          const iqcLineId=pendingDirectIqc?.source.kind==='orderLine'?pendingDirectIqc.source.lineId:(activePurchases.find(purchase=>purchase.iqcRequired)?.lineId||firstLine?.id);
          primaryNext={label:'进入来料 QC',icon:BadgeCheck,primary:!headerHasPrimary,onClick:()=>go('qc-workbench',pendingDirectIqc?.id,{...(iqcLineId?{orderLineId:iqcLineId}:{}),section:'incoming'})};
        }else{
          ownershipHint=directIqcBlocked?(directIqcTasks.some(task=>task.state==='blocked')?'待 QC 复验':'待业务确认恢复'):'待 QC 完成检验';
        }
      }else if((prodQcBlocked||prodQcAwaiting)&&pendingProdQc){
        if(canReadQc){
          const qcProdId=pendingProdQc.source.kind==='orderLine'?pendingProdQc.source.productionId:undefined;
          const qcLineId=pendingProdQc.source.kind==='orderLine'?pendingProdQc.source.lineId:firstLine?.id;
          primaryNext={label:prodQcBlocked?'查看质量阻断':'去确认恢复 QC',icon:BadgeCheck,primary:!headerHasPrimary,onClick:()=>go('qc-workbench',pendingProdQc.id,{...(qcProdId?{productionId:qcProdId}:{}),...(qcLineId?{orderLineId:qcLineId}:{}),section:pendingProdQc.kind})};
        }else{
          ownershipHint=prodQcBlocked?'待 QC 复验':'待业务确认恢复';
        }
      }else if(productions.length>0&&!allProductionCompleted&&activeProd){
        if(canReadProduction){
          primaryNext={label:'进入生产进度',icon:Factory,primary:!headerHasPrimary,onClick:()=>go('production-board',undefined,{productionId:activeProd.id,orderLineId:activeProd.lineId})};
        }else{
          ownershipHint='待跟单推进生产';
        }
      }else if(productions.length>0&&allProductionCompleted&&!allQcPassed&&qcProd){
        if(canReadQc){
          primaryNext={label:'进入尾期 QC',icon:BadgeCheck,primary:!headerHasPrimary,onClick:()=>go('qc-workbench',pendingProdQc?.id,{productionId:qcProd.id,orderLineId:qcProd.lineId,section:pendingProdQc?.kind==='patrol'?'patrol':'production'})};
        }else{
          ownershipHint='待 QC 完成检验';
        }
      }else if(fulfillmentReady&&!allDeparted&&!domestic&&canReadShipping){
        primaryNext={label:orderShippingPlans.length?'查看出运计划':'排入出运计划',icon:CalendarClock,primary:!headerHasPrimary,onClick:()=>go('shipments',undefined,{section:'plans',customerId:order.customerId,...(unshippedLine?{orderLineId:unshippedLine.id}:{})})};
      }else if(fulfillmentReady&&!allDeparted&&domestic&&canReadShipping){
        const unshippedProds=unshippedLine?productions.filter(item=>item.lineId===unshippedLine.id):[];
        primaryNext={label:'安排国内发货',icon:Ship,primary:!headerHasPrimary,onClick:()=>go('shipments',undefined,{section:'order:'+order.id,customerId:order.customerId,...(unshippedLine?{orderLineId:unshippedLine.id}:{}),...(unshippedProds.length===1?{productionId:unshippedProds[0].id}:{})})};
      }else if(domestic&&allDeparted&&!replacement&&domesticInvoiceRemaining>0){
        if(canIssueDomesticInvoice){
          primaryNext={label:'开具国内发票',icon:FileText,primary:!headerHasPrimary,onClick:()=>{domesticInvoiceRevisionRef.current=renderRevision;setDomesticInvoiceOpen(true);}};
        }else{
          ownershipHint='待财务开具国内含税发票';
        }
      }else if(allDeparted&&!replacement&&remaining!==null&&remaining>0&&canReadFinance){
        primaryNext={label:'去收款核销',icon:Wallet,primary:!headerHasPrimary,onClick:()=>go('payment-vouchers',undefined,{section:'funding:'+order.id,customerId:order.customerId})};
      }
      const peers:Array<{key:string;label:string;onClick:()=>void}>=[];
      if(canReadProcurement&&activePurchases.length>0&&primaryNext?.icon!==Package){
        const only=activePurchases.length===1?activePurchases[0]:undefined;
        peers.push({key:'proc',label:`采购合同 (${activePurchases.length})`,onClick:()=>go('procurement',only?.id,{orderLineId:(only?.lineId||firstLine?.id),section:'order:'+order.id,customerId:order.customerId,...(only?{detail:'full' as const}:{})})});
      }
      if(canReadProduction&&productions.length>0&&primaryNext?.icon!==Factory){
        peers.push({key:'prod',label:`生产进度 (${productions.length})`,onClick:()=>go('production-board',undefined,{productionId:activeProd!.id,orderLineId:activeProd!.lineId})});
      }
      if(canReadQc&&orderQcTasks.length>0&&primaryNext?.icon!==BadgeCheck){
        const firstQc=orderQcTasks.find(task=>task.state==='blocked')||orderQcTasks.find(task=>task.state==='awaiting_business')||orderQcTasks[0];
        peers.push({key:'qc',label:`QC 任务 (${orderQcTasks.length})`,onClick:()=>go('qc-workbench',firstQc.id,{productionId:firstQc.source.kind==='orderLine'?firstQc.source.productionId:undefined,orderLineId:firstQc.source.kind==='orderLine'?firstQc.source.lineId:undefined,section:firstQc.kind})});
      }
      if(canReadShipping&&!domestic&&!allDeparted&&primaryNext?.icon!==CalendarClock){
        peers.push({key:'plans',label:orderShippingPlans.length?`出运计划 (${orderShippingPlans.length})`:'排入出运计划',onClick:()=>go('shipments',undefined,{section:'plans',customerId:order.customerId,...(unshippedLine?{orderLineId:unshippedLine.id}:{})})});
      }
      if(!primaryNext&&!peers.length&&!ownershipHint)return null;
      return <div className="mist-card-body mist-row" data-order-next-actions data-ai-guide="order-detail.next-actions" data-ai-guide-label={uiText("履约下一步快捷入口")} style={{flexWrap:'wrap',gap:8,paddingTop:0}}>
        {primaryNext&&<Button size="sm" variant={primaryNext.primary?'primary':undefined} icon={primaryNext.icon} iconRight={ArrowRight} data-ai-guide={primaryNext.icon===Package?'order-detail.procurement':undefined} data-ai-guide-label={primaryNext.icon===Package?uiText(primaryNext.label):undefined} onClick={primaryNext.onClick}>{uiText(primaryNext.label)}</Button>}
        {ownershipHint&&<span className="mist-note" data-order-ownership-hint>{uiText(ownershipHint)}</span>}
        {peers.map(peer=><Button key={peer.key} size="sm" variant="quiet" data-ai-guide={peer.key==='proc'?'order-detail.procurement':undefined} data-ai-guide-label={peer.key==='proc'?uiText(peer.label):undefined} onClick={peer.onClick}>{uiText(peer.label)}</Button>)}
      </div>;
    })()}</Card>}
    <section className="mist-grid">
      <Card className={internal?"mist-col-12":"mist-col-8"}><CardHeader title={uiText("条目")} tools={<span className="mist-muted">{uiText(directPurchaseRoute ? '直采收货 · 出运' : '生产 · 已 QC')}</span>} /><DataTable density={density} minWidth={728} ariaLabel={uiText("订单条目")} rows={lines} rowKey={line => line.id} onRowClick={line => {if(line.id===lineId){go('orders/detail',order.id,{customerId:route.customerId,section:order.type,orderLineId:line.id});return;}guardChildLeave(()=>{setLineId(line.id);go('orders/detail',order.id,{customerId:route.customerId,section:order.type,orderLineId:line.id});});}} columns={columns} /></Card>
      {!internal&&<div className="mist-col mist-col-4">
        {!mergedSourceWithoutLines&&<Card><CardHeader title={uiText("收款")} />{replacement?<KeyValue items={[{label:'客户收款',value:uiText('无需收款')}]}/>:remaining === null ? <Banner variant="notice" tone="warn" title={uiText("待核对订单金额")}>{uiText("金额核对完成后显示收款比例。")}</Banner> : <Donut centerLabel={uiText("已收")} slices={[{ label: '已确认到账', value: received.total!, display: amountLabel(received.total), color: 'var(--mist-accent)' }, { label: '合同待收', value: remaining, display: amountLabel(remaining), color: 'transparent' }]} caption={<><span className="mist-note">{uiText("已核销 ")}{amountLabel(reconciled.total)} {order.currency}</span>{canReadFinance&&<Button variant="quiet" data-ai-sensitive="false" onClick={() => go('payment-vouchers',undefined,{section:'funding:'+order.id,customerId:order.customerId})}>{uiText("查看收款核销")}</Button>}</>} />}</Card>}
      </div>}
    </section>
    {state&&<LinkedEmailsBlock state={state} variant="card" className="mist-section" link={{kind:'order',id:order.id}} defaultTo={canReadCustomers?((state.contacts||[]).find(c=>c.customerId===order.customerId&&c.email)?.email||''):''} defaultSubject={canReadCustomers&&order.customer?`${order.code} · ${order.customer}`:order.code} extraLinks={order.customerId?[{kind:'customer',id:order.customerId}]:[]} />}
    {state&&<OrderHistory state={state} orderId={order.id} go={go}/>}
    {internal&&<InternalDeliveryPanel key={scope} order={order}/>}
    <Drawer open={!!selectedLine} onClose={() => guardChildLeave(() => {setLineId(null);go('orders/detail',order.id,{customerId:route.customerId,section:order.type});})} title={selectedLine ? maskOrderText(selectedLine.name) : uiText('订单条目')} preserveTitle sub={selectedLine?.style ? maskOrderText(selectedLine.style) : undefined} preserveSub size="lg">
      {selectedLine && (() => {
        const draftLine = (changeDraftStatus === 'pending' || changeDraftRejected) ? governance?.changeDraft?.lines.find(item => item.id === selectedLine.id) : undefined;
        const baseLine = governance?.approvedSnapshot?.lines.find(item => item.id === selectedLine.id) || editableLineSnapshot(selectedLine);
        const lineChangeActive = (changeDraftStatus === 'pending' || changeDraftRejected) && orderLineChangedInDraft(order.type, baseLine, draftLine);
        return <div className="mist-col" data-module-detail>{lineChangeActive && <Banner variant="notice" tone={changeDraftRejected ? 'bad' : 'warn'} title={uiText(changeDraftRejected ? '本条目变更已退回' : '本条目变更待审批')} />}{state&&!internal&&<OrderLineFulfillment state={state} order={order} line={selectedLine} go={go} canReadShipping={canReadShipping} workspaceRevision={renderRevision} onCloseLine={canWriteOrders&&!locked?(reason,expectedRevision)=>{const options=revisionOptions(expectedRevision!==undefined?validRevision(expectedRevision):renderRevision);const cmd={type:'order.governance.closeLine' as const,payload:{orderId:order.id,lineId:selectedLine.id,reason}};return options?run(cmd,options):run(cmd);}:undefined}/>}<KeyValue items={[...(state?[{ label: '来源', value: <OrderLineSourceValue state={state} line={selectedLine} go={go}/> }]:[]),...(state&&canReadQuotations&&lineQuotation(state,selectedLine,go)?[{ label: '来源报价', value: <OrderLineQuotationValue state={state} line={selectedLine} go={go}/> }]:[]), { label: '数量', value: formatOrderQtyWithUnit(selectedLine.qty, selectedLine.unit) }, { label: '单价', value: `${amountLabel(lineAmounts.get(selectedLine.id) == null ? null : selectedLine.price)} ${order.currency}` }, { label: '小计', value: `${amountLabel(lineAmounts.get(selectedLine.id))} ${order.currency}` }, { label: '条目交期', value: selectedLine.due ? selectedLine.due : ui`${order.due}（沿用订单交期）` }, ...(selectedLine.note ? [{ label: '条目备注', value: maskOrderText(selectedLine.note) }] : [])]} />
        <InternalFabricPanel key={`${scope}:${selectedLine.id}`} order={order} line={selectedLine} go={go}/>{canWriteOrders&&<Button icon={Pencil} disabled={busy||approvalPending} data-ai-guide="order-detail.line-edit" data-ai-guide-label={uiText("编辑条目")} onClick={()=>setLineEditorId(selectedLine.id)}>{uiText("编辑条目")}</Button>}
        {canReadProcurement&&<><CardHeader title={uiText("采购")} /><Button block disabled={busy||locked} title={locked?uiText('订单已锁定，不可发起采购'):undefined} onClick={()=>go('procurement',undefined,{orderLineId:selectedLine.id,section:'order:'+order.id,customerId:order.customerId})}>{uiText(approved&&!locked?"发起采购合同":"准备采购草稿")}</Button>
        {!approved&&!locked&&<Banner variant="notice" tone="warn" title={uiText("仅可准备采购草稿")}>{uiText("主单批准前不能提交采购承诺、发出合同或进入生产。")}</Banner>}
        {purchases.filter(purchase=>purchase.lineId===selectedLine.id).map(purchase=><Button key={purchase.id} block onClick={()=>go('procurement',purchase.id,{orderLineId:selectedLine.id,section:'order:'+order.id,customerId:order.customerId})}>{uiText(['draft','rejected'].includes(purchase.state)?'查看采购草稿':'查看采购承诺')} {purchase.code}</Button>)}</>}
        {(canReadProduction||canReadSamples||canReadShipping)&&<><CardHeader title={uiText("生产与出运")} />{!internal&&state&&!productions.some(item=>item.lineId===selectedLine.id)&&!isDirectFabricLine(state,order,selectedLine)&&<span className="mist-note">{uiText("批准加工/成品采购合同后自动生成生产分支")}</span>}{productions.filter(item => item.lineId === selectedLine.id).map(item => <React.Fragment key={item.id}>{canReadProduction&&<Button block onClick={() => go('production-board', undefined, { productionId: item.id, orderLineId: selectedLine.id })}>{item.code} · {canReadSuppliers ? item.factory : uiText('已隐藏')} · {uiText(fulfillmentProductionFact(state,item.id)?.completion ? '已完工' : productionProgressText(state,item))}</Button>}{canReadSamples&&<Button block variant="quiet" onClick={() => go('samples', undefined, { productionId: item.id, customerId: order.customerId })}>{uiText(order.type === 'fabric' ? '先锋样 / 匹头样 / 船样' : '产前样 / 船样')}</Button>}</React.Fragment>)}{!internal&&!isDomesticOrder(order)&&approved&&!locked&&!isLineClosed(selectedLine)&&canReadShipping&&(()=>{const lineProds=productions.filter(item=>item.lineId===selectedLine.id);return <Button block variant="quiet" icon={CalendarClock} onClick={()=>go('shipments',undefined,{section:'plans',customerId:order.customerId,orderLineId:selectedLine.id,...(lineProds.length===1?{productionId:lineProds[0].id}:{})})}>{uiText("排入出运计划")}</Button>;})()}{canReadShipping&&shipments.filter(shipment=>shipment.lines.some(line=>line.lineId===selectedLine.id)).map(shipment=><Button key={shipment.id} block onClick={()=>go('shipments',shipment.id)}>{uiText("出运 ")}{shipment.code}</Button>)}</>}</div>;
      })()}
    </Drawer>
    {/* ord35：放弃变更草稿前确认，列出将丢弃的变更。 */}
    <Dialog open={(canWriteOrders || inFlight) && discardOpen && !!governance?.changeDraft} onClose={() => { if (!inFlight) { discardRevisionRef.current = undefined; setDiscardOpen(false); setFailure(''); } }} title={uiText('放弃变更草稿')} width={560}
      footer={<><Button disabled={inFlight} onClick={() => { discardRevisionRef.current = undefined; setDiscardOpen(false); setFailure(''); }}>{uiText('取消')}</Button><Button variant="danger" loading={busy} disabled={busy} onClick={() => { const expectedRevision = discardRevisionRef.current; void act({ type: 'order.governance.discardChange', payload: { orderId: order.id } }, () => { discardRevisionRef.current = undefined; setDiscardOpen(false); }, revisionOptions(expectedRevision), problem => { if (isRevisionConflictError(problem)) { const refreshed = readLiveRevision(); if (refreshed !== undefined) discardRevisionRef.current = refreshed; } }); }}>{uiText('放弃')}</Button></>}>
      {failure && discardOpen && <Banner tone="bad" title={uiText('未能放弃变更草稿')} preserveText>{uiText(failure)}</Banner>}
      <div className="mist-col"><span>{maskOrderText(governance?.changeDraft?.reason)}</span>{changeRows.slice(0, 8).map(row => <span key={row.id} className="mist-note">{row.label}：{maskOrderText(row.before)} → {maskOrderText(row.after)}</span>)}</div>
    </Dialog>
    <Dialog open={documentOpen} onClose={() => { if (!inFlight) { documentRevisionRef.current = undefined; setDocumentOpen(false); setFailure(''); } }} title={ui`客户单据 · ${order.code}`} preserveTitle width={760}>
      {failure && documentOpen && <Banner tone="bad" title={uiText("未能生成")} preserveText>{uiText(failure)}</Banner>}
      <DataTable density={density} ariaLabel={uiText('客户单据')} rows={(['PI', 'SC'] as const).map(kind => ({ id: kind, kind, latest: ((order as MistOrder & { documents?: OrderDocumentRecord[] }).documents || []).filter(d => d.orderKind === kind).at(-1) }))} rowKey={row => row.id} columns={[
        { key: 'kind', header: '单据', render: row => uiText(ORDER_DOCUMENT_LABEL[row.kind].zh) },
        { key: 'latest', header: '最近生成', render: row => row.latest ? <span><Mono preserve>{row.latest.number}</Mono> · {row.latest.generatedBy}</span> : <span className="mist-muted">{uiText('未生成')}</span> },
        { key: 'act', header: '', align: 'right' as const, render: row => { const file = row.latest && state?.files.find(f => f.id === row.latest!.fileId); return <span className="mist-row" style={{ justifyContent: 'flex-end' }}>{file && <Button size="sm" onClick={() => void workspace.downloadFile({ ...file, name: maskOrderText(file.name) }).catch(err => { const msg = err instanceof Error && err.message.trim() ? err.message : uiText('文件下载失败，请稍后重试'); setFailure(msg); toast(msg, 'bad'); })}>{uiText('下载')}</Button>}{canWriteOrders && <Button size="sm" variant={row.latest ? undefined : 'primary'} disabled={busy || !approved} title={uiText(approved ? undefined : '订单审批通过后生成')} data-ai-sensitive="true" onClick={() => { if (seals.length) { setFailure(''); sealUnsaved.restore(); setSealPick({ kind: row.kind, sealId: '', reason: '', revision: documentRevisionRef.current }); return; } void generateDocument(row.kind); }}>{uiText(row.latest ? '重新生成' : '生成')}</Button>}</span>; } },
      ]} />
      {canReadDocumentCenter && shipments.length ? shipments.map(shipment => <Button key={shipment.id} block onClick={() => go('document-center', undefined, { section: shipment.id })}>{uiText("出运单据 ")}{shipment.code}</Button>) : null}
    </Dialog>
    <Dialog open={!!sealPick} onClose={requestSealClose} title={uiText(sealPick ? ORDER_DOCUMENT_LABEL[sealPick.kind].zh : '生成单据')} width={520}
      footer={<><Button disabled={inFlight} onClick={requestSealClose}>{uiText(pending || pendingCreate ? '关闭' : '取消')}</Button><Button variant="primary" loading={busy} disabled={busy || !!sealPick?.sealId && !sealPick.reason.trim()} data-ai-sensitive="true" onClick={() => { const pick = sealPick!; void generateDocument(pick.kind, pick.sealId ? { sealId: pick.sealId, sealReason: pick.reason.trim() } : undefined, pick.revision, () => { sealUnsaved.release(); setSealPick(null); }); }}>{uiText('生成')}</Button></>}>
      {failure && sealPick && <Banner tone="bad" title={uiText('未能生成')} preserveText>{uiText(failure)}</Banner>}
      {sealPick && <FormGrid cols={1}>
        <Field label={uiText('加盖印章')}><Select aria-label={uiText('加盖印章')} value={sealPick.sealId} disabled={busy} options={[{ value: '', label: uiText('不盖章'), preserveLabel: true }, ...seals.map(seal => ({ value: seal.id, label: `${seal.name} · ${uiText(SEAL_KIND_LABEL[seal.kind])}`, preserveLabel: true }))]} onChange={e => setSealPick({ ...sealPick, sealId: e.target.value })} /></Field>
        {sealPick.sealId && <Field label={uiText('用印事由')} required><TextInput aria-label={uiText('用印事由')} disabled={busy} maxLength={200} value={sealPick.reason} onChange={e => setSealPick({ ...sealPick, reason: e.target.value })} /></Field>}
      </FormGrid>}
    </Dialog>
    {sealUnsaved.dialog}
    <Dialog open={editOpen} onClose={requestEditClose} title={uiText("编辑订单")} footer={<><Button onClick={requestEditClose} disabled={inFlight}>{uiText(pending || pendingCreate ? "关闭" : "取消")}</Button><Button variant="primary" loading={busy} disabled={busy||approvalPending} onClick={saveHeader}>{uiText("保存")}</Button></>}>
      {failure && <Banner tone="bad" title={uiText("保存失败")} preserveText>{uiText(failure)}</Banner>}<fieldset className="mist-form-lock" disabled={busy||approvalPending}><FormGrid><Field label={uiText("季节")}><OptionInput ariaLabel="季节" disabled={busy||approvalPending} options={seasonOptions(Number(businessDate(businessNow()).slice(0, 4)), state?.market?.seasons)} value={edit.season} onChange={season => setEdit(value => ({ ...value, season }))} /></Field><Field label={uiText("下单日期")}><TextInput aria-label={uiText("下单日期")} type="date" disabled={busy||approvalPending} value={edit.orderDate} onChange={event => setEdit(value => ({ ...value, orderDate: event.target.value }))} /></Field><Field label={uiText("交期")}><TextInput aria-label={uiText("交期")} type="date" disabled={busy||approvalPending} value={safeBusinessDate(edit.due)} onChange={event => setEdit(value => ({ ...value, due: event.target.value }))} /></Field><Field label={uiText("负责人")}><Select aria-label={uiText("负责人")} value={edit.ownerId} disabled={busy||approvalPending||!canChangeOwner} onChange={event => setEdit(value => ({ ...value, ownerId: event.target.value }))} options={memberSelectOptions(members, { current: { id: order.ownerId, name: order.owner } })} /></Field>{approved&&<Field label={uiText("实质变更原因")} full><TextArea disabled={busy||approvalPending} value={edit.reason} onChange={event=>setEdit(value=>({...value,reason:event.target.value}))}/></Field>}</FormGrid></fieldset>
    </Dialog>
    {editUnsaved.dialog}
    <Dialog open={!!selectedRound} onClose={()=>setReviewRoundId(null)} title={uiText("主单审批提交快照")}>{selectedRound&&<><KeyValue items={[{label:'合同',value:maskOrderText(selectedRound.snapshot.contract.poNumber||selectedRound.snapshot.contract.internalPurpose)},...(selectedRound.snapshot.contract.kind==='internal'?[{label:'接收团队 / 负责人',value:selectedRound.snapshot.contract.receiver}]:[]),...(selectedRound.snapshot.orderDate?[{label:'下单日期',value:selectedRound.snapshot.orderDate}]:[]),{label:'交期',value:orderDueSummary(selectedRound.snapshot,selectedRound.snapshot.lines)},...(selectedRound.snapshot.contract.kind==='internal'?[{label:'交接约定',value:maskOrderText(selectedRound.snapshot.contract.paymentNote)}]:replacement?[{label:'客户收款',value:uiText('无需收款')}]:[{label:'付款条件',value:(selectedRound.snapshot.contract.paymentMethod==='OTHER'?uiText('其他'):selectedRound.snapshot.contract.paymentMethod)+' · '+maskOrderText(selectedRound.snapshot.contract.paymentNote)},...(selectedRound.snapshot.contract.paymentMethod==='TT'?[{label:'出运前累计收款',value:selectedRound.snapshot.contract.preShipmentPercent==null?uiText('待核对'):selectedRound.snapshot.contract.preShipmentPercent+'%'}]:[])]),{label:'实际审批人',value:selectedRound.decidedName||selectedRound.decidedBy||uiText('待决定')},...selectedRound.snapshot.lines.map(line=>{const unitLabel=uiUnit(line.unit);return {label:maskOrderText(line.style)+' · '+maskOrderText(line.name),preserveLabel:true,value:`${line.qty}${unitLabel?` ${unitLabel}`:''} × ${line.price} ${selectedRound.snapshot.currency}${line.due?` · ${uiText('交期')} ${line.due}`:''}${line.note?` · ${maskOrderText(line.note)}`:''}${order.type==='garment'?` · ${garmentFulfillmentLabel(line)} · ${uiText('CMT 包含')}${isEn?': ':'：'}${cmtIncludedLabel(line)}`:''}`};})]}/>{selectedRound.snapshot.contract.confirmationFileIds.map(id=>{const file=state?.files.find(f=>f.id===id);return file?<div className="mist-file-row" key={id}><FileName file={file} label={maskOrderText(file.name)} formatName={maskOrderText} files={selectedRound.snapshot.contract.confirmationFileIds.map(x=>state?.files.find(f=>f.id===x))}/><Button variant="quiet" onClick={()=>void workspace.downloadFile({...file,name:maskOrderText(file.name)}).catch(error=>setFailure(error.message))}>{uiText("下载")}</Button></div>:null;})}{!!selectedRound.snapshot.contract.confirmationEmailIds?.length&&<div className="mist-section"><span className="mist-field-label">{uiText("已关联确认邮件")}</span><ConfirmationEmailList state={state} ids={selectedRound.snapshot.contract.confirmationEmailIds} onOpenEmail={canReadEmails?id=>{setReviewRoundId(null);go('emails',id);}:undefined}/></div>}</>}</Dialog>
    <OrderContractDialog key={`contract:${scope}`} order={order} open={contractOpen} submit={contractSubmit} onBusyChange={setContractBusy} onClose={()=>{setContractOpen(false);setContractSubmit(false);}}/>
    {isDomesticOrder(order)&&<DomesticInvoiceDialog open={domesticInvoiceOpen&&(canIssueDomesticInvoice||inFlight)} busy={busy} inFlight={inFlight} onClose={()=>{domesticInvoiceRevisionRef.current=undefined;setDomesticInvoiceOpen(false);}} state={state} initialOrderId={order.id} onSubmit={async command=>{const bound=scope,options=revisionOptions(domesticInvoiceRevisionRef.current);try{if(options)await run(command,options);else await run(command);}catch(problem){if(alive.current&&activeScope.current===bound&&isRevisionConflictError(problem)){const refreshed=readLiveRevision();if(refreshed!==undefined)domesticInvoiceRevisionRef.current=refreshed;}throw problem;}if(alive.current&&activeScope.current===bound){toast('国内含税发票已开具，待财务确认应收');domesticInvoiceRevisionRef.current=undefined;setDomesticInvoiceOpen(false);}}}/>}
    <OrderLineDialog key={`line:${scope}`} order={order} line={lines.find(line=>line.id===lineEditorId)||null} lines={lines} onClose={()=>setLineEditorId(null)}/>
  </div></MistPage></PageNavigationGuardContext.Provider>;
}
