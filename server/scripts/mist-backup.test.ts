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
  packFiles,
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

  it('ops-backup-postgres.sh strips Prisma ?schema= and moves password out of pg_dump CLI args', () => {
    const tmp = makeTmpDir('ops-bkp-sh-');
    try {
      const fakeServerRoot = path.join(tmp, 'server');
      const backupDir = path.join(tmp, 'backups');
      fs.mkdirSync(fakeServerRoot, { recursive: true });

      const captureFile = path.join(tmp, 'pg_dump_capture.txt');
      // _common.sh prepends /opt/homebrew/bin to PATH, so override pg_dump via BASH_ENV function
      const bashEnvFile = path.join(tmp, 'stub_pg_dump.sh');
      fs.writeFileSync(
        bashEnvFile,
        `pg_dump() {
  printf 'ARGS=%s\\nPGPASSWORD=%s\\n' "$*" "\${PGPASSWORD:-}" > "${captureFile}"
  for a in "$@"; do
    case "$a" in --file=*) touch "\${a#--file=}" ;; esac
  done
}
`,
      );

      const scriptPath = path.resolve(__dirname, 'ops', 'ops-backup-postgres.sh');
      const r = spawnSync('bash', [scriptPath], {
        encoding: 'utf8',
        env: {
          ...process.env,
          BASH_ENV: bashEnvFile,
          SERVER_ROOT: fakeServerRoot,
          BACKUP_DIR: backupDir,
          BAMBOOK_BACKUP_DIR: backupDir,
          DATABASE_URL: 'postgresql://opsuser:Top%23Secret@db.local:5432/panda_hub?schema=public&sslmode=require',
        },
      });
      expect(r.status, r.stderr).toBe(0);
      const captured = fs.readFileSync(captureFile, 'utf8');
      expect(captured).toContain('postgresql://opsuser@db.local:5432/panda_hub?sslmode=require');
      expect(captured).not.toContain('schema=public');
      expect(captured).not.toContain('Top%23Secret');
      expect(captured).toContain('PGPASSWORD=Top#Secret');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
