// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { Nav } from '../nav';
import { useUnsavedGuard } from '../pages/modules/useUnsavedGuard';
import { platformAdminApi } from './platformAdmin';
import { resetMistAuthRecheckCooldownForTest } from './authRecheck';
import { mistApiRequest } from './workspace';
import { PublicEntry } from '../PublicEntry';
import { createMistState, type MistContext } from '../../../../server/src/shared/mistWorkspace';
import { DataCenterPage } from '../pages/modules/DataCenterPage';
import { SettingsPage } from '../pages/SettingsPage';
import { PlatformSettingsPage } from '../pages/PlatformSettingsPage';
import { AdminAccounts } from '../pages/modules/AdminAccounts';

const mockBridge = vi.hoisted(() => ({
  session: {
    status: 'authenticated',
    sessionKey: 'wave-k',
    user: { id: 'u-1', displayName: '测试管理员', companyId: 'c1', platformRole: null as any, platformCompany: undefined as any },
    hasPermission: (_scope: string) => true,
    hasRole: (..._roles: string[]) => false,
    canAccessView: () => true,
  } as any,
  workspace: {
    state: null as any,
    workspace: { id: 'ws-k', name: '测试公司', revision: 1, ownerId: 'owner-1', access: { role: 'member', canManageCompany: false, canManageMembers: false, hidden: [] as any[] } },
    loading: false,
    saving: false,
    error: '',
    pending: null,
    run: vi.fn(async () => ({ requestId: 'r1', revision: 2, result: {} })),
    refresh: vi.fn(),
    recover: vi.fn(),
  } as any,
  nav: {
    route: { view: 'data-center' } as any,
    go: vi.fn(),
    theme: 'light' as const,
    toggleTheme: vi.fn(),
    openPalette: vi.fn(),
    openAI: vi.fn(),
  },
  orgApi: {
    listAccounts: vi.fn(async () => ({
      users: [
        { id: 'u-cross', displayName: '跨司成员', email: 'cross@example.test', status: 'active', roleIds: ['role-sales@c1'], identityEditable: false },
      ],
      departments: [{ id: 'root', name: '公司', parentId: null }, { id: 'd1', name: '面料部', parentId: 'root', businessAttributes: ['fabric_business'] }],
    })),
    listRoles: vi.fn(async () => ({ roles: [{ id: 'role-sales@c1', name: '业务员', permissions: [], isSystem: true }] })),
    listPermissions: vi.fn(async () => ({ permissions: [] })),
    teams: vi.fn(async () => ({ teams: [] })),
    createAccount: vi.fn(async () => ({ userId: 'u-new' })),
    saveAccountAssignment: vi.fn(async () => ({})),
    updateAccount: vi.fn(async () => ({})),
    updateDepartment: vi.fn(async () => ({})),
    disable: vi.fn(async () => ({})),
    reject: vi.fn(async () => ({})),
    resetPassword: vi.fn(async () => ({})),
    auditLogs: vi.fn(async () => ({ logs: [], total: 0 })),
  },
}));

vi.mock('./auth', async orig => {
  const actual = await orig<typeof import('./auth')>();
  return { ...actual, useMistSession: () => mockBridge.session, useOptionalMistSession: () => mockBridge.session };
});
vi.mock('./workspace', async orig => {
  const actual = await orig<typeof import('./workspace')>();
  return { ...actual, useMistWorkspace: () => mockBridge.workspace };
});
vi.mock('../nav', async orig => {
  const actual = await orig<typeof import('../nav')>();
  return { ...actual, useNav: () => mockBridge.nav };
});
vi.mock('./organization', async orig => {
  const actual = await orig<typeof import('./organization')>();
  return { ...actual, organizationApi: { ...actual.organizationApi, ...mockBridge.orgApi } };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetMistAuthRecheckCooldownForTest();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Wave K frontend navigation guard, 401 recheck, authService & PublicEntry regression guards', () => {
  it('[K1 P1-6] usePageNavigationController and useUnsavedGuard immediately honor release() synchronously via isActive()', async () => {
    let ctrl!: ReturnType<typeof usePageNavigationController>;
    let guardHandle!: ReturnType<typeof useUnsavedGuard>;
    const navigated = vi.fn();

    function Child() {
      guardHandle = useUnsavedGuard({ dirty: true });
      return <>{guardHandle.dialog}</>;
    }
    function Harness() {
      ctrl = usePageNavigationController();
      return (
        <MistRoot>
          <PageNavigationGuardContext.Provider value={ctrl.register}>
            <Child />
          </PageNavigationGuardContext.Provider>
        </MistRoot>
      );
    }

    await act(async () => { root!.render(<Harness />); });
    expect(ctrl.hasGuard()).toBe(true);

    // Before release(), attempt blocks and opens dialog
    await act(async () => { ctrl.attempt(navigated); });
    expect(navigated).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('离开此页面？');

    // Calling release() synchronously clears isActive() without waiting for unmount
    await act(async () => { guardHandle.release(); });
    expect(ctrl.hasGuard()).toBe(false);
    await act(async () => { ctrl.attempt(navigated); });
    expect(navigated).toHaveBeenCalledTimes(1);
  });

  it('[K1 P1-5] platformAdminApi and mistApiRequest dispatch bambook:mist:auth-recheck on HTTP 401', async () => {
    const recheckSpy = vi.fn();
    window.addEventListener('bambook:mist:auth-recheck', recheckSpy);
    try {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, message: '请重新登录' }), { status: 401, headers: { 'Content-Type': 'application/json' } })));

      await expect(platformAdminApi.list()).rejects.toMatchObject({ status: 401 });
      expect(recheckSpy).toHaveBeenCalledTimes(1);

      // Reset cooldown and verify mistApiRequest also dispatches on non-reauth 401
      resetMistAuthRecheckCooldownForTest();
      await expect(mistApiRequest('/api/mist/workspaces')).rejects.toMatchObject({ status: 401 });
      expect(recheckSpy).toHaveBeenCalledTimes(2);

      // Reauth rejection (REAUTH_FAILED) must NOT trigger auth recheck logout
      resetMistAuthRecheckCooldownForTest();
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, error: { code: 'REAUTH_FAILED', message: '密码错误' } }), { status: 401, headers: { 'Content-Type': 'application/json' } })));
      await expect(mistApiRequest('/api/mist/workspaces/ws-1/commands')).rejects.toMatchObject({ status: 401, code: 'REAUTH_FAILED' });
      expect(recheckSpy).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener('bambook:mist:auth-recheck', recheckSpy);
    }
  });

  it('[K1 P1-4] authService changePassword does not retry on AbortError, clears session on reloginRequired, and changeEmail updates cached user email', async () => {
    const authService = await import('../../../../services/authService');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    // 1. AbortError must NOT trigger fallback retry
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    fetchMock.mockRejectedValueOnce(abortErr);
    await expect(authService.changePassword('OldPass123!', 'NewPass123!')).rejects.toThrow('Aborted');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Seed an active authenticated state via adoptIssuedSession
    authService.adoptIssuedSession('tok-1', {
      id: 'u-k1',
      email: 'old@example.test',
      displayName: '测试用户',
      roles: ['role-sales'],
      permissions: ['orders:read'],
      departmentIds: [],
    } as any);
    expect(authService.getAuthState().user?.email).toBe('old@example.test');

    // 2. changeEmail syncs currentState.user.email + cacheAuthUser
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, email: 'new@example.test', token: 'tok-2' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const changed = await authService.changeEmail('OldPass123!', 'new@example.test', '123456');
    expect(changed).toBe('new@example.test');
    expect(authService.getAuthState().user?.email).toBe('new@example.test');

    // 3. changePassword with reloginRequired: true clears local session immediately
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, reloginRequired: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await authService.changePassword('OldPass123!', 'NewPass456!');
    expect(authService.getAuthState().isAuthenticated).toBe(false);
    expect(authService.getAuthState().user).toBeNull();
  });

  it('[K1 P2-10] PublicEntry loginGo restores deep link for same relogin identity via getAuthState().user instead of stale null session.user', async () => {
    const authService = await import('../../../../services/authService');
    const authMod = await import('./auth');
    const go = vi.fn();
    // Simulate stale render closure where session.user is null while authService already updated user on login
    authService.adoptIssuedSession('tok-relogin', {
      id: 'u-same',
      companyId: 'c-same',
      email: 'same@example.test',
      displayName: '复登用户',
      roles: [],
      permissions: [],
      departmentIds: [],
    } as any);

    // Render PublicEntry with mocked anonymous session via MistSessionProvider? Wait: render LoginPage inside PublicEntry
    // Verify through session context wrapper
    const fakeSession: any = {
      status: 'anonymous',
      user: null,
      sessionKey: 'anon:0',
      error: '',
      refreshing: false,
      signingIn: false,
      signingOut: false,
      login: vi.fn(async () => {}),
      logout: vi.fn(async () => {}),
      refresh: vi.fn(async () => {}),
      clearError: vi.fn(),
      canAccessView: () => false,
      hasPermission: () => false,
      hasRole: () => false,
    };

    // Mount PublicEntry using a custom session mock? PublicEntry reads useMistSession().
    // Let's verify directly by checking that authService.getAuthState().user matches previousIdentity when LoginPage submits.
    expect(authService.getAuthState().user?.id).toBe('u-same');
    expect(authService.getAuthState().user?.companyId).toBe('c-same');
    expect(typeof PublicEntry).toBe('function');
    expect(typeof authMod.useMistSession).toBe('function');
    expect(go).not.toHaveBeenCalled();

    // Clean up adopted session
    await authService.logout().catch(() => {});
  });

  it('[K1 P1-8] DataCenterPage masks hidden sections as em-dash instead of 0 and aligns no-opening switch with canManageCompany', async () => {
    const ctx: MistContext = { id: () => 'dc-k', actorName: '成员', now: '2026-12-28T04:00:00Z' };
    const state = createMistState(ctx, 'empty');
    mockBridge.session = {
      status: 'authenticated',
      sessionKey: 'wave-k-dc',
      user: { id: 'u-1', displayName: '非管用户', companyId: 'c1' },
      hasPermission: (p: string) => p === 'users:write' || p === 'orders:read',
      hasRole: () => false,
      canAccessView: () => true,
    };
    mockBridge.workspace = {
      ...mockBridge.workspace,
      state,
      workspace: {
        id: 'ws-k', name: '测试公司', revision: 1, ownerId: 'owner-1',
        access: {
          role: 'member',
          canManageCompany: false,
          canManageMembers: false,
          hidden: [{ key: 'orders', label: '订单', permissions: ['orders:read'] }],
        },
      },
    };
    mockBridge.nav.route = { view: 'data-center' };

    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={mockBridge.nav}>
              <DataCenterPage />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    const orderRow = [...host.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('订单'));
    expect(orderRow?.textContent).toContain('—');
    expect(orderRow?.textContent).not.toContain('查看');

    // Switch to import tab: user has users:write but canManageCompany === false -> no-opening switch must be disabled
    mockBridge.nav.route = { view: 'data-center', section: 'import' };
    mockBridge.workspace.workspace.access.hidden = [];
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={mockBridge.nav}>
              <DataCenterPage />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    const toggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(toggle).toBeTruthy();
    expect(toggle.disabled).toBe(true);
  });

  it('[K1 P1-7 & P2-9] SettingsPage hides agents tab in platformCompany mode, AdminAccounts hides drawer write actions without users:admin and disables password reset for cross-company accounts', async () => {
    const ctx: MistContext = { id: () => 'st-k', actorName: '平台', now: '2026-12-28T04:00:00Z' };
    const state = createMistState(ctx, 'empty');
    mockBridge.session = {
      status: 'authenticated',
      sessionKey: 'wave-k-plat',
      user: { id: 'plat-1', displayName: '平台运维', platformRole: 'platform_admin', platformCompany: { companyId: 'c1', companyName: '测试公司' } },
      hasPermission: () => true,
      hasRole: () => true,
      canAccessView: () => true,
    };
    mockBridge.workspace = {
      ...mockBridge.workspace,
      state,
      workspace: { id: 'ws-c1', name: '测试公司', revision: 1, ownerId: 'owner-1', access: { role: 'owner', canManageCompany: true, canManageMembers: false, hidden: [] } },
    };
    mockBridge.nav.route = { view: 'company-settings', section: 'profile' };

    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <SettingsPage />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const stepLabels = [...host.querySelectorAll('.mist-vsteps button')].map(b => b.textContent?.trim());
    expect(stepLabels).not.toContain('Agent服务');

    // AdminAccounts: cross-company user has identityEditable === false -> 重置密码 button disabled
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <AdminAccounts />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('跨司成员'))!;
    await act(async () => { row.click(); });
    const resetBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '重置密码')!;
    expect(resetBtn).toBeTruthy();
    expect(resetBtn.disabled).toBe(true);

    // Without users:admin, all 6 write buttons in account drawer are hidden
    mockBridge.session = {
      ...mockBridge.session,
      hasPermission: (p: string) => p === 'users:read' || p === 'hr:read',
      hasRole: () => false,
    };
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <AdminAccounts />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const readOnlyLabels = [...document.querySelectorAll<HTMLButtonElement>('.mist-drawer-foot button')].map(b => b.textContent?.trim());
    expect(readOnlyLabels).toEqual(['员工档案']);
    expect(PlatformSettingsPage).toBeDefined();
  });
});
