import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import sharp from 'sharp';
import {MistPrivateFiles} from './files';
import request from 'supertest';import {mkdtemp,rm,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {createMistLocalRuntime} from './local';import {createMistServer} from './server';
import {taskRecord} from './agentTasks';
import type {MistPlatformTaskWorker} from './platformTaskWorker';
import type {LlmCompletionInput} from '../ai/llmProviders';
import {identityRecord,resolveServiceCredential,ensurePersonalIdentity,assertServiceLease,serviceActorFromIdentity} from './agentIdentities';
import {MemoryMistDatabase} from './__tests__/support';
import {AGENT_OPERATE_CEILING} from './agentDelegation';
import {createHash} from 'node:crypto';

let directory:string;const workers:MistPlatformTaskWorker[]=[];
beforeEach(async()=>{directory=await mkdtemp(path.join(tmpdir(),'mist-personal-agent-'));vi.stubEnv('MIST_LOCAL_WORKSPACE','1');vi.stubEnv('NODE_ENV','test');});
afterEach(async()=>{await Promise.all(workers.splice(0).map(w=>w.stop()));vi.unstubAllEnvs();await rm(directory,{recursive:true,force:true});});
async function human(app:any,profileId:string){const client=request.agent(app);await client.get('/api/mist/session').expect(200);await client.post('/api/mist/session').send({profileId}).expect(200);const workspace=(await client.get('/api/mist/workspaces/default').expect(200)).body.workspace;return{client,workspace,base:'/api/mist/workspaces/'+workspace.id};}
function server(complete:(input:LlmCompletionInput)=>Promise<string>,pulseMs=20){const local=createMistLocalRuntime({directory}),app=createMistServer(undefined,{local,agentTasks:{complete,tickMs:3_600_000,pulseMs}});const worker=app.locals.platformTaskWorker as MistPlatformTaskWorker;workers.push(worker);return{local,app,worker};}
const tool=(name:string,args:Record<string,unknown>)=>JSON.stringify({name,arguments:args});

it('uses the exact selected mail image and withdraws it from original and follow-up tasks after revocation',async()=>{
 let modelStarted=false, releaseModel!:()=>void;
 const modelHold=new Promise<void>(resolve=>{releaseModel=resolve;});
 const complete=vi.fn(async(input:LlmCompletionInput)=>{
  if(input.messages[0].content.includes('模拟运行中撤权')){
   modelStarted=true;
   await modelHold;
  }
  return tool('bambook_task',{action:'finish',outcome:'succeeded',result:'图片核对完成'});
 });
 const {app,local,worker}=server(complete);
 worker.start(3_600_000);
 const member=await human(app,'demo-sales'), workspaceId=member.workspace.id;
 const files=new MistPrivateFiles(path.join(directory,'files'));
 const png=await sharp({create:{width:12,height:8,channels:3,background:'#166a5c'}}).png().toBuffer();
 const now=new Date().toISOString(), accountId=randomUUID(), messageId=randomUUID();
 const file=await files.write(workspaceId,{name:'swatch.png',mimeType:'image/png',bytes:png},now,{previews:false});
 const row=await local.database.mistWorkspace.findUnique({where:{id:workspaceId}});
 const email={...row.state.email,accounts:[...row.state.email.accounts,{
  id:accountId,address:'shared@example.test',displayName:'模拟共享邮箱',kind:'shared',ownerId:'demo-buyer',ownerName:'模拟所有者',
  memberIds:['demo-sales'],memberNames:['模拟经办人'],aliases:[],signature:'',connection:'connected',example:false,lastSyncAt:now,failedFolders:[],
 }],messages:[...row.state.email.messages,{
  id:messageId,accountId,folder:'inbox',threadId:messageId,subject:'模拟来信',body:'请核对布样',
  from:{name:'模拟发件人',address:'buyer@example.test'},to:[],cc:[],at:now,read:false,example:false,
  attachments:[{id:randomUUID(),name:file.name,size:file.size,contentType:file.mimeType,fileId:file.id}],
 }]};
 const saveEmail=(accounts:typeof email.accounts)=>local.database.mistWorkspace.update({
  where:{id:workspaceId},data:{state:{...row.state,files:[...row.state.files,file],email:{...email,accounts}}},
 });
 await saveEmail(email.accounts);
 const refer={messageId,fileId:file.id},create=member.base+'/personal-agent/tasks';
 const input={requestId:randomUUID(),name:'核对来信附件',instructions:'核对邮件图片',conversationId:'conv_12345678',
  intentRefs:[{kind:'emails',id:messageId}],mailAttachmentRefs:[refer]};
 await member.client.post(create).send({...input,intentRefs:[]}).expect(404);
 await member.client.post(create).send({...input,mailAttachmentRefs:[refer,refer]}).expect(400);
 await member.client.post(create).send({...input,mailAttachmentRefs:[{...refer,fileId:randomUUID()}]}).expect(404);
 const {body:{item}}=await member.client.post(create).send(input).expect(201);
 expect(item.attachments).toEqual([{id:file.id,name:file.name,mimeType:file.mimeType,size:file.size}]);
 await member.client.post(create).send(input).expect(201).expect(res=>expect(res.body.item.id).toBe(item.id));
 await worker.tick();
 await worker.settled();
 expect(complete.mock.calls.some(([call])=>call.images?.some(image=>image.name===file.name))).toBe(true);
 const get=member.base+'/agent-tasks/'+item.id;
 await member.client.get(get).expect(200).expect(res=>expect(res.body.item.result).toBe('图片核对完成'));
 const {body:{item:followUp}}=await member.client.post(create).send({
  requestId:randomUUID(),name:'再次核对图片',instructions:'核对同一图片',conversationId:input.conversationId,
  attachmentRefs:[{taskId:item.id,fileId:file.id}],
 }).expect(201);
 const {body:{item:inFlight}}=await member.client.post(create).send({
  ...input,requestId:randomUUID(),instructions:'模拟运行中撤权',
 }).expect(201);
 await worker.tick();
 try {
  await vi.waitFor(()=>expect(modelStarted).toBe(true));
  await saveEmail(email.accounts.map(account=>account.id===accountId?{...account,memberIds:[]}:account));
 } finally {
  releaseModel();
 }
 await worker.settled();
 const ended=(await taskRecord(local.database,workspaceId,inFlight.id)).value;
 expect(ended).toMatchObject({state:'cancelled',lastAction:'mail_attachment_revoked',result:''});
 expect(ended.lease).toBeUndefined();
 for(const id of [item.id,followUp.id,inFlight.id]){
  const task=member.base+'/agent-tasks/'+id;
  await member.client.get(task).expect(200).expect(res=>{
   expect(res.body.item.contentRestricted).toBe(true);
   expect(res.body.item.result||'').toBe('');
   expect(res.body.item.attachments).toBeUndefined();
  });
  await member.client.get(task+'/attachments/'+file.id).expect(404);
 }
 await saveEmail(email.accounts);
 const {body:{item:queued}}=await member.client.post(create).send({
  ...input,requestId:randomUUID(),instructions:'模拟领取前撤权',
 }).expect(201);
 expect(queued.state).toBe('queued');
 const callsBeforeRevocation=complete.mock.calls.length;
 await saveEmail(email.accounts.map(account=>account.id===accountId?{...account,memberIds:[]}:account));
 await worker.tick();
 await worker.settled();
 const neverClaimed=(await taskRecord(local.database,workspaceId,queued.id)).value;
 expect(neverClaimed).toMatchObject({state:'cancelled',lastAction:'mail_attachment_revoked',stepsUsed:0,result:''});
 expect(neverClaimed.lease).toBeUndefined();
 expect(complete).toHaveBeenCalledTimes(callsBeforeRevocation);
});

it('recovers the same personal task by request ID without writing receipts or exposing another account', async () => {
 const { app, local, worker } = server(async () => tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '核对完成' }));
 worker.start(3_600_000);
 const owner = await human(app, 'demo-sales');
 const another = await human(app, 'demo-buyer');
 const input = { requestId: randomUUID(), name: '核对附件', instructions: '核对原文件', conversationId: 'conv_12345678' };
 const read = (id: string) => owner.base + '/personal-agent/tasks/receipt/' + id;
 await owner.client.get(read(input.requestId)).expect(404);
 const accepted = (await owner.client.post(owner.base + '/personal-agent/tasks')
   .field('task', JSON.stringify(input)).attach('attachments', Buffer.from('synthetic receipt'), 'source.txt').expect(201)).body.item;
 await worker.tick();
 await worker.settled();
 const before = await local.database.mistCommandReceipt.findMany({ where: { workspaceId: owner.workspace.id } });

 const recovered = await owner.client.get(read(input.requestId)).expect('Cache-Control','private, no-store').expect(200);
 expect(recovered.body.item).toMatchObject({
   id: accepted.id, conversationId: input.conversationId, state: 'succeeded', result: '核对完成',
   attachments: accepted.attachments,
 });
 expect(recovered.body.item.attachments[0]).not.toHaveProperty('storageKey');
 await another.client.get(another.base + '/personal-agent/tasks/receipt/' + input.requestId).expect(404);
 await owner.client.get('/api/mist/workspaces/' + randomUUID() + '/personal-agent/tasks/receipt/' + input.requestId).expect(404);
 await owner.client.get(read(accepted.id)).expect(404);
 await owner.client.get(read(input.requestId) + '?extra=1').expect(400);
 const identity = (await identityRecord(local.database, owner.workspace.id, accepted.identityId)).value;
 const token = local.agentDelegation.makeServiceCredential(owner.workspace.id, identity.id, identity.key!.generation);
 await request(app).get(read(input.requestId)).set('x-bambook-agent-key', token).expect(403);
 expect(await local.database.mistCommandReceipt.findMany({ where: { workspaceId: owner.workspace.id } })).toEqual(before);
});

it('downloads the exact task original only for its owner, and checks integrity without writing receipts', async () => {
 const { app, local, worker } = server(async () => tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已读' }));
 worker.start(3_600_000);
 const owner = await human(app, 'demo-sales');
 const another = await human(app, 'demo-buyer');
 const bytes = Buffer.from('synthetic original\nsecond line');
 const name = '原始清单.txt';
 const taskInput = { requestId: randomUUID(), name: '清单', instructions: '核对附件', conversationId: 'conv_12345678' };
 const original = (await owner.client.post(owner.base + '/personal-agent/tasks')
   .field('task', JSON.stringify(taskInput)).attach('attachments', bytes, name).expect(201)).body.item;
 const fileId = original.attachments[0].id;
 const ref = { taskId: original.id, fileId };
 const reused = (await owner.client.post(owner.base + '/personal-agent/tasks')
   .send({ ...taskInput, requestId: randomUUID(), attachmentRefs: [ref] }).expect(201)).body.item;
 const pathFor = (taskId: string, originalId = fileId) => '/agent-tasks/' + taskId + '/attachments/' + originalId;
 const before = await local.database.mistCommandReceipt.findMany({ where: { workspaceId: owner.workspace.id } });

 for (const taskId of [original.id, reused.id]) {
   const downloaded = await owner.client.get(owner.base + pathFor(taskId)).expect(200)
     .expect('Cache-Control', 'private, no-store').expect('X-Content-Type-Options', 'nosniff')
     .expect('Content-Type', 'application/octet-stream')
     .expect('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(name));
   expect(downloaded.body).toEqual(bytes);
 }
 await another.client.get(another.base + pathFor(original.id)).expect(404);
 await owner.client.get('/api/mist/workspaces/' + randomUUID() + pathFor(original.id)).expect(404);
 await owner.client.get(owner.base + pathFor(randomUUID())).expect(404);
 await owner.client.get(owner.base + pathFor(original.id, randomUUID())).expect(404);
 await owner.client.get(owner.base + pathFor(original.id) + '?extra=1').expect(400);
 const identity = (await identityRecord(local.database, owner.workspace.id, original.identityId)).value;
 const token = local.agentDelegation.makeServiceCredential(owner.workspace.id, identity.id, identity.key!.generation);
 await request(app).get(owner.base + pathFor(original.id)).set('x-bambook-agent-key', token).expect(403);
 await writeFile(path.join(directory, 'files', owner.workspace.id, fileId), Buffer.alloc(bytes.length, 1));
 await owner.client.get(owner.base + pathFor(original.id)).expect(404);
 await owner.client.get(owner.base + pathFor(reused.id)).expect(404);
 expect(await local.database.mistCommandReceipt.findMany({ where: { workspaceId: owner.workspace.id } })).toEqual(before);
});

it('limits attachment references to the same owner and conversation and counts uploads together', async () => {
 const { app, worker } = server(async () => tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已读' }));
 worker.start(3_600_000);
 const owner = await human(app, 'demo-sales');
 const another = await human(app, 'demo-buyer');
 const conversationId = 'conv_12345678';
 const input = { requestId: randomUUID(), name: '样品清单', instructions: '重新读取资料', conversationId };
 const original = (await owner.client.post(owner.base + '/personal-agent/tasks')
   .field('task', JSON.stringify(input)).attach('attachments', Buffer.from('test only'), 'source.txt').expect(201)).body.item;
 const ref = { taskId: original.id, fileId: original.attachments[0].id };
 const next = { ...input, requestId: randomUUID(), attachmentRefs: [ref] };

 await another.client.post(another.base + '/personal-agent/tasks').send(next).expect(404);
 await owner.client.post(owner.base + '/personal-agent/tasks').send({ ...next, conversationId: 'conv_87654321' }).expect(404);
 await owner.client.post(owner.base + '/personal-agent/tasks').send({ ...next, conversationId: undefined }).expect(400);
 await owner.client.post(owner.base + '/personal-agent/tasks').send({ ...next, attachmentRefs: [ref, ref] }).expect(400);
 await owner.client.post(owner.base + '/personal-agent/tasks').send({
   ...next, attachmentRefs: [{ ...ref, fileId: randomUUID() }],
 }).expect(404);
 const tooMany = owner.client.post(owner.base + '/personal-agent/tasks').field('task', JSON.stringify(next));
 for (let number = 0; number < 6; number++) tooMany.attach('attachments', Buffer.from('extra'), `extra-${number}.txt`);
 await tooMany.expect(400);
 expect((await owner.client.get(owner.base + '/agent-tasks').expect(200)).body.items).toHaveLength(1);
 expect((await another.client.get(another.base + '/agent-tasks').expect(200)).body.items).toHaveLength(0);
});

it('each account opens one personal Agent owned by itself, without exposing a key, and hands it platform tasks',async()=>{
 const complete=vi.fn(async()=>tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已核对，没有需要处理的事项。'}));
 const {app,local,worker}=server(complete);worker.start(3_600_000);
 const sales=await human(app,'demo-sales'),buyer=await human(app,'demo-buyer');
 const first=(await sales.client.post(sales.base+'/personal-agent').send({}).expect(200)).body.identity;
 expect(first).toMatchObject({kind:'personal',ownerId:'demo-sales',mode:'operate',state:'active'});
 expect(JSON.stringify(first)).not.toMatch(/bma1_/);
 const again=(await sales.client.post(sales.base+'/personal-agent').send({}).expect(200)).body.identity;
 expect(again.id).toBe(first.id);expect(again.version).toBe(first.version);
 const other=(await buyer.client.post(buyer.base+'/personal-agent').send({}).expect(200)).body.identity;
 expect(other.id).not.toBe(first.id);expect(other.ownerId).toBe('demo-buyer');
 const rows=await local.database.mistCommandReceipt.findMany({where:{workspaceId:sales.workspace.id}});expect(JSON.stringify(rows)).not.toMatch(/bma1_/);
 // 交给我的 Agent：直接建平台执行任务，不需要先配连接
 await sales.client.post(sales.base+'/personal-agent/tasks').send({requestId:randomUUID(),name:'核对',instructions:'核对今天的待办',identityId:other.id}).expect(400);
 await sales.client.post(sales.base+'/personal-agent/tasks').send({requestId:randomUUID(),name:'核对',instructions:'核对今天的待办',conversationId:'bad id!'}).expect(400);
 const task=(await sales.client.post(sales.base+'/personal-agent/tasks').send({requestId:randomUUID(),name:'核对今日待办',instructions:'核对今天的待办并报告',conversationId:'conv_0001abcd'}).expect(201)).body.item;
 expect(task).toMatchObject({executor:'platform',identityId:first.id,ownerId:'demo-sales',state:'queued',conversationId:'conv_0001abcd'});
 await worker.tick();await worker.settled();
 expect((await sales.client.get(sales.base+'/agent-tasks/'+task.id).expect(200)).body.item.state).toBe('succeeded');
 await buyer.client.get(sales.base+'/agent-tasks/'+task.id).expect(404);
 // 用量：本人只看自己；公司管理员看全公司
 const month=new Date().toISOString().slice(0,7);
 const mine=(await sales.client.get(sales.base+'/personal-agent/usage?month='+month).expect(200)).body;
 expect(mine).toMatchObject({scope:'mine',items:[{ownerId:'demo-sales',tasks:1,modelTurns:1}]});
 expect((await buyer.client.get(buyer.base+'/personal-agent/usage?month='+month).expect(200)).body.items).toEqual([]);
 await sales.client.get(sales.base+'/personal-agent/usage?month=2026-13').expect(400);
 const admin=await human(app,'demo-admin');
 expect((await admin.client.get(admin.base+'/personal-agent/usage?month='+month).expect(200)).body).toMatchObject({scope:'company',items:[{ownerId:'demo-sales'}]});
});

it('administrators can stop a personal Agent but cannot hand it to someone else; a stopped Agent takes no new tasks',async()=>{
 const {app}=server(vi.fn(async()=>''));
 const sales=await human(app,'demo-sales'),admin=await human(app,'demo-admin');
 const mine=(await sales.client.post(sales.base+'/personal-agent').send({}).expect(200)).body.identity;
 await admin.client.post(admin.base+'/agent-identities/'+mine.id+'/configure').send({requestId:randomUUID(),version:mine.version,name:mine.name,ownerId:'demo-buyer',mode:'operate',enabled:true}).expect(422);
 await admin.client.post(admin.base+'/agent-identities/'+mine.id+'/configure').send({requestId:randomUUID(),version:mine.version,name:mine.name,ownerId:'demo-sales',mode:'read',enabled:true}).expect(422);
 await admin.client.post(admin.base+'/agent-identities/'+mine.id+'/configure').send({requestId:randomUUID(),version:mine.version,name:mine.name,ownerId:'demo-sales',mode:'operate',enabled:false}).expect(200);
 await sales.client.post(sales.base+'/personal-agent').send({}).expect(403);
 await sales.client.post(sales.base+'/personal-agent/tasks').send({requestId:randomUUID(),name:'x',instructions:'y'}).expect(403);
});

it('never exports a personal Agent key through the external service identity issue endpoint',async()=>{
 const {app,local}=server(vi.fn(async()=>'')),sales=await human(app,'demo-sales');
 const mine=(await sales.client.post(sales.base+'/personal-agent').send({}).expect(200)).body.identity;
 expect(mine.canIssue).toBe(false);
 const before=(await identityRecord(local.database,sales.workspace.id,mine.id)).value;
 for(const input of [{requestId:randomUUID(),version:mine.version},{requestId:before.lastRequestId,version:before.lastExpectedVersion}]){
  const response=await sales.client.post(sales.base+'/agent-identities/'+mine.id+'/issue').send(input).expect(403);
  expect(JSON.stringify(response.body)).not.toMatch(/bma1_/);
 }
 expect((await identityRecord(local.database,sales.workspace.id,mine.id)).value).toEqual(before);
});

it.each(['password','permissions'] as const)('rotates personal credentials after %s changes and invalidates both the old key and an in-flight lease',async(change)=>{
 const db=new MemoryMistDatabase(),workspaceId=randomUUID(),now=Date.now();
 const actor:any={userId:'staff',displayName:'模拟员工',roles:[],permissions:[...AGENT_OPERATE_CEILING],authorizationLoaded:true,credentialVersion:'v1'};
 // Deterministic test-only signer; no model, network or real credential is used.
 const make=(workspace:string,id:string,generation:string)=>'bma1_'+workspace+'_'+id+'_'+createHash('sha256').update(generation).digest('base64url');
 const first=await ensurePersonalIdentity(db,actor,workspaceId,make,now);
 const original=(await identityRecord(db,workspaceId,first.id)).value;
 const token=make(workspaceId,first.id,original.key!.generation),old=await resolveServiceCredential(db,token);
 if(change==='password')actor.credentialVersion='v2';else actor.permissions=['ai:chat','emails:read'];
 const next=await ensurePersonalIdentity(db,actor,workspaceId,make,now+1);
 expect(next.version).toBe(first.version+1);expect(JSON.stringify(next)).not.toMatch(/bma1_|generation|credentialVersion|ceiling/);
 await expect(resolveServiceCredential(db,token)).rejects.toMatchObject({code:'AGENT_KEY_INVALID',status:401});
 await expect(assertServiceLease(db,actor,old.agentServiceLease!,now+1)).rejects.toMatchObject({code:'AGENT_KEY_INVALID',status:401});
 const current=(await identityRecord(db,workspaceId,first.id)).value;
 expect(current.key!.generation).not.toBe(original.key!.generation);
 expect(current.key!.credentialVersion).toBe(actor.credentialVersion);
 expect(current.key!.ceiling.every(scope=>actor.permissions.includes(scope))).toBe(true);
 expect((await resolveServiceCredential(db,make(workspaceId,first.id,current.key!.generation))).userId).toBe(actor.userId);
 expect((await ensurePersonalIdentity(db,actor,workspaceId,make,now+2)).version).toBe(next.version);
});

it('aborts the local model on the committed owner stop without waiting for a heartbeat',async()=>{
 let modelSignal!:AbortSignal, entered!:()=>void, release!:(value:string)=>void;
 const started=new Promise<void>(resolve=>{entered=resolve;});
 const held=new Promise<string>(resolve=>{release=resolve;});
 const complete=vi.fn(async(input:LlmCompletionInput)=>{modelSignal=input.signal;entered();return held;});
 const {app,local,worker}=server(complete,3_600_000);
 worker.start(3_600_000);
 const owner=await human(app,'demo-sales'),other=await human(app,'demo-buyer');
 const {body:{item}}=await owner.client.post(owner.base+'/personal-agent/tasks').send({
   name:'核对订单',instructions:'仅核对订单',requestId:randomUUID(),
 }).expect(201);
 await worker.tick();
 try{
  await started;
  const unauthorized=await other.client.post(other.base+'/agent-tasks/'+item.id+'/cancel')
    .send({requestId:randomUUID(),version:item.version});
  expect([403,404]).toContain(unauthorized.status);
  expect(modelSignal.aborted).toBe(false);
  await owner.client.post(owner.base+'/agent-tasks/'+item.id+'/cancel')
    .send({requestId:randomUUID(),version:item.version}).expect(200);
  expect(modelSignal.aborted).toBe(true);
 }finally{
  release(tool('bambook_task',{action:'finish',outcome:'succeeded',result:'不应保存的迟到结果'}));
 }
 await worker.settled();
 const ended=(await taskRecord(local.database,owner.workspace.id,item.id)).value;
 expect(ended).toMatchObject({state:'cancelled',result:''});
 expect(complete).toHaveBeenCalledTimes(1);
});

it('stops an in-flight personal task on administrator disable, without executing the pending model tool',async()=>{
 let release!:(value:string)=>void,entered!:()=>void;
 const held=new Promise<string>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 const complete=vi.fn(async()=>{entered();return held;});
 const {app,local,worker}=server(complete),sales=await human(app,'demo-sales'),admin=await human(app,'demo-admin');
 worker.start(3_600_000);
 const mine=(await sales.client.post(sales.base+'/personal-agent').send({}).expect(200)).body.identity;
 const before=(await identityRecord(local.database,sales.workspace.id,mine.id)).value;
 const lease=serviceActorFromIdentity(before,before.key!.hash).agentServiceLease!;
 const task=(await sales.client.post(sales.base+'/personal-agent/tasks').send({requestId:randomUUID(),name:'核对',instructions:'只核对资料'}).expect(201)).body.item;
 await worker.tick();await started;
 await admin.client.post(admin.base+'/agent-identities/'+mine.id+'/configure').send({requestId:randomUUID(),version:mine.version,name:mine.name,ownerId:mine.ownerId,mode:mine.mode,enabled:false}).expect(200);
 await expect(assertServiceLease(local.database,{userId:mine.ownerId} as any,lease,Date.now())).rejects.toMatchObject({code:'AGENT_KEY_INVALID'});
 release(tool('bambook_execute',{command:{type:'calendar.save',payload:{title:'不应写入',date:'2026-11-05',time:'10:00',note:''}}}));
 await worker.settled();
 expect(complete).toHaveBeenCalledTimes(1);
 expect((await sales.client.get(sales.base+'/agent-tasks/'+task.id).expect(200)).body.item.state).toBe('access_changed');
 const ws=(await sales.client.get(sales.base).expect(200)).body.workspace;
 expect(ws.state.calendar.some((item:any)=>item.title==='不应写入')).toBe(false);
 await sales.client.post(sales.base+'/personal-agent/tasks').send({requestId:randomUUID(),name:'新任务',instructions:'不应受理'}).expect(403);
});
