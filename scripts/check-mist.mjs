#!/usr/bin/env node
/**
 * Mist Atelier 迁移守门脚本（Flat Frost 规则的机器检查）。
 *
 *   node scripts/check-mist.mjs                      # 检查 docs/mist-atelier/migrated.txt 里登记的已迁移文件 + Mist 本身
 *   node scripts/check-mist.mjs components/OrderManager.tsx components/orders/   # 只检查指定文件/目录
 *
 * 退出码：0 = 通过；1 = 有 error。warning 不阻断，但要在 PR 说明里解释。
 * 规则来源：docs/mist-atelier/01-principles.md。不要为了过检查而改这个脚本——改代码。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = p => path.relative(root, p);

const RULES = [
  // [id, level, regex, message]
  ['no-isDarkMode', 'error', /\bisDarkMode\b/, '已迁移文件不得再按 isDarkMode 分支——深浅色只由 token 决定（MistRoot 跟随宿主主题）'],
  ['no-tw-dark', 'error', /(["'`\s])dark:[\w\-\[]/, '不得使用 Tailwind dark: 变体'],
  ['no-hex', 'error', /(?<![\w&])#[0-9a-fA-F]{3,8}\b(?![\w-])/, '不得写死颜色，使用 var(--mist-*) 或组件 tone'],
  ['no-rgba', 'warn', /\brgba?\(|\bhsla?\(/, '疑似写死颜色，确认是否应改为 token'],
  ['no-tw-shadow', 'error', /(["'`\s])(drop-)?shadow(-[\w[\]/.]+)?(?=["'`\s])/, 'Flat Frost 禁止阴影（浮层由组件自带）'],
  ['no-tw-border', 'error', /(["'`\s])(border|border-[trblxy]|border-[\w[\]/.-]+|ring|ring-[\w[\]/.-]+|divide-[\w-]+|outline-[\w-]+)(?=["'`\s])/, 'Flat Frost 禁止描边/ring/divide，层级用填充色'],
  ['no-tw-color', 'error', /(["'`\s])(bg|text|from|via|to|fill|stroke)-(white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(-\d{2,3})?(\/\d+)?(?=["'`\s])/, '不得使用 Tailwind 调色板颜色'],
  ['no-tw-rounded', 'warn', /(["'`\s])rounded(-[\w[\]]+)?(?=["'`\s])/, '圆角应来自组件；自定义块请用 var(--mist-r-*)'],
  ['no-tw-weight', 'error', /(["'`\s])font-(medium|semibold|bold|extrabold|black)(?=["'`\s])/, '字重只来自组件 / var(--mist-fw-*)'],
  ['no-style-shadow', 'error', /\b(boxShadow|textShadow)\s*:/, '内联样式不得写阴影'],
  ['no-style-border', 'error', /\bborder(Top|Right|Bottom|Left|Color|Width)?\s*:\s*['"`]?(?!0\b|none\b)/, '内联样式不得写描边'],
  ['no-bds', 'error', /(["'`\s])bds-[\w-]+/, '已迁移文件不得混用旧 BDS 类名'],
  ['no-old-shell', 'error', /from\s+['"][./]*(components\/)?(Sidebar|ui\/PageHeader|bds\/[\w/]+)['"]/, '已迁移文件不得引用旧外壳/BDS 组件'],
  ['no-alert', 'error', /\b(window\.)?(alert|confirm)\(/, '用 Dialog / useToast，不用浏览器原生弹窗'],
  ['no-spinner', 'warn', /animate-spin|Loader2/, '加载态用 DataTable loading / Skeleton，不要自画 spinner'],
];

const EXEMPT_FILES = [/components\/mist\/markSvg\.ts$/, /dev-ui-preview\/mist-atelier\/app\/data\.ts$/];
const EXEMPT_RULES_IN_MIST = new Set(['no-rgba', 'no-tw-rounded']);

function listFiles(p) {
  const abs = path.resolve(root, p);
  if (!fs.existsSync(abs)) { console.error(`✗ 找不到 ${p}`); process.exitCode = 1; return []; }
  const lst = fs.lstatSync(abs);
  if (lst.isSymbolicLink()) return [];
  if (lst.isFile()) return [abs];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap(d => d.name === 'node_modules' || d.name.startsWith('.') || d.isSymbolicLink() ? [] : listFiles(path.join(abs, d.name)))
    .filter(f => /\.(tsx?|jsx?)$/.test(f));
}

let targets = process.argv.slice(2);
if (!targets.length) {
  const manifest = path.join(root, 'docs/mist-atelier/migrated.txt');
  const listed = fs.existsSync(manifest) ? fs.readFileSync(manifest, 'utf8').split('\n').map(s => s.replace(/#.*/, '').trim()).filter(Boolean).filter(s => !s.startsWith('view:')) : [];
  targets = ['components/mist', 'dev-ui-preview/mist-atelier/app', ...listed];
}
const toPosixPath = p => p.split(path.sep).join('/');
const files = [...new Set(targets.flatMap(listFiles))].filter(f => !EXEMPT_FILES.some(r => r.test(toPosixPath(f))));

function scanTemplateLiteral(src, start) {
  let s = '`';
  let i = start + 1;
  const n = src.length;
  while (i < n) {
    if (src[i] === '\\') { s += src[i] + (src[i + 1] ?? ''); i += 2; continue; }
    if (src[i] === '`') { s += src[i++]; break; }
    if (src[i] === '$' && src[i + 1] === '{') {
      let depth = 1;
      s += '${';
      i += 2;
      while (i < n && depth > 0) {
        const ch = src[i];
        if (ch === '`') {
          const nested = scanTemplateLiteral(src, i);
          s += nested.text;
          i = nested.next;
          continue;
        }
        if (ch === "'" || ch === '"') {
          s += ch; i++;
          while (i < n) {
            if (src[i] === '\\') { s += src[i] + (src[i + 1] ?? ''); i += 2; continue; }
            const q = src[i++]; s += q;
            if (q === ch || q === '\n') break;
          }
          continue;
        }
        if (ch === '/' && src[i + 1] === '/') {
          while (i < n && src[i] !== '\n') i++;
          continue;
        }
        if (ch === '/' && src[i + 1] === '*') {
          i += 2;
          while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') s += '\n'; i++; }
          if (i < n) i += 2;
          continue;
        }
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        s += src[i++];
      }
      continue;
    }
    s += src[i++];
  }
  return { text: s, next: i };
}

const REGEX_OK_PREV = new Set(['{', '}', '(', '[', ',', ';', ':', '=', '!', '&', '|', '?', '+', '-', '*', '%', '~', '^', '>', '\n', '']);

function stripCommentsPreserveLines(src) {
  let out = '';
  let i = 0;
  let lastSig = '';
  const n = src.length;
  const emit = text => {
    out += text;
    for (let k = 0; k < text.length; k++) {
      const ch = text[k];
      if (ch !== ' ' && ch !== '\t' && ch !== '\r') lastSig = ch;
    }
  };
  while (i < n) {
    const c = src[i], d = src[i + 1];
    // 行注释：避开裸 URL 里的 `://`（字符串/模板里的 URL 已在下方分支完整保留）
    if (c === '/' && d === '/' && src[i - 1] !== ':') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      i += 2;
      let nl = 0;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') nl++;
        i++;
      }
      if (i < n) i += 2;
      out += '\n'.repeat(nl);
      if (nl) lastSig = '\n';
      continue;
    }
    if (c === '"' || c === "'") {
      let s = c;
      i++;
      while (i < n) {
        if (src[i] === '\\') { s += src[i] + (src[i + 1] ?? ''); i += 2; continue; }
        if (src[i] === '\n') break;
        s += src[i];
        if (src[i++] === c) break;
      }
      emit(s);
      continue;
    }
    if (c === '`') {
      const tpl = scanTemplateLiteral(src, i);
      i = tpl.next;
      emit(tpl.text);
      continue;
    }
    if (c === '/' && REGEX_OK_PREV.has(lastSig)) {
      let s = c;
      i++;
      let inClass = false;
      while (i < n && src[i] !== '\n') {
        if (src[i] === '\\') { s += src[i] + (src[i + 1] ?? ''); i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) { s += src[i++]; break; }
        s += src[i++];
      }
      while (i < n && /[a-z]/i.test(src[i])) s += src[i++];
      emit(s);
      continue;
    }
    emit(c);
    i++;
  }
  return out;
}

let errors = 0, warns = 0;
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  const posixFile = toPosixPath(f);
  const isMist = /components\/mist\/|dev-ui-preview\/mist-atelier\//.test(posixFile);
  const lines = src.split('\n');
  const codeLines = stripCommentsPreserveLines(src).split('\n');
  lines.forEach((line, i) => {
    const code = codeLines[i] ?? '';
    if (/(?:\/\/|\/\*)\s*mist-allow\b/.test(line)) return; // 单行豁免：仅认注释中的 // mist-allow 或 /* mist-allow */
    for (const [id, level, re, msg] of RULES) {
      if (isMist && EXEMPT_RULES_IN_MIST.has(id)) continue;
      if (re.test(code)) {
        level === 'error' ? errors++ : warns++;
        console.log(`${level === 'error' ? '✗' : '!'} ${rel(f)}:${i + 1}  [${id}] ${msg}\n    ${line.trim().slice(0, 140)}`);
      }
    }
  });
  if (!isMist && /\.tsx$/.test(f) && !/components\/mist['"/]/.test(src) && !/from ['"][./]*mist['"]/.test(src)) {
    warns++; console.log(`! ${rel(f)}  [use-mist] 已登记为迁移文件，但没有从 components/mist 引入任何组件`);
  }
}
console.log(`\nMist check: ${files.length} 个文件 · ${errors} error · ${warns} warning`);
if (errors) process.exitCode = 1;
