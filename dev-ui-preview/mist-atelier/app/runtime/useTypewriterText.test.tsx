// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTypewriterText } from './useTypewriterText';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({ text, animate, streaming, instant }: { text: string; animate: boolean; streaming?: boolean; instant?: boolean }) {
  const { displayed, typing } = useTypewriterText(text, { animate, streaming, instant });
  return <div data-typing={typing ? 'true' : 'false'}>{displayed}</div>;
}

describe('useTypewriterText', () => {
  let host: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    host.remove();
    vi.useRealTimers();
  });

  const advanceFrames = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      act(() => { vi.advanceTimersByTime(16); });
    }
  };

  it('reveals text smoothly frame-by-frame when animate=true and instant=false, then clears typing', () => {
    const sample = '已为你核对订单进度：共 3 票待出运。';
    act(() => { root!.render(<Harness text={sample} animate streaming={false} instant={false} />); });
    const el = host.firstElementChild as HTMLElement;
    expect(el.textContent).toBe('');
    expect(el.dataset.typing).toBe('true');

    advanceFrames(1);
    expect(el.textContent!.length).toBeGreaterThan(0);
    expect(el.textContent!.length).toBeLessThan(sample.length);
    expect(el.dataset.typing).toBe('true');

    advanceFrames(15);
    expect(el.textContent).toBe(sample);
    expect(el.dataset.typing).toBe('false');
  });

  it('shows historical completed text immediately without replaying animation when animate=false', () => {
    const history = '这是一条历史已完成的回复，不应重播打字动画。';
    act(() => { root!.render(<Harness text={history} animate={false} streaming={false} instant={false} />); });
    const el = host.firstElementChild as HTMLElement;
    expect(el.textContent).toBe(history);
    expect(el.dataset.typing).toBe('false');
  });

  it('keeps typing cursor active while streaming=true even after catching up to current chunk', () => {
    act(() => { root!.render(<Harness text="第一段" animate streaming instant={false} />); });
    advanceFrames(4);
    const el = host.firstElementChild as HTMLElement;
    expect(el.textContent).toBe('第一段');
    expect(el.dataset.typing).toBe('true');

    act(() => { root!.render(<Harness text="第一段，第二段完成。" animate streaming={false} instant={false} />); });
    advanceFrames(10);
    expect(el.textContent).toBe('第一段，第二段完成。');
    expect(el.dataset.typing).toBe('false');
  });
});
