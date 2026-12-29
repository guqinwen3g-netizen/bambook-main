import React from 'react';
import { getAuthHeaders } from '../../../../services/authHeaders';
import { assertSafeRasterBlob } from '../../../../services/safeImageBlob';
import { useMistSession } from './auth';
import { requestMistAuthRecheck } from './authRecheck';

type Entry = { promise: Promise<string>; controller: AbortController; url?: string; users: number; bytes: number; usedAt: number; pending?: boolean; stale?: boolean; revoked?: boolean };
const images = new Map<string, Entry>();
const staleEntries = new Set<Entry>();
let currentScope = '', cachedBytes = 0;
const MAX_CACHE_BYTES = 48 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 30_000;
const MAX_CUTOUT_POLL_ATTEMPTS = 10;
const CUTOUT_POLL_DELAYS_MS = [3000, 5000, 8000];

/** Extract the session identity prefix (sessionKey:userId) so different scopeHints share the same pool without clearing each other. */
function sessionScopeOf(scope: string): string {
  const split = scope.lastIndexOf(':');
  return split === -1 ? scope : scope.slice(0, split);
}

function revokeEntry(entry: Entry) {
  if (entry.revoked) return;
  entry.revoked = true;
  if (entry.url) {
    URL.revokeObjectURL(entry.url);
    cachedBytes = Math.max(0, cachedBytes - entry.bytes);
    entry.bytes = 0;
  }
}
function markStale(key: string, entry: Entry) {
  if (images.get(key) === entry) images.delete(key);
  entry.stale = true;
  if (entry.users > 0) {
    staleEntries.add(entry);
    return;
  }
  staleEntries.delete(entry);
  entry.controller.abort();
  revokeEntry(entry);
}
function remove(key: string, entry: Entry, force = false) {
  if (!force && entry.users > 0) {
    markStale(key, entry);
    return;
  }
  if (images.get(key) === entry) images.delete(key);
  staleEntries.delete(entry);
  entry.controller.abort();
  revokeEntry(entry);
}
function release(entry: Entry) {
  entry.users = Math.max(0, entry.users - 1);
  entry.usedAt = Date.now();
  if (entry.stale && entry.users <= 0) {
    staleEntries.delete(entry);
    entry.controller.abort();
    revokeEntry(entry);
  } else {
    trim();
  }
}
function selectScope(sessionScope: string) {
  if (currentScope === sessionScope) return;
  for (const [key, entry] of [...images]) remove(key, entry, true);
  for (const entry of [...staleEntries]) { entry.controller.abort(); revokeEntry(entry); }
  staleEntries.clear();
  currentScope = sessionScope;
}
function trim() {
  if (cachedBytes <= MAX_CACHE_BYTES) return;
  for (const [key, entry] of [...images].filter(([, value]) => !value.users && !!value.url).sort((a, b) => a[1].usedAt - b[1].usedAt)) {
    remove(key, entry); if (cachedBytes <= MAX_CACHE_BYTES) break;
  }
}
function acquire(scope: string, path: string, background = false, sessionScope = sessionScopeOf(scope)) {
  selectScope(sessionScope);
  const key = `${scope}:${path}`;
  let entry = images.get(key);
  if (!entry) {
    const controller = new AbortController();
    entry = { controller, users: 0, bytes: 0, usedAt: Date.now(), promise: Promise.resolve('') };
    const created = entry;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejectTimeout: ((error: Error) => void) | undefined;
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    controller.signal.addEventListener('abort', clearTimer, { once: true });
    const timeoutPromise = new Promise<never>((_, reject) => {
      rejectTimeout = reject;
    });
    timer = setTimeout(() => {
      timer = undefined;
      timedOut = true;
      controller.abort();
      rejectTimeout?.(new Error('图片读取超时'));
    }, IMAGE_FETCH_TIMEOUT_MS);
    const fetchPromise = fetch(path, { headers: getAuthHeaders(), credentials: 'include', signal: controller.signal, ...(background ? { priority: 'low' as const } : {}) })
      .then(async response => {
        if (response.status === 401 && !controller.signal.aborted) requestMistAuthRecheck();
        if (!response.ok) throw new Error('图片读取失败');
        created.pending = response.headers?.get?.('X-Bambook-Cutout') === 'pending';
        return assertSafeRasterBlob(await response.blob());
      })
      .then(blob => {
        if (controller.signal.aborted) throw new Error(timedOut ? '图片读取超时' : '图片读取已取消');
        created.bytes = blob.size; cachedBytes += blob.size; created.usedAt = Date.now();
        created.url = URL.createObjectURL(blob); trim(); return created.url;
      });
    fetchPromise.catch(() => undefined);
    entry.promise = Promise.race([fetchPromise, timeoutPromise])
      .catch(error => {
        if (images.get(key) === created) images.delete(key);
        if (timedOut) throw new Error('图片读取超时');
        throw error;
      })
      .finally(clearTimer);
    images.set(key, entry);
  }
  entry.usedAt = Date.now();
  return { key, entry };
}

/** Preload authenticated images into the same session cache consumed by list and detail views. */
export async function prefetchPrivateImages(scope: string, paths: string[], concurrency = 6, signal?: AbortSignal, sessionScope?: string) {
  if (signal?.aborted) return;
  const resolvedSessionScope = sessionScope ?? sessionScopeOf(scope);
  selectScope(resolvedSessionScope);
  const queue = [...new Set(paths.filter(Boolean))];
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (currentScope === resolvedSessionScope && !signal?.aborted && queue.length) {
      const path = queue.shift()!;
      const { key, entry } = acquire(scope, path, true, resolvedSessionScope);
      try { await entry.promise; } catch { remove(key, entry); }
    }
  }));
}

/** Keep speculative image traffic behind interactive page/data requests. */
export function schedulePrivateImagePrefetch(scope: string, paths: string[], sessionScope?: string) {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!paths.length || connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType || '')) return () => {};
  let stopped = false, running = false, timer: number | undefined, idle: number | undefined;
  let controller = new AbortController();
  const schedule = () => {
    if (stopped || running || document.hidden || timer !== undefined || idle !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      if (stopped || document.hidden) return;
      const run = () => {
        idle = undefined;
        if (stopped || document.hidden) return;
        if (controller.signal.aborted) controller = new AbortController();
        running = true;
        const current = controller;
        void prefetchPrivateImages(scope, paths, 1, current.signal, sessionScope).catch(() => undefined).finally(() => { running = false; if (current.signal.aborted) schedule(); });
      };
      if (window.requestIdleCallback) idle = window.requestIdleCallback(run);
      else run();
    }, 300);
  };
  const onVisibility = () => { if (document.hidden) controller.abort(); else schedule(); };
  document.addEventListener('visibilitychange', onVisibility);
  schedule();
  return () => {
    stopped = true; controller.abort();
    document.removeEventListener('visibilitychange', onVisibility);
    if (timer !== undefined) window.clearTimeout(timer);
    if (idle !== undefined && window.cancelIdleCallback) window.cancelIdleCallback(idle);
  };
}
export function clearPrivateImages() {
  for (const [key, entry] of [...images]) remove(key, entry, true);
  for (const entry of [...staleEntries]) { entry.controller.abort(); revokeEntry(entry); }
  staleEntries.clear();
  currentScope = '';
}

export function usePrivateImageResourceForScope(path: string | undefined, scope: string, sessionScope?: string) {
  const resolvedSessionScope = sessionScope ?? sessionScopeOf(scope);
  const key = `${scope}:${path || ''}`;
  const [image, setImage] = React.useState<{ key: string; url: string; entry: Entry }>();
  const [failure, setFailure] = React.useState<string>();
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!path) {
      setImage(prev => (prev && prev.entry.revoked ? undefined : prev));
      return;
    }
    setFailure(undefined);
    let active = true, retryTimer: ReturnType<typeof setTimeout> | undefined, pollCount = 0;
    const held = new Set<Entry>();
    let displayedEntry: Entry | undefined;
    const releaseOthers = (keep?: Entry) => {
      for (const entry of [...held]) {
        if (entry === keep) continue;
        held.delete(entry);
        release(entry);
      }
    };
    const load = (isCutoutPoll = false) => {
      const acquired = acquire(scope, path, false, resolvedSessionScope);
      acquired.entry.users++;
      held.add(acquired.entry);
      void acquired.entry.promise.then(url => {
        if (!active) {
          releaseOthers();
          return;
        }
        displayedEntry = acquired.entry;
        releaseOthers(acquired.entry);
        setImage({ key, url, entry: acquired.entry });
        setFailure(undefined);
        if (acquired.entry.pending && pollCount < MAX_CUTOUT_POLL_ATTEMPTS) {
          const delay = CUTOUT_POLL_DELAYS_MS[Math.min(pollCount, CUTOUT_POLL_DELAYS_MS.length - 1)];
          pollCount++;
          retryTimer = setTimeout(() => {
            if (!active) return;
            markStale(acquired.key, acquired.entry);
            load(true);
          }, delay);
        }
      }).catch(() => {
        // 抠图后台轮询单次瞬断时，仅丢弃失败的新探测 entry，保留已展示的原图不闪破图报错。
        if (isCutoutPoll && displayedEntry && !displayedEntry.revoked) {
          held.delete(acquired.entry);
          release(acquired.entry);
          remove(acquired.key, acquired.entry);
          return;
        }
        remove(acquired.key, acquired.entry);
        releaseOthers();
        if (active) { setImage(undefined); setFailure(key); }
      });
    };
    load(false);
    return () => {
      active = false;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      releaseOthers();
      setImage(prev => (prev && prev.entry.revoked ? undefined : prev));
    };
  }, [key, path, scope, resolvedSessionScope, attempt]);
  return { src: image?.key === key && !image.entry.revoked ? image.url : undefined, failed: failure === key, retry: () => setAttempt(value => value + 1) };
}
export function usePrivateImageResource(path: string | undefined, scopeHint = '') {
  const session = useMistSession();
  const sessionScope = `${session.sessionKey}:${session.user?.id || ''}`;
  return usePrivateImageResourceForScope(path, `${sessionScope}:${scopeHint}`, sessionScope);
}

export function usePrivateImage(path: string | undefined, scopeHint = ''): string | undefined { return usePrivateImageResource(path, scopeHint).src; }
