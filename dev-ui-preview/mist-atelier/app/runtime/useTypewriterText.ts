import React from 'react';

const MIN_TICK_MS = 16;
const LONG_TEXT_MIN_TICK_MS = 33;
const LONG_TEXT_THRESHOLD = 800;
const MAX_DT_MS = 100;
const MAX_CLUSTER_ADVANCE = 32;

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

function getTimestamp(rafTs?: number): number {
  if (typeof rafTs === 'number' && Number.isFinite(rafTs)) return rafTs;
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function computeCharsPerSecond(backlog: number): number {
  if (backlog <= 24) return 260;
  return Math.max(420, backlog * 6);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isSkinToneModifierAt(text: string, index: number): boolean {
  if (index + 1 >= text.length) return false;
  return text.charCodeAt(index) === 0xd83c && text.charCodeAt(index + 1) >= 0xdffb && text.charCodeAt(index + 1) <= 0xdfff;
}

function isRegionalIndicatorAt(text: string, index: number): boolean {
  if (index + 1 >= text.length) return false;
  return text.charCodeAt(index) === 0xd83c && text.charCodeAt(index + 1) >= 0xdde6 && text.charCodeAt(index + 1) <= 0xddff;
}

function advanceOneCodePoint(text: string, index: number): number {
  if (index >= text.length) return text.length;
  if (isHighSurrogate(text.charCodeAt(index)) && index + 1 < text.length && isLowSurrogate(text.charCodeAt(index + 1))) {
    return index + 2;
  }
  return index + 1;
}

/**
 * 向前对齐到完整的代理项对与常见 emoji 组合（ZWJ / 肤色 / 变体选择符 / 国旗）边界，
 * 避免逐帧切片撕裂字符；单次顺延设上限防止极端连续 ZWJ 阻塞。
 */
function clampClusterBoundary(text: string, rawIndex: number): number {
  const len = text.length;
  if (rawIndex <= 0) return 0;
  if (rawIndex >= len) return len;

  let index = rawIndex;
  if (isHighSurrogate(text.charCodeAt(index - 1)) && isLowSurrogate(text.charCodeAt(index))) {
    index += 1;
  }

  // 若前面有奇数个连续区域指示符且下一码点仍是区域指示符，说明刚好切在国旗中间
  if (isRegionalIndicatorAt(text, index)) {
    let count = 0;
    let p = index - 2;
    while (p >= 0 && isRegionalIndicatorAt(text, p) && count < MAX_CLUSTER_ADVANCE) {
      count += 1;
      p -= 2;
    }
    if (count % 2 === 1) {
      index += 2;
    }
  }

  let steps = 0;
  while (index < len && steps < MAX_CLUSTER_ADVANCE) {
    const prevCode = text.charCodeAt(index - 1);
    const nextCode = text.charCodeAt(index);

    if (prevCode === 0x200d) {
      index = advanceOneCodePoint(text, index);
      steps += 1;
      continue;
    }
    if (nextCode === 0x200d) {
      index = advanceOneCodePoint(text, index + 1);
      steps += 1;
      continue;
    }
    if (nextCode === 0xfe0e || nextCode === 0xfe0f || nextCode === 0x20e3) {
      index += 1;
      steps += 1;
      continue;
    }
    if (isSkinToneModifierAt(text, index)) {
      index += 2;
      steps += 1;
      continue;
    }
    break;
  }

  return Math.min(len, index);
}

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  // 不切在高代理项后，也不悬留 ZWJ 尾缀
  while (i > 0 && (isHighSurrogate(a.charCodeAt(i - 1)) || a.charCodeAt(i - 1) === 0x200d)) {
    i -= 1;
  }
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

  const textRef = React.useRef(text);
  const shownLenRef = React.useRef(shownLen);
  const animateRef = React.useRef(animate);
  const immediateRef = React.useRef(immediate);
  const rafIdRef = React.useRef<number | null>(null);
  const lastCommitRef = React.useRef<number | null>(null);
  const carryRef = React.useRef(0);

  const stopLoop = React.useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastCommitRef.current = null;
    carryRef.current = 0;
  }, []);

  const tick = React.useCallback(function stepFrame(rafTs?: number) {
    rafIdRef.current = null;
    if (immediateRef.current || !animateRef.current) {
      lastCommitRef.current = null;
      carryRef.current = 0;
      return;
    }

    const target = textRef.current;
    const current = Math.min(shownLenRef.current, target.length);
    if (current >= target.length) {
      lastCommitRef.current = null;
      carryRef.current = 0;
      return;
    }

    const now = getTimestamp(rafTs);
    const last = lastCommitRef.current;
    if (last !== null && now < last) {
      // 时钟回拨（例如测试重置 fake timer）：重置基准时间继续推进
      lastCommitRef.current = now;
      rafIdRef.current = requestAnimationFrame(stepFrame);
      return;
    }

    const minTickMs = target.length > LONG_TEXT_THRESHOLD ? LONG_TEXT_MIN_TICK_MS : MIN_TICK_MS;
    const elapsed = last === null ? minTickMs : now - last;
    if (elapsed < minTickMs) {
      rafIdRef.current = requestAnimationFrame(stepFrame);
      return;
    }

    const dt = Math.min(MAX_DT_MS, elapsed);
    lastCommitRef.current = now;

    const backlog = target.length - current;
    const budget = carryRef.current + (computeCharsPerSecond(backlog) * dt) / 1000;
    const step = Math.floor(budget);
    carryRef.current = Math.max(0, budget - step);

    if (step > 0) {
      const nextLen = clampClusterBoundary(target, Math.min(target.length, current + step));
      shownLenRef.current = nextLen;
      setShownLen(cur => (cur === nextLen ? cur : nextLen));
      if (nextLen >= target.length) {
        lastCommitRef.current = null;
        carryRef.current = 0;
        return;
      }
    }

    rafIdRef.current = requestAnimationFrame(stepFrame);
  }, []);

  const ensureLoop = React.useCallback(() => {
    if (rafIdRef.current !== null) return;
    if (immediateRef.current || !animateRef.current) return;
    if (shownLenRef.current >= textRef.current.length) return;
    lastCommitRef.current = null;
    carryRef.current = 0;
    rafIdRef.current = requestAnimationFrame(tick);
  }, [tick]);

  // 仅随 text / animate / immediate 同步状态，不依赖 shownLen，避免每帧重跑 effect。
  React.useEffect(() => {
    const prev = textRef.current;
    textRef.current = text;
    animateRef.current = animate;
    immediateRef.current = immediate;

    if (immediate || !animate) {
      stopLoop();
      shownLenRef.current = text.length;
      setShownLen(cur => (cur === text.length ? cur : text.length));
      return;
    }

    if (!text) {
      stopLoop();
      shownLenRef.current = 0;
      setShownLen(cur => (cur === 0 ? cur : 0));
      return;
    }

    if (prev && !text.startsWith(prev)) {
      const prefix = commonPrefixLength(prev, text);
      if (shownLenRef.current > prefix) {
        shownLenRef.current = prefix;
        setShownLen(cur => (cur > prefix ? prefix : cur));
      }
    } else if (shownLenRef.current > text.length) {
      shownLenRef.current = text.length;
      setShownLen(cur => (cur > text.length ? text.length : cur));
    }

    if (shownLenRef.current < text.length) {
      ensureLoop();
    } else {
      stopLoop();
    }
  }, [text, animate, immediate, ensureLoop, stopLoop]);

  // 仅在卸载时取消挂起的 rAF，流式追加或逐帧递增不打断循环节拍。
  React.useEffect(() => stopLoop, [stopLoop]);

  if (immediate || !animate) {
    return { displayed: text, typing: Boolean(streaming) };
  }

  // 纯读取 prev text，在同实例切换为不同文本时立即收窄到共同前缀，避免首帧闪现新尾缀后回退。
  const prev = textRef.current;
  const maxVisible = prev && !text.startsWith(prev)
    ? commonPrefixLength(prev, text)
    : text.length;
  const safeLen = Math.max(0, Math.min(shownLen, maxVisible, text.length));
  return {
    displayed: safeLen >= text.length ? text : text.slice(0, safeLen),
    typing: Boolean(streaming) || safeLen < text.length,
  };
}
