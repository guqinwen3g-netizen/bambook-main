#!/usr/bin/env node
// ═══ BDS 退役项迁移守卫（基线模式，只减不增） ═══
// 2026-10-09 SKILL「结构与动作总纲」D1 按钮三档制：outline/ghost/dark/sm 档位退役，
// 行内动作一律收编为无容器 inline 动作。dark/sm 已由 check-design-tokens.sh M5/M2 守卫，
// 本脚本收编 outline/ghost 存量：存量允许（随逐页迁移清零），【新增使用】= 违规。
// 用法：node scripts/check-migration.mjs ；CI 集成：npm run check:migration
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ── 退役类黑名单（出处：SKILL.md 结构与动作总纲 1 / bds-assets.md「全局按钮三档制」）──
const RETIRED = [
  // 2026-12-11 已全部清零，基线锁定为 0 防止回退
  { cls: 'bds-btn-outline', baseline: 0 },
  { cls: 'bds-btn-ghost', baseline: 0 },
];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMPONENTS_DIR = path.join(ROOT, 'components');

function collectTsxFiles(dir, out = []) {
  if (!fs.existsSync(dir)) {
    throw new Error(`扫描目录不存在：${dir}`);
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsxFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.tsx') && !/\.test\.tsx$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const tsxFiles = collectTsxFiles(COMPONENTS_DIR);
if (tsxFiles.length === 0) {
  console.error('❌ 退役项迁移守卫异常：components 下未扫描到任何 .tsx 文件');
  process.exit(2);
}

const fileContents = tsxFiles.map(file => ({
  rel: path.relative(ROOT, file).split(path.sep).join('/'),
  text: fs.readFileSync(file, 'utf8'),
}));

function scanOccurrences(cls, limit = 10) {
  let count = 0;
  const samples = [];
  for (const { rel, text } of fileContents) {
    if (!text.includes(cls)) continue;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      let idx = lines[i].indexOf(cls);
      if (idx < 0) continue;
      if (samples.length < limit) samples.push(`${rel}:${i + 1}:${lines[i].trim()}`);
      while (idx >= 0) {
        count += 1;
        idx = lines[i].indexOf(cls, idx + cls.length);
      }
    }
  }
  return { count, sample: samples.join('\n') };
}

let errors = 0;
console.log(`═══ BDS 退役项迁移守卫（check:migration · ${tsxFiles.length} 个组件文件）═══`);
console.log('');
for (const { cls, baseline } of RETIRED) {
  const { count: current, sample } = scanOccurrences(cls);
  if (current > baseline) {
    console.error(`  ❌ ${cls} 新增使用（基线 ${baseline} → 当前 ${current}）`);
    console.error('     该档位已退役（SKILL 结构与动作总纲 D1）：新代码用 bds-btn-primary / bds-secondary-action / 无容器 inline 动作');
    if (sample) console.error(sample);
    errors += 1;
  } else if (current < baseline) {
    console.log(`  ✅ ${cls} 存量减少（基线 ${baseline} → 当前 ${current}）— 恭喜！请更新基线。`);
  } else {
    console.log(`  ✅ ${cls} 维持基线（${current} 处，逐页迁移清零对象）`);
  }
}
console.log('');
if (errors > 0) {
  console.error(`❌ 退役项迁移守卫：${errors} 类新增使用（基线模式只减不增，更新基线须在 commit 中说明）`);
  process.exit(1);
}
console.log('✅ 退役项迁移守卫通过（基线模式 · 按钮三档制 D1）');
