import type { CompanySettingsSnapshot, CompanySettingsPatch } from '../../../../server/src/platform/companySettings';
import { getAuthHeaders } from '../../../../services/authHeaders';
import { adoptIssuedSession, type AuthUser } from '../../../../services/authService';
import { requestMistAuthRecheck } from './authRecheck';
export type Invitation = {status:'sent'|'unconfirmed'|'unavailable'|'cooldown'|'accepted'|'sending'|'manual';message?:string;at?:string};
export type PlatformCompany = { id:string; slug:string; name:string; legalName?:string|null; status:'active'|'suspended'|'closed'; plan:string; seatLimit:number|null; members:number; workspaces:number; createdAt:string };
export type PlatformMember = { userId:string; displayName:string; email:string; accountStatus:string; memberStatus:string; jobTitle:string|null; companyAdministrator?:boolean;joinedAt:string|null; invitation?:Invitation|null };
export type CompanyDraft = { name:string; slug:string; ownerName:string; ownerEmail:string; ownerRoleCode?:string;deliveryMode?:'invite'|'password';initialPassword?:string; seatLimit?:number|null };
const PLATFORM_REQUEST_TIMEOUT_MS = 30_000;
async function call<T>(path:string, method='GET', body?:unknown, signal?:AbortSignal):Promise<T>{
 const controller=new AbortController();
 let timedOut=false;
 const onAbort=()=>controller.abort(signal?.reason);
 if(signal){if(signal.aborted)controller.abort(signal.reason);else signal.addEventListener('abort',onAbort,{once:true});}
 const timer=setTimeout(()=>{timedOut=true;controller.abort();},PLATFORM_REQUEST_TIMEOUT_MS);
 const raceAbort=<R,>(task:Promise<R>):Promise<R>=>{
  let onSignalAbort:(()=>void)|undefined;
  const aborted=new Promise<never>((_,reject)=>{
   if(controller.signal.aborted){reject(controller.signal.reason??Object.assign(new Error('Aborted'),{name:'AbortError'}));return;}
   onSignalAbort=()=>reject(controller.signal.reason??Object.assign(new Error('Aborted'),{name:'AbortError'}));
   controller.signal.addEventListener('abort',onSignalAbort,{once:true});
  });
  return Promise.race([task,aborted]).finally(()=>{if(onSignalAbort)controller.signal.removeEventListener('abort',onSignalAbort);});
 };
 let response:Response;
 let data:any;
 try{
  try{response=await raceAbort(fetch('/api/platform'+path,{method,signal:controller.signal,credentials:'include',cache:'no-store',headers:{...getAuthHeaders(),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})}));}
  catch(error){if(timedOut)throw Object.assign(new Error('平台服务请求超时，请检查网络后重试。'),{status:0,code:'TIMEOUT'});if(signal?.aborted||(error instanceof Error&&error.name==='AbortError'))throw error;throw Object.assign(new Error('平台服务连接失败，请检查网络后重试。'),{status:0,code:'NETWORK_ERROR'});}
  if(response.status===401&&!controller.signal.aborted&&!signal?.aborted)requestMistAuthRecheck();
  try{data=await raceAbort(response.json());}
  catch(error){if(timedOut)throw Object.assign(new Error('平台服务请求超时，请检查网络后重试。'),{status:0,code:'TIMEOUT'});if(signal?.aborted||(error instanceof Error&&error.name==='AbortError'))throw error;throw Object.assign(new Error(`平台服务返回异常（HTTP ${response.status}），请重新读取或稍后重试。`),{status:response.status});}
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);}
 if(!data||typeof data!=='object'||Array.isArray(data)){
  if(!response.ok)throw Object.assign(new Error('操作未完成，请重试。'),{status:response.status});
  throw Object.assign(new Error(`平台服务返回异常（HTTP ${response.status}），请重新读取或稍后重试。`),{status:response.status,code:'INVALID_RESPONSE'});
 }
 if(!response.ok||data.ok===false){const msg=typeof data.message==='string'&&data.message.trim()?data.message:'操作未完成，请重试。';throw Object.assign(new Error(msg),{status:response.status,code:data.error});}return data as T;
}
export type PlatformDefaults = { plan:string; seatLimit:number|null; version:number };
export type PlatformStaff = { id:string; displayName:string; email:string|null; status:string; lastLoginAt:string|null; invitation?:Invitation|null };
export type PlatformAudit = { id:string; action:string; targetId:string|null; createdAt:string; actor:{displayName:string;email:string|null} };
export const platformAdminApi={
 companySettings:(id:string,signal?:AbortSignal)=>call<{snapshot:CompanySettingsSnapshot}>('/companies/'+encodeURIComponent(id)+'/settings','GET',undefined,signal),
 saveCompanySettings:(id:string,input:{requestId:string;expectedRevision:number;patch:CompanySettingsPatch})=>call<{snapshot:CompanySettingsSnapshot;receipt:import('../../../../server/src/shared/mistWorkspace').MistRunReceipt}>('/companies/'+encodeURIComponent(id)+'/settings','PATCH',input),
 resendStaff:(id:string)=>call<{invitation:Invitation}>('/staff/'+encodeURIComponent(id)+'/invitation','POST',{}),
 resendMember:(companyId:string,userId:string)=>call<{invitation:Invitation}>('/companies/'+encodeURIComponent(companyId)+'/invitations/'+encodeURIComponent(userId),'POST',{}),
 settings:(signal?:AbortSignal)=>call<{defaults:PlatformDefaults}>('/settings','GET',undefined,signal),
 saveSettings:(defaults:PlatformDefaults)=>call<{defaults:PlatformDefaults}>('/settings','PATCH',defaults),
 createStaff:(draft:{displayName:string;email:string})=>call<{staff:PlatformStaff;invitation:Invitation}>('/staff','POST',draft),
 staff:(signal?:AbortSignal)=>call<{staff:PlatformStaff[]}>('/staff','GET',undefined,signal),
 updateStaff:(id:string,status:string)=>call('/staff/'+encodeURIComponent(id),'PATCH',{status}),
 audit:(page:number,signal?:AbortSignal)=>call<{logs:PlatformAudit[];total:number;page:number}>('/audit?page='+page,'GET',undefined,signal),
 list:(signal?:AbortSignal)=>call<{companies:PlatformCompany[]}>('/companies','GET',undefined,signal),
 create:(draft:CompanyDraft)=>call<{company:PlatformCompany;owner:{email:string};invitation:Invitation}>('/companies','POST',draft),
 update:(id:string,draft:{status:string;plan:string;seatLimit:number|null})=>call('/companies/'+encodeURIComponent(id),'PATCH',draft),
 members:(id:string,signal?:AbortSignal)=>call<{members:PlatformMember[]}>('/companies/'+encodeURIComponent(id)+'/members','GET',undefined,signal),
 addMember:(id:string,email:string)=>call('/companies/'+encodeURIComponent(id)+'/members','POST',{email}),
 enterCompany:(id:string)=>call<{token:string;user:AuthUser;logoutTicket?:string}>('/companies/'+encodeURIComponent(id)+'/management-session','POST',{}),
 exitCompany:()=>call<{token:string;user:AuthUser;logoutTicket?:string}>('/management-session/exit','POST',{}),
 removeMember:(id:string,userId:string)=>call('/companies/'+encodeURIComponent(id)+'/members/'+encodeURIComponent(userId),'DELETE'),
};

/** 平台切换公司范围后使用服务端签发的会话，保持真实平台身份。 */
export async function enterCompanyManagement(companyId:string){const result=await platformAdminApi.enterCompany(companyId);return adoptIssuedSession(result.token,result.user,result.logoutTicket);}
export async function exitCompanyManagement(){const result=await platformAdminApi.exitCompany();return adoptIssuedSession(result.token,result.user,result.logoutTicket);}
