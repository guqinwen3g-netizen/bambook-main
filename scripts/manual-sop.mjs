/**
 * 员工手册里的 SOP 与「按岗位上手」呈现：
 * - 每课「本课 SOP」：只用课程 JSON 中已核验的岗位、开始条件、入口、步骤、结果、交接与出错说明，
 *   按统一栏目（办理岗位 / 开始条件 / 入口 / 操作步骤 / 完成标准 / 交给谁 / 出错与例外 / 业务要点）排列，不补写课程以外的规则；
 * - 「按岗位上手」：读取 wiki/roles/*.md 生成 6 大核心岗位实战主页，顶部融合上下游交接流程链、原地图示动画剧场与图文实操课画廊；
 * - 「岗位 SOP 总览」：按业务链与岗位汇总现有课程，方便员工按“我是谁、我接哪一棒”查找；
 * - 文字 SOP：`wiki/sop/*.md` 由软件实施 Agent 维护，这里只负责渲染和页内链接，不改写内容。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import { getRoleVisualData } from './manual-embeds.mjs';
import { renderLessonShowcase, renderLessonMediaCards } from './manual-lesson.mjs';

const DEFAULT_WIKI_DIR = fileURLToPath(new URL('../wiki', import.meta.url));
const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const slugify = value => String(value ?? '').toLowerCase().replace(/[^\w\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '');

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

/** 6 大真实核心岗位实战主页顺序与展示元信息。 */
export const ROLE_MANUALS = [
  { key: 'sales', label: '业务员', summary: '客户开发、核价接单、采购委外、产前样与开产跟进、按票交运及结算请款' },
  { key: 'sales_manager', label: '部门主管', summary: '团队报价/订单/采购/付款审批与当场手写签字、退回督办、客户交接与风险放行' },
  { key: 'qc', label: '专业 QC', summary: '开发返样评审、产前样评审、来料检验（四分制/抽检）、现场巡检与大货尾检' },
  { key: 'logistics', label: '后勤与船务单证', summary: '协同编排出运计划、接手本票与装箱订舱、原地签发 CI/PL、报关离港与 L/C 交单' },
  { key: 'finance', label: '财务与会计', summary: '客户定金与收款核销、CI/DVI 应收确认、结算复核登票打款、结汇退税与月末结账' },
  { key: 'admin', label: '总经理与管理员', summary: '公司抬头与印章、6 岗位多小组授权、高风险/坏账/反结账审批、离职交接与 AI 治理' },
];
export const ROLE_MANUAL_ORDER = ROLE_MANUALS.map(item => item.key);
export const roleManualId = roleKey => `role-${roleKey}`;

/** 课程 SOP 中归入统一栏目的标题；其余条目作为「业务要点」保留原文。 */
const ROLE_TITLES = ['办理岗位'];
const START_TITLES = ['开始条件', '前提'];
const DONE_TITLES = ['完成标准'];
const STANDARD_TITLES = new Set([...ROLE_TITLES, ...START_TITLES, ...DONE_TITLES]);

const texts = (sop, titles) => (sop || []).filter(row => titles.includes(row.title)).map(row => row.text);
const note = list => list.map(text => `<p class="sop-note">${esc(text)}</p>`).join('');

/** 岗位名去掉括号里的经办说明，用于按岗位归组：「业务员（采购经办）」归入「业务员」。 */
export const roleGroup = role => String(role || '').replace(/[（(].*?[）)]/g, '').trim() || '其他';
const ROLE_ORDER = ['业务员', '部门主管 / 总经理', 'QC', '后勤单证', '业务员 / 后勤单证', '财务', '总经理 / 公司管理员', '全部岗位'];

export function renderLessonSop(lesson) {
  const sop = lesson.sop || [];
  const extra = sop.filter(row => !STANDARD_TITLES.has(row.title));
  const done = texts(sop, DONE_TITLES);
  const failures = lesson.steps.map((step, i) => step.failure ? { ...step.failure, step: i + 1 } : null).filter(Boolean);
  const steps = lesson.steps.map((step, i) => `<tr><th scope="row">${i + 1}</th><td><b>${esc(step.title)}</b><br>${esc(step.do)}${step.fill ? `<br><span class="sop-fill-label">填写</span><span class="lesson-fill">${esc(step.fill)}</span>` : ''}</td><td>${esc(step.see)}</td></tr>`).join('');
  return `<div class="lesson-sop sop-card">
  <div class="sop-head"><h2 id="${esc(lesson.id)}-sop">本课 SOP</h2><button type="button" class="sop-print" data-print>打印本课 SOP</button></div>
  <dl class="sop-grid">
   <dt>办理岗位</dt><dd>${esc(lesson.role)}${note(texts(sop, ROLE_TITLES))}</dd>
   <dt>开始条件</dt><dd>${esc(lesson.prerequisite)}${note(texts(sop, START_TITLES).filter(text => text !== lesson.prerequisite))}</dd>
   <dt>入口</dt><dd>${esc(lesson.entry)}</dd>
   <dt>操作步骤</dt><dd><div class="table-wrap"><table class="sop-steps"><thead><tr><th scope="col">步骤</th><th scope="col">操作</th><th scope="col">应看到的结果</th></tr></thead><tbody>${steps}</tbody></table></div></dd>
   <dt>完成标准</dt><dd>${done.length ? done.map(esc).join('<br>') : esc(lesson.doneTitle)}<p class="sop-note">本课演示结果：${esc(lesson.result)}</p></dd>
   <dt>交给谁</dt><dd>${esc(lesson.handoff)}${lesson.nextLesson ? `<p class="sop-note">接下来：<a href="#${esc(lesson.nextLesson.id)}">${esc(lesson.nextLesson.title)}</a></p>` : ''}</dd>
   ${failures.length ? `<dt>出错与例外</dt><dd><ul class="sop-list">${failures.map(f => `<li><b>${esc(f.title)}</b>（第 ${f.step} 步）：${esc(f.text)}</li>`).join('')}</ul></dd>` : ''}
   ${extra.length ? `<dt>业务要点</dt><dd><ul class="sop-list">${extra.map(row => `<li><b>${esc(row.title)}</b>：${esc(row.text)}</li>`).join('')}</ul></dd>` : ''}
  </dl>
 </div>`;
}

/** 文字 SOP 的阅读顺序与 wiki/README.md 一致；新增文件排在后面按文件名排序。 */
const TEXT_SOP_ORDER = ['signatures-and-seals', 'mail-receiving', 'platform-ai', 'agent-tasks', 'agent-connections'];

/** 读取 wiki/sop/*.md：第一行一级标题作为章节名，其余为正文。 */
export function readTextSops(wikiDir) {
  const directory = path.join(wikiDir, 'sop');
  if (!fs.existsSync(directory)) return [];
  const rank = name => TEXT_SOP_ORDER.includes(name) ? TEXT_SOP_ORDER.indexOf(name) : TEXT_SOP_ORDER.length;
  return fs.readdirSync(directory, { withFileTypes: true }).filter(ent => {
    if (ent.isSymbolicLink()) throw new Error(`拒绝读取符号链接 SOP 文件：wiki/sop/${ent.name}`);
    return ent.isFile() && ent.name.endsWith('.md');
  }).map(ent => {
    const file = ent.name;
    const name = file.replace(/\.md$/, '');
    const raw = fs.readFileSync(path.join(directory, file), 'utf8').replace(/^\uFEFF/, '');
    const heading = raw.match(/^#\s+(.+)$/m);
    if (!heading) throw new Error(`wiki/sop/${file}：缺少一级标题`);
    return { name, file: `wiki/sop/${file}`, id: `sop-${name}`, title: heading[1].trim(), body: raw.replace(heading[0], '').trim() };
  }).sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

/** 读取 wiki/roles/*.md：按 6 大核心岗位顺序返回实战主页真源。 */
export function readRoleManuals(wikiDir = DEFAULT_WIKI_DIR) {
  const directory = path.join(wikiDir, 'roles');
  if (!fs.existsSync(directory)) return [];
  return ROLE_MANUALS.flatMap(meta => {
    const filePath = path.join(directory, `${meta.key}.md`);
    if (!fs.existsSync(filePath)) return [];
    if (fs.lstatSync(filePath).isSymbolicLink()) throw new Error(`拒绝读取符号链接岗位手册：wiki/roles/${meta.key}.md`);
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const heading = raw.match(/^#\s+(.+)$/m);
    if (!heading) throw new Error(`wiki/roles/${meta.key}.md：缺少一级标题`);
    return [{
      ...meta,
      file: `wiki/roles/${meta.key}.md`,
      id: roleManualId(meta.key),
      title: heading[1].trim(),
      body: raw.replace(heading[0], '').trim(),
    }];
  });
}

/** 渲染岗位 Markdown 正文：使用与正文章节同源的 CJK 粗体预处理，为 h2/h3 添加唯一前缀 ID、包裹宽表并转写 SOP 站内链接。 */
export function renderRoleMarkdown(markdown, idPrefix, textSops = []) {
  const rendered = marked.parse(preprocessWikiMarkdown(markdown), { gfm: true, breaks: false });
  const html = String(rendered)
    .replace(/<h([23])>(.*?)<\/h\1>/g, (_m, level, inner) => {
      const id = `${idPrefix}-${slugify(inner.replace(/<[^>]+>/g, ''))}`;
      return `<h${level} id="${esc(id)}">${inner}<a class="anchor" href="#${esc(id)}" aria-label="本节链接">#</a></h${level}>`;
    })
    .replace(/<table>/g, '<div class="table-wrap"><table>')
    .replace(/<\/table>/g, '</table></div>');
  return linkTextSops(html, textSops);
}

/** 岗位一键切换栏：在每个岗位实战主页顶部展示，支持在 6 大岗位与岗位总览间自由切换。 */
export function renderRoleSwitcher(activeKey = '', roles = ROLE_MANUALS) {
  return `<nav class="role-switcher" aria-label="切换岗位手册"><span class="role-switcher-label">切换岗位：</span>${roles.map(role => {
    const isCurrent = role.key === activeKey;
    return `<a class="role-pill${isCurrent ? ' active' : ''}" href="#${esc(roleManualId(role.key))}" data-role-switch="${esc(role.key)}"${isCurrent ? ' aria-current="page"' : ''}>${esc(role.label)}</a>`;
  }).join('')}<a class="role-pill role-pill-all" href="#sop-overview">岗位 SOP 总览</a></nav>`;
}

/** 渲染岗位的「上下游交接流程链」三栏可视化拓扑（窄屏默认收起为简洁摘要条，可一键展开）。 */
export function renderRoleHandoffFlow(flow, availableRoleKeys = new Set(), roleKey = '') {
  if (!flow) return '';
  const nodeChip = item => item.roleKey && availableRoleKeys.has(item.roleKey)
    ? `<a class="role-flow-chip" href="#${esc(roleManualId(item.roleKey))}">${esc(item.role)}</a>`
    : `<span class="role-flow-chip role-flow-chip-static">${esc(item.role)}</span>`;
  const sideList = items => `<ul class="role-flow-list">${(items || []).map(item => `<li>${nodeChip(item)}<span class="role-flow-note">${esc(item.note)}</span></li>`).join('')}</ul>`;
  const actions = (flow.current?.actions || []).map((act, idx) => `<li><span class="role-flow-step-n">${idx + 1}</span><span>${esc(act)}</span></li>`).join('');
  const upCount = (flow.upstream || []).length;
  const actCount = (flow.current?.actions || []).length;
  const downCount = (flow.downstream || []).length;
  const summaryText = `上游 ${upCount} 岗 → 本岗 ${actCount} 项 → 下游 ${downCount} 岗`;
  const flowId = roleKey ? `role-flow-${slugify(roleKey)}` : '';
  const controlsAttr = flowId ? ` aria-controls="${esc(flowId)}"` : '';
  const idAttr = flowId ? ` id="${esc(flowId)}"` : '';
  return `<div class="role-flow-wrap" data-role-flow-wrap>
   <button type="button" class="role-flow-toggle" data-role-flow-toggle aria-expanded="false"${controlsAttr}>
    <span class="role-flow-toggle-main">
     <span class="role-flow-toggle-kicker">上下游交接</span>
     <span class="role-flow-toggle-summary">${esc(summaryText)}</span>
    </span>
    <span class="role-flow-toggle-action" data-role-flow-action>展开 ▾</span>
   </button>
   <div${idAttr} class="role-flow" data-role-flow aria-label="上下游交接流程链">
    <div class="role-flow-col role-flow-up">
     <span class="role-flow-kicker">上游交给我</span>
     ${sideList(flow.upstream)}
    </div>
    <div class="role-flow-arrow" aria-hidden="true">→</div>
    <div class="role-flow-col role-flow-core">
     <span class="role-flow-kicker">本岗位核心闭环</span>
     <strong class="role-flow-headline">${esc(flow.current?.headline || flow.current?.role || '')}</strong>
     <ol class="role-flow-actions">${actions}</ol>
    </div>
    <div class="role-flow-arrow" aria-hidden="true">→</div>
    <div class="role-flow-col role-flow-down">
     <span class="role-flow-kicker">交付给下游</span>
     ${sideList(flow.downstream)}
    </div>
   </div>
  </div>`;
}

/** 渲染全部岗位实战主页独立章节（支持传入 catalogLessons 启用原地动画剧场与图文实操课画廊）。 */
export function renderRoleManuals(roleManuals, options = {}) {
  if (!roleManuals.length) return '';
  const catalogLessons = Array.isArray(options.catalogLessons) ? options.catalogLessons : [];
  const textSops = Array.isArray(options.textSops) ? options.textSops : readTextSops(options.wikiDir || DEFAULT_WIKI_DIR);
  const availableKeys = new Set(roleManuals.map(role => role.key));
  return roleManuals.map(role => {
    const { flow, showcaseLessons, galleryLessons } = getRoleVisualData(role.key, catalogLessons);
    const flowHtml = renderRoleHandoffFlow(flow, availableKeys, role.key);
    const showcaseHtml = showcaseLessons.length
      ? renderLessonShowcase(showcaseLessons, {
          title: `${role.label}核心界面图示动画 · 文字 + 画面`,
          kicker: '本岗位互动剧场',
          variant: 'role',
          showcaseId: role.id,
        })
      : '';
    const handoffHint = galleryLessons.length > 0 && galleryLessons.length < 4 && flow
      ? `<p class="role-gallery-hint">本岗位当前专属实操课共 ${galleryLessons.length} 节（严守岗位真实权限边界，不含超权动作）；上下游发起或接收演示请点击上方交接链中对应岗位查看。</p>`
      : '';
    const galleryHtml = galleryLessons.length
      ? `<div class="role-gallery" data-role-gallery>
   <div class="role-gallery-head">
    <strong class="role-gallery-title">本岗位动画实操课画廊</strong>
    <span class="role-gallery-count">共 ${galleryLessons.length} 节本岗有权实操课</span>
   </div>
   ${handoffHint}
   ${renderLessonMediaCards(galleryLessons, { badgeText: '▶ 图示动画', headingTag: 'h3' })}
  </div>`
      : '';
    const lessonAttr = galleryLessons.length ? ` data-role-lessons="${galleryLessons.length}"` : '';
    return `<section id="${esc(role.id)}" class="chapter role-manual" data-role="${esc(role.key)}" data-role-label="${esc(role.label)}" data-role-summary="${esc(role.summary)}"${lessonAttr}>
  <p class="sop-kicker">按岗位上手 · 实战主页</p>
  <div class="chapter-head"><h1>${esc(role.title)}</h1><button type="button" class="sop-print" data-print>打印本岗位清单</button></div>
  ${renderRoleSwitcher(role.key, roleManuals)}
  ${flowHtml}
  ${showcaseHtml}
  ${galleryHtml}
  <div class="role-body">${renderRoleMarkdown(role.body, role.id, textSops)}</div>
  <div class="role-footer"><a href="#start">返回学习首页</a><a href="#sop-overview">查看全部岗位 SOP 总览</a></div>
</section>`;
  }).join('\n');
}

/** 文字 SOP 之间的相对链接改为页内跳转；指向手册以外的 Markdown 链接保留文字、去掉无效地址。 */
export function linkTextSops(html, sops) {
  const ids = new Map(sops.map(sop => [sop.name, sop.id]));
  return html.replace(/<a href="([^"]+)"/g, (match, href) => {
    const local = href.match(/^(?:\.\.?\/)?(?:sop\/)?([\w-]+)\.md(?:#(.*))?$/);
    if (local && ids.has(local[1])) return `<a href="#${esc(ids.get(local[1]) + (local[2] ? '-' + local[2] : ''))}"`;
    if (/^(?:https?:|#|mailto:)/.test(href)) return match;
    return '<a';
  });
}

const lessonLink = lesson => `<a href="#${esc(lesson.id)}">${esc(lesson.title)}</a>`;

/** 岗位 SOP 总览与 6 大核心岗位实战主页：按岗位一键进入，或按业务链看先后与交接。 */
export function renderSopOverview(lessons, trackOf, textSops, options = {}) {
  const roleManuals = options.roleManuals ?? readRoleManuals(options.wikiDir || DEFAULT_WIKI_DIR);
  const catalogLessons = Array.isArray(options.catalogLessons) ? options.catalogLessons : [];
  const tracks = [...new Set(lessons.map(trackOf))];
  const groups = [...new Set(lessons.map(lesson => roleGroup(lesson.role)))]
    .sort((a, b) => (ROLE_ORDER.includes(a) ? ROLE_ORDER.indexOf(a) : ROLE_ORDER.length) - (ROLE_ORDER.includes(b) ? ROLE_ORDER.indexOf(b) : ROLE_ORDER.length) || a.localeCompare(b));
  const roleEntryCards = roleManuals.length ? `<h2 id="sop-role-manuals">按岗位上手（6 大核心岗位实战主页）</h2><div class="role-cards">${roleManuals.map(role => {
    const count = catalogLessons.length ? getRoleVisualData(role.key, catalogLessons).galleryLessons.length : 0;
    return `<a class="role-card" href="#${esc(role.id)}" data-role-card="${esc(role.key)}"><span>岗位实战主页${count ? ` · ${count} 节动画课` : ''}</span><strong>${esc(role.label)}</strong><small>${esc(role.summary)}</small></a>`;
  }).join('')}</div>` : '';
  const flow = tracks.map(track => {
    const rows = lessons.filter(lesson => trackOf(lesson) === track);
    return `<h3 id="sop-flow-${esc(track)}">${esc(track)}</h3><div class="table-wrap"><table class="sop-table"><thead><tr><th scope="col">顺序</th><th scope="col">任务</th><th scope="col">谁来做</th><th scope="col">开始前</th><th scope="col">完成后交给</th></tr></thead><tbody>${rows.map((lesson, i) => `<tr><td>${i + 1}</td><td>${lessonLink(lesson)}</td><td>${esc(lesson.role)}</td><td>${esc(lesson.prerequisite)}</td><td>${esc(lesson.handoff)}</td></tr>`).join('')}</tbody></table></div>`;
  }).join('');
  const byRole = groups.map(group => {
    const rows = lessons.filter(lesson => roleGroup(lesson.role) === group);
    return `<h3 id="sop-role-${esc(group)}">${esc(group)}<span class="sop-count">${rows.length} 项</span></h3><div class="table-wrap"><table class="sop-table"><thead><tr><th scope="col">任务</th><th scope="col">业务链</th><th scope="col">入口</th><th scope="col">完成后交给</th></tr></thead><tbody>${rows.map(lesson => `<tr><td>${lessonLink(lesson)}</td><td>${esc(trackOf(lesson))}</td><td>${esc(lesson.entry)}</td><td>${esc(lesson.handoff)}</td></tr>`).join('')}</tbody></table></div>`;
  }).join('');
  const common = textSops.length ? `<h2 id="sop-common">通用工作</h2><ul class="sop-list">${textSops.map(sop => `<li><a href="#${esc(sop.id)}">${esc(sop.title)}</a></li>`).join('')}</ul>` : '';
  const overview = `<section id="sop-overview" class="chapter sop-overview">
 <p class="lesson-kicker">岗位 SOP</p>
 <h1>岗位 SOP 总览</h1>
 ${roleEntryCards}
 <div class="sop-jump"><span>按课程岗位：</span>${groups.map(group => `<a href="#sop-role-${esc(group)}">${esc(group)}</a>`).join('')}<span>按业务链：</span>${tracks.map(track => `<a href="#sop-flow-${esc(track)}">${esc(track)}</a>`).join('')}</div>
 <h2 id="sop-by-flow">按业务链：先后顺序与交接</h2>${flow}
 <h2 id="sop-by-role">按岗位：我负责的事项</h2>${byRole}
 ${common}
 <p class="lesson-review-note">大货 QC、装箱出运、交单收汇与结汇退税请配合对应业务参考章节办理。</p>
</section>`;
  const roleSections = renderRoleManuals(roleManuals, { catalogLessons, textSops });
  return roleSections ? `${overview}\n${roleSections}` : overview;
}

export const sopStyles = `
.sop-card{margin-top:32px;padding:22px 24px;background:var(--bg-2);border-radius:14px}
.sop-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}.sop-head h2{margin:0;padding:0;font-size:18px}
.sop-print{font:inherit;font-size:13px;border:1px solid var(--line);border-radius:8px;padding:6px 12px;cursor:pointer;background:var(--bg-2);color:var(--ink-2);flex-shrink:0;white-space:nowrap;transition:border-color .15s,color .15s,background .15s}
.sop-print:hover{border-color:var(--accent);color:var(--ink)}
.sop-card .sop-print{background:var(--surface,var(--bg));border:1px solid var(--line);color:var(--ink)}
.sop-grid{display:grid;grid-template-columns:96px minmax(0,1fr);gap:12px 20px;margin:0;font-size:14.5px}
.sop-grid>dt{color:var(--ink-3);font-size:13px;padding-top:2px}.sop-grid>dd{margin:0;min-width:0}
.sop-grid .table-wrap{margin:0}
.sop-note{margin:4px 0 0;color:var(--ink-2);font-size:13.5px}
.sop-steps th[scope=row]{width:52px;text-align:center;background:var(--bg-2);color:var(--ink-3);font-weight:500}
.sop-steps td{font-size:13.5px;line-height:1.7}.sop-steps td b{font-weight:500}
.sop-fill-label{font-size:12px;color:var(--ink-3);margin-right:6px}
.sop-list{margin:0;padding-left:18px}.sop-list li{margin:4px 0}
.sop-table td:first-child{white-space:nowrap}
.sop-count{font-size:12px;font-weight:400;color:var(--ink-3);margin-left:10px}
.sop-jump{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;margin:18px 0 8px;font-size:13.5px}.sop-jump span{color:var(--ink-3)}.sop-jump span+a{margin-left:0}.sop-jump a{padding:4px 10px;border-radius:999px;background:var(--bg-2)}
.chapter h2[id],.chapter h3[id]{scroll-margin-top:80px}
.sop-text .sop-kicker,.role-manual .sop-kicker{font-size:13px;letter-spacing:.06em;color:var(--accent);margin:0}
.role-switcher{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:14px 0 20px;padding:12px 14px;background:var(--bg-2);border-radius:12px}
.role-switcher-label{font-size:12.5px;color:var(--ink-3);margin-right:2px}
.role-pill{display:inline-flex;align-items:center;padding:5px 12px;border-radius:999px;font-size:13px;color:var(--ink-2);background:var(--bg);border:1px solid var(--line);transition:background .15s,color .15s,border-color .15s}
.role-pill:hover{border-color:var(--accent);color:var(--ink)}
.role-pill.active{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
.role-pill-all{margin-left:auto;background:transparent}
.role-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:12px 0 24px}
.role-card{display:flex;flex-direction:column;gap:6px;padding:16px 18px;border-radius:12px;background:var(--bg-2);border:1px solid var(--line);color:var(--ink);transition:border-color .15s}
.role-card:hover{border-color:var(--accent)}
.role-card span{font-size:11.5px;color:var(--accent)}
.role-card strong{font-size:15.5px;font-weight:600}
.role-card small{font-size:12.5px;color:var(--ink-2);line-height:1.6}
.role-card-count{font-style:normal;font-size:11.5px;color:#34768D;margin-top:2px}
.role-flow{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1.15fr) auto minmax(0,1fr);align-items:stretch;gap:10px;margin:16px 0 22px}
.role-flow-col{padding:14px 15px;border-radius:14px;background:var(--bg-2);border:1px solid var(--line);display:flex;flex-direction:column;gap:9px;min-width:0}
.role-flow-core{background:linear-gradient(180deg,#eaf3f6 0%,#e2eef3 100%);border-color:#c6dce4}
.role-flow-kicker{font-size:11.5px;font-weight:600;letter-spacing:.05em;color:var(--accent)}
.role-flow-core .role-flow-kicker{color:#275768}
.role-flow-headline{font-size:14.5px;font-weight:600;color:var(--ink);line-height:1.4}
.role-flow-list,.role-flow-actions{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:7px}
.role-flow-list li{display:flex;flex-direction:column;gap:3px;font-size:12.5px;line-height:1.45;margin:0;padding:0}
.role-flow-chip{display:inline-flex;align-self:flex-start;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;background:#fff;border:1px solid #d4e0e6;color:#2e5a6d}
.role-flow-chip:hover{border-color:#34768D;background:#f0f7fa}
.role-flow-note{color:var(--ink-2)}
.role-flow-actions li{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ink);background:rgba(255,255,255,.78);padding:6px 9px;border-radius:9px;margin:0}
.role-flow-step-n{display:inline-grid;place-items:center;width:19px;height:19px;border-radius:50%;background:#34768D;color:#fff;font-size:11px;flex-shrink:0}
.role-flow-arrow{display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:600;color:#4C6E80}
.role-gallery{margin:20px 0 28px}
.role-gallery-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 12px}
.role-gallery-title{font-size:16px;font-weight:600;color:var(--ink)}
.role-gallery-count{font-size:12px;color:var(--ink-3)}
.role-gallery-hint{margin:0 0 12px;font-size:13px;color:var(--ink-2);line-height:1.55}
.role-body blockquote{margin:14px 0 18px}
.role-footer{display:flex;flex-wrap:wrap;gap:14px;margin-top:28px;padding-top:16px;border-top:1px solid var(--line);font-size:13.5px}
.start-roles{margin:24px 0 12px}.start-roles h2{font-size:18px;margin:0 0 12px}
.role-pill:focus-visible,.role-card:focus-visible,.role-flow-chip:focus-visible,.sop-print:focus-visible,.sop-jump a:focus-visible{outline:3px solid #2f9bd0;outline-offset:2px}
:root[data-theme=dark] .sop-card .sop-print{background:var(--surface,#232c33);border-color:#3a4650;color:var(--ink)}
:root[data-theme=dark] .role-pill.active{background:#3a5d73;border-color:#3a5d73;color:#f3f7fa}
:root[data-theme=dark] .role-card-count{color:#9dbccd}
:root[data-theme=dark] .role-flow-core{background:linear-gradient(180deg,#1d2d36 0%,#192730 100%);border-color:#2e4857}
:root[data-theme=dark] .role-flow-core .role-flow-kicker{color:#9ed0e0}
:root[data-theme=dark] .role-flow-chip{background:#182128;border-color:#30424e;color:#b2d7e5}
:root[data-theme=dark] .role-flow-chip:hover{border-color:#5aa3bd;background:#20303a}
:root[data-theme=dark] .role-flow-actions li{background:rgba(255,255,255,.06);color:var(--ink)}
:root[data-theme=dark] .role-flow-step-n{background:#3b7b92;color:#fff}
:root[data-theme=dark] .role-flow-arrow{color:#6d97aa}
@media(max-width:960px){.role-flow{grid-template-columns:1fr}.role-flow-arrow{transform:rotate(90deg);padding:2px 0}}
.role-flow-wrap{margin:16px 0 22px}
.role-flow-wrap .role-flow{margin:0}
.role-flow-toggle{display:none;align-items:center;justify-content:space-between;gap:10px;width:100%;min-height:44px;padding:10px 12px;border-radius:12px;border:1px solid var(--line);background:var(--bg-2);color:var(--ink);font:inherit;text-align:left;cursor:pointer;transition:border-color .15s,background .15s}
.role-flow-toggle:hover{border-color:var(--accent)}
.role-flow-toggle:focus-visible{outline:3px solid #2f9bd0;outline-offset:2px}
.role-flow-toggle-main{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;min-width:0}
.role-flow-toggle-kicker{font-size:11.5px;font-weight:600;color:var(--accent);white-space:nowrap}
.role-flow-toggle-summary{font-size:13px;font-weight:500;color:var(--ink);line-height:1.35}
.role-flow-toggle-action{flex-shrink:0;font-size:12px;font-weight:600;color:var(--accent);background:var(--bg);border:1px solid var(--line);padding:3px 9px;border-radius:999px;white-space:nowrap}
:root[data-theme=dark] .role-flow-toggle{background:#1a242b;border-color:#2b3a44;color:var(--ink)}
:root[data-theme=dark] .role-flow-toggle-action{background:#22303a;border-color:#344a58;color:#cfe1ec}
@media(max-width:700px){.sop-card{padding:18px 16px;margin-left:-4px;margin-right:-4px}.sop-grid{grid-template-columns:1fr;gap:2px}.sop-grid>dd{margin-bottom:12px}.role-cards{grid-template-columns:1fr}.role-switcher{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;padding:10px 12px;gap:6px;margin:10px 0 14px}.role-switcher-label,.role-pill{flex:0 0 auto;white-space:nowrap}.role-pill-all{margin-left:0}.role-flow-wrap{margin:10px 0 14px}.role-flow-toggle{display:flex}.role-flow-wrap:not([data-expanded="true"]) .role-flow{display:none}.role-flow-wrap[data-expanded="true"] .role-flow{display:grid;margin:10px 0 6px}}
@media screen and (max-width:700px){.sop-table{min-width:760px}.sop-steps{min-width:600px}}
@media print{body[data-print-sop] .chapter:not([data-print-selected]){display:none!important}.mobile-nav,.lesson-rail,.lesson-work,.lesson-footer,.lesson-done,.sop-print,.lesson-review-note,.role-switcher,.role-footer,.role-gallery,.role-flow-toggle{display:none!important}.role-flow-wrap .role-flow{display:grid!important}.sop-card{padding:0}.table-wrap{overflow:visible}}
`;
