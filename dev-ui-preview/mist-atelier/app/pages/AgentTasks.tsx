import { XiaozhuRestoreOriginal } from './modules/XiaozhuRestoreOriginal';
import { AgentTaskDueOrders } from './AgentTaskDueOrders';
import { agentQuestionCopy } from './agentQuestionCopy';
import {agentSource} from '../runtime/agentSource';
import {XiaozhuTaskMarkdown,reportCitationButtons} from './modules/XiaozhuMarkdown';
import {XiaozhuPhaseTimer} from './modules/XiaozhuPhaseTimer';
import {XiaozhuAttachmentChoices,XiaozhuVisualPageChoices,XiaozhuWorksheetChoices} from './modules/XiaozhuAttachmentChoices';
import {XiaozhuAnswerFiles} from './modules/XiaozhuAnswerFiles';
import React from 'react';
import { Bot, Copy, Eye, MessageSquare, Plus, RefreshCw, Zap } from 'lucide-react';
import { Banner, Button, Card, CardBody, CardHeader, DataTable, Dialog, Drawer, EmptyState, Field, FilePreview, FormGrid, KeyValue, Pill, Select, Skeleton, TextArea, TextInput, useToast, type Column, type Tone } from '../../../../components/mist';
import { AGENT_TASK_ISSUE_LABEL, activeAgentTaskStep, type AgentTaskEvent, type AgentTaskPage, type AgentTaskView } from '../../../../server/src/shared/mistAgentTasks';
import { taskAttachmentChoicesForQuestion, taskAttachmentLabels, taskVisualPdfPageChoices, type TaskAttachmentTarget, type TaskAttachment } from '../../../../server/src/shared/mistTaskAttachments';
import type { AgentIdentityView } from '../../../../server/src/shared/mistAgentIdentities';
import { uiText, interfaceLocale } from '../../../../services/interfaceLanguage';
import { mistApiRequest, useMistWorkspace } from '../runtime/workspace';
import { useMistSession } from '../runtime/auth';
import { readMistRoute, rememberMistSource, useNav, type RouteTarget } from '../nav';
import { agentConnectionEndpoint } from './AgentConnections';
import { FailureNotice } from '../runtime/FailureNotice';
import { withRequestDeadline } from '../runtime/requestDeadline';
import { activeModelFallbackSince, isWaitingForModelQuota, xiaozhuModelRetryAt, xiaozhuModelWaitLabel, xiaozhuPreparedMedia } from '../runtime/xiaozhuActivity';
import { useAssistantConversation } from '../runtime/assistantConversation';
import {readManualTaskSubmission,saveManualTaskSubmission,type ManualTaskSubmission} from '../runtime/xiaozhuManualTask';
import { answerFingerprint, answerRequestBody, isCurrentTaskUpdate, plainAnswerReceipt, plainAnswerReceiptUrl, restrictReport, saveTaskControls, type TaskControlRequest, type TaskStateAction } from '../runtime/xiaozhuControlRequests';
import { useTaskAttachmentAccessCheck, useTaskAttachmentDownloads } from '../runtime/taskAttachmentDownloads';

const LABEL:Record<AgentTaskView['state'],string>={queued:'待领取',running:'执行中',waiting_time:'等待继续',waiting_condition:'等待资料变化',waiting_human:'待本人确认',paused:'已暂停',succeeded:'执行结束',failed:'执行失败',cancelled:'已停止',expired:'已到期',budget_exhausted:'达到限额',access_changed:'权限已变化'};
const ACTION:Record<string,string>={created:'安排任务',connected:'签发任务连接',claimed:'执行器领取',checkpoint:'保存检查点',waiting_human:'等待本人确认',question:'请求补充资料',waiting_time:'等待约定时间',waiting_condition:'等待资料变化',condition_changed:'资料已变化',condition_deadline:'到达最晚时间',answered:'本人补充资料',model_retry:'模型重试',model_paused:'模型已暂停',attachment_paused:'附件无法核验',attachment_restored:'补回原件',mail_attachment_revoked:'邮件附件权限变更',recovering:'等待接续',confirmed:'本人确认',rejected:'本人拒绝',pause:'暂停任务',resume:'继续任务',cancel:'停止任务',finished:'执行结束'};
const TASK_REFRESH_MS=10_000, CONNECTION_REFRESH_MS=60_000;
const livePlatformTask=(row:AgentTaskView)=>row.executor==='platform'&&(row.state==='running'||row.state==='queued');
const statusLabel=(row:AgentTaskView,progressUnavailable=false)=>{
 if(row.runnerStatus==='heartbeat_stale'||(progressUnavailable&&livePlatformTask(row)))return '执行进度暂未更新';
 if(row.runnerStatus==='awaiting_reclaim')return '待重新领取';
 if(row.state==='waiting_human'&&row.questions?.some(q=>!q.answeredAt))return '待补充资料';
 const modelWait=xiaozhuModelWaitLabel(row);
 if(modelWait)return modelWait;
 if(row.state==='queued'&&row.executionIssue)return '等待重试';
 if(row.state==='queued'&&row.executor==='platform')return '待执行';
 if(row.state==='queued'&&row.lastHeartbeatAt)return '待重新领取';
 return LABEL[row.state];
};
const contentRestricted=(row:AgentTaskView)=>'contentRestricted' in row&&row.contentRestricted===true;
const accessDenied=(error:unknown)=>[401,403,404].includes(Number((error as {status?:number})?.status));
const tone=(state:AgentTaskView['state']):Tone=>state==='running'?'accent':state==='succeeded'?'ok':['waiting_human','expired','budget_exhausted'].includes(state)?'warn':['failed','access_changed'].includes(state)?'bad':'neutral';
const time=(v:string|null)=>v?new Date(v).toLocaleString(interfaceLocale(),{timeZone:'Asia/Shanghai', year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'—';
const duration=(ms:number)=>`${Math.floor(ms/60000)}:${String(Math.floor(ms/1000)%60).padStart(2,'0')}`;
type AnswerPlan={kind:'answer';requestId:string;row:AgentTaskView;questionId:string;answer:string;files?:readonly File[];receiptOnly?:true;receiptMissing?:true;priorTextFingerprint?:string};
type StatePlan={kind:TaskStateAction;requestId:string;row:AgentTaskView};
type Plan=({kind:'create';receiptMissing?:true}&ManualTaskSubmission)|AnswerPlan|StatePlan|{kind:'issue';requestId:string;row:AgentTaskView};
const isStatePlan=(plan:Plan):plan is StatePlan=>plan.kind==='pause'||plan.kind==='resume'||plan.kind==='cancel';
const STATE_CONTROL_PENDING={pause:'暂停结果未确认，可重试',resume:'继续结果未确认，可重试',cancel:'停止结果未确认，可重试'};
const TASK_STATE_UNCHANGED={pause:'任务尚未暂停',resume:'任务尚未继续',cancel:'任务尚未停止'};
const answerPlanKey=(plan:AnswerPlan)=>JSON.stringify([plan.row.id,plan.questionId]);
function confirmsAttachedAnswer(item:AgentTaskView|undefined,plan:AnswerPlan,receiptIds?:readonly string[]){
 if(item?.id!==plan.row.id||contentRestricted(item))return false;
 const question=item.questions?.find(q=>q.id===plan.questionId&&q.answeredAt);
 const ids=question?.attachmentIds;
 return !!ids?.length&&(plan.receiptOnly?!!receiptIds:ids.length===plan.files?.length)&&ids.every(id=>item.attachments?.some(file=>file.id===id))
  &&(!receiptIds||(receiptIds.length===ids.length&&receiptIds.every((id,index)=>ids[index]===id)));
}
async function readTaskPages(base:string,initialCursor:string|null,limit:number,signal:AbortSignal) {
 const items=new Map<string,AgentTaskView>(),seen=new Set<string>();
 let nextCursor=initialCursor,pages=0;
 do{
  signal.throwIfAborted();
  if(nextCursor)seen.add(nextCursor);
  const result=await mistApiRequest(base+(nextCursor?'?cursor='+encodeURIComponent(nextCursor):''),{signal}) as AgentTaskPage;
  if(!Array.isArray(result.items))throw new Error('任务响应无效');
  nextCursor=result.nextCursor??null;
  if(nextCursor!==null&&(typeof nextCursor!=='string'||!nextCursor||seen.has(nextCursor)))throw new Error('任务翻页响应无效');
  for(const item of result.items)items.set(item.id,item);
  pages++;
 }while(nextCursor&&pages<limit);
 return {items:[...items.values()],nextCursor,pages};
}
type TaskPanelProps = {
  onConnections: () => void;
  rowAction?: (row: AgentTaskView) => React.ReactNode;
  refreshSignal?: number;
  onTaskUpdate?: (item: AgentTaskView) => void;
};
export function AgentTasks(props:TaskPanelProps){
 const w=useMistWorkspace(),s=useMistSession();
 return w.workspace?<TaskPanel key={JSON.stringify([s.sessionKey,s.user?.id,w.workspace.id])} workspaceId={w.workspace.id} scope={s.sessionKey+':'+w.workspace.id} {...props}/>:<EmptyState title={uiText('尚未进入公司')}/>;
}
function TaskPanel({workspaceId,scope,onConnections,rowAction,refreshSignal,onTaskUpdate}:TaskPanelProps&{workspaceId:string;scope:string}){
 const w=useMistWorkspace(),nav=useNav(),toast=useToast(),base='/api/mist/workspaces/'+encodeURIComponent(workspaceId)+'/agent-tasks',endpoint=agentConnectionEndpoint(location.origin);
 const {taskControlRequests,controlStorageScope}=useAssistantConversation(scope);
 const [pendingCreation,setPendingCreation]=React.useState(()=>readManualTaskSubmission(controlStorageScope));
 React.useEffect(()=>setPendingCreation(readManualTaskSubmission(controlStorageScope)),[controlStorageScope]);
 const [platformAvailable,setPlatformAvailable]=React.useState(false);
 const [page,setPage]=React.useState<AgentTaskPage>({items:[],nextCursor:null}),[identities,setIdentities]=React.useState<AgentIdentityView[]>([]),[loading,setLoading]=React.useState(true),[error,setError]=React.useState('');
 const [listNeedsRead,setListNeedsRead]=React.useState(false);
 const [loadingMore,setLoadingMore]=React.useState(false);
 const [plan,setPlan]=React.useState<Plan|null>(null),[busy,setBusy]=React.useState(false),[failure,setFailure]=React.useState(''),[uncertain,setUncertain]=React.useState(false),[credential,setCredential]=React.useState<{item:AgentTaskView;token:string}|null>(null);
 const answerPlans=React.useRef(new Map<string,{plan:AnswerPlan;uncertain:boolean}>());
 const [detail,setDetail]=React.useState<AgentTaskView|null>(null),[history,setHistory]=React.useState<{items:AgentTaskEvent[];nextCursor:string|null}>({items:[],nextCursor:null}),[detailError,setDetailError]=React.useState('');
 const [answerPreview,setAnswerPreview]=React.useState<{taskId:string;fileId:string}>();
 const [detailTarget,setDetailTarget]=React.useState<string|null>(null),[opening,setOpening]=React.useState(false);
 const [historyLoading,setHistoryLoading]=React.useState(false),[historyError,setHistoryError]=React.useState<{message:string;cursor?:string|null}|null>(null);
 const [detailNeedsRead,setDetailNeedsRead]=React.useState(false);
 const detailRef=React.useRef<AgentTaskView|null>(null);
 const setCurrentDetail=React.useCallback((item:AgentTaskView|null)=>{detailRef.current=item;setDetail(item);},[]);
 const onTaskUpdateRef=React.useRef(onTaskUpdate);onTaskUpdateRef.current=onTaskUpdate;
 const alive=React.useRef(false),readGeneration=React.useRef(0),writeGeneration=React.useRef(0),detailGeneration=React.useRef(0),readAbort=React.useRef<AbortController|null>(null),writeAbort=React.useRef<AbortController|null>(null);
 const listAbort=React.useRef<AbortController|null>(null);
 const connectionReadAt=React.useRef<number|undefined>(undefined);
 const loadedPages=React.useRef(1);
 const [connectionError,setConnectionError]=React.useState('');
 const detailAbort=React.useRef<AbortController|null>(null),historyAbort=React.useRef<AbortController|null>(null);
 const historyRefreshPending=React.useRef(false);
 const readDetailHistory=React.useCallback(async function readHistory(id:string,options:{
  cursor?:string|null;refresh?:boolean;afterStateChange?:boolean;onDenied?:(error:unknown)=>boolean;
 }={}){
  const {cursor,refresh,afterStateChange,onDenied}=options;
  if(refresh&&historyAbort.current){
   if(afterStateChange)historyRefreshPending.current=true;
   return;
  }
  historyRefreshPending.current=false;
  const epoch=detailGeneration.current,abort=new AbortController();
  historyAbort.current?.abort();historyAbort.current=abort;setHistoryLoading(true);setHistoryError(null);
  const current=()=>alive.current&&epoch===detailGeneration.current&&historyAbort.current===abort;
  try{
   const suffix=cursor?'?cursor='+encodeURIComponent(cursor):'';
   const events=await withRequestDeadline(abort,8_000,'任务记录读取超时',signal=>mistApiRequest(base+'/'+encodeURIComponent(id)+'/history'+suffix,{signal}));
   if(!Array.isArray(events.items))throw new Error('任务记录响应无效');
   if(!current())return;
   setHistory(previous=>{
    const fresh=events.items as AgentTaskEvent[];
    const missingFrom=(items:AgentTaskEvent[],existing:AgentTaskEvent[])=>items.filter(item=>
     !existing.some(event=>event.version===item.version&&event.action===item.action));
    if(cursor)return{...events,items:[...previous.items,...missingFrom(fresh,previous.items)]};
    if(refresh)return{items:[...fresh,...missingFrom(previous.items,fresh)],
     nextCursor:previous.items.length>30?previous.nextCursor:events.nextCursor};
    return events;
   });
  }catch(error){
   if(current()&&!onDenied?.(error))setHistoryError({message:error instanceof Error?error.message:'任务记录读取失败',cursor});
  }finally{
   if(current()){
    historyAbort.current=null;
    setHistoryLoading(false);
    // The current response may have been generated before the new task state was observed.
    if(historyRefreshPending.current)void readHistory(id,{refresh:true,onDenied});
   }
  }
 },[base]);
 const hideDetailContents=React.useCallback((id:string,item:AgentTaskView|null,message='')=>{
  detailAbort.current?.abort();detailAbort.current=null;
  historyAbort.current?.abort();historyAbort.current=null;historyRefreshPending.current=false;
  for(const [key,saved] of answerPlans.current)if(saved.plan.row.id===id)answerPlans.current.delete(key);
  setPlan(plan=>plan&&'row' in plan&&plan.row.id===id?null:plan);
  setAnswerPreview(preview=>preview?.taskId===id?undefined:preview);
  setCredential(credential=>credential?.item.id===id?null:credential);
  setCurrentDetail(item);setDetailError(message);setDetailNeedsRead(false);setOpening(false);
  setHistory({items:[],nextCursor:null});setHistoryLoading(false);setHistoryError(null);
  setPage(page=>({...page,items:page.items.flatMap(row=>row.id===id?(item?[item]:[]):[row])}));
  if(item)onTaskUpdateRef.current?.(item);
 },[setCurrentDetail]);
 const readDetail=React.useCallback(async(id:string,opening=false,confirmed?:AgentTaskView,accessSignal?:AbortSignal)=>{
  if(accessSignal?.aborted||accessSignal&&detailRef.current?.id!==id)return;
  if(detailAbort.current&&!opening&&!confirmed&&!accessSignal)return;
  if(confirmed||accessSignal)detailAbort.current?.abort();
  const epoch=detailGeneration.current,abort=new AbortController();detailAbort.current=abort;
  const cancel=()=>abort.abort(accessSignal?.reason);
  accessSignal?.addEventListener('abort',cancel,{once:true});
  const current=()=>alive.current&&epoch===detailGeneration.current&&detailAbort.current===abort;
  try{
   const result=confirmed?{item:confirmed}:await withRequestDeadline(abort,8_000,'任务详情读取超时',signal=>
    mistApiRequest(base+'/'+encodeURIComponent(id),{signal,cache:'no-store'}));
   if(result.item?.id!==id)throw new Error('任务详情响应无效');
   if(!current()||accessSignal?.aborted)return;
   const item:AgentTaskView=result.item;
   const previous=detailRef.current;
   if(previous?.id===id&&item.version<previous.version)return;
   if(contentRestricted(item)){hideDetailContents(id,item);return;}
   if(previous?.id===id&&!isCurrentTaskUpdate(previous,item))return;
   const pending=taskControlRequests.get(id);
   if(pending?.action==='answer'&&!pending.hasAttachments&&item.version>pending.version){
    taskControlRequests.delete(id);
    if(controlStorageScope)saveTaskControls(controlStorageScope,taskControlRequests);
   }
   for(const [key,saved] of answerPlans.current){
    if(saved.plan.row.id===id&&item.questions?.some(question=>question.id===saved.plan.questionId&&question.answeredAt))
     answerPlans.current.delete(key);
   }
   setCurrentDetail(item);setDetailError('');setDetailNeedsRead(false);
   if(previous?.id===id&&previous.state!==item.state)void readDetailHistory(id,{refresh:true,afterStateChange:true});
   setPage(page=>({...page,items:page.items.map(row=>row.id===id&&isCurrentTaskUpdate(row,item)?item:row)}));
   if(!previous||previous.id!==id||previous.version!==item.version||previous.updatedAt!==item.updatedAt
    ||previous.snapshotVersion!==item.snapshotVersion||contentRestricted(previous)!==contentRestricted(item))
    onTaskUpdateRef.current?.(item);
  }catch(error){
   if(!current()||accessSignal?.aborted)return;
   const message=error instanceof Error?error.message:'任务详情读取失败';
   if(accessDenied(error))hideDetailContents(id,null,message);
   else setDetailError(message);
  }finally{
   accessSignal?.removeEventListener('abort',cancel);
   if(current()){detailAbort.current=null;if(opening)setOpening(false);}
  }
 },[base,readDetailHistory,hideDetailContents,setCurrentDetail,taskControlRequests,controlStorageScope]);
 const load=React.useCallback(async(append=false,refreshConnections=true)=>{
  if(append&&(listAbort.current||!page.nextCursor))return;
  const epoch=++readGeneration.current;
  readAbort.current?.abort();listAbort.current?.abort();
  const auxiliary=new AbortController(),listing=new AbortController();
  const readConnectionSettings=refreshConnections||connectionReadAt.current===undefined
   ||Date.now()-connectionReadAt.current>=CONNECTION_REFRESH_MS;
  if(readConnectionSettings)connectionReadAt.current=undefined;
  readAbort.current=auxiliary;listAbort.current=listing;setError('');setLoadingMore(append);
  const selectedSnapshot=detailRef.current,selected=selectedSnapshot?.id,selectedGeneration=detailGeneration.current;
  let denied=false;
  const current=()=>alive.current&&epoch===readGeneration.current;
  const deny=(error:unknown)=>{
   if(!accessDenied(error))return false;
   denied=true;connectionReadAt.current=undefined;loadedPages.current=1;
   auxiliary.abort();listing.abort();detailGeneration.current++;
   detailAbort.current?.abort();historyAbort.current?.abort();
   answerPlans.current.clear();
   setPage({items:[],nextCursor:null});setCurrentDetail(null);setDetailTarget(null);setOpening(false);setPlan(null);setCredential(null);
   historyAbort.current=null;setHistoryLoading(false);setHistoryError(null);
   setIdentities([]);setPlatformAvailable(false);setError(error instanceof Error?error.message:'任务读取失败');
   return true;
  };
  const listRead=withRequestDeadline(listing,8_000,'任务列表读取超时',signal=>
   readTaskPages(base,append?page.nextCursor:null,append?1:loadedPages.current,signal))
   .then(result=>{
    if(!current()||listing.signal.aborted)return;
    // An overlapping detail read can observe a new access projection during the list request.
    const latest=detailRef.current;
    const detailAdvanced=latest!==selectedSnapshot&&selectedGeneration===detailGeneration.current;
    loadedPages.current=append?loadedPages.current+result.pages:result.pages;
    if(!append)setListNeedsRead(false);
    setPage(previous=>{
     const priorRows=new Map(previous.items.map(row=>[row.id,row]));
     const items=result.items.flatMap(row=>{
      if(detailAdvanced&&row.id===selected&&latest===null)return [];
      if(contentRestricted(row))return [row];
      if(detailAdvanced&&row.id===selected&&latest?.id===selected&&latest.version>=row.version
       &&(contentRestricted(latest)||isCurrentTaskUpdate(row,latest)))return [latest];
      const prior=priorRows.get(row.id);
      return [prior&&!contentRestricted(prior)&&isCurrentTaskUpdate(row,prior)&&!isCurrentTaskUpdate(prior,row)?prior:row];
     });
     if(append){
      for(const row of items)priorRows.set(row.id,row);
      return {nextCursor:result.nextCursor,items:[...priorRows.values()]};
     }
     return {nextCursor:result.nextCursor,items};
    });
   }).catch(error=>{
    if(!current()||denied||!navigator.onLine||deny(error))return;
    if(!append)setListNeedsRead(true);
    setError(error instanceof Error?error.message:'任务读取失败');
   })
   .finally(()=>{
    if(!current())return;
    listAbort.current=null;setLoading(false);setLoadingMore(false);
   });
  let connectionsPending=readConnectionSettings,capabilitiesPending=readConnectionSettings,metadataReads=0;
  const auxiliaryCurrent=()=>current()&&!auxiliary.signal.aborted;
  const confirmMetadata=()=>{if(++metadataReads===2)connectionReadAt.current=Date.now();};
  const readConnections=async(signal:AbortSignal)=>{
   const items:AgentIdentityView[]=[],seen=new Set<string>();let cursor:string|null=null;
   do{
    const result=await mistApiRequest('/api/mist/workspaces/'+encodeURIComponent(workspaceId)+'/agent-identities?scope=mine'+(cursor?'&cursor='+encodeURIComponent(cursor):''),{signal});
    signal.throwIfAborted();
    if(!Array.isArray(result.items))throw new Error('连接响应无效');
    items.push(...result.items);cursor=result.nextCursor??null;
    if(cursor&&seen.has(cursor))throw new Error('连接响应无效');if(cursor)seen.add(cursor);
   }while(cursor);
   return items;
  };
  const auxiliaryRead=withRequestDeadline(auxiliary,8_000,'任务辅助请求超时',signal=>Promise.allSettled([
   readConnectionSettings?readConnections(signal).then(items=>{
    if(auxiliaryCurrent()){setIdentities(items);setConnectionError('');confirmMetadata();}
   }).catch(error=>{
    if(auxiliaryCurrent()&&!deny(error)){setIdentities([]);setConnectionError(error instanceof Error?error.message:'连接读取失败');}
   }).finally(()=>{connectionsPending=false;}):null,
   readConnectionSettings?mistApiRequest('/api/mist/workspaces/'+encodeURIComponent(workspaceId)+'/agent-task-capabilities',{signal})
    .then(result=>{
     if(!auxiliaryCurrent())return;
     if(typeof result.platformAvailable!=='boolean')throw new Error('任务执行能力响应无效');
     setPlatformAvailable(result.platformAvailable);confirmMetadata();
    })
    .catch(()=>{if(auxiliaryCurrent())setPlatformAvailable(false);}).finally(()=>{capabilitiesPending=false;}):null,
  ])).catch(()=>{
   if(!current()||denied)return;
   if(connectionsPending){setIdentities([]);setConnectionError('连接读取超时');}
   if(capabilitiesPending)setPlatformAvailable(false);
  });
  const historyRead=selected?readDetailHistory(selected,{refresh:true,
   onDenied:error=>current()&&detailRef.current?.id===selected&&deny(error),
  }):null;
  await Promise.all([listRead,auxiliaryRead,historyRead,selected?readDetail(selected):null]);
 },[base,workspaceId,page.nextCursor,readDetail,readDetailHistory]);
 const currentLoad=React.useRef(load);currentLoad.current=load;
 React.useEffect(()=>{
  alive.current=true;connectionReadAt.current=undefined;
  const wake=()=>{if(!document.hidden&&navigator.onLine)void currentLoad.current();};
  const offline=()=>{
   setListNeedsRead(true);
   listAbort.current?.abort();
  };
  wake();
  const timer=window.setInterval(()=>{
   if(!document.hidden&&navigator.onLine&&!listAbort.current)void currentLoad.current(false,false);
  },TASK_REFRESH_MS);
  window.addEventListener('online',wake);
  window.addEventListener('offline',offline);
  document.addEventListener('visibilitychange',wake);
  return()=>{
   alive.current=false;readGeneration.current++;writeGeneration.current++;detailGeneration.current++;
   window.clearInterval(timer);
   window.removeEventListener('online',wake);document.removeEventListener('visibilitychange',wake);
   window.removeEventListener('offline',offline);
   readAbort.current?.abort();listAbort.current?.abort();writeAbort.current?.abort();detailAbort.current?.abort();historyAbort.current?.abort();
  };
 },[base]);
 const watchingDetail=!!detail&&livePlatformTask(detail);
 React.useEffect(()=>{
  if(!detailTarget)return;
  const wake=()=>{if(!document.hidden&&navigator.onLine)void readDetail(detailTarget);};
  const offline=()=>{
   if(!watchingDetail)return;
   detailAbort.current?.abort();detailAbort.current=null;
   setDetailNeedsRead(true);
  };
  window.addEventListener('focus',wake);document.addEventListener('visibilitychange',wake);
  window.addEventListener('online',wake);window.addEventListener('offline',offline);
  const timer=watchingDetail?window.setInterval(wake,2500):undefined;
  return()=>{
   window.clearInterval(timer);
   window.removeEventListener('focus',wake);document.removeEventListener('visibilitychange',wake);
   window.removeEventListener('online',wake);window.removeEventListener('offline',offline);
  };
 },[detailTarget,readDetail,watchingDetail]);
 const openDetail=(id:string)=>{
  detailGeneration.current++;detailAbort.current?.abort();
  setAnswerPreview(undefined);
  setDetailTarget(id);setCurrentDetail(null);setHistory({items:[],nextCursor:null});setOpening(true);setDetailError('');
  void readDetailHistory(id);
  return readDetail(id,true);
 };
 React.useEffect(()=>{if(refreshSignal)void currentLoad.current();},[refreshSignal]);
 const routeTaskId=nav?.route?.section==='tasks'?nav.route.id:undefined;
 const previousRouteTask=React.useRef(routeTaskId);
 const resetDetail=()=>{
  detailGeneration.current++;detailAbort.current?.abort();historyAbort.current?.abort();setDetailTarget(null);setCurrentDetail(null);setOpening(false);
  setAnswerPreview(undefined);
 };
 const closeDetail=()=>{
  resetDetail();
  if(!routeTaskId)return;
  const automationId=nav.route.automationId;
  if(automationId)nav.go('assistant',routeTaskId,{section:'automations',automationId});
  else nav.go('assistant',undefined,{section:'tasks'});
 };
 React.useEffect(()=>{
  const previous=previousRouteTask.current;
  previousRouteTask.current=routeTaskId;
  if(routeTaskId)void openDetail(routeTaskId);
  else if(previous)resetDetail();
 },[routeTaskId,base]);
 const begin=(next:Plan)=>{
  const originalCreation=next.kind==='create'&&pendingCreation?{kind:'create' as const,...pendingCreation}:undefined;
  const saved=next.kind==='answer'?answerPlans.current.get(answerPlanKey(next)):undefined;
  const retained=next.kind==='answer'&&saved&&saved.plan.row.version===next.row.version
   &&(!saved.plan.files?.length||next.row.canSupplementAttachments===true)?saved:undefined;
  const pending=next.kind==='answer'||isStatePlan(next)?taskControlRequests.get(next.row.id):undefined;
  const originalControl=isStatePlan(next)&&pending?.action===next.kind&&pending.version===next.row.version
   ?{...next,requestId:pending.requestId}:undefined;
  const restored:AnswerPlan|undefined=next.kind==='answer'&&!retained&&pending?.action==='answer'
   &&pending.version===next.row.version&&pending.questionId===next.questionId
   ?pending.hasAttachments?(next.row.canSupplementAttachments===true?{...next,requestId:pending.requestId,receiptOnly:true}:undefined)
    :pending.fingerprint?{...next,requestId:pending.requestId,priorTextFingerprint:pending.fingerprint}:undefined
   :undefined;
  if(next.kind==='answer'&&!retained)answerPlans.current.delete(answerPlanKey(next));
  setFailure('');setUncertain(!!originalCreation||!!originalControl||!!restored||(retained?.uncertain??false));setCredential(null);
  setPlan(retained&&next.kind==='answer'?{...retained.plan,row:next.row}:restored??originalControl??originalCreation??next);
 };
 const closePlan=()=>{
  if(busy)return;
  if(plan?.kind==='answer'){
   const key=answerPlanKey(plan);
   if(uncertain||plan.files?.length)answerPlans.current.set(key,{plan,uncertain});
   else answerPlans.current.delete(key);
  }
  writeGeneration.current++;writeAbort.current?.abort();setPlan(null);setCredential(null);setFailure('');setUncertain(false);
 };
 const updateAnswer=(current:AnswerPlan,update:{answer?:string;files?:readonly File[]})=>{
  const edited={...current,...update,requestId:current.files?.length||update.files?.length?crypto.randomUUID():current.requestId};
  setFailure('');
  setPlan(edited);
 };
 const forgetAnswer=(taskId:string,requestId:string,previous?:TaskControlRequest)=>{
  const saved=taskControlRequests.get(taskId);
  if(saved?.action!=='answer'||saved.requestId!==requestId)return;
  if(previous)taskControlRequests.set(taskId,previous);
  else taskControlRequests.delete(taskId);
  if(controlStorageScope)saveTaskControls(controlStorageScope,taskControlRequests);
 };
 const replaceAnswer=(original:AnswerPlan)=>{
  forgetAnswer(original.row.id,original.requestId);
  answerPlans.current.delete(answerPlanKey(original));
  setFailure('');setUncertain(false);
  setPlan({kind:'answer',row:original.row,questionId:original.questionId,answer:'',requestId:crypto.randomUUID()});
 };
 const submit=async()=>{
  if(!plan||busy)return;const epoch=++writeGeneration.current,abort=new AbortController();writeAbort.current=abort;setBusy(true);setFailure('');
  const url=plan.kind==='create'?base:base+'/'+encodeURIComponent(plan.row.id)+'/'+plan.kind;
  const current=()=>alive.current&&epoch===writeGeneration.current;
  const attached=plan.kind==='answer'&&(!!plan.files?.length||plan.receiptOnly===true);
  const checkingAttachmentReceipt=attached&&(uncertain||plan.receiptOnly===true);
  const checkingPlainAnswer=plan.kind==='answer'&&!attached&&uncertain&&!plan.receiptMissing;
  const checkingState=isStatePlan(plan)&&uncertain;
  const checkingCreation=plan.kind==='create'&&uncertain&&!plan.receiptMissing;
  const forgetCreation=(requestId:string)=>{
   if(readManualTaskSubmission(controlStorageScope)?.requestId===requestId)saveManualTaskSubmission(controlStorageScope);
   setPendingCreation(previous=>previous?.requestId===requestId?undefined:previous);
  };
  let sentAttachment:{requestId:string;previous?:TaskControlRequest}|undefined;
  try{
   let requestId=plan.requestId;
   if(plan.kind==='answer'&&!checkingAttachmentReceipt&&!checkingPlainAnswer&&controlStorageScope){
    const fingerprint=await answerFingerprint(plan.row.id,plan.questionId,plan.answer.trim(),plan.files);
    if(!current())return;
    if(plan.priorTextFingerprint&&fingerprint!==plan.priorTextFingerprint){setFailure('输入与原答复不一致');return;}
    if(attached&&!fingerprint){setFailure('附件无法核对，请重新选择后再试');return;}
    const saved=taskControlRequests.get(plan.row.id);
    if(fingerprint&&saved?.action==='answer'&&!!saved.hasAttachments===attached&&saved.version===plan.row.version&&saved.questionId===plan.questionId&&saved.fingerprint===fingerprint){
     requestId=saved.requestId;
     if(requestId!==plan.requestId)setPlan({...plan,requestId});
    }
    if(fingerprint){
     if(attached)sentAttachment={requestId,previous:saved};
     taskControlRequests.set(plan.row.id,{action:'answer',requestId,version:plan.row.version,questionId:plan.questionId,
      fingerprint,...(attached?{hasAttachments:true}:{})});
     saveTaskControls(controlStorageScope,taskControlRequests);
    }
   }
   if(isStatePlan(plan)&&!checkingState){
    taskControlRequests.set(plan.row.id,{action:plan.kind,requestId,version:plan.row.version});
    if(controlStorageScope)saveTaskControls(controlStorageScope,taskControlRequests);
   }
   const creation=plan.kind==='create'?{requestId,identityId:plan.identityId,name:plan.name,instructions:plan.instructions,
    executor:plan.executor,...(plan.executor==='platform'?{locale:plan.locale??interfaceLocale()}:{})}:undefined;
   if(creation&&!checkingCreation){
    saveManualTaskSubmission(controlStorageScope,creation);setPendingCreation(creation);setPlan({kind:'create',...creation});
   }
   const body=plan.kind==='answer'?answerRequestBody({requestId,version:plan.row.version,questionId:plan.questionId,answer:plan.answer},plan.files)
    :JSON.stringify(plan.kind==='create'?{...creation,executor:plan.executor==='platform'?'platform':undefined}:{requestId,version:plan.row.version});
   const verifiedAnswer=plan.kind==='answer'&&checkingPlainAnswer
    ? await withRequestDeadline(abort,8000,'提交结果暂时无法核对',async signal=>plainAnswerReceipt(
      await mistApiRequest(plainAnswerReceiptUrl(base+'/'+encodeURIComponent(plan.row.id),{requestId,version:plan.row.version,questionId:plan.questionId}),
       {signal,cache:'no-store'}),plan.row.id,plan.questionId)).catch(error=>{
       if((error as {status?:number})?.status!==404)throw error;
       return undefined;
      })
    : undefined;
   const result=checkingCreation
    ? await withRequestDeadline(abort,8000,'提交结果暂时无法核对',signal=>
      mistApiRequest(base+'/receipt/'+encodeURIComponent(requestId),{signal,cache:'no-store'}))
    : checkingState||checkingPlainAnswer
    ? verifiedAnswer??await withRequestDeadline(abort,8000,'任务暂时无法核对',signal=>
      mistApiRequest(base+'/'+encodeURIComponent(plan.row.id),{signal,cache:'no-store'}))
    : checkingAttachmentReceipt
    ? await withRequestDeadline(abort,8000,'提交结果暂时无法核对',signal=>
     mistApiRequest(url+'/receipt/'+encodeURIComponent(plan.requestId),{signal,cache:'no-store'}))
    : attached
      ? await withRequestDeadline(abort,45_000+Math.ceil(plan.files!.reduce((bytes,file)=>bytes+file.size,0)/65_536)*1000,'提交结果待核对',
       signal=>mistApiRequest(url,{method:'POST',body,signal}))
      : isStatePlan(plan)
        ? await withRequestDeadline(abort,8000,STATE_CONTROL_PENDING[plan.kind],signal=>mistApiRequest(url,{method:'POST',body,signal}))
        : plan.kind==='create'||plan.kind==='answer'
          ? await withRequestDeadline(abort,8000,'提交结果待核对',signal=>mistApiRequest(url,{method:'POST',body,signal}))
          : await mistApiRequest(url,{method:'POST',body,signal:abort.signal});
   if(!current())return;
   if(plan.kind==='create'&&(!result.item?.id||result.item.identityId!==plan.identityId
    ||(result.item.executor??'external')!==plan.executor))throw new Error('提交结果暂时无法核对');
   if(plan.kind==='create')forgetCreation(plan.requestId);
   const item:AgentTaskView|undefined=result.item;
   if(plan.kind==='answer'&&item?.id!==plan.row.id)throw new Error('任务暂时无法核对');
   let answerChanged=false;
   if(plan.kind==='answer'&&checkingPlainAnswer&&!verifiedAnswer){
    const visible=detailRef.current;
    const latestVersion=visible?.id===plan.row.id?Math.max(plan.row.version,visible.version):plan.row.version;
    if(item?.id!==plan.row.id||!Number.isSafeInteger(item.version)||item.version<latestVersion)throw new Error('任务暂时无法核对');
    if(contentRestricted(item)||item.state==='access_changed'){
     hideDetailContents(item.id,contentRestricted(item)?item:null,'任务暂时无法核对');
     return;
    }
    const question=item.questions?.find(q=>q.id===plan.questionId);
    if(question&&!question.answeredAt&&item.canControl&&item.version===plan.row.version&&['waiting_human','paused'].includes(item.state)){
     setPlan({...plan,row:item,receiptMissing:true});setFailure(plan.priorTextFingerprint?'重新输入原答复':'暂未查到原答复');
     return;
    }
    answerChanged=true;
   }
   if(isStatePlan(plan)){
    if(item?.id!==plan.row.id)throw new Error('任务暂时无法核对');
    if(checkingState&&(contentRestricted(item)||item.state==='access_changed')){
     hideDetailContents(item.id,contentRestricted(item)?item:null,'任务暂时无法核对');
     return;
    }
    if(checkingState){
     const visible=detailRef.current;
     if(!Number.isSafeInteger(item.version)||!isCurrentTaskUpdate(plan.row,item)
       ||(visible?.id===item.id&&!isCurrentTaskUpdate(visible,item)))throw new Error('任务暂时无法核对');
    }
    if(checkingState&&item.version===plan.row.version&&item.canControl
     &&!['cancelled','succeeded','failed','expired','budget_exhausted'].includes(item.state)){
     setPlan({...plan,row:item});setUncertain(false);setFailure(TASK_STATE_UNCHANGED[plan.kind]);
     return;
    }
    const saved=taskControlRequests.get(plan.row.id);
    if(saved?.action===plan.kind&&saved.requestId===requestId){
     taskControlRequests.delete(plan.row.id);
     if(controlStorageScope)saveTaskControls(controlStorageScope,taskControlRequests);
    }
   }
   if(attached&&(checkingAttachmentReceipt&&!Array.isArray(result.attachmentIds)
     ||!confirmsAttachedAnswer(result.item,plan,checkingAttachmentReceipt?result.attachmentIds:undefined)))
    throw new Error('提交结果暂时无法核对');
   if(plan.kind==='answer')forgetAnswer(plan.row.id,requestId);
   if(plan.kind==='issue'){if(typeof result.token!=='string'||!result.item?.id)throw new Error('任务连接响应无效');setCredential(result);}else toast(uiText(plan.kind==='answer'?(answerChanged?'任务已更新，请核对当前答复':'资料已补充'):plan.kind==='create'&&result.item.state==='queued'?'任务已安排':LABEL[result.item.state as AgentTaskView['state']]??'已核对当前任务状态'),answerChanged?'bad':'ok');
   if(plan.kind==='answer')answerPlans.current.delete(answerPlanKey(plan));
   setPlan(null);setUncertain(false);
   const openItem=detailRef.current;
   const sameTask=openItem&&openItem.id===result.item?.id;
   const mayPublish=!sameTask||contentRestricted(result.item)
    ||!contentRestricted(openItem)&&isCurrentTaskUpdate(openItem,result.item);
   if(sameTask&&mayPublish){detailAbort.current?.abort();detailAbort.current=null;setCurrentDetail(result.item);}
   if(result.item&&plan.kind!=='issue'&&mayPublish)onTaskUpdate?.(result.item);
   void currentLoad.current();
   window.dispatchEvent(new Event('bambook:agent-task-update'));
   if(plan.kind==='cancel')void w.refresh();
  }catch(e){
   if(!current())return;
   const response=e as {status?:number;code?:string}|undefined;
   const status=response?.status;
   if(plan.kind==='answer'&&status===400&&response?.code==='INVALID_UPLOAD'&&sentAttachment
    &&sentAttachment.requestId!==sentAttachment.previous?.requestId){
    forgetAnswer(plan.row.id,sentAttachment.requestId,sentAttachment.previous);
    setPlan({...plan,receiptMissing:undefined,requestId:crypto.randomUUID()});
    setUncertain(false);
    setFailure(e instanceof Error?e.message:'操作未完成，请重试');
    return;
   }
   if(plan.kind==='create'&&!uncertain&&status&&status>=400&&status<500&&status!==408&&status!==429)forgetCreation(plan.requestId);
   if(plan.kind==='answer'&&!attached&&!uncertain&&status&&status>=400&&status<500&&status!==408&&status!==429)
    forgetAnswer(plan.row.id,plan.requestId);
   if(checkingCreation&&status===404){
    setFailure('暂未查到原提交回执');setPlan({...plan,receiptMissing:true});
    return;
   }
   if((checkingState||checkingPlainAnswer)&&accessDenied(e)){
    hideDetailContents(plan.row.id,null,e instanceof Error?e.message:'任务暂时无法核对');
    return;
   }
   if(checkingAttachmentReceipt&&status===404){
    setFailure('暂未查到原提交回执');
    if(plan.receiptOnly)setPlan({...plan,receiptOnly:undefined,requestId:crypto.randomUUID()});
    setUncertain(false);
    return;
   }
   setFailure(e instanceof Error?e.message:'操作未完成，请重试');
   if(plan.kind==='answer'&&plan.receiptMissing)setPlan({...plan,receiptMissing:undefined});
   setUncertain(plan.kind==='create'&&(uncertain||status===408||status===429)||checkingState||checkingAttachmentReceipt
    ||checkingPlainAnswer||plan.kind==='answer'&&(status===408||!!plan.receiptMissing)||!status||status>=500);
  }
  finally{if(alive.current&&epoch===writeGeneration.current)setBusy(false);}
 };
 const copy=async(text:string)=>{try{await navigator.clipboard.writeText(text);if(alive.current)toast(uiText('已复制'),'ok');}catch{if(alive.current)setError('复制失败，请重试');}};
 const openOriginal=()=>{
  const source=detail?.waitingFor?.link;if(!source)return;
  const target=agentSource(source);if(target)nav.go(target.view,target.id,target.target);
 };
 const active=identities.filter(i=>i.state==='active'),aiUnavailable=identities.some(i=>i.state==='invalid'&&i.canIssue===false),create=plan?.kind==='create'?plan:null,answer=plan?.kind==='answer'?plan:null;
 const createMayWrite=create&&(!uncertain||create.receiptMissing);
 const answerQuestion=answer?.row.questions?.find(q=>q.id===answer.questionId);
 const answerPicker=taskAttachmentChoicesForQuestion(answerQuestion,answer?.row.attachments);
 const visualPages=taskVisualPdfPageChoices(answerQuestion,answer?.row.attachments,answer?.answer);
 const reenteringAnswer=!!answer?.priorTextFingerprint&&!!answer.receiptMissing;
 const answerLocked=busy||uncertain&&!reenteringAnswer;
 const canAttachAnswer=!answer?.priorTextFingerprint&&answer?.row.canSupplementAttachments===true&&!answerPicker?.choices.length
  &&!visualPages.length&&!answerQuestion?.worksheetChoiceNames?.length;
 const detailAttachments=detail?.attachments??[];
 const detailAttachmentLabels=taskAttachmentLabels(detailAttachments);
 const dueOrderCount=detail?.dueOrderCount;
 const visibleReports=detail?[detail]:[];
 const checkAttachmentAccess=useTaskAttachmentAccessCheck(scope,visibleReports,(id,signal)=>readDetail(id,false,undefined,signal));
 const readAttachment=(taskId:string,file:TaskAttachment,signal?:AbortSignal)=>
  checkAttachmentAccess(taskId,signal,()=>w.readTaskAttachment(taskId,file,signal));
 const downloadVisibleAttachment=useTaskAttachmentDownloads(scope,visibleReports,(id,file,signal)=>
  checkAttachmentAccess(id,signal,()=>w.downloadTaskAttachment(id,file,signal)));
 const answerPreviewFile=detail&&answerPreview?.taskId===detail.id&&!contentRestricted(detail)
  ? detailAttachments.find(file=>file.id===answerPreview.fileId) : undefined;
 const detailOrigin=detail&&!contentRestricted(detail)&&detail.state!=='access_changed'&&detail.executor==='platform'
  ? detail.automationId?{id:detail.id,section:'automations',automationId:detail.automationId,label:'打开原规则',icon:Zap}
   :detail.conversationId?{id:detail.id,section:'task-origin',label:'打开原对话',icon:MessageSquare}
   :undefined
  :undefined;
 const detailProgressUnavailable=detailNeedsRead||!!detailError||detail?.runnerStatus==='heartbeat_stale';
 const detailQuotaPause=detail?.state==='paused'&&detail.pausedByDailyModelQuota===true&&!contentRestricted(detail);
 const detailIssue=detail&&!detailQuotaPause&&!isWaitingForModelQuota(detail)?detail.executionIssue:undefined;
 const detailProgress=detail&&!detailProgressUnavailable&&!contentRestricted(detail)?detail:undefined;
 const detailToolStep=detailProgress&&activeAgentTaskStep(detailProgress);
 const preparedMedia=xiaozhuPreparedMedia(detailProgress).join(' · ');
 const detailRetryAt=detailProgress&&xiaozhuModelRetryAt(detailProgress);
 const detailModelSince=detailProgress&&!detailProgress.runnerStatus
  &&detailProgress.state==='running'&&detailProgress.executionStage==='model'
  ? activeModelFallbackSince(detailProgress)??detailProgress.executionStageSince : undefined;
 const columns:Column<AgentTaskView>[]=[{key:'name',header:uiText('任务'),render:r=><div className="mist-col"><span className="mist-cell-strong">{r.name}</span><span className="mist-cell-sub">{r.identityName}</span></div>},{key:'state',header:uiText('状态'),width:'150px',render:row=>{
  const unavailable=listNeedsRead&&livePlatformTask(row);
  return <Pill tone={unavailable?'warn':tone(row.state)}>{uiText(statusLabel(row,unavailable))}</Pill>;
 }},{key:'usage',header:uiText('业务操作'),width:'90px',render:r=><span>{r.stepsUsed} / {r.stepLimit}</span>,hideOnMobile:true},...(rowAction?[{key:'act',header:'',width:'90px',render:rowAction}]:[])];
 const control=(row:AgentTaskView)=><div className="mist-row" data-wrap>
  {row.executor!=='platform'&&!['succeeded','failed','cancelled','expired','budget_exhausted','access_changed'].includes(row.state)&&<Button disabled={!endpoint||busy} onClick={()=>begin({kind:'issue',requestId:crypto.randomUUID(),row})}>{uiText('连接Agent')}</Button>}
  {row.state==='paused'&&<Button disabled={busy} onClick={()=>begin({kind:'resume',requestId:crypto.randomUUID(),row})}>{uiText('继续任务')}</Button>}
  {['queued','running','waiting_time','waiting_condition','waiting_human'].includes(row.state)&&<Button disabled={busy} onClick={()=>begin({kind:'pause',requestId:crypto.randomUUID(),row})}>{uiText('暂停任务')}</Button>}
  {row.canControl&&<Button variant="quiet" disabled={busy} onClick={()=>begin({kind:'cancel',requestId:crypto.randomUUID(),row})}>{uiText('停止任务')}</Button>}
 </div>;
 return <div className="mist-col">
  <div className="mist-row"><span className="mist-spacer"/><Button icon={RefreshCw} disabled={loading||busy} onClick={()=>void currentLoad.current()}>{uiText('刷新')}</Button>{(pendingCreation||!rowAction||active.some(i=>i.kind!=='personal'))&&<Button variant={rowAction?'secondary':'primary'} icon={pendingCreation?RefreshCw:Plus} disabled={busy||(!pendingCreation&&(loading||!active.length))} title={pendingCreation?undefined:uiText(aiUnavailable?'当前无AI使用权限':!active.length?'请先启用Agent连接':undefined)} onClick={()=>begin({kind:'create',requestId:pendingCreation?.requestId??crypto.randomUUID(),identityId:'',name:'',instructions:'',executor:'external'})}>{uiText(pendingCreation?'核对原交办':'新建任务')}</Button>}</div>
  {error&&<FailureNotice title="任务读取失败" detail={error} />}
  {!error&&connectionError&&<FailureNotice title="Agent连接读取失败" detail={connectionError} />}
  {(!error||page.items.length>0)&&<DataTable ariaLabel={uiText('Agent任务')} loading={loading} columns={columns} rows={page.items} rowKey={r=>r.id} onRowClick={r=>void openDetail(r.id)} empty={<EmptyState icon={Bot} title={uiText(active.length||rowAction?'暂无任务':'暂无可用的Agent连接')} action={!active.length&&!rowAction?<Button onClick={onConnections}>{uiText('管理连接')}</Button>:undefined}/>} />}
  {page.nextCursor&&<Button loading={loadingMore} onClick={()=>void load(true,false)}>{uiText('加载更多')}</Button>}
  <Drawer open={!!detailTarget} onClose={closeDetail} title={detail?.name??uiText('任务')} footer={detail&&detail.canControl?control(detail):undefined}>
   {opening&&!detail&&<Skeleton/>}
   {detailError&&detailTarget&&<FailureNotice title="任务详情读取失败" detail={detailError} retry={()=>void openDetail(detailTarget)}/>}
   {detail&&<div className="mist-col"><div className="mist-row" data-wrap><Pill tone={tone(detail.state)}>{uiText(statusLabel(detail,detailProgressUnavailable))}</Pill>
    {detailRetryAt?<XiaozhuPhaseTimer at={detailRetryAt} countdown/>:detailModelSince&&<XiaozhuPhaseTimer at={detailModelSince}/>}
    {contentRestricted(detail)&&detail.state!=='access_changed'&&<Pill tone="warn">{uiText('权限已变化')}</Pill>}
    {detailOrigin&&<Button size="sm" variant="quiet" icon={detailOrigin.icon} onClick={()=>nav.go('assistant',detailOrigin.id,{section:detailOrigin.section,...(detailOrigin.automationId?{automationId:detailOrigin.automationId}:{})})}>{uiText(detailOrigin.label)}</Button>}
   </div>
    {preparedMedia&&<p className="mist-muted" role="status">{preparedMedia}</p>}
    {detailToolStep&&<div className="mist-row mist-muted mist-agent-task-phase" data-wrap>
      <span role="status">{uiText(detailToolStep)}</span>
      {detailProgress?.executionStageSince&&<XiaozhuPhaseTimer at={detailProgress.executionStageSince}/>}
    </div>}
    <KeyValue items={[
      {label:uiText('执行方式'),value:uiText(detail.executor==='platform'?'平台执行':'外部客户端')},
      {label:uiText('Agent连接'),value:detail.identityName},
      ...(detail.canControl&&detail.state!=='access_changed'?[{label:uiText('办理权限'),value:uiText(detail.mode==='read'?'只读':'可办理')}]:[]),
      {label:uiText('负责人'),value:detail.ownerName},
      {label:uiText('有效期至'),value:time(detail.expiresAt)},
      {label:uiText('最近心跳'),value:time(detail.lastHeartbeatAt)},
      {label:uiText('业务操作'),value:`${detail.stepsUsed} / ${detail.stepLimit}`},
      {label:uiText('累计执行 / 上限'),value:`${duration(detail.runtimeUsedMs)} / ${duration(detail.runtimeLimitMs)}`},
    ]} />
    {(detail.waitingFor||detail.resumeAt||detail.wakeReason)&&<KeyValue items={[...(detail.waitingFor?[{label:uiText('等待资料'),value:detail.waitingFor.label}]:[]),...(detail.resumeAt?[{label:uiText(detail.waitingFor?'等待截止':'计划继续'),value:time(detail.resumeAt)}]:[]),...(detail.wakeReason?[{label:uiText('继续原因'),value:uiText(detail.wakeReason==='changed'?'资料已变化':'到达最晚时间')}]:[])]}/>}
    {detail.waitingFor?.link&&<Button onClick={openOriginal}>{uiText('查看原资料')}</Button>}
    {detail.instructions&&<div className="mist-col"><span className="mist-label">{uiText('任务内容')}</span><p className="mist-sub">{detail.instructions}</p></div>}
    {detailQuotaPause&&<Banner tone="warn" title={uiText('今日模型额度已用完')}>{uiText('额度恢复后，可在任务到期前继续。')}</Banner>}
    {detailIssue&&<Banner tone="bad" title={uiText(AGENT_TASK_ISSUE_LABEL[detailIssue.code])}>{!detailProgressUnavailable&&detail.state==='queued'&&detailIssue.retryAt?uiText('下次重试')+' '+time(detailIssue.retryAt):undefined}</Banner>}{detail.checkpoint&&<Banner tone="ai" title={uiText('最近检查点')}>{detail.checkpoint}</Banner>}{detail.result&&!contentRestricted(detail)&&<TaskReport key={detail.id} task={detail} readAttachment={readAttachment} downloadAttachment={downloadVisibleAttachment}/>}
    {!!dueOrderCount&&!contentRestricted(detail)&&detail.state!=='access_changed'&&
     <AgentTaskDueOrders key={'due-orders:'+detail.id} endpoint={base+'/'+encodeURIComponent(detail.id)+'/due-orders'} count={dueOrderCount}
      onAccessChanged={()=>hideDetailContents(detail.id,restrictReport({...detail,state:'access_changed'}))}
      onOpenOrder={id=>{
       if(nav.route.section!=='tasks'||nav.route.id!==detail.id)nav.go('assistant',detail.id,{section:'tasks',automationId:detail.automationId});
       nav.go('orders/detail',id);
      }}/>}
    {detail.restorableOriginalId&&<XiaozhuRestoreOriginal key={scope+':'+detail.id+':'+detail.version}
      workspaceId={workspaceId} taskId={detail.id} fileId={detail.restorableOriginalId} onRestored={(_signal,item)=>void readDetail(detail.id,false,item)} onAccessChanged={item=>hideDetailContents(detail.id,item??restrictReport({...detail,state:'access_changed'}))}/>}
    {(detail.questions??[]).map(q=><div className="mist-col" key={q.id}>
     <span className="mist-label">{uiText(q.answeredAt?'Agent提问':'待补充资料')}</span>
     <p className="mist-sub mist-xz-question-copy">{agentQuestionCopy(q.question)}</p>
     {(q.answer||!!q.attachmentIds?.length)&&<><span className="mist-label">{uiText('本人答复')}</span>
      {q.answer&&<p className="mist-sub mist-xz-question-copy">{q.answer}</p>}
      {!!q.attachmentIds?.length&&<div className="mist-row" data-wrap>
       {detailAttachments.map((file,index)=>q.attachmentIds?.includes(file.id)&&
        <Button key={file.id} icon={Eye} size="sm" variant="quiet" onClick={()=>setAnswerPreview({taskId:detail.id,fileId:file.id})}>
         {detailAttachmentLabels[index]}
        </Button>)}
      </div>}
     </>}
     {!q.answeredAt&&detail.canControl&&['waiting_human','paused'].includes(detail.state)&&<Button onClick={()=>begin({kind:'answer',row:detail,questionId:q.id,answer:'',requestId:crypto.randomUUID()})}>{uiText('补充资料')}</Button>}
    </div>)}
    {detail.state==='waiting_human'&&detail.waitingProposalIds.length>0&&<Button onClick={()=>nav.go('cockpit')}>{uiText('查看待确认事项')}</Button>}
    <Button variant="quiet" icon={Copy} onClick={()=>void copy(detail.id)}>{uiText('复制任务编号')}</Button>
    {!contentRestricted(detail)&&detail.state!=='access_changed'&&<>
     {history.items.map((event,i)=><div className="mist-row" key={i}><span>{uiText(ACTION[event.action]??event.action)}</span><span className="mist-spacer"/><span className="mist-sub">{event.actorName} · {time(event.at)}</span></div>)}{historyError&&<FailureNotice title="任务记录读取失败" detail={historyError.message} retry={()=>void readDetailHistory(detail.id,historyError.cursor?{cursor:historyError.cursor}:{refresh:true})}/>}
     {history.nextCursor&&<Button disabled={historyLoading} onClick={()=>void readDetailHistory(detail.id,{cursor:history.nextCursor})}>{uiText('更多记录')}</Button>}
    </>}
   </div>}
  </Drawer>
  <Dialog open={!!plan} onClose={closePlan} title={uiText(create?'新建任务':answer?'补充资料':plan?.kind==='issue'?'连接Agent':plan?.kind==='pause'?'暂停任务':plan?.kind==='resume'?'继续任务':'停止任务')} footer={<><Button disabled={busy} onClick={closePlan}>{uiText(uncertain?'关闭':'取消')}</Button>{answer&&reenteringAnswer&&<Button disabled={busy} onClick={()=>replaceAnswer(answer)}>{uiText('填写新答复')}</Button>}<Button variant={plan?.kind==='cancel'?'danger':'primary'} loading={busy} disabled={busy||!!createMayWrite&&(!create.identityId||!create.name.trim()||!create.instructions.trim()||create.executor==='platform'&&!platformAvailable)||!!answer&&(!uncertain||reenteringAnswer)&&!answer.answer.trim()&&!answer.files?.length} onClick={()=>void submit()}>{uiText(create?.receiptMissing?'重发原任务':answer?.receiptMissing?'重发原答复':uncertain?'核对原操作':create?'安排任务':answer?'提交答复':plan?.kind==='issue'?'生成任务连接':'确认')}</Button></>}>
   <div className="mist-col">{failure&&<Banner tone="bad" title={uiText(failure)}/>}
    {create?.executor==='platform'&&!platformAvailable&&<Banner tone="bad" title={uiText('平台执行暂不可用')}/>}{create?<FormGrid><Field label={uiText('执行方式')} required full><Select value={create.executor} disabled={uncertain||busy} options={[{value:'external',label:uiText('外部客户端')},{value:'platform',label:uiText('平台执行')}]} onChange={e=>setPlan({...create,executor:e.target.value as 'external'|'platform'})}/></Field><Field label={uiText('Agent连接')} required full><Select value={create.identityId} disabled={uncertain} onChange={e=>setPlan({...create,identityId:e.target.value})} placeholder={uiText('请选择连接')} options={active.map(i=>({value:i.id,label:`${i.name} · ${uiText(i.mode==='read'?'只读':'可办理')}`}))}/></Field><Field label={uiText('任务名称')} required full><TextInput value={create.name} disabled={uncertain} onChange={e=>setPlan({...create,name:e.target.value})} maxLength={60}/></Field><Field label={uiText('任务内容')} required full><TextArea value={create.instructions} disabled={uncertain} onChange={e=>setPlan({...create,instructions:e.target.value})} maxLength={4000} rows={5}/></Field></FormGrid>:answer?<><KeyValue items={[{label:uiText('任务'),value:answer.row.name}]} />
    {answerPicker?.choices.length ? <>
     <p className="mist-sub">{uiText(answerPicker.prompt)}</p>
     <XiaozhuAttachmentChoices {...answerPicker} selected={answer.answer} disabled={answerLocked} onChoose={label=>setPlan({...answer,answer:label})} />
    </> : visualPages.length ? <XiaozhuVisualPageChoices choices={visualPages} value={answer.answer}
      disabled={answerLocked} onChange={value=>setPlan({...answer,answer:value})}/> : <>
     {answerQuestion?.worksheetChoiceNames?.length
       ? <XiaozhuWorksheetChoices names={answerQuestion.worksheetChoiceNames} selected={answer.answer}
           disabled={answerLocked} onChoose={value=>setPlan({...answer,answer:value})}/>
       : <p className="mist-sub mist-xz-question-copy">{agentQuestionCopy(answerQuestion?.question??'')}</p>}
     <Field label={uiText(answerQuestion?.worksheetChoiceNames?.length?'工作表名称':'答复')} required={!canAttachAnswer}><TextArea value={answer.answer} disabled={answerLocked} onChange={e=>updateAnswer(answer,{answer:e.target.value})} maxLength={4000} rows={5}/></Field>
     {canAttachAnswer&&<XiaozhuAnswerFiles key={answerPlanKey(answer)} existing={answer.row.attachments}
       files={answer.files??[]} disabled={busy||uncertain} onChange={files=>updateAnswer(answer,{files})}/>}
    </>}
   </>:plan&&'row'in plan?<><KeyValue items={[{label:uiText('任务'),value:plan.row.name},{label:uiText('当前状态'),value:uiText(statusLabel(plan.row))}]} />{plan.kind==='cancel'&&<p className="mist-sub">{uiText('停止后不再续办，已办理的业务保留。')}</p>}{plan.kind==='issue'&&plan.row.state==='running'&&<p className="mist-sub">{uiText('重新连接将中断当前执行器。')}</p>}</>:null}
   </div>
  </Dialog>
  <Dialog open={!!credential} onClose={()=>setCredential(null)} title={uiText('任务连接')} footer={<><Button onClick={()=>setCredential(null)}>{uiText('关闭')}</Button><Button icon={Copy} disabled={!credential||!endpoint} onClick={()=>credential&&endpoint&&void copy(JSON.stringify({mcpServers:{'bambook-task':{url:endpoint,headers:{'x-bambook-task-control':credential.token}}}},null,2))}>{uiText('复制配置')}</Button></>}>
   {credential&&<FormGrid><Field label={uiText('连接地址')} full><TextInput value={endpoint??''} readOnly/></Field><Field label={uiText('连接凭据')} full><TextInput type="password" value={credential.token} readOnly/></Field><KeyValue items={[{label:uiText('任务'),value:credential.item.name},{label:uiText('有效期至'),value:time(credential.item.expiresAt)}]}/></FormGrid>}
  </Dialog>
  {detail&&answerPreviewFile&&<FilePreview files={[answerPreviewFile]} index={0} onIndex={()=>{}} onClose={()=>setAnswerPreview(undefined)}
   load={(_file,signal)=>readAttachment(detail.id,answerPreviewFile,signal)} onDownload={()=>downloadVisibleAttachment(detail.id,answerPreviewFile)}/>}
 </div>;
}

function TaskReport({ task, readAttachment, downloadAttachment }: {
 task: AgentTaskView;
 readAttachment:(taskId:string,file:TaskAttachment,signal?:AbortSignal)=>Promise<Blob>;
 downloadAttachment:(taskId:string,file:TaskAttachment)=>Promise<void>;
}) {
 const workspace = useMistWorkspace(), session = useMistSession(), nav = useNav();
 const [selection, setSelection] = React.useState<{ fileId: string; target?:TaskAttachmentTarget }>();
 const reportBody = React.useRef<HTMLDivElement>(null), clickedSource = React.useRef<HTMLButtonElement | null>(null);
 const scope = session.sessionKey + ':' + workspace.workspace?.id;
 const { sourcePosition } = nav.route;
 const openRecord = (view: string, id: string, target?: RouteTarget) => {
  // A task opened from a list row has no history entry until it leaves the drawer.
  if (nav.route.section !== 'tasks' || nav.route.id !== task.id) nav.go('assistant', task.id, { section: 'tasks' });
  const route = readMistRoute();
  const button = clickedSource.current;
  const body = button?.closest<HTMLElement>('.mist-drawer-body');
  if (route.view === 'assistant' && route.section === 'tasks' && route.id === task.id && body && button && reportBody.current) {
   const recordKey=button.dataset.reportRecord;
   const citation=reportCitationButtons(reportBody.current,recordKey).indexOf(button);
   if (citation >= 0) {
    const offset = button.getBoundingClientRect().top - body.getBoundingClientRect().top;
    rememberMistSource(route, { view:'assistant', scope, taskId:task.id, version:task.version, updatedAt:task.updatedAt, citation, offset, recordKey });
   }
  }
  nav.go(view, id, target);
 };
 React.useLayoutEffect(() => {
  if (sourcePosition?.view !== 'assistant' || sourcePosition.conversationId || sourcePosition.scope !== scope || sourcePosition.taskId !== task.id
   || sourcePosition.version !== task.version || sourcePosition.updatedAt !== task.updatedAt) return;
  const button=reportBody.current&&reportCitationButtons(reportBody.current,sourcePosition.recordKey)[sourcePosition.citation];
  const body = button?.closest<HTMLElement>('.mist-drawer-body');
  if (!button || !body || !Number.isFinite(sourcePosition.offset)) return;
  // Let both drawers finish their initial focus before restoring the original citation.
  const frame = requestAnimationFrame(() => {
   body.scrollTop += button.getBoundingClientRect().top - body.getBoundingClientRect().top - sourcePosition.offset;
   button.focus({ preventScroll:true });
  });
  return () => cancelAnimationFrame(frame);
 }, [sourcePosition, scope, task.id, task.version, task.updatedAt]);

 const files = task.attachments ?? [];
 const index = files.findIndex(file => file.id === selection?.fileId);
 const file = files[index];
 React.useEffect(() => {
  if (selection && !file) setSelection(undefined);
 }, [selection, file]);

 const open = (attachment: TaskAttachment, target?:TaskAttachmentTarget) => setSelection({ fileId: attachment.id, target });
 return <>
  <Card>
   <CardHeader title={uiText('Agent执行报告')}/>
   <CardBody>
    <div ref={reportBody} onClickCapture={event => {
     clickedSource.current = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button.mist-xz-ref') : null;
    }}>
     <XiaozhuTaskMarkdown task={task} onOpen={openRecord} onOpenAttachment={files.length ? open : undefined}/>
    </div>
   </CardBody>
  </Card>
  {file&&<FilePreview files={files} index={index} displayNames={taskAttachmentLabels(files)}
    initialPdfPage={typeof selection?.target==='number'?selection.target:undefined}
    initialSheetName={typeof selection?.target==='string'?selection.target:typeof selection?.target==='object'?selection.target.sheet:undefined}
    initialSheetRow={typeof selection?.target==='object'?selection.target.row:undefined}
    onIndex={next=>setSelection({fileId:files[next].id})} onClose={()=>setSelection(undefined)}
    load={(_file,signal)=>readAttachment(task.id,file,signal)}
    onDownload={()=>downloadAttachment(task.id,file)}/>}
 </>;
}
