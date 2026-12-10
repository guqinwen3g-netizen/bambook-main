import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Refuse,
  acquireLock,
  assertSafeTarArchive,
  backup,
  countTarVerboseEntries,
  isBenignTarExitOne,
  loadEnvFileIfMissing,
  packFiles,
  parseDotEnvContent,
  preparePgConnection,
  restore,
  sha256,
  tarCount,
  validateTarArchiveListings,
  verify,
} from './mist-backup.mjs';

function makeTmpDir(prefix: string) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('mist-backup hardening', () => {
  it('computes streaming sha256 identically to Node crypto digest', async () => {
    const dir = makeTmpDir('mist-bkp-sha-');
    try {
      const file = path.join(dir, 'blob.bin');
      const payload = Buffer.alloc(256 * 1024, 0xab);
      fs.writeFileSync(file, payload);
      const expected = createHash('sha256').update(payload).digest('hex');
      expect(await sha256(file)).toBe(expected);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('strips password into PGPASSWORD env and deletes Prisma ?schema= param from URI', () => {
    const conn = preparePgConnection(
      'postgresql://bambook:p%40ss%23word@db.example.internal:5432/panda_hub?schema=public&sslmode=require',
      'DATABASE_URL',
      { PATH: '/usr/bin' },
    );
    expect(conn.url).toBe('postgresql://bambook@db.example.internal:5432/panda_hub?sslmode=require');
    expect(conn.url).not.toContain('p@ss');
    expect(conn.url).not.toContain('p%40ss');
    expect(conn.url).not.toContain('schema=');
    expect(conn.env.PGPASSWORD).toBe('p@ss#word');
  });

  it('enforces exclusive file lock against concurrent runs and recovers stale dead-PID locks', () => {
    const dir = makeTmpDir('mist-bkp-lock-');
    try {
      const lockPath = path.join(dir, '.mist-backup.lock');
      const release = acquireLock(lockPath, 'backup:pg');
      expect(() => acquireLock(lockPath, 'backup:pg')).toThrow(Refuse);
      release();
      expect(fs.existsSync(lockPath)).toBe(false);

      // Write a stale lock belonging to a definitely non-existent PID
      fs.writeFileSync(lockPath, JSON.stringify({ pid: 99999999, token: 'dead', label: 'stale' }));
      const release2 = acquireLock(lockPath, 'backup:pg');
      expect(fs.existsSync(lockPath)).toBe(true);
      release2();
      expect(fs.existsSync(lockPath)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tolerates GNU tar exit code 1 ONLY when stderr contains benign concurrent change warnings', () => {
    expect(
      isBenignTarExitOne(
        1,
        'tar: ./uploads/new.pdf: file changed as we read it\ntar: Exiting with failure status due to previous errors\n',
      ),
    ).toBe(true);
    expect(
      isBenignTarExitOne(1, 'tar: ./tmp/part: file removed before we read it\n'),
    ).toBe(true);
    // Mixed with permission error or I/O error -> MUST reject
    expect(
      isBenignTarExitOne(
        1,
        'tar: ./a: file changed as we read it\ntar: ./secret: Cannot open: Permission denied\n',
      ),
    ).toBe(false);
    expect(isBenignTarExitOne(2, 'tar: ./a: file changed as we read it\n')).toBe(false);
    expect(isBenignTarExitOne(1, '')).toBe(false);
  });

  it('counts tar file entries consistently across GNU tar and macOS BSD tar verbose output', () => {
    const gnuVerbose = [
      'drwxr-xr-x root/root 0 2026-12-10 10:00 ./',
      'drwxr-xr-x root/root 0 2026-12-10 10:00 ./sub/',
      '-rw-r--r-- root/root 12 2026-12-10 10:00 ./sub/a.txt',
      '-rw-r--r-- root/root 34 2026-12-10 10:00 ./b.pdf',
    ].join('\n');
    const bsdVerbose = [
      'drwx------  0 user staff   0 Dec 10 10:00 .',
      'drwxr-xr-x  0 user staff   0 Dec 10 10:00 ./sub',
      '-rw-r--r--  0 user staff  12 Dec 10 10:00 ./sub/a.txt',
      '-rw-r--r--  0 user staff  34 Dec 10 10:00 ./b.pdf',
    ].join('\n');
    expect(countTarVerboseEntries(gnuVerbose)).toBe(2);
    expect(countTarVerboseEntries(bsdVerbose)).toBe(2);

    // Real empty dir archive has 0 files on macOS and Linux alike
    const dir = makeTmpDir('mist-bkp-empty-');
    try {
      const archive = path.join(dir, 'empty.tar.gz');
      expect(packFiles(path.join(dir, 'nonexistent'), archive)).toBe(0);
      expect(tarCount(archive)).toBe(0);
      expect(assertSafeTarArchive(archive)).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects path traversal, absolute paths, and symlink entries during archive pre-check', () => {
    expect(() =>
      validateTarArchiveListings('./ok.txt\n../../etc/passwd\n', '-rw-r--r-- 0 u g 1 Jan 1 ./ok.txt\n'),
    ).toThrow(/路径穿越/);
    expect(() =>
      validateTarArchiveListings('/etc/shadow\n', '-rw-r--r-- 0 u g 1 Jan 1 /etc/shadow\n'),
    ).toThrow(/绝对路径/);
    expect(() =>
      validateTarArchiveListings('./link\n', 'lrwxr-xr-x 0 u g 0 Jan 1 ./link -> /etc/passwd\n'),
    ).toThrow(/非常规文件类型/);
  });

  it('performs end-to-end local backup -> verify -> restore cleanly', async () => {
    const tmp = makeTmpDir('mist-bkp-e2e-');
    try {
      const src = path.join(tmp, 'local-src');
      const out = path.join(tmp, 'backups');
      const dst = path.join(tmp, 'local-dst');
      fs.mkdirSync(path.join(src, 'files', 'ws1'), { recursive: true });
      fs.writeFileSync(path.join(src, 'store.json'), JSON.stringify({ schemaVersion: 1, workspaces: [{ id: 'ws1' }] }));
      fs.writeFileSync(path.join(src, 'files', 'ws1', 'doc.txt'), 'hello backup');

      const backupDir = await backup({ mode: 'local', 'local-dir': src, out, 'retention-days': '7' });
      const manifest = await verify(backupDir);
      expect(manifest.artifacts['files.tar.gz'].files).toBe(1);

      await restore(backupDir, { 'local-dir': dst });
      expect(fs.readFileSync(path.join(dst, 'files', 'ws1', 'doc.txt'), 'utf8')).toBe('hello backup');
      expect(JSON.parse(fs.readFileSync(path.join(dst, 'store.json'), 'utf8')).schemaVersion).toBe(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('parses .env safely and loads missing keys without overriding explicit process env', () => {
    const parsed = parseDotEnvContent([
      '# comment line',
      'DATABASE_URL="postgresql://u:p@localhost:5432/bambook?schema=public"',
      "export MIST_FILES_DIR='/srv/bambook/shared/mist-files'",
      'BAMBOOK_BACKUP_RETENTION_DAYS=21 # trailing comment',
      'INVALID-KEY=ignored',
    ].join('\n'));
    expect(parsed).toEqual({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/bambook?schema=public',
      MIST_FILES_DIR: '/srv/bambook/shared/mist-files',
      BAMBOOK_BACKUP_RETENTION_DAYS: '21',
    });

    const dir = makeTmpDir('mist-bkp-env-');
    try {
      const envPath = path.join(dir, '.env');
      fs.writeFileSync(
        envPath,
        'DATABASE_URL=postgresql://fromenv:pw@db:5432/prod\nMIST_FILES_DIR=/srv/fromenv/files\n',
      );
      const targetEnv: Record<string, string | undefined> = {
        DATABASE_URL: 'postgresql://explicit:pw@db:5432/explicit',
      };
      loadEnvFileIfMissing(envPath, targetEnv);
      expect(targetEnv.DATABASE_URL).toBe('postgresql://explicit:pw@db:5432/explicit');
      expect(targetEnv.MIST_FILES_DIR).toBe('/srv/fromenv/files');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ops-backup-postgres.sh runs mist-backup.mjs --mode=pg (DB + files) without leaking password or ?schema= in pg_dump args', () => {
    const tmp = makeTmpDir('ops-bkp-sh-');
    try {
      const fakeServerRoot = path.join(tmp, 'server');
      const filesDir = path.join(tmp, 'mist-files');
      const backupDir = path.join(tmp, 'backups');
      const stubBin = path.join(tmp, 'bin');
      fs.mkdirSync(fakeServerRoot, { recursive: true });
      fs.mkdirSync(path.join(filesDir, 'ws1'), { recursive: true });
      fs.mkdirSync(stubBin, { recursive: true });
      fs.writeFileSync(path.join(filesDir, 'ws1', 'sample.txt'), 'attachment-body');

      // 模拟 .env 回退读取（不通过外部 env 传 DATABASE_URL，验证自动读取 .env）
      fs.writeFileSync(
        path.join(fakeServerRoot, '.env'),
        'DATABASE_URL="postgresql://opsuser:Top%23Secret@db.local:5432/panda_hub?schema=public&sslmode=require"\n',
      );

      const captureFile = path.join(tmp, 'pg_dump_capture.txt');
      const pgDumpStub = path.join(stubBin, 'pg_dump');
      fs.writeFileSync(
        pgDumpStub,
        `#!/usr/bin/env bash
set -euo pipefail
printf 'ARGS=%s\\nPGPASSWORD=%s\\n' "$*" "\${PGPASSWORD:-}" > "${captureFile}"
for a in "$@"; do
  case "$a" in --file=*) printf 'FAKE_PG_DUMP_DATA\\n' > "\${a#--file=}" ;; esac
done
`,
        { mode: 0o755 },
      );
      const pgRestoreStub = path.join(stubBin, 'pg_restore');
      fs.writeFileSync(
        pgRestoreStub,
        `#!/usr/bin/env bash
set -euo pipefail
printf '1; 0 0 TABLE DATA public UserAccount postgres\\n'
`,
        { mode: 0o755 },
      );

      const scriptPath = path.resolve(__dirname, 'ops', 'ops-backup-postgres.sh');
      const envForRun: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: `${stubBin}:${path.dirname(process.execPath)}:${process.env.PATH || '/usr/bin:/bin'}`,
        SERVER_ROOT: fakeServerRoot,
        BAMBOOK_BACKUP_DIR: backupDir,
        MIST_FILES_DIR: filesDir,
      };
      delete envForRun.DATABASE_URL;

      const r = spawnSync('bash', [scriptPath], {
        encoding: 'utf8',
        env: envForRun,
      });
      expect(r.status, r.stderr).toBe(0);

      const captured = fs.readFileSync(captureFile, 'utf8');
      expect(captured).toContain('postgresql://opsuser@db.local:5432/panda_hub?sslmode=require');
      expect(captured).not.toContain('schema=public');
      expect(captured).not.toContain('Top%23Secret');
      expect(captured).toContain('PGPASSWORD=Top#Secret');

      // 验证统一备份产出了 mist-pg-* 目录，包含 database.dump + files.tar.gz + manifest.json
      const dirs = fs.readdirSync(backupDir).filter((n) => /^mist-pg-\d{8}-\d{6}$/.test(n));
      expect(dirs).toHaveLength(1);
      const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, dirs[0], 'manifest.json'), 'utf8'));
      expect(manifest.mode).toBe('pg');
      expect(manifest.artifacts['database.dump'].tableData).toBe(1);
      expect(manifest.artifacts['files.tar.gz'].files).toBe(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
