/**
 * LLM Provider 链 — 批次 2a「LLM 网关备用 provider 配置化」
 *
 * 改造前：createArkLLMCompleter 单 provider（ARK baseUrl + env key 链），
 * 主 provider 不可用时 agentLoop 直接 llm_failure 收尾，无降级通道。
 *
 * 设计：
 *   1. provider 链由 env 声明式配置——主 provider（沿用现有 ARK 语义，向后兼容）
 *      + 最多两组备用（BAMBOOK_LLM_BACKUP_* / BAMBOOK_LLM_BACKUP2_*）。
 *      备用需 URL + KEY 齐备才启用；MODEL 缺省回落全局默认（BAMBOOK_MODEL_NAME）。
 *   2. 失败转移策略：请求级逐个尝试（网络错误 / 非 2xx / 流中断 → 下一个 provider）；
 *      AbortError（用户取消/会话超时/上游 superseded）不转移，直接抛出。
 *   3. 不做后台健康探测——失败转移本身就是探测，避免常驻探针的复杂度与额外配额消耗。
 *   4. 全链失败抛语义化错误 LLM_ALL_PROVIDERS_FAILED（附逐 provider 失败摘要），
 *      上层可观测、可排查。
 *   5. 每次 complete 动态 resolve 链（与改造前读 env 行为一致，支持运行时调整配置）。
 *   6. 平台管理员在「平台设置 › 平台 AI 模型」维护的 API 提供方与平台 ChatGPT 套餐按其设定顺序在前，
 *      env 提供方始终排在最后兜底（见 platformProviders.ts）。
 */

/** Non-enumerable symbol attaching the rejected model reply to validateResponse errors (never serialized to logs/HTTP). */
export const LLM_INVALID_RESPONSE_REPLY = Symbol('LLM_INVALID_RESPONSE_REPLY');

export type LlmProviderConfig = {
  id: string;
  baseUrl: string;
  apiKey: string;
  model: string;
};

export type LlmCompletionInput = {
  systemPrompt: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  images?: Array<{ name: string; url: string }>;
  model?: string;
  temperature?: number;
  signal: AbortSignal;
  jsonMode?: boolean;
  /** Disable hidden chain-of-thought reasoning on supported Ark models (e.g. deepseek-v4.1-flash). */
  disableThinking?: boolean;
  /** Optional upper bound on generated tokens (forwarded as max_tokens to OpenAI-compatible APIs). */
  maxTokens?: number;
  onDelta?: (chunk: string) => void;
  /** Optional callback to atomically retract partial streamed preview before failing over to another provider. */
  onAttemptReset?: () => void;
  /** Optional absolute epoch ms deadline for the overall request, used to share remaining budget across healthy providers. */
  deadlineAt?: number;
  /** Optional per-call response validator overriding completer-level validateResponse. */
  validateResponse?: (response: string) => void;
  /** Recheck caller authority before sending the same input to another provider. */
  beforeFallback?: () => Promise<void>;
};

import { createHash } from 'node:crypto';
import { codexSubscriptions, PLATFORM_SUBJECT, type CodexSubscriptionService } from './codexSubscription';
import { platformReasoning, type PlatformAiProfile } from './platformModel';
import { platformProviders, type PlatformApiProvider, type PlatformProviderStore } from './platformProviders';
import { aiFetch } from './outboundProxy';
import { readResponseTextLimited, ResponseBodyTooLargeError } from './ioHelpers';
import { normalizeJsonModeText } from '../shared/jsonExtract';
import { logger } from '../lib/logger';
import { formatSafeErrorWithUrls } from '../mist/redactLogError';

const DEFAULT_LLM_BASE_URL = 'https://ark.cn-beijing.volces.com/api/coding/v3';
const DEFAULT_LLM_MODEL = 'ark-code-latest';

function resolvePrimaryApiKey(): string {
  return (
    process.env.ARK_API_KEY ||
    process.env.VOLCENGINE_API_KEY ||
    process.env.TENCENT_API_KEY ||
    process.env.ZHIPU_API_KEY ||
    ''
  ).trim();
}

function resolveGlobalModel(): string {
  return String(process.env.BAMBOOK_MODEL_NAME || DEFAULT_LLM_MODEL).trim();
}

function resolveBackupProvider(envPrefix: 'BAMBOOK_LLM_BACKUP' | 'BAMBOOK_LLM_BACKUP2'): LlmProviderConfig | null {
  const baseUrl = process.env[`${envPrefix}_URL`]?.trim().replace(/\/+$/, '');
  const apiKey = process.env[`${envPrefix}_KEY`]?.trim();
  if (!baseUrl || !apiKey) return null;
  return {
    id: envPrefix === 'BAMBOOK_LLM_BACKUP' ? 'backup' : 'backup2',
    baseUrl,
    apiKey,
    model: process.env[`${envPrefix}_MODEL`]?.trim() || resolveGlobalModel(),
  };
}

const platformConfig = (p: PlatformApiProvider): LlmProviderConfig => ({ id: 'platform:' + p.id, baseUrl: p.baseUrl, apiKey: p.apiKey, model: p.model });

/**
 * 全部可用 API provider（不含 ChatGPT 套餐）：平台管理员维护的启用项按设定顺序 → env 兜底。
 * 为空时调用方据此报"未配置"。
 */
export function resolveLlmProviderChain(store: Pick<PlatformProviderStore, 'chain'> = platformProviders()): LlmProviderConfig[] {
  let platformSteps: LlmProviderConfig[] = [];
  try {
    platformSteps = store.chain().flatMap(step => step.kind === 'api' ? [platformConfig(step.provider)] : []);
  } catch (err) {
    logger.warn('[LLM] 平台模型提供商配置读取失败，降级至环境变量兜底链', { error: formatSafeErrorWithUrls(err) });
  }
  return [...platformSteps, ...resolveEnvProviderChain()];
}

/**
 * 解析 env 声明的有序 provider 链：主 provider（ARK 语义）→ backup → backup2。
 * 主 provider 未配置任何 key 且无备用时返回空数组。
 */
export function resolveEnvProviderChain(): LlmProviderConfig[] {
  const chain: LlmProviderConfig[] = [];
  const primaryApiKey = resolvePrimaryApiKey();
  if (primaryApiKey) {
    chain.push({
      id: 'primary',
      baseUrl: String(process.env.BAMBOOK_MODEL_BASE_URL || DEFAULT_LLM_BASE_URL).replace(/\/+$/, ''),
      apiKey: primaryApiKey,
      model: resolveGlobalModel(),
    });
  }
  const backup = resolveBackupProvider('BAMBOOK_LLM_BACKUP');
  if (backup) chain.push(backup);
  const backup2 = resolveBackupProvider('BAMBOOK_LLM_BACKUP2');
  if (backup2) chain.push(backup2);
  return chain;
}

/**
 * 链式 LLM completer：逐 provider 尝试，AbortError 直抛，全链失败抛
 * LLM_ALL_PROVIDERS_FAILED。同一 provider 内保持"流式优先、流式失败降级非流式"。
 */
export type LlmCompleterOptions = {
  /** 平台 AI 功能档位；平台 ChatGPT 订阅已连接时按档位推理强度优先使用。 */
  platformProfile?: PlatformAiProfile;
  subscriptions?: Pick<CodexSubscriptionService, 'isConnected' | 'complete'>;
  platformProviders?: Pick<PlatformProviderStore, 'chain'>;
  validateResponse?: (response: string) => void;
  /** 流式首字节超时（毫秒），默认 30_000。 */
  streamFirstByteTimeoutMs?: number;
  /** 流式块间空闲超时（毫秒），默认 20_000。 */
  streamIdleTimeoutMs?: number;
};

// Reserve time for a second provider inside the Agent's / Assistant's overall model deadline.
const AGENT_PROVIDER_ATTEMPT_MS = 45_000;
const ASSISTANT_PROVIDER_ATTEMPT_MS = 25_000;
const ASSISTANT_SUBSCRIPTION_ATTEMPT_MS = 60_000;
const KIMI_VISION_ATTEMPT_MS = 25_000;
const STREAM_FIRST_BYTE_TIMEOUT_MS = 30_000;
const STREAM_FIRST_BYTE_TIMEOUT_WITH_BACKUP_MS = 15_000;
const STREAM_IDLE_TIMEOUT_MS = 20_000;
const STREAM_TOTAL_TIMEOUT_MS = 180_000;
const DEFAULT_NON_STREAM_TIMEOUT_MS = 60_000;
const FALLBACK_NON_STREAM_TIMEOUT_MS = 20_000;
const MIN_STREAM_FALLBACK_BUDGET_MS = 1_500;
const MAX_NON_STREAM_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_ERROR_RESPONSE_BYTES = 64 * 1024;
const MAX_STREAM_BUFFER_CHARS = 1024 * 1024;
const MAX_STREAM_TEXT_CHARS = 1024 * 1024;
const ARK_AGENT_PLAN_URL = 'https://ark.cn-beijing.volces.com/api/plan/v3';
const ARK_KIMI = 'kimi-k3.1-pro';
const ARK_DEEPSEEK_FLASH = 'deepseek-v4.1-flash';

export const LLM_CIRCUIT_FAILURE_THRESHOLD = 3;
export const LLM_CIRCUIT_COOLDOWN_MS = 60_000;

const NON_RETRYABLE_JSON_OBJECT_PATTERN = /InvalidParameter\.Model|model[_ ](?:not[_ ]found|unavailable|not[_ ]available)|model.{0,80}(?:does not exist|not found|not supported)|context[_ ]length|maximum context/i;

function isRetryableWithoutJsonObject(status: number, diagnostic: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return !NON_RETRYABLE_JSON_OBJECT_PATTERN.test(diagnostic);
}

const THINKING_PARAM_ERROR_PATTERN = /\bthinking\b|reasoning/i;

function isThinkingParamError(status: number, diagnostic: string): boolean {
  if (status !== 400 && status !== 422) return false;
  if (NON_RETRYABLE_JSON_OBJECT_PATTERN.test(diagnostic)) return false;
  return THINKING_PARAM_ERROR_PATTERN.test(diagnostic);
}

const STREAM_UNSUPPORTED_PATTERN = /stream(?:ing)?\b.{0,40}(?:not\s*support|unsupported|disable|invalid)|不支持.{0,10}流式/i;

function isStreamUnsupportedError(status: number, diagnostic: string): boolean {
  if (status === 405 || status === 501) return true;
  if (status !== 400 && status !== 422) return false;
  return STREAM_UNSUPPORTED_PATTERN.test(diagnostic);
}

class ProviderHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryableWithoutJsonObject = false,
    readonly streamUnsupported = false,
    readonly thinkingUnsupported = false,
  ) {
    super(message);
    this.name = 'ProviderHttpError';
  }
}

class ProviderNetworkError extends Error {
  readonly cause?: { code: string };
  constructor(message: string, readonly networkCode = '') {
    super(message);
    this.name = 'ProviderNetworkError';
    if (networkCode) this.cause = { code: networkCode };
  }
}

function mapProviderHttpErrorMessage(status: number, rawDetail: string): string {
  const detail = rawDetail.trim();
  if (status === 401 || status === 403 || /invalid[_ ]api[_ ]key|unauthorized|authentication|incorrect api key/i.test(detail)) {
    return '模型服务认证失败，请检查密钥配置';
  }
  if (status === 404 || /InvalidParameter\.Model|model[_ ](?:not[_ ]found|unavailable|not[_ ]available)|model.{0,80}(?:does not exist|not found|not supported)/i.test(detail)) {
    return '模型接口地址或模型标识不可用，请检查接口地址与模型配置';
  }
  if (status === 429 || /rate[_ ]limit|too many requests|insufficient[_ ]quota|quota|balance/i.test(detail)) {
    return '模型服务请求频率受限或额度不足，请稍后重试';
  }
  if ((status === 400 || status === 422) && /context[_ ]length|maximum context|too long/i.test(detail)) {
    return '请求内容超出模型上下文长度限制';
  }
  if (status === 400 || status === 422) {
    return '模型服务拒绝了请求参数，请检查模型配置';
  }
  if (status === 408 || status === 504) {
    return '连接模型服务超时，请稍后重试';
  }
  if (status >= 500) {
    return '模型服务暂时不可用，请稍后重试';
  }
  return '模型服务请求失败，请检查服务配置或稍后重试';
}

function mapProviderNetworkError(err: unknown, signal?: AbortSignal): unknown {
  if (signal?.aborted) return err;
  const anyErr = err as { name?: unknown; code?: unknown; message?: unknown; cause?: { code?: unknown; message?: unknown } } | null;
  if (anyErr?.name === 'AbortError' || err instanceof StreamTimeoutError || err instanceof ProviderHttpError || err instanceof ProviderNetworkError) {
    return err;
  }
  const code = String(anyErr?.cause?.code || anyErr?.code || '').trim();
  const msg = `${String(anyErr?.message || '')} ${String(anyErr?.cause?.message || '')}`;
  if (anyErr?.name === 'TimeoutError' || /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|timeout/i.test(`${code} ${msg}`)) {
    return new ProviderNetworkError('连接模型服务超时，请检查网络或服务地址', code || (anyErr?.name === 'TimeoutError' ? 'ETIMEDOUT' : ''));
  }
  if (/\bENOTFOUND\b/i.test(`${code} ${msg}`)) {
    return new ProviderNetworkError('无法解析接口域名，请检查接口地址是否正确', code);
  }
  if (/ECONNREFUSED|EAI_AGAIN|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE|ERR_STREAM_PREMATURE_CLOSE|ERR_SOCKET_CLOSED|socket hang up|terminated|other side closed|fetch failed|UND_ERR/i.test(`${code} ${msg}`)) {
    return new ProviderNetworkError('无法连接到模型服务，请检查服务地址与网络设置', code);
  }
  return err;
}

class StreamTimeoutError extends Error {
  constructor(readonly kind: 'first_byte' | 'idle' | 'total') {
    super(
      kind === 'first_byte'
        ? 'STREAM_FIRST_BYTE_TIMEOUT'
        : kind === 'total'
          ? 'STREAM_TOTAL_TIMEOUT'
          : 'STREAM_IDLE_TIMEOUT',
    );
    this.name = 'StreamTimeoutError';
  }
}

type CircuitState = { failures: number; openUntil: number };
const PROVIDER_CIRCUITS_LIMIT = 200;
const providerCircuits = new Map<string, CircuitState>();
const UNSUPPORTED_JSON_MODE_CACHE_LIMIT = 200;
const unsupportedJsonModeModels = new Set<string>();
const UNSUPPORTED_THINKING_CACHE_LIMIT = 200;
const unsupportedThinkingModels = new Set<string>();

/** 仅供测试清理进程内 provider 熔断、jsonMode 与 thinking 兼容性缓存状态。 */
export function resetLlmProviderCircuitBreakers(): void {
  providerCircuits.clear();
  unsupportedJsonModeModels.clear();
  unsupportedThinkingModels.clear();
}

function circuitKeyOf(step: { kind: 'subscription' } | { kind: 'api'; provider: LlmProviderConfig }): string {
  if (step.kind === 'subscription') return 'chatgpt-subscription';
  const keyHash = createHash('sha256').update(step.provider.apiKey).digest('hex').slice(0, 12);
  return `${step.provider.id}|${step.provider.baseUrl}|${step.provider.model}|${keyHash}`;
}

function isCircuitOpen(key: string, now = Date.now()): boolean {
  const entry = providerCircuits.get(key);
  if (!entry) return false;
  if (entry.openUntil > now) return true;
  return false;
}

function recordCircuitSuccess(key: string): void {
  providerCircuits.delete(key);
}

function isCircuitBreakerFailure(err: unknown, timedOut: boolean): boolean {
  if (timedOut || err instanceof StreamTimeoutError || err instanceof ProviderNetworkError) return true;
  if (err instanceof ProviderHttpError) {
    return err.status >= 500 || err.status === 401 || err.status === 403;
  }
  const anyErr = err as { cause?: { code?: unknown }; message?: unknown } | null;
  if (typeof anyErr?.cause?.code === 'string') return true;
  const msg = String(anyErr?.message || '');
  return /fetch failed|ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|UND_ERR|timeout/i.test(msg);
}

function recordCircuitFailure(key: string, now = Date.now()): void {
  const prev = providerCircuits.get(key);
  if (prev) {
    providerCircuits.delete(key);
  } else if (providerCircuits.size >= PROVIDER_CIRCUITS_LIMIT) {
    for (const [entryKey, entry] of providerCircuits) {
      if (entry.openUntil > 0 && entry.openUntil <= now) providerCircuits.delete(entryKey);
    }
    if (providerCircuits.size >= PROVIDER_CIRCUITS_LIMIT) {
      const oldest = providerCircuits.keys().next().value;
      if (oldest !== undefined) providerCircuits.delete(oldest);
    }
  }
  const failures = (prev?.failures ?? 0) + 1;
  const openUntil = failures >= LLM_CIRCUIT_FAILURE_THRESHOLD ? now + LLM_CIRCUIT_COOLDOWN_MS : 0;
  providerCircuits.set(key, { failures, openUntil });
}

function jsonModeModelKey(baseUrl: string, model: string): string {
  return `${baseUrl}|${model}`;
}

function rememberUnsupportedJsonMode(baseUrl: string, model: string): void {
  const key = jsonModeModelKey(baseUrl, model);
  if (unsupportedJsonModeModels.size >= UNSUPPORTED_JSON_MODE_CACHE_LIMIT) {
    unsupportedJsonModeModels.clear();
  }
  unsupportedJsonModeModels.add(key);
}

function supportsNativeJsonMode(baseUrl: string, model: string): boolean {
  return !unsupportedJsonModeModels.has(jsonModeModelKey(baseUrl, model));
}

function rememberUnsupportedThinking(baseUrl: string, model: string): void {
  const key = jsonModeModelKey(baseUrl, model);
  if (unsupportedThinkingModels.size >= UNSUPPORTED_THINKING_CACHE_LIMIT) {
    unsupportedThinkingModels.clear();
  }
  unsupportedThinkingModels.add(key);
}

function supportsDisableThinking(baseUrl: string, model: string): boolean {
  return !unsupportedThinkingModels.has(jsonModeModelKey(baseUrl, model));
}

function isArkDisableThinkingTarget(baseUrl: string, model: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host !== 'ark.cn-beijing.volces.com' && !/^ark\.[a-z0-9-]+\.volces\.com$/.test(host)) {
      return false;
    }
  } catch {
    return false;
  }
  return /(?:^|[-/])(?:deepseek|doubao)/i.test(model);
}

function shouldRetryWithoutJsonObject(err: unknown, usedJsonObject: boolean): boolean {
  if (!usedJsonObject || !(err instanceof ProviderHttpError)) return false;
  return err.retryableWithoutJsonObject;
}

function shouldRetryWithoutThinking(err: unknown, usedDisableThinking: boolean, usedJsonObject: boolean): boolean {
  if (!usedDisableThinking || !(err instanceof ProviderHttpError)) return false;
  if (err.thinkingUnsupported) return true;
  return !usedJsonObject && err.retryableWithoutJsonObject;
}

type ProviderStep = { kind: 'subscription' } | { kind: 'api'; provider: LlmProviderConfig };

function resolveProviderAttemptTimeoutMs(params: {
  profile: PlatformAiProfile | undefined;
  step: ProviderStep;
  remaining: ReadonlyArray<ProviderStep>;
  input: LlmCompletionInput;
}): number | undefined {
  const { profile, step, remaining, input } = params;
  if (!remaining.length) {
    if (typeof input.deadlineAt === 'number' && Number.isFinite(input.deadlineAt)) {
      return Math.max(1, input.deadlineAt - Date.now());
    }
    return undefined;
  }

  if (profile === 'agent-task') {
    const hasDeepseekBackup = remaining.some(next => next.kind === 'api'
      && next.provider.baseUrl === ARK_AGENT_PLAN_URL && next.provider.model === ARK_DEEPSEEK_FLASH);
    const kimiVision = !input.model && Boolean(input.images?.length) && step.kind === 'api'
      && step.provider.baseUrl === ARK_AGENT_PLAN_URL && step.provider.model === ARK_KIMI && hasDeepseekBackup;
    return kimiVision ? KIMI_VISION_ATTEMPT_MS : AGENT_PROVIDER_ATTEMPT_MS;
  }

  if (profile === 'assistant-chat' || profile === 'summary' || profile === 'quote-review') {
    const defaultCap = step.kind === 'subscription'
      ? ASSISTANT_SUBSCRIPTION_ATTEMPT_MS
      : ASSISTANT_PROVIDER_ATTEMPT_MS;
    if (typeof input.deadlineAt === 'number' && Number.isFinite(input.deadlineAt)) {
      const remainingBudgetMs = input.deadlineAt - Date.now();
      if (remainingBudgetMs <= 0) return 1;
      const fairShareMs = Math.floor(remainingBudgetMs / (remaining.length + 1));
      // summary / quote-review 非流式长 JSON 输出需保留合理下限（≥15s 或一半剩余预算），防止 4+ 节点链过早超时误熔断健康主节点。
      const guardedShareMs = profile === 'assistant-chat'
        ? fairShareMs
        : Math.max(fairShareMs, Math.min(Math.floor(remainingBudgetMs / 2), 15_000));
      return Math.max(1, Math.min(defaultCap, remainingBudgetMs, guardedShareMs));
    }
    return step.kind === 'subscription' ? undefined : defaultCap;
  }

  return undefined;
}

export function createLlmCompleter(options: LlmCompleterOptions = {}) {
  const streamFirstByteTimeoutMs = options.streamFirstByteTimeoutMs;
  const streamIdleTimeoutMs = options.streamIdleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
  return async function complete(input: LlmCompletionInput): Promise<string> {
    const subscriptions = options.subscriptions ?? codexSubscriptions();
    let platformSteps: Array<{ kind: 'subscription' } | { kind: 'api'; provider: LlmProviderConfig }> = [];
    try {
      platformSteps = (options.platformProviders ?? platformProviders()).chain().map(step => step.kind === 'subscription' ? step : { kind: 'api' as const, provider: platformConfig(step.provider) });
    } catch (err) {
      logger.warn('[LLM] 平台模型链读取异常，降级使用环境变量模型链', { error: formatSafeErrorWithUrls(err) });
    }
    const steps = [
      ...platformSteps,
      ...resolveEnvProviderChain().map(provider => ({ kind: 'api' as const, provider })),
    ];
    const profile = options.platformProfile;
    let subscriptionConnected = false;
    if (profile) {
      try {
        subscriptionConnected = subscriptions.isConnected(PLATFORM_SUBJECT);
      } catch (err) {
        logger.warn('[LLM] 平台订阅凭据检查异常，已跳过订阅槽位并继续故障转移', { error: formatSafeErrorWithUrls(err) });
      }
    }
    const available = (step: typeof steps[number]) => step.kind === 'api' || subscriptionConnected;
    const availableSteps = steps.filter(available);
    const allCircuitsOpen = availableSteps.length > 0 && availableSteps.every(step => isCircuitOpen(circuitKeyOf(step)));
    let halfOpenKey: string | undefined;
    if (allCircuitsOpen) {
      // Avoid a 60s total outage if every configured provider tripped simultaneously: probe the earliest-expiring one.
      let earliest = Infinity;
      for (const step of availableSteps) {
        const key = circuitKeyOf(step);
        const until = providerCircuits.get(key)?.openUntil ?? Infinity;
        if (until < earliest) { earliest = until; halfOpenKey = key; }
      }
    }
    const failures: Array<{ providerId: string; error: string }> = [];
    let invalidResponse: Error | undefined;
    let attemptedProvider = false;
    for (const [index, step] of steps.entries()) {
      if (!available(step)) continue;
      input.signal.throwIfAborted();
      const providerId = step.kind === 'subscription' ? 'chatgpt-subscription' : step.provider.id;
      const circuitKey = circuitKeyOf(step);
      if (isCircuitOpen(circuitKey) && circuitKey !== halfOpenKey) {
        failures.push({ providerId, error: 'PROVIDER_CIRCUIT_OPEN' });
        continue;
      }
      if (typeof input.deadlineAt === 'number' && Number.isFinite(input.deadlineAt) && input.deadlineAt <= Date.now()) {
        failures.push({ providerId, error: 'PROVIDER_ATTEMPT_TIMEOUT' });
        break;
      }
      if (attemptedProvider && input.beforeFallback) {
        await input.beforeFallback();
        input.signal.throwIfAborted();
        if (typeof input.deadlineAt === 'number' && Number.isFinite(input.deadlineAt) && input.deadlineAt <= Date.now()) {
          failures.push({ providerId, error: 'PROVIDER_ATTEMPT_TIMEOUT' });
          break;
        }
      }
      attemptedProvider = true;
      const remaining = steps.slice(index + 1).filter(next => available(next) && !isCircuitOpen(circuitKeyOf(next)));
      const attemptTimeoutMs = resolveProviderAttemptTimeoutMs({ profile, step, remaining, input });
      const deadline = attemptTimeoutMs !== undefined ? new AbortController() : undefined;
      let timer = deadline ? setTimeout(() => deadline.abort(), attemptTimeoutMs) : undefined;
      timer?.unref?.();
      let emittedDelta = false;
      const trackedOnDelta = input.onDelta
        ? (chunk: string) => {
            if (input.signal.aborted || deadline?.signal.aborted) return;
            if (chunk.length > 0) {
              emittedDelta = true;
              // Once irreversible output has been delivered to the caller, disarm the per-provider attempt deadline so healthy streams are not cut off mid-response.
              if (!input.onAttemptReset && timer) {
                clearTimeout(timer);
                timer = undefined;
              }
            }
            input.onDelta!(chunk);
          }
        : undefined;
      const attempt: LlmCompletionInput = {
        ...input,
        ...(trackedOnDelta ? { onDelta: trackedOnDelta } : {}),
        ...(deadline ? { signal: AbortSignal.any([input.signal, deadline.signal]) } : {}),
      };
      let reply: string;
      try {
        reply = step.kind === 'api'
          ? await completeWithProvider(step.provider, attempt, { streamFirstByteTimeoutMs, streamIdleTimeoutMs, hasBackup: remaining.length > 0 })
          : await subscriptions.complete(PLATFORM_SUBJECT, attempt, { reasoning: profile && platformReasoning(profile) });
        input.signal.throwIfAborted();
        recordCircuitSuccess(circuitKey);
      } catch (err: any) {
        const timedOut = Boolean(deadline?.signal.aborted && !input.signal.aborted);
        if (!input.signal.aborted && isCircuitBreakerFailure(err, timedOut)) {
          recordCircuitFailure(circuitKey);
        }
        // 父信号已中止、非单次限时触发的 AbortError，或未提供可撤回回调且已向调用方输出过流式字节时，禁止静默回退下一个 provider。
        if (input.signal.aborted || (!deadline?.signal.aborted && err?.name === 'AbortError')) throw err;
        if (emittedDelta && !input.onAttemptReset) throw err;
        const code = step.kind === 'subscription' && typeof err?.code === 'string' ? err.code + ': ' : '';
        failures.push({ providerId, error: deadline?.signal.aborted ? 'PROVIDER_ATTEMPT_TIMEOUT' : code + String(err?.message || err) });
        if (emittedDelta && remaining.length > 0) input.onAttemptReset!();
        continue;
      } finally {
        clearTimeout(timer);
        timer = undefined;
      }
      if (input.jsonMode) {
        reply = normalizeJsonModeText(reply);
      }
      try {
        (input.validateResponse ?? options.validateResponse)?.(reply);
      } catch (err) {
        const failure = err instanceof Error ? err : new Error(String(err));
        if (!(LLM_INVALID_RESPONSE_REPLY in failure)) {
          Object.defineProperty(failure, LLM_INVALID_RESPONSE_REPLY, { value: reply, enumerable: false });
        }
        // 未提供可撤回回调且已向调用方输出过流式字节时，禁止静默切换到备用 provider 拼接输出。
        if (emittedDelta && !input.onAttemptReset) throw failure;
        invalidResponse ??= failure;
        if (emittedDelta && remaining.length > 0) input.onAttemptReset!();
        continue;
      }
      return reply;
    }
    if (invalidResponse) throw invalidResponse;
    if (failures.length === 0) throw new Error('Model API key is not configured');
    throw new Error(`LLM_ALL_PROVIDERS_FAILED: ${JSON.stringify(failures)}`);
  };
}

/** 平台设置「测试连接」：用极短请求验证地址、Key 与模型；错误文字由调用方脱敏后返回。 */
export function testLlmProvider(provider: LlmProviderConfig, signal: AbortSignal): Promise<string> {
  return completeWithProvider(provider, { systemPrompt: 'Reply with the single word OK.', messages: [{ role: 'user', content: 'ping' }], temperature: 0, signal });
}

function isStreamFallbackEligible(streamErr: unknown, hasBackup: boolean): boolean {
  if (streamErr instanceof StreamTimeoutError) return false;
  if (streamErr instanceof ProviderHttpError) {
    // 明确表示协议/接口不支持流式（405/501 或 400/422 明确提示不支持 stream）时允许在剩余预算内回退非流式。
    if (streamErr.status === 405 || streamErr.status === 501 || streamErr.streamUnsupported) return true;
    // 401/402/403/404/413/429 及不可重试的 400/422：不在同节点盲试非流式。
    if (
      streamErr.status === 401 || streamErr.status === 402 || streamErr.status === 403
      || streamErr.status === 404 || streamErr.status === 413 || streamErr.status === 429
      || streamErr.status === 400 || streamErr.status === 422
    ) {
      return false;
    }
    // 有备用 provider 时，流式 5xx / 408 直接转移到备用节点；无备用时允许单节点受限回退一次非流式。
    return !hasBackup && (streamErr.status >= 500 || streamErr.status === 408);
  }
  if (streamErr instanceof ProviderNetworkError) {
    // 连接断开 / 网络异常：有备用 provider 时直接转移，不在同故障节点盲试非流式。
    return !hasBackup;
  }
  const msg = streamErr instanceof Error ? streamErr.message : '';
  // 有备用节点时，流式超限错误直接转移；无流式响应体 / 无有效内容允许在剩余预算内回退非流式。
  if (msg.includes('返回内容过大')) return !hasBackup;
  if (msg.includes('未返回流式响应') || msg.includes('未返回有效内容')) return true;
  return !hasBackup;
}

async function completeWithProvider(
  provider: LlmProviderConfig,
  input: LlmCompletionInput,
  timeouts: { streamFirstByteTimeoutMs?: number; streamIdleTimeoutMs?: number; hasBackup?: boolean } = {},
): Promise<string> {
  const model = input.model || provider.model;
  // Ark requires temperature=1.0 for Kimi K3.1 Pro on its standard API and Agent Plan.
  const arkKimi = (model === 'kimi-k3-1-pro-261024' && provider.baseUrl === 'https://ark.cn-beijing.volces.com/api/v3')
    || (model === ARK_KIMI && provider.baseUrl === ARK_AGENT_PLAN_URL);
  const temperature = arkKimi ? 1 : input.temperature ?? 0.2;
  const messages = [
    { role: 'system' as const, content: input.systemPrompt },
    ...input.messages,
  ];
  let useJsonObject = Boolean(input.jsonMode && supportsNativeJsonMode(provider.baseUrl, model));
  let useDisableThinking = Boolean(
    input.disableThinking
    && isArkDisableThinkingTarget(provider.baseUrl, model)
    && supportsDisableThinking(provider.baseUrl, model),
  );
  const maxTokens = typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens) && input.maxTokens > 0
    ? Math.floor(input.maxTokens)
    : undefined;
  const effectiveFirstByteTimeoutMs = timeouts.streamFirstByteTimeoutMs
    ?? (timeouts.hasBackup ? STREAM_FIRST_BYTE_TIMEOUT_WITH_BACKUP_MS : STREAM_FIRST_BYTE_TIMEOUT_MS);
  let nonStreamTimeoutMs = DEFAULT_NON_STREAM_TIMEOUT_MS;

  const providerMessages = buildProviderMessages(messages, input.images);
  // 流式路径：有 onDelta 时走 stream:true（含多模态图片附件）；仅在尚未向 onDelta 输出任何字节时降级非流式。
  if (input.onDelta) {
    let streamEmitted = false;
    const runStream = (jsonObject: boolean, disableThinkingFlag: boolean) => streamChatCompletion({
      baseUrl: provider.baseUrl, apiKey: provider.apiKey, model, messages: providerMessages,
      temperature,
      jsonObject,
      disableThinking: disableThinkingFlag,
      maxTokens,
      signal: input.signal,
      deadlineAt: input.deadlineAt,
      firstByteTimeoutMs: effectiveFirstByteTimeoutMs,
      idleTimeoutMs: timeouts.streamIdleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS,
      onDelta: chunk => {
        if (chunk.length > 0) streamEmitted = true;
        input.onDelta!(chunk);
      },
    });
    try {
      return await runStream(useJsonObject, useDisableThinking);
    } catch (streamErr: any) {
      if (streamEmitted || streamErr?.name === 'AbortError' || input.signal.aborted) throw streamErr;
      // 兼容性降级：若上游不兼容 thinking 或 response_format: json_object（400/422 且尚未吐字），剥离对应参数重试并记住该模型不兼容。
      for (let compatRetry = 0; compatRetry < 2; compatRetry++) {
        const dropThinking = shouldRetryWithoutThinking(streamErr, useDisableThinking, useJsonObject);
        const dropJson = !dropThinking && shouldRetryWithoutJsonObject(streamErr, useJsonObject);
        if (!dropThinking && !dropJson) break;
        if (input.beforeFallback) {
          await input.beforeFallback();
          input.signal.throwIfAborted();
        }
        if (dropThinking) useDisableThinking = false;
        if (dropJson) useJsonObject = false;
        try {
          const retried = await runStream(useJsonObject, useDisableThinking);
          if (dropThinking) rememberUnsupportedThinking(provider.baseUrl, model);
          if (dropJson) rememberUnsupportedJsonMode(provider.baseUrl, model);
          return retried;
        } catch (retryStreamErr: any) {
          if (streamEmitted || retryStreamErr?.name === 'AbortError' || input.signal.aborted) throw retryStreamErr;
          streamErr = retryStreamErr;
        }
      }
      // 仅对明确可降级且预算充足的流式失败回退非流式；5xx/连接断开（有备用时）及首字节超时/401/403/429 直接交给外层链转移。
      if (!isStreamFallbackEligible(streamErr, Boolean(timeouts.hasBackup))) throw streamErr;
      const remainingBudgetMs = typeof input.deadlineAt === 'number' && Number.isFinite(input.deadlineAt)
        ? input.deadlineAt - Date.now()
        : undefined;
      if (remainingBudgetMs !== undefined && remainingBudgetMs < MIN_STREAM_FALLBACK_BUDGET_MS) {
        throw streamErr;
      }
      if (input.beforeFallback) {
        await input.beforeFallback();
        input.signal.throwIfAborted();
      }
      nonStreamTimeoutMs = remainingBudgetMs !== undefined
        ? Math.max(1, Math.min(FALLBACK_NON_STREAM_TIMEOUT_MS, remainingBudgetMs))
        : FALLBACK_NON_STREAM_TIMEOUT_MS;
      // 尚未输出任何字节时流式失败，降级到非流式（受限超时）后仍由外层链负责转移到下一个 provider
    }
  }

  const sendNonStream = async (jsonObject: boolean, disableThinkingFlag: boolean): Promise<string> => {
    const body: Record<string, unknown> = {
      model,
      temperature,
      stream: false,
      messages: providerMessages,
    };
    if (maxTokens !== undefined) {
      body.max_tokens = maxTokens;
    }
    if (jsonObject) {
      body.response_format = { type: 'json_object' };
    }
    if (disableThinkingFlag) {
      body.thinking = { type: 'disabled' };
    }
    const remainingBudgetMs = typeof input.deadlineAt === 'number' && Number.isFinite(input.deadlineAt)
      ? input.deadlineAt - Date.now()
      : undefined;
    if (remainingBudgetMs !== undefined && remainingBudgetMs <= 0) {
      throw new ProviderNetworkError('连接模型服务超时，请检查网络或服务地址', 'ETIMEDOUT');
    }
    const effectiveTimeoutMs = remainingBudgetMs !== undefined
      ? Math.max(1, Math.min(nonStreamTimeoutMs, remainingBudgetMs))
      : nonStreamTimeoutMs;
    const nonStreamAbort = new AbortController();
    let nonStreamTimedOut = false;
    const nonStreamTimer = setTimeout(() => {
      nonStreamTimedOut = true;
      nonStreamAbort.abort(new ProviderNetworkError('连接模型服务超时，请检查网络或服务地址', 'ETIMEDOUT'));
    }, effectiveTimeoutMs);
    nonStreamTimer.unref?.();
    const timeoutSignal = nonStreamAbort.signal;
    const reqSignal = AbortSignal.any([input.signal, timeoutSignal]);
    let rawBody: string;
    try {
      let res: Response;
      try {
        res = await aiFetch(`${provider.baseUrl}/chat/completions`, {
          method: 'POST',
          signal: reqSignal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${provider.apiKey}`,
          },
          body: JSON.stringify(body),
        });
      } catch (err) {
        if (nonStreamTimedOut && !input.signal.aborted) {
          throw new ProviderNetworkError('连接模型服务超时，请检查网络或服务地址', 'ETIMEDOUT');
        }
        throw mapProviderNetworkError(err, input.signal);
      }
      if (!res.ok) {
        const rawErr = await readResponseTextLimited(res, MAX_ERROR_RESPONSE_BYTES, { signal: reqSignal, truncate: true }).catch(() => '');
        let parsedMsg = '';
        try {
          const data: any = rawErr ? JSON.parse(rawErr) : null;
          parsedMsg = String(data?.error?.message || data?.message || '');
        } catch {
          if (res.status === 400 || res.status === 422) parsedMsg = rawErr.trim().slice(0, 300);
        }
        const safeMessage = mapProviderHttpErrorMessage(res.status, parsedMsg);
        throw new ProviderHttpError(
          safeMessage,
          res.status,
          isRetryableWithoutJsonObject(res.status, parsedMsg || safeMessage),
          false,
          isThinkingParamError(res.status, parsedMsg),
        );
      }
      try {
        rawBody = await readResponseTextLimited(res, MAX_NON_STREAM_RESPONSE_BYTES, { signal: reqSignal });
      } catch (err) {
        if (err instanceof ResponseBodyTooLargeError) {
          throw new Error('模型服务返回内容过大，请缩小输入后重试');
        }
        if (nonStreamTimedOut && !input.signal.aborted) {
          throw new ProviderNetworkError('连接模型服务超时，请检查网络或服务地址', 'ETIMEDOUT');
        }
        throw mapProviderNetworkError(err, input.signal);
      }
    } finally {
      clearTimeout(nonStreamTimer);
    }
    let data: any = {};
    try {
      data = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      data = {};
    }
    const text = String(data?.choices?.[0]?.message?.content || '').trim();
    if (!text) {
      throw new Error('模型服务未返回有效内容，请稍后重试');
    }
    return text;
  };

  try {
    return await sendNonStream(useJsonObject, useDisableThinking);
  } catch (err) {
    let lastErr: unknown = err;
    for (let compatRetry = 0; compatRetry < 2; compatRetry++) {
      if (input.signal.aborted) break;
      const dropThinking = shouldRetryWithoutThinking(lastErr, useDisableThinking, useJsonObject);
      const dropJson = !dropThinking && shouldRetryWithoutJsonObject(lastErr, useJsonObject);
      if (!dropThinking && !dropJson) break;
      if (input.beforeFallback) {
        await input.beforeFallback();
        input.signal.throwIfAborted();
      }
      if (dropThinking) useDisableThinking = false;
      if (dropJson) useJsonObject = false;
      try {
        const retried = await sendNonStream(useJsonObject, useDisableThinking);
        if (dropThinking) rememberUnsupportedThinking(provider.baseUrl, model);
        if (dropJson) rememberUnsupportedJsonMode(provider.baseUrl, model);
        return retried;
      } catch (retryErr) {
        lastErr = retryErr;
      }
    }
    throw lastErr;
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => {});
      reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      err => { signal.removeEventListener('abort', onAbort); reject(err); },
    );
  });
}

type ProviderContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
type ProviderMessage = { role: string; content: string | ProviderContentPart[] };

function buildProviderMessages(
  messages: Array<{ role: string; content: string }>,
  images?: LlmCompletionInput['images'],
): ProviderMessage[] {
  if (!images?.length) return messages;
  return [
    ...messages,
    {
      role: 'user',
      content: images.flatMap<ProviderContentPart>(image => [
        { type: 'text', text: image.name },
        { type: 'image_url', image_url: { url: image.url } },
      ]),
    },
  ];
}

async function streamChatCompletion(params: {
  baseUrl: string; apiKey: string; model: string;
  messages: ProviderMessage[];
  temperature: number; signal: AbortSignal;
  deadlineAt?: number;
  jsonObject?: boolean;
  disableThinking?: boolean;
  maxTokens?: number;
  firstByteTimeoutMs: number;
  idleTimeoutMs: number;
  totalTimeoutMs?: number;
  onDelta: (chunk: string) => void;
}): Promise<string> {
  const localAbort = new AbortController();
  const combinedSignal = AbortSignal.any([params.signal, localAbort.signal]);
  const startedAt = Date.now();
  const maxDurationMs = params.totalTimeoutMs ?? STREAM_TOTAL_TIMEOUT_MS;
  const hardDeadlineAt = Math.min(
    startedAt + maxDurationMs,
    typeof params.deadlineAt === 'number' && Number.isFinite(params.deadlineAt) ? params.deadlineAt : Infinity,
  );
  let timeoutKind: 'first_byte' | 'idle' | 'total' | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (kind: 'first_byte' | 'idle') => {
    clearTimeout(timer);
    const remainingToHard = hardDeadlineAt - Date.now();
    if (remainingToHard <= 0) {
      timeoutKind = 'total';
      localAbort.abort(new StreamTimeoutError('total'));
      return;
    }
    const windowMs = kind === 'first_byte' ? params.firstByteTimeoutMs : params.idleTimeoutMs;
    const effectiveKind: 'first_byte' | 'idle' | 'total' = remainingToHard <= windowMs ? 'total' : kind;
    const ms = Math.max(1, Math.min(windowMs, remainingToHard));
    timer = setTimeout(() => {
      timeoutKind = effectiveKind;
      localAbort.abort(new StreamTimeoutError(effectiveKind));
    }, ms);
    timer.unref?.();
  };
  const body: Record<string, unknown> = {
    model: params.model,
    temperature: params.temperature,
    stream: true,
    messages: params.messages,
  };
  if (params.maxTokens !== undefined) {
    body.max_tokens = params.maxTokens;
  }
  if (params.jsonObject) {
    body.response_format = { type: 'json_object' };
  }
  if (params.disableThinking) {
    body.thinking = { type: 'disabled' };
  }
  arm('first_byte');
  if (timeoutKind && !params.signal.aborted) {
    clearTimeout(timer);
    throw new StreamTimeoutError(timeoutKind);
  }
  let res: Response;
  let racedOut = false;
  const fetchPromise = aiFetch(`${params.baseUrl}/chat/completions`, {
    method: 'POST', signal: combinedSignal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${params.apiKey}` },
    body: JSON.stringify(body),
  });
  fetchPromise.then(
    lateRes => { if (racedOut) void lateRes.body?.cancel().catch(() => {}); },
    () => { /* Error is surfaced via raceWithAbort or ignored once aborted. */ },
  );
  try {
    res = await raceWithAbort(fetchPromise, combinedSignal);
  } catch (err) {
    racedOut = true;
    clearTimeout(timer);
    if (timeoutKind && !params.signal.aborted) throw new StreamTimeoutError(timeoutKind);
    throw mapProviderNetworkError(err, params.signal);
  }
  if (!res.ok) {
    let detail = '';
    try {
      if (res.status === 400 || res.status === 422) {
        const rawErr = await readResponseTextLimited(res, MAX_ERROR_RESPONSE_BYTES, { signal: combinedSignal, truncate: true }).catch(() => '');
        try {
          const errData: any = rawErr ? JSON.parse(rawErr) : null;
          detail = String(errData?.error?.message || errData?.message || '').slice(0, 300);
        } catch {
          detail = rawErr.trim().slice(0, 300);
        }
      } else {
        void res.body?.cancel().catch(() => {});
      }
    } finally {
      clearTimeout(timer);
    }
    const safeMessage = mapProviderHttpErrorMessage(res.status, detail);
    throw new ProviderHttpError(
      safeMessage,
      res.status,
      isRetryableWithoutJsonObject(res.status, detail || safeMessage),
      isStreamUnsupportedError(res.status, detail),
      isThinkingParamError(res.status, detail),
    );
  }
  if (!res.body) {
    clearTimeout(timer);
    throw new Error('模型服务未返回流式响应，请稍后重试');
  }
  const reader = res.body.getReader();
  reader.closed?.catch(() => {});
  const decoder = new TextDecoder();
  const MAX_STREAM_RAW_BYTES = 4 * 1024 * 1024;
  let buffer = '';
  let fullText = '';
  let totalRawBytes = 0;
  let receivedDataLine = false;
  const consumeLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('data:')) return;
    receivedDataLine = true;
    const dataStr = trimmed.slice(5).trim();
    if (dataStr === '[DONE]') return;
    let chunk: any;
    try {
      chunk = JSON.parse(dataStr);
    } catch {
      return;
    }
    const delta = chunk?.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta) {
      if (fullText.length + delta.length > MAX_STREAM_TEXT_CHARS) {
        throw new Error('模型服务返回内容过大，请缩小输入后重试');
      }
      fullText += delta;
      params.onDelta(delta);
    }
  };
  try {
    while (true) {
      if (combinedSignal.aborted) {
        throw combinedSignal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' });
      }
      const { done, value } = await raceWithAbort(reader.read(), combinedSignal);
      if (done) break;
      const chunkBytes = value instanceof Uint8Array ? value.byteLength : 0;
      totalRawBytes += chunkBytes;
      if (totalRawBytes > MAX_STREAM_RAW_BYTES) {
        throw new Error('模型服务返回内容过大，请缩小输入后重试');
      }
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_STREAM_BUFFER_CHARS) {
        throw new Error('模型服务返回内容过大，请缩小输入后重试');
      }
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      const hadDataBefore = receivedDataLine;
      const prevLen = fullText.length;
      for (const line of lines) consumeLine(line);
      // 仅在收到有效 data: 行或新增内容时续期 idle，防止纯 SSE 注释心跳无限续命绕过首字超时
      if (fullText.length > prevLen || (!hadDataBefore && receivedDataLine)) {
        arm('idle');
      }
    }
    const tail = decoder.decode();
    if (tail) buffer += tail;
    if (buffer.trim()) {
      for (const line of buffer.split('\n')) consumeLine(line);
    }
  } catch (err) {
    void reader.cancel().catch(() => {});
    if (timeoutKind && !params.signal.aborted) throw new StreamTimeoutError(timeoutKind);
    throw mapProviderNetworkError(err, params.signal);
  } finally {
    clearTimeout(timer);
    try { reader.releaseLock(); } catch { /* pending read after raceWithAbort */ }
    reader.closed?.catch(() => {});
  }
  const text = fullText.trim();
  if (!text) throw new Error('模型服务未返回有效内容，请稍后重试');
  return text;
}
