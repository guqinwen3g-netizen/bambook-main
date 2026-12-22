import { createHash, randomUUID } from 'node:crypto';
import { extractSingleJsonObjectDetail, stripThinkingBlocks } from '../shared/jsonExtract';
import type { TokenPayload } from '../auth/service';
import type {AgentTaskView} from '../shared/mistAgentTasks';
import type { MarketQuotation } from '../shared/mistMarket';
import type{ResponseLocale}from'./responseLanguage';
import { containsDisplayToken } from './redactCredentials';

export type PlatformTaskPlan={name:string;arguments:Record<string,unknown>;progress?:string};
export type PlatformTaskPlanBatch={plans:PlatformTaskPlan[];batchMore?:boolean};
export type PlatformTaskStep={id:string;plan:PlatformTaskPlan;result?:unknown;at:string;completedAt?:string;compacted?:boolean};
export type PlatformTaskProgress={steps:PlatformTaskStep[];nextRunAt:number;requiresRead?:boolean;requiresReadBeforeWrite?:boolean;checkpointBeforeIssue?:string;retryAt?:number;failures?:number;issue?:'model_unavailable'|'model_response_invalid'};
export const PLATFORM_TASK_TURN_LIMIT=240;
export const PLATFORM_TASK_RESULT_LIMIT=64_000;
export const PLATFORM_TASK_HISTORY_BUDGET=120_000;
export const PLATFORM_TASK_FOLD_CHUNK_SIZE=4;
export const PLATFORM_TASK_BATCH_LIMIT=6;
export const PLATFORM_TASK_DRAFT_BATCH_LIMIT=25;
export const PLATFORM_TASK_BATCH_TEXT_LIMIT=180_000;
export const PLATFORM_TASK_PARALLEL_READ_TOOLS:ReadonlySet<string>=new Set([
  'bambook_query',
  'bambook_get',
  'bambook_get_orders',
  'bambook_related',
  'bambook_commands',
  'bambook_manual',
  'bambook_fabric_cost_calc',
]);
/** 仅此 7 类安全纯草稿命令允许在单轮任务内连续入队多条待确认提议；其余任何确认类命令必须立刻暂停等待本人决定。 */
export const BATCHABLE_SAFE_DRAFT_COMMANDS:ReadonlySet<string>=new Set([
  'order.create',
  'fulfillment.procurement.save',
  'fulfillment.procurement.saveBatch',
  'market.supplier.save',
  'fulfillment.shippingPlans.save',
  'market.quotation.save',
  'development.saveDraft',
]);
export type PlatformTaskContext={task:AgentTaskView;locale:ResponseLocale;businessAt?:string;hasTaskHistory?:boolean;requiresRead:boolean;requiresReadBeforeWrite?:boolean;lastProposalDecisionAt?:string;steps:PlatformTaskStep[];decisions:Array<{id:string;state:string;note?:string;produced?:{fileId:string;fileName:string}}>;actor?:TokenPayload;actorContext?:{userName?:string;roleLabels?:string[];departments?:string[];companyName?:string};dailyRoom?:boolean;automationTestRun?:boolean};
const names=new Set(['bambook_task','bambook_query','bambook_get','bambook_get_orders','bambook_related','bambook_commands','bambook_manual','bambook_fabric_cost_calc','bambook_preview','bambook_execute','bambook_audit','bambook_mail_receiving','bambook_file_text']);

export function isBatchableSafeDraftPlan(plan:PlatformTaskPlan):boolean{
  if(plan.name!=='bambook_execute')return false;
  const command=plan.arguments.command as {type?:unknown}|undefined;
  return typeof command?.type==='string'&&BATCHABLE_SAFE_DRAFT_COMMANDS.has(command.type);
}

export function isParallelReadBatch(plans:readonly PlatformTaskPlan[]):boolean{
  return plans.length>1&&plans.every(plan=>PLATFORM_TASK_PARALLEL_READ_TOOLS.has(plan.name));
}

export type ParsePlatformTaskBatchOptions={
  /** 仅允许在无需业务回源读取的纯手册问路快路径启用：当模型直接输出自然语言/Markdown 回答时安全包装为 finish。 */
  allowPlainTextFinish?:boolean;
};

const ANSWER_SHORTHAND_KEYS=new Set(['action','text','answer','result','outcome','progress']);

function sanitizeProgress(raw:unknown):string{
  return typeof raw==='string'&&!containsDisplayToken(raw)
    ? raw.replace(/[\u0000-\u001f\u007f\s]+/gu,' ').trim().slice(0,240) : '';
}

function extractSingleJsonCandidate(text:string):string|null{
  const detail=extractSingleJsonObjectDetail(text);
  if(!detail||detail.inlineCode)return null;
  const {json,before,after}=detail;
  if(!before&&!after)return json;
  if(
    before.length<=200&&after.length<=40
    &&!/[{}]/.test(before)&&!/[{}]/.test(after)
    &&!/\bbambook_[a-z_]+\b/i.test(before)&&!/\bbambook_[a-z_]+\b/i.test(after)
    &&!/(?:verified|already|已核对|已完成|已确认)/i.test(after)
  ){
    return json;
  }
  return null;
}

function normalizeAnswerShorthand(value:Record<string,unknown>):PlatformTaskPlan|null{
  if('name'in value||'calls'in value)return null;
  if(Object.keys(value).some(k=>!ANSWER_SHORTHAND_KEYS.has(k)))return null;
  if(value.action!=='answer'&&value.action!=='finish')return null;
  if(value.outcome!==undefined&&value.outcome!=='succeeded')return null;
  const rawResult=typeof value.result==='string'?value.result:typeof value.text==='string'?value.text:typeof value.answer==='string'?value.answer:'';
  const result=rawResult.trim();
  if(!result||containsDisplayToken(result))return null;
  const progress=sanitizeProgress(value.progress);
  return{
    name:'bambook_task',
    arguments:{action:'finish',outcome:'succeeded',result:result.slice(0,20_000)},
    ...(progress?{progress}:{}),
  };
}

function parsePlainTextFinishFallback(text:string):PlatformTaskPlanBatch|null{
  const stripped=stripThinkingBlocks(text);
  if(stripped.hasUnclosedThink)return null;
  let cleaned=stripped.text.trim();
  if(/^```(?:markdown|md|text)?\s*[\s\S]*\s*```$/i.test(cleaned)){
    cleaned=cleaned.replace(/^```(?:markdown|md|text)?\s*/i,'').replace(/\s*```$/,'').trim();
  }
  if(!cleaned||cleaned.length<12||cleaned.length>20_000)return null;
  if(cleaned.startsWith('{')||cleaned.startsWith('['))return null;
  if(/<\s*\/?\s*think\b/i.test(cleaned))return null;
  if(/\bbambook_[a-z_]+\b/i.test(cleaned)||/"(?:calls|arguments)"\s*:/.test(cleaned)||containsDisplayToken(cleaned))return null;
  if(!/[\u4e00-\u9fff]|[\n。！？.!?：:；;]|^\s*(?:[-*#]|\d+\.)/m.test(cleaned))return null;
  return{plans:[{name:'bambook_task',arguments:{action:'finish',outcome:'succeeded',result:cleaned}}]};
}

function parseSinglePlanObject(value:any,allowBatchMore:boolean):PlatformTaskPlan{
  const allowedKeys=allowBatchMore?['name','arguments','progress','batchMore']:['name','arguments','progress'];
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowedKeys.includes(k))||!names.has(value.name)||!value.arguments||typeof value.arguments!=='object'||Array.isArray(value.arguments))throw Error('MODEL_PLAN_INVALID');
  if('workspaceId'in value.arguments||'taskId'in value.arguments)throw Error('MODEL_PLAN_SCOPE');
  if(value.name==='bambook_task'&&!['status','checkpoint','question','wait','finish'].includes(value.arguments.action))throw Error('MODEL_PLAN_INVALID');
  if(allowBatchMore&&value.batchMore!==undefined&&typeof value.batchMore!=='boolean')throw Error('MODEL_PLAN_INVALID');
  // Idempotency belongs to the persisted server turn, not to text proposed by a model.
  const args={...value.arguments};if(value.name==='bambook_execute'||value.name==='bambook_task'&&args.action!=='status')delete args.requestId;
  const progress=sanitizeProgress(value.progress);
  return{name:value.name,arguments:args,...(progress?{progress}:{})};
}

/** Parse either a single tool call object or a bounded batch {"calls":[...],"progress":"..."}. */
export function parsePlatformTaskBatch(text:string,options?:ParsePlatformTaskBatchOptions):PlatformTaskPlanBatch{
  if(typeof text!=='string'||text.length>PLATFORM_TASK_BATCH_TEXT_LIMIT)throw Error('MODEL_PLAN_INVALID');
  const candidate=extractSingleJsonCandidate(text);
  let value:any;
  if(candidate!==null){
    try{value=JSON.parse(candidate);}catch{value=undefined;}
  }
  if(!value||typeof value!=='object'||Array.isArray(value)){
    if(options?.allowPlainTextFinish){
      const fallback=parsePlainTextFinishFallback(text);
      if(fallback)return fallback;
    }
    throw Error('MODEL_PLAN_INVALID');
  }
  if('calls'in value){
    if(Object.keys(value).some(k=>!['calls','progress','batchMore'].includes(k))||!Array.isArray(value.calls)||value.calls.length===0)throw Error('MODEL_PLAN_INVALID');
    if(value.batchMore!==undefined&&typeof value.batchMore!=='boolean')throw Error('MODEL_PLAN_INVALID');
    const plans:PlatformTaskPlan[]=value.calls.map((entry:unknown)=>parseSinglePlanObject(entry,false));
    const allSafeDraftOps=plans.every(p=>(p.name==='bambook_execute'||p.name==='bambook_preview')&&typeof (p.arguments.command as {type?:unknown}|undefined)?.type==='string'&&BATCHABLE_SAFE_DRAFT_COMMANDS.has(String((p.arguments.command as {type?:unknown}).type)));
    const maxCalls=allSafeDraftOps?PLATFORM_TASK_DRAFT_BATCH_LIMIT:PLATFORM_TASK_BATCH_LIMIT;
    if(plans.length>maxCalls)throw Error('MODEL_PLAN_INVALID');
    if(plans.length>1&&plans.some(p=>p.name==='bambook_task'&&['finish','question'].includes(String(p.arguments.action))))throw Error('MODEL_PLAN_INVALID');
    const progress=sanitizeProgress(value.progress);
    if(progress&&!plans[0].progress)plans[0]={...plans[0],progress};
    const batchMore=value.batchMore===true&&plans.some(isBatchableSafeDraftPlan);
    return{plans,...(batchMore?{batchMore:true}:{})};
  }
  if(candidate!.length>30_000)throw Error('MODEL_PLAN_INVALID');
  const shorthand=normalizeAnswerShorthand(value);
  if(shorthand)return{plans:[shorthand]};
  const plan=parseSinglePlanObject(value,true);
  const batchMore=value.batchMore===true&&isBatchableSafeDraftPlan(plan);
  return{plans:[plan],...(batchMore?{batchMore:true}:{})};
}

/** Persist an observable tool decision, never private reasoning or provider credentials. */
export function parsePlatformTaskPlan(text:string):PlatformTaskPlan{
  if(typeof text!=='string'||text.length>30_000)throw Error('MODEL_PLAN_INVALID');
  const candidate=extractSingleJsonCandidate(text);
  if(candidate===null)throw Error('MODEL_PLAN_INVALID');
  let value:any;
  try{value=JSON.parse(candidate);}catch{throw Error('MODEL_PLAN_INVALID');}
  return parseSinglePlanObject(value,false);
}
export function newPlatformTaskStep(plan:PlatformTaskPlan,now:number):PlatformTaskStep{
  const id='platform_'+randomUUID();return{id,plan:{...plan,arguments:{...plan.arguments,...(plan.name==='bambook_execute'||plan.name==='bambook_task'&&plan.arguments.action!=='status'?{requestId:id}:{})}},at:new Date(now).toISOString()};
}
export const PLATFORM_TASK_ATTACHMENT_PREFIX = 'attachment_';

/** Attachment order remains fixed for a task, so these model-only handles survive a resume. */
export function platformTaskAttachmentHandles(attachments: AgentTaskView['attachments'] = []): ReadonlyMap<string, string> {
  return new Map(attachments.map((file, index) => [file.id, `${PLATFORM_TASK_ATTACHMENT_PREFIX}${index + 1}`]));
}

/** Pre-read at most one short physical page window from the task's sole PDF attachment. */
export function shortPdfTailPlan(attachments: AgentTaskView['attachments'] = [], steps: PlatformTaskStep[]): PlatformTaskPlan | undefined {
  const pdfs = attachments.filter(file => file.mimeType === 'application/pdf' || /\.pdf$/i.test(file.name));
  if (pdfs.length !== 1) return;
  const [file] = pdfs;
  const reads = steps.filter(step => step.plan.name === 'bambook_file_text' && step.plan.arguments.fileId === file.id);
  if (reads.length !== 1) return;
  const [initial] = reads;
  const result = initial.result as {
    kind?: string; error?: boolean; pages?: number; hasMore?: boolean;
    range?: { pageFrom?: number; pageTo?: number }; nextPageFrom?: number; nextCursor?: unknown;
  } | undefined;
  if (initial.compacted || initial.plan.arguments.cursor !== undefined || result?.error || result?.kind !== 'pdf'
    || typeof result.pages !== 'number' || !Number.isInteger(result.pages) || result.pages < 21 || result.pages > 24
    || result.range?.pageFrom !== 1 || result.range.pageTo !== 20 || result.hasMore !== true
    || result.nextPageFrom !== 21 || typeof result.nextCursor !== 'string' || !result.nextCursor.startsWith('aft1.')) return;
  return {name:'bambook_file_text',arguments:{fileId:file.id,cursor:result.nextCursor,maxChars:3500}};
}

/** Restore the canonical file ID first, then resolve continuation from that exact file's latest successful read. */
export function resolvePlatformFileContinuation(
  plan: PlatformTaskPlan, steps: PlatformTaskStep[], handles?: ReadonlyMap<string, string>,
): PlatformTaskPlan {
  if (plan.name !== 'bambook_file_text' || typeof plan.arguments.fileId !== 'string') return plan;
  const requestedId = plan.arguments.fileId;
  const fileId = requestedId.startsWith(PLATFORM_TASK_ATTACHMENT_PREFIX)
    ? [...(handles ?? [])].find(([, handle]) => handle === requestedId)?.[0]
    : requestedId;
  if (fileId === undefined) return plan;
  const resolved = fileId === requestedId ? plan : { ...plan, arguments: { ...plan.arguments, fileId } };
  if (resolved.arguments.cursor !== 'next') return resolved;
  const last = [...steps].reverse().find(step => step.plan.name === 'bambook_file_text' && step.plan.arguments.fileId === fileId
    && step.result !== undefined && !(step.result as { error?: boolean })?.error);
  const result = last?.result as { hasMore?: boolean; nextCursor?: unknown } | undefined;
  if (last?.compacted || result?.hasMore !== true || typeof result.nextCursor !== 'string' || !result.nextCursor.startsWith('aft1.')) return resolved;
  return { ...resolved, arguments: { ...resolved.arguments, cursor: result.nextCursor } };
}
/** Label the amount scopes from one complete quotation read without calculating or refetching business values. */
function quotationAmountScope(result: unknown) {
  const read = result as { error?: boolean; object?: { type: string; truncated: boolean; data?: Partial<MarketQuotation> } } | undefined;
  const quote = read?.object?.data;
  if (read?.error || read?.object?.type !== 'quotation' || read.object.truncated !== false
    || typeof quote?.total !== 'string' || typeof quote.currency !== 'string' || !Array.isArray(quote.lines) || quote.lines.length < 2) return;
  const convertedLines = quote.lines.flatMap((line, index) => {
    const orderCode = line?.conversion?.orderCode;
    return orderCode && typeof line.amount === 'string'
      ? [{ lineNumber: index + 1, orderCode, quotationLineAmount: line.amount }]
      : [];
  });
  if (!convertedLines.length) return;
  return {
    currency: quote.currency, fullQuotationTotal: quote.total, convertedLines: convertedLines.slice(0, 12),
    ...(convertedLines.length > 12 ? { convertedLinesOmitted: convertedLines.length - 12 } : {}),
  };
}

function compactDraftPayloadHint(commandType: string, payload: unknown): Record<string, unknown> {
  const p = (payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}) as Record<string, unknown>;
  const input = (p.input && typeof p.input === 'object' && !Array.isArray(p.input) ? p.input : undefined) as Record<string, unknown> | undefined;
  const values = (p.values && typeof p.values === 'object' && !Array.isArray(p.values) ? p.values : undefined) as Record<string, unknown> | undefined;
  const gov = (p.governance && typeof p.governance === 'object' && !Array.isArray(p.governance) ? p.governance : undefined) as Record<string, unknown> | undefined;
  const out: Record<string, unknown> = { type: commandType };
  const pick = (k: string, v: unknown) => { if (typeof v === 'string' && v.trim()) out[k] = v.trim().slice(0, 80); };
  pick('customerId', p.customerId ?? input?.customerId);
  pick('poNumber', gov?.poNumber ?? p.poNumber);
  pick('supplierId', p.supplierId ?? input?.supplierId);
  pick('supplier', p.supplier);
  pick('name', p.name ?? input?.name ?? values?.name);
  pick('style', values?.style ?? p.style);
  pick('description', p.description);
  pick('targetDate', p.targetDate);
  pick('consignee', p.consignee);
  pick('currency', p.currency ?? input?.currency ?? input?.defaultCurrency);
  const lines = Array.isArray(p.lines) ? p.lines : Array.isArray(p.items) ? p.items : Array.isArray(input?.lines) ? input.lines : undefined;
  if (lines) out.lineCount = lines.length;
  return out;
}

function commandCatalogKey(step: PlatformTaskStep): string {
  const prefix = typeof step.plan.arguments.prefix === 'string'
    ? step.plan.arguments.prefix.trim().toLowerCase()
    : '';
  const query = typeof step.plan.arguments.query === 'string'
    ? step.plan.arguments.query.trim().toLowerCase()
    : '';
  return JSON.stringify([prefix, query]);
}

function foldedCommandCatalogResult(step: PlatformTaskStep): Record<string, unknown> | undefined {
  if (step.plan.name !== 'bambook_commands' || step.compacted) return undefined;
  const r = step.result as { commands?: unknown[] } | undefined;
  if (!Array.isArray(r?.commands) || JSON.stringify(step.result).length <= 4000) return undefined;
  const prefix = typeof step.plan.arguments.prefix === 'string' ? step.plan.arguments.prefix : '';
  return {
    compacted: true,
    prefix,
    commandCount: r.commands.length,
    readHint: '早期命令目录已折叠；如需核对字段请按具体前缀重新调用 bambook_commands。',
  };
}

function compactHistoryStepView(
  step: PlatformTaskStep,
  inFrozenChunk: boolean,
  options: { canFoldCommands?: boolean } = {},
): { args: unknown; result: unknown } {
  const fileRead = step.plan.name === 'bambook_file_text';
  const window = fileRead ? step.result as { nextCursor?: unknown } | undefined : undefined;
  let displayedResult: unknown = typeof window?.nextCursor === 'string' ? { ...window, nextCursor: 'next' } : step.result;
  let args: unknown = fileRead && typeof step.plan.arguments.cursor === 'string' ? { ...step.plan.arguments, cursor: 'next' } : step.plan.arguments;

  // Strip internal diff keys from preview responses to cut context bloat without losing business facts.
  if (step.plan.name === 'bambook_preview' && displayedResult && typeof displayedResult === 'object' && !Array.isArray(displayedResult) && 'changes' in displayedResult) {
    const { changes: _changes, ...rest } = displayedResult as Record<string, unknown>;
    displayedResult = rest;
  }

  // Fold earlier already-queued safe drafts on stable chunk boundaries so the KV cache prefix stays frozen across consecutive turns.
  if (inFrozenChunk && isBatchableSafeDraftPlan(step.plan)) {
    const r = displayedResult as { status?: unknown; proposalId?: unknown; receipt?: { result?: { id?: unknown } } } | undefined;
    if (r?.status === 'awaiting_confirmation') {
      const cmd = step.plan.arguments.command as { type: string; payload?: unknown };
      const argLen = JSON.stringify(step.plan.arguments).length;
      if (argLen > 320) {
        args = { command: compactDraftPayloadHint(cmd.type, cmd.payload), compactedArgs: true };
      }
      const proposalId = r.proposalId ?? r.receipt?.result?.id;
      displayedResult = { status: 'awaiting_confirmation', ...(proposalId ? { proposalId } : {}) };
    }
  }

  // Older large command-catalog dumps (> 4KB) inside frozen chunks are folded ONLY when `options.canFoldCommands` is true
  // (i.e. a newer `bambook_commands` step with the same normalized `(prefix, query)` key exists later in history),
  // so distinct module schemas (e.g. `order.` vs `fulfillment.`) survive across multi-module workflows and writes.
  if (inFrozenChunk && options.canFoldCommands) {
    const folded = foldedCommandCatalogResult(step);
    if (folded) displayedResult = folded;
  }

  return { args, result: displayedResult };
}

const READ_DEDUP_TOOLS = new Set([
  'bambook_get',
  'bambook_get_orders',
  'bambook_query',
  'bambook_related',
  'bambook_file_text',
  'bambook_manual',
  'bambook_fabric_cost_calc',
]);

type CachedStepReadMeta = {
  name: string;
  compacted: boolean;
  argsRef: Record<string, unknown>;
  resultRef: unknown;
  readKey?: string;
};
const STEP_READ_META_CACHE = new WeakMap<PlatformTaskStep, CachedStepReadMeta>();

function cachedStepReadMeta(step: PlatformTaskStep): CachedStepReadMeta {
  const existing = STEP_READ_META_CACHE.get(step);
  const compacted = step.compacted === true;
  if (
    existing
    && existing.name === step.plan.name
    && existing.compacted === compacted
    && existing.argsRef === step.plan.arguments
    && existing.resultRef === step.result
  ) {
    return existing;
  }
  const readKey = READ_DEDUP_TOOLS.has(step.plan.name) && !compacted
    ? createHash('sha256').update(JSON.stringify([step.plan.name, step.plan.arguments, step.result])).digest('hex')
    : undefined;
  const meta: CachedStepReadMeta = {
    name: step.plan.name,
    compacted,
    argsRef: step.plan.arguments,
    resultRef: step.result,
    readKey,
  };
  STEP_READ_META_CACHE.set(step, meta);
  return meta;
}

/** Model context is explicit about omitted history; it cannot silently become full-read evidence. */
export function platformTaskHistory(steps:PlatformTaskStep[]){
  const completedSteps = steps.filter(s => s.result !== undefined);
  const completedTotal = completedSteps.length;
  // Advance the folding boundary in fixed step-index chunks (always keeping at least the latest 4 completed steps unfolded)
  // so earlier serialized history stays byte-stable for prefix KV caching across turns.
  const frozenBefore = Math.floor(Math.max(0, completedTotal - PLATFORM_TASK_FOLD_CHUNK_SIZE) / PLATFORM_TASK_FOLD_CHUNK_SIZE) * PLATFORM_TASK_FOLD_CHUNK_SIZE;
  const latestCommandsIndexByKey = new Map<string, number>();
  for (let i = 0; i < completedTotal; i++) {
    const step = completedSteps[i];
    if (step.plan.name === 'bambook_commands') {
      latestCommandsIndexByKey.set(commandCatalogKey(step), i);
    }
  }

  type HistoryEntry = {
    operationId: string;
    name: string;
    arguments: unknown;
    result: unknown;
    compacted?: boolean;
    quotationAmountScope?: ReturnType<typeof quotationAmountScope>;
  };
  type BuiltEntry = {
    item: HistoryEntry;
    size: number;
    readKey?: string;
    duplicateOf?: string;
    fullItem: HistoryEntry;
    fullSize: number;
  };

  // Forward pass: preserve the FIRST occurrence (S_old) intact for prefix KV-cache stability,
  // and fold only subsequent duplicates (S_new) to `{ duplicateOf: S_old.id }`.
  const firstByKey = new Map<string, string>();
  const built: BuiltEntry[] = new Array(completedTotal);
  for (let completedIndex = 0; completedIndex < completedTotal; completedIndex++) {
    const step = completedSteps[completedIndex];
    const inFrozenChunk = completedIndex < frozenBefore;
    const meta = cachedStepReadMeta(step);
    const key = meta.readKey;
    const duplicateOf = key ? firstByKey.get(key) : undefined;
    const canFoldCommands = step.plan.name === 'bambook_commands'
      && completedIndex < (latestCommandsIndexByKey.get(commandCatalogKey(step)) ?? -1);
    const compact = compactHistoryStepView(step, inFrozenChunk, {
      canFoldCommands,
    });
    const amounts = !step.compacted && step.plan.name === 'bambook_get' && step.plan.arguments.type === 'quotation'
      ? quotationAmountScope(step.result) : undefined;
    const fullItem: HistoryEntry = {
      operationId: step.id,
      name: step.plan.name,
      arguments: compact.args,
      result: compact.result,
      compacted: step.compacted,
      ...(amounts ? { quotationAmountScope: amounts } : {}),
    };
    const fullSize = JSON.stringify(fullItem).length;
    if (duplicateOf) {
      const stubItem: HistoryEntry = {
        operationId: step.id,
        name: step.plan.name,
        arguments: compact.args,
        result: { duplicateOf, readHint: '此读取的参数和完整结果与所引用步骤相同，请查看该步骤回执。' },
        compacted: step.compacted,
      };
      built[completedIndex] = {
        item: stubItem,
        size: JSON.stringify(stubItem).length,
        readKey: key,
        duplicateOf,
        fullItem,
        fullSize,
      };
    } else {
      if (key) firstByKey.set(key, step.id);
      built[completedIndex] = {
        item: fullItem,
        size: fullSize,
        readKey: key,
        fullItem,
        fullSize,
      };
    }
  }

  // Safety budget fallback: if total serialized history exceeds PLATFORM_TASK_HISTORY_BUDGET,
  // trim the oldest unfolded large `bambook_commands` catalogs first (never folding the current active step at completedTotal - 1 or any duplicate target).
  let totalBuiltSize = built.reduce((sum, entry) => sum + entry.size, 0);
  if (totalBuiltSize > PLATFORM_TASK_HISTORY_BUDGET) {
    const referencedByDuplicate = new Set(built.map(entry => entry.duplicateOf).filter((id): id is string => Boolean(id)));
    for (let i = 0; i < completedTotal - 1 && totalBuiltSize > PLATFORM_TASK_HISTORY_BUDGET; i++) {
      const step = completedSteps[i];
      if (step.plan.name !== 'bambook_commands') continue;
      const entry = built[i];
      if (entry.duplicateOf || referencedByDuplicate.has(entry.item.operationId)) continue;
      const currentResult = entry.item.result as { compacted?: unknown } | undefined;
      if (currentResult?.compacted === true) continue;
      const folded = foldedCommandCatalogResult(step);
      if (!folded) continue;
      const foldedItem: HistoryEntry = { ...entry.item, result: folded };
      const foldedSize = JSON.stringify(foldedItem).length;
      if (foldedSize >= entry.size) continue;
      totalBuiltSize -= entry.size - foldedSize;
      built[i] = {
        ...entry,
        item: foldedItem,
        size: foldedSize,
        fullItem: foldedItem,
        fullSize: foldedSize,
      };
    }
  }

  // Backward budget pass: retain the newest steps within PLATFORM_TASK_HISTORY_BUDGET (always keeping at least the very latest step).
  let remaining = PLATFORM_TASK_HISTORY_BUDGET;
  const kept: BuiltEntry[] = [];
  for (let i = built.length - 1; i >= 0; i--) {
    const entry = built[i];
    if (entry.size > remaining && kept.length > 0) break;
    kept.unshift(entry);
    remaining -= entry.size;
  }

  // Repair any dangling duplicateOf caused when S_old fell outside the budget window:
  // promote the earliest kept copy of that readKey back to its full payload and retarget later duplicates.
  // Repeat until a pass completes with zero evictions so promoting a later step cannot leave an earlier
  // duplicate pointing at an evicted entry (guaranteed to terminate because each eviction shrinks kept.length).
  const keptIds = new Set(kept.map(e => e.item.operationId));
  const promotedByKey = new Map<string, string>();
  let evicted = false;
  do {
    evicted = false;
    for (let i = 0; i < kept.length; i++) {
      const entry = kept[i];
      if (!entry.duplicateOf || !entry.readKey || keptIds.has(entry.duplicateOf)) continue;
      const promotedId = promotedByKey.get(entry.readKey);
      if (promotedId && keptIds.has(promotedId)) {
        const nextItem: HistoryEntry = {
          ...entry.item,
          result: { duplicateOf: promotedId, readHint: '此读取的参数和完整结果与所引用步骤相同，请查看该步骤回执。' },
        };
        const nextSize = JSON.stringify(nextItem).length;
        remaining += entry.size - nextSize;
        kept[i] = { ...entry, item: nextItem, size: nextSize, duplicateOf: promotedId };
        continue;
      }
      const extra = entry.fullSize - entry.size;
      // Drop oldest unrelated entries if needed to fit the promoted full payload (never drop the sole latest entry).
      while (extra > remaining && kept.length > 1 && i > 0) {
        const dropped = kept.shift()!;
        keptIds.delete(dropped.item.operationId);
        if (dropped.readKey && promotedByKey.get(dropped.readKey) === dropped.item.operationId) {
          promotedByKey.delete(dropped.readKey);
        }
        remaining += dropped.size;
        i--;
        evicted = true;
      }
      if (extra <= remaining || kept.length === 1) {
        remaining -= extra;
        kept[i] = { ...entry, item: entry.fullItem, size: entry.fullSize, duplicateOf: undefined };
        promotedByKey.set(entry.readKey, entry.item.operationId);
      } else {
        // Unpromotable stale stub at i === 0 when kept.length > 1: drop it so no dangling duplicateOf remains.
        const [dropped] = kept.splice(i, 1);
        keptIds.delete(dropped.item.operationId);
        remaining += dropped.size;
        i--;
        evicted = true;
      }
    }
  } while (evicted);

  const recent = kept.map(e => e.item);
  return {
    recent,
    omitted: completedTotal - recent.length,
    operations: steps.map(s => ({ operationId: s.id, name: s.plan.name, completed: s.result !== undefined })),
  };
}
/** Keep durable completed-operation references, while bounding the registry and future prompts. */
export function compactPlatformTaskSteps(input:PlatformTaskStep[]):PlatformTaskStep[]{
  const steps=structuredClone(input);
  const sizes=steps.map(step=>JSON.stringify(step).length);
  let totalSize=2+Math.max(0,steps.length-1)+sizes.reduce((sum,n)=>sum+n,0);
  for(let i=0;totalSize>600_000&&i<steps.length;i++){
    const step=steps[i];if(step.result===undefined||step.compacted)continue;const result=step.result as any,args=(step.plan.arguments??{}) as Record<string,unknown>;
    const commandType=typeof (args.command as any)?.type==='string'?(args.command as any).type:(typeof args.commandType==='string'?args.commandType:undefined);
    step.plan={
      name:step.plan.name,
      ...(step.plan.progress?{progress:step.plan.progress}:{}),
      arguments:{
        ...(args.type?{type:args.type}:{}),
        ...(args.id?{id:args.id}:{}),
        ...(args.requestId?{requestId:args.requestId}:{}),
        ...(commandType?{commandType}:{}),
        ...(args.fileId?{fileId:args.fileId}:{}),
        ...(Array.isArray(args.ids)&&args.ids.length?{ids:args.ids.slice(0,25)}:{}),
        ...(args.relatedType?{relatedType:args.relatedType}:{}),
        ...(args.prefix?{prefix:args.prefix}:{}),
        ...(args.action?{action:args.action}:{}),
      },
    };
    step.result={
      truncated:true,
      ...(result?.status!==undefined?{status:result.status}:{}),
      ...(result?.revision!==undefined?{revision:result.revision}:{}),
      ...(result?.error!==undefined?{error:result.error}:{}),
      ...(result?.receipt?{receipt:{requestId:result.receipt.requestId,result:{id:result.receipt.result?.id}}}:{}),
      ...(result?.proposalId!==undefined?{proposalId:result.proposalId}:{}),
      ...(result?.sourceHash!==undefined?{sourceHash:result.sourceHash}:{}),
      ...(result?.range!==undefined?{range:result.range}:{}),
      ...(result?.file&&typeof result.file==='object'?{file:{id:result.file.id,name:result.file.name}}:{}),
      ...(result?.object&&typeof result.object==='object'?{object:{type:result.object.type,id:result.object.id,label:result.object.label}}:{}),
    };
    step.compacted=true;
    const nextSize=JSON.stringify(step).length;
    totalSize+=nextSize-sizes[i];
    sizes[i]=nextSize;
  }
  return steps;
}
