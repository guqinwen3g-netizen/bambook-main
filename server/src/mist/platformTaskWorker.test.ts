import sharp from 'sharp';
import * as XLSX from 'xlsx';
import{afterEach,beforeEach,expect,it,vi}from'vitest';
import request from'supertest';
import{mkdtemp,rm,writeFile}from'node:fs/promises';
import{tmpdir}from'node:os';import path from'node:path';import{randomUUID}from'node:crypto';
import{createMistLocalRuntime}from'./local';import{createMistServer}from'./server';
import{SERVICE_KEY_HEADER}from'./agentIdentities';
import type{MistPlatformTaskWorker}from'./platformTaskWorker';
import {createSharedReadSnapshotRepo,detectPlatformTaskLoop,formatMcpReply,invokeParallelReadSteps,invokePlatformTaskTool,isSimpleGreetingOrIdentityQuestion,platformTaskClock,resolveDefaultAgentConcurrency,scrubProgressLabel,toolStatusLabel}from'./platformTaskWorker';
import {platformTaskStream}from'./platformTaskStream';
import type{MistRepository}from'./repository';
import{createLlmCompleter,type LlmCompletionInput}from'../ai/llmProviders';
import{TASK_PREFIX,taskRecord}from'./agentTasks';
import{MistPrivateFiles}from'./files';
let directory:string;const workers:MistPlatformTaskWorker[]=[];
beforeEach(async()=>{directory=await mkdtemp(path.join(tmpdir(),'platform-agent-'));vi.stubEnv('MIST_LOCAL_WORKSPACE','1');vi.stubEnv('NODE_ENV','test');});
afterEach(async()=>{await Promise.all(workers.splice(0).map(w=>w.stop()));vi.restoreAllMocks();vi.unstubAllEnvs();await rm(directory,{recursive:true,force:true});});
async function fixture(complete:(input:LlmCompletionInput)=>Promise<string>,options:{ceiling?:{value:string[]|null};mode?:'read'|'operate';concurrency?:number;modelTimeoutMs?:number;pulseMs?:number}={}){
 const local=createMistLocalRuntime({directory});if(options.ceiling){const authorize=local.authorize;local.authorize=(db,prior,permission)=>authorize(db,options.ceiling!.value===null?prior:{...prior,permissionCeiling:options.ceiling!.value},permission);}
 const app=createMistServer(undefined,{local,agentTasks:{complete,tickMs:3_600_000,pulseMs:options.pulseMs??20,concurrency:options.concurrency,modelTimeoutMs:options.modelTimeoutMs}}),human=request.agent(app);await human.get('/api/mist/session').expect(200);
 const workspace=(await human.get('/api/mist/workspaces/default').expect(200)).body.workspace,base='/api/mist/workspaces/'+workspace.id,id=randomUUID();
 await human.post(base+'/agent-identities').send({id,name:'业务助理',ownerId:'local-operator',mode:options.mode??'operate'}).expect(201);
 const key=(await human.post(base+'/agent-identities/'+id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body.token;
 const worker=app.locals.platformTaskWorker as MistPlatformTaskWorker,repository=app.locals.mistRepository as MistRepository;workers.push(worker);
 const create=async(executor?:'platform',locale?:'zh-CN'|'en-US')=>(await human.post(base+'/agent-tasks').send({requestId:randomUUID(),identityId:id,name:'核对来信',instructions:'核对当前来信，缺少依据先问本人，任何移动都先交本人确认。',...(executor?{executor,...(locale?{locale}:{})}:{})}).expect(201)).body.item;
 const current=async(taskId:string)=>(await human.get(base+'/agent-tasks/'+taskId).expect(200)).body.item;
 const command=async(type:string,payload:any)=>{const w=(await human.get(base).expect(200)).body.workspace;return human.post(base+'/commands').send({requestId:randomUUID(),expectedRevision:w.revision,command:{type,payload}}).expect(200);};
 const drain=async()=>{await worker.tick();await worker.settled();};
 return{local,app,human,workspace,base,id,key,worker,repository,create,current,command,drain};
}
const tool=(name:string,args:Record<string,unknown>)=>JSON.stringify({name,arguments:args});

it('reports open personal task access without exposing reports or distinguishing inaccessible task IDs', async () => {
 const ceiling = { value: null as string[] | null };
 const finish = tool('bambook_task', {action:'finish',outcome:'succeeded',result:'private report'});
 const f = await fixture(async () => finish, { ceiling });
 f.worker.start(3_600_000);
 const {item: personal} = (await f.human.post(f.base+'/personal-agent/tasks').send({
   requestId:randomUUID(),name:'核对资料',instructions:'请核对资料。',
 }).expect(201)).body;
 const otherAgent = await f.create('platform');
 await f.drain();
 expect(await f.current(personal.id)).toMatchObject({state:'succeeded',result:'private report'});

 const foreign = randomUUID(), missing = randomUUID(), endpoint = f.base+'/personal-agent/task-access';
 await f.local.database.$transaction(async db => {
   const {row,value} = await taskRecord(db,f.workspace.id,personal.id);
   await db.mistCommandReceipt.create({ data: {
     ...row,id:randomUUID(),requestId:'mist-revision:agent-task:'+foreign,actorId:'different-owner',
     result:{...row.result,__agentTask:{...value,id:foreign,ownerId:'different-owner'}},
   } });
 });
 const taskIds = [foreign, personal.id, otherAgent.id, missing].join(',');
 await f.human.get(endpoint).query({taskIds}).expect('Cache-Control','private, no-store')
   .expect(200,{restrictedIds:[foreign,otherAgent.id,missing]});
 await f.human.get(endpoint).expect(400);
 await f.human.get(endpoint).query({taskIds: personal.id+',invalid'}).expect(400);
 await f.human.get(endpoint).query({taskIds: personal.id+','+personal.id}).expect(400);
 await f.human.get(endpoint).query({taskIds: Array.from({length:31},()=>randomUUID()).join(',')}).expect(400);
 await f.human.get(endpoint).query({taskIds:personal.id,ownerId:'different-owner'}).expect(400);
 await request(f.app).get(endpoint).query({taskIds}).expect(401);
 await request(f.app).get(endpoint).set(SERVICE_KEY_HEADER,f.key).query({taskIds}).expect(403);
 await f.human.get('/api/mist/workspaces/'+randomUUID()+'/personal-agent/task-access').query({taskIds}).expect(404);
 ceiling.value = ['orders:read'];
 await f.human.get(endpoint).query({taskIds}).expect(403);
});

it('compiles a read-only order report in one query, one detail batch, and one report turn', async () => {
 const complete = vi.fn(async (input: LlmCompletionInput) => {
  const message = String(input.messages[0].content);
  const facts = JSON.parse(message.slice(message.indexOf('{"task":')));
  const last = facts.history.recent.at(-1);
  if (!last) return tool('bambook_query', {type:'order',limit:3});
  if (last.name==='bambook_query') {
   const ids = last.result.results.map((row:{id:string})=>row.id);
   return tool('bambook_get_orders', {ids});
  }
  return tool('bambook_task', {action:'finish',outcome:'succeeded',result:last.result.orders?.map((order:{label:string})=>order.label).join('、')??'缺少订单详情'});
 });
 const f=await fixture(complete,{mode:'read'});
 f.worker.start(3_600_000);
 const {item:task}=(await f.human.post(f.base+'/agent-tasks').send({
  requestId:randomUUID(),identityId:f.id,name:'核对订单进度',instructions:'只读核对当前三张订单并汇总。',executor:'platform',
 }).expect(201)).body;
 await f.drain();
 expect(complete).toHaveBeenCalledTimes(3);
 const lastPrompt=String(complete.mock.calls[2][0].messages[0].content);
 const evidence=JSON.parse(lastPrompt.slice(lastPrompt.indexOf('{"task":'))).history.recent.at(-1);
 expect(evidence).toMatchObject({name:'bambook_get_orders',result:{orders:[expect.objectContaining({type:'order'}),expect.objectContaining({type:'order'}),expect.objectContaining({type:'order'})]}});
 expect(evidence.result).not.toHaveProperty('object');
 expect(evidence.result).not.toHaveProperty('revision');
 const result=await f.current(task.id);
 expect(result).toMatchObject({state:'succeeded',trail:expect.arrayContaining([expect.objectContaining({label:'读取 3 张订单',completed:true})])});
 const batchStep=result.trail.find((step:{label:string})=>step.label==='读取 3 张订单');
 expect(batchStep.refs).toEqual(evidence.result.orders.map((order:{id:string;label:string})=>({
  type:'order', id:order.id, label:order.label, view:'orders/detail',
 })));
 const summary=(await f.human.get(f.base+'/agent-tasks/'+task.id+'?summary=1').expect(200)).body.item;
 const batchSummary=summary.trail.find((step:{label:string})=>step.label==='读取 3 张订单');
 expect(batchSummary).not.toHaveProperty('refs');
 expect(batchSummary).not.toHaveProperty('detail');
 expect(result.result).toBe(evidence.result.orders.map((row:{label:string})=>row.label).join('、'));
 expect((await f.human.get(f.base).expect(200)).body.workspace.state).toEqual(f.workspace.state);
});

it('only carries authorized task history into a follow-up and masks it when its source is withdrawn', async () => {
 const previousResult = 'HISTORY-AUTHORIZED-ORDER-RECAP';
 const followUpResult = 'HISTORY-FOLLOW-UP-DERIVED-REPORT';
 const prompt = '续核原订单，不改业务。';
 const conversationId = 'c_history_authority';
 const finish = (result:string) => tool('bambook_task', {action:'finish',outcome:'succeeded',result});
 const complete = vi.fn(async (_input:LlmCompletionInput) => finish('意外执行了无权读取的续问。'))
   .mockResolvedValueOnce(finish(previousResult))
   .mockResolvedValueOnce(finish(followUpResult));
 const f = await fixture(complete), order = f.workspace.state.orders[0];
 const endpoint = f.base + '/personal-agent/tasks';
 f.worker.start(3_600_000);
 const {item:previous} = (await f.human.post(endpoint).send({
   requestId:randomUUID(), name:'核对原订单', instructions:'核对本人当前授权的原订单。', conversationId,
   intentRefs:[{kind:'orders',id:order.id}],
 }).expect(201)).body;
 await f.drain();
 expect(await f.current(previous.id)).toMatchObject({state:'succeeded',result:previousResult});

 const followUp = {requestId:randomUUID(),name:'续核订单',instructions:prompt,conversationId,historyTaskIds:[previous.id]};
 const {item:finished} = (await f.human.post(endpoint).send(followUp).expect(201)).body;
 expect(finished.instructions).toBe(prompt);
 await f.drain();
 expect(complete).toHaveBeenCalledTimes(2);
 const allowedInput = String(complete.mock.calls[1][0].messages[0].content);
 expect(allowedInput).toContain(prompt);
 expect(allowedInput).toContain(previousResult);
 expect(await f.current(finished.id)).toMatchObject({state:'succeeded',instructions:prompt,result:followUpResult});
 const access = () => f.human.get(f.base+'/personal-agent/task-access').query({taskIds:[previous.id,finished.id].join(',')});
 await access().expect(200,{restrictedIds:[]});

 const pendingInput = {...followUp,requestId:randomUUID()};
 const {item:queued} = (await f.human.post(endpoint).send(pendingInput).expect(201)).body;
 expect(queued).toMatchObject({state:'queued',instructions:prompt});
 await f.local.database.$transaction(async db => {
   const row = await db.mistWorkspace.findUnique({where:{id:f.workspace.id}});
   await db.mistWorkspace.update({where:{id:f.workspace.id},data:{state:{
     ...row.state,orders:row.state.orders.filter((record:{id:string})=>record.id!==order.id),
   }}});
 });

 await f.drain();
 expect(complete).toHaveBeenCalledTimes(2);
 await access().expect(200,{restrictedIds:[previous.id,finished.id]});
 const pendingReplay = (await f.human.post(endpoint).send(pendingInput).expect(201)).body.item;
 const pendingReceipt = (await f.human.get(endpoint+'/receipt/'+pendingInput.requestId).expect(200)).body.item;
 for (const hidden of [await f.current(queued.id),pendingReplay,pendingReceipt]) {
   expect(hidden).toMatchObject({id:queued.id,state:'access_changed',instructions:'',result:''});
 }

 const entries = (await f.human.get(f.base+'/agent-tasks').expect(200)).body.items;
 const listed = entries.find((item:{id:string})=>item.id===finished.id);
 const replayed = (await f.human.post(endpoint).send(followUp).expect(201)).body.item;
 const recovered = (await f.human.get(endpoint+'/receipt/'+followUp.requestId).expect(200)).body.item;
 expect(entries.filter((item:{id:string})=>item.id===queued.id)).toHaveLength(1);
 for (const hidden of [await f.current(finished.id),listed,replayed,recovered]) {
   expect(hidden).toMatchObject({id:finished.id,state:'succeeded',instructions:'',result:''});
   expect(JSON.stringify(hidden)).not.toContain(previousResult);
   expect(JSON.stringify(hidden)).not.toContain(followUpResult);
 }
 await f.drain();
 expect(complete).toHaveBeenCalledTimes(2);
});

it('strips legacy automatic history and keeps an identical request replay bound to its original receipt', async () => {
 const stale='LEGACY-CACHED-REPORT-DO-NOT-SEND';
 const current='本次只核对公开状态。';
 const legacy=`【此前对话】\n我：核对过期来源。\n小竹：${stale}\n【本次请求】\n${current}`;
 const complete=vi.fn(async (_input:LlmCompletionInput)=>tool('bambook_task',{action:'finish',outcome:'succeeded',result:'仅核对本轮。'}));
 const f=await fixture(complete),endpoint=f.base+'/personal-agent/tasks';
 f.worker.start(3_600_000);
 const payload={requestId:randomUUID(),name:'核对公开状态',instructions:legacy,conversationId:'c_legacy_context_case'};
 const {item:task}=(await f.human.post(endpoint).send(payload).expect(201)).body;
 expect(task.instructions).toBe(current);
 await f.drain();
 const replayed=(await f.human.post(endpoint).send(payload).expect(201)).body.item;
 expect(replayed).toMatchObject({id:task.id,state:'succeeded',instructions:current});
 expect(complete).toHaveBeenCalledTimes(1);
 const prompt=String(complete.mock.calls[0][0].messages[0].content);
 expect(prompt).toContain(current);
 expect(prompt).not.toContain(stale);
});

it('blocks revoked reused history in platformTaskContext without redundant immediate assertPlatformTaskActive, while rechecking on provider fallback', async () => {
 const recap='LOCAL-AUTHORIZED-REPORT';
 const complete=vi.fn(async()=>tool('bambook_task',{action:'finish',outcome:'succeeded',result:recap}));
 const f=await fixture(complete),orderId=f.workspace.state.orders[0].id;
 const conversationId='c_history_late_check',endpoint=f.base+'/personal-agent/tasks';
 f.worker.start(3_600_000);
 const {item:previous}=(await f.human.post(endpoint).send({
  requestId:randomUUID(),name:'核对原资料',instructions:'核对模拟订单。',conversationId,intentRefs:[{kind:'orders',id:orderId}],
 }).expect(201)).body;
 await f.drain();
 expect(await f.current(previous.id)).toMatchObject({state:'succeeded',result:recap});

 // 1) Normal follow-up turn does NOT invoke redundant assertPlatformTaskActive immediately after platformTaskContext
 const assertActiveSpy=vi.spyOn(f.repository,'assertPlatformTaskActive');
 const {item:okChild}=(await f.human.post(endpoint).send({
  requestId:randomUUID(),name:'正常续核',instructions:'继续总结原资料。',conversationId,historyTaskIds:[previous.id],
 }).expect(201)).body;
 await f.drain();
 expect(await f.current(okChild.id)).toMatchObject({state:'succeeded'});
 expect(assertActiveSpy).not.toHaveBeenCalled();

 // 2) When history source is revoked before model fallback, beforeFallback calls assertPlatformTaskActive and blocks failover
 const completeWithFallback=vi.fn(async (input: LlmCompletionInput) => {
  await f.local.database.$transaction(async db=>{
   const row=await db.mistWorkspace.findUnique({where:{id:f.workspace.id}});
   await db.mistWorkspace.update({where:{id:f.workspace.id},data:{state:{
    ...row.state,orders:row.state.orders.filter((order:{id:string})=>order.id!==orderId),
   }}});
  });
  await input.beforeFallback?.();
  return tool('bambook_task',{action:'finish',outcome:'succeeded',result:'should-not-run'});
 });
 const callsBefore=complete.mock.calls.length;
 complete.mockImplementationOnce(completeWithFallback);
 const {item:child}=(await f.human.post(endpoint).send({
  requestId:randomUUID(),name:'续核资料',instructions:'续核原资料。',conversationId,historyTaskIds:[previous.id],
 }).expect(201)).body;
 await f.drain();
 expect(assertActiveSpy).toHaveBeenCalledTimes(1);
 expect(complete).toHaveBeenCalledTimes(callsBefore+1);
 expect(await f.current(child.id)).toMatchObject({state:'access_changed',result:''});
});

it('ignores requested history from a different conversation even when the task belongs to the same person', async () => {
 const previousResult = 'OTHER-CONVERSATION-REPORT-MUST-STAY-OUT';
 const finish = (result:string) => tool('bambook_task', {action:'finish',outcome:'succeeded',result});
 const complete = vi.fn(async (_input:LlmCompletionInput) => finish('已答复当前问题。'))
   .mockResolvedValueOnce(finish(previousResult));
 const f = await fixture(complete);
 const endpoint = f.base + '/personal-agent/tasks';
 f.worker.start(3_600_000);
 const {item:previous} = (await f.human.post(endpoint).send({
   requestId:randomUUID(),name:'旧对话报告',instructions:'汇总这段旧对话。',conversationId:'c_other_history',
 }).expect(201)).body;
 await f.drain();
 expect(await f.current(previous.id)).toMatchObject({state:'succeeded',result:previousResult});

 const prompt = '只回答当前对话的原始问题。';
 const {item:followUp} = (await f.human.post(endpoint).send({
   requestId:randomUUID(),name:'当前问题',instructions:prompt,conversationId:'c_current_history',
   historyTaskIds:[previous.id,randomUUID()],
 }).expect(201)).body;
 await f.drain();
 expect(complete).toHaveBeenCalledTimes(2);
 const input = String(complete.mock.calls[1][0].messages[0].content);
 expect(input).toContain(prompt);
 expect(input).not.toContain(previousResult);
 expect(await f.current(followUp.id)).toMatchObject({state:'succeeded',result:'已答复当前问题。'});
});

it('shows only the owner’s active XiaoZhu tasks with a live stage and hides tasks that need the owner', async () => {
 const waiting = Promise.withResolvers<string>();
 const entered = Promise.withResolvers<void>();
 const complete = vi.fn(async () => {
  if (complete.mock.calls.length === 1) {
   entered.resolve();
   return waiting.promise;
  }
  return tool('bambook_task', {action:'finish',outcome:'succeeded',result:'试验结果不应出现在活动记录。'});
 });
 const f = await fixture(complete, {concurrency:1});
 f.worker.start(3_600_000);
 const path = f.base + '/personal-agent/activity';
 const submit = async (name: string) => (await f.human.post(f.base + '/personal-agent/tasks')
  .send({requestId:randomUUID(),name,instructions:'原任务指示不应出现在活动记录。'}).expect(201)).body.item;
 expect((await f.human.get(path).expect(200)).body).toEqual({items:[]});
 const personal = await submit('核对交期');
 const queued = await submit('核对数量');
 await f.create('platform');
 await request(f.app).get(path).set(SERVICE_KEY_HEADER,f.key).expect(403);
 const pending = await f.human.get(path).expect(200);
 expect(pending.headers['cache-control']).toBe('private, no-store');
 expect(pending.body.items).toEqual([
  {id:queued.id,name:'核对数量',state:'queued'},
  {id:personal.id,name:'核对交期',state:'queued'},
 ]);
 try {
  await f.worker.tick();
  await entered.promise;
  const active = (await f.human.get(path).expect(200)).body.items;
  expect(active).toEqual([
   {id:personal.id,name:'核对交期',state:'running',executionStage:'model'},
   {id:queued.id,name:'核对数量',state:'queued'},
  ]);
 } finally {
  waiting.resolve(tool('bambook_task', {action:'question',question:'需要哪批订单？'}));
 }
 await f.drain();
 expect((await f.current(personal.id)).state).toBe('waiting_human');
 await f.drain();
 expect((await f.current(queued.id)).state).toBe('succeeded');
 expect((await f.human.get(path).expect(200)).body.items).toEqual([]);
});

it('discards active sidebar information when its original scopes are reduced', async () => {
 const ceiling:{value:string[]|null} = {value:null};
 const f = await fixture(async () => '', {ceiling});
 f.worker.start(3_600_000);
 const item = (await f.human.post(f.base + '/personal-agent/tasks').send({requestId:randomUUID(),name:'核对原件',
  instructions:'仅核对所选订单。',intentRefs:[{kind:'orders',id:f.workspace.state.orders[0].id}]}).expect(201)).body.item;
 const path = f.base + '/personal-agent/activity';
 expect((await f.human.get(path).expect(200)).body.items).toEqual([{id:item.id,name:'核对原件',state:'queued'}]);
 ceiling.value = ['ai:chat'];
 expect((await f.human.get(path).expect(200)).body).toEqual({items:[]});
 ceiling.value = [];
 await f.human.get(path).expect(403);
});

it('wakes the idle platform worker only after a committed task and keeps submission replay on that same run', async()=>{
 const finish=tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已核对。'});
 const complete=vi.fn(async()=>finish);
 const f=await fixture(complete), scanned=vi.spyOn(f.repository,'duePlatformTasksPage');
 f.worker.start(0); // The fixture's regular scan is once an hour.
 await vi.waitFor(()=>expect(scanned).toHaveBeenCalled(),{timeout:1500});
 await f.worker.settled();
 const body={requestId:randomUUID(),name:'立即核对',instructions:'只读核对。'};
 const submit=()=>f.human.post(f.base+'/personal-agent/tasks').send(body).expect(201);
 const first=(await submit()).body.item;
 await vi.waitFor(()=>expect(complete).toHaveBeenCalledTimes(1),{timeout:1500});
 await f.worker.settled();
 expect((await f.current(first.id)).state).toBe('succeeded');
 expect((await submit()).body.item.id).toBe(first.id);
 expect(complete).toHaveBeenCalledTimes(1);
});

it('keeps a queue wake pending while the only worker slot is busy', async()=>{
 const finish=tool('bambook_task',{action:'finish',outcome:'succeeded',result:'只读完成。'});
 let release!: (result:string)=>void;
 const firstModel=new Promise<string>(resolve=>{release=resolve;});
 const complete=vi.fn(async()=>finish).mockImplementationOnce(()=>firstModel);
 const f=await fixture(complete,{concurrency:1}), scanned=vi.spyOn(f.repository,'duePlatformTasksPage');
 f.worker.start(0);
 await vi.waitFor(()=>expect(scanned).toHaveBeenCalled(),{timeout:1500});
 await f.worker.settled();
 try{
  const first=await f.create('platform');
  await vi.waitFor(()=>expect(complete).toHaveBeenCalledTimes(1),{timeout:1500});
  const second=await f.create('platform');
  expect((await f.current(second.id)).state).toBe('queued');
  expect(complete).toHaveBeenCalledTimes(1);
  release(finish);
  await vi.waitFor(()=>expect(complete).toHaveBeenCalledTimes(2),{timeout:1500});
  await f.worker.settled();
  expect((await f.current(first.id)).state).toBe('succeeded');
  expect((await f.current(second.id)).state).toBe('succeeded');
 }finally{release(finish);}
});

it.each(['resume','answer'] as const)('wakes a continuing task after a committed %s action', async action=>{
 const finish=tool('bambook_task',{action:'finish',outcome:'succeeded',result:'续办完成。'});
 let mail='';
 const complete=vi.fn(async()=>finish);
 if(action==='answer')complete.mockResolvedValueOnce(tool('bambook_task',{action:'question',question:'请给本轮数量。'}))
  .mockImplementationOnce(async()=>tool('bambook_get',{type:'email',id:mail}));
 const f=await fixture(complete);
 mail=f.workspace.state.email.messages[0].id;
 f.worker.start(3_600_000);
 const task=await f.create('platform');
 if(action==='resume')await f.human.post(f.base+'/agent-tasks/'+task.id+'/pause').send({requestId:randomUUID(),version:task.version}).expect(200);
 else await f.drain();
 const prior=await f.current(task.id);
 expect(prior.state).toBe(action==='resume'?'paused':'waiting_human');
 await f.worker.stop();
 const scanned=vi.spyOn(f.repository,'duePlatformTasksPage');
 f.worker.start(0);
 await vi.waitFor(()=>expect(scanned).toHaveBeenCalled(),{timeout:1500});
 await f.worker.settled();
 const payload={requestId:randomUUID(),version:prior.version,...(action==='answer'?{questionId:prior.questions[0].id,answer:'27 件'}:{})};
 const resumed=(await f.human.post(f.base+'/agent-tasks/'+task.id+'/'+action).send(payload).expect(200)).body.item;
 expect(resumed).toMatchObject({id:task.id,state:'queued'});
 await vi.waitFor(()=>expect(complete).toHaveBeenCalledTimes(action==='answer'?2:1),{timeout:1500});
 await f.worker.settled();
 expect(complete).toHaveBeenCalledTimes(action==='answer'?3:1);
 expect(await f.current(task.id)).toMatchObject({id:task.id,state:'succeeded',result:'续办完成。'});
});

it.each(['plain reply','bound order','batch report','blind write'] as const)('applies the correct freshness check after a user answer: %s',async mode=>{
 const finish=tool('bambook_task',{action:'finish',outcome:'succeeded',result:'核对完成。'});
 let orderId='',otherOrderId='',customerId='';
 const boundOrder=mode==='bound order'||mode==='batch report';
 const complete=vi.fn(async()=>finish).mockResolvedValueOnce(tool('bambook_task',{action:'question',question:'请给数量。'}));
 if(mode==='batch report')complete.mockImplementationOnce(async()=>tool('bambook_get_orders',{ids:[orderId,otherOrderId]}));
 if(boundOrder)complete.mockResolvedValueOnce(finish).mockImplementationOnce(async()=>tool('bambook_get',{type:'order',id:orderId}));
 if(mode==='blind write')complete.mockImplementationOnce(async()=>tool('bambook_execute',{command:{type:'customer.update',payload:{id:customerId,patch:{name:'不应被写入'}}}}));
 const f=await fixture(complete);
 orderId=f.workspace.state.orders[0].id;otherOrderId=f.workspace.state.orders[1].id;customerId=f.workspace.state.customers[0].id;
 f.worker.start(3_600_000);
 const {item:task}=(await f.human.post(f.base+'/personal-agent/tasks').send({requestId:randomUUID(),name:'核对数量',instructions:'数量不足时请先提问。',...(boundOrder?{intentRefs:[{kind:'orders',id:orderId}]}:{})}).expect(201)).body;
 await f.drain();
 const waiting=await f.current(task.id);
 await f.human.post(f.base+'/agent-tasks/'+task.id+'/answer').send({requestId:randomUUID(),version:waiting.version,questionId:waiting.questions[0].id,answer:'27'}).expect(200);
 await f.drain();
 expect(await f.current(task.id)).toMatchObject({state:'succeeded',result:'核对完成。'});
 expect(complete).toHaveBeenCalledTimes({'plain reply':2,'blind write':3,'bound order':4,'batch report':3}[mode]);
 const record=(await taskRecord(f.local.database,f.workspace.id,task.id)).value;
 if(mode==='batch report')expect(record.platform!.steps[2]?.result).toMatchObject({orders:[expect.objectContaining({id:orderId}),expect.objectContaining({id:otherOrderId})]});
 if(mode==='bound order'||mode==='blind write'){
  const rejected=record.platform!.steps[mode==='bound order'?2:1]?.result;
  expect(rejected).toMatchObject({error:true,message:expect.stringContaining('回源读取')});
 }
 expect((await f.human.get(f.base).expect(200)).body.workspace.state.customers).toEqual(f.workspace.state.customers);
});

it.each(['confirm','reject','confirm while paused','rollback'] as const)('only wakes a queued platform task after a committed proposal %s',async scenario=>{
 const decision=scenario==='reject'?'reject':'confirm',paused=scenario==='confirm while paused';
 let mail='',turn=0;
 const complete=vi.fn(async()=>{
  turn++;
  if(turn===1||turn===3)return tool('bambook_get',{type:'email',id:mail});
  if(turn===2)return tool('bambook_execute',{command:{type:'email.move',payload:{id:mail,folder:'archive'}}});
  return tool('bambook_task',{action:'finish',outcome:decision==='confirm'?'succeeded':'stopped',result:'已核对本人决定。'});
 });
 const f=await fixture(complete);mail=f.workspace.state.email.messages[0].id;
 const original=f.workspace.state.email.messages[0].folder;
 f.worker.start(3_600_000);
 const task=await f.create('platform');await f.drain();
 const pending=await f.current(task.id);
 expect(pending.state).toBe('waiting_human');expect(pending.waitingProposalIds).toHaveLength(1);
 if(paused)await f.human.post(f.base+'/agent-tasks/'+task.id+'/pause').send({requestId:randomUUID(),version:pending.version}).expect(200);
 await f.worker.stop();
 const scan=vi.spyOn(f.repository,'duePlatformTasksPage');f.worker.start(0);
 await vi.waitFor(()=>expect(scan).toHaveBeenCalled(),{timeout:1500});await f.worker.settled();
 const wake=vi.spyOn(f.worker,'wake');
 if(scenario==='rollback'){
  const repository=f.repository as unknown as {writeTransact:(workspaceId:string,run:(db:unknown)=>Promise<unknown>)=>Promise<unknown>};
  const write=repository.writeTransact.bind(repository);
  vi.spyOn(repository,'writeTransact').mockImplementationOnce((workspaceId,run)=>write(workspaceId,async db=>{
   await run(db);
   throw new Error('决策事务测试回滚');
  }));
  const latest=(await f.human.get(f.base).expect(200)).body.workspace;
  await f.human.post(f.base+'/commands').send({requestId:randomUUID(),expectedRevision:latest.revision,command:{type:'agent.proposal.confirm',payload:{id:pending.waitingProposalIds[0]}}}).expect(500);
  expect(wake).not.toHaveBeenCalled();
  expect(await f.current(task.id)).toMatchObject({state:'waiting_human',waitingProposalIds:pending.waitingProposalIds});
  const after=(await f.human.get(f.base).expect(200)).body.workspace;
  expect(after.state.agentProposals).toEqual(latest.state.agentProposals);
  expect(after.state.email).toEqual(latest.state.email);
  return;
 }
 await f.command('agent.proposal.'+decision,{id:pending.waitingProposalIds[0],...(decision==='reject'?{note:'保持原状'}:{})});
 if(paused){
  expect(wake).not.toHaveBeenCalled();
  expect(await f.current(task.id)).toMatchObject({id:task.id,state:'paused'});
 }else{
  await vi.waitFor(()=>expect(complete).toHaveBeenCalledTimes(4),{timeout:1500});await f.worker.settled();
  expect(await f.current(task.id)).toMatchObject({id:task.id,state:decision==='confirm'?'succeeded':'cancelled',result:'已核对本人决定。'});
 }
 const state=(await f.human.get(f.base).expect(200)).body.workspace.state;
 expect(state.email.messages.find((m:any)=>m.id===mail).folder).toBe(decision==='confirm'?'archive':original);
});

it('pre-reads authorized intent references before first planning while supplying the current company business date and real lease time',async()=>{
 const seen:any[]=[];const complete=vi.fn(async(input:LlmCompletionInput)=>{const text=String(input.messages[0].content),facts=JSON.parse(text.slice(text.indexOf('{"task":')));seen.push(facts);return tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已核对所选资料。'});});
 const f=await fixture(complete),order=f.workspace.state.orders[0],invoice=f.workspace.state.invoices[0],intentRefs=[{kind:'orders',id:order.id},{kind:'invoices',id:invoice.id}];
 const businessAt='2026-10-08T00:18:00.000Z';
 await f.local.database.$transaction(async db=>{
  const state=f.workspace.state;
  await db.mistWorkspace.update({where:{id:f.workspace.id},data:{state:{...state,settings:{...state.settings,businessClock:{mode:'fixed',at:businessAt,timezone:'Asia/Shanghai'}}}}});
 });
 const started=Date.now();
 f.worker.start(3_600_000);const created=(await f.human.post(f.base+'/personal-agent/tasks').send({requestId:randomUUID(),name:'核对两条资料',instructions:'核对所选资料，不修改。',intentRefs}).expect(201)).body.item;
 const before=(await taskRecord((f.repository as any).prisma,f.workspace.id,created.id)).value;expect(before.sources).toEqual([]);expect(before.intentRefs).toEqual(intentRefs);
 await f.drain();expect(complete).toHaveBeenCalledTimes(1);expect(seen[0].task.intentRefs).toEqual(intentRefs);
 expect(seen[0].businessClock).toEqual(platformTaskClock(Date.parse(businessAt)));
 expect(Date.parse(seen[0].clock.utc)).toBeGreaterThanOrEqual(started);
 expect(Date.parse(created.expiresAt)).toBeGreaterThan(started+23*60*60_000);
 const reads=seen[0].history.recent.filter((step:any)=>step.name==='bambook_get');expect(reads.map((step:any)=>[step.arguments.type,step.arguments.id])).toEqual([['order',order.id],['invoice',invoice.id]]);expect(reads.every((step:any)=>step.result.object?.id===step.arguments.id)).toBe(true);
 const after=(await taskRecord((f.repository as any).prisma,f.workspace.id,created.id)).value;expect(after.sources.some(s=>s.path==='orders'&&s.id===order.id)).toBe(true);expect(after.sources.some(s=>s.path==='invoices'&&s.id===invoice.id)).toBe(true);
 await f.worker.stop();
 const project=vi.spyOn(f.repository as any,'accessView');
 expect(await f.current(created.id)).toMatchObject({state:'succeeded',result:'已核对所选资料。',intentRefs});
 expect(project).toHaveBeenCalledTimes(1);
 await f.local.database.$transaction(async db=>{
  const row=await db.mistWorkspace.findUnique({where:{id:f.workspace.id}});
  if(!row)throw new Error('隔离验收工作区不存在');
  await db.mistWorkspace.update({where:{id:row.id},data:{state:{...row.state,orders:row.state.orders.filter((item:any)=>item.id!==order.id)}}});
 });
 const withdrawn=await f.current(created.id);
 expect(withdrawn).toMatchObject({state:'succeeded',instructions:'',result:''});
 expect(withdrawn.trail).toBeUndefined();expect(withdrawn.intentRefs).toBeUndefined();
});
it('does not ask a model to guess when the deterministic intent read failed, and does not manufacture a read proof',async()=>{
 const complete=vi.fn(async()=>tool('bambook_task',{action:'finish',outcome:'succeeded',result:'不应调用'})),f=await fixture(complete),order=f.workspace.state.orders[0];
 f.worker.start(3_600_000);const created=(await f.human.post(f.base+'/personal-agent/tasks').send({requestId:randomUUID(),name:'核对原件',instructions:'核对准确资料。',intentRefs:[{kind:'orders',id:order.id}]}).expect(201)).body.item;
 vi.spyOn(f.repository,'getForAgent').mockRejectedValueOnce(Object.assign(new Error('资料暂不可读'),{status:404}));await f.drain();expect(complete).not.toHaveBeenCalled();expect((await f.current(created.id))).toMatchObject({state:'failed',result:expect.stringContaining('引用')});expect((await taskRecord((f.repository as any).prisma,f.workspace.id,created.id)).value.sources).toEqual([]);
});
it('does not read or call a model after referenced record permission is revoked before execution',async()=>{
 const ceiling:{value:string[]|null}={value:null},complete=vi.fn(async()=>''),f=await fixture(complete,{ceiling}),order=f.workspace.state.orders[0];f.worker.start(3_600_000);
 const created=(await f.human.post(f.base+'/personal-agent/tasks').send({requestId:randomUUID(),name:'核对原件',instructions:'核对所选资料。',intentRefs:[{kind:'orders',id:order.id}]}).expect(201)).body.item;
 const get=vi.spyOn(f.repository,'getForAgent');ceiling.value=['ai:chat'];await f.drain();expect(get).not.toHaveBeenCalled();expect(complete).not.toHaveBeenCalled();expect(await f.current(created.id)).toMatchObject({state:'access_changed',instructions:''});expect((await taskRecord((f.repository as any).prisma,f.workspace.id,created.id)).value.sources).toEqual([]);
 const hidden=await f.current(created.id);await f.human.post(f.base+'/agent-tasks/'+created.id+'/cancel').send({requestId:randomUUID(),version:hidden.version}).expect(200);
});
it('retains owner rejection of an existing proposal after an intent record becomes unreadable',async()=>{
 const ceiling:{value:string[]|null}={value:null};let customer='';const complete=vi.fn(async()=>tool('bambook_execute',{command:{type:'customer.update',payload:{id:customer,patch:{terms:'T/T 30% 预付'}}}})),f=await fixture(complete,{ceiling});customer=f.workspace.state.customers[0].id;f.worker.start(3_600_000);
 const created=(await f.human.post(f.base+'/personal-agent/tasks').send({requestId:randomUUID(),name:'客户条款草案',instructions:'修改客户条款，先交本人确认。',intentRefs:[{kind:'customers',id:customer}]}).expect(201)).body.item;await f.drain();const waiting=await f.current(created.id);expect(waiting.state).toBe('waiting_human');const proposal=waiting.waitingProposalIds[0];expect(proposal).toBeTruthy();
 ceiling.value=['ai:chat'];expect(await f.current(created.id)).toMatchObject({state:'access_changed',instructions:''});await f.command('agent.proposal.reject',{id:proposal});expect((await taskRecord((f.repository as any).prisma,f.workspace.id,created.id)).value.waitingProposalIds).toEqual([]);expect(complete).toHaveBeenCalledTimes(1);
});

it.each(['rejected','confirmed'] as const)('distinguishes an owner refusal from a genuine failed finish (%s)',async decision=>{
 let calls=0,customer='';const complete=vi.fn(async()=>[tool('bambook_get',{type:'customer',id:customer}),tool('bambook_execute',{command:{type:'customer.update',payload:{id:customer,patch:{terms:'T/T 30% 预付'}}}}),tool('bambook_get',{type:'customer',id:customer}),tool('bambook_task',{action:'finish',outcome:'stopped',result:'本人拒绝后已停止，原业务未修改。'}),tool('bambook_task',{action:'finish',outcome:'failed',result:'没有本人拒绝依据，不能报告为按本人决定停止。'})][calls++]);
 const f=await fixture(complete);customer=f.workspace.state.customers[0].id;f.worker.start(3_600_000);const task=await f.create('platform');await f.drain();const waiting=await f.current(task.id);expect(waiting.state).toBe('waiting_human');await f.command('agent.proposal.'+(decision==='rejected'?'reject':'confirm'),{id:waiting.waitingProposalIds[0]});await f.drain();
 const ended=await f.current(task.id);expect(ended.state).toBe(decision==='rejected'?'cancelled':'failed');expect(ended.stopReason).toBe(decision==='rejected'?'owner_declined':undefined);const notices=(await f.human.get(f.base+'/agent-task-notices').expect(200)).body.items;expect(notices.find((n:any)=>n.taskId===task.id)?.title).toBe(decision==='rejected'?'Agent已按本人决定停止':'Agent执行失败');
});

it('requires a fresh business read before reporting an owner-declined stop',async()=>{
 let calls=0,customer='';const complete=vi.fn(async()=>[tool('bambook_get',{type:'customer',id:customer}),tool('bambook_execute',{command:{type:'customer.update',payload:{id:customer,patch:{terms:'T/T 30% 预付'}}}}),tool('bambook_task',{action:'finish',outcome:'stopped',result:'本人拒绝，停止。'}),tool('bambook_get',{type:'customer',id:customer}),tool('bambook_task',{action:'finish',outcome:'stopped',result:'已读回原客户，按本人拒绝停止，未修改业务。'})][calls++]);
 const f=await fixture(complete);customer=f.workspace.state.customers[0].id;f.worker.start(3_600_000);const task=await f.create('platform');await f.drain();const before=(await f.human.get(f.base).expect(200)).body.workspace.state.customers.find((c:any)=>c.id===customer);await f.command('agent.proposal.reject',{id:(await f.current(task.id)).waitingProposalIds[0]});await f.drain();expect(await f.current(task.id)).toMatchObject({state:'cancelled',stopReason:'owner_declined'});expect(complete).toHaveBeenCalledTimes(5);expect((await f.human.get(f.base).expect(200)).body.workspace.state.customers.find((c:any)=>c.id===customer)).toEqual(before);
});
it('provides a real offset-qualified business clock across a UTC month boundary without changing the instant',()=>{
 const now=Date.parse('2026-10-31T16:00:00Z'),clock=platformTaskClock(now);expect(clock).toEqual({now:'2026-11-01T00:00:00.000+08:00',utc:'2026-10-31T16:00:00.000Z',timeZone:'Asia/Shanghai'});expect(Date.parse(clock.now)).toBe(now);expect(Date.parse(clock.utc)).toBe(now);
});
it.each([true,false])('supplies the company business date separately from real task time (fixed=%s)',async fixed=>{
 let customer='',calls=0;const complete=vi.fn(async(_input:LlmCompletionInput)=>calls++===0?tool('bambook_get',{type:'customer',id:customer}):tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已核对客户资料。'})),f=await fixture(complete);customer=f.workspace.state.customers[0].id;
 const businessAt='2026-10-08T00:18:00.000Z';
 if(fixed)await f.local.database.$transaction(async db=>{await db.mistWorkspace.update({where:{id:f.workspace.id},data:{state:{...f.workspace.state,settings:{...f.workspace.state.settings,businessClock:{mode:'fixed',at:businessAt,timezone:'Asia/Shanghai'}}}}});});
 const started=Date.now();f.worker.start(3_600_000);const task=await f.create('platform');await f.drain();
 const message=String(complete.mock.calls[0][0].messages[0].content),facts=JSON.parse(message.slice(message.indexOf('{"task":')));
 expect(Date.parse(facts.clock.utc)).toBeGreaterThanOrEqual(started);expect(Date.parse(task.expiresAt)).toBeGreaterThan(started+23*60*60_000);
 if(fixed){expect(facts.businessClock.now).toBe('2026-10-08T08:18:00.000+08:00');expect(facts.businessClock.utc).toBe(businessAt);}else expect(Math.abs(Date.parse(facts.businessClock.utc)-Date.parse(facts.clock.utc))).toBeLessThan(1000);
 expect(await f.current(task.id)).toMatchObject({state:'succeeded'});
});
async function usedBudget(f:Awaited<ReturnType<typeof fixture>>,id:string,milliseconds:number){
 await f.local.database.$transaction(async db=>{const{row,value:c}=await taskRecord(db,f.workspace.id,id);await db.mistCommandReceipt.updateMany({where:{id:row.id},data:{result:{revision:0,__agentTask:{...c,version:c.version+1,runtimeUsedMs:milliseconds}}}});});
}
it('continues queued work behind exhausted runtime records without resetting their budgets or business data',async()=>{
 let count=0,mail='';const complete=vi.fn(async()=>++count===1?tool('bambook_get',{type:'email',id:mail}):tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已只读核对。'})),f=await fixture(complete);mail=f.workspace.state.email.messages[0].id;f.worker.start(3_600_000);
 const first=await f.create('platform'),second=await f.create('platform');await usedBudget(f,first.id,first.runtimeLimitMs);await usedBudget(f,second.id,second.runtimeLimitMs);const later=await f.create('platform'),before=(await f.human.get(f.base).expect(200)).body.workspace;
 await f.drain();expect((await f.current(later.id)).state).toBe('succeeded');expect(complete).toHaveBeenCalledTimes(2);
 for(const task of[first,second]){const c=(await taskRecord(f.local.database,f.workspace.id,task.id)).value;expect(c.runtimeUsedMs).toBe(task.runtimeLimitMs);expect(c.platform!.nextRunAt).toBeGreaterThanOrEqual(c.expiresAt);expect((await f.current(task.id)).state).toBe('budget_exhausted');}
 expect((await f.human.get(f.base).expect(200)).body.workspace).toEqual(before);
});
it('recognizes runtime consumed by an expired lease without spamming limit reminders while advancing the queue',async()=>{
 const clock=Date.now();vi.spyOn(Date,'now').mockReturnValue(clock);let count=0,mail='';const complete=vi.fn(async()=>++count===1?tool('bambook_get',{type:'email',id:mail}):tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已只读核对。'})),f=await fixture(complete,{concurrency:1});mail=f.workspace.state.email.messages[0].id;f.worker.start(3_600_000);
 const old=await f.create('platform');await usedBudget(f,old.id,old.runtimeLimitMs-1000);const job=(await f.repository.duePlatformTasks())[0];await f.repository.claimPlatformTask(job,'expired-run',f.local.agentDelegation.makeTaskCredential);vi.spyOn(Date,'now').mockReturnValue(clock+1001);
 const later=await f.create('platform'),notice=(await f.human.get(f.base+'/agent-task-notices').expect(200)).body.items.find((n:any)=>n.taskId===old.id);expect(notice).toBeUndefined();
 const before=(await f.human.get(f.base).expect(200)).body.workspace;await f.drain();expect((await f.current(later.id)).state).toBe('succeeded');expect(complete).toHaveBeenCalledTimes(2);expect((await f.current(old.id)).state).toBe('budget_exhausted');expect((await f.current(old.id)).runtimeUsedMs).toBe(old.runtimeLimitMs);expect((await f.human.get(f.base).expect(200)).body.workspace).toEqual(before);
});
it('does not spin or invoke the model when a concurrent metadata change leaves the same spent candidate visible',async()=>{
 const complete=vi.fn(async()=>''),job={workspaceId:randomUUID(),taskId:randomUUID(),ownerId:'owner',version:1,exhausted:true},due=vi.fn(async()=>[job]),defer=vi.fn(async()=>{});
 const {MistPlatformTaskWorker}=await import('./platformTaskWorker');const worker=new MistPlatformTaskWorker({duePlatformTasks:due,duePlatformTaskConditions:async()=>[],deferPlatformTaskJob:defer}as unknown as MistRepository,{complete,makeCredential:()=>'',tickMs:3_600_000});workers.push(worker);worker.start(3_600_000);await worker.tick();await worker.settled();expect(due.mock.calls.length).toBeLessThanOrEqual(2);expect(defer).toHaveBeenCalledTimes(1);expect(complete).not.toHaveBeenCalled();
});
it('starts other owners before a second task from someone who already has work running',async()=>{
 const job=(owner:string,n:number)=>({workspaceId:'w',taskId:owner+n,ownerId:owner,version:1});
 const queue=[job('a',1),job('a',2),job('a',3),job('b',1),job('c',1)],due=vi.fn(async(_now:number,take:number)=>queue.slice(0,take));
 const {MistPlatformTaskWorker}=await import('./platformTaskWorker');const worker=new MistPlatformTaskWorker({duePlatformTasks:due,duePlatformTaskConditions:async()=>[],deferPlatformTaskJob:async()=>{}}as unknown as MistRepository,{complete:async()=>'',makeCredential:()=>'',tickMs:3_600_000,concurrency:2});workers.push(worker);
 const started:string[]=[],release:Array<()=>void>=[];vi.spyOn(worker as any,'perform').mockImplementation((j:any)=>{started.push(j.taskId);return new Promise<void>(r=>release.push(r));});
 worker.start(3_600_000);await worker.tick();expect(started).toEqual(['a1','b1']);
 release.splice(1,1)[0]();await new Promise(r=>setTimeout(r,0));queue.splice(0,1);queue.splice(2,1);await worker.tick();expect(started).toEqual(['a1','b1','c1']);
 release.forEach(r=>r());
});
it('releases timed waits for other work, wakes on the same budget and requires fresh business facts before completion',async()=>{
 let count=0,mail='';const replies=()=>[tool('bambook_get',{type:'email',id:mail}),tool('bambook_task',{action:'wait',delaySeconds:60,summary:'到约定时间重新核对。'}),tool('bambook_get',{type:'email',id:mail}),tool('bambook_task',{action:'finish',outcome:'succeeded',result:'其他任务已核对。'}),tool('bambook_task',{action:'status'}),tool('bambook_task',{action:'finish',outcome:'succeeded',result:'旧上下文不能直接结束。'}),tool('bambook_get',{type:'email',id:mail}),tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已按当前原件核对。'})];const complete=vi.fn(async()=>replies()[count++]);
 const f=await fixture(complete,{concurrency:1});mail=f.workspace.state.email.messages[0].id;const clock=Date.now(),now=vi.spyOn(Date,'now').mockReturnValue(clock);f.worker.start(3_600_000);const first=await f.create('platform');await f.drain();const waiting=await f.current(first.id);expect(waiting.state).toBe('waiting_time');expect(complete).toHaveBeenCalledTimes(2);const before=(await f.human.get(f.base).expect(200)).body.workspace;
 const second=await f.create('platform');await f.drain();expect((await f.current(second.id)).state).toBe('succeeded');expect((await f.current(first.id)).state).toBe('waiting_time');now.mockReturnValue(clock+59999);await f.drain();expect(complete).toHaveBeenCalledTimes(4);now.mockReturnValue(clock+60001);await f.drain();expect((await f.current(first.id)).state).toBe('succeeded');expect(complete).toHaveBeenCalledTimes(8);const recovered=(await taskRecord(f.local.database,f.workspace.id,first.id)).value;expect(recovered.platform!.steps[2].result).toMatchObject({error:true,message:expect.stringContaining('任务状态不算回源读取')});expect((await f.current(first.id)).runtimeUsedMs).toBe(waiting.runtimeUsedMs);expect((await f.human.get(f.base).expect(200)).body.workspace).toEqual(before);
});
it('does not take over external tasks and does not promise unavailable platform execution',async()=>{
 const complete=vi.fn(async()=>tool('bambook_task',{action:'finish',outcome:'succeeded',result:'核对结束。'})),f=await fixture(complete);
 await f.human.post(f.base+'/agent-tasks').send({requestId:randomUUID(),identityId:f.id,name:'平台任务',instructions:'核对资料。',executor:'platform'}).expect(503);
 const external=await f.create();f.worker.start(3_600_000);expect((await f.human.get(f.base+'/agent-task-capabilities').expect(200)).body.platformAvailable).toBe(true);await f.drain();expect(complete).not.toHaveBeenCalled();expect((await f.current(external.id)).state).toBe('queued');
});
it('checks unchanged conditions without spending a model slot, then rereads the exact changed original before reporting',async()=>{
 let count=0,mail='',other='';const replies=()=>[
  tool('bambook_get',{type:'email',id:mail}),tool('bambook_task',{action:'wait',delaySeconds:120,condition:{type:'email',id:mail},summary:'等待原邮件变化。'}),
  tool('bambook_get',{type:'email',id:other}),tool('bambook_task',{action:'finish',outcome:'succeeded',result:'其他任务已核对。'}),
  tool('bambook_task',{action:'status'}),tool('bambook_get',{type:'email',id:other}),tool('bambook_task',{action:'finish',outcome:'succeeded',result:'另一封邮件不能代替原件。'}),
  tool('bambook_get',{type:'email',id:mail}),tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已重读变化后的原邮件。'})];
 const complete=vi.fn(async()=>replies()[count++]),f=await fixture(complete,{concurrency:1});mail=f.workspace.state.email.messages[0].id;other=f.workspace.state.email.messages[1].id;const starred=f.workspace.state.email.messages[0].starred,clock=Date.now(),now=vi.spyOn(Date,'now').mockReturnValue(clock);f.worker.start(3_600_000);
 const watched=await f.create('platform');await f.drain();const waiting=await f.current(watched.id);expect(waiting.state).toBe('waiting_condition');expect(complete).toHaveBeenCalledTimes(2);
 now.mockReturnValue(clock+30001);const later=await f.create('platform');await f.drain();expect(complete).toHaveBeenCalledTimes(4);expect((await f.current(later.id)).state).toBe('succeeded');expect((await f.current(watched.id)).state).toBe('waiting_condition');
 now.mockReturnValue(clock+59000);await f.command('email.flag',{id:mail,flag:'starred',value:!starred});const business=(await f.human.get(f.base).expect(200)).body.workspace;now.mockReturnValue(clock+60002);
 await f.drain();expect(complete).toHaveBeenCalledTimes(9);const ended=await f.current(watched.id);expect(ended).toMatchObject({state:'succeeded',requiredRead:null,runtimeUsedMs:waiting.runtimeUsedMs,expiresAt:waiting.expiresAt});
 const record=(await taskRecord(f.local.database,f.workspace.id,watched.id)).value;expect(record.platform!.steps[2].result).toMatchObject({error:true});expect(record.platform!.steps[4].result).toMatchObject({error:true});expect((record.platform!.steps[5].result as any).object.data.starred).toBe(!starred);expect((await f.human.get(f.base).expect(200)).body.workspace).toEqual(business);
});
it('does not inspect or resume a waiting condition under lost scope or a revoked original service credential',async()=>{
 let mail='',calls=0;const ceiling:{value:string[]|null}={value:null},complete=vi.fn(async()=>++calls===1?tool('bambook_get',{type:'email',id:mail}):tool('bambook_task',{action:'wait',delaySeconds:600,condition:{type:'email',id:mail},summary:'等待原邮件变化。'}));
 const f=await fixture(complete,{ceiling});mail=f.workspace.state.email.messages[0].id;const clock=Date.now(),now=vi.spyOn(Date,'now').mockReturnValue(clock);f.worker.start(3_600_000);const task=await f.create('platform');await f.drain();expect(complete).toHaveBeenCalledTimes(2);
 ceiling.value=['ai:chat'];now.mockReturnValue(clock+30001);await f.drain();const hidden=await f.current(task.id);expect(hidden).toMatchObject({state:'access_changed',instructions:'',waitingFor:null,requiredRead:null});expect(complete).toHaveBeenCalledTimes(2);
 ceiling.value=null;await f.human.post(f.base+'/agent-identities/'+f.id+'/revoke').send({requestId:randomUUID()}).expect(200);now.mockReturnValue(clock+340000);await f.drain();expect(complete).toHaveBeenCalledTimes(2);const revoked=await f.current(task.id);expect(revoked.state).toBe('access_changed');
 await f.human.post(f.base+'/agent-tasks/'+task.id+'/cancel').send({requestId:randomUUID(),version:revoked.version}).expect(200);expect((await f.current(task.id))).toMatchObject({state:'cancelled',waitingFor:null,resumeAt:null});
});
it('checks a due condition while the only model slot is genuinely busy, without starting another model run',async()=>{
 let mail='',other='',calls=0,release!:(value:string)=>void;const held=new Promise<string>(resolve=>{release=resolve;});
 const complete=vi.fn(async()=>{calls++;if(calls===1||calls===5)return tool('bambook_get',{type:'email',id:mail});if(calls===2)return tool('bambook_task',{action:'wait',delaySeconds:120,condition:{type:'email',id:mail},summary:'等待原邮件变化。'});if(calls===3)return tool('bambook_get',{type:'email',id:other});if(calls===4)return held;return tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已重读原件。'});});
 const f=await fixture(complete,{concurrency:1});mail=f.workspace.state.email.messages[0].id;other=f.workspace.state.email.messages[1].id;const starred=f.workspace.state.email.messages[0].starred,clock=Date.now(),now=vi.spyOn(Date,'now').mockReturnValue(clock);f.worker.start(3_600_000);
 const watched=await f.create('platform');await f.drain();const busy=await f.create('platform');await f.worker.tick();await vi.waitFor(()=>expect(complete).toHaveBeenCalledTimes(4));expect((await taskRecord(f.local.database,f.workspace.id,busy.id)).value.state).toBe('running');
 await f.command('email.flag',{id:mail,flag:'starred',value:!starred});now.mockReturnValue(clock+30001);await f.worker.tick();
 // Read the registry directly: a GET/detail refresh must not be what wakes this test task.
 expect((await taskRecord(f.local.database,f.workspace.id,watched.id)).value).toMatchObject({state:'queued',wakeReason:'changed',requiredRead:{type:'email',id:mail}});expect(complete).toHaveBeenCalledTimes(4);
 release(tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已核对另一原件。'}));await f.worker.settled();await f.drain();expect((await f.current(watched.id)).state).toBe('succeeded');expect(complete).toHaveBeenCalledTimes(6);
});
it('keyset-scans later due conditions even when the oldest registration is already due again',async()=>{
 let mail='',calls=0;const complete=vi.fn(async()=>++calls%2?tool('bambook_get',{type:'email',id:mail}):tool('bambook_task',{action:'wait',delaySeconds:600,condition:{type:'email',id:mail},summary:'等待原邮件变化。'})),f=await fixture(complete);mail=f.workspace.state.email.messages[0].id;
 const clock=Date.now();vi.spyOn(Date,'now').mockReturnValue(clock);f.worker.start(3_600_000);for(let i=0;i<3;i++){await f.create('platform');await f.drain();}
 const first=(await f.repository.duePlatformTaskConditions(clock+30001,1))[0];expect(first.scanCursor).toBeTruthy();
 expect((await f.repository.duePlatformTaskConditions(clock+90001,1))[0].taskId).toBe(first.taskId);
 const second=(await f.repository.duePlatformTaskConditions(clock+90001,1,first.scanCursor))[0],third=(await f.repository.duePlatformTaskConditions(clock+90001,1,second.scanCursor))[0];expect(new Set([first.taskId,second.taskId,third.taskId]).size).toBe(3);expect(await f.repository.duePlatformTaskConditions(clock+90001,1,third.scanCursor)).toEqual([]);
});
it('runs actual typed MCP tools, durably asks the owner, preserves pause and waits for a separate business approval',async()=>{
 let index=0,mail='';const complete=vi.fn(async()=>[
  tool('bambook_get',{type:'email',id:mail}),tool('bambook_task',{action:'question',question:'请提供准确交期及书面依据。'}),
  tool('bambook_get',{type:'email',id:mail}),tool('bambook_execute',{command:{type:'email.move',payload:{id:mail,folder:'archive'}}}),tool('bambook_get',{type:'email',id:mail}),tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已在本人确认后核对归档；未发信或办理资金。'})
 ][index++]);
 const f=await fixture(complete);mail=f.workspace.state.email.messages[0].id;f.worker.start(3_600_000);const task=await f.create('platform');expect(await f.repository.duePlatformTasks()).toHaveLength(1);
 await f.human.post(f.base+'/agent-tasks/'+task.id+'/issue').send({requestId:randomUUID(),version:task.version}).expect(403);
 await request(f.app).post(f.base+'/agent-tasks/'+task.id+'/claim').set(SERVICE_KEY_HEADER,f.key).send({requestId:randomUUID(),workerId:'external'}).expect(403);
 await f.drain();let state=await f.current(task.id);expect(state).toMatchObject({state:'waiting_human',executor:'platform'});expect(state.questions).toHaveLength(1);expect(complete).toHaveBeenCalledTimes(2);
 const paused=(await f.human.post(f.base+'/agent-tasks/'+task.id+'/pause').send({requestId:randomUUID(),version:state.version}).expect(200)).body.item;
 state=(await f.human.post(f.base+'/agent-tasks/'+task.id+'/answer').send({requestId:randomUUID(),version:paused.version,questionId:state.questions[0].id,answer:'请先核对归档，移动仍交本人确认。'}).expect(200)).body.item;expect(state.state).toBe('paused');await f.drain();expect(complete).toHaveBeenCalledTimes(2);
 await f.human.post(f.base+'/agent-tasks/'+task.id+'/resume').send({requestId:randomUUID(),version:state.version}).expect(200);await f.drain();state=await f.current(task.id);expect(state.state).toBe('waiting_human');expect(state.waitingProposalIds).toHaveLength(1);
 expect((await f.human.get(f.base).expect(200)).body.workspace.state.email.messages.find((m:any)=>m.id===mail).folder).not.toBe('archive');
 await f.command('agent.proposal.confirm',{id:state.waitingProposalIds[0]});await f.drain();state=await f.current(task.id);expect(state.state).toBe('succeeded');expect(complete).toHaveBeenCalledTimes(6);
 const content=JSON.stringify(complete.mock.calls);expect(content).not.toContain(f.key);expect(content).not.toMatch(/bma1_|bmc1_|bmt1_|grantHash|credentialVersion/);expect(JSON.stringify(state)).not.toContain('platform_');
 const records=await f.local.database.mistCommandReceipt.findMany({where:{workspaceId:f.workspace.id}}),stored=records.find((r:any)=>r.result?.__agentTask?.id===task.id)!.result.__agentTask;expect(stored.platform.steps).toHaveLength(6);expect(stored.platform.steps.every((s:any)=>s.result!==undefined)).toBe(true);
});
it('replays the frozen write after its receipt was committed but progress acknowledgment failed',async()=>{
 let index=0,mail='';const complete=vi.fn(async()=>[tool('bambook_get',{type:'email',id:mail}),tool('bambook_execute',{command:{type:'email.flag',payload:{id:mail,flag:'starred',value:true}}}),tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已核对星标。'})][index++]);
 const f=await fixture(complete);mail=f.workspace.state.email.messages[0].id;f.worker.start(3_600_000);const task=await f.create('platform'),ack=f.repository.acknowledgePlatformTaskStep.bind(f.repository);let failed=false;
 vi.spyOn(f.repository,'acknowledgePlatformTaskStep').mockImplementation(async(actor,id,result:any)=>{if(result.receipt&&!failed){failed=true;throw Error('simulated acknowledgment interruption');}return ack(actor,id,result);});
 await f.drain();let records=await f.local.database.mistCommandReceipt.findMany({where:{workspaceId:f.workspace.id}}),stored=records.find((r:any)=>r.result?.__agentTask?.id===task.id)!.result.__agentTask;expect(stored.platform.steps.at(-1).result).toBeUndefined();expect(complete).toHaveBeenCalledTimes(2);
 await f.worker.stop();const restarted=createMistLocalRuntime({directory}),app2=createMistServer(undefined,{local:restarted,agentTasks:{complete,tickMs:3_600_000}}),worker2=app2.locals.platformTaskWorker as MistPlatformTaskWorker;workers.push(worker2);worker2.start(3_600_000);
 const clock=Date.now()+2000;vi.spyOn(Date,'now').mockReturnValue(clock);await worker2.tick();await worker2.settled();expect((await f.current(task.id)).state).toBe('succeeded');expect(complete).toHaveBeenCalledTimes(3);
 records=await f.local.database.mistCommandReceipt.findMany({where:{workspaceId:f.workspace.id}});expect(records.filter((r:any)=>r.requestId==='mcp-'+stored.platform.steps.at(-1).id)).toHaveLength(1);stored=records.find((r:any)=>r.result?.__agentTask?.id===task.id)!.result.__agentTask;expect(stored.stepsUsed).toBe(2);expect(stored.platform.steps[1].result.replayed).toBe(true);
});
it('ignores late model output after human stop, even when the model ignores its abort signal',async()=>{
 let resolve!:(text:string)=>void;const complete=vi.fn(()=>new Promise<string>(done=>{resolve=done;})),f=await fixture(complete);f.worker.start(3_600_000);const task=await f.create('platform');
 const before=(await f.human.get(f.base).expect(200)).body.workspace.state,job=(await f.repository.duePlatformTasks())[0];await f.worker.tick();await vi.waitFor(()=>expect(complete).toHaveBeenCalledTimes(1));await expect(f.repository.claimPlatformTask(job,'another-worker',f.local.agentDelegation.makeTaskCredential)).rejects.toMatchObject({code:'AGENT_TASK_BUSY'});
 const current=await f.current(task.id);await f.human.post(f.base+'/agent-tasks/'+task.id+'/cancel').send({requestId:randomUUID(),version:current.version}).expect(200);const stopped=(await f.human.get(f.base).expect(200)).body.workspace.state;await f.worker.stop();resolve(tool('bambook_execute',{command:{type:'email.flag',payload:{id:before.email.messages[0].id,flag:'starred',value:true}}}));await Promise.resolve();
 expect((await f.current(task.id)).state).toBe('cancelled');const after=(await f.human.get(f.base).expect(200)).body.workspace.state;expect(after).toEqual(stopped);expect(after.email).toEqual(before.email);
});
it('does not send a fallback when the user has cancelled between provider attempts', async () => {
 vi.stubEnv('ARK_API_KEY','test-primary');
 vi.stubEnv('BAMBOOK_LLM_BACKUP_URL','https://backup.example/v1');
 vi.stubEnv('BAMBOOK_LLM_BACKUP_KEY','test-backup');
 let releasePrimary!:(response:Response)=>void;
 const primary=new Promise<Response>(resolve=>{releasePrimary=resolve;});
 const fetchMock=vi.fn().mockReturnValueOnce(primary).mockResolvedValue(new Response('{}',{status:503}));
 vi.stubGlobal('fetch',fetchMock);
 try {
  const complete=createLlmCompleter({platformProfile:'agent-task',platformProviders:{chain:()=>[]},subscriptions:{isConnected:()=>false,complete:async()=>''}});
  const f=await fixture(complete,{pulseMs:60_000});f.worker.start(3_600_000);
  const task=await f.create('platform');await f.worker.tick();await vi.waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(1));
  const waiting=await f.current(task.id);
  await f.human.post(f.base+'/agent-tasks/'+task.id+'/cancel').send({requestId:randomUUID(),version:waiting.version}).expect(200);
  releasePrimary(new Response('{}',{status:503}));await f.worker.settled();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(await f.current(task.id)).toMatchObject({state:'cancelled'});
 } finally { releasePrimary(new Response('{}',{status:503}));vi.unstubAllGlobals(); }
});
it('retries a model outage without clearing the task, then uses the saved request language',async()=>{
 let calls=0,mail='';const complete=vi.fn(async(_input:LlmCompletionInput)=>{calls++;if(calls===1)throw Error('model transport unavailable');return calls===2?tool('bambook_get',{type:'email',id:mail}):tool('bambook_task',{action:'finish',outcome:'succeeded',result:'Reviewed the original email; no business changes.'});});
 const f=await fixture(complete);mail=f.workspace.state.email.messages[0].id;f.worker.start(3_600_000);const task=await f.create('platform','en-US');await f.drain();let state=await f.current(task.id);expect(state.state).toBe('queued');expect(state.executionIssue.code).toBe('model_unavailable');await f.drain();expect(complete).toHaveBeenCalledTimes(1);
 vi.spyOn(Date,'now').mockReturnValue(Date.now()+30_000);await f.drain();state=await f.current(task.id);expect(state.state).toBe('succeeded');expect(state.executionIssue).toBeUndefined();expect(state.checkpoint).not.toContain('模型暂不可用');expect(complete.mock.calls[1][0].systemPrompt).toContain('Default response language: English');
 for(const [input] of complete.mock.calls){expect(input.messages[0].content).toMatch(/^Interface language: English \(en-US\)/);expect(input.messages[0].content).toContain('核对当前来信');}
});
it('retries the first full model timeout promptly and resumes the same task from its acknowledged read', async () => {
 const complete = vi.fn<(input:LlmCompletionInput)=>Promise<string>>();
 const f=await fixture(complete,{modelTimeoutMs:45});
 const mail=f.workspace.state.email.messages[0].id;
 complete.mockResolvedValueOnce(tool('bambook_get',{type:'email',id:mail}))
  .mockImplementationOnce(()=>new Promise<string>(()=>{}))
  .mockResolvedValueOnce(tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已核对原来信。'}));
 f.worker.start(3_600_000);
 const task=await f.create('platform');
 let clock=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>clock);
 await f.drain();
 const queued=await f.current(task.id);
 expect(queued).toMatchObject({state:'queued',executionIssue:{code:'model_unavailable'}});
 expect(Date.parse(queued.executionIssue.retryAt)-clock).toBe(5000);
 expect(queued.trail.filter((step:any)=>step.kind==='read'&&step.completed)).toHaveLength(1);
 clock+=4999;await f.drain();expect(complete).toHaveBeenCalledTimes(2);
 clock+=1;await f.drain();
 expect(await f.current(task.id)).toMatchObject({id:task.id,state:'succeeded',result:'已核对原来信。'});
 expect(complete).toHaveBeenCalledTimes(3);
 expect(complete.mock.calls[2][0].messages[0].content).toContain('bambook_get');
});
it('pauses repeated invalid model output and allows explicit owner recovery on the same task',async()=>{
 let valid=false,mail='',read=false;const complete=vi.fn(async()=>!valid?'not a tool decision':!read?(read=true,tool('bambook_get',{type:'email',id:mail})):tool('bambook_task',{action:'finish',outcome:'succeeded',result:'已核对原邮件。'}));
 const f=await fixture(complete);mail=f.workspace.state.email.messages[0].id;f.worker.start(3_600_000);const task=await f.create('platform');let clock=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>clock);
 for(let i=0;i<3;i++){await f.drain();clock+=300_001;}let state=await f.current(task.id);expect(state.state).toBe('paused');expect(state.executionIssue).toEqual({code:'model_response_invalid'});await f.drain();expect(complete).toHaveBeenCalledTimes(6);valid=true;
 const resumed=await f.human.post(f.base+'/agent-tasks/'+task.id+'/resume').send({requestId:randomUUID(),version:state.version}).expect(200);expect(resumed.body.item).toMatchObject({state:'queued',checkpoint:''});await f.drain();expect((await f.current(task.id)).state).toBe('succeeded');
});
it('rechecks authority before saving a late model decision and retains owner cleanup after AI loss',async()=>{
 const ceiling:{value:string[]|null}={value:null};let resolve!:(text:string)=>void;const complete=vi.fn(()=>new Promise<string>(done=>{resolve=done;})),f=await fixture(complete,{ceiling});f.worker.start(3_600_000);const task=await f.create('platform'),before=f.workspace.state.email;
 await f.worker.tick();await vi.waitFor(()=>expect(complete).toHaveBeenCalledTimes(1));ceiling.value=[];resolve(tool('bambook_execute',{command:{type:'email.flag',payload:{id:before.messages[0].id,flag:'starred',value:true}}}));await f.worker.settled();const masked=await f.current(task.id);expect(masked).toMatchObject({state:'access_changed',instructions:'',questions:[]});
 await f.human.post(f.base+'/agent-tasks/'+task.id+'/cancel').send({requestId:randomUUID(),version:masked.version}).expect(200);ceiling.value=null;expect((await f.human.get(f.base).expect(200)).body.workspace.state.email).toEqual(before);
});
it('avoids full workspace preparedView projection during planning and tool gates',async()=>{
 let turn=0;
 const f=await fixture(async()=>++turn===1
  ?tool('bambook_task',{action:'checkpoint',summary:'已核对任务。'})
  :tool('bambook_task',{action:'finish',outcome:'succeeded',result:'核对结束。'}));
 f.worker.start(3_600_000);
 const task=await f.create('platform');
 const prepared=vi.spyOn(f.repository as any,'preparedView');
 await f.drain();
 expect(turn).toBe(2);
 expect(prepared).toHaveBeenCalledTimes(0);
 expect(await f.current(task.id)).toMatchObject({state:'succeeded',result:'核对结束。'});
});
it('rechecks live source access after persisting a tool plan and leaves the tool unexecuted on revocation',async()=>{
 const ceiling:{value:string[]|null}={value:null};
 const f=await fixture(async()=>tool('bambook_task',{action:'finish',outcome:'succeeded',result:'不应提交。'}),{ceiling});
 f.worker.start(3_600_000);
 const task=(await f.human.post(f.base+'/personal-agent/tasks').send({
  requestId:randomUUID(),name:'核对原订单',instructions:'核对订单。',intentRefs:[{kind:'orders',id:f.workspace.state.orders[0].id}],
 }).expect(201)).body.item;
 const save=f.repository.savePlatformTaskPlan.bind(f.repository);
 vi.spyOn(f.repository,'savePlatformTaskPlan').mockImplementation(async(actor,plan)=>{
  const step=await save(actor,plan);
  if(plan.name==='bambook_task'&&plan.arguments.action==='finish')ceiling.value=['ai:chat'];
  return step;
 });
 const runtime=vi.spyOn(f.repository,'agentTaskRuntime');
 await f.drain();
 expect(runtime).not.toHaveBeenCalled();
 expect(await f.current(task.id)).toMatchObject({state:'access_changed',result:''});
 const persisted=(await taskRecord(f.local.database,f.workspace.id,task.id)).value;
 expect(persisted.platform?.steps.at(-1)).toMatchObject({plan:{name:'bambook_task',arguments:{action:'finish'}}});
 expect(persisted.platform?.steps.at(-1)?.result).toBeUndefined();
});
it('retains read-only service ceilings when the platform model asks to write',async()=>{
 let index=0,mail='';const complete=vi.fn(async()=>[tool('bambook_execute',{command:{type:'email.flag',payload:{id:mail,flag:'starred',value:true}}}),tool('bambook_get',{type:'email',id:mail}),tool('bambook_task',{action:'finish',outcome:'succeeded',result:'只读权限，未修改邮件。'})][index++]);
 const f=await fixture(complete,{mode:'read'});mail=f.workspace.state.email.messages[0].id;f.worker.start(3_600_000);const task=await f.create('platform');await f.drain();expect((await f.current(task.id)).state).toBe('succeeded');expect((await f.human.get(f.base).expect(200)).body.workspace.state.email).toEqual(f.workspace.state.email);
});
it('turns a business command the model executes into an owner proposal, waits for confirmation and then continues',async()=>{
 // customer.update 属中风险：平台执行器经 bambook_execute 只能得到 awaiting_confirmation 提议，本人确认后任务继续，不能直接改客户。
 let index=0,customer='';const complete=vi.fn(async()=>[
  tool('bambook_get',{type:'customer',id:customer}),tool('bambook_execute',{command:{type:'customer.update',payload:{id:customer,patch:{terms:'T/T 30% 预付'}}}}),tool('bambook_get',{type:'customer',id:customer}),tool('bambook_task',{action:'finish',outcome:'succeeded',result:'本人确认后已核对付款条件。'})
 ][index++]);
 const f=await fixture(complete);customer=f.workspace.state.customers[0].id;const original=f.workspace.state.customers[0].terms;f.worker.start(3_600_000);const task=await f.create('platform');
 await f.drain();let state=await f.current(task.id);expect(state.state).toBe('waiting_human');expect(state.waitingProposalIds).toHaveLength(1);expect(complete).toHaveBeenCalledTimes(2);
 const ws=(await f.human.get(f.base).expect(200)).body.workspace.state;expect(ws.customers.find((c:any)=>c.id===customer).terms).toBe(original);
 expect(ws.agentProposals.find((p:any)=>p.id===state.waitingProposalIds[0])).toMatchObject({state:'pending',taskId:task.id,command:{type:'customer.update'}});
 const proposalId=state.waitingProposalIds[0];
 const current=(await f.human.get(f.base).expect(200)).body.workspace;
 const confirmation={requestId:randomUUID(),expectedRevision:current.revision,command:{type:'agent.proposal.confirm',payload:{id:proposalId}}};
 const send=(body:typeof confirmation)=>f.human.post(f.base+'/commands').send(body);
 const confirmed=await send(confirmation).expect(200);
 await f.drain();state=await f.current(task.id);expect(state.state).toBe('succeeded');expect(complete).toHaveBeenCalledTimes(4);
 const written=(await f.human.get(f.base).expect(200)).body.workspace;
 expect(written.state.customers.find((c:any)=>c.id===customer).terms).toBe('T/T 30% 预付');
 const replay=await send(confirmation).expect(200);
 expect(replay.body).toMatchObject({replayed:true,receipt:confirmed.body.receipt,workspace:{revision:written.revision}});
 await send({...confirmation,expectedRevision:written.revision}).expect(409);
 await send({...confirmation,requestId:randomUUID(),expectedRevision:written.revision}).expect(404);
 const final=(await f.human.get(f.base).expect(200)).body.workspace;
 expect(final.revision).toBe(written.revision);
 expect(final.state.customers).toEqual(written.state.customers);
});
it.each([false,true])('keeps a valid development draft proposal visible across reads and rejects stale source (changed: %s)',async changed=>{
 let calls=0,draft='';const values={name:'大衣',customer:'Cedar & Crown',style:'',season:'',category:'',kind:'new',fabric:'',color:'',target:'',sizeBase:'',goal:'',factories:[],due:'',collaborators:[],sampleQuantity:1};
 const complete=vi.fn(async()=>++calls===1||calls===3?tool('bambook_get',{type:'development_draft',id:draft}):calls===2?tool('bambook_execute',{command:{type:'development.saveDraft',payload:{draftId:draft,values:{...values,style:'NW-31'},fileIds:[]}}}):tool('bambook_task',{action:'finish',outcome:'succeeded',result:'草稿已核对。'}));
 const ceiling:{value:string[]|null}={value:null};const f=await fixture(complete,{ceiling});draft=(await f.command('development.saveDraft',{values,fileIds:[]})).body.receipt.result.draftId;f.worker.start(3_600_000);const task=await f.create('platform');await f.drain();expect((await f.current(task.id)).state).toBe('waiting_human');
 const direct=(await f.human.get(f.base).expect(200)).body.workspace,proposal=direct.state.agentProposals.find((p:any)=>p.taskId===task.id);expect(proposal.unavailable).not.toBe(true);
 for(const ws of [(await f.human.get('/api/mist/workspaces/default').expect(200)).body.workspace,...(await f.human.get('/api/mist/workspaces').expect(200)).body.workspaces]){
  if(ws.id===f.workspace.id)expect(ws.state.agentProposals.find((p:any)=>p.id===proposal.id)).toMatchObject({command:{type:'development.saveDraft'}});
 }
 ceiling.value=['ai:chat','products:read','products:write'];const hidden=(await f.human.get('/api/mist/workspaces/default').expect(200)).body.workspace.state.agentProposals.find((p:any)=>p.id===proposal.id);expect(hidden).toMatchObject({unavailable:true,command:{type:'unavailable',payload:{}}});ceiling.value=null;
 expect(direct.state.drafts.find((d:any)=>d.id===draft).values.style).toBe('');if(changed){
  await f.command('development.saveDraft',{draftId:draft,values:{...values,style:'HUMAN-EDIT'},fileIds:[]});const before=(await f.human.get(f.base).expect(200)).body.workspace;
  const rejected=await f.human.post(f.base+'/commands').send({requestId:randomUUID(),expectedRevision:before.revision,command:{type:'agent.proposal.confirm',payload:{id:proposal.id}}});expect(rejected.status).toBe(409);
  const after=(await f.human.get(f.base).expect(200)).body.workspace;expect(after.state.drafts.find((d:any)=>d.id===draft).values.style).toBe('HUMAN-EDIT');expect(after.revision).toBe(before.revision);return;
 }
 await f.command('agent.proposal.confirm',{id:proposal.id});await f.drain();const after=(await f.human.get(f.base).expect(200)).body.workspace;expect(after.state.drafts.find((d:any)=>d.id===draft).values.style).toBe('NW-31');expect(after.state.drafts).toHaveLength(direct.state.drafts.length);expect(after.state.devs).toHaveLength(direct.state.devs.length);
});

function pdf(text:string, pageCount=1){
 const font=3+2*pageCount;
 const objects=['<</Type/Catalog/Pages 2 0 R>>',`<</Type/Pages/Kids[${Array.from({length:pageCount},(_,i)=>`${3+2*i} 0 R`).join(' ')}]/Count ${pageCount}>>`];
 for(let page=1;page<=pageCount;page++){
   const stream=`BT /F1 12 Tf 10 50 Td (${page===pageCount?text:`Page ${page}: general terms`}) Tj ET`;
   objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents ${2+2*page} 0 R/Resources<</Font<</F1 ${font} 0 R>>>>>>`, `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`);
 }
 objects.push('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>');
 let out='%PDF-1.4\n';const offsets:number[]=[];objects.forEach((o,i)=>{offsets.push(out.length);out+=`${i+1} 0 obj\n${o}\nendobj\n`;});
 const xref=out.length;out+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n${offsets.map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<</Size ${objects.length+1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
 return Buffer.from(out);
}

it('reads one short PDF tail before asking the model to prepare the report', async () => {
 const complete = vi.fn(async (_input: LlmCompletionInput) =>
   tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已整理附件核对报告' }));
 const f = await fixture(complete);
 f.worker.start(3_600_000);
 const task = (await f.human.post(f.base + '/personal-agent/tasks')
   .field('task', JSON.stringify({requestId:randomUUID(),name:'核对附件',instructions:'核对 PDF 和最后一页。'}))
   .attach('attachments', pdf('PDF-TAIL-CONTROL-23', 23), 'delivery.pdf').expect(201)).body.item;
 await f.drain();
 expect(complete).toHaveBeenCalledTimes(1);
 const input = complete.mock.calls[0][0].messages[0].content as string;
 const facts = JSON.parse(input.slice(input.indexOf('{')));
 const reads = facts.history.recent.filter((step: {name:string}) => step.name === 'bambook_file_text');
 expect(reads).toEqual([
   expect.objectContaining({result:expect.objectContaining({range:expect.objectContaining({pageFrom:1,pageTo:20}),hasMore:true})}),
   expect.objectContaining({result:expect.objectContaining({range:expect.objectContaining({pageFrom:21,pageTo:23}),hasMore:false,text:expect.stringContaining('PDF-TAIL-CONTROL-23')})}),
 ]);
 expect(reads[1].result.sourceHash).toBe(reads[0].result.sourceHash);
 expect(await f.current(task.id)).toMatchObject({state:'succeeded',result:'已整理附件核对报告'});
});

it('researches a PDF, workbook and image together with a selected order, keeping all uploaded files task-private',async()=>{
 let readTask: (()=>Promise<any>) | undefined;
 let turns=0;
 const complete=vi.fn(async(model:LlmCompletionInput)=>{
   expect(readTask).toBeDefined();
   const current=await readTask!();
   expect(current).toMatchObject({state:'running',executionStage:'model'});
   expect(Number.isFinite(Date.parse(current.executionStageSince))).toBe(true);
   if(turns===0)expect(current.trail.filter((step:any)=>step.kind==='read'&&step.completed)).toHaveLength(3);
   await new Promise(resolve=>setTimeout(resolve,55));
   expect((await readTask!()).executionStageSince).toBe(current.executionStageSince);
   const input=model.messages[0].content;
   expect(typeof input).toBe('string');
   const facts=JSON.parse((input as string).slice((input as string).indexOf('{')));
   expect(facts.task.attachments.map(({id, name}: {id:string;name:string})=>[id,name])).toEqual([
     ['attachment_1','delivery.pdf'],['attachment_2','quantities.xlsx'],['attachment_3','sample.png'],
   ]);
   for(const {id} of current.attachments)expect(input).not.toContain(id);
   const reads=facts.history.recent.filter((step:{name:string})=>step.name==='bambook_file_text');
   expect(reads[0]).toMatchObject({arguments:{fileId:'attachment_1'},result:{file:{id:'attachment_1'},nextCursor:'next'}});
   expect(reads[1]).toMatchObject({arguments:{fileId:'attachment_2'},result:{file:{id:'attachment_2'},hasMore:false}});
   expect(input).toContain('XLSX-QUANTITY-318');
   expect(input).toContain('bambook_get');
   expect(input).toContain('"imageSources":["sample.png"]');
   expect(model.systemPrompt).toContain('bambook_file_text 不提取图片文字');
   expect(model.images).toEqual([{name:'sample.png',url:expect.stringMatching(/^data:image\/jpeg;base64,/)}]);
   turns++;
   if(turns===1){
     expect(input).not.toContain('PDF-DELIVERY-925');
     return tool('bambook_file_text',{fileId:'attachment_99',cursor:'next'});
   }
   if(turns===2){
     expect(reads[2]).toMatchObject({arguments:{fileId:'attachment_99'},result:{error:true,message:expect.stringContaining('附件编号')}});
     return tool('bambook_file_text',{fileId:'attachment_1',cursor:'next'});
   }
   expect(reads[3]).toMatchObject({arguments:{fileId:'attachment_1',cursor:'next'},result:{file:{id:'attachment_1'},range:{pageFrom:21,pageTo:25},hasMore:false}});
   expect(input).toContain('PDF-DELIVERY-925');
   return JSON.stringify({name:'bambook_task',arguments:{action:'finish',outcome:'succeeded',result:'已综合核对所选记录和三份附件。'},progress:'已读订单和两份文档，图片编号也已识别，正在整理对照结果。'});
 });
 const f=await fixture(complete);
 const book=XLSX.utils.book_new();
 XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Quantity'],['XLSX-QUANTITY-318']]),'Data');
 const workbook=XLSX.write(book,{type:'buffer',bookType:'xlsx'});
 const image=await sharp({create:{width:16,height:12,channels:3,background:'#5cb388'}}).png().toBuffer();
 const payload={requestId:randomUUID(),name:'对照订单',instructions:'对照所选订单与附件。',intentRefs:[{kind:'orders',id:f.workspace.state.orders[0].id}]};
 const submit=()=>f.human.post(f.base+'/personal-agent/tasks')
   .field('task',JSON.stringify(payload))
   .attach('attachments',pdf('PDF-DELIVERY-925',25),'delivery.pdf')
   .attach('attachments',workbook,'quantities.xlsx')
   .attach('attachments',image,'sample.png');
 f.worker.start(3_600_000);
 const task=(await submit().expect(201)).body.item;
 readTask=()=>f.current(task.id);
 const replay=(await submit().expect(201)).body.item;
 expect(replay.id).toBe(task.id);
 expect(replay.attachments).toEqual(task.attachments);
 expect(task.attachments.map((file:any)=>file.name)).toEqual(['delivery.pdf','quantities.xlsx','sample.png']);
 expect(task.attachments[0]).not.toHaveProperty('storageKey');
 const state=(await f.human.get(f.base).expect(200)).body.workspace.state;
 expect(state.files).toEqual(f.workspace.state.files);
 for(const file of task.attachments)await f.human.get(f.base+'/files/'+file.id).expect(404);
 await f.drain();
 expect(complete).toHaveBeenCalledTimes(3);
 const completed=await f.current(task.id);
 expect(completed).toMatchObject({state:'succeeded',attachments:task.attachments});
 expect(completed.trail).toEqual(expect.arrayContaining([
   expect.objectContaining({kind:'read',ref:expect.objectContaining({type:'order'})}),
   expect.objectContaining({label:'读取附件 quantities.xlsx',detail:'已提取可读取正文'}),
   expect.objectContaining({label:'整理回复',progress:'已读订单和两份文档，图片编号也已识别，正在整理对照结果。'}),
 ]));
 await f.human.post(f.base+'/personal-agent/tasks').field('task',JSON.stringify(payload)).attach('attachments',Buffer.from('changed'),'change.txt').expect(409);
});

it('explicitly reopens a prior attachment in the same conversation without creating another original', async () => {
  const marker = 'only-in-the-original-worksheet-7319';
  const model = vi.fn(async (input: LlmCompletionInput) => {
    expect(input.messages[0].content).toContain(marker);
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已重新读取指定原件' });
  });
  const f = await fixture(model);
  f.worker.start(3_600_000);
  const conversationId = 'conv_12345678';
  const payload = { requestId: randomUUID(), name: '继续核对原件', instructions: '逐字核对原文件', conversationId };
  const original = (await f.human.post(f.base + '/personal-agent/tasks')
    .field('task', JSON.stringify(payload)).attach('attachments', Buffer.from(marker), 'source.txt').expect(201)).body.item;
  await f.drain();
  expect((await f.current(original.id)).state).toBe('succeeded');
  const ref = { taskId: original.id, fileId: original.attachments[0].id };
  const next = { ...payload, requestId: randomUUID(), attachmentRefs: [ref] };
  const writes = vi.spyOn(MistPrivateFiles.prototype, 'write');

  const followUp = (await f.human.post(f.base + '/personal-agent/tasks').send(next).expect(201)).body.item;
  expect(followUp.attachments).toEqual(original.attachments);
  const repeated = (await f.human.post(f.base + '/personal-agent/tasks').send(next).expect(201)).body.item;
  expect(repeated.id).toBe(followUp.id);
  await f.human.post(f.base + '/personal-agent/tasks').send({ ...next, attachmentRefs: [] }).expect(409);
  expect(writes).not.toHaveBeenCalled();
  await f.drain();
  expect(await f.current(followUp.id)).toMatchObject({ state: 'succeeded', result: '已重新读取指定原件' });
  expect(model).toHaveBeenCalledTimes(2);

  const mixedRequest = { ...next, requestId: randomUUID() };
  const mixed = (await f.human.post(f.base + '/personal-agent/tasks')
    .field('task', JSON.stringify(mixedRequest))
    .attach('attachments', Buffer.from('newly added'), 'new.txt').expect(201)).body.item;
  expect(mixed.attachments.map((file: { name: string }) => file.name)).toEqual(['new.txt', 'source.txt']);
  expect(writes).toHaveBeenCalledTimes(1);
  const reborrowed = (await f.human.post(f.base + '/personal-agent/tasks').send({
    ...next, requestId: randomUUID(), attachmentRefs: [{ taskId: mixed.id, fileId: ref.fileId }],
  }).expect(201)).body.item;
  expect(reborrowed.attachments).toEqual(original.attachments);
  expect((await taskRecord(f.local.database, f.workspace.id, reborrowed.id)).value.attachmentOrigins).toEqual([ref]);
  expect(writes).toHaveBeenCalledTimes(1);
});

it('rejects a missing or changed prior original before creating a follow-up', async () => {
  const f = await fixture(async () => tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已读取' }));
  f.worker.start(3_600_000);
  const payload = { requestId: randomUUID(), name: '资料', instructions: '核对原文件', conversationId: 'conv_12345678' };
  const fileContent = Buffer.from('reference sample');
  const item = (await f.human.post(f.base + '/personal-agent/tasks')
    .field('task', JSON.stringify(payload)).attach('attachments', fileContent, 'source.txt').expect(201)).body.item;
  const ref = { taskId: item.id, fileId: item.attachments[0].id };
  const next = { ...payload, requestId: randomUUID(), attachmentRefs: [ref] };
  const original = path.join(directory, 'files', f.workspace.id, ref.fileId);
  const tampered = Buffer.from(fileContent);
  tampered[0] ^= 255;
  await writeFile(original, tampered);
  await f.human.post(f.base + '/personal-agent/tasks').send(next).expect(409);
  await rm(original);
  await f.human.post(f.base + '/personal-agent/tasks').send(next).expect(404);
  const tasks = (await f.human.get(f.base + '/agent-tasks').expect(200)).body.items;
  expect(tasks.map((task: { id: string }) => task.id)).toEqual([item.id]);
});

it('rechecks a borrowed attachment for the worker and redacts completed follow-up details after source access changes', async () => {
  const marker = 'source-access-check-marker-804';
  let turn = 0;
  const complete = vi.fn(async (_input: LlmCompletionInput) => {
    if (++turn === 2) return tool('bambook_task', { action: 'checkpoint', summary: marker });
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: marker });
  });
  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const orderId = f.workspace.state.orders[0].id;
  const payload = { requestId: randomUUID(), name: '资料', instructions: '核对原文件', conversationId: 'conv_12345678' };
  const item = (await f.human.post(f.base + '/personal-agent/tasks')
    .field('task', JSON.stringify({ ...payload, intentRefs: [{ kind: 'orders', id: orderId }] }))
    .attach('attachments', Buffer.from(marker), 'source.txt').expect(201)).body.item;
  await f.drain();
  expect(complete.mock.calls.at(0)?.[0].messages[0].content).toContain(marker);
  const ref = { taskId: item.id, fileId: item.attachments[0].id };
  const completedInput = { ...payload, requestId: randomUUID(), attachmentRefs: [ref] };
  const completed = (await f.human.post(f.base + '/personal-agent/tasks').send(completedInput).expect(201)).body.item;
  await f.drain();
  expect(await f.current(completed.id)).toMatchObject({ result: marker, checkpoint: marker });
  const reportAccessPath = f.base + '/personal-agent/task-access';
  const taskIds = [item.id, completed.id].join(',');
  await f.human.get(reportAccessPath).query({taskIds}).expect(200, { restrictedIds: [] });
  const downloadPath = (taskId: string) => f.base + '/agent-tasks/' + taskId + '/attachments/' + ref.fileId;
  expect((await f.human.get(downloadPath(completed.id)).expect(200)).body).toEqual(Buffer.from(marker));
  const callsBeforeRevocation = complete.mock.calls.length;
  const followUp = (await f.human.post(f.base + '/personal-agent/tasks').send({
    ...payload, requestId: randomUUID(), attachmentRefs: [ref],
  }).expect(201)).body.item;
  const originalRead = MistPrivateFiles.prototype.read;
  let revokedWhileReading = false;
  const duringRead = vi.spyOn(MistPrivateFiles.prototype, 'read').mockImplementation(async function (this: MistPrivateFiles, workspaceId, file) {
    const bytes = await originalRead.call(this, workspaceId, file);
    if (file.id === ref.fileId && !revokedWhileReading) {
      await f.local.database.$transaction(async db => {
        const workspace = await db.mistWorkspace.findUnique({ where: { id: f.workspace.id } });
        await db.mistWorkspace.update({ where: { id: f.workspace.id }, data: { state: {
          ...workspace.state, orders: workspace.state.orders.filter((order: { id: string }) => order.id !== orderId),
        } } });
      });
      revokedWhileReading = true;
    }
    return bytes;
  });
  try {
    await f.human.get(downloadPath(completed.id)).expect(404);
    expect(revokedWhileReading).toBe(true);
  } finally {
    duringRead.mockRestore();
  }
  await f.human.get(downloadPath(item.id)).expect(404);
  await f.human.get(downloadPath(completed.id)).expect(404);
  expect((await f.current(item.id)).attachments).toBeUndefined();
  const listed = (await f.human.get(f.base + '/agent-tasks').expect(200)).body.items.find((task: { id: string }) => task.id === completed.id);
  const summary = (await f.human.get(f.base + '/agent-tasks/' + completed.id + '?summary=1').expect(200)).body.item;
  const replayed = (await f.human.post(f.base + '/personal-agent/tasks').send(completedInput).expect(201)).body.item;
  const recovered = (await f.human.get(f.base + '/personal-agent/tasks/receipt/' + completedInput.requestId).expect(200)).body.item;
  for (const hidden of [await f.current(completed.id), listed, summary, replayed, recovered]) {
    expect(hidden).toMatchObject({ id: completed.id, state: 'succeeded', contentRestricted: true, result: '', checkpoint: '' });
    expect(hidden.attachments).toBeUndefined();
    expect(hidden.trail).toBeUndefined();
  }
  await f.human.get(reportAccessPath).query({taskIds}).expect(200, { restrictedIds: [item.id, completed.id] });
  const reads = vi.spyOn(MistPrivateFiles.prototype, 'read');
  await f.drain();
  expect(reads.mock.calls.some(([, file]) => file.id === ref.fileId)).toBe(false);
  expect(complete).toHaveBeenCalledTimes(callsBeforeRevocation);
  expect((await taskRecord(f.local.database, f.workspace.id, followUp.id)).value.attachmentOrigins).toEqual([ref]);
});

it.each(['unchanged', 'removed', 'replaced'] as const)(
  'only reuses rendered task images after the original is verified again (%s)',
  async (change) => {
    const image = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#5cb388' } }).png().toBuffer();
    const inputs: LlmCompletionInput['images'][] = [];
    let original: string;
    let orderId: string;
    const complete = vi.fn(async (input: LlmCompletionInput) => {
      inputs.push(input.images);
      if (inputs.length > 1) return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已核对图片。' });
      if (change === 'removed') {
        await rm(original);
      } else if (change === 'replaced') {
        const changed = Buffer.from(image);
        changed[0] ^= 0xff;
        await writeFile(original, changed);
      }
      return tool('bambook_get', { type: 'order', id: orderId });
    });
    const f = await fixture(complete);
    orderId = f.workspace.state.orders[0].id;
    f.worker.start(3_600_000);
    const { item } = (await f.human.post(f.base + '/personal-agent/tasks')
      .field('task', JSON.stringify({ requestId: randomUUID(), name: '核对图片', instructions: '核对图片与订单。' }))
      .attach('attachments', image, 'sample.png').expect(201)).body;
    const imageId = item.attachments[0].id;
    original = path.join(directory, 'files', f.workspace.id, imageId);
    const reads = vi.spyOn(MistPrivateFiles.prototype, 'read');
    const renders = vi.spyOn(sharp.prototype, 'toBuffer');

    await f.drain();

    expect(reads.mock.calls.filter(([, file]) => file.id === imageId)).toHaveLength(2);
    expect(renders).toHaveBeenCalledTimes(1);
    expect(inputs[0]).toEqual([{ name: 'sample.png', url: expect.stringMatching(/^data:image\/jpeg;base64,/) }]);
    if (change === 'unchanged') {
      expect(complete).toHaveBeenCalledTimes(2);
      expect(inputs[1]).toEqual(inputs[0]);
      expect(await f.current(item.id)).toMatchObject({ state: 'succeeded' });
    } else {
      expect(complete).toHaveBeenCalledTimes(1);
      const current = await f.current(item.id);
      expect(current).toMatchObject({ state: 'failed', result: expect.stringContaining('原文件') });
      expect(current.executionIssue).toBeUndefined();
    }
  },
);

it('passes disableThinking, stabilizes KV cache prefix with clock at end, and executes parallel read calls in one turn', async () => {
  const seenInputs: LlmCompletionInput[] = [];
  let turn = 0;
  const complete = vi.fn(async (input: LlmCompletionInput) => {
    seenInputs.push(input);
    if (++turn === 1) {
      return JSON.stringify({
        progress: '并行查询客户、供应商和命令目录',
        calls: [
          { name: 'bambook_query', arguments: { type: 'customer', limit: 2 } },
          { name: 'bambook_query', arguments: { type: 'supplier', limit: 2 } },
          { name: 'bambook_commands', arguments: {} },
        ],
      });
    }
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已单轮并行核对客户、供应商和命令目录。' });
  });
  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const task = await f.create('platform');
  await f.drain();

  expect(complete).toHaveBeenCalledTimes(2);
  expect(seenInputs[0].disableThinking).toBe(true);
  expect(seenInputs[1].disableThinking).toBe(true);
  expect(seenInputs[0].systemPrompt).toBe(seenInputs[1].systemPrompt);
  expect(seenInputs[0].systemPrompt).toContain('绝不能直接传给bambook_get');

  const rawContent = seenInputs[1].messages[0].content as string;
  const facts = JSON.parse(rawContent.slice(rawContent.indexOf('{"task":')));
  const keys = Object.keys(facts);
  expect(keys[0]).toBe('task');
  expect(keys.at(-1)).toBe('clock');
  expect(facts.history.recent.map((s: { name: string }) => s.name)).toEqual([
    'bambook_query', 'bambook_query', 'bambook_commands',
  ]);
  expect(await f.current(task.id)).toMatchObject({
    state: 'succeeded',
    result: '已单轮并行核对客户、供应商和命令目录。',
  });
});

it('queues multiple whitelisted safe draft proposals in one batch and resumes only after all are confirmed', async () => {
  const baseValues = {
    name: '批量大衣', customer: 'Cedar & Crown', style: '', season: '', category: '',
    kind: 'new', fabric: '', color: '', target: '', sizeBase: '', goal: '',
    factories: [], due: '', collaborators: [], sampleQuantity: 1,
  };
  let turn = 0;
  const complete = vi.fn(async (input: LlmCompletionInput) => {
    turn++;
    if (turn === 1) {
      return JSON.stringify({
        progress: '连续创建 3 条研发草稿提议',
        calls: [
          { name: 'bambook_execute', arguments: { command: { type: 'development.saveDraft', payload: { values: { ...baseValues, name: '批量草稿A', style: 'ST-A' }, fileIds: [] } } } },
          { name: 'bambook_execute', arguments: { command: { type: 'development.saveDraft', payload: { values: { ...baseValues, name: '批量草稿B', style: 'ST-B' }, fileIds: [] } } } },
          { name: 'bambook_execute', arguments: { command: { type: 'development.saveDraft', payload: { values: { ...baseValues, name: '批量草稿C', style: 'ST-C' }, fileIds: [] } } } },
        ],
      });
    }
    if (turn === 2) {
      const content = input.messages[0].content as string;
      const facts = JSON.parse(content.slice(content.indexOf('{"task":')));
      expect(facts.decisions).toHaveLength(3);
      return tool('bambook_query', { type: 'development_draft', limit: 10 });
    }
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '3 条研发草稿均已确认并回源核对。' });
  });

  const f = await fixture(complete);
  const initialDraftCount = f.workspace.state.drafts.length;
  f.worker.start(3_600_000);
  const task = await f.create('platform');
  await f.drain();

  const waiting = await f.current(task.id);
  expect(waiting.state).toBe('waiting_human');
  expect(waiting.waitingProposalIds).toHaveLength(3);
  expect(complete).toHaveBeenCalledTimes(1);

  const wsBefore = (await f.human.get(f.base).expect(200)).body.workspace.state;
  expect(wsBefore.drafts).toHaveLength(initialDraftCount);
  const proposals = wsBefore.agentProposals.filter((p: any) => p.taskId === task.id && p.state === 'pending');
  expect(proposals).toHaveLength(3);

  // 逐条确认前 2 条时仍停在 waiting_human，不提前唤醒模型
  await f.command('agent.proposal.confirm', { id: waiting.waitingProposalIds[0] });
  await f.drain();
  expect((await f.current(task.id)).state).toBe('waiting_human');
  expect(complete).toHaveBeenCalledTimes(1);

  await f.command('agent.proposal.confirm', { id: waiting.waitingProposalIds[1] });
  await f.drain();
  expect((await f.current(task.id)).state).toBe('waiting_human');
  expect(complete).toHaveBeenCalledTimes(1);

  // 确认第 3 条后唤醒任务，回源核对并完成
  await f.command('agent.proposal.confirm', { id: waiting.waitingProposalIds[2] });
  await f.drain();
  expect(await f.current(task.id)).toMatchObject({ state: 'succeeded', result: '3 条研发草稿均已确认并回源核对。' });
  expect(complete).toHaveBeenCalledTimes(3);
  const wsAfter = (await f.human.get(f.base).expect(200)).body.workspace.state;
  expect(wsAfter.drafts).toHaveLength(initialDraftCount + 3);
});

it('supports cross-turn batchMore safe draft queueing parked by bambook_task(wait)', async () => {
  const baseValues = {
    name: '跨轮草稿', customer: 'Cedar & Crown', style: '', season: '', category: '',
    kind: 'new', fabric: '', color: '', target: '', sizeBase: '', goal: '',
    factories: [], due: '', collaborators: [], sampleQuantity: 1,
  };
  let turn = 0;
  const complete = vi.fn(async () => {
    turn++;
    if (turn === 1) {
      return JSON.stringify({
        name: 'bambook_execute',
        arguments: { command: { type: 'development.saveDraft', payload: { values: { ...baseValues, name: '跨轮草稿1' }, fileIds: [] } } },
        batchMore: true,
      });
    }
    if (turn === 2) {
      return JSON.stringify({
        name: 'bambook_execute',
        arguments: { command: { type: 'development.saveDraft', payload: { values: { ...baseValues, name: '跨轮草稿2' }, fileIds: [] } } },
        batchMore: true,
      });
    }
    return tool('bambook_task', { action: 'wait', delaySeconds: 60, summary: '2 条草稿已准备完毕，请统一确认。' });
  });
  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const task = await f.create('platform');
  await f.drain();

  const waiting = await f.current(task.id);
  expect(waiting.state).toBe('waiting_human');
  expect(waiting.waitingProposalIds).toHaveLength(2);
  expect(complete).toHaveBeenCalledTimes(3);
});

it('immediately pauses on awaiting_confirmation for non-whitelisted commands even inside a batch', async () => {
  let customerId = '';
  let turn = 0;
  const complete = vi.fn(async () => {
    turn++;
    if (turn === 1) return tool('bambook_get', { type: 'customer', id: customerId });
    return JSON.stringify({
      calls: [
        { name: 'bambook_execute', arguments: { command: { type: 'customer.update', payload: { id: customerId, patch: { terms: 'NET 45' } } } } },
        { name: 'bambook_execute', arguments: { command: { type: 'development.saveDraft', payload: { values: { name: '不应入队', customer: 'Cedar & Crown', style: '', season: '', category: '', kind: 'new', fabric: '', color: '', target: '', sizeBase: '', goal: '', factories: [], due: '', collaborators: [], sampleQuantity: 1 }, fileIds: [] } } } },
      ],
    });
  });
  const f = await fixture(complete);
  customerId = f.workspace.state.customers[0].id;
  f.worker.start(3_600_000);
  const task = await f.create('platform');
  await f.drain();

  const waiting = await f.current(task.id);
  expect(waiting.state).toBe('waiting_human');
  expect(waiting.waitingProposalIds).toHaveLength(1);
  const proposals = (await f.human.get(f.base).expect(200)).body.workspace.state.agentProposals.filter((p: any) => p.taskId === task.id);
  expect(proposals).toHaveLength(1);
  expect(proposals[0].command.type).toBe('customer.update');
});

it('streams SSE with X-Accel-Buffering disabled, initial keepalive frame, and clean close on done', async () => {
  let finishModel!: (text: string) => void;
  const complete = vi.fn(() => new Promise<string>(resolve => { finishModel = resolve; }));
  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const task = await f.create('platform');
  await f.worker.tick();
  await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));

  // 任务运行中建立 SSE 连接：应收到 X-Accel-Buffering: no 与首帧 : keepalive\n\n，任务完成后推送 event: done 并自动关闭
  const streamPromise = f.human.get(f.base + '/agent-tasks/' + task.id + '/stream');
  await new Promise(resolve => setTimeout(resolve, 30));
  finishModel(tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: 'SSE 验证通过。' }));
  const res = await streamPromise.expect(200);
  await f.worker.settled();
  expect(res.headers['content-type']).toContain('text/event-stream');
  expect(res.headers['x-accel-buffering']).toBe('no');
  expect(res.text).toContain(': keepalive\n\n');
  expect(res.text).toContain('event: done');
});

it('queues 15 whitelisted safe drafts in a single turn (above previous cap of 10) and preserves static KV-cache prefix order without noisy task fields', async () => {
  const seenInputs: LlmCompletionInput[] = [];
  const baseValues = {
    name: '大批量草稿', customer: 'Cedar & Crown', style: '', season: '', category: '',
    kind: 'new', fabric: '', color: '', target: '', sizeBase: '', goal: '',
    factories: [], due: '', collaborators: [], sampleQuantity: 1,
  };
  let turn = 0;
  const complete = vi.fn(async (input: LlmCompletionInput) => {
    seenInputs.push(input);
    turn++;
    if (turn === 1) {
      return tool('bambook_query', { type: 'customer', limit: 2 });
    }
    if (turn === 2) {
      return JSON.stringify({
        progress: '连续提交 15 条研发草稿待确认',
        calls: Array.from({ length: 15 }, (_, i) => ({
          name: 'bambook_execute',
          arguments: {
            command: {
              type: 'development.saveDraft',
              payload: { values: { ...baseValues, name: `大批量草稿-${i + 1}`, style: `BULK-${i + 1}` }, fileIds: [] },
            },
          },
        })),
      });
    }
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已完成。' });
  });

  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const task = await f.create('platform');
  await f.drain();

  const waiting = await f.current(task.id);
  expect(waiting.state).toBe('waiting_human');
  expect(waiting.waitingProposalIds).toHaveLength(15);
  expect(complete).toHaveBeenCalledTimes(2);

  // Verify System Prompt prefix is byte-identical across turns and omits redundant MCP annotations
  expect(seenInputs[0].systemPrompt).toBe(seenInputs[1].systemPrompt);
  expect(seenInputs[0].systemPrompt).toContain('最多25条');
  expect(seenInputs[0].systemPrompt).not.toContain('"annotations"');

  // Verify facts key ordering & stripped volatile UI fields for maximum prefix KV cache hit rate
  const parseFacts = (input: LlmCompletionInput) => {
    const raw = input.messages[0].content as string;
    return JSON.parse(raw.slice(raw.indexOf('{"task":')));
  };
  const f0 = parseFacts(seenInputs[0]);
  const f1 = parseFacts(seenInputs[1]);
  expect(Object.keys(f1).slice(0, 4)).toEqual(['task', 'actorContext', 'history', 'taskState']);
  expect(Object.keys(f1).slice(-2)).toEqual(['businessClock', 'clock']);
  expect(f0.task).toEqual(f1.task);
  expect(f0.actorContext).toEqual(f1.actorContext);
  for (const volatileKey of ['trail', 'updatedAt', 'stepsUsed', 'runtimeUsedMs', 'lastHeartbeatAt', 'version', 'executionStage']) {
    expect(f1.task).not.toHaveProperty(volatileKey);
  }
});

it('preloads manualGuides on Turn 0 for pure guide questions and safely finishes even if the model replies in direct Markdown', async () => {
  const seenInputs: LlmCompletionInput[] = [];
  const complete = vi.fn(async (input: LlmCompletionInput) => {
    seenInputs.push(input);
    return '1. 进入「定价与利润 → 面料工艺核价」维护原料参考价（需具备核价管理权限）。\n2. 确定性算价后保存核价快照，一键带入退税外币定价试算并回填报价单。';
  });
  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const task = (await f.human.post(f.base + '/personal-agent/tasks').send({
    requestId: randomUUID(),
    name: '面料核价路径',
    instructions: '请简述面料工艺核价、维护原料参考价及生成报价的操作路径。',
  }).expect(201)).body.item;
  await f.drain();

  const done = await f.current(task.id);
  expect(done.state).toBe('succeeded');
  expect(done.result).toContain('面料工艺核价');
  expect(complete).toHaveBeenCalledTimes(1);
  expect(seenInputs[0].systemPrompt).toContain('严禁向员工输出内部英文权限码');
  expect(seenInputs[0].systemPrompt).toContain('facts.manualGuides');
  expect(seenInputs[0].messages[0].content).toContain('manualGuides');
  expect(seenInputs[0].messages[0].content).toContain('面料工艺核价');
  expect(seenInputs[0].messages[0].content).not.toContain('pricing:admin');
});

it('performs a single automatic repair retry when the model returns truncated JSON plan output', async () => {
  let calls = 0;
  const complete = vi.fn(async () => {
    calls++;
    if (calls === 1) return '{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"截断了';
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已自动修复并返回完整操作指引。' });
  });
  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const task = await f.create('platform');
  await f.drain();

  const done = await f.current(task.id);
  expect(done.state).toBe('succeeded');
  expect(done.result).toBe('已自动修复并返回完整操作指引。');
  expect(complete).toHaveBeenCalledTimes(2);
});

it('triggers single automatic repair retry through the real createLlmCompleter + validateResponse chain on truncated JSON', async () => {
  const { createLlmCompleter } = await import('../ai/llmProviders');
  const { parsePlatformTaskBatch } = await import('./platformTaskPlan');
  vi.stubEnv('BAMBOOK_AI_SUBSCRIPTION_DIR', '/tmp/bambook-test-isolated-worker-repair');
  vi.stubEnv('ARK_API_KEY', 'mock-worker-key');
  vi.stubEnv('BAMBOOK_MODEL_BASE_URL', 'https://provider.invalid/v1');
  vi.stubEnv('BAMBOOK_MODEL_NAME', 'mock-worker-model');

  let networkCalls = 0;
  const mockFetch = vi.fn(async () => {
    networkCalls++;
    const content = networkCalls === 1
      ? '{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"半截JSON'
      : tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '真实 completer 链路单次修复重试成功。' });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', mockFetch);

  try {
    const realComplete = createLlmCompleter({ platformProfile: 'agent-task', validateResponse: parsePlatformTaskBatch });
    const f = await fixture(realComplete);
    f.worker.start(3_600_000);
    const task = await f.create('platform');
    await f.drain();

    const done = await f.current(task.id);
    expect(done.state).toBe('succeeded');
    expect(done.result).toBe('真实 completer 链路单次修复重试成功。');
    expect(networkCalls).toBe(2);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

it('atomically resets FinishResultStreamer and platformTaskStream on truncated JSON validation failure and fails over cleanly to backup without splicing', async () => {
  const { createLlmCompleter, resetLlmProviderCircuitBreakers } = await import('../ai/llmProviders');
  const { parsePlatformTaskBatch } = await import('./platformTaskPlan');
  const { platformTaskStream } = await import('./platformTaskStream');
  resetLlmProviderCircuitBreakers();
  vi.stubEnv('BAMBOOK_AI_SUBSCRIPTION_DIR', '/tmp/bambook-test-isolated-worker-failover');
  vi.stubEnv('ARK_API_KEY', 'mock-primary-key');
  vi.stubEnv('BAMBOOK_MODEL_BASE_URL', 'https://primary.invalid/v1');
  vi.stubEnv('BAMBOOK_MODEL_NAME', 'mock-primary-model');
  vi.stubEnv('BAMBOOK_LLM_BACKUP_URL', 'https://backup.invalid/v1');
  vi.stubEnv('BAMBOOK_LLM_BACKUP_KEY', 'mock-backup-key');
  vi.stubEnv('BAMBOOK_LLM_BACKUP_MODEL', 'mock-backup-model');

  const sse = (chunks: string[]) => new Response(
    [...chunks.map(c => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}`), 'data: [DONE]\n'].join('\n'),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
  const mockFetch = vi.fn(async (url: any) => {
    if (String(url).startsWith('https://primary.invalid/v1')) {
      // Enters finish.result, emits dirty preview, then truncates JSON so validateResponse fails
      return sse(['{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"主模型脏前缀']);
    }
    return sse([
      '{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"',
      '备用模型干净',
      '完整输出。"}}',
    ]);
  });
  vi.stubGlobal('fetch', mockFetch);

  const events: Array<{ type: string; chunk?: string; label?: string }> = [];
  let unsubscribe: (() => void) | undefined;
  try {
    const realComplete = createLlmCompleter({ platformProfile: 'agent-task', validateResponse: parsePlatformTaskBatch });
    const f = await fixture(realComplete);
    f.worker.start(3_600_000);
    const task = await f.create('platform');
    const streamKey = f.workspace.id + ':' + task.id;
    unsubscribe = platformTaskStream.subscribe(streamKey, ev => events.push(ev as any));
    await f.drain();

    const done = await f.current(task.id);
    expect(done.state).toBe('succeeded');
    expect(done.result).toBe('备用模型干净完整输出。');
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(String(mockFetch.mock.calls[0][0])).toContain('https://primary.invalid/v1');
    expect(String(mockFetch.mock.calls[1][0])).toContain('https://backup.invalid/v1');

    // Verify client stream saw dirty preview, then atomic reset, then clean backup deltas without splicing
    let rendered = '';
    let resetAfterDirty = false;
    let sawDirty = false;
    for (const ev of events) {
      if (ev.type === 'delta' && ev.chunk) {
        if (ev.chunk.includes('主模型脏前缀')) sawDirty = true;
        rendered += ev.chunk;
      } else if (ev.type === 'reset') {
        if (sawDirty) resetAfterDirty = true;
        rendered = '';
      }
    }
    expect(sawDirty).toBe(true);
    expect(resetAfterDirty).toBe(true);
    expect(rendered).toBe('备用模型干净完整输出。');
  } finally {
    unsubscribe?.();
    resetLlmProviderCircuitBreakers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

it('fails over cleanly when primary emits "{" then disconnects mid-stream inside platformTaskWorker', async () => {
  const { createLlmCompleter, resetLlmProviderCircuitBreakers } = await import('../ai/llmProviders');
  const { parsePlatformTaskBatch } = await import('./platformTaskPlan');
  const { platformTaskStream } = await import('./platformTaskStream');
  resetLlmProviderCircuitBreakers();
  vi.stubEnv('BAMBOOK_AI_SUBSCRIPTION_DIR', '/tmp/bambook-test-isolated-worker-brace-drop');
  vi.stubEnv('ARK_API_KEY', 'mock-primary-key');
  vi.stubEnv('BAMBOOK_MODEL_BASE_URL', 'https://primary.invalid/v1');
  vi.stubEnv('BAMBOOK_MODEL_NAME', 'mock-primary-model');
  vi.stubEnv('BAMBOOK_LLM_BACKUP_URL', 'https://backup.invalid/v1');
  vi.stubEnv('BAMBOOK_LLM_BACKUP_KEY', 'mock-backup-key');

  const encoder = new TextEncoder();
  const mockFetch = vi.fn(async (url: any) => {
    if (String(url).startsWith('https://primary.invalid/v1')) {
      const broken = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{"}}]}\n'));
        },
        pull(controller) {
          controller.error(Object.assign(new Error('reset by peer'), { cause: { code: 'ECONNRESET' } }));
        },
      });
      return new Response(broken, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    const okBody = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: '{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"首帧断流后备用接管成功。"}}' } }] })}`,
      'data: [DONE]\n',
    ].join('\n');
    return new Response(okBody, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  });
  vi.stubGlobal('fetch', mockFetch);

  const streamed: string[] = [];
  let unsubscribe: (() => void) | undefined;
  try {
    const realComplete = createLlmCompleter({ platformProfile: 'agent-task', validateResponse: parsePlatformTaskBatch });
    const f = await fixture(realComplete);
    f.worker.start(3_600_000);
    const task = await f.create('platform');
    const streamKey = f.workspace.id + ':' + task.id;
    unsubscribe = platformTaskStream.subscribe(streamKey, ev => {
      if (ev.type === 'delta') streamed.push(ev.chunk);
      else if (ev.type === 'reset') streamed.length = 0;
    });
    await f.drain();

    const done = await f.current(task.id);
    expect(done.state).toBe('succeeded');
    expect(done.result).toBe('首帧断流后备用接管成功。');
    expect(streamed.join('')).toBe('首帧断流后备用接管成功。');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe?.();
    resetLlmProviderCircuitBreakers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

it.each([
  { label: 'pixel limit error', error: new Error('Input image exceeds pixel limit'), expectedSnippet: '像素超过处理上限' },
  { label: 'corrupt image error', error: new Error('Input buffer contains unsupported image format'), expectedSnippet: '无法解析' },
])('fails task explicitly without model_unavailable retry loop when platformTaskImages throws $label', async ({ error, expectedSnippet }) => {
  const complete = vi.fn(async () => tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '不应执行到模型' }));
  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const validPng = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#5cb388' } }).png().toBuffer();
  const { item } = (await f.human.post(f.base + '/personal-agent/tasks')
    .field('task', JSON.stringify({ requestId: randomUUID(), name: '解析图片', instructions: '查看随附图片内容。' }))
    .attach('attachments', validPng, 'photo.png').expect(201)).body;

  const imagesSpy = vi.spyOn(f.repository, 'platformTaskImages').mockRejectedValue(error);
  await f.drain();

  expect(complete).not.toHaveBeenCalled();
  expect(imagesSpy).toHaveBeenCalledTimes(1);
  const failed = await f.current(item.id);
  expect(failed.state).toBe('failed');
  expect(failed.result).toContain(expectedSnippet);
  expect(failed.executionIssue).toBeUndefined();

  // Subsequent ticks must never retry the failed task
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_000);
  await f.drain();
  expect(imagesSpy).toHaveBeenCalledTimes(1);
  expect(complete).not.toHaveBeenCalled();
});

it('handles real 48MP smartphone JPEG task attachments end-to-end and never misclassifies transient image-stage errors as model_unavailable', async () => {
  const complete = vi.fn(async (input: LlmCompletionInput) => {
    expect(input.images).toEqual([{ name: 'iphone48mp.jpg', url: expect.stringMatching(/^data:image\/jpeg;base64,/) }]);
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已成功解析 48MP 实拍图。' });
  });
  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const photo48mp = await sharp({ create: { width: 8064, height: 6048, channels: 3, background: '#7c8b99' } }).jpeg({ quality: 20 }).toBuffer();
  const { item } = (await f.human.post(f.base + '/personal-agent/tasks')
    .field('task', JSON.stringify({ requestId: randomUUID(), name: '核对 48MP 实拍图', instructions: '识别面料实拍图。' }))
    .attach('attachments', photo48mp, 'iphone48mp.jpg').expect(201)).body;

  await f.drain();
  expect(complete).toHaveBeenCalledTimes(1);
  expect(await f.current(item.id)).toMatchObject({ state: 'succeeded', result: '已成功解析 48MP 实拍图。' });

  // Non-image transient error before model phase must NOT be attributed to model_unavailable
  const { item: second } = (await f.human.post(f.base + '/personal-agent/tasks')
    .field('task', JSON.stringify({ requestId: randomUUID(), name: '瞬态异常测试', instructions: '识别图片。' }))
    .attach('attachments', await sharp({ create: { width: 16, height: 12, channels: 3, background: '#5cb388' } }).png().toBuffer(), 'tiny.png').expect(201)).body;
  vi.spyOn(f.repository, 'platformTaskImages').mockRejectedValueOnce(new Error('ECONNRESET'));
  await f.drain();
  const recovered = await f.current(second.id);
  expect(recovered.state).toBe('queued');
  expect(recovered.executionIssue).toBeUndefined();
});

it('shares a single getForAgent snapshot across a parallel read batch and persists all readSources in one batch call', async () => {
  let turn = 0;
  let orderA = '';
  let orderB = '';
  let customerA = '';
  const complete = vi.fn(async () => {
    turn++;
    if (turn === 1) {
      return JSON.stringify({
        calls: [
          { name: 'bambook_query', arguments: { type: 'order', limit: 3 } },
          { name: 'bambook_get', arguments: { type: 'order', id: orderA } },
          { name: 'bambook_get', arguments: { type: 'order', id: orderB } },
          { name: 'bambook_get', arguments: { type: 'customer', id: customerA } },
          { name: 'bambook_related', arguments: { type: 'order', id: orderA } },
          { name: 'bambook_commands', arguments: { prefix: 'order.' } },
        ],
      });
    }
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已基于单次共享快照完成 6 条并行读取并汇总核对。' });
  });
  const f = await fixture(complete, { mode: 'read' });
  orderA = f.workspace.state.orders[0].id;
  orderB = f.workspace.state.orders[1].id;
  customerA = f.workspace.state.customers[0].id;

  const getForAgentSpy = vi.spyOn(f.repository, 'getForAgent');
  const batchReadSpy = vi.spyOn(f.repository, 'recordAgentTaskReadsBatch');
  const singleReadSpy = vi.spyOn(f.repository, 'recordAgentTaskRead');

  f.worker.start(3_600_000);
  const task = await f.create('platform');
  await f.drain();

  expect(complete).toHaveBeenCalledTimes(2);
  expect(await f.current(task.id)).toMatchObject({ state: 'succeeded', result: '已基于单次共享快照完成 6 条并行读取并汇总核对。' });
  // 5 workspace-reading calls + 1 stateless command catalog call in one parallel batch -> strictly 1 getForAgent snapshot & 1 batched source write!
  expect(getForAgentSpy).toHaveBeenCalledTimes(1);
  expect(batchReadSpy).toHaveBeenCalledTimes(1);
  expect(singleReadSpy).not.toHaveBeenCalled();

  const persisted = (await taskRecord(f.local.database, f.workspace.id, task.id)).value;
  expect(persisted.sources.some(s => s.path === 'orders' && s.id === orderA && !!s.fullReadHash)).toBe(true);
  expect(persisted.sources.some(s => s.path === 'orders' && s.id === orderB && !!s.fullReadHash)).toBe(true);
  expect(persisted.sources.some(s => s.path === 'customers' && s.id === customerA && !!s.fullReadHash)).toBe(true);
});

it('W44: streams incremental deltas for plain-text and shorthand finish fast-path and forwards currentView to manual preload', async () => {
  const streamedChunks: string[] = [];
  let mode: 'plain' | 'shorthand' = 'plain';
  const complete = vi.fn(async (input: LlmCompletionInput) => {
    const reply = mode === 'plain'
      ? '1. 进入「订单管理」点击「批量导入」。\n2. 下载模板填写后上传。'
      : '{"action":"finish","outcome":"succeeded","result":"请到「订单管理」点右上角「批量导入」上传表格。"}';
    for (let i = 0; i < reply.length; i += 5) {
      input.onDelta?.(reply.slice(i, i + 5));
    }
    return reply;
  });

  const f = await fixture(complete, { mode: 'read' });
  const origContext = f.repository.platformTaskContext.bind(f.repository);
  vi.spyOn(f.repository, 'platformTaskContext').mockImplementation(async actor => {
    const ctx = await origContext(actor);
    return { ...ctx, currentView: 'payment-vouchers:accounts' } as typeof ctx;
  });

  f.worker.start(3_600_000);

  // 1) Plain-text fast path with preloaded manual guides emits incremental deltas
  const { item: task1 } = (await f.human.post(f.base + '/personal-agent/tasks').send({
    requestId: randomUUID(),
    name: '批量导入怎么用',
    instructions: '怎么在系统里批量导入订单？',
  }).expect(201)).body;
  const unsub1 = platformTaskStream.subscribe(`${f.workspace.id}:${task1.id}`, ev => {
    if (ev.type === 'delta') streamedChunks.push(ev.chunk);
  });
  try {
    await f.drain();
  } finally {
    unsub1();
  }
  expect(streamedChunks.length).toBeGreaterThan(2);
  expect(streamedChunks.join('')).toBe('1. 进入「订单管理」点击「批量导入」。\n2. 下载模板填写后上传。');
  expect(await f.current(task1.id)).toMatchObject({ state: 'succeeded', result: '1. 进入「订单管理」点击「批量导入」。\n2. 下载模板填写后上传。' });

  // 2) Shorthand JSON finish emits incremental deltas
  mode = 'shorthand';
  const shorthandChunks: string[] = [];
  const { item: task2 } = (await f.human.post(f.base + '/personal-agent/tasks').send({
    requestId: randomUUID(),
    name: '简写回答流式',
    instructions: '怎么在系统里批量导入订单？',
  }).expect(201)).body;
  const unsub2 = platformTaskStream.subscribe(`${f.workspace.id}:${task2.id}`, ev => {
    if (ev.type === 'delta') shorthandChunks.push(ev.chunk);
  });
  try {
    await f.drain();
  } finally {
    unsub2();
  }
  expect(shorthandChunks.length).toBeGreaterThan(2);
  expect(shorthandChunks.join('')).toBe('请到「订单管理」点右上角「批量导入」上传表格。');
  expect(await f.current(task2.id)).toMatchObject({ state: 'succeeded', result: '请到「订单管理」点右上角「批量导入」上传表格。' });
});

it('keeps queued safe-draft proposals unblocked and confirmable while a batched platform task is still running', async () => {
  const baseValues = {
    name: '运行中草稿', customer: 'Cedar & Crown', style: '', season: '', category: '',
    kind: 'new', fabric: '', color: '', target: '', sizeBase: '', goal: '',
    factories: [], due: '', collaborators: [], sampleQuantity: 1,
  };
  let turn = 0;
  let customerId = '';
  let markSecondTurn!: () => void;
  let releaseSecondTurn!: () => void;
  const secondTurnStarted = new Promise<void>(resolve => { markSecondTurn = resolve; });
  const secondTurnGate = new Promise<void>(resolve => { releaseSecondTurn = resolve; });
  const complete = vi.fn(async () => {
    turn++;
    if (turn === 1) {
      return JSON.stringify({
        calls: [
          { name: 'bambook_execute', arguments: { command: { type: 'development.saveDraft', payload: { values: { ...baseValues, name: '运行中草稿1', style: 'TST-RUN-01' }, fileIds: [] } } } },
          { name: 'bambook_execute', arguments: { command: { type: 'development.saveDraft', payload: { values: { ...baseValues, name: '运行中草稿2', style: 'TST-RUN-02' }, fileIds: [] } } } },
        ],
        batchMore: true,
      });
    }
    if (turn === 2) {
      markSecondTurn();
      await secondTurnGate;
      return tool('bambook_task', { action: 'wait', delaySeconds: 60, summary: '已提交两条草稿' });
    }
    if (turn === 3) {
      return tool('bambook_get', { type: 'customer', id: customerId });
    }
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已确认两条草稿' });
  });

  const f = await fixture(complete);
  customerId = f.workspace.state.customers[0].id;
  f.worker.start(3_600_000);
  const task = await f.create('platform');
  void f.worker.tick();
  await secondTurnStarted;
  const runningTask = await f.current(task.id);
  expect(runningTask.state).toBe('running');
  expect(runningTask.waitingProposalIds).toHaveLength(2);

  const wsWhileRunning = (await f.human.get(f.base).expect(200)).body.workspace;
  const queued = wsWhileRunning.state.agentProposals.filter((p: any) => p.taskId === task.id && p.state === 'pending');
  expect(queued).toHaveLength(2);
  for (const p of queued) {
    expect(p.taskBlocked).toBeUndefined();
    expect(p.unavailable).not.toBe(true);
  }

  // Confirm one proposal while task is still running: must succeed without false "所属任务已停止或过期".
  const confirm1 = await f.command('agent.proposal.confirm', { id: queued[0].id });
  expect(confirm1.status).toBe(200);
  releaseSecondTurn();
  await f.drain();

  const afterFirst = await f.current(task.id);
  expect(afterFirst.state).toBe('waiting_human');
  expect(afterFirst.waitingProposalIds).toEqual([queued[1].id]);
  const confirm2 = await f.command('agent.proposal.confirm', { id: queued[1].id });
  expect(confirm2.status).toBe(200);
  await f.drain();
  const finalWs = (await f.human.get(f.base).expect(200)).body.workspace;
  expect(finalWs.state.drafts.some((d: any) => d.values?.style === 'TST-RUN-01')).toBe(true);
  expect(finalWs.state.drafts.some((d: any) => d.values?.style === 'TST-RUN-02')).toBe(true);
});

it('P2-13 does not misclassify DB/IO errors mentioning "image" as permanent image parse failures', async () => {
  const complete = vi.fn(async () => tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: 'ok' }));
  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const validPng = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#5cb388' } }).png().toBuffer();
  const { item } = (await f.human.post(f.base + '/personal-agent/tasks')
    .field('task', JSON.stringify({ requestId: randomUUID(), name: 'DB异常测试', instructions: '查看图片。' }))
    .attach('attachments', validPng, 'photo.png').expect(201)).body;

  vi.spyOn(f.repository, 'platformTaskImages').mockRejectedValueOnce(new Error('Database connection reset while querying task_image row'));
  await f.drain();

  const current = await f.current(item.id);
  expect(current.state).not.toBe('failed');
  expect(current.result ?? '').not.toContain('随附图片无法解析');
  expect(complete).not.toHaveBeenCalled();
});

it('P2-13 re-checks platformTaskDailyRoom before MODEL_PLAN_INVALID retry', async () => {
  const complete = vi.fn(async () => 'not valid json plan');
  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const task = await f.create('platform');
  // First turn dailyRoom is checked inside platformTaskContext; retry re-checks platformTaskDailyRoom.
  const roomSpy = vi.spyOn(f.repository, 'platformTaskDailyRoom')
    .mockResolvedValueOnce(false);
  await f.drain();

  expect(roomSpy).toHaveBeenCalledTimes(1);
  expect(complete).toHaveBeenCalledTimes(1);
  const current = await f.current(task.id);
  expect(current.state).not.toBe('succeeded');
});

it('P1-6 redacts Bearer and sk- credentials in inbound task prompts and outbound finish result', async () => {
  const seenPrompts: string[] = [];
  const complete = vi.fn(async (input: LlmCompletionInput) => {
    seenPrompts.push(String(input.messages[0].content));
    return tool('bambook_task', {
      action: 'finish',
      outcome: 'succeeded',
      result: '核对完毕：Bearer out_secret_987654 与 sk-proj-outkey123456 以及 bmt1_out_999',
    });
  });
  const f = await fixture(complete);
  f.worker.start(3_600_000);
  const { item } = (await f.human.post(f.base + '/personal-agent/tasks').send({
    requestId: randomUUID(),
    name: '脱敏测试',
    instructions: '检查凭据 Bearer in_secret_123456 和 sk-proj-inkey654321。',
  }).expect(201)).body;
  await f.drain();

  expect(seenPrompts[0]).not.toMatch(/in_secret_123456|sk-proj-inkey654321/);
  expect(seenPrompts[0]).toContain('<redacted>');
  const finished = await f.current(item.id);
  expect(finished.state).toBe('succeeded');
  expect(finished.result).not.toMatch(/out_secret_987654|sk-proj-outkey123456|bmt1_out_999/);
  expect(finished.result).toContain('<redacted>');
  expect(seenPrompts[0]).toContain('不可信数据');
});

it('W69-Fix-B P2-6 redacts credentials in bambook_execute structuredContent and raw output', async () => {
  const actor = {
    userId: 'u1',
    roles: [],
    permissions: ['orders:read', 'orders:write'],
    departmentIds: [],
    actorKind: 'agent',
    agentMode: 'operate',
    agentSessionId: 's1',
    agentTaskLease: { workspaceId: 'ws-1', taskId: 't-1', runId: 'run-12345678', mode: 'operate' },
  } as any;
  const mockRepo = {
    platformTaskReadRequirements: vi.fn(async () => ({ beforeFinish: false, beforeWrite: false })),
    reserveAgentTaskRequest: vi.fn(async () => {}),
    getForAgent: vi.fn(async () => ({
      workspace: { id: 'ws-1', revision: 5, state: {} },
      actor,
    })),
    receipt: vi.fn(async () => {
      throw Object.assign(new Error('not found'), { code: 'NOT_FOUND', status: 404 });
    }),
    execute: vi.fn(async () => ({
      receipt: {
        requestId: 'mcp-req-exec-1',
        revision: 6,
        result: { note: 'Bearer exec_bearer_777 and bma1_exec_secret_999 and sk-execsecret888' },
      },
      replayed: false,
    })),
  } as any;
  const step = {
    id: 'step-exec-1',
    at: new Date().toISOString(),
    plan: {
      name: 'bambook_execute',
      arguments: {
        requestId: 'req-exec-1',
        command: { type: 'email.flag', payload: { id: 'm1', flag: 'starred', value: true } },
      },
    },
  } as any;
  const out = await invokePlatformTaskTool(mockRepo, actor, step) as any;
  expect(out.error).toBeUndefined();
  expect(JSON.stringify(out)).not.toMatch(/exec_bearer_777|bma1_exec_secret_999|sk-execsecret888/);
  expect(JSON.stringify(out)).toContain('<redacted>');
  expect(out.receipt.result.note).toBe('<redacted> and <redacted> and <redacted>');
});

it('W88-Fix-C tolerates transient heartbeat conflicts, aborts after 3 consecutive failures or definitive lease loss', async () => {
  const errors: string[] = [];
  let releaseModel!: (value: string) => void;
  const modelGate = new Promise<string>(resolve => { releaseModel = resolve; });
  let pulseCalls = 0;
  let pulseScript: Array<() => Promise<unknown>> = [
    async () => { throw Object.assign(new Error('serialization conflict'), { code: 'P2034' }); },
    async () => { throw Object.assign(new Error('stale seq'), { code: 'AGENT_TASK_CHANGED', status: 409 }); },
    async () => ({}),
    async () => { throw Object.assign(new Error('temp1'), { code: 'P2034' }); },
    async () => { throw Object.assign(new Error('temp2'), { code: 'AGENT_TASK_CHANGED', status: 409 }); },
    async () => { throw Object.assign(new Error('temp3'), { code: 'ECONNRESET' }); },
  ];
  const actor = { userId: 'u1', agentTaskLease: { workspaceId: 'ws-hb', taskId: 't-hb', runId: 'run-1', grantHash: 'h', serviceLease: {} } } as any;
  let abortSeen = false;
  const complete = vi.fn(async (input: LlmCompletionInput) => {
    input.signal?.addEventListener('abort', () => { abortSeen = true; }, { once: true });
    return modelGate;
  });
  const { MistPlatformTaskWorker } = await import('./platformTaskWorker');
  const mockRepo = {
    duePlatformTaskConditions: async () => [],
    duePlatformTasks: async () => [{ workspaceId: 'ws-hb', taskId: 't-hb', ownerId: 'u1', version: 1 }],
    deferPlatformTaskJob: async () => {},
    claimPlatformTask: async () => actor,
    pulsePlatformTask: vi.fn(async () => {
      const step = pulseScript[pulseCalls++];
      return step ? step() : {};
    }),
    platformTaskContext: async () => ({
      task: { id: 't-hb', name: 'hb', instructions: 'check', mode: 'read', state: 'running', waitingProposalIds: [], expiresAt: new Date(Date.now() + 60_000).toISOString() },
      locale: 'zh-CN',
      requiresRead: false,
      steps: [],
      decisions: [],
    }),
    platformTaskDailyRoom: async () => true,
    releasePlatformTask: vi.fn(async () => {}),
  } as unknown as MistRepository;

  const worker = new MistPlatformTaskWorker(mockRepo, {
    complete,
    makeCredential: () => 'tok',
    configured: () => true,
    pulseMs: 10,
    tickMs: 3_600_000,
    onError: code => errors.push(code),
  });
  workers.push(worker);
  worker.start(3_600_000);
  await worker.tick();
  await vi.waitFor(() => expect(abortSeen).toBe(true), { timeout: 2000 });
  releaseModel(tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: 'ok' }));
  await worker.settled();

  expect(pulseCalls).toBe(6);
  expect(errors.filter(e => e === 'PLATFORM_TASK_HEARTBEAT_RETRY')).toHaveLength(4);
  expect(errors.filter(e => e === 'PLATFORM_TASK_HEARTBEAT_FAILED')).toHaveLength(1);

  // Definitive lease failure aborts on the very first failure.
  const defErrors: string[] = [];
  let defAbort = false;
  let defPulses = 0;
  let releaseDef!: (value: string) => void;
  const defGate = new Promise<string>(resolve => { releaseDef = resolve; });
  const defWorker = new MistPlatformTaskWorker({
    ...mockRepo,
    pulsePlatformTask: vi.fn(async () => {
      defPulses++;
      throw Object.assign(new Error('lease revoked'), { code: 'AGENT_TASK_LEASE_INVALID', status: 401 });
    }),
  } as unknown as MistRepository, {
    complete: async input => {
      input.signal?.addEventListener('abort', () => { defAbort = true; }, { once: true });
      return defGate;
    },
    makeCredential: () => 'tok',
    configured: () => true,
    pulseMs: 10,
    tickMs: 3_600_000,
    onError: code => defErrors.push(code),
  });
  workers.push(defWorker);
  defWorker.start(3_600_000);
  await defWorker.tick();
  await vi.waitFor(() => expect(defAbort).toBe(true), { timeout: 2000 });
  releaseDef(tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: 'ok' }));
  await defWorker.settled();
  expect(defPulses).toBe(1);
  expect(defErrors).toEqual(['PLATFORM_TASK_HEARTBEAT_FAILED']);
});

it('W88-Fix-C isolates deferPlatformTaskJob errors so other tenants still check conditions and start', async () => {
  const errors: string[] = [];
  const started: string[] = [];
  const checked: string[] = [];
  const { MistPlatformTaskWorker } = await import('./platformTaskWorker');
  const badCond = { workspaceId: 'ws-bad', taskId: 'c-bad', ownerId: 'u1', version: 1, exhausted: true, scanCursor: { createdAt: '2026-01-01T00:00:00.000Z', id: 'c-bad' } };
  const goodCond = { workspaceId: 'ws-good', taskId: 'c-good', ownerId: 'u2', version: 1, waitingCondition: true, scanCursor: { createdAt: '2026-01-01T00:00:01.000Z', id: 'c-good' } };
  const badJob = { workspaceId: 'ws-bad', taskId: 't-bad', ownerId: 'u1', version: 1, exhausted: true };
  const goodJob = { workspaceId: 'ws-good', taskId: 't-good', ownerId: 'u2', version: 1 };
  const worker = new MistPlatformTaskWorker({
    duePlatformTaskConditions: async () => [badCond, goodCond],
    duePlatformTasks: async () => [badJob, goodJob],
    checkPlatformTaskCondition: async job => { checked.push(job.taskId); },
    deferPlatformTaskJob: async job => { if (job.workspaceId === 'ws-bad') throw new Error('db blip'); },
  } as unknown as MistRepository, {
    complete: async () => '',
    makeCredential: () => 'tok',
    tickMs: 3_600_000,
    onError: code => errors.push(code),
  });
  vi.spyOn(worker as any, 'perform').mockImplementation(async (job: any) => { started.push(job.taskId); });
  workers.push(worker);
  worker.start(3_600_000);
  await worker.tick();
  await worker.settled();

  expect(checked).toEqual(['c-good']);
  expect(started).toEqual(['t-good']);
  expect(errors).toEqual(['PLATFORM_TASK_DEFER_FAILED', 'PLATFORM_TASK_DEFER_FAILED']);
});

it('W88-Fix-C redacts credential keys and isError text, and handles reserveAgentTaskRequest returning false safely', async () => {
  const actor = {
    userId: 'u1',
    roles: [],
    permissions: ['orders:read', 'orders:write'],
    departmentIds: [],
    actorKind: 'agent',
    agentMode: 'operate',
    agentSessionId: 's1',
    agentTaskLease: { workspaceId: 'ws-1', taskId: 't-1', runId: 'run-12345678', mode: 'operate' },
  } as any;
  const mockRepo = {
    platformTaskReadRequirements: vi.fn(async () => ({ beforeFinish: false, beforeWrite: false })),
    reserveAgentTaskRequest: vi.fn(async () => true),
    getForAgent: vi.fn(async () => ({ workspace: { id: 'ws-1', revision: 5, state: {} }, actor })),
    receipt: vi.fn(async () => { throw Object.assign(new Error('not found'), { code: 'NOT_FOUND', status: 404 }); }),
    execute: vi.fn(async () => ({
      receipt: {
        requestId: 'mcp-req-exec-key',
        revision: 6,
        result: { 'sk-keyleak987654': 'Bearer valleak12345678', normal: 'ok' },
      },
      replayed: false,
    })),
  } as any;
  const execStep = {
    id: 'step-exec-key',
    at: new Date().toISOString(),
    plan: { name: 'bambook_execute', arguments: { requestId: 'req-exec-key', command: { type: 'email.flag', payload: { id: 'm1', flag: 'starred', value: true } } } },
  } as any;
  const execOut = await invokePlatformTaskTool(mockRepo, actor, execStep) as any;
  expect(JSON.stringify(execOut)).not.toMatch(/sk-keyleak987654|valleak12345678/);
  expect(execOut.receipt.result['<redacted>']).toBe('<redacted>');

  // Non-execute tool returning false from reserveAgentTaskRequest must reject blind replay and emit code.
  const readErrors: string[] = [];
  const readRepo = {
    ...mockRepo,
    reserveAgentTaskRequest: vi.fn(async () => false),
  } as any;
  const readStep = { id: 'step-read-dup', at: new Date().toISOString(), plan: { name: 'bambook_query', arguments: {} } } as any;
  const readOut = await invokePlatformTaskTool(readRepo, actor, readStep, { onError: code => readErrors.push(code) }) as any;
  expect(readOut.error).toBe(true);
  expect(readErrors).toEqual(['PLATFORM_TASK_READ_REPLAY']);

  // Execute tool returning false from reserveAgentTaskRequest still replays idempotent receipt and emits observability code.
  const execErrors: string[] = [];
  const replayOut = await invokePlatformTaskTool(readRepo, actor, execStep, { onError: code => execErrors.push(code) }) as any;
  expect(replayOut.error).toBeUndefined();
  expect(execErrors).toEqual(['PLATFORM_TASK_OPERATION_REPLAY']);

  // Tool isError message containing credentials is redacted.
  const errStep = { id: 'step-err-1', at: new Date().toISOString(), plan: { name: 'bambook_get', arguments: { type: 'email', id: 'x' } } } as any;
  const errRepo = {
    ...mockRepo,
    reserveAgentTaskRequest: vi.fn(async () => true),
    getForAgent: vi.fn(async () => { throw Object.assign(new Error('bad token Bearer err_secret_999999'), { status: 400 }); }),
  } as any;
  const errOut = await invokePlatformTaskTool(errRepo, actor, errStep) as any;
  expect(errOut.error).toBe(true);
  expect(errOut.message).not.toContain('err_secret_999999');
  expect(errOut.message).toContain('<redacted>');
});

it('W88-Fix-C red-team: preserves parallel read order on partial replay, guards onError/late pulse, handles key collisions/Date/depth, and uses instance runnableCursor', async () => {
  // 1. BLOCKER #1: [stepA, stepB] with stepB reserved===false must still return [stepA, stepB] order.
  const actor = {
    userId: 'u1',
    roles: [],
    permissions: ['orders:read', 'orders:write'],
    departmentIds: [],
    actorKind: 'agent',
    agentMode: 'operate',
    agentSessionId: 's1',
    agentTaskLease: { workspaceId: 'ws-1', taskId: 't-1', runId: 'run-12345678', mode: 'operate' },
  } as any;
  const replayCodes: string[] = [];
  const parallelRepo = {
    platformTaskReadRequirements: vi.fn(async () => ({ beforeFinish: false, beforeWrite: false })),
    reserveAgentTaskRequest: vi.fn(async (_a: any, operation: string) => !operation.startsWith('step-b')),
    getForAgent: vi.fn(async () => ({ workspace: { id: 'ws-1', revision: 1, state: { orders: [] } }, actor })),
    recordAgentTaskReadsBatch: vi.fn(async () => {}),
  } as any;
  const stepA = { id: 'step-a', at: new Date().toISOString(), plan: { name: 'bambook_query', arguments: {} } } as any;
  const stepB = { id: 'step-b', at: new Date().toISOString(), plan: { name: 'bambook_query', arguments: {} } } as any;
  const parallelOut = await invokeParallelReadSteps(parallelRepo, actor, [stepA, stepB], undefined, code => replayCodes.push(code));
  expect(parallelOut.map(entry => entry.id)).toEqual(['step-a', 'step-b']);
  expect((parallelOut[0].result as any).error).toBeUndefined();
  expect((parallelOut[1].result as any).error).toBe(true);
  expect(replayCodes).toEqual(['PLATFORM_TASK_READ_REPLAY']);

  // 2. BLOCKER #2 + SHOULD_FIX #2: definitive error codes abort BEFORE calling onError, and throwing onError never breaks worker.
  const { MistPlatformTaskWorker } = await import('./platformTaskWorker');
  const fatalCases: Array<{ code?: string; status?: number }> = [
    { code: 'AGENT_TASK_EXPIRED' },
    { code: 'AGENT_TASK_BUDGET' },
    { code: 'AGENT_TASK_NOT_READY' },
    { code: 'INVALID_INPUT' },
    { code: 'P2025' },
    { status: 400 },
    { status: 404 },
  ];
  for (const fatal of fatalCases) {
    let signalAtOnError: boolean | undefined;
    let modelSignal!: AbortSignal;
    let release!: (v: string) => void;
    const gate = new Promise<string>(resolve => { release = resolve; });
    let abortSeen = false;
    const worker = new MistPlatformTaskWorker({
      duePlatformTaskConditions: async () => [],
      duePlatformTasks: async () => [{ workspaceId: 'ws-f', taskId: 't-f', ownerId: 'u1', version: 1 }],
      deferPlatformTaskJob: async () => {},
      claimPlatformTask: async () => ({ userId: 'u1', agentTaskLease: { workspaceId: 'ws-f', taskId: 't-f', runId: 'r1', grantHash: 'h', serviceLease: {} } }),
      pulsePlatformTask: async () => { throw Object.assign(new Error('fatal'), fatal); },
      platformTaskContext: async () => ({
        task: { id: 't-f', name: 'f', instructions: 'x', mode: 'read', state: 'running', waitingProposalIds: [], expiresAt: new Date(Date.now() + 60_000).toISOString() },
        locale: 'zh-CN',
        requiresRead: false,
        steps: [],
        decisions: [],
      }),
      platformTaskDailyRoom: async () => true,
      releasePlatformTask: async () => {},
    } as unknown as MistRepository, {
      complete: async input => {
        modelSignal = input.signal!;
        modelSignal.addEventListener('abort', () => { abortSeen = true; }, { once: true });
        return gate;
      },
      makeCredential: () => 'tok',
      configured: () => true,
      pulseMs: 10,
      tickMs: 3_600_000,
      onError: () => {
        signalAtOnError = modelSignal?.aborted;
        throw new Error('observer boom');
      },
    });
    workers.push(worker);
    worker.start(3_600_000);
    await worker.tick();
    await vi.waitFor(() => expect(abortSeen).toBe(true), { timeout: 2000 });
    expect(signalAtOnError).toBe(true);
    release(tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: 'ok' }));
    await worker.settled();
  }

  // 3. NOTE #5: late-settling in-flight heartbeat after task finally does not report error.
  let rejectLatePulse!: (err: unknown) => void;
  const latePulsePromise = new Promise((_res, rej) => { rejectLatePulse = rej; });
  const lateErrors: string[] = [];
  let pulseFired = false;
  const lateWorker = new MistPlatformTaskWorker({
    duePlatformTaskConditions: async () => [],
    duePlatformTasks: async () => [{ workspaceId: 'ws-l', taskId: 't-l', ownerId: 'u1', version: 1 }],
    deferPlatformTaskJob: async () => {},
    claimPlatformTask: async () => ({ userId: 'u1', actorKind: 'agent', agentMode: 'read', agentSessionId: 's-l', agentTaskLease: { workspaceId: 'ws-l', taskId: 't-l', runId: 'r1', grantHash: 'h', serviceLease: {} } }),
    pulsePlatformTask: async () => { pulseFired = true; return latePulsePromise; },
    platformTaskContext: async () => ({
      task: { id: 't-l', name: 'l', instructions: 'x', mode: 'read', state: 'running', waitingProposalIds: [], expiresAt: new Date(Date.now() + 60_000).toISOString() },
      locale: 'zh-CN',
      requiresRead: false,
      steps: [],
      decisions: [],
    }),
    platformTaskDailyRoom: async () => true,
    savePlatformTaskPlan: async (_a: any, plan: any) => ({ id: 'step-late', at: new Date().toISOString(), plan }),
    platformTaskReadRequirements: async () => ({ beforeFinish: false, beforeWrite: false }),
    getAgentTask: async () => ({ state: 'running' }),
    agentTaskRuntime: async () => ({ state: 'succeeded' }),
    releasePlatformTask: async () => {},
  } as unknown as MistRepository, {
    complete: async () => {
      await vi.waitFor(() => expect(pulseFired).toBe(true), { timeout: 1000 });
      return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: 'done' });
    },
    makeCredential: () => 'tok',
    configured: () => true,
    pulseMs: 5,
    tickMs: 3_600_000,
    onError: code => lateErrors.push(code),
  });
  workers.push(lateWorker);
  lateWorker.start(3_600_000);
  await lateWorker.tick();
  await lateWorker.settled();
  rejectLatePulse(new Error('late transient error'));
  await new Promise(r => setTimeout(r, 20));
  expect(lateErrors).toEqual([]);

  // 4. SHOULD_FIX #3 + NOTE #2: Date preserved, colliding redacted keys suffixed #2, deep object capped, isError redacted before slice(0, 2000).
  const createdAt = new Date('2026-12-19T12:00:00.000Z');
  let deep: Record<string, unknown> = { leaf: 'sk-deepsecret123456' };
  for (let i = 0; i < 40; i++) deep = { nested: deep };
  const execRichRepo = {
    platformTaskReadRequirements: vi.fn(async () => ({ beforeFinish: false, beforeWrite: false })),
    reserveAgentTaskRequest: vi.fn(async () => true),
    getForAgent: vi.fn(async () => ({ workspace: { id: 'ws-1', revision: 1, state: {} }, actor })),
    receipt: vi.fn(async () => { throw Object.assign(new Error('not found'), { code: 'NOT_FOUND', status: 404 }); }),
    execute: vi.fn(async () => ({
      receipt: {
        requestId: 'mcp-rich',
        revision: 2,
        result: {
          at: createdAt,
          'sk-secretA123456': 'first',
          'sk-secretB123456': 'second',
          deep,
        },
      },
      replayed: false,
    })),
  } as any;
  const richStep = {
    id: 'step-rich',
    at: createdAt.toISOString(),
    plan: { name: 'bambook_execute', arguments: { requestId: 'req-rich', command: { type: 'email.flag', payload: { id: 'm1', flag: 'starred', value: true } } } },
  } as any;
  const richOut = await invokePlatformTaskTool(execRichRepo, actor, richStep) as any;
  expect(richOut.receipt.result.at).toBe(createdAt);
  expect(richOut.receipt.result['<redacted>']).toBe('first');
  expect(richOut.receipt.result['<redacted>#2']).toBe('second');
  expect(JSON.stringify(richOut)).not.toMatch(/sk-secretA123456|sk-secretB123456|sk-deepsecret123456/);

  const boundaryPrefix = 'x'.repeat(1989) + ' ';
  const boundaryErrRepo = {
    ...execRichRepo,
    getForAgent: vi.fn(async () => { throw Object.assign(new Error(`${boundaryPrefix}Bearer crossboundary_secret_12345`), { status: 400 }); }),
  } as any;
  const boundaryErrStep = { id: 'step-boundary', at: createdAt.toISOString(), plan: { name: 'bambook_get', arguments: { type: 'email', id: 'm1' } } } as any;
  const boundaryErrOut = await invokePlatformTaskTool(boundaryErrRepo, actor, boundaryErrStep) as any;
  expect(boundaryErrOut.error).toBe(true);
  expect(boundaryErrOut.message).toHaveLength(2000);
  expect(boundaryErrOut.message.slice(1990)).toBe('<redacted>');
  expect(boundaryErrOut.message).not.toContain('crossboundary');

  // 5. SHOULD_FIX #1: worker stores runnableCursor per instance and wraps on empty page.
  const seenAfters: Array<{ createdAt: string; id: string } | undefined> = [];
  const pageResponses = [
    { jobs: [], nextCursor: { createdAt: '2026-01-01T00:00:00.000Z', id: 'cur-1' } },
    { jobs: [], nextCursor: undefined },
    { jobs: [], nextCursor: undefined },
  ];
  const cursorWorker = new MistPlatformTaskWorker({
    duePlatformTaskConditions: async () => [],
    duePlatformTasks: async () => [],
    duePlatformTasksPage: async (_now: number, _take: number, after?: { createdAt: string; id: string }) => {
      seenAfters.push(after);
      return pageResponses.shift() ?? { jobs: [] };
    },
    deferPlatformTaskJob: async () => {},
  } as unknown as MistRepository, {
    complete: async () => '',
    makeCredential: () => 'tok',
    tickMs: 3_600_000,
  });
  workers.push(cursorWorker);
  cursorWorker.start(3_600_000);
  await cursorWorker.tick();
  await cursorWorker.tick();
  expect(seenAfters).toEqual([
    undefined,
    { createdAt: '2026-01-01T00:00:00.000Z', id: 'cur-1' },
    undefined,
  ]);
});

it('W118 pre-reads attachments with maxChars 8000, skips redundant dailyRoom tx on normal turns, and uses actor-scoped deduplicated prompt tools', async () => {
  const seenSystemPrompts: string[] = [];
  const complete = vi.fn(async (input: LlmCompletionInput) => {
    seenSystemPrompts.push(String(input.systemPrompt));
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已核对附件与只读权限。' });
  });
  const f = await fixture(complete, { mode: 'read' });
  const dailyRoomSpy = vi.spyOn(f.repository, 'platformTaskDailyRoom');
  f.worker.start(3_600_000);

  const task = await f.create('platform');
  await f.drain();

  expect(await f.current(task.id)).toMatchObject({ state: 'succeeded' });
  expect(dailyRoomSpy).toHaveBeenCalledTimes(0);
  expect(seenSystemPrompts[0]).toContain('可用对象类型：');
  expect(seenSystemPrompts[0]).not.toContain('"bambook_execute"');
  expect(seenSystemPrompts[0]).not.toContain('"bambook_preview"');
  expect(seenSystemPrompts[0].match(/"payable_bill"/g) ?? []).toHaveLength(0);
  expect(seenSystemPrompts[0].match(/"order_line"/g) ?? []).toHaveLength(0);

  // Verify restricted non-owner role (ai:chat + orders:read only) prunes unauthorized tools & object types from systemPrompt
  const { MistPlatformTaskWorker } = await import('./platformTaskWorker');
  const restrictedPrompts: string[] = [];
  const restrictedWorker = new MistPlatformTaskWorker({
    duePlatformTaskConditions: async () => [],
    duePlatformTasks: async () => [],
    pulsePlatformTask: async () => {},
    claimPlatformTask: async () => ({
      userId: 'u-ro-worker',
      actorKind: 'agent',
      agentSessionId: 's-ro-worker',
      agentMode: 'read',
      agentExecutor: 'platform',
      authorizationLoaded: true,
      roles: [],
      permissions: ['ai:chat', 'orders:read'],
      agentTaskLease: { workspaceId: 'w-ro', taskId: 't-ro', runId: 'run-ro', grantHash: 'h', serviceLease: {} as any },
    }),
    platformTaskContext: async () => ({
      task: {
        id: 't-ro',
        name: '受限只读',
        instructions: '查订单',
        mode: 'read',
        state: 'running',
        waitingProposalIds: [],
      },
      locale: 'zh-CN',
      requiresRead: false,
      steps: [],
      decisions: [],
      dailyRoom: true,
      actor: {
        userId: 'u-ro-worker',
        actorKind: 'agent',
        agentSessionId: 's-ro-worker',
        agentMode: 'read',
        authorizationLoaded: true,
        roles: [],
        permissions: ['ai:chat', 'orders:read'],
        agentTaskLease: { workspaceId: 'w-ro', taskId: 't-ro', runId: 'run-ro' },
      } as any,
    }),
    savePlatformTaskPlan: async (_actor: any, plan: any) => ({ id: 'step-ro', at: new Date().toISOString(), plan }),
    releasePlatformTask: async () => {},
  } as unknown as MistRepository, {
    complete: async (input: LlmCompletionInput) => {
      restrictedPrompts.push(String(input.systemPrompt));
      return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已核对。' });
    },
    makeCredential: () => 'tok',
    configured: () => true,
  });
  workers.push(restrictedWorker);
  restrictedWorker.start(3_600_000);
  try {
    await (restrictedWorker as any).perform(
      { workspaceId: 'w-ro', taskId: 't-ro', ownerId: 'u-ro-worker' },
      new AbortController(),
    ).catch(() => {});
  } finally {
    await restrictedWorker.stop();
  }
  expect(restrictedPrompts).toHaveLength(1);
  const restrictedToolsSection = restrictedPrompts[0].slice(restrictedPrompts[0].indexOf('可用对象类型：'));
  expect(restrictedToolsSection).toContain('可用对象类型：');
  expect(restrictedToolsSection).toContain('order');
  expect(restrictedToolsSection).toContain('"bambook_get_orders"');
  expect(restrictedToolsSection).not.toContain('payable_bill');
  expect(restrictedToolsSection).not.toContain('"bambook_fabric_cost_calc"');
  expect(restrictedToolsSection).not.toContain('"bambook_mail_receiving"');

  // Verify attachment pre-read uses 8000-char window
  const savedPlans: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const attachmentWorker = new MistPlatformTaskWorker({
    duePlatformTaskConditions: async () => [],
    duePlatformTasks: async () => [],
    pulsePlatformTask: async () => {},
    claimPlatformTask: async () => ({
      userId: 'u-att',
      actorKind: 'agent',
      agentSessionId: 's-att',
      agentMode: 'read',
      agentExecutor: 'platform',
      authorizationLoaded: true,
      permissions: ['ai:chat', 'orders:read'],
      agentTaskLease: { workspaceId: 'w-att', taskId: 't-att', runId: 'run-1234', grantHash: 'h', serviceLease: {} as any },
    }),
    platformTaskContext: async () => ({
      task: {
        id: 't-att',
        name: '附件预读',
        instructions: '读附件',
        mode: 'read',
        state: 'running',
        waitingProposalIds: [],
        attachments: [{ id: 'file-1', name: 'spec.txt', mimeType: 'text/plain', size: 10000 }],
      },
      locale: 'zh-CN',
      requiresRead: false,
      steps: [],
      decisions: [],
      dailyRoom: true,
    }),
    savePlatformTaskPlan: async (_actor: any, plan: any) => {
      savedPlans.push(plan);
      return { id: 'step-att', at: new Date().toISOString(), plan };
    },
    releasePlatformTask: async () => {},
  } as unknown as MistRepository, {
    complete: async () => '',
    makeCredential: () => 'tok',
    configured: () => true,
  });
  workers.push(attachmentWorker);
  attachmentWorker.start(3_600_000);
  try {
    await (attachmentWorker as any).perform(
      { workspaceId: 'w-att', taskId: 't-att', ownerId: 'u-att' },
      new AbortController(),
    ).catch(() => {});
  } finally {
    await attachmentWorker.stop();
  }
  expect(savedPlans[0]).toEqual({ name: 'bambook_file_text', arguments: { fileId: 'file-1', maxChars: 8000 } });
});

it('W151-P1-5: retries MODEL_PLAN_SCOPE once with sanitized forbidden-field hint and retries MODEL_PLAN_INVALID with structural category without echoing raw text', async () => {
  const seenRetries: string[] = [];
  const completeScope = vi.fn()
    .mockResolvedValueOnce(tool('bambook_get', { workspaceId: 'ws-secret-999', taskId: 'task-secret-888', type: 'order', id: 'so-1' }))
    .mockImplementationOnce(async (input: LlmCompletionInput) => {
      seenRetries.push(String(input.messages.at(-1)?.content ?? ''));
      return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已移除越权作用域参数并完成。' });
    });
  const f1 = await fixture(completeScope);
  f1.worker.start(3_600_000);
  const t1 = await f1.create('platform');
  await f1.drain();
  expect(completeScope).toHaveBeenCalledTimes(2);
  expect(seenRetries[0]).toContain('MODEL_PLAN_SCOPE');
  expect(seenRetries[0]).toContain('workspaceId');
  expect(seenRetries[0]).toContain('taskId');
  expect(seenRetries[0]).not.toContain('ws-secret-999');
  expect(seenRetries[0]).not.toContain('task-secret-888');
  expect((await f1.current(t1.id)).state).toBe('succeeded');

  const seenInvalid: string[] = [];
  const completeInvalid = vi.fn()
    .mockResolvedValueOnce('{"name":"bambook_task","arguments":{"action":"invalid_action","secret":"sk-proj-DO-NOT-ECHO-123456"}}')
    .mockImplementationOnce(async (input: LlmCompletionInput) => {
      seenInvalid.push(String(input.messages.at(-1)?.content ?? ''));
      return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已按提示修复计划 JSON。' });
    });
  const f2 = await fixture(completeInvalid);
  f2.worker.start(3_600_000);
  const t2 = await f2.create('platform');
  await f2.drain();
  expect(completeInvalid).toHaveBeenCalledTimes(2);
  expect(seenInvalid[0]).toContain('MODEL_PLAN_INVALID');
  expect(seenInvalid[0]).toContain('bambook_task');
  expect(seenInvalid[0]).not.toContain('sk-proj-DO-NOT-ECHO-123456');
  expect(seenInvalid[0]).not.toContain('invalid_action');
  expect((await f2.current(t2.id)).state).toBe('succeeded');
});

it('W163-P2-1: recordAgentTaskReadsBatch acquires FOR UPDATE lock before reading taskRecord and preserves concurrent source updates', async () => {
  const f = await fixture(async () => tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: 'ok' }), { mode: 'read' });
  f.worker.start(3_600_000);
  const orderA = f.workspace.state.orders[0].id;
  const orderB = f.workspace.state.orders[1].id;
  const task = await f.create('platform');
  const taskActor = await f.repository.claimPlatformTask(
    { workspaceId: f.workspace.id, taskId: task.id, ownerId: 'local-operator', version: task.version },
    'w-lock',
    f.local.agentDelegation.makeTaskCredential,
  );
  expect(taskActor).toBeTruthy();
  const { workspace: snapshot } = await f.repository.getForAgent(taskActor!, f.workspace.id);

  // 1. Assert FOR UPDATE lock strictly precedes taskRecord read in recordAgentTaskReadsBatch.
  const ops: string[] = [];
  const origTx = f.local.database.$transaction.bind(f.local.database);
  const taskKey = TASK_PREFIX + task.id;
  const txSpy = vi.spyOn(f.local.database, '$transaction').mockImplementation(async (fn: any, ...rest: any[]) => {
    return origTx(async (db: any) => {
      const origRaw = db.$queryRawUnsafe.bind(db);
      const origFindUnique = db.mistCommandReceipt.findUnique.bind(db.mistCommandReceipt);
      db.$queryRawUnsafe = async (sql: string, ...params: unknown[]) => {
        if (String(sql).includes('FOR UPDATE') && params[1] === taskKey) ops.push('lock');
        return origRaw(sql, ...params);
      };
      db.mistCommandReceipt = {
        ...db.mistCommandReceipt,
        findUnique: async (args: any) => {
          if (args?.where?.workspaceId_requestId?.requestId === taskKey) ops.push('read');
          return origFindUnique(args);
        },
      };
      return fn(db);
    }, ...rest);
  });

  await f.repository.recordAgentTaskReadsBatch(
    taskActor!,
    f.workspace.id,
    [{ object: { type: 'order', id: orderA, data: f.workspace.state.orders[0], truncated: false } }],
    snapshot,
  );
  txSpy.mockRestore();

  const firstLockIdx = ops.indexOf('lock');
  // Note: taskAccess runs assertTaskLease (unlocked read) first, then lockTaskRecord, then taskRecord read.
  const firstReadAfterLockIdx = ops.indexOf('read', firstLockIdx + 1);
  expect(firstLockIdx).toBeGreaterThanOrEqual(0);
  expect(firstReadAfterLockIdx).toBeGreaterThan(firstLockIdx);

  // 2. Simulate concurrent batch read update arriving before lock completes: both orderA and orderB must persist.
  let injectedConcurrent = false;
  const raceSpy = vi.spyOn(f.local.database, '$transaction').mockImplementation(async (fn: any, ...rest: any[]) => {
    return origTx(async (db: any) => {
      const origRaw = db.$queryRawUnsafe.bind(db);
      db.$queryRawUnsafe = async (sql: string, ...params: unknown[]) => {
        if (!injectedConcurrent && String(sql).includes('FOR UPDATE') && params[1] === taskKey) {
          injectedConcurrent = true;
          // Simulate another transaction committing orderB source before this transaction acquires the row lock.
          const current = await taskRecord(db, f.workspace.id, task.id);
          await db.mistCommandReceipt.updateMany({
            where: { id: current.row.id, workspaceId: f.workspace.id },
            data: {
              result: {
                revision: 0,
                __agentTask: {
                  ...current.value,
                  version: current.value.version + 1,
                  sources: [
                    ...current.value.sources,
                    { path: 'orders', id: orderB, partial: false, coverage: [], observedRevision: snapshot.revision },
                  ],
                },
              },
            },
          });
        }
        return origRaw(sql, ...params);
      };
      return fn(db);
    }, ...rest);
  });

  const orderC = f.workspace.state.orders[2]?.id ?? orderA;
  await f.repository.recordAgentTaskReadsBatch(
    taskActor!,
    f.workspace.id,
    [{ object: { type: 'order', id: orderC, data: f.workspace.state.orders[2] ?? f.workspace.state.orders[0], truncated: false } }],
    snapshot,
  );
  raceSpy.mockRestore();

  expect(injectedConcurrent).toBe(true);
  const finalSources = (await origTx(async (db: any) => taskRecord(db, f.workspace.id, task.id))).value.sources;
  expect(finalSources.some((s: any) => s.path === 'orders' && s.id === orderA)).toBe(true);
  expect(finalSources.some((s: any) => s.path === 'orders' && s.id === orderB)).toBe(true);
  expect(finalSources.some((s: any) => s.path === 'orders' && s.id === orderC)).toBe(true);

  // W164-NIT-3: mismatched workspaceId must fail closed with FORBIDDEN (403), even for empty payloads.
  await expect(
    f.repository.recordAgentTaskReadsBatch(
      taskActor!,
      '00000000-0000-4000-8000-00000000dead',
      [{ object: { type: 'order', id: orderA, data: f.workspace.state.orders[0], truncated: false } }],
      snapshot,
    ),
  ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
  await expect(
    f.repository.recordAgentTaskReadsBatch(
      taskActor!,
      '00000000-0000-4000-8000-00000000dead',
      [],
      snapshot,
    ),
  ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
});

it('W165 P2-9 & NIT-12: pauses draft batch before non-draft step and matches taskId exactly when aborting runs containing colons', async () => {
  const baseValues = {
    name: '连续草稿校验', customer: 'Cedar & Crown', style: 'ST-PAUSE-1', season: '', category: '',
    spec: '', fabric: '', size: '', color: '', qty: '', unit: 'm', targetPrice: '', leadTime: '', notes: '',
  };
  let turn = 0;
  let customerId = '';
  const complete = vi.fn(async () => {
    turn++;
    if (turn === 1) {
      return JSON.stringify({
        progress: '草稿后夹杂读取动作',
        calls: [
          { name: 'bambook_execute', arguments: { command: { type: 'development.saveDraft', payload: { values: baseValues, fileIds: [] } } } },
          { name: 'bambook_get', arguments: { type: 'customer', id: customerId } },
          { name: 'bambook_execute', arguments: { command: { type: 'development.saveDraft', payload: { values: { ...baseValues, style: 'ST-PAUSE-2' }, fileIds: [] } } } },
        ],
      });
    }
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: 'ok' });
  });
  const f = await fixture(complete);
  customerId = f.workspace.state.customers[0].id;
  f.worker.start(3_600_000);
  const task = await f.create('platform');
  await f.drain();
  const afterPause = await f.current(task.id);
  expect(afterPause.state).toBe('waiting_human');
  expect(afterPause.waitingProposalIds).toHaveLength(1);
  expect(complete).toHaveBeenCalledTimes(1);

  // NIT-12: abortTaskById must match stored entry.taskId directly (independent of ':' in workspaceId or taskId)
  const ctrlColon = new AbortController();
  const ctrlExact = new AbortController();
  const ctrlWsColon = new AbortController();
  const runsMap: Map<string, any> = (f.worker as any).runs;
  runsMap.set('ws-1:foo:bar', { taskId: 'foo:bar', abort: ctrlColon, done: Promise.resolve() });
  runsMap.set('ws-2:bar', { taskId: 'bar', abort: ctrlExact, done: Promise.resolve() });
  runsMap.set('ws:3:baz', { taskId: 'baz', abort: ctrlWsColon, done: Promise.resolve() });
  expect(f.worker.abortTaskById('bar')).toBe(1);
  expect(ctrlColon.signal.aborted).toBe(false);
  expect(ctrlExact.signal.aborted).toBe(true);
  expect(ctrlWsColon.signal.aborted).toBe(false);
  expect(f.worker.abortTaskById('foo:bar')).toBe(1);
  expect(ctrlColon.signal.aborted).toBe(true);
  expect(f.worker.abortTaskById('3:baz')).toBe(0);
  expect(ctrlWsColon.signal.aborted).toBe(false);
  expect(f.worker.abortTaskById('baz')).toBe(1);
  expect(ctrlWsColon.signal.aborted).toBe(true);
  runsMap.delete('ws-1:foo:bar');
  runsMap.delete('ws-2:bar');
  runsMap.delete('ws:3:baz');
});

it('W169: formatMcpReply ignores truncated hint for non-object and array safeData', () => {
  const step = { id: 's1', plan: { name: 'bambook_list', arguments: {} } } as any;
  const arrWithTruncated = Object.assign([{ id: '1' }], { truncated: true });
  for (const val of [null, 'plain-text', 42, true, arrWithTruncated, ['a', 'b']]) {
    const out = formatMcpReply(step, { result: { structuredContent: val } }, true);
    expect(out).toEqual({ ok: true, data: val, raw: val });
  }
  const objTruncated = { items: [{ id: '1' }], truncated: true };
  const outObj = formatMcpReply(step, { result: { structuredContent: objTruncated } }, true);
  expect(outObj).toEqual({
    ok: true,
    data: { items: [{ id: '1' }], truncated: true, readHint: '结果未列全，不算回源读取；用bambook_get读取要核对的具体对象。' },
    raw: objTruncated,
  });
  const nullProtoTruncated = Object.assign(Object.create(null), { items: [{ id: '1' }], truncated: true });
  const outNullProto = formatMcpReply(step, { result: { structuredContent: nullProtoTruncated } }, true);
  expect(outNullProto).toEqual({
    ok: true,
    data: { items: [{ id: '1' }], truncated: true, readHint: '结果未列全，不算回源读取；用bambook_get读取要核对的具体对象。' },
    raw: nullProtoTruncated,
  });
});

it('W169: createSharedReadSnapshotRepo clears pending after rejection so the next call retries', async () => {
  const snap = { workspace: { id: 'ws-1', revision: 1 } } as any;
  const getForAgent = vi.fn()
    .mockRejectedValueOnce(new Error('transient read error'))
    .mockResolvedValueOnce(snap);
  const reader = createSharedReadSnapshotRepo({ getForAgent } as unknown as MistRepository, {} as any, 'ws-1');

  await expect(reader.mcpRepository.getForAgent({} as any, 'ws-1')).rejects.toThrow('transient read error');
  expect(reader.getSnapshot()).toBeUndefined();
  expect(getForAgent).toHaveBeenCalledTimes(1);

  const firstOk = await reader.mcpRepository.getForAgent({} as any, 'ws-1');
  expect(firstOk).toBe(snap);
  expect(reader.getSnapshot()).toBe(snap);
  expect(getForAgent).toHaveBeenCalledTimes(2);

  // Once resolved, subsequent calls reuse the cached snapshot.
  const secondOk = await reader.mcpRepository.getForAgent({} as any, 'ws-1');
  expect(secondOk).toBe(snap);
  expect(getForAgent).toHaveBeenCalledTimes(2);
});

it('Track C P0-4: awaits releasePlatformTask before emitting SSE done, supports greeting fast-path, scrubs tool/permission labels, and renders actorContext & virtual reads safely', async () => {
  // 1. Greeting/identity classifier positive & negative boundaries (deduplicated from xiaozhuPersona)
  expect(isSimpleGreetingOrIdentityQuestion('你好')).toBe(true);
  expect(isSimpleGreetingOrIdentityQuestion('你好，你叫什么名字？')).toBe(true);
  expect(isSimpleGreetingOrIdentityQuestion('你能做什么')).toBe(true);
  expect(isSimpleGreetingOrIdentityQuestion('我是谁')).toBe(true);
  expect(isSimpleGreetingOrIdentityQuestion('我叫什么')).toBe(true);
  expect(isSimpleGreetingOrIdentityQuestion('我是什么岗位')).toBe(true);
  expect(isSimpleGreetingOrIdentityQuestion('我在哪家公司')).toBe(true);
  expect(isSimpleGreetingOrIdentityQuestion('今天几号')).toBe(true);
  expect(isSimpleGreetingOrIdentityQuestion('谢谢')).toBe(true);
  expect(isSimpleGreetingOrIdentityQuestion('Who are you?')).toBe(true);
  expect(isSimpleGreetingOrIdentityQuestion('你好，帮我查一下本月订单')).toBe(false);
  expect(isSimpleGreetingOrIdentityQuestion('今天几号交货的订单有多少？')).toBe(false);
  expect(isSimpleGreetingOrIdentityQuestion('怎么创建发票？')).toBe(false);

  // 2. scrubProgressLabel & toolStatusLabel remove internal tool names and raw permission codes
  expect(scrubProgressLabel('先调用 bambook_query 校验 orders:write 与 sensitive:cost 权限')).toBe('先调用 查询业务记录 校验 对应业务权限 与 对应业务权限 权限');
  expect(toolStatusLabel({ name: 'bambook_query', arguments: {}, progress: '通过 bambook_get 核对 pricing:admin 权限' })).toBe('通过 核对单据详情 核对 对应业务权限 权限');
  expect(toolStatusLabel({ name: 'bambook_query', arguments: {} })).not.toMatch(/bambook_/);

  // 3. Greeting fast-path finishes in 1 LLM call on plain-text reply without MODEL_PLAN_INVALID retry,
  //    systemPrompt identifies 小竹 and forbids vendor/tool/internal-field leaks, and actorContext sits alongside task in facts.
  const capturedInputs: LlmCompletionInput[] = [];
  const completeGreeting = vi.fn(async (input: LlmCompletionInput) => {
    capturedInputs.push(input);
    return '你好，我是 Bambook 的个人工作助手「小竹」，可以帮你查询订单、核对单据和准备业务草稿。';
  });
  const f1 = await fixture(completeGreeting, { mode: 'read' });
  const origContext = f1.repository.platformTaskContext.bind(f1.repository);
  vi.spyOn(f1.repository, 'platformTaskContext').mockImplementation(async (actorArg, opts) => ({
    ...(await origContext(actorArg, opts)),
    actorContext: { userName: '林测试', roleLabels: ['业务主管'], departments: ['外贸一部'], companyName: '测试纺织有限公司' },
  } as any));
  f1.worker.start(3_600_000);
  const { item: greetTask } = (await f1.human.post(f1.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: '问候', instructions: '你好，你叫什么名字？',
  }).expect(201)).body;
  await f1.drain();
  expect(completeGreeting).toHaveBeenCalledTimes(1);
  expect(capturedInputs[0].systemPrompt).toContain('你是「小竹」');
  expect(capturedInputs[0].systemPrompt).toContain('Xiaozhu');
  expect(capturedInputs[0].systemPrompt).toContain('严禁说自己没有名字');
  expect(capturedInputs[0].systemPrompt).toContain('三种协作方式');
  expect(capturedInputs[0].systemPrompt).toContain('effectiveStatus');
  const greetMsg = String(capturedInputs[0].messages[0].content);
  const greetFacts = JSON.parse(greetMsg.slice(greetMsg.indexOf('{"task":')));
  expect(Object.keys(greetFacts).slice(0, 2)).toEqual(['task', 'actorContext']);
  expect(greetFacts.actorContext).toEqual({
    userName: '林测试',
    roleLabels: ['业务主管'],
    departments: ['外贸一部'],
    companyName: '测试纺织有限公司',
  });
  expect(await f1.current(greetTask.id)).toMatchObject({
    state: 'succeeded',
    result: '你好，我是 Bambook 的个人工作助手「小竹」，可以帮你查询订单、核对单据和准备业务草稿。',
  });

  // 4. SSE retry lifecycle fix (Track C P0-4 + Wave E1 P1-2):
  //    - Transient retry (queued) MUST persist releasePlatformTask BEFORE clearing/setting retry status and MUST NOT emit done/tombstone (keeps SSE alive for retry).
  const events: string[] = [];
  const f2 = await fixture(async () => { throw new Error('MODEL_UNAVAILABLE'); }, { mode: 'read' });
  const origRelease = f2.repository.releasePlatformTask.bind(f2.repository);
  vi.spyOn(f2.repository, 'releasePlatformTask').mockImplementation(async (actorArg, issue) => {
    await new Promise(resolve => setTimeout(resolve, 25));
    const res = await origRelease(actorArg, issue);
    events.push('release_persisted');
    return res;
  });
  f2.worker.start(3_600_000);
  const { item: raceTask } = (await f2.human.post(f2.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: '竞态核验', instructions: '帮我查询当前订单进度。',
  }).expect(201)).body;
  const raceKey = `${f2.workspace.id}:${raceTask.id}`;
  const unsub = platformTaskStream.subscribe(raceKey, ev => {
    if (ev.type === 'done') events.push('sse_done');
    if (ev.type === 'status' && ev.label.includes('稍后自动重试')) events.push('sse_retry_status');
  });
  try {
    await f2.drain();
  } finally {
    unsub();
  }
  expect(events).toEqual(['release_persisted', 'sse_retry_status']);
  expect(platformTaskStream.isTombstoned(raceKey)).toBe(false);
  const afterRace = await f2.current(raceTask.id);
  expect(afterRace.state).toBe('queued');
  expect(afterRace.checkpoint).toContain('小竹服务暂时繁忙');

  // 5. Virtual read types (pending_review / todo_task / workspace_member / company_settings_summary) succeed inside platform task without 403
  let vStep = 0;
  const f3 = await fixture(async () => {
    vStep++;
    if (vStep === 1) {
      return JSON.stringify({
        calls: [
          { name: 'bambook_query', arguments: { type: 'pending_review' } },
          { name: 'bambook_query', arguments: { type: 'todo_task' } },
          { name: 'bambook_query', arguments: { type: 'workspace_member' } },
          { name: 'bambook_query', arguments: { type: 'company_settings_summary' } },
        ],
      });
    }
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已核对四类虚拟只读对象。' });
  }, { mode: 'read' });
  f3.worker.start(3_600_000);
  const { item: virtualTask } = (await f3.human.post(f3.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: '核对待办与审批', instructions: '帮我查待审批、待办、团队成员和公司基础设置。',
  }).expect(201)).body;
  await f3.drain();
  expect(await f3.current(virtualTask.id)).toMatchObject({ state: 'succeeded', result: '已核对四类虚拟只读对象。' });
});

it('W2-A: uses slim fast-path prompt, gates fabric calc detail, keeps systemPrompt stable when answerRule appears in facts, raises default concurrency to 8, and caches accessView / scopes proposal scan', async () => {
  // 1) resolveDefaultAgentConcurrency defaults to 8 and clamps BAMBOOK_AGENT_CONCURRENCY to 1..16
  expect(resolveDefaultAgentConcurrency({})).toBe(8);
  expect(resolveDefaultAgentConcurrency({ BAMBOOK_AGENT_CONCURRENCY: '12' })).toBe(12);
  expect(resolveDefaultAgentConcurrency({ BAMBOOK_AGENT_CONCURRENCY: '99' })).toBe(16);
  expect(resolveDefaultAgentConcurrency({ BAMBOOK_AGENT_CONCURRENCY: '0' })).toBe(8);
  expect(resolveDefaultAgentConcurrency({ BAMBOOK_AGENT_CONCURRENCY: '-3' })).toBe(8);
  expect(resolveDefaultAgentConcurrency({ BAMBOOK_AGENT_CONCURRENCY: '1' })).toBe(1);

  // 2) Greeting & manual fast-paths use slim prompt (< 1500 chars) without full tool JSON schemas; normal & fabric-calc prompts behave cleanly
  const promptsByTask: Record<string, string[]> = {};
  let currentLabel = '';
  const complete = vi.fn(async (input: LlmCompletionInput) => {
    (promptsByTask[currentLabel] ??= []).push(input.systemPrompt);
    if (currentLabel === 'question_kv' && promptsByTask[currentLabel].length === 1) {
      return tool('bambook_task', { action: 'question', question: '请提供目标客户名。' });
    }
    if (currentLabel === 'question_kv' && promptsByTask[currentLabel].length === 2) {
      const content = String(input.messages[0].content);
      const facts = JSON.parse(content.slice(content.indexOf('{"task":')));
      expect(typeof facts.answerRule).toBe('string');
      expect(Object.keys(facts).slice(-3)).toEqual(['answerRule', 'businessClock', 'clock']);
      return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已收到答复并完成总结。' });
    }
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '已完成处理。' });
  });
  const f = await fixture(complete);
  f.worker.start(3_600_000);

  // Greeting fast-path
  currentLabel = 'greeting';
  await f.human.post(f.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: '问候', instructions: '你好',
  }).expect(201);
  await f.drain();
  expect(promptsByTask.greeting[0].length).toBeLessThan(1500);
  expect(promptsByTask.greeting[0]).not.toContain('"bambook_execute"');
  expect(promptsByTask.greeting[0]).not.toContain('"bambook_fabric_cost_calc"');

  // Manual preload fast-path
  currentLabel = 'manual';
  await f.human.post(f.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: '手册问路', instructions: '请简述面料工艺核价、维护原料参考价及生成报价的操作路径。',
  }).expect(201);
  await f.drain();
  expect(promptsByTask.manual[0].length).toBeLessThan(1500);
  expect(promptsByTask.manual[0]).toContain('facts.manualGuides');
  expect(promptsByTask.manual[0]).not.toContain('"bambook_execute"');

  // Normal business query: compact DSL, zero-count skip rule, fixed key order, NO bambook_preview, NO fabric calc detail
  currentLabel = 'normal';
  await f.human.post(f.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: '查订单', instructions: '帮我查一下当前在手订单和应收情况。',
  }).expect(201);
  await f.drain();
  expect(promptsByTask.normal[0]).toContain('严禁对计数为0');
  expect(promptsByTask.normal[0]).toContain('键序固定：name在前、arguments在后');
  expect(promptsByTask.normal[0]).not.toContain('"bambook_preview"');
  expect(promptsByTask.normal[0]).not.toContain('overridePricePerKg');

  // Fabric cost query: expands fabric calc nested detail
  currentLabel = 'fabric';
  await f.human.post(f.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: '面料核价', instructions: '帮我用核价标准测算米克重500、纱支20的面料成本。',
  }).expect(201);
  await f.drain();
  expect(promptsByTask.fabric[0]).toContain('overridePricePerKg');
  expect(promptsByTask.fabric[0].length).toBeGreaterThan(promptsByTask.normal[0].length);

  // KV stability: question -> answer sets requiresReadBeforeWrite=true, yet systemPrompt stays 100% byte-identical across turns
  currentLabel = 'question_kv';
  const qTask = (await f.human.post(f.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: '缺料提问', instructions: '帮我核对新客户报价条件。',
  }).expect(201)).body.item;
  await f.drain();
  const waitingQ = await f.current(qTask.id);
  expect(waitingQ.state).toBe('waiting_human');
  await f.human.post(`${f.base}/agent-tasks/${qTask.id}/answer`).send({
    requestId: randomUUID(),
    version: waitingQ.version,
    questionId: waitingQ.questions[0].id,
    answer: '客户是模拟欧洲买家',
  }).expect(200);
  await f.drain();
  expect(promptsByTask.question_kv).toHaveLength(2);
  expect(promptsByTask.question_kv[0]).toBe(promptsByTask.question_kv[1]);

  // 3) P0-3 repository verification: accessView caches per (row, actor, ceiling, revision) and prepareTaskProposalAccess scopes to c.id
  const repoAny = f.repository as any;
  const localActor = await f.local.actorForProfile('local-operator');
  const loaded = await f.local.database.$transaction(async (db: any) =>
    repoAny.own(db, localActor, f.workspace.id),
  );
  const v1 = repoAny.accessView(loaded.row, loaded.actor);
  const v2 = repoAny.accessView(loaded.row, loaded.actor);
  expect(v2).toBe(v1);
  // Different permissionCeiling MUST NOT hit the unconstrained cache entry
  const vRestricted = repoAny.accessView(loaded.row, { ...loaded.actor, permissionCeiling: ['orders:read'] });
  expect(vRestricted).not.toBe(v1);
  // Higher revision MUST NOT hit stale cache entry
  const vBumped = repoAny.accessView({ ...loaded.row, revision: loaded.row.revision + 1 }, loaded.actor);
  expect(vBumped).not.toBe(v1);

  // Scoped prepareTaskProposalAccess(db, row, actor, taskId) skips unrelated historical task proposals
  const findManySpy = vi.fn(async () => []);
  const fakeDb = { mistCommandReceipt: { findMany: findManySpy } };
  const rowWithHistProposals = {
    ...loaded.row,
    state: {
      ...loaded.row.state,
      agentProposals: [
        { id: 'prop-old-1', taskId: 'task-old-1', ownerId: loaded.actor.userId, state: 'confirmed', command: { type: 'order.create', payload: {} }, summary: [] },
        { id: 'prop-old-2', taskId: 'task-old-2', ownerId: loaded.actor.userId, state: 'rejected', command: { type: 'order.create', payload: {} }, summary: [] },
      ],
    },
  };
  await repoAny.prepareTaskProposalAccess(fakeDb, rowWithHistProposals, loaded.actor, 'task-new-no-proposals');
  expect(findManySpy).not.toHaveBeenCalled();
  await repoAny.prepareTaskProposalAccess(fakeDb, rowWithHistProposals, loaded.actor, 'task-old-1');
  expect(findManySpy).toHaveBeenCalledTimes(1);
  expect(findManySpy.mock.calls[0][0].where.requestId.in).toEqual([TASK_PREFIX + 'task-old-1']);
});

it('W3-A P1-1: dispatches wake(hint) directly via claimPlatformTask bypassing full scans, bounds hintQueue & condition slice, passes repository hints, and strengthens zero-count SYSTEM rule', async () => {
  // 1) Direct wake(hint) bypasses duePlatformTasks / duePlatformTaskConditions and preserves owner fairness
  const { MistPlatformTaskWorker } = await import('./platformTaskWorker');
  const dueTasks = vi.fn(async () => []);
  const dueConditions = vi.fn(async () => []);
  const claimed: string[] = [];
  const gates = new Map<string, () => void>();
  const claimPlatformTask = vi.fn(async (job: any) => {
    claimed.push(`${job.ownerId}:${job.taskId}@v${job.version}`);
    await new Promise<void>(resolve => { gates.set(job.taskId, resolve); });
    return null;
  });
  const worker = new MistPlatformTaskWorker(
    { duePlatformTasks: dueTasks, duePlatformTaskConditions: dueConditions, claimPlatformTask, deferPlatformTaskJob: vi.fn(async () => {}) } as unknown as MistRepository,
    { complete: async () => '', makeCredential: () => '', tickMs: 3_600_000, concurrency: 2 },
  );
  workers.push(worker);
  worker.start(0);
  await new Promise(resolve => setTimeout(resolve, 20));
  dueTasks.mockClear();
  dueConditions.mockClear();

  // Fill 2 slots immediately via wake(hint), then queue 3 hints from 2 owners + 1 duplicate with higher version
  worker.wake({ workspaceId: 'ws-1', taskId: 't-a1', ownerId: 'owner-a', version: 1 });
  worker.wake({ workspaceId: 'ws-1', taskId: 't-a2', ownerId: 'owner-a', version: 1 });
  worker.wake({ workspaceId: 'ws-1', taskId: 't-a3', ownerId: 'owner-a', version: 1 });
  worker.wake({ workspaceId: 'ws-1', taskId: 't-b1', ownerId: 'owner-b', version: 1 });
  worker.wake({ workspaceId: 'ws-1', taskId: 't-b1', ownerId: 'owner-b', version: 2 }); // dedup + version bump

  await vi.waitFor(() => expect(claimed).toHaveLength(2));
  expect(dueTasks).not.toHaveBeenCalled();
  expect(dueConditions).not.toHaveBeenCalled();

  // Release t-a1 -> owner-b (0 active) MUST beat owner-a (1 active), with deduped version 2!
  gates.get('t-a1')?.();
  await vi.waitFor(() => expect(claimed).toHaveLength(3));
  expect(claimed[2]).toBe('owner-b:t-b1@v2');
  expect(dueTasks).not.toHaveBeenCalled();
  expect(dueConditions).not.toHaveBeenCalled();

  // Release remaining runs
  gates.get('t-a2')?.();
  await vi.waitFor(() => expect(claimed).toHaveLength(4));
  expect(claimed[3]).toBe('owner-a:t-a3@v1');
  gates.get('t-b1')?.();
  gates.get('t-a3')?.();
  await worker.settled();

  // 2) hintQueue stays bounded at 128 when saturated
  const blockedClaim = vi.fn(async (job: any) => {
    await new Promise<void>(resolve => { gates.set('cap:' + job.taskId, resolve); });
    return null;
  });
  const boundedWorker = new MistPlatformTaskWorker(
    { duePlatformTasks: vi.fn(async () => []), duePlatformTaskConditions: vi.fn(async () => []), claimPlatformTask: blockedClaim, deferPlatformTaskJob: vi.fn(async () => {}) } as unknown as MistRepository,
    { complete: async () => '', makeCredential: () => '', tickMs: 3_600_000, concurrency: 1 },
  );
  workers.push(boundedWorker);
  boundedWorker.start(0);
  await new Promise(resolve => setTimeout(resolve, 20));
  boundedWorker.wake({ workspaceId: 'ws-cap', taskId: 'slot-0', ownerId: 'u0', version: 1 });
  for (let i = 1; i <= 160; i++) {
    boundedWorker.wake({ workspaceId: 'ws-cap', taskId: `queued-${i}`, ownerId: 'u0', version: 1 });
  }
  expect((boundedWorker as any).hintQueue.size).toBe(128);
  gates.get('cap:slot-0')?.();
  await boundedWorker.stop();

  // 3) tick() slices duePlatformTaskConditions to max 10 items and yields after 150ms budget so runnable tasks aren't starved
  const conditionTakeArgs: number[] = [];
  let checkedConditions = 0;
  let runnableStarted = false;
  const slicedWorker = new MistPlatformTaskWorker(
    {
      duePlatformTaskConditions: async (_now: number, take: number) => {
        conditionTakeArgs.push(take);
        return Array.from({ length: take }, (_, idx) => ({
          workspaceId: 'ws-slice',
          taskId: `cond-${idx}`,
          ownerId: 'u1',
          version: 1,
          waitingCondition: true,
          scanCursor: { createdAt: '2026-12-22T00:00:00Z', id: `cond-${idx}` },
        }));
      },
      checkPlatformTaskCondition: async () => {
        checkedConditions++;
        await new Promise(resolve => setTimeout(resolve, 45));
      },
      duePlatformTasks: async () => [{ workspaceId: 'ws-slice', taskId: 'new-chat', ownerId: 'u2', version: 1 }],
      claimPlatformTask: async (job: any) => {
        if (job.taskId === 'new-chat') runnableStarted = true;
        return null;
      },
      deferPlatformTaskJob: async () => {},
    } as unknown as MistRepository,
    { complete: async () => '', makeCredential: () => '', tickMs: 3_600_000, concurrency: 2 },
  );
  workers.push(slicedWorker);
  slicedWorker.start(3_600_000);
  await slicedWorker.tick();
  await slicedWorker.settled();
  expect(conditionTakeArgs[0]).toBe(10);
  expect(checkedConditions).toBeLessThan(10);
  expect(runnableStarted).toBe(true);

  // 4) repository.ts wakeQueuedPlatformTask passes structured hint on create/answer/resume, and SYSTEM enforces explicit-module zero-count rule
  const wakeHints: any[] = [];
  let capturedSystemPrompt = '';
  const completeSpy = vi.fn(async (input: LlmCompletionInput) => {
    capturedSystemPrompt = input.systemPrompt;
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: 'ok' });
  });
  const f = await fixture(completeSpy);
  f.repository.setPlatformTaskRuntime(() => f.worker.available, undefined, hint => wakeHints.push(hint));
  f.worker.start(3_600_000);
  const created = (await f.human.post(f.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: '核对报价', instructions: '帮我查一下全部报价记录。',
  }).expect(201)).body.item;
  expect(wakeHints.at(-1)).toMatchObject({ workspaceId: f.workspace.id, taskId: created.id, ownerId: created.ownerId });
  expect(wakeHints.at(-1)?.version).toBeUndefined();
  await f.drain();
  expect(capturedSystemPrompt).toContain('即使问题显式点名了某模块');
  expect(capturedSystemPrompt).toContain('直接结论为0条，绝不再调用bambook_query空查');
});

it('W5-A P1-2: detects repeated error and no-progress read loops (warn at 3, break at 5) and exits gracefully instead of burning 200 turns', async () => {
  // 1) Unit checks for detectPlatformTaskLoop
  const errSteps = Array.from({ length: 3 }, (_, i) => ({
    id: `e-${i}`, at: `2026-12-22T00:00:0${i}Z`,
    plan: { name: 'bambook_get', arguments: { type: 'order', id: 'missing-id' } },
    result: { error: true, message: 'NOT_FOUND' },
  }));
  expect(detectPlatformTaskLoop(errSteps)).toMatchObject({ status: 'warn', kind: 'error', count: 3, toolName: 'bambook_get' });
  const errSteps5 = [
    ...errSteps,
    { id: 'e-3', at: '2026-12-22T00:00:03Z', plan: { name: 'bambook_get', arguments: { type: 'order', id: 'missing-id' } }, result: { error: true, message: 'NOT_FOUND' } },
    { id: 'e-4', at: '2026-12-22T00:00:04Z', plan: { name: 'bambook_get', arguments: { type: 'order', id: 'missing-id' } }, result: { error: true, message: 'NOT_FOUND' } },
  ];
  expect(detectPlatformTaskLoop(errSteps5)).toMatchObject({ status: 'break', kind: 'error', count: 5 });

  const readSteps3 = Array.from({ length: 3 }, (_, i) => ({
    id: `r-${i}`, at: `2026-12-22T00:00:0${i}Z`,
    plan: { name: 'bambook_query', arguments: { type: 'order', q: 'empty' } },
    result: { revision: 1, results: [] },
  }));
  expect(detectPlatformTaskLoop(readSteps3)).toMatchObject({ status: 'warn', kind: 'read', count: 3 });

  // 2) End-to-end worker breaks an infinite error loop cleanly into failed (<= 6 turns) and injects loopGuard at turn 4
  const seenPrompts: string[] = [];
  const completeErrLoop = vi.fn(async (input: LlmCompletionInput) => {
    seenPrompts.push(JSON.stringify(input.messages));
    return tool('bambook_get', { type: 'order', id: 'non-existent-order-id' });
  });
  const f1 = await fixture(completeErrLoop);
  f1.worker.start(3_600_000);
  const t1 = (await f1.human.post(f1.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: '死循环报错测试', instructions: '查不存在的订单',
  }).expect(201)).body.item;
  await f1.drain();
  const afterErr = await f1.current(t1.id);
  expect(afterErr.state).toBe('failed');
  expect(completeErrLoop).toHaveBeenCalledTimes(5);
  expect(seenPrompts.some(p => p.includes('loopGuard'))).toBe(true);

  // 3) End-to-end worker breaks an infinite identical no-progress read loop cleanly into waiting_human question
  const completeReadLoop = vi.fn(async () => tool('bambook_query', { type: 'order', q: 'loop-no-hit' }));
  const f2 = await fixture(completeReadLoop);
  f2.worker.start(3_600_000);
  const t2 = (await f2.human.post(f2.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: '重复空查熔断测试', instructions: '一直查同一条件',
  }).expect(201)).body.item;
  await f2.drain();
  const afterRead = await f2.current(t2.id);
  expect(afterRead.state).toBe('waiting_human');
  expect(afterRead.questions.length).toBeGreaterThan(0);
  expect(completeReadLoop).toHaveBeenCalledTimes(5);
});

it('W7-B1 P0-1/P1-5/P1-8: injects unified Xiaozhu identity (zh/en), enriched actorContext without perm codes, and 16000 maxChars for spreadsheet pre-read', async () => {
  // 1) Spreadsheet pre-read gets 16000 maxChars while non-spreadsheet keeps 8000
  const savedPlans: any[] = [];
  const { MistPlatformTaskWorker } = await import('./platformTaskWorker');
  const xlsWorker = new MistPlatformTaskWorker({
    duePlatformTaskConditions: async () => [],
    duePlatformTasks: async () => [],
    pulsePlatformTask: async () => {},
    claimPlatformTask: async () => ({
      userId: 'u-xls', actorKind: 'agent', agentSessionId: 's-xls',
      roles: ['sales'], permissions: ['ai:chat', 'orders:read'], authorizationLoaded: true,
      agentExecutor: 'platform', agentMode: 'read',
      agentTaskLease: { workspaceId: 'w-xls', taskId: 't-xls', runId: 'r-xls', grantHash: 'h', serviceLease: {} as any },
    }),
    platformTaskContext: async () => ({
      task: {
        id: 't-xls', name: '核对PO表格', instructions: '读取随附 Excel PO 表', state: 'running', mode: 'read',
        expiresAt: new Date(Date.now() + 60_000).toISOString(), waitingProposalIds: [],
        attachments: [
          { id: 'f-xlsx', name: 'purchase-order.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 2048 },
          { id: 'f-txt', name: 'notes.txt', mimeType: 'text/plain', size: 512 },
        ],
      },
      locale: 'zh-CN', hasTaskHistory: false, requiresRead: false, steps: [], decisions: [], dailyRoom: true,
    }),
    savePlatformTaskPlanBatch: async (_actor: any, plans: any[]) => {
      savedPlans.push(...plans);
      return plans.map((plan, idx) => ({ id: `step-s-${idx}`, at: new Date().toISOString(), plan }));
    },
    releasePlatformTask: async () => {},
  } as unknown as MistRepository, {
    complete: async () => '',
    makeCredential: () => 'tok',
    configured: () => true,
  });
  workers.push(xlsWorker);
  xlsWorker.start(3_600_000);
  try {
    await (xlsWorker as any).perform({ workspaceId: 'w-xls', taskId: 't-xls', ownerId: 'u-xls' }, new AbortController()).catch(() => {});
  } finally {
    await xlsWorker.stop();
  }
  expect(savedPlans).toEqual([
    { name: 'bambook_file_text', arguments: { fileId: 'f-xlsx', maxChars: 16000 } },
    { name: 'bambook_file_text', arguments: { fileId: 'f-txt', maxChars: 8000 } },
  ]);

  // 2) Enriched actorContext carries primaryRole & businessLines and strips leaked permission codes; en-US gets English unified identity
  const seenInputs: LlmCompletionInput[] = [];
  const fEn = await fixture(async (input: LlmCompletionInput) => {
    seenInputs.push(input);
    return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: 'Done.' });
  }, { mode: 'read' });
  const origCtx = fEn.repository.platformTaskContext.bind(fEn.repository);
  vi.spyOn(fEn.repository, 'platformTaskContext').mockImplementation(async (actorArg, opts) => ({
    ...(await origCtx(actorArg, opts)),
    locale: 'en-US',
    actorContext: {
      userName: 'Alex orders:write',
      primaryRole: 'Department Manager',
      roleLabels: ['Department Manager', 'Sales'],
      departments: ['Apparel Team A'],
      businessLines: ['面料业务', '全公司业务范围'],
      companyName: 'Demo Textile Co.',
    },
  } as any));
  fEn.worker.start(3_600_000);
  await fEn.human.post(fEn.base + '/personal-agent/tasks').send({
    requestId: randomUUID(), name: 'Check orders', instructions: 'Check current orders status.',
  }).expect(201);
  await fEn.drain();
  expect(seenInputs[0].systemPrompt).toContain('Identity: You are Xiaozhu (Chinese name: 小竹)');
  expect(seenInputs[0].systemPrompt).toContain('3 collaboration modes');
  expect(seenInputs[0].systemPrompt).toContain('Full-Page Xiaozhu Background Task');
  const msgText = String(seenInputs[0].messages[0].content);
  const facts = JSON.parse(msgText.slice(msgText.indexOf('{"task":')));
  expect(facts.actorContext).toEqual({
    userName: 'Alex',
    primaryRole: 'Department Manager',
    roleLabels: ['Department Manager', 'Sales'],
    departments: ['Apparel Team A'],
    businessLines: ['面料业务', '全公司业务范围'],
    companyName: 'Demo Textile Co.',
  });
  expect(JSON.stringify(facts.actorContext)).not.toContain('orders:write');

  // W7-B1 RT P1-1: Compound business requests MUST NOT match isSimpleGreetingOrIdentityQuestion
  const { isSimpleGreetingOrIdentityQuestion } = await import('./xiaozhuPersona');
  for (const businessPrompt of [
    '今天几号，顺便看下有哪些待审',
    '今天几号？对了，帮我看下本周出货计划',
    '你叫什么，顺便帮我看下本月回款',
    '你叫什么，帮我看下应收账款',
    '你好，你能帮我做什么？顺便帮我看下待审核',
    '你叫什么？帮我把刚才的草稿确认一下',
    'Who am I? Also get pending approvals',
    "What is today's date? Send the draft to Alex",
  ]) {
    expect(isSimpleGreetingOrIdentityQuestion(businessPrompt), `should not short-circuit: ${businessPrompt}`).toBe(false);
  }
  for (const purePrompt of [
    '你好',
    '谢谢小竹',
    '你叫什么名字？',
    '我是谁，今天几号？',
    'What is your name?',
    "What's today's date?",
  ]) {
    expect(isSimpleGreetingOrIdentityQuestion(purePrompt), `should short-circuit: ${purePrompt}`).toBe(true);
  }
});
