import { beforeEach, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { MemoryMistDatabase } from './__tests__/support';
import { createIdentity, identityRecord, identityView, issueServiceKey, revokeServiceKey } from './agentIdentities';
import { acknowledgePlatformStep, answerTaskQuestion, askTaskQuestion, assertTaskLease, changeTask, checkTaskCondition, checkpointTask, claimTask, createTask, finishTask, finishTaskSession, heartbeatTask, issueTaskControl, parkTaskForPendingProposals, releasePlatformTask, releaseTaskSession, reserveTaskStep, savePlatformPlan, saveTaskSources, settleTaskProposal, taskRecord, taskView, waitTaskForProposal, waitTaskUntil, type AgentTaskLease } from './agentTasks';
import type { AgentActor } from './agentDelegation';
import type { TokenPayload } from '../auth/service';
import {advanceTaskSources, agentDailyUsage, duePlatformTasks, duePlatformTasksPage, listTasks, personalTaskActivity, personalTaskActivityCandidates, platformTaskUsage, TASK_FIELD, TASK_HASH, TASK_PREFIX} from './agentTasks';

let db: MemoryMistDatabase, actor: TokenPayload, service: AgentActor, workspaceId: string, identityId: string, taskId: string;
let now: number;
const make = (w: string, t: string, r: string, n: string) => [w,t,r,n].join('.');
const digest = (v: string) => createHash('sha256').update(v).digest('hex');
const tx = <T>(fn: (db: any) => Promise<T>) => db.$transaction(fn);
beforeEach(async () => {
  db = new MemoryMistDatabase(); workspaceId = randomUUID(); now = Date.parse('2026-11-01T00:00:00Z');
  actor = { userId: 'owner', displayName: '业务员', permissions: ['users:write','ai:chat','orders:read','orders:write'], roles: [], departmentIds: [], authorizationLoaded: true, credentialVersion: 'cv' } as TokenPayload;
  const identity = await tx(d => createIdentity(d, actor, workspaceId, { id: randomUUID(), name: '业务助理', ownerId: actor.userId, mode: 'operate' }, { id: actor.userId, name: actor.displayName! }, now)); identityId = identity.id;
  await tx(d => issueServiceKey(d, actor, workspaceId, identityId, { requestId: randomUUID(), version: identity.version }, (_w,_i,g) => 'test-key-' + g, now));
  const task = await tx(d => createTask(d, actor, workspaceId, { requestId: randomUUID(), identityId, name: '核对订单', instructions: '核对当前授权订单，任何变更先交本人确认。' }, now)); taskId = task.id;
  const c = (await tx(d => taskRecord(d, workspaceId, taskId))).value;
  service = { ...actor, actorKind: 'agent', agentIdentity: { id: identityId, name: '业务助理' }, agentMode: 'operate', agentSessionId: identityId, agentWorkspaceId: workspaceId, agentServiceLease: c.authority } as AgentActor;
});
async function claim(requestId = randomUUID(), workerId = 'worker') {
  const result = await tx(d => claimTask(d, service, workspaceId, taskId, { requestId, workerId }, make, now, []));
  const c = (await tx(d => taskRecord(d, workspaceId, taskId))).value;
  return { result, lease: { taskId, workspaceId, runId: c.lease!.id, grantHash: digest(result.token!), serviceLease: c.authority } as AgentTaskLease };
}
it('projects only current public tool activity and drops credential-like strings', async () => {
  const saved = (await tx(d => taskRecord(d, workspaceId, taskId))).value;
  const view = {
    ...taskView(saved, actor, now), state:'running' as const, executionStage:'tool' as const,
    trail:[{at:saved.createdAt,kind:'read' as const,label:'读取附件 样品.pdf',progress:'已经核对订单交期',completed:false}],
  };
  expect(personalTaskActivity(view)).toEqual({
    id:taskId,name:'核对订单',state:'running',executionStage:'tool',currentStep:'读取附件 样品.pdf',
  });
  expect(personalTaskActivity({
    ...view,name:'请使用 sk-test-secret-1234',trail:[{...view.trail[0],label:'aft1.private-cursor',progress:'bms1_private'}],
  })).toEqual({id:taskId,name:'小竹任务',state:'running',executionStage:'tool'});
  for (const leaked of ['x_bms1_secret_token', 'x_sk-test-secret-1234', 'x_SK-12345678', 'x_bma1.dot_token', 'x_aft1.private-cursor', 'x_Bearer abcdefgh1234', 'ERR_bms1_token']) {
    expect(personalTaskActivity({
      ...view,name:leaked,trail:[{...view.trail[0],label:leaked}],
    })).toEqual({id:taskId,name:'小竹任务',state:'running',executionStage:'tool'});
  }
  expect(personalTaskActivity({
    ...view,name:'risk-management 核对',trail:[{...view.trail[0],label:'处理 desk-overview123'}],
  })).toEqual({id:taskId,name:'risk-management 核对',state:'running',executionStage:'tool',currentStep:'处理 desk-overview123'});
  for (const benign of ['draft1.pdf', 'Draft1_v2.xlsx', '处理 draft1.pdf 报价单', 'craft1_sample']) {
    expect(personalTaskActivity({
      ...view,name:benign,trail:[{...view.trail[0],label:benign}],
    })).toEqual({id:taskId,name:benign,state:'running',executionStage:'tool',currentStep:benign});
  }
  expect(personalTaskActivity({...view,state:'waiting_time'})).toBeUndefined();
});
it('persists exact intent references separately from actual task reads and distinguishes same-label identity in idempotency',async()=>{
 const requestId=randomUUID(),input={requestId,identityId,name:'同名资料',instructions:'核对同名资料'};
 const created=await tx(d=>(createTask as any)(d,actor,workspaceId,input,now,undefined,undefined,[{kind:'orders',id:'order-A'}]));
 const saved=(await tx(d=>taskRecord(d,workspaceId,created.id))).value;
 expect(saved).toMatchObject({intentRefs:[{kind:'orders',id:'order-A'}],sources:[]});expect(taskView(saved,actor,now).intentRefs).toEqual([{kind:'orders',id:'order-A'}]);expect(taskView(saved,actor,now,false)).not.toHaveProperty('intentRefs');
 await expect(tx(d=>(createTask as any)(d,actor,workspaceId,input,now,undefined,undefined,[{kind:'orders',id:'order-B'}]))).rejects.toMatchObject({status:409});
});
it('keeps the legacy creation hash and row shape unchanged when references are absent or empty',async()=>{
 const requestId=randomUUID(),input={requestId,identityId,name:'旧任务',instructions:'核对订单'};
 const first=await tx(d=>createTask(d,actor,workspaceId,input,now));const second=await tx(d=>(createTask as any)(d,actor,workspaceId,input,now,undefined,undefined,[]));expect(second.id).toBe(first.id);
 const saved=(await tx(d=>taskRecord(d,workspaceId,first.id))).value;expect(saved).not.toHaveProperty('intentRefs');expect(saved.lastInputHash).toBe(digest(JSON.stringify([identityId,input.name,input.instructions])));
});
it('reports stale platform heartbeat and expired lease independently of model waiting',async()=>{
 await claim();
 const saved=(await tx(d=>taskRecord(d,workspaceId,taskId))).value;
 const task={...saved,executor:'platform' as const,platform:{steps:[],nextRunAt:saved.lease!.expiresAt}};
 expect(taskView(task,actor,now+19_999)).not.toHaveProperty('runnerStatus');
 expect(taskView(task,actor,now+20_000)).toMatchObject({state:'running',runnerStatus:'heartbeat_stale'});
 expect(taskView(task,actor,saved.lease!.expiresAt)).toMatchObject({state:'queued',runnerStatus:'awaiting_reclaim'});
 expect(taskView(task,actor,now+20_000,false)).not.toHaveProperty('runnerStatus');
 const resumed={...task,lease:{...task.lease!,heartbeatAt:now+30_000,expiresAt:now+120_000}};
 expect(taskView(resumed,actor,now+31_000)).not.toHaveProperty('runnerStatus');
});

const conditionTarget={type:'order',id:'source-order'},preparedCondition=()=>({...conditionTarget,label:'SO-1',hash:'server-full-read-hash'});
it('aggregates platform usage by actual Shanghai month at both UTC boundaries',async()=>{
 const start=Date.parse('2026-10-01T00:00:00Z'),identity=await tx(d=>createIdentity(d,actor,workspaceId,{id:randomUUID(),name:'月度核对',ownerId:actor.userId,mode:'read'},{id:actor.userId,name:actor.displayName!},start));
 await tx(d=>issueServiceKey(d,actor,workspaceId,identity.id,{requestId:randomUUID(),version:identity.version},(_w,_i,g)=>'month-key-'+g,start));
 for(const at of ['2026-10-31T15:59:59.999Z','2026-10-31T16:00:00.000Z','2026-11-30T15:59:59.999Z','2026-11-30T16:00:00.000Z'])await tx(d=>createTask(d,actor,workspaceId,{requestId:randomUUID(),identityId:identity.id,name:'月度核对',instructions:'只读核对本人业务。',executor:'platform'},Date.parse(at)));
 expect(await tx(d=>platformTaskUsage(d,workspaceId,'2026-10',actor.userId))).toMatchObject([{tasks:1}]);
 expect(await tx(d=>platformTaskUsage(d,workspaceId,'2026-11',actor.userId))).toMatchObject([{tasks:2}]);
 expect(await tx(d=>platformTaskUsage(d,workspaceId,'2026-12',actor.userId))).toMatchObject([{tasks:1}]);
 expect(await tx(d=>platformTaskUsage(d,workspaceId,'2026-11','another-owner'))).toEqual([]);
});
it('checks a condition on a bounded cadence without a lease or runtime charge, then requires the exact original full read',async()=>{
 const first=await claim();now+=5000;const requestId=randomUUID(),input={requestId,delaySeconds:120,condition:conditionTarget,summary:'等待原订单变化。'};
 const waiting=await tx(d=>waitTaskUntil(d,service,first.lease,input,now,preparedCondition));expect(waiting).toMatchObject({state:'waiting_condition',runtimeUsedMs:5000,waitingFor:{...conditionTarget,label:'SO-1'}});
 let checks=0;now+=29999;expect((await tx(d=>checkTaskCondition(d,actor,workspaceId,taskId,now,()=>{checks++;return false;}))).state).toBe('waiting_condition');expect(checks).toBe(0);
 now++;const unchanged=await tx(d=>checkTaskCondition(d,actor,workspaceId,taskId,now,()=>{checks++;return false;}));expect(unchanged.condition!.nextCheckAt).toBe(now+30000);expect(unchanged.runtimeUsedMs).toBe(5000);expect(unchanged.lease).toBeUndefined();
 now+=30000;const ready=await tx(d=>checkTaskCondition(d,actor,workspaceId,taskId,now,()=>true));expect(ready).toMatchObject({state:'queued',wakeReason:'changed',requiredRead:conditionTarget,runtimeUsedMs:5000});expect(ready.expiresAt).toBe(unchanged.expiresAt);expect(ready.condition).toBeUndefined();
 const run=await claim();await expect(tx(d=>finishTask(d,actor,run.lease,{requestId:randomUUID(),outcome:'succeeded',result:'旧资料不算已核对。'},now))).rejects.toMatchObject({code:'AGENT_TASK_READ_REQUIRED'});
 await tx(d=>saveTaskSources(d,actor,run.lease,[],now,{type:'order',id:'another-order'}));expect((await tx(d=>taskRecord(d,workspaceId,taskId))).value.requiredRead).toEqual(conditionTarget);
 await tx(d=>saveTaskSources(d,actor,run.lease,[],now,conditionTarget));
 const replay=await tx(d=>waitTaskUntil(d,service,run.lease,input,now,()=>{throw Error('The old baseline must not be rearmed');}));expect(replay).toMatchObject({state:'running',resumeAt:null,requiredRead:null});
 const ended=await tx(d=>finishTask(d,actor,run.lease,{requestId:randomUUID(),outcome:'succeeded',result:'已重新核对原订单。'},now));expect(ended.state).toBe('succeeded');
});
it('keeps condition and deadline through pause and control rotation, and treats a deadline as a reason to reread rather than a satisfied condition',async()=>{
 const first=await claim(),waiting=await tx(d=>waitTaskUntil(d,service,first.lease,{requestId:randomUUID(),delaySeconds:60,condition:conditionTarget,summary:'等待原订单变化。'},now,preparedCondition));
 const rotated=await tx(d=>issueTaskControl(d,actor,workspaceId,taskId,{requestId:randomUUID(),version:waiting.version},(w,t,g)=>[w,t,g].join('.'),now,[]));expect(rotated.item).toMatchObject({state:'waiting_condition',resumeAt:waiting.resumeAt});
 const paused=await tx(d=>changeTask(d,actor,workspaceId,taskId,'pause',{requestId:randomUUID(),version:rotated.item.version},now,[]));now+=61000;let checks=0;expect((await tx(d=>checkTaskCondition(d,actor,workspaceId,taskId,now,()=>{checks++;return true;}))).state).toBe('paused');
 const resumed=await tx(d=>changeTask(d,actor,workspaceId,taskId,'resume',{requestId:randomUUID(),version:paused.version},now,[]));expect(resumed.resumeAt).toBe(waiting.resumeAt);
 const expiredCondition=await tx(d=>checkTaskCondition(d,actor,workspaceId,taskId,now,()=>{checks++;return true;}));expect(expiredCondition).toMatchObject({state:'queued',wakeReason:'deadline',requiredRead:conditionTarget});expect(checks).toBe(0);
 const hidden=taskView(expiredCondition,{...actor,permissionCeiling:[]},now);expect(hidden.requiredRead).toBeNull();expect(hidden.waitingFor).toBeNull();expect(hidden.wakeReason).toBeUndefined();
});
it('stopping a condition permanently clears its schedule and never calls the business predicate afterward',async()=>{
 const first=await claim(),waiting=await tx(d=>waitTaskUntil(d,service,first.lease,{requestId:randomUUID(),delaySeconds:60,condition:conditionTarget,summary:'等待原订单变化。'},now,preparedCondition));
 const stopped=await tx(d=>changeTask(d,actor,workspaceId,taskId,'cancel',{requestId:randomUUID(),version:waiting.version},now,[]));expect(stopped).toMatchObject({state:'cancelled',waitingFor:null,resumeAt:null});now+=61000;
 expect((await tx(d=>checkTaskCondition(d,actor,workspaceId,taskId,now,()=>{throw Error('Stopped wait must not inspect business');}))).state).toBe('cancelled');await expect(claim()).rejects.toMatchObject({code:'AGENT_TASK_NOT_READY'});
});
it('an explicit early resume refreshes the check cadence without rearming the baseline or maximum deadline',async()=>{
 const first=await claim(),waiting=await tx(d=>waitTaskUntil(d,service,first.lease,{requestId:randomUUID(),delaySeconds:120,condition:conditionTarget,summary:'等待原订单变化。'},now,preparedCondition));
 const paused=await tx(d=>changeTask(d,actor,workspaceId,taskId,'pause',{requestId:randomUUID(),version:waiting.version},now,[]));now+=1000;const resumed=await tx(d=>changeTask(d,actor,workspaceId,taskId,'resume',{requestId:randomUUID(),version:paused.version},now,[]));expect(resumed).toMatchObject({state:'waiting_condition',resumeAt:waiting.resumeAt,nextCheckAt:new Date(now).toISOString()});
 const checked=await tx(d=>checkTaskCondition(d,actor,workspaceId,taskId,now,()=>false));expect(checked.condition).toMatchObject({hash:'server-full-read-hash',nextCheckAt:now+30000});expect(new Date(checked.resumeAt!).toISOString()).toBe(waiting.resumeAt);
});
it('can return a failed outcome when the changed original cannot be fully reread, without manufacturing a successful business result',async()=>{
 const first=await claim();await tx(d=>waitTaskUntil(d,service,first.lease,{requestId:randomUUID(),delaySeconds:60,condition:conditionTarget,summary:'等待原订单变化。'},now,preparedCondition));now+=30000;await tx(d=>checkTaskCondition(d,actor,workspaceId,taskId,now,()=>true));const run=await claim();
 const failed=await tx(d=>finishTask(d,actor,run.lease,{requestId:randomUUID(),outcome:'failed',result:'原资料无法完整读取，未继续办理。'},now));expect(failed.state).toBe('failed');expect(failed.requiredRead).toEqual(conditionTarget);
});
it.each([
  ['2026-11-30T23:59:00Z', '2026-11-31T00:01:00Z'],
  ['2027-02-28T23:59:00Z', '2027-02-29T00:01:00Z'],
  ['2028-02-29T23:59:00Z', '2028-02-30T00:01:00Z'],
])('rejects an impossible civil date near %s without silently scheduling its normalized successor', async (clock, until) => {
  now = Date.parse(clock);
  const identity = (await tx(d => identityRecord(d, workspaceId, identityId))).value;
  await tx(d => issueServiceKey(d, actor, workspaceId, identityId, { requestId: randomUUID(), version: identity.version }, (_w, _i, g) => 'new-key-' + g, now));
  const created = await tx(d => createTask(d, actor, workspaceId, { requestId: randomUUID(), identityId, name: '约定核对', instructions: '按约定时间核对。' }, now)); taskId = created.id;
  service.agentServiceLease = (await tx(d => taskRecord(d, workspaceId, taskId))).value.authority;
  const first = await claim(), original = (await tx(d => taskRecord(d, workspaceId, taskId))).value;
  // These normalize to a valid time inside the task TTL, so the ordinary TTL check cannot catch them.
  expect(Date.parse(until)).toBeGreaterThan(now + 30_000);
  expect(Date.parse(until)).toBeLessThan(original.expiresAt);
  await expect(tx(d => waitTaskUntil(d, service, first.lease, { requestId: randomUUID(), until, summary: '等待约定时间。' }, now))).rejects.toMatchObject({ code: 'INVALID_INPUT', message: '等待时间的日期或时区无效' });
  expect((await tx(d => taskRecord(d, workspaceId, taskId))).value).toEqual(original);
});
it('accepts an explicit offset and rejects invalid clock, offset and conflicting repeated waits', async () => {
  const first = await claim(), original = (await tx(d => taskRecord(d, workspaceId, taskId))).value;
  for (const until of ['2026-11-01T24:01:00Z', '2026-11-01T00:61:00Z', '2026-11-01T00:01:60Z', '2026-11-01T08:01:00+24:00', '2026-11-01T08:01:00+08:60']) {
    await expect(tx(d => waitTaskUntil(d, service, first.lease, { requestId: randomUUID(), until, summary: '等待' }, now))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  }
  expect((await tx(d => taskRecord(d, workspaceId, taskId))).value).toEqual(original);
  const requestId = randomUUID(), waiting = await tx(d => waitTaskUntil(d, service, first.lease, { requestId, until: '2026-11-01T08:01:00.123+08:00', summary: '等待约定时间。' }, now));
  expect(waiting.resumeAt).toBe('2026-11-01T00:01:00.123Z');
  now += 60_124; const next = await claim();
  await expect(tx(d => waitTaskUntil(d, service, next.lease, { requestId, until: '2026-11-01T08:02:00+08:00', summary: '等待约定时间。' }, now))).rejects.toMatchObject({ code: 'CONFLICT' });
  expect((await tx(d => taskRecord(d, workspaceId, taskId))).value.resumeAt).toBeUndefined();
});
it('does not renew authority or the task lifetime when a scheduled wait becomes due', async () => {
  const first = await claim();
  await tx(d => waitTaskUntil(d, service, first.lease, { requestId: randomUUID(), delaySeconds: 60, summary: '等待约定时间。' }, now));
  const waiting = (await tx(d => taskRecord(d, workspaceId, taskId))).value;
  await tx(d => revokeServiceKey(d, actor, workspaceId, identityId, { requestId: randomUUID() }, now));
  now += 60_000; await expect(claim()).rejects.toMatchObject({ code: 'AGENT_KEY_INVALID' });
  expect((await tx(d => taskRecord(d, workspaceId, taskId))).value).toEqual(waiting);
  now = waiting.expiresAt;
  expect(taskView(waiting, actor, now).state).toBe('expired');
});
it('releases a durable timed wait without charging its elapsed wall time or issuing an early lease',async()=>{
 const first=await claim(),original=(await tx(d=>taskRecord(d,workspaceId,taskId))).value;now+=5000;const waiting=await tx(d=>waitTaskUntil(d,service,first.lease,{requestId:randomUUID(),delaySeconds:60,summary:'到约定时间再核对。'},now));expect(waiting.state).toBe('waiting_time');expect(waiting.runtimeUsedMs).toBe(5000);expect(waiting.expiresAt).toBe(new Date(original.expiresAt).toISOString());
 await expect(tx(d=>assertTaskLease(d,service,first.lease,now))).rejects.toMatchObject({code:'AGENT_TASK_LEASE_INVALID'});now+=59000;await expect(claim()).rejects.toMatchObject({code:'AGENT_TASK_NOT_READY'});expect(taskView((await tx(d=>taskRecord(d,workspaceId,taskId))).value,actor,now).runtimeUsedMs).toBe(5000);
 now+=1000;const next=await claim();expect(next.lease.runId).not.toBe(first.lease.runId);expect(next.result.item.state).toBe('running');expect(next.result.item.resumeAt).toBeNull();expect(next.result.item.runtimeUsedMs).toBe(5000);
});
it('retains the original scheduled time across pause, resume and control rotation without reviving a stopped wait',async()=>{
 const first=await claim(),waiting=await tx(d=>waitTaskUntil(d,service,first.lease,{requestId:randomUUID(),delaySeconds:600,summary:'等待约定时间。'},now));
 const paused=await tx(d=>changeTask(d,actor,workspaceId,taskId,'pause',{requestId:randomUUID(),version:waiting.version},now,[]));now+=1000;const resumed=await tx(d=>changeTask(d,actor,workspaceId,taskId,'resume',{requestId:randomUUID(),version:paused.version},now,[]));expect(resumed).toMatchObject({state:'waiting_time',resumeAt:waiting.resumeAt});
 const rotated=await tx(d=>issueTaskControl(d,actor,workspaceId,taskId,{requestId:randomUUID(),version:resumed.version},(w,t,g)=>[w,t,g].join('.'),now,[]));expect(rotated.item).toMatchObject({state:'waiting_time',resumeAt:waiting.resumeAt});await expect(claim()).rejects.toMatchObject({code:'AGENT_TASK_NOT_READY'});
 const stopped=await tx(d=>changeTask(d,actor,workspaceId,taskId,'cancel',{requestId:randomUUID(),version:rotated.item.version},now,[]));expect(stopped.resumeAt).toBeNull();now+=600000;await expect(claim()).rejects.toMatchObject({code:'AGENT_TASK_NOT_READY'});
});
it('validates timed-wait bounds, exact inputs and current authority before changing any registration',async()=>{
 const first=await claim(),original=(await tx(d=>taskRecord(d,workspaceId,taskId))).value;
 for(const time of[{delaySeconds:0},{delaySeconds:1.5},{delaySeconds:86400},{until:'2026-11-01'},{delaySeconds:60,until:new Date(now+60000).toISOString()}])await expect(tx(d=>waitTaskUntil(d,service,first.lease,{requestId:randomUUID(),summary:'等待',...time},now))).rejects.toMatchObject({status:400});
 await expect(tx(d=>waitTaskUntil(d,actor,first.lease,{requestId:randomUUID(),delaySeconds:60,summary:'等待'},now))).rejects.toMatchObject({status:403});await expect(tx(d=>waitTaskUntil(d,{...service,userId:'other'},first.lease,{requestId:randomUUID(),delaySeconds:60,summary:'等待'},now))).rejects.toMatchObject({status:404});expect((await tx(d=>taskRecord(d,workspaceId,taskId))).value).toEqual(original);
 const waiting=await tx(d=>waitTaskUntil(d,service,first.lease,{requestId:randomUUID(),until:new Date(now+60000).toISOString(),summary:'等待原定时间。'},now));expect(waiting.state).toBe('waiting_time');expect(taskView((await tx(d=>taskRecord(d,workspaceId,taskId))).value,{...actor,permissionCeiling:[]},now).resumeAt).toBeNull();
});
it('waits durably for missing facts, fences execution and resumes only after the owner answers',async()=>{
  const {lease}=await claim(),requestId=randomUUID();
  const waiting=await tx(d=>askTaskQuestion(d,service,lease,{requestId,question:'请提供准确工厂交期及依据。'},now));
  expect(waiting.state).toBe('waiting_human');expect(waiting.questions).toHaveLength(1);
  await expect(tx(d=>assertTaskLease(d,actor,lease,now))).rejects.toMatchObject({code:'AGENT_TASK_LEASE_INVALID'});
  const question=waiting.questions![0];expect(question).toMatchObject({question:'请提供准确工厂交期及依据。'});
  const answer={requestId:randomUUID(),version:waiting.version,questionId:question.id,answer:'工厂确认11月25日，按本次书面确认继续核对。'};
  const before=(await tx(d=>taskRecord(d,workspaceId,taskId))).value;
  await expect(tx(d=>answerTaskQuestion(d,{...actor,userId:'other'},workspaceId,taskId,answer,now))).rejects.toMatchObject({status:404});
  await expect(tx(d=>answerTaskQuestion(d,service,workspaceId,taskId,answer,now))).rejects.toMatchObject({status:403});
  const answered=await tx(d=>answerTaskQuestion(d,actor,workspaceId,taskId,answer,now));expect(answered.state).toBe('queued');expect(answered.questions![0].answer).toBe(answer.answer);
  const replay=await tx(d=>answerTaskQuestion(d,actor,workspaceId,taskId,answer,now));expect(replay.questions).toEqual(answered.questions);
  await expect(tx(d=>answerTaskQuestion(d,actor,workspaceId,taskId,{...answer,answer:'改为其他日期'},now))).rejects.toMatchObject({code:'CONFLICT'});
  const after=(await tx(d=>taskRecord(d,workspaceId,taskId))).value;expect(after.stepsUsed).toBe(before.stepsUsed);expect(after.runtimeUsedMs).toBe(before.runtimeUsedMs);expect(after.questions).toHaveLength(1);
  const nextRun=await claim();expect(nextRun.lease.runId).not.toBe(lease.runId);expect(nextRun.result.item.questions![0].answer).toBe(answer.answer);
});
it('keeps a paused question paused after answering and hides questions when authority is lost',async()=>{
  const {lease}=await claim(),waiting=await tx(d=>askTaskQuestion(d,service,lease,{requestId:randomUUID(),question:'请补充报价原件。'},now));
  const paused=await tx(d=>changeTask(d,actor,workspaceId,taskId,'pause',{requestId:randomUUID(),version:waiting.version},now,[]));
  const resumed=await tx(d=>changeTask(d,actor,workspaceId,taskId,'resume',{requestId:randomUUID(),version:paused.version},now,[]));expect(resumed.state).toBe('waiting_human');
  const again=await tx(d=>changeTask(d,actor,workspaceId,taskId,'pause',{requestId:randomUUID(),version:resumed.version},now,[]));
  const answered=await tx(d=>answerTaskQuestion(d,actor,workspaceId,taskId,{requestId:randomUUID(),version:again.version,questionId:waiting.questions![0].id,answer:'原件尚未收到，请继续等待。'},now));expect(answered.state).toBe('paused');
  const c=(await tx(d=>taskRecord(d,workspaceId,taskId))).value;expect(taskView(c,{...actor,permissionCeiling:[]},now).questions).toEqual([]);
});
it('does not accept answers after stop or silently replace a pending question',async()=>{
  const {lease}=await claim(),waiting=await tx(d=>askTaskQuestion(d,service,lease,{requestId:randomUUID(),question:'请确认本次缺少的资料。'},now));
  await expect(tx(d=>askTaskQuestion(d,service,lease,{requestId:randomUUID(),question:'换一个问题'},now))).rejects.toMatchObject({code:'AGENT_TASK_LEASE_INVALID'});
  const stopped=await tx(d=>changeTask(d,actor,workspaceId,taskId,'cancel',{requestId:randomUUID(),version:waiting.version},now,[]));
  await expect(tx(d=>answerTaskQuestion(d,actor,workspaceId,taskId,{requestId:randomUUID(),version:stopped.version,questionId:waiting.questions![0].id,answer:'补充答案'},now))).rejects.toMatchObject({code:'AGENT_TASK_NOT_READY'});
});
it('keeps a missing-facts wait across connection rotation and prevents reclaim before an answer',async()=>{
  const {lease}=await claim(),waiting=await tx(d=>askTaskQuestion(d,service,lease,{requestId:randomUUID(),question:'请补充准确依据。'},now));
  const issued=await tx(d=>issueTaskControl(d,actor,workspaceId,taskId,{requestId:randomUUID(),version:waiting.version},(w,t,g)=>[w,t,g].join('.'),now,[]));
  expect(issued.item.state).toBe('waiting_human');expect(issued.item.questions).toEqual(waiting.questions);await expect(claim()).rejects.toMatchObject({code:'AGENT_TASK_NOT_READY'});
});
it('bounds persistent questions and validates their length without consuming execution on an invalid question',async()=>{
  let run=await claim();await expect(tx(d=>askTaskQuestion(d,service,run.lease,{requestId:randomUUID(),question:'x'.repeat(2001)},now))).rejects.toMatchObject({status:400});
  for(let i=0;i<10;i++){
    const waiting=await tx(d=>askTaskQuestion(d,service,run.lease,{requestId:randomUUID(),question:'缺少依据 '+i},now));
    const q=waiting.questions!.at(-1)!;await tx(d=>answerTaskQuestion(d,actor,workspaceId,taskId,{requestId:randomUUID(),version:waiting.version,questionId:q.id,answer:'继续核对，保留原值。'},now));run=await claim();
  }
  await expect(tx(d=>askTaskQuestion(d,service,run.lease,{requestId:randomUUID(),question:'再次提问'},now))).rejects.toMatchObject({code:'AGENT_TASK_LIMIT'});
  expect((await tx(d=>taskRecord(d,workspaceId,taskId))).value.questions).toHaveLength(10);
});
it('creates an idle task without pretending an executor exists, and never exposes credentials in a view', async () => {
  const c = (await tx(d => taskRecord(d, workspaceId, taskId))).value, view = taskView(c, actor, now);
  expect(view).toMatchObject({ state: 'queued', lastHeartbeatAt: null, stepsUsed: 0 });
  expect(JSON.stringify(view)).not.toMatch(/grantHash|nonce|authority|test-key/);
});
it('normalizes explicit external execution to the legacy create request without changing its identity',async()=>{
 const input={requestId:randomUUID(),identityId,name:'核对资料',instructions:'读取当前授权资料。'},first=await tx(d=>createTask(d,actor,workspaceId,input,now)),replay=await tx(d=>createTask(d,actor,workspaceId,{...input,executor:'external'},now));expect(replay.id).toBe(first.id);expect(replay.executor).toBe('external');
});
it('only one executor can claim, identical claim replays its grant, and different task identity cannot claim', async () => {
  const requestId = randomUUID(), first = await claim(requestId);
  const repeated = await tx(d => claimTask(d, service, workspaceId, taskId, { requestId, workerId: 'worker' }, make, now, [])); expect(repeated.token).toBe(first.result.token);
  await expect(claim(randomUUID(), 'other')).rejects.toMatchObject({ code: 'AGENT_TASK_BUSY' });
  await expect(tx(d => claimTask(d, { ...service, agentIdentity: { id: randomUUID(), name: 'other' } }, workspaceId, taskId, { requestId: randomUUID(), workerId: 'other' }, make, now, []))).rejects.toMatchObject({ status: 403 });
});
it('monotonic heartbeat does not revive expired or superseded leases and checkpoints survive process recreation', async () => {
  const { lease } = await claim(); now += 20_000;
  await tx(d => heartbeatTask(d, actor, lease, 1, now));
  await tx(d => checkpointTask(d, actor, lease, { requestId: 'checkpoint-1', summary: '已核对订单，尚未修改。' }, now));
  now += 10_000; await tx(d => heartbeatTask(d, actor, lease, 2, now));
  await expect(tx(d => heartbeatTask(d, actor, lease, 1, now))).rejects.toMatchObject({ code: 'AGENT_TASK_CHANGED' });
  await tx(d => checkpointTask(d, actor, lease, { requestId: 'checkpoint-1', summary: '已核对订单，尚未修改。' }, now));
  now += 100_000; await expect(tx(d => assertTaskLease(d, actor, lease, now))).rejects.toMatchObject({ code: 'AGENT_TASK_LEASE_INVALID' });
  const second = await claim(); expect(second.lease.runId).not.toBe(lease.runId); expect(second.result.item.checkpoint).toBe('已核对订单，尚未修改。');
  await expect(tx(d => heartbeatTask(d, actor, lease, 3, now))).rejects.toMatchObject({ code: 'AGENT_TASK_LEASE_INVALID' });
});
it('counts an operation once even when retried, refuses changed input and caps failed attempts too', async () => {
  const { lease } = await claim();
  await tx(d => reserveTaskStep(d, actor, lease, 'operation', 'hash', now)); await tx(d => reserveTaskStep(d, actor, lease, 'operation', 'hash', now));
  expect((await tx(d => taskRecord(d, workspaceId, taskId))).value.stepsUsed).toBe(1);
  await expect(tx(d => reserveTaskStep(d, actor, lease, 'operation', 'changed', now))).rejects.toMatchObject({ code: 'REQUEST_CONFLICT' });
  for (let i = 1; i < 200; i++) await tx(d => reserveTaskStep(d, actor, lease, 'attempt-' + i, 'hash', now));
  await expect(tx(d => reserveTaskStep(d, actor, lease, 'attempt-201', 'hash', now))).rejects.toMatchObject({ code: 'AGENT_TASK_BUDGET' });
});
it('waiting for human confirmation immediately fences the old executor; settling enables a fresh claim only', async () => {
  const { lease } = await claim();
  await tx(d => waitTaskForProposal(d, actor, lease, 'proposal', 'proposal-request', now));
  await expect(tx(d => assertTaskLease(d, actor, lease, now))).rejects.toMatchObject({ code: 'AGENT_TASK_LEASE_INVALID' });
  expect((await tx(d => taskRecord(d, workspaceId, taskId))).value.state).toBe('waiting_human');
  await tx(d => settleTaskProposal(d, actor, workspaceId, taskId, 'proposal', 'confirm-request', 'confirmed', now));
  const second = await claim(); expect(second.lease.runId).not.toBe(lease.runId); expect(second.result.item.checkpoint).toContain('本人已确认');
});
it('pause/resume and cancellation fence old traffic; replaying an old pause cannot stop a later resumed task', async () => {
  const { lease } = await claim(), c = (await tx(d => taskRecord(d, workspaceId, taskId))).value;
  const paused = await tx(d => changeTask(d, actor, workspaceId, taskId, 'pause', { requestId: 'pause-1', version: c.controlVersion }, now, []));
  expect(paused.lastHeartbeatAt).not.toBeNull();
  await expect(tx(d => assertTaskLease(d, actor, lease, now))).rejects.toMatchObject({ status: 401 });
  const resumed = await tx(d => changeTask(d, actor, workspaceId, taskId, 'resume', { requestId: 'resume-1', version: paused.version }, now, []));
  const replay = await tx(d => changeTask(d, actor, workspaceId, taskId, 'pause', { requestId: 'pause-1', version: c.controlVersion }, now, [])); expect(replay.state).toBe('queued');
  await tx(d => changeTask(d, actor, workspaceId, taskId, 'cancel', { requestId: 'cancel-1', version: resumed.version }, now, []));
  await expect(claim()).rejects.toMatchObject({ code: 'AGENT_TASK_NOT_READY' });
});
it('revoked credentials, changed permissions or another owner cannot continue, and protected details disappear after scope loss', async () => {
  const { lease } = await claim();
  await expect(tx(d => assertTaskLease(d, { ...actor, userId: 'other' }, lease, now))).rejects.toMatchObject({ status: 404 });
  const limited = { ...actor, permissions: ['ai:chat'] };
  await expect(tx(d => assertTaskLease(d, limited, lease, now))).rejects.toMatchObject({ code: 'AGENT_TASK_ACCESS_CHANGED' });
  const c = (await tx(d => taskRecord(d, workspaceId, taskId))).value; expect(taskView(c, limited, now)).toMatchObject({ state: 'access_changed', instructions: '', checkpoint: '' });
  await tx(d => revokeServiceKey(d, actor, workspaceId, identityId, { requestId: randomUUID() }, now));
  await expect(tx(d => assertTaskLease(d, actor, lease, now))).rejects.toMatchObject({ code: 'AGENT_KEY_INVALID' });
});
it('a finished task cannot be executed again', async () => {
  const { lease } = await claim(); await tx(d => finishTask(d, actor, lease, { requestId: 'finish-1', outcome: 'succeeded', result: '核对完成，无需变更。' }, now));
  await expect(tx(d => assertTaskLease(d, actor, lease, now))).rejects.toMatchObject({ status: 401 });
  await expect(claim()).rejects.toMatchObject({ code: 'AGENT_TASK_NOT_READY' });
});

it('does not accept an owner-declined stop without an actual rejected proposal',async()=>{
 const {lease}=await claim();await expect(tx(d=>finishTask(d,actor,lease,{requestId:'stop-without-decision',outcome:'stopped',result:'按本人决定停止。'},now))).rejects.toMatchObject({code:'AGENT_TASK_STOP_NOT_AUTHORIZED',status:422});
 const view=taskView((await tx(d=>taskRecord(d,workspaceId,taskId))).value,actor,now);expect(view.state).toBe('running');expect(view).not.toHaveProperty('stopReason');
});

it('persists an owner rejection as the reason for a stopped result and keeps real failures separate',async()=>{
 let current=await claim();const proposalId=randomUUID();await tx(d=>waitTaskForProposal(d,actor,current.lease,proposalId,'proposal-wait',now));
 await tx(d=>settleTaskProposal(d,actor,workspaceId,taskId,proposalId,'human-reject','rejected',now));current=await claim();
 await expect(tx(d=>finishTask(d,actor,current.lease,{requestId:'stop-without-readback',outcome:'stopped',result:'按本人拒绝停止。'},now))).rejects.toMatchObject({code:'AGENT_TASK_READ_REQUIRED',status:422});await tx(d=>saveTaskSources(d,actor,current.lease,[],now,{type:'customer',id:'customer-readback'}));
 const view=await tx(d=>finishTask(d,actor,current.lease,{requestId:'stop-after-refusal',outcome:'stopped',result:'本人拒绝后停止，未修改业务。'},now));expect(view).toMatchObject({state:'cancelled',stopReason:'owner_declined',canControl:false});expect(view.result).toContain('本人拒绝');
 expect(taskView((await tx(d=>taskRecord(d,workspaceId,taskId))).value,{...actor,permissions:[]},now)).not.toHaveProperty('stopReason');
 await expect(claim()).rejects.toMatchObject({code:'AGENT_TASK_NOT_READY'});
});
it('accumulates runtime across pause/resume and refuses renewal beyond the total runtime budget', async () => {
  const first = await claim(); now += 20_000; await tx(d => heartbeatTask(d, actor, first.lease, 1, now));
  const c = (await tx(d => taskRecord(d, workspaceId, taskId))).value;
  const paused = await tx(d => changeTask(d, actor, workspaceId, taskId, 'pause', { requestId:'pause', version:c.controlVersion }, now, []));
  await tx(d => changeTask(d, actor, workspaceId, taskId, 'resume', { requestId:'resume', version:paused.version }, now, []));
  const second = await claim();
  for (let n=1;n<89;n++) { now+=20_000; await tx(d => heartbeatTask(d, actor, second.lease, n, now)); }
  now+=20_000; await expect(tx(d => heartbeatTask(d, actor, second.lease, 89, now))).rejects.toMatchObject({ code:'AGENT_TASK_LEASE_INVALID' });
  expect(taskView((await tx(d => taskRecord(d,workspaceId,taskId))).value,actor,now).state).toBe('budget_exhausted');
});

it('keeps owner cleanup available without AI but never gives another user the same personal controls',async()=>{
 const c=(await tx(d=>taskRecord(d,workspaceId,taskId))).value,limited={...actor,permissions:[],permissionCeiling:[]},other={...limited,userId:'other'};
 expect(taskView(c,limited,now)).toMatchObject({state:'access_changed',instructions:'',canControl:true});expect(()=>taskView(c,other,now)).toThrow();
 await expect(tx(d=>changeTask(d,other,workspaceId,taskId,'cancel',{requestId:'other-stop',version:c.controlVersion},now,[]))).rejects.toMatchObject({code:'NOT_FOUND'});
 const identity=(await tx(d=>identityRecord(d,workspaceId,identityId))).value;expect(identityView(identity,limited,now)).toMatchObject({canManage:false,canIssue:false,canRevoke:true});expect(identityView(identity,other,now).canRevoke).toBe(false);
 await expect(tx(d=>revokeServiceKey(d,other,workspaceId,identityId,{requestId:'other-revoke'},now))).rejects.toMatchObject({status:403});
 await tx(d=>revokeServiceKey(d,limited,workspaceId,identityId,{requestId:'owner-revoke'},now));expect(identityView((await tx(d=>identityRecord(d,workspaceId,identityId))).value,limited,now).canRevoke).toBe(false);
});

it('batches whitelisted safe draft proposals while keeping non-whitelisted commands fenced and parking safely on release', async () => {
  const platformTask = await tx(d => createTask(d, actor, workspaceId, {
    requestId: randomUUID(), identityId, executor: 'platform', name: '批量草稿', instructions: '连续提交草稿并等待统一确认。',
  }, now));
  const c0 = (await tx(d => taskRecord(d, workspaceId, platformTask.id))).value;
  const platformActor = {
    ...service, agentExecutor: 'platform' as const, agentServiceLease: c0.authority,
  };
  const claimPlatform = async () => {
    const claimed = await tx(d => claimTask(d, platformActor, workspaceId, platformTask.id, { requestId: randomUUID(), workerId: 'platform-worker' }, make, now, []));
    const cur = (await tx(d => taskRecord(d, workspaceId, platformTask.id))).value;
    return { taskId: platformTask.id, workspaceId, runId: cur.lease!.id, grantHash: digest(claimed.token!), serviceLease: cur.authority } as AgentTaskLease;
  };

  const readPlatform = async () => (await tx(d => taskRecord(d, workspaceId, platformTask.id))).value;

  // 7 类白名单安全草稿在 keepRunning=true 时保持运行并累计 waitingProposalIds
  let lease = await claimPlatform();
  await tx(d => waitTaskForProposal(d, platformActor, lease, 'draft-p1', 'req-p1', now, { keepRunning: true, commandType: 'development.saveDraft' }));
  expect(await readPlatform()).toMatchObject({ state: 'running', waitingProposalIds: ['draft-p1'] });
  await tx(d => waitTaskForProposal(d, platformActor, lease, 'draft-p2', 'req-p2', now, { keepRunning: true, commandType: 'market.supplier.save' }));
  expect(await readPlatform()).toMatchObject({ state: 'running', waitingProposalIds: ['draft-p1', 'draft-p2'] });

  // 统一收口到 waiting_human，包含全部已入队提议并释放租约
  const parked = await tx(d => parkTaskForPendingProposals(d, platformActor, lease, 'req-park', '已准备 2 条草稿等待确认。', now));
  expect(parked.state).toBe('waiting_human');
  expect(parked.waitingProposalIds).toEqual(['draft-p1', 'draft-p2']);
  await expect(tx(d => assertTaskLease(d, platformActor, lease, now))).rejects.toMatchObject({ code: 'AGENT_TASK_LEASE_INVALID' });

  // 逐条结算：第 1 条确认后仍停在 waiting_human，第 2 条确认后回到 queued
  await tx(d => settleTaskProposal(d, actor, workspaceId, platformTask.id, 'draft-p1', 'confirm-p1', 'confirmed', now));
  expect(await readPlatform()).toMatchObject({ state: 'waiting_human', waitingProposalIds: ['draft-p2'] });
  await tx(d => settleTaskProposal(d, actor, workspaceId, platformTask.id, 'draft-p2', 'confirm-p2', 'confirmed', now));
  expect(await readPlatform()).toMatchObject({ state: 'queued', waitingProposalIds: [] });

  // 非白名单命令即使传 keepRunning=true 也必须立即暂停退出
  lease = await claimPlatform();
  await tx(d => waitTaskForProposal(d, platformActor, lease, 'unsafe-p1', 'req-unsafe', now, { keepRunning: true, commandType: 'customer.update' }));
  expect(await readPlatform()).toMatchObject({ state: 'waiting_human', waitingProposalIds: ['unsafe-p1'] });
  await tx(d => settleTaskProposal(d, actor, workspaceId, platformTask.id, 'unsafe-p1', 'confirm-unsafe', 'confirmed', now));

  // 释放租约时若已有待确认提议，安全切入 waiting_human 而非回退 queued
  lease = await claimPlatform();
  await tx(d => waitTaskForProposal(d, platformActor, lease, 'draft-p3', 'req-p3', now, { keepRunning: true, commandType: 'order.create' }));
  await tx(d => releasePlatformTask(d, platformActor, lease, undefined, now));
  expect(await readPlatform()).toMatchObject({ state: 'waiting_human', waitingProposalIds: ['draft-p3'] });
  await tx(d => settleTaskProposal(d, actor, workspaceId, platformTask.id, 'draft-p3', 'confirm-p3', 'confirmed', now));

  // 达到 25 条批量上限时自动转 waiting_human 并释放租约
  lease = await claimPlatform();
  for (let i = 1; i <= 24; i++) {
    await tx(d => waitTaskForProposal(d, platformActor, lease, 'cap-' + i, 'req-cap-' + i, now, { keepRunning: true, commandType: 'development.saveDraft' }));
    expect((await readPlatform()).state).toBe('running');
  }
  await tx(d => waitTaskForProposal(d, platformActor, lease, 'cap-25', 'req-cap-25', now, { keepRunning: true, commandType: 'development.saveDraft' }));
  const atCap = await readPlatform();
  expect(atCap.state).toBe('waiting_human');
  expect(atCap.waitingProposalIds).toHaveLength(25);
});

it('redacts credentials across checkpoint/question/answer/finish, locks creation, skips corrupt rows in listTasks, and blocks prototype keys', async () => {
  await expect(tx(d => createTask(d, actor, workspaceId, null as any, now))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(tx(d => createTask(d, actor, workspaceId, [] as any, now))).rejects.toMatchObject({ code: 'INVALID_INPUT' });

  const lockCalls: string[] = [];
  await tx(d => {
    d.$queryRawUnsafe = async (sql: string) => { lockCalls.push(sql); return []; };
    return createTask(d, actor, workspaceId, { requestId: randomUUID(), identityId, name: '加锁创建', instructions: '核对订单' }, now);
  });
  expect(lockCalls.some(sql => sql.includes('pg_advisory_xact_lock'))).toBe(true);

  const run = await claim();
  const cp = await tx(d => checkpointTask(d, actor, run.lease, { requestId: randomUUID(), summary: 'token sk-abcdefghijklmnop' }, now));
  expect(cp.checkpoint).toContain('<redacted>');
  expect(cp.checkpoint).not.toContain('sk-abcdefghijklmnop');

  const asked = await tx(d => askTaskQuestion(d, actor, run.lease, { requestId: randomUUID(), question: '请提供 Bearer abcdefgh123456' }, now));
  const q = asked.questions![0];
  expect(q.question).toContain('<redacted>');
  expect(q.question).not.toContain('abcdefgh123456');

  const answered = await tx(d => answerTaskQuestion(d, actor, workspaceId, taskId, { requestId: randomUUID(), version: asked.version, questionId: q.id, answer: '密钥 bma1_secret_value_123' }, now));
  expect(answered.questions![0].answer).toContain('<redacted>');
  expect(answered.questions![0].answer).not.toContain('bma1_secret_value_123');

  const run2 = await claim();
  const done = await tx(d => finishTask(d, actor, run2.lease, { requestId: randomUUID(), outcome: 'succeeded', result: 'done bmt1_task_token_999' }, now));
  expect(done.result).toContain('<redacted>');
  expect(done.result).not.toContain('bmt1_task_token_999');

  // Corrupt row in listTasks must be skipped rather than throwing 500
  const badId = randomUUID();
  db.receipts.set(`${workspaceId}:${TASK_PREFIX}${badId}`, {
    id: badId,
    workspaceId,
    actorId: actor.userId,
    requestId: TASK_PREFIX + badId,
    inputHash: TASK_HASH,
    expectedRevision: 0,
    result: { [TASK_FIELD]: { corrupted: true } },
    createdAt: new Date(now + 1000),
  });
  const listed = await tx(d => listTasks(d, actor, workspaceId, undefined, now));
  expect(listed.items.some(i => i.id === taskId)).toBe(true);

  // advanceTaskSources ignores prototype pollution keys
  await tx(d => saveTaskSources(d, actor, run2.lease, [{ path: 'email.messages', id: 'm1', partial: false, coverage: [], observedRevision: 1 }], now).catch(() => {}));
  const tRow = db.receipts.get(`${workspaceId}:${TASK_PREFIX}${taskId}`)!;
  tRow.result[TASK_FIELD].sources = [{ path: 'email.messages', id: 'm1', partial: false, coverage: [], observedRevision: 1 }];
  await tx(d => advanceTaskSources(d, actor, workspaceId, taskId, [['k:email', 'k:messages', 'i:m1', 'k:__proto__'], ['k:email', 'k:messages', 'i:m1', 'k:subject']], 2));
  const afterSrc = (await tx(d => taskRecord(d, workspaceId, taskId))).value.sources[0];
  expect(afterSrc.fieldRevisions?.subject).toBe(2);
  expect(Object.prototype.hasOwnProperty.call(afterSrc.fieldRevisions ?? {}, '__proto__')).toBe(false);

  // Invalid month returns empty usage without DB crash
  expect(await tx(d => platformTaskUsage(d, workspaceId, 'not-a-month', actor.userId))).toEqual([]);

  // lockUserTaskCreation ignores MIST_LOCAL_INVALID and rethrows other DB errors
  await expect(tx(d => {
    d.$queryRawUnsafe = async () => { throw Object.assign(new Error('local'), { code: 'MIST_LOCAL_INVALID' }); };
    return createTask(d, actor, workspaceId, { requestId: randomUUID(), identityId, name: '本地跳过锁', instructions: '核对' }, now);
  })).resolves.toMatchObject({ name: '本地跳过锁' });
  await expect(tx(d => {
    d.$queryRawUnsafe = async () => { throw Object.assign(new Error('lock timeout'), { code: '55P03' }); };
    return createTask(d, actor, workspaceId, { requestId: randomUUID(), identityId, name: '锁超时透传', instructions: '核对' }, now);
  })).rejects.toThrow('lock timeout');

  // equal() handles multi-byte UTF-8 with same .length safely inside assertTaskLease (via non-matching hash)
  const multibyteLease = { ...run2.lease, grantHash: '中'.repeat(64) };
  await expect(tx(d => assertTaskLease(d, actor, multibyteLease, now))).rejects.toMatchObject({ code: 'AGENT_TASK_LEASE_INVALID' });

  // Year boundary (2026-12 -> 2027-01 in Asia/Shanghai) for platformTaskUsage & agentDailyUsage
  const yearDb = new MemoryMistDatabase();
  const yearStart = Date.parse('2026-12-30T00:00:00Z');
  const yearIdentity = await yearDb.$transaction(d => createIdentity(d, actor, workspaceId, { id: randomUUID(), name: '跨年核对', ownerId: actor.userId, mode: 'read' }, { id: actor.userId, name: actor.displayName! }, yearStart));
  await yearDb.$transaction(d => issueServiceKey(d, actor, workspaceId, yearIdentity.id, { requestId: randomUUID(), version: yearIdentity.version }, (_w, _i, g) => 'yr-key-' + g, yearStart));
  await yearDb.$transaction(d => createTask(d, actor, workspaceId, { requestId: randomUUID(), identityId: yearIdentity.id, name: '跨年前', instructions: '只读核对。', executor: 'platform' }, Date.parse('2026-12-31T15:59:59.999Z')));
  await yearDb.$transaction(d => createTask(d, actor, workspaceId, { requestId: randomUUID(), identityId: yearIdentity.id, name: '跨年后', instructions: '只读核对。', executor: 'platform' }, Date.parse('2026-12-31T16:00:00.000Z')));
  expect(await yearDb.$transaction(d => platformTaskUsage(d, workspaceId, '2026-12', actor.userId))).toMatchObject([{ tasks: 1 }]);
  expect(await yearDb.$transaction(d => platformTaskUsage(d, workspaceId, '2027-01', actor.userId))).toMatchObject([{ tasks: 1 }]);
  expect(await yearDb.$transaction(d => agentDailyUsage(d, workspaceId, actor.userId, Date.parse('2026-12-31T16:00:01.000Z')))).toMatchObject({ date: '2027-01-01', tasks: 1 });
});

it('W88-Fix-C locks task rows in heartbeatTask and reserveTaskStep before reading/mutating state', async () => {
  const run = await claim();
  const lockCalls: Array<{ sql: string; params: unknown[] }> = [];

  await tx(d => {
    d.$queryRawUnsafe = async (sql: string, ...params: unknown[]) => {
      lockCalls.push({ sql, params });
      return [];
    };
    return heartbeatTask(d, actor, run.lease, 1, now + 1000);
  });
  expect(lockCalls).toHaveLength(1);
  expect(lockCalls[0].sql).toContain('FOR UPDATE');
  expect(lockCalls[0].params).toEqual([workspaceId, TASK_PREFIX + taskId]);

  lockCalls.length = 0;
  const reserved = await tx(d => {
    d.$queryRawUnsafe = async (sql: string, ...params: unknown[]) => {
      lockCalls.push({ sql, params });
      return [];
    };
    return reserveTaskStep(d, actor, run.lease, 'step-lock-1', digest('payload'), now + 2000);
  });
  expect(reserved).toBe(true);
  expect(lockCalls).toHaveLength(1);
  expect(lockCalls[0].sql).toContain('FOR UPDATE');
  expect(lockCalls[0].params).toEqual([workspaceId, TASK_PREFIX + taskId]);
});

it('W88-Fix-C round-robins duePlatformTasks across tenants when one tenant has >=25 queued tasks', async () => {
  const queueDb = new MemoryMistDatabase();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const baseAt = Date.parse('2026-11-02T00:00:00Z');
  const seedTask = (wsId: string, owner: string, offsetMs: number) => {
    const id = randomUUID();
    queueDb.receipts.set(`${wsId}:${TASK_PREFIX}${id}`, {
      id,
      workspaceId: wsId,
      actorId: owner,
      requestId: TASK_PREFIX + id,
      inputHash: TASK_HASH,
      expectedRevision: 0,
      createdAt: new Date(baseAt + offsetMs),
      result: {
        revision: 0,
        [TASK_FIELD]: {
          schemaVersion: 1,
          id,
          workspaceId: wsId,
          identityId,
          identityName: '助理',
          ownerId: owner,
          ownerName: owner,
          name: '排队任务',
          instructions: '核对',
          state: 'queued',
          version: 1,
          controlVersion: 1,
          createdAt: new Date(baseAt + offsetMs).toISOString(),
          updatedAt: new Date(baseAt + offsetMs).toISOString(),
          expiresAt: baseAt + 24 * 3600_000,
          authority: { id: identityId, workspaceId: wsId, hash: digest('k'), ownerId: owner, issuedAt: baseAt, expiresAt: baseAt + 24 * 3600_000 },
          ceiling: ['ai:chat'],
          scopeHash: 's',
          sources: [],
          mode: 'read',
          stepsUsed: 0,
          runtimeUsedMs: 0,
          checkpoint: '',
          result: '',
          waitingProposalIds: [],
          executor: 'platform',
          platform: { steps: [], nextRunAt: 0 },
          operations: [],
          lastRequestId: 'r',
          lastAction: 'created',
          lastInputHash: 'h',
        },
      },
    });
    return id;
  };

  for (let i = 0; i < 25; i++) seedTask(tenantA, 'owner-a', i * 100);
  const tenantBTaskId = seedTask(tenantB, 'owner-b', 25 * 100);

  const jobs = await queueDb.$transaction(d => duePlatformTasks(d, baseAt + 5000, 4));
  expect(jobs).toHaveLength(4);
  expect(jobs.some(j => j.workspaceId === tenantB && j.taskId === tenantBTaskId)).toBe(true);
  expect(jobs[1].workspaceId).toBe(tenantB);
});

it('W88-Fix-C red-team: heartbeatTask auto-increments sequence under lock and rejects missing lease; duePlatformTasksPage is stateless', async () => {
  const run = await claim();
  const lockCalls: string[] = [];
  await tx(d => {
    d.$queryRawUnsafe = async (sql: string) => { lockCalls.push(sql); return []; };
    return heartbeatTask(d, actor, run.lease, undefined, now + 1000);
  });
  expect(lockCalls).toHaveLength(1);
  expect((await tx(d => taskRecord(d, workspaceId, taskId))).value.lease!.sequence).toBe(1);
  await tx(d => heartbeatTask(d, actor, run.lease, undefined, now + 2000));
  expect((await tx(d => taskRecord(d, workspaceId, taskId))).value.lease!.sequence).toBe(2);

  // Removing lease must yield AGENT_TASK_LEASE_INVALID (401), never TypeError.
  const row = db.receipts.get(`${workspaceId}:${TASK_PREFIX}${taskId}`)!;
  row.result[TASK_FIELD].lease = undefined;
  await expect(tx(d => heartbeatTask(d, actor, run.lease, undefined, now + 3000)))
    .rejects.toMatchObject({ code: 'AGENT_TASK_LEASE_INVALID', status: 401 });

  // duePlatformTasksPage returns explicit nextCursor without mutating module state.
  const pDb = new MemoryMistDatabase();
  const ws = randomUUID();
  const baseAt = Date.parse('2026-11-03T00:00:00Z');
  for (let i = 0; i < 3; i++) {
    const id = randomUUID();
    pDb.receipts.set(`${ws}:${TASK_PREFIX}${id}`, {
      id,
      workspaceId: ws,
      actorId: 'owner-p',
      requestId: TASK_PREFIX + id,
      inputHash: TASK_HASH,
      expectedRevision: 0,
      createdAt: new Date(baseAt + i * 100),
      result: {
        revision: 0,
        [TASK_FIELD]: {
          schemaVersion: 1,
          id,
          workspaceId: ws,
          identityId,
          identityName: '助理',
          ownerId: 'owner-p',
          ownerName: 'owner-p',
          name: '分页任务',
          instructions: '核对',
          state: 'queued',
          version: 1,
          controlVersion: 1,
          createdAt: new Date(baseAt + i * 100).toISOString(),
          updatedAt: new Date(baseAt + i * 100).toISOString(),
          expiresAt: baseAt + 24 * 3600_000,
          authority: { id: identityId, workspaceId: ws, hash: digest('k'), ownerId: 'owner-p', issuedAt: baseAt, expiresAt: baseAt + 24 * 3600_000 },
          ceiling: ['ai:chat'],
          scopeHash: 's',
          sources: [],
          mode: 'read',
          stepsUsed: 0,
          runtimeUsedMs: 0,
          checkpoint: '',
          result: '',
          waitingProposalIds: [],
          executor: 'platform',
          platform: { steps: [], nextRunAt: 0 },
          operations: [],
          lastRequestId: 'r',
          lastAction: 'created',
          lastInputHash: 'h',
        },
      },
    });
  }
  const page1 = await pDb.$transaction(d => duePlatformTasksPage(d, baseAt + 1000, 2));
  const page2 = await pDb.$transaction(d => duePlatformTasksPage(d, baseAt + 1000, 2));
  expect(page1.jobs.map(j => j.taskId)).toEqual(page2.jobs.map(j => j.taskId));
  expect(page1.nextCursor).toBeUndefined();
});

it('W109 scans agentDailyUsage and platformTaskUsage via monotonic id cursor pagination, fails closed on bad cursors or scan overflow, and bounds personalTaskActivityCandidates with conversationId', async () => {
  const ws = randomUUID();
  const baseAt = Date.parse('2026-11-05T04:00:00.000Z');
  const makeRow = (index: number) => {
    const id = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    const owner = index % 2 === 0 ? 'owner-a' : 'owner-b';
    return {
      id,
      workspaceId: ws,
      requestId: TASK_PREFIX + id,
      actorId: owner,
      inputHash: TASK_HASH,
      expectedRevision: 0,
      createdAt: new Date(baseAt + index),
      result: {
        revision: 0,
        [TASK_FIELD]: {
          schemaVersion: 1,
          id,
          workspaceId: ws,
          identityId: 'id-1',
          identityName: '助理',
          ownerId: owner,
          ownerName: owner,
          name: '用量核对',
          instructions: '核对',
          state: 'succeeded',
          version: 1,
          controlVersion: 1,
          createdAt: new Date(baseAt).toISOString(),
          updatedAt: new Date(baseAt).toISOString(),
          expiresAt: baseAt + 24 * 3600_000,
          authority: { id: 'id-1', workspaceId: ws, hash: digest('k'), ownerId: owner, issuedAt: baseAt, expiresAt: baseAt + 24 * 3600_000 },
          ceiling: ['ai:chat'],
          scopeHash: 's',
          sources: [],
          mode: 'read',
          stepsUsed: 0,
          runtimeUsedMs: 10,
          checkpoint: '',
          result: '',
          waitingProposalIds: [],
          executor: 'platform',
          platform: { steps: [{ id: 's1', at: new Date(baseAt).toISOString() }], nextRunAt: 0 },
          operations: [],
          lastRequestId: 'r',
          lastAction: 'created',
          lastInputHash: 'h',
        },
      },
    };
  };

  // 1. 多页扫描（245 条 = 200 + 45）：完整聚合且验证 orderBy/take/select/cursor
  const rows245 = Array.from({ length: 245 }, (_, i) => makeRow(i + 1));
  const calls: any[] = [];
  const pagedDb = {
    mistCommandReceipt: {
      findMany: async (args: any) => {
        calls.push(args);
        const gt = args.where?.id?.gt;
        const filtered = gt ? rows245.filter(r => r.id > gt) : rows245;
        return filtered.slice(0, args.take);
      },
    },
  };
  const daily = await agentDailyUsage(pagedDb, ws, 'owner-a', baseAt);
  expect(daily).toMatchObject({ date: '2026-11-05', tasks: 122, turns: 122, companyTurns: 245 });
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({ orderBy: { id: 'asc' }, take: 200, select: { id: true, workspaceId: true, requestId: true, actorId: true, inputHash: true, result: true } });
  expect(calls[1].where.id).toEqual({ gt: rows245[199].id });

  calls.length = 0;
  const monthly = await platformTaskUsage(pagedDb, ws, '2026-11');
  expect(monthly).toEqual([
    { ownerId: 'owner-b', ownerName: 'owner-b', tasks: 123, modelTurns: 123, runtimeMs: 1230 },
    { ownerId: 'owner-a', ownerName: 'owner-a', tasks: 122, modelTurns: 122, runtimeMs: 1220 },
  ]);
  expect(calls).toHaveLength(2);

  // 2. 重复/停滞游标 fail-closed
  const dupDb = {
    mistCommandReceipt: {
      findMany: async () => [makeRow(1), makeRow(1)],
    },
  };
  await expect(agentDailyUsage(dupDb, ws, 'owner-a', baseAt)).rejects.toMatchObject({ code: 'AGENT_USAGE_SCAN_LIMIT', status: 503 });
  await expect(platformTaskUsage(dupDb, ws, '2026-11')).rejects.toMatchObject({ code: 'AGENT_USAGE_SCAN_LIMIT', status: 503 });

  // 3. 恰好 50 * 200 条且 probe 为空不误报；probe 非空 fail-closed
  let pageSeq = 0;
  const makeFullPageDb = (hasExtra: boolean) => ({
    mistCommandReceipt: {
      findMany: async (args: any) => {
        if (args.take === 1) return hasExtra ? [{ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }] : [];
        const start = pageSeq * 200;
        pageSeq++;
        return Array.from({ length: 200 }, (_, i) => makeRow(start + i + 1));
      },
    },
  });
  pageSeq = 0;
  const exactMax = await agentDailyUsage(makeFullPageDb(false), ws, 'owner-a', baseAt);
  expect(exactMax.companyTurns).toBe(10_000);
  pageSeq = 0;
  await expect(agentDailyUsage(makeFullPageDb(true), ws, 'owner-a', baseAt)).rejects.toMatchObject({ code: 'AGENT_USAGE_SCAN_LIMIT', status: 503 });
  pageSeq = 0;
  await expect(platformTaskUsage(makeFullPageDb(true), ws, '2026-11')).rejects.toMatchObject({ code: 'AGENT_USAGE_SCAN_LIMIT', status: 503 });

  // 4. personalTaskActivityCandidates 传 conversationId 时带 take: 100
  const activityCalls: any[] = [];
  const activityDb = {
    mistCommandReceipt: {
      findMany: async (args: any) => { activityCalls.push(args); return []; },
    },
  };
  await personalTaskActivityCandidates(activityDb, ws, 'owner-a', baseAt);
  await personalTaskActivityCandidates(activityDb, ws, 'owner-a', baseAt, 'conv_12345678');
  expect(activityCalls[0].take).toBe(10);
  expect(activityCalls[1].take).toBe(100);
});

it('W161-P2-8: acquires FOR UPDATE task row lock on checkpoint/wait/settle/finish/saveSources/advanceSources', async () => {
  const withLockSpy = async <T>(fn: (d: any) => Promise<T>) => {
    const lockCalls: Array<{ sql: string; params: unknown[] }> = [];
    const value = await tx(d => {
      d.$queryRawUnsafe = async (sql: string, ...params: unknown[]) => {
        lockCalls.push({ sql, params });
        return [];
      };
      return fn(d);
    });
    return { value, lockCalls };
  };

  const run = await claim();
  const cp = await withLockSpy(d => checkpointTask(d, actor, run.lease, { requestId: randomUUID(), summary: '阶段检查点' }, now + 100));
  expect(cp.lockCalls).toHaveLength(1);
  expect(cp.lockCalls[0].sql).toContain('FOR UPDATE');
  expect(cp.lockCalls[0].params).toEqual([workspaceId, TASK_PREFIX + taskId]);

  const savedSrc = await withLockSpy(d => saveTaskSources(d, actor, run.lease, [{ path: 'orders', id: 'o-1', partial: false, coverage: [], observedRevision: 1 }], now + 200));
  expect(savedSrc.lockCalls).toHaveLength(1);
  expect(savedSrc.lockCalls[0].sql).toContain('FOR UPDATE');
  expect(savedSrc.lockCalls[0].params).toEqual([workspaceId, TASK_PREFIX + taskId]);

  const noAdv = await withLockSpy(d => advanceTaskSources(d, actor, workspaceId, taskId, null, 2));
  expect(noAdv.lockCalls).toHaveLength(0);

  const adv = await withLockSpy(d => advanceTaskSources(d, actor, workspaceId, taskId, [['k:orders', 'i:o-1']], 2));
  expect(adv.lockCalls).toHaveLength(1);
  expect(adv.lockCalls[0].sql).toContain('FOR UPDATE');
  expect(adv.lockCalls[0].params).toEqual([workspaceId, TASK_PREFIX + taskId]);

  const proposalId = randomUUID();
  const waited = await withLockSpy(d => waitTaskForProposal(d, actor, run.lease, proposalId, randomUUID(), now + 300));
  expect(waited.lockCalls).toHaveLength(1);
  expect(waited.lockCalls[0].sql).toContain('FOR UPDATE');
  expect(waited.lockCalls[0].params).toEqual([workspaceId, TASK_PREFIX + taskId]);

  const settled = await withLockSpy(d => settleTaskProposal(d, actor, workspaceId, taskId, proposalId, randomUUID(), 'confirmed', now + 400));
  expect(settled.lockCalls).toHaveLength(1);
  expect(settled.lockCalls[0].sql).toContain('FOR UPDATE');
  expect(settled.lockCalls[0].params).toEqual([workspaceId, TASK_PREFIX + taskId]);

  const run2 = await claim(randomUUID(), 'worker-2');
  const finished = await withLockSpy(d => finishTask(d, actor, run2.lease, { requestId: randomUUID(), outcome: 'succeeded', result: '完成' }, now + 500));
  expect(finished.lockCalls).toHaveLength(1);
  expect(finished.lockCalls[0].sql).toContain('FOR UPDATE');
  expect(finished.lockCalls[0].params).toEqual([workspaceId, TASK_PREFIX + taskId]);
});

it('fences askTaskQuestion retries and finishTaskSession terminal retries by state-machine design', async () => {
  const firstRun = await claim();
  const askReqId = randomUUID();
  const questionText = '请提供准确工厂交期。';
  const waiting = await tx(d => askTaskQuestion(d, service, firstRun.lease, { requestId: askReqId, question: questionText }, now));
  expect(waiting.state).toBe('waiting_human');

  // Same-lease retry fails at assertTaskLease (401), never replaying.
  await expect(tx(d => askTaskQuestion(d, service, firstRun.lease, { requestId: askReqId, question: questionText }, now)))
    .rejects.toMatchObject({ code: 'AGENT_TASK_LEASE_INVALID', status: 401 });

  // After owner answers and a new run claims, reusing the old requestId fails loudly with CONFLICT (409)
  // rather than silently returning running without suspending the task.
  await tx(d => answerTaskQuestion(d, actor, workspaceId, taskId, {
    requestId: randomUUID(),
    version: waiting.version,
    questionId: waiting.questions![0].id,
    answer: '11月25日',
  }, now));
  const secondRun = await claim();
  await expect(tx(d => askTaskQuestion(d, service, secondRun.lease, { requestId: askReqId, question: questionText }, now)))
    .rejects.toMatchObject({ code: 'CONFLICT', status: 409 });

  // finishTaskSession transitions to terminal state and invalidates control lease on retry (401).
  const current = (await tx(d => taskRecord(d, workspaceId, taskId))).value;
  const issued = await tx(d => issueTaskControl(d, actor, workspaceId, taskId, { requestId: randomUUID(), version: current.controlVersion }, (w, t, g) => [w, t, g].join('.'), now, []));
  const control = { workspaceId, taskId, hash: digest(issued.token) };
  const finishReqId = randomUUID();
  const ended = await tx(d => finishTaskSession(d, actor, control, 'worker-1', { requestId: finishReqId, outcome: 'succeeded', result: '已核对完成。' }, now));
  expect(ended.state).toBe('succeeded');
  await expect(tx(d => finishTaskSession(d, actor, control, 'worker-1', { requestId: finishReqId, outcome: 'succeeded', result: '已核对完成。' }, now)))
    .rejects.toMatchObject({ code: 'AGENT_TASK_CONTROL_INVALID', status: 401 });
});

it('Track C P0-2 & P1-2: excludes budget_exhausted from active limit, sets expired canControl=false, resets failures on resume, pre-checks daily limit, and softens pause copy', async () => {
  // 1. budget_exhausted tasks do NOT consume ACTIVE_TASK_LIMIT (10)
  const exhaustedIds: string[] = [];
  for (let i = 0; i < 10; i++) {
    const t = i === 0
      ? (await tx(d => taskRecord(d, workspaceId, taskId))).value
      : await tx(d => createTask(d, actor, workspaceId, { requestId: randomUUID(), identityId, name: `限额任务-${i}`, instructions: '测试限额名额释放' }, now));
    exhaustedIds.push(t.id);
    await tx(async d => {
      const rec = await taskRecord(d, workspaceId, t.id);
      await d.mistCommandReceipt.updateMany({
        where: { workspaceId, requestId: TASK_PREFIX + t.id },
        data: { result: { ...rec.row.result, __agentTask: { ...rec.value, state: 'queued', stepsUsed: 200 } } },
      });
    });
  }
  const exhaustedView = taskView((await tx(d => taskRecord(d, workspaceId, exhaustedIds[0]))).value, actor, now);
  expect(exhaustedView.state).toBe('budget_exhausted');
  expect(exhaustedView.canControl).toBe(true);

  // Creating an 11th task succeeds because all 10 existing tasks are budget_exhausted
  const freshPlatform = await tx(d => createTask(d, actor, workspaceId, {
    requestId: randomUUID(), identityId, name: '恢复验证', instructions: '验证恢复与限额', executor: 'platform',
  }, now));
  expect(freshPlatform.state).toBe('queued');

  // 2. Expired tasks return canControl: false
  const freshRec = (await tx(d => taskRecord(d, workspaceId, freshPlatform.id))).value;
  expect(taskView(freshRec, actor, freshRec.expiresAt + 1)).toMatchObject({ state: 'expired', canControl: false });

  // 3. Softened checkpoint copy on 3 model_response_invalid failures -> paused, then resume resets failures = 0
  const platService: AgentActor = { ...service, agentExecutor: 'platform' };
  const claimPlat = async () => {
    const res = await tx(d => claimTask(d, platService, workspaceId, freshPlatform.id, { requestId: randomUUID(), workerId: 'plat-worker' }, make, now, []));
    const cur = (await tx(d => taskRecord(d, workspaceId, freshPlatform.id))).value;
    return { taskId: freshPlatform.id, workspaceId, runId: cur.lease!.id, grantHash: digest(res.token!), serviceLease: cur.authority } as AgentTaskLease;
  };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const lease = await claimPlat();
    await tx(d => releasePlatformTask(d, platService, lease, 'model_response_invalid', now));
    now += 120_000;
  }
  const pausedAfter3 = (await tx(d => taskRecord(d, workspaceId, freshPlatform.id))).value;
  expect(pausedAfter3.state).toBe('paused');
  expect(pausedAfter3.platform?.failures).toBe(3);
  expect(pausedAfter3.checkpoint).toBe('小竹本轮处理遇到波动，已暂停；点击继续办理可从原步骤接着做。');

  const resumedView = await tx(d => changeTask(d, actor, workspaceId, freshPlatform.id, 'resume', { requestId: randomUUID(), version: pausedAfter3.controlVersion }, now, []));
  expect(resumedView.state).toBe('queued');
  const resumedRec = (await tx(d => taskRecord(d, workspaceId, freshPlatform.id))).value;
  expect(resumedRec.platform?.failures).toBe(0);

  // One failure after resume should retry (queued, failures=1), NOT immediately re-pause
  const leaseAfterResume = await claimPlat();
  await tx(d => releasePlatformTask(d, platService, leaseAfterResume, 'model_unavailable', now));
  const afterOneHiccup = (await tx(d => taskRecord(d, workspaceId, freshPlatform.id))).value;
  expect(afterOneHiccup.state).toBe('queued');
  expect(afterOneHiccup.platform?.failures).toBe(1);
  expect(afterOneHiccup.checkpoint).toContain('小竹服务暂时繁忙');

  // 4. resume pre-checks assertDailyRoom for platform tasks (returns 429 immediately when daily cap reached)
  const pausedForLimit = await tx(d => changeTask(d, actor, workspaceId, freshPlatform.id, 'pause', { requestId: randomUUID(), version: afterOneHiccup.controlVersion }, now, []));
  await tx(async d => {
    const rec = await taskRecord(d, workspaceId, freshPlatform.id);
    const fakeSteps = Array.from({ length: 400 }, (_, idx) => ({
      id: `s-${idx}`,
      at: new Date(now).toISOString(),
      plan: { name: 'bambook_query', arguments: {} },
      result: { results: [] },
    }));
    await d.mistCommandReceipt.updateMany({
      where: { workspaceId, requestId: TASK_PREFIX + freshPlatform.id },
      data: { result: { ...rec.row.result, __agentTask: { ...rec.value, platform: { ...rec.value.platform, steps: fakeSteps } } } },
    });
  });
  await expect(tx(d => changeTask(d, actor, workspaceId, freshPlatform.id, 'resume', { requestId: randomUUID(), version: pausedForLimit.version }, now, [])))
    .rejects.toMatchObject({ code: 'AGENT_DAILY_LIMIT', status: 429 });
});

it('W4-B P1-5: isolates active task slots and personal daily quotas between automation tasks and manual tasks while sharing company turn safety cap', async () => {
  // 1. Fill all 10 automation active slots (taskId in beforeEach is 1 manual active task)
  let firstAutoTask!: Awaited<ReturnType<typeof createTask>>;
  for (let i = 0; i < 10; i++) {
    const createdAuto = await tx(d => createTask(d, actor, workspaceId, {
      requestId: randomUUID(),
      identityId,
      name: `自动规则任务-${i}`,
      instructions: '自动巡检',
      executor: 'platform',
    }, now, undefined, `auto-${i}`));
    if (i === 0) firstAutoTask = createdAuto;
  }
  // 11th automation task hits ACTIVE_TASK_LIMIT for automation bucket
  await expect(tx(d => createTask(d, actor, workspaceId, {
    requestId: randomUUID(),
    identityId,
    name: '自动规则任务-溢出',
    instructions: '自动巡检',
    executor: 'platform',
  }, now, undefined, 'auto-overflow'))).rejects.toMatchObject({ code: 'AGENT_TASK_LIMIT', status: 422 });

  // Manual task creation STILL succeeds even though 10 automation tasks are active!
  const manualTask = await tx(d => createTask(d, actor, workspaceId, {
    requestId: randomUUID(),
    identityId,
    name: '手动问小竹',
    instructions: '手动核对交期',
    executor: 'platform',
  }, now));
  expect(manualTask.state).toBe('queued');

  // 2. agentDailyUsage counts platform automationTasks/automationTurns separately from manual platform tasks/turns while companyTurns aggregates both
  const usageBeforeSteps = await tx(d => agentDailyUsage(d, workspaceId, actor.userId, now));
  expect(usageBeforeSteps.tasks).toBe(1); // manualTask (executor: 'platform'; initial taskId is external)
  expect(usageBeforeSteps.automationTasks).toBe(10);

  // Add 12 turns to one automation task and check personal manual quota vs automation quota vs company cap
  const autoRec = firstAutoTask;
  await tx(async d => {
    const rec = await taskRecord(d, workspaceId, autoRec.id);
    const fakeSteps = Array.from({ length: 12 }, (_, idx) => ({
      id: `as-${idx}`,
      at: new Date(now).toISOString(),
      plan: { name: 'bambook_query', arguments: {} },
      result: { results: [] },
    }));
    await d.mistCommandReceipt.updateMany({
      where: { workspaceId, requestId: TASK_PREFIX + autoRec.id },
      data: { result: { ...rec.row.result, __agentTask: { ...rec.value, platform: { ...rec.value.platform, steps: fakeSteps } } } },
    });
  });

  const usageAfterSteps = await tx(d => agentDailyUsage(d, workspaceId, actor.userId, now));
  expect(usageAfterSteps.turns).toBe(0);
  expect(usageAfterSteps.automationTurns).toBe(12);
  expect(usageAfterSteps.companyTurns).toBe(12);

  // Set user turns cap to 10 (company cap stays 3000): pausing & resuming manualTask MUST succeed because manual turns=0 < 10
  const savedUserTurns = process.env.MIST_AGENT_DAILY_TURNS_PER_USER;
  const savedCompanyTurns = process.env.MIST_AGENT_DAILY_TURNS_PER_COMPANY;
  process.env.MIST_AGENT_DAILY_TURNS_PER_USER = '10';
  process.env.MIST_AGENT_DAILY_TURNS_PER_COMPANY = '3000';
  try {
    const pausedManual = await tx(d => changeTask(d, actor, workspaceId, manualTask.id, 'pause', { requestId: randomUUID(), version: manualTask.version }, now, []));
    const resumedManual = await tx(d => changeTask(d, actor, workspaceId, manualTask.id, 'resume', { requestId: randomUUID(), version: pausedManual.version }, now, []));
    expect(resumedManual.state).toBe('queued');

    // Pausing & resuming the automation task hits its own personal automationTurns cap (12 >= 10)
    const pausedAuto = await tx(d => changeTask(d, actor, workspaceId, autoRec.id, 'pause', { requestId: randomUUID(), version: autoRec.version }, now, []));
    await expect(tx(d => changeTask(d, actor, workspaceId, autoRec.id, 'resume', { requestId: randomUUID(), version: pausedAuto.version }, now, [])))
      .rejects.toMatchObject({ code: 'AGENT_DAILY_LIMIT', status: 429 });

    // Lower company cap to 10: even manual task is now blocked by shared company safety cap (companyTurns=12 >= 10)
    process.env.MIST_AGENT_DAILY_TURNS_PER_COMPANY = '10';
    const pausedManualAgain = await tx(d => changeTask(d, actor, workspaceId, manualTask.id, 'pause', { requestId: randomUUID(), version: resumedManual.version }, now, []));
    await expect(tx(d => changeTask(d, actor, workspaceId, manualTask.id, 'resume', { requestId: randomUUID(), version: pausedManualAgain.version }, now, [])))
      .rejects.toMatchObject({ code: 'AGENT_DAILY_LIMIT', status: 429 });
  } finally {
    if (savedUserTurns === undefined) delete process.env.MIST_AGENT_DAILY_TURNS_PER_USER;
    else process.env.MIST_AGENT_DAILY_TURNS_PER_USER = savedUserTurns;
    if (savedCompanyTurns === undefined) delete process.env.MIST_AGENT_DAILY_TURNS_PER_COMPANY;
    else process.env.MIST_AGENT_DAILY_TURNS_PER_COMPANY = savedCompanyTurns;
  }
});

it('W5-A P1-2, P1-4, P1-6: bambook_get_orders/truncated bambook_get clear requiresRead, listTasks batches identity queries, and releaseTaskSession releases worker lease', async () => {
  // 1) P1-2: bambook_get_orders clears requiresRead (but not requiresReadBeforeWrite) & truncated bambook_get with valid object clears ordinary requiresRead (not requiredRead)
  const platTask = await tx(d => createTask(d, actor, workspaceId, {
    requestId: randomUUID(), identityId, name: '批量回源核对', instructions: '核对批量订单', executor: 'platform',
  }, now));
  const platformService: AgentActor = { ...service, agentExecutor: 'platform' };
  const claimPlat = await tx(d => claimTask(d, platformService, workspaceId, platTask.id, { requestId: randomUUID(), workerId: 'platform' }, make, now, []));
  const platRec1 = (await tx(d => taskRecord(d, workspaceId, platTask.id))).value;
  const leasePlat: AgentTaskLease = { workspaceId, taskId: platTask.id, runId: platRec1.lease!.id, grantHash: digest(claimPlat.token!), serviceLease: platRec1.authority };

  // Ask question -> answer (sets requiresRead + requiresReadBeforeWrite via intentRefs/checkpoint)
  await tx(d => askTaskQuestion(d, platformService, leasePlat, { requestId: randomUUID(), question: '请确认' }, now));
  const afterAsk = (await tx(d => taskRecord(d, workspaceId, platTask.id))).value;
  await tx(d => answerTaskQuestion(d, actor, workspaceId, platTask.id, { requestId: randomUUID(), version: afterAsk.controlVersion, questionId: afterAsk.questions[0].id, answer: '已确认' }, now));

  const claim2 = await tx(d => claimTask(d, platformService, workspaceId, platTask.id, { requestId: randomUUID(), workerId: 'platform' }, make, now + 1000, []));
  const platRec2 = (await tx(d => taskRecord(d, workspaceId, platTask.id))).value;
  const lease2: AgentTaskLease = { workspaceId, taskId: platTask.id, runId: platRec2.lease!.id, grantHash: digest(claim2.token!), serviceLease: platRec2.authority };
  // Force platform.requiresRead + platform.requiresReadBeforeWrite active to test clearing semantics directly
  await tx(async d => {
    const rec = await taskRecord(d, workspaceId, platTask.id);
    await d.mistCommandReceipt.updateMany({
      where: { workspaceId, requestId: TASK_PREFIX + platTask.id },
      data: { result: { ...rec.row.result, [TASK_FIELD]: { ...rec.value, platform: { ...rec.value.platform!, requiresRead: true, requiresReadBeforeWrite: true } } } },
    });
  });

  // Untruncated bambook_get_orders clears platform.requiresRead while keeping platform.requiresReadBeforeWrite true
  const sOrders = await tx(d => savePlatformPlan(d, platformService, lease2, { name: 'bambook_get_orders', arguments: { ids: ['ord-1'] } }, now + 1100));
  await tx(d => acknowledgePlatformStep(d, platformService, lease2, sOrders.id, { orders: [{ id: 'ord-1' }] }, now + 1200));
  const afterGetOrders = (await tx(d => taskRecord(d, workspaceId, platTask.id))).value;
  expect(afterGetOrders.platform?.requiresRead).toBe(false);
  expect(afterGetOrders.platform?.requiresReadBeforeWrite).toBe(true);

  // Truncated bambook_get with valid object (no condition requiredRead) clears ordinary requiresRead & requiresReadBeforeWrite
  await tx(async d => {
    const rec = await taskRecord(d, workspaceId, platTask.id);
    await d.mistCommandReceipt.updateMany({
      where: { workspaceId, requestId: TASK_PREFIX + platTask.id },
      data: { result: { ...rec.row.result, [TASK_FIELD]: { ...rec.value, platform: { ...rec.value.platform!, requiresRead: true, requiresReadBeforeWrite: true } } } },
    });
  });
  const sTruncGet = await tx(d => savePlatformPlan(d, platformService, lease2, { name: 'bambook_get', arguments: { type: 'order', id: 'ord-1' } }, now + 1300));
  await tx(d => acknowledgePlatformStep(d, platformService, lease2, sTruncGet.id, { truncated: true, object: { type: 'order', id: 'ord-1', data: { id: 'ord-1' } } }, now + 1400));
  const afterTruncGet = (await tx(d => taskRecord(d, workspaceId, platTask.id))).value;
  expect(afterTruncGet.platform?.requiresRead).toBe(false);
  expect(afterTruncGet.platform?.requiresReadBeforeWrite).toBeUndefined();

  // 2) P1-4: listTasks batch-prefetches identities with findMany instead of N+1 findUnique calls
  for (let i = 0; i < 4; i++) {
    await tx(d => createTask(d, actor, workspaceId, { requestId: randomUUID(), identityId, name: `批量任务-${i}`, instructions: '测试预取' }, now + 2000 + i));
  }
  const { listed, findUniqueCalls, findManyCalls } = await tx(async d => {
    const findUniqueSpy = vi.spyOn(d.mistCommandReceipt, 'findUnique');
    const findManySpy = vi.spyOn(d.mistCommandReceipt, 'findMany');
    const res = await listTasks(d, actor, workspaceId, undefined, now + 3000);
    return { listed: res, findUniqueCalls: findUniqueSpy.mock.calls.length, findManyCalls: findManySpy.mock.calls.length };
  });
  expect(listed.items.length).toBeGreaterThanOrEqual(5);
  expect(findUniqueCalls).toBe(0);
  expect(findManyCalls).toBeGreaterThanOrEqual(2); // 1 for tasks page + 1 batched findMany for identities

  // 3) P1-6: releaseTaskSession releases active bmc1_ worker lease back to queued
  const ctrl = await tx(d => issueTaskControl(d, actor, workspaceId, taskId, { requestId: randomUUID(), version: 1 }, (_w, _t, g) => 'bmc1_' + g, now + 4000, []));
  const ctrlRec = (await tx(d => taskRecord(d, workspaceId, taskId))).value;
  await claim(randomUUID(), 'ext-worker-1');
  expect((await tx(d => taskRecord(d, workspaceId, taskId))).value.state).toBe('running');
  const released = await tx(d => releaseTaskSession(d, service, { workspaceId, taskId, hash: ctrlRec.control!.hash }, 'ext-worker-1', now + 4100));
  expect(released).toBe(true);
  expect(ctrl.token).toContain('bmc1_');
  const afterRelease = (await tx(d => taskRecord(d, workspaceId, taskId))).value;
  expect(afterRelease.state).toBe('queued');
  expect(afterRelease.lease).toBeUndefined();
});
