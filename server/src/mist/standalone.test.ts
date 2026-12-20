import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createGracefulShutdown } from '../healthRoute';
import { platformTaskStream } from './platformTaskStream';
import { closeActiveStreams, createMistRouter, getActiveStreamCount } from './route';
import { MistRepository, type MistContract } from './repository';
import * as mistContract from '../shared/mistWorkspace';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase, testActor, testAuthority, testContract } from './__tests__/support';
import { applyStandaloneHttpTimeouts, createStandaloneStopWorkers, formatSafeStartupError, STANDALONE_HTTP_TIMEOUTS, validateStandaloneStartup } from './standalone';

describe('Mist standalone startup validation & error reporting', () => {
  const releaseServerRoot = '/srv/bambook/releases/20261210/server';

  it('passes in development without requiring production secrets', () => {
    expect(validateStandaloneStartup({ NODE_ENV: 'development', MIST_PORT: '8082' }, releaseServerRoot))
      .toEqual({ port: 8082, host: '127.0.0.1' });
  });

  it('fails fast with structured error code on invalid MIST_PORT', () => {
    try {
      validateStandaloneStartup({ NODE_ENV: 'development', MIST_PORT: '99999' }, releaseServerRoot);
      expect.unreachable('should throw');
    } catch (err: any) {
      expect(err.code).toBe('INVALID_PORT');
    }
  });

  it('fails fast in production on missing/short/placeholder JWT_SECRET or release-relative MIST_FILES_DIR', () => {
    expect(() =>
      validateStandaloneStartup(
        {
          NODE_ENV: 'production',
          JWT_SECRET: 'too-short-secret',
          MIST_FILES_DIR: '/srv/bambook/shared/mist-files',
        },
        releaseServerRoot,
      ),
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      validateStandaloneStartup(
        {
          NODE_ENV: 'production',
          JWT_SECRET: 'x'.repeat(48),
          MIST_FILES_DIR: 'private/mist-files',
        },
        releaseServerRoot,
      ),
    ).toThrow(/MIST_FILES_DIR/);

    expect(() =>
      validateStandaloneStartup(
        {
          NODE_ENV: 'production',
          JWT_SECRET: 'x'.repeat(48),
          MIST_FILES_DIR: `${releaseServerRoot}/private/mist-files`,
        },
        releaseServerRoot,
      ),
    ).toThrow(/发布目录/);
  });

  it('succeeds in production when JWT_SECRET and persistent dirs are safely configured', () => {
    expect(
      validateStandaloneStartup(
        {
          NODE_ENV: 'production',
          MIST_HOST: '127.0.0.1',
          MIST_PORT: '8082',
          JWT_SECRET: 's'.repeat(48),
          MIST_FILES_DIR: '/srv/bambook/shared/mist-files',
        },
        releaseServerRoot,
      ),
    ).toEqual({ port: 8082, host: '127.0.0.1' });
  });

  it('formats startup errors with code and redacts database passwords and bearer tokens', () => {
    const err = Object.assign(
      new Error('Failed to connect postgresql://admin:SuperSecretPass@db.internal:5432/app with Bearer tok_secret_123'),
      { code: 'DB_CONNECT_FAILED' },
    );
    const formatted = formatSafeStartupError(err);
    expect(formatted.code).toBe('DB_CONNECT_FAILED');
    expect(formatted.message).toContain('postgresql://admin:***@db.internal:5432/app');
    expect(formatted.message).not.toContain('SuperSecretPass');
    expect(formatted.message).not.toContain('tok_secret_123');
    expect(formatted.message).toContain('Bearer ***');
  });

  it('W170: redacts generic URL credentials (redis/mysql/smtps) and sk-/bm*1_ tokens in formatSafeStartupError', () => {
    const err = Object.assign(
      new Error(
        'boot failed: redis://:RedisPass1@r:6379 mysql://u:MysqlPass2@m:3306/db smtps://mailer:SmtpPass3@s:465 postgres://user:my@SuperSecretPass@host:5432/db?email=a@b.com Bearer abc=def1234567890 sk-proj-OpenAiSecretKey9 bma1_a bmc1_c bms1_s bmt1_t',
      ),
      { code: 'CONFIG_ERROR' },
    );
    const formatted = formatSafeStartupError(err);
    expect(formatted.code).toBe('CONFIG_ERROR');
    expect(formatted.message).toContain('redis://:***@r:6379');
    expect(formatted.message).toContain('mysql://u:***@m:3306/db');
    expect(formatted.message).toContain('smtps://mailer:***@s:465');
    expect(formatted.message).toContain('postgres://user:***@host:5432/db?email=a@b.com');
    expect(formatted.message).toContain('Bearer ***');
    for (const secret of ['RedisPass1', 'MysqlPass2', 'SmtpPass3', 'SuperSecretPass', 'def1234567890', 'OpenAiSecretKey9', 'bma1_a', 'bmc1_c', 'bms1_s', 'bmt1_t']) {
      expect(formatted.message).not.toContain(secret);
    }
  });

  it('registers process-level unhandledRejection guard in standalone entrypoint and keeps KeepAlive runner scripts offline', () => {
    const standaloneSrc = fs.readFileSync(path.resolve(__dirname, 'standalone.ts'), 'utf8');
    expect(standaloneSrc).toContain('registerUnhandledRejectionGuard');

    const scriptsDir = path.resolve(__dirname, '../../scripts');
    for (const scriptName of ['run-main-data-api.sh', 'run-mist-api.sh']) {
      const content = fs.readFileSync(path.join(scriptsDir, scriptName), 'utf8');
      // 剔除注释行后再校验，确保执行体绝不执行联网安装/迁移/构建或硬编码 v22.22.2
      const executableLines = content
        .split('\n')
        .filter((l) => !l.trim().startsWith('#'))
        .join('\n');
      expect(executableLines).not.toMatch(/^\s*npm\s+install\b/m);
      expect(executableLines).not.toMatch(/^\s*(npx\s+)?prisma\s+migrate\b/m);
      expect(executableLines).not.toMatch(/^\s*npm\s+run\s+build\b/m);
      expect(executableLines).not.toContain('v22.22.2');
    }
  });

  it('drains active task-stream and /assistant SSE connections in milliseconds during SIGTERM shutdown (exit 0)', async () => {
    const standaloneSrc = fs.readFileSync(path.resolve(__dirname, 'standalone.ts'), 'utf8');
    expect(standaloneSrc).toContain('closeActiveStreams');
    expect(standaloneSrc).toContain('platformTaskStream.closeAll()');

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mist-standalone-sse-'));
    const auth = testAuthority();
    auth.users.get('owner')!.permissions.push('ai:chat');
    const repo = new MistRepository(new MemoryMistDatabase(), mistContract as MistContract, new MistPrivateFiles(root), auth.authorize);
    vi.spyOn(repo, 'getAgentTask').mockResolvedValue({ id: 'task-live', state: 'running' } as any);

    let assistantSignal: AbortSignal | undefined;
    let assistantStartedResolve!: () => void;
    const assistantStarted = new Promise<void>((resolve) => { assistantStartedResolve = resolve; });

    const app = express();
    app.use(express.json());
    app.use('/api/mist', createMistRouter({
      repository: repo,
      authenticate: (req, res, next) => {
        (req as any).actor = testActor('owner');
        next();
      },
      assistantDeps: {
        providers: () => [{ id: 'mock', label: 'Mock', baseUrl: 'http://127.0.0.1', apiKey: 'test', model: 'mock-model' }] as any,
        subscription: () => null,
        complete: async (input) => {
          assistantSignal = input.signal;
          input.onDelta?.('streaming...');
          assistantStartedResolve();
          await new Promise<void>((resolve) => {
            if (input.signal?.aborted) { resolve(); return; }
            input.signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          throw new Error('aborted');
        },
      },
    }));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as AddressInfo).port;

    const getJson = (reqPath: string) =>
      new Promise<any>((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: reqPath }, (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { raw += c; });
          res.once('end', () => resolve(JSON.parse(raw)));
        }).once('error', reject);
      });

    const openSse = (method: 'GET' | 'POST', reqPath: string, body?: string) =>
      new Promise<{ res: http.IncomingMessage; ended: Promise<void> }>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            method,
            path: reqPath,
            headers: {
              Accept: 'text/event-stream',
              Connection: 'keep-alive',
              ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
            },
          },
          (res) => {
            const ended = new Promise<void>((done) => {
              res.resume();
              res.once('end', done);
              res.once('close', done);
            });
            resolve({ res, ended });
          },
        );
        req.once('error', reject);
        if (body) req.write(body);
        req.end();
      });

    try {
      const ws = (await getJson('/api/mist/workspaces/default')).workspace;
      const taskSse = await openSse('GET', `/api/mist/workspaces/${ws.id}/agent-tasks/task-live/stream`);
      expect(taskSse.res.statusCode).toBe(200);
      const assistantSse = await openSse(
        'POST',
        `/api/mist/workspaces/${ws.id}/assistant`,
        JSON.stringify({ message: '查看待办' }),
      );
      expect(assistantSse.res.statusCode).toBe(200);
      await assistantStarted;
      expect(getActiveStreamCount()).toBe(2);

      const exitCodes: number[] = [];
      let resolveExit!: () => void;
      const exited = new Promise<void>((resolve) => { resolveExit = resolve; });
      const disconnect = vi.fn().mockResolvedValue(undefined);
      const stopVoice = vi.fn();
      const stopMarketWorker = vi.fn();
      const stopMailReceiver = vi.fn().mockResolvedValue(undefined);
      const stopPlatformTaskWorker = vi.fn().mockResolvedValue(undefined);
      const stopAutomationWorker = vi.fn().mockResolvedValue(undefined);
      const closePdfBrowser = vi.fn().mockResolvedValue(undefined);
      const disposeUnhandledRejection = vi.fn();

      const stop = createGracefulShutdown({
        label: 'mist-test',
        server,
        forceExitMs: 5_000,
        stopWorkers: createStandaloneStopWorkers({
          closeActiveStreams,
          closeTaskStreams: () => platformTaskStream.closeAll(),
          closeIdleConnections: () => server.closeIdleConnections?.(),
          stopVoice,
          stopMarketWorker,
          stopMailReceiver,
          stopPlatformTaskWorker,
          stopAutomationWorker,
          closePdfBrowser,
          disposeUnhandledRejection,
        }),
        disconnect,
        exit: (code) => {
          exitCodes.push(code);
          resolveExit();
        },
        log: () => undefined,
        logError: () => undefined,
      });

      const t0 = Date.now();
      stop('SIGTERM');
      await Promise.all([exited, taskSse.ended, assistantSse.ended]);
      const elapsedMs = Date.now() - t0;

      expect(exitCodes).toEqual([0]);
      expect(elapsedMs).toBeLessThan(1_500);
      expect(assistantSignal?.aborted).toBe(true);
      expect(getActiveStreamCount()).toBe(0);
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(stopVoice).toHaveBeenCalledTimes(1);
      expect(stopMarketWorker).toHaveBeenCalledTimes(1);
      expect(stopMailReceiver).toHaveBeenCalledTimes(1);
      expect(stopPlatformTaskWorker).toHaveBeenCalledTimes(1);
      expect(stopAutomationWorker).toHaveBeenCalledTimes(1);
      expect(closePdfBrowser).toHaveBeenCalledTimes(1);
      expect(disposeUnhandledRejection).toHaveBeenCalledTimes(1);
    } finally {
      closeActiveStreams();
      platformTaskStream.closeAll();
      if (server.listening) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('applies bounded HTTP timeouts with keepAliveTimeout < headersTimeout in both standalone and main server', () => {
    const fakeServer = { keepAliveTimeout: 0, headersTimeout: 0, requestTimeout: 0 };
    applyStandaloneHttpTimeouts(fakeServer);
    expect(fakeServer).toEqual(STANDALONE_HTTP_TIMEOUTS);
    expect(fakeServer.keepAliveTimeout).toBeGreaterThan(5_000);
    expect(fakeServer.keepAliveTimeout).toBeLessThan(fakeServer.headersTimeout);
    expect(fakeServer.requestTimeout).toBe(300_000);

    const standaloneSrc = fs.readFileSync(path.resolve(__dirname, 'standalone.ts'), 'utf8');
    expect(standaloneSrc).toContain('applyStandaloneHttpTimeouts(server)');

    const indexSrc = fs.readFileSync(path.resolve(__dirname, '../index.ts'), 'utf8');
    expect(indexSrc).toContain('server.keepAliveTimeout = 61_000');
    expect(indexSrc).toContain('server.headersTimeout = 65_000');
    expect(indexSrc).toContain('server.requestTimeout = 300_000');
  });
});
