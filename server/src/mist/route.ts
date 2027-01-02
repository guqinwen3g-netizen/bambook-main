import { addToMap, mapNumber } from '../shared/numericMap';
import { TASK_ATTACHMENT_BYTES, TASK_ATTACHMENT_COUNT, type TaskAttachmentRef } from '../shared/mistTaskAttachments';
import { TASK_HISTORY_TURNS } from '../shared/mistTaskHistoryText';
import type { AgentTaskView } from '../shared/mistAgentTasks';
import { createPublicEntryHostGuard } from '../auth/publicEntryHostGuard';
import { withResponseLocale } from './responseLanguage';
import { Router, type Request, type Response, type NextFunction, type RequestHandler } from 'express';
import multer from 'multer';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { requireAuth, pickRequestToken } from '../auth/middleware';
import { CompanyAccessError } from '../auth/companyAccess';
import { isCurrentSessionRevoked } from '../auth/currentSessionRevocation';
import type { TokenPayload } from '../auth/service';
import { MistCommandError } from '../shared/mistWorkspacePure';
import { MistRepository, type MistContract } from './repository';
import { MistPrivateFiles, MIST_FILE_MAX_BYTES } from './files';
import type { ImagePreviewMode } from './imagePreview';
import { createSlidingWindowRateLimiter as createSharedSlidingWindowRateLimiter } from '../lib/slidingWindowRateLimiter';
import { MistApiError, fail } from './errors';
import { assertCurrentAccount } from './authority';
import {acquireAssistantUserSlot,getMistAssistantStatus,isAssistantFastContinuationBody,isAssistantLightweightAuthBody,runMistAssistant,type MistAssistantDependencies} from './assistant';
import {MAX_STREAM_BUFFER_CHARS,platformTaskStream,type PlatformTaskAbortReason}from './platformTaskStream';
import { analyzeEmail } from './mail/intelligence';
import { resolveActorChineseRoleLabels } from './xiaozhuPersona';
import { platformBusinessDate } from '../shared/mistPlatform';
import {runQuoteCostAdvisor} from './quoteCostAdvisor';
import { hasScope } from '../auth/permissionService';
import { codexSubscriptions, CodexSubscriptionError, PLATFORM_SUBJECT, personalSubject, type CodexSubscriptionService } from '../ai/codexSubscription';
import { platformProfileList } from '../ai/platformModel';
import { Semaphore } from '../ai/runtime';
import { platformProviders, PlatformProviderError, type PlatformProviderStore } from '../ai/platformProviders';
import type { MarketStore } from '../ai/marketQuotes';
import { resolveEnvProviderChain, testLlmProvider } from '../ai/llmProviders';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { resolveAuditActorId } from '../audit/routeAudit';
import { handleMcpMessage, isFileTextValidationError, taskMcpTools, MCP_BATCH_MAX, MCP_PROTOCOL_VERSIONS, MCP_SOURCE_RULES, type McpRepository } from './agentMcp';
import { AGENT_DELEGATION_HEADER, agentRouteAllowed, createAgentDelegation, isAgentActor, type AgentActor, type AgentDelegation } from './agentDelegation';
import { agentCatalog, agentGet, agentQuery, agentRelated } from './agentRead';
import {SERVICE_KEY_HEADER, personalIdentityId} from './agentIdentities';
import type { MistVoiceService } from './voice/service';
import { cleanVoicePageContext } from './voice/protocol';
import { publicEntryForHost, publicOriginAllowed, samePublicOrigin } from '../shared/bambookPublicOrigins';
import { responseLocale } from './responseLanguage';
import type { PlatformVoiceStore } from '../ai/platformVoice';
import { TASK_HEADER, TASK_CONTROL_HEADER } from './agentTasks';
import { validConversationId } from './agentConversations';
import type { MistMailReceiver } from './mail/receiverWorker';
import { MistMailService } from './mail/service';
import { MistMailCredentials } from './mail/credentials';
import type { MailTransport } from './mail/transport';
/** 服务端模式：委托签名密钥从 JWT 密钥派生（生产环境严禁回退公开默认常量）；还原的执行者没有任何权限，仓储会在事务里重新加载真实账号。 */
const DEV_DELEGATION_FALLBACK_SECRET = 'change-me-in-production-at-least-32-chars';
export function defaultAgentDelegation(): AgentDelegation {
  return createAgentDelegation({
    rootSecret: () => {
      const configured = process.env.JWT_SECRET?.trim() ?? '';
      if (configured && configured !== DEV_DELEGATION_FALLBACK_SECRET) return configured;
      if (process.env.NODE_ENV === 'production') {
        throw new MistApiError('SERVER_MISCONFIGURED', '生产环境未配置有效的 JWT_SECRET，拒绝使用默认委托签名密钥', 500);
      }
      return DEV_DELEGATION_FALLBACK_SECRET;
    },
    resolve: userId => ({ userId, roles: [], permissions: [], departmentIds: [], authorizationLoaded: true }),
  });
}
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
export function exactBody(body: unknown, allowed: string[]) {
  if (!isPlainObject(body) || Object.keys(body).some(key => key === '__proto__' || key === 'constructor' || key === 'prototype' || !allowed.includes(key))) fail('INVALID_INPUT', '请求字段无效；身份只能来自登录会话', 400);
  return body as Record<string, any>;
}
export function createSlidingWindowRateLimiter(opts: { maxPerWindow: number; windowMs: number; maxTrackedKeys: number; code: string; message: string }) {
  const limiter = createSharedSlidingWindowRateLimiter({
    maxPerWindow: opts.maxPerWindow,
    windowMs: opts.windowMs,
    maxTrackedKeys: opts.maxTrackedKeys,
  });
  return {
    trackedKeys: limiter.trackedKeys,
    check(userId: string, weight = 1) {
      const verdict = limiter.check(userId, weight);
      if (!verdict.ok) {
        const error = new MistApiError(opts.code, opts.message, 429) as MistApiError & { retryAfterSeconds?: number };
        error.retryAfterSeconds = verdict.retryAfterSeconds;
        throw error;
      }
    },
  };
}
const KNOWN_SAFE_PROVIDER_TEST_MESSAGES = new Set([
  '模型服务认证失败，请检查密钥配置',
  '模型接口地址或模型标识不可用，请检查接口地址与模型配置',
  '模型服务请求频率受限或额度不足，请稍后重试',
  '请求内容超出模型上下文长度限制',
  '模型服务拒绝了请求参数，请检查模型配置',
  '连接模型服务超时，请检查网络或服务地址',
  '连接模型服务超时，请稍后重试',
  '模型服务暂时不可用，请稍后重试',
  '模型服务请求失败，请检查服务配置或稍后重试',
  '无法解析接口域名，请检查接口地址是否正确',
  '无法连接到模型服务，请检查服务地址与网络设置',
  '模型服务返回内容过大，请缩小输入后重试',
  '模型服务未返回有效内容，请稍后重试',
  '接口地址不是有效网址',
  '生产环境接口地址须使用 https',
  '生产环境禁止配置内网或本机地址作为 AI 接口地址',
  '无法解析 AI 接口域名',
]);
function isTrustedPublicError(error: unknown): error is { code: string; status: number; message: string; retryAfterSeconds?: number } {
  if (error instanceof MistApiError) return true;
  const trustedClientClass =
    error instanceof MistCommandError ||
    error instanceof CompanyAccessError ||
    error instanceof CodexSubscriptionError ||
    error instanceof PlatformProviderError;
  if (!trustedClientClass) return false;
  const status = Number(error.status);
  return typeof error.code === 'string' && Number.isInteger(status) && status >= 400 && status < 500;
}
function publicError(res: Response, error: any) {
  const known = isTrustedPublicError(error);
  const status = known ? Number(error.status) : 500;
  const retryAfter = Number(error?.retryAfterSeconds);
  if (status === 429 && Number.isFinite(retryAfter) && retryAfter > 0) {
    res.setHeader('Retry-After', String(Math.ceil(retryAfter)));
  }
  res.status(status).json({ ok: false, error: { code: known ? error.code : 'MIST_REQUEST_FAILED', message: known ? error.message : '公司操作未完成，请查询原请求回执或稍后重试' } });
}
/** 统一生成附件下载 Content-Disposition：同时提供清洗后的 ASCII filename 兜底与严格转义的 RFC 5987 filename*。 */
export function attachmentDisposition(name: string): string {
  const normalized = String(name ?? '')
    .replace(/[\x00-\x1f\x7f]+/g, '')
    .replace(/[\\/]+/g, '_')
    .trim();
  const effective = normalized || 'download';
  const rfc5987 = encodeURIComponent(effective).replace(/['()*]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());

  const dot = effective.lastIndexOf('.');
  const rawStem = dot > 0 ? effective.slice(0, dot) : effective;
  const rawExt = dot > 0 ? effective.slice(dot + 1) : '';
  const safeExt = rawExt.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16);

  const safeStem = rawStem
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\x00-\x1f\x7f"\\/;]/g, '_')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/_+/g, '_')
    .replace(/^[\s._-]+|[\s._-]+$/g, '');

  const asciiName = safeStem
    ? (safeExt ? `${safeStem}.${safeExt}` : safeStem)
    : (safeExt ? `download.${safeExt}` : 'download');

  return `attachment; filename="${asciiName}"; filename*=UTF-8''${rfc5987}`;
}
/**
 * 通用 MCP 客户端多只支持 `Authorization: Bearer`：仅在 /mcp 上，把可识别的 Agent 凭据转成对应的专用头。
 * 本人登录令牌（三段 JWT）与其他格式保持原样，照常走本人认证。
 */
export function bearerAsAgentCredential(req: Request) {
  if (!/^\/mcp\/?$/.test(req.path) || [AGENT_DELEGATION_HEADER, SERVICE_KEY_HEADER, TASK_HEADER, TASK_CONTROL_HEADER].some(h => req.headers[h] !== undefined)) return;
  const match = /^Bearer\s+([A-Za-z0-9._-]{16,4096})\s*$/i.exec(req.get('authorization') ?? '');
  if (!match) return;
  const token = match[1];
  const target = token.startsWith('bma1_')
    ? SERVICE_KEY_HEADER
    : token.startsWith('bmc1_')
      ? TASK_CONTROL_HEADER
      : token.startsWith('bmt1_')
        ? TASK_HEADER
        : /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
          ? AGENT_DELEGATION_HEADER
          : undefined;
  if (!target) return;
  req.headers[target] = token; delete req.headers.authorization;
}
export const DEFAULT_SSE_MAX_PER_USER = 10;
export const DEFAULT_SSE_MAX_GLOBAL = 200;
export const DEFAULT_SSE_HEARTBEAT_MS = 15_000;
export const DEFAULT_SSE_DRAIN_TIMEOUT_MS = 15_000;

export type MistRouterRateLimits = {
  windowMs?: number;
  assistantMaxPerMin?: number;
  quoteAdvisorMaxPerMin?: number;
  emailAnalyzeMaxPerMin?: number;
  fileUploadMaxPerMin?: number;
  fileDownloadMaxPerMin?: number;
  mcpMaxPerMin?: number;
  mcpUserMaxPerMin?: number;
  agentReadMaxPerMin?: number;
  agentAuditMaxPerMin?: number;
  pdfPreviewMaxPerMin?: number;
  agentTaskMaxPerMin?: number;
  agentConnectionMaxPerMin?: number;
  agentIssueMaxPerMin?: number;
  agentAuthFailMaxPerMin?: number;
  voiceSessionMaxPerMin?: number;
  uploadMaxConcurrentGlobal?: number;
  uploadMaxConcurrentPerUser?: number;
  mailSendMaxPerMin?: number;
  mailSyncMaxPerMin?: number;
  providerTestMaxPerMin?: number;
  subscriptionLoginMaxPerMin?: number;
  dailyBriefMaxPerMin?: number;
  dailyBriefRefreshMaxPerMin?: number;
  automationTestRunMaxPerMin?: number;
  maxTrackedKeys?: number;
  sseMaxPerUser?: number;
  sseMaxGlobal?: number;
};

type SseStreamLimits = {
  maxPerUser: number;
  maxGlobal: number;
};

type ActiveSseStream = {
  res: Response;
  userKey: string;
  close: () => void;
};

const activeSseStreams = new Set<ActiveSseStream>();
const activeSseByUser = new Map<string, number>();

function normalizeSseLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.max(1, Math.floor(value));
}

function incrementUserStreamCount(userKey: string) {
  addToMap(activeSseByUser, userKey, 1);
}

function decrementUserStreamCount(userKey: string) {
  const current = mapNumber(activeSseByUser, userKey);
  if (current <= 1) activeSseByUser.delete(userKey);
  else activeSseByUser.set(userKey, current - 1);
}

function isResponseClosed(res: Response): boolean {
  return Boolean(res.writableEnded || res.destroyed || (res as { closed?: boolean }).closed || res.socket?.destroyed);
}

function assertSseStreamCapacity(userKey: string, limits: SseStreamLimits) {
  if (limits.maxPerUser > 0 && (activeSseByUser.get(userKey) ?? 0) >= limits.maxPerUser) {
    const error = new MistApiError(
      'MIST_SSE_USER_LIMIT_EXCEEDED',
      '当前实时连接过多，请关闭部分页面后重试',
      429,
    ) as MistApiError & { retryAfterSeconds?: number };
    error.retryAfterSeconds = 5;
    throw error;
  }
  if (limits.maxGlobal > 0 && activeSseStreams.size >= limits.maxGlobal) {
    const error = new MistApiError(
      'MIST_SSE_GLOBAL_LIMIT_EXCEEDED',
      '当前实时连接已达上限，请稍后重试',
      429,
    ) as MistApiError & { retryAfterSeconds?: number };
    error.retryAfterSeconds = 5;
    throw error;
  }
}

function trackActiveSseStream(
  res: Response,
  hooks: {
    userKey: string;
    limits?: SseStreamLimits;
    onCleanup: () => void;
    onForceClose?: () => void;
  },
): (() => void) | null {
  if (isResponseClosed(res)) {
    try { hooks.onCleanup(); } catch { /* ignore */ }
    return null;
  }
  if (hooks.limits) {
    assertSseStreamCapacity(hooks.userKey, hooks.limits);
  }
  let settled = false;
  const socket = res.socket;
  const detachListeners = () => {
    res.off('close', untrack);
    res.off('finish', untrack);
    res.off('error', untrack);
    socket?.off('close', untrack);
    socket?.off('error', untrack);
  };
  const untrack = () => {
    if (settled) return;
    settled = true;
    activeSseStreams.delete(entry);
    decrementUserStreamCount(hooks.userKey);
    detachListeners();
    try { hooks.onCleanup(); } catch { /* 单个连接清理异常不影响其他流 */ }
  };
  const entry: ActiveSseStream = {
    res,
    userKey: hooks.userKey,
    close: () => {
      if (settled) return;
      settled = true;
      activeSseStreams.delete(entry);
      decrementUserStreamCount(hooks.userKey);
      detachListeners();
      try { hooks.onCleanup(); } catch { /* ignore */ }
      try { hooks.onForceClose?.(); } catch { /* ignore */ }
      try {
        if (!res.writableEnded && !res.destroyed) res.end();
      } catch { /* ignore socket close error */ }
    },
  };
  activeSseStreams.add(entry);
  incrementUserStreamCount(hooks.userKey);
  res.once('close', untrack);
  res.once('finish', untrack);
  res.once('error', untrack);
  socket?.once('close', untrack);
  socket?.once('error', untrack);
  return untrack;
}

type SseWriterEvent = 'reset' | 'delta' | 'status' | 'done' | 'error';

type SseBackpressureWriter = {
  isClosed: () => boolean;
  isBackpressured: () => boolean;
  hasPendingTerminal: () => boolean;
  writeRaw: (payload: string) => boolean;
  send: (event: SseWriterEvent, data: unknown) => void;
  queueTerminal: (event: 'done' | 'error', data: unknown) => void;
  endWithEvent: (event: 'done' | 'error', data: unknown) => void;
  cleanup: () => void;
  close: (destroy?: boolean) => void;
};

function createSseBackpressureWriter(
  res: Response,
  options: {
    drainTimeoutMs: number;
    maxBufferChars?: number;
    doneCarriesFullResult?: boolean;
    onCleanup?: () => void;
  },
): SseBackpressureWriter {
  const maxBufferChars = options.maxBufferChars ?? MAX_STREAM_BUFFER_CHARS;
  let closed = false;
  let backpressured = false;
  let pendingReset = false;
  let pendingResetData: unknown = {};
  let pendingDelta = '';
  let pendingStatus: string | undefined;
  let pendingTerminal: { event: 'done' | 'error'; data: unknown } | undefined;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let onDrain: (() => void) | undefined;

  const pendingResetSize = () => (pendingReset ? JSON.stringify(pendingResetData ?? {}).length : 0);
  const pendingStatusSize = () => (pendingStatus !== undefined ? pendingStatus.length : 0);
  const pendingTerminalSize = () => (pendingTerminal !== undefined ? JSON.stringify(pendingTerminal.data ?? {}).length : 0);

  const clearDrainWait = () => {
    if (drainTimer !== undefined) {
      clearTimeout(drainTimer);
      drainTimer = undefined;
    }
    if (onDrain) {
      res.off('drain', onDrain);
      onDrain = undefined;
    }
  };

  const cleanup = () => {
    if (closed) return;
    closed = true;
    backpressured = false;
    clearDrainWait();
    pendingReset = false;
    pendingResetData = {};
    pendingDelta = '';
    pendingStatus = undefined;
    pendingTerminal = undefined;
    options.onCleanup?.();
  };

  const close = (destroy = false) => {
    const wasClosed = closed;
    cleanup();
    if (wasClosed) return;
    try {
      if (destroy) {
        if (!res.destroyed) res.destroy();
      } else if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    } catch { /* ignore socket close error */ }
  };

  const armBackpressure = () => {
    if (closed || backpressured) return;
    backpressured = true;
    drainTimer = setTimeout(() => {
      close(true);
    }, options.drainTimeoutMs);
    drainTimer.unref?.();
    onDrain = () => {
      clearDrainWait();
      backpressured = false;
      flushPending();
    };
    res.once('drain', onDrain);
  };

  const writeRaw = (payload: string): boolean => {
    if (closed || isResponseClosed(res)) {
      cleanup();
      return false;
    }
    try {
      const ok = res.write(payload);
      if (!ok) armBackpressure();
      return ok;
    } catch {
      close(true);
      return false;
    }
  };

  const flushPending = () => {
    if (closed || backpressured || isResponseClosed(res)) return;
    if (pendingReset) {
      const payload = pendingResetData;
      pendingReset = false;
      pendingResetData = {};
      if (!writeRaw(`event: reset\ndata: ${JSON.stringify(payload ?? {})}\n\n`)) return;
    }
    if (pendingDelta) {
      const chunk = pendingDelta;
      pendingDelta = '';
      if (!writeRaw(`event: delta\ndata: ${JSON.stringify({ chunk })}\n\n`)) return;
    }
    if (pendingStatus !== undefined) {
      const label = pendingStatus;
      pendingStatus = undefined;
      if (!writeRaw(`event: status\ndata: ${JSON.stringify({ label })}\n\n`)) return;
    }
    if (pendingTerminal !== undefined) {
      const terminal = pendingTerminal;
      pendingTerminal = undefined;
      writeRaw(`event: ${terminal.event}\ndata: ${JSON.stringify(terminal.data)}\n\n`);
      close();
    }
  };

  const bufferTerminal = (event: 'done' | 'error', data: unknown) => {
    const payload = data && typeof data === 'object' ? data : {};
    const payloadLen = JSON.stringify(payload).length;
    if (pendingResetSize() + pendingDelta.length + pendingStatusSize() + payloadLen > maxBufferChars) {
      if (event === 'done' && options.doneCarriesFullResult) {
        // done carries the complete result; drop redundant reset/delta/status before failing.
        pendingReset = false;
        pendingResetData = {};
        pendingDelta = '';
        pendingStatus = undefined;
      }
      if (pendingResetSize() + pendingDelta.length + pendingStatusSize() + payloadLen > maxBufferChars) {
        close(true);
        return;
      }
    }
    pendingTerminal = { event, data: payload };
  };

  const send = (event: SseWriterEvent, data: unknown) => {
    if (closed || isResponseClosed(res)) return;
    if (backpressured) {
      if (event === 'reset') {
        const nextResetData = data && typeof data === 'object' ? data : {};
        const nextResetLen = JSON.stringify(nextResetData).length;
        if (nextResetLen + pendingTerminalSize() > maxBufferChars) {
          close(true);
          return;
        }
        pendingReset = true;
        pendingResetData = nextResetData;
        pendingDelta = '';
        pendingStatus = undefined;
      } else if (event === 'delta') {
        const chunk = typeof (data as { chunk?: unknown })?.chunk === 'string' ? (data as { chunk: string }).chunk : '';
        if (!chunk) return;
        pendingStatus = undefined;
        if (pendingResetSize() + pendingDelta.length + chunk.length + pendingTerminalSize() > maxBufferChars) {
          close(true);
          return;
        }
        pendingDelta += chunk;
      } else if (event === 'status') {
        const label = typeof (data as { label?: unknown })?.label === 'string' ? (data as { label: string }).label : '';
        if (pendingResetSize() + pendingDelta.length + label.length + pendingTerminalSize() > maxBufferChars) {
          close(true);
          return;
        }
        pendingStatus = label;
      } else if (event === 'done' || event === 'error') {
        bufferTerminal(event, data);
      }
      return;
    }
    writeRaw(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const queueTerminal = (event: 'done' | 'error', data: unknown) => {
    if (closed || isResponseClosed(res)) return;
    bufferTerminal(event, data);
  };

  const endWithEvent = (event: 'done' | 'error', data: unknown) => {
    if (closed || isResponseClosed(res)) return;
    if (backpressured) {
      bufferTerminal(event, data);
      return;
    }
    send(event, data);
    close();
  };

  return {
    isClosed: () => closed,
    isBackpressured: () => backpressured,
    hasPendingTerminal: () => pendingTerminal !== undefined,
    writeRaw,
    send,
    queueTerminal,
    endWithEvent,
    cleanup,
    close,
  };
}

/**
 * 优雅停机阶段调用：立即清理全部活跃 SSE 心跳/订阅、中止在途流式模型请求并结束 HTTP 响应，
 * 防止活跃长连接阻塞 server.close() 拖满停机超时。
 */
export function closeActiveStreams(): number {
  const entries = Array.from(activeSseStreams);
  for (const entry of entries) {
    entry.close();
  }
  return entries.length;
}

export function getActiveStreamCount(): number {
  return activeSseStreams.size;
}

export function getUserActiveStreamCount(userKey: string): number {
  return activeSseByUser.get(userKey) ?? 0;
}

export function createMistRouter(options: { prisma?: any; voice?: MistVoiceService; voiceSettings?: PlatformVoiceStore; marketStore?: MarketStore; platformProviders?: PlatformProviderStore; filesRoot?: string; repository?: MistRepository; contract?: MistContract; authenticate?: RequestHandler; subscriptions?: CodexSubscriptionService; mail?: MistMailService; mailReceiver?: MistMailReceiver; mailTransport?: MailTransport; mailCredentialsRoot?: string; delegation?: AgentDelegation; delegationGuard?: (req: Request) => void; rateLimits?: MistRouterRateLimits; assistantDeps?: MistAssistantDependencies; sseHeartbeatMs?: number; sseDrainTimeoutMs?: number; checkSessionRevoked?: (actor: TokenPayload, req: Request) => Promise<boolean> }) {
  const repository = options.repository ?? new MistRepository(options.prisma, options.contract ?? require('../shared/mistWorkspace') as MistContract, new MistPrivateFiles(options.filesRoot ?? path.resolve(__dirname, '../../private/mist-files')));
  const router = Router();
  const workspaceReads = new Map<string, { lane: Semaphore; pending: number }>();
  const RATE_WINDOW_MS = options.rateLimits?.windowMs ?? 60_000;
  const MAX_TRACKED_KEYS = Math.max(1, Math.floor(options.rateLimits?.maxTrackedKeys ?? 5_000));
  const sseLimits: SseStreamLimits = {
    maxPerUser: normalizeSseLimit(options.rateLimits?.sseMaxPerUser, DEFAULT_SSE_MAX_PER_USER),
    maxGlobal: normalizeSseLimit(options.rateLimits?.sseMaxGlobal, DEFAULT_SSE_MAX_GLOBAL),
  };
  const sseHeartbeatMs = options.sseHeartbeatMs !== undefined && Number.isFinite(options.sseHeartbeatMs) && options.sseHeartbeatMs > 0
    ? Math.max(10, Math.floor(options.sseHeartbeatMs))
    : DEFAULT_SSE_HEARTBEAT_MS;
  const sseDrainTimeoutMs = options.sseDrainTimeoutMs !== undefined && Number.isFinite(options.sseDrainTimeoutMs) && options.sseDrainTimeoutMs > 0
    ? Math.max(10, Math.floor(options.sseDrainTimeoutMs))
    : DEFAULT_SSE_DRAIN_TIMEOUT_MS;
  const checkSessionRevoked = async (currentActor: TokenPayload, req: Request, requestToken: string): Promise<boolean> => {
    if (isAgentActor(currentActor)) return false;
    if (options.checkSessionRevoked) return Boolean(await options.checkSessionRevoked(currentActor, req));
    if (options.prisma && typeof options.prisma.authSessionRevocation?.findUnique === 'function') {
      return isCurrentSessionRevoked(options.prisma, currentActor, requestToken || undefined);
    }
    return false;
  };
  const notifyTaskStopped = (workspaceId: string, taskId: string, reason: PlatformTaskAbortReason) => {
    platformTaskStream.abort(`${workspaceId}:${taskId}`, reason);
  };
  const createBoundedUserRateLimiter = (maxPerWindow: number, code: string, message: string) => {
    const limiter = createSlidingWindowRateLimiter({
      maxPerWindow,
      windowMs: RATE_WINDOW_MS,
      maxTrackedKeys: MAX_TRACKED_KEYS,
      code,
      message,
    });
    return (userId: string, weight = 1) => limiter.check(userId, weight);
  };
  const checkAssistantRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.assistantMaxPerMin ?? 20,
    'MIST_ASSISTANT_RATE_LIMITED',
    '小竹提问过于频繁，请稍后再试',
  );
  const checkQuoteAdvisorRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.quoteAdvisorMaxPerMin ?? 30,
    'MIST_QUOTE_ADVISOR_RATE_LIMITED',
    '报价成本分析请求过于频繁，请稍后再试',
  );
  const checkEmailAnalyzeRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.emailAnalyzeMaxPerMin ?? 30,
    'MIST_EMAIL_ANALYZE_RATE_LIMITED',
    '邮件智能分析请求过于频繁，请稍后再试',
  );
  const checkFileUploadRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.fileUploadMaxPerMin ?? 60,
    'MIST_FILE_UPLOAD_RATE_LIMITED',
    '文件上传过于频繁，请稍后再试',
  );
  const checkFileDownloadRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.fileDownloadMaxPerMin ?? 240,
    'MIST_FILE_DOWNLOAD_RATE_LIMITED',
    '附件读取过于频繁，请稍后再试',
  );
  const mcpMaxPerMin = options.rateLimits?.mcpMaxPerMin ?? 120;
  const checkMcpRateLimit = createBoundedUserRateLimiter(
    mcpMaxPerMin,
    'MIST_MCP_RATE_LIMITED',
    'MCP 请求过于频繁，请稍后再试',
  );
  const checkMcpUserRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.mcpUserMaxPerMin ?? (mcpMaxPerMin === 0 ? 0 : mcpMaxPerMin * 3),
    'MIST_MCP_RATE_LIMITED',
    'MCP 请求过于频繁，请稍后再试',
  );
  const checkAgentReadRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.agentReadMaxPerMin ?? 240,
    'MIST_AGENT_READ_RATE_LIMITED',
    '工作助手读取请求过于频繁，请稍后再试',
  );
  const checkAgentAuditRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.agentAuditMaxPerMin ?? 120,
    'MIST_AGENT_AUDIT_RATE_LIMITED',
    '操作审计查询过于频繁，请稍后再试',
  );
  const checkPdfPreviewRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.pdfPreviewMaxPerMin ?? 15,
    'MIST_PDF_PREVIEW_RATE_LIMITED',
    '单据预览请求过于频繁，请稍后再试',
  );
  const checkAgentTaskRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.agentTaskMaxPerMin ?? 120,
    'MIST_AGENT_TASK_RATE_LIMITED',
    '任务操作请求过于频繁，请稍后再试',
  );
  const checkAgentConnectionRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.agentConnectionMaxPerMin ?? 60,
    'MIST_AGENT_CONNECTION_RATE_LIMITED',
    '连接管理请求过于频繁，请稍后再试',
  );
  const checkAgentIssueRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.agentIssueMaxPerMin ?? 60,
    'MIST_AGENT_ISSUE_RATE_LIMITED',
    '密钥签发请求过于频繁，请稍后再试',
  );
  const agentAuthFailMaxPerMin = options.rateLimits?.agentAuthFailMaxPerMin ?? 30;
  const agentAuthFailTimestamps = new Map<string, number[]>();
  const clientIpKey = (req: Request): string => {
    const raw = (typeof req.ip === 'string' && req.ip.trim()) ? req.ip.trim() : (req.socket?.remoteAddress || 'unknown');
    return `ip:${raw.slice(0, 128)}`;
  };
  const pruneAgentAuthFailures = (key: string, now: number): number[] => {
    const list = agentAuthFailTimestamps.get(key);
    if (!list) return [];
    const cutoff = now - RATE_WINDOW_MS;
    const fresh = list.filter(ts => ts > cutoff);
    if (fresh.length === 0) agentAuthFailTimestamps.delete(key);
    else agentAuthFailTimestamps.set(key, fresh);
    return fresh;
  };
  const assertAgentAuthFailAllowed = (req: Request) => {
    if (agentAuthFailMaxPerMin <= 0) return;
    const now = Date.now();
    const key = clientIpKey(req);
    const fresh = pruneAgentAuthFailures(key, now);
    if (fresh.length >= agentAuthFailMaxPerMin) {
      const retryAfterSeconds = Math.max(1, Math.ceil((fresh[0] + RATE_WINDOW_MS - now) / 1000));
      const error = new MistApiError('MIST_AGENT_AUTH_RATE_LIMITED', 'Agent 凭据验证失败过多，请稍后再试', 429) as MistApiError & { retryAfterSeconds?: number };
      error.retryAfterSeconds = retryAfterSeconds;
      throw error;
    }
  };
  const recordAgentAuthFailure = (req: Request) => {
    if (agentAuthFailMaxPerMin <= 0) return;
    const now = Date.now();
    const key = clientIpKey(req);
    const fresh = pruneAgentAuthFailures(key, now);
    if (!agentAuthFailTimestamps.has(key) && agentAuthFailTimestamps.size >= MAX_TRACKED_KEYS) {
      const oldestKey = agentAuthFailTimestamps.keys().next().value;
      if (oldestKey !== undefined) agentAuthFailTimestamps.delete(oldestKey);
    }
    fresh.push(now);
    agentAuthFailTimestamps.delete(key);
    agentAuthFailTimestamps.set(key, fresh);
  };
  const REVOKED_MCP_SESSION_TTL_MS = 15 * 60_000;
  const revokedMcpSessions = new Map<string, number>();
  const mcpSessionHash = (session: string) => createHash('sha256').update(session).digest('hex');
  const revokeMcpSession = (session: string) => {
    const now = Date.now();
    for (const [k, exp] of revokedMcpSessions) {
      if (now >= exp) revokedMcpSessions.delete(k);
    }
    if (revokedMcpSessions.size >= MAX_TRACKED_KEYS) {
      const oldest = revokedMcpSessions.keys().next().value;
      if (oldest !== undefined) revokedMcpSessions.delete(oldest);
    }
    const key = mcpSessionHash(session);
    revokedMcpSessions.delete(key);
    revokedMcpSessions.set(key, now + REVOKED_MCP_SESSION_TTL_MS);
  };
  const isMcpSessionRevoked = (session: unknown): boolean => {
    if (typeof session !== 'string' || !session) return false;
    const key = mcpSessionHash(session);
    const exp = revokedMcpSessions.get(key);
    if (exp === undefined) return false;
    if (Date.now() >= exp) {
      revokedMcpSessions.delete(key);
      return false;
    }
    return true;
  };
  const checkVoiceSessionRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.voiceSessionMaxPerMin ?? 20,
    'MIST_VOICE_RATE_LIMITED',
    '语音连接请求过于频繁，请稍后再试',
  );
  const uploadMaxGlobal = normalizeSseLimit(options.rateLimits?.uploadMaxConcurrentGlobal, 4);
  const uploadMaxPerUser = normalizeSseLimit(options.rateLimits?.uploadMaxConcurrentPerUser, 2);
  let activeUploadsGlobal = 0;
  const activeUploadsByUser = new Map<string, number>();
  const acquireUploadSlot = (userId: string): (() => void) => {
    const userCount = mapNumber(activeUploadsByUser, userId);
    if ((uploadMaxGlobal > 0 && activeUploadsGlobal >= uploadMaxGlobal) || (uploadMaxPerUser > 0 && userCount >= uploadMaxPerUser)) {
      const error = new MistApiError('MIST_UPLOAD_BUSY', '当前上传请求过多，请稍后重试', 429) as MistApiError & { retryAfterSeconds?: number };
      error.retryAfterSeconds = 2;
      throw error;
    }
    activeUploadsGlobal++;
    activeUploadsByUser.set(userId, userCount + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeUploadsGlobal = Math.max(0, activeUploadsGlobal - 1);
      const currentCount = mapNumber(activeUploadsByUser, userId);
      if (currentCount <= 1) activeUploadsByUser.delete(userId);
      else activeUploadsByUser.set(userId, currentCount - 1);
    };
  };
  const checkMailSendRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.mailSendMaxPerMin ?? 30,
    'MIST_MAIL_SEND_RATE_LIMITED',
    '邮件外发过于频繁，请稍后再试',
  );
  const checkMailSyncRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.mailSyncMaxPerMin ?? 20,
    'MIST_MAIL_SYNC_RATE_LIMITED',
    '手动同步邮件过于频繁，请稍后再试',
  );
  const checkProviderTestRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.providerTestMaxPerMin ?? 10,
    'MIST_PROVIDER_TEST_RATE_LIMITED',
    '模型连接测试过于频繁，请稍后再试',
  );
  const checkSubscriptionLoginRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.subscriptionLoginMaxPerMin ?? 10,
    'MIST_SUBSCRIPTION_LOGIN_RATE_LIMITED',
    '订阅登录请求过于频繁，请稍后再试',
  );
  const checkDailyBriefRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.dailyBriefMaxPerMin ?? 30,
    'MIST_DAILY_BRIEF_RATE_LIMITED',
    '今日简报读取过于频繁，请稍后再试',
  );
  const checkDailyBriefRefreshRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.dailyBriefRefreshMaxPerMin ?? 6,
    'MIST_DAILY_BRIEF_REFRESH_RATE_LIMITED',
    '今日简报刷新过于频繁，请稍后再试',
  );
  const checkAutomationTestRunRateLimit = createBoundedUserRateLimiter(
    options.rateLimits?.automationTestRunMaxPerMin ?? 10,
    'MIST_AUTOMATION_TEST_RUN_RATE_LIMITED',
    '自动规则试跑过于频繁，请稍后再试',
  );
  const authenticate = options.authenticate ?? requireAuth;
  const delegation = options.delegation ?? defaultAgentDelegation();
  const mcpBodyItems = (body: unknown): Array<Record<string, any>> => {
    if (Array.isArray(body)) {
      if (body.length > MCP_BATCH_MAX) return [];
      return body.filter((item): item is Record<string, any> => !!item && typeof item === 'object' && !Array.isArray(item));
    }
    return body && typeof body === 'object' ? [body as Record<string, any>] : [];
  };
  const isInitializeMcpBody = (body: unknown): boolean => {
    if (!body || typeof body !== 'object') return false;
    if (Array.isArray(body)) {
      if (body.length === 0 || body.length > MCP_BATCH_MAX) return false;
      const items = mcpBodyItems(body);
      if (items.length !== body.length) return false;
      let hasInit = false;
      for (const item of items) {
        if (item.method === 'initialize') {
          hasInit = true;
          continue;
        }
        // 仅允许 initialize 与纯通知同批；任何非 initialize 请求项或 tools/call 均不得借 batch 豁免协议版本头校验。
        if (item.id !== undefined || item.method === 'tools/call' || typeof item.method !== 'string') return false;
      }
      return hasInit;
    }
    return (body as { method?: unknown }).method === 'initialize';
  };
  const actor = (req: Request) => (req as Request & { actor: TokenPayload }).actor;
  const applyMcpRateLimit = (req: Request, currentActor: TokenPayload | undefined = actor(req), weightOverride?: number) => {
    if (!currentActor?.userId) fail('UNAUTHORIZED', '请先登录', 401);
    const weight = weightOverride ?? (Array.isArray(req.body) ? Math.max(1, req.body.length) : 1);
    const hasAgentSession = isAgentActor(currentActor) && !!currentActor.agentSessionId;
    if (hasAgentSession) {
      checkMcpRateLimit(`agent:${currentActor.agentSessionId}`, weight);
    } else {
      checkMcpRateLimit(`user:${currentActor.userId}`, weight);
    }
    checkMcpUserRateLimit(`user:${currentActor.userId}`, weight);
    return currentActor;
  };
  const applyAgentReadRateLimit = (req: Request) => {
    const currentActor = actor(req);
    if (!currentActor?.userId) fail('UNAUTHORIZED', '请先登录', 401);
    checkAgentReadRateLimit(`user:${currentActor.userId}`);
    return currentActor;
  };
  const applyUserRateLimit = (req: Request, limiter: (key: string) => void) => {
    const currentActor = actor(req);
    if (!currentActor?.userId) fail('UNAUTHORIZED', '请先登录', 401);
    limiter(`user:${currentActor.userId}`);
    return currentActor;
  };
  const checkMcpProtocol = (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'POST' && isInitializeMcpBody(req.body)) return;
    const protocol = req.headers['mcp-protocol-version'];
    if (protocol !== undefined && (typeof protocol !== 'string' || !MCP_PROTOCOL_VERSIONS.includes(protocol))) fail('MCP_PROTOCOL_UNSUPPORTED', '不支持该 MCP 协议版本，请重新连接', 400);
  };
  const isOversizedMcpBatch = (req: Request) => req.method === 'POST' && /^\/mcp\/?$/.test(req.path) && Array.isArray(req.body) && req.body.length > MCP_BATCH_MAX;
  const rejectOversizedMcpBatch = (req: Request, res: Response, currentActor: TokenPayload) => {
    applyMcpRateLimit(req, currentActor, 1);
    res.status(200).setHeader('Cache-Control', 'private, no-store');
    res.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `Invalid Request: batch exceeds maximum of ${MCP_BATCH_MAX}` } });
  };
  const publicEntryHostGuard = createPublicEntryHostGuard('mist');
  // 在执行任何凭据查库、任务续期或写入之前拦截跨入口 Host 与非法 Origin。
  // 仅当平台入口请求 /ai/platform-model 且未携带 Agent 凭据头时，暂放至认证后由同一守卫核验 platformOnly 身份。
  router.use((req, res, next) => {
    const host = String(req.headers.host ?? '');
    const hasAgentHeader = [AGENT_DELEGATION_HEADER, SERVICE_KEY_HEADER, TASK_HEADER, TASK_CONTROL_HEADER].some(h => req.headers[h] !== undefined);
    // 平台入口豁免仅严格放行规范路径 /ai/platform-model*（双斜杠/混写大小写交由 publicEntryHostGuard 403 拒绝）
    if (!hasAgentHeader && publicEntryForHost(host) === 'platform' && /^\/ai\/platform-model(?:\/|$)/.test(req.path)) {
      const hasOrigin = typeof req.headers.origin === 'string' && req.headers.origin.length > 0;
      const methodUpper = req.method.toUpperCase();
      const stateChanging = methodUpper !== 'GET' && methodUpper !== 'HEAD' && methodUpper !== 'OPTIONS';
      const refererOrigin = !hasOrigin && stateChanging && typeof req.headers.referer === 'string' && req.headers.referer.length > 0
        ? (() => { try { return new URL(req.headers.referer).origin; } catch { return 'null'; } })()
        : undefined;
      if (!publicOriginAllowed(host, req.headers.origin) || (refererOrigin !== undefined && !publicOriginAllowed(host, refererOrigin))) {
        res.status(403).set('Cache-Control', 'no-store').json({ ok: false, error: 'PUBLIC_ORIGIN_DENIED', message: '请从当前入口操作。' });
        return;
      }
      next();
      return;
    }
    publicEntryHostGuard(req, res, next);
  });
  // 带委托头的请求一律按工作助手身份处理（比本人会话更窄），且只放行工作助手读取接口。
  router.use((req, res, next) => {
    bearerAsAgentCredential(req);
    const header = req.headers[AGENT_DELEGATION_HEADER];
    const serviceKey=req.headers[SERVICE_KEY_HEADER];
    const taskKey=req.headers[TASK_HEADER];
    const controlKey=req.headers[TASK_CONTROL_HEADER];
    if (header === undefined && serviceKey === undefined && taskKey === undefined && controlKey === undefined) {
      authenticate(req, res, (err?: unknown) => {
        if (err) { next(err); return; }
        if (isAgentActor(actor(req)) && !agentRouteAllowed(req.method, req.path)) {
          publicError(res, new MistApiError('AGENT_FORBIDDEN', '工作助手委托只能读取业务数据，不能调用此接口', 403));
          return;
        }
        next();
      });
      return;
    }
    void (async () => {
      assertAgentAuthFailAllowed(req);
      let authVerified = false;
      try {
        options.delegationGuard?.(req);
        if([header,serviceKey,taskKey,controlKey].filter(v=>v!==undefined).length!==1)fail('AGENT_KEY_INVALID','请只使用一种Agent凭据',401);
        let agent;
        const applyAuthView = (target: AgentActor, auth: Partial<Pick<TokenPayload, 'roles' | 'roleIds' | 'permissions' | 'departmentIds' | 'authorizationLoaded'>> | void): AgentActor => {
          if (!auth || typeof auth !== 'object') return target;
          return {
            ...target,
            ...(auth.roles !== undefined ? { roles: [...auth.roles] } : {}),
            ...(auth.roleIds !== undefined ? { roleIds: [...auth.roleIds] } : {}),
            ...(auth.permissions !== undefined ? { permissions: [...auth.permissions] } : {}),
            ...(auth.departmentIds !== undefined ? { departmentIds: [...auth.departmentIds] } : {}),
            ...(auth.authorizationLoaded !== undefined ? { authorizationLoaded: auth.authorizationLoaded } : {}),
          };
        };
        const isMcpPath = /^\/mcp\/?$/.test(req.path);
        const precheckMcp = (targetActor: TokenPayload) => {
          if (!isMcpPath) return;
          applyMcpRateLimit(req, targetActor);
          checkMcpProtocol(req, res);
          (req as any).mcpPrechecked = true;
        };
        if(controlKey!==undefined){
          if(!isMcpPath)fail('AGENT_FORBIDDEN','任务连接只供MCP使用',403);
          agent=await delegation.hydrateServiceActor(await repository.resolveAgentTaskControl(controlKey));
          const controlAuth=await repository.authorizeTaskControlConnection(agent);
          agent=applyAuthView(agent,controlAuth);
          authVerified = true;
          const control=agent.agentTaskControlLease!;
          if(isOversizedMcpBatch(req)){rejectOversizedMcpBatch(req,res,agent);return;}
          if(req.method==='GET'&&!req.get('Mcp-Session-Id')){precheckMcp(agent);res.status(405).set('Allow','POST').end();return;}
          if(req.method==='DELETE'){
            const sessionHeader=req.get('Mcp-Session-Id');
            if(!sessionHeader)fail('AGENT_TASK_SESSION_INVALID','缺少任务会话编号',400);
            agent.agentTaskWorkerId=delegation.verifyTaskSession(control.taskId,control.hash,sessionHeader);
            (req as any).taskSession=sessionHeader;
            precheckMcp(agent);
          }else if(req.method==='POST'&&mcpBodyItems(req.body).some(item=>item.method==='initialize')){
            if(req.get('Mcp-Session-Id'))fail('AGENT_TASK_SESSION_INVALID','请重新初始化任务连接',400);
            if(!isInitializeMcpBody(req.body))fail('AGENT_TASK_SESSION_INVALID','请先单独初始化任务连接后再调用其他接口',400);
            precheckMcp(agent);
            (req as any).taskSession=delegation.taskSession(control.taskId,control.hash);
          }else{
            const sessionHeader=req.get('Mcp-Session-Id');
            const workerId=delegation.verifyTaskSession(control.taskId,control.hash,sessionHeader);
            if(isMcpSessionRevoked(sessionHeader))fail('AGENT_TASK_SESSION_INVALID','任务会话已关闭，请重新连接',401);
            agent.agentTaskWorkerId=workerId;
            (req as any).taskSession=sessionHeader;
            const toolCalls=mcpBodyItems(req.body).filter(item=>item.method==='tools/call'&&item.id!==undefined);
            let singleBusinessCall: Record<string, any> | undefined;
            if(toolCalls.length>0){
              const rewriteItem=(item:Record<string,any>):Record<string,any>=>{
                const params=item.params;
                if(!params||typeof params!=='object'||Array.isArray(params)||typeof params.name!=='string')fail('INVALID_INPUT','工具调用参数无效',400);
                const args=params.arguments??{};
                if(!args||typeof args!=='object'||Array.isArray(args)||params.name==='bambook_workspaces')fail('AGENT_FORBIDDEN','任务连接已绑定公司和任务',403);
                if(args.workspaceId!==undefined&&args.workspaceId!==control.workspaceId||params.name==='bambook_task'&&args.taskId!==undefined&&args.taskId!==control.taskId)fail('AGENT_FORBIDDEN','任务连接不能切换公司或任务',403);
                return {...item,params:{...params,arguments:{...args,...(!['bambook_commands','bambook_manual'].includes(params.name)?{workspaceId:control.workspaceId}:{}),...(params.name==='bambook_task'?{taskId:control.taskId}:{})}}};
              };
              const rewrittenToolCalls=toolCalls.map(rewriteItem);
              const finishCalls=rewrittenToolCalls.filter(item=>item.params.name==='bambook_task'&&item.params.arguments.action==='finish');
              const businessCalls=rewrittenToolCalls.filter(item=>item.params.name!=='bambook_task'||!['status','finish'].includes(item.params.arguments.action));
              if(finishCalls.length>0&&businessCalls.length>0)fail('INVALID_INPUT','结束任务调用不能与业务工具调用混合在同一批次',400);
              if(businessCalls.length>1)fail('INVALID_INPUT','任务连接单次请求仅支持一条业务工具调用',400);
              if(Array.isArray(req.body)){
                const rewrittenByItem=new Map<Record<string,any>,Record<string,any>>();
                toolCalls.forEach((orig,idx)=>rewrittenByItem.set(orig,rewrittenToolCalls[idx]));
                req.body=req.body.map(item=>rewrittenByItem.get(item)??item);
              }else{
                req.body=rewrittenToolCalls[0];
              }
              if(businessCalls.length===1)singleBusinessCall=businessCalls[0];
            }
            // 前置限流与协议版本校验在任何写库/续租/扣步副作用之前执行（429/400 不消耗任务步数也不写库）。
            precheckMcp(agent);
            if(singleBusinessCall){
              agent=applyAuthView(await delegation.hydrateServiceActor(await repository.taskSessionActor(agent,workerId,delegation.makeTaskCredential)),controlAuth);agent.agentTaskWorkerId=workerId;
              req.headers['x-bambook-task-operation']='session_'+createHash('sha256').update(workerId+':'+JSON.stringify(singleBusinessCall.id)).digest('hex');
            }else await repository.pulseTaskSession(agent,workerId);
          }
        }
        else if(taskKey!==undefined){
          agent=await delegation.hydrateServiceActor(await repository.resolveAgentTaskCredential(taskKey));
          agent=applyAuthView(agent,await repository.authorizeAgentTaskConnection(agent));
          authVerified = true;
          if(isOversizedMcpBatch(req)){rejectOversizedMcpBatch(req,res,agent);return;}
          precheckMcp(agent);
        }
        else if(serviceKey!==undefined){
          agent=await delegation.hydrateServiceActor(await repository.resolveAgentServiceKey(serviceKey));
          if(isOversizedMcpBatch(req)){authVerified = true;rejectOversizedMcpBatch(req,res,agent);return;}
          const items=mcpBodyItems(req.body);
          const onlyTaskToolCalls=req.method==='POST'&&isMcpPath&&items.length>0&&(!Array.isArray(req.body)||items.length===req.body.length)&&items.every(item=>item.method==='tools/call'&&item.params?.name==='bambook_task');
          if(req.path.includes('/agent-tasks')||onlyTaskToolCalls)agent=applyAuthView(agent,await repository.authorizeAgentTaskConnection(agent));
          else agent=applyAuthView(agent,await repository.authorizeAgentConnection(agent));
          authVerified = true;
          precheckMcp(agent);
        }
        else {
          if (typeof header !== 'string') fail('AGENT_DELEGATION_INVALID', '工作助手委托无效', 401);
          let delegatedAuth: Awaited<ReturnType<typeof repository.authorizeAgentConnection>> | undefined;
          agent=await delegation.authenticate(header, async actor=>{
            delegatedAuth=await repository.authorizeAgentConnection(actor);
          },true);
          agent=applyAuthView(agent,delegatedAuth);
          authVerified = true;
          if(isOversizedMcpBatch(req)){rejectOversizedMcpBatch(req,res,agent);return;}
          precheckMcp(agent);
        }
        if (!agentRouteAllowed(req.method, req.path)) fail('AGENT_FORBIDDEN', '工作助手委托只能读取业务数据，不能调用此接口', 403);
        const taskBusinessCalls=req.method==='POST'&&isMcpPath?mcpBodyItems(req.body).filter(item=>item.method==='tools/call'&&item.params?.name!=='bambook_task'):[];
        if(agent.agentTaskLease&&taskBusinessCalls.length>1)fail('INVALID_INPUT','任务执行连接单次请求仅支持一条业务工具调用',400);
        if(agent.agentTaskLease&&(req.method==='GET'&&!isMcpPath||taskBusinessCalls.length===1)){
          const operation=req.get('X-Bambook-Task-Operation');
          if(!operation||!/^[A-Za-z0-9_-]{8,116}$/.test(operation))fail('INVALID_INPUT','任务请求缺少有效操作编号',400);
          const call=taskBusinessCalls[0];
          const fresh=await repository.reserveAgentTaskRequest(agent,operation,{method:req.method,path:req.path,input:call?.params??req.query});
          if(!fresh&&call?.params?.name!=='bambook_execute')fail('AGENT_TASK_READ_REPLAY','此读取已处理，请使用新的操作编号',409);
          agent.agentTaskOperation=operation;
        }
        (req as Request & { actor: TokenPayload }).actor = agent;
        res.setHeader('Cache-Control', 'private, no-store');
        next();
      } catch (error) {
        if (!authVerified && error instanceof MistApiError && error.status === 401) {
          recordAgentAuthFailure(req);
        }
        throw error;
      }
    })().catch(error => publicError(res, error));
  });
  router.use(publicEntryHostGuard);
  const run = (handler: (req: Request, res: Response) => Promise<void>): RequestHandler => (req, res) => { void handler(req, res).catch(error => publicError(res, error)); };
  router.get('/workspaces/:id/voice/status', run(async (req, res) => {
    if (isAgentActor(actor(req))) fail('FORBIDDEN', '语音只供本人使用', 403);
    await repository.authorizePersonalAgentVoice(actor(req), req.params.id);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(options.voice?.status() ?? { configured: false });
  }));
  router.post('/workspaces/:id/voice/sessions', run(async (req, res) => {
    const prior = actor(req), workspaceId = req.params.id;
    if (!prior?.userId) fail('UNAUTHORIZED', '请先登录', 401);
    if (isAgentActor(prior)) fail('FORBIDDEN', '语音只供本人使用', 403);
    checkVoiceSessionRateLimit(prior.userId);
    const body = exactBody(req.body, ['locale', 'taskId', 'conversationId', 'questionId', 'currentPage']);
    if (body.taskId !== undefined && (typeof body.taskId !== 'string' || body.taskId.length > 100)) fail('INVALID_INPUT', '任务编号无效', 400);
    if (body.currentPage !== undefined && (typeof body.currentPage !== 'string' || body.currentPage.length > 100)) fail('INVALID_INPUT', '当前页面标识无效', 400);
    const { conversationId, questionId } = body;
    if (conversationId !== undefined && !validConversationId(conversationId)) fail('INVALID_INPUT', '对话编号无效', 400);
    if (questionId !== undefined && (!body.taskId || typeof questionId !== 'string' || !questionId.length || questionId.length > 100)) fail('INVALID_INPUT', '请提供有效的任务和问题编号', 400);
    const origin = req.get('Origin') ?? '';
    const allowLoopback = process.env.NODE_ENV !== 'production';
    if (!samePublicOrigin(req.get('Host') ?? '', origin) && !(allowLoopback && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.get('Host') ?? ''))) fail('FORBIDDEN', '语音来源无效', 403);
    const voice = options.voice; if (!voice) fail('VOICE_NOT_CONFIGURED', '平台尚未配置实时语音', 503);
    if (!(await repository.platformTaskCapabilities(prior, workspaceId)).platformAvailable) fail('MIST_ASSISTANT_NOT_CONFIGURED', '平台模型暂不可用', 503);
    const voiceRequestToken = pickRequestToken(req);
    const customSessionRevoked = options.checkSessionRevoked;
    const checkVoiceRevoked = async (): Promise<boolean> => {
      if (isAgentActor(prior)) return false;
      if (customSessionRevoked) return Boolean(await customSessionRevoked(prior, req));
      if (options.prisma && typeof options.prisma.authSessionRevocation?.findUnique === 'function') {
        return isCurrentSessionRevoked(options.prisma, prior, voiceRequestToken || undefined);
      }
      return false;
    };
    if (await checkVoiceRevoked()) fail('UNAUTHORIZED', '登录状态已失效，请重新登录', 401);
    const initialVoiceAuth = await repository.authorizePersonalAgentVoice(prior, workspaceId) as { scopeHash?: string; permHash?: string } | undefined;
    const extractJwtExp = (rawToken?: string | null): number | undefined => {
      if (typeof rawToken !== 'string') return undefined;
      const parts = rawToken.split('.');
      if (parts.length !== 3) return undefined;
      try {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: unknown };
        return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp : undefined;
      } catch {
        return undefined;
      }
    };
    const voiceExp = (() => {
      const direct = (prior as { exp?: unknown }).exp;
      return typeof direct === 'number' && Number.isFinite(direct) ? direct : extractJwtExp(voiceRequestToken);
    })();
    const assertVoiceTokenNotExpired = () => {
      if (typeof voiceExp === 'number' && Number.isFinite(voiceExp) && Date.now() >= voiceExp * 1000) {
        fail('UNAUTHORIZED', '登录状态已过期，请重新登录', 401);
      }
    };
    assertVoiceTokenNotExpired();
    // Do not retain the Express req object across a 15-minute WebSocket lifetime in production.
    const authorize = customSessionRevoked
      ? async () => {
        assertVoiceTokenNotExpired();
        if (await checkVoiceRevoked()) fail('UNAUTHORIZED', '登录状态已失效，请重新登录', 401);
        const liveVoiceAuth = await repository.authorizePersonalAgentVoice(prior, workspaceId) as { scopeHash?: string; permHash?: string } | undefined;
        if (
          initialVoiceAuth && liveVoiceAuth
          && ((initialVoiceAuth.scopeHash && liveVoiceAuth.scopeHash !== initialVoiceAuth.scopeHash)
            || (initialVoiceAuth.permHash && liveVoiceAuth.permHash !== initialVoiceAuth.permHash))
        ) {
          fail('FORBIDDEN', '当前账号权限或业务范围已变更，语音已断开', 403);
        }
      }
      : async () => {
        assertVoiceTokenNotExpired();
        if (!isAgentActor(prior) && options.prisma && typeof options.prisma.authSessionRevocation?.findUnique === 'function') {
          if (await isCurrentSessionRevoked(options.prisma, prior, voiceRequestToken || undefined)) {
            fail('UNAUTHORIZED', '登录状态已失效，请重新登录', 401);
          }
        }
        const liveVoiceAuth = await repository.authorizePersonalAgentVoice(prior, workspaceId) as { scopeHash?: string; permHash?: string } | undefined;
        if (
          initialVoiceAuth && liveVoiceAuth
          && ((initialVoiceAuth.scopeHash && liveVoiceAuth.scopeHash !== initialVoiceAuth.scopeHash)
            || (initialVoiceAuth.permHash && liveVoiceAuth.permHash !== initialVoiceAuth.permHash))
        ) {
          fail('FORBIDDEN', '当前账号权限或业务范围已变更，语音已断开', 403);
        }
      };
    const taskId = body.taskId ?? (conversationId === undefined ? undefined : await repository.personalVoiceResumeTaskId(prior, workspaceId, conversationId));
    const pendingQuestion = (item: AgentTaskView | undefined, id?: string) =>
      item && (item.state === 'waiting_human' || item.state === 'paused')
        ? item.questions?.find(question => !question.answeredAt && (id === undefined || question.id === id))
        : undefined;
    let captureInitialQuestion = taskId !== undefined && (questionId !== undefined || body.taskId === undefined);
    let pinnedQuestion: { taskId: string; id: string } | undefined;
    const task = async (id: string) => {
      const item = await repository.getAgentTask(prior, workspaceId, id);
      if (item.executor !== 'platform' || item.identityId !== personalIdentityId(workspaceId, prior.userId)) fail('FORBIDDEN', '只能接续本人的个人 Agent 事项', 403);
      if (conversationId !== undefined && item.conversationId !== conversationId) fail('FORBIDDEN', '只能接续当前对话的事项', 403);
      // bind_task 切换到其他任务后，清除旧任务的 pinnedQuestion，防止后续口头指令永久报 409 AGENT_TASK_CHANGED。
      if (pinnedQuestion && pinnedQuestion.taskId !== id) {
        pinnedQuestion = undefined;
        captureInitialQuestion = false;
      }
      // A restricted view omits questions. Let the voice service report the access change.
      if (!item.contentRestricted && captureInitialQuestion && id === taskId) {
        captureInitialQuestion = false;
        const question = pendingQuestion(item, questionId);
        if (questionId !== undefined && !question) fail('AGENT_TASK_CHANGED', '问题已更新，请在原事项核对', 409);
        if (question) pinnedQuestion = { taskId: id, id: question.id };
      }
      return item;
    };
    res.setHeader('Cache-Control', 'private, no-store');
    let userContext: { displayName?: string; roleLabel?: string; companyName?: string; today?: string; currentPage?: string } | undefined;
    try {
      if (typeof (repository as { getPersonalVoiceUserContext?: unknown }).getPersonalVoiceUserContext === 'function') {
        userContext = await (repository as MistRepository).getPersonalVoiceUserContext(prior, workspaceId);
      } else {
        const roleLabels = resolveActorChineseRoleLabels(prior);
        userContext = {
          ...(prior.displayName?.trim() ? { displayName: prior.displayName.trim() } : {}),
          ...(roleLabels.length ? { roleLabel: roleLabels.join(' · ') } : {}),
          today: platformBusinessDate(new Date().toISOString()),
        };
      }
    } catch {
      const roleLabels = resolveActorChineseRoleLabels(prior);
      userContext = {
        ...(prior.displayName?.trim() ? { displayName: prior.displayName.trim() } : {}),
        ...(roleLabels.length ? { roleLabel: roleLabels.join(' · ') } : {}),
        today: platformBusinessDate(new Date().toISOString()),
      };
    }
    const initialCurrentPage = body.currentPage !== undefined ? cleanVoicePageContext(body.currentPage) : '';
    if (initialCurrentPage) {
      userContext = { ...(userContext ?? {}), currentPage: initialCurrentPage };
    }
    res.status(201).json(await voice!.issue({
      owner: prior.userId, workspaceId, locale: responseLocale(body.locale), taskId, authorize, task, userContext,
      submit: async (text, requestId, current) => {
        const expected = pinnedQuestion;
        // An answer for a stale question cannot become an unrelated new task.
        const question = expected
          ? pendingQuestion(current?.id === expected.taskId ? current : undefined, expected.id)
          : current?.questions?.find(q => !q.answer);
        if (expected && !question) fail('AGENT_TASK_CHANGED', '问题已更新，请在原事项核对', 409);
        if (current?.waitingProposalIds.length) fail('AGENT_CONFIRMATION_REQUIRED', '请先在页面确认当前事项', 422);
        if (current && question) {
          const updated = await repository.answerAgentTaskQuestion(prior, workspaceId, current.id, { requestId, version: current.version, questionId: question.id, answer: text });
          if (pinnedQuestion === expected) pinnedQuestion = undefined;
          return updated;
        }
        let historyTaskIds: string[] = [];
        let attachmentRefs: TaskAttachmentRef[] = [];
        if (conversationId !== undefined) {
          const sameConv = new Map<string, AgentTaskView>();
          if (current && current.executor === 'platform' && !current.automationId && current.conversationId === conversationId && !current.contentRestricted) {
            sameConv.set(current.id, current);
          }
          if (typeof repository.listAgentTasks === 'function') {
            try {
              let cursor: string | undefined;
              for (let page = 0; page < 2; page++) {
                const listed = await repository.listAgentTasks(prior, workspaceId, cursor);
                for (const item of listed?.items ?? []) {
                  if (item.executor === 'platform' && !item.automationId && item.conversationId === conversationId && !item.contentRestricted) {
                    sameConv.set(item.id, item);
                  }
                }
                if (!listed?.nextCursor) break;
                const hasAttachments = [...sameConv.values()].some(item => Boolean(item.attachments && item.attachments.length > 0));
                if (sameConv.size >= TASK_HISTORY_TURNS && hasAttachments) break;
                cursor = listed.nextCursor;
              }
            } catch {
              // 若历史列表暂不可读，不阻断本次语音建任务
            }
          }
          const ordered = [...sameConv.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          historyTaskIds = ordered
            .filter(item => item.state === 'succeeded'
              ? Boolean(item.result)
              : Boolean(item.result || item.checkpoint || item.questions?.length || ['running', 'queued', 'waiting_human', 'waiting_time', 'waiting_condition', 'paused', 'failed', 'cancelled'].includes(item.state)))
            .map(item => item.id)
            .slice(-TASK_HISTORY_TURNS);
          const recentWithFiles = [...ordered].reverse().find(item => Boolean(item.attachments && item.attachments.length > 0));
          if (recentWithFiles?.attachments?.length) {
            attachmentRefs = recentWithFiles.attachments
              .slice(0, TASK_ATTACHMENT_COUNT)
              .map(file => ({ taskId: recentWithFiles.id, fileId: file.id }));
          }
        }
        return repository.assignPersonalAgentTask(
          prior,
          workspaceId,
          {
            requestId,
            name: text.slice(0, 60),
            instructions: text,
            locale: responseLocale(body.locale),
            ...(conversationId === undefined ? {} : { conversationId }),
            ...(historyTaskIds.length ? { historyTaskIds } : {}),
            ...(attachmentRefs.length ? { attachmentRefs } : {}),
          },
          delegation.makeServiceCredential,
        );
      },
      control: async (action, current, requestId) => {
        if (action !== 'cancel') {
          const item = await repository.changeAgentTask(prior, workspaceId, current.id, action, { requestId, version: current.version });
          if (action === 'pause') notifyTaskStopped(workspaceId, current.id, 'paused');
          return item;
        }
        await repository.cancelAgentTask(prior, workspaceId, current.id, { requestId, version: current.version });
        notifyTaskStopped(workspaceId, current.id, 'cancelled');
        return repository.getAgentTask(prior, workspaceId, current.id);
      },
    }, origin));
  }));
  // Older native clients have a closed type enum. Keep broad REST results compatible until explicit opt-in.
  const mailRecordReadOptions=(req:Request)=>{if(req.query.includeMailRecords!==undefined&&req.query.includeMailRecords!=='1')fail('INVALID_INPUT','邮件读取能力参数无效',400);return{excludeTypes:req.query.includeMailRecords==='1'?[]:['email_draft','email_send']};};
  router.get('/workspaces/:id/agent-tasks',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentTaskRateLimit);exactBody(req.query,['cursor']);res.setHeader('Cache-Control','private, no-store');res.json(await repository.listAgentTasks(current,req.params.id,req.query.cursor));}));
  router.get('/workspaces/:id/agent-tasks/:taskId',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentTaskRateLimit);exactBody(req.query,['summary']);if(req.query.summary!==undefined&&req.query.summary!=='1')fail('INVALID_INPUT','任务查询字段无效',400);res.setHeader('Cache-Control','private, no-store');res.json({item:await repository.getAgentTask(current,req.params.id,req.params.taskId,req.query.summary==='1')});}));
  router.get('/workspaces/:id/agent-tasks/:taskId/stream',run(async(req,res)=>{
    exactBody(req.query,[]);
    const currentActor=actor(req);
    if(!currentActor?.userId)fail('UNAUTHORIZED','请先登录',401);
    const userKey=currentActor.userId;
    const workspaceId=req.params.id;
    const taskId=req.params.taskId;
    const requestToken=pickRequestToken(req);

    let clientDisconnected=false;
    const onEarlyDisconnect=()=>{clientDisconnected=true;};
    const earlySocket=res.socket;
    res.once('close',onEarlyDisconnect);
    res.once('error',onEarlyDisconnect);
    earlySocket?.once('close',onEarlyDisconnect);
    earlySocket?.once('error',onEarlyDisconnect);
    const detachEarlyDisconnect=()=>{
      res.off('close',onEarlyDisconnect);
      res.off('error',onEarlyDisconnect);
      earlySocket?.off('close',onEarlyDisconnect);
      earlySocket?.off('error',onEarlyDisconnect);
    };

    let task:AgentTaskView;
    try{
      assertSseStreamCapacity(userKey,sseLimits);
      if(!isAgentActor(currentActor)){
        let revoked=false;
        try{
          revoked=await checkSessionRevoked(currentActor,req,requestToken);
        }catch{
          fail('SESSION_STATUS_UNAVAILABLE','暂时无法核验登录状态，请稍后重试',503);
        }
        if(revoked)fail('SESSION_REVOKED','当前设备已退出，请重新登录',401);
      }
      if(clientDisconnected||isResponseClosed(res))return;
      task=await repository.getAgentTask(currentActor,workspaceId,taskId);
    }finally{
      detachEarlyDisconnect();
    }

    if(clientDisconnected||isResponseClosed(res))return;

    const buildDonePayload=(item:AgentTaskView):{state:string;item?:AgentTaskView}=>{
      const full={state:item.state,item};
      return JSON.stringify(full).length<=MAX_STREAM_BUFFER_CHARS-256?full:{state:item.state};
    };

    if(!['queued','running'].includes(task.state)){
      res.status(200);
      res.setHeader('Content-Type','text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control','private, no-store, no-transform');
      res.setHeader('Connection','keep-alive');
      res.setHeader('X-Accel-Buffering','no');
      res.flushHeaders?.();
      if(!isResponseClosed(res))res.write(`event: done\ndata: ${JSON.stringify(buildDonePayload(task))}\n\n`);
      if(!res.writableEnded&&!res.destroyed)res.end();
      return;
    }

    const key=workspaceId+':'+taskId;
    let verifying=false;
    let finishingDone=false;
    let suppressDeltasUntilReset=false;
    let keepAlive:ReturnType<typeof setInterval>|undefined;
    let unsubscribe:(()=>void)|undefined;
    let untrack:(()=>void)|undefined;

    const onReqAborted=()=>{
      writer.cleanup();
    };

    const writer=createSseBackpressureWriter(res,{
      drainTimeoutMs:sseDrainTimeoutMs,
      maxBufferChars:MAX_STREAM_BUFFER_CHARS,
      doneCarriesFullResult:true,
      onCleanup:()=>{
        if(keepAlive!==undefined){
          clearInterval(keepAlive);
          keepAlive=undefined;
        }
        unsubscribe?.();
        unsubscribe=undefined;
        req.off('aborted',onReqAborted);
        untrack?.();
      },
    });

    untrack=trackActiveSseStream(res,{
      userKey,
      limits:sseLimits,
      onCleanup:writer.cleanup,
    })??undefined;
    if(!untrack)return;

    try{
      res.status(200);
      res.setHeader('Content-Type','text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control','private, no-store, no-transform');
      res.setHeader('Connection','keep-alive');
      res.setHeader('X-Accel-Buffering','no');
      res.flushHeaders?.();
      if(writer.isClosed()||isResponseClosed(res)){writer.cleanup();return;}
      writer.writeRaw(': keepalive\n\n');
      if(platformTaskStream.isTruncated(key)){
        // 恢复 W89 P1-1 防伪拼接保护：截断重连不把 0..64KB 与未重置尾部增量拼成缺失中段的伪完整文本。
        suppressDeltasUntilReset=true;
        writer.send('reset',{});
      }else{
        const existing=platformTaskStream.snapshot(key);
        if(existing)writer.send('delta',{chunk:existing});
        else{const currentStatus=platformTaskStream.statusSnapshot(key);if(currentStatus)writer.send('status',{label:currentStatus});}
      }
      if(writer.isClosed()||isResponseClosed(res)){writer.cleanup();return;}

      const isActorTokenExpired=(actor:TokenPayload|undefined):boolean=>{
        let exp=(actor as (TokenPayload&{exp?:unknown})|undefined)?.exp;
        if((typeof exp!=='number'||!Number.isFinite(exp))&&typeof requestToken==='string'){
          const parts=requestToken.split('.');
          if(parts.length===3){try{const p=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8')) as {exp?:unknown};exp=p.exp;}catch{/* ignore */}}
        }
        return typeof exp==='number'&&Number.isFinite(exp)&&Date.now()>=exp*1000;
      };
      const verifyAndKeepAlive=async()=>{
        if(writer.isClosed()||verifying||finishingDone)return;
        if(isResponseClosed(res)){writer.cleanup();return;}
        verifying=true;
        try{
          if(!isAgentActor(currentActor)){
            if(isActorTokenExpired(currentActor)){writer.close(true);return;}
            const revoked=await checkSessionRevoked(currentActor,req,requestToken);
            if(writer.isClosed()||finishingDone)return;
            if(revoked){writer.close(true);return;}
          }
          const latest=await repository.getAgentTask(currentActor,workspaceId,taskId,true);
          if(writer.isClosed()||finishingDone)return;
          if(!latest||latest.contentRestricted||latest.state==='access_changed'){
            writer.close(true);
            return;
          }
          if(!['queued','running'].includes(latest.state)){
            const full=await repository.getAgentTask(currentActor,workspaceId,taskId);
            if(writer.isClosed()||finishingDone)return;
            if(!full||full.contentRestricted||full.state==='access_changed'){
              writer.close(true);
              return;
            }
            if(writer.isBackpressured()){writer.close(true);return;}
            writer.endWithEvent('done',buildDonePayload(full));
            return;
          }
          if(writer.isClosed()||isResponseClosed(res)){writer.cleanup();return;}
          if(!writer.isBackpressured())writer.writeRaw(': keepalive\n\n');
        }catch{
          if(!writer.isClosed()&&!finishingDone)writer.close(true);
        }finally{
          verifying=false;
        }
      };

      keepAlive=setInterval(()=>{void verifyAndKeepAlive();},sseHeartbeatMs);
      keepAlive.unref?.();

      unsubscribe=platformTaskStream.subscribe(key,ev=>{
        if(writer.isClosed())return;
        if(ev.type==='delta'){
          if(!suppressDeltasUntilReset)writer.send('delta',{chunk:ev.chunk});
        }else if(ev.type==='status'){
          if(!suppressDeltasUntilReset)writer.send('status',{label:ev.label});
        }else if(ev.type==='reset'){
          suppressDeltasUntilReset=false;
          writer.send('reset',{});
        }else if(ev.type==='done'){
          if(finishingDone)return;
          finishingDone=true;
          if(keepAlive!==undefined){
            clearInterval(keepAlive);
            keepAlive=undefined;
          }
          unsubscribe?.();
          unsubscribe=undefined;
          void (async()=>{
            if(!isAgentActor(currentActor)){
              if(isActorTokenExpired(currentActor)){if(!writer.isClosed())writer.close(true);return;}
              let revoked=false;
              try{
                revoked=await checkSessionRevoked(currentActor,req,requestToken);
              }catch{
                if(!writer.isClosed())writer.close(true);
                return;
              }
              if(writer.isClosed())return;
              if(revoked){writer.close(true);return;}
            }
            try{
              const latest=await repository.getAgentTask(currentActor,workspaceId,taskId);
              if(writer.isClosed())return;
              if(!latest){writer.close(true);return;}
              if((latest.contentRestricted||latest.state==='access_changed')&&writer.isBackpressured()){
                writer.close(true);
                return;
              }
              writer.endWithEvent('done',buildDonePayload(latest));
            }catch{
              if(writer.isClosed())return;
              writer.close(true);
            }
          })();
        }else if(ev.type==='close'){
          writer.close();
        }
      });
      req.once('aborted',onReqAborted);
      // 建连窗口内若任务已写墓碑且无残留流快照，立即触发一次核验实现零延迟收束，不再干等 15s 心跳。
      if(platformTaskStream.isTombstoned(key)&&!platformTaskStream.snapshot(key)){
        void verifyAndKeepAlive();
      }
    }catch{
      writer.close(true);
    }
  }));
  router.get('/workspaces/:id/agent-tasks/:taskId/attachments/:fileId', run(async (req, res) => {
    const current = applyUserRateLimit(req, checkAgentTaskRateLimit);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    exactBody(req.query, []);
    const { file, bytes } = await repository.downloadTaskAttachment(current, req.params.id, req.params.taskId, req.params.fileId);
    res.setHeader('Content-Disposition', attachmentDisposition(file.name));
    res.type('application/octet-stream').send(Buffer.from(bytes));
  }));
  router.get('/workspaces/:id/agent-tasks/:taskId/history',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentTaskRateLimit);exactBody(req.query,['cursor']);res.setHeader('Cache-Control','private, no-store');res.json(await repository.agentTaskHistory(current,req.params.id,req.params.taskId,req.query.cursor));}));
  router.post('/workspaces/:id/personal-agent',run(async(req,res)=>{exactBody(req.body??{},[]);res.setHeader('Cache-Control','private, no-store');res.json({identity:await repository.ensurePersonalAgent(actor(req),req.params.id,delegation.makeServiceCredential,delegation.timestamp())});}));
  router.get('/workspaces/:id/personal-agent/activity', run(async (req, res) => {
    exactBody(req.query, []);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await repository.listPersonalTaskActivity(actor(req), req.params.id));
  }));
  router.get('/workspaces/:id/personal-agent/task-access', run(async (req, res) => {
    const {taskIds} = exactBody(req.query, ['taskIds']);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await repository.getPersonalTaskAccess(actor(req), req.params.id, taskIds));
  }));
  router.get('/workspaces/:id/personal-agent/tasks/receipt/:requestId',run(async(req,res)=>{
    exactBody(req.query,[]);
    res.setHeader('Cache-Control','private, no-store');
    res.json({item:await repository.getPersonalTaskReceipt(actor(req),req.params.id,req.params.requestId)});
  }));
  const taskUpload=multer({storage:multer.memoryStorage(),limits:{files:TASK_ATTACHMENT_COUNT,fileSize:TASK_ATTACHMENT_BYTES+1,fields:1,fieldSize:24_000,parts:TASK_ATTACHMENT_COUNT+2}}).array('attachments',TASK_ATTACHMENT_COUNT);
  router.post('/workspaces/:id/personal-agent/tasks',(req:Request,res:Response,next:NextFunction)=>{
    if(!req.is('multipart/form-data'))return next();
    const current=actor(req);
    if(!current?.userId){publicError(res,new MistApiError('UNAUTHORIZED','请先登录',401));return;}
    try{
      checkFileUploadRateLimit(current.userId);
    }catch(error){
      publicError(res,error);
      return;
    }
    if(isResponseClosed(res))return;
    let earlyClosed=false;
    const onEarlyClose=()=>{earlyClosed=true;};
    const earlySocket=res.socket;
    res.once('close',onEarlyClose);
    res.once('error',onEarlyClose);
    earlySocket?.once('close',onEarlyClose);
    earlySocket?.once('error',onEarlyClose);
    const detachEarlyClose=()=>{
      res.off('close',onEarlyClose);
      res.off('error',onEarlyClose);
      earlySocket?.off('close',onEarlyClose);
      earlySocket?.off('error',onEarlyClose);
    };
    void (async()=>{
      let authorized=false;
      try{
        await repository.authorizePersonalTaskUpload(current,req.params.id);
        authorized=true;
      }catch(error){
        if(!earlyClosed&&!isResponseClosed(res))publicError(res,error);
      }finally{
        detachEarlyClose();
      }
      if(!authorized||earlyClosed||isResponseClosed(res))return;
      let release:()=>void;
      try{release=acquireUploadSlot(current.userId);}catch(error){publicError(res,error);return;}
      res.once('finish',release);res.once('close',release);res.once('error',release);
      if(isResponseClosed(res)){res.off('finish',release);res.off('close',release);res.off('error',release);release();return;}
      taskUpload(req,res,error=>{
        if(error){release();if(!isResponseClosed(res))publicError(res,new MistApiError('INVALID_UPLOAD','最多 6 个附件，单个不超过 8 MiB',400));return;}
        next();
      });
    })();
  },run(async(req,res)=>{
    const current=applyUserRateLimit(req,checkAgentTaskRateLimit);
    res.setHeader('Cache-Control','private, no-store');
    const files=Array.isArray(req.files)?req.files:[];
    let body=req.body;
    if(req.is('multipart/form-data')){
      const form=exactBody(req.body,['task']);
      if(typeof form.task!=='string'||!files.length)fail('INVALID_UPLOAD','请求缺少任务内容或附件',400);
      try{body=JSON.parse(form.task as string);}catch{fail('INVALID_INPUT','任务内容无效',400);}
    }
    const task=exactBody(body,['requestId','name','instructions','locale','conversationId','intentRefs','attachmentRefs','historyTaskIds']);
    const attachments=files.map(file=>({bytes:file.buffer,name:file.originalname,mimeType:file.mimetype,multipartFilename:true}));
    const item=attachments.length
      ? await repository.assignPersonalAgentTask(current,req.params.id,task,delegation.makeServiceCredential,undefined,attachments)
      : await repository.assignPersonalAgentTask(current,req.params.id,task,delegation.makeServiceCredential);
    res.status(201).json({item});
  }));
  router.get('/workspaces/:id/agent-conversations',run(async(req,res)=>{res.setHeader('Cache-Control','private, no-store');res.json(await repository.listConversations(actor(req),req.params.id));}));
  router.put('/workspaces/:id/agent-conversations/:conversationId',run(async(req,res)=>{res.setHeader('Cache-Control','private, no-store');res.json({item:await repository.saveConversation(actor(req),req.params.id,req.params.conversationId,exactBody(req.body,['title','hidden']))});}));
  router.get('/workspaces/:id/agent-automations',run(async(req,res)=>{res.setHeader('Cache-Control','private, no-store');res.json(await repository.listAutomations(actor(req),req.params.id));}));
  router.post('/workspaces/:id/agent-automations',run(async(req,res)=>{res.setHeader('Cache-Control','private, no-store');res.status(201).json({item:await repository.saveAutomation(actor(req),req.params.id,undefined,exactBody(req.body,['requestId','name','trigger','time','instructions','enabled']))});}));
  router.put('/workspaces/:id/agent-automations/:automationId',run(async(req,res)=>{res.setHeader('Cache-Control','private, no-store');res.json({item:await repository.saveAutomation(actor(req),req.params.id,req.params.automationId,exactBody(req.body,['name','trigger','time','instructions','enabled','expectedVersion']))});}));
  router.patch('/workspaces/:id/agent-automations/:automationId',run(async(req,res)=>{
    const input=exactBody(req.body,['enabled','expectedVersion']);
    res.setHeader('Cache-Control','private, no-store');
    res.json({item:await repository.setAutomationEnabled(actor(req),req.params.id,req.params.automationId,input)});
  }));
  router.delete('/workspaces/:id/agent-automations/:automationId',run(async(req,res)=>{
    const {expectedVersion:raw}=exactBody(req.query,['expectedVersion']);
    if(raw!==undefined&&(typeof raw!=='string'||!/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(Number(raw))))
      fail('INVALID_INPUT','规则版本无效',400);
    await repository.removeAutomation(actor(req),req.params.id,req.params.automationId,raw===undefined?undefined:Number(raw));
    if(raw===undefined){res.status(204).end();return;}
    res.setHeader('Cache-Control','private, no-store');
    res.json({removed:true});
  }));
  router.post('/workspaces/:id/agent-automations/:automationId/test-run',run(async(req,res)=>{
    const current=actor(req);
    if(!current?.userId)fail('UNAUTHORIZED','请先登录',401);
    checkAutomationTestRunRateLimit(current.userId);
    const body=withResponseLocale(exactBody(req.body??{},['locale']),req.get('X-Bambook-Locale')) as {locale?:unknown};
    const locale=responseLocale(body?.locale);
    res.setHeader('Cache-Control','private, no-store');
    res.status(201).json({item:await repository.testRunAutomation(current,req.params.id,req.params.automationId,delegation.makeServiceCredential,locale)});
  }));
  router.get('/workspaces/:id/personal-agent/usage',run(async(req,res)=>{exactBody(req.query,['month']);res.setHeader('Cache-Control','private, no-store');res.json(await repository.personalAgentUsage(actor(req),req.params.id,req.query.month));}));
  router.get('/workspaces/:id/agent-task-capabilities',run(async(req,res)=>{exactBody(req.query,[]);res.setHeader('Cache-Control','private, no-store');res.json(await repository.platformTaskCapabilities(actor(req),req.params.id));}));
  router.get('/workspaces/:id/agent-task-notices',run(async(req,res)=>{exactBody(req.query,[]);res.setHeader('Cache-Control','private, no-store');res.json(await repository.listAgentTaskNotices(actor(req),req.params.id));}));
  router.post('/workspaces/:id/agent-task-notices/read',run(async(req,res)=>{res.setHeader('Cache-Control','private, no-store');res.json(await repository.readAgentTaskNotices(actor(req),req.params.id,exactBody(req.body,['items'])));}));
  router.post('/workspaces/:id/agent-tasks',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentTaskRateLimit);res.setHeader('Cache-Control','private, no-store');res.status(201).json({item:await repository.createAgentTask(current,req.params.id,exactBody(req.body,['requestId','identityId','name','instructions','executor','locale']))});}));
  router.post('/workspaces/:id/agent-tasks/:taskId/claim',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentTaskRateLimit);res.setHeader('Cache-Control','private, no-store');res.json(await repository.claimAgentTask(current,req.params.id,req.params.taskId,exactBody(req.body,['requestId','workerId']),delegation.makeTaskCredential));}));
  router.post('/workspaces/:id/agent-tasks/:taskId/issue',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentTaskRateLimit);res.setHeader('Cache-Control','private, no-store');res.json(await repository.issueAgentTaskControl(current,req.params.id,req.params.taskId,exactBody(req.body,['requestId','version']),delegation.makeTaskControl));}));
  for(const action of ['pause','resume'] as const)router.post('/workspaces/:id/agent-tasks/:taskId/'+action,run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentTaskRateLimit);res.setHeader('Cache-Control','private, no-store');const item=await repository.changeAgentTask(current,req.params.id,req.params.taskId,action,exactBody(req.body,['requestId','version']));if(action==='pause')notifyTaskStopped(req.params.id,req.params.taskId,'paused');res.json({item});}));
  router.post('/workspaces/:id/agent-tasks/:taskId/answer',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentTaskRateLimit);res.setHeader('Cache-Control','private, no-store');res.json({item:await repository.answerAgentTaskQuestion(current,req.params.id,req.params.taskId,exactBody(req.body,['requestId','version','questionId','answer']))});}));
  router.post('/workspaces/:id/agent-tasks/:taskId/cancel',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentTaskRateLimit);res.setHeader('Cache-Control','private, no-store');await repository.cancelAgentTask(current,req.params.id,req.params.taskId,exactBody(req.body,['requestId','version']));notifyTaskStopped(req.params.id,req.params.taskId,'cancelled');res.json({item:await repository.getAgentTask(current,req.params.id,req.params.taskId)});}));
  for(const action of ['heartbeat','checkpoint','wait','finish'] as const)router.post('/workspaces/:id/agent-tasks/:taskId/'+action,run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentTaskRateLimit);if(!isAgentActor(current)||(current as any).agentTaskLease?.taskId!==req.params.taskId)fail('FORBIDDEN','请使用本任务执行连接',403);const body=exactBody(req.body,action==='heartbeat'?['sequence']:action==='checkpoint'?['requestId','summary']:action==='wait'?['requestId','summary','delaySeconds','until','condition']:['requestId','outcome','result']);res.setHeader('Cache-Control','private, no-store');res.json({item:await repository.agentTaskRuntime(current,req.params.id,action,body)});}));
  // ChatGPT 订阅连接：凭据只留在服务器，响应只含连接状态与设备验证码。
  //   - 平台连接（管理员）：平台 AI 固定流程共用；测试期为管理员个人订阅，生产期改企业 API。
  //   - 个人连接（ai:chat）：仅供后续本机工作助手使用，不参与平台 AI。
  const subscriptions = () => options.subscriptions ?? codexSubscriptions();
  // 个人订阅与其他 Mist 路由同一实时授权：重载账号，拒绝停用、已撤销、待改密的会话，再按当前权限判定 ai:chat。
  const aiActor = async (req: Request) => { const a = actor(req); if (!a?.userId || isAgentActor(a)) fail('FORBIDDEN', '当前账号无助手使用权限', 403); return repository.currentActor(a, 'ai:chat'); };
  const platformAdmin = async (req: Request) => {
    const a = actor(req);
    if (!a?.userId || isAgentActor(a)) fail('FORBIDDEN', '仅平台管理员可配置平台模型', 403);
    if (Array.isArray(a.permissionCeiling) && !a.permissionCeiling.includes('*')) fail('FORBIDDEN', '受限会话不能配置平台模型', 403);
    if (options.prisma) {
      let revoked = false;
      try {
        revoked = await checkSessionRevoked(a, req, pickRequestToken(req));
      } catch {
        fail('SESSION_STATUS_UNAVAILABLE', '暂时无法核验登录状态，请稍后重试', 503);
      }
      if (revoked) fail('SESSION_REVOKED', '当前设备已退出，请重新登录', 401);
      const current = await options.prisma.userAccount.findUnique({
        where: { id: a.userId },
        select: {
          platformRole: true,
          status: true,
          deletedAt: true,
          metadata: true,
          companyMembers: { select: { id: true }, orderBy: { id: 'asc' }, take: 1 },
          roles: { select: { id: true }, orderBy: { id: 'asc' }, take: 1 },
        },
      });
      assertCurrentAccount(current, a);
      if (current.companyMembers?.length || current.roles?.length) fail('PLATFORM_IDENTITY_ONLY', '客户公司账号不能作为平台人员账号使用。', 403);
      if (current.platformRole !== 'platform_admin') fail('FORBIDDEN', '仅平台管理员可配置平台模型', 403);
    } else if (!a?.userId || !(a.roles ?? []).some(role => role === 'owner' || role === (SYSTEM_ROLE_IDS.SUPER_ADMIN as unknown))) fail('FORBIDDEN', '仅管理员可配置平台模型', 403);
    return a;
  };
  const subscriptionCall = (handler: (req: Request, res: Response) => Promise<void> | void) => run(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try { await handler(req, res); } catch (error) {
      if (error instanceof CodexSubscriptionError) throw new MistApiError(error.code, error.message, error.status >= 400 && error.status < 500 ? error.status : 502);
      throw error;
    }
  });
  // 平台 API 提供方（平台管理员）：Key 只写不读，响应与审计只含名称、主机与模型。
  const providerStore = () => options.platformProviders ?? platformProviders();
  const hostOf = (url: string) => { try { return new URL(url).host; } catch { return ''; } };
  const envView = () => resolveEnvProviderChain().map(p => ({ id: 'env:' + p.id, host: hostOf(p.baseUrl), model: p.model }));
  const platformView = () => ({ chatgpt: subscriptions().status(PLATFORM_SUBJECT), profiles: platformProfileList(), api: providerStore().list(), env: envView() });
  const providerAudit = async (req: Request, action: string, targetId: string, detail: Record<string, unknown>) => {
    if (!options.prisma) return;
    const rawActorId = actor(req).userId;
    const resolvedActor = await resolveAuditActorId(options.prisma, rawActorId);
    await options.prisma.auditLog.create({
      data: {
        id: randomUUID(),
        actorId: resolvedActor.actorId,
        action,
        targetType: 'PlatformAiProvider',
        targetId,
        detail: resolvedActor.unknownClaim
          ? { ...detail, rawActorId: resolvedActor.unknownClaim, unknownActorClaim: resolvedActor.unknownClaim }
          : detail,
      },
    });
  };
  const brief = (p: { name: string; baseUrl: string; model: string; enabled: boolean }) => ({ name: p.name, host: hostOf(p.baseUrl), model: p.model, enabled: p.enabled });
  router.get('/ai/platform-model/voice', subscriptionCall(async (req, res) => {
    await platformAdmin(req);
    if (!options.voiceSettings) fail('VOICE_NOT_CONFIGURED', '实时语音配置不可用', 503);
    res.json(options.voiceSettings!.view());
  }));
  router.put('/ai/platform-model/voice', subscriptionCall(async (req, res) => {
    await platformAdmin(req);
    if (!options.voiceSettings) fail('VOICE_NOT_CONFIGURED', '实时语音配置不可用', 503);
    const saved = await options.voiceSettings!.update(exactBody(req.body, ['revision', 'enabled', 'apiKey', 'clearKey', 'voice', 'speed', 'loudness']), next => providerAudit(req, 'platform.ai.voice.update', 'doubao', { revision: next.revision, enabled: next.enabled, voice: next.voice, speed: next.speed, loudness: next.loudness, hasKey: next.hasKey }));
    // Stop existing speech on key rotation/disable; persistent work is unaffected.
    options.voice?.stopCalls();
    res.json(saved);
  }));
  // Platform market reference quotes: readable by any signed-in active account; values are references with source and time.
  router.get('/market/quotes', run(async (req, res) => {
    const reqActor = actor(req);
    if (!reqActor?.userId) fail('UNAUTHENTICATED', '请先登录', 401);
    if (typeof repository.currentActor === 'function') {
      await repository.currentActor(reqActor);
    }
    const store = options.marketStore;
    res.set('Cache-Control', 'private, max-age=300').json({ latest: store?.latest() ?? null, history: (store?.history(30) ?? []).map(s => ({ fetchedAt: s.fetchedAt, fx: s.fx.map(q => ({ currency: q.currency, settlementBuy: q.settlementBuy })), materials: s.materials.map(m => ({ key: m.key, price: m.price, date: m.date })) })) });
  }));
  router.get('/ai/platform-model', subscriptionCall(async (req, res) => { await platformAdmin(req); res.json(platformView()); }));
  router.post('/ai/platform-model/chatgpt/login', subscriptionCall(async (req, res) => { const admin = await platformAdmin(req); checkSubscriptionLoginRateLimit(admin.userId); exactBody(req.body ?? {}, []); res.status(201).json({ login: await subscriptions().startLogin(PLATFORM_SUBJECT) }); }));
  router.get('/ai/platform-model/chatgpt/login/:loginId', subscriptionCall(async (req, res) => { await platformAdmin(req); res.json({ login: subscriptions().getLogin(PLATFORM_SUBJECT, req.params.loginId), ...platformView() }); }));
  router.post('/ai/platform-model/chatgpt/disconnect', subscriptionCall(async (req, res) => { await platformAdmin(req); exactBody(req.body ?? {}, []); subscriptions().disconnect(PLATFORM_SUBJECT); res.json(platformView()); }));
  const mutateProviders = async <T>(work: (store: ReturnType<typeof providerStore>) => { value: T; audit: () => Promise<void> }): Promise<{ value: T; view: ReturnType<typeof platformView> }> => {
    const store = providerStore();
    return store.runSerialized(async () => {
      const beforeSnapshot = store.snapshot();
      let writtenSnapshot: string | null | undefined;
      let written = false;
      try {
        const { value, audit } = work(store);
        written = true;
        writtenSnapshot = store.snapshot();
        await audit();
        return { value, view: platformView() };
      } catch (error) {
        if (written) {
          try {
            store.restore(beforeSnapshot, writtenSnapshot);
          } catch (rollbackError) {
            console.error('[platformProviders] rollback failed after audit error', {
              code: (rollbackError as any)?.code ?? 'UNKNOWN',
              name: rollbackError instanceof Error ? rollbackError.name : 'Error',
            });
          }
        }
        throw error;
      }
    });
  };
  router.post('/ai/platform-model/providers', subscriptionCall(async (req, res) => {
    await platformAdmin(req);
    const { value: created, view } = await mutateProviders((store) => {
      const value = store.create(req.body ?? {});
      return { value, audit: () => providerAudit(req, 'platform.ai.provider.create', value.id, brief(value)) };
    });
    res.status(201).json({ provider: created, ...view });
  }));
  router.patch('/ai/platform-model/providers/:id', subscriptionCall(async (req, res) => {
    await platformAdmin(req);
    const keyChanged = typeof req.body?.apiKey === 'string' && req.body.apiKey !== '';
    const { value: after, view } = await mutateProviders((store) => {
      const { before, after: next } = store.update(req.params.id, req.body ?? {});
      return { value: next, audit: () => providerAudit(req, 'platform.ai.provider.update', next.id, { before: brief(before), after: brief(next), keyChanged }) };
    });
    res.json({ provider: after, ...view });
  }));
  router.delete('/ai/platform-model/providers/:id', subscriptionCall(async (req, res) => {
    await platformAdmin(req);
    const { view } = await mutateProviders((store) => {
      const removed = store.remove(req.params.id);
      return { value: removed, audit: () => providerAudit(req, 'platform.ai.provider.delete', removed.id, brief(removed)) };
    });
    res.json(view);
  }));
  router.put('/ai/platform-model/order', subscriptionCall(async (req, res) => {
    await platformAdmin(req);
    const { view } = await mutateProviders((store) => {
      const { before, after } = store.reorder(req.body ?? {});
      return { value: after, audit: () => providerAudit(req, 'platform.ai.provider.order', 'order', { before, after }) };
    });
    res.json(view);
  }));
  router.post('/ai/platform-model/providers/:id/test', subscriptionCall(async (req, res) => {
    const admin = await platformAdmin(req);
    checkProviderTestRateLimit(admin.userId);
    exactBody(req.body ?? {}, []);
    const provider = providerStore().get(req.params.id);
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000), started = Date.now();
    timer.unref?.();
    try {
      await testLlmProvider({ id: 'test', baseUrl: provider.baseUrl, apiKey: provider.apiKey, model: provider.model }, controller.signal);
      res.json({ ok: true, latencyMs: Date.now() - started });
    } catch (error: any) {
      const cause = typeof error?.cause?.code === 'string' ? error.cause.code.toUpperCase() : '';
      const rawMessage = String(error?.message || error || '');
      const status = typeof error?.status === 'number' ? error.status : Number(/\b(?:HTTP|status)\s*(\d{3})\b/i.exec(rawMessage)?.[1] || 0);
      const isNetworkCode = /^(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|UND_ERR_)/i.test(cause)
        || /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)\b/i.test(rawMessage);
      const isTlsError = /CERT_|TLS|SSL|UNABLE_TO_VERIFY|SELF_SIGNED/i.test(`${cause} ${rawMessage}`);
      let message: string;
      if (controller.signal.aborted || cause === 'ETIMEDOUT' || cause === 'UND_ERR_CONNECT_TIMEOUT' || status === 408 || /timeout|timed out/i.test(rawMessage)) {
        message = '连接超时（20 秒内无响应），请检查接口地址与网络连通性';
      } else if (cause === 'ENOTFOUND' || cause === 'EAI_AGAIN' || /\bENOTFOUND\b/i.test(rawMessage)) {
        message = '无法解析接口域名，请检查接口地址是否正确';
      } else if (cause === 'ECONNREFUSED' || /\bECONNREFUSED\b/i.test(rawMessage)) {
        message = '接口服务器拒绝连接，请检查地址与端口是否正确';
      } else if (isTlsError) {
        message = '接口安全证书校验失败，请检查 HTTPS 证书配置';
      } else if (rawMessage === 'fetch failed' || isNetworkCode) {
        message = '无法连接到接口地址，请检查地址是否正确，以及服务器能否访问该地址';
      } else if (status === 401 || status === 403 || /invalid[_ ]api[_ ]key|incorrect api key|unauthorized|authentication|forbidden/i.test(rawMessage)) {
        message = '接口鉴权失败，请检查 API Key 是否有效或权限是否开通';
      } else if (status === 404 || /model[_ ]not[_ ]found|does not exist|not found/i.test(rawMessage)) {
        message = '模型或接口路径不可用，请检查接口地址与模型名称';
      } else if (status === 429 || /rate[_ ]limit|quota|too many requests/i.test(rawMessage)) {
        message = '接口调用已达限流或额度上限，请稍后重试或核对账号额度';
      } else if (status >= 500 && status < 600) {
        message = '上游模型服务暂时异常，请稍后重试';
      } else if (KNOWN_SAFE_PROVIDER_TEST_MESSAGES.has(rawMessage)) {
        message = rawMessage;
      } else if (status === 400 || status === 422) {
        message = '模型服务拒绝了请求参数，请检查模型配置';
      } else {
        message = '模型连接测试失败，请检查接口地址、模型名称与 API Key 配置';
      }
      res.json({ ok: false, error: message });
    } finally { clearTimeout(timer); }
  }));
  router.get('/ai/subscriptions', subscriptionCall(async (req, res) => { res.json({ chatgpt: subscriptions().status(personalSubject((await aiActor(req)).userId)) }); }));
  router.post('/ai/subscriptions/chatgpt/login', subscriptionCall(async (req, res) => { const a = await aiActor(req); checkSubscriptionLoginRateLimit(a.userId); exactBody(req.body ?? {}, []); res.status(201).json({ login: await subscriptions().startLogin(personalSubject(a.userId)) }); }));
  router.get('/ai/subscriptions/chatgpt/login/:loginId', subscriptionCall(async (req, res) => { const a = await aiActor(req); res.json({ login: subscriptions().getLogin(personalSubject(a.userId), req.params.loginId), chatgpt: subscriptions().status(personalSubject(a.userId)) }); }));
  router.post('/ai/subscriptions/chatgpt/disconnect', subscriptionCall(async (req, res) => { const a = await aiActor(req); exactBody(req.body ?? {}, []); res.json({ chatgpt: subscriptions().disconnect(personalSubject(a.userId)) }); }));
  const connectionReply=(result:any)=>({...result,payload:undefined,...(result.payload?{delegation:delegation.signManaged(result.payload),readable:agentCatalog({userId:result.payload.sub,roles:[],permissions:result.payload.ceil,departmentIds:[],permissionCeiling:result.payload.ceil,authorizationLoaded:true})}:{} )});
  router.get('/workspaces/:id/agent-identities',run(async(req,res)=>{const query=exactBody(req.query,['scope','cursor']);res.setHeader('Cache-Control','private, no-store');res.json(await repository.agentIdentities(actor(req),req.params.id,delegation.timestamp(),query.scope??'mine',query.cursor));}));
  router.post('/workspaces/:id/agent-identities',run(async(req,res)=>{const body=exactBody(req.body??{},['id','name','ownerId','mode']);res.setHeader('Cache-Control','private, no-store');res.status(201).json(await repository.createAgentIdentity(actor(req),req.params.id,body,delegation.timestamp()));}));
  router.post('/workspaces/:id/agent-identities/:identityId/configure',run(async(req,res)=>{const body=exactBody(req.body??{},['requestId','version','name','ownerId','mode','enabled']);res.setHeader('Cache-Control','private, no-store');res.json(await repository.configureAgentIdentity(actor(req),req.params.id,req.params.identityId,body,delegation.timestamp()));}));
  router.post('/workspaces/:id/agent-identities/:identityId/issue',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentIssueRateLimit);const body=exactBody(req.body??{},['requestId','version']);res.setHeader('Cache-Control','private, no-store');res.json(await repository.issueAgentServiceKey(current,req.params.id,req.params.identityId,body,delegation.makeServiceCredential,delegation.timestamp()));}));
  router.post('/workspaces/:id/agent-identities/:identityId/revoke',run(async(req,res)=>{const body=exactBody(req.body??{},['requestId','version']);res.setHeader('Cache-Control','private, no-store');res.json(await repository.revokeAgentServiceKey(actor(req),req.params.id,req.params.identityId,body,delegation.timestamp()));}));
  router.get('/workspaces/:id/agent-identities/:identityId/history',run(async(req,res)=>{const query=exactBody(req.query,['cursor']);res.setHeader('Cache-Control','private, no-store');res.json(await repository.agentIdentityHistory(actor(req),req.params.id,req.params.identityId,query.cursor));}));
  router.get('/workspaces/:id/agent-connections',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentConnectionRateLimit);const query=exactBody(req.query,['cursor']);res.setHeader('Cache-Control','private, no-store');res.json(await repository.agentConnections(current,req.params.id,query.cursor,delegation.timestamp()));}));
  router.get('/workspaces/:id/agent-connections/:connectionId',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentConnectionRateLimit);res.setHeader('Cache-Control','private, no-store');res.json(await repository.agentConnection(current,req.params.id,req.params.connectionId,delegation.timestamp()));}));
  router.post('/workspaces/:id/agent-connections',run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentConnectionRateLimit);const input=exactBody(req.body??{},['id','name','mode']);const result=await repository.createAgentConnection(current,req.params.id,input,delegation.prepareManaged,delegation.timestamp());res.setHeader('Cache-Control','private, no-store');res.status(201).json(connectionReply(result));}));
  for(const action of ['renew','revoke'] as const)router.post('/workspaces/:id/agent-connections/:connectionId/'+action,run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentConnectionRateLimit);const input=exactBody(req.body??{},['requestId','version']);const result=await repository.changeAgentConnection(current,req.params.id,req.params.connectionId,action,input,delegation.prepareManaged,delegation.timestamp());res.setHeader('Cache-Control','private, no-store');res.json(connectionReply(result));}));
  // Compatibility entry for the desktop bridge: all newly issued credentials are registered v2.
  router.post('/agent/delegations', run(async (req, res) => {
    const reqActor = applyUserRateLimit(req, checkAgentConnectionRateLimit);
    const body = exactBody(req.body ?? {}, ['mode','workspaceId','id']);
    if (body.mode !== undefined && body.mode !== 'read' && body.mode !== 'operate') fail('INVALID_INPUT', '委托类型无效', 400);
    const current = await repository.currentActor(reqActor, 'ai:chat');
    if(typeof body.workspaceId!=='string'||typeof body.id!=='string')fail('CONNECTION_UPGRADE_REQUIRED','请更新客户端后重新连接',400);
    const result=await repository.createAgentConnection(reqActor,body.workspaceId,{id:body.id,name:'桌面工作助手',mode:body.mode==='operate'?'operate':'read'},delegation.prepareManaged,delegation.timestamp());
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(201).json({...connectionReply(result),readable:agentCatalog({...current,permissionCeiling:result.payload.ceil})});
  }));
  // 标准 MCP 接口（JSON-RPC）：读取、命令目录、预演与执行普通命令；高敏感命令须本人在系统中确认。
  const TASK_SESSION_INSTRUCTIONS = '此连接仅处理已绑定的公司任务。先用bambook_task的status读取任务内容，再查询当前业务；不必选择公司或填写任务编号。等待本人确认时停止业务操作，确认后重新读取结果再续办。任务结束报告不代替正式业务审批或收付款结果。' + MCP_SOURCE_RULES;
  router.post('/mcp', run(async (req, res) => {
    const rawActor = (req as any).mcpPrechecked ? actor(req) : applyMcpRateLimit(req);
    if (!(req as any).mcpPrechecked) checkMcpProtocol(req, res);
    const currentActor = !isAgentActor(rawActor) && typeof repository.currentActor === 'function'
      ? await repository.currentActor(rawActor)
      : rawActor;
    const protocolVersion = typeof req.headers['mcp-protocol-version'] === 'string' ? req.headers['mcp-protocol-version'] : undefined;
    const describe = (error: any) => isTrustedPublicError(error) ? String(error.message) : '操作未完成，请稍后重试';
    const reply = await handleMcpMessage(repository as unknown as McpRepository, currentActor, req.body, describe, { protocolVersion });
    if (reply === null) { res.status(202).end(); return; }
    const paired: Array<{ request: Record<string, any> | undefined; response: Record<string, any> }> = Array.isArray(reply)
      ? (() => {
          const reqItems = Array.isArray(req.body)
            ? req.body.filter(item => {
                if (!item || typeof item !== 'object' || Array.isArray(item)) return true;
                const rec = item as Record<string, any>;
                return rec.jsonrpc !== '2.0' || typeof rec.method !== 'string' || rec.id !== undefined;
              })
            : [];
          return (reply as Array<Record<string, any>>).map((response, index) => ({
            request: reqItems[index] && typeof reqItems[index] === 'object' && !Array.isArray(reqItems[index]) ? reqItems[index] as Record<string, any> : undefined,
            response,
          }));
        })()
      : [{ request: req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, any> : undefined, response: reply as Record<string, any> }];
    if ((req as any).taskSession) {
      for (const { request: item, response } of paired) {
        const result = response.result;
        if (item?.method === 'initialize' && result?.protocolVersion) {
          res.set('Mcp-Session-Id', (req as any).taskSession);
          res.append('Access-Control-Expose-Headers', 'Mcp-Session-Id');
          result.instructions = TASK_SESSION_INSTRUCTIONS;
        }
        if (item?.method === 'tools/list' && Array.isArray(result?.tools)) {
          result.tools = taskMcpTools(currentActor);
        }
      }
    }
    if (isAgentActor(currentActor) && currentActor.agentTaskLease) {
      for (const { request: item, response } of paired) {
        const tool = item?.params?.name, result = response.result;
        if (item?.method === 'tools/call' && !['bambook_execute', 'bambook_task'].includes(tool) && !result?.isError) {
          let readData = result?.structuredContent;
          if (readData === undefined && typeof result?.content?.[0]?.text === 'string') {
            try { readData = JSON.parse(result.content[0].text); } catch { readData = undefined; }
          }
          if (readData !== undefined) {
            await repository.recordAgentTaskRead(currentActor, currentActor.agentTaskLease.workspaceId, readData);
          }
        }
      }
    }
    res.json(reply);
  }));
  router.get('/mcp', run(async (req, res) => {
    const rawActor = (req as any).mcpPrechecked ? actor(req) : applyMcpRateLimit(req);
    if (!(req as any).mcpPrechecked) checkMcpProtocol(req, res);
    if (!isAgentActor(rawActor) && typeof repository.currentActor === 'function') {
      await repository.currentActor(rawActor);
    }
    res.status(405).set('Allow', 'POST').end();
  }));
  router.delete('/mcp', run(async (req, res) => {
    const rawActor = (req as any).mcpPrechecked ? actor(req) : applyMcpRateLimit(req);
    if (!(req as any).mcpPrechecked) checkMcpProtocol(req, res);
    const currentActor = !isAgentActor(rawActor) && typeof repository.currentActor === 'function'
      ? await repository.currentActor(rawActor)
      : rawActor;
    if (isAgentActor(currentActor) && currentActor.agentTaskControlLease && currentActor.agentTaskWorkerId && typeof repository.releaseTaskSession === 'function') {
      await repository.releaseTaskSession(currentActor, currentActor.agentTaskWorkerId);
    }
    if (typeof (req as any).taskSession === 'string' && (req as any).taskSession) {
      revokeMcpSession((req as any).taskSession);
    }
    res.status(204).end();
  }));
  router.get('/workspaces/:id/agent/query', run(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { workspace, actor: current } = await repository.getForAgent(applyAgentReadRateLimit(req), req.params.id);
    const result={ workspace: { id: workspace.id, name: workspace.name, revision: workspace.revision }, ...agentQuery(workspace.state, current, { type: req.query.type, q: req.query.q, status: req.query.status, onlyOpen: req.query.onlyOpen ?? req.query.openOnly, overdueOnly: req.query.overdueOnly ?? req.query.overdue, sortBy: req.query.sortBy, sortOrder: req.query.sortOrder, limit: req.query.limit, offset: req.query.offset },mailRecordReadOptions(req)) };await repository.recordAgentTaskRead(actor(req),req.params.id,result);res.json(result);
  }));
  router.get('/workspaces/:id/agent/objects/:type/:objectId', run(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { workspace, actor: current } = await repository.getForAgent(applyAgentReadRateLimit(req), req.params.id);
    const result={ workspace: { id: workspace.id, name: workspace.name, revision: workspace.revision }, object: agentGet(workspace.state, current, req.params.type, req.params.objectId,workspace) };await repository.recordAgentTaskRead(actor(req),req.params.id,result);res.json(result);
  }));
  router.get('/workspaces/:id/agent/objects/:type/:objectId/related', run(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { workspace, actor: current } = await repository.getForAgent(applyAgentReadRateLimit(req), req.params.id);
    const result={ workspace: { id: workspace.id, name: workspace.name, revision: workspace.revision }, object: agentRelated(workspace.state, current, req.params.type, req.params.objectId,mailRecordReadOptions(req)) };await repository.recordAgentTaskRead(actor(req),req.params.id,result);res.json(result);
  }));
  router.get('/reviews', run(async (req,res)=>{res.setHeader('Cache-Control','private, no-store');res.json({reviews:await repository.listReviews(actor(req))});}));
  router.get('/reviews/:workspaceId/receipts/:requestId', run(async (req,res)=>{res.setHeader('Cache-Control','private, no-store');res.json({receipt:await repository.reviewReceipt(actor(req),req.params.workspaceId,req.params.requestId)});}));
  router.get('/reviews/:workspaceId/:reviewId/files/:fileId',run(async(req,res)=>{const current=applyUserRateLimit(req,checkFileDownloadRateLimit);const {file,bytes}=await repository.reviewFile(current,req.params.workspaceId,req.params.reviewId,req.params.fileId);res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Disposition',attachmentDisposition(file.name));res.type('application/octet-stream').send(Buffer.from(bytes));}));
  router.post('/reviews/:workspaceId/:reviewId/escalate', run(async (req,res)=>{const body=exactBody(req.body,['requestId','expectedRevision','reason']);res.json(await repository.escalateReview(actor(req),req.params.workspaceId,req.params.reviewId,body as any));}));
  router.post('/reviews/:workspaceId/:reviewId', run(async (req,res)=>{const body=exactBody(req.body,['requestId','expectedRevision','decision','note','signature']);if(body.signature!==undefined&&typeof exactBody(body.signature,['svg']).svg!=='string')fail('INVALID_INPUT','签字格式无效',400);res.json(await repository.decideReview(actor(req),req.params.workspaceId,req.params.reviewId,body as any));}));
  const weakEtagToken = (tag: string): string | null => {
    const trimmed = tag.trim();
    if (!trimmed) return null;
    if (trimmed === '*') return '*';
    const body = trimmed.startsWith('W/') || trimmed.startsWith('w/') ? trimmed.slice(2).trim() : trimmed;
    if (body.length < 2 || !body.startsWith('"') || !body.endsWith('"')) return null;
    return body;
  };
  const ifNoneMatchMatches = (header: string | undefined, etag: string): boolean => {
    if (!header) return false;
    const target = weakEtagToken(etag);
    if (!target) return false;
    let inQuotes = false;
    let start = 0;
    for (let i = 0; i <= header.length; i++) {
      const ch = header[i];
      if (ch === '"' && header[i - 1] !== '\\') inQuotes = !inQuotes;
      if (i === header.length || (ch === ',' && !inQuotes)) {
        const token = weakEtagToken(header.slice(start, i));
        if (token === '*' || token === target) return true;
        start = i + 1;
      }
    }
    return false;
  };
  const workspaceReadEtag = (prior: TokenPayload, workspace: Record<string, any> | null | undefined, serialized: string): string => {
    const id = typeof workspace?.id === 'string' ? workspace.id : 'unknown';
    const revision = typeof workspace?.revision === 'number' ? workspace.revision : 0;
    const updatedAt = typeof workspace?.updatedAt === 'string' ? workspace.updatedAt : '';
    const actorScope = {
      userId: prior.userId,
      companyId: prior.companyId ?? null,
      platformCompanyId: prior.platformCompany?.companyId ?? null,
      roles: [...(prior.roles ?? [])].sort(),
      roleIds: [...(prior.roleIds ?? [])].sort(),
      permissions: [...(prior.permissions ?? [])].sort(),
      grantedPermissions: prior.grantedPermissions ? [...prior.grantedPermissions].sort() : null,
      permissionCeiling: prior.permissionCeiling ? [...prior.permissionCeiling].sort() : null,
      businessAttributes: prior.businessAttributes ? [...prior.businessAttributes].sort() : null,
      globalBusinessScope: prior.globalBusinessScope ?? null,
      departmentIds: [...(prior.departmentIds ?? [])].sort(),
      agent: isAgentActor(prior)
        ? { sessionId: prior.agentSessionId, mode: prior.agentMode, workspaceId: prior.agentWorkspaceId ?? null, identityId: prior.agentIdentity?.id ?? null }
        : null,
      access: workspace?.access ?? null,
    };
    const digest = createHash('sha256')
      .update(id)
      .update('\0')
      .update(String(revision))
      .update('\0')
      .update(updatedAt)
      .update('\0')
      .update(JSON.stringify(actorScope))
      .update('\0')
      .update(serialized)
      .digest('base64url')
      .slice(0, 24);
    return `W/"ws-${id}-r${revision}-${digest}"`;
  };
  const replyWithWorkspaceRead = async (prior: TokenPayload, res: Response, read: () => Promise<object>, conditional?: { req: Request }) => {
    if (!prior?.userId) fail('UNAUTHENTICATED', '请先登录', 401);
    const key = prior.companyId ? 'company:' + prior.companyId : 'account:' + prior.userId;
    let reads = workspaceReads.get(key);
    if (!reads) {
      // Full snapshots share the database and JS thread. Limit each company before
      // opening a transaction so a burst leaves room for others' reads.
      reads = { lane: new Semaphore('mist-workspace-read', 3, { maxQueue: 48, queueTimeoutMs: 15_000 }), pending: 0 };
      workspaceReads.set(key, reads);
    }
    reads.pending++;
    const abortController = new AbortController();
    const onClose = () => { if (!res.writableEnded) abortController.abort(); };
    res.once('close', onClose);
    try {
      await reads.lane.run(async () => {
        if (res.destroyed || abortController.signal.aborted) return;
        const payload = await read();
        if (res.destroyed || abortController.signal.aborted) return;
        if (conditional) {
          const serialized = JSON.stringify(payload);
          const workspace = (payload as { workspace?: Record<string, any> }).workspace;
          const etag = workspaceReadEtag(prior, workspace, serialized);
          res.setHeader('ETag', etag);
          res.setHeader('Cache-Control', 'private, no-cache');
          const existingExpose = res.getHeader('Access-Control-Expose-Headers');
          const exposed = (Array.isArray(existingExpose) ? existingExpose.join(',') : String(existingExpose ?? ''))
            .split(',')
            .map(item => item.trim())
            .filter(Boolean);
          if (!exposed.some(item => item.toLowerCase() === 'etag')) {
            exposed.push('ETag');
            res.setHeader('Access-Control-Expose-Headers', exposed.join(', '));
          }
          res.vary('Accept-Encoding');
          res.vary('Cookie');
          res.vary('Authorization');
          if (ifNoneMatchMatches(conditional.req.get('If-None-Match'), etag)) {
            res.status(304).end();
            return;
          }
          res.type('application/json; charset=utf-8').send(serialized);
          return;
        }
        res.json(payload);
      }, { signal: abortController.signal });
    } catch (error: any) {
      if (error?.name === 'AbortError' && abortController.signal.aborted) return;
      throw error;
    } finally {
      res.off('close', onClose);
      if (--reads.pending === 0) workspaceReads.delete(key);
    }
  };
  router.get('/workspaces/default', run(async (req, res) => {
    const prior = actor(req);
    await replyWithWorkspaceRead(prior, res, async () => ({
      workspace: await repository.create(prior, { name: '公司业务', seed: prior.companyId ? 'empty' : 'demo' }, true),
    }), { req });
  }));
  router.get('/workspaces', run(async (req, res) => {
    const prior = actor(req);
    res.setHeader('Cache-Control', 'private, no-store');
    const summary = req.query.summary === '1';
    const read = async () => {
      const workspaces = summary ? await repository.listSummaries(prior) : await repository.list(prior);
      return { workspaces: isAgentActor(prior) ? workspaces.map(({ id, name, revision }) => ({ id, name, revision })) : workspaces };
    };
    if (summary) res.json(await read());
    else await replyWithWorkspaceRead(prior, res, read);
  }));
  router.get('/workspaces/archived',run(async(req,res)=>{res.setHeader('Cache-Control','private, no-store');res.json({workspaces:await repository.listArchived(actor(req))});}));
  router.post('/workspaces', run(async (req, res) => {
    const body = exactBody(req.body, ['name', 'slug', 'seed']);
    res.status(201).json({ workspace: await repository.create(actor(req), body as any) });
  }));
  router.get('/workspaces/:id', run(async (req, res) => {
    const prior = actor(req);
    await replyWithWorkspaceRead(prior, res, async () => ({ workspace: await repository.get(prior, req.params.id) }), { req });
  }));
  router.get('/workspaces/:id/revision', run(async (req, res) => { res.setHeader('Cache-Control', 'private, no-store'); res.json(await repository.revisionOf(actor(req), req.params.id)); }));
  router.post('/workspaces/:id/archive',run(async(req,res)=>{const body=exactBody(req.body,['requestId','expectedRevision']);res.json(await repository.changeArchive(actor(req),req.params.id,body as any,'archive'));}));
  router.post('/workspaces/:id/restore',run(async(req,res)=>{const body=exactBody(req.body,['requestId','expectedRevision']);res.json(await repository.changeArchive(actor(req),req.params.id,body as any,'restore'));}));
  router.post('/workspaces/:id/members',run(async(req,res)=>{const body=exactBody(req.body,['requestId','expectedRevision','action','account']);res.json(await repository.changeMember(actor(req),req.params.id,body as any));}));
  router.get('/workspaces/:id/assistant/status',run(async(req,res)=>{res.setHeader('Cache-Control','private, no-store');if(typeof repository.authorizeAssistantStatus==='function')await repository.authorizeAssistantStatus(actor(req),req.params.id);else await repository.getForAssistant(actor(req),req.params.id);res.json(getMistAssistantStatus(options.assistantDeps));}));
  router.get('/workspaces/:id/daily-brief',run(async(req,res)=>{
    const current=actor(req);
    if(!current?.userId)fail('UNAUTHORIZED','请先登录',401);
    checkDailyBriefRateLimit(current.userId);
    exactBody(req.query,['locale']);
    res.setHeader('Cache-Control','private, no-store');
    res.json(await repository.getDailyBrief(current,req.params.id,req.query.locale ?? req.get('X-Bambook-Locale'),options.assistantDeps));
  }));
  router.post('/workspaces/:id/daily-brief/refresh',run(async(req,res)=>{
    const current=actor(req);
    if(!current?.userId)fail('UNAUTHORIZED','请先登录',401);
    checkDailyBriefRefreshRateLimit(current.userId);
    const body=exactBody(req.body ?? {},['locale']);
    res.setHeader('Cache-Control','private, no-store');
    res.json(await repository.getDailyBrief(current,req.params.id,body.locale ?? req.get('X-Bambook-Locale'),options.assistantDeps,{forceRefresh:true}));
  }));
  router.post('/workspaces/:id/assistant',run(async(req,res)=>{
    const current=actor(req);
    if(!current?.userId)fail('UNAUTHORIZED','请先登录',401);
    checkAssistantRateLimit(current.userId);
    const wantsStream=typeof req.get('Accept')==='string'&&req.get('Accept')!.includes('text/event-stream');
    const userKey=current.userId;
    const requestToken=pickRequestToken(req);
    if(wantsStream)assertSseStreamCapacity(userKey,sseLimits);
    const releaseUserSlot=acquireAssistantUserSlot(userKey);
    try{
      const body=withResponseLocale(req.body,req.get('X-Bambook-Locale'));
      const hasSingleTxContinuation=typeof repository.authorizeAssistantContinuation==='function';
      const canUseLightweightContinuation=(isAssistantFastContinuationBody(body)||isAssistantLightweightAuthBody(body))
        &&(hasSingleTxContinuation||(typeof repository.authorizeAssistantStatus==='function'&&typeof repository.revisionOf==='function'));
      const context=canUseLightweightContinuation
        ? await(async()=>{
            if(hasSingleTxContinuation){
              const auth=await repository.authorizeAssistantContinuation(current,req.params.id);
              return{
                workspace:{id:auth.id,name:auth.name??'',revision:auth.revision,ownerId:auth.actor.userId,access:{role:'member' as const,canManageMembers:false,hidden:[]},state:{} as any},
                actor:auth.actor,
              };
            }
            await repository.authorizeAssistantStatus(current,req.params.id);
            const freshActor=typeof repository.currentActor==='function'?await repository.currentActor(current,'ai:chat'):current;
            const head=await repository.revisionOf(current,req.params.id);
            return{
              workspace:{id:head.id,name:'',revision:head.revision,ownerId:freshActor.userId,access:{role:'member' as const,canManageMembers:false,hidden:[]},state:{} as any},
              actor:freshActor,
            };
          })()
        : await repository.getForAssistant(current,req.params.id);
      const controller=new AbortController();
      res.once('close',()=>{if(!res.writableEnded)controller.abort();});
      if(!wantsStream){
        res.json(await runMistAssistant({...context,body,signal:controller.signal,preAcquiredUserSlot:releaseUserSlot},options.assistantDeps));
        return;
      }
      if(isResponseClosed(res)||req.aborted)return;
      let keepAlive:ReturnType<typeof setInterval>|undefined;
      let verifying=false;
      let finishedNormally=false;
      let untrack:(()=>void)|undefined;
      const clearKeepAlive=()=>{
        if(keepAlive!==undefined){
          clearInterval(keepAlive);
          keepAlive=undefined;
        }
      };
      const onReqAborted=()=>{
        writer.close(true);
      };
      const writer=createSseBackpressureWriter(res,{
        drainTimeoutMs:sseDrainTimeoutMs,
        maxBufferChars:MAX_STREAM_BUFFER_CHARS,
        doneCarriesFullResult:true,
        onCleanup:()=>{
          clearKeepAlive();
          req.off('aborted',onReqAborted);
          if(!finishedNormally&&!controller.signal.aborted)controller.abort();
          untrack?.();
        },
      });
      untrack=trackActiveSseStream(res,{
        userKey,
        limits:sseLimits,
        onCleanup:writer.cleanup,
        onForceClose:()=>{
          if(!controller.signal.aborted)controller.abort();
        },
      })??undefined;
      if(!untrack)return;
      req.once('aborted',onReqAborted);
      try{
        res.status(200);
        res.setHeader('Content-Type','text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control','no-cache, no-transform');
        res.setHeader('Connection','keep-alive');
        res.setHeader('X-Accel-Buffering','no');
        res.flushHeaders?.();
        if(writer.isClosed()||isResponseClosed(res)){writer.close(true);return;}
        writer.writeRaw(': ok\n\n');
        if(writer.isClosed()||isResponseClosed(res))return;
        const assistantAuthorityKey = (a: TokenPayload | undefined) => JSON.stringify([
          (a?.permissions ?? []).slice().sort(),
          (a?.roleIds ?? []).slice().sort(),
          (a?.departmentIds ?? []).slice().sort(),
          (a?.businessAttributes ?? []).slice().sort(),
          a?.globalBusinessScope === true,
          a?.isDepartmentHead === true,
          (a?.permissionCeiling ?? []).slice().sort(),
        ]);
        const isAssistantTokenExpired = (a: TokenPayload | undefined): boolean => {
          let exp = (a as (TokenPayload & { exp?: unknown }) | undefined)?.exp;
          if ((typeof exp !== 'number' || !Number.isFinite(exp)) && typeof requestToken === 'string') {
            const parts = requestToken.split('.');
            if (parts.length === 3) {
              try {
                const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: unknown };
                exp = payload.exp;
              } catch { /* ignore */ }
            }
          }
          return typeof exp === 'number' && Number.isFinite(exp) && Date.now() >= exp * 1000;
        };
        const initialAuthorityKey = assistantAuthorityKey(context.actor);
        const recheckAssistantSession = async (): Promise<boolean> => {
          if (isAgentActor(current)) return true;
          if (isAssistantTokenExpired(current)) return false;
          if (await checkSessionRevoked(current, req, requestToken)) return false;
          if (typeof repository.currentActor === 'function') {
            const live = await repository.currentActor(current, 'ai:chat');
            if (assistantAuthorityKey(live) !== initialAuthorityKey) return false;
          }
          return true;
        };
        keepAlive=setInterval(()=>{
          if(verifying||writer.isClosed())return;
          if(isResponseClosed(res)){writer.close(true);return;}
          verifying=true;
          void(async()=>{
            try{
              if(!await recheckAssistantSession()){
                writer.close(true);
                return;
              }
              if(writer.isClosed()||isResponseClosed(res)){writer.close(true);return;}
              if(!writer.isBackpressured())writer.writeRaw(': ping\n\n');
            }catch{
              writer.close(true);
            }finally{
              verifying=false;
            }
          })();
        },sseHeartbeatMs);
        keepAlive.unref?.();
        const result=await runMistAssistant({
          ...context,body,signal:controller.signal,preAcquiredUserSlot:releaseUserSlot,
          onDelta:chunk=>{if(!writer.isClosed()&&!isResponseClosed(res)&&chunk)writer.send('delta',{chunk});},
        },options.assistantDeps);
        if(!writer.isClosed()&&!isResponseClosed(res)){
          let stillAuthorized = true;
          try {
            stillAuthorized = await recheckAssistantSession();
          } catch {
            stillAuthorized = false;
          }
          if (!stillAuthorized || writer.isClosed() || isResponseClosed(res)) {
            writer.close(true);
            return;
          }
          finishedNormally=true;
          writer.endWithEvent('done',result);
        }
      }catch(error){
        if(!writer.isClosed()&&!isResponseClosed(res)){
          const message=error instanceof MistApiError?error.message:'模型服务暂时不可用，请稍后重试；业务数据没有被修改';
          const code=error instanceof MistApiError?error.code:'MIST_ASSISTANT_FAILED';
          finishedNormally=true;
          writer.endWithEvent('error',{code,message});
        }
      }finally{
        if(isResponseClosed(res)||!writer.isBackpressured()||!writer.hasPendingTerminal()){
          writer.close(isResponseClosed(res));
        }
      }
    }finally{
      releaseUserSlot();
    }
  }));
  router.post('/workspaces/:id/quotation-cost-advisor',run(async(req,res)=>{
    const current=actor(req);
    if(!current?.userId)fail('UNAUTHORIZED','请先登录',401);
    checkQuoteAdvisorRateLimit(current.userId);
    const context=await repository.getForAssistant(current,req.params.id);
    const controller=new AbortController();
    res.once('close',()=>{if(!res.writableEnded)controller.abort();});
    res.setHeader('Cache-Control','private, no-store');
    res.json(await runQuoteCostAdvisor({...context,body:withResponseLocale(req.body,req.get('X-Bambook-Locale')),signal:controller.signal},options.assistantDeps));
  }));
  router.get('/workspaces/:id/team-scopes', run(async (req, res) => { res.setHeader('Cache-Control', 'private, no-store'); res.json(await repository.teamScopes(actor(req), req.params.id)); }));
  router.get('/workspaces/:id/internal-receivers', run(async (req, res) => { res.setHeader('Cache-Control', 'private, no-store'); res.json(await repository.internalReceivers(actor(req), req.params.id)); }));
  router.post('/workspaces/:id/team-scopes/preview', run(async (req, res) => { res.json(await repository.previewTeamScope(actor(req), req.params.id, exactBody(req.body, ['teamId', 'conditions', 'picks', 'exclusions', 'note']))); }));
  router.post('/workspaces/:id/commands', run(async (req, res) => {
    const body = exactBody(req.body, ['requestId', 'expectedRevision', 'command', 'reauth', 'signature']);
    if (body.signature !== undefined && typeof exactBody(body.signature, ['svg']).svg !== 'string') fail('INVALID_INPUT', '签字格式无效', 400);
    exactBody(body.command, ['type', 'payload']);
    if (body.reauth !== undefined && (body.command?.type !== 'agent.proposal.confirm' || typeof exactBody(body.reauth, ['password']).password !== 'string')) fail('INVALID_INPUT', '只有确认 Agent 提议时可附带登录密码复验', 400);
    const result = await repository.execute(actor(req), req.params.id, body as any);
    if (body.command?.type === 'agent.task.cancel' && typeof body.command?.payload?.id === 'string') {
      notifyTaskStopped(req.params.id, body.command.payload.id, 'cancelled');
    }
    res.json(result);
  }));
  // 智能邮箱真实收发：凭据只写入服务端，响应只含公司投影与操作结果。
  const mail = options.mail ?? new MistMailService(repository, new MistMailCredentials(options.mailCredentialsRoot ?? process.env.MIST_MAIL_CREDENTIAL_DIR ?? path.resolve(__dirname, '../../private/mist-mail-credentials')), options.mailTransport);
  const mailCall = (handler: (req: Request) => Promise<any>) => run(async (req, res) => { res.setHeader('Cache-Control', 'private, no-store'); const result = await handler(req); res.json({ workspace: result.workspace, receipt: result.receipt, ...(result.sync ? { sync: result.sync } : {}), ...(result.send ? { send: result.send } : {}), ...(typeof result.persisted === 'boolean' ? { persisted: result.persisted } : {}) }); });
  router.get('/workspaces/:id/agent/files/:fileId/text',run(async(req,res)=>{
    const currentActor=applyAgentReadRateLimit(req);
    exactBody(req.query,['maxChars','cursor']);
    const {workspace}=await repository.getForAgent(currentActor,req.params.id);
    const raw=req.query.maxChars,maxChars=raw===undefined?undefined:/^\d+$/.test(String(raw))?Number(raw):NaN;
    let object;try{object=await repository.fileText(currentActor,req.params.id,req.params.fileId,maxChars,req.query.cursor);}catch(error){if(isFileTextValidationError(error))fail('INVALID_INPUT',error.message,400);throw error;}
    const result={workspace:{id:workspace.id,name:workspace.name,revision:workspace.revision},object};
    await repository.recordAgentTaskRead(currentActor,req.params.id,result);res.setHeader('Cache-Control','private, no-store');res.json(result);
  }));
  router.get('/workspaces/:id/agent/mail-receiving',run(async(req,res)=>{const currentActor=applyAgentReadRateLimit(req);exactBody(req.query,[]);const {workspace}=await repository.getForAgent(currentActor,req.params.id);const mailData=typeof repository.mailReceivingAndStateViews==='function'?await repository.mailReceivingAndStateViews(currentActor,req.params.id):{items:await mail.receivingViews(currentActor,req.params.id),stateResults:await repository.mailStateViews(currentActor,req.params.id)};const result={workspace:{id:workspace.id,revision:workspace.revision},results:mailData.items,stateResults:mailData.stateResults,serviceAvailable:options.mailReceiver?.running===true};await repository.recordAgentTaskRead(currentActor,req.params.id,result);res.setHeader('Cache-Control','private, no-store');res.json(result);}));
  router.get('/workspaces/:id/email/states',run(async(req,res)=>{exactBody(req.query,[]);const rawActor=actor(req);const currentActor=isAgentActor(rawActor)?applyAgentReadRateLimit(req):rawActor;const payload={serviceAvailable:options.mailReceiver?.running===true,items:await repository.mailStateViews(currentActor,req.params.id)};if(isAgentActor(currentActor))await repository.recordAgentTaskRead(currentActor,req.params.id,payload);res.setHeader('Cache-Control','private, no-store');res.json(payload);}));
  router.get('/workspaces/:id/email/receiving',run(async(req,res)=>{exactBody(req.query,[]);const rawActor=actor(req);const currentActor=isAgentActor(rawActor)?applyAgentReadRateLimit(req):rawActor;const payload={serviceAvailable:options.mailReceiver?.running===true,items:await mail.receivingViews(currentActor,req.params.id)};if(isAgentActor(currentActor))await repository.recordAgentTaskRead(currentActor,req.params.id,payload);res.setHeader('Cache-Control','private, no-store');res.json(payload);}));
  router.put('/workspaces/:id/email/accounts/:accountId/receiving',run(async(req,res)=>{const body=exactBody(req.body??{},['enabled','requestId','version','sourceGeneration']);if(body.enabled===true&&!options.mailReceiver?.running)fail('MAIL_RECEIVER_UNAVAILABLE','自动收件服务未运行，请稍后重试',503);res.setHeader('Cache-Control','private, no-store');res.json({item:await mail.setReceiving(actor(req),req.params.id,req.params.accountId,body)});}));
  router.put('/workspaces/:id/email/accounts/:accountId/credential', mailCall(req => {
    checkMailSyncRateLimit(actor(req).userId);
    return mail.bindCredential(actor(req), req.params.id, req.params.accountId, exactBody(req.body, ['password']).password);
  }));
  router.delete('/workspaces/:id/email/accounts/:accountId/credential', mailCall(req => {
    checkMailSyncRateLimit(actor(req).userId);
    return mail.disconnect(actor(req), req.params.id, req.params.accountId);
  }));
  router.post('/workspaces/:id/email/accounts/:accountId/sync', mailCall(req => {
    checkMailSyncRateLimit(actor(req).userId);
    exactBody(req.body ?? {}, []);
    return mail.sync(actor(req), req.params.id, req.params.accountId);
  }));
  router.post('/workspaces/:id/email/messages/:messageId/analyze', mailCall(req => {
    checkEmailAnalyzeRateLimit(actor(req).userId);
    const controller = new AbortController(); req.res!.once('close', () => { if (!req.res!.writableEnded) controller.abort(); });
    return analyzeEmail(repository, actor(req), req.params.id, req.params.messageId, withResponseLocale(req.body, req.get('X-Bambook-Locale')), controller.signal);
  }));
  router.post('/workspaces/:id/email/sends', mailCall(req => {
    checkMailSendRateLimit(actor(req).userId);
    return mail.send(actor(req), req.params.id, exactBody(req.body, ['requestKey', 'draftId', 'input', 'forwardOfId']));
  }));
  router.post('/workspaces/:id/email/sends/:sendId/retry', mailCall(req => {
    checkMailSendRateLimit(actor(req).userId);
    return mail.retry(actor(req), req.params.id, req.params.sendId, exactBody(req.body ?? {}, ['confirmUnknown']).confirmUnknown);
  }));
  router.post('/workspaces/:id/email/sends/:sendId/verify', mailCall(req => {
    checkMailSyncRateLimit(actor(req).userId);
    exactBody(req.body ?? {}, []);
    return mail.verify(actor(req), req.params.id, req.params.sendId);
  }));
  router.post('/workspaces/:id/fabric-cost/calc', run(async (req, res) => {
    const current = applyUserRateLimit(req, checkFileDownloadRateLimit);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await repository.fabricCostCalc(current, req.params.id, exactBody(req.body ?? {}, ['standardId', 'input'])));
  }));
  router.get('/workspaces/:id/receipts/:requestId', run(async (req, res) => { res.setHeader('Cache-Control', 'private, no-store'); res.json({ receipt: await repository.receipt(actor(req), req.params.id, req.params.requestId) }); }));
  router.get('/workspaces/:id/agent-audits', run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentAuditRateLimit);res.setHeader('Cache-Control','private, no-store');res.json(await repository.agentAudits(current,req.params.id,req.query as any));}));
  router.get('/workspaces/:id/agent-audits/:requestId', run(async(req,res)=>{const current=applyUserRateLimit(req,checkAgentAuditRateLimit);res.setHeader('Cache-Control','private, no-store');res.json(await repository.agentAudit(current,req.params.id,req.params.requestId,req.query as any));}));
  router.get('/workspaces/:id/credits/:creditId/versions/:versionId/preview.pdf', run(async (req, res) => {
    const current = applyUserRateLimit(req, checkPdfPreviewRateLimit);
    const document = await repository.previewCreditDocument(current, req.params.id, req.params.creditId, req.params.versionId);
    res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', attachmentDisposition(document.name));
    res.setHeader('X-Document-SHA256', document.sha256); res.type('application/pdf').send(Buffer.from(document.bytes));
  }));
  router.get('/workspaces/:id/credits/:creditId/versions/:versionId/document.pdf', run(async (req, res) => {
    const current = applyUserRateLimit(req, checkFileDownloadRateLimit);
    const document = await repository.downloadCreditDocument(current, req.params.id, req.params.creditId, req.params.versionId);
    res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', attachmentDisposition(document.name));
    res.setHeader('X-Document-SHA256', document.sha256); res.type('application/pdf').send(Buffer.from(document.bytes));
  }));
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MIST_FILE_MAX_BYTES, files: 1, fields: 3, fieldSize: 200 } }).single('file');
  router.post('/workspaces/:id/files', (req: Request, res: Response, next: NextFunction) => {
    const current = actor(req);
    if (!current?.userId) { publicError(res, new MistApiError('UNAUTHORIZED', '请先登录', 401)); return; }
    try {
      checkFileUploadRateLimit(current.userId);
    } catch (error) {
      publicError(res, error);
      return;
    }
    // Check owner/account and workspace membership via lightweight revision query before allocating an uploaded body.
    if (isResponseClosed(res)) return;
    let earlyClosed = false;
    const onEarlyClose = () => { earlyClosed = true; };
    const earlySocket = res.socket;
    res.once('close', onEarlyClose);
    res.once('error', onEarlyClose);
    earlySocket?.once('close', onEarlyClose);
    earlySocket?.once('error', onEarlyClose);
    const detachEarlyClose = () => {
      res.off('close', onEarlyClose);
      res.off('error', onEarlyClose);
      earlySocket?.off('close', onEarlyClose);
      earlySocket?.off('error', onEarlyClose);
    };
    void (async () => {
      let authorized = false;
      try {
        await (repository as MistRepository).revisionOf(current, req.params.id, { requireUploadPermission: true });
        authorized = true;
      } catch (error) {
        if (!earlyClosed && !isResponseClosed(res)) publicError(res, error);
      } finally {
        detachEarlyClose();
      }
      if (!authorized || earlyClosed || isResponseClosed(res)) return;
      let release: () => void;
      try { release = acquireUploadSlot(current.userId); } catch (error) { publicError(res, error); return; }
      res.once('finish', release); res.once('close', release); res.once('error', release);
      if (isResponseClosed(res)) { res.off('finish', release); res.off('close', release); res.off('error', release); release(); return; }
      upload(req, res, error => {
        if (error) { release(); if (!isResponseClosed(res)) publicError(res, new MistApiError('INVALID_UPLOAD', '请上传单个不超过50MiB的文件', 400)); return; }
        next();
      });
    })();
  }, run(async (req, res) => {
    const body = exactBody(req.body, ['requestId', 'expectedRevision', 'claimId']);
    if (!req.file) fail('FILE_REQUIRED', '请选择实际文件', 400);
    if (typeof body.expectedRevision !== 'string' || !/^\d+$/.test(body.expectedRevision) || !Number.isSafeInteger(Number(body.expectedRevision))) fail('INVALID_INPUT', '公司版本无效', 400);
    res.status(201).json(await repository.upload(actor(req), req.params.id, { requestId: body.requestId, expectedRevision: Number(body.expectedRevision),...(Object.prototype.hasOwnProperty.call(body,'claimId')?{claimId:body.claimId}:{}) }, { bytes: req.file!.buffer, name: req.file!.originalname, multipartFilename: true, mimeType: req.file!.mimetype }));
  }));
  router.get('/workspaces/:id/files/:fileId', run(async (req, res) => {
    const current = actor(req);
    if (current?.userId) checkFileDownloadRateLimit(current.userId);
    const preview = req.query.preview === undefined ? undefined : req.query.preview;
    if (preview !== undefined && (typeof preview !== 'string' || !['thumb','display','cutout-thumb','cutout-display'].includes(preview))) fail('INVALID_INPUT', '图片预览尺寸无效', 400);
    const { file, bytes,cutout } = await repository.download(actor(req), req.params.id, req.params.fileId, preview as ImagePreviewMode | undefined);
    res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    if (preview) {
      if(cutout)res.setHeader('X-Bambook-Cutout',cutout);
      res.type('image/webp').send(Buffer.from(bytes));
      return;
    }
    res.setHeader('Content-Disposition', attachmentDisposition(file.name));
    res.type('application/octet-stream').send(Buffer.from(bytes));
  }));
  return Object.assign(router, { closeActiveStreams });
}
