import React from 'react';

function isInstantEnvironment(): boolean {
  if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function' || typeof cancelAnimationFrame !== 'function') {
    return true;
  }
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) {
    return true;
  }
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return true;
  } catch {
    // 忽略测试或旧环境 matchMedia 异常
  }
  return false;
}

function clampSurrogateBoundary(text: string, index: number): number {
  if (index <= 0 || index >= text.length) return Math.max(0, Math.min(text.length, index));
  const code = text.charCodeAt(index - 1);
  // 若刚好切在高代理项（0xD800–0xDBFF）之后，顺延 1 码元避免撕裂 emoji / 扩展汉字
  if (code >= 0xd800 && code <= 0xdbff) return Math.min(text.length, index + 1);
  return index;
}

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

export type TypewriterOptions = {
  /** 是否允许对本条消息做打字机逐字显现（历史已完成消息传 false 避免重播）。 */
  animate: boolean;
  /** 模型是否仍在流式输出中（用于保持流式光标）。 */
  streaming?: boolean;
  /** 测试或无障碍覆盖：true 立即全文展示，false 强制启用 rAF 逐字节拍。 */
  instant?: boolean;
};

export function useTypewriterText(text: string, { animate, streaming = false, instant }: TypewriterOptions): { displayed: string; typing: boolean } {
  const immediate = instant ?? isInstantEnvironment();
  const [shownLen, setShownLen] = React.useState(() => (immediate || !animate ? text.length : 0));
  const prevTextRef = React.useRef(text);

  React.useEffect(() => {
    const prev = prevTextRef.current;
    prevTextRef.current = text;
    if (immediate || !animate) {
      setShownLen(text.length);
      return;
    }
    if (!text) {
      setShownLen(0);
      return;
    }
    if (prev && !text.startsWith(prev)) {
      const prefix = commonPrefixLength(prev, text);
      setShownLen(cur => Math.min(cur, prefix));
    } else if (text.length < shownLen) {
      setShownLen(text.length);
    }
  }, [text, animate, immediate, shownLen]);

  React.useEffect(() => {
    if (immediate || !animate || shownLen >= text.length) return;
    const rafId = requestAnimationFrame(() => {
      setShownLen(cur => {
        if (cur >= text.length) return text.length;
        const backlog = text.length - cur;
        const step = backlog <= 18
          ? 2
          : backlog <= 64
            ? 3
            : backlog <= 180
              ? Math.ceil(backlog / 20)
              : Math.ceil(backlog / 28);
        return clampSurrogateBoundary(text, Math.min(text.length, cur + step));
      });
    });
    return () => cancelAnimationFrame(rafId);
  }, [text, shownLen, animate, immediate]);

  if (immediate || !animate) {
    return { displayed: text, typing: Boolean(streaming) };
  }
  const safeLen = Math.min(shownLen, text.length);
  return {
    displayed: safeLen >= text.length ? text : text.slice(0, safeLen),
    typing: Boolean(streaming) || safeLen < text.length,
  };
}
