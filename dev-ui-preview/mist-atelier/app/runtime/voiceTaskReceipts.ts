import React from 'react';
import type {AgentTaskView} from '../../../../server/src/shared/mistAgentTasks';
import {withRequestDeadline} from './requestDeadline';
import {mistApiRequest} from './workspace';

type VoiceReceipt = {requestId:string; item:AgentTaskView};
export type VoiceAnswerReceipt = {requestId:string; taskId:string; questionId:string};
type VoiceSession = {id:string; conversationId:string; confirmed:string[]; reviewUntil?:number};
const SESSION_LIMIT=6;
const RECEIPT_LIMIT=100;
const RECEIPT_TIMEOUT_MS=5000;
const RETRY_DELAY_MS=1500;
const RECHECK_INTERVAL_MS=10_000;
const REVIEW_WINDOW_MS=5*60_000;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const conversationPattern=/^[A-Za-z0-9_-]{8,64}$/;
const voiceRequest=/^voice-[a-f0-9]{56}$/;

function loadSessions(key:string) {
  const sessions=new Map<string,VoiceSession>();
  if(!key)return sessions;
  try {
    const stored=JSON.parse(sessionStorage.getItem(key)??'null');
    if(Array.isArray(stored))for(const entry of stored.slice(-SESSION_LIMIT)){
      if(typeof entry?.id!=='string'||!uuid.test(entry.id)||typeof entry.conversationId!=='string'
        ||!conversationPattern.test(entry.conversationId)||!Array.isArray(entry.confirmed))continue;
      sessions.set(entry.id,{id:entry.id,conversationId:entry.conversationId,
        confirmed:entry.confirmed.filter((id:unknown)=>typeof id==='string'&&voiceRequest.test(id)).slice(-RECEIPT_LIMIT),
        reviewUntil:Number.isSafeInteger(entry.reviewUntil)?entry.reviewUntil:undefined});
    }
  } catch { /* Recovery can still work for calls begun in this page. */ }
  return sessions;
}

function saveSessions(key:string,sessions:Map<string,VoiceSession>) {
  try {
    if(sessions.size)sessionStorage.setItem(key,JSON.stringify([...sessions.values()]));
    else sessionStorage.removeItem(key);
  } catch { /* Keep current calls in memory when tab storage is unavailable. */ }
}

function checkReceipt(value:unknown, session:VoiceSession):value is VoiceReceipt {
  if(!value||typeof value!=='object')return false;
  const {requestId,item}=value as Partial<VoiceReceipt>;
  return typeof requestId==='string'&&voiceRequest.test(requestId)&&!!item
    &&typeof item.id==='string'&&uuid.test(item.id)&&item.executor==='platform'
    &&typeof item.createdAt==='string'&&typeof item.updatedAt==='string'
    &&item.conversationId===session.conversationId&&!item.automationId;
}

function checkAnswerReceipt(value:unknown):value is VoiceAnswerReceipt {
  if(!value||typeof value!=='object')return false;
  const {requestId,taskId,questionId}=value as Partial<VoiceAnswerReceipt>;
  return typeof requestId==='string'&&voiceRequest.test(requestId)
    &&typeof taskId==='string'&&uuid.test(taskId)&&typeof questionId==='string'&&uuid.test(questionId);
}

export function useVoiceTaskReceipts(scope:string,workspaceId:string|undefined,storageScope:string|undefined,
  onTask:(task:AgentTaskView,requestId?:string)=>void,
  onAnswer?:(receipt:VoiceAnswerReceipt,conversationId:string)=>boolean) {
  const key=workspaceId&&storageScope?'mist.xiaozhu.voice-sessions:'+storageScope:'';
  const sessions=React.useMemo(()=>loadSessions(key),[key,scope]);
  const live=React.useRef(sessions);live.current=sessions;
  const onTaskRef=React.useRef(onTask);onTaskRef.current=onTask;
  const onAnswerRef=React.useRef(onAnswer);onAnswerRef.current=onAnswer;
  const active=React.useRef<{sessions:Map<string,VoiceSession>; id:string}|undefined>(undefined);
  const wake=React.useRef<(()=>void)|undefined>(undefined);

  const open=React.useCallback((id:string,conversationId:string)=>{
    if(!key||live.current!==sessions||!uuid.test(id)||!conversationPattern.test(conversationId))return;
    active.current={sessions,id};
    sessions.set(id,{id,conversationId,confirmed:[]});
    if(sessions.size>SESSION_LIMIT)sessions.delete(sessions.keys().next().value!);
    saveSessions(key,sessions);
  },[key,sessions]);

  const acknowledge=React.useCallback((id:string,requestId:string)=>{
    if(live.current!==sessions||!voiceRequest.test(requestId))return;
    const session=sessions.get(id);
    if(!session||session.confirmed.includes(requestId))return;
    session.confirmed=[...session.confirmed,requestId].slice(-RECEIPT_LIMIT);
    saveSessions(key,sessions);
  },[key,sessions]);

  const close=React.useCallback((id:string)=>{
    if(live.current!==sessions||active.current?.sessions!==sessions||active.current.id!==id)return;
    active.current=undefined;
    wake.current?.();
  },[sessions]);

  React.useEffect(()=>{
    if(!key||!workspaceId)return;
    let disposed=false;
    const workspacePath='/api/mist/workspaces/'+encodeURIComponent(workspaceId);
    const path=workspacePath+'/voice/sessions/';
    const inFlight=new Map<string,AbortController>();
    const retryTimers=new Map<string,number>();
    const lastCheck=new WeakMap<VoiceSession,number>();
    const current=()=>!disposed&&live.current===sessions;
    const forget=(id:string)=>{
      sessions.delete(id);
      saveSessions(key,sessions);
    };
    const attempt=async(session:VoiceSession,retried=false)=>{
      if(!current()||sessions.get(session.id)!==session||inFlight.has(session.id)
        ||retryTimers.has(session.id)||active.current?.sessions===sessions&&active.current.id===session.id)return;
      if(session.reviewUntil!==undefined&&session.reviewUntil<=Date.now()){forget(session.id);return;}
      if(!navigator.onLine)return;
      if(!retried){
        const now=performance.now();
        if(now-(lastCheck.get(session)??-Infinity)<RECHECK_INTERVAL_MS)return;
        lastCheck.set(session,now);
      }
      const controller=new AbortController();
      inFlight.set(session.id,controller);
      const retry=()=>{
        if(retried)return;
        const timer=window.setTimeout(()=>{
          retryTimers.delete(session.id);
          void attempt(session,true);
        },RETRY_DELAY_MS);
        retryTimers.set(session.id,timer);
      };
      try{
        const response=await withRequestDeadline(controller,RECEIPT_TIMEOUT_MS,'语音交办结果暂时无法核对',signal=>
          mistApiRequest(path+encodeURIComponent(session.id)+'/task-receipts?conversationId='+encodeURIComponent(session.conversationId),
            {signal,cache:'no-store'}) as Promise<{items?:unknown;answers?:unknown}>);
        if(!current()||controller.signal.aborted||!navigator.onLine||sessions.get(session.id)!==session)return;
        if(!Array.isArray(response?.items))throw Error('语音回执响应无效');
        if(session.reviewUntil===undefined){
          session.reviewUntil=Date.now()+REVIEW_WINDOW_MS;
          saveSessions(key,sessions);
        }
        const receipts=response.items.filter(item=>checkReceipt(item,session));
        for(const {requestId,item} of receipts){
          if(session.confirmed.includes(requestId)||item.contentRestricted||item.state==='access_changed')continue;
          acknowledge(session.id,requestId);
          onTaskRef.current(item,requestId);
        }
        const answers=Array.isArray(response.answers)?response.answers.filter(checkAnswerReceipt):[];
        for(const answer of answers){
          if(!current()||controller.signal.aborted||sessions.get(session.id)!==session)break;
          if(session.confirmed.includes(answer.requestId))continue;
          acknowledge(session.id,answer.requestId);
          if(!onAnswerRef.current?.(answer,session.conversationId))continue;
          const detail=await withRequestDeadline(controller,RECEIPT_TIMEOUT_MS,'语音答复暂时无法核对',signal=>
            mistApiRequest(workspacePath+'/agent-tasks/'+encodeURIComponent(answer.taskId),{signal,cache:'no-store'}) as Promise<{item?:AgentTaskView}>)
            .catch(()=>undefined);
          const item=detail?.item;
          if(current()&&!controller.signal.aborted&&navigator.onLine&&sessions.get(session.id)===session
            &&item?.id===answer.taskId&&item.conversationId===session.conversationId&&item.executor==='platform'
            &&!item.contentRestricted&&item.state!=='access_changed'
            &&item.questions?.some(question=>question.id===answer.questionId&&question.answeredAt))onTaskRef.current(item);
        }
        // A successful snapshot does not settle submissions still committing on the server.
        retry();
      }catch(error){
        if(!current()||!navigator.onLine||inFlight.get(session.id)!==controller)return;
        const status=(error as {status?:number}|undefined)?.status;
        if(status===401||status===403||status===404)forget(session.id);
        else if(!status||status===408||status>=500)retry();
      }finally{if(inFlight.get(session.id)===controller)inFlight.delete(session.id);}
    };
    const recover=()=>{for(const session of sessions.values())void attempt(session);};
    const disconnect=()=>{
      for(const controller of inFlight.values())controller.abort();
      inFlight.clear();
      for(const timer of retryTimers.values())window.clearTimeout(timer);
      retryTimers.clear();
      for(const session of sessions.values())lastCheck.delete(session);
    };
    const visible=()=>{if(document.visibilityState!=='hidden')recover();};
    wake.current=recover;
    window.addEventListener('online',recover);
    window.addEventListener('offline',disconnect);
    window.addEventListener('focus',visible);
    document.addEventListener('visibilitychange',visible);
    recover();
    return ()=>{
      disposed=true;
      wake.current=undefined;
      window.removeEventListener('online',recover);
      window.removeEventListener('offline',disconnect);
      window.removeEventListener('focus',visible);
      document.removeEventListener('visibilitychange',visible);
      disconnect();
    };
  },[acknowledge,key,sessions,workspaceId]);
  return {open,acknowledge,close};
}
