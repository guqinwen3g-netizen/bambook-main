/**
 * 平台 AI 出站代理：中国境内服务器无法直连 chatgpt.com / api.openai.com 时，
 * 设置 BAMBOOK_AI_HTTPS_PROXY（http://[user:pass@]host:port，例如服务器本机的 sing-box mixed 入站 http://127.0.0.1:7890），
 * 发往 OpenAI 域名（*.openai.com、*.chatgpt.com）的请求经代理转发；国内模型服务等其他地址仍直连。
 * 未设置时行为与全局 fetch 完全一致。Node 内置 fetch 不读取 HTTPS_PROXY，因此显式使用 undici ProxyAgent。
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import { isForbiddenProductionHost, isPrivateOrSpecialIp } from './platformProviders';

const PROXIED_HOSTS = [/(^|\.)openai\.com$/i, /(^|\.)chatgpt\.com$/i];
let cached: { url: string; agent: ProxyAgent } | null = null;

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

function agentFor(proxy: string): ProxyAgent {
  if (cached?.url === proxy) return cached.agent;
  let parsed: URL;
  try { parsed = new URL(proxy); } catch { throw new Error('BAMBOOK_AI_HTTPS_PROXY 不是有效地址，应为 http://host:port'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('BAMBOOK_AI_HTTPS_PROXY 只支持 http:// 或 https:// 代理');
  void cached?.agent.close();
  cached = { url: proxy, agent: new ProxyAgent(proxy) };
  return cached.agent;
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
  const isProduction = options.production ?? process.env.NODE_ENV === 'production';
  if (!isProduction) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('接口地址不是有效网址');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('生产环境接口地址须使用 https');
  }
  if (options.skipDns) return;
  if (isForbiddenProductionHost(parsed.hostname)) {
    throw new Error('生产环境禁止配置内网或本机地址作为 AI 接口地址');
  }
  const cleanHost = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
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
    for (const record of records) {
      if (!record?.address || isPrivateOrSpecialIp(record.address)) {
        throw new Error('生产环境禁止配置内网或本机地址作为 AI 接口地址');
      }
    }
  }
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
  const send = (): Promise<Response> => {
    if (!useProxy) return (options?.fetchImpl ?? fetch)(input, request);
    return undiciFetch(url, { ...(request as any), dispatcher: agentFor(proxy!) }) as unknown as Promise<Response>;
  };
  if (!isProduction) return send();
  return assertSafeProductionOutboundUrl(url, {
    lookup: options?.lookup,
    production: true,
    skipDns: useProxy,
  }).then(() => {
    if (request.signal?.aborted) {
      return Promise.reject(request.signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    }
    return send();
  });
}
