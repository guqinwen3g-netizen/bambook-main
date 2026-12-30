import {withRequestDeadline} from './requestDeadline';
/**
 * 小竹的 cowork（2026-11-07 定案）：对话里的每一条请求就是一项交给小竹的平台任务，
 * 小竹经平台 AI 与 MCP 业务工具办理，进度、追问和待确认事项回到同一条对话里；对话由服务端任务记录承载，换设备也在。
 * 需要确认的写入仍只留提议，等本人在「接着完成」确认。
 */
import React from 'react';
import type { AgentIdentityView } from '../../../../server/src/shared/mistAgentIdentities';
import type { AgentTaskPage, AgentTaskView } from '../../../../server/src/shared/mistAgentTasks';
import type { TaskAttachmentRef } from '../../../../server/src/shared/mistTaskAttachments';
import { readPendingSubmissions, savePendingSubmissions, submissionDraftKey, submissionFingerprint, type PendingSubmission } from './xiaozhuSubmissions';
import { normalizeAgentTaskIntentRefs, TASK_ACCESS_BATCH_LIMIT, type AgentTaskIntentRef } from '../../../../server/src/shared/mistAgentTasks';
import { interfaceLocale } from '../../../../services/interfaceLanguage';
import { mistApiRequest } from './workspace';
import { useOptionalMistSession } from './auth';
import { getAuthHeaders } from '../../../../services/authHeaders';
import { splitTaskRequest, TASK_HISTORY_TURNS, TASK_INSTRUCTION_LIMIT } from '../../../../server/src/shared/mistTaskHistoryText';
const FLOATING_DRAWER_HEADER = '【此前悬浮对话】\n';
const FLOATING_DRAWER_MARK = '\n【本次继续要求】\n';
export function splitRequest(instructions: string): string {
  const base = splitTaskRequest(instructions);
  const at = base.indexOf(FLOATING_DRAWER_MARK);
  if (at < 0) return base;
  const prefix = base.slice(0, at);
  return base.startsWith(FLOATING_DRAWER_HEADER) || FLOATING_DRAWER_HEADER.startsWith(prefix)
    ? base.slice(at + FLOATING_DRAWER_MARK.length)
    : base;
}
export { TASK_INSTRUCTION_LIMIT };

export const COWORK_ACTIVE: ReadonlyArray<AgentTaskView['state']> = ['queued', 'running', 'waiting_time', 'waiting_condition', 'waiting_human'];
export const COWORK_POLLING_STATES: ReadonlyArray<AgentTaskView['state']> = ['queued', 'running'];
export const FOREGROUND_FALLBACK_POLL_MS = 3000;
export const WAITING_POLL_INTERVAL_MS = 15_000;
export const SSE_IDLE_TIMEOUT_MS = 45_000;
const BACKGROUND_POLL_MS = 3000;
const WAITING_WAKE_MIN_MS = 250;
/** A bare status question in a conversation refers to the current task. */
export function isCurrentTaskStatusQuestion(text: string): boolean {
  const normalized = text.normalize('NFKC').trim().replace(/[?。!]+$/u, '').trim();
  return /^(?:(?:这个任务|当前任务|任务)?(?:完成了没有|完成了吗|完成了没|做完了没有|做完了吗|做完了没|进度怎么样|做到哪一步了)|is (?:it|the task) done|what is the task status)$/i.test(normalized);
}

const THREAD_LIMIT = 90, LIST_PAGES = 3, LEGACY_GAP_MS = 30 * 60_000;

function textPrefix(value: string, limit: number) {
  const prefix = value.slice(0,limit);
  return prefix.length < value.length ? prefix.replace(/[\uD800-\uDBFF]$/u,'') : prefix;
}

export function formatTaskQuestion(question: string, sources: ReadonlyArray<{label:string}>) {
  const text = question.trim();
  if (!sources.length) return text;
  const footer = '\n（引用业务记录：'+sources.map(source=>source.label).join('、')+'）';
  // The structured intent references are sent separately even when the display footer does not fit.
  return text.length + footer.length <= TASK_INSTRUCTION_LIMIT ? text + footer : text;
}

export type ConversationMeta = { id: string; title?: string; hidden?: true };
export type XiaozhuConversation = { id: string; title: string; startedAt: string; lastAt: string; tasks: AgentTaskView[]; active: boolean; legacy: boolean };
export const newConversationId = () => 'c_' + crypto.randomUUID().replace(/-/g, '');
export function selectedTaskIntentRefs(selected:ReadonlyArray<{id:string}>):AgentTaskIntentRef[]{
  return normalizeAgentTaskIntentRefs(selected.map(source=>{const at=source.id.indexOf(':');return{kind:source.id.slice(0,at),id:source.id.slice(at+1)};}));
}
/** 按对话归组（最新的在前）。早期没有对话编号的提问，相隔 30 分钟内的算同一段对话。 */
export function conversationsOf(tasks: AgentTaskView[], meta: ConversationMeta[] = []): XiaozhuConversation[] {
  const named = new Map(meta.map(m => [m.id, m]));
  const groups = new Map<string, AgentTaskView[]>(); let legacy: { id: string; at: number } | undefined;
  for (const t of [...tasks].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    let key = t.conversationId;
    if (!key) { const at = Date.parse(t.createdAt); if (!legacy || at - legacy.at > LEGACY_GAP_MS) legacy = { id: 'legacy_' + t.id, at }; else legacy.at = at; key = legacy.id; }
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return [...groups].map(([id, list]) => ({ id, tasks: list, title: splitRequest(list[0].instructions).split('\n')[0].slice(0, 60) || list[0].name, startedAt: list[0].createdAt, lastAt: list.reduce((m, t) => t.updatedAt > m ? t.updatedAt : m, list[0].updatedAt), active: list.some(t => COWORK_ACTIVE.includes(t.state)), legacy: id.startsWith('legacy_') }))
    .filter(c => !named.get(c.id)?.hidden).map(c => { const title = named.get(c.id)?.title; return title ? { ...c, title } : c; })
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/** 本人对话设置（改名、从列表移除）：服务端按人保存，换设备也在；改动先本地生效，失败时回滚并报错。 */
export function useConversationMeta(workspaceId: string | undefined, enabled: boolean) {
  const base = workspaceId ? '/api/mist/workspaces/' + encodeURIComponent(workspaceId) + '/agent-conversations' : '';
  const liveBaseRef = React.useRef(base);
  const epochRef = React.useRef(0);
  const latestOpRef = React.useRef(new Map<string, symbol>());
  const prevScopeRef = React.useRef({ base, enabled });
  const mountedRef = React.useRef(true);
  const [items, setItems] = React.useState<ConversationMeta[]>([]);
  const itemsRef = React.useRef<ConversationMeta[]>(items);
  itemsRef.current = items;
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const serverItemsRef = React.useRef<Map<string, ConversationMeta>>(new Map());
  React.useLayoutEffect(() => {
    liveBaseRef.current = base;
    const prev = prevScopeRef.current;
    if (prev.base !== base || prev.enabled !== enabled) {
      prevScopeRef.current = { base, enabled };
      epochRef.current += 1;
      latestOpRef.current.clear();
      serverItemsRef.current.clear();
    }
  }, [base, enabled]);
  const metaWriteAbortsRef = React.useRef(new Map<string, AbortController>());
  React.useEffect(() => {
    const epoch = ++epochRef.current;
    latestOpRef.current.clear();
    serverItemsRef.current.clear();
    for (const c of metaWriteAbortsRef.current.values()) c.abort();
    metaWriteAbortsRef.current.clear();
    setItems([]);
    if (!base || !enabled) return () => { latestOpRef.current.clear(); };
    let live = true;
    const controller = new AbortController();
    void (mistApiRequest(base, { signal: controller.signal }) as Promise<{ items: ConversationMeta[] }>).then(r => {
      if (!live || controller.signal.aborted || !mountedRef.current || epochRef.current !== epoch) return;
      serverItemsRef.current = new Map(r.items.map(item => [item.id, item]));
      setItems(prev => {
        if (latestOpRef.current.size === 0) return r.items;
        // 保留存在在途写操作的本地乐观条目，仅合并其余来自服务端的条目。
        const merged = r.items.filter(item => !latestOpRef.current.has(item.id));
        for (const item of prev) {
          if (latestOpRef.current.has(item.id)) merged.push(item);
        }
        return merged;
      });
    }, () => { /* 读不到时按默认标题显示 */ });
    return () => {
      live = false;
      controller.abort();
      for (const c of metaWriteAbortsRef.current.values()) c.abort();
      metaWriteAbortsRef.current.clear();
      latestOpRef.current.clear();
    };
  }, [base, enabled]);
  const save = async (id: string, change: { title?: string | null; hidden?: boolean }) => {
    const capturedBase = base;
    const capturedEpoch = epochRef.current;
    const capturedOp = Symbol('meta-save');
    latestOpRef.current.set(id, capturedOp);
    metaWriteAbortsRef.current.get(id)?.abort();
    const writeAbort = new AbortController();
    metaWriteAbortsRef.current.set(id, writeAbort);
    const old = itemsRef.current.find(m => m.id === id) ?? serverItemsRef.current.get(id);
    const title = change.title === undefined ? old?.title : change.title || undefined;
    const hidden = (change.hidden ?? old?.hidden) || undefined;
    const nextEntry: ConversationMeta | undefined = title || hidden
      ? { id, ...(title ? { title } : {}), ...(hidden ? { hidden: true as const } : {}) }
      : undefined;
    const applyNext = (list: ConversationMeta[]) => {
      const rest = list.filter(m => m.id !== id);
      return nextEntry ? [...rest, nextEntry] : rest;
    };
    itemsRef.current = applyNext(itemsRef.current);
    setItems(applyNext);
    try {
      await mistApiRequest(capturedBase + '/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify(change), signal: writeAbort.signal });
      if (mountedRef.current && liveBaseRef.current === capturedBase && epochRef.current === capturedEpoch && latestOpRef.current.get(id) === capturedOp) {
        if (nextEntry) serverItemsRef.current.set(id, nextEntry);
        else serverItemsRef.current.delete(id);
        latestOpRef.current.delete(id);
      }
    } catch (e) {
      if (mountedRef.current && liveBaseRef.current === capturedBase && epochRef.current === capturedEpoch && latestOpRef.current.get(id) === capturedOp) {
        latestOpRef.current.delete(id);
        const confirmed = serverItemsRef.current.get(id);
        const rollback = (list: ConversationMeta[]) => {
          const rest = list.filter(m => m.id !== id);
          return confirmed ? [...rest, confirmed] : rest;
        };
        itemsRef.current = rollback(itemsRef.current);
        setItems(rollback);
      }
      throw e;
    } finally {
      if (metaWriteAbortsRef.current.get(id) === writeAbort) metaWriteAbortsRef.current.delete(id);
    }
  };
  return { items, save };
}

const TASK_READ_TIMEOUT_MS = 5000;
const HISTORY_READ_TIMEOUT_MS = 10_000;
const TASK_SEND_TIMEOUT_MS = 45_000;
const UPLOAD_BYTES_PER_SECOND = 64 * 1024;
const TASK_RETRY_INTERVAL_MS = 1000;
const TASK_RETRY_MAX_MS = 8000;
const REPORT_ACCESS_INTERVAL_MS = 10_000;

function restrictReport(task: AgentTaskView): AgentTaskView {
  return { ...task, contentRestricted: true, name: 'Agent任务', instructions: '', checkpoint: '', result: '',
    streamingResult: undefined, streamingStatus: undefined,
    canControl: false, attachments: undefined, intentRefs: undefined, trail: undefined, questions: [],
    waitingProposalIds: [], resumeAt: null, waitingFor: null, nextCheckAt: null, requiredRead: null };
}

async function readCoworkTask(base: string, id: string, signal: AbortSignal): Promise<AgentTaskView> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    const { item } = await withRequestDeadline(controller, TASK_READ_TIMEOUT_MS, '任务暂时无法核对', signal =>
      mistApiRequest(base + '/agent-tasks/' + encodeURIComponent(id), { cache: 'no-store', signal }) as Promise<{ item: AgentTaskView }>);
    if (item?.id !== id) throw new Error('任务暂时无法核对');
    return item;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function readCoworkHistory(base: string, signal: AbortSignal) {
  const items: AgentTaskView[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < LIST_PAGES; i++) {
    signal.throwIfAborted();
    const page = await mistApiRequest(base + '/agent-tasks' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), { signal }) as AgentTaskPage;
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return { items, cursor };
}

function isEarlierTimestamp(nextAt: string, previousAt: string): boolean {
  const nextMs = Date.parse(nextAt);
  const prevMs = Date.parse(previousAt);
  if (Number.isFinite(nextMs) && Number.isFinite(prevMs)) return nextMs < prevMs;
  return nextAt < previousAt;
}

function mergeTaskUpdate(previous: AgentTaskView, next: AgentTaskView): AgentTaskView {
  if (previous.id !== next.id || previous.identityId !== next.identityId || previous.executor !== next.executor
    || next.version < previous.version || isEarlierTimestamp(next.updatedAt, previous.updatedAt)) return previous;
  return previous.conversationId && !next.conversationId ? { ...next, conversationId: previous.conversationId } : next;
}

export type TaskControlState = { busy: boolean; error?: string };

export function useXiaozhuCowork(workspaceId: string | undefined, scope: string, enabled: boolean, visibleConversationId?: string) {
  const session = useOptionalMistSession();
  const sessionRefreshRef = React.useRef(session?.refresh);
  const base = workspaceId ? '/api/mist/workspaces/' + encodeURIComponent(workspaceId) : '';
  const [available, setAvailable] = React.useState(false), [cachedTasks, setTasks] = React.useState<AgentTaskView[]>([]);
  const [reportAccess, setReportAccess] = React.useState<{scope:string; restricted:Set<string>}>();
  const tasks = React.useMemo(() => cachedTasks.map(task => reportAccess?.scope === scope && reportAccess.restricted.has(task.id)
    ? restrictReport(task) : task), [cachedTasks, reportAccess, scope]);
  const restrictedReports = React.useRef(new Set<string>());
  const currentTasks = React.useRef(tasks);
  const [checkingAvailability, setCheckingAvailability] = React.useState(true);
  const [loading, setLoading] = React.useState(true), [error, setError] = React.useState(''), [sendingConversations, setSendingConversations] = React.useState<Set<string>>(() => new Set()), [more, setMore] = React.useState<string | undefined>(undefined);
  const busy = visibleConversationId ? sendingConversations.has(visibleConversationId) : sendingConversations.size > 0;
  const [staleTask, setStaleTask] = React.useState<{ scope: string; id: string }>();
  const [streamedResults, setStreamedResults] = React.useState<Record<string, string>>({});
  const [streamedStatuses, setStreamedStatuses] = React.useState<Record<string, string>>({});
  const evictStreamed = React.useCallback((ids: Iterable<string>) => {
    const targets = new Set(ids);
    if (!targets.size) return;
    setStreamedResults(old => {
      let next: Record<string, string> | undefined;
      for (const id of targets) {
        if (id in old) {
          next ??= { ...old };
          delete next[id];
        }
      }
      return next ?? old;
    });
    setStreamedStatuses(old => {
      let next: Record<string, string> | undefined;
      for (const id of targets) {
        if (id in old) {
          next ??= { ...old };
          delete next[id];
        }
      }
      return next ?? old;
    });
  }, []);
  const isRestrictedTask = React.useCallback((id: string) =>
    restrictedReports.current.has(id) || currentTasks.current.some(t => t.id === id && Boolean(t.contentRestricted)), []);
  const [sseState, setSseState] = React.useState<{ taskId: string; status: 'healthy' | 'degraded' | 'stopped' } | null>(null);
  const localDispatching = React.useRef(false);
  const emitTaskUpdate = React.useCallback(() => {
    localDispatching.current = true;
    try { window.dispatchEvent(new Event('bambook:agent-task-update')); }
    finally { localDispatching.current = false; }
  }, []);
  const live = React.useRef(scope);
  React.useLayoutEffect(() => {
    sessionRefreshRef.current = session?.refresh;
    currentTasks.current = tasks;
    live.current = scope;
  }, [session?.refresh, tasks, scope]);
  const version = React.useRef(0);
  const pending = React.useRef(new Map<string, PendingSubmission>());
  const [recoveredSubmissions, setRecoveredSubmissions] = React.useState<Array<PendingSubmission&{fingerprint:string}>>([]);
  const receiptRead = React.useRef<AbortController|undefined>(undefined);
  const [checkingReceipt,setCheckingReceipt] = React.useState(false);
  const sendRequests = React.useRef(new Map<string, AbortController>());
  const controlRequests = React.useRef(new Map<string,AbortController>());
  const controlKeys = React.useRef(new Map<string,{ key:string; requestId:string }>());
  const [controls,setControls] = React.useState<Record<string,TaskControlState>>({});
  const [sendFailures, setSendFailures] = React.useState<ReadonlyMap<string, string>>(() => new Map());
  const setFailureEntry = (old: ReadonlyMap<string, string>, key: string, message: string): ReadonlyMap<string, string> => {
    const next = new Map(old);
    if (next.has(key)) next.delete(key);
    next.set(key, message);
    return next;
  };
  const deleteFailureEntry = (old: ReadonlyMap<string, string>, key: string): ReadonlyMap<string, string> => {
    if (!old.has(key)) return old;
    const next = new Map(old);
    next.delete(key);
    return next;
  };
  const sendError = visibleConversationId
    ? (sendFailures.get(visibleConversationId) ?? '')
    : (sendFailures.get('__default__') ?? ([...sendFailures.values()].at(-1) ?? ''));
  const clearSendError = React.useCallback(() => {
    setSendFailures(old => {
      if (!old.size) return old;
      if (visibleConversationId) return deleteFailureEntry(old, visibleConversationId);
      if (old.has('__default__')) return deleteFailureEntry(old, '__default__');
      const lastKey = [...old.keys()].at(-1);
      return lastKey !== undefined ? deleteFailureEntry(old, lastKey) : old;
    });
  }, [visibleConversationId]);
  const historyRead = React.useRef<AbortController | undefined>(undefined);
  const capabilityRead = React.useRef<AbortController | undefined>(undefined);
  const moreRead = React.useRef<AbortController | undefined>(undefined);
  const [loadingMore, setLoadingMore] = React.useState(false), [moreError, setMoreError] = React.useState('');
  const personalIdentity = React.useRef<string | undefined>(undefined);
  const lastAvailability=React.useRef<{scope:string;available:boolean}|null>(null);
  const checkReceipts = React.useCallback(async (automatic: boolean, conversation?: string) => {
    const hasSending = conversation ? sendRequests.current.has(conversation) : sendRequests.current.size > 0;
    if (!base || !enabled || receiptRead.current || hasSending) return;
    const missing = [...pending.current].filter(([,entry]) => automatic ? entry.recoveredFromStorage
      : (entry.sourceConversationId??entry.conversationId) === conversation);
    if (!missing.length) return;
    const controller = new AbortController();
    receiptRead.current=controller;setCheckingReceipt(true);
    const current=()=>live.current===scope&&receiptRead.current===controller;
    try {
      const replies = await withRequestDeadline(controller, HISTORY_READ_TIMEOUT_MS, '提交结果暂时无法核对', signal =>
        Promise.allSettled(missing.map(async ([fingerprint,entry]) => {
          const {item:task} = await mistApiRequest(base + '/personal-agent/tasks/receipt/' + encodeURIComponent(entry.requestId), {signal,cache:'no-store'}) as {item:AgentTaskView};
          if (!task?.id || task.executor !== 'platform' || (entry.conversationId !== undefined && task.conversationId !== entry.conversationId))
            throw new Error('提交结果暂时无法核对');
          if (signal.aborted || !current() || pending.current.get(fingerprint)!==entry) return;
          pending.current.delete(fingerprint);
          savePendingSubmissions(scope,pending.current);
          setTasks(old=>{
            const existing=old.find(item=>item.id===task.id);
            return existing ? old.map(item=>mergeTaskUpdate(item,task))
              : [...old,task].sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
          });
          setSendFailures(old=>deleteFailureEntry(old,entry.sourceConversationId??entry.conversationId??'__default__'));
          setRecoveredSubmissions(old=>[...old,{...entry,fingerprint}]);
        })));
      if (!current() || automatic) return;
      const unresolved=replies.filter((_,index)=>{
        const [fingerprint,entry]=missing[index];
        return pending.current.get(fingerprint)===entry;
      });
      if(unresolved.length)setSendFailures(old=>setFailureEntry(old,conversation??'__default__',unresolved.every(reply=>reply.status==='rejected'&&reply.reason?.status===404)
        ?'暂未查到原提交回执':'提交结果暂时无法核对'));
    } catch {
      if (current()&&!automatic)setSendFailures(old=>setFailureEntry(old,conversation??'__default__','提交结果暂时无法核对'));
    } finally {
      if(current()){receiptRead.current=undefined;setCheckingReceipt(false);}
    }
  },[base,enabled,scope]);
  const load = React.useCallback(async () => {
    const run = ++version.current, bound = scope;
    historyRead.current?.abort();
    capabilityRead.current?.abort();
    moreRead.current?.abort();
    moreRead.current = undefined;
    setLoadingMore(false);
    setMoreError('');
    if (!base || !enabled) { setLoading(false); setCheckingAvailability(false); setAvailable(false); return; }
    const controller = new AbortController(), capabilityController = new AbortController();
    historyRead.current = controller;
    capabilityRead.current = capabilityController;
    const current = () => run === version.current && live.current === bound;
    setLoading(true);setCheckingAvailability(true);setError('');
    const capability = withRequestDeadline(capabilityController, HISTORY_READ_TIMEOUT_MS, '任务服务检查超时', signal =>
      mistApiRequest(base + '/agent-task-capabilities', { signal }) as Promise<{ platformAvailable: boolean }>
    ).then(caps => ({ caps }), error => ({ error }));
    try {
      const [mine, page] = await withRequestDeadline(controller, HISTORY_READ_TIMEOUT_MS, '对话读取超时', signal => Promise.all([
        mistApiRequest(base + '/agent-identities?scope=mine', { signal }) as Promise<{ items: AgentIdentityView[] }>,
        readCoworkHistory(base, signal),
      ]));
      if (run !== version.current || live.current !== bound) return;
      const own = mine.items.find(i => i.kind === 'personal') ?? null;
      personalIdentity.current = own?.id;
      const visible = page.items.filter(t => t.executor === 'platform' && (!own || t.identityId === own.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-THREAD_LIMIT);
      const restrictedIds = visible.filter(t => t.contentRestricted).map(t => t.id);
      if (restrictedIds.length) evictStreamed(restrictedIds);
      setTasks(old => {
        const previous = new Map(old.map(task => [task.id, task]));
        return visible.map(task => {
          const prior = previous.get(task.id);
          return prior ? mergeTaskUpdate(prior, task) : task;
        });
      });
      setMore(page.cursor);
      setLoading(false);
      setError('');

      await checkReceipts(true);
      const result = await capability;
      if (!current()) return;
      if ('error' in result) throw result.error;
      const nextAvailable = result.caps.platformAvailable === true && own?.state !== 'disabled';
      lastAvailability.current = {scope:bound, available:nextAvailable};
      setAvailable(nextAvailable);
    } catch (e) {
      // A failed read cannot establish that the task channel is unavailable, or replace a known conversation mode.
      if (current()) {
        if ([401,403,404].includes(Number((e as {status?:number})?.status))) {
          setTasks([]);setMore(undefined);personalIdentity.current=undefined;lastAvailability.current=null;
        }
        setAvailable(lastAvailability.current?.scope===bound?lastAvailability.current.available:false);
        setError(e instanceof Error ? e.message : '读取失败');
      }
    } finally {
      controller.abort();
      capabilityController.abort();
      if (historyRead.current === controller) historyRead.current = undefined;
      if (capabilityRead.current === capabilityController) capabilityRead.current = undefined;
      if (current()) { setLoading(false); setCheckingAvailability(false); }
    }
  }, [base, enabled, scope, checkReceipts]);
  React.useEffect(() => { restrictedReports.current = new Set(); setReportAccess(undefined); setTasks([]); setMore(undefined); setAvailable(false); setLoading(true);personalIdentity.current=undefined;lastAvailability.current=null; pending.current=readPendingSubmissions(scope); setRecoveredSubmissions([]); setCheckingReceipt(false); setControls({}); controlKeys.current.clear(); setSendingConversations(new Set()); setSendFailures(old => old.size ? new Map() : old); setStreamedResults({}); setStreamedStatuses({}); setSseState(null); void load(); return () => { version.current++; historyRead.current?.abort(); capabilityRead.current?.abort(); moreRead.current?.abort(); receiptRead.current?.abort(); receiptRead.current=undefined; for(const controller of sendRequests.current.values())controller.abort(); sendRequests.current.clear(); for(const controller of controlRequests.current.values())controller.abort(); controlRequests.current.clear(); }; }, [load,scope]);
  const openReportIds = React.useMemo(() => {
    if (!visibleConversationId) return '';
    const personal = cachedTasks.filter(task => !task.automationId);
    const reports = visibleConversationId.startsWith('legacy_')
      ? conversationsOf(personal.filter(task => !task.conversationId)).find(conversation => conversation.id === visibleConversationId)?.tasks ?? []
      : personal.filter(task => task.conversationId === visibleConversationId);
    return reports.map(task => task.id).join(',');
  }, [cachedTasks, visibleConversationId]);
  React.useEffect(() => {
    if (!base || !enabled || !openReportIds) return;
    const ids = openReportIds.split(',');
    let request: AbortController | undefined;
    const poll = async () => {
      if (request || document.visibilityState === 'hidden') return;
      const controller = new AbortController();
      request = controller;
      const current = () => request === controller && live.current === scope;
      const restricted = new Set(restrictedReports.current);
      const readable = new Set<string>();
      try {
        await withRequestDeadline(controller, TASK_READ_TIMEOUT_MS, '任务暂时无法核对', async signal => {
          for (let offset = 0; offset < ids.length; offset += TASK_ACCESS_BATCH_LIMIT) {
            signal.throwIfAborted();
            const batch = ids.slice(offset, offset + TASK_ACCESS_BATCH_LIMIT);
            const result = await mistApiRequest(base + '/personal-agent/task-access?taskIds=' + encodeURIComponent(batch.join(',')),
              { signal, cache: 'no-store' }) as { restrictedIds?: string[] };
            if (!Array.isArray(result.restrictedIds) || result.restrictedIds.some(id => !batch.includes(id))) continue;
            for (const id of batch) if (!result.restrictedIds.includes(id)) readable.add(id);
            for (const id of result.restrictedIds) restricted.add(id);
          }
        });
      } catch (error) {
        if ([401, 403, 404].includes(Number((error as {status?: number})?.status))) {
          for (const id of ids) restricted.add(id);
          readable.clear();
        }
      }
      if (!current()) return;
      const prior = restrictedReports.current;
      if (restricted.size !== prior.size) {
        restrictedReports.current = restricted;
        setReportAccess({ scope, restricted });
        setTasks(old => old.map(task => restricted.has(task.id) && !task.contentRestricted ? restrictReport(task) : task));
        evictStreamed(restricted);
      }
      // Reopen a restricted report only after a fresh full read under the new authority.
      const toRestore = currentTasks.current.filter(task => readable.has(task.id) && task.contentRestricted).slice(0, 4);
      if (toRestore.length) {
        const restoreController = new AbortController();
        request = restoreController;
        const isRestoreCurrent = () => request === restoreController && live.current === scope;
        const restored = await Promise.allSettled(toRestore.map(task => readCoworkTask(base, task.id, restoreController.signal)));
        if (!isRestoreCurrent()) return;
        const confirmed = new Map(restored.flatMap(reply => reply.status === 'fulfilled' && !reply.value.contentRestricted
          ? [[reply.value.id, reply.value] as const] : []));
        if (confirmed.size) {
          const remaining = new Set([...restrictedReports.current].filter(id => !confirmed.has(id)));
          restrictedReports.current = remaining;
          setTasks(old => old.map(item => {
            const next = confirmed.get(item.id);
            return next ? mergeTaskUpdate(item, next) : item;
          }));
          setReportAccess({ scope, restricted: remaining });
        }
      }
      request = undefined;
    };
    const wake = () => void poll();
    const timer = window.setInterval(wake, REPORT_ACCESS_INTERVAL_MS);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    wake();
    return () => {
      const previous = request;
      request = undefined;
      previous?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
  }, [base, enabled, openReportIds, scope]);
  const activeTasks = tasks.filter(t => COWORK_ACTIVE.includes(t.state));
  const pollingTasks = activeTasks.filter(t => COWORK_POLLING_STATES.includes(t.state));
  const foregroundId = pollingTasks.filter(t => !t.contentRestricted && visibleConversationId && t.conversationId === visibleConversationId).at(-1)?.id;
  const progressId = foregroundId ?? activeTasks.filter(t => visibleConversationId && t.conversationId === visibleConversationId).at(-1)?.id;
  const progressStale = !!progressId && staleTask?.scope === scope && staleTask.id === progressId;
  const backgroundIds = pollingTasks.filter(t => t.id !== foregroundId).map(t => t.id).join(',');
  const waitingTasks = activeTasks.filter(t => !COWORK_POLLING_STATES.includes(t.state));
  const waitingIds = waitingTasks.map(t => t.id).join(',');
  const nextWaitingWakeAt = waitingTasks.reduce<number | undefined>((earliest, task) => {
    for (const stamp of [task.resumeAt, task.nextCheckAt]) {
      if (!stamp) continue;
      const ms = Date.parse(stamp);
      if (Number.isFinite(ms) && (earliest === undefined || ms < earliest)) earliest = ms;
    }
    return earliest;
  }, undefined);
  const foregroundSseStatus: 'none' | 'connecting' | 'healthy' | 'degraded' | 'stopped' = !foregroundId
    ? 'none'
    : typeof fetch !== 'function'
      ? 'degraded'
      : sseState?.taskId === foregroundId
        ? sseState.status
        : 'connecting';
  React.useEffect(() => {
    if (!foregroundId || !base || !available || lastAvailability.current?.scope !== scope || typeof fetch !== 'function') {
      setSseState(old => (old ? null : old));
      return;
    }
    const controller = new AbortController();
    const taskId = foregroundId;
    const url = base + '/agent-tasks/' + encodeURIComponent(taskId) + '/stream';
    const markSse = (status: 'healthy' | 'degraded' | 'stopped') => {
      if (controller.signal.aborted || live.current !== scope) return;
      setSseState(old => (old?.taskId === taskId && old.status === status ? old : { taskId, status }));
    };
    const sleep = (ms: number) => new Promise<'timeout' | 'recovered' | 'aborted'>(resolve => {
      if (controller.signal.aborted) { resolve('aborted'); return; }
      let settled = false;
      const cleanup = () => {
        window.clearTimeout(timer);
        window.removeEventListener('online', onRecover);
        document.removeEventListener('visibilitychange', onVisible);
        controller.signal.removeEventListener('abort', onAbort);
      };
      const finish = (reason: 'timeout' | 'recovered' | 'aborted') => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(reason);
      };
      const timer = window.setTimeout(() => finish('timeout'), ms);
      const onRecover = () => finish('recovered');
      const onVisible = () => { if (document.visibilityState === 'visible') finish('recovered'); };
      const onAbort = () => finish('aborted');
      window.addEventListener('online', onRecover);
      document.addEventListener('visibilitychange', onVisible);
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    const waitForRecovery = () => new Promise<boolean>(resolve => {
      if (controller.signal.aborted) { resolve(false); return; }
      let settled = false;
      const cleanup = () => {
        window.removeEventListener('online', onRecover);
        document.removeEventListener('visibilitychange', onVisible);
        controller.signal.removeEventListener('abort', onAbort);
      };
      const finish = (shouldRetry: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(shouldRetry);
      };
      const onRecover = () => finish(true);
      const onVisible = () => { if (document.visibilityState === 'visible') finish(true); };
      const onAbort = () => finish(false);
      window.addEventListener('online', onRecover);
      document.addEventListener('visibilitychange', onVisible);
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    void (async () => {
      let streamDone = false;
      let totalAttempts = 0;
      while (!streamDone && !controller.signal.aborted && live.current === scope) {
        for (let attempt = 0; attempt < 4 && !streamDone && !controller.signal.aborted && live.current === scope; attempt++) {
          if (attempt > 0) {
            const wake = await sleep(Math.min(4000, 1000 * attempt));
            if (wake === 'recovered') attempt = 0;
          }
          if (controller.signal.aborted || live.current !== scope) return;
          const isReconnect = totalAttempts > 0;
          totalAttempts += 1;
          const attemptController = new AbortController();
          let activeCancelDeltaFrame: (() => void) | undefined;
          let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
          const cancelActiveReader = () => {
            const reader = activeReader;
            activeReader = undefined;
            void reader?.cancel?.().catch(() => {});
          };
          const onOuterAbort = () => {
            activeCancelDeltaFrame?.();
            attemptController.abort(controller.signal.reason);
            cancelActiveReader();
          };
          controller.signal.addEventListener('abort', onOuterAbort, { once: true });
          let idleTimer: number | undefined;
          const clearIdleTimer = () => {
            if (idleTimer !== undefined) {
              window.clearTimeout(idleTimer);
              idleTimer = undefined;
            }
          };
          const resetIdleTimer = () => {
            clearIdleTimer();
            idleTimer = window.setTimeout(() => {
              attemptController.abort(new Error('sse idle timeout'));
              cancelActiveReader();
            }, SSE_IDLE_TIMEOUT_MS);
          };
          const readChunkWithAbort = (reader: ReadableStreamDefaultReader<Uint8Array>) => new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
            if (attemptController.signal.aborted) { reject(attemptController.signal.reason ?? new Error('aborted')); return; }
            const onAbort = () => reject(attemptController.signal.reason ?? new Error('aborted'));
            attemptController.signal.addEventListener('abort', onAbort, { once: true });
            void reader.read().then(
              result => { attemptController.signal.removeEventListener('abort', onAbort); resolve(result); },
              err => { attemptController.signal.removeEventListener('abort', onAbort); reject(err); },
            );
          });
          try {
            resetIdleTimer();
            const res = await fetch(url, {
              signal: attemptController.signal,
              headers: { ...getAuthHeaders(), Accept: 'text/event-stream' },
              credentials: 'include',
            });
            if ([401, 403, 404].includes(res.status)) {
              void res.body?.cancel?.().catch(() => {});
              streamDone = true;
              evictStreamed([taskId]);
              markSse('stopped');
              if (res.status === 401 && !attemptController.signal.aborted && !controller.signal.aborted && live.current === scope) {
                const refresh = sessionRefreshRef.current;
                if (typeof refresh === 'function') void Promise.resolve(refresh()).catch(() => undefined);
              }
              return;
            }
            if (!res.ok || !res.body?.getReader || !res.headers?.get?.('content-type')?.includes('text/event-stream')) {
              void res.body?.cancel?.().catch(() => {});
              markSse('degraded');
              continue;
            }
            markSse('healthy');
            resetIdleTimer();
            // 重连收到响应头时不立即清空本地已显示流式文本；待收到重连首包 delta/reset 时原子替换，杜绝闪空且防止重复拼接。
            let replaceStreamedOnNextDelta = isReconnect;
            const reader = res.body.getReader();
            activeReader = reader;
            const decoder = new TextDecoder();
            let buf = '';
            const hasRaf = typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function';
            let pendingDelta = '';
            let deltaRafId: number | null = null;
            const cancelDeltaFrame = () => {
              if (deltaRafId !== null && hasRaf) cancelAnimationFrame(deltaRafId);
              deltaRafId = null;
              pendingDelta = '';
            };
            activeCancelDeltaFrame = cancelDeltaFrame;
            const flushDelta = () => {
              if (!pendingDelta) return;
              const chunk = pendingDelta;
              pendingDelta = '';
              if (controller.signal.aborted || live.current !== scope || streamDone || isRestrictedTask(taskId)) return;
              const replace = replaceStreamedOnNextDelta;
              replaceStreamedOnNextDelta = false;
              setStreamedStatuses(old => { if (!(taskId in old)) return old; const next = { ...old }; delete next[taskId]; return next; });
              setStreamedResults(old => ({ ...old, [taskId]: replace ? chunk : (old[taskId] ?? '') + chunk }));
            };
            const onDeltaFrame = () => {
              deltaRafId = null;
              if (controller.signal.aborted || live.current !== scope || streamDone) {
                pendingDelta = '';
                return;
              }
              if (pendingDelta) {
                flushDelta();
                deltaRafId = requestAnimationFrame(onDeltaFrame);
              }
            };
            const enqueueDelta = (chunk: string) => {
              pendingDelta += chunk;
              if (!hasRaf) {
                flushDelta();
                return;
              }
              if (deltaRafId === null) {
                flushDelta();
                deltaRafId = requestAnimationFrame(onDeltaFrame);
              }
            };
            const processBlock = (block: string) => {
              let eventName = 'message';
              const dataLines: string[] = [];
              for (const rawLine of block.split('\n')) {
                const line = rawLine.replace(/\r$/, '');
                if (line.startsWith('event:')) eventName = line.slice(6).trim();
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
              }
              if (!dataLines.length) return;
              let parsed: any;
              try { parsed = JSON.parse(dataLines.join('\n')); } catch { return; }
              if (controller.signal.aborted || live.current !== scope) return;
              if (eventName === 'delta' && typeof parsed?.chunk === 'string' && parsed.chunk) {
                if (isRestrictedTask(taskId)) {
                  cancelDeltaFrame();
                  evictStreamed([taskId]);
                  return;
                }
                enqueueDelta(parsed.chunk);
              } else if (eventName === 'status' && typeof parsed?.label === 'string' && parsed.label.trim()) {
                if (isRestrictedTask(taskId)) {
                  evictStreamed([taskId]);
                  return;
                }
                if (pendingDelta) flushDelta();
                setStreamedStatuses(old => ({ ...old, [taskId]: parsed.label.trim() }));
              } else if (eventName === 'reset') {
                replaceStreamedOnNextDelta = false;
                cancelDeltaFrame();
                setStreamedResults(old => {
                  if (!(taskId in old)) return old;
                  const next = { ...old };
                  delete next[taskId];
                  return next;
                });
              } else if (eventName === 'done') {
                if (pendingDelta) flushDelta();
                streamDone = true;
                clearIdleTimer();
                cancelDeltaFrame();
                setStreamedStatuses(old => { if (!(taskId in old)) return old; const next = { ...old }; delete next[taskId]; return next; });
                const applyDoneTask = (next: AgentTaskView) => {
                  if (!controller.signal.aborted && live.current === scope) {
                    setTasks(old => old.map(t => mergeTaskUpdate(t, next)));
                    setStaleTask(old => (old?.scope === scope && old.id === taskId ? undefined : old));
                    if (next.result || next.contentRestricted || next.state === 'queued' || !COWORK_ACTIVE.includes(next.state) || next.state === 'waiting_human') {
                      evictStreamed([taskId]);
                    }
                    emitTaskUpdate();
                    if (COWORK_POLLING_STATES.includes(next.state)) markSse('degraded');
                  }
                };
                const inlineItem = parsed?.item && typeof parsed.item === 'object' && parsed.item.id === taskId && typeof parsed.item.state === 'string'
                  ? (parsed.item as AgentTaskView)
                  : undefined;
                if (inlineItem) {
                  applyDoneTask(inlineItem);
                  // 任务仍在 queued/running 时（如可重试瞬时故障），仅退出本轮流读取，允许外层退避重建 SSE 以继续接收重试流。
                  if (COWORK_POLLING_STATES.includes(inlineItem.state)) {
                    keepReconnectingAfterDone = true;
                  }
                } else {
                  void readCoworkTask(base, taskId, controller.signal)
                    .then(applyDoneTask)
                    .catch(() => { markSse('degraded'); });
                }
              }
            };
            let keepReconnectingAfterDone = false;
            let receivedValidFrame = false;
            try {
              while (!streamDone) {
                const { done, value } = await readChunkWithAbort(reader);
                if (value?.byteLength) {
                  resetIdleTimer();
                  receivedValidFrame = true;
                }
                if (value) buf += decoder.decode(value, { stream: !done }).replace(/\r\n/g, '\n');
                let idx = buf.indexOf('\n\n');
                while (idx >= 0) {
                  processBlock(buf.slice(0, idx));
                  buf = buf.slice(idx + 2);
                  idx = buf.indexOf('\n\n');
                }
                if (buf.length > 1024 * 1024) {
                  throw new Error('cowork sse buffer limit exceeded');
                }
                if (done) {
                  if (buf.trim()) processBlock(buf);
                  break;
                }
              }
            } finally {
              if (!streamDone && pendingDelta) flushDelta();
              cancelDeltaFrame();
            }
            if (keepReconnectingAfterDone) streamDone = false;
            // 连接曾稳定收到有效事件帧或服务端主动切换重试流时重置连续失败计数，避免长任务经历 4 次正常切流后永久失活。
            if (!streamDone && (receivedValidFrame || keepReconnectingAfterDone)) {
              attempt = 0;
            }
            if (!streamDone) markSse('degraded');
          } catch {
            /* 流连接中断或 45s 无任何字节看门狗触发时静默退避重连，同时由下方 >=3s 轮询兜底 */
            if (!streamDone) markSse('degraded');
          } finally {
            activeCancelDeltaFrame?.();
            activeCancelDeltaFrame = undefined;
            clearIdleTimer();
            cancelActiveReader();
            controller.signal.removeEventListener('abort', onOuterAbort);
          }
        }
        if (streamDone || controller.signal.aborted || live.current !== scope) break;
        markSse('degraded');
        const shouldRetry = await waitForRecovery();
        if (!shouldRetry) break;
      }
    })();
    return () => {
      controller.abort();
      setSseState(old => (old?.taskId === taskId ? null : old));
      setStreamedResults(old => {
        if (!(taskId in old)) return old;
        const next = { ...old };
        delete next[taskId];
        return next;
      });
      setStreamedStatuses(old => {
        if (!(taskId in old)) return old;
        const next = { ...old };
        delete next[taskId];
        return next;
      });
    };
  }, [foregroundId, base, available, scope, emitTaskUpdate, evictStreamed, isRestrictedTask]);
  // 前台 queued/running 兜底轮询：SSE 健康连接期间暂停，仅在断流/重连/不支持 SSE 或握手超时时以 >= 3000ms 兜底。
  React.useEffect(() => {
    if (!foregroundId || foregroundSseStatus === 'healthy' || foregroundSseStatus === 'stopped' || !base || !available) return;
    const controller = new AbortController();
    const taskId = foregroundId;
    let inFlight = false;
    let retry: { delay: number; at: number } | undefined;
    const poll = () => {
      if (controller.signal.aborted || live.current !== scope || document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (inFlight || now < (retry?.at ?? 0)) return;
      inFlight = true;
      void readCoworkTask(base, taskId, controller.signal)
        .then(next => {
          if (controller.signal.aborted || live.current !== scope) return;
          retry = undefined;
          setTasks(old => old.map(task => mergeTaskUpdate(task, next)));
          if (next.result || next.contentRestricted || next.state === 'queued' || !COWORK_ACTIVE.includes(next.state) || next.state === 'waiting_human') evictStreamed([next.id]);
          if (progressId === taskId) setStaleTask(old => old?.scope === scope && old.id === taskId ? undefined : old);
        })
        .catch(() => {
          if (controller.signal.aborted || live.current !== scope) return;
          const delay = retry ? Math.min(TASK_RETRY_MAX_MS, retry.delay * 2) : TASK_RETRY_INTERVAL_MS;
          retry = { delay, at: Date.now() + delay };
          if (progressId === taskId) setStaleTask(old => old?.scope === scope && old.id === taskId ? old : { scope, id: taskId });
        })
        .finally(() => { inFlight = false; });
    };
    const refreshVisible = () => { if (foregroundSseStatus === 'degraded') void poll(); };
    const timer = window.setInterval(() => void poll(), FOREGROUND_FALLBACK_POLL_MS);
    document.addEventListener('visibilitychange', refreshVisible);
    if (foregroundSseStatus === 'degraded') void poll();
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [foregroundId, foregroundSseStatus, progressId, base, available, scope]);
  // 后台 queued/running 任务按 3000ms 跟进；waiting_* 不进入高频逐任务轮询。
  React.useEffect(() => {
    if (!backgroundIds || !base || !available) return;
    const controller = new AbortController();
    const background = backgroundIds.split(',');
    const inFlight = new Set<string>();
    const retry = new Map<string, { delay: number; at: number }>();
    const poll = () => {
      if (controller.signal.aborted || live.current !== scope || document.visibilityState === 'hidden') return;
      const now = Date.now();
      for (const id of background) {
        if (inFlight.has(id) || now < (retry.get(id)?.at ?? 0)) continue;
        inFlight.add(id);
        void readCoworkTask(base, id, controller.signal)
          .then(next => {
            if (controller.signal.aborted || live.current !== scope) return;
            retry.delete(id);
            if (next.contentRestricted) evictStreamed([next.id]);
            setTasks(old => old.map(task => mergeTaskUpdate(task, next)));
            if (progressId === id) setStaleTask(old => old?.scope === scope && old.id === id ? undefined : old);
          })
          .catch(() => {
            if (controller.signal.aborted || live.current !== scope) return;
            const previous = retry.get(id);
            const delay = previous ? Math.min(TASK_RETRY_MAX_MS, previous.delay * 2) : TASK_RETRY_INTERVAL_MS;
            retry.set(id, { delay, at: Date.now() + delay });
            if (progressId === id) setStaleTask(old => old?.scope === scope && old.id === id ? old : { scope, id });
          })
          .finally(() => inFlight.delete(id));
      }
    };
    const refreshVisible = () => void poll();
    const timer = window.setInterval(() => void poll(), BACKGROUND_POLL_MS);
    document.addEventListener('visibilitychange', refreshVisible);
    void poll();
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [backgroundIds, progressId, base, available, scope]);
  // waiting_time / waiting_condition / waiting_human 移出高频 3s 逐任务轮询，改为 15s 低频兜底 + 到点一次性唤醒 + 事件/聚焦驱动刷新。
  React.useEffect(() => {
    if (!waitingIds || !base || !available) return;
    const controller = new AbortController();
    const ids = waitingIds.split(',');
    const inFlight = new Set<string>();
    const refreshWaiting = () => {
      if (controller.signal.aborted || live.current !== scope || document.visibilityState === 'hidden') return;
      for (const id of ids) {
        if (inFlight.has(id)) continue;
        inFlight.add(id);
        void readCoworkTask(base, id, controller.signal)
          .then(next => {
            if (controller.signal.aborted || live.current !== scope) return;
            setTasks(old => old.map(task => mergeTaskUpdate(task, next)));
            if (next.contentRestricted) evictStreamed([next.id]);
            if (progressId === id) setStaleTask(old => old?.scope === scope && old.id === id ? undefined : old);
          })
          .catch(() => { /* waiting_* 刷新失败保持静默，等待下次事件或低频兜底 */ })
          .finally(() => inFlight.delete(id));
      }
    };
    const onExternalUpdate = () => { if (!localDispatching.current) refreshWaiting(); };
    const onVisibleWake = () => { if (document.visibilityState !== 'hidden') refreshWaiting(); };
    const timer = window.setInterval(refreshWaiting, WAITING_POLL_INTERVAL_MS);
    let scheduledTimer: number | undefined;
    if (nextWaitingWakeAt !== undefined) {
      const remaining = nextWaitingWakeAt - Date.now();
      if (remaining > 0 && remaining < WAITING_POLL_INTERVAL_MS) {
        scheduledTimer = window.setTimeout(refreshWaiting, Math.max(WAITING_WAKE_MIN_MS, remaining));
      }
    }
    window.addEventListener('bambook:agent-task-update', onExternalUpdate);
    window.addEventListener('focus', onVisibleWake);
    document.addEventListener('visibilitychange', onVisibleWake);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      if (scheduledTimer !== undefined) window.clearTimeout(scheduledTimer);
      window.removeEventListener('bambook:agent-task-update', onExternalUpdate);
      window.removeEventListener('focus', onVisibleWake);
      document.removeEventListener('visibilitychange', onVisibleWake);
    };
  }, [waitingIds, nextWaitingWakeAt, progressId, base, available, scope]);
  const send = async (text: string, history: AgentTaskView[] = [], conversationId?: string, intentRefs:AgentTaskIntentRef[]=[], files:File[]=[], attachmentRefs:ReadonlyArray<TaskAttachmentRef>=[]): Promise<AgentTaskView | null> => {
    const message = text.trim();
    const slotKey = visibleConversationId || conversationId || '__default__';
    if (!message || sendRequests.current.has(slotKey) || receiptRead.current || !base || loading || checkingAvailability || error || !available) return null;
    const bound = scope, controller = new AbortController();
    sendRequests.current.set(slotKey, controller);
    const isCurrent = () => live.current === bound && sendRequests.current.get(slotKey) === controller;
    setSendingConversations(old => { if (old.has(slotKey)) return old; const next = new Set(old); next.add(slotKey); return next; });
    setSendFailures(old => deleteFailureEntry(old, slotKey));
    setRecoveredSubmissions(old=>old.filter(entry=>(entry.sourceConversationId??entry.conversationId)!==(visibleConversationId??conversationId)));
    let firstAttempt: string | undefined, attemptedFingerprint: string | undefined;
    try {
      const refs = normalizeAgentTaskIntentRefs(intentRefs);
      const fingerprint = await submissionFingerprint(visibleConversationId??conversationId,message,refs,attachmentRefs,files);
      if (!isCurrent()) return null;
      attemptedFingerprint=fingerprint;

      // A receipt can be lost after commit. A refreshed thread must not change the original POST.
      let saved = pending.current.get(fingerprint);
      if (!saved) {
        const draftKey = submissionDraftKey(message,refs);
        if ([...pending.current.values()].some(entry=>entry.recoveredFromStorage && entry.hasAttachments
          && (entry.sourceConversationId??entry.conversationId)===(visibleConversationId??conversationId) && entry.draftKey===draftKey))
          throw new Error('请恢复原附件后重试，或先核对提交结果');
        if (message.length > TASK_INSTRUCTION_LIMIT) throw new Error('问题超过 4000 字，请缩短后重试');
        const historyTaskIds = conversationId ? [...new Set(history
          .filter(task=>task.conversationId===conversationId&&task.executor==='platform'&&(task.state==='succeeded'?Boolean(task.result):Boolean(task.result||task.checkpoint||task.questions?.length||['running','queued','waiting_human','waiting_time','waiting_condition','paused','failed','cancelled'].includes(task.state))))
          .map(task=>task.id))].slice(-TASK_HISTORY_TURNS) : [];
        saved = { requestId: crypto.randomUUID(), instructions: message, historyTaskIds, locale: interfaceLocale(),
          conversationId, sourceConversationId:visibleConversationId??conversationId, draftKey, hasAttachments:!!(files.length||attachmentRefs.length) };
        pending.current.set(fingerprint, saved);
        savePendingSubmissions(bound,pending.current);
        firstAttempt = fingerprint;
      }
      const {requestId,instructions,locale,historyTaskIds} = saved;
      const target = saved.conversationId;
      const body = { requestId,instructions,locale,name: textPrefix(splitRequest(message) || message,60), ...(target ? { conversationId:target } : {}),
        ...(historyTaskIds !== undefined ? { historyTaskIds } : {}), ...(refs.length ? { intentRefs: refs } : {}), ...(attachmentRefs.length ? { attachmentRefs } : {}) };
      let submission: RequestInit = { method: 'POST', body: JSON.stringify(body) };
      if (files.length) {
        const form = new FormData();
        form.append('task', JSON.stringify(body));
        for (const file of files) form.append('attachments',file);
        submission = { method: 'POST', body: form };
      }
      const uploadSeconds = Math.ceil(files.reduce((bytes,file) => bytes + file.size, 0) / UPLOAD_BYTES_PER_SECOND);
      const result = await withRequestDeadline(controller, TASK_SEND_TIMEOUT_MS + uploadSeconds * 1000, '提交结果待核对', signal =>
        mistApiRequest(base + '/personal-agent/tasks', { ...submission, signal }) as Promise<{item: AgentTaskView}>);
      if (!isCurrent()) return null;
      if (!result.item?.id || (target !== undefined && result.item.conversationId && result.item.conversationId !== target))
        throw new Error('提交结果待核对');

      pending.current.delete(fingerprint);
      savePendingSubmissions(bound,pending.current);
      const item = target && !result.item.conversationId ? { ...result.item, conversationId:target } : result.item;
      setTasks(old => old.some(task => task.id === item.id)
        ? old.map(task => mergeTaskUpdate(task,item))
        : [...old,item]);
      emitTaskUpdate();
      return item;
    } catch (e) {
      if (isCurrent()) {
        const status = (e as {status?:number})?.status;
        // An explicit first-request rejection is different from a lost receipt or an uncertain retry.
        if (firstAttempt && status && status >= 400 && status < 500 && ![408,409].includes(status)) {
          pending.current.delete(firstAttempt);
          savePendingSubmissions(bound,pending.current);
        }
        const uncertain=!!attemptedFingerprint&&pending.current.has(attemptedFingerprint)&&(!status||status===408||status>=500);
        const message=uncertain?'提交结果待核对':e instanceof Error?e.message:'未能交给小竹';
        setSendFailures(old => setFailureEntry(old, slotKey, message));
      }
      return null;
    } finally {
      if (isCurrent()) {
        sendRequests.current.delete(slotKey);
        setSendingConversations(old => {
          if (!old.has(slotKey)) return old;
          const next = new Set(old);
          next.delete(slotKey);
          return next;
        });
      }
    }
  };
  const applyTaskUpdate = (item?: AgentTaskView) => {
    if (!item || live.current !== scope) return;
    if (item.contentRestricted) evictStreamed([item.id]);
    setTasks(old => old.map(task => mergeTaskUpdate(task, item)));
  };
  const refreshTask = async (taskId: string, signal?: AbortSignal) => {
    const bound = scope;
    const effectiveSignal = signal ?? new AbortController().signal;
    const item = await readCoworkTask(base, taskId, effectiveSignal);
    if (effectiveSignal.aborted || live.current !== bound) return;
    setStaleTask(old => old?.scope === bound && old.id === taskId ? undefined : old);
    applyTaskUpdate(item);
    return item;
  };
  const loadMore = async () => {
    if (!more || !base || !enabled || loading || moreRead.current) return;
    const cursor = more, run = version.current, bound = scope, controller = new AbortController();
    const isCurrent = () => moreRead.current === controller && run === version.current && live.current === bound;
    moreRead.current = controller;
    setLoadingMore(true);
    setMoreError('');
    try {
      const page = await withRequestDeadline(controller, HISTORY_READ_TIMEOUT_MS, '对话读取超时', signal =>
        mistApiRequest(base + '/agent-tasks?cursor=' + encodeURIComponent(cursor), { signal }) as Promise<AgentTaskPage>);
      if (!isCurrent()) return;
      const own = personalIdentity.current;
      setTasks(old => {
        const seen = new Set(old.map(t => t.id));
        const older = page.items.filter(t => t.executor === 'platform' && (!own || t.identityId === own) && !seen.has(t.id));
        return [...older, ...old].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      });
      setMore(page.nextCursor ?? undefined);
    } catch (e) {
      if (isCurrent()) setMoreError(e instanceof Error ? e.message : '读取失败');
    } finally {
      if (isCurrent()) {
        moreRead.current = undefined;
        setLoadingMore(false);
      }
    }
  };
  const controlTask = async (task:AgentTaskView, action:'answer'|'cancel'|'resume', details:Record<string,string>, confirmed:(item:AgentTaskView)=>boolean): Promise<boolean> => {
    if (!base || !enabled || controlRequests.current.has(task.id)) return false;
    let controller = new AbortController();
    const isCurrent = () => live.current===scope && controlRequests.current.get(task.id)===controller;
    controlRequests.current.set(task.id,controller);
    setControls(old=>({...old,[task.id]:{busy:true}}));

    const body = {version:task.version,...details};
    const key = JSON.stringify([action,body]);
    const existing = controlKeys.current.get(task.id);
    const requestId = existing?.key===key ? existing.requestId : crypto.randomUUID();
    controlKeys.current.set(task.id,{key,requestId});
    const failure = action==='cancel'?'停止结果未确认，可重试':action==='resume'?'恢复结果未确认，可重试':'回答未确认，可重试';
    let error = '';
    let succeeded = false;
    const accept = (item:AgentTaskView) => {
      if (!isCurrent()) return;
      succeeded = true;
      applyTaskUpdate(item);
      controlKeys.current.delete(task.id);
      emitTaskUpdate();
    };

    try {
      const result = await withRequestDeadline(controller,HISTORY_READ_TIMEOUT_MS,failure,signal =>
        mistApiRequest(base+'/agent-tasks/'+encodeURIComponent(task.id)+'/'+action,{
          method:'POST',body:JSON.stringify({requestId,...body}),signal,
        }) as Promise<{item:AgentTaskView}>);
      if (result.item?.id!==task.id) throw new Error(failure);
      accept(result.item);
    } catch (problem) {
      if (!isCurrent()) return false;
      error = (problem as {status?:number})?.status===0 ? failure
        : problem instanceof Error ? problem.message : failure;
      // A timeout has already aborted the write signal. The read has its own deadline.
      controller = new AbortController();
      controlRequests.current.set(task.id,controller);
      try {
        const latest = await readCoworkTask(base,task.id,controller.signal);
        if (!isCurrent()) return false;
        applyTaskUpdate(latest);
        if (confirmed(latest)) {
          succeeded = true;
          controlKeys.current.delete(task.id);
          error = '';
          emitTaskUpdate();
        }
      } catch { /* The original operation remains available for an exact retry. */ }
    } finally {
      if (isCurrent()) {
        controlRequests.current.delete(task.id);
        setControls(old=>({...old,[task.id]:{busy:false,error}}));
      }
    }
    return succeeded;
  };
  const answer = (task:AgentTaskView,questionId:string,text:string) => {
    const answer = text.trim();
    return controlTask(task,'answer',{questionId,answer},item =>
      !!item.questions?.some(question=>question.id===questionId&&question.answeredAt&&question.answer===answer));
  };
  const cancel = (task:AgentTaskView) => controlTask(task,'cancel',{},item=>
    !COWORK_ACTIVE.includes(item.state)&&item.state!=='paused'&&item.state!=='budget_exhausted');
  const resume = (task:AgentTaskView) => controlTask(task,'resume',{},item=>
    item.state!=='paused');
  const hasPendingSubmission = [...pending.current.values()].some(entry=>(entry.sourceConversationId??entry.conversationId)===visibleConversationId);
  const tasksWithStream = React.useMemo(
    () => tasks.map(t => {
      if (t.contentRestricted) return t;
      const streamingResult = !t.result && streamedResults[t.id] ? streamedResults[t.id] : undefined;
      const streamingStatus = !t.result && !streamingResult && streamedStatuses[t.id] ? streamedStatuses[t.id] : undefined;
      return streamingResult || streamingStatus
        ? { ...t, ...(streamingResult ? { streamingResult } : {}), ...(streamingStatus ? { streamingStatus } : {}) }
        : t;
    }),
    [tasks, streamedResults, streamedStatuses],
  );
  return { available, tasks: tasksWithStream.filter(t => !t.automationId), all: tasksWithStream, loading, checkingAvailability, error, sendError, clearSendError, checkingReceipt, checkSubmission:()=>checkReceipts(false,visibleConversationId), controls, hasPendingSubmission, recoveredSubmissions, progressStale, busy, send, refreshTask, answer, cancel, resume, reload: load, loadMore, loadingMore, moreError, hasMore: !!more, applyTaskUpdate, track: (task: AgentTaskView) => {
    if (task.contentRestricted) evictStreamed([task.id]);
    setTasks(old => old.some(item=>item.id===task.id)
      ? old.map(item=>mergeTaskUpdate(item,task))
      : [...old,task]);
  } };
}
