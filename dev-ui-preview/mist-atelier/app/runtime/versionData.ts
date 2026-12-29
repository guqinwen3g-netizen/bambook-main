export type MistVersion = { commit: string; committedAt: string; subject: string; branch: string; localChanges: number; startedAt: string };

declare const __MIST_BUILD_VERSION__: MistVersion | null;

export function isMistVersion(value: unknown): value is MistVersion {
  if (!value || typeof value !== 'object') return false;
  const version = value as Partial<MistVersion>;
  return ['commit', 'committedAt', 'subject', 'branch', 'startedAt'].every(key => typeof version[key as keyof MistVersion] === 'string')
    && Number.isSafeInteger(version.localChanges) && Number(version.localChanges) >= 0;
}

const VERSION_FETCH_TIMEOUT_MS = 10_000;

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
      return;
    }
    const onAbort = () => reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      v => { signal.removeEventListener('abort', onAbort); resolve(v); },
      e => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

/** Built apps report the version of their own bundle, including Electron's file: renderer. */
export async function loadMistVersion({
  href = location.href,
  baseUrl = import.meta.env.BASE_URL,
  embeddedVersion = typeof __MIST_BUILD_VERSION__ === 'undefined' ? null : __MIST_BUILD_VERSION__,
  fetchVersion = fetch,
  timeoutMs = VERSION_FETCH_TIMEOUT_MS,
}: { href?: string; baseUrl?: string; embeddedVersion?: MistVersion | null; fetchVersion?: typeof fetch; timeoutMs?: number } = {}): Promise<MistVersion> {
  if (embeddedVersion) {
    if (!isMistVersion(embeddedVersion)) throw new Error('构建版本信息无效');
    return embeddedVersion;
  }
  if (new URL(href).protocol === 'file:') throw new Error('应用未包含构建版本信息');
  const base = new URL(baseUrl || './', href);
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  try {
    const response = await raceAbort(
      fetchVersion(new URL('mist-version.json', base).href, { cache: 'no-store', signal: ctrl.signal }),
      ctrl.signal,
    );
    if (!response.ok) throw new Error(`版本信息读取失败（${response.status}）`);
    const version: unknown = await raceAbort(response.json(), ctrl.signal);
    if (!isMistVersion(version)) throw new Error('版本信息格式无效');
    return version;
  } catch (err) {
    if (timedOut) throw new Error('版本信息读取超时，请稍后重试');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
