import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import request from 'supertest';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {createMistLocalRuntime} from './local';import {createMistServer} from './server';import {SERVICE_FIELD,SERVICE_HASH,SERVICE_KEY_HEADER,SERVICE_PREFIX,assertServiceLease,configureIdentity,createIdentity,ensurePersonalIdentity,issueServiceKey,personalIdentityId,revokeServiceKey,sameScopeSet,serviceActorFromIdentity} from './agentIdentities';
import {AGENT_OPERATE_CEILING} from './agentDelegation';
import {MemoryMistDatabase} from './__tests__/support';
import {createHash} from 'node:crypto';
let directory:string;
beforeEach(async()=>{directory=await mkdtemp(path.join(tmpdir(),'mist-service-agent-'));vi.stubEnv('MIST_LOCAL_WORKSPACE','1');vi.stubEnv('NODE_ENV','test');});
afterEach(async()=>{vi.useRealTimers();vi.unstubAllEnvs();await rm(directory,{recursive:true,force:true});});
async function human(app:any,profileId:string){const client=request.agent(app);await client.get('/api/mist/session').expect(200);await client.post('/api/mist/session').send({profileId}).expect(200);const workspace=(await client.get('/api/mist/workspaces/default').expect(200)).body.workspace;return{client,workspace,base:'/api/mist/workspaces/'+workspace.id+'/agent-identities'};}
const initialize=(app:any,key:string)=>request(app).post('/api/mist/mcp').set(SERVICE_KEY_HEADER,key).send({jsonrpc:'2.0',id:1,method:'initialize',params:{}});
const tool=async(app:any,key:string,name:string,args:any)=>(await request(app).post('/api/mist/mcp').set(SERVICE_KEY_HEADER,key).send({jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args}}).expect(200)).body.result;
describe('Administrator managed service identity with owner-only long credentials',()=>{
 it('keeps administrators from taking another owners key, survives a browser session expiry and rotates/revokes durably',async()=>{
  vi.useFakeTimers({toFake:['Date']});const local=createMistLocalRuntime({directory}),app=createMistServer(undefined,{local}),admin=await human(app,'demo-admin'),finance=await human(app,'demo-finance'),buyer=await human(app,'demo-buyer'),id=randomUUID();
  await buyer.client.post(admin.base).send({id,name:'财务值守',ownerId:'demo-finance',mode:'read'}).expect(403);
  const created=(await admin.client.post(admin.base).send({id,name:'财务值守',ownerId:'demo-finance',mode:'read'}).expect(201)).body;expect(created.state).toBe('pending');
  const plan={requestId:randomUUID(),version:1};await admin.client.post(admin.base+'/'+id+'/issue').send(plan).expect(403);
  expect((await buyer.client.get(admin.base).expect(200)).body.items).toHaveLength(0);
  const issued=(await finance.client.post(admin.base+'/'+id+'/issue').send(plan).expect(200)).body;expect(issued.token).toMatch(/^bma1_/);expect(issued.identity.state).toBe('active');
  expect((await finance.client.post(admin.base+'/'+id+'/issue').send(plan).expect(200)).body.token).toBe(issued.token);
  const rows=await local.database.mistCommandReceipt.findMany({where:{workspaceId:admin.workspace.id}});expect(JSON.stringify(rows)).not.toContain(issued.token);expect(JSON.stringify((await admin.client.get(admin.base).expect(200)).body)).not.toContain(issued.token);
  await initialize(app,issued.token).expect(200);
  const workspaces=await tool(app,issued.token,'bambook_workspaces',{});expect(workspaces.structuredContent.workspaces).toHaveLength(1);expect(workspaces.structuredContent.workspaces[0].id).toBe(admin.workspace.id);
  await request(app).get('/api/mist/session').set(SERVICE_KEY_HEADER,issued.token).expect(403);
  await request(app).post(admin.base+'/'+id+'/issue').set(SERVICE_KEY_HEADER,issued.token).send({requestId:randomUUID(),version:2}).expect(403);
  vi.setSystemTime(Date.now()+8*24*60*60*1000);await initialize(app,issued.token).expect(200);
  const loggedIn=await human(app,'demo-finance');const rotated=(await loggedIn.client.post(admin.base+'/'+id+'/issue').send({requestId:randomUUID(),version:2}).expect(200)).body;expect(rotated.token).not.toBe(issued.token);await initialize(app,issued.token).expect(401);await initialize(app,rotated.token).expect(200);
  await loggedIn.client.post(admin.base+'/'+id+'/revoke').send({requestId:randomUUID()}).expect(200);await initialize(app,rotated.token).expect(401);
  const restarted=createMistServer(undefined,{local:createMistLocalRuntime({directory})});await initialize(restarted,rotated.token).expect(401);
  const history=(await loggedIn.client.get(admin.base+'/'+id+'/history').expect(200)).body;
  expect(history.items.map((e:any)=>e.action).sort()).toEqual(['created','issued','issued','revoked']);
  expect(history.items.find((e:any)=>e.action==='created').actor.id).toBe('demo-admin');
  expect(history.items.filter((e:any)=>e.action==='issued').every((e:any)=>e.actor.id==='demo-finance')).toBe(true);
  expect(JSON.stringify(history)).not.toMatch(/bma1_|credentialVersion|generation|ceiling/);
  await (await human(app,'demo-buyer')).client.get(admin.base+'/'+id+'/history').expect(404);
 });
 it('uses the real responsible human for sensitive confirmation and retains the independent Agent identity in the audit',async()=>{
  // 开设银行账户属高风险：财务须持有 ai:write:high 并复验本人登录密码。
  const local=createMistLocalRuntime({directory}),authorize=local.authorize;local.authorize=async(db,prior,permission)=>authorize(db,prior,permission==='ai:write:high'?undefined:permission);vi.stubEnv('MIST_LOCAL_REAUTH_PASSWORD','local-reauth-secret');
  const app=createMistServer(undefined,{local}),admin=await human(app,'demo-admin'),finance=await human(app,'demo-finance'),id=randomUUID();
  await admin.client.post(admin.base).send({id,name:'财务核对',ownerId:'demo-finance',mode:'operate'}).expect(201);
  const issued=(await finance.client.post(admin.base+'/'+id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body;
  const proposed=await tool(app,issued.token,'bambook_execute',{workspaceId:admin.workspace.id,requestId:randomUUID(),command:{type:'finance.account.save',payload:{name:'模拟美元账户',bankName:'模拟银行',accountNo:'SIM-001',currency:'USD',openingDate:'2026-10-30',openingBalance:0}}});
  expect(proposed.isError).not.toBe(true);expect(proposed.structuredContent.status).toBe('awaiting_confirmation');
  let ws=(await finance.client.get('/api/mist/workspaces/default').expect(200)).body.workspace;expect((ws.state.bankAccounts??[]).some((a:any)=>a.accountNo==='SIM-001')).toBe(false);
  const proposal=ws.state.agentProposals.find((p:any)=>p.agentSessionId===id);expect(proposal.ownerId).toBe('demo-finance');expect(proposal.agentIdentity).toEqual({id,name:'财务核对'});
  expect((await tool(app,issued.token,'bambook_execute',{workspaceId:ws.id,requestId:randomUUID(),command:{type:'agent.proposal.confirm',payload:{id:proposal.id}}})).isError).toBe(true);
  await admin.client.post('/api/mist/workspaces/'+ws.id+'/commands').send({requestId:randomUUID(),expectedRevision:ws.revision,command:{type:'agent.proposal.confirm',payload:{id:proposal.id}}}).expect(404);
  await finance.client.post('/api/mist/workspaces/'+ws.id+'/commands').send({requestId:randomUUID(),expectedRevision:ws.revision,command:{type:'agent.proposal.confirm',payload:{id:proposal.id}},reauth:{password:'local-reauth-secret'}}).expect(200);
  ws=(await finance.client.get('/api/mist/workspaces/default').expect(200)).body.workspace;expect(ws.state.bankAccounts.some((a:any)=>a.accountNo==='SIM-001')).toBe(true);
  const history=(await finance.client.get('/api/mist/workspaces/'+ws.id+'/agent-audits').expect(200)).body;expect(history.items.filter((a:any)=>a.agentSessionId===id).every((a:any)=>a.agentIdentity?.name==='财务核对')).toBe(true);
 });
 it('invalidates keys on configuration changes and never reactivates them by enabling an identity again',async()=>{
  const app=createMistServer(undefined,{local:createMistLocalRuntime({directory})}),admin=await human(app,'demo-admin'),owner=await human(app,'demo-finance'),id=randomUUID();
  await admin.client.post(admin.base).send({id,name:'只读检查',ownerId:'demo-finance',mode:'read'}).expect(201);const issued=(await owner.client.post(admin.base+'/'+id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body;
  const disabled=(await admin.client.post(admin.base+'/'+id+'/configure').send({requestId:randomUUID(),version:2,name:'只读检查',ownerId:'demo-finance',mode:'read',enabled:false}).expect(200)).body;expect(disabled.state).toBe('disabled');await initialize(app,issued.token).expect(401);
  const enabled=(await admin.client.post(admin.base+'/'+id+'/configure').send({requestId:randomUUID(),version:3,name:'只读检查',ownerId:'demo-finance',mode:'read',enabled:true}).expect(200)).body;expect(enabled.state).toBe('pending');await initialize(app,issued.token).expect(401);
 });
 it('rejects ambiguous credentials and prevents read-only keys from managing identities or making changes',async()=>{
  const app=createMistServer(undefined,{local:createMistLocalRuntime({directory})}),admin=await human(app,'demo-admin'),owner=await human(app,'demo-finance'),id=randomUUID();
  await admin.client.post(admin.base).send({id,name:'只读核对',ownerId:'demo-finance',mode:'read'}).expect(201);
  const issued=(await owner.client.post(admin.base+'/'+id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body;
  expect((await tool(app,issued.token,'bambook_execute',{workspaceId:admin.workspace.id,requestId:randomUUID(),command:{type:'finance.account.save',payload:{name:'不应生成'}}})).isError).toBe(true);
  await request(app).get(admin.base).set(SERVICE_KEY_HEADER,issued.token).expect(403);
  await request(app).get(admin.base+'/'+id+'/history').set(SERVICE_KEY_HEADER,issued.token).expect(403);
  await owner.client.get(admin.base).set(SERVICE_KEY_HEADER,'invalid').expect(401);
  await request(app).post('/api/mist/mcp').set(SERVICE_KEY_HEADER,issued.token).set('x-bambook-delegation','invalid').send({jsonrpc:'2.0',id:1,method:'initialize',params:{}}).expect(401);
 });
 it('invalidates the previous owners key and requires the new responsible human to activate a replacement',async()=>{
  const app=createMistServer(undefined,{local:createMistLocalRuntime({directory})}),admin=await human(app,'demo-admin'),finance=await human(app,'demo-finance'),buyer=await human(app,'demo-buyer'),id=randomUUID();
  await admin.client.post(admin.base).send({id,name:'采购核对',ownerId:'demo-finance',mode:'read'}).expect(201);
  const old=(await finance.client.post(admin.base+'/'+id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body;
  const change={requestId:randomUUID(),version:2,name:'采购核对',ownerId:'demo-buyer',mode:'read',enabled:true};
  expect((await admin.client.post(admin.base+'/'+id+'/configure').send(change).expect(200)).body.state).toBe('pending');
  await admin.client.post(admin.base+'/'+id+'/configure').send(change).expect(200);
  await initialize(app,old.token).expect(401);await finance.client.get(admin.base+'/'+id+'/history').expect(404);
  await finance.client.post(admin.base+'/'+id+'/issue').send({requestId:randomUUID(),version:3}).expect(403);
  const next=(await buyer.client.post(admin.base+'/'+id+'/issue').send({requestId:randomUUID(),version:3}).expect(200)).body;await initialize(app,next.token).expect(200);
  await admin.client.post(admin.base+'/'+id+'/configure').send({...change,version:4}).expect(409);
  expect((await buyer.client.get(admin.base+'/'+id+'/history').expect(200)).body.items).toHaveLength(4);
 });
 it('expires independently of browser login and permits managers to stop a departed owners identity',async()=>{
  vi.useFakeTimers({toFake:['Date']});const local=createMistLocalRuntime({directory}),app=createMistServer(undefined,{local}),admin=await human(app,'demo-admin'),finance=await human(app,'demo-finance'),id=randomUUID();
  await admin.client.post(admin.base).send({id,name:'账务核对',ownerId:'demo-finance',mode:'read'}).expect(201);
  const issued=(await finance.client.post(admin.base+'/'+id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body;
  vi.setSystemTime(Date.now()+90*86400000);await initialize(app,issued.token).expect(401);
  const fresh=await human(app,'demo-finance');expect((await fresh.client.get(admin.base).expect(200)).body.items[0].state).toBe('expired');
  const next=(await fresh.client.post(admin.base+'/'+id+'/issue').send({requestId:randomUUID(),version:2}).expect(200)).body;await initialize(app,next.token).expect(200);
  const ws=await local.database.mistWorkspace.findUnique({where:{id:admin.workspace.id}});await local.database.mistWorkspace.update({where:{id:ws.id},data:{state:{...ws.state,memberIds:ws.state.memberIds.filter((id:string)=>id!=='demo-finance'),members:ws.state.members.filter((m:any)=>m.userId!=='demo-finance')}}});
  await initialize(app,next.token).expect(404);
  const manager=await human(app,'demo-admin');expect((await manager.client.get(admin.base+'?scope=company').expect(200)).body.items[0].state).toBe('invalid');
  await manager.client.post(admin.base+'/'+id+'/configure').send({requestId:randomUUID(),version:3,name:'账务核对',ownerId:'demo-finance',mode:'read',enabled:false}).expect(200);
 });
});

describe('W108 personal identity concurrency race and lease company isolation',()=>{
 const make=(workspace:string,id:string,generation:string)=>'bma1_'+workspace+'_'+id+'_'+createHash('sha256').update(generation).digest('base64url');
 const staff=(companyId?:string):any=>({userId:'staff',displayName:'模拟员工',companyId,roles:[],permissions:[...AGENT_OPERATE_CEILING],authorizationLoaded:true,credentialVersion:'v1'});

 it('recovers idempotently from P2002 on concurrent first-time personal identity creation and preserves already-issued key',async()=>{
  const db=new MemoryMistDatabase(),workspaceId=randomUUID(),companyId=randomUUID(),now=Date.now(),actor=staff(companyId);
  const id=personalIdentityId(workspaceId,actor.userId),token=make(workspaceId,id,'gen-existing');
  const existingRow={
   id:randomUUID(),workspaceId,requestId:SERVICE_PREFIX+id,actorId:actor.userId,inputHash:SERVICE_HASH,expectedRevision:0,createdAt:new Date(now),
   result:{revision:0,[SERVICE_FIELD]:{schemaVersion:1,id,workspaceId,companyId,kind:'personal',name:'模拟员工的 Agent',ownerId:actor.userId,ownerName:'模拟员工',mode:'operate',version:2,enabled:true,createdAt:new Date(now).toISOString(),createdBy:actor.userId,lastRequestId:'personal-issue:gen-existing',lastAction:'issued',key:{generation:'gen-existing',hash:createHash('sha256').update(token).digest('hex'),issuedAt:now,expiresAt:now+90*86400_000,mode:'operate',ceiling:[...AGENT_OPERATE_CEILING],credentialVersion:'v1'}}},
  };
  let findCalls=0;
  const createdEvents:any[]=[];
  const racingDb:any={
   mistCommandReceipt:{
    findUnique:async(args:any)=>{findCalls++;if(findCalls===1)return null;return db.mistCommandReceipt.findUnique(args);},
    create:async(args:any)=>{if(String(args?.data?.requestId??'').includes('agent-identity-event:'))createdEvents.push(args.data);await db.mistCommandReceipt.create({data:existingRow});throw Object.assign(new Error('Unique constraint failed'),{code:'P2002'});},
    updateMany:db.mistCommandReceipt.updateMany,
   },
  };
  const view=await ensurePersonalIdentity(racingDb,actor,workspaceId,make,now,companyId);
  expect(findCalls).toBe(2);
  expect(createdEvents).toHaveLength(0);
  expect(view).toMatchObject({id,ownerId:actor.userId,kind:'personal',state:'active',version:2});
 });

 it('fails closed symmetrically on companyId mismatch for both explicit and omitted companyId arguments',async()=>{
  const workspaceId=randomUUID(),companyA=randomUUID(),companyB=randomUUID(),now=Date.now();
  const id=personalIdentityId(workspaceId,'staff');
  const mkRow=(override:Record<string,unknown>)=>{
   const baseIdentity:any={schemaVersion:1,id,workspaceId,companyId:companyA,kind:'personal',name:'模拟员工的 Agent',ownerId:'staff',ownerName:'模拟员工',mode:'operate',version:1,enabled:true,createdAt:new Date(now).toISOString(),createdBy:'staff',lastRequestId:id,lastAction:'created',...override};
   return{id:randomUUID(),workspaceId,requestId:SERVICE_PREFIX+id,actorId:baseIdentity.ownerId,inputHash:SERVICE_HASH,expectedRevision:0,createdAt:new Date(now),result:{revision:0,[SERVICE_FIELD]:baseIdentity}};
  };
  // 显式传入 companyId 与 actor.companyId 不一致 -> 409 CONFLICT
  await expect(ensurePersonalIdentity({mistCommandReceipt:{findUnique:async()=>{throw new Error('should not query');}}},staff(companyA),workspaceId,make,now,companyB)).rejects.toMatchObject({code:'CONFLICT',status:409});
  await expect(ensurePersonalIdentity({mistCommandReceipt:{findUnique:async()=>{throw new Error('should not query');}}},staff(undefined),workspaceId,make,now,companyA)).rejects.toMatchObject({code:'CONFLICT',status:409});

  // 省略 companyId（undefined）遇既有跨公司行或无租户行时均 fail-closed
  for(const [actorCompany,rowCompany] of [
   [undefined,companyB],
   [companyA,companyB],
   [companyA,undefined],
  ] as const){
   const row=mkRow({companyId:rowCompany});
   const existingDb:any={
    mistCommandReceipt:{
     findUnique:async()=>row,
     updateMany:async()=>{throw new Error('should not mutate cross-company identity');},
    },
   };
   await expect(ensurePersonalIdentity(existingDb,staff(actorCompany),workspaceId,make,now,undefined)).rejects.toMatchObject({code:'CONFLICT',status:409});
  }
 });

 it('fails closed on P2002 re-read when companyId or ownerId mismatches, or when identity is disabled',async()=>{
  const workspaceId=randomUUID(),companyA=randomUUID(),companyB=randomUUID(),now=Date.now(),actor=staff(companyA);
  const id=personalIdentityId(workspaceId,actor.userId);
  for(const [label,override] of [
   ['cross-company',{companyId:companyB}],
   ['missing-company',{companyId:undefined}],
   ['wrong-owner',{ownerId:'other-user'}],
   ['wrong-kind',{kind:'service'}],
   ['disabled',{enabled:false}],
  ] as const){
   const baseIdentity:any={schemaVersion:1,id,workspaceId,companyId:companyA,kind:'personal',name:'模拟员工的 Agent',ownerId:actor.userId,ownerName:'模拟员工',mode:'operate',version:1,enabled:true,createdAt:new Date(now).toISOString(),createdBy:actor.userId,lastRequestId:id,lastAction:'created',...override};
   const row={id:randomUUID(),workspaceId,requestId:SERVICE_PREFIX+id,actorId:baseIdentity.ownerId,inputHash:SERVICE_HASH,expectedRevision:0,createdAt:new Date(now),result:{revision:0,[SERVICE_FIELD]:baseIdentity}};
   let findCalls=0;
   const racingDb:any={
    mistCommandReceipt:{
     findUnique:async()=>++findCalls===1?null:row,
     create:async()=>{throw Object.assign(new Error('Unique constraint failed'),{code:'P2002'});},
     updateMany:async()=>{throw new Error('should not mutate '+label);},
    },
   };
   const expected=label==='disabled'?{code:'FORBIDDEN',status:403}:{code:'CONFLICT',status:409};
   await expect(ensurePersonalIdentity(racingDb,actor,workspaceId,make,now,companyA)).rejects.toMatchObject(expected);
  }
 });

 it('rethrows original P2002 if PostgreSQL marks the transaction aborted (25P02) during re-read',async()=>{
  const workspaceId=randomUUID(),companyId=randomUUID(),now=Date.now(),actor=staff(companyId);
  const p2002=Object.assign(new Error('Unique constraint failed'),{code:'P2002'});
  for(const abortedError of [
   Object.assign(new Error('current transaction is aborted'),{code:'P2010',meta:{code:'25P02'}}),
   Object.assign(new Error('ERREUR: 25P02: transaction annulée'),{code:'P2010'}),
  ]){
   let findCalls=0;
   const racingDb:any={
    mistCommandReceipt:{
     findUnique:async()=>{
      if(++findCalls===1)return null;
      throw abortedError;
     },
     create:async()=>{throw p2002;},
    },
   };
   await expect(ensurePersonalIdentity(racingDb,actor,workspaceId,make,now,companyId)).rejects.toBe(p2002);
  }
 });

 it('rejects assertServiceLease when identity companyId does not match actor companyId in either direction',async()=>{
  const db=new MemoryMistDatabase(),workspaceId=randomUUID(),companyA=randomUUID(),companyB=randomUUID(),now=Date.now();
  const actor=staff(companyA);
  const created=await ensurePersonalIdentity(db,actor,workspaceId,make,now,companyA);
  const stored=(await db.mistCommandReceipt.findUnique({where:{workspaceId_requestId:{workspaceId,requestId:SERVICE_PREFIX+created.id}}})).result[SERVICE_FIELD];
  const lease=serviceActorFromIdentity(stored,stored.key.hash).agentServiceLease!;
  await expect(assertServiceLease(db,actor,lease,now)).resolves.toBeUndefined();
  await expect(assertServiceLease(db,{...actor,companyId:companyB},lease,now)).rejects.toMatchObject({code:'AGENT_KEY_INVALID',status:401});
  await expect(assertServiceLease(db,{...actor,companyId:undefined},lease,now)).rejects.toMatchObject({code:'AGENT_KEY_INVALID',status:401});

  // 反向：无 companyId 的本地身份允许 undefined === undefined，但拒绝带 companyId 的 actor。
  const localDb=new MemoryMistDatabase(),localWs=randomUUID(),localActor=staff(undefined);
  const localCreated=await ensurePersonalIdentity(localDb,localActor,localWs,make,now,undefined);
  const localStored=(await localDb.mistCommandReceipt.findUnique({where:{workspaceId_requestId:{workspaceId:localWs,requestId:SERVICE_PREFIX+localCreated.id}}})).result[SERVICE_FIELD];
  const localLease=serviceActorFromIdentity(localStored,localStored.key.hash).agentServiceLease!;
  await expect(assertServiceLease(localDb,localActor,localLease,now)).resolves.toBeUndefined();
  await expect(assertServiceLease(localDb,{...localActor,companyId:companyA},localLease,now)).rejects.toMatchObject({code:'AGENT_KEY_INVALID',status:401});
 });

 it('rejects createIdentity idempotent retry on symmetric companyId mismatch and allows matching retry',async()=>{
  const db=new MemoryMistDatabase(),workspaceId=randomUUID(),companyA=randomUUID(),companyB=randomUUID(),now=Date.now();
  const id=randomUUID(),input={id,name:'财务值守',ownerId:'owner-1',mode:'read'},owner={id:'owner-1',name:'负责人'};
  const manager=(companyId?:string):any=>({userId:'admin-1',displayName:'管理员',companyId,roles:[],permissions:['users:write'],authorizationLoaded:true,credentialVersion:'v1'});

  const created=await createIdentity(db,manager(companyA),workspaceId,input,owner,now,companyA);
  expect(created.id).toBe(id);

  // 同公司幂等重试成功
  const retried=await createIdentity(db,manager(companyA),workspaceId,input,owner,now,companyA);
  expect(retried).toMatchObject({id,version:1});

  // 跨公司或缺失 companyId 幂等重试均拒回 409
  await expect(createIdentity(db,manager(companyB),workspaceId,input,owner,now,companyB)).rejects.toMatchObject({code:'AGENT_IDENTITY_CHANGED',status:409});
  await expect(createIdentity(db,manager(undefined),workspaceId,input,owner,now,undefined)).rejects.toMatchObject({code:'AGENT_IDENTITY_CHANGED',status:409});
  await expect(createIdentity(db,manager(companyA),workspaceId,input,owner,now,companyB)).rejects.toMatchObject({code:'CONFLICT',status:409});

  // 反向：无 companyId 的本地身份遇带 companyId 的重试亦拒回 409
  const localDb=new MemoryMistDatabase(),localWs=randomUUID(),localId=randomUUID(),localInput={...input,id:localId};
  await createIdentity(localDb,manager(undefined),localWs,localInput,owner,now,undefined);
  await expect(createIdentity(localDb,manager(companyA),localWs,localInput,owner,now,undefined)).rejects.toMatchObject({code:'AGENT_IDENTITY_CHANGED',status:409});
 });

 it('reuses the existing personal identity key when stored ceiling has the same scopes in different order or with duplicates',async()=>{
  const db=new MemoryMistDatabase(),workspaceId=randomUUID(),companyId=randomUUID(),now=Date.now(),actor=staff(companyId);
  const id=personalIdentityId(workspaceId,actor.userId),token=make(workspaceId,id,'gen-reordered');
  const shuffledCeiling=[...AGENT_OPERATE_CEILING].reverse();
  const reorderedCeiling=[...shuffledCeiling,shuffledCeiling[0]];
  await db.mistCommandReceipt.create({
   data:{
    id:randomUUID(),workspaceId,requestId:SERVICE_PREFIX+id,actorId:actor.userId,inputHash:SERVICE_HASH,expectedRevision:0,createdAt:new Date(now),
    result:{revision:0,[SERVICE_FIELD]:{schemaVersion:1,id,workspaceId,companyId,kind:'personal',name:'模拟员工的 Agent',ownerId:actor.userId,ownerName:'模拟员工',mode:'operate',version:2,enabled:true,createdAt:new Date(now).toISOString(),createdBy:actor.userId,lastRequestId:'personal-issue:gen-reordered',lastAction:'issued',key:{generation:'gen-reordered',hash:createHash('sha256').update(token).digest('hex'),issuedAt:now,expiresAt:now+90*86400_000,mode:'operate',ceiling:reorderedCeiling,credentialVersion:'v1'}}},
   },
  });

  const view=await ensurePersonalIdentity(db,actor,workspaceId,make,now,companyId);
  expect(view).toMatchObject({id,version:2,state:'active'});
  const stored=(await db.mistCommandReceipt.findUnique({where:{workspaceId_requestId:{workspaceId,requestId:SERVICE_PREFIX+id}}})).result[SERVICE_FIELD];
  expect(stored.key.generation).toBe('gen-reordered');

  // 少一个权限时仍须轮换密钥
  const narrower={...actor,permissions:AGENT_OPERATE_CEILING.filter(s=>s!=='orders:write')};
  const rotated=await ensurePersonalIdentity(db,narrower,workspaceId,make,now,companyId);
  expect(rotated.version).toBe(3);
  const afterRotate=(await db.mistCommandReceipt.findUnique({where:{workspaceId_requestId:{workspaceId,requestId:SERVICE_PREFIX+id}}})).result[SERVICE_FIELD];
  expect(afterRotate.key.generation).not.toBe('gen-reordered');
 });

 it('fails closed in sameScopeSet for non-array or non-string entries and rotates corrupted stored ceiling',async()=>{
  expect(sameScopeSet([],[])).toBe(true);
  expect(sameScopeSet(['b','a','a'],['a','b'])).toBe(true);
  expect(sameScopeSet(['a'],['a','b'])).toBe(false);
  expect(sameScopeSet(null as any,['a'])).toBe(false);
  expect(sameScopeSet(['a'],undefined as any)).toBe(false);
  expect(sameScopeSet('ab' as any,['a','b'])).toBe(false);
  expect(sameScopeSet([1 as any],[1 as any])).toBe(false);
  expect(sameScopeSet(['a',null as any],['a',null as any])).toBe(false);
  const sparse = new Array<string>(2);
  sparse[1] = 'a';
  expect(sameScopeSet(sparse, ['a'])).toBe(false);
  expect(sameScopeSet(sparse, sparse)).toBe(false);

  const db=new MemoryMistDatabase(),workspaceId=randomUUID(),companyId=randomUUID(),now=Date.now(),actor=staff(companyId);
  const id=personalIdentityId(workspaceId,actor.userId),token=make(workspaceId,id,'gen-corrupt');
  await db.mistCommandReceipt.create({
   data:{
    id:randomUUID(),workspaceId,requestId:SERVICE_PREFIX+id,actorId:actor.userId,inputHash:SERVICE_HASH,expectedRevision:0,createdAt:new Date(now),
    result:{revision:0,[SERVICE_FIELD]:{schemaVersion:1,id,workspaceId,companyId,kind:'personal',name:'模拟员工的 Agent',ownerId:actor.userId,ownerName:'模拟员工',mode:'operate',version:2,enabled:true,createdAt:new Date(now).toISOString(),createdBy:actor.userId,lastRequestId:'personal-issue:gen-corrupt',lastAction:'issued',key:{generation:'gen-corrupt',hash:createHash('sha256').update(token).digest('hex'),issuedAt:now,expiresAt:now+90*86400_000,mode:'operate',ceiling:'corrupted-non-array' as any,credentialVersion:'v1'}}},
   },
  });
  const view=await ensurePersonalIdentity(db,actor,workspaceId,make,now,companyId);
  expect(view).toMatchObject({id,version:3,state:'active'});
  const stored=(await db.mistCommandReceipt.findUnique({where:{workspaceId_requestId:{workspaceId,requestId:SERVICE_PREFIX+id}}})).result[SERVICE_FIELD];
  expect(stored.key.generation).not.toBe('gen-corrupt');
  expect(Array.isArray(stored.key.ceiling)).toBe(true);
 });

 it('rejects non-object input in identity mutation helpers cleanly with 400 INVALID_INPUT',async()=>{
  const db=new MemoryMistDatabase(),workspaceId=randomUUID(),id=randomUUID(),now=Date.now();
  const manager:any={userId:'admin-1',displayName:'管理员',roles:[],permissions:['users:write'],authorizationLoaded:true,credentialVersion:'v1'};
  for(const bad of [null,[],'bad',123]){
   await expect(createIdentity(db,manager,workspaceId,bad as any,{id:'owner-1',name:'负责人'},now)).rejects.toMatchObject({code:'INVALID_INPUT',status:400});
   await expect(configureIdentity(db,manager,workspaceId,id,bad as any,{id:'owner-1',name:'负责人'},now)).rejects.toMatchObject({code:'INVALID_INPUT',status:400});
   await expect(issueServiceKey(db,manager,workspaceId,id,bad as any,make,now)).rejects.toMatchObject({code:'INVALID_INPUT',status:400});
   await expect(revokeServiceKey(db,manager,workspaceId,id,bad as any,now)).rejects.toMatchObject({code:'INVALID_INPUT',status:400});
  }
 });
});

describe('W138 revokeServiceKey optional optimistic version lock',()=>{
 it('supports omitted version, rejects invalid values with 400, blocks stale/raced revokes with 409 without revoking rotated keys, and allows matching version + idempotent retry',async()=>{
  const app=createMistServer(undefined,{local:createMistLocalRuntime({directory})});
  const admin=await human(app,'demo-admin'),finance=await human(app,'demo-finance'),buyer=await human(app,'demo-buyer'),id=randomUUID();
  await admin.client.post(admin.base).send({id,name:'财务值守',ownerId:'demo-finance',mode:'read'}).expect(201);
  // v1 -> v2 (first key)
  const first=(await finance.client.post(admin.base+'/'+id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body;
  expect(first.identity.version).toBe(2);
  // v2 -> v3 (rotated key)
  const rotated=(await finance.client.post(admin.base+'/'+id+'/issue').send({requestId:randomUUID(),version:2}).expect(200)).body;
  expect(rotated.identity.version).toBe(3);

  // 非法 version -> 400，且密钥未被撤销
  for(const badVersion of [0,-1,1.5,'3',null,true,{},[],Number.MAX_SAFE_INTEGER+1]){
   const res=await finance.client.post(admin.base+'/'+id+'/revoke').send({requestId:randomUUID(),version:badVersion}).expect(400);
   expect(res.body.error.code).toBe('INVALID_INPUT');
  }
  await initialize(app,rotated.token).expect(200);

  // 无权限调用方携带有效 version -> 403（不可探测版本）
  await buyer.client.post(admin.base+'/'+id+'/revoke').send({requestId:randomUUID(),version:2}).expect(403);

  // 过期 version（轮换前的 v2）-> 409，刚轮换的新密钥仍有效
  const stale=await finance.client.post(admin.base+'/'+id+'/revoke').send({requestId:randomUUID(),version:2}).expect(409);
  expect(stale.body.error.code).toBe('AGENT_IDENTITY_CHANGED');
  await initialize(app,rotated.token).expect(200);

  // 匹配 version（v3）-> 200，密钥立即失效；同 requestId + 同 version 幂等重试 -> 200
  const revokeRid=randomUUID();
  const revoked=await finance.client.post(admin.base+'/'+id+'/revoke').send({requestId:revokeRid,version:3}).expect(200);
  expect(revoked.body).toMatchObject({state:'revoked',version:4});
  await initialize(app,rotated.token).expect(401);
  const retrySame=await finance.client.post(admin.base+'/'+id+'/revoke').send({requestId:revokeRid,version:3}).expect(200);
  expect(retrySame.body).toMatchObject({state:'revoked',version:4});

  // 不同 requestId + 过期 version -> 409
  const staleAfterRevoke=await finance.client.post(admin.base+'/'+id+'/revoke').send({requestId:randomUUID(),version:3}).expect(409);
  expect(staleAfterRevoke.body.error.code).toBe('AGENT_IDENTITY_CHANGED');

  // 停用后携带旧 version -> 409（不静默返回 200）
  await admin.client.post(admin.base+'/'+id+'/configure').send({requestId:randomUUID(),version:4,name:'财务值守',ownerId:'demo-finance',mode:'read',enabled:false}).expect(200);
  const staleDisabled=await admin.client.post(admin.base+'/'+id+'/revoke').send({requestId:randomUUID(),version:4}).expect(409);
  expect(staleDisabled.body.error.code).toBe('AGENT_IDENTITY_CHANGED');

  // 省略 version 保持向后兼容（新身份直接不传 version 即可撤销）
  const id2=randomUUID();
  await admin.client.post(admin.base).send({id:id2,name:'兼容核对',ownerId:'demo-finance',mode:'read'}).expect(201);
  const issued2=(await finance.client.post(admin.base+'/'+id2+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body;
  const revokedCompat=await finance.client.post(admin.base+'/'+id2+'/revoke').send({requestId:randomUUID()}).expect(200);
  expect(revokedCompat.body.state).toBe('revoked');
  await initialize(app,issued2.token).expect(401);
 });

 it('fails closed with 409 and writes no revoke event when a concurrent rotation wins the CAS race in revokeServiceKey',async()=>{
  const make=(workspace:string,id:string,generation:string)=>'bma1_'+workspace+'_'+id+'_'+createHash('sha256').update(generation).digest('base64url');
  const db=new MemoryMistDatabase(),workspaceId=randomUUID(),id=randomUUID(),now=Date.now();
  const manager:any={userId:'admin-1',displayName:'管理员',roles:[],permissions:['users:write','ai:chat'],authorizationLoaded:true,credentialVersion:'v1'};
  await createIdentity(db,manager,workspaceId,{id,name:'并发核对',ownerId:'admin-1',mode:'read'},{id:'admin-1',name:'管理员'},now);
  await issueServiceKey(db,manager,workspaceId,id,{requestId:randomUUID(),version:1},make,now);

  let rotatedOnRace=false;
  const createdEvents:any[]=[];
  const racingDb:any={
   mistCommandReceipt:{
    findUnique:(args:any)=>db.mistCommandReceipt.findUnique(args),
    create:(args:any)=>{if(String(args?.data?.requestId??'').includes('agent-identity-event:'))createdEvents.push(args.data);return db.mistCommandReceipt.create(args);},
    updateMany:async(args:any)=>{
     if(!rotatedOnRace&&args?.where?.inputHash===SERVICE_HASH){
      rotatedOnRace=true;
      await issueServiceKey(db,manager,workspaceId,id,{requestId:randomUUID(),version:2},make,now+1000);
     }
     return db.mistCommandReceipt.updateMany(args);
    },
   },
  };
  await expect(revokeServiceKey(racingDb,manager,workspaceId,id,{requestId:randomUUID(),version:2},now+2000)).rejects.toMatchObject({code:'AGENT_IDENTITY_CHANGED',status:409});
  expect(rotatedOnRace).toBe(true);
  expect(createdEvents).toHaveLength(0);
  const current=(await db.mistCommandReceipt.findUnique({where:{workspaceId_requestId:{workspaceId,requestId:SERVICE_PREFIX+id}}})).result[SERVICE_FIELD];
  expect(current.version).toBe(3);
  expect(current.key?.revokedAt).toBeUndefined();
 });
});
