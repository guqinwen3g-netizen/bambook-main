// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../components/mist';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../services/interfaceLanguage';
import { createMistState } from '../../../server/src/shared/mistWorkspace';

const state = vi.hoisted(() => ({
  session: null as any,
  workspace: null as any,
  host: 'app.example.test',
  guideProps: null as any,
  loginSubmit: null as ((view: string, id?: string) => void) | null,
  voiceOverride: null as any,
  homeExtra: null as React.ReactNode,
}));

vi.mock('../../../server/src/shared/bambookPublicOrigins', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/src/shared/bambookPublicOrigins')>();
  return {
    ...actual,
    publicEntryForHost: () => (state.host === 'platform' ? 'platform' : 'company'),
    loginEntryForHost: () => (state.host === 'platform' ? 'platform' : 'company'),
  };
});
vi.mock('./runtime/auth', () => ({
  MistSessionProvider: ({ children }: any) => children,
  useMistSession: () => state.session,
  useOptionalMistSession: () => state.session,
}));
vi.mock('./runtime/workspace', () => ({
  MistWorkspaceProvider: ({ children }: any) => children,
  useMistWorkspace: () => state.workspace,
  mistApiRequest: vi.fn(async () => ({ items: [] })),
}));
vi.mock('./runtime/reviews', () => ({
  MistReviewButton: () => null,
  MistReviewProvider: ({ children }: any) => children,
  useOptionalMistReviews: () => null,
}));
vi.mock('./runtime/personalAgentVoice', async () => {
  const actual = await vi.importActual<typeof import('./runtime/personalAgentVoice')>('./runtime/personalAgentVoice');
  return {
    ...actual,
    useOptionalSharedPersonalAgentVoice: () => state.voiceOverride ?? actual.useOptionalSharedPersonalAgentVoice(),
  };
});
vi.mock('./runtime/aiGuide', async () => {
  const actual = await vi.importActual<typeof import('./runtime/aiGuide')>('./runtime/aiGuide');
  return {
    ...actual,
    AiGuideProvider: (props: any) => {
      state.guideProps = props;
      return <>{props.children}</>;
    },
  };
});
vi.mock('./pages/LoginPage', async () => {
  const { useNav } = await import('./nav');
  return {
    LoginPage: () => {
      const { go } = useNav();
      state.loginSubmit = go;
      return <div role="form" aria-label="登录">登录表单</div>;
    },
  };
});
vi.mock('./pages/ChangePassword', () => ({
  ForcedPasswordChangePage: () => <div data-testid="force-password">强制改密</div>,
}));
vi.mock('./pages/HomePage', () => ({ HomePage: () => <div data-testid="page-cockpit">工作台{state.homeExtra}</div> }));
vi.mock('./pages/OrderDetailPage', () => ({ OrderDetailPage: () => <div data-testid="page-order-detail">订单详情</div> }));
vi.mock('./pages/modules/FulfillmentPages', () => ({ FULFILLMENT_PAGES: {} }));
vi.mock('./pages/modules/MarketPages', () => ({ MARKET_PAGES: {} }));
vi.mock('./pages/modules/PlatformPages', () => ({ PLATFORM_PAGES: {} }));
vi.mock('./pageRegistry', async () => {
  const React = await import('react');
  const { usePageNavigationGuard } = await import('../../../components/mist/pageNavigation');
  const GuardedPage = () => {
    const [blocked, setBlocked] = React.useState(false);
    usePageNavigationGuard((proceed: () => void) => {
      setBlocked(true);
      (window as any).__proceedGuard = proceed;
    }, true);
    return <div data-testid="guarded-page">{blocked ? '已拦截离开' : '正常编辑中'}</div>;
  };
  return {
    MODULE_VIEW_SET: new Set<string>(),
    PageLoadBoundary: ({ children }: any) => children,
    AccountPage: () => <div data-testid="page-account">我的账号</div>,
    SettingsPage: () => <div data-testid="page-settings">设置</div>,
    PlatformSettingsPage: () => <div data-testid="page-platform-settings">平台设置</div>,
    PlatformCompanySettingsPage: () => <div data-testid="page-platform-company">公司管理</div>,
    preloadPage: vi.fn(async () => undefined),
    pagePreloadKey: (page: unknown) => page,
    buildPages: () => ({
      cockpit: () => <div data-testid="page-cockpit">工作台{state.homeExtra}</div>,
      'orders/detail': GuardedPage,
      'platform-admin': () => <div data-testid="page-platform-admin">平台管理</div>,
      'company-settings': () => <div data-testid="page-company-settings">公司管理</div>,
      settings: () => <div data-testid="page-settings">设置</div>,
      account: () => <div data-testid="page-account">我的账号</div>,
      orders: () => <div data-testid="page-orders">订单列表</div>,
      'orders/new': () => <div data-testid="page-orders-new">新建订单</div>,
      'document-center': () => <div data-testid="page-document-center">单证中心</div>,
      'business-tools': () => <div data-testid="page-business-tools">外贸工具</div>,
      bom: () => <div data-testid="page-bom">成本核算</div>,
      mes: () => <div data-testid="page-mes">历史加工记录</div>,
    }),
  };
});

import WorkspaceApp, { buildAiSuggestions, deriveRecordStatusSummary, formatAssistantErrorMessage, resolveCurrentAiSource } from './WorkspaceApp';

let host: HTMLDivElement;
let root: Root;

function makeWorkspace(id = 'ws-1') {
  const mistState = createMistState({ id: () => 'id-1', now: '2026-12-19T00:00:00Z', actorName: 'Tester' }, 'empty');
  return {
    state: mistState,
    workspace: { id, name: '模拟公司', revision: 1, ownerId: 'user-a' },
    workspaces: [{ id, name: '模拟公司' }],
    archivedWorkspaces: [],
    loading: false,
    saving: false,
    error: '',
    pending: null,
    run: vi.fn(),
    refresh: vi.fn(),
    fileUrl: () => '/api/file',
  };
}

function makeSession(patch: Record<string, unknown> = {}) {
  return {
    status: 'authenticated',
    sessionKey: 'session-a',
    user: {
      id: 'user-a',
      companyId: 'co-1',
      displayName: 'Test User',
      email: 'test@example.test',
      roles: ['sales'],
      roleIds: ['r-sales'],
      permissions: ['*'],
      platformRole: 'none',
      mustChangePassword: false,
    },
    error: '',
    refreshing: false,
    signingIn: false,
    signingOut: false,
    login: vi.fn(),
    logout: vi.fn(),
    refresh: vi.fn(),
    clearError: vi.fn(),
    canAccessView: () => true,
    hasPermission: () => true,
    hasRole: () => false,
    ...patch,
  };
}

async function renderApp(locale: 'zh-CN' | 'en-US' = 'zh-CN') {
  await act(async () => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <WorkspaceApp theme="light" locale={locale} toggleTheme={() => undefined} />
        </ToastProvider>
      </MistRoot>,
    );
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  state.host = 'company';
  state.guideProps = null;
  state.loginSubmit = null;
  state.session = makeSession();
  state.workspace = makeWorkspace('ws-1');
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, teams: [] }) })));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  HTMLElement.prototype.scrollTo = vi.fn();
  history.replaceState({ mistDepth: 2 }, '', '/?view=orders/detail&id=order-a');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (window as any).__proceedGuard;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('allows account route for platform-only and platform-company admins and uses replaceState for normalization redirects', async () => {
  // 1. platformOnly on platform host stays on account
  state.host = 'platform';
  state.session = makeSession({
    user: { id: 'plat-1', displayName: 'Platform Admin', email: 'plat@example.test', roles: [], roleIds: [], permissions: ['*'], platformRole: 'platform_admin', mustChangePassword: false },
  });
  history.replaceState({ mistDepth: 2 }, '', '/?view=account');
  await renderApp();
  expect(new URLSearchParams(location.search).get('view')).toBe('account');
  expect(host.querySelector('[data-testid="page-account"]')).not.toBeNull();
  expect(history.state?.mistDepth).toBe(2);

  // 2. platformOnly visiting disallowed view redirects via replaceState (depth unchanged)
  await act(async () => root.unmount());
  root = createRoot(host);
  history.replaceState({ mistDepth: 2 }, '', '/?view=orders');
  await renderApp();
  expect(new URLSearchParams(location.search).get('view')).toBe('platform-admin');
  expect(history.state?.mistDepth).toBe(2);

  // 3. platformCompany allows account and redirects disallowed views via replaceState
  await act(async () => root.unmount());
  root = createRoot(host);
  state.host = 'platform';
  state.session = makeSession({
    user: { id: 'plat-1', displayName: 'Platform Admin', email: 'plat@example.test', roles: [], roleIds: [], permissions: ['*'], platformRole: 'platform_admin', platformCompany: { companyId: 'co-2', companyName: '模拟公司' }, mustChangePassword: false },
  });
  history.replaceState({ mistDepth: 3 }, '', '/?view=account');
  await renderApp();
  expect(new URLSearchParams(location.search).get('view')).toBe('account');
  expect(history.state?.mistDepth).toBe(3);

  await act(async () => root.unmount());
  root = createRoot(host);
  history.replaceState({ mistDepth: 3 }, '', '/?view=orders');
  await renderApp();
  expect(new URLSearchParams(location.search).get('view')).toBe('company-settings');
  expect(history.state?.mistDepth).toBe(3);

  // 4. personalSection normalization uses replaceState (depth unchanged)
  await act(async () => root.unmount());
  root = createRoot(host);
  state.host = 'company';
  state.session = makeSession();
  history.replaceState({ mistDepth: 4 }, '', '/?view=settings&section=security');
  await renderApp();
  expect(new URLSearchParams(location.search).get('view')).toBe('account');
  expect(new URLSearchParams(location.search).get('section')).toBe('security');
  expect(history.state?.mistDepth).toBe(4);
});

it('resets business route to cockpit when userId or companyId changes in the same SPA instance', async () => {
  await renderApp();
  expect(new URLSearchParams(location.search).get('view')).toBe('orders/detail');

  // Switch userId in the same SPA instance (even when previous page registered an unsaved guard)
  state.session = makeSession({ sessionKey: 'session-b', user: { ...state.session.user, id: 'user-b' } });
  await renderApp();
  expect(new URLSearchParams(location.search).get('view')).toBe('cockpit');
  expect(new URLSearchParams(location.search).get('id')).toBeNull();

  // Switch companyId for the same userId in the same SPA instance
  await act(async () => root.unmount());
  root = createRoot(host);
  history.replaceState({ mistDepth: 1 }, '', '/?view=orders/detail&id=order-co1');
  state.session = makeSession({ sessionKey: 'session-co1', user: { ...state.session.user, id: 'user-b', companyId: 'co-1' } });
  await renderApp();
  state.session = makeSession({ sessionKey: 'session-co2', user: { ...state.session.user, id: 'user-b', companyId: 'co-2' } });
  await renderApp();
  expect(new URLSearchParams(location.search).get('view')).toBe('cockpit');
  expect(new URLSearchParams(location.search).get('id')).toBeNull();

  // Logout from a business route and re-submit via LoginPage must not revive previous user business route
  await act(async () => root.unmount());
  root = createRoot(host);
  history.replaceState({ mistDepth: 1 }, '', '/?view=orders/detail&id=order-b');
  state.session = makeSession({ sessionKey: 'session-b', user: { ...state.session.user, id: 'user-b' } });
  await renderApp();
  state.session = makeSession({ status: 'anonymous', sessionKey: 'anon', user: null });
  await renderApp();
  expect(state.loginSubmit).toBeTruthy();
  await act(async () => state.loginSubmit!('cockpit'));
  expect(new URLSearchParams(location.search).get('view')).toBe('cockpit');
  expect(new URLSearchParams(location.search).get('id')).toBeNull();
});

it('guards Cmd+K and Cmd+J during publicMode and closes open overlays when entering forced password change', async () => {
  await renderApp();
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
  });
  expect(getByRole(document.body, 'dialog', { name: '搜索' })).toBeTruthy();

  // Enter forced password change (publicMode === 'password')
  state.session = makeSession({
    sessionKey: 'session-pwd',
    user: { ...state.session.user, mustChangePassword: true },
  });
  await renderApp();
  expect(host.querySelector('[data-testid="force-password"]')).not.toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '搜索' })).toBeNull();

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true }));
  });
  expect(queryByRole(document.body, 'dialog', { name: '搜索' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '小竹' })).toBeNull();
});

it('routes handleAgentNavigate through unified go without bypassing unsaved guard', async () => {
  await renderApp();
  expect(host.querySelector('[data-testid="guarded-page"]')?.textContent).toBe('正常编辑中');
  expect(typeof state.guideProps?.onNavigate).toBe('function');

  await act(async () => { state.guideProps.onNavigate('orders'); });
  // Unsaved guard intercepts the navigation instead of calling setRoute/writeMistRoute directly
  expect(host.querySelector('[data-testid="guarded-page"]')?.textContent).toBe('已拦截离开');
  expect(new URLSearchParams(location.search).get('view')).toBe('orders/detail');
  expect(history.state?.mistDepth).toBe(2);

  await act(async () => { (window as any).__proceedGuard(); });
  expect(new URLSearchParams(location.search).get('view')).toBe('orders');
  expect(history.state?.mistDepth).toBe(3);
});

it('W115: exposes dashboard and team board entries in sidebar and Cmd+K for relations:admin managers but hides them from ordinary sales', async () => {
  history.replaceState({ mistDepth: 1 }, '', '/?view=cockpit');

  // sales_manager (role: member, canManageCompany: false, has relations:admin)
  state.workspace = {
    ...makeWorkspace('ws-1'),
    workspace: { id: 'ws-1', name: '模拟公司', revision: 1, ownerId: 'owner-1', access: { role: 'member', canManageCompany: false, hidden: [] } },
  };
  state.session = makeSession({
    sessionKey: 'session-mgr',
    hasPermission: (p: string) => p === 'relations:admin' || p.endsWith(':read'),
    hasRole: () => false,
  });
  await renderApp();
  const mgrSidebar = host.querySelector('.mist-side');
  expect(mgrSidebar).not.toBeNull();
  expect(mgrSidebar!.textContent).toContain('业务全景');

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
  });
  const mgrPalette = getByRole(document.body, 'dialog', { name: '搜索' });
  expect(queryByRole(mgrPalette, 'option', { name: /业务全景/ })).not.toBeNull();
  const mgrSearch = getByRole(mgrPalette, 'combobox') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(mgrSearch, '团队看板');
    mgrSearch.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const teamOption = getByRole(mgrPalette, 'option', { name: /团队看板/ });
  await act(async () => { (teamOption as HTMLElement).click(); });
  expect(new URLSearchParams(location.search).get('view')).toBe('dashboard');
  expect(new URLSearchParams(location.search).get('section')).toBe('team');

  // Pending weekly archive badge count appears on 业务全景 for relations:admin managers when last week has activity
  const lastWeekIso = new Date(Date.now() - 7 * 86400000).toISOString();
  const wsWithActivity = makeWorkspace('ws-1');
  wsWithActivity.state.events.unshift({ id: 'ev-last-week', entityType: 'order', entityId: 'ord-1', actor: '业务员', at: lastWeekIso, text: '上周动态', fileIds: [] });
  state.workspace = {
    ...wsWithActivity,
    workspace: { id: 'ws-1', name: '模拟公司', revision: 1, ownerId: 'owner-1', access: { role: 'member', canManageCompany: false, hidden: [] } },
  };
  await act(async () => root.unmount());
  root = createRoot(host);
  history.replaceState({ mistDepth: 1 }, '', '/?view=cockpit');
  await renderApp();
  const mgrSideWithBadge = host.querySelector('.mist-side');
  expect(mgrSideWithBadge).not.toBeNull();
  const dashNavBtn = [...mgrSideWithBadge!.querySelectorAll('button')].find(b => b.textContent?.includes('业务全景'));
  expect(dashNavBtn).toBeDefined();
  expect(dashNavBtn!.textContent).toMatch(/1/);

  // ordinary sales (role: member, canManageCompany: false, NO relations:admin)
  await act(async () => root.unmount());
  root = createRoot(host);
  history.replaceState({ mistDepth: 1 }, '', '/?view=cockpit');
  state.session = makeSession({
    sessionKey: 'session-sales',
    hasPermission: (p: string) => p !== 'relations:admin' && p.endsWith(':read'),
    hasRole: () => false,
  });
  await renderApp();
  const salesSidebar = host.querySelector('.mist-side');
  expect(salesSidebar).not.toBeNull();
  expect(salesSidebar!.textContent).not.toContain('业务全景');
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
  });
  const salesPalette = getByRole(document.body, 'dialog', { name: '搜索' });
  const salesSearch = getByRole(salesPalette, 'combobox') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(salesSearch, '业务全景');
    salesSearch.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(queryByRole(salesPalette, 'option', { name: /业务全景/ })).toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(salesSearch, '团队看板');
    salesSearch.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(queryByRole(salesPalette, 'option', { name: /团队看板/ })).toBeNull();

  // Negative boundary: platformOnly, platformCompany, and relations:admin without dashboard view access must hide entries
  const hiddenCases = [
    {
      label: 'platformOnly',
      session: makeSession({
        sessionKey: 'session-platform-only',
        user: { ...state.session.user, platformRole: 'platform_admin', roleIds: [] },
        hasPermission: () => true,
        canAccessView: () => true,
      }),
    },
    {
      label: 'platformCompany',
      session: makeSession({
        sessionKey: 'session-platform-company',
        user: { ...state.session.user, platformRole: 'platform_admin', platformCompany: { companyId: 'co-2', companyName: '被支持公司' } },
        hasPermission: () => true,
        canAccessView: () => true,
      }),
    },
    {
      label: 'relations:admin without View.Dashboard',
      session: makeSession({
        sessionKey: 'session-no-dash-view',
        hasPermission: (p: string) => p === 'relations:admin' || p.endsWith(':read'),
        canAccessView: (v: string) => v !== 'dashboard',
      }),
    },
  ];
  for (const tc of hiddenCases) {
    await act(async () => root.unmount());
    root = createRoot(host);
    history.replaceState({ mistDepth: 1 }, '', '/?view=cockpit');
    state.session = tc.session;
    await renderApp();
    const side = host.querySelector('.mist-side');
    expect(side, tc.label).not.toBeNull();
    expect(side!.textContent, tc.label).not.toContain('业务全景');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
    });
    const pal = getByRole(document.body, 'dialog', { name: '搜索' });
    const palInput = getByRole(pal, 'combobox') as HTMLInputElement;
    for (const q of ['业务全景', '团队看板']) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(palInput, q);
        palInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(queryByRole(pal, 'option', { name: new RegExp(q) }), `${tc.label}: ${q}`).toBeNull();
    }
  }
});

it('W132: exposes View.MES in Cmd+K without cluttering sidebar for authorized users and hides it without access or in platform modes', async () => {
  const openPalette = async (name = '搜索') => {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
    });
    return getByRole(document.body, 'dialog', { name });
  };
  const searchInPalette = async (pal: HTMLElement, q: string) => {
    const input = getByRole(pal, 'combobox') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, q);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  // Authorized user (canAccessView('mes') === true, mirroring procurement:read)
  history.replaceState({ mistDepth: 1 }, '', '/?view=cockpit');
  state.workspace = makeWorkspace('ws-1');
  state.session = makeSession({
    sessionKey: 'session-mes-allow',
    canAccessView: (v: string) => v === 'cockpit' || v === 'mes' || v === 'procurement',
    hasPermission: (p: string) => p === 'procurement:read',
  });
  await renderApp();
  const sidebar = host.querySelector('.mist-side');
  expect(sidebar).not.toBeNull();
  expect(sidebar!.textContent).not.toContain('历史加工记录');

  const allowPal = await openPalette();
  for (const q of ['历史加工记录', '加工履行记录', 'MES']) {
    await searchInPalette(allowPal, q);
    const opt = queryByRole(allowPal, 'option', { name: /历史加工记录/ });
    expect(opt, `query: ${q}`).not.toBeNull();
    expect(opt!.textContent).toContain('数据与工具');
  }
  await act(async () => { (getByRole(allowPal, 'option', { name: /历史加工记录/ }) as HTMLElement).click(); });
  expect(new URLSearchParams(location.search).get('view')).toBe('mes');
  expect(host.querySelector('[data-testid="page-mes"]')).not.toBeNull();

  // en-US locale: Cmd+K locates translated label & keywords with Data & tools hint
  await ensureEnglishCatalogue();
  await act(async () => { setInterfaceLanguage('en-US'); });
  try {
    await act(async () => root.unmount());
    root = createRoot(host);
    history.replaceState({ mistDepth: 1 }, '', '/?view=cockpit');
    await renderApp('en-US');
    const enPal = await openPalette('Search');
    for (const q of ['Historical Processing Records', 'processing']) {
      await searchInPalette(enPal, q);
      const opt = queryByRole(enPal, 'option', { name: /Historical Processing Records/ });
      expect(opt, `en-US query: ${q}`).not.toBeNull();
      expect(opt!.textContent).toContain('Data & tools');
    }
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
  }

  // Unauthorized and platform-only/platform-company boundaries must strictly hide View.MES
  const deniedCases = [
    {
      label: 'no mes access',
      session: makeSession({
        sessionKey: 'session-mes-deny',
        canAccessView: (v: string) => v !== 'mes',
        hasPermission: (p: string) => p !== 'procurement:read',
      }),
    },
    {
      label: 'platformOnly',
      session: makeSession({
        sessionKey: 'session-mes-platform-only',
        user: { ...state.session.user, platformRole: 'platform_admin', roleIds: [] },
        canAccessView: () => true,
      }),
    },
    {
      label: 'platformCompany',
      session: makeSession({
        sessionKey: 'session-mes-platform-company',
        user: { ...state.session.user, platformRole: 'platform_admin', platformCompany: { companyId: 'co-2', companyName: '被支持公司' } },
        canAccessView: () => true,
      }),
    },
  ];
  for (const tc of deniedCases) {
    await act(async () => root.unmount());
    root = createRoot(host);
    history.replaceState({ mistDepth: 1 }, '', '/?view=cockpit');
    state.session = tc.session;
    await renderApp();
    const pal = await openPalette();
    for (const q of ['历史加工记录', '加工履行记录', 'MES']) {
      await searchInPalette(pal, q);
      expect(queryByRole(pal, 'option', { name: /历史加工记录/ }), `${tc.label}: ${q}`).toBeNull();
    }
  }
});

it('W156 red-team fix: keeps the shell close button on the system notice instead of voiceDemoNotice', async () => {
  const confirmUiDemo = vi.fn();
  const cancelUiDemo = vi.fn();
  state.voiceOverride = {
    state: 'idle',
    error: '',
    muted: false,
    transcript: '',
    reply: '',
    pendingUiDemo: { id: 1, prompt: '演示创建订单', autoExecute: true },
    start: vi.fn(),
    end: vi.fn(),
    toggleMute: vi.fn(),
    interrupt: vi.fn(),
    followTask: vi.fn(),
    confirmUiDemo,
    cancelUiDemo,
    reportUiDemoResult: vi.fn(),
  };
  state.workspace = {
    ...makeWorkspace('ws-1'),
    error: '暂时无法读取公司数据',
  };
  try {
    await renderApp();
    const notices = Array.from(host.querySelectorAll<HTMLElement>('.mist-shell-notices > .mist-shell-notice'));
    expect(notices.length).toBeGreaterThanOrEqual(2);
    const demoRow = notices.find(el => el.textContent?.includes('小竹语音即将开始界面演示'));
    const sysRow = notices.find(el => el.textContent?.includes('暂时无法读取公司数据'));
    expect(demoRow).toBeTruthy();
    expect(sysRow).toBeTruthy();
    expect(notices.indexOf(sysRow!)).toBeLessThan(notices.indexOf(demoRow!));
    expect(demoRow!.querySelector('.mist-shell-notices-close')).toBeNull();
    const closeBtn = sysRow!.querySelector<HTMLButtonElement>('.mist-shell-notices-close');
    expect(closeBtn).not.toBeNull();

    // Closing system notices must not hide or cancel the voice demo banner
    await act(async () => closeBtn!.click());
    expect(cancelUiDemo).not.toHaveBeenCalled();
    expect(host.textContent).toContain('小竹语音即将开始界面演示');
    expect(host.textContent).not.toContain('暂时无法读取公司数据');
  } finally {
    state.voiceOverride = null;
  }
});

it('W163: renders FailureNotice retryLabel and translates detail in the shell status card', async () => {
  const { FailureNotice } = await import('./runtime/FailureNotice');
  history.replaceState({ mistDepth: 0 }, '', '/?view=cockpit');
  const onAck = vi.fn();
  state.homeExtra = <FailureNotice title="审批未完成" detail="暂时无法读取公司会话，请重新连接。" retry={onAck} retryLabel="知道了" />;
  try {
    await renderApp();
    const noticeRegion = host.querySelector('.mist-shell-notices');
    expect(noticeRegion).not.toBeNull();
    expect(noticeRegion!.textContent).toContain('知道了');
    expect(noticeRegion!.textContent).not.toContain('重试');
    const ackBtn = getByRole(noticeRegion as HTMLElement, 'button', { name: '知道了' });
    await act(async () => ackBtn.click());
    expect(onAck).toHaveBeenCalledTimes(1);

    // Updating retryLabel updates the shell button without getting stale
    state.homeExtra = <FailureNotice title="审批未完成" detail="暂时无法读取公司会话，请重新连接。" retry={onAck} retryLabel="重新读取" />;
    await renderApp();
    expect(queryByRole(noticeRegion as HTMLElement, 'button', { name: '重新读取' })).not.toBeNull();
    expect(queryByRole(noticeRegion as HTMLElement, 'button', { name: '知道了' })).toBeNull();

    // In en-US, both retryLabel and detail pass through uiText
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    state.homeExtra = <FailureNotice title="审批未完成" detail="暂时无法读取公司会话，请重新连接。" retry={onAck} retryLabel="知道了" />;
    await renderApp('en-US');
    expect(noticeRegion!.textContent).toContain('Unable to Read Company Session Temporarily, Please Reconnect.');
    expect(noticeRegion!.textContent).not.toContain('暂时无法读取公司会话，请重新连接。');
    expect(queryByRole(noticeRegion as HTMLElement, 'button', { name: 'Got it' })).not.toBeNull();

    // Omitting or passing whitespace retryLabel falls back to default "重试" / "Retry"
    state.homeExtra = <FailureNotice title="审批未完成" detail="暂时无法读取公司会话，请重新连接。" retry={onAck} />;
    await renderApp('en-US');
    expect(queryByRole(noticeRegion as HTMLElement, 'button', { name: 'Retry' })).not.toBeNull();

    state.homeExtra = <FailureNotice title="审批未完成" detail="暂时无法读取公司会话，请重新连接。" retry={onAck} retryLabel="   " />;
    await renderApp('en-US');
    expect(queryByRole(noticeRegion as HTMLElement, 'button', { name: 'Retry' })).not.toBeNull();

    // Direct usePageFailure caller with blank retryLabel also falls back in WorkspaceApp
    const { usePageFailure } = await import('./runtime/errorPresentation');
    function BlankRetryCaller() {
      usePageFailure('审批未完成', '暂时无法读取公司会话，请重新连接。', onAck, '   ');
      return null;
    }
    state.homeExtra = <BlankRetryCaller />;
    await renderApp('en-US');
    expect(queryByRole(noticeRegion as HTMLElement, 'button', { name: 'Retry' })).not.toBeNull();
  } finally {
    state.homeExtra = null;
    act(() => setInterfaceLanguage('zh-CN'));
  }
});

it('W179: renders clean 404 fallback without throwing for prototype-key view params', async () => {
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    for (const rawView of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', 'constructor/foo']) {
      await act(async () => {
        root.unmount();
        root = createRoot(host);
      });
      history.replaceState({ mistDepth: 0 }, '', `/?view=${encodeURIComponent(rawView)}`);
      await renderApp();
      expect(host.textContent, rawView).toContain('页面不存在');
      expect(host.textContent, rawView).toContain('没有找到此页面');
      expect(host.textContent, rawView).not.toContain('function Object');
      expect(document.title, rawView).not.toContain('function Object');
      expect(document.title, rawView).not.toContain('[object Object]');
      expect(typeof state.guideProps?.pageLabel, rawView).toBe('string');
      expect(state.guideProps?.pageLabel, rawView).not.toContain('function Object');
      expect(errorSpy, rawView).not.toHaveBeenCalled();
    }
  } finally {
    errorSpy.mockRestore();
  }
});

it('W179: resolves URL view aliases directly on initial load', async () => {
  const cases: Array<[string, string, string]> = [
    ['documents', 'document-center', 'page-document-center'],
    ['tools', 'business-tools', 'page-business-tools'],
    ['home', 'cockpit', 'page-cockpit'],
    ['cost-accounting', 'bom', 'page-bom'],
    ['orders/create', 'orders/new', 'page-orders-new'],
  ];
  for (const [rawView, canonicalView, testId] of cases) {
    await act(async () => {
      root.unmount();
      root = createRoot(host);
    });
    history.replaceState({ mistDepth: 0 }, '', `/?view=${encodeURIComponent(rawView)}`);
    await renderApp();
    expect(host.querySelector(`[data-testid="${testId}"]`), rawView).not.toBeNull();
    expect(host.textContent, rawView).not.toContain('没有找到此页面');
    expect(state.guideProps?.currentView, rawView).toBe(canonicalView);
  }
});

it('W2-C: unifies platform group label in sidebar and breadcrumb as 数据与工具', async () => {
  history.replaceState({ mistDepth: 0 }, '', '/?view=business-tools');
  await renderApp();
  const sidebarText = host.querySelector('#mist-side')?.textContent ?? '';
  const topbarText = host.querySelector('.mist-topbar')?.textContent ?? '';
  expect(sidebarText).toContain('数据与工具');
  expect(topbarText).toContain('数据与工具');
});

it('W4-B P1-4: hides dailyBrief headline in floating Xiaozhu overview when workspace.dailyBrief.suggestionsEnabled is false', async () => {
  history.replaceState({ mistDepth: 0 }, '', '/?view=cockpit');
  state.workspace = {
    ...makeWorkspace('ws-1'),
    dailyBrief: {
      brief: {
        date: '2026-12-22',
        locale: 'zh-CN',
        source: 'ai',
        headline: '仅在允许主动建议时可见的简报标题',
        items: [{ strong: '重点', text: '不应展示', urgency: 'high', target: { view: 'orders' } }],
        generatedAt: '2026-12-22T01:00:00Z',
      },
      generating: false,
      refreshing: false,
      canRefresh: false,
      suggestionsEnabled: false,
      refresh: vi.fn(async () => undefined),
    },
  };
  await renderApp();
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true }));
  });
  const dialog = getByRole(document.body, 'dialog', { name: '小竹' });
  expect(dialog).toBeTruthy();
  expect(dialog.textContent).not.toContain('仅在允许主动建议时可见的简报标题');
});

it('W5-B P0-2: derives record status summaries for quotations/claims/risks and builds blocker-first, section-aware, role-filtered AI suggestions', () => {
  const s = createMistState({ id: () => 'w5b-1', now: '2026-12-22T00:00:00Z', actorName: 'Tester' }, 'empty');
  s.market.quotations = [
    { id: 'q-acc', status: 'Accepted', convertedOrderId: null } as any,
    { id: 'q-exp', status: 'Sent', validUntil: '2026-12-01', convertedOrderId: null } as any,
    { id: 'q-pend', status: 'Draft', approval: { status: 'pending' }, convertedOrderId: null } as any,
  ];
  s.platform.claims = [
    { id: 'cl-1', state: 'Processing', dispositions: [{ state: 'approved' }] } as any,
    { id: 'cl-2', state: 'Registered', dispositions: [] } as any,
  ];
  s.platform.risks = [
    { id: 'rk-1', state: 'Open', planDue: '2026-12-10', escalations: [] } as any,
    { id: 'rk-2', state: 'Escalated', escalations: [{ decision: 'pending' }] } as any,
  ];

  expect(deriveRecordStatusSummary(s, { view: 'quotations', id: 'q-acc' }, '2026-12-22')).toBe('已接受待转订单');
  expect(deriveRecordStatusSummary(s, { view: 'quotations', id: 'q-exp' }, '2026-12-22')).toBe('报价已过有效期');
  expect(deriveRecordStatusSummary(s, { view: 'quotations', id: 'q-pend' }, '2026-12-22')).toBe('报价审批中');
  expect(deriveRecordStatusSummary(s, { view: 'claims', id: 'cl-1' }, '2026-12-22')).toBe('处置已批待执行');
  expect(deriveRecordStatusSummary(s, { view: 'claims', id: 'cl-2' }, '2026-12-22')).toBe('已登记待定责处置');
  expect(deriveRecordStatusSummary(s, { view: 'risks', id: 'rk-1' }, '2026-12-22')).toBe('整改已逾期限');
  expect(deriveRecordStatusSummary(s, { view: 'risks', id: 'rk-2' }, '2026-12-22')).toBe('放行/关闭审批中');

  // 1) Blocker-first across modules
  expect(buildAiSuggestions({ view: 'quotations', id: 'q-acc' }, '已接受待转订单', 'sales')[0]).toContain('一键转为正式订单');
  expect(buildAiSuggestions({ view: 'claims', id: 'cl-1' }, '处置已批待执行', 'sales')[0]).toContain('已批复的索赔处置');
  expect(buildAiSuggestions({ view: 'risks', id: 'rk-1' }, '整改已逾期限', 'sales_manager')[0]).toContain('已逾期的风险整改计划');
  expect(buildAiSuggestions({ view: 'procurement', id: 'po-1' }, '待供应商确认', 'sales')[0]).toContain('供应商确认');
  expect(buildAiSuggestions({ view: 'qc-workbench', id: 'qc-1' }, 'QC 不合格待处置', 'qc')[0]).toContain('返工或让步放行');

  // 2) Section-aware recommendations
  const accountsSuggs = buildAiSuggestions({ view: 'payment-vouchers', section: 'accounts' }, '', 'finance');
  expect(accountsSuggs.some(x => x.includes('月末汇率'))).toBe(true);
  expect(accountsSuggs.some(x => x.includes('结汇'))).toBe(true);
  expect(accountsSuggs.some(x => x.includes('期末结账'))).toBe(true);

  const defaultFinanceSuggs = buildAiSuggestions({ view: 'payment-vouchers' }, '', 'finance');
  expect(defaultFinanceSuggs.some(x => x.includes('到账') && x.includes('核销'))).toBe(true);

  const salesPlansSuggs = buildAiSuggestions({ view: 'shipments', section: 'plans' }, '', 'sales');
  expect(salesPlansSuggs.some(x => x.includes('出运计划转为正式出运'))).toBe(true);

  // 3) Strict role filtering
  const logisticsPlansSuggs = buildAiSuggestions({ view: 'shipments', section: 'plans' }, '', 'logistics');
  expect(logisticsPlansSuggs.some(x => x.includes('出运计划转为正式出运'))).toBe(false);
  const logisticsShipSuggs = buildAiSuggestions({ view: 'shipments' }, '', 'logistics');
  expect(logisticsShipSuggs.some(x => x.includes('出运计划转为正式出运'))).toBe(false);

  const financeOrderSuggs = buildAiSuggestions({ view: 'orders/detail', id: 'ord-1' }, '待下达采购/生产', 'finance');
  expect(financeOrderSuggs.some(x => x.includes('下达采购') || x.includes('出运计划'))).toBe(false);
  expect(financeOrderSuggs.some(x => x.includes('收款') || x.includes('发票'))).toBe(true);

  const qcOrderSuggs = buildAiSuggestions({ view: 'orders/detail', id: 'ord-1' }, '待下达采购/生产', 'qc');
  expect(qcOrderSuggs.some(x => x.includes('下达采购') || x.includes('出运计划'))).toBe(false);
  expect(qcOrderSuggs.some(x => x.includes('检验') || x.includes('AQL'))).toBe(true);
});

it('W6-B P1-3/P1-5/P1-6: marks unauthorized pages with data-ai-page-denied, blocks unauthorized agent navigation, completes payment-vouchers route.id context, and formats errors in Chinese', async () => {
  // 1) P1-5: payment-vouchers route.id resolves invoices, payments, settlements, plans, receipts + status summaries
  const s = createMistState({ id: () => 'w6b-fin', now: '2026-12-22T00:00:00Z', actorName: 'Finance' }, 'empty');
  s.invoices = [{ id: 'inv-9', code: 'INV-2026-009', orderId: 'o1', order: 'SO-1', customer: 'Client', due: '2026-12-01', amount: 1000, open: 500, currency: 'USD', financeStatus: 'confirmed' } as any];
  s.payments = [{ id: 'pay-9', code: 'PAY-2026-009', date: '2026-12-20', payee: 'Factory', amount: 300, currency: 'CNY', ref: 'REF-9' } as any];
  s.receipts = [{ id: 'rc-9', code: 'RC-2026-009', date: '2026-12-20', payer: 'Client', amount: 800, remaining: 800, currency: 'USD', ref: 'TT-9', state: 'unmatched' } as any];
  s.payables = {
    bills: [],
    payments: [],
    allocations: [],
    settlements: [{ id: 'stl-9', code: 'STL-2026-009', state: 'pending' } as any],
    plans: [{ id: 'pln-9', code: 'PLN-2026-009', state: 'active' } as any],
    requests: [],
  };
  const finSession = {
    canAccessView: () => true,
    hasPermission: () => true,
  };
  expect(resolveCurrentAiSource({ view: 'payment-vouchers', id: 'inv-9' }, s, finSession)).toMatchObject({ id: 'invoices:inv-9', label: 'INV-2026-009' });
  expect(resolveCurrentAiSource({ view: 'payment-vouchers', id: 'pay-9' }, s, finSession)).toMatchObject({ id: 'payments:pay-9', label: 'PAY-2026-009' });
  expect(resolveCurrentAiSource({ view: 'payment-vouchers', id: 'stl-9' }, s, finSession)).toMatchObject({ id: 'payableSettlements:stl-9', label: 'STL-2026-009' });
  expect(resolveCurrentAiSource({ view: 'payment-vouchers', id: 'pln-9' }, s, finSession)).toMatchObject({ id: 'paymentPlans:pln-9', label: 'PLN-2026-009' });
  expect(deriveRecordStatusSummary(s, { view: 'payment-vouchers', id: 'inv-9' }, '2026-12-22')).toBe('已逾期未收款');
  expect(deriveRecordStatusSummary(s, { view: 'payment-vouchers', id: 'rc-9' }, '2026-12-22')).toBe('未匹配待核销');
  expect(deriveRecordStatusSummary(s, { view: 'payment-vouchers', id: 'stl-9' }, '2026-12-22')).toBe('待财务复核确认');
  expect(deriveRecordStatusSummary(s, { view: 'payment-vouchers', id: 'pln-9' }, '2026-12-22')).toBe('有效付款计划');

  // 2) P1-6: formatAssistantErrorMessage maps network/timeout/429
  expect(formatAssistantErrorMessage(new Error('Failed to fetch'))).toBe('网络连接异常，请稍后重试');
  expect(formatAssistantErrorMessage('Request timeout')).toBe('请求响应超时，请稍后重试');
  expect(formatAssistantErrorMessage('429 Too Many Requests')).toBe('请求过于频繁，请稍后重试');

  // 3) P1-3: unauthorized view renders [data-ai-page-denied="true"] AND handleAgentNavigate fast-fails
  window.history.replaceState(null, '', '/?view=settings');
  state.session = makeSession({
    canAccessView: (v: string) => !['settings', 'company-settings', 'system-settings', 'admin-panel'].includes(v),
    hasPermission: (p: string) => !['users:admin', 'users:write', 'settings:write', 'hr:write'].includes(p),
    hasRole: () => false,
  });
  state.workspace = makeWorkspace('ws-1');
  await renderApp();
  expect(host.querySelector('[data-ai-page-denied="true"]')).not.toBeNull();
  expect(() => state.guideProps.onNavigate('settings')).toThrow('当前账号没有查看该页面的权限');
});

it('W7-B2 P1-12: does not auto-expand floating Xiaozhu when only optional fields remain empty, but expands when required fields are missing', async () => {
  state.session = makeSession();
  state.workspace = makeWorkspace('ws-1');
  window.history.replaceState(null, '', '/?view=cockpit');

  // 场景 A：表单已打开且所有必填项已填，仅剩可选字段为空 -> 不强弹悬浮抽屉
  state.homeExtra = (
    <form className="mist-form" aria-label="测试订单表单">
      <div className="mist-field" data-required="true">
        <span className="mist-field-label">客户名称 <em>*</em></span>
        <input name="customer" defaultValue="测试客户" required />
      </div>
      <div className="mist-field">
        <span className="mist-field-label">备注</span>
        <input name="note" defaultValue="" />
      </div>
    </form>
  );
  await renderApp();
  const formEl = host.querySelector<HTMLElement>('form.mist-form')!;
  formEl.getBoundingClientRect = () => ({ x: 40, y: 80, left: 40, top: 80, width: 420, height: 220, right: 460, bottom: 300, toJSON: () => ({}) });
  for (const input of formEl.querySelectorAll<HTMLInputElement>('input')) {
    input.getBoundingClientRect = () => ({ x: 40, y: 100, left: 40, top: 100, width: 220, height: 34, right: 260, bottom: 134, toJSON: () => ({}) });
  }

  await act(async () => {
    state.guideProps.onAgentSettled({ kind: 'completed', origin: 'drawer' });
  });
  expect(queryByRole(document.body, 'dialog', { name: '小竹' })).toBeNull();

  // 场景 B：存在未填必填项 -> 自动展开悬浮抽屉便于边聊边补
  const requiredInput = formEl.querySelector<HTMLInputElement>('input[name="customer"]')!;
  requiredInput.value = '';
  await act(async () => {
    state.guideProps.onAgentSettled({ kind: 'completed', origin: 'drawer' });
  });
  expect(queryByRole(document.body, 'dialog', { name: '小竹' })).not.toBeNull();
  state.homeExtra = null;
});
