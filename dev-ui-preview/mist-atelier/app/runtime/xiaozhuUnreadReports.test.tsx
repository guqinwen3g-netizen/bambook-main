// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { XiaozhuConversation } from './xiaozhuCowork';
import { useXiaozhuUnreadReports } from './xiaozhuUnreadReports';

const key = 'mist.xiaozhu.seen-reports:' + JSON.stringify(['operator', 'company']);
const baseline = Date.parse('2026-11-28T12:00:00Z');
const conversations: XiaozhuConversation[] = ['first', 'second'].map(id => ({
  id, title: id, lastAt: '2026-11-28T12:01:00Z', active: false,
  tasks: [{ id: 'report-' + id, state: 'succeeded', result: '可读报告', updatedAt: '2026-11-28T12:01:00Z' } as XiaozhuConversation['tasks'][number]],
}));
let host: HTMLDivElement, root: Root, rendersRemaining: number;

function Probe({ open, observedAt, visible=conversations }: { open?: string; observedAt?: number; visible?: XiaozhuConversation[] }) {
  const unread = useXiaozhuUnreadReports('session', 'operator', 'company', true, open, visible, observedAt);
  if (--rendersRemaining < 0) throw Error('Report reads kept rendering after the view settled');
  return <output>{[...unread].join(',')}</output>;
}

const paint = async (open?: string, observedAt?: number, visible?: XiaozhuConversation[]) =>
  act(async () => root.render(<Probe open={open} observedAt={observedAt} visible={visible}/>));
const write = (seen: string[], target = key) => {
  const newValue = JSON.stringify({ baseline, seen });
  localStorage.setItem(target, newValue);
  return newValue;
};

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  rendersRemaining = 25;
  write([]);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

it('applies read state from another tab for the same account and workspace only', async () => {
  await paint();
  expect(host.textContent).toBe('first,second');
  const otherKey = 'mist.xiaozhu.seen-reports:' + JSON.stringify(['another-operator', 'company']);
  await act(async () => window.dispatchEvent(new StorageEvent('storage', {
    key: otherKey, newValue: write(['report-first', 'report-second'], otherKey), storageArea: localStorage,
  })));
  expect(host.textContent).toBe('first,second');
  await act(async () => window.dispatchEvent(new StorageEvent('storage', {
    key, newValue: write(['report-first']), storageArea: localStorage,
  })));
  expect(host.textContent).toBe('second');
});

it('keeps another tab’s saved read when this tab reads a different report before receiving the event', async () => {
  await paint();
  expect(host.textContent).toBe('first,second');
  write(['report-first']);
  await paint('second');
  await paint();
  expect(host.textContent).toBe('');
  await act(async () => root.unmount());
  root = createRoot(host);
  await paint();
  expect(host.textContent).toBe('');
});


it('detects a new report using the initial server observation even with a fast device clock', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(baseline + 86_400_000);
  try {
    localStorage.removeItem(key);
    await paint(undefined, baseline, []);
    expect(host.textContent).toBe('');
    await paint(undefined, baseline, conversations);
    expect(host.textContent).toBe('first,second');
  } finally { clock.mockRestore(); }
});

it('repairs a future local baseline on a confirmed server read and preserves prior read receipts', async () => {
  localStorage.setItem(key, JSON.stringify({baseline:baseline + 86_400_000,seen:['report-first']}));
  await paint(undefined, baseline);
  expect(host.textContent).toBe('second');
  await act(async () => root.unmount());
  root = createRoot(host);
  await paint(undefined, baseline + 360_000);
  expect(host.textContent).toBe('second');
});

it('records a new report after clock rollback even when a full ledger arrives from another tab', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(baseline + 30_000);
  try {
    await paint();
    expect(host.textContent).toBe('first,second');
    const futureReads = Array.from({length:300}, (_, i) => ['previous-'+i, baseline + 86_400_000 + i]);
    // Another tab wrote to storage before this tab received its notification.
    localStorage.setItem(key, JSON.stringify({baseline, seen:futureReads}));
    await paint('first');
    await paint();
    expect(host.textContent).toBe('second');
    const saved = JSON.parse(localStorage.getItem(key)!);
    expect(saved.seen).toHaveLength(300);
    expect(new Map(saved.seen).has('report-first')).toBe(true);
    expect(new Map(saved.seen).has('previous-0')).toBe(false);

    await act(async () => root.unmount());
    root = createRoot(host);
    await paint();
    expect(host.textContent).toBe('second');
  } finally { clock.mockRestore(); }
});

it('settles when opening more reports than the persisted ledger can hold', async () => {
  const [first, second] = conversations;
  const long = {...first, tasks:Array.from({length:301}, (_, i) => ({...first.tasks[0], id:'long-report-'+i}))};
  await paint(undefined, undefined, [long, second]);
  expect(host.textContent).toBe('first,second');
  await paint('first', undefined, [long, second]);
  await paint(undefined, undefined, [long, second]);
  expect(host.textContent).toBe('second');
  expect(JSON.parse(localStorage.getItem(key)!).seen).toHaveLength(300);
});
