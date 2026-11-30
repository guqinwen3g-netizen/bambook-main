import type { MistStoredFile } from './files';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { TokenPayload } from '../auth/service';
import { hasScope } from '../auth/permissionService';
import { AGENT_TASK_ISSUE_LABEL, activeAgentTaskStep, agentTaskActivityText, normalizeAgentTaskIntentRefs, TASK_ACCESS_BATCH_LIMIT, type AgentTaskActivity, type AgentTaskEvent, type AgentTaskQuestion, type AgentTaskView, type AgentTaskIntentRef, type AttachmentScopeCorrection } from '../shared/mistAgentTasks';
import { WORKBOOK_SELECTION_QUESTION, isWorksheetNameQuestion, taskAttachmentLabels, type TaskAttachmentRef, type TaskMailAttachmentRef } from '../shared/mistTaskAttachments';
import { personalTaskDisplayName, splitTaskRequest, TASK_HISTORY_TURNS } from '../shared/mistTaskHistoryText';
import { taskIntentCeilingAllows } from './agentTaskIntentRefs';
import { validConversationId } from './agentConversations';
import { isAgentActor, type AgentActor } from './agentDelegation';
import { identityRecord, personalIdentityId, assertServiceLease, serviceActorFromIdentity, type AgentServiceLease } from './agentIdentities';
import { fail, MistApiError } from './errors';
import { taskScopeHash, type TaskSourceRef } from './agentTaskVisibility';
import { bindDueOrderScopeHash, type DueOrderScope } from './agentDueOrderScope';
import {attachmentScopeCorrectionRanges,compactPlatformTaskSteps,matchesAttachmentScopeCorrection,newPlatformTaskStep,requestedTaskAttachmentScope,requestsProvidedMaterialsOnly,scopedAttachmentTaskSteps,PLATFORM_TASK_TURN_LIMIT,type PlatformTaskPlan,type PlatformTaskProgress,type TaskAttachmentReadScope} from './platformTaskPlan';
import{responseLocale,type ResponseLocale}from'./responseLanguage';
import {CONDITION_CHECK_MS,taskConditionInput,type TaskCondition,type TaskConditionTarget} from './agentTaskConditions';

export const TASK_PREFIX = 'mist-revision:agent-task:';
const TASK_CREATION_PREFIX = TASK_PREFIX + 'create:';
export const TASK_HASH = 'mist-agent-task:v1';
export const TASK_FIELD = '__agentTask';
import { agentDailyLimits, agentTaskLimits } from './agentLimits';
import { mistBusinessDate } from '../shared/mistBusinessClock';
import { platformTrail } from './agentTaskTrail';
import { VOICE_SESSION_TOOL_LIMIT } from './voice/protocol';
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
const taskEventKey = (taskId: string, requestId: string) => EVENT_PREFIX + taskId + ':' + hash(requestId).slice(0, 32);
const DAILY_MODEL_QUOTA_PAUSE_INPUT=['daily_limit'] as const;
const DAILY_MODEL_QUOTA_PAUSE_HASH=hash(JSON.stringify(DAILY_MODEL_QUOTA_PAUSE_INPUT));
const equal = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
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
  TASK_CREATION_PREFIX + hash(ownerId + ':' + requestId).slice(0, 32);
const isVoiceRequestId = (value: unknown): value is string => typeof value === 'string' && /^voice-[a-f0-9]{56}$/.test(value);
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
export type AgentTaskLease = { workspaceId: string; taskId: string; runId: string; grantHash: string; serviceLease: AgentServiceLease };
export type AgentTaskControlLease = { workspaceId:string; taskId:string; hash:string };
export type MakeTaskCredential = (workspaceId: string, taskId: string, runId: string, nonce: string) => string;
export type MakeTaskControl = (workspaceId:string,taskId:string,generation:string)=>string;
export type TaskConversationHistory = { taskIds: string[]; authorityTaskIds: string[] };
export type WorkbookScopeQuestion = {key:string;kind:'file'|'worksheet';options:readonly {value:string;label:string}[]};
type StoredTaskQuestion=AgentTaskQuestion&{workbookScopeChoice?:WorkbookScopeQuestion};

export function boundWorkbookChoices(questions?:readonly AgentTaskQuestion[]):ReadonlyMap<string,string>{
  const choices=new Map<string,string>();
  for(const question of (questions??[]) as readonly StoredTaskQuestion[]){
    const choice=question.workbookScopeChoice;
    const selected=question.answeredAt&&choice?.options.find(option=>option.label===question.answer||option.value===question.answer);
    if(choice&&selected)choices.set(choice.key,selected.value);
  }
  return choices;
}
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
  mailAttachmentOrigins?: TaskMailAttachmentRef[];
  attachmentReadScopes?: TaskAttachmentReadScope[];
  mode: 'read'|'operate';
  lastHeartbeatAt?:number;
  control?:{generation:string;hash:string;issuedAt:number};
  stepsUsed: number; runtimeUsedMs: number; checkpoint: string; result: string; waitingProposalIds: string[];
  lastProposalDecision?:{proposalId:string;outcome:'confirmed'|'rejected';readBack?:boolean;stepOffset?:number};
  stopReason?:'owner_declined';
  questions?:StoredTaskQuestion[];
  /** 由自动规则触发：遇到待确认提议时本次运行结束，提议留给本人。 */
  automationId?:string;
  dueOrderScope?:DueOrderScope;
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
  lease?: { id: string; nonce: string; grantHash: string; startedAt: number; expiresAt: number; heartbeatAt: number; sequence: number; claimRequestId: string; workerId: string; modelTurnAt?: number; preparedImageCount?: number; preparedPdfPageCount?: number };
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

export async function taskFromCreationReceipt(db: any, actor: TokenPayload, workspaceId: string, requestId: unknown, scope: 'manual' | 'personal') {
  const key = taskCreationReceiptKey(actor.userId, rid(requestId));
  const receipt = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId, requestId: key } } });
  if (receipt?.workspaceId !== workspaceId || receipt.actorId !== actor.userId || !uuid(receipt.result?.id))
    fail('NOT_FOUND', '任务不存在或无权访问', 404);
  const { value: task } = await taskRecord(db, workspaceId, receipt.result.id);
  owner(actor, task);
  if (task.automationId) fail('NOT_FOUND', '任务不存在或无权访问', 404);
  if (scope === 'personal') {
    if (task.executor !== 'platform') fail('NOT_FOUND', '任务不存在或无权访问', 404);
    const { value: identity } = await identityRecord(db, workspaceId, task.identityId);
    if (identity.kind !== 'personal' || identity.ownerId !== actor.userId) fail('NOT_FOUND', '任务不存在或无权访问', 404);
  }
  return task;
}

async function currentVoiceReceiptTasks(db: any, actor: TokenPayload, workspaceId: string, keys: string[]) {
  const selected = new Map<string, TaskRecord>();
  if (!keys.length) return selected;
  const identityId = personalIdentityId(workspaceId, actor.userId);
  try {
    const { value: identity } = await identityRecord(db, workspaceId, identityId);
    if (identity.kind !== 'personal' || identity.ownerId !== actor.userId) return selected;
  } catch (error) { if (error instanceof MistApiError && error.status === 404) return selected; throw error; }
  const rows: any[] = await db.mistCommandReceipt.findMany({ where: {
    workspaceId, actorId: actor.userId, inputHash: TASK_HASH, requestId: { in: keys },
  } });
  for (const row of rows) {
    try {
      const task = record(row, workspaceId);
      if (task.ownerId === actor.userId && isPersonalPlatformTask(task)) selected.set(row.requestId, task);
    } catch (error) { if (!(error instanceof MistApiError)) throw error; }
  }
  return selected;
}

export async function tasksFromVoiceSessionReceipts(db: any, actor: TokenPayload, workspaceId: string, sessionId: unknown, conversationId: unknown): Promise<Array<{ requestId: string; task: TaskRecord }>> {
  if (!uuid(sessionId) || !validConversationId(conversationId)) fail('INVALID_INPUT', '语音会话或对话编号无效', 400);
  const receipts = await db.mistCommandReceipt.findMany({
    where: { workspaceId, actorId: actor.userId, requestId: { startsWith: TASK_CREATION_PREFIX }, AND: [
      { result: { path: ['voice', 'sessionId'], equals: sessionId } },
      { result: { path: ['voice', 'conversationId'], equals: conversationId } },
    ] },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: VOICE_SESSION_TOOL_LIMIT,
  });
  const entries: Array<{ taskKey: string; requestId: string }> = [];
  for (const receipt of receipts) {
    const taskId = receipt.result?.id, voice = receipt.result?.voice;
    if (receipt.workspaceId === workspaceId && receipt.actorId === actor.userId && uuid(taskId)
      && voice?.sessionId === sessionId && voice.conversationId === conversationId
      && isVoiceRequestId(voice.requestId) && receipt.requestId === taskCreationReceiptKey(actor.userId, voice.requestId)) {
      entries.push({ taskKey: TASK_PREFIX + taskId, requestId: voice.requestId });
    }
  }
  const byKey = await currentVoiceReceiptTasks(db, actor, workspaceId, entries.map(entry => entry.taskKey));
  return entries.flatMap(({ taskKey, requestId }) => {
    const task = byKey.get(taskKey);
    return task?.conversationId === conversationId ? [{ requestId, task }] : [];
  });
}

export type VoiceAnswerContext = { sessionId: string; conversationId: string };
type VoiceAnswerOperation = VoiceAnswerContext & { questionId: string; requestId: string; version: number };
export type VoiceSessionAnswerReceipt = { taskId: string; questionId: string; requestId: string };

/** A voice-prefixed client request is not proof that a voice session submitted the answer. */
export async function answersFromVoiceSessionReceipts(db: any, actor: TokenPayload, workspaceId: string, sessionId: unknown, conversationId: unknown): Promise<Array<VoiceSessionAnswerReceipt & { task: TaskRecord }>> {
  if (!uuid(sessionId) || !validConversationId(conversationId)) fail('INVALID_INPUT', '语音会话或对话编号无效', 400);
  const rows = await db.mistCommandReceipt.findMany({
    where: { workspaceId, actorId: actor.userId, inputHash: EVENT_HASH, requestId: { startsWith: EVENT_PREFIX }, AND: [
      { result: { path: ['voiceAnswer', 'sessionId'], equals: sessionId } },
      { result: { path: ['voiceAnswer', 'conversationId'], equals: conversationId } },
    ] },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: VOICE_SESSION_TOOL_LIMIT,
  });
  const entries: Array<VoiceSessionAnswerReceipt & { version: number; inputHash: string }> = [];
  for (const row of rows) {
    const { taskId, operation, voiceAnswer } = row.result ?? {};
    if (row.workspaceId !== workspaceId || row.actorId !== actor.userId || row.inputHash !== EVENT_HASH
      || !uuid(taskId) || operation?.action !== 'answered' || typeof operation.inputHash !== 'string'
      || voiceAnswer?.sessionId !== sessionId || voiceAnswer.conversationId !== conversationId
      || !uuid(voiceAnswer.questionId) || !isVoiceRequestId(voiceAnswer.requestId) || !Number.isSafeInteger(voiceAnswer.version)
      || row.requestId !== taskEventKey(taskId, voiceAnswer.requestId)) continue;
    entries.push({ taskId, questionId: voiceAnswer.questionId, requestId: voiceAnswer.requestId,
      version: voiceAnswer.version, inputHash: operation.inputHash });
  }
  const byKey = await currentVoiceReceiptTasks(db, actor, workspaceId, [...new Set(entries.map(entry => TASK_PREFIX + entry.taskId))]);
  return entries.flatMap(({ taskId, questionId, requestId, version, inputHash }) => {
    const task = byKey.get(TASK_PREFIX + taskId);
    const question = task?.questions?.find(item => item.id === questionId);
    if (task?.conversationId !== conversationId || !question?.answeredAt || typeof question.answer !== 'string'
      || question.attachmentIds?.length || inputHash !== hash(JSON.stringify([version, questionId, question.answer]))) return [];
    return [{ taskId, questionId, requestId, task }];
  });
}

export async function lockTaskRecord(db: any, workspaceId: string, taskId: unknown) {
  await db.$queryRawUnsafe('SELECT "id" FROM "MistCommandReceipt" WHERE "workspaceId" = $1::uuid AND "requestId" = $2 FOR UPDATE', workspaceId, TASK_PREFIX + id(taskId));
}
function owner(actor: TokenPayload, c: TaskRecord) { if (actor.userId !== c.ownerId) fail('NOT_FOUND', '任务不存在或无权访问', 404); }
const usedRuntime = (c: TaskRecord, now: number) => c.runtimeUsedMs + (c.lease ? Math.max(0, Math.min(now, c.lease.expiresAt) - c.lease.startedAt) : 0);
const canReadContents = (c: TaskRecord, actor: TokenPayload) => c.ceiling.every(scope => hasScope(actor, scope as any));
const hasUnansweredQuestion=(c:TaskRecord)=>(c.questions??[]).some(q=>!q.answeredAt);
export function isPersonalPlatformTask(c:TaskRecord):boolean{
  return c.executor==='platform'&&!c.automationId&&c.identityId===personalIdentityId(c.workspaceId,c.ownerId);
}
export function restorableTaskOriginal(c:TaskRecord,now:number):MistStoredFile|undefined{
  if(c.state!=='paused'||!isPersonalPlatformTask(c)||c.expiresAt<=now||c.stepsUsed>=STEP_LIMIT||usedRuntime(c,now)>=RUNTIME_LIMIT)return;
  const fileId=c.platform?.unavailableOriginalId;
  if(!fileId||c.mailAttachmentOrigins?.some(origin=>origin.fileId===fileId))return;
  return c.attachments?.find(file=>file.id===fileId&&!!file.sha256);
}
export function taskView(c: TaskRecord, actor: TokenPayload, now: number, authorityValid = true): AgentTaskView {
  owner(actor, c); const readable = authorityValid && canReadContents(c, actor) && c.credentialVersion === actor.credentialVersion, ended = ['succeeded', 'failed', 'cancelled'].includes(c.state);
  const state = ended ? c.state : !readable ? 'access_changed' : now >= c.expiresAt ? 'expired' : (usedRuntime(c, now) >= RUNTIME_LIMIT || c.stepsUsed >= STEP_LIMIT && (!c.lease||c.lease.expiresAt<=now)) ? 'budget_exhausted' : c.state === 'running' && (!c.lease || c.lease.expiresAt <= now) ? 'queued' : c.state;
  const runnerStatus:AgentTaskView['runnerStatus']=readable&&c.executor==='platform'&&c.state==='running'&&c.lease
    ? state==='queued'&&c.lease.expiresAt<=now ? 'awaiting_reclaim'
      : state==='running'&&now-c.lease.heartbeatAt>=PLATFORM_HEARTBEAT_STALE_MS ? 'heartbeat_stale' : undefined
    : undefined;
  const lastStep=c.platform?.steps.at(-1);
  const executionStage=state==='running'&&c.executor==='platform'&&c.platform
    ? lastStep&&lastStep.result===undefined?'tool' as const:'model' as const
    : undefined;
  const waitingForModelQuota=readable&&state==='queued'&&c.state==='queued'&&c.platform?.waitingForModelQuota===true;
  const pausedByDailyModelQuota=readable&&state==='paused'&&c.executor==='platform'
    &&c.lastAction==='model_paused'&&c.lastInputHash===DAILY_MODEL_QUOTA_PAUSE_HASH;
  const leaseSince=c.lease?.startedAt??0;
  const modelTurnAt=c.lease?.modelTurnAt;
  // Heartbeats update the task but never restart the timer for the current phase.
  const stageSince=executionStage==='tool'&&lastStep ? Math.max(leaseSince,Date.parse(lastStep.at))
    : executionStage==='model' ? modelTurnAt??(lastStep?.completedAt ? Math.max(leaseSince,Date.parse(lastStep.completedAt))
      : !lastStep || Date.parse(lastStep.at)<leaseSince ? leaseSince : undefined)
    : state==='queued' || state==='waiting_time' || state==='waiting_condition'
      ? Math.max(Date.parse(c.updatedAt),state==='queued'?(c.lease?.expiresAt??0):0)
      : undefined;
  const executionStageSince=readable&&c.executor==='platform'&&stageSince&&Number.isFinite(stageSince)
    ? new Date(stageSince).toISOString() : undefined;
  const fallbackAt=c.platform?.modelFallbackAt;
  const modelFallbackSince=readable&&executionStage==='model'&&!runnerStatus
    &&typeof fallbackAt==='number'&&Number.isFinite(fallbackAt)&&fallbackAt>=leaseSince
    ? new Date(fallbackAt).toISOString() : undefined;
  // Legacy personal requests may contain a caller-composed context header without source provenance.
  const instructions = c.executor==='platform' && !c.automationId && !c.conversationHistory
    && c.identityId===personalIdentityId(c.workspaceId,c.ownerId) ? splitTaskRequest(c.instructions) : c.instructions;
  let visibleSteps = readable ? c.platform?.steps : undefined;
  let questions:AgentTaskQuestion[]=readable?(c.questions??[]).map(({workbookScopeChoice,...question})=>{
    if(!workbookScopeChoice||question.answeredAt)return question;
    return workbookScopeChoice.kind==='file'
      ? {...question,attachmentChoiceIds:workbookScopeChoice.options.map(option=>option.value)}
      : {...question,worksheetChoiceNames:workbookScopeChoice.options.map(option=>option.label)};
  }):[];
  if(visibleSteps?.length||questions.some(q=>!q.answeredAt)){
    const {pdfRanges,worksheet,allowedFiles,excludedFileIds,pdfChoice,pdfScopeConflict,pdfVisualChoice,pdfVisualCandidates,multiWorkbook}=requestedTaskAttachmentScope(c.attachments,c.instructions,c.questions,c.attachmentReadScopes,boundWorkbookChoices(c.questions));
    if(visibleSteps&&(pdfRanges.size||worksheet||multiWorkbook||allowedFiles||excludedFileIds||pdfChoice||pdfScopeConflict||pdfVisualChoice)){
      const permitted=pdfChoice||pdfScopeConflict||pdfVisualChoice||worksheet?.rowScopeConflict?new Set<string>():allowedFiles;
      visibleSteps=scopedAttachmentTaskSteps(visibleSteps,pdfRanges,worksheet,permitted,excludedFileIds,multiWorkbook);
    }
    if(pdfChoice)questions=questions.map(q=>q.question===pdfChoice.question&&!q.answeredAt?{...q,attachmentChoiceIds:pdfChoice.ids}:q);
    if(pdfVisualChoice&&pdfVisualCandidates)questions=questions.map(q=>q.question===pdfVisualChoice&&!q.answeredAt?{...q,pdfVisualCandidates}:q);
    if(worksheet?.needsWorksheetChoice&&worksheet.fileId)questions=questions.map(q=>{
      if(q.answeredAt||!isWorksheetNameQuestion(q.question))return q;
      const worksheetChoiceNames=q.question.split('\n').slice(1,21).filter(name=>name.trim()&&name.length<=31);
      return worksheetChoiceNames.length?{...q,worksheetChoiceNames}:q;
    });
  }
  const name = !readable ? 'Agent任务' : isPersonalPlatformTask(c) ? personalTaskDisplayName(c.name, instructions) : c.name;
  const restorableOriginal=readable&&!isAgentActor(actor)&&c.ownerId===actor.userId
    ?restorableTaskOriginal(c,now):undefined;
  return {
    ...(restorableOriginal&&(c.platform?.originalRestored
      ?{restoredOriginalId:restorableOriginal.id}:{restorableOriginalId:restorableOriginal.id})),
    ...(!readable ? { contentRestricted: true as const } : {}),
    ...(readable&&c.dueOrderScope?{dueOrderCount:c.dueOrderScope.orderIds.length}:{}),
    ...(waitingForModelQuota?{waitingForModelQuota:true}:{}),
    ...(pausedByDailyModelQuota?{pausedByDailyModelQuota:true}:{}),
    ...(readable&&executionStage==='model'&&!runnerStatus&&modelTurnAt===undefined?{preparingModel:true as const}:{}),
    ...(readable&&executionStage==='model'&&!runnerStatus&&c.lease?.modelTurnAt!==undefined
      ?{...(c.lease.preparedImageCount?{preparedImageCount:c.lease.preparedImageCount}:{}),
        ...(c.lease.preparedPdfPageCount?{preparedPdfPageCount:c.lease.preparedPdfPageCount}:{})}:{}),
    ...(readable&&!isAgentActor(actor)&&isPersonalPlatformTask(c)&&['waiting_human','paused'].includes(state)
      &&questions.some(question=>!question.answeredAt&&!question.attachmentScopeCorrection)?{canSupplementAttachments:true}:{}),
    ...(c.automationId?{automationId:c.automationId}:{}), ...(c.conversationId?{conversationId:c.conversationId}:{}),...(readable&&c.intentRefs?.length?{intentRefs:c.intentRefs.map(ref=>({...ref}))}:{}), ...(readable&&c.attachments?.length?{attachments:c.attachments.map(({id,name,mimeType,size})=>({id,name,mimeType,size}))}:{}), ...(visibleSteps?.length?{trail:platformTrail(visibleSteps,c.attachments)}:{}), id: c.id, identityId: c.identityId, identityName: c.identityName, name, ownerId: c.ownerId, ownerName: c.ownerName, instructions: readable ? instructions : '', mode:c.mode, state, version: c.controlVersion, snapshotVersion: c.version, createdAt: c.createdAt, updatedAt: c.updatedAt, expiresAt: new Date(c.expiresAt).toISOString(), stepsUsed: c.stepsUsed, stepLimit: STEP_LIMIT, runtimeUsedMs: usedRuntime(c, now), runtimeLimitMs: RUNTIME_LIMIT, lastHeartbeatAt: c.lastHeartbeatAt ? new Date(c.lastHeartbeatAt).toISOString() : c.lease ? new Date(c.lease.heartbeatAt).toISOString() : null, checkpoint: readable ? c.checkpoint : '', result: readable ? c.result : '', waitingProposalIds: readable ? c.waitingProposalIds : [], canControl: !ended, executor:c.executor??'external',...(executionStage?{executionStage}:{}),...(executionStageSince?{executionStageSince}:{}),...(modelFallbackSince?{modelFallbackSince}:{}),...(runnerStatus?{runnerStatus}:{}),...(readable&&c.stopReason?{stopReason:c.stopReason}:{}), ...(!waitingForModelQuota&&!pausedByDailyModelQuota&&c.platform?.issue?{executionIssue:{code:c.platform.issue,...(c.platform.retryAt?{retryAt:new Date(c.platform.retryAt).toISOString()}:{} )}}:{}), questions,resumeAt:readable&&c.resumeAt?new Date(c.resumeAt).toISOString():null,waitingFor:readable&&c.condition?{type:c.condition.type,id:c.condition.id,label:c.condition.label,...(c.condition.link?{link:c.condition.link}:{})}:null,nextCheckAt:readable&&c.condition?new Date(c.condition.nextCheckAt).toISOString():null,...(readable&&c.wakeReason?{wakeReason:c.wakeReason}:{}),requiredRead:readable?c.requiredRead??null:null };
}
async function save(db: any, row: any, before: TaskRecord, next: TaskRecord) {
  const changed = await db.mistCommandReceipt.updateMany({ where: { id: row.id, workspaceId: before.workspaceId, inputHash: TASK_HASH, result: { path: [TASK_FIELD, 'version'], equals: before.version } }, data: { result: { revision: 0, [TASK_FIELD]: next } } });
  if (changed.count !== 1) fail('AGENT_TASK_CHANGED', '任务已更新，请核对状态', 409);
}
async function event(db: any, c: TaskRecord, actor: TokenPayload, action: string, requestId: string, now: number, attachmentIds?: string[], voiceAnswer?: VoiceAnswerOperation) {
  const request = taskEventKey(c.id, requestId);
  if (await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId: c.workspaceId, requestId: request } } })) fail('CONFLICT', '操作编号已使用，请核对原结果', 409);
  const value: AgentTaskEvent = { action, at: new Date(now).toISOString(), actorId: actor.userId,actorName:['claimed','checkpoint','waiting_human','question','waiting_time','waiting_condition','condition_changed','condition_deadline','model_retry','model_paused','attachment_paused','recovering','finished'].includes(action)?c.identityName:actor.displayName||'本人', version: c.version, state: c.state };
  await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId: c.workspaceId, requestId: request, actorId: actor.userId, inputHash: EVENT_HASH, expectedRevision: 0, result: { revision: 0, taskId: c.id, event: value, operation: { action, inputHash: c.lastInputHash,...(action==='connected'?{controlGeneration:c.control?.generation}:{}),...(attachmentIds?.length?{attachmentIds}:{}) },...(voiceAnswer?{voiceAnswer}:{}) }, createdAt: new Date(now) } });
}
function next(c: TaskRecord, now: number, action: string, requestId: string, input: unknown): TaskRecord {
  return { ...c, version: c.version + 1, updatedAt: new Date(now).toISOString(), lastAction: action, lastRequestId: requestId, lastInputHash: hash(JSON.stringify(input)) };
}
export async function recordTaskOriginalRestored(db:any,row:any,c:TaskRecord,actor:TokenPayload,file:MistStoredFile,now:number){
  const platform=c.platform;
  if(!platform||platform.originalRestored)return;
  const originals=c.attachments??[],index=originals.findIndex(item=>item.id===file.id);
  const label=taskAttachmentLabels(originals)[index]??file.name;
  const requestId=randomUUID(),action='attachment_restored';
  const checkpoint=c.locale==='en-US'
    ? `Attachment “${label}” restored. You can continue the task.`
    : `附件「${label}」已补回。可继续原任务。`;
  const restored={...next(c,now,action,requestId,[file.id]),checkpoint,platform:{...platform,originalRestored:true as const}};
  await save(db,row,c,restored);
  await event(db,restored,actor,action,requestId,now,[file.id]);
}
function replay(c: TaskRecord, action: string, requestId: string, input: unknown) {
  if (c.lastRequestId !== requestId) return false;
  if (c.lastAction !== action || c.lastInputHash !== hash(JSON.stringify(input))) fail('CONFLICT', '操作编号已用于其他内容', 409);
  return true;
}
export async function createTask(db: any, actor: TokenPayload, workspaceId: string, input: Record<string, unknown>, now: number, scopeHash = taskScopeHash(), automationId?: string, trustedIntentRefs:AgentTaskIntentRef[] = [], attachments?: { fingerprint: unknown; save: () => Promise<{ files: MistStoredFile[]; origins?: TaskAttachmentRef[]; mailOrigins?: TaskMailAttachmentRef[]; readScopes?: TaskAttachmentReadScope[] }> }, trustedSources:TaskSourceRef[] = [], personalHistory?:PersonalHistory, voiceSessionId?:string, dueOrderScope?:DueOrderScope) {
  scopeHash=bindDueOrderScopeHash(scopeHash,dueOrderScope);
  if (Object.keys(input).some(k => !['requestId', 'identityId', 'name', 'instructions','executor','locale','conversationId'].includes(k))||input.executor!==undefined&&!['platform','external'].includes(input.executor as string)||input.locale!==undefined&&input.executor!=='platform'||input.conversationId!==undefined&&(input.executor!=='platform'||!validConversationId(input.conversationId))) fail('INVALID_INPUT', '任务字段无效', 400);
  const requestId = rid(input.requestId), name = plain(input.name, 60, '任务名称'), wireInstructions = plain(input.instructions, 4000, '任务内容');
  const instructions = personalHistory && personalHistory.requestedIds === undefined ? splitTaskRequest(wireInstructions) : wireInstructions;
  const { value: identity } = await identityRecord(db, workspaceId, id(input.identityId));
  if (identity.ownerId !== actor.userId || !identity.enabled || !identity.key || identity.key.revokedAt || identity.key.expiresAt <= now || identity.key.credentialVersion !== actor.credentialVersion) fail('PRECONDITION', '请先启用本人负责的Agent连接', 422);
  let voice: { sessionId: string; conversationId: string; requestId: string } | undefined;
  if (voiceSessionId !== undefined) {
    if (!uuid(voiceSessionId) || !isVoiceRequestId(requestId) || !validConversationId(input.conversationId)
      || input.executor !== 'platform' || automationId || identity.kind !== 'personal' || identity.id !== personalIdentityId(workspaceId, actor.userId))
      fail('INVALID_INPUT', '语音会话或对话编号无效', 400);
    voice = { sessionId: voiceSessionId, conversationId: input.conversationId, requestId };
  }
  const key = identity.key!, ceiling = key.ceiling.filter(scope => hasScope(actor, scope as any));
  if(dueOrderScope&&!ceiling.includes('orders:read')&&!ceiling.includes('*'))fail('FORBIDDEN','当前Agent无权读取订单',403);
  const intentRefs=normalizeAgentTaskIntentRefs(trustedIntentRefs);if(!taskIntentCeilingAllows(intentRefs,ceiling))fail('FORBIDDEN','当前Agent无权读取引用记录',403);
  const request = taskCreationReceiptKey(actor.userId, requestId);
  const previous = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId, requestId: request } } });
  const locale=input.executor==='platform'?responseLocale(input.locale):undefined,inputHash = hash(JSON.stringify([identity.id, name, wireInstructions,...(input.executor==='platform'?['platform',locale]:[]),...(input.conversationId?[input.conversationId]:[]),...(intentRefs.length?[['intentRefs',intentRefs]]:[]),...(attachments?[['attachments',attachments.fingerprint]]:[]),...(personalHistory?.requestedIds!==undefined?[['historyTaskIds',personalHistory.requestedIds]]:[]),...(dueOrderScope?[['dueOrderScope',dueOrderScope]]:[])]));
  if (previous) {
    const savedVoice = previous.result?.voice;
    if (previous.inputHash !== inputHash || voice && (savedVoice?.sessionId !== voice.sessionId
      || savedVoice.conversationId !== voice.conversationId || savedVoice.requestId !== requestId))
      fail('CONFLICT', '操作编号已用于其他任务', 409);
    const c = (await taskRecord(db, workspaceId, previous.result.id)).value;
    let valid = c.scopeHash === scopeHash;
    try { await assertTaskAuthority(db, actor, c, now); }
    catch (error) { if (!(error instanceof MistApiError)) throw error; valid = false; }
    return taskView(c, actor, now, valid);
  }
  const active = await db.mistCommandReceipt.findMany({ where: { workspaceId, actorId: actor.userId, inputHash: TASK_HASH, AND: [{ OR: UNFINISHED_TASK_STATES.map(state => ({ result: { path: [TASK_FIELD, 'state'], equals: state } })) }, { result: { path: [TASK_FIELD, 'expiresAt'], gte: now } }] }, take: 10 });
  if (active.length >= ACTIVE_TASK_LIMIT) fail('AGENT_TASK_LIMIT', '请先结束已有任务', 422);
  if (input.executor === 'platform') assertDailyRoom(await agentDailyUsage(db, workspaceId, actor.userId, now), true);
  const taskId = randomUUID(), at = new Date(now).toISOString();
  const c: TaskRecord = { schemaVersion: 1, id: taskId, workspaceId, identityId: identity.id, identityName: identity.name, ownerId: actor.userId, ownerName: actor.displayName || actor.userId, name, instructions, state: 'queued', version: 1, controlVersion: 1, createdAt: at, updatedAt: at, expiresAt: Math.min(now + TASK_TTL, key.expiresAt), authority: { id: identity.id, workspaceId, hash: key.hash, ownerId: actor.userId, issuedAt: key.issuedAt, expiresAt: key.expiresAt }, ceiling, credentialVersion: actor.credentialVersion, scopeHash, sources: trustedSources, mode:key.mode, stepsUsed: 0, runtimeUsedMs: 0, checkpoint: '', result: '', waitingProposalIds: [], operations: [], lastRequestId: requestId, lastAction: 'created', lastInputHash: inputHash };
  // Reserve the idempotency key before any filesystem writes. A losing
  // concurrent transaction retries against the committed receipt.
  await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId, requestId: request, actorId: actor.userId, inputHash, expectedRevision: 0, result: { revision: 0, id: taskId, ...(voice ? { voice } : {}) }, createdAt: new Date(now) } });
  if(attachments){
    const {files,origins,mailOrigins,readScopes}=await attachments.save();
    c.attachments=files;
    if(origins?.length)c.attachmentOrigins=origins;
    if(mailOrigins?.length)c.mailAttachmentOrigins=mailOrigins;
    if(readScopes?.length)c.attachmentReadScopes=readScopes;
  }
  if(intentRefs.length)c.intentRefs=intentRefs.map(ref=>({...ref}));
  if(personalHistory)c.conversationHistory=await personalHistory.prepare(instructions);
  if(input.executor==='platform'){c.executor='platform';c.locale=locale;c.platform={steps:[],nextRunAt:0};}
  if(automationId)c.automationId=automationId;
  if(dueOrderScope)c.dueOrderScope=dueOrderScope;
  if(typeof input.conversationId==='string')c.conversationId=input.conversationId;
  await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId, requestId: TASK_PREFIX + taskId, actorId: actor.userId, inputHash: TASK_HASH, expectedRevision: 0, result: { revision: 0, [TASK_FIELD]: c }, createdAt: new Date(now) } });
  await event(db, c, actor, 'created', requestId, now); return taskView(c, actor, now);
}
export async function assertTaskAuthority(db: any, actor: TokenPayload, c: TaskRecord, now: number) {
  owner(actor, c);
  if (c.authority.workspaceId !== c.workspaceId || c.authority.id !== c.identityId)
    fail('AGENT_TASK_ACCESS_CHANGED', '任务连接已失效', 401);
  const credentialVersion = await assertServiceLease(db, actor, c.authority, now);
  if (credentialVersion !== actor.credentialVersion) fail('AGENT_TASK_ACCESS_CHANGED', '账号安全授权已变化', 401);
  if (!canReadContents(c, actor)) fail('AGENT_TASK_ACCESS_CHANGED', '任务权限已变化，请重新安排', 403);
}
/** Revoking an executor must not erase its owner's closed-task history. Current scope still gates every view. */
export async function assertTaskViewAuthority(db:any,actor:TokenPayload,c:TaskRecord,now:number){
  owner(actor,c);
  if(!isAgentActor(actor)&&['succeeded','failed','cancelled'].includes(c.state))return;
  await assertTaskAuthority(db,actor,c,now);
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
export async function assertTaskControl(db:any,actor:TokenPayload,lease:AgentTaskControlLease,now:number){
  const c=(await taskRecord(db,lease.workspaceId,lease.taskId)).value;owner(actor,c);await assertTaskAuthority(db,actor,c,now);
  if(!c.control||!equal(c.control.hash,lease.hash)||['succeeded','failed','cancelled'].includes(c.state)||c.expiresAt<=now)fail('AGENT_TASK_CONTROL_INVALID','任务连接已失效',401);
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
export function platformClaimDeferred(task:TaskRecord,now:number){
  return (task.platform?.nextRunAt??0)>now||(task.platform?.providerRetryAt??0)>now;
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
  if (platformClaimDeferred(c,now)) return {item:taskView(c,actor,now)};
  const n = next(c, now, 'claimed', requestId, [workerId]); n.runtimeUsedMs = usedRuntime(c, now); n.lease = undefined;
  if (pendingProposalIds.length) { n.state = 'waiting_human'; n.waitingProposalIds = pendingProposalIds; if(n.platform)n.platform={...n.platform,waitingForModelQuota:undefined}; await save(db, row, c, n); await event(db, n, actor, 'waiting_human', requestId, now); return { item: taskView(n, actor, now) }; }
  const runId = randomUUID(), nonce = randomUUID(), token = make(workspaceId, c.id, runId, nonce);
  n.state = 'running'; n.lease = { id: runId, nonce, grantHash: hash(token), startedAt: now, heartbeatAt: now, sequence: 0, expiresAt: Math.min(now + TASK_LEASE_MS, n.expiresAt, now + RUNTIME_LIMIT - n.runtimeUsedMs), claimRequestId: requestId, workerId };
  n.lastHeartbeatAt=now;
  n.resumeAt=undefined;
  if(n.platform)n.platform={...n.platform,nextRunAt:n.lease!.expiresAt,modelFallbackAt:undefined,providerRetryAt:undefined};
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
  c.platform={...c.platform!,steps:compactPlatformTaskSteps(c.platform!.steps.map(s=>s.id===pending.id?{...s,result,completedAt:c.updatedAt}:s)),nextRunAt:0,issue:undefined,retryAt:undefined,failures:0};
}
export type PlatformTaskScanCursor={createdAt:string;id:string};
export type PlatformTaskJob={workspaceId:string;taskId:string;ownerId:string;version:number;exhausted?:boolean;waitingCondition?:boolean;scanCursor?:PlatformTaskScanCursor};
/** Metadata-only scheduler scan; task contents are not released before fresh owner/scope checks. */
export async function duePlatformTasks(db:any,now:number,take=2,scan?:{conditionsOnly:boolean;after?:PlatformTaskScanCursor}):Promise<PlatformTaskJob[]>{
  const states=scan?.conditionsOnly?['waiting_condition']:['queued','running','waiting_time'];
  const rows=await db.mistCommandReceipt.findMany({where:{inputHash:TASK_HASH,requestId:{startsWith:TASK_PREFIX},AND:[{result:{path:[TASK_FIELD,'executor'],equals:'platform'}},{OR:states.map(state=>({result:{path:[TASK_FIELD,'state'],equals:state}}))},{result:{path:[TASK_FIELD,'expiresAt'],gte:now+1}},{result:{path:[TASK_FIELD,'stepsUsed'],lte:STEP_LIMIT-1}},{result:{path:[TASK_FIELD,'platform','nextRunAt'],lte:now}},...(scan?.after?[{OR:[{createdAt:{gt:new Date(scan.after.createdAt)}},{createdAt:new Date(scan.after.createdAt),id:{gt:scan.after.id}}]}]:[])]},orderBy:[{createdAt:'asc'},{id:'asc'}],take});
  // Return spent grants as metadata work: filtering them after `take` can hide every
  // later runnable task forever. They must be parked before the next bounded scan.
  return rows.flatMap((row:any)=>{let c:TaskRecord;try{c=record(row,row.workspaceId);}catch{return[];}if(c.executor!=='platform'||!c.platform||!Array.isArray(c.platform.steps))return[];return[{workspaceId:c.workspaceId,taskId:c.id,ownerId:c.ownerId,version:c.version,...(c.state==='waiting_condition'?{waitingCondition:true,scanCursor:{createdAt:new Date(row.createdAt).toISOString(),id:row.id}}:{}),...(usedRuntime(c,now)>=RUNTIME_LIMIT?{exhausted:true}:{})}];});
}
/** Update visible execution metadata only after the current worker rechecks authority. */
export async function markPlatformModelFallback(db:any,actor:AgentActor,lease:AgentTaskLease,now:number){
  const {row,value:c}=await assertTaskLease(db,actor,lease,now,true);
  if(c.executor!=='platform'||actor.agentExecutor!=='platform'||!c.platform)fail('FORBIDDEN','请使用平台任务执行器',403);
  const pending=c.platform.steps.at(-1);
  if(pending&&pending.result===undefined)fail('AGENT_TASK_CHANGED','执行步骤已变化',409);
  if(c.platform.modelFallbackAt!==undefined)return;
  await save(db,row,c,{...c,version:c.version+1,updatedAt:new Date(now).toISOString(),
    platform:{...c.platform,modelFallbackAt:now}});
}
export async function savePlatformPlan(db:any,actor:AgentActor,lease:AgentTaskLease,plan:PlatformTaskPlan,now:number,prefetched=false){
  await lockTaskRecord(db,lease.workspaceId,lease.taskId);const{row,value:c}=await assertTaskLease(db,actor,lease,now);
  if(c.executor!=='platform'||actor.agentExecutor!=='platform'||!c.platform)fail('FORBIDDEN','请使用平台任务执行器',403);
  const pending=c.platform.steps.at(-1);if(pending?.result===undefined&&pending)return pending;
  if(c.platform.steps.length>=PLATFORM_TASK_TURN_LIMIT)fail('AGENT_TASK_BUDGET','任务已达到模型轮次上限',409);
  const step=newPlatformTaskStep(plan,now);
  if(prefetched)step.prefetched=true;
  else if(c.lease?.modelTurnAt!==undefined)step.modelTurnAt=c.lease.modelTurnAt;
  const n={...next(c,now,'model_plan','plan-'+step.id,plan),platform:{...c.platform,steps:[...c.platform.steps,step],modelFallbackAt:undefined,issue:undefined,retryAt:undefined,failures:0,checkpointBeforeIssue:undefined,waitingForModelQuota:prefetched?c.platform.waitingForModelQuota:undefined}};
  if(step.modelTurnAt!==undefined)n.lease={...c.lease!,modelTurnAt:undefined,preparedImageCount:undefined,preparedPdfPageCount:undefined};
  if(c.platform.checkpointBeforeIssue!==undefined)n.checkpoint=c.platform.checkpointBeforeIssue;
  await save(db,row,c,n);return step;
}
export async function acknowledgePlatformStep(db:any,actor:AgentActor,lease:AgentTaskLease,stepId:string,result:unknown,now:number){
  await lockTaskRecord(db,lease.workspaceId,lease.taskId);const{row,value:c}=await assertTaskLease(db,actor,lease,now);
  if(c.executor!=='platform'||actor.agentExecutor!=='platform'||!c.platform)fail('FORBIDDEN','请使用平台任务执行器',403);
  const step=c.platform.steps.at(-1);if(!step||step.id!==stepId)fail('AGENT_TASK_CHANGED','执行步骤已变化',409);if(step.result!==undefined)return;
  const n={...next(c,now,'model_step','ack-'+stepId,[result]),platform:{...c.platform,steps:compactPlatformTaskSteps(c.platform.steps.map(s=>s.id===stepId?{...s,result,completedAt:new Date(now).toISOString()}:s)),failures:0,issue:undefined,retryAt:undefined,checkpointBeforeIssue:undefined}};
  if(c.platform.checkpointBeforeIssue!==undefined)n.checkpoint=c.platform.checkpointBeforeIssue;
  const data=result as any;if(['bambook_get','bambook_query','bambook_related','bambook_audit','bambook_mail_receiving','bambook_file_text'].includes(step.plan.name)&&!data?.error&&!data?.truncated&&!data?.object?.truncated&&!c.requiredRead){
    n.platform.requiresRead=false;n.platform.requiresReadBeforeWrite=undefined;
  }
  await save(db,row,c,n);
}
/** Release only this completed local runner; human stop/pause or a revoked grant always wins. */
export type PlatformTaskReleaseIssue = 'model_unavailable' | 'model_timeout' | 'model_response_invalid' | 'model_cooldown' | 'daily_limit' | 'quota_pending' | 'mail_attachment_revoked'
  | {kind:'task_original_unavailable';fileId:string};
async function stopPlatformTaskForMailAccess(db:any,row:any,c:TaskRecord,actor:TokenPayload,now:number){
  const requestId=randomUUID(),action='mail_attachment_revoked';
  const checkpoint=c.locale==='en-US'?'Mail attachment access was withdrawn. The task stopped.':'邮件附件访问权限已变更，任务已停止。';
  const n={...next(c,now,action,requestId,[]),state:'cancelled' as const,controlVersion:c.controlVersion+1,
    runtimeUsedMs:usedRuntime(c,now),lease:undefined,checkpoint,waitingProposalIds:[],
    resumeAt:undefined,condition:undefined,
    platform:{...c.platform!,nextRunAt:c.expiresAt,issue:undefined,retryAt:undefined,providerRetryAt:undefined,
      modelFallbackAt:undefined,waitingForModelQuota:undefined,checkpointBeforeIssue:undefined}};
  await save(db,row,c,n);
  await event(db,n,actor,action,requestId,now);
}

/** An earlier scan cannot close a changed task or one already claimed by a live executor. */
export async function stopUnclaimedPlatformTaskForMailAccess(db:any,job:PlatformTaskJob,actor:AgentActor,now:number){
  await lockTaskRecord(db,job.workspaceId,job.taskId);
  const {row,value:c}=await taskRecord(db,job.workspaceId,job.taskId);
  if(c.executor!=='platform'||actor.agentExecutor!=='platform'||!c.platform||!c.mailAttachmentOrigins?.length
    ||c.ownerId!==job.ownerId||c.version!==job.version||c.expiresAt<=now
    ||!['queued','running','waiting_time'].includes(c.state)
    ||(c.lease?.expiresAt??0)>now)return;
  await assertTaskAuthority(db,actor,c,now);
  await stopPlatformTaskForMailAccess(db,row,c,actor,now);
}

export async function releasePlatformTask(db:any,actor:AgentActor,lease:AgentTaskLease,issue:PlatformTaskReleaseIssue|undefined,now:number,providerRetryAt?:number){
  await lockTaskRecord(db,lease.workspaceId,lease.taskId);const{row,value:c}=await assertTaskLease(db,actor,lease,now);
  if(c.executor!=='platform'||actor.agentExecutor!=='platform'||!c.platform)fail('FORBIDDEN','请使用平台任务执行器',403);
  if(issue==='mail_attachment_revoked'){
    await stopPlatformTaskForMailAccess(db,row,c,actor,now);
    return;
  }
  if(issue==='quota_pending'){
    await save(db,row,c,{...c,version:c.version+1,state:'queued',runtimeUsedMs:usedRuntime(c,now),lease:undefined,
      checkpoint:c.platform.checkpointBeforeIssue??c.checkpoint,
      platform:{...c.platform,nextRunAt:now+1000,waitingForModelQuota:true,issue:undefined,retryAt:undefined,
        providerRetryAt:undefined,modelFallbackAt:undefined,checkpointBeforeIssue:undefined}});
    return;
  }
  if(typeof issue==='object'){
    const action='attachment_paused',requestId=randomUUID();
    const originals=c.attachments??[];
    const index=originals.findIndex(file=>file.id===issue.fileId);
    const label=index>=0?taskAttachmentLabels(originals)[index]:undefined;
    const checkpoint=c.locale==='en-US'
      ? `${label?`Attachment “${label}”`:'The original attachment'} could not be verified. Restore it to continue, or upload it again and assign a new task.`
      : `${label?`无法核验附件「${label}」`:'附件原件无法核验'}。恢复原件后可继续，或重新上传后交办。`;
    const n={...next(c,now,action,requestId,[issue]),state:'paused' as const,controlVersion:c.controlVersion+1,
      runtimeUsedMs:usedRuntime(c,now),lease:undefined,checkpoint,
      platform:{...c.platform,issue:undefined,retryAt:undefined,providerRetryAt:undefined,modelFallbackAt:undefined,
        waitingForModelQuota:undefined,unavailableOriginalId:label?issue.fileId:undefined,originalRestored:undefined,checkpointBeforeIssue:c.platform.checkpointBeforeIssue??c.checkpoint}};
    await save(db,row,c,n);await event(db,n,actor,action,requestId,now);return;
  }
  if(issue==='daily_limit'){
    // 用量上限不是模型故障：立即暂停、不计失败次数；本人次日恢复后从原步骤继续。
    const requestId=randomUUID(),n={...next(c,now,'model_paused',requestId,DAILY_MODEL_QUOTA_PAUSE_INPUT),state:'paused' as const,controlVersion:c.controlVersion+1,runtimeUsedMs:usedRuntime(c,now),lease:undefined,checkpoint:'今日小竹用量已达上限，任务已暂停；额度恢复后可在任务到期前继续。',platform:{...c.platform,nextRunAt:now+1000,modelFallbackAt:undefined,issue:undefined,retryAt:undefined,waitingForModelQuota:undefined,checkpointBeforeIssue:c.platform.checkpointBeforeIssue??c.checkpoint}};
    await save(db,row,c,n);await event(db,n,actor,'model_paused',requestId,now);return;
  }
  const deferred = issue === 'model_cooldown';
  const failures = (c.platform.failures ?? 0) + (issue && !deferred ? 1 : 0);
  // The first full deadline already spaced out requests. Fast errors and repeated failures retain the existing backoff.
  const retryDelay = deferred ? 1000 : issue === 'model_timeout' && failures === 1 ? 5000
    : issue ? Math.min(300_000, 10_000 * 2 ** Math.min(failures, 5)) : 1000;
  const defaultRetryAt = now + retryDelay;
  const retryAt = issue && providerRetryAt !== undefined && Number.isSafeInteger(providerRetryAt)
    ? Math.min(c.expiresAt, Math.max(defaultRetryAt,providerRetryAt)) : defaultRetryAt;
  const providerDeadline = issue && providerRetryAt !== undefined && Number.isSafeInteger(providerRetryAt) && providerRetryAt > now
    ? Math.min(c.expiresAt, providerRetryAt) : undefined;
  const paused = !!issue && !deferred && failures >= 3;
  const visibleIssue = deferred ? 'model_unavailable' : issue;
  const requestId=randomUUID(),action=issue?(paused?'model_paused':'model_retry'):'recovering',n={...next(c,now,action,requestId,[issue??'interrupted']),state:paused?'paused' as const:'queued' as const,controlVersion:c.controlVersion+(paused?1:0),runtimeUsedMs:usedRuntime(c,now),lease:undefined,platform:{...c.platform,nextRunAt:retryAt,modelFallbackAt:undefined,retryAt:issue&&!paused?retryAt:undefined,providerRetryAt:providerDeadline,waitingForModelQuota:undefined,issue:visibleIssue,failures}};
  if(visibleIssue)n.checkpoint=AGENT_TASK_ISSUE_LABEL[visibleIssue]+(paused?'，任务已暂停；恢复后可从原步骤继续。':'，稍后核对原步骤重试。');
  if(issue)n.platform.checkpointBeforeIssue=c.platform.checkpointBeforeIssue??c.checkpoint;
  await save(db,row,c,n);await event(db,n,actor,action,requestId,now);
  if(issue&&!paused&&retryAt<c.expiresAt)return retryAt;
}
/** Deferring metadata never authorizes execution. A spent grant cannot regain its budget. */
export async function deferPlatformJob(db:any,job:PlatformTaskJob,now:number){
  await lockTaskRecord(db,job.workspaceId,job.taskId);const{row,value:c}=await taskRecord(db,job.workspaceId,job.taskId);
  if(c.executor!=='platform'||!c.platform||c.ownerId!==job.ownerId||c.version!==job.version||!['queued','running','waiting_time','waiting_condition'].includes(c.state))return;
  const exhausted=usedRuntime(c,now)>=RUNTIME_LIMIT||c.stepsUsed>=STEP_LIMIT;
  await save(db,row,c,{...c,version:c.version+1,platform:{...c.platform,nextRunAt:exhausted?c.expiresAt:now+300_000}});
}
async function readTaskOperationReceipt(db: any, c: TaskRecord, requestId: string, distinguishAbsence = false) {
  const row = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId: c.workspaceId, requestId: taskEventKey(c.id, requestId) } } });
  if (!row && distinguishAbsence) fail('ANSWER_RECEIPT_ABSENT', '未找到原答复回执', 404);
  return row;
}
async function pastOperation(db: any, c: TaskRecord, requestId: string, action: string, input: unknown, receiptActorId?: string) {
  // A read-only receipt must authenticate the stored event even if this is the latest operation.
  if (receiptActorId === undefined && replay(c, action, requestId, input)) return true;
  const row = await readTaskOperationReceipt(db, c, requestId, receiptActorId !== undefined);
  if (!row) return false;
  if (receiptActorId !== undefined && (row.actorId !== receiptActorId || row.workspaceId !== c.workspaceId || row.result?.taskId !== c.id)) return false;
  if (row.inputHash !== EVENT_HASH || row.result.operation?.action !== action || row.result.operation?.inputHash !== hash(JSON.stringify(input))) fail('CONFLICT', '操作编号已用于其他内容', 409);
  return true;
}
/** A monotonic heartbeat never revives a previous execution or replays an older renewal. */
export async function heartbeatTask(db: any, actor: TokenPayload, lease: AgentTaskLease, sequence: unknown, now: number) {
  if (!Number.isSafeInteger(sequence) || Number(sequence) < 1) fail('INVALID_INPUT', '心跳编号无效', 400);
  const { row, value: c } = await assertTaskLease(db, actor, lease, now);
  if (Number(sequence) < c.lease!.sequence) fail('AGENT_TASK_CHANGED', '旧心跳已失效', 409);
  if (Number(sequence) === c.lease!.sequence) return taskView(c, actor, now);
  const n = { ...c, version: c.version + 1, lastHeartbeatAt:now,updatedAt: new Date(now).toISOString(), lease: { ...c.lease!, sequence: Number(sequence), heartbeatAt: now, expiresAt: Math.min(now + TASK_LEASE_MS, c.expiresAt, c.lease!.startedAt + RUNTIME_LIMIT - c.runtimeUsedMs) } };
  if(n.platform)n.platform={...n.platform,nextRunAt:n.lease.expiresAt};
  await save(db, row, c, n); return taskView(n, actor, now);
}
export async function checkpointTask(db: any, actor: TokenPayload, lease: AgentTaskLease, input: Record<string, unknown>, now: number) {
  if (Object.keys(input).some(k => !['requestId', 'summary'].includes(k))) fail('INVALID_INPUT', '检查点字段无效', 400);
  const requestId = rid(input.requestId), summary = plain(input.summary, 4000, '检查点');
  const { row, value: c } = await assertTaskLease(db, actor, lease, now);
  if (await pastOperation(db, c, requestId, 'checkpoint', [summary])) return taskView(c, actor, now);
  const n = next(c, now, 'checkpoint', requestId, [summary]); n.checkpoint = summary;
  await save(db, row, c, n); await event(db, n, actor, 'checkpoint', requestId, now); return taskView(n, actor, now);
}
/** A durable time wait releases execution, never extends the original grant or resets its budget. */
export async function waitTaskUntil(db:any,actor:TokenPayload,lease:AgentTaskLease,input:Record<string,unknown>,now:number,prepareCondition?:(c:TaskRecord,target:TaskConditionTarget)=>Omit<TaskCondition,'nextCheckAt'>){
  if(!isAgentActor(actor))fail('FORBIDDEN','请使用本任务执行连接',403);
  if(Object.keys(input).some(k=>!['requestId','delaySeconds','until','summary','condition'].includes(k))||(input.delaySeconds===undefined)===(input.until===undefined))fail('INVALID_INPUT','请提供等待时长或明确时间',400);
  const target=taskConditionInput(input.condition),requestId=rid(input.requestId),summary=plain(input.summary,2000,'等待说明'),values=[input.delaySeconds??null,input.until??null,summary,...(target?[target]:[])],action=target?'waiting_condition':'waiting_time';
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
  rid(requestId); const { row, value: c } = await assertTaskLease(db, actor, lease, now), prior = c.operations.find(p => p.requestId === requestId);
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
  if (action === 'resume') { await assertTaskAuthority(db, actor, c, now); if (c.expiresAt <= now || c.stepsUsed >= STEP_LIMIT || usedRuntime(c, now) >= RUNTIME_LIMIT) fail('AGENT_TASK_BUDGET', '任务已达到执行限额', 409); }
  const n = next(c, now, action, requestId, values); n.controlVersion++; n.runtimeUsedMs = usedRuntime(c, now); n.lease = undefined;
  n.state = action === 'cancel' ? 'cancelled' : action === 'pause' ? 'paused' : pendingProposalIds.length||hasUnansweredQuestion(c) ? 'waiting_human' : c.condition?'waiting_condition':c.resumeAt!==undefined&&c.resumeAt>now?'waiting_time':'queued';
  if(action==='cancel'||n.state==='queued'){n.resumeAt=undefined;n.condition=undefined;}
  if(action==='resume'&&n.state==='waiting_condition')n.condition={...n.condition!,nextCheckAt:Math.min(n.condition!.nextCheckAt,now)};
  n.waitingProposalIds = action === 'cancel' ? [] : pendingProposalIds;
  if(n.platform){
    if(n.platform.checkpointBeforeIssue!==undefined)n.checkpoint=n.platform.checkpointBeforeIssue;
    // Owner controls can clear the local retry backoff, but a provider deadline survives pause and restart.
    const providerRetryAt=action!=='cancel'&&(n.platform.providerRetryAt??0)>now?n.platform.providerRetryAt:undefined;
    const retryAt=n.state==='queued'?providerRetryAt:undefined;
    const nextRunAt=n.state==='waiting_time'?n.resumeAt!:n.state==='waiting_condition'?Math.min(n.condition!.nextCheckAt,now):retryAt??0;
    n.platform={...n.platform,nextRunAt,retryAt,providerRetryAt,issue:retryAt?'model_unavailable':undefined,checkpointBeforeIssue:undefined,unavailableOriginalId:undefined,originalRestored:undefined,waitingForModelQuota:undefined};
  }
  await save(db, row, c, n); await event(db, n, actor, action, requestId, now); return taskView(n, actor, now);
}
/** Missing facts suspend the same durable task; an answer is data, never business approval. */
export async function askTaskQuestion(db:any,actor:TokenPayload,lease:AgentTaskLease,input:Record<string,unknown>,now:number,
  correction?:AttachmentScopeCorrection,workbookScopeChoice?:WorkbookScopeQuestion){
  if(Object.keys(input).some(k=>!['requestId','question'].includes(k)))fail('INVALID_INPUT','提问字段无效',400);
  const requestId=rid(input.requestId),question=plain(input.question,2000,'需要补充的资料');
  await lockTaskRecord(db,lease.workspaceId,lease.taskId);
  const {row,value:c}=await assertTaskLease(db,actor,lease,now);
  if((c.questions??[]).length>=10){
    if(c.executor!=='platform')fail('AGENT_TASK_LIMIT','任务提问已达上限，请结束后重新安排',422);
    // A queued retry cannot free a question slot. Finish under the current lease and acknowledge the same plan.
    const result=c.locale==='en-US'
      ? 'This task has reached its question limit. Review your answers and files here, then start a new task with any missing details.'
      : '本任务提问已达上限。已提交的答复和附件可在本任务查看。补齐缺项后可重新交办。';
    return finishTask(db,actor,lease,{requestId,outcome:'failed',result},now);
  }
  const n=next(c,now,'question',requestId,[question]);n.controlVersion++;n.state='waiting_human';n.runtimeUsedMs=usedRuntime(c,now);n.lease=undefined;
  n.questions=[...(c.questions??[]),{id:randomUUID(),question,askedAt:new Date(now).toISOString(),
    ...(correction?{attachmentScopeCorrection:correction}:{}),...(workbookScopeChoice?{workbookScopeChoice}:{})}];n.checkpoint='等待本人补充资料。';
  platformEffect(n,requestId,{status:'waiting_human',questionId:n.questions.at(-1)!.id});
  await save(db,row,c,n);await event(db,n,actor,'question',requestId,now);return taskView(n,actor,now);
}
export async function answerAttachmentReceipt(db:any,actor:TokenPayload,c:TaskRecord,requestId:unknown,distinguishAbsence=false):Promise<string[]>{
  owner(actor,c);
  const row=await readTaskOperationReceipt(db,c,rid(requestId),distinguishAbsence);
  const receipt=row?.result,ids:unknown=receipt?.operation?.attachmentIds;
  if(row?.inputHash!==EVENT_HASH||row.actorId!==actor.userId||receipt?.taskId!==c.id
    ||receipt.operation?.action!=='answered'||!Array.isArray(ids)||!ids.length
    ||!c.questions?.some(q=>q.answeredAt&&q.attachmentIds?.length===ids.length&&ids.every((fileId,i)=>q.attachmentIds![i]===fileId)))
    fail('RECEIPT_NOT_FOUND','未找到补充附件的回执',404);
  return ids;
}

export async function textAnswerReceipt(db: any, actor: TokenPayload, task: TaskRecord, originalRequest: unknown, requestedQuestion: unknown, originalVersion: unknown) {
  owner(actor, task);
  const requestId = rid(originalRequest), questionId = id(requestedQuestion);
  if (typeof originalVersion !== 'string' || !/^[0-9]+$/.test(originalVersion) || !Number.isSafeInteger(Number(originalVersion)))
    fail('INVALID_INPUT', '原任务版本无效', 400);
  const question = task.questions?.find(item => item.id === questionId);
  if (!question) return;
  try {
    const applied = await pastOperation(db, task, requestId, 'answered', [Number(originalVersion), questionId, question.answer], actor.userId);
    if (applied && question.answeredAt && typeof question.answer === 'string' && !question.attachmentIds?.length) return questionId;
  } catch (error) { if (!(error instanceof MistApiError) || error.code !== 'CONFLICT') throw error; }
}

type AnswerAttachments={fingerprint:unknown;save:(task:TaskRecord)=>Promise<MistStoredFile[]>};
export async function answerTaskQuestion(db:any,actor:TokenPayload,workspaceId:string,taskId:string,input:Record<string,unknown>,now:number,attachments?:AnswerAttachments,voice?:VoiceAnswerContext){
  if(isAgentActor(actor))fail('FORBIDDEN','资料须由本人补充',403);
  if(Object.keys(input).some(k=>!['requestId','version','questionId','answer'].includes(k))||!Number.isSafeInteger(input.version))fail('INVALID_INPUT','补充资料请求无效',400);
  const requestId=rid(input.requestId),questionId=id(input.questionId),answer=plain(input.answer,4000,'补充资料',!!attachments);
  await lockTaskRecord(db,workspaceId,taskId);const{row,value:c}=await taskRecord(db,workspaceId,taskId);owner(actor,c);await assertTaskAuthority(db,actor,c,now);
  if(attachments&&!isPersonalPlatformTask(c))
    fail('FILE_NOT_FOUND','任务不存在或无权访问',404);
  if(voice&&(!uuid(voice.sessionId)||!validConversationId(voice.conversationId)||!isVoiceRequestId(requestId)
    ||!isPersonalPlatformTask(c)||c.conversationId!==voice.conversationId||attachments))
    fail('INVALID_INPUT','语音答复回执范围无效',400);
  const values=attachments?[input.version,questionId,answer,attachments.fingerprint]:[input.version,questionId,answer];
  if(await pastOperation(db,c,requestId,'answered',values))return taskView(c,actor,now);
  if(c.controlVersion!==input.version)fail('AGENT_TASK_CHANGED','任务设置已更新，请核对状态',409);
  if(!['waiting_human','paused'].includes(c.state))fail('AGENT_TASK_NOT_READY','任务当前不等待补充资料',409);
  if(c.expiresAt<=now||c.stepsUsed>=STEP_LIMIT||usedRuntime(c,now)>=RUNTIME_LIMIT)fail('AGENT_TASK_BUDGET','任务已达到执行限额',409);
  const question=c.questions?.find(q=>q.id===questionId&&!q.answeredAt);if(!question)fail('AGENT_TASK_CHANGED','问题已处理，请刷新核对',409);
  if(question.workbookScopeChoice&&(attachments||!question.workbookScopeChoice.options.some(option=>option.label===answer||option.value===answer)))
    fail('INVALID_INPUT','请选择问题中列出的选项',422);
  const attachmentScope=question.attachmentScopeCorrection||c.platform
    ? requestedTaskAttachmentScope(c.attachments,c.instructions,c.questions,c.attachmentReadScopes,boundWorkbookChoices(c.questions)):undefined;
  if(question.attachmentScopeCorrection){
    const correction=attachmentScope?.scopeCorrection;
    if(attachments||!correction||!matchesAttachmentScopeCorrection(question.attachmentScopeCorrection,correction)
      ||!attachmentScopeCorrectionRanges(answer,correction))
      fail('INVALID_INPUT',c.locale==='en-US'
        ? 'Enter a page or row range within the original bounds.'
        : '请填写原范围内的页码或行号。',422);
  }
  const files=await attachments?.save(c);
  const attachmentIds=files?.map(file=>file.id);
  const submittedAnswer=answer||(c.locale==='en-US'?'Files supplied.':'已补交附件。');
  const n=next(c,now,'answered',requestId,values);n.controlVersion++;n.lease=undefined;
  if(files?.length)n.attachments=[...(c.attachments??[]),...files];
  n.questions=c.questions!.map(q=>q.id===questionId?{...q,answer:submittedAnswer,answeredAt:new Date(now).toISOString(),...(attachmentIds?.length?{attachmentIds}:{})}:q);
  n.state=c.state==='paused'?'paused':n.waitingProposalIds.length||hasUnansweredQuestion(n)?'waiting_human':'queued';n.checkpoint='本人已补充资料；续办前核对原问题与答案。';
  if(n.platform){
    // An answer can complete a standalone reply. A business write still needs
    // a fresh read, and existing source or approval obligations stay in force.
    // A deterministic PDF choice binds the prefetch in the next lease. It does not
    // require an unrelated whole-file or business read before a read-only report.
    const worksheetScope=attachmentScope?.worksheet;
    const worksheetChoice=worksheetScope?.rows&&!worksheetScope.fileId
      ? WORKBOOK_SELECTION_QUESTION:worksheetScope?.worksheetQuestion;
    const updatedScope=files?.length
      ? requestedTaskAttachmentScope(n.attachments,n.instructions,n.questions,n.attachmentReadScopes,boundWorkbookChoices(n.questions))
      : undefined;
    const updatedWorkbooks=updatedScope?.multiWorkbook;
    const recoverableWorkbook=updatedScope?.scopeCorrection?.kind==='worksheet'?updatedScope.scopeCorrection.fileId:undefined;
    const scopedWorkbookSupplement=updatedWorkbooks
      &&updatedWorkbooks.challenges.every(challenge=>challenge.kind==='conflict'&&challenge.fileId===recoverableWorkbook)
      &&files?.every(file=>updatedWorkbooks.byFile.has(file.id)||file.id===recoverableWorkbook);
    const choosingAttachmentScope=!!scopedWorkbookSupplement||!!question.workbookScopeChoice||!!question.attachmentScopeCorrection||(attachmentScope?.pdfChoice?.question??attachmentScope?.pdfVisualChoice
      ??worksheetChoice)===question.question
      ||!!worksheetScope?.needsWorksheetChoice&&isWorksheetNameQuestion(question.question);
    // Provided-only tasks verify their original attachments in the next worker
    // turn without opening the business-read gate.
    const requiresBusinessOrUnrestrictedAttachmentRead=!choosingAttachmentScope&&c.attachments?.length
      &&!requestsProvidedMaterialsOnly(c.instructions);
    const requiresRead=n.platform.requiresRead===true||!!(c.requiredRead||c.lastProposalDecision||c.condition||c.automationId
      ||c.sources.length||c.intentRefs?.length||requiresBusinessOrUnrestrictedAttachmentRead||c.waitingProposalIds.length);
    n.platform={...n.platform,nextRunAt:0,requiresRead,requiresReadBeforeWrite:requiresRead?undefined:true};
  }
  await save(db,row,c,n);
  await event(db,n,actor,'answered',requestId,now,attachmentIds,voice&&{...voice,requestId,questionId,version:Number(input.version)});
  return taskView(n,actor,now);
}
/** In the SAME transaction as proposal creation: a model cannot continue after requesting approval. */
export async function waitTaskForProposal(db: any, actor: TokenPayload, lease: AgentTaskLease, proposalId: string, requestId: string, now: number) {
  const { row, value: c } = await assertTaskLease(db, actor, lease, now), n = next(c, now, 'waiting_human', requestId, [proposalId]);
  n.state = 'waiting_human'; n.runtimeUsedMs = usedRuntime(c, now); n.lease = undefined; n.waitingProposalIds = [proposalId];
  if(c.automationId){n.state='succeeded';n.waitingProposalIds=[];n.result='已留下待确认事项，请到“接着完成”处理。';}
  platformEffect(n,requestId,{status:'awaiting_confirmation',proposalId});
  await save(db, row, c, n); await event(db, n, actor, 'waiting_human', requestId, now);
}
/** Human confirmation/rejection is independent of the old executor lease and never revives it. */
export async function settleTaskProposal(db: any, actor: TokenPayload, workspaceId: string, taskId: string, proposalId: string, requestId: string, outcome: 'confirmed' | 'rejected', now: number) {
  const { row, value: c } = await taskRecord(db, workspaceId, taskId); owner(actor, c);
  // 自动规则的运行留下提议后已结束；本人的决定只作用于提议本身。
  if(c.automationId&&!c.waitingProposalIds.includes(proposalId))return false;
  if(outcome==='rejected'&&!c.waitingProposalIds.includes(proposalId))return false;
  if (!['running','waiting_human','paused'].includes(c.state)) fail('AGENT_TASK_NOT_READY', '所属任务已停止，不能继续执行', 409);
  if (outcome === 'confirmed') await assertTaskAuthority(db, actor, c, now);
  if ((outcome === 'confirmed' && c.expiresAt <= now) || !c.waitingProposalIds.includes(proposalId)) fail('AGENT_TASK_NOT_READY', '所属任务或提议已失效', 409);
  const n = next(c, now, outcome, requestId, [proposalId]); n.waitingProposalIds = c.waitingProposalIds.filter(p => p !== proposalId); n.lease = undefined;
  n.lastProposalDecision={proposalId,outcome,...(c.platform?{stepOffset:c.platform.steps.length}:{})};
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
  if (!['waiting_human','paused'].includes(c.state) || c.expiresAt <= now || !c.waitingProposalIds.includes(proposalId)) fail('AGENT_TASK_NOT_READY', '所属任务或提议已停止', 409);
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
  const requestId = rid(input.requestId), result = plain(input.result, 4000, '执行结果');
  const { row, value: c } = await assertTaskLease(db, actor, lease, now);
  if (await pastOperation(db, c, requestId, 'finished', [input.outcome,result])) return taskView(c, actor, now);
  const completion=taskCompletion(c,input.outcome);
  if (c.waitingProposalIds.length) fail('AGENT_TASK_NOT_READY', '请先处理待确认提议', 409);
  const n = next(c, now, 'finished', requestId, [input.outcome,result]); n.state = completion;if(input.outcome==='stopped')n.stopReason='owner_declined'; n.result = result; n.runtimeUsedMs = usedRuntime(c, now); n.lease = undefined;platformEffect(n,requestId,{status:'finished',outcome:input.outcome});
  await save(db, row, c, n); await event(db, n, actor, 'finished', requestId, now); return taskView(n, actor, now);
}
export async function finishTaskSession(db:any,actor:TokenPayload,control:AgentTaskControlLease,workerId:string,input:Record<string,unknown>,now:number){
  if(Object.keys(input).some(k=>!['requestId','result','outcome'].includes(k))||!['succeeded','failed','stopped'].includes(String(input.outcome)))fail('INVALID_INPUT','任务结果无效',400);
  const requestId=rid(input.requestId),result=plain(input.result,4000,'执行结果');await lockTaskRecord(db,control.workspaceId,control.taskId);const{row,value:c}=await taskRecord(db,control.workspaceId,control.taskId);await assertTaskControl(db,actor,control,now);
  if(c.state==='waiting_time'||c.state==='waiting_condition')fail('AGENT_TASK_NOT_READY','请到约定时间后重新读取再报告',409);
  const completion=taskCompletion(c,input.outcome);
  if(c.state==='paused'||c.state==='waiting_human'||c.waitingProposalIds.length)fail('AGENT_TASK_NOT_READY','任务已暂停或等待本人确认',409);
  if(c.lease&&c.lease.expiresAt>now&&c.lease.workerId!==workerId)fail('AGENT_TASK_BUSY','任务已由其他执行器领取',409);
  const n=next(c,now,'finished',requestId,[input.outcome,result]);n.state=completion;if(input.outcome==='stopped')n.stopReason='owner_declined';n.result=result;n.runtimeUsedMs=usedRuntime(c,now);n.lease=undefined;platformEffect(n,requestId,{status:'finished',outcome:input.outcome});
  await save(db,row,c,n);await event(db,n,actor,'finished',requestId,now);return taskView(n,actor,now);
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
  raw.permissionCeiling = [...c.ceiling]; raw.agentTaskLease = { workspaceId, taskId, runId, grantHash: hash(token as string), serviceLease: c.authority };
  return raw;
}
/**
 * 个人 Agent 用量（平台执行任务的模型轮次），按账号与自然月汇总。只读元数据，不含任务内容。
 * 费用按 2026-11-04 定案记到公司；收费与结算本期不做，这里只提供计量。
 */
export type AgentDailyUsage = { date: string; tasks: number; turns: number; companyTurns: number; limits: ReturnType<typeof agentDailyLimits> };
async function platformModelQuotaStatus(db:any,workspaceId:string,ownerId:string,now:number):Promise<'available'|'pending'|'limit'>{
  const {usage,pending,companyPending}=await readAgentDailyUsage(db,workspaceId,ownerId,now,process.env);
  if(usage.turns>=usage.limits.turnsPerUser||usage.companyTurns>=usage.limits.turnsPerCompany)return 'limit';
  if(usage.turns+pending>=usage.limits.turnsPerUser||usage.companyTurns+companyPending>=usage.limits.turnsPerCompany)return 'pending';
  return 'available';
}

/** Recheck temporary quota pressure without taking another lease or writing a claim event. */
export async function deferPlatformQuotaClaim(db:any,actor:AgentActor,task:TaskRecord,now:number):Promise<boolean>{
  if(task.state!=='queued'||!task.platform?.waitingForModelQuota)return false;
  await lockTaskRecord(db,task.workspaceId,task.id);
  const {row,value:c}=await taskRecord(db,task.workspaceId,task.id);
  if(c.state!=='queued'||!c.platform?.waitingForModelQuota)return false;
  await assertTaskAuthority(db,actor,c,now);
  if(c.platform.nextRunAt>now)return true;
  // A confirmed daily cap must reach the regular pause flow. A released hold can be reserved normally.
  if(await platformModelQuotaStatus(db,c.workspaceId,c.ownerId,now)!=='pending')return false;
  await save(db,row,c,{...c,version:c.version+1,platform:{...c.platform,nextRunAt:now+1000}});
  return true;
}

export async function reservePlatformModelTurn(db:any,actor:AgentActor,lease:AgentTaskLease,now:number,preparedImageCount=0,preparedPdfPageCount=0):Promise<'reserved'|'pending'|'limit'>{
  const {row,value:c}=await assertTaskLease(db,actor,lease,now,true);
  if(c.executor!=='platform'||actor.agentExecutor!=='platform'||!c.lease||!c.platform)fail('FORBIDDEN','请使用平台任务执行器',403);
  if(c.lease.modelTurnAt!==undefined)return 'pending';
  // The same serializable transaction reads company usage and writes the reservation.
  const status=await platformModelQuotaStatus(db,lease.workspaceId,actor.userId,now);
  if(status!=='available')return status;
  await save(db,row,c,{...c,version:c.version+1,lease:{...c.lease,modelTurnAt:now,preparedImageCount:preparedImageCount>0?preparedImageCount:undefined,
      preparedPdfPageCount:preparedPdfPageCount>0?preparedPdfPageCount:undefined},
    platform:{...c.platform,waitingForModelQuota:undefined}});
  return 'reserved';
}
/**
 * 今日（上海营业日）平台任务用量：本人新建任务数、本人与全公司模型调用次数。
 * 任务最长有效 24 小时，今日的调用只可能来自 48 小时内创建的任务，按创建时间限定扫描范围。
 */
export async function agentDailyUsage(db: any, workspaceId: string, ownerId: string, now: number, env: NodeJS.ProcessEnv = process.env): Promise<AgentDailyUsage> {
  return (await readAgentDailyUsage(db,workspaceId,ownerId,now,env)).usage;
}
async function readAgentDailyUsage(db:any,workspaceId:string,ownerId:string,now:number,env:NodeJS.ProcessEnv){
  const date = mistBusinessDate(new Date(now)), limits = agentDailyLimits(env);
  const rows = await db.mistCommandReceipt.findMany({ where: { workspaceId, inputHash: TASK_HASH, requestId: { startsWith: TASK_PREFIX }, createdAt: { gte: new Date(now - 2 * 86400_000 - TASK_TTL) } } });
  let tasks = 0, turns = 0, companyTurns = 0, pending = 0, companyPending = 0;
  for (const row of rows) {
    let c: TaskRecord; try { c = record(row, workspaceId); } catch { continue; }
    if (c.executor !== 'platform') continue;
    const today = (c.platform?.steps ?? []).filter(s => s.prefetched !== true && typeof s.at === 'string' && mistBusinessDate(s.modelTurnAt===undefined?s.at:new Date(s.modelTurnAt)) === date).length;
    const held = c.state==='running' && c.lease && c.lease.expiresAt>now && c.lease.modelTurnAt!==undefined
      && mistBusinessDate(new Date(c.lease.modelTurnAt))===date ? 1 : 0;
    companyTurns += today;
    companyPending += held;
    if (c.ownerId === ownerId) { turns += today; pending += held; if (mistBusinessDate(c.createdAt) === date) tasks++; }
  }
  return {usage:{date,tasks,turns,companyTurns,limits},pending,companyPending};
}
/** 达到每日上限时拒绝：新建任务同时检查任务数，继续执行只检查模型调用次数。 */
export function assertDailyRoom(u: AgentDailyUsage, creating: boolean) {
  if (u.companyTurns >= u.limits.turnsPerCompany) fail('AGENT_DAILY_LIMIT', '公司今日小竹用量已达上限，明天再安排', 429);
  if (u.turns >= u.limits.turnsPerUser || creating && u.tasks >= u.limits.tasksPerUser) fail('AGENT_DAILY_LIMIT', '你今日的小竹用量已达上限，明天再安排', 429);
}
export async function platformTaskUsage(db: any, workspaceId: string, month: string, ownerId?: string) {
  const rows = await db.mistCommandReceipt.findMany({ where: { workspaceId, inputHash: TASK_HASH, requestId: { startsWith: TASK_PREFIX }, ...(ownerId ? { actorId: ownerId } : {}) } });
  const out = new Map<string, { ownerId: string; ownerName: string; tasks: number; modelTurns: number; runtimeMs: number }>();
  for (const row of rows) {
    let c: TaskRecord;
    try { c = record(row, workspaceId); if(c.executor!=='platform'||mistBusinessDate(c.createdAt).slice(0,7)!==month)continue; } catch { continue; }
    const u = out.get(c.ownerId) ?? { ownerId: c.ownerId, ownerName: c.ownerName, tasks: 0, modelTurns: 0, runtimeMs: 0 };
    u.tasks++; u.modelTurns += c.platform?.steps?.filter(step => step.prefetched !== true).length ?? 0; u.runtimeMs += c.runtimeUsedMs || 0; out.set(c.ownerId, u);
  }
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
  const items: AgentTaskView[] = [];
  for (const row of page) {
    const c = record(row, workspaceId); let valid = true;
    try { await assertTaskViewAuthority(db, actor, c, now); } catch (e) { if (!(e instanceof MistApiError)) throw e; valid = false; }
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
    ...(conversationId === undefined ? { take: ACTIVE_TASK_LIMIT } : {}),
  });
  return rows.map((row: unknown) => record(row, workspaceId));
}

export function personalTaskActivity(view: AgentTaskView): AgentTaskActivity | undefined {
  if ((view.state !== 'running' && view.state !== 'queued') || view.contentRestricted || view.waitingProposalIds.length
    || view.questions?.some(question => !question.answeredAt)) return;
  const currentStep = activeAgentTaskStep(view);
  const issue = view.executionIssue;
  const scheduledRetry = view.state === 'queued' && !view.waitingForModelQuota && !view.runnerStatus && issue?.retryAt;
  const modelActive = view.state === 'running' && view.executionStage === 'model' && !view.runnerStatus;
  return {
    id: view.id,
    name: agentTaskActivityText(view.name) ?? '小竹任务',
    state: view.state,
    ...(view.executionStage && { executionStage: view.executionStage }),
    ...(view.state === 'running' && (view.executionStage === 'model' || currentStep) && !view.runnerStatus && view.executionStageSince
      && { executionStageSince: view.executionStageSince }),
    ...(view.modelFallbackSince && { modelFallbackSince: view.modelFallbackSince }),
    ...(view.runnerStatus && { runnerStatus: view.runnerStatus }),
    ...(view.state === 'queued' && view.waitingForModelQuota && { waitingForModelQuota: true }),
    ...(scheduledRetry && issue && { retrying: true, executionIssue: {code: issue.code, retryAt: scheduledRetry} }),
    ...(modelActive && issue && { executionIssue: {code: issue.code} }),
    ...(modelActive && view.preparingModel && {preparingModel:true}),
    ...(modelActive && view.preparedImageCount && {preparedImageCount:view.preparedImageCount}),
    ...(modelActive && view.preparedPdfPageCount && {preparedPdfPageCount:view.preparedPdfPageCount}),
    ...(currentStep && { currentStep }),
  };
}
export function assertTaskBusinessRead(c:TaskRecord){if(c.requiredRead)fail('AGENT_TASK_READ_REQUIRED','请先重新完整读取等待对象',422);}
export async function saveTaskSources(db: any, actor: TokenPayload, lease: AgentTaskLease, sources: TaskSourceRef[], now: number,fullRead?:TaskConditionTarget) {
  const {row,value:c}=await assertTaskLease(db,actor,lease,now);
  const satisfied=!!fullRead&&c.requiredRead?.type===fullRead.type&&c.requiredRead.id===fullRead.id;
  const refusalRead=!!fullRead&&c.lastProposalDecision?.outcome==='rejected'&&!c.lastProposalDecision.readBack;
  if(JSON.stringify(c.sources)===JSON.stringify(sources)&&!satisfied&&!refusalRead)return;
  await save(db,row,c,{...c,version:c.version+1,sources,...(satisfied?{requiredRead:undefined}:{}),...(refusalRead?{lastProposalDecision:{...c.lastProposalDecision!,readBack:true}}:{})});
}
export async function advanceTaskSources(db:any,actor:TokenPayload,workspaceId:string,taskId:string,keys:string[][]|null,revision:number,
  removal?:{orderId:string;lineIds:ReadonlySet<string>},
){
  if(!keys&&!removal?.lineIds.size)return;
  const{row,value:c}=await taskRecord(db,workspaceId,taskId);
  owner(actor,c);
  let changed=false;
  const sources=c.sources.map(ref=>{
    if(ref.path==='orderLines'&&removal?.lineIds.has(ref.id)){
      // Preserve the historical receipt without treating it as a live full read.
      const {fullReadHash:_full,fieldRevisions:_fields,observedRevision:_revision,...historical}=ref;
      changed=true;
      return {...historical,removedFromOrderId:removal.orderId};
    }
    if(!keys||ref.observedRevision===undefined)return ref;
    const prefix=ref.path.split('.').map(k=>'k:'+k);
    const touched=keys.filter(key=>prefix.every((p,i)=>key[i]===p)&&(key.length<=prefix.length||key[prefix.length]==='i:'+ref.id));
    if(!touched.length)return ref;
    changed=true;
    if(ref.path==='email.messages'){
      const fields={...ref.fieldRevisions};
      for(const key of touched){const field=key[prefix.length+1];if(field?.startsWith('k:'))fields[field.slice(2)]=revision;}
      return {...ref,fieldRevisions:fields};
    }
    return {...ref,observedRevision:revision};
  });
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
