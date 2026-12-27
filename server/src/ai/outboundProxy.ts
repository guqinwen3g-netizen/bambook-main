/**
 * 平台 AI 出站代理：中国境内服务器无法直连 chatgpt.com / api.openai.com 时，
 * 设置 BAMBOOK_AI_HTTPS_PROXY（http://[user:pass@]host:port，例如服务器本机的 sing-box mixed 入站 http://127.0.0.1:7890），
 * 发往 OpenAI 域名（*.openai.com、*.chatgpt.com）的请求经代理转发；国内模型服务等其他地址仍直连。
 * 未设置时行为与全局 fetch 完全一致。Node 内置 fetch 不读取 HTTPS_PROXY，因此显式使用 undici ProxyAgent。
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici';
import { isForbiddenProductionHost, isPrivateOrSpecialIp } from './platformProviders';

const PROXIED_HOSTS = [/(^|\.)openai\.com$/i, /(^|\.)chatgpt\.com$/i];

export const AI_PINNED_AGENT_TTL_MS = 30_000;
export const AI_PINNED_AGENT_MAX_HOSTS = 64;
const PINNED_AGENT_CONNECTIONS = 16;
const PINNED_AGENT_SWEEP_INTERVAL_MS = 30_000;

type RefCountedProxyAgent = {
  url: string;
  agent: ProxyAgent;
  active: number;
  retired: boolean;
  closed: boolean;
};

type RefCountedPinnedAgent = {
  hostname: string;
  ipKey: string;
  pinnedRecords: DnsRecord[];
  lookup: DnsLookupAll;
  agent: Agent;
  expiresAt: number;
  active: number;
  retired: boolean;
  closed: boolean;
};

let cached: RefCountedProxyAgent | null = null;
const pinnedAgentCache = new Map<string, RefCountedPinnedAgent>();
let pinnedSweepTimer: ReturnType<typeof setInterval> | null = null;

export type DnsLookupAll = (
  hostname: string,
  options: { all: true },
) => Promise<Array<{ address: string; family: number }>>;

export type AiFetchOptions = {
  lookup?: DnsLookupAll;
  production?: boolean;
  fetchImpl?: typeof fetch;
};

let dnsLookupOverride: DnsLookupAll | null = null;

export function setAiOutboundDnsLookupForTests(fn: DnsLookupAll | null): void {
  dnsLookupOverride = fn;
  retireAllPinnedAgents();
}

const defaultDnsLookup: DnsLookupAll = (hostname, options) => dns.lookup(hostname, options);

export function aiProxyUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.BAMBOOK_AI_HTTPS_PROXY?.trim();
  return value ? value : null;
}

export function needsAiProxy(url: string): boolean {
  try { return PROXIED_HOSTS.some(pattern => pattern.test(new URL(url).hostname)); } catch { return false; }
}

function closeIfIdle(entry: { retired: boolean; active: number; closed: boolean; agent: { close(): Promise<void> } }) {
  if (entry.retired && entry.active === 0 && !entry.closed) {
    entry.closed = true;
    void entry.agent.close().catch(() => {});
  }
}

function stopPinnedSweepTimerIfEmpty() {
  if (pinnedAgentCache.size === 0 && pinnedSweepTimer) {
    clearInterval(pinnedSweepTimer);
    pinnedSweepTimer = null;
  }
}

function retirePinnedEntry(hostname: string, entry: RefCountedPinnedAgent) {
  if (pinnedAgentCache.get(hostname) === entry) {
    pinnedAgentCache.delete(hostname);
  }
  entry.retired = true;
  closeIfIdle(entry);
  stopPinnedSweepTimerIfEmpty();
}

function sweepExpiredPinnedAgents(now = Date.now()) {
  for (const [hostname, entry] of pinnedAgentCache) {
    if (now >= entry.expiresAt) {
      retirePinnedEntry(hostname, entry);
    }
  }
}

function ensurePinnedSweepTimer() {
  if (pinnedSweepTimer) return;
  pinnedSweepTimer = setInterval(() => {
    sweepExpiredPinnedAgents();
  }, PINNED_AGENT_SWEEP_INTERVAL_MS);
  pinnedSweepTimer.unref?.();
}

function retireAllPinnedAgents(): Promise<void[]> {
  const closes: Array<Promise<void>> = [];
  for (const [hostname, entry] of Array.from(pinnedAgentCache.entries())) {
    pinnedAgentCache.delete(hostname);
    entry.retired = true;
    if (entry.active === 0 && !entry.closed) {
      entry.closed = true;
      closes.push(entry.agent.close().catch(() => {}));
    }
  }
  stopPinnedSweepTimerIfEmpty();
  return Promise.all(closes);
}

/** Graceful shutdown / test cleanup helper: retire and close all cached outbound proxy and DNS-pinned agents. */
export async function closeAiOutboundAgents(): Promise<void> {
  const closes: Array<Promise<void>> = [];
  if (cached) {
    const oldProxy = cached;
    cached = null;
    oldProxy.retired = true;
    if (oldProxy.active === 0 && !oldProxy.closed) {
      oldProxy.closed = true;
      closes.push(oldProxy.agent.close().catch(() => {}));
    }
  }
  await Promise.all([retireAllPinnedAgents(), ...closes]);
}

function canonicalIpKey(records: readonly DnsRecord[]): string {
  return records.map(r => `${r.family}:${r.address}`).sort().join(',');
}

function evictPinnedHostIfFull(now: number) {
  sweepExpiredPinnedAgents(now);
  while (pinnedAgentCache.size >= AI_PINNED_AGENT_MAX_HOSTS) {
    let victim: [string, RefCountedPinnedAgent] | undefined;
    for (const pair of pinnedAgentCache.entries()) {
      if (pair[1].active === 0) {
        victim = pair;
        break;
      }
    }
    if (!victim) {
      victim = pinnedAgentCache.entries().next().value;
    }
    if (!victim) break;
    retirePinnedEntry(victim[0], victim[1]);
  }
}

function acquirePinnedEntry(entry: RefCountedPinnedAgent): { agent: Agent; release: () => void } {
  entry.active++;
  let released = false;
  return {
    agent: entry.agent,
    release: () => {
      if (released) return;
      released = true;
      entry.active = Math.max(0, entry.active - 1);
      closeIfIdle(entry);
    },
  };
}

function acquireProxyAgent(proxy: string): { agent: ProxyAgent; release: () => void } {
  let entry = cached;
  if (!entry || entry.url !== proxy) {
    let parsed: URL;
    try { parsed = new URL(proxy); } catch { throw new Error('BAMBOOK_AI_HTTPS_PROXY 不是有效地址，应为 http://host:port'); }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('BAMBOOK_AI_HTTPS_PROXY 只支持 http:// 或 https:// 代理');
    if (entry) {
      entry.retired = true;
      closeIfIdle(entry);
    }
    entry = { url: proxy, agent: new ProxyAgent(proxy), active: 0, retired: false, closed: false };
    cached = entry;
  }
  const acquired = entry;
  acquired.active++;
  let released = false;
  return {
    agent: acquired.agent,
    release: () => {
      if (released) return;
      released = true;
      acquired.active = Math.max(0, acquired.active - 1);
      closeIfIdle(acquired);
    },
  };
}

function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

export type DnsRecord = { address: string; family: number };

/**
 * Create a Node net/tls lookup callback pinned to pre-validated DNS records to eliminate DNS rebinding TOCTOU.
 */
export function createPinnedLookup(targetHostname: string, records: ReadonlyArray<DnsRecord>) {
  const expectedHost = normalizeHostname(targetHostname);
  const pinned = records.map(r => ({ address: r.address, family: r.family }));
  return (
    hostname: string,
    optionsOrCallback: number | { family?: number; all?: boolean } | ((err: NodeJS.ErrnoException | null, address: string | DnsRecord[], family?: number) => void),
    maybeCallback?: (err: NodeJS.ErrnoException | null, address: string | DnsRecord[], family?: number) => void,
  ) => {
    const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback!;
    const options = typeof optionsOrCallback === 'function' ? undefined : optionsOrCallback;
    const requestedHost = normalizeHostname(hostname);
    if (requestedHost !== expectedHost) {
      queueMicrotask(() => callback(new Error('生产环境禁止连接到未校验的目标主机'), '', 0));
      return;
    }
    const requestedFamily = typeof options === 'number' ? options : options?.family;
    const filtered = requestedFamily === 4 || requestedFamily === 6
      ? pinned.filter(r => r.family === requestedFamily)
      : pinned;
    if (filtered.length === 0) {
      const err: NodeJS.ErrnoException = Object.assign(new Error('无法解析 AI 接口域名'), { code: 'ENOTFOUND' });
      queueMicrotask(() => callback(err, '', 0));
      return;
    }
    if (typeof options === 'object' && options?.all) {
      queueMicrotask(() => callback(null, filtered.map(r => ({ address: r.address, family: r.family }))));
      return;
    }
    queueMicrotask(() => callback(null, filtered[0].address, filtered[0].family));
  };
}

function toUndiciRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): { url: string; init: RequestInit & { duplex?: 'half' } } {
  if (!(input instanceof Request)) {
    const url = typeof input === 'string' ? input : input.href;
    return { url, init: { ...init, credentials: 'omit', redirect: 'error' } };
  }
  const headers = new Headers(input.headers);
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  }
  const method = init?.method ?? input.method;
  const hasInitBody = init !== undefined && 'body' in init;
  const body = hasInitBody ? init.body : (method === 'GET' || method === 'HEAD' ? undefined : input.body);
  const signal = init?.signal ?? input.signal;
  const reqInit: RequestInit & { duplex?: 'half' } = {
    ...init,
    method,
    headers,
    signal,
    credentials: 'omit',
    redirect: 'error',
  };
  if (body !== undefined && body !== null) {
    reqInit.body = body;
    if (!reqInit.duplex && typeof body === 'object' && 'getReader' in body) {
      reqInit.duplex = 'half';
    }
  } else if (!hasInitBody) {
    delete reqInit.body;
  }
  return { url: input.url, init: reqInit };
}

const DNS_LOOKUP_TIMEOUT_MS = 5_000;

function makeAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  return Object.assign(new Error(typeof reason === 'string' && reason ? reason : 'Aborted'), { name: 'AbortError' });
}

async function resolvePublicDnsRecords(cleanHost: string, lookup: DnsLookupAll, signal?: AbortSignal): Promise<DnsRecord[]> {
  if (signal?.aborted) throw makeAbortError(signal);
  let records: Array<{ address: string; family: number }>;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    records = await Promise.race([
      lookup(cleanHost, { all: true }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('DNS_LOOKUP_TIMEOUT')), DNS_LOOKUP_TIMEOUT_MS);
        timer.unref?.();
        if (signal) {
          onAbort = () => reject(makeAbortError(signal));
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw err instanceof Error ? err : makeAbortError(signal);
    }
    throw new Error('无法解析 AI 接口域名');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('无法解析 AI 接口域名');
  }
  const snapshot: DnsRecord[] = [];
  for (const record of records) {
    if (!record?.address || isPrivateOrSpecialIp(record.address)) {
      throw new Error('生产环境禁止配置内网或本机地址作为 AI 接口地址');
    }
    snapshot.push({ address: record.address, family: record.family });
  }
  return snapshot;
}

function validateProductionUrlSync(
  url: string,
  options: { production?: boolean; skipDns?: boolean } = {},
): { cleanHost: string; needsDnsPinning: boolean } | null {
  const isProduction = options.production ?? process.env.NODE_ENV === 'production';
  if (!isProduction) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('接口地址不是有效网址');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('生产环境接口地址须使用 https');
  }
  if (options.skipDns) return null;
  if (isForbiddenProductionHost(parsed.hostname)) {
    throw new Error('生产环境禁止配置内网或本机地址作为 AI 接口地址');
  }
  const cleanHost = normalizeHostname(parsed.hostname);
  return { cleanHost, needsDnsPinning: net.isIP(cleanHost) === 0 };
}

async function resolveSafeProductionTarget(
  url: string,
  options: { lookup?: DnsLookupAll; production?: boolean; skipDns?: boolean; signal?: AbortSignal } = {},
): Promise<{ hostname: string; pinnedRecords: DnsRecord[] } | null> {
  const validated = validateProductionUrlSync(url, options);
  if (!validated || !validated.needsDnsPinning) return null;
  const lookup = options.lookup ?? dnsLookupOverride ?? defaultDnsLookup;
  const snapshot = await resolvePublicDnsRecords(validated.cleanHost, lookup, options.signal);
  return { hostname: validated.cleanHost, pinnedRecords: snapshot };
}

async function resolveAndAcquirePinnedAgent(
  url: string,
  options: { lookup?: DnsLookupAll; production?: boolean; skipDns?: boolean; signal?: AbortSignal } = {},
): Promise<{ agent: Agent; release: () => void } | null> {
  if (options.signal?.aborted) throw makeAbortError(options.signal);
  const validated = validateProductionUrlSync(url, options);
  if (!validated || !validated.needsDnsPinning) return null;
  const cleanHost = validated.cleanHost;
  const activeLookup = options.lookup ?? dnsLookupOverride ?? defaultDnsLookup;
  const now = Date.now();
  const existing = pinnedAgentCache.get(cleanHost);
  if (existing && !existing.retired && existing.lookup === activeLookup && now < existing.expiresAt) {
    // Refresh LRU order on cache hit and reuse the warm DNS-pinned Keep-Alive Agent.
    pinnedAgentCache.delete(cleanHost);
    pinnedAgentCache.set(cleanHost, existing);
    return acquirePinnedEntry(existing);
  }
  let records: DnsRecord[];
  try {
    records = await resolvePublicDnsRecords(cleanHost, activeLookup, options.signal);
  } catch (err) {
    if (existing && !(options.signal?.aborted || (err instanceof Error && err.name === 'AbortError'))) {
      retirePinnedEntry(cleanHost, existing);
    }
    throw err;
  }
  const resolvedNow = Date.now();
  const ipKey = canonicalIpKey(records);
  const latest = pinnedAgentCache.get(cleanHost);
  if (
    latest
    && latest !== existing
    && !latest.retired
    && latest.lookup === activeLookup
    && latest.ipKey === ipKey
    && resolvedNow < latest.expiresAt
  ) {
    pinnedAgentCache.delete(cleanHost);
    pinnedAgentCache.set(cleanHost, latest);
    return acquirePinnedEntry(latest);
  }
  if (latest) {
    retirePinnedEntry(cleanHost, latest);
  } else if (existing && !existing.retired) {
    retirePinnedEntry(cleanHost, existing);
  }
  evictPinnedHostIfFull(resolvedNow);
  const entry: RefCountedPinnedAgent = {
    hostname: cleanHost,
    ipKey,
    pinnedRecords: records,
    lookup: activeLookup,
    agent: new Agent({
      keepAliveTimeout: AI_PINNED_AGENT_TTL_MS,
      connections: PINNED_AGENT_CONNECTIONS,
      connect: {
        lookup: createPinnedLookup(cleanHost, records) as any,
      },
    }),
    expiresAt: resolvedNow + AI_PINNED_AGENT_TTL_MS,
    active: 0,
    retired: false,
    closed: false,
  };
  pinnedAgentCache.set(cleanHost, entry);
  ensurePinnedSweepTimer();
  return acquirePinnedEntry(entry);
}

/**
 * 生产环境非代理直连前的出站 SSRF 校验：
 * 1) 强制 https 协议；
 * 2) 拦截静态禁止主机（内网/回环/元数据域名等）；
 * 3) 对域名执行 dns.lookup(host, { all: true })，拒绝任何解析到私网/回环/链路本地/保留 IPv4 或 IPv6 的目标。
 */
export async function assertSafeProductionOutboundUrl(
  url: string,
  options: { lookup?: DnsLookupAll; production?: boolean; skipDns?: boolean } = {},
): Promise<void> {
  await resolveSafeProductionTarget(url, options);
}

/** 与全局 fetch 同签名；强制 redirect: 'error' 防 SSRF 重定向与 Bearer 泄露；仅 OpenAI 域名且配置了代理时经代理发送。 */
export function aiFetch(
  input: string | URL | Request,
  init?: RequestInit,
  options?: AiFetchOptions,
): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const proxy = aiProxyUrl();
  const useProxy = Boolean(proxy && needsAiProxy(url));
  const isProduction = options?.production ?? process.env.NODE_ENV === 'production';
  // Server-side providers use explicit Authorization headers, never browser credentials.
  // Undici7 otherwise turns a 401 challenge into an opaque network error, preventing
  // the subscription client from observing 401 and refreshing its access token.
  // Force redirect: 'error' so malicious 307/308 responses can never downgrade to HTTP or leak Bearer tokens.
  const request: RequestInit = { ...init, credentials: 'omit', redirect: 'error' };
  const effectiveSignal = request.signal ?? (input instanceof Request ? input.signal : undefined);
  if (effectiveSignal?.aborted) {
    return Promise.reject(makeAbortError(effectiveSignal));
  }
  const acquiredProxy = useProxy ? acquireProxyAgent(proxy!) : null;
  const sendProxied = async (): Promise<Response> => {
    const { agent, release } = acquiredProxy!;
    try {
      const req = toUndiciRequest(input, init);
      return await (undiciFetch(req.url, { ...(req.init as any), dispatcher: agent }) as unknown as Promise<Response>);
    } finally {
      release();
    }
  };
  const sendDirect = async (acquiredPinned: { agent: Agent; release: () => void } | null): Promise<Response> => {
    if (!acquiredPinned) {
      return (options?.fetchImpl ?? fetch)(input, request);
    }
    const { agent: pinnedAgent, release } = acquiredPinned;
    try {
      const req = toUndiciRequest(input, init);
      if (options?.fetchImpl) {
        return await options.fetchImpl(req.url, { ...req.init, dispatcher: pinnedAgent } as RequestInit);
      }
      return await (undiciFetch(req.url, { ...(req.init as any), dispatcher: pinnedAgent }) as unknown as Promise<Response>);
    } finally {
      release();
    }
  };
  if (!isProduction) {
    return useProxy ? sendProxied() : sendDirect(null);
  }
  return resolveAndAcquirePinnedAgent(url, {
    lookup: options?.lookup,
    production: true,
    skipDns: useProxy,
    signal: effectiveSignal,
  }).then(acquiredPinned => {
    if (effectiveSignal?.aborted) {
      acquiredProxy?.release();
      acquiredPinned?.release();
      return Promise.reject(makeAbortError(effectiveSignal));
    }
    return useProxy ? sendProxied() : sendDirect(acquiredPinned);
  }, err => {
    acquiredProxy?.release();
    throw err;
  });
}
