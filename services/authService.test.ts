// @vitest-environment jsdom
// authService 模块在浏览器语义下运行（window.location 等），文件级开启 jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

function createStorage() {
  const values = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      values.delete(key);
    }),
    clear: vi.fn(() => {
      values.clear();
    }),
  };
}

describe('authService checkAuth', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
  });

  it('keeps a settled guest screen mounted during a pending focus refresh', async () => {
    const unauthorized = { ok: false, status: 401, text: async () => '{}' };
    let finishRefresh!: (response: typeof unauthorized) => void;
    const fetchSpy = vi.fn().mockResolvedValueOnce(unauthorized)
      .mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
    vi.stubGlobal('fetch', fetchSpy);
    const { checkAuth, getAuthState, subscribe } = await import('./authService');
    expect(getAuthState().isLoading).toBe(true);
    await checkAuth();
    const observer = vi.fn();
    const unsubscribe = subscribe(observer);
    const refresh = checkAuth();
    expect(getAuthState()).toMatchObject({ isLoading: false, isAuthenticated: false });
    expect(observer.mock.calls.every(([state]) => !state.isLoading)).toBe(true);
    finishRefresh(unauthorized);
    await refresh;
    expect(getAuthState()).toMatchObject({ isLoading: false, isAuthenticated: false });
    unsubscribe();
  });

  it('checks the cookie session when no auth token is stored', async () => {
    // PROD 构建语义（vitest 下 DEV 默认 true，stub false 断言生产行为不变）
    vi.stubEnv('DEV', false);
    const fetchSpy = vi.fn(async () => ({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: 'UNAUTHORIZED' }),
    }));
    vi.stubGlobal('fetch', fetchSpy);

    const { checkAuth } = await import('./authService');

    await expect(checkAuth()).resolves.toEqual({
      user: null,
      isLoading: false,
      isAuthenticated: false,
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://bambook.sylway.cloud/api/auth/me',
      expect.objectContaining({
        method: 'GET',
        headers: {},
        credentials: 'include',
      }),
    );
  });

  it('restores the user from an existing cookie session when no local token is stored', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        user: {
          id: 'u-cookie',
          displayName: 'Cookie User',
          email: 'cookie@example.com',
          roles: ['viewer'],
          permissions: ['orders:read'],
          departmentIds: ['company'],
          department: null,
        },
      }),
    })));

    const { checkAuth, getAuthState } = await import('./authService');

    await expect(checkAuth()).resolves.toMatchObject({
      isLoading: false,
      isAuthenticated: true,
      user: { displayName: 'Cookie User' },
    });
    expect(getAuthState().user?.email).toBe('cookie@example.com');
    expect(JSON.parse(localStorage.getItem('bambook_auth_user') || '{}').displayName).toBe('Cookie User');
  });

  it('renders from cached user permissions while refreshing the session in the background', async () => {
    localStorage.setItem('bambook_auth_token', 'token-1');
    localStorage.setItem('bambook_auth_user', JSON.stringify({
      id: 'u1',
      displayName: 'Cached User',
      email: 'cached@example.com',
      roles: ['viewer'],
      permissions: ['relations:read'],
      departmentIds: ['company'],
      department: null,
    }));
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('offline');
    }));

    const { View } = await import('../types');
    const { checkAuth, getAuthState, canAccessView } = await import('./authService');

    expect(getAuthState()).toMatchObject({
      isLoading: false,
      isAuthenticated: true,
      user: { displayName: 'Cached User' },
    });
    expect(canAccessView(View.Relations)).toBe(true);

    await expect(checkAuth()).resolves.toMatchObject({
      isLoading: false,
      isAuthenticated: true,
      user: { displayName: 'Cached User' },
    });
  });

  it('drops the cached user in dev when a session refresh returns 401 (session definitively dead)', async () => {
    localStorage.setItem('bambook_auth_token', 'token-1');
    localStorage.setItem('bambook_auth_user', JSON.stringify({
      id: 'u1',
      displayName: 'Cached User',
      email: 'cached@example.com',
      roles: ['viewer'],
      permissions: ['orders:read'],
      departmentIds: ['company'],
      department: null,
    }));
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: 'UNAUTHORIZED', message: 'Token expired or invalid.' }),
    })));

    const { checkAuth, getAuthState } = await import('./authService');

    await expect(checkAuth()).resolves.toMatchObject({
      isLoading: false,
      isAuthenticated: false,
      user: null,
    });
    expect(getAuthState().isAuthenticated).toBe(false);
  });

  it('logs in against the default cloud API when no endpoint is stored (PROD builds)', async () => {
    vi.stubEnv('DEV', false);
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({
        token: 'token-1',
        user: {
          id: 'u1',
          displayName: 'User One',
          email: 'user@example.com',
          avatarUrl: 'data:image/webp;base64,abc',
          roles: ['owner'],
          departmentIds: ['company'],
          department: null,
        },
      }),
    })));

    const { login } = await import('./authService');
    await login('user@example.com', 'correct-password');

    expect(fetch).toHaveBeenCalledWith(
      'https://bambook.sylway.cloud/api/auth/login',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('defaults login to the local backend in DEV when no endpoint is stored (dev closed loop)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({
        token: 'token-1',
        user: {
          id: 'u1',
          displayName: 'User One',
          email: 'user@example.com',
          roles: ['owner'],
          departmentIds: ['company'],
          department: null,
        },
      }),
    })));

    const { login } = await import('./authService');
    await login('user@example.com', 'correct-password');

    expect(fetch).toHaveBeenCalledWith(
      'http://localhost:8081/api/auth/login',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('updates the cached current user when profile avatar changes', async () => {
    vi.stubEnv('DEV', false);
    localStorage.setItem('bambook_auth_token', 'token-1');
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({
        user: {
          id: 'u1',
          displayName: 'User One',
          email: 'user@example.com',
          avatarUrl: 'data:image/webp;base64,next',
          roles: ['viewer'],
          permissions: ['orders:read'],
          departmentIds: ['company'],
          department: null,
        },
      }),
    })));

    const { updateMyProfile, getAuthState } = await import('./authService');
    const user = await updateMyProfile({ avatarUrl: 'data:image/webp;base64,next' });

    expect(fetch).toHaveBeenCalledWith(
      'https://bambook.sylway.cloud/api/auth/me',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ avatarUrl: 'data:image/webp;base64,next' }),
      }),
    );
    expect(user.avatarUrl).toBe('data:image/webp;base64,next');
    expect(getAuthState().user?.avatarUrl).toBe('data:image/webp;base64,next');
    expect(JSON.parse(localStorage.getItem('bambook_auth_user') || '{}').avatarUrl).toBe('data:image/webp;base64,next');
  });

  it('keeps LAN phone preview login on the default cloud API when no endpoint is stored (PROD builds)', async () => {
    vi.stubEnv('DEV', false);
    // window stub 必须保留 setTimeout/clearTimeout（authService fetchWithTimeout 依赖），
    // 只覆盖 location.hostname 模拟 LAN 手机预览场景
    vi.stubGlobal('window', {
      location: {
        hostname: '192.168.31.46',
      },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({
        token: 'token-1',
        user: {
          id: 'u1',
          displayName: 'User One',
          email: 'user@example.com',
          roles: ['owner'],
          departmentIds: ['company'],
          department: null,
        },
      }),
    })));

    const { login } = await import('./authService');
    await login('user@example.com', 'correct-password');

    expect(fetch).toHaveBeenCalledWith(
      'https://bambook.sylway.cloud/api/auth/login',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('honors stored Cloudflare endpoint for LAN phone preview login', async () => {
    vi.stubGlobal('window', {
      location: {
        hostname: '192.168.31.46',
      },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    localStorage.setItem('panda_system_config', JSON.stringify({
      cloudEndpoint: 'https://jiangsupanda.com/bambook',
    }));
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({
        token: 'token-1',
        user: {
          id: 'u1',
          displayName: 'User One',
          email: 'user@example.com',
          roles: ['owner'],
          departmentIds: ['company'],
          department: null,
        },
      }),
    })));

    const { login } = await import('./authService');
    await login('user@example.com', 'correct-password');

    expect(fetch).toHaveBeenCalledWith(
      'https://jiangsupanda.com/bambook/api/auth/login',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('does not log in against a local database endpoint from stored config (PROD builds)', async () => {
    vi.stubEnv('DEV', false);
    localStorage.setItem('panda_system_config', JSON.stringify({
      cloudEndpoint: 'http://127.0.0.1:8081',
    }));
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({
        token: 'token-1',
        user: {
          id: 'u1',
          displayName: 'User One',
          email: 'user@example.com',
          roles: ['owner'],
          departmentIds: ['company'],
          department: null,
        },
      }),
    })));

    const { login } = await import('./authService');
    await login('user@example.com', 'correct-password');

    expect(fetch).toHaveBeenCalledWith(
      'https://bambook.sylway.cloud/api/auth/login',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('keeps login on an explicitly stored local endpoint in DEV (no remap to production)', async () => {
    localStorage.setItem('panda_system_config', JSON.stringify({
      cloudEndpoint: 'http://127.0.0.1:8081',
    }));
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({
        token: 'token-1',
        user: {
          id: 'u1',
          displayName: 'User One',
          email: 'user@example.com',
          roles: ['owner'],
          departmentIds: ['company'],
          department: null,
        },
      }),
    })));

    const { login } = await import('./authService');
    await login('user@example.com', 'correct-password');

    expect(fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:8081/api/auth/login',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('uses permission scopes to decide whether pages are visible', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({
        token: 'token-1',
        user: {
          id: 'u1',
          displayName: 'User One',
          email: 'user@example.com',
          roles: ['viewer'],
          permissions: ['orders:read', 'products:read'],
          departmentIds: ['company'],
          department: null,
        },
      }),
    })));

    const { View } = await import('../types');
    const { canAccessView, hasPermission, login } = await import('./authService');
    await login('user@example.com', 'correct-password');

    expect(hasPermission('orders:read')).toBe(true);
    expect(hasPermission('ai:chat')).toBe(false);
    expect(canAccessView(View.Orders)).toBe(true);
    expect(canAccessView(View.Assistant)).toBe(false);
    expect(canAccessView(View.AccountSettings)).toBe(true);
    // W-C 真源对齐：SystemSettings 派生 permission: settings:system:read（仅 ADMIN 持有），
    // 普通用户（viewer + orders/products）不再隐式放开
    expect(canAccessView(View.SystemSettings)).toBe(false);
  });

  it.each([
    { grants: ['*'], ceiling: undefined, read: true, write: true },
    { grants: [], ceiling: undefined, read: false, write: false },
    { grants: ['*'], ceiling: [], read: false, write: false },
    { grants: ['*'], ceiling: ['orders:read'], read: true, write: false },
    { grants: ['orders:read'], ceiling: ['*'], read: true, write: false },
    { grants: [], ceiling: ['*'], read: false, write: false },
  ])('uses current grants intersected with the session ceiling even for an owner: $grants / $ceiling', async ({ grants, ceiling, read, write }) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => JSON.stringify({
      token: 'private-test-credential', user: { id: 'u-owner', displayName: 'Owner', email: 'owner@acceptance.invalid',
        roles: ['owner'], permissions: grants, ...(ceiling === undefined ? {} : { permissionCeiling: ceiling }), departmentIds: [], department: null },
    }) })));
    const { login, hasPermission } = await import('./authService');
    await login('owner@acceptance.invalid', 'test-password');
    expect(hasPermission('orders:read')).toBe(read);
    expect(hasPermission('orders:write')).toBe(write);
    expect(hasPermission('orders:write', 'orders:read')).toBe(read || write);
  });

  it('does not grant AI access from legacy role fallback when auth responses omit permissions', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({
        token: 'token-1',
        user: {
          id: 'u1',
          displayName: 'User One',
          email: 'user@example.com',
          roles: ['viewer'],
          departmentIds: ['company'],
          department: null,
        },
      }),
    })));

    const { View } = await import('../types');
    const { canAccessView, login } = await import('./authService');
    await login('user@example.com', 'correct-password');

    expect(canAccessView(View.Assistant)).toBe(false);
    expect(canAccessView(View.Products)).toBe(true);
  });

  it('retries transient 503/502/504 responses on /auth/me with backoff and recovers cookie session', async () => {
    vi.useFakeTimers();
    try {
      const fetchSpy = vi.fn()
        .mockResolvedValueOnce({ ok: false, status: 503, text: async () => JSON.stringify({ error: 'SERVICE_UNAVAILABLE' }) })
        .mockResolvedValueOnce({ ok: false, status: 502, text: async () => '<html>Bad Gateway</html>' })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            user: {
              id: 'u-recovered',
              displayName: 'Recovered User',
              email: 'recovered@example.com',
              roles: ['viewer'],
              permissions: ['orders:read'],
              departmentIds: ['company'],
              department: null,
            },
          }),
        });
      vi.stubGlobal('fetch', fetchSpy);

      const { checkAuth, getAuthState } = await import('./authService');
      const pending = checkAuth();

      // 首次请求立即发出
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // 500ms 后发起第一次重试
      await vi.advanceTimersByTimeAsync(500);
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      // 再过 1000ms 发起第二次重试并恢复会话
      await vi.advanceTimersByTimeAsync(1000);
      const state = await pending;
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(state).toMatchObject({
        isLoading: false,
        isAuthenticated: true,
        user: { id: 'u-recovered', displayName: 'Recovered User' },
      });
      expect(getAuthState().isAuthenticated).toBe(true);
      expect(JSON.parse(localStorage.getItem('bambook_auth_user') || '{}').id).toBe('u-recovered');
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries network blips on cookie-only /auth/me without falling back to credentials: omit', async () => {
    vi.useFakeTimers();
    try {
      const fetchSpy = vi.fn()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            user: {
              id: 'u-cookie-retry',
              displayName: 'Cookie Retry',
              email: 'cookie-retry@example.com',
              roles: ['viewer'],
              permissions: ['orders:read'],
              departmentIds: ['company'],
              department: null,
            },
          }),
        });
      vi.stubGlobal('fetch', fetchSpy);

      const { checkAuth } = await import('./authService');
      const pending = checkAuth();
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(500);
      const state = await pending;

      expect(state.isAuthenticated).toBe(true);
      expect(state.user?.id).toBe('u-cookie-retry');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy.mock.calls.every(([, init]: any) => init.credentials === 'include')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears both bambook_auth_token and bambook_auth_user on definitive 401 without retrying', async () => {
    localStorage.setItem('bambook_auth_token', 'stale-local-token');
    sessionStorage.setItem('bambook_auth_token', 'stale-session-token');
    localStorage.setItem('bambook_auth_user', JSON.stringify({
      id: 'u-stale',
      displayName: 'Stale User',
      email: 'stale@example.com',
      roles: ['viewer'],
      permissions: ['orders:read'],
      departmentIds: ['company'],
      department: null,
    }));
    const fetchSpy = vi.fn(async () => ({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: 'UNAUTHORIZED' }),
    }));
    vi.stubGlobal('fetch', fetchSpy);

    const { checkAuth, getAuthState } = await import('./authService');
    const state = await checkAuth();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(state).toEqual({ user: null, isLoading: false, isAuthenticated: false });
    expect(getAuthState().isAuthenticated).toBe(false);
    expect(localStorage.getItem('bambook_auth_token')).toBeNull();
    expect(sessionStorage.getItem('bambook_auth_token')).toBeNull();
    expect(localStorage.getItem('bambook_auth_user')).toBeNull();
  });

  it('renews cookie-only sessions via /auth/refresh with throttling and deduplication', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-11T00:00:00Z'));
      let refreshCalls = 0;
      const fetchSpy = vi.fn(async (url: string, init: RequestInit = {}) => {
        if (url.endsWith('/auth/me')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              user: {
                id: 'u-cookie',
                displayName: 'Cookie User',
                email: 'cookie@example.com',
                roles: ['viewer'],
                permissions: ['orders:read'],
                departmentIds: ['company'],
                department: null,
              },
            }),
          };
        }
        if (url.endsWith('/auth/refresh')) {
          refreshCalls += 1;
          expect(init.credentials).toBe('include');
          expect(new Headers(init.headers).has('Authorization')).toBe(false);
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ ok: true, logoutTicket: 'ticket-renewed' }),
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      });
      vi.stubGlobal('fetch', fetchSpy);

      const { checkAuth, renewSessionIfDue, getAuthState } = await import('./authService');
      await checkAuth();
      expect(getAuthState().isAuthenticated).toBe(true);
      expect(localStorage.getItem('bambook_auth_token')).toBeNull();

      // 并发调用只发一次 /auth/refresh
      const [first, second] = await Promise.all([renewSessionIfDue(), renewSessionIfDue()]);
      expect(first).toBe(true);
      expect(second).toBe(true);
      expect(refreshCalls).toBe(1);

      // 周期内（未满 6 小时）节流不重复触发
      await vi.advanceTimersByTimeAsync(2 * 3600 * 1000);
      expect(await renewSessionIfDue()).toBe(false);
      expect(refreshCalls).toBe(1);

      // 超过 6 小时后再次滑动续签
      await vi.advanceTimersByTimeAsync(4 * 3600 * 1000 + 1000);
      expect(await renewSessionIfDue()).toBe(true);
      expect(refreshCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps cookie-only session intact on transient 503 refresh failure with cooldown, and clears on 401', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-11T00:00:00Z'));
      let meStatus = 200;
      let refreshStatus = 503;
      let refreshCalls = 0;
      const fetchSpy = vi.fn(async (url: string) => {
        if (url.endsWith('/auth/me')) {
          if (meStatus === 200) {
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify({
                user: {
                  id: 'u-cookie',
                  displayName: 'Cookie User',
                  email: 'cookie@example.com',
                  roles: ['viewer'],
                  permissions: ['orders:read'],
                  departmentIds: ['company'],
                  department: null,
                },
              }),
            };
          }
          return { ok: false, status: 401, text: async () => JSON.stringify({ error: 'UNAUTHORIZED' }) };
        }
        if (url.endsWith('/auth/refresh')) {
          refreshCalls += 1;
          return { ok: false, status: refreshStatus, text: async () => JSON.stringify({ error: refreshStatus === 401 ? 'SESSION_REVOKED' : 'SERVICE_UNAVAILABLE' }) };
        }
        throw new Error(`Unexpected URL: ${url}`);
      });
      vi.stubGlobal('fetch', fetchSpy);

      const { checkAuth, renewSessionIfDue, getAuthState } = await import('./authService');
      await checkAuth();
      expect(getAuthState().isAuthenticated).toBe(true);

      // 503 失败不踢出登录态，并进入冷却
      expect(await renewSessionIfDue()).toBe(false);
      expect(refreshCalls).toBe(1);
      expect(getAuthState().isAuthenticated).toBe(true);

      // 冷却期内（< 5 分钟）不重复发请求
      await vi.advanceTimersByTimeAsync(60 * 1000);
      expect(await renewSessionIfDue()).toBe(false);
      expect(refreshCalls).toBe(1);

      // 冷却过后服务端确切返回 401 → 触发 checkAuth 清理状态与缓存
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      refreshStatus = 401;
      meStatus = 401;
      expect(await renewSessionIfDue()).toBe(false);
      expect(refreshCalls).toBe(2);
      expect(getAuthState().isAuthenticated).toBe(false);
      expect(localStorage.getItem('bambook_auth_user')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips redundant AUTH_SIGNED_OUT_KEY writes when the stored value is unchanged during login and silent renewal', async () => {
    const jwtLike = (claims: Record<string, unknown>) =>
      ['e30', btoa(JSON.stringify(claims)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'), 'sig'].join('.');
    const now = Math.floor(Date.now() / 1000);
    const oldToken = jwtLike({ userId: 'u-sync', sessionId: 's-sync', iat: now - 2 * 86400, exp: now + 28 * 86400 });
    const renewedToken = jwtLike({ userId: 'u-sync', sessionId: 's-sync', iat: now, exp: now + 30 * 86400 });
    const userPayload = {
      id: 'u-sync',
      displayName: 'Sync User',
      email: 'sync@example.com',
      roles: ['viewer'],
      permissions: ['orders:read'],
      departmentIds: ['company'],
      department: null,
    };
    const fetchSpy = vi.fn(async (url: string) => {
      if (url.endsWith('/auth/login')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ user: userPayload, token: oldToken }) };
      }
      if (url.endsWith('/auth/refresh')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, token: renewedToken }) };
      }
      if (url.endsWith('/auth/logout')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, revokedSession: true }) };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchSpy);

    const setItemSpy = localStorage.setItem as unknown as ReturnType<typeof vi.fn>;
    const signedOutWrites = () => setItemSpy.mock.calls.filter(([key]) => key === 'bambook_auth_signed_out');

    const { login, logout, renewSessionIfDue } = await import('./authService');

    // 首次登录：此前无退出标记，不应触发多余的 bambook_auth_signed_out 写入
    await login('sync@example.com', 'password', undefined, 'company', true);
    expect(signedOutWrites()).toHaveLength(0);

    // 静默续签写入新 token：bambook_auth_signed_out 未变，跳过写入避免多余 storage 事件
    expect(await renewSessionIfDue()).toBe(true);
    expect(signedOutWrites()).toHaveLength(0);

    // 显式退出登录：写入 pending → confirmed
    await logout();
    const afterLogoutCount = signedOutWrites().length;
    expect(afterLogoutCount).toBeGreaterThanOrEqual(2);

    // 退出后重新登录：清除退出标记写一次 '{}'
    await login('sync@example.com', 'password', undefined, 'company', true);
    expect(signedOutWrites()).toHaveLength(afterLogoutCount + 1);
    expect(localStorage.getItem('bambook_auth_signed_out')).toBe('{}');

    // 随后再次静默续签：存储值已为 '{}'，不再重复写入
    expect(await renewSessionIfDue()).toBe(true);
    expect(signedOutWrites()).toHaveLength(afterLogoutCount + 1);
  });

  it('never leaks raw gateway HTML or English HTTP fallback messages from changePassword / changeEmail', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 502,
        text: async () => '<html><head><title>502 Bad Gateway</title></head><body>nginx/1.24</body></html>',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => '{}',
      }));

    const { changePassword } = await import('./authService');
    await expect(changePassword('OldPass1', 'NewPass22')).rejects.toThrow('服务暂时异常（HTTP 502），请稍后重试');
    try {
      await changePassword('OldPass1', 'NewPass22');
      expect.unreachable();
    } catch (err: any) {
      expect(err.message).toBe('密码修改失败（HTTP 500），请稍后重试');
      expect(err.message).not.toContain('Password change failed');
      expect(err.message).not.toContain('<html>');
    }
  });

  it('falls back gracefully when localStorage.getItem("cloudEndpoint") throws', async () => {
    vi.stubEnv('DEV', false);
    const getItemSpy = localStorage.getItem as unknown as ReturnType<typeof vi.fn>;
    getItemSpy.mockImplementation((key: string) => {
      if (key === 'cloudEndpoint') throw new Error('SecurityError');
      return null;
    });

    const { getAuthApiBase } = await import('./authService');
    expect(getAuthApiBase()).toBe('https://bambook.sylway.cloud/api');
  });

  it('attaches timeout AbortSignal to public auth endpoints', async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ message: 'ok', cooldownMs: 60000, transport: 'smtp', user: { id: 'u1' }, companies: [] }),
    }));
    vi.stubGlobal('fetch', fetchSpy);

    const { sendVerificationCode, register, registerCompany, searchRegistrationCompanies } = await import('./authService');
    await sendVerificationCode('user@example.test');
    await register({ email: 'user@example.test', password: 'pw', displayName: 'User', code: '123456' });
    await registerCompany({ email: 'admin@example.test', password: 'pw', displayName: 'Admin', code: '123456', companyName: 'Test Co' });
    const caller = new AbortController();
    await searchRegistrationCompanies('Test', caller.signal);

    expect(fetchSpy).toHaveBeenCalledTimes(4);
    for (const call of fetchSpy.mock.calls as Array<[string, RequestInit]>) {
      expect(call[1]?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('does not overwrite a newer session token when changePassword or changeEmail resolves late', async () => {
    const deferreds: Array<(res: any) => void> = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.endsWith('/auth/login')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            token: 'new-session-token',
            user: {
              id: 'u-new',
              displayName: 'New User',
              email: 'new@example.test',
              roles: ['viewer'],
              permissions: ['orders:read'],
              departmentIds: [],
              department: null,
            },
          }),
        });
      }
      return new Promise(resolve => deferreds.push(resolve));
    }));

    const auth = await import('./authService');
    sessionStorage.setItem('bambook_auth_token', 'old-session-token');
    const pwPromise = auth.changePassword('old', 'new');
    await auth.login('new@example.test', 'pw', undefined, 'company', true);
    deferreds[0]({ ok: true, status: 200, text: async () => JSON.stringify({ token: 'stale-pw-token', logoutTicket: 'stale.ticket' }) });
    await pwPromise;
    expect(localStorage.getItem('bambook_auth_token')).toBe('new-session-token');
    expect(sessionStorage.getItem('bambook_auth_token')).toBe('new-session-token');

    const emailPromise = auth.changeEmail('pw', 'changed@example.test', '123456');
    await auth.login('new@example.test', 'pw', undefined, 'company', true);
    deferreds[1]({ ok: true, status: 200, text: async () => JSON.stringify({ token: 'stale-email-token', email: 'changed@example.test' }) });
    await emailPromise;
    expect(localStorage.getItem('bambook_auth_token')).toBe('new-session-token');
    expect(sessionStorage.getItem('bambook_auth_token')).toBe('new-session-token');
  });

  it('guards devLoginAs outside DEV and validates user before storing logoutTicket in adoptIssuedSession', async () => {
    vi.stubEnv('DEV', false);
    const auth = await import('./authService');
    await expect(auth.devLoginAs('tok', {
      id: 'u1', displayName: 'U', email: 'u@example.test', roles: ['viewer'], permissions: [], departmentIds: [], department: null,
    })).rejects.toThrow('仅开发环境');

    await expect(auth.adoptIssuedSession('tok', null as any, 'purpose.logout.bad')).rejects.toThrow('缺少有效用户');
    expect(sessionStorage.getItem('bambook_auth_token')).toBeNull();
    expect(sessionStorage.getItem('bambook_logout_active:' + encodeURIComponent(auth.getAuthApiBase()) + ':')).toBeNull();
  });

  it('throttles cookie-only renewals across tabs with separate lease vs failure cooldown, handles clock rollback, and degrades when storage throws', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-19T00:00:00Z'));
      let refreshCalls = 0;
      let refreshMode: 'throw' | '503' | 'ok' = 'throw';
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.endsWith('/auth/me')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              user: { id: 'u-tab', displayName: 'Tab User', email: 'tab@example.com', roles: ['viewer'], permissions: [], departmentIds: [], department: null },
            }),
          };
        }
        if (url.endsWith('/auth/refresh')) {
          refreshCalls += 1;
          if (refreshMode === 'throw') throw new TypeError('network offline');
          if (refreshMode === '503') return { ok: false, status: 503, text: async () => JSON.stringify({ error: 'TEMP' }) };
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
        }
        throw new Error(`Unexpected URL: ${url}`);
      }));

      const auth = await import('./authService');
      await auth.checkAuth();
      const base = auth.getAuthApiBase();

      // 1. 网络异常/tab 崩溃只保留 30s 在途租约，不锁死 5 分钟
      expect(await auth.renewSessionIfDue()).toBe(false);
      expect(refreshCalls).toBe(1);
      expect(JSON.parse(localStorage.getItem('bambook_auth_cookie_renew_attempt_at') || '{}')[base]).toMatchObject({ kind: 'lease' });
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await auth.renewSessionIfDue()).toBe(false);
      expect(refreshCalls).toBe(1);
      await vi.advanceTimersByTimeAsync(16_000);
      refreshMode = '503';
      expect(await auth.renewSessionIfDue()).toBe(false);
      expect(refreshCalls).toBe(2);
      // 明确 503 才进入 5 分钟失败冷却
      expect(JSON.parse(localStorage.getItem('bambook_auth_cookie_renew_attempt_at') || '{}')[base]).toMatchObject({ kind: 'failure' });

      // 2. 冷却期内节流；时钟回拨（now < lastAttempt）时不永久锁死
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await auth.renewSessionIfDue()).toBe(false);
      expect(refreshCalls).toBe(2);
      vi.setSystemTime(new Date('2026-12-18T23:00:00Z'));
      refreshMode = 'ok';
      expect(await auth.renewSessionIfDue()).toBe(true);
      expect(refreshCalls).toBe(3);
      // 续签成功后写入 { at, userId } 并清理 attemptAt
      expect(JSON.parse(localStorage.getItem('bambook_auth_cookie_renewed_at') || '{}')[base]).toMatchObject({ userId: 'u-tab' });
      expect(JSON.parse(localStorage.getItem('bambook_auth_cookie_renew_attempt_at') || '{}')[base]).toBeUndefined();

      // 3. 损坏 JSON 不阻塞 clearCookieRenewState 清理
      localStorage.setItem('bambook_auth_cookie_renewed_at', '{bad-json');
      localStorage.setItem('bambook_auth_cookie_renew_attempt_at', JSON.stringify({ [base]: { at: Date.now(), kind: 'failure' } }));
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.endsWith('/auth/me')) return { ok: false, status: 401, text: async () => JSON.stringify({ error: 'UNAUTHORIZED' }) };
        throw new Error(`Unexpected URL: ${url}`);
      }));
      await auth.checkAuth();
      expect(localStorage.getItem('bambook_auth_cookie_renewed_at')).toBeNull();
      expect(JSON.parse(localStorage.getItem('bambook_auth_cookie_renew_attempt_at') || '{}')[base]).toBeUndefined();

      // 4. localStorage 异常时仍降级使用内存态，不抛错
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.endsWith('/auth/me')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              user: { id: 'u-tab', displayName: 'Tab User', email: 'tab@example.com', roles: ['viewer'], permissions: [], departmentIds: [], department: null },
            }),
          };
        }
        if (url.endsWith('/auth/refresh')) {
          refreshCalls += 1;
          return { ok: false, status: 503, text: async () => JSON.stringify({ error: 'TEMP' }) };
        }
        throw new Error(`Unexpected URL: ${url}`);
      }));
      await auth.checkAuth();
      (localStorage.getItem as any).mockImplementation(() => { throw new Error('SecurityError'); });
      (localStorage.setItem as any).mockImplementation(() => { throw new Error('QuotaExceededError'); });
      expect(await auth.renewSessionIfDue()).toBe(false);
      expect(refreshCalls).toBe(4);
      expect(await auth.renewSessionIfDue()).toBe(false);
      expect(refreshCalls).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('guards cookie-only 401 against cross-account records and prevents concurrent refresh/checkAuth storms on both JWT and cookie 401', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-19T00:00:00Z'));
      let meCalls = 0;
      let refreshCalls = 0;
      let meStatus = 200;
      let onRefresh: (() => void) | null = null;
      let resolveDelayedMe!: (v: any) => void;
      let blockNextMe = false;

      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.endsWith('/auth/me')) {
          meCalls += 1;
          if (blockNextMe) {
            blockNextMe = false;
            return new Promise(resolve => { resolveDelayedMe = resolve; });
          }
          if (meStatus === 200) {
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify({
                user: { id: 'u-race', displayName: 'Race User', email: 'race@example.com', roles: ['viewer'], permissions: [], departmentIds: [], department: null },
              }),
            };
          }
          return { ok: false, status: 401, text: async () => JSON.stringify({ error: 'UNAUTHORIZED' }) };
        }
        if (url.endsWith('/auth/refresh')) {
          refreshCalls += 1;
          onRefresh?.();
          return { ok: false, status: 401, text: async () => JSON.stringify({ error: 'ROTATED' }) };
        }
        throw new Error(`Unexpected URL: ${url}`);
      }));

      const auth = await import('./authService');
      await auth.checkAuth();
      const base = auth.getAuthApiBase();
      expect(meCalls).toBe(1);

      // 场景 1：同账号在 60s 窗口内完成续签 → 401 跳过 checkAuth 保留登录态
      onRefresh = () => {
        localStorage.setItem('bambook_auth_cookie_renewed_at', JSON.stringify({ [base]: { at: Date.now(), userId: 'u-race' } }));
      };
      expect(await auth.renewSessionIfDue()).toBe(false);
      expect(refreshCalls).toBe(1);
      expect(meCalls).toBe(1);
      expect(auth.getAuthState().isAuthenticated).toBe(true);

      // 场景 2：跨账号续签记录（userId 不同）→ 冷却结束后不误跳过，必须触发 checkAuth 踢出假登录态
      localStorage.removeItem('bambook_auth_cookie_renewed_at');
      localStorage.removeItem('bambook_auth_cookie_renew_attempt_at');
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      onRefresh = () => {
        localStorage.setItem('bambook_auth_cookie_renewed_at', JSON.stringify({ [base]: { at: Date.now(), userId: 'u-other' } }));
      };
      blockNextMe = true;
      meStatus = 401;
      const cookieRenewPromise = auth.renewSessionIfDue();
      await vi.waitFor(() => expect(meCalls).toBe(2));
      expect(refreshCalls).toBe(2);

      // checkAuth 挂起期间二次调用不得再发 /auth/refresh 或第 2 次 /auth/me
      const cookieSecond = auth.renewSessionIfDue();
      expect(cookieSecond).not.toBe(cookieRenewPromise);
      await expect(cookieSecond).resolves.toBe(false);
      expect(refreshCalls).toBe(2);
      expect(meCalls).toBe(2);

      resolveDelayedMe({ ok: false, status: 401, text: async () => JSON.stringify({ error: 'UNAUTHORIZED' }) });
      await expect(cookieRenewPromise).resolves.toBe(false);
      expect(auth.getAuthState().isAuthenticated).toBe(false);

      // 场景 3：JWT 分支 401 后 checkAuth 挂起期间，二次调用不得再发第 2 次 /auth/refresh 或第 2 次 /auth/me
      const nowSec = Math.floor(Date.now() / 1000);
      const agingJwt = ['e30', btoa(JSON.stringify({ userId: 'u-jwt', iat: nowSec - 2 * 86400, exp: nowSec + 28 * 86400 })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'), 'sig'].join('.');
      onRefresh = null;
      refreshCalls = 0;
      meCalls = 0;
      await auth.adoptIssuedSession(agingJwt, {
        id: 'u-jwt', displayName: 'JWT User', email: 'jwt@example.com', roles: ['viewer'], permissions: [], departmentIds: [], department: null,
      });
      blockNextMe = true;
      const jwtRenewPromise = auth.renewSessionIfDue();
      await vi.waitFor(() => expect(meCalls).toBe(1));
      expect(refreshCalls).toBe(1);

      const jwtSecond = auth.renewSessionIfDue();
      expect(jwtSecond).not.toBe(jwtRenewPromise);
      await expect(jwtSecond).resolves.toBe(false);
      expect(refreshCalls).toBe(1);
      expect(meCalls).toBe(1);

      resolveDelayedMe({ ok: false, status: 401, text: async () => JSON.stringify({ error: 'UNAUTHORIZED' }) });
      await expect(jwtRenewPromise).resolves.toBe(false);
      expect(auth.getAuthState().isAuthenticated).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
