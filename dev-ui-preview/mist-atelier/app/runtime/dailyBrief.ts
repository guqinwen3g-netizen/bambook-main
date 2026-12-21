import React from 'react';
import { interfaceLocale, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { withRequestDeadline } from './requestDeadline';

export type DailyBriefTarget = { view: string; id?: string; section?: string };
export type DailyBriefItem = {
  strong: string;
  text: string;
  urgency?: 'high' | 'normal' | 'info';
  target?: DailyBriefTarget;
};
export type DailyBriefView = {
  date: string;
  locale: 'zh-CN' | 'en-US';
  source: 'ai' | 'rule';
  headline: string;
  items: DailyBriefItem[];
  followUp?: string;
  generatedAt: string;
  cooldownUntil?: string;
};
export type DailyBriefResponse = {
  brief: DailyBriefView;
  generating: boolean;
  canRefresh: boolean;
  suggestionsEnabled: boolean;
};

export type DailyBriefController = {
  brief: DailyBriefView | null;
  generating: boolean;
  refreshing: boolean;
  canRefresh: boolean;
  suggestionsEnabled: boolean;
  refresh: () => Promise<void>;
};

type RequestFn = (path: string, init?: RequestInit) => Promise<any>;

const BRIEF_REQUEST_TIMEOUT_MS = 10_000;
const POLL_DELAYS_MS = [2500, 3500, 4500, 5500, 6000, 4000];

export function dailyBriefScope(
  sessionKey: string,
  workspaceId: string | undefined,
  user: { id: string; platformRole?: string | null; platformCompany?: unknown } | null,
): string {
  return workspaceId && user && user.platformRole !== 'platform_admin' && !user.platformCompany
    ? JSON.stringify([sessionKey, user.id, workspaceId])
    : '';
}

function isValidBriefResponse(value: unknown): value is DailyBriefResponse {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<DailyBriefResponse>;
  return Boolean(
    v.brief
    && typeof v.brief === 'object'
    && typeof v.brief.headline === 'string'
    && Array.isArray(v.brief.items),
  );
}

export function useDailyBrief(
  rawScope: string,
  workspaceId: string | undefined,
  request: RequestFn,
  onUnauthorized?: (failure: unknown) => void,
): DailyBriefController {
  useInterfaceLanguage();
  const locale = interfaceLocale() === 'en-US' ? 'en-US' : 'zh-CN';
  const scope = rawScope ? `${rawScope}:${locale}` : '';
  const [snapshot, setSnapshot] = React.useState<{
    scope: string;
    brief: DailyBriefView | null;
    generating: boolean;
    canRefresh: boolean;
    suggestionsEnabled: boolean;
  }>({
    scope: '',
    brief: null,
    generating: false,
    canRefresh: false,
    suggestionsEnabled: true,
  });
  const [refreshing, setRefreshing] = React.useState(false);

  const activeScopeRef = React.useRef(scope);
  activeScopeRef.current = scope;
  const onUnauthorizedRef = React.useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;
  const controllerRef = React.useRef<AbortController | null>(null);
  const pollTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const generationRef = React.useRef(0);

  const clearPoll = React.useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const base = workspaceId ? `/api/mist/workspaces/${encodeURIComponent(workspaceId)}/daily-brief` : '';

  const fetchBrief = React.useCallback(async (pollAttempt: number) => {
    if (!scope || !base) return;
    clearPoll();
    const serial = ++generationRef.current;
    controllerRef.current?.abort();
    const abort = new AbortController();
    controllerRef.current = abort;
    try {
      const result = await withRequestDeadline(
        abort,
        BRIEF_REQUEST_TIMEOUT_MS,
        '今日简报读取超时',
        signal => request(`${base}?locale=${encodeURIComponent(locale)}`, { signal }),
      );
      if (serial !== generationRef.current || activeScopeRef.current !== scope) return;
      if (!isValidBriefResponse(result)) return;
      const canScheduleNextPoll = Boolean(result.generating) && pollAttempt < POLL_DELAYS_MS.length;
      setSnapshot({
        scope,
        brief: result.brief,
        generating: canScheduleNextPoll,
        canRefresh: Boolean(result.canRefresh),
        suggestionsEnabled: result.suggestionsEnabled !== false,
      });
      if (canScheduleNextPoll) {
        const delay = POLL_DELAYS_MS[pollAttempt];
        pollTimerRef.current = setTimeout(() => {
          pollTimerRef.current = null;
          if (activeScopeRef.current === scope) void fetchBrief(pollAttempt + 1);
        }, delay);
      }
    } catch (err) {
      if (serial !== generationRef.current || activeScopeRef.current !== scope) return;
      const status = (err as { status?: number })?.status;
      if (status === 401) onUnauthorizedRef.current?.(err);
      setSnapshot(prev => prev.scope === scope && prev.generating ? { ...prev, generating: false } : prev);
      // 简报静默降级，不弹全局报错干扰用户
    }
  }, [scope, base, locale, request, clearPoll]);

  const refreshingRef = React.useRef(false);

  React.useEffect(() => {
    generationRef.current += 1;
    clearPoll();
    controllerRef.current?.abort();
    controllerRef.current = null;
    refreshingRef.current = false;
    setRefreshing(false);
    if (!scope || !base) return;
    void fetchBrief(0);
    return () => {
      generationRef.current += 1;
      clearPoll();
      controllerRef.current?.abort();
      controllerRef.current = null;
      refreshingRef.current = false;
    };
  }, [scope, base, fetchBrief, clearPoll]);

  const refresh = React.useCallback(async () => {
    if (!scope || !base || refreshingRef.current) return;
    clearPoll();
    const serial = ++generationRef.current;
    controllerRef.current?.abort();
    const abort = new AbortController();
    controllerRef.current = abort;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      const result = await withRequestDeadline(
        abort,
        BRIEF_REQUEST_TIMEOUT_MS,
        '今日简报刷新超时',
        signal => request(`${base}/refresh`, {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ locale }),
        }),
      );
      if (serial !== generationRef.current || activeScopeRef.current !== scope) return;
      if (isValidBriefResponse(result)) {
        setSnapshot({
          scope,
          brief: result.brief,
          generating: Boolean(result.generating),
          canRefresh: Boolean(result.canRefresh),
          suggestionsEnabled: result.suggestionsEnabled !== false,
        });
        if (result.generating) {
          pollTimerRef.current = setTimeout(() => {
            pollTimerRef.current = null;
            if (activeScopeRef.current === scope) void fetchBrief(0);
          }, POLL_DELAYS_MS[0]);
        }
      }
    } catch (err) {
      if (serial !== generationRef.current || activeScopeRef.current !== scope) return;
      const status = (err as { status?: number })?.status;
      if (status === 401) onUnauthorizedRef.current?.(err);
    } finally {
      if (serial === generationRef.current && activeScopeRef.current === scope) {
        refreshingRef.current = false;
        setRefreshing(false);
      }
    }
  }, [scope, base, locale, request, clearPoll, fetchBrief]);

  const isCurrent = Boolean(scope) && snapshot.scope === scope;
  return {
    brief: isCurrent ? snapshot.brief : null,
    generating: isCurrent ? snapshot.generating : false,
    refreshing: isCurrent ? refreshing : false,
    canRefresh: isCurrent ? snapshot.canRefresh && !refreshing : false,
    suggestionsEnabled: isCurrent ? snapshot.suggestionsEnabled : true,
    refresh,
  };
}
