import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { mkdtempSync, rmSync, statSync, readdirSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexSubscriptionError, CodexSubscriptionService } from './codexSubscription';
import { createPlatformProviderStore } from './platformProviders';

function fakeJwt(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.sig`;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('CodexSubscriptionService hardening', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'codex-sub-hardening-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function seedExpired(service: CodexSubscriptionService, subject: string) {
    const expiredAccess = fakeJwt({ exp: 1, chatgpt_account_id: 'acct-1' });
    (service as any).write(subject, {
      version: 1,
      provider: 'codex',
      accessToken: expiredAccess,
      refreshToken: 'refresh-old',
      accountId: 'acct-1',
      email: 'test@example.com',
      plan: 'plus',
      residency: null,
      expiresAt: 1,
      connectedAt: '2026-01-01T00:00:00.000Z',
    });
  }

  it('prevents a late refresh from resurrecting credentials after disconnect()', async () => {
    const refreshDeferred = deferred<Response>();
    let seenSignal: AbortSignal | undefined;
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      seenSignal = init?.signal ?? undefined;
      return refreshDeferred.promise;
    });
    const service = new CodexSubscriptionService({ dir, enabled: true, fetch: fetchMock });
    seedExpired(service, 'platform');

    const completePromise = service.complete('platform', {
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      signal: new AbortController().signal,
    });

    // Wait until refresh tokenRequest is in flight
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(seenSignal).toBeDefined();

    // User disconnects while refresh is still pending
    expect(service.disconnect('platform').connected).toBe(false);

    // Late refresh resolves with fresh tokens
    const newAccess = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, chatgpt_account_id: 'acct-1' });
    refreshDeferred.resolve(new Response(JSON.stringify({
      access_token: newAccess,
      refresh_token: 'refresh-new',
      expires_in: 3600,
    }), { status: 200 }));

    await expect(completePromise).rejects.toMatchObject({ code: 'AI_SUBSCRIPTION_NOT_CONNECTED', status: 409 });
    expect(service.isConnected('platform')).toBe(false);
    expect(service.status('platform').connected).toBe(false);
  });

  it('passes timeout AbortSignal on device login and poll requests, and enforces private dir/file permissions', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      signals.push(init?.signal ?? undefined);
      if (String(url).includes('/usercode')) {
        return new Response(JSON.stringify({ device_auth_id: 'dev-1', user_code: 'ABCD-1234', interval: 5 }), { status: 200 });
      }
      if (String(url).includes('/deviceauth/token')) {
        return new Response('', { status: 403 });
      }
      return new Response('{}', { status: 500 });
    });
    const service = new CodexSubscriptionService({
      dir,
      enabled: true,
      fetch: fetchMock,
      schedule: () => ({ unref() {} } as unknown as NodeJS.Timeout),
    });

    const login = await service.startLogin('platform');
    expect(login.state).toBe('pending');
    const session = (service as any).logins.get(login.loginId);
    await service.poll(session);

    expect(signals).toHaveLength(2);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[1]).toBeInstanceOf(AbortSignal);

    // Permissions check on write()
    seedExpired(service, 'platform');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const files = readdirSync(dir);
    expect(files.some(f => f.endsWith('.tmp'))).toBe(false);
    expect(files).toHaveLength(1);
    expect(statSync(path.join(dir, files[0])).mode & 0o777).toBe(0o600);
  });

  it('cleans up temporary files in finally when rename fails during write()', () => {
    const service = new CodexSubscriptionService({ dir, enabled: true });
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk rename failure'); });
    expect(() => seedExpired(service, 'platform')).toThrow('disk rename failure');
    expect(readdirSync(dir).filter(f => f.endsWith('.tmp'))).toEqual([]);
  });

  it('cancels the SSE reader on error events and enforces stream byte/buffer caps', async () => {
    const validAccess = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, chatgpt_account_id: 'acct-1' });
    const seedValid = (service: CodexSubscriptionService) => {
      (service as any).write('platform', {
        version: 1,
        provider: 'codex',
        accessToken: validAccess,
        refreshToken: 'refresh-ok',
        accountId: 'acct-1',
        email: null,
        plan: 'plus',
        residency: null,
        expiresAt: Date.now() + 3600_000,
        connectedAt: '2026-01-01T00:00:00.000Z',
      });
    };

    // 1) Error event cancels reader
    let canceledOnError = false;
    const errorStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"error","message":"boom"}\n\n'));
      },
      cancel() { canceledOnError = true; },
    });
    const svc1 = new CodexSubscriptionService({
      dir,
      enabled: true,
      fetch: vi.fn<typeof fetch>(async () => new Response(errorStream, { status: 200 })),
    });
    seedValid(svc1);
    await expect(svc1.complete('platform', {
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'AI_SUBSCRIPTION_REQUEST_FAILED' });
    expect(canceledOnError).toBe(true);

    // 2) Oversized SSE buffer (> 2 MiB) cancels reader and throws AI_SUBSCRIPTION_RESPONSE_TOO_LARGE
    let canceledOnOverflow = false;
    const hugeChunk = new TextEncoder().encode('data: ' + 'a'.repeat(2 * 1024 * 1024 + 128));
    const hugeStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(hugeChunk);
      },
      cancel() { canceledOnOverflow = true; },
    });
    const svc2 = new CodexSubscriptionService({
      dir,
      enabled: true,
      fetch: vi.fn<typeof fetch>(async () => new Response(hugeStream, { status: 200 })),
    });
    seedValid(svc2);
    await expect(svc2.complete('platform', {
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'AI_SUBSCRIPTION_RESPONSE_TOO_LARGE' });
    expect(canceledOnOverflow).toBe(true);
  });
});

describe('CodexSubscriptionService O_NOFOLLOW and optional encryption envelope', () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const d = mkdtempSync(path.join(tmpdir(), 'codex-sub-crypto-'));
    dirs.push(d);
    return d;
  };
  const makeCreds = (accessToken: string, refreshToken: string) => ({
    version: 1 as const,
    provider: 'codex' as const,
    accessToken,
    refreshToken,
    accountId: 'acct-secret-id',
    email: 'secret-user@example.com',
    plan: 'plus',
    residency: null,
    expiresAt: Date.now() + 3600_000,
    connectedAt: '2026-01-01T00:00:00.000Z',
  });
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('rejects reading and writing through a symlink target and symlink directory', () => {
    const dir = makeDir();
    const outsideDir = makeDir();
    const decoy = path.join(outsideDir, 'decoy.json');
    writeFileSync(decoy, JSON.stringify(makeCreds('tok-decoy', 'ref-decoy')), 'utf8');

    const svc = new CodexSubscriptionService({ dir, enabled: true, credentialKey: '' });
    const targetFile = (svc as any).file('platform');
    symlinkSync(decoy, targetFile);

    expect(() => svc.status('platform')).toThrow(CodexSubscriptionError);
    try { svc.status('platform'); } catch (err) {
      expect((err as CodexSubscriptionError).status).toBe(503);
      expect((err as CodexSubscriptionError).message).not.toContain(dir);
      expect((err as CodexSubscriptionError).message).not.toContain(decoy);
    }
    expect(() => (svc as any).write('platform', makeCreds('tok-new', 'ref-new'))).toThrowError(expect.objectContaining({ code: 'ELOOP' }));
    expect(readFileSync(decoy, 'utf8')).toContain('tok-decoy');

    // Symlink directory must also be rejected on write
    const symlinkDir = path.join(outsideDir, 'link-dir');
    symlinkSync(dir, symlinkDir);
    const svcLinkDir = new CodexSubscriptionService({ dir: symlinkDir, enabled: true, credentialKey: '' });
    expect(() => (svcLinkDir as any).write('platform', makeCreds('tok-dir', 'ref-dir'))).toThrowError(expect.objectContaining({ code: 'ELOOP' }));
  });

  it('encrypts with AES-256-GCM + AAD when MIST_AI_CREDENTIAL_KEY is set (hex and base64) and fsyncs atomically', () => {
    const hexKey = randomBytes(32).toString('hex');
    const b64Key = randomBytes(32).toString('base64');

    for (const key of [hexKey, b64Key]) {
      const dir = makeDir();
      vi.stubEnv('MIST_AI_CREDENTIAL_KEY', key);
      const fsyncSpy = vi.spyOn(fs, 'fsyncSync');
      const svc = new CodexSubscriptionService({ dir, enabled: true });
      const accessToken = 'sk-access-super-secret-token-xyz';
      const refreshToken = 'sk-refresh-super-secret-token-abc';
      (svc as any).write('platform', makeCreds(accessToken, refreshToken));

      expect(fsyncSpy).toHaveBeenCalled();
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      const targetFile = (svc as any).file('platform');
      expect(statSync(targetFile).mode & 0o777).toBe(0o600);
      expect(readdirSync(dir).filter(f => f.endsWith('.tmp'))).toEqual([]);

      const raw = readFileSync(targetFile, 'utf8');
      expect(raw).not.toContain(accessToken);
      expect(raw).not.toContain(refreshToken);
      expect(raw).not.toContain('secret-user@example.com');
      const envelope = JSON.parse(raw);
      expect(envelope).toMatchObject({ v: 2, aad: true });
      expect(typeof envelope.iv).toBe('string');
      expect(typeof envelope.tag).toBe('string');
      expect(typeof envelope.data).toBe('string');

      const loaded = (svc as any).read('platform');
      expect(loaded?.accessToken).toBe(accessToken);
      expect(loaded?.refreshToken).toBe(refreshToken);
      fsyncSpy.mockRestore();
    }
  });

  it('keeps plaintext JSON compatibility with O_NOFOLLOW/0600/fsync when unset and ignores MIST_MAIL_CREDENTIAL_KEY', () => {
    const dir = makeDir();
    vi.stubEnv('MIST_AI_CREDENTIAL_KEY', '');
    vi.stubEnv('MIST_MAIL_CREDENTIAL_KEY', randomBytes(32).toString('hex'));
    const fsyncSpy = vi.spyOn(fs, 'fsyncSync');
    const svc = new CodexSubscriptionService({ dir, enabled: true });
    (svc as any).write('platform', makeCreds('tok-plain-1', 'ref-plain-1'));

    expect(fsyncSpy).toHaveBeenCalled();
    const targetFile = (svc as any).file('platform');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(targetFile).mode & 0o777).toBe(0o600);
    const parsed = JSON.parse(readFileSync(targetFile, 'utf8'));
    expect(parsed.version).toBe(1);
    expect(parsed.accessToken).toBe('tok-plain-1');
    expect((svc as any).read('platform')?.refreshToken).toBe('ref-plain-1');
  });

  it('reads legacy plaintext JSON with a redacted warning when MIST_AI_CREDENTIAL_KEY is configured and does not overwrite on read', () => {
    const dir = makeDir();
    const key = randomBytes(32).toString('hex');
    const secretAccess = 'tok-legacy-secret-access';
    const secretRefresh = 'tok-legacy-secret-refresh';
    const legacy = JSON.stringify(makeCreds(secretAccess, secretRefresh));

    const plainSvc = new CodexSubscriptionService({ dir, enabled: true, credentialKey: '' });
    const targetFile = (plainSvc as any).file('platform');
    writeFileSync(targetFile, legacy, { mode: 0o600 });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('MIST_AI_CREDENTIAL_KEY', key);
    const encSvc = new CodexSubscriptionService({ dir, enabled: true });
    const loaded = (encSvc as any).read('platform');
    expect(loaded?.accessToken).toBe(secretAccess);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const warningText = warnSpy.mock.calls.map(args => args.join(' ')).join('\n');
    expect(warningText).not.toContain(secretAccess);
    expect(warningText).not.toContain(secretRefresh);
    expect(warningText).not.toContain('secret-user@example.com');
    expect(warningText).not.toContain(dir);
    expect(warningText).not.toContain(targetFile);
    // File must remain untouched on read (no blind rewrite)
    expect(readFileSync(targetFile, 'utf8')).toBe(legacy);
  });

  it('rejects cross-purpose and cross-subject AAD replay', () => {
    const dir = makeDir();
    const key = randomBytes(32).toString('hex');
    vi.stubEnv('MIST_AI_CREDENTIAL_KEY', key);

    const svc = new CodexSubscriptionService({ dir, enabled: true });
    (svc as any).write('platform', makeCreds('tok-p', 'ref-p'));
    const platformFile = (svc as any).file('platform');
    const userFile = (svc as any).file('user:alice');

    // Cross-subject swap
    writeFileSync(userFile, readFileSync(platformFile, 'utf8'), { mode: 0o600 });
    expect(() => (svc as any).read('user:alice')).toThrow(CodexSubscriptionError);

    // Cross-purpose replay from platformProviders envelope into codexSubscription
    const provStore = createPlatformProviderStore({ dir });
    provStore.create({ name: 'P', baseUrl: 'https://ark.example.test/v1', model: 'm', apiKey: 'sk-provider-secret-9999' });
    const provRaw = readFileSync(path.join(dir, 'platform-api-providers.json'), 'utf8');
    writeFileSync(platformFile, provRaw, { mode: 0o600 });
    expect(() => (svc as any).read('platform')).toThrow(CodexSubscriptionError);
  });

  it('fails closed on tampered/malformed v2 envelopes, missing key for v2, and invalid key format', () => {
    const dir = makeDir();
    const key = randomBytes(32).toString('hex');
    vi.stubEnv('MIST_AI_CREDENTIAL_KEY', key);
    const svc = new CodexSubscriptionService({ dir, enabled: true });
    (svc as any).write('platform', makeCreds('tok-intact', 'ref-intact'));
    const targetFile = (svc as any).file('platform');
    const valid = JSON.parse(readFileSync(targetFile, 'utf8'));

    const cases = [
      { ...valid, data: Buffer.from('tampered-bytes-123').toString('base64') },
      { ...valid, tag: Buffer.alloc(16, 0xaa).toString('base64') },
      { ...valid, aad: false },
      { ...valid, v: 3 },
      { ...valid, extra: true },
    ];
    for (const bad of cases) {
      writeFileSync(targetFile, JSON.stringify(bad), { mode: 0o600 });
      expect(() => (svc as any).read('platform')).toThrow(CodexSubscriptionError);
    }

    // Truncated/corrupt JSON with key configured fails closed
    writeFileSync(targetFile, '{corrupt', { mode: 0o600 });
    expect(() => (svc as any).read('platform')).toThrow(CodexSubscriptionError);

    // Valid v2 envelope read without key fails closed with AI_CREDENTIAL_KEY_MISSING
    writeFileSync(targetFile, JSON.stringify(valid), { mode: 0o600 });
    vi.stubEnv('MIST_AI_CREDENTIAL_KEY', '');
    expect(() => (svc as any).read('platform')).toThrow(expect.objectContaining({ code: 'AI_CREDENTIAL_KEY_MISSING', status: 503 }));

    // Invalid key format fails closed without echoing the key
    const badKey = 'not-a-valid-32-byte-key-secret-value';
    vi.stubEnv('MIST_AI_CREDENTIAL_KEY', badKey);
    try {
      (svc as any).read('platform');
      expect.unreachable('should throw');
    } catch (err) {
      expect(err).toBeInstanceOf(CodexSubscriptionError);
      expect((err as CodexSubscriptionError).code).toBe('INVALID_AI_CREDENTIAL_KEY');
      expect((err as CodexSubscriptionError).message).not.toContain(badKey);
    }
  });
});
