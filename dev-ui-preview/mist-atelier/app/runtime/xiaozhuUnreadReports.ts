import React from 'react';
import type { XiaozhuConversation } from './xiaozhuCowork';

type ReportReads = { baseline: number; seen: Set<string> };
type LoadedReads = { scope: string; key: string; reports: ReportReads | null };
type CompletedReport = { id: string; finishedAt: number };

function readReports(key: string): ReportReads | null {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!Number.isFinite(stored?.baseline) || !Array.isArray(stored.seen)) return null;
    const seen = new Set<string>(stored.seen.filter((id:unknown)=>typeof id==='string'));
    return { baseline: stored.baseline, seen };
  } catch {
    return null;
  }
}

export function useXiaozhuUnreadReports(scope: string, actorId: string | undefined, workspaceId: string | undefined,
  ready: boolean, conversationId: string | undefined, conversations: readonly XiaozhuConversation[]) {
  const key = actorId && workspaceId ? 'mist.xiaozhu.seen-reports:' + JSON.stringify([actorId, workspaceId]) : '';
  const [loaded, setLoaded] = React.useState<LoadedReads | null>(null);
  const current = loaded?.scope === scope && loaded.key === key ? loaded : null;
  const reports = current?.reports;
  const completed = React.useMemo(() => {
    const byConversation = new Map<string, CompletedReport[]>();
    for (const {id, tasks} of conversations) {
      const reports:CompletedReport[] = [];
      for (const task of tasks) {
        if (task.state !== 'succeeded' || task.contentRestricted || !task.result?.trim()) continue;
        const finishedAt = Date.parse(task.updatedAt);
        if (Number.isFinite(finishedAt)) reports.push({id:task.id, finishedAt});
      }
      if (reports.length) byConversation.set(id, reports);
    }
    return byConversation;
  }, [conversations]);

  React.useEffect(() => {
    setLoaded(key ? {scope, key, reports:readReports(key)} : null);
  }, [scope, key]);

  React.useEffect(() => {
    if (!ready || !current) return;
    if (!reports) {
      // Reports already present on first use and older reports loaded by pagination are history.
      const seen = new Set([...completed.values()].flat().map(report=>report.id).slice(-300));
      setLoaded({...current, reports:{baseline:Date.now(), seen}});
      return;
    }
    const opened = conversationId ? completed.get(conversationId) : undefined;
    const unread = opened?.filter(report=>report.finishedAt>reports.baseline&&!reports.seen.has(report.id));
    if (!unread?.length) return;
    const seen = new Set([...reports.seen,...unread.map(report=>report.id)].slice(-300));
    setLoaded({...current, reports:{...reports, seen}});
  }, [ready, current, reports, completed, conversationId]);

  React.useEffect(() => {
    if (!reports || !key) return;
    try { localStorage.setItem(key, JSON.stringify({...reports, seen:[...reports.seen]})); } catch { /* Keep the current tab state. */ }
  }, [reports, key]);

  return new Set(ready && reports ? [...completed].filter(([id, items]) =>
    id !== conversationId && items.some(report=>report.finishedAt>reports.baseline&&!reports.seen.has(report.id))).map(([id]) => id) : []);
}
