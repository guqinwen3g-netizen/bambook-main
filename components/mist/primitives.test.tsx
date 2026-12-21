// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Banner, Button, EmptyState, Mono, ObjectCell, Segmented } from './primitives';
import { Dialog } from './overlays';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../services/interfaceLanguage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined, host: HTMLDivElement | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = undefined;
});

async function renderCell(node: React.ReactElement) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host;
}

describe('ObjectCell', () => {
  it('populates native title attributes on name and meta using plainText', async () => {
    const el = await renderCell(
      <ObjectCell
        name={<strong>Nordic Merino Knitwear Trading Co., Ltd.</strong>}
        meta={<><Mono>PO-2026-88412</Mono> · 100% Australian Wool</>}
      />,
    );
    const nameEl = el.querySelector('.mist-obj-name') as HTMLElement;
    const metaEl = el.querySelector('.mist-obj-meta') as HTMLElement;
    expect(nameEl.getAttribute('title')).toBe('Nordic Merino Knitwear Trading Co., Ltd.');
    expect(metaEl.getAttribute('title')).toBe('PO-2026-88412 · 100% Australian Wool');
  });

  it('omits empty title attributes and skips meta node when absent', async () => {
    const el = await renderCell(<ObjectCell name="   " />);
    const nameEl = el.querySelector('.mist-obj-name') as HTMLElement;
    expect(nameEl.hasAttribute('title')).toBe(false);
    expect(el.querySelector('.mist-obj-meta')).toBeNull();
  });
});

describe('Button', () => {
  it('natively disables the button while loading, preserves loading attributes, and prevents double clicks', async () => {
    const onClick = vi.fn();
    const el = await renderCell(<Button onClick={onClick}>提交</Button>);
    const btn = el.querySelector('button') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(btn.hasAttribute('data-loading')).toBe(false);
    expect(btn.hasAttribute('aria-busy')).toBe(false);

    await act(async () => btn.click());
    expect(onClick).toHaveBeenCalledTimes(1);

    await act(async () => root!.render(<Button loading onClick={onClick}>提交</Button>));
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute('data-loading')).toBe('true');
    expect(btn.getAttribute('aria-busy')).toBe('true');

    await act(async () => btn.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('blocks form submission via a loading submit button', async () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const el = await renderCell(
      <form onSubmit={onSubmit}>
        <Button type="submit" loading>保存</Button>
      </form>,
    );
    const btn = el.querySelector('button') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute('data-loading')).toBe('true');
    expect(btn.getAttribute('aria-busy')).toBe('true');

    await act(async () => btn.click());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('W76 P0-3: consumes the first Escape on DisabledTip inside a Dialog and closes the Dialog on the second Escape', async () => {
    const onClose = vi.fn();
    await renderCell(
      <Dialog open onClose={onClose} title="提交确认">
        <Button disabled title="缺少必填字段">确认提交</Button>
      </Dialog>,
    );
    const wrap = document.body.querySelector('.mist-tip-wrap') as HTMLElement;
    expect(wrap).not.toBeNull();
    await act(async () => { wrap.focus(); });
    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe('缺少必填字段');

    await act(async () => {
      wrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      wrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Banner', () => {
  it('W76 P1-12: defaults static banners to role="note", preserves alert for bad tone, and honors explicit live', async () => {
    const el = await renderCell(
      <>
        <Banner title="说明" />
        <Banner variant="status" tone="warn" title="待确认" />
        <Banner tone="ai" title="小竹建议" />
        <Banner tone="bad" title="保存失败" />
        <Banner tone="bad" live={false} title="历史失败记录" />
        <Banner tone="ok" live title="已保存" />
      </>,
    );
    const nodes = Array.from(el.querySelectorAll('.mist-banner, .mist-status-line'));
    expect(nodes.map(n => n.getAttribute('role'))).toEqual(['note', 'note', 'note', 'alert', 'note', 'status']);
  });
});

describe('Segmented', () => {
  it('omits data-scroll-fade when not overflowing, sets it when overflowing, and clears it at the end', async () => {
    const el = await renderCell(
      <Segmented
        ariaLabel="视图"
        value="a"
        onChange={vi.fn()}
        options={[{ value: 'a', label: '列表' }, { value: 'b', label: '看板' }]}
      />,
    );
    const seg = el.querySelector('.mist-seg') as HTMLElement;
    let metrics = { clientWidth: 113, scrollWidth: 113, scrollLeft: 0 };
    Object.defineProperty(seg, 'clientWidth', { configurable: true, get: () => metrics.clientWidth });
    Object.defineProperty(seg, 'scrollWidth', { configurable: true, get: () => metrics.scrollWidth });
    Object.defineProperty(seg, 'scrollLeft', { configurable: true, get: () => metrics.scrollLeft, set: v => { metrics.scrollLeft = v; } });

    await act(async () => { window.dispatchEvent(new Event('resize')); });
    expect(seg.hasAttribute('data-scroll-fade')).toBe(false);

    metrics = { clientWidth: 120, scrollWidth: 220, scrollLeft: 0 };
    await act(async () => { window.dispatchEvent(new Event('resize')); });
    expect(seg.getAttribute('data-scroll-fade')).toBe('true');

    metrics.scrollLeft = 100;
    await act(async () => { seg.dispatchEvent(new Event('scroll')); });
    expect(seg.hasAttribute('data-scroll-fade')).toBe(false);

    metrics.scrollLeft = 40;
    await act(async () => { seg.dispatchEvent(new Event('scroll')); });
    expect(seg.getAttribute('data-scroll-fade')).toBe('true');
  });

  it('observes container and children via ResizeObserver, disconnects on unmount, and recomputes on label change', async () => {
    let roCallback: (() => void) | null = null;
    const observe = vi.fn();
    const disconnect = vi.fn();
    const prevRO = globalThis.ResizeObserver;
    const prevFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
    let resolveFonts: (() => void) | null = null;
    const fontsReady = new Promise<void>(resolve => { resolveFonts = resolve; });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: fontsReady } });
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) { roCallback = cb; }
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
    } as unknown as typeof ResizeObserver;

    try {
      const el = await renderCell(
        <Segmented
          ariaLabel="视图"
          value="a"
          onChange={vi.fn()}
          options={[{ value: 'a', label: '短' }, { value: 'b', label: '项' }]}
        />,
      );
      const seg = el.querySelector('.mist-seg') as HTMLElement;
      const buttons = Array.from(seg.children);
      expect(observe).toHaveBeenCalledWith(seg);
      for (const btn of buttons) expect(observe).toHaveBeenCalledWith(btn);

      let metrics = { clientWidth: 120, scrollWidth: 120, scrollLeft: 0 };
      Object.defineProperty(seg, 'clientWidth', { configurable: true, get: () => metrics.clientWidth });
      Object.defineProperty(seg, 'scrollWidth', { configurable: true, get: () => metrics.scrollWidth });
      Object.defineProperty(seg, 'scrollLeft', { configurable: true, get: () => metrics.scrollLeft });

      // ResizeObserver callback updates fade state when child grows scrollWidth
      metrics = { clientWidth: 120, scrollWidth: 200, scrollLeft: 0 };
      await act(async () => { roCallback?.(); });
      expect(seg.getAttribute('data-scroll-fade')).toBe('true');

      // Label change recomputes fade state and reconnects observer
      metrics = { clientWidth: 120, scrollWidth: 120, scrollLeft: 0 };
      await act(async () => {
        root!.render(
          <Segmented
            ariaLabel="视图"
            value="a"
            onChange={vi.fn()}
            options={[{ value: 'a', label: <>更长标签</> }, { value: 'b', label: '项' }]}
          />,
        );
      });
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(seg.hasAttribute('data-scroll-fade')).toBe(false);

      // document.fonts.ready triggers sync after font loading
      metrics = { clientWidth: 120, scrollWidth: 220, scrollLeft: 0 };
      await act(async () => { resolveFonts?.(); await fontsReady; });
      expect(seg.getAttribute('data-scroll-fade')).toBe('true');

      // Unmount disconnects ResizeObserver
      const disconnectsBefore = disconnect.mock.calls.length;
      await act(async () => { root!.unmount(); });
      root = undefined;
      expect(disconnect.mock.calls.length).toBe(disconnectsBefore + 1);
    } finally {
      globalThis.ResizeObserver = prevRO;
      if (prevFonts) Object.defineProperty(document, 'fonts', prevFonts);
      else delete (document as unknown as { fonts?: unknown }).fonts;
    }
  });
});

describe('W5-B preserve props (Banner / Mono / EmptyState)', () => {
  it('skips uiText on Banner preserveTitle/preserveText, Mono preserve, and EmptyState preserveTitle in en-US', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    try {
      const el = await renderCell(
        <>
          <Banner title="审批" preserveTitle preserveText>
            完成
          </Banner>
          <Banner variant="status" title="审批" preserveTitle preserveText>
            完成
          </Banner>
          <Banner title="审批">完成</Banner>
          <Mono preserve className="custom-mono" style={{ overflowWrap: 'anywhere' }}>
            审批
          </Mono>
          <EmptyState title="审批" preserveTitle />
        </>,
      );
      const banners = el.querySelectorAll('.mist-banner');
      expect(banners[0].querySelector('b')?.textContent).toBe('审批');
      expect(banners[0].querySelector('p')?.textContent).toBe('完成');
      expect(banners[1].querySelector('b')?.textContent).not.toBe('审批');
      expect(banners[1].querySelector('p')?.textContent).not.toBe('完成');

      const status = el.querySelector('.mist-status-line')!;
      expect(status.querySelector('b')?.textContent).toBe('审批');
      expect(status.querySelector('.mist-status-text')?.textContent).toBe('完成');

      const mono = el.querySelector<HTMLElement>('.mist-mono.custom-mono')!;
      expect(mono.textContent).toBe('审批');
      expect(mono.style.overflowWrap).toBe('anywhere');

      const empty = el.querySelector('.mist-empty b')!;
      expect(empty.textContent).toBe('审批');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});
