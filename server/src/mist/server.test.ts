import http from 'node:http';
import net from 'node:net';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_DELEGATION_HEADER } from './agentDelegation';
import { createMistServer } from './server';
import { sessionRevocationStore } from '../auth/__tests__/sessionRevocationStore';
import { logger } from '../lib/logger';

const SAVED_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  JWT_SECRET: process.env.JWT_SECRET,
  BAMBOOK_TRUST_PROXY: process.env.BAMBOOK_TRUST_PROXY,
  MIST_CORS_ORIGINS: process.env.MIST_CORS_ORIGINS,
};

function restoreEnv() {
  for (const [key, val] of Object.entries(SAVED_ENV)) {
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
}

function makeDb() {
  return {
    authSessionRevocation: sessionRevocationStore(),
    $queryRawUnsafe: vi.fn(async () => [1]),
    userAccount: { findUnique: vi.fn(async () => null) },
  } as any;
}

afterEach(() => restoreEnv());

describe('Mist server production hardening: trust proxy, CORS & security headers', () => {
  it('sets security headers, hides x-powered-by, and enables HSTS only on HTTPS requests', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 's'.repeat(48);
    delete process.env.BAMBOOK_TRUST_PROXY; // defaults to 1 in production

    const app = createMistServer(makeDb(), { build: 'test-build' });

    const plain = await request(app).get('/api/health').set('Host', 'bambook.sylway.cloud');
    expect(plain.status).toBe(200);
    expect(plain.headers['x-powered-by']).toBeUndefined();
    expect(plain.headers['x-content-type-options']).toBe('nosniff');
    expect(plain.headers['x-frame-options']).toBe('DENY');
    expect(plain.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(plain.headers['strict-transport-security']).toBeUndefined();

    // Behind trusted reverse proxy with X-Forwarded-Proto: https → HSTS applied
    const proxiedHttps = await request(app)
      .get('/api/health')
      .set('Host', 'bambook.sylway.cloud')
      .set('X-Forwarded-Proto', 'https');
    expect(proxiedHttps.status).toBe(200);
    expect(proxiedHttps.headers['strict-transport-security']).toContain('max-age=31536000');
  });

  it('respects BAMBOOK_TRUST_PROXY for req.ip and X-Forwarded-Proto', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 's'.repeat(48);

    // Default in production: trust proxy = 1 → trusts X-Forwarded-For
    delete process.env.BAMBOOK_TRUST_PROXY;
    const prodApp = createMistServer(makeDb(), { build: 'test-build' });
    let seenIp = '';
    prodApp.get('/__test_ip', (req, res) => {
      seenIp = req.ip || '';
      res.json({ ip: req.ip, secure: req.secure });
    });
    const r1 = await request(prodApp)
      .get('/__test_ip')
      .set('X-Forwarded-For', '203.0.113.55')
      .set('X-Forwarded-Proto', 'https');
    expect(r1.body).toEqual({ ip: '203.0.113.55', secure: true });
    expect(seenIp).toBe('203.0.113.55');

    // Explicit BAMBOOK_TRUST_PROXY=false → ignores spoofed forwarded headers
    process.env.BAMBOOK_TRUST_PROXY = 'false';
    const disabledApp = createMistServer(makeDb(), { build: 'test-build' });
    disabledApp.get('/__test_ip', (req, res) => res.json({ ip: req.ip, secure: req.secure }));
    const r2 = await request(disabledApp)
      .get('/__test_ip')
      .set('X-Forwarded-For', '203.0.113.55')
      .set('X-Forwarded-Proto', 'https');
    expect(r2.body.ip).not.toBe('203.0.113.55');
    expect(r2.body.secure).toBe(false);
    expect(r2.headers['strict-transport-security']).toBeUndefined();
  });

  it('rejects localhost/127.0.0.1 credentialed CORS in production even if listed in MIST_CORS_ORIGINS', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 's'.repeat(48);
    process.env.MIST_CORS_ORIGINS = 'https://app.example.com,http://localhost:3001';

    const app = createMistServer(makeDb(), { build: 'test-build' });

    for (const localOrigin of ['http://localhost:3001', 'http://127.0.0.1:3000', 'http://[::1]:3001']) {
      const res = await request(app)
        .get('/api/health')
        .set('Host', 'bambook.sylway.cloud')
        .set('Origin', localOrigin);
      expect(res.headers['access-control-allow-origin'], localOrigin).toBeUndefined();
    }

    const allowedConfigured = await request(app)
      .get('/api/health')
      .set('Host', 'bambook.sylway.cloud')
      .set('Origin', 'https://app.example.com');
    expect(allowedConfigured.headers['access-control-allow-origin']).toBe('https://app.example.com');
    expect(allowedConfigured.headers['access-control-allow-credentials']).toBe('true');

    const allowedSameOrigin = await request(app)
      .get('/api/health')
      .set('Host', 'bambook.sylway.cloud')
      .set('Origin', 'https://bambook.sylway.cloud');
    expect(allowedSameOrigin.headers['access-control-allow-origin']).toBe('https://bambook.sylway.cloud');
  });

  it('allows localhost CORS in non-production for local development', async () => {
    process.env.NODE_ENV = 'development';
    const app = createMistServer(makeDb(), { build: 'dev-build' });
    const res = await request(app)
      .get('/api/health')
      .set('Origin', 'http://localhost:3001');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3001');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('strips /bambook/api tunnel prefix and supports bambook.sylway.cloud public origin', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 's'.repeat(48);
    const app = createMistServer(makeDb(), { build: 'tunnel-build' });

    const res = await request(app)
      .get('/bambook/api/health')
      .set('Host', 'bambook.sylway.cloud')
      .set('Origin', 'https://bambook.sylway.cloud');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', service: 'mist-workspace', build: 'tunnel-build' });
    expect(res.headers['access-control-allow-origin']).toBe('https://bambook.sylway.cloud');

    // W84-Fix-A: /bambook/api?x=1 (query string immediately after /api) also strips /bambook prefix
    app.get('/api', (req, res) => { res.json({ url: req.url, x: req.query.x }); });
    app.get('/bambook/api2', (req, res) => { res.json({ url: req.url }); });
    app.get('/bambook/api-docs', (req, res) => { res.json({ url: req.url }); });
    const qRes = await request(app)
      .get('/bambook/api?x=1')
      .set('Host', 'bambook.sylway.cloud');
    expect(qRes.status).toBe(200);
    expect(qRes.body).toEqual({ url: '/api?x=1', x: '1' });

    for (const untouched of ['/bambook/api2', '/bambook/api-docs']) {
      const keepRes = await request(app).get(untouched).set('Host', 'bambook.sylway.cloud');
      expect(keepRes.status).toBe(200);
      expect(keepRes.body).toEqual({ url: untouched });
    }
  });

  it('distinguishes 400 malformed JSON, 413 payload-too-large, and sanitized 500 internal errors', async () => {
    const db = makeDb();
    db.userAccount.findFirst = vi.fn().mockRejectedValue(new Error('PG_INTERNAL_SECRET_PASSWORD_LEAK'));
    const app = createMistServer(db, { build: 'err-build' });

    const badJson = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.code).toBe('INVALID_REQUEST');

    const tooLarge = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ email: 'a@b.com', password: 'x'.repeat(5 * 1024 * 1024) }));
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body.error.code).toBe('BODY_TOO_LARGE');

    // asyncHandler 捕获裸 async 路由异常并流入 Mist server 错误中间件 → 500 且绝不泄露内部原文
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const loggerErrSpy = vi.spyOn(logger, 'error').mockImplementation(() => logger);
    try {
      const internal = await request(app)
        .post('/api/auth/login')
        .send({ email: 'a@b.com', password: 'Password123!' });
      expect(internal.status).toBe(500);
      expect(internal.body.error.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(internal.body)).not.toContain('PG_INTERNAL_SECRET_PASSWORD_LEAK');
      expect(loggerErrSpy).toHaveBeenCalledWith(
        '[mist-server] unhandled route error',
        expect.objectContaining({
          component: 'MIST_SERVER',
          method: 'POST',
          path: '/api/auth/login',
          errorMessage: 'PG_INTERNAL_SECRET_PASSWORD_LEAK',
        }),
      );
      expect(loggerErrSpy.mock.calls[0][1]).not.toHaveProperty('message');
      expect(consoleErrSpy).not.toHaveBeenCalled();

      // W162 P2-7: query strings are stripped from path and credentials in errorMessage are redacted
      loggerErrSpy.mockClear();
      db.userAccount.findFirst.mockRejectedValueOnce(new Error('upstream failed with sk-live-secretToken12345'));
      const redacted = await request(app)
        .post('/api/auth/login?token=secret-jwt&code=otp123')
        .send({ email: 'a@b.com', password: 'Password123!' });
      expect(redacted.status).toBe(500);
      expect(loggerErrSpy).toHaveBeenCalledWith(
        '[mist-server] unhandled route error',
        expect.objectContaining({
          component: 'MIST_SERVER',
          method: 'POST',
          path: '/api/auth/login',
          errorMessage: 'upstream failed with <redacted>',
        }),
      );
      expect(JSON.stringify(loggerErrSpy.mock.calls[0])).not.toContain('secret-jwt');
      expect(JSON.stringify(loggerErrSpy.mock.calls[0])).not.toContain('otp123');
      expect(JSON.stringify(loggerErrSpy.mock.calls[0])).not.toContain('?token=');
    } finally {
      loggerErrSpy.mockRestore();
      consoleErrSpy.mockRestore();
    }
  });

  it('gzip-compresses JSON >= 1KB and skips small payloads, SSE, binary downloads, HEAD/204/304, and pre-encoded bodies', async () => {
    const app = createMistServer(makeDb(), { build: 'gzip-build' });
    const largePayload = { items: Array.from({ length: 80 }, (_, i) => ({ id: `order-${i}`, customer: 'Example Textile Trading Co.', note: 'Standard woven wool fabric' })) };

    app.get('/__test_gzip_large', (_req, res) => { res.json(largePayload); });
    app.get('/__test_gzip_small', (_req, res) => { res.json({ ok: true }); });
    app.get('/__test_gzip_sse', (_req, res) => {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.write('event: delta\ndata: ' + JSON.stringify({ chunk: 'x'.repeat(2048) }) + '\n\n');
      res.end();
    });
    app.get('/__test_gzip_bin', (_req, res) => {
      res.type('application/octet-stream').send(Buffer.alloc(4096, 65));
    });
    app.get('/__test_gzip_204', (_req, res) => { res.status(204).end(); });
    app.get('/__test_gzip_preencoded', (_req, res) => {
      res.setHeader('Content-Encoding', 'identity');
      res.json(largePayload);
    });

    // 1. >= 1KB JSON with Accept-Encoding: gzip → compressed
    const compressed = await request(app).get('/__test_gzip_large').set('Accept-Encoding', 'gzip, deflate');
    expect(compressed.status).toBe(200);
    expect(compressed.headers['content-encoding']).toBe('gzip');
    expect(String(compressed.headers['vary'] ?? '').toLowerCase()).toContain('accept-encoding');
    expect(compressed.body).toEqual(largePayload);
    expect(Number(compressed.headers['content-length'])).toBeLessThan(Buffer.byteLength(JSON.stringify(largePayload)));

    // 2. < 1KB JSON → uncompressed
    const small = await request(app).get('/__test_gzip_small').set('Accept-Encoding', 'gzip');
    expect(small.status).toBe(200);
    expect(small.headers['content-encoding']).toBeUndefined();
    expect(small.body).toEqual({ ok: true });

    // 3. Accept-Encoding: gzip;q=0 → uncompressed, still advertises Vary: Accept-Encoding
    const rejected = await request(app).get('/__test_gzip_large').set('Accept-Encoding', 'gzip;q=0, identity');
    expect(rejected.status).toBe(200);
    expect(rejected.headers['content-encoding']).toBeUndefined();
    expect(String(rejected.headers['vary'] ?? '').toLowerCase()).toContain('accept-encoding');
    expect(rejected.body).toEqual(largePayload);

    // 4. SSE stream → never gzip-encoded
    const sse = await request(app).get('/__test_gzip_sse').set('Accept-Encoding', 'gzip');
    expect(sse.status).toBe(200);
    expect(sse.headers['content-encoding']).toBeUndefined();
    expect(sse.headers['content-type']).toContain('text/event-stream');
    expect(sse.text).toContain('event: delta');

    // 5. Binary download → never gzip-encoded
    const bin = await request(app).get('/__test_gzip_bin').set('Accept-Encoding', 'gzip');
    expect(bin.status).toBe(200);
    expect(bin.headers['content-encoding']).toBeUndefined();
    expect(Buffer.isBuffer(bin.body)).toBe(true);
    expect(bin.body.byteLength).toBe(4096);

    // 6. HEAD & 204 & pre-encoded → skipped
    const headRes = await request(app).head('/__test_gzip_large').set('Accept-Encoding', 'gzip');
    expect(headRes.status).toBe(200);
    expect(headRes.headers['content-encoding']).toBeUndefined();

    const noContent = await request(app).get('/__test_gzip_204').set('Accept-Encoding', 'gzip');
    expect(noContent.status).toBe(204);
    expect(noContent.headers['content-encoding']).toBeUndefined();

    const pre = await request(app).get('/__test_gzip_preencoded').set('Accept-Encoding', 'gzip');
    expect(pre.status).toBe(200);
    expect(pre.headers['content-encoding']).toBe('identity');
  });

  it('W170: redacts URL passwords and credentials in /api/health error logs', async () => {
    const db = makeDb();
    db.$queryRawUnsafe = vi
      .fn()
      .mockRejectedValueOnce(new Error('redis://:RedisSecret99@cache.internal:6379 sk-live-HealthSecretKey12 bms1_tok_health_123 Bearer bearer_health_secret_456'))
      .mockRejectedValueOnce('mysql://appuser:MySqlSecret88@db.internal:3306/app')
      .mockRejectedValueOnce(new Error('postgres://user:my@SuperSecretPass@host:5432/db?email=a@b.com Bearer abc=def1234567890'));
    const app = createMistServer(db, { build: 'health-redact-build' });
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r1 = await request(app).get('/api/health');
      expect(r1.status).toBe(503);
      const r2 = await request(app).get('/api/health');
      expect(r2.status).toBe(503);
      const r3 = await request(app).get('/api/health');
      expect(r3.status).toBe(503);

      const joined = consoleErrSpy.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(joined).toContain('redis://:***@cache.internal:6379');
      expect(joined).toContain('mysql://appuser:***@db.internal:3306/app');
      expect(joined).toContain('postgres://user:***@host:5432/db?email=a@b.com');
      expect(joined).toContain('Bearer ***');
      expect(joined).not.toContain('RedisSecret99');
      expect(joined).not.toContain('MySqlSecret88');
      expect(joined).not.toContain('SuperSecretPass');
      expect(joined).not.toContain('def1234567890');
      expect(joined).not.toContain('HealthSecretKey12');
      expect(joined).not.toContain('bms1_tok_health_123');
      expect(joined).not.toContain('bearer_health_secret_456');
    } finally {
      consoleErrSpy.mockRestore();
    }
  });

  it('W177: runs /bambook prefix strip and Host/Origin prechecks before express.json parsing', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 's'.repeat(48);
    const app = createMistServer(makeDb(), { build: 'precheck-build' });

    // Oversized / malformed JSON (>4mb) on platform host hitting company Mist route (via /bambook prefix) -> 403 before 400/413.
    // Use raw http.request so early server 403+close while client is still streaming >4MB never flakes with superagent write EPIPE/ECONNRESET.
    const crossEntry = await new Promise<{ status: number; body: any }>((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        const payload = Buffer.from('{"broken":' + 'x'.repeat(5 * 1024 * 1024));
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            method: 'POST',
            path: '/bambook/api/mist/mcp',
            headers: {
              Host: 'bambook-admin.sylway.cloud',
              'Content-Type': 'application/json',
              'Content-Length': String(payload.length),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => chunks.push(Buffer.from(c)));
            res.on('end', () => {
              srv.close(() => {
                try {
                  resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
                } catch (err) {
                  reject(err);
                }
              });
            });
          },
        );
        req.on('error', (err: NodeJS.ErrnoException) => {
          // Server may close the socket right after sending 403 before draining the 5MB body.
          if (err.code !== 'EPIPE' && err.code !== 'ECONNRESET') {
            srv.close(() => reject(err));
          }
        });
        req.end(payload);
      });
    });
    expect(crossEntry.status).toBe(403);
    expect(crossEntry.body.error).toBe('COMPANY_ENTRY_ONLY');

    // Disallowed Origin on platform host -> 403 before JSON parse
    const badOrigin = await request(app)
      .post('/api/mist/ai/platform-model/providers')
      .set('Host', 'bambook-admin.sylway.cloud')
      .set('Origin', 'https://evil.test')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.body.error).toBe('PUBLIC_ORIGIN_DENIED');

    // Agent credential header on platform host -> 403 before JSON parse
    const agentOnPlatform = await request(app)
      .post('/api/mist/ai/platform-model/providers')
      .set('Host', 'bambook-admin.sylway.cloud')
      .set('Origin', 'https://bambook-admin.sylway.cloud')
      .set(AGENT_DELEGATION_HEADER, 'fake-token')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(agentOnPlatform.status).toBe(403);
    expect(agentOnPlatform.body.error).toBe('COMPANY_ENTRY_ONLY');

    // Company host hitting /api/platform -> 403 before JSON parse
    const platformOnCompany = await request(app)
      .post('/api/platform/companies')
      .set('Host', 'bambook.sylway.cloud')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(platformOnCompany.status).toBe(403);
    expect(platformOnCompany.body.error).toBe('PLATFORM_ENTRY_ONLY');

    // Double-slash / mixed-case variants match route.ts:751 strictly and reject before JSON parsing
    for (const bypassPath of ['/api/mist//ai/platform-model/providers', '/api/mist/AI/platform-model/providers']) {
      const variant = await request(app)
        .post(bypassPath)
        .set('Host', 'bambook-admin.sylway.cloud')
        .set('Origin', 'https://bambook-admin.sylway.cloud')
        .set('Content-Type', 'application/json')
        .send('{"broken":');
      expect(variant.status, bypassPath).toBe(403);
      expect(variant.body.error, bypassPath).toBe('COMPANY_ENTRY_ONLY');
    }

    // Valid platform host + origin still reaches express.json (returns 400 INVALID_REQUEST on malformed JSON)
    const validTarget = await request(app)
      .post('/api/mist/ai/platform-model/providers')
      .set('Host', 'bambook-admin.sylway.cloud')
      .set('Origin', 'https://bambook-admin.sylway.cloud')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(validTarget.status).toBe(400);
    expect(validTarget.body.error.code).toBe('INVALID_REQUEST');

    // Legitimate OPTIONS CORS preflights succeed after moving prechecks ahead of corsMiddleware
    const companyPreflight = await request(app)
      .options('/api/mist/workspaces')
      .set('Host', 'bambook.sylway.cloud')
      .set('Origin', 'https://bambook.sylway.cloud')
      .set('Access-Control-Request-Method', 'POST');
    expect(companyPreflight.status).toBe(204);
    expect(companyPreflight.headers['access-control-allow-origin']).toBe('https://bambook.sylway.cloud');
    expect(companyPreflight.headers['access-control-allow-credentials']).toBe('true');

    const platformPreflight = await request(app)
      .options('/api/mist/ai/platform-model/providers')
      .set('Host', 'bambook-admin.sylway.cloud')
      .set('Origin', 'https://bambook-admin.sylway.cloud')
      .set('Access-Control-Request-Method', 'POST');
    expect(platformPreflight.status).toBe(204);
    expect(platformPreflight.headers['access-control-allow-origin']).toBe('https://bambook-admin.sylway.cloud');
    expect(platformPreflight.headers['access-control-allow-credentials']).toBe('true');

    // Loopback / empty Host /api/health probes remain reachable
    for (const probeHost of ['127.0.0.1', 'localhost']) {
      const probeRes = await request(app).get('/api/health').set('Host', probeHost);
      expect(probeRes.status, probeHost).toBe(200);
      expect(probeRes.body.status, probeHost).toBe('ok');
    }

    // Malformed Host header rejected with 400 INVALID_HOST before JSON parsing; empty Host (HTTP/1.0) allowed on /api/health
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const addr = server.address() as net.AddressInfo;
      const sendRaw = (payload: string) => new Promise<string>((resolve, reject) => {
        const socket = net.createConnection({ host: '127.0.0.1', port: addr.port });
        let data = '';
        socket.on('connect', () => { socket.write(payload); });
        socket.on('data', (chunk) => { data += chunk.toString('utf8'); });
        socket.on('end', () => resolve(data));
        socket.on('error', reject);
      });
      const rawResponse = await sendRaw(
        'POST /api/health HTTP/1.1\r\n'
        + 'Host: evil.example/bad\r\n'
        + 'Content-Type: application/json\r\n'
        + 'Content-Length: 10\r\n'
        + 'Connection: close\r\n\r\n'
        + '{"broken":',
      );
      expect(rawResponse.split('\r\n')[0]).toContain('400');
      expect(rawResponse).toContain('INVALID_HOST');

      const emptyHostProbe = await sendRaw('GET /api/health HTTP/1.0\r\nConnection: close\r\n\r\n');
      expect(emptyHostProbe.split('\r\n')[0]).toContain('200');
      expect(emptyHostProbe).toContain('"status":"ok"');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('W177: sets strict CSP only on API paths and never on non-API static/HTML routes', async () => {
    const app = createMistServer(makeDb(), { build: 'csp-build' });
    app.get('/index.html', (_req, res) => { res.type('text/html').send('<html><body>spa</body></html>'); });
    app.get('/bambook/api2', (_req, res) => { res.json({ ok: true }); });

    for (const apiPath of ['/api/health', '/bambook/api/health', '/API/Health']) {
      const res = await request(app).get(apiPath).set('Host', 'bambook.sylway.cloud');
      expect(res.headers['content-security-policy'], apiPath).toBe("default-src 'none'; frame-ancestors 'none'");
    }
    for (const nonApiPath of ['/index.html', '/bambook/api2']) {
      const res = await request(app).get(nonApiPath).set('Host', 'bambook.sylway.cloud');
      expect(res.status, nonApiPath).toBe(200);
      expect(res.headers['content-security-policy'], nonApiPath).toBeUndefined();
    }
  });
});
