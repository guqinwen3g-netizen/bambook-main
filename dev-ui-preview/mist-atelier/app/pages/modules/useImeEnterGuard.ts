import React from 'react';

const IME_END_GUARD_MS = 120;

/**
 * 统一拦截中文/日文等输入法组合态下的 Enter 误发：
 * 覆盖 nativeEvent.isComposing、keyCode === 229、compositionStart/End ref
 * 以及 Safari/WebKit 等浏览器 compositionend 后 120ms 窗口。
 */
export function useImeEnterGuard() {
  const composingRef = React.useRef(false);
  const compositionEndAtRef = React.useRef<number | null>(null);

  const onCompositionStart = React.useCallback(() => {
    composingRef.current = true;
  }, []);

  const onCompositionEnd = React.useCallback(() => {
    composingRef.current = false;
    compositionEndAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
  }, []);

  const onBlur = React.useCallback(() => {
    composingRef.current = false;
  }, []);

  const isImeEvent = React.useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsed = compositionEndAtRef.current !== null ? now - compositionEndAtRef.current : -1;
    return Boolean(
      event.nativeEvent?.isComposing
      || event.keyCode === 229
      || event.key === 'Process'
      || composingRef.current
      || (elapsed >= 0 && elapsed < IME_END_GUARD_MS),
    );
  }, []);

  return { onCompositionStart, onCompositionEnd, onBlur, isImeEvent };
}
