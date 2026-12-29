import { getApiBaseUrl, getDefaultBambookEndpoint, normalizeDataCenterEndpoint } from './apiBase';
import { publicEntryApiBase } from './publicEntryApi';
import { View } from '../types';
import { getViewPermission, isAuthenticatedPublicView, isDevOnlyView } from '../lib/modulePermissions';
import {storeLogoutCapability,queueLogoutCapability,pendingLogoutCapabilities,confirmLogoutCapability,confirmUserLogoutCapabilities,clearActiveLogoutCapability,type LogoutCapability} from './logoutCapabilities';

export type AgentRole = 'owner' | 'admin' | 'manager' | 'merchandiser' | 'finance' | 'sales' | 'viewer' | 'agent_operator';

export interface AuthUser {
  companyId?: string | null;
  platformRole?: string | null;
  businessAttributes?: string[];
  globalBusinessScope?: boolean;
  id: string;
  displayName: string;
  email: string;
  avatarUrl?: string | null;
  roles: AgentRole[];
  /** Canonical role identifiers supplied by the current server auth DTO. */
  roleIds?: string[];
  /** Display names from the current own-account role tree; never an authorization source. */
  roleLabels?: Array<{ id: string; name: string }>;
  permissions: string[];
  permissionCeiling?: string[];
  departmentIds: string[];
  department: string | null;
  /** 当前账号是否为其任职部门的部门主管（仅用于界面展示，不作为授权真源）。 */
  isDepartmentHead?: boolean;
  /** 首次登录（初始密码）或管理员重置密码后为 true：须先修改密码才能继续使用。 */
  mustChangePassword?: boolean;
  /** 强制改密的原因：initial = 首次登录，reset = 管理员重置。 */
  passwordChangeReason?: 'initial' | 'reset';
  /** 账号所属公司（/auth/me 顶层返回），用于公司资料未填法定名称时显示。 */
  company?: { id: string; name: string; slug?: string } | null;
  /** 平台管理员当前选择的公司。 */
  platformCompany?: { companyId: string; companyName: string; startedAt: string };
}

export interface AuthState {
  user: AuthUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  logoutUnconfirmed?: boolean;
}

type AuthListener = (state: AuthState) => void;

const initialState: AuthState = { user: null, isLoading: true, isAuthenticated: false };

const listeners = new Set<AuthListener>();
const AUTH_TOKEN_KEY = 'bambook_auth_token';
const AUTH_USER_CACHE_KEY = 'bambook_auth_user';
const AUTH_SIGNED_OUT_KEY='bambook_auth_signed_out';
const AUTH_COOKIE_RENEWED_AT_KEY = 'bambook_auth_cookie_renewed_at';
const AUTH_COOKIE_RENEW_ATTEMPT_AT_KEY = 'bambook_auth_cookie_renew_attempt_at';
/** /auth/me 遇 502/503/504 或网络瞬断时的短退避重试间隔（累计 ~3.2s，覆盖部署滚动重启窗口，避免踢回登录页）。 */
const AUTH_ME_RETRY_DELAYS_MS = [400, 1000, 1800] as const;
const TRANSIENT_AUTH_STATUSES = new Set([502, 503, 504]);
/** 纯 HttpOnly Cookie 会话滑动续签周期（6 小时，兼顾 12h 会话与 30d 保持登录）与失败冷却（5 分钟）。 */
const COOKIE_RENEW_INTERVAL_MS = 6 * 3600 * 1000;
const COOKIE_RENEW_IN_FLIGHT_LEASE_MS = 30_000;
const COOKIE_RENEW_RETRY_COOLDOWN_MS = 5 * 60 * 1000;
const COOKIE_RENEW_CONCURRENT_WINDOW_MS = 60_000;
type CookieRenewRecord = { at: number; userId?: string };
type CookieRenewAttemptRecord = { at: number; kind: 'lease' | 'failure' };
type LogoutMarker='pending'|'confirmed';
function logoutMarkers():Record<string,LogoutMarker>{try{const value=JSON.parse(localStorage.getItem(AUTH_SIGNED_OUT_KEY)||'{}');return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch{return{};}}
function markSignedOut(base:string,state?:LogoutMarker):void{
  try{
    const raw=localStorage.getItem(AUTH_SIGNED_OUT_KEY);
    const values=logoutMarkers();
    if(state)values[base]=state;
    else delete values[base];
    const next=JSON.stringify(values);
    if(raw===next||(!state&&raw===null&&next==='{}'))return;
    localStorage.setItem(AUTH_SIGNED_OUT_KEY,next);
  }catch{/* Local state is still cleared when storage is unavailable. */}
}
// 默认认证端点：DEV 闭环本地 8081 后端；PROD 走生产数据中心（与 apiBase 同口径，构建期静态分流）。
const DEFAULT_AUTH_ENDPOINT = getDefaultBambookEndpoint();
const AUTH_FETCH_TIMEOUT_MS = 8000;
const PUBLIC_AUTH_TIMEOUT_MS = 15_000;

function withTimeoutSignal(timeoutMs: number, callerSignal?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    if (!callerSignal) {
      return { signal: AbortSignal.timeout(timeoutMs), cleanup: () => { } };
    }
    if (typeof AbortSignal.any === 'function') {
      return { signal: AbortSignal.any([callerSignal, AbortSignal.timeout(timeoutMs)]), cleanup: () => { } };
    }
  }
  const controller = new AbortController();
  const onAbort = () => {
    try {
      controller.abort(callerSignal?.reason);
    } catch {
      controller.abort();
    }
  };
  if (callerSignal?.aborted) {
    onAbort();
    return { signal: controller.signal, cleanup: () => { } };
  }
  callerSignal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    try {
      controller.abort(new DOMException(`timeout after ${timeoutMs}ms`, 'TimeoutError'));
    } catch {
      controller.abort();
    }
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onAbort);
    },
  };
}

const DEFAULT_ROLE_PERMISSIONS: Record<AgentRole, string[] | '*'> = {
  owner: '*',
  admin: ['users:read', 'users:write', 'users:delete', 'roles:read', 'roles:write', 'orders:read', 'orders:write', 'products:read', 'products:write', 'relations:read', 'relations:write', 'knowledge:read', 'knowledge:write', 'knowledge:admin', 'tools:execute', 'tools:admin', 'finance:read', 'ai:chat', 'ai:agent', 'emails:read', 'emails:write', 'settings:read', 'settings:write', 'audit:read', 'approvals:read', 'approvals:write'],
  manager: ['users:read', 'orders:read', 'orders:write', 'products:read', 'products:write', 'relations:read', 'relations:write', 'knowledge:read', 'knowledge:write', 'tools:execute', 'finance:read', 'finance:write', 'emails:read', 'emails:write', 'settings:read', 'audit:read', 'approvals:read', 'approvals:write'],
  merchandiser: ['orders:read', 'orders:write', 'products:read', 'relations:read', 'knowledge:read', 'tools:execute', 'emails:read'],
  sales: ['orders:read', 'products:read', 'relations:read', 'relations:write', 'knowledge:read', 'tools:execute', 'emails:read', 'emails:write'],
  finance: ['orders:read', 'finance:read', 'finance:write', 'knowledge:read', 'tools:execute', 'emails:read'],
  agent_operator: ['orders:read', 'products:read', 'knowledge:read', 'tools:execute'],
  viewer: ['orders:read', 'products:read', 'relations:read', 'knowledge:read'],
};

function deriveDefaultPermissions(roles: AgentRole[]): string[] {
  if (roles.some(role => DEFAULT_ROLE_PERMISSIONS[role] === '*')) {
    return ['*'];
  }
  return Array.from(new Set(roles.flatMap(role => {
    const scopes = DEFAULT_ROLE_PERMISSIONS[role];
    return Array.isArray(scopes) ? scopes : [];
  }))).sort();
}

function normalizeAuthUser(user: AuthUser | null | undefined): AuthUser | null {
  if (!user) return null;
  const roles = Array.isArray(user.roles) ? user.roles : [];
  const rawPermissions = (user as any).permissions;
  return {
    ...user,
    roles,
    permissions: Array.isArray(rawPermissions) ? rawPermissions : deriveDefaultPermissions(roles),
    departmentIds: Array.isArray(user.departmentIds) ? user.departmentIds : [],
    department: user.department ?? null,
  };
}

function readCachedAuthState(): AuthState {
  try {
    const token = localStorage.getItem(AUTH_TOKEN_KEY) || sessionStorage.getItem(AUTH_TOKEN_KEY);
    const raw = localStorage.getItem(AUTH_USER_CACHE_KEY);
    if (!token || !raw) return { ...initialState };
    const user = normalizeAuthUser(JSON.parse(raw));
    if (!user) return { ...initialState };
    return { user, isLoading: false, isAuthenticated: true };
  } catch {
    return { ...initialState };
  }
}

function cacheAuthUser(user: AuthUser | null): void {
  try {
    if (user) {
      localStorage.setItem(AUTH_USER_CACHE_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(AUTH_USER_CACHE_KEY);
    }
  } catch {
    // Auth cache is only a startup accelerator; ignore storage failures.
  }
}

let currentState: AuthState = readCachedAuthState();
// Mutation epoch protects credentials and /me state across login/logout. A
// separate refresh sequence makes concurrent checks resolve latest-first.
let authMutationEpoch = 0;
let authRefreshSequence = 0;
let lastVerifiedBase: string | null = null;
let lastCookieRenewAt = 0;
let lastCookieRenewUserId: string | undefined;
let lastCookieRenewAttemptAt = 0;
let lastCookieRenewAttemptKind: 'lease' | 'failure' = 'lease';
let lastCookieRenewBase: string | null = null;
let pending401Check: { epoch: number; base: string; token: string; promise: Promise<AuthState> } | null = null;
const retryWaiters = new Set<() => void>();

function wakeRetryWaiters(): void {
  for (const wake of Array.from(retryWaiters)) wake();
}

function waitRetryDelay(ms: number): Promise<void> {
  return new Promise(resolve => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      retryWaiters.delete(done);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    retryWaiters.add(done);
  });
}

function clearStoredAuthToken(): void {
  try { localStorage.removeItem(AUTH_TOKEN_KEY); } catch { /* storage restrictions */ }
  try { sessionStorage.removeItem(AUTH_TOKEN_KEY); } catch { /* storage restrictions */ }
}

function readCookieRenewRecord(base: string): CookieRenewRecord {
  let stored: CookieRenewRecord = { at: 0 };
  try {
    const raw = JSON.parse(localStorage.getItem(AUTH_COOKIE_RENEWED_AT_KEY) || '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const entry = raw[base];
      if (typeof entry === 'number' && Number.isFinite(entry)) {
        stored = { at: entry };
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.at === 'number' && Number.isFinite(entry.at)) {
        stored = {
          at: entry.at,
          ...(typeof entry.userId === 'string' && entry.userId ? { userId: entry.userId } : {}),
        };
      }
    }
  } catch { /* storage restrictions */ }
  const memAt = lastCookieRenewBase === base ? lastCookieRenewAt : 0;
  if (memAt > stored.at) {
    return {
      at: memAt,
      ...(lastCookieRenewBase === base && lastCookieRenewUserId ? { userId: lastCookieRenewUserId } : {}),
    };
  }
  return stored;
}

function recordCookieRenewedAt(base: string, at: number, userId?: string): void {
  lastCookieRenewBase = base;
  lastCookieRenewAt = at;
  lastCookieRenewUserId = userId;
  try {
    const raw = JSON.parse(localStorage.getItem(AUTH_COOKIE_RENEWED_AT_KEY) || '{}');
    const values = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    values[base] = userId ? { at, userId } : { at };
    localStorage.setItem(AUTH_COOKIE_RENEWED_AT_KEY, JSON.stringify(values));
  } catch { /* storage restrictions */ }
}

function readCookieRenewAttempt(base: string): CookieRenewAttemptRecord {
  let stored: CookieRenewAttemptRecord = { at: 0, kind: 'lease' };
  try {
    const raw = JSON.parse(localStorage.getItem(AUTH_COOKIE_RENEW_ATTEMPT_AT_KEY) || '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const entry = raw[base];
      if (typeof entry === 'number' && Number.isFinite(entry)) {
        // 兼容旧格式纯数字时间戳，视为失败冷却
        stored = { at: entry, kind: 'failure' };
      } else if (
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        typeof entry.at === 'number' &&
        Number.isFinite(entry.at) &&
        (entry.kind === 'lease' || entry.kind === 'failure')
      ) {
        stored = { at: entry.at, kind: entry.kind };
      }
    }
  } catch { /* storage restrictions */ }
  const memAt = lastCookieRenewBase === base ? lastCookieRenewAttemptAt : 0;
  if (memAt > stored.at) {
    return { at: memAt, kind: lastCookieRenewAttemptKind };
  }
  return stored;
}

function recordCookieRenewAttempt(base: string, at: number, kind: 'lease' | 'failure'): void {
  lastCookieRenewBase = base;
  lastCookieRenewAttemptAt = at;
  lastCookieRenewAttemptKind = kind;
  try {
    const raw = JSON.parse(localStorage.getItem(AUTH_COOKIE_RENEW_ATTEMPT_AT_KEY) || '{}');
    const values = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    values[base] = { at, kind };
    localStorage.setItem(AUTH_COOKIE_RENEW_ATTEMPT_AT_KEY, JSON.stringify(values));
  } catch { /* storage restrictions */ }
}

function clearCookieRenewKey(key: string, base?: string): void {
  try {
    if (!base) {
      localStorage.removeItem(key);
      return;
    }
    const stored = localStorage.getItem(key);
    if (!stored) return;
    const raw = JSON.parse(stored);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      delete raw[base];
      localStorage.setItem(key, JSON.stringify(raw));
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    try { localStorage.removeItem(key); } catch { /* storage restrictions */ }
  }
}

function clearCookieRenewAttempt(base?: string): void {
  if (!base || lastCookieRenewBase === base) {
    lastCookieRenewAttemptAt = 0;
    lastCookieRenewAttemptKind = 'lease';
  }
  clearCookieRenewKey(AUTH_COOKIE_RENEW_ATTEMPT_AT_KEY, base);
}

function clearCookieRenewState(base?: string): void {
  if (!base || lastCookieRenewBase === base) {
    lastCookieRenewAt = 0;
    lastCookieRenewUserId = undefined;
    lastCookieRenewAttemptAt = 0;
    lastCookieRenewAttemptKind = 'lease';
    lastCookieRenewBase = null;
  }
  clearCookieRenewKey(AUTH_COOKIE_RENEWED_AT_KEY, base);
  clearCookieRenewKey(AUTH_COOKIE_RENEW_ATTEMPT_AT_KEY, base);
}

function notify() {
  listeners.forEach(fn => fn({ ...currentState }));
}

function getStoredAuthToken(): string {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY) || sessionStorage.getItem(AUTH_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function keepCachedAuthOnRefreshFailure(status?: number): boolean {
  if (!status) return true; // 无状态=网络/离线故障：任何环境都宽容保留缓存
  // 401=服务端明确判定会话失效：任何环境都必须登出（DEV 保留缓存会导致
  // “界面显示已登录、JWT 接口却处处 401”的假登录状态）
  if (status === 401) return false;
  if (import.meta.env.DEV) return true;
  return status >= 500 || status === 408 || status === 429;
}

export function subscribe(fn: AuthListener): () => void {
  listeners.add(fn);
  fn({ ...currentState });
  return () => listeners.delete(fn);
}

export function getAuthState(): AuthState {
  return { ...currentState };
}

export function getAuthApiBase(): string {
  // 本地 Web/浏览器模拟测试：VITE_API_BASE_URL 显式配置相对基座（如 '/api'，
  // 由 vite proxy 转发本地 8081 后端）时，auth 与业务 API 同源直连——
  // 优先级与 apiService.getApiBaseUrl 的 env 分支对齐（此前 env 相对基座被
  // 排除，登录请求绕过代理直打生产 DEFAULT_AUTH_ENDPOINT，本地账号全部登录失败）。
  const envBase = String(import.meta.env.VITE_API_BASE_URL || '').trim();
  if (envBase.startsWith('/')) return envBase.replace(/\/$/, '');
  const publicBase = publicEntryApiBase();
  if (publicBase) return publicBase;

  try {
    const raw = localStorage.getItem('panda_system_config');
    if (raw) {
      const cfg = JSON.parse(raw);
      const cloud = String(cfg?.cloudEndpoint || '').trim();
      if (cloud) {
        const base = normalizeDataCenterEndpoint(cloud).replace(/\/$/, '');
        return base.endsWith('/api') ? base : `${base}/api`;
      }
    }
  } catch {
    // Ignore malformed local config and continue to legacy keys.
  }

  let legacyCloud = '';
  try {
    legacyCloud = localStorage.getItem('cloudEndpoint') || '';
  } catch {
    // Ignore restricted localStorage access and fall back to apiBase / default endpoint.
  }
  if (legacyCloud.trim()) {
    const base = normalizeDataCenterEndpoint(legacyCloud).replace(/\/$/, '');
    return base.endsWith('/api') ? base : `${base}/api`;
  }

  const apiBase = getApiBaseUrl().replace(/\/$/, '');
  if (apiBase && apiBase !== '/api') return apiBase;

  return `${DEFAULT_AUTH_ENDPOINT}/api`;
}

/**
 * 认证请求统一错误映射层：把底层网络/协议异常翻译成用户可读文案，
 * 业务页面不再直渲 err.message 原文（TypeError: Failed to fetch 等）。
 * - TypeError / AbortError（断网、CORS、fetch 超时中断）→ 服务器不可达或超时
 * - 非 JSON 响应（代理错误页/HTML 网关页）→ 服务异常（HTTP N）
 * - 其余（后端业务 message，已是中文）→ 原样透传
 */
const NETWORK_ERROR_MESSAGE = '服务器不可达或超时，请检查网络';
const NON_JSON_RESPONSE_RE = /^HTTP (\d+) returned non-JSON response/;

export function mapAuthErrorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (error && typeof error === 'object') {
    const err = error as { name?: unknown; message?: unknown };
    if (err.name === 'AbortError' || error instanceof TypeError) {
      return NETWORK_ERROR_MESSAGE;
    }
    const message = typeof err.message === 'string' ? err.message : '';
    const nonJson = NON_JSON_RESPONSE_RE.exec(message);
    if (nonJson) return `服务异常（HTTP ${nonJson[1]}）`;
    if (/Failed to fetch|NetworkError|Load failed/i.test(message)) {
      return NETWORK_ERROR_MESSAGE;
    }
    if (message) return message;
  }
  return fallback;
}

async function readJsonResponse(res: Response, signal?: AbortSignal): Promise<any> {
  const readText = async () => {
    const text = await res.text();
    if (!text.trim()) {
      return {};
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`服务暂时异常（HTTP ${res.status}），请稍后重试`);
    }
  };
  if (!signal) return readText();
  const makeAbortError = () => (signal.reason instanceof Error ? signal.reason : Object.assign(new Error('请求超时'), { name: 'AbortError' }));
  if (signal.aborted) throw makeAbortError();
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(makeAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([readText(), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = getStoredAuthToken();
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

export async function checkAuth(): Promise<AuthState> {
  const epoch = authMutationEpoch;
  const refresh = ++authRefreshSequence;
  wakeRetryWaiters();
  const base = getAuthApiBase();
  const storedToken = getStoredAuthToken();
  const signedOut=logoutMarkers()[base];
  if(!storedToken&&(signedOut==='pending'||signedOut==='confirmed')){
    currentState={user:null,isLoading:false,isAuthenticated:false,...(signedOut==='pending'?{logoutUnconfirmed:true}:{})};notify();return currentState;
  }
  const isCurrent = () => epoch === authMutationEpoch && refresh === authRefreshSequence
    && storedToken === getStoredAuthToken() && base === getAuthApiBase();
  const canRenderFromCachedUser = currentState.isAuthenticated && Boolean(currentState.user);
  const endpointChanged = Boolean(lastVerifiedBase && lastVerifiedBase !== base);
  const maxRetries = endpointChanged ? 0 : AUTH_ME_RETRY_DELAYS_MS.length;
  // Only the unresolved initial session blocks rendering. Rechecking a settled
  // guest session on window focus must not unmount the welcome/login screen.
  if (!canRenderFromCachedUser && currentState.isLoading) {
    currentState = { ...currentState, isLoading: true };
    notify();
  }
  let res: Response | null = null;
  let resHandle = null as AuthFetchHandle | null;
  let networkError = false;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    resHandle?.cleanup();
    resHandle = null;
    try {
      resHandle = await fetchAuth('/auth/me', {
        method: 'GET',
        headers: storedToken ? { Authorization: `Bearer ${storedToken}` } : {},
        credentials: 'include',
      }, { fallbackToOmitCredentials: Boolean(storedToken) });
      res = resHandle.res;
      networkError = false;
    } catch {
      res = null;
      resHandle = null;
      networkError = true;
    }
    if (!isCurrent()) {
      resHandle?.cleanup();
      return currentState;
    }
    const transient = networkError || (res !== null && TRANSIENT_AUTH_STATUSES.has(res.status));
    if (!transient || attempt >= maxRetries) break;
    resHandle?.cleanup();
    resHandle = null;
    await waitRetryDelay(AUTH_ME_RETRY_DELAYS_MS[attempt]);
    if (!isCurrent()) return currentState;
  }

  try {
    if (res && res.ok) {
      const data = await readJsonResponse(res, resHandle?.signal);
      if (!isCurrent()) return currentState;
      lastVerifiedBase = base;
      currentState = { user: normalizeAuthUser(data.user && data.company && !data.user.company ? { ...data.user, company: data.company } : data.user), isLoading: false, isAuthenticated: true };
      if(currentState.user)storeLogoutCapability(base,data.logoutTicket,currentState.user.id);
      cacheAuthUser(currentState.user);
    } else if (res && !networkError) {
      if (canRenderFromCachedUser && keepCachedAuthOnRefreshFailure(res.status)) {
        currentState = { ...currentState, isLoading: false, isAuthenticated: true };
      } else {
        currentState = { user: null, isLoading: false, isAuthenticated: false };
        if (!TRANSIENT_AUTH_STATUSES.has(res.status)) {
          cacheAuthUser(null);
        }
        // 服务端确切判定 401 时同时清除过期 token，消除 bambook_auth_token 与 bambook_auth_user 的双份状态撕裂。
        if (res.status === 401) {
          lastVerifiedBase = null;
          clearStoredAuthToken();
          clearCookieRenewState(base);
        }
      }
    } else {
      currentState = canRenderFromCachedUser
        ? { ...currentState, isLoading: false, isAuthenticated: true }
        : { user: null, isLoading: false, isAuthenticated: false };
    }
  } catch {
    if (!isCurrent()) return currentState;
    currentState = canRenderFromCachedUser
      ? { ...currentState, isLoading: false, isAuthenticated: true }
      : { user: null, isLoading: false, isAuthenticated: false };
  } finally {
    resHandle?.cleanup();
  }
  notify();
  return currentState;
}

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
  requestedDepartment?: string;
  code: string;
}

function dispatchSession401Recheck(status: number, errorCode?: unknown): void {
  if (status !== 401 || errorCode === 'INVALID_CREDENTIALS') return;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try { window.dispatchEvent(new Event('bambook:mist:auth-recheck')); } catch { /* ignore */ }
  }
}

export async function sendVerificationCode(email: string, purpose: 'register' | 'reset_password' | 'change_email' = 'register'): Promise<{ message: string; cooldownMs: number; transport: string }> {
  const timeout = withTimeoutSignal(PUBLIC_AUTH_TIMEOUT_MS);
  const authenticated = purpose === 'change_email';
  try {
    const res = await fetch(`${getAuthApiBase()}/auth/send-code`, {
      method: 'POST',
      headers: authenticated ? authHeaders({ 'Content-Type': 'application/json' }) : { 'Content-Type': 'application/json' },
      credentials: authenticated ? 'include' : 'omit',
      body: JSON.stringify({ email, purpose }),
      signal: timeout.signal,
    });
    const data = await readJsonResponse(res, timeout.signal);
    if (!res.ok) {
      if (authenticated) dispatchSession401Recheck(res.status, data.error);
      const err: any = new Error(data.message || `验证码发送失败（HTTP ${res.status}），请稍后重试`);
      err.code = data.error;
      err.status = res.status;
      err.retryAfterMs = data.retryAfterMs;
      throw err;
    }
    return { message: data.message, cooldownMs: data.cooldownMs ?? 60000, transport: data.transport };
  } finally {
    timeout.cleanup();
  }
}

export async function register(input: RegisterInput): Promise<{ message: string; userId: string }> {
  const timeout = withTimeoutSignal(PUBLIC_AUTH_TIMEOUT_MS);
  try {
    const res = await fetch(`${getAuthApiBase()}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      body: JSON.stringify(input),
      signal: timeout.signal,
    });
    const data = await readJsonResponse(res, timeout.signal);
    if (!res.ok) {
      throw new Error(data.message || `注册失败（HTTP ${res.status}），请稍后重试`);
    }
    return { message: data.message, userId: data.user?.id };
  } finally {
    timeout.cleanup();
  }
}

export type SelfRegistrationAccount = { displayName: string; email: string; password: string; code: string };

async function postRegistration(path: string, body: Record<string, unknown>) {
  const timeout = withTimeoutSignal(PUBLIC_AUTH_TIMEOUT_MS);
  try {
    const res = await fetch(`${getAuthApiBase()}/auth/register/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      body: JSON.stringify(body),
      signal: timeout.signal,
    });
    const data = await readJsonResponse(res, timeout.signal);
    if (!res.ok) {
      const err: any = new Error(data.message || `注册失败（HTTP ${res.status}），请稍后重试`);
      err.code = data.error;
      throw err;
    }
    return data;
  } finally {
    timeout.cleanup();
  }
}

/** 创建公司并同时注册该公司的管理员账号；成功后可直接登录。 */
export type CompanyBusiness = 'fabric' | 'garment' | 'both';
export type CompanySize = '1-20' | '21-100' | '100+';
export type CompanySearchResult = { id: string; name: string; business: CompanyBusiness | null };

/** 注册时受限前缀核对在用公司：全称优先，否则达到门槛且唯一才返回单个结果。 */
export async function searchRegistrationCompanies(q: string, signal?: AbortSignal): Promise<CompanySearchResult[]> {
  const timeout = withTimeoutSignal(PUBLIC_AUTH_TIMEOUT_MS, signal);
  try {
    const res = await fetch(`${getAuthApiBase()}/auth/register/companies?q=${encodeURIComponent(q)}`, {
      credentials: 'omit',
      signal: timeout.signal,
    });
    const data = await readJsonResponse(res, timeout.signal);
    if (!res.ok) throw new Error(data.message || `公司查询失败（HTTP ${res.status}），请稍后重试`);
    return Array.isArray(data.companies) ? data.companies : [];
  } finally {
    timeout.cleanup();
  }
}

export async function registerCompany(input: SelfRegistrationAccount & { companyName: string; business?: CompanyBusiness; size?: CompanySize }): Promise<{ company: { name: string; code: string }; email: string }> {
  const data = await postRegistration('company', input);
  return { company: data.company, email: data.email };
}

/** 选择搜索到的公司或填写公司代码申请加入；公司管理员审批后才能登录。 */
export async function registerJoinCompany(input: SelfRegistrationAccount & ({ companyId: string } | { companyCode: string })): Promise<{ company: { name: string }; email: string }> {
  const data = await postRegistration('join', input);
  return { company: data.company, email: data.email };
}

/**
 * 保存服务端签发的令牌：保持登录写 localStorage（跨浏览器重启），否则只写 sessionStorage（关闭浏览器即清除）。
 * 与服务端 Cookie 的持久 / 会话属性一一对应。
 */
function storeAuthToken(token: string, remember: boolean): void {
  markSignedOut(getAuthApiBase());
  try { if (remember) localStorage.setItem(AUTH_TOKEN_KEY, token); else localStorage.removeItem(AUTH_TOKEN_KEY); } catch { /* storage restrictions */ }
  try { sessionStorage.setItem(AUTH_TOKEN_KEY, token); } catch { /* storage restrictions */ }
}

export async function login(identifier: string, password: string, companyId?: string, entry: 'company' | 'platform' = 'company', remember = true): Promise<AuthUser> {
  const epoch = ++authMutationEpoch;
  wakeRetryWaiters();
  const base = getAuthApiBase();
  const initialToken = getStoredAuthToken();
  const isCurrent = () => epoch === authMutationEpoch && base === getAuthApiBase() && initialToken === getStoredAuthToken();
  const superseded = () => new Error('登录操作已被新的身份操作替代，请使用当前登录状态');
  let res: Response;
  let data: any;
  let handle: AuthFetchHandle | null = null;
  try {
    handle = await fetchAuth('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email: identifier, identifier, password, entry, remember, ...(companyId ? { companyId } : {}) }),
    }, { fallbackToOmitCredentials: true });
    res = handle.res;
    data = await readJsonResponse(res, handle.signal);
  } catch (error) {
    if (!isCurrent()) throw superseded();
    throw new Error(mapAuthErrorMessage(error, '登录失败，请稍后重试'));
  } finally {
    handle?.cleanup();
  }
  if (!isCurrent()) throw superseded();
  if (!res.ok) {
    const err: any = new Error(data.message || data.error || `服务异常（HTTP ${res.status}）`);
    err.code = data.error;
    // 429 防爆破限流：透传后端算好的冷却时长，供登录页做倒计时
    if (typeof data.retryAfterMs === 'number') err.retryAfterMs = data.retryAfterMs;
    throw err;
  }
  if (data.needsCompany && Array.isArray(data.companies)) {
    // 同一账号属于多家公司：不写任何会话，交由登录页选择后再登录一次。
    const err: any = new Error('请选择要进入的公司');
    err.code = 'COMPANY_SELECTION_REQUIRED';
    err.companies = data.companies;
    throw err;
  }
  if (data.mfaRequired) throw new Error('登录服务版本未更新，请刷新页面后重试或联系管理员');
  markSignedOut(base);
  if (data.token) storeAuthToken(data.token, remember);
  const user = normalizeAuthUser(data.user);
  if(user)storeLogoutCapability(base,data.logoutTicket,user.id);
  lastVerifiedBase = base;
  clearCookieRenewAttempt(base);
  recordCookieRenewedAt(base, Date.now(), user?.id);
  currentState = { user, isLoading: false, isAuthenticated: true };
  cacheAuthUser(user);
  notify();
  return user as AuthUser;
}

/**
 * 开发调试面板专用：用后端签发好的 token 直接以某账号身份进入。
 * 与 login() 成功路径行为一致（写 token + 更新 auth 状态），
 * 但跳过口令校验 —— 仅 dev 面板可调用（后端 BAMBOOK_DEV_PANEL 护栏）。
 */
export async function devLoginAs(token: string, user: AuthUser): Promise<AuthUser> {
  if (!import.meta.env.DEV) {
    throw new Error('仅开发环境允许直接切换会话');
  }
  return adoptIssuedSession(token, user);
}

/** 换用服务端刚签发的会话（开发面板切换账号、平台切换管理公司）。 */
export async function adoptIssuedSession(token: string, user: AuthUser,logoutTicket?:string): Promise<AuthUser> {
  const normalized = normalizeAuthUser(user);
  if (!normalized || typeof normalized.id !== 'string' || !normalized.id) {
    throw new Error('缺少有效用户，无法进入');
  }
  authMutationEpoch += 1;
  wakeRetryWaiters();
  const base = getAuthApiBase();
  markSignedOut(base);
  clearActiveLogoutCapability(base);
  storeLogoutCapability(base,logoutTicket,normalized.id);
  if (token) {
    const claims = tokenClaims(token);
    const remember = typeof claims?.remember === 'boolean' ? claims.remember : tokenIsRemembered();
    storeAuthToken(token, remember);
  }
  lastVerifiedBase = base;
  clearCookieRenewAttempt(base);
  recordCookieRenewedAt(base, Date.now(), normalized.id);
  currentState = { user: normalized, isLoading: false, isAuthenticated: true };
  cacheAuthUser(normalized);
  notify();
  return normalized;
}

type AuthFetchHandle = { res: Response; signal: AbortSignal; cleanup: () => void };

async function fetchAuth(
  path: string,
  init: RequestInit,
  options: { fallbackToOmitCredentials?: boolean } = {},
): Promise<AuthFetchHandle> {
  const url = `${getAuthApiBase()}${path}`;
  const fetchWithTimeout = async (nextInit: RequestInit): Promise<AuthFetchHandle> => {
    const controller = new AbortController();
    const signal = nextInit.signal ?? controller.signal;
    let cleared = false;
    const timer = window.setTimeout(() => controller.abort(), AUTH_FETCH_TIMEOUT_MS);
    const cleanup = () => {
      if (cleared) return;
      cleared = true;
      window.clearTimeout(timer);
    };
    try {
      const res = await fetch(url, { ...nextInit, signal });
      return { res, signal, cleanup };
    } catch (error) {
      cleanup();
      throw error;
    }
  };
  try {
    return await fetchWithTimeout(init);
  } catch (error) {
    // 仅在网络连接/CORS TypeError 时回退 credentials: 'omit'；AbortError（超时/主动取消）绝不重发非幂等 POST。
    if (!options.fallbackToOmitCredentials || init.credentials === 'omit' || !(error instanceof TypeError)) {
      throw error;
    }
    return fetchWithTimeout({ ...init, credentials: 'omit' });
  }
}

type LogoutRequest={base:string;headers:Record<string,string>;capability?:LogoutCapability};
const unconfirmedLogouts=new Map<string,LogoutRequest>();
function forgetLocalSession(pending=false):void{
  authMutationEpoch += 1;
  wakeRetryWaiters();
  const base = getAuthApiBase();
  lastVerifiedBase = null;
  markSignedOut(base,pending?'pending':'confirmed');
  clearStoredAuthToken();
  clearCookieRenewState(base);
  cacheAuthUser(null);
  currentState = { user: null, isLoading: false, isAuthenticated: false };
  notify();
}
export async function logout(): Promise<void> {
  const logoutBase = getAuthApiBase();
  const token=getStoredAuthToken(),knownUser=!!currentState.user,previousPending=logoutMarkers()[logoutBase]==='pending';
  const active=queueLogoutCapability(logoutBase,currentState.user?.id),capabilities=pendingLogoutCapabilities(logoutBase);
  if(!active&&(token||knownUser))unconfirmedLogouts.set(logoutBase,{base:logoutBase,headers:authHeaders()});
  const legacy=unconfirmedLogouts.get(logoutBase);
  const requests:LogoutRequest[]=[...capabilities.map(capability=>({base:logoutBase,headers:{'Content-Type':'application/json'},capability})),...(legacy?[legacy]:[])];
  if(!requests.length)requests.push({base:logoutBase,headers:authHeaders()});
  const hadTarget=knownUser||!!token||previousPending||currentState.logoutUnconfirmed===true||capabilities.length>0||!!legacy;
  forgetLocalSession(true);
  const epoch=authMutationEpoch;
  // Invalidate immediately; a slow logout acknowledgement must never clear a
  // token or user that a newer login has already installed.
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15_000);
  try{
    let failed=false;
    for(const request of requests)try{
      const send=(credentials:RequestCredentials)=>fetch(`${request.base}/auth/logout`, { method: 'POST', credentials,headers:request.headers,signal:controller.signal,...(request.capability?{body:JSON.stringify({logoutTicket:request.capability.ticket})}:{}) });
      const response=await send('include').catch(failure=>{if(failure instanceof TypeError&&!controller.signal.aborted&&(request.capability||request.headers.Authorization))return send('omit');throw failure;});
      if(!response.ok)throw Error('unconfirmed');
      if(hadTarget){const receipt=await readJsonResponse(response,controller.signal);if(receipt.revokedSession!==true)throw Error('unconfirmed');}
      if(request.capability)confirmLogoutCapability(logoutBase,request.capability);
      else if(unconfirmedLogouts.get(logoutBase)===request)unconfirmedLogouts.delete(logoutBase);
    }catch{failed=true;}
    if(failed||pendingLogoutCapabilities(logoutBase).length||unconfirmedLogouts.has(logoutBase))throw Error('unconfirmed');
    if(epoch===authMutationEpoch&&logoutBase===getAuthApiBase()&&!getStoredAuthToken()){markSignedOut(logoutBase,'confirmed');currentState={user:null,isLoading:false,isAuthenticated:false};notify();}
  }catch{
    if(epoch===authMutationEpoch&&logoutBase===getAuthApiBase()&&!getStoredAuthToken()){currentState={user:null,isLoading:false,isAuthenticated:false,logoutUnconfirmed:true};notify();}
    throw new Error('服务器退出未确认，请重试。');
  }
  finally{clearTimeout(timeout);}
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const epoch = authMutationEpoch;
  const base = getAuthApiBase();
  const initialToken = getStoredAuthToken();
  const handle = await fetchAuth('/auth/change-password', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    body: JSON.stringify({ currentPassword, newPassword }),
  }, { fallbackToOmitCredentials: true });
  const { res } = handle;
  let data: any;
  try {
    data = await readJsonResponse(res, handle.signal);
  } finally {
    handle.cleanup();
  }
  if (!res.ok) {
    dispatchSession401Recheck(res.status, data.error);
    const err: any = new Error(data.message || `密码修改失败（HTTP ${res.status}），请稍后重试`);
    err.status = res.status;
    err.code = data.error;
    throw err;
  }
  // 服务器改密后让其他设备的旧会话失效，并为当前设备换发新令牌：沿用原来的存放位置（“保持登录”与否不变）。
  // 若请求期间已发生登录/退出或切换了数据中心，不得用旧响应覆盖新会话凭据。
  const sameContext = epoch === authMutationEpoch && base === getAuthApiBase() && initialToken === getStoredAuthToken();
  if (sameContext && data.reloginRequired === true) {
    forgetLocalSession(false);
    return;
  }
  if (typeof data.token === 'string' && data.token && sameContext) {
    authMutationEpoch += 1;
    wakeRetryWaiters();
    storeAuthToken(data.token, tokenIsRemembered());
    if (currentState.user) storeLogoutCapability(base, data.logoutTicket, currentState.user.id);
  }
}

export async function changeEmail(currentPassword: string, newEmail: string, code: string): Promise<string> {
  const epoch = authMutationEpoch;
  const base = getAuthApiBase();
  const initialToken = getStoredAuthToken();
  const handle = await fetchAuth('/auth/change-email', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    body: JSON.stringify({ currentPassword, newEmail, code }),
  }, { fallbackToOmitCredentials: true });
  const { res } = handle;
  let data: any;
  try {
    data = await readJsonResponse(res, handle.signal);
  } finally {
    handle.cleanup();
  }
  if (!res.ok) {
    dispatchSession401Recheck(res.status, data.error);
    const err: any = new Error(data.message || `换绑邮箱失败（HTTP ${res.status}），请稍后重试`);
    err.status = res.status;
    err.code = data.error;
    throw err;
  }
  const updatedEmail = String(data.email || newEmail);
  const sameContext = epoch === authMutationEpoch && base === getAuthApiBase() && initialToken === getStoredAuthToken();
  if (sameContext && data.reloginRequired === true) {
    forgetLocalSession(false);
    return updatedEmail;
  }
  if (sameContext) {
    if (typeof data.token === 'string' && data.token) {
      authMutationEpoch += 1;
      wakeRetryWaiters();
      storeAuthToken(data.token, tokenIsRemembered());
      if (currentState.user) storeLogoutCapability(base, data.logoutTicket, currentState.user.id);
    }
    if (currentState.user && currentState.user.email !== updatedEmail) {
      const nextUser = { ...currentState.user, email: updatedEmail };
      currentState = { ...currentState, user: nextUser };
      cacheAuthUser(nextUser);
      notify();
    }
  }
  return updatedEmail;
}

function tokenIsRemembered(): boolean {
  try { return !!localStorage.getItem(AUTH_TOKEN_KEY); } catch { return false; }
}
function tokenClaims(token: string): { iat?: number; exp?: number; remember?: boolean } | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + (4 - (base64.length % 4)) % 4, '=');
    const binary = atob(padded);
    const decoded = typeof TextDecoder === 'function'
      ? new TextDecoder().decode(Uint8Array.from(binary, ch => ch.charCodeAt(0)))
      : binary;
    const value = JSON.parse(decoded);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
let renewal: Promise<boolean> | null = null;
/**
 * 使用中滑动续期：
 * - 本地持有 JWT 时：令牌已用过约一天（或会话令牌用过一半）时向服务端换发；
 * - 纯 HttpOnly Cookie 会话（无本地 token）时：按周期（默认 6 小时，失败冷却 5 分钟）调用 /auth/refresh 续签 Cookie；
 * 最多同时执行一个请求。服务端重新核验账号状态与凭据代次，被拒（401）时按会话失效处理并清理本地状态。
 * 换发只替换同一会话的令牌，不改变当前账号与权限，因此页面状态保持不变。
 */
export function renewSessionIfDue(): Promise<boolean> {
  if (renewal) return renewal;
  if (!currentState.isAuthenticated) return Promise.resolve(false);
  const token = getStoredAuthToken();
  const epoch = authMutationEpoch, base = getAuthApiBase();
  // 同一失效凭据正在执行 401 复核 checkAuth() 时，不再重复发起 /auth/refresh 或第 2 次 /auth/me；
  // 仅当 epoch / base / token 任一变化（如重新登录或切换环境）才立即放行。
  if (
    pending401Check &&
    pending401Check.epoch === epoch &&
    pending401Check.base === base &&
    pending401Check.token === token
  ) {
    return Promise.resolve(false);
  }
  const startPending401Check = (): Promise<AuthState> => {
    const p = checkAuth();
    pending401Check = { epoch, base, token, promise: p };
    p.finally(() => {
      if (pending401Check?.promise === p) pending401Check = null;
    });
    return p;
  };
  if (token) {
    const claims = tokenClaims(token);
    if (!claims || typeof claims.iat !== 'number' || typeof claims.exp !== 'number') return Promise.resolve(false);
    const now = Date.now() / 1000, lifetime = claims.exp - claims.iat;
    if (now - claims.iat < Math.min(24 * 3600, lifetime / 2)) return Promise.resolve(false);
    const remember = tokenIsRemembered();
    let shouldCheckAuth = false;
    let checkPromise: Promise<AuthState> | null = null;
    let current: Promise<boolean> | null = null;
    const run = (async () => {
      let handle: AuthFetchHandle | null = null;
      try {
        handle = await fetchAuth('/auth/refresh', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, credentials: 'include' }, { fallbackToOmitCredentials: true });
        const { res } = handle;
        if (epoch !== authMutationEpoch || base !== getAuthApiBase() || token !== getStoredAuthToken()) return false;
        const data = await readJsonResponse(res, handle.signal).catch(() => ({}));
        if (epoch !== authMutationEpoch || base !== getAuthApiBase() || token !== getStoredAuthToken()) return false;
        if (res.ok && typeof data.token === 'string' && data.token) {
          storeAuthToken(data.token, remember);
          clearCookieRenewAttempt(base);
          recordCookieRenewedAt(base, Date.now(), currentState.user?.id);
          if (currentState.user) storeLogoutCapability(base, data.logoutTicket, currentState.user.id);
          return true;
        }
        if (res.status === 401) shouldCheckAuth = true;
        return false;
      } catch { return false; }
      finally {
        handle?.cleanup();
        // 先登记同凭据 pending401Check 并同步启动 checkAuth()，再释放单飞锁，避免并发风暴与微任务空窗。
        if (shouldCheckAuth && epoch === authMutationEpoch && base === getAuthApiBase() && token === getStoredAuthToken()) {
          checkPromise = startPending401Check();
        }
        if (renewal === current) renewal = null;
      }
    })();
    current = run.then(async result => {
      if (checkPromise) await checkPromise;
      return result;
    });
    renewal = current;
    return current;
  }

  // 纯 HttpOnly Cookie 会话：无本地 token 时仍须定期滑动续签；
  // 区分短在途租约（30s，防单 tab 崩溃锁死全站）与服务端失败冷却（5 分钟），并防御时钟回拨。
  const nowMs = Date.now();
  const renewedBefore = readCookieRenewRecord(base);
  if (renewedBefore.at > 0 && nowMs >= renewedBefore.at && nowMs - renewedBefore.at < COOKIE_RENEW_INTERVAL_MS) {
    return Promise.resolve(false);
  }
  const lastAttempt = readCookieRenewAttempt(base);
  const attemptCooldown = lastAttempt.kind === 'failure' ? COOKIE_RENEW_RETRY_COOLDOWN_MS : COOKIE_RENEW_IN_FLIGHT_LEASE_MS;
  if (lastAttempt.at > 0 && nowMs >= lastAttempt.at && nowMs - lastAttempt.at < attemptCooldown) {
    return Promise.resolve(false);
  }
  recordCookieRenewAttempt(base, nowMs, 'lease');
  let shouldCheckAuth = false;
  let checkPromise: Promise<AuthState> | null = null;
  let current: Promise<boolean> | null = null;
  const run = (async () => {
    let handle: AuthFetchHandle | null = null;
    try {
      handle = await fetchAuth('/auth/refresh', { method: 'POST', credentials: 'include' }, { fallbackToOmitCredentials: false });
      const { res } = handle;
      if (epoch !== authMutationEpoch || base !== getAuthApiBase() || getStoredAuthToken() !== '') return false;
      const data = await readJsonResponse(res, handle.signal).catch(() => ({}));
      if (epoch !== authMutationEpoch || base !== getAuthApiBase() || getStoredAuthToken() !== '') return false;
      if (res.ok) {
        clearCookieRenewAttempt(base);
        recordCookieRenewedAt(base, Date.now(), currentState.user?.id);
        if (currentState.user) storeLogoutCapability(base, data.logoutTicket, currentState.user.id);
        return true;
      }
      const responseNow = Date.now();
      recordCookieRenewAttempt(base, responseNow, 'failure');
      if (res.status === 401) {
        // 跨 tab 二次核对：仅当同账号在并发窗口内完成续签才视为轮换竞争并跳过 checkAuth()。
        const renewedAfter = readCookieRenewRecord(base);
        const currentUserId = currentState.user?.id;
        if (
          renewedAfter.userId &&
          currentUserId &&
          renewedAfter.userId === currentUserId &&
          renewedAfter.at > renewedBefore.at &&
          renewedAfter.at >= responseNow - COOKIE_RENEW_CONCURRENT_WINDOW_MS
        ) {
          return false;
        }
        shouldCheckAuth = true;
      }
      return false;
    } catch {
      return false;
    } finally {
      handle?.cleanup();
      if (shouldCheckAuth && epoch === authMutationEpoch && base === getAuthApiBase() && getStoredAuthToken() === '') {
        checkPromise = startPending401Check();
      }
      if (renewal === current) renewal = null;
    }
  })();
  current = run.then(async result => {
    if (checkPromise) await checkPromise;
    return result;
  });
  renewal = current;
  return current;
}

/** 退出所有设备：服务器使此前签发的全部令牌失效（含当前会话），随后需重新登录。 */
export async function logoutAllSessions(): Promise<void> {
  const epoch=authMutationEpoch,token=getStoredAuthToken(),base=getAuthApiBase(),userId=currentState.user?.id;
  const handle = await fetchAuth('/auth/logout-all', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    body: '{}',
  }, { fallbackToOmitCredentials: true });
  const { res } = handle;
  let data: any;
  try {
    data = await readJsonResponse(res, handle.signal);
  } finally {
    handle.cleanup();
  }
  if (!res.ok) {
    dispatchSession401Recheck(res.status, data.error);
    const err: any = new Error(data.message || `未能退出所有设备（HTTP ${res.status}），请稍后重试`);
    err.status = res.status;
    err.code = data.error;
    throw err;
  }
  // The server already revoked every old credential and cleared its cookie.
  // A later login owns its own state; never clear it from this older acknowledgement.
  if(epoch===authMutationEpoch&&token===getStoredAuthToken()&&base===getAuthApiBase()){
    authMutationEpoch += 1;
    wakeRetryWaiters();
    if(userId)confirmUserLogoutCapabilities(base,userId);
    unconfirmedLogouts.delete(base);forgetLocalSession(pendingLogoutCapabilities(base).length>0);
    if(pendingLogoutCapabilities(base).length){currentState={user:null,isLoading:false,isAuthenticated:false,logoutUnconfirmed:true};notify();}
  }
}

export async function updateMyProfile(input: { avatarUrl?: string | null; displayName?: string }): Promise<AuthUser> {
  const epoch = authMutationEpoch; const token = getStoredAuthToken(); const base = getAuthApiBase();
  const refresh = authRefreshSequence;
  const handle = await fetchAuth('/auth/me', {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    body: JSON.stringify(input),
  }, { fallbackToOmitCredentials: true });
  const { res } = handle;
  let data: any;
  try {
    data = await readJsonResponse(res, handle.signal);
  } finally {
    handle.cleanup();
  }
  if (epoch !== authMutationEpoch || refresh !== authRefreshSequence || token !== getStoredAuthToken() || base !== getAuthApiBase()) {
    throw new Error('个人资料更新属于先前的登录状态，请重新读取当前资料');
  }
  if (!res.ok) {
    dispatchSession401Recheck(res.status, data.error);
    const err: any = new Error(data.message || `资料更新失败（HTTP ${res.status}），请稍后重试`);
    err.status = res.status;
    err.code = data.error;
    throw err;
  }
  const user = normalizeAuthUser(data.user);
  currentState = { user, isLoading: false, isAuthenticated: true };
  cacheAuthUser(user);
  notify();
  return user as AuthUser;
}

export function hasRole(...roles: AgentRole[]): boolean {
  if (!currentState.user) return false;
  return currentState.user.roles.some(r => roles.includes(r));
}

export function hasPermission(...permissions: string[]): boolean {
  const user = currentState.isAuthenticated ? currentState.user : null;
  if (!user || !Array.isArray(user.permissions)) return false;
  const allows = (grants: readonly string[], scope: string) => grants.includes('*') || grants.includes(scope);
  return permissions.some(scope => allows(user.permissions, scope)
    && (user.permissionCeiling === undefined || (Array.isArray(user.permissionCeiling) && allows(user.permissionCeiling, scope))));
}

export function canAccessView(view: View): boolean {
  if (!currentState.isAuthenticated || !currentState.user) return false;
  if (isAuthenticatedPublicView(view)) return true;
  if (isDevOnlyView(view)) return import.meta.env.DEV;
  const requiredPermission = getViewPermission(view);
  if (!requiredPermission) return false;
  return hasPermission(requiredPermission);
}

/** Business eligibility is server-projected; account permissions still decide actions. */
export function canUseBusinessFamily(family: 'fabric' | 'garment', purpose: 'business' | 'qc' = 'business'): boolean {
  const user = getAuthState().user;
  return !!user && (user.globalBusinessScope === true || !!user.businessAttributes?.includes(`${family}_${purpose}`));
}
