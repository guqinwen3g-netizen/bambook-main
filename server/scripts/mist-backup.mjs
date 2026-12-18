#!/usr/bin/env node
/**
 * Mist 工作区数据与附件的备份 / 核验 / 恢复（2026-10-18）。
 *
 * 两种存储：
 *   - pg：PostgreSQL（正式与开发环境）。备份 = pg_dump 自定义格式（含 MistWorkspace / 回执 / 账号等全部表）+ 附件目录打包。
 *         附件目录 MIST_FILES_DIR（默认 server/private/mist-files）。
 *   - local：本地文件存储（MIST_LOCAL_WORKSPACE=1，单人本机）。备份 = store.json + files/ 打包。
 * 顺序：先数据库 / store.json，后附件。备份期间新上传的附件只会“多出”，不会出现记录引用了却缺文件。
 * 不备份：邮箱授权凭据（mail-credentials）与本地会话密钥（session.key）——属于密钥，恢复后重新授权邮箱 / 重新进入即可。
 *
 * 用法：
 *   node server/scripts/mist-backup.mjs backup [--mode=pg|local] [--out=DIR] [--retention-days=14]
 *        pg 读 DATABASE_URL；local 读 --local-dir（默认 server/private/mist-local）。
 *        输出 DIR/mist-<mode>-YYYYMMDD-HHMMSS/：database.dump 或 store.json、files.tar.gz、manifest.json（sha256 与计数）。
 *        默认 DIR = BAMBOOK_BACKUP_DIR 或 server/private/backups；只清理 DIR 下本脚本命名的过期目录。
 *   node server/scripts/mist-backup.mjs verify <备份目录>
 *        重算校验和、检查 dump 目录可读（pg_restore --list）/ store.json 可解析、附件条数与清单一致。
 *   node server/scripts/mist-backup.mjs restore <备份目录> --target-database-url=URL --files-dir=DIR     （pg）
 *   node server/scripts/mist-backup.mjs restore <备份目录> --local-dir=DIR [--replace]                    （local）
 *        恢复前先 verify。pg：目标库必须显式给出（不读 DATABASE_URL）且为空库；附件目录必须不存在或为空。
 *        local：目标目录已有数据时须 --replace，原目录整体改名为 <DIR>.before-restore-<时间> 保留，不删除。
 * 日志不打印连接串与密码。退出码：0 成功；1 失败；2 参数错误或拒绝执行。
 */
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from '../../scripts/lib/acceptance-selfcheck.mjs';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAME = /^mist-(pg|local)-\d{8}-\d{6}$/;
const say = (m) => console.log(`[mist-backup] ${m}`);
export class Refuse extends Error {}
const refuse = (m) => { throw new Refuse(m); };

function args(argv) {
  const out = { _: [] };
  for (const a of argv) { const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a); if (m) out[m[1]] = m[2] ?? true; else out._.push(a); }
  return out;
}

/**
 * 纯 JS 安全解析 .env 内容（不执行任何 shell 表达式）：
 * 支持 export 前缀、单引号、双引号与无引号值，跳过空行与注释。
 */
export function parseDotEnvContent(content) {
  const result = {};
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = line.slice(eq + 1).trim();
    if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
      val = val
        .slice(1, -1)
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');
    } else if (val.length >= 2 && val.startsWith("'") && val.endsWith("'")) {
      val = val.slice(1, -1);
    } else {
      const commentIdx = val.search(/\s+#/);
      if (commentIdx >= 0) val = val.slice(0, commentIdx).trim();
    }
    result[key] = val;
  }
  return result;
}

/**
 * 当目标 env 未设值时，从指定 .env 文件回填（绝不覆盖已有的非空环境变量）。
 */
export function loadEnvFileIfMissing(envPath = path.join(SERVER, '.env'), targetEnv = process.env) {
  if (!envPath || !fs.existsSync(envPath)) return {};
  const parsed = parseDotEnvContent(fs.readFileSync(envPath, 'utf8'));
  const loaded = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (targetEnv[key] === undefined || targetEnv[key] === '') {
      targetEnv[key] = value;
      loaded[key] = value;
    }
  }
  return loaded;
}
function run(cmd, list, opts = {}) {
  const r = spawnSync(cmd, list, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
  if (r.error) throw new Error(`${cmd} 无法执行：${r.error.code || r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} 失败（退出码 ${r.status}）：${(r.stderr || '').trim().split('\n').slice(-3).join(' ')}`);
  return r.stdout;
}

/**
 * Prisma 的 ?schema= 参数 libpq 不认，去掉；
 * 同时剥离 URI 里的密码并通过 env.PGPASSWORD 传入，避免进程命令行（ps / /proc）泄露数据库口令。
 */
export function preparePgConnection(raw, label, baseEnv = process.env) {
  let u;
  try { u = new URL(raw); } catch { refuse(`${label} 不是有效的 PostgreSQL 连接串`); }
  if (!/^postgres(ql)?:$/.test(u.protocol) || !u.pathname.slice(1)) {
    refuse(`${label} 须为 postgresql://…/库名`);
  }
  u.searchParams.delete('schema');
  let password = '';
  if (u.password) {
    try { password = decodeURIComponent(u.password); } catch { password = u.password; }
    u.password = '';
  }
  const env = { ...baseEnv };
  if (password) env.PGPASSWORD = password;
  return { url: u.toString(), env };
}

/** 流式计算 SHA-256，避免 ≥2GiB 归档/dump 一次性 readFileSync 导致 OOM 或 Buffer 越界。 */
export function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

const stamp = (d = new Date()) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
function countFiles(dir) { let n = 0, bytes = 0; if (!fs.existsSync(dir)) return { count: 0, bytes: 0 }; for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) { n++; bytes += fs.statSync(path.join(e.parentPath ?? e.path, e.name)).size; } return { count: n, bytes }; }
const isEmptyDir = (dir) => !fs.existsSync(dir) || fs.readdirSync(dir).length === 0;

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * 原子文件锁（O_CREAT | O_EXCL），防止定时备份或并发恢复互相踩踏。
 * 若检测到锁文件持有者 PID 已明确不存在（ESRCH），自动清理陈旧锁并重试一次。
 */
export function acquireLock(lockPath, label = 'backup') {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const token = randomUUID();
  const payload = JSON.stringify({ pid: process.pid, token, label, startedAt: new Date().toISOString() }) + '\n';

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, payload, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          const current = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
          if (current?.token === token) fs.unlinkSync(lockPath);
        } catch { /* 锁已被移除或不可读时静默忽略 */ }
      };
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let existingPid = null;
      try {
        const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (Number.isInteger(parsed?.pid)) existingPid = parsed.pid;
      } catch { /* ignore */ }
      if (attempt === 0 && existingPid !== null && !isPidAlive(existingPid)) {
        try { fs.unlinkSync(lockPath); } catch { /* ignore race */ }
        continue;
      }
      refuse(`已有另一备份或恢复任务正在运行（锁文件：${path.basename(lockPath)}），请稍后再试`);
    }
  }
  refuse(`无法获取任务锁：${path.basename(lockPath)}`);
}

/**
 * 判断 GNU tar 退出码 1 是否仅包含可容忍的在线目录并发变更（file changed / removed as we read it）。
 * 若混入权限拒绝、I/O 错误、磁盘满等任何其他告警，或退出码非 1，一律判定为不可容忍。
 */
export function isBenignTarExitOne(status, stderr) {
  if (status !== 1) return false;
  const lines = String(stderr || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  const BENIGN_CHANGE_RE = /file changed as we read it|file removed before we read it/i;
  const BENIGN_NOISE_RE = /exiting with failure status due to previous errors|removing leading/i;
  let sawChangeWarning = false;
  for (const line of lines) {
    if (BENIGN_CHANGE_RE.test(line)) {
      sawChangeWarning = true;
      continue;
    }
    if (BENIGN_NOISE_RE.test(line)) continue;
    return false;
  }
  return sawChangeWarning;
}

/**
 * 跨 OS（GNU tar 与 macOS BSD tar）一致的归档文件计数：
 * 基于 `tar -tvzf` 首字符文件类型，仅统计普通文件（`-`）与硬链接（`h`），
 * 避免 macOS bsdtar 的 `.` 目录项或尾部斜杠差异导致跨平台计数漂移。
 */
export function countTarVerboseEntries(verboseOutput) {
  let count = 0;
  for (const rawLine of String(verboseOutput || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const typeChar = line[0];
    if (typeChar === '-' || typeChar === 'h') count += 1;
  }
  return count;
}

/**
 * 恢复前归档安全预检：
 * 1) 拒绝绝对路径、Windows 驱动器路径、反斜杠、空字节及任何 `..` 路径穿越；
 * 2) 拒绝符号链接（l）、设备节点（c/b）、FIFO（p）等非常规条目，防符号链接逃逸写盘。
 */
export function validateTarArchiveListings(namesOutput, verboseOutput) {
  const sandboxRoot = path.resolve('/__mist_tar_sandbox__');
  for (const rawEntry of String(namesOutput || '').split('\n')) {
    const entry = rawEntry.replace(/\r$/, '');
    if (!entry) continue;
    if (entry.includes('\0')) throw new Error('附件归档包含非法空字节路径');
    if (entry.includes('\\')) throw new Error(`附件归档包含非法反斜杠路径：${entry}`);
    if (entry.startsWith('/') || /^[A-Za-z]:[\\/]/.test(entry)) {
      throw new Error(`附件归档包含非法绝对路径：${entry}`);
    }
    const segments = entry.split('/');
    if (segments.includes('..')) {
      throw new Error(`附件归档包含非法路径穿越条目：${entry}`);
    }
    const resolved = path.resolve(sandboxRoot, entry);
    const rel = path.relative(sandboxRoot, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`附件归档条目越界：${entry}`);
    }
  }
  for (const rawLine of String(verboseOutput || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const typeChar = line[0];
    if (typeChar !== '-' && typeChar !== 'd' && typeChar !== 'h') {
      throw new Error(`附件归档包含不允许的非常规文件类型（${typeChar}），已拒绝恢复`);
    }
  }
}

export function assertSafeTarArchive(file) {
  const names = run('tar', ['-tzf', file]);
  const verbose = run('tar', ['-tvzf', file]);
  validateTarArchiveListings(names, verbose);
  return countTarVerboseEntries(verbose);
}

/** 打包附件目录内容（目录不存在时打一个空包），返回包内文件条数。 */
export function packFiles(dir, out) {
  const src = fs.existsSync(dir) ? dir : fs.mkdtempSync(path.join(path.dirname(out), '.empty-'));
  try {
    const r = spawnSync('tar', ['-czf', out, '-C', src, '.'], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    if (r.error) throw new Error(`tar 无法执行：${r.error.code || r.error.message}`);
    if (r.status !== 0) {
      if (isBenignTarExitOne(r.status, r.stderr)) {
        say('警告：打包附件期间目录发生并发变更（tar 退出码 1，仅含可容忍变更），继续核验归档');
      } else {
        throw new Error(`tar 失败（退出码 ${r.status}）：${(r.stderr || '').trim().split('\n').slice(-3).join(' ')}`);
      }
    }
  } finally {
    if (src !== dir) fs.rmSync(src, { recursive: true, force: true });
  }
  return tarCount(out);
}

export const tarCount = (file) => countTarVerboseEntries(run('tar', ['-tvzf', file]));

export async function backup(o) {
  const explicitDatabaseUrl = typeof o['database-url'] === 'string' ? o['database-url'].trim() : '';
  if (!explicitDatabaseUrl && !process.env.DATABASE_URL) {
    loadEnvFileIfMissing(typeof o['env-file'] === 'string' ? o['env-file'] : path.join(SERVER, '.env'), process.env);
  }
  const mode = o.mode || (process.env.MIST_LOCAL_WORKSPACE === '1' ? 'local' : 'pg');
  if (mode !== 'pg' && mode !== 'local') refuse('--mode 只能是 pg 或 local');
  const root = path.resolve(o.out || process.env.BAMBOOK_BACKUP_DIR || path.join(SERVER, 'private/backups'));
  const keep = Number(o['retention-days'] ?? process.env.BAMBOOK_BACKUP_RETENTION_DAYS ?? 14);
  if (!Number.isInteger(keep) || keep < 1) refuse('--retention-days 须为正整数');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const releaseLock = acquireLock(path.join(root, '.mist-backup.lock'), `backup:${mode}`);
  try {
    const name = `mist-${mode}-${stamp()}`, dir = path.join(root, name);
    if (fs.existsSync(dir)) refuse(`备份目录已存在：${dir}`);
    const work = path.join(root, `.${name}.partial`);
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { mode: 0o700 });
    const manifest = { format: 1, mode, createdAt: new Date().toISOString(), artifacts: {}, excluded: ['mail-credentials（邮箱授权凭据）', 'session.key（本地会话密钥）'] };
    try {
      if (mode === 'pg') {
        const databaseUrl = explicitDatabaseUrl || process.env.DATABASE_URL || '';
        if (!databaseUrl) refuse('pg 模式需要 DATABASE_URL');
        const pg = preparePgConnection(databaseUrl, explicitDatabaseUrl ? '--database-url' : 'DATABASE_URL');
        const dump = path.join(work, 'database.dump');
        say('导出数据库（pg_dump -Fc）…');
        run('pg_dump', [pg.url, '--format=custom', '--no-owner', '--no-acl', `--file=${dump}`], { env: pg.env });
        const entries = run('pg_restore', ['--list', dump]).split('\n').filter((l) => / TABLE DATA /.test(l)).length;
        manifest.artifacts['database.dump'] = { sha256: await sha256(dump), bytes: fs.statSync(dump).size, tableData: entries };
        const filesDir = path.resolve(o['files-dir'] || process.env.MIST_FILES_DIR || path.join(SERVER, 'private/mist-files'));
        say('打包附件…');
        const filesArchive = path.join(work, 'files.tar.gz');
        const count = packFiles(filesDir, filesArchive);
        manifest.artifacts['files.tar.gz'] = { sha256: await sha256(filesArchive), files: count, sourceBytes: countFiles(filesDir).bytes };
      } else {
        const localDir = path.resolve(o['local-dir'] || path.join(SERVER, 'private/mist-local')), store = path.join(localDir, 'store.json');
        if (!fs.existsSync(store)) refuse(`本地工作区没有 store.json：${localDir}`);
        const storeOut = path.join(work, 'store.json');
        fs.copyFileSync(store, storeOut);
        const parsed = JSON.parse(fs.readFileSync(storeOut, 'utf8'));
        manifest.artifacts['store.json'] = { sha256: await sha256(storeOut), bytes: fs.statSync(store).size, workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces.length : Object.keys(parsed.workspaces || {}).length };
        say('打包附件…');
        const filesArchive = path.join(work, 'files.tar.gz');
        const count = packFiles(path.join(localDir, 'files'), filesArchive);
        manifest.artifacts['files.tar.gz'] = { sha256: await sha256(filesArchive), files: count };
      }
      fs.writeFileSync(path.join(work, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(work, dir);
    } catch (e) { fs.rmSync(work, { recursive: true, force: true }); throw e; }
    say(`备份完成：${dir}`);
    // 保留策略：只删除本脚本命名、早于保留天数的目录。
    const cutoff = Date.now() - keep * 86400000; let removed = 0;
    for (const n of fs.readdirSync(root)) if (NAME.test(n) && n !== name && fs.statSync(path.join(root, n)).mtimeMs < cutoff) { fs.rmSync(path.join(root, n), { recursive: true }); removed++; }
    say(`保留 ${keep} 天，清理过期备份 ${removed} 份`);
    return dir;
  } finally {
    releaseLock();
  }
}

export async function verify(dir) {
  if (!dir) refuse('请指定备份目录');
  dir = path.resolve(dir);
  const mf = path.join(dir, 'manifest.json'); if (!fs.existsSync(mf)) refuse(`不是备份目录（缺 manifest.json）：${dir}`);
  const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
  for (const [file, meta] of Object.entries(manifest.artifacts || {})) {
    const p = path.join(dir, file); if (!fs.existsSync(p)) throw new Error(`缺少 ${file}`);
    if (await sha256(p) !== meta.sha256) throw new Error(`${file} 校验和不符，备份已损坏或被改动`);
  }
  const files = manifest.artifacts['files.tar.gz']; if (!files) throw new Error('清单缺附件包');
  const n = assertSafeTarArchive(path.join(dir, 'files.tar.gz'));
  if (n !== files.files) throw new Error(`附件条数不符：清单 ${files.files}，包内 ${n}`);
  if (manifest.mode === 'pg') { const t = run('pg_restore', ['--list', path.join(dir, 'database.dump')]).split('\n').filter((l) => / TABLE DATA /.test(l)).length; if (t !== manifest.artifacts['database.dump'].tableData) throw new Error(`数据表条目不符：清单 ${manifest.artifacts['database.dump'].tableData}，dump 内 ${t}`); }
  else if (JSON.parse(fs.readFileSync(path.join(dir, 'store.json'), 'utf8')).schemaVersion !== 1) throw new Error('store.json 格式版本不符');
  say(`核验通过：${path.basename(dir)}（${manifest.mode}，附件 ${files.files} 个）`);
  return manifest;
}

export async function restore(dir, o) {
  const manifest = await verify(dir);
  dir = path.resolve(dir);
  const archive = path.join(dir, 'files.tar.gz');
  assertSafeTarArchive(archive);
  if (manifest.mode === 'pg') {
    if (!o['target-database-url'] || o['target-database-url'] === true) refuse('pg 恢复须显式给出 --target-database-url（不读 DATABASE_URL，避免误覆盖在用的库）');
    if (!o['files-dir'] || o['files-dir'] === true) refuse('pg 恢复须给出 --files-dir（附件恢复到的目录）');
    const pg = preparePgConnection(o['target-database-url'], '--target-database-url');
    const filesDir = path.resolve(o['files-dir']);
    const releaseLock = acquireLock(path.join(path.dirname(filesDir), '.mist-restore.lock'), 'restore:pg');
    try {
      const tables = Number(run('psql', [pg.url, '-At', '-c', "select count(*) from information_schema.tables where table_schema='public'"], { env: pg.env }).trim());
      if (!(tables === 0)) refuse(`目标库不是空库（public 下已有 ${tables} 张表）；请新建空库后再恢复`);
      if (!isEmptyDir(filesDir)) refuse(`附件目录不为空：${filesDir}`);
      say('恢复数据库（pg_restore）…');
      run('pg_restore', ['--no-owner', '--no-acl', '--exit-on-error', `--dbname=${pg.url}`, path.join(dir, 'database.dump')], { env: pg.env });
      fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 });
      run('tar', ['-xzf', archive, '--no-same-owner', '--no-same-permissions', '-C', filesDir]);
      say(`恢复完成：数据库与 ${manifest.artifacts['files.tar.gz'].files} 个附件。请把服务的 DATABASE_URL / MIST_FILES_DIR 指向恢复目标后重启，并重新授权邮箱。`);
      return;
    } finally {
      releaseLock();
    }
  }
  if (!o['local-dir'] || o['local-dir'] === true) refuse('local 恢复须给出 --local-dir');
  const target = path.resolve(o['local-dir']);
  const releaseLock = acquireLock(path.join(path.dirname(target), '.mist-restore.lock'), 'restore:local');
  try {
    if (!isEmptyDir(target)) {
      if (!o.replace) refuse(`目标目录已有数据：${target}；确认覆盖请加 --replace（原目录会改名保留）`);
      const aside = `${target}.before-restore-${stamp()}`; fs.renameSync(target, aside); say(`原目录已改名保留：${aside}`);
    }
    fs.mkdirSync(path.join(target, 'files'), { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(dir, 'store.json'), path.join(target, 'store.json')); fs.chmodSync(path.join(target, 'store.json'), 0o600);
    run('tar', ['-xzf', archive, '--no-same-owner', '--no-same-permissions', '-C', path.join(target, 'files')]);
    say(`恢复完成：${manifest.artifacts['store.json'].workspaces} 个工作区与 ${manifest.artifacts['files.tar.gz'].files} 个附件。重启本地服务后重新进入。`);
  } finally {
    releaseLock();
  }
}

async function runCli(argv = process.argv.slice(2)) {
  const o = args(argv), [cmd, target] = o._;
  if (cmd === 'backup') await backup(o);
  else if (cmd === 'verify') await verify(target);
  else if (cmd === 'restore') await restore(target, o);
  else refuse('用法：mist-backup.mjs backup|verify|restore …（见文件头说明）');
}

const isDirectRun = isCliEntry(import.meta.url);
if (isDirectRun) {
  runCli().catch((e) => {
    console.error(`[mist-backup] ${e instanceof Refuse ? '拒绝执行' : '失败'}：${e.message}`);
    process.exit(e instanceof Refuse ? 2 : 1);
  });
}
