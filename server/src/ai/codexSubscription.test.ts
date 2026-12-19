import fs from 'node:fs';
import { mkdtempSync, rmSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexSubscriptionService } from './codexSubscription';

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
