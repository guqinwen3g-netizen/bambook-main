#!/usr/bin/env node
/**
 * Wave 110 实景互动动画课独立采集脚本：
 * order-overship — 【业务员/主管】申请溢装（超量出运审批、手写签字批准与上限核验）
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 强校验 res?.mode === 'local'
 * - 真实跨角色协同：业务员（demo-sales · 顾言）发起申请 → 部门主管（demo-reviewer · 周敏）审批中心当场手写签字批准 → 业务员回订单详情核查留痕并在出运请求验证 1241 仍被拦截、1240 解除拦截可进第 2 步
 * - 全部使用仓库种子模拟数据（Cedar & Crown、SO-G-2026-018、CC-AW27-COAT-014、PO-L-0418、顾言、周敏）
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
const LESSON_DIR = 'order-overship';
const ORDER_CODE = 'SO-G-2026-018';
const LINE_STYLE = 'CC-AW27-COAT-014';
const LINE_SOURCE_VALUE = 'production:PO-L-0418';
const ORDERED_QTY = 1200;
const REQUEST_QTY = 1240;
const OVER_BY_ONE_QTY = 1241;
const FACTORY_CONFIRM_DATE = '2026-12-20';
const OVER_REASON = '客户书面加单 40 件用于门店首铺陈列，请主管审批超量出运额度。';
const APPROVE_NOTE = '已核对客户加单邮件与工厂备货数量，同意 CC-AW27-COAT-014 累计出运上限调整为 1,240 件。';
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
    throw new Error(`只能在本地隔离 Mist 服务上采集（mode=local）：${JSON.stringify(res)}`);
  }
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
  return res;
}

async function readWorkspaceState(page) {
  return page.evaluate(async () => {
    const detail = await (await fetch('/api/mist/workspaces/default')).json();
    return detail.workspace?.state || detail.state || null;
  });
}

async function ensureNavGroupExpanded(page, label) {
  const head = page.getByRole('button', { name: label, exact: true }).first();
  if ((await head.count()) > 0 && (await head.getAttribute('aria-expanded')) !== 'true') {
    await head.click();
    await page.waitForTimeout(260);
  }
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
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  const meta = { observed: {} };

  try {
    // 1) 初始化业务员顾言会话并验证权限与干净种子
    const salesSess = await switchLocalProfile(page, 'demo-sales');
    const salesPerms = salesSess.user?.permissions || [];
    if (!(salesPerms.includes('*') || (salesPerms.includes('orders:write') && salesPerms.includes('shipments:write')))) {
      throw new Error(`demo-sales 缺少 orders:write / shipments:write：${JSON.stringify(salesPerms)}`);
    }
    const stBefore = await readWorkspaceState(page);
    if (!stBefore) throw new Error('未能读取本地演示工作区');
    const targetOrder = stBefore.orders.find(o => o.code === ORDER_CODE);
    const targetLine = stBefore.orderLines.find(l => l.orderId === targetOrder?.id && l.style === LINE_STYLE);
    if (!targetOrder || !targetLine) throw new Error(`未找到演示订单/条目：${ORDER_CODE} ${LINE_STYLE}`);
    if ((targetLine.overShips || []).length > 0) {
      throw new Error(`演示数据不干净：${LINE_STYLE} 已存在超量出运申请记录`);
    }
    if (targetLine.qty !== ORDERED_QTY) {
      throw new Error(`演示数量不符：期望 ${ORDERED_QTY}，实际 ${targetLine.qty}`);
    }
    console.log(`RBAC OK: ${salesSess.user.id} (${salesSess.user.displayName}) has orders:write & shipments:write`);

    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });

    const frames = [];
    async function captureStep(label, targetLocatorFn, actFn, { value, afterMs = 500, scrollTop = false } = {}) {
      const idx = frames.length + 1;
      const image = `${String(idx).padStart(2, '0')}.webp`;
      if (scrollTop) await scrollTopAll(page);
      const loc = targetLocatorFn(page);
      await loc.waitFor({ state: 'visible', timeout: 15000 });
      await loc.evaluate(el => {
        const r = el.getBoundingClientRect();
        if (r.top < 40 || r.bottom > innerHeight - 60 || r.left < 0 || r.right > innerWidth) {
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
      });
      await waitToastGone(page);
      await page.mouse.move(0, 0);
      await page.waitForTimeout(220);
      const rawBox = await loc.boundingBox();
      const target = clampTarget(rawBox, `Step ${idx} ${label}`);
      await checkFloatingOverlap(page, target, `Step ${idx} ${label}`);
      await shot(page, path.join(out, String(idx).padStart(2, '0')));
      frames.push({
        image,
        target,
        ...(value !== undefined ? { value } : {}),
      });
      console.log(`captured ${image} | ${label} | target=${JSON.stringify(target)}`);
      await actFn(loc);
      await page.waitForTimeout(afterMs);
    }

    // ─── 阶段 A：业务员顾言在货运管理触发超量拦截并发起超量出运申请 ───
    await ensureNavGroupExpanded(page, '订单履约');
    await page.getByText('接着完成').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(800);
    await captureStep(
      '点击左侧「订单履约 → 货运管理」',
      p => p.getByRole('button', { name: /^货运管理/ }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 700 },
    );

    await captureStep(
      '点击右上角「新建出运」打开创建向导',
      p => p.getByRole('button', { name: /新建出运/ }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 650 },
    );

    await captureStep(
      `选择来源条目 ${LINE_STYLE}（${ORDER_CODE}）`,
      p => p.getByLabel('来源条目 1').first(),
      async el => { await el.selectOption(LINE_SOURCE_VALUE); },
      { value: `${LINE_STYLE} · 双面羊毛城市大衣 · PO-L-0418 · 江南成衣`, afterMs: 500 },
    );

    await captureStep(
      `填写拟出数量 ${REQUEST_QTY} 件（超出溢装上限 ${ORDERED_QTY} 件）`,
      p => p.getByLabel('本次计划数量').first(),
      async el => { await el.fill(String(REQUEST_QTY)); },
      { value: String(REQUEST_QTY), afterMs: 550 },
    );

    meta.observed.initialOverBanner = (await page.locator('[data-over-ship]').first().innerText()).replace(/\s+/g, ' ').trim();

    await captureStep(
      '尝试点击「下一步」查看溢装拦截提示',
      p => p.getByRole('button', { name: '下一步', exact: true }).first(),
      async el => { await el.click(); },
      { afterMs: 600, scrollTop: true },
    );

    meta.observed.nextBlockedBanner = (await page.locator('main .mist-banner').first().innerText()).replace(/\s+/g, ' ').trim();

    await captureStep(
      '查看红色超量拦截提示（超出 40 件）',
      p => p.locator('[data-over-ship] .mist-banner').first(),
      async () => {},
      { afterMs: 350 },
    );

    await captureStep(
      '填写「超量原因」说明加单依据',
      p => p.locator('[data-over-ship] textarea').first(),
      async el => { await el.fill(OVER_REASON); },
      { value: OVER_REASON, afterMs: 400 },
    );

    await captureStep(
      '点击「发起超量出运申请」送交主管审批',
      p => p.getByRole('button', { name: '发起超量出运申请', exact: true }).first(),
      async el => {
        await el.click();
        await page.getByText('已提交审批').first().waitFor({ state: 'visible', timeout: 12000 });
      },
      { afterMs: 850 },
    );

    const stPending = await readWorkspaceState(page);
    const pendingLine = stPending.orderLines.find(l => l.id === targetLine.id);
    const pendingReq = (pendingLine?.overShips || []).find(r => r.status === 'pending');
    if (!pendingReq || pendingReq.quantity !== REQUEST_QTY || pendingReq.excess !== 40) {
      throw new Error('后端状态断言失败（pending）：' + JSON.stringify(pendingLine?.overShips));
    }
    meta.observed.pendingStatusText = (await page.locator('[data-over-ship]').first().innerText()).replace(/\s+/g, ' ').trim();

    await captureStep(
      '确认状态变为「审批中」后等待主管审批',
      p => p.locator('[data-over-ship]').first(),
      async () => {},
      { afterMs: 350 },
    );

    // ─── 阶段 B：部门主管周敏在审批中心当场手写签字批准 ───
    const mgrSess = await switchLocalProfile(page, 'demo-reviewer');
    console.log(`SWITCH OK: ${mgrSess.user.id} (${mgrSess.user.displayName})`);
    await page.getByText('接着完成').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(700);

    await captureStep(
      '主管点击右上角「待我审批」图标进入审批中心',
      p => p.locator('main').getByRole('button', { name: /打开待我审批|待我审批/ }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 750, scrollTop: true },
    );

    await captureStep(
      `点选「${ORDER_CODE} 超量出运审批 · ${LINE_STYLE}」`,
      p => p.locator('main [role="row"], main button, main li, main tr').filter({ hasText: `${ORDER_CODE} 超量出运审批` }).first(),
      async el => { await el.click(); },
      { afterMs: 700 },
    );

    meta.observed.approvalDetailText = (await page.locator('[data-approval]').first().innerText()).replace(/\s+/g, ' ').trim().slice(0, 700);

    await captureStep(
      '主管填写审批意见',
      p => p.locator('[data-approval]').getByLabel('审批意见').first(),
      async el => { await el.fill(APPROVE_NOTE); },
      { value: APPROVE_NOTE, afterMs: 420 },
    );

    await captureStep(
      '主管在「批准签字」区域当场手写签字',
      p => p.locator('[data-approval] .mist-signature-pad').first(),
      async el => { await drawSignature(page, el); },
      { afterMs: 450 },
    );

    await captureStep(
      '点击「批准」生效超量出运额度',
      p => p.locator('[data-approval]').getByRole('button', { name: '批准', exact: true }).first(),
      async el => {
        await el.click();
        await page.waitForTimeout(900);
      },
      { afterMs: 800 },
    );

    const stApproved = await readWorkspaceState(page);
    const approvedLine = stApproved.orderLines.find(l => l.id === targetLine.id);
    const approvedReq = (approvedLine?.overShips || []).find(r => r.id === pendingReq.id);
    if (!approvedReq || approvedReq.status !== 'approved' || approvedReq.quantity !== REQUEST_QTY) {
      throw new Error('后端状态断言失败（approved）：' + JSON.stringify(approvedLine?.overShips));
    }
    console.log(`BACKEND OK: overShip approved quantity=${approvedReq.quantity} decidedBy=${approvedReq.decidedBy} (${approvedReq.decidedName})`);

    // ─── 阶段 C：业务员核查订单详情留痕，并回出运请求验证 1241 拦截 / 1240 放行 ───
    await switchLocalProfile(page, 'demo-sales');
    await ensureNavGroupExpanded(page, '订单履约');
    await page.getByText('接着完成').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(800);

    await captureStep(
      '业务员切回进入「订单管理」',
      p => p.getByRole('button', { name: /^订单管理/ }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 700 },
    );

    await captureStep(
      `打开订单 ${ORDER_CODE} 核查批准留痕`,
      p => p.locator('main tr, main [role="row"]').filter({ hasText: ORDER_CODE }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 750 },
    );

    // 核对订单条目详情中的已批准超量额度
    const lineRow = page.locator('main tr, main [role="row"], main button').filter({ hasText: LINE_STYLE }).first();
    if ((await lineRow.count()) > 0 && (await page.locator('[data-line-overship-approved]').count()) === 0) {
      await captureStep(
        `点开条目 ${LINE_STYLE} 查看「分批与尾数」`,
        () => lineRow,
        async el => { await el.click(); },
        { afterMs: 700 },
      );
    }

    await page.locator('[data-line-overship-approved]').first().waitFor({ state: 'visible', timeout: 10000 });
    meta.observed.orderDetailApproved = (await page.locator('[data-line-overship-approved]').first().innerText()).trim();
    meta.observed.orderDetailRecord = (await page.locator('[data-overship-request="approved"]').first().innerText()).replace(/\s+/g, ' ').trim();

    await captureStep(
      '核对「已批准超量额度」与审批留痕后关闭抽屉',
      p => p.locator('[data-overship-request="approved"]').first(),
      async () => {
        const closeBtn = page.locator('.mist-drawer, [role="dialog"]').getByRole('button', { name: /关闭|Close/ }).first();
        if ((await closeBtn.count()) > 0) {
          await closeBtn.click();
        } else {
          await page.keyboard.press('Escape');
        }
        await page.locator('.mist-scrim').first().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
      },
      { afterMs: 450 },
    );

    await ensureNavGroupExpanded(page, '订单履约');
    await captureStep(
      '返回左侧「货运管理」验证上限生效',
      p => p.getByRole('button', { name: /^货运管理/ }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 650 },
    );

    await captureStep(
      '再次点击「新建出运」核验批准上限',
      p => p.getByRole('button', { name: /新建出运/ }).first(),
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 600 },
    );

    await captureStep(
      `再次选择来源条目 ${LINE_STYLE}`,
      p => p.getByLabel('来源条目 1').first(),
      async el => { await el.selectOption(LINE_SOURCE_VALUE); },
      { value: `${LINE_STYLE} · 双面羊毛城市大衣 · PO-L-0418 · 江南成衣`, afterMs: 450 },
    );

    await captureStep(
      `试填 ${OVER_BY_ONE_QTY} 件（超批准额度 1 件）验证仍被拦截`,
      p => p.getByLabel('本次计划数量').first(),
      async el => { await el.fill(String(OVER_BY_ONE_QTY)); },
      { value: String(OVER_BY_ONE_QTY), afterMs: 550 },
    );

    meta.observed.overByOneBanner = (await page.locator('[data-over-ship] .mist-banner').first().innerText()).replace(/\s+/g, ' ').trim();
    if (!meta.observed.overByOneBanner.includes('已批准上限 1240') || !meta.observed.overByOneBanner.includes('超出 1')) {
      throw new Error(`超 1 件未正确提示已批准上限 1240 / 超出 1：${meta.observed.overByOneBanner}`);
    }

    await captureStep(
      `确认 ${OVER_BY_ONE_QTY} 件仍提示「已批准上限 1240，超出 1 件」`,
      p => p.locator('[data-over-ship] .mist-banner').first(),
      async () => {},
      { afterMs: 350 },
    );

    await captureStep(
      `改回批准上限 ${REQUEST_QTY} 件（拦截立即解除）`,
      p => p.getByLabel('本次计划数量').first(),
      async el => { await el.fill(String(REQUEST_QTY)); },
      { value: String(REQUEST_QTY), afterMs: 500 },
    );

    if ((await page.locator('[data-over-ship]').count()) !== 0) {
      throw new Error('改回批准上限 1240 件后，超量拦截横幅仍未消失');
    }

    await captureStep(
      '填写「工厂可出运确认日」',
      p => p.getByLabel('工厂可出运确认日').first(),
      async el => { await el.fill(FACTORY_CONFIRM_DATE); },
      { value: FACTORY_CONFIRM_DATE, afterMs: 400 },
    );

    await captureStep(
      '点击「下一步」顺利进入「运输信息」',
      p => p.getByRole('button', { name: '下一步', exact: true }).first(),
      async el => {
        await el.click();
        await page.getByText('运输与后勤要求').first().waitFor({ state: 'visible', timeout: 8000 });
      },
      { afterMs: 700, scrollTop: true },
    );

    // 最终结果帧：清晰停留在已解锁的「第 2 / 3 步 · 运输与后勤要求」界面
    await waitToastGone(page);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await shot(page, path.join(out, 'result'));
    console.log('captured result.webp');

    if (errors.length) {
      throw new Error('捕获到 pageerror（阻断）：\n' + errors.join('\n'));
    }

    // 写入 capture.json（严格匹配 readLessonCatalog 格式）
    const captureMeta = {
      viewport: { ...VIEWPORT },
      frames,
      result: 'result.webp',
      provenance: {
        softwareCommit: COMMIT,
        capturedAt: new Date().toISOString(),
      },
    };
    fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify(captureMeta, null, 2) + '\n');
    console.log(`DONE: ${frames.length} steps + result.webp written to ${out}`);
    console.log('OBSERVED:', JSON.stringify(meta.observed, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
