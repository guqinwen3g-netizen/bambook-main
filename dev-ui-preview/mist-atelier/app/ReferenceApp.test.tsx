import {createMistState as newModuleFixture} from '../../../server/src/shared/mistWorkspace';
// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole, queryAllByRole } from '@testing-library/dom';
import * as auth from '../../../services/authService';
import * as idlePages from './pagePreload';
import type { MistState } from '../../../server/src/shared/mistWorkspace';
import type { MistWorkspaceContext } from './runtime/workspace';

const probes = vi.hoisted(() => ({ workspace: vi.fn(), home: vi.fn(), development: vi.fn(), detail: vi.fn(), order: vi.fn(), customer: vi.fn(), settings: vi.fn() }));
const homeLoad = vi.hoisted(() => ({ pending: undefined as Promise<void> | undefined, attempted: false }));
const pageBackProbe=vi.hoisted(()=>({enabled:false,guardTopbar:false,requested:undefined as (()=>void)|undefined}));
const workspaces = vi.hoisted(() => ({ version: 0, listeners: new Set<() => void>(), actors: new Map<string, any>(), empty: null as any }));
vi.mock('./runtime/workspace', async () => {
  const React = await import('react'), { useMistSession } = await import('./runtime/auth');
  const useMistWorkspace = () => {
    React.useSyncExternalStore(listener => { workspaces.listeners.add(listener); return () => { workspaces.listeners.delete(listener); }; }, () => workspaces.version, () => 0);
    const session = useMistSession();
    return session.status === 'authenticated' ? workspaces.actors.get(session.user!.id) ?? workspaces.empty : workspaces.empty;
  };
  return {
    MistWorkspaceProvider: ({ children }: { children: React.ReactNode }) => { probes.workspace(); return <>{children}</>; },
    mistApiRequest: vi.fn(async (path: string) => (path.includes('/voice/status') ? { configured: false } : { items: [] })),
    useMistWorkspace,
    useOptionalMistWorkspace: () => useMistWorkspace() ?? undefined,
  };
});
vi.mock('./pages/HomePage', async () => {
  const React = await import('react'), { useNav } = await import('./nav');
  return { HomePage: function Home() {
    const nav = useNav();
    if (homeLoad.pending) { homeLoad.attempted = true; throw homeLoad.pending; }
    probes.home();
    return <section aria-label="首页测试接缝"><button onClick={() => nav.go('development/detail', 'dev-a', { versionId: 'version-a', batchId: 'batch-a', section: 'overview', customerId: 'customer-a', orderLineId: 'line-a', productionId: 'production-a' })}>打开准确版本</button></section>;
  } };
});
vi.mock('./pages/DevListPage', async () => {
  const React = await import('react'), { useMistWorkspace } = await import('./runtime/workspace');
  return { DevListPage: function List() { const workspace = useMistWorkspace(); probes.development(); return <section aria-label="开发列表测试接缝">{workspace.state?.devs.map(item => item.name).join(',')}</section>; } };
});
vi.mock('./pages/DevDetailPage', async () => {
  const React = await import('react'), { useNav } = await import('./nav'),{BackLink,Dialog}=await import('../../../components/mist'),{usePageNavigationGuard}=await import('../../../components/mist/pageNavigation');
  return { DevDetailPage: function Detail() {
    const nav = useNav(); probes.detail(); const [draft, setDraft] = React.useState(''),[leaving,setLeaving]=React.useState(false),pending=React.useRef<(()=>void)|undefined>(undefined);const back=()=>draft?setLeaving(true):nav.go('development');
    usePageNavigationGuard(proceed=>{if(draft){pending.current=proceed;pageBackProbe.requested=proceed;setLeaving(true);}else proceed();},pageBackProbe.enabled&&pageBackProbe.guardTopbar&&!!draft);
    return <section aria-label="准确对象测试接缝"><output data-testid="exact-route">{JSON.stringify(nav.route)}</output>
      {pageBackProbe.enabled&&<><BackLink onClick={back} onTopbarBack={pageBackProbe.guardTopbar?back:undefined}>页面自己的返回</BackLink><button onClick={()=>nav.go('orders/detail','order-a')}>转到订单测试页</button><Dialog open={leaving} title="离开测试草稿？" onClose={()=>{pending.current=undefined;setLeaving(false);}}><button onClick={()=>{pending.current=undefined;setLeaving(false);}}>继续编辑测试草稿</button><button onClick={()=>{const proceed=pending.current;pending.current=undefined;setDraft('');setLeaving(false);proceed?.();}}>放弃测试草稿并继续</button></Dialog></>}
      <input aria-label="本批次草稿" value={draft} onChange={event => setDraft(event.target.value)} />
      <button onClick={() => nav.go('development/detail', nav.route.id, { versionId: 'version-a', batchId: 'batch-b', section: 'qc', customerId: 'customer-a', orderLineId: 'line-a', productionId: 'production-a' })}>切换同版本批次</button>
      <button onClick={() => nav.go('development/detail', nav.route.id, { versionId: 'version-b', batchId: 'batch-c', section: 'overview', customerId: 'customer-b', orderLineId: 'line-b', productionId: 'production-b' })}>切换工厂版本</button></section>;
  } };
});
vi.mock('./pages/OrderDetailPage', async () => {
  const React = await import('react'), { useNav } = await import('./nav');
  return { OrderDetailPage: function Detail() { const nav = useNav(); probes.order(); return <section aria-label="订单测试接缝"><output data-testid="exact-route">{JSON.stringify(nav.route)}</output></section>; } };
});
vi.mock('./pages/CustomerPage', async () => {
  const React = await import('react'), { useNav } = await import('./nav');
  return { CustomerPage: function Customer() { const nav = useNav(); probes.customer(); return <section aria-label="客户测试接缝"><output data-testid="exact-route">{JSON.stringify(nav.route)}</output></section>; } };
});
vi.mock('./pages/SettingsPage', () => ({ SettingsPage: () => { probes.settings(); return null; } }));
vi.mock('./pages/DevCreatePage', () => ({ DevCreatePage: () => null }));
vi.mock('./pages/OrderListPage', () => ({ OrderListPage: () => null }));
vi.mock('./pages/OrderCreatePage', () => ({ OrderCreatePage: () => null }));
vi.mock('./pages/CalendarPage', () => ({ CalendarPage: () => null }));
vi.mock('./pages/FinancePage', () => ({ FinancePage: () => null }));
vi.mock('./pages/ProductionPage', () => ({ ProductionPage: () => null }));
vi.mock('./pages/StatesPage', () => ({ StatesPage: () => null }));
vi.mock('./pages/DesignSystemPage', () => ({ DesignSystemPage: () => null }));
vi.mock('./pages/ModuleTemplatePage', () => ({ ModuleTemplatePage: () => null }));
import { ReferenceApp, approverMissing, settingsGap } from './ReferenceApp';

// Pages that these tests render for real are lazy chunks. A cold first import (MarketPages alone takes
// ~1.5 s here, longer in a loaded full run) raced the short polling in waitFor, so whichever test reached
// a page first failed depending on run order. Load the real page modules once before any test.
beforeAll(async () => {
  await Promise.all([import('./pages/modules/EmailsPage'), import('./pages/modules/MarketPages'), import('./pages/ApprovalsPage'), import('./pages/NotificationsPage'), import('./pages/AccountPage'), import('./pages/SearchPage')]);
}, 60000);

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const user = (id: string, permissions = ['products:read', 'orders:read', 'crm:read', 'relations:read']): auth.AuthUser => ({ id, displayName: id, email: `${id}@example.com`, roles: ['sales'], roleIds: ['sales-role'], permissions, permissionCeiling: permissions, departmentIds: ['team-a'], department: 'Team A' });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const originalScrollTo = HTMLElement.prototype.scrollTo;
function deferred<T>() { let resolve!: (value: T) => void, reject!: (reason: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
let host: HTMLDivElement | undefined, root: Root | undefined, actor: auth.AuthUser | null;
let requests: Array<{ path: string; method: string; body?: any; authorization?: string }>;
let override: ((url: URL, init: RequestInit) => Promise<Response> | null) | undefined;
function fixture(id: string): MistState {
  const values = { name: `开发-${id}`, customer: `客户-${id}`, style: `STYLE-${id}`, season: 'AW27', category: '外套', kind: 'new' as const, fabric: '羊毛', color: '深蓝', target: '样衣', sizeBase: 'M', goal: '确认版型', factories: ['工厂'], due: '2026-10-30', collaborators: [], sampleQuantity: 1 };
  return {
    ...newModuleFixture({actorName:'测试',now:'2026-10-13T00:00:00.000Z',id:()=>crypto.randomUUID()},'empty'),schemaVersion: 1, devs: [{ id: `dev-${id}`, code: `DEV-${id}`, name: values.name, style: values.style, owner: id, due: values.due, dueRel: '', stage: 1, state: '打样中', tone: 'accent', ver: 'A', fac: 1, img: 'coat', factory: '工厂', sample: '样衣', fabric: values.fabric, goal: values.goal, customer: values.customer, customerId: `customer-${id}`, currentVersionId: `version-${id}`, versionIds: [`version-${id}`], values, fileIds: [], createdAt: '2026-10-13', updatedAt: '2026-10-13' }],
    versions: [], drafts: [], fabrics: [], orderLines: [], productions: [], receipts: [], invoices: [], allocations: [], payments: [], contacts: [], files: [], events: [], tasks: [], notifications: [], calendar: [],
    orders: [{ id: `order-${id}`, code: `SO-${id}`, type: 'garment', customerId: `customer-${id}`, customer: values.customer, season: 'AW27', lines: 1, qty: 1, amount: 10, currency: 'USD', due: values.due, progress: 10, state: '生产中', tone: 'accent', owner: id, img: 'coat', checklist: [], handoffAt: null, createdAt: '2026-10-13', updatedAt: '2026-10-13' }],
    customers: [{ id: `customer-${id}`, name: values.customer, code: `C-${id}`, country: '中国', city: '上海', industry: '服装', owner: id, grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 1000, since: '2026-01-01' }],
    settings: { theme: 'light', density: 'default', reducedMotion: false, notifications: { qc: true, shipping: true, suggestions: true, digest: false }, workspaceName: `公司-${id}`, profileName: id, profileEmail: `${id}@example.com`, locale: 'zh-CN' },
  };
}
function context(id: string): MistWorkspaceContext {
  const state = fixture(id);
  return { state, workspace: { id: `workspace-${id}`, ownerId: id, name: state.settings.workspaceName, revision: 0, state }, workspaces: [{ id: `workspace-${id}`, name: state.settings.workspaceName }], loading: false, saving: false, error: '', pending: null,
    run: vi.fn().mockResolvedValue({ requestId: 'saved', revision: 1, result: {} }), recover: vi.fn().mockResolvedValue(undefined), refresh: vi.fn().mockResolvedValue(undefined), switchWorkspace: vi.fn().mockResolvedValue(undefined), createWorkspace: vi.fn().mockResolvedValue(undefined), uploadFile: vi.fn(), fileUrl: vi.fn(), downloadFile: vi.fn(), prepareCreditDocument: vi.fn().mockResolvedValue(undefined), issueCreditDocument: vi.fn().mockResolvedValue({}), downloadCreditDocument: vi.fn().mockResolvedValue(undefined) };
}
function publish() { workspaces.version++; workspaces.listeners.forEach(listener => listener()); }
function currentContext(id = 'staff-a') { return workspaces.actors.get(id) as MistWorkspaceContext; }
async function waitFor(check: () => void) {
  let failure: unknown;
  for (let index = 0; index < 100; index++) { try { check(); return; } catch (error) { failure = error; await act(async () => { await new Promise(resolve => setTimeout(resolve, 3)); }); } }
  throw failure;
}
async function mount() {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<React.StrictMode><ReferenceApp /></React.StrictMode>));
}
async function click(element: HTMLElement) { await act(async () => element.click()); }
function input(element: HTMLInputElement, value: string) {
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
}
function currentRoute() { return JSON.parse(host!.querySelector('[data-testid="exact-route"]')!.textContent!); }
async function signIn(id = 'staff-a', permissions?: string[]) {
  actor = user(id, permissions); if (!workspaces.actors.has(id)) workspaces.actors.set(id, context(id));
  await act(async () => auth.login(id, 'password'));
}
async function openSearch() {
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })));
  await waitFor(() => expect(queryByRole(host!, 'dialog', { name: '搜索' })).not.toBeNull());
}
function searchInput() { return getByRole(getByRole(host!, 'dialog', { name: '搜索' }), 'combobox') as HTMLInputElement; }
beforeEach(async () => {
  homeLoad.pending = undefined; homeLoad.attempted = false;
  pageBackProbe.enabled=false;pageBackProbe.guardTopbar=false;pageBackProbe.requested=undefined;
  Object.values(probes).forEach(probe => probe.mockClear()); workspaces.actors.clear(); workspaces.listeners.clear(); workspaces.version++;
  workspaces.empty = { ...context('anonymous'), state: null, workspace: null, workspaces: [], loading: false };
  actor = null; override = undefined; requests = []; localStorage.clear(); sessionStorage.clear();
  history.replaceState(null, '', '/?intro=0&theme=light');
  localStorage.setItem('panda_system_config', JSON.stringify({ cloudEndpoint: 'https://mist-entry.example/api' }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })); HTMLElement.prototype.scrollTo = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (source: unknown, init: RequestInit = {}) => {
    const url = new URL(String(source), location.href), body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ path: url.pathname, method: init.method ?? 'GET', body, authorization: new Headers(init.headers).get('Authorization') ?? undefined });
    const special = override?.(url, init); if (special) return special;
    if(url.pathname==='/api/hr/teams/mine')return json({ok:true,teams:[]});
    if(url.pathname==='/api/mist/session')return json({message:'Not found'},404);
    if (url.pathname.endsWith('/auth/logout')) return json({ ok: true,revokedSession:true });
    if (url.pathname.endsWith('/auth/login')) { const signedIn = actor && actor.id === body.identifier ? actor : user(body.identifier); actor = signedIn; return json({ user: signedIn, token: `token-${signedIn.id}` }); }
    if(url.pathname.endsWith('/api/mist/reviews')) return json({reviews:[]});
    if (url.pathname.endsWith('/auth/me')) return actor ? json({ user: actor }) : json({ message: '未登录' }, 401);
    throw new Error(`Unexpected entry test request: ${url.pathname}`);
  }));
  await auth.logout();localStorage.removeItem('bambook_auth_signed_out'); requests = [];
});
afterEach(() => {
  if (root) act(() => root!.unmount()); host?.remove(); root = undefined; host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals(); HTMLElement.prototype.scrollTo = originalScrollTo;
});

it('waits until the current page renders before starting idle preloads', async () => {
  const gate = deferred<void>();
  homeLoad.pending = gate.promise;
  const startIdle = vi.spyOn(idlePages, 'preloadPagesWhenIdle');
  try {
    await signIn();
    await mount();
    await waitFor(() => expect(homeLoad.attempted).toBe(true));
    expect(startIdle).not.toHaveBeenCalled();
  } finally {
    homeLoad.pending = undefined;
    await act(async () => gate.resolve(undefined));
  }
  await waitFor(() => expect(probes.home).toHaveBeenCalled());
  expect(startIdle).toHaveBeenCalled();
});

it('keeps design showcase navigation out of the business client in development builds', async () => {
  await signIn(); await mount();
  await waitFor(() => expect(queryByRole(host!, 'button', { name: /我的工作/ })).not.toBeNull());
  expect(queryAllByRole(host!, 'button', { name: '设计系统', exact: true })).toHaveLength(0);
  expect(queryByRole(host!, 'button', { name: '空 / 加载 / 错误', exact: true })).toBeNull();
  expect(queryByRole(host!, 'button', { name: '登录页', exact: true })).toBeNull();
});

it.each(['design-system', 'states'])('does not expose the %s showcase through a business-client URL', async view => {
  await signIn(); history.replaceState(null, '', '/?intro=0&view='+view); await mount();
  await waitFor(() => expect(host!.textContent).toContain('没有找到此页面'));
  expect(host!.textContent).not.toMatch(/设计系统|设计组件展示/);
});

describe('one Mist entry with real authentication and workspace state', () => {
  it('keeps a dirty page through two queued browser Back requests',async()=>{
    pageBackProbe.enabled=true;pageBackProbe.guardTopbar=true;await signIn();await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());await click(getByRole(host!,'button',{name:'打开准确版本'}));await click(getByRole(host!,'button',{name:'切换同版本批次'}));const depth=history.state.mistDepth,draft=getByRole(host!,'textbox',{name:'本批次草稿'}) as HTMLInputElement;input(draft,'连续返回前的未保存资料');act(()=>{history.back();history.back();});await waitFor(()=>expect(queryByRole(host!,'dialog',{name:'离开测试草稿？'})).not.toBeNull());expect(history.state.mistDepth).toBe(depth);expect(currentRoute().batchId).toBe('batch-b');await click(getByRole(host!,'button',{name:'继续编辑测试草稿'}));expect(draft.value).toBe('连续返回前的未保存资料');
  });
  it('does not execute a deferred navigation after the declaring identity has exited',async()=>{
    pageBackProbe.enabled=true;pageBackProbe.guardTopbar=true;await signIn();await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());await click(getByRole(host!,'button',{name:'打开准确版本'}));input(getByRole(host!,'textbox',{name:'本批次草稿'}) as HTMLInputElement,'退出身份前未保存资料');await click(getByRole(getByRole(host!,'navigation',{name:'主导航'}),'button',{name:'开发与寻样'}));const pending=pageBackProbe.requested;expect(pending).toBeTruthy();await act(async()=>auth.logout());await waitFor(()=>expect(queryByRole(host!,'form',{name:'登录'})).not.toBeNull());const url=location.href;await act(async()=>pending?.());expect(location.href).toBe(url);expect(queryByRole(host!,'textbox',{name:'本批次草稿'})).toBeNull();
  });
  it('guards browser Forward and keeps the original index when editing continues',async()=>{
    pageBackProbe.enabled=true;pageBackProbe.guardTopbar=true;await signIn();await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());await click(getByRole(host!,'button',{name:'打开准确版本'}));await click(getByRole(host!,'button',{name:'转到订单测试页'}));act(()=>history.back());await waitFor(()=>expect(currentRoute().view).toBe('development/detail'));const depth=history.state.mistDepth,draft=getByRole(host!,'textbox',{name:'本批次草稿'}) as HTMLInputElement;input(draft,'未保存的前进前资料');act(()=>history.forward());await waitFor(()=>expect(queryByRole(host!,'dialog',{name:'离开测试草稿？'})).not.toBeNull());expect(currentRoute().view).toBe('development/detail');expect(history.state.mistDepth).toBe(depth);await click(getByRole(host!,'button',{name:'继续编辑测试草稿'}));expect(draft.value).toBe('未保存的前进前资料');act(()=>history.forward());await waitFor(()=>expect(queryByRole(host!,'dialog',{name:'离开测试草稿？'})).not.toBeNull());await click(getByRole(host!,'button',{name:'放弃测试草稿并继续'}));await waitFor(()=>expect(currentRoute().view).toBe('orders/detail'));
  });
  it('guards a multi-entry browser traversal without deleting the current draft or history position',async()=>{
    pageBackProbe.enabled=true;pageBackProbe.guardTopbar=true;await signIn();await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());await click(getByRole(host!,'button',{name:'打开准确版本'}));await click(getByRole(host!,'button',{name:'切换同版本批次'}));const depth=history.state.mistDepth,draft=getByRole(host!,'textbox',{name:'本批次草稿'}) as HTMLInputElement;input(draft,'跨两条历史前的未保存资料');act(()=>history.go(-2));await waitFor(()=>expect(queryByRole(host!,'dialog',{name:'离开测试草稿？'})).not.toBeNull());expect(history.state.mistDepth).toBe(depth);expect(currentRoute().batchId).toBe('batch-b');await click(getByRole(host!,'button',{name:'继续编辑测试草稿'}));expect(draft.value).toBe('跨两条历史前的未保存资料');act(()=>history.go(-2));await waitFor(()=>expect(queryByRole(host!,'dialog',{name:'离开测试草稿？'})).not.toBeNull());await click(getByRole(host!,'button',{name:'放弃测试草稿并继续'}));await waitFor(()=>expect(queryByRole(host!,'region',{name:'首页测试接缝'})).not.toBeNull());
  });
  it('asks the page before sidebar navigation and commits only the confirmed destination',async()=>{
    pageBackProbe.enabled=true;pageBackProbe.guardTopbar=true;await signIn();await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());await click(getByRole(host!,'button',{name:'打开准确版本'}));const draft=getByRole(host!,'textbox',{name:'本批次草稿'}) as HTMLInputElement;input(draft,'尚未保存的侧栏切页资料');await click(getByRole(getByRole(host!,'navigation',{name:'主导航'}),'button',{name:'开发与寻样'}));await waitFor(()=>expect(queryByRole(host!,'dialog',{name:'离开测试草稿？'})).not.toBeNull());expect(currentRoute().id).toBe('dev-a');await click(getByRole(host!,'button',{name:'继续编辑测试草稿'}));expect(draft.value).toBe('尚未保存的侧栏切页资料');await click(getByRole(getByRole(host!,'navigation',{name:'主导航'}),'button',{name:'开发与寻样'}));await click(getByRole(host!,'button',{name:'放弃测试草稿并继续'}));await waitFor(()=>expect(new URLSearchParams(location.search).get('view')).toBe('development'));
  });
  it('restores browser history while a page decides whether to leave its unsaved draft',async()=>{
    pageBackProbe.enabled=true;pageBackProbe.guardTopbar=true;await signIn();await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());await click(getByRole(host!,'button',{name:'打开准确版本'}));const draft=getByRole(host!,'textbox',{name:'本批次草稿'}) as HTMLInputElement;input(draft,'尚未保存的浏览器返回资料');act(()=>history.back());await waitFor(()=>expect(queryByRole(host!,'dialog',{name:'离开测试草稿？'})).not.toBeNull());expect(currentRoute().id).toBe('dev-a');expect(new URLSearchParams(location.search).get('view')).toBe('development/detail');await click(getByRole(host!,'button',{name:'继续编辑测试草稿'}));expect(draft.value).toBe('尚未保存的浏览器返回资料');act(()=>history.back());await waitFor(()=>expect(queryByRole(host!,'dialog',{name:'离开测试草稿？'})).not.toBeNull());await click(getByRole(host!,'button',{name:'放弃测试草稿并继续'}));await waitFor(()=>expect(queryByRole(host!,'region',{name:'首页测试接缝'})).not.toBeNull());
  });
  it('does not label an unsaved local form as company data already saved',async()=>{
    await signIn();await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());await click(getByRole(host!,'button',{name:'打开准确版本'}));input(getByRole(host!,'textbox',{name:'本批次草稿'}) as HTMLInputElement,'尚未提交的开发参数');expect(host!.querySelector('.mist-sync')?.textContent||'').not.toContain('已保存');expect(workspaces.actors.get('staff-a').run).not.toHaveBeenCalled();
  });
  it('lets the topbar back use the current page unsaved-change action before history navigation',async()=>{
    pageBackProbe.enabled=true;pageBackProbe.guardTopbar=true;await signIn();await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());await click(getByRole(host!,'button',{name:'打开准确版本'}));
    const draft=getByRole(host!,'textbox',{name:'本批次草稿'}) as HTMLInputElement;input(draft,'尚未保存的开发参数');await click(getByRole(host!,'button',{name:'返回开发与寻样'}));
    await waitFor(()=>expect(queryByRole(host!,'dialog',{name:'离开测试草稿？'})).not.toBeNull());expect(currentRoute().id).toBe('dev-a');expect(draft.value).toBe('尚未保存的开发参数');
    await click(getByRole(host!,'button',{name:'继续编辑测试草稿'}));input(draft,'继续编辑后的开发参数');await click(getByRole(host!,'button',{name:'返回开发与寻样'}));expect(getByRole(host!,'dialog',{name:'离开测试草稿？'})).toBeTruthy();expect(draft.value).toBe('继续编辑后的开发参数');
  });
  it('removes a previous page back action before falling back to navigation history',async()=>{
    pageBackProbe.enabled=true;pageBackProbe.guardTopbar=true;await signIn();await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());await click(getByRole(host!,'button',{name:'打开准确版本'}));await click(getByRole(host!,'button',{name:'转到订单测试页'}));expect(currentRoute().view).toBe('orders/detail');await click(getByRole(host!,'button',{name:'返回订单管理'}));await waitFor(()=>expect(currentRoute().view).toBe('development/detail'));expect(currentRoute().id).toBe('dev-a');
  });
  it('keeps ordinary detail history navigation when a page has not opted into topbar handling',async()=>{
    pageBackProbe.enabled=true;await signIn();await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());await click(getByRole(host!,'button',{name:'打开准确版本'}));await click(getByRole(host!,'button',{name:'返回开发与寻样'}));await waitFor(()=>expect(queryByRole(host!,'region',{name:'首页测试接缝'})).not.toBeNull());expect(queryByRole(host!,'region',{name:'开发列表测试接缝'})).toBeNull();
  });
  it('keeps the real search input and keyboard focus through URL query changes without executing business commands', async () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    await signIn(); history.replaceState(null, '', '/?view=search'); await mount();
    await waitFor(() => expect(queryByRole(host!, 'textbox', { name: '搜索关键词' })).not.toBeNull());
    const field = getByRole(host!, 'textbox', { name: '搜索关键词' }) as HTMLInputElement;
    for (const query of ['ZXQ-FIRST', 'ZXQ-SECOND']) {
      input(field, query); await act(async () => field.focus());
      await act(async () => field.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
      await waitFor(() => expect(new URLSearchParams(location.search).get('section')).toBe(query));
      expect(getByRole(host!, 'textbox', { name: '搜索关键词' })).toBe(field);
      expect(document.activeElement).toBe(field); expect(field.value).toBe(query);
    }
    expect(currentContext().run).not.toHaveBeenCalled();
  });
  it('automatically enters the server-backed local workspace and switches identities without a password form', async () => {
    const profiles=[{id:'local-operator',name:'本地业务员'},{id:'local-reviewer',name:'本地审批人'}];
    let profileId='local-operator';
    for (const profile of profiles) workspaces.actors.set(profile.id,context(profile.id));
    override=(url,init)=>{
      if(url.pathname!=='/api/mist/session')return null;
      if(init.method==='POST')profileId=JSON.parse(String(init.body)).profileId;
      return Promise.resolve(json({mode:'local',user:{...user(profileId,['*']),displayName:profiles.find(p=>p.id===profileId)!.name},profiles}));
    };
    await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());
    expect(queryByRole(host!,'form',{name:'登录'})).toBeNull();
    expect(host!.querySelector('input[type="password"]')).toBeNull();
    expect(requests.some(r=>r.path.includes('/auth/'))).toBe(false);
    await click(getByRole(host!,'button',{name:'打开准确版本'}));
    input(getByRole(host!,'textbox',{name:'本批次草稿'}) as HTMLInputElement,'属于原身份的草稿');
    await click(host!.querySelector<HTMLButtonElement>('.mist-me')!);
    const drawer=host!;await waitFor(()=>expect(getByRole(host!,'heading',{name:'我的账号'})).toBeTruthy());
    expect(queryByRole(drawer,'button',{name:'退出登录'})).toBeNull();
    await click(getByRole(drawer,'button',{name:'本地审批人'}));
    await waitFor(()=>expect(new URLSearchParams(location.search).get('view')).toBe('cockpit'));
    expect(queryByRole(host!,'dialog',{name:'本地身份'})).toBeNull();
    expect(queryByRole(host!,'textbox',{name:'本批次草稿'})).toBeNull();
    const switchRequest=requests.find(r=>r.path==='/api/mist/session'&&r.method==='POST');
    expect(switchRequest?.body).toEqual({profileId:'local-reviewer'});
    await click(host!.querySelector<HTMLButtonElement>('.mist-me')!);
    expect(getByRole(host!, 'heading', { name: '我的账号' })).toBeTruthy();expect(host!.textContent).toContain('本地审批人');
  });

  it('shows a neutral reconnect action without claiming local identity when session discovery fails', async () => {
    override=url=>url.pathname==='/api/mist/session'?Promise.resolve(json({message:'公司暂不可达'},503)):null;
    await mount();await waitFor(()=>expect(host!.textContent).toContain('公司暂不可达'));
    expect(queryByRole(host!,'form',{name:'登录'})).toBeNull();
    expect(queryByRole(host!,'button',{name:'重新连接公司'})).not.toBeNull();expect(host!.textContent).not.toContain('本地工作身份');
    expect(requests.some(r=>r.path.includes('/auth/'))).toBe(false);
  });
  it('returns to the company login after retrying discovery without loading anonymous business data',async()=>{
    override=url=>url.pathname==='/api/mist/session'?Promise.resolve(json({message:'连接中断'},503)):null;
    await mount();await waitFor(()=>expect(queryByRole(host!,'button',{name:'重新连接公司'})).not.toBeNull());
    override=undefined;await click(getByRole(host!,'button',{name:'重新连接公司'}));
    await waitFor(()=>expect(queryByRole(host!,'form',{name:'登录'})).not.toBeNull());expect(host!.textContent).not.toContain('本地工作身份');expect(probes.home).not.toHaveBeenCalled();
  });

  it('keeps StrictMode boot behind real /me verification without loading a business page anonymously', async () => {
    const response = deferred<Response>(); override = url => url.pathname.endsWith('/auth/me') ? response.promise : null;
    await mount(); expect(probes.home).not.toHaveBeenCalled(); expect(probes.development).not.toHaveBeenCalled();
    expect(probes.workspace).not.toHaveBeenCalled();
    expect(host!.querySelector('form')).toBeNull(); expect(requests.every(request => request.path.endsWith('/auth/me') || request.path==='/api/mist/session')).toBe(true);
    await act(async () => response.resolve(json({ message: '未登录' }, 401)));
    await waitFor(() => expect(queryByRole(host!, 'form', { name: '登录' })).not.toBeNull());
    expect(probes.home).not.toHaveBeenCalled(); expect(probes.workspace).not.toHaveBeenCalled(); expect(requests.every(request => request.method === 'GET')).toBe(true);
  });

  it('preserves every authorized deep-link identifier through a real login response', async () => {
    const expected = { view: 'development/detail', id: 'dev-a', versionId: 'version-a', batchId: 'batch-a', section: 'overview', customerId: 'customer-a', orderLineId: 'line-a', productionId: 'production-a', detail: 'full' };
    history.replaceState(null, '', '/?intro=0&theme=light&' + new URLSearchParams(expected));
    await mount(); await waitFor(() => expect(queryByRole(host!, 'form', { name: '登录' })).not.toBeNull());
    const response = deferred<Response>(); override = url => url.pathname.endsWith('/auth/login') ? response.promise : null;
    input(host!.querySelector('input[type="email"]')!, 'staff-a'); input(host!.querySelector('input[type="password"]')!, 'password');
    await act(async () => host!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(probes.detail).not.toHaveBeenCalled(); expect(requests.filter(request => request.path.endsWith('/auth/login'))).toHaveLength(1);
    actor = user('staff-a'); workspaces.actors.set(actor.id, context(actor.id)); await act(async () => response.resolve(json({ user: actor, token: 'token-staff-a' })));
    await waitFor(() => expect(currentRoute()).toMatchObject(expected));
    for (const [key, value] of Object.entries(expected)) expect(new URLSearchParams(location.search).get(key)).toBe(value);
    expect(probes.home).not.toHaveBeenCalled();
  });

  it.each(['workspace-settings','company-settings','system-settings','settings'])('denies %s without company settings permission', async view => {
    await signIn('staff-a', ['products:read']); history.replaceState(null,'','/?intro=0&view='+view);
    await mount(); await waitFor(()=>expect(host!.textContent).toContain('没有查看权限'));
    expect(probes.settings).not.toHaveBeenCalled(); expect(queryByRole(host!,'button',{name:'公司资料'})).toBeNull();
  });
  it('keeps organization facts visible but hides company administration from staff',async()=>{
    await signIn('staff-a',['products:read']);await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());
    await click(host!.querySelector<HTMLButtonElement>('.mist-ws')!);
    expect(queryByRole(host!,'button',{name:'公司设置'})).toBeNull();expect(host!.querySelector('#mist-organization')).toBeTruthy();
  });
  it('shows department context and opens authorized company settings without workspace switching', async () => {
    await signIn('staff-a',['products:read','settings:system:read']);await mount();await waitFor(() => expect(probes.home).toHaveBeenCalled());
    await waitFor(()=>expect(host!.textContent).toContain('当前部门'));expect(host!.textContent).not.toContain('切换公司');
    const entry=[...host!.querySelectorAll('button')].find(button=>button.textContent?.includes('当前部门'))!;await click(entry);expect(entry.getAttribute('aria-expanded')).toBe('true');expect(host!.querySelector('#mist-organization')?.getAttribute('hidden')).toBeNull();expect(queryByRole(host!,'dialog')).toBeNull();await click(getByRole(host!.querySelector('#mist-organization')!,'menuitem',{name:'公司资料'}));
    expect(new URLSearchParams(location.search).get('view')).toBe('company-settings');expect(new URLSearchParams(location.search).get('section')).toBe('profile');expect(probes.settings).toHaveBeenCalled();expect(host!.textContent).not.toContain('没有查看权限');
    expect(host!.textContent).not.toContain('创建空白公司');expect(host!.textContent).not.toContain('创建演示公司');
  });
  it('switches a member appearance locally without writing owner-managed settings', async () => {
    await signIn(); const ctx = currentContext();
    ctx.workspace!.ownerId = 'another-owner';
    ctx.workspace!.access = { role: 'member', canManageMembers: false, hidden: [] };
    await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    await click(getByRole(host!, 'button', { name: '切换深色' }));
    expect(host!.querySelector('.mist-root')?.getAttribute('data-theme')).toBe('dark');
    expect(ctx.run).not.toHaveBeenCalled(); expect(ctx.state!.settings.theme).toBe('light');
    await click(getByRole(host!, 'button', { name: '切换浅色' }));
    expect(host!.querySelector('.mist-root')?.getAttribute('data-theme')).toBe('light');
    expect(ctx.run).not.toHaveBeenCalled();
  });
  it('keeps the member command-palette theme action local too', async () => {
    await signIn(); const ctx = currentContext();
    ctx.workspace!.ownerId = 'another-owner';
    ctx.workspace!.access = { role: 'member', canManageMembers: false, hidden: [] };
    await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled()); await openSearch();
    input(searchInput(), '切换深浅色');
    await click(getByRole(getByRole(host!, 'dialog', { name: '搜索' }), 'option', { name: /切换深浅色/ }));
    expect(host!.querySelector('.mist-root')?.getAttribute('data-theme')).toBe('dark');
    expect(ctx.run).not.toHaveBeenCalled(); expect(ctx.state!.settings.theme).toBe('light');
  });
  it('switches the theme instantly as a personal preference without writing company settings', async () => {
    await signIn(); const ctx = currentContext();
    ctx.workspace!.access = { role: 'owner', canManageMembers: true, hidden: [] };
    await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    await click(getByRole(host!, 'button', { name: '切换深色' }));
    expect(ctx.run).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'settings.update' }));
    expect(localStorage.getItem('bambook.device.theme')).toBe('"dark"');
    expect(getByRole(host!, 'button', { name: '切换浅色' })).toBeTruthy();
  });
  it.each(['development/detail', 'orders/detail', 'system-settings'])('does not mount an unauthorized direct link to %s', async view => {
    await signIn('limited', []); requests = []; history.replaceState(null, '', `/?intro=0&theme=light&view=${view}&id=dev-a&versionId=version-a`);
    await mount(); await waitFor(() => expect(host!.textContent).toContain('没有查看权限'));
    expect(probes.detail).not.toHaveBeenCalled(); expect(probes.order).not.toHaveBeenCalled(); expect(probes.settings).not.toHaveBeenCalled();
    expect(requests.every(request => (request.path.endsWith('/auth/me') || request.path === '/api/mist/reviews' || request.path === '/api/mist/session' || (request.path === '/api/hr/teams/mine' && request.method === 'GET')))).toBe(true);
  });

  it('preserves exact version, batch, customer, order-line and production history and resets route-local drafts', async () => {
    await signIn(); await mount(); await waitFor(() => expect(queryByRole(host!, 'button', { name: '打开准确版本' })).not.toBeNull());
    await click(getByRole(host!, 'button', { name: '打开准确版本' })); expect(currentRoute()).toMatchObject({ id: 'dev-a', versionId: 'version-a', batchId: 'batch-a', customerId: 'customer-a', orderLineId: 'line-a', productionId: 'production-a' });
    input(getByRole(host!, 'textbox', { name: '本批次草稿' }) as HTMLInputElement, '仅属于批次A');
    await click(getByRole(host!, 'button', { name: '切换同版本批次' })); expect(currentRoute().batchId).toBe('batch-b');
    expect((getByRole(host!, 'textbox', { name: '本批次草稿' }) as HTMLInputElement).value).toBe('');
    await click(getByRole(host!, 'button', { name: '切换工厂版本' })); expect(currentRoute()).toMatchObject({ versionId: 'version-b', batchId: 'batch-c', customerId: 'customer-b', orderLineId: 'line-b', productionId: 'production-b' });
    await act(async () => history.back()); await waitFor(() => expect(currentRoute()).toMatchObject({ versionId: 'version-a', batchId: 'batch-b', section: 'qc', customerId: 'customer-a', orderLineId: 'line-a', productionId: 'production-a' }));
    act(() => root!.unmount()); host!.remove(); root = undefined; host = undefined;
    await mount(); await waitFor(() => expect(currentRoute()).toMatchObject({ id: 'dev-a', versionId: 'version-a', batchId: 'batch-b', section: 'qc', customerId: 'customer-a', orderLineId: 'line-a', productionId: 'production-a' }));
  });

  it('searches live workspace development, orders and customers without reading legacy development endpoints', async () => {
    await signIn(); await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled()); await openSearch();
    input(searchInput(), 'STYLE-staff-a'); await click(getByRole(getByRole(host!, 'dialog', { name: '搜索' }), 'option', { name: /开发-staff-a/ }));
    expect(currentRoute()).toMatchObject({ view: 'development/detail', id: 'dev-staff-a', versionId: 'version-staff-a' });
    await openSearch(); input(searchInput(), 'SO-staff-a'); await click(getByRole(getByRole(host!, 'dialog', { name: '搜索' }), 'option', { name: /SO-staff-a/ }));
    expect(currentRoute()).toMatchObject({ view: 'orders/detail', id: 'order-staff-a' });
    await openSearch(); input(searchInput(), 'C-staff-a'); await click(getByRole(getByRole(host!, 'dialog', { name: '搜索' }), 'option', { name: /^客户-staff-a/ }));
    expect(currentRoute()).toMatchObject({ view: 'crm', id: 'customer-staff-a', customerId: 'customer-staff-a' });
    expect(requests.every(request => (request.path.includes('/auth/') || request.path === '/api/mist/reviews' || request.path === '/api/mist/session' || (request.path === '/api/hr/teams/mine' && request.method === 'GET')))).toBe(true);
  });

  it('does not disclose records from unreadable modules in global search', async () => {
    await signIn('limited', ['orders:read']); await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    await openSearch(); const palette = getByRole(host!, 'dialog', { name: '搜索' });
    expect(palette.textContent).toContain('SO-limited');
    expect(queryByRole(palette, 'option', { name: /开发-limited/ })).toBeNull();
    expect(queryByRole(palette, 'option', { name: /^客户-limited/ })).toBeNull();
  });

  it('does not disclose inaccessible development records through the workspace assistant', async () => {
    await signIn('limited', ['orders:read','ai:chat']); await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true })));
    await waitFor(() => expect(queryByRole(host!, 'dialog', { name: '小竹' })).not.toBeNull());
    const assistant = getByRole(host!, 'dialog', { name: '小竹' });
    expect(assistant.textContent).not.toContain('DEV-limited'); expect(assistant.textContent).not.toContain('开发-limited');
  });

  it('does not restore stale history metadata for a different exact object in the URL', async () => {
    await signIn();
    const target = { view: 'development/detail', id: 'dev-a', versionId: 'version-a', batchId: 'batch-a', section: 'qc', customerId: 'customer-a', orderLineId: 'line-a', productionId: 'production-a' };
    history.replaceState({ mistRoute: { ...target, batchId: 'other-batch', workbenchTarget: { stale: true } } }, '', '/?intro=0&theme=light&' + new URLSearchParams(target));
    await mount(); await waitFor(() => expect(currentRoute()).toMatchObject(target));
    expect(currentRoute().workbenchTarget).toBeUndefined();
  });

  it('replaces search and assistant session content when another account signs in', async () => {
    await signIn('staff-a',['products:read','orders:read','crm:read','ai:chat']); await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled()); await openSearch();
    input(searchInput(), 'STYLE-staff-a'); expect(getByRole(host!, 'dialog', { name: '搜索' }).textContent).toContain('开发-staff-a');
    await signIn('staff-b',['products:read','orders:read','crm:read','ai:chat']); await waitFor(() => expect(queryByRole(host!, 'dialog', { name: '搜索' })).toBeNull());
    await openSearch(); expect(searchInput().value).toBe(''); expect(getByRole(host!, 'dialog', { name: '搜索' }).textContent).toContain('开发-staff-b');
    expect(getByRole(host!, 'dialog', { name: '搜索' }).textContent).not.toContain('开发-staff-a');
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true })));
    await waitFor(() => expect(host!.textContent).toContain('DEV-staff-b'));
    await signIn('staff-c',['products:read','orders:read','crm:read','ai:chat']); await waitFor(() => expect(queryByRole(host!, 'dialog')).toBeNull());
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true })));
    await waitFor(() => expect(host!.textContent).toContain('DEV-staff-c')); expect(host!.textContent).not.toContain('DEV-staff-b');
  });

  it('pops a card for notices that arrive after load, merges several, and clears it when the center opens', async () => {
    await signIn(); const ctx = currentContext();
    ctx.state!.notifications.push({ id: 'old', title: '旧通知', detail: '林舒', at: '2026-10-13T02:00:00Z', readAt: null, target: { view: 'orders/detail', id: 'order-staff-a' } });
    await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    expect(host!.querySelector('.mist-notice-toast')).toBeNull();
    ctx.state = { ...ctx.state!, notifications: [{ id: 'n1', title: 'PO-1 采购审批已批准', detail: '周敏', at: '2026-10-13T03:00:00Z', readAt: null, target: { view: 'orders/detail', id: 'order-staff-a' } }, ...ctx.state!.notifications] };
    await act(async () => publish());
    expect(host!.querySelector('.mist-notice-toast')?.textContent).toContain('PO-1 采购审批已批准');
    ctx.state = { ...ctx.state!, notifications: [{ id: 'n2', title: 'QC-9 报告已回传', detail: '许言', at: '2026-10-13T03:05:00Z', readAt: null, target: { view: 'orders/detail', id: 'order-staff-a' } }, ...ctx.state!.notifications] };
    await act(async () => publish());
    expect(host!.querySelector('.mist-notice-toast')?.textContent).toContain('2 条新通知');
    await click(getByRole(host!, 'button', { name: '通知' }));
    expect(host!.querySelector('.mist-notice-toast')).toBeNull();
  });

  it('does not overlap shell collapse and toast dismiss icons when a notification toast pops up', async () => {
    await signIn('staff-a', ['products:read', 'orders:read', 'crm:read', 'ai:chat']); const ctx = currentContext();
    await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    // Push a fresh Agent failure notice with no shell banners
    ctx.state = { ...ctx.state!, notifications: [{ id: 'agent-fail-1', title: 'Agent 执行失败', detail: '网络超时', at: '2026-10-13T03:10:00Z', readAt: null, target: { view: 'assistant', id: 'task-1', section: 'tasks' } }] };
    await act(async () => publish());
    const region = getByRole(host!, 'region', { name: '系统状态' });
    expect(region.querySelector('.mist-notice-toast')?.textContent).toContain('Agent 执行失败');
    // Must render only the toast dismiss button, never an overlapping shell collapse icon
    expect(region.querySelectorAll('.mist-shell-notices-close')).toHaveLength(0);
    expect(region.querySelectorAll('.mist-notice-toast-x')).toHaveLength(1);
    expect(queryByRole(region, 'button', { name: '收起' })).toBeNull();
    await click(getByRole(region, 'button', { name: '关闭' }));
    expect(host!.querySelector('.mist-notice-toast')).toBeNull();

    // When both a shell banner and a toast exist, collapse stays on the banner while toast keeps its own dismiss button
    ctx.error = '本次读取失败';
    ctx.state = { ...ctx.state!, notifications: [{ id: 'agent-fail-2', title: 'Agent 执行失败', detail: '再次超时', at: '2026-10-13T03:12:00Z', readAt: null, target: { view: 'assistant', id: 'task-2', section: 'tasks' } }, ...ctx.state!.notifications] };
    await act(async () => publish());
    const bothRegion = getByRole(host!, 'region', { name: '系统状态' });
    const noticeCards = Array.from(bothRegion.querySelectorAll<HTMLElement>(':scope > .mist-shell-notice'));
    expect(noticeCards).toHaveLength(2);
    expect(noticeCards[0].querySelector('.mist-shell-notices-close')).not.toBeNull();
    expect(noticeCards[0].querySelector('.mist-notice-toast-x')).toBeNull();
    expect(noticeCards[1].querySelector('.mist-shell-notices-close')).toBeNull();
    expect(noticeCards[1].querySelector('.mist-notice-toast-x')).not.toBeNull();
    await click(getByRole(bothRegion, 'button', { name: '收起' }));
    const afterCollapse = getByRole(host!, 'region', { name: '系统状态' });
    expect(afterCollapse.querySelectorAll('.mist-shell-notices-close')).toHaveLength(0);
    expect(afterCollapse.querySelectorAll('.mist-notice-toast-x')).toHaveLength(1);
  });

  it('marks a notification read before following its precise target and keeps the drawer on rejection', async () => {
    await signIn(); const ctx = currentContext();
    ctx.state!.notifications.push({ id: 'notice-a', title: '审核完成', detail: '指定版本可以继续', at: '2026-10-13', readAt: null, target: { view: 'orders/detail', id: 'order-staff-a', orderLineId: 'line-a', productionId: 'production-a', customerId: 'customer-staff-a' } });
    await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled()); await click(getByRole(host!, 'button', { name: '通知' }));
    const first = deferred<any>(); vi.mocked(ctx.run).mockReturnValueOnce(first.promise);
    await click(getByRole(getByRole(host!, 'dialog', { name: '通知' }), 'button', { name: /审核完成/ }));
    expect(ctx.run).toHaveBeenLastCalledWith({ type: 'notification.read', payload: { id: 'notice-a' } }); expect(probes.order).not.toHaveBeenCalled();
    await act(async () => first.reject(new Error('未保存已读'))); expect(getByRole(host!, 'dialog', { name: '通知' }).textContent).toContain('审核完成'); expect(host!.textContent).toContain('未保存已读');
    const next = deferred<any>(); vi.mocked(ctx.run).mockReturnValueOnce(next.promise);
    await click(getByRole(getByRole(host!, 'dialog', { name: '通知' }), 'button', { name: /审核完成/ })); expect(probes.order).not.toHaveBeenCalled();
    await act(async () => next.resolve({ requestId: 'notice-read', revision: 1, result: {} }));
    expect(currentRoute()).toMatchObject({ view: 'orders/detail', id: 'order-staff-a', orderLineId: 'line-a', productionId: 'production-a', customerId: 'customer-staff-a' });
    expect(queryByRole(host!, 'dialog', { name: '通知' })).toBeNull();
  });

  it('awaits the global recovery receipt, retains failed intent and clears only acknowledged pending state', async () => {
    await signIn(); const ctx = currentContext(); ctx.pending = { workspaceId: 'workspace-staff-a', requestId: 'original-request', expectedRevision: 0, kind: 'command', command: { type: 'settings.update', payload: { density: 'compact' } } };
    await mount(); await waitFor(() => expect(queryByRole(host!, 'button', { name: '核对原请求' })).not.toBeNull());
    const first = deferred<any>(); vi.mocked(ctx.recover).mockReturnValueOnce(first.promise);
    await click(getByRole(host!, 'button', { name: '核对原请求' })); expect(ctx.recover).toHaveBeenCalledTimes(1); expect(host!.textContent).toContain('上次操作的结果需要核对');
    await act(async () => first.reject(new Error('原请求仍待核对'))); expect(host!.textContent).toContain('原请求仍待核对'); expect(ctx.pending?.requestId).toBe('original-request');
    vi.mocked(ctx.recover).mockImplementationOnce(async () => { ctx.pending = null; ctx.workspace!.revision = 1; publish(); return { requestId: 'original-request', revision: 1, result: {} }; });
    await click(getByRole(host!, 'button', { name: '核对原请求' })); expect(host!.textContent).not.toContain('上次操作的结果需要核对'); expect(ctx.run).not.toHaveBeenCalled();
  });

  it('clears account-local panels, messages and page drafts on logout and shows real login', async () => {
    await signIn(); await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    await click(getByRole(host!, 'button', { name: '打开准确版本' })); input(getByRole(host!, 'textbox', { name: '本批次草稿' }) as HTMLInputElement, '私有未提交输入');
    await click(host!.querySelector<HTMLButtonElement>('.mist-me')!); expect(getByRole(host!, 'heading', { name: '我的账号' })).toBeTruthy(); expect(new URLSearchParams(location.search).get('view')).toBe('account');
    await click(getByRole(host!, 'button', { name: /安全/ }));
    await click(getByRole(host!, 'button', { name: '退出登录' }));
    await waitFor(() => expect(queryByRole(host!, 'form', { name: '登录' })).not.toBeNull()); expect(queryByRole(host!, 'dialog')).toBeNull(); expect(host!.textContent).not.toContain('私有未提交输入');
    await signIn('staff-b'); await waitFor(() => expect(queryByRole(host!, 'heading', { name: '我的账号' })).not.toBeNull());
    expect(host!.textContent).not.toContain('私有未提交输入');
    expect(requests.filter(request => request.path.endsWith('/auth/logout'))).toHaveLength(1);
  });
  it('lists 智能邮箱 after 日历 in 我的事务 for mailbox readers only; the route still refuses others', async () => {
    const navLabels = () => [...host!.querySelectorAll('nav button, nav a')].map(node => node.textContent?.trim() || '');
    await signIn('mail-reader', ['emails:read']); await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    await waitFor(() => expect(navLabels()).toContain('智能邮箱'));
    const labels = navLabels(); expect(labels.indexOf('智能邮箱')).toBeGreaterThan(labels.indexOf('日历'));
    await click([...host!.querySelectorAll('nav button, nav a')].find(node => node.textContent?.trim() === '智能邮箱') as HTMLElement);
    expect(new URLSearchParams(location.search).get('view')).toBe('emails');
    await waitFor(() => expect(host!.querySelector('h1')?.textContent).toContain('智能邮箱')); expect(host!.textContent).not.toContain('没有查看权限');
    act(() => root!.unmount()); host!.remove(); root = undefined; host = undefined;
    await act(async () => auth.logout()); history.replaceState(null, '', '/?intro=0&theme=light');
    await signIn('no-mail'); await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    expect(navLabels()).not.toContain('智能邮箱');
    await openSearch(); input(searchInput(), '智能邮箱');
    expect(queryByRole(getByRole(host!, 'dialog', { name: '搜索' }), 'option', { name: /智能邮箱/ })).toBeNull();
    act(() => root!.unmount()); host!.remove(); root = undefined; host = undefined;
    history.replaceState(null, '', '/?intro=0&theme=light&view=emails'); await mount();
    await waitFor(() => expect(host!.textContent).toContain('没有查看权限'));
  });
  it('keeps the chosen mailbox and search when a listed email changes the route',async()=>{
    await signIn('mail-context',['emails:read']);const value=currentContext('mail-context'),seed=newModuleFixture({actorName:'业务员',now:'2026-11-01T00:00:00Z',id:()=>crypto.randomUUID()},'demo');value.state!.email=seed.email;
    const account=seed.email.accounts[0],message=seed.email.messages.find(m=>m.accountId===account.id&&m.folder==='inbox')!;account.displayName='业务收件';account.example=false;account.connection='connected';message.example=false;message.read=true;message.subject='Mail view context proof';
    history.replaceState(null,'','/?intro=0&theme=light&view=emails');await mount();await waitFor(()=>expect(host!.querySelector('.mist-mail-listpane')).toBeTruthy());
    await click([...host!.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b=>b.textContent?.includes('业务收件'))!);input(host!.querySelector<HTMLInputElement>('input[placeholder="搜索邮件"]')!,message.subject);
    expect(host!.querySelector('input[placeholder="搜索邮件"]')).toHaveProperty('value',message.subject);await click(getByRole(host!,'option',{name:/Mail view context proof/}));
    await waitFor(()=>expect(new URLSearchParams(location.search).get('id')).toBe(message.id));expect(host!.querySelector('input[placeholder="搜索邮件"]')).toHaveProperty('value',message.subject);expect([...host!.querySelectorAll('.mist-mail-navitem[data-active]')].some(b=>b.textContent?.includes('业务收件'))).toBe(true);
  });
  it('opens approvals outside the menu from global search and restores it from a direct link', async () => {
    await signIn(); await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    await openSearch(); input(searchInput(), '审批与放行');
    await click(getByRole(getByRole(host!, 'dialog', { name: '搜索' }), 'option', { name: /审批与放行/ }));
    expect(new URLSearchParams(location.search).get('view')).toBe('approvals');
    await waitFor(() => expect(host!.textContent).toContain('没有待你审批的事项'));
    act(() => root!.unmount()); host!.remove(); root = undefined; host = undefined;
    await mount(); await waitFor(() => expect(host!.textContent).toContain('没有待你审批的事项'));
    expect(host!.querySelector('h1')?.textContent).toContain('审批与放行'); expect(host!.textContent).not.toContain('没有查看权限');
  });
  it('splits ⌘K development creation into three entries and lands the palette and sidebar on the exact tab', async () => {
    const qs = () => Object.fromEntries(new URLSearchParams(location.search));
    const palette = async (text: string, name: RegExp) => { await openSearch(); input(searchInput(), text); await click(getByRole(getByRole(host!, 'dialog', { name: '搜索' }), 'option', { name })); };
    await signIn('staff-a',['products:read','products:write','orders:read','crm:read']); await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    await openSearch(); input(searchInput(), '新建');
    const labels = [...getByRole(host!, 'dialog', { name: '搜索' }).querySelectorAll('button')].map(button => button.textContent || '');
    expect(labels.some(label => label.startsWith('新建成衣开发案'))).toBe(true); expect(labels.some(label => label.startsWith('新建面料开发案'))).toBe(true); expect(labels.some(label => label.startsWith('新建面料寻样'))).toBe(true);
    expect(labels.some(label => label.startsWith('新建开发案'))).toBe(false);
    input(searchInput(), '新建成衣开发案'); await click(getByRole(getByRole(host!, 'dialog', { name: '搜索' }), 'option', { name: /^新建成衣开发案/ })); expect(qs()).toMatchObject({ view: 'development/new', section: 'garment' }); expect(qs().id).toBeUndefined();
    await palette('新建面料开发案', /^新建面料开发案/); expect(qs()).toMatchObject({ view: 'development/new', section: 'fabric' });
    await palette('新建面料寻样', /^新建面料寻样/); expect(qs()).toMatchObject({ view: 'development', id: 'new', section: 'sourcing' });
    await palette('面料开发', /^面料开发.*开发与寻样/); expect(qs()).toMatchObject({ view: 'development', section: 'fabric' }); expect(qs().id).toBeUndefined();
    await waitFor(() => expect(probes.development).toHaveBeenCalled());
    await click(getByRole(host!, 'button', { name: /^我的工作/ })); expect(qs().view).toBe('cockpit');
    await click(getByRole(host!, 'button', { name: /^开发与寻样/ })); expect(qs()).toMatchObject({ view: 'development', section: 'fabric' });
    await palette('面料寻样', /^面料寻样.*开发与寻样/); expect(qs()).toMatchObject({ view: 'development', section: 'sourcing' });
    act(() => root!.unmount()); host!.remove(); root = undefined; host = undefined;
    await mount(); expect(qs()).toMatchObject({ view: 'development', section: 'sourcing' });
    await click(getByRole(host!, 'button', { name: /^我的工作/ })); await click(getByRole(host!, 'button', { name: /^开发与寻样/ })); expect(qs()).toMatchObject({ view: 'development', section: 'sourcing' });
  });
  it('opens the notification center outside the menu from global search and restores it from a direct link', async () => {
    await signIn(); await mount(); await waitFor(() => expect(probes.home).toHaveBeenCalled());
    await openSearch(); input(searchInput(), '通知中心');
    await click(getByRole(getByRole(host!, 'dialog', { name: '搜索' }), 'option', { name: /通知中心/ }));
    expect(new URLSearchParams(location.search).get('view')).toBe('notifications');
    await waitFor(() => expect(host!.querySelector('h1')?.textContent).toContain('通知中心'));
    act(() => root!.unmount()); host!.remove(); root = undefined; host = undefined;
    await mount(); await waitFor(() => expect(host!.querySelector('h1')?.textContent).toContain('通知中心'));
    expect(host!.textContent).not.toContain('没有查看权限'); expect(host!.textContent).toContain('全部标为已读'); expect(host!.textContent).not.toContain('通知订阅');
  });
  it('keeps the supplier search while opening its exact record', async () => {
    await signIn('staff-a',['suppliers:read']);
    const state=currentContext().state!;
    state.market.suppliers=[
      {id:'supplier-a',code:'SA',name:'甲工厂',type:'成衣加工',country:'中国',address:'',capabilities:'',capacity:0,capacityUnit:'件',leadDays:0,status:'active',blockReason:'',contacts:[],fileIds:[],note:'',createdAt:'2026-10-13',updatedAt:'2026-10-13'},
      {id:'supplier-b',code:'SB',name:'乙工厂',type:'成衣加工',country:'中国',address:'',capabilities:'',capacity:0,capacityUnit:'件',leadDays:0,status:'active',blockReason:'',contacts:[],fileIds:[],note:'',createdAt:'2026-10-13',updatedAt:'2026-10-13'},
    ];
    history.replaceState({},'', '/?intro=0&view=suppliers&theme=light');
    await mount();await waitFor(()=>expect(host!.querySelector('[aria-label="供应商列表"]')).not.toBeNull());
    const query=host!.querySelector<HTMLInputElement>('input[placeholder^="搜索名称"]')!;input(query,'乙工厂');
    await waitFor(()=>expect([...host!.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].some(item=>item.textContent?.includes('甲工厂'))).toBe(false));
    const row=[...host!.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find(item=>item.textContent?.includes('乙工厂'))!;await click(row);
    expect(new URLSearchParams(location.search).get('id')).toBe('supplier-b');
    await waitFor(()=>expect(host!.querySelector('[aria-label="记录预览"]')?.textContent).toContain('乙工厂'));
    expect(host!.querySelector<HTMLInputElement>('input[placeholder^="搜索名称"]')!.value).toBe('乙工厂');
  });

  it('returns to the workbench after switching through an empty loading state to another workspace', async()=>{
    await signIn();await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());
    await click(getByRole(host!,'button',{name:'打开准确版本'}));expect(currentRoute().view).toBe('development/detail');
    const ctx=currentContext();const next=fixture('next-workspace');
    await act(async()=>{ctx.workspace=null;ctx.state=null;ctx.loading=true;publish();});
    await act(async()=>{ctx.workspace={id:'next-workspace',ownerId:'staff-a',name:'Next workspace',revision:0,state:next};ctx.state=next;ctx.loading=false;publish();});
    await waitFor(()=>expect(new URLSearchParams(location.search).get('view')).toBe('cockpit'));
    expect(queryByRole(host!,'region',{name:'准确对象测试接缝'})).toBeNull();
  });

});

it('shows the signed-in member identity instead of the shared workspace owner nickname',async()=>{
  await signIn('finance-member');
  const shared=currentContext('finance-member');
  shared.workspace!.ownerId='another-owner';
  shared.state!.settings.profileName='公司所有者昵称';
  await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());
  expect(queryByRole(host!,'button',{name:/公司所有者昵称/})).toBeNull();
  expect(getByRole(host!,'button',{name:/finance-member.*业务员/})).toBeTruthy();
});

it('keeps the owner custom workspace nickname on the owner account',async()=>{
  await signIn('owner-member');
  currentContext('owner-member').state!.settings.profileName='本人的显示名';
  await mount();await waitFor(()=>expect(probes.home).toHaveBeenCalled());
  expect(getByRole(host!,'button',{name:/本人的显示名.*业务员/})).toBeTruthy();
});

it('hides AI entry points and creation commands for a read-only account',async()=>{await signIn('read-only',['products:read','orders:read','crm:read']);await mount();expect(queryByRole(host!,'button',{name:'问小竹'})).toBeNull();expect(queryByRole(document.body,'button',{name:'唤出小竹'})).toBeNull();expect(queryByRole(host!,'button',{name:/小竹 查询/})).toBeNull();act(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',metaKey:true,bubbles:true})));expect(queryByRole(host!,'dialog',{name:'小竹'})).toBeNull();await openSearch();input(searchInput(),'新建');const dialog=getByRole(host!,'dialog',{name:'搜索'});expect(dialog.textContent).not.toContain('新建成衣开发案');expect(dialog.textContent).not.toContain('新建面料开发案');});

it('recognizes server rejections caused by a missing approver setup', () => {
  for (const message of ['尚未配置当前业务的供应商承诺审批人', '尚未配置当前业务域的有效订单审批负责人', '超量出运须审批，但尚未配置除申请人外的订单审批负责人', '尚无除申请人外的有效订单审批负责人', '合同变更须由申请人以外的供应商承诺审批人审批，请先增设一名审批人']) expect(approverMissing(message)).toBe(true);
  expect(approverMissing('数据已被他人修改，请刷新')).toBe(false);
});

it('maps setup gaps to the company settings section that fixes them', () => {
  expect(settingsGap('尚未配置当前业务的供应商承诺审批人')?.section).toBe('approvals');
  expect(settingsGap('请先补全公司抬头')?.section).toBe('profile');
  expect(settingsGap('当前没有可审批「5 万元以上档」的审批人，请联系管理员配置部门主管或授予该档审批权限')?.section).toBe('jobs');
  expect(settingsGap('本次付款需要两级审批；当前只有 周岚 能审批，缺少第二位审批人。请联系管理员为另一位领导授予「5 万元以上档」或「首笔付款加签（总经理级）」审批权限')?.section).toBe('jobs');
  expect(settingsGap('采购单不存在')).toBeNull();
});
