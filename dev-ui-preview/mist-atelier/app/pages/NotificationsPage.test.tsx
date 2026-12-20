// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMistState, applyMistCommand, type MistCommand } from '../../../../server/src/shared/mistWorkspace';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { Nav } from '../nav';
const seam = vi.hoisted(() => ({ value: null as any, route: { view: 'notifications' } as any, session: { sessionKey: 'one', user: { id: 'owner', displayName: '当前员工' }, hasPermission: () => true, canAccessView: (_view: string): boolean => true } }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => seam.value }));
vi.mock('../runtime/auth', () => { const useMistSession = () => seam.session; return { useMistSession, useOptionalMistSession: useMistSession }; });
import { NotificationsPage, notificationRows } from './NotificationsPage';
import { NotificationCenter, NotificationToast, noticeWhen } from '../runtime/NotificationCenter';
import { bindBusinessClock } from '../runtime/businessClock';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, host: HTMLElement, count = 0;
const go = vi.fn();
const ctx = () => ({ id: () => `record-${++count}`, now: '2026-10-15T08:00:00.000Z', actorName: '当前员工', actorId: 'owner' });
const element = () => <MistRoot><ToastProvider><Nav.Provider value={{ route: seam.route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() } as any}><NotificationsPage /></Nav.Provider></ToastProvider></MistRoot>;
const paint = () => root!.render(element());
const render = () => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); act(paint); };
const button = (text: string) => { const value = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text); expect(value).toBeDefined(); return value!; };
const click = async (target: HTMLElement) => act(async () => target.click());
const notes = () => [
  { id: 'n-qc', recipientIds: ['owner'], category: 'qc', title: 'QC 报告已回传', detail: '样品评审通过', at: '2026-10-15T07:00:00Z', readAt: null, target: { view: 'qc-workbench', id: 'qc-1' } },
  { id: 'n-ship', recipientIds: ['owner'], category: 'shipping', title: '出运准备提醒', detail: '本周出运', at: '2026-10-14T07:00:00Z', readAt: null, target: { view: 'shipments', id: 'sh-1' } },
  { id: 'n-old', recipientIds: ['owner'], category: 'general', title: '已读的工作通知', detail: '订单已确认', at: '2026-10-13T07:00:00Z', readAt: '2026-10-13T08:00:00Z', target: { view: 'orders/detail', id: 'o-1' } },
];
it('opens a personal Agent reminder through its own read state and accurate task link',async()=>{
 const notice={id:'agent-task:task:key',taskId:'task',key:'a'.repeat(64),title:'Agent待补充资料',detail:'核对交期',at:'2026-11-01T00:00:00Z',readAt:null,category:'general',target:{view:'assistant',id:'task',section:'tasks'}},read=vi.fn(async()=>{});seam.value.agentTaskNotices={items:[notice],read};render();const row=[...host.querySelectorAll('[role=row]')].find(r=>r.textContent?.includes('Agent待补充资料'))!;expect(row).toBeTruthy();await click(row.querySelector('button')!);expect(read).toHaveBeenCalledWith([notice]);expect(seam.value.run).not.toHaveBeenCalled();expect(go).toHaveBeenCalledWith('assistant','task',{...notice.target,section:'task-origin'});
});
beforeEach(() => {
  vi.clearAllMocks(); count = 0; seam.route = { view: 'notifications' };
  seam.session = { sessionKey: 'one', user: { id: 'owner', displayName: '当前员工' }, hasPermission: () => true, canAccessView: () => true };
  const state = createMistState(ctx(), 'empty'); state.notifications = notes() as any;
  seam.value = { state, workspace: { id: 'w1', name: '空间' }, loading: false, saving: false, pending: null, error: '',
    // The server projects each member's readBy into readAt; mirror that so the page sees its own read state.
    run: vi.fn(async (command: MistCommand) => { const next = applyMistCommand(seam.value.state, command, ctx()).state; next.notifications = next.notifications.map((n: any) => ({ ...n, readAt: n.readBy?.owner ?? n.readAt })); seam.value.state = next; paint(); return { result: {} }; }) };
});
afterEach(() => { if (root) act(() => root!.unmount()); host?.remove(); root = undefined; });

describe('notification center', () => {
  it('filters by read state, type and text, newest first', () => {
    const rows = notes() as any;
    expect(notificationRows(rows, 'unread', 'all', '').map(n => n.id)).toEqual(['n-qc', 'n-ship']);
    expect(notificationRows(rows, 'all', 'all', '').map(n => n.id)).toEqual(['n-qc', 'n-ship', 'n-old']);
    expect(notificationRows(rows, 'all', 'general', '').map(n => n.id)).toEqual(['n-old']);
    expect(notificationRows(rows, 'all', 'all', '订单').map(n => n.id)).toEqual(['n-old']);
  });
  it('shows unread by default and marks one read before opening its exact object', async () => {
    render(); expect(host.querySelector('h1')?.textContent).toContain('通知中心');
    expect(host.textContent).toContain('QC 报告已回传'); expect(host.textContent).not.toContain('已读的工作通知');
    await click([...host.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent?.trim() === '打开')[0]);
    expect(seam.value.run).toHaveBeenCalledWith({ type: 'notification.read', payload: { id: 'n-qc' } });
    expect(go).toHaveBeenCalledWith('qc-workbench', 'qc-1', { view: 'qc-workbench', id: 'qc-1' });
  });
  it('marks everything read through the workspace command', async () => {
    render(); await click(button('全部标为已读'));
    expect(seam.value.run).toHaveBeenCalledWith({ type: 'notification.readAll', payload: {} });
    expect(seam.value.state.notifications.every((n: any) => n.readAt)).toBe(true);
    expect(host.textContent).toContain('没有未读通知'); expect((button('全部标为已读')).disabled).toBe(true);
  });
  it('respects module access and disabled categories, and links to subscription settings', async () => {
    seam.session.canAccessView = (view: string) => view !== 'shipments'; seam.value.state.settings.notifications.qc = false; seam.route = { view: 'notifications', section: 'all' };
    render(); expect(host.textContent).not.toContain('QC 报告已回传'); expect(host.textContent).not.toContain('出运准备提醒'); expect(host.textContent).toContain('已读的工作通知');
    expect(host.textContent).toContain('已关闭：QC 报告回传');
    await click(button('通知订阅')); expect(go).toHaveBeenCalledWith('settings', undefined, { section: 'notify' });
  });
  it('does not fake a read state when the command fails', async () => {
    seam.value.run = vi.fn(async () => { throw new Error('未保存'); }); render();
    await click([...host.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent?.trim() === '打开')[0]);
    expect(go).not.toHaveBeenCalled(); expect(seam.value.state.notifications[0].readAt).toBeNull(); expect(host.textContent).toContain('未保存');
  });
  it('clears the failed notice only when its exact account, company and request are recovered', async () => {
    const pending = { workspaceId: 'w1', requestId: 'notice-read', actorId: 'owner' };
    seam.value.run = vi.fn(async () => { throw Object.assign(new Error('回执未收到'), { mistPendingCommand: pending }); }); render();
    await click([...host.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent?.trim() === '打开')[0]);
    expect(host.textContent).toContain('通知操作未完成');
    for (const other of [{ requestId: 'other' }, { workspaceId: 'other-company' }, { actorId: 'other-person' }]) {
      seam.value.commandRecovery = { ...pending, ...other, revision: 1 }; act(paint);
      expect(host.textContent).toContain('通知操作未完成');
    }
    seam.value.commandRecovery = { ...pending, revision: 1 }; act(paint);
    expect(host.textContent).not.toContain('通知操作未完成');
    expect(go).not.toHaveBeenCalled(); expect(seam.value.run).toHaveBeenCalledTimes(1);
  });
  it('preserves a definite failure when an unrelated workspace request is recovered', async () => {
    seam.value.run = vi.fn(async () => { throw new Error('没有权限'); }); render();
    await click(button('全部标为已读'));
    seam.value.commandRecovery = { workspaceId: 'w1', requestId: 'other', actorId: 'owner', revision: 1 }; act(paint);
    expect(host.textContent).toContain('通知操作未完成'); expect(host.textContent).toContain('没有权限');
  });
  it('adds hover titles and mist-num timestamps on NotificationsPage, NotificationCenter and NotificationToast', () => {
    render();
    const nameEl = host.querySelector<HTMLElement>('.mist-obj-name');
    const metaEl = host.querySelector<HTMLElement>('.mist-obj-meta');
    const timeEl = host.querySelector<HTMLElement>('time.mist-num');
    expect(nameEl?.getAttribute('title')).toBe('QC 报告已回传');
    expect(metaEl?.getAttribute('title')).toBe('样品评审通过');
    expect(timeEl).not.toBeNull();

    const drawerHost = document.createElement('div');
    document.body.append(drawerHost);
    const drawerRoot = createRoot(drawerHost);
    const sample = notes()[0] as any;
    act(() => drawerRoot.render(
      <MistRoot>
        <NotificationCenter
          open
          onClose={vi.fn()}
          items={[sample]}
          digest={[{ id: 'd1', label: '今日待审报价', detail: '2 份待复核', target: { view: 'quotations' } }]}
          digestEnabled
          onOpenItem={vi.fn()}
          onOpenDigest={vi.fn()}
          onReadAll={vi.fn()}
          onViewAll={vi.fn()}
        />
        <NotificationToast items={[sample]} onOpen={vi.fn()} onOpenAll={vi.fn()} onDismiss={vi.fn()} />
      </MistRoot>,
    ));
    const drawerTitles = [...document.body.querySelectorAll<HTMLElement>('.mist-notice-title')];
    const drawerMetas = [...document.body.querySelectorAll<HTMLElement>('.mist-notice-meta')];
    expect(drawerTitles.some(el => el.getAttribute('title') === 'QC 报告已回传')).toBe(true);
    expect(drawerTitles.some(el => el.getAttribute('title') === '今日待审报价')).toBe(true);
    expect(drawerMetas.some(el => el.getAttribute('title')?.includes('样品评审通过'))).toBe(true);
    expect(document.body.querySelectorAll('.mist-notice-meta time.mist-num').length).toBeGreaterThanOrEqual(2);
    act(() => drawerRoot.unmount());
    drawerHost.remove();
  });

  it('W72-Fix-C: locks open and readAll synchronously via busyRef, surfaces mobile timestamp in primary cell, and reacts to language changes', async () => {
    let finishReadAll!: (value: any) => void;
    seam.value.run = vi.fn(() => new Promise(resolve => { finishReadAll = resolve; }));
    render();

    // Mobile timestamp lives inside the primary cell without breaking ObjectCell meta title
    const firstRowPrimaryCell = host.querySelector<HTMLElement>('[role="row"] [role="cell"]');
    expect(firstRowPrimaryCell?.querySelector('.mist-cell-sm-label time.mist-num')).not.toBeNull();
    expect(firstRowPrimaryCell?.querySelector('.mist-obj-meta')?.getAttribute('title')).toBe('样品评审通过');

    // Same-tick double click on readAll only triggers one command
    const readAllBtn = button('全部标为已读');
    await act(async () => {
      readAllBtn.click();
      readAllBtn.click();
    });
    expect(seam.value.run).toHaveBeenCalledTimes(1);
    await act(async () => {
      finishReadAll({ result: {} });
      await new Promise(r => setTimeout(r, 0));
    });

    // Same-tick double click on open only triggers one command
    let finishOpen!: (value: any) => void;
    seam.value.run = vi.fn(() => new Promise(resolve => { finishOpen = resolve; }));
    const openBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent?.trim() === '打开')[0];
    await act(async () => {
      openBtn.click();
      openBtn.click();
    });
    expect(seam.value.run).toHaveBeenCalledTimes(1);
    await act(async () => {
      finishOpen({ result: {} });
      await new Promise(r => setTimeout(r, 0));
    });

    // Reacts directly to interface language changes via useInterfaceLanguage()
    try {
      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      expect(host.querySelector('h1')?.textContent).toBe('Notifications');
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W104: paginates notifications at 20 rows per page, resets on filter matching >=21 rows, and clamps stale page on shrink/regrow', async () => {
    const all22 = Array.from({ length: 22 }, (_, i) => {
      const n = String(i + 1).padStart(2, '0');
      return {
        id: `n-${n}`,
        recipientIds: ['owner'],
        category: i === 0 ? 'shipping' : 'qc',
        title: `NT-${n} 通知`,
        detail: `内容 ${n}`,
        at: `2026-10-${String(Math.min(i + 1, 28)).padStart(2, '0')}T08:${n}:00Z`,
        readAt: null,
        target: { view: 'qc-workbench', id: `qc-${n}` },
      };
    }) as any[];
    seam.value = { ...seam.value, state: { ...seam.value.state, notifications: all22 } };
    render();
    const table = () => host.querySelector<HTMLElement>('[role="table"]')!;
    const search = host.querySelector<HTMLInputElement>('input[aria-label="搜索通知标题或内容"]')!;
    const setSearch = (val: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, val);
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
    expect(table().textContent).toContain('1 / 2');

    // Scenario 1: page=2 -> search matching all 22 rows (pages stays 2, clamp won't fire) must reset to 1 / 2.
    await click([...table().querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === '下一页')!);
    expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(2);
    expect(table().textContent).toContain('2 / 2');
    expect(table().textContent).toContain('NT-01');

    setSearch('NT-');
    expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
    expect(table().textContent).toContain('1 / 2');

    // Scenario 3 (clamp): on page=2, shrink 22 -> 20 (pages=1), then regrow -> 21 (pages=2) without changing filter -> stays 1 / 2.
    setSearch('');
    await click([...table().querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === '下一页')!);
    expect(table().textContent).toContain('2 / 2');
    act(() => { seam.value = { ...seam.value, state: { ...seam.value.state, notifications: all22.slice(0, 20) } }; paint(); });
    expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
    expect([...table().querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === '下一页')).toBeUndefined();
    act(() => { seam.value = { ...seam.value, state: { ...seam.value.state, notifications: all22.slice(0, 21) } }; paint(); });
    expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
    expect(table().textContent).toContain('1 / 2');
  });

  it('reserves bottom safe clearance in patterns.css so rows clear the Xiaozhu floating button', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = fs.readFileSync(path.resolve(__dirname, '../../../../styles/mist/patterns.css'), 'utf8');
    expect(css).toMatch(/\.mist-scroll\s*\{[^}]*padding:\s*8px 32px 88px;/);
    expect(css).not.toMatch(/\.mist-page:has\(\[data-notifications-table\]\)\s*\{\s*padding-bottom:/);
    expect(css).toMatch(/\[data-notifications-table\] tr,?\s*\[data-notifications-table\] \.mist-tr \{ scroll-margin-bottom: 96px; \}/);
    render();
    expect(host.querySelector('[data-notifications-table]')).not.toBeNull();
  });

  it('W122: uses businessNow in noticeWhen and translates toast/page titles, categories and disabled banner separators', async () => {
    bindBusinessClock({ mode: 'fixed', at: '2026-10-15T16:30:00.000Z', timezone: 'Asia/Shanghai' }); // 2026-10-16 00:30 Shanghai
    try {
      expect(noticeWhen('2026-10-15T16:15:00.000Z')).toBe('00:15');
      expect(noticeWhen('2026-10-15T15:59:00.000Z')).toBe('10/15 23:59');
      expect(noticeWhen('2026-10-15T15:59:00.000Z', '2026-10-15')).toBe('23:59');
    } finally {
      bindBusinessClock(undefined);
    }

    await ensureEnglishCatalogue();
    act(() => { setInterfaceLanguage('en-US'); });
    try {
      seam.value.state.settings.notifications = { qc: false, shipping: false, suggestions: true };
      seam.value.state.notifications = [
        { id: 'en-1', recipientIds: ['owner'], category: 'qc', title: 'QC 报告', detail: 'd1', at: '2026-10-15T07:00:00Z', readAt: null, target: { view: 'qc-workbench', id: 'qc-1' } },
        { id: 'en-2', recipientIds: ['owner'], category: 'shipping', title: '出运', detail: 'd2', at: '2026-10-15T06:00:00Z', readAt: null, target: { view: 'shipments', id: 'sh-1' } },
        { id: 'en-3', recipientIds: ['owner'], category: 'general', title: '小竹建议', detail: 'd3', at: '2026-10-15T05:00:00Z', readAt: null, target: { view: 'orders/detail', id: 'o-1' } },
      ];
      render();
      expect(host.textContent).toContain('Closed: QC Report Feedback, Shipment Preparation Reminder');
      expect(host.textContent).toContain('Xiao Zhu suggestion');
      expect(host.textContent).not.toContain('小竹建议');

      const toastHost = document.createElement('div');
      document.body.append(toastHost);
      const toastRoot = createRoot(toastHost);
      act(() => toastRoot.render(
        <MistRoot>
          <NotificationToast
            items={seam.value.state.notifications.slice(0, 2)}
            onOpen={vi.fn()}
            onOpenAll={vi.fn()}
            onDismiss={vi.fn()}
          />
        </MistRoot>,
      ));
      expect(toastHost.querySelector('.mist-notice-meta')?.textContent).toBe('QC report; Shipment');
      act(() => toastRoot.unmount());
      toastHost.remove();
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W122-R2: groups NotificationCenter by businessNow, handles invalid ISO strings safely, and reacts to language change on dynamic toast titles', async () => {
    expect(noticeWhen('')).toBe('');
    expect(noticeWhen('not-an-iso-date')).toBe('');

    // Fixed business clock: 2026-10-16 00:30 Asia/Shanghai
    bindBusinessClock({ mode: 'fixed', at: '2026-10-15T16:30:00.000Z', timezone: 'Asia/Shanghai' });
    const centerHost = document.createElement('div');
    document.body.append(centerHost);
    const centerRoot = createRoot(centerHost);
    try {
      const items = [
        { id: 'c-today', recipientIds: ['owner'], category: 'qc', title: 'QC 报告', detail: 'd1', at: '2026-10-15T16:10:00.000Z', readAt: null, target: { view: 'qc-workbench', id: 'qc-1' } },
        { id: 'c-earlier', recipientIds: ['owner'], category: 'shipping', title: '出运', detail: 'd2', at: '2026-10-15T15:50:00.000Z', readAt: null, target: { view: 'shipments', id: 'sh-1' } },
        { id: 'c-invalid', recipientIds: ['owner'], category: 'general', title: '小竹建议', detail: 'd3', at: 'invalid-ts', readAt: null, target: { view: 'orders/detail', id: 'o-1' } },
      ] as any[];
      act(() => centerRoot.render(
        <MistRoot>
          <NotificationCenter
            open
            onClose={vi.fn()}
            items={items}
            digest={[]}
            digestEnabled={false}
            onOpenItem={vi.fn()}
            onOpenDigest={vi.fn()}
            onReadAll={vi.fn()}
            onViewAll={vi.fn()}
          />
        </MistRoot>,
      ));
      const groups = [...document.body.querySelectorAll('.mist-notice-group')];
      expect(groups.map(g => g.getAttribute('aria-label'))).toEqual(['今天', '更早']);
      expect(groups[0].textContent).toContain('00:10');
      expect(groups[1].textContent).toContain('10/15 23:50');

      // NotificationToast subscribes via useInterfaceLanguage() and translates dynamic template titles
      const toastItems = [
        { id: 't-1', recipientIds: ['owner'], category: 'general', title: '订单 SO-100 已过交期，核对出货安排并回复客户', detail: 'd1', at: '2026-10-15T16:10:00.000Z', readAt: null, target: { view: 'orders/detail', id: 'o-1' } },
        { id: 't-2', recipientIds: ['owner'], category: 'general', title: '开发案 DEV-200', detail: 'd2', at: '2026-10-15T16:05:00.000Z', readAt: null, target: { view: 'development/detail', id: 'd-2' } },
      ] as any[];
      act(() => centerRoot.render(
        <MistRoot>
          <NotificationToast items={toastItems} onOpen={vi.fn()} onOpenAll={vi.fn()} onDismiss={vi.fn()} />
        </MistRoot>,
      ));
      expect(centerHost.querySelector('.mist-notice-meta')?.textContent).toBe('订单 SO-100 已过交期，核对出货安排并回复客户；开发案 DEV-200');
      await act(async () => {
        await ensureEnglishCatalogue();
        setInterfaceLanguage('en-US');
      });
      expect(centerHost.querySelector('.mist-notice-meta')?.textContent).toBe('Order SO-100 is past due, check shipping arrangements and reply to the customer; Development Project DEV-200');
    } finally {
      bindBusinessClock(undefined);
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
      act(() => centerRoot.unmount());
      centerHost.remove();
    }
  });

  it('W162 P2-3: blocks row click when user lacks target permission and shows agentTaskNotices error independently', async () => {
    const refreshAgent = vi.fn();
    seam.session.canAccessView = (view: string) => view !== 'account-settings';
    seam.value.state.notifications = [
      { id: 'n-restricted', recipientIds: ['owner'], category: 'general', title: '受限目标通知', detail: '无权打开明细', at: '2026-10-15T09:00:00Z', readAt: null, target: { view: 'approvals', id: 'a-1' } },
    ] as any;
    seam.value.agentTaskNotices = { items: [], error: 'Agent 服务超时', refresh: refreshAgent };
    seam.value.run = vi.fn(async () => { throw new Error('操作失败'); });
    render();
    const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('受限目标通知'))!;
    expect(row).toBeTruthy();
    expect(row.querySelector('button')?.disabled).toBe(true);
    await click(row);
    expect(seam.value.run).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();

    // Even when action error is shown, agentTaskNotices.error remains independently visible
    expect(host.textContent).toContain('Agent 通知读取失败');
    expect(host.textContent).toContain('Agent 服务超时');
    await click(button('全部标为已读'));
    expect(host.textContent).toContain('通知操作未完成');
    expect(host.textContent).toContain('操作失败');
    expect(host.textContent).toContain('Agent 通知读取失败');
    expect(host.textContent).toContain('Agent 服务超时');
    await click(button('重新加载'));
    expect(refreshAgent).toHaveBeenCalledTimes(1);
  });

  it('W163: translates notification detail meta via uiText, avoids calling uiText(undefined) for button title, and blocks open() when unauthorized', async () => {
    await ensureEnglishCatalogue();
    act(() => { setInterfaceLanguage('en-US'); });
    try {
      seam.session.canAccessView = (view: string) => view !== 'account-settings';
      seam.value.state.notifications = [
        { id: 'n-ok', recipientIds: ['owner'], category: 'general', title: 'QC 报告已回传', detail: '当前账号没有该对象的查看权限', at: '2026-10-15T10:00:00Z', readAt: null, target: { view: 'orders/detail', id: 'o-1' } },
        { id: 'n-deny', recipientIds: ['owner'], category: 'general', title: '受限通知', detail: 'd2', at: '2026-10-15T09:00:00Z', readAt: null, target: { view: 'approvals', id: 'a-1' } },
      ] as any;
      render();
      const metaEl = host.querySelector<HTMLElement>('.mist-obj-meta');
      expect(metaEl?.textContent).toBe('The current account does not have permission to view this object');
      const rows = [...host.querySelectorAll<HTMLElement>('[role="row"]')].filter(r => r.querySelector('[role="cell"]'));
      const okBtn = rows[0].querySelector('button')!;
      const denyBtn = rows[1].querySelector('button')!;
      expect(okBtn.getAttribute('title')).toBeNull();
      expect(denyBtn.getAttribute('title')).toBe('The current account does not have permission to view this object');
      await click(rows[1]);
      expect(seam.value.run).not.toHaveBeenCalled();
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });
});
