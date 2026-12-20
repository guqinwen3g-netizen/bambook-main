import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs, { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexSubscriptionService } from './codexSubscription';
import { createPlatformProviderStore, isForbiddenProductionHost, isPrivateOrSpecialIp, keyHint, normalizeBaseUrl, PlatformProviderError, SUBSCRIPTION_SLOT } from './platformProviders';

describe('platformProviders SSRF protection', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  afterEach(() => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  });

  it.each([
    'http://localhost:11434/v1',
    'https://localhost:8443/v1',
    'https://sub.localhost/v1',
    'http://127.0.0.1:11434/v1',
    'https://127.0.0.1/v1',
    'https://127.1.2.3/v1',
    'https://0.0.0.0/v1',
    'https://10.0.0.1/v1',
    'https://172.16.0.1/v1',
    'https://172.31.255.254/v1',
    'https://192.168.1.1/v1',
    'https://169.254.169.254/latest/meta-data', // AWS/GCP/Tencent metadata
    'https://100.100.100.200/latest/meta-data', // Alibaba CGNAT metadata
    'https://[::1]/v1',
    'http://[::1]:11434/v1',
    'https://[::ffff:127.0.0.1]/v1',
    'https://[::ffff:169.254.169.254]/v1',
    'https://[::ffff:10.0.0.5]/v1',
    'https://[fd00::1]/v1',
    'https://[fe80::1]/v1',
    'https://[::]/v1',
    'https://[0:0:0:0:0:0:0:1]/v1',
    'https://[::0:1]/v1',
    'https://[0::0]/v1',
    'https://[::ffff:0:127.0.0.1]/v1',
    'https://[::ffff:0:8.8.8.8]/v1',
    'https://[64:ff9b::127.0.0.1]/v1',
    'https://[64:ff9b::169.254.169.254]/v1',
    'https://[64:ff9b:1::1]/v1',
    'https://[64:ff9b:1::8.8.8.8]/v1',
    'https://[2002:7f00:1::1]/v1',
    'https://[2002:a9fe:a9fe::1]/v1',
    'https://[2002:0808:0808::1]/v1',
    'https://[2001::1]/v1',
    'https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/v1',
    'https://[100::1]/v1',
    'https://[2001:db8::1]/v1',
    'https://[ff02::1]/v1',
    'https://0x7f000001/v1',
    'https://2130706433/v1',
    'https://redis/v1',
    'https://metadata.google.internal/v1',
    'https://metadata.goog/computeMetadata/v1',
    'https://sub.metadata.goog/v1',
    'https://metadata.tencentyun.com/latest/meta-data',
    'https://METADATA.TENCENTYUN.COM./latest/meta-data',
    'https://internal.tencentyun.com/v1',
    'https://mirrors.tencentyun.com/v1',
    'https://metadata.azure.com/metadata/instance',
    'https://metadata.nic.google/v1',
    'https://169.254.0.23/latest/meta-data',
    'https://api.default.svc/v1',
    'https://internal-gateway.local/v1',
    'http://api.openai.com/v1',
  ])('blocks private/loopback/internal/non-HTTPS URL in production: %s', (badUrl) => {
    process.env.NODE_ENV = 'production';
    expect(() => normalizeBaseUrl(badUrl)).toThrow();
  });

  it.each([
    'https://ark.cn-beijing.volces.com/api/v3/',
    'https://api.openai.com/v1',
    'https://api.anthropic.com/v1',
    'https://api.hunyuan.cloud.tencent.com/v1',
    'https://dashscope.aliyuncs.com/compatible-mode/v1',
    'https://8.8.8.8/v1',
    'https://[2001:4860:4860::8888]/v1',
    'https://[2606:4700:4700::1111]/v1',
  ])('allows public HTTPS AI endpoints in production: %s', (goodUrl) => {
    process.env.NODE_ENV = 'production';
    expect(normalizeBaseUrl(goodUrl)).toBe(goodUrl.replace(/\/+$/, ''));
  });

  it('still allows localhost/127.0.0.1/[::1] HTTP in non-production for local model debugging', () => {
    process.env.NODE_ENV = 'development';
    expect(normalizeBaseUrl('http://localhost:11434/v1/')).toBe('http://localhost:11434/v1');
    expect(normalizeBaseUrl('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434/v1');
    expect(normalizeBaseUrl('http://[::1]:11434/v1')).toBe('http://[::1]:11434/v1');
  });

  it('correctly classifies public vs private/special hostnames including IPv6 bypass vectors', () => {
    expect(isForbiddenProductionHost('ark.cn-beijing.volces.com')).toBe(false);
    expect(isForbiddenProductionHost('172.32.0.1')).toBe(false);
    expect(isForbiddenProductionHost('2001:4860:4860::8888')).toBe(false);
    expect(isForbiddenProductionHost('172.16.0.1')).toBe(true);
    expect(isForbiddenProductionHost('::ffff:7f00:1')).toBe(true);
    expect(isForbiddenProductionHost('::ffff:a9fe:a9fe')).toBe(true);
    expect(isForbiddenProductionHost('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isForbiddenProductionHost('::0:1')).toBe(true);
    expect(isForbiddenProductionHost('0::0')).toBe(true);
    expect(isForbiddenProductionHost('fe80::1%eth0')).toBe(true);
    expect(isForbiddenProductionHost('fe80::1%eth0.1')).toBe(true);
    expect(isForbiddenProductionHost('::1%lo0')).toBe(true);
    expect(isForbiddenProductionHost('::ffff:0:127.0.0.1')).toBe(true);
    expect(isForbiddenProductionHost('::ffff:0:8.8.8.8')).toBe(true);
    expect(isForbiddenProductionHost('64:ff9b::10.0.0.1')).toBe(true);
    expect(isForbiddenProductionHost('64:ff9b:1::8.8.8.8')).toBe(true);
    expect(isForbiddenProductionHost('2002:7f00:1::1')).toBe(true);
    expect(isForbiddenProductionHost('2001::1')).toBe(true);
    expect(isForbiddenProductionHost('100::1')).toBe(true);
    expect(isForbiddenProductionHost('2001:db8::1')).toBe(true);
    expect(isForbiddenProductionHost('0177.0.0.1')).toBe(true);
    expect(isForbiddenProductionHost('127.1')).toBe(true);
    expect(isForbiddenProductionHost('metadata.tencentyun.com')).toBe(true);
    expect(isForbiddenProductionHost('sub.tencentyun.com')).toBe(true);
    expect(isForbiddenProductionHost('api.hunyuan.cloud.tencent.com')).toBe(false);
    expect(isPrivateOrSpecialIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrSpecialIp('169.254.0.23')).toBe(true);
    expect(isPrivateOrSpecialIp('100.100.100.200')).toBe(true);
    expect(isPrivateOrSpecialIp('::ffff:169.254.169.254')).toBe(true);
    expect(isPrivateOrSpecialIp('fe80::1%eth0')).toBe(true);
    expect(isPrivateOrSpecialIp('not-an-ip')).toBe(true);
    expect(isPrivateOrSpecialIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrSpecialIp('2001:4860:4860::8888')).toBe(false);
  });
});

describe('platformProviders store hardening', () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const d = mkdtempSync(path.join(tmpdir(), 'platform-providers-hardening-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  const sample = (name: string) => ({
    name,
    baseUrl: 'https://ark.example.test/api/v3',
    model: 'demo-model',
    apiKey: 'sk-test-1234',
  });

  it('fails closed with 503 on corrupt JSON instead of wiping existing providers', () => {
    const dir = makeDir();
    const file = path.join(dir, 'platform-api-providers.json');
    writeFileSync(file, '{corrupt', 'utf8');
    const store = createPlatformProviderStore({ dir });

    expect(() => store.list()).toThrow(PlatformProviderError);
    try { store.list(); } catch (err) { expect((err as PlatformProviderError).status).toBe(503); }
    expect(() => store.chain()).toThrow(PlatformProviderError);
    expect(() => store.create(sample('New'))).toThrow(PlatformProviderError);
    expect(readFileSync(file, 'utf8')).toBe('{corrupt');
  });

  it('treats ENOENT as empty, enforces 0700/0600 permissions, and preserves concurrent serialized writes', async () => {
    const dir = makeDir();
    const storeA = createPlatformProviderStore({ dir });
    const storeB = createPlatformProviderStore({ dir });
    expect(storeA.list()).toEqual({ providers: [], order: [SUBSCRIPTION_SLOT] });

    const created = await Promise.all([
      storeA.runSerialized(async () => { await Promise.resolve(); return storeA.create(sample('P1')); }),
      storeA.runSerialized(async () => { await Promise.resolve(); return storeB.create(sample('P2')); }),
      storeB.runSerialized(async () => { await Promise.resolve(); return storeA.create(sample('P3')); }),
    ]);

    expect(storeA.list().providers.map(p => p.name)).toEqual(['P1', 'P2', 'P3']);
    expect(storeA.list().order).toEqual([SUBSCRIPTION_SLOT, ...created.map(p => p.id)]);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(dir, 'platform-api-providers.json')).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).filter(f => f.endsWith('.tmp') || f.endsWith('.lock'))).toEqual([]);
  });

  it('masks short API keys without echoing trailing characters (S3)', () => {
    expect(keyHint('')).toBe('••••');
    expect(keyHint('abcd')).toBe('••••');
    expect(keyHint('12345678')).toBe('••••');
    expect(keyHint('  12345678  ')).toBe('••••');
    expect(keyHint('1234567🎉')).toBe('••••');
    expect(keyHint('123456789')).toBe('••••89');
    expect(keyHint('  sk-new-WXYZ  ')).toBe('••••YZ');
    expect(keyHint('sk-secret-ABCD')).toBe('••••ABCD');
    expect(keyHint('sk-secret-🎉🔥🚀✨')).toBe('••••🎉🔥🚀✨');
  });

  it('fails closed with 503 on malformed provider entries instead of throwing TypeError', () => {
    const dir = makeDir();
    const file = path.join(dir, 'platform-api-providers.json');
    const store = createPlatformProviderStore({ dir });
    for (const bad of [
      { version: 1, providers: [null], order: [SUBSCRIPTION_SLOT] },
      { version: 1, providers: ['not-an-object'], order: [SUBSCRIPTION_SLOT] },
      { version: 1, providers: [{ id: 'p1', name: 'Broken' }], order: [SUBSCRIPTION_SLOT, 'p1'] },
    ]) {
      writeFileSync(file, JSON.stringify(bad), 'utf8');
      expect(() => store.list()).toThrow(PlatformProviderError);
      try { store.list(); } catch (err) { expect((err as PlatformProviderError).status).toBe(503); }
    }
  });

  it('captures and restores raw snapshots cleanly including absent files and skips CAS mismatch', () => {
    const dir = makeDir();
    const store = createPlatformProviderStore({ dir });
    expect(store.snapshot()).toBeNull();
    const p1 = store.create(sample('P1'));
    const snap1 = store.snapshot();
    expect(snap1).toContain(p1.id);
    store.create(sample('P2'));
    const snap2 = store.snapshot();
    expect(store.list().providers).toHaveLength(2);
    // Simulate another process writing P3 before rollback runs -> CAS mismatch skips overwrite
    store.create(sample('P3'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(store.restore(snap1, snap2)).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
    expect(store.list().providers.map(p => p.name)).toEqual(['P1', 'P2', 'P3']);
    // Matching CAS restores cleanly
    const snap3 = store.snapshot();
    expect(store.restore(snap1, snap3)).toBe(true);
    expect(store.list().providers.map(p => p.name)).toEqual(['P1']);
    expect(store.restore(null, snap1)).toBe(true);
    expect(store.snapshot()).toBeNull();
    expect(store.list()).toEqual({ providers: [], order: [SUBSCRIPTION_SLOT] });
  });
});

describe('platformProviders O_NOFOLLOW and optional encryption envelope', () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const d = mkdtempSync(path.join(tmpdir(), 'platform-providers-crypto-'));
    dirs.push(d);
    return d;
  };
  const sample = (name: string, apiKey = 'sk-super-secret-platform-key-9876') => ({
    name,
    baseUrl: 'https://ark.example.test/api/v3',
    model: 'demo-model',
    apiKey,
  });
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('rejects symlink targets on read, snapshot, and write without touching the linked file', () => {
    const dir = makeDir();
    const outside = makeDir();
    const decoy = path.join(outside, 'decoy.json');
    const decoyContent = JSON.stringify({ version: 1, providers: [], order: [SUBSCRIPTION_SLOT] });
    writeFileSync(decoy, decoyContent, 'utf8');

    const file = path.join(dir, 'platform-api-providers.json');
    symlinkSync(decoy, file);
    const store = createPlatformProviderStore({ dir });

    expect(() => store.list()).toThrow(PlatformProviderError);
    try { store.list(); } catch (err) {
      expect((err as PlatformProviderError).status).toBe(503);
      expect((err as PlatformProviderError).message).not.toContain(dir);
      expect((err as PlatformProviderError).message).not.toContain(decoy);
    }
    expect(() => store.snapshot()).toThrow(PlatformProviderError);
    expect(() => store.restore(decoyContent)).toThrowError(expect.objectContaining({ code: 'ELOOP' }));
    expect(() => store.create(sample('X'))).toThrow(PlatformProviderError);
    expect(readFileSync(decoy, 'utf8')).toBe(decoyContent);

    // Symlink directory (including trailing slash) must be rejected before entering lock or touching target dir
    const symlinkDir = path.join(outside, 'link-dir');
    symlinkSync(dir, symlinkDir);
    const linkStore = createPlatformProviderStore({ dir: `${symlinkDir}/` });
    expect(() => linkStore.list()).toThrow(PlatformProviderError);
    expect(() => linkStore.snapshot()).toThrow(PlatformProviderError);
    expect(() => linkStore.restore(decoyContent)).toThrowError(expect.objectContaining({ code: 'ELOOP' }));
    expect(() => linkStore.restore(null)).toThrowError(expect.objectContaining({ code: 'ELOOP' }));
    expect(() => linkStore.create(sample('X'))).toThrowError(expect.objectContaining({ code: 'ELOOP' }));
  });

  it('rejects FIFO without blocking and rejects directory targets on read/write (B1/B3)', () => {
    const dir = makeDir();
    const file = path.join(dir, 'platform-api-providers.json');
    const store = createPlatformProviderStore({ dir });

    execFileSync('mkfifo', [file]);
    expect(() => store.list()).toThrow(PlatformProviderError);
    expect(() => store.snapshot()).toThrow(PlatformProviderError);
    expect(() => store.restore('{}')).toThrowError(expect.objectContaining({ code: 'EINVAL' }));
    rmSync(file, { force: true });

    mkdirSync(file, { mode: 0o700 });
    expect(() => store.list()).toThrow(PlatformProviderError);
    expect(() => store.restore('{}')).toThrowError(expect.objectContaining({ code: 'EINVAL' }));
  });

  it('supports snapshot/restore rollback safely across mixed legacy plaintext and v2 encrypted states (S4)', () => {
    const dir = makeDir();
    const file = path.join(dir, 'platform-api-providers.json');
    const key = randomBytes(32).toString('hex');

    // Start with legacy plaintext JSON
    const plainStore = createPlatformProviderStore({ dir, credentialKey: '' });
    plainStore.create(sample('LegacyP', 'sk-legacy-mix-1234'));
    const plainSnap = plainStore.snapshot();
    expect(plainSnap).toContain('sk-legacy-mix-1234');

    // Enable encryption key: read legacy plaintext with warning, write new provider encrypted
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('MIST_AI_CREDENTIAL_KEY', key);
    const encStore = createPlatformProviderStore({ dir });
    encStore.create(sample('EncP', 'sk-enc-mix-5678'));
    const encSnap = encStore.snapshot();
    expect(encSnap).not.toContain('sk-enc-mix-5678');
    expect(encSnap).not.toContain('sk-legacy-mix-1234');
    expect(JSON.parse(encSnap!)).toMatchObject({ v: 2, aad: true });
    expect(encStore.list().providers.map(p => p.name)).toEqual(['LegacyP', 'EncP']);

    // Roll back to legacy plaintext snapshot using CAS -> still readable under key-configured store
    expect(encStore.restore(plainSnap, encSnap)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(plainSnap);
    expect(encStore.list().providers.map(p => p.name)).toEqual(['LegacyP']);
    expect(encStore.chain().some(s => s.kind === 'api' && s.provider.apiKey === 'sk-legacy-mix-1234')).toBe(true);

    // Roll forward back to encrypted snapshot -> still readable and ciphertext preserved
    expect(encStore.restore(encSnap, plainSnap)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(encSnap);
    expect(encStore.list().providers.map(p => p.name)).toEqual(['LegacyP', 'EncP']);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('encrypts with AES-256-GCM + AAD when MIST_AI_CREDENTIAL_KEY is set (hex and base64) and keeps snapshot/restore working', () => {
    const hexKey = randomBytes(32).toString('hex');
    const b64Key = randomBytes(32).toString('base64');

    for (const key of [hexKey, b64Key]) {
      const dir = makeDir();
      const file = path.join(dir, 'platform-api-providers.json');
      vi.stubEnv('MIST_AI_CREDENTIAL_KEY', key);
      const fsyncSpy = vi.spyOn(fs, 'fsyncSync');
      const store = createPlatformProviderStore({ dir });

      const apiKey = 'sk-platform-envelope-secret-abcd';
      const p1 = store.create(sample('P1', apiKey));
      expect(fsyncSpy).toHaveBeenCalled();
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readdirSync(dir).filter(f => f.endsWith('.tmp') || f.endsWith('.lock'))).toEqual([]);

      const raw = readFileSync(file, 'utf8');
      expect(raw).not.toContain(apiKey);
      const env = JSON.parse(raw);
      expect(env).toMatchObject({ v: 2, aad: true });
      expect(typeof env.iv).toBe('string');
      expect(typeof env.tag).toBe('string');
      expect(typeof env.data).toBe('string');
      expect(store.get(p1.id).apiKey).toBe(apiKey);

      const snap1 = store.snapshot();
      expect(snap1).toBe(raw);
      store.create(sample('P2', 'sk-second-secret-efgh'));
      const snap2 = store.snapshot();
      expect(store.restore(snap1, snap2)).toBe(true);
      expect(store.list().providers.map(p => p.name)).toEqual(['P1']);
      fsyncSpy.mockRestore();
    }
  });

  it('keeps plaintext JSON compatibility and does not reuse MIST_MAIL_CREDENTIAL_KEY when unset', () => {
    const dir = makeDir();
    const file = path.join(dir, 'platform-api-providers.json');
    vi.stubEnv('MIST_AI_CREDENTIAL_KEY', '');
    vi.stubEnv('MIST_MAIL_CREDENTIAL_KEY', randomBytes(32).toString('hex'));
    const fsyncSpy = vi.spyOn(fs, 'fsyncSync');
    const store = createPlatformProviderStore({ dir });
    store.create(sample('Plain', 'sk-plain-key-1234'));

    expect(fsyncSpy).toHaveBeenCalled();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    expect(parsed.version).toBe(1);
    expect(parsed.providers[0].apiKey).toBe('sk-plain-key-1234');
  });

  it('reads legacy plaintext JSON with a redacted warning when key is configured without overwriting on read', () => {
    const dir = makeDir();
    const file = path.join(dir, 'platform-api-providers.json');
    const apiKey = 'sk-legacy-api-key-never-log-me';
    const plainStore = createPlatformProviderStore({ dir, credentialKey: '' });
    plainStore.create(sample('Legacy', apiKey));
    const before = readFileSync(file, 'utf8');

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('MIST_AI_CREDENTIAL_KEY', randomBytes(32).toString('hex'));
    const encStore = createPlatformProviderStore({ dir });
    expect(encStore.list().providers).toHaveLength(1);
    expect(encStore.chain().some(s => s.kind === 'api' && s.provider.apiKey === apiKey)).toBe(true);
    expect(warnSpy).toHaveBeenCalled();
    const warningText = warnSpy.mock.calls.map(args => args.join(' ')).join('\n');
    expect(warningText).not.toContain(apiKey);
    expect(warningText).not.toContain(dir);
    expect(warningText).not.toContain(file);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('rejects cross-purpose AAD replay, tampered v2 envelopes, missing key for v2, and invalid key format', () => {
    const dir = makeDir();
    const file = path.join(dir, 'platform-api-providers.json');
    const key = randomBytes(32).toString('hex');
    vi.stubEnv('MIST_AI_CREDENTIAL_KEY', key);

    const store = createPlatformProviderStore({ dir });
    store.create(sample('P1'));
    const validRaw = readFileSync(file, 'utf8');
    const valid = JSON.parse(validRaw);

    // Cross-purpose replay from codexSubscription envelope
    const codex = new CodexSubscriptionService({ dir, enabled: true });
    (codex as any).write('platform', {
      version: 1,
      provider: 'codex',
      accessToken: 'tok-x',
      refreshToken: 'ref-x',
      accountId: 'acct-x',
      email: null,
      plan: 'plus',
      residency: null,
      expiresAt: Date.now() + 3600_000,
      connectedAt: '2026-01-01T00:00:00.000Z',
    });
    const codexRaw = readFileSync((codex as any).file('platform'), 'utf8');
    writeFileSync(file, codexRaw, { mode: 0o600 });
    expect(() => store.list()).toThrow(PlatformProviderError);

    // Tampered/non-standard v2 envelopes (including downgrade bypasses & invalid IV/tag lengths)
    for (const bad of [
      { ...valid, data: Buffer.from('corrupt-ciphertext').toString('base64') },
      { ...valid, tag: Buffer.alloc(16, 0x55).toString('base64') },
      { ...valid, tag: Buffer.alloc(12, 0x55).toString('base64') },
      { ...valid, tag: Buffer.alloc(17, 0x55).toString('base64') },
      { ...valid, iv: Buffer.alloc(11, 0x66).toString('base64') },
      { ...valid, iv: Buffer.alloc(16, 0x66).toString('base64') },
      { ...valid, aad: false },
      { v: 2, iv: valid.iv, tag: valid.tag, data: valid.data },
      { version: 1, providers: [], order: [SUBSCRIPTION_SLOT], v: 1 },
      { ...valid, v: 9 },
      { ...valid, extraField: 1 },
    ]) {
      writeFileSync(file, JSON.stringify(bad), { mode: 0o600 });
      expect(() => store.list()).toThrow(PlatformProviderError);
      try { store.list(); } catch (err) { expect((err as PlatformProviderError).status).toBe(503); }
    }

    // Valid v2 envelope with missing key fails closed
    writeFileSync(file, validRaw, { mode: 0o600 });
    vi.stubEnv('MIST_AI_CREDENTIAL_KEY', '');
    expect(() => store.list()).toThrow(expect.objectContaining({ code: 'AI_CREDENTIAL_KEY_MISSING', status: 503 }));

    // Invalid key formats fail closed (whitespace-only, leading/trailing whitespace, truncated, non-canonical base64)
    const validHex = randomBytes(32).toString('hex');
    const validB64 = randomBytes(32).toString('base64');
    const b64Chars = Array.from(validB64);
    b64Chars[42] = b64Chars[42] === 'B' ? 'C' : 'B';
    const nonCanonicalB64 = b64Chars.join('');
    for (const badKey of [
      'invalid-short-secret-key',
      '   ',
      ` ${validHex}`,
      `${validHex}\n`,
      validHex.slice(0, 62),
      validB64.slice(0, 43),
      nonCanonicalB64,
    ]) {
      vi.stubEnv('MIST_AI_CREDENTIAL_KEY', badKey);
      try {
        store.list();
        expect.unreachable(`should throw for key: ${JSON.stringify(badKey)}`);
      } catch (err) {
        expect(err).toBeInstanceOf(PlatformProviderError);
        expect((err as PlatformProviderError).code).toBe('INVALID_AI_CREDENTIAL_KEY');
        if (badKey.trim()) expect((err as PlatformProviderError).message).not.toContain(badKey.trim());
      }
    }
  });
});
