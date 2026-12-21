// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useImeEnterGuard } from './useImeEnterGuard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('W3-A P1-4: useImeEnterGuard onBlur reset', () => {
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

  it('resets composingRef on blur when compositionend is missed so Enter works cleanly afterwards', () => {
    const onSubmit = vi.fn();
    function InputHarness() {
      const ime = useImeEnterGuard();
      return (
        <input
          aria-label="测试输入"
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onBlur={ime.onBlur}
          onKeyDown={e => {
            if (e.key === 'Enter' && !ime.isImeEvent(e)) onSubmit();
          }}
        />
      );
    }

    act(() => { root!.render(<InputHarness />); });
    const input = host.querySelector('input')!;

    // Start IME composition -> Enter is blocked
    act(() => {
      input.focus();
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(onSubmit).not.toHaveBeenCalled();

    // Blur without compositionend (Safari / tab switch edge case) -> resets composingRef
    act(() => { input.blur(); });
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // Normal compositionend still preserves 120ms WebKit guard window
    act(() => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
    act(() => { input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); });
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(130);
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
});
