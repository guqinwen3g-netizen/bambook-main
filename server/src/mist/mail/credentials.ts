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

function isWeakCredentialKey(raw: string): boolean {
  const key = raw.trim();
  if (key.length < 32) return true;
  if (KNOWN_PUBLIC_KEYS.has(key.toLowerCase())) return true;
  if (WEAK_PLACEHOLDER_KEY.test(key)) return true;
  // Require reasonable character diversity so repeated-character placeholders like "x".repeat(32) are rejected.
  if (new Set(key).size < 8) return true;
  return false;
}

export class MistMailCredentials {
  readonly root: string;
  /** key 可选：配置 MIST_MAIL_CREDENTIAL_KEY 时以 AES-256-GCM 加密落盘。 */
  constructor(root: string, private readonly key = process.env.MIST_MAIL_CREDENTIAL_KEY, private readonly env: NodeJS.ProcessEnv = process.env) { this.root = path.resolve(root); }
  private file(workspaceId: string, accountId: string) {
    if (!ID.test(workspaceId) || !ID.test(accountId)) throw new Error('邮箱凭据编号无效');
    return { dir: path.join(this.root, workspaceId), file: path.join(this.root, workspaceId, `${accountId}.json`) };
  }
  private seal(value: MistMailSecret) {
    const plain = Buffer.from(JSON.stringify({ v: 1, ...value }));
    if (!this.key) {
      if (this.env.NODE_ENV === 'production') throw Object.assign(new Error('生产环境禁止明文保存邮箱凭据'), { code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
      return JSON.stringify({ v: 1, plain: plain.toString('base64') });
    }
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(this.key).digest(), iv);
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
  }
  private open(raw: string): MistMailSecret | null {
    const value = JSON.parse(raw);
    let plain: Buffer;
    if (typeof value.plain === 'string') {
      if (this.env.NODE_ENV === 'production') {
        throw Object.assign(new Error('生产环境禁止读取历史明文邮箱凭据，请重新绑定'), { code: 'MAIL_CREDENTIAL_PLAIN_FORBIDDEN' });
      }
      plain = Buffer.from(value.plain, 'base64');
    } else {
      if (!this.key) throw Object.assign(new Error('缺少邮箱凭据解密密钥'), { code: 'MAIL_CREDENTIAL_KEY_MISSING' });
      const decipher = createDecipheriv('aes-256-gcm', createHash('sha256').update(this.key).digest(), Buffer.from(value.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
      plain = Buffer.concat([decipher.update(Buffer.from(value.data, 'base64')), decipher.final()]);
    }
    const parsed = JSON.parse(plain.toString('utf8'));
    return typeof parsed.username === 'string' && typeof parsed.password === 'string' ? { username: parsed.username, password: parsed.password } : null;
  }
  /** Production must not keep a reversible plain copy, nor store passwords inside a release directory that each deploy replaces. */
  static productionProblem(env: NodeJS.ProcessEnv = process.env): string | null {
    if (env.NODE_ENV !== 'production') return null;
    const key = typeof env.MIST_MAIL_CREDENTIAL_KEY === 'string' ? env.MIST_MAIL_CREDENTIAL_KEY.trim() : '';
    if (!key || key.length < 32) return '服务器未配置邮箱凭据加密密钥（MIST_MAIL_CREDENTIAL_KEY，至少 32 位）';
    if (isWeakCredentialKey(key)) return '邮箱凭据加密密钥过弱或仍为公开占位值（MIST_MAIL_CREDENTIAL_KEY）';
    if (!env.MIST_MAIL_CREDENTIAL_DIR) return '服务器未配置邮箱凭据持久目录（MIST_MAIL_CREDENTIAL_DIR）';
    return null;
  }
  async save(workspaceId: string, accountId: string, secret: MistMailSecret) {
    const problem = MistMailCredentials.productionProblem({ ...this.env, ...(this.key !== undefined ? { MIST_MAIL_CREDENTIAL_KEY: this.key } : {}) });
    if (problem) { console.error('[mail-credentials]', problem); throw Object.assign(new Error(problem), { code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' }); }
    const { dir, file } = this.file(workspaceId, accountId);
    try {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const temporary = path.join(dir, `.${randomUUID()}.tmp`);
      const handle = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await handle.writeFile(this.seal(secret)); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temporary, file);
    } catch (error: any) {
      // Log only the filesystem code; the path and secret never leave the server process.
      console.error('[mail-credentials] save failed', error?.code || 'UNKNOWN');
      throw Object.assign(new Error('邮箱凭据无法保存，请联系平台管理员'), { code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
    }
  }
  async load(workspaceId: string, accountId: string): Promise<MistMailSecret | null> {
    const { file } = this.file(workspaceId, accountId);
    let handle;
    try { handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW); } catch (error: any) { if (error?.code === 'ENOENT') return null; throw error; }
    try {
      return this.open(await handle.readFile('utf8'));
    } catch (error: any) {
      const code = typeof error?.code === 'string' && error.code ? error.code : 'MAIL_CREDENTIAL_DECRYPT_FAILED';
      console.warn('[mail-credentials] load failed', { workspaceId, accountId, code });
      return null;
    } finally {
      await handle.close();
    }
  }
  async remove(workspaceId: string, accountId: string) {
    const { file } = this.file(workspaceId, accountId);
    await fs.rm(file, { force: true });
  }
}
