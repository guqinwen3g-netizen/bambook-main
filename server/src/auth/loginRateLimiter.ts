/**
 * 登录防爆破：轻量内存限流器（Map + 滑动时间窗 + 定期清理）。
 *
 * 设计要点：
 *   - 键为调用方给出的字符串（/login 使用 `${ip}|${identifier}`，IP+账号双维）
 *   - 仅记录失败尝试；成功登录由调用方 reset(key) 清除计数
 *   - 窗口内失败次数达到 maxFailures 即封锁，直到最早一次失败滑出窗口
 *   - 定期 sweep 清理过期键，防止 Map 无界增长（timer unref，不阻塞进程退出）
 *
 * 不引入第三方依赖（项目无 express-rate-limit）。
 */

import { createHash } from 'node:crypto';

export type LoginRateLimitVerdict =
  | { blocked: false }
  | { blocked: true; retryAfterMs: number };

export type LoginRateLimiter = {
  /** 查询键当前是否被封锁（不记录失败）。 */
  check: (key: string) => LoginRateLimitVerdict;
  /** 记录一次失败，返回记录后的封锁判定。 */
  recordFailure: (key: string) => LoginRateLimitVerdict;
  /** 登录成功后清除该键计数。 */
  reset: (key: string) => void;
  /** 当前跟踪的活跃键数量（用于监控与测试）。 */
  size: () => number;
  /** 停止定期清理（测试/热重载场景防泄漏）。 */
  dispose: () => void;
};

export type LoginRateLimiterOptions = {
  /** 时间窗（毫秒），默认 15 分钟。 */
  windowMs?: number;
  /** 窗口内允许的最大失败次数，默认 5。 */
  maxFailures?: number;
  /** 过期键清理周期（毫秒），默认等于 windowMs。 */
  sweepIntervalMs?: number;
  /** 内存中最多保留的键数量，防止随机键洪泛导致 OOM（默认 20000）。 */
  maxKeys?: number;
  /** 注入时钟（测试用）。 */
  now?: () => number;
};

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_FAILURES = 5;
const DEFAULT_MAX_KEYS = 20_000;
const MAX_RAW_KEY_BYTES = 256;

function normalizeRateLimitKey(rawKey: string): string {
  if (Buffer.byteLength(rawKey, 'utf8') <= MAX_RAW_KEY_BYTES) return rawKey;
  return `sha256:${createHash('sha256').update(rawKey, 'utf8').digest('hex')}`;
}

export function createLoginRateLimiter(options: LoginRateLimiterOptions = {}): LoginRateLimiter {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const maxFailures = Math.max(1, Math.floor(options.maxFailures ?? DEFAULT_MAX_FAILURES));
  const maxKeys = Math.max(1, Math.floor(options.maxKeys ?? DEFAULT_MAX_KEYS));
  const now = options.now ?? (() => Date.now());
  const failures = new Map<string, number[]>();

  const prune = (key: string, at: number): number[] => {
    const existing = failures.get(key);
    if (!existing) return [];
    const kept = existing.filter((ts) => at - ts < windowMs);
    if (kept.length === 0) failures.delete(key);
    else failures.set(key, kept);
    return kept;
  };

  const evictIfNeeded = (at: number, protectKey: string): void => {
    if (failures.size <= maxKeys) return;
    // 第一轮：优先清理已完全过期的键
    for (const [k, list] of failures) {
      if (k === protectKey) continue;
      if (list.length === 0 || at - list[list.length - 1] >= windowMs) {
        failures.delete(k);
      }
    }
    if (failures.size <= maxKeys) return;
    // 第二轮：仍超限时，优先淘汰最早的未封锁键（避免攻击者用随机键冲掉已封锁账号）
    for (const [k, list] of failures) {
      if (failures.size <= maxKeys) break;
      if (k === protectKey) continue;
      if (list.length < maxFailures) {
        failures.delete(k);
      }
    }
    // 第三轮：全为封锁键时，按最久未活跃顺序（Map 插入序）淘汰，严格守住内存上限
    for (const k of failures.keys()) {
      if (failures.size <= maxKeys) break;
      if (k === protectKey) continue;
      failures.delete(k);
    }
  };

  const verdictOf = (kept: number[], at: number): LoginRateLimitVerdict => {
    if (kept.length < maxFailures) return { blocked: false };
    const oldest = kept[0];
    return { blocked: true, retryAfterMs: Math.max(oldest + windowMs - at, 0) };
  };

  const sweep = setInterval(() => {
    const at = now();
    for (const key of Array.from(failures.keys())) {
      prune(key, at);
    }
  }, options.sweepIntervalMs ?? windowMs);
  // 不阻止进程退出（测试/脚本场景）
  if (typeof sweep.unref === 'function') sweep.unref();

  return {
    check(rawKey) {
      const key = normalizeRateLimitKey(rawKey);
      const at = now();
      return verdictOf(prune(key, at), at);
    },
    recordFailure(rawKey) {
      const key = normalizeRateLimitKey(rawKey);
      const at = now();
      const kept = prune(key, at);
      kept.push(at);
      // 单键数组长度上限为 maxFailures，避免已封锁键被持续打满内存
      const bounded = kept.length > maxFailures ? kept.slice(-maxFailures) : kept;
      // 刷新 Map 插入序，实现最近活跃优先保留
      failures.delete(key);
      failures.set(key, bounded);
      evictIfNeeded(at, key);
      return verdictOf(bounded, at);
    },
    reset(rawKey) {
      failures.delete(normalizeRateLimitKey(rawKey));
    },
    size() {
      return failures.size;
    },
    dispose() {
      clearInterval(sweep);
      failures.clear();
    },
  };
}
