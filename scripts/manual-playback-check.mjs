#!/usr/bin/env node
/**
 * 在真实浏览器里核验一门课程或嵌入式图示动画剧场的播放（只读，不连接业务库）：
 *
 *   npm run dev:mist                                   # 提供 /manual/
 *   node scripts/manual-playback-check.mjs tutorial-settlement [--out /tmp/manual-check] [--register]
 *   node scripts/manual-playback-check.mjs --showcase [role-logistics] [--out /tmp/manual-check]
 *
 * 逐项检查：宽屏/窄屏、明/暗配色下图片实际加载；每步热点在画面内；演示从第一步自动播到结果；
 * 练习点热点逐步完成；键盘（Tab/Enter/Space/Arrow/Escape）可操作；目录链接、相对 .md 死链与搜索；
 * 单张图片失败时显示重载并可恢复；嵌入式 .lesson-showcase 在 1440px 亮/暗与 390px 窄屏下的回放与触控靶；
 * 控制台无脚本错误。输出 JSON 报告与截图，供人工目视复核。脚本通过 ≠ 员工验收。
 * --register：全部通过、且播放器与课程源码已提交时，把 verification.playback 写回课程（提交号、内容摘要、时间）。
 * 只在人工看过截图后使用；员工认可（verification.employee）只能按实际培训结果另行登记。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readLessonCatalog } from './manual-catalog.mjs';
import { isCliEntry } from './lib/acceptance-selfcheck.mjs';

export const REGISTER_SHARED_SOURCES = [
  'scripts/manual-lesson.mjs',
  'scripts/manual-media.mjs',
  'scripts/manual-sop.mjs',
  'scripts/manual-embeds.mjs',
  'scripts/manual-navigation.mjs',
  'scripts/manual-catalog.mjs',
  'scripts/manual-site.ts',
  'scripts/wiki-build.mjs',
  'scripts/wiki-lib.mjs',
  'wiki/roles',
];

/** 依据课程步数选择用于验证图片加载失败恢复的步骤下标（兼容 1 步、2 步及多步课程）。 */
export function pickMediaFailureStep(stepCount) {
  const n = Number(stepCount);
  if (!Number.isFinite(n) || n <= 1) return 0;
  return Math.min(2, n - 1);
}

/** 识别页面内指向本地/相对 .md 文件的死链（允许外链与页内锚点）。 */
export function findRelativeMdLinks(hrefs) {
  return [...new Set(
    (hrefs || [])
      .map(href => String(href || '').trim())
      .filter(href => href && !/^(?:https?:|mailto:|#)/i.test(href) && /\.md(?:$|[?#])/i.test(href))
  )];
}

/** 解析命令行参数，兼容单课模式与 --showcase 嵌入式剧场自检模式。 */
export function parsePlaybackArgs(argv = process.argv.slice(2)) {
  let lessonId = '';
  let showcaseTarget = '';
  let base = 'http://127.0.0.1:3001/manual/';
  let out = '';
  let doRegister = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--base') { base = argv[++i] || base; continue; }
    if (arg === '--out') { out = argv[++i] || out; continue; }
    if (arg === '--register') { doRegister = true; continue; }
    if (arg === '--showcase') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { showcaseTarget = next.replace(/^#/, ''); i++; }
      else showcaseTarget = showcaseTarget || 'role-logistics';
      continue;
    }
    if (!arg.startsWith('--') && !lessonId) {
      lessonId = arg.replace(/^#/, '');
    }
  }
  if (!lessonId && !showcaseTarget) {
    throw new Error('用法：node scripts/manual-playback-check.mjs <课程ID> [--out 目录] [--base http://127.0.0.1:3001/manual/] [--showcase [章节ID]]');
  }
  if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(base)) {
    throw new Error('只核验本机提供的手册页面');
  }
  if (doRegister && !lessonId) {
    throw new Error('--register 需要指定具体课程 ID');
  }
  const slug = lessonId || `showcase-${showcaseTarget}`;
  return {
    lessonId,
    showcaseTarget,
    base,
    out: out || path.join(process.env.TMPDIR || '/tmp', 'manual-check', slug),
    doRegister,
  };
}

export async function runPlaybackCheck(argv = process.argv.slice(2)) {
  const { lessonId, showcaseTarget, base: BASE, out: OUT, doRegister } = parsePlaybackArgs(argv);
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  fs.mkdirSync(OUT, { recursive: true });

  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' · ' + detail : ''}`); };
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch(executablePath ? { executablePath } : {});

  async function openHash(targetId, { width, height, colorScheme = 'light', block } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, locale: 'zh-CN', deviceScaleFactor: 1 });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && !(block && /Failed to load resource/.test(m.text()))) errors.push(m.text()); });
    if (block) await page.route(block, route => route.abort());
    await page.goto(BASE + '#' + targetId);
    const root = page.locator(`[id="${targetId}"]`);
    await root.waitFor({ state: 'visible', timeout: 15000 });
    return { context, page, errors, root };
  }
  const imageReady = container => container.locator('[data-img]').evaluate(img => img.complete && img.naturalWidth > 0 ? img.getAttribute('src') : null);
  const waitImage = async (container, timeout = 10000) => {
    const end = Date.now() + timeout;
    let src = null;
    while (Date.now() < end && !(src = await imageReady(container))) await new Promise(r => setTimeout(r, 150));
    await container.locator('[data-play]:not([disabled])').waitFor({ timeout: 5000 }).catch(() => {});
    return src;
  };
  const checkLinks = async (page, prefix = '目录') => {
    const anchors = await page.$$eval('a[href^="#"]', links => links.map(a => decodeURIComponent(a.getAttribute('href').slice(1))).filter(Boolean));
    const missing = await page.evaluate(ids => ids.filter(id => !document.getElementById(id)), [...new Set(anchors)]);
    check(`${prefix} · 页内链接都有目标`, missing.length === 0, missing.join('、'));
    const allHrefs = await page.$$eval('a[href]', links => links.map(a => a.getAttribute('href') || ''));
    const deadMd = findRelativeMdLinks(allHrefs);
    check(`${prefix} · 无相对 .md 死链`, deadMd.length === 0, deadMd.join('、'));
  };

  try {
    if (lessonId) {
      let totalSteps = 0;
      // 1. 宽屏亮色：逐步画面与热点
      {
        const { context, page, errors, root } = await openHash(lessonId, { width: 1440, height: 900 });
        const steps = await root.locator('[data-step]').count();
        totalSteps = steps;
        check('宽屏 · 课程打开并列出步骤', steps > 0, `${steps} 步`);
        for (let i = 0; i < steps; i++) {
          await root.locator(`[data-step="${i}"]`).click();
          const src = await waitImage(root);
          await page.waitForTimeout(1500); // 等镜头推近动画结束再量热点
          const hot = await root.locator('[data-hotspot]').boundingBox(), shot = await root.locator('[data-shot]').boundingBox();
          const inside = hot && shot && hot.x >= shot.x - 1 && hot.y >= shot.y - 1 && hot.x + hot.width <= shot.x + shot.width + 1 && hot.y + hot.height <= shot.y + shot.height + 1;
          check(`宽屏 · 第 ${i + 1} 步画面加载且热点在画面内`, src?.includes(`/${String(i + 1).padStart(2, '0')}.webp`) && inside, src || '图片未加载');
        }
        await root.locator('[data-step="0"]').click(); await waitImage(root);
        await page.screenshot({ path: path.join(OUT, 'wide-light-step1.png') });

        // 2. 演示：从第一步自动播到结果
        const started = Date.now();
        await root.locator('[data-play]').click();
        await root.locator('[data-lesson-done]').waitFor({ state: 'visible', timeout: steps * 12000 });
        const resultSrc = await waitImage(root);
        check('演示 · 自动播放到结果画面', resultSrc?.includes('/result.webp'), `${((Date.now() - started) / 1000).toFixed(1)} 秒`);
        check('演示 · 显示本课已完成', (await root.locator('[data-player-state]').textContent())?.includes('本课已完成'));
        await page.screenshot({ path: path.join(OUT, 'wide-light-result.png') });

        // 3. 练习：画面外点击只提示；点热点完成并前进
        await root.locator('[data-lesson-restart]').click().catch(() => root.locator('[data-step="0"]').click());
        await root.locator('[data-step="0"]').click(); await waitImage(root);
        await root.locator('[data-shot]').scrollIntoViewIfNeeded(); await page.waitForTimeout(1500);
        const box = await root.locator('[data-shot]').boundingBox();
        const hot0 = await root.locator('[data-hotspot]').boundingBox();
        const corners = [[box.x + 6, box.y + 6], [box.x + box.width - 6, box.y + 6], [box.x + 6, box.y + box.height - 6], [box.x + box.width - 6, box.y + box.height - 6]];
        const onShot = [];
        for (const point of corners) if (await page.evaluate(([x, y]) => { const hit = document.elementFromPoint(x, y); return !!hit?.closest('[data-shot]') && !hit.closest('[data-hotspot]'); }, point)) onShot.push(point);
        const far = onShot.sort((a, b) => Math.hypot(b[0] - hot0.x, b[1] - hot0.y) - Math.hypot(a[0] - hot0.x, a[1] - hot0.y))[0] || corners[3];
        await page.mouse.click(far[0], far[1]);
        const hint = await root.locator('[data-hint]').textContent(), step0 = await root.locator('[data-step="0"]').getAttribute('class');
        check('练习 · 点错位置只提示', hint?.includes('点击亮起的位置') && !step0?.split(' ').includes('done'), `${hint} · ${step0}`);
        for (let i = 0; i < steps; i++) {
          await root.locator(`[data-step="${i}"]`).click(); await waitImage(root);
          await root.locator('[data-hotspot]').click(); await page.waitForTimeout(150);
          const done = await root.locator(`[data-step="${i}"]`).evaluate(el => el.classList.contains('done'));
          if (!done) { check(`练习 · 第 ${i + 1} 步点热点后完成`, false); }
        }
        check('练习 · 每步点亮起位置后完成', results.every(r => !r.name.startsWith('练习 · 第')));

        // 4. 键盘：Tab 到播放键、Enter 切换；热点 Space 完成
        await root.locator('[data-step="0"]').click(); await waitImage(root);
        await root.locator('[data-play]').focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(300);
        const playing = await root.locator('[data-play]').getAttribute('aria-label');
        await page.keyboard.press('Enter'); await page.waitForTimeout(200);
        const paused = await root.locator('[data-play]').getAttribute('aria-label');
        check('键盘 · 播放键可用 Enter 播放与暂停', playing === '暂停' && paused === '继续', `${playing} → ${paused}`);
        const kbStep = steps > 1 ? 1 : 0;
        await root.locator(`[data-step="${kbStep}"]`).focus(); await page.keyboard.press('Enter'); await waitImage(root);
        await root.locator('[data-hotspot]').focus(); await page.keyboard.press('Space'); await page.waitForTimeout(200);
        check('键盘 · 热点可聚焦并用 Space 完成', await root.locator(`[data-step="${kbStep}"]`).evaluate(el => el.classList.contains('done')));

        // 5. 目录链接、.md 死链与搜索
        await checkLinks(page, '目录');
        const title = (await root.locator('h1, h2').first().textContent())?.trim();
        await page.fill('#q', title); await page.waitForTimeout(200);
        check('搜索 · 按课程名能找到本课', await root.isVisible(), title);
        await page.fill('#q', '这串不会出现的词zzz'); await page.waitForTimeout(200);
        check('搜索 · 无结果时给出提示', await page.locator('#no-hit').isVisible());
        await page.fill('#q', ''); await page.waitForTimeout(200);
        check('无脚本错误（宽屏）', errors.length === 0, errors.join('；') || title);
        await context.close();
      }

      // 6. 窄屏 + 暗色
      for (const [label, colorScheme] of [['窄屏亮色', 'light'], ['窄屏暗色', 'dark']]) {
        const { context, page, errors, root } = await openHash(lessonId, { width: 390, height: 844, colorScheme });
        const src = await waitImage(root);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        const shot = await root.locator('[data-shot]').boundingBox();
        check(`${label} · 图片加载、无横向滚动、画面在视口内`, !!src && overflow <= 1 && shot && shot.x >= -1 && shot.x + shot.width <= 391, `溢出 ${overflow}px`);
        const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        const dark = (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark' && bg !== 'rgb(255, 255, 255)';
        check(`${label} · 页面配色跟随深浅色`, colorScheme === 'dark' ? dark : bg === 'rgb(255, 255, 255)', bg);
        const playIdleText = (await root.locator('[data-play]').textContent())?.trim();
        await root.locator('[data-play]').click(); await page.waitForTimeout(250);
        const playActiveText = (await root.locator('[data-play]').textContent())?.trim();
        await root.locator('[data-play]').click(); await page.waitForTimeout(150);
        check(`${label} · 播放按钮图标区分清楚（▶ / ❚❚）`, playIdleText === '▶' && playActiveText === '❚❚', `${playIdleText} → ${playActiveText}`);
        await page.screenshot({ path: path.join(OUT, `${colorScheme === 'dark' ? 'narrow-dark' : 'narrow-light'}.png`), fullPage: false });
        check(`无脚本错误（${label}）`, errors.length === 0, errors.join('；'));
        await context.close();
      }
      {
        const { context, page, root } = await openHash(lessonId, { width: 1440, height: 900, colorScheme: 'dark' });
        await waitImage(root); await page.screenshot({ path: path.join(OUT, 'wide-dark.png') });
        await context.close();
      }

      // 7. 图片失败与重载（兼容任意步数课程）
      {
        const failStep = pickMediaFailureStep(totalSteps);
        const failFile = `${String(failStep + 1).padStart(2, '0')}.webp`;
        const failPattern = new RegExp(`/${failFile}$`);
        let fail = true;
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', locale: 'zh-CN', deviceScaleFactor: 1 });
        const page = await context.newPage();
        await page.route(failPattern, route => fail ? route.abort() : route.continue());
        await page.goto(BASE + '#' + lessonId);
        const root = page.locator(`[id="${lessonId}"]`);
        await root.waitFor({ state: 'visible', timeout: 15000 });
        if (failStep > 0) await root.locator(`[data-step="${failStep}"]`).click();
        await root.locator('[data-media-error]').waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
        const shown = await root.locator('[data-media-error]').isVisible();
        check(`图片失败（${failFile}）· 显示错误且不能前进`, shown && await root.locator('[data-lesson-next]').isDisabled());
        await page.screenshot({ path: path.join(OUT, 'media-error.png') });
        fail = false;
        await Promise.all([
          page.waitForEvent('load', { timeout: 15000 }),
          root.locator('[data-media-reload]').click(),
        ]);
        const again = page.locator(`[id="${lessonId}"]`);
        await again.waitFor({ state: 'visible', timeout: 15000 });
        if (failStep > 0) await again.locator(`[data-step="${failStep}"]`).click();
        const reloadedSrc = await waitImage(again, 15000);
        const errorHidden = await again.locator('[data-media-error]').isHidden();
        check(`图片失败（${failFile}）· 重新加载后恢复`, !!reloadedSrc && reloadedSrc.includes(`/${failFile}`) && errorHidden, reloadedSrc || '图片未加载');
        await context.close();
      }
    }

    if (showcaseTarget) {
      // 嵌入式 .lesson-showcase：1440px 亮/暗 + 390px 窄屏回放与无障碍自检
      for (const [label, width, height, colorScheme] of [
        ['剧场宽屏亮色', 1440, 900, 'light'],
        ['剧场宽屏暗色', 1440, 900, 'dark'],
        ['剧场窄屏亮色', 390, 844, 'light'],
        ['剧场窄屏暗色', 390, 844, 'dark'],
      ]) {
        const { context, page, errors, root } = await openHash(showcaseTarget, { width, height, colorScheme });
        const showcase = root.locator('[data-lesson-showcase]').first();
        await showcase.waitFor({ state: 'visible', timeout: 15000 });
        const activePane = showcase.locator('[data-showcase-pane]:not([hidden])').first();
        await activePane.locator('[data-shot]').scrollIntoViewIfNeeded();
        const src = await waitImage(activePane);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        check(`${label}（#${showcaseTarget}）· 剧场画面加载且无横向滚动`, !!src && overflow <= 1, `溢出 ${overflow}px · ${src || '未加载'}`);

        if (width >= 1000 && colorScheme === 'light') {
          await checkLinks(page, `剧场（#${showcaseTarget}）`);
          const tabCount = await showcase.locator('[data-showcase-tab]').count();
          if (tabCount >= 2) {
            await showcase.locator('[data-showcase-tab="0"]').focus();
            await page.keyboard.press('ArrowRight');
            await page.waitForTimeout(200);
            const tab1Selected = await showcase.locator('[data-showcase-tab="1"]').getAttribute('aria-selected');
            const pane1Src = await waitImage(showcase.locator('[data-showcase-pane="1"]'));
            check(`剧场宽屏亮色 · 键盘 ArrowRight 切课并加载新课`, tab1Selected === 'true' && !!pane1Src, pane1Src || '未加载');
            await page.keyboard.press('Home');
            await page.waitForTimeout(200);
          }
          await activePane.locator('[data-play]').click();
          await page.waitForTimeout(250);
          const playingState = await activePane.locator('[data-play]').getAttribute('data-state');
          await page.keyboard.press('Escape');
          await page.waitForTimeout(200);
          const pausedLabel = await activePane.locator('[data-play]').getAttribute('aria-label');
          check('剧场宽屏亮色 · 播放与 Escape 暂停正常', playingState === 'playing' && pausedLabel === '继续', `${playingState} → ${pausedLabel}`);
        }

        if (colorScheme === 'dark' && width >= 1000) {
          const railStyle = await activePane.locator('.showcase-rail button[aria-current] .rail-n').evaluate(el => {
            const cs = getComputedStyle(el);
            return { bg: cs.backgroundColor, color: cs.color };
          });
          check('剧场宽屏暗色 · 当前步骤圆圈具备高对比深青背景', railStyle.bg === 'rgb(59, 123, 146)' && railStyle.color === 'rgb(255, 255, 255)', `${railStyle.bg} / ${railStyle.color}`);
        }

        if (width <= 400) {
          const playBtn = activePane.locator('[data-play]');
          const replayBtn = activePane.locator('[data-replay]');
          const playBox = await playBtn.boundingBox();
          const replayBox = await replayBtn.boundingBox();
          const touchOk = !!playBox && !!replayBox && playBox.width >= 44 && playBox.height >= 44 && replayBox.width >= 44 && replayBox.height >= 44;
          check(`${label} · 剧场播放与重播按钮触控靶 ≥ 44px`, touchOk, playBox ? `${Math.round(playBox.width)}x${Math.round(playBox.height)}` : '无尺寸');
          const idleTxt = (await playBtn.textContent())?.trim();
          await playBtn.click();
          await page.waitForTimeout(250);
          const activeTxt = (await playBtn.textContent())?.trim();
          await playBtn.click();
          check(`${label} · 剧场播放按钮图标无截断（▶ / ❚❚）`, idleTxt === '▶' && activeTxt === '❚❚', `${idleTxt} → ${activeTxt}`);
        }

        await page.screenshot({ path: path.join(OUT, `showcase-${width <= 400 ? 'narrow' : 'wide'}-${colorScheme}.png`), fullPage: false });
        check(`无脚本错误（${label}）`, errors.length === 0, errors.join('；'));
        await context.close();
      }
    }
  } finally {
    await browser.close();
    const failed = results.filter(r => !r.ok);
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ lessonId: lessonId || null, showcaseTarget: showcaseTarget || null, base: BASE, checkedAt: new Date().toISOString(), passed: !failed.length, results }, null, 2) + '\n');
    console.log(`\n${failed.length ? `✗ ${failed.length} 项未通过` : '✓ 全部检查通过'} · 报告 ${path.join(OUT, 'report.json')}`);
    process.exitCode = failed.length ? 1 : 0;
    if (!failed.length && doRegister && lessonId) register(lessonId);
  }
}

export function register(lessonId) {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  const row = readLessonCatalog().lessons.find(entry => entry.id === lessonId);
  if (!row) throw new Error(`课程 ${lessonId} 不存在`);
  const sources = [...REGISTER_SHARED_SOURCES, row.file, path.dirname(row.captureFile)];
  const dirty = git(['status', '--porcelain', '--', ...sources]);
  if (dirty) { console.log('未登记：播放器或课程源码有未提交改动\n' + dirty); process.exitCode = 1; return; }
  const file = path.join(ROOT, row.file), lesson = JSON.parse(fs.readFileSync(file, 'utf8'));
  lesson.verification = { ...(lesson.verification || {}), playback: { status: 'passed', checkedAt: new Date().toISOString(), softwareCommit: git(['rev-parse', 'HEAD']), contentSha256: row.contentSha256 } };
  fs.writeFileSync(file, JSON.stringify(lesson, null, 2) + '\n');
  console.log(`已登记播放核验 → ${row.file}`);
}

if (isCliEntry(import.meta.url)) {
  await runPlaybackCheck();
}
