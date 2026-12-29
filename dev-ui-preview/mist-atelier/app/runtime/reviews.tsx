import { uiText, ui, interfaceLocale } from '../../../../services/interfaceLanguage';
/** 审批队列：跨公司读取服务端派生的审批事项（仅提交快照），决定按原请求编号幂等保存并可核对。
 *  顶栏按钮和“审批与放行”页面共用同一份队列与恢复记录，避免两处各自轮询、各自决定。 */
import React from 'react';
import { ClipboardCheck } from 'lucide-react';
import { getAuthHeaders } from '../../../../services/authHeaders';
import type { MistReviewEscalation, MistReviewQueueRole, MistReviewTask } from '../../../../server/src/shared/mistReview';
import { IconButton, MAX_SVG_BYTES, sanitizeSvgToDataUrl, useToast } from '../../../../components/mist';
import { useMistSession } from './auth';
import { requestMistAuthRecheck } from './authRecheck';
import { useMistWorkspace } from './workspace';
import { downloadGeneratedBlob } from './exportRequests';
import { useNav } from '../nav';

export type MistReview = MistReviewTask & { signatureRequired?: boolean; workspaceId: string; workspaceName: string; revision: number; canDecide: boolean; queueRole?: MistReviewQueueRole; escalation?: MistReviewEscalation; canEscalate?: boolean; files?: Array<{ id: string; name: string; size: number }>; signatureFileId?: string; signatureFileIds?: string[]; /** 本公司投影补齐的本人提交记录，始终只读。 */ local?: boolean };
function reviewFilePath(row: MistReview, fileId: string): string {
  const base = row.local ? '/api/mist/workspaces/' + encodeURIComponent(row.workspaceId) : '/api/mist/reviews/' + encodeURIComponent(row.workspaceId) + '/' + encodeURIComponent(row.id);
  return base + '/files/' + encodeURIComponent(fileId);
}
/** 读取这次决定归档的签字（经 DOM 白名单清洗后以不透明 data URL 显示，严禁创建同源 SVG blob URL）。 */
export async function reviewSignatureImage(row: MistReview, signal?: AbortSignal, fileId?: string): Promise<string | null> {
  const targetId = fileId ?? row.signatureFileId;
  if (!targetId || signal?.aborted) return null;
  let bytes: ArrayBuffer | null;
  try {
    bytes = await withReviewTimeout(signal, '审批签字读取超时，请重试', async abortSignal => {
      const response = await fetch(reviewFilePath(row, targetId), { headers: getAuthHeaders(), credentials: 'include', signal: abortSignal });
      if (response.status === 401 && !abortSignal.aborted) requestMistAuthRecheck();
      if (!response.ok) return null;
      return await response.arrayBuffer();
    });
  } catch (err) {
    if (signal?.aborted) return null;
    throw err;
  }
  if (!bytes || signal?.aborted) return null;
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_SVG_BYTES) return null;
  const raw = new TextDecoder('utf-8').decode(bytes);
  const sanitized = sanitizeSvgToDataUrl(raw);
  if (signal?.aborted || !sanitized.ok) return null;
  return sanitized.dataUrl;
}
/** 批量读取单级或多级审批的全部已归档手写签字图片（按审批顺序）。 */
export async function reviewSignatureImages(row: MistReview, signal?: AbortSignal): Promise<Array<{ fileId: string; url: string }>> {
  const ids = row.signatureFileIds?.length ? row.signatureFileIds : (row.signatureFileId ? [row.signatureFileId] : []);
  if (!ids.length) return [];
  const urls: Array<{ fileId: string; url: string }> = [];
  const revokeIfBlob = (url: string) => { if (url.startsWith('blob:')) URL.revokeObjectURL(url); };
  const revokeAll = () => { while (urls.length) revokeIfBlob(urls.pop()!.url); };
  try {
    for (const id of ids) {
      if (signal?.aborted) break;
      const url = await reviewSignatureImage(row, signal, id);
      if (signal?.aborted) {
        if (url) revokeIfBlob(url);
        break;
      }
      if (url) urls.push({ fileId: id, url });
    }
  } catch (err) {
    revokeAll();
    throw err;
  }
  if (signal?.aborted) {
    revokeAll();
    return [];
  }
  return urls;
}
/** signature 随恢复记录保存：网络中断后按同一请求重发时，服务端幂等摘要须与原请求一致。 */
export type MistReviewIntent = { workspaceId: string; reviewId: string; requestId: string; expectedRevision: number; action?: 'decide' | 'escalate'; decision?: 'approved' | 'rejected'; note: string; signature?: { svg: string } };
export type MistReviewQueue = {
  rows: MistReview[]; loaded: boolean; readError: string; error: string; busy: boolean; intent: MistReviewIntent | null;
  refresh: () => Promise<void>; clearError: () => void;
  /** 保存一次审批决定；成功返回 true。失败时保留恢复记录（网络/服务端异常）或给出明确原因（4xx）。 */
  decide: (row: MistReview, decision: 'approved' | 'rejected', note: string, signature?: { svg: string }) => Promise<boolean>;
  /** 第一顺位直管上属主动提级上报给更高层审批人。 */
  escalate: (row: MistReview, reason: string) => Promise<boolean>;
  recover: () => Promise<void>; download: (row: MistReview, file: { id: string; name: string }) => Promise<void>;
};

const REVIEW_REQUEST_TIMEOUT_MS = 30_000;

export async function withReviewTimeout<T>(callerSignal: AbortSignal | undefined, timeoutMessage: string, operation: (signal: AbortSignal) => Promise<T>, timeoutMs = REVIEW_REQUEST_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort(Object.assign(new Error(timeoutMessage), { status: 0, code: 'TIMEOUT' }));
  }, timeoutMs);
  let onAbort = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    if (controller.signal.aborted) {
      reject(controller.signal.reason);
      return;
    }
    onAbort = () => reject(controller.signal.reason);
    controller.signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([operation(controller.signal), interrupted]);
  } catch (failure) {
    if (timedOut) throw Object.assign(new Error(timeoutMessage), { status: 0, code: 'TIMEOUT' });
    throw failure;
  } finally {
    window.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
    controller.signal.removeEventListener('abort', onAbort);
  }
}

async function call(path: string, body?: unknown, signal?: AbortSignal) {
  return withReviewTimeout(signal, '审批记录读取失败', async abortSignal => {
    const response = await fetch('/api/mist/reviews' + path, { method: body ? 'POST' : 'GET', headers: { ...getAuthHeaders(), 'X-Bambook-Locale': interfaceLocale() }, credentials: 'include', signal: abortSignal, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error(data?.error?.message || '审批记录读取失败'), { status: response.status, code: data?.error?.code });
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Object.assign(new Error('审批服务返回格式异常，请稍后重试'), { status: response.status, code: 'INVALID_RESPONSE' });
    return data;
  });
}

const REVIEW_POLL_INTERVAL_MS = 30_000;
const REVIEW_WAKE_COOLDOWN_MS = 10_000;
const REVIEW_AUTH_RECHECK_COOLDOWN_MS = 5_000;
const ReviewContext = React.createContext<MistReviewQueue | null>(null);
export function useMistReviews(): MistReviewQueue {
  const value = React.useContext(ReviewContext);
  if (!value) throw new Error('useMistReviews 需要在 MistReviewProvider 内使用');
  return value;
}

/** 页面级只读入口（例如工作台）：不在 Provider 内时返回 null，而不是报错。 */
export function useOptionalMistReviews(): MistReviewQueue | null { return React.useContext(ReviewContext); }

export function MistReviewProvider({ children }: { children: React.ReactNode }) {
  const session = useMistSession(), workspace = useMistWorkspace(), toast = useToast(), identity = session.sessionKey;
  const sessionRefresh = React.useRef(session.refresh); sessionRefresh.current = session.refresh;
  const authRecheckInFlight = React.useRef<Promise<void> | null>(null);
  const lastAuthRecheckAt = React.useRef(0);
  const ref = React.useRef(identity); ref.current = identity;
  const currentWorkspace = React.useRef(workspace); currentWorkspace.current = workspace;
  const [rows, setRows] = React.useState<MistReview[]>([]), [loaded, setLoaded] = React.useState(false), [error, setError] = React.useState(''), [busy, setBusy] = React.useState(false), [intent, setIntent] = React.useState<MistReviewIntent | null>(null);
  const intentRef = React.useRef<MistReviewIntent | null>(null);
  const refreshAbortRef = React.useRef<AbortController | null>(null);
  const [readError, setReadError] = React.useState('');
  const userId = session.user?.id ?? '', companyId = session.user?.companyId ?? '';
  const reviewsEnabled = session.status === 'authenticated' && !!session.user && !session.user.mustChangePassword && session.user.platformRole !== 'platform_admin' && !session.user.platformCompany;
  const locked = React.useRef(false), requestCounter = React.useRef(0), key = userId ? 'bambook.mist.review-pending:' + userId + (companyId ? ':' + companyId : '') : '';
  const seenRevision = React.useRef(''), syncedRevision = React.useRef(''), syncingWorkspaceId = React.useRef<string | null>(null), lastRefreshedAt = React.useRef(0);
  const recheckSessionOnUnauthorized = React.useCallback((failure: unknown) => {
    const status = (failure as { status?: unknown })?.status;
    if (status !== 401 || identity !== ref.current || !reviewsEnabled) return;
    const refreshFn = sessionRefresh.current;
    if (typeof refreshFn !== 'function') return;
    if (authRecheckInFlight.current) return;
    const now = Date.now();
    if (lastAuthRecheckAt.current > 0 && now - lastAuthRecheckAt.current < REVIEW_AUTH_RECHECK_COOLDOWN_MS) return;
    lastAuthRecheckAt.current = now;
    let pendingCheck: Promise<void>;
    try {
      pendingCheck = Promise.resolve(refreshFn()).then(() => undefined, () => undefined);
    } catch {
      return;
    }
    authRecheckInFlight.current = pendingCheck;
    void pendingCheck.finally(() => {
      if (authRecheckInFlight.current === pendingCheck) authRecheckInFlight.current = null;
    });
  }, [identity, reviewsEnabled]);
  const refresh = React.useCallback(async () => {
    if (!reviewsEnabled) return; const sequence = ++requestCounter.current;
    refreshAbortRef.current?.abort();
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    try {
      const data = await call('', undefined, controller.signal);
      if (!Array.isArray(data?.reviews)) throw new Error('审批记录读取失败');
      if (identity === ref.current && sequence === requestCounter.current && !controller.signal.aborted) {
        lastRefreshedAt.current = Date.now();
        setRows(data.reviews);
        setLoaded(true);
        setReadError('');
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      if (identity === ref.current && sequence === requestCounter.current) {
        recheckSessionOnUnauthorized(e);
        setReadError(e instanceof Error ? e.message : '无法读取审批');
      }
    } finally {
      if (refreshAbortRef.current === controller) refreshAbortRef.current = null;
    }
  }, [identity, reviewsEnabled, recheckSessionOnUnauthorized]);
  React.useEffect(() => {
    ref.current = identity; intentRef.current = null; refreshAbortRef.current?.abort(); refreshAbortRef.current = null; setRows([]); setLoaded(false); setReadError(''); setIntent(null); setError(''); locked.current = false; setBusy(false); requestCounter.current++;
    seenRevision.current = ''; syncedRevision.current = ''; syncingWorkspaceId.current = null; lastRefreshedAt.current = 0;
    authRecheckInFlight.current = null; lastAuthRecheckAt.current = 0;
    if (!reviewsEnabled) return;
    if (key) {
      try {
        const value = localStorage.getItem(key);
        if (value) {
          const saved = JSON.parse(value);
          const validDecide = saved?.action !== 'escalate' && ['approved', 'rejected'].includes(saved?.decision);
          const validEscalate = saved?.action === 'escalate';
          if (saved?.workspaceId && saved?.requestId && saved?.reviewId && (validDecide || validEscalate)) { intentRef.current = saved; setIntent(saved); }
          else { try { localStorage.removeItem(key); } catch { /* ignore storage removal error */ } }
        }
      } catch {
        try { localStorage.removeItem(key); } catch { /* ignore storage removal error */ }
        setError('本机审批恢复记录无法读取');
      }
    }
    let skippedWhileHidden = false;
    void refresh();
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) {
        skippedWhileHidden = true;
        return;
      }
      skippedWhileHidden = false;
      void refresh();
    }, REVIEW_POLL_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!skippedWhileHidden && Date.now() - lastRefreshedAt.current < REVIEW_WAKE_COOLDOWN_MS) return;
      skippedWhileHidden = false;
      void refresh();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      refreshAbortRef.current?.abort(); refreshAbortRef.current = null;
      authRecheckInFlight.current = null; lastAuthRecheckAt.current = 0;
      if (ref.current === identity) ref.current = '';
    };
  }, [identity, reviewsEnabled, key, refresh]);
  // 本公司数据有新版本（本人提交、撤回或他处决定）时立即重读，不等 30 秒轮询；首次读取由上方负责。
  const workspaceRevision = workspace.workspace ? workspace.workspace.id + ':' + workspace.workspace.revision : '';
  React.useEffect(() => {
    const previous = seenRevision.current; seenRevision.current = workspaceRevision;
    if (!reviewsEnabled || !previous || !workspaceRevision || previous === workspaceRevision) return;
    if (syncedRevision.current === workspaceRevision) {
      syncedRevision.current = '';
      return;
    }
    if (syncingWorkspaceId.current && workspaceRevision.startsWith(syncingWorkspaceId.current + ':')) {
      syncedRevision.current = '';
      return;
    }
    void refresh();
  }, [reviewsEnabled, workspaceRevision, refresh]);
  const persist = (next: MistReviewIntent | null) => {
    intentRef.current = next;
    setIntent(next);
    if (!key) return;
    try {
      if (next) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
    } catch { /* Storage full or blocked: keep intent state in memory without failing server receipts. */ }
  };
  const refreshCurrentWorkspace = async (workspaceId: string, receiptRevision?: number) => {
    if (identity !== ref.current || currentWorkspace.current.workspace?.id !== workspaceId) return;
    if (Number.isSafeInteger(receiptRevision)) syncedRevision.current = workspaceId + ':' + receiptRevision;
    syncingWorkspaceId.current = workspaceId;
    try {
      await currentWorkspace.current.refresh();
      const latest = currentWorkspace.current.workspace;
      if (identity === ref.current && latest?.id === workspaceId) {
        const rev = latest.id + ':' + latest.revision;
        syncedRevision.current = rev;
        seenRevision.current = rev;
      }
    }
    catch (e) { if (identity === ref.current && currentWorkspace.current.workspace?.id === workspaceId) setError('审批已保存，但本公司刷新失败：' + (e instanceof Error ? e.message : '请重新读取公司')); }
    finally { if (syncingWorkspaceId.current === workspaceId) syncingWorkspaceId.current = null; }
  };
  const execute = async (next: MistReviewIntent) => {
    if (locked.current || identity !== ref.current) return false;
    if (intentRef.current && intentRef.current.requestId !== next.requestId) {
      setError('上一次审批结果待核对，请先核对原请求');
      return false;
    }
    locked.current = true; setBusy(true); setError('');
    try {
      persist(next);
      const isEscalate = next.action === 'escalate';
      const result = isEscalate
        ? await call('/' + encodeURIComponent(next.workspaceId) + '/' + encodeURIComponent(next.reviewId) + '/escalate', { requestId: next.requestId, expectedRevision: next.expectedRevision, reason: next.note })
        : await call('/' + encodeURIComponent(next.workspaceId) + '/' + encodeURIComponent(next.reviewId), { requestId: next.requestId, expectedRevision: next.expectedRevision, decision: next.decision, note: next.note, ...(next.signature ? { signature: next.signature } : {}) });
      if (result?.receipt?.requestId !== next.requestId) throw new Error(isEscalate ? '提级上报回执与原请求不符' : '审批回执与原请求不符');
      if (identity !== ref.current) return false;
      persist(null); toast(isEscalate ? '已提级上报给上级审批' : next.decision === 'approved' ? '已批准，决定已保存' : '已退回，决定已保存'); await refresh(); await refreshCurrentWorkspace(next.workspaceId, result.receipt?.revision); return true;
    } catch (e: any) {
      if (identity === ref.current) {
        recheckSessionOnUnauthorized(e);
        const settled = e?.status >= 400 && e?.status < 500 && ![408, 429].includes(e?.status) && e?.code !== 'REQUEST_CONFLICT';
        if (settled) persist(null);
        setError((e instanceof Error ? e.message : '操作未完成') + (settled ? '' : '；请核对原审批请求'));
      }
      return false;
    } finally { if (identity === ref.current) { locked.current = false; setBusy(false); } }
  };
  const decide = (row: MistReview, decision: 'approved' | 'rejected', note: string, signature?: { svg: string }) => {
    if (row.local) { setError('当前账号没有本次审批资格'); return Promise.resolve(false); }
    if (!loaded || readError) return Promise.resolve(false);
    if (intentRef.current) { setError('上一次审批结果待核对，请先核对原请求'); return Promise.resolve(false); }
    return execute({ action: 'decide', workspaceId: row.workspaceId, reviewId: row.id, requestId: crypto.randomUUID(), expectedRevision: row.revision, decision, note: note.trim(), ...(signature ? { signature } : {}) });
  };
  const escalate = (row: MistReview, reason: string) => {
    if (row.local || !row.canEscalate) { setError('当前不可提级上报'); return Promise.resolve(false); }
    if (!loaded || readError) return Promise.resolve(false);
    if (intentRef.current) { setError('上一次审批结果待核对，请先核对原请求'); return Promise.resolve(false); }
    return execute({ action: 'escalate', workspaceId: row.workspaceId, reviewId: row.id, requestId: crypto.randomUUID(), expectedRevision: row.revision, note: reason.trim() });
  };
  const recover = async () => {
    const activeIntent = intentRef.current;
    if (!activeIntent || locked.current || identity !== ref.current) return;
    locked.current = true; setBusy(true);
    let handedOff = false;
    try {
      const data = await call('/' + encodeURIComponent(activeIntent.workspaceId) + '/receipts/' + encodeURIComponent(activeIntent.requestId));
      if (data.receipt?.requestId !== activeIntent.requestId) throw new Error('审批回执不一致');
      if (identity === ref.current) { persist(null); await refresh(); await refreshCurrentWorkspace(activeIntent.workspaceId, data.receipt?.revision); toast('原审批结果已核对'); }
    } catch (e: any) {
      if (identity !== ref.current) return;
      recheckSessionOnUnauthorized(e);
      if (e?.status === 404) {
        handedOff = true;
        locked.current = false;
        await execute(activeIntent);
      } else {
        setError(e instanceof Error ? e.message : '核对失败');
      }
    } finally {
      if (!handedOff && identity === ref.current) {
        locked.current = false;
        setBusy(false);
      }
    }
  };
  const download = async (row: MistReview, file: { id: string; name: string }) => {
    try {
      if (identity !== ref.current) return;
      if (row.local && (currentWorkspace.current.workspace?.id !== row.workspaceId || !row.files?.some(item => item.id === file.id) || !currentWorkspace.current.state?.files.some(item => item.id === file.id))) throw new Error('审批附件读取失败');
      const bytes = await withReviewTimeout(undefined, '审批附件读取失败', async abortSignal => {
        const response = await fetch(reviewFilePath(row, file.id), { headers: getAuthHeaders(), credentials: 'include', signal: abortSignal });
        if (!response.ok) throw Object.assign(new Error('审批附件读取失败'), { status: response.status });
        return response.blob();
      });
      if (identity !== ref.current) return;
      downloadGeneratedBlob(bytes, file.name, { attach: true, revokeAfter: 1000 });
    } catch (e) { if (identity === ref.current) { recheckSessionOnUnauthorized(e); setError(e instanceof Error ? e.message : '附件读取失败'); } }
  };
  const value: MistReviewQueue = { rows, loaded, readError, error, busy, intent, refresh, clearError: () => setError(''), decide, escalate, recover, download };
  return <ReviewContext.Provider value={value}>{uiText(children)}</ReviewContext.Provider>;
}

/** 顶栏入口：有待我决定的审批或待核对的审批结果时显示红点，点击进入“审批与放行”。 */
export function MistReviewButton() {
  const reviews = useMistReviews(), nav = useNav();
  const waiting = reviews.readError ? 0 : reviews.rows.filter(r => r.status === 'pending' && r.canDecide && r.queueRole !== 'higher_standby').length;
  return <IconButton icon={ClipboardCheck} label={uiText(waiting ? `审批与放行（${waiting} 项待我审批）` : '审批与放行')} dot={!!reviews.intent || waiting > 0} data-ai-guide="nav.approvals" data-ai-guide-label={uiText('审批与放行')} onClick={() => nav.go('approvals')} />;
}
