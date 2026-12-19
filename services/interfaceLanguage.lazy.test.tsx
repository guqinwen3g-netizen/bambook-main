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

  it('W66 P1-11: backs off failed en-US bundle imports with cooldown and retry cap, resetting on setInterfaceLanguage', async () => {
    vi.useFakeTimers();
    let calls = 0;
    vi.doMock('./locales/en-US-bundle', () => ({
      getEnglishBundle: () => {
        calls += 1;
        if (calls <= 3) throw new Error(`chunk failed #${calls}`);
        return {
          catalogue: { 订单管理: 'Orders' },
          patterns: [],
        };
      },
    }));
    try {
      const lang = await import('./interfaceLanguage');
      localStorage.setItem('bambook.device.locale', JSON.stringify('en-US'));
      expect(lang.interfaceLocale()).toBe('en-US');

      // 1st failure triggered via uiText
      lang.uiText('订单管理');
      await expect(lang.ensureEnglishCatalogue()).rejects.toThrow('chunk failed #1');
      expect(calls).toBe(1);

      // Immediate repeated uiText/ui calls do not trigger an import storm
      for (let i = 0; i < 10; i++) {
        lang.uiText('订单管理');
        lang.ui`订单管理`;
      }
      await Promise.resolve();
      expect(calls).toBe(1);

      // After 30s cooldown, retry 2 and then retry 3 fail and hit bounded cap
      vi.advanceTimersByTime(30_000);
      await expect(lang.ensureEnglishCatalogue()).rejects.toThrow('chunk failed #2');
      expect(calls).toBe(2);

      vi.advanceTimersByTime(30_000);
      await expect(lang.ensureEnglishCatalogue()).rejects.toThrow('chunk failed #3');
      expect(calls).toBe(3);

      // Past cooldown again, still capped at 3 retries
      vi.advanceTimersByTime(60_000);
      lang.uiText('订单管理');
      await Promise.resolve();
      expect(calls).toBe(3);

      // Explicit setInterfaceLanguage resets retry state and succeeds on 4th attempt
      lang.setInterfaceLanguage('en-US');
      await lang.ensureEnglishCatalogue();
      expect(calls).toBe(4);
      expect(lang.isEnglishCatalogueLoaded()).toBe(true);
      expect(lang.uiText('订单管理')).toBe('Orders');
    } finally {
      vi.doUnmock('./locales/en-US-bundle');
      vi.useRealTimers();
    }
  });
});
