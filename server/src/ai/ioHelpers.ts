/**
 * Shared IO safety helpers for server/src/ai:
 * - Bounded HTTP response reading (prevents unbounded body buffering / OOM).
 * - Cross-process/in-process private file lock for atomic JSON state updates.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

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
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = '';
  try {
    while (true) {
      if (signal?.aborted) {
        throw signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' });
      }
      const { done, value } = await reader.read();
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
    reader.releaseLock();
  }
}

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 250;
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

/**
 * Synchronous exclusive lock file around read-modify-write JSON state files in private directories.
 * Enforces directory permission 0o700 and lock file permission 0o600; cleans up stale locks (>10s).
 */
export function withPrivateFileLock<T>(targetFile: string, fn: () => T, onBusy: () => Error): T {
  const dir = path.dirname(targetFile);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const lockFile = `${targetFile}.lock`;
  const token = randomUUID();
  const deadline = Date.now() + LOCK_WAIT_MS;
  let acquired = false;
  while (!acquired) {
    try {
      const fd = fs.openSync(lockFile, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, `${process.pid}:${token}:${Date.now()}`);
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        const st = fs.statSync(lockFile);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockFile);
          continue;
        }
      } catch (statErr: any) {
        if (statErr?.code === 'ENOENT') continue;
      }
      if (Date.now() >= deadline) throw onBusy();
      Atomics.wait(SLEEP_BUFFER, 0, 0, 5);
    }
  }
  try {
    return fn();
  } finally {
    try {
      const content = fs.readFileSync(lockFile, 'utf8');
      if (content.includes(`:${token}:`)) fs.unlinkSync(lockFile);
    } catch { /* Lock file already removed. */ }
  }
}
