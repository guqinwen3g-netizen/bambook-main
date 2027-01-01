import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import type {TokenPayload} from '../auth/service';
import {hasScope} from '../auth/permissionService';
import type {AgentIdentityView,AgentIdentityEvent} from '../shared/mistAgentIdentities';
import type {AgentActor} from './agentDelegation';
import {AGENT_OPERATE_CEILING,WORK_ASSISTANT_CEILING} from './agentDelegation';
import {fail} from './errors';

export const SERVICE_PREFIX='mist-revision:agent-identity:';
export const SERVICE_HASH='mist-agent-identity:v1';
export const SERVICE_FIELD='__agentIdentity';
const EVENT_PREFIX='mist-revision:agent-identity-event:';
const EVENT_HASH='mist-agent-identity-event:v1';
export const SERVICE_KEY_HEADER='x-bambook-agent-key';
export const SERVICE_KEY_TTL_MS=90*24*60*60*1000;
type Key={generation:string;hash:string;issuedAt:number;expiresAt:number;mode:'read'|'operate';ceiling:string[];credentialVersion?:string;revokedAt?:string};
export type AgentServiceLease={id:string;workspaceId:string;hash:string;ownerId:string;issuedAt:number;expiresAt:number};
export type AgentIdentity={schemaVersion:1;id:string;workspaceId:string;companyId?:string;/** personal：账号本人开通的个人 Agent，负责人固定为本人，每个账号一个。 */kind?:'personal';name:string;ownerId:string;ownerName:string;mode:'read'|'operate';version:number;enabled:boolean;createdAt:string;createdBy:string;key?:Key;lastRequestId:string;lastExpectedVersion?:number;lastAction:string};
export type MakeServiceCredential=(workspaceId:string,id:string,generation:string)=>string;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
const equal=(a:string,b:string)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const isPlainObject=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export const sameScopeSet=(a:readonly string[],b:readonly string[])=>{
  if(!Array.isArray(a)||!Array.isArray(b))return false;
  for(let i=0;i<a.length;i++)if(typeof a[i]!=='string')return false;
  for(let i=0;i<b.length;i++)if(typeof b[i]!=='string')return false;
  const sa=[...new Set(a)].sort(),sb=[...new Set(b)].sort();
  if(sa.length!==sb.length)return false;
  for(let i=0;i<sa.length;i++)if(sa[i]!==sb[i])return false;
  return true;
};
function identifier(v:unknown):string{if(!uuid(v))fail('INVALID_INPUT','Agent身份编号无效',400);return v;}
function requestId(v:unknown):string{if(typeof v!=='string'||!v||v.trim()!==v||v.length>116)fail('INVALID_INPUT','操作编号无效',400);return v;}
const eventRequest=(id:string,rid:string)=>EVENT_PREFIX+id+':'+hash(rid).slice(0,32);
async function unusedOperation(db:any,c:AgentIdentity,rid:string){if(await db.mistCommandReceipt.findUnique({where:{workspaceId_requestId:{workspaceId:c.workspaceId,requestId:eventRequest(c.id,rid)}}}))fail('CONFLICT','操作编号已使用，请刷新后重试',409);}
async function appendEvent(db:any,c:AgentIdentity,actor:TokenPayload,action:AgentIdentityEvent['action'],rid:string,now:number){
 const event:AgentIdentityEvent={action,actor:{id:actor.userId,name:actor.displayName||actor.userId},at:new Date(now).toISOString(),version:c.version,ownerId:c.ownerId,ownerName:c.ownerName,mode:c.mode,enabled:c.enabled};
 await db.mistCommandReceipt.create({data:{id:randomUUID(),workspaceId:c.workspaceId,requestId:eventRequest(c.id,rid),actorId:actor.userId,inputHash:EVENT_HASH,expectedRevision:0,result:{revision:0,identityId:c.id,event},createdAt:new Date(now)}});
}
export function serviceCanManage(actor:TokenPayload){return (actor as any).serviceIdentityAdmin===true||hasScope(actor,'users:write');}
function read(row:any,workspaceId:string):AgentIdentity{
  const c=row?.result?.[SERVICE_FIELD];
  if(!c||row.inputHash!==SERVICE_HASH||row.workspaceId!==workspaceId||c.workspaceId!==workspaceId||c.schemaVersion!==1||row.requestId!==SERVICE_PREFIX+c.id||row.actorId!==c.ownerId||!Number.isSafeInteger(c.version)||c.version<1)fail('NOT_FOUND','Agent身份不存在或无权访问',404);
  return c;
}
export async function identityRecord(db:any,workspaceId:string,id:string){const row=await db.mistCommandReceipt.findUnique({where:{workspaceId_requestId:{workspaceId,requestId:SERVICE_PREFIX+identifier(id)}}});return{row,value:read(row,workspaceId)};}
export async function loadIdentitiesByIds(db:any,workspaceId:string,ids:Iterable<string>):Promise<Map<string,AgentIdentity>>{
  const unique=[...new Set([...ids].filter((id):id is string=>typeof id==='string'&&uuid(id)))];
  const map=new Map<string,AgentIdentity>();
  if(!unique.length)return map;
  if(unique.length>2000)fail('AUTHORIZATION_UNAVAILABLE','Agent身份查询数量超过上限',503);
  for(let offset=0;offset<unique.length;offset+=200){
    const chunk=unique.slice(offset,offset+200);
    const rows=await db.mistCommandReceipt.findMany({where:{workspaceId,inputHash:SERVICE_HASH,requestId:{in:chunk.map(id=>SERVICE_PREFIX+id)}},orderBy:{id:'asc'},take:chunk.length});
    for(const row of rows){
      try{const identity=read(row,workspaceId);map.set(identity.id,identity);}catch{/* 忽略无效记录 */}
    }
  }
  return map;
}
export function identityView(c:AgentIdentity,actor:TokenPayload,now:number,ownerActive=true,ownerName=c.ownerName):AgentIdentityView{
  const key=c.key,own=c.ownerId===actor.userId;
  const state=!c.enabled?'disabled':!ownerActive?'invalid':!key?'pending':key.revokedAt?'revoked':key.expiresAt<=now?'expired':own&&(!hasScope(actor,'ai:chat')||key.credentialVersion!==actor.credentialVersion)?'invalid':'active';
  return{id:c.id,name:c.name,ownerId:c.ownerId,ownerName,mode:c.mode,version:c.version,...(c.kind?{kind:c.kind}:{}),state,createdAt:c.createdAt,...(key?{expiresAt:new Date(key.expiresAt).toISOString(),activatedAt:new Date(key.issuedAt).toISOString()}:{}),canManage:serviceCanManage(actor),canIssue:own&&c.kind!=='personal'&&c.enabled&&hasScope(actor,'ai:chat'),canRevoke:(own||serviceCanManage(actor))&&!!key&&!key.revokedAt};
}
async function save(db:any,row:any,c:AgentIdentity,next:AgentIdentity){
  const updated=await db.mistCommandReceipt.updateMany({where:{id:row.id,workspaceId:c.workspaceId,inputHash:SERVICE_HASH,result:{path:[SERVICE_FIELD,'version'],equals:c.version}},data:{actorId:next.ownerId,result:{revision:0,[SERVICE_FIELD]:next}}});
  if(updated.count!==1)fail('AGENT_IDENTITY_CHANGED','Agent身份已更新，请刷新重试',409);
}
export async function listIdentities(db:any,actor:TokenPayload,workspaceId:string,now:number,directory:Array<{id:string;name:string;active:boolean}>,scope:unknown='mine',cursor?:unknown){
  const manager=serviceCanManage(actor);if(!['mine','company'].includes(scope as string))fail('INVALID_INPUT','查询范围无效',400);if(scope==='company'&&!manager)fail('FORBIDDEN','没有Agent身份管理权限',403);
  const where:any={workspaceId,inputHash:SERVICE_HASH,requestId:{startsWith:SERVICE_PREFIX},...(scope!=='company'?{actorId:actor.userId}:{})};
  if(cursor!==undefined){if(typeof cursor!=='string'||cursor.length>300||!/^[A-Za-z0-9_-]+$/.test(cursor))fail('INVALID_INPUT','翻页位置无效',400);let p:any;try{p=JSON.parse(Buffer.from(cursor as string,'base64url').toString());}catch{fail('INVALID_INPUT','翻页位置无效',400);}if(!uuid(p?.id)||typeof p?.at!=='string'||!Number.isFinite(Date.parse(p.at)))fail('INVALID_INPUT','翻页位置无效',400);where.OR=[{createdAt:{lt:new Date(p.at)}},{createdAt:new Date(p.at),id:{lt:p.id}}];}
  const rows=await db.mistCommandReceipt.findMany({where,orderBy:[{createdAt:'desc'},{id:'desc'}],take:31}),page=rows.slice(0,30),last=page.at(-1);
  return{items:page.map((row:any)=>{const c=read(row,workspaceId),owner=directory.find(m=>m.id===c.ownerId);return identityView(c,actor,now,owner?.active===true,owner?.name??c.ownerName);}),canManage:manager,owners:manager&&scope==='company'?directory.filter(m=>m.active).map(({id,name})=>({id,name})):[],nextCursor:rows.length>30&&last?Buffer.from(JSON.stringify({at:new Date(last.createdAt).toISOString(),id:last.id})).toString('base64url'):null};
}
export async function createIdentity(db:any,actor:TokenPayload,workspaceId:string,input:Record<string,unknown>,owner:{id:string;name:string},now:number,companyId?:string){
  if(!serviceCanManage(actor))fail('FORBIDDEN','没有Agent身份管理权限',403);
  if(!isPlainObject(input))fail('INVALID_INPUT','请填写Agent名称、责任人和权限',400);
  const id=identifier(input.id),name=typeof input.name==='string'?input.name.trim():'';
  if(Object.keys(input).some(k=>!['id','name','ownerId','mode'].includes(k))||!name||name.length>60||/[\u0000-\u001f\u007f]/.test(name)||!['read','operate'].includes(input.mode as string))fail('INVALID_INPUT','请填写Agent名称、责任人和权限',400);
  const actorCompanyId=actor.companyId??null;
  if(companyId!==undefined&&(companyId??null)!==actorCompanyId)fail('CONFLICT','Agent身份归属公司不一致',409);
  const expectedCompanyId=companyId??actor.companyId??null;
  const existing=await db.mistCommandReceipt.findUnique({where:{workspaceId_requestId:{workspaceId,requestId:SERVICE_PREFIX+id}}});
  if(existing){const c=read(existing,workspaceId);if(c.version!==1||c.name!==name||c.ownerId!==owner.id||c.mode!==input.mode||c.createdBy!==actor.userId||(c.companyId??null)!==actorCompanyId)fail('AGENT_IDENTITY_CHANGED','Agent身份已更新，请刷新重试',409);return identityView(c,actor,now);}
  const c:AgentIdentity={schemaVersion:1,id,workspaceId,...(expectedCompanyId!==null?{companyId:expectedCompanyId}:{}),name,ownerId:owner.id,ownerName:owner.name,mode:input.mode as 'read'|'operate',version:1,enabled:true,createdAt:new Date(now).toISOString(),createdBy:actor.userId,lastRequestId:id,lastAction:'created'};
  await db.mistCommandReceipt.create({data:{id:randomUUID(),workspaceId,requestId:SERVICE_PREFIX+id,actorId:owner.id,inputHash:SERVICE_HASH,expectedRevision:0,result:{revision:0,[SERVICE_FIELD]:c},createdAt:new Date(now)}});
  await appendEvent(db,c,actor,'created',id,now);
  return identityView(c,actor,now);
}
/** 个人 Agent 的身份编号由公司与账号确定，保证每个账号只有一个。 */
export function personalIdentityId(workspaceId:string,userId:string){const h=hash('bambook-personal-agent/v1:'+workspaceId+':'+userId);return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;}
/** A voice connection must respect an administrator's personal-Agent disable. No identity is created by this read. */
export async function assertPersonalVoiceAvailable(db:any,actor:TokenPayload,workspaceId:string){
 const id=personalIdentityId(workspaceId,actor.userId),row=await db.mistCommandReceipt.findUnique({where:{workspaceId_requestId:{workspaceId,requestId:SERVICE_PREFIX+id}}});
 if(!row)return;
 const identity=read(row,workspaceId);
 if(identity.kind!=='personal'||identity.ownerId!==actor.userId||!identity.enabled)fail('FORBIDDEN','你的个人 Agent 已被管理员停用',403);
}
/**
 * 第二类个人 Agent（2026-11-04 定案）：账号本人开通，负责人即本人，可办理范围不超过本人当前权限；
 * 需要确认的提议进入本人「接着完成」。开通即签发服务端密钥，密钥只在服务端保存摘要、不返回浏览器。
 * 已开通且有效时直接返回；停用、过期或权限变化后重新开通会轮换密钥。管理员仍可在公司 Agent 身份中停用。
 */
export async function ensurePersonalIdentity(db:any,actor:TokenPayload,workspaceId:string,make:MakeServiceCredential,now:number,companyId?:string){
  if(!hasScope(actor,'ai:chat'))fail('FORBIDDEN','当前账号没有 AI 使用权限',403);
  const actorCompanyId=actor.companyId??null;
  if(companyId!==undefined&&(companyId??null)!==actorCompanyId)fail('CONFLICT','个人 Agent 归属公司不一致',409);
  const expectedCompanyId=companyId??actor.companyId??null;
  const id=personalIdentityId(workspaceId,actor.userId),name=(actor.displayName||'我')+'的 Agent';
  const where={workspaceId_requestId:{workspaceId,requestId:SERVICE_PREFIX+id}};
  const validateExisting=(existing:any):AgentIdentity=>{
    const value=read(existing,workspaceId);
    if(value.kind!=='personal'||value.ownerId!==actor.userId||(value.companyId??null)!==expectedCompanyId)fail('CONFLICT','个人 Agent 编号已被占用',409);
    if(!value.enabled)fail('FORBIDDEN','你的个人 Agent 已被管理员停用',403);
    return value;
  };
  let row=await db.mistCommandReceipt.findUnique({where});
  let c:AgentIdentity;
  if(!row){
    const initial:AgentIdentity={schemaVersion:1,id,workspaceId,...(expectedCompanyId!==null?{companyId:expectedCompanyId}:{}),kind:'personal',name,ownerId:actor.userId,ownerName:actor.displayName||actor.userId,mode:'operate',version:1,enabled:true,createdAt:new Date(now).toISOString(),createdBy:actor.userId,lastRequestId:id,lastAction:'created'};
    let created=false;
    try{
      row=await db.mistCommandReceipt.create({data:{id:randomUUID(),workspaceId,requestId:SERVICE_PREFIX+id,actorId:actor.userId,inputHash:SERVICE_HASH,expectedRevision:0,result:{revision:0,[SERVICE_FIELD]:initial},createdAt:new Date(now)}});
      c=initial;created=true;
    }catch(error:any){
      if(error?.code!=='P2002')throw error;
      try{row=await db.mistCommandReceipt.findUnique({where});}catch(rereadError:any){
        // PostgreSQL 事务内触发 P2002 后进入 25P02 中止态，重抛原始 P2002 以便外层 connectionTransaction 整体重试。
        const aborted=rereadError?.code==='25P02'||rereadError?.meta?.code==='25P02'||/\b25P02\b|current transaction is aborted/i.test(String(rereadError?.message??''));
        if(aborted)throw error;
        throw rereadError;
      }
      if(!row)throw error;
      c=validateExisting(row);
    }
    if(created)await appendEvent(db,c!,actor,'created',id,now);
  }else{
    c=validateExisting(row);
  }
  const currentCeiling=AGENT_OPERATE_CEILING.filter(scope=>hasScope(actor,scope as any));
  const key=c.key,live=key&&!key.revokedAt&&key.expiresAt>now+24*60*60_000&&key.credentialVersion===actor.credentialVersion&&sameScopeSet(currentCeiling,key.ceiling);
  if(live)return identityView(c,actor,now);
  const generation=randomUUID(),token=make(workspaceId,c.id,generation),ceiling=currentCeiling,rid='personal-issue:'+generation;
  const nextKey:Key={generation,hash:hash(token),issuedAt:now,expiresAt:now+SERVICE_KEY_TTL_MS,mode:'operate',ceiling,...(actor.credentialVersion?{credentialVersion:actor.credentialVersion}:{})};
  const next:AgentIdentity={...c,name,ownerName:actor.displayName||c.ownerName,key:nextKey,version:c.version+1,lastRequestId:rid,lastExpectedVersion:c.version,lastAction:'issued'};
  await save(db,row,c,next);await appendEvent(db,next,actor,'issued',rid,now);
  return identityView(next,actor,now);
}
export async function configureIdentity(db:any,actor:TokenPayload,workspaceId:string,id:string,input:Record<string,unknown>,owner:{id:string;name:string},now:number){
  if(!serviceCanManage(actor))fail('FORBIDDEN','没有Agent身份管理权限',403);
  if(!isPlainObject(input)||Object.keys(input).some(k=>!['requestId','version','name','ownerId','mode','enabled'].includes(k)))fail('INVALID_INPUT','Agent身份字段无效',400);
  const rid=requestId(input.requestId),{row,value:c}=await identityRecord(db,workspaceId,id);
  const name=typeof input.name==='string'?input.name.trim():'';
  if(!name||name.length>60||/[\u0000-\u001f\u007f]/.test(name)||!['read','operate'].includes(input.mode as string)||typeof input.enabled!=='boolean')fail('INVALID_INPUT','Agent身份字段无效',400);
  if(c.lastRequestId===rid&&c.lastAction==='configured'){if(input.version!==c.lastExpectedVersion||name!==c.name||owner.id!==c.ownerId||input.mode!==c.mode||input.enabled!==c.enabled)fail('CONFLICT','操作编号已用于其他内容',409);return identityView(c,actor,now);}
  if(input.version!==c.version)fail('AGENT_IDENTITY_CHANGED','Agent身份已更新，请刷新重试',409);
  if(c.kind==='personal'&&(owner.id!==c.ownerId||input.mode!==c.mode))fail('PRECONDITION','个人 Agent 只能停用或改名，不能转给他人或改权限',422);
  await unusedOperation(db,c,rid);
  const next:AgentIdentity={...c,name,ownerId:owner.id,ownerName:owner.name,mode:input.mode as 'read'|'operate',enabled:input.enabled,version:c.version+1,lastRequestId:rid,lastExpectedVersion:c.version,lastAction:'configured'};
  // Reassignment, mode changes and disabling never reactivate a previously delivered key.
  if(c.ownerId!==next.ownerId||c.mode!==next.mode||!next.enabled)next.key=undefined;
  await save(db,row,c,next);await appendEvent(db,next,actor,'configured',rid,now);return identityView(next,actor,now);
}
export async function issueServiceKey(db:any,actor:TokenPayload,workspaceId:string,id:string,input:Record<string,unknown>,make:MakeServiceCredential,now:number){
  if(!isPlainObject(input)||Object.keys(input).some(k=>!['requestId','version'].includes(k)))fail('INVALID_INPUT','密钥字段无效',400);
  const rid=requestId(input.requestId),{row,value:c}=await identityRecord(db,workspaceId,id);
  if(c.ownerId!==actor.userId)fail('FORBIDDEN','长期凭据须由责任人本人启用',403);
  // Personal credentials belong to the platform executor and must never be exported through external Agent activation (including idempotent retries).
  if(c.kind==='personal')fail('FORBIDDEN','个人 Agent 密钥仅供服务端使用',403);
  if(!c.enabled||!hasScope(actor,'ai:chat'))fail('FORBIDDEN','Agent身份或责任人权限已停用',403);
  if(c.lastRequestId===rid&&c.lastAction==='issued'&&c.key){
    if(input.version!==c.lastExpectedVersion||c.key.revokedAt||c.key.expiresAt<=now||c.key.credentialVersion!==actor.credentialVersion||now-c.key.issuedAt>5*60_000)fail('AGENT_IDENTITY_CHANGED','密钥已更新，请重新轮换',409);
    const token=make(workspaceId,c.id,c.key.generation);if(!equal(hash(token),c.key.hash))fail('AGENT_IDENTITY_CHANGED','签发环境已更新，请重新轮换密钥',409);
    return{identity:identityView(c,actor,now),token};
  }
  if(input.version!==c.version)fail('AGENT_IDENTITY_CHANGED','Agent身份已更新，请刷新重试',409);
  await unusedOperation(db,c,rid);
  const generation=randomUUID(),token=make(workspaceId,c.id,generation),allowed=c.mode==='operate'?AGENT_OPERATE_CEILING:WORK_ASSISTANT_CEILING;
  const ceiling=allowed.filter(scope=>hasScope(actor,scope as any));
  const key:Key={generation,hash:hash(token),issuedAt:now,expiresAt:now+SERVICE_KEY_TTL_MS,mode:c.mode,ceiling,...(actor.credentialVersion?{credentialVersion:actor.credentialVersion}:{})};
  const next:AgentIdentity={...c,key,version:c.version+1,lastRequestId:rid,lastExpectedVersion:c.version,lastAction:'issued'};await save(db,row,c,next);await appendEvent(db,next,actor,'issued',rid,now);
  return{identity:identityView(next,actor,now),token};
}
export async function revokeServiceKey(db:any,actor:TokenPayload,workspaceId:string,id:string,input:Record<string,unknown>,now:number){
  if(!isPlainObject(input)||Object.keys(input).some(k=>k!=='requestId'&&k!=='version'))fail('INVALID_INPUT','密钥字段无效',400);
  const rid=requestId(input.requestId);
  if(input.version!==undefined&&(typeof input.version!=='number'||!Number.isSafeInteger(input.version)||input.version<1))fail('INVALID_INPUT','Agent身份版本无效',400);
  const {row,value:c}=await identityRecord(db,workspaceId,id);
  if(c.ownerId!==actor.userId&&!serviceCanManage(actor))fail('FORBIDDEN','没有Agent身份管理权限',403);
  if(input.version!==undefined&&input.version!==c.version){
    if(c.lastRequestId===rid&&c.lastAction==='revoked'&&input.version===c.lastExpectedVersion)return identityView(c,actor,now);
    fail('AGENT_IDENTITY_CHANGED','Agent身份已更新，请刷新重试',409);
  }
  if(!c.key||c.key.revokedAt)return identityView(c,actor,now);
  await unusedOperation(db,c,rid);
  const next:AgentIdentity={...c,key:{...c.key,revokedAt:new Date(now).toISOString()},version:c.version+1,lastRequestId:rid,lastExpectedVersion:c.version,lastAction:'revoked'};await save(db,row,c,next);await appendEvent(db,next,actor,'revoked',rid,now);return identityView(next,actor,now);
}
export async function identityHistory(db:any,actor:TokenPayload,workspaceId:string,id:string,cursor?:unknown){
 const {value:c}=await identityRecord(db,workspaceId,id);if(c.ownerId!==actor.userId&&!serviceCanManage(actor))fail('NOT_FOUND','Agent身份不存在或无权访问',404);
 const where:any={workspaceId,inputHash:EVENT_HASH,requestId:{startsWith:EVENT_PREFIX+c.id+':'}};
 if(cursor!==undefined){if(typeof cursor!=='string'||cursor.length>300||!/^[A-Za-z0-9_-]+$/.test(cursor))fail('INVALID_INPUT','翻页位置无效',400);let p:any;try{p=JSON.parse(Buffer.from(cursor as string,'base64url').toString());}catch{fail('INVALID_INPUT','翻页位置无效',400);}if(!uuid(p?.id)||typeof p?.at!=='string'||!Number.isFinite(Date.parse(p.at)))fail('INVALID_INPUT','翻页位置无效',400);where.OR=[{createdAt:{lt:new Date(p.at)}},{createdAt:new Date(p.at),id:{lt:p.id}}];}
 const rows=await db.mistCommandReceipt.findMany({where,orderBy:[{createdAt:'desc'},{id:'desc'}],take:31}),page=rows.slice(0,30),last=page.at(-1);
 return{items:page.map((row:any)=>row.result.event as AgentIdentityEvent),nextCursor:rows.length>30&&last?Buffer.from(JSON.stringify({at:new Date(last.createdAt).toISOString(),id:last.id})).toString('base64url'):null};
}
export function parseServiceCredential(token:unknown){
  if(typeof token!=='string'||token.length>300)fail('AGENT_KEY_INVALID','Agent密钥无效或已失效',401);
  const match=/^bma1_([0-9a-f-]{36})_([0-9a-f-]{36})_([A-Za-z0-9_-]{43})$/.exec(token as string);
  if(!match||!uuid(match[1])||!uuid(match[2]))fail('AGENT_KEY_INVALID','Agent密钥无效或已失效',401);
  return{workspaceId:match![1],id:match![2],hash:hash(token as string)};
}
export async function resolveServiceCredential(db:any,token:unknown){
  const parsed=parseServiceCredential(token);let c:AgentIdentity;
  try{c=(await identityRecord(db,parsed.workspaceId,parsed.id)).value;}catch(error){if((error as any)?.status!==404)throw error;fail('AGENT_KEY_INVALID','Agent密钥无效或已失效',401);}
  if(!c!.enabled||!c!.key||c!.key.revokedAt||c!.key.expiresAt<=Date.now()||!equal(c!.key.hash,parsed.hash))fail('AGENT_KEY_INVALID','Agent密钥无效或已失效',401);
  return serviceActorFromIdentity(c!,parsed.hash);
}
/** Caller must validate the protected identity/key first; never accepts client-supplied identity data. */
export function serviceActorFromIdentity(c: AgentIdentity, keyHash: string): AgentActor {
  const key = c.key!;
  return { userId:c.ownerId,companyId:c.companyId,roles:[],permissions:[],departmentIds:[],authorizationLoaded:true,permissionCeiling:[...key.ceiling],credentialVersion:key.credentialVersion,iat:Math.floor(key.issuedAt/1000),actorKind:'agent',agentMode:key.mode,agentSessionId:c.id,agentWorkspaceId:c.workspaceId,agentIdentity:{id:c.id,name:c.name},agentServiceLease:{id:c.id,workspaceId:c.workspaceId,hash:keyHash,ownerId:c.ownerId,issuedAt:key.issuedAt,expiresAt:key.expiresAt} } as AgentActor;
}
export async function assertServiceLease(db:any,actor:TokenPayload,lease:AgentServiceLease,now:number,prefetched?:ReadonlyMap<string,AgentIdentity>){
  const c=prefetched?.get(lease.id)??(prefetched?undefined:(await identityRecord(db,lease.workspaceId,lease.id)).value);
  if(!c)fail('AGENT_KEY_INVALID','Agent密钥已失效',401);
  const key=c!.key;
  if(!c!.enabled||c!.ownerId!==actor.userId||(c!.companyId??null)!==(actor.companyId??null)||!key||key.revokedAt||key.expiresAt<=now||key.issuedAt!==lease.issuedAt||key.expiresAt!==lease.expiresAt||!equal(key.hash,lease.hash))fail('AGENT_KEY_INVALID','Agent密钥已失效',401);
}
