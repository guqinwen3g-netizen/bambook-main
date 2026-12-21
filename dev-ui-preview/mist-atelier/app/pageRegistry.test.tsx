// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { buildPages, MODULE_VIEWS, PageLoadBoundary, page, pagePreloadKey, preloadPage } from './pageRegistry';
import { resetChunkReloadCooldownForTest } from './runtime/chunkRecovery';
import { FULFILLMENT_PAGES } from './pages/modules/FulfillmentPages';
import { MARKET_PAGES } from './pages/modules/MarketPages';
import { PLATFORM_PAGES } from './pages/modules/PlatformPages';

it('lists exactly the views each module file exports', () => {
  expect([...MODULE_VIEWS.FULFILLMENT_PAGES].sort()).toEqual(Object.keys(FULFILLMENT_PAGES).sort());
  expect([...MODULE_VIEWS.MARKET_PAGES].sort()).toEqual(Object.keys(MARKET_PAGES).sort());
  expect([...MODULE_VIEWS.PLATFORM_PAGES].sort()).toEqual(Object.keys(PLATFORM_PAGES).sort());
});

it('assigns every market, platform, and fulfillment view its own independent lazy chunk loader', () => {
  const pages = buildPages(false);
  const views = Object.values(MODULE_VIEWS).flat();
  const keys = views.map(view => pagePreloadKey(pages[view]));
  expect(new Set(keys).size).toBe(views.length);
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
it('opens a preloaded page without committing the loading fallback', async () => {
  const loader = vi.fn(async () => ({ Example: () => <h1>Ready page</h1> }));
  const Page = page(loader, module => module.Example);
  await Promise.all([preloadPage(Page), preloadPage(Page)]);
  expect(loader).toHaveBeenCalledTimes(1);
  const fallbackCommitted = vi.fn();
  function Fallback() { React.useLayoutEffect(fallbackCommitted, []); return <p>Loading</p>; }
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  await act(async () => root.render(<React.Suspense fallback={<Fallback />}><Page /></React.Suspense>));
  expect(host.textContent).toBe('Ready page');
  expect(fallbackCommitted).not.toHaveBeenCalled();
  act(() => root.unmount()); host.remove();
});

it('retries a page preload after a network failure', async () => {
  const loader = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ Example: () => null });
  const Page = page(loader, module => module.Example);
  await expect(preloadPage(Page)).rejects.toThrow('offline');
  await expect(preloadPage(Page)).resolves.toBeDefined();
  expect(loader).toHaveBeenCalledTimes(2);
});

it('offers a reload instead of a blank shell when page code cannot be downloaded', async () => {
  const Broken = React.lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')));
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await act(async () => root.render(<PageLoadBoundary resetKey="a" fallback={() => <p>页面未能加载</p>}><React.Suspense fallback={<p>loading</p>}><Broken /></React.Suspense></PageLoadBoundary>));
  expect(host.textContent).toBe('页面未能加载');
  act(() => root.unmount()); host.remove();
});

it('retries a transient dynamic-import failure once automatically when rendering a lazy page', async () => {
  vi.useFakeTimers();
  try {
    const loader = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
      .mockResolvedValueOnce({ Example: () => <h1>Recovered page</h1> });
    const Page = page(loader, module => module.Example);
    const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
    await act(async () => {
      root.render(<React.Suspense fallback={<p>loading</p>}><Page /></React.Suspense>);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(host.textContent).toBe('Recovered page');
    act(() => root.unmount()); host.remove();
  } finally {
    vi.useRealTimers();
  }
});

it('silently auto-reloads once on stale chunk error when autoRecoverChunkError is enabled and respects unsaved changes', async () => {
  resetChunkReloadCooldownForTest();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const reload = vi.fn();

  // 1) 干净表单遇到旧分包错误 -> 自动触发一次重载并展示平静加载骨架而非红框错误
  const Broken1 = React.lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')));
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  await act(async () => {
    root.render(
      <PageLoadBoundary resetKey="a" autoRecoverChunkError hasUnsavedChanges={() => false} onChunkReload={reload} fallback={() => <p>页面未能加载</p>}>
        <React.Suspense fallback={<p>loading</p>}><Broken1 /></React.Suspense>
      </PageLoadBoundary>,
    );
  });
  expect(reload).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain('页面未能加载');
  act(() => root.unmount());

  // 2) 有未保存草稿时保守不刷新，展示手动重新加载按钮
  resetChunkReloadCooldownForTest();
  const Broken2 = React.lazy(() => Promise.reject(new TypeError('Importing a module script failed.')));
  const root2 = createRoot(host);
  await act(async () => {
    root2.render(
      <PageLoadBoundary resetKey="b" autoRecoverChunkError hasUnsavedChanges={() => true} onChunkReload={reload} fallback={() => <p>页面未能加载</p>}>
        <React.Suspense fallback={<p>loading</p>}><Broken2 /></React.Suspense>
      </PageLoadBoundary>,
    );
  });
  expect(reload).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe('页面未能加载');
  act(() => root2.unmount()); host.remove();
  resetChunkReloadCooldownForTest();
});
