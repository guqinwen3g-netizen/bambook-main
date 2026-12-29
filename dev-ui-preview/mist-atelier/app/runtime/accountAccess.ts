import { getAuthApiBase } from '../../../../services/authService';
export class AccountAccessError extends Error {
 constructor(message:string, public readonly code?:string, public readonly retryAfterSeconds=0){super(message);this.name='AccountAccessError';}
}
function retryAfter(value:unknown){const seconds=Number(value);return Number.isFinite(seconds)?Math.min(3600,Math.max(0,Math.ceil(seconds))):0;}
const ACCOUNT_ACCESS_TIMEOUT_MS = 35_000;
function isPlainJsonObject(value: unknown): value is Record<string, any> {
 return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
async function request(path:string,body:unknown){
 const controller=new AbortController();
 let timedOut=false;
 const timer=setTimeout(()=>{timedOut=true;controller.abort();},ACCOUNT_ACCESS_TIMEOUT_MS);
 const raceAbort=<T,>(task:Promise<T>):Promise<T>=>{
  let onAbort:(()=>void)|undefined;
  const aborted=new Promise<never>((_,reject)=>{
   if(controller.signal.aborted){reject(new DOMException('Timeout','TimeoutError'));return;}
   onAbort=()=>reject(new DOMException('Timeout','TimeoutError'));
   controller.signal.addEventListener('abort',onAbort,{once:true});
  });
  return Promise.race([task,aborted]).finally(()=>{if(onAbort)controller.signal.removeEventListener('abort',onAbort);});
 };
 try{
  let response:Response;
  try{response=await raceAbort(fetch(getAuthApiBase()+'/auth/account-access/'+path,{method:'POST',credentials:'omit',cache:'no-store',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}));}
  catch(e){const timeout=timedOut||(e instanceof Error&&e.name==='TimeoutError');throw new AccountAccessError(timeout?(path==='complete'?'结果尚未确认，请尝试使用新密码登录。':'结果尚未确认，请先检查邮箱。'):'连接失败，请检查网络后重试。',timeout?'REQUEST_UNCONFIRMED':'NETWORK_ERROR',timeout&&path==='request'?60:0);}
  let value:unknown;
  try{value=await raceAbort(response.json());}
  catch(e){if(timedOut||(e instanceof Error&&e.name==='TimeoutError'))throw new AccountAccessError(path==='complete'?'结果尚未确认，请尝试使用新密码登录。':'结果尚未确认，请先检查邮箱。','REQUEST_UNCONFIRMED',path==='request'?60:0);throw new AccountAccessError(response.status===429?'操作频繁，请稍后重试。':'服务暂不可用，请稍后重试。',response.status===429?'RATE_LIMITED':'SERVICE_UNAVAILABLE',retryAfter(response.headers.get('Retry-After')));}
  if(!isPlainJsonObject(value))throw new AccountAccessError(response.status===429?'操作频繁，请稍后重试。':'服务暂不可用，请稍后重试。',response.status===429?'RATE_LIMITED':'SERVICE_UNAVAILABLE',retryAfter(response.headers.get('Retry-After')));
  if(!response.ok||value.ok===false)throw new AccountAccessError(typeof value.message==='string'&&value.message?value.message:'操作未完成，请重试。',typeof value.code==='string'?value.code:undefined,Math.max(retryAfter(response.headers.get('Retry-After')),retryAfter(value.retryAfterSeconds)));
  return value;
 }finally{clearTimeout(timer);}
}
export const accountAccessApi={requestRecovery:(email:string)=>request('request',{email}),complete:(input:{email:string;kind:'invite'|'recovery';token:string;password:string})=>request('complete',input)};
