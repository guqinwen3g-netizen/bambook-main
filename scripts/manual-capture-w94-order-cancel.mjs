#!/usr/bin/env node
/**
 * Wave 94 实景互动动画课独立采集脚本：
 * order-cancel — 【业务员/主管】取消订单或关闭条目（整单取消拦截、申请取消、手写签字审批与列表/详情核验）
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实岗位账号操作：业务员（demo-sales · 顾言）/ 部门主管（demo-reviewer · 周敏）
 * - 前置步骤：通过真实财务身份（demo-finance · 林舒）调用 funding.release 释放 SO-F-26-001 默认预收归属（无伪造、无绕过）
 * - 全部使用本机演示种子数据（Cedar & Crown、SO-G-2026-018、SO-F-26-001、INV-G-2026-0412、顾言、周敏）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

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
const LESSON_DIR = 'order-cancel';
const BLOCKED_ORDER_CODE = 'SO-G-2026-018';
const CANCEL_ORDER_CODE = 'SO-F-26-001';
const RELEASE_NOTE = '客户确认暂缓本单，先将定金释放回客户余额';
const CANCEL_REASON = '客户秋冬系列调整，书面通知取消本面料订单（定金已释放回客户余额）。';
const APPROVE_NOTE = '已核实客户书面撤单邮件，本单无在途采购、生产或开票且定金已释放，同意取消订单。';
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
  await page.waitForTimeout(600);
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

async function readWorkspace(page) {
  return page.evaluate(async () => {
    const list = await (await fetch('/api/mist/workspaces')).json();
    const ws = list.workspaces?.[0];
    if (!ws) throw new Error('未找到本地演示工作区');
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return detail.workspace || detail;
  });
}

async function openNav(page, groupLabel, itemPattern) {
  const head = page.getByRole('button', { name: groupLabel, exact: true }).first();
  if ((await head.count()) > 0 && (await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(250);
  }
  const navBtn = page.getByRole('button', { name: itemPattern }).first();
  await navBtn.waitFor({ state: 'visible', timeout: 15000 });
  await navBtn.click();
  await waitAppReady(page);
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
  return { x, y, width: right - x, height: bottom - y };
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

async function scrollTopAll(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
  await page.waitForTimeout(250);
}

async function drawSignature(page, padLocator) {
  await padLocator.waitFor({ state: 'visible', timeout: 8000 });
  await padLocator.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  const box = await padLocator.boundingBox();
  if (!box) throw new Error('手写签字区域无 boundingBox');
  const stroke = async pts => {
    await page.mouse.move(box.x + box.width * pts[0][0], box.y + box.height * pts[0][1]);
    await page.mouse.down();
    for (let i = 1; i < pts.length; i++) {
      await page.mouse.move(box.x + box.width * pts[i][0], box.y + box.height * pts[i][1], { steps: 4 });
    }
    await page.mouse.up();
    await page.waitForTimeout(80);
  };
  await stroke([[0.22, 0.62], [0.27, 0.42], [0.34, 0.44], [0.31, 0.60], [0.40, 0.46], [0.46, 0.58]]);
  await stroke([[0.50, 0.52], [0.58, 0.48], [0.56, 0.64], [0.64, 0.46], [0.70, 0.58], [0.76, 0.50]]);
  await page.waitForTimeout(250);
  const inked = await page.locator('.mist-signature[data-inked="true"]').count();
  if (inked === 0) throw new Error('手写签字未落笔（data-inked 未生效）');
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
    // 0) 验证隔离 local 模式；前置通过真实财务身份（demo-finance 林舒）释放 SO-F-26-001 的定金归属，
    //    让 SO-F-26-001 满足「已批准、未开票、未离港且无未释放预收归属」真实取消前提。
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    const sess = await page.evaluate(async () => (await fetch('/api/mist/session')).json());
    if (sess?.mode !== 'local') throw new Error(`拒绝录制：非 local 模式 (${JSON.stringify(sess?.mode)})`);

    await switchLocalProfile(page, 'demo-finance');
    let ws0 = await readWorkspace(page);
    const cancelOrder0 = (ws0.state.orders || []).find(o => o.code === CANCEL_ORDER_CODE);
    if (!cancelOrder0) throw new Error(`未找到演示订单 ${CANCEL_ORDER_CODE}`);
    const activeAssignments = (ws0.state.orderFunding?.assignments || []).filter(
      a => a.orderId === cancelOrder0.id && a.state === 'active',
    );
    meta.observed.preReleasedAssignments = [];
    for (const a of activeAssignments) {
      const reqId = randomUUID();
      const res = await page.evaluate(async ({ wsId, rev, reqId, assignmentId, note }) => {
        const r = await fetch(`/api/mist/workspaces/${encodeURIComponent(wsId)}/commands`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            requestId: reqId,
            expectedRevision: rev,
            command: { type: 'funding.release', payload: { id: assignmentId, note } },
          }),
        });
        return { status: r.status, body: await r.json() };
      }, { wsId: ws0.id, rev: ws0.revision, reqId, assignmentId: a.id, note: RELEASE_NOTE });
      if (res.status !== 200) {
        throw new Error(`前置释放定金失败：${JSON.stringify(res)}`);
      }
      ws0 = res.body.workspace;
      meta.observed.preReleasedAssignments.push({ id: a.id, amount: a.amount, currency: a.currency });
    }

    // 1) 业务员顾言进入「订单履约 → 订单管理」，先演示已开票订单 SO-G-2026-018 被拦截并引导条目结案
    await switchLocalProfile(page, 'demo-sales');
    await openNav(page, '订单履约', /^订单管理/);

    const blockedRow = page.locator('main tr, main [role="row"]').filter({ hasText: BLOCKED_ORDER_CODE }).first();
    await record(
      `打开已开票订单 ${BLOCKED_ORDER_CODE}`,
      blockedRow,
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 700 },
    );

    const blockedCancelBtn = page.getByRole('button', { name: '申请取消订单' }).first();
    await record(
      `点击 ${BLOCKED_ORDER_CODE} 顶部「申请取消订单」`,
      blockedCancelBtn,
      async el => { await el.click(); },
      { afterMs: 650, scrollTop: true },
    );

    // 弹窗展示「不能整单取消，请改用条目结案」与「去结案」按钮
    const blockedDialog = page.getByRole('dialog', { name: new RegExp(`申请取消订单.*${BLOCKED_ORDER_CODE}`) });
    await blockedDialog.waitFor({ state: 'visible', timeout: 10000 });
    meta.observed.blockedDialogText = (await blockedDialog.innerText()).slice(0, 800);
    const goCloseBtn = blockedDialog.getByRole('button', { name: '去结案' }).first();
    await record(
      '确认整单取消被拦并提示「去结案」',
      goCloseBtn,
      async () => {
        await blockedDialog.getByRole('button', { name: '返回' }).click();
        await blockedDialog.waitFor({ state: 'hidden', timeout: 8000 });
      },
      { afterMs: 500 },
    );

    // 4) 返回「订单管理」，切到「面料订单」页签打开 SO-F-26-001
    await openNav(page, '订单履约', /^订单管理/);
    const fabricTab = page.getByRole('tab', { name: /^面料订单/ }).first();
    await record(
      '切换到「面料订单」页签',
      fabricTab,
      async el => { await el.click(); },
      { afterMs: 600, scrollTop: true },
    );

    const cancelRow = page.locator('main tr, main [role="row"]').filter({ hasText: CANCEL_ORDER_CODE }).first();
    await record(
      `打开已批准且可取消的 ${CANCEL_ORDER_CODE}`,
      cancelRow,
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 700 },
    );
    meta.observed.cancelOrderDetailHeader = (await page.locator('main').innerText()).slice(0, 450);

    // 6) 点击顶部红色「申请取消订单」按钮
    const cancelBtn = page.getByRole('button', { name: '申请取消订单' }).first();
    await record(
      `点击「申请取消订单」打开申请弹窗`,
      cancelBtn,
      async el => { await el.click(); },
      { afterMs: 650, scrollTop: true },
    );

    const cancelDialog = page.getByRole('dialog', { name: new RegExp(`申请取消订单.*${CANCEL_ORDER_CODE}`) });
    await cancelDialog.waitFor({ state: 'visible', timeout: 10000 });
    meta.observed.cancelDialogText = (await cancelDialog.innerText()).slice(0, 600);

    // 7) 填写取消原因
    const reasonBox = cancelDialog.getByLabel('取消原因').first();
    await record(
      '填写取消原因',
      reasonBox,
      async el => { await el.fill(CANCEL_REASON); },
      { value: CANCEL_REASON, afterMs: 400 },
    );

    // 8) 提交取消审批
    const submitCancelBtn = cancelDialog.getByRole('button', { name: '提交取消审批' }).first();
    await record(
      '点击「提交取消审批」送交主管',
      submitCancelBtn,
      async el => {
        await el.click();
        await cancelDialog.waitFor({ state: 'hidden', timeout: 10000 });
      },
      { afterMs: 1100 },
    );

    // 确认状态已进入 pending
    const wsPending = await readWorkspace(page);
    const pendingOrder = wsPending.state.orders.find(o => o.code === CANCEL_ORDER_CODE);
    if (pendingOrder?.governance?.cancellation?.status !== 'pending') {
      throw new Error('取消申请未落库：' + JSON.stringify(pendingOrder?.governance));
    }
    meta.observed.pendingBanner = (await page.locator('main .mist-banner, main [role="status"]').first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();

    // 9) 切换部门主管周敏，从首页点击「打开待我审批」进入审批中心
    await switchLocalProfile(page, 'demo-reviewer');
    const approvalsBtn = page.locator('main').getByRole('button', { name: /打开待我审批|待我审批/ }).first();
    await record(
      '主管点击「打开待我审批」进入审批中心',
      approvalsBtn,
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 750, scrollTop: true },
    );

    // 10) 在待审队列点击「SO-F-26-001 取消订单审批」
    const cancelTaskRow = page.locator('main [role="row"], main button, main li, main tr').filter({ hasText: `${CANCEL_ORDER_CODE} 取消订单审批` }).first();
    await record(
      `点选「${CANCEL_ORDER_CODE} 取消订单审批」`,
      cancelTaskRow,
      async el => { await el.click(); },
      { afterMs: 750 },
    );
    meta.observed.approvalDetailText = (await page.locator('[data-approval]').first().innerText()).slice(0, 1000);

    // 11) 填写审批意见
    const noteArea = page.locator('[data-approval]').getByLabel('审批意见').first();
    await record(
      '主管填写审批意见',
      noteArea,
      async el => { await el.fill(APPROVE_NOTE); },
      { value: APPROVE_NOTE, afterMs: 400 },
    );

    // 12) 当场手写签字
    const sigPad = page.locator('[data-approval] .mist-signature-pad').first();
    await sigPad.waitFor({ state: 'visible', timeout: 10000 });
    await record(
      '主管在「批准签字」区域当场手写签字',
      sigPad,
      async el => { await drawSignature(page, el); },
      { afterMs: 450 },
    );

    // 13) 点击底部主按钮「批准」
    const approveBtn = page.locator('[data-approval]').getByRole('button', { name: '批准', exact: true }).first();
    await record(
      '主管点击「批准」生效订单取消',
      approveBtn,
      async el => { await el.click(); },
      { afterMs: 1400 },
    );

    let cancelledOrder = null;
    for (let i = 0; i < 15; i++) {
      const wsCheck = await readWorkspace(page);
      const found = wsCheck.state.orders.find(o => o.code === CANCEL_ORDER_CODE);
      if (found?.governance?.status === 'cancelled') {
        cancelledOrder = found;
        break;
      }
      await page.waitForTimeout(400);
    }
    if (!cancelledOrder) {
      const wsNow = await readWorkspace(page);
      const cur = wsNow.state.orders.find(o => o.code === CANCEL_ORDER_CODE);
      throw new Error('主管批准取消未落库：' + JSON.stringify(cur?.governance));
    }
    meta.observed.cancelledOrder = {
      code: cancelledOrder.code,
      state: cancelledOrder.state,
      govStatus: cancelledOrder.governance.status,
      termination: cancelledOrder.governance.termination,
    };

    // 14) 业务员回到「订单管理 → 面料订单」，筛选主单审批 = 已取消（默认列表隐藏已取消单据）
    await switchLocalProfile(page, 'demo-sales');
    await openNav(page, '订单履约', /^订单管理/);
    const fabricTabBack = page.getByRole('tab', { name: /^面料订单/ }).first();
    if (await fabricTabBack.count()) {
      await fabricTabBack.click();
      await page.waitForTimeout(600);
    }

    // 14) 点击「主单审批 全部有效」展开筛选菜单（默认列表隐藏已取消订单）
    const approvalFilterBtn = page.locator('main button[aria-haspopup="menu"]').filter({ hasText: /主单审批/ }).first();
    await record(
      '点击「主单审批」展开筛选菜单',
      approvalFilterBtn,
      async el => { await el.click(); await page.waitForTimeout(350); },
      { afterMs: 450, scrollTop: true },
    );

    // 15) 选择「已取消」
    const cancelledOption = page.locator('[role="menu"]').getByRole('menuitem', { name: '已取消', exact: true }).first()
      .or(page.locator('[role="menu"] button').filter({ hasText: /^已取消$/ }).first()).first();
    await record(
      '选择筛选条件「已取消」',
      cancelledOption,
      async el => { await el.click(); },
      { afterMs: 700 },
    );

    const cancelledListRow = page.locator('main tr, main [role="row"]').filter({ hasText: CANCEL_ORDER_CODE }).first();
    await cancelledListRow.waitFor({ state: 'visible', timeout: 10000 });
    meta.observed.cancelledListRowText = (await cancelledListRow.innerText()).replace(/\s+/g, ' ').trim();
    await record(
      `打开已取消订单 ${CANCEL_ORDER_CODE} 详情核验`,
      cancelledListRow,
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 800 },
    );

    // result.webp：SO-F-26-001 已取消详情页（红色「已取消」横幅 + 锁定只读）
    await scrollTopAll(page);
    meta.observed.resultBanner = (await page.locator('main .mist-banner, main [role="status"]').first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    meta.observed.resultCancelBtnCount = await page.getByRole('button', { name: '申请取消订单' }).count();
    meta.observed.resultEditBtnCount = await page.getByRole('button', { name: '编辑' }).count();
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
