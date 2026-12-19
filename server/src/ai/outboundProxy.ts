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

type RefCountedProxyAgent = {
  url: string;
  agent: ProxyAgent;
  active: number;
  retired: boolean;
};

let cached: RefCountedProxyAgent | null = null;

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
}

const defaultDnsLookup: DnsLookupAll = (hostname, options) => dns.lookup(hostname, options);

export function aiProxyUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.BAMBOOK_AI_HTTPS_PROXY?.trim();
  return value ? value : null;
}

export function needsAiProxy(url: string): boolean {
  try { return PROXIED_HOSTS.some(pattern => pattern.test(new URL(url).hostname)); } catch { return false; }
}

function closeIfIdle(entry: RefCountedProxyAgent) {
  if (entry.retired && entry.active === 0) {
    void entry.agent.close().catch(() => {});
  }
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
    entry = { url: proxy, agent: new ProxyAgent(proxy), active: 0, retired: false };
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

async function resolveSafeProductionTarget(
  url: string,
  options: { lookup?: DnsLookupAll; production?: boolean; skipDns?: boolean } = {},
): Promise<{ hostname: string; pinnedRecords: DnsRecord[] } | null> {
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
  if (net.isIP(cleanHost) === 0) {
    const lookup = options.lookup ?? dnsLookupOverride ?? defaultDnsLookup;
    let records: Array<{ address: string; family: number }>;
    try {
      records = await lookup(cleanHost, { all: true });
    } catch {
      throw new Error('无法解析 AI 接口域名');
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
    return { hostname: cleanHost, pinnedRecords: snapshot };
  }
  return null;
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
  const acquiredProxy = useProxy ? acquireProxyAgent(proxy!) : null;
  const sendProxied = async (): Promise<Response> => {
    const req = toUndiciRequest(input, init);
    const { agent, release } = acquiredProxy!;
    try {
      return await (undiciFetch(req.url, { ...(req.init as any), dispatcher: agent }) as unknown as Promise<Response>);
    } finally {
      release();
    }
  };
  const sendDirect = async (target: { hostname: string; pinnedRecords: DnsRecord[] } | null): Promise<Response> => {
    if (!target) {
      return (options?.fetchImpl ?? fetch)(input, request);
    }
    // Pin the validated public IP addresses on an undici Agent to prevent DNS rebinding TOCTOU.
    const pinnedAgent = new Agent({
      connect: {
        lookup: createPinnedLookup(target.hostname, target.pinnedRecords) as any,
      },
    });
    const req = toUndiciRequest(input, init);
    try {
      if (options?.fetchImpl) {
        return await options.fetchImpl(req.url, { ...req.init, dispatcher: pinnedAgent } as RequestInit);
      }
      return await (undiciFetch(req.url, { ...(req.init as any), dispatcher: pinnedAgent }) as unknown as Promise<Response>);
    } finally {
      void pinnedAgent.close().catch(() => {});
    }
  };
  if (!isProduction) {
    return useProxy ? sendProxied() : sendDirect(null);
  }
  return resolveSafeProductionTarget(url, {
    lookup: options?.lookup,
    production: true,
    skipDns: useProxy,
  }).then(target => {
    if (effectiveSignal?.aborted) {
      acquiredProxy?.release();
      return Promise.reject(effectiveSignal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    }
    return useProxy ? sendProxied() : sendDirect(target);
  }, err => {
    acquiredProxy?.release();
    throw err;
  });
}
