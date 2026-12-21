// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDailyBrief, type DailyBriefController, type DailyBriefResponse } from './dailyBrief';

let host: HTMLDivElement;
let root: Root;

function makeBriefResponse(overrides: Partial<DailyBriefResponse> = {}): DailyBriefResponse {
  return {
    brief: {
      date: '2026-12-22',
      locale: 'zh-CN',
      source: 'rule',
      headline: '今日重点简报',
      items: [{ strong: '跟进交期', text: '核对本周出运', urgency: 'normal' }],
      generatedAt: '2026-12-22T01:00:00.000Z',
    },
    generating: true,
    canRefresh: true,
    suggestionsEnabled: true,
    ...overrides,
  };
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('W4-B P1-4 useDailyBrief polling resilience & refresh cycle', () => {
  it('polls across 6 backoff steps (>=24s), clears generating=false when polling exhausts to prevent stuck spinner, and restarts polling from 0 on manual refresh()', async () => {
    vi.useFakeTimers();
    let controller!: DailyBriefController;
    const callTimes: number[] = [];
    let mode: 'always-generating' | 'upgrade-on-second' = 'always-generating';
    let postRefreshCalls = 0;

    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST' && path.endsWith('/refresh')) {
        return makeBriefResponse({ generating: true, canRefresh: false });
      }
      callTimes.push(Date.now());
      if (mode === 'upgrade-on-second') {
        postRefreshCalls += 1;
        if (postRefreshCalls >= 2) {
          return makeBriefResponse({
            brief: {
              date: '2026-12-22',
              locale: 'zh-CN',
              source: 'ai',
              headline: '升级后的 AI 简报',
              items: [{ strong: 'AI 建议', text: '优先处理逾期应收', urgency: 'high' }],
              generatedAt: '2026-12-22T01:02:00.000Z',
            },
            generating: false,
            canRefresh: false,
          });
        }
      }
      return makeBriefResponse({ generating: true });
    });

    function Probe() {
      controller = useDailyBrief('scope-1', 'ws-1', request);
      return null;
    }

    const start = Date.now();
    await act(async () => {
      root.render(<Probe />);
      await Promise.resolve();
    });

    // Initial GET (attempt 0) -> generating stays true while polls remain
    expect(callTimes).toHaveLength(1);
    expect(controller.generating).toBe(true);

    // 6 poll steps: [2500, 3500, 4500, 5500, 6000, 4000] = 26,000ms total (>= 24s)
    const expectedDelays = [2500, 3500, 4500, 5500, 6000, 4000];
    for (let i = 0; i < expectedDelays.length; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(expectedDelays[i]);
      });
      expect(callTimes).toHaveLength(i + 2);
    }

    // Total polling span is 26_000ms (>= 24_000ms) and after exhausting attempts generating auto-clears to false
    expect(callTimes.at(-1)! - start).toBeGreaterThanOrEqual(24_000);
    expect(controller.generating).toBe(false);

    // No further polling timers fire after exhaustion
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(callTimes).toHaveLength(7);

    // Manual refresh() restarts polling from attempt 0 (2500ms -> fetchBrief(0) -> 2500ms -> fetchBrief(1)) and upgrades cleanly
    mode = 'upgrade-on-second';
    await act(async () => {
      await controller.refresh();
    });
    expect(controller.generating).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(controller.generating).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(controller.generating).toBe(false);
    expect(controller.brief?.source).toBe('ai');
    expect(controller.brief?.headline).toBe('升级后的 AI 简报');
  });
});
