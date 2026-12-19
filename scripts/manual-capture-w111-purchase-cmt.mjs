#!/usr/bin/env node
/**
 * Wave 111 实景互动动画课独立采集脚本：
 * purchase-cmt — 【业务员/主管】自供料加工合同（纯 CMT）与生产分支生成
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 强校验 res?.mode === 'local'
 * - 真实跨角色协同：
 *   1) 业务员顾言（demo-sales）从已批准的纯 CMT 成衣订单 SO-G-2026-009 · CC-AW27-CHECK-003 发起采购
 *   2) 实景验证前置约束：选「成衣成品（全包 · 进生产进度）」触发「仅全包条目可采购成衣成品」阻断，切换「加工服务（委外 · 进生产进度）」解除阻断
 *   3) 选定远山服装、填写加工单价 95.00 CNY/件、交期 2027-01-20、付款条件「月结 30 天，按实际回交数结算」，保存为草稿并提交主管审批
 *   4) 部门主管周敏（demo-reviewer）在审批中心核对加工费与订单售价参考、填写审批意见、手写签字并批准
 *   5) 后端断言自动生成独立生产分支（FUL-CG-G-...），切回业务员打开已批准的加工单核验生产进度分支入口
 * - 浮标重叠严格阻断（checkFloatingOverlap 命中即抛错）
 * - 空白帧严格阻断（像素亮度方差 < 12 或体积 < 8192B 即抛错）
 * - pageerror 严格阻断（errors 非空即抛错）
 * - 零硬编码本机用户目录路径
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
const LESSON_DIR = 'purchase-cmt';
const ORDER_CODE = 'SO-G-2026-009';
const STYLE_CODE = 'CC-AW27-CHECK-003';
const LINE_NAME = '炭灰细格轻结构 Blazer';
const ORDERED_QTY = 500;
const SUPPLIER_NAME = '远山服装';
const UNIT_PRICE = '95.00';
const DUE_DATE = '2027-01-20';
const PAYMENT_TERMS = '月结 30 天，按实际回交数结算';
const DESTINATION = '上海成品仓';
const SPEC_NOTE = '纯 CMT 委外加工：主面料由面料组内供，辅料按核定清单随大货配套；按确认样衣与工艺单缝制整烫，含 13% 增值税专票。';
const APPROVE_NOTE = '纯 CMT 加工单价 95.00 CNY/件（总额 47,500.00 CNY），对照订单售价 USD 44.20/件及内供主料成本合理；同意下单并生成生产分支。';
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
  await page.locator('.bds-auth-entrance, .bds-auth-entrance-anchor').first().waitFor({ state: 'hidden', timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(450);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const main = document.querySelector('main');
      const hasText = !!main && (main.textContent || '').trim().length > 20;
      return hasSkel || !hasText;
    });
    if (!busy) break;
    await page.waitForTimeout(200);
  }
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(350);
}

async function switchLocalProfile(page, profileId) {
  if (!page.url().startsWith(BASE)) {
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
  }
  // 首次会话建立：先 GET 确保签发本地 cookie
  const initRes = await page.evaluate(async () => (await fetch('/api/mist/session')).json());
  if (initRes?.mode !== 'local') {
    throw new Error(`只能在本地隔离 Mist 服务上采集（mode=local）：${JSON.stringify(initRes)}`);
  }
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
  if (res?.mode !== 'local') {
    throw new Error(`本地身份切换失败（${profileId}）：${JSON.stringify(res)}`);
  }
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
  return res;
}

async function readWorkspaceState(page) {
  return page.evaluate(async () => {
    const list = await (await fetch('/api/mist/workspaces')).json();
    const ws = list.workspaces?.[0];
    if (!ws) throw new Error('未找到本地演示工作区');
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return (detail.workspace || detail).state || null;
  });
}

async function ensureNavGroupExpanded(page, label) {
  const head = page.getByRole('button', { name: label, exact: true }).first();
  if ((await head.count()) > 0 && (await head.getAttribute('aria-expanded')) !== 'true') {
    await head.click();
    await page.waitForTimeout(260);
  }
}

async function openNav(page, groupLabel, itemPattern) {
  await ensureNavGroupExpanded(page, groupLabel);
  const navBtn = page.getByRole('button', { name: itemPattern }).first();
  await navBtn.waitFor({ state: 'visible', timeout: 15000 });
  await navBtn.click();
  await waitAppReady(page);
}

async function scrollTopAll(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
  await page.waitForTimeout(240);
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

async function waitToastGone(page) {
  await page.locator('.mist-toast, .mist-notice-toast').first().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(280);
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
    throw new Error(`${label} 与浮标重叠（阻断）：${JSON.stringify(hits[0])}`);
  }
}

async function waitForHitTarget(target) {
  await target.waitFor({ state: 'visible', timeout: 20000 });
  await target.evaluate(el => {
    const r = el.getBoundingClientRect();
    if (r.top < 16 || r.left < 0 || r.bottom > innerHeight - 80 || r.right > innerWidth) {
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  });
  for (let i = 0; i < 40; i++) {
    const ok = await target.evaluate(el => {
      if (document.querySelector('.mist-skeleton, [aria-busy="true"]')) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) return false;
      const cx = Math.max(1, Math.min(innerWidth - 1, r.x + r.width / 2));
      const cy = Math.max(1, Math.min(innerHeight - 1, r.y + r.height / 2));
      const hit = document.elementFromPoint(cx, cy);
      return (
        !!hit &&
        (hit === el ||
          el.contains(hit) ||
          hit.contains(el) ||
          !!hit.closest('label')?.contains(el) ||
          !!el.closest('label')?.contains(hit))
      );
    });
    if (ok) return;
    await target.page().waitForTimeout(180);
  }
}

async function shot(page, file) {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const png = (await page.screenshot({ type: 'png' })).toString('base64');
  const { webp, blank, minL, maxL } = await page.evaluate(async src => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + src;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const sample = ctx.getImageData(200, 200, 400, 400).data;
    let minL = 255, maxL = 0;
    for (let i = 0; i < sample.length; i += 400) {
      const l = 0.299 * sample[i] + 0.587 * sample[i + 1] + 0.114 * sample[i + 2];
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
    return {
      webp: canvas.toDataURL('image/webp', 0.86).split(',')[1],
      blank: (maxL - minL) < 12,
      minL: Math.round(minL),
      maxL: Math.round(maxL),
    };
  }, png);
  if (blank) throw new Error(`截图疑似纯色空白帧（阻断）：${file}.webp (minL=${minL}, maxL=${maxL})`);
  const buf = Buffer.from(webp, 'base64');
  if (buf.length < 8192) throw new Error(`截图异常过小（阻断）：${file}.webp (${buf.length} bytes)`);
  fs.writeFileSync(file + '.webp', buf);
}

async function drawSignature(page, padLocator) {
  await padLocator.waitFor({ state: 'visible', timeout: 8000 });
  await padLocator.scrollIntoViewIfNeeded();
  await page.waitForTimeout(220);
  const box = await padLocator.boundingBox();
  if (!box) throw new Error('手写签字区域无 boundingBox');
  const stroke = async pts => {
    await page.mouse.move(box.x + box.width * pts[0][0], box.y + box.height * pts[0][1]);
    await page.mouse.down();
    for (let i = 1; i < pts.length; i++) {
      await page.mouse.move(box.x + box.width * pts[i][0], box.y + box.height * pts[i][1], { steps: 4 });
    }
    await page.mouse.up();
    await page.waitForTimeout(90);
  };
  await stroke([[0.18, 0.34], [0.30, 0.30], [0.27, 0.62], [0.20, 0.72]]);
  await stroke([[0.32, 0.44], [0.46, 0.40], [0.43, 0.65], [0.33, 0.64]]);
  await stroke([[0.54, 0.30], [0.58, 0.68], [0.68, 0.56], [0.76, 0.42], [0.80, 0.66]]);
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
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

  const frames = [];
  const meta = { observed: {} };

  async function captureStep(label, locateFn, actFn, { value, afterMs = 450, scrollTop = false } = {}) {
    if (scrollTop) await scrollTopAll(page);
    await waitToastGone(page);
    const target = locateFn(page);
    await waitForHitTarget(target);
    const rawBox = await target.boundingBox();
    const box = clampTarget(rawBox, label);
    await checkFloatingOverlap(page, box, label);
    const n = String(frames.length + 1).padStart(2, '0');
    const frameFile = `${n}.webp`;
    await page.mouse.move(0, 0);
    await page.waitForTimeout(150);
    await shot(page, path.join(out, n));
    frames.push({
      image: frameFile,
      target: box,
      ...(value !== undefined ? { value } : {}),
    });
    console.log(`captured ${frameFile}: ${label}`, box);
    await actFn(target);
    if (afterMs > 0) await page.waitForTimeout(afterMs);
  }

  try {
    // 0) 验证演示数据干净且符合纯 CMT 前置条件
    const salesSess = await switchLocalProfile(page, 'demo-sales');
    const salesPerms = salesSess.user?.permissions || [];
    if (!(salesPerms.includes('*') || salesPerms.includes('procurement:write'))) {
      throw new Error(`demo-sales 缺少 procurement:write：${JSON.stringify(salesPerms)}`);
    }
    const stBefore = await readWorkspaceState(page);
    if (!stBefore) throw new Error('未能读取本地演示工作区');
    const order = stBefore.orders.find(o => o.code === ORDER_CODE);
    const line = stBefore.orderLines.find(l => l.orderId === order?.id && l.style === STYLE_CODE);
    if (!order || !line) throw new Error(`未找到演示订单/条目：${ORDER_CODE} ${STYLE_CODE}`);
    if (order.type !== 'garment' || order.governance?.status !== 'approved') {
      throw new Error(`前置不符：订单须为已批准成衣单，实际 ${order.type}/${order.governance?.status}`);
    }
    if (line.fulfillmentMode !== 'cmt') {
      throw new Error(`前置不符：条目须为纯 CMT 模式，实际 ${line.fulfillmentMode}`);
    }
    const existingPurchases = (stBefore.fulfillment?.purchases || []).filter(p => p.orderId === order.id && p.lineId === line.id && p.state !== 'cancelled');
    const existingProds = (stBefore.productions || []).filter(p => p.orderId === order.id && p.lineId === line.id);
    if (existingPurchases.length > 0 || existingProds.length > 0) {
      throw new Error(`前置不干净：已存在采购或生产分支 (${existingPurchases.length}/${existingProds.length})`);
    }
    meta.observed.initial = {
      orderCode: order.code,
      orderId: order.id,
      lineId: line.id,
      style: line.style,
      name: line.name,
      qty: line.qty,
      unit: line.unit,
      price: line.price,
      currency: order.currency,
      fulfillmentMode: line.fulfillmentMode,
      cmtIncludedItems: line.cmtIncludedItems,
    };

    // 1) 从左侧导航进入「订单管理」
    await ensureNavGroupExpanded(page, '订单履约');
    await captureStep(
      '在左侧「订单履约」下点击「订单管理」',
      p => p.getByRole('button', { name: /^订单管理/ }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 650, scrollTop: true },
    );

    // 2) 打开已批准的纯 CMT 成衣订单 SO-G-2026-009
    await captureStep(
      `打开已批准成衣订单 ${ORDER_CODE}`,
      p => p.locator('main tr, main [role="row"]').filter({ hasText: ORDER_CODE }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 700 },
    );

    // 3) 点击条目「炭灰细格轻结构 Blazer」展开抽屉
    await captureStep(
      `点击条目「${LINE_NAME}」展开抽屉`,
      p => p.locator('main tr, main [role="row"]').filter({ hasText: STYLE_CODE }).first(),
      async el => { await el.click(); await page.waitForTimeout(550); },
      { afterMs: 550 },
    );

    // 核实抽屉内可见「纯 CMT」标签
    const drawerText = (await page.locator('.mist-drawer, [role="dialog"]').first().innerText()).replace(/\s+/g, ' ').trim();
    meta.observed.orderLineDrawer = drawerText.slice(0, 600);
    if (!drawerText.includes('纯 CMT')) {
      throw new Error(`条目抽屉未显示「纯 CMT」：${drawerText.slice(0, 300)}`);
    }

    // 4) 在抽屉点击「发起采购合同」跳转采购管理
    await captureStep(
      '在抽屉点击「发起采购合同」',
      p => p.locator('.mist-drawer, [role="dialog"]').getByRole('button', { name: '发起采购合同', exact: true }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 700 },
    );

    // 5) 切换到「委外加工单」页签（清晰区隔于全包采购订单）
    await captureStep(
      '切换到「委外加工单」页签',
      p => p.locator('[data-ai-guide="procurement.tab.processing"], main [role="tab"]').filter({ hasText: /委外加工单/ }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 550, scrollTop: true },
    );

    // 6) 点击右上角主按钮「新建委外加工单」
    await captureStep(
      '点击「新建委外加工单」',
      p => p.locator('[data-ai-guide="procurement.create"]').first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 650, scrollTop: true },
    );

    // 7) 先选定加工厂「远山服装」（避免点击「下一步」时先报必填供应商）
    await captureStep(
      `选择加工厂「${SUPPLIER_NAME}」`,
      p => p.getByLabel('供应商', { exact: true }).first(),
      async el => {
        const option = await el.evaluate((sel, targetName) => {
          const hit = [...sel.options].find(o => o.text.includes(targetName));
          return hit ? hit.value : null;
        }, SUPPLIER_NAME);
        if (!option) throw new Error(`供应商下拉框未找到：${SUPPLIER_NAME}`);
        await el.selectOption(option);
      },
      { value: SUPPLIER_NAME, afterMs: 400 },
    );

    // 8) 实景校验：试选「成衣成品（全包 · 进生产进度）」并点「下一步」触发阻断提示
    await captureStep(
      '试选「成衣成品（全包 · 进生产进度）」验证前置约束',
      p => p.getByLabel('采购内容', { exact: true }).first(),
      async el => { await el.selectOption('finished'); },
      { value: '成衣成品（全包 · 进生产进度）', afterMs: 350 },
    );

    await captureStep(
      '点击「下一步」触发纯 CMT 前置拦截',
      p => p.getByRole('button', { name: '下一步', exact: true }).first(),
      async el => { await el.click(); },
      { afterMs: 500, scrollTop: true },
    );

    const finishedBlocker = page.getByText('仅全包条目可采购成衣成品').first();
    await finishedBlocker.waitFor({ state: 'visible', timeout: 8000 });
    meta.observed.finishedBlocker = (await finishedBlocker.locator('..').innerText()).replace(/\s+/g, ' ').trim();

    // 10) 突出显示真实阻断提示「仅全包条目可采购成衣成品」
    await captureStep(
      '确认阻断提示「仅全包条目可采购成衣成品」',
      p => p.locator('.mist-banner, [role="alert"], .mist-card').filter({ hasText: '仅全包条目可采购成衣成品' }).first(),
      async () => {},
      { afterMs: 300, scrollTop: true },
    );

    // 静默实证第二条前置约束：「纯 CMT 不另行采购物料」（避免拉长教程步数）
    await page.getByLabel('采购内容', { exact: true }).first().selectOption('material:trims');
    await page.getByRole('button', { name: '下一步', exact: true }).first().click();
    const trimsBlocker = page.getByText('纯 CMT 不另行采购物料').first();
    await trimsBlocker.waitFor({ state: 'visible', timeout: 8000 });
    meta.observed.trimsBlocker = (await trimsBlocker.locator('..').innerText()).replace(/\s+/g, ' ').trim();

    // 11) 切回「加工服务（委外 · 进生产进度）」解除阻断
    await captureStep(
      '切换为「加工服务（委外 · 进生产进度）」解除阻断',
      p => p.getByLabel('采购内容', { exact: true }).first(),
      async el => { await el.selectOption('processing'); },
      { value: '加工服务（委外 · 进生产进度）', afterMs: 400 },
    );

    // 12) 下一步：进入第 2 / 4 步「数量与费用」
    await captureStep(
      '点击「下一步」进入「数量与费用」',
      p => p.getByRole('button', { name: '下一步', exact: true }).first(),
      async el => { await el.click(); },
      { afterMs: 550, scrollTop: true },
    );
    if ((await page.getByLabel('含税 / 约定单价', { exact: true }).count()) === 0) {
      throw new Error('切回「加工服务」后未顺利进入第 2 步「数量与费用」');
    }

    // 13) 填写加工单价 95.00 CNY/件（自动带出 500 件、CNY）
    await captureStep(
      '填写人民币加工单价 95.00',
      p => p.getByLabel('含税 / 约定单价', { exact: true }).first(),
      async el => { await el.fill(UNIT_PRICE); },
      { value: UNIT_PRICE, afterMs: 400 },
    );

    // 14) 下一步：进入第 3 / 4 步「交付约定」
    await captureStep(
      '点击「下一步」进入「交付约定」',
      p => p.getByRole('button', { name: '下一步', exact: true }).first(),
      async el => { await el.click(); },
      { afterMs: 550, scrollTop: true },
    );

    // 15) 填写加工交期 2027-01-20
    await captureStep(
      `填写加工交期 ${DUE_DATE}`,
      p => p.getByLabel('交期', { exact: true }).first(),
      async el => { await el.fill(DUE_DATE); },
      { value: DUE_DATE, afterMs: 380 },
    );

    // 16) 选择付款条件「月结 30 天，按实际回交数结算」
    await captureStep(
      '选择付款条件',
      p => p.getByLabel('付款条件', { exact: true }).first(),
      async el => {
        const tag = await el.evaluate(n => n.tagName.toLowerCase());
        if (tag === 'select') {
          await el.selectOption({ label: PAYMENT_TERMS });
        } else {
          await el.fill(PAYMENT_TERMS);
        }
      },
      { value: PAYMENT_TERMS, afterMs: 380 },
    );

    // 17) 填写主要交付地点「上海成品仓」
    await captureStep(
      `填写主要交付地点「${DESTINATION}」`,
      p => p.getByLabel('主要交付地点', { exact: true }).first(),
      async el => { await el.fill(DESTINATION); },
      { value: DESTINATION, afterMs: 380 },
    );

    // 18) 填写纯 CMT 规格与交付要求
    await captureStep(
      '填写纯 CMT 规格与交付要求',
      p => p.getByLabel('规格与交付要求', { exact: true }).first(),
      async el => { await el.fill(SPEC_NOTE); },
      { value: SPEC_NOTE, afterMs: 380 },
    );

    // 19) 下一步：进入第 4 / 4 步「确认提交」
    await captureStep(
      '点击「下一步」核对全部条款',
      p => p.getByRole('button', { name: '下一步', exact: true }).first(),
      async el => { await el.click(); },
      { afterMs: 600, scrollTop: true },
    );

    // 20) 保存为草稿并断言后端落库
    const savePromise = page.waitForResponse(
      r => r.url().includes('/commands') && r.request().method() === 'POST',
      { timeout: 20000 },
    );
    await captureStep(
      '点击「保存为草稿」',
      p => p.getByRole('button', { name: '保存为草稿', exact: true }).first(),
      async el => {
        await el.click();
        const resp = await savePromise;
        if (!resp.ok()) {
          throw new Error(`保存加工合同失败 ${resp.status()}: ${(await resp.text().catch(() => '')).slice(0, 300)}`);
        }
      },
      { afterMs: 1100 },
    );

    const stAfterSave = await readWorkspaceState(page);
    const po = (stAfterSave.fulfillment?.purchases || []).find(p => p.orderId === order.id && p.lineId === line.id && p.kind === 'processing' && p.state !== 'cancelled');
    if (!po || po.state !== 'draft' || po.supplier !== SUPPLIER_NAME || po.quantity !== ORDERED_QTY || po.price !== 95) {
      throw new Error('保存加工合同后端断言失败：' + JSON.stringify(po));
    }
    meta.observed.saved = {
      id: po.id,
      code: po.code,
      kind: po.kind,
      state: po.state,
      supplier: po.supplier,
      quantity: po.quantity,
      unit: po.unit,
      price: po.price,
      currency: po.currency,
      due: po.due,
      terms: po.terms,
      destination: po.destination,
    };

    // 21) 在右侧预览抽屉点击「打开委外加工单」
    await captureStep(
      '点击「打开委外加工单」进入详情',
      p => p.getByRole('button', { name: '打开委外加工单', exact: true }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 750 },
    );

    // 22) 提交主管审批并断言状态进入 pending
    const submitPromise = page.waitForResponse(
      r => r.url().includes('/commands') && r.request().method() === 'POST',
      { timeout: 20000 },
    );
    await captureStep(
      `核对 ${po.code} 后点击「提交审批」`,
      p => p.getByRole('button', { name: '提交审批', exact: true }).first(),
      async el => {
        await el.click();
        const resp = await submitPromise;
        if (!resp.ok()) {
          throw new Error(`提交审批失败 ${resp.status()}: ${(await resp.text().catch(() => '')).slice(0, 300)}`);
        }
      },
      { scrollTop: true, afterMs: 1100 },
    );

    const stAfterSubmit = await readWorkspaceState(page);
    const poPending = (stAfterSubmit.fulfillment?.purchases || []).find(p => p.id === po.id);
    if (poPending?.state !== 'pending') {
      throw new Error('提交审批未进入 pending：' + JSON.stringify(poPending?.state));
    }

    // 23) 切换部门主管周敏，从首页点击「待我审批」进入审批中心
    await switchLocalProfile(page, 'demo-reviewer');
    await captureStep(
      '主管周敏点击首页「待我审批」',
      p => p.locator('[data-ai-guide="home.approvals"]').first(),
      async el => { await el.click(); await waitAppReady(page); },
      { scrollTop: true, afterMs: 800 },
    );

    // 24) 打开待审批的委外加工单
    await captureStep(
      `主管点开 ${po.code} 核对加工费与订单售价参考`,
      p => p.locator('[aria-label="审批事项"] [role="row"], [aria-label="审批事项"] tr').filter({ hasText: po.code }).first(),
      async el => { await el.click(); },
      { afterMs: 750 },
    );
    meta.observed.approvalDetail = (await page.locator('[data-approval]').first().innerText()).replace(/\s+/g, ' ').trim().slice(0, 900);

    // 25) 填写审批意见
    await captureStep(
      '主管填写审批意见',
      p => p.getByLabel('审批意见', { exact: true }).first(),
      async el => { await el.fill(APPROVE_NOTE); },
      { value: APPROVE_NOTE, afterMs: 380 },
    );

    // 26) 在「批准签字」手写框内签名
    await captureStep(
      '主管在「批准签字」区域手写签字',
      p => p.locator('[data-approval] .mist-signature-pad').first(),
      async el => { await drawSignature(page, el); },
      { afterMs: 420 },
    );

    // 27) 点击「批准」并断言后端已批准且自动生成生产分支
    await captureStep(
      `主管点击「批准」确认加工合同 ${po.code}`,
      p => p.locator('[data-approval]').getByRole('button', { name: '批准', exact: true }).first(),
      async el => { await el.click(); },
      { afterMs: 1400 },
    );

    let poApproved = null;
    let newBranch = null;
    for (let i = 0; i < 15; i++) {
      const stCheck = await readWorkspaceState(page);
      const foundPo = (stCheck.fulfillment?.purchases || []).find(p => p.id === po.id);
      const foundBranch = (stCheck.productions || []).find(j => j.sourcePurchaseId === po.id);
      if (foundPo?.state === 'approved' && foundBranch) {
        poApproved = foundPo;
        newBranch = foundBranch;
        break;
      }
      await page.waitForTimeout(400);
    }
    if (!poApproved || !newBranch) {
      const stFinal = await readWorkspaceState(page);
      throw new Error('主管批准或生产分支生成未落库：' + JSON.stringify({
        state: stFinal.fulfillment?.purchases?.find(p => p.id === po.id)?.state,
        branches: stFinal.productions?.filter(j => j.orderId === order.id && j.lineId === line.id),
      }));
    }
    meta.observed.approved = {
      code: poApproved.code,
      state: poApproved.state,
      branchCode: newBranch.code,
      branchId: newBranch.id,
      branchQty: newBranch.qty,
      branchFactory: newBranch.factory,
    };

    // result.webp：切回业务员顾言，进入「采购管理 → 委外加工单」打开已批准的加工合同详情，展示关联的自动生成生产分支
    await switchLocalProfile(page, 'demo-sales');
    await openNav(page, '订单履约', /^采购管理/);
    const processingTab = page.locator('[data-ai-guide="procurement.tab.processing"], main [role="tab"]').filter({ hasText: /委外加工单/ }).first();
    if (await processingTab.count()) {
      await processingTab.click();
      await waitAppReady(page);
    }
    const finalRow = page.locator('main tr, main [role="row"]').filter({ hasText: po.code }).first();
    await finalRow.waitFor({ state: 'visible', timeout: 15000 });
    await finalRow.click();
    await page.waitForTimeout(550);
    const openBtn = page.getByRole('button', { name: '打开委外加工单', exact: true }).first();
    if (await openBtn.count()) {
      await openBtn.click();
      await waitAppReady(page);
    }
    meta.observed.finalDetailText = (await page.locator('main').innerText()).replace(/\s+/g, ' ').trim().slice(0, 900);
    await scrollTopAll(page);
    await waitToastGone(page);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(260);
    await shot(page, path.join(out, 'result'));
    console.log('captured result.webp');

    if (errors.length) {
      throw new Error('捕获到 pageerror（阻断）：\n' + errors.join('\n'));
    }

    const captureJson = {
      viewport: { ...VIEWPORT },
      frames,
      result: 'result.webp',
      provenance: {
        softwareCommit: COMMIT,
        capturedAt: new Date().toISOString(),
      },
    };
    fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify(captureJson, null, 2) + '\n');
    console.log('\n=== OBSERVED META ===');
    console.log(JSON.stringify(meta, null, 2));
    console.log(`\nDONE: ${frames.length} steps + result.webp -> ${path.relative(ROOT, out)}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

void main().catch(err => {
  console.error('\nFAILED:', err);
  process.exit(1);
});
