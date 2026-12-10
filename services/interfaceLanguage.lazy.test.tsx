// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('interfaceLanguage lazy en-US bundle', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
  });

  afterEach(() => {
    if (root) { act(() => root!.unmount()); root = null; }
    host?.remove();
    host = null;
    localStorage.clear();
  });

  it('keeps en-US bundle unloaded in default zh-CN mode and translates synchronously once loaded', async () => {
    const lang = await import('./interfaceLanguage');
    expect(lang.interfaceLocale()).toBe('zh-CN');
    expect(lang.isEnglishCatalogueLoaded()).toBe(false);
    expect(lang.uiText('订单管理')).toBe('订单管理');
    expect(lang.isEnglishCatalogueLoaded()).toBe(false);

    // Single-flight idempotent loading
    await Promise.all([lang.ensureEnglishCatalogue(), lang.ensureEnglishCatalogue()]);
    expect(lang.isEnglishCatalogueLoaded()).toBe(true);

    lang.setInterfaceLanguage('en-US');
    expect(lang.uiText('订单管理')).toBe('Orders');
    expect(lang.uiText('第 2 次交单有不符点')).toBe('Presentation 2 has discrepancies');
  });

  it('re-renders subscribed components when switching to en-US triggers lazy loading', async () => {
    const lang = await import('./interfaceLanguage');
    expect(lang.isEnglishCatalogueLoaded()).toBe(false);

    function View() {
      const locale = lang.useInterfaceLanguage();
      return <div data-locale={locale}>{lang.uiText('订单管理')}</div>;
    }

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<View />));
    expect(host.textContent).toBe('订单管理');
    expect(lang.isEnglishCatalogueLoaded()).toBe(false);

    await act(async () => {
      lang.setInterfaceLanguage('en-US');
      await lang.ensureEnglishCatalogue();
    });

    expect(lang.isEnglishCatalogueLoaded()).toBe(true);
    expect(host.textContent).toBe('Orders');
  });
});
