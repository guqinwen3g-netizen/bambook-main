#!/usr/bin/env node
/**
 * 从 server/src/shared/*.ts 的类型声明生成 Mist 命令目录，供 MCP 接口告诉 Agent 有哪些命令、payload 长什么样。
 *
 *   node scripts/gen-mist-command-catalog.mjs          # 写入 server/src/mist/agentCommandCatalog.ts
 *   node scripts/gen-mist-command-catalog.mjs --check  # 只比对，不一致时退出码 1（测试也会比对）
 *
 * payload 原样取自源码的类型字面量（压成一行）；payload 引用的命名类型（如 OrderGovernanceInput）在 types 中给出定义，展开两层，
 * 否则 Agent 无从得知必填字段。真正的校验仍由命令执行时的业务规则完成。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './lib/acceptance-selfcheck.mjs';

/**
 * 源码保留、但不向 Agent 登记的命令（目录外的类型 MCP 一律拒绝执行）。逐条写明原因；agentCommandCatalogGuard.test.ts 同样认这份名单。
 */
export const AGENT_EXCLUDED_COMMANDS = {
  'platform.invoice.save': '旧独立 CI 草稿：职责已改为业务/后勤经单据签发（fulfillment.documents.issue）、财务登记核销，发票页只读展示历史草稿；后端保留供历史草稿与既有校验测试使用，不再交给 Agent',
  'platform.invoice.issue': '同 platform.invoice.save：财务不直接签发商业发票，页面无入口',
  'seal.save': '电子公章由公司管理员本人维护（上传印章图片、指定用印人），不交给 Agent，也不能经 Agent 提议',
  'seal.disable': '同 seal.save：停用印章只由公司管理员本人操作',
  'development.trimTask.confirm': '辅料最终规格和实物由业务员本人线下核对后确认',
  'fulfillment.procurement.delete': '删除已取消采购单会连带清除其生产分支、质检任务与质检报告并解绑样品，属不可逆删除；只由经办人在页面本人操作，不交给 Agent',
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED = path.join(ROOT, 'server/src/shared');
export const CATALOG = path.join(ROOT, 'server/src/mist/agentCommandCatalog.ts');

function balanced(text, start) {
  let depth = 0, quote = '';
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = '';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '/' && text[i + 1] === '/') { const nl = text.indexOf('\n', i); i = nl < 0 ? text.length : nl; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); if (e < 0) return null; i = e + 1; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/** 读取 `type Name = …;` 声明的右侧（到顶层分号或顶层换行且下一行不以 | / & 续写为止）。 */
function declaration(text, start) {
  let depth = 0, quote = '';
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote && text[i - 1] !== '\\') quote = ''; continue; }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '/' && text[i + 1] === '/' ) { const nl = text.indexOf('\n', i); i = nl < 0 ? text.length : nl - 1; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? text.length : e + 1; continue; }
    if ('{([<'.includes(c)) depth++;
    else if ('})]>'.includes(c) && !(c === '>' && text[i - 1] === '=')) depth--;
    else if (depth === 0 && c === ';') return text.slice(start, i);
    else if (depth === 0 && c === '\n' && !/^\s*[|&]/.test(text.slice(i + 1, i + 200))) return text.slice(start, i);
  }
  return null;
}
const stripComments = value => value.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
export function collectTypes() {
  const types = new Map();
  for (const file of fs.readdirSync(SHARED).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).sort()) {
    const text = fs.readFileSync(path.join(SHARED, file), 'utf8');
    for (const match of text.matchAll(/(?:^|\n)\s*(?:export\s+)?type\s+([A-Z]\w*)(?:<[^=]*>)?\s*=\s*/g)) {
      if (types.has(match[1])) continue;
      const body = declaration(text, match.index + match[0].length);
      if (body) types.set(match[1], stripComments(body).replace(/\s+/g, ' ').trim());
    }
  }
  return types;
}
const BUILTIN = new Set(['Array', 'Record', 'Partial', 'Pick', 'Omit', 'Exclude', 'Extract', 'Required', 'Readonly', 'ReadonlyArray', 'NonNullable', 'Promise']);
function referenced(payload, types, depth = 2, out = new Map()) {
  for (const [name] of payload.matchAll(/\b[A-Z]\w*\b/g)) {
    if (BUILTIN.has(name) || out.has(name) || !types.has(name)) continue;
    const body = types.get(name).slice(0, 1500); out.set(name, body);
    if (depth > 1) referenced(body, types, depth - 1, out);
  }
  return out;
}

export function buildCatalog() {
  const types = collectTypes();
  const found = new Map();
  for (const file of fs.readdirSync(SHARED).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).sort()) {
    const text = fs.readFileSync(path.join(SHARED, file), 'utf8');
    // `{` 与 type 之间允许注释；type 可写成字面量联合（`type: 'a' | 'b'; payload: …`），联合中每个类型共用同一 payload。
    for (const match of text.matchAll(/\{\s*(?:\/\*(?:[^*]|\*(?!\/))*\*\/\s*|\/\/[^\n]*\n\s*)*type:\s*('[a-z][\w]*(?:\.[\w]+)+'(?:\s*\|\s*'[a-z][\w]*(?:\.[\w]+)+')*)\s*;\s*payload\??:\s*/g)) {
      const at = match.index + match[0].length;
      let payload = text[at] === '{' ? balanced(text, at) : (text.slice(at).match(/^[\w.<>[\]|' ]+/) || [''])[0].trim();
      // 联合类型 payload（如 `{ purpose: 'prepayment'… } | { purpose: 'bill'… }`）须收齐全部分支，否则 Agent 只能看到第一种用法。
      if (payload && text[at] === '{') {
        for (let end = at + payload.length; ;) {
          const next = text.slice(end).match(/^\s*\|\s*(?=\{)/);
          if (!next) break;
          const variant = balanced(text, end + next[0].length);
          if (!variant) break;
          payload += ' | ' + variant; end += next[0].length + variant.length;
        }
      }
      if (!payload) {
        throw new Error(`命令目录提取失败：${file} 中 ${match[1]} 的 payload 花括号未闭合或为空`);
      }
      const flat = payload.replace(/\s+/g, ' ').slice(0, 1500), refs = referenced(flat, types);
      for (const [, type] of match[1].matchAll(/'([^']+)'/g)) {
        if (!found.has(type) && !Object.hasOwn(AGENT_EXCLUDED_COMMANDS, type)) found.set(type, { type, payload: flat, ...(refs.size ? { types: Object.fromEntries([...refs].slice(0, 12)) } : {}), source: `server/src/shared/${file}` });
      }
    }
  }
  return [...found.values()].sort((a, b) => a.type.localeCompare(b.type));
}

if (isCliEntry(import.meta.url)) {
  const entries = buildCatalog();
  const next = `// 由 scripts/gen-mist-command-catalog.mjs 生成，请勿手改。\nexport const MIST_COMMAND_CATALOG: ReadonlyArray<{ type: string; payload: string; types?: Record<string, string>; source: string }> = ${JSON.stringify(entries, null, 1)};\n`;
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(CATALOG) ? fs.readFileSync(CATALOG, 'utf8') : '';
    if (current !== next) { console.error('命令目录与源码不一致，请运行 node scripts/gen-mist-command-catalog.mjs'); process.exit(1); }
    console.log('✓ 命令目录与源码一致');
  } else { fs.writeFileSync(CATALOG, next); console.log(`✓ ${entries.length} 个命令 → ${path.relative(ROOT, CATALOG)}`); }
}
