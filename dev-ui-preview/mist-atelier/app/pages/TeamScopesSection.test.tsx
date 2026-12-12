// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { MistRoot } from '../../../../components/mist';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const api = vi.hoisted(() => ({ request: vi.fn(), run: vi.fn(), state: null as any, revision: 3 }));
vi.mock('../runtime/workspace', () => ({ mistApiRequest: api.request, useMistWorkspace: () => ({ state: api.state, workspace: { id: 'w1', revision: api.revision }, run: api.run, pending: null }) }));
import { TeamScopesSection, countText } from './TeamScopesSection';

let root: ReturnType<typeof createRoot>;
beforeEach(() => { api.request.mockReset(); api.run.mockReset(); api.revision = 3; });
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
  expect(api.run).toHaveBeenCalledWith({ type: 'teamScope.save', payload: { teamId: 't1', conditions: [{ customerId: 'customer-2' }], picks: [], exclusions: [] } });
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
