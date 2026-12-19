#!/usr/bin/env node
/**
 * Wave 104 实景互动动画课独立采集脚本：
 * notifications — 【全员】查看通知、筛选跳转与全部标为已读
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实角色账号操作：业务员顾言（demo-sales · notification.read / notification.readAll 对全员已登录岗位开放）
 * - 全部使用内置虚构演示数据（SO-G-2026-018 · 订单审批与出运/质检通知，零真实信息）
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
const LESSON_DIR = 'notifications';
const SEARCH_QUERY = 'SO-G-2026-018';
const TARGET_ORDER_CODE = 'SO-G-2026-018';
const TARGET_NOTICE_TITLE = 'SO-G-2026-018 主单审批通过';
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

async function bellHasUnreadDot(page) {
  return page.evaluate(() => {
    const btn = document.querySelector('header button[aria-label="通知"]');
    if (!btn) return null;
    return !!btn.querySelector('.mist-pip, .mist-pip-count');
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
    await session(page, 'demo-sales');

    // 前置核查：确认干净本地演示数据（demo-sales 存在未读通知，包含多类别及目标订单通知）
    const stBefore = await readWorkspaceState(page);
    if (!stBefore) throw new Error('未能读取本地演示工作区');
    const beforeNotes = stBefore.notifications || [];
    const beforeUnread = beforeNotes.filter(n => !n.readAt).length;
    if (beforeUnread < 3) throw new Error(`未读通知数量不足（${beforeUnread}），请在干净的本地演示库上重采。`);
    const categoriesBefore = [...new Set(beforeNotes.map(n => n.category || 'general'))];
    if (categoriesBefore.length < 2) throw new Error(`通知类别不足（${categoriesBefore.join(',')}）`);
    const targetNotice = beforeNotes.find(n => n.title === TARGET_NOTICE_TITLE);
    if (!targetNotice || targetNotice.readAt) {
      throw new Error(`未找到未读目标通知「${TARGET_NOTICE_TITLE}」，请在干净的本地演示库上重采。`);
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

    const bellDotBefore = await bellHasUnreadDot(page);
    const bellBtn = p => p.locator('header').getByRole('button', { name: '通知', exact: true }).first();
    const drawer = p => p.locator('.mist-drawer, [role="dialog"]').filter({ hasText: '查看全部通知' }).first();

    // 1. 点击右上角铃铛图标打开通知抽屉（红点提示有未读通知）
    await captureStep('点击右上角通知铃铛', bellBtn, async (l, p) => {
      await l.click();
      await drawer(p).waitFor({ state: 'visible', timeout: 8000 });
      await p.waitForTimeout(400);
    });

    // 2. 在通知抽屉底部点击「查看全部通知」进入通知中心
    await captureStep('点击「查看全部通知」', p => drawer(p).getByRole('button', { name: '查看全部通知', exact: true }), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('main h1').filter({ hasText: '通知中心' }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 3. 按类型筛选：「出运」
    await captureStep('按类型筛选「出运」', p => p.locator('main').getByRole('group', { name: '通知类型' }).getByRole('button', { name: '出运', exact: true }), async (l, p) => {
      await l.click();
      await p.waitForTimeout(300);
      await p.locator('[data-notifications-table] .mist-tr:not(.mist-tr-empty)').first().waitFor({ state: 'visible', timeout: 8000 });
    });

    // 4. 按类型筛选：「工作」
    await captureStep('按类型筛选「工作」', p => p.locator('main').getByRole('group', { name: '通知类型' }).getByRole('button', { name: '工作', exact: true }), async (l, p) => {
      await l.click();
      await p.waitForTimeout(300);
      await p.locator('[data-notifications-table]').getByText(TARGET_NOTICE_TITLE, { exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 5. 在搜索框输入订单号筛选目标通知
    await captureStep('搜索订单号 SO-G-2026-018', p => p.locator('main input[placeholder*="搜索通知"]').first(), async (l, p) => {
      await l.fill(SEARCH_QUERY);
      await p.waitForTimeout(300);
    }, SEARCH_QUERY);

    // 6. 点击目标通知的「打开」按钮：自动标记单条已读并跳转订单详情
    await captureStep('点击「打开」查看关联订单', p =>
      p.locator('[data-notifications-table] .mist-tr:not(.mist-tr-empty)').filter({ hasText: TARGET_NOTICE_TITLE }).getByRole('button', { name: '打开', exact: true }).first(),
    async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('main').getByText(TARGET_ORDER_CODE, { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });
    });

    // 7. 核对订单后再次点击右上角通知铃铛返回（未读数已减少 1 条）
    await captureStep('再次点击右上角通知铃铛', bellBtn, async (l, p) => {
      await l.click();
      await drawer(p).waitFor({ state: 'visible', timeout: 8000 });
      await p.waitForTimeout(400);
    });

    // 8. 点击「查看全部通知」回到通知中心（此时应为未读 18 条）
    await captureStep('返回通知中心核对未读数', p => drawer(p).getByRole('button', { name: '查看全部通知', exact: true }), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('main h1').filter({ hasText: '通知中心' }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 9. 切换至「全部」标签
    await captureStep('切换「全部」查看全部记录', p => p.locator('main').getByRole('tab').filter({ hasText: '全部' }).first(), async (l, p) => {
      await l.click();
      await p.waitForTimeout(350);
    });

    // 10. 在「全部」中搜索 SO-G-2026-018，直观对比单条已读与另一条未读
    await captureStep('搜索 SO-G-2026-018 核对已读状态', p => p.locator('main input[placeholder*="搜索通知"]').first(), async (l, p) => {
      await l.fill(SEARCH_QUERY);
      await p.waitForTimeout(350);
      await p.locator('[data-notifications-table] .mist-tr:not(.mist-tr-empty)').filter({ hasText: TARGET_NOTICE_TITLE }).getByText('已读', { exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    }, SEARCH_QUERY);

    // 11. 清除搜索条件恢复完整列表
    await captureStep('清除搜索条件', p => p.locator('main').getByRole('button', { name: '清除搜索', exact: true }).first(), async (l, p) => {
      await l.click();
      await p.waitForTimeout(350);
    });

    // 12. 切回「未读」标签准备批量清零
    await captureStep('切回「未读」标签', p => p.locator('main').getByRole('tab').filter({ hasText: '未读' }).first(), async (l, p) => {
      await l.click();
      await p.waitForTimeout(350);
    });

    // 13. 点击右上角「全部标为已读」批量清空未读
    await captureStep('点击「全部标为已读」', p => p.locator('main').getByRole('button', { name: '全部标为已读', exact: true }).first(), async (l, p) => {
      await l.click();
      await p.locator('main').getByText('没有未读通知', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
      await waitToastGone(p);
    });

    // 14. 在「没有未读通知」空状态点击「查看全部」确认全量记录均已读且铃铛红点消失
    await captureStep('点击「查看全部」核对清零结果', p => p.locator('main').getByRole('button', { name: '查看全部', exact: true }).first(), async (l, p) => {
      await l.click();
      await p.waitForTimeout(400);
      await p.locator('[data-notifications-table] .mist-tr:not(.mist-tr-empty)').first().waitFor({ state: 'visible', timeout: 8000 });
    });

    // 截 result.webp 前：滚动回顶部，等待瞬时 toast 消失，完整展示未读 0、全部已读与无红点铃铛
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      for (const el of document.querySelectorAll('*')) {
        if (el.scrollTop > 0) el.scrollTop = 0;
      }
    });
    await waitToastGone(page);
    await page.waitForTimeout(450);
    await shot(page, path.join(out, 'result'));

    const bellDotAfter = await bellHasUnreadDot(page);

    // 读取最终后端状态校验闭环
    const stFinal = await readWorkspaceState(page);
    const finalNotes = stFinal.notifications || [];
    const finalUnread = finalNotes.filter(n => !n.readAt).length;
    if (finalUnread !== 0) {
      throw new Error(`全部标为已读后仍有 ${finalUnread} 条未读通知`);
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
      total: beforeNotes.length,
      beforeUnread,
      afterUnread: finalUnread,
      categories: categoriesBefore,
      targetNoticeTitle: TARGET_NOTICE_TITLE,
      bellDotBefore,
      bellDotAfter,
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
