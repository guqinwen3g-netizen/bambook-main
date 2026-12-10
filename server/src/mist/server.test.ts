import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMistServer } from './server';
import { sessionRevocationStore } from '../auth/__tests__/sessionRevocationStore';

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

  it('strips /bambook/api tunnel prefix and supports jiangsupanda.com public origin', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 's'.repeat(48);
    const app = createMistServer(makeDb(), { build: 'tunnel-build' });

    const res = await request(app)
      .get('/bambook/api/health')
      .set('Host', 'jiangsupanda.com')
      .set('Origin', 'https://jiangsupanda.com');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', service: 'mist-workspace', build: 'tunnel-build' });
    expect(res.headers['access-control-allow-origin']).toBe('https://jiangsupanda.com');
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
    const internal = await request(app)
      .post('/api/auth/login')
      .send({ email: 'a@b.com', password: 'Password123!' });
    expect(internal.status).toBe(500);
    expect(internal.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(internal.body)).not.toContain('PG_INTERNAL_SECRET_PASSWORD_LEAK');
  });
});
