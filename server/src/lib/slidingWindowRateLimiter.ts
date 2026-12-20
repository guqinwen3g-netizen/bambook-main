/**
 * Lightweight in-memory sliding-window rate limiter (zero dependencies).
 * Returns `{ ok: true } | { ok: false; retryAfterSeconds: number }` with bounded key tracking.
 */
export type SlidingWindowRateLimitVerdict =
  | { ok: true }
  | { ok: false; retryAfterSeconds: number };

export type SlidingWindowRateLimiterOptions = {
  maxPerWindow: number;
  windowMs: number;
  maxTrackedKeys: number;
  now?: () => number;
};

export type SlidingWindowRateLimiter = {
  trackedKeys: () => number;
  check: (key: string, weight?: number) => SlidingWindowRateLimitVerdict;
};

export function createSlidingWindowRateLimiter(options: SlidingWindowRateLimiterOptions): SlidingWindowRateLimiter {
  const windowMap = new Map<string, number[]>();
  const maxKeys = Math.max(1, Math.floor(options.maxTrackedKeys));
  const nowFn = options.now ?? (() => Date.now());

  return {
    trackedKeys: () => windowMap.size,
    check(rawKey: string, weight = 1): SlidingWindowRateLimitVerdict {
      if (!(options.windowMs > 0) || !(options.maxPerWindow > 0) || !Number.isFinite(options.maxPerWindow)) {
        return { ok: true };
      }
      const key = rawKey || 'anonymous';
      const cost = Math.max(1, Math.floor(Number.isFinite(weight) ? weight : 1));
      const now = nowFn();
      const recent = (windowMap.get(key) ?? []).filter(ts => now - ts < options.windowMs);
      if (recent.length + cost > options.maxPerWindow) {
        if (recent.length > 0) {
          windowMap.delete(key);
          windowMap.set(key, recent);
        } else {
          windowMap.delete(key);
        }
        const needToFree = recent.length + cost - options.maxPerWindow;
        const evictIdx = Math.min(Math.max(0, recent.length - 1), Math.max(0, needToFree - 1));
        const oldest = recent[evictIdx] ?? now;
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
        return { ok: false, retryAfterSeconds };
      }
      for (let i = 0; i < cost; i++) recent.push(now);
      windowMap.delete(key);
      windowMap.set(key, recent);
      if (windowMap.size > maxKeys) {
        for (const [k, list] of windowMap) {
          if (k === key) continue;
          if (list.length === 0 || now - list[list.length - 1] >= options.windowMs) {
            windowMap.delete(k);
          }
        }
        for (const k of windowMap.keys()) {
          if (windowMap.size <= maxKeys) break;
          if (k === key) continue;
          windowMap.delete(k);
        }
      }
      return { ok: true };
    },
  };
}
