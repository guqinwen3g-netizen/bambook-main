import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MistMailCredentials } from './credentials';

describe('邮箱凭据存储（生产前置条件）', () => {
  const dirs: string[] = [];
  afterEach(async () => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true }); });
  const dir = async () => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'mail-cred-')); dirs.push(d); return d; };
  const strongKey = 'A9f2mQ7zK4pL8xW1rV6tB3nC5yH0jD2s9E4uG7iO1qZ6';

  it('refuses to store a password in production without a strong encryption key or a persistent directory', async () => {
    const root = await dir(); vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(MistMailCredentials.productionProblem({ NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_DIR: root })).toContain('MIST_MAIL_CREDENTIAL_KEY');
    expect(MistMailCredentials.productionProblem({ NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: strongKey })).toContain('MIST_MAIL_CREDENTIAL_DIR');
    expect(MistMailCredentials.productionProblem({ NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: 'short', MIST_MAIL_CREDENTIAL_DIR: root })).toContain('至少 32 位');
    expect(MistMailCredentials.productionProblem({ NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: 'x'.repeat(32), MIST_MAIL_CREDENTIAL_DIR: root })).toContain('过弱或仍为公开占位值');
    expect(MistMailCredentials.productionProblem({ NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: 'change-me-in-production-at-least-32-chars', MIST_MAIL_CREDENTIAL_DIR: root })).toContain('过弱或仍为公开占位值');
    expect(MistMailCredentials.productionProblem({ NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: 'replace-with-a-long-random-secret', MIST_MAIL_CREDENTIAL_DIR: root })).toContain('过弱或仍为公开占位值');
    const store = new MistMailCredentials(root, undefined, { NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_DIR: root });
    await expect(store.save('ws-1', 'acc-1', { username: 'a', password: 'secret-value' })).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
    await expect(fs.readdir(root)).resolves.toEqual([]);
  });

  it('encrypts in production with a strong key, so the password is not on disk in a reversible plain form', async () => {
    const root = await dir(), env = { NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: strongKey, MIST_MAIL_CREDENTIAL_DIR: root };
    const store = new MistMailCredentials(root, env.MIST_MAIL_CREDENTIAL_KEY, env);
    await store.save('ws-1', 'acc-1', { username: 'a', password: 'secret-value' });
    const raw = await fs.readFile(path.join(root, 'ws-1', 'acc-1.json'), 'utf8');
    expect(raw).not.toContain('secret-value'); expect(JSON.parse(raw)).not.toHaveProperty('plain');
    expect(Buffer.from(JSON.parse(raw).data, 'base64').toString()).not.toContain('secret-value');
    await expect(store.load('ws-1', 'acc-1')).resolves.toEqual({ username: 'a', password: 'secret-value' });
  });

  it('rejects legacy plaintext credentials in production while keeping non-production test compatibility, and distinguishes ENOENT from decrypt failure', async () => {
    const root = await dir();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const devStore = new MistMailCredentials(root, undefined, { NODE_ENV: 'test' });
    // ENOENT returns null quietly without warning
    await expect(devStore.load('ws-1', 'missing')).resolves.toBeNull();
    expect(warn).not.toHaveBeenCalled();

    // Non-production writes and reads plaintext for compatibility
    await devStore.save('ws-1', 'acc-plain', { username: 'u', password: 'legacy-secret-value' });
    await expect(devStore.load('ws-1', 'acc-plain')).resolves.toEqual({ username: 'u', password: 'legacy-secret-value' });

    // Production refuses to open legacy plaintext, rethrows typed error, and logs warning without leaking secret or path
    const prodEnv = { NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: strongKey, MIST_MAIL_CREDENTIAL_DIR: root };
    const prodStore = new MistMailCredentials(root, prodEnv.MIST_MAIL_CREDENTIAL_KEY, prodEnv);
    await expect(prodStore.load('ws-1', 'acc-plain')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_PLAIN_FORBIDDEN' });
    expect(warn).toHaveBeenCalledWith('[mail-credentials] load failed', { workspaceId: 'ws-1', accountId: 'acc-plain', code: 'MAIL_CREDENTIAL_PLAIN_FORBIDDEN' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('legacy-secret-value');
    expect(JSON.stringify(warn.mock.calls)).not.toContain(root);

    // Encrypted credential loaded with wrong key throws MAIL_CREDENTIAL_DECRYPT_FAILED
    warn.mockClear();
    await prodStore.save('ws-1', 'acc-enc', { username: 'u', password: 'enc-secret-value' });
    const wrongKeyStore = new MistMailCredentials(root, 'Z1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9', prodEnv);
    await expect(wrongKeyStore.load('ws-1', 'acc-enc')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_DECRYPT_FAILED' });
    expect(warn).toHaveBeenCalledWith('[mail-credentials] load failed', { workspaceId: 'ws-1', accountId: 'acc-enc', code: 'MAIL_CREDENTIAL_DECRYPT_FAILED' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('enc-secret-value');

    // Missing key throws MAIL_CREDENTIAL_KEY_MISSING; corrupt JSON throws MAIL_CREDENTIAL_CORRUPT
    const noKeyStore = new MistMailCredentials(root, undefined, { NODE_ENV: 'test' });
    await expect(noKeyStore.load('ws-1', 'acc-enc')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_KEY_MISSING' });
    await fs.writeFile(path.join(root, 'ws-1', 'acc-corrupt.json'), '{not-json');
    await expect(prodStore.load('ws-1', 'acc-corrupt')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_CORRUPT' });

    // Non-ENOENT open error (e.g. directory at credential file path) rethrows instead of returning null
    await fs.mkdir(path.join(root, 'ws-1', 'acc-dir.json'));
    await expect(prodStore.load('ws-1', 'acc-dir')).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('binds v2 AES-GCM ciphertext to workspaceId:accountId AAD while keeping legacy v1 readable, cleans temp files, and rejects relative prod dirs', async () => {
    const root = await dir();
    const prodEnv = { NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: strongKey, MIST_MAIL_CREDENTIAL_DIR: root };
    const store = new MistMailCredentials(root, strongKey, prodEnv);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(MistMailCredentials.productionProblem({ NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: strongKey, MIST_MAIL_CREDENTIAL_DIR: 'relative/creds' })).toContain('绝对路径');

    await store.save('ws-1', 'acc-a', { username: 'alice', password: 'pw-a' });
    const saved = await fs.readFile(path.join(root, 'ws-1', 'acc-a.json'), 'utf8');
    expect(JSON.parse(saved)).toMatchObject({ v: 2, aad: true });

    // Moving v2 ciphertext to another account must fail authentication
    await fs.writeFile(path.join(root, 'ws-1', 'acc-b.json'), saved);
    await expect(store.load('ws-1', 'acc-b')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_DECRYPT_FAILED' });

    // Legacy v1 ciphertext written without AAD remains readable
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(strongKey).digest(), iv);
    const data = Buffer.concat([cipher.update(Buffer.from(JSON.stringify({ v: 1, username: 'legacy', password: 'legacy-pw' }))), cipher.final()]);
    await fs.writeFile(path.join(root, 'ws-1', 'acc-v1.json'), JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }));
    await expect(store.load('ws-1', 'acc-v1')).resolves.toEqual({ username: 'legacy', password: 'legacy-pw' });

    // Failed rename during save() must remove the temporary file
    const renameSpy = vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
    await expect(store.save('ws-1', 'acc-fail', { username: 'x', password: 'y' })).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
    renameSpy.mockRestore();
    const files = await fs.readdir(path.join(root, 'ws-1'));
    expect(files.some(name => name.endsWith('.tmp'))).toBe(false);
  });

  it('reports a filesystem failure as a store error and logs only the error code', async () => {
    const root = path.join(await dir(), 'file');await fs.writeFile(root, 'not a directory');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = new MistMailCredentials(root, undefined, { NODE_ENV: 'test' });
    await expect(store.save('ws-1', 'acc-1', { username: 'a', password: 'secret-value' })).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
    expect(log).toHaveBeenCalledWith('[mail-credentials] save failed', expect.any(String));
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret-value');expect(JSON.stringify(log.mock.calls)).not.toContain(root);
  });
});
