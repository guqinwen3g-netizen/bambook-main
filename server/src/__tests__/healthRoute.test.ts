import express from 'express';
import request from 'supertest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHealthHandler,
  createSecurityHeadersMiddleware,
  resolveTrustProxy,
  createGracefulShutdown,
} from '../healthRoute';
import { createMistServer } from '../mist/server';

const SECRET = 'connect ECONNREFUSED 10.0.0.12:5432 password authentication failed for user "bambook"';
const ORIG_MIST_FILES_DIR = process.env.MIST_FILES_DIR;
afterEach(() => {
  vi.restoreAllMocks();
  if (ORIG_MIST_FILES_DIR === undefined) delete process.env.MIST_FILES_DIR;
  else process.env.MIST_FILES_DIR = ORIG_MIST_FILES_DIR;
});

describe('public /api/health does not expose internal error text', () => {
  it('main API: database failure keeps status/database fields and logs the cause server-side only', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = express();
    app.get('/api/health', createHealthHandler({
      prisma: { $queryRaw: vi.fn(async () => { throw new Error(SECRET); }) },
      build: 'abc123', authRequired: true,
      tts: () => ({ provider: 'melo', ok: false, elapsedMs: 12, at: '2026-11-05T00:00:00Z', error: 'spawn /opt/private/melo ENOENT' }),
    }));
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'error', database: 'unavailable', build: 'abc123' });
    expect(JSON.stringify(res.body)).not.toContain('ECONNREFUSED');
    expect(JSON.stringify(res.body)).not.toContain('/opt/private');
    expect(res.body).not.toHaveProperty('error');
    expect(res.body.tts).toMatchObject({ provider: 'melo', prewarmOk: false });
    expect(res.body.tts).not.toHaveProperty('prewarmError');
    expect(log.mock.calls.flat().join(' ')).toContain('ECONNREFUSED');
  });

  it('main API: healthy database answers ok', async () => {
    const app = express();
    app.get('/api/health', createHealthHandler({ prisma: { $queryRaw: vi.fn(async () => [1]) }, build: 'abc123', authRequired: false, tts: () => null }));
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', database: 'ok', build: 'abc123', authRequired: false });
  });

  it('main API: hanging SELECT 1 times out and returns 503 promptly', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = express();
    app.get('/api/health', createHealthHandler({
      prisma: { $queryRaw: vi.fn(() => new Promise(() => undefined)) },
      build: 'abc123',
      authRequired: true,
      tts: () => null,
      dbTimeoutMs: 40,
    }));
    const start = Date.now();
    const res = await request(app).get('/api/health');
    expect(Date.now() - start).toBeLessThan(1000);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'error', database: 'unavailable' });
    expect(log.mock.calls.flat().join(' ')).toContain('timed out');
  });

  it('Mist API: database failure answers only status/build/filesStorage fields and logs the cause', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mist-health-ok-'));
    process.env.MIST_FILES_DIR = tmpDir;
    try {
      const db: any = { $queryRawUnsafe: vi.fn(async () => { throw new Error(SECRET); }), userAccount: { findUnique: vi.fn(async () => null) } };
      const res = await request(createMistServer(db, { build: 'deadbeef' })).get('/api/health').set('Host', 'bambook.sylway.cloud');
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        status: 'error',
        service: 'mist-workspace',
        build: 'deadbeef',
        database: 'unavailable',
        filesStorage: 'ok',
      });
      expect(JSON.stringify(res.body)).not.toContain(tmpDir);
      expect(log.mock.calls.flat().join(' ')).toContain('ECONNREFUSED');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('Mist API: hanging SELECT 1 times out and returns 503', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const db: any = { $queryRawUnsafe: vi.fn(() => new Promise(() => undefined)), userAccount: { findUnique: vi.fn(async () => null) } };
    const res = await request(createMistServer(db, { build: 'abc1234', healthDbTimeoutMs: 40 })).get('/api/health');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'error', database: 'unavailable', build: 'abc1234' });
    expect(log.mock.calls.flat().join(' ')).toContain('timed out');
  });

  it('Mist API: unwritable MIST_FILES_DIR reports filesStorage=unavailable (503) without leaking path', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mist-health-bad-'));
    const fileInsteadOfDir = path.join(tmpDir, 'secret-private-marker');
    await fs.writeFile(fileInsteadOfDir, 'not-a-directory');
    process.env.MIST_FILES_DIR = fileInsteadOfDir;
    try {
      const db: any = { $queryRawUnsafe: vi.fn(async () => [1]), userAccount: { findUnique: vi.fn(async () => null) } };
      const res = await request(createMistServer(db, { build: 'build-99' })).get('/api/health');
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        status: 'error',
        service: 'mist-workspace',
        build: 'build-99',
        database: 'ok',
        filesStorage: 'unavailable',
      });
      expect(JSON.stringify(res.body)).not.toContain('secret-private-marker');
      expect(JSON.stringify(res.body)).not.toContain(tmpDir);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('resolveTrustProxy', () => {
  it('defaults to 1 in production and false outside production', () => {
    expect(resolveTrustProxy({ NODE_ENV: 'production' })).toBe(1);
    expect(resolveTrustProxy({ NODE_ENV: 'development' })).toBe(false);
    expect(resolveTrustProxy({ NODE_ENV: 'test' })).toBe(false);
  });

  it('parses hop count, loopback, comma-separated CIDRs, and explicit disable flags', () => {
    expect(resolveTrustProxy({ NODE_ENV: 'production', BAMBOOK_TRUST_PROXY: 'false' })).toBe(false);
    expect(resolveTrustProxy({ NODE_ENV: 'production', BAMBOOK_TRUST_PROXY: '0' })).toBe(false);
    expect(resolveTrustProxy({ NODE_ENV: 'development', BAMBOOK_TRUST_PROXY: '2' })).toBe(2);
    expect(resolveTrustProxy({ NODE_ENV: 'production', BAMBOOK_TRUST_PROXY: 'loopback' })).toBe('loopback');
    expect(resolveTrustProxy({ NODE_ENV: 'production', BAMBOOK_TRUST_PROXY: 'loopback, 10.0.0.0/8, 172.16.0.0/12' }))
      .toEqual(['loopback', '10.0.0.0/8', '172.16.0.0/12']);
  });
});

describe('createGracefulShutdown', () => {
  it('closes server, stops workers, disconnects DB, and exits 0 idempotently', async () => {
    const events: string[] = [];
    const exit = vi.fn();
    const shutdown = createGracefulShutdown({
      label: 'test-svc',
      server: {
        close: (cb) => { events.push('server.close'); cb(); },
        closeIdleConnections: () => { events.push('server.closeIdle'); },
      },
      stopWorkers: async () => { events.push('workers.stop'); },
      disconnect: async () => { events.push('db.disconnect'); },
      forceExitMs: 500,
      exit,
      log: () => undefined,
      logError: () => undefined,
    });
    shutdown('SIGTERM');
    shutdown('SIGINT'); // duplicate signal ignored
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual(['server.close', 'server.closeIdle', 'workers.stop', 'db.disconnect']);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('forces exit 1 if graceful shutdown exceeds timeout', async () => {
    const exit = vi.fn();
    const logError = vi.fn();
    const shutdown = createGracefulShutdown({
      label: 'stuck-svc',
      server: { close: () => { /* intentionally never calls cb */ } },
      forceExitMs: 30,
      exit,
      log: () => undefined,
      logError,
    });
    shutdown('SIGTERM');
    await new Promise((r) => setTimeout(r, 70));
    expect(exit).toHaveBeenCalledWith(1);
    expect(logError.mock.calls.flat().join(' ')).toContain('timed out');
  });
});

describe('createSecurityHeadersMiddleware', () => {
  it('sets CSP default-src none only on API paths and skips non-API HTML/static paths', async () => {
    const app = express();
    app.use(createSecurityHeadersMiddleware());
    app.get('/api', (_req, res) => res.json({ ok: true }));
    app.get('/api/health', (_req, res) => res.json({ ok: true }));
    app.get('/bambook/api', (_req, res) => res.json({ ok: true }));
    app.get('/bambook/api/health', (_req, res) => res.json({ ok: true }));
    app.get('/apiv2', (_req, res) => res.json({ ok: true }));
    app.get('/api-docs', (_req, res) => res.type('text/html').send('<html></html>'));
    app.get('/bambook/apiv2', (_req, res) => res.json({ ok: true }));
    app.get('/bambook/api-docs', (_req, res) => res.type('text/html').send('<html></html>'));
    app.get('/index.html', (_req, res) => res.type('text/html').send('<html></html>'));
    app.get('/assets/app.js', (_req, res) => res.type('application/javascript').send('export {}'));

    for (const p of ['/api', '/api/health', '/bambook/api', '/bambook/api/health', '/API/Health']) {
      const res = await request(app).get(p);
      expect(res.headers['content-security-policy'], p).toBe("default-src 'none'; frame-ancestors 'none'");
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('DENY');
    }
    for (const p of ['/apiv2', '/api-docs', '/bambook/apiv2', '/bambook/api-docs', '/index.html', '/assets/app.js']) {
      const res = await request(app).get(p);
      expect(res.headers['content-security-policy'], p).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('DENY');
    }
  });
});
