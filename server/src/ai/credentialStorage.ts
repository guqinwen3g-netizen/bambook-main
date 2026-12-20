/**
 * Shared hardened storage & optional AES-256-GCM envelope helpers for AI credentials (`server/src/ai`).
 *
 * Security invariants:
 * - Directory path is normalized with `path.resolve` (strips trailing `/`) and verified via `lstatSync`
 *   to reject symlinks and non-directories on read, write, and delete paths.
 * - File reads open with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` and verify `fstatSync().isFile()` so
 *   symlinks, FIFOs, directories, and device nodes fail closed without blocking.
 * - File writes reject existing symlinks / non-regular targets and atomically replace via a `0o600`
 *   temp file created with `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW` + `fchmod` + `fsync` + `rename`.
 * - Encryption is strictly opt-in via `MIST_AI_CREDENTIAL_KEY` (32-byte hex or canonical base64).
 *   Only `undefined` or `''` disables encryption; any whitespace or malformed value fails closed.
 */
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type CredentialStorageErrorCode =
  | 'INVALID_AI_CREDENTIAL_KEY'
  | 'AI_CREDENTIAL_KEY_MISSING'
  | 'AI_CREDENTIAL_CORRUPT'
  | 'AI_CREDENTIAL_DECRYPT_FAILED';

export class CredentialStorageError extends Error {
  constructor(readonly code: CredentialStorageErrorCode, message: string) {
    super(message);
    this.name = 'CredentialStorageError';
  }
}

const ENVELOPE_KEYS = new Set(['v', 'aad', 'iv', 'tag', 'data']);
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

function decodeStrictBase64(value: unknown, expectedBytes?: number): Buffer | null {
  if (typeof value !== 'string' || !value || value.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value) return null;
  if (expectedBytes !== undefined && buf.length !== expectedBytes) return null;
  return buf;
}

/**
 * Parse `MIST_AI_CREDENTIAL_KEY`:
 * - Only `undefined` or exact `''` disables encryption (zero-downtime backward compatibility).
 * - Pure whitespace or any value containing whitespace fails closed with `INVALID_AI_CREDENTIAL_KEY`.
 * - Accepts 64-char hex or canonical 44-char base64 representing 32 bytes.
 */
export function parseAiCredentialKey(raw: string | undefined): Buffer | null {
  if (raw === undefined || raw === '') return null;
  if (/\s/.test(raw)) {
    throw new CredentialStorageError('INVALID_AI_CREDENTIAL_KEY', 'AI 凭据加密密钥格式无效（须为 32 字节 hex 或 base64）');
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  const b64 = decodeStrictBase64(raw, 32);
  if (b64) return b64;
  throw new CredentialStorageError('INVALID_AI_CREDENTIAL_KEY', 'AI 凭据加密密钥格式无效（须为 32 字节 hex 或 base64）');
}

const hasOwn = (obj: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

export function isEncryptedEnvelopeCandidate(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return hasOwn(obj, 'v')
    || hasOwn(obj, 'aad')
    || hasOwn(obj, 'iv')
    || hasOwn(obj, 'tag')
    || hasOwn(obj, 'data');
}

export function sealAiPayload(plaintext: string, key: Buffer, aad: Buffer): string {
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_BYTES });
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return JSON.stringify({
    v: 2,
    aad: true,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  });
}

export function openAiEnvelope(obj: Record<string, unknown>, key: Buffer | null, aad: Buffer): string {
  if (!key) {
    throw new CredentialStorageError('AI_CREDENTIAL_KEY_MISSING', '缺少 AI 凭据解密密钥，无法读取加密凭据');
  }
  const iv = decodeStrictBase64(obj.iv, GCM_IV_BYTES);
  const tag = decodeStrictBase64(obj.tag, GCM_TAG_BYTES);
  const data = decodeStrictBase64(obj.data);
  if (
    obj.v !== 2
    || obj.aad !== true
    || !iv
    || !tag
    || !data
    || Object.keys(obj).some((k) => !ENVELOPE_KEYS.has(k))
  ) {
    throw new CredentialStorageError('AI_CREDENTIAL_CORRUPT', 'AI 凭据信封已损坏或格式无效');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    throw new CredentialStorageError('AI_CREDENTIAL_DECRYPT_FAILED', 'AI 凭据无法解密，请检查密钥配置');
  }
}

function makeFsError(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

/**
 * Strip native filesystem paths from ErrnoException messages while preserving `err.code`.
 * Non-errno application/mock errors pass through unchanged.
 */
export function sanitizeFsError(err: unknown): Error {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code) {
      return makeFsError(code, `AI credential storage operation failed (${code})`);
    }
  }
  return err instanceof Error ? err : new Error('AI credential storage operation failed');
}

/**
 * Validate an existing directory without following symlinks (`path.resolve` strips trailing `/`).
 * Returns `'missing'` on `ENOENT`, `'ok'` for a real non-symlink directory, or throws `ELOOP`/`ENOTDIR`.
 */
export function assertSafeExistingDir(dir: string): 'ok' | 'missing' {
  const resolved = path.resolve(dir);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(resolved);
  } catch (err: any) {
    if (err?.code === 'ENOENT') return 'missing';
    throw sanitizeFsError(err);
  }
  if (st.isSymbolicLink()) {
    throw makeFsError('ELOOP', 'AI credential directory must not be a symlink');
  }
  if (!st.isDirectory()) {
    throw makeFsError('ENOTDIR', 'AI credential directory path is not a directory');
  }
  return 'ok';
}

export function ensurePrivateDir(dir: string): string {
  const resolved = path.resolve(dir);
  const existing = assertSafeExistingDir(resolved);
  if (existing === 'missing') {
    try {
      fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    } catch (err) {
      throw sanitizeFsError(err);
    }
    if (assertSafeExistingDir(resolved) !== 'ok') {
      throw makeFsError('ENOENT', 'AI credential directory could not be created');
    }
  }
  try {
    fs.chmodSync(resolved, 0o700);
  } catch (err) {
    throw sanitizeFsError(err);
  }
  return resolved;
}

export function rejectUnsafeTarget(target: string) {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(target);
  } catch (err: any) {
    if (err?.code === 'ENOENT') return;
    throw sanitizeFsError(err);
  }
  if (st.isSymbolicLink()) {
    throw makeFsError('ELOOP', 'AI credential file must not be a symlink');
  }
  if (!st.isFile()) {
    throw makeFsError('EINVAL', 'AI credential target is not a regular file');
  }
}

export function readFileNoFollow(file: string): string {
  const resolved = path.resolve(file);
  if (assertSafeExistingDir(path.dirname(resolved)) === 'missing') {
    throw makeFsError('ENOENT', 'AI credential file not found');
  }
  const openFlags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = fs.openSync(resolved, openFlags);
  } catch (err) {
    throw sanitizeFsError(err);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      throw makeFsError('EINVAL', 'AI credential path is not a regular file');
    }
    return fs.readFileSync(fd, 'utf8');
  } catch (err) {
    throw sanitizeFsError(err);
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore close error */ }
  }
}

export function writeAtomicNoFollow(dir: string, target: string, content: string) {
  const resolvedDir = ensurePrivateDir(dir);
  const resolvedTarget = path.join(resolvedDir, path.basename(target));
  rejectUnsafeTarget(resolvedTarget);
  const temp = `${resolvedTarget}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  let createdTemp = false;
  let renamed = false;
  try {
    fd = fs.openSync(
      temp,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      0o600,
    );
    createdTemp = true;
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, resolvedTarget);
    renamed = true;
  } catch (err) {
    throw sanitizeFsError(err);
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore close error */ }
    }
    if (createdTemp && !renamed) {
      try { fs.unlinkSync(temp); } catch { /* Atomic rename or cleanup already removed the temporary path. */ }
    }
  }
}

export function unlinkSafeNoFollow(dir: string, target: string): boolean {
  const resolvedDir = path.resolve(dir);
  if (assertSafeExistingDir(resolvedDir) === 'missing') return false;
  const resolvedTarget = path.join(resolvedDir, path.basename(target));
  try {
    fs.unlinkSync(resolvedTarget);
    return true;
  } catch (err: any) {
    if (err?.code === 'ENOENT') return false;
    throw sanitizeFsError(err);
  }
}
