import { LoadingRows } from '../../PageLoading';
import { isEnglishCatalogueLoaded, uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
/** Existing Track B command, immutable calculation records, and evidence-only order costs. */
import React from 'react';
import {Calculator, Download, ArrowLeft} from 'lucide-react';
import {Banner, Button, Card, CardHeader, DataTable, EmptyState, Facts, Field, FormGrid, KeyValue, MistPage, Mono, ObjectCell, PageHeader, Pagination, SearchField, Select, Tabs, TextArea, TextInput, Toolbar, useToast, type Column} from '../../../../../components/mist';
import { PageNavigationGuardContext, runPageNavigationGuards, type PageNavigationGuard } from '../../../../../components/mist/pageNavigation';
import {calculatePlatformPricing, isBomOrderTerminated, platformBusinessDate, roundHalfUpToCentsText, type PlatformPricing} from '../../../../../server/src/shared/mistPlatform';
import {applicablePricingParams, commissionDiffers, markupBelowStandard, pricingParamsText} from '../../../../../server/src/shared/mistPricingParams';
import {FX_DEVIATION_THRESHOLD, fxPeriodRateFor} from '../../../../../server/src/shared/mistFxRates';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { purchaseLineAmount } from '../../../../../server/src/shared/mistWorkspacePure';
import type {MarketQuotation, MarketQuoteLine} from '../../../../../server/src/shared/mistMarket';
import {useMistWorkspace} from '../../runtime/workspace';
import {useMistSession} from '../../runtime/auth';
import {useNav} from '../../nav';
import {useMarketQuotes} from '../../runtime/marketQuotes';
import {useRouteDraft, useRouteScope} from './useRouteDraft';
import {ActionBar, DetailBlock} from './pageKit';
import {downloadModuleCsv} from './ModuleWorkbench';
import {financeCurrencyTotals} from '../FinanceWorkspace';
import {QuoteMarginFloorPanel} from './QuoteMarginFloorPanel';
import {PricingParamsPanel} from './PricingParamsPanel';
import {FabricCostCalculatorPanel, FabricCostSnapshotDetailCard, FabricCostStandardsPanel} from './FabricCostingPanel';
import { FailureNotice } from '../../runtime/FailureNotice';
import { isQuotationWriteOutOfScope } from './QuotationsPage';
import { useUnsavedGuard } from './useUnsavedGuard';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { View } from '../../../../../types';

function safeHttpUrl(raw?:string):string|undefined{
 if(!raw)return undefined;
 const trimmed=raw.trim();
 if(!/^https?:\/\//i.test(trimmed))return undefined;
 try{
  const parsed=new URL(trimmed);
  return parsed.protocol==='http:'||parsed.protocol==='https:'?parsed.href:undefined;
 }catch{return undefined;}
}

const labels={purchaseCostCny:'采购成本 CNY（含 13% 增值税）',refundRate:'退税率 %（0–16）',exchangeRate:'汇率 CNY / USD',profitMargin:'成本加成率 %',commissionRate:'佣金率 %'};
const numericBounds:Record<keyof typeof labels,{min:string;max?:string}>={purchaseCostCny:{min:'0.0001'},refundRate:{min:'0',max:'16'},exchangeRate:{min:'0.0001'},profitMargin:{min:'0'},commissionRate:{min:'0',max:'100'}};
const blank=()=>({purchaseCostCny:'',refundRate:'',exchangeRate:'',profitMargin:'',commissionRate:'0',basis:'',orderId:'',deviationReason:'',source:'',currency:'USD',fabricCostSnapshotId:''});
const PRICING_CURRENCIES=['USD','EUR','GBP','JPY','HKD','AUD','CAD'];
const money=(n:number|undefined,currency='USD',digits=4)=>typeof n==='number'&&Number.isFinite(n)?`${n.toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits})} ${currency}`:uiText('已隐藏');
const quoteLineLabel=(q:MarketQuotation,line:MarketQuoteLine,index:number)=>{
 const unit=uiUnit(line.unit);
 return `${q.code} · ${ui`第 ${index+1} 行`} · ${line.style||line.name} · ${unit?`${line.qty} ${unit}`:line.qty}`;
};
/** 抓取时间是 UTC 时间戳，报价时间是北京时间；同屏显示前统一换算到北京时间，否则抓取看起来早于发布。 */
export const beijingMinute=(instant:string)=>{
 const ms=Date.parse(instant);
 if(!Number.isFinite(ms))return '—';
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(new Date(ms));
 const part=(type:string)=>parts.find(v=>v.type===type)?.value||'';
 return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
};
const businessDate=(instant:string)=>{if(/^\d{4}-\d{2}-\d{2}$/.test(instant))return instant;try{return Number.isFinite(Date.parse(instant))?platformBusinessDate(instant):instant.slice(0,10);}catch{return instant.slice(0,10);}};
function pricingOrigin(state:MistState|null,row:PlatformPricing){
 if(!state)return;
 if(row.quotationId){
  const q=state.market?.quotations.find(x=>x.id===row.quotationId),index=q?.lines.findIndex(x=>x.id===row.lineId)??-1;
  if(q&&index>=0)return{kind:'quote' as const,id:q.id,choice:`q:${q.id}:${row.lineId}`,label:quoteLineLabel(q,q.lines[index],index),customerId:q.customerId,customer:state.customers?.find(c=>c.id===q.customerId)?.name||''};
  return;
 }
 const order=state.orders.find(x=>x.id===row.orderId);
 if(order)return{kind:'order' as const,id:order.id,choice:'o:'+order.id,label:order.code,customerId:order.customerId,customer:order.customer};
}
export function validatePlatformPricingDraft(input:Record<string,string>){
  for(const [key,label] of [['purchaseCostCny','采购成本'],['refundRate','退税率'],['exchangeRate','汇率'],['profitMargin','成本加成率'],['commissionRate','佣金率']]){
    if(!input[key]?.trim())return '请填写'+label+'，零值请明确输入0';
    if(!/^\d+(?:\.\d{1,4})?$/.test(input[key].trim()))return label+'须为非负数字，最多四位小数，不使用科学计数法';
  }
  if(!input.orderId&&!input.source?.startsWith('q:'))return '请选择来源订单或报价条目';
  if(!input.basis?.trim())return '请填写汇率、税率和成本依据';
  try{calculatePlatformPricing({purchaseCostCny:Number(input.purchaseCostCny),refundRate:Number(input.refundRate),exchangeRate:Number(input.exchangeRate),profitMargin:Number(input.profitMargin),commissionRate:Number(input.commissionRate)});return '';}catch(e){return e instanceof Error?e.message:'定价参数无效';}
}
export function pricingOrderEvidence(state:MistState|null){
  const orders=state?.orders||[];
  if(!orders.length)return [];
  const approvedByOrder=new Map<string,MistState['fulfillment']['purchases']>();
  for(const p of state?.fulfillment.purchases||[]){
    if(p.state!=='approved')continue;
    const list=approvedByOrder.get(p.orderId);
    if(list)list.push(p);else approvedByOrder.set(p.orderId,[p]);
  }
  const pricingByOrder=new Map<string,PlatformPricing[]>();
  for(const r of state?.platform.pricing||[]){
    const list=pricingByOrder.get(r.orderId);
    if(list)list.push(r);else pricingByOrder.set(r.orderId,[r]);
  }
  return orders.map(order=>{
    const contracts=approvedByOrder.get(order.id)||[];
    const commitmentMasked=contracts.some(p=>Boolean((p as {priceMasked?:boolean}).priceMasked));
    let commitmentError=false;
    const rows:Array<{currency:string;amount:number}>=[];
    if(!commitmentMasked){
      for(const p of contracts){
        try{
          rows.push({currency:p.currency,amount:purchaseLineAmount(p.quantity,p.price)});
        }catch{
          commitmentError=true;
        }
      }
    }
    return{...order,contracts,commitmentMasked,commitmentError,commitments:commitmentMasked||commitmentError?[]:financeCurrencyTotals(rows),calculations:pricingByOrder.get(order.id)||[]};
  });
}
const EMPTY_EVIDENCE:ReturnType<typeof pricingOrderEvidence>=[];
const draftOf=(r:PlatformPricing)=>({purchaseCostCny:r.purchaseCostCny===undefined?'':String(r.purchaseCostCny),refundRate:r.refundRate===undefined?'':String(r.refundRate),exchangeRate:r.exchangeRate===undefined?'':String(r.exchangeRate),profitMargin:r.profitMargin===undefined?'':String(r.profitMargin),commissionRate:r.commissionRate===undefined?'':String(r.commissionRate),basis:r.basis,orderId:r.orderId,deviationReason:'',source:r.quotationId?`q:${r.quotationId}:${r.lineId}`:r.orderId?`o:${r.orderId}`:'',currency:r.currency||'USD',fabricCostSnapshotId:r.fabricCostSnapshotId||''});
type Tab='calculator'|'fabric-cost'|'fabric-standards'|'snapshots'|'orders'|'params'|'floors';
const tabOf=(section?:string):Tab=>section==='fabric-cost'||section==='fabric-standards'||section==='snapshots'||section==='orders'||section==='params'||section==='floors'?section:'calculator';
const EMPTY_INPUT_JSON=JSON.stringify(blank());
const validRevision=(revision:unknown):number|undefined=>typeof revision==='number'&&Number.isSafeInteger(revision)&&revision>=0?revision:undefined;
/** Quote-line trials not yet written back; writing the price resets the quotation's approval like costing does. */
type WritableOrderRef = {
 id:string;
 customerId?:string;
 ownerId?:string;
 sourceQuotationId?:string;
 sourceDevId?:string;
 replacementSource?:{sourceOrderId?:string}|null;
};
export function isOrderWritableInScope(
 order:WritableOrderRef|undefined,
 state:MistState|null|undefined,
 access:{manageableCustomerIds?:string[];teamViews?:Record<string,Array<{kind:string;id:string}>>}|null|undefined,
 meId:string,
):boolean{
 if(!state||!Array.isArray(access?.manageableCustomerIds))return true;
 if(!order)return false;
 const manageableIds=access.manageableCustomerIds;
 const inTeamViews=(kind:string,id?:string)=>Boolean(id&&Object.values(access.teamViews??{}).some(refs=>refs?.some(r=>r.kind===kind&&r.id===id)));
 const collabOpps=(state.crm?.opportunities??[]).filter(o=>(Boolean(meId)&&o.ownerId===meId)||inTeamViews('opportunity',o.id));
 const isDevWritable=(devId?:string)=>{
  if(!devId)return false;
  const dev=state.devs?.find(d=>d.id===devId);
  return Boolean((dev?.customerId&&manageableIds.includes(dev.customerId))||(meId&&dev?.ownerId===meId)||inTeamViews('development',devId)||collabOpps.some(o=>o.devIds?.includes(devId)));
 };
 const isQuoteWritable=(qid?:string)=>{
  if(!qid)return false;
  const srcQ=state.market?.quotations?.find(q=>q.id===qid);
  return Boolean(srcQ&&!isQuotationWriteOutOfScope(srcQ,state,access,meId));
 };
 const checkOrder=(target:WritableOrderRef|undefined,visited:Set<string>):boolean=>{
  if(!target||visited.has(target.id))return false;
  visited.add(target.id);
  if(target.customerId&&manageableIds.includes(target.customerId))return true;
  if(meId&&target.ownerId===meId)return true;
  if(inTeamViews('order',target.id))return true;
  if(collabOpps.some(o=>o.orderIds?.includes(target.id)))return true;
  if(isDevWritable(target.sourceDevId))return true;
  if(isQuoteWritable(target.sourceQuotationId))return true;
  if((state.orderLines??[]).some(rawLine=>{const l=rawLine as typeof rawLine&{sourceDevId?:string;sourceProductId?:string;sourceQuotationId?:string};return l.orderId===target.id&&((Boolean(l.sourceDevId)&&!l.sourceProductId&&isDevWritable(l.sourceDevId))||(Boolean(l.sourceQuotationId)&&isQuoteWritable(l.sourceQuotationId)));}))return true;
  if((state.market?.quotations??[]).some(q=>q.convertedOrderId===target.id&&!isQuotationWriteOutOfScope(q,state,access,meId)))return true;
  const srcOrderId=target.replacementSource?.sourceOrderId;
  if(srcOrderId){
   const srcOrder=state.orders?.find(o=>o.id===srcOrderId);
   if(checkOrder(srcOrder,visited))return true;
  }
  return false;
 };
 return checkOrder(order,new Set<string>());
}

function PricingApplyCard({rows,canWrite,disabled}:{rows:PlatformPricing[];canWrite:boolean;disabled:boolean}){
 useInterfaceLanguage();
 const w=useMistWorkspace(),session=useMistSession(),toast=useToast(),[error,setError]=React.useState(''),[note,setNote]=React.useState(''),[picked,setPicked]=React.useState(''),[busy,setBusy]=React.useState(false);
 const wRef=React.useRef(w);wRef.current=w;
 const readApplyLiveRev=()=>{const g=validRevision(wRef.current.getLiveRevision?.()),p=validRevision(wRef.current.workspace?.revision);return g!==undefined&&p!==undefined?Math.max(g,p):(g??p);};
 const meId=session.user?.id||'';
 const workspaceKey=`${session.sessionKey||''}:${session.user?.id||''}:${w.workspace?.id||''}`,activeKeyRef=React.useRef(workspaceKey),scopeEpochRef=React.useRef(0),mountedRef=React.useRef(true),lockRef=React.useRef<symbol|null>(null),pickedRevisionRef=React.useRef<number|undefined>(undefined);
 React.useEffect(()=>{mountedRef.current=true;return()=>{mountedRef.current=false;scopeEpochRef.current+=1;};},[]);
 React.useLayoutEffect(()=>{activeKeyRef.current=workspaceKey;scopeEpochRef.current+=1;lockRef.current=null;pickedRevisionRef.current=undefined;setBusy(false);setPicked('');setNote('');setError('');},[workspaceKey]);
 const canReadCustomersApply=session.hasPermission('relations:read'),canReadSuppliersApply=session.hasPermission('suppliers:read');
 const applyHiddenNames=React.useMemo(()=>w.state?collectHiddenTextTokens(w.state,{canReadCustomers:canReadCustomersApply,canReadSuppliers:canReadSuppliersApply},hiddenSideContactData(w.state,canReadCustomersApply,canReadSuppliersApply).hiddenTerms):[],[w.state,canReadCustomersApply,canReadSuppliersApply]);
 const maskApplyText=React.useCallback((raw?:string|null)=>raw&&applyHiddenNames.length?replaceHiddenCounterpartyNames(raw,applyHiddenNames):(raw||''),[applyHiddenNames]);
 const quotes=w.state?.market.quotations||[],open=rows.filter(r=>r.quotationId&&!r.appliedAt&&(!r.orderId||!w.state||isOrderWritableInScope(w.state.orders.find(o=>o.id===r.orderId),w.state,w.workspace?.access,meId))&&typeof r.finalUnitPrice==='number'&&Number.isFinite(r.finalUnitPrice)&&(()=>{try{const rounded=roundHalfUpToCentsText(r.finalUnitPrice);return rounded!=='0.00'&&!rounded.startsWith('-');}catch{return false;}})()&&quotes.some(q=>q.id===r.quotationId&&(!w.state||!isQuotationWriteOutOfScope(q,w.state,w.workspace?.access,meId))&&q.status==='Draft'&&q.approval?.status!=='pending'&&!q.convertedOrderId&&(r.currency||'USD')===q.currency&&q.lines.some(l=>l.id===r.lineId&&(!r.unit||r.unit===(l.unit||'').trim()))));
 const pickedRow=open.find(r=>r.id===picked);
 React.useEffect(()=>{if(picked&&!pickedRow){pickedRevisionRef.current=undefined;setPicked('');}},[picked,pickedRow]);
 if(!open.length)return null;
 const label=(r:PlatformPricing)=>{const source=pricingOrigin(w.state,r);return `${maskApplyText(source?.label)||uiText('来源不可见')} · ${money(r.finalUnitPrice,r.currency||'USD',2)}`;};
 const pickedFabricSnapshot=pickedRow?.fabricCostSnapshotId?(w.state?.platform.fabricCostSnapshots||[]).find(s=>s.id===pickedRow.fabricCostSnapshotId):undefined;
 const apply=()=>{
  if(lockRef.current||busy||disabled||!canWrite||!pickedRow||!note.trim())return;
  const liveState=wRef.current.state;
  if(!liveState){setError('报价资料不可用，请刷新核对');return;}
  const liveRow=(liveState.platform.pricing||[]).find(r=>r.id===pickedRow.id);
  if(!liveRow||liveRow.appliedAt){setError('该试算记录已带回报价或不存在，请重新选择');return;}
  if(liveRow.orderId&&!isOrderWritableInScope(liveState.orders.find(o=>o.id===liveRow.orderId),liveState,wRef.current.workspace?.access,meId)){
   setError('目标订单不在当前可操作范围内，不能写入');return;
  }
  const liveQuote=(liveState.market.quotations||[]).find(q=>q.id===liveRow.quotationId);
  if(!liveQuote||liveQuote.status!=='Draft'||liveQuote.approval?.status==='pending'||liveQuote.convertedOrderId||isQuotationWriteOutOfScope(liveQuote,liveState,wRef.current.workspace?.access,meId)||(liveRow.currency||'USD')!==liveQuote.currency||!liveQuote.lines.some(l=>l.id===liveRow.lineId&&(!liveRow.unit||liveRow.unit===(l.unit||'').trim()))){
   setError('目标报价已提交审批、转单或状态变更，不能写入');return;
  }
  const token=Symbol('pricing-apply'),bound=workspaceKey,boundEpoch=scopeEpochRef.current;
  const isCurrent=()=>mountedRef.current&&activeKeyRef.current===bound&&scopeEpochRef.current===boundEpoch;
  const command={type:'platform.pricing.apply' as const,payload:{id:pickedRow.id,note:note.trim()}};
  const liveNow=readApplyLiveRev();
  const rev=validRevision(pickedRevisionRef.current??liveNow);
  lockRef.current=token;setBusy(true);setError('');
  void (rev!==undefined?wRef.current.run(command,{expectedRevision:rev}):wRef.current.run(command)).then(()=>{
   if(!isCurrent())return;
   pickedRevisionRef.current=undefined;toast('已写入报价单价');setPicked('');setNote('');setError('');
  }).catch(e=>{
   if(!isCurrent())return;
   const errObj=e as {status?:unknown;statusCode?:unknown;code?:unknown}|null;
   if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){
    const refreshed=readApplyLiveRev();
    if(refreshed!==undefined)pickedRevisionRef.current=refreshed;
   }
   setError(e instanceof Error?e.message:'写入失败');
  }).finally(()=>{
   if(lockRef.current===token){lockRef.current=null;if(isCurrent())setBusy(false);}
  });
 };
 return <Card><CardHeader title={uiText('带回报价')}/><div className="mist-card-body mist-col">
  {error&&<FailureNotice title={'未能写入'} detail={error} />}
  {pickedFabricSnapshot?.result.needsManualReview&&<Banner tone="warn" title={`${ui`已关联面料核价 ${pickedFabricSnapshot.code}`} · ${uiText('需人工复核')}`}><span>{pickedFabricSnapshot.result.reviewReasons.map(reason=>maskApplyText(reason)).join('；')}</span></Banner>}
  <FormGrid><Field label={uiText('试算记录')} required><Select aria-label={uiText('待带回的试算')} value={picked} disabled={disabled||busy||!canWrite} options={[{value:'',label:'请选择'},...open.map(r=>({value:r.id,label:label(r),preserveLabel:true}))]} onChange={e=>{const next=e.target.value;pickedRevisionRef.current=next?readApplyLiveRev():undefined;setPicked(next);}}/></Field><Field label={uiText('写入说明')} required><TextInput aria-label={uiText('写入说明')} value={note} disabled={disabled||busy||!canWrite} onChange={e=>setNote(e.target.value)}/></Field></FormGrid>
  <div className="mist-row"><span className="mist-note">{uiText('写入后报价需重新审批')}</span><span className="mist-spacer"/><Button variant="primary" data-ai-sensitive="true" loading={busy} disabled={disabled||busy||!canWrite||!pickedRow||!note.trim()} onClick={apply}>{uiText('写入报价')}</Button></div>
 </div></Card>;
}
/** Today's platform reference: Bank of China settlement (现汇买入) rates and domestic spot material prices, each with source and time. */
function MarketReferenceCard(){
 const m=useMarketQuotes();if(!m)return null;
 return <Card><CardHeader title={uiText('市场参考')} tools={<span className="mist-note">{uiText('抓取 ')}{beijingMinute(m.fetchedAt)}</span>}/><div className="mist-card-body mist-col">
  <DataTable ariaLabel={uiText('中行结汇价')} rows={m.fx} rowKey={q=>q.currency} density="comfy" columns={[{key:'c',header:'币种',render:q=>q.currency},{key:'b',header:'中行现汇买入（结汇）',align:'right',render:q=>q.settlementBuy},{key:'r',header:'中行折算价（对照）',align:'right',render:q=>q.centralReference??'—'},{key:'t',header:'发布时间',render:q=>beijingMinute(q.publishedAt)}]}/>
  {m.materials.length>0&&<DataTable ariaLabel={uiText('原料现货价')} rows={m.materials} rowKey={q=>q.key} density="comfy" columns={[{key:'n',header:'原料',preserveCell:true,render:q=>`${q.name} ${q.spec}`},{key:'m',header:'市场',preserveCell:true,render:q=>q.market},{key:'p',header:'现货成交价',align:'right',render:q=>`${q.price.toLocaleString('en-US')} ${q.unit}`},{key:'d',header:'日期',render:q=>q.date},{key:'s',header:'来源',render:q=>{const href=safeHttpUrl(q.url);return href?<a href={href} target="_blank" rel="noopener noreferrer">{uiText('查看')}</a>:<span>—</span>;}}]}/>}
  {m.missing.length>0&&<span className="mist-note">{uiText('未取到：')}{m.missing.join('、')}</span>}
 </div></Card>;
}
const PAGE_SIZE=20;
const EMPTY_ORDERS:MistState['orders']=[];
const EMPTY_PRICING:PlatformPricing[]=[];
export function PricingPage(){
 const locale=useInterfaceLanguage();
 const englishReady=isEnglishCatalogueLoaded();
 const w=useMistWorkspace(),session=useMistSession(),{route,go}=useNav(),scope=useRouteScope(),toast=useToast();
 const [tab,setTab]=React.useState<Tab>(route.id?'snapshots':tabOf(route.section)),[input,setInput]=React.useState(blank),[savedInputSnapshot,setSavedInputSnapshot]=React.useState<string|null>(null),[error,setError]=useRouteDraft(''),[busy,setBusy]=useRouteDraft(false),[query,setQuery]=React.useState(''),[orderFilter,setOrderFilter]=React.useState('all'),[selected,setSelected]=React.useState(route.id||''),[orderQuery,setOrderQuery]=React.useState(''),[evidenceOrder,setEvidenceOrder]=React.useState('all');
 const canWrite=session.hasPermission('pricing:write'),canSeeCost=session.hasPermission('reports:admin');
 const profitDenied=!session.hasPermission('sensitive:profit'),costDenied=!(session.hasPermission('sensitive:cost')||session.hasPermission('pricing:admin'));
 const rowSensitiveMasked=(r:PlatformPricing)=>Boolean(r.costMasked||r.profitMasked||costDenied||profitDenied);
 const canOpenView=(view:View)=>!session.canAccessView||session.canAccessView(view);
 const canOpenOrders=canOpenView(View.Orders),canOpenQuotations=canOpenView(View.Quotations),canOpenReports=canOpenView(View.Reports);
 const inputSnapshot=React.useMemo(()=>JSON.stringify(input),[input]);
 const calcDirty=canWrite&&!w.pending&&!w.pendingCreate&&tab==='calculator'&&inputSnapshot!==EMPTY_INPUT_JSON&&inputSnapshot!==savedInputSnapshot;
 const calcUnsaved=useUnsavedGuard({dirty:calcDirty});
 const tabRef=React.useRef(tab);tabRef.current=tab;
 const calcDirtyRef=React.useRef(calcDirty);calcDirtyRef.current=calcDirty;
 const wRef=React.useRef(w);wRef.current=w;
 const liveRevisionNow=()=>{const g=validRevision(wRef.current.getLiveRevision?.()),p=validRevision(wRef.current.workspace?.revision);return g!==undefined&&p!==undefined?Math.max(g,p):(g??p);};
 const draftRevisionRef=React.useRef<number|undefined>(undefined);
 const captureDraftRevision=()=>{if(draftRevisionRef.current===undefined)draftRevisionRef.current=liveRevisionNow();};
 const updateInput=(next:ReturnType<typeof blank>|((prev:ReturnType<typeof blank>)=>ReturnType<typeof blank>))=>{captureDraftRevision();setInput(next);};
 const workspaceKey=`${session.sessionKey||''}:${session.user?.id||''}:${w.workspace?.id||''}`,activeKey=React.useRef(workspaceKey),lock=React.useRef<symbol|null>(null);activeKey.current=workspaceKey;
 const routeKey=`${route.id||''}\0${route.section||''}`;
 const lastRouteKeyRef=React.useRef(routeKey);
 const pendingRouteRef=React.useRef<string|null>(null);
 React.useEffect(()=>{lock.current=null;draftRevisionRef.current=undefined;pendingRouteRef.current=null;setInput(blank());setSavedInputSnapshot(null);setBusy(false);setError('');setQuery('');setOrderFilter('all');setOrderQuery('');setEvidenceOrder('all');setSelected(route.id||'');},[workspaceKey]);
 React.useEffect(()=>{
  if(lastRouteKeyRef.current===routeKey)return;
  const nextTab:Tab=route.id?'snapshots':tabOf(route.section),nextSelected=route.id||'';
  if(tabRef.current==='calculator'&&nextTab!=='calculator'&&calcDirtyRef.current){
   if(pendingRouteRef.current===routeKey)return;
   pendingRouteRef.current=routeKey;
   calcUnsaved.guard(
    ()=>{lastRouteKeyRef.current=routeKey;pendingRouteRef.current=null;draftRevisionRef.current=undefined;setInput(blank());setSavedInputSnapshot(null);setTab(nextTab);setSelected(nextSelected);},
    ()=>{pendingRouteRef.current=null;go('pricing',undefined,{section:'calculator'},{replace:true});},
   );
   return;
  }
  lastRouteKeyRef.current=routeKey;
  pendingRouteRef.current=null;
  if(tabRef.current==='calculator'&&nextTab!=='calculator'){draftRevisionRef.current=undefined;setInput(blank());setSavedInputSnapshot(null);}
  setTab(nextTab);setSelected(nextSelected);
 },[route.id,route.section,routeKey]);
 const canReadCustomers=session.hasPermission('relations:read');
 const canReadSuppliers=session.hasPermission('suppliers:read');
 const pricingHiddenNames=React.useMemo(()=>w.state?collectHiddenTextTokens(w.state,{canReadCustomers,canReadSuppliers},hiddenSideContactData(w.state,canReadCustomers,canReadSuppliers).hiddenTerms):[],[w.state,canReadCustomers,canReadSuppliers]);
 const maskPricingText=React.useCallback((raw?:string|null)=>raw&&pricingHiddenNames.length?replaceHiddenCounterpartyNames(raw,pricingHiddenNames):(raw||''),[pricingHiddenNames]);
 const stripPricingSearch=React.useCallback((raw?:string|null)=>stripHiddenCounterpartyNames(raw,pricingHiddenNames,{stripPlaceholders:!canReadCustomers||!canReadSuppliers}),[pricingHiddenNames,canReadCustomers,canReadSuppliers]);
 const displayCustomer=(raw?:string)=>(canReadCustomers?(raw||''):(raw?uiText('已隐藏'):''));
 const orders=w.state?.orders??EMPTY_ORDERS,rows=w.state?.platform.pricing??EMPTY_PRICING;
 const {orderById,origins}=React.useMemo(()=>{
  const ordMap=new Map<string,MistState['orders'][number]>();
  for(const o of w.state?.orders||[])if(!ordMap.has(o.id))ordMap.set(o.id,o);
  const quoteMap=new Map<string,MarketQuotation>();
  for(const q of w.state?.market?.quotations||[])if(!quoteMap.has(q.id))quoteMap.set(q.id,q);
  const customerMap=new Map<string,MistState['customers'][number]>();
  for(const c of w.state?.customers||[])if(!customerMap.has(c.id))customerMap.set(c.id,c);
  const originMap=new Map<string,(NonNullable<ReturnType<typeof pricingOrigin>>&{searchLabel?:string;searchCustomer?:string})|undefined>();
  for(const r of w.state?.platform.pricing||[]){
   if(r.quotationId){
    const q=quoteMap.get(r.quotationId),index=q?.lines.findIndex(x=>x.id===r.lineId)??-1;
    const rawCustomer=q?(customerMap.get(q.customerId)?.name||''):'';
    const rawLabel=q&&index>=0?quoteLineLabel(q,q.lines[index],index):'';
    originMap.set(r.id,q&&index>=0?{kind:'quote' as const,id:q.id,choice:`q:${q.id}:${r.lineId}`,label:maskPricingText(rawLabel),searchLabel:stripPricingSearch(rawLabel),customerId:q.customerId,customer:canReadCustomers?rawCustomer:(rawCustomer?uiText('已隐藏'):''),searchCustomer:canReadCustomers?stripPricingSearch(rawCustomer):''}:undefined);
   }else{
    const ord=ordMap.get(r.orderId);
    originMap.set(r.id,ord?{kind:'order' as const,id:ord.id,choice:'o:'+ord.id,label:ord.code,searchLabel:ord.code,customerId:ord.customerId,customer:canReadCustomers?ord.customer:(ord.customer?uiText('已隐藏'):''),searchCustomer:canReadCustomers?stripPricingSearch(ord.customer):''}:undefined);
   }
  }
  return{orderById:ordMap,origins:originMap};
 },[w.state,w.state?.orders,w.state?.orders.length,w.state?.platform.pricing,w.state?.platform.pricing.length,w.state?.market?.quotations,w.state?.market?.quotations.length,w.state?.customers,w.state?.customers.length,locale,englishReady,canReadCustomers,maskPricingText,stripPricingSearch]);
 const needle=query.trim().toLowerCase();
 const shown=React.useMemo(()=>rows.filter(r=>{const source=origins.get(r.id);return (orderFilter==='all'||r.orderId===orderFilter)&&(!route.customerId||source?.customerId===route.customerId)&&
  (!needle||`${r.id} ${source?.searchLabel||''} ${source?.searchCustomer||''} ${rowSensitiveMasked(r)?'':stripPricingSearch(r.basis)} ${r.createdAt} ${businessDate(r.createdAt)}`.toLowerCase().includes(needle));}),[rows,origins,orderFilter,route.customerId,needle,costDenied,profitDenied,stripPricingSearch]);
 const scopeKey=`${session.sessionKey??session.user?.id??''}\0${w.workspace?.id??''}`;
 const [snapshotPage,setSnapshotPage]=React.useState(1);
 const snapshotPages=Math.max(1,Math.ceil(shown.length/PAGE_SIZE));
 const snapshotPageFilterKey=JSON.stringify([scopeKey,route.customerId||'',query,orderFilter]);
 const prevSnapshotKeyRef=React.useRef(snapshotPageFilterKey);
 const currentSnapshotPage=prevSnapshotKeyRef.current!==snapshotPageFilterKey?1:Math.min(snapshotPage,snapshotPages);
 React.useEffect(()=>{
  if(prevSnapshotKeyRef.current!==snapshotPageFilterKey){prevSnapshotKeyRef.current=snapshotPageFilterKey;setSnapshotPage(1);}
  else if(snapshotPage>snapshotPages){setSnapshotPage(snapshotPages);}
 },[snapshotPageFilterKey,snapshotPage,snapshotPages]);
 const pagedShown=shown.slice((currentSnapshotPage-1)*PAGE_SIZE,currentSnapshotPage*PAGE_SIZE);
 const current=rows.find(r=>r.id===selected),currentOrigin=current?origins.get(current.id):undefined,rawOrder=input.orderId?orderById.get(input.orderId):undefined,order=rawOrder&&!isBomOrderTerminated(rawOrder)?rawOrder:undefined;
 const currentCurrency=current?.currency||'USD';
 const market=useMarketQuotes(),bocFx=market?.fx.find(q=>q.currency===input.currency);
 // 市场参考只作对照：试算汇率偏离中行现汇买入价超过阈值时提示，由业务员决定是否改用参考价或写明依据。
 const rateDeviation=React.useMemo(()=>{
  const typed=Number(input.exchangeRate);
  if(!input.exchangeRate.trim()||!(typed>0)||!bocFx||!(bocFx.settlementBuy>0))return null;
  const deviation=(typed-bocFx.settlementBuy)/bocFx.settlementBuy;
  return Math.abs(deviation)>FX_DEVIATION_THRESHOLD?{typed,reference:bocFx.settlementBuy,publishedAt:bocFx.publishedAt,deviation}:null;
 },[input.exchangeRate,bocFx]);
 const meId=session.user?.id||'';
 const quotes=React.useMemo(()=>(w.state?.market.quotations||[]).filter(q=>q.status==='Draft'&&q.approval?.status!=='pending'&&!q.convertedOrderId&&q.currency!=='CNY'&&(!w.state||!isQuotationWriteOutOfScope(q,w.state,w.workspace?.access,meId))),[w.state,w.state?.market.quotations,w.state?.market.quotations.length,w.workspace?.access,meId]);
 const quoteSource=input.source.startsWith('q:')?(()=>{const [,qid,lid]=input.source.split(':'),q=quotes.find(x=>x.id===qid),line=q?.lines.find(l=>l.id===lid);return q&&line?{q,line}:undefined;})():undefined;
 const sourceOptions=React.useMemo(()=>[{value:'',label:'选择来源'},...orders.filter(o=>!isBomOrderTerminated(o)&&isOrderWritableInScope(o,w.state,w.workspace?.access,meId)).map(o=>({value:'o:'+o.id,label:`${uiText('订单')} ${o.code}${canReadCustomers&&o.customer?` · ${o.customer}`:''}`,preserveLabel:true})),...quotes.flatMap(q=>q.lines.map((l,index)=>({value:`q:${q.id}:${l.id}`,label:`${uiText('报价')} ${maskPricingText(quoteLineLabel(q,l,index))} · ${q.currency}`,preserveLabel:true})))],[orders,orders.length,quotes,w.state,w.workspace?.access,meId,locale,englishReady,canReadCustomers,maskPricingText]);
 const sourceOptionValues=React.useMemo(()=>new Set(sourceOptions.map(o=>o.value).filter(Boolean)),[sourceOptions]);
 const family=order?.type||(quoteSource?.line.family==='fabric'?'fabric':quoteSource?'garment':undefined);
 const disabled=busy||w.loading||w.saving||!!w.pending||!!w.pendingCreate;
 const today=platformBusinessDate(businessNow()),paramRows=w.state?.platform.pricingParams||[],rawStandard=family?applicablePricingParams(paramRows,family,today):undefined,standard=rawStandard&&profitDenied&&!rawStandard.profitMasked?{...rawStandard,profitMasked:true,profitMargin:undefined}:rawStandard,monthFx=w.state?fxPeriodRateFor(w.state,input.currency,today.slice(0,7)):undefined;
 const maskedStandard=Boolean(standard?.profitMasked);
 const formatStandardParamsText=(p:Parameters<typeof pricingParamsText>[0],hideSensitive:boolean)=>hideSensitive?`${p.family==='fabric'?'面料':'成衣'}标准参数 V${p.version}（${p.effectiveFrom} 起生效）`:pricingParamsText(p);
 const below=!!standard&&!maskedStandard&&/^\d+(?:\.\d{1,4})?$/.test(input.profitMargin.trim())&&markupBelowStandard(Number(input.profitMargin),standard);
 const chooseSource=(value:string)=>{const orderId=value.startsWith('o:')?value.slice(2):'',next=orderId?orderById.get(orderId):undefined,q=value.startsWith('q:')?quotes.find(x=>x.id===value.split(':')[1]):undefined,line=q?.lines.find(l=>l.id===value.split(':')[2]),fam=next?.type||(line?(line.family==='fabric'?'fabric':'garment'):undefined),rawStd=fam?applicablePricingParams(paramRows,fam,today):undefined,std=rawStd&&profitDenied&&!rawStd.profitMasked?{...rawStd,profitMasked:true,profitMargin:undefined}:rawStd,currency=q?.currency||(next&&next.currency!=='CNY'?next.currency:input.currency),switchedSource=Boolean(input.source&&input.source!==value);updateInput({...input,source:value,orderId,currency,exchangeRate:currency===input.currency?input.exchangeRate:'',...(switchedSource?{fabricCostSnapshotId:''}:{}),...(!input.profitMargin.trim()&&std&&!std.profitMasked&&typeof std.profitMargin==='number'?{profitMargin:String(std.profitMargin),commissionRate:String(std.commissionRate)}:std&&!std.profitMasked&&!profitDenied&&!input.commissionRate.trim()?{commissionRate:String(std.commissionRate)}:{})});};
 let result:ReturnType<typeof calculatePlatformPricing>|null=null,previewProblem='';
 const numericKeys=Object.keys(labels) as Array<keyof typeof labels>;
 if(numericKeys.every(k=>input[k].trim())){const numericProblem=validatePlatformPricingDraft({...input,orderId:input.orderId||'preview',basis:input.basis||'preview'});if(numericProblem)previewProblem=numericProblem;else try{result=calculatePlatformPricing({purchaseCostCny:Number(input.purchaseCostCny),refundRate:Number(input.refundRate),exchangeRate:Number(input.exchangeRate),profitMargin:Number(input.profitMargin),commissionRate:Number(input.commissionRate)});}catch(e){previewProblem=e instanceof Error?e.message:'参数无效';}}
 const parentRegisterGuard=React.useContext(PageNavigationGuardContext);
 const childGuardsRef=React.useRef<PageNavigationGuard[]>([]);
 const registerChildGuard=React.useCallback((guard:PageNavigationGuard)=>{
  childGuardsRef.current.push(guard);
  const unregisterParent=parentRegisterGuard?.(guard);
  return()=>{
   childGuardsRef.current=childGuardsRef.current.filter(g=>g!==guard);
   unregisterParent?.();
  };
 },[parentRegisterGuard]);
 const guardChildLeave=React.useCallback((proceed:()=>void)=>{
  runPageNavigationGuards(childGuardsRef.current,proceed);
 },[]);
 const navigate=(next:Tab)=>{
  if(next===tab)return;
  const proceed=()=>{if(tab==='calculator'&&next!=='calculator'){draftRevisionRef.current=undefined;setInput(blank());setSavedInputSnapshot(null);}setTab(next);setSelected('');go('pricing',undefined,{section:next});};
  if(tab==='calculator'&&next!=='calculator'){calcUnsaved.guard(proceed);return;}
  guardChildLeave(proceed);
 };
 const save=async()=>{
  if(disabled||lock.current||!canWrite)return;const problem=validatePlatformPricingDraft(input);if(problem){setError(problem);return;}if((!order&&!quoteSource)||(input.source&&!sourceOptionValues.has(input.source))){setError('准确来源不可见，请重新选择');return;}if(below&&!input.deviationReason.trim()){setError(ui`成本加成率低于${uiText(pricingParamsText(standard!))}，请填写偏离理由`);return;}
  const liveState=wRef.current.state;
  if(!liveState){setError('定价资料不可用，请刷新核对');return;}
  if(input.source.startsWith('q:')){
   const [,qid,lid]=input.source.split(':');
   const liveQ=(liveState.market.quotations||[]).find(q=>q.id===qid);
   if(!liveQ||liveQ.status!=='Draft'||liveQ.approval?.status==='pending'||liveQ.convertedOrderId||liveQ.currency==='CNY'||isQuotationWriteOutOfScope(liveQ,liveState,wRef.current.workspace?.access,meId)||!liveQ.lines.some(l=>l.id===lid)){
    setError('目标报价已变更、提交审批或不可试算，请重新选择');return;
   }
  }else if(input.orderId){
   const liveOrder=(liveState.orders||[]).find(o=>o.id===input.orderId);
   if(!liveOrder||isBomOrderTerminated(liveOrder)||!isOrderWritableInScope(liveOrder,liveState,wRef.current.workspace?.access,meId)){
    setError('目标订单已终止或不在可操作范围，请重新选择');return;
   }
  }
  const token=Symbol('pricing'),bound=workspaceKey,savedSnap=inputSnapshot,rev=validRevision(draftRevisionRef.current??liveRevisionNow());
  const command={type:'platform.pricing.save' as const,payload:{...(input.source.startsWith('q:')?{quotationId:input.source.split(':')[1],lineId:input.source.split(':')[2]}:{orderId:input.orderId}),currency:input.currency,basis:input.basis,purchaseCostCny:Number(input.purchaseCostCny),refundRate:Number(input.refundRate),exchangeRate:Number(input.exchangeRate),profitMargin:Number(input.profitMargin),commissionRate:Number(input.commissionRate),...((below||maskedStandard)&&input.deviationReason.trim()?{deviationReason:input.deviationReason.trim()}:{}),...(input.fabricCostSnapshotId?{fabricCostSnapshotId:input.fabricCostSnapshotId}:{})}};
  lock.current=token;setBusy(true);setError('');calcUnsaved.release();
  try{const receipt=await (rev!==undefined?wRef.current.run(command,{expectedRevision:rev}):wRef.current.run(command));if(!scope.isCurrent()||activeKey.current!==bound)return;if(typeof receipt.result.id!=='string'||!receipt.result.id)throw new Error('回执未包含准确记录编号，请核对原请求，不能报告保存成功');draftRevisionRef.current=undefined;setSavedInputSnapshot(savedSnap);toast('计算与依据已保存；原有记录未改写');}
  catch(e){if(scope.isCurrent()&&activeKey.current===bound){const errObj=e as {status?:unknown;statusCode?:unknown;code?:unknown}|null;if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){const refreshed=liveRevisionNow();if(refreshed!==undefined)draftRevisionRef.current=refreshed;}calcUnsaved.restore();setError(e instanceof Error?e.message:'保存失败');}}finally{if(lock.current===token){lock.current=null;if(scope.isCurrent()&&activeKey.current===bound)setBusy(false);}}
 };
 const recover=async()=>{if(busy||wRef.current.loading||wRef.current.saving||lock.current)return;const token=Symbol('recover'),bound=workspaceKey;lock.current=token;setBusy(true);setError('');try{const recovered=await wRef.current.recover();if(!recovered)throw new Error('原请求仍待核对，请保留输入');if(scope.isCurrent()&&activeKey.current===bound)toast('原请求结果已核对');}catch(e){if(scope.isCurrent()&&activeKey.current===bound)setError(e instanceof Error?e.message:'原请求仍待核对');}finally{if(lock.current===token){lock.current=null;if(scope.isCurrent()&&activeKey.current===bound)setBusy(false);}}};
 const exportScope=current?[current]:shown;
 const exportRows=()=>downloadModuleCsv('定价参数快照.csv',['记录ID','来源订单 / 报价条目','记录时间','采购成本CNY','退税%','试算币种','汇率（CNY / 试算币种）','成本加成%','佣金%','净成本','加成金额','佣金金额','建议单价','依据','标准参数版本','标准加成%','标准佣金%','偏离理由'],exportScope.map(r=>{const masked=rowSensitiveMasked(r);return[r.id,origins.get(r.id)?.label||'来源不可见',r.createdAt,masked?uiText('已隐藏'):r.purchaseCostCny,(masked||r.refundRate===undefined)?uiText('已隐藏'):r.refundRate,r.currency||'USD',(masked||r.exchangeRate===undefined)?uiText('已隐藏'):r.exchangeRate,masked?uiText('已隐藏'):r.profitMargin,(masked||r.commissionRate===undefined)?uiText('已隐藏'):r.commissionRate,masked?uiText('已隐藏'):r.netUsdCost,masked?uiText('已隐藏'):r.profitAmount,(masked||r.commissionAmount===undefined)?uiText('已隐藏'):r.commissionAmount,r.finalUnitPrice,masked?uiText('已隐藏'):maskPricingText(r.basis),r.params?'V'+r.params.version:'',masked||r.params?.profitMasked?uiText('已隐藏'):(r.params?.profitMargin??''),masked||r.params?.profitMasked?uiText('已隐藏'):(r.params?.commissionRate??''),masked?'':maskPricingText(r.deviationReason||'')];}));
 const ordersPurchases=tab==='orders'?w.state?.fulfillment.purchases:undefined;
 const allEvidence=React.useMemo(()=>tab==='orders'?pricingOrderEvidence(w.state):EMPTY_EVIDENCE,[tab,w.state,orders,orders.length,ordersPurchases,ordersPurchases?.length,rows,rows.length]);
 const evidence=React.useMemo(()=>{
  if(tab!=='orders')return EMPTY_EVIDENCE;
  const orderNeedle=orderQuery.trim().toLowerCase();
  return allEvidence.filter(o=>(!route.customerId||o.customerId===route.customerId)&&(evidenceOrder==='all'||o.id===evidenceOrder)&&(!orderNeedle||`${o.code} ${canReadCustomers?o.customer:''}`.toLowerCase().includes(orderNeedle)));
 },[tab,allEvidence,route.customerId,evidenceOrder,orderQuery,canReadCustomers]);
 const [evidencePage,setEvidencePage]=React.useState(1);
 const evidencePages=Math.max(1,Math.ceil(evidence.length/PAGE_SIZE));
 const evidencePageFilterKey=JSON.stringify([scopeKey,route.customerId||'',orderQuery,evidenceOrder]);
 const prevEvidenceKeyRef=React.useRef(evidencePageFilterKey);
 const currentEvidencePage=prevEvidenceKeyRef.current!==evidencePageFilterKey?1:Math.min(evidencePage,evidencePages);
 React.useEffect(()=>{
  if(prevEvidenceKeyRef.current!==evidencePageFilterKey){prevEvidenceKeyRef.current=evidencePageFilterKey;setEvidencePage(1);}
  else if(evidencePage>evidencePages){setEvidencePage(evidencePages);}
 },[evidencePageFilterKey,evidencePage,evidencePages]);
 const pagedEvidence=evidence.slice((currentEvidencePage-1)*PAGE_SIZE,currentEvidencePage*PAGE_SIZE);
 const hasHiddenPricingText=(r:PlatformPricing)=>pricingHiddenNames.length>0&&((Boolean(r.basis)&&replaceHiddenCounterpartyNames(r.basis,pricingHiddenNames,'__HIDDEN__')!==r.basis)||(typeof r.deviationReason==='string'&&r.deviationReason.length>0&&replaceHiddenCounterpartyNames(r.deviationReason,pricingHiddenNames,'__HIDDEN__')!==r.deviationReason));
 const canCopy=(r:PlatformPricing)=>{if(rowSensitiveMasked(r)||hasHiddenPricingText(r))return false;const choice=origins.get(r.id)?.choice;return !!choice&&sourceOptionValues.has(choice);};
 // Navigation changes draft ownership. Apply a requested copy or fabric-cost handoff only after the new route has mounted.
 const copyRef=React.useRef<{record:PlatformPricing;key:string}|null>(null);
 const fabricApplyRef=React.useRef<{purchaseCostCny:number;basis:string;fabricCostSnapshotId?:string;key:string}|null>(null);
 const startCopy=(r:PlatformPricing)=>{
  if(!canWrite||disabled||!canCopy(r))return;
  copyRef.current={record:r,key:workspaceKey};navigate('calculator');
 };
 const applyFabricCost=(payload:{purchaseCostCny:number;basis:string;fabricCostSnapshotId?:string})=>{
  if(!canWrite||disabled)return;
  fabricApplyRef.current={...payload,key:workspaceKey};
  navigate('calculator');
 };
 React.useEffect(()=>{
  if(tabOf(route.section)==='calculator'&&!route.id&&copyRef.current){const copied=copyRef.current;copyRef.current=null;if(copied.key===workspaceKey&&canWrite&&canCopy(copied.record)){draftRevisionRef.current=liveRevisionNow();setInput(draftOf(copied.record));}}
  if(tabOf(route.section)==='calculator'&&!route.id&&fabricApplyRef.current){const applied=fabricApplyRef.current;fabricApplyRef.current=null;if(applied.key===workspaceKey&&canWrite){draftRevisionRef.current=liveRevisionNow();setInput(prev=>({...prev,purchaseCostCny:String(applied.purchaseCostCny),basis:applied.basis,fabricCostSnapshotId:applied.fabricCostSnapshotId||''}));}}
 },[route.section,route.id]);
 const fabricSnapshots=w.state?.platform.fabricCostSnapshots||[];
 const linkedFabricSnapshot=input.fabricCostSnapshotId?fabricSnapshots.find(s=>s.id===input.fabricCostSnapshotId):undefined;
 const linkedFabricMasked=Boolean(costDenied||linkedFabricSnapshot?.result?.costBreakdownMasked);
 const linkedFabricExFactoryText=linkedFabricMasked?uiText('已隐藏'):Number.isFinite(linkedFabricSnapshot?.result?.finalExFactoryPriceCny)?linkedFabricSnapshot!.result.finalExFactoryPriceCny.toFixed(2):'—';
 const currentFabricSnapshot=current&&!rowSensitiveMasked(current)&&current.fabricCostSnapshotId?fabricSnapshots.find(s=>s.id===current.fabricCostSnapshotId):undefined;
 const cols:Column<PlatformPricing>[]=React.useMemo(()=>[{key:'order',header:'来源 / 客户',render:r=>{const source=origins.get(r.id);return <ObjectCell name={<Mono>{source?.label||uiText('来源不可见')}</Mono>} meta={source?.customer}/>;}},{key:'price',header:'建议单价',align:'right',render:r=>money(r.finalUnitPrice,r.currency||'USD')},{key:'standard',header:'标准参数',hideOnMobile:true,render:r=>r.params?`V${r.params.version}${!rowSensitiveMasked(r)&&r.deviationReason?` · ${uiText('低于标准')}`:''}`:uiText('未设置')},{key:'basis',header:'参数依据',hideOnMobile:true,preserveCell:true,render:r=>rowSensitiveMasked(r)?uiText('已隐藏'):maskPricingText(r.basis)},{key:'date',header:'记录日期',render:r=>businessDate(r.createdAt)}],[origins,locale,englishReady,profitDenied,costDenied,maskPricingText]);
 return <MistPage><PageHeader eyebrow={uiText("财务与成本 · 定价")} title={uiText("定价与利润")} actions={<Button icon={Download} disabled={!w.state||tab!=='snapshots'||!exportScope.length} onClick={exportRows}>{uiText("导出记录")}</Button>}/>
  {w.error&&<FailureNotice title={"读取失败"} detail={w.error} retry={()=>void w.refresh()} />}
  {w.pending&&!w.saving&&<Banner tone="warn" title={uiText("上次提交结果待核对")} actions={<Button disabled={busy||w.loading} onClick={()=>void recover()}>{uiText("核对原请求")}</Button>}>{uiText("保留输入并核对原请求，不重新创建记录。")}</Banner>}
  {!canWrite&&<Banner variant="status" title={uiText("定价只读")}>{uiText("仅可查看，不能保存或修改试算。")}</Banner>}
  {error&&<FailureNotice title={"未能保存或核对"} detail={error} />}
  <Tabs<Tab> value={tab} onChange={navigate} options={[{value:'calculator',label:'定价试算',guideKey:'pricing.tab.calculator',guideLabel:uiText('定价试算')},{value:'fabric-cost',label:'面料工艺核价',count:w.state?fabricSnapshots.length:undefined,guideKey:'pricing.tab.fabric-cost',guideLabel:uiText('面料工艺核价')},{value:'fabric-standards',label:'核价标准配置',guideKey:'pricing.tab.fabric-standards',guideLabel:uiText('核价标准配置')},{value:'snapshots',label:'参数快照',count:w.state?rows.length:undefined},{value:'orders',label:'订单成本来源'},{value:'params',label:'标准参数'},{value:'floors',label:'报价底价线'}]}/>
  {!w.state?(w.error&&!w.loading?<EmptyState icon={Calculator} title={uiText("定价资料未读取")} compact />:<Card><LoadingRows label="正在读取定价资料" /></Card>):(tab==='fabric-cost'||tab==='fabric-standards'||tab==='params'||tab==='floors')?<PageNavigationGuardContext.Provider value={registerChildGuard}>{tab==='fabric-cost'?<FabricCostCalculatorPanel onApplyToPricing={applyFabricCost} onGoStandards={()=>navigate('fabric-standards')}/>:tab==='fabric-standards'?<FabricCostStandardsPanel/>:tab==='params'?<PricingParamsPanel/>:<QuoteMarginFloorPanel/>}</PageNavigationGuardContext.Provider>:tab==='calculator'?<><section className="mist-grid" data-ai-guide-form="true" data-ai-guide-label={uiText('退税定价')}><Card className="mist-col-8"><CardHeader title={ui`退税定价 · ${input.currency}`}/><div className="mist-card-body mist-col">{linkedFabricSnapshot&&<Banner tone={linkedFabricSnapshot.result.needsManualReview?'warn':undefined} title={linkedFabricSnapshot.result.needsManualReview?`${ui`已关联面料核价 ${linkedFabricSnapshot.code}`} · ${uiText('需人工复核')}`:ui`已关联面料核价 ${linkedFabricSnapshot.code}`} actions={<Button size="sm" variant="quiet" disabled={disabled||!canWrite} onClick={()=>updateInput({...input,fabricCostSnapshotId:''})}>{uiText('解除关联')}</Button>}><span style={{display:'block'}}>{linkedFabricSnapshot.standardName?(linkedFabricMasked?ui`${maskPricingText(linkedFabricSnapshot.standardName)} V${linkedFabricSnapshot.standardVersion} · 建议含税出厂价 ${linkedFabricExFactoryText}`:ui`${maskPricingText(linkedFabricSnapshot.standardName)} V${linkedFabricSnapshot.standardVersion} · 建议含税出厂价 ${linkedFabricExFactoryText} CNY/米`):(linkedFabricMasked?ui`标准 V${linkedFabricSnapshot.standardVersion} · 建议含税出厂价 ${linkedFabricExFactoryText}`:ui`标准 V${linkedFabricSnapshot.standardVersion} · 建议含税出厂价 ${linkedFabricExFactoryText} CNY/米`)}</span>{linkedFabricSnapshot.result.needsManualReview&&<span style={{display:'block'}} data-fabric-manual-review-warning>{uiText('需人工复核')}{linkedFabricSnapshot.result.reviewReasons.length>0?`：${linkedFabricSnapshot.result.reviewReasons.map(reason=>maskPricingText(reason)).join('；')}`:''}</span>}</Banner>}<FormGrid>{Object.entries(labels).map(([key,label])=>{const bounds=numericBounds[key as keyof typeof labels];return <Field key={key} label={key==='exchangeRate'?ui`汇率 CNY / ${input.currency}`:uiText(label)} hint={key==='exchangeRate'?uiText('报价预算锁定汇率；财务核算以月末汇率为准'):undefined} required><TextInput name={`pricing.${key}`} type="number" step="0.0001" min={bounds.min} max={bounds.max} value={input[key as keyof typeof input]} disabled={disabled||!canWrite} onChange={e=>updateInput({...input,[key]:e.target.value})}/></Field>;})}<Field label={uiText("来源订单 / 报价")} required><Select name="pricing.source" value={input.source} disabled={disabled||!canWrite} options={sourceOptions} onChange={e=>chooseSource(e.target.value)}/></Field><Field label={uiText('试算币种')} required><Select name="pricing.currency" aria-label={uiText('试算币种')} value={input.currency} disabled={disabled||!canWrite||!!quoteSource} options={[...new Set([...PRICING_CURRENCIES,input.currency])].map(c=>({value:c,label:c,preserveLabel:true}))} onChange={e=>updateInput({...input,currency:e.target.value,exchangeRate:e.target.value===input.currency?input.exchangeRate:''})}/></Field>{(below||maskedStandard)&&<Field label={uiText("偏离理由")} full required={below} hint={uiText("成本加成率低于标准参数时必填，保存后留在记录与业务动态中。")}><TextArea name="pricing.deviationReason" value={input.deviationReason} disabled={disabled||!canWrite} onChange={e=>updateInput({...input,deviationReason:e.target.value})}/></Field>}<Field label={uiText("汇率、税率和成本依据")} full required hint={uiText("写清成本口径、计价单位、规格及参数有效日期。")}><TextArea name="pricing.basis" value={input.basis} disabled={disabled||!canWrite} onChange={e=>updateInput({...input,basis:e.target.value})}/></Field></FormGrid>{(order||quoteSource)&&<div className="mist-row" data-pricing-standard><span className="mist-note">{standard?ui`适用${uiText(formatStandardParamsText(standard,maskedStandard))}`:ui`${uiText(family==='fabric'?'面料':'成衣')}尚未设置标准参数，保存时不做标准比对`}{uiText(standard&&!maskedStandard&&input.commissionRate.trim()&&commissionDiffers(Number(input.commissionRate),standard)?'；本次佣金率与标准不同，请在依据中写明客户 / 代理约定':'')}</span><span className="mist-spacer"/>{standard&&!standard.profitMasked&&typeof standard.profitMargin==='number'&&<Button size="sm" disabled={disabled||!canWrite} onClick={()=>updateInput({...input,profitMargin:String(standard.profitMargin),commissionRate:String(standard.commissionRate)})}>{uiText("按标准参数填入")}</Button>}{monthFx&&<Button size="sm" disabled={disabled||!canWrite} onClick={()=>updateInput({...input,exchangeRate:monthFx.rate})}>{uiText("填入 ")}{monthFx.month}{uiText(" 月末汇率 ")}{monthFx.rate}</Button>}{bocFx&&<Button size="sm" disabled={disabled||!canWrite} title={`${bocFx.source} · ${beijingMinute(bocFx.publishedAt)}`} onClick={()=>updateInput({...input,exchangeRate:String(bocFx.settlementBuy),basis:input.basis.trim()?input.basis:ui`汇率取中国银行 ${businessDate(bocFx.publishedAt)} 现汇买入价 ${bocFx.settlementBuy}`})}>{uiText('填入中行结汇价')} {bocFx.settlementBuy}</Button>}</div>}{order&&order.currency!==input.currency&&<Banner tone="warn" title={uiText("订单币种与试算不同")}>{ui`来源订单为 ${order.currency}，本试算输出 ${input.currency}。`}</Banner>}{rateDeviation&&<Banner tone="warn" title={ui`试算汇率与市场参考偏离超过 ${FX_DEVIATION_THRESHOLD*100}%`}>{ui`本试算汇率 ${rateDeviation.typed}，中行现汇买入价 ${rateDeviation.reference}（${beijingMinute(rateDeviation.publishedAt)} 发布），${uiText(rateDeviation.deviation>0?'高':'低')} ${(Math.abs(rateDeviation.deviation)*100).toFixed(2)}%。月末汇率以财务登记为准。`}</Banner>}<Button variant="primary" loading={busy} disabled={disabled||!canWrite} data-ai-guide="pricing.save" data-ai-guide-label={uiText("保存定价记录")} onClick={()=>void save()}>{uiText("保存定价记录")}</Button></div></Card><Card className="mist-col-4"><CardHeader title={uiText("计算结果")}/><KeyValue items={[{label:'净外币成本',value:result?money(result.netUsdCost,input.currency):uiText('等待完整输入')},{label:'成本加成金额',value:result?money(result.profitAmount,input.currency):'—'},{label:'佣金金额',value:result?money(result.commissionAmount,input.currency):'—'},{label:'建议单价',value:result?money(result.finalUnitPrice,input.currency):'—'}]}/><div className="mist-card-body mist-col">{previewProblem&&<Banner tone="warn" title={uiText("参数待修正")}><span>{previewProblem}</span></Banner>}<Banner title={uiText("加成率不是销售毛利率")}>{uiText("百分比按净成本计算，试算结果不代表实际结算利润。")}</Banner></div></Card></section><PricingApplyCard rows={rows} canWrite={canWrite&&session.hasPermission('quotations:write')} disabled={disabled}/><MarketReferenceCard/></>:tab==='snapshots'?<div className="mist-col">
   {selected&&!current&&!w.loading&&<Banner tone="warn" title={uiText("未找到指定定价记录")}>{uiText("未自动打开其他订单的参数，请返回当前台账核对。")}</Banner>}
   {current?<><Card><div className="mist-card-body mist-col" data-module-detail><DetailBlock title={uiText("只读参数快照")}><Mono>{current.id}</Mono><Facts items={[{label:current.quotationId?'来源报价条目':'来源订单',value:currentOrigin?.label||uiText('来源不可见')},{label:'记录时间',value:current.createdAt},{label:'采购成本',value:rowSensitiveMasked(current)?uiText('已隐藏'):money(current.purchaseCostCny,'CNY')},{label:'退税率',value:(rowSensitiveMasked(current)||current.refundRate===undefined)?uiText('已隐藏'):current.refundRate+'%'},{label:'预算锁定汇率',value:(rowSensitiveMasked(current)||current.exchangeRate===undefined)?uiText('已隐藏'):current.exchangeRate+' CNY / '+currentCurrency},{label:'成本加成率',value:rowSensitiveMasked(current)||typeof current.profitMargin!=='number'?uiText('已隐藏'):current.profitMargin+'%'},{label:'佣金率',value:(rowSensitiveMasked(current)||current.commissionRate===undefined)?uiText('已隐藏'):current.commissionRate+'%'},{label:'适用标准参数',value:current.params?uiText(formatStandardParamsText(current.params,rowSensitiveMasked(current)||Boolean(current.params.profitMasked))):uiText('保存时未设置标准参数')},...(!rowSensitiveMasked(current)&&current.deviationReason?[{label:'低于标准的偏离理由',value:maskPricingText(current.deviationReason)}]:[]),{label:'净成本',value:rowSensitiveMasked(current)?uiText('已隐藏'):money(current.netUsdCost,currentCurrency)},{label:'加成金额',value:rowSensitiveMasked(current)?uiText('已隐藏'):money(current.profitAmount,currentCurrency)},{label:'佣金金额',value:(rowSensitiveMasked(current)||current.commissionAmount===undefined)?uiText('已隐藏'):money(current.commissionAmount,currentCurrency)},{label:'建议单价',value:money(current.finalUnitPrice,currentCurrency)}]}/><p className="mist-note">{rowSensitiveMasked(current)?uiText('已隐藏'):maskPricingText(current.basis)}</p><Banner title={uiText("新试算不改旧记录")}>{uiText("复用仅生成新草稿，保存后追加新记录；标准参数按保存当日冻结。")}</Banner><ActionBar busy={disabled} actions={[{label:'用于新试算',onClick:()=>startCopy(current),reason:!canWrite?'没有定价写权限':rowSensitiveMasked(current)?'当前记录含已隐藏成本或利润参数，不能复用':hasHiddenPricingText(current)?'当前记录说明含权限不可见的往来方信息，不能直接复用':!canCopy(current)?'当前来源不可试算':false},{label:current.quotationId?'返回来源报价':'返回来源订单',onClick:()=>{if(currentOrigin)go(currentOrigin.kind==='quote'?'quotations':'orders/detail',currentOrigin.id);},reason:!currentOrigin?'来源不可见':currentOrigin.kind==='quote'?!canOpenQuotations&&'没有报价模块访问权限':!canOpenOrders&&'没有订单模块访问权限'},{label:'返回参数台账',onClick:()=>{setSelected('');go('pricing',undefined,{section:'snapshots'});}}]}/></DetailBlock></div></Card>{currentFabricSnapshot&&<FabricCostSnapshotDetailCard snapshot={currentFabricSnapshot} collapsible defaultExpanded/>}</>:<><Banner title={uiText("保存记录为只读快照")}>{uiText("后续试算不修改历史记录；需显式带回报价才会更新报价单。")}</Banner><Toolbar><SearchField value={query} onChange={setQuery} placeholder={uiText("搜索订单、客户、依据或记录编号")}/><Select aria-label={uiText("定价来源订单")} value={orderFilter} onChange={e=>setOrderFilter(e.target.value)} options={[{value:'all',label:'全部订单'},...orders.map(o=>({value:o.id,label:o.code,preserveLabel:true}))]}/></Toolbar><Card><DataTable ariaLabel={uiText("定价参数快照")} rows={pagedShown} columns={cols} rowKey={r=>r.id} loading={w.loading} onRowClick={r=>{setSelected(r.id);go('pricing',r.id,{section:'snapshots'});}} empty={<EmptyState title={uiText(rows.length?'没有符合条件的参数记录':'还没有定价记录')} description={!rows.length?uiText('完成定价试算并保存后显示'):undefined} action={rows.length?<Button onClick={()=>{setQuery('');setOrderFilter('all');if(route.customerId)go('pricing',undefined,{section:'snapshots'});}}>{uiText("清除筛选")}</Button>:canWrite?<Button onClick={()=>navigate('calculator')}>{uiText("前往定价试算")}</Button>:undefined}/>} footer={snapshotPages>1?<Pagination page={currentSnapshotPage} pages={snapshotPages} onChange={setSnapshotPage}/>:undefined} /></Card></>}
  </div>:<div className="mist-col"><Banner tone="warn" title={uiText("不是已核实的订单利润")}>{uiText("仅列定价参考成本，实际毛利见订单核算。")}</Banner><Toolbar><SearchField value={orderQuery} onChange={setOrderQuery} placeholder={uiText("搜索订单或客户")}/><Select aria-label={uiText("成本来源订单")} value={evidenceOrder} onChange={e=>setEvidenceOrder(e.target.value)} options={[{value:'all',label:'全部订单'},...orders.map(o=>({value:o.id,label:o.code,preserveLabel:true}))]}/></Toolbar><Card><DataTable ariaLabel={uiText("订单成本来源")} rows={pagedEvidence} rowKey={r=>r.id} onRowClick={canOpenOrders?r=>go('orders/detail',r.id):undefined} loading={w.loading} columns={[{key:'order',header:'订单 / 客户',render:r=><ObjectCell name={<Mono>{r.code}</Mono>} meta={displayCustomer(r.customer)}/>},{key:'sales',header:'订单参考金额',align:'right',render:r=>money(r.amount,r.currency,2)},{key:'commit',header:'已批采购参考',render:r=>!canSeeCost||r.commitmentMasked?uiText('已隐藏'):r.commitmentError?uiText('金额待核对'):r.commitments.length?r.commitments.map(t=>money(t.amount,t.currency,2)).join(' · '):uiText('暂无已批合同')},{key:'snapshots',header:'试算记录',render:r=>ui`${r.calculations.length} 笔`},{key:'actual',header:'实际利润',render:()=>uiText('见报表中心 · 订单核算')}]} empty={<EmptyState title={uiText(orders.length?"没有符合条件的订单":"暂无可读取的订单来源")} action={orders.length?<Button onClick={()=>{setOrderQuery('');setEvidenceOrder('all');if(route.customerId)go('pricing',undefined,{section:'orders'});}}>{uiText("清除筛选")}</Button>:undefined}/>} footer={evidencePages>1?<Pagination page={currentEvidencePage} pages={evidencePages} onChange={setEvidencePage}/>:undefined} /></Card><ActionBar actions={[{label:'查看订单核算',onClick:()=>go('reports',evidence.find(o=>o.id===evidenceOrder)?.id,{section:'actual'}),reason:!canOpenReports?'没有报表模块访问权限':session.localMode||session.hasPermission('reports:admin')?undefined:'订单核算含采购成本，仅报表管理者可查看'}]}/></div>}
  {calcUnsaved.dialog}
 </MistPage>;
}
