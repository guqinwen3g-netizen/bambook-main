#!/usr/bin/env node
/**
 * Wave 87 实景互动动画课独立采集脚本：
 * order-change — 【业务员/主管】订单变更（数量/交期）退回重提与审批生效
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实岗位账号操作：业务员（demo-sales · 顾言）/ 部门主管（demo-reviewer · 周敏）
 * - 全部使用本机演示数据（Cedar & Crown、SO-G-2026-018、PO-018-2026、PO-L-0418/0419/0420、顾言、周敏）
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
const LESSON_DIR = 'order-change';
const ORDER_CODE = 'SO-G-2026-018';
const ORDER_ID = 'SO-G-2026-018';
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

async function openOrderDetail(page, profileId, orderId, orderCode) {
  await switchLocalProfile(page, profileId);
  // 通过左侧「订单履约 -> 订单管理」进入列表后点击目标订单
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
  // 兜底直接跳 hash 路由
  await page.goto(`${BASE}/#orders/detail/${encodeURIComponent(orderId)}`, { waitUntil: 'domcontentloaded' });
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
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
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
    [0.18, 0.62], [0.24, 0.42], [0.30, 0.68], [0.38, 0.36],
    [0.44, 0.60], [0.54, 0.48], [0.64, 0.56], [0.76, 0.44],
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
  const record = async (label, locator, action, opts = {}) => {
    const idx = String(frames.length + 1).padStart(2, '0');
    if (opts.scrollTop) {
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        for (const el of document.querySelectorAll('*')) {
          if (el.scrollTop > 0) el.scrollTop = 0;
        }
      });
      await page.waitForTimeout(250);
    }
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
    // 1) 初始化默认工作区并确认演示环境为 local 模式
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    const sess = await page.evaluate(async () => (await fetch('/api/mist/session')).json());
    if (sess?.mode !== 'local') throw new Error(`拒绝录制：非 local 模式 (${JSON.stringify(sess?.mode)})`);
    await waitAppReady(page);

    // 2) 业务员顾言进入订单管理，打开已批准订单 SO-G-2026-018
    await switchLocalProfile(page, 'demo-sales');
    const navGroup = page.getByRole('button', { name: '订单履约', exact: true }).first();
    if ((await navGroup.getAttribute('aria-expanded')) === 'false') {
      await navGroup.click();
      await page.waitForTimeout(250);
    }
    await page.locator('.mist-nav-group').filter({ has: navGroup }).getByText('订单管理', { exact: true }).click();
    await waitAppReady(page);

    const orderRow = page.locator('tr, [role="row"]').filter({ hasText: ORDER_CODE }).first();
    await record(
      `打开已批准订单 ${ORDER_CODE}`,
      orderRow,
      async el => {
        await el.click();
      },
      { afterMs: 1100 },
    );
    await waitAppReady(page);

    // 3) 点击顶部「编辑」修改订单整单交期并填写变更原因
    await record(
      '点击「编辑」发起订单整单变更',
      page.locator('[data-ai-guide="order-detail.edit"]').first(),
      async el => {
        await el.click();
      },
      { scrollTop: true, afterMs: 650 },
    );

    const editDlg = page.getByRole('dialog').last();
    const editDueInput = editDlg.locator('.mist-field').filter({ hasText: /^交期$/ }).locator('input[type="date"]').first();
    await editDueInput.fill('2026-11-15');
    const editReason = editDlg.locator('textarea').first();
    if ((await editReason.count()) > 0) {
      await editReason.fill('客户邮件申请将整单交期顺延至 2026-11-15，并同步追加大衣数量 60 件');
    }
    await editDlg.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForTimeout(1400);
    if ((await page.getByRole('dialog').count()) > 0) {
      const dlgText = await page.getByRole('dialog').last().innerText();
      throw new Error(`编辑订单弹窗未关闭：${dlgText.slice(0, 400)}`);
    }

    // 4) 点击订单条目第一行 CC-AW27-COAT-014，打开抽屉中的「编辑条目」
    const lineRow = page.locator('[aria-label="订单条目"] [role="row"], [aria-label="订单条目"] tr, [aria-label="订单条目"] .mist-row').filter({ hasText: 'CC-AW27-COAT-014' }).first();
    await lineRow.scrollIntoViewIfNeeded();
    await lineRow.click();
    await page.waitForTimeout(650);

    await record(
      '点击抽屉中的「编辑条目」',
      page.locator('[data-ai-guide="order-detail.line-edit"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 700 },
    );

    // 5) 修改订单数量 1200 -> 1260
    await record(
      '修改条目订单数量为 1260',
      page.locator('[data-ai-guide="order-detail.line-dialog.qty"]').first(),
      async el => {
        await el.fill('1260');
      },
      { value: '1260', afterMs: 350 },
    );

    // 6) 填写条目变更原因
    const CHANGE_REASON_1 = '客户追加双面羊毛城市大衣 60 件（1200→1260），整单交期同步顺延至 2026-11-15。';
    await record(
      '填写变更原因',
      page.locator('[data-ai-guide="order-detail.line-dialog.reason"]').first(),
      async el => {
        await el.fill(CHANGE_REASON_1);
      },
      { value: CHANGE_REASON_1, afterMs: 350 },
    );

    // 7) 点击「保存条目」生成待审批变更草稿
    await record(
      '点击「保存条目」保存变更草稿',
      page.locator('[data-ai-guide="order-detail.line-dialog.save"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 1300 },
    );

    // 关闭条目抽屉以便清晰查看「合同与主单审批」变更差异表与影响清单
    const closeDrawer = page.locator('button[aria-label="关闭"], .mist-drawer button[aria-label*="关闭"], .mist-drawer-close').first();
    if ((await closeDrawer.count()) > 0 && (await closeDrawer.isVisible())) {
      await closeDrawer.click();
      await page.waitForTimeout(450);
    } else {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    }

    // 8) 核对下游变更影响清单（列出 3 个生产分支）
    await record(
      '核对变更影响清单（受影响生产分支）',
      page.locator('[data-ai-guide="order-detail.change-impact"]').first(),
      null,
      { afterMs: 400 },
    );

    // 9) 核对「合同与审批资料」入口后提交变更审批
    await record(
      '点击「提交变更审批」送交主管',
      page.locator('[data-ai-guide="order-detail.approval"]').first(),
      async el => {
        await el.click();
      },
      { scrollTop: true, afterMs: 1400 },
    );

    // 核验已进入待审批状态
    const stPending = await readWorkspaceState(page);
    const pendingOrder = stPending.orders.find(o => o.id === ORDER_ID);
    if (pendingOrder?.governance?.changeDraft?.status !== 'pending') {
      throw new Error(`变更草稿未进入 pending：${JSON.stringify(pendingOrder?.governance?.changeDraft)}`);
    }
    console.log(`  [check] changeDraft.status=${pendingOrder.governance.changeDraft.status}, rounds=${pendingOrder.governance.rounds.length}`);

    // 10) 主管周敏打开订单详情页，在顶部原地审批条点击「退回」
    await openOrderDetail(page, 'demo-reviewer', ORDER_ID, ORDER_CODE);
    const rejectBtn = page.locator('[data-ai-guide="order-detail.approval-bar"]').getByRole('button', { name: '退回', exact: true }).first();
    await record(
      '主管点击原地审批条「退回」',
      rejectBtn,
      async el => {
        await el.click();
      },
      { scrollTop: true, afterMs: 650 },
    );

    const rejectDlg = page.getByRole('dialog').last();
    const REJECT_NOTE = '请补充确认大衣追加 60 件后，生产分支 PO-L-0418 面辅料齐套与 11-15 交期是否可行，再重新送审。';
    await rejectDlg.locator('textarea').first().fill(REJECT_NOTE);
    await rejectDlg.getByRole('button', { name: /确认退回|退回/ }).last().click();
    await page.waitForTimeout(1400);

    const stRejected = await readWorkspaceState(page);
    const rejOrder = stRejected.orders.find(o => o.id === ORDER_ID);
    if (rejOrder?.governance?.changeDraft?.status !== 'rejected') {
      throw new Error(`变更退回未落库：${JSON.stringify(rejOrder?.governance?.changeDraft)}`);
    }

    // 11) 顾言回到订单详情页，查看「变更已退回」与「退回意见：」并展示「放弃变更草稿」入口
    await openOrderDetail(page, 'demo-sales', ORDER_ID, ORDER_CODE);
    const discardBtn = page.locator('[data-ai-guide="order-detail.discard-change"]').first();
    await record(
      '查看退回意见与「放弃变更草稿」入口',
      discardBtn,
      null,
      { afterMs: 400 },
    );

    // 12) 顾言重新打开大衣条目，补充工厂确认依据并保存重提
    const lineRow2 = page.locator('[aria-label="订单条目"] [role="row"], [aria-label="订单条目"] tr, [aria-label="订单条目"] .mist-row').filter({ hasText: 'CC-AW27-COAT-014' }).first();
    await lineRow2.scrollIntoViewIfNeeded();
    await lineRow2.click();
    await page.waitForTimeout(600);
    await page.locator('[data-ai-guide="order-detail.line-edit"]').first().click();
    await page.waitForTimeout(650);
    const CHANGE_REASON_2 = '已与工厂确认：追加 60 件大衣面料库存充足，PO-L-0418 排产可于 2026-11-15 前完工交货，附主管要求补核说明。';
    await record(
      '按退回意见补充变更依据',
      page.locator('[data-ai-guide="order-detail.line-dialog.reason"]').first(),
      async el => {
        await el.fill(CHANGE_REASON_2);
      },
      { value: CHANGE_REASON_2, afterMs: 350 },
    );
    await page.locator('[data-ai-guide="order-detail.line-dialog.save"]').first().click();
    await page.waitForTimeout(1200);

    // 关闭抽屉并再次提交变更审批
    const closeDrawer2 = page.locator('button[aria-label="关闭"], .mist-drawer button[aria-label*="关闭"], .mist-drawer-close').first();
    if ((await closeDrawer2.count()) > 0 && (await closeDrawer2.isVisible())) {
      await closeDrawer2.click();
      await page.waitForTimeout(450);
    } else {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    }

    await record(
      '再次点击「提交变更审批」重新送审',
      page.locator('[data-ai-guide="order-detail.approval"]').first(),
      async el => {
        await el.click();
      },
      { scrollTop: true, afterMs: 1400 },
    );

    const stResub = await readWorkspaceState(page);
    const resubOrder = stResub.orders.find(o => o.id === ORDER_ID);
    if (resubOrder?.governance?.changeDraft?.status !== 'pending') {
      throw new Error(`重新送审未进入 pending：${JSON.stringify(resubOrder?.governance?.changeDraft)}`);
    }

    // 13) 主管周敏再次打开订单，点击原地审批条「批准」
    await openOrderDetail(page, 'demo-reviewer', ORDER_ID, ORDER_CODE);
    const approveBtn = page.locator('[data-ai-guide="order-detail.approval-bar"]').getByRole('button', { name: '批准', exact: true }).first();
    await record(
      '主管点击原地审批条「批准」',
      approveBtn,
      async el => {
        await el.click();
      },
      { scrollTop: true, afterMs: 700 },
    );

    // 填写审批意见并按需完成手写签字
    const approveDlg = page.getByRole('dialog').last();
    const approveNote = approveDlg.locator('textarea').first();
    if ((await approveNote.count()) > 0) {
      await approveNote.fill('工厂已确认面料齐套与 11-15 交期可行，同意追加 60 件及整单交期变更生效。');
    }
    const sigPad = approveDlg.locator('.mist-signature-pad').first();
    if ((await sigPad.count()) > 0 && (await sigPad.isVisible())) {
      await record(
        '当场手写签字确认变更生效',
        sigPad,
        async el => {
          await drawSignature(page, el);
        },
        { afterMs: 500 },
      );
    }

    // 14) 确认批准
    const confirmApproveBtn = approveDlg.getByRole('button', { name: /确认批准|批准/ }).last();
    await record(
      '点击「确认批准」令变更生效',
      confirmApproveBtn,
      async el => {
        await el.click();
      },
      { afterMs: 1600 },
    );

    // 断言变更已生效且无遗留草稿
    const stFinal = await readWorkspaceState(page);
    const finalOrder = stFinal.orders.find(o => o.id === ORDER_ID);
    const finalCoat = stFinal.orderLines.find(l => l.id === 'SO-G-2026-018-line-0');
    if (finalOrder?.governance?.changeDraft) {
      throw new Error(`变更批准后仍残留 changeDraft：${JSON.stringify(finalOrder.governance.changeDraft)}`);
    }
    if (finalOrder?.due !== '2026-11-15' || finalCoat?.qty !== 1260) {
      throw new Error(`变更未正确生效：due=${finalOrder?.due}, coat.qty=${finalCoat?.qty}`);
    }

    // result.webp: 回到顾言视角展示已生效订单（1,260 件 / 2026-11-15）
    await openOrderDetail(page, 'demo-sales', ORDER_ID, ORDER_CODE);
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      for (const el of document.querySelectorAll('*')) {
        if (el.scrollTop > 0) el.scrollTop = 0;
      }
    });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(700);
    if (errors.length) throw new Error(`${LESSON_DIR} 页面脚本错误：${errors.join('；')}`);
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
    console.log(`\n✓ ${LESSON_DIR}：${frames.length} 步 + result.webp → ${path.relative(ROOT, out)}`);
    console.log(`  订单：${ORDER_CODE} · 最终交期：${finalOrder.due} · 大衣数量：${finalCoat.qty} 件 · 审批轮次：${finalOrder.governance.rounds.length}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

void main().catch(err => {
  console.error('\n✗ 录制失败：', err);
  process.exit(1);
});
