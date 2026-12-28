import React from 'react';
import { readDevice, useDevice, writeDevice } from './devicePreferences';
import type { EnglishBundle, EnglishPattern } from './locales/en-US-bundle';

export type InterfaceLocale = 'zh-CN' | 'en-US';
function systemLocale(): InterfaceLocale {
  if (typeof navigator === 'undefined') return 'zh-CN';
  const language = navigator.languages?.[0] || navigator.language;
  return /^zh(?:[-_]|$)/i.test(language) ? 'zh-CN' : 'en-US';
}

/** Resolve the local preference before formatting dates or sending it to AI. */
export function interfaceLocale(): InterfaceLocale {
  const preference = readDevice('locale');
  return preference === 'system' ? systemLocale() : preference;
}

const BUNDLE_RETRY_COOLDOWN_MS = 30_000;
const BUNDLE_MAX_RETRIES = 3;

let englishBundle: EnglishBundle | null = null;
let pendingLoad: Promise<void> | null = null;
let lastLoadFailureAt = 0;
let loadFailureCount = 0;
let lastLoadError: unknown = null;
let bundleVersion = 0;
const CACHE_MAX_ENTRIES = 2000;
const MISS_CACHE_MAX_ENTRIES = 4000;
const MAX_PATTERN_FALLBACK_LENGTH = 512;

type IndexedPattern = {
  pattern: EnglishPattern;
  anchor: string;
  literals: string[];
  prefix: string;
  suffix: string;
};

const listeners = new Set<() => void>();
const cache = new Map<string, string>();
const missCache = new Map<string, true>();
const patternIndexCache = new WeakMap<EnglishPattern[], IndexedPattern[]>();

function lruGet<V>(map: Map<string, V>, key: string): V | undefined {
  const value = map.get(key);
  if (value === undefined) return undefined;
  map.delete(key);
  map.set(key, value);
  return value;
}

function lruSet<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  if (map.has(key)) map.delete(key);
  else if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function getIndexedPatterns(patterns: EnglishPattern[]): IndexedPattern[] {
  const cached = patternIndexCache.get(patterns);
  if (cached) return cached;
  const indexed = patterns.map(pattern => ({
    pattern,
    // Mocked bundles without a precomputed anchor fall back to running the regex directly.
    anchor: typeof pattern.anchor === 'string' ? pattern.anchor : '',
    literals: Array.isArray(pattern.literals) ? pattern.literals : [],
    prefix: typeof pattern.prefix === 'string' ? pattern.prefix : '',
    suffix: typeof pattern.suffix === 'string' ? pattern.suffix : '',
  }));
  patternIndexCache.set(patterns, indexed);
  return indexed;
}

function literalsMatchInOrder(key: string, entry: IndexedPattern): boolean {
  if (entry.prefix && !key.startsWith(entry.prefix)) return false;
  if (entry.suffix && !key.endsWith(entry.suffix)) return false;
  if (entry.anchor && !key.includes(entry.anchor)) return false;
  const literals = entry.literals;
  if (literals.length <= 1) return true;
  let pos = 0;
  for (let j = 0; j < literals.length; j++) {
    const idx = key.indexOf(literals[j], pos);
    if (idx < 0) return false;
    pos = idx + literals[j].length;
  }
  return true;
}

function isBundleLoadBlocked(): boolean {
  return loadFailureCount >= BUNDLE_MAX_RETRIES
    || (loadFailureCount > 0 && Date.now() - lastLoadFailureAt < BUNDLE_RETRY_COOLDOWN_MS);
}

const subscribeBundle = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getBundleVersion = () => bundleVersion;

export function isEnglishCatalogueLoaded(): boolean {
  return englishBundle !== null;
}

/** Single-flight idempotent loader for the English UI catalogue; zero cost in zh-CN mode. */
export function ensureEnglishCatalogue(): Promise<void> {
  if (englishBundle) return Promise.resolve();
  if (pendingLoad) return pendingLoad;
  if (isBundleLoadBlocked()) {
    return Promise.reject(lastLoadError ?? new Error('Failed to load English UI catalogue'));
  }
  pendingLoad = import('./locales/en-US-bundle')
    .then(mod => {
      englishBundle = mod.getEnglishBundle();
      lastLoadFailureAt = 0;
      loadFailureCount = 0;
      lastLoadError = null;
      cache.clear();
      missCache.clear();
      bundleVersion += 1;
      for (const notify of listeners) notify();
    })
    .catch(error => {
      pendingLoad = null;
      lastLoadFailureAt = Date.now();
      loadFailureCount += 1;
      lastLoadError = error;
      throw error;
    });
  return pendingLoad;
}

/** Update device locale preference and kick off English bundle loading if needed. */
export function setInterfaceLanguage(preference: 'system' | InterfaceLocale): void {
  writeDevice('locale', preference);
  lastLoadFailureAt = 0;
  loadFailureCount = 0;
  lastLoadError = null;
  if (interfaceLocale() === 'en-US') void ensureEnglishCatalogue().catch(() => {});
}

const APPROVAL_TITLE_SUFFIXES = [
  ' 订单变更审批',
  ' 订单主单审批',
  ' 取消订单审批',
  ' 条目结案审批',
  ' 超量出运审批',
  ' 报价审批',
  ' 在制承接',
  ' 让步接收',
  ' 合同变更',
  ' 盘点调整',
] as const;

function translateTitleSegment(segment: string): string {
  if (interfaceLocale() !== 'en-US') return segment;
  const direct = uiText(segment);
  if (direct !== segment) return direct;
  for (const suffix of APPROVAL_TITLE_SUFFIXES) {
    if (segment.endsWith(suffix) && segment.length > suffix.length) {
      return `${segment.slice(0, -suffix.length)} ${uiText(suffix.slice(1))}`;
    }
  }
  return segment;
}

export function localizedPageTitle(title: string): string {
  return title.split(' · ').map(translateTitleSegment).join(' · ');
}

/** Translate interface copy only. Call sites must keep business content and form values intact. */
export function uiText<T>(source: T): T {
  if (typeof source !== 'string' || interfaceLocale() !== 'en-US') return source;
  if (!englishBundle) {
    if (!isBundleLoadBlocked()) void ensureEnglishCatalogue().catch(() => {});
    return source;
  }
  const { catalogue, patterns } = englishBundle;
  const key = source.trim();
  let translated: string | undefined = Object.prototype.hasOwnProperty.call(catalogue, key) ? catalogue[key] : undefined;
  if (translated === undefined) {
    translated = lruGet(cache, key);
  }
  if (translated === undefined) {
    if (lruGet(missCache, key) !== undefined) return source;
    if (key.length > MAX_PATTERN_FALLBACK_LENGTH) {
      lruSet(missCache, key, true, MISS_CACHE_MAX_ENTRIES);
      return source;
    }
    const indexed = getIndexedPatterns(patterns);
    for (let i = 0; i < indexed.length; i++) {
      const entry = indexed[i];
      if (!literalsMatchInOrder(key, entry)) continue;
      const match = entry.pattern.expression.exec(key);
      if (!match) continue;
      const { slots, value } = entry.pattern;
      const values = new Map(slots.map((slot, idx) => [slot, match[idx + 1]]));
      translated = value.replace(/\{(\d+)\}/g, (_, index) => values.get(Number(index)) ?? '');
      lruSet(cache, key, translated, CACHE_MAX_ENTRIES);
      break;
    }
    if (translated === undefined) {
      lruSet(missCache, key, true, MISS_CACHE_MAX_ENTRIES);
      return source;
    }
  }
  return (source.slice(0, source.length - source.trimStart().length) + translated + source.slice(source.trimEnd().length)) as T;
}

/** Translate a measurement unit label, mapping count/charge units ('个' / '项' / '票' / '批' / '次' / '柜') instead of empty KPI counter suffixes or missing single-char keys. */
export function uiUnit(unit?: string | null): string {
  const raw = (unit ?? '').trim();
  if (!raw) return '';
  if (interfaceLocale() !== 'en-US') return raw;
  if (raw === '个') return 'pcs';
  if (raw === '项') return 'items';
  if (raw === '票') return 'shipments';
  if (raw === '批') return 'batches';
  if (raw === '次') return 'times';
  if (raw === '柜') return 'containers';
  return uiText(raw).trim();
}

/** Whole-sentence interpolation keeps record names and numbers outside the catalogue. */
export function ui(strings: TemplateStringsArray, ...values: unknown[]): string {
  const key = strings.reduce((text, part, i) => text + (i ? `{${i - 1}}` : '') + part, '');
  let translated = key;
  if (interfaceLocale() === 'en-US') {
    if (englishBundle) translated = Object.prototype.hasOwnProperty.call(englishBundle.catalogue, key) ? englishBundle.catalogue[key] : key;
    else if (!isBundleLoadBlocked()) void ensureEnglishCatalogue().catch(() => {});
  }
  return translated.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)] ?? ''));
}

export function useInterfaceLanguage() {
  const preference = useDevice('locale');
  React.useSyncExternalStore(subscribeBundle, getBundleVersion, getBundleVersion);
  const [deviceLocale, setDeviceLocale] = React.useState(systemLocale);
  React.useEffect(() => {
    const update = () => setDeviceLocale(systemLocale());
    window.addEventListener('languagechange', update);
    return () => window.removeEventListener('languagechange', update);
  }, []);
  const locale = preference === 'system' ? deviceLocale : preference;
  React.useEffect(() => {
    document.documentElement.lang = locale;
    if (locale === 'en-US' && !englishBundle && !isBundleLoadBlocked()) void ensureEnglishCatalogue().catch(() => {});
  }, [locale]);
  return locale;
}
