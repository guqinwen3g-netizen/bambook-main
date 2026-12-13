// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../../../services/authService';
import { MistSessionProvider, useMistSession, type MistSession } from './auth';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const makeUser = (id: string, displayName = id): auth.AuthUser => ({
  id,
  displayName,
  email: `${id}@example.com`,
  roles: ['sales'],
  roleIds: ['sales-role'],
  permissions: ['orders:read'],
  departmentIds: ['team-a'],
  department: 'Team A',
});

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

/** UTF-8 安全的无 `=` 填充 base64url JWT 构造器（与服务端 jsonwebtoken 编码口径一致）。 */
function makeJwt(claims: Record<string, unknown>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(claims));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  const payload = btoa(binary).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}

async function waitFor(check: () => void, tries = 80) {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      check();
      return;
    } catch (error) {
      last = error;
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 2));
      });
    }
  }
  throw last;
}

function setVisibilityState(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

const originalLocation = window.location;
function stubLocationHost(origin: string) {
  const url = new URL(origin);
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...originalLocation,
      href: url.href,
      origin: url.origin,
      protocol: url.protocol,
      host: url.host,
      hostname: url.hostname,
      port: url.port,
      pathname: url.pathname,
      search: url.search,
      hash: url.hash,
    },
  });
}

function restoreLocation() {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: originalLocation,
  });
}

let root: Root | undefined;
let host: HTMLElement | undefined;
let session: MistSession;

function Probe() {
  session = useMistSession();
  return <div data-status={session.status}>{session.user?.id ?? 'guest'}</div>;
}

async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MistSessionProvider>
        <Probe />
      </MistSessionProvider>,
    );
  });
}

async function unmount() {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
  }
  host?.remove();
  root = undefined;
  host = undefined;
}

describe('W38-4.1 · 启动挂载即时续期、visibilitychange 唤醒续期与 base64url padding', () => {
  let actor: auth.AuthUser | null;
  let requests: Array<{ path: string; method: string; headers: Headers; credentials?: RequestCredentials }>;
  let override: ((url: URL, init: RequestInit) => Promise<Response> | null) | undefined;

  beforeEach(async () => {
    restoreLocation();
    setVisibilityState('visible');
    actor = null;
    override = undefined;
    requests = [];
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('panda_system_config', JSON.stringify({ cloudEndpoint: 'https://mist-w38.example/api' }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init: RequestInit = {}) => {
        const url = new URL(String(input), location.href);
        requests.push({ path: url.pathname, method: init.method ?? 'GET', headers: new Headers(init.headers), credentials: init.credentials });
        const custom = override?.(url, init);
        if (custom) return custom;
        if (url.pathname === '/api/mist/session') return json({ ok: true, mode: 'remote' });
        if (url.pathname.endsWith('/auth/logout')) return json({ ok: true, revokedSession: true });
        if (url.pathname.endsWith('/auth/me')) return actor ? json({ user: actor }) : json({ message: '未登录' }, 401);
        throw new Error(`Unexpected request: ${url.pathname}`);
      }),
    );
    await auth.logout();
    localStorage.removeItem('bambook_auth_signed_out');
    requests = [];
  });

  afterEach(async () => {
    await unmount();
    restoreLocation();
    setVisibilityState('visible');
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('短时活跃用户挂载完成 /auth/me 后立即触发滑动续期（无需干等 10 分钟），且不重置 sessionKey', async () => {
    const now = Math.floor(Date.now() / 1000);
    const agingToken = makeJwt({ userId: 'daily-user', sessionId: 'sid-daily', remember: true, iat: now - 25 * 3600, exp: now + 29 * 86400 });
    const freshToken = makeJwt({ userId: 'daily-user', sessionId: 'sid-daily', remember: true, iat: now, exp: now + 30 * 86400 });
    actor = makeUser('daily-user');
    localStorage.setItem('bambook_auth_token', agingToken);
    override = url => (url.pathname.endsWith('/auth/refresh') ? Promise.resolve(json({ ok: true, token: freshToken })) : null);

    await mount();
    await waitFor(() => expect(session.status).toBe('authenticated'));
    const initialKey = session.sessionKey;

    await waitFor(() => expect(localStorage.getItem('bambook_auth_token')).toBe(freshToken));
    expect(sessionStorage.getItem('bambook_auth_token')).toBe(freshToken);
    expect(requests.filter(r => r.path.endsWith('/auth/refresh'))).toHaveLength(1);
    expect(session.sessionKey).toBe(initialKey);
    expect(session.status).toBe('authenticated');
  });

  it('纯 HttpOnly Cookie 会话挂载确认登录后立即滑动续签，无本地 token 时不带 Authorization 头', async () => {
    actor = makeUser('cookie-user');
    override = url => (url.pathname.endsWith('/auth/refresh') ? Promise.resolve(json({ ok: true, logoutTicket: 't-cookie' })) : null);

    await mount();
    await waitFor(() => expect(session.status).toBe('authenticated'));
    await waitFor(() => expect(requests.filter(r => r.path.endsWith('/auth/refresh'))).toHaveLength(1));

    const refreshReq = requests.find(r => r.path.endsWith('/auth/refresh'))!;
    expect(refreshReq.credentials).toBe('include');
    expect(refreshReq.headers.has('Authorization')).toBe(false);
    expect(localStorage.getItem('bambook_auth_token')).toBeNull();
  });

  it('后台隐藏页挂载时不续期；笔记本休眠唤醒触发 visibilitychange=visible 时立即续期，卸载后严格清理监听', async () => {
    const now = Math.floor(Date.now() / 1000);
    const agingToken = makeJwt({ userId: 'wake-user', sessionId: 'sid-wake', remember: true, iat: now - 2 * 86400, exp: now + 28 * 86400 });
    const renewedToken = makeJwt({ userId: 'wake-user', sessionId: 'sid-wake', remember: true, iat: now, exp: now + 30 * 86400 });
    actor = makeUser('wake-user');
    localStorage.setItem('bambook_auth_token', agingToken);
    setVisibilityState('hidden');
    override = url => (url.pathname.endsWith('/auth/refresh') ? Promise.resolve(json({ ok: true, token: renewedToken })) : null);

    await mount();
    await waitFor(() => expect(session.status).toBe('authenticated'));
    // 隐藏态不触发续期
    expect(requests.filter(r => r.path.endsWith('/auth/refresh'))).toHaveLength(0);

    // 切回 hidden 仍不触发
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(requests.filter(r => r.path.endsWith('/auth/refresh'))).toHaveLength(0);

    // 笔记本开盖唤醒（不触发 window.focus，仅触发 visibilitychange -> visible）
    setVisibilityState('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(localStorage.getItem('bambook_auth_token')).toBe(renewedToken));
    expect(requests.filter(r => r.path.endsWith('/auth/refresh'))).toHaveLength(1);

    // 卸载后再次把旧 token 塞回并派发 visibilitychange，确认监听已严格移除（不发新请求）
    await unmount();
    localStorage.setItem('bambook_auth_token', agingToken);
    const countAfterUnmount = requests.length;
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(requests.length).toBe(countAfterUnmount);
  });

  it('挂载校验、visibilitychange 与 focus 并发触发时保持单飞，仅发起 1 次 /auth/refresh', async () => {
    const now = Math.floor(Date.now() / 1000);
    const agingToken = makeJwt({ userId: 'sf-user', sessionId: 'sid-sf', remember: true, iat: now - 3 * 86400, exp: now + 27 * 86400 });
    const freshToken = makeJwt({ userId: 'sf-user', sessionId: 'sid-sf', remember: true, iat: now, exp: now + 30 * 86400 });
    actor = makeUser('sf-user');
    localStorage.setItem('bambook_auth_token', agingToken);

    const refreshGate = deferred<Response>();
    override = url => (url.pathname.endsWith('/auth/refresh') ? refreshGate.promise : null);

    await mount();
    await waitFor(() => expect(requests.filter(r => r.path.endsWith('/auth/refresh'))).toHaveLength(1));

    // 在刷新尚在进行中时同时触发 visibilitychange 与 focus
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(requests.filter(r => r.path.endsWith('/auth/refresh'))).toHaveLength(1);

    await act(async () => {
      refreshGate.resolve(json({ ok: true, token: freshToken }));
    });
    await waitFor(() => expect(localStorage.getItem('bambook_auth_token')).toBe(freshToken));
    expect(requests.filter(r => r.path.endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it('匿名态在挂载、visibilitychange 与 focus 时绝不发送 /auth/refresh', async () => {
    actor = null;
    await mount();
    await waitFor(() => expect(session.status).toBe('anonymous'));

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(session.refreshing).toBe(false));
    expect(requests.filter(r => r.path.endsWith('/auth/refresh'))).toHaveLength(0);
  });

  it('tokenClaims 正确补齐 base64url 填充（长度 mod 4 为 0/2/3 与含中文 UTF-8），精确解析 remember 与 iat/exp', async () => {
    const now = Math.floor(Date.now() / 1000);
    const remainders = new Set<number>();
    const samples: Array<{ token: string; expectedRemember: boolean; tag: string }> = [];

    // 构造 payload base64url 长度分别 mod 4 === 0, 2, 3 且含 -/_ 与中文字符的 JWT
    for (let padLen = 0; padLen < 12 && remainders.size < 3; padLen++) {
      const token = makeJwt({
        userId: 'pad-u',
        displayName: '张经理_业务-组' + 'a'.repeat(padLen),
        sessionId: 'sid-pad-' + padLen,
        remember: true,
        iat: now - 2 * 86400,
        exp: now + 28 * 86400,
      });
      const mod = token.split('.')[1].length % 4;
      if ((mod === 0 || mod === 2 || mod === 3) && !remainders.has(mod)) {
        remainders.add(mod);
        samples.push({ token, expectedRemember: true, tag: `mod=${mod}` });
      }
    }
    expect(remainders).toEqual(new Set([0, 2, 3]));

    for (const sample of samples) {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem('panda_system_config', JSON.stringify({ cloudEndpoint: 'https://mist-w38.example/api' }));
      const renewed = makeJwt({ userId: 'pad-u', sessionId: 'sid-pad-renewed', remember: true, iat: now, exp: now + 30 * 86400 });
      override = url => (url.pathname.endsWith('/auth/refresh') ? Promise.resolve(json({ ok: true, token: renewed })) : null);

      // 1. adoptIssuedSession 通过 tokenClaims 精确解析 remember: true 并写入 localStorage
      await auth.adoptIssuedSession(sample.token, makeUser('pad-u', '张经理'));
      expect(localStorage.getItem('bambook_auth_token'), sample.tag).toBe(sample.token);

      // 2. renewSessionIfDue 通过 tokenClaims 精确解析 iat/exp 并触发换发
      const didRenew = await auth.renewSessionIfDue();
      expect(didRenew, sample.tag).toBe(true);
      expect(localStorage.getItem('bambook_auth_token'), sample.tag).toBe(renewed);
    }
  });
});

describe('W38-4.2 · 正式云端公开源直进 remote 与非公开域探测退避重试及 error 自动恢复', () => {
  beforeEach(async () => {
    restoreLocation();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async () => json({ ok: true, revokedSession: true })));
    await auth.logout().catch(() => undefined);
    localStorage.removeItem('bambook_auth_signed_out');
    vi.unstubAllGlobals();
  });

  afterEach(async () => {
    await unmount();
    restoreLocation();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it.each(['https://bambook.sylway.cloud', 'https://bambook-admin.sylway.cloud'])(
    '正式云端公开源 %s 跳过 /api/mist/session 探测直进 remote，经 /auth/me 瞬断重试恢复保持登录',
    async origin => {
      vi.useFakeTimers();
      stubLocationHost(origin);
      localStorage.clear();
      sessionStorage.clear();

      const now = Math.floor(Date.now() / 1000);
      const token = makeJwt({ userId: 'cloud-user', sessionId: 'sid-cloud', remember: true, iat: now - 3600, exp: now + 30 * 86400 });
      localStorage.setItem('bambook_auth_token', token);

      const seen: string[] = [];
      let meAttempts = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: unknown) => {
          const url = new URL(String(input), origin);
          seen.push(url.pathname);
          if (url.pathname === '/api/mist/session') {
            throw new Error('Public cloud origin must never probe /api/mist/session');
          }
          if (url.pathname === '/api/auth/me') {
            meAttempts += 1;
            if (meAttempts <= 2) return json({ message: 'rolling restart' }, 503);
            return json({ user: makeUser('cloud-user') });
          }
          throw new Error(`Unexpected request: ${url.pathname}`);
        }),
      );

      await mount();
      // 首次请求直接命中 /api/auth/me，绝不发出 /api/mist/session
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(seen).toEqual(['/api/auth/me']);

      // 推进退避时间（400ms + 1000ms）后第 3 次成功恢复，始终不进入 connectionModeUnverified 错误页
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(session.status).toBe('authenticated');
      expect(session.user?.id).toBe('cloud-user');
      expect(session.connectionModeUnverified).not.toBe(true);
      expect(seen.includes('/api/mist/session')).toBe(false);
      expect(meAttempts).toBe(3);
    },
  );

  it('非公开域探测 /api/mist/session 遇 503/502/网络异常时按退避重试 2 次并无缝自愈进入 remote', async () => {
    vi.useFakeTimers();
    vi.stubEnv('MODE', 'production');
    restoreLocation();
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('panda_system_config', JSON.stringify({ cloudEndpoint: 'https://self-hosted.example/api' }));

    let probeAttempts = 0;
    const seen: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = new URL(String(input), location.href);
        seen.push(url.pathname);
        if (url.pathname === '/api/mist/session') {
          probeAttempts += 1;
          if (probeAttempts === 1) throw new TypeError('Failed to fetch');
          if (probeAttempts === 2) return json({ message: 'Bad Gateway' }, 502);
          return json({ ok: true, mode: 'remote' });
        }
        if (url.pathname.endsWith('/auth/me')) {
          return json({ user: makeUser('self-hosted-user') });
        }
        if (url.pathname.endsWith('/auth/refresh')) {
          return json({ ok: true });
        }
        throw new Error(`Unexpected request: ${url.pathname}`);
      }),
    );

    await mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(probeAttempts).toBe(1);
    expect(session.status).toBe('loading');
    expect(session.connectionModeUnverified).not.toBe(true);

    // 第 1 次退避 350ms
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(probeAttempts).toBe(2);
    expect(session.connectionModeUnverified).not.toBe(true);

    // 第 2 次退避 900ms 后成功切入 remote 并恢复会话
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(probeAttempts).toBe(3);
    expect(session.status).toBe('authenticated');
    expect(session.user?.id).toBe('self-hosted-user');
    expect(session.connectionModeUnverified).not.toBe(true);
    expect(seen.filter(p => p === '/api/mist/session')).toHaveLength(3);
  });

  it.each(['online', 'focus'] as const)(
    '非公开域探测耗尽进入 error 后，收到 %s 事件自动重连自愈并恢复用户会话',
    async eventName => {
      restoreLocation();
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem('panda_system_config', JSON.stringify({ cloudEndpoint: 'https://recover.example/api' }));

      let backendUp = false;
      let probeCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: unknown) => {
          const url = new URL(String(input), location.href);
          if (url.pathname === '/api/mist/session') {
            probeCalls += 1;
            if (!backendUp) return json({ message: 'Service Unavailable' }, 503);
            return json({ ok: true, mode: 'remote' });
          }
          if (url.pathname.endsWith('/auth/me')) {
            return json({ user: makeUser(`recovered-${eventName}`) });
          }
          if (url.pathname.endsWith('/auth/refresh')) {
            return json({ ok: true });
          }
          throw new Error(`Unexpected request: ${url.pathname}`);
        }),
      );

      await mount();
      await waitFor(() => expect(session.connectionModeUnverified).toBe(true));
      expect(session.status).toBe('anonymous');
      expect(probeCalls).toBe(3); // 首次 + 2 次退避重试

      // 服务恢复后触发 online / focus 事件，无需手动点击即可自愈
      backendUp = true;
      await act(async () => {
        window.dispatchEvent(new Event(eventName));
      });
      await waitFor(() => expect(session.status).toBe('authenticated'));
      expect(session.connectionModeUnverified).not.toBe(true);
      expect(session.user?.id).toBe(`recovered-${eventName}`);
    },
  );
});

describe('W38-4.3 · adoptIssuedSession 会话存储边界（未勾选保持登录严禁泄漏至 localStorage）', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('未勾选保持登录（仅 sessionStorage）时调用 adoptIssuedSession 绝不写入 localStorage', async () => {
    const now = Math.floor(Date.now() / 1000);
    const initialSessionToken = makeJwt({ userId: 'plat-1', sessionId: 's-pub', remember: false, iat: now, exp: now + 12 * 3600 });
    const switchedToken = makeJwt({ userId: 'plat-1', sessionId: 's-pub', remember: false, platformCompany: { companyId: 'co-1' }, iat: now, exp: now + 12 * 3600 });

    sessionStorage.setItem('bambook_auth_token', initialSessionToken);
    expect(localStorage.getItem('bambook_auth_token')).toBeNull();

    await auth.adoptIssuedSession(switchedToken, makeUser('plat-1'), 'ticket-1');
    expect(localStorage.getItem('bambook_auth_token')).toBeNull();
    expect(sessionStorage.getItem('bambook_auth_token')).toBe(switchedToken);
    expect(auth.getAuthState().isAuthenticated).toBe(true);
  });

  it('勾选保持登录或令牌显式声明 remember=true 时调用 adoptIssuedSession 同步写入 localStorage 与 sessionStorage', async () => {
    const now = Math.floor(Date.now() / 1000);
    const rememberedToken = makeJwt({ userId: 'plat-2', sessionId: 's-rem', remember: true, iat: now, exp: now + 30 * 86400 });

    await auth.adoptIssuedSession(rememberedToken, makeUser('plat-2'), 'ticket-2');
    expect(localStorage.getItem('bambook_auth_token')).toBe(rememberedToken);
    expect(sessionStorage.getItem('bambook_auth_token')).toBe(rememberedToken);
  });

  it('新签发令牌显式声明 remember=false 时即使 localStorage 曾有旧令牌也一并清理', async () => {
    const now = Math.floor(Date.now() / 1000);
    localStorage.setItem('bambook_auth_token', 'stale-remembered-token');
    const downgradedToken = makeJwt({ userId: 'plat-3', sessionId: 's-down', remember: false, iat: now, exp: now + 12 * 3600 });

    await auth.adoptIssuedSession(downgradedToken, makeUser('plat-3'));
    expect(localStorage.getItem('bambook_auth_token')).toBeNull();
    expect(sessionStorage.getItem('bambook_auth_token')).toBe(downgradedToken);
  });

  it('无 remember 声明的不透明令牌沿用既有 tokenIsRemembered 边界', async () => {
    // 1. 原本未保持登录 → 不写 localStorage
    await auth.adoptIssuedSession('opaque-session-only', makeUser('dev-1'));
    expect(localStorage.getItem('bambook_auth_token')).toBeNull();
    expect(sessionStorage.getItem('bambook_auth_token')).toBe('opaque-session-only');

    // 2. 原本已保持登录 → 保留在 localStorage
    localStorage.setItem('bambook_auth_token', 'prior-remembered');
    await auth.adoptIssuedSession('opaque-remembered', makeUser('dev-2'));
    expect(localStorage.getItem('bambook_auth_token')).toBe('opaque-remembered');
    expect(sessionStorage.getItem('bambook_auth_token')).toBe('opaque-remembered');
  });
});
