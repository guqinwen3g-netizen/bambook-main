// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKET_PAGES } from './MarketPages';
import { seasonBusiness, trendCustomers } from './SeasonsPage';
import { Nav } from '../../nav';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';

const bridge = vi.hoisted(() => ({ current: null as any }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current }));
const perms = vi.hoisted(() => ({ deny: new Set<string>() }));
vi.mock('../../runtime/auth', () => { const useMistSession = () => ({ user: { id: 'demo-buyer', displayName: '沈禾' }, hasPermission: (p: string) => !perms.deny.has(p), hasRole: () => false, canAccessView: () => true }); return { useMistSession, useOptionalMistSession: useMistSession }; });
let host: HTMLDivElement, root: Root | undefined, state: MistState; const go = vi.fn();
const season = (code: string) => state.market.seasons.find(s => s.code === code)!;
const show = (name: string) => state.market.shows.find(s => s.name.startsWith(name))!;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; go.mockReset(); perms.deny.clear();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-14T04:00:00Z'));
  let n = 0; const ctx: MistContext = { id: () => `s-test-${++n}`, actorName: '演示', now: '2026-10-14T02:00:00.000Z' };
  state = createMistState(ctx, 'demo');
  bridge.current = { state, run: vi.fn(async () => ({ result: { id: 'saved' } })), error: '', refresh: vi.fn(), loading: false, saving: false, pending: null, upload: vi.fn() };
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; host?.remove(); vi.useRealTimers(); });
async function mount(id?: string, section?: string, detail?: 'full') { host = document.createElement('div'); document.body.append(host); root = createRoot(host); const Page = MARKET_PAGES.seasons; await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'seasons', id, section, detail }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>)); }
const button = (label: string, scope: ParentNode = document.body) => [...scope.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
async function click(b: HTMLButtonElement | undefined) { expect(b).toBeTruthy(); await act(async () => b!.click()); }

describe('季节性与趋势', () => {
  it('季节业务与趋势客户由订单、报价和面料档案推出', () => {
    const b = seasonBusiness(state, season('AW27'));
    expect(b.orders.length).toBeGreaterThan(0); expect(b.trends.length).toBeGreaterThanOrEqual(3); expect(b.shows.length).toBe(1);
    const trend = state.market.trends.find(t => t.name === '软糯双面呢回归')!;
    expect(trendCustomers(state, trend).length).toBeGreaterThan(0);
    const craft = state.market.trends.find(t => t.name === '轻量无衬里结构')!;
    expect(trendCustomers(state, craft)).toEqual([]);
  });
  it('keeps the seasonal lists and exports unavailable until the workspace read succeeds', async () => {
    bridge.current.state = null;
    bridge.current.error = '市场工作区未能读取';
    await mount();
    expect(host.textContent).toContain('数据未加载');
    expect(host.textContent).not.toContain('还没有季节');
    expect(host.textContent).not.toContain('季节 · 0');
    expect(button('导出')?.disabled).toBe(true);
    expect(button('新建季节')?.disabled).toBe(true);
    await click(button('重试'));
    expect(bridge.current.refresh).toHaveBeenCalledTimes(1);
  });
  it('季节页显示时间线、今天线与当前季节的里程碑和业务', async () => {
    await mount(season('AW27').id);
    const tl = host.querySelector('[data-season-timeline]')!;
    expect(tl.querySelectorAll('.mist-season-row').length).toBe(state.market.seasons.length);
    expect(tl.querySelector('.mist-season-today')).toBeTruthy();
    expect(tl.querySelector('.mist-season-bar[data-status="Closed"]')).toBeTruthy();
    expect(host.querySelector('aside.mist-preview')!.textContent).toContain('打开季节详情');
    await act(async () => root!.unmount()); host.remove(); await mount(season('AW27').id, undefined, 'full');
    expect(host.querySelector('[data-season-timeline]')).toBeNull();
    const d = host.querySelector(`[data-season-detail="${season('AW27').id}"]`)!;
    expect(d.textContent).toContain('首样评审'); expect(d.textContent).toContain('订货会'); expect(d.textContent).toContain('21 天后');
    expect(d.querySelector('[data-season-business]')).toBeTruthy();
    await click(button('打开', d)); expect(go).toHaveBeenCalledWith('orders/detail', expect.any(String), undefined);
  });
  it('已结束季节显示回顾操作，趋势详情列出面料档案与客户', async () => {
    await mount(season('AW26').id, undefined, 'full');
    expect(host.querySelector(`[data-season-detail="${season('AW26').id}"]`)!.textContent).toContain('已结束');
    await act(async () => root!.unmount()); host.remove();
    const trend = state.market.trends.find(t => t.name === '软糯双面呢回归')!;
    await mount(trend.id, 'trends', 'full');
    const d = host.querySelector(`[data-trend-detail="${trend.id}"]`)!;
    expect(d.textContent).toContain('Première Vision 面料趋势区');
    expect(d.querySelector('[data-trend-customers]')).toBeTruthy();
    await click(button('客户业务', d)); expect(go).toHaveBeenCalledWith('crm', expect.any(String), expect.objectContaining({ customerId: expect.any(String) }));
  });
  it('展会线索：逾期提醒、已转客户直达商机、转入 CRM 走真实命令', async () => {
    bridge.current.workspace = { id: 'ws-seasons', revision: 7 };
    const pv = show('Première Vision');
    await mount(pv.id, 'shows', 'full');
    const d = host.querySelector(`[data-show-detail="${pv.id}"]`)!;
    expect(d.textContent).toContain('条线索跟进逾期'); expect(d.textContent).toMatch(/逾期 6 天/);
    expect(button('客户业务 · 商机', d)).toBeTruthy();
    const rossi = [...d.querySelectorAll('[role="listitem"]')].find(r => r.textContent?.includes('Anna Rossi'))!;
    await click(button('转入 CRM', rossi));
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('新建客户：Studio Rossi Milano');
    await click(button('转入 CRM', dialog as HTMLElement));
    const lead = state.market.leads.find(l => l.name === 'Anna Rossi')!;
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'market.lead.convertToCrm', payload: expect.objectContaining({ id: lead.id }) }), { expectedRevision: 7 });
  });
  it('旧的展会线索深链落到展会页签', async () => {
    const pv = show('Première Vision');
    await mount(undefined, `show-leads:${pv.id}`);
    expect(host.querySelector('aside.mist-preview')!.textContent).toContain(pv.name);
  });

  it('W29: reopens detail drawer on compact viewport for route.id and legacyShow, and translates 未关联季节 in en-US', async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(max-width: 1180px)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as typeof window.matchMedia;
    try {
      const s1 = state.market.seasons[0];
      const s2 = state.market.seasons[1];
      await mount(s1.id);
      const dlg1 = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(dlg1).toBeTruthy();
      expect(dlg1.textContent).toContain(s1.code);
      await act(async () => (dlg1.querySelector('button[aria-label="关闭"]') as HTMLButtonElement).click());
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      const Page = MARKET_PAGES.seasons;
      await act(async () => {
        root!.render(
          <Nav.Provider value={{ route: { view: 'seasons', id: s2.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <Page />
          </Nav.Provider>,
        );
      });
      const dlg2 = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(dlg2).toBeTruthy();
      expect(dlg2.textContent).toContain(s2.code);
      await act(async () => (dlg2.querySelector('button[aria-label="关闭"]') as HTMLButtonElement).click());
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      // legacyShow 深链同样自动弹出抽屉
      const pv = show('Première Vision');
      await act(async () => {
        root!.render(
          <Nav.Provider value={{ route: { view: 'seasons', section: `show-leads:${pv.id}` }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <Page />
          </Nav.Provider>,
        );
      });
      const dlgShow = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(dlgShow).toBeTruthy();
      expect(dlgShow.textContent).toContain(pv.name);

      // P1-6c: en-US 下「未关联季节」完整翻译
      pv.seasonId = '';
      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      expect(document.body.textContent).toContain('No Season Associated');
      expect(document.body.textContent).not.toContain('未关联季节');
    } finally {
      window.matchMedia = originalMatchMedia;
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W81: gates season review on reports:admin + orders:read, lead convert on marketing:write, and closes drawer/route on void', async () => {
    const s = season('AW26');
    perms.deny.add('reports:admin');
    await mount(s.id, undefined, 'full');
    const reviewBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement;
    expect(reviewBtn.disabled).toBe(true);
    expect(reviewBtn.title).toContain('报表管理');

    await act(async () => root!.unmount()); host.remove();
    perms.deny.clear();
    perms.deny.add('orders:read');
    await mount(s.id, undefined, 'full');
    const reviewBtn2 = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement;
    expect(reviewBtn2.disabled).toBe(true);
    expect(reviewBtn2.title).toContain('订单查看');

    await act(async () => root!.unmount()); host.remove();
    perms.deny.clear();
    perms.deny.add('marketing:write');
    const pv = show('Première Vision');
    await mount(pv.id, 'shows', 'full');
    const convertBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === '转入 CRM') as HTMLButtonElement;
    expect(convertBtn.disabled).toBe(true);
    expect(convertBtn.title).toContain('营销写权限');

    // Void closes drawer and navigates to list
    await act(async () => root!.unmount()); host.remove();
    perms.deny.clear();
    await mount(s.id, undefined, 'full');
    await click(button('作废此条'));
    const dlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
    const reason = dlg.querySelector('textarea') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reason, '录入错误');
      reason.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button('作废此条', dlg));
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'market.season.void' }));
    expect(go).toHaveBeenCalledWith('seasons', undefined, { section: 'seasons' });
  });

  it('W81: SeasonTimeline ignores invalid dates and voidBar renders in compact drawer', async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(max-width: 1180px)',
      media: query, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })) as typeof window.matchMedia;
    try {
      state.market.seasons.push({ id: 'bad-s', code: 'SS99', name: 'Bad Date', startDate: 'invalid', endDate: 'invalid', status: 'Planning', milestones: [], note: '', fileIds: [], createdAt: '', updatedAt: '' } as any);
      const s = season('AW26');
      await mount(s.id);
      const tl = host.querySelector('[data-season-timeline]')!;
      expect(tl.textContent).not.toContain('SS99');
      expect(tl.innerHTML).not.toContain('NaN');
      const dlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(button('作废此条', dlg)).toBeTruthy();

      // Navigating route.id -> undefined closes compact drawer
      const Page = MARKET_PAGES.seasons;
      await act(async () => {
        root!.render(<Nav.Provider value={{ route: { view: 'seasons', id: undefined }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>);
      });
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('W95 NICE/S10: avoids NaN day counts for invalid dates and translates season timing and trend types in en-US', async () => {
    state.market.seasons.push({
      id: 'bad-detail', code: 'SS98', name: 'Bad Detail', startDate: 'invalid', endDate: 'invalid',
      status: 'Active', milestones: [{ label: '样衣', date: 'invalid' }], note: '', fileIds: [], createdAt: '', updatedAt: '',
    } as any);
    await mount('bad-detail', undefined, 'full');
    expect(host.textContent).not.toContain('NaN');

    await act(async () => root!.unmount()); host.remove();
    await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
    try {
      await mount(season('AW27').id, undefined, 'full');
      expect(host.textContent).toContain('days left');
      expect(host.textContent).not.toContain('还剩 ');
      await act(async () => root!.unmount()); host.remove();
      const trend = state.market.trends.find(t => t.type === 'fabric')!;
      await mount(trend.id, 'trends', 'full');
      expect(host.textContent).toContain('Fabric');
      expect(host.textContent).not.toContain('面料 ·');
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
    }
  });
  it('W107: paginates seasons, trends, and shows at 20/page with tab reset and immutable clamp', async () => {
    const baseSeason = state.market.seasons[0];
    const baseTrend = state.market.trends[0];
    const baseShow = state.market.shows[0];
    const makeSeasons = (count: number) => Array.from({ length: count }, (_, i) => ({ ...baseSeason, id: `pg-s-${i}`, code: `SS${String(i + 1).padStart(2, '0')}`, name: `季节-${i + 1}`, startDate: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`, endDate: `2026-06-${String((i % 28) + 1).padStart(2, '0')}`, status: 'Active' as const }));
    const makeTrends = (count: number) => Array.from({ length: count }, (_, i) => ({ ...baseTrend, id: `pg-t-${i}`, name: `趋势-${i + 1}` }));
    const makeShows = (count: number) => Array.from({ length: count }, (_, i) => ({ ...baseShow, id: `pg-sh-${i}`, name: `展会-${i + 1}`, startDate: `2026-03-${String((i % 28) + 1).padStart(2, '0')}`, endDate: `2026-03-${String((i % 28) + 1).padStart(2, '0')}` }));
    const setMarket = (seasons: typeof state.market.seasons, trends: typeof state.market.trends, shows: typeof state.market.shows) => {
      state = { ...state, market: { ...state.market, seasons, trends, shows } };
      bridge.current = { ...bridge.current, workspace: { id: 'ws-seasons', revision: 1 }, state };
    };
    const rerender = async (section?: string) => {
      const Page = MARKET_PAGES.seasons;
      await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'seasons', section }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
    };
    setMarket(makeSeasons(22), makeTrends(22), makeShows(22));
    await mount();
    const rowsOf = (label: string) => [...host.querySelector(`[aria-label="${label}"]`)!.querySelectorAll('.mist-tr')];

    // Seasons: 22 => 1/2 -> 2/2 (2 rows) -> clamp 20 (no pg) -> 21 (1/2)
    expect(rowsOf('季节列表')).toHaveLength(20);
    expect(host.textContent).toContain('1 / 2');
    expect(host.querySelectorAll('[data-season-timeline] .mist-season-row')).toHaveLength(22);
    await click(host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement);
    expect(host.textContent).toContain('2 / 2');
    expect(rowsOf('季节列表')).toHaveLength(2);

    setMarket(makeSeasons(20), state.market.trends, state.market.shows);
    await rerender('seasons');
    expect(host.querySelector('.mist-tfoot-pg')).toBeNull();
    expect(rowsOf('季节列表')).toHaveLength(20);

    setMarket(makeSeasons(21), state.market.trends, state.market.shows);
    await rerender('seasons');
    expect(host.textContent).toContain('1 / 2');
    expect(rowsOf('季节列表')).toHaveLength(20);

    // Move to page 2 then switch to trends -> resets immediately to 1/2
    await click(host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement);
    expect(host.textContent).toContain('2 / 2');
    await rerender('trends');
    expect(host.textContent).toContain('1 / 2');
    expect(rowsOf('趋势列表')).toHaveLength(20);
    await click(host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement);
    expect(host.textContent).toContain('2 / 2');
    expect(rowsOf('趋势列表')).toHaveLength(2);

    // Shows: 22 => 1/2 -> 2/2 (2 rows)
    await rerender('shows');
    expect(host.textContent).toContain('1 / 2');
    expect(rowsOf('展会列表')).toHaveLength(20);
    await click(host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement);
    expect(host.textContent).toContain('2 / 2');
    expect(rowsOf('展会列表')).toHaveLength(2);
  });

  it('W126: 季节详情订单与报价各自独立分页，展会详情线索按 20 条/页分页', async () => {
    const s = season('AW27');
    const orderTpl = state.orders[0];
    state.orders = Array.from({ length: 8 }, (_, i) => ({
      ...orderTpl,
      id: `ord-s-${i + 1}`,
      code: `SO-AW27-${i + 1}`,
      season: s.code,
    }));
    const quoteTpl = state.market.quotations[0];
    state.market.quotations = Array.from({ length: 22 }, (_, i) => ({
      ...quoteTpl,
      id: `qt-s-${i + 1}`,
      code: `QT-AW27-${String(i + 1).padStart(2, '0')}`,
      season: s.code,
      status: 'Draft',
      convertedOrderId: null,
    }));
    await mount(s.id, undefined, 'full');
    const sd = host.querySelector(`[data-season-detail="${s.id}"]`)!;
    const ordersBox = sd.querySelector('[data-season-orders]')!;
    expect(ordersBox.textContent).toContain('SO-AW27-6');
    expect(ordersBox.textContent).not.toContain('SO-AW27-7');
    expect(sd.textContent).not.toContain('未显示');
    await click(ordersBox.querySelector('button[aria-label="下一页"]') as HTMLButtonElement);
    expect(sd.querySelector('[data-season-orders]')!.textContent).toContain('SO-AW27-7');
    expect(sd.querySelector('[data-season-orders]')!.textContent).toContain('SO-AW27-8');
    expect(go).not.toHaveBeenCalled();

    const quotesBox = sd.querySelector('[data-season-quotations]')!;
    expect(quotesBox.querySelectorAll('.mist-quote-line')).toHaveLength(20);
    expect(quotesBox.textContent).toContain('1 / 2');
    await click(quotesBox.querySelector('button[aria-label="下一页"]') as HTMLButtonElement);
    expect(sd.querySelector('[data-season-quotations]')!.textContent).toContain('2 / 2');
    expect(sd.querySelector('[data-season-quotations]')!.querySelectorAll('.mist-quote-line')).toHaveLength(2);
    // 订单分页保持在第 2 页，互不干扰
    expect(sd.querySelector('[data-season-orders]')!.textContent).toContain('2 / 2');

    await act(async () => root!.unmount());
    host.remove();

    const pv = show('Première Vision');
    const leadTpl = state.market.leads.find(l => l.source === 'show' && l.parentId === pv.id)!;
    state.market.leads = Array.from({ length: 23 }, (_, i) => ({
      ...leadTpl,
      id: `sl-pg-${i + 1}`,
      name: `ShowLead-${String(i + 1).padStart(2, '0')}`,
      status: 'New',
      followUpDate: `2026-11-${String(Math.min(28, i + 1)).padStart(2, '0')}`,
    }));
    await mount(pv.id, 'shows', 'full');
    const xd = host.querySelector(`[data-show-detail="${pv.id}"]`)!;
    expect(xd.querySelectorAll('[data-show-leads] [role="listitem"]')).toHaveLength(20);
    expect(xd.textContent).toContain('1 / 2');
    await click(xd.querySelector('button[aria-label="下一页"]') as HTMLButtonElement);
    expect(xd.textContent).toContain('2 / 2');
    expect(xd.querySelectorAll('[data-show-leads] [role="listitem"]')).toHaveLength(3);
  });

  it('W126-R2: 展会转 CRM 锁定开窗 revision（含 0）、409 提示关闭重开、且缺少 marketing:write 显示行内说明', async () => {
    const pv = show('Première Vision');
    const lead = state.market.leads.find(l => l.name === 'Anna Rossi')!;

    // 1) revision === 0
    bridge.current.workspace = { id: 'ws-seasons', revision: 0 };
    await mount(pv.id, 'shows', 'full');
    const rossi0 = [...host.querySelectorAll('[data-show-leads] [role="listitem"]')].find(r => r.textContent?.includes('Anna Rossi'))!;
    await click(button('转入 CRM', rossi0));
    const dlg0 = document.body.querySelector('[role="dialog"]')!;
    await click(button('转入 CRM', dlg0 as HTMLElement));
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.lead.convertToCrm', payload: expect.objectContaining({ id: lead.id }) }),
      { expectedRevision: 0 },
    );
    await act(async () => root!.unmount());
    host.remove();

    // 2) 开窗后 revision 递增仍锁定旧值；409 REVISION_CONFLICT 提示关闭重开并调用 dismissError(originalMessage)
    const dismissError = vi.fn();
    bridge.current.dismissError = dismissError;
    bridge.current.workspace = { id: 'ws-seasons', revision: 5 };
    await mount(pv.id, 'shows', 'full');
    const rossi = [...host.querySelectorAll('[data-show-leads] [role="listitem"]')].find(r => r.textContent?.includes('Anna Rossi'))!;
    await click(button('转入 CRM', rossi));
    bridge.current.workspace = { id: 'ws-seasons', revision: 6 };
    const Page = MARKET_PAGES.seasons;
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'seasons', id: pv.id, section: 'shows', detail: 'full' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
    bridge.current.run.mockRejectedValueOnce(Object.assign(new Error('raw season rev conflict'), { status: 409, code: 'REVISION_CONFLICT' }));
    const dlg = document.body.querySelector('[role="dialog"]')!;
    await click(button('转入 CRM', dlg as HTMLElement));
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.lead.convertToCrm', payload: expect.objectContaining({ id: lead.id }) }),
      { expectedRevision: 5 },
    );
    expect(dismissError).toHaveBeenCalledWith('raw season rev conflict');
    expect(dlg.textContent).toContain('资料已刷新，请关闭后重新打开。');

    // 3) 409 CONFLICT 原样透传，409 REQUEST_CONFLICT 不丢失 mistPendingCommand
    bridge.current.run.mockRejectedValueOnce(Object.assign(new Error('已有同名客户 Acme（C1），请选择该客户'), { status: 409, code: 'CONFLICT' }));
    await click(button('转入 CRM', dlg as HTMLElement));
    expect(dlg.textContent).toContain('已有同名客户 Acme（C1），请选择该客户');
    expect(dlg.textContent).not.toContain('资料已刷新，请关闭后重新打开。');

    bridge.current.run.mockRejectedValueOnce(Object.assign(new Error('原请求处理中'), { status: 409, code: 'REQUEST_CONFLICT', mistPendingCommand: { requestId: 'r-1', workspaceId: 'ws-seasons', actorId: 'demo-buyer' } }));
    await click(button('转入 CRM', dlg as HTMLElement));
    expect(dlg.textContent).toContain('原请求处理中');
    expect(dlg.textContent).not.toContain('资料已刷新，请关闭后重新打开。');
    await act(async () => root!.unmount());
    host.remove();

    // 3) 仅缺 marketing:write 时显示行内说明
    perms.deny.add('marketing:write');
    await mount(pv.id, 'shows', 'full');
    expect(host.querySelector(`[data-show-detail="${pv.id}"]`)!.textContent).toContain('需要营销写权限');
  });

  it('W145 Pack A: 季节/回顾/作废锁开窗版本、失败保留重试、单调推进、consumedRevision 防重放、0/无版本兼容与切作用域关窗', async () => {
    const s = season('AW26');
    const repaintFull = async (id: string) => {
      const Page = MARKET_PAGES.seasons;
      await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'seasons', id, detail: 'full' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
    };
    bridge.current.workspace = { id: 'ws-s1', revision: 5 };
    await mount(s.id, undefined, 'full');

    // Open review dialog at rev 5, background advances to 8
    await click([...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    bridge.current.workspace = { id: 'ws-s1', revision: 8 };
    await repaintFull(s.id);
    const dlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
    bridge.current.run.mockRejectedValueOnce(new Error('生成失败'));
    await click([...dlg.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    expect(bridge.current.run).toHaveBeenLastCalledWith({ type: 'market.season.review', payload: { id: s.id } }, { expectedRevision: 5 });
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();

    // Retry still sends 5; receipt advances monotonically to 10
    bridge.current.run.mockResolvedValueOnce({ revision: 10, result: { id: s.id } });
    await click([...dlg.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    expect(bridge.current.run).toHaveBeenLastCalledWith({ type: 'market.season.review', payload: { id: s.id } }, { expectedRevision: 5 });

    // Lagging refresh to 6 still sends monotonic 10; missing receipt revision consumes 10
    bridge.current.workspace = { id: 'ws-s1', revision: 6 };
    await repaintFull(s.id);
    await click([...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    bridge.current.run.mockResolvedValueOnce({ result: { id: s.id } });
    const dlg2 = document.body.querySelector('[role="dialog"]') as HTMLElement;
    await click([...dlg2.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    expect(bridge.current.run).toHaveBeenLastCalledWith({ type: 'market.season.review', payload: { id: s.id } }, { expectedRevision: 10 });

    // Lagging refresh <= 10 omits expectedRevision (single-arg)
    bridge.current.workspace = { id: 'ws-s1', revision: 10 };
    await repaintFull(s.id);
    await click([...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    const dlg3 = document.body.querySelector('[role="dialog"]') as HTMLElement;
    await click([...dlg3.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

    // Strictly newer revision 11 clears consumed and sends 11
    bridge.current.workspace = { id: 'ws-s1', revision: 11 };
    await repaintFull(s.id);
    await click([...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    const dlg4 = document.body.querySelector('[role="dialog"]') as HTMLElement;
    await click([...dlg4.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    expect(bridge.current.run).toHaveBeenLastCalledWith({ type: 'market.season.review', payload: { id: s.id } }, { expectedRevision: 11 });

    // revision === 0 boundary
    bridge.current.workspace = { id: 'ws-s0', revision: 0 };
    await repaintFull(s.id);
    await click([...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    const dlg0 = document.body.querySelector('[role="dialog"]') as HTMLElement;
    await click([...dlg0.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    expect(bridge.current.run).toHaveBeenLastCalledWith({ type: 'market.season.review', payload: { id: s.id } }, { expectedRevision: 0 });

    // A -> B -> A while void is in flight closes dialog and drops stale go() + receipt
    let resolveVoid!: (v: unknown) => void;
    bridge.current.workspace = { id: 'ws-A', revision: 3 };
    await repaintFull(s.id);
    await click(button('作废此条'));
    const voidDlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
    const reason = voidDlg.querySelector('textarea') as HTMLTextAreaElement;
    act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reason, '并发作废'); reason.dispatchEvent(new Event('input', { bubbles: true })); });
    bridge.current.run.mockImplementationOnce(() => new Promise(res => { resolveVoid = res; }));
    await click(button('作废此条', voidDlg));

    bridge.current.workspace = { id: 'ws-B', revision: 9 };
    await repaintFull(s.id);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    bridge.current.workspace = { id: 'ws-A', revision: 3 };
    await repaintFull(s.id);

    go.mockClear();
    await act(async () => { resolveVoid({ revision: 88, result: { id: s.id } }); });
    expect(go).not.toHaveBeenCalled();

    // Subsequent action in ws-A must NOT use dropped revision 88
    await click([...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    const dlgAfter = document.body.querySelector('[role="dialog"]') as HTMLElement;
    await click([...dlgAfter.querySelectorAll('button')].find(b => b.textContent?.includes('回顾')) as HTMLButtonElement);
    expect(bridge.current.run).toHaveBeenLastCalledWith({ type: 'market.season.review', payload: { id: s.id } }, { expectedRevision: 3 });
  });

  it('W181-D: displays season review snapshot date in Asia/Shanghai timezone across UTC midnight', async () => {
    const s = season('AW26');
    s.review = {
      at: '2026-10-14T18:30:00Z',
      orderCount: 1,
      developmentCount: 2,
      productCount: 3,
      amounts: [],
    } as any;
    await mount(s.id, undefined, 'full');
    await click([...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('更新回顾')) as HTMLButtonElement);
    const dlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg.textContent).toContain('将替换 2026-10-15 的回顾快照。');
    expect(dlg.textContent).not.toContain('2026-10-14');
  });
});
