import fs from 'node:fs';
import path from 'node:path';
import { renderLessonSop } from './manual-sop.mjs';

const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
let showcaseSeq = 0;

const lessonAssetUrl = (captureId, image, assetVersion = '') =>
  `assets/lessons/${captureId}/${assetVersion ? `${encodeURIComponent(assetVersion)}/` : ''}${image}`;

const buildFrames = (lesson, capture, assetVersion = '') => {
  const { width: W, height: H } = capture.viewport;
  return capture.frames.map((f, i) => ({
    src: lessonAssetUrl(lesson.capture, f.image, assetVersion),
    x: f.target.x / W,
    y: f.target.y / H,
    w: f.target.width / W,
    h: f.target.height / H,
    kind: lesson.steps[i].kind || 'click',
    value: f.value || '',
    tip: lesson.steps[i].tip || lesson.steps[i].do,
  }));
};

const normalizeLessonRows = (lessonRows, fallbackVersion = '') => {
  if (!Array.isArray(lessonRows)) return [];
  const seen = new Set();
  const out = [];
  for (const row of lessonRows) {
    const lesson = row?.lesson;
    const capture = row?.capture;
    if (!lesson || !capture || !Array.isArray(lesson.steps) || !Array.isArray(capture.frames)) continue;
    if (seen.has(lesson.id)) continue;
    seen.add(lesson.id);
    out.push({
      id: row.id || lesson.id,
      lesson,
      capture,
      version: row.contentSha256 ?? row.assetVersion ?? fallbackVersion,
    });
  }
  return out;
};

/** 读取 scripts/manual-capture.mjs 采集的真实界面帧；步骤数必须与课程一致。 */
export function loadCapture(wikiDir, lesson) {
  const lessonsBase = path.resolve(wikiDir, 'assets/lessons');
  const captureName = String(lesson.capture ?? '');
  if (!captureName || path.isAbsolute(captureName) || captureName.split(/[\\/]/).some(seg => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`${lesson.title}：非法采集目录名 ${captureName}`);
  }
  const file = path.resolve(lessonsBase, captureName, 'capture.json');
  const relToBase = path.relative(lessonsBase, file);
  if (!relToBase || relToBase.startsWith('..') || path.isAbsolute(relToBase)) {
    throw new Error(`${lesson.title}：采集路径越界 ${captureName}`);
  }
  if (!fs.existsSync(file)) throw new Error(`${lesson.title}：缺少界面采集 ${path.relative(wikiDir, file)}（先运行 node scripts/manual-capture.mjs ${lesson.capture}）`);
  const capture = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (capture.frames.length !== lesson.steps.length) throw new Error(`${lesson.title}：采集 ${capture.frames.length} 帧，课程写了 ${lesson.steps.length} 步`);
  return capture;
}

/**
 * 引导式演示：每步一张真实界面截图，镜头推近到要操作的控件，压暗其余区域，
 * 光标移入并点击 / 输入，旁边气泡说明。读者可连续播放、暂停、重播本步，或自己点亮起的位置练习。
 */
export function renderLesson(lesson, capture, { assetVersion = '' } = {}) {
  const n = lesson.steps.length;
  const { width: W, height: H } = capture.viewport;
  const frames = buildFrames(lesson, capture, assetVersion);
  const resultSrc = lessonAssetUrl(lesson.capture, capture.result, assetVersion);
  const stepPanel = (s, i) => `<div class="lesson-panel" data-step-panel="${i}"${i ? ' hidden' : ''}>
   <p class="lesson-panel-count">第 ${i + 1} 步 / 共 ${n} 步</p>
   <h2 tabindex="-1">${esc(s.title)}</h2>
   <dl class="lesson-facts">
    <dt>操作</dt><dd>${esc(s.do)}</dd>
    ${s.fill ? `<dt>填写</dt><dd><span class="lesson-fill">${esc(s.fill)}</span></dd>` : ''}
    <dt>完成后</dt><dd>${esc(s.see)}</dd>
    ${s.quiz ? `<dt>想一想</dt><dd><p class="lesson-quiz-q">${esc(s.quiz.question)}</p><div class="lesson-choice" role="group" aria-label="${esc(s.quiz.question)}">${s.quiz.options.map((o, k) => `<button type="button" data-choice="${k}"${o.correct ? ' data-correct' : ''} data-reply="${esc(o.reply)}">${esc(o.label)}</button>`).join('')}</div><p class="lesson-reply" data-choice-reply aria-live="polite" hidden></p></dd>` : ''}
   </dl>
   ${s.failure ? `<details class="lesson-trouble"><summary>${esc(s.failure.title)}</summary><p>${esc(s.failure.text)}</p></details>` : ''}
  </div>`;
  return `<section id="${esc(lesson.id)}" class="chapter lesson" tabindex="-1" data-lesson data-frames="${esc(JSON.stringify(frames))}" data-result="${esc(resultSrc)}" data-aspect="${H / W}">
 <p class="lesson-kicker">${esc(lesson.role)} · 分步教学</p>
 <h1>${esc(lesson.title)}</h1>
 <div class="lesson-meta">
  <span><small>谁来做</small>${esc(lesson.role)}</span><span><small>接手</small>${esc(lesson.handoff)}</span>
  <span><small>开始前</small>${esc(lesson.prerequisite)}</span><span><small>入口</small>${esc(lesson.entry)}</span>
 </div>
 <ol class="lesson-rail" style="--rail-n:${n}" aria-label="学习步骤">${lesson.steps.map((s, i) => `<li><button type="button" data-step="${i}" aria-label="${esc(`第${i + 1}步：${s.title}`)}"${i ? '' : ' aria-current="step"'}><span class="rail-n">${i + 1}</span><span class="rail-t">${esc(s.title)}</span></button></li>`).join('')}</ol>
 <div class="lesson-work">
  <div class="lesson-side">${lesson.steps.map(stepPanel).join('')}</div>
  <div class="lesson-stage" data-stage tabindex="-1">
   <div class="lesson-bar">
    <p class="lesson-player-state" data-player-state aria-live="polite">直接点亮起的位置，一步步跟着操作</p>
    <div class="lesson-bar-tools" role="group" aria-label="视图与倍速">
     <button type="button" class="lesson-tool-btn lesson-speed" data-speed data-rate="1" aria-label="播放倍速 1x，点击切换" title="当前 1x 倍速，点击切换">1x</button>
     <button type="button" class="lesson-tool-btn lesson-zoom" data-lightbox-open aria-label="放大查看原图" title="放大查看原图"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="lesson-tool-text">放大</span></button>
    </div>
   </div>
   <div class="lesson-media-error" data-media-error role="alert" hidden><p>画面未能加载，请重新加载课程。</p><button type="button" data-media-reload>重新加载课程</button></div>
   <div class="shot" data-shot>
    <div class="shot-camera" data-camera>
     <img class="shot-img" data-img alt="" decoding="async">
     <img class="shot-img shot-next" data-img-next alt="" decoding="async" hidden>
     <div class="shot-spot" data-spot></div>
     <div class="shot-value" data-value hidden></div>
     <button type="button" class="shot-hotspot" data-hotspot></button>
     <div class="shot-cursor" data-cursor hidden></div>
    </div>
    <p class="shot-tip" data-tip hidden></p>
    <p class="shot-hint" data-hint aria-live="polite" hidden></p>
    <span class="shot-label">本地演示数据</span>
   </div>
  </div>
 </div>
 <div class="lesson-footer"><button type="button" data-lesson-prev disabled>上一步</button><div class="lesson-player" role="group" aria-label="演示控制"><button type="button" class="lesson-play" data-play aria-label="播放演示"><span class="lesson-play-icon" aria-hidden="true">▶</span><span class="lesson-btn-text"> 播放演示</span></button><button type="button" class="lesson-ghost" data-replay aria-label="重播本步">↻<span class="lesson-btn-text"> 重播本步</span></button><span data-step-status>第 1 步 / 共 ${n} 步</span></div><button type="button" data-lesson-next>下一步</button></div>
 <div class="lesson-done" data-lesson-done hidden>
  <h2 tabindex="-1">${esc(lesson.doneTitle)}</h2><p>${esc(lesson.result)}</p>
  <p class="lesson-progress-note" data-progress-note hidden>已学 ✓ · 已记录学习进度</p>
  <ol class="lesson-chain">${lesson.chain.map((c, i) => `<li${i === (lesson.chainAt || 0) ? ' class="me"' : ''}>${esc(c)}</li>`).join('')}</ol>
  ${lesson.nextLesson ? `<a class="lesson-next-link" href="#${esc(lesson.nextLesson.id)}">下一课：${esc(lesson.nextLesson.title)} →</a>` : ''}
  <button type="button" data-lesson-restart>重新学习</button>
 </div>
 ${renderLessonSop(lesson)}
 <p class="lesson-review-note">画面为 Bambook 实际界面，使用本地演示公司数据录制，不涉及真实客户或资金。</p>
</section>`;
}

/**
 * 嵌入式「图示动画剧场」：用于岗位实战主页、业务参考章节与文字 SOP 页内原地播放真实界面动画。
 * - 支持多课切换标签（≥2 节课时一键切课，自动暂停旧课、激活新课）；
 * - 左文右画双栏，完全复用镜头推近、暗色聚光、光标点击波纹、逐字演示填写与热点跟练；
 * - 隐藏章节内绝不提前下载截图或运行动画，并避开独立课 data-lesson data-frames 计数契约。
 */
export function renderLessonShowcase(lessonRows, {
  title = '配套界面图示动画 · 文字 + 画面',
  kicker = '互动图示动画',
  variant = 'chapter',
  assetVersion = '',
  showcaseId = '',
  inlineFrames = true,
} = {}) {
  const rows = normalizeLessonRows(lessonRows, assetVersion);
  if (!rows.length) return '';
  const scId = showcaseId ? `${showcaseId}-sc` : `sc-${++showcaseSeq}`;
  const hasTabs = rows.length >= 2;
  const tabs = hasTabs
    ? `<div class="showcase-tabs" role="tablist" aria-label="切换配套图示动画">${rows.map(({ lesson }, idx) => `<button type="button" id="${esc(`${scId}-tab-${idx}`)}" class="showcase-tab" role="tab" data-showcase-tab="${idx}" aria-selected="${idx === 0 ? 'true' : 'false'}" aria-controls="${esc(`${scId}-pane-${idx}`)}" tabindex="${idx === 0 ? '0' : '-1'}"><span class="showcase-tab-n">${idx + 1}</span><span class="showcase-tab-t">${esc(lesson.title)}</span><span class="showcase-tab-steps">${lesson.steps.length} 步</span></button>`).join('')}</div>`
    : '';
  const panes = rows.map(({ lesson, capture, version }, idx) => {
    const n = lesson.steps.length;
    const { width: W, height: H } = capture.viewport;
    const frames = buildFrames(lesson, capture, version);
    const resultSrc = lessonAssetUrl(lesson.capture, capture.result, version);
    const stepPanels = lesson.steps.map((s, i) => `<div class="showcase-panel" data-step-panel="${i}"${i ? ' hidden' : ''}>
     <p class="lesson-panel-count">第 ${i + 1} 步 / 共 ${n} 步</p>
     <div class="showcase-step-title" data-panel-title tabindex="-1">${esc(s.title)}</div>
     <dl class="lesson-facts showcase-facts">
      <dt>操作</dt><dd>${esc(s.do)}</dd>
      ${s.fill ? `<dt>填写</dt><dd><span class="lesson-fill">${esc(s.fill)}</span></dd>` : ''}
      <dt>完成后</dt><dd>${esc(s.see)}</dd>
     </dl>
    </div>`).join('');
    const stepList = lesson.steps.map((s, i) => `<li><button type="button" data-step="${i}" aria-label="${esc(`第${i + 1}步：${s.title}`)}"${i ? '' : ' aria-current="step"'}><span class="rail-n">${i + 1}</span><span class="showcase-rail-t">${esc(s.title)}</span></button></li>`).join('');
    const panelAttrs = hasTabs ? ` id="${esc(`${scId}-pane-${idx}`)}" role="tabpanel" aria-labelledby="${esc(`${scId}-tab-${idx}`)}"` : ` id="${esc(`${scId}-pane-${idx}`)}"`;
    const framesAttr = inlineFrames ? ` data-frames="${esc(JSON.stringify(frames))}"` : '';
    return `<div class="showcase-pane"${panelAttrs} data-showcase-pane="${idx}" data-lesson-id="${esc(lesson.id)}"${framesAttr} data-result="${esc(resultSrc)}" data-aspect="${H / W}"${idx ? ' hidden' : ''}>
   <div class="showcase-work">
    <div class="showcase-side">
     <div class="showcase-meta">
      <span class="showcase-role">${esc(lesson.role)}</span>
      <span class="showcase-entry">${esc(lesson.entry)}</span>
     </div>
     <div class="showcase-panels">${stepPanels}</div>
     <div class="showcase-done" data-lesson-done hidden>
      <strong data-done-title tabindex="-1">${esc(lesson.doneTitle)}</strong>
      <p>${esc(lesson.result)}</p>
      <p class="showcase-progress-note" data-progress-note hidden>已学 ✓ · 已记录学习进度</p>
      <button type="button" class="showcase-restart" data-lesson-restart>重新播放</button>
     </div>
     <ol class="showcase-rail" aria-label="步骤列表">${stepList}</ol>
    </div>
    <div class="showcase-stage" data-stage tabindex="-1">
     <div class="lesson-bar showcase-bar">
      <p class="lesson-player-state" data-player-state aria-live="polite">直接点亮起的位置，一步步跟着操作</p>
      <div class="lesson-bar-tools" role="group" aria-label="视图工具">
       <button type="button" class="lesson-tool-btn lesson-zoom" data-lightbox-open aria-label="放大查看原图" title="放大查看原图"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="lesson-tool-text">放大</span></button>
      </div>
     </div>
     <div class="lesson-media-error" data-media-error role="alert" hidden><p>画面未能加载，请重新加载课程。</p><button type="button" data-media-reload>重新加载课程</button></div>
     <div class="shot" data-shot>
      <div class="shot-camera" data-camera>
       <img class="shot-img" data-img alt="" decoding="async">
       <img class="shot-img shot-next" data-img-next alt="" decoding="async" hidden>
       <div class="shot-spot" data-spot></div>
       <div class="shot-value" data-value hidden></div>
       <button type="button" class="shot-hotspot" data-hotspot></button>
       <div class="shot-cursor" data-cursor hidden></div>
      </div>
      <p class="shot-tip" data-tip hidden></p>
      <p class="shot-hint" data-hint aria-live="polite" hidden></p>
      <span class="shot-label">本地演示数据</span>
     </div>
    </div>
   </div>
   <div class="showcase-footer">
    <div class="showcase-controls" role="group" aria-label="图示动画控制">
     <button type="button" class="showcase-play" data-play data-play-label="▶ 播放图示动画" aria-label="播放图示动画"><span class="lesson-play-icon" aria-hidden="true">▶</span><span class="lesson-btn-text"> 播放图示动画</span></button>
     <button type="button" class="showcase-ghost" data-replay aria-label="重播本步">↻<span class="lesson-btn-text"> 重播本步</span></button>
     <button type="button" class="showcase-ghost" data-lesson-prev disabled>上一步</button>
     <button type="button" class="showcase-next" data-lesson-next>下一步</button>
     <span class="showcase-status" data-step-status>第 1 步 / 共 ${n} 步</span>
    </div>
    <a class="showcase-full-link" href="#${esc(lesson.id)}">进入完整互动课 →</a>
   </div>
  </div>`;
  }).join('\n');
  return `<div class="lesson-showcase lesson-showcase--${esc(variant)}" data-lesson-showcase tabindex="-1">
 <div class="showcase-head">
  <div class="showcase-head-main">
   <span class="showcase-kicker">${esc(kicker)}</span>
   <div class="showcase-title-row"><strong class="showcase-title">${esc(title)}</strong><div class="showcase-head-tools"><button type="button" class="lesson-tool-btn lesson-speed showcase-speed" data-speed data-rate="1" aria-label="播放倍速 1x，点击切换" title="当前 1x 倍速，点击切换">1x</button><span class="showcase-count">${rows.length} 节动画课</span></div></div>
  </div>
  ${tabs}
 </div>
 ${panes}
</div>`;
}

/**
 * 图文课卡网格：每张卡带 16:10 真实界面预览缩略图、播放角标、岗位标签、标题、步骤链路与步数。
 */
export function renderLessonMediaCards(lessonRows, {
  badgeText = '▶ 图示动画',
  headingTag = 'h3',
  gridClass = 'learning-grid lesson-media-grid',
  assetVersion = '',
} = {}) {
  const rows = normalizeLessonRows(lessonRows, assetVersion);
  if (!rows.length) return '';
  const tag = headingTag === 'h2' ? 'h2' : 'h3';
  const cards = rows.map(({ lesson, capture, version }) => {
    const firstImage = capture.frames[0]?.image || '01.webp';
    const thumb = lessonAssetUrl(lesson.capture, firstImage, version);
    const trail = lesson.steps.map(s => esc(s.title)).join(' → ');
    return `<a class="learning-card lesson-media-card" href="#${esc(lesson.id)}" data-lesson-card="${esc(lesson.id)}">
  <span class="lesson-media-thumb">
   <img src="${esc(thumb)}" alt="" loading="lazy" decoding="async">
   <span class="lesson-media-badge">${esc(badgeText)}</span>
   <span class="lesson-media-steps">${lesson.steps.length} 步</span>
  </span>
  <span class="lesson-media-body">
   <span class="learning-card-tag">${esc(lesson.role)}</span>
   <${tag}><span class="lesson-media-title">${esc(lesson.title)}</span><span class="lesson-media-arrow" aria-hidden="true">→</span></${tag}>
   <p>${trail}</p>
   <span class="lesson-media-meta">${lesson.steps.length} 个步骤</span>
  </span>
 </a>`;
  }).join('');
  return `<div class="${esc(gridClass)}">${cards}</div>`;
}

export const lessonStyles = `
.lesson,.lesson-showcase{--l-accent:#34768D;--l-accent-ink:#275768;--l-tint:rgba(52,118,141,.09);--l-tint-2:rgba(52,118,141,.16);--l-fill:rgba(16,42,58,.045);--l-ring:#2f9bd0}
.lesson:focus{outline:none}
.lesson h1{font-size:32px;line-height:1.3;margin:8px 0 14px}.lesson-kicker{font-size:13px;letter-spacing:.06em;color:var(--l-accent);margin:0}
.lesson-meta{display:flex;flex-wrap:wrap;gap:10px 28px;font-size:14px;color:var(--ink-2);margin:0 0 22px}.lesson-meta small{display:block;font-size:12px;color:var(--ink-3);line-height:1.6}
.lesson-rail{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,172px),1fr));gap:8px;list-style:none;padding:0;margin:0 0 16px}.lesson-rail li{margin:0;padding:0;min-width:0}
.lesson-rail button{display:flex;align-items:center;gap:8px;width:100%;height:100%;min-width:0;font:inherit;font-size:13px;line-height:1.45;border:0;border-radius:10px;background:var(--l-fill);color:var(--ink-2);padding:9px 10px;text-align:left;cursor:pointer}
.rail-n{display:grid;place-items:center;width:22px;height:22px;border-radius:50%;background:#fff;flex-shrink:0;font-size:12px;line-height:1;font-variant-numeric:tabular-nums}
.rail-t{min-width:0;overflow-wrap:anywhere}
.rail-t,.lesson-panel h2,.showcase-step-title,.lesson-media-title{text-wrap:pretty}
.lesson-rail button[aria-current],.showcase-rail button[aria-current]{background:var(--l-tint-2);color:var(--l-accent-ink);font-weight:500}.lesson-rail button[aria-current] .rail-n,.showcase-rail button[aria-current] .rail-n{background:var(--l-accent);color:#fff}
.lesson-rail button.done .rail-n,.showcase-rail button.done .rail-n{background:#dcebe3;color:#2f6a4f;font-size:0}.lesson-rail button.done .rail-n::before,.showcase-rail button.done .rail-n::before{content:"✓";font-size:12px}
.lesson-work{display:grid;grid-template-columns:minmax(230px,280px) minmax(0,1fr);border-radius:16px;overflow:hidden;background:var(--l-fill)}
.lesson-side{background:#fff;padding:22px;border:1px solid var(--line);border-right:0;border-radius:16px 0 0 16px}
.lesson-panel-count{font-size:12px;color:var(--ink-3);margin:0}.lesson-panel h2{font-size:20px;margin:2px 0 12px;padding:0}.lesson-panel h2:focus{outline:none}
.lesson-facts{margin:0;display:grid;gap:4px}.lesson-facts dt{font-size:12px;color:var(--ink-3);margin-top:8px}.lesson-facts dd{margin:0;font-size:14.5px;line-height:1.7;color:var(--ink)}
.lesson-fill{display:inline-block;background:#fff6d8;border-radius:6px;padding:1px 8px;font-size:14px}
.lesson-quiz-q{margin:0 0 8px}.lesson-choice{display:flex;flex-wrap:wrap;gap:8px}.lesson-choice button{font:inherit;font-size:14px;line-height:1.5;text-align:left;border:1px solid var(--line);border-radius:9px;padding:8px 14px;background:var(--l-fill);color:var(--ink);cursor:pointer;transition:background .15s ease,border-color .15s ease}.lesson-choice button:hover{background:var(--l-tint);border-color:var(--l-accent)}.lesson-choice button.right{background:#dcebe3;border-color:#9bc5ae;color:#1f513b}.lesson-choice button.wrong{background:#f6e3df;border-color:#d8a398;color:#7f3327}
.lesson-reply{font-size:13.5px;margin:8px 0 0;color:var(--ink-2)}
.lesson-trouble{margin-top:16px;border-radius:10px;background:#faf6ee;padding:10px 14px}.lesson-trouble summary{cursor:pointer;font-size:13.5px;color:#7a5a2c}.lesson-trouble p{font-size:13.5px;margin:8px 0 0;color:var(--ink-2)}
.lesson-stage{padding:14px 16px 16px;display:flex;flex-direction:column;gap:10px;min-width:0;scroll-margin-top:72px}
.lesson-player{display:flex;align-items:center;gap:8px}
.lesson-footer .lesson-play{background:var(--l-tint-2);color:var(--l-accent-ink)}.lesson-footer .lesson-ghost{background:var(--l-fill);color:var(--ink-2)}
.lesson-player-state{font-size:12.5px;color:var(--ink-3);margin:0}
.shot{position:relative;width:100%;aspect-ratio:16/10;overflow:hidden;border-radius:12px;background:#dfe7ea;box-shadow:0 10px 30px rgba(16,42,58,.12);--px:1px;--inv:1}
.shot-camera{position:absolute;left:0;top:0;width:100%;height:100%;transform-origin:0 0;transition:transform .8s cubic-bezier(.45,.05,.2,1)}
.shot-img{position:absolute;inset:0;width:100%;height:100%;display:block;transition:opacity .45s ease;z-index:0}.shot-next{opacity:0;z-index:3}
.shot-spot{position:absolute;border-radius:calc(var(--px)*10);box-shadow:0 0 0 calc(var(--px)*3) var(--l-ring),0 0 0 200vmax rgba(14,26,33,0);transition:box-shadow .5s ease;pointer-events:none;z-index:1}
.shot[data-dim] .shot-spot{box-shadow:0 0 0 calc(var(--px)*3) var(--l-ring),0 0 0 200vmax rgba(14,26,33,.3)}
.shot[data-practice] .shot-spot{animation:shot-pulse 1.6s ease-in-out infinite}
@keyframes shot-pulse{50%{box-shadow:0 0 0 calc(var(--px)*7) rgba(47,155,208,.5),0 0 0 200vmax rgba(14,26,33,.3)}}
.shot-hotspot{position:absolute;border:0;background:transparent;padding:0;cursor:pointer;border-radius:calc(var(--px)*10);min-width:calc(var(--px)*30);min-height:calc(var(--px)*30);z-index:2}.shot-hotspot:focus-visible{outline:3px solid #fff;outline-offset:2px;z-index:4}
.shot-value{position:absolute;display:flex;align-items:center;padding-left:calc(var(--px)*12);font-size:calc(var(--px)*14);color:#0E1A21;white-space:nowrap;overflow:hidden;pointer-events:none;background:rgba(237,240,241,.96);border-radius:calc(var(--px)*10);z-index:2}
.shot-value.check{background:none;padding-left:0}.shot-value.check::before{content:"✓";display:grid;place-items:center;width:calc(var(--px)*20);height:calc(var(--px)*20);border-radius:calc(var(--px)*5);background:#34768D;color:#fff;font-size:calc(var(--px)*14)}
.shot-cursor{position:absolute;width:calc(var(--px)*26);height:calc(var(--px)*26);pointer-events:none;transform:scale(var(--inv));transform-origin:0 0;transition:left .75s cubic-bezier(.45,.05,.2,1),top .75s cubic-bezier(.45,.05,.2,1),transform .8s;background:no-repeat center/contain url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M4 2l15 11-7 1-4 7z' fill='%230E1A21' stroke='white' stroke-width='1.6' stroke-linejoin='round'/%3E%3C/svg%3E");z-index:4}
.shot-cursor.click::after{content:"";position:absolute;left:-40%;top:-40%;width:80%;height:80%;border-radius:50%;border:calc(var(--px)*2.5) solid var(--l-ring);animation:shot-ripple .55s ease-out forwards}
@keyframes shot-ripple{from{transform:scale(.3);opacity:1}to{transform:scale(1.8);opacity:0}}
.shot-tip{position:absolute;margin:0;width:max-content;max-width:min(320px,80%);background:#0E1A21;color:#fff;font-size:13.5px;line-height:1.5;padding:9px 13px;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.2);z-index:4}
.shot-hint{position:absolute;left:50%;bottom:12px;transform:translateX(-50%);margin:0;background:#fff;color:#0E1A21;font-size:12.5px;padding:6px 12px;border-radius:8px;z-index:5;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.15)}
.shot-label{position:absolute;right:8px;bottom:8px;font-size:11px;color:#fff;background:rgba(14,26,33,.72);padding:2px 8px;border-radius:6px;z-index:4;pointer-events:none}
.lesson-footer{position:sticky;bottom:0;z-index:5;display:flex;justify-content:space-between;align-items:center;margin:16px 0 0;padding:12px 0;background:#fffffff2;backdrop-filter:blur(10px);border-top:1px solid var(--line)}
.lesson-footer button,.lesson-done button,.lesson-media-error button{font:inherit;border:0;border-radius:9px;padding:10px 18px;cursor:pointer;background:var(--l-fill);color:var(--ink-2)}.lesson-footer [data-lesson-next]{background:var(--l-accent);color:#fff}.lesson-footer button:disabled{opacity:.4;cursor:default}.lesson-footer span{font-size:13px;color:var(--ink-3)}
.lesson-media-error{padding:12px;border-radius:10px;background:var(--bg);color:var(--ink-2)}.lesson-media-error p{margin:0 0 8px}
.lesson-footer [data-lesson-next].ready,.showcase-footer [data-lesson-next].ready{box-shadow:0 0 0 4px var(--l-tint-2)}
.lesson-done{margin-top:20px;padding:22px 24px;background:#eef5f1;border-radius:14px}.lesson-done h2{margin:0 0 8px;padding:0}.lesson-done h2:focus{outline:none}.lesson-done p{margin:0 0 12px}
.lesson-chain{display:flex;flex-wrap:wrap;gap:6px;list-style:none;padding:0;margin:0 0 16px;font-size:13px}.lesson-chain li{margin:0;padding:5px 10px;border-radius:999px;background:#fff;color:#456b58}.lesson-chain li.me{background:#2f6a4f;color:#fff}.lesson-chain li+li::before{content:"→ ";color:#8aa596}
.lesson-next-link{display:inline-block;margin:0 16px 12px 0;font-weight:500}
.lesson-review-note{font-size:12px;color:var(--ink-3);margin-top:24px}
.lesson button:focus-visible,.lesson summary:focus-visible,.lesson-showcase button:focus-visible,.lesson-showcase a:focus-visible,.lesson-media-card:focus-visible{outline:3px solid var(--l-ring,#2f9bd0);outline-offset:2px}

/* 嵌入式「图示动画剧场」 */
.lesson-showcase{margin:18px 0 28px;border:1px solid #d7e3e8;border-radius:16px;background:linear-gradient(180deg,#f2f7f9 0%,#eef4f7 100%);overflow:hidden}
.showcase-head{padding:14px 18px 12px;border-bottom:1px solid #dce6eb;background:rgba(255,255,255,.65);display:flex;flex-direction:column;gap:10px}
.showcase-head-main{display:flex;flex-direction:column;gap:2px}
.showcase-kicker{font-size:11.5px;letter-spacing:.06em;color:var(--l-accent);font-weight:600}
.showcase-title-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.showcase-title{font-size:16px;font-weight:600;color:var(--ink)}
.showcase-count{font-size:12px;color:var(--l-accent-ink);background:var(--l-tint);padding:2px 9px;border-radius:999px}
.showcase-tabs{display:flex;flex-wrap:wrap;gap:6px}
.showcase-tab{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:13px;line-height:1.35;padding:6px 11px;border-radius:999px;border:1px solid #d5e1e7;background:#fff;color:var(--ink-2);cursor:pointer;transition:background .15s,border-color .15s,color .15s}
.showcase-tab:hover{border-color:var(--l-accent);color:var(--ink)}
.showcase-tab[aria-selected="true"]{background:var(--l-accent);border-color:var(--l-accent);color:#fff;font-weight:500}
.showcase-tab-n{display:inline-grid;place-items:center;width:18px;height:18px;border-radius:50%;font-size:11px;background:var(--l-tint);color:var(--l-accent-ink);flex-shrink:0}
.showcase-tab[aria-selected="true"] .showcase-tab-n{background:rgba(255,255,255,.22);color:#fff}
.showcase-tab-steps{font-size:11.5px;opacity:.75;white-space:nowrap;flex-shrink:0}
.showcase-work{display:grid;grid-template-columns:minmax(230px,285px) minmax(0,1fr);background:transparent}
.showcase-side{background:#fff;padding:16px 18px;border-right:1px solid #e1e9ee;display:flex;flex-direction:column;gap:12px;min-width:0}
.showcase-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px}
.showcase-role{background:var(--l-tint);color:var(--l-accent-ink);padding:2px 8px;border-radius:999px;font-weight:500}
.showcase-entry{color:var(--ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.showcase-step-title{font-size:17px;font-weight:600;color:var(--ink);line-height:1.35;margin:3px 0 8px}
.showcase-step-title:focus{outline:none}
.showcase-facts dt{margin-top:6px}.showcase-facts dd{font-size:13.5px;line-height:1.6}
.showcase-done{padding:10px 12px;border-radius:10px;background:#eef5f1;color:#234e3a;font-size:13px}
.showcase-done strong{display:block;font-size:14px;margin-bottom:4px}.showcase-done strong:focus{outline:none}
.showcase-done p{margin:0 0 8px;line-height:1.55}
.showcase-restart{font:inherit;font-size:12.5px;border:0;border-radius:8px;padding:5px 10px;cursor:pointer;background:#2f6a4f;color:#fff}
.showcase-rail{position:relative;list-style:none;padding:6px 6px;margin:auto 0 0;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:4px;max-height:168px;overflow-y:auto}
.showcase-rail li{margin:0;padding:0}
.showcase-rail button{display:flex;align-items:center;gap:7px;width:100%;font:inherit;font-size:12.5px;line-height:1.35;border:0;border-radius:8px;background:transparent;color:var(--ink-2);padding:5px 7px;text-align:left;cursor:pointer}
.showcase-rail button:hover{background:var(--l-fill);color:var(--ink)}
.showcase-rail .rail-n{width:20px;height:20px;font-size:11px;background:var(--l-fill)}
.showcase-rail-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.showcase-stage{padding:14px 16px;display:flex;flex-direction:column;gap:8px;min-width:0;scroll-margin-top:72px}
.showcase-footer{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 12px;padding:11px 16px;border-top:1px solid #dce6eb;background:rgba(255,255,255,.85)}
.showcase-controls{display:flex;flex-wrap:wrap;align-items:center;gap:7px}
.showcase-footer button{font:inherit;font-size:13px;border:0;border-radius:8px;padding:7px 12px;cursor:pointer;transition:background .15s,opacity .15s}
.showcase-footer button:disabled{opacity:.4;cursor:default}
.showcase-play{background:var(--l-accent);color:#fff;font-weight:500}
.showcase-play[data-state="playing"]{background:#25596b}
.showcase-ghost{background:var(--l-fill);color:var(--ink-2)}
.showcase-next{background:var(--l-tint-2);color:var(--l-accent-ink);font-weight:500}
.showcase-status{font-size:12.5px;color:var(--ink-3);margin-left:2px}
.showcase-full-link{font-size:13px;font-weight:500;color:var(--l-accent-ink);padding:5px 10px;border-radius:8px;background:var(--l-tint);white-space:nowrap}
.showcase-full-link:hover{background:var(--l-tint-2)}

/* 图文预览课卡（学习首页 & 岗位实操课画廊） */
.lesson-media-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.lesson-media-card{display:flex;flex-direction:column;padding:0;overflow:hidden;border-radius:14px;background:#eef4f7;border:1px solid #dce6eb;color:var(--ink);transition:transform .16s ease,border-color .16s ease,box-shadow .16s ease}
.lesson-media-card:hover{border-color:#34768D;box-shadow:0 8px 22px rgba(16,42,58,.08);transform:translateY(-1px)}
.lesson-media-thumb{position:relative;display:block;width:100%;aspect-ratio:16/10;overflow:hidden;background:#dce6ea;border-bottom:1px solid #d9e4e9}
.lesson-media-thumb img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block;transition:transform .3s ease}
.lesson-media-card:hover .lesson-media-thumb img{transform:scale(1.02)}
.lesson-media-badge{position:absolute;left:10px;bottom:10px;display:inline-flex;align-items:center;gap:4px;font-size:11.5px;font-weight:600;padding:3px 9px;border-radius:999px;background:rgba(14,26,33,.76);color:#fff;backdrop-filter:blur(6px)}
.lesson-media-steps{position:absolute;right:10px;bottom:10px;font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.9);color:#275768;font-weight:600}
.lesson-media-body{display:flex;flex-direction:column;gap:5px;padding:14px 16px 15px;flex:1}
.lesson-media-card h2,.lesson-media-card h3{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin:2px 0 2px;padding:0;font-size:16px;line-height:1.4;font-weight:600;color:var(--ink)}
.lesson-media-title{min-width:0}
.lesson-media-arrow{flex-shrink:0;font-weight:400;color:var(--accent)}
.lesson-media-card p{color:var(--ink-2);font-size:12.5px;margin:0;line-height:1.55;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.lesson-media-meta{margin-top:auto;padding-top:4px;font-size:11.5px;color:#527484}

/* 深色自适应 */
:root[data-theme=dark] .lesson-showcase{--l-accent:#5aa3bd;--l-accent-ink:#a9d3e2;--l-tint:rgba(90,163,189,.14);--l-tint-2:rgba(90,163,189,.24);--l-fill:rgba(255,255,255,.06);border-color:#2b3a44;background:linear-gradient(180deg,#1a242b 0%,#172026 100%)}
:root[data-theme=dark] .showcase-head{background:rgba(20,27,32,.72);border-bottom-color:#2b3a44}
:root[data-theme=dark] .showcase-tab{background:#1d272e;border-color:#30404b;color:var(--ink-2)}
:root[data-theme=dark] .showcase-tab[aria-selected="true"]{background:#3b7b92;border-color:#3b7b92;color:#fff}
:root[data-theme=dark] .showcase-side{background:#182026;border-right-color:#2b3a44}
:root[data-theme=dark] .showcase-footer{background:rgba(20,27,32,.88);border-top-color:#2b3a44}
:root[data-theme=dark] .showcase-play{background:#3b7b92;color:#fff}
:root[data-theme=dark] .showcase-play[data-state="playing"]{background:#2c6174}
:root[data-theme=dark] .showcase-done{background:#182a21;color:#b2e4c7}
:root[data-theme=dark] .lesson-footer [data-lesson-next]{background:#3b7b92;color:#fff}
:root[data-theme=dark] .lesson-rail button[aria-current] .rail-n{background:#3b7b92;color:#fff}
:root[data-theme=dark] .showcase-rail .rail-n{background:rgba(255,255,255,.08)}
:root[data-theme=dark] .showcase-rail button[aria-current] .rail-n{background:#3b7b92;color:#fff}
:root[data-theme=dark] .showcase-rail button.done .rail-n{background:#1f3a2c;color:#b2e4c7}
:root[data-theme=dark] .lesson-media-card{background:#1a252c;border-color:#2a3942}
:root[data-theme=dark] .lesson-media-card:hover{border-color:#5aa3bd;box-shadow:0 8px 24px rgba(0,0,0,.35)}
:root[data-theme=dark] .lesson-media-thumb{background:#233038;border-bottom-color:#2a3942}
:root[data-theme=dark] .lesson-media-steps{background:rgba(20,25,29,.86);color:#cfe1ec}
:root[data-theme=dark] .lesson-media-meta{color:#9dbccd}

@media(max-width:1060px){.lesson-work,.showcase-work{grid-template-columns:1fr}.lesson-side{border-right:1px solid var(--line);border-bottom:0;border-radius:16px 16px 0 0}.showcase-side{border-right:0;border-bottom:1px solid #e1e9ee}:root[data-theme=dark] .showcase-side{border-bottom-color:#2b3a44}}
@media(max-width:700px){.lesson-footer button{padding:10px 12px}.lesson-footer [data-step-status]{display:none}.lesson-btn-text{display:none}.lesson-footer button{white-space:nowrap}.lesson-footer .lesson-play,.lesson-footer .lesson-ghost{min-width:44px;min-height:44px}.lesson-footer .lesson-player{gap:6px}.lesson h1{font-size:26px}.lesson-meta{gap:8px 20px}.lesson-rail{display:flex;overflow-x:auto;scrollbar-width:none;margin:0 -20px 14px;padding:0 20px}.lesson-rail li{flex:0 0 auto}.lesson-rail button{padding:8px 10px}.lesson-rail button:not([aria-current]) .rail-t{display:none}
.lesson-work{margin:0 -20px;border-radius:0}.lesson-side{border-radius:0;border-left:0;border-right:0;padding:18px 20px}.lesson-stage{padding:12px 10px 16px}.shot{aspect-ratio:1/1;border-radius:10px}.shot-tip{font-size:12.5px;max-width:86%}.lesson-media-grid{grid-template-columns:1fr}.showcase-head{padding:12px 14px}.showcase-side{padding:14px}.showcase-stage{padding:12px 10px}.showcase-footer{padding:10px 12px}.showcase-play,.showcase-ghost,.showcase-next{min-width:44px;min-height:44px;white-space:nowrap}.showcase-status{display:none}}
/* 舞台工具栏、倍速切换、已学进度标记与无障碍大图灯箱 */
.lesson-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.lesson-bar .lesson-player-state{min-width:0;flex:1}
.lesson-bar-tools,.showcase-head-tools{display:inline-flex;align-items:center;gap:6px;flex-shrink:0}
.lesson-tool-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;font:inherit;font-size:12px;font-weight:600;line-height:1;height:30px;padding:0 10px;border-radius:8px;border:1px solid #d4e0e6;background:#fff;color:var(--l-accent-ink);cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s,color .15s}
.lesson-tool-btn:hover:not(:disabled){border-color:var(--l-accent);background:var(--l-tint)}
.lesson-tool-btn:disabled{opacity:.45;cursor:default}
.lesson-speed{font-family:var(--mono,ui-monospace,monospace);min-width:44px}
.lesson-speed[data-rate="1.5"],.lesson-speed[data-rate="0.75"]{background:var(--l-tint-2);border-color:var(--l-accent)}
.shot[data-rate] .shot-camera{transition-duration:calc(.8s / var(--play-rate,1))}
.shot[data-rate] .shot-img{transition-duration:calc(.45s / var(--play-rate,1))}
.shot[data-rate] .shot-cursor{transition-duration:calc(.75s / var(--play-rate,1)),calc(.75s / var(--play-rate,1)),calc(.8s / var(--play-rate,1))}
.lesson-done-badge{position:absolute;right:10px;top:10px;display:inline-flex;align-items:center;gap:3px;font-size:11px;font-weight:600;line-height:1.2;padding:3px 8px;border-radius:999px;background:#1f5a3f;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.18);pointer-events:none}
.lesson-media-card[data-done="true"]{border-color:#9bc5ae}
.lesson-progress-note,.showcase-progress-note{display:inline-flex;align-items:center;gap:6px;margin:0 0 12px;padding:3px 10px;border-radius:999px;background:#dcebe3;color:#1f513b;font-size:12px;font-weight:600}
.showcase-progress-note{margin:0 0 8px}
.nav-item[data-done="true"]{display:flex;align-items:center;justify-content:space-between;gap:6px}
.nav-done-mark{flex-shrink:0;font-size:11px;line-height:1.2;padding:2px 6px;border-radius:999px;background:#e4f3ea;color:#1f5a3f;font-weight:600}
html.lightbox-open{overflow:hidden}
.lesson-lightbox{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;padding:16px}
.lightbox-backdrop{position:absolute;inset:0;background:rgba(10,18,24,.78);backdrop-filter:blur(4px)}
.lightbox-dialog{position:relative;z-index:1;display:flex;flex-direction:column;width:min(1200px,100%);max-height:calc(100vh - 32px);background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:16px;box-shadow:0 24px 64px rgba(0,0,0,.4);overflow:hidden}
.lightbox-dialog:focus{outline:none}
.lightbox-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid var(--line);background:var(--bg-2)}
.lightbox-heading{min-width:0;display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 10px}
.lightbox-step{font-size:12px;font-weight:600;color:var(--accent);white-space:nowrap}
.lightbox-title{margin:0;padding:0;font-size:16px;line-height:1.35;color:var(--ink)}
.lightbox-close{flex-shrink:0;width:36px;height:36px;border-radius:9px;border:1px solid var(--line);background:var(--bg);color:var(--ink-2);font-size:16px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.lightbox-close:hover{border-color:var(--accent);color:var(--ink)}
.lightbox-body{flex:1;min-height:0;overflow:auto;padding:14px;display:flex;align-items:center;justify-content:center;background:#1b242a}
.lightbox-media{position:relative;display:inline-block;max-width:100%;line-height:0;border-radius:8px;overflow:hidden;box-shadow:0 8px 28px rgba(0,0,0,.35)}
.lightbox-img{display:block;max-width:100%;max-height:calc(100vh - 220px);width:auto;height:auto}
.lightbox-spot{position:absolute;border:3px solid #2f9bd0;border-radius:8px;box-shadow:0 0 0 2px rgba(255,255,255,.85),0 0 0 9999px rgba(14,26,33,.28);pointer-events:none}
.lightbox-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 16px;padding:12px 16px;border-top:1px solid var(--line);background:var(--bg)}
.lightbox-desc{margin:0;font-size:13.5px;line-height:1.55;color:var(--ink-2);flex:1 1 260px;min-width:0}
.lightbox-nav{display:inline-flex;align-items:center;gap:8px;flex-shrink:0}
.lightbox-btn{font:inherit;font-size:13px;font-weight:500;padding:8px 14px;border-radius:8px;border:1px solid var(--line);background:var(--bg-2);color:var(--ink);cursor:pointer;white-space:nowrap}
.lightbox-btn:hover:not(:disabled){border-color:var(--accent)}
.lightbox-btn:disabled{opacity:.4;cursor:default}
.lightbox-btn-primary{background:#34768D;border-color:#34768D;color:#fff}
.lesson-lightbox button:focus-visible{outline:3px solid #2f9bd0;outline-offset:2px}
:root[data-theme=dark] .lesson-tool-btn{background:#1d272e;border-color:#30404b;color:#cfe1ec}
:root[data-theme=dark] .lesson-tool-btn:hover:not(:disabled){border-color:#5aa3bd;background:#243540}
:root[data-theme=dark] .lesson-speed[data-rate="1.5"],:root[data-theme=dark] .lesson-speed[data-rate="0.75"]{background:#264656;border-color:#5aa3bd;color:#e6f4fa}
:root[data-theme=dark] .lesson-media-card[data-done="true"]{border-color:#35694e}
:root[data-theme=dark] .lesson-progress-note,:root[data-theme=dark] .showcase-progress-note{background:#1f3a2c;color:#b2e4c7}
:root[data-theme=dark] .nav-done-mark{background:#1c3528;color:#a7e3c1}
:root[data-theme=dark] .lightbox-btn-primary{background:#3b7b92;border-color:#3b7b92;color:#fff}
@media(max-width:700px){.lesson-tool-btn{min-width:40px;min-height:40px;height:40px;padding:0 10px}.lesson-zoom .lesson-tool-text{display:none}.lesson-lightbox{padding:8px}.lightbox-dialog{max-height:calc(100vh - 16px);border-radius:12px}.lightbox-head,.lightbox-foot{padding:10px 12px}.lightbox-close,.lightbox-btn{min-width:40px;min-height:40px}.lightbox-body{padding:8px}.lightbox-img{max-height:calc(100vh - 240px)}.lightbox-nav{width:100%;justify-content:flex-end}}
@media(prefers-reduced-motion:reduce){.shot-camera,.shot-cursor,.shot-img,.lesson-media-thumb img,.shot[data-rate] .shot-camera,.shot[data-rate] .shot-img,.shot[data-rate] .shot-cursor{transition:none}.shot[data-practice] .shot-spot{animation:none}}
@media print{html.lightbox-open{overflow:visible!important;height:auto!important}.lesson-showcase,.lesson-media-grid,.lesson-lightbox{display:none!important}}
`;

/**
 * 在浏览器里运行（构建时以源码字符串内联）。不访问网络、不提交业务。
 * 坐标以截图比例（0–1）表示。相机宽 = 画框宽、高按截图比例；放大 z 倍后平移，使目标居中且画面不露边。
 * k = 画框高 / 相机高：画框比截图“高”（窄屏）时 k > 1，至少放大到 k 才能铺满。
 * 同时驱动独立互动课（[data-lesson]）与嵌入式图示动画剧场面板（[data-showcase-pane]）。
 */
function lessonMain(doc) {
  const units = [...doc.querySelectorAll('[data-lesson],[data-showcase-pane]')], controllers = new Map(), framesCache = new Map();
  const resolveFrames = (unit, lessonId, isStandalone) => {
    if (isStandalone) {
      if (!unit.dataset.frames) return null;
      const parsed = JSON.parse(unit.dataset.frames);
      if (lessonId && Array.isArray(parsed)) framesCache.set(lessonId, parsed);
      return parsed;
    }
    if (lessonId && framesCache.has(lessonId)) return framesCache.get(lessonId);
    if (unit.dataset.frames) {
      const parsed = JSON.parse(unit.dataset.frames);
      if (lessonId && Array.isArray(parsed)) framesCache.set(lessonId, parsed);
      return parsed;
    }
    const owner = lessonId ? doc.getElementById(lessonId) : null;
    if (owner?.hasAttribute?.('data-lesson') && owner.dataset?.frames) {
      const parsed = JSON.parse(owner.dataset.frames);
      if (Array.isArray(parsed)) framesCache.set(lessonId, parsed);
      return parsed;
    }
    return null;
  };
  const onResize = () => {
    for (const [el, ctrl] of controllers) {
      ctrl.syncPlayButton?.();
      if (isVisible(el)) ctrl.refresh();
    }
  };
  globalThis.addEventListener?.('resize', onResize);
  const SPEEDS = [1, 1.5, 0.75], MIN_STEP_MS = 1400, PROGRESS_KEY = 'bambook.manual.completed.v1';
  const nextSpeed = cur => SPEEDS[(SPEEDS.indexOf(Number(cur)) + 1) % SPEEDS.length];
  const syncSpeedBtn = (btn, rate) => {
    if (!btn) return;
    btn.dataset.rate = String(rate);
    btn.textContent = rate + 'x';
    btn.setAttribute('aria-label', '播放倍速 ' + rate + 'x，点击切换');
    btn.title = '当前 ' + rate + 'x 倍速，点击切换';
  };
  const readCompletedLessons = () => {
    try {
      const raw = globalThis.localStorage?.getItem(PROGRESS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string' && id) : []);
    } catch {
      return new Set();
    }
  };
  const completedLessons = readCompletedLessons();
  const saveCompletedLessons = () => {
    try {
      globalThis.localStorage?.setItem(PROGRESS_KEY, JSON.stringify([...completedLessons]));
      return true;
    } catch {
      return false;
    }
  };
  const syncCompletedUI = () => {
    for (const card of doc.querySelectorAll('.lesson-media-card[data-lesson-card]')) {
      const id = card.dataset.lessonCard;
      const isDone = Boolean(id && completedLessons.has(id));
      if (isDone) {
        card.dataset.done = 'true';
        const thumb = card.querySelector('.lesson-media-thumb');
        if (thumb && !thumb.querySelector('[data-done-badge]')) {
          const badge = doc.createElement('span');
          badge.className = 'lesson-done-badge';
          badge.dataset.doneBadge = '1';
          badge.textContent = '已学 ✓';
          thumb.append(badge);
        }
      } else {
        delete card.dataset.done;
        card.querySelector('[data-done-badge]')?.remove();
      }
    }
    for (const navItem of doc.querySelectorAll('.nav-item[data-target]')) {
      const id = navItem.dataset.target;
      const isDone = Boolean(id && completedLessons.has(id));
      if (isDone) {
        navItem.dataset.done = 'true';
        if (!navItem.querySelector('[data-done-badge]')) {
          const mark = doc.createElement('span');
          mark.className = 'nav-done-mark';
          mark.dataset.doneBadge = '1';
          mark.textContent = '已学 ✓';
          navItem.append(mark);
        }
      } else {
        delete navItem.dataset.done;
        navItem.querySelector('[data-done-badge]')?.remove();
      }
    }
  };
  const markLessonCompleted = lessonId => {
    if (!lessonId) return false;
    completedLessons.add(lessonId);
    const saved = saveCompletedLessons();
    syncCompletedUI();
    return saved;
  };
  globalThis.addEventListener?.('storage', event => {
    if (event.key !== PROGRESS_KEY && event.key !== null) return;
    completedLessons.clear();
    for (const id of readCompletedLessons()) completedLessons.add(id);
    syncCompletedUI();
  });

  // 全局共享无障碍全屏灯箱（按需创建一次，避免重复模态 DOM 与重复 ID）
  let lightbox = null, lbOwner = null, lbTrigger = null;
  const isLightboxOpen = () => Boolean(lightbox && !lightbox.hidden);
  const ensureLightbox = () => {
    if (lightbox) return lightbox;
    const box = doc.createElement('div');
    box.className = 'lesson-lightbox';
    box.dataset.lightbox = '1';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'lesson-lightbox-title');
    box.hidden = true;
    box.innerHTML = '<div class="lightbox-backdrop" data-lightbox-backdrop></div><div class="lightbox-dialog" tabindex="-1"><div class="lightbox-head"><div class="lightbox-heading"><span class="lightbox-step" data-lightbox-step></span><h2 class="lightbox-title" id="lesson-lightbox-title" data-lightbox-title></h2></div><button type="button" class="lightbox-close" data-lightbox-close aria-label="关闭大图">✕</button></div><div class="lightbox-body"><div class="lightbox-media"><img class="lightbox-img" data-lightbox-img alt=""><div class="lightbox-spot" data-lightbox-spot hidden></div></div></div><div class="lightbox-foot"><p class="lightbox-desc" data-lightbox-desc></p><div class="lightbox-nav" role="group" aria-label="大图切换"><button type="button" class="lightbox-btn" data-lightbox-prev>上一步</button><button type="button" class="lightbox-btn lightbox-btn-primary" data-lightbox-next>下一步</button><button type="button" class="lightbox-btn" data-lightbox-close>关闭</button></div></div></div>';
    doc.body.append(box);
    box.querySelector('[data-lightbox-backdrop]').addEventListener('click', () => closeLightbox(true));
    box.querySelectorAll('[data-lightbox-close]').forEach(btn => btn.addEventListener('click', () => closeLightbox(true)));
    box.querySelector('[data-lightbox-prev]').addEventListener('click', () => { lbOwner?.lightboxStep(-1); });
    box.querySelector('[data-lightbox-next]').addEventListener('click', () => { lbOwner?.lightboxStep(1); });
    lightbox = box;
    return box;
  };
  const renderLightbox = state => {
    const box = ensureLightbox();
    box.querySelector('[data-lightbox-step]').textContent = state.stepLabel;
    box.querySelector('[data-lightbox-title]').textContent = state.title;
    box.querySelector('[data-lightbox-desc]').textContent = state.desc;
    const lbImg = box.querySelector('[data-lightbox-img]');
    lbImg.src = state.src;
    lbImg.alt = state.title;
    const lbSpot = box.querySelector('[data-lightbox-spot]');
    if (state.frame) {
      lbSpot.hidden = false;
      lbSpot.style.left = (state.frame.x * 100).toFixed(3) + '%';
      lbSpot.style.top = (state.frame.y * 100).toFixed(3) + '%';
      lbSpot.style.width = (state.frame.w * 100).toFixed(3) + '%';
      lbSpot.style.height = (state.frame.h * 100).toFixed(3) + '%';
    } else {
      lbSpot.hidden = true;
    }
    const prevBtn = box.querySelector('[data-lightbox-prev]');
    const nextBtn = box.querySelector('[data-lightbox-next]');
    const closeBtn = box.querySelector('[data-lightbox-close]');
    if (!state.canPrev && doc.activeElement === prevBtn) {
      (state.canNext ? nextBtn : closeBtn)?.focus?.();
    } else if (!state.canNext && doc.activeElement === nextBtn) {
      (state.canPrev ? prevBtn : closeBtn)?.focus?.();
    }
    prevBtn.disabled = !state.canPrev;
    nextBtn.disabled = !state.canNext;
    nextBtn.textContent = state.nextLabel || '下一步';
  };
  const openLightbox = (owner, trigger) => {
    const box = ensureLightbox();
    lbOwner = owner;
    lbTrigger = trigger || doc.activeElement;
    renderLightbox(owner.getLightboxState());
    box.hidden = false;
    doc.documentElement.classList.add('lightbox-open');
    box.querySelector('[data-lightbox-close]')?.focus?.();
  };
  const closeLightbox = (restoreFocus = true) => {
    if (!lightbox || lightbox.hidden) return;
    lightbox.hidden = true;
    doc.documentElement.classList.remove('lightbox-open');
    const targetEl = lbTrigger;
    const owner = lbOwner;
    lbOwner = null;
    lbTrigger = null;
    owner?.onLightboxClose?.(restoreFocus);
    if (restoreFocus && targetEl && targetEl.isConnected) targetEl.focus?.();
  };
  doc.addEventListener('keydown', event => {
    if (!isLightboxOpen()) return;
    if (event.isComposing || event.keyCode === 229 || event.key === 'Process') return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      closeLightbox(true);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault(); event.stopPropagation();
      lbOwner?.lightboxStep(-1);
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault(); event.stopPropagation();
      lbOwner?.lightboxStep(1);
      return;
    }
    if (event.key === 'Tab') {
      const focusables = [...lightbox.querySelectorAll('button:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter(el => !el.hidden);
      if (!focusables.length) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      if (event.shiftKey && (doc.activeElement === first || !lightbox.contains(doc.activeElement))) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (doc.activeElement === last || !lightbox.contains(doc.activeElement))) {
        event.preventDefault(); first.focus();
      }
    }
  }, true);

  const isVisible = el => {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return false;
      cur = cur.parentElement;
    }
    return true;
  };
  const mount = lesson => {
    if (controllers.has(lesson)) return;
    const $ = s => lesson.querySelector(s), $$ = s => [...lesson.querySelectorAll(s)];
    const isStandalone = lesson.hasAttribute('data-lesson');
    const lessonId = isStandalone ? lesson.id : (lesson.dataset.lessonId || '');
    const frames = resolveFrames(lesson, lessonId, isStandalone);
    if (!Array.isArray(frames) || !frames.length) return;
    const resultSrc = lesson.dataset.result, imgAspect = Number(lesson.dataset.aspect) || .625;
    const shot = $('[data-shot]'), camera = $('[data-camera]'), img = $('[data-img]'), imgNext = $('[data-img-next]'), spot = $('[data-spot]'), valueBox = $('[data-value]'), hotspot = $('[data-hotspot]'), cursor = $('[data-cursor]'), tip = $('[data-tip]'), hint = $('[data-hint]');
    const panels = $$('[data-step-panel]'), rail = $$('[data-step]'), play = $('[data-play]'), playerState = $('[data-player-state]');
    const next = $('[data-lesson-next]'), prev = $('[data-lesson-prev]'), done = $('[data-lesson-done]');
    const mediaError = $('[data-media-error]'), replay = $('[data-replay]');
    const progressNote = $('[data-progress-note]');
    const zoomBtn = $('[data-lightbox-open]');
    const showcaseHost = lesson.closest?.('[data-lesson-showcase]');
    const speedBtn = isStandalone ? $('[data-speed]') : showcaseHost?.querySelector('.showcase-head [data-speed]');
    const playIdleLabel = play.dataset.playLabel || '▶ 播放演示';
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const narrow = () => typeof matchMedia === 'function' && matchMedia('(max-width: 700px)').matches;
    let step = 0, completed = new Set(), run = null, playing = false, finishing = false, pausedByLightbox = false, dismissedByEsc = false, hintTimer = 0, cursorAt = { x: .5, y: .5 }, cam = { z: 1, tx: 0, ty: 0, k: 1 }, target = frames[0], loadEpoch = 0, mediaLoading = false, mediaFailed = false;
    let speedRate = Number(speedBtn?.dataset.rate) || 1, preloadedImg = null, preloadedSrc = '';
    const activeTimers = new Set();
    const clearActiveTimers = () => {
      const entries = [...activeTimers];
      activeTimers.clear();
      for (const entry of entries) {
        clearTimeout(entry.id);
        entry.cancel();
      }
    };
    const schedule = (fn, ms, cancel) => {
      const entry = { id: 0, cancel };
      entry.id = setTimeout(() => {
        activeTimers.delete(entry);
        fn();
      }, ms);
      activeTimers.add(entry);
      return entry;
    };
    const applySpeed = rate => {
      speedRate = SPEEDS.includes(Number(rate)) ? Number(rate) : 1;
      shot.style.setProperty('--play-rate', String(speedRate));
      shot.dataset.rate = String(speedRate);
      if (isStandalone) syncSpeedBtn(speedBtn, speedRate);
    };
    applySpeed(speedRate);
    if (isStandalone && speedBtn) {
      speedBtn.addEventListener('click', () => applySpeed(nextSpeed(speedRate)));
    }

    const pct = v => (v * 100).toFixed(3) + '%';
    const place = (el, f) => { el.style.left = pct(f.x); el.style.top = pct(f.y); el.style.width = pct(f.w); el.style.height = pct(f.h); };
    const setCamera = (z, cx = .5, cy = .5) => {
      const w = shot.clientWidth || 1000, h = shot.clientHeight || w * imgAspect, k = (h / w) / imgAspect;
      const zz = Math.max(z, k, 1), clamp = (v, lo) => Math.min(0, Math.max(lo, v));
      cam = { z: zz, tx: clamp(.5 - cx * zz, 1 - zz), ty: clamp(k / 2 - cy * zz, k - zz), k };
      shot.style.setProperty('--px', (w / 1440) + 'px'); shot.style.setProperty('--inv', String(1 / zz));
      camera.style.height = pct(1 / k);
      camera.style.transform = `translate(${pct(cam.tx)},${pct(cam.ty)}) scale(${zz})`;
    };
    // 桌面：推近到能看清文字，并让整个目标留在画面内（目标宽度不超过画框的 92%）。
    // 手机：截图整体太小，优先可读——固定约 3.2 倍；目标比画框宽时，对准它的起始处（标签和输入内容所在）。
    const focusZoom = f => narrow() ? 3.2 : Math.max(1, Math.min(1 / Math.max(f.w * 1.25, .38), .92 / Math.max(f.w, .01), 2.6));
    const zoomTo = f => { const z = focusZoom(f), cx = f.w * z > .9 ? f.x + .45 / z : f.x + f.w / 2; setCamera(z, cx, f.y + f.h / 2); };
    const onScreen = (x, y) => ({ x: cam.tx + x * cam.z, y: (cam.ty + y * cam.z) / cam.k });
    const showTip = f => {
      tip.textContent = f.tip; tip.hidden = false;
      const bottom = onScreen(f.x + f.w / 2, f.y + f.h), top = onScreen(f.x + f.w / 2, f.y);
      const x = Math.min(.97, Math.max(.03, bottom.x));
      const below = bottom.y < .7;
      const anchorY = below ? bottom.y : top.y;
      const shotH = shot.clientHeight || 0;
      const tipH = tip.offsetHeight || 0;
      const pad = 12;
      if (shotH > 0 && tipH > 0) {
        const spaceBelow = shotH - bottom.y * shotH - pad;
        const spaceAbove = top.y * shotH - pad;
        const placeBelow = below
          ? (spaceBelow >= tipH || spaceBelow >= spaceAbove)
          : (spaceAbove < tipH && spaceBelow > spaceAbove);
        const rawTop = placeBelow ? bottom.y * shotH + pad : top.y * shotH - tipH - pad;
        const maxTop = Math.max(pad, shotH - tipH - pad);
        const clampedTop = Math.min(maxTop, Math.max(pad, rawTop));
        tip.style.left = pct(x);
        tip.style.top = pct(clampedTop / shotH);
        tip.style.transform = `translate(-${Math.round(x * 100)}%, 0)`;
      } else {
        const y = Math.min(.92, Math.max(.08, anchorY));
        const placeBelow = below ? y < .72 : y < .22;
        tip.style.left = pct(x);
        tip.style.top = pct(placeBelow ? Math.min(.78, y) : Math.max(.22, y));
        tip.style.transform = `translate(-${Math.round(x * 100)}%, ${placeBelow ? '12px' : 'calc(-100% - 12px)'})`;
      }
    };
    const say = (text, ms = 2200) => { clearTimeout(hintTimer); hint.textContent = text; hint.hidden = !text; if (text) hintTimer = setTimeout(() => { hint.hidden = true; }, ms); };
    const playIconFor = label => label.startsWith('❚❚') ? '❚❚' : '▶';
    let currentPlayer = { label: playIdleLabel, pressed: false, status: '直接点亮起的位置，一步步跟着操作' };
    const syncPlayButton = () => {
      const { label, pressed } = currentPlayer;
      play.textContent = narrow() ? playIconFor(label) : label;
      play.setAttribute('aria-label', label.replace(/^(?:❚❚|▶)\s*/, '').trim());
      play.dataset.state = pressed ? 'playing' : 'idle';
    };
    const setPlayer = (label, pressed, status) => {
      currentPlayer = { label, pressed, status };
      syncPlayButton();
      playerState.textContent = status;
    };
    const mediaControls = () => { play.disabled = mediaFailed || (mediaLoading && !playing); replay.disabled = hotspot.disabled = mediaFailed || mediaLoading; next.disabled = mediaFailed || mediaLoading || finishing || !done.hidden; if (zoomBtn) zoomBtn.disabled = mediaFailed; };
    const idle = () => { playing = false; mediaControls(); setPlayer(playIdleLabel, false, mediaFailed ? '画面未能加载' : mediaLoading ? '正在加载画面…' : !done.hidden ? '本课已完成，可查看下方交接' : dismissedByEsc ? '已停止演示，点「播放演示」或切换步骤继续' : completed.has(step) ? '本步已完成，可继续点亮起位置或点「下一步」' : '直接点亮起的位置，一步步跟着操作'); };
    const loadImage = (element, src, r) => new Promise(resolve => {
      const epoch = loadEpoch, started = Date.now(); mediaLoading = true; mediaFailed = false; mediaError.hidden = true; mediaControls();
      if (!r?.paused) playerState.textContent = '正在加载画面…';
      if (element.getAttribute('src') !== src) element.src = src;
      let settled = false;
      const doneLoad = ok => { if (settled) return; settled = true; resolve(ok); };
      const check = () => {
        if (settled) return;
        if (epoch !== loadEpoch || r?.cancelled || element.getAttribute('src') !== src) { doneLoad(false); return; }
        if (element.complete || Date.now() - started >= 15000) {
          mediaLoading = false;
          const ok = element.complete && element.naturalWidth > 0;
          if (!ok) { stop(); playing = false; mediaFailed = true; mediaError.hidden = false; hotspot.hidden = spot.hidden = cursor.hidden = tip.hidden = true; clearValue(); }
          mediaControls();
          if (!playing) idle(); else playerState.textContent = r?.paused ? '已暂停' : '演示中…';
          doneLoad(ok); return;
        }
        schedule(check, 50, () => doneLoad(false));
      };
      check();
    });

    const setPaused = (r, paused) => {
      if (!r) return;
      r.paused = paused;
      if (!paused && Array.isArray(r.onResume) && r.onResume.length) {
        const waiters = r.onResume.splice(0, r.onResume.length);
        for (const wake of waiters) wake();
      }
    };
    // 暂停时挂起等待恢复（零空转定时器）；支持按播放倍速实时缩放，每次至少等一个计时周期，逐字输入才看得到。
    const wait = (r, ms, { scale = true } = {}) => new Promise(resolve => {
      let left = reduced ? Math.min(ms, 150) : ms;
      if (left <= 0) return resolve(true);
      const slice = Math.min(50, Math.max(10, left));
      let settled = false;
      const doneWait = ok => { if (settled) return; settled = true; resolve(ok); };
      const tick = () => {
        if (settled) return;
        if (r.cancelled) return doneWait(false);
        if (r.paused) {
          (r.onResume ||= []).push(() => {
            if (settled) return;
            if (r.cancelled) return doneWait(false);
            if (!r.paused) schedule(tick, slice, () => doneWait(false));
          });
          return;
        }
        const factor = scale && !reduced ? speedRate : 1;
        left -= slice * factor;
        if (typeof r.stepElapsed === 'number') r.stepElapsed += slice;
        if (left <= 0) return doneWait(true);
        schedule(tick, slice, () => doneWait(false));
      };
      if (r.paused) {
        (r.onResume ||= []).push(() => {
          if (settled) return;
          if (r.cancelled) return doneWait(false);
          if (!r.paused) schedule(tick, slice, () => doneWait(false));
        });
      } else {
        schedule(tick, slice, () => doneWait(false));
      }
    });
    const swap = async (src, r, { onSwap } = {}) => {
      const epoch = loadEpoch;
      if (img.getAttribute('src') === src && img.complete && img.naturalWidth > 0) return true;
      if (!await loadImage(imgNext, src, r) || epoch !== loadEpoch) return false;
      if (typeof imgNext.decode === 'function') await imgNext.decode().catch(() => {});
      if (epoch !== loadEpoch || r?.cancelled || !doc.defaultView || doc.defaultView.closed) return false;
      imgNext.hidden = false; void imgNext.offsetWidth; imgNext.style.opacity = '1';
      const ok = !r || await wait(r, 450); if (!ok || epoch !== loadEpoch) return false;
      img.src = src;
      if (typeof img.decode === 'function') await img.decode().catch(() => {});
      if (epoch !== loadEpoch || r?.cancelled) return false;
      onSwap?.();
      imgNext.style.opacity = '0'; imgNext.hidden = true; return true;
    };
    const clearValue = () => { valueBox.hidden = true; valueBox.textContent = ''; valueBox.className = 'shot-value'; };
    const hasVisibleValue = () => !valueBox.hidden && (Boolean(valueBox.textContent) || valueBox.classList.contains('check'));
    const preloadNext = i => {
      const nextSrc = i < frames.length - 1 ? frames[i + 1]?.src : resultSrc;
      const win = doc.defaultView;
      const Img = win?.Image;
      if (!win || win.closed || !nextSrc || !Img || nextSrc === preloadedSrc || nextSrc === img.getAttribute('src')) return;
      try {
        const pre = new Img(); pre.decoding = 'async'; pre.src = nextSrc;
        preloadedSrc = nextSrc;
        preloadedImg = pre;
      } catch {}
    };
    const hideTarget = ({ keepHotspot = false, keepValue = false } = {}) => {
      shot.removeAttribute('data-dim'); shot.removeAttribute('data-practice');
      if (!keepHotspot) hotspot.hidden = true;
      spot.hidden = true; tip.hidden = true; cursor.hidden = true;
      if (!keepValue) clearValue();
    };
    const revealTarget = (f, practice) => {
      clearValue();
      place(spot, f); place(hotspot, f); place(valueBox, f);
      hotspot.setAttribute('aria-label', f.tip);
      spot.hidden = false; hotspot.hidden = false;
      shot.setAttribute('data-dim', '');
      if (practice) shot.setAttribute('data-practice', ''); else shot.removeAttribute('data-practice');
    };
    const showFrame = async (i, r, { crossfade = false, keepHotspot = false, keepValue = false } = {}) => {
      target = frames[i];
      hideTarget({ keepHotspot, keepValue });
      const sameSrc = img.getAttribute('src') === target.src && img.complete && img.naturalWidth > 0;
      const hasPrev = Boolean(img.getAttribute('src')) && img.complete && img.naturalWidth > 0;
      const didSwap = !sameSrc && crossfade && hasPrev;
      const ok = sameSrc ? true : (didSwap ? await swap(target.src, r, { onSwap: keepValue ? clearValue : undefined }) : await loadImage(img, target.src, r));
      if (!ok || r?.cancelled) return false;
      if (!sameSrc && !didSwap && typeof img.decode === 'function') await img.decode().catch(() => {});
      if (r?.cancelled || !doc.defaultView || doc.defaultView.closed) return false;
      if (keepValue && !sameSrc && !didSwap) clearValue();
      preloadNext(i);
      return true;
    };
    const moveCursor = (x, y) => { cursorAt = { x, y }; cursor.style.left = pct(x); cursor.style.top = pct(y); };
    const perform = async (r, f) => {
      cursor.hidden = false; moveCursor(f.x + Math.min(f.w * .5, .03), f.y + f.h * .55);
      if (r && !await wait(r, 600)) return false;
      cursor.classList.remove('click'); void cursor.offsetWidth; cursor.classList.add('click');
      if (f.kind === 'check') { valueBox.className = 'shot-value check'; valueBox.hidden = false; }
      if (f.kind === 'type' || f.kind === 'select') {
        valueBox.hidden = false; valueBox.textContent = '';
        if (f.kind === 'select' || !r) valueBox.textContent = f.value;
        else { const per = Math.max(10, Math.min(40, Math.floor(900 / Math.max(1, f.value.length)))); for (const ch of f.value) { valueBox.textContent += ch; if (!await wait(r, per)) return false; } }
      }
      return !r || wait(r, 450);
    };
    const markStep = () => {
      panels.forEach((p, k) => { p.hidden = k !== step; });
      rail.forEach((b, k) => { if (k === step) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current'); });
      const activeBtn = rail[step], railBox = activeBtn?.closest?.('.showcase-rail');
      if (railBox && activeBtn && railBox.clientHeight > 0) {
        const boxRect = railBox.getBoundingClientRect(), btnRect = activeBtn.getBoundingClientRect();
        const relTop = btnRect.top - boxRect.top + railBox.scrollTop, relBottom = relTop + btnRect.height;
        let nextTop = null;
        if (relTop < railBox.scrollTop + 4) nextTop = Math.max(0, relTop - 4);
        else if (relBottom > railBox.scrollTop + railBox.clientHeight - 4) nextTop = Math.max(0, relBottom - railBox.clientHeight + 4);
        if (nextTop !== null) {
          if (typeof railBox.scrollTo === 'function') railBox.scrollTo({ top: nextTop, behavior: reduced ? 'instant' : 'smooth' });
          else railBox.scrollTop = nextTop;
        }
      }
      prev.disabled = step === 0; next.disabled = false; next.classList.remove('ready'); next.textContent = '下一步';
      $('[data-step-status]').textContent = `第 ${step + 1} 步 / 共 ${frames.length} 步`;
    };
    const complete = () => { completed.add(step); rail[step]?.classList.add('done'); next.classList.add('ready'); shot.removeAttribute('data-practice'); if (step === frames.length - 1) next.textContent = '看结果'; };
    const finish = async (r, { keepValue = false } = {}) => {
      if (finishing) return;
      finishing = true;
      next.disabled = true;
      const finishEpoch = loadEpoch;
      hideTarget({ keepValue });
      setCamera(1);
      const ok = await swap(resultSrc, r, { onSwap: keepValue ? clearValue : undefined });
      if (finishEpoch === loadEpoch) finishing = false;
      if (!ok || finishEpoch !== loadEpoch || r?.cancelled) {
        if (finishEpoch === loadEpoch) mediaControls();
        return;
      }
      clearValue();
      done.hidden = false; next.disabled = true; next.textContent = '已完成'; playerState.textContent = '本课已完成，可查看下方交接';
      const saved = markLessonCompleted(lessonId);
      if (progressNote) {
        progressNote.textContent = saved ? '已学 ✓ · 已记录学习进度' : '已学 ✓ · 本次学习已完成';
        progressNote.hidden = false;
      }
      if (!isLightboxOpen()) done.querySelector('h2,[data-done-title]')?.focus({ preventScroll: true });
    };
    const stop = () => {
      loadEpoch++;
      finishing = false;
      mediaLoading = false;
      pausedByLightbox = false;
      if (run) {
        const oldRun = run;
        oldRun.cancelled = true;
        run = null;
        if (Array.isArray(oldRun.onResume) && oldRun.onResume.length) {
          const waiters = oldRun.onResume.splice(0, oldRun.onResume.length);
          for (const wake of waiters) wake();
        }
      }
      clearActiveTimers();
      imgNext.style.opacity = '0'; imgNext.hidden = true;
      cursor.classList.remove('click');
    };
    // 练习：先确保新画面完全呈现，再亮起高光并推近到操作位置，避免高光先于弹窗/容器出现。
    const go = (i, user, { crossfade = false, keepValue = false } = {}) => {
      dismissedByEsc = false;
      stop(); step = Math.max(0, Math.min(frames.length - 1, i)); markStep();
      done.hidden = true; say(''); completed.delete(step); rail[step]?.classList.remove('done');
      hideTarget({ keepValue }); setCamera(1);
      // 透明交互热区提前就位（图片加载中仍由 mediaControls 禁用），避免键盘切步后 280ms 内无法聚焦热点。
      place(hotspot, frames[step]); hotspot.setAttribute('aria-label', frames[step].tip); hotspot.hidden = false;
      const r = run = { cancelled: false, paused: false };
      showFrame(step, r, { crossfade, keepHotspot: true, keepValue })
        .then(ok => ok && wait(r, crossfade ? 220 : 280))
        .then(ok => {
          if (!ok || run !== r) return false;
          revealTarget(target, true);
          zoomTo(target);
          return wait(r, 750);
        })
        .then(ok => { if (ok && run === r) { showTip(target); run = null; } });
      idle();
      if (user && narrow()) $('[data-stage]')?.scrollIntoView?.({ block: 'start' });
    };
    const demoStep = async (r, { keepValue = false } = {}) => {
      const f = frames[step];
      r.stepElapsed = 0;
      setCamera(1);
      if (!await showFrame(step, r, { crossfade: true, keepValue })) return false;
      if (!await wait(r, 250)) return false;
      revealTarget(f, false);
      cursor.hidden = false; moveCursor(cursorAt.x, cursorAt.y);
      zoomTo(f); if (!await wait(r, 650)) return false;
      showTip(f);
      if (!await perform(r, f)) return false;
      if (!reduced) {
        const remain = Math.max(0, MIN_STEP_MS - (r.stepElapsed || 0));
        if (remain > 0 && !await wait(r, remain, { scale: false })) return false;
      }
      complete(); return true;
    };
    const playAll = async () => {
      dismissedByEsc = false;
      if (!done.hidden) {
        step = 0;
        completed.clear();
        rail.forEach(b => b.classList.remove('done'));
        markStep();
        if (progressNote) progressNote.hidden = true;
      }
      const r = run = { cancelled: false, paused: false }; playing = true; setPlayer('❚❚ 暂停', true, '演示中…');
      done.hidden = true; completed.delete(step); rail[step]?.classList.remove('done');
      let carry = false;
      for (;;) {
        if (!await demoStep(r, { keepValue: carry })) return;
        carry = hasVisibleValue();
        if (step === frames.length - 1) { await finish(r, { keepValue: carry }); break; }
        if (!await wait(r, 250)) return;
        hideTarget({ keepValue: carry }); setCamera(1); if (!await wait(r, 280)) return;
        step++; markStep(); completed.delete(step); rail[step]?.classList.remove('done');
      }
      if (run === r) { run = null; idle(); }
    };

    play.addEventListener('click', () => {
      if (!playing || !run) { stop(); void playAll(); return; }
      pausedByLightbox = false;
      setPaused(run, !run.paused);
      setPlayer(run.paused ? '▶ 继续' : '❚❚ 暂停', true, run.paused ? '已暂停' : '演示中…');
    });
    replay.addEventListener('click', async () => {
      dismissedByEsc = false;
      stop(); done.hidden = true; completed.delete(step); rail[step]?.classList.remove('done'); markStep();
      const r = run = { cancelled: false, paused: false }; playing = true; setPlayer('❚❚ 暂停', true, '演示中…');
      if (await demoStep(r) && run === r) { run = null; idle(); }
    });
    hotspot.addEventListener('click', async event => {
      event.stopPropagation(); if (completed.has(step) || playing) return;
      stop();
      clearValue();
      const r = run = { cancelled: false, paused: false };
      const currentStep = step, f = frames[currentStep];
      place(valueBox, f);
      complete();
      zoomTo(f); showTip(f);
      cursor.hidden = false; moveCursor(f.x + Math.min(f.w * .5, .03), f.y + f.h * .55);
      cursor.classList.remove('click'); void cursor.offsetWidth; cursor.classList.add('click');
      if (f.kind === 'check') { valueBox.className = 'shot-value check'; valueBox.hidden = false; }
      if (f.kind === 'type' || f.kind === 'select') { valueBox.hidden = false; valueBox.textContent = f.value; }
      const holdMs = (f.kind === 'type' || f.kind === 'select') ? 450 : 300;
      if (!await wait(r, holdMs) || run !== r) return;
      const carry = hasVisibleValue();
      if (currentStep === frames.length - 1) {
        await finish(r, { keepValue: carry });
        if (run === r) { run = null; idle(); }
      } else {
        go(currentStep + 1, false, { crossfade: true, keepValue: carry });
      }
    });
    shot.addEventListener('click', () => { $('[data-stage]')?.focus?.({ preventScroll: true }); if (!completed.has(step) && !playing && done.hidden && !dismissedByEsc) say('点击亮起的位置'); });
    $$('[data-choice]').forEach(b => b.addEventListener('click', () => {
      const group = b.parentElement, reply = group.parentElement.querySelector('[data-choice-reply]'), right = b.hasAttribute('data-correct');
      [...group.children].forEach(x => x.classList.remove('right', 'wrong')); b.classList.add(right ? 'right' : 'wrong');
      reply.hidden = false; reply.textContent = b.dataset.reply;
    }));
    rail.forEach((b, i) => b.addEventListener('click', () => go(i, true)));
    prev.addEventListener('click', () => go(step - 1, true, { crossfade: true }));
    next.addEventListener('click', () => {
      const carry = completed.has(step) && hasVisibleValue();
      if (step === frames.length - 1) { stop(); if (!completed.has(step)) complete(); idle(); void finish(null, { keepValue: carry }); return; }
      if (!completed.has(step)) complete();
      go(step + 1, true, { crossfade: true, keepValue: carry });
      if (isStandalone) panels[step]?.querySelector('h2')?.focus({ preventScroll: true });
    });
    $('[data-lesson-restart]')?.addEventListener('click', () => { dismissedByEsc = false; completed.clear(); rail.forEach(b => b.classList.remove('done')); if (progressNote) progressNote.hidden = true; go(0); if (isStandalone) lesson.scrollIntoView?.({ block: 'start' }); });
    $('[data-media-reload]')?.addEventListener('click', () => globalThis.location.reload());
    let lbIndex = 0;
    const getLightboxState = (idx = lbIndex) => {
      if (idx >= frames.length) {
        const doneTitle = done.querySelector('h2,[data-done-title]')?.textContent?.trim() || '完成结果';
        const doneDesc = done.querySelector('p')?.textContent?.trim() || '';
        return {
          stepLabel: '完成结果',
          title: doneTitle,
          desc: doneDesc,
          src: resultSrc,
          frame: null,
          canPrev: frames.length > 0,
          canNext: false,
          nextLabel: '已完成',
        };
      }
      const safeIdx = Math.max(0, idx);
      const panel = panels[safeIdx];
      const title = panel?.querySelector('h2,[data-panel-title]')?.textContent?.trim() || `第 ${safeIdx + 1} 步`;
      const desc = panel?.querySelector('.lesson-facts dd')?.textContent?.trim() || frames[safeIdx]?.tip || '';
      return {
        stepLabel: `第 ${safeIdx + 1} 步 / 共 ${frames.length} 步`,
        title,
        desc,
        src: frames[safeIdx].src,
        frame: frames[safeIdx],
        canPrev: safeIdx > 0,
        canNext: true,
        nextLabel: safeIdx === frames.length - 1 ? '看结果' : '下一步',
      };
    };
    const lightboxOwner = {
      getLightboxState,
      lightboxStep: delta => {
        const nextIdx = lbIndex + delta;
        if (nextIdx < 0 || nextIdx > frames.length) return;
        lbIndex = nextIdx;
        renderLightbox(getLightboxState(lbIndex));
      },
      onLightboxClose: restoreFocus => {
        const wasPausedByLightbox = pausedByLightbox;
        pausedByLightbox = false;
        if (!wasPausedByLightbox || !restoreFocus || !isVisible(lesson)) return;
        if (playing && run && run.paused) {
          setPaused(run, false);
          setPlayer('❚❚ 暂停', true, '演示中…');
        }
      },
    };
    zoomBtn?.addEventListener('click', () => {
      if (mediaFailed) return;
      lbIndex = done.hidden ? step : frames.length;
      if (playing && run && !run.paused) {
        setPaused(run, true);
        pausedByLightbox = true;
        setPlayer('▶ 继续', true, '已暂停');
      } else {
        pausedByLightbox = false;
      }
      openLightbox(lightboxOwner, zoomBtn);
    });
    const isEditable = el => !!el?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])');
    const isNativeControl = el => !!el?.closest?.('button,a,summary,input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="tab"]');
    const onKeydown = event => {
      if (event.isComposing || isLightboxOpen() || !isVisible(lesson) || event.metaKey || event.ctrlKey || event.altKey || isEditable(event.target)) return;
      if (event.target?.closest?.('[role="tablist"]')) return;
      if (event.key === 'Escape') {
        if (playing) {
          event.preventDefault();
          if (run && !run.paused) {
            setPaused(run, true);
            setPlayer('▶ 继续', true, '已暂停');
          } else {
            stop();
            hideTarget();
            setCamera(1);
            if (done.hidden && img.getAttribute('src') !== frames[step].src) {
              dismissedByEsc = false;
              go(step);
            } else {
              dismissedByEsc = true;
              idle();
            }
          }
        }
        return;
      }
      if (isNativeControl(event.target)) return;
      if (event.key === 'r' || event.key === 'R') {
        if (!replay.disabled) { event.preventDefault(); replay.click(); }
        return;
      }
      if (event.key === 'ArrowLeft') {
        if (!prev.disabled) { event.preventDefault(); prev.click(); }
        return;
      }
      if (event.key === 'ArrowRight') {
        if (!next.disabled) { event.preventDefault(); next.click(); }
        return;
      }
      if (event.key === ' ' || event.code === 'Space') {
        const insideLesson = !isStandalone || !event.target || event.target === doc.body || event.target === doc.documentElement ? (doc.activeElement === lesson || lesson.contains(doc.activeElement)) : lesson.contains(event.target);
        if (insideLesson && !play.disabled) { event.preventDefault(); play.click(); }
      }
    };
    if (!isStandalone) lesson.addEventListener('keydown', onKeydown);
    const refresh = () => {
      syncPlayButton();
      if (!mediaFailed && !mediaLoading && !playing && !run && !finishing && (!img.complete || !img.naturalWidth || (done.hidden && img.getAttribute('src') !== frames[step].src))) {
        clearValue();
        go(step);
      } else if (!mediaFailed && !mediaLoading && !playing && !run && !finishing && !dismissedByEsc && done.hidden && spot.hidden) {
        target = frames[step];
        revealTarget(target, !completed.has(step));
        zoomTo(target);
        showTip(target);
      } else if (cam.z > 1 && done.hidden) {
        zoomTo(target);
        if (!tip.hidden) showTip(target);
      } else setCamera(1);
    };
    controllers.set(lesson, { pause: () => { stop(); hideTarget(); setCamera(1); clearTimeout(hintTimer); idle(); }, refresh, syncPlayButton, onKeydown, setSpeed: applySpeed });
    go(0);
  };
  // Hidden courses and embedded showcases must not load images or run animations. Search can expose several pages;
  // use the viewport observer so only the one being read is initialized.
  const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && isVisible(entry.target)) { mount(entry.target); controllers.get(entry.target)?.refresh(); }
      else controllers.get(entry.target)?.pause();
    }
  }, { rootMargin: '250px 0px' }) : null;
  for (const unit of units) observer?.observe(unit);
  for (const showcase of doc.querySelectorAll('[data-lesson-showcase]')) {
    const tabs = [...showcase.querySelectorAll('[data-showcase-tab]')];
    const panes = [...showcase.querySelectorAll('[data-showcase-pane]')];
    const headSpeedBtn = showcase.querySelector('.showcase-head [data-speed]');
    if (headSpeedBtn) {
      let scRate = Number(headSpeedBtn.dataset.rate) || 1;
      syncSpeedBtn(headSpeedBtn, scRate);
      headSpeedBtn.addEventListener('click', () => {
        scRate = nextSpeed(scRate);
        syncSpeedBtn(headSpeedBtn, scRate);
        for (const pane of panes) controllers.get(pane)?.setSpeed?.(scRate);
      });
    }
    showcase.addEventListener('keydown', event => {
      if (isLightboxOpen() || event.target?.closest?.('[data-showcase-pane]') || event.target?.closest?.('[role="tablist"]')) return;
      const activePane = panes.find(pane => !pane.hidden);
      if (activePane && isVisible(activePane)) {
        mount(activePane);
        controllers.get(activePane)?.onKeydown?.(event);
      }
    });
    if (tabs.length < 2) continue;
    const activateTab = (index, moveFocus = false) => {
      const nextIdx = (index + tabs.length) % tabs.length;
      tabs.forEach((t, k) => {
        const active = k === nextIdx;
        t.setAttribute('aria-selected', active ? 'true' : 'false');
        t.tabIndex = active ? 0 : -1;
      });
      panes.forEach((pane, k) => {
        if (k === nextIdx) {
          pane.hidden = false;
          if (isVisible(pane)) { mount(pane); controllers.get(pane)?.refresh(); }
        } else {
          pane.hidden = true;
          controllers.get(pane)?.pause();
        }
      });
      if (moveFocus) tabs[nextIdx]?.focus();
    };
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => activateTab(index, false));
      tab.addEventListener('keydown', event => {
        if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); activateTab(index + 1, true); }
        else if (event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); activateTab(index - 1, true); }
        else if (event.key === 'Home') { event.preventDefault(); event.stopPropagation(); activateTab(0, true); }
        else if (event.key === 'End') { event.preventDefault(); event.stopPropagation(); activateTab(tabs.length - 1, true); }
      });
    });
  }
  const standaloneLessons = units.filter(el => el.hasAttribute('data-lesson'));
  const isDocEditable = el => !!el?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])');
  doc.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented || isLightboxOpen() || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isDocEditable(event.target) || isDocEditable(doc.activeElement)) return;
    if (event.target?.closest?.('[role="tablist"]') || event.target?.closest?.('[data-lesson-showcase]')) return;
    if (!['ArrowLeft', 'ArrowRight', ' ', 'r', 'R', 'Escape'].includes(event.key) && event.code !== 'Space') return;
    const visibleStandalone = standaloneLessons.filter(el => isVisible(el));
    if (visibleStandalone.length !== 1) return;
    const activeLesson = visibleStandalone[0];
    mount(activeLesson);
    controllers.get(activeLesson)?.onKeydown?.(event);
  });
  const changed = () => {
    closeLightbox(false);
    for (const unit of units) {
      if (!isVisible(unit)) controllers.get(unit)?.pause();
      else if (!observer) { mount(unit); controllers.get(unit)?.refresh(); }
      else { observer.unobserve(unit); observer.observe(unit); }
    }
  };
  globalThis.addEventListener?.('hashchange', changed);
  globalThis.addEventListener?.('manual-pagechange', changed);
  doc.getElementById('q')?.addEventListener('input', changed);
  syncCompletedUI();
  changed();
}

export const lessonRuntime = `(${lessonMain.toString()})(document);`;
