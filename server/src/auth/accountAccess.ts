import { Router } from 'express';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { PrismaClient } from '@prisma/client';
import { buildAccountAccessEmail, createEmailService, type EmailService } from './email';
import { createAuthService } from './service';
import { invalidateAccountStatusCache } from './accountStatusGuard';
import { createLoginRateLimiter } from './loginRateLimiter';
import { passwordProblem } from './passwordPolicy';
import { resolveAuditActorId } from '../audit/routeAudit';
import { logger } from '../lib/logger';

type Kind = 'invite' | 'recovery';
export type Delivery = { status: 'sent' | 'unconfirmed' | 'unavailable' | 'cooldown'; message: string };
export type AccountAccessOptions = {
  email?: EmailService;
  publicUrl?: string;
  platformPublicUrl?: string;
  /**
   * 找回密码公开入口 POST /request 的统一响应时间窗（毫秒，默认 150ms）。
   * 用于抹平「不存在/停用邮箱秒返」与「合格邮箱同步等待外部 SMTP」之间的时延枚举差：
   * 窗口内未完成的邮件投递自动转后台继续送达与记审计，所有分支按同一时间窗收敛返回。
   */
  requestTimingFloorMs?: number;
};
const DEFAULT_REQUEST_TIMING_FLOOR_MS = 150;
const purpose = (kind:Kind) => `account-access-${kind}`;
const hash = (value:string) => createHash('sha256').update(value).digest('hex');
const hashMatches = (stored: unknown, expected: string): boolean => {
  if (typeof stored !== 'string') return false;
  const a = Buffer.from(stored, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
};
const meta = (value:unknown):any => value && typeof value==='object' && !Array.isArray(value) ? value : {};
export const invitationSummary = (value:unknown) => {const record=meta(value).accountInvitation;return record?{status:record.status,at:record.at}:null;};
const accountInclude = {
  companyMembers: { orderBy: { id: 'asc' as const }, take: 100, include: { company: true } },
  roles: { orderBy: { id: 'asc' as const }, take: 100 },
} as const;
function eligible(user:any) {
 if(!user || user.status!=='active' || user.deletedAt!=null)return false;
 const platform=user.platformRole==='platform_admin' && user.companyMembers.length===0 && user.roles.length===0;
 return platform || !user.platformRole && user.companyMembers.some((m:any)=>m.status==='active'&&m.company.status==='active');
}
function publicBase(configured?:string) {
 const url=new URL(configured||process.env.BAMBOOK_PUBLIC_URL||'');
 if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','localhost'].includes(url.hostname)))throw new Error('PUBLIC_URL_INVALID');
 return url.origin;
}
/** Persistent single-use access links. Plain tokens exist only while composing email. */
export function createAccountAccessService(db:PrismaClient, options:AccountAccessOptions={}) {
 const email=options.email??createEmailService(), auth=createAuthService();
 async function deliver(userId:string, kind:Kind, actorId?:string, companyName?:string):Promise<Delivery> {
  let base:string,platformBase:string;
  try{base=publicBase(options.publicUrl);platformBase=publicBase(options.platformPublicUrl||process.env.BAMBOOK_PLATFORM_PUBLIC_URL||options.publicUrl||process.env.BAMBOOK_PUBLIC_URL);}catch{return{status:'unavailable',message:'账号已保留，邮件入口地址未配置，请联系平台管理员后重发。'};}
  if(!email.isReal)return{status:'unavailable',message:'账号已保留，邮件服务未配置，请联系平台管理员后重发。'};
  const token=randomBytes(32).toString('base64url'), tokenHash=hash(token), now=new Date();
  const entry=await db.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 84))`;
   if(typeof (tx as any).$queryRaw==='function')await (tx as any).$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
   const user=await tx.userAccount.findUnique({where:{id:userId},include:accountInclude});
   if(!eligible(user)||!user!.email)return null;
   const metadata=meta(user!.metadata),window=metadata.accountMailWindow??{};
   const within=typeof window.startedAt==='number'&&Number.isFinite(window.startedAt)&&now.getTime()-window.startedAt<3600000;
   const windowCount=within?(typeof window.count==='number'&&Number.isInteger(window.count)&&window.count>=0?window.count:5):0;
   const lastAt=window.lastAt===undefined?0:(typeof window.lastAt==='number'&&Number.isFinite(window.lastAt)?window.lastAt:now.getTime());
   if(now.getTime()-lastAt<60000||within&&windowCount>=5)return{cooldown:true} as const;
   const previousLastAt=typeof window.lastAt==='number'&&Number.isFinite(window.lastAt)?window.lastAt:0;
   const attemptAt=now.getTime();
   const normalizedEmail=user!.email!.trim().toLowerCase();
   const accessId=`access:${kind}:${userId}`,accessPurpose=purpose(kind);
   const expiresAt=new Date(now.getTime()+(kind==='invite'?48*3600000:30*60000));
   // Existing activated company owners receive a login notice, never a password reset.
   const setup=kind==='recovery'||metadata.forceChangePassword===true;
   if(setup){
    if(typeof tx.userVerificationCode.deleteMany==='function'&&typeof tx.userVerificationCode.create==='function'){
     await tx.userVerificationCode.deleteMany({where:{OR:[{id:accessId},{email:normalizedEmail,purpose:accessPurpose}]}});
     await tx.userVerificationCode.create({data:{id:accessId,email:normalizedEmail,purpose:accessPurpose,codeHash:tokenHash,issuedAt:now,expiresAt,attempts:0,consumedAt:null}});
    }else{
     if(typeof tx.userVerificationCode.deleteMany==='function')await tx.userVerificationCode.deleteMany({where:{OR:[{id:accessId},{email:normalizedEmail,purpose:accessPurpose}]}});
     await tx.userVerificationCode.upsert({where:{email_purpose:{email:normalizedEmail,purpose:accessPurpose}},create:{id:accessId,email:normalizedEmail,purpose:accessPurpose,codeHash:tokenHash,issuedAt:now,expiresAt},update:{id:accessId,codeHash:tokenHash,issuedAt:now,expiresAt,attempts:0,consumedAt:null}});
    }
   }
   await tx.userAccount.update({where:{id:userId},data:{metadata:{...metadata,accountMailWindow:{startedAt:within?window.startedAt:attemptAt,lastAt:attemptAt,count:within?windowCount+1:1},...(kind==='invite'?{accountInvitation:{status:'sending',at:now.toISOString(),requestId:tokenHash}}:{})}}});
   const phase1LookupTx=typeof (tx as any)?.userAccount?.count==='function'?tx:undefined;
   const {actorId:phase1ActorId,unknownClaim:phase1Unknown}=await resolveAuditActorId(phase1LookupTx,actorId||userId);
   await tx.auditLog.create({data:{id:randomUUID(),actorId:phase1ActorId,...(phase1Unknown?{detail:{unknownActorClaim:phase1Unknown}}:{}),action:kind==='invite'?'platform.invitation.request':`${user!.platformRole?'platform':'account'}.recovery.request`,targetType:'UserAccount',targetId:userId}});
   return{email:user!.email!,platform:!!user!.platformRole,setup,previousLastAt,attemptAt};
  });
  if(!entry)return{status:'unavailable',message:'该账号当前不能接收邀请。'};
  if('cooldown'in entry)return{status:'cooldown',message:'发送过于频繁，请稍后再试（每分钟一次、每小时最多五次）。'};
  const url=new URL(entry.platform?platformBase:base);url.searchParams.set('view',entry.setup?'account-access':entry.platform?'platform-login':'login');
  if(entry.setup){url.searchParams.set('kind',kind);url.searchParams.set('email',entry.email);url.hash=token;}
  const label=entry.platform?'Sylway Cloud 平台':companyName||'Bambook 公司';
  let status:Delivery['status']='sent';
  try{await email.send(buildAccountAccessEmail({to:entry.email,label,kind,setup:entry.setup,url:url.href}));}
  catch{status='unconfirmed';}
  await db.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 84))`;
   if(typeof (tx as any).$queryRaw==='function')await (tx as any).$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
   const user=await tx.userAccount.findUnique({where:{id:userId}});if(!user)return;
   const metadata=meta(user.metadata);
   const nextMetadata:any={...metadata};
   let metadataChanged=false;
   if(kind==='invite'&&metadata.accountInvitation?.requestId===tokenHash&&metadata.accountInvitation?.status==='sending'){
    nextMetadata.accountInvitation={status,at:new Date().toISOString()};
    metadataChanged=true;
   }
   if(status==='unconfirmed'&&metadata.accountMailWindow?.lastAt===entry.attemptAt){
    nextMetadata.accountMailWindow={...metadata.accountMailWindow,lastAt:entry.previousLastAt};
    metadataChanged=true;
   }
   if(metadataChanged)await tx.userAccount.update({where:{id:userId},data:{metadata:nextMetadata}});
   const phase2LookupTx=typeof (tx as any)?.userAccount?.count==='function'?tx:undefined;
   const {actorId:phase2ActorId,unknownClaim:phase2Unknown}=await resolveAuditActorId(phase2LookupTx,actorId||userId);
   await tx.auditLog.create({data:{id:randomUUID(),actorId:phase2ActorId,...(phase2Unknown?{detail:{unknownActorClaim:phase2Unknown}}:{}),action:kind==='invite'?`platform.invitation.${status}`:`${entry.platform?'platform':'account'}.recovery.${status}`,targetType:'UserAccount',targetId:userId}});
  });
  return{status,message:status==='sent'?'邮件已提交发送，请收件人检查收件箱及垃圾邮件。':'邮件发送结果未确认。账号已保留，请稍后重发；重发后旧链接失效。'};
 }
 async function complete(input:{email:string;kind:Kind;token:string;password:string}) {
  if(!/^[A-Za-z0-9_-]{43}$/.test(input.token))return{ok:false,code:'ACCESS_LINK_INVALID',message:'链接已失效，请重新申请。'};
  const weak=passwordProblem(input.password);if(weak)return{ok:false,message:weak};
  const emailAddress=input.email.trim().toLowerCase(), passwordHash=await auth.hashPassword(input.password);
  const result=await db.$transaction(async tx=>{
   const found=await tx.userAccount.findFirst({where:{email:{equals:emailAddress,mode:'insensitive'},deletedAt:null}});if(!found)return{ok:false,code:'ACCESS_LINK_INVALID',message:'链接已失效，请重新申请。'};
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${found.id}, 84))`;
   if(typeof (tx as any).$queryRaw==='function')await (tx as any).$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${found.id} FOR NO KEY UPDATE`;
   const user=await tx.userAccount.findUnique({where:{id:found.id},include:accountInclude});
   const record=await tx.userVerificationCode.findUnique({where:{email_purpose:{email:emailAddress,purpose:purpose(input.kind)}}});
   if(!eligible(user)||!record||record.id!==`access:${input.kind}:${found.id}`||record.consumedAt||record.expiresAt.getTime()<=Date.now()||record.attempts>=5)return{ok:false,code:'ACCESS_LINK_INVALID',message:'链接已失效，请重新申请。'};
   if(!hashMatches(record.codeHash,hash(input.token))){
    if(typeof (tx.userVerificationCode as any)?.update==='function'){
     await tx.userVerificationCode.update({where:{id:record.id},data:{attempts:{increment:1}}});
    }
    return{ok:false,code:'ACCESS_LINK_INVALID',message:'链接已失效，请重新申请。'};
   }
   const metadata=meta(user!.metadata);
   if(input.kind==='invite'&&!metadata.forceChangePassword || Date.parse(metadata.passwordChangedAt||'')>record.issuedAt.getTime())return{ok:false,code:'ACCESS_LINK_INVALID',message:'链接已失效，请重新申请。'};
   const at=new Date().toISOString();
   await tx.userAccount.update({where:{id:found.id},data:{passwordHash,metadata:{...metadata,forceChangePassword:false,credentialVersion:randomUUID(),passwordChangedAt:at,sessionsRevokedAt:at,...(input.kind==='invite'?{accountInvitation:{status:'accepted',at}}:{})}}});
   await tx.userVerificationCode.deleteMany({where:{OR:[{id:{in:[`access:invite:${found.id}`,`access:recovery:${found.id}`]}},{email:emailAddress,purpose:{in:[purpose('invite'),purpose('recovery')]}}]}});
   await tx.auditLog.create({data:{id:randomUUID(),actorId:found.id,action:input.kind==='invite'?'account.invitation.accept':`${user!.platformRole?'platform':'account'}.recovery.complete`,targetType:'UserAccount',targetId:found.id}});
   return{ok:true,userId:found.id,platform:!!user!.platformRole};
  });
  if(result.ok&&'userId'in result)invalidateAccountStatusCache(result.userId!);
  return result;
 }
 return{deliver,complete,available:()=>{try{publicBase(options.publicUrl);return email.isReal;}catch{return false;}}};
}
export function accountAccessRouter(db:PrismaClient,options:AccountAccessOptions={}) {
 const router=Router(),service=createAccountAccessService(db,options),limiter=createLoginRateLimiter({maxFailures:8,windowMs:15*60000}),traffic=createLoginRateLimiter({maxFailures:60,windowMs:15*60000});
 const timingFloorMs=typeof options.requestTimingFloorMs==='number'&&Number.isFinite(options.requestTimingFloorMs)&&options.requestTimingFloorMs>=0?options.requestTimingFloorMs:DEFAULT_REQUEST_TIMING_FLOOR_MS;
 router.post('/request',async(req,res,next)=>{try{
  const address=typeof req.body?.email==='string'?req.body.email.trim().toLowerCase():'';
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)||address.length>254)return res.status(400).json({ok:false,message:'请填写有效的工作邮箱。'});
  const clientIp=req.ip||'unknown';
  const trafficLimit=traffic.recordFailure(clientIp),addressLimit=trafficLimit.blocked?{blocked:false as const}:limiter.recordFailure('request:'+clientIp+':'+address);
  if(trafficLimit.blocked||addressLimit.blocked){const retryAfterSeconds=Math.max(1,Math.ceil(Math.max(trafficLimit.blocked?trafficLimit.retryAfterMs:0,addressLimit.blocked?addressLimit.retryAfterMs:0)/1000));return res.set('Retry-After',String(retryAfterSeconds)).status(429).json({ok:false,code:'RATE_LIMITED',retryAfterSeconds,message:'操作频繁，请稍后重试。'});}
  if(!service.available())return res.status(503).json({ok:false,message:'邮件服务暂不可用，请稍后重试。'});
  const startedAt=performance.now();
  const user=await db.userAccount.findFirst({where:{email:{equals:address,mode:'insensitive'},deletedAt:null},include:accountInclude});
  if(eligible(user)){
   const deliveryTask=service.deliver(user!.id,'recovery').catch(err=>{
    logger.warn('[account-access] background recovery delivery failed',{userId:user!.id,error:err instanceof Error?err.message:String(err)});
   });
   if(timingFloorMs>0){
    const remainingMs=Math.ceil(startedAt+timingFloorMs-performance.now());
    if(remainingMs>0)await new Promise<void>(resolve=>setTimeout(resolve,remainingMs));
   }else{
    await deliveryTask;
   }
  }else if(timingFloorMs>0){
   const remainingMs=Math.ceil(startedAt+timingFloorMs-performance.now());
   if(remainingMs>0)await new Promise<void>(resolve=>setTimeout(resolve,remainingMs));
  }
  return res.json({ok:true,retryAfterSeconds:60,message:'申请已提交，请查收邮件。'});
 }catch(e){next(e);}});
 router.post('/complete',async(req,res,next)=>{try{
  const b=req.body??{};
  if(!['invite','recovery'].includes(b.kind)||typeof b.email!=='string'||b.email.length>254||typeof b.token!=='string'||typeof b.password!=='string')return res.status(400).json({ok:false,message:'链接内容不完整，请从邮件重新打开。'});
  const clientIp=req.ip||'unknown';
  const trafficLimit=traffic.recordFailure(clientIp),completeLimit=trafficLimit.blocked?{blocked:false as const}:limiter.recordFailure('complete:'+clientIp+':'+b.email.trim().toLowerCase());
  if(trafficLimit.blocked||completeLimit.blocked){const retryAfterSeconds=Math.max(1,Math.ceil(Math.max(trafficLimit.blocked?trafficLimit.retryAfterMs:0,completeLimit.blocked?completeLimit.retryAfterMs:0)/1000));return res.set('Retry-After',String(retryAfterSeconds)).status(429).json({ok:false,code:'RATE_LIMITED',retryAfterSeconds,message:'请求过于频繁，请稍后再试。'});}
  const result=await service.complete({email:b.email,kind:b.kind,token:b.token,password:b.password});
  return res.status(result.ok?200:400).json(result.ok?{ok:true,platform:'platform'in result&&result.platform}:result);
 }catch(e){next(e);}});
 return router;
}
