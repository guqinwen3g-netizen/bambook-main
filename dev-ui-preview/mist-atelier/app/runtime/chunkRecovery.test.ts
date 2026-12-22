// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  isChunkLoadError,
  resetChunkReloadCooldownForTest,
  setChunkRecoveryUnsavedGuard,
  tryRecoverFromChunkError,
} from './chunkRecovery';

describe('chunkRecovery', () => {
  afterEach(() => {
    setChunkRecoveryUnsavedGuard(null);
    resetChunkReloadCooldownForTest();
  });

  it('recognizes Chrome, Safari, Firefox, and Vite CSS dynamic import errors without matching ordinary runtime bugs', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://bambook.sylway.cloud/assets/ProductsPage-abc.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".'))).toBe(true);
    expect(isChunkLoadError(new Error('Expected a JavaScript-or-Wasm module script'))).toBe(true);
    expect(isChunkLoadError(new Error("API responded with MIME type of 'text/html'"))).toBe(false);
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/ProductsPage-abc.css'))).toBe(true);
    expect(isChunkLoadError(Object.assign(new Error('boom'), { name: 'ChunkLoadError' }))).toBe(true);
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });

  it('reloads once on clean state, blocks reload loops within cooldown, and skips reload when unsaved edits exist', () => {
    const reload = vi.fn();

    // 1) 未保存草稿保护：不自动刷新
    expect(tryRecoverFromChunkError({ hasUnsavedChanges: () => true, reload, now: 1000 })).toBe(false);
    expect(reload).not.toHaveBeenCalled();

    // 2) 全局守卫抛错时同样保守不刷新
    setChunkRecoveryUnsavedGuard(() => { throw new Error('guard error'); });
    expect(tryRecoverFromChunkError({ reload, now: 1000 })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    setChunkRecoveryUnsavedGuard(null);

    // 3) 干净状态首次触发 -> 自动刷新 1 次
    expect(tryRecoverFromChunkError({ hasUnsavedChanges: () => false, reload, now: 1000 })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // 4) 冷却窗口内再次失败 -> 停止自动刷新防止死循环
    expect(tryRecoverFromChunkError({ hasUnsavedChanges: () => false, reload, now: 1000 + CHUNK_RELOAD_COOLDOWN_MS - 1 })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // 5) 冷却窗口过后可再次恢复
    expect(tryRecoverFromChunkError({ hasUnsavedChanges: () => false, reload, now: 1000 + CHUNK_RELOAD_COOLDOWN_MS + 1 })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
