import React from 'react';
import { apiService } from '../../../../services/apiService';
import { useMistSession } from './auth';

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
type ScopeEntry = {
  result?: OrgResult;
  fetchedAt: number;
  inflight?: { controller: AbortController; refs: number };
  listeners: Set<() => void>;
};
const FOCUS_COOLDOWN_MS = 30_000;
const scopeCache = new Map<string, ScopeEntry>();
function getEntry(scope: string): ScopeEntry {
  let entry = scopeCache.get(scope);
  if (!entry) { entry = { fetchedAt: 0, listeners: new Set() }; scopeCache.set(scope, entry); }
  return entry;
}
function notify(entry: ScopeEntry) { entry.listeners.forEach(fn => fn()); }
function startFetch(scope: string, entry: ScopeEntry) {
  if (entry.inflight) return entry.inflight;
  const controller = new AbortController();
  const inflight = { controller, refs: 0 };
  entry.inflight = inflight;
  void fetch('/api/hr/teams/mine', { headers: apiService.getAuthHeaders(), credentials: 'include', cache: 'no-store', signal: controller.signal })
    .then(async response => {
      if (!response.ok) throw Error('小组归属读取失败');
      const data = await response.json();
      if (data.ok !== true || !Array.isArray(data.teams) || data.teams.some((team: OwnTeam) => !team || typeof team.id !== 'string' || typeof team.name !== 'string' || team.members !== undefined && (!Array.isArray(team.members) || team.members.some(person => !person || typeof person.id !== 'string' || typeof person.name !== 'string')))) throw Error('小组归属格式无效');
      if (entry.inflight === inflight) {
        entry.result = { scope, teams: data.teams.filter((team: OwnTeam) => team.status === undefined || team.status === 'active'), error: false };
        entry.fetchedAt = Date.now();
      }
    })
    .catch(() => {
      if (entry.inflight === inflight && !controller.signal.aborted) {
        entry.result = { scope, teams: [], error: true };
        entry.fetchedAt = Date.now();
      }
    })
    .finally(() => {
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
  const scope = `${session.sessionKey}:${session.user?.id || ''}`;
  const [, bump] = React.useReducer(value => value + 1, 0);
  // 平台身份（含进入公司后台）不属于任何公司小组；待改密账号在改密前不调用业务接口。
  const user = session.user;
  const noOwnTeams = !!user && (user.platformRole === 'platform_admin' || !!user.platformCompany || user.mustChangePassword === true);
  const eligible = session.status === 'authenticated' && !session.localMode && !noOwnTeams;
  const retry = React.useCallback(() => {
    if (!eligible) return;
    const entry = getEntry(scope);
    const inflight = startFetch(scope, entry);
    if (inflight.refs === 0) inflight.refs = 1;
    notify(entry);
  }, [eligible, scope]);
  React.useEffect(() => {
    if (!eligible) return;
    const entry = getEntry(scope);
    entry.listeners.add(bump);
    let held = entry.result && !entry.result.error ? entry.inflight : startFetch(scope, entry);
    if (held) held.refs++;
    const releaseHeld = () => {
      if (!held) return;
      const target = held;
      held = undefined;
      target.refs = Math.max(0, target.refs - 1);
      if (target.refs === 0) {
        if (entry.inflight === target) entry.inflight = undefined;
        target.controller.abort();
      }
    };
    const onFocus = () => {
      if (entry.inflight) {
        if (held !== entry.inflight) {
          releaseHeld();
          held = entry.inflight;
          held.refs++;
        }
        return;
      }
      if (Date.now() - entry.fetchedAt > FOCUS_COOLDOWN_MS) {
        releaseHeld();
        held = startFetch(scope, entry);
        held.refs++;
      }
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      entry.listeners.delete(bump);
      releaseHeld();
    };
  }, [eligible, scope]);
  const entry = eligible ? scopeCache.get(scope) : undefined;
  const current = entry?.result?.scope === scope ? entry.result : undefined;
  const label = organizationLabel(session.user?.department, current?.teams || []);
  const loading = eligible && !current;
  return { ...label, caption: current?.error ? '小组归属待核对' : loading ? '正在读取小组' : label.caption, teams: current?.teams || [], error: current?.error || false, loading, retry };
}
