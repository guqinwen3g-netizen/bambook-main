import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
