// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RealtimePcmPlayer, VOICE_AUTOPLAY_BLOCKED_CODE } from './voiceAudio';
import { scanVisibleGuideTargets } from './aiGuide';
import { UiAgentExecutor } from './uiAgentExecutor';

describe('Wave E1 Frontend Guards (P1-6 Audio Drain/Order, P1-8 ReadOnly/Disabled Graceful Yield, P1-9 Non-Nav Route Denied)', () => {
  const scheduled: Float32Array[] = [];
  let ctxState: AudioContextState = 'suspended';
  let allowResume = false;

  class MockAudioContext {
    currentTime = 0;
    sampleRate = 24000;
    destination = {};
    get state(): AudioContextState { return ctxState; }
    createAnalyser() {
      return { fftSize: 256, frequencyBinCount: 128, connect() {}, disconnect() {}, getByteFrequencyData() {} };
    }
    createBuffer(_ch: number, length: number, rate: number) {
      let data = new Float32Array(length);
      return {
        duration: length / rate,
        copyToChannel(src: Float32Array) { data = new Float32Array(src); },
        _read: () => data,
      };
    }
    createBufferSource() {
      const source: any = {
        buffer: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(() => {
          if (source.buffer?._read) scheduled.push(source.buffer._read());
        }),
        stop: vi.fn(),
        addEventListener: vi.fn(),
      };
      return source;
    }
    async resume() {
      if (allowResume) ctxState = 'running';
    }
    async close() {
      ctxState = 'closed';
    }
  }

  let host: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    scheduled.length = 0;
    ctxState = 'suspended';
    allowResume = false;
    vi.stubGlobal('AudioContext', MockAudioContext);
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const encodeSample = (int16: number) => {
    const bytes = new Uint8Array([int16 & 0xff, (int16 >> 8) & 0xff]);
    return btoa(String.fromCharCode(bytes[0], bytes[1]));
  };

  it('P1-6: preserves strict FIFO order on blocked frames and drains them immediately when flushBlockedIfRunning() runs', async () => {
    const player = RealtimePcmPlayer.create(24000);
    // Two audio chunks arrive while AudioContext is suspended -> both reject with VOICE_AUTOPLAY_BLOCKED
    await expect(player.enqueue(encodeSample(1000))).rejects.toMatchObject({ code: VOICE_AUTOPLAY_BLOCKED_CODE });
    await expect(player.enqueue(encodeSample(2000))).rejects.toMatchObject({ code: VOICE_AUTOPLAY_BLOCKED_CODE });
    expect(scheduled.filter(arr => arr.length === 1 && arr[0] !== 0)).toHaveLength(0);

    // External statechange / tryResumeContext transitions AudioContext to running and calls flushBlockedIfRunning()
    ctxState = 'running';
    expect(player.flushBlockedIfRunning()).toBe(true);
    // Both queued chunks play immediately in exact arrival order (1000 then 2000) without waiting for next turn!
    const nonSilent = scheduled.filter(arr => arr.length === 1 && arr[0] !== 0);
    expect(nonSilent).toHaveLength(2);
    expect(nonSilent[0][0]).toBeCloseTo(1000 / 0x8000, 4);
    expect(nonSilent[1][0]).toBeCloseTo(2000 / 0x8000, 4);
    await player.close();
  });

  it('P1-8: marks readOnly / aria-readonly inputs as disabled in aiGuide and gracefully yields waiting_confirm in UiAgentExecutor without aborting the batch', async () => {
    const container = document.createElement('div');
    container.className = 'mist-root';
    container.innerHTML = `
      <div class="mist-canvas">
        <label>锁定编号<input data-ai-guide="order.code" readonly value="SO-LOCKED" /></label>
        <label>可填备注<input data-ai-guide="order.note" value="" /></label>
      </div>
    `;
    host.appendChild(container);
    for (const el of Array.from(container.querySelectorAll<HTMLElement>('*'))) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        x: 10, y: 10, width: 120, height: 32, top: 10, left: 10, right: 130, bottom: 42, toJSON: () => ({}),
      } as DOMRect);
    }

    const targets = scanVisibleGuideTargets(container);
    const lockedTarget = targets.find(t => t.key === 'order.code');
    expect(lockedTarget).toBeDefined();
    expect(lockedTarget?.disabled).toBe(true);
    expect(lockedTarget?.disabledReason).toContain('只读');

    const snapshots: Array<{ status: string; statusText?: string }> = [];
    let executor!: UiAgentExecutor;
    executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 500,
      getRoot: () => container,
      onStateChange: snap => {
        snapshots.push({ status: snap.status, statusText: snap.statusText });
        if (snap.status === 'waiting_confirm') {
          queueMicrotask(() => executor.advanceFromConfirmGate());
        }
      },
    });
    executor.start([
      { target: 'order.code', title: '编号', tip: '尝试填写', action: 'fill', value: 'SO-NEW' },
      { target: 'order.note', title: '备注', tip: '填写备注', action: 'fill', value: '正常继续填写' },
    ]);
    await vi.waitFor(() => {
      expect(snapshots.some(s => s.status === 'completed' || s.status === 'error')).toBe(true);
    });

    expect(snapshots.some(s => s.status === 'waiting_confirm' && (s.statusText || '').includes('只读'))).toBe(true);
    expect(snapshots.some(s => s.status === 'error')).toBe(false);
    expect(container.querySelector<HTMLInputElement>('[data-ai-guide="order.note"]')?.value).toBe('正常继续填写');
  });

  it('P1-9: detects data-ai-page-denied on non-nav click route transition instead of reporting false completion', async () => {
    const container = document.createElement('div');
    container.className = 'mist-root';
    container.innerHTML = `<div class="mist-canvas"><button type="button" data-ai-guide="orders.openRow">查看详情</button></div>`;
    host.appendChild(container);
    const btn = container.querySelector<HTMLButtonElement>('[data-ai-guide="orders.openRow"]')!;
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
      x: 10, y: 10, width: 100, height: 32, top: 10, left: 10, right: 110, bottom: 42, toJSON: () => ({}),
    } as DOMRect);
    const originalUrl = window.location.href;
    btn.addEventListener('click', () => {
      window.history.pushState({}, '', '?view=orders/detail&id=forbidden-1');
      container.querySelector('.mist-canvas')!.innerHTML = `<div data-ai-page-denied="true">无权访问</div>`;
    });

    const snapshots: Array<{ status: string; errorMessage?: string }> = [];
    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 500,
      getRoot: () => container,
      onStateChange: snap => snapshots.push({ status: snap.status, errorMessage: snap.errorMessage }),
    });
    try {
      executor.start([{ target: 'orders.openRow', title: '查看详情', tip: '打开订单', action: 'click' }]);
      await vi.waitFor(() => {
        expect(snapshots.some(s => s.status === 'error' || s.status === 'completed')).toBe(true);
      });
    } finally {
      window.history.replaceState({}, '', originalUrl);
    }
    expect(snapshots.some(s => s.status === 'error' && (s.errorMessage || '').includes('权限'))).toBe(true);
    expect(snapshots.some(s => s.status === 'completed')).toBe(false);
  });
});
