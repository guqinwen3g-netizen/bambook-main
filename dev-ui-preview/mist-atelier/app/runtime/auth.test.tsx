// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../../../services/authService';
import { View } from '../../../../types';
import { clearSessionAssistantDrafts, MistSessionProvider, sessionIdentityOfToken, useMistSession, type MistSession } from './auth';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const user = (id: string): auth.AuthUser => ({ id, displayName: id, email: `${id}@example.com`, roles: ['sales'], roleIds: ['sales-role'], permissions: ['orders:read'], permissionCeiling: ['orders:read'], departmentIds: ['team-a'], department: 'Team A' });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const jwtLike = (claims: Record<string, unknown>) => ['e30', btoa(JSON.stringify(claims)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'), 'sig'].join('.');
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
let actor: auth.AuthUser | null, root: Root | undefined, host: HTMLElement | undefined, session: MistSession;
let override: ((url: URL, init: RequestInit) => Promise<Response> | null) | undefined;
let requests: Array<{ path: string; method: string; body?: unknown }>;
async function waitFor(check: () => void) { let last: unknown; for (let i = 0; i < 60; i++) { try { check(); return; } catch (error) { last = error; await act(async () => { await new Promise(resolve => setTimeout(resolve, 1)); }); } } throw last; }
function Probe() { session = useMistSession(); return <div data-status={session.status}>{session.user?.id ?? 'guest'}</div>; }
async function mount() { host = document.createElement('div'); document.body.append(host); root = createRoot(host); await act(async () => root!.render(<MistSessionProvider><Probe /></MistSessionProvider>)); }
beforeEach(async () => {
  actor = null; override = undefined; requests = []; localStorage.clear(); sessionStorage.clear();
  localStorage.setItem('panda_system_config', JSON.stringify({ cloudEndpoint: 'https://mist-session.example/api' }));
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input), location.href); const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ path: url.pathname, method: init.method ?? 'GET', body });
    const special = override?.(url, init); if (special) return special;
    if(url.pathname==='/api/mist/session')return json({message:'Not found'},404);
    if (url.pathname.endsWith('/auth/logout')) return json({ ok: true,revokedSession:true });
    if (url.pathname.endsWith('/auth/login')) { actor = user(String(body.identifier)); return json({ user: actor, token: `token-${actor.id}` }); }
    if (url.pathname.endsWith('/auth/me')) return actor ? json({ user: actor }) : json({ message: '未登录' }, 401);
    throw new Error(`Unexpected test request: ${url.pathname}`);
  }));
  await auth.logout();localStorage.removeItem('bambook_auth_signed_out'); requests = [];
});
afterEach(() => { if (root) act(() => root!.unmount()); host?.remove(); root = undefined; host = undefined; vi.unstubAllGlobals(); });
describe('Mist session adapter with production auth service', () => {
  it('keeps an explicit confirmed logout anonymous instead of restoring a surviving cookie',async()=>{
    await auth.login('signed-out','password');await auth.logout();requests=[];await mount();await waitFor(()=>expect(session.status).toBe('anonymous'));expect(requests.map(r=>r.path)).toEqual(['/api/mist/session']);expect(session.user).toBeNull();
  });
  it('retains an unconfirmed logout and supports retry without passive cookie restoration',async()=>{
    await auth.login('signed-out','password');override=url=>url.pathname.endsWith('/auth/logout')?Promise.reject(new TypeError('offline')):null;await expect(auth.logout()).rejects.toThrow('服务器退出未确认');override=undefined;requests=[];await mount();await waitFor(()=>expect(session.status).toBe('anonymous'));expect(session.error).toContain('服务器退出未确认');expect(requests.some(r=>r.path.endsWith('/auth/me'))).toBe(false);await act(async()=>session.logout());expect(session.error).toBe('');expect(session.user).toBeNull();
  });
  it('retries an unverified discovery into company authentication only after a confirmed server response',async()=>{
    override=url=>url.pathname==='/api/mist/session'?Promise.resolve(json({message:'Service unavailable'},503)):null;
    await mount();await waitFor(()=>expect(session.status).toBe('anonymous'));
    expect(session.localMode).toBe(false);expect(session.connectionModeUnverified).toBe(true);expect(session.user).toBeNull();expect(requests.every(r=>r.path==='/api/mist/session'&&r.method==='GET')).toBe(true);
    override=undefined;await act(async()=>session.refresh());await waitFor(()=>expect(session.connectionModeUnverified).not.toBe(true));
    expect(session.localMode).not.toBe(true);expect(session.status).toBe('anonymous');expect(requests.some(r=>r.path==='/api/auth/me')).toBe(true);
    await act(async()=>session.login('reconnected-staff','password'));await waitFor(()=>expect(session.user?.id).toBe('reconnected-staff'));expect(session.localMode).not.toBe(true);
  });
  it('declares the session probe protocol so remote servers answer 200 only to new clients', async () => {
    const probes: Array<string | null> = [];
    override = (url, init) => { if (url.pathname !== '/api/mist/session') return null; probes.push(new Headers(init.headers).get('X-Mist-Session-Probe')); return Promise.resolve(json({ ok: true, mode: 'remote' })); };
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous'));
    expect(probes).toEqual(['2']); expect(session.localMode).not.toBe(true); expect(session.connectionModeUnverified).not.toBe(true);
  });
  it('treats an explicit remote-mode answer like the legacy 404 and continues with account sign-in', async () => {
    override = url => url.pathname === '/api/mist/session' ? Promise.resolve(json({ ok: true, mode: 'remote' })) : null;
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous'));
    expect(session.localMode).not.toBe(true); expect(session.connectionModeUnverified).not.toBe(true);
    expect(requests.map(r => r.path)).toEqual(['/api/mist/session', '/api/auth/me']);
    await act(async () => session.login('remote-staff', 'password')); expect(session.user?.id).toBe('remote-staff');
  });
  it('initializes only through real /me and never automatically logs into a development identity', async () => {
    const response = deferred<Response>(); override = url => url.pathname.endsWith('/auth/me') ? response.promise : null;
    await mount(); expect(session.status).toBe('loading'); expect(session.user).toBeNull(); expect(session.canAccessView(View.Orders)).toBe(false);
    expect(requests.map(request => request.path)).toEqual(['/api/mist/session','/api/auth/me']);
    await expect(session.login('cannot-bypass', 'password')).rejects.toThrow('正在核验');
    expect(requests.every(request => request.method === 'GET')).toBe(true);
    await act(async () => response.resolve(json({ message: '未登录' }, 401)));
    await waitFor(() => expect(session.status).toBe('anonymous'));
    expect(requests.every(request => request.method === 'GET')).toBe(true);
  });
  it('restores a validated session, respects the permission ceiling and exposes no token in its session key', async () => {
    await auth.login('cached-user', 'password'); actor = { ...user('cached-user'), permissions: ['*'], permissionCeiling: ['orders:read'] }; requests = [];
    await mount(); await waitFor(() => expect(session.status).toBe('authenticated'));
    expect(session.user?.id).toBe('cached-user'); expect(session.canAccessView(View.Orders)).toBe(true); expect(session.hasPermission('finance:write')).toBe(false); expect(session.hasRole('sales')).toBe(true);
    expect(session.sessionKey).not.toContain('token-cached-user'); expect(session.sessionKey).not.toContain('cached-user');
    expect(requests.map(request => request.path)).toEqual(['/api/mist/session','/api/auth/me']);
  });
  it('keeps the signed permission ceiling after a profile update', async () => {
    await auth.login('profile-user', 'password'); actor = { ...user('profile-user'), permissions: ['*'], permissionCeiling: ['orders:read'] };
    await mount(); await waitFor(() => expect(session.status).toBe('authenticated'));
    override = (url, init) => url.pathname.endsWith('/auth/me') && init.method === 'PATCH' ? Promise.resolve(json({ ok: true, user: { ...actor!, displayName: 'Renamed' } })) : null;
    await act(async () => { await auth.updateMyProfile({ displayName: 'Renamed' }); });
    expect(session.user?.displayName).toBe('Renamed'); expect(session.user?.permissionCeiling).toEqual(['orders:read']);
    expect(session.hasPermission('orders:read')).toBe(true); expect(session.hasPermission('finance:write')).toBe(false);
    expect(JSON.parse(localStorage.getItem('bambook_auth_user')!).permissionCeiling).toEqual(['orders:read']);
  });
  it('drops the exposed user and advances session identity on a server 401', async () => {
    await auth.login('first', 'password'); await mount(); await waitFor(() => expect(session.status).toBe('authenticated')); const key = session.sessionKey;
    actor = null; await act(async () => session.refresh());
    expect(session.status).toBe('anonymous'); expect(session.user).toBeNull(); expect(session.sessionKey).not.toBe(key); expect(session.hasPermission('orders:read')).toBe(false);
  });
  it('rejects a malformed successful login response without exposing an authenticated page', async () => {
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous'));
    override = url => url.pathname.endsWith('/auth/login') ? Promise.resolve(json({ token: 'malformed-token' })) : null;
    let failure: unknown; await act(async () => { failure = await session.login('first', 'password').catch(error => error); });
    expect((failure as Error).message).toContain('未包含有效账号'); expect(session.status).toBe('anonymous'); expect(session.user).toBeNull();
  });
  it('does not allow a late login to revive an explicitly logged-out session', async () => {
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous'));
    const response = deferred<Response>(); override = url => url.pathname.endsWith('/auth/login') ? response.promise : null;
    let login!: Promise<unknown>;
    act(() => { login = session.login('first', 'password').catch(error => error); });
    await act(async () => session.logout());
    await act(async () => response.resolve(json({ user: user('first'), token: 'late-token' })));
    await login;
    expect(session.status).toBe('anonymous'); expect(session.user).toBeNull(); expect(localStorage.getItem('bambook_auth_token')).toBeNull();
  });
  it('keeps a newer login when an older logout acknowledgement arrives late', async () => {
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous')); await act(async () => session.login('first', 'password'));
    const response = deferred<Response>(); override = url => url.pathname.endsWith('/auth/logout') ? response.promise : null;
    let logout!: Promise<void>; act(() => { logout = session.logout(); });
    await act(async () => session.login('second', 'password'));
    await act(async () => response.resolve(json({ ok: true,revokedSession:true }))); await logout;
    expect(session.user?.id).toBe('second'); expect(session.status).toBe('authenticated'); expect(localStorage.getItem('bambook_auth_token')).toBe('token-second');
  });
  it('uses session-only token persistence when keep-login is unchecked', async () => {
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous'));
    await act(async () => session.login('session-only', 'password', { remember: false }));
    expect(localStorage.getItem('bambook_auth_token')).toBeNull(); expect(sessionStorage.getItem('bambook_auth_token')).toBe('token-session-only'); expect(session.user?.id).toBe('session-only');
  });
  it('sends the keep-login choice to the server and stores the token to match it', async () => {
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous'));
    await act(async () => session.login('kept', 'password', { remember: true }));
    expect(requests.find(r => r.path.endsWith('/auth/login'))?.body).toMatchObject({ remember: true });
    expect(localStorage.getItem('bambook_auth_token')).toBe('token-kept');
    await act(async () => session.logout()); requests = [];
    await act(async () => session.login('browser-only', 'password', { remember: false }));
    expect(requests.find(r => r.path.endsWith('/auth/login'))?.body).toMatchObject({ remember: false });
    expect(localStorage.getItem('bambook_auth_token')).toBeNull(); expect(sessionStorage.getItem('bambook_auth_token')).toBe('token-browser-only');
  });
  it('renews an aging session token in place without resetting the page session', async () => {
    const now = Math.floor(Date.now() / 1000);
    const old = jwtLike({ userId: 'renewing', sessionId: 's1', iat: now - 2 * 86400, exp: now + 28 * 86400 });
    const renewed = jwtLike({ userId: 'renewing', sessionId: 's1', iat: now, exp: now + 30 * 86400 });
    override = url => url.pathname.endsWith('/auth/login') ? (actor = user('renewing'), Promise.resolve(json({ user: actor, token: old })))
      : url.pathname.endsWith('/auth/refresh') ? Promise.resolve(json({ ok: true, token: renewed })) : null;
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous'));
    await act(async () => session.login('renewing', 'password', { remember: true })); const key = session.sessionKey;
    await act(async () => { expect(await auth.renewSessionIfDue()).toBe(true); });
    expect(requests.filter(r => r.path.endsWith('/auth/refresh'))).toHaveLength(1);
    expect(localStorage.getItem('bambook_auth_token')).toBe(renewed); expect(sessionStorage.getItem('bambook_auth_token')).toBe(renewed);
    expect(session.sessionKey).toBe(key); expect(session.status).toBe('authenticated');
    await act(async () => { expect(await auth.renewSessionIfDue()).toBe(false); });
    expect(requests.filter(r => r.path.endsWith('/auth/refresh'))).toHaveLength(1);
  });
  it('keeps a browser-only session out of persistent storage when renewing', async () => {
    const now = Math.floor(Date.now() / 1000);
    const old = jwtLike({ userId: 'tab', sessionId: 's2', iat: now - 7 * 3600, exp: now + 5 * 3600 });
    const renewed = jwtLike({ userId: 'tab', sessionId: 's2', iat: now, exp: now + 12 * 3600 });
    override = url => url.pathname.endsWith('/auth/login') ? (actor = user('tab'), Promise.resolve(json({ user: actor, token: old })))
      : url.pathname.endsWith('/auth/refresh') ? Promise.resolve(json({ ok: true, token: renewed })) : null;
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous'));
    await act(async () => session.login('tab', 'password', { remember: false }));
    await act(async () => { expect(await auth.renewSessionIfDue()).toBe(true); });
    expect(localStorage.getItem('bambook_auth_token')).toBeNull(); expect(sessionStorage.getItem('bambook_auth_token')).toBe(renewed);
  });
  it('ends the session when the server refuses to renew a revoked credential', async () => {
    const now = Math.floor(Date.now() / 1000);
    const old = jwtLike({ userId: 'revoked', sessionId: 's3', iat: now - 2 * 86400, exp: now + 28 * 86400 });
    override = url => url.pathname.endsWith('/auth/login') ? (actor = user('revoked'), Promise.resolve(json({ user: actor, token: old })))
      : url.pathname.endsWith('/auth/refresh') ? (actor = null, Promise.resolve(json({ ok: false, error: 'SESSION_REVOKED' }, 401))) : null;
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous'));
    await act(async () => session.login('revoked', 'password', { remember: true }));
    await act(async () => { expect(await auth.renewSessionIfDue()).toBe(false); });
    await waitFor(() => expect(session.status).toBe('anonymous')); expect(session.user).toBeNull();
  });
  it('does not reuse an old cached actor after endpoint change fails to revalidate', async () => {
    await auth.login('old-server-user', 'password'); await mount(); await waitFor(() => expect(session.status).toBe('authenticated')); const key = session.sessionKey;
    override = url => url.pathname.endsWith('/auth/me') ? Promise.resolve(json({ message: '离线' }, 503)) : null;
    localStorage.setItem('panda_system_config', JSON.stringify({ cloudEndpoint: 'https://other-server.example/api' }));
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'panda_system_config' })); });
    await waitFor(() => expect(session.status).toBe('anonymous'));
    expect(session.user).toBeNull(); expect(session.sessionKey).not.toBe(key); expect(session.canAccessView(View.Orders)).toBe(false);
    expect(session.error).toContain('登录凭据或服务地址已变化');
    override = undefined; await act(async () => session.login('new-server-user', 'password'));
    expect(session.status).toBe('authenticated'); expect(session.user?.id).toBe('new-server-user');
  });
  it.each(['write', 'remove'] as const)('keeps a settled guest screen when another tab %s changes only the user cache', async change => {
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous'));
    const key = session.sessionKey, count = requests.length;
    await act(async () => window.dispatchEvent(new StorageEvent('storage', {
      key: 'bambook_auth_user', newValue: change === 'write' ? JSON.stringify(user('other-tab')) : null,
    })));
    expect(session.status).toBe('anonymous'); expect(session.sessionKey).toBe(key);
    expect(session.user).toBeNull(); expect(requests).toHaveLength(count);
  });
  it('does not retire a pending login or adopt another tabs cached permissions', async () => {
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous'));
    const response = deferred<Response>();
    override = url => url.pathname.endsWith('/auth/login') ? response.promise : null;
    let login!: Promise<unknown>;
    act(() => { login = session.login('current', 'password').catch(error => error); });
    const count = requests.length;
    await act(async () => window.dispatchEvent(new StorageEvent('storage', {
      key: 'bambook_auth_user', newValue: JSON.stringify({ ...user('other-tab'), permissions: ['*'] }),
    })));
    expect(requests).toHaveLength(count); expect(session.signingIn).toBe(true);
    await act(async () => response.resolve(json({ user: user('current'), token: 'token-current' })));
    expect(await login).toMatchObject({ id: 'current' });
    expect(session.user?.id).toBe('current'); expect(session.hasPermission('finance:write')).toBe(false);
  });
  it('still revalidates changed credentials and a cleared storage instead of trusting the display cache', async () => {
    await auth.login('first', 'password'); await mount();
    await waitFor(() => expect(session.user?.id).toBe('first'));
    actor = user('second'); localStorage.setItem('bambook_auth_token', 'token-second');
    const count = requests.length;
    await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: 'bambook_auth_token' })));
    await waitFor(() => expect(session.user?.id).toBe('second'));
    expect(requests.slice(count).map(r => r.path)).toEqual(['/api/auth/me']);
    actor = null; localStorage.clear(); sessionStorage.clear();
    await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: null })));
    await waitFor(() => expect(session.status).toBe('anonymous'));
    expect(session.user).toBeNull(); expect(session.hasPermission('orders:read')).toBe(false);
  });
  it('retired provider callbacks cannot log out a later session', async () => {
    await mount(); await waitFor(() => expect(session.status).toBe('anonymous')); const retired = session;
    act(() => root!.unmount()); root = undefined;
    await auth.login('current-session', 'password'); const before = requests.length;
    await expect(retired.logout()).rejects.toThrow('会话页面已关闭'); await expect(retired.login('retired', 'password')).rejects.toThrow('会话页面已关闭');
    await retired.refresh(); expect(requests).toHaveLength(before); expect(auth.getAuthState().user?.id).toBe('current-session');
  });
  it('applies the latest concurrent /me response and ignores an older account snapshot', async () => {
    await auth.login('first', 'password'); await mount(); await waitFor(() => expect(session.status).toBe('authenticated'));
    const old = deferred<Response>(); let count = 0;
    override = url => url.pathname.endsWith('/auth/me') ? (++count === 1 ? old.promise : Promise.resolve(json({ user: user('second') }))) : null;
    let first!: Promise<void>; act(() => { first = session.refresh(); }); await act(async () => session.refresh());
    await act(async () => old.resolve(json({ user: user('first') }))); await first;
    expect(session.user?.id).toBe('second'); expect(session.status).toBe('authenticated');
  });
  it('parses valid JWT session identities and returns empty string for malformed or incomplete tokens', () => {
    const valid = jwtLike({ sessionId: 'sid-1', userId: 'uid-1', iat: 100 });
    expect(sessionIdentityOfToken(valid)).toBe('session:sid-1:uid-1');
    expect(sessionIdentityOfToken(jwtLike({ sessionId: 'sid-1' }))).toBe('');
    expect(sessionIdentityOfToken(jwtLike({ userId: 'uid-1' }))).toBe('');
    expect(sessionIdentityOfToken('opaque-token')).toBe('');
    expect(sessionIdentityOfToken('a.!!!not-base64!!!.c')).toBe('');
    expect(sessionIdentityOfToken('')).toBe('');
    expect(sessionIdentityOfToken(null)).toBe('');
    expect(sessionIdentityOfToken(undefined)).toBe('');
  });
  it('does not advance sessionKey, unverify context, or unmount drafts on same-session token renewal from another tab', async () => {
    const now = Math.floor(Date.now() / 1000);
    const oldToken = jwtLike({ userId: 'tab-sync', sessionId: 'sid-sync', companyId: 'co-1', iat: now - 86400, exp: now + 29 * 86400 });
    const newToken = jwtLike({ userId: 'tab-sync', sessionId: 'sid-sync', companyId: 'co-1', iat: now, exp: now + 30 * 86400 });
    const companyUser = { ...user('tab-sync'), companyId: 'co-1' };
    override = url => url.pathname.endsWith('/auth/login') ? (actor = companyUser, Promise.resolve(json({ user: actor, token: oldToken }))) : null;
    let draftMounts = 0;
    function DraftEditor() {
      const currentSession = useMistSession();
      session = currentSession;
      const [draft, setDraft] = React.useState('unsaved-draft');
      React.useEffect(() => { draftMounts += 1; }, []);
      return <div data-key={currentSession.sessionKey} data-draft={draft} onClick={() => setDraft('edited')} />;
    }
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    await act(async () => root!.render(<MistSessionProvider><DraftEditor /></MistSessionProvider>));
    await waitFor(() => expect(session.status).toBe('anonymous'));
    await act(async () => session.login('tab-sync', 'password', { remember: true }));
    await waitFor(() => expect(session.status).toBe('authenticated'));
    const initialKey = session.sessionKey;
    const countBefore = requests.length;
    const mountsBefore = draftMounts;

    // 模拟另一个标签页完成同会话静默续签并写入 localStorage
    localStorage.setItem('bambook_auth_token', newToken);
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: 'bambook_auth_token',
        oldValue: oldToken,
        newValue: newToken,
      }));
    });
    expect(session.status).toBe('authenticated');
    expect(session.sessionKey).toBe(initialKey);
    expect(session.user?.id).toBe('tab-sync');
    expect(requests).toHaveLength(countBefore);
    expect(draftMounts).toBe(mountsBefore);
  });
  it('still resets and revalidates when storage token changes sessionId, user, company, fails to parse, or logs out', async () => {
    const now = Math.floor(Date.now() / 1000);
    const makeToken = (claims: Record<string, unknown>) => jwtLike({ iat: now, exp: now + 3600, ...claims });
    const baseToken = makeToken({ userId: 'u1', sessionId: 's1', companyId: 'co-1' });
    const u1 = { ...user('u1'), companyId: 'co-1' };
    override = url => url.pathname.endsWith('/auth/login') ? (actor = u1, Promise.resolve(json({ user: actor, token: baseToken }))) : null;
    await mount();
    await waitFor(() => expect(session.status).toBe('anonymous'));
    await act(async () => session.login('u1', 'password', { remember: true }));
    await waitFor(() => expect(session.status).toBe('authenticated'));

    // 1. 不同 sessionId 必须重置并触发 /auth/me
    const nextSidToken = makeToken({ userId: 'u1', sessionId: 's2', companyId: 'co-1' });
    const key1 = session.sessionKey;
    const req1 = requests.length;
    localStorage.setItem('bambook_auth_token', nextSidToken);
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'bambook_auth_token', oldValue: baseToken, newValue: nextSidToken }));
    });
    await waitFor(() => expect(session.status).toBe('authenticated'));
    expect(session.sessionKey).not.toBe(key1);
    expect(requests.slice(req1).map(r => r.path)).toEqual(['/api/auth/me']);

    // 2. 跨公司切换（即使 sessionId 相同）必须重置并触发 /auth/me
    const crossCompanyToken = makeToken({ userId: 'u1', sessionId: 's2', companyId: 'co-2' });
    actor = { ...u1, companyId: 'co-2' };
    const key2 = session.sessionKey;
    const req2 = requests.length;
    localStorage.setItem('bambook_auth_token', crossCompanyToken);
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'bambook_auth_token', oldValue: nextSidToken, newValue: crossCompanyToken }));
    });
    await waitFor(() => expect(session.status).toBe('authenticated'));
    expect(session.sessionKey).not.toBe(key2);
    expect(session.user?.companyId).toBe('co-2');
    expect(requests.slice(req2).map(r => r.path)).toEqual(['/api/auth/me']);

    // 3. 解析失败（非 JWT）必须重置并触发 /auth/me
    const key3 = session.sessionKey;
    const req3 = requests.length;
    localStorage.setItem('bambook_auth_token', 'opaque-invalid');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'bambook_auth_token', oldValue: crossCompanyToken, newValue: 'opaque-invalid' }));
    });
    await waitFor(() => expect(session.status).toBe('authenticated'));
    expect(session.sessionKey).not.toBe(key3);
    expect(requests.slice(req3).map(r => r.path)).toEqual(['/api/auth/me']);

    // 4. 退出登录（newValue 为空）必须重置并进入 anonymous
    actor = null;
    const key4 = session.sessionKey;
    const req4 = requests.length;
    localStorage.removeItem('bambook_auth_token');
    sessionStorage.removeItem('bambook_auth_token');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'bambook_auth_token', oldValue: 'opaque-invalid', newValue: null }));
    });
    await waitFor(() => expect(session.status).toBe('anonymous'));
    expect(session.sessionKey).not.toBe(key4);
    expect(session.user).toBeNull();
    expect(requests.slice(req4).map(r => r.path)).toEqual(['/api/auth/me']);
  });

  it('drops stored signatures on failed logout, authenticated->anonymous transition, and blocks Tab B on AUTH_SIGNED_OUT_KEY', async () => {
    const pendingKey = 'bambook.mist.pending:user-1';
    const seedSignature = () => {
      localStorage.setItem(pendingKey, JSON.stringify({ requestId: 'req-sig', signature: { svg: '<svg/>' } }));
    };
    actor = user('user-1');
    await auth.login('user-1', 'password');
    await mount();
    await waitFor(() => expect(session.status).toBe('authenticated'));

    // 1. logout() failure still clears stored signatures in finally
    seedSignature();
    override = url => url.pathname.endsWith('/auth/logout') ? Promise.resolve(json({ message: '服务异常' }, 500)) : null;
    await act(async () => {
      await expect(session.logout()).rejects.toThrow();
    });
    expect(JSON.parse(localStorage.getItem(pendingKey) || '{}')).not.toHaveProperty('signature');

    // Re-authenticate for cross-tab signed-out marker check
    override = undefined;
    actor = user('user-1');
    await act(async () => { await session.login('user-1', 'password'); });
    await waitFor(() => expect(session.status).toBe('authenticated'));

    // 2. AUTH_SIGNED_OUT_KEY pending immediately clears signature, bumps sessionKey, and blocks previous user
    seedSignature();
    const keyBefore = session.sessionKey;
    const holdMe = deferred<Response>();
    override = url => url.pathname.endsWith('/auth/me') ? holdMe.promise : null;
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: 'bambook_auth_signed_out',
        newValue: JSON.stringify({ [auth.getAuthApiBase()]: 'pending' }),
      }));
    });
    expect(JSON.parse(localStorage.getItem(pendingKey) || '{}')).not.toHaveProperty('signature');
    expect(session.sessionKey).not.toBe(keyBefore);
    expect(session.status).not.toBe('authenticated');
    expect(session.user).toBeNull();
    actor = null;
    await act(async () => { holdMe.resolve(json({ message: '未登录' }, 401)); });
    await waitFor(() => expect(session.status).toBe('anonymous'));

    // 3. authenticated -> loading -> anonymous (e.g. token revoked externally) clears signatures
    override = undefined;
    actor = user('user-1');
    await act(async () => { await session.login('user-1', 'password'); });
    await waitFor(() => expect(session.status).toBe('authenticated'));
    seedSignature();
    actor = null;
    localStorage.removeItem('bambook_auth_token');
    sessionStorage.removeItem('bambook_auth_token');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'bambook_auth_token', oldValue: 'old', newValue: null }));
    });
    await waitFor(() => expect(session.status).toBe('anonymous'));
    expect(JSON.parse(localStorage.getItem(pendingKey) || '{}')).not.toHaveProperty('signature');
  });

  it('clears sessionStorage stale token on cross-tab logout and remember=false re-login, and on localStorage.clear()', async () => {
    // 模拟 A/B 双标签页均以 remember=true 登录账号 X
    await mount();
    await waitFor(() => expect(session.status).toBe('anonymous'));
    actor = user('user-x');
    await act(async () => { await session.login('user-x', 'password', { remember: true }); });
    await waitFor(() => expect(session.status).toBe('authenticated'));
    expect(localStorage.getItem('bambook_auth_token')).toBe('token-user-x');
    expect(sessionStorage.getItem('bambook_auth_token')).toBe('token-user-x');

    // 1) A 登出（先发 AUTH_SIGNED_OUT_KEY confirmed，模拟 B 收到退出标记）
    actor = null;
    localStorage.removeItem('bambook_auth_token');
    const signedOutMarker = JSON.stringify({ [auth.getAuthApiBase()]: 'confirmed' });
    localStorage.setItem('bambook_auth_signed_out', signedOutMarker);
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: 'bambook_auth_signed_out',
        oldValue: null,
        newValue: signedOutMarker,
      }));
    });
    expect(sessionStorage.getItem('bambook_auth_token')).toBeNull();
    await waitFor(() => expect(session.status).toBe('anonymous'));

    // 2) A 再以 remember=false 登录账号 Y（localStorage 无 token，退出标记移除）
    actor = user('user-y');
    localStorage.removeItem('bambook_auth_signed_out');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: 'bambook_auth_signed_out',
        oldValue: signedOutMarker,
        newValue: null,
      }));
    });
    expect(sessionStorage.getItem('bambook_auth_token')).toBeNull();
    await waitFor(() => expect(session.user?.id).toBe('user-y'));

    // 3) 单独收到 AUTH_TOKEN_KEY -> null 时也必须同步清理 sessionStorage 旧令牌
    localStorage.setItem('bambook_auth_token', 'token-user-y');
    sessionStorage.setItem('bambook_auth_token', 'token-user-y');
    localStorage.removeItem('bambook_auth_token');
    actor = null;
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: 'bambook_auth_token',
        oldValue: 'token-user-y',
        newValue: null,
      }));
    });
    expect(sessionStorage.getItem('bambook_auth_token')).toBeNull();
    await waitFor(() => expect(session.status).toBe('anonymous'));

    // 4) 收到 localStorage.clear()（event.key === null）时也同步清理 sessionStorage 旧令牌
    sessionStorage.setItem('bambook_auth_token', 'token-stale-clear');
    localStorage.clear();
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: null }));
    });
    expect(sessionStorage.getItem('bambook_auth_token')).toBeNull();
    await waitFor(() => expect(session.status).toBe('anonymous'));
  });

  it('keeps pending signature when AUTH_SIGNED_OUT_KEY clears, drops it on logout marker or userId switch', async () => {
    const pendingKey = 'bambook.mist.pending:user-1';
    const seedSignature = () => {
      localStorage.setItem(pendingKey, JSON.stringify({ requestId: 'req-keep', signature: { svg: '<svg/>' } }));
    };
    await mount();
    await waitFor(() => expect(session.status).toBe('anonymous'));
    actor = user('user-1');
    await act(async () => { await session.login('user-1', 'password'); });
    await waitFor(() => expect(session.status).toBe('authenticated'));

    // 其它标签页登录/换发删除退出标记（newValue === null 或 '{}'）时不得误删本页待核对签字
    seedSignature();
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: 'bambook_auth_signed_out',
        oldValue: JSON.stringify({ [auth.getAuthApiBase()]: 'confirmed' }),
        newValue: null,
      }));
    });
    await waitFor(() => expect(session.status).toBe('authenticated'));
    expect(JSON.parse(localStorage.getItem(pendingKey) || '{}')).toHaveProperty('signature');

    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: 'bambook_auth_signed_out',
        oldValue: null,
        newValue: '{}',
      }));
    });
    await waitFor(() => expect(session.status).toBe('authenticated'));
    expect(JSON.parse(localStorage.getItem(pendingKey) || '{}')).toHaveProperty('signature');

    // 直接跨账号切换（authenticated -> loading -> authenticated，未经过退出标记或 anonymous）仍必须清理旧账号签字
    actor = user('user-2');
    localStorage.setItem('bambook_auth_token', 'token-user-2');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: 'bambook_auth_token',
        oldValue: 'token-user-1',
        newValue: 'token-user-2',
      }));
    });
    await waitFor(() => expect(session.user?.id).toBe('user-2'));
    expect(JSON.parse(localStorage.getItem(pendingKey) || '{}')).not.toHaveProperty('signature');

    // 退出标记（confirmed）仍会立即清理签字
    seedSignature();
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: 'bambook_auth_signed_out',
        oldValue: null,
        newValue: JSON.stringify({ [auth.getAuthApiBase()]: 'confirmed' }),
      }));
    });
    expect(JSON.parse(localStorage.getItem(pendingKey) || '{}')).not.toHaveProperty('signature');
  });

  it('clears mist.xiaozhu.conversation:* keys from localStorage on clearSessionAssistantDrafts and logout', async () => {
    localStorage.setItem('mist.xiaozhu.conversation:u1:ws-1', 'conv-1');
    localStorage.setItem('mist.xiaozhu.conversation:u1:ws-2', 'conv-2');
    localStorage.setItem('mist.xiaozhu.keep', 'keep-local');
    sessionStorage.setItem('mist.xiaozhu.conversation:u1:ws-1', 'conv-session');
    sessionStorage.setItem('bambook_cross_module_nav', '{"view":"orders"}');
    sessionStorage.setItem('unrelated.session', 'keep-session');

    clearSessionAssistantDrafts();
    expect(localStorage.getItem('mist.xiaozhu.conversation:u1:ws-1')).toBeNull();
    expect(localStorage.getItem('mist.xiaozhu.conversation:u1:ws-2')).toBeNull();
    expect(localStorage.getItem('mist.xiaozhu.keep')).toBe('keep-local');
    expect(sessionStorage.getItem('mist.xiaozhu.conversation:u1:ws-1')).toBeNull();
    expect(sessionStorage.getItem('bambook_cross_module_nav')).toBeNull();
    expect(sessionStorage.getItem('unrelated.session')).toBe('keep-session');

    await mount();
    await waitFor(() => expect(session.status).toBe('anonymous'));
    actor = user('u1');
    await act(async () => { await session.login('u1', 'password'); });
    await waitFor(() => expect(session.status).toBe('authenticated'));
    localStorage.setItem('mist.xiaozhu.conversation:u1:ws-3', 'conv-3');
    localStorage.setItem('mist.xiaozhu.keep', 'keep-after-logout');
    sessionStorage.setItem('bambook_cross_module_nav', '{"view":"customers"}');

    await act(async () => { await session.logout(); });
    expect(localStorage.getItem('mist.xiaozhu.conversation:u1:ws-3')).toBeNull();
    expect(localStorage.getItem('mist.xiaozhu.keep')).toBe('keep-after-logout');
    expect(sessionStorage.getItem('bambook_cross_module_nav')).toBeNull();
  });

  it('runs cross-account cleanup synchronously in publish before child useEffect mounts on direct userId switch', async () => {
    const pendingKey = 'bambook.mist.pending:user-1';
    const abortedUsers: string[] = [];
    const clearedBeforeMount: boolean[] = [];
    let childSawClearAfterU2Mount = false;

    function ChildObserver() {
      const current = useMistSession();
      session = current;
      const uid = current.status === 'authenticated' ? current.user?.id : null;
      React.useEffect(() => {
        if (!uid) return;
        clearedBeforeMount.push(localStorage.getItem('mist.xiaozhu.conversation:user-1:ws') === null);
        localStorage.setItem(`mist.xiaozhu.conversation:${uid}:ws`, `conv-${uid}`);
        sessionStorage.setItem(`mist.xiaozhu.conversation:${uid}:ws`, `conv-${uid}-tab`);
        const onClear = () => {
          abortedUsers.push(uid);
          if (uid === 'user-2') childSawClearAfterU2Mount = true;
        };
        window.addEventListener('bambook:mist:session-cleared', onClear);
        return () => window.removeEventListener('bambook:mist:session-cleared', onClear);
      }, [uid]);
      return <div data-status={current.status}>{uid ?? 'guest'}</div>;
    }

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<MistSessionProvider><ChildObserver /></MistSessionProvider>));
    await waitFor(() => expect(session.status).toBe('anonymous'));

    // 1) 登录 user-1，植入旧签字与旧会话键
    actor = user('user-1');
    await act(async () => { await session.login('user-1', 'password', { remember: true }); });
    await waitFor(() => expect(session.user?.id).toBe('user-1'));
    localStorage.setItem(pendingKey, JSON.stringify({ requestId: 'req-u1', signature: { svg: '<svg/>' } }));
    expect(localStorage.getItem('mist.xiaozhu.conversation:user-1:ws')).toBe('conv-user-1');

    // 2) 模拟他页 remember=true 直接覆盖 AUTH_TOKEN_KEY 为 user-2（未经退出标记）
    //    必须同步清理旧 sessionStorage 令牌（NIT），并在 user-2 子树 useEffect 运行前完成旧态清理（BLOCKER）
    const sessionClearedEvents: number[] = [];
    const countEvent = () => sessionClearedEvents.push(Date.now());
    window.addEventListener('bambook:mist:session-cleared', countEvent);
    try {
      actor = user('user-2');
      localStorage.setItem('bambook_auth_token', 'token-user-2');
      await act(async () => {
        window.dispatchEvent(new StorageEvent('storage', {
          key: 'bambook_auth_token',
          oldValue: 'token-user-1',
          newValue: 'token-user-2',
        }));
      });
      // 非同会话覆盖事件必须立即清空旧 sessionStorage 令牌
      expect(sessionStorage.getItem('bambook_auth_token')).toBeNull();
      await waitFor(() => expect(session.user?.id).toBe('user-2'));
      // user-2 子组件挂载时 user-1 会话键已清理完毕，且挂载后不会再被迟到的 session-cleared 误杀
      expect(clearedBeforeMount[clearedBeforeMount.length - 1]).toBe(true);
      expect(childSawClearAfterU2Mount).toBe(false);
      expect(abortedUsers).not.toContain('user-2');
      expect(localStorage.getItem('mist.xiaozhu.conversation:user-1:ws')).toBeNull();
      expect(localStorage.getItem('mist.xiaozhu.conversation:user-2:ws')).toBe('conv-user-2');
      expect(sessionStorage.getItem('mist.xiaozhu.conversation:user-2:ws')).toBe('conv-user-2-tab');
      expect(JSON.parse(localStorage.getItem(pendingKey) || '{}')).not.toHaveProperty('signature');
      expect(sessionClearedEvents).toHaveLength(1);

      // 3) 同账号 user-2 -> user-2 刷新不得误派发 session-cleared 或清掉 user-2 草稿
      await act(async () => { await session.refresh(); });
      expect(session.user?.id).toBe('user-2');
      expect(localStorage.getItem('mist.xiaozhu.conversation:user-2:ws')).toBe('conv-user-2');
      expect(sessionClearedEvents).toHaveLength(1);

      // 4) user-2 -> anonymous -> user-3 路径同样在 user-3 挂载前完成清理且不误杀 user-3
      actor = null;
      await act(async () => { await session.refresh(); });
      await waitFor(() => expect(session.status).toBe('anonymous'));
      expect(localStorage.getItem('mist.xiaozhu.conversation:user-2:ws')).toBeNull();

      const beforeU3 = sessionClearedEvents.length;
      actor = user('user-3');
      await act(async () => { await session.login('user-3', 'password'); });
      await waitFor(() => expect(session.user?.id).toBe('user-3'));
      expect(sessionClearedEvents).toHaveLength(beforeU3);
      expect(localStorage.getItem('mist.xiaozhu.conversation:user-3:ws')).toBe('conv-user-3');
    } finally {
      window.removeEventListener('bambook:mist:session-cleared', countEvent);
    }
  });
});
