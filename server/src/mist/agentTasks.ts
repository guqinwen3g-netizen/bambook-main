import type { MistStoredFile } from './files';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { TokenPayload } from '../auth/service';
import { hasScope } from '../auth/permissionService';
import { normalizeAgentTaskIntentRefs, TASK_ACCESS_BATCH_LIMIT, type AgentTaskActivity, type AgentTaskEvent, type AgentTaskQuestion, type AgentTaskView, type AgentTaskIntentRef } from '../shared/mistAgentTasks';
import type { TaskAttachmentRef } from '../shared/mistTaskAttachments';
import { splitTaskRequest, TASK_HISTORY_TURNS } from '../shared/mistTaskHistoryText';
import { taskIntentCeilingAllows } from './agentTaskIntentRefs';
import { validConversationId } from './agentConversations';
import { isAgentActor, type AgentActor } from './agentDelegation';
import { identityRecord, loadIdentitiesByIds, personalIdentityId, assertServiceLease, serviceActorFromIdentity, type AgentIdentity, type AgentServiceLease } from './agentIdentities';
import { fail, MistApiError } from './errors';
import { containsDisplayToken, redactCredentials } from './redactCredentials';
import { taskScopeHash, type TaskSourceRef } from './agentTaskVisibility';
import {BATCHABLE_SAFE_DRAFT_COMMANDS,compactPlatformTaskSteps,newPlatformTaskStep,PLATFORM_TASK_DRAFT_BATCH_LIMIT,PLATFORM_TASK_PARALLEL_READ_TOOLS,PLATFORM_TASK_TURN_LIMIT,type PlatformTaskPlan,type PlatformTaskProgress,type PlatformTaskStep} from './platformTaskPlan';
import{responseLocale,type ResponseLocale}from'./responseLanguage';
import {CONDITION_CHECK_MS,taskConditionInput,type TaskCondition,type TaskConditionTarget} from './agentTaskConditions';

export const TASK_PREFIX = 'mist-revision:agent-task:';
export const TASK_HASH = 'mist-agent-task:v1';
export const TASK_FIELD = '__agentTask';
import { agentDailyLimits, agentTaskLimits } from './agentLimits';
import { mistBusinessDate } from '../shared/mistBusinessClock';
import { platformTrail } from './agentTaskTrail';
export const TASK_HEADER = 'x-bambook-agent-task';
export const TASK_CONTROL_HEADER = 'x-bambook-task-control';
export const TASK_LEASE_MS = 90_000;
const PLATFORM_HEARTBEAT_STALE_MS = 20_000;
const EVENT_PREFIX = 'mist-revision:agent-task-event:';
const EVENT_HASH = 'mist-agent-task-event:v1';
const { steps: STEP_LIMIT, runtimeMs: RUNTIME_LIMIT, activePerUser: ACTIVE_TASK_LIMIT } = agentTaskLimits();
const TASK_TTL = 24 * 60 * 60_000;
export const UNFINISHED_TASK_STATES: readonly AgentTaskView['state'][] = ['queued', 'running', 'waiting_time', 'waiting_condition', 'waiting_human', 'paused'];
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const hash = (v: string) => createHash('sha256').update(v).digest('hex');
const equal = (a: string, b: string) => {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
};
const plain = (v: unknown, max: number, label: string, optional = false) => {
  if (typeof v !== 'string' || (!optional && !v.trim()) || v.length > max || /\u0000/.test(v)) fail('INVALID_INPUT', `${label}无效`, 400);
  return (v as string).trim();
};
const rid = (v: unknown) => plain(v, 116, '操作编号');
const id = (v: unknown) => { if (!uuid(v)) fail('INVALID_INPUT', '任务编号无效', 400); return v as string; };
export function parseTaskAccessIds(value: unknown): string[] {
  if (typeof value !== 'string' || value.length > TASK_ACCESS_BATCH_LIMIT * 37 - 1) fail('INVALID_INPUT', '任务编号无效', 400);
  const ids = value.split(',');
  if (ids.length > TASK_ACCESS_BATCH_LIMIT || !ids.every(uuid) || new Set(ids).size !== ids.length) fail('INVALID_INPUT', '任务编号无效', 400);
  return ids;
}
export function parseTaskHistoryIds(value: unknown): string[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > TASK_HISTORY_TURNS || !value.every(uuid) || new Set(value).size !== value.length) {
    fail('INVALID_INPUT', '历史任务引用无效', 400);
  }
  return [...value] as string[];
}
const taskCreationReceiptKey = (ownerId: string, requestId: string) =>
  TASK_PREFIX + 'create:' + hash(ownerId + ':' + requestId).slice(0, 32);
/** Date.parse normalizes impossible civil dates (e.g. November 31); never schedule from that guess. */
function absoluteWaitTime(value: unknown): number {
  const parts = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!parts) fail('INVALID_INPUT', '等待时间需包含完整日期和时区', 400);
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , offsetHour, offsetMinute] = parts;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText) > 59 || Number(offsetHour ?? 0) > 23 || Number(offsetMinute ?? 0) > 59) fail('INVALID_INPUT', '等待时间的日期或时区无效', 400);
  return Date.parse(value as string);
}
export type AgentTaskLease = { workspaceId: string; taskId: string; runId: string; grantHash: string; serviceLease: AgentServiceLease; draftBatchContinue?: boolean };
export type AgentTaskControlLease = { workspaceId:string; taskId:string; hash:string };
export type MakeTaskCredential = (workspaceId: string, taskId: string, runId: string, nonce: string) => string;
export type MakeTaskControl = (workspaceId:string,taskId:string,generation:string)=>string;
export type TaskConversationHistory = { taskIds: string[]; authorityTaskIds: string[] };
type PersonalHistory = {
  requestedIds?: string[];
  prepare: (instructions: string) => Promise<TaskConversationHistory>;
};
export type TaskRecord = {
  schemaVersion: 1; id: string; workspaceId: string; identityId: string; identityName: string; ownerId: string; ownerName: string;
  name: string; instructions: string; state: Exclude<AgentTaskView['state'], 'expired' | 'budget_exhausted' | 'access_changed'>; version: number; controlVersion: number;
  createdAt: string; updatedAt: string; expiresAt: number; authority: AgentServiceLease; ceiling: string[];
  credentialVersion?: string;
  scopeHash: string; sources: TaskSourceRef[]; intentRefs?:AgentTaskIntentRef[];
  attachments?: MistStoredFile[];
  attachmentOrigins?: TaskAttachmentRef[];
  mode: 'read'|'operate';
  lastHeartbeatAt?:number;
  control?:{generation:string;hash:string;issuedAt:number;revokedWorkerIds?:string[]};
  stepsUsed: number; runtimeUsedMs: number; checkpoint: string; result: string; waitingProposalIds: string[];
  lastProposalDecision?:{proposalId:string;outcome:'confirmed'|'rejected';at?:string;readBack?:boolean};
  stopReason?:'owner_declined';
  questions?:AgentTaskQuestion[];
  /** 由自动规则触发：遇到待确认提议时本次运行结束，提议留给本人。 */
  automationId?:string;
  /** 自动规则只读试跑演练标记：强制只读（禁止写入与提交提议），并发与日配额与正式自动规则隔离。 */
  automationTestRun?:boolean;
  /** 小竹对话分组：同一对话的多次提问共用，只用于列表归组，不影响权限与执行。 */
  conversationId?:string;
  /** Prior results are composed at execution time and inherit every upstream authorization. */
  conversationHistory?:TaskConversationHistory;
  executor?:'platform';
  locale?:ResponseLocale;
  platform?:PlatformTaskProgress;
  noticeRead?:{key:string;at:string};
  resumeAt?:number;
  condition?:TaskCondition;
  wakeReason?:'changed'|'deadline';
  requiredRead?:TaskConditionTarget;
  lease?: { id: string; nonce: string; grantHash: string; startedAt: number; expiresAt: number; heartbeatAt: number; sequence: number; claimRequestId: string; workerId: string };
  operations: Array<{ requestId: string; inputHash: string }>;
  lastRequestId: string; lastAction: string; lastInputHash: string;
};
function record(row: any, workspaceId: string): TaskRecord {
  const value = row?.result?.[TASK_FIELD];
  if (!value || row.inputHash !== TASK_HASH || row.workspaceId !== workspaceId || value.workspaceId !== workspaceId || value.schemaVersion !== 1 || row.requestId !== TASK_PREFIX + value.id || row.actorId !== value.ownerId) fail('NOT_FOUND', '任务不存在或无权访问', 404);
  return value;
}
export async function taskRecord(db: any, workspaceId: string, taskId: unknown) {
  const row = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId, requestId: TASK_PREFIX + id(taskId) } } });
  return { row, value: record(row, workspaceId) };
}

export async function taskFromCreationReceipt(db: any, actor: TokenPayload, workspaceId: string, requestId: unknown) {
  const key = taskCreationReceiptKey(actor.userId, rid(requestId));
  const receipt = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId, requestId: key } } });
  if (receipt?.workspaceId !== workspaceId || receipt.actorId !== actor.userId || !uuid(receipt.result?.id))
    fail('NOT_FOUND', '任务不存在或无权访问', 404);
  const { value: task } = await taskRecord(db, workspaceId, receipt.result.id);
  owner(actor, task);
  if (task.executor !== 'platform' || task.automationId) fail('NOT_FOUND', '任务不存在或无权访问', 404);
  const { value: identity } = await identityRecord(db, workspaceId, task.identityId);
  if (identity.kind !== 'personal' || identity.ownerId !== actor.userId) fail('NOT_FOUND', '任务不存在或无权访问', 404);
  return task;
}
export async function lockTaskRecord(db: any, workspaceId: string, taskId: unknown) {
  await db.$queryRawUnsafe('SELECT "id" FROM "MistCommandReceipt" WHERE "workspaceId" = $1::uuid AND "requestId" = $2 FOR UPDATE', workspaceId, TASK_PREFIX + id(taskId));
}
function owner(actor: TokenPayload, c: TaskRecord) { if (actor.userId !== c.ownerId) fail('NOT_FOUND', '任务不存在或无权访问', 404); }
const usedRuntime = (c: TaskRecord, now: number) => c.runtimeUsedMs + (c.lease ? Math.max(0, Math.min(now, c.lease.expiresAt) - c.lease.startedAt) : 0);
const isBudgetExhausted = (c: TaskRecord, now: number) => usedRuntime(c, now) >= RUNTIME_LIMIT || (c.stepsUsed >= STEP_LIMIT && (!c.lease || c.lease.expiresAt <= now));
const canReadContents = (c: TaskRecord, actor: TokenPayload) => c.ceiling.every(scope => hasScope(actor, scope as any));
const hasUnansweredQuestion=(c:TaskRecord)=>(c.questions??[]).some(q=>!q.answeredAt);
export function taskView(c: TaskRecord, actor: TokenPayload, now: number, authorityValid = true): AgentTaskView {
  owner(actor, c); const readable = authorityValid && canReadContents(c, actor) && c.credentialVersion === actor.credentialVersion, ended = ['succeeded', 'failed', 'cancelled'].includes(c.state);
  const state = ended ? c.state : !readable ? 'access_changed' : now >= c.expiresAt ? 'expired' : isBudgetExhausted(c, now) ? 'budget_exhausted' : c.state === 'running' && (!c.lease || c.lease.expiresAt <= now) ? 'queued' : c.state;
  const runnerStatus:AgentTaskView['runnerStatus']=readable&&c.executor==='platform'&&c.state==='running'&&c.lease
    ? state==='queued'&&c.lease.expiresAt<=now ? 'awaiting_reclaim'
      : state==='running'&&now-c.lease.heartbeatAt>=PLATFORM_HEARTBEAT_STALE_MS ? 'heartbeat_stale' : undefined
    : undefined;
  const lastStep=c.platform?.steps.at(-1);
  const executionStage=state==='running'&&c.executor==='platform'&&c.platform
    ? lastStep&&lastStep.result===undefined?'tool' as const:'model' as const
    : undefined;
  const leaseSince=c.lease?.startedAt??0;
  // Heartbeats update the task but never restart the timer for the current phase.
  const stageSince=executionStage==='tool'&&lastStep ? Math.max(leaseSince,Date.parse(lastStep.at))
    : executionStage==='model' ? (lastStep?.completedAt ? Math.max(leaseSince,Date.parse(lastStep.completedAt))
      : !lastStep || Date.parse(lastStep.at)<leaseSince ? leaseSince : undefined)
    : state==='queued' || state==='waiting_time' || state==='waiting_condition'
      ? Math.max(Date.parse(c.updatedAt),state==='queued'?(c.lease?.expiresAt??0):0)
      : undefined;
  const executionStageSince=readable&&c.executor==='platform'&&stageSince&&Number.isFinite(stageSince)
    ? new Date(stageSince).toISOString() : undefined;
  // Legacy personal requests may contain a caller-composed context header without source provenance.
  const instructions = c.executor==='platform' && !c.automationId && !c.conversationHistory
    && c.identityId===personalIdentityId(c.workspaceId,c.ownerId) ? splitTaskRequest(c.instructions) : c.instructions;
  return {
    ...(!readable ? { contentRestricted: true as const } : {}),
    ...(c.automationId?{automationId:c.automationId}:{}), ...(c.conversationId?{conversationId:c.conversationId}:{}),...(readable&&c.intentRefs?.length?{intentRefs:c.intentRefs.map(ref=>({...ref}))}:{}), ...(readable&&c.attachments?.length?{attachments:c.attachments.map(({id,name,mimeType,size})=>({id,name,mimeType,size}))}:{}), ...(readable&&c.platform?.steps?.length?{trail:platformTrail(c.platform.steps,c.attachments)}:{}), id: c.id, identityId: c.identityId, identityName: c.identityName, name: readable ? c.name : 'Agent任务', ownerId: c.ownerId, ownerName: c.ownerName, instructions: readable ? instructions : '', mode:c.mode, state, version: c.controlVersion, createdAt: c.createdAt, updatedAt: c.updatedAt, expiresAt: new Date(c.expiresAt).toISOString(), stepsUsed: c.stepsUsed, stepLimit: STEP_LIMIT, runtimeUsedMs: usedRuntime(c, now), runtimeLimitMs: RUNTIME_LIMIT, lastHeartbeatAt: c.lastHeartbeatAt ? new Date(c.lastHeartbeatAt).toISOString() : c.lease ? new Date(c.lease.heartbeatAt).toISOString() : null, checkpoint: readable ? c.checkpoint : '', result: readable ? c.result : '', waitingProposalIds: readable ? c.waitingProposalIds : [], canControl: !ended && state !== 'expired', executor:c.executor??'external',...(executionStage?{executionStage}:{}),...(executionStageSince?{executionStageSince}:{}),...(runnerStatus?{runnerStatus}:{}),...(readable&&c.stopReason?{stopReason:c.stopReason}:{}), ...(c.platform?.issue?{executionIssue:{code:c.platform.issue,...(c.platform.retryAt?{retryAt:new Date(c.platform.retryAt).toISOString()}:{} )}}:{}), questions:readable?c.questions??[]:[],resumeAt:readable&&c.resumeAt?new Date(c.resumeAt).toISOString():null,waitingFor:readable&&c.condition?{type:c.condition.type,id:c.condition.id,label:c.condition.label,...(c.condition.link?{link:c.condition.link}:{})}:null,nextCheckAt:readable&&c.condition?new Date(c.condition.nextCheckAt).toISOString():null,...(readable&&c.wakeReason?{wakeReason:c.wakeReason}:{}),requiredRead:readable?c.requiredRead??null:null };
}
async function save(db: any, row: any, before: TaskRecord, next: TaskRecord) {
  const changed = await db.mistCommandReceipt.updateMany({ where: { id: row.id, workspaceId: before.workspaceId, inputHash: TASK_HASH, result: { path: [TASK_FIELD, 'version'], equals: before.version } }, data: { result: { revision: 0, [TASK_FIELD]: next } } });
  if (changed.count !== 1) fail('AGENT_TASK_CHANGED', '任务已更新，请核对状态', 409);
}
async function event(db: any, c: TaskRecord, actor: TokenPayload, action: string, requestId: string, now: number) {
  const request = EVENT_PREFIX + c.id + ':' + hash(requestId).slice(0, 32);
  if (await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId: c.workspaceId, requestId: request } } })) fail('CONFLICT', '操作编号已使用，请核对原结果', 409);
  const value: AgentTaskEvent = { action, at: new Date(now).toISOString(), actorId: actor.userId,actorName:['claimed','checkpoint','waiting_human','question','waiting_time','waiting_condition','condition_changed','condition_deadline','model_retry','model_paused','recovering','finished'].includes(action)?c.identityName:actor.displayName||'本人', version: c.version, state: c.state };
  await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId: c.workspaceId, requestId: request, actorId: actor.userId, inputHash: EVENT_HASH, expectedRevision: 0, result: { revision: 0, taskId: c.id, event: value, operation: { action, inputHash: c.lastInputHash,...(action==='connected'?{controlGeneration:c.control?.generation}:{}) } }, createdAt: new Date(now) } });
}
function next(c: TaskRecord, now: number, action: string, requestId: string, input: unknown): TaskRecord {
  return { ...c, version: c.version + 1, updatedAt: new Date(now).toISOString(), lastAction: action, lastRequestId: requestId, lastInputHash: hash(JSON.stringify(input)) };
}
function replay(c: TaskRecord, action: string, requestId: string, input: unknown) {
  if (c.lastRequestId !== requestId) return false;
  if (c.lastAction !== action || c.lastInputHash !== hash(JSON.stringify(input))) fail('CONFLICT', '操作编号已用于其他内容', 409);
  return true;
}
async function lockUserTaskCreation(db: any, workspaceId: string, actorId: string) {
  if (typeof db?.$queryRawUnsafe !== 'function') return;
  const lockKey = `mist-task-create:${workspaceId}:${actorId}`;
  try {
    await db.$queryRawUnsafe('SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))) AS _lock', lockKey);
  } catch (error: any) {
    // Local file runtime executes transactions serially in-process and rejects arbitrary raw SQL.
    if (error?.code === 'MIST_LOCAL_INVALID') return;
    throw error;
  }
}
export async function createTask(db: any, actor: TokenPayload, workspaceId: string, input: Record<string, unknown>, now: number, scopeHash = taskScopeHash(), automationId?: string, trustedIntentRefs:AgentTaskIntentRef[] = [], attachments?: { fingerprint: unknown; save: () => Promise<{ files: MistStoredFile[]; origins?: TaskAttachmentRef[] }> }, trustedSources:TaskSourceRef[] = [], personalHistory?:PersonalHistory, options?: { automationTestRun?: boolean }) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['requestId', 'identityId', 'name', 'instructions','executor','locale','conversationId'].includes(k))||input.executor!==undefined&&!['platform','external'].includes(input.executor as string)||input.locale!==undefined&&input.executor!=='platform'||input.conversationId!==undefined&&(input.executor!=='platform'||!validConversationId(input.conversationId))) fail('INVALID_INPUT', '任务字段无效', 400);
  const requestId = rid(input.requestId), name = plain(input.name, 60, '任务名称'), wireInstructions = plain(input.instructions, 4000, '任务内容');
  const instructions = personalHistory && personalHistory.requestedIds === undefined ? splitTaskRequest(wireInstructions) : wireInstructions;
  const { value: identity } = await identityRecord(db, workspaceId, id(input.identityId));
  if (identity.ownerId !== actor.userId || !identity.enabled || !identity.key || identity.key.revokedAt || identity.key.expiresAt <= now || identity.key.credentialVersion !== actor.credentialVersion) fail('PRECONDITION', '请先启用本人负责的Agent连接', 422);
  const key = identity.key!, ceiling = key.ceiling.filter(scope => hasScope(actor, scope as any));
  const intentRefs=normalizeAgentTaskIntentRefs(trustedIntentRefs);if(!taskIntentCeilingAllows(intentRefs,ceiling))fail('FORBIDDEN','当前Agent无权读取引用记录',403);
  await lockUserTaskCreation(db, workspaceId, actor.userId);
  const request = taskCreationReceiptKey(actor.userId, requestId);
  const previous = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId, requestId: request } } });
  const isTestRun = options?.automationTestRun === true;
  const locale=input.executor==='platform'?responseLocale(input.locale):undefined,inputHash = hash(JSON.stringify([identity.id, name, wireInstructions,...(input.executor==='platform'?['platform',locale]:[]),...(input.conversationId?[input.conversationId]:[]),...(intentRefs.length?[['intentRefs',intentRefs]]:[]),...(attachments?[['attachments',attachments.fingerprint]]:[]),...(personalHistory?.requestedIds!==undefined?[['historyTaskIds',personalHistory.requestedIds]]:[]),...(isTestRun?[['automationTestRun',true]]:[])]));
  if (previous) { if (previous.inputHash !== inputHash) fail('CONFLICT', '操作编号已用于其他任务', 409);const c=(await taskRecord(db, workspaceId, previous.result.id)).value;let valid=c.scopeHash===scopeHash;try{await assertTaskAuthority(db,actor,c,now);}catch(e){if(!(e instanceof MistApiError))throw e;valid=false;}return taskView(c, actor, now,valid); }
  let manualActiveCount = 0;
  let automationActiveCount = 0;
  let testRunActiveCount = 0;
  await scanTaskReceipts(
    db,
    { workspaceId, actorId: actor.userId, inputHash: TASK_HASH, AND: [{ OR: UNFINISHED_TASK_STATES.map(state => ({ result: { path: [TASK_FIELD, 'state'], equals: state } })) }, { result: { path: [TASK_FIELD, 'expiresAt'], gte: now + 1 } }] },
    row => {
      let existing: TaskRecord;
      try { existing = record(row, workspaceId); } catch { return; }
      if (existing.expiresAt > now && !isBudgetExhausted(existing, now)) {
        if (existing.automationTestRun) testRunActiveCount++;
        else if (existing.automationId) automationActiveCount++;
        else manualActiveCount++;
      }
    },
    '任务数量统计超出安全扫描上限，请稍后重试',
  );
  const isAutomationTask = Boolean(automationId) && !isTestRun;
  if (isTestRun) {
    if (testRunActiveCount >= ACTIVE_TASK_LIMIT) fail('AGENT_TASK_LIMIT', '进行中的自动规则试跑任务已达上限，请稍后再试', 422);
  } else if (isAutomationTask ? automationActiveCount >= ACTIVE_TASK_LIMIT : manualActiveCount >= ACTIVE_TASK_LIMIT) {
    fail('AGENT_TASK_LIMIT', isAutomationTask ? '进行中的自动规则任务已达上限，请稍后再试' : '请先结束已有任务', 422);
  }
  if (input.executor === 'platform') assertDailyRoom(await agentDailyUsage(db, workspaceId, actor.userId, now), true, isTestRun ? 'test_run' : isAutomationTask ? 'automation' : 'manual');
  const taskId = randomUUID(), at = new Date(now).toISOString();
  const c: TaskRecord = { schemaVersion: 1, id: taskId, workspaceId, identityId: identity.id, identityName: identity.name, ownerId: actor.userId, ownerName: actor.displayName || actor.userId, name, instructions, state: 'queued', version: 1, controlVersion: 1, createdAt: at, updatedAt: at, expiresAt: Math.min(now + TASK_TTL, key.expiresAt), authority: { id: identity.id, workspaceId, hash: key.hash, ownerId: actor.userId, issuedAt: key.issuedAt, expiresAt: key.expiresAt }, ceiling, credentialVersion: actor.credentialVersion, scopeHash, sources: trustedSources, mode: isTestRun ? 'read' : key.mode, stepsUsed: 0, runtimeUsedMs: 0, checkpoint: '', result: '', waitingProposalIds: [], operations: [], lastRequestId: requestId, lastAction: 'created', lastInputHash: inputHash };
  // Reserve the idempotency key before any filesystem writes. A losing
  // concurrent transaction retries against the committed receipt.
  await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId, requestId: request, actorId: actor.userId, inputHash, expectedRevision: 0, result: { revision: 0, id: taskId }, createdAt: new Date(now) } });
  if(attachments){
    const {files,origins}=await attachments.save();
    c.attachments=files;
    if(origins?.length)c.attachmentOrigins=origins;
  }
  if(intentRefs.length)c.intentRefs=intentRefs.map(ref=>({...ref}));
  if(personalHistory)c.conversationHistory=await personalHistory.prepare(instructions);
  if(input.executor==='platform'){c.executor='platform';c.locale=locale;c.platform={steps:[],nextRunAt:0};}
  if(automationId)c.automationId=automationId;
  if(isTestRun)c.automationTestRun=true;
  if(typeof input.conversationId==='string')c.conversationId=input.conversationId;
  await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId, requestId: TASK_PREFIX + taskId, actorId: actor.userId, inputHash: TASK_HASH, expectedRevision: 0, result: { revision: 0, [TASK_FIELD]: c }, createdAt: new Date(now) } });
  await event(db, c, actor, 'created', requestId, now); return taskView(c, actor, now);
}
export async function assertTaskAuthority(db: any, actor: TokenPayload, c: TaskRecord, now: number, prefetched?: ReadonlyMap<string, AgentIdentity>) {
  owner(actor, c); await assertServiceLease(db, actor, c.authority, now, prefetched);
  const identity = prefetched ? prefetched.get(c.identityId) : (await identityRecord(db, c.workspaceId, c.identityId)).value;
  if (!identity) fail('AGENT_KEY_INVALID', 'Agent密钥已失效', 401);
  if (identity!.key?.credentialVersion !== actor.credentialVersion) fail('AGENT_TASK_ACCESS_CHANGED', '账号安全授权已变化', 401);
  if (!canReadContents(c, actor)) fail('AGENT_TASK_ACCESS_CHANGED', '任务权限已变化，请重新安排', 403);
}
/** Revoking an executor must not erase its owner's closed-task history. Current scope still gates every view. */
export async function assertTaskViewAuthority(db:any,actor:TokenPayload,c:TaskRecord,now:number,prefetched?:ReadonlyMap<string,AgentIdentity>){
  owner(actor,c);
  if(!isAgentActor(actor)&&['succeeded','failed','cancelled'].includes(c.state))return;
  await assertTaskAuthority(db,actor,c,now,prefetched);
}
export async function issueTaskControl(db:any,actor:TokenPayload,workspaceId:string,taskId:string,input:Record<string,unknown>,make:MakeTaskControl,now:number,pendingProposalIds:string[]){
  if(Object.keys(input).some(k=>!['requestId','version'].includes(k))||!Number.isSafeInteger(input.version))fail('INVALID_INPUT','连接请求无效',400);
  const requestId=rid(input.requestId);await lockTaskRecord(db,workspaceId,taskId);const{row,value:c}=await taskRecord(db,workspaceId,taskId);owner(actor,c);await assertTaskAuthority(db,actor,c,now);
  if(c.executor==='platform')fail('FORBIDDEN','平台任务由平台执行，无须外部连接',403);
  if(['succeeded','failed','cancelled'].includes(c.state)||c.expiresAt<=now||usedRuntime(c,now)>=RUNTIME_LIMIT||c.stepsUsed>=STEP_LIMIT)fail('AGENT_TASK_NOT_READY','任务已结束或达到执行限额',409);
  if(await pastOperation(db,c,requestId,'connected',[input.version])&&c.control){const prior=await db.mistCommandReceipt.findUnique({where:{workspaceId_requestId:{workspaceId,requestId:EVENT_PREFIX+c.id+':'+hash(requestId).slice(0,32)}}});if(prior?.result?.operation?.controlGeneration!==c.control.generation||now-c.control.issuedAt>5*60_000)fail('AGENT_TASK_CHANGED','连接已更新，请重新连接',409);const token=make(workspaceId,c.id,c.control.generation);if(!equal(hash(token),c.control.hash))fail('AGENT_TASK_CHANGED','签发环境已更新，请重新连接',409);return{item:taskView(c,actor,now),token};}
  if(c.controlVersion!==input.version)fail('AGENT_TASK_CHANGED','任务设置已更新，请核对状态',409);
  const generation=randomUUID(),token=make(workspaceId,c.id,generation),n=next(c,now,'connected',requestId,[input.version]);
  n.controlVersion++;n.runtimeUsedMs=usedRuntime(c,now);n.lease=undefined;n.control={generation,hash:hash(token),issuedAt:now};n.waitingProposalIds=pendingProposalIds;
  if(n.state!=='paused')n.state=pendingProposalIds.length||hasUnansweredQuestion(c)?'waiting_human':c.state==='waiting_condition'?'waiting_condition':c.state==='waiting_time'?'waiting_time':'queued';
  await save(db,row,c,n);await event(db,n,actor,'connected',requestId,now);return{item:taskView(n,actor,now),token};
}
const MAX_REVOKED_TASK_WORKERS = 64;
export async function assertTaskControl(db:any,actor:TokenPayload,lease:AgentTaskControlLease,now:number,workerId?:string){
  const c=(await taskRecord(db,lease.workspaceId,lease.taskId)).value;owner(actor,c);await assertTaskAuthority(db,actor,c,now);
  if(!c.control||!equal(c.control.hash,lease.hash)||['succeeded','failed','cancelled'].includes(c.state)||c.expiresAt<=now)fail('AGENT_TASK_CONTROL_INVALID','任务连接已失效',401);
  if(workerId&&Array.isArray(c.control.revokedWorkerIds)&&c.control.revokedWorkerIds.includes(workerId))fail('AGENT_TASK_SESSION_INVALID','任务会话已关闭，请重新连接',401);
  return c;
}
export async function resolveTaskControl(db:any,token:unknown,now:number):Promise<AgentActor>{
  if(typeof token!=='string'||token.length>300)fail('AGENT_TASK_CONTROL_INVALID','任务连接凭据无效',401);
  const match=/^bmc1_([0-9a-f-]{36})_([0-9a-f-]{36})_([A-Za-z0-9_-]{43})$/.exec(token as string);
  if(!match||!match.slice(1,3).every(uuid))fail('AGENT_TASK_CONTROL_INVALID','任务连接凭据无效',401);
  const[,workspaceId,taskId]=match!,c=(await taskRecord(db,workspaceId,taskId)).value;
  if(!c.control||!equal(c.control.hash,hash(token as string))||['succeeded','failed','cancelled'].includes(c.state)||c.expiresAt<=now)fail('AGENT_TASK_CONTROL_INVALID','任务连接已失效',401);
  const identity=(await identityRecord(db,workspaceId,c.identityId)).value;
  if(!identity.enabled||identity.ownerId!==c.ownerId||!identity.key||identity.key.revokedAt||identity.key.expiresAt<=now||!equal(identity.key.hash,c.authority.hash))fail('AGENT_TASK_CONTROL_INVALID','Agent连接已失效',401);
  const raw=serviceActorFromIdentity(identity,c.authority.hash);raw.permissionCeiling=[...c.ceiling];raw.agentTaskControlLease={workspaceId,taskId,hash:hash(token as string)};return raw;
}
export async function claimTask(db: any, actor: AgentActor, workspaceId: string, taskId: string, input: Record<string, unknown>, make: MakeTaskCredential, now: number, pendingProposalIds: string[]) {
  if (Object.keys(input).some(k => !['requestId', 'workerId'].includes(k)) || !actor.agentServiceLease || actor.agentIdentity?.id === undefined) fail('FORBIDDEN', '请使用长期Agent连接领取任务', 403);
  const requestId = rid(input.requestId), workerId = plain(input.workerId, 80, '执行器编号'), { row, value: c } = await taskRecord(db, workspaceId, taskId);
  if((c.executor==='platform')!==(actor.agentExecutor==='platform'))fail('FORBIDDEN','任务执行方式不匹配',403);
  await assertTaskAuthority(db, actor, c, now);
  if (actor.agentIdentity.id !== c.identityId) fail('FORBIDDEN', '任务不属于此Agent', 403);
  if (c.lease && c.lease.expiresAt > now && c.state === 'running') {
    if (c.lease.claimRequestId !== requestId || c.lease.workerId !== workerId) fail('AGENT_TASK_BUSY', '任务已由其他执行器领取', 409);
    const token = make(workspaceId, c.id, c.lease.id, c.lease.nonce);
    if (!equal(hash(token), c.lease.grantHash)) fail('AGENT_TASK_LEASE_INVALID', '执行授权已变化，请等待重新领取', 409);
    return { item: taskView(c, actor, now), token };
  }
  if (c.state !== 'queued' && c.state !== 'running' && !(c.state==='waiting_time'&&c.resumeAt!==undefined&&c.resumeAt<=now)) fail('AGENT_TASK_NOT_READY', '任务当前不能领取', 409);
  if (c.expiresAt <= now || usedRuntime(c, now) >= RUNTIME_LIMIT || c.stepsUsed >= STEP_LIMIT) fail('AGENT_TASK_BUDGET', '任务已达到执行限额', 409);
  const n = next(c, now, 'claimed', requestId, [workerId]); n.runtimeUsedMs = usedRuntime(c, now); n.lease = undefined;
  if (pendingProposalIds.length) { n.state = 'waiting_human'; n.waitingProposalIds = pendingProposalIds; await save(db, row, c, n); await event(db, n, actor, 'waiting_human', requestId, now); return { item: taskView(n, actor, now) }; }
  const runId = randomUUID(), nonce = randomUUID(), token = make(workspaceId, c.id, runId, nonce);
  n.state = 'running'; n.lease = { id: runId, nonce, grantHash: hash(token), startedAt: now, heartbeatAt: now, sequence: 0, expiresAt: Math.min(now + TASK_LEASE_MS, n.expiresAt, now + RUNTIME_LIMIT - n.runtimeUsedMs), claimRequestId: requestId, workerId };
  n.lastHeartbeatAt=now;
  n.resumeAt=undefined;
  if(n.platform)n.platform={...n.platform,nextRunAt:n.lease!.expiresAt};
  await save(db, row, c, n); await event(db, n, actor, 'claimed', requestId, now); return { item: taskView(n, actor, now), token };
}
export async function assertTaskLease(db: any, actor: TokenPayload, lease: AgentTaskLease, now: number, lock = false) {
  if (lock) await lockTaskRecord(db, lease.workspaceId, lease.taskId);
  const { row, value: c } = await taskRecord(db, lease.workspaceId, lease.taskId); await assertTaskAuthority(db, actor, c, now);
  if (c.state !== 'running' || !c.lease || c.lease.id !== lease.runId || !equal(c.lease.grantHash, lease.grantHash) || c.lease.expiresAt <= now || c.expiresAt <= now || usedRuntime(c, now) >= RUNTIME_LIMIT) fail('AGENT_TASK_LEASE_INVALID', '任务执行已停止或租约已失效', 401);
  return { row, value: c };
}
function platformEffect(c:TaskRecord,requestId:string,result:unknown){
  const pending=c.platform?.steps.at(-1);if(!pending||pending.result!==undefined||![pending.id,'mcp-'+pending.id].includes(requestId))return;
  c.platform={...c.platform!,steps:compactPlatformTaskSteps(c.platform!.steps.map(s=>s.id===pending.id?{...s,result,completedAt:c.updatedAt}:s)),nextRunAt:c.state==='running'&&c.lease?c.lease.expiresAt:0,issue:undefined,retryAt:undefined,failures:0};
}
export type PlatformTaskScanCursor={createdAt:string;id:string};
export type PlatformTaskJob={workspaceId:string;taskId:string;ownerId:string;version:number;exhausted?:boolean;waitingCondition?:boolean;scanCursor?:PlatformTaskScanCursor};
const RUNNABLE_SCAN_PAGE_MIN = 20;
const RUNNABLE_SCAN_PAGE_MAX = 50;
const RUNNABLE_SCAN_MAX_PAGES = 10;
function roundRobinJobs(jobs: PlatformTaskJob[], take: number): PlatformTaskJob[] {
  const buckets = new Map<string, PlatformTaskJob[]>();
  for (const job of jobs) {
    const key = `${job.workspaceId}:${job.ownerId}`;
    let bucket = buckets.get(key);
    if (!bucket) { bucket = []; buckets.set(key, bucket); }
    bucket.push(job);
  }
  const queues = [...buckets.values()];
  const result: PlatformTaskJob[] = [];
  let index = 0;
  while (result.length < take && queues.length > 0) {
    const bucket = queues[index];
    result.push(bucket.shift()!);
    if (bucket.length === 0) queues.splice(index, 1);
    else index++;
    if (index >= queues.length) index = 0;
  }
  return result;
}
/** Metadata-only scheduler scan returning both jobs and the explicit next cursor (no module-level state). */
export async function duePlatformTasksPage(db:any,now:number,take=2,scan?:{conditionsOnly?:boolean;after?:PlatformTaskScanCursor}):Promise<{jobs:PlatformTaskJob[];nextCursor?:PlatformTaskScanCursor}>{
  if(take<=0)return{jobs:[]};
  const states=scan?.conditionsOnly?['waiting_condition']:['queued','running','waiting_time'];
  const baseAnd=[{result:{path:[TASK_FIELD,'executor'],equals:'platform'}},{OR:states.map(state=>({result:{path:[TASK_FIELD,'state'],equals:state}}))},{result:{path:[TASK_FIELD,'expiresAt'],gte:now+1}},{result:{path:[TASK_FIELD,'stepsUsed'],lte:STEP_LIMIT-1}},{result:{path:[TASK_FIELD,'platform','nextRunAt'],lte:now}}];
  const fetchPage=(after:PlatformTaskScanCursor|undefined,limit:number)=>db.mistCommandReceipt.findMany({where:{inputHash:TASK_HASH,requestId:{startsWith:TASK_PREFIX},AND:after?[...baseAnd,{OR:[{createdAt:{gt:new Date(after.createdAt)}},{createdAt:new Date(after.createdAt),id:{gt:after.id}}]}]:baseAnd},orderBy:[{createdAt:'asc'},{id:'asc'}],take:limit});
  const toJobs=(rows:any[])=>rows.flatMap((row:any)=>{let c:TaskRecord;try{c=record(row,row.workspaceId);}catch{return[];}if(c.executor!=='platform'||!c.platform||!Array.isArray(c.platform.steps))return[];return[{workspaceId:c.workspaceId,taskId:c.id,ownerId:c.ownerId,version:c.version,...(c.state==='waiting_condition'?{waitingCondition:true,scanCursor:{createdAt:new Date(row.createdAt).toISOString(),id:row.id}}:{}),...(usedRuntime(c,now)>=RUNTIME_LIMIT?{exhausted:true}:{})}];});
  // Return spent grants as metadata work: filtering them after `take` can hide every
  // later runnable task forever. They must be parked before the next bounded scan.
  if(scan?.conditionsOnly){
    const rows=await fetchPage(scan.after,take);
    const lastRow=rows.length===take?rows.at(-1):undefined;
    return{jobs:toJobs(rows),nextCursor:lastRow?{createdAt:new Date(lastRow.createdAt).toISOString(),id:lastRow.id}:undefined};
  }
  const pageSize=Math.min(RUNNABLE_SCAN_PAGE_MAX,Math.max(RUNNABLE_SCAN_PAGE_MIN,take*2));
  let cursor=scan?.after;
  const collected:PlatformTaskJob[]=[];
  const seenKeys=new Set<string>();
  const seenBuckets=new Set<string>();
  let wrapped=!cursor;
  let lastCursor:PlatformTaskScanCursor|undefined=cursor;
  let reachedEnd=false;
  for(let page=0;page<RUNNABLE_SCAN_MAX_PAGES;page++){
    const rows=await fetchPage(cursor,pageSize);
    if(!rows.length){
      if(!wrapped){wrapped=true;cursor=undefined;lastCursor=undefined;continue;}
      reachedEnd=true;
      break;
    }
    const lastRow=rows[rows.length-1];
    const nextCursor:PlatformTaskScanCursor={createdAt:new Date(lastRow.createdAt).toISOString(),id:lastRow.id};
    if(cursor&&nextCursor.createdAt===cursor.createdAt&&nextCursor.id===cursor.id){reachedEnd=true;break;}
    lastCursor=nextCursor;
    for(const job of toJobs(rows)){
      const key=`${job.workspaceId}:${job.taskId}`;
      if(seenKeys.has(key))continue;
      seenKeys.add(key);
      seenBuckets.add(`${job.workspaceId}:${job.ownerId}`);
      collected.push(job);
    }
    if(rows.length<pageSize){
      if(!wrapped){wrapped=true;cursor=undefined;lastCursor=undefined;continue;}
      reachedEnd=true;
      break;
    }
    cursor=lastCursor;
    // Stop early once multiple tenant/owner buckets are represented and enough candidates are gathered.
    if(collected.length>=take&&seenBuckets.size>=Math.min(take,4))break;
  }
  return{jobs:roundRobinJobs(collected,take),nextCursor:reachedEnd?undefined:lastCursor};
}
/** Metadata-only scheduler scan; task contents are not released before fresh owner/scope checks. */
export async function duePlatformTasks(db:any,now:number,take=2,scan?:{conditionsOnly:boolean;after?:PlatformTaskScanCursor;onNextCursor?:(cursor:PlatformTaskScanCursor|undefined)=>void}):Promise<PlatformTaskJob[]>{
  const page=await duePlatformTasksPage(db,now,take,scan);
  scan?.onNextCursor?.(page.nextCursor);
  return page.jobs;
}
export async function savePlatformPlan(db:any,actor:AgentActor,lease:AgentTaskLease,plan:PlatformTaskPlan,now:number){
  await lockTaskRecord(db,lease.workspaceId,lease.taskId);const{row,value:c}=await assertTaskLease(db,actor,lease,now);
  if(c.executor!=='platform'||actor.agentExecutor!=='platform'||!c.platform)fail('FORBIDDEN','请使用平台任务执行器',403);
  const pending=c.platform.steps.at(-1);if(pending?.result===undefined&&pending)return pending;
  if(c.platform.steps.length>=PLATFORM_TASK_TURN_LIMIT)fail('AGENT_TASK_BUDGET','任务已达到模型轮次上限',409);
  const step=newPlatformTaskStep(plan,now),n={...next(c,now,'model_plan','plan-'+step.id,plan),platform:{...c.platform,steps:[...c.platform.steps,step],issue:undefined,retryAt:undefined,failures:0,checkpointBeforeIssue:undefined}};
  if(c.platform.checkpointBeforeIssue!==undefined)n.checkpoint=c.platform.checkpointBeforeIssue;
  await save(db,row,c,n);return step;
}
export async function savePlatformPlanBatch(db:any,actor:AgentActor,lease:AgentTaskLease,plans:PlatformTaskPlan[],now:number){
  await lockTaskRecord(db,lease.workspaceId,lease.taskId);const{row,value:c}=await assertTaskLease(db,actor,lease,now);
  if(c.executor!=='platform'||actor.agentExecutor!=='platform'||!c.platform)fail('FORBIDDEN','请使用平台任务执行器',403);
  let firstPending=c.platform.steps.length;
  while(firstPending>0&&c.platform.steps[firstPending-1].result===undefined)firstPending--;
  if(firstPending<c.platform.steps.length)return c.platform.steps.slice(firstPending);
  if(!plans.length||!plans.every(p=>PLATFORM_TASK_PARALLEL_READ_TOOLS.has(p.name)))fail('INVALID_INPUT','批量只读计划无效',400);
  if(c.platform.steps.length+plans.length>PLATFORM_TASK_TURN_LIMIT)fail('AGENT_TASK_BUDGET','任务已达到模型轮次上限',409);
  const created=plans.map(plan=>newPlatformTaskStep(plan,now));
  const n={...next(c,now,'model_plan','plan-batch-'+created[0].id,plans),platform:{...c.platform,steps:[...c.platform.steps,...created],issue:undefined,retryAt:undefined,failures:0,checkpointBeforeIssue:undefined}};
  if(c.platform.checkpointBeforeIssue!==undefined)n.checkpoint=c.platform.checkpointBeforeIssue;
  await save(db,row,c,n);return created;
}
const PLATFORM_READ_CLEAR_TOOLS = new Set([
  'bambook_get',
  'bambook_get_orders',
  'bambook_query',
  'bambook_related',
  'bambook_audit',
  'bambook_mail_receiving',
  'bambook_file_text',
]);
function stepClearsPlatformRequiresRead(step: PlatformTaskStep, result: unknown, task: TaskRecord): boolean {
  if (task.requiredRead) return false;
  if (!PLATFORM_READ_CLEAR_TOOLS.has(step.plan.name)) return false;
  const data = result as any;
  if (!data || typeof data !== 'object' || data.error) return false;
  if (!data.truncated && !data.object?.truncated) return true;
  // 单对象体积超 GET_LIMIT 被截断但已返回有效 object 时，允许解除普通确认/唤醒后的 requiresRead 避免永久死锁（强条件唤醒 requiredRead 已在首行排除）。
  if (step.plan.name === 'bambook_get' && data.object && typeof data.object === 'object' && !Array.isArray(data.object)) {
    return true;
  }
  return false;
}
export async function acknowledgePlatformStep(db:any,actor:AgentActor,lease:AgentTaskLease,stepId:string,result:unknown,now:number){
  await lockTaskRecord(db,lease.workspaceId,lease.taskId);const{row,value:c}=await assertTaskLease(db,actor,lease,now);
  if(c.executor!=='platform'||actor.agentExecutor!=='platform'||!c.platform)fail('FORBIDDEN','请使用平台任务执行器',403);
  const step=c.platform.steps.at(-1);if(!step||step.id!==stepId)fail('AGENT_TASK_CHANGED','执行步骤已变化',409);if(step.result!==undefined)return;
  const n={...next(c,now,'model_step','ack-'+stepId,[result]),platform:{...c.platform,steps:compactPlatformTaskSteps(c.platform.steps.map(s=>s.id===stepId?{...s,result,completedAt:new Date(now).toISOString()}:s)),failures:0,issue:undefined,retryAt:undefined,checkpointBeforeIssue:undefined}};
  if(c.platform.checkpointBeforeIssue!==undefined)n.checkpoint=c.platform.checkpointBeforeIssue;
  if(stepClearsPlatformRequiresRead(step,result,c)){
    n.platform.requiresRead=false;
    if(step.plan.name!=='bambook_get_orders')n.platform.requiresReadBeforeWrite=undefined;
  }
  await save(db,row,c,n);
}
export async function acknowledgePlatformStepBatch(db:any,actor:AgentActor,lease:AgentTaskLease,entries:Array<{id:string;result:unknown}>,now:number){
  if(!entries.length)return;
  await lockTaskRecord(db,lease.workspaceId,lease.taskId);const{row,value:c}=await assertTaskLease(db,actor,lease,now);
  if(c.executor!=='platform'||actor.agentExecutor!=='platform'||!c.platform)fail('FORBIDDEN','请使用平台任务执行器',403);
  const tail=c.platform.steps.slice(-entries.length);
  if(tail.length!==entries.length||tail.some((step,index)=>step.id!==entries[index].id))fail('AGENT_TASK_CHANGED','执行步骤已变化',409);
  if(tail.every(step=>step.result!==undefined))return;
  const byId=new Map(entries.map(entry=>[entry.id,entry.result]));
  const completedAt=new Date(now).toISOString();
  const n={...next(c,now,'model_step','ack-batch-'+entries[0].id,entries),platform:{...c.platform,steps:compactPlatformTaskSteps(c.platform.steps.map(s=>byId.has(s.id)&&s.result===undefined?{...s,result:byId.get(s.id),completedAt}:s)),failures:0,issue:undefined,retryAt:undefined,checkpointBeforeIssue:undefined}};
  if(c.platform.checkpointBeforeIssue!==undefined)n.checkpoint=c.platform.checkpointBeforeIssue;
  const clearedRead=tail.some((step,index)=>stepClearsPlatformRequiresRead(step,entries[index].result,c));
  const clearedWriteRead=tail.some((step,index)=>step.plan.name!=='bambook_get_orders'&&stepClearsPlatformRequiresRead(step,entries[index].result,c));
  if(clearedRead)n.platform.requiresRead=false;
  if(clearedWriteRead)n.platform.requiresReadBeforeWrite=undefined;
  await save(db,row,c,n);
}
/** Release only this completed local runner; human stop/pause or a revoked grant always wins. */
export type PlatformTaskReleaseIssue = 'model_unavailable' | 'model_timeout' | 'model_response_invalid' | 'daily_limit';
export type PlatformTaskReleasedState = 'waiting_human' | 'paused' | 'queued';
export async function releasePlatformTask(db:any,actor:AgentActor,lease:AgentTaskLease,issue:PlatformTaskReleaseIssue|undefined,now:number):Promise<PlatformTaskReleasedState>{
  await lockTaskRecord(db,lease.workspaceId,lease.taskId);const{row,value:c}=await assertTaskLease(db,actor,lease,now);
  if(c.executor!=='platform'||actor.agentExecutor!=='platform'||!c.platform)fail('FORBIDDEN','请使用平台任务执行器',403);
  if(!c.automationId&&c.waitingProposalIds.length>0){
    const requestId=randomUUID(),n={...next(c,now,'waiting_human',requestId,[c.waitingProposalIds]),state:'waiting_human' as const,runtimeUsedMs:usedRuntime(c,now),lease:undefined,checkpoint:`已提交 ${c.waitingProposalIds.length} 条待确认草稿，请本人确认。`,platform:{...c.platform,nextRunAt:0,retryAt:undefined,issue:undefined,failures:0,checkpointBeforeIssue:undefined}};
    await save(db,row,c,n);await event(db,n,actor,'waiting_human',requestId,now);return 'waiting_human';
  }
  if(issue==='daily_limit'){
    // 用量上限不是模型故障：立即暂停、不计失败次数；本人次日恢复后从原步骤继续。
    const requestId=randomUUID(),n={...next(c,now,'model_paused',requestId,['daily_limit']),state:'paused' as const,controlVersion:c.controlVersion+1,runtimeUsedMs:usedRuntime(c,now),lease:undefined,checkpoint:'今日小竹用量已达上限，任务已暂停；额度恢复后可在任务到期前继续。',platform:{...c.platform,nextRunAt:now+1000,retryAt:undefined,checkpointBeforeIssue:c.platform.checkpointBeforeIssue??c.checkpoint}};
    await save(db,row,c,n);await event(db,n,actor,'model_paused',requestId,now);return 'paused';
  }
  const failures = issue ? (c.platform.failures ?? 0) + 1 : c.platform.failures ?? 0;
  // The first full deadline already spaced out requests. Fast errors and repeated failures retain the existing backoff.
  const retryDelay = issue === 'model_timeout' && failures === 1 ? 5000
    : issue ? Math.min(300_000, 10_000 * 2 ** Math.min(failures, 5)) : 1000;
  const retryAt = now + retryDelay, paused = !!issue && failures >= 3;
  const visibleIssue = issue === 'model_timeout' ? 'model_unavailable' : issue;
  const requestId=randomUUID(),action=issue?(paused?'model_paused':'model_retry'):'recovering',n={...next(c,now,action,requestId,[issue??'interrupted']),state:paused?'paused' as const:'queued' as const,controlVersion:c.controlVersion+(paused?1:0),runtimeUsedMs:usedRuntime(c,now),lease:undefined,platform:{...c.platform,nextRunAt:retryAt,retryAt:issue&&!paused?retryAt:undefined,issue:visibleIssue,failures}};
  if(issue)n.checkpoint=issue==='model_response_invalid'
    ? (paused ? '小竹本轮处理遇到波动，已暂停；点击继续办理可从原步骤接着做。' : '小竹本轮处理遇到波动，稍后会自动从原步骤重试。')
    : (paused ? '小竹服务暂时繁忙，已暂停；点击继续办理可从原步骤接着做。' : '小竹服务暂时繁忙，稍后会自动从原步骤重试。');
  if(issue)n.platform.checkpointBeforeIssue=c.platform.checkpointBeforeIssue??c.checkpoint;
  await save(db,row,c,n);await event(db,n,actor,action,requestId,now);
  return n.state;
}
/** Deferring metadata never authorizes execution. A spent grant cannot regain its budget. */
export async function deferPlatformJob(db:any,job:PlatformTaskJob,now:number,delayMs=300_000){
  await lockTaskRecord(db,job.workspaceId,job.taskId);const{row,value:c}=await taskRecord(db,job.workspaceId,job.taskId);
  if(c.executor!=='platform'||!c.platform||c.ownerId!==job.ownerId||c.version!==job.version||!['queued','running','waiting_time','waiting_condition'].includes(c.state))return;
  const exhausted=usedRuntime(c,now)>=RUNTIME_LIMIT||c.stepsUsed>=STEP_LIMIT;
  const safeDelay=Math.max(300_000,Math.min(delayMs,3_600_000));
  await save(db,row,c,{...c,version:c.version+1,platform:{...c.platform,nextRunAt:exhausted?c.expiresAt:Math.min(c.expiresAt,now+safeDelay)}});
}
async function pastOperation(db: any, c: TaskRecord, requestId: string, action: string, input: unknown) {
  if (replay(c, action, requestId, input)) return true;
  const row = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId: c.workspaceId, requestId: EVENT_PREFIX + c.id + ':' + hash(requestId).slice(0, 32) } } });
  if (!row) return false;
  if (row.inputHash !== EVENT_HASH || row.result.operation?.action !== action || row.result.operation?.inputHash !== hash(JSON.stringify(input))) fail('CONFLICT', '操作编号已用于其他内容', 409);
  return true;
}
/** A monotonic heartbeat never revives a previous execution or replays an older renewal. */
export async function heartbeatTask(db: any, actor: TokenPayload, lease: AgentTaskLease, sequence: unknown, now: number) {
  if (sequence !== undefined && (!Number.isSafeInteger(sequence) || Number(sequence) < 1)) fail('INVALID_INPUT', '心跳编号无效', 400);
  await lockTaskRecord(db, lease.workspaceId, lease.taskId);
  const { row, value: c } = await assertTaskLease(db, actor, lease, now);
  if (!c.lease) fail('AGENT_TASK_LEASE_INVALID', '任务执行已停止或租约已失效', 401);
  const nextSequence = sequence === undefined ? c.lease.sequence + 1 : Number(sequence);
  if (nextSequence < c.lease.sequence) fail('AGENT_TASK_CHANGED', '旧心跳已失效', 409);
  if (nextSequence === c.lease.sequence) return taskView(c, actor, now);
  const n = { ...c, version: c.version + 1, lastHeartbeatAt:now,updatedAt: new Date(now).toISOString(), lease: { ...c.lease, sequence: nextSequence, heartbeatAt: now, expiresAt: Math.min(now + TASK_LEASE_MS, c.expiresAt, c.lease.startedAt + RUNTIME_LIMIT - c.runtimeUsedMs) } };
  if(n.platform)n.platform={...n.platform,nextRunAt:n.lease.expiresAt};
  await save(db, row, c, n); return taskView(n, actor, now);
}
export async function checkpointTask(db: any, actor: TokenPayload, lease: AgentTaskLease, input: Record<string, unknown>, now: number) {
  if (Object.keys(input).some(k => !['requestId', 'summary'].includes(k))) fail('INVALID_INPUT', '检查点字段无效', 400);
  const requestId = rid(input.requestId), summary = redactCredentials(plain(input.summary, 4000, '检查点'));
  await lockTaskRecord(db, lease.workspaceId, lease.taskId);
  const { row, value: c } = await assertTaskLease(db, actor, lease, now);
  if (await pastOperation(db, c, requestId, 'checkpoint', [summary])) return taskView(c, actor, now);
  const n = next(c, now, 'checkpoint', requestId, [summary]); n.checkpoint = summary;
  await save(db, row, c, n); await event(db, n, actor, 'checkpoint', requestId, now); return taskView(n, actor, now);
}
/** A durable time wait releases execution, never extends the original grant or resets its budget. */
export async function waitTaskUntil(db:any,actor:TokenPayload,lease:AgentTaskLease,input:Record<string,unknown>,now:number,prepareCondition?:(c:TaskRecord,target:TaskConditionTarget)=>Omit<TaskCondition,'nextCheckAt'>){
  if(!isAgentActor(actor))fail('FORBIDDEN','请使用本任务执行连接',403);
  if(Object.keys(input).some(k=>!['requestId','delaySeconds','until','summary','condition'].includes(k))||(input.delaySeconds===undefined)===(input.until===undefined))fail('INVALID_INPUT','请提供等待时长或明确时间',400);
  const target=taskConditionInput(input.condition),requestId=rid(input.requestId),summary=redactCredentials(plain(input.summary,2000,'等待说明')),values=[input.delaySeconds??null,input.until??null,summary,...(target?[target]:[])],action=target?'waiting_condition':'waiting_time';
  await lockTaskRecord(db,lease.workspaceId,lease.taskId);const{row,value:c}=await assertTaskLease(db,actor,lease,now);
  if(await pastOperation(db,c,requestId,action,values))return taskView(c,actor,now);
  let resumeAt:number;
  if(input.delaySeconds!==undefined){if(!Number.isSafeInteger(input.delaySeconds)||(input.delaySeconds as number)<30||(input.delaySeconds as number)>86400)fail('INVALID_INPUT','等待时长需为30秒至24小时',400);resumeAt=now+(input.delaySeconds as number)*1000;}
  else resumeAt=absoluteWaitTime(input.until);
  if(!Number.isFinite(resumeAt)||resumeAt<now+30_000||resumeAt>=c.expiresAt)fail('INVALID_INPUT','等待时间需在30秒后且早于任务到期',400);
  if(c.waitingProposalIds.length||hasUnansweredQuestion(c))fail('AGENT_TASK_NOT_READY','请先处理待本人确认或补充的事项',409);
  if(target&&!prepareCondition)fail('PRECONDITION','请先完整读取等待对象',422);
  const condition=target?prepareCondition!(c,target):undefined,n=next(c,now,action,requestId,values);n.state=action;n.resumeAt=resumeAt;n.runtimeUsedMs=usedRuntime(c,now);n.lease=undefined;n.checkpoint=summary;n.wakeReason=undefined;
  n.condition=condition?{...condition,nextCheckAt:Math.min(now+CONDITION_CHECK_MS,resumeAt)}:undefined;
  platformEffect(n,requestId,{status:action,resumeAt:new Date(resumeAt).toISOString()});
  if(n.platform)n.platform={...n.platform,nextRunAt:n.condition?.nextCheckAt??resumeAt,requiresRead:n.platform.requiresRead===true||c.sources.length>0};
  await save(db,row,c,n);await event(db,n,actor,action,requestId,now);return taskView(n,actor,now);
}
/** A condition check is bounded scheduling work, never an execution grant or a business read receipt. */
export async function checkTaskCondition(db:any,actor:TokenPayload,workspaceId:string,taskId:string,now:number,changed:(condition:TaskCondition)=>boolean):Promise<TaskRecord>{
  await lockTaskRecord(db,workspaceId,taskId);const{row,value:c}=await taskRecord(db,workspaceId,taskId);owner(actor,c);
  if(c.state!=='waiting_condition'||!c.condition||c.resumeAt===undefined)return c;
  await assertTaskAuthority(db,actor,c,now);
  if(c.expiresAt<=now||usedRuntime(c,now)>=RUNTIME_LIMIT||c.stepsUsed>=STEP_LIMIT||now<c.condition.nextCheckAt&&now<c.resumeAt)return c;
  const deadline=now>=c.resumeAt;
  if(!deadline&&!changed(c.condition)){
    const nextCheckAt=Math.min(now+CONDITION_CHECK_MS,c.resumeAt),n={...c,version:c.version+1,condition:{...c.condition,nextCheckAt},...(c.platform?{platform:{...c.platform,nextRunAt:nextCheckAt}}:{})};await save(db,row,c,n);return n;
  }
  const action=deadline?'condition_deadline':'condition_changed',requestId=randomUUID(),n=next(c,now,action,requestId,[c.condition.type,c.condition.id]);n.state='queued';n.requiredRead={type:c.condition.type,id:c.condition.id};n.condition=undefined;n.resumeAt=undefined;n.wakeReason=deadline?'deadline':'changed';
  if(n.platform)n.platform={...n.platform,nextRunAt:0,requiresRead:true};
  await save(db,row,c,n);await event(db,n,actor,action,requestId,now);return n;
}
/** Reserve attempts before the business transaction. Failed commands still consume a bounded step. */
export async function reserveTaskStep(db: any, actor: TokenPayload, lease: AgentTaskLease, requestId: string, intentHash: string, now: number) {
  rid(requestId);
  await lockTaskRecord(db, lease.workspaceId, lease.taskId);
  const { row, value: c } = await assertTaskLease(db, actor, lease, now), prior = c.operations.find(p => p.requestId === requestId);
  if (prior) { if (prior.inputHash !== intentHash) fail('REQUEST_CONFLICT', '任务操作编号已用于其他内容', 409); return false; }
  if (c.stepsUsed >= STEP_LIMIT) fail('AGENT_TASK_BUDGET', '任务已达到操作上限', 409);
  const n = { ...c, version: c.version + 1, stepsUsed: c.stepsUsed + 1, updatedAt: new Date(now).toISOString(), operations: [...c.operations, { requestId, inputHash: intentHash }] };
  await save(db, row, c, n); return true;
}
export async function changeTask(db: any, actor: TokenPayload, workspaceId: string, taskId: string, action: 'pause' | 'resume' | 'cancel', input: Record<string, unknown>, now: number, pendingProposalIds: string[]) {
  if (Object.keys(input).some(k => !['requestId', 'version'].includes(k)) || !Number.isSafeInteger(input.version)) fail('INVALID_INPUT', '任务操作无效', 400);
  const requestId = rid(input.requestId); await lockTaskRecord(db, workspaceId, taskId); const { row, value: c } = await taskRecord(db, workspaceId, taskId); owner(actor, c);
  const values = [input.version]; if (await pastOperation(db, c, requestId, action, values)) return taskView(c, actor, now);
  if (c.controlVersion !== input.version) fail('AGENT_TASK_CHANGED', '任务设置已更新，请核对状态', 409);
  if (['succeeded','failed','cancelled'].includes(c.state)) fail('AGENT_TASK_NOT_READY', '任务已结束', 409);
  if (action === 'resume') {
    await assertTaskAuthority(db, actor, c, now);
    if (c.expiresAt <= now || c.stepsUsed >= STEP_LIMIT || usedRuntime(c, now) >= RUNTIME_LIMIT) fail('AGENT_TASK_BUDGET', '任务已达到执行限额', 409);
    if (c.executor === 'platform') assertDailyRoom(await agentDailyUsage(db, workspaceId, actor.userId, now), false, c.automationTestRun ? 'test_run' : c.automationId ? 'automation' : 'manual');
  }
  const n = next(c, now, action, requestId, values); n.controlVersion++; n.runtimeUsedMs = usedRuntime(c, now); n.lease = undefined;
  n.state = action === 'cancel' ? 'cancelled' : action === 'pause' ? 'paused' : pendingProposalIds.length||hasUnansweredQuestion(c) ? 'waiting_human' : c.condition?'waiting_condition':c.resumeAt!==undefined&&c.resumeAt>now?'waiting_time':'queued';
  if(action==='cancel'||n.state==='queued'){n.resumeAt=undefined;n.condition=undefined;}
  if(action==='resume'&&n.state==='waiting_condition')n.condition={...n.condition!,nextCheckAt:Math.min(n.condition!.nextCheckAt,now)};
  n.waitingProposalIds = action === 'cancel' ? [] : pendingProposalIds;
  if(n.platform){if(n.platform.checkpointBeforeIssue!==undefined)n.checkpoint=n.platform.checkpointBeforeIssue;n.platform={...n.platform,nextRunAt:n.state==='waiting_time'?n.resumeAt!:n.state==='waiting_condition'?Math.min(n.condition!.nextCheckAt,now):0,retryAt:undefined,issue:undefined,checkpointBeforeIssue:undefined,...(action==='resume'?{failures:0}:{})};}
  await save(db, row, c, n); await event(db, n, actor, action, requestId, now); return taskView(n, actor, now);
}
/** Missing facts suspend the same durable task; an answer is data, never business approval. */
export async function askTaskQuestion(db:any,actor:TokenPayload,lease:AgentTaskLease,input:Record<string,unknown>,now:number){
  if(Object.keys(input).some(k=>!['requestId','question'].includes(k)))fail('INVALID_INPUT','提问字段无效',400);
  const requestId=rid(input.requestId),question=redactCredentials(plain(input.question,2000,'需要补充的资料'));
  await lockTaskRecord(db,lease.workspaceId,lease.taskId);
  // Intentionally no pastOperation replay: asking transitions to waiting_human and clears the lease,
  // so same-lease retries must fail at assertTaskLease (401). Checking after assertTaskLease would only
  // match a later run reusing an old requestId and falsely return running without suspending the task
  // (event() rejects duplicate requestIds with 409 CONFLICT instead); checking before would bypass fencing.
  const {row,value:c}=await assertTaskLease(db,actor,lease,now);
  if((c.questions??[]).length>=10)fail('AGENT_TASK_LIMIT','任务提问已达上限，请结束后重新安排',422);
  const n=next(c,now,'question',requestId,[question]);n.controlVersion++;n.state='waiting_human';n.runtimeUsedMs=usedRuntime(c,now);n.lease=undefined;
  n.questions=[...(c.questions??[]),{id:randomUUID(),question,askedAt:new Date(now).toISOString()}];n.checkpoint='等待本人补充资料。';
  platformEffect(n,requestId,{status:'waiting_human',questionId:n.questions.at(-1)!.id});
  await save(db,row,c,n);await event(db,n,actor,'question',requestId,now);return taskView(n,actor,now);
}
export async function answerTaskQuestion(db:any,actor:TokenPayload,workspaceId:string,taskId:string,input:Record<string,unknown>,now:number){
  if(isAgentActor(actor))fail('FORBIDDEN','资料须由本人补充',403);
  if(Object.keys(input).some(k=>!['requestId','version','questionId','answer'].includes(k))||!Number.isSafeInteger(input.version))fail('INVALID_INPUT','补充资料请求无效',400);
  const requestId=rid(input.requestId),questionId=id(input.questionId),answer=redactCredentials(plain(input.answer,4000,'补充资料'));
  await lockTaskRecord(db,workspaceId,taskId);const{row,value:c}=await taskRecord(db,workspaceId,taskId);owner(actor,c);await assertTaskAuthority(db,actor,c,now);
  const values=[input.version,questionId,answer];if(await pastOperation(db,c,requestId,'answered',values))return taskView(c,actor,now);
  if(c.controlVersion!==input.version)fail('AGENT_TASK_CHANGED','任务设置已更新，请核对状态',409);
  if(!['waiting_human','paused'].includes(c.state))fail('AGENT_TASK_NOT_READY','任务当前不等待补充资料',409);
  if(c.expiresAt<=now||c.stepsUsed>=STEP_LIMIT||usedRuntime(c,now)>=RUNTIME_LIMIT)fail('AGENT_TASK_BUDGET','任务已达到执行限额',409);
  const question=c.questions?.find(q=>q.id===questionId&&!q.answeredAt);if(!question)fail('AGENT_TASK_CHANGED','问题已处理，请刷新核对',409);
  const n=next(c,now,'answered',requestId,values);n.controlVersion++;n.lease=undefined;n.questions=c.questions!.map(q=>q.id===questionId?{...q,answer,answeredAt:new Date(now).toISOString()}:q);
  n.state=c.state==='paused'?'paused':n.waitingProposalIds.length||hasUnansweredQuestion(n)?'waiting_human':'queued';n.checkpoint='本人已补充资料；续办前核对原问题与答案。';
  if(n.platform){
    // An answer can complete a standalone reply. A business write still needs
    // a fresh read, and existing source or approval obligations stay in force.
    const requiresRead=n.platform.requiresRead===true||!!(c.requiredRead||c.lastProposalDecision||c.condition||c.automationId
      ||c.sources.length||c.intentRefs?.length||c.attachments?.length||c.waitingProposalIds.length);
    n.platform={...n.platform,nextRunAt:0,requiresRead,requiresReadBeforeWrite:requiresRead?undefined:true};
  }
  await save(db,row,c,n);await event(db,n,actor,'answered',requestId,now);return taskView(n,actor,now);
}
/** In the SAME transaction as proposal creation: non-whitelist commands stop immediately; allowlisted safe drafts may enqueue up to PLATFORM_TASK_DRAFT_BATCH_LIMIT within one platform run. */
export async function waitTaskForProposal(db: any, actor: TokenPayload, lease: AgentTaskLease, proposalId: string, requestId: string, now: number, options?: { keepRunning?: boolean; commandType?: string }) {
  await lockTaskRecord(db, lease.workspaceId, lease.taskId);
  const { row, value: c } = await assertTaskLease(db, actor, lease, now);
  if (c.automationTestRun || c.mode === 'read') fail('FORBIDDEN', '当前任务为只读试跑模式，禁止提交待确认提议', 403);
  const proposalIds = c.waitingProposalIds.includes(proposalId) ? [...c.waitingProposalIds] : [...c.waitingProposalIds, proposalId];
  const keepRunning = options?.keepRunning === true
    && c.executor === 'platform'
    && !c.automationId
    && typeof options.commandType === 'string'
    && BATCHABLE_SAFE_DRAFT_COMMANDS.has(options.commandType)
    && proposalIds.length < PLATFORM_TASK_DRAFT_BATCH_LIMIT;
  if (keepRunning) {
    const n = next(c, now, 'proposal_queued', requestId, [proposalId]);
    n.state = 'running'; n.waitingProposalIds = proposalIds;
    platformEffect(n, requestId, { status: 'awaiting_confirmation', proposalId });
    await save(db, row, c, n);
    return;
  }
  const n = next(c, now, 'waiting_human', requestId, [proposalId]);
  n.state = 'waiting_human'; n.runtimeUsedMs = usedRuntime(c, now); n.lease = undefined; n.waitingProposalIds = proposalIds;
  if(c.automationId){n.state='succeeded';n.waitingProposalIds=[];n.result='已留下待确认事项，请到“接着完成”处理。';}
  platformEffect(n,requestId,{status:'awaiting_confirmation',proposalId});
  await save(db, row, c, n); await event(db, n, actor, 'waiting_human', requestId, now);
}
/** Park a platform task that already enqueued safe draft proposals into waiting_human so the owner can confirm the whole batch. */
export async function parkTaskForPendingProposals(db: any, actor: TokenPayload, lease: AgentTaskLease, requestId: string, summary: unknown, now: number) {
  await lockTaskRecord(db, lease.workspaceId, lease.taskId);
  const { row, value: c } = await assertTaskLease(db, actor, lease, now);
  if (c.executor !== 'platform' || !c.waitingProposalIds.length) fail('AGENT_TASK_NOT_READY', '当前没有待确认提议', 409);
  const note = typeof summary === 'string' && summary.trim() ? redactCredentials(summary.trim().slice(0, 2000)) : `已提交 ${c.waitingProposalIds.length} 条待确认草稿，请本人确认。`;
  const n = next(c, now, 'waiting_human', requestId, [c.waitingProposalIds, note]);
  n.state = 'waiting_human'; n.runtimeUsedMs = usedRuntime(c, now); n.lease = undefined; n.checkpoint = note;
  platformEffect(n, requestId, { status: 'waiting_human', waitingProposalIds: [...c.waitingProposalIds] });
  await save(db, row, c, n); await event(db, n, actor, 'waiting_human', requestId, now);
  return taskView(n, actor, now);
}
/** Human confirmation/rejection is independent of the old executor lease and never revives it. */
export async function settleTaskProposal(db: any, actor: TokenPayload, workspaceId: string, taskId: string, proposalId: string, requestId: string, outcome: 'confirmed' | 'rejected', now: number) {
  await lockTaskRecord(db, workspaceId, taskId);
  const { row, value: c } = await taskRecord(db, workspaceId, taskId); owner(actor, c);
  // 自动规则的运行留下提议后已结束；本人的决定只作用于提议本身。
  if(c.automationId&&!c.waitingProposalIds.includes(proposalId))return false;
  if(outcome==='rejected'&&!c.waitingProposalIds.includes(proposalId))return false;
  if (!['running','waiting_human','paused'].includes(c.state)) fail('AGENT_TASK_NOT_READY', '所属任务已停止，不能继续执行', 409);
  if (outcome === 'confirmed') await assertTaskAuthority(db, actor, c, now);
  if ((outcome === 'confirmed' && c.expiresAt <= now) || !c.waitingProposalIds.includes(proposalId)) fail('AGENT_TASK_NOT_READY', '所属任务或提议已失效', 409);
  const n = next(c, now, outcome, requestId, [proposalId]); n.waitingProposalIds = c.waitingProposalIds.filter(p => p !== proposalId);
  if (c.state === 'running') n.runtimeUsedMs = usedRuntime(c, now);
  n.lease = undefined;
  n.lastProposalDecision={proposalId,outcome,at:new Date(now).toISOString()};
  if (c.state !== 'paused') n.state = n.waitingProposalIds.length||hasUnansweredQuestion(c) ? 'waiting_human' : 'queued';
  n.checkpoint = outcome === 'confirmed' ? '本人已确认上一步提议；续办前核对业务结果。' : '本人已拒绝上一步提议；续办前查看拒绝原因。';
  if(n.platform)n.platform={...n.platform,nextRunAt:0,requiresRead:true};
  await save(db, row, c, n); await event(db, n, actor, outcome, requestId, now);
  return n.executor==='platform'&&n.state==='queued';
}
export async function assertHumanTaskProposal(db: any, actor: TokenPayload, workspaceId: string, taskId: string, proposalId: string, now: number) {
  await lockTaskRecord(db, workspaceId, taskId);
  const c = (await taskRecord(db, workspaceId, taskId)).value; owner(actor, c); await assertTaskAuthority(db, actor, c, now);
  if (c.automationId) return;
  if (!['running','waiting_human','paused'].includes(c.state) || c.expiresAt <= now || !c.waitingProposalIds.includes(proposalId)) fail('AGENT_TASK_NOT_READY', '所属任务或提议已停止', 409);
}
function taskCompletion(c:TaskRecord,outcome:unknown):'succeeded'|'failed'|'cancelled'{
  if(outcome!=='failed')assertTaskBusinessRead(c);
  if(outcome==='stopped'){
    if(c.lastProposalDecision?.outcome!=='rejected')fail('AGENT_TASK_STOP_NOT_AUTHORIZED','尚无本人拒绝的提议，不能按此原因停止',422);
    if(!c.lastProposalDecision.readBack||c.platform?.requiresRead)fail('AGENT_TASK_READ_REQUIRED','请先回源读取当前业务，再报告停止结果',422);
    return 'cancelled';
  }
  return outcome as 'succeeded'|'failed';
}
export async function finishTask(db: any, actor: TokenPayload, lease: AgentTaskLease, input: Record<string, unknown>, now: number) {
  if (Object.keys(input).some(k => !['requestId','result','outcome'].includes(k)) || !['succeeded','failed','stopped'].includes(String(input.outcome))) fail('INVALID_INPUT', '任务结果无效', 400);
  const requestId = rid(input.requestId), result = redactCredentials(plain(input.result, 4000, '执行结果'));
  await lockTaskRecord(db, lease.workspaceId, lease.taskId);
  const { row, value: c } = await assertTaskLease(db, actor, lease, now);
  if (await pastOperation(db, c, requestId, 'finished', [input.outcome,result])) return taskView(c, actor, now);
  const completion=taskCompletion(c,input.outcome);
  if (c.waitingProposalIds.length) fail('AGENT_TASK_NOT_READY', '请先处理待确认提议', 409);
  const n = next(c, now, 'finished', requestId, [input.outcome,result]); n.state = completion;if(input.outcome==='stopped')n.stopReason='owner_declined'; n.result = result; n.runtimeUsedMs = usedRuntime(c, now); n.lease = undefined;platformEffect(n,requestId,{status:'finished',outcome:input.outcome});
  await save(db, row, c, n); await event(db, n, actor, 'finished', requestId, now); return taskView(n, actor, now);
}
export async function finishTaskSession(db:any,actor:TokenPayload,control:AgentTaskControlLease,workerId:string,input:Record<string,unknown>,now:number){
  if(Object.keys(input).some(k=>!['requestId','result','outcome'].includes(k))||!['succeeded','failed','stopped'].includes(String(input.outcome)))fail('INVALID_INPUT','任务结果无效',400);
  const requestId=rid(input.requestId),result=redactCredentials(plain(input.result,4000,'执行结果'));await lockTaskRecord(db,control.workspaceId,control.taskId);const{row,value:c}=await taskRecord(db,control.workspaceId,control.taskId);
  // Intentionally no pastOperation replay: finishing moves the task to a terminal state and invalidates
  // the control credential, so resolveTaskControl and assertTaskControl reject retries with 401 by design.
  // Checking after assertTaskControl is unreachable for terminal replays; checking before would bypass invalidation.
  await assertTaskControl(db,actor,control,now,workerId);
  if(c.state==='waiting_time'||c.state==='waiting_condition')fail('AGENT_TASK_NOT_READY','请到约定时间后重新读取再报告',409);
  const completion=taskCompletion(c,input.outcome);
  if(c.state==='paused'||c.state==='waiting_human'||c.waitingProposalIds.length)fail('AGENT_TASK_NOT_READY','任务已暂停或等待本人确认',409);
  if(c.lease&&c.lease.expiresAt>now&&c.lease.workerId!==workerId)fail('AGENT_TASK_BUSY','任务已由其他执行器领取',409);
  const n=next(c,now,'finished',requestId,[input.outcome,result]);n.state=completion;if(input.outcome==='stopped')n.stopReason='owner_declined';n.result=result;n.runtimeUsedMs=usedRuntime(c,now);n.lease=undefined;platformEffect(n,requestId,{status:'finished',outcome:input.outcome});
  await save(db,row,c,n);await event(db,n,actor,'finished',requestId,now);return taskView(n,actor,now);
}
export async function releaseTaskSession(db:any,actor:TokenPayload,control:AgentTaskControlLease,workerId:string,now:number):Promise<boolean>{
  await lockTaskRecord(db,control.workspaceId,control.taskId);
  const{row,value:c}=await taskRecord(db,control.workspaceId,control.taskId);
  await assertTaskControl(db,actor,control,now);
  const priorRevoked = Array.isArray(c.control?.revokedWorkerIds) ? c.control!.revokedWorkerIds : [];
  const alreadyRevoked = priorRevoked.includes(workerId);
  const holdsLease = c.state === 'running' && Boolean(c.lease) && c.lease!.workerId === workerId;
  if (alreadyRevoked && !holdsLease) return false;
  const requestId = randomUUID();
  const n = next(c, now, 'session_released', requestId, [workerId]);
  if (holdsLease) {
    n.runtimeUsedMs = usedRuntime(c, now);
    n.lease = undefined;
    n.state = c.waitingProposalIds.length || hasUnansweredQuestion(c) ? 'waiting_human' : 'queued';
  }
  if (n.control && !alreadyRevoked) {
    const nextRevoked = [...priorRevoked, workerId];
    if (nextRevoked.length > MAX_REVOKED_TASK_WORKERS) {
      // 超过吊销列表上限时直接失效整组 control，迫使重新签发控制令牌，不静默淘汰旧吊销记录。
      n.control = undefined;
    } else {
      n.control = { ...n.control, revokedWorkerIds: nextRevoked };
    }
  }
  await save(db, row, c, n);
  await event(db, n, actor, 'session_released', requestId, now);
  return true;
}
export async function resolveTaskCredential(db: any, token: unknown, now: number): Promise<AgentActor> {
  if (typeof token !== 'string' || token.length > 300) fail('AGENT_TASK_LEASE_INVALID', '任务执行凭据无效', 401);
  const match = /^bmt1_([0-9a-f-]{36})_([0-9a-f-]{36})_([0-9a-f-]{36})_([A-Za-z0-9_-]{43})$/.exec(token as string);
  if (!match || !match.slice(1,4).every(uuid)) fail('AGENT_TASK_LEASE_INVALID', '任务执行凭据无效', 401);
  const [, workspaceId, taskId, runId] = match!, c = (await taskRecord(db, workspaceId, taskId)).value;
  if (!c.lease || c.state !== 'running' || c.lease.id !== runId || c.lease.expiresAt <= now || !equal(c.lease.grantHash, hash(token as string))) fail('AGENT_TASK_LEASE_INVALID', '任务执行已停止或租约已失效', 401);
  const identity = (await identityRecord(db, workspaceId, c.identityId)).value;
  if (!identity.enabled || identity.ownerId !== c.ownerId || !identity.key || identity.key.revokedAt || identity.key.expiresAt <= now || !equal(identity.key.hash, c.authority.hash)) fail('AGENT_TASK_LEASE_INVALID', 'Agent连接已失效', 401);
  const raw = serviceActorFromIdentity(identity, c.authority.hash);
  if (c.mode === 'read' || c.automationTestRun) raw.agentMode = 'read';
  raw.permissionCeiling = [...c.ceiling]; raw.agentTaskLease = { workspaceId, taskId, runId, grantHash: hash(token as string), serviceLease: c.authority };
  return raw;
}
/**
 * 个人 Agent 每日用量（上海营业日平台执行任务与模型轮次）；按账号与自然月汇总的计量见下方 platformTaskUsage。
 * 费用按 2026-11-04 定案记到公司；收费与结算本期不做，这里只提供计量。
 */
export type AgentDailyUsage = {
  date: string;
  tasks: number;
  turns: number;
  automationTasks: number;
  automationTurns: number;
  testRunTasks: number;
  testRunTurns: number;
  companyTurns: number;
  limits: ReturnType<typeof agentDailyLimits>;
};
const USAGE_SCAN_PAGE_SIZE = 200;
const USAGE_SCAN_MAX_PAGES = 50;
const CONVERSATION_ACTIVITY_SCAN_LIMIT = Math.max(100, ACTIVE_TASK_LIMIT);
const USAGE_SCAN_SELECT = {
  id: true,
  workspaceId: true,
  requestId: true,
  actorId: true,
  inputHash: true,
  result: true,
};

async function scanTaskReceipts(db: any, where: Record<string, unknown>, onRow: (row: any) => void, errorMessage: string) {
  if (Object.prototype.hasOwnProperty.call(where, 'id')) {
    throw new Error('scanTaskReceipts where must not contain id cursor');
  }
  let after: string | undefined;
  let lastNormId: string | undefined;
  const seenIds = new Set<string>();
  for (let page = 0; page < USAGE_SCAN_MAX_PAGES; page++) {
    const pageWhere = after === undefined ? where : { ...where, id: { gt: after } };
    const rows: any[] = await db.mistCommandReceipt.findMany({
      where: pageWhere,
      orderBy: { id: 'asc' },
      take: USAGE_SCAN_PAGE_SIZE,
      select: USAGE_SCAN_SELECT,
    });
    if (!rows.length) return;
    if (rows.length > USAGE_SCAN_PAGE_SIZE) fail('AGENT_USAGE_SCAN_LIMIT', errorMessage, 503);
    let pageLastId = after;
    let pageLastNormId = lastNormId;
    for (const row of rows) {
      const rowId = typeof row?.id === 'string' && row.id ? row.id : undefined;
      const normId = rowId?.toLowerCase();
      if (!rowId || !normId || seenIds.has(normId) || (pageLastNormId !== undefined && normId <= pageLastNormId)) {
        fail('AGENT_USAGE_SCAN_LIMIT', '任务用量统计游标异常，已拒绝估算', 503);
      }
      seenIds.add(normId);
      pageLastId = rowId;
      pageLastNormId = normId;
      onRow(row);
    }
    if (rows.length < USAGE_SCAN_PAGE_SIZE) return;
    if (pageLastId === undefined || pageLastId === after) {
      fail('AGENT_USAGE_SCAN_LIMIT', '任务用量统计游标停滞，已拒绝估算', 503);
    }
    after = pageLastId;
    lastNormId = pageLastNormId;
  }
  const probe: any[] = await db.mistCommandReceipt.findMany({
    where: { ...where, id: { gt: after } },
    orderBy: { id: 'asc' },
    take: 1,
    select: { id: true },
  });
  if (probe.length > 0) fail('AGENT_USAGE_SCAN_LIMIT', errorMessage, 503);
}

/**
 * 今日（上海营业日）平台任务用量：本人新建任务数、本人与全公司模型调用次数。
 * 任务最长有效 24 小时，叠加 48 小时缓冲，按创建时间限定在过去 72 小时至未来 24 小时的扫描范围。
 */
export async function agentDailyUsage(db: any, workspaceId: string, ownerId: string, now: number, env: NodeJS.ProcessEnv = process.env): Promise<AgentDailyUsage> {
  const date = mistBusinessDate(new Date(now)), limits = agentDailyLimits(env);
  const where = { workspaceId, inputHash: TASK_HASH, requestId: { startsWith: TASK_PREFIX }, createdAt: { gte: new Date(now - 2 * 86400_000 - TASK_TTL), lte: new Date(now + 86400_000) } };
  let tasks = 0, turns = 0, automationTasks = 0, automationTurns = 0, testRunTasks = 0, testRunTurns = 0, companyTurns = 0;
  await scanTaskReceipts(db, where, row => {
    let c: TaskRecord; try { c = record(row, workspaceId); } catch { return; }
    if (c.executor !== 'platform') return;
    const today = (c.platform?.steps ?? []).filter(s => typeof s.at === 'string' && mistBusinessDate(s.at) === date).length;
    companyTurns += today;
    if (c.ownerId === ownerId) {
      if (c.automationTestRun) {
        testRunTurns += today;
        if (mistBusinessDate(c.createdAt) === date) testRunTasks++;
      } else if (c.automationId) {
        automationTurns += today;
        if (mistBusinessDate(c.createdAt) === date) automationTasks++;
      } else {
        turns += today;
        if (mistBusinessDate(c.createdAt) === date) tasks++;
      }
    }
  }, '今日任务记录超出安全扫描上限，请稍后重试');
  return { date, tasks, turns, automationTasks, automationTurns, testRunTasks, testRunTurns, companyTurns, limits };
}
/** 达到每日上限时拒绝：手动任务、正式自动规则任务与自动规则试跑任务三路隔离个人日配额，共享全公司安全上限；新建任务同时检查任务数，继续执行只检查模型调用次数。 */
export function assertDailyRoom(u: AgentDailyUsage, creating: boolean, kind: boolean | 'manual' | 'automation' | 'test_run' = false) {
  if (u.companyTurns >= u.limits.turnsPerCompany) fail('AGENT_DAILY_LIMIT', '公司今日小竹用量已达上限，明天再安排', 429);
  const bucket = kind === true ? 'automation' : kind === false ? 'manual' : kind;
  if (bucket === 'test_run') {
    const testTasks = u.testRunTasks ?? 0;
    const testTurns = u.testRunTurns ?? 0;
    if (testTurns >= u.limits.turnsPerUser || creating && testTasks >= u.limits.tasksPerUser) {
      fail('AGENT_DAILY_LIMIT', '今日自动规则试跑用量已达上限，明天再试', 429);
    }
    return;
  }
  if (bucket === 'automation') {
    if (u.automationTurns >= u.limits.turnsPerUser || creating && u.automationTasks >= u.limits.tasksPerUser) {
      fail('AGENT_DAILY_LIMIT', '今日自动规则小竹用量已达上限，明天再安排', 429);
    }
    return;
  }
  if (u.turns >= u.limits.turnsPerUser || creating && u.tasks >= u.limits.tasksPerUser) fail('AGENT_DAILY_LIMIT', '你今日的小竹用量已达上限，明天再安排', 429);
}
export async function platformTaskUsage(db: any, workspaceId: string, month: string, ownerId?: string) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match) return [];
  const year = Number(match[1]), mon = Number(match[2]);
  // Shanghai (UTC+8) natural month bounds with ±1 day cushion for clock skew / cross-timezone boundaries.
  const monthStartMs = Date.UTC(year, mon - 1, 1) - 8 * 3600_000;
  const monthEndMs = Date.UTC(year, mon, 1) - 8 * 3600_000;
  const where = {
    workspaceId,
    inputHash: TASK_HASH,
    requestId: { startsWith: TASK_PREFIX },
    ...(ownerId ? { actorId: ownerId } : {}),
    createdAt: { gte: new Date(monthStartMs - 86400_000), lt: new Date(monthEndMs + 86400_000) },
  };
  const out = new Map<string, { ownerId: string; ownerName: string; tasks: number; modelTurns: number; runtimeMs: number }>();
  await scanTaskReceipts(db, where, row => {
    let c: TaskRecord;
    try { c = record(row, workspaceId); if(c.executor!=='platform'||mistBusinessDate(c.createdAt).slice(0,7)!==month)return; } catch { return; }
    const u = out.get(c.ownerId) ?? { ownerId: c.ownerId, ownerName: c.ownerName, tasks: 0, modelTurns: 0, runtimeMs: 0 };
    u.tasks++; u.modelTurns += c.platform?.steps?.length ?? 0; u.runtimeMs += c.runtimeUsedMs || 0; out.set(c.ownerId, u);
  }, '月度任务记录超出安全扫描上限，请缩小查询范围');
  return [...out.values()].sort((a, b) => b.modelTurns - a.modelTurns || a.ownerName.localeCompare(b.ownerName));
}
export async function listTasks(db: any, actor: TokenPayload, workspaceId: string, cursor: unknown, now: number, sourcesVisible: (c:TaskRecord)=>boolean|Promise<boolean> = ()=>true) {
  const where: any = { workspaceId, actorId: actor.userId, inputHash: TASK_HASH };
  if ((actor as AgentActor).agentIdentity) where.AND = [{ result: { path: [TASK_FIELD, 'identityId'], equals: (actor as AgentActor).agentIdentity!.id } }];
  if (cursor !== undefined) {
    let value: any;
    try { if (typeof cursor !== 'string' || cursor.length > 300) throw Error(); value = JSON.parse(Buffer.from(cursor, 'base64url').toString()); } catch { fail('INVALID_INPUT', '翻页位置无效', 400); }
    if (!uuid(value?.id) || typeof value?.at !== 'string' || !Number.isFinite(Date.parse(value.at))) fail('INVALID_INPUT', '翻页位置无效', 400);
    where.OR = [{ createdAt: { lt: new Date(value.at) } }, { createdAt: new Date(value.at), id: { lt: value.id } }];
  }
  const rows = await db.mistCommandReceipt.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 31 }), page = rows.slice(0,30), last = page.at(-1);
  const parsed: TaskRecord[] = [];
  const identityIds = new Set<string>();
  for (const row of page) {
    let c: TaskRecord;
    try { c = record(row, workspaceId); } catch { continue; }
    parsed.push(c);
    if (isAgentActor(actor) || !['succeeded', 'failed', 'cancelled'].includes(c.state)) {
      if (c.identityId) identityIds.add(c.identityId);
      if (c.authority?.id) identityIds.add(c.authority.id);
    }
  }
  const prefetchedIdentities = identityIds.size ? await loadIdentitiesByIds(db, workspaceId, identityIds) : undefined;
  const items: AgentTaskView[] = [];
  for (const c of parsed) {
    let valid = true;
    try { await assertTaskViewAuthority(db, actor, c, now, prefetchedIdentities); } catch (e) { if (!(e instanceof MistApiError)) throw e; valid = false; }
    items.push(taskView(c, actor, now, valid&&await sourcesVisible(c)));
  }
  return { items, nextCursor: rows.length > 30 && last ? Buffer.from(JSON.stringify({ at: new Date(last.createdAt).toISOString(), id: last.id })).toString('base64url') : null };
}

/** Find live work without scanning or paging through completed conversation history. */
export async function personalTaskActivityCandidates(db: any, workspaceId: string, ownerId: string, now: number, conversationId?: string): Promise<TaskRecord[]> {
  const at = (key: string, condition: { equals: string } | { gte: number }) => ({ result: { path: [TASK_FIELD, key], ...condition } });
  const states = conversationId === undefined ? ['queued', 'running'] : UNFINISHED_TASK_STATES;
  const rows = await db.mistCommandReceipt.findMany({
    where: {
      workspaceId, actorId: ownerId, inputHash: TASK_HASH,
      // The task TTL never extends. Bound the actor/createdAt index scan even when idle.
      createdAt: { gt: new Date(now - TASK_TTL) },
      AND: [
        at('identityId', { equals: personalIdentityId(workspaceId, ownerId) }),
        at('executor', { equals: 'platform' }),
        { OR: states.map(state => at('state', { equals: state })) },
        at('expiresAt', { gte: now + 1 }),
        ...(conversationId === undefined ? [] : [at('conversationId', { equals: conversationId })]),
      ],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: conversationId === undefined ? ACTIVE_TASK_LIMIT : CONVERSATION_ACTIVITY_SCAN_LIMIT,
  });
  return rows.map((row: unknown) => record(row, workspaceId));
}

// Reuse containsDisplayToken (which uses (?<![A-Za-z0-9]) instead of \b so x_bms1_/x_sk- cannot slip past),
// plus a narrow fallback keeping dot-separated custom tokens, uppercase sk-, and 8-char Bearer prefixes blocked.
const ACTIVITY_CREDENTIAL_FALLBACK_RE = /(?<![A-Za-z0-9])(?:(?:bma1|bmc1|bms1|bmt1|aft1)[._][A-Za-z0-9_-]+|(?:Bearer\s+|sk-)[A-Za-z0-9_-]{8,})/i;

function activityText(value: string | undefined) {
  if (!value || containsDisplayToken(value) || ACTIVITY_CREDENTIAL_FALLBACK_RE.test(value)) return;
  return value.replace(/[\u0000-\u001f\u007f\s]+/gu, ' ').trim() || undefined;
}

export function personalTaskActivity(view: AgentTaskView): AgentTaskActivity | undefined {
  if ((view.state !== 'running' && view.state !== 'queued') || view.waitingProposalIds.length
    || view.questions?.some(question => !question.answeredAt)) return;
  const last = view.trail?.at(-1);
  const currentStep = view.executionStage === 'tool' && last && !last.completed ? activityText(last.label) : undefined;
  return {
    id: view.id,
    name: activityText(view.name) ?? '小竹任务',
    state: view.state,
    ...(view.executionStage && { executionStage: view.executionStage }),
    ...(view.runnerStatus && { runnerStatus: view.runnerStatus }),
    ...(view.state === 'queued' && view.executionIssue?.retryAt && { retrying: true }),
    ...(currentStep && { currentStep }),
  };
}
export function assertTaskBusinessRead(c:TaskRecord){if(c.requiredRead)fail('AGENT_TASK_READ_REQUIRED','请先重新完整读取等待对象',422);}
export async function saveTaskSources(db: any, actor: TokenPayload, lease: AgentTaskLease, sources: TaskSourceRef[], now: number,fullRead?:TaskConditionTarget) {
  await lockTaskRecord(db, lease.workspaceId, lease.taskId);
  const {row,value:c}=await assertTaskLease(db,actor,lease,now);
  const satisfied=!!fullRead&&c.requiredRead?.type===fullRead.type&&c.requiredRead.id===fullRead.id;
  const refusalRead=!!fullRead&&c.lastProposalDecision?.outcome==='rejected'&&!c.lastProposalDecision.readBack;
  if(JSON.stringify(c.sources)===JSON.stringify(sources)&&!satisfied&&!refusalRead)return;
  await save(db,row,c,{...c,version:c.version+1,sources,...(satisfied?{requiredRead:undefined}:{}),...(refusalRead?{lastProposalDecision:{...c.lastProposalDecision!,readBack:true}}:{})});
}
export async function advanceTaskSources(db:any,actor:TokenPayload,workspaceId:string,taskId:string,keys:string[][]|null,revision:number){
  if(!keys)return;await lockTaskRecord(db,workspaceId,taskId);const{row,value:c}=await taskRecord(db,workspaceId,taskId);owner(actor,c);let changed=false;
  const sources=c.sources.map(ref=>{if(ref.observedRevision===undefined)return ref;const prefix=ref.path.split('.').map(k=>'k:'+k);const touched=keys.filter(key=>prefix.every((p,i)=>key[i]===p)&&(key.length<=prefix.length||key[prefix.length]==='i:'+ref.id));if(!touched.length)return ref;changed=true;if(ref.path==='email.messages'){const fields:Record<string,number>=Object.create(null);if(ref.fieldRevisions){for(const [k,v] of Object.entries(ref.fieldRevisions)){if(k==='__proto__'||k==='constructor'||k==='prototype')continue;fields[k]=v;}}for(const key of touched){const field=key[prefix.length+1];if(!field?.startsWith('k:'))continue;const name=field.slice(2);if(name==='__proto__'||name==='constructor'||name==='prototype')continue;fields[name]=revision;}return{...ref,fieldRevisions:fields};}return{...ref,observedRevision:revision};});
  if(changed)await save(db,row,c,{...c,version:c.version+1,sources});
}
export function readTaskRecord(row:any,workspaceId:string){return record(row,workspaceId);}
/** Reading a personal reminder changes neither the business state nor the task control version. */
export async function markTaskNoticeRead(db:any,actor:TokenPayload,workspaceId:string,taskId:string,key:string,version:number,now:number){
  if(isAgentActor(actor))fail('FORBIDDEN','提醒只供本人管理',403);
  const{row,value:c}=await taskRecord(db,workspaceId,taskId);owner(actor,c);
  if(c.version!==version)fail('AGENT_TASK_CHANGED','任务已更新，请刷新核对',409);
  if(!/^[a-f0-9]{64}$/.test(key))fail('INVALID_INPUT','提醒编号无效',400);
  if(c.noticeRead?.key===key)return;
  await save(db,row,c,{...c,version:c.version+1,noticeRead:{key,at:new Date(now).toISOString()}});
}
export async function taskHistory(db:any,actor:TokenPayload,workspaceId:string,taskId:string,cursor:unknown){
  const c=(await taskRecord(db,workspaceId,taskId)).value;owner(actor,c);
  const where:any={workspaceId,actorId:c.ownerId,inputHash:EVENT_HASH,requestId:{startsWith:EVENT_PREFIX+c.id+':'}};
  if(cursor!==undefined){let value:any;try{if(typeof cursor!=='string'||cursor.length>300)throw Error();value=JSON.parse(Buffer.from(cursor,'base64url').toString());}catch{fail('INVALID_INPUT','翻页位置无效',400);}if(!uuid(value?.id)||typeof value?.at!=='string'||!Number.isFinite(Date.parse(value.at)))fail('INVALID_INPUT','翻页位置无效',400);where.OR=[{createdAt:{lt:new Date(value.at)}},{createdAt:new Date(value.at),id:{lt:value.id}}];}
  const rows=await db.mistCommandReceipt.findMany({where,orderBy:[{createdAt:'desc'},{id:'desc'}],take:31}),page=rows.slice(0,30),last=page.at(-1);
  return {items:page.map((row:any)=>row.result.event as AgentTaskEvent),nextCursor:rows.length>30&&last?Buffer.from(JSON.stringify({at:new Date(last.createdAt).toISOString(),id:last.id})).toString('base64url'):null};
}
