import React from 'react';
import type { XiaozhuConversation } from './xiaozhuCowork';

type ReportReads = { baseline: number; seen: Map<string, number> };
type LoadedReads = { scope: string; key: string; reports: ReportReads | null; viewed: ReadonlySet<string> };
type CompletedReport = { id: string; finishedAt: number };
const SEEN_LIMIT = 300;

function compactSeen(seen: Map<string, number>) {
  return new Map([...seen].sort(([leftId, leftAt], [rightId, rightAt]) =>
    leftAt - rightAt || (leftId < rightId ? -1 : 1)).slice(-SEEN_LIMIT));
}

function decodeReports(raw: string | null): ReportReads | null {
  try {
    const stored = JSON.parse(raw ?? 'null');
    if (!Number.isFinite(stored?.baseline) || !Array.isArray(stored.seen)) return null;
    const seen = new Map<string, number>();
    for (const [index, entry] of stored.seen.entries()) {
      // Older snapshots stored the IDs in read order without timestamps.
      if (typeof entry === 'string') seen.set(entry, index);
      else if (Array.isArray(entry) && typeof entry[0] === 'string' && Number.isFinite(entry[1]))
        seen.set(entry[0], entry[1]);
    }
    return { baseline: stored.baseline, seen: compactSeen(seen) };
  } catch {
    return null;
  }
}

function readReports(key: string) {
  try { return decodeReports(localStorage.getItem(key)); }
  catch { return null; }
}

function mergeReports(current: ReportReads | null, incoming: ReportReads | null): ReportReads | null {
  if (!current || !incoming) return current ?? incoming;
  const baseline = Math.min(current.baseline, incoming.baseline);
  const seen = new Map(current.seen);
  for (const [id, readAt] of incoming.seen) {
    if (readAt > (seen.get(id) ?? -1)) seen.set(id, readAt);
  }
  const recent = compactSeen(seen);
  if (baseline === current.baseline && recent.size === current.seen.size
    && [...recent].every(([id, readAt]) => current.seen.get(id) === readAt)) return current;
  return { baseline, seen: recent };
}

export function useXiaozhuUnreadReports(scope: string, actorId: string | undefined, workspaceId: string | undefined,
  ready: boolean, conversationId: string | undefined, conversations: readonly XiaozhuConversation[], observedAt?: number) {
  const key = actorId && workspaceId ? 'mist.xiaozhu.seen-reports:' + JSON.stringify([actorId, workspaceId]) : '';
  const [loaded, setLoaded] = React.useState<LoadedReads | null>(null);
  const current = loaded?.scope === scope && loaded.key === key ? loaded : null;
  const reports = current?.reports;
  // Preserve reports that finish in the same millisecond as the start of the history read.
  const observedBaseline = observedAt === undefined ? undefined : observedAt - 1;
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
    setLoaded(key ? {scope, key, reports:readReports(key), viewed:new Set()} : null);
    if (!key) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== key || event.storageArea && event.storageArea !== localStorage) return;
      const incoming = decodeReports(event.newValue);
      setLoaded(previous => {
        if (previous?.scope !== scope || previous.key !== key) return previous;
        const next = event.newValue === null ? null : mergeReports(previous.reports, incoming);
        if (event.newValue === null) return {...previous, reports:null, viewed:new Set()};
        return next === previous.reports ? previous : {...previous, reports:next};
      });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [scope, key]);

  React.useEffect(() => {
    if (!ready || !current) return;
    if (!reports) {
      // A second tab may have initialized after this tab began loading its history.
      const saved = readReports(key);
      const baseline = observedBaseline ?? Date.now();
      const seen = compactSeen(new Map([...completed.values()].flat().map(report => [report.id, baseline])));
      setLoaded({...current, reports:saved ?? {baseline, seen}});
      return;
    }
    // Repair a baseline stored from an ahead-of-server device clock without losing any report IDs.
    if (observedBaseline !== undefined && reports.baseline > observedBaseline) {
      setLoaded({...current, reports:{...reports, baseline:observedBaseline}});
      return;
    }
    const opened = conversationId ? completed.get(conversationId) : undefined;
    const unread = opened?.filter(report => report.finishedAt > reports.baseline
      && !reports.seen.has(report.id) && !current.viewed.has(report.id));
    if (!unread?.length) return;
    // Rank the read after the whole ledger, even after a device clock rollback or a late storage event.
    const existing = mergeReports(reports, readReports(key))!;
    let order = Math.max(0, ...existing.seen.values());
    const seen = new Map(existing.seen);
    const viewed = new Set(current.viewed);
    for (const report of unread.sort((left,right) => left.finishedAt-right.finishedAt)) {
      if (!existing.seen.has(report.id)) seen.set(report.id, ++order);
      viewed.add(report.id);
    }
    // A very long open conversation can exceed the persisted limit in one read.
    setLoaded(previous => previous === current
      ? {...current, reports:{...existing, seen:compactSeen(seen)}, viewed} : previous);
  }, [ready, current, reports, completed, conversationId, key, observedBaseline]);

  React.useEffect(() => {
    if (!reports || !key) return;
    try {
      const stored = localStorage.getItem(key);
      const merged = mergeReports(reports, decodeReports(stored))!;
      const serialized = JSON.stringify({baseline:merged.baseline, seen:[...merged.seen]});
      if (serialized !== stored) localStorage.setItem(key, serialized);
      if (merged !== reports) setLoaded(previous => {
        if (previous?.scope !== scope || previous.key !== key) return previous;
        const next = mergeReports(previous.reports, merged);
        return next === previous.reports ? previous : {...previous, reports:next};
      });
    } catch { /* Keep the current tab state. */ }
  }, [reports, key, scope]);

  return new Set(ready && current && reports ? [...completed].filter(([id, items]) => id !== conversationId
    && items.some(report=>report.finishedAt>reports.baseline&&!reports.seen.has(report.id)&&!current.viewed.has(report.id))).map(([id]) => id) : []);
}
