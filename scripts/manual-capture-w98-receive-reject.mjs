#!/usr/bin/env node
/**
 * Wave 98 实景互动动画课独立采集脚本：
 * receive-reject — 【业务员】登记采购到货时现场拒收并写明原因
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实岗位账号操作：前置准备由 demo-buyer 提交 → demo-reviewer 审批 → demo-buyer 发出/确认；
 *   正式录制全部由业务员沈禾（demo-buyer · 持有 procurement:write）完成
 * - 全部使用虚构演示数据：CG-F-2612-002 · 华盛毛纺 · 1100 米（首批 600 米：实收 570 / 现场拒收 30）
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
const LESSON_DIR = 'receive-reject';
const TARGET_CODE = 'CG-F-2612-002';
const REJECT_NOTE = '华盛毛纺首批送货 600 米：570 米点收合格入嘉兴面辅料仓；30 米现场检出明显纬斜与边部色差，已当场拒收并隔离待供应商退换。';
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
  await page.waitForTimeout(1600);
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

async function drawSignature(page, scope) {
  const pad = scope.locator('canvas, .mist-signature-pad').first();
  await pad.waitFor({ state: 'visible', timeout: 8000 });
  await pad.scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  const b = await pad.boundingBox();
  if (!b) throw new Error('签字画布不可见');
  const pts = [
    [0.18, 0.62], [0.24, 0.42], [0.30, 0.68], [0.38, 0.36],
    [0.44, 0.60], [0.54, 0.48], [0.64, 0.56], [0.76, 0.44],
  ].map(([rx, ry]) => [b.x + b.width * rx, b.y + b.height * ry]);
  await page.mouse.move(pts[0][0], pts[0][1]);
  await page.mouse.down();
  for (let i = 1; i < pts.length; i++) {
    await page.mouse.move(pts[i][0], pts[i][1], { steps: 6 });
  }
  await page.mouse.up();
  await page.waitForTimeout(350);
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

async function getTargetPurchaseState(page) {
  return page.evaluate(async code => {
    const wsRes = await (await fetch('/api/mist/workspaces')).json();
    const list = wsRes.workspaces || wsRes.data || wsRes;
    if (!Array.isArray(list) || !list.length) return null;
    const ws = list.find(w => w.ownerId === 'demo-reviewer') || list[0];
    const detail = await (await fetch('/api/mist/workspaces/' + ws.id)).json();
    const s = detail.workspace?.state || detail.state || {};
    const p = (s.fulfillment?.purchases || []).find(x => x.code === code);
    if (!p) return null;
    return {
      state: p.state,
      received: p.received,
      sent: !!p.offlineSend,
      confirmed: !!p.supplierConfirmation,
    };
  }, TARGET_CODE);
}

async function openTargetPurchase(page) {
  await (await nav(page, '订单履约', '采购管理')).click();
  await page.waitForTimeout(800);
  await page.locator('main').getByRole('button', { name: /面料业务/ }).first().click();
  await page.waitForTimeout(600);
  await page.locator('main [role="row"]', { hasText: TARGET_CODE }).first().click();
  await page.waitForTimeout(500);
  await page.locator('main').getByRole('button', { name: '打开采购订单', exact: true }).click();
  await page.waitForTimeout(800);
}

/** 前置静默准备：把种子草稿 CG-F-2612-002 走完提交审批 → 主管批准 → 线下发出 → 供应商确认 */
async function ensureTargetReady(page) {
  let st = await getTargetPurchaseState(page);
  if (!st) throw new Error(`未找到演示采购单 ${TARGET_CODE}`);
  if (st.state === 'approved' && st.sent && st.confirmed) {
    return;
  }
  if (st.state === 'draft') {
    await session(page, 'demo-buyer');
    await openTargetPurchase(page);
    await page.locator('main').getByRole('button', { name: '提交审批', exact: true }).click();
    await page.waitForTimeout(1000);
    st = await getTargetPurchaseState(page);
  }
  if (st?.state === 'pending') {
    await session(page, 'demo-reviewer');
    await openTargetPurchase(page);
    const dlgBtn = page.locator('main').getByRole('button', { name: '批准承诺', exact: true });
    if (await dlgBtn.isVisible().catch(() => false)) {
      await dlgBtn.click();
      await page.waitForTimeout(400);
      const dlg = page.getByRole('dialog').last();
      await dlg.getByLabel('审批意见', { exact: true }).fill('价格与交期核对无误，批准采购并安排面料投产。');
      await drawSignature(page, dlg);
      await dlg.getByRole('button', { name: '批准', exact: true }).click();
    } else if (await page.locator('[data-inline-review-bar]').count() > 0) {
      // InlineReviewBar: 点击「批准」弹出「批准审批」对话框
      await page.locator('[data-inline-review-bar]').getByRole('button', { name: '批准', exact: true }).first().click();
      await page.waitForTimeout(400);
      const dlg = page.getByRole('dialog').last();
      await dlg.locator('textarea').first().fill('价格与交期核对无误，批准采购并安排面料投产。');
      if (await dlg.locator('canvas, .mist-signature-pad').count() > 0) {
        await drawSignature(page, dlg);
      }
      await dlg.getByRole('button', { name: '确认批准', exact: true }).click();
      await dlg.waitFor({ state: 'hidden', timeout: 10000 }).catch(async () => {
        console.warn('[warn] 批准对话框未关闭，当前文本：', (await dlg.textContent())?.replace(/\s+/g, ' ').slice(0, 300));
      });
    } else {
      throw new Error('未找到「批准承诺」或原地审批栏（[data-inline-review-bar]）');
    }
    await page.waitForTimeout(1500);
    st = await getTargetPurchaseState(page);
  }
  if (st?.state === 'approved' && (!st.sent || !st.confirmed)) {
    await session(page, 'demo-buyer');
    await openTargetPurchase(page);
    if (!st.sent) {
      await page.locator('main').getByRole('button', { name: '登记合同线下发出', exact: true }).click();
      await page.waitForTimeout(400);
      const dlg = page.getByRole('dialog').last();
      await dlg.getByLabel('发出方式与依据', { exact: true }).fill(`邮件发送 ${TARGET_CODE} 采购单给华盛毛纺跟单确认。`);
      await dlg.getByRole('button', { name: '登记发出', exact: true }).click();
      await page.waitForTimeout(1000);
    }
    st = await getTargetPurchaseState(page);
    if (!st?.confirmed) {
      await page.locator('main').getByRole('button', { name: '登记供应商确认', exact: true }).click();
      await page.waitForTimeout(400);
      const dlg = page.getByRole('dialog').last();
      await dlg.getByLabel('供应商确认依据', { exact: true }).fill('华盛毛纺盖章回签，确认按要求交期分批交付。');
      await dlg.getByRole('button', { name: '登记确认', exact: true }).click();
      await page.waitForTimeout(1000);
    }
  }
  const finalSt = await getTargetPurchaseState(page);
  if (!finalSt || finalSt.state !== 'approved' || !finalSt.sent || !finalSt.confirmed) {
    throw new Error(`前置准备未完成：${JSON.stringify(finalSt)}`);
  }
}

const STEPS = [
  { profile: 'demo-buyer', target: p => nav(p, '订单履约', '采购管理'), act: l => l.click() },
  { target: p => p.locator('main').getByRole('button', { name: /面料业务/ }).first(), act: l => l.click() },
  { target: p => p.locator('main [role="row"]', { hasText: TARGET_CODE }).first(), act: l => l.click() },
  { target: p => p.locator('main').getByRole('button', { name: '打开采购订单', exact: true }), act: l => l.click() },
  { target: p => p.locator('main').getByRole('button', { name: '登记本次交付', exact: true }), act: l => l.click() },
  { target: p => p.getByRole('dialog').last().getByLabel('接收数量（米）', { exact: true }), act: l => l.fill('570'), value: '570' },
  { target: p => p.getByRole('dialog').last().getByLabel('拒收数量（米）', { exact: true }), act: l => l.fill('30'), value: '30' },
  { target: p => p.getByRole('dialog').last().getByLabel('入库仓库', { exact: true }), act: l => l.selectOption({ label: 'JX · 嘉兴面辅料仓' }), value: 'JX · 嘉兴面辅料仓' },
  { target: p => p.getByRole('dialog').last().getByLabel('点数与交接依据', { exact: true }), act: l => l.fill(REJECT_NOTE), value: REJECT_NOTE },
  { target: p => p.getByRole('dialog').last().getByRole('button', { name: '登记本次交付', exact: true }), act: l => l.click() },
];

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
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.mist-nav-group', { timeout: 20000 });
    await page.waitForTimeout(1500);
    // 先切到 demo-buyer 再读取目标采购单，确保读取的是真实演示公司工作区
    await session(page, 'demo-buyer');

    // 静默准备前置状态（已批准 + 已发出 + 已确认），若已就绪则跳过
    await ensureTargetReady(page);
    const beforeState = await getTargetPurchaseState(page);
    if (beforeState.received !== 0) {
      throw new Error(`${TARGET_CODE} 已有收货记录（received=${beforeState.received}），请在干净的本地演示库上重采。`);
    }

    // 回到干净首页（我的工作）后再开始录制第 1 步，确保列表默认停在初始视角
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.mist-nav-group', { timeout: 20000 });
    await page.waitForTimeout(1000);
    const homeBtn = page.locator('.mist-nav-group').getByText('我的工作', { exact: true }).first();
    if (await homeBtn.isVisible().catch(() => false)) {
      await homeBtn.click();
      await page.waitForTimeout(800);
    }

    // 首屏就绪且前置检查通过后再清理旧产物，避免中途失败丢失既有截图
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });

    const frames = [];
    for (const [i, step] of STEPS.entries()) {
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
      await page.waitForTimeout(1000);
    }

    // 等保存完成并回显拒收退换区，同时等瞬时「已保存」提示消失后再截 result.webp
    await page.locator('main').getByText(/570 \/ 1100/).first().waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('main').getByText(/30 米\s*待登记退换/).first().waitFor({ state: 'visible', timeout: 10000 });
    await scrollAllTop(page);
    await page.waitForTimeout(300);
    await page.locator('[data-receipt-returns]').first().scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      const el = document.querySelector('[data-receipt-returns]');
      if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' });
    });
    await page.mouse.move(0, 0);
    await page.locator('.mist-toast').first().waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(400);
    await shot(page, path.join(out, 'result'));

    // 记录实际页面文字回显用于核对 lesson see
    const summaryText = await page.locator('main').evaluate(el => {
      const clean = s => (s || '').replace(/\s+/g, ' ').trim();
      const banner = el.querySelector('.mist-banner, [role="status"]');
      const ret = el.querySelector('[data-receipt-returns]');
      const pills = [...el.querySelectorAll('.mist-pill')].map(x => clean(x.textContent)).filter(Boolean);
      const rows = [...el.querySelectorAll('table tr')].map(tr => clean(tr.textContent)).filter(x => x.includes('570') || x.includes('30'));
      return {
        pills: pills.slice(0, 12),
        banner: banner ? clean(banner.textContent) : '',
        receiptReturns: ret ? clean(ret.textContent) : '',
        rows: rows.slice(0, 5),
      };
    });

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
    console.log('SUMMARY:', JSON.stringify(summaryText, null, 2));
  } finally {
    await page.close();
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
