#!/usr/bin/env node
/**
 * Wave 89 实景互动动画课独立采集脚本：
 * approvals-center — 【主管】在审批与放行中心筛选核对、退回重提与手写签字批准
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实岗位账号操作：部门主管（demo-reviewer · 周敏）/ 业务员（demo-sales · 顾言）
 * - 全部使用本机演示数据（Cedar & Crown、SO-G-2026-018、QT-26-003-V2、Maison Lune、顾言、周敏）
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
const LESSON_DIR = 'approvals-center';
const ORDER_CODE = 'SO-G-2026-018';
const ORDER_ID = 'SO-G-2026-018';
const QUOTE_CODE = 'QT-26-003-V2';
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
  const dirty = git(['status', '--porcelain', '--', ...APP_SOURCES]);
  if (dirty) {
    throw new Error('应用源码存在未提交改动，拒绝登记不准确的版本号：\n' + dirty);
  }
  return git(['rev-parse', 'HEAD']);
}

const COMMIT = softwareCommit();

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 });
  await page.waitForTimeout(700);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const hasMain = !!document.querySelector('main');
      return hasSkel || !hasMain;
    });
    if (!busy) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(350);
}

async function switchLocalProfile(page, profileId) {
  const currentUrl = page.url();
  if (!currentUrl.startsWith(BASE)) {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
  }
  await page.evaluate(() => fetch('/api/mist/session').then(r => r.json()));
  const res = await page.evaluate(async id => {
    const r = await fetch('/api/mist/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: id }),
    });
    return r.json();
  }, profileId);
  if (res?.mode !== 'local') {
    throw new Error(`本地模式会话切换失败（${profileId}）：${JSON.stringify(res)}`);
  }
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
}

async function readWorkspaceState(page) {
  return page.evaluate(async () => {
    const list = await (await fetch('/api/mist/workspaces')).json();
    const ws = list.workspaces?.[0];
    if (!ws) throw new Error('未找到本地演示工作区');
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return (detail.workspace || detail).state;
  });
}

async function readReviews(page) {
  return page.evaluate(async () => {
    const r = await fetch('/api/mist/reviews');
    return r.json();
  });
}

async function openOrderDetail(page, profileId, orderId, orderCode) {
  await switchLocalProfile(page, profileId);
  const head = page.getByRole('button', { name: '订单履约', exact: true }).first();
  if ((await head.count()) > 0) {
    if ((await head.getAttribute('aria-expanded')) === 'false') {
      await head.click();
      await page.waitForTimeout(250);
    }
    const link = page.locator('.mist-nav-group').filter({ has: head }).getByText('订单管理', { exact: true });
    if ((await link.count()) > 0) {
      await link.click();
      await waitAppReady(page);
      const row = page.locator('tr, [role="row"]').filter({ hasText: orderCode }).first();
      if ((await row.count()) > 0) {
        await row.click();
        await waitAppReady(page);
        if ((await page.getByText(orderCode).count()) > 0) return;
      }
    }
  }
  await page.goto(`${BASE}/#orders/detail/${encodeURIComponent(orderId)}`, { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
}

async function openApprovalsPage(page, profileId) {
  await switchLocalProfile(page, profileId);
  const btn = page.locator('[data-ai-guide="home.approvals"]').first();
  if ((await btn.count()) > 0 && (await btn.isVisible())) {
    await btn.click();
    await waitAppReady(page);
    return;
  }
  await page.goto(`${BASE}/#approvals`, { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
}

async function closeAnyDrawer(page) {
  const closeDrawer = page.locator('button[aria-label="关闭"], .mist-drawer button[aria-label*="关闭"], .mist-drawer-close').first();
  if ((await closeDrawer.count()) > 0 && (await closeDrawer.isVisible())) {
    await closeDrawer.click();
    await page.waitForTimeout(450);
  } else {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }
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
    return canvas.toDataURL('image/webp', 0.85).split(',')[1];
  }, png);
  const buf = Buffer.from(webp, 'base64');
  if (buf.length < 1024) throw new Error(`截图异常过小：${file}.webp (${buf.length} bytes)`);
  fs.writeFileSync(file + '.webp', buf);
}

function clampTarget(box, label) {
  if (!box) throw new Error(`${label} 找不到目标控件 boundingBox`);
  const x = Math.max(0, Math.min(VIEWPORT.width - 1, Math.round(box.x)));
  const y = Math.max(0, Math.min(VIEWPORT.height - 1, Math.round(box.y)));
  const right = Math.max(x + 1, Math.min(VIEWPORT.width, Math.round(box.x + box.width)));
  const bottom = Math.max(y + 1, Math.min(VIEWPORT.height, Math.round(box.y + box.height)));
  const target = { x, y, width: right - x, height: bottom - y };
  if (
    target.x < 0 ||
    target.y < 0 ||
    target.width <= 0 ||
    target.height <= 0 ||
    target.x + target.width > VIEWPORT.width ||
    target.y + target.height > VIEWPORT.height
  ) {
    throw new Error(`${label} 目标框越界：${JSON.stringify(target)}`);
  }
  return target;
}

async function waitForHitTarget(target) {
  await target.waitFor({ state: 'visible', timeout: 20000 });
  await target.evaluate(el => {
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) {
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
    await new Promise(r => setTimeout(r, 200));
  }
}

async function drawSignature(page, canvasLocator) {
  await waitForHitTarget(canvasLocator);
  const box = await canvasLocator.boundingBox();
  if (!box) throw new Error('签字板 canvas 不存在');
  const points = [
    [0.16, 0.58], [0.22, 0.36], [0.29, 0.68], [0.37, 0.34],
    [0.45, 0.62], [0.54, 0.44], [0.64, 0.58], [0.78, 0.40],
  ].map(([rx, ry]) => [box.x + box.width * rx, box.y + box.height * ry]);
  await page.mouse.move(points[0][0], points[0][1]);
  await page.mouse.down();
  for (let i = 1; i < points.length; i++) {
    await page.mouse.move(points[i][0], points[i][1], { steps: 6 });
  }
  await page.mouse.up();
  await page.waitForTimeout(350);
  const inked = await canvasLocator.evaluate(el => el.closest('.mist-signature')?.getAttribute('data-inked'));
  if (inked !== 'true') throw new Error('手写签字未生效（data-inked !== true）');
}

async function scrollTopAll(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
  await page.waitForTimeout(250);
}

/** 静默前置准备：由业务员顾言对已批准订单 SO-G-2026-018 发起数量与交期变更并提交审批。 */
async function preparePendingOrderChange(page) {
  await openOrderDetail(page, 'demo-sales', ORDER_ID, ORDER_CODE);
  await page.locator('[data-ai-guide="order-detail.edit"]').first().click();
  await page.waitForTimeout(650);
  const editDlg = page.getByRole('dialog').last();
  await editDlg.locator('.mist-field').filter({ hasText: /^交期$/ }).locator('input[type="date"]').first().fill('2026-11-15');
  const editReason = editDlg.locator('textarea').first();
  if ((await editReason.count()) > 0) {
    await editReason.fill('客户邮件申请将整单交期顺延至 2026-11-15，并同步追加大衣数量 60 件。');
  }
  await editDlg.getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForTimeout(1300);
  if ((await page.getByRole('dialog').count()) > 0) {
    throw new Error('前置编辑订单弹窗未关闭：' + (await page.getByRole('dialog').last().innerText()).slice(0, 300));
  }

  const lineRow = page.locator('[aria-label="订单条目"] [role="row"], [aria-label="订单条目"] tr, [aria-label="订单条目"] .mist-row').filter({ hasText: 'CC-AW27-COAT-014' }).first();
  await lineRow.scrollIntoViewIfNeeded();
  await lineRow.click();
  await page.waitForTimeout(600);
  await page.locator('[data-ai-guide="order-detail.line-edit"]').first().click();
  await page.waitForTimeout(600);
  await page.locator('[data-ai-guide="order-detail.line-dialog.qty"]').first().fill('1260');
  await page.locator('[data-ai-guide="order-detail.line-dialog.reason"]').first().fill('客户追加双面羊毛城市大衣 60 件（1200→1260），整单交期同步顺延至 2026-11-15。');
  await page.locator('[data-ai-guide="order-detail.line-dialog.save"]').first().click();
  await page.waitForTimeout(1200);
  await closeAnyDrawer(page);
  await scrollTopAll(page);
  await page.locator('[data-ai-guide="order-detail.approval"]').first().click();
  await page.waitForTimeout(1400);

  const st = await readWorkspaceState(page);
  const order = st.orders.find(o => o.id === ORDER_ID);
  if (order?.governance?.changeDraft?.status !== 'pending') {
    throw new Error('前置订单变更未进入 pending：' + JSON.stringify(order?.governance?.changeDraft));
  }
  console.log(`  [prep] ${ORDER_CODE} 变更已提交待审（rounds=${order.governance.rounds.length}）`);
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));

  const frames = [];
  const meta = { observed: {} };
  const record = async (label, locator, action, opts = {}) => {
    const idx = String(frames.length + 1).padStart(2, '0');
    if (opts.scrollTop) await scrollTopAll(page);
    await waitForHitTarget(locator);
    await page.waitForTimeout(opts.beforeMs ?? 350);
    const target = clampTarget(await locator.boundingBox(), `${idx} ${label}`);
    await page.mouse.move(0, 0);
    await shot(page, path.join(out, idx));
    const frame = { image: `${idx}.webp`, target };
    if (opts.value !== undefined) frame.value = opts.value;
    frames.push(frame);
    console.log(`  [${idx}] ${label} -> ${JSON.stringify(target)}`);
    if (action) {
      await action(locator);
      await page.waitForTimeout(opts.afterMs ?? 600);
    }
  };

  try {
    // 0) 验证隔离 local 模式并前置静默提交 SO-G-2026-018 变更审批
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    const sess = await page.evaluate(async () => (await fetch('/api/mist/session')).json());
    if (sess?.mode !== 'local') throw new Error(`拒绝录制：非 local 模式 (${JSON.stringify(sess?.mode)})`);
    await waitAppReady(page);
    await preparePendingOrderChange(page);

    // 1) 主管周敏登录首页，点击「接着完成」右上角「待我审批 N」按钮进入审批与放行中心
    await switchLocalProfile(page, 'demo-reviewer');
    await waitAppReady(page);
    const homeApprovalsBtn = page.locator('[data-ai-guide="home.approvals"]').first();
    meta.observed.homeApprovalsText = (await homeApprovalsBtn.innerText()).trim();
    const revBefore = await readReviews(page);
    const pendingBefore = (revBefore.reviews || []).filter(r => r.status === 'pending' && r.canDecide);
    meta.observed.pendingBefore = pendingBefore.map(r => ({ id: r.id, kind: r.kind, title: r.title, roundNumber: r.roundNumber, signatureRequired: r.signatureRequired }));
    console.log('  [check] homeBtn=', meta.observed.homeApprovalsText, 'pendingBefore=', pendingBefore.length);
    for (const p of pendingBefore) console.log(`    - ${p.kind} | ${p.title} | round=${p.roundNumber} | sig=${p.signatureRequired}`);

    await record(
      '主管从首页点击「待我审批」进入审批与放行中心',
      homeApprovalsBtn,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 900 },
    );
    await waitAppReady(page);

    // 2) 按类型分段筛选「报价偏差」（点击后静默复位，保留清除筛选说明）
    const segQuote = page.locator('[aria-label="审批类型"]').getByRole('button', { name: '报价偏差', exact: true }).first();
    await record(
      '按审批类型分段筛选「报价偏差」',
      segQuote,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 500 },
    );
    const clearBtn = page.getByRole('button', { name: '清除筛选', exact: true }).first();
    await clearBtn.waitFor({ state: 'visible', timeout: 10000 });
    await clearBtn.click();
    await page.waitForTimeout(500);

    // 3) 点开待审报价 QT-26-003-V2 核对成本与负毛利风险
    const quoteRow = page.locator('[aria-label="审批事项"] [role="row"], [aria-label="审批事项"] tr').filter({ hasText: QUOTE_CODE }).first();
    await record(
      `点开 ${QUOTE_CODE} 核对金额、成本与毛利率`,
      quoteRow,
      async el => { await el.click(); },
      { afterMs: 650 },
    );
    const quoteDetail = page.locator('[data-approval]').first();
    meta.observed.quoteDetailText = (await quoteDetail.innerText()).slice(0, 700);
    console.log('  [check] quoteDetail snippet=', meta.observed.quoteDetailText.replace(/\s+/g, ' ').slice(0, 180));

    // 5) 在全部待审列表中选中 SO-G-2026-018 订单变更审批，核对快照与随附 PO 附件
    const orderReviewRow = page.locator('[aria-label="审批事项"] [role="row"], [aria-label="审批事项"] tr').filter({ hasText: ORDER_CODE }).first();
    await record(
      `选中 ${ORDER_CODE} 核对冻结快照与随附依据`,
      orderReviewRow,
      async el => { await el.click(); },
      { afterMs: 700 },
    );
    const orderDetailText = (await page.locator('[data-approval]').first().innerText()).trim();
    meta.observed.orderReviewHeading = (await page.locator('[data-approval] h2').first().innerText()).trim();
    meta.observed.orderReviewExcerpt = orderDetailText.slice(0, 600);
    console.log('  [check] orderReviewHeading=', meta.observed.orderReviewHeading);

    // 6) 演示退回分支：填写具体退回理由（无需手写签字）
    const REJECT_NOTE = '请补充确认大衣追加 60 件后，生产分支 PO-L-0418 面辅料齐套与 11-15 交期可行性，再重新送审。';
    const noteArea = page.getByLabel('审批意见').first();
    await record(
      '填写退回理由（退回无需手写签字）',
      noteArea,
      async el => { await el.fill(REJECT_NOTE); },
      { value: REJECT_NOTE, afterMs: 400 },
    );

    // 7) 点击红色「退回」按钮完成退回
    const rejectBtn = page.locator('[data-approval]').getByRole('button', { name: '退回', exact: true }).first();
    await record(
      '点击「退回」将订单变更退回业务员修改',
      rejectBtn,
      async el => { await el.click(); },
      { afterMs: 1400 },
    );

    const stRejected = await readWorkspaceState(page);
    const rejOrder = stRejected.orders.find(o => o.id === ORDER_ID);
    if (rejOrder?.governance?.changeDraft?.status !== 'rejected') {
      throw new Error('退回未落库：' + JSON.stringify(rejOrder?.governance?.changeDraft));
    }
    meta.observed.afterRejectRounds = rejOrder.governance.rounds.length;
    console.log('  [check] rejected! rounds=', meta.observed.afterRejectRounds);

    // 8) 业务员顾言回到订单详情页查看红色退回横幅与退回意见
    await openOrderDetail(page, 'demo-sales', ORDER_ID, ORDER_CODE);
    const discardBtn = page.locator('[data-ai-guide="order-detail.discard-change"]').first();
    meta.observed.orderRejectedBanner = (await page.locator('main').innerText()).slice(0, 500);
    await record(
      '业务员查看退回原因与「放弃变更草稿」入口',
      discardBtn,
      null,
      { scrollTop: true, afterMs: 350 },
    );

    // 9) 业务员补充工厂确认依据并保存重提
    const lineRow2 = page.locator('[aria-label="订单条目"] [role="row"], [aria-label="订单条目"] tr, [aria-label="订单条目"] .mist-row').filter({ hasText: 'CC-AW27-COAT-014' }).first();
    await lineRow2.scrollIntoViewIfNeeded();
    await lineRow2.click();
    await page.waitForTimeout(600);
    await page.locator('[data-ai-guide="order-detail.line-edit"]').first().click();
    await page.waitForTimeout(600);
    const CHANGE_REASON_2 = '已与工厂确认：追加 60 件大衣面料齐套，PO-L-0418 可于 2026-11-15 前完工交货。';
    const reasonEl = page.locator('[data-ai-guide="order-detail.line-dialog.reason"]').first();
    await reasonEl.evaluate(el => {
      let scroller = el.parentElement;
      while (scroller && scroller !== document.body) {
        const st = getComputedStyle(scroller);
        if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && scroller.scrollHeight > scroller.clientHeight) {
          scroller.scrollTop = scroller.scrollHeight;
          break;
        }
        scroller = scroller.parentElement;
      }
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
    });
    await page.waitForTimeout(350);
    await record(
      '业务员按退回意见补充变更依据',
      reasonEl,
      async el => { await el.fill(CHANGE_REASON_2); },
      { value: CHANGE_REASON_2, afterMs: 350 },
    );
    await page.locator('[data-ai-guide="order-detail.line-dialog.save"]').first().click();
    await page.waitForTimeout(1200);
    await closeAnyDrawer(page);

    // 10) 业务员再次点击「提交变更审批」重新送审
    await record(
      '业务员点击「提交变更审批」重新送审',
      page.locator('[data-ai-guide="order-detail.approval"]').first(),
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 1400 },
    );

    const stResub = await readWorkspaceState(page);
    const resubOrder = stResub.orders.find(o => o.id === ORDER_ID);
    if (resubOrder?.governance?.changeDraft?.status !== 'pending') {
      throw new Error('重新送审未进入 pending：' + JSON.stringify(resubOrder?.governance?.changeDraft));
    }
    meta.observed.resubRounds = resubOrder.governance.rounds.length;
    console.log('  [check] resubmitted! rounds=', meta.observed.resubRounds);

    // 11) 主管周敏再次进入审批中心选中新一轮订单变更，展示「打开原业务」与原地审批条衔接
    await openApprovalsPage(page, 'demo-reviewer');
    const orderRow2 = page.locator('[aria-label="审批事项"] [role="row"], [aria-label="审批事项"] tr').filter({ hasText: ORDER_CODE }).first();
    await orderRow2.click();
    await page.waitForTimeout(650);
    meta.observed.round2Heading = (await page.locator('[data-approval] h2').first().innerText()).trim();
    const openOriginBtn = page.locator('[data-approval]').getByRole('button', { name: '打开原业务', exact: true }).first();
    await record(
      '主管可点「打开原业务」衔接顶部原地审批条',
      openOriginBtn,
      async el => { await el.click(); },
      { afterMs: 900 },
    );
    await waitAppReady(page);
    const inlineBar = page.locator('[data-ai-guide="order-detail.approval-bar"]').first();
    meta.observed.inlineBarText = (await inlineBar.innerText()).trim();
    await record(
      '单据详情页顶部同步亮出原地审批条',
      inlineBar,
      null,
      { scrollTop: true, afterMs: 350 },
    );

    // 12) 通过顶栏「审批与放行」图标回到集中审批中心，点击常用意见快捷短语「核对无误，批准」
    await page.getByRole('button', { name: /审批与放行/ }).first().click();
    await waitAppReady(page);
    const orderRow3 = page.locator('[aria-label="审批事项"] [role="row"], [aria-label="审批事项"] tr').filter({ hasText: ORDER_CODE }).first();
    await orderRow3.waitFor({ state: 'visible', timeout: 15000 });
    await orderRow3.click();
    await page.waitForTimeout(700);
    const quickApproveBtn = page.locator('[data-approval-quick-notes]').getByRole('button', { name: '核对无误，批准', exact: true }).first();
    await record(
      '点击常用意见快捷按钮填入批准意见',
      quickApproveBtn,
      async el => { await el.click(); },
      { afterMs: 400 },
    );

    // 13) 在审批中心内嵌手写签字板当场签字（data-inked="true"）
    const sigPad = page.locator('[data-ai-guide="approvals.signature"] .mist-signature-pad').first();
    await record(
      '在签字板当场手写签字确认批准',
      sigPad,
      async el => { await drawSignature(page, el); },
      { afterMs: 500 },
    );

    // 14) 点击主按钮「批准」生效
    const approveBtn = page.locator('[data-ai-guide="approvals.approve"]').first();
    await record(
      '点击「批准」完成签批并令变更生效',
      approveBtn,
      async el => { await el.click(); },
      { afterMs: 1600 },
    );

    const stFinal = await readWorkspaceState(page);
    const finalOrder = stFinal.orders.find(o => o.id === ORDER_ID);
    const finalCoat = stFinal.orderLines.find(l => l.id === 'SO-G-2026-018-line-0');
    if (finalOrder?.governance?.changeDraft) {
      throw new Error('批准后仍残留 changeDraft：' + JSON.stringify(finalOrder.governance.changeDraft));
    }
    if (finalOrder?.due !== '2026-11-15' || finalCoat?.qty !== 1260) {
      throw new Error(`变更未生效：due=${finalOrder?.due}, qty=${finalCoat?.qty}`);
    }
    meta.observed.finalRounds = finalOrder.governance.rounds.map(r => ({ round: r.roundNumber, status: r.status, note: r.decision?.note }));

    // 15) 切换到「已处理」页签回看归档轮次与手写笔迹
    const doneTab = page.getByRole('tab', { name: /已处理/ }).first();
    await record(
      '切换「已处理」页签查看审批历史与轮次记录',
      doneTab,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 800 },
    );

    // result.webp: 点开已批准的 SO-G-2026-018 最新轮次，展示批准记录 + 退回历史并存 + 手写笔迹存证
    const doneRows = page.locator('[aria-label="审批事项"] [role="row"], [aria-label="审批事项"] tr').filter({ hasText: ORDER_CODE });
    const doneCount = await doneRows.count();
    meta.observed.doneOrderRowsCount = doneCount;
    const doneRowSummaries = [];
    for (let i = 0; i < doneCount; i++) {
      doneRowSummaries.push((await doneRows.nth(i).innerText()).replace(/\s+/g, ' ').trim());
    }
    meta.observed.doneRowSummaries = doneRowSummaries;
    console.log('  [check] doneOrderRowsCount=', doneCount, doneRowSummaries);
    const approvedRow = doneRows.filter({ hasText: '已批准' }).first();
    if ((await approvedRow.count()) > 0) {
      await approvedRow.click();
    } else if (doneCount > 0) {
      await doneRows.first().click();
    }
    await page.waitForTimeout(1000);
    // 滚动右侧详情区，让批准信息与手写签名清晰呈现在画面中
    const sigImg = page.locator('[data-approval-signature]').first();
    if ((await sigImg.count()) > 0) {
      await sigImg.scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      meta.observed.signatureArchivedVisible = await sigImg.isVisible();
    } else {
      meta.observed.signatureArchivedVisible = false;
    }
    meta.observed.doneDetailExcerpt = (await page.locator('[data-approval]').first().innerText()).slice(0, 600);
    if (errors.length) throw new Error(`${LESSON_DIR} 页面脚本错误：${errors.join('；')}`);
    await page.mouse.move(0, 0);
    await shot(page, path.join(out, 'result'));

    const captureJson = {
      viewport: VIEWPORT,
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
    console.log(`\n✓ ${LESSON_DIR}：${frames.length} 步 + result.webp → ${path.relative(ROOT, out)}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

void main().catch(err => {
  console.error('\n✗ 录制失败：', err);
  process.exit(1);
});
