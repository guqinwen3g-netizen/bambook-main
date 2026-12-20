// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { MistRoot } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const api = vi.hoisted(() => ({ request: vi.fn(), run: vi.fn(), state: null as any, workspaceId: 'w1', revision: 3 as number | undefined }));
vi.mock('../runtime/workspace', () => ({ mistApiRequest: api.request, useMistWorkspace: () => ({ state: api.state, workspace: { id: api.workspaceId, revision: api.revision }, run: api.run, pending: null }) }));
import { TeamScopesSection, countText } from './TeamScopesSection';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';

let root: ReturnType<typeof createRoot>;
beforeEach(() => { api.request.mockReset(); api.run.mockReset(); api.workspaceId = 'w1'; api.revision = 3; });
afterEach(() => { act(() => root?.unmount()); vi.useRealTimers(); });
const counts = { order: 2, quotation: 1, development: 0, opportunity: 0 };

it('lists groups with their match counts, previews edits and saves through the audited command', async () => {
  vi.useFakeTimers();
  let n = 0; api.state = createMistState({ id: () => `id-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'demo');
  api.request.mockImplementation(async (path: string) => path.endsWith('/team-scopes')
    ? { teams: [{ id: 't1', name: 'Maison Lune 组', scope: { conditions: [{ id: 'c1', customerId: 'customer-2' }], picks: [], exclusions: [], history: [] }, counts }] }
    : { preview: { counts, readonlyCounts: { order: 0, quotation: 0, development: 0, opportunity: 0 }, byLine: {}, records: {}, items: [{ kind: 'order', id: 'SO-G-2026-012', code: 'SO-G-2026-012', name: '', access: 'collaborate' }], warnings: [] } });
  api.run.mockResolvedValue({});
  const host = document.createElement('div'); root = createRoot(host);
  await act(async () => root.render(<MistRoot><TeamScopesSection canEdit /></MistRoot>));
  expect(host.textContent).toContain('Maison Lune 组'); expect(host.textContent).toContain(countText(counts));
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '调整范围') as HTMLButtonElement).click());
  await act(async () => { vi.advanceTimersByTime(350); });
  expect(api.request).toHaveBeenLastCalledWith('/api/mist/workspaces/w1/team-scopes/preview', expect.objectContaining({ method: 'POST', body: JSON.stringify({ teamId: 't1', conditions: [{ customerId: 'customer-2' }], picks: [], exclusions: [] }) }));
  expect(host.textContent).toContain('订单 SO-G-2026-012');
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).click());
  expect(api.run).toHaveBeenCalledWith({ type: 'teamScope.save', payload: { teamId: 't1', conditions: [{ customerId: 'customer-2' }], picks: [], exclusions: [] } }, { expectedRevision: 3 });
});

it('opens the linked team and returns to the actual selected group without overriding later choices', async () => {
  vi.useFakeTimers(); let n = 0; api.state = createMistState({ id: () => `deep-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'empty');
  api.request.mockImplementation(async (path: string) => path.endsWith('/team-scopes') ? { teams: ['t1', 't2'].map(id => ({ id, name: id, scope: { conditions: [{ id: 'c', line: 'fabric' }], picks: [], exclusions: [], history: [] }, counts })) } : { preview: { counts, readonlyCounts: {}, items: [], warnings: [] } });
  const back = vi.fn(), host = document.createElement('div'); root = createRoot(host);
  const paint = () => <MistRoot><TeamScopesSection canEdit initialTeamId="t2" onReturnToTeam={back} /></MistRoot>;
  await act(async () => root.render(paint())); await act(async () => { vi.advanceTimersByTime(350); });
  expect(host.textContent).toContain('t2 · 范围条件');
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '调整范围') as HTMLButtonElement).click());
  api.revision++; await act(async () => root.render(paint())); await act(async () => { vi.advanceTimersByTime(350); });
  expect(host.textContent).toContain('t1 · 范围条件');
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '返回小组') as HTMLButtonElement).click());
  expect(back).toHaveBeenCalledWith('t1');
});

it('refreshes the server preview when business data changes and retains the draft note', async () => {
  vi.useFakeTimers(); let n = 0; api.state = createMistState({ id: () => `preview-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'empty');
  api.request.mockImplementation(async (path: string) => path.endsWith('/team-scopes') ? { teams: [{ id: 't1', name: '面料一组', scope: { conditions: [{ id: 'c', line: 'fabric' }], picks: [], exclusions: [], history: [] }, counts }] } : { preview: { counts: { ...counts, opportunity: api.revision - 3 }, readonlyCounts: {}, items: [], warnings: [] } });
  const host = document.createElement('div'); root = createRoot(host);
  const paint = () => <MistRoot><TeamScopesSection canEdit initialTeamId="t1" /></MistRoot>;
  await act(async () => root.render(paint())); await act(async () => { vi.advanceTimersByTime(350); });
  const note = host.querySelector('input[aria-label="调整说明"]') as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(note, '保留正在填写的说明'); note.dispatchEvent(new Event('input', { bubbles: true })); });
  api.revision++; await act(async () => root.render(paint())); await act(async () => { vi.advanceTimersByTime(350); });
  expect(host.textContent).toContain('商机 1'); expect(note.value).toBe('保留正在填写的说明');
  expect(api.request.mock.calls.filter(([path]) => String(path).endsWith('/preview'))).toHaveLength(2);
});

it('ignores out-of-order stale load responses and does not overwrite newer team scopes', async () => {
  let n = 0; api.state = createMistState({ id: () => `race-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'empty');
  const deferred: Array<(value: any) => void> = [];
  api.request.mockImplementation((path: string) => {
    if (!path.endsWith('/team-scopes')) return Promise.resolve({ preview: { counts, readonlyCounts: {}, items: [], warnings: [] } });
    return new Promise(resolve => { deferred.push(resolve); });
  });
  const host = document.createElement('div'); root = createRoot(host);
  const paint = () => <MistRoot><TeamScopesSection canEdit /></MistRoot>;
  await act(async () => root.render(paint()));
  expect(deferred).toHaveLength(1);
  // Trigger a second load (e.g. revision updated) before the first slow response arrives
  api.revision++;
  await act(async () => root.render(paint()));
  expect(deferred).toHaveLength(2);
  // Resolve the newer response first
  await act(async () => {
    deferred[1]({ teams: [{ id: 't-new', name: '最新小组', scope: { conditions: [{ id: 'c2', line: 'garment' }], picks: [], exclusions: [], history: [] }, counts }] });
    await Promise.resolve();
  });
  expect(host.textContent).toContain('最新小组');
  // Now resolve the stale first response — it must be dropped
  await act(async () => {
    deferred[0]({ teams: [{ id: 't-old', name: '过期旧小组', scope: { conditions: [{ id: 'c1', line: 'fabric' }], picks: [], exclusions: [], history: [] }, counts }] });
    await Promise.resolve();
  });
  expect(host.textContent).toContain('最新小组');
  expect(host.textContent).not.toContain('过期旧小组');
});

it('detects concurrent updates on refresh or before save and blocks silent overwrite', async () => {
  let n = 0; api.state = createMistState({ id: () => `conflict-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'empty');
  let serverScope: any = { conditions: [{ id: 'c1', line: 'fabric' }], picks: [], exclusions: [], updatedAt: '2026-10-13T01:00:00Z', updatedById: 'u1', updatedBy: '甲', history: [] };
  api.request.mockImplementation(async (path: string) => path.endsWith('/team-scopes')
    ? { teams: [{ id: 't1', name: '面料一组', scope: serverScope, counts }] }
    : { preview: { counts, readonlyCounts: {}, items: [], warnings: [] } });
  api.run.mockResolvedValue({});
  const host = document.createElement('div'); root = createRoot(host);
  const paint = () => <MistRoot><TeamScopesSection canEdit /></MistRoot>;
  await act(async () => root.render(paint()));
  // Open editor capturing baseline at updatedAt 01:00
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '调整范围') as HTMLButtonElement).click());

  // Case 1: Another admin updates the scope on the server before we click Save (without prior refresh)
  serverScope = { conditions: [{ id: 'c2', line: 'garment' }], picks: [], exclusions: [], updatedAt: '2026-10-13T02:00:00Z', updatedById: 'u2', updatedBy: '乙', history: [] };
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).click());
  expect(api.run).not.toHaveBeenCalled();
  expect(host.textContent).toContain('规则已更新，请核对后重试');
  expect(([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).disabled).toBe(true);

  // Reloading latest scope clears conflict and captures the new baseline
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '重新读取') as HTMLButtonElement).click());
  expect(host.textContent).not.toContain('规则已更新，请核对后重试');
  expect(([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).disabled).toBe(false);

  // Case 2: Background refresh brings a newer scope while editor is open -> warns and disables Save
  serverScope = { conditions: [{ id: 'c3', season: 'AW27' }], picks: [], exclusions: [], updatedAt: '2026-10-13T03:00:00Z', updatedById: 'u3', updatedBy: '丙', history: [] };
  api.revision++;
  await act(async () => root.render(paint()));
  expect(host.textContent).toContain('规则已更新，请核对后重试');
  expect(([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).disabled).toBe(true);
});

it('retains the post-save sync baseline across a transient refresh failure so recovery does not report a false conflict', async () => {
  let n = 0; api.state = createMistState({ id: () => `retry-baseline-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'empty');
  let serverScope: any = { conditions: [{ id: 'c1', line: 'fabric' }], picks: [], exclusions: [], updatedAt: '2026-10-13T01:00:00Z', updatedById: 'u1', updatedBy: '甲', history: [] };
  let failNextLoad = false;
  api.request.mockImplementation(async (path: string) => {
    if (!path.endsWith('/team-scopes')) return { preview: { counts, readonlyCounts: {}, items: [], warnings: [] } };
    if (failNextLoad) {
      failNextLoad = false;
      throw new Error('临时断网');
    }
    return { teams: [{ id: 't1', name: '面料一组', scope: serverScope, counts }] };
  });
  api.run.mockImplementation(async () => {
    // 模拟本人保存成功，服务端写入新版本，但紧随其后的 refresh 发生瞬时断网
    serverScope = { conditions: [{ id: 'c1', line: 'fabric' }], picks: [], exclusions: [], updatedAt: '2026-10-13T02:00:00Z', updatedById: 'u1', updatedBy: '甲', history: [{ at: '2026-10-13T02:00:00Z', actorName: '甲', summary: '保存范围' }] };
    failNextLoad = true;
    return {};
  });
  const host = document.createElement('div'); root = createRoot(host);
  const paint = () => <MistRoot><TeamScopesSection canEdit /></MistRoot>;
  await act(async () => root.render(paint()));
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '调整范围') as HTMLButtonElement).click());

  // 本人保存成功，但随后的刷新失败
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).click());
  expect(api.run).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('临时断网');
  expect(host.textContent).not.toContain('规则已更新，请核对后重试');

  // 网络恢复后重新读取：应将本人保存后的新版本同步为新基线，而非误报他人修改冲突
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '重新读取') as HTMLButtonElement).click());
  expect(host.textContent).not.toContain('临时断网');
  expect(host.textContent).not.toContain('规则已更新，请核对后重试');
  expect(([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).disabled).toBe(false);

  // 基线已更新为 02:00 后，后续他人再次并发修改仍能正确检测出真实冲突
  serverScope = { conditions: [{ id: 'c2', line: 'garment' }], picks: [], exclusions: [], updatedAt: '2026-10-13T03:00:00Z', updatedById: 'u2', updatedBy: '乙', history: [] };
  api.revision++;
  await act(async () => root.render(paint()));
  expect(host.textContent).toContain('规则已更新，请核对后重试');
  expect(([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).disabled).toBe(true);
});

it('W30 P2-3b: guards TeamScopesSection with useUnsavedGuard across clean switch, revert-to-clean, dirty switch/return/nav/beforeunload, failure restore, and success release', async () => {
  let n = 0;
  api.state = createMistState({ id: () => `guard-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'demo');
  const teams = [
    { id: 't1', name: '面料一组', scope: { conditions: [{ id: 'c1', line: 'fabric', season: 'SS26' }], picks: [], exclusions: [], history: [] }, counts },
    { id: 't2', name: '成衣二组', scope: { conditions: [{ id: 'c2', line: 'garment', season: 'AW26' }], picks: [], exclusions: [], history: [] }, counts },
  ];
  api.request.mockImplementation(async (path: string) => path.endsWith('/team-scopes')
    ? { teams }
    : { preview: { counts, readonlyCounts: {}, items: [], warnings: [] } });
  const back = vi.fn();
  let attemptNav: ((fn: () => void) => void) | undefined;
  function GuardedHost({ children }: { children: React.ReactNode }) {
    const controller = usePageNavigationController();
    attemptNav = controller.attempt;
    return <PageNavigationGuardContext.Provider value={controller.register}><MistRoot>{children}</MistRoot></PageNavigationGuardContext.Provider>;
  }
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const setInput = async (el: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const teamButtons = () => [...host.querySelectorAll('button')].filter(b => b.textContent?.trim() === '调整范围') as HTMLButtonElement[];

  try {
    await act(async () => root.render(<GuardedHost><TeamScopesSection canEdit onReturnToTeam={back} /></GuardedHost>));

    // 1. 干净态切换小组与返回小组：零误弹
    await act(async () => teamButtons()[0].click());
    expect(host.textContent).toContain('面料一组 · 范围条件');
    await act(async () => teamButtons()[1].click());
    expect(host.textContent).toContain('成衣二组 · 范围条件');
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '返回小组') as HTMLButtonElement).click());
    expect(back).toHaveBeenCalledWith('t2');
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 2. 改动后再还原回原值（含增删条件、修改并还原说明）：零误弹
    await act(async () => teamButtons()[0].click());
    expect(host.textContent).toContain('面料一组 · 范围条件');
    await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '添加条件') as HTMLButtonElement).click());
    const deleteBtns = [...host.querySelectorAll('button')].filter(b => b.textContent?.trim() === '删除条件') as HTMLButtonElement[];
    await act(async () => deleteBtns[deleteBtns.length - 1].click());
    const noteInput = host.querySelector('input[aria-label="调整说明"]') as HTMLInputElement;
    await setInput(noteInput, '临时备注');
    await setInput(noteInput, '');
    await act(async () => teamButtons()[1].click());
    expect(host.textContent).toContain('成衣二组 · 范围条件');
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 3. 脏态拦截：切换左侧小组、返回小组、站内导航、beforeunload
    await act(async () => teamButtons()[0].click());
    const seasonInput = host.querySelector('input[aria-label="条件 1 季节"]') as HTMLInputElement;
    await setInput(seasonInput, 'SS27');
    const note = host.querySelector('input[aria-label="调整说明"]') as HTMLInputElement;
    await setInput(note, '切换季节至 SS27');

    const unloadEvt = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unloadEvt);
    expect(unloadEvt.defaultPrevented).toBe(true);

    // 切到成衣二组被拦，点继续编辑留在面料一组并保留草稿
    await act(async () => teamButtons()[1].click());
    const switchDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(switchDialog, 'button', { name: '继续编辑' }).click());
    expect(host.textContent).toContain('面料一组 · 范围条件');
    expect((host.querySelector('input[aria-label="条件 1 季节"]') as HTMLInputElement).value).toBe('SS27');

    // 返回小组被拦
    back.mockClear();
    await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '返回小组') as HTMLButtonElement).click());
    expect(back).not.toHaveBeenCalled();
    const backDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(backDialog, 'button', { name: '继续编辑' }).click());

    // 站内导航被拦
    const navDone = vi.fn();
    await act(async () => attemptNav?.(navDone));
    expect(navDone).not.toHaveBeenCalled();
    const navDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(navDialog, 'button', { name: '继续编辑' }).click());

    // 4. 保存失败 restore() 后仍继续受守卫保护
    api.run.mockRejectedValueOnce(new Error('网络波动未保存'));
    await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '保存范围') as HTMLButtonElement).click());
    expect(host.textContent).toContain('网络波动未保存');
    await act(async () => teamButtons()[1].click());
    const failDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(failDialog, 'button', { name: '继续编辑' }).click());
    expect(host.textContent).toContain('面料一组 · 范围条件');

    // 5. 保存成功 release() 且同步最新基线，紧随切换小组零误弹
    api.run.mockResolvedValueOnce({});
    await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '保存范围') as HTMLButtonElement).click());
    await act(async () => teamButtons()[1].click());
    expect(host.textContent).toContain('成衣二组 · 范围条件');
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 6. 切换后再次修改并确认“放弃更改离开”可正常切走
    await setInput(host.querySelector('input[aria-label="调整说明"]') as HTMLInputElement, '二组草稿');
    await act(async () => teamButtons()[0].click());
    const discardDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(discardDialog, 'button', { name: '放弃更改离开' }).click());
    expect(host.textContent).toContain('面料一组 · 范围条件');
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  } finally {
    host.remove();
  }
});

it('renders countText and TeamScopesSection in en-US with zero CJK remnants', async () => {
  vi.useFakeTimers();
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    expect(countText(counts)).toBe('Orders 2, Quotations 1, Developments 0, Opportunities 0');
    expect(countText(null)).toBe('Scope not configured');
    expect(countText(counts)).not.toMatch(/[\u4e00-\u9fff]/);
    expect(countText(null)).not.toMatch(/[\u4e00-\u9fff]/);

    let n = 0;
    api.state = createMistState({ id: () => `en-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'empty');
    api.request.mockImplementation(async (path: string) => path.endsWith('/team-scopes')
      ? {
          teams: [
            { id: 't1', name: 'Group A', scope: { conditions: [{ id: 'c1', line: 'fabric' }], picks: [], exclusions: [], history: [] }, counts },
            { id: 't2', name: 'Group B', scope: null, counts: null },
          ],
        }
      : {
          preview: {
            counts,
            readonlyCounts: { order: 1, quotation: 0, development: 0, opportunity: 0 },
            byLine: {},
            records: {},
            items: [],
            warnings: [],
          },
        });
    const host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><TeamScopesSection canEdit /></MistRoot>));
    expect(host.textContent).toContain('Orders 2, Quotations 1, Developments 0, Opportunities 0');
    expect(host.textContent).toContain('Scope not configured');
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/);

    await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === 'Edit scope') as HTMLButtonElement).click());
    await act(async () => { vi.advanceTimersByTime(350); });
    const previewEl = host.querySelector('[aria-live="polite"]')!;
    expect(previewEl.textContent).toContain('Orders 2, Quotations 1, Developments 0, Opportunities 0');
    expect(previewEl.textContent).toContain('Read-only included: Orders 1, Quotations 0, Developments 0, Opportunities 0');
    expect(previewEl.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    const editorOptionText = [...host.querySelectorAll('option')].map(o => o.textContent?.trim() || '');
    expect(editorOptionText).toContain('Any customer');
    expect(editorOptionText).toContain('Any supplier / factory');
    expect(editorOptionText).toContain('Any');
    expect(host.textContent).toContain('Hand-picked records');
    expect(host.textContent).toContain('Exclusions');
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});

it('W120: adapts countText separator and labels cleanly between zh-CN and en-US', async () => {
  try {
    setInterfaceLanguage('zh-CN');
    expect(countText(counts)).toBe('订单 2、报价 1、开发 0、商机 0');
    expect(countText(null)).toBe('未设置范围');

    let n = 0;
    api.state = createMistState({ id: () => `lang-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'empty');
    api.request.mockImplementation(async () => ({
      teams: [{ id: 't1', name: 'Group A', scope: null, counts }],
    }));
    const host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><TeamScopesSection canEdit /></MistRoot>));
    expect(host.textContent).toContain('订单 2、报价 1、开发 0、商机 0');

    await ensureEnglishCatalogue();
    await act(async () => { setInterfaceLanguage('en-US'); });
    expect(countText(counts)).toBe('Orders 2, Quotations 1, Developments 0, Opportunities 0');
    expect(countText(counts)).not.toContain('、');
    expect(host.textContent).toContain('Orders 2, Quotations 1, Developments 0, Opportunities 0');
    expect(host.textContent).not.toContain('、');

    await act(async () => { setInterfaceLanguage('zh-CN'); });
    expect(host.textContent).toContain('订单 2、报价 1、开发 0、商机 0');
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});

it('W121: triggers TeamScopesSection countText en-US fallback branch when template catalogue entry is missing and emits no Chinese ideographic comma', async () => {
  vi.resetModules();
  vi.doMock('../../../../services/interfaceLanguage', () => {
    const labels: Record<string, string> = { '订单': 'Orders', '报价': 'Quotations', '开发': 'Developments', '商机': 'Opportunities' };
    return {
      interfaceLocale: () => 'en-US',
      useInterfaceLanguage: () => 'en-US',
      uiText: (text: string) => labels[text] ?? text,
      ui: (strings: TemplateStringsArray, ...values: unknown[]) =>
        strings.reduce((acc, part, index) => acc + part + (index < values.length ? String(values[index] ?? '') : ''), ''),
    };
  });
  try {
    const { countText: fallbackCountText } = await import('./TeamScopesSection');
    const result = fallbackCountText({ order: 2, quotation: 1, development: 0, opportunity: 3 });
    expect(result).toBe('Orders 2, Quotations 1, Developments 0, Opportunities 3');
    expect(result).not.toContain('、');
  } finally {
    vi.doUnmock('../../../../services/interfaceLanguage');
    vi.resetModules();
  }
});

it('W148: captures expectedRevision before pre-check fetch, handles 0 boundary, consumed/anti-regression, and legacy undefined mock', async () => {
  let n = 0;
  api.state = createMistState({ id: () => `lock-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'empty');
  const teamPayload = { teams: [{ id: 't1', name: '面料一组', scope: { conditions: [{ id: 'c', line: 'fabric' }], picks: [], exclusions: [], history: [] }, counts }] };
  let finishCheck!: (v: unknown) => void;
  api.revision = 0;
  api.request.mockImplementation(async (path: string) => path.endsWith('/team-scopes') ? teamPayload : { preview: { counts, readonlyCounts: {}, items: [], warnings: [] } });
  api.run.mockResolvedValue({ result: {} });
  const host = document.createElement('div');
  root = createRoot(host);
  const paint = () => root.render(<MistRoot><TeamScopesSection canEdit /></MistRoot>);
  await act(async () => paint());
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '调整范围') as HTMLButtonElement).click());

  // Hold pre-check fetch open while revision bumps 0 -> 4 in background
  api.request.mockImplementationOnce(() => new Promise(resolve => { finishCheck = resolve; }));
  const savePromise = act(async () => {
    ([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).click();
  });
  api.revision = 4;
  await act(async () => paint());
  await act(async () => finishCheck(teamPayload));
  await savePromise;
  expect(api.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'teamScope.save' }), { expectedRevision: 0 });

  // 0 consumed; receipt rev 6 holds against prop 4 -> wait, prop is 4 (> 0 so cleared consumed 0!)
  // Re-test consumed directly: set rev 5, succeed without receipt.revision, keep rev 5 -> next call omits
  api.revision = 5;
  await act(async () => paint());
  api.run.mockResolvedValueOnce({ result: {} });
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).click());
  expect(api.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'teamScope.save' }), { expectedRevision: 5 });

  api.run.mockResolvedValueOnce({ revision: 9 });
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).click());
  expect(api.run.mock.calls.at(-1)).toHaveLength(1);

  // Monotonic anti-regression: receipt 9 holds against prop 6
  api.revision = 6;
  await act(async () => paint());
  api.run.mockResolvedValueOnce({ result: {} });
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).click());
  expect(api.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'teamScope.save' }), { expectedRevision: 9 });

  // Workspace switch resets editing state & revision lock; undefined revision preserves single-arg call
  api.workspaceId = 'w2';
  api.revision = undefined;
  await act(async () => paint());
  expect(host.textContent).not.toContain('面料一组 · 范围条件');
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '调整范围') as HTMLButtonElement).click());
  api.run.mockResolvedValueOnce({ result: {} });
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).click());
  expect(api.run.mock.calls.at(-1)).toHaveLength(1);
});

it('W148-R2 BLOCKER-3: captures editRevisionRef on edit(row) across rev 1 -> 5 bump and clears on success for consecutive save', async () => {
  let n = 0;
  api.state = createMistState({ id: () => `ts-r2-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'empty');
  const teamPayload = { teams: [{ id: 't1', name: '成衣一组', scope: { conditions: [{ id: 'c', line: 'garment' }], picks: [], exclusions: [], history: [] }, counts }] };
  api.workspaceId = 'w-r2';
  api.revision = 1;
  api.request.mockImplementation(async (path: string) => path.endsWith('/team-scopes') ? teamPayload : { preview: { counts, readonlyCounts: {}, items: [], warnings: [] } });
  const host = document.createElement('div');
  root = createRoot(host);
  const paint = () => root.render(<MistRoot><TeamScopesSection canEdit /></MistRoot>);
  await act(async () => paint());
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '调整范围') as HTMLButtonElement).click());
  // Background bumps rev 1 -> 5 while editing; save must still send rev 1
  api.revision = 5;
  await act(async () => paint());
  api.run.mockRejectedValueOnce(new Error('暂时错误'));
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).click());
  expect(api.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'teamScope.save' }), { expectedRevision: 1 });
  // Retry keeps rev 1; success clears editRevisionRef
  api.run.mockResolvedValueOnce({ revision: 6 });
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).click());
  expect(api.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'teamScope.save' }), { expectedRevision: 1 });
  // Consecutive save captures live/ack rev 6 (does NOT self-conflict on old rev 1)
  api.run.mockResolvedValueOnce({ result: {} });
  await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent === '保存范围') as HTMLButtonElement).click());
  expect(api.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'teamScope.save' }), { expectedRevision: 6 });
});

it('W165 P1-1: displays saveError Banner even when 300ms preview is loaded, keeps unsaved guard active, and avoids duplicate conflict banners', async () => {
  vi.useFakeTimers();
  let n = 0;
  api.state = createMistState({ id: () => `w165-save-err-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'empty');
  let serverScope: any = { conditions: [{ id: 'c1', line: 'fabric', season: 'SS26' }], picks: [], exclusions: [], updatedAt: '2026-10-13T01:00:00Z', updatedById: 'u1', updatedBy: '甲', history: [] };
  const teams = [
    { id: 't1', name: '面料一组', scope: serverScope, counts },
    { id: 't2', name: '成衣二组', scope: { conditions: [{ id: 'c2', line: 'garment', season: 'AW26' }], picks: [], exclusions: [], history: [] }, counts },
  ];
  api.request.mockImplementation(async (path: string) => path.endsWith('/team-scopes')
    ? { teams }
    : { preview: { counts, readonlyCounts: { order: 0, quotation: 0, development: 0, opportunity: 0 }, byLine: {}, records: {}, items: [{ kind: 'order', id: 'SO-W165', code: 'SO-W165', name: '', access: 'collaborate' }], warnings: [] } });
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  try {
    await act(async () => root.render(<MistRoot><TeamScopesSection canEdit /></MistRoot>));
    const teamButtons = () => [...host.querySelectorAll('button')].filter(b => b.textContent?.trim() === '调整范围') as HTMLButtonElement[];
    await act(async () => teamButtons()[0].click());

    // Wait for 300ms preview response so preview !== null
    await act(async () => { vi.advanceTimersByTime(350); });
    expect(host.textContent).toContain('订单 SO-W165');

    // Dirty the draft so unsaved guard applies
    const note = host.querySelector('input[aria-label="调整说明"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(note, '测试草稿');
      note.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Save rejects while preview is loaded -> error MUST be visible in its own Banner
    api.run.mockRejectedValueOnce(new Error('网络波动未保存'));
    await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '保存范围') as HTMLButtonElement).click());
    expect(host.textContent).toContain('网络波动未保存');
    expect(host.textContent).toContain('订单 SO-W165');
    expect(host.querySelectorAll('.mist-banner').length).toBe(1);
    expect(host.querySelector('.mist-banner')?.textContent).toContain('网络波动未保存');

    // Unsaved guard must still be active after save failure
    await act(async () => teamButtons()[1].click());
    const guardDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(guardDialog, 'button', { name: '继续编辑' }).click());
    expect(host.textContent).toContain('面料一组 · 范围条件');
    expect(host.textContent).toContain('网络波动未保存');

    // Switching teams (discarding changes) clears saveError
    await act(async () => teamButtons()[1].click());
    const discardDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(discardDialog, 'button', { name: '放弃更改离开' }).click());
    expect(host.textContent).toContain('成衣二组 · 范围条件');
    expect(host.textContent).not.toContain('网络波动未保存');

    // Conflict path shows only the warn conflict Banner, never duplicate banners
    await act(async () => teamButtons()[0].click());
    await act(async () => { vi.advanceTimersByTime(350); });
    teams[0] = { ...teams[0], scope: { ...serverScope, updatedAt: '2026-10-13T02:00:00Z', updatedById: 'u2', updatedBy: '乙' } };
    await act(async () => ([...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '保存范围') as HTMLButtonElement).click());
    expect(api.run).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll('.mist-banner').length).toBe(1);
    expect(host.querySelector('.mist-banner')?.textContent).toContain('规则已更新，请核对后重试');
  } finally {
    host.remove();
  }
});
