import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

vi.mock('../service', () => ({ createAuthService: () => ({ hashPassword: async (value:string) => 'hash:' + value }) }));
vi.mock('../accountStatusGuard', () => ({ invalidateAccountStatusCache: vi.fn() }));
import { invalidateAccountStatusCache } from '../accountStatusGuard';
import { accountAccessRouter, createAccountAccessService } from '../accountAccess';

let user:any, db:any, records:Map<string,any>, messages:any[];
const password = 'CorrectPassword42!';
const member = (status='active', companyStatus='active') => ({ status, company:{status:companyStatus} });
const options = () => ({ publicUrl:'https://example.test', email:{isReal:true,send:vi.fn(async (message:any) => { messages.push(message); })} as any });
const key = (where:any) => where.email_purpose.email + ':' + where.email_purpose.purpose;
const link = () => new URL(messages.at(-1).text.match(/https:\/\/example\.test\/\S+/)[0]);
const completeInput = (url=link()) => ({email:url.searchParams.get('email')!,kind:'recovery' as const,token:url.hash.slice(1),password});
const app = () => { const a=express();a.use(express.json());a.use('/access',accountAccessRouter(db,options()));return a; };

const matchesCodeWhere = (record: any, where: any): boolean => {
  if (!where) return true;
  if (Array.isArray(where.OR)) return where.OR.some((branch: any) => matchesCodeWhere(record, branch));
  if (where.id !== undefined) {
    if (typeof where.id === 'string' && record.id !== where.id) return false;
    if (typeof where.id === 'object' && Array.isArray(where.id.in) && !where.id.in.includes(record.id)) return false;
  }
  if (where.email !== undefined && record.email !== where.email) return false;
  if (where.purpose !== undefined) {
    if (typeof where.purpose === 'string' && record.purpose !== where.purpose) return false;
    if (typeof where.purpose === 'object' && Array.isArray(where.purpose.in) && !where.purpose.in.includes(record.purpose)) return false;
  }
  return true;
};

beforeEach(() => {
 vi.clearAllMocks();messages=[];records=new Map();
 user={id:'employee',email:'staff@example.test',status:'active',deletedAt:null,platformRole:null,companyMembers:[member()],roles:[{roleId:'staff'}],metadata:{},passwordHash:'old'};
 db={
  $executeRaw:vi.fn(async()=>0),
  userAccount:{
   findUnique:vi.fn(async()=>user),
   findFirst:vi.fn(async({where}:any)=>user?.email?.toLowerCase()===where.email.equals.toLowerCase()?user:null),
   update:vi.fn(async({data}:any)=>Object.assign(user,data)),
  },
  userVerificationCode:{
   create:vi.fn(async({data}:any)=>{
    for(const existing of records.values()){
     if(existing.id===data.id)throw Object.assign(new Error('Unique constraint failed on id'),{code:'P2002',meta:{target:['id']}});
     if(existing.email===data.email&&existing.purpose===data.purpose)throw Object.assign(new Error('Unique constraint failed on email_purpose'),{code:'P2002',meta:{target:['email','purpose']}});
    }
    const r={issuedAt:new Date(),attempts:0,consumedAt:null,...data};
    records.set(`${r.email}:${r.purpose}`,r);
    return r;
   }),
   upsert:vi.fn(async({where,create,update}:any)=>{
    const k=key(where);
    if(records.has(k)){
     const next={...records.get(k),...update};
     for(const [ok,existing] of records.entries())if(ok!==k&&existing.id===next.id)throw Object.assign(new Error('Unique constraint failed on id'),{code:'P2002',meta:{target:['id']}});
     records.set(k,next);return next;
    }
    for(const existing of records.values())if(existing.id===create.id)throw Object.assign(new Error('Unique constraint failed on id'),{code:'P2002',meta:{target:['id']}});
    const r={issuedAt:new Date(),attempts:0,consumedAt:null,...create};records.set(k,r);return r;
   }),
   findUnique:vi.fn(async({where}:any)=>records.get(key(where))??null),
   deleteMany:vi.fn(async({where}:any)=>{let count=0;for(const[k,r]of [...records.entries()])if(matchesCodeWhere(r,where)){records.delete(k);count++;}return{count};}),
  },
  auditLog:{create:vi.fn(async({data}:any)=>data)},
 };
 db.$transaction=vi.fn(async(fn:any)=>fn(db));
});

describe('company employee password recovery',()=>{
 it('delivers a single-use employee link, changes credentials and revokes sessions without granting membership or roles',async()=>{
  const memberships=structuredClone(user.companyMembers),roles=structuredClone(user.roles);
  const service=createAccountAccessService(db,options());
  expect((await service.deliver(user.id,'recovery')).status).toBe('sent');
  const input=completeInput();
  const record=[...records.values()][0];
  expect(record.codeHash).toBe(createHash('sha256').update(input.token).digest('hex'));
  expect(record).not.toHaveProperty('token');
  expect(record.expiresAt.getTime()-record.issuedAt.getTime()).toBeLessThanOrEqual(30*60000);
  expect(user.passwordHash).toBe('old');
  expect(await service.complete(input)).toMatchObject({ok:true,platform:false});
  expect(user.passwordHash).toBe('hash:'+password);
  expect(user.metadata).toMatchObject({forceChangePassword:false,sessionsRevokedAt:expect.any(String),credentialVersion:expect.any(String)});
  expect(user.companyMembers).toEqual(memberships);expect(user.roles).toEqual(roles);
  expect(invalidateAccountStatusCache).toHaveBeenCalledWith('employee');
  expect(await service.complete(input)).toMatchObject({ok:false});
  expect(db.auditLog.create.mock.calls.map((args:any)=>args[0].data.action)).toEqual(['account.recovery.request','account.recovery.sent','account.recovery.complete']);
  expect(JSON.stringify(db.auditLog.create.mock.calls)).not.toContain(input.token);
 });

 it('preserves isolated platform administrator recovery',async()=>{
  Object.assign(user,{platformRole:'platform_admin',companyMembers:[],roles:[]});
  const service=createAccountAccessService(db,options());await service.deliver(user.id,'recovery');
  expect(await service.complete(completeInput())).toMatchObject({ok:true,platform:true});
  expect(db.auditLog.create.mock.calls.map((args:any)=>args[0].data.action)).toContain('platform.recovery.complete');
 });

 it.each([
  ['pending account',{status:'pending'}],['disabled account',{status:'disabled'}],['deleted account',{deletedAt:new Date()}],
  ['pending membership',{companyMembers:[member('pending')]}],['former member',{companyMembers:[member('left')]}],
  ['suspended company',{companyMembers:[member('active','suspended')]}],['no company',{companyMembers:[]}],
  ['mixed platform identity',{platformRole:'platform_admin'}],
 ])('does not issue a reset link to %s',async(_name,change)=>{
  Object.assign(user,change);const service=createAccountAccessService(db,options());
  expect((await service.deliver(user.id,'recovery')).status).toBe('unavailable');
  expect(messages).toHaveLength(0);expect(records.size).toBe(0);expect(db.userAccount.update).not.toHaveBeenCalled();
 });

 it.each([
  ['disabled account',{status:'disabled'}],['left company',{companyMembers:[member('left')]}],
  ['suspended company',{companyMembers:[member('active','suspended')]}],
 ])('rechecks %s after issuing the link',async(_name,change)=>{
  const service=createAccountAccessService(db,options());await service.deliver(user.id,'recovery');const input=completeInput();Object.assign(user,change);
  expect(await service.complete(input)).toMatchObject({ok:false,code:'ACCESS_LINK_INVALID'});expect(user.passwordHash).toBe('old');
 });

 it.each(['expired','wrong token','wrong user binding','consumed','attempt limit','password changed'])('rejects a link that is %s',async(reason)=>{
  const service=createAccountAccessService(db,options());await service.deliver(user.id,'recovery');const input=completeInput(),record=[...records.values()][0];
  if(reason==='expired')record.expiresAt=new Date(0);
  if(reason==='wrong token')input.token='x'.repeat(43);
  if(reason==='wrong user binding')record.id='access:recovery:other';
  if(reason==='consumed')record.consumedAt=new Date();
  if(reason==='attempt limit')record.attempts=5;
  if(reason==='password changed')user.metadata.passwordChangedAt=new Date(record.issuedAt.getTime()+1000).toISOString();
  expect(await service.complete(input)).toMatchObject({ok:false,code:'ACCESS_LINK_INVALID'});expect(user.passwordHash).toBe('old');
 });

 it('invalidates earlier links on resend and both purposes on completion',async()=>{
  const service=createAccountAccessService(db,options());await service.deliver(user.id,'recovery');const old=completeInput();
  expect((await service.deliver(user.id,'recovery')).status).toBe('cooldown');
  user.metadata.accountMailWindow.lastAt=Date.now()-61000;await service.deliver(user.id,'recovery');
  expect(await service.complete(old)).toMatchObject({ok:false});
  records.set('invite',{email:user.email,purpose:'account-access-invite'});
  expect(await service.complete(completeInput())).toMatchObject({ok:true});expect(records.size).toBe(0);
 });

 it('returns identical public responses for active, unavailable and unknown employees',async()=>{
  const endpoint=app();
  const active=await request(endpoint).post('/access/request').send({email:user.email});expect(messages).toHaveLength(1);
  user.status='disabled';const disabled=await request(endpoint).post('/access/request').send({email:user.email});
  const unknown=await request(endpoint).post('/access/request').send({email:'unknown@example.test'});
  expect(active.status).toBe(200);expect(disabled.body).toEqual(active.body);expect(unknown.body).toEqual(active.body);
  expect(active.body).toEqual({ok:true,retryAfterSeconds:60,message:'申请已提交，请查收邮件。'});
  expect(messages).toHaveLength(1);
 });
 it('returns a public Retry-After interval when the recovery request limit is reached',async()=>{
  const endpoint=app();user.status='disabled';
  for(let i=0;i<7;i++)expect((await request(endpoint).post('/access/request').send({email:user.email})).status).toBe(200);
  const limited=await request(endpoint).post('/access/request').send({email:user.email});
  expect(limited.status).toBe(429);expect(limited.body).toMatchObject({ok:false,code:'RATE_LIMITED'});
  expect(Number(limited.headers['retry-after'])).toBe(limited.body.retryAfterSeconds);expect(limited.body.retryAfterSeconds).toBeGreaterThan(0);expect(limited.body.retryAfterSeconds).toBeLessThanOrEqual(900);
  expect(messages).toHaveLength(0);
 });
 it('limits changing addresses from the same IP before looking up any further accounts',async()=>{
  const a=express();a.use(express.json());a.use('/access',accountAccessRouter(db,{...options(),requestTimingFloorMs:0}));
  for(let i=0;i<59;i++)expect((await request(a).post('/access/request').send({email:`missing-${i}@example.invalid`})).status).toBe(200);
  const limited=await request(a).post('/access/request').send({email:'another@example.invalid'});
  expect(limited.status).toBe(429);expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  expect(db.userAccount.findFirst).toHaveBeenCalledTimes(59);expect(messages).toHaveLength(0);
 });

 it('converges response timing between ineligible emails and slow external SMTP delivery without dropping background mail',async()=>{
  let resolveSlowSend!:()=>void;
  const slowSendDone=new Promise<void>(resolve=>{resolveSlowSend=resolve;});
  const slowEmail={
   isReal:true,
   describe:()=>'slow-smtp',
   send:vi.fn(async(message:any)=>{
    await new Promise<void>(resolve=>setTimeout(resolve,450));
    messages.push(message);
    resolveSlowSend();
   }),
  };
  const a=express();a.use(express.json());
  a.use('/access',accountAccessRouter(db,{publicUrl:'https://example.test',email:slowEmail as any}));

  const tUnknown0=Date.now();
  const unknownRes=await request(a).post('/access/request').send({email:'unknown-timing@example.test'});
  const unknownMs=Date.now()-tUnknown0;

  const tEligible0=Date.now();
  const eligibleRes=await request(a).post('/access/request').send({email:user.email});
  const eligibleMs=Date.now()-tEligible0;

  expect(unknownRes.status).toBe(200);
  expect(eligibleRes.status).toBe(200);
  expect(unknownRes.body).toEqual(eligibleRes.body);
  // 未知邮箱不会瞬间秒回，合格邮箱也不会同步卡住等待 450ms SMTP，两者在默认 150ms 窗收敛
  expect(unknownMs).toBeGreaterThanOrEqual(110);
  expect(eligibleMs).toBeGreaterThanOrEqual(110);
  expect(eligibleMs).toBeLessThan(350);
  expect(Math.abs(eligibleMs-unknownMs)).toBeLessThan(150);

  // 慢 SMTP 在后台继续完成投递并写完审计记录
  await slowSendDone;
  await new Promise<void>(resolve=>setTimeout(resolve,20));
  expect(messages).toHaveLength(1);
  expect(db.auditLog.create.mock.calls.map((args:any)=>args[0].data.action)).toContain('account.recovery.sent');
 });

 it('absorbs background delivery failures during POST /request without returning 500 or leaking errors',async()=>{
  db.$transaction=vi.fn(async()=>{throw new Error('transient db disconnect');});
  const a=express();a.use(express.json());
  a.use('/access',accountAccessRouter(db,{...options(),requestTimingFloorMs:20}));
  const res=await request(a).post('/access/request').send({email:user.email});
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ok:true,retryAfterSeconds:60,message:'申请已提交，请查收邮件。'});
 });

 it('heals stale primary-key verification rows after email change for both recovery and invite resend without P2002',async()=>{
  const service=createAccountAccessService(db,options());
  // 1. 旧邮箱申请找回密码，留下 id = access:recovery:employee, email = old@example.test
  user.email='old@example.test';
  expect((await service.deliver(user.id,'recovery')).status).toBe('sent');
  const oldRecovery=completeInput();
  expect(records.get('old@example.test:account-access-recovery')?.id).toBe('access:recovery:employee');

  // 2. 换绑到新邮箱（且模拟旧主键行尚未清理），冷却结束后再用新邮箱找回密码不应撞 P2002
  user.email='new@example.test';
  user.metadata.accountMailWindow.lastAt=Date.now()-61000;
  expect((await service.deliver(user.id,'recovery')).status).toBe('sent');
  expect(records.has('old@example.test:account-access-recovery')).toBe(false);
  expect(records.get('new@example.test:account-access-recovery')?.id).toBe('access:recovery:employee');
  expect(await service.complete(oldRecovery)).toMatchObject({ok:false,code:'ACCESS_LINK_INVALID'});
  expect(await service.complete(completeInput())).toMatchObject({ok:true,platform:false});

  // 3. 邀请场景：员工曾以旧邮箱收邀请，且目标新邮箱残留了另一旧账号的邀请码行，改邮箱后重发邀请仍成功且可完成激活
  user.metadata={forceChangePassword:true};
  user.email='invite-old@example.test';
  expect((await service.deliver(user.id,'invite')).status).toBe('sent');
  records.set('invite-new@example.test:account-access-invite',{
   id:'access:invite:former-user',
   email:'invite-new@example.test',
   purpose:'account-access-invite',
   codeHash:'stale-hash',
   issuedAt:new Date(0),
   expiresAt:new Date(Date.now()+3600_000),
   attempts:0,
   consumedAt:null,
  });
  user.email='invite-new@example.test';
  user.metadata.accountMailWindow.lastAt=Date.now()-61000;
  expect((await service.deliver(user.id,'invite')).status).toBe('sent');
  expect(records.has('invite-old@example.test:account-access-invite')).toBe(false);
  expect(records.get('invite-new@example.test:account-access-invite')?.id).toBe('access:invite:employee');
  const inviteUrl=link();
  expect(await service.complete({email:inviteUrl.searchParams.get('email')!,kind:'invite',token:inviteUrl.hash.slice(1),password})).toMatchObject({ok:true,platform:false});
 });

 it('filters out soft-deleted accounts in both request and complete email lookups (P1-2)',async()=>{
  const service=createAccountAccessService(db,options());
  const endpoint=app();
  await request(endpoint).post('/access/request').send({email:user.email}).expect(200);
  expect(db.userAccount.findFirst).toHaveBeenCalledWith(expect.objectContaining({
   where:expect.objectContaining({email:{equals:user.email,mode:'insensitive'},deletedAt:null}),
  }));

  db.userAccount.findFirst.mockClear();
  const input=completeInput();
  expect(await service.complete(input)).toMatchObject({ok:true,platform:false});
  expect(db.userAccount.findFirst).toHaveBeenCalledWith(expect.objectContaining({
   where:expect.objectContaining({email:{equals:user.email,mode:'insensitive'},deletedAt:null}),
  }));
 });

});
