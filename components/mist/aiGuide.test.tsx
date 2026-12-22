// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AiFloatingTrigger,
  AiGuideOverlay,
  AssistantDrawer,
  Button,
  Checkbox,
  Field,
  MistRoot,
  Segmented,
  Select,
  Slider,
  Tabs,
  VerticalSteps,
  computeGuideCardPosition,
  type AiGuideStep,
} from './index';
import {
  computeFieldGuideKey,
  isGuideElementVisible,
  isStepViewMismatched,
  readGuideElementLabel,
  resolveGuideElement,
} from './AiGuideOverlay';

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

  it('avoids the bottom-right AI capsule safe zone when bottom placement would overlap it', () => {
    // 按钮靠右下：若放 bottom 会撞到右下角小竹胶囊安全区，应自动避让到 top 或安全位置
    const pos = computeGuideCardPosition(
      { left: 1080, top: 540, width: 140, height: 40 },
      { width: 320, height: 168 },
      { width: 1280, height: 800 },
    );
    expect(pos.placement).toBe('top');
    expect(pos.top + 168).toBeLessThanOrEqual(800 - 84);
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

  it('relays seamlessly into modal guide targets (OrderSourceDialog / OrderExcelImportDialog) and suspends without penetration for plain modals', async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const onManualChoose = vi.fn();
    const steps: AiGuideStep[] = [
      { target: 'orders.create', title: '新建销售订单', tip: '点这里选择建单来源。' },
      { target: 'orders.bulk-import', title: '批量导入订单', tip: '点这里上传表格批量建单。' },
    ];

    function ModalRelayDemo() {
      const [index, setIndex] = React.useState(0);
      const [modalMode, setModalMode] = React.useState<'none' | 'source' | 'plain'>('none');
      const createRef = React.useRef<HTMLButtonElement>(null);
      const importRef = React.useRef<HTMLButtonElement>(null);
      const manualRef = React.useRef<HTMLButtonElement>(null);
      const quoteRef = React.useRef<HTMLButtonElement>(null);

      React.useLayoutEffect(() => {
        if (createRef.current) mockRect(createRef.current, { left: 100, top: 80, width: 120, height: 40 });
        if (importRef.current) mockRect(importRef.current, { left: 240, top: 80, width: 120, height: 40 });
      }, []);

      React.useLayoutEffect(() => {
        if (modalMode === 'source') {
          if (manualRef.current) mockRect(manualRef.current, { left: 320, top: 220, width: 260, height: 52 });
          if (quoteRef.current) mockRect(quoteRef.current, { left: 320, top: 288, width: 260, height: 52 });
        }
      }, [modalMode]);

      return (
        <MistRoot>
          <Button ref={createRef} data-ai-guide="orders.create" onClick={() => setModalMode('source')}>新建订单</Button>
          <Button ref={importRef} data-ai-guide="orders.bulk-import">批量导入</Button>
          <button type="button" data-open-plain onClick={() => setModalMode('plain')}>开普通弹窗</button>
          <button type="button" data-close-modal onClick={() => setModalMode('none')}>关弹窗</button>

          {modalMode === 'source' && (
            <div role="dialog" aria-modal="true" className="mist-dialog">
              <button
                ref={manualRef}
                type="button"
                data-ai-guide="order-source.manual"
                data-ai-guide-label="手工新建"
                onClick={() => {
                  onManualChoose();
                  setModalMode('none');
                }}
              >
                手工新建
              </button>
              <button
                ref={quoteRef}
                type="button"
                data-ai-guide="order-source.quotation"
                data-ai-guide-label="从报价转单"
              >
                从报价转单
              </button>
            </div>
          )}

          {modalMode === 'plain' && (
            <div role="dialog" aria-modal="true" className="mist-dialog">
              <p>无引导锚点的普通确认弹窗</p>
            </div>
          )}

          <AiGuideOverlay
            steps={steps}
            activeIndex={index}
            onStepChange={setIndex}
            onClose={onClose}
            advanceDelayMs={150}
          />
        </MistRoot>
      );
    }

    const host = render(<ModalRelayDemo />);
    expect(host.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('orders.create');
    expect(host.querySelector('.mist-guide-glow')).not.toBeNull();

    // 1. 点击「新建订单」弹出 OrderSourceDialog → 自动接力高亮弹窗内「手工新建」，且绝不穿帮推进底层按钮
    act(() => host.querySelector<HTMLButtonElement>('[data-ai-guide="orders.create"]')!.click());
    await act(async () => {
      vi.advanceTimersByTime(220);
      await Promise.resolve();
      vi.advanceTimersByTime(20);
    });
    const modalSpotlight = host.querySelector<HTMLElement>('.mist-guide-spotlight')!;
    expect(modalSpotlight).not.toBeNull();
    expect(modalSpotlight.dataset.aiGuideSpotlight).toBe('order-source.manual');
    expect(modalSpotlight.dataset.aiGuideModal).toBe('true');
    expect(host.querySelector('.mist-guide-banner')?.textContent).toContain('弹窗内接力');

    // 2. 点击弹窗内「手工新建」关闭弹窗 → 真实业务事件触发，底层引导恢复
    act(() => host.querySelector<HTMLButtonElement>('[data-ai-guide="order-source.manual"]')!.click());
    expect(onManualChoose).toHaveBeenCalledTimes(1);
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(20);
    });
    expect(host.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('orders.create');

    // 3. 打开无引导锚点的普通弹窗 → 临时挂起隐藏底层光晕与浮卡，绝不穿帮压在弹窗上
    act(() => host.querySelector<HTMLButtonElement>('[data-open-plain]')!.click());
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(20);
    });
    expect(host.querySelector('.mist-guide-spotlight')).toBeNull();
    expect(host.querySelector('.mist-guide-card')).toBeNull();

    // 挂起期间按 Esc 不误杀底层引导，交由弹窗自身处理
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    // 4. 关闭普通弹窗 → 底层光晕与浮卡平滑恢复
    act(() => host.querySelector<HTMLButtonElement>('[data-close-modal]')!.click());
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(20);
    });
    expect(host.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('orders.create');
  });

  it('relays through OrderExcelImportDialog 3-step targets (template -> upload -> submit) in order', async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const steps: AiGuideStep[] = [
      { target: 'orders.bulk-import', title: '批量导入订单', tip: '点这里打开批量导入弹窗。' },
    ];

    function ImportRelayDemo() {
      const [index, setIndex] = React.useState(0);
      const [openImport, setOpenImport] = React.useState(false);
      const triggerRef = React.useRef<HTMLButtonElement>(null);
      const tplRef = React.useRef<HTMLButtonElement>(null);
      const uploadRef = React.useRef<HTMLDivElement>(null);
      const submitRef = React.useRef<HTMLButtonElement>(null);

      React.useLayoutEffect(() => {
        if (triggerRef.current) mockRect(triggerRef.current, { left: 100, top: 80, width: 120, height: 40 });
      }, []);

      React.useLayoutEffect(() => {
        if (openImport) {
          if (tplRef.current) mockRect(tplRef.current, { left: 120, top: 420, width: 140, height: 36 });
          if (uploadRef.current) mockRect(uploadRef.current, { left: 120, top: 200, width: 520, height: 140 });
          if (submitRef.current) mockRect(submitRef.current, { left: 500, top: 420, width: 120, height: 36 });
        }
      }, [openImport]);

      return (
        <MistRoot>
          <Button ref={triggerRef} data-ai-guide="orders.bulk-import" onClick={() => setOpenImport(true)}>批量导入</Button>
          {openImport && (
            <div role="dialog" aria-modal="true" className="mist-dialog">
              <div ref={uploadRef} data-ai-guide="order-import.upload" data-ai-guide-label="上传订单明细表">上传区</div>
              <button ref={tplRef} type="button" data-ai-guide="order-import.template" data-ai-guide-label="下载标准模板">下载标准模板</button>
              <button ref={submitRef} type="button" data-ai-guide="order-import.submit" data-ai-guide-label="开始导入">开始导入</button>
            </div>
          )}
          <AiGuideOverlay steps={steps} activeIndex={index} onStepChange={setIndex} onClose={onClose} advanceDelayMs={100} />
        </MistRoot>
      );
    }

    const host = render(<ImportRelayDemo />);
    act(() => host.querySelector<HTMLButtonElement>('[data-ai-guide="orders.bulk-import"]')!.click());
    await act(async () => {
      vi.advanceTimersByTime(150);
      await Promise.resolve();
      vi.advanceTimersByTime(20);
    });

    // 即使上传区 DOM 排在模板按钮前面，仍按业务顺序先高亮下载标准模板 -> 上传表格 -> 开始导入
    expect(host.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('order-import.template');

    act(() => host.querySelector<HTMLButtonElement>('[data-ai-guide="order-import.template"]')!.click());
    await act(async () => {
      vi.advanceTimersByTime(120);
      await Promise.resolve();
      vi.advanceTimersByTime(20);
    });
    expect(host.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('order-import.upload');

    act(() => host.querySelector<HTMLElement>('[data-ai-guide="order-import.upload"]')!.click());
    await act(async () => {
      vi.advanceTimersByTime(120);
      await Promise.resolve();
      vi.advanceTimersByTime(20);
    });
    expect(host.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('order-import.submit');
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
        <VerticalSteps
          mode="page"
          current="accounts"
          onSelect={() => {}}
          steps={[
            { id: 'accounts', label: '成员账号' },
            { id: 'seals', label: '公司印章', guideKey: 'admin.section.seals', guideLabel: '印章管理' },
          ]}
        />
      </MistRoot>,
    );
    const tab = host.querySelector<HTMLElement>('[data-ai-guide="procurement.tab.purchase"]');
    expect(tab?.getAttribute('role')).toBe('tab');
    expect(tab?.dataset.aiGuideLabel).toBe('采购订单页签');
    expect(host.querySelector('[data-ai-guide="home.range"]')).not.toBeNull();
    const sealStep = host.querySelector<HTMLElement>('[data-ai-guide="admin.section.seals"]');
    expect(sealStep?.dataset.aiGuideLabel).toBe('印章管理');
  });

  it('dispatches mist:ai-guide-reveal before highlighting nav.* and remeasures rect after expansion', () => {
    vi.useFakeTimers();
    const revealedTargets: string[] = [];
    const onReveal = (event: Event) => {
      const target = (event as CustomEvent<{ target?: string }>).detail?.target;
      if (target) revealedTargets.push(target);
    };
    window.addEventListener('mist:ai-guide-reveal', onReveal);

    let expanded = false;
    function NavRevealDemo() {
      const btnRef = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (!btnRef.current) return;
        btnRef.current.getBoundingClientRect = () => ({
          x: 16,
          y: expanded ? 280 : 120,
          left: 16,
          top: expanded ? 280 : 120,
          width: 180,
          height: 38,
          right: 196,
          bottom: (expanded ? 280 : 120) + 38,
          toJSON: () => ({}),
        });
      }, []);
      return (
        <MistRoot>
          <aside className="mist-side">
            <button ref={btnRef} type="button" className="mist-nav-item" data-ai-guide="nav.customs" data-ai-guide-label="外贸报关">
              外贸报关
            </button>
          </aside>
          <AiGuideOverlay
            steps={[{ target: 'nav.customs', title: '前往外贸报关', tip: '点击左侧菜单进入报关与退税模块。' }]}
            activeIndex={0}
            onStepChange={() => {}}
            onClose={() => {}}
          />
        </MistRoot>
      );
    }

    try {
      const host = render(<NavRevealDemo />);
      act(() => {
        vi.advanceTimersByTime(20);
      });
      expect(revealedTargets).toEqual(['nav.customs']);
      const spotlightBefore = host.querySelector<HTMLElement>('.mist-guide-spotlight')!;
      expect(spotlightBefore).not.toBeNull();
      expect(spotlightBefore.style.top).toBe('114px');

      // 模拟折叠分组展开动画完成后 rect 下移至 280px，重测后光晕应自动贴合 274px (280 - 6)
      expanded = true;
      act(() => {
        vi.advanceTimersByTime(240);
        vi.advanceTimersByTime(30);
      });
      const spotlightAfter = host.querySelector<HTMLElement>('.mist-guide-spotlight')!;
      expect(spotlightAfter.style.top).toBe('274px');
    } finally {
      window.removeEventListener('mist:ai-guide-reveal', onReveal);
    }
  });

  it('keeps AssistantDrawer expanded when onStartGuide or onGuideCurrentPage returns false', () => {
    const steps: AiGuideStep[] = [
      { target: 'orders.create', title: '新建订单', tip: '开始录入销售订单。' },
    ];
    let allowStart = false;
    let allowCurrentPage = false;
    const onStartGuide = vi.fn(() => allowStart);
    const onGuideCurrentPage = vi.fn(() => allowCurrentPage);

    const host = render(
      <MistRoot>
        <AssistantDrawer
          open
          onClose={() => {}}
          onSend={() => {}}
          onStartGuide={onStartGuide}
          onGuideCurrentPage={onGuideCurrentPage}
          messages={[{ role: 'assistant', content: '操作说明', guideSteps: steps }]}
        />
      </MistRoot>,
    );

    const startBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('开启原地光晕引导'))!;
    expect(startBtn).toBeDefined();

    // 回调返回 false 时绝不空关浮窗
    act(() => startBtn.click());
    expect(onStartGuide).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.mist-ai-float')).not.toBeNull();
    expect(host.querySelector('.mist-ai-capsule')).toBeNull();

    const currentPageBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('在当前页引导我'))!;
    act(() => currentPageBtn.click());
    expect(onGuideCurrentPage).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.mist-ai-float')).not.toBeNull();

    // 回调返回 true 时正常折收为微光胶囊
    allowStart = true;
    act(() => startBtn.click());
    expect(host.querySelector('.mist-ai-float')).toBeNull();
    const capsule = host.querySelector<HTMLButtonElement>('.mist-ai-capsule')!;
    expect(capsule).not.toBeNull();

    // 重新展开并验证 onGuideCurrentPage 返回 true 时折收
    act(() => capsule.click());
    allowCurrentPage = true;
    const currentPageBtnAgain = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('在当前页引导我'))!;
    act(() => currentPageBtnAgain.click());
    expect(host.querySelector('.mist-ai-float')).toBeNull();
    expect(host.querySelector('.mist-ai-capsule')).not.toBeNull();
  });

  it('suppresses nav.* spotlight and card while awaitingTarget is true during cross-page mount', () => {
    function Demo({ awaiting }: { awaiting: boolean }) {
      const btnRef = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (btnRef.current) mockRect(btnRef.current, { left: 16, top: 120, width: 180, height: 38 });
      }, []);
      return (
        <MistRoot>
          <aside className="mist-side">
            <button ref={btnRef} type="button" data-ai-guide="nav.development">开发管理</button>
          </aside>
          <AiGuideOverlay
            steps={[{ target: 'nav.development', title: '前往开发管理', tip: '进入开发列表。' }]}
            activeIndex={0}
            awaitingTarget={awaiting}
            onStepChange={() => {}}
            onClose={() => {}}
          />
        </MistRoot>
      );
    }

    const host = render(<Demo awaiting />);
    expect(host.querySelector('.mist-guide-spotlight')).toBeNull();
    expect(host.querySelector('.mist-guide-card')).toBeNull();
  });

  it('W32/W76/W78/W6-C B1: hides capsule on palette, orders scrim (40) < dialog/drawer/palette (42) < capsule/float (43) < menu/notices (44) < cursor (50), preserves scrollbar rule, and avoids mid-word EN truncation in modal relay', () => {
    const patternsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/patterns.css'), 'utf8');
    const componentsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/components.css'), 'utf8');
    expect(patternsCss).toContain('.mist-root:has(> .mist-palette) > .mist-ai-capsule');
    expect(patternsCss).toContain('.mist-root:has(> .mist-palette) > .mist-ai-float');
    expect(patternsCss).not.toContain('.mist-root:has(> .mist-dialog, > .mist-drawer) > .mist-ai-capsule');
    expect(patternsCss).not.toContain('.mist-root:has(> .mist-dialog, > .mist-drawer) > .mist-ai-float');
    expect(patternsCss).not.toMatch(/\.mist-root:has\([^)]*\.mist-dialog[^)]*\)[^{]*opacity\s*:\s*0/);
    expect(patternsCss).toContain('z-index: calc(var(--mist-z-overlay) + 10);');
    expect(patternsCss).not.toContain('z-index: 12002');
    expect(componentsCss).toMatch(/\.mist-scrim\s*\{[^}]*z-index:\s*var\(--mist-z-overlay\)/);
    expect(componentsCss).toMatch(/\.mist-ai-float\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*\+\s*3\)/);
    expect(componentsCss).toMatch(/\.mist-ai-capsule\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*\+\s*3\)/);
    expect(componentsCss).toMatch(/\.mist-palette\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*\+\s*2\)/);
    expect(componentsCss).toMatch(/\.mist-drawer\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*\+\s*2\)/);
    expect(componentsCss).toMatch(/\.mist-dialog\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*\+\s*2\)/);
    expect(componentsCss).toMatch(/\.mist-menu\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*\+\s*4\)/);
    expect(patternsCss).toContain('html, body, .mist-root, .mist-root * { scrollbar-width: none; scrollbar-gutter: auto; }');

    function ModalRelayDemo() {
      const btnRef = React.useRef<HTMLButtonElement>(null);
      const disabledBtnRef = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (btnRef.current) mockRect(btnRef.current, { left: 120, top: 140, width: 220, height: 38 });
        if (disabledBtnRef.current) mockRect(disabledBtnRef.current, { left: 120, top: 200, width: 220, height: 38 });
      }, []);
      return (
        <MistRoot>
          <div role="dialog" aria-modal="true" aria-label="Import modal">
            <button ref={btnRef} type="button" data-ai-guide="custom.modal.submit" data-ai-guide-label="Register customer complaint">
              Register customer complaint
            </button>
            <button
              ref={disabledBtnRef}
              type="button"
              disabled
              data-ai-guide="custom.modal.confirm"
              data-ai-guide-label="Confirm opening receivables import"
              data-ai-guide-disabled-reason="Upload a validated spreadsheet template before confirming import."
            >
              Confirm opening receivables import
            </button>
          </div>
          <AiGuideOverlay
            steps={[{ target: 'background.trigger', title: 'Open modal', tip: 'Click trigger.' }]}
            activeIndex={0}
            onStepChange={() => {}}
            onClose={() => {}}
          />
        </MistRoot>
      );
    }

    const host = render(<ModalRelayDemo />);
    const titleEl = host.querySelector('.mist-guide-title');
    expect(titleEl?.textContent?.trim()).toBe('Register customer complaint');

    const nextBtn = Array.from(host.querySelectorAll('.mist-guide-card button')).find(b => b.textContent?.trim() === '下一步');
    expect(nextBtn).toBeDefined();
    act(() => nextBtn!.click());
    expect(host.querySelector('.mist-guide-title')?.textContent?.trim()).toBe('Confirm opening receivables import');
    expect(host.querySelector('.mist-guide-tip')?.textContent?.trim()).toBe(
      'Upload a validated spreadsheet template before confirming import.',
    );
  });

  it('W44: suppresses non-nav stale bubbles during awaitingTarget cross-page transition and resumes once target view mounts', () => {
    let setState!: React.Dispatch<React.SetStateAction<{
      awaiting: boolean;
      currentView: string;
      steps: AiGuideStep[];
      activeIndex: number;
      showNewTarget: boolean;
    }>>;

    function CrossPageDemo() {
      const [state, _setState] = React.useState({
        awaiting: false,
        currentView: 'orders',
        steps: [
          { target: 'orders.tab.garment', title: '切换成衣订单', tip: '旧页非 nav 锚点。', view: 'orders' },
          { target: 'shipments.plans.create', title: '新建出运计划', tip: '目标页异步挂载锚点。', view: 'shipments:plans' },
        ] as AiGuideStep[],
        activeIndex: 0,
        showNewTarget: false,
      });
      setState = _setState;
      const oldBtnRef = React.useRef<HTMLButtonElement>(null);
      const newBtnRef = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (oldBtnRef.current) mockRect(oldBtnRef.current, { left: 100, top: 80, width: 120, height: 36 });
        if (newBtnRef.current) mockRect(newBtnRef.current, { left: 220, top: 120, width: 140, height: 36 });
      });
      return (
        <MistRoot>
          <button ref={oldBtnRef} type="button" data-ai-guide="orders.tab.garment">成衣订单</button>
          {state.showNewTarget && (
            <button ref={newBtnRef} type="button" data-ai-guide="shipments.plans.create">新建出运计划</button>
          )}
          <AiGuideOverlay
            steps={state.steps}
            activeIndex={state.activeIndex}
            awaitingTarget={state.awaiting}
            currentView={state.currentView}
            onStepChange={() => {}}
            onClose={() => {}}
          />
        </MistRoot>
      );
    }

    const host = render(<CrossPageDemo />);
    // 1. Initially visible on orders page
    expect(host.querySelector('.mist-guide-spotlight')?.getAttribute('data-ai-guide-spotlight')).toBe('orders.tab.garment');
    expect(host.querySelector('.mist-guide-card')).not.toBeNull();

    // 2. User navigates to shipments:plans while old button is still in DOM and awaitingTarget flips true -> must NOT flash stale bubble
    act(() => {
      setState(prev => ({ ...prev, awaiting: true, currentView: 'shipments:plans' }));
    });
    expect(host.querySelector('.mist-guide-spotlight')).toBeNull();
    expect(host.querySelector('.mist-guide-card')).toBeNull();

    // 3. Even without currentView mismatch (no view on step), stale carryover of the already-shown step while awaitingTarget=true must be suppressed
    act(() => {
      setState(prev => ({
        ...prev,
        awaiting: true,
        currentView: 'orders',
        steps: [
          { target: 'orders.tab.garment', title: '切换成衣订单', tip: '旧页非 nav 锚点。', view: 'orders' },
          { target: 'shipments.plans.create', title: '新建出运计划', tip: '目标页异步挂载锚点。', view: 'shipments:plans' },
        ],
        activeIndex: 0,
      }));
    });
    expect(host.querySelector('.mist-guide-spotlight')).toBeNull();
    expect(host.querySelector('.mist-guide-card')).toBeNull();

    // 4. Advance to new page step (index 1, view: shipments:plans) and mount async target -> highlights cleanly even while awaitingTarget=true
    act(() => {
      setState(prev => ({
        ...prev,
        awaiting: true,
        currentView: 'shipments:plans',
        activeIndex: 1,
        showNewTarget: true,
      }));
    });
    expect(host.querySelector('.mist-guide-spotlight')?.getAttribute('data-ai-guide-spotlight')).toBe('shipments.plans.create');
    expect(host.querySelector('.mist-guide-title')?.textContent?.trim()).toBe('新建出运计划');
  });

  it('W58 P0-2: highlights the visible .mist-check container for opacity:0 native checkbox controls', () => {
    function CheckboxSpotlightDemo() {
      const wrapRef = React.useRef<HTMLDivElement>(null);
      React.useLayoutEffect(() => {
        const label = wrapRef.current?.querySelector<HTMLElement>('.mist-check');
        const input = wrapRef.current?.querySelector<HTMLInputElement>('.mist-check input[type="checkbox"]');
        if (label) mockRect(label, { left: 160, top: 140, width: 118, height: 28 });
        if (input) {
          input.style.opacity = '0';
          mockRect(input, { left: 160, top: 140, width: 1, height: 1 });
        }
      }, []);
      return (
        <MistRoot>
          <div ref={wrapRef}>
            <Checkbox label="含税报价" checked={false} onChange={() => {}} />
          </div>
          <AiGuideOverlay
            steps={[{ target: 'field:含税报价', title: '勾选含税报价', tip: '确认是否含税' }]}
            activeIndex={0}
            onStepChange={() => {}}
            onClose={() => {}}
          />
        </MistRoot>
      );
    }

    const host = render(<CheckboxSpotlightDemo />);
    const spotlight = host.querySelector<HTMLElement>('.mist-guide-spotlight');
    expect(spotlight).not.toBeNull();
    expect(spotlight?.getAttribute('data-ai-guide-spotlight')).toBe('field:含税报价');
    // Spotlight wraps the visible .mist-check label (118 + padding > 100), not the 1x1 hidden checkbox
    expect(parseFloat(spotlight?.style.width || '0')).toBeGreaterThan(100);
  });

  it('W58 P0-3: displays error agent bar with clear Chinese message, Retry and Exit actions when agentStatus is error', () => {
    const onRetry = vi.fn();
    const onClose = vi.fn();
    const host = render(
      <MistRoot>
        <AiGuideOverlay
          steps={[{ target: 'orders.create', title: '新建订单', tip: '点击新建' }]}
          activeIndex={0}
          onStepChange={() => {}}
          onClose={onClose}
          onRetryAgent={onRetry}
          agentMode
          agentStatus="error"
          agentStatusText="界面未出现下一步控件，请核对当前表单后继续或重试"
        />
      </MistRoot>,
    );

    const bar = host.querySelector<HTMLElement>('.mist-ui-agent-bar');
    expect(bar).not.toBeNull();
    expect(bar?.getAttribute('data-status')).toBe('error');
    expect(bar?.textContent).toContain('界面未出现下一步控件，请核对当前表单后继续或重试');

    const retryBtn = Array.from(bar!.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === '重试');
    const exitBtn = Array.from(bar!.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === '退出');
    expect(retryBtn).toBeTruthy();
    expect(exitBtn).toBeTruthy();

    act(() => retryBtn!.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
    act(() => exitBtn!.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('W58 Dim-3 P0: yields Escape in AiGuideOverlay when a modal or visible dropdown is open', () => {
    const onClose = vi.fn();
    function EscapeGuardDemo({ showDropdown, showModal }: { showDropdown: boolean; showModal: boolean }) {
      const btnRef = React.useRef<HTMLButtonElement>(null);
      const dropRef = React.useRef<HTMLDivElement>(null);
      const modalRef = React.useRef<HTMLDivElement>(null);
      React.useLayoutEffect(() => {
        if (btnRef.current) mockRect(btnRef.current, { left: 100, top: 80, width: 120, height: 36 });
        if (dropRef.current) mockRect(dropRef.current, { left: 100, top: 120, width: 160, height: 120 });
        if (modalRef.current) mockRect(modalRef.current, { left: 200, top: 100, width: 420, height: 300 });
      });
      return (
        <MistRoot>
          <button ref={btnRef} type="button" data-ai-guide="orders.create">新建订单</button>
          {showDropdown ? <div ref={dropRef} role="listbox" className="mist-select-pop">选项 A</div> : null}
          {showModal ? <div ref={modalRef} role="dialog" aria-modal="true"><button type="button">弹窗内按钮</button></div> : null}
          <AiGuideOverlay
            steps={[{ target: 'orders.create', title: '新建订单', tip: '点此新建' }]}
            activeIndex={0}
            onStepChange={() => {}}
            onClose={onClose}
            agentMode
            agentStatus="running"
            agentStatusText="正在演示"
          />
        </MistRoot>
      );
    }

    // 1. Visible dropdown open -> Escape MUST NOT close guide
    const host1 = render(<EscapeGuardDemo showDropdown showModal={false} />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
    host1.remove();
    cleanups.pop()?.();

    // 2a. Non-agent guide with modal dialog open -> Escape MUST NOT close guide (yields to modal)
    function NonAgentModalDemo() {
      const btnRef = React.useRef<HTMLButtonElement>(null);
      const modalRef = React.useRef<HTMLDivElement>(null);
      React.useLayoutEffect(() => {
        if (btnRef.current) mockRect(btnRef.current, { left: 100, top: 80, width: 120, height: 36 });
        if (modalRef.current) mockRect(modalRef.current, { left: 200, top: 100, width: 420, height: 300 });
      });
      return (
        <MistRoot>
          <button ref={btnRef} type="button" data-ai-guide="orders.create">新建订单</button>
          <div ref={modalRef} role="dialog" aria-modal="true"><button type="button">弹窗内按钮</button></div>
          <AiGuideOverlay
            steps={[{ target: 'orders.create', title: '新建订单', tip: '点此新建' }]}
            activeIndex={0}
            onStepChange={() => {}}
            onClose={onClose}
          />
        </MistRoot>
      );
    }
    const host2a = render(<NonAgentModalDemo />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
    host2a.remove();
    cleanups.pop()?.();

    // 2b. W6-B P1-1: agentMode running bar + modal open -> Escape prioritizes stopping/taking over agent bar without closing modal
    const host2b = render(<EscapeGuardDemo showDropdown={false} showModal />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    onClose.mockClear();
    host2b.remove();
    cleanups.pop()?.();

    // 3. No dropdown/modal open -> Escape cleanly closes guide
    render(<EscapeGuardDemo showDropdown={false} showModal={false} />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('W58 Dim-3 P0/P1: AssistantDrawer yields Escape to open modals/dropdowns and restores trigger focus on close and minimize', () => {
    const onClose = vi.fn();
    let setDrawerState!: React.Dispatch<React.SetStateAction<{ open: boolean; minimized: boolean; showModal: boolean; showMenu: boolean }>>;

    function DrawerHarness() {
      const [state, _setState] = React.useState({ open: false, minimized: false, showModal: false, showMenu: false });
      setDrawerState = _setState;
      return (
        <MistRoot>
          <button
            type="button"
            data-testid="launch-btn"
            onClick={() => _setState(s => ({ ...s, open: true, minimized: false }))}
          >
            打开小竹
          </button>
          {state.showModal ? <div role="dialog" aria-modal="true"><button type="button">确认弹窗</button></div> : null}
          {state.showMenu ? <div role="menu" className="mist-dropdown-menu"><button type="button">菜单项</button></div> : null}
          <AssistantDrawer
            open={state.open}
            minimized={state.minimized}
            onClose={() => {
              onClose();
              _setState(s => ({ ...s, open: false }));
            }}
            messages={[]}
            onSend={() => {}}
          />
        </MistRoot>
      );
    }

    const host = render(<DrawerHarness />);
    const triggerBtn = host.querySelector<HTMLButtonElement>('[data-testid="launch-btn"]')!;
    act(() => {
      triggerBtn.focus();
      triggerBtn.click();
    });
    const textarea = document.body.querySelector<HTMLTextAreaElement>('.mist-ai-float textarea');
    expect(document.activeElement).toBe(textarea);

    // Modal open -> Escape must yield and not close AssistantDrawer
    act(() => setDrawerState(s => ({ ...s, showModal: true })));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    // Dropdown menu open -> Escape must yield
    act(() => setDrawerState(s => ({ ...s, showModal: false, showMenu: true })));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    // Minimizing restores focus back to the trigger button
    act(() => setDrawerState(s => ({ ...s, showMenu: false, minimized: true })));
    expect(document.activeElement).toBe(triggerBtn);

    // Expanding again and closing with Escape (no modal/dropdown) closes drawer and restores focus
    act(() => setDrawerState(s => ({ ...s, minimized: false })));
    expect(document.activeElement).toBe(document.body.querySelector('.mist-ai-float textarea'));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(triggerBtn);
  });

  it('W66 P1-7: skips IME composing and editable targets on Space/Enter while still advancing on buttons', async () => {
    vi.useFakeTimers();
    const onStepChange = vi.fn();
    const steps: AiGuideStep[] = [
      { target: 'form.input', title: '填写备注', tip: '输入说明文字。' },
      { target: 'form.submit', title: '提交', tip: '确认提交。' },
    ];
    function EditableGuideDemo({ activeIndex, target }: { activeIndex: number; target: 'input' | 'textarea' | 'contenteditable' | 'button' }) {
      const ref = React.useRef<any>(null);
      React.useLayoutEffect(() => {
        if (ref.current) mockRect(ref.current, { left: 100, top: 100, width: 160, height: 36 });
      });
      return (
        <MistRoot>
          {target === 'input' && <input ref={ref} data-ai-guide="form.input" />}
          {target === 'textarea' && <textarea ref={ref} data-ai-guide="form.input" />}
          {target === 'contenteditable' && <div ref={ref} data-ai-guide="form.input" contentEditable="true" suppressContentEditableWarning>note</div>}
          {target === 'button' && <button ref={ref} type="button" data-ai-guide="form.input">下一步</button>}
          <button type="button" data-ai-guide="form.submit" ref={el => { if (el) mockRect(el, { left: 300, top: 100, width: 100, height: 36 }); }}>提交</button>
          <AiGuideOverlay steps={steps} activeIndex={activeIndex} onStepChange={onStepChange} onClose={() => {}} advanceDelayMs={50} />
        </MistRoot>
      );
    }

    for (const kind of ['input', 'textarea', 'contenteditable'] as const) {
      const host = render(<EditableGuideDemo activeIndex={0} target={kind} />);
      const el = host.querySelector<HTMLElement>('[data-ai-guide="form.input"]')!;
      act(() => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        vi.advanceTimersByTime(100);
      });
      expect(onStepChange).not.toHaveBeenCalled();
    }

    const hostBtn = render(<EditableGuideDemo activeIndex={0} target="button" />);
    const btn = hostBtn.querySelector<HTMLButtonElement>('[data-ai-guide="form.input"]')!;
    act(() => {
      const composing = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true });
      btn.dispatchEvent(composing);
      const ime229 = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
      Object.defineProperty(ime229, 'keyCode', { value: 229 });
      btn.dispatchEvent(ime229);
      vi.advanceTimersByTime(100);
    });
    expect(onStepChange).not.toHaveBeenCalled();

    act(() => {
      btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      vi.advanceTimersByTime(100);
    });
    expect(onStepChange).toHaveBeenCalledWith(1);
  });

  it('W66 P1-8: clears pending confirmGateTimer when step changes during waiting_confirm', () => {
    vi.useFakeTimers();
    const onConfirmGateComplete = vi.fn();
    const steps: AiGuideStep[] = [
      { target: 'step.one', title: '确认一', tip: '确认操作。' },
      { target: 'step.two', title: '确认二', tip: '下一步。' },
    ];
    let setIdx!: (i: number) => void;
    function GateDemo() {
      const [idx, _setIdx] = React.useState(0);
      setIdx = _setIdx;
      return (
        <MistRoot>
          <button type="button" data-ai-guide="step.one" ref={el => { if (el) mockRect(el, { left: 100, top: 100, width: 100, height: 36 }); }}>一</button>
          <button type="button" data-ai-guide="step.two" ref={el => { if (el) mockRect(el, { left: 260, top: 100, width: 100, height: 36 }); }}>二</button>
          <AiGuideOverlay
            steps={steps}
            activeIndex={idx}
            onStepChange={_setIdx}
            onClose={() => {}}
            agentMode
            agentStatus="waiting_confirm"
            advanceDelayMs={180}
            onConfirmGateComplete={onConfirmGateComplete}
          />
        </MistRoot>
      );
    }
    const host = render(<GateDemo />);
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-ai-guide="step.one"]')!.click();
      vi.advanceTimersByTime(50);
    });
    act(() => {
      setIdx(1);
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onConfirmGateComplete).not.toHaveBeenCalled();
  });

  it('W66 P1-8: resets closedForStepsRef when re-opening the same steps array reference', () => {
    const onClose = vi.fn();
    const steps: AiGuideStep[] = [
      { target: 'missing.a', title: '缺失 A', tip: '无元素' },
      { target: 'missing.b', title: '缺失 B', tip: '无元素' },
    ];
    let setIdx!: (i: number) => void;
    function ReopenDemo() {
      const [idx, _setIdx] = React.useState(0);
      setIdx = _setIdx;
      return (
        <MistRoot>
          <AiGuideOverlay steps={steps} activeIndex={idx} onStepChange={_setIdx} onClose={onClose} waitTimeoutMs={0} />
        </MistRoot>
      );
    }
    render(<ReopenDemo />);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Close via activeIndex = -1, then re-open with the exact same `steps` array reference
    act(() => setIdx(-1));
    act(() => setIdx(0));
    expect(onClose).toHaveBeenCalledTimes(2);

    // Restart from a later index back to 0 with the same `steps` reference
    act(() => setIdx(1));
    act(() => setIdx(0));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('W66 P2-16: throttles MutationObserver callbacks via rAF and cancels pending rAF on cleanup', () => {
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let seq = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      const id = seq++;
      rafCallbacks.set(id, cb);
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => {
      rafCallbacks.delete(id);
    });
    const observers: Array<{ trigger: () => void; disconnected: boolean }> = [];
    const OriginalMO = globalThis.MutationObserver;
    class MockMO {
      entry: { trigger: () => void; disconnected: boolean };
      constructor(cb: MutationCallback) {
        this.entry = { trigger: () => cb([], this as unknown as MutationObserver), disconnected: false };
        observers.push(this.entry);
      }
      observe() {}
      disconnect() { this.entry.disconnected = true; }
      takeRecords() { return []; }
    }
    (globalThis as any).MutationObserver = MockMO;
    try {
      const host = render(
        <MistRoot>
          <button type="button" data-ai-guide="obs.target" ref={el => { if (el) mockRect(el, { left: 80, top: 80, width: 120, height: 36 }); }}>目标</button>
          <AiGuideOverlay steps={[{ target: 'obs.target', title: '目标', tip: '提示' }]} activeIndex={0} onStepChange={() => {}} onClose={() => {}} />
        </MistRoot>,
      );
      expect(host.querySelector('.mist-guide-spotlight')).not.toBeNull();
      const activeObservers = observers.filter(o => !o.disconnected);
      expect(activeObservers.length).toBeGreaterThan(0);
      const beforeRaf = rafSpy.mock.calls.length;
      // Multiple mutation bursts should schedule at most one rAF per active observer
      for (let i = 0; i < 5; i++) activeObservers.forEach(o => o.trigger());
      expect(rafSpy.mock.calls.length - beforeRaf).toBe(activeObservers.length);
      const pendingIds = Array.from(rafCallbacks.keys());
      expect(pendingIds.length).toBeGreaterThan(0);

      // Unmounting cancels the pending rAFs
      cleanups.pop()!();
      for (const id of pendingIds) expect(cancelSpy).toHaveBeenCalledWith(id);
    } finally {
      (globalThis as any).MutationObserver = OriginalMO;
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it('W66 P1-9 & P2-19: cleans up AssistantDrawer drag listeners on minimize/unmount and surfaces clipboard copy failure', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const originalClipboard = navigator.clipboard;
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    try {
      let setMinimized!: (v: boolean) => void;
      function DragDemo() {
        const [minimized, _setMinimized] = React.useState(false);
        setMinimized = _setMinimized;
        return (
          <MistRoot>
            <AssistantDrawer
              open
              minimized={minimized}
              onClose={() => {}}
              onSend={() => {}}
              messages={[{ role: 'assistant', content: '测试回复内容' }]}
            />
          </MistRoot>
        );
      }

      render(<DragDemo />);
      const header = document.body.querySelector<HTMLDivElement>('.mist-ai-float-h')!;
      act(() => {
        header.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 200 }));
      });
      act(() => setMinimized(true));
      expect(removeSpy).toHaveBeenCalledWith('pointermove', expect.any(Function));
      expect(removeSpy).toHaveBeenCalledWith('pointerup', expect.any(Function));
      expect(removeSpy).toHaveBeenCalledWith('pointercancel', expect.any(Function));

      removeSpy.mockClear();
      act(() => setMinimized(false));
      const copyBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.mist-msg-acts button')).find(b => b.textContent?.includes('复制'))!;
      await act(async () => {
        copyBtn.click();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(document.body.querySelector('.mist-ai-voice-notice')?.textContent).toContain('复制失败');

      const header2 = document.body.querySelector<HTMLDivElement>('.mist-ai-float-h')!;
      act(() => {
        header2.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 200 }));
      });
      cleanups.pop()!();
      expect(removeSpy).toHaveBeenCalledWith('pointermove', expect.any(Function));
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard });
      removeSpy.mockRestore();
    }
  });

  it('W76 P1-11: does not let static inline role="listbox"/role="menu" block Escape while floating portals still do', () => {
    const onGuideClose = vi.fn();
    const onDrawerClose = vi.fn();

    function StaticListboxDemo() {
      const btnRef = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (btnRef.current) mockRect(btnRef.current, { left: 80, top: 80, width: 120, height: 36 });
      });
      return (
        <MistRoot>
          <button ref={btnRef} type="button" data-ai-guide="register.company">公司名称</button>
          <div className="mist-register-results" role="listbox" aria-label="匹配的公司">
            <button type="button" role="option" aria-selected="false">竹影纺织</button>
          </div>
          <AiGuideOverlay
            steps={[{ target: 'register.company', title: '公司', tip: '选择公司' }]}
            activeIndex={0}
            onStepChange={() => {}}
            onClose={onGuideClose}
            agentMode
            agentStatus="running"
            agentStatusText="演示中"
          />
        </MistRoot>
      );
    }

    const host1 = render(<StaticListboxDemo />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onGuideClose).toHaveBeenCalledTimes(1);
    host1.remove();
    cleanups.pop()?.();

    function DrawerWithInlineAndPortal() {
      const [showPortal, setShowPortal] = React.useState(true);
      return (
        <MistRoot>
          <div className="mist-register-results" role="listbox" aria-label="匹配的公司">
            <button type="button" role="option" aria-selected="false">竹影纺织</button>
          </div>
          {showPortal && (
            <div className="mist-menu mist-select-menu" role="listbox" aria-label="下拉">
              <button type="button" role="option" aria-selected="false">选项</button>
            </div>
          )}
          <button type="button" data-testid="hide-portal" onClick={() => setShowPortal(false)}>关菜单</button>
          <AssistantDrawer open onClose={onDrawerClose} messages={[]} onSend={() => {}} />
        </MistRoot>
      );
    }

    const host2 = render(<DrawerWithInlineAndPortal />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onDrawerClose).not.toHaveBeenCalled();

    const staticOpt = host2.querySelector<HTMLButtonElement>('.mist-register-results [role="option"]')!;
    act(() => {
      host2.querySelector<HTMLButtonElement>('[data-testid="hide-portal"]')!.click();
    });
    act(() => {
      staticOpt.focus();
      staticOpt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onDrawerClose).toHaveBeenCalledTimes(1);
  });

  it('W153: blocks Escape when unclassed fixed/absolute role="listbox" or role="menu" is visible', () => {
    const onDrawerClose = vi.fn();
    function FloatingRoleDemo() {
      const [mode, setMode] = React.useState<'listbox' | 'menu' | 'none'>('listbox');
      return (
        <MistRoot>
          {mode === 'listbox' && (
            <div role="listbox" aria-label="自定义浮层" style={{ position: 'fixed', top: 20, left: 20 }}>
              <button type="button" role="option" aria-selected="false">项 A</button>
            </div>
          )}
          {mode === 'menu' && (
            <div role="menu" aria-label="自定义菜单" style={{ position: 'absolute', top: 20, left: 20 }}>
              <button type="button" role="menuitem">操作 A</button>
            </div>
          )}
          <button type="button" data-testid="to-menu" onClick={() => setMode('menu')}>切菜单</button>
          <button type="button" data-testid="to-none" onClick={() => setMode('none')}>关闭浮层</button>
          <AssistantDrawer open onClose={onDrawerClose} messages={[]} onSend={() => {}} />
        </MistRoot>
      );
    }

    const host = render(<FloatingRoleDemo />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onDrawerClose).not.toHaveBeenCalled();

    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="to-menu"]')!.click();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onDrawerClose).not.toHaveBeenCalled();

    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="to-none"]')!.click();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onDrawerClose).toHaveBeenCalledTimes(1);
  });

  it('W153: ignores hidden unclassed absolute role="listbox" (aria-hidden, opacity: 0, display: none ancestor)', () => {
    const onDrawerClose = vi.fn();
    function HiddenRoleDemo() {
      const [mode, setMode] = React.useState<'aria-hidden' | 'opacity-zero' | 'display-none'>('aria-hidden');
      return (
        <MistRoot>
          {mode === 'aria-hidden' && (
            <div aria-hidden="true">
              <div role="listbox" aria-label="隐藏浮层" style={{ position: 'absolute', top: 10, left: 10 }}>
                <button type="button" role="option" aria-selected="false">项 A</button>
              </div>
            </div>
          )}
          {mode === 'opacity-zero' && (
            <div style={{ opacity: 0 }}>
              <div role="listbox" aria-label="透明浮层" style={{ position: 'absolute', top: 10, left: 10 }}>
                <button type="button" role="option" aria-selected="false">项 B</button>
              </div>
            </div>
          )}
          {mode === 'display-none' && (
            <div style={{ display: 'none' }}>
              <div role="listbox" aria-label="不可见浮层" style={{ position: 'absolute', top: 10, left: 10 }}>
                <button type="button" role="option" aria-selected="false">项 C</button>
              </div>
            </div>
          )}
          <button type="button" data-testid="to-opacity" onClick={() => setMode('opacity-zero')}>透明</button>
          <button type="button" data-testid="to-display" onClick={() => setMode('display-none')}>隐藏</button>
          <AssistantDrawer open onClose={onDrawerClose} messages={[]} onSend={() => {}} />
        </MistRoot>
      );
    }

    const host = render(<HiddenRoleDemo />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onDrawerClose).toHaveBeenCalledTimes(1);

    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="to-opacity"]')!.click();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onDrawerClose).toHaveBeenCalledTimes(2);

    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="to-display"]')!.click();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onDrawerClose).toHaveBeenCalledTimes(3);
  });

  it('W76 P1-10: tracks .mist-form-dock height even when the dock mounts after AiFloatingTrigger', async () => {
    let setShowDock!: React.Dispatch<React.SetStateAction<boolean>>;
    function LateDockDemo() {
      const [showDock, _setShowDock] = React.useState(false);
      setShowDock = _setShowDock;
      return (
        <MistRoot>
          <AiFloatingTrigger onClick={() => {}} />
          {showDock && (
            <div
              className="mist-form-dock"
              ref={el => {
                if (el) mockRect(el, { left: 0, top: 800, width: 1200, height: 64 });
              }}
            >
              <button type="button">保存</button>
            </div>
          )}
        </MistRoot>
      );
    }

    const host = render(<LateDockDemo />);
    const rootEl = host.querySelector<HTMLElement>('.mist-root')!;
    expect(rootEl.style.getPropertyValue('--mist-form-footer-height')).toBe('');

    act(() => { setShowDock(true); });
    expect(rootEl.querySelector('.mist-form-dock')).not.toBeNull();
    await act(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    expect(rootEl.style.getPropertyValue('--mist-form-footer-height')).toBe('64px');

    act(() => { setShowDock(false); });
    expect(rootEl.querySelector('.mist-form-dock')).toBeNull();
    await act(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    expect(rootEl.style.getPropertyValue('--mist-form-footer-height')).toBe('');
  });

  it('W122 NIT-3: disables suggestion and guide triggers while busy, and disables guide triggers while guideBusy', () => {
    const onSend = vi.fn();
    const onStartGuide = vi.fn();
    const onGuideCurrentPage = vi.fn();
    const steps: AiGuideStep[] = [{ target: 'orders.create', title: '新建订单', tip: '点击按钮' }];
    const messages = [{ role: 'assistant' as const, content: '可以这样办理', guideSteps: steps }];

    const busyHost = render(
      <MistRoot>
        <AssistantDrawer
          open
          onClose={() => {}}
          messages={messages}
          onSend={onSend}
          suggestions={['哪些订单逾期']}
          onStartGuide={onStartGuide}
          onGuideCurrentPage={onGuideCurrentPage}
          busy
        />
      </MistRoot>,
    );
    const suggBtnBusy = busyHost.querySelector<HTMLButtonElement>('.mist-sugg button')!;
    const guidePageBtnBusy = busyHost.querySelector<HTMLButtonElement>('.mist-ai-guide-trigger')!;
    const msgGuideBtnBusy = Array.from(busyHost.querySelectorAll<HTMLButtonElement>('.mist-msg-acts button'))
      .find(b => b.textContent?.includes('开启原地光晕引导'))!;
    expect(suggBtnBusy.disabled).toBe(true);
    expect(guidePageBtnBusy.disabled).toBe(true);
    expect(msgGuideBtnBusy.disabled).toBe(true);
    act(() => {
      suggBtnBusy.click();
      guidePageBtnBusy.click();
      msgGuideBtnBusy.click();
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(onGuideCurrentPage).not.toHaveBeenCalled();
    expect(onStartGuide).not.toHaveBeenCalled();

    const guideBusyHost = render(
      <MistRoot>
        <AssistantDrawer
          open
          onClose={() => {}}
          messages={messages}
          onSend={onSend}
          suggestions={['哪些订单逾期']}
          onStartGuide={onStartGuide}
          onGuideCurrentPage={onGuideCurrentPage}
          guideBusy
        />
      </MistRoot>,
    );
    const suggBtnIdle = guideBusyHost.querySelector<HTMLButtonElement>('.mist-sugg button')!;
    const guidePageBtnGuideBusy = guideBusyHost.querySelector<HTMLButtonElement>('.mist-ai-guide-trigger')!;
    const msgGuideBtnGuideBusy = Array.from(guideBusyHost.querySelectorAll<HTMLButtonElement>('.mist-msg-acts button'))
      .find(b => b.textContent?.includes('开启原地光晕引导'))!;
    expect(suggBtnIdle.disabled).toBe(false);
    expect(guidePageBtnGuideBusy.disabled).toBe(true);
    expect(msgGuideBtnGuideBusy.disabled).toBe(true);
  });

  it('W156: aligns AiGuideOverlay Escape guard with floating role overlays, aria-hidden subtrees, static listbox, and visible .mist-tip', () => {
    const onGuideClose = vi.fn();
    const onTakeover = vi.fn();
    const onDrawerClose = vi.fn();

    type Mode =
      | 'fixed-listbox'
      | 'absolute-menu'
      | 'aria-hidden-menu'
      | 'aria-hidden-listbox'
      | 'static-listbox'
      | 'tooltip';

    function GuideOverlayEscDemo() {
      const [mode, setMode] = React.useState<Mode>('fixed-listbox');
      const btnRef = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (btnRef.current) mockRect(btnRef.current, { left: 80, top: 80, width: 120, height: 36 });
      });
      return (
        <MistRoot>
          <button ref={btnRef} type="button" data-ai-guide="orders.create">新建订单</button>
          {mode === 'fixed-listbox' && (
            <div role="listbox" aria-label="自定义浮层" style={{ position: 'fixed', top: 20, left: 20 }}>
              <button type="button" role="option" aria-selected="false">项 A</button>
            </div>
          )}
          {mode === 'absolute-menu' && (
            <div role="menu" aria-label="自定义菜单" style={{ position: 'absolute', top: 20, left: 20 }}>
              <button type="button" role="menuitem">操作 A</button>
            </div>
          )}
          {mode === 'aria-hidden-menu' && (
            <div aria-hidden="true">
              <div className="mist-menu" role="menu" aria-label="隐藏菜单" style={{ position: 'fixed', top: 20, left: 20 }}>
                <button type="button" role="menuitem">隐藏操作</button>
              </div>
            </div>
          )}
          {mode === 'aria-hidden-listbox' && (
            <div aria-hidden="true">
              <div role="listbox" aria-label="隐藏列表" style={{ position: 'absolute', top: 20, left: 20 }}>
                <button type="button" role="option" aria-selected="false">隐藏项</button>
              </div>
            </div>
          )}
          {mode === 'static-listbox' && (
            <div className="mist-register-results" role="listbox" aria-label="静态匹配结果" style={{ position: 'static' }}>
              <button type="button" role="option" aria-selected="false">竹影纺织</button>
            </div>
          )}
          {mode === 'tooltip' && (
            <span role="tooltip" aria-hidden="true" className="mist-tip" data-placement="top" style={{ left: 100, top: 60 }}>
              按钮禁用原因
            </span>
          )}
          <button type="button" data-testid="set-mode" onClick={() => setMode('absolute-menu')} />
          <button type="button" data-testid="mode-aria-menu" onClick={() => setMode('aria-hidden-menu')} />
          <button type="button" data-testid="mode-aria-listbox" onClick={() => setMode('aria-hidden-listbox')} />
          <button type="button" data-testid="mode-static" onClick={() => setMode('static-listbox')} />
          <button type="button" data-testid="mode-tooltip" onClick={() => setMode('tooltip')} />
          <AiGuideOverlay
            steps={[{ target: 'orders.create', title: '新建订单', tip: '点这里' }]}
            activeIndex={0}
            onStepChange={() => {}}
            onClose={onGuideClose}
            agentMode
            agentStatus="running"
            agentStatusText="演示中"
            onTakeoverAgent={onTakeover}
          />
        </MistRoot>
      );
    }

    const host = render(<GuideOverlayEscDemo />);
    const pressEsc = () => {
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
    };

    // 1. 无类名 position: fixed [role="listbox"] 阻断 Esc
    pressEsc();
    expect(onTakeover).not.toHaveBeenCalled();
    expect(onGuideClose).not.toHaveBeenCalled();

    // 2. 无类名 position: absolute [role="menu"] 阻断 Esc
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="set-mode"]')!.click());
    pressEsc();
    expect(onTakeover).not.toHaveBeenCalled();
    expect(onGuideClose).not.toHaveBeenCalled();

    // 3. 可见 .mist-tip（自带 aria-hidden="true"）阻断 Esc，不误触发 onTakeoverAgent 或关闭引导
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="mode-tooltip"]')!.click());
    pressEsc();
    expect(onTakeover).not.toHaveBeenCalled();
    expect(onGuideClose).not.toHaveBeenCalled();

    // 4. aria-hidden="true" 子树内的 .mist-menu 不阻断 Esc
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="mode-aria-menu"]')!.click());
    pressEsc();
    expect(onTakeover).toHaveBeenCalledTimes(1);

    // 5. aria-hidden="true" 子树内的 [role="listbox"] 不阻断 Esc
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="mode-aria-listbox"]')!.click());
    pressEsc();
    expect(onTakeover).toHaveBeenCalledTimes(2);

    // 6. 静态 position: static 的 .mist-register-results[role="listbox"] 不阻断 Esc（W76 P1-11）
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="mode-static"]')!.click());
    pressEsc();
    expect(onTakeover).toHaveBeenCalledTimes(3);

    // 7. AssistantDrawer 同样忽略 aria-hidden="true" 子树内的 .mist-menu
    host.remove();
    cleanups.pop()?.();
    render(
      <MistRoot>
        <div aria-hidden="true">
          <div className="mist-menu" role="menu" aria-label="隐藏菜单" style={{ position: 'fixed', top: 20, left: 20 }}>
            <button type="button" role="menuitem">隐藏项</button>
          </div>
        </div>
        <AssistantDrawer open onClose={onDrawerClose} messages={[]} onSend={() => {}} />
      </MistRoot>,
    );
    pressEsc();
    expect(onDrawerClose).toHaveBeenCalledTimes(1);
  });

  it('W173 P1-5/P2-6/P2-7/P2-8/NIT-12: blocks manual click advance when paused/error, observes newly mounted card, avoids .mist-ui-agent-bar, flips badge below near top, and observes inert', () => {
    vi.useFakeTimers();
    const observeSpy = vi.fn();
    const unobserveSpy = vi.fn();
    const disconnectSpy = vi.fn();
    const OriginalRO = globalThis.ResizeObserver;
    class MockRO {
      observe = observeSpy;
      unobserve = unobserveSpy;
      disconnect = disconnectSpy;
    }
    (globalThis as any).ResizeObserver = MockRO;

    const moFilters: Array<readonly string[] | undefined> = [];
    const OriginalMO = globalThis.MutationObserver;
    class MockMO {
      observe(_target: Node, opts?: MutationObserverInit) { moFilters.push(opts?.attributeFilter); }
      disconnect() {}
      takeRecords() { return []; }
    }
    (globalThis as any).MutationObserver = MockMO;

    try {
      const onStepChange = vi.fn();
      const onClose = vi.fn();
      const onConfirmGateComplete = vi.fn();
      const host = render(
        <MistRoot>
          <button
            type="button"
            data-ai-guide="w173.top-btn"
            ref={el => { if (el) mockRect(el, { left: 420, top: 8, width: 120, height: 32 }); }}
          >
            顶部按钮
          </button>
          <AiGuideOverlay
            steps={[
              { target: 'w173.top-btn', title: '顶部', tip: '提示', action: 'click' },
              { target: 'w173.second-btn', title: '第二步', tip: '提示' },
            ]}
            activeIndex={0}
            agentMode
            agentStatus="paused"
            onStepChange={onStepChange}
            onClose={onClose}
            onConfirmGateComplete={onConfirmGateComplete}
          />
        </MistRoot>,
      );

      // P1-5: manual click in paused state must NOT advance or complete confirm gate
      const targetBtn = host.querySelector<HTMLButtonElement>('[data-ai-guide="w173.top-btn"]')!;
      act(() => targetBtn.click());
      act(() => vi.advanceTimersByTime(400));
      expect(onStepChange).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(onConfirmGateComplete).not.toHaveBeenCalled();

      // P2-6: mounted cardRef is observed by ResizeObserver after showSpotlightAndCard becomes true
      const card = document.querySelector<HTMLElement>('.mist-guide-card');
      expect(card).not.toBeNull();
      expect(observeSpy).toHaveBeenCalledWith(card);

      // NIT-12: target-tracking MutationObserver (identified by 'data-menu-open') specifically watches 'inert'
      const targetObserverFilter = moFilters.find(filter => filter?.includes('data-menu-open'));
      expect(targetObserverFilter).toBeDefined();
      expect(targetObserverFilter).toContain('inert');

      // SHOULD_FIX-1: when spotlight.top < 32 (badge flips below), bottom-placed card clears spotlight.bottom + 26px badge area
      const spotlightEl = document.querySelector<HTMLElement>('.mist-guide-spotlight')!;
      const spotlightBottom = Number.parseFloat(spotlightEl.style.top || '0') + Number.parseFloat(spotlightEl.style.height || '0');
      const cardTopBeforeBar = Number.parseFloat(card!.style.top || '0');
      expect(cardTopBeforeBar).toBeGreaterThanOrEqual(spotlightBottom + 26);

      // P2-7: collectAvoidRects includes .mist-ui-agent-bar (rendered in portal on document.body).
      // Position agentBar [250..530, 0..110] so naive bottom placement (left ~340, top ~82) collides,
      // forcing computeGuideCardPosition to place the card clear of it (e.g. right at left ~558).
      const agentBar = document.querySelector<HTMLElement>('.mist-ui-agent-bar');
      expect(agentBar).not.toBeNull();
      mockRect(agentBar!, { left: 260, top: 10, width: 260, height: 90 });
      mockRect(card!, { left: 0, top: 0, width: 280, height: 180 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersByTime(32);
      });
      const cardTop = Number.parseFloat(card!.style.top || '0');
      const cardLeft = Number.parseFloat(card!.style.left || '0');
      const avoidsBar = cardTop >= 110 || cardLeft + 280 <= 250 || cardLeft >= 530;
      expect(avoidsBar).toBe(true);

      // P1-5 (error state): manual click while agentStatus === 'error' must NOT advance or close
      cleanups.pop()?.();
      const errHost = render(
        <MistRoot>
          <button
            type="button"
            data-ai-guide="w173.err-btn"
            ref={el => { if (el) mockRect(el, { left: 100, top: 80, width: 120, height: 32 }); }}
          >
            错误态按钮
          </button>
          <AiGuideOverlay
            steps={[
              { target: 'w173.err-btn', title: '错误态', tip: '提示', action: 'click' },
              { target: 'w173.second-btn', title: '第二步', tip: '提示' },
            ]}
            activeIndex={0}
            agentMode
            agentStatus="error"
            onStepChange={onStepChange}
            onClose={onClose}
            onConfirmGateComplete={onConfirmGateComplete}
          />
        </MistRoot>,
      );
      act(() => errHost.querySelector<HTMLButtonElement>('[data-ai-guide="w173.err-btn"]')!.click());
      act(() => vi.advanceTimersByTime(400));
      expect(onStepChange).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(onConfirmGateComplete).not.toHaveBeenCalled();

      // P2-8: badge flips below when spotlight.top < 32 (rendered during running/waiting_confirm)
      cleanups.pop()?.();
      render(
        <MistRoot>
          <button
            type="button"
            data-ai-guide="w173.top-btn"
            ref={el => { if (el) mockRect(el, { left: 100, top: 8, width: 120, height: 32 }); }}
          >
            顶部按钮
          </button>
          <AiGuideOverlay
            steps={[{ target: 'w173.top-btn', title: '顶部', tip: '提示', action: 'click' }]}
            activeIndex={0}
            agentMode
            agentStatus="running"
            onStepChange={onStepChange}
            onClose={onClose}
          />
        </MistRoot>,
      );
      const badge = document.querySelector<HTMLElement>('.mist-ai-guide-action-badge');
      expect(badge).not.toBeNull();
      expect(badge?.dataset.badgePos).toBe('below');
    } finally {
      (globalThis as any).ResizeObserver = OriginalRO;
      (globalThis as any).MutationObserver = OriginalMO;
      vi.useRealTimers();
    }
  });

  it('W174: isStepViewMismatched drops reversed cockpit->home hardcode and delegates aliases to injected normalizeView', () => {
    const aliasMap = new Map<string, string>([
      ['home', 'cockpit'],
      ['documents', 'document-center'],
      ['tools', 'business-tools'],
      ['cost-accounting', 'bom'],
      ['settings', 'company-settings'],
    ]);
    const normalize = (v: string) => {
      const [p, s] = v.trim().toLowerCase().split(':');
      const mapped = aliasMap.get(p) ?? p;
      return s ? `${mapped}:${s}` : mapped;
    };

    expect(isStepViewMismatched('cockpit', 'home', normalize)).toBe(false);
    expect(isStepViewMismatched('home', 'cockpit', normalize)).toBe(false);
    expect(isStepViewMismatched('documents', 'document-center', normalize)).toBe(false);
    expect(isStepViewMismatched('tools', 'business-tools', normalize)).toBe(false);
    expect(isStepViewMismatched('cost-accounting', 'bom', normalize)).toBe(false);
    expect(isStepViewMismatched('settings', 'company-settings', normalize)).toBe(false);
    expect(isStepViewMismatched('documents', 'orders', normalize)).toBe(true);
    expect(isStepViewMismatched('documents', 'document-center:letterhead', normalize)).toBe(false);

    // Without injected normalizer: no hardcoded cockpit->home reversal; protocol URLs do not match as views.
    expect(isStepViewMismatched('cockpit', 'home')).toBe(true);
    expect(isStepViewMismatched('cockpit', 'cockpit:today')).toBe(false);
    expect(isStepViewMismatched('https://evil.com', 'orders')).toBe(false);

    // Overlay keeps spotlight visible during awaitingTarget when injected normalizeView reconciles alias views.
    function AliasOverlayDemo() {
      const btnRef = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (btnRef.current) mockRect(btnRef.current, { left: 120, top: 90, width: 140, height: 36 });
      });
      return (
        <MistRoot>
          <button ref={btnRef} type="button" data-ai-guide="documents.register">登记单据</button>
          <AiGuideOverlay
            steps={[{ target: 'documents.register', title: '登记单据', tip: '上传原件', view: 'documents' }]}
            activeIndex={0}
            awaitingTarget
            currentView="document-center"
            normalizeView={normalize}
            onStepChange={() => {}}
            onClose={() => {}}
          />
        </MistRoot>
      );
    }

    const host = render(<AliasOverlayDemo />);
    expect(host.querySelector('.mist-guide-spotlight')?.getAttribute('data-ai-guide-spotlight')).toBe('documents.register');
  });

  it('Track B P0-1 & P1-3: skips React useId auto IDs, unifies noise-free field labels across validation errors, supports Select/Slider opacity-0 spotlight, and resolves [role="option"]', () => {
    const FakeSelectAndErrorDemo = ({ withError }: { withError: boolean }) => (
      <MistRoot>
        <div className="mist-canvas">
          <Field label="贸易术语" required error={withError ? '请先选择贸易术语' : undefined} hint="出口常用条款">
            <Select options={[{ value: 'FOB', label: 'FOB' }, { value: 'CIF', label: 'CIF' }]} value="FOB" onChange={() => {}} />
          </Field>
          <Field label="客户名称" required>
            <input id=":r4:-input" type="text" defaultValue="" />
          </Field>
          <Field label="付款日期">
            <input id="«r9»-input" type="date" defaultValue="" />
          </Field>
          <Field label="折扣比例">
            <Slider value={30} onChange={() => {}} />
          </Field>
          <div className="mist-field" role="group">
            <span id="custom-group-lbl" className="mist-field-label">审核方式<em>*</em></span>
            <button type="button" role="combobox" aria-labelledby="custom-group-lbl">标准审核</button>
          </div>
          <label>
            交期备注
            <span className="mist-field-error">不能为空</span>
            <span className="mist-select-value">旧值</span>
            <span aria-hidden="true">隐藏图标</span>
            <input id="_r_12_-input" type="text" />
          </label>
          <button type="button" role="option" className="mist-mail-item">客户确认样衣回信</button>
        </div>
      </MistRoot>
    );

    const hostNoErr = render(<FakeSelectAndErrorDemo withError={false} />);
    const selectNoErr = hostNoErr.querySelector<HTMLSelectElement>('select.mist-select-native')!;
    const selectWrapNoErr = hostNoErr.querySelector<HTMLElement>('.mist-select-field')!;
    const sliderInput = hostNoErr.querySelector<HTMLInputElement>('input.mist-slider-input')!;
    const sliderWrap = hostNoErr.querySelector<HTMLElement>('.mist-slider')!;
    const r4Input = hostNoErr.querySelector<HTMLInputElement>('input[id=":r4:-input"]')!;
    const r9Input = hostNoErr.querySelector<HTMLInputElement>('input[id="«r9»-input"]')!;
    const r12Input = hostNoErr.querySelector<HTMLInputElement>('input[id="_r_12_-input"]')!;
    const comboBtn = hostNoErr.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
    const mailItem = hostNoErr.querySelector<HTMLButtonElement>('button[role="option"]')!;

    // React useId() 生成的 ID（React 18 :r4:、React 19 «r9»、React 19.2 _r_12_、真实 Select ID）均自动跳过，生成稳定语义键
    expect(computeFieldGuideKey(selectNoErr)).toBe('field:贸易术语');
    expect(computeFieldGuideKey(r4Input)).toBe('field:客户名称');
    expect(computeFieldGuideKey(r9Input)).toBe('field:付款日期');
    expect(computeFieldGuideKey(r12Input)).toBe('field:交期备注');
    expect(readGuideElementLabel(comboBtn)).toBe('审核方式');
    expect(computeFieldGuideKey(comboBtn)).toBe('field:审核方式');

    // 验证校验错误出现后，同一 Select 的 key 和 label 保持完全不变
    const hostWithErr = render(<FakeSelectAndErrorDemo withError={true} />);
    const selectWithErr = hostWithErr.querySelector<HTMLSelectElement>('select.mist-select-native')!;
    expect(readGuideElementLabel(selectWithErr)).toBe('贸易术语');
    expect(computeFieldGuideKey(selectWithErr)).toBe('field:贸易术语');

    // P1-3: opacity: 0 的 .mist-select-native 与 .mist-slider-input 可见性豁免，且 spotlight 落到可见外框 (.mist-select-field / .mist-slider)
    selectNoErr.style.opacity = '0';
    mockRect(selectNoErr, { left: 0, top: 0, width: 0, height: 0 });
    mockRect(selectWrapNoErr, { left: 60, top: 100, width: 220, height: 38 });
    expect(isGuideElementVisible(selectNoErr, hostNoErr)).toBe(true);

    sliderInput.style.opacity = '0';
    mockRect(sliderInput, { left: 0, top: 0, width: 0, height: 0 });
    mockRect(sliderWrap, { left: 60, top: 160, width: 240, height: 28 });
    expect(isGuideElementVisible(sliderInput, hostNoErr)).toBe(true);

    // P1-3: FIELD_QUERY_SELECTOR 包含 [role="option"]，可按语义键反查邮件列表项
    mockRect(mailItem, { left: 60, top: 220, width: 260, height: 48 });
    expect(resolveGuideElement('field:客户确认样衣回信', hostNoErr)).toBe(mailItem);

    // 验证 AiGuideOverlay 实际高亮 Slider 外框 .mist-slider（宽度 240 + 2*6 = 252）
    const sliderOverlayHost = render(
      <MistRoot>
        <div ref={el => { if (el) mockRect(el, { left: 0, top: 0, width: 800, height: 600 }); }}>
          <Field label="打样比例">
            <Slider
              value={50}
              onChange={() => {}}
              ref={el => {
                if (!el) return;
                el.style.opacity = '0';
                mockRect(el, { left: 0, top: 0, width: 0, height: 0 });
                const wrap = el.closest<HTMLElement>('.mist-slider');
                if (wrap) mockRect(wrap, { left: 80, top: 140, width: 240, height: 28 });
              }}
            />
          </Field>
          <AiGuideOverlay
            steps={[{ target: 'field:打样比例', title: '调整比例', tip: '拖动滑杆' }]}
            activeIndex={0}
            onStepChange={() => {}}
            onClose={() => {}}
          />
        </div>
      </MistRoot>,
    );
    const sliderSpot = sliderOverlayHost.querySelector<HTMLElement>('.mist-guide-spotlight');
    expect(sliderSpot).not.toBeNull();
    expect(sliderSpot?.style.width).toBe('252px');
  });

  it('W3-B: Safari voice avoids gesture-less restart & enforces cooldown, voiceCallActive locks mic, interim-only onend does not auto-send, dragOver protects busy drop, and Escape skips .mist-shell-notices', () => {
    vi.useFakeTimers();
    const originalUA = navigator.userAgent;
    const originalSpeech = (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    const originalWebkitSpeech = (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;

    interface MockRec {
      lang: string;
      continuous: boolean;
      interimResults: boolean;
      maxAlternatives: number;
      onstart: (() => void) | null;
      onresult: ((ev: unknown) => void) | null;
      onerror: ((ev: { error?: string }) => void) | null;
      onend: (() => void) | null;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      abort: ReturnType<typeof vi.fn>;
    }
    const instances: MockRec[] = [];
    class FakeSpeechRecognition implements MockRec {
      lang = '';
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: { error?: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start = vi.fn(() => { this.onstart?.(); });
      stop = vi.fn(() => { this.onend?.(); });
      abort = vi.fn(() => { this.onend?.(); });
      constructor() { instances.push(this); }
    }

    try {
      Object.defineProperty(navigator, 'userAgent', {
        value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
        configurable: true,
      });
      (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition = FakeSpeechRecognition;
      (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = FakeSpeechRecognition;

      const onSend = vi.fn();
      const host = render(
        <MistRoot>
          <AssistantDrawer open messages={[]} onClose={() => {}} onSend={onSend} />
        </MistRoot>,
      );

      // 1) Start Safari voice -> emit interim-only text -> aborted error -> must NOT auto-restart via setTimeout AND must NOT auto-send interim text
      const micBtn = host.querySelector<HTMLButtonElement>('button[aria-label*="语音"]')!;
      expect(micBtn).not.toBeNull();
      act(() => micBtn.click());
      expect(instances).toHaveLength(1);

      act(() => {
        instances[0].onresult?.({
          resultIndex: 0,
          results: [{ isFinal: false, 0: { transcript: '帮我查一下草稿' } }],
        });
      });
      act(() => {
        instances[0].onerror?.({ error: 'aborted' });
        instances[0].onend?.();
      });
      act(() => { vi.advanceTimersByTime(1000); });
      expect(instances).toHaveLength(1);
      expect(onSend).not.toHaveBeenCalled();
      const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!;
      expect(textarea.value).toBe('帮我查一下草稿');

      // 2) Safari 350ms cooldown after manual stop
      act(() => micBtn.click());
      expect(instances).toHaveLength(2);
      act(() => micBtn.click()); // stop -> triggers 350ms cooldown on Safari
      act(() => micBtn.click()); // immediate click within cooldown -> ignored
      expect(instances).toHaveLength(2);
      act(() => { vi.advanceTimersByTime(400); });
      act(() => micBtn.click()); // after cooldown -> starts cleanly
      expect(instances).toHaveLength(3);

      // 3) voiceCallActive disables mic button and busy dragOver still calls preventDefault() + dropEffect='none'
      const busyHost = render(
        <MistRoot>
          <AssistantDrawer open messages={[]} busy voiceCallActive onClose={() => {}} onSend={onSend} onAttachFiles={vi.fn()} />
        </MistRoot>,
      );
      const lockedMic = busyHost.querySelector<HTMLButtonElement>('button.mist-ai-voice-btn')!;
      expect(lockedMic).not.toBeNull();
      expect(lockedMic.getAttribute('aria-label')).toContain('语音通话进行中');
      expect(lockedMic.disabled).toBe(true);

      const dialog = busyHost.querySelector<HTMLElement>('.mist-ai-float')!;
      const dragEvent = new Event('dragover', { bubbles: true, cancelable: true }) as Event & {
        dataTransfer: { types: string[]; dropEffect: string };
      };
      dragEvent.dataTransfer = { types: ['Files'], dropEffect: 'copy' };
      act(() => { dialog.dispatchEvent(dragEvent); });
      expect(dragEvent.defaultPrevented).toBe(true);
      expect(dragEvent.dataTransfer.dropEffect).toBe('none');
    } finally {
      Object.defineProperty(navigator, 'userAgent', { value: originalUA, configurable: true });
      (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition = originalSpeech;
      (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = originalWebkitSpeech;
      vi.useRealTimers();
    }
  });

  it('W3-B: AiGuideOverlay capture Escape skips .mist-shell-notices while still closing on regular outside Escape', () => {
    const onGuideClose = vi.fn();
    const overlayHost = render(
      <MistRoot>
        <div className="mist-shell-notices">
          <button type="button" data-voice-notice-btn>结束通话</button>
        </div>
        <Button
          ref={el => { if (el) mockRect(el, { left: 40, top: 80, width: 120, height: 36 }); }}
          data-ai-guide="orders.create"
        >
          新建订单
        </Button>
        <AiGuideOverlay
          steps={[{ target: 'orders.create', title: '新建订单', tip: '点击新建' }]}
          activeIndex={0}
          onStepChange={() => {}}
          onClose={onGuideClose}
        />
      </MistRoot>,
    );
    expect(overlayHost.querySelector('.mist-guide-spotlight')).not.toBeNull();
    const noticeBtn = overlayHost.querySelector<HTMLButtonElement>('[data-voice-notice-btn]')!;
    act(() => {
      noticeBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onGuideClose).not.toHaveBeenCalled();

    const outsideBtn = overlayHost.querySelector<HTMLButtonElement>('[data-ai-guide="orders.create"]')!;
    act(() => {
      outsideBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onGuideClose).toHaveBeenCalledTimes(1);
  });

  it('W5-B: tracks window.visualViewport resize/scroll, protects 390px mobile capsule zone, and avoids form/takeover/notice docks', () => {
    // 1. 390px mobile capsule safe zone avoidance in computeGuideCardPosition
    const mobilePos = computeGuideCardPosition(
      { left: 220, top: 690, width: 150, height: 36 },
      { width: 260, height: 140 },
      { width: 390, height: 844 },
    );
    const mobileBottom = mobilePos.top + 140;
    const mobileRight = mobilePos.left + 260;
    const overlapsMobileCapsule = mobileRight > 390 - 148 && mobileBottom > 844 - 68;
    expect(overlapsMobileCapsule).toBe(false);

    // 2. visualViewport shrink (iOS Safari soft keyboard) triggers re-measure and keeps card above keyboard
    const listeners: Record<string, Set<() => void>> = { resize: new Set(), scroll: new Set() };
    const fakeVV = {
      width: 390,
      height: 844,
      addEventListener: vi.fn((type: string, cb: () => void) => { listeners[type]?.add(cb); }),
      removeEventListener: vi.fn((type: string, cb: () => void) => { listeners[type]?.delete(cb); }),
    };
    const origVV = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const flushRaf = () => {
      while (rafQueue.length) {
        const cb = rafQueue.shift()!;
        cb(0);
      }
    };
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeVV });
    try {
      const host = render(
        <MistRoot>
          <div className="mist-form-dock" ref={el => { if (el) mockRect(el, { left: 0, top: 760, width: 390, height: 84 }); }}>
            <button type="button">保存</button>
          </div>
          <Button
            ref={el => { if (el) mockRect(el, { left: 40, top: 320, width: 120, height: 36 }); }}
            data-ai-guide="mobile.target"
          >
            目标按钮
          </Button>
          <AiGuideOverlay
            steps={[{ target: 'mobile.target', title: '填写字段', tip: '确认内容' }]}
            activeIndex={0}
            onStepChange={() => {}}
            onClose={() => {}}
          />
        </MistRoot>,
      );
      act(() => { flushRaf(); });
      expect(fakeVV.addEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
      expect(fakeVV.addEventListener).toHaveBeenCalledWith('scroll', expect.any(Function));

      // Initial height 844 -> card fits below target (top = 376)
      const card = host.querySelector<HTMLElement>('.mist-guide-card')!;
      expect(card).not.toBeNull();
      expect(Number.parseFloat(card.style.top || '0')).toBeGreaterThan(320);

      // Simulate iOS keyboard reducing visualViewport height to 460px -> card flips above target
      fakeVV.height = 460;
      act(() => {
        for (const cb of listeners.resize) cb();
        flushRaf();
      });
      const cardTop = Number.parseFloat(card.style.top || '0');
      expect(cardTop).toBeLessThan(320);

      // Unmount cleans up visualViewport listeners
      cleanups.pop()!();
      expect(fakeVV.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
      expect(fakeVV.removeEventListener).toHaveBeenCalledWith('scroll', expect.any(Function));
    } finally {
      rafSpy.mockRestore();
      if (origVV) Object.defineProperty(window, 'visualViewport', origVV);
      else delete (window as unknown as { visualViewport?: unknown }).visualViewport;
    }
  });
});
