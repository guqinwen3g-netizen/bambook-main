#!/usr/bin/env node
/**
 * 把 wiki/pages/*.md 生成一份可离线打开的 HTML 说明书。
 *
 *   npm run wiki:build
 * 产物：wiki/site/index.html + wiki/site/assets/**（构建产物，不入库）
 *
 * 设计取舍：
 * - 单页 HTML：侧栏目录 + 全文搜索 + 打印样式，员工双击即可阅读，不需要服务器；
 * - 每章标题旁显示核验徽标（已核验 / 需复核 / 草稿），版本信息来自 registry 同一套判定；
 * - 图片统一渲染成 figure + 图注，动图（GIF）与静图走同一路径。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { marked } from 'marked';
import { isCliEntry } from './lib/acceptance-selfcheck.mjs';
import { root, WIKI, SITE as DEFAULT_SITE, PART_ORDER, STATUS_LABEL, VERDICT_LABEL, snapshot } from './wiki-lib.mjs';
import { renderManualFigure } from './manual-media.mjs';
import { renderLesson, renderLessonShowcase, renderLessonMediaCards, lessonStyles, lessonRuntime } from './manual-lesson.mjs';
import { manualNavigationRuntime } from './manual-navigation.mjs';
import { readLessonCatalog, publicManualCatalog, requireTrackedLessonSources } from './manual-catalog.mjs';
import { renderSopOverview, readTextSops, linkTextSops, sopStyles } from './manual-sop.mjs';
import { getChapterLessonRows, getChapterShowcaseMeta, getSopLessonRows } from './manual-embeds.mjs';

marked.setOptions({ gfm: true, breaks: false });

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const CJK_PUNCT_RE = /[「」『』（）【】《》〈〉〔〕“”‘’、，。；：！？]/;
const ANY_PUNCT_RE = /[「」『』（）【】《》〈〉〔〕“”‘’、，。；：！？!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const WORD_CHAR_RE = /[^\s「」『』（）【】《》〈〉〔〕“”‘’、，。；：！？!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

/**
 * Fix CommonMark flanking failure when CJK fullwidth punctuation or CJK text
 * sits directly against `**...**` strong delimiters (e.g. `或**售后（含冲回）**时`,
 * `归属**「公司顶层」**，`). Fenced code blocks, inline code spans, HTML tags,
 * markdown link targets, and escaped asterisks are strictly preserved.
 */
function preprocessCjkStrongLine(line) {
  if (!line.includes('**')) return line;
  const protectedRanges = [];
  let idx = 0;
  while (idx < line.length) {
    const ch = line[idx];
    if (ch === '\\' && idx + 1 < line.length) {
      protectedRanges.push([idx, idx + 2]);
      idx += 2;
      continue;
    }
    if (ch === '`') {
      let tickEnd = idx;
      while (tickEnd < line.length && line[tickEnd] === '`') tickEnd++;
      const tickLen = tickEnd - idx;
      let search = tickEnd;
      let closedAt = -1;
      while (search < line.length) {
        const nextTick = line.indexOf('`', search);
        if (nextTick === -1) break;
        let runEnd = nextTick;
        while (runEnd < line.length && line[runEnd] === '`') runEnd++;
        if (runEnd - nextTick === tickLen) {
          closedAt = runEnd;
          break;
        }
        search = runEnd;
      }
      if (closedAt !== -1) {
        protectedRanges.push([idx, closedAt]);
        idx = closedAt;
        continue;
      }
      idx = tickEnd;
      continue;
    }
    if (ch === '<') {
      const close = line.indexOf('>', idx + 1);
      if (close !== -1 && /^<(?:\/?[a-zA-Z][a-zA-Z0-9-]*|!--|https?:\/\/)/.test(line.slice(idx, close + 1))) {
        protectedRanges.push([idx, close + 1]);
        idx = close + 1;
        continue;
      }
    }
    if (ch === ']' && line[idx + 1] === '(') {
      let depth = 0;
      let end = idx + 1;
      while (end < line.length) {
        if (line[end] === '\\' && end + 1 < line.length) { end += 2; continue; }
        if (line[end] === '(') depth++;
        else if (line[end] === ')') {
          depth--;
          if (depth === 0) { end++; break; }
        }
        end++;
      }
      if (depth === 0) {
        protectedRanges.push([idx + 1, end]);
        idx = end;
        continue;
      }
    }
    idx++;
  }

  const isProtected = pos => protectedRanges.some(([start, end]) => pos >= start && pos < end);
  const markers = [];
  for (let i = 0; i < line.length - 1; i++) {
    if (line[i] !== '*' || line[i + 1] !== '*') continue;
    if (isProtected(i) || isProtected(i + 1)) continue;
    const prevIsStar = i > 0 && line[i - 1] === '*';
    const nextIsStar = i + 2 < line.length && line[i + 2] === '*';
    if (prevIsStar || nextIsStar) {
      while (i + 1 < line.length && line[i + 1] === '*') i++;
      continue;
    }
    markers.push(i);
    i++;
  }
  if (markers.length < 2) return line;

  const isTableRow = /^\s*\|/.test(line);
  const replacements = [];
  for (let m = 0; m + 1 < markers.length; m++) {
    const open = markers[m];
    const close = markers[m + 1];
    const inner = line.slice(open + 2, close);
    if (!inner || /^\s/.test(inner) || /\s$/.test(inner)) continue;
    if (isTableRow) {
      let crossesCell = false;
      for (let k = open + 2; k < close; k++) {
        if (line[k] === '|' && !isProtected(k)) { crossesCell = true; break; }
      }
      if (crossesCell) continue;
    }
    const beforeOpen = open > 0 ? line[open - 1] : '';
    const afterOpen = line[open + 2] || '';
    const beforeClose = line[close - 1] || '';
    const afterClose = close + 2 < line.length ? line[close + 2] : '';
    const blockedOpen =
      Boolean(beforeOpen) &&
      WORD_CHAR_RE.test(beforeOpen) &&
      ANY_PUNCT_RE.test(afterOpen) &&
      (CJK_CHAR_RE.test(beforeOpen) || CJK_PUNCT_RE.test(afterOpen));
    const blockedClose =
      Boolean(afterClose) &&
      ANY_PUNCT_RE.test(beforeClose) &&
      WORD_CHAR_RE.test(afterClose) &&
      (CJK_PUNCT_RE.test(beforeClose) || CJK_CHAR_RE.test(afterClose));
    if (blockedOpen || blockedClose) {
      replacements.push([open, close + 2, `<strong>${inner}</strong>`]);
    }
    m++;
  }
  if (!replacements.length) return line;

  let out = '';
  let cursor = 0;
  for (const [start, end, html] of replacements) {
    out += line.slice(cursor, start) + html;
    cursor = end;
  }
  return out + line.slice(cursor);
}

/** Preprocess markdown to fix CJK-adjacent `**` flanking while skipping fenced/indented/inline code. */
export function preprocessWikiMarkdown(markdown) {
  const lines = String(markdown).split('\n');
  let fenceChar = '';
  let fenceLen = 0;
  let prevBlank = true;
  let inIndentedCode = false;
  const out = [];
  for (const line of lines) {
    if (fenceChar) {
      const closeMatch = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
      }
      prevBlank = false;
      out.push(line);
      continue;
    }
    const openMatch = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
    if (openMatch && (openMatch[1][0] === '~' || !openMatch[2].includes('`'))) {
      fenceChar = openMatch[1][0];
      fenceLen = openMatch[1].length;
      inIndentedCode = false;
      prevBlank = false;
      out.push(line);
      continue;
    }
    const isBlank = /^\s*$/.test(line);
    if (isBlank) {
      prevBlank = true;
      out.push(line);
      continue;
    }
    const isListItem = /^\s*(?:[-*+]|\d+[.)])\s/.test(line);
    if ((prevBlank || inIndentedCode) && /^(?: {4}|\t)/.test(line) && !isListItem) {
      inIndentedCode = true;
      prevBlank = false;
      out.push(line);
      continue;
    }
    inIndentedCode = false;
    prevBlank = false;
    out.push(preprocessCjkStrongLine(line));
  }
  return out.join('\n');
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const slugify = s => s.toLowerCase().replace(/[^\w\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '');

/** 图片 → figure + 图注；标题 → 可跳转锚点。 */
export function polish(html, idPrefix = '') {
  return html
    // Old company-run GIFs are retained as internal material, not presented in the employee edition.
    .replace(/<p>\s*<img([^>]*?)>\s*<\/p>/g, (_m, attrs) => /src="[^"]+\.gif"/i.test(attrs) ? '' : renderManualFigure(attrs))
    .replace(/<img(?![^>]*loading=)([^>]*?)>/g, '<img$1 loading="lazy" decoding="async">')
    .replace(/<h([23])>(.*?)<\/h\1>/g, (_m, level, inner) => {
      const id = idPrefix + slugify(inner.replace(/<[^>]+>/g, ''));
      return `<h${level} id="${id}">${inner}<a class="anchor" href="#${id}" aria-label="本节链接">#</a></h${level}>`;
    })
    .replace(/<table>/g, '<div class="table-wrap"><table>')
    .replace(/<\/table>/g, '</table></div>');
}

/** Render markdown for wiki chapters and text SOPs with CJK strong preprocessing + HTML polish. */
export function renderWikiMarkdown(markdown, idPrefix = '') {
  return polish(marked.parse(preprocessWikiMarkdown(markdown)), idPrefix);
}

/**
 * Remove duplicate `data-frames` JSON from `.showcase-pane` tags only when the same
 * lesson id exists in `standaloneFramesById` with byte-identical escaped JSON.
 */
export function dedupeShowcaseFrames(html, standaloneFramesById) {
  return String(html).replace(
    /(<div\b[^>]*\bclass="showcase-pane"[^>]*>)/g,
    tag => {
      const idMatch = tag.match(/\bdata-lesson-id="([^"]+)"/);
      const framesMatch = tag.match(/ data-frames="([^"]*)"/);
      if (!idMatch || !framesMatch) return tag;
      const expected = standaloneFramesById.get(idMatch[1]);
      if (expected === undefined || expected !== framesMatch[1]) return tag;
      return tag.replace(framesMatch[0], '');
    }
  );
}

export function buildWiki(argv = process.argv.slice(2)) {
const { values } = parseArgs({ args: argv, options: { 'out-dir': { type: 'string' }, 'require-tracked': { type: 'boolean', default: false } } });
const SITE = values['out-dir'] ? path.resolve(values['out-dir']) : DEFAULT_SITE;
if (SITE !== DEFAULT_SITE && fs.existsSync(SITE) && fs.readdirSync(SITE).length) {
  let owned = false;
  try { owned = JSON.parse(fs.readFileSync(path.join(SITE, 'manual-version.json'), 'utf8')).siteKind === 'bambook-employee-manual'; } catch {}
  if (!owned) throw new Error('输出目录已有其他文件，请使用空目录或已生成的教学目录');
}

const snap = snapshot();
const { version, head, branch, chapters, modules, missingModules } = snap;
const trackOf = lesson => lesson.track || '08 采购结算、票据与付款结账';
const catalog = readLessonCatalog();
if (catalog.issues.length) throw new Error(catalog.issues.map(issue => `${issue.lessonId}：${issue.message}`).join('\n'));
if (values['require-tracked']) requireTrackedLessonSources(catalog);
const lessons = catalog.lessons.map(row => row.lesson);
/** 软件实施 Agent 维护的文字 SOP；正式构建同样要求已纳入 Git。 */
const textSops = readTextSops(WIKI);
if (values['require-tracked']) {
  const trackedSops = new Set(execFileSync('git', ['ls-files', '--', 'wiki/sop'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean));
  const untracked = textSops.filter(sop => !trackedSops.has(sop.file));
  if (untracked.length) throw new Error(`正式教学构建需要已纳入Git的文字SOP：${untracked.map(sop => sop.file).join('、')}`);
}
/** 课程按业务链分组：主干先于采购付款；未写 track 的旧课程属于采购结算与付款。 */
const lessonTracks = [...new Set(lessons.map(trackOf))];
const captures = new Map(catalog.lessons.map(row => [row.id, row.capture]));
for (const l of lessons) if (l.nextLesson && !lessons.some(x => x.id === l.nextLesson.id)) throw new Error(`${l.title}：下一课不存在 ${l.nextLesson.id}`);
for (const chapter of chapters) {
  for (const match of chapter.body.matchAll(/!\[[^\]]*\]\((assets\/[\w/.-]+\.(?:gif|png|jpg|webp))\)/gi)) {
    const file = match[1];
    if (!fs.existsSync(path.join(WIKI, file))) throw new Error(`${chapter.title}：素材不存在 ${file}`);
    if (/\.gif$/i.test(file) && !fs.existsSync(path.join(WIKI, file.replace(/\.gif$/i, '-poster.png')))) throw new Error(`${chapter.title}：演示缺少静态封面 ${file}`);
  }
}
const generatedAt = new Date().toISOString().replace('T', ' ').slice(0, 16);
const tally = chapters.reduce((acc, c) => ({ ...acc, [c.verdict]: (acc[c.verdict] || 0) + 1 }), {});

const badge = c => c.verdict === 'current' ? '' : `<span class="badge warn">${c.verdict === 'stale' ? '待复核' : '整理中'}</span>`;

const byPart = PART_ORDER.map(part => ({ part, items: chapters.filter(c => c.part === part) }))
  .concat([{ part: '其他', items: chapters.filter(c => !PART_ORDER.includes(c.part)) }])
  .filter(g => g.items.length);

const referenceNav = byPart
  .map(g => `<div class="nav-part"><div class="nav-part-title">${esc(g.part)}</div>${g.items
    .map(c => `<a class="nav-item" href="#${esc(c.slug)}" data-target="${esc(c.slug)}">${esc(c.title)}${c.verdict === 'stale' ? '<i class="dot"></i>' : ''}</a>`)
    .join('')}</div>`)
  .join('');
const nav = `<div class="nav-part"><div class="nav-part-title">开始学习</div><a class="nav-item" href="#start" data-target="start">学习首页</a></div>${lessonTracks.map(t => `<div class="nav-part"><div class="nav-part-title">${esc(t)}</div>${lessons.filter(l => trackOf(l) === t).map(l => `<a class="nav-item" href="#${esc(l.id)}" data-target="${esc(l.id)}">${esc(l.title)}</a>`).join('')}</div>`).join('')}<div class="nav-part"><div class="nav-part-title">岗位 SOP</div><a class="nav-item" href="#sop-overview" data-target="sop-overview">岗位 SOP 总览</a>${textSops.map(sop => `<a class="nav-item" href="#${esc(sop.id)}" data-target="${esc(sop.id)}">${esc(sop.title)}</a>`).join('')}</div><div class="nav-reference-label">业务参考手册</div>${referenceNav}`;
const start = `<section id="start" class="chapter manual-start"><p class="lesson-kicker">Bambook · 员工使用手册</p><h1>从一件具体工作开始</h1><p class="start-intro">按真实外贸与内销推进顺序查找工作，跟着图示动画操作，再核对结果和下一位接手人。</p>${lessonTracks.map(t => `<h2 class="learning-track">${esc(t)}</h2>${renderLessonMediaCards(catalog.lessons.filter(row => trackOf(row.lesson) === t), { badgeText: '▶ 动画课', headingTag: 'h2' })}`).join('')}<h2 class="learning-track">按岗位查 SOP</h2><div class="reference-cards sop-cards"><a href="#sop-overview"><span>全部岗位</span><strong>岗位 SOP 总览</strong><small>按业务链看先后与交接，按岗位看自己负责的事项</small></a>${textSops.map(sop => `<a href="#${esc(sop.id)}"><span>岗位 SOP</span><strong>${esc(sop.title)}</strong><small>按标准步骤与交接要点办理</small></a>`).join('')}</div><div class="start-standard"><h2>每节教学，回答四个问题</h2><div><span><b>01</b> 从哪里进入</span><span><b>02</b> 具体点哪里</span><span><b>03</b> 结果怎样核对</span><span><b>04</b> 交给谁继续</span></div></div><h2>按业务环节查说明</h2><div class="reference-cards">${byPart.flatMap(g=>g.items).filter(c=>c.slug!=='00-阅读指引').map(c=>`<a href="#${esc(c.slug)}"><span>${esc(c.part)}</span><strong>${esc(c.title)}</strong><small>完整业务流程、权限边界与常见问题</small></a>`).join('')}</div></section>`;

const standaloneLessonsHtml = catalog.lessons.map(row => renderLesson(row.lesson, row.capture, { assetVersion: row.contentSha256 })).join('\n');
const standaloneFramesById = new Map();
for (const m of standaloneLessonsHtml.matchAll(/<section id="([^"]+)" class="chapter lesson" data-lesson data-frames="([^"]*)"/g)) {
  standaloneFramesById.set(m[1], m[2]);
}

const sections = chapters
  .map(c => {
    const meta = getChapterShowcaseMeta(c.slug);
    const embedded = renderLessonShowcase(getChapterLessonRows(c.slug, catalog.lessons, { limit: 4 }), {
      title: meta.title,
      kicker: meta.kicker,
      variant: 'chapter',
      showcaseId: c.slug,
      inlineFrames: false,
    });
    return `<section id="${esc(c.slug)}" class="chapter">
  <div class="chapter-head">
    <h1>${esc(c.title)}</h1>
    ${badge(c)}
  </div>
  ${embedded}
  ${linkTextSops(renderWikiMarkdown(c.body, `${c.slug}-`), textSops)}
</section>`;
  })
  .join('\n');

const sopSections = dedupeShowcaseFrames([
  renderSopOverview(lessons, trackOf, textSops, { catalogLessons: catalog.lessons }),
  ...textSops.map(sop => {
    const embedded = renderLessonShowcase(getSopLessonRows(sop.name, catalog.lessons, { limit: 4 }), {
      title: '配套界面图示动画 · 文字 + 画面',
      kicker: 'SOP 实操演示',
      variant: 'sop',
      showcaseId: sop.id,
      inlineFrames: false,
    });
    return `<section id="${esc(sop.id)}" class="chapter sop-text">
  <p class="sop-kicker">岗位 SOP · 文字版</p>
  <div class="chapter-head"><h1>${esc(sop.title)}</h1></div>
  ${embedded}
  ${linkTextSops(renderWikiMarkdown(sop.body, `${sop.id}-`), textSops)}
</section>`;
  }),
].join('\n'), standaloneFramesById);

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta name="color-scheme" content="light dark">
<script>/* 跟随应用里本机选择的深浅色（bambook.device.theme），未选时跟随系统。 */(()=>{const root=document.documentElement,media=matchMedia('(prefers-color-scheme: dark)');const pick=()=>{let theme='system';try{theme=JSON.parse(localStorage.getItem('bambook.device.theme')||'"system"');}catch{}root.dataset.theme=theme==='dark'||(theme!=='light'&&media.matches)?'dark':'light';};pick();media.addEventListener('change',pick);addEventListener('storage',event=>{if(event.key==='bambook.device.theme'||event.key===null)pick();});})();</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bambook 员工使用手册 · v${esc(version)}</title>
<style>
:root{
  color-scheme:light;
  --ink:#242a33; --ink-2:#525e6d; --ink-3:#718091; --line:#e6eaf0; --bg:#ffffff; --bg-2:#f5f7fa; --surface:#ffffff;
  --accent:#4b6a82; --ok:#35765b; --warn:#8a6839; --radius:12px;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,monospace;
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
}
*{box-sizing:border-box}
/* Keep scrolling without reserving a scrollbar gutter, matching the business client. */
*{scrollbar-width:none;scrollbar-gutter:auto}
*::-webkit-scrollbar{display:none;width:0;height:0}
[hidden]{display:none!important}
html{scroll-behavior:smooth}
body{margin:0;font-family:var(--sans);color:var(--ink);background:var(--bg);font-size:15.5px;line-height:1.85;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}
code{font-family:var(--mono);font-size:.88em;background:var(--bg-2);padding:.12em .38em;border-radius:4px;color:#24292f}
pre{background:var(--bg-2);padding:14px 16px;border-radius:var(--radius);overflow:auto}
pre code{background:none;padding:0}

/* 顶栏 */
.topbar{position:sticky;top:0;z-index:30;display:flex;align-items:center;gap:14px;height:64px;padding:0 28px;
  background:rgba(255,255,255,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.topbar .brand{font-weight:650;letter-spacing:.02em;white-space:nowrap;flex-shrink:0}
.topbar .ver{font-family:var(--mono);font-size:12px;color:var(--ink-3);padding:3px 8px;background:var(--bg-2);border-radius:6px}
.topbar .spacer{flex:1;min-width:0}
.topbar .search{width:260px;padding:8px 14px;border:1px solid var(--line);border-radius:10px;font:inherit;font-size:13px;background:var(--bg-2);color:var(--ink)}
.topbar .search:focus{outline:2px solid rgba(52,118,141,.4);outline-offset:1px;border-color:var(--accent);background:#fff}
.theme-toggle{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 11px;border-radius:10px;border:1px solid var(--line);background:var(--bg-2);color:var(--ink-2);font:inherit;font-size:13px;font-weight:500;cursor:pointer;flex-shrink:0;white-space:nowrap;transition:border-color .15s,color .15s,background .15s}
.theme-toggle:hover{border-color:var(--accent);color:var(--ink)}
.theme-toggle:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.theme-icon-moon,.theme-icon-sun{display:inline-flex;align-items:center;justify-content:center}
.theme-icon-sun{display:none}
.back-to-top{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:36px;padding:0 11px;border-radius:10px;border:1px solid var(--line);background:var(--bg-2);color:var(--ink-2);font:inherit;font-size:13px;font-weight:500;cursor:pointer;flex-shrink:0;white-space:nowrap;transition:border-color .15s,color .15s,background .15s}
.back-to-top:hover{border-color:var(--accent);color:var(--ink)}
.back-to-top:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

/* 布局 */
.layout{display:grid;grid-template-columns:276px minmax(0,1fr);max-width:1260px;margin:0 auto}
nav.toc{position:sticky;top:64px;height:calc(100vh - 64px);overflow:auto;padding:28px 14px 60px 24px;border-right:1px solid var(--line)}
.nav-part{margin-bottom:16px}
.nav-part-title{font-size:11px;letter-spacing:.12em;color:var(--ink-3);text-transform:uppercase;margin:0 0 6px 8px}
.nav-item{display:block;padding:5px 10px;border-radius:6px;color:var(--ink-2);font-size:13.5px;line-height:1.45;text-wrap:pretty;position:relative}
.nav-item:hover{background:var(--bg-2);color:var(--ink)}
.nav-item:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.nav-item.active{background:#edf2f4;color:#34566b;font-weight:600}
.nav-item .dot{position:absolute;right:8px;top:50%;transform:translateY(-50%);width:5px;height:5px;border-radius:50%;background:var(--warn)}

main{padding:36px clamp(24px,3vw,44px) 100px;min-width:0;max-width:996px}
.chapter{scroll-margin-top:80px;padding-bottom:48px;margin-bottom:40px;border-bottom:1px solid var(--line)}
.chapter:last-child{border-bottom:0}
.chapter-head{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:8px}
.chapter-head h1{font-size:clamp(26px,3vw,32px);line-height:1.3;margin:0;letter-spacing:-.02em}
.badge{font-size:11.5px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--ink-3);white-space:nowrap}
.badge.ok{color:var(--ok);border-color:#cfe8d5;background:#f2fbf4}
.badge.warn{color:var(--warn);border-color:#f0e0b8;background:#fdf8ec}
h2{font-size:19px;margin:38px 0 12px;padding-top:6px;line-height:1.45}
h3{font-size:16px;margin:22px 0 8px}
.anchor{opacity:0;margin-left:6px;color:var(--ink-3);font-weight:400;text-decoration:none}
h2:hover .anchor,h3:hover .anchor{opacity:1}
p{margin:10px 0}
ul,ol{padding-left:22px}
li{margin:8px 0;padding-left:4px}
blockquote{margin:14px 0;padding:8px 16px;border-left:3px solid var(--line);color:var(--ink-2);background:var(--bg-2);border-radius:0 6px 6px 0}
figure{margin:18px 0;text-align:center}
figure img{max-width:100%;border:1px solid var(--line);border-radius:var(--radius);display:block;margin:0 auto}
figcaption{font-size:12.5px;color:var(--ink-3);margin-top:8px}
.demo figcaption{display:flex;align-items:center;justify-content:space-between;gap:12px;text-align:left;flex-wrap:wrap}
.demo-controls{display:inline-flex;align-items:center;gap:14px;white-space:nowrap}
.demo-controls button{font:inherit;color:var(--accent);background:#edf2f4;border:0;border-radius:8px;padding:7px 12px;cursor:pointer}
.demo-controls button:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.table-wrap{overflow:auto;margin:18px 0;border:1px solid var(--line);border-radius:var(--radius)}
table{border-collapse:collapse;width:100%;font-size:13.5px}
th,td{padding:12px 16px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}
thead th{background:var(--bg-2);font-weight:600;color:var(--ink-2)}
tbody tr:last-child td{border-bottom:0}
tbody th{background:var(--bg-2);width:180px;font-weight:600;color:var(--ink-2)}
.empty{color:var(--ink-3);padding:24px 0}
mark{background:#fff3b0;padding:0 2px}
${lessonStyles}
${sopStyles}
.nav-reference-label{font-size:11px;color:var(--ink-3);margin:24px 8px 14px;border-top:1px solid var(--line);padding-top:20px}.manual-start h1{font-size:36px;line-height:1.3;margin:10px 0 16px}.start-intro{font-size:17px;color:var(--ink-2);max-width:650px}.learning-track{font-size:18px;margin:32px 0 12px}.learning-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.learning-card:not(.lesson-media-card){display:block;padding:18px 20px;border-radius:14px;background:#eaf2f5;color:var(--ink)}.learning-card-tag{font-size:12px;color:#4f7689}.learning-card:not(.lesson-media-card) h2{margin:6px 0 8px;padding:0;font-size:17px;line-height:1.4}.learning-card:not(.lesson-media-card) h2 span{float:right;font-weight:400}.learning-card:not(.lesson-media-card) p{color:var(--ink-2);font-size:13px;margin:0 0 8px;line-height:1.6}.learning-card:not(.lesson-media-card)>span:last-child{font-size:12px;color:#5d7c8c}.start-standard{margin:32px 0}.start-standard h2{font-size:18px}.start-standard>div{display:grid;grid-template-columns:repeat(2,1fr);gap:18px;font-size:14px;color:var(--ink-2)}.start-standard b{color:#7895a5;font-size:12px;margin-right:10px;font-weight:400}.reference-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.reference-cards a{display:flex;flex-direction:column;gap:8px;background:#f5f7f9;border-radius:12px;padding:18px;color:var(--ink)}.reference-cards a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.reference-cards span,.reference-cards small{font-size:12px;color:var(--ink-3)}.reference-cards strong{font-size:15px;font-weight:500}

/* 深色：画面截图保持应用浅色原样，只调整手册外框与说明。 */
:root[data-theme=dark]{color-scheme:dark;--ink:#e6eaee;--ink-2:#b4bec8;--ink-3:#8b97a3;--line:#2c353d;--bg:#14191d;--bg-2:#1c2328;--surface:#232c33;--accent:#8fb3cb;--ok:#7cc29e;--warn:#d9b36f}
:root[data-theme=dark] code{color:var(--ink)}
:root[data-theme=dark] .topbar{background:rgba(20,25,29,.92)}
:root[data-theme=dark] .topbar .search:focus{background:var(--bg);border-color:var(--accent);outline:2px solid rgba(143,179,203,.6);outline-offset:1px}
:root[data-theme=dark] .theme-toggle{background:var(--bg-2);border-color:var(--line);color:var(--ink-2)}
:root[data-theme=dark] .theme-toggle:hover{border-color:var(--accent);color:var(--ink)}
:root[data-theme=dark] .theme-icon-moon{display:none}
:root[data-theme=dark] .theme-icon-sun{display:inline-flex}
:root[data-theme=dark] .back-to-top{background:var(--bg-2);border-color:var(--line);color:var(--ink-2)}
:root[data-theme=dark] .back-to-top:hover{border-color:var(--accent);color:var(--ink)}
:root[data-theme=dark] .nav-item.active{background:#22303a;color:#cfe1ec}
:root[data-theme=dark] .badge.ok{border-color:#2f5a44;background:#1a2a22}
:root[data-theme=dark] .badge.warn{border-color:#5a4a2c;background:#2a2419}
:root[data-theme=dark] mark{background:#5a4d1e;color:var(--ink)}
:root[data-theme=dark] .demo-controls button{background:#22303a}
:root[data-theme=dark] .learning-card:not(.lesson-media-card){background:#1d2a31}
:root[data-theme=dark] .learning-card-tag,:root[data-theme=dark] .learning-card:not(.lesson-media-card)>span:last-child{color:#9dbccd}
:root[data-theme=dark] .start-standard b{color:#9dbccd}
:root[data-theme=dark] .reference-cards a{background:var(--bg-2)}
:root[data-theme=dark] .lesson{--l-accent:#5aa3bd;--l-accent-ink:#a9d3e2;--l-tint:rgba(90,163,189,.14);--l-tint-2:rgba(90,163,189,.24);--l-fill:rgba(255,255,255,.05)}
:root[data-theme=dark] .rail-n{background:var(--bg-2)}
:root[data-theme=dark] .lesson-rail button.done .rail-n,:root[data-theme=dark] .lesson-choice button.right{background:#1f3a2c;border-color:#3a6b51;color:#b2e4c7}
:root[data-theme=dark] .lesson-choice button.wrong{background:#3a2420;border-color:#74453d;color:#f4beb3}
:root[data-theme=dark] .lesson-side{background:var(--bg-2)}
:root[data-theme=dark] .lesson-fill{background:#4a3f1c;color:var(--ink)}
:root[data-theme=dark] .lesson-trouble{background:#2a2419}
:root[data-theme=dark] .lesson-trouble summary{color:#e2c38c}
:root[data-theme=dark] .shot{background:#2a3338;box-shadow:0 10px 30px rgba(0,0,0,.4)}
:root[data-theme=dark] .lesson-footer{background:rgba(20,25,29,.94)}
:root[data-theme=dark] .lesson-done{background:#18271f}
:root[data-theme=dark] .lesson-chain li{background:var(--bg-2);color:#9fd8b7}
:root[data-theme=dark] .lesson-chain li.me{background:#2f6a4f;color:#fff}
.mobile-nav{display:none}

@media (max-width:900px){
  .layout{grid-template-columns:1fr}
  nav.toc{display:none}
  .mobile-nav{display:block;margin:16px 20px 0;border:1px solid var(--line);border-radius:var(--radius);padding:8px 14px}
  .mobile-nav summary{cursor:pointer;color:var(--ink-2);font-weight:600}
  .mobile-nav .nav-part{margin-top:12px}
  main{padding:28px 20px 80px}
  .topbar{padding:0 12px;gap:8px}
  .topbar .brand{font-size:14.5px}
  .topbar .search{width:min(35vw,160px);min-width:0;height:40px;padding:6px 10px}
  .back-to-top{min-height:40px;height:40px;padding:0 10px}
  .theme-toggle{min-width:40px;min-height:40px;height:40px;padding:0 10px}
  .reference-cards,.learning-grid{grid-template-columns:1fr}
}
@media (max-width:700px){
  .topbar{padding:0 10px;gap:6px}
  .topbar .brand{font-size:13.5px;margin-right:auto}
  .topbar .spacer{display:none}
  .topbar .search{width:min(34vw,138px);flex-shrink:0}
  .theme-toggle{width:40px;padding:0}
  .theme-toggle-label{display:none}
  .back-to-top{width:40px;min-width:40px;height:40px;padding:0}
  .back-to-top-text{display:none}
}
@media (max-width:420px){
  .topbar{padding:0 8px;gap:5px}
  .topbar .brand{font-size:12.5px;min-width:0;overflow:hidden;text-overflow:ellipsis;flex-shrink:1}
  .topbar .search{width:108px;padding:6px 8px}
}
@media (prefers-reduced-motion:reduce){
  html{scroll-behavior:auto}
}
@media print{
  .topbar,nav.toc,.back-to-top{display:none}
  .layout{display:block;max-width:none}
  main{padding:0}
  .chapter{page-break-after:always;border-bottom:0;margin:0;padding-bottom:0}
  figure img{border:0}
  a{color:var(--ink)}
}
</style>
</head>
<body>
<header class="topbar">
  <span class="brand">Bambook 员工使用手册</span>
  <span class="spacer"></span>
  <button type="button" class="back-to-top" id="back-to-top" data-back-to-top aria-label="返回顶部" title="返回顶部" hidden><span aria-hidden="true">↑</span><span class="back-to-top-text">顶部</span></button>
  <input class="search" id="q" type="search" aria-label="搜索手册" placeholder="搜索操作…" autocomplete="off">
  <button type="button" class="theme-toggle" id="theme-toggle" data-theme-toggle aria-label="切换浅色/深色主题" aria-pressed="false" title="切换浅色/深色主题"><span class="theme-icon-moon" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 20 20" fill="none"><path d="M16.5 11.7A6.8 6.8 0 0 1 8.3 3.5a6.8 6.8 0 1 0 8.2 8.2Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></span><span class="theme-icon-sun" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 20 20" fill="none"><circle cx="10" cy="10" r="3.6" stroke="currentColor" stroke-width="1.6"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span><span class="theme-toggle-label" data-theme-label>深色</span></button>
</header>
<details class="mobile-nav"><summary>查看目录</summary>${nav}</details>
<div class="layout">
  <nav class="toc">
    ${nav}
  </nav>
  <main id="content">
    ${start}
    ${standaloneLessonsHtml}
    ${sopSections}
    ${sections}
  </main>
</div>
<script>
${manualNavigationRuntime}
${lessonRuntime}
</script>
</body>
</html>`;

fs.mkdirSync(SITE, { recursive: true });
// Publish only referenced, validated images. Do not copy arbitrary local files beside captures.
for (const row of catalog.lessons) {
  const destination = path.join(SITE, 'assets/lessons', row.lesson.capture, row.contentSha256);
  fs.mkdirSync(destination, { recursive: true });
  for (const file of row.imageFiles) fs.copyFileSync(path.join(root, file), path.join(destination, path.basename(file)));
}
fs.writeFileSync(path.join(SITE, 'index.html'), html);
const git = (...args) => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const manifest = publicManualCatalog(catalog, { productVersion: version, commit: git('rev-parse', 'HEAD') || 'unknown', localChanges: git('status', '--porcelain', '--untracked-files=normal').split('\n').filter(Boolean).length, generatedAt: new Date().toISOString() });
fs.writeFileSync(path.join(SITE, 'manual-version.json'), JSON.stringify({ siteKind: 'bambook-employee-manual', ...manifest }, null, 2) + '\n');
// Explicitly withdraw the generator-owned old screenshot collections from employee delivery.
for(const old of ['production','finance'])fs.rmSync(path.join(SITE,'assets',old),{recursive:true,force:true});

const kb = (fs.statSync(path.join(SITE, 'index.html')).size / 1024).toFixed(0);
console.log(`✓ ${path.relative(root, path.join(SITE, 'index.html'))}（${kb} KB · ${catalog.totals.lessons} 课 / ${catalog.totals.steps} 步 / ${catalog.totals.images} 张图）`);
console.log(`  岗位 SOP：总览 1 页（按 ${lessons.length} 课汇总）· 文字 SOP ${textSops.length} 篇`);
console.log(`  业务参考章节 ${chapters.length} 篇（按 ${byPart.length} 个业务分组排列），旧模块登记缺口 ${missingModules.length} 项。`);
console.log(`  版本 v${version} · ${branch}@${head} · 生成于 ${generatedAt}`);
}

if (isCliEntry(import.meta.url)) {
  buildWiki();
}
