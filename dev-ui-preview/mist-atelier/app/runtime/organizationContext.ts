import React from 'react';
import { getAuthHeaders } from '../../../../services/authHeaders';
import { useMistSession } from './auth';
import { requestMistAuthRecheck } from './authRecheck';

export type TeamPerson = { id: string; name: string; avatarUrl?: string };
/** 本人所在小组；members 为在职成员（账号、姓名、头像），用于左上角头像串。 */
export type OwnTeam = { id: string; name: string; status?: string; members?: TeamPerson[] };
export function organizationLabel(department: string | null | undefined, teams: OwnTeam[]) {
  const active = teams.filter(team => team.status === undefined || team.status === 'active');
  return active.length
    ? { name: active.map(team => team.name).join('、'), caption: active.length === 1 ? '当前小组' : '所属小组' }
    : { name: department?.trim() || '部门未设置', caption: '当前部门' };
}

type OrgResult = { scope: string; teams: OwnTeam[]; error: boolean };
type Inflight = { controller: AbortController; refs: number; entry: ScopeEntry };
type ScopeEntry = {
  result?: OrgResult;
  fetchedAt: number;
  inflight?: Inflight;
  listeners: Set<() => void>;
};
const FOCUS_COOLDOWN_MS = 30_000;
const ORG_CONTEXT_TIMEOUT_MS = 15_000;
const scopeCache = new Map<string, ScopeEntry>();
function getEntry(scope: string): ScopeEntry {
  let entry = scopeCache.get(scope);
  if (!entry) { entry = { fetchedAt: 0, listeners: new Set() }; scopeCache.set(scope, entry); }
  return entry;
}
function notify(entry: ScopeEntry) { entry.listeners.forEach(fn => fn()); }
export function clearOrganizationContextCache(): void {
  const entries = [...scopeCache.values()];
  scopeCache.clear();
  for (const entry of entries) {
    const inflight = entry.inflight;
    entry.inflight = undefined;
    entry.result = undefined;
    entry.fetchedAt = 0;
    if (inflight) {
      inflight.refs = 0;
      inflight.controller.abort();
    }
    notify(entry);
  }
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('bambook:mist:session-cleared', () => { clearOrganizationContextCache(); });
}
function startFetch(scope: string, entry: ScopeEntry): Inflight {
  if (entry.inflight) return entry.inflight;
  const controller = new AbortController();
  const inflight: Inflight = { controller, refs: 0, entry };
  entry.inflight = inflight;
  let timedOut = false;
  let timer: number | undefined;
  let rejectTimeout: ((error: Error) => void) | undefined;
  const clearTimer = () => {
    if (timer !== undefined && typeof window !== 'undefined') {
      window.clearTimeout(timer);
      timer = undefined;
    }
  };
  controller.signal.addEventListener('abort', clearTimer, { once: true });
  const timeoutPromise = new Promise<never>((_, reject) => { rejectTimeout = reject; });
  if (typeof window !== 'undefined') {
    timer = window.setTimeout(() => {
      timer = undefined;
      timedOut = true;
      controller.abort();
      rejectTimeout?.(new Error('小组归属读取超时'));
    }, ORG_CONTEXT_TIMEOUT_MS);
  }
  let request: Promise<Response>;
  try {
    request = fetch('/api/hr/teams/mine', { headers: getAuthHeaders(), credentials: 'include', cache: 'no-store', signal: controller.signal });
  } catch {
    clearTimer();
    if (entry.inflight === inflight) {
      entry.inflight = undefined;
      if (!controller.signal.aborted) {
        entry.result = { scope, teams: [], error: true };
        entry.fetchedAt = Date.now();
      }
      queueMicrotask(() => notify(entry));
    }
    return inflight;
  }
  request.catch(() => undefined);
  const loadTask = (async () => {
    const response = await request;
    if (response.status === 401 && !controller.signal.aborted) requestMistAuthRecheck();
    if (!response.ok) throw Error('小组归属读取失败');
    const data = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.ok !== true || !Array.isArray(data.teams) || data.teams.some((team: OwnTeam) => !team || typeof team.id !== 'string' || typeof team.name !== 'string' || team.members !== undefined && (!Array.isArray(team.members) || team.members.some(person => !person || typeof person.id !== 'string' || typeof person.name !== 'string')))) throw Error('小组归属格式无效');
    return data.teams as OwnTeam[];
  })();
  loadTask.catch(() => undefined);
  let onAbortCancel: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    if (controller.signal.aborted) { reject(Error('小组归属读取已中止')); return; }
    onAbortCancel = () => reject(Error('小组归属读取已中止'));
    controller.signal.addEventListener('abort', onAbortCancel, { once: true });
  });
  void Promise.race([loadTask, timeoutPromise, abortPromise])
    .then(teams => {
      if (entry.inflight === inflight && !controller.signal.aborted) {
        entry.result = { scope, teams: teams.filter((team: OwnTeam) => team.status === undefined || team.status === 'active'), error: false };
        entry.fetchedAt = Date.now();
      }
    })
    .catch(() => {
      if (entry.inflight === inflight && (!controller.signal.aborted || timedOut)) {
        entry.result = { scope, teams: [], error: true };
        entry.fetchedAt = Date.now();
      }
    })
    .finally(() => {
      clearTimer();
      if (onAbortCancel) controller.signal.removeEventListener('abort', onAbortCancel);
      if (entry.inflight === inflight) {
        entry.inflight = undefined;
        notify(entry);
      }
    });
  return inflight;
}

/** Read only the authenticated person's groups; membership never grants operation authority. */
export function useOrganizationContext() {
  const session = useMistSession();
  const user = session.user;
  const companyId = typeof user?.companyId === 'string' && user.companyId
    ? user.companyId
    : (typeof user?.company?.id === 'string' ? user.company.id : '');
  const scope = JSON.stringify([session.sessionKey, companyId, user?.id || '']);
  const [, bump] = React.useReducer(value => value + 1, 0);
  // 平台身份（含进入公司后台）不属于任何公司小组；待改密账号在改密前不调用业务接口。
  const noOwnTeams = !!user && (user.platformRole === 'platform_admin' || !!user.platformCompany || user.mustChangePassword === true);
  const eligible = session.status === 'authenticated' && !session.localMode && !noOwnTeams;
  const retryRef = React.useRef<(() => void) | null>(null);
  const retry = React.useCallback(() => {
    if (!eligible) return;
    retryRef.current?.();
  }, [eligible]);
  React.useEffect(() => {
    if (!eligible) {
      retryRef.current = null;
      return;
    }
    const entry = getEntry(scope);
    const subscribedEntries = new Set<ScopeEntry>([entry]);
    entry.listeners.add(bump);
    let active = true;
    let held: Inflight | undefined;
    const releaseHeld = () => {
      if (!held) return;
      const target = held;
      held = undefined;
      target.refs = Math.max(0, target.refs - 1);
      if (target.refs === 0) {
        if (target.entry.inflight === target) target.entry.inflight = undefined;
        target.controller.abort();
      }
    };
    const acquire = (inflight: Inflight | undefined) => {
      if (!active || held === inflight) return;
      releaseHeld();
      if (inflight) {
        held = inflight;
        held.refs++;
      }
    };
    acquire(entry.result && !entry.result.error ? entry.inflight : startFetch(scope, entry));
    const retryNow = () => {
      if (!active) return;
      const currentEntry = getEntry(scope);
      subscribedEntries.add(currentEntry);
      currentEntry.listeners.add(bump);
      acquire(startFetch(scope, currentEntry));
      notify(currentEntry);
    };
    retryRef.current = retryNow;
    const onFocus = () => {
      if (scopeCache.get(scope) !== entry) return;
      if (entry.inflight) {
        acquire(entry.inflight);
        return;
      }
      if (Date.now() - entry.fetchedAt > FOCUS_COOLDOWN_MS) {
        acquire(startFetch(scope, entry));
      }
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('focus', onFocus);
    }
    return () => {
      active = false;
      if (retryRef.current === retryNow) retryRef.current = null;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('focus', onFocus);
      }
      for (const sub of subscribedEntries) sub.listeners.delete(bump);
      releaseHeld();
    };
  }, [eligible, scope]);
  const entry = eligible ? scopeCache.get(scope) : undefined;
  const current = entry?.result?.scope === scope ? entry.result : undefined;
  const label = organizationLabel(session.user?.department, current?.teams || []);
  const loading = eligible && !current;
  return { ...label, caption: current?.error ? '小组归属待核对' : loading ? '正在读取小组' : label.caption, teams: current?.teams || [], error: current?.error || false, loading, retry };
}
