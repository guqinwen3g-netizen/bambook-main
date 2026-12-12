import React from 'react';
import { X } from 'lucide-react';
import { ui, uiText } from '../../services/interfaceLanguage';
import { Portal } from './overlays';
import { Button, IconButton } from './primitives';
import { useMistPortalTarget } from './shell';

export type AiGuideStep = {
  target: string;
  title: string;
  tip: string;
};

export type AiGuideRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type AiGuideCardPlacement = 'bottom' | 'top' | 'right' | 'left';

export type AiGuideCardPosition = {
  left: number;
  top: number;
  placement: AiGuideCardPlacement;
};

export type AiGuideOverlayProps = {
  steps: readonly AiGuideStep[];
  activeIndex: number;
  onStepChange: (index: number) => void;
  onClose: () => void;
  /** 用户真实点击高亮目标后自动推进的过渡延迟（毫秒），默认 220ms。 */
  advanceDelayMs?: number;
  /** 推进到下一步后等待异步渲染目标出现的最长时间（毫秒），默认 1200ms。 */
  waitTimeoutMs?: number;
};

const SPOTLIGHT_PAD = 6;
const CARD_GAP = 14;
const VIEWPORT_MARGIN = 12;
const DEFAULT_CARD_SIZE = { width: 320, height: 168 };

function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/** 判定引导目标元素在当前 DOM 与视口布局下是否真实可见。 */
export function isGuideElementVisible(el: HTMLElement | null, root?: HTMLElement | Document | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest('[hidden], [inert]')) return false;
  const stopNode = root instanceof HTMLElement ? root.parentElement : null;
  for (let node: HTMLElement | null = el; node && node !== stopNode; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/** 在指定容器（默认 .mist-root 或 document）内查找首个可见的 [data-ai-guide] 目标元素。 */
export function findVisibleGuideElement(targetKey: string, root?: HTMLElement | Document | null): HTMLElement | null {
  const key = targetKey.trim();
  if (!key || typeof document === 'undefined') return null;
  const scope: ParentNode = root ?? document.querySelector('.mist-root') ?? document;
  const nodes = scope.querySelectorAll<HTMLElement>(`[data-ai-guide="${escapeAttrValue(key)}"]`);
  for (const node of nodes) {
    if (isGuideElementVisible(node, root)) return node;
  }
  return null;
}

/** 计算指引浮卡相对于高亮框的避让位置，优先 bottom → top → right → left，并保证不超出视口。 */
export function computeGuideCardPosition(
  spotlight: AiGuideRect,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
): AiGuideCardPosition {
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewport.width - card.width - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, viewport.height - card.height - VIEWPORT_MARGIN);
  const centerLeft = clamp(spotlight.left + spotlight.width / 2 - card.width / 2, VIEWPORT_MARGIN, maxLeft);
  const centerTop = clamp(spotlight.top + spotlight.height / 2 - card.height / 2, VIEWPORT_MARGIN, maxTop);

  const candidates: Array<AiGuideCardPosition & { fits: boolean; clearance: number }> = [
    {
      placement: 'bottom',
      left: centerLeft,
      top: spotlight.top + spotlight.height + CARD_GAP,
      fits: spotlight.top + spotlight.height + CARD_GAP + card.height <= viewport.height - VIEWPORT_MARGIN,
      clearance: viewport.height - VIEWPORT_MARGIN - (spotlight.top + spotlight.height + CARD_GAP),
    },
    {
      placement: 'top',
      left: centerLeft,
      top: spotlight.top - card.height - CARD_GAP,
      fits: spotlight.top - card.height - CARD_GAP >= VIEWPORT_MARGIN,
      clearance: spotlight.top - CARD_GAP - VIEWPORT_MARGIN,
    },
    {
      placement: 'right',
      left: spotlight.left + spotlight.width + CARD_GAP,
      top: centerTop,
      fits: spotlight.left + spotlight.width + CARD_GAP + card.width <= viewport.width - VIEWPORT_MARGIN,
      clearance: viewport.width - VIEWPORT_MARGIN - (spotlight.left + spotlight.width + CARD_GAP),
    },
    {
      placement: 'left',
      left: spotlight.left - card.width - CARD_GAP,
      top: centerTop,
      fits: spotlight.left - card.width - CARD_GAP >= VIEWPORT_MARGIN,
      clearance: spotlight.left - CARD_GAP - VIEWPORT_MARGIN,
    },
  ];

  const exact = candidates.find(candidate => candidate.fits);
  if (exact) return { left: exact.left, top: exact.top, placement: exact.placement };

  const best = [...candidates].sort((a, b) => b.clearance - a.clearance)[0];
  return {
    placement: best.placement,
    left: clamp(best.left, VIEWPORT_MARGIN, maxLeft),
    top: clamp(best.top, VIEWPORT_MARGIN, maxTop),
  };
}

function findNextVisibleIndex(
  steps: readonly AiGuideStep[],
  fromIndex: number,
  root: HTMLElement | Document | null,
): number {
  for (let i = Math.max(0, fromIndex); i < steps.length; i++) {
    if (findVisibleGuideElement(steps[i].target, root)) return i;
  }
  return -1;
}

function resolveSpotlightRadius(el: HTMLElement): number {
  const raw = Number.parseFloat(window.getComputedStyle(el).borderTopLeftRadius || '');
  if (!Number.isFinite(raw) || raw <= 0) return 14;
  return Math.min(24, Math.max(10, Math.round(raw) + 4));
}

/**
 * 原地 AI 彩色流光引导浮层。
 * 不渲染全屏黑幕、不拦截点击；用户直接操作被高亮的真实控件后自动平滑推进下一步。
 */
export function AiGuideOverlay({
  steps,
  activeIndex,
  onStepChange,
  onClose,
  advanceDelayMs = 220,
  waitTimeoutMs = 1200,
}: AiGuideOverlayProps) {
  const portalTarget = useMistPortalTarget();
  const cardRef = React.useRef<HTMLElement>(null);
  const onStepChangeRef = React.useRef(onStepChange);
  const onCloseRef = React.useRef(onClose);
  onStepChangeRef.current = onStepChange;
  onCloseRef.current = onClose;

  const awaitingNextTargetRef = React.useRef(false);
  const advancingRef = React.useRef(false);
  const closedForStepsRef = React.useRef<readonly AiGuideStep[] | null>(null);
  const advanceTimerRef = React.useRef<number | null>(null);
  const scrolledKeyRef = React.useRef<string>('');

  const [spotlight, setSpotlight] = React.useState<(AiGuideRect & { radius: number }) | null>(null);
  const [cardPos, setCardPos] = React.useState<AiGuideCardPosition | null>(null);
  const [advancing, setAdvancing] = React.useState(false);

  const step = activeIndex >= 0 && activeIndex < steps.length ? steps[activeIndex] : null;
  const total = steps.length;
  const isFirst = activeIndex <= 0;
  const isLast = activeIndex >= total - 1;

  // Esc 键随时退出引导
  React.useEffect(() => {
    if (!step) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [Boolean(step)]);

  // 目标追踪、滚动进视口、点击自动推进与目标消失容错跳过
  React.useEffect(() => {
    advancingRef.current = false;
    setAdvancing(false);
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }

    if (!step) {
      setSpotlight(null);
      setCardPos(null);
      return;
    }

    const root: HTMLElement | Document = portalTarget ?? document.querySelector<HTMLElement>('.mist-root') ?? document;
    let disposed = false;
    let rafId = 0;
    let waitTimer: number | null = null;
    let currentEl: HTMLElement | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    let detachInteract: (() => void) | null = null;

    const clearAdvanceTimer = () => {
      if (advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = null;
      }
    };

    const skipOrClose = () => {
      if (disposed) return;
      const nextIdx = findNextVisibleIndex(steps, activeIndex + 1, root);
      if (nextIdx >= 0) {
        awaitingNextTargetRef.current = false;
        onStepChangeRef.current(nextIdx);
      } else {
        awaitingNextTargetRef.current = false;
        if (closedForStepsRef.current === steps) return;
        closedForStepsRef.current = steps;
        onCloseRef.current();
      }
    };

    const measure = () => {
      rafId = 0;
      if (disposed || !currentEl) return;
      if (!isGuideElementVisible(currentEl, root)) {
        // 目标元素在操作中途消失（例如切走 Tab），自动跳至下一个可见步骤或收尾
        currentEl = null;
        detachInteract?.();
        detachInteract = null;
        if (!advancingRef.current) skipOrClose();
        return;
      }
      const rect = currentEl.getBoundingClientRect();
      const box: AiGuideRect = {
        left: Math.max(4, rect.left - SPOTLIGHT_PAD),
        top: Math.max(4, rect.top - SPOTLIGHT_PAD),
        width: rect.width + SPOTLIGHT_PAD * 2,
        height: rect.height + SPOTLIGHT_PAD * 2,
      };
      const radius = resolveSpotlightRadius(currentEl);
      setSpotlight({ ...box, radius });

      const measuredCard = cardRef.current?.getBoundingClientRect();
      const cardSize = {
        width: measuredCard && measuredCard.width > 0 ? measuredCard.width : DEFAULT_CARD_SIZE.width,
        height: measuredCard && measuredCard.height > 0 ? measuredCard.height : DEFAULT_CARD_SIZE.height,
      };
      const viewport = {
        width: window.innerWidth || 1280,
        height: window.innerHeight || 800,
      };
      setCardPos(computeGuideCardPosition(box, cardSize, viewport));
    };

    const scheduleMeasure = () => {
      if (disposed || rafId) return;
      if (typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(measure);
      } else {
        measure();
      }
    };

    const handleTargetInteraction = () => {
      if (disposed || advancingRef.current) return;
      advancingRef.current = true;
      setAdvancing(true);
      clearAdvanceTimer();
      advanceTimerRef.current = window.setTimeout(() => {
        advanceTimerRef.current = null;
        if (disposed) return;
        if (activeIndex + 1 < steps.length) {
          awaitingNextTargetRef.current = true;
          onStepChangeRef.current(activeIndex + 1);
        } else {
          awaitingNextTargetRef.current = false;
          onCloseRef.current();
        }
      }, advanceDelayMs);
    };

    const bindElement = (el: HTMLElement) => {
      currentEl = el;
      awaitingNextTargetRef.current = false;
      if (waitTimer !== null) {
        window.clearTimeout(waitTimer);
        waitTimer = null;
      }

      const stepSignature = `${activeIndex}:${step.target}`;
      if (scrolledKeyRef.current !== stepSignature) {
        scrolledKeyRef.current = stepSignature;
        const rect = el.getBoundingClientRect();
        const vh = window.innerHeight || 800;
        const vw = window.innerWidth || 1280;
        const outOfView = rect.top < 48 || rect.bottom > vh - 48 || rect.left < 24 || rect.right > vw - 24;
        if (outOfView && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        }
      }

      const onKeyInteract = (event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') handleTargetInteraction();
      };
      el.addEventListener('click', handleTargetInteraction, true);
      el.addEventListener('change', handleTargetInteraction, true);
      el.addEventListener('keydown', onKeyInteract, true);
      detachInteract = () => {
        el.removeEventListener('click', handleTargetInteraction, true);
        el.removeEventListener('change', handleTargetInteraction, true);
        el.removeEventListener('keydown', onKeyInteract, true);
      };

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver?.disconnect();
        resizeObserver = new ResizeObserver(() => scheduleMeasure());
        resizeObserver.observe(el);
        if (cardRef.current) resizeObserver.observe(cardRef.current);
      }

      measure();
    };

    const initialEl = findVisibleGuideElement(step.target, root);
    if (initialEl) {
      bindElement(initialEl);
    } else if (awaitingNextTargetRef.current && waitTimeoutMs > 0) {
      setSpotlight(null);
      waitTimer = window.setTimeout(() => {
        waitTimer = null;
        if (!disposed && !currentEl) skipOrClose();
      }, waitTimeoutMs);
    } else {
      skipOrClose();
      return;
    }

    const onViewportChange = () => scheduleMeasure();
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);

    if (typeof MutationObserver !== 'undefined') {
      const observeRoot = root instanceof HTMLElement ? root : document.body;
      if (observeRoot) {
        mutationObserver = new MutationObserver(() => {
          if (disposed) return;
          if (!currentEl) {
            const appeared = findVisibleGuideElement(step.target, root);
            if (appeared) bindElement(appeared);
            return;
          }
          scheduleMeasure();
        });
        mutationObserver.observe(observeRoot, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'hidden', 'aria-hidden', 'data-ai-guide'],
        });
      }
    }

    return () => {
      disposed = true;
      if (rafId && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(rafId);
      if (waitTimer !== null) window.clearTimeout(waitTimer);
      clearAdvanceTimer();
      detachInteract?.();
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [step, activeIndex, steps, portalTarget, advanceDelayMs, waitTimeoutMs]);

  if (!step || !spotlight) return null;

  const spotlightStyle: React.CSSProperties & { '--mist-guide-radius'?: string } = {
    left: spotlight.left,
    top: spotlight.top,
    width: spotlight.width,
    height: spotlight.height,
    '--mist-guide-radius': `${spotlight.radius}px`,
  };

  const cardStyle: React.CSSProperties | undefined = cardPos
    ? { left: cardPos.left, top: cardPos.top }
    : undefined;

  return (
    <Portal>
      <div
        className="mist-guide-spotlight"
        data-ai-guide-spotlight={step.target}
        data-advancing={advancing ? 'true' : undefined}
        style={spotlightStyle}
        aria-hidden="true"
      />
      <aside
        ref={cardRef}
        className="mist-guide-card"
        role="region"
        aria-label={uiText('AI 引导')}
        data-placement={cardPos?.placement}
        style={cardStyle}
      >
        <div className="mist-guide-head">
          <span className="mist-guide-dot" aria-hidden="true" />
          <span className="mist-guide-step">
            {ui`AI 引导 · 第 ${activeIndex + 1} / ${total} 步`}
          </span>
          <IconButton icon={X} label={uiText('结束引导')} size="sm" onClick={onClose} />
        </div>
        <div className="mist-guide-title">{uiText(step.title)}</div>
        <p className="mist-guide-tip">{uiText(step.tip)}</p>
        <div className="mist-guide-foot">
          {total > 1 && (
            <span className="mist-guide-dots" aria-hidden="true">
              {steps.map((item, idx) => (
                <i key={`${item.target}-${idx}`} data-active={idx === activeIndex ? 'true' : undefined} />
              ))}
            </span>
          )}
          <div className="mist-guide-actions">
            {total > 1 && (
              <Button
                size="sm"
                variant="quiet"
                disabled={isFirst}
                onClick={() => {
                  awaitingNextTargetRef.current = false;
                  onStepChange(Math.max(0, activeIndex - 1));
                }}
              >
                {uiText('上一步')}
              </Button>
            )}
            <Button
              size="sm"
              variant="ai"
              onClick={() => {
                if (isLast) {
                  onClose();
                } else {
                  awaitingNextTargetRef.current = false;
                  onStepChange(activeIndex + 1);
                }
              }}
            >
              {uiText(isLast ? '完成' : '下一步')}
            </Button>
            <Button size="sm" variant="quiet" onClick={onClose}>
              {uiText('结束')}
            </Button>
          </div>
        </div>
      </aside>
    </Portal>
  );
}
