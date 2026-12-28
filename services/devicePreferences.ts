/** 设备偏好：只存本机浏览器，不写公司设置，点击即生效。 */
import React from 'react';
export type DeviceKey = 'theme' | 'density' | 'reducedMotion' | 'locale';
export type DeviceValues = { theme: 'light' | 'dark' | 'system'; density: 'compact' | 'default' | 'comfy'; reducedMotion: boolean; locale: 'system' | 'zh-CN' | 'en-US' };
const DEFAULTS: DeviceValues = { theme: 'system', density: 'default', reducedMotion: false, locale: 'zh-CN' };
const PREFIX = 'bambook.device.', EVENT = 'bambook-device-preference';
const transient: Partial<DeviceValues> = {};
const cache = new Map<DeviceKey, { raw: string | null; value: DeviceValues[DeviceKey] }>();
const valid = (key: DeviceKey, value: unknown) => key === 'locale' ? ['system', 'zh-CN', 'en-US'].includes(String(value)) : key === 'theme' ? ['light', 'dark', 'system'].includes(String(value)) : key === 'density' ? ['compact', 'default', 'comfy'].includes(String(value)) : typeof value === 'boolean';

function invalidateFromStorage(event: StorageEvent) {
  if (event.key === null) {
    cache.clear();
    for (const k of Object.keys(DEFAULTS) as DeviceKey[]) {
      delete transient[k];
      window.dispatchEvent(new CustomEvent(EVENT, { detail: k }));
    }
    return;
  }
  if (event.key.startsWith(PREFIX)) {
    const key = event.key.slice(PREFIX.length) as DeviceKey;
    if (key in DEFAULTS) {
      cache.delete(key);
      delete transient[key];
      window.dispatchEvent(new CustomEvent(EVENT, { detail: key }));
    }
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', invalidateFromStorage);
}

export function readDevice<K extends DeviceKey>(key: K): DeviceValues[K] {
  if (transient[key] !== undefined) return transient[key] as DeviceValues[K];
  let raw: string | null;
  try {
    raw = localStorage.getItem(PREFIX + key);
  } catch { /* 隐私模式或禁用存储：用默认值 */
    return DEFAULTS[key];
  }
  const cached = cache.get(key);
  if (cached && cached.raw === raw) return cached.value as DeviceValues[K];
  let value: DeviceValues[K] = DEFAULTS[key];
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      if (valid(key, parsed)) value = parsed;
    } catch { /* 损坏值：用默认值 */ }
  }
  cache.set(key, { raw, value });
  return value;
}
export function writeDevice<K extends DeviceKey>(key: K, value: DeviceValues[K]) {
  if (!valid(key, value)) return;
  const raw = JSON.stringify(value);
  try {
    localStorage.setItem(PREFIX + key, raw);
    delete transient[key];
    cache.set(key, { raw, value });
  } catch {
    cache.delete(key);
    transient[key] = value;
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(EVENT, { detail: key }));
}
export function useDevice<K extends DeviceKey>(key: K): DeviceValues[K] {
  const [value, setValue] = React.useState<DeviceValues[K]>(() => readDevice(key));
  React.useEffect(() => {
    const handler = (event: Event) => { if ((event as CustomEvent<DeviceKey>).detail === key) setValue(readDevice(key)); };
    window.addEventListener(EVENT, handler);
    const storage = (event: StorageEvent) => { if (event.key === null || event.key === PREFIX + key) { delete transient[key]; setValue(readDevice(key)); } };
    window.addEventListener('storage', storage);
    return () => { window.removeEventListener(EVENT, handler); window.removeEventListener('storage', storage); };
  }, [key]);
  return value;
}
