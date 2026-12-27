import type { RequestHandler } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { formatSafeErrorWithUrls } from './mist/redactLogError';

type TtsPrewarm = { provider: string; ok: boolean; skipped?: boolean; elapsedMs?: number; at?: string; error?: string } | null;
type HealthDeps = {
  prisma: { $queryRaw: (query: TemplateStringsArray) => Promise<unknown> };
  build: string;
  authRequired: boolean;
  tts: () => TtsPrewarm;
  /** 数据库探活超时时间（毫秒，默认 2000ms）。 */
  dbTimeoutMs?: number;
};

export const DEFAULT_HEALTH_DB_TIMEOUT_MS = 2_000;
export const DEFAULT_GRACEFUL_SHUTDOWN_MS = 15_000;

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const SAFE_BUILD_ID_RE = /^[A-Za-z0-9._-]{1,40}$/;

export function isLoopbackOrigin(origin: string | undefined): boolean {
  return typeof origin === 'string' && LOOPBACK_ORIGIN_RE.test(origin);
}

/**
 * 解析 Express `trust proxy` 配置（环境变量 BAMBOOK_TRUST_PROXY）。
 * - 未配置时：生产环境默认 `1`（信任 1 层反向代理，避免 Nginx/LB 后所有 IP 恒为 127.0.0.1），
 *   非生产环境默认 `false`。
 * - 显式 `'false'` / `'0'` / `'off'` / `'no'`：关闭。
 * - 纯正整数字符串（如 `'1'`、`'2'`）：转为数字跳数。
 * - 含逗号字符串（如 `'loopback,10.0.0.0/8'`）：拆分为字符串数组。
 * - 其余字符串（如 `'loopback'`、单段 CIDR）：原样透传给 Express。
 */
export function resolveTrustProxy(env: NodeJS.ProcessEnv = process.env): boolean | number | string | string[] {
  const raw = env.BAMBOOK_TRUST_PROXY?.trim();
  if (!raw) {
    return env.NODE_ENV === 'production' ? 1 : false;
  }
  const lower = raw.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') {
    return false;
  }
  if (lower === 'true') {
    return true;
  }
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    return Number.isSafeInteger(hops) && hops > 0 ? hops : false;
  }
  if (raw.includes(',')) {
    const entries = raw.split(',').map((s) => s.trim()).filter(Boolean);
    return entries.length > 0 ? entries : false;
  }
  return raw;
}

/**
 * 统一 HTTP 安全响应头（主 API 与 Mist 共用）。
 * - 始终附带 X-Content-Type-Options / X-Frame-Options / Referrer-Policy
 * - 仅对 API 路径（/api、/api/*、/bambook/api、/bambook/api/*）附加严格 CSP，避免影响潜在静态 SPA 资源或说明页播放
 * - HTTPS 请求（含受信任反向代理转发的 X-Forwarded-Proto: https）补 Strict-Transport-Security
 */
export function createSecurityHeadersMiddleware(): RequestHandler {
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    const rawPath = (req.path || req.url.split('?', 1)[0] || '/').toLowerCase().replace(/\/{2,}/g, '/');
    const isApiPath =
      rawPath === '/api' ||
      rawPath.startsWith('/api/') ||
      rawPath === '/bambook/api' ||
      rawPath.startsWith('/bambook/api/');
    if (isApiPath) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    }
    if (req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

/**
 * 为异步健康检查增加超时保护；超时后不会泄漏定时器和未捕获 rejection。
 */
export async function withHealthTimeout<T>(
  promise: Promise<T>,
  timeoutMs = DEFAULT_HEALTH_DB_TIMEOUT_MS,
  label = 'database health check',
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guarded = promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  try {
    const result = await Promise.race([
      guarded,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
    if (!result.ok) throw result.error;
    return result.value;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 无副作用检查目录可写状态（若目标目录尚未创建，向上检查最近已存在祖先目录的可写性）。
 * 仅返回布尔值，绝不向上游调用方或公网响应暴露路径。
 */
export async function checkDirectoryWritable(dir: string): Promise<boolean> {
  let current = path.resolve(dir);
  for (let depth = 0; depth < 32; depth += 1) {
    try {
      const st = await fs.promises.stat(current);
      if (!st.isDirectory()) return false;
      await fs.promises.access(current, fs.constants.W_OK);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        const parent = path.dirname(current);
        if (parent === current) return false;
        current = parent;
        continue;
      }
      return false;
    }
  }
  return false;
}

let cachedGitBuildId: string | null = null;

/**
 * 解析可安全对外展示的构建标识：BUILD_SHA 环境变量优先 > 本地 git 短 SHA（进程级缓存）> 'unknown'。
 */
export function resolveSafeBuildId(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.BUILD_SHA?.trim();
  if (fromEnv && SAFE_BUILD_ID_RE.test(fromEnv)) return fromEnv;
  if (cachedGitBuildId !== null) return cachedGitBuildId;
  try {
    const sha = execSync('git rev-parse --short HEAD', {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1500,
    }).toString().trim();
    cachedGitBuildId = sha && SAFE_BUILD_ID_RE.test(sha) ? sha : 'unknown';
  } catch {
    cachedGitBuildId = 'unknown';
  }
  return cachedGitBuildId;
}

export type GracefulShutdownOptions = {
  label: string;
  server: {
    close: (cb: (err?: Error) => void) => void;
    closeIdleConnections?: () => void;
  };
  /** 关闭 HTTP 服务器之前/并行执行的后台工作器停止钩子。 */
  stopWorkers?: () => Promise<unknown> | void;
  /** HTTP 与工作器收尾后执行的数据库/资源断开钩子。 */
  disconnect?: () => Promise<unknown> | void;
  /** 所有停机收尾（含 disconnect）全部完成后、调用 exit(0) 之前执行的最终清理（如卸载未捕获拒绝保护）。 */
  onAfterShutdown?: () => void;
  /** 强制退出兜底超时（毫秒，默认 15000ms）。 */
  forceExitMs?: number;
  exit?: (code: number) => void;
  log?: (msg: string) => void;
  logError?: (msg: string) => void;
};

/**
 * 统一优雅停机处理器（SIGINT / SIGTERM 共用）：
 * 1) 幂等防重入；
 * 2) 启动 15s 强制退出兜底定时，防止长连接/SSE/卡死连接阻塞进程退出；
 * 3) 并行停止接收新连接（并关闭空闲 keep-alive 连接）与后台工作器；
 * 4) 收尾后断开数据库连接并退出。
 */
export function createGracefulShutdown(options: GracefulShutdownOptions): (signal?: string) => void {
  let stopping = false;
  const forceExitMs = options.forceExitMs ?? DEFAULT_GRACEFUL_SHUTDOWN_MS;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const log = options.log ?? ((msg: string) => console.log(msg));
  const logError = options.logError ?? ((msg: string) => console.error(msg));

  return (signal = 'SIGTERM') => {
    if (stopping) return;
    stopping = true;
    log(`[${options.label}] received ${signal}, shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
      logError(`[${options.label}] graceful shutdown timed out after ${forceExitMs}ms; forcing exit`);
      exit(1);
    }, forceExitMs);

    const closeServer = new Promise<void>((resolve) => {
      try {
        options.server.close((err) => {
          if (err) logError(`[${options.label}] http server close error: ${err.message}`);
          resolve();
        });
        if (typeof options.server.closeIdleConnections === 'function') {
          options.server.closeIdleConnections();
        }
      } catch (err) {
        logError(`[${options.label}] http server close threw: ${err instanceof Error ? err.message : String(err)}`);
        resolve();
      }
    });

    const stopWorkers = Promise.resolve()
      .then(() => options.stopWorkers?.())
      .catch((err) => {
        logError(`[${options.label}] worker stop error: ${err instanceof Error ? err.message : String(err)}`);
      });

    void Promise.allSettled([closeServer, stopWorkers])
      .then(async () => {
        try {
          await options.disconnect?.();
        } catch (err) {
          logError(`[${options.label}] disconnect error: ${err instanceof Error ? err.message : String(err)}`);
        }
      })
      .finally(() => {
        clearTimeout(forceTimer);
        try { options.onAfterShutdown?.(); } catch { /* ignore */ }
        log(`[${options.label}] shutdown complete`);
        exit(0);
      });
  };
}

/**
 * Public liveness/readiness probe for the main API. Deploy scripts read status / database / mode
 * (scripts/deploy/bambook-dev-release.sh, direct-dev.py). The endpoint is unauthenticated, so it only
 * returns state flags: database and TTS error text goes to the server log, never to the response.
 */
export function createHealthHandler(deps: HealthDeps): RequestHandler {
  const timeoutMs = deps.dbTimeoutMs ?? DEFAULT_HEALTH_DB_TIMEOUT_MS;
  return async (_req, res) => {
    const ttsPrewarm = deps.tts();
    if (ttsPrewarm?.error) console.error('[health] tts prewarm failed', formatSafeErrorWithUrls(ttsPrewarm.error));
    const health = {
        status: "ok",
        node: "PandaAI-Sovereign-Node-Prisma",
        timestamp: Date.now(),
        version: process.env.npm_package_version || '1.0.0',
        build: deps.build,
        authRequired: deps.authRequired,
        realtime: 'sse-in-process',
        database: 'ok',
        tts: ttsPrewarm
            ? {
                provider: ttsPrewarm.provider,
                prewarmOk: ttsPrewarm.ok,
                prewarmSkipped: ttsPrewarm.skipped,
                prewarmElapsedMs: ttsPrewarm.elapsedMs,
                prewarmAt: ttsPrewarm.at,
            }
            : { provider: process.env.BAMBOOK_TTS_PROVIDER || 'melo', prewarmOk: null },
    };
    try {
        await withHealthTimeout(deps.prisma.$queryRaw`SELECT 1`, timeoutMs, 'main API database check');
        res.json(health);
    } catch (error: unknown) {
        console.error('[health] database check failed', formatSafeErrorWithUrls(error));
        res.status(503).json({ ...health, status: 'error', database: 'unavailable' });
    }
  };
}
