import type http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import { assertMistProductionConfig } from '../auth/secretPolicy';
import { createGracefulShutdown } from '../healthRoute';
import { registerUnhandledRejectionGuard } from '../lib/asyncHandler';
import { attachPrismaSlowQueryLogger } from '../lib/requestTiming';
import { closeAiOutboundAgents } from '../ai/outboundProxy';
import { closePdfBrowser } from '../templates/pdf';
import { stopDailyBriefs } from './dailyBrief';
import { formatSafeErrorWithUrls } from './redactLogError';

const SERVER_ROOT = path.resolve(__dirname, '../..');

export function loadStandaloneEnv(root = SERVER_ROOT): void {
  // Load the existing server configuration before importing auth or Prisma.
  const explicitRuntime = Object.fromEntries(
    ['NODE_ENV', 'MIST_LOCAL_WORKSPACE', 'MIST_HOST', 'MIST_PORT'].flatMap((key) =>
      process.env[key] === undefined ? [] : [[key, process.env[key]!]],
    ),
  );
  dotenv.config({ path: path.join(root, '.env.local'), override: true });
  dotenv.config({ path: path.join(root, '.env') });
  Object.assign(process.env, explicitRuntime);
}

/**
 * 格式化可安全输出到日志的启动失败信息（附错误码，自动脱敏连接串密码与 Bearer 令牌）。
 */
export function formatSafeStartupError(error: unknown): { code: string; message: string } {
  const rawCode = typeof (error as any)?.code === 'string' && /^[A-Z0-9_]+$/.test((error as any).code)
    ? (error as any).code
    : 'MIST_STARTUP_FAILED';
  const safeMsg = formatSafeErrorWithUrls(error);
  return { code: rawCode, message: safeMsg || 'unknown error' };
}

/**
 * 启动前统一配置校验：端口合法性 + 生产环境 fail-fast（JWT_SECRET / 持久化目录 / 禁止开发开关）。
 */
export function validateStandaloneStartup(
  env: NodeJS.ProcessEnv = process.env,
  serverRoot = SERVER_ROOT,
): { port: number; host: string } {
  const port = Number(env.MIST_PORT || 8082);
  const host = env.MIST_HOST || '127.0.0.1';
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw Object.assign(new Error('Invalid MIST_PORT'), { code: 'INVALID_PORT' });
  }
  assertMistProductionConfig(env, { serverRoot });
  return { port, host };
}

export const STANDALONE_HTTP_TIMEOUTS = {
  keepAliveTimeout: 61_000,
  headersTimeout: 65_000,
  requestTimeout: 300_000,
} as const;

/**
 * 配置 HTTP 连接超时：保持 keepAliveTimeout < headersTimeout（避免反代连接复用竞态），
 * requestTimeout 仅约束请求体接收时长，为大文件上传留足余量且不中断 SSE 响应流。
 */
export function applyStandaloneHttpTimeouts(server: Pick<http.Server, 'keepAliveTimeout' | 'headersTimeout' | 'requestTimeout'>): void {
  server.keepAliveTimeout = STANDALONE_HTTP_TIMEOUTS.keepAliveTimeout;
  server.headersTimeout = STANDALONE_HTTP_TIMEOUTS.headersTimeout;
  server.requestTimeout = STANDALONE_HTTP_TIMEOUTS.requestTimeout;
}

export type StandaloneStopWorkersDeps = {
  closeActiveStreams: () => unknown;
  closeTaskStreams: () => unknown;
  closeIdleConnections?: () => void;
  stopVoice: () => void;
  stopMarketWorker: () => Promise<unknown> | unknown;
  stopMailReceiver: () => Promise<unknown> | unknown;
  stopPlatformTaskWorker: () => Promise<unknown> | unknown;
  stopAutomationWorker?: () => Promise<unknown> | unknown;
  stopDailyBriefs?: () => Promise<unknown> | unknown;
  closeAiOutboundAgents?: () => Promise<unknown> | unknown;
  closePdfBrowser: () => Promise<unknown> | unknown;
  /** 保留向后兼容；生产入口改由 createGracefulShutdown.onAfterShutdown 在 disconnect 后卸载。 */
  disposeUnhandledRejection?: () => void;
};

/**
 * Mist 独立入口停机收尾编排：
 * 先毫秒级排空全部活跃 SSE（`/assistant` 与任务事件流）及空闲 keep-alive 连接，
 * 避免活跃 SSE 拖满 server.close() 15s 超时触发 exit(1)，再依次停止后台 worker、出站连接池与 PDF 浏览器。
 */
export function createStandaloneStopWorkers(deps: StandaloneStopWorkersDeps): () => Promise<void> {
  return async () => {
    try { deps.closeActiveStreams(); } catch { /* ignore */ }
    try { deps.closeTaskStreams(); } catch { /* ignore */ }
    try { deps.closeIdleConnections?.(); } catch { /* ignore */ }
    deps.stopVoice();
    await Promise.allSettled([
      Promise.resolve().then(() => deps.stopMarketWorker()),
      Promise.resolve().then(() => deps.stopMailReceiver()),
      Promise.resolve().then(() => deps.stopPlatformTaskWorker()),
      Promise.resolve().then(() => deps.stopAutomationWorker?.()),
      Promise.resolve().then(() => deps.stopDailyBriefs?.()),
    ]);
    await Promise.resolve().then(() => deps.closeAiOutboundAgents?.()).catch(() => undefined);
    await deps.closePdfBrowser();
    deps.disposeUnhandledRejection?.();
  };
}

async function main() {
  const disposeUnhandledRejection = registerUnhandledRejectionGuard();
  loadStandaloneEnv(SERVER_ROOT);
  const { port, host } = validateStandaloneStartup(process.env, SERVER_ROOT);
  const { mistLocalRequested, assertMistLocalMode } = await import('./local');
  const { createMistServer } = await import('./server');
  const { closeActiveStreams } = await import('./route');
  const { platformTaskStream } = await import('./platformTaskStream');
  let disconnect: () => Promise<unknown>;
  let app: ReturnType<typeof createMistServer>;
  if (mistLocalRequested()) {
    assertMistLocalMode(host);
    app = createMistServer(undefined, { host });
    await app.locals.mistLocal.ready;
    disconnect = () => app.locals.mistLocal.database.$disconnect();
  } else {
    const { PrismaClient } = await import('@prisma/client');
    const prisma = new PrismaClient({
      log: [{ emit: 'event', level: 'query' }],
    });
    attachPrismaSlowQueryLogger(prisma as unknown as Parameters<typeof attachPrismaSlowQueryLogger>[0]);
    (await import('../audit/auditCompanyStamp')).installAuditCompanyStamp(prisma as any);
    app = createMistServer(prisma, { host });
    disconnect = () => prisma.$disconnect();
  }
  if (process.env.MIST_MAIL_RECEIVER_ENABLED !== '0') app.locals.mailReceiver.start();
  if (process.env.MIST_PLATFORM_AGENT_ENABLED !== '0') {
    app.locals.platformTaskWorker.start();
    app.locals.automationWorker.start();
    console.log('[platform-agent] started');
  }
  // Platform market reference quotes (Bank of China settlement rates, domestic spot materials) refresh daily via Exa MCP.
  app.locals.marketWorker.start();
  const server = app.listen(port, host, () => {
    console.log(`[mist] ${mistLocalRequested() ? 'local-file workspace' : 'workspace server'} listening on ${host}:${port}`);
  });
  applyStandaloneHttpTimeouts(server);
  const stopVoice = app.locals.voice.attach(server);
  const stop = createGracefulShutdown({
    label: 'mist',
    server,
    stopWorkers: createStandaloneStopWorkers({
      closeActiveStreams,
      closeTaskStreams: () => platformTaskStream.closeAll(),
      closeIdleConnections: () => {
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
      },
      stopVoice,
      stopMarketWorker: () => app.locals.marketWorker.stop(),
      stopMailReceiver: () => app.locals.mailReceiver.stop(),
      stopPlatformTaskWorker: () => app.locals.platformTaskWorker.stop(),
      stopAutomationWorker: () => app.locals.automationWorker?.stop(),
      stopDailyBriefs: () => stopDailyBriefs(),
      closeAiOutboundAgents: () => closeAiOutboundAgents(),
      closePdfBrowser,
    }),
    disconnect,
    onAfterShutdown: disposeUnhandledRejection,
  });
  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.once('uncaughtException', (error) => {
    const { code, message } = formatSafeStartupError(error);
    console.error(`[mist] uncaught exception [${code}]: ${message}`);
    void closePdfBrowser().finally(() => process.exit(1));
  });
}

const isDirectRun =
  typeof require !== 'undefined' && typeof module !== 'undefined'
    ? require.main === module
    : Boolean(process.argv[1] && /mist[\\/]standalone\.[tj]s$/.test(path.resolve(process.argv[1])));

if (isDirectRun) {
  void main().catch((error) => {
    const { code, message } = formatSafeStartupError(error);
    console.error(`[mist] startup failed [${code}]: ${message}`);
    process.exitCode = 1;
  });
}
