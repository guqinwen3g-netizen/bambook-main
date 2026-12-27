#!/usr/bin/env node
/**
 * 未转义插值扫描器 —— 外部输入面排查的可复现工具。
 *
 * 用途：扫出所有「拼进 HTML 字符串但没有被转义函数包裹」的 ${...} 插值，供人工定级。
 * 背景（2026-09-15）：Bambook 有多条「业务数据 → 裸 HTML 字符串」的渲染链（服务端单据模板、
 * 辅料任务通知单打印链路）。只要有一个外部可控字符串漏了 esc()，就是存储型 XSS。
 * 靠人眼 review 不可靠，用脚本把可疑点全列出来逐条过。
 *
 * 用法：
 *   node scripts/scan-unescaped-interpolation.mjs                 # 默认扫内置两套目标
 *   node scripts/scan-unescaped-interpolation.mjs <file|dir> ...   # 扫指定路径
 *
 * 输出：每个可疑插值一行（文件:行号: 插值表达式）。**多数是数字/枚举/内部常量，非缺陷**——
 * 本脚本只负责不漏，定级靠人。定级时问三个问题：
 *   1. 这个值能被外部（客户/供应商/邮件同步/导入）控制吗？
 *   2. 它是字符串还是数字/枚举？（数字、内部常量、类名 = 安全）
 *   3. 它最终落进 HTML 的哪里？（文本节点风险低，属性内/标签内 = 高危）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './lib/acceptance-selfcheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 已知安全函数名：仅当整个 `${...}` 表达式是单个完整调用时才视作安全 */
const SAFE_FN_NAMES = [
  'esc',
  'escapeHtml',
  'dash',
  'qty',
  'money',
  'num',
  'linesToHtml',
  'renderDocStamp',
  'fmt',
  'pct',
  'cur',
  'badge',
  'infoCell',
  'fieldRow',
  'docStr',
  'partyBlock',
  'exporterBlock',
  'shippingMarks',
  'imageCell',
  'resolveInvoiceNo',
  'formatDate',
  'formatDocNumber',
  'formatMoney',
  'statusSemanticClass',
];
const SAFE_FN_HEAD = new RegExp(`^(${SAFE_FN_NAMES.join('|')})\\s*\\(`);

/** 纯数字/三元/索引，不含变量插值 —— 噪声太大，跳过 */
const NOISE = /^\$\{\s*(i|idx|index)\s*(\+\s*1)?\s*\}$|^\$\{\s*Date\.now\(\)\s*\}$|^\$\{\s*[A-Za-z_$][\w.]*\s*\?\s*'[^']*'\s*:\s*'[^']*'\s*\}$/;

/**
 * 默认只扫**真正拼 HTML 字符串**的模块。
 * 别把 React 组件（.tsx）加进来——JSX 走 React 默认转义，扫出来几百条全是噪声
 * （实测把 DocumentCenter.tsx 加进来会从 ~80 条涨到 449 条）。
 * 新增「业务数据 → 裸 HTML 字符串」的渲染器时，记得把它登记到这里。
 */
const DEFAULT_TARGETS = [
  'server/src/templates',                  // 服务端单据模板（14 个 docTemplates）
  'server/src/mist/trimTaskNoticePrint.ts', // 辅料任务通知单打印 HTML 字符串
];

function walk(p, out = []) {
  const st = fs.statSync(p);
  if (st.isFile()) {
    if (/\.(ts|tsx)$/.test(p)) out.push(p);
    return out;
  }
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    // 测试文件里本来就写着注入 payload，扫出来全是预期噪声
    if (e.name === '__tests__' || /\.test\.tsx?$/.test(e.name)) continue;
    walk(path.join(p, e.name), out);
  }
  return out;
}

/**
 * 判断 `${inner}` 是否是「单个完整的安全函数调用」。
 * 防止 `${esc(a) + userInput}` / `${cond ? esc(a) : userInput}` 被前缀或局部子串误判安全。
 */
export function isSingleSafeCall(inner) {
  const trimmed = inner.trim();
  const m = SAFE_FN_HEAD.exec(trimmed);
  if (!m) return false;

  const openIdx = m[0].length - 1;
  let depth = 0;
  let i = openIdx;
  while (i < trimmed.length) {
    const c = trimmed[i];
    const next = trimmed[i + 1];
    if (c === '/' && next === '/') {
      i += 2;
      while (i < trimmed.length && trimmed[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < trimmed.length && !(trimmed[i] === '*' && trimmed[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (c === "'" || c === '"') {
      const q = c;
      i += 1;
      while (i < trimmed.length) {
        if (trimmed[i] === '\\') { i += 2; continue; }
        if (trimmed[i] === q) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (c === '`') {
      // 跳过内嵌模板字面量及其中的 ${...} 平衡花括号
      let tplStack = 1;
      const braceStack = [];
      i += 1;
      while (i < trimmed.length && tplStack > 0) {
        const tc = trimmed[i];
        if (braceStack.length === 0) {
          if (tc === '\\') { i += 2; continue; }
          if (tc === '`') { tplStack -= 1; i += 1; continue; }
          if (tc === '$' && trimmed[i + 1] === '{') { braceStack.push(0); i += 2; continue; }
          i += 1;
          continue;
        }
        if (tc === "'" || tc === '"') {
          const q = tc;
          i += 1;
          while (i < trimmed.length) {
            if (trimmed[i] === '\\') { i += 2; continue; }
            if (trimmed[i] === q) { i += 1; break; }
            i += 1;
          }
          continue;
        }
        if (tc === '{') { braceStack[braceStack.length - 1] += 1; i += 1; continue; }
        if (tc === '}') {
          if (braceStack[braceStack.length - 1] === 0) braceStack.pop();
          else braceStack[braceStack.length - 1] -= 1;
          i += 1;
          continue;
        }
        if (tc === '`') { tplStack += 1; i += 1; continue; }
        i += 1;
      }
      continue;
    }
    if (c === '(') {
      depth += 1;
    } else if (c === ')') {
      depth -= 1;
      if (depth === 0) {
        return trimmed.slice(i + 1).trim() === '';
      }
    }
    i += 1;
  }
  return false;
}

/**
 * 扫描源码中的所有模板插值 `${...}`：
 * - 正确处理单行 `/* ok *\/ code` 与跨行块注释，不再吞掉同行后续代码
 * - 支持跨行 `${...}` 与嵌套花括号 / 嵌套模板字面量
 * - 严格校验安全调用覆盖整个表达式
 */
export function scanSource(src) {
  const hits = [];
  const frames = []; // { kind: 'tpl' } | { kind: 'interp', braces: number, startLine: number, startIdx: number }
  let line = 1;
  let prevSig = '';
  let i = 0;

  const advance = (ch) => {
    if (ch === '\n') { line += 1; prevSig = ''; }
    else if (!/\s/.test(ch)) prevSig = ch;
  };

  while (i < src.length) {
    const top = frames[frames.length - 1];
    const c = src[i];
    const next = src[i + 1];

    if (top && top.kind === 'tpl') {
      if (c === '\\') {
        if (next === '\n') line += 1;
        i += next === undefined ? 1 : 2;
        continue;
      }
      if (c === '`') {
        frames.pop();
        prevSig = '`';
        i += 1;
        continue;
      }
      if (c === '$' && next === '{') {
        frames.push({ kind: 'interp', braces: 0, startLine: line, startIdx: i + 2 });
        prevSig = '{';
        i += 2;
        continue;
      }
      if (c === '\n') line += 1;
      i += 1;
      continue;
    }

    // code 或 interp 内部
    if (c === '/' && next === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') line += 1;
        i += 1;
      }
      i += i < src.length ? 2 : 0;
      continue;
    }
    if (c === "'" || c === '"') {
      const q = c;
      i += 1;
      while (i < src.length) {
        if (src[i] === '\\') {
          if (src[i + 1] === '\n') line += 1;
          i += i + 1 < src.length ? 2 : 1;
          continue;
        }
        if (src[i] === '\n') line += 1;
        if (src[i] === q) { prevSig = q; i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (c === '`') {
      frames.push({ kind: 'tpl' });
      prevSig = '`';
      i += 1;
      continue;
    }
    if (c === '/' && !/[)\]}A-Za-z0-9_$'"`]/.test(prevSig)) {
      // 简单正则字面量跳过，避免 /["'`]/ 打开伪字符串/模板
      i += 1;
      let inClass = false;
      while (i < src.length && src[i] !== '\n') {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) { prevSig = '/'; i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (top && top.kind === 'interp') {
      if (c === '{') {
        top.braces += 1;
        prevSig = '{';
        i += 1;
        continue;
      }
      if (c === '}') {
        if (top.braces === 0) {
          const inner = src.slice(top.startIdx, i);
          const rawFull = '${' + inner + '}';
          frames.pop();
          prevSig = '}';
          i += 1;
          if (!isSingleSafeCall(inner) && !NOISE.test(rawFull)) {
            const compact = '${' + inner.replace(/\s+/g, ' ').trim() + '}';
            hits.push({ line: top.startLine, expr: compact.slice(0, 120) });
          }
          continue;
        }
        top.braces -= 1;
        prevSig = '}';
        i += 1;
        continue;
      }
    }

    advance(c);
    i += 1;
  }

  return hits;
}

export function scanFile(file) {
  return scanSource(fs.readFileSync(file, 'utf8'));
}

if (isCliEntry(import.meta.url)) {
  const targets = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_TARGETS;
  const files = [];
  for (const t of targets) {
    const abs = path.isAbsolute(t) ? t : path.join(ROOT, t);
    if (!fs.existsSync(abs)) {
      console.error(`[skip] 不存在: ${t}`);
      continue;
    }
    walk(abs, files);
  }

  let total = 0;
  for (const f of files) {
    const hits = scanFile(f);
    if (!hits.length) continue;
    total += hits.length;
    console.log(`=== ${path.relative(ROOT, f)} (${hits.length}) ===`);
    for (const h of hits) console.log(`  L${h.line}: ${h.expr}`);
  }

  console.log(`\n共 ${total} 处待人工定级（多数为数字/枚举/内部常量，非缺陷）。`);
  console.log('定级三问：① 外部可控吗 ② 字符串还是数字/枚举 ③ 落在文本节点还是属性/标签内。');
}
