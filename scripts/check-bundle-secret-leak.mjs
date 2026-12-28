#!/usr/bin/env node
/**
 * 产物密钥泄露检查（构建后门禁）
 *
 * ## 为什么需要
 *
 * Vite 会把 `VITE_` 前缀变量内联进客户端产物；而服务端密钥若与这些值相同，
 * 就等于把钥匙塞进任何人都可下载的 JS 里。
 *
 * 关键难点：**服务端无法在运行时自查这件事**。
 * 服务端进程只加载 server/.env.local（里面没有 VITE_ 变量），
 * 而产物是在构建机上、用根 .env.local 的 VITE_ 变量打出来的——
 * 二者不在同一个进程、同一个环境里，运行时交叉比对永远命中不了。
 * （2026-09-15 实测：进程内自检零命中，而泄露 key 依然能读出 208KB 订单。）
 *
 * 因此唯一可靠的拦截点在**构建之后**：拿服务端真实密钥去扫产物。
 *
 * ## 用法
 *   node scripts/check-bundle-secret-leak.mjs             # 扫 dist/ 与 out/
 *   node scripts/check-bundle-secret-leak.mjs --dir dist  # 仅扫指定目录（可重复传多个 --dir）
 *   node scripts/check-bundle-secret-leak.mjs --quiet     # 只输出结论
 * 退出码：0 = 干净；1 = 发现泄露（应当阻断发布）；2 = 参数错误
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './lib/acceptance-selfcheck.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/** 默认扫描目录：网页版产物 + Electron 渲染产物 */
export const DEFAULT_BUNDLE_DIRS = ['dist', 'out'];

/** 需要确认「绝不出现在产物里」的服务端密钥键名 */
export const SERVER_SECRET_KEYS = [
  'BAMBOOK_SDK_KEY',
  'BAMBOOK_API_KEY',
  'BAMBOOK_AGENT_API_KEY_MAP',
  'JWT_SECRET',
  'BAMBOOK_COOKIE_SECRET',
  'COOKIE_SECRET',
  'SYSTEM_CONFIG_ENCRYPTION_KEY',
  'MIST_MAIL_CREDENTIAL_KEY',
  'MIST_AI_CREDENTIAL_KEY',
  'BAMBOOK_ALERT_WEBHOOK_URL',
  'DATABASE_URL',
  'DIRECT_URL',
  'DB_PASSWORD',
  'SMTP_PASS',
  'RESEND_API_KEY',
  'ARK_API_KEY',
  'ZHIPU_API_KEY',
  'VOLCENGINE_API_KEY',
  'TENCENT_API_KEY',
  'BAMBOOK_LLM_BACKUP_KEY',
  'BAMBOOK_LLM_BACKUP2_KEY',
  'EXA_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'DEEPSEEK_API_KEY',
  'DASHSCOPE_API_KEY',
  'LLM_API_KEY',
];

/** 需要确认「绝不出现在产物里」的客户端变量（它们本就该是公开值，出现即说明被误用） */
export const CLIENT_EXPOSED_KEYS = ['VITE_BAMBOOK_API_KEY'];

/** 极简 .env 解析：KEY=value，去引号，忽略注释与空行 */
export function parseEnvFile(filePath) {
  const out = {};
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') return out;
    throw err;
  }
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eq = withoutExport.indexOf('=');
    if (eq <= 0) continue;
    const key = withoutExport.slice(0, eq).trim();
    let value = withoutExport.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      // 未加引号的 .env 值支持行尾空白后跟 `# comment`
      const commentIdx = value.search(/\s+#/);
      if (commentIdx >= 0) value = value.slice(0, commentIdx).trim();
    }
    if (value) out[key] = value;
  }
  return out;
}

const redact = (v) => (v && v.length > 8 ? `${v.slice(0, 4)}…（长度 ${v.length}）` : '****');

/** 最小秘密长度（过短占位符噪声太大，跳过） */
const MIN_SECRET_LENGTH = 16;

/**
 * 展开复合密钥变量（目前仅 `BAMBOOK_AGENT_API_KEY_MAP`）。
 * 支持 JSON 对象/数组（如 `{"bot":"<key>"}` / `{"<key>":"userId"}` / `["<key>"]`）
 * 与运行时逗号分隔格式（`key1=userId1,key2=userId2`，见 server/src/auth/agentPrincipal.ts）。
 * 派生条目的 `key` 标签只使用索引，绝不包含原始 JSON 键或密钥值，避免日志回显。
 *
 * @param {string} key
 * @param {string} rawValue
 * @returns {Array<{ key: string, value: string }>}
 */
export function expandSecretValues(key, rawValue) {
  if (!rawValue) return [];
  const entries = [{ key, value: rawValue }];
  if (key !== 'BAMBOOK_AGENT_API_KEY_MAP') return entries;

  const trimmed = rawValue.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        parsed.forEach((item, idx) => {
          if (typeof item === 'string') {
            const v = item.trim();
            if (v.length >= MIN_SECRET_LENGTH) {
              entries.push({ key: `${key}[${idx}]`, value: v });
            }
          }
        });
        return entries;
      }
      if (parsed && typeof parsed === 'object') {
        Object.entries(parsed).forEach(([entryKey, entryVal], idx) => {
          if (typeof entryVal === 'string') {
            const v = entryVal.trim();
            if (v.length >= MIN_SECRET_LENGTH) {
              entries.push({ key: `${key}[${idx}]`, value: v });
            }
          }
          const k = entryKey.trim();
          if (k.length >= MIN_SECRET_LENGTH) {
            entries.push({ key: `${key}[key:${idx}]`, value: k });
          }
        });
        return entries;
      }
    } catch {
      // 非法 JSON 时继续按 key=userId 列表尝试解析，并保留原文扫描
    }
  }

  trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .forEach((item, idx) => {
      const eq = item.indexOf('=');
      if (eq <= 0) return;
      const apiKey = item.slice(0, eq).trim();
      if (apiKey.length >= MIN_SECRET_LENGTH) {
        entries.push({ key: `${key}[${idx}]`, value: apiKey });
      }
    });
  return entries;
}

/**
 * 收集待检查的密钥值：服务端 env 文件优先，环境变量兜底。
 *
 * @param {Object} [options]
 * @param {string} [options.root]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @returns {SecretEntry[]}
 */
export function collectSecrets({ root = ROOT, env = process.env } = {}) {
  const files = [
    { file: path.join(root, 'server', '.env.production.local'), label: 'server/.env.production.local' },
    { file: path.join(root, 'server', '.env.production'), label: 'server/.env.production' },
    { file: path.join(root, 'server', '.env.local'), label: 'server/.env.local' },
    { file: path.join(root, 'server', '.env'), label: 'server/.env' },
    { file: path.join(root, '.env.production.local'), label: '.env.production.local' },
    { file: path.join(root, '.env.production'), label: '.env.production' },
    { file: path.join(root, '.env.local'), label: '.env.local' },
    { file: path.join(root, '.env'), label: '.env' },
  ];
  const parsed = files.map(({ file, label }) => ({ values: parseEnvFile(file), label }));

  const secrets = [];
  const push = (key, value, source) => {
    if (!value) return;
    // 过短的值（如占位符 "changeme"）噪声太大，跳过
    if (value.length < MIN_SECRET_LENGTH) return;
    if (secrets.some((s) => s.value === value)) return;
    secrets.push({ key, value, source });
  };

  for (const { values, label } of parsed) {
    for (const key of [...SERVER_SECRET_KEYS, ...CLIENT_EXPOSED_KEYS]) {
      for (const entry of expandSecretValues(key, values[key])) {
        push(entry.key, entry.value, label);
      }
    }
  }
  for (const key of [...SERVER_SECRET_KEYS, ...CLIENT_EXPOSED_KEYS]) {
    for (const entry of expandSecretValues(key, env[key])) {
      push(entry.key, entry.value, 'process.env');
    }
  }
  return secrets;
}

/** 递归列出目录下的 .js/.mjs/.css/.html 文件（跳过符号链接，非 ENOENT 错误直接上抛防静默跳过） */
function listBundleFiles(dir, acc = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') return acc;
    throw err;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      listBundleFiles(full, acc);
    } else if (entry.isFile() && /\.(js|mjs|cjs|css|html|map|json|webmanifest|svg)$/i.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

/**
 * @typedef {{ key: string, value: string, source: string }} SecretEntry
 * @typedef {{ secretKey: string, source: string, file: string, masked: string }} LeakEntry
 */

/**
 * 扫描产物：返回泄露清单 [{ secretKey, source, file, masked }]
 * 不回显完整密钥值，避免日志二次泄露。
 *
 * @param {Object} [options]
 * @param {string} [options.root] 仓库根
 * @param {string[]} [options.dirs] 相对 root 的产物目录
 * @param {SecretEntry[]} [options.secrets] 待校验密钥；缺省时自动收集
 * @param {NodeJS.ProcessEnv} [options.env]
 * @returns {LeakEntry[]}
 */
export function collectBundleSecretLeaks({
  root = ROOT,
  dirs = DEFAULT_BUNDLE_DIRS,
  secrets,
  env = process.env,
} = {}) {
  const rawList = secrets || collectSecrets({ root, env });
  const list = [];
  for (const s of rawList) {
    for (const entry of expandSecretValues(s.key, s.value)) {
      if (list.some((existing) => existing.value === entry.value)) continue;
      list.push({ key: entry.key, value: entry.value, source: s.source });
    }
  }
  if (list.length === 0) return [];

  const leaks = [];
  for (const rel of dirs) {
    const dir = path.resolve(root, rel);
    if (!fs.existsSync(dir)) continue;
    for (const file of listBundleFiles(dir)) {
      const content = fs.readFileSync(file, 'utf8');
      for (const secret of list) {
        if (content.includes(secret.value)) {
          leaks.push({
            secretKey: secret.key,
            source: secret.source,
            file: path.relative(root, file),
            masked: redact(secret.value),
          });
        }
      }
    }
  }
  return leaks;
}

/** 解析命令行参数：支持 --quiet 与可重复的 --dir <path> / --dir=<path> */
export function parseCliArgs(argv) {
  let quiet = false;
  const dirs = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--quiet') {
      quiet = true;
    } else if (arg === '--dir') {
      const value = argv[i + 1];
      if (!value || !value.trim() || value.startsWith('-')) {
        throw new Error('--dir 需要提供目录路径');
      }
      dirs.push(value);
      i += 1;
    } else if (arg.startsWith('--dir=')) {
      const value = arg.slice('--dir='.length);
      if (!value || !value.trim() || value.startsWith('-')) {
        throw new Error('--dir 需要提供目录路径');
      }
      dirs.push(value);
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数：${arg}`);
    } else {
      throw new Error(`不支持的位置参数：${arg}`);
    }
  }
  const explicitDirs = dirs.length > 0;
  return {
    quiet,
    dirs: explicitDirs ? dirs : DEFAULT_BUNDLE_DIRS,
    explicitDirs,
  };
}

/** CLI：仅在直接执行本文件时运行 */
const isCli = isCliEntry(import.meta.url);

if (isCli) {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`参数错误：${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  const { quiet, dirs, explicitDirs } = options;
  if (explicitDirs) {
    for (const rel of dirs) {
      const dir = path.resolve(ROOT, rel);
      let stat;
      try {
        stat = fs.statSync(dir);
      } catch {
        console.error(`参数错误：指定的扫描目录不存在：${rel}`);
        process.exit(2);
      }
      if (!stat.isDirectory()) {
        console.error(`参数错误：指定的扫描路径不是目录：${rel}`);
        process.exit(2);
      }
    }
  }
  let secrets;
  let leaks;
  const scanned = [];
  try {
    secrets = collectSecrets();
    leaks = collectBundleSecretLeaks({ secrets, dirs });
    for (const rel of dirs) {
      const dir = path.resolve(ROOT, rel);
      if (fs.existsSync(dir)) scanned.push(`${rel}/ (${listBundleFiles(dir).length} 个文件)`);
    }
  } catch (err) {
    console.error(`✗ 扫描读取失败（阻断放行）：${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }

  if (!quiet) {
    console.log(`已扫描：${scanned.join('、') || '（无产物目录）'}`);
    console.log(`待校验密钥：${secrets.map((s) => `${s.key}@${s.source}`).join('、') || '（无）'}`);
  }

  if (leaks.length === 0) {
    console.log('✓ 产物中未发现服务端密钥');
    process.exit(0);
  }

  console.error(`✗ 发现 ${leaks.length} 处密钥泄露（阻断发布）：`);
  for (const leak of leaks) {
    console.error(`  · [${leak.secretKey}]（来源 ${leak.source}）出现在 ${leak.file}  → ${leak.masked}`);
  }
  console.error(
    '\n处置：轮换对应密钥，使服务端密钥与任何 VITE_ 变量都不相同；' +
      '并确认前端不再读取 VITE_BAMBOOK_API_KEY。',
  );
  process.exit(1);
}
