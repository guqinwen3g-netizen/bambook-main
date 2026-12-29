import { uiText, ui } from '../../../../services/interfaceLanguage';
import React from 'react';
import {
  canAccessView as authCanAccessView, checkAuth, getAuthApiBase, getAuthState,
  hasPermission as authHasPermission, hasRole as authHasRole,
  login as authLogin, logout as authLogout, mapAuthErrorMessage, renewSessionIfDue, subscribe,
  type AgentRole, type AuthState, type AuthUser,
} from '../../../../services/authService';
import type { View } from '../../../../types';
import { getViewPermissionDefinition } from '../../../../lib/modulePermissions';
import { publicEntryForHost } from '../../../../server/src/shared/bambookPublicOrigins';
import { clearComposeIntent } from './composeIntent';

export type MistSessionStatus = 'loading' | 'authenticated' | 'anonymous';
export type MistLoginOptions = { remember?: boolean; companyId?: string; entry?: 'company' | 'platform' };
export interface MistSession {
  status: MistSessionStatus;
  user: AuthUser | null;
  /** Opaque invalidation key. Never contains tokens, endpoints or user data. */
  sessionKey: string;
  error: string;
  logoutUnconfirmed?:boolean;
  refreshing: boolean;
  signingIn: boolean;
  signingOut: boolean;
  login: (identifier: string, password: string, options?: MistLoginOptions) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  clearError: () => void;
  canAccessView: (view: View) => boolean;
  hasPermission: (...permissions: string[]) => boolean;
  hasRole: (...roles: AgentRole[]) => boolean;
  /** Present only for the explicit server-provided local workspace mode. */
  localMode?: boolean;
  /** Discovery failed before the server could confirm a local or company session. No identity is authorized. */
  connectionModeUnverified?: boolean;
  localProfiles?: Array<{id:string;name:string;title?:string}>;
  selectLocalProfile?: (profileId:string) => Promise<void>;
}
const SessionContext = React.createContext<MistSession | null>(null);
const AUTH_TOKEN_KEY = 'bambook_auth_token';
// The user cache is a startup/display aid, never an authentication signal.
// Treating its writes/removals as credential changes makes signed-in and guest
// tabs revalidate each other indefinitely and retires an in-progress login.
const AUTH_SIGNED_OUT_KEY='bambook_auth_signed_out';
const SESSION_STORAGE_KEYS = new Set([AUTH_TOKEN_KEY,AUTH_SIGNED_OUT_KEY, 'panda_system_config', 'cloudEndpoint']);
/** 使用中续期的检查间隔；只有令牌已用过约一天时才真正请求换发。 */
const RENEW_CHECK_MS = 10 * 60 * 1000;

/** 声明新探测协议：远端服务据此回答 200 {mode:'remote'}；未声明时服务端保持旧的 404（旧版页面会把 200 当本地会话）。 */
const SESSION_PROBE_HEADER='X-Mist-Session-Probe';
/** 非公开域探测 /api/mist/session 遇网络抖动或 502/503/504 时的短退避重试（2 次重试覆盖瞬断与滚动重启）。 */
const TRANSIENT_DISCOVERY_STATUSES = new Set([502, 503, 504]);
const PRODUCTION_DISCOVERY_RETRY_DELAYS_MS = [350, 900] as const;
const TEST_DISCOVERY_RETRY_DELAYS_MS = [5, 10] as const;
function discoveryRetryDelaysMs(): readonly number[] {
  return import.meta.env.MODE === 'test' ? TEST_DISCOVERY_RETRY_DELAYS_MS : PRODUCTION_DISCOVERY_RETRY_DELAYS_MS;
}
function isPublicCloudOrigin(): boolean {
  return typeof location !== 'undefined' && publicEntryForHost(location.host) !== null;
}
function waitWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
function clearSessionToken(): void {
  try { sessionStorage.removeItem(AUTH_TOKEN_KEY); } catch { /* storage unavailable: nothing persisted to clean */ }
}
function readStoredToken(): string {
  try { return localStorage.getItem(AUTH_TOKEN_KEY) || sessionStorage.getItem(AUTH_TOKEN_KEY) || ''; }
  catch { return ''; }
}
function tokenClaimsOf(token: string | null | undefined): Record<string, unknown> | null {
  if (typeof token !== 'string' || !token) return null;
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + (4 - (base64.length % 4)) % 4, '=');
    const claims = JSON.parse(atob(padded));
    return claims && typeof claims === 'object' && !Array.isArray(claims) ? claims as Record<string, unknown> : null;
  } catch { return null; }
}
/** 解析 JWT 的 sessionId 与 userId 为稳定会话标识（`session:<sid>:<uid>`）；解析失败返回空串。 */
export function sessionIdentityOfToken(token: string | null | undefined): string {
  const claims = tokenClaimsOf(token);
  if (claims && typeof claims.sessionId === 'string' && claims.sessionId && typeof claims.userId === 'string' && claims.userId) {
    return 'session:' + claims.sessionId + ':' + claims.userId;
  }
  return '';
}
function tokenScopeOf(claims: Record<string, unknown>): string {
  const companyId = typeof claims.companyId === 'string' ? claims.companyId : '';
  const platformOnly = claims.platformOnly === true;
  const platformCompanyId = claims.platformCompany && typeof claims.platformCompany === 'object'
    && typeof (claims.platformCompany as { companyId?: unknown }).companyId === 'string'
    ? (claims.platformCompany as { companyId: string }).companyId
    : '';
  return JSON.stringify([companyId, platformOnly, platformCompanyId]);
}
function sameTokenCompanyContext(oldToken: string | null, newToken: string | null, user: AuthUser | null): boolean {
  const oldClaims = tokenClaimsOf(oldToken);
  const newClaims = tokenClaimsOf(newToken);
  if (!oldClaims || !newClaims || !user) return false;
  if (newClaims.userId !== user.id) return false;
  if (tokenScopeOf(oldClaims) !== tokenScopeOf(newClaims)) return false;
  if (typeof newClaims.companyId === 'string' && newClaims.companyId && user.companyId && newClaims.companyId !== user.companyId) return false;
  const newPlatformCompanyId = newClaims.platformCompany && typeof newClaims.platformCompany === 'object'
    && typeof (newClaims.platformCompany as { companyId?: unknown }).companyId === 'string'
    ? (newClaims.platformCompany as { companyId: string }).companyId
    : '';
  if (newPlatformCompanyId && user.platformCompany?.companyId && newPlatformCompanyId !== user.platformCompany.companyId) return false;
  return true;
}
/** 同一登录会话的标识（服务端 sessionId；旧令牌退回令牌本身）。续期换发令牌不算换了身份。 */
function storedSession() {
  const token = readStoredToken();
  return sessionIdentityOfToken(token) || token;
}
/** Used only inside this adapter. The public session key is a local revision. */
function identityOf(state: AuthState) {
  const user = state.isAuthenticated ? state.user : null;
  return JSON.stringify([
    getAuthApiBase(), storedSession(), state.isAuthenticated, user?.id, user?.companyId ?? null, user?.platformCompany?.companyId ?? null, user?.platformRole,
    [...(user?.roles ?? [])].sort(), [...(user?.roleIds ?? [])].sort(),
    [...(user?.permissions ?? [])].sort(), user?.permissionCeiling === undefined ? null : [...user.permissionCeiling].sort(),
    [...(user?.departmentIds ?? [])].sort(), user?.globalBusinessScope, [...(user?.businessAttributes ?? [])].sort(),
  ]);
}

function isSignedOutMarker(raw: string | null): boolean {
  if (!raw) return false;
  if (raw === 'pending' || raw === 'confirmed') return true;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const base = getAuthApiBase();
    if (Object.prototype.hasOwnProperty.call(parsed, base)) {
      const state = (parsed as Record<string, unknown>)[base];
      return state === 'pending' || state === 'confirmed';
    }
    return Object.values(parsed as Record<string, unknown>).some(state => state === 'pending' || state === 'confirmed');
  } catch {
    return false;
  }
}

/** Reuses the production auth service. No demo identity or automatic dev login. */
function ProductionMistSessionProvider({ children }: { children: React.ReactNode }) {
  const instanceId = React.useId();
  const [auth, setAuth] = React.useState(getAuthState);
  const [initializing, setInitializing] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(true);
  const [signingIn, setSigningIn] = React.useState(false);
  const [signingOut, setSigningOut] = React.useState(false);
  const [error, setError] = React.useState('');
  const [revision, setRevision] = React.useState(0);
  const [contextUnverified, setContextUnverified] = React.useState(false);
  const verificationBaseline = React.useRef<AuthUser | null | undefined>(undefined);
  const mounted = React.useRef(false);
  const identity = React.useRef(identityOf(auth));
  const activeSessionId = React.useRef(auth.isAuthenticated ? sessionIdentityOfToken(readStoredToken()) : '');
  const refreshSequence = React.useRef(0);
  const commandSequence = React.useRef(0);
  const publicStatus = React.useRef<MistSessionStatus>('loading');
  const wasAuthenticated = React.useRef(false);
  const scopeKeyOf = (state: AuthState): string | null => {
    if (!state.isAuthenticated || !state.user || typeof state.user.id !== 'string' || !state.user.id.trim()) return null;
    return JSON.stringify([state.user.id, state.user.companyId ?? null, state.user.platformCompany?.companyId ?? null]);
  };
  const lastAuthenticatedScope = React.useRef<string | null>(scopeKeyOf(auth));

  const publish = React.useCallback((next: AuthState) => {
    if (!mounted.current) return;
    // checkAuth keeps the exact cached user object on offline fallback and
    // normalizes a new object on a verified /me response. After credentials or
    // endpoint changes, an old cached identity cannot authorize the new context.
    if (verificationBaseline.current !== undefined && (!next.isAuthenticated || next.user !== verificationBaseline.current)) {
      verificationBaseline.current = undefined; setContextUnverified(false);
    }
    // 在 setAuth(next) 之前同步完成跨账号/切换公司/进出平台管理上下文/退出清理，确保新上下文子树挂载与子组件 useEffect 运行前不会误留旧公司草稿、签章缓存或跨模块导航态。
    const nextScope = scopeKeyOf(next);
    if (nextScope) {
      if (lastAuthenticatedScope.current && lastAuthenticatedScope.current !== nextScope) {
        dropStoredSignatures();
        clearSessionAssistantDrafts();
      }
      lastAuthenticatedScope.current = nextScope;
    } else if (!next.isLoading && lastAuthenticatedScope.current) {
      lastAuthenticatedScope.current = null;
      dropStoredSignatures();
      clearSessionAssistantDrafts();
    }
    const nextIdentity = identityOf(next);
    activeSessionId.current = next.isAuthenticated ? sessionIdentityOfToken(readStoredToken()) : '';
    if (identity.current !== nextIdentity) { identity.current = nextIdentity; setRevision(value => value + 1); }
    setAuth(next);
  }, []);
  const revalidate = React.useCallback(async (block: boolean) => {
    const sequence = ++refreshSequence.current;
    if (block) setInitializing(true);
    setRefreshing(true);
    try {
      const next = await checkAuth();
      if (mounted.current && sequence === refreshSequence.current) {
        publish(next);
        if (verificationBaseline.current !== undefined) {
          setError('登录凭据或服务地址已变化，请重新登录以核验当前账号');
        } else {
          setError('');
          if (next.isAuthenticated && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) {
            void renewSessionIfDue();
          }
        }
      }
    } catch (failure) {
      if (mounted.current && sequence === refreshSequence.current) {
        publish(getAuthState());
        setError(mapAuthErrorMessage(failure, '暂时无法核验登录状态，请重试'));
      }
    } finally {
      if (mounted.current && sequence === refreshSequence.current) { setInitializing(false); setRefreshing(false); }
    }
  }, [publish]);

  React.useEffect(() => {
    mounted.current = true;
    const unsubscribe = subscribe(publish);
    void revalidate(true);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && !SESSION_STORAGE_KEYS.has(event.key)) return;
      if (event.key === null) {
        clearSessionToken();
      }
      if (event.key === AUTH_SIGNED_OUT_KEY) {
        if (isSignedOutMarker(event.newValue)) {
          clearSessionToken();
          dropStoredSignatures();
          clearSessionAssistantDrafts();
          setRevision(value => value + 1);
          commandSequence.current += 1; setSigningIn(false); setSigningOut(false);
          verificationBaseline.current = getAuthState().user;
          setContextUnverified(true);
          setError('');
          void revalidate(true);
        } else {
          if (verificationBaseline.current !== undefined) {
            void revalidate(true);
          } else {
            void revalidate(false);
          }
        }
        return;
      }
      if (event.key === AUTH_TOKEN_KEY) {
        const oldSession = sessionIdentityOfToken(event.oldValue);
        const newSession = sessionIdentityOfToken(event.newValue);
        const currentAuth = getAuthState();
        if (
          oldSession && newSession && oldSession === newSession
          && activeSessionId.current === newSession
          && publicStatus.current === 'authenticated'
          && currentAuth.isAuthenticated && currentAuth.user
          && verificationBaseline.current === undefined
          && sameTokenCompanyContext(event.oldValue, event.newValue, currentAuth.user)
          && identity.current === identityOf(currentAuth)
        ) {
          return;
        }
        // 非同会话续期（含退出置空与他页 remember=true 直接覆盖为新令牌）：清掉本页残留的旧 sessionStorage 令牌。
        clearSessionToken();
      }
      // Even A→B→A storage events retire the previous page's requests.
      setRevision(value => value + 1);
      commandSequence.current += 1; setSigningIn(false); setSigningOut(false);
      verificationBaseline.current = getAuthState().user; setContextUnverified(true);
      setError('');
      void revalidate(true);
    };
    const onFocus = () => {
      const changed = identity.current !== identityOf(getAuthState());
      if (changed) {
        setRevision(value => value + 1);
        verificationBaseline.current = getAuthState().user; setContextUnverified(true);
      }
      void revalidate(changed);
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', onFocus);
    // 使用中续期：页面打开期间定时检查，回到页面或从休眠/后台切回可见时也检查；页面关闭后不续期，空闲会话按原有效期到期。
    const renew = () => {
      if (verificationBaseline.current !== undefined) return;
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        void renewSessionIfDue();
      }
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') renew();
    };
    const onAuthRecheck = () => {
      if (mounted.current && publicStatus.current === 'authenticated') void revalidate(false);
    };
    const timer = window.setInterval(renew, RENEW_CHECK_MS);
    window.addEventListener('focus', renew);
    window.addEventListener('bambook:mist:auth-recheck', onAuthRecheck);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      mounted.current = false;
      refreshSequence.current += 1;
      commandSequence.current += 1;
      unsubscribe();
      window.clearInterval(timer);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('focus', renew);
      window.removeEventListener('bambook:mist:auth-recheck', onAuthRecheck);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [publish, revalidate]);

  const login = React.useCallback(async (identifier: string, password: string, options: MistLoginOptions = {}) => {
    if (!mounted.current) throw new Error('会话页面已关闭，请在当前页面操作');
    if (publicStatus.current === 'loading') throw new Error('正在核验登录状态，请稍后重试');
    const sequence = ++commandSequence.current;
    setError(''); setSigningIn(true); setSigningOut(false);
    try {
      // 保持登录：服务端签发 30 天令牌与持久 Cookie；不勾选：会话 Cookie，令牌只存本次浏览器会话。
      const user = await authLogin(identifier.trim(), password, options.companyId, options.entry ?? 'company', options.remember !== false);
      if (!user || typeof user.id !== 'string' || !user.id.trim()) throw new Error('登录响应未包含有效账号，请重新登录');
      if (!mounted.current || sequence !== commandSequence.current) throw new Error('登录操作已被新的会话操作替代');
      refreshSequence.current += 1; setInitializing(false); setRefreshing(false);
      verificationBaseline.current = undefined; setContextUnverified(false);
      publish(getAuthState());
      return user;
    } catch (failure) {
      if (mounted.current && sequence === commandSequence.current && (failure as { code?: unknown })?.code !== 'MFA_REQUIRED') setError(mapAuthErrorMessage(failure, '登录失败，请稍后重试'));
      throw failure;
    } finally {
      if (mounted.current && sequence === commandSequence.current) setSigningIn(false);
    }
  }, [publish]);
  const logout = React.useCallback(async () => {
    if (!mounted.current) throw new Error('会话页面已关闭，请在当前页面操作');
    const sequence = ++commandSequence.current;
    setError(''); setSigningOut(true); setSigningIn(false);
    refreshSequence.current += 1; setInitializing(false); setRefreshing(false);
    try { await authLogout(); }
    catch (failure) {
      if (mounted.current && sequence === commandSequence.current) setError(mapAuthErrorMessage(failure, '退出登录失败，请重试'));
      throw failure;
    } finally {
      dropStoredSignatures();
      clearSessionAssistantDrafts();
      if (mounted.current && sequence === commandSequence.current) { publish(getAuthState()); setSigningOut(false); }
    }
  }, [publish]);
  const refresh = React.useCallback(() => mounted.current ? revalidate(false) : Promise.resolve(), [revalidate]);
  const clearError = React.useCallback(() => setError(''), []);
  const status: MistSessionStatus = initializing || auth.isLoading ? 'loading' : !contextUnverified && auth.isAuthenticated && auth.user && typeof auth.user.id === 'string' && !!auth.user.id.trim() ? 'authenticated' : 'anonymous';
  publicStatus.current = status;
  React.useEffect(() => {
    if (status === 'authenticated') {
      wasAuthenticated.current = true;
    } else if (status === 'anonymous' && wasAuthenticated.current) {
      wasAuthenticated.current = false;
      if (lastAuthenticatedScope.current !== null) {
        lastAuthenticatedScope.current = null;
        dropStoredSignatures();
        clearSessionAssistantDrafts();
      }
    }
  }, [status]);
  const canAccessView = React.useCallback((view: View) => publicStatus.current === 'authenticated' && authCanAccessView(view), []);
  const hasPermission = React.useCallback((...permissions: string[]) => publicStatus.current === 'authenticated' && authHasPermission(...permissions), []);
  const hasRole = React.useCallback((...roles: AgentRole[]) => publicStatus.current === 'authenticated' && authHasRole(...roles), []);
  const value: MistSession = { status, user: status === 'authenticated' ? auth.user : null, sessionKey: `${instanceId}:${revision}`, error:error||(auth.logoutUnconfirmed?'服务器退出未确认，请重试。':''),logoutUnconfirmed:auth.logoutUnconfirmed===true, refreshing, signingIn, signingOut, login, logout, refresh, clearError, canAccessView, hasPermission, hasRole };
  return <SessionContext.Provider value={value}>{uiText(children)}</SessionContext.Provider>;
}

type LocalEnvelope = {mode:'local';user:AuthUser;profiles:Array<{id:string;name:string}>};
function localEnvelope(value:unknown):LocalEnvelope {
 const data=value as LocalEnvelope;
 const strings=(input:unknown):input is string[]=>Array.isArray(input)&&input.every(item=>typeof item==='string'&&!!item.trim());
 if(!data||data.mode!=='local'||!data.user||typeof data.user.id!=='string'||!data.user.id.trim()
  ||typeof data.user.displayName!=='string'||!data.user.displayName.trim()||typeof data.user.email!=='string'
  ||!strings(data.user.permissions)||!strings(data.user.roles)||!Array.isArray(data.user.departmentIds)
  ||!data.user.departmentIds.every(id=>typeof id==='string')
  ||data.user.permissionCeiling!==undefined&&!strings(data.user.permissionCeiling)
  ||!Array.isArray(data.profiles)||!data.profiles.length||data.profiles.some(p=>!p||typeof p.id!=='string'||!p.id.trim()||typeof p.name!=='string'||!p.name.trim())
  ||new Set(data.profiles.map(p=>p.id)).size!==data.profiles.length||!data.profiles.some(p=>p.id===data.user.id))throw new Error('本地会话响应不完整，请重新连接公司');
 return data;
}
function localIdentity(data:LocalEnvelope){return JSON.stringify([data.user.id,data.user.displayName,data.user.email,[...data.user.permissions].sort(),data.user.permissionCeiling&&[...data.user.permissionCeiling].sort(),[...data.user.roles].sort(),data.user.departmentIds,[...data.profiles].sort((a,b)=>a.id.localeCompare(b.id))]);}

/** Local mode is enabled only by an explicit same-origin server response; `mode: 'remote'` (or a legacy 404) retains production auth. */
export function MistSessionProvider({children}:{children:React.ReactNode}) {
 const instanceId=React.useId();
 const [mode,setMode]=React.useState<'probing'|'local'|'remote'|'error'>(()=>isPublicCloudOrigin()?'remote':'probing');
 const [data,setData]=React.useState<LocalEnvelope|null>(null),[status,setStatus]=React.useState<MistSessionStatus>('loading');
 const [error,setError]=React.useState(''),[revision,setRevision]=React.useState(0),[switching,setSwitching]=React.useState(false),[refreshing,setRefreshing]=React.useState(true);
 const mounted=React.useRef(false),generation=React.useRef(0),controller=React.useRef<AbortController|null>(null),signature=React.useRef(''),switchLock=React.useRef(false);
 const modeRef=React.useRef(mode);modeRef.current=mode;
 const current=React.useRef(data);current.current=data;
 const load=React.useCallback(async(profileId?:string,discovery=false):Promise<AuthUser|undefined>=>{
  if(!mounted.current)throw new Error('会话页面已关闭，请在当前页面操作');
  if(switchLock.current)throw new Error('正在切换工作身份，请稍后重试');
  if(profileId!==undefined&&!current.current?.profiles.some(p=>p.id===profileId))throw new Error('请选择服务器提供的工作身份');
  const blocking=profileId!==undefined||!current.current||modeRef.current!=='local';
  switchLock.current=profileId!==undefined;setSwitching(profileId!==undefined);
  const sequence=++generation.current;controller.current?.abort();const requestController=new AbortController();controller.current=requestController;
  if(blocking){setStatus('loading');setRevision(v=>v+1);}setRefreshing(true);setError('');
  const retryDelays=discovery&&profileId===undefined?discoveryRetryDelaysMs():[];
  try{
   let response:Response|null=null;
   let body:any=null;
   let lastFailure:unknown=null;
   for(let attempt=0;attempt<=retryDelays.length;attempt++){
    const attemptController=new AbortController();
    const onOuterAbort=()=>attemptController.abort();
    requestController.signal.addEventListener('abort',onOuterAbort,{once:true});
    const attemptTimeout=window.setTimeout(()=>attemptController.abort(),8000);
    try{
     response=await fetch('/api/mist/session',{method:profileId===undefined?'GET':'POST',credentials:'include',cache:'no-store',signal:attemptController.signal,...(profileId===undefined?{headers:{[SESSION_PROBE_HEADER]:'2'}}:{headers:{'Content-Type':'application/json'},body:JSON.stringify({profileId})})});
     body=null;
     if(!(discovery&&response.status===404)){
      const abortErr=()=>{const err=new Error('公司连接超时，请重试');err.name='AbortError';return err;};
      if(attemptController.signal.aborted)throw abortErr();
      let onBodyAbort:(()=>void)|undefined;
      try{
       body=await Promise.race([
        response.json().catch(()=>null),
        new Promise<never>((_,reject)=>{
         onBodyAbort=()=>reject(abortErr());
         attemptController.signal.addEventListener('abort',onBodyAbort,{once:true});
        }),
       ]);
      }finally{
       if(onBodyAbort)attemptController.signal.removeEventListener('abort',onBodyAbort);
      }
     }
     lastFailure=null;
    }catch(failure){
     response=null;
     body=null;
     lastFailure=failure;
    }finally{
     window.clearTimeout(attemptTimeout);
     requestController.signal.removeEventListener('abort',onOuterAbort);
    }
    if(!mounted.current||sequence!==generation.current)throw new Error('会话操作已被新的请求替代');
    const transientNetwork=lastFailure!==null&&(lastFailure instanceof TypeError||(lastFailure as {name?:unknown})?.name==='AbortError');
    const transientStatus=response!==null&&TRANSIENT_DISCOVERY_STATUSES.has(response.status);
    if((!transientNetwork&&!transientStatus)||attempt>=retryDelays.length)break;
    await waitWithSignal(retryDelays[attempt],requestController.signal);
    if(!mounted.current||sequence!==generation.current)throw new Error('会话操作已被新的请求替代');
   }
   if(lastFailure!==null)throw lastFailure;
   if(!response)throw new Error('公司连接超时，请重试');
   if(discovery&&response.status===404){setMode('remote');setStatus('anonymous');return;}
   if(discovery&&response.ok&&body?.mode==='remote'){setMode('remote');setStatus('anonymous');return;}
   if(!response.ok)throw new Error(body?.error?.message||body?.message||'公司会话无法核验，请重新连接');
   const next=localEnvelope(body);
   if(profileId!==undefined&&next.user.id!==profileId)throw new Error('返回的工作身份与选择不一致，请重新核对');
   if(!mounted.current||sequence!==generation.current)throw new Error('会话操作已被新的请求替代');
   const nextSignature=localIdentity(next);if(signature.current!==nextSignature){signature.current=nextSignature;setRevision(v=>v+1);}
   current.current=next;setData(next);setMode('local');setStatus('authenticated');setError('');return next.user;
  }catch(failure){
   // A background re-check that cannot reach the server keeps the current identity;
   // only a server answer (or a blocking switch) can end the local session.
   const offline=failure instanceof TypeError||(failure as {name?:unknown})?.name==='AbortError';
   if(mounted.current&&sequence===generation.current&&!blocking&&offline&&current.current)setError(mapAuthErrorMessage(failure,'公司连接超时，请重试'));
   else if(mounted.current&&sequence===generation.current){current.current=null;setData(null);signature.current='';setRevision(v=>v+1);setMode(modeRef.current==='local'?'local':'error');setStatus('anonymous');setError(mapAuthErrorMessage(failure,'公司连接超时，请重试'));}
   throw failure;
  }finally{if(mounted.current&&sequence===generation.current){switchLock.current=false;setSwitching(false);setRefreshing(false);}}
 },[]);
 React.useEffect(()=>{
  mounted.current=true;
  if(modeRef.current==='remote'){return()=>{mounted.current=false;};}
  void load(undefined,true).catch(()=>undefined);
  const onRecoverable=()=>{
   if(switchLock.current)return;
   if(modeRef.current==='local')void load().catch(()=>undefined);
   else if(modeRef.current==='error')void load(undefined,true).catch(()=>undefined);
  };
  window.addEventListener('focus',onRecoverable);
  window.addEventListener('online',onRecoverable);
  return()=>{mounted.current=false;generation.current++;controller.current?.abort();switchLock.current=false;window.removeEventListener('focus',onRecoverable);window.removeEventListener('online',onRecoverable);};
 },[load]);
 const refresh=React.useCallback(async()=>{if(!mounted.current)return;await load(undefined,modeRef.current==='error').then(()=>undefined).catch(()=>undefined);},[load]);
 const login=React.useCallback(async()=>{const user=await load();if(!user)throw new Error('未收到本地工作身份');return user;},[load]);
 const selectLocalProfile=React.useCallback(async(id:string)=>{await load(id);},[load]);
 const permits=React.useCallback((...permissions:string[])=>{
  const user=status==='authenticated'?data?.user:null;if(!user)return false;
  const allows=(grants:readonly string[],scope:string)=>grants.includes('*')||grants.includes(scope);
  return permissions.some(scope=>allows(user.permissions,scope)&&(user.permissionCeiling===undefined||allows(user.permissionCeiling,scope)));
 },[data,status]);
 const hasRole=React.useCallback((...roles:AgentRole[])=>status==='authenticated'&&!!data?.user.roles.some(role=>roles.includes(role)),[data,status]);
 const canAccessView=React.useCallback((view:View)=>{
  if(status!=='authenticated')return false;const policy=getViewPermissionDefinition(view);if(!policy)return false;
  if(policy.policy==='public-authenticated')return true;if(policy.policy==='dev-only')return import.meta.env.DEV;
  if(policy.policy==='role')return !!policy.roles?.some(role=>data?.user.roles.includes(role as AgentRole));
  return !!policy.required&&permits(policy.required);
 },[data,status,permits]);
 if(mode==='remote')return <ProductionMistSessionProvider>{uiText(children)}</ProductionMistSessionProvider>;
 const value:MistSession={status,user:status==='authenticated'?data!.user:null,sessionKey:`${instanceId}:local:${revision}`,error,refreshing,signingIn:switching,signingOut:false,login,logout:refresh,refresh,clearError:()=>setError(''),canAccessView,hasPermission:permits,hasRole,localMode:mode==='local',connectionModeUnverified:mode==='error',localProfiles:data?.profiles||[],selectLocalProfile};
 return <SessionContext.Provider value={value}>{uiText(children)}</SessionContext.Provider>;
}

/** 可选会话：在没有会话上下文的嵌入 / 测试场景返回 null（仅用于展示与默认值，不用于权限判断）。 */
/** 退出登录后，本机待核对记录里不保留手写签字图像；记录本身保留以便核对原请求，重发时由本人重新签字。 */
export function dropStoredSignatures(storage: Storage = localStorage) {
  let len = 0;
  try { len = storage.length; } catch { return; }
  for (let i = len - 1; i >= 0; i--) {
    try {
      const key = storage.key(i);
      if (!key || !/^bambook\.mist\.(pending|review-pending):/.test(key)) continue;
      const raw = storage.getItem(key); if (!raw || !raw.includes('"signature"')) continue;
      const value = JSON.parse(raw);
      if (value && typeof value === 'object' && 'signature' in value) {
        delete value.signature;
        storage.setItem(key, JSON.stringify(value));
      }
    } catch { /* skip single corrupted entry so remaining signatures are still cleared */ }
  }
}
/** 退出登录后清理本标签页 sessionStorage 里的小竹对话草稿、未确认提交与自动规则草稿，以及 localStorage 里的小竹会话键，避免共享设备残留。 */
export function clearSessionAssistantDrafts(storage?: Storage) {
  clearComposeIntent();
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('bambook:mist:session-cleared'));
    }
  } catch { /* ignore listener/event failures during teardown */ }
  try {
    const target = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : undefined);
    if (target) {
      for (let i = target.length - 1; i >= 0; i--) {
        const key = target.key(i);
        if (!key || !/^(?:(?:mist\.assistant\.conversation|mist\.xiaozhu\.(?:submissions|rule-submission|conversation)|bambook:mist:quote-origin):|mist\.(?:dev\.compare|shipments\.filters|orders\.filters)\.|bambook_cross_module_nav$)/.test(key)) continue;
        target.removeItem(key);
      }
    }
  } catch { /* storage unavailable: nothing persisted to clean */ }
  if (!storage) {
    try {
      const local = typeof localStorage !== 'undefined' ? localStorage : undefined;
      if (local) {
        const keysToRemove: string[] = [];
        for (let i = 0; i < local.length; i++) {
          const key = local.key(i);
          if (key && key.startsWith('mist.xiaozhu.conversation:')) {
            keysToRemove.push(key);
          }
        }
        for (const key of keysToRemove) {
          local.removeItem(key);
        }
      }
    } catch { /* storage unavailable: nothing persisted to clean */ }
  }
}
import { requestMistAuthRecheck } from './authRecheck';
export { requestMistAuthRecheck };
export function useOptionalMistSession(): MistSession | null { return React.useContext(SessionContext); }
export function useMistSession(): MistSession {
  const session = React.useContext(SessionContext);
  if (!session) throw new Error('useMistSession must be used inside MistSessionProvider');
  return session;
}
