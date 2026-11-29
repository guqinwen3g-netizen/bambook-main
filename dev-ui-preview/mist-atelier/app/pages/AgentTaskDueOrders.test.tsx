// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getByRole, queryByRole } from '@testing-library/dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MistRoot } from '../../../../components/mist';
import { AgentTaskDueOrders } from './AgentTaskDueOrders';

const api = vi.hoisted(() => vi.fn());
vi.mock('../runtime/workspace', () => ({ mistApiRequest: api }));
vi.mock('../../../../services/interfaceLanguage', async original => ({
  ...await original<typeof import('../../../../services/interfaceLanguage')>(),
  uiText: (text: unknown) => text,
}));

const endpoint = '/api/mist/workspaces/company/agent-tasks/due-task/due-orders';
const first = { items: [{ id: 'order-1', code: 'SO-FIRST', due: '2026-11-30', state: '生产中' }], total: 21, revision: 8, nextOffset: 20 };
const last = { items: [{ id: 'order-21', code: 'SO-LAST', due: '2026-12-01', state: '已取消' }], total: 21, revision: 8 };
let host: HTMLDivElement;
let root: Root;
const openOrder = vi.fn();
const revoke = vi.fn();
const paint = () => root.render(<MistRoot><AgentTaskDueOrders endpoint={endpoint} count={21} onOpenOrder={openOrder} onAccessChanged={revoke} /></MistRoot>);
const button = (name: string) => getByRole(host, 'button', { name, exact: true }) as HTMLButtonElement;
const click = async (name: string) => act(async () => { button(name).click(); });

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  api.mockReset();
  openOrder.mockReset();
  revoke.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(paint);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('loads the selected task list only when expanded and uses one revision to page in either direction', async () => {
  api.mockResolvedValueOnce(first).mockResolvedValueOnce(last).mockResolvedValueOnce(first);
  expect(api).not.toHaveBeenCalled();
  await click('查看订单清单');
  await click('下一页');
  expect(api.mock.calls.map(([url]) => url)).toEqual([
    endpoint + '?offset=0',
    endpoint + '?offset=20&revision=8',
  ]);
  expect(queryByRole(host, 'button', { name: 'SO-FIRST' })).toBeNull();
  await click('SO-LAST');
  expect(openOrder).toHaveBeenCalledExactlyOnceWith('order-21');
  await click('上一页');
  expect(api.mock.lastCall?.[0]).toBe(endpoint + '?offset=0&revision=8');
  expect(button('SO-FIRST')).toBeTruthy();
});

it.each(['409', 'mismatched response'])('discards the loaded page after a %s and reloads from the start', async kind => {
  api.mockResolvedValueOnce(first);
  if (kind === '409') api.mockRejectedValueOnce({ status: 409 });
  else api.mockResolvedValueOnce({ ...last, revision: 9 });
  api.mockResolvedValueOnce({ ...first, revision: 9, items: [{ ...first.items[0], code: 'SO-NEW' }] });
  await click('查看订单清单');
  await click('下一页');
  expect(host.textContent).not.toContain('SO-FIRST');
  expect(host.textContent).not.toContain('SO-LAST');
  expect(host.textContent).toContain('订单清单已更新');
  await click('重新读取');
  expect(api.mock.lastCall?.[0]).toBe(endpoint + '?offset=0');
  expect(button('SO-NEW')).toBeTruthy();
});

it('clears the order rows and hands permission loss to the existing task masking', async () => {
  api.mockResolvedValueOnce(first).mockRejectedValueOnce({ status: 403 });
  await click('查看订单清单');
  await click('下一页');
  expect(host.textContent).not.toContain('SO-FIRST');
  expect(revoke).toHaveBeenCalledOnce();
});

it('cancels an open read when collapsed and does not paint its late response', async () => {
  let complete: (value: typeof first) => void = () => {};
  api.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  await click('查看订单清单');
  const signal = api.mock.lastCall?.[1].signal as AbortSignal;
  await click('收起订单清单');
  expect(signal.aborted).toBe(true);
  await act(async () => complete(first));
  expect(host.textContent).not.toContain('SO-FIRST');
  expect(button('查看订单清单').getAttribute('aria-expanded')).toBe('false');
});
