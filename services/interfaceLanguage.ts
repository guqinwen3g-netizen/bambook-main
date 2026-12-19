import React from 'react';
import { readDevice, useDevice, writeDevice } from './devicePreferences';
import type { EnglishBundle } from './locales/en-US-bundle';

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
const listeners = new Set<() => void>();
const cache = new Map<string, string>();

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
  let translated = catalogue[key] ?? cache.get(key);
  if (translated === undefined) for (const pattern of patterns) {
    const match = key.match(pattern.expression);
    if (!match) continue;
    const values = new Map(pattern.slots.map((slot, i) => [slot, match[i + 1]]));
    translated = pattern.value.replace(/\{(\d+)\}/g, (_, index) => values.get(Number(index)) ?? '');
    if (cache.size > 2000) cache.clear();
    cache.set(key, translated); break;
  }
  if (translated === undefined) return source;
  return (source.slice(0, source.length - source.trimStart().length) + translated + source.slice(source.trimEnd().length)) as T;
}

/** Whole-sentence interpolation keeps record names and numbers outside the catalogue. */
export function ui(strings: TemplateStringsArray, ...values: unknown[]): string {
  const key = strings.reduce((text, part, i) => text + (i ? `{${i - 1}}` : '') + part, '');
  let translated = key;
  if (interfaceLocale() === 'en-US') {
    if (englishBundle) translated = englishBundle.catalogue[key] ?? key;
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
