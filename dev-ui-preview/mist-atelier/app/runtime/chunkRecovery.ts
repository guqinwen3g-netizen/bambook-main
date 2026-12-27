/**
 * 懒加载分包失效恢复工具：
 * 1) 识别断网抖动或版本发布替换 Vite 哈希分包引发的动态导入错误；
 * 2) 若当前无未保存表单且 15 秒内未自动刷新过，静默刷新当前路由以拉取新版入口，防止出现「页面未能加载」打断流程；
 * 3) 若有未保存表单或已刷新仍失败，保守退回错误提示由用户决定，绝不丢草稿或死循环刷新。
 */
const CHUNK_RELOAD_STORAGE_KEY = 'bambook.mist.chunk-reload-at';
export const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

const CHUNK_LOAD_ERROR_RE =
  /failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|failed to load module script|expected a javascript-or-wasm module script|unable to preload css|chunkloaderror|loading chunk [\w-]+ failed|loading css chunk [\w-]+ failed/i;

let registeredUnsavedGuard: (() => boolean) | null = null;

export function setChunkRecoveryUnsavedGuard(guard: (() => boolean) | null): void {
  registeredUnsavedGuard = guard;
}

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'string') return CHUNK_LOAD_ERROR_RE.test(error);
  if (typeof error === 'object') {
    const record = error as { name?: unknown; message?: unknown; cause?: unknown };
    if (typeof record.name === 'string' && /chunkloaderror/i.test(record.name)) return true;
    if (typeof record.message === 'string' && CHUNK_LOAD_ERROR_RE.test(record.message)) return true;
    if (record.cause && record.cause !== error && isChunkLoadError(record.cause)) return true;
  }
  return false;
}

export const loadWithTransientRetry = async <T,>(loader: () => Promise<T>): Promise<T> => {
  try {
    return await loader();
  } catch (failure) {
    if (!isChunkLoadError(failure)) throw failure;
    await new Promise<void>(resolve => { setTimeout(resolve, 250); });
    return await loader();
  }
};

export function tryRecoverFromChunkError(options?: {
  hasUnsavedChanges?: () => boolean;
  reload?: () => void;
  now?: number;
}): boolean {
  const checkUnsaved = options?.hasUnsavedChanges ?? registeredUnsavedGuard;
  try {
    if (checkUnsaved?.()) return false;
  } catch {
    // 无法确认表单是否干净时保守不自动刷新，避免丢失用户输入。
    return false;
  }

  const now = options?.now ?? Date.now();
  try {
    if (typeof sessionStorage !== 'undefined') {
      const prev = Number(sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY) ?? '');
      if (Number.isFinite(prev) && prev > 0 && now - prev < CHUNK_RELOAD_COOLDOWN_MS) {
        return false;
      }
      sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
    }
  } catch {
    // 隐私模式禁用 sessionStorage 时避免盲目死循环，交回手动重新加载按钮。
    return false;
  }

  const reload = options?.reload ?? (() => {
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
    }
  });
  reload();
  return true;
}

export function resetChunkReloadCooldownForTest(): void {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
  } catch { /* ignore */ }
}
