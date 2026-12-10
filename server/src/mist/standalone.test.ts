import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { formatSafeStartupError, validateStandaloneStartup } from './standalone';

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
});
