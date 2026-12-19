import { BAMBOOK_PUBLIC_ORIGINS } from '../server/src/shared/bambookPublicOrigins';
import { publicEntryApiBase } from './publicEntryApi';
/**
 * 统一 API 根路径：
 *
 * 优先级（从高到低）：
 * 1. 相对 VITE_API_BASE_URL；公开入口的本域 API（忽略其他域名）
 * 2. 非公开入口的绝对环境地址、用户 cloudEndpoint
 * 3. 兜底：DEV 本地 8081；PROD 公司数据中心
 */

const PROD_BAMBOOK_ENDPOINT = BAMBOOK_PUBLIC_ORIGINS.company;
const DEV_BAMBOOK_ENDPOINT = 'http://localhost:8081';

/** DEV 运行时（vite dev / vitest）判定；调用时读取，便于测试 stub。 */
export function isDevRuntime(): boolean {
  return Boolean(import.meta.env.DEV);
}

/** 默认数据中心端点：DEV 闭环本地后端；PROD 构建静态替换回生产值，行为不变。 */
export function getDefaultBambookEndpoint(): string {
  // 直读 import.meta.env.DEV（构建期静态替换为 false），保证 DEV 端点字符串被生产打包 DCE。
  return import.meta.env.DEV ? DEV_BAMBOOK_ENDPOINT : PROD_BAMBOOK_ENDPOINT;
}

export const DEFAULT_BAMBOOK_ENDPOINT = getDefaultBambookEndpoint();
// Retained because services/apiService.ts still imports and re-exports this symbol.
export const CORPORATE_MASTER_IP = 'jiangsupanda.com';
const LOCAL_DATA_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1']);
const NON_BAMBOOK_DATA_HOSTS = new Set([...LOCAL_DATA_HOSTS, '47.100.99.170', 'hd.jyiba.cn']);

function isLocalDataHost(hostname: string): boolean {
  return LOCAL_DATA_HOSTS.has(hostname.toLowerCase());
}

function prependDefaultScheme(raw: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw;
  const hostCandidate = raw.split(/[/?#]/, 1)[0];
  const bracketEnd = hostCandidate.indexOf(']');
  const hostname = hostCandidate.startsWith('[') && bracketEnd > 0
    ? hostCandidate.slice(1, bracketEnd)
    : hostCandidate.split(':', 1)[0];
  return `${isLocalDataHost(hostname) ? 'http' : 'https'}://${raw}`;
}

export function normalizeDataCenterEndpoint(endpoint?: string): string {
  const raw = endpoint?.trim().replace(/\/$/, '') || '';
  if (!raw || raw.startsWith('//')) return getDefaultBambookEndpoint();
  const normalized = prependDefaultScheme(raw);
  try {
    const url = new URL(normalized);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return getDefaultBambookEndpoint();
    // DEV 本地闭环：显式 localhost 端点原样保留（主机+端口不丢失）；
    // 仅 PROD 构建强制重映射回生产数据中心（业务数据不落本机库）。
    if (isDevRuntime() && isLocalDataHost(url.hostname)) {
      return `${url.origin}${url.pathname === '/' ? '' : url.pathname}`.replace(/\/$/, '');
    }
    if (NON_BAMBOOK_DATA_HOSTS.has(url.hostname.toLowerCase())) return getDefaultBambookEndpoint();
    if (url.pathname.toLowerCase().includes('/pdml')) return getDefaultBambookEndpoint();
    if (url.pathname.endsWith('/api')) {
      url.pathname = url.pathname.slice(0, -4) || '/';
    }
    return `${url.origin}${url.pathname === '/' ? '' : url.pathname}`.replace(/\/$/, '');
  } catch {
    return getDefaultBambookEndpoint();
  }
}

export function withApiSuffix(endpoint: string): string {
  const ep = endpoint.trim().replace(/\/$/, '');
  if (!ep || ep.startsWith('//')) return '';
  if (ep.startsWith('/')) return ep.endsWith('/api') ? ep : `${ep}/api`;
  const normalized = prependDefaultScheme(ep);
  return normalized.endsWith('/api') ? normalized : `${normalized}/api`;
}

function normalizeExplicitApiBase(apiBase?: string): string {
  const raw = apiBase?.trim().replace(/\/$/, '') || '';
  if (!raw || raw.startsWith('//')) return '';
  if (raw.startsWith('/')) return raw;
  const normalized = prependDefaultScheme(raw);
  try {
    const url = new URL(normalized);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    // 与 normalizeDataCenterEndpoint 同口径：DEV 下显式 localhost 端点放行（本地闭环），PROD 一律拒绝。
    if (isDevRuntime() && isLocalDataHost(url.hostname)) {
      return `${url.origin}${url.pathname === '/' ? '' : url.pathname}`.replace(/\/$/, '');
    }
    if (NON_BAMBOOK_DATA_HOSTS.has(url.hostname.toLowerCase())) return '';
    if (url.pathname.toLowerCase().includes('/pdml')) return '';
    return `${url.origin}${url.pathname === '/' ? '' : url.pathname}`.replace(/\/$/, '');
  } catch {
    return '';
  }
}

export function isDevLocalAgentRuntimeEnabled(): boolean {
  return false;
}

export function getAgentRuntimeApiBaseUrl(): string {
  return getApiBaseUrl();
}

export function getAgentRuntimeModeLabel(): string {
  return '数据中心 Agent Runtime';
}

export function getAgentRuntimeDevHeaders(): Record<string, string> {
  return {};
}

export function getApiBaseUrl(): string {
  // 相对代理保持原语义；公开入口的认证与业务请求不跨域。
  const envUrl = import.meta.env.VITE_API_BASE_URL as string | undefined;
  if (envUrl?.trim().startsWith('/')) return normalizeExplicitApiBase(envUrl);
  const publicBase = publicEntryApiBase();
  if (publicBase) return publicBase;
  if (envUrl?.trim()) {
    const apiBase = normalizeExplicitApiBase(envUrl);
    if (apiBase) return apiBase;
  }

  // 2. 用户在设置页配置的 Cloudflare 入口。业务数据不能默认落到本机库。
  try {
    const raw = localStorage.getItem('panda_system_config');
    if (raw) {
      const cfg = JSON.parse(raw);
      if (typeof cfg?.cloudEndpoint === 'string' && cfg.cloudEndpoint.trim()) {
        const apiBase = withApiSuffix(normalizeDataCenterEndpoint(cfg.cloudEndpoint));
        if (apiBase) return apiBase;
      }
    }
  } catch {
    // localStorage 不可用或解析失败，继续走后面的逻辑
  }

  return withApiSuffix(getDefaultBambookEndpoint());
}
