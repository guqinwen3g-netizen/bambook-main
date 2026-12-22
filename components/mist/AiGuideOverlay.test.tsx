// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiGuideOverlay, MistRoot } from './index';
import { resolveGuideElement } from './AiGuideOverlay';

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

function mockRect(el: HTMLElement, rect: { left: number; top: number; width: number; height: number }) {
  el.getBoundingClientRect = () => ({
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => ({}),
  } as DOMRect);
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
  document.body.innerHTML = '';
});

describe('AiGuideOverlay W6-B P1-1 & P1-2', () => {
  it('P1-1: intercepts Escape with stopImmediatePropagation during error/running/paused/continuing agent bar without closing underlying modal', () => {
    const onClose = vi.fn();
    const onTakeover = vi.fn();
    const modalEscSpy = vi.fn();
    const onWindowModalEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') modalEscSpy();
    };
    window.addEventListener('keydown', onWindowModalEsc);

    try {
      // 1) agentStatus="error" with underlying user form modal open -> Esc closes error bar only, modal Esc listener NOT triggered
      function ErrorModalDemo() {
        const modalRef = React.useRef<HTMLDivElement>(null);
        React.useLayoutEffect(() => {
          if (modalRef.current) mockRect(modalRef.current, { left: 160, top: 80, width: 460, height: 320 });
        });
        return (
          <MistRoot>
            <div ref={modalRef} role="dialog" aria-modal="true">
              <input aria-label="客户名称" />
            </div>
            <AiGuideOverlay
              steps={[]}
              activeIndex={0}
              onStepChange={() => {}}
              onClose={onClose}
              onTakeoverAgent={onTakeover}
              agentMode
              agentStatus="error"
              agentStatusText="页面跳转失败"
            />
          </MistRoot>
        );
      }

      render(<ErrorModalDemo />);
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onTakeover).not.toHaveBeenCalled();
      expect(modalEscSpy).not.toHaveBeenCalled();

      // 2) agentStatus="paused" with underlying user form modal open -> Esc triggers takeover & stops propagation
      cleanups.pop()?.();
      function PausedModalDemo() {
        const modalRef = React.useRef<HTMLDivElement>(null);
        const btnRef = React.useRef<HTMLButtonElement>(null);
        React.useLayoutEffect(() => {
          if (modalRef.current) mockRect(modalRef.current, { left: 160, top: 80, width: 460, height: 320 });
          if (btnRef.current) mockRect(btnRef.current, { left: 40, top: 40, width: 120, height: 36 });
        });
        return (
          <MistRoot>
            <button ref={btnRef} type="button" data-ai-guide="orders.create">新建订单</button>
            <div ref={modalRef} role="dialog" aria-modal="true">
              <input aria-label="订单备注" />
            </div>
            <AiGuideOverlay
              steps={[{ target: 'orders.create', title: '新建订单', tip: '新建' }]}
              activeIndex={0}
              onStepChange={() => {}}
              onClose={onClose}
              onTakeoverAgent={onTakeover}
              agentMode
              agentStatus="paused"
              agentStatusText="已暂停"
            />
          </MistRoot>
        );
      }

      render(<PausedModalDemo />);
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(onTakeover).toHaveBeenCalledTimes(1);
      expect(modalEscSpy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowModalEsc);
    }
  });

  it('P1-2: prioritizes topmost modal for [data-ai-guide] anchors and blocks piercing behind modal under strictTopModal (except nav.*)', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);

    const navBtn = document.createElement('button');
    navBtn.dataset.aiGuide = 'nav.orders';
    navBtn.textContent = '订单管理';
    mockRect(navBtn, { left: 12, top: 60, width: 140, height: 36 });

    const bgSave = document.createElement('button');
    bgSave.dataset.aiGuide = 'form.save';
    bgSave.textContent = '底层保存';
    mockRect(bgSave, { left: 200, top: 200, width: 100, height: 36 });

    const bgOnly = document.createElement('button');
    bgOnly.dataset.aiGuide = 'orders.create';
    bgOnly.textContent = '新建订单';
    mockRect(bgOnly, { left: 200, top: 120, width: 100, height: 36 });

    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    mockRect(modal, { left: 180, top: 80, width: 420, height: 300 });

    const modalSave = document.createElement('button');
    modalSave.dataset.aiGuide = 'form.save';
    modalSave.textContent = '弹窗保存';
    mockRect(modalSave, { left: 420, top: 320, width: 100, height: 36 });

    modal.append(modalSave);
    root.append(navBtn, bgSave, bgOnly, modal);

    // 1) Duplicate [data-ai-guide="form.save"] -> always prefers topmost modal instance
    expect(resolveGuideElement('form.save', root)).toBe(modalSave);
    expect(resolveGuideElement('form.save', root, { strictTopModal: true })).toBe(modalSave);

    // 2) Background-only anchor under strictTopModal -> blocked (returns null) instead of piercing modal
    expect(resolveGuideElement('orders.create', root, { strictTopModal: true })).toBeNull();

    // 3) nav.* remains reachable under strictTopModal so agent can still navigate
    expect(resolveGuideElement('nav.orders', root, { strictTopModal: true })).toBe(navBtn);
  });
});
