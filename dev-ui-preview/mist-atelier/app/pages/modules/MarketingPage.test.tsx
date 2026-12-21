// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKET_PAGES } from './MarketPages';
import { CAMPAIGN_NEXT, campaignLeads, campaignReminder } from './MarketingPage';
import { isMarketRevisionConflict } from './marketShared';
import { Nav } from '../../nav';
import { takeComposeIntent } from '../../runtime/composeIntent';
import { createMistState, type MistState } from '../../../../../server/src/shared/mistWorkspace';
const bridge = vi.hoisted(() => ({ current: null as any, permissions: true as boolean | string[] }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current }));
vi.mock('../../runtime/auth', () => { const useMistSession = () => ({ user: { id: 'sales' }, hasPermission: (permission: string) => Array.isArray(bridge.permissions) ? bridge.permissions.includes(permission) : bridge.permissions, hasRole: () => false, canAccessView: () => true }); return { useMistSession, useOptionalMistSession: useMistSession }; });
let host: HTMLDivElement, root: Root | undefined, state: MistState; const go = vi.fn();
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; go.mockReset(); bridge.permissions = true;
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-14T04:00:00Z'));
  let n = 0; state = createMistState({ id: () => `marketing-test-${++n}`, now: '2026-10-14T02:00:00.000Z', actorName: '演示' }, 'demo');
  bridge.current = { state, workspace: { id: 'ws-marketing', revision: 1 }, loading: false, saving: false, error: '', pending: null, run: vi.fn(async () => ({ result: { id: 'saved' } })), refresh: vi.fn(), uploadFile: vi.fn(), downloadFile: vi.fn() };
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; host?.remove(); vi.useRealTimers(); });
async function mount(id?: string, section?: string, detail?: 'full') {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); const Page = MARKET_PAGES.marketing;
  await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'marketing', id, section, detail }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
}
const button = (label: string, scope: ParentNode = document.body) => [...scope.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
async function click(label: string, scope: ParentNode = document.body) { const b = button(label, scope); expect(b, label).toBeTruthy(); await act(async () => b!.click()); }
async function fill(label: string, value: string) {
  const e = document.body.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const proto = e.tagName === 'SELECT' ? HTMLSelectElement.prototype : e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  expect(e, label).toBeTruthy(); await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(e, value); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); });
}
describe('营销推广工作台', () => {
  it('只统计活动准确来源线索，不混入展会，不将过期已转线索算逾期', () => {
    const c = state.market.campaigns.find(c => c.name.startsWith('AW27'))!, l = state.market.leads.find(l => l.source === 'campaign' && l.status !== 'Converted')!;
    state.market.leads.forEach(l => { l.followUpDate = '2026-12-01'; });
    state.market.leads.push({ ...l, id: 'other', source: 'show', parentId: c.id }, { ...l, id: 'converted', status: 'Converted', followUpDate: '2026-01-01' });
    expect(campaignLeads(state.market.leads, c.id).some(x => x.id === 'other')).toBe(false);
    c.actualCost = '4000'; c.endDate = '2026-10-01'; l.followUpDate = '2026-10-10';
    expect(campaignReminder(c, state.market.leads, '2026-10-14')).toMatchObject({ overdue: 1, ended: true, overBudget: true });
    expect(CAMPAIGN_NEXT.Completed).toEqual([]); expect(CAMPAIGN_NEXT.Draft).not.toContain('Completed');
  });
  it('工作台筛选无结果可清除，详情展示原币预算与禁用发送原因', async () => {
    const c = state.market.campaigns.find(c => c.name.startsWith('AW27'))!; await mount(c.id);
    const detail = host.querySelector(`[data-campaign-detail="${c.id}"]`)!;
    expect(detail.textContent).toContain('USD 3000.00'); expect(detail.textContent).toContain('发送推广邮件');
    expect(button('发送推广邮件', detail)).toBeTruthy();
    const search = host.querySelector('input[placeholder="搜索活动、编号、负责人或目标群体"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '不存在活动'); search.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(host.textContent).toContain('没有符合条件的活动'); await click('清除筛选'); expect(host.textContent).not.toContain('没有符合条件的活动');
    expect(bridge.current.run).not.toHaveBeenCalled();
  });
  it('终态必须确认后才提交真实命令；失败保留确认框与重试', async () => {
    const c = state.market.campaigns.find(c => c.name.startsWith('AW27'))!; c.status = 'Active'; await mount(c.id);
    await click('完成活动'); expect(bridge.current.run).not.toHaveBeenCalled();
    const d = document.querySelector('[role="dialog"]')!; expect(d.textContent).toContain('不能直接恢复');
    bridge.current.run.mockRejectedValueOnce(new Error('版本冲突，请重新载入')); await click('确认', d);
    expect(d.textContent).toContain('版本冲突，请重新载入'); await click('确认', d);
    expect(bridge.current.run).toHaveBeenLastCalledWith({ type: 'market.campaign.status', payload: { id: c.id, status: 'Completed' } }, { expectedRevision: 1 });
  });
  it('只读账号可看活动但不能编辑、推进或发送', async () => {
    bridge.permissions = false; const c = state.market.campaigns.find(c => c.name.startsWith('AW27'))!; await mount(c.id);
    expect(host.textContent).toContain('只读查看'); expect(button('创建活动')).toBeUndefined();
    expect(button('编辑活动')!.disabled).toBe(true); expect(button('完成活动')!.disabled).toBe(true);
    expect(button('管理线索')!.disabled).toBe(false); expect(bridge.current.run).not.toHaveBeenCalled();
  });
  it('线索转 CRM 使用准确来源与既有命令，缺业务板块不凭需求文字猜', async () => {
    const c = state.market.campaigns.find(c => c.name.startsWith('AW27'))!, l = state.market.leads.find(x => x.source === 'campaign' && x.parentId === c.id && x.status !== 'Converted')!;
    l.status = 'New'; await mount(l.id, `campaign-leads:${c.id}`); await click('转入 CRM');
    const d = document.querySelector('[role="dialog"]')!; expect(d.textContent).toContain(`新建客户：${l.company}`);
    expect((d.querySelector('[aria-label="业务板块"]') as HTMLSelectElement).value).toBe('');
    await click('转入 CRM', d); expect(bridge.current.run).toHaveBeenCalledWith({ type: 'market.lead.convertToCrm', payload: { id: l.id, customerId: undefined, opportunity: null } }, { expectedRevision: 1 });
  });
  it.each([true, false])('营销线索发起开发沿用现行 products:write，允许=%s', async allowed => {
    bridge.permissions = ['marketing:read', 'marketing:write', 'relations:read', 'relations:write', 'products:read', allowed ? 'products:write' : 'development:write'];
    const c = state.market.campaigns.find(c => c.name.startsWith('AW27'))!, l = state.market.leads.find(x => x.source === 'campaign' && x.parentId === c.id)!;
    l.status = 'Converted'; l.customerId = state.customers[0].id;
    await mount(l.id, `campaign-leads:${c.id}`);
    expect(button('从客户发起开发')!.disabled).toBe(!allowed);
    await click('从客户发起开发');
    if (allowed) expect(go).toHaveBeenCalledWith('development/new', undefined, { customerId: l.customerId });
    else expect(go).not.toHaveBeenCalled();
  });
  it('已转线索可回客户和开发，已流失必须先恢复联系', async () => {
    const c = state.market.campaigns.find(c => c.name.startsWith('AW27'))!, l = state.market.leads.find(x => x.source === 'campaign' && x.parentId === c.id && x.status !== 'Converted')!;
    l.status = 'Converted'; l.customerId = state.customers[0].id; await mount(l.id, `campaign-leads:${c.id}`);
    expect(button('转入 CRM')!.disabled).toBe(true); await click('从客户发起开发');
    expect(go).toHaveBeenCalledWith('development/new', undefined, { customerId: l.customerId });
    await act(async () => root!.unmount()); root = undefined; host.remove(); l.status = 'Lost'; await mount(l.id, `campaign-leads:${c.id}`);
    expect(button('转入 CRM')!.disabled).toBe(true); expect(host.textContent).toContain('请先恢复联系');
  });
  it('画册预览 Prepared 使用冻结快照；生成 PDF 后才能用邮箱发送', async () => {
    const b = state.market.lookbooks[0]; b.status = 'Prepared'; b.snapshots = [{ id: b.productIds[0], sku: 'FROZEN-SKU', name: '冻结产品名称', specification: '冻结规格' }];
    await mount(b.id, 'lookbooks', 'full'); expect(host.textContent).toContain('冻结产品名称'); expect(host.textContent).toContain('冻结规格');
    expect(button('生成画册 PDF')!.disabled).toBe(false); expect(button('用邮箱发送')!.disabled).toBe(true);
    expect(bridge.current.run).not.toHaveBeenCalled();
  });
  it.each([
    { status: 'Draft', current: true, allowed: false },
    { status: 'Prepared', current: false, allowed: false },
    { status: 'Prepared', current: true, allowed: true },
    { status: 'Archived', current: true, allowed: true },
  ] as const)('画册 $status 当前文件=$current，邮箱交接=$allowed', async ({ status, current, allowed }) => {
    takeComposeIntent('sales:ws-marketing');
    const b = state.market.lookbooks[0] as any;
    b.status = status; b.documents = [{ id: 'print-current', kind: 'LOOKBOOK', fileId: 'book-pdf', number: 'LB-1' }];
    b.currentDocumentId = current ? 'print-current' : undefined;
    state.files.push({ id: 'book-pdf', name: 'lookbook.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'ws/book-pdf', createdAt: '2026-10-14T01:00:00Z' });
    await mount(b.id, 'lookbooks', 'full');
    expect(button('用邮箱发送')!.disabled).toBe(!allowed);
    if (allowed) {
      await click('用邮箱发送');
      expect(takeComposeIntent('sales:ws-marketing')?.fileIds).toEqual(['book-pdf']);
      expect(go).toHaveBeenCalledWith('emails');
    } else {
      expect(button('下载历史 PDF')).toBeTruthy();
      expect(button('下载 PDF')).toBeUndefined();
      await click('用邮箱发送'); expect(go).not.toHaveBeenCalled();
    }
  });
  it('失效来源深链不提供新建线索入口', async () => {
    await mount(undefined, 'campaign-leads:missing'); expect(host.textContent).toContain('来源活动不存在'); expect(button('新建')).toBeUndefined();
  });
  it('双层筛选条使用 mist-filter-bar 分组并保留无障碍分组名与等宽期间数字', async () => {
    await mount();
    const filterBar = host.querySelector('.mist-filter-bar');
    expect(filterBar).not.toBeNull();
    expect(filterBar!.querySelector('[role="group"][aria-label="活动状态"]')).not.toBeNull();
    expect(filterBar!.querySelector('[role="group"][aria-label="活动提醒"]')).not.toBeNull();
    expect(host.querySelector('[role="cell"] .mist-num')).not.toBeNull();
  });
  it('W68-Fix-E: 无活动或筛选为空时禁用导出按钮，有数据时恢复可点击', async () => {
    await mount();
    expect(button('导出', host)!.disabled).toBe(false);
    const search = host.querySelector('input[placeholder="搜索活动、编号、负责人或目标群体"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '无匹配关键词'); search.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(button('导出', host)!.disabled).toBe(true);
    await click('清除筛选');
    expect(button('导出', host)!.disabled).toBe(false);

    await act(async () => root!.unmount()); root = undefined; host.remove();
    state.market.campaigns = [];
    await mount();
    expect(button('导出', host)!.disabled).toBe(true);
  });
  it('W95 NICE: campaignReminder guards non-finite budget/actualCost', () => {
    const c = { ...state.market.campaigns[0], actualCost: 'invalid', budget: '1000' };
    expect(campaignReminder(c, state.market.leads, '2026-10-14').overBudget).toBe(false);
    expect(campaignReminder({ ...c, actualCost: '2000', budget: 'bad' }, state.market.leads, '2026-10-14').overBudget).toBe(false);
  });
  it('W107: paginates campaign list at 20/page, resets on filter, and clamps on immutable shrink', async () => {
    const base = state.market.campaigns[0];
    const makeCampaigns = (count: number, prefix: string) =>
      Array.from({ length: count }, (_, i) => {
        const n = String(i + 1).padStart(2, '0');
        return { ...base, id: `pg-camp-${prefix}-${n}`, code: `CMP-${prefix}-${n}`, name: `活动-${prefix}-${n}`, endDate: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`, status: 'Draft' as const };
      });
    const setCampaigns = (campaigns: typeof state.market.campaigns) => {
      state = { ...state, market: { ...state.market, campaigns } };
      bridge.current = { ...bridge.current, state };
    };
    const rerender = async () => {
      const Page = MARKET_PAGES.marketing;
      await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'marketing' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
    };
    setCampaigns([...makeCampaigns(22, 'KEEP'), ...makeCampaigns(20, 'DROP')]);
    await mount();
    const table = () => host.querySelector('[aria-label="营销活动列表"]')!;
    const rowsOf = () => [...table().querySelectorAll('.mist-tr')];
    expect(rowsOf()).toHaveLength(20);
    expect(host.textContent).toContain('1 / 3');
    expect(host.textContent).toContain('全部 · 42');

    await act(async () => (host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click());
    await act(async () => (host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click());
    expect(host.textContent).toContain('3 / 3');
    expect(rowsOf()).toHaveLength(2);

    // Filter 42 -> 22 => resets immediately to 1 / 2
    const search = host.querySelector('input[placeholder="搜索活动、编号、负责人或目标群体"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'CMP-KEEP-');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.textContent).toContain('1 / 2');
    expect(rowsOf()).toHaveLength(20);

    // Move to 2/2 then immutably shrink 22 -> 20 -> 21 without changing filter
    await act(async () => (host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click());
    expect(host.textContent).toContain('2 / 2');
    expect(rowsOf()).toHaveLength(2);

    setCampaigns([...makeCampaigns(20, 'KEEP'), ...makeCampaigns(20, 'DROP')]);
    await rerender();
    expect(host.querySelector('.mist-tfoot-pg')).toBeNull();
    expect(rowsOf()).toHaveLength(20);

    setCampaigns([...makeCampaigns(21, 'KEEP'), ...makeCampaigns(20, 'DROP')]);
    await rerender();
    expect(host.textContent).toContain('1 / 2');
    expect(rowsOf()).toHaveLength(20);
  });

  it('W126: LeadList 与产品画册按 20 条/页分页且支持翻页', async () => {
    const c = state.market.campaigns.find(x => x.name.startsWith('AW27'))!;
    const leadTemplate = state.market.leads.find(x => x.source === 'campaign' && x.parentId === c.id)!;
    state.market.leads = Array.from({ length: 22 }, (_, i) => ({
      ...leadTemplate,
      id: `lead-pg-${i + 1}`,
      name: `Lead-${String(i + 1).padStart(2, '0')}`,
      company: `Company-${i + 1}`,
      status: 'New',
      followUpDate: `2026-11-${String(Math.min(28, i + 1)).padStart(2, '0')}`,
    }));
    await mount(undefined, `campaign-leads:${c.id}`);
    expect(host.querySelectorAll('.mist-tr')).toHaveLength(20);
    expect(host.textContent).toContain('1 / 2');
    await act(async () => (host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click());
    expect(host.textContent).toContain('2 / 2');
    expect(host.querySelectorAll('.mist-tr')).toHaveLength(2);

    await act(async () => root!.unmount());
    root = undefined;
    host.remove();

    const bookTemplate = state.market.lookbooks[0];
    state.market.lookbooks = Array.from({ length: 22 }, (_, i) => ({
      ...bookTemplate,
      id: `book-pg-${i + 1}`,
      name: `Lookbook-${String(i + 1).padStart(2, '0')}`,
      status: 'Draft',
      snapshots: [],
    }));
    await mount(undefined, 'lookbooks');
    expect(host.querySelectorAll('.mist-tr')).toHaveLength(20);
    expect(host.textContent).toContain('1 / 2');
    await act(async () => (host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click());
    expect(host.textContent).toContain('2 / 2');
    expect(host.querySelectorAll('.mist-tr')).toHaveLength(2);
  });

  it('W126-R2: LeadPool 按 20 条/页分页并响应筛选重置；转 CRM 锁定开窗 revision（含 0）且 409 提示关闭重开', async () => {
    // 1) LeadPool 22 条进行中线索 -> 1/2 (20 行) -> 2/2 (2 行) -> 搜索重置回 1/1
    const c = state.market.campaigns.find(x => x.name.startsWith('AW27'))!;
    const leadTpl = state.market.leads.find(x => x.source === 'campaign' && x.parentId === c.id)!;
    state.market.leads = Array.from({ length: 22 }, (_, i) => ({
      ...leadTpl,
      id: `pool-${i + 1}`,
      name: `PoolLead-${String(i + 1).padStart(2, '0')}`,
      company: i === 21 ? 'SpecialTargetCo' : `PoolCo-${i + 1}`,
      status: 'New',
      followUpDate: `2026-11-${String(Math.min(28, i + 1)).padStart(2, '0')}`,
    }));
    await mount(undefined, 'leads');
    expect(host.querySelectorAll('.mist-tr')).toHaveLength(20);
    expect(host.textContent).toContain('1 / 2');
    await act(async () => (host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click());
    expect(host.textContent).toContain('2 / 2');
    expect(host.querySelectorAll('.mist-tr')).toHaveLength(2);
    const search = host.querySelector('input[placeholder="搜索联系人、公司、邮箱或需求"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'SpecialTargetCo');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.querySelectorAll('.mist-tr')).toHaveLength(1);
    expect(host.textContent).toContain('SpecialTargetCo');
    await act(async () => root!.unmount());
    root = undefined;
    host.remove();

    // 2) revision === 0 也必须携带 expectedRevision: 0
    bridge.current.workspace = { id: 'ws-marketing', revision: 0 };
    const lead0 = state.market.leads[0];
    await mount(lead0.id, `campaign-leads:${c.id}`);
    await click('转入 CRM');
    const dlg0 = document.querySelector('[role="dialog"]')!;
    await click('转入 CRM', dlg0);
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.lead.convertToCrm', payload: { id: lead0.id, customerId: undefined, opportunity: null } },
      { expectedRevision: 0 },
    );
    await act(async () => root!.unmount());
    root = undefined;
    host.remove();

    // 3) 开窗后 workspace.revision 递增仍锁定旧 expectedRevision；409 提示关闭重开并调用 dismissError(originalMessage)
    const dismissError = vi.fn();
    bridge.current.dismissError = dismissError;
    bridge.current.workspace = { id: 'ws-marketing', revision: 3 };
    await mount(lead0.id, `campaign-leads:${c.id}`);
    await click('转入 CRM');
    bridge.current.workspace = { id: 'ws-marketing', revision: 4 };
    const Page = MARKET_PAGES.marketing;
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'marketing', id: lead0.id, section: `campaign-leads:${c.id}` }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
    bridge.current.run.mockRejectedValueOnce(Object.assign(new Error('raw rev conflict'), { status: 409, code: 'REVISION_CONFLICT' }));
    const dlg = document.querySelector('[role="dialog"]')!;
    await click('转入 CRM', dlg);
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.lead.convertToCrm', payload: { id: lead0.id, customerId: undefined, opportunity: null } },
      { expectedRevision: 3 },
    );
    expect(dismissError).toHaveBeenCalledWith('raw rev conflict');
    expect(dlg.textContent).toContain('资料已刷新，请关闭后重新打开。');

    // 4) 409 CONFLICT（同名客户）原样透传、不被改写
    dismissError.mockClear();
    const dupErr = Object.assign(new Error('已有同名客户 Acme（C1），请选择该客户'), { status: 409, code: 'CONFLICT' });
    expect(isMarketRevisionConflict(dupErr)).toBe(false);
    bridge.current.run.mockRejectedValueOnce(dupErr);
    await click('转入 CRM', dlg);
    expect(dlg.textContent).toContain('已有同名客户 Acme（C1），请选择该客户');
    expect(dlg.textContent).not.toContain('资料已刷新，请关闭后重新打开。');
    expect(dismissError).not.toHaveBeenCalledWith('资料已刷新，请关闭后重新打开。');

    // 5) 409 REQUEST_CONFLICT 原样保留 mistPendingCommand、不被误判为 REVISION_CONFLICT
    const pendingMarker = { requestId: 'req-1', workspaceId: 'ws-marketing', actorId: 'sales' };
    const reqConflictErr = Object.assign(new Error('原请求处理中'), { status: 409, code: 'REQUEST_CONFLICT', mistPendingCommand: pendingMarker });
    expect(isMarketRevisionConflict(reqConflictErr)).toBe(false);
    expect(reqConflictErr.mistPendingCommand).toBe(pendingMarker);
    bridge.current.run.mockRejectedValueOnce(reqConflictErr);
    await click('转入 CRM', dlg);
    expect(dlg.textContent).toContain('原请求处理中');
    expect(dlg.textContent).not.toContain('资料已刷新，请关闭后重新打开。');
  });

  it('W145 Pack A: 画册归档确认框捕获打开时刻 expectedRevision（非点击确认时刻）、失败保留原版本重试、单调推进、consumedRevision 防重放、0/无版本兼容与 A->B->A 丢弃过期回执', async () => {
    const b = state.market.lookbooks[0];
    b.status = 'Draft';
    const repaintLookbooks = async (id: string, detail?: 'full') => {
      const Page = MARKET_PAGES.marketing;
      await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'marketing', id, section: 'lookbooks', detail }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
    };

    // 1) Open Archive confirm dialog at rev 5, background advances to 9 -> MUST send 5
    bridge.current.workspace = { id: 'ws-mkt', revision: 5 };
    await mount(b.id, 'lookbooks', 'full');
    await click('归档');
    bridge.current.workspace = { id: 'ws-mkt', revision: 9 };
    await repaintLookbooks(b.id, 'full');
    const dlg = document.querySelector('[role="dialog"]')!;
    bridge.current.run.mockRejectedValueOnce(new Error('归档暂未成功'));
    await click('归档', dlg);
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.lookbook.status', payload: { id: b.id, status: 'Archived' } },
      { expectedRevision: 5 },
    );
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    // Retry still sends 5; receipt advances monotonically to 12
    bridge.current.run.mockResolvedValueOnce({ revision: 12, result: { id: b.id } });
    await click('归档', dlg);
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.lookbook.status', payload: { id: b.id, status: 'Archived' } },
      { expectedRevision: 5 },
    );

    // 2) Lagging refresh to 7 still sends monotonic 12; missing receipt revision consumes 12
    bridge.current.workspace = { id: 'ws-mkt', revision: 7 };
    await repaintLookbooks(b.id, 'full');
    bridge.current.run.mockResolvedValueOnce({ result: { id: b.id } });
    await click('准备资料');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.lookbook.status', payload: { id: b.id, status: 'Prepared' } },
      { expectedRevision: 12 },
    );

    // Lagging refresh <= 12 omits expectedRevision (single-arg)
    bridge.current.workspace = { id: 'ws-mkt', revision: 12 };
    await repaintLookbooks(b.id, 'full');
    await click('准备资料');
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

    // Strictly newer revision 13 clears consumed and sends 13
    bridge.current.workspace = { id: 'ws-mkt', revision: 13 };
    await repaintLookbooks(b.id, 'full');
    await click('准备资料');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.lookbook.status', payload: { id: b.id, status: 'Prepared' } },
      { expectedRevision: 13 },
    );

    // 3) revision === 0 boundary on PDF generation & A->B->A drops stale downloadFile + receipt
    b.status = 'Prepared';
    bridge.current.workspace = { id: 'ws-pdf-0', revision: 0 };
    await repaintLookbooks(b.id, 'full');
    bridge.current.run.mockResolvedValueOnce({ revision: 1, result: { fileId: 'pdf-0' } });
    await click('生成画册 PDF');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.lookbook.document', payload: { id: b.id } },
      { expectedRevision: 0 },
    );

    // Missing revision -> single-arg call
    bridge.current.workspace = { id: 'ws-pdf-norev' };
    await repaintLookbooks(b.id, 'full');
    bridge.current.run.mockResolvedValueOnce({ result: { fileId: 'pdf-norev' } });
    await click('生成画册 PDF');
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

    // A -> B -> A while archive dialog is open closes it, and while PDF run is in flight drops downloadFile
    bridge.current.workspace = { id: 'ws-A', revision: 4 };
    await repaintLookbooks(b.id, 'full');
    await click('归档');
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    bridge.current.workspace = { id: 'ws-B', revision: 8 };
    await repaintLookbooks(b.id, 'full');
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    let resolvePdf!: (v: unknown) => void;
    bridge.current.workspace = { id: 'ws-A', revision: 4 };
    await repaintLookbooks(b.id, 'full');
    bridge.current.downloadFile.mockClear();
    bridge.current.run.mockImplementationOnce(() => new Promise(res => { resolvePdf = res; }));
    await click('生成画册 PDF');
    bridge.current.workspace = { id: 'ws-B', revision: 8 };
    await repaintLookbooks(b.id, 'full');
    bridge.current.workspace = { id: 'ws-A', revision: 4 };
    await repaintLookbooks(b.id, 'full');
    await act(async () => { resolvePdf({ revision: 66, result: { fileId: 'stale-pdf' } }); });
    expect(bridge.current.downloadFile).not.toHaveBeenCalled();

    // Subsequent PDF & status actions in ws-A must NOT use dropped revision 66
    await click('生成画册 PDF');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.lookbook.document', payload: { id: b.id } },
      { expectedRevision: 4 },
    );
    bridge.current.workspace = { id: 'ws-A', revision: 4 };
    await repaintLookbooks(b.id, 'full');
    await click('退回草稿');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.lookbook.status', payload: { id: b.id, status: 'Draft' } },
      { expectedRevision: 4 },
    );
  });

  it('W145 Neon fix (BLOCKER-1): 切公司 A->B（含 A 已有 ack）后新建/编辑画册与线索均在点击时刻捕获 B 版本，绝不抛切公司死锁错误', async () => {
    const b = state.market.lookbooks[0];
    b.status = 'Draft';
    const paintLookbooks = async (id?: string, detail?: 'full') => {
      const Page = MARKET_PAGES.marketing;
      await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'marketing', id, section: 'lookbooks', detail }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
    };

    // 1) Lookbooks: in ws-A advance ack to 9, then switch to ws-B (rev 2) with NO open dialog
    bridge.current.workspace = { id: 'ws-A', revision: 3 };
    await mount(b.id, 'lookbooks', 'full');
    bridge.current.run.mockResolvedValueOnce({ revision: 9, result: { id: b.id } });
    await click('准备资料');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.lookbook.status', payload: { id: b.id, status: 'Prepared' } },
      { expectedRevision: 3 },
    );

    b.status = 'Draft';
    bridge.current.workspace = { id: 'ws-B', revision: 2 };
    await paintLookbooks(b.id, 'full');

    // Click 编辑画册 in ws-B -> must capture rev 2 and save without scope error
    await click('编辑');
    expect(host.textContent).not.toContain('当前账号或公司已变化');
    await fill('画册名称', 'B公司新名称');
    await click('下一步');
    await click('确认保存');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.lookbook.save', payload: expect.objectContaining({ id: b.id, input: expect.objectContaining({ name: 'B公司新名称' }) }) }),
      { expectedRevision: 2 },
    );

    // Click 新建画册 in ws-B (after switching from ws-B rev 2 -> ws-C rev 7)
    bridge.current.workspace = { id: 'ws-C', revision: 7 };
    await paintLookbooks(undefined, undefined);
    await click('新建');
    await fill('画册名称', 'C公司画册');
    await fill('产品', state.market.products[0].id);
    await click('下一步');
    await click('确认保存');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.lookbook.save', payload: expect.objectContaining({ id: undefined, input: expect.objectContaining({ name: 'C公司画册' }) }) }),
      { expectedRevision: 7 },
    );

    // 2) LeadList: switch ws-A -> ws-B and click 新建 / 编辑 线索 -> must capture B's revision without deadlock
    const c = state.market.campaigns.find(x => x.name.startsWith('AW27'))!;
    const l = state.market.leads.find(x => x.source === 'campaign' && x.parentId === c.id && x.status !== 'Converted')!;
    const paintLeads = async (id?: string) => {
      const Page = MARKET_PAGES.marketing;
      await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'marketing', id, section: `campaign-leads:${c.id}` }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
    };
    bridge.current.workspace = { id: 'ws-lead-A', revision: 4 };
    await paintLeads(l.id);
    bridge.current.workspace = { id: 'ws-lead-B', revision: 15 };
    await paintLeads(l.id);

    await click('编辑');
    await fill('联系人', '新B联系人');
    await click('下一步');
    await click('下一步');
    await click('确认保存');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.lead.save', payload: expect.objectContaining({ id: l.id, input: expect.objectContaining({ name: '新B联系人' }) }) }),
      { expectedRevision: 15 },
    );

    bridge.current.workspace = { id: 'ws-lead-C', revision: 21 };
    await paintLeads(undefined);
    await click('新建');
    await fill('联系人', 'C线索人');
    await fill('公司', 'C公司');
    await fill('采购需求', '羊毛面料');
    await click('下一步');
    await click('下一步');
    await click('确认保存');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.lead.save', payload: expect.objectContaining({ id: undefined, input: expect.objectContaining({ name: 'C线索人', company: 'C公司' }) }) }),
      { expectedRevision: 21 },
    );
  });

  it('W145 Neon fix (BLOCKER-2): LookbookActions 在 op.execute 因并发占用早退后不永久卡死按钮锁', async () => {
    const b = state.market.lookbooks[0];
    b.status = 'Prepared';
    b.documents = [{ id: 'doc-1', kind: 'LOOKBOOK', fileId: 'file-1', number: 'LB-1' }];
    b.currentDocumentId = 'doc-1';
    state.files.push({ id: 'file-1', name: 'old.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'ws/old.pdf', createdAt: '2026-10-14T01:00:00Z' });
    bridge.current.workspace = { id: 'ws-pdf-lock', revision: 5 };
    let resolveDownload!: () => void;
    bridge.current.downloadFile.mockImplementationOnce(() => new Promise<void>(res => { resolveDownload = res; }));

    await mount(b.id, 'lookbooks', 'full');
    // Start a download so useMarketOperation lock.current is occupied
    await click('下载 PDF');
    // Force-invoke onClick while op.execute's lock.current is occupied so op.execute returns early
    const regenBtn = button('重新生成 PDF')!;
    expect(regenBtn.disabled).toBe(true);
    await act(async () => { regenBtn.disabled = false; regenBtn.click(); });
    expect(bridge.current.run).not.toHaveBeenCalled();

    // Finish the download -> button must unlock and remain usable (not stuck on localBusy)
    await act(async () => { resolveDownload(); });
    expect(button('重新生成 PDF')!.disabled).toBe(false);
    bridge.current.run.mockResolvedValueOnce({ revision: 6, result: { fileId: 'file-2' } });
    await click('重新生成 PDF');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.lookbook.document', payload: { id: b.id } },
      { expectedRevision: 5 },
    );
  });

  it('W147 Pack A: CampaignWorkbench 状态流转捕获打开时刻 expectedRevision、失败保留原版本重试、0/无版本兼容、consumedRevision 防重放与 A->B->C 无死锁', async () => {
    const c = state.market.campaigns.find(x => x.name.startsWith('AW27'))!;
    c.status = 'Draft';
    bridge.current.workspace = { id: 'ws-c-1', revision: 4 };
    await mount(c.id, 'campaigns');

    // 1) 打开时刻锁定 4，期间后台推进到 9，仍发 4；失败保留弹窗与重试
    await click('开始活动');
    const d1 = document.querySelector('[role="dialog"]')!;
    bridge.current.workspace = { id: 'ws-c-1', revision: 9 };
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'marketing', id: c.id, section: 'campaigns' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MARKET_PAGES.marketing /></Nav.Provider>));
    bridge.current.run.mockRejectedValueOnce(new Error('暂时网络错误'));
    await click('确认', d1);
    expect(d1.textContent).toContain('暂时网络错误');
    expect(bridge.current.run).toHaveBeenLastCalledWith({ type: 'market.campaign.status', payload: { id: c.id, status: 'Active' } }, { expectedRevision: 4 });

    // 重试仍发 4，回执无 revision -> consumedRevision = 4
    bridge.current.run.mockResolvedValueOnce({ result: { id: c.id } });
    await click('确认', d1);
    expect(bridge.current.run).toHaveBeenLastCalledWith({ type: 'market.campaign.status', payload: { id: c.id, status: 'Active' } }, { expectedRevision: 4 });

    // 2) revision 倒退回 4（<= consumed）省略 expectedRevision（单参调用）
    bridge.current.workspace = { id: 'ws-c-1', revision: 4 };
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'marketing', id: c.id, section: 'campaigns' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MARKET_PAGES.marketing /></Nav.Provider>));
    await click('开始活动');
    const d2 = document.querySelector('[role="dialog"]')!;
    bridge.current.run.mockResolvedValueOnce({ revision: 12, result: { id: c.id } });
    await click('确认', d2);
    expect(bridge.current.run.mock.calls.at(-1)).toEqual([{ type: 'market.campaign.status', payload: { id: c.id, status: 'Active' } }]);

    // 3) 0 边界与单调推进 + A -> B -> C 切作用域清理
    bridge.current.workspace = { id: 'ws-c-2', revision: 0 };
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'marketing', id: c.id, section: 'campaigns' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MARKET_PAGES.marketing /></Nav.Provider>));
    await click('开始活动');
    const d3 = document.querySelector('[role="dialog"]')!;
    bridge.current.run.mockResolvedValueOnce({ revision: 2, result: { id: c.id } });
    await click('确认', d3);
    expect(bridge.current.run).toHaveBeenLastCalledWith({ type: 'market.campaign.status', payload: { id: c.id, status: 'Active' } }, { expectedRevision: 0 });

    // 切到 C，再确认无旧弹窗且以 C 的 revision 正常提交
    let resolveStale!: (v: unknown) => void;
    bridge.current.run.mockImplementationOnce(() => new Promise(res => { resolveStale = res; }));
    await click('开始活动');
    await click('确认', document.querySelector('[role="dialog"]')!);
    bridge.current.workspace = { id: 'ws-c-3', revision: 7 };
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'marketing', id: c.id, section: 'campaigns' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MARKET_PAGES.marketing /></Nav.Provider>));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => { resolveStale({ revision: 99, result: { id: c.id } }); });
    await click('开始活动');
    bridge.current.run.mockResolvedValueOnce({ revision: 8, result: { id: c.id } });
    await click('确认', document.querySelector('[role="dialog"]')!);
    expect(bridge.current.run).toHaveBeenLastCalledWith({ type: 'market.campaign.status', payload: { id: c.id, status: 'Active' } }, { expectedRevision: 7 });

    // 无 revision 旧 mock 保持单参调用
    bridge.current.workspace = { id: 'ws-c-legacy' };
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'marketing', id: c.id, section: 'campaigns' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MARKET_PAGES.marketing /></Nav.Provider>));
    await click('开始活动');
    bridge.current.run.mockResolvedValueOnce({ result: { id: c.id } });
    await click('确认', document.querySelector('[role="dialog"]')!);
    expect(bridge.current.run.mock.calls.at(-1)).toEqual([{ type: 'market.campaign.status', payload: { id: c.id, status: 'Active' } }]);
  });

  it('W5-C: keeps LeadList BackLink inside .mist-page, guards prototype status keys, and preserves entity Select labels in en-US', async () => {
    const { ensureEnglishCatalogue, setInterfaceLanguage } = await import('../../../../../services/interfaceLanguage');
    const c = state.market.campaigns.find(x => x.name.startsWith('AW27'))!;
    const lead = state.market.leads.find(x => x.source === 'campaign' && x.parentId === c.id)!;
    lead.followUps = [{ at: '2026-10-14T02:00:00Z', actor: '业务', status: 'toString' as any, note: '原型测试' }];
    await mount(undefined, `campaign-leads:${c.id}`);
    const page = host.querySelector('.mist-page');
    expect(page).not.toBeNull();
    expect(page!.contains(button('返回营销活动', host)!)).toBe(true);

    await act(async () => root!.unmount());
    root = undefined;
    host.remove();
    await mount(lead.id, `campaign-leads:${c.id}`);
    expect(host.textContent).toContain('原型测试');
    expect(host.textContent).not.toContain('function toString');

    // Entity Select labels in campaign editor preserve colliding dict names in en-US
    state.market.seasons.push({ id: 'sea-col', code: 'S1', name: '保存', year: '2026', startDate: '2026-01-01', endDate: '2026-06-30', status: 'active', note: '', createdAt: '', updatedAt: '' } as any);
    state.market.shows.push({ id: 'shw-col', code: 'SH1', name: '状态', location: '上海', startDate: '2026-03-01', endDate: '2026-03-03', status: 'Active', note: '', createdAt: '', updatedAt: '' } as any);
    try {
      await ensureEnglishCatalogue();
      setInterfaceLanguage('en-US');
      await act(async () => root!.unmount());
      root = undefined;
      host.remove();
      await mount();
      const createBtn = host.querySelector<HTMLButtonElement>('button[data-variant="primary"]')!;
      expect(createBtn).toBeTruthy();
      await act(async () => createBtn.click());
      const selects = [...document.querySelectorAll<HTMLSelectElement>('select')];
      const allOpts = selects.flatMap(sel => [...sel.options].map(o => o.textContent || ''));
      expect(allOpts.some(t => t.includes('S1 保存'))).toBe(true);
      expect(allOpts).toContain('状态');
      expect(allOpts).not.toContain('Status');
    } finally {
      act(() => setInterfaceLanguage('zh-CN'));
      localStorage.removeItem('bambook.device.locale');
    }
  });
});
