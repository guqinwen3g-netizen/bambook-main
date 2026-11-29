// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { XiaozhuConversation } from './xiaozhuCowork';
import { useXiaozhuUnreadReports } from './xiaozhuUnreadReports';

const key = 'mist.xiaozhu.seen-reports:' + JSON.stringify(['operator', 'company']);
const baseline = Date.parse('2026-11-28T12:00:00Z');
const conversations: XiaozhuConversation[] = ['first', 'second'].map(id => ({
  id, title: id, lastAt: '2026-11-28T12:01:00Z', active: false,
  tasks: [{ id: 'report-' + id, state: 'succeeded', result: '可读报告', updatedAt: '2026-11-28T12:01:00Z' } as XiaozhuConversation['tasks'][number]],
}));
let host: HTMLDivElement, root: Root;

function Probe({ open }: { open?: string }) {
  const unread = useXiaozhuUnreadReports('session', 'operator', 'company', true, open, conversations);
  return <output>{[...unread].join(',')}</output>;
}

const paint = async (open?: string) => act(async () => root.render(<Probe open={open}/>));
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
