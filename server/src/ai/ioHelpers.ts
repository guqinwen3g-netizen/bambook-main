/**
 * Shared IO safety helpers for server/src/ai:
 * - Bounded HTTP response reading (prevents unbounded body buffering / OOM).
 * - Cross-process/in-process private file lock for atomic JSON state updates.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ensurePrivateDir, readFileNoFollow, sanitizeFsError } from './credentialStorage';

export class ResponseBodyTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`RESPONSE_BODY_TOO_LARGE: exceeded ${maxBytes} bytes`);
    this.name = 'ResponseBodyTooLargeError';
  }
}

export type ReadResponseTextOptions = {
  signal?: AbortSignal;
  /** When true, stop reading at maxBytes, cancel the rest of the stream, and return the prefix (useful for error bodies). */
  truncate?: boolean;
};

/**
 * Read a Fetch Response body as UTF-8 text while enforcing a hard byte limit.
 * Always cancels the underlying stream reader on abort, overflow, or read error.
 */
export async function readResponseTextLimited(
  res: Response,
  maxBytes: number,
  options: ReadResponseTextOptions = {},
): Promise<string> {
  const { signal, truncate = false } = options;
  if (!res.body) {
    if (signal?.aborted) {
      throw signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' });
    }
    const text = await res.text();
    const byteLen = Buffer.byteLength(text, 'utf8');
    if (byteLen > maxBytes) {
      if (truncate) {
        return Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
      }
      throw new ResponseBodyTooLargeError(maxBytes);
    }
    return text;
  }

  const reader = res.body.getReader();
  reader.closed?.catch(() => {});
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = '';
  const abortError = () => signal?.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' });
  let onAbort: (() => void) | undefined;
  const abortPromise = signal
    ? new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          // 先触发 reject 再取消底层流，防止 reader.cancel() 抢先让 reader.read() 解析成 { done: true } 伪装正常 EOF。
          reject(abortError());
          void reader.cancel().catch(() => {});
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      })
    : undefined;
  // Prevent unhandledRejection if the loop exits before signal aborts.
  abortPromise?.catch(() => {});
  try {
    while (true) {
      if (signal?.aborted) {
        throw abortError();
      }
      const readPromise = reader.read();
      if (abortPromise) readPromise.catch(() => {});
      const { done, value } = abortPromise ? await Promise.race([readPromise, abortPromise]) : await readPromise;
      if (signal?.aborted) {
        throw abortError();
      }
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      const remaining = maxBytes - totalBytes;
      if (chunk.byteLength > remaining) {
        if (truncate) {
          if (remaining > 0) {
            text += decoder.decode(chunk.subarray(0, remaining), { stream: true });
          }
          void reader.cancel().catch(() => {});
          text += decoder.decode();
          return text;
        }
        throw new ResponseBodyTooLargeError(maxBytes);
      }
      totalBytes += chunk.byteLength;
      text += decoder.decode(chunk, { stream: true });
    }
    text += decoder.decode();
    return text;
  } catch (err) {
    void reader.cancel().catch(() => {});
    throw err;
  } finally {
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    try { reader.releaseLock(); } catch { /* pending read after Promise.race abort */ }
  }
}

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 250;
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

/**
 * Synchronous exclusive lock file around read-modify-write JSON state files in private directories.
 * Enforces symlink-safe directory permission 0o700 and lock file permission 0o600; cleans up stale locks (>10s) atomically via rename.
 */
export function withPrivateFileLock<T>(targetFile: string, fn: () => T, onBusy: () => Error): T {
  const dir = path.dirname(targetFile);
  ensurePrivateDir(dir);
  const lockFile = `${targetFile}.lock`;
  const token = randomUUID();
  const deadline = Date.now() + LOCK_WAIT_MS;
  let acquired = false;
  while (!acquired) {
    try {
      const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0);
      const fd = fs.openSync(lockFile, flags, 0o600);
      try {
        fs.writeFileSync(fd, `${process.pid}:${token}:${Date.now()}`);
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw sanitizeFsError(err);
      try {
        const st = fs.lstatSync(lockFile);
        if (st.isSymbolicLink() || !st.isFile()) {
          throw sanitizeFsError(Object.assign(new Error('Unsafe lock file'), { code: 'ELOOP' }));
        }
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          // 原子 rename 独占陈旧锁后再删除，避免多等待方同时观察到过期锁而误删胜出方刚新建的有效锁。
          const reclaimed = `${lockFile}.stale.${process.pid}.${randomUUID()}`;
          try {
            fs.renameSync(lockFile, reclaimed);
            try { fs.unlinkSync(reclaimed); } catch { /* ignore */ }
          } catch (renameErr: any) {
            if (renameErr?.code !== 'ENOENT') {
              // 已被其他竞争方抢先移走或删除
            }
          }
          continue;
        }
      } catch (statErr: any) {
        if (statErr?.code === 'ENOENT') continue;
        if (statErr?.code === 'ELOOP') throw statErr;
      }
      if (Date.now() >= deadline) throw onBusy();
      Atomics.wait(SLEEP_BUFFER, 0, 0, 2);
    }
  }
  try {
    return fn();
  } finally {
    try {
      const content = readFileNoFollow(lockFile);
      if (content.includes(`:${token}:`)) fs.unlinkSync(lockFile);
    } catch { /* Lock file already removed. */ }
  }
}
