// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthBrandEntrance, { type AuthEntrancePhase } from './AuthBrandEntrance';

function mockMatchMedia(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  mockMatchMedia(false);
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('AuthBrandEntrance startup splash', () => {
  it('completes opening -> handoff -> done smoothly without viewport-overflow corner scaling', () => {
    const phases: AuthEntrancePhase[] = [];
    act(() => {
      root.render(<AuthBrandEntrance ready dock={false} onPhase={p => phases.push(p)} />);
    });

    const entrance = document.body.querySelector<HTMLElement>('.bds-auth-entrance');
    expect(entrance).not.toBeNull();
    expect(entrance?.dataset.phase).toBe('opening');
    expect(entrance?.dataset.playback).toBe('idle');

    // 2 个 animation frames 后进入 ready 播放态
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(entrance?.dataset.playback).toBe('ready');

    // 不再挂载暴力放大穿屏的 --bds-handoff-scale 内联样式
    const breath = document.body.querySelector<HTMLElement>('.bds-auth-entrance__breath');
    expect(breath?.style.getPropertyValue('--bds-handoff-scale')).toBe('');

    // 约 2.45s 切入柔和退场 handoff
    act(() => {
      vi.advanceTimersByTime(2460);
    });
    expect(entrance?.dataset.phase).toBe('handoff');
    expect(phases).toContain('handoff');

    // 再过 920ms 完成卸载，不残留遮罩
    act(() => {
      vi.advanceTimersByTime(940);
    });
    expect(document.body.querySelector('.bds-auth-entrance')).toBeNull();
    expect(phases.at(-1)).toBe('done');
  });

  it('skips immediately under prefers-reduced-motion: reduce', () => {
    mockMatchMedia(true);
    const phases: AuthEntrancePhase[] = [];
    act(() => {
      root.render(<AuthBrandEntrance ready dock={false} onPhase={p => phases.push(p)} />);
    });
    expect(document.body.querySelector('.bds-auth-entrance')).toBeNull();
    expect(phases).toEqual(['done']);
  });

  it('enforces overflow clipping and steady scale(1) pure fade-out without handoff scale jump in startup.css', () => {
    const css = readFileSync(resolve(__dirname, '../../styles/bds/startup.css'), 'utf8');
    expect(css).toContain('overflow:hidden');
    expect(css).toContain('position:absolute');
    expect(css).not.toContain('--bds-handoff-scale');
    expect(css).not.toContain('data-phase="handoff"] .bds-auth-entrance__breath');
    expect(css).toContain('transform:scale(1)');
  });
});
