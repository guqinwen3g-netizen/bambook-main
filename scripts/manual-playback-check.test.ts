import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MANUAL_MIME_TYPES,
  STALE_PLAYBACK_STATUSES,
  assertServedBuildMatchesHead,
  buildBatchReport,
  buildFinalPlaybackReport,
  parsePlaybackArgs,
  registerBatchResults,
  resolveManualServeDir,
  selectBatchLessons,
  startStaticManualServer,
} from './manual-playback-check.mjs';

const tempDirs: string[] = [];
const mkTemp = (prefix: string) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
};

const httpReq = (port: number, reqPath: string, method = 'GET') => new Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}>((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: reqPath, method }, res => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', chunk => { body += chunk; });
    res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
  });
  req.on('error', reject);
  req.end();
});

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('manual-playback-check arg parsing', () => {
  it('supports backward-compatible single-lesson and showcase modes with realtime defaults', () => {
    expect(parsePlaybackArgs(['tutorial-settlement'])).toMatchObject({
      lessonId: 'tutorial-settlement',
      showcaseTarget: '',
      base: 'http://127.0.0.1:3001/manual/',
      doRegister: false,
      batch: false,
      batchLessons: [],
      filterStale: false,
      serve: false,
      concurrency: 4,
      reducedMotion: false,
      timingMode: 'realtime',
    });
    expect(parsePlaybackArgs(['--showcase'])).toMatchObject({
      lessonId: '',
      showcaseTarget: 'role-logistics',
      doRegister: false,
    });
  });

  it('parses --batch, --filter-stale, --serve, --concurrency clamping, and --reduced-motion', () => {
    expect(parsePlaybackArgs(['--batch', '--filter-stale', '--serve', '--reduced-motion'])).toMatchObject({
      batch: true,
      batchLessons: [],
      filterStale: true,
      serve: true,
      serveDir: '',
      concurrency: 4,
      reducedMotion: true,
      timingMode: 'reduced-motion',
    });
    expect(parsePlaybackArgs(['--batch', 'a,#b,a', '--serve', 'wiki/site', '--concurrency', '99', '--register'])).toMatchObject({
      batch: true,
      batchLessons: ['a', 'b'],
      serve: true,
      serveDir: 'wiki/site',
      concurrency: 6,
      doRegister: true,
    });
    expect(parsePlaybackArgs(['--batch', '--concurrency', '0'])).toMatchObject({ concurrency: 1 });
    expect(() => parsePlaybackArgs(['--batch', '--serve', 'dist/manual', '--base', 'http://127.0.0.1:3001/manual/'])).toThrow(/--serve 与 --base/);
    expect(() => parsePlaybackArgs(['--batch', '--base', 'http://127.0.0.1:3001/manual/', '--serve', 'dist/manual'])).toThrow(/--serve 与 --base/);
  });

  it('rejects invalid flag combinations and path traversal slugs', () => {
    expect(() => parsePlaybackArgs(['--filter-stale', 'tutorial-a'])).toThrow(/--batch/);
    expect(() => parsePlaybackArgs(['tutorial-a', '--batch'])).toThrow(/--batch/);
    expect(() => parsePlaybackArgs(['--batch', '--showcase'])).toThrow(/--batch/);
    expect(() => parsePlaybackArgs(['--batch', '--concurrency', 'abc'])).toThrow(/数字/);
    expect(() => parsePlaybackArgs(['--showcase', '--register'])).toThrow(/--register/);
    expect(() => parsePlaybackArgs(['../escape'])).toThrow(/无效的课程 ID/);
    expect(() => parsePlaybackArgs(['a/b'])).toThrow(/无效的课程 ID/);
    expect(() => parsePlaybackArgs(['--showcase', '../escape'])).toThrow(/无效的章节 ID/);
  });
});

describe('static manual HTTP server & build commit guard', () => {
  it('resolves dist/manual first and falls back to wiki/site', () => {
    const repo = mkTemp('manual-resolve-');
    fs.mkdirSync(path.join(repo, 'wiki/site'), { recursive: true });
    expect(resolveManualServeDir('', repo)).toBe(path.join(repo, 'wiki/site'));
    fs.mkdirSync(path.join(repo, 'dist/manual'), { recursive: true });
    expect(resolveManualServeDir('', repo)).toBe(path.join(repo, 'dist/manual'));
    expect(() => resolveManualServeDir('missing/dir', repo)).toThrow(/不存在/);
  });

  it('serves allowed MIME types with nosniff/no-store headers and blocks traversal, symlinks, and bad methods', async () => {
    const dir = mkTemp('manual-http-');
    const outside = mkTemp('manual-outside-');
    fs.writeFileSync(path.join(outside, 'secret.html'), 'SECRET');
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Manual</h1>');
    fs.writeFileSync(path.join(dir, 'assets/step.webp'), 'webp-bytes');
    fs.writeFileSync(path.join(dir, 'manual-version.json'), JSON.stringify({ build: { commit: 'a'.repeat(40) } }));
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'nope');
    fs.symlinkSync(path.join(outside, 'secret.html'), path.join(dir, 'link.html'));

    const srv = await startStaticManualServer(dir);
    try {
      expect(MANUAL_MIME_TYPES['.webp']).toBe('image/webp');
      const index = await httpReq(srv.port, '/');
      expect(index.status).toBe(200);
      expect(index.body).toBe('<h1>Manual</h1>');
      expect(index.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(index.headers['x-content-type-options']).toBe('nosniff');
      expect(index.headers['cache-control']).toBe('no-store');

      const webp = await httpReq(srv.port, '/assets/step.webp?v=1');
      expect(webp.status).toBe(200);
      expect(webp.headers['content-type']).toBe('image/webp');

      const head = await httpReq(srv.port, '/manual-version.json', 'HEAD');
      expect(head.status).toBe(200);
      expect(head.body).toBe('');
      expect(head.headers['content-type']).toBe('application/json; charset=utf-8');

      for (const badPath of ['/%2e%2e/secret.html', '/assets/../index.html', '/%5csecret', '/%00index.html', '/%ZZ', '//etc/passwd']) {
        expect((await httpReq(srv.port, badPath)).status, badPath).toBe(400);
      }
      expect((await httpReq(srv.port, '/notes.txt')).status).toBe(404);
      expect((await httpReq(srv.port, '/link.html')).status).toBe(404);

      const post = await httpReq(srv.port, '/', 'POST');
      expect(post.status).toBe(405);
      expect(post.headers.allow).toBe('GET, HEAD');
    } finally {
      await srv.close();
    }
  });

  it('fails closed when served manual-version.json commit does not match HEAD', () => {
    const dir = mkTemp('manual-ver-');
    const head = 'b'.repeat(40);
    expect(() => assertServedBuildMatchesHead(dir, head)).toThrow(/缺少 manual-version.json/);
    fs.writeFileSync(path.join(dir, 'manual-version.json'), '{bad json');
    expect(() => assertServedBuildMatchesHead(dir, head)).toThrow(/无效/);
    fs.writeFileSync(path.join(dir, 'manual-version.json'), JSON.stringify({ build: { commit: 'c'.repeat(40), localChanges: 0 } }));
    expect(() => assertServedBuildMatchesHead(dir, head)).toThrow(/不一致/);
    fs.writeFileSync(path.join(dir, 'manual-version.json'), JSON.stringify({ build: { commit: head } }));
    expect(() => assertServedBuildMatchesHead(dir, head)).toThrow(/localChanges/);
    fs.writeFileSync(path.join(dir, 'manual-version.json'), JSON.stringify({ build: { commit: head, localChanges: 2 } }));
    expect(() => assertServedBuildMatchesHead(dir, head)).toThrow(/localChanges/);
    fs.writeFileSync(path.join(dir, 'manual-version.json'), JSON.stringify({ build: { commit: head, localChanges: 0 } }));
    expect(assertServedBuildMatchesHead(dir, head)).toBe(head);
  });

  it('preserves durationMs and error in final single-lesson report', () => {
    const single = buildFinalPlaybackReport({
      lessonId: 'tutorial-a',
      showcaseTarget: '',
      base: 'http://127.0.0.1:3001/manual/',
      timingMode: 'realtime',
      checkedAt: '2026-12-19T13:00:00.000Z',
      singleStartedAt: Date.now() - 5000,
      lessonFailed: true,
      lessonDurationMs: 1234,
      lessonError: 'page crashed',
      results: [{ name: '执行异常', ok: false, detail: 'page crashed' }],
    });
    expect(single.durationMs).toBe(1234);
    expect(single.error).toBe('page crashed');
    expect(single.passed).toBe(false);
  });
});

describe('batch lesson selection, dirty filtering, and batch report generation', () => {
  const sampleCatalog = {
    lessons: [
      { id: 'l-passed', file: 'wiki/lessons/l-passed.json', captureFile: 'wiki/assets/lessons/l-passed/capture.json', contentSha256: '1'.repeat(64), verification: { playback: { status: 'passed' } } },
      { id: 'l-stale', file: 'wiki/lessons/l-stale.json', captureFile: 'wiki/assets/lessons/l-stale/capture.json', contentSha256: '2'.repeat(64), verification: { playback: { status: 'stale' } } },
      { id: 'l-unknown', file: 'wiki/lessons/l-unknown.json', captureFile: 'wiki/assets/lessons/l-unknown/capture.json', contentSha256: '3'.repeat(64), verification: { playback: { status: 'unknown' } } },
      { id: 'l-pending', file: 'wiki/lessons/l-pending.json', captureFile: 'wiki/assets/lessons/l-pending/capture.json', contentSha256: '4'.repeat(64), verification: { playback: { status: 'pending' } } },
      { id: 'l-failed', file: 'wiki/lessons/l-failed.json', captureFile: 'wiki/assets/lessons/l-failed/capture.json', contentSha256: '5'.repeat(64), verification: { playback: { status: 'failed' } } },
    ],
  };

  it('filters stale playback statuses accurately and rejects unknown lesson IDs', () => {
    expect(STALE_PLAYBACK_STATUSES).toEqual(['stale', 'unknown', 'pending', 'failed']);
    expect(selectBatchLessons(sampleCatalog, { filterStale: true }).map(r => r.id)).toEqual([
      'l-stale',
      'l-unknown',
      'l-pending',
      'l-failed',
    ]);
    expect(selectBatchLessons(sampleCatalog, { batchLessons: ['l-passed', 'l-stale'], filterStale: true }).map(r => r.id)).toEqual(['l-stale']);
    expect(() => selectBatchLessons(sampleCatalog, { batchLessons: ['nope'] })).toThrow(/不存在/);
  });

  it('skips all writes when shared sources are dirty, and skips only dirty lessons otherwise', () => {
    const repo = mkTemp('manual-reg-');
    fs.mkdirSync(path.join(repo, 'wiki/lessons'), { recursive: true });
    const cleanFile = path.join(repo, 'wiki/lessons/l-stale.json');
    const dirtyFile = path.join(repo, 'wiki/lessons/l-failed.json');
    fs.writeFileSync(cleanFile, JSON.stringify({ id: 'l-stale', title: 'Clean' }));
    fs.writeFileSync(dirtyFile, JSON.stringify({ id: 'l-failed', title: 'Dirty' }));
    const head = 'd'.repeat(40);
    const checkedAt = '2026-12-19T12:00:00.000Z';

    const sharedBlocked = registerBatchResults(['l-stale', 'l-failed'], {
      catalog: sampleCatalog,
      headCommit: head,
      sharedDirty: ' M scripts/manual-lesson.mjs',
      rootDir: repo,
      checkedAt,
    });
    expect(sharedBlocked.sharedSourcesDirty).toBe(true);
    expect(sharedBlocked.registered).toEqual([]);
    expect(sharedBlocked.skippedSharedDirty).toEqual(['l-stale', 'l-failed']);
    expect(JSON.parse(fs.readFileSync(cleanFile, 'utf8')).verification).toBeUndefined();

    const perLesson = registerBatchResults(['l-stale', 'l-failed'], {
      catalog: sampleCatalog,
      headCommit: head,
      sharedDirty: '',
      rootDir: repo,
      checkedAt,
      git: args => (args.includes('wiki/lessons/l-failed.json') ? ' M wiki/lessons/l-failed.json' : ''),
    });
    expect(perLesson.sharedSourcesDirty).toBe(false);
    expect(perLesson.registered).toEqual([{ id: 'l-stale', file: 'wiki/lessons/l-stale.json' }]);
    expect(perLesson.skippedDirty).toHaveLength(1);
    expect(perLesson.skippedDirty[0].id).toBe('l-failed');
    expect(JSON.parse(fs.readFileSync(cleanFile, 'utf8')).verification.playback).toEqual({
      status: 'passed',
      checkedAt,
      softwareCommit: head,
      contentSha256: '2'.repeat(64),
    });
    expect(JSON.parse(fs.readFileSync(dirtyFile, 'utf8')).verification).toBeUndefined();

    const report = buildBatchReport({
      base: 'http://127.0.0.1:41234/',
      serveDir: '/tmp/dist/manual',
      concurrency: 2,
      reducedMotion: true,
      timingMode: 'reduced-motion',
      filterStale: true,
      startedAt: Date.now() - 1500,
      lessonReports: [
        { lessonId: 'l-stale', passed: true, passedChecks: 10, failedChecks: 0, totalChecks: 10, durationMs: 800, timingMode: 'reduced-motion', reportPath: '/tmp/out/l-stale/report.json' },
        { lessonId: 'l-failed', passed: false, passedChecks: 8, failedChecks: 2, totalChecks: 10, durationMs: 700, timingMode: 'reduced-motion', reportPath: '/tmp/out/l-failed/report.json' },
      ],
      registration: perLesson,
    });
    expect(report).toMatchObject({
      mode: 'batch',
      timingMode: 'reduced-motion',
      reducedMotion: true,
      passed: false,
      totals: { selected: 2, passed: 1, failed: 1, registered: 1, skippedDirty: 1 },
    });
  });
});
