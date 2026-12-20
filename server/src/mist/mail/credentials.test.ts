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

  const encryptRaw = (secret: { username: string; password: string }, key: string, aad?: string) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(key).digest(), iv);
    if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
    const data = Buffer.concat([cipher.update(Buffer.from(JSON.stringify({ v: 1, ...secret }))), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
  };

  it('binds v2 AES-GCM ciphertext to workspaceId:accountId AAD, restricts legacy v1 fallback and upgrades lazily, and cleans temp files', async () => {
    const root = await dir();
    const prodEnv = { NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: strongKey, MIST_MAIL_CREDENTIAL_DIR: root };
    const store = new MistMailCredentials(root, strongKey, prodEnv);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(MistMailCredentials.productionProblem({ NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: strongKey, MIST_MAIL_CREDENTIAL_DIR: 'relative/creds' })).toContain('绝对路径');

    await store.save('ws-1', 'acc-a', { username: 'alice', password: 'pw-a' });
    const saved = await fs.readFile(path.join(root, 'ws-1', 'acc-a.json'), 'utf8');
    expect(JSON.parse(saved)).toMatchObject({ v: 2, aad: true });

    // Moving v2 ciphertext to another account or another workspace must fail authentication
    await fs.writeFile(path.join(root, 'ws-1', 'acc-b.json'), saved);
    await expect(store.load('ws-1', 'acc-b')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_DECRYPT_FAILED' });
    await fs.mkdir(path.join(root, 'ws-2'), { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(root, 'ws-2', 'acc-a.json'), saved);
    await expect(store.load('ws-2', 'acc-a')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_DECRYPT_FAILED' });

    // Legacy v1 ciphertext (v === 1 && aad === undefined) remains readable, logs redacted warning, and upgrades atomically to v2
    warn.mockClear();
    const legacySecret = { username: 'legacy-user@example.com', password: 'legacy-secret-password' };
    const v1Envelope = { v: 1, ...encryptRaw(legacySecret, strongKey) };
    const v1Path = path.join(root, 'ws-1', 'acc-v1.json');
    await fs.writeFile(v1Path, JSON.stringify(v1Envelope));
    await expect(store.load('ws-1', 'acc-v1')).resolves.toEqual(legacySecret);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[mail-credentials] legacy v1 decrypted', {
      code: 'MAIL_CREDENTIAL_LEGACY_V1',
      workspaceId: 'ws-1',
      accountId: 'acc-v1',
    });
    const warnSerialized = JSON.stringify(warn.mock.calls);
    expect(warnSerialized).not.toContain(strongKey);
    expect(warnSerialized).not.toContain(legacySecret.username);
    expect(warnSerialized).not.toContain(legacySecret.password);
    expect(warnSerialized).not.toContain(root);

    // File must now be upgraded to v2 with AAD and mode 0600, no temp files left, and second load must not warn
    const upgradedRaw = await fs.readFile(v1Path, 'utf8');
    expect(JSON.parse(upgradedRaw)).toMatchObject({ v: 2, aad: true });
    expect(upgradedRaw).not.toContain(legacySecret.password);
    expect(upgradedRaw).not.toContain(legacySecret.username);
    if (process.platform !== 'win32') {
      expect((await fs.stat(v1Path)).mode & 0o777).toBe(0o600);
    }
    warn.mockClear();
    await expect(store.load('ws-1', 'acc-v1')).resolves.toEqual(legacySecret);
    expect(warn).not.toHaveBeenCalled();
    // Upgraded v1->v2 ciphertext must now reject cross-account replay
    await fs.writeFile(path.join(root, 'ws-1', 'acc-v1-copy.json'), upgradedRaw);
    await expect(store.load('ws-1', 'acc-v1-copy')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_DECRYPT_FAILED' });

    // Failed rename during save() must remove the temporary file
    const renameSpy = vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
    await expect(store.save('ws-1', 'acc-fail', { username: 'x', password: 'y' })).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
    renameSpy.mockRestore();
    const files = await fs.readdir(path.join(root, 'ws-1'));
    expect(files.some(name => name.endsWith('.tmp'))).toBe(false);
  });

  it('rejects non-standard envelopes, supports MIST_MAIL_REJECT_LEGACY_V1=1, and keeps reading when legacy v1 upgrade write fails', async () => {
    const root = await dir();
    const prodEnv = { NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: strongKey, MIST_MAIL_CREDENTIAL_DIR: root };
    const store = new MistMailCredentials(root, strongKey, prodEnv);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await fs.mkdir(path.join(root, 'ws-1'), { recursive: true, mode: 0o700 });

    const secret = { username: 'user-check@example.com', password: 'super-secret-value-99' };
    const noAad = encryptRaw(secret, strongKey);
    const withAad = (acc: string) => encryptRaw(secret, strongKey, `ws-1:${acc}`);

    const rejectedCases: Array<{ id: string; envelope: Record<string, unknown> }> = [
      { id: 'acc-v3-noaad', envelope: { v: 3, ...noAad } },
      { id: 'acc-v3-aad', envelope: { v: 3, aad: true, ...withAad('acc-v3-aad') } },
      { id: 'acc-v1-aad-false', envelope: { v: 1, aad: false, ...noAad } },
      { id: 'acc-v1-aad-null', envelope: { v: 1, aad: null, ...noAad } },
      { id: 'acc-v2-aad-false', envelope: { v: 2, aad: false, ...withAad('acc-v2-aad-false') } },
      { id: 'acc-v2-aad-missing', envelope: { v: 2, ...withAad('acc-v2-aad-missing') } },
      { id: 'acc-no-v-noaad', envelope: { ...noAad } },
      { id: 'acc-no-v-aad', envelope: { aad: true, ...withAad('acc-no-v-aad') } },
      { id: 'acc-v1-with-aad', envelope: { v: 1, aad: true, ...withAad('acc-v1-with-aad') } },
    ];
    for (const item of rejectedCases) {
      await fs.writeFile(path.join(root, 'ws-1', `${item.id}.json`), JSON.stringify(item.envelope));
      await expect(store.load('ws-1', item.id)).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_DECRYPT_FAILED' });
    }
    expect(JSON.stringify(warn.mock.calls)).not.toContain('MAIL_CREDENTIAL_LEGACY_V1');

    // Explicit kill switch MIST_MAIL_REJECT_LEGACY_V1=1 hard-rejects legitimate legacy v1 without warning/rewriting, while still reading valid v2
    await store.save('ws-1', 'acc-v2-ok', secret);
    const strictStore = new MistMailCredentials(root, strongKey, { ...prodEnv, MIST_MAIL_REJECT_LEGACY_V1: '1' });
    await expect(strictStore.load('ws-1', 'acc-v2-ok')).resolves.toEqual(secret);
    const v1Raw = JSON.stringify({ v: 1, ...noAad });
    const v1RejectPath = path.join(root, 'ws-1', 'acc-v1-reject.json');
    await fs.writeFile(v1RejectPath, v1Raw);
    warn.mockClear();
    await expect(strictStore.load('ws-1', 'acc-v1-reject')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_DECRYPT_FAILED' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('MAIL_CREDENTIAL_LEGACY_V1');
    await expect(fs.readFile(v1RejectPath, 'utf8')).resolves.toBe(v1Raw);
    expect((await fs.readdir(path.join(root, 'ws-1'))).some(name => name.endsWith('.tmp'))).toBe(false);

    // Downgrading a valid v2 envelope to { v: 1, iv, tag, data } must be rejected without rewriting disk
    const v2Saved = JSON.parse(await fs.readFile(path.join(root, 'ws-1', 'acc-v2-ok.json'), 'utf8'));
    const downgradedRaw = JSON.stringify({ v: 1, iv: v2Saved.iv, tag: v2Saved.tag, data: v2Saved.data });
    const downgradedPath = path.join(root, 'ws-1', 'acc-v2-downgrade.json');
    await fs.writeFile(downgradedPath, downgradedRaw);
    warn.mockClear();
    await expect(store.load('ws-1', 'acc-v2-downgrade')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_DECRYPT_FAILED' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('MAIL_CREDENTIAL_LEGACY_V1');
    await expect(fs.readFile(downgradedPath, 'utf8')).resolves.toBe(downgradedRaw);

    // Non-standard iv/tag lengths and malformed non-production plain envelopes must be rejected
    await fs.writeFile(path.join(root, 'ws-1', 'acc-bad-iv.json'), JSON.stringify({ v: 2, aad: true, iv: randomBytes(16).toString('base64'), tag: randomBytes(16).toString('base64'), data: Buffer.from('x').toString('base64') }));
    await expect(store.load('ws-1', 'acc-bad-iv')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_DECRYPT_FAILED' });
    await fs.writeFile(path.join(root, 'ws-1', 'acc-bad-tag.json'), JSON.stringify({ v: 2, aad: true, iv: randomBytes(12).toString('base64'), tag: randomBytes(12).toString('base64'), data: Buffer.from('x').toString('base64') }));
    await expect(store.load('ws-1', 'acc-bad-tag')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_DECRYPT_FAILED' });
    const devStore = new MistMailCredentials(root, undefined, { NODE_ENV: 'test' });
    const plainPayload = Buffer.from(JSON.stringify({ v: 1, ...secret })).toString('base64');
    await fs.writeFile(path.join(root, 'ws-1', 'acc-plain-v2.json'), JSON.stringify({ v: 2, plain: plainPayload }));
    await expect(devStore.load('ws-1', 'acc-plain-v2')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_CORRUPT' });
    await fs.writeFile(path.join(root, 'ws-1', 'acc-plain-mixed.json'), JSON.stringify({ v: 1, plain: plainPayload, iv: noAad.iv }));
    await expect(devStore.load('ws-1', 'acc-plain-mixed')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_CORRUPT' });

    // Upgrade write failure must still return valid legacy v1 secret, log redacted warning, and clean up temp files
    warn.mockClear();
    const renameSpy = vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error(`denied ${root} ${secret.password}`), { code: 'EACCES' }));
    await expect(store.load('ws-1', 'acc-v1-reject')).resolves.toEqual(secret);
    renameSpy.mockRestore();
    expect(warn).toHaveBeenCalledWith('[mail-credentials] legacy v1 decrypted', {
      code: 'MAIL_CREDENTIAL_LEGACY_V1',
      workspaceId: 'ws-1',
      accountId: 'acc-v1-reject',
    });
    expect(warn).toHaveBeenCalledWith('[mail-credentials] legacy v1 upgrade failed', {
      code: 'MAIL_CREDENTIAL_LEGACY_V1_UPGRADE_FAILED',
      workspaceId: 'ws-1',
      accountId: 'acc-v1-reject',
      errorCode: 'EACCES',
    });
    // Malformed error.code on upgrade failure must fall back to 'UNKNOWN'
    warn.mockClear();
    const badCodeSpy = vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('boom'), { code: `bad-code:${secret.password}:${root}` }));
    await expect(store.load('ws-1', 'acc-v1-reject')).resolves.toEqual(secret);
    badCodeSpy.mockRestore();
    expect(warn).toHaveBeenCalledWith('[mail-credentials] legacy v1 upgrade failed', {
      code: 'MAIL_CREDENTIAL_LEGACY_V1_UPGRADE_FAILED',
      workspaceId: 'ws-1',
      accountId: 'acc-v1-reject',
      errorCode: 'UNKNOWN',
    });
    const serialized = JSON.stringify(warn.mock.calls);
    expect(serialized).not.toContain(strongKey);
    expect(serialized).not.toContain(secret.username);
    expect(serialized).not.toContain(secret.password);
    expect(serialized).not.toContain(root);
    expect(await fs.readFile(v1RejectPath, 'utf8')).toBe(v1Raw);
    expect((await fs.readdir(path.join(root, 'ws-1'))).some(name => name.endsWith('.tmp'))).toBe(false);
  });

  it('serializes lazy v1 upgrade against concurrent save(), remove(), and duplicate load() calls', async () => {
    const root = await dir();
    const prodEnv = { NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: strongKey, MIST_MAIL_CREDENTIAL_DIR: root };
    const store = new MistMailCredentials(root, strongKey, prodEnv);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await fs.mkdir(path.join(root, 'ws-1'), { recursive: true, mode: 0o700 });

    const oldSecret = { username: 'old@example.com', password: 'old-password-111' };
    const newSecret = { username: 'new@example.com', password: 'new-password-222' };
    const v1Raw = JSON.stringify({ v: 1, ...encryptRaw(oldSecret, strongKey) });

    // (1) Concurrent save(newSecret) between initial v1 read and lazy upgrade must NOT be rolled back
    const raceSaveFile = path.join(root, 'ws-1', 'acc-race-save.json');
    await fs.writeFile(raceSaveFile, v1Raw);
    const origOpen = fs.open;
    let injectedSave = false;
    const openSpy1 = vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await origOpen(...args);
      if (!injectedSave && args[0] === raceSaveFile) {
        injectedSave = true;
        const origReadFile = handle.readFile.bind(handle);
        handle.readFile = (async (...rArgs: any[]) => {
          const content = await (origReadFile as any)(...rArgs);
          await store.save('ws-1', 'acc-race-save', newSecret);
          return content;
        }) as typeof handle.readFile;
      }
      return handle;
    });
    await expect(store.load('ws-1', 'acc-race-save')).resolves.toEqual(oldSecret);
    openSpy1.mockRestore();
    await expect(store.load('ws-1', 'acc-race-save')).resolves.toEqual(newSecret);
    expect(JSON.parse(await fs.readFile(raceSaveFile, 'utf8'))).toMatchObject({ v: 2, aad: true });

    // (2) Concurrent remove() between initial v1 read and lazy upgrade must NOT resurrect deleted credential
    const raceRmFile = path.join(root, 'ws-1', 'acc-race-rm.json');
    await fs.writeFile(raceRmFile, v1Raw);
    let injectedRm = false;
    const openSpy2 = vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await origOpen(...args);
      if (!injectedRm && args[0] === raceRmFile) {
        injectedRm = true;
        const origReadFile = handle.readFile.bind(handle);
        handle.readFile = (async (...rArgs: any[]) => {
          const content = await (origReadFile as any)(...rArgs);
          await store.remove('ws-1', 'acc-race-rm');
          return content;
        }) as typeof handle.readFile;
      }
      return handle;
    });
    await expect(store.load('ws-1', 'acc-race-rm')).resolves.toEqual(oldSecret);
    openSpy2.mockRestore();
    await expect(store.load('ws-1', 'acc-race-rm')).resolves.toBeNull();

    // (3) Concurrent Promise.all([load(), load()]) on the same legacy v1 returns valid secret twice, upgrades once, and leaves no temp files
    const raceDupFile = path.join(root, 'ws-1', 'acc-race-dup.json');
    await fs.writeFile(raceDupFile, v1Raw);
    let openCount = 0;
    let readDone = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>(resolve => { releaseBarrier = resolve; });
    const renameSpy = vi.spyOn(fs, 'rename');
    const openSpy3 = vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await origOpen(...args);
      if (args[0] === raceDupFile && openCount < 2) {
        openCount += 1;
        const origReadFile = handle.readFile.bind(handle);
        handle.readFile = (async (...rArgs: any[]) => {
          const content = await (origReadFile as any)(...rArgs);
          readDone += 1;
          if (readDone === 2) releaseBarrier();
          await barrier;
          return content;
        }) as typeof handle.readFile;
      }
      return handle;
    });
    const [r1, r2] = await Promise.all([store.load('ws-1', 'acc-race-dup'), store.load('ws-1', 'acc-race-dup')]);
    openSpy3.mockRestore();
    expect(r1).toEqual(oldSecret);
    expect(r2).toEqual(oldSecret);
    expect(renameSpy).toHaveBeenCalledTimes(1);
    renameSpy.mockRestore();
    expect(JSON.parse(await fs.readFile(raceDupFile, 'utf8'))).toMatchObject({ v: 2, aad: true });
    await expect(store.load('ws-1', 'acc-race-dup')).resolves.toEqual(oldSecret);
    expect((await fs.readdir(path.join(root, 'ws-1'))).some(name => name.endsWith('.tmp'))).toBe(false);
  });

  it('reports a filesystem failure as a store error and logs only the error code', async () => {
    const root = path.join(await dir(), 'file');await fs.writeFile(root, 'not a directory');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = new MistMailCredentials(root, undefined, { NODE_ENV: 'test' });
    await expect(store.save('ws-1', 'acc-1', { username: 'a', password: 'secret-value' })).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
    expect(log).toHaveBeenCalledWith('[mail-credentials] save failed', expect.any(String));
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret-value');expect(JSON.stringify(log.mock.calls)).not.toContain(root);
  });

  it('W165 P2-8: fails closed for unknown/unset NODE_ENV and skips legacy v1->v2 rewrite when productionProblem reports a weak key', async () => {
    const root = await dir();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    // Unset or unknown NODE_ENV (e.g. staging) fails closed for plaintext save/load and productionProblem
    for (const badEnv of [{}, { NODE_ENV: '' }, { NODE_ENV: 'staging' }] as NodeJS.ProcessEnv[]) {
      expect(MistMailCredentials.productionProblem({ ...badEnv, MIST_MAIL_CREDENTIAL_DIR: root })).toContain('MIST_MAIL_CREDENTIAL_KEY');
      const closedStore = new MistMailCredentials(root, undefined, badEnv);
      await expect(closedStore.save('ws-1', 'acc-closed', { username: 'u', password: 'pw' })).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
    }
    const devStore = new MistMailCredentials(root, undefined, { NODE_ENV: 'development' });
    await devStore.save('ws-1', 'acc-dev-plain', { username: 'u', password: 'dev-plain-password' });
    await expect(devStore.load('ws-1', 'acc-dev-plain')).resolves.toEqual({ username: 'u', password: 'dev-plain-password' });
    const stagingStore = new MistMailCredentials(root, undefined, { NODE_ENV: 'staging' });
    await expect(stagingStore.load('ws-1', 'acc-dev-plain')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_PLAIN_FORBIDDEN' });

    // Legacy v1 encrypted with a weak key must remain readable in production, MUST NOT rewrite v2 using weak key
    const weakKey = 'x'.repeat(32);
    const v1Secret = { username: 'legacy@example.com', password: 'legacy-password-pw' };
    const v1Raw = JSON.stringify({ v: 1, ...encryptRaw(v1Secret, weakKey) });
    const v1File = path.join(root, 'ws-1', 'acc-weak-v1.json');
    await fs.writeFile(v1File, v1Raw);
    const weakProdStore = new MistMailCredentials(root, weakKey, { NODE_ENV: 'production', MIST_MAIL_CREDENTIAL_KEY: weakKey, MIST_MAIL_CREDENTIAL_DIR: root });
    warn.mockClear();
    await expect(weakProdStore.load('ws-1', 'acc-weak-v1')).resolves.toEqual(v1Secret);
    expect(warn).toHaveBeenCalledWith('[mail-credentials] legacy v1 upgrade skipped', {
      code: 'MAIL_CREDENTIAL_LEGACY_V1_UPGRADE_SKIPPED',
      workspaceId: 'ws-1',
      accountId: 'acc-weak-v1',
    });
    expect(await fs.readFile(v1File, 'utf8')).toBe(v1Raw);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(weakKey);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(v1Secret.password);
  });
});
