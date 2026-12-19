#!/usr/bin/env node
/**
 * Wave 105 实景互动动画课独立采集脚本：
 * supplier-rate — 【主管】供应商评级与历史留痕
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实角色账号操作：部门主管周敏（demo-reviewer，具备 suppliers:admin）
 * - 全部使用内置虚构演示数据（SUP-0003 华盛毛纺 · 既有评级 B / 2026 Q3，新增 C / 2026 Q4）
 * - 清理旧产物延后至首屏就绪与前置检查通过后；截 result.webp 前等瞬时 toast 消失
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resolvePackageJson = () => {
  const local = path.join(ROOT, 'package.json');
  if (fs.existsSync(path.join(ROOT, 'node_modules/playwright/package.json'))) return local;
  try {
    const commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const primaryRoot = path.resolve(ROOT, commonDir, '..');
    const primaryPkg = path.join(primaryRoot, 'package.json');
    if (fs.existsSync(primaryPkg)) return primaryPkg;
  } catch { /* fall back to local package.json */ }
  return local;
};
const require = createRequire(resolvePackageJson());
const { chromium } = require('playwright');

const RAW_BASE = process.env.MANUAL_CAPTURE_BASE || '';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(RAW_BASE) || RAW_BASE.endsWith(':3001')) {
  throw new Error('必须通过 MANUAL_CAPTURE_BASE 传入本地隔离 http://127.0.0.1:<随机高端口>（严禁 3001）');
}
const BASE = RAW_BASE;
const LESSON_DIR = 'supplier-rate';
const TARGET_SUPPLIER_CODE = 'SUP-0003';
const TARGET_SUPPLIER_NAME = '华盛毛纺';
const NEW_GRADE = 'C';
const NEW_PERIOD = '2026 Q4';
const NEW_NOTE = '准交 100%（1/1 单）；来料无退货 0%（0/1 次）。燕麦色双面呢色差退回 20 米尚未有新批次无退货到货，且 OEKO-TEX 距到期仅剩 20 天，暂降为 C 级重点抽检；待续证及后续批次验收合格后复评。';
const VIEWPORT = { width: 1440, height: 900 };
const APP_SOURCES = [
  'dev-ui-preview/mist-atelier/app',
  'components',
  'styles',
  'services',
  'server/src',
  'types.ts',
];

function softwareCommit() {
  const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  if (process.env.MANUAL_ALLOW_HEAD !== '1') {
    const dirty = git(['status', '--porcelain', '--', ...APP_SOURCES]);
    if (dirty) {
      throw new Error('应用源码存在未提交改动，拒绝登记不准确的版本号：\n' + dirty);
    }
  }
  return git(['rev-parse', 'HEAD']);
}

const COMMIT = softwareCommit();

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 });
  await page.locator('.bds-auth-entrance-anchor').waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(450);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const hasMain = !!document.querySelector('main');
      return hasSkel || !hasMain;
    });
    if (!busy) break;
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(250);
}

async function session(page, profileId) {
  const res = await page.evaluate(
    async id =>
      (
        await fetch('/api/mist/session', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ profileId: id }),
        })
      ).json(),
    profileId,
  );
  if (res?.mode !== 'local') throw new Error('只能在本地隔离 Mist 服务上采集（mode=local）。');
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
  return res;
}

function clampTarget(box, label) {
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`${label} boundingBox 无效：${JSON.stringify(box)}`);
  }
  const x = Math.max(0, Math.min(VIEWPORT.width - 1, Math.round(box.x)));
  const y = Math.max(0, Math.min(VIEWPORT.height - 1, Math.round(box.y)));
  const right = Math.max(x + 1, Math.min(VIEWPORT.width, Math.round(box.x + box.width)));
  const bottom = Math.max(y + 1, Math.min(VIEWPORT.height, Math.round(box.y + box.height)));
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0 || x + width > VIEWPORT.width || y + height > VIEWPORT.height) {
    throw new Error(`${label} 夹紧后目标框仍非法：${JSON.stringify({ x, y, width, height })}`);
  }
  return { x, y, width, height };
}

async function shot(page, file) {
  const png = (await page.screenshot({ type: 'png' })).toString('base64');
  const webp = await page.evaluate(async src => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + src;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    return canvas.toDataURL('image/webp', 0.86).split(',')[1];
  }, png);
  const buf = Buffer.from(webp, 'base64');
  if (buf.length < 1024) throw new Error(`截图异常过小：${file}.webp (${buf.length} bytes)`);
  fs.writeFileSync(file + '.webp', buf);
}

async function waitToastGone(page) {
  await page.locator('.mist-toast, .mist-notice-toast').first().waitFor({ state: 'hidden', timeout: 7000 }).catch(() => {});
  await page.waitForTimeout(300);
}

async function checkFloatingOverlap(page, box, label) {
  const hits = await page.evaluate(({ b }) => {
    const pill = document.querySelector('.mist-assistant-trigger, [aria-label*="小竹"], .mist-fab, .mist-xiaozhu-fab');
    if (!pill) return [];
    const pr = pill.getBoundingClientRect();
    if (pr.width === 0 || pr.height === 0) return [];
    const overlap = !(pr.right <= b.x || pr.left >= b.x + b.width || pr.bottom <= b.y || pr.top >= b.y + b.height);
    return overlap ? [{ pill: { x: Math.round(pr.x), y: Math.round(pr.y), w: Math.round(pr.width), h: Math.round(pr.height) }, target: b }] : [];
  }, { b: box });
  if (hits.length) {
    console.warn(`[warn] ${label} 与浮标重叠：`, JSON.stringify(hits[0]));
  }
}

async function readWorkspaceState(page) {
  return page.evaluate(async () => {
    const detail = await (await fetch('/api/mist/workspaces/default')).json();
    return detail.workspace?.state || detail.state || null;
  });
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  try {
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const sess = await session(page, 'demo-reviewer');
    if (!sess.user?.permissions?.includes('suppliers:admin') && !sess.user?.permissions?.includes('*')) {
      throw new Error('demo-reviewer 缺少 suppliers:admin 权限');
    }

    // 前置核查：确认干净本地演示数据（华盛毛纺 仅含 1 条历史评级 B · 2026 Q3）
    const stBefore = await readWorkspaceState(page);
    if (!stBefore) throw new Error('未能读取本地演示工作区');
    const supplierBefore = (stBefore.market?.suppliers || []).find(s => s.code === TARGET_SUPPLIER_CODE);
    if (!supplierBefore || supplierBefore.name !== TARGET_SUPPLIER_NAME) {
      throw new Error(`未找到目标演示供应商「${TARGET_SUPPLIER_CODE} ${TARGET_SUPPLIER_NAME}」`);
    }
    const ratingsBefore = supplierBefore.ratings || [];
    if (ratingsBefore.length !== 1 || ratingsBefore[0].grade !== 'B' || ratingsBefore[0].period !== '2026 Q3') {
      throw new Error(`演示数据不干净：期望「华盛毛纺」仅有 1 条 B · 2026 Q3 评级，实际：${JSON.stringify(ratingsBefore)}`);
    }

    // 首屏就绪且前置检查全部通过后才清理旧产物
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });

    const frames = [];
    async function captureStep(label, targetLocator, actFn, value) {
      const target = await targetLocator(page);
      await target.waitFor({ state: 'visible', timeout: 12000 });
      await target.scrollIntoViewIfNeeded();
      await target.evaluate(el => {
        const r = el.getBoundingClientRect();
        if (r.top < 72 || r.bottom > innerHeight - 72) {
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
      });
      for (let t = 0; t < 40; t++) {
        const hitOk = await target.evaluate(el => {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const cx = Math.max(1, Math.min(innerWidth - 1, r.x + r.width / 2));
          const cy = Math.max(1, Math.min(innerHeight - 1, r.y + r.height / 2));
          const hit = document.elementFromPoint(cx, cy);
          return !!hit && (hit === el || el.contains(hit) || hit.contains(el) || !!hit.closest('label')?.contains(el) || !!el.closest('label')?.contains(hit));
        });
        if (hitOk) break;
        await page.waitForTimeout(200);
      }
      await page.mouse.move(0, 0);
      await waitToastGone(page);
      await page.waitForTimeout(300);
      const rawBox = await target.boundingBox();
      const box = clampTarget(rawBox, `${LESSON_DIR} 第 ${frames.length + 1} 步 (${label})`);
      await checkFloatingOverlap(page, box, `第 ${frames.length + 1} 步 (${label})`);
      const image = String(frames.length + 1).padStart(2, '0');
      await shot(page, path.join(out, image));
      frames.push({
        image: image + '.webp',
        target: box,
        ...(value ? { value } : {}),
      });
      await actFn(target, page);
      await page.waitForTimeout(550);
      console.log(`  [${image}] ${label}`);
    }

    // 1. 展开左侧「客户与市场」导航分组
    await captureStep('展开「客户与市场」', p => p.getByRole('button', { name: '客户与市场', exact: true }), async (l, p) => {
      await l.click();
      await p.getByRole('button', { name: '供应商管理', exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 2. 点击「供应商管理」进入台账
    await captureStep('点击「供应商管理」', p => p.getByRole('button', { name: '供应商管理', exact: true }), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('main h1').filter({ hasText: '供应商管理' }).waitFor({ state: 'visible', timeout: 8000 });
      await p.locator('main .mist-tr').filter({ hasText: TARGET_SUPPLIER_NAME }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    // 3. 在列表中选中「华盛毛纺（SUP-0003）」查看右侧汇总预览
    await captureStep('选中「华盛毛纺」行', p => p.locator('main .mist-tr').filter({ hasText: TARGET_SUPPLIER_NAME }).first(), async (l, p) => {
      await l.click();
      await p.getByRole('button', { name: '打开供应商档案', exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 4. 点击右侧汇总预览「打开供应商档案」进入详情页
    await captureStep('点击「打开供应商档案」', p => p.getByRole('button', { name: '打开供应商档案', exact: true }), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('[data-supplier-detail]').waitFor({ state: 'visible', timeout: 8000 });
    });

    // 5. 在详情页顶部核对履约指标后点击操作栏「评级」按钮
    await captureStep('点击顶部「评级」按钮', p => p.locator('[data-supplier-detail]').getByRole('button', { name: '评级', exact: true }).first(), async (l, p) => {
      await l.click();
      await p.locator('[role="dialog"]').filter({ hasText: `评级 ${TARGET_SUPPLIER_NAME}` }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    const dlg = p => p.locator('[role="dialog"]').filter({ hasText: `评级 ${TARGET_SUPPLIER_NAME}` }).first();

    // 6. 在「评级」下拉框选择「C」
    await captureStep('选择评级「C」', p => dlg(p).locator('select[aria-label="评级"]'), async (l, p) => {
      await l.selectOption(NEW_GRADE);
      await p.waitForTimeout(250);
    }, NEW_GRADE);

    // 7. 填写「评级周期」：2026 Q4
    await captureStep('填写评级周期「2026 Q4」', p => dlg(p).locator('input[aria-label="评级周期"]'), async (l, p) => {
      await l.fill(NEW_PERIOD);
      await p.waitForTimeout(200);
    }, NEW_PERIOD);

    // 8. 补充「评级依据」
    await captureStep('补充评级依据', p => dlg(p).locator('textarea[aria-label="评级依据"]'), async (l, p) => {
      await l.fill(NEW_NOTE);
      await p.waitForTimeout(250);
    }, NEW_NOTE);

    // 9. 点击「保存评级」提交落库
    await captureStep('点击「保存评级」', p => dlg(p).getByRole('button', { name: '保存评级', exact: true }), async (l, p) => {
      await l.click();
      await dlg(p).waitFor({ state: 'hidden', timeout: 10000 });
      await p.locator('[data-supplier-detail]').getByText(`评级 ${NEW_GRADE}`, { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
      await waitToastGone(p);
    });

    // 10. 滚动至「评级历史」区块，核对新增「C · 2026 Q4」置顶且保留原「B · 2026 Q3」
    const ratingBlock = p => p.locator('[data-supplier-detail] .mist-detail-block, [data-supplier-detail] section').filter({ hasText: '评级历史' }).first();
    await captureStep('核对「评级历史」新旧记录', ratingBlock, async (_l, p) => {
      await p.waitForTimeout(200);
    });

    // 11. 滚动至「处理记录」区块，核对操作留痕
    const historyBlock = p => p.locator('[data-supplier-detail] .mist-detail-block, [data-supplier-detail] section').filter({ hasText: '处理记录' }).first();
    await captureStep('核对「处理记录」操作留痕', historyBlock, async (_l, p) => {
      await p.waitForTimeout(200);
    });

    // 计算并定位 result.webp：尽量同时展示「评级历史」（含 C · 2026 Q4 与 B · 2026 Q3）和「处理记录」（含新评级日志）
    const layout = await page.evaluate(() => {
      const blocks = [...document.querySelectorAll('[data-supplier-detail] .mist-detail-block, [data-supplier-detail] section')];
      const find = txt => blocks.find(el => el.textContent?.includes(txt));
      const rb = find('评级历史');
      const hb = find('处理记录');
      const rRect = rb?.getBoundingClientRect();
      const hRect = hb?.getBoundingClientRect();
      return {
        rbFound: !!rb,
        hbFound: !!hb,
        rbClass: rb?.className || '',
        rbH: rRect ? Math.round(rRect.height) : 0,
        hbH: hRect ? Math.round(hRect.height) : 0,
        span: rRect && hRect ? Math.round(hRect.bottom - rRect.top) : 0,
      };
    });
    console.log('RESULT LAYOUT:', JSON.stringify(layout));

    // 将「评级历史」标题滚至视口顶部附近（留出顶栏），以便一屏尽量完整看到「评级历史」与「处理记录」
    await page.evaluate(() => {
      const blocks = [...document.querySelectorAll('[data-supplier-detail] .mist-detail-block, [data-supplier-detail] section')];
      const rb = blocks.find(el => el.textContent?.trim().startsWith('评级历史'));
      if (rb) {
        rb.scrollIntoView({ block: 'start', inline: 'nearest' });
        const scroller = (() => {
          let node = rb.parentElement;
          while (node) {
            const st = getComputedStyle(node);
            if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node;
            node = node.parentElement;
          }
          return document.scrollingElement;
        })();
        if (scroller) scroller.scrollTop = Math.max(0, scroller.scrollTop - 24);
      }
    });
    await waitToastGone(page);
    await page.waitForTimeout(450);
    await shot(page, path.join(out, 'result'));

    // 后端状态断言闭环
    const stAfter = await readWorkspaceState(page);
    const supplierAfter = (stAfter.market?.suppliers || []).find(s => s.code === TARGET_SUPPLIER_CODE);
    const ratingsAfter = supplierAfter?.ratings || [];
    if (ratingsAfter.length !== 2) {
      throw new Error(`期望保存后共 2 条评级记录，实际 ${ratingsAfter.length}`);
    }
    const latest = ratingsAfter[ratingsAfter.length - 1];
    if (latest.grade !== NEW_GRADE || latest.period !== NEW_PERIOD || !latest.note.includes('OEKO-TEX')) {
      throw new Error(`最新评级字段不匹配：${JSON.stringify(latest)}`);
    }
    const eventsAfter = (stAfter.events || []).filter(e => e.subjectId === supplierAfter.id || e.entityId === supplierAfter.id || JSON.stringify(e).includes(`评级 ${NEW_GRADE}（${NEW_PERIOD}）`));
    if (!eventsAfter.some(e => JSON.stringify(e).includes(`评级 ${NEW_GRADE}（${NEW_PERIOD}）`))) {
      throw new Error('未在处理记录/事件日志中检出新评级留痕');
    }

    fs.writeFileSync(
      path.join(out, 'capture.json'),
      JSON.stringify(
        {
          viewport: VIEWPORT,
          frames,
          result: 'result.webp',
          provenance: { softwareCommit: COMMIT, capturedAt: new Date().toISOString() },
        },
        null,
        2,
      ) + '\n',
    );

    if (errors.length) {
      console.warn(`[warn] ${LESSON_DIR} 页面报错：`, errors);
    }
    console.log(`ok ${LESSON_DIR}（${frames.length} 步 + result，commit ${COMMIT.slice(0, 8)}）`);
    console.log('SUMMARY:', JSON.stringify({
      supplier: `${TARGET_SUPPLIER_CODE} ${TARGET_SUPPLIER_NAME}`,
      beforeCount: ratingsBefore.length,
      afterCount: ratingsAfter.length,
      latestGrade: latest.grade,
      latestPeriod: latest.period,
      latestActor: latest.actor,
      eventsMatched: eventsAfter.length,
    }, null, 2));
  } finally {
    await page.close();
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
