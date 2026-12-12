// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AiGuideOverlay,
  AssistantDrawer,
  Button,
  MistRoot,
  Segmented,
  Tabs,
  computeGuideCardPosition,
  type AiGuideStep,
} from './index';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];
function render(element: React.ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root: Root = createRoot(container);
  act(() => root.render(element));
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return container;
}

function mockRect(el: HTMLElement, rect: Partial<DOMRect>) {
  const full: DOMRect = {
    x: rect.left ?? 100,
    y: rect.top ?? 100,
    left: rect.left ?? 100,
    top: rect.top ?? 100,
    width: rect.width ?? 120,
    height: rect.height ?? 40,
    right: (rect.left ?? 100) + (rect.width ?? 120),
    bottom: (rect.top ?? 100) + (rect.height ?? 40),
    toJSON: () => ({}),
  };
  el.getBoundingClientRect = () => full;
  return full;
}

afterEach(() => {
  vi.useRealTimers();
  cleanups.splice(0).reverse().forEach(fn => fn());
  document.body.replaceChildren();
});

describe('computeGuideCardPosition', () => {
  it('prefers bottom, falls back to top/right/left, and clamps inside narrow viewports', () => {
    const bottom = computeGuideCardPosition(
      { left: 200, top: 80, width: 120, height: 40 },
      { width: 300, height: 150 },
      { width: 1280, height: 800 },
    );
    expect(bottom.placement).toBe('bottom');
    expect(bottom.top).toBe(134);

    const top = computeGuideCardPosition(
      { left: 200, top: 700, width: 120, height: 40 },
      { width: 300, height: 150 },
      { width: 1280, height: 800 },
    );
    expect(top.placement).toBe('top');
    expect(top.top).toBe(536);

    const clamped = computeGuideCardPosition(
      { left: 10, top: 20, width: 340, height: 500 },
      { width: 320, height: 180 },
      { width: 360, height: 540 },
    );
    expect(clamped.left).toBeGreaterThanOrEqual(12);
    expect(clamped.top).toBeGreaterThanOrEqual(12);
    expect(clamped.left + 320).toBeLessThanOrEqual(360);
  });
});

describe('AiGuideOverlay', () => {
  it('highlights the real target without a scrim, lets real clicks through, and auto-advances to completion', () => {
    vi.useFakeTimers();
    const firstClick = vi.fn();
    const secondClick = vi.fn();
    const onClose = vi.fn();
    const steps: AiGuideStep[] = [
      { target: 'orders.create', title: '新建销售订单', tip: '点这里打开新建订单表单。' },
      { target: 'orders.bulk-import', title: '批量导入订单', tip: '点这里上传 Excel 批量建单。' },
    ];

    function CleanDemo() {
      const [index, setIndex] = React.useState(0);
      const [open, setOpen] = React.useState(false);
      const ref1 = React.useRef<HTMLButtonElement>(null);
      const ref2 = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (ref1.current) mockRect(ref1.current, { left: 120, top: 90, width: 110, height: 40 });
        if (ref2.current) mockRect(ref2.current, { left: 260, top: 90, width: 110, height: 40 });
      }, []);
      return (
        <MistRoot theme="dark">
          <button type="button" onClick={() => setOpen(true)}>启动引导</button>
          <Button ref={ref1} data-ai-guide="orders.create" onClick={firstClick}>新建订单</Button>
          <Button ref={ref2} data-ai-guide="orders.bulk-import" onClick={secondClick}>批量导入</Button>
          {open && (
            <AiGuideOverlay
              steps={steps}
              activeIndex={index}
              onStepChange={setIndex}
              onClose={() => {
                setOpen(false);
                onClose();
              }}
              advanceDelayMs={150}
            />
          )}
        </MistRoot>
      );
    }

    const container = render(<CleanDemo />);
    const launcher = Array.from(container.querySelectorAll('button')).find(b => b.textContent === '启动引导')!;
    act(() => launcher.click());

    // 无全屏黑幕，光晕位于暗色 MistRoot 内
    expect(container.querySelector('.mist-scrim')).toBeNull();
    const spotlight = container.querySelector<HTMLElement>('.mist-guide-spotlight')!;
    expect(spotlight).not.toBeNull();
    expect(spotlight.dataset.aiGuideSpotlight).toBe('orders.create');
    expect(spotlight.closest('.mist-root')?.getAttribute('data-theme')).toBe('dark');
    expect(container.querySelector('.mist-guide-step')?.textContent).toContain('第 1 / 2 步');

    // 直接点击被高亮的真实按钮 → 真实事件执行 + 自动推进至第 2 步
    const target1 = container.querySelector<HTMLButtonElement>('[data-ai-guide="orders.create"]')!;
    act(() => target1.click());
    expect(firstClick).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(container.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('orders.bulk-import');
    expect(container.querySelector('.mist-guide-step')?.textContent).toContain('第 2 / 2 步');

    // 点击最后一步真实按钮 → 真实事件执行 + 优雅收尾
    const target2 = container.querySelector<HTMLButtonElement>('[data-ai-guide="orders.bulk-import"]')!;
    act(() => target2.click());
    expect(secondClick).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.mist-guide-spotlight')).toBeNull();
  });

  it('exits immediately on Escape and skips missing targets without getting stuck', () => {
    const onClose = vi.fn();
    const steps: AiGuideStep[] = [
      { target: 'missing.step', title: '隐藏按钮', tip: '当前不可见，应自动跳过。' },
      { target: 'visible.step', title: '可见按钮', tip: '自动跳到这一步。' },
    ];

    function SkipDemo() {
      const [index, setIndex] = React.useState(0);
      const [open, setOpen] = React.useState(false);
      const visibleRef = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (visibleRef.current) mockRect(visibleRef.current, { left: 100, top: 100, width: 100, height: 36 });
      }, []);
      return (
        <MistRoot>
          <button type="button" onClick={() => setOpen(true)}>开始</button>
          <Button ref={visibleRef} data-ai-guide="visible.step">可见按钮</Button>
          {open && (
            <AiGuideOverlay
              steps={steps}
              activeIndex={index}
              onStepChange={setIndex}
              onClose={() => {
                setOpen(false);
                onClose();
              }}
            />
          )}
        </MistRoot>
      );
    }

    const host = render(<SkipDemo />);
    const startBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent === '开始')!;
    act(() => startBtn.click());

    // 自动跳过第 1 步不存在目标，直接点亮第 2 步
    expect(host.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('visible.step');

    // 按 Esc 立即退出
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.mist-guide-spotlight')).toBeNull();
  });

  it('closes gracefully when all guide targets are missing', () => {
    const onClose = vi.fn();
    render(
      <MistRoot>
        <AiGuideOverlay
          steps={[{ target: 'nonexistent.btn', title: '不存在', tip: '应自动收尾。' }]}
          activeIndex={0}
          onStepChange={() => {}}
          onClose={onClose}
        />
      </MistRoot>,
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Floating AI Copilot (AssistantDrawer) & Tabs/Segmented guideKey pass-through', () => {
  it('renders non-blocking floating copilot without scrim, shows context summary, collapses to capsule on guide trigger, and allows underlying clicks', () => {
    const onGuideCurrentPage = vi.fn();
    const onStartGuide = vi.fn();
    const onPageClick = vi.fn();
    const onClose = vi.fn();
    const steps: AiGuideStep[] = [
      { target: 'orders.create', title: '新建订单', tip: '点击新建订单草稿。' },
      { target: 'orders.bulk-import', title: '批量导入', tip: '上传模板批量建单。' },
    ];

    const host = render(
      <MistRoot>
        <button type="button" onClick={onPageClick}>底层页面按钮</button>
        <AssistantDrawer
          open
          onClose={onClose}
          onSend={() => {}}
          contextSummary={{ pageLabel: '订单详情', recordLabel: 'SO-F-26-001', roleLabel: '跟单业务员' }}
          onGuideCurrentPage={onGuideCurrentPage}
          onStartGuide={onStartGuide}
          messages={[
            { role: 'assistant', content: <p>已为你整理操作步骤。</p>, guideSteps: steps },
          ]}
        />
      </MistRoot>,
    );

    // 绝不渲染全屏暗色遮罩，底层页面可直接点击
    expect(host.querySelector('.mist-scrim')).toBeNull();
    const dialog = host.querySelector<HTMLElement>('.mist-ai-float[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBe('false');

    const underlying = Array.from(host.querySelectorAll('button')).find(b => b.textContent === '底层页面按钮')!;
    act(() => underlying.click());
    expect(onPageClick).toHaveBeenCalledTimes(1);

    // 上下文感知条正确展示页面、单据与角色
    const ctx = host.querySelector('.mist-ai-context')!;
    expect(ctx.textContent).toContain('订单详情 · SO-F-26-001');
    expect(ctx.textContent).toContain('跟单业务员');

    // 点击回复里的「开启原地光晕引导（2 步）」→ 触发引导且浮窗自动折收为右下角胶囊
    const msgGuideBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('开启原地光晕引导（2 步）'))!;
    expect(msgGuideBtn).toBeDefined();
    act(() => msgGuideBtn.click());
    expect(onStartGuide).toHaveBeenCalledWith(steps);
    expect(host.querySelector('.mist-ai-float')).toBeNull();
    const capsule = host.querySelector<HTMLButtonElement>('.mist-ai-capsule')!;
    expect(capsule).not.toBeNull();

    // 点击胶囊随时重新展开
    act(() => capsule.click());
    expect(host.querySelector('.mist-ai-float')).not.toBeNull();

    // 点击「在当前页引导我」→ 触发引导且浮窗再次自动折收为胶囊
    const currentPageBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('在当前页引导我'))!;
    expect(currentPageBtn).toBeDefined();
    act(() => currentPageBtn.click());
    expect(onGuideCurrentPage).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.mist-ai-capsule')).not.toBeNull();
  });

  it('supports dragging header to move, double-click header to reset, minimize toggle, Escape to close, and closed floatingTrigger', () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();

    // 关闭态常驻微光胶囊
    const closedHost = render(
      <MistRoot>
        <AssistantDrawer
          open={false}
          onClose={onClose}
          onSend={() => {}}
          floatingTrigger
          onOpen={onOpen}
          shortcutHint="⌘J"
          messages={[]}
        />
      </MistRoot>,
    );
    const trigger = closedHost.querySelector<HTMLButtonElement>('.mist-ai-capsule')!;
    expect(trigger).not.toBeNull();
    expect(trigger.textContent).toContain('⌘J');
    act(() => trigger.click());
    expect(onOpen).toHaveBeenCalledTimes(1);

    // 展开态拖动移动 + 双击复位 + Escape 关闭
    const openHost = render(
      <MistRoot>
        <AssistantDrawer open onClose={onClose} onSend={() => {}} messages={[]} />
      </MistRoot>,
    );
    const panel = openHost.querySelector<HTMLElement>('.mist-ai-float')!;
    mockRect(panel, { left: 800, top: 200, width: 400, height: 520 });
    const header = openHost.querySelector<HTMLElement>('.mist-ai-float-h')!;

    act(() => {
      header.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 850, clientY: 220, bubbles: true }));
    });
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 650, clientY: 160, bubbles: true }));
    });
    act(() => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    });
    expect(panel.dataset.positioned).toBe('custom');
    expect(panel.style.left).toBe('600px');
    expect(panel.style.top).toBe('140px');

    // 双击标题栏复位右下角
    act(() => {
      header.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(panel.dataset.positioned).toBeUndefined();

    // 按 Escape 关闭
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('passes data-ai-guide and data-ai-guide-label on Tabs and Segmented options', () => {
    const host = render(
      <MistRoot>
        <Tabs
          value="purchase"
          onChange={() => {}}
          options={[
            { value: 'purchase', label: '采购订单', guideKey: 'procurement.tab.purchase', guideLabel: '采购订单页签' },
            { value: 'rfq', label: '询价单', guideKey: 'procurement.tab.rfq' },
          ]}
        />
        <Segmented
          value="today"
          onChange={() => {}}
          options={[
            { value: 'today', label: '今日', guideKey: 'home.range' },
            { value: 'week', label: '本周' },
          ]}
        />
      </MistRoot>,
    );
    const tab = host.querySelector<HTMLElement>('[data-ai-guide="procurement.tab.purchase"]');
    expect(tab?.getAttribute('role')).toBe('tab');
    expect(tab?.dataset.aiGuideLabel).toBe('采购订单页签');
    expect(host.querySelector('[data-ai-guide="home.range"]')).not.toBeNull();
  });
});
