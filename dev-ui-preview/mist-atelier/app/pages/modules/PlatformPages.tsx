import { isTaskAttachment, taskAttachmentChoicesForQuestion, taskAttachmentLabels, taskVisualPdfPageChoices, TASK_ATTACHMENT_BYTES, type TaskAttachmentTarget, type TaskAttachment } from '../../../../../server/src/shared/mistTaskAttachments';
import type { AgentTaskView } from '../../../../../server/src/shared/mistAgentTasks';
import {isOverdueMistInvoice} from '../../../../../server/src/shared/mistWorkspace';
import {ClaimReplacementWork} from './ClaimReplacementWork';
import {RecordDisclosure,businessWhen} from './pageKit';
import {ClaimRepairWork} from './ClaimRepairWork';
import type {ClaimInventoryCommand} from '../../../../../server/src/shared/mistClaimInventory';
import {View} from '../../../../../types';
import {ClaimCreditDocuments} from './ClaimCreditDocuments';
import {canVerifyClaim,claimLedger} from '../../../../../server/src/shared/mistClaimCoordination';
import { interfaceLocale } from '../../../../../services/interfaceLanguage';
import { uiText, ui } from '../../../../../services/interfaceLanguage';
import {businessNow, businessToday} from '../../runtime/businessClock';
import { shiftCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
/** Mist platform pages consume the current workspace and authoritative platform commands. */
import React from 'react';
import { CostPage } from './CostPage';
import { PricingPage } from './PricingPage';
export { PricingPage, validatePlatformPricingDraft } from './PricingPage';
import { InvoicePage } from './InvoicePage';
export { InvoicePage } from './InvoicePage';
import { useRouteDraft, useRouteScope } from './useRouteDraft';
import { taskAnswerDraftKey, taskAttachmentRefPayload, useAssistantConversation, type AssistantAttachmentRef } from '../../runtime/assistantConversation';
import { useReadOnlyAssistantHistory } from '../../runtime/readonlyAssistantHistory';
import { matchesRecoveredDraft, submissionDraftKey, submissionFingerprint } from '../../runtime/xiaozhuSubmissions';
import { useTaskAttachmentAccessCheck, useTaskAttachmentDownloads } from '../../runtime/taskAttachmentDownloads';
import { attachmentSelectionSizeIssue, localAttachmentSelectionIssue } from '../../runtime/xiaozhuAttachmentSelection';
import { ArrowRight, ArrowUp, Calculator, Download, FileText, PanelLeftClose, PanelLeftOpen, SquarePen, ChevronDown, PenLine, Trash2, RefreshCw, Sparkles, Square, X, Package, Receipt, ShieldCheck, Users, Database, Building2, Zap } from 'lucide-react';
import { ActionMenu, AIBadge, AssistantEyes, Banner, Button, Card, CardHeader, DataTable, Dialog, Drawer, EmptyState, FilePreview, Icon, IconButton, Field, FormGrid, KeyValue, Meter, MistPage, Mono, PageHeader, Pill, Select, StatCard, StatGrid, SummaryBar, Tabs, TextArea, TextInput, Toolbar, UploadZone, useToast, type Column } from '../../../../../components/mist';
import { apiService, type CompanyExporterProfileValue } from '../../../../../services/apiService';
import { calculatePlatformBom, calculatePlatformPricing, platformBusinessDate, platformCreditRemaining, platformCreditEffectiveAmount, getPlatformClaimSourceOptions, canEditPlatformClaimDraft, type PlatformState, type PlatformBom, type PlatformBomLine, type PlatformClaim, type PlatformCommand, type PlatformRisk, type PlatformClaimDisposition } from '../../../../../server/src/shared/mistPlatform';
import { mistMoneyMinor, isActiveMistInvoice, isRecognizedMistInvoice } from '../../../../../server/src/shared/mistWorkspace';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { readMistRoute, rememberMistSource, useNav, type Route, type RouteTarget } from '../../nav';
import { ModuleWorkbench, ModuleEditorDialog, ModuleEditorPage, downloadModuleCsv, type ModuleEditorSpec, type ModuleField, type ModuleValues } from './ModuleWorkbench';
import { RisksPage } from './RisksPage';
import { TeamBoard } from './TeamBoard';
import { addBusinessDays, weekStartOf } from '../../../../../server/src/shared/mistTeam';
import { workspaceMembers } from '../../runtime/members';
import { ClaimCoordinationPanel } from './ClaimCoordination';
import { HrOrganizationPage } from './HrOrganization';
import { BusinessCalculators } from './BusinessCalculators';
import { PlatformReportsPage, buildOrderProgress, buildReceivableAging, AGING_BUCKETS, ORDER_FINISHED_STATES } from './PlatformReports';
export { PlatformReportsPage as ReportsPage, buildCustomerSales, buildReceivableAging, buildOrderProgress } from './PlatformReports';
import { XiaozhuTasks } from './XiaozhuTasks';
import { XiaozhuAutomations } from './XiaozhuAutomations';
import { DownloadOriginal, PreviewOriginal, XiaozhuThread, xiaozhuTaskStatusLabel } from './XiaozhuThread';
import { XiaozhuMoreHistory, TitleEditor, XiaozhuNav, XiaozhuProposalList, useAutomationRules } from './XiaozhuNav';
import { AgentProposalDialog } from '../AgentProposalDialog';
import { recordIndex } from '../../runtime/xiaozhuRecords';
import { useXiaozhuUnreadReports } from '../../runtime/xiaozhuUnreadReports';
import { XiaozhuComposer, XiaozhuEmpty, voiceInCall } from './XiaozhuShell';
import { XiaozhuTurnShell } from './XiaozhuThread';
import { XiaozhuMarkdown, reportCitationButtons } from './XiaozhuMarkdown';
import { COWORK_ACTIVE, conversationsOf, formatTaskQuestion, isCurrentTaskStatusQuestion, newConversationId, selectedTaskIntentRefs, splitRequest, TASK_INSTRUCTION_LIMIT, useConversationMeta, useXiaozhuCowork } from '../../runtime/xiaozhuCowork';
import { usePersonalAgentVoice } from '../../runtime/personalAgentVoice';
import { FileName } from '../../runtime/files';
import { FailureNotice } from '../../runtime/FailureNotice';
import {recoverFromWorkspaceNotice} from '../../runtime/workspaceNoticeRecovery';
export { RisksPage };
const money=(n:number,digits=2)=>new Intl.NumberFormat(interfaceLocale(),{minimumFractionDigits:digits,maximumFractionDigits:digits}).format(n);
const label={Draft:'草稿',Issued:'已签发',Voided:'已作废',Confirmed:'已确认',Archived:'已归档',Open:'待处理',Acknowledged:'已确认',Resolved:'已解决',Registered:'已登记',Processing:'处理中',Closed:'已关闭',Cancelled:'已撤销',pending:'待审批',approved:'已批准',rejected:'已退回',Executed:'已执行',AwaitingReturn:'待退回',PartiallyReceived:'部分收货',Received:'已收货',Scrapped:'已报废',Repairing:'返修中',RepairReady:'待交还',Ready:'待发运',Dispatched:'已发出',HandedBack:'已交还'};
const status=(s:string)=><Pill tone={['Closed','Resolved','Confirmed','approved','Executed','Dispatched','HandedBack'].includes(s)?'ok':['pending','Open','AwaitingReturn'].includes(s)?'warn':['rejected','Cancelled','Voided'].includes(s)?'bad':'neutral'}>{label[s as keyof typeof label]||s}</Pill>;
const f=(key:string,label:string,type:ModuleField['type']='text',extra:Partial<ModuleField>={}):ModuleField=>({key,label,type,required:true,...extra});
const num=(v:ModuleValues,k:string)=>Number(v[k]); const str=(v:ModuleValues,k:string)=>String(v[k]??'');
function usePlatform(){const workspace=useMistWorkspace(),session=useMistSession(),nav=useNav(),scope=useRouteScope();return {...workspace,session,...nav,go:((...args:Parameters<typeof nav.go>)=>{if(scope.isCurrent())nav.go(...args);}),platform:workspace.state?.platform as PlatformState|undefined,isCurrent:scope.isCurrent,command:(c:PlatformCommand|ClaimInventoryCommand)=>scope.isCurrent()?workspace.run(c):Promise.reject(new Error('页面目标已变更，请重新打开操作'))};}
function SourceOrder({id}:{id:string}){const {state,go}=usePlatform();const row=state?.orders.find(o=>o.id===id);return <Button variant="quiet" onClick={()=>go('orders/detail',id)}>{row?.code||'来源订单'}<ArrowRight size={14}/></Button>;}
function SourceFiles({ids}:{ids:string[]}){const {state,downloadFile}=usePlatform();const [error,setError]=useRouteDraft('');return <>{error&&<FailureNotice title={"附件读取失败"} detail={error} />}{ids.map(id=>{const file=state?.files.find(f=>f.id===id);return file?<div className="mist-file-row" key={id}><FileName file={file} files={ids.map(x=>state?.files.find(f=>f.id===x))}/><Button variant="quiet" size="sm" onClick={()=>void downloadFile(file).catch(e=>setError(e.message))}>{uiText("下载")}</Button></div>:<span key={id}>{uiText("附件已不可见")}</span>;})}</>;}
function ClaimFactFiles({claim}:{claim:PlatformClaim}){
 const w=usePlatform(),toast=useToast(),key='bambook.mist.claim-files:'+w.session.user?.id+':'+w.workspace?.id+':'+claim.id,pageScope=JSON.stringify(w.route);
 const [staged,setStaged]=React.useState<string[]>([]),[error,setError]=React.useState(''),[busy,setBusy]=React.useState(false);
 const alive=React.useRef(true),lock=React.useRef(false),stagedRef=React.useRef<string[]>([]),currentKey=React.useRef(key);currentKey.current=key;
 React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const remember=(ids:string[])=>{const next=[...new Set(ids)];try{if(next.length)localStorage.setItem(key,JSON.stringify(next));else localStorage.removeItem(key);}catch{if(alive.current&&currentKey.current===key)setError('本机暂未保存附件关联恢复记录，请保留页面重试');}if(alive.current&&currentKey.current===key){stagedRef.current=next;setStaged(next);}};
 React.useEffect(()=>{let ids:string[]=[];try{const raw=localStorage.getItem(key);if(raw){const saved=JSON.parse(raw);if(!Array.isArray(saved)||saved.some(id=>typeof id!=='string'||!id))throw new Error();ids=[...new Set(saved)].filter(id=>!claim.fileIds.includes(id));}}catch{setError('附件关联恢复记录无法读取，请核对公司文件');}stagedRef.current=ids;setStaged(ids);setBusy(false);lock.current=false;},[key,pageScope]);
 React.useEffect(()=>{const remaining=stagedRef.current.filter(id=>!claim.fileIds.includes(id));if(remaining.length!==stagedRef.current.length)remember(remaining);},[key,claim.fileIds.join('|')]);
 const can=w.session.hasPermission('aftersales:write')&&!['Closed','Cancelled'].includes(claim.state),disabled=busy||w.saving||!!w.pending||!!w.pendingCreate;
 const add=async(selected:File[])=>{
  if(!can||disabled||lock.current||!w.isCurrent())return;lock.current=true;setBusy(true);setError('');
  try{
   let ids=[...stagedRef.current];
   for(const file of selected){const saved=await w.uploadFile(file,{claimId:claim.id});ids=[...new Set([...ids,saved.id])];remember(ids);}
   if(!w.isCurrent())return;
   ids=ids.filter(id=>!claim.fileIds.includes(id));if(!ids.length)return;
   await w.command({type:'platform.claim.attachFiles',payload:{id:claim.id,fileIds:ids}});
   remember([]);if(alive.current&&currentKey.current===key&&w.isCurrent())toast('案件附件已保存');
  }catch(failure){if(alive.current&&currentKey.current===key&&w.isCurrent())setError(failure instanceof Error?failure.message:'事实附件未保存');}
  finally{if(alive.current&&currentKey.current===key&&w.isCurrent()){lock.current=false;setBusy(false);}}
 };
 return <div className="mist-section"><SourceFiles ids={claim.fileIds}/>{error&&<FailureNotice title={"事实附件关联尚未完成"} detail={error} />}{can&&<UploadZone title={uiText("上传案件事实附件")} onFiles={files=>void add(files)}/>}{staged.length>0&&<><p className="mist-note">{uiText("已上传待关联：")}{staged.map(id=>w.state?.files.find(file=>file.id===id)?.name||'附件待核对').join('、')}</p>{can&&<Button disabled={disabled} onClick={()=>void add([])}>{uiText("重试关联已上传附件")}</Button>}</>}</div>;
}
function ErrorNotice({inlinePending=false}:{inlinePending?:boolean}={}){const w=useMistWorkspace(),toast=useToast();const report=(failure:unknown)=>toast(failure instanceof Error?failure.message:'操作未完成，请重试','bad');return <>{w.error&&!inlinePending&&<FailureNotice title={"读取失败"} detail={w.error} retry={()=>void w.refresh().catch(report)} />}{w.pending&&!w.saving&&!inlinePending&&<Banner tone="warn" title={uiText("上次提交结果待核对")} actions={<Button onClick={()=>void recoverFromWorkspaceNotice(w,()=>toast(uiText('暂未查到原提交回执'))).catch(report)}>{uiText("核对原请求")}</Button>}>{uiText("请先核对提交回执，输入和原请求均已保留。")}</Banner>}</>;}
const orderOptions=(state:ReturnType<typeof useMistWorkspace>['state'])=>(state?.orders??[]).map(o=>({value:o.id,label:o.code+' · '+o.customer}));
const today=()=>platformBusinessDate(businessNow());
function costNumber(v:ModuleValues,key:string,label:string){const value=String(v[key]??'').trim();if(!/^\d+(?:\.\d{1,4})?$/.test(value)||!Number.isFinite(Number(value)))throw Error(label+'须明确填写非负数字，最多四位小数；零值请填写0');return Number(value);}
export function parseBomLines(value:string):PlatformBomLine[]{return value.split('\n').filter(s=>s.trim()).map((line,index)=>{const [description,quantity,unit,wastagePercent,unitCost,...extra]=line.split('|').map(s=>s.trim());if(extra.length||!description||!unit||[quantity,wastagePercent,unitCost].some(v=>!v))throw new Error(`第${index+1}行请按物料｜数量｜单位｜损耗%｜单价填写`);return{description,quantity:costNumber({quantity},'quantity',`第${index+1}行用量`),unit,wastagePercent:costNumber({wastagePercent},'wastagePercent',`第${index+1}行损耗`),unitCost:costNumber({unitCost},'unitCost',`第${index+1}行单价`)};});}
function ReferenceCostPage(){const w=usePlatform(),[confirm,setConfirm]=useRouteDraft<{id:string;state:'Confirmed'|'Archived'}|null>(null),[error,setError]=useRouteDraft(''),[busy,setBusy]=useRouteDraft(false);const lock=React.useRef(false);const transition=async()=>{if(!confirm||busy||lock.current||w.saving||w.pending||!w.isCurrent()||!w.session.hasPermission('bom:admin'))return;lock.current=true;setBusy(true);setError('');try{const r=await w.command({type:'platform.bom.transition',payload:confirm});if(!r.result.id)throw Error('回执缺少准确参考记录，请核对原请求');if(w.isCurrent())setConfirm(null);}catch(e){if(w.isCurrent())setError(e instanceof Error?e.message:'操作失败');}finally{lock.current=false;if(w.isCurrent())setBusy(false);}};const saveReference=async(c:PlatformCommand)=>{const result=await w.command(c);if(!result.result.id)throw Error('回执缺少准确参考记录，请核对原请求');return result;};const rows=(w.platform?.boms??[]).filter(r=>!w.route.customerId||w.state?.orders.some(o=>o.id===r.orderId&&o.customerId===w.route.customerId));const anchorOptions=[...(w.state?.orders??[]).filter(o=>!w.route.customerId||o.customerId===w.route.customerId).flatMap(o=>[{value:'o:'+o.id,label:`订单 ${o.code} · ${o.customer}`},...(w.state?.orderLines??[]).filter(l=>l.orderId===o.id).map(l=>({value:`l:${o.id}:${l.id}`,label:`订单 ${o.code} · ${l.style||l.name}`}))]),...(w.state?.market.products??[]).map(p=>({value:'p:'+p.id,label:`产品 ${p.sku} · ${p.name}`})),...(w.state?.versions??[]).map(v=>({value:`v:${v.devId}:${v.id}`,label:`开发 ${w.state?.devs.find(d=>d.id===v.devId)?.code||''} · ${v.label}`}))];
 const anchorOf=(r?:PlatformBom)=>!r?'':r.versionId?`v:${r.devId}:${r.versionId}`:r.productId?'p:'+r.productId:r.lineId?`l:${r.orderId}:${r.lineId}`:r.orderId?'o:'+r.orderId:'';
 const anchorPayload=(value:string)=>{const [k,a,b]=value.split(':');return k==='o'?{orderId:a}:k==='l'?{orderId:a,lineId:b}:k==='p'?{productId:a}:k==='v'?{devId:a,versionId:b}:{};};
 const form=(r?:PlatformBom):ModuleEditorSpec=>({title:r?'编辑参考成本草稿':'新建参考成本表',fields:[f('anchor','适用于','select',{options:[{value:'',label:'请选择'},...anchorOptions]}),f('description','参考成本依据','textarea'),f('currency','成本币种'),f('lines','物料明细','textarea',{hint:'每行：物料 | 数量 | 单位 | 损耗% | 单价。单价、数量支持四位小数。'}),f('labor','单位人工成本','text',{hint:'明确填0或非负数字，最多四位小数。'}),f('overhead','单位其他费用','text',{hint:'明确填0或非负数字，最多四位小数。'})],initialValues:{anchor:anchorOf(r),description:r?.description??'',currency:r?.currency??'CNY',lines:r?.lines.map(l=>[l.description,l.quantity,l.unit,l.wastagePercent,l.unitCost].join(' | ')).join('\n')??'',labor:r?.labor??'',overhead:r?.overhead??''},submit:v=>saveReference({type:'platform.bom.save',payload:{id:r?.id,...anchorPayload(str(v,'anchor')),description:str(v,'description'),currency:str(v,'currency'),lines:parseBomLines(str(v,'lines')),labor:costNumber(v,'labor','单位人工成本'),overhead:costNumber(v,'overhead','单位其他费用')}})});return <><ErrorNotice/><ModuleWorkbench title={uiText("参考成本")} eyebrow={uiText("财务与成本 · 参考成本")} toolbar={<Button onClick={()=>w.go('bom',undefined,{section:'orders'})}>{uiText("返回核算工作台")}</Button>} rows={rows} searchText={r=>JSON.stringify([r.code,r.description,r.currency,label[r.state]])} columns={[{key:'code',header:'参考记录',render:r=><Mono>{r.code}</Mono>},{key:'description',header:'产品 / 说明',render:r=>r.description},{key:'cost',header:'单位参考成本',align:'right',render:r=>money(r.total,4)+' '+r.currency},{key:'state',header:'状态',render:r=>status(r.state)}]} create={w.session.hasPermission('bom:write')?form():undefined} edit={r=>r.state==='Draft'&&w.session.hasPermission('bom:write')?form(r):undefined} rowActions={[{label:'确认成本版本',disabled:r=>r.state!=='Draft'||!w.session.hasPermission('bom:admin'),run:r=>{setError('');setConfirm({id:r.id,state:'Confirmed'});}},{label:'归档',disabled:r=>r.state==='Archived'||!w.session.hasPermission('bom:admin'),run:r=>{setError('');setConfirm({id:r.id,state:'Archived'});}}]} exportRows={(filtered=rows)=>downloadModuleCsv('参考成本.csv',['参考记录','依据','币种','单位参考成本','状态'],filtered.map(r=>[r.code,r.description,r.currency,r.total,r.state]))} detail={r=><><p>{r.description}</p>{w.state?.orders.some(o=>o.id===r.orderId)?<SourceOrder id={r.orderId}/>:<Banner tone="warn" title={uiText("来源订单已不可见")}>{uiText("保留原始参考记录，不猜配其他订单。")}</Banner>}<DataTable rows={r.lines.map((l,i)=>({...l,id:String(i)}))} rowKey={r=>r.id} columns={[{key:'name',header:'物料',render:l=>l.description},{key:'qty',header:'用量',align:'right',render:l=>l.quantity+' '+l.unit},{key:'waste',header:'损耗',render:l=>l.wastagePercent+'%'},{key:'price',header:'单价',align:'right',render:l=>money(l.unitCost,4)}]}/><KeyValue items={[{label:'人工成本',value:money(r.labor,4)},{label:'其他费用',value:money(r.overhead,4)},{label:'单位总成本',value:money(r.total,4)+' '+r.currency}]}/></>}/><Dialog open={!!confirm} onClose={()=>{if(!busy)setConfirm(null);}} title={uiText(confirm?.state==='Confirmed'?'确认单位参考成本':'归档参考成本')} footer={<><Button disabled={busy} onClick={()=>setConfirm(null)}>{uiText("取消")}</Button><Button variant="primary" disabled={busy||w.saving||!!w.pending} onClick={()=>void transition()}>{uiText("确认处理")}</Button></>}><p>{uiText(confirm?.state==='Confirmed'?'确认后本条参考不可编辑；不等于批准报价或确认整单实际成本。':'归档保留原始依据与历史，不删除记录，也不自动替换报价引用。')}</p>{error&&<Banner tone="bad" title={uiText("操作未完成")}>{uiText(error)}</Banner>}</Dialog></>;}
export function BomPage(){return <CostPage reference={<ReferenceCostPage/>}/>;}
export function ClaimsPage(){
 const w=usePlatform(),[editor,setEditor]=useRouteDraft<ModuleEditorSpec|null>(null),[failure,setFailure]=useRouteDraft(''),[busy,setBusy]=React.useState(false);const actionLock=React.useRef(false);
 const can=w.session.hasPermission('aftersales:write'),finance=w.session.hasPermission('invoices:reconcile'),inventory=w.session.hasPermission('inventory:write'),read=w.session.hasPermission('aftersales:read');
 const rows=w.platform?.claims??[],attachments=[{value:'',label:'暂不关联附件'},...(w.state?.files??[]).map(file=>({value:file.id,label:file.name}))],evidence=f('fileId','事实附件','select',{required:false,options:attachments}),warehouses=(w.state?.fulfillment.warehouses??[]).filter(row=>row.active);
 const selectedCredit=read&&!w.loading&&w.route.section?.startsWith('credit:')&&rows.some(row=>row.id===w.route.id)?(w.platform?.credits??[]).find(note=>note.id===w.route.section!.slice(7)&&note.claimId===w.route.id):undefined;
 React.useEffect(()=>{
  if(!selectedCredit||editor||!w.isCurrent())return;
  const card=document.getElementById('mist-claim-credit-'+selectedCredit.claimId+'-'+selectedCredit.id);
  if(card&&typeof card.scrollIntoView==='function')card.scrollIntoView({block:'start'});
 },[w.workspace?.id,w.session.sessionKey,w.route.id,w.route.section,w.loading,selectedCredit?.id,!!editor]);
 const ids=(v:ModuleValues)=>str(v,'fileId')?[str(v,'fileId')]:[];
 const perform=async(action:()=>Promise<unknown>)=>{if(actionLock.current||busy||w.saving||w.pending)return;actionLock.current=true;setBusy(true);setFailure('');try{await action();}catch(error){if(w.isCurrent())setFailure(error instanceof Error?error.message:'操作失败');}finally{actionLock.current=false;if(w.isCurrent())setBusy(false);}};
 const execute=(command:PlatformCommand)=>perform(()=>w.command(command));
 const newDisposition=(claim:PlatformClaim,previous?:PlatformClaimDisposition,editing=false)=>{
  const sources=w.state?getPlatformClaimSourceOptions(w.state,claim.id):[],key=(source:{lineId:string;productionId:string})=>source.lineId+'|'+source.productionId;
  const initial=previous?.sourceLineId?sources.find(source=>source.lineId===previous.sourceLineId&&(!previous.sourceProductionId||source.productionId===previous.sourceProductionId)):sources.length===1?sources[0]:undefined;
  setEditor({title:editing?'编辑处置':previous?'修订处置':'新增处置',fields:[f('kind','处置方式','select',{options:[{value:'Allowance',label:'折让'},{value:'ReturnRefund',label:'退货退款'},{value:'Replace',label:'换货补发'},{value:'Repair',label:'返修'}]}),f('amount','补偿金额','number',{required:true,min:0.01,step:'0.01',when:{key:'kind',values:['Allowance','ReturnRefund']}}),f('sourceKey','来源商品','select',{required:true,when:{key:'kind',values:['ReturnRefund','Replace','Repair']},options:[{value:'',label:'请选择商品'},...sources.map(source=>({value:key(source),label:source.style+' · '+source.name+' · '+(w.state?.productions.find(row=>row.id===source.productionId)?.code??source.productionId)}))]}),f('quantity','数量','number',{required:true,min:0.0001,step:'0.0001',when:{key:'kind',values:['ReturnRefund','Replace','Repair']}}),f('returnDisposition','退回去向','select',{required:true,when:{key:'kind',values:['ReturnRefund','Replace','Repair']},options:[{value:'',label:'请选择去向'},{value:'Scrap',label:'报废'},{value:'Replace',label:'换货补发'},{value:'Repair',label:'返修'}]}),f('basis','处置依据','textarea'),evidence],initialValues:{kind:previous?.kind??'Allowance',amount:previous?.amount??0,sourceKey:initial?key(initial):'',quantity:previous?.quantity??0,returnDisposition:previous?.returnDisposition??'',basis:previous?.basis??'',fileId:previous?.fileIds[0]??''},submit:v=>{
   const kind=str(v,'kind') as PlatformClaimDisposition['kind'],selected=sources.find(source=>key(source)===str(v,'sourceKey'));
   if(kind!=='Allowance'&&!selected)throw new Error('请选择准确来源商品');
   const fileIds=editing&&previous?[...new Set([...previous.fileIds.slice(1),...ids(v)])]:ids(v),payload={kind,amount:['Allowance','ReturnRefund'].includes(kind)?num(v,'amount'):0,quantity:kind==='Allowance'?0:num(v,'quantity'),unit:kind==='Allowance'?'':selected!.unit,...(kind!=='Allowance'?{sourceLineId:selected!.lineId,sourceProductionId:selected!.productionId}:{}),returnDisposition:str(v,'returnDisposition') as PlatformClaimDisposition['returnDisposition'],basis:str(v,'basis'),fileIds};
   return editing?w.command({type:'platform.claim.updateDraft',payload:{id:previous!.id,...payload}}):w.command({type:'platform.claim.disposition',payload:{claimId:claim.id,revisesId:previous?.id,...payload}});
  }});
 };
 const generate=(claim:PlatformClaim,d:PlatformClaimDisposition)=>{if(d.kind==='Allowance'){void execute({type:'platform.claim.execute',payload:{id:d.id}});return;}setEditor({title:'生成退货单',fields:[f('warehouseId','收货仓库','select',{options:warehouses.map(row=>({value:row.id,label:row.code+' · '+row.name}))})],initialValues:{warehouseId:''},submit:v=>w.command({type:'platform.claim.execute',payload:{id:d.id,warehouseId:str(v,'warehouseId')}})});};
 const detail=(claim:PlatformClaim)=><><SourceOrder id={claim.orderId}/><KeyValue items={[{label:'客诉问题',value:claim.problem},{label:'状态',value:status(claim.state)}]}/><ClaimFactFiles key={claim.id} claim={claim}/>{failure&&!w.error?.startsWith(failure)&&<FailureNotice title={"操作未完成"} detail={failure} />}{w.state&&<ClaimCoordinationPanel onPayables={()=>w.go('payment-vouchers',undefined,{section:'payables'})} onReceipt={w.session.canAccessView(View.PaymentVouchers)?id=>w.go('payment-vouchers',id,{section:'receivables'}):undefined} claim={claim} state={w.state} actorId={w.session.user?.id} busy={busy} can={{write:can,qc:canVerifyClaim(w.state,claim,scope=>w.session.hasPermission(scope)),finance,approve:w.session.hasPermission('aftersales:approve')}} command={c=>w.command(c)} openEditor={setEditor}/>}
  {w.state&&<ClaimReplacementWork state={w.state} claim={claim} canCreate={can&&w.session.hasPermission('orders:write')} busy={busy||w.saving||!!w.pending} open={setEditor} command={w.command} onOrder={id=>w.go('orders/detail',id,{section:w.state?.orders.find(o=>o.id===id)?.type})}/>}{claim.dispositions.map(d=><Card key={d.id}><CardHeader title={uiText(d.kind==='Allowance'?'折让':d.kind==='ReturnRefund'?'退货退款':d.kind==='Replace'?'换货补发':'返修')} tools={status(d.state)}/><div className="mist-card-body"><KeyValue items={[...(['Allowance','ReturnRefund'].includes(d.kind)?[{label:'金额',value:money(d.amount)+' '+(d.goodsSource?.currency??(w.state?claimLedger(w.state,claim).currency:''))}]:[]),{label:'货物',value:d.quantity?d.quantity+' '+d.unit:'不涉及货物'},...(d.goodsSource?[{label:'批准实物来源',value:d.goodsSource.style+' · '+d.goodsSource.name+' · 原单价 '+money(d.goodsSource.unitPrice)+' '+d.goodsSource.currency+' · CI条目 '+d.goodsSource.sourceQuantity+' '+d.goodsSource.unit}]:[]),{label:'依据',value:d.basis},{label:'审批意见',value:d.decisionNote||'—'}]}/><SourceFiles ids={d.fileIds}/><div className="mist-row">{d.supersededById&&<Pill>{uiText("已修订处置")}</Pill>}{can&&!['Closed','Cancelled'].includes(claim.state)&&canEditPlatformClaimDraft(d)&&<Button onClick={()=>newDisposition(claim,d,true)}>{uiText("编辑草稿")}</Button>}{can&&d.state==='rejected'&&!d.supersededById&&<Button onClick={()=>newDisposition(claim,d)}>{uiText("按意见修订处置")}</Button>}{can&&['Draft','rejected'].includes(d.state)&&!d.supersededById&&<Button disabled={busy} onClick={()=>setEditor({title:'提交索赔处置审批',submitLabel:'确认提交',fields:[],initialValues:{},submit:()=>w.command({type:'platform.claim.submit',payload:{id:d.id}})})}>{uiText("提交审批")}</Button>}{can&&d.state==='pending'&&d.reviewerId===w.session.user?.id&&<Button onClick={()=>setEditor({title:'决定索赔处置',fields:[f('decision','决定','select',{options:[{value:'approved',label:'批准'},{value:'rejected',label:'退回'}]}),f('note','审批意见','textarea')],initialValues:{decision:'',note:''},submit:v=>w.command({type:'platform.claim.decide',payload:{id:d.id,decision:str(v,'decision') as 'approved'|'rejected',note:str(v,'note')}})})}>{uiText("记录审批决定")}</Button>}{can&&d.state==='approved'&&<Button disabled={busy} onClick={()=>generate(claim,d)}>{uiText("生成履行单据")}</Button>}{can&&d.state==='approved'&&d.kind!=='Allowance'&&!warehouses.length&&<Button onClick={()=>w.go('inventory',undefined,{section:'claim:'+claim.id})}>{uiText("登记真实仓库")}</Button>}</div></div></Card>)}
  {(w.platform?.credits??[]).filter(n=>n.claimId===claim.id).map(n=><Card key={n.id} id={'mist-claim-credit-'+claim.id+'-'+n.id}><CardHeader title={uiText('贷项通知单 '+n.code)}/><div className="mist-card-body"><KeyValue items={[{label:'当前面额',value:money(platformCreditEffectiveAmount(n))+' '+n.currency},{label:'未结清余额',value:money(platformCreditRemaining(w.state!,n.id))+' '+n.currency}]}/>{n.schemaVersion===1?<ClaimCreditDocuments credit={n} cancelled={claim.state==='Cancelled'} read={read} write={can} busy={busy} perform={perform} prepare={w.prepareCreditDocument} issue={w.issueCreditDocument} download={w.downloadCreditDocument} openEditor={setEditor}/>:<Banner title={uiText("历史贷项记录")}>{uiText("保留原金融事实；缺少完整正式来源版本，不自动补造打印或库存历史。")}</Banner>}<div className="mist-row">
   {finance&&w.state&&platformCreditRemaining(w.state,n.id)>0&&<Button onClick={()=>setEditor({title:'用贷项抵扣发票',fields:[f('invoiceId','同客户同币种发票','select',{options:(w.state?.invoices??[]).filter(i=>isActiveMistInvoice(i)&&i.currency===n.currency&&w.state?.orders.find(o=>o.id===i.orderId)?.customerId===n.customerId&&i.open>0).map(i=>({value:i.id,label:i.code+' · 未收 '+money(i.open)}))}),f('amount','抵扣金额','number',{min:0.01,step:'0.01'})],initialValues:{invoiceId:'',amount:''},submit:v=>w.command({type:'platform.credit.apply',payload:{creditId:n.id,invoiceId:str(v,'invoiceId'),amount:num(v,'amount')}})})}>{uiText("抵扣发票")}</Button>}
   {finance&&w.state&&platformCreditRemaining(w.state,n.id)>0&&<Button onClick={()=>setEditor({title:'登记退款',fields:[f('amount','退款金额','number',{min:0.01,step:'0.01'}),f('date','付款日期','date'),f('reference','付款凭据')],initialValues:{amount:'',date:today(),reference:''},submit:v=>w.command({type:'platform.credit.refund',payload:{creditId:n.id,amount:num(v,'amount'),date:str(v,'date'),reference:str(v,'reference')}})})}>{uiText("登记实际退款")}</Button>}</div></div></Card>)}
  {(w.platform?.claimGoods??[]).filter(g=>g.claimId===claim.id).map(g=>{const receipt=w.state?.fulfillment.returnReceipts.find(row=>row.id===g.returnReceiptId);return <Card key={g.id}><CardHeader title={uiText('退回履行 · '+g.quantity+' '+g.unit)} tools={status(g.state==='Ready'&&g.destination==='Repair'?'RepairReady':g.state)}/><div className="mist-card-body">{g.source?<><KeyValue items={[{label:'来源商品',value:g.source.style+' · '+g.source.name},{label:'计划 / 实收',value:g.quantity+' / '+(g.receivedQuantity??0)+' '+g.unit},...(w.session.hasPermission('inventory:read')?[{label:'退货单',value:<Mono>{receipt?.code??'退货单缺失'}</Mono>},{label:'仓库',value:w.state?.fulfillment.warehouses.find(row=>row.id===receipt?.warehouseId)?.name??'—'}]:[])]}/><div className="mist-row">{inventory&&receipt&&<Button onClick={()=>w.go('inventory',receipt.id,{section:'claim:'+claim.id})}>{uiText("退货办理")}</Button>}</div>{w.state&&g.destination==='Repair'&&<ClaimRepairWork goods={g} state={w.state} busy={busy} canInspect={domain=>w.session.hasPermission('qc:inspect')&&w.session.hasPermission(`qc:${domain}_chain:write`)} openEditor={setEditor} command={c=>w.command(c)}/>}</>:<Banner title={uiText("历史履行记录")}>{uiText("保留既有签收 / 报废事实；本轮不补造库存流水。")}</Banner>}{g.events.length>0&&<RecordDisclosure title={uiText('履行记录')}>{g.events.map((event,index)=><p key={index}>{event.at.slice(0,10)} · {label[event.action as keyof typeof label]||event.action} · {event.basis}<SourceFiles ids={event.fileIds}/></p>)}</RecordDisclosure>}</div></Card>;})}</>;
 // P2-7：来源发票只列所选订单的有效发票（每个订单一组选项，随订单显示）。
 const claimCreateSpec=():ModuleEditorSpec=>{const invoices=(w.state?.invoices??[]).filter(isActiveMistInvoice),orders=(w.state?.orders??[]).filter(o=>invoices.some(i=>i.orderId===o.id));
  return {title:'登记客诉案件',fields:[f('orderId','来源订单','select',{options:[{value:'',label:'请选择'},...orders.map(o=>({value:o.id,label:o.code+' · '+o.customer}))]}),...orders.map(o=>f('invoice:'+o.id,'来源发票','select',{options:[{value:'',label:'请选择'},...invoices.filter(i=>i.orderId===o.id).sort((a,b)=>a.code.localeCompare(b.code)).map(i=>({value:i.id,label:i.code}))],when:{key:'orderId',values:[o.id]}})),f('problem','客诉问题','textarea'),evidence],
   initialValues:{orderId:'',...Object.fromEntries(orders.map(o=>['invoice:'+o.id,''])),problem:'',fileId:''},
   submit:v=>w.command({type:'platform.claim.create',payload:{orderId:str(v,'orderId'),invoiceId:str(v,'invoice:'+str(v,'orderId')),problem:str(v,'problem'),fileIds:ids(v)}})};};
 if(editor&&editor.fields.length>3)return <ModuleEditorPage spec={editor} onClose={()=>setEditor(null)}/>;
 return <><ModuleWorkbench showWorkspaceError={false} title={uiText("售后索赔")} rows={rows} searchText={row=>JSON.stringify([row.code,row.problem,label[row.state]])} columns={[{key:'code',header:'案件',render:row=><Mono>{row.code}</Mono>},{key:'problem',header:'客诉问题',render:row=>row.problem},{key:'count',header:'处置',render:row=>row.dispositions.length+' 条'},{key:'state',header:'状态',render:row=>status(row.state)}]} create={can?claimCreateSpec():undefined} detail={detail} rowActions={[{label:'新增处置',disabled:row=>!can||['Cancelled','Closed'].includes(row.state),run:row=>newDisposition(row)},{label:'关闭已结清案件',disabled:row=>!can||row.state!=='Processing',confirmTitle:row=>`关闭案件 ${row.code}`,run:row=>w.command({type:'platform.claim.close',payload:{id:row.id}})},{label:'撤销案件',disabled:row=>!can||['Cancelled','Closed'].includes(row.state),run:row=>setEditor({title:'撤销客诉案件',fields:[f('reason','撤销原因','textarea')],initialValues:{reason:''},submit:v=>w.command({type:'platform.claim.cancel',payload:{id:row.id,reason:str(v,'reason')}})})}]} exportRows={(filtered=rows)=>downloadModuleCsv('客诉案件.csv',['案件','问题','状态','处置条数','登记时间'],filtered.map(row=>[row.code,row.problem,row.state,row.dispositions.length,row.createdAt]))}/><ModuleEditorDialog spec={editor} onClose={()=>setEditor(null)}/></>;
}
export function buildPlatformReport(state:NonNullable<ReturnType<typeof useMistWorkspace>['state']>,from='',to='',currency=''){const orders=state.orders.filter(o=>(!from||o.createdAt.slice(0,10)>=from)&&(!to||o.createdAt.slice(0,10)<=to)&&(!currency||o.currency===currency));const invoices=state.invoices.filter(i=>isRecognizedMistInvoice(i)&&orders.some(o=>o.id===i.orderId));return [...new Set(orders.map(o=>o.currency))].map(currency=>({id:currency,currency,orders:orders.filter(o=>o.currency===currency).length,amount:orders.filter(o=>o.currency===currency).reduce((s,o)=>s+mistMoneyMinor(o.amount),0)/100,invoiced:invoices.filter(i=>i.currency===currency).reduce((s,i)=>s+mistMoneyMinor(i.amount),0)/100,open:invoices.filter(i=>i.currency===currency).reduce((s,i)=>s+mistMoneyMinor(i.open),0)/100}));}
type DashboardTab='overview'|'team';
/** 业务全景；业务主管（客户管理主管权限）与所有者多一个“团队”页签，看下属名下在手的事并督办。 */
export function DashboardPage(){const w=usePlatform();const owner=w.workspace?.access?.canManageCompany??w.workspace?.access?.role!=='member',canTeam=owner||w.session.hasPermission('relations:admin');const weekly=w.route.section==='team-weekly',tab:DashboardTab=canTeam&&(w.route.section==='team'||weekly)?'team':'overview';
  const members=workspaceMembers(w.workspace,w.state,w.session.user),viewer={id:w.session.user?.id??'',owner};
  if(!w.state)return <MistPage><PageHeader title={uiText('业务全景')} actions={<Button disabled={w.loading} onClick={()=>void w.refresh()}>{uiText('刷新')}</Button>}/><ErrorNotice/><EmptyState title={uiText(w.loading?'正在读取业务数据':'业务数据未读取')} compact/></MistPage>;
  return <MistPage><PageHeader  title={uiText("业务全景")}/><ErrorNotice/>
    {canTeam&&<div className="mist-section"><Tabs<DashboardTab> value={tab} onChange={next=>w.go('dashboard',undefined,{section:next})} options={[{value:'overview',label:'业务全景'},{value:'team',label:'团队'}]}/></div>}
    {tab==='team'?(w.state?<TeamBoard state={w.state} members={members} viewer={viewer} can={w.session.hasPermission('relations:admin')} busy={w.loading||w.saving||!!w.pending} run={c=>w.isCurrent()?w.run(c):Promise.resolve(undefined)} go={(view,id,extra)=>w.go(view as any,id,extra as any)} key={weekly?'weekly':'team'} initialMode={weekly?'week':'now'} initialWeek={weekly?addBusinessDays(weekStartOf(today()),-7):undefined}/>:<EmptyState title={uiText("正在读取团队数据")} compact/>):<DashboardOverview/>}
  </MistPage>;}
function DashboardOverview(){const w=usePlatform();const active=w.state?.orders.filter(o=>o.governance?.status==='approved'&&!ORDER_FINISHED_STATES.includes(o.state))??[],due=w.state?.invoices.filter(i=>isOverdueMistInvoice(i,today()))??[],risks=w.platform?.risks.filter(r=>r.state!=='Resolved')??[];const late=w.state?buildOrderProgress(w.state,today()).filter(r=>r.status==='overdue'):[],aging=w.state?buildReceivableAging(w.state,today()):[];const agingByCurrency=[...new Set(aging.map(r=>r.currency))].map(currency=>({id:currency,currency,...Object.fromEntries([...AGING_BUCKETS.map(b=>b.key),'total'].map(k=>[k,aging.filter(r=>r.currency===currency).reduce((s,r)=>s+mistMoneyMinor((r as any)[k]),0)/100]))})) as Array<{id:string;currency:string}&Record<string,number>>;return <><StatGrid><StatCard icon={Package} label={uiText("履行中订单")} value={active.length} onClick={()=>w.go('orders')}/><StatCard icon={Package} label={uiText("逾期未完成订单")} value={late.length} onClick={()=>w.go('reports',undefined,{section:'orders'})}/><StatCard icon={Receipt} label={uiText("逾期未收发票")} value={due.length} onClick={()=>w.go('reports',undefined,{section:'aging'})}/><StatCard icon={ShieldCheck} label={uiText("待处理风险")} value={risks.length} onClick={()=>w.go('risks')}/><StatCard icon={Users} label={uiText("进行中客诉")} value={w.platform?.claims.filter(c=>!['Closed','Cancelled'].includes(c.state)).length??0} onClick={()=>w.go('claims')}/></StatGrid><section className="mist-section"><Card data-report-results><CardHeader title={uiText("订单履行")}/><DataTable rows={active} rowKey={r=>r.id} loading={w.loading} columns={[{key:'order',header:'订单',render:r=><SourceOrder id={r.id}/>},{key:'customer',header:'客户',render:r=>r.customer},{key:'due',header:'交期',render:r=>r.due},{key:'progress',header:'生产进度',render:r=><Meter segments={[{value:r.progress,tone:"accent"}]} caption={uiText(r.progress+"%")}/>},{key:'state',header:'当前状态',render:r=><Pill tone={r.tone}>{r.state}</Pill>}]} empty={<EmptyState title={uiText("没有履行中的订单")} description={uiText("业务数据建立后将在这里汇总。")}/>}/></Card></section><section className="mist-section"><Card><CardHeader title={uiText("应收账龄")} sub={uiText("截至 "+today()+" · 按币种分别统计")} tools={<Button variant="quiet" onClick={()=>w.go('reports',undefined,{section:'aging'})}>{uiText("查看明细")}<ArrowRight size={14}/></Button>}/><DataTable ariaLabel={uiText("应收账龄概览")} rows={agingByCurrency} rowKey={r=>r.id} columns={[{key:'currency',header:'币种',render:r=>r.currency},...AGING_BUCKETS.map(b=>({key:b.key,header:b.label,align:'right' as const,render:(r:Record<string,number|string>)=>money(Number(r[b.key]))})),{key:'total',header:'未收合计',align:'right',render:r=><b>{money(r.total)}</b>}]} empty={<EmptyState title={uiText("没有未收应收")} compact/>}/></Card></section></>;}
export function platformDataIssues(state:NonNullable<ReturnType<typeof useMistWorkspace>['state']>){const issues:Array<{id:string;kind:string;code:string;detail:string}>=[];for(const l of state.orderLines)if(!state.orders.some(o=>o.id===l.orderId))issues.push({id:'line:'+l.id,kind:'订单条目',code:l.style||l.name,detail:'关联订单不可见或不存在'});for(const i of state.invoices)if(!state.orders.some(o=>o.id===i.orderId))issues.push({id:'invoice:'+i.id,kind:'发票',code:i.code,detail:'关联订单不可见或不存在'});for(const a of state.allocations)if(!state.invoices.some(i=>i.id===a.invoiceId)||!state.receipts.some(r=>r.id===a.receiptId))issues.push({id:'allocation:'+a.id,kind:'核销明细',code:a.id,detail:'关联发票或到账流水不可见或不存在'});
 // fin57：采购无关联订单、离港出运无有效 CI、到账未归属公司账户（已登记账户时）。
 for(const p of state.fulfillment?.purchases??[])if(p.state!=='cancelled'&&!state.orders.some(o=>o.id===p.orderId))issues.push({id:'purchase:'+p.id,kind:'采购合同',code:p.code,detail:'关联订单不可见或不存在'});
 for(const x of state.fulfillment?.shipments??[])if(x.state==='departed'&&!(state.fulfillment?.documents??[]).some(d=>d.shipmentId===x.id&&d.type==='CI'&&d.status==='issued'))issues.push({id:'shipment:'+x.id,kind:'出运',code:x.code,detail:'已离港但没有有效的 CI'});
 if((state.bankAccounts??[]).length)for(const r of state.receipts)if(!r.accountId)issues.push({id:'receipt:'+r.id,kind:'到账流水',code:r.code,detail:'未归属公司银行账户'});
 return issues;}
export function DataCenterPage(){const w=usePlatform(),issues=w.state?platformDataIssues(w.state):[];const rows=w.state?[{id:'orders',name:'订单',count:w.state.orders.length,view:'orders'},{id:'customers',name:'客户',count:w.state.customers.length,view:'crm'},{id:'invoices',name:'发票',count:w.state.invoices.length,view:'invoices'},{id:'receipts',name:'到账流水',count:w.state.receipts.length,view:'payment-vouchers'},{id:'products',name:'数字档案（产品）',count:w.state.market?.products?.length??0,view:'products'},{id:'suppliers',name:'供应商',count:w.state.market?.suppliers?.length??0,view:'suppliers'},{id:'purchases',name:'采购合同',count:w.state.fulfillment?.purchases?.length??0,view:'procurement'},{id:'shipments',name:'出运',count:w.state.fulfillment?.shipments?.length??0,view:'shipments'},{id:'documents',name:'单据',count:w.state.fulfillment?.documents?.length??0,view:'document-center'},{id:'files',name:'附件',count:w.state.files.length,view:''}]:[];return <MistPage><PageHeader title={uiText("数据中心")} actions={<Button icon={RefreshCw} loading={w.loading} onClick={()=>void w.refresh()}>{uiText("刷新数据")}</Button>}/><ErrorNotice/><StatGrid><StatCard icon={Building2} label={uiText("本公司")} value={w.workspace?.name??'—'}/><StatCard icon={Database} label={uiText("数据版本")} value={w.workspace?.revision??'—'}/><StatCard icon={ShieldCheck} label={uiText("关联问题")} value={issues.length}/></StatGrid><section className="mist-section mist-grid"><Card className="mist-col-6"><CardHeader title={uiText("业务数据")} tools={<Button size="sm" icon={Download} disabled={!issues.length} onClick={()=>downloadModuleCsv(`数据关联问题-${w.workspace?.revision??''}.csv`,['对象','标识','问题'],issues.map(r=>[r.kind,r.code,r.detail]))}>{uiText('导出问题清单')}</Button>}/><DataTable ariaLabel={uiText('业务数据')} rows={rows} rowKey={r=>r.id} columns={[{key:'name',header:'对象',render:r=>r.name},{key:'count',header:'记录数',align:'right',render:r=>r.count},{key:'view',header:'来源',render:r=>r.view?<Button variant="quiet" onClick={()=>w.go(r.view)}>{uiText("查看")}<ArrowRight size={14}/></Button>:null}]}/></Card><Card className="mist-col-6"><CardHeader title={uiText("关联完整性")}/><DataTable ariaLabel={uiText('关联完整性')} rows={issues} rowKey={r=>r.id} columns={[{key:'kind',header:'对象',render:r=>r.kind},{key:'code',header:'标识',render:r=><Mono>{r.code}</Mono>},{key:'detail',header:'问题',render:r=>r.detail}]} empty={<EmptyState title={uiText("已检查关联没有发现问题")} compact/>}/></Card></section><section className="mist-section"><Card><CardHeader title={uiText("最近业务记录")}/><DataTable ariaLabel={uiText('最近业务记录')} rows={(w.state?.events??[]).slice(0,30)} rowKey={r=>r.id} columns={[{key:'time',header:'时间',render:r=>businessWhen(r.at)},{key:'actor',header:'操作人',render:r=>r.actor},{key:'text',header:'事实',render:r=>r.text}]} empty={<EmptyState title={uiText("尚无业务记录")} description={uiText("完成业务操作后显示。")} compact/>}/></Card></section></MistPage>;}
export function BusinessToolsPage(){const w=usePlatform();const shortcuts=([['pricing','退税美元定价'],['bom','成本与利润核算'],['invoices','商业发票'],['payment-vouchers','收款核销'],['reports','业务报表']] as const).filter(([view])=>w.session.canAccessView(view as View));const [input,setInput]=React.useState(''),[from,setFrom]=React.useState('m'),[to,setTo]=React.useState('yd');const factors:Record<string,number>={m:1,yd:0.9144,cm:0.01,in:0.0254};const value=input.trim()!==''&&Number.isFinite(Number(input))&&Number(input)>=0?Number(input)*factors[from]/factors[to]:null;return <MistPage><PageHeader title={uiText("业务工具")}/><section className="mist-grid"><Card className="mist-col-6"><CardHeader title={uiText("长度换算")}/><div className="mist-card-body"><FormGrid><Field label={uiText("原始长度")}><TextInput aria-label={uiText("原始长度")} type="number" min={0} value={input} onChange={e=>setInput(e.target.value)}/></Field><Field label={uiText("原单位")}><Select aria-label={uiText("原单位")} value={from} options={Object.keys(factors).map(s=>({value:s,label:s}))} onChange={e=>setFrom(e.target.value)}/></Field><Field label={uiText("目标单位")}><Select aria-label={uiText("目标单位")} value={to} options={Object.keys(factors).map(s=>({value:s,label:s}))} onChange={e=>setTo(e.target.value)}/></Field></FormGrid><SummaryBar items={[{label:'换算结果',value:value===null?'输入非负长度':money(value,4)+' '+to}]}/></div></Card><BusinessCalculators rates={(w.state?.fxPeriodRates??[]).filter(r=>!r.voided)}/>{shortcuts.length>0&&<Card className="mist-col-6"><CardHeader title={uiText("常用业务计算")}/><div className="mist-card-body"><div className="mist-row" style={{flexWrap:'wrap'}}>{shortcuts.map(([view,label])=><Button key={view} icon={view==='pricing'?Calculator:undefined} onClick={()=>w.go(view)}>{uiText(label)}</Button>)}</div></div></Card>}</section></MistPage>;}
function xiaozhuSuggestions(state:ReturnType<typeof useMistWorkspace>['state']):string[]{
  if(!state)return XIAOZHU_PROMPTS;
  const today=businessToday(),soon=shiftCalendarDay(today,3);
  const due=state.orders.filter(o=>o.due&&o.due.slice(0,10)<=soon&&!ORDER_FINISHED_STATES.includes(o.state)).length,over=state.orders.filter(o=>o.due&&o.due.slice(0,10)<today&&!ORDER_FINISHED_STATES.includes(o.state)).length;
  const unmatched=state.receipts.filter(r=>r.state==='unmatched').length,unread=(state.email?.messages??[]).filter(m=>m.folder==='inbox'&&!m.read).length;
  const list=[over?`有 ${over} 张订单已过交期，逐张说明原因和下一步`:due?`${due} 张订单交期临近，按风险排序`:'',unmatched?`核对 ${unmatched} 笔未匹配的到账，给出匹配建议`:'',unread?`整理 ${unread} 封未读邮件，列出要回复的`:'','汇总我今天要处理的事'].filter(Boolean);
  return list.length>1?list:XIAOZHU_PROMPTS;
}
const XIAOZHU_PROMPTS=['哪些订单交期临近，需要优先跟进？','总结引用订单的当前进展和风险','列出未收款发票，按金额从高到低','起草一段给客户的出运进度说明'];
const ASSISTANT_SOURCE_KIND_BY_VIEW = new Map([
  ['orders/detail','orders'], ['invoices','invoices'], ['risks','risks'], ['crm','customers'],
  ['procurement','purchases'], ['shipments','shipments'], ['development/detail','developments'],
]);
function matchesReadOnlySource(source: unknown, selectedIds: readonly string[]): boolean {
  if (!source || typeof source !== 'object') return false;
  const {id,label,view,entityId} = source as Record<string,unknown>;
  const kind = typeof view === 'string' ? ASSISTANT_SOURCE_KIND_BY_VIEW.get(view) : undefined;
  return !!kind && typeof id === 'string' && typeof label === 'string' && typeof entityId === 'string'
    && id === kind + ':' + entityId && selectedIds.includes(id);
}
const NO_ASSISTANT_FILES: File[] = [];
const NO_ASSISTANT_ATTACHMENT_REFS: AssistantAttachmentRef[] = [];

function threadCitationScroller(thread:HTMLElement){
  for(let node:HTMLElement|null=thread;node&&node!==document.documentElement;node=node.parentElement){
    if(node.scrollHeight>node.clientHeight&&/^(?:auto|scroll|overlay|hidden)$/.test(getComputedStyle(node).overflowY))return node;
  }
  return document.scrollingElement;
}

type ReportDraftOrigin={scope:string;taskId:string};
type AssistantDraftEditor={spec:ModuleEditorSpec;origin?:ReportDraftOrigin};

function canDraftVoiceAnswer(task:AgentTaskView|undefined, conversationId:string, questionId:string) {
  if (!task || task.conversationId!==conversationId || task.contentRestricted || !task.canControl
    || (task.state!=='waiting_human' && task.state!=='paused') || task.waitingProposalIds.length) return false;
  const question=task.questions?.find(item=>!item.answeredAt);
  return question?.id===questionId && !question.worksheetChoiceNames?.length
    && !taskAttachmentChoicesForQuestion(question,task.attachments)?.choices.length
    && !taskVisualPdfPageChoices(question,task.attachments,'').length;
}

export function AssistantPage(){
  const nav=useNav(),tasksOpen=nav.route.section==='tasks'||nav.route.section==='agent';
  const rulesRoute=nav.route.section==='automations';
  const readOnlyRoute=nav.route.section==='read-only';
  const originTaskId=nav.route.section==='task-origin'?nav.route.id:undefined;
  const w=usePlatform(),[kind,setKind]=React.useState('orders'),[query,setQuery]=React.useState(''),[editor,setEditor]=useRouteDraft<AssistantDraftEditor|null>(null);
  const hasWorkspace=!!w.workspace?.id;
  const scope=w.session.sessionKey+':'+(w.workspace?.id??'');
  const conversation=useAssistantConversation(scope);
  const {messages,setMessages,setFiles,setMissingLocalFiles,setAttachmentRefs,inactiveDrafts,switchDraft,clearDraft,answerDrafts,setAnswerDraft,discardAnswerDrafts,taskControlRequests,controlStorageScope,workLogExpanded,setWorkLogExpanded}=conversation;
  const question=readOnlyRoute?conversation.readOnlyQuestion:conversation.question;
  const setQuestion=readOnlyRoute?conversation.setReadOnlyQuestion:conversation.setQuestion;
  const selected=readOnlyRoute?conversation.readOnlySelected:conversation.selected;
  const setSelected=readOnlyRoute?conversation.setReadOnlySelected:conversation.setSelected;
  const files=readOnlyRoute?NO_ASSISTANT_FILES:conversation.files;
  const missingLocalFiles=readOnlyRoute?0:conversation.missingLocalFiles;
  const attachmentRefs=readOnlyRoute?NO_ASSISTANT_ATTACHMENT_REFS:conversation.attachmentRefs;
  const mailAttachmentRefs=React.useMemo(()=>selected.flatMap(source=>source.id.startsWith('emails:')
    ? (source.mailFileIds??[]).map(fileId=>({messageId:source.id.slice('emails:'.length),fileId}))
    : []),[selected]);
  const visibleMailAttachments=(messageId:string)=>{
    if(!w.session.hasPermission('emails:read'))return [];
    const message=w.state?.email?.messages.find(item=>item.id===messageId);
    return (message?.attachments??[]).flatMap(attachment=>{
      if(attachment.omitted||!attachment.fileId)return [];
      const file=w.state?.files?.find(item=>item.id===attachment.fileId);
      return file&&isTaskAttachment(file.name)&&file.size>0&&file.size<=TASK_ATTACHMENT_BYTES?[file]:[];
    });
  };
  const selectedMailFiles=mailAttachmentRefs.map(({messageId,fileId})=>{
    const file=visibleMailAttachments(messageId).find(item=>item.id===fileId);
    return {fileId,name:file?.name??uiText('原件读取权限已变化'),size:file?.size??0};
  });
  const hasUnavailableMailFile=selectedMailFiles.some(file=>file.size===0);
  const [configuration,setConfiguration]=React.useState<{configured:boolean;models?:string[];subscription?:{provider:'chatgpt';connected:boolean}}|null>(null),[checking,setChecking]=React.useState(false),[busy,setBusy]=React.useState(false),[error,setError]=useRouteDraft('');
  const [navOpen,setNavOpen]=React.useState(()=>{try{return localStorage.getItem('mist.xiaozhu.nav')!=='0';}catch{return true;}}),[navDrawer,setNavDrawer]=React.useState(false),[confirmOpen,setConfirmOpen]=React.useState(false),[atBottom,setAtBottom]=React.useState(true),atBottomRef=React.useRef(true),scrollRef=React.useRef<HTMLDivElement>(null);
  const [automations,setAutomations]=React.useState(false),[automationSeed,setAutomationSeed]=React.useState(''),[newRule,setNewRule]=React.useState(0),[proposalId,setProposalId]=React.useState(''),[picker,setPicker]=React.useState<false|'keyboard'|'button'>(false),[drafts,setDrafts]=useRouteDraft<{scope:string;id?:string}|null>(null);
  const rulesOpen=!readOnlyRoute&&!tasksOpen&&(rulesRoute||automations);
  const active=React.useRef<AbortController|null>(null),generation=React.useRef(0),live=React.useRef(''),sendLock=React.useRef(false),field=React.useRef<HTMLTextAreaElement>(null),end=React.useRef<HTMLDivElement>(null);
  const composerDock=React.useRef<HTMLDivElement>(null);
  const clickedCitation=React.useRef<HTMLButtonElement|null>(null);
  const restoredCitation=React.useRef<Route['sourcePosition']>(undefined);
  const originRead=React.useRef<AbortController|undefined>(undefined);
  const originHandled=React.useRef('');
  const [originResult,setOriginResult]=React.useState<{operation:string;status:'opened'|'unavailable'}>();
  const [originAttempt,setOriginAttempt]=React.useState(0);
  const [originFocus,setOriginFocus]=React.useState<{conversationId:string;taskId:string}>();
  const [openedOrigin,setOpenedOrigin]=React.useState<{scope:string;conversationId:string}>();
  live.current=scope;
  const ids=selected.map(s=>s.id),canChat=w.session.hasPermission('ai:chat');
  const originOperation=originTaskId&&canChat?JSON.stringify([scope,originTaskId,originAttempt]):undefined;
  const resolvedOrigin=originResult?.operation===originOperation?originResult?.status:undefined;
  const originStatus=originOperation&&resolvedOrigin!=='opened'?(resolvedOrigin??'loading'):undefined;
  const toast=useToast(),convKey='mist.xiaozhu.conversation:'+scope;
  const readConv=()=>{
    const fresh=newConversationId();
    try {
      const own=sessionStorage.getItem(convKey);
      if(own)return own;
      const remembered=localStorage.getItem(convKey)??fresh;
      sessionStorage.setItem(convKey,remembered);
      return remembered;
    }catch{return fresh;}
  };
  const [conversationId,setConversationIdState]=React.useState(readConv);
  React.useEffect(()=>{setConversationIdState(readConv());},[convKey]);
  const openConversation=(id:string, fromTaskOrigin=false)=>{
    if(originRead.current&&originTaskId)originHandled.current=JSON.stringify([scope,originTaskId,originAttempt]);
    originRead.current?.abort();
    originRead.current=undefined;
    setOriginResult(undefined);
    setOriginFocus(undefined);
    setOpenedOrigin(undefined);
    switchDraft(conversationId,id);
    try{sessionStorage.setItem(convKey,id);localStorage.setItem(convKey,id);}catch{/* 本页状态仍可切换 */}
    setConversationIdState(id);
    setNavDrawer(false);
    setStatusChoices(undefined);
    setAttachmentIssue(undefined);
    if(originTaskId&&!fromTaskOrigin)nav.go('assistant');
  };
  const attachmentScope=scope+':'+conversationId;
  const [attachmentIssue,setAttachmentIssue]=React.useState<{scope:string;message:string;reference?:true}>();
  const currentAttachmentIssue=attachmentIssue?.scope===attachmentScope?attachmentIssue:undefined;
  const [taskPreview,setTaskPreview]=React.useState<{scope:string;taskId:string;fileId:string;target?:TaskAttachmentTarget}>();
  const liveConversation=React.useRef(conversationId);liveConversation.current=conversationId;
  const legacyTargets=React.useRef(new Map<string,string>());
  React.useEffect(()=>{legacyTargets.current.clear();},[scope]);
  const addFiles=(incoming:File[])=>{
    if(!incoming.length)return;
    const message=localAttachmentSelectionIssue([...files,...attachmentRefs,...selectedMailFiles],incoming);
    setAttachmentIssue(message?{scope:attachmentScope,message}:undefined);
    if(!message){
      setFiles([...files,...incoming]);
      setMissingLocalFiles(count=>Math.max(0,count-incoming.length));
    }
  };
  const reuseAttachment=(task:AgentTaskView,file:TaskAttachment)=>{
    if(task.conversationId!==conversationId||task.contentRestricted||task.state==='access_changed'
      ||attachmentRefs.some(ref=>ref.fileId===file.id)||mailAttachmentRefs.some(ref=>ref.fileId===file.id))return false;
    const message=attachmentSelectionSizeIssue([...files,...attachmentRefs,...selectedMailFiles],[file]);
    setAttachmentIssue(message?{scope:attachmentScope,message,reference:true}:undefined);
    if(message)return false;
    setAttachmentRefs([...attachmentRefs,{taskId:task.id,fileId:file.id,name:file.name,size:file.size}]);
    if(!picker)field.current?.focus();
    return true;
  };
  const cowork=useXiaozhuCowork(w.workspace?.id,scope,canChat&&!readOnlyRoute,conversationId,originTaskId,taskControlRequests,controlStorageScope);
  const draftBusy=busy&&(!cowork.busy||cowork.submittingHere);
  React.useEffect(()=>{
    if(!answerDrafts.size)return;
    const tasks=new Map(cowork.all.map(task=>[task.id,task]));
    discardAnswerDrafts(({taskId,questionId})=>{
      const task=tasks.get(taskId);
      return !!task&&(!!task.contentRestricted||!task.canControl||task.questions?.some(question=>question.id===questionId&&!!question.answeredAt)===true);
    });
  },[answerDrafts,cowork.all,discardAnswerDrafts]);
  const uncheckedAttachments=React.useMemo(()=>attachmentRefs.filter(ref=>ref.needsVerification),[attachmentRefs]);
  const [attachmentCheckFailure,setAttachmentCheckFailure]=React.useState<string>();
  const [attachmentCheckAttempt,retryAttachmentCheck]=React.useReducer((attempt:number)=>attempt+1,0);
  const attachmentCheck=React.useRef({read:cowork.refreshTask,track:cowork.track});
  const attachmentCheckFailures=React.useRef<{
    scope:string; attempt:number; tasks:Map<string,'retry'|'unavailable'>;
  }>(undefined);
  attachmentCheck.current={read:cowork.refreshTask,track:cowork.track};
  React.useEffect(()=>{
    if(attachmentCheckFailures.current?.scope!==attachmentScope||attachmentCheckFailures.current.attempt!==attachmentCheckAttempt)
      attachmentCheckFailures.current={scope:attachmentScope,attempt:attachmentCheckAttempt,tasks:new Map()};
    if(!w.workspace?.id||!canChat||cowork.loading||cowork.error||!uncheckedAttachments.length)return;
    const failures=attachmentCheckFailures.current.tasks;
    const taskIds=[...new Set(uncheckedAttachments.map(ref=>ref.taskId))];
    // A partial restoration rerenders the draft. Keep known failures until an explicit retry or a transient reconnect.
    let active:{controller:AbortController;taskIds:string[]}|undefined;
    const verify=(reconnected=false)=>{
      if(active||!navigator.onLine)return;
      const pending=taskIds.filter(id=>!failures.has(id)||reconnected&&failures.get(id)==='retry');
      if(!pending.length)return;
      const request={controller:new AbortController(),taskIds:pending};
      active=request;
      setAttachmentCheckFailure(undefined);
      const {read,track}=attachmentCheck.current;
      void Promise.allSettled(pending.map(taskId=>read(taskId,request.controller.signal))).then(results=>{
        if(active!==request||request.controller.signal.aborted||live.current!==scope||liveConversation.current!==conversationId)return;
        active=undefined;
        const originalTasks=new Map<string,AgentTaskView>();
        results.forEach((result,index)=>{
          const taskId=pending[index];
          if(result.status==='fulfilled'&&result.value)originalTasks.set(taskId,result.value);
          const status=Number(result.status==='rejected'?(result.reason as {status?:number}|null)?.status:undefined);
          const retry=result.status==='rejected'&&(!Number.isFinite(status)||status===0||status===408||status===429||status>=500);
          failures.set(taskId,retry?'retry':'unavailable');
        });
        const restored=new Map<string,AssistantAttachmentRef>();
        const authorizedTasks=new Set<AgentTaskView>();
        for(const ref of uncheckedAttachments){
          const {taskId,fileId}=ref;
          const task=originalTasks.get(taskId);
          if(!task||task.conversationId!==conversationId||task.executor!=='platform'||task.automationId||task.contentRestricted||task.state==='access_changed')continue;
          const file=task.attachments?.find(item=>item.id===fileId);
          if(!file?.name||!Number.isSafeInteger(file.size)||file.size<=0||file.size>TASK_ATTACHMENT_BYTES)continue;
          restored.set(fileId,{...taskAttachmentRefPayload(ref),name:file.name,size:file.size});
          authorizedTasks.add(task);
        }
        if(restored.size){
          for(const task of authorizedTasks)track(task);
          setAttachmentRefs(refs=>refs.map(ref=>ref.needsVerification?(restored.get(ref.fileId)??ref):ref));
        }
        if(restored.size!==uncheckedAttachments.length)setAttachmentCheckFailure(attachmentScope);
      });
    };
    const disconnect=()=>{
      if(active){
        for(const id of active.taskIds)failures.set(id,'retry');
        active.controller.abort();
        active=undefined;
      }
      setAttachmentCheckFailure(attachmentScope);
    };
    const reconnect=()=>verify(true);
    window.addEventListener('offline',disconnect);
    window.addEventListener('online',reconnect);
    if(navigator.onLine)verify();
    else disconnect();
    return()=>{
      window.removeEventListener('offline',disconnect);
      window.removeEventListener('online',reconnect);
      active?.controller.abort();
      active=undefined;
    };
  },[attachmentScope,attachmentCheckAttempt,canChat,conversationId,cowork.loading,cowork.error,scope,setAttachmentRefs,uncheckedAttachments,w.workspace?.id]);
  const restrictedTaskIds=new Set(cowork.tasks.filter(task=>task.contentRestricted).map(task=>task.id));
  const hasRestrictedAttachment=attachmentRefs.some(ref=>restrictedTaskIds.has(ref.taskId));
  const handledRecoveries=React.useRef(new Set<string>());
  const recoveredSubmission=cowork.recoveredSubmissions.filter(entry=>(entry.sourceConversationId??entry.conversationId)===conversationId).at(-1);
  const taskText=formatTaskQuestion(question,selected);
  React.useEffect(()=>{
    const unhandled=cowork.recoveredSubmissions.filter(entry=>(entry.sourceConversationId??entry.conversationId)===conversationId
      &&!handledRecoveries.current.has(entry.requestId));
    if(!unhandled.length)return;
    let cancelled=false;
    void (async()=>{
      try {
        const intentRefs=selectedTaskIntentRefs(selected);
        const draftKey=submissionDraftKey(taskText,intentRefs,mailAttachmentRefs);
        const candidates=unhandled.filter(entry=>entry.draftKey===draftKey);
        const fingerprint=candidates.length
          ? await submissionFingerprint(conversationId,taskText,intentRefs,attachmentRefs.map(taskAttachmentRefPayload),files,mailAttachmentRefs)
          : undefined;
        if(cancelled)return;
        for(const entry of unhandled)handledRecoveries.current.add(entry.requestId);
        const matched=fingerprint===undefined?undefined:candidates.find(entry=>matchesRecoveredDraft(entry,fingerprint,files.length>0,conversation.localFileRevision));
        if(!matched)return;
        clearDraft(conversationId,conversationId);
        if(matched.conversationId&&matched.conversationId!==conversationId)openConversation(matched.conversationId);
      } catch { /* A changed or unverifiable draft stays in the composer. */ }
    })();
    return()=>{cancelled=true;};
  },[cowork.recoveredSubmissions,conversationId,taskText,selected,files,attachmentRefs,mailAttachmentRefs,conversation.localFileRevision,clearDraft]);
  const showTaskHistory=canChat&&!readOnlyRoute&&(cowork.available||cowork.tasks.length>0);
  const index=React.useMemo(()=>recordIndex(w.state),[w.state]),automationRules=useAutomationRules(w.workspace?.id,showTaskHistory,rulesOpen),meta=useConversationMeta(w.workspace?.id,showTaskHistory),conversations=React.useMemo(()=>conversationsOf(cowork.tasks,meta.items),[cowork.tasks,meta.items]),current=conversations.find(c=>c.id===conversationId)??(openedOrigin?.scope===scope&&openedOrigin.conversationId===conversationId?conversationsOf(cowork.tasks.filter(task=>task.conversationId===conversationId))[0]:undefined),visibleTasks=showTaskHistory?(current?.tasks??[]):[],proposals=(w.state?.agentProposals??[]).filter(p=>p.state==='pending'),voice=usePersonalAgentVoice(scope+':'+(canChat&&!readOnlyRoute),w.workspace?.id,cowork.track,conversationId,canChat&&!readOnlyRoute?controlStorageScope:undefined),inCall=voiceInCall(voice);
  const knownPendingProposals = new Set(proposals.map(proposal => proposal.id));
  const missingConfirmationIds = [...new Set(visibleTasks.flatMap(task => task.state === 'waiting_human' && !task.contentRestricted
    ? task.waitingProposalIds.filter(id => !knownPendingProposals.has(id)) : []))].sort();
  const missingConfirmationKey = missingConfirmationIds.length ? JSON.stringify([attachmentScope,missingConfirmationIds]) : '';
  const refreshedConfirmations = React.useRef('');
  const refreshingConfirmations = React.useRef<string | undefined>(undefined);
  const refreshConfirmations = React.useCallback(() => {
    if (w.loading || w.saving || refreshingConfirmations.current === scope || !w.isCurrent()) return false;
    refreshingConfirmations.current = scope;
    void w.refresh().catch(() => {}).finally(() => {
      if (refreshingConfirmations.current === scope) refreshingConfirmations.current = undefined;
    });
    return true;
  }, [scope,w.loading,w.saving,w.refresh,w.isCurrent]);
  React.useEffect(() => {
    if (!missingConfirmationKey) { refreshedConfirmations.current = ''; return; }
    if (w.loading || w.saving || refreshedConfirmations.current === missingConfirmationKey) return;
    if (refreshConfirmations()) refreshedConfirmations.current = missingConfirmationKey;
  }, [missingConfirmationKey,w.loading,w.saving,refreshConfirmations]);
  const originActions=React.useRef({refreshTask:cowork.refreshTask,openConversation,go:nav.go});
  originActions.current={refreshTask:cowork.refreshTask,openConversation,go:nav.go};
  React.useEffect(()=>{
    if(!originTaskId){originHandled.current='';setOriginResult(undefined);return;}
    const operation=originOperation;
    if(!operation||!w.workspace?.id||originHandled.current===operation)return;
    const controller=new AbortController();
    const retryOnReconnect=()=>{
      if(navigator.onLine&&live.current===scope&&originHandled.current===operation){
        window.removeEventListener('online',retryOnReconnect);
        setOriginAttempt(value=>value+1);
      }
    };
    const unavailable=(reconnect:boolean)=>{
      originRead.current=undefined;
      originHandled.current=operation;
      setOriginResult({operation,status:'unavailable'});
      if(reconnect)window.addEventListener('online',retryOnReconnect);
    };
    const cleanup=()=>{
      window.removeEventListener('online',retryOnReconnect);
      controller.abort();
      if(originRead.current===controller)originRead.current=undefined;
    };
    if(!navigator.onLine){
      unavailable(true);
      return cleanup;
    }
    originRead.current=controller;
    void originActions.current.refreshTask(originTaskId,controller.signal,{retainOrigin:true}).then(task=>{
      if(!task||controller.signal.aborted||originRead.current!==controller)return;
      originRead.current=undefined;
      originHandled.current=operation;
      if(task.executor!=='platform'||task.automationId||!task.conversationId||task.state==='access_changed'){
        originActions.current.go('assistant',originTaskId,{section:'tasks'});
        return;
      }
      atBottomRef.current=false;
      setAtBottom(false);
      originActions.current.openConversation(task.conversationId,true);
      setOriginResult({operation,status:'opened'});
      setOpenedOrigin({scope,conversationId:task.conversationId});
      setOriginFocus({conversationId:task.conversationId,taskId:task.id});
    }).catch(error=>{
      if(originRead.current===controller&&!controller.signal.aborted){
        const status=(error as {status?:number})?.status;
        unavailable(![401,403,404].includes(status??0)&&(!navigator.onLine||status===0));
      }
    });
    return cleanup;
  },[originTaskId,originOperation,w.workspace?.id,scope]);
  const newConversation=()=>{
    if(readOnlyRoute){
      setMessages([]);setQuestion('');setSelected([]);
      requestAnimationFrame(()=>field.current?.focus());
      return;
    }
    const unsubmitted = cowork.available
      ? [...inactiveDrafts.keys()].reverse().find(id=>id!==cowork.submittingConversationId
        &&!cowork.pendingConversationIds.has(id)&&!conversations.some(conversation=>conversation.id===id))
      : undefined;
    openConversation(unsubmitted??newConversationId());
    requestAnimationFrame(()=>field.current?.focus());
  };
  const pickingAttachments=!readOnlyRoute&&kind==='attachments';
  const showOriginals=!!(picker&&pickingAttachments)||attachmentRefs.length>0;
  const labeledOriginals=React.useMemo(()=>{
    if(!showOriginals)return [];
    const availableOriginals=new Map<string,{task:AgentTaskView;file:TaskAttachment}>();
    for(const task of [...visibleTasks].reverse()){
      if(task.conversationId!==conversationId||task.contentRestricted||task.state==='access_changed')continue;
      for(const file of task.attachments??[]){
        if(!availableOriginals.has(file.id))availableOriginals.set(file.id,{task,file});
      }
    }
    const originals=[...availableOriginals.values()];
    const labels=taskAttachmentLabels(originals.map(({file})=>file));
    return originals.map(({task,file},index)=>({task,file,displayName:labels[index]}));
  },[showOriginals,visibleTasks,conversationId]);
  const originalNames=new Map(labeledOriginals.map(({file,displayName})=>[file.id,displayName]));
  const attachmentKeyword=query.trim().toLocaleLowerCase();
  const attachmentChoices=picker&&pickingAttachments
    ? labeledOriginals.filter(({file})=>file.name.toLocaleLowerCase().includes(attachmentKeyword)):[];
  const previewTask=!originStatus&&taskPreview?.scope===attachmentScope
    ?visibleTasks.find(task=>task.id===taskPreview.taskId&&!task.contentRestricted&&task.state!=='access_changed'):undefined;
  const previewFiles=previewTask?.attachments??[];
  const previewIndex=previewFiles.findIndex(file=>file.id===taskPreview?.fileId);
  const previewFile=previewFiles[previewIndex];
  React.useEffect(()=>{
    // Restoring a report or returning to a workspace requires a fresh preview action.
    if(taskPreview&&!previewFile)setTaskPreview(current=>current===taskPreview?undefined:current);
  },[taskPreview,previewFile]);
  const previewAttachment=(task:AgentTaskView,file:TaskAttachment,target?:TaskAttachmentTarget)=>{
    setTaskPreview({scope:attachmentScope,taskId:task.id,fileId:file.id,target});
  };
  const checkAttachmentAccess=useTaskAttachmentAccessCheck(attachmentScope,visibleTasks,(id,signal)=>cowork.refreshTask(id,signal,{requireCurrent:true}));
  const downloadVisibleAttachment=useTaskAttachmentDownloads(attachmentScope,visibleTasks,(id,file,signal)=>
    checkAttachmentAccess(id,signal,()=>w.downloadTaskAttachment(id,file,signal)));
  const downloadAttachment=async(task:AgentTaskView,file:TaskAttachment)=>{
    try { await downloadVisibleAttachment(task.id,file); }
    catch (problem) { if(live.current===scope)toast(problem instanceof Error?problem.message:uiText('附件读取失败'),'bad'); }
  };
  const request=async(path:string,init:RequestInit={})=>{const result=await fetch(path,{...init,headers:{...apiService.getAuthHeaders(),...(init.headers as Record<string,string>??{})},credentials:'include'});const body=await result.json().catch(()=>null);if(!result.ok)throw new Error(body?.error?.message??body?.message??'助手请求未完成');if(!body)throw new Error('助手没有返回可核对的结果');return body;};
  const check=React.useCallback(async()=>{if(!w.workspace?.id)return;const epoch=++generation.current,bound=scope;setChecking(true);setError('');try{const result=await request('/api/mist/workspaces/'+encodeURIComponent(w.workspace.id)+'/assistant/status');const status=result.status??result;if(typeof status.configured!=='boolean')throw new Error('模型配置状态响应无效');if(live.current===bound&&generation.current===epoch)setConfiguration(status);}catch(e){if(live.current===bound&&generation.current===epoch)setError(e instanceof Error?e.message:'无法读取模型配置');}finally{if(live.current===bound&&generation.current===epoch)setChecking(false);}},[w.workspace?.id,scope]);
  React.useEffect(()=>{active.current?.abort();active.current=null;sendLock.current=false;generation.current++;setConfiguration(null);setError('');setBusy(false);setPicker(false);if(readOnlyRoute)setKind(old=>old==='attachments'?'orders':old);void check();return()=>{active.current?.abort();generation.current++;};},[scope,check,readOnlyRoute]);
  const canReferenceMail=!readOnlyRoute&&w.session.hasPermission('emails:read');
  const sourceKind=kind==='emails'&&!canReferenceMail?'orders':kind;
  const SOURCE_SCOPE:Record<string,string>={orders:'orders:read',invoices:'invoices:read',risks:'risk:read',customers:'relations:read',purchases:'procurement:read',shipments:'shipments:read',developments:'products:read',emails:'emails:read'};
  const canReadSource=w.session.hasPermission(SOURCE_SCOPE[sourceKind]||'risk:read');
  const sourceQuery=query.trim().toLowerCase();
  const mailSources=sourceKind==='emails'&&canReferenceMail?(w.state?.email?.messages??[]).map(message=>({
    id:'emails:'+message.id,entityId:message.id,label:message.subject||uiText('无主题'),
    detail:[message.from.name,message.from.address,message.at&&businessWhen(message.at)].filter(Boolean).join(' · '),view:'emails',
  })):[];
  const data=(sourceKind==='emails'?mailSources:sourceKind==='customers'?(w.state?.customers??[]).map(c=>({id:'customers:'+c.id,entityId:c.id,label:c.name,detail:[c.country,c.grade].filter(Boolean).join(' · '),view:'crm'})):sourceKind==='purchases'?(w.state?.fulfillment.purchases??[]).filter(p=>p.state!=='cancelled').map(p=>({id:'purchases:'+p.id,entityId:p.id,label:p.code+' · '+p.supplier,detail:p.description,view:'procurement'})):sourceKind==='shipments'?(w.state?.fulfillment.shipments??[]).filter(x=>x.state!=='cancelled').map(x=>({id:'shipments:'+x.id,entityId:x.id,label:x.code+' · '+x.customer,detail:x.state,view:'shipments'})):sourceKind==='developments'?(w.state?.devs??[]).map(d=>({id:'developments:'+d.id,entityId:d.id,label:d.code+' · '+d.name,detail:d.state,view:'development/detail'})):sourceKind==='orders'?(w.state?.orders??[]).map(o=>({id:'orders:'+o.id,entityId:o.id,label:o.code+' · '+o.customer,detail:o.state+' · '+money(o.amount)+' '+o.currency,view:'orders/detail'})):sourceKind==='invoices'?(w.state?.invoices??[]).map(i=>({id:'invoices:'+i.id,entityId:i.id,label:i.code+' · '+i.customer,detail:'未收 '+money(i.open)+' '+i.currency,view:'invoices'})):(w.platform?.risks??[]).map(r=>({id:'risks:'+r.id,entityId:r.id,label:r.title,detail:label[r.state],view:'risks'}))).filter(r=>canReadSource&&(!sourceQuery||(r.label+' '+r.detail).toLowerCase().includes(sourceQuery)));
  const toggle=(r:{id:string;label:string})=>setSelected(list=>list.some(s=>s.id===r.id)?list.filter(s=>s.id!==r.id):list.length>=12?list:[...list,{id:r.id,label:r.label}]);
  const removeMailAttachment=(fileId:string)=>setSelected(list=>list.map(source=>source.mailFileIds?.includes(fileId)
    ? {...source,mailFileIds:source.mailFileIds.filter(id=>id!==fileId)} : source));
  const toggleMailAttachment=(sourceId:string,file:TaskAttachment)=>{
    if(mailAttachmentRefs.some(ref=>ref.fileId===file.id)){
      removeMailAttachment(file.id);
      setAttachmentIssue(undefined);
      return;
    }
    const message=attachmentRefs.some(ref=>ref.fileId===file.id)?uiText('引用附件重复')
      :attachmentSelectionSizeIssue([...files,...attachmentRefs,...selectedMailFiles],[file]);
    setAttachmentIssue(message?{scope:attachmentScope,message,reference:true}:undefined);
    if(!message)setSelected(list=>list.map(source=>source.id===sourceId
      ? {...source,mailFileIds:[...(source.mailFileIds??[]),file.id]}:source));
  };
  const addSourceFromSearch = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.repeat || !sourceQuery || draftBusy) return;
    if (pickingAttachments) {
      if (!cowork.available || cowork.loading || cowork.error || cowork.hasMore
        || uncheckedAttachments.length || attachmentChoices.length !== 1) return;
      const [choice] = attachmentChoices;
      event.preventDefault();
      if (reuseAttachment(choice.task, choice.file)) setPicker(false);
      return;
    }
    if (w.loading || data.length !== 1 || selected.length >= 12) return;
    const [source] = data;
    if (ids.includes(source.id)) return;
    event.preventDefault();
    toggle(source);
    setPicker(false);
  };
  // 早期无编号的对话继续提问时换一个新编号，避免新提问因时间间隔被归到别处而从眼前消失。
  const sendTarget=()=>{
    if(!current?.legacy)return conversationId;
    const target=legacyTargets.current.get(conversationId)??newConversationId();
    legacyTargets.current.set(conversationId,target);
    return target;
  };
  // A stored task can still be reviewed with the worker offline. A text-only model cannot continue its task thread.
  const useTaskThread=!readOnlyRoute&&(cowork.available||visibleTasks.length>0);
  const readOnlyHistory=useReadOnlyAssistantHistory(messages,scope,w.workspace?.id,w.workspace?.revision,canChat&&!useTaskThread&&!cowork.checkingAvailability);
  const visibleMessages=readOnlyHistory.visible;
  React.useEffect(()=>{if(visibleMessages.length||busy)end.current?.scrollIntoView?.({block:'end',behavior:'smooth'});},[visibleMessages.length,busy]);
  const taskCreationUnavailable=!cowork.checkingAvailability&&!cowork.available&&visibleTasks.length>0;
  const [statusCheck,setStatusCheck]=React.useState<{scope:string;taskId:string;named?:boolean}>();
  const [statusChoices,setStatusChoices]=React.useState<{scope:string;ids:string[]}>();
  const unfinishedTasks=visibleTasks.filter(task=>!task.contentRestricted&&(COWORK_ACTIVE.includes(task.state)||task.state==='paused'));
  const statusTarget=unfinishedTasks.length===1 ? unfinishedTasks[0]
    : unfinishedTasks.length===0 ? visibleTasks.filter(task=>!isCurrentTaskStatusQuestion(splitRequest(task.instructions))).at(-1)
    : undefined;
  const statusQuestion=!files.length&&!attachmentRefs.length&&!selected.length&&isCurrentTaskStatusQuestion(question);
  const statusTask=statusQuestion ? statusTarget : undefined;
  const ambiguousStatus=statusQuestion&&unfinishedTasks.length>1;
  const activeStatusChoices=!readOnlyRoute&&statusChoices?.scope===attachmentScope?statusChoices:undefined;
  const checkedTask=statusCheck?.scope===attachmentScope ? visibleTasks.find(task=>task.id===statusCheck.taskId) : undefined;
  const canAsk=!missingLocalFiles&&!uncheckedAttachments.length&&!hasRestrictedAttachment&&!hasUnavailableMailFile&&!cowork.checkingReceipt&&!cowork.checkingAvailability&&(!(files.length||attachmentRefs.length||mailAttachmentRefs.length)||cowork.available)&&!taskCreationUnavailable&&!cowork.error&&(cowork.available||!!configuration?.configured);
  const ready=!originStatus&&!busy&&!cowork.loading&&hasWorkspace&&canChat&&!!question.trim()&&(!!statusTask||ambiguousStatus||canAsk);
  const checkCurrentTask=async(taskId:string,named=false)=>{
    const controller=new AbortController();
    active.current=controller;sendLock.current=true;setBusy(true);setError('');
    try {
      const checked=await cowork.refreshTask(taskId,controller.signal,{requireCurrent:true});
      if(checked&&live.current===scope&&liveConversation.current===conversationId){
        setStatusCheck({scope:attachmentScope,taskId,named});setQuestion('');
        setStatusChoices(undefined);
      }
    } catch {
      if(!controller.signal.aborted&&live.current===scope&&liveConversation.current===conversationId)setError('任务暂时无法核对');
    } finally {
      if(active.current===controller){active.current=null;sendLock.current=false;if(live.current===scope)setBusy(false);}
    }
  };
  const send=async()=>{
    if(!ready||sendLock.current)return;
    setAttachmentIssue(undefined);
    if(statusTask){await checkCurrentTask(statusTask.id);return;}
    setStatusCheck(undefined);
    if(ambiguousStatus){
      setError('');
      setStatusChoices({scope:attachmentScope,ids:unfinishedTasks.map(task=>task.id)});
      return;
    }
    if(!readOnlyRoute&&cowork.available&&canChat){
      if(sendLock.current||busy||!question.trim())return;
      sendLock.current=true;
      setBusy(true);
      const text=taskText;
      try {
        const target=sendTarget();
        const refs=attachmentRefs.map(taskAttachmentRefPayload);
        atBottomRef.current=true;
        const sent=await cowork.send(text,visibleTasks,target,selectedTaskIntentRefs(selected),files,refs,conversation.localFileRevision,mailAttachmentRefs);
        if(sent&&live.current===scope){
          voice.followTask(sent);
          clearDraft(conversationId,liveConversation.current);
          if(sent.conversationId&&sent.conversationId!==conversationId&&liveConversation.current===conversationId)openConversation(sent.conversationId);
        }
      } catch(problem) {
        if(live.current===scope)setError(problem instanceof Error?problem.message:'任务引用格式无效');
      } finally {
        sendLock.current=false;
        if(live.current===scope)setBusy(false);
      }
      return;
    }
    if(sendLock.current||busy||!question.trim()||!w.workspace?.id||!configuration?.configured||!canChat)return;
    const bound=scope,controller=new AbortController(),content=question.trim(),sent=ids;
    const history=visibleMessages.slice(-8).map(message=>({
      role:message.role,content:message.content.slice(0,2000),...(message.role==='assistant'?{contextToken:message.contextToken}:{}),
    }));
    active.current=controller;sendLock.current=true;setBusy(true);setError('');
    try {
      const result=await request('/api/mist/workspaces/'+encodeURIComponent(w.workspace.id)+'/assistant',{
        method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json','X-Bambook-Locale':interfaceLocale()},
        body:JSON.stringify({message:content,history,sourceIds:sent}),
      });
      if(result.mode!=='read_only'||typeof result.text!=='string'||!result.text.trim()||!Number.isSafeInteger(result.revision)
        ||typeof result.contextToken!=='string'||!result.contextToken.length||result.contextToken.length>8192
        ||!Array.isArray(result.sources)||result.sources.some((source:unknown)=>!matchesReadOnlySource(source,sent)))throw new Error('助手响应格式无效');
      if(live.current===bound&&active.current===controller&&!controller.signal.aborted){
        readOnlyHistory.remember(result.contextToken);
        setMessages(previous=>[...previous,{role:'user',content},{role:'assistant',content:result.text,sources:result.sources,revision:result.revision,truncated:!!result.truncated,contextToken:result.contextToken}]);
        if(liveConversation.current===conversationId)setQuestion('');
      }
    } catch(e) {
      if(live.current===bound&&active.current===controller&&!(e instanceof Error&&e.name==='AbortError'))setError(e instanceof Error?e.message:'模型调用失败');
    } finally {
      if(active.current===controller){active.current=null;sendLock.current=false;if(live.current===bound)setBusy(false);}
    }
  };
  const retryBlocked=busy||cowork.loading||!!cowork.error||inCall||missingLocalFiles>0
    ||!!(question.trim()||selected.length||files.length||attachmentRefs.length);
  const retryTask=(task:AgentTaskView)=>{
    if(retryBlocked||sendLock.current||!cowork.available)return;
    if(task.attachments?.length&&task.conversationId!==conversationId)return;
    const request=splitRequest(task.instructions);
    const refs=task.intentRefs??[];
    const footer=refs.length?/\n（引用业务记录：([^\n]+)）$/u.exec(request):null;
    const sourceLabels=footer?.[1].split('、');
    setQuestion(footer?request.slice(0,footer.index):request);
    setSelected(refs.map((ref,i)=>({
      id:ref.kind+':'+ref.id,
      label:ref.kind==='emails'
        ? (w.state?.email?.messages.find(message=>message.id===ref.id)?.subject||uiText('邮件'))
        : (sourceLabels?.length===refs.length?sourceLabels[i]:undefined)??index.find(record=>record.id===ref.id)?.text??ref.id,
    })));
    setAttachmentRefs((task.attachments??[]).map(file=>({taskId:task.id,fileId:file.id,name:file.name,size:file.size,preserveScope:true})));
    setStatusCheck(undefined);
    setError('');
    field.current?.focus();
  };
  const reportDraftAccess=React.useRef({scope:attachmentScope,canChat,visibleTasks,editor});
  reportDraftAccess.current={scope:attachmentScope,canChat,visibleTasks,editor};
  const canUseReportDraft=(origin:ReportDraftOrigin)=>{
    const current=reportDraftAccess.current;
    return current.canChat&&current.scope===origin.scope
      &&current.visibleTasks.some(task=>task.id===origin.taskId&&!task.contentRestricted&&task.state!=='access_changed');
  };
  const visibleEditor=editor&&(!editor.origin||canUseReportDraft(editor.origin))?editor:null;
  React.useEffect(()=>{
    if(editor?.origin&&!visibleEditor)setEditor(current=>current===editor?null:current);
  },[editor,visibleEditor,setEditor]);
  const draft=(content:string,task?:AgentTaskView)=>{
    const origin=task?{scope:attachmentScope,taskId:task.id}:undefined;
    if(origin&&!canUseReportDraft(origin))return;
    const next:AssistantDraftEditor={origin,spec:{
      title:'保存可审阅草稿',fields:[f('title','标题'),
        f('orderId','关联订单','select',{required:false,options:[{value:'',label:'不关联订单'},...orderOptions(w.state)]}),
        f('content','草稿内容','textarea')],
      initialValues:{title:'',orderId:'',content},
      openRecoveredRecord:id=>{
        if(!id||!w.isCurrent()||live.current!==scope||reportDraftAccess.current.editor!==next
          ||origin&&!canUseReportDraft(origin))return;
        setDrafts({scope,id});
      },
      submit:v=>{
        if(origin&&(reportDraftAccess.current.editor!==next||!canUseReportDraft(origin)||!w.isCurrent()))
          throw new Error('权限已变化');
        return w.command({type:'platform.assistant.saveDraft',payload:{title:str(v,'title'),content:str(v,'content'),orderId:str(v,'orderId')}});
      },
    }};
    setEditor(next);
  };
  const saved=w.platform?.assistantDrafts??[];
  const draftView=drafts?.scope===scope?drafts:null;
  const visibleSavedDrafts=draftView?.id?saved.filter(item=>item.id===draftView.id):saved;
  const acknowledgement=w.commandRecovery;
  const recoveredDraftReceipt=acknowledgement?.commandType==='platform.assistant.saveDraft'
    &&acknowledgement.workspaceId===w.workspace?.id&&acknowledgement.actorId===w.session.user?.id?acknowledgement:undefined;
  const recoveredDraft=recoveredDraftReceipt?.resultId?saved.find(item=>item.id===recoveredDraftReceipt.resultId):undefined;
  const offerRecoveredDraft=!!recoveredDraftReceipt&&!visibleEditor&&!draftView&&!w.pending;
  React.useEffect(()=>{
    if(drafts&&!draftView)setDrafts(current=>current===drafts?null:current);
  },[drafts,draftView,setDrafts]);
  const status=cowork.checkingAvailability?<Pill tone="neutral">{uiText('正在检查任务服务')}</Pill>:taskCreationUnavailable?<Pill tone="warn">{uiText("暂不可交办")}</Pill>:configuration?.configured?<Pill tone="ai">{uiText(configuration.subscription?.connected?'平台模型已连接':'服务器模型已配置')}</Pill>:configuration?<Pill tone="warn">{uiText("模型未连接")}</Pill>:<Pill>{uiText(checking?'正在读取模型配置':'尚未核实模型配置')}</Pill>;
  const hint=selected.length ? `已引用 ${selected.length} / 12 个来源` : '';
  const running=cowork.all.filter(t=>!t.contentRestricted&&['queued','running','waiting_time','waiting_condition'].includes(t.state)).length;
  const toggleNav=()=>{if(typeof window!=='undefined'&&window.matchMedia?.('(max-width: 1100px)').matches){setNavDrawer(true);return;}setNavOpen(v=>{const n=!v;try{localStorage.setItem('mist.xiaozhu.nav',n?'1':'0');}catch{/* 只在本页记住 */}return n;});};
  const pendingCommand=w.pending?.command;
  const pendingProposalId=pendingCommand?.type==='agent.proposal.confirm'||pendingCommand?.type==='agent.proposal.reject'
    ? pendingCommand.payload.id : undefined;
  const pendingProposalKey=JSON.stringify([attachmentScope,pendingProposalId,w.pending?.requestId,pendingCommand?.type]);
  const pendingProposalBinding=React.useRef({key:pendingProposalKey});
  if(pendingProposalBinding.current.key!==pendingProposalKey)pendingProposalBinding.current={key:pendingProposalKey};
  const [missingProposalReceipt,setMissingProposalReceipt]=React.useState<{key:string}>();
  const pendingProposalVisible=!!pendingProposalId&&proposals.some(proposal=>proposal.id===pendingProposalId)
    &&visibleTasks.some(task=>task.waitingProposalIds.includes(pendingProposalId));
  const decide=async(id:string,confirm:boolean)=>{
    if(w.saving||w.pending||w.pendingCreate||!w.isCurrent())return;
    try {
      await w.run({type:confirm?'agent.proposal.confirm':'agent.proposal.reject',payload:{id}},
        {expectedRevision:w.workspace?.revision});
      if(live.current!==scope||!w.isCurrent())return;
      if(liveConversation.current===conversationId)toast(uiText(confirm?'已确认，小竹继续办理':'已拒绝'));
      void cowork.reload();
    } catch (problem) {
      if(live.current===scope&&liveConversation.current===conversationId
        &&!(problem as {mistPendingCommand?:unknown})?.mistPendingCommand)
        toast(problem instanceof Error?problem.message:'操作未完成，请重试','bad');
    }
  };
  const checkCommandReceipt=async(requestId:string):Promise<'confirmed'|'missing'|'unknown'>=>{
    let missing=false;
    const receipt=await w.recover({requestId,receiptOnly:true,onMissingReceipt:()=>{missing=true;}});
    return receipt?'confirmed':missing?'missing':'unknown';
  };
  const recoverProposal=async(id:string)=>{
    const requestId=w.pending?.requestId;
    if(!requestId||id!==pendingProposalId||w.saving||!w.isCurrent())return;
    const binding=pendingProposalBinding.current;
    try {
      const outcome=await checkCommandReceipt(requestId);
      if(live.current!==scope||!w.isCurrent())return;
      if(outcome==='confirmed')void cowork.reload();
      else if(pendingProposalBinding.current===binding){
        setMissingProposalReceipt(outcome==='missing'?binding:undefined);
        setProposalId(id);
      }
    } catch (problem) {
      if(live.current===scope&&liveConversation.current===conversationId)
        toast(problem instanceof Error?problem.message:'操作未完成，请重试','bad');
    }
  };
  const hasThread=!originStatus&&(useTaskThread?visibleTasks.length>0:visibleMessages.length>0||busy);
  const unread=useXiaozhuUnreadReports(scope,w.session.user?.id,w.workspace?.id,
    canChat&&!readOnlyRoute&&!cowork.loading&&!cowork.error,conversationId,conversations,cowork.historyObservedAt);
  const [renaming,setRenaming]=React.useState<string|undefined>(undefined),[removing,setRemoving]=React.useState<string|undefined>(undefined);
  const rename=(id:string,title:string)=>{void meta.save(id,{title}).catch(e=>toast(e instanceof Error?e.message:'未能改名','bad'));};
  const remove=async(id:string)=>{setRemoving(undefined);try{await meta.save(id,{hidden:true});if(id===conversationId)newConversation();toast(uiText('已从列表移除'));}catch(e){toast(e instanceof Error?e.message:'未能移除','bad');}};
  const returnToLatest=()=>{
    const el=scrollRef.current;
    if(!el)return;
    if(getComputedStyle(el).overflowY==='visible'&&end.current?.scrollIntoView){
      end.current.scrollIntoView({block:'start',inline:'nearest'});
      return;
    }
    el.scrollTo?.({top:el.scrollHeight,behavior:'smooth'});
    field.current?.focus({preventScroll:true});
  };
  // 执行中跟随新步骤；长回答完成后，从提问和第一行读起。
  const follow=()=>{const el=scrollRef.current;if(!el)return;const turns=el.querySelectorAll('.mist-xz-turn'),last=turns[turns.length-1] as HTMLElement|undefined;const bottom=el.scrollHeight-el.clientHeight;if(last&&['queued','running'].includes(last.dataset.taskState??'')){el.scrollTop=Math.max(0,bottom);return;}const start=last?last.getBoundingClientRect().top-el.getBoundingClientRect().top+el.scrollTop-16:bottom;el.scrollTop=Math.max(0,Math.min(bottom,start));};
  const threadKey=visibleTasks.map(t=>t.id+t.updatedAt).join()+visibleMessages.length+busy;
  const openThreadSource=(view:string,id:string,target?:RouteTarget)=>{
    if(!view)return;
    const button=clickedCitation.current,region=scrollRef.current;
    const body=button?.closest('.mist-xz-md');
    const taskId=body?.closest<HTMLElement>('[data-task-id]')?.dataset.taskId;
    const task=visibleTasks.find(item=>item.id===taskId&&!item.contentRestricted&&item.state!=='access_changed');
    if(button&&body&&region?.contains(button)&&task){
      const recordKey=button.dataset.reportRecord;
      const citation=reportCitationButtons(body,recordKey).indexOf(button);
      const scroller=threadCitationScroller(region);
      const top=scroller&&scroller!==document.scrollingElement?scroller.getBoundingClientRect().top:0;
      const offset=button.getBoundingClientRect().top-top;
      if(citation>=0)rememberMistSource(readMistRoute(),{view:'assistant',scope,conversationId,taskId:task.id,
        version:task.version,updatedAt:task.updatedAt,citation,offset,recordKey});
    }
    w.go(view,id,target);
  };
  const sourcePosition=nav.route.sourcePosition;
  const returnedPosition=sourcePosition?.view==='assistant'&&sourcePosition.scope===scope
    &&sourcePosition.conversationId===conversationId&&Number.isFinite(sourcePosition.offset)?sourcePosition:undefined;
  const returnedTask=returnedPosition&&visibleTasks.find(item=>item.id===returnedPosition.taskId&&!item.contentRestricted
    &&item.state!=='access_changed'&&item.version===returnedPosition.version&&item.updatedAt===returnedPosition.updatedAt);
  const returnedTaskId=returnedTask?.id;
  React.useLayoutEffect(()=>{
    if(!returnedTaskId||!returnedPosition||returnedPosition===restoredCitation.current)return;
    // Opening a task origin can add or remove a loading row above the report.
    if(originTaskId&&(originStatus==='loading'||openedOrigin?.scope!==scope||openedOrigin.conversationId!==conversationId))return;
    const region=scrollRef.current;
    const turn=Array.from(region?.querySelectorAll<HTMLElement>('[data-task-id]')??[]).find(node=>node.dataset.taskId===returnedTaskId);
    const body=turn?.querySelector('.mist-xz-md');
    const button=body&&reportCitationButtons(body,returnedPosition.recordKey)[returnedPosition.citation];
    if(!region||!button)return;
    atBottomRef.current=false;
    const align=()=>{
      const scroller=threadCitationScroller(region);
      const top=scroller&&scroller!==document.scrollingElement?scroller.getBoundingClientRect().top:0;
      const delta=button.getBoundingClientRect().top-top-returnedPosition.offset;
      if(Math.abs(delta)<1)return;
      if(scroller?.scrollTo)scroller.scrollTo({top:scroller.scrollTop+delta,behavior:'instant'});
      else if(scroller)scroller.scrollTop+=delta;
      else button.scrollIntoView?.({block:'nearest'});
    };
    let observer:ResizeObserver|undefined;
    const inputs=['pointerdown','keydown','wheel','touchstart'];
    const stopAnchoring=()=>{
      observer?.disconnect();
      for(const input of inputs)window.removeEventListener(input,stopAnchoring,true);
      button.removeEventListener('blur',stopAnchoring);
    };
    const frame=requestAnimationFrame(()=>{
      if(!button.isConnected)return;
      align();
      button.focus({preventScroll:true});
      restoredCitation.current=returnedPosition;
      // Header/status rows may still resize. Keep the citation in place until the person resumes reading.
      if(typeof ResizeObserver!=='undefined'&&document.activeElement===button){
        observer=new ResizeObserver(align);
        observer.observe(region.closest('.mist-xz')??region);
        observer.observe(region);
        for(const input of inputs)window.addEventListener(input,stopAnchoring,{capture:true,once:true});
        button.addEventListener('blur',stopAnchoring,{once:true});
      }
    });
    return()=>{cancelAnimationFrame(frame);stopAnchoring();};
  },[returnedPosition,returnedTaskId,originTaskId,originStatus,openedOrigin,scope,conversationId]);
  React.useEffect(()=>{
    if(!originFocus||originFocus.conversationId!==conversationId)return;
    const region=scrollRef.current;
    const turn=Array.from(region?.querySelectorAll<HTMLElement>('[data-task-id]')??[]).find(node=>node.dataset.taskId===originFocus.taskId);
    if(!region||!turn)return;
    // A history entry with an exact citation takes precedence over the usual jump to task start.
    const body=turn.querySelector('.mist-xz-md');
    if(returnedPosition&&returnedTask?.id===originFocus.taskId&&body
      &&reportCitationButtons(body,returnedPosition.recordKey)[returnedPosition.citation]){setOriginFocus(undefined);return;}
    // Narrow Mist layouts scroll the document instead of the thread.
    if(getComputedStyle(region).overflowY==='visible'&&typeof turn.scrollIntoView==='function')turn.scrollIntoView({block:'start',inline:'nearest'});
    else region.scrollTop+=turn.getBoundingClientRect().top-region.getBoundingClientRect().top-16;
    setOriginFocus(undefined);
  },[originFocus,conversationId,threadKey,returnedPosition,returnedTask]);
  React.useEffect(()=>{if(atBottomRef.current)requestAnimationFrame(follow);},[threadKey]);
  // 回答排版、卡片展开等会在渲染后改变高度；停在底部时跟着到底。
  React.useEffect(()=>{const el=scrollRef.current,content=el?.firstElementChild;if(!el||!content||typeof ResizeObserver==='undefined')return;const watch=new ResizeObserver(()=>{if(atBottomRef.current)follow();});watch.observe(content);return()=>watch.disconnect();},[hasThread]);
  React.useEffect(()=>{
    const region=scrollRef.current,dock=composerDock.current,sentinel=end.current;
    if(!hasThread||!region||!dock||!sentinel||typeof window.matchMedia!=='function')return;
    const narrow=window.matchMedia('(max-width: 760px)');
    const update=()=>{
      if(!narrow.matches)return;
      const visibleEnd=Math.min(dock.getBoundingClientRect().top,window.innerHeight);
      setAtBottom(sentinel.getBoundingClientRect().top<=visibleEnd+1);
    };
    const resizeMode=()=>{if(narrow.matches)update();else setAtBottom(atBottomRef.current);};
    const sizes=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(update);
    sizes?.observe(region);
    sizes?.observe(dock);
    window.addEventListener('scroll',update,{capture:true,passive:true});
    window.addEventListener('resize',update);
    narrow.addEventListener?.('change',resizeMode);
    update();
    return()=>{
      sizes?.disconnect();
      window.removeEventListener('scroll',update,true);
      window.removeEventListener('resize',update);
      narrow.removeEventListener?.('change',resizeMode);
    };
  },[hasThread]);
  const runningTasks=visibleTasks.filter(t=>['queued','running'].includes(t.state)&&t.canControl);
  const canStartTaskVoice=canChat&&cowork.available&&!cowork.loading&&!cowork.error&&!busy&&!inCall;
  const spoken=voice.unconfirmedSpeech;
  const currentVoiceDraft=React.useRef({ spoken, answerDrafts });
  currentVoiceDraft.current={ spoken, answerDrafts };
  const voiceDraftRequest=React.useRef<AbortController|undefined>(undefined);
  const [checkingVoiceDraft,setCheckingVoiceDraft]=React.useState(false);
  React.useEffect(()=>{
    setCheckingVoiceDraft(false);
    return ()=>{
      voiceDraftRequest.current?.abort();
      voiceDraftRequest.current=undefined;
    };
  },[attachmentScope,readOnlyRoute,spoken]);
  const fillVoiceQuestion=async(text:string, taskId:string, questionId:string)=>{
    if (voiceDraftRequest.current) return;
    const request=new AbortController();
    voiceDraftRequest.current=request;
    setCheckingVoiceDraft(true);
    const current=()=>!request.signal.aborted&&live.current===scope
      &&liveConversation.current===conversationId&&currentVoiceDraft.current.spoken===spoken;
    try {
      const task=await cowork.refreshTask(taskId,request.signal,{requireCurrent:true});
      if (!current()) return;
      const draft=currentVoiceDraft.current.answerDrafts.get(taskAnswerDraftKey(taskId,questionId));
      if (!canDraftVoiceAnswer(task,conversationId,questionId)||draft?.text||draft?.files.length) {
        toast(uiText('原问题已变化，请核对后回答'),'bad');
        return;
      }
      setAnswerDraft(taskId,questionId,text);
      voice.clearUnconfirmedSpeech();
      const original=Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-task-id]')??[])
        .find(element=>element.dataset.taskId===taskId);
      original?.querySelector<HTMLInputElement>('.mist-xz-answer input')?.focus();
    } catch {
      if (current()) toast(uiText('暂时无法核对原问题'),'bad');
    } finally {
      if (voiceDraftRequest.current===request) {
        voiceDraftRequest.current=undefined;
        setCheckingVoiceDraft(false);
      }
    }
  };
  const copyVoiceDraft=async(text:string)=>{
    try {
      if (!navigator.clipboard) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
      if (currentVoiceDraft.current.spoken===spoken) toast(uiText('已复制'));
    } catch {
      if (currentVoiceDraft.current.spoken===spoken) toast(uiText('复制失败，请手动选择文字'),'bad');
    }
  };
  let voiceDraftAction:React.ComponentProps<typeof XiaozhuComposer>['voiceDraftAction'];
  if (spoken && canStartTaskVoice && !readOnlyRoute && !cowork.busy) {
    if (spoken.target===null && spoken.text.length<=TASK_INSTRUCTION_LIMIT
      && !question && !files.length && !attachmentRefs.length && !selected.length && !cowork.hasPendingSubmission) {
      voiceDraftAction={ label:'填入输入框',run:()=>{
        setQuestion(current=>current||spoken.text);
        voice.clearUnconfirmedSpeech();
        field.current?.focus();
      } };
    } else if (spoken.target?.questionId && spoken.text.length<=2000) {
      const { taskId, questionId }=spoken.target;
      const task=visibleTasks.find(item=>item.id===taskId);
      const draft=answerDrafts.get(taskAnswerDraftKey(taskId,questionId));
      const control=cowork.controls[taskId];
      if (canDraftVoiceAnswer(task,conversationId,questionId) && !draft?.text && !draft?.files.length
        && !control?.busy && !control?.answerQuestionToCheck && !control?.answerReceiptPending) {
        voiceDraftAction={ label:'填入原问题', checking:checkingVoiceDraft,
          run:()=>void fillVoiceQuestion(spoken.text,taskId,questionId) };
      }
    }
  }
  // The composer stop button is only unambiguous for one running task while the composer is idle.
  const composerStopTask=runningTasks.length===1&&cowork.available&&!busy&&!inCall&&!question.trim()?runningTasks[0]:undefined;
  const visibleAttachmentRefs=attachmentRefs.map(ref=>{
    if(ref.needsVerification)return {...ref,name:uiText('未核对的原附件')};
    if(restrictedTaskIds.has(ref.taskId))return {...ref,name:uiText('原件读取权限已变化')};
    const task=visibleTasks.find(item=>item.id===ref.taskId&&item.conversationId===conversationId
      &&!item.contentRestricted&&item.state!=='access_changed');
    const file=task?.attachments?.find(item=>item.id===ref.fileId);
    return {...ref,name:originalNames.get(ref.fileId)??ref.name,
      preview:task&&file?()=>previewAttachment(task,file):undefined};
  });
  const composer=<XiaozhuComposer value={question} onChange={setQuestion} onSend={()=>void send()} onLatest={hasThread&&!atBottom?returnToLatest:undefined} ready={ready} busy={draftBusy} submissionStatus={cowork.busy?uiText(cowork.submittingHere?'正在提交任务':'另一对话正在提交'):undefined} working={!!composerStopTask} stopping={!!composerStopTask&&cowork.controls[composerStopTask.id]?.busy} onStop={active.current?()=>active.current?.abort():composerStopTask?()=>void cowork.cancel(composerStopTask):undefined} sources={selected} onRemoveSource={toggle} onAttach={trigger=>setPicker(trigger??'button')} files={files} missingLocalFiles={missingLocalFiles} onDiscardMissingFiles={()=>setMissingLocalFiles(0)} attachmentError={currentAttachmentIssue?.message} onAddFiles={!readOnlyRoute&&cowork.available&&!uncheckedAttachments.length?addFiles:undefined} onRemoveFile={index=>{setAttachmentIssue(undefined);setFiles(files.filter((_,i)=>i!==index));}} attachmentRefs={[...visibleAttachmentRefs,...selectedMailFiles]} onRemoveAttachmentRef={fileId=>{
      setAttachmentIssue(undefined);
      if(mailAttachmentRefs.some(ref=>ref.fileId===fileId))removeMailAttachment(fileId);
      else setAttachmentRefs(refs=>refs.filter(ref=>ref.fileId!==fileId));
    }} voice={voice} voiceDraftAction={voiceDraftAction} onCopySpeech={text=>void copyVoiceDraft(text)} voiceAvailable={!readOnlyRoute&&cowork.available&&(!cowork.loading&&!cowork.error||inCall)} field={field} placeholder={uiText(!canChat?'当前账号无模型助手权限':!hasWorkspace?w.loading?'正在读取公司业务…':'等待公司业务数据':readOnlyRoute?'向小竹提问':'问小竹，或交代一件事')} disabled={!canChat||!hasWorkspace}/>;
  const pendingOnlyConversations=[...cowork.pendingConversationIds].filter(id=>
    !conversations.some(item=>item.id===id)&&!meta.items.some(item=>item.id===id&&item.hidden))
    .map(id=>({id,title:(id===conversationId?question:inactiveDrafts.get(id)?.question)?.trim().split('\n')[0].slice(0,32)
      ||uiText('提交结果待核对')}));
  const leftNav=<XiaozhuNav conversations={conversations} pendingReceipts={cowork.pendingConversationIds}
    pendingOnlyConversations={pendingOnlyConversations} activeId={conversationId} onSelect={openConversation} onNew={newConversation} confirmCount={proposals.length} runningCount={running} ruleCount={automationRules.rules.filter(r=>r.enabled).length} draftCount={saved.length} onOpenConfirm={()=>{setNavDrawer(false);setConfirmOpen(true);}} onOpenTasks={()=>{setNavDrawer(false);nav.go('assistant',undefined,{section:'tasks'});}} onOpenRules={()=>{setNavDrawer(false);setAutomations(true);}} onOpenDrafts={()=>{setNavDrawer(false);setDrafts({scope});}} unread={unread} renaming={renaming?.startsWith('nav:')?renaming.slice(4):undefined} setRenaming={id=>setRenaming(id?'nav:'+id:undefined)} onRename={rename} onRemove={id=>setRemoving(id)} hasMore={cowork.hasMore} loadingMore={cowork.loadingMore} moreError={cowork.moreError} onLoadMore={()=>void cowork.loadMore()}/>;
  return <MistPage><ErrorNotice inlinePending={pendingProposalVisible}/>
    {offerRecoveredDraft&&(recoveredDraft?<Banner tone="ok" title={uiText('原操作已保存')} actions={<Button onClick={()=>{
      if(w.isCurrent()&&live.current===scope)setDrafts({scope,id:recoveredDraft.id});
    }}>{uiText('查看原草稿')}</Button>}/>:<Banner tone="warn" title={uiText('草稿已不可见')}/>)}
    <XiaozhuAutomations key={scope} scopeKey={scope} open={rulesOpen} onClose={()=>{setAutomations(false);setAutomationSeed('');if(rulesRoute)nav.go('assistant');}} workspaceId={w.workspace?.id} seed={automationSeed} newRule={newRule} returnRuleId={rulesRoute?(nav.route.automationId??nav.route.id):undefined} returnTaskId={rulesRoute&&nav.route.automationId?nav.route.id:undefined}/><XiaozhuTasks refreshSignal={cowork.tasks.length} open={tasksOpen} onClose={()=>nav.go('assistant')} onTaskUpdate={cowork.applyTaskUpdate}/><AgentProposalDialog incomingAccess={w.workspace?.developmentIncomingAccess} referenceAccess={w.workspace?.developmentReferenceAccess} taskClosePlans={w.workspace?.developmentTaskClosePlans} commercialSampleLoanSources={w.workspace?.commercialSampleLoanSources} canConfirmShippingBasis={w.session.hasPermission('products:write')} state={w.state} scopeKey={attachmentScope} onRejection={w.dismissError} proposal={proposals.find(p=>p.id===proposalId)} onClose={()=>{setMissingProposalReceipt(undefined);setProposalId('');}} run={(command,options)=>w.run(command,options)} pendingRequestId={pendingProposalId===proposalId?w.pending?.requestId:undefined} pendingDecision={pendingProposalId!==proposalId?undefined:pendingCommand?.type==='agent.proposal.reject'?'reject':'confirm'}
    missingOriginalReceipt={missingProposalReceipt===pendingProposalBinding.current}
    onReplayOriginal={async requestId=>{setMissingProposalReceipt(undefined);return !!await w.recover({requestId});}}
    onRecoverOriginal={requestId=>{setMissingProposalReceipt(undefined);return checkCommandReceipt(requestId);}} onDone={message=>{toast(uiText(message));void cowork.reload();}}/>
    <Drawer open={navDrawer} onClose={()=>setNavDrawer(false)} title={uiText('对话列表')} tone="ai">{leftNav}</Drawer>
    <Drawer open={confirmOpen} onClose={()=>setConfirmOpen(false)} title={uiText('待我确认')} tone="ai"><XiaozhuProposalList proposals={proposals} onOpen={id=>{setConfirmOpen(false);setProposalId(id);}}/></Drawer>
    <Dialog open={!!removing} onClose={()=>setRemoving(undefined)} title={uiText('从列表移除这段对话？')} description={uiText('办理记录和待确认事项仍会保留。')} tone="warn" footer={<><Button variant="quiet" onClick={()=>setRemoving(undefined)}>{uiText('取消')}</Button><Button variant="danger" onClick={()=>removing&&void remove(removing)}>{uiText('移除')}</Button></>}/>
    <div className="mist-xz" data-nav={showTaskHistory&&navOpen||undefined}>
      {showTaskHistory&&navOpen&&<aside className="mist-xz-side">{leftNav}</aside>}
      <div className="mist-xz-main">
        <div className="mist-xz-head"><h1 className="mist-sr-only">{uiText('小竹')}</h1>{showTaskHistory&&<IconButton className="mist-xz-navtoggle" icon={navOpen?PanelLeftClose:PanelLeftOpen} label={uiText('对话列表')} aria-pressed={navOpen} onClick={toggleNav}/>}{!cowork.available&&status}{!cowork.available&&<IconButton icon={RefreshCw} label={uiText("检查模型配置")} disabled={checking||busy} onClick={()=>void check()}/>}{cowork.available&&hasThread&&current&&(renaming==='head:'+current.id?<span className="mist-xz-headtitle"><TitleEditor initial={current.title} onDone={title=>{setRenaming(undefined);if(title)rename(current.id,title);}}/></span>:<span className="mist-xz-headtitle"><span title={current.title}>{current.title}</span><ActionMenu icon={ChevronDown} label={uiText('对话操作')} items={[{label:'重命名',icon:PenLine,onSelect:()=>setRenaming('head:'+current.id)},{label:'从列表移除',icon:Trash2,tone:'bad',onSelect:()=>setRemoving(current.id)}]}/></span>)}<span className="mist-spacer"/>
          {cowork.available&&hasThread&&<IconButton className="mist-xz-newicon" icon={SquarePen} label={uiText('新对话')} onClick={newConversation}/>}
          {!readOnlyRoute&&showTaskHistory&&messages.length>0&&<Button variant="quiet" onClick={()=>nav.go('assistant',undefined,{section:'read-only'})}>{uiText('只读对话')}</Button>}
          {readOnlyRoute&&<Button variant="quiet" onClick={()=>nav.go('assistant')}>{uiText('返回工作任务')}</Button>}
          {!readOnlyRoute&&!showTaskHistory&&!cowork.checkingAvailability&&canChat&&w.workspace?.id&&<IconButton icon={Zap} label={uiText('自动规则')} onClick={()=>setAutomations(true)}/>}
          {!showTaskHistory&&<IconButton icon={FileText} label={uiText('草稿')} count={saved.length||undefined} onClick={()=>setDrafts({scope})}/>}
          {!cowork.available&&hasThread&&<IconButton icon={SquarePen} label={uiText('新对话')} onClick={newConversation}/>}
        </div>
        {!cowork.available&&configuration&&!configuration.configured&&<div className="mist-xz-col mist-xz-banner"><Banner tone="warn" title={uiText("生成模型尚未连接到此公司")}>{uiText(configuration.subscription?'请平台管理员连接平台模型。':'服务器未配置可用模型。')}{uiText("仍可引用业务记录并保存文字草稿。")}</Banner></div>}
        {!useTaskThread&&(readOnlyHistory.unavailable?<div className="mist-xz-col mist-xz-banner"><Banner variant="status" tone="warn" title={uiText('历史答复暂时无法核对')}
          actions={<Button aria-label={uiText('重试核对历史答复')} onClick={readOnlyHistory.retry}>{uiText('重试')}</Button>}/></div>
          :readOnlyHistory.hidden&&<div className="mist-xz-col mist-xz-banner"><Banner variant="status" tone="warn" title={uiText('部分历史答复需重新核对')}/></div>)}
        {!!uncheckedAttachments.length&&attachmentCheckFailure===attachmentScope&&<div className="mist-xz-col mist-xz-banner"><Banner variant="status" tone="warn" title={uiText('无法核验原件')}
          actions={<Button aria-label={uiText('重试核对原附件')} onClick={retryAttachmentCheck}>{uiText('重试')}</Button>}/></div>}
        {originTaskId&&originStatus&&<div className="mist-xz-col mist-xz-banner">
          <Banner variant="status" tone={originStatus==='loading'?'neutral':'warn'} title={uiText(originStatus==='loading'?'正在查找原对话':'任务暂时无法核对')}
            actions={originStatus==='unavailable'?<><Button onClick={()=>setOriginAttempt(value=>value+1)}>{uiText('重试')}</Button>
              <Button variant="quiet" onClick={()=>nav.go('assistant',originTaskId,{section:'tasks'})}>{uiText('打开任务详情')}</Button></>:undefined}/>
        </div>}
        {cowork.error&&<div className="mist-xz-col mist-xz-banner"><Banner tone="warn" title={uiText("小竹操作未完成")} actions={<Button disabled={cowork.loading} onClick={()=>void cowork.reload()}>{uiText("重新读取任务")}</Button>}>{uiText(cowork.error)}</Banner></div>}
        {(cowork.sendError||cowork.hasPendingSubmission&&!cowork.loading)&&<div className="mist-xz-col mist-xz-banner"><Banner variant="status" tone="warn" title={uiText(cowork.sendError||'提交结果待核对')} actions={cowork.hasPendingSubmission?<Button disabled={busy||cowork.checkingReceipt} loading={cowork.checkingReceipt} onClick={()=>void cowork.checkSubmission()}>{uiText('核对提交结果')}</Button>:undefined}/></div>}
        {recoveredSubmission&&<div className="mist-xz-col mist-xz-banner"><Banner variant="status" tone="ok" title={uiText('已找回提交的任务')}/></div>}
        {originStatus?<div className="mist-xz-scroll"/>:canChat&&cowork.loading&&!hasThread?<div className="mist-xz-scroll"><div className="mist-xz-col mist-xz-loading" role="status" aria-label={uiText('正在读取对话')}><i/><i/><i/><i/></div></div>:hasThread?<>
          <div className="mist-xz-scroll" ref={scrollRef} onClickCapture={event=>{
            clickedCitation.current=event.target instanceof Element?event.target.closest<HTMLButtonElement>('.mist-xz-md button.mist-xz-ref'):null;
          }} onScroll={e=>{const el=e.currentTarget,near=el.scrollHeight-el.scrollTop-el.clientHeight<96;atBottomRef.current=near;setAtBottom(near);}}>
            <div className="mist-xz-col">
              {useTaskThread?<XiaozhuThread tasks={visibleTasks} originalRepairWorkspaceId={w.workspace?.id} onOriginalAccessChanged={cowork.applyTaskUpdate} onOriginalRestored={(id,signal,item)=>{if(item)cowork.applyTaskUpdate(item);else void cowork.refreshTask(id,signal,{requireCurrent:true}).catch(()=>undefined);}} staleProgressIds={cowork.staleProgressIds} onRecheckProgress={cowork.recheckProgress} onCheckAnswerReceipt={cowork.checkAnswerReceipt} offerProgressRecheck={taskCreationUnavailable} workLog={{expanded:workLogExpanded,setExpanded:setWorkLogExpanded}} answerDraft={{read:(taskId,questionId)=>answerDrafts.get(taskAnswerDraftKey(taskId,questionId))?.text??'',write:setAnswerDraft,readFiles:conversation.readAnswerFiles,writeFiles:conversation.setAnswerFiles}} onVoiceTask={canStartTaskVoice?(task,questionId)=>void voice.start(task.id,questionId):undefined} onPreviewAttachment={previewAttachment} onDownloadAttachment={downloadAttachment} controls={cowork.controls} composerStopTaskId={composerStopTask?.id} onReuseAttachment={cowork.available&&!busy&&!inCall&&!uncheckedAttachments.length?reuseAttachment:undefined} proposals={w.state?.agentProposals??[]} onOpenFile={fileId=>{const file=w.state?.files.find(f=>f.id===fileId);if(!file){toast(uiText('文件已不可见'),'bad');return;}void w.downloadFile(file).catch((e:Error)=>toast(e.message,'bad'));}} onAnswer={(t,id,text,files)=>void cowork.answer(t,id,text,files)} onCheckAnswer={(t,id)=>void cowork.checkAnswer(t,id)} onCancel={t=>void cowork.cancel(t)} onResume={cowork.available?t=>void cowork.resume(t):undefined} onCheckResume={t=>void cowork.checkResume(t)} onCheckStop={t=>void cowork.checkStop(t)} onRetry={cowork.available?retryTask:undefined} retryBlocked={retryBlocked} onCopy={text=>{void navigator.clipboard?.writeText(text).then(()=>toast(uiText('已复制')),()=>toast(uiText('复制失败，请手动选择文字'),'bad'));}} onDraft={task=>draft(task.result,task)} onAutomate={text=>{setAutomationSeed(text);setAutomations(true);}} onOpenRecord={openThreadSource} onProposal={setProposalId} onRefreshProposals={refreshConfirmations} refreshingProposals={w.loading||w.saving} onDecide={decide} proposalsBlocked={w.saving||!!w.pending||!!w.pendingCreate} pendingProposalId={pendingProposalId} onRecoverProposal={recoverProposal}/>
              :<div className="mist-xz-thread">{visibleMessages.map((m,i)=>m.role==='user'?<div key={i} className="mist-xz-turn"><div className="mist-xz-user">{m.content}</div></div>:<div key={i} className="mist-xz-turn"><XiaozhuTurnShell><XiaozhuMarkdown text={m.content} index={index} onOpen={(view,id,target)=>w.go(view,id,target)}/>{m.truncated&&<p className="mist-xz-note">{uiText("回复较长，已截断。可缩小问题范围继续询问。")}</p>}
                <div className="mist-xz-acts">{m.sources?.map(source=><Button key={source.id} size="sm" variant="quiet" iconRight={ArrowRight} onClick={()=>w.go(source.view,source.entityId)}>{uiText(source.label)}</Button>)}{canChat&&<Button size="sm" variant="quiet" icon={FileText} onClick={()=>draft(m.content)}>{uiText("保存草稿")}</Button>}</div></XiaozhuTurnShell></div>)}
                {busy&&<div className="mist-xz-turn"><XiaozhuTurnShell><span className="mist-xz-shimmer" aria-label={uiText("小竹正在回复")}>{uiText('正在思考')}</span></XiaozhuTurnShell></div>}</div>}
              <div ref={end}/>
            </div>
          </div>
          <div className="mist-xz-dock" ref={composerDock}><div className="mist-xz-col">{error&&<Banner tone="bad" title={uiText("助手请求未完成")}>{uiText(error)}{uiText("。问题已保留，可直接重试。")}</Banner>}{checkedTask&&<p className="mist-xz-hint" role="status">{(statusCheck?.named?checkedTask.name:uiText('当前任务'))+' · '+uiText(xiaozhuTaskStatusLabel(checkedTask))}</p>}{composer}{hint&&<p className="mist-xz-hint">{uiText(hint)}</p>}</div></div>
        </>:<div className="mist-xz-scroll"><div className="mist-xz-col">{error&&<Banner tone="bad" title={uiText("助手请求未完成")}>{uiText(error)}{uiText("。问题已保留，可直接重试。")}</Banner>}<XiaozhuEmpty name={w.session.user?.displayName} suggestions={xiaozhuSuggestions(w.state)} suggestionsDisabled={!hasWorkspace||cowork.submittingHere} onPick={p=>{setQuestion(uiText(p));field.current?.focus();}}>{composer}{hint&&<p className="mist-xz-hint">{uiText(hint)}</p>}</XiaozhuEmpty></div></div>}
      </div>
    </div>
    <Drawer open={!!activeStatusChoices} onClose={()=>setStatusChoices(undefined)} title={uiText('选择要核对的任务')}>
      {error&&<Banner tone="warn" title={uiText(error)}/>}
      <div className="mist-chat-picks">{visibleTasks.filter(task=>activeStatusChoices?.ids.includes(task.id)).map(task=>(
        <div key={task.id} className="mist-chat-pick">
          <div className="mist-chat-pick-t"><b>{task.name}</b><span>{businessWhen(task.createdAt)}</span></div>
          <Pill>{uiText(xiaozhuTaskStatusLabel(task))}</Pill>
          <Button size="sm" variant="quiet" aria-label={uiText('核对状态')+' '+task.name} disabled={busy}
            onClick={()=>void checkCurrentTask(task.id,true)}>{uiText('核对状态')}</Button>
        </div>
      ))}</div>
    </Drawer>
    <Drawer open={!!picker} onClose={()=>setPicker(false)} title={uiText("引用资料")}>
      <Toolbar>
        <Select aria-label={uiText("检索对象")} value={readOnlyRoute&&sourceKind==='attachments'?'orders':sourceKind} options={[...(readOnlyRoute?[]:[{value:'attachments',label:'对话附件'}]),...(canReferenceMail?[{value:'emails',label:'邮件'}]:[]),{value:'orders',label:'订单'},{value:'customers',label:'客户'},{value:'purchases',label:'采购'},{value:'shipments',label:'出运'},{value:'developments',label:'开发案'},{value:'invoices',label:'发票'},{value:'risks',label:'风险'}]} onChange={e=>{setKind(e.target.value);setQuery('');}}/>
        <TextInput data-mist-initial-focus={picker==='keyboard'?true:undefined} aria-label={uiText(pickingAttachments?'附件文件名':sourceKind==='emails'?'邮件关键词':'业务关键词')} placeholder={uiText(pickingAttachments?'附件文件名':sourceKind==='emails'?'主题或发件人':'编号、客户或状态')} value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={addSourceFromSearch}/>
      </Toolbar>
      {(pickingAttachments||sourceKind==='emails')&&currentAttachmentIssue?.reference&&<Banner tone="warn" title={currentAttachmentIssue.message}/>}
      {pickingAttachments?<>{attachmentChoices.length?<div className="mist-chat-picks">{attachmentChoices.map(({task,file,displayName})=>{
        const on=attachmentRefs.some(ref=>ref.fileId===file.id);
        return <div key={file.id} className="mist-chat-pick" data-on={on||undefined}>
          <div className="mist-chat-pick-t"><b>{displayName}</b><span>{task.name}{displayName!==file.name&&<> · <time dateTime={task.createdAt}>{businessWhen(task.createdAt)}</time></>}</span></div>
          <PreviewOriginal name={displayName} onPreview={()=>previewAttachment(task,file)}/>
          <DownloadOriginal name={displayName} onDownload={()=>downloadAttachment(task,file)}/>
          <Button size="sm" variant={on?'secondary':'ai'} aria-pressed={on} aria-label={ui`${on?'移除附件':'引用附件'} ${displayName}`} disabled={draftBusy||!on&&(!cowork.available||!!uncheckedAttachments.length)}
            onClick={()=>{if(on){setAttachmentRefs(refs=>refs.filter(ref=>ref.fileId!==file.id));setAttachmentIssue(undefined);}else reuseAttachment(task,file);}}>{uiText(on?'移除附件':'加入问题')}</Button>
        </div>;
      })}</div>:<EmptyState title={uiText(cowork.loading?'正在读取对话':cowork.hasMore?'已加载的对话中没有匹配附件':query.trim()?'没有匹配的附件':'此对话暂无附件')} compact/>}
        {cowork.hasMore&&<XiaozhuMoreHistory loading={cowork.loadingMore} error={cowork.moreError} onLoad={()=>void cowork.loadMore()}/>}
      </>
       :w.loading?<EmptyState title={uiText("正在读取业务记录")} compact/>:data.length?<div className="mist-chat-picks">{data.map(r=>{const on=ids.includes(r.id);return <React.Fragment key={r.id}><div className="mist-chat-pick" data-on={on||undefined}><div className="mist-chat-pick-t"><b>{uiText(r.label)}</b><span>{r.detail}</span></div><Button size="sm" variant="quiet" onClick={()=>w.go(r.view,r.entityId)}>{uiText("打开来源")}</Button><Button size="sm" variant={on?'secondary':'ai'} aria-pressed={on} aria-label={ui`${on?'移除来源':'加入问题'} ${r.label}`} disabled={draftBusy||(!on&&selected.length>=12)} onClick={()=>toggle(r)}>{uiText(on?'移除来源':'加入问题')}</Button></div>
      {sourceKind==='emails'&&on&&visibleMailAttachments(r.entityId).map(file=>{
        const attached=mailAttachmentRefs.some(ref=>ref.messageId===r.entityId&&ref.fileId===file.id);
        return <div key={file.id} className="mist-chat-pick" data-on={attached||undefined}>
          <span className="mist-chat-pick-t">{file.name}</span>
          <Button size="sm" variant={attached?'secondary':'ai'} aria-pressed={attached}
            aria-label={ui`${attached?'移除邮件附件':'加入邮件附件'} ${file.name}`} disabled={draftBusy||!cowork.available}
            onClick={()=>toggleMailAttachment(r.id,file)}>{uiText(attached?'移除附件':'加入附件')}</Button>
        </div>;
      })}
      </React.Fragment>;})}</div>:<EmptyState title={uiText(canReadSource?'没有匹配的记录':'无权查看此类记录')} description={uiText(canReadSource?'调整检索对象或关键词后再试。':'请切换检索对象，或联系管理员开通查看权限。')} compact/>}
    </Drawer>
    <Drawer open={!!draftView} onClose={()=>setDrafts(null)} title={uiText("已保存草稿")} sub={uiText("审阅后保存的回复，尚未执行任何业务操作。")} footer={canChat&&!draftView?.id?<Button icon={FileText} onClick={()=>{setDrafts(null);draft('');}}>{uiText("新建草稿")}</Button>:undefined}>
      {visibleSavedDrafts.length?<div className="mist-chat-picks">{visibleSavedDrafts.map(d=><div key={d.id} className="mist-chat-draft"><b>{d.title}</b><p className="mist-chat-text">{d.content}</p><div className="mist-row">{d.orderId&&<SourceOrder id={d.orderId}/>}<span className="mist-note">{d.createdAt.slice(0,10)}{uiText(" · 尚未执行")}</span></div></div>)}</div>
        :draftView?.id?<EmptyState title={uiText('草稿已不可见')} compact/>
        :<EmptyState title={uiText("尚无草稿")} description={uiText("在小竹的回复下点“保存草稿”即可留存。")} compact/>}
    </Drawer>
    {previewTask&&previewFile&&<FilePreview key={previewTask.id} files={previewFiles} index={previewIndex} displayNames={taskAttachmentLabels(previewFiles)}
      initialPdfPage={typeof taskPreview?.target==='number'?taskPreview.target:undefined}
      initialSheetName={typeof taskPreview?.target==='string'?taskPreview.target:typeof taskPreview?.target==='object'?taskPreview.target.sheet:undefined}
    initialSheetRow={typeof taskPreview?.target==='object'?taskPreview.target.row:undefined}
      onIndex={index=>setTaskPreview({scope:attachmentScope,taskId:previewTask.id,fileId:previewFiles[index].id})}
      onClose={()=>setTaskPreview(undefined)}
      load={(_file,signal)=>checkAttachmentAccess(previewTask.id,signal,()=>w.readTaskAttachment(previewTask.id,previewFile,signal))}
      onDownload={()=>downloadVisibleAttachment(previewTask.id,previewFile)} />}
    <ModuleEditorDialog spec={visibleEditor?.spec??null} onClose={()=>setEditor(current=>current===visibleEditor?null:current)}
      onCheckPendingReceipt={async requestId=>{
        if(!visibleEditor||reportDraftAccess.current.editor!==visibleEditor||!w.isCurrent()||live.current!==scope
          ||visibleEditor.origin&&!canUseReportDraft(visibleEditor.origin)||w.pending?.requestId!==requestId
          ||w.pending.command?.type!=='platform.assistant.saveDraft')return 'unknown';
        return checkCommandReceipt(requestId);
      }}/>
  </MistPage>;
}
export const PLATFORM_PAGES:Record<string,React.FC>={invoices:InvoicePage,pricing:PricingPage,bom:BomPage,risks:RisksPage,claims:ClaimsPage,reports:PlatformReportsPage,dashboard:DashboardPage,'data-center':DataCenterPage,hr:HrOrganizationPage,'business-tools':BusinessToolsPage,assistant:AssistantPage};
