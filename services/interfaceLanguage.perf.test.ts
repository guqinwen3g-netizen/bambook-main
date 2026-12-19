// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('W102 devicePreferences cache & interfaceLanguage perf optimizations', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock('./locales/en-US-bundle');
    localStorage.clear();
  });

  it('caches parsed devicePreferences by raw localStorage snapshot while syncing direct writes, clear, and storage events', async () => {
    const prefs = await import('./devicePreferences');
    const parseSpy = vi.spyOn(JSON, 'parse');

    // Initial read of empty storage caches null -> default 'zh-CN'
    expect(prefs.readDevice('locale')).toBe('zh-CN');
    expect(parseSpy).toHaveBeenCalledTimes(0);

    // writeDevice populates both storage and cache without needing JSON.parse on subsequent reads
    prefs.writeDevice('locale', 'en-US');
    parseSpy.mockClear();
    for (let i = 0; i < 50; i++) {
      expect(prefs.readDevice('locale')).toBe('en-US');
    }
    expect(parseSpy).toHaveBeenCalledTimes(0);

    // Direct localStorage.setItem bypassing writeDevice takes effect immediately
    localStorage.setItem('bambook.device.locale', '"system"');
    expect(prefs.readDevice('locale')).toBe('system');
    expect(parseSpy).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) {
      expect(prefs.readDevice('locale')).toBe('system');
    }
    expect(parseSpy).toHaveBeenCalledTimes(1);

    // Direct localStorage.clear() reverts immediately to default
    localStorage.clear();
    expect(prefs.readDevice('locale')).toBe('zh-CN');
    expect(parseSpy).toHaveBeenCalledTimes(1);

    // storage event invalidates cache for the key and for key: null
    localStorage.setItem('bambook.device.locale', '"en-US"');
    window.dispatchEvent(new StorageEvent('storage', { key: 'bambook.device.locale', newValue: '"en-US"' }));
    expect(prefs.readDevice('locale')).toBe('en-US');
    expect(parseSpy).toHaveBeenCalledTimes(2);

    localStorage.setItem('bambook.device.theme', '"dark"');
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(prefs.readDevice('theme')).toBe('dark');

    // Malformed JSON is cached as default without repeated parse attempts
    parseSpy.mockClear();
    localStorage.setItem('bambook.device.locale', '{bad');
    expect(prefs.readDevice('locale')).toBe('zh-CN');
    expect(prefs.readDevice('locale')).toBe('zh-CN');
    expect(prefs.readDevice('locale')).toBe('zh-CN');
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });

  it('uses anchor pre-filtering on first lookup and negative cache on repeat unmatched lookups', async () => {
    const lang = await import('./interfaceLanguage');
    const bundleMod = await import('./locales/en-US-bundle');
    const bundle = bundleMod.getEnglishBundle();
    await lang.ensureEnglishCatalogue();
    lang.setInterfaceLanguage('en-US');

    // Sanity check: every real compiled pattern has a non-empty literal anchor
    expect(bundle.patterns.length).toBeGreaterThan(1000);
    expect(bundle.patterns.every(p => typeof p.anchor === 'string' && p.anchor.length > 0)).toBe(true);

    const execSpy = vi.spyOn(RegExp.prototype, 'exec');
    const unmatched = 'W102_UNIQUE_UNMATCHED_ORDER_CODE_987654';

    // First lookup: anchor filter skips the vast majority of regex executions
    expect(lang.uiText(unmatched)).toBe(unmatched);
    const firstPassExecs = execSpy.mock.calls.length;
    expect(firstPassExecs).toBeLessThan(bundle.patterns.length / 10);

    // Second and subsequent lookups: negative cache short-circuits completely (0 regex exec calls)
    execSpy.mockClear();
    for (let i = 0; i < 100; i++) {
      expect(lang.uiText(unmatched)).toBe(unmatched);
    }
    expect(execSpy).toHaveBeenCalledTimes(0);
  });

  it('keeps fallback matching for unanchored mocked patterns and clears negative cache when a new bundle loads', async () => {
    let phase = 1;
    vi.doMock('./locales/en-US-bundle', () => ({
      getEnglishBundle: () => {
        if (phase === 1) {
          return {
            catalogue: {},
            patterns: [
              // No anchor property -> fallback regex scan
              { expression: /^FOO (.+)$/, value: 'BAR {0}', slots: [0] },
            ],
          };
        }
        return {
          catalogue: { 动态新增词条: 'Newly loaded term' },
          patterns: [
            { expression: /^FOO (.+)$/, value: 'BAR {0}', slots: [0] },
          ],
        };
      },
    }));

    const lang1 = await import('./interfaceLanguage');
    lang1.setInterfaceLanguage('en-US');
    await lang1.ensureEnglishCatalogue();

    expect(lang1.uiText('FOO 123')).toBe('BAR 123');
    // Cached as miss before bundle reload
    expect(lang1.uiText('动态新增词条')).toBe('动态新增词条');

    // Fresh module reload simulating a new catalogue version clears miss cache
    phase = 2;
    vi.resetModules();
    const lang2 = await import('./interfaceLanguage');
    lang2.setInterfaceLanguage('en-US');
    await lang2.ensureEnglishCatalogue();
    expect(lang2.uiText('动态新增词条')).toBe('Newly loaded term');
  });

  it('does not poison missCache before the English bundle loads and translates immediately afterward in the same module instance', async () => {
    localStorage.setItem('bambook.device.locale', JSON.stringify('en-US'));
    const lang = await import('./interfaceLanguage');
    expect(lang.isEnglishCatalogueLoaded()).toBe(false);

    // Pre-load lookup returns the source string without polluting missCache
    expect(lang.uiText('订单管理')).toBe('订单管理');

    // Once the bundle finishes loading in the same module instance, it translates immediately
    await lang.ensureEnglishCatalogue();
    expect(lang.isEnglishCatalogueLoaded()).toBe(true);
    expect(lang.uiText('订单管理')).toBe('Orders');
  });

  it('evicts the least-recently-used translated entry instead of clearing the entire cache at 2000 entries', async () => {
    const lang = await import('./interfaceLanguage');
    await lang.ensureEnglishCatalogue();
    lang.setInterfaceLanguage('en-US');

    const execSpy = vi.spyOn(RegExp.prototype, 'exec');
    // Seed 2000 distinct pattern matches: entry 0..1999
    for (let i = 0; i < 2000; i++) {
      expect(lang.uiText(`第 ${i} 次交单有不符点`)).toBe(`Presentation ${i} has discrepancies`);
    }
    // Touch entry 0 so entry 1 becomes the LRU victim
    expect(lang.uiText('第 0 次交单有不符点')).toBe('Presentation 0 has discrepancies');

    // Insert entry 2000 -> should evict entry 1 (NOT entry 0, and NOT wipe 2..1999)
    expect(lang.uiText('第 2000 次交单有不符点')).toBe('Presentation 2000 has discrepancies');

    // Entry 0 and entry 1999 must still be cached (0 regex exec calls)
    execSpy.mockClear();
    expect(lang.uiText('第 0 次交单有不符点')).toBe('Presentation 0 has discrepancies');
    expect(lang.uiText('第 1999 次交单有不符点')).toBe('Presentation 1999 has discrepancies');
    expect(execSpy).toHaveBeenCalledTimes(0);

    // Entry 1 was evicted, so re-looking it up runs regex again
    execSpy.mockClear();
    expect(lang.uiText('第 1 次交单有不符点')).toBe('Presentation 1 has discrepancies');
    expect(execSpy.mock.calls.length).toBeGreaterThan(0);
  });

  it('matches naive full-regex scan identically across representative and edge pattern cases', async () => {
    const lang = await import('./interfaceLanguage');
    const bundleMod = await import('./locales/en-US-bundle');
    const { catalogue, patterns } = bundleMod.getEnglishBundle();
    await lang.ensureEnglishCatalogue();
    lang.setInterfaceLanguage('en-US');

    const naiveTranslate = (source: string): string => {
      const key = source.trim();
      let translated = catalogue[key];
      if (translated === undefined) {
        for (const p of patterns) {
          const match = key.match(p.expression);
          if (!match) continue;
          const values = new Map(p.slots.map((slot, i) => [slot, match[i + 1]]));
          translated = p.value.replace(/\{(\d+)\}/g, (_, index) => values.get(Number(index)) ?? '');
          break;
        }
      }
      if (translated === undefined) return source;
      return source.slice(0, source.length - source.trimStart().length) + translated + source.slice(source.trimEnd().length);
    };

    const inputs = [
      '第 2 次交单有不符点',
      '  第 99 次交单有不符点  ',
      '2 色 × 3 码',
      '溢装 +5% / 短装 −3%',
      '已收 45%',
      '变更后数量不能少于已结算 120 pcs',
      'ST-2612-001 未开票金额 5,000.00 CNY，不足以关联 CG-F2612-001 的 6,000.00；如票额跨多笔结算，请取消登记后按结算分行重新登记',
      '只能从最近结账月 2026-11 开始反结账',
      '完全未知的客户定制文本 ABC-123',
      '   ',
      '',
      'Maison Lune · 暂停新报价和订单，出运须逐票批准。',
    ];
    for (const input of inputs) {
      expect(lang.uiText(input), input).toBe(naiveTranslate(input));
    }
  });
});
