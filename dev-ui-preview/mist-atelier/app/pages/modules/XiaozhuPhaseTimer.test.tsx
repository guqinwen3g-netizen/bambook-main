// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { XiaozhuServerClockContext, observeXiaozhuServerClock } from '../../runtime/xiaozhuServerClock';
import { XiaozhuPhaseTimer } from './XiaozhuPhaseTimer';

it('waits for the first activity response rather than rendering device time in a task detail', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  const serverTime = Date.parse('2026-11-29T04:00:00Z');
  const target = new Date(serverTime - 4000).toISOString();
  const device = vi.spyOn(Date, 'now').mockReturnValue(serverTime + 86_400_000);
  try {
    await act(async () => root.render(<XiaozhuServerClockContext.Provider value={null}>
      <XiaozhuPhaseTimer at={target}/>
    </XiaozhuServerClockContext.Provider>));
    expect(host.querySelector('[role="timer"]')).toBeNull();
    const clock = observeXiaozhuServerClock(serverTime);
    await act(async () => root.render(<XiaozhuServerClockContext.Provider value={clock}>
      <XiaozhuPhaseTimer at={target}/>
    </XiaozhuServerClockContext.Provider>));
    expect(host.querySelector('[role="timer"]')?.textContent).toBe('· 4 秒');
  } finally {
    await act(async () => root.unmount());
    device.mockRestore();
  }
});
