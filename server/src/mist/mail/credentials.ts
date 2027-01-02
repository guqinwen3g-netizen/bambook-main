import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';

/** 邮箱登录凭据：只写入服务端私有目录（目录 0700、文件 0600），不进入公司状态、接口响应、仓库或日志。 */
export type MistMailSecret = { username: string; password: string };
const ID = /^[A-Za-z0-9-]{1,120}$/;
const KNOWN_PUBLIC_KEYS = new Set([
  'change-me-in-production-at-least-32-chars',
  'replace-with-a-long-random-secret',
  'replace-me',
  'secret',
  'changeme',
  'test-only-mail-public-host-key-32-characters',
]);
const WEAK_PLACEHOLDER_KEY = /(?:replace[-_ ]?with|change[-_ ]?me|placeholder|example[-_ ]?key|your[-_ ]?secret|test[-_ ]?only|default[-_ ]?key|dummy[-_ ]?key)/i;

function isPlaintextAllowedEnv(env: NodeJS.ProcessEnv): boolean {
  const mode = typeof env.NODE_ENV === 'string' ? env.NODE_ENV.trim().toLowerCase() : '';
  return mode === 'test' || mode === 'development';
}

function isWeakCredentialKey(raw: string): boolean {
  const key = raw.trim();
  if (key.length < 32) return true;
  if (KNOWN_PUBLIC_KEYS.has(key.toLowerCase())) return true;
  if (WEAK_PLACEHOLDER_KEY.test(key)) return true;
  // Require reasonable character diversity so repeated-character placeholders like "x".repeat(32) are rejected.
  if (new Set(key).size < 8) return true;
  return false;
}

export class MailCredentialError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'MailCredentialError';
  }
}

/** 暂时性凭据或 I/O 错误：不立即阻断自动收件，允许在配置或系统恢复后重试。 */
export const TRANSIENT_CREDENTIAL_CODES = new Set([
  'MAIL_CREDENTIAL_KEY_MISSING',
  'MAIL_CREDENTIAL_STORE_UNAVAILABLE',
  'EACCES',
  'EIO',
  'EPERM',
  'EMFILE',
  'ENFILE',
]);

/** 不可自愈的凭据失效/损坏/明文禁用错误：立即阻断自动收件并提示重新绑定。 */
export const PERMANENT_CREDENTIAL_CODES = new Set([
  'MAIL_CREDENTIAL_MISSING',
  'MAIL_AUTH_FAILED',
  'MAIL_CREDENTIAL_PLAIN_FORBIDDEN',
  'MAIL_CREDENTIAL_CORRUPT',
  'MAIL_CREDENTIAL_DECRYPT_FAILED',
]);

function credentialAad(workspaceId: string, accountId: string): Buffer {
  return Buffer.from(`${workspaceId}:${accountId}`, 'utf8');
}

function isKnownCredentialError(error: unknown): error is MailCredentialError {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'MAIL_CREDENTIAL_PLAIN_FORBIDDEN'
    || code === 'MAIL_CREDENTIAL_KEY_MISSING'
    || code === 'MAIL_CREDENTIAL_CORRUPT'
    || code === 'MAIL_CREDENTIAL_DECRYPT_FAILED'
    || code === 'MAIL_CREDENTIAL_STORE_UNAVAILABLE';
}

const SAFE_ERROR_CODE = /^[A-Z0-9_]{1,40}$/;
const accountLocks = new Map<string, Promise<void>>();

function sanitizeErrorCode(error: unknown, fallback = 'UNKNOWN'): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && SAFE_ERROR_CODE.test(code) ? code : fallback;
}

async function withAccountLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = accountLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  const tail = prev.then(() => current, () => current);
  accountLocks.set(key, tail);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (accountLocks.get(key) === tail) {
      accountLocks.delete(key);
    }
  }
}

export class MistMailCredentials {
  readonly root: string;
  /** key 可选：配置 MIST_MAIL_CREDENTIAL_KEY 时以 AES-256-GCM 加密落盘。 */
  constructor(root: string, private readonly key = process.env.MIST_MAIL_CREDENTIAL_KEY, private readonly env: NodeJS.ProcessEnv = process.env) { this.root = path.resolve(root); }
  private file(workspaceId: string, accountId: string) {
    if (!ID.test(workspaceId) || !ID.test(accountId)) throw new Error('邮箱凭据编号无效');
    return { dir: path.join(this.root, workspaceId), file: path.join(this.root, workspaceId, `${accountId}.json`) };
  }
  private lockKey(workspaceId: string, accountId: string): string {
    return `${this.root}\0${workspaceId}\0${accountId}`;
  }
  private seal(value: MistMailSecret, workspaceId: string, accountId: string) {
    const plain = Buffer.from(JSON.stringify({ v: 1, ...value }));
    if (!this.key) {
      if (!isPlaintextAllowedEnv(this.env)) throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '当前环境禁止明文保存邮箱凭据');
      return JSON.stringify({ v: 1, plain: plain.toString('base64') });
    }
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(this.key).digest(), iv);
    cipher.setAAD(credentialAad(workspaceId, accountId));
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    return JSON.stringify({ v: 2, aad: true, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
  }
  private decryptEnvelope(value: { iv: string; tag: string; data: string }, aad?: Buffer): Buffer {
    const iv = Buffer.from(value.iv, 'base64');
    const tag = Buffer.from(value.tag, 'base64');
    if (iv.length !== 12 || tag.length !== 16) {
      throw new MailCredentialError('MAIL_CREDENTIAL_DECRYPT_FAILED', '邮箱凭据无法解密，请检查密钥配置或重新绑定');
    }
    const decipher = createDecipheriv('aes-256-gcm', createHash('sha256').update(this.key!).digest(), iv, { authTagLength: 16 });
    if (aad) decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(value.data, 'base64')), decipher.final()]);
  }
  private open(raw: string, workspaceId: string, accountId: string): { secret: MistMailSecret; legacyV1: boolean } {
    let value: any;
    try { value = JSON.parse(raw); } catch {
      throw new MailCredentialError('MAIL_CREDENTIAL_CORRUPT', '邮箱凭据数据损坏');
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new MailCredentialError('MAIL_CREDENTIAL_CORRUPT', '邮箱凭据格式无效');
    }
    let plain: Buffer;
    let legacyV1 = false;
    if (typeof value.plain === 'string') {
      if (!isPlaintextAllowedEnv(this.env)) {
        throw new MailCredentialError('MAIL_CREDENTIAL_PLAIN_FORBIDDEN', '当前环境禁止读取历史明文邮箱凭据，请重新绑定');
      }
      if (value.v !== 1 || value.iv !== undefined || value.tag !== undefined || value.data !== undefined) {
        throw new MailCredentialError('MAIL_CREDENTIAL_CORRUPT', '邮箱凭据格式无效');
      }
      plain = Buffer.from(value.plain, 'base64');
    } else {
      if (typeof value.iv !== 'string' || typeof value.tag !== 'string' || typeof value.data !== 'string') {
        throw new MailCredentialError('MAIL_CREDENTIAL_CORRUPT', '邮箱凭据格式无效');
      }
      if (!this.key) throw new MailCredentialError('MAIL_CREDENTIAL_KEY_MISSING', '缺少邮箱凭据解密密钥');
      const isV2 = value.v === 2 && value.aad === true;
      const isLegacyV1 = value.v === 1 && value.aad === undefined;
      if (isV2) {
        try {
          plain = this.decryptEnvelope(value, credentialAad(workspaceId, accountId));
        } catch {
          throw new MailCredentialError('MAIL_CREDENTIAL_DECRYPT_FAILED', '邮箱凭据无法解密，请检查密钥配置或重新绑定');
        }
      } else if (isLegacyV1) {
        if (this.env.MIST_MAIL_REJECT_LEGACY_V1 === '1') {
          throw new MailCredentialError('MAIL_CREDENTIAL_DECRYPT_FAILED', '邮箱凭据格式已停用，请重新绑定');
        }
        // Backward-compatible read path strictly limited to legacy v1 ciphertext (v === 1 && aad === undefined).
        try {
          plain = this.decryptEnvelope(value);
          legacyV1 = true;
        } catch {
          throw new MailCredentialError('MAIL_CREDENTIAL_DECRYPT_FAILED', '邮箱凭据无法解密，请检查密钥配置或重新绑定');
        }
      } else {
        throw new MailCredentialError('MAIL_CREDENTIAL_DECRYPT_FAILED', '邮箱凭据无法解密，请检查密钥配置或重新绑定');
      }
    }
    let parsed: any;
    try { parsed = JSON.parse(plain.toString('utf8')); } catch {
      throw new MailCredentialError('MAIL_CREDENTIAL_CORRUPT', '邮箱凭据内容损坏');
    }
    if (!parsed || typeof parsed.username !== 'string' || typeof parsed.password !== 'string') {
      throw new MailCredentialError('MAIL_CREDENTIAL_CORRUPT', '邮箱凭据内容无效');
    }
    return { secret: { username: parsed.username, password: parsed.password }, legacyV1 };
  }
  /** Production (and any non-test/non-development environment) must not keep a reversible plain copy, nor store passwords inside a release directory that each deploy replaces. */
  static productionProblem(env: NodeJS.ProcessEnv = process.env): string | null {
    if (isPlaintextAllowedEnv(env)) return null;
    const key = typeof env.MIST_MAIL_CREDENTIAL_KEY === 'string' ? env.MIST_MAIL_CREDENTIAL_KEY.trim() : '';
    if (!key || key.length < 32) return '服务器未配置邮箱凭据加密密钥（MIST_MAIL_CREDENTIAL_KEY，至少 32 位）';
    if (isWeakCredentialKey(key)) return '邮箱凭据加密密钥过弱或仍为公开占位值（MIST_MAIL_CREDENTIAL_KEY）';
    const dir = typeof env.MIST_MAIL_CREDENTIAL_DIR === 'string' ? env.MIST_MAIL_CREDENTIAL_DIR.trim() : '';
    if (!dir) return '服务器未配置邮箱凭据持久目录（MIST_MAIL_CREDENTIAL_DIR）';
    if (!path.isAbsolute(dir)) return '邮箱凭据持久目录必须为绝对路径（MIST_MAIL_CREDENTIAL_DIR）';
    return null;
  }
  private async assertSafeDir(dir: string, create: boolean): Promise<string> {
    if (create) {
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    }
    const rootLstat = await fs.lstat(this.root);
    if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
      throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '邮箱凭据根目录非法');
    }
    const rootReal = await fs.realpath(this.root);
    if (dir !== this.root) {
      let dirExists = false;
      try {
        const dirLstat = await fs.lstat(dir);
        dirExists = true;
        if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) {
          throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '邮箱凭据工作区目录非法');
        }
      } catch (error: any) {
        if (error?.code !== 'ENOENT') throw error;
        if (!create) throw error;
      }
      if (!dirExists && create) {
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        const afterCreate = await fs.lstat(dir);
        if (afterCreate.isSymbolicLink() || !afterCreate.isDirectory()) {
          throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '邮箱凭据工作区目录非法');
        }
      }
    }
    const dirReal = await fs.realpath(dir);
    if (dirReal !== rootReal && !dirReal.startsWith(rootReal + path.sep)) {
      throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '邮箱凭据目录越出安全根目录');
    }
    if (create) {
      try { await fs.chmod(dirReal, 0o700); } catch { /* best-effort tighten */ }
    }
    return dirReal;
  }
  private async assertTargetRegularOrMissing(file: string): Promise<void> {
    try {
      const st = await fs.lstat(file);
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '邮箱凭据文件类型非法');
      }
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  private async writeAtomic(workspaceId: string, accountId: string, secret: MistMailSecret) {
    const { dir, file } = this.file(workspaceId, accountId);
    const encoded = this.seal(secret, workspaceId, accountId);
    let createdTemp: string | undefined;
    try {
      await this.assertSafeDir(dir, true);
      await this.assertTargetRegularOrMissing(file);
      const temporary = path.join(dir, `.${randomUUID()}.tmp`);
      const handle = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      createdTemp = temporary;
      try {
        await handle.chmod(0o600);
        await handle.writeFile(encoded);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await this.assertTargetRegularOrMissing(file);
      await fs.rename(temporary, file);
    } catch (error) {
      if (createdTemp) {
        try { await fs.rm(createdTemp, { force: true }); } catch { /* ignore temp cleanup failure */ }
      }
      throw error;
    }
  }
  private currentProductionProblem(): string | null {
    return MistMailCredentials.productionProblem({ ...this.env, ...(this.key !== undefined ? { MIST_MAIL_CREDENTIAL_KEY: this.key } : {}) });
  }
  async save(workspaceId: string, accountId: string, secret: MistMailSecret) {
    const problem = this.currentProductionProblem();
    if (problem) { console.error('[mail-credentials]', problem); throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', problem); }
    this.file(workspaceId, accountId);
    try {
      await withAccountLock(this.lockKey(workspaceId, accountId), () => this.writeAtomic(workspaceId, accountId, secret));
    } catch (error: any) {
      // Log only the sanitized error code; the path and secret never leave the server process.
      console.error('[mail-credentials] save failed', sanitizeErrorCode(error));
      throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '邮箱凭据无法保存，请联系平台管理员');
    }
  }
  async load(workspaceId: string, accountId: string): Promise<MistMailSecret | null> {
    const { dir, file } = this.file(workspaceId, accountId);
    try {
      await this.assertSafeDir(dir, false);
    } catch (error: any) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
    const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0);
    let handle;
    try { handle = await fs.open(file, readFlags); } catch (error: any) { if (error?.code === 'ENOENT') return null; throw error; }
    let raw: string;
    let opened: { secret: MistMailSecret; legacyV1: boolean };
    try {
      try {
        const st = await handle.stat();
        if (st.isDirectory()) {
          throw Object.assign(new Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' });
        }
        if (!st.isFile()) {
          throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '邮箱凭据文件类型非法');
        }
        if (st.size > 64 * 1024) {
          throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '邮箱凭据文件大小超出安全上限');
        }
        raw = await handle.readFile('utf8');
        opened = this.open(raw, workspaceId, accountId);
      } finally {
        await handle.close();
      }
    } catch (error: any) {
      const code = sanitizeErrorCode(error, 'MAIL_CREDENTIAL_DECRYPT_FAILED');
      console.warn('[mail-credentials] load failed', { workspaceId, accountId, code });
      if (isKnownCredentialError(error)) throw error;
      if (typeof error?.code === 'string' && error.code) throw error;
      throw new MailCredentialError('MAIL_CREDENTIAL_DECRYPT_FAILED', '邮箱凭据无法解密，请检查密钥配置或重新绑定');
    }
    if (opened.legacyV1 && this.key) {
      console.warn('[mail-credentials] legacy v1 decrypted', { code: 'MAIL_CREDENTIAL_LEGACY_V1', workspaceId, accountId });
      const problem = this.currentProductionProblem();
      if (problem) {
        console.warn('[mail-credentials] legacy v1 upgrade skipped', {
          code: 'MAIL_CREDENTIAL_LEGACY_V1_UPGRADE_SKIPPED',
          workspaceId,
          accountId,
        });
      } else {
        try {
          await withAccountLock(this.lockKey(workspaceId, accountId), async () => {
            await this.assertSafeDir(dir, false);
            let currentHandle;
            try {
              currentHandle = await fs.open(file, readFlags);
            } catch (error: any) {
              if (error?.code === 'ENOENT') return;
              throw error;
            }
            let currentRaw: string;
            try {
              const curStat = await currentHandle.stat();
              if (curStat.isDirectory()) {
                throw Object.assign(new Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' });
              }
              if (!curStat.isFile()) {
                throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '邮箱凭据文件类型非法');
              }
              if (curStat.size > 64 * 1024) {
                throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '邮箱凭据文件大小超出安全上限');
              }
              currentRaw = await currentHandle.readFile('utf8');
            } finally {
              await currentHandle.close();
            }
            if (currentRaw !== raw) return;
            await this.writeAtomic(workspaceId, accountId, opened.secret);
          });
        } catch (error: any) {
          console.warn('[mail-credentials] legacy v1 upgrade failed', {
            code: 'MAIL_CREDENTIAL_LEGACY_V1_UPGRADE_FAILED',
            workspaceId,
            accountId,
            errorCode: sanitizeErrorCode(error),
          });
        }
      }
    }
    return opened.secret;
  }
  async remove(workspaceId: string, accountId: string) {
    const { dir, file } = this.file(workspaceId, accountId);
    await withAccountLock(this.lockKey(workspaceId, accountId), async () => {
      try {
        await this.assertSafeDir(dir, false);
      } catch (error: any) {
        if (error?.code === 'ENOENT') return;
        throw error;
      }
      let st;
      try {
        st = await fs.lstat(file);
      } catch (error: any) {
        if (error?.code === 'ENOENT') return;
        throw error;
      }
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '邮箱凭据文件类型非法');
      }
      try {
        await fs.unlink(file);
      } catch (error: any) {
        if (error?.code !== 'ENOENT') throw error;
      }
    });
  }
}
