#!/usr/bin/env node
/**
 * Wave 115 实景互动动画课独立采集脚本（第 91 课，一课抵四课）：
 * risk-lifecycle — 【业务员/主管】风险登记、处置方案、升级审批与关闭闭环
 *
 * 覆盖 wiki/matrix/coverage.json 中全部 4 项风险管理任务：
 *   1) risk-register         — 登记订单风险或把系统预警转为风险（platform.risk.save）
 *   2) risk-acknowledge-plan — 接手风险并制定处置方案与计划完成日（platform.risk.transition / plan）
 *   3) risk-escalate         — 就风险提交审批申请或撤回申请（platform.risk.escalate / withdraw）
 *   4) risk-close            — 主管审批批准关闭高风险 / 核验闭环留痕（platform.risk.decide）
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 强校验 res?.mode === 'local'
 * - 浮标重叠严格阻断（checkFloatingOverlap 命中即抛错）
 * - 空白帧严格阻断（像素亮度方差 < 12 或体积 < 8192B 即抛错）
 * - pageerror 严格阻断（errors 非空即抛错）
 * - 零硬编码本机用户目录路径
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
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
const LESSON_DIR = 'risk-lifecycle';
const VIEWPORT = { width: 1440, height: 900 };

const TARGET_ORDER_CODE = 'SO-G-2026-015';
const RISK_TITLE = 'SO-G-2026-015 面料缩水复测滞后影响开产';
const RISK_BASIS = '备料复测发现缩率超出合同公差 1.5%，需重新定型并核实交期影响，申请跨岗位协同跟踪。';
const ACK_NOTE = '已对接染整厂与跟单确认复测批次，今日内完成工艺评估与交期排期。';
const PLAN_TEXT = '1) 安排染整厂加急二次预缩定型并在 48 小时内复测；2) 同步准备同色备选坯布；3) 每日下午核对工厂回传报告。';
const ESC_DRAFT_REASON = '初版申请，待补充二次预缩复测合格单据。';
const WITHDRAW_REASON = '需补充二次预缩复测合格报告后再重新提交关闭申请。';
const ESC_FINAL_REASON = '二次预缩定型复测合格，缩率恢复至合同公差内，开产排期不受影响，申请正式关闭。';
const APPROVE_NOTE = '已复核二次预缩复测结论与排期影响，同意正式关闭该风险。';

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

function addDays(baseIso, days) {
  const dt = new Date(`${baseIso}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function shanghaiToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = k => parts.find(p => p.type === k).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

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

async function switchLocalProfile(page, profileId, targetPath = '/') {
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
  await page.goto(BASE + targetPath, { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
  return res;
}

async function readWorkspaceDetail(page) {
  return page.evaluate(async () => {
    const list = await (await fetch('/api/mist/workspaces')).json();
    let ws = list.workspaces?.[0];
    if (!ws) {
      const def = await (await fetch('/api/mist/workspaces/default')).json();
      ws = def.workspace || def;
      return ws;
    }
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return detail.workspace || detail;
  });
}

async function postCommandRaw(page, wsId, expectedRevision, command) {
  const reqId = randomUUID();
  return page.evaluate(
    async ({ wsId, expectedRevision, command, reqId }) => {
      const r = await fetch(`/api/mist/workspaces/${encodeURIComponent(wsId)}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: reqId, expectedRevision, command }),
      });
      const text = await r.text();
      let body = null;
      try { body = JSON.parse(text); } catch { body = { raw: text }; }
      return { status: r.status, body };
    },
    { wsId, expectedRevision, command, reqId },
  );
}

async function scrollTopAll(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('main, .mist-main, .mist-shell-main, .mist-drawer-body')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
  await page.waitForTimeout(200);
}

function clampTarget(box, label) {
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`找不到目标框（${label}）：${JSON.stringify(box)}`);
  }
  const x = Math.max(0, Math.min(VIEWPORT.width - 1, Math.round(box.x)));
  const y = Math.max(0, Math.min(VIEWPORT.height - 1, Math.round(box.y)));
  const width = Math.max(1, Math.min(VIEWPORT.width - x, Math.round(box.width)));
  const height = Math.max(1, Math.min(VIEWPORT.height - y, Math.round(box.height)));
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

async function signPad(page) {
  const canvas = page.locator('.mist-signature-pad canvas, canvas[aria-label*="签"], canvas').last();
  await canvas.waitFor({ state: 'visible', timeout: 10000 });
  const box = await canvas.boundingBox();
  if (!box || box.width < 40 || box.height < 20) {
    throw new Error('找不到可用的手写签名画布');
  }
  const x0 = box.x + box.width * 0.18;
  const y0 = box.y + box.height * 0.62;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  const pts = [
    [0.24, 0.34], [0.31, 0.64], [0.39, 0.42], [0.49, 0.58],
    [0.58, 0.36], [0.68, 0.60], [0.79, 0.48],
  ];
  for (const [fx, fy] of pts) {
    await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy, { steps: 6 });
  }
  await page.mouse.up();
  await page.waitForTimeout(260);
}

function dialogField(page, labelRe) {
  return page.locator('.mist-dialog').last().getByLabel(labelRe).first();
}

async function expandNavGroupFor(page, selector) {
  const item = page.locator(selector).first();
  const groupClosed = await item.evaluate(el => {
    const grp = el.closest('.mist-nav-group');
    return !!grp && grp.getAttribute('data-closed') === 'true';
  }).catch(() => false);
  if (groupClosed) {
    await item.evaluate(el => {
      const grp = el.closest('.mist-nav-group');
      const head = grp?.querySelector('.mist-nav-head');
      if (head instanceof HTMLElement) head.click();
    });
    await page.waitForTimeout(350);
  }
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(out)) {
    if (f.endsWith('.webp') || f === 'capture.json') fs.unlinkSync(path.join(out, f));
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  const frames = [];
  const meta = { observed: {} };
  const today = shanghaiToday();
  const planDue = addDays(today, 5);
  meta.observed.today = today;
  meta.observed.planDue = planDue;

  async function captureStep(label, locateFn, actFn, { afterMs = 450, scrollTop = false, skipToastWait = false, checkOverlap = true } = {}) {
    if (scrollTop) await scrollTopAll(page);
    if (!skipToastWait) await waitToastGone(page);
    const target = locateFn(page);
    await waitForHitTarget(target);
    const rawBox = await target.boundingBox();
    const box = clampTarget(rawBox, label);
    if (checkOverlap) await checkFloatingOverlap(page, box, label);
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
    if (actFn) {
      await actFn(target);
      if (afterMs > 0) await page.waitForTimeout(afterMs);
    }
  }

  try {
    // Step 1: 业务员顾言登录，展开「财务与成本」分组后从左侧导航进入「风险管理与合规」
    await switchLocalProfile(page, 'demo-sales', '/');
    const initWs = await readWorkspaceDetail(page);
    const so15 = (initWs.state.orders || []).find(o => o.code === TARGET_ORDER_CODE);
    if (!so15) throw new Error(`未找到目标订单 ${TARGET_ORDER_CODE}`);
    const otherSupplierRisk = (initWs.state.platform?.risks || []).find(r => r.source?.kind === 'supplier' && r.state !== 'Resolved');
    meta.observed.orderId = so15.id;
    meta.observed.orderLabel = `${so15.code} · ${so15.customer}`;
    meta.observed.initialRiskCount = (initWs.state.platform?.risks || []).length;

    await expandNavGroupFor(page, 'button[data-ai-guide="nav.risks"]');
    await captureStep(
      '左侧导航进入「风险管理与合规」',
      p => p.locator('button[data-ai-guide="nav.risks"]').first(),
      async t => { await t.click(); await waitAppReady(page); },
      { afterMs: 500, scrollTop: true },
    );

    // 确认在风险页且预警 tab 活跃
    const h1Text = await page.locator('main h1').first().innerText();
    if (!h1Text.includes('风险管理与合规')) {
      throw new Error(`未进入风险管理与合规页，当前 h1=${h1Text}`);
    }
    // Step 2: 浏览预警并按类型筛选「交期」
    const signalCount = await page.locator('main .mist-tr:not(.mist-tr-empty)').count();
    meta.observed.signalCount = signalCount;

    await captureStep(
      '在预警页签按类型筛选「交期」',
      p => p.locator('main').getByRole('button', { name: /交期\s*\d*/ }).first(),
      async t => { await t.click(); },
      { afterMs: 350, scrollTop: true },
    );

    // Step 3: 点开一条交期预警行查看右侧预览依据（若交期无预警则切回全部类型）
    const deliveryRows = await page.locator('main .mist-tr:not(.mist-tr-empty)').count();
    meta.observed.deliverySignalCount = deliveryRows;
    if (deliveryRows === 0) {
      await page.locator('main').getByRole('button', { name: /全部类型/ }).first().click();
      await page.waitForTimeout(300);
    }
    await captureStep(
      '点开一条系统预警查看依据与原记录入口',
      p => p.locator('main .mist-tr:not(.mist-tr-empty)').first(),
      async t => { await t.click(); },
      { afterMs: 450 },
    );
    const sigDetailText = await page.locator('[data-signal-detail], .mist-preview-summary, main aside').first().innerText().catch(() => '');
    meta.observed.sampleSignalTitle = sigDetailText.split('\n').filter(Boolean).slice(0, 3).join(' | ');

    // 关闭预警抽屉（如有）以便点右上角「手工登记」
    const closeBtn = page.locator('.mist-drawer-close, [aria-label="关闭"], [aria-label="Close"]').first();
    if (await closeBtn.isVisible().catch(() => false)) {
      await closeBtn.click();
      await page.waitForTimeout(300);
    }

    // 切回全部类型
    const allTypeBtn = page.locator('main').getByRole('button', { name: /全部类型/ }).first();
    if (await allTypeBtn.isVisible().catch(() => false)) {
      await allTypeBtn.click();
      await page.waitForTimeout(260);
    }

    // Step 4: 点击右上角主按钮「手工登记」
    await captureStep(
      '点击「手工登记」新建风险',
      p => p.locator('button[data-ai-guide="risks.create"]').first(),
      async t => { await t.click(); await page.locator('.mist-dialog').last().waitFor({ state: 'visible', timeout: 10000 }); },
      { afterMs: 350, scrollTop: true },
    );

    // Step 5: 确认「来源类型」为「订单」
    await captureStep(
      '确认来源类型为「订单」',
      p => dialogField(p, /来源类型/),
      async t => { await t.selectOption('order'); },
      { afterMs: 260 },
    );

    // Step 6: 选择来源订单 SO-G-2026-015
    await captureStep(
      `选择来源订单 ${TARGET_ORDER_CODE}`,
      p => dialogField(p, /来源订单/),
      async t => { await t.selectOption(so15.id); },
      { afterMs: 260 },
    );

    // Step 7: 选择风险类型「交期」
    await captureStep(
      '选择风险类型「交期」',
      p => dialogField(p, /风险类型/),
      async t => { await t.selectOption('delivery'); },
      { afterMs: 220 },
    );

    // Step 8: 填写风险标题
    await captureStep(
      '填写风险标题',
      p => dialogField(p, /风险标题/),
      async t => { await t.fill(RISK_TITLE); },
      { afterMs: 220 },
    );

    // Step 9: 选择风险等级「严重」（高风险，关闭须经主管审批）
    await captureStep(
      '选择风险等级「严重」',
      p => dialogField(p, /风险等级/),
      async t => { await t.selectOption('critical'); },
      { afterMs: 260 },
    );

    // Step 10: 填写事实与依据
    await captureStep(
      '填写事实与依据',
      p => dialogField(p, /事实与依据/),
      async t => { await t.fill(RISK_BASIS); },
      { afterMs: 240 },
    );

    // Step 11: 提交「登记」（platform.risk.save）
    await captureStep(
      '点击「登记」提交风险记录',
      p => p.locator('.mist-dialog').last().getByRole('button', { name: /^登记$/ }).first(),
      async t => {
        await t.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'hidden', timeout: 12000 });
      },
      { afterMs: 650 },
    );

    const afterSaveWs = await readWorkspaceDetail(page);
    const createdRisk = (afterSaveWs.state.platform?.risks || []).find(r => r.title === RISK_TITLE);
    if (!createdRisk || createdRisk.state !== 'Open' || createdRisk.level !== 'critical') {
      throw new Error(`风险登记断言失败：${JSON.stringify(createdRisk)}`);
    }
    meta.observed.riskId = createdRisk.id;
    meta.observed.riskStateAfterSave = createdRisk.state;

    // 宽屏 1440px 下 ListDetail 右栏显示 PreviewSummary，需点击「打开风险详情」进入完整详情操作区
    if (!(await page.locator('[data-risk-detail]').first().isVisible().catch(() => false))) {
      await captureStep(
        '点击「打开风险详情」进入闭环操作页',
        p => p.getByRole('button', { name: /打开风险详情/ }).first(),
        async t => {
          await t.click();
          await page.locator('[data-risk-detail]').first().waitFor({ state: 'visible', timeout: 12000 });
        },
        { afterMs: 500 },
      );
    }

    // 后端反向断言：业务员对他人供应商来源风险无权操作（403）
    if (otherSupplierRisk) {
      const foreignRes = await postCommandRaw(page, afterSaveWs.id, afterSaveWs.revision, {
        type: 'platform.risk.transition',
        payload: { id: otherSupplierRisk.id, state: 'Acknowledged', resolution: '越权测试' },
      });
      if (foreignRes.status !== 403) {
        throw new Error(`期望业务员操作供应商风险返回 403，实际 ${foreignRes.status}: ${JSON.stringify(foreignRes.body)}`);
      }
      meta.observed.foreignSupplierRiskStatus = foreignRes.status;
    }

    // Step 12: 在详情点击「接手」（platform.risk.transition -> Acknowledged）
    await captureStep(
      '在风险详情点击「接手」',
      p => p.locator('[data-risk-detail]').getByRole('button', { name: /^接手$/ }).first(),
      async t => { await t.click(); await page.locator('.mist-dialog').last().waitFor({ state: 'visible', timeout: 10000 }); },
      { afterMs: 320 },
    );

    // Step 13: 填写接手说明
    await captureStep(
      '填写接手说明',
      p => dialogField(p, /接手说明/),
      async t => { await t.fill(ACK_NOTE); },
      { afterMs: 220 },
    );

    // Step 14: 确认接手
    await captureStep(
      '点击「确认接手」',
      p => p.locator('.mist-dialog').last().getByRole('button', { name: /^确认接手$/ }).first(),
      async t => {
        await t.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'hidden', timeout: 12000 });
      },
      { afterMs: 600 },
    );

    const afterAckWs = await readWorkspaceDetail(page);
    const ackedRisk = (afterAckWs.state.platform?.risks || []).find(r => r.id === createdRisk.id);
    if (!ackedRisk || ackedRisk.state !== 'Acknowledged') {
      throw new Error(`风险接手断言失败：${JSON.stringify(ackedRisk)}`);
    }
    meta.observed.riskStateAfterAck = ackedRisk.state;

    // Step 15: 点击「制定处置方案」
    await captureStep(
      '点击「制定处置方案」',
      p => p.locator('[data-risk-detail]').getByRole('button', { name: /^制定处置方案$/ }).first(),
      async t => { await t.click(); await page.locator('.mist-dialog').last().waitFor({ state: 'visible', timeout: 10000 }); },
      { afterMs: 320 },
    );

    // Step 16: 填写处置方案
    await captureStep(
      '填写处置方案内容',
      p => dialogField(p, /处置方案/),
      async t => { await t.fill(PLAN_TEXT); },
      { afterMs: 220 },
    );

    // Step 17: 填写计划完成日并查看保存
    await captureStep(
      '选择计划完成日',
      p => dialogField(p, /计划完成日/),
      async t => { await t.fill(planDue); },
      { afterMs: 240 },
    );

    // Step 18: 点击「保存」（platform.risk.plan -> InProgress）
    await captureStep(
      '点击「保存」提交处置方案',
      p => p.locator('.mist-dialog').last().getByRole('button', { name: /^保存$/ }).first(),
      async t => {
        await t.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'hidden', timeout: 12000 });
      },
      { afterMs: 600 },
    );

    const afterPlanWs = await readWorkspaceDetail(page);
    const plannedRisk = (afterPlanWs.state.platform?.risks || []).find(r => r.id === createdRisk.id);
    if (!plannedRisk || plannedRisk.state !== 'InProgress' || plannedRisk.planDue !== planDue) {
      throw new Error(`处置方案断言失败：${JSON.stringify(plannedRisk)}`);
    }
    meta.observed.riskStateAfterPlan = plannedRisk.state;

    // 后端反向断言：严重风险不能由业务员直接关闭（422 PRECONDITION）
    const directCloseRes = await postCommandRaw(page, afterPlanWs.id, afterPlanWs.revision, {
      type: 'platform.risk.transition',
      payload: { id: createdRisk.id, state: 'Resolved', resolution: '绕过审批直关测试' },
    });
    if (directCloseRes.status !== 422 || directCloseRes.body?.error?.code !== 'PRECONDITION') {
      throw new Error(`期望业务员直接关闭严重风险返回 422 PRECONDITION，实际 ${directCloseRes.status}: ${JSON.stringify(directCloseRes.body)}`);
    }
    meta.observed.directCloseHighRiskStatus = directCloseRes.status;
    meta.observed.directCloseHighRiskCode = directCloseRes.body?.error?.code;

    // Step 19: 点击「申请关闭」（高风险无直接关闭按钮）
    await captureStep(
      '点击「申请关闭」提交主管审批',
      p => p.locator('[data-risk-detail]').getByRole('button', { name: /^申请关闭$/ }).first(),
      async t => { await t.click(); await page.locator('.mist-dialog').last().waitFor({ state: 'visible', timeout: 10000 }); },
      { afterMs: 320 },
    );

    // Step 20: 填写初版申请依据并提交（后续演示撤回）
    await captureStep(
      '填写初版关闭申请依据',
      p => dialogField(p, /依据与申请范围/),
      async t => { await t.fill(ESC_DRAFT_REASON); },
      { afterMs: 220 },
    );

    await captureStep(
      '点击「提交审批」发起申请',
      p => p.locator('.mist-dialog').last().getByRole('button', { name: /^提交审批$/ }).first(),
      async t => {
        await t.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'hidden', timeout: 12000 });
        await page.locator('[data-risk-escalation]').first().waitFor({ state: 'visible', timeout: 12000 });
      },
      { afterMs: 600 },
    );

    const afterEsc1Ws = await readWorkspaceDetail(page);
    const esc1Risk = (afterEsc1Ws.state.platform?.risks || []).find(r => r.id === createdRisk.id);
    if (!esc1Risk || esc1Risk.state !== 'Escalated' || !(esc1Risk.escalations || []).some(e => e.decision === 'pending')) {
      throw new Error(`首次升级申请断言失败：${JSON.stringify(esc1Risk)}`);
    }
    const esc1Id = esc1Risk.escalations.find(e => e.decision === 'pending').id;

    // 后端反向断言：业务员不能自审（403）
    const selfDecideRes = await postCommandRaw(page, afterEsc1Ws.id, afterEsc1Ws.revision, {
      type: 'platform.risk.decide',
      payload: { id: createdRisk.id, escalationId: esc1Id, decision: 'approved', note: '自审测试' },
    });
    if (selfDecideRes.status !== 403) {
      throw new Error(`期望业务员自审返回 403，实际 ${selfDecideRes.status}: ${JSON.stringify(selfDecideRes.body)}`);
    }
    meta.observed.selfDecideStatus = selfDecideRes.status;

    // Step 22: 演示撤回申请（覆盖 risk-escalate 的 platform.risk.withdraw）
    await captureStep(
      '在待审批横幅点击「撤回申请」',
      p => p.locator('[data-risk-escalation]').getByRole('button', { name: /^撤回申请$/ }).first(),
      async t => { await t.click(); await page.locator('.mist-dialog').last().waitFor({ state: 'visible', timeout: 10000 }); },
      { afterMs: 320 },
    );

    // Step 23: 填写撤回原因并确认撤回
    await captureStep(
      '填写撤回原因并确认撤回',
      p => dialogField(p, /撤回原因/),
      async t => {
        await t.fill(WITHDRAW_REASON);
        await page.waitForTimeout(200);
        await page.locator('.mist-dialog').last().getByRole('button', { name: /^撤回$/ }).first().click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'hidden', timeout: 12000 });
      },
      { afterMs: 600 },
    );

    const afterWithdrawWs = await readWorkspaceDetail(page);
    const withdrawnRisk = (afterWithdrawWs.state.platform?.risks || []).find(r => r.id === createdRisk.id);
    if (!withdrawnRisk || withdrawnRisk.state !== 'InProgress' || (withdrawnRisk.escalations || []).some(e => e.decision === 'pending')) {
      throw new Error(`撤回申请断言失败：${JSON.stringify(withdrawnRisk)}`);
    }
    meta.observed.riskStateAfterWithdraw = withdrawnRisk.state;

    // Step 24: 重新提交正式「申请关闭」（含完整复测依据）
    await captureStep(
      '补充报告后再次点击「申请关闭」',
      p => p.locator('[data-risk-detail]').getByRole('button', { name: /^申请关闭$/ }).first(),
      async t => {
        await t.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'visible', timeout: 10000 });
        await dialogField(page, /依据与申请范围/).fill(ESC_FINAL_REASON);
        await page.waitForTimeout(200);
        await page.locator('.mist-dialog').last().getByRole('button', { name: /^提交审批$/ }).first().click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'hidden', timeout: 12000 });
        await page.locator('[data-risk-escalation]').first().waitFor({ state: 'visible', timeout: 12000 });
      },
      { afterMs: 600 },
    );

    const afterEsc2Ws = await readWorkspaceDetail(page);
    const esc2Risk = (afterEsc2Ws.state.platform?.risks || []).find(r => r.id === createdRisk.id);
    if (!esc2Risk || esc2Risk.state !== 'Escalated') {
      throw new Error(`重提关闭申请断言失败：${JSON.stringify(esc2Risk)}`);
    }
    meta.observed.riskStateAfterEsc2 = esc2Risk.state;

    // Step 25: 切换主管周敏（demo-reviewer），进入「审批与放行」中心选中该条风险关闭审批
    await switchLocalProfile(page, 'demo-reviewer', '/');
    await page.locator('.mist-nav-group button, .mist-nav-group a').filter({ hasText: /审批/ }).first().click().catch(async () => {
      await page.goto(BASE + '/?view=approvals', { waitUntil: 'domcontentloaded' });
    });
    await waitAppReady(page);
    // 确保处于审批页
    const appH1 = await page.locator('main h1').first().innerText().catch(() => '');
    if (!appH1.includes('审批')) {
      await page.goto(BASE + '/?view=approvals', { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);
    }
    const riskApprovalRow = page.locator('main .mist-tr:not(.mist-tr-empty)').filter({ hasText: RISK_TITLE }).first();
    await riskApprovalRow.waitFor({ state: 'visible', timeout: 15000 });

    await captureStep(
      '主管在「审批与放行」选中风险关闭审批',
      () => riskApprovalRow,
      async t => { await t.click(); },
      { afterMs: 500, scrollTop: true },
    );

    // 探测是否需要手写签字
    const noteBox = page.locator('main textarea').first();
    await noteBox.waitFor({ state: 'visible', timeout: 10000 });
    await noteBox.fill(APPROVE_NOTE);
    await page.waitForTimeout(250);

    const hasSigPad = await page.locator('.mist-signature-pad canvas').first().isVisible().catch(() => false);
    meta.observed.approvalRequiresSignature = hasSigPad;
    if (hasSigPad) {
      await signPad(page);
    }

    // Step 26: 主管点击「批准」完成风险关闭审批
    await captureStep(
      '主管填写意见并点击「批准」正式关闭风险',
      p => p.locator('main').getByRole('button', { name: /^批准$/ }).first(),
      async t => { await t.click(); },
      { afterMs: 900 },
    );

    const afterApproveWs = await readWorkspaceDetail(page);
    const closedRisk = (afterApproveWs.state.platform?.risks || []).find(r => r.id === createdRisk.id);
    if (!closedRisk || closedRisk.state !== 'Resolved' || closedRisk.disposition !== 'closed') {
      throw new Error(`主管批准关闭断言失败：${JSON.stringify(closedRisk)}`);
    }
    meta.observed.closedRisk = {
      state: closedRisk.state,
      disposition: closedRisk.disposition,
      closedBy: closedRisk.closedBy,
      escalationsCount: (closedRisk.escalations || []).length,
    };

    // 后端反向断言：已关闭风险不可重复关闭（409 CONFLICT）
    const reopenAttempt = await postCommandRaw(page, afterApproveWs.id, afterApproveWs.revision, {
      type: 'platform.risk.transition',
      payload: { id: createdRisk.id, state: 'Resolved', resolution: '重复关闭测试' },
    });
    if (reopenAttempt.status !== 409) {
      throw new Error(`期望已关闭风险重复关闭返回 409，实际 ${reopenAttempt.status}`);
    }
    meta.observed.duplicateCloseStatus = reopenAttempt.status;

    // 后端反向断言：QC 与后勤无 risk:read，调用 platform.risk.save 返回 403
    for (const deniedProfile of ['demo-qc', 'demo-warehouse']) {
      await switchLocalProfile(page, deniedProfile, '/');
      const deniedWs = await readWorkspaceDetail(page);
      const deniedRes = await postCommandRaw(page, deniedWs.id, deniedWs.revision, {
        type: 'platform.risk.save',
        payload: {
          title: '越权登记验证',
          level: 'warning',
          type: 'other',
          owner: '测试',
          basis: '权限边界验证',
          source: { kind: 'order', id: so15.id },
        },
      });
      if (deniedRes.status !== 403) {
        throw new Error(`期望 ${deniedProfile} 调用 platform.risk.save 返回 403，实际 ${deniedRes.status}`);
      }
      meta.observed[`${deniedProfile}SaveStatus`] = deniedRes.status;
    }

    // 切回主管周敏，在「风险台账 → 已关闭」打开该条已关闭风险完整详情拍摄 result.webp
    await switchLocalProfile(page, 'demo-reviewer', '/');
    await expandNavGroupFor(page, 'button[data-ai-guide="nav.risks"]');
    await page.locator('button[data-ai-guide="nav.risks"]').first().click();
    await waitAppReady(page);
    await page.locator('main [role="tab"]').filter({ hasText: /风险台账/ }).first().click();
    await page.waitForTimeout(350);
    await page.locator('main').getByRole('button', { name: /已关闭\s*\d*/ }).first().click();
    await page.waitForTimeout(350);
    const closedRow = page.locator('main .mist-tr:not(.mist-tr-empty)').filter({ hasText: RISK_TITLE }).first();
    await closedRow.waitFor({ state: 'visible', timeout: 12000 });
    await closedRow.click();
    await page.waitForTimeout(450);
    await waitToastGone(page);
    await scrollTopAll(page);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);

    // 打开完整详情页以便 result.webp 清晰呈现「已关闭 · 经审批关闭」、进度清单、审批记录与时间线
    const openFullBtn = page.getByRole('button', { name: /打开风险详情/ }).first();
    if (await openFullBtn.isVisible().catch(() => false)) {
      await openFullBtn.click();
      await page.waitForTimeout(450);
    }
    await page.locator('[data-risk-detail]').first().waitFor({ state: 'visible', timeout: 12000 });
    await scrollTopAll(page);
    await shot(page, path.join(out, 'result'));
    console.log('captured result.webp: closed risk full detail');

    if (errors.length) {
      throw new Error('页面运行时报错（阻断）：\n' + errors.join('\n'));
    }

    const captureJson = {
      viewport: VIEWPORT,
      frames,
      result: 'result.webp',
      provenance: {
        softwareCommit: COMMIT,
        capturedAt: new Date().toISOString(),
      },
      observed: meta.observed,
    };
    fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify(captureJson, null, 2) + '\n');
    console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR}`);
    console.log('OBSERVED:', JSON.stringify(meta.observed, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
