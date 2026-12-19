#!/usr/bin/env node
/**
 * Wave 97 实景互动动画课刷新采集脚本：
 * quote-create-submit — 【业务员】新建报价单、录入条目并提交审批
 *
 * 说明：
 * - 本课已于 W59C-1（c0b88c4c）录制并接入第 50 章第 1 槽；本次在 HEAD（含 b7017b25 千分位金额/
 *   报价向导底部安全区与 2b21b69a 搜索栏宽度修复）以 1440×900 @2x Retina 刷新重录全套截图。
 * - 严格遵循：
 *   - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 *   - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 *   - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 *   - 严格按真实岗位账号操作：业务员（demo-sales · 顾言）
 *   - 全部使用虚构演示数据：Cedar & Crown、GA-2711 · 双面羊毛城市大衣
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
const LESSON_DIR = 'quote-create-submit';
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
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.mist-nav-group', { timeout: 15000 });
  await page.waitForTimeout(1800);
}

async function nav(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(300);
  }
  return page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true });
}

async function scrollAllTop(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
}

function clampTarget(box, viewport, label) {
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`${label} boundingBox 无效：${JSON.stringify(box)}`);
  }
  const x = Math.max(0, Math.min(viewport.width - 1, Math.round(box.x)));
  const y = Math.max(0, Math.min(viewport.height - 1, Math.round(box.y)));
  const right = Math.max(x + 1, Math.min(viewport.width, Math.round(box.x + box.width)));
  const bottom = Math.max(y + 1, Math.min(viewport.height, Math.round(box.y + box.height)));
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0 || x + width > viewport.width || y + height > viewport.height) {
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
  fs.writeFileSync(file + '.webp', Buffer.from(webp, 'base64'));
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

const STEPS = [
  { profile: 'demo-sales', target: p => nav(p, '订单履约', '报价管理'), act: l => l.click() },
  { target: p => p.locator('main').getByRole('button', { name: '新建报价', exact: true }), act: l => l.click() },
  { target: p => p.locator('main').getByLabel('客户', { exact: true }), act: l => l.selectOption({ label: 'Cedar & Crown' }), value: 'Cedar & Crown' },
  { target: p => p.locator('[data-ai-guide="quotation-editor.next"]'), act: l => l.click() },
  { target: p => p.locator('main').getByLabel('条目1来源', { exact: true }), act: l => l.selectOption({ label: 'GA-2711 · 双面羊毛城市大衣' }), value: 'GA-2711 · 双面羊毛城市大衣' },
  { target: p => p.locator('main').getByLabel('条目1数量', { exact: true }), act: l => l.fill('500'), value: '500' },
  { target: p => p.locator('main').getByLabel('条目1单价', { exact: true }), act: l => l.fill('64.00'), value: '64.00' },
  { target: p => p.locator('[data-ai-guide="quotation-editor.next"]'), act: l => l.click() },
  { target: p => p.locator('main').getByRole('button', { name: '保存报价草稿', exact: true }), act: l => l.click() },
  { target: p => p.locator('main').getByRole('button', { name: '打开报价单', exact: true }), act: l => l.click() },
  { target: p => p.locator('[data-ai-guide="quotations.submit-approval"]'), act: l => l.click() },
];

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const frames = [];
  let createdCode = '';
  try {
    for (const [i, step] of STEPS.entries()) {
      if (step.profile) await session(page, step.profile);
      const target = await step.target(page);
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
          return !!hit && (hit === el || el.contains(hit) || hit.contains(el) || !!hit.closest('label')?.contains(el));
        });
        if (hitOk) break;
        await page.waitForTimeout(250);
      }
      await page.mouse.move(0, 0);
      await page.waitForTimeout(450);
      const rawBox = await target.boundingBox();
      const box = clampTarget(rawBox, VIEWPORT, `${LESSON_DIR} 第 ${i + 1} 步`);
      await checkFloatingOverlap(page, box, `第 ${i + 1} 步`);
      const image = String(i + 1).padStart(2, '0');
      await shot(page, path.join(out, image));
      frames.push({
        image: image + '.webp',
        target: box,
        ...(step.value ? { value: step.value } : {}),
      });
      await step.act(target, page);
      await page.waitForTimeout(1100);
    }
    await page.locator('main').getByText('待业务审批').first().waitFor({ state: 'visible', timeout: 10000 });
    await scrollAllTop(page);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(600);
    createdCode = await page.locator('main').evaluate(el => {
      const m = el.textContent?.match(/QT-\d{2}-\d{3}(?:-V\d+)?/);
      return m ? m[0] : '';
    });
    await shot(page, path.join(out, 'result'));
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
    console.log(`ok ${LESSON_DIR}（${frames.length} 步 + result，commit ${COMMIT.slice(0, 8)}，code=${createdCode || 'unknown'}）`);
  } finally {
    await page.close();
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
