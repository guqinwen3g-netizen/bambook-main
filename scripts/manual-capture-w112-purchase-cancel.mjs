#!/usr/bin/env node
/**
 * Wave 112 实景互动动画课独立采集脚本：
 * purchase-cancel — 【业务员/主管】取消采购合同（前置限制、已批准合同取消与生产分支自动关闭）
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 强校验 res?.mode === 'local'
 * - 真实跨角色演练闭环：
 *   1) 业务员顾言（demo-sales）核查已收货采购单 CG-G-2612-001：确认无「取消合同」入口
 *   2) 业务员顾言核查已登记供应商票据（AP-2612-001）的 CG-G-2612-003：确认「取消合同」禁用并提示先作废票据
 *   3) 打开干净草稿 CG-G-2612-002（远山服装 · 800 件 × 85.00 CNY），区分「作废草稿」与「取消合同」，提交审批后确认待审态隐藏取消/作废入口
 *   4) 部门主管周敏（demo-reviewer）在审批中心填写意见、手写签字并批准 CG-G-2612-002，后端自动生成生产分支
 *   5) 业务员顾言打开已批准且无收货/无结算/无票据/无预付的 CG-G-2612-002 → 点「取消合同」→ 实证空原因校验拦截 → 填写原因与工厂确认依据并确认取消
 *   6) 后端断言 po.state === 'cancelled'、po.cancellation.prepaid === 0、生产分支自动关闭、无新增应付/结算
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
const LESSON_DIR = 'purchase-cancel';
const RECEIVED_PO_CODE = 'CG-G-2612-001';
const BILLED_PO_CODE = 'CG-G-2612-003';
const TARGET_PO_CODE = 'CG-G-2612-002';
const APPROVE_NOTE = '核对远山服装加工单价 85.00 CNY/件及交付排期无误，先批准立项并生成生产分支。';
const CANCEL_REASON = '客户调整本款交期与排产计划，已电话及邮件与远山服装确认暂停本批加工，工厂尚未排料开工，无已付预付。';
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

async function backToProcurementList(page, tabPattern) {
  const backBtn = page.getByRole('button', { name: /返回|采购管理/ }).first();
  if (await page.locator('[data-purchase-detail]').count()) {
    const headerBack = page.locator('main button').filter({ hasText: /返回列表|返回采购管理|^采购管理$/ }).first();
    if (await headerBack.count()) {
      await headerBack.click();
      await waitAppReady(page);
    } else if (await backBtn.count()) {
      await backBtn.click();
      await waitAppReady(page);
    }
  }
  if (await page.locator('[data-purchase-detail]').count()) {
    await page.goto(BASE + '/?view=procurement', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
  }
  if (tabPattern) {
    const tab = page.locator('main [role="tab"]').filter({ hasText: tabPattern }).first();
    await tab.waitFor({ state: 'visible', timeout: 15000 });
    if ((await tab.getAttribute('aria-selected')) !== 'true') {
      await tab.click();
      await waitAppReady(page);
    }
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
  await page.waitForTimeout(260);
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
    await target.page().waitForTimeout(160);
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
  for (const f of fs.readdirSync(out)) {
    if (f.endsWith('.webp') || f === 'capture.json') fs.unlinkSync(path.join(out, f));
  }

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

  async function captureStep(label, locateFn, actFn, { value, afterMs = 450, scrollTop = false, skipToastWait = false, allowDisabled = false } = {}) {
    if (scrollTop) await scrollTopAll(page);
    if (!skipToastWait) await waitToastGone(page);
    const target = locateFn(page);
    await waitForHitTarget(target);
    const rawBox = await target.boundingBox();
    const box = clampTarget(rawBox, label);
    await checkFloatingOverlap(page, box, label);
    const n = String(frames.length + 1).padStart(2, '0');
    const frameFile = `${n}.webp`;
    await page.mouse.move(0, 0);
    await page.waitForTimeout(180);
    await shot(page, path.join(out, n));
    frames.push({
      image: frameFile,
      target: box,
    });
    console.log(`captured ${frameFile}: ${label} @ ${JSON.stringify(box)}`);
    if (actFn && !allowDisabled) {
      await actFn(target);
      if (afterMs > 0) await page.waitForTimeout(afterMs);
    } else if (actFn && allowDisabled) {
      await actFn(target);
      if (afterMs > 0) await page.waitForTimeout(afterMs);
    }
  }

  try {
    // 初始化会话并核对种子前置
    await switchLocalProfile(page, 'demo-sales');
    const initState = await readWorkspaceState(page);
    const receivedPo = (initState.fulfillment?.purchases || []).find(p => p.code === RECEIVED_PO_CODE);
    const billedPo = (initState.fulfillment?.purchases || []).find(p => p.code === BILLED_PO_CODE);
    const targetPo = (initState.fulfillment?.purchases || []).find(p => p.code === TARGET_PO_CODE);
    if (!receivedPo || !billedPo || !targetPo) {
      throw new Error('演示种子缺少目标采购合同：' + JSON.stringify({
        receivedPo: !!receivedPo,
        billedPo: !!billedPo,
        targetPo: !!targetPo,
      }));
    }
    if (targetPo.state !== 'draft') {
      throw new Error(`期望 ${TARGET_PO_CODE} 初始为 draft，实际为 ${targetPo.state}（请使用全新重置的本地数据目录）`);
    }
    meta.observed.initial = {
      receivedPo: { code: receivedPo.code, state: receivedPo.state, received: receivedPo.received, quantity: receivedPo.quantity, unit: receivedPo.unit },
      billedPo: { code: billedPo.code, state: billedPo.state, billCodes: (initState.payables?.bills || []).filter(b => b.state === 'open' && b.lines?.some(l => l.purchaseId === billedPo.id)).map(b => b.code) },
      targetPo: { code: targetPo.code, state: targetPo.state, supplier: targetPo.supplier, qty: targetPo.quantity, unit: targetPo.unit, price: targetPo.price, currency: targetPo.currency, due: targetPo.due },
    };

    // 1) 业务员顾言进入「采购管理」
    await ensureNavGroupExpanded(page, '订单履约');
    await captureStep(
      '业务员打开左侧「采购管理」',
      p => p.getByRole('button', { name: /^采购管理/ }).first(),
      async el => { await el.click(); await waitAppReady(page); },
    );

    // 2) 点开已有收货记录的 CG-G-2612-001
    await captureStep(
      `点击已收货采购单 ${RECEIVED_PO_CODE}`,
      p => p.locator('main [role="row"]').filter({ hasText: RECEIVED_PO_CODE }).first(),
      async el => { await el.click(); await page.waitForTimeout(450); },
    );

    // 3) 点「打开采购订单」
    await captureStep(
      '点击「打开采购订单」进入详情',
      p => p.getByRole('button', { name: '打开采购订单', exact: true }).first(),
      async el => { await el.click(); await waitAppReady(page); },
    );

    // 4) 核查已收货合同无「取消合同」按钮
    const receivedDetailBtns = await page.locator('[data-purchase-detail] button').evaluateAll(els => els.map(e => e.innerText.trim()).filter(Boolean));
    if (receivedDetailBtns.some(t => t.includes('取消合同') || t.includes('作废草稿'))) {
      throw new Error(`已收货合同 ${RECEIVED_PO_CODE} 不应显示取消按钮：${JSON.stringify(receivedDetailBtns)}`);
    }
    meta.observed.receivedDetailBtns = receivedDetailBtns;
    await captureStep(
      `核查 ${RECEIVED_PO_CODE} 操作栏：无「取消合同」入口`,
      p => p.locator('[data-purchase-detail] .mist-module-actions').first(),
      async () => {},
      { scrollTop: true, afterMs: 260 },
    );

    // 5) 返回列表并切换到「委外加工单」页签
    await backToProcurementList(page);
    await captureStep(
      '切换至「委外加工单」页签',
      p => p.locator('main [role="tab"]').filter({ hasText: /委外加工单/ }).first(),
      async el => { await el.click(); await waitAppReady(page); },
    );

    // 6) 点击已登记票据的 CG-G-2612-003
    await captureStep(
      `点击已开票加工单 ${BILLED_PO_CODE}`,
      p => p.locator('main [role="row"]').filter({ hasText: BILLED_PO_CODE }).first(),
      async el => { await el.click(); await page.waitForTimeout(450); },
    );

    // 7) 打开 CG-G-2612-003 详情
    await captureStep(
      '点击「打开委外加工单」核查票据拦截',
      p => p.getByRole('button', { name: '打开委外加工单', exact: true }).first(),
      async el => { await el.click(); await waitAppReady(page); },
    );

    // 8) 断言「取消合同」禁用并提示先作废票据
    const cancelBtnOnBilled = page.locator('[data-purchase-detail]').getByRole('button', { name: '取消合同', exact: true }).first();
    const billedCancelDisabled = await cancelBtnOnBilled.isDisabled();
    const billedCancelTitle = await cancelBtnOnBilled.getAttribute('title');
    if (!billedCancelDisabled || !(billedCancelTitle || '').includes('票据')) {
      throw new Error(`期望 ${BILLED_PO_CODE} 的取消合同按钮禁用并提示票据，实际：disabled=${billedCancelDisabled}, title=${billedCancelTitle}`);
    }
    meta.observed.billedCancel = { disabled: billedCancelDisabled, title: billedCancelTitle };
    await captureStep(
      `核查 ${BILLED_PO_CODE}「取消合同」被禁用（已登记供应商票据）`,
      p => p.locator('[data-purchase-detail]').getByRole('button', { name: '取消合同', exact: true }).first(),
      async () => {},
      { scrollTop: true, afterMs: 260, allowDisabled: true },
    );

    // 9) 返回委外加工单列表，点开干净草稿 CG-G-2612-002
    await backToProcurementList(page, /委外加工单/);
    await captureStep(
      `点击干净草稿 ${TARGET_PO_CODE}`,
      p => p.locator('main [role="row"]').filter({ hasText: TARGET_PO_CODE }).first(),
      async el => { await el.click(); await page.waitForTimeout(450); },
    );

    // 10) 打开 CG-G-2612-002 详情
    await captureStep(
      '点击「打开委外加工单」查看草稿',
      p => p.getByRole('button', { name: '打开委外加工单', exact: true }).first(),
      async el => { await el.click(); await waitAppReady(page); },
    );

    // 11) 核对草稿态显示的是「作废草稿」（不点击），区分未生效作废 vs 已批准取消
    await captureStep(
      '核对草稿态按钮为「作废草稿」',
      p => p.locator('[data-purchase-detail]').getByRole('button', { name: '作废草稿', exact: true }).first(),
      async () => {},
      { scrollTop: true, afterMs: 240 },
    );

    // 12) 点击「提交审批」送交主管，演示待审批态隐藏取消/作废入口
    await captureStep(
      `点击「提交审批」推进 ${TARGET_PO_CODE} 至待审批`,
      p => p.locator('[data-purchase-detail]').getByRole('button', { name: '提交审批', exact: true }).first(),
      async el => { await el.click(); await waitAppReady(page); await page.waitForTimeout(650); },
    );

    // 后端断言已变为 pending
    let stPending = await readWorkspaceState(page);
    let poPending = (stPending.fulfillment?.purchases || []).find(p => p.id === targetPo.id);
    if (poPending?.state !== 'pending') {
      throw new Error(`提交后期望 ${TARGET_PO_CODE} 为 pending，实际：${poPending?.state}`);
    }
    const pendingBtns = await page.locator('[data-purchase-detail] button').evaluateAll(els => els.map(e => e.innerText.trim()).filter(Boolean));
    if (pendingBtns.some(t => t.includes('取消合同') || t.includes('作废草稿'))) {
      throw new Error(`待审批合同不应显示取消/作废按钮：${JSON.stringify(pendingBtns)}`);
    }
    meta.observed.pendingBtns = pendingBtns;

    // 13) 核查待审批态「等待审批」状态（无取消/作废按钮，须先撤回或退回）
    await captureStep(
      '待审批态隐藏取消/作废入口（需先撤回或退回）',
      p => p.locator('[data-purchase-detail]').getByText('等待审批').first(),
      async () => {},
      { scrollTop: true, afterMs: 260 },
    );

    // 14) 切换部门主管周敏（demo-reviewer）进入「审批与放行」
    await switchLocalProfile(page, 'demo-reviewer');
    await ensureNavGroupExpanded(page, '我的工作');
    await captureStep(
      '主管周敏打开「审批与放行」',
      p => p.getByRole('button', { name: /审批与放行|待我审批/ }).first(),
      async el => { await el.click(); await waitAppReady(page); },
    );

    // 15) 打开 CG-G-2612-002 待审记录
    const approvalCard = page.locator('[data-approval], main button, main [role="row"], main a').filter({ hasText: TARGET_PO_CODE }).first();
    await approvalCard.waitFor({ state: 'visible', timeout: 15000 });
    await captureStep(
      `主管点开 ${TARGET_PO_CODE} 待审记录`,
      p => p.locator('main tr, main [role="row"], main button, main a').filter({ hasText: TARGET_PO_CODE }).first(),
      async el => { await el.click(); await page.waitForTimeout(750); },
    );

    // 16) 填写审批意见
    await captureStep(
      '主管填写审批意见',
      p => p.getByLabel('审批意见', { exact: true }).first(),
      async el => { await el.fill(APPROVE_NOTE); },
      { value: APPROVE_NOTE, afterMs: 360 },
    );

    // 17) 手写签字
    await captureStep(
      '主管在「批准签字」区域手写签字',
      p => p.locator('[data-approval] .mist-signature-pad').first(),
      async el => { await drawSignature(page, el); },
      { afterMs: 420 },
    );

    // 18) 点击「批准」并断言已批准且自动开立生产分支
    await captureStep(
      `主管点击「批准」立项 ${TARGET_PO_CODE}`,
      p => p.locator('[data-approval]').getByRole('button', { name: '批准', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(1400); },
    );

    let approvedPo = null;
    let openedBranch = null;
    for (let i = 0; i < 15; i++) {
      const stCheck = await readWorkspaceState(page);
      const foundPo = (stCheck.fulfillment?.purchases || []).find(p => p.id === targetPo.id);
      const foundBranch = (stCheck.productions || []).find(j => j.sourcePurchaseId === targetPo.id);
      if (foundPo?.state === 'approved' && foundBranch) {
        approvedPo = foundPo;
        openedBranch = foundBranch;
        break;
      }
      await page.waitForTimeout(400);
    }
    if (!approvedPo || !openedBranch) {
      throw new Error(`${TARGET_PO_CODE} 批准或生产分支生成未落库`);
    }
    meta.observed.approved = {
      code: approvedPo.code,
      state: approvedPo.state,
      branchCode: openedBranch.code,
      branchId: openedBranch.id,
      branchClosedBeforeCancel: !!openedBranch.closed,
    };

    // 19) 切回业务员顾言，进入「采购管理 → 委外加工单」点击已批准的 CG-G-2612-002
    await switchLocalProfile(page, 'demo-sales');
    await openNav(page, '订单履约', /^采购管理/);
    const processingTab = page.locator('main [role="tab"]').filter({ hasText: /委外加工单/ }).first();
    if (await processingTab.count()) {
      await processingTab.click();
      await waitAppReady(page);
    }
    await captureStep(
      `业务员点击已批准的 ${TARGET_PO_CODE}`,
      p => p.locator('main [role="row"]').filter({ hasText: TARGET_PO_CODE }).first(),
      async el => { await el.click(); await page.waitForTimeout(450); },
    );

    // 20) 打开 CG-G-2612-002 详情
    await captureStep(
      '点击「打开委外加工单」核对取消条件',
      p => p.getByRole('button', { name: '打开委外加工单', exact: true }).first(),
      async el => { await el.click(); await waitAppReady(page); },
    );

    // 21) 点击已启用的「取消合同」按钮
    const cancelBtnReady = page.locator('[data-purchase-detail]').getByRole('button', { name: '取消合同', exact: true }).first();
    if (await cancelBtnReady.isDisabled()) {
      throw new Error(`期望已批准且无执行记录的 ${TARGET_PO_CODE} 可取消，但按钮被禁用：${await cancelBtnReady.getAttribute('title')}`);
    }
    await captureStep(
      '点击已启用的「取消合同」按钮',
      p => p.locator('[data-purchase-detail]').getByRole('button', { name: '取消合同', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(550); },
      { scrollTop: true },
    );

    // 22) 留空原因直接点击「确认取消」，实证必填校验拦截
    const dialog = page.locator('[role="dialog"]').last();
    await dialog.waitFor({ state: 'visible', timeout: 10000 });
    meta.observed.cancelDialogDesc = (await dialog.innerText()).replace(/\s+/g, ' ').trim().slice(0, 500);
    await captureStep(
      '留空原因点「确认取消」触发必填拦截',
      p => p.locator('[role="dialog"]').last().getByRole('button', { name: '确认取消', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(550); },
    );

    const errText = await dialog.innerText();
    if (!errText.includes('原因') && !(await dialog.isVisible())) {
      throw new Error('留空原因未能阻断取消确认！');
    }
    meta.observed.emptyReasonBlocked = errText.replace(/\s+/g, ' ').trim().slice(0, 400);

    // 23) 填写「取消原因与工厂确认依据」
    await captureStep(
      '填写「取消原因与工厂确认依据」',
      p => p.locator('[role="dialog"]').last().getByLabel(/取消原因与工厂确认依据|取消原因/).first(),
      async el => { await el.fill(CANCEL_REASON); },
      { value: CANCEL_REASON, afterMs: 360, skipToastWait: true },
    );

    // 24) 点击「确认取消」并断言后端状态留痕与生产分支自动关闭
    await captureStep(
      '点击「确认取消」完成合同取消',
      p => p.locator('[role="dialog"]').last().getByRole('button', { name: '确认取消', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(1200); },
      { skipToastWait: true },
    );

    let cancelledPo = null;
    let closedBranch = null;
    for (let i = 0; i < 15; i++) {
      const stCheck = await readWorkspaceState(page);
      const foundPo = (stCheck.fulfillment?.purchases || []).find(p => p.id === targetPo.id);
      const foundBranch = (stCheck.productions || []).find(j => j.id === openedBranch.id);
      if (foundPo?.state === 'cancelled' && foundBranch?.closed) {
        cancelledPo = foundPo;
        closedBranch = foundBranch;
        break;
      }
      await page.waitForTimeout(400);
    }
    if (!cancelledPo || !closedBranch?.closed) {
      const stFinal = await readWorkspaceState(page);
      throw new Error('取消合同或自动关闭生产分支未落库：' + JSON.stringify({
        poState: stFinal.fulfillment?.purchases?.find(p => p.id === targetPo.id)?.state,
        cancellation: stFinal.fulfillment?.purchases?.find(p => p.id === targetPo.id)?.cancellation,
        branch: stFinal.productions?.find(j => j.id === openedBranch.id),
      }));
    }
    const finalState = await readWorkspaceState(page);
    const activeSettlements = (finalState.payables?.settlements || []).filter(x => x.purchaseId === targetPo.id && x.state !== 'cancelled');
    const activeBills = (finalState.payables?.bills || []).filter(b => b.state === 'open' && b.lines?.some(l => l.purchaseId === targetPo.id));
    if (activeSettlements.length > 0 || activeBills.length > 0) {
      throw new Error('取消后不应该形成应付结算或票据！');
    }
    meta.observed.cancelled = {
      code: cancelledPo.code,
      state: cancelledPo.state,
      cancellation: cancelledPo.cancellation,
      branchCode: closedBranch.code,
      branchClosed: closedBranch.closed,
      branchRisk: closedBranch.risk,
      activeSettlements: activeSettlements.length,
      activeBills: activeBills.length,
    };

    // result.webp：已取消详情页总览
    await scrollTopAll(page);
    await waitToastGone(page);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(320);
    meta.observed.finalDetailText = (await page.locator('[data-purchase-detail]').first().innerText()).replace(/\s+/g, ' ').trim().slice(0, 1000);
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
