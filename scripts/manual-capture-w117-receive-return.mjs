#!/usr/bin/env node
/**
 * Wave 117 实景互动动画课独立采集脚本（第 92 课）：
 * receive-return — 【采购/跟单】采购收货拒收后的退换登记与冲回
 *
 * 覆盖 wiki/matrix/coverage.json 中的 receive-return 任务：
 *   - fulfillment.procurement.return
 *   - fulfillment.procurement.return.reverse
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
 * - 仅使用模拟种子数据，零真实客户/工厂/供应商/员工名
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
const LESSON_DIR = 'receive-return';
const VIEWPORT = { width: 1440, height: 900 };

const TARGET_PO_CODE = 'CG-F-2612-001';
const GARMENT_PO_CODE = 'CG-G-2612-002';
const RETURN_NO_FIRST = 'TH-2612-001';
const RETURN_FREIGHT = '120';
const RETURN_DEDUCTION = '80';
const RETURN_EVIDENCE = '华盛毛纺赵琳邮件确认：色差 20 米退回补发，运费由供应商承担，另扣复检与损耗折让 80 元。';
const REVERSE_REASON = '退货单号录入有误，冲回后按正确单号重新登记。';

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

async function postCommandRaw(page, wsId, expectedRevision, command, extra = {}) {
  const reqId = randomUUID();
  return page.evaluate(
    async ({ wsId, expectedRevision, command, reqId, extra }) => {
      const r = await fetch(`/api/mist/workspaces/${encodeURIComponent(wsId)}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: reqId, expectedRevision, command, ...extra }),
      });
      const text = await r.text();
      let body = null;
      try { body = JSON.parse(text); } catch { body = { raw: text }; }
      return { status: r.status, body };
    },
    { wsId, expectedRevision, command, reqId, extra },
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

function dialogField(page, labelRe) {
  return page.locator('.mist-dialog').last().getByLabel(labelRe).first();
}

async function expandNavGroupFor(page, locator) {
  const groupClosed = await locator.evaluate(el => {
    const grp = el.closest('.mist-nav-group');
    return !!grp && grp.getAttribute('data-closed') === 'true';
  }).catch(() => false);
  if (groupClosed) {
    await locator.evaluate(el => {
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
  meta.observed.today = today;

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
    frames.push({ image: frameFile, target: box });
    console.log(`captured ${frameFile}: ${label} -> ${JSON.stringify(box)}`);
    if (actFn) {
      await actFn(target);
      if (afterMs > 0) await page.waitForTimeout(afterMs);
    }
  }

  try {
    // 身份切换：面料部采购经办 沈禾（demo-buyer，持有 procurement:write）
    const sessionRes = await switchLocalProfile(page, 'demo-buyer', '/');
    meta.observed.buyerProfile = {
      id: sessionRes.user.id,
      name: sessionRes.user.displayName,
      department: sessionRes.user.department,
      hasProcurementWrite: (sessionRes.user.permissions || []).includes('procurement:write'),
    };
    if (!meta.observed.buyerProfile.hasProcurementWrite) {
      throw new Error('demo-buyer 缺少 procurement:write 权限');
    }

    // 核对种子基线
    const initWs = await readWorkspaceDetail(page);
    const targetPo = initWs.state.fulfillment.purchases.find(p => p.code === TARGET_PO_CODE);
    if (!targetPo || targetPo.state !== 'approved') {
      throw new Error(`找不到已批准目标合同 ${TARGET_PO_CODE}`);
    }
    const targetReceipt = initWs.state.fulfillment.receipts.find(r => r.purchaseId === targetPo.id && r.rejected > 0 && !r.reversed);
    if (!targetReceipt) {
      throw new Error(`找不到 ${TARGET_PO_CODE} 带拒收数量的有效收货记录`);
    }
    if ((targetReceipt.returns || []).length > 0) {
      throw new Error(`预期种子 ${TARGET_PO_CODE} 收货记录尚无退换记录，实际有 ${targetReceipt.returns.length} 条`);
    }
    meta.observed.targetPo = {
      id: targetPo.id,
      code: targetPo.code,
      supplier: targetPo.supplier,
      description: targetPo.description,
      quantity: targetPo.quantity,
      unit: targetPo.unit,
      received: targetPo.received,
      currency: targetPo.currency,
      receiptId: targetReceipt.id,
      receiptDate: targetReceipt.date,
      receiptQty: targetReceipt.quantity,
      receiptRejected: targetReceipt.rejected,
      receiptLocation: targetReceipt.location,
    };

    // Step 1: 在左侧「订单履约」点击「采购管理」
    const procNav = page.locator('.mist-nav-group button, .mist-nav-group a').filter({ hasText: /^采购管理$/ }).first();
    await expandNavGroupFor(page, procNav);
    await captureStep(
      '在左侧点击「采购管理」',
      () => procNav,
      async t => {
        await t.click();
        await waitAppReady(page);
      },
      { afterMs: 500, scrollTop: true },
    );

    // Step 2: 点击「面料业务」板块筛选
    await captureStep(
      '点击「面料业务」视图筛选',
      p => p.locator('main button').filter({ hasText: /^面料业务/ }).first(),
      async t => {
        await t.click();
        await page.waitForTimeout(400);
      },
      { afterMs: 400 },
    );

    // Step 3: 选中带拒收数量的已批准采购合同 CG-F-2612-001
    await captureStep(
      `选中采购合同 ${TARGET_PO_CODE}`,
      p => p.locator('main .mist-tr:not(.mist-tr-empty)').filter({ hasText: TARGET_PO_CODE }).first(),
      async t => {
        await t.click();
      },
      { afterMs: 500 },
    );

    // Step 4: 在右侧预览卡片底部点击「打开采购订单」
    await captureStep(
      '点击「打开采购订单」进入详情',
      p => p.getByRole('button', { name: /打开采购订单/ }).first(),
      async t => {
        await t.click();
        await page.locator(`[data-purchase-detail="${targetPo.id}"]`).first().waitFor({ state: 'visible', timeout: 15000 });
        await waitAppReady(page);
      },
      { afterMs: 500 },
    );

    // 滚动到「拒收退换」区块
    const returnsBlock = page.locator(`[data-receipt-returns="${targetReceipt.id}"]`).first();
    await returnsBlock.waitFor({ state: 'visible', timeout: 12000 });
    await returnsBlock.scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);

    // Step 5: 点击「登记退货 / 换货」
    await captureStep(
      '在「拒收退换」区块点击「登记退货 / 换货」',
      () => returnsBlock.getByRole('button', { name: /^登记退货 \/ 换货$/ }).first(),
      async t => {
        await t.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'visible', timeout: 10000 });
      },
      { afterMs: 400 },
    );

    // Step 6: 核对/填写退回数量
    await captureStep(
      '核对并填写「退回数量（米）」为 20',
      p => dialogField(p, /退回数量/),
      async t => {
        await t.fill('20');
      },
      { afterMs: 250 },
    );

    // Step 7: 选择供应商处理 = 供应商补发（补货另行收货）
    await captureStep(
      '选择「供应商处理」为供应商补发',
      p => dialogField(p, /供应商处理/),
      async t => {
        await t.selectOption('replace');
      },
      { afterMs: 250 },
    );

    // Step 8: 确认/填写退回日期
    await captureStep(
      '填写「退回日期」',
      p => dialogField(p, /退回日期/),
      async t => {
        await t.fill(today);
      },
      { afterMs: 250 },
    );

    // Step 9: 填写退货单号
    await captureStep(
      '填写「退货单号」',
      p => dialogField(p, /退货单号/),
      async t => {
        await t.fill(RETURN_NO_FIRST);
      },
      { afterMs: 250 },
    );

    // Step 10: 填写退货运费（CNY）
    await captureStep(
      '填写「退货运费（CNY）」为 120',
      p => dialogField(p, /退货运费/),
      async t => {
        await t.fill(RETURN_FREIGHT);
      },
      { afterMs: 250 },
    );

    // Step 11: 选择运费承担 = 供应商承担（运费 > 0 必填）
    await captureStep(
      '选择「运费承担」为供应商承担',
      p => dialogField(p, /运费承担/),
      async t => {
        await t.selectOption('supplier');
      },
      { afterMs: 250 },
    );

    // Step 12: 填写扣款金额（CNY）
    await captureStep(
      '填写「扣款金额（CNY）」为 80',
      p => dialogField(p, /扣款金额/),
      async t => {
        await t.fill(RETURN_DEDUCTION);
      },
      { afterMs: 250 },
    );

    // Step 13: 填写供应商确认依据
    await captureStep(
      '填写「供应商确认依据」',
      p => dialogField(p, /供应商确认依据/),
      async t => {
        await t.fill(RETURN_EVIDENCE);
      },
      { afterMs: 250 },
    );

    // Step 14: 点击「登记退换」提交保存
    await captureStep(
      '点击「登记退换」提交保存',
      p => p.locator('.mist-dialog').last().getByRole('button', { name: /^登记退换$/ }).first(),
      async t => {
        await t.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'hidden', timeout: 12000 });
      },
      { afterMs: 700 },
    );

    // 后端校验：退换登记已落库，待登记退换数量归零
    const afterReturnWs = await readWorkspaceDetail(page);
    const rcAfterReturn = afterReturnWs.state.fulfillment.receipts.find(r => r.id === targetReceipt.id);
    const firstReturn = (rcAfterReturn?.returns || []).find(row => !row.reversed);
    if (!firstReturn || firstReturn.quantity !== 20 || firstReturn.returnNo !== RETURN_NO_FIRST || firstReturn.freight !== 120 || firstReturn.freightBy !== 'supplier' || firstReturn.deduction !== 80) {
      throw new Error(`退换登记断言失败：${JSON.stringify(rcAfterReturn?.returns)}`);
    }
    meta.observed.firstReturn = {
      id: firstReturn.id,
      quantity: firstReturn.quantity,
      disposition: firstReturn.disposition,
      date: firstReturn.date,
      returnNo: firstReturn.returnNo,
      freight: firstReturn.freight,
      freightBy: firstReturn.freightBy,
      deduction: firstReturn.deduction,
    };

    // 滚回「拒收退换」区块确认明细可见
    const returnRow = page.locator(`[data-receipt-return="${firstReturn.id}"]`).first();
    await returnRow.waitFor({ state: 'visible', timeout: 12000 });
    await returnRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);

    // Step 15: 在退换明细行点击「冲回」
    await captureStep(
      '在退换明细行点击「冲回」',
      () => returnRow.getByRole('button', { name: /^冲回$/ }).first(),
      async t => {
        await t.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'visible', timeout: 10000 });
      },
      { afterMs: 400 },
    );

    // Step 16: 填写冲回原因
    await captureStep(
      '填写「冲回原因」',
      p => dialogField(p, /冲回原因/),
      async t => {
        await t.fill(REVERSE_REASON);
      },
      { afterMs: 250 },
    );

    // Step 17: 点击「确认冲回」提交
    await captureStep(
      '点击「确认冲回」提交保存',
      p => p.locator('.mist-dialog').last().getByRole('button', { name: /^确认冲回$/ }).first(),
      async t => {
        await t.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'hidden', timeout: 12000 });
      },
      { afterMs: 700 },
    );

    // 后端校验：原记录保留并标 reversed，待登记退换数量恢复为 20
    const afterReverseWs = await readWorkspaceDetail(page);
    const rcAfterReverse = afterReverseWs.state.fulfillment.receipts.find(r => r.id === targetReceipt.id);
    const reversedRow = (rcAfterReverse?.returns || []).find(row => row.id === firstReturn.id);
    if (!reversedRow?.reversed || reversedRow.reversed.reason !== REVERSE_REASON) {
      throw new Error(`冲回断言失败：${JSON.stringify(reversedRow)}`);
    }
    const activeReturned = (rcAfterReverse.returns || []).filter(row => !row.reversed).reduce((s, r) => s + r.quantity, 0);
    const restoredLeft = rcAfterReverse.rejected - activeReturned;
    if (restoredLeft !== 20) {
      throw new Error(`待登记退换数量未恢复为 20：实际 ${restoredLeft}`);
    }
    meta.observed.afterReverse = {
      reversedReason: reversedRow.reversed.reason,
      reversedActor: reversedRow.reversed.actor,
      restoredLeft,
      totalReturnHistoryCount: (rcAfterReverse.returns || []).length,
    };

    // 拍摄 result.webp：完整呈现「拒收退换」区块（恢复 20 米待登记 + 登记按钮恢复 + 原记录标「已冲回」）
    await waitToastGone(page);
    const blockAfter = page.locator(`[data-receipt-returns="${targetReceipt.id}"]`).first();
    await blockAfter.waitFor({ state: 'visible', timeout: 12000 });
    await blockAfter.scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
    const resultBlockBox = await blockAfter.boundingBox();
    meta.observed.resultBlockText = (await blockAfter.innerText()).replace(/\s+/g, ' ').trim();
    if (!meta.observed.resultBlockText.includes('已冲回') || !meta.observed.resultBlockText.includes('待登记退换')) {
      throw new Error(`result 画面缺少预期文案：${meta.observed.resultBlockText}`);
    }
    meta.observed.resultBlockHeight = resultBlockBox ? Math.round(resultBlockBox.height) : null;
    await shot(page, path.join(out, 'result'));
    console.log('captured result.webp: reversed return & restored pending qty');

    // ================= 后端正/反向断言（不污染教学截图） =================
    // 1) 运费 > 0 未选承担方拦截
    let curWs = await readWorkspaceDetail(page);
    const freightNoPayerRes = await postCommandRaw(page, curWs.id, curWs.revision, {
      type: 'fulfillment.procurement.return',
      payload: {
        receiptId: targetReceipt.id,
        quantity: 20,
        disposition: 'replace',
        date: today,
        freight: 120,
        evidence: '运费未选承担方反向校验',
      },
    });
    const freightErr = JSON.stringify(freightNoPayerRes.body);
    if (freightNoPayerRes.status < 400 || !freightErr.includes('运费')) {
      throw new Error(`预期运费>0未选承担方被拦截，实际 ${freightNoPayerRes.status} ${freightErr}`);
    }
    meta.observed.freightWithoutPayer = { status: freightNoPayerRes.status, message: freightNoPayerRes.body?.error?.message || freightErr };

    // 2) 成衣非整数拦截（使用种子 CG-G-2612-002，经完整业务审批与放行链路后登记带拒收收货，再验证 1.5 件拦截）
    const garmentPo = curWs.state.fulfillment.purchases.find(p => p.code === GARMENT_PO_CODE);
    if (garmentPo) {
      if (garmentPo.state === 'draft') {
        const subRes = await postCommandRaw(page, curWs.id, curWs.revision, {
          type: 'fulfillment.procurement.submit',
          payload: { id: garmentPo.id },
        });
        if (subRes.status >= 400) throw new Error(`成衣验证准备 submit 失败: ${subRes.status} ${JSON.stringify(subRes.body)}`);
        await switchLocalProfile(page, 'demo-reviewer', '/');
        curWs = await readWorkspaceDetail(page);
        const appRes = await postCommandRaw(
          page,
          curWs.id,
          curWs.revision,
          {
            type: 'fulfillment.procurement.decide',
            payload: { id: garmentPo.id, decision: 'approved', note: '校验用成衣加工单批准' },
          },
          {
            signature: {
              svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="52.0 40.0 120.5 64.0" width="120.5" height="64.0" fill="none" stroke="#0E1A21" stroke-linecap="round" stroke-linejoin="round"><path d="M60.0 90.0Q72.4 60.2 88.1 75.3" stroke-width="2.70"/><path d="M88.1 75.3Q104.0 90.5 120.6 66.0" stroke-width="1.94"/><circle cx="160.5" cy="56.0" r="1.35" fill="#0E1A21"/></svg>',
            },
          },
        );
        if (appRes.status >= 400) throw new Error(`成衣验证准备 approve 失败: ${appRes.status} ${JSON.stringify(appRes.body)}`);
        await switchLocalProfile(page, 'demo-buyer', '/');
        curWs = await readWorkspaceDetail(page);
      }
      const gPo1 = curWs.state.fulfillment.purchases.find(p => p.id === garmentPo.id);
      if (!gPo1.offlineSend) {
        const sRes = await postCommandRaw(page, curWs.id, curWs.revision, {
          type: 'fulfillment.procurement.send',
          payload: { id: garmentPo.id, at: new Date().toISOString(), evidence: '校验用模拟发出', fileIds: [] },
        });
        if (sRes.status >= 400) throw new Error(`成衣验证准备 send 失败: ${sRes.status} ${JSON.stringify(sRes.body)}`);
        curWs = await readWorkspaceDetail(page);
      }
      const gPo2 = curWs.state.fulfillment.purchases.find(p => p.id === garmentPo.id);
      if (!gPo2.supplierConfirmation) {
        const cRes = await postCommandRaw(page, curWs.id, curWs.revision, {
          type: 'fulfillment.procurement.confirm',
          payload: { id: garmentPo.id, at: new Date().toISOString(), evidence: '校验用模拟确认', confirmedDue: gPo2.due, fileIds: [] },
        });
        if (cRes.status >= 400) throw new Error(`成衣验证准备 confirm 失败: ${cRes.status} ${JSON.stringify(cRes.body)}`);
        curWs = await readWorkspaceDetail(page);
      }
      const branch = (curWs.state.productions || []).find(j => j.sourcePurchaseId === garmentPo.id && !j.closed);
      if (branch) {
        const fact = curWs.state.fulfillment.productionFacts?.[branch.id];
        if (!fact?.release) {
          await switchLocalProfile(page, 'demo-sales', '/');
          curWs = await readWorkspaceDetail(page);
          if (!curWs.state.fulfillment.productionFacts?.[branch.id]?.sizes?.length) {
            const pRes = await postCommandRaw(page, curWs.id, curWs.revision, {
              type: 'fulfillment.production.plan',
              payload: { productionId: branch.id, sizes: [{ size: 'M', quantity: garmentPo.quantity }] },
            });
            if (pRes.status >= 400) throw new Error(`成衣验证准备 plan 失败: ${pRes.status} ${JSON.stringify(pRes.body)}`);
            curWs = await readWorkspaceDetail(page);
          }
          const src = { kind: 'orderLine', orderId: branch.orderId, lineId: branch.lineId, productionId: branch.id };
          const ppName = `${branch.name} 产前样`;
          const smRes = await postCommandRaw(page, curWs.id, curWs.revision, {
            type: 'fulfillment.samples.create',
            payload: { name: ppName, category: '成衣', form: '实物', quantity: 1, unit: '件', size: 'M', color: '', location: '样品间 A-3', source: src, role: 'pp', note: '', fileIds: [] },
          });
          if (smRes.status >= 400) throw new Error(`成衣验证准备 sample 失败: ${smRes.status} ${JSON.stringify(smRes.body)}`);
          curWs = await readWorkspaceDetail(page);
          const sampleId =
            smRes.body?.result?.id ||
            smRes.body?.receipt?.result?.id ||
            (curWs.state.fulfillment.samples || []).find(s => s.name === ppName && s.source?.productionId === branch.id)?.id;
          if (!sampleId) throw new Error(`找不到新建产前样 ID: ${JSON.stringify(smRes.body)}`);
          const qRes = await postCommandRaw(page, curWs.id, curWs.revision, {
            type: 'fulfillment.qc.request',
            payload: { source: src, sampleId, kind: 'sample', domain: 'garment', factory: branch.factory, location: `${branch.factory} 样衣间`, contact: '王建国', due: today },
          });
          if (qRes.status >= 400) throw new Error(`成衣验证准备 qc.request 失败: ${qRes.status} ${JSON.stringify(qRes.body)}`);
          curWs = await readWorkspaceDetail(page);
          const taskId =
            qRes.body?.result?.id ||
            qRes.body?.receipt?.result?.id ||
            (curWs.state.fulfillment.qcTasks || []).find(t => t.sampleId === sampleId && t.kind === 'sample')?.id;
          if (!taskId) throw new Error(`找不到新建 QC 任务 ID: ${JSON.stringify(qRes.body)}`);
          await switchLocalProfile(page, 'demo-qc', '/');
          curWs = await readWorkspaceDetail(page);
          const clRes = await postCommandRaw(page, curWs.id, curWs.revision, {
            type: 'fulfillment.qc.claim',
            payload: { id: taskId, domain: 'garment' },
          });
          if (clRes.status >= 400) throw new Error(`成衣验证准备 qc.claim 失败: ${clRes.status} ${JSON.stringify(clRes.body)}`);
          curWs = await readWorkspaceDetail(page);
          const rpRes = await postCommandRaw(page, curWs.id, curWs.revision, {
            type: 'fulfillment.qc.report',
            payload: {
              id: taskId,
              domain: 'garment',
              result: 'pass',
              report: 'QC-G-VERIFY-PP',
              opinion: '校验用产前样合格',
              measurements: [{ point: '胸围', standard: 100, actual: 100, tolerance: 1 }],
              sizeChecks: [{ size: 'M', inspected: 1, result: 'pass', evidence: '抽检 1 件' }],
              fileIds: [],
              reviewedAt: new Date().toISOString(),
            },
          });
          if (rpRes.status >= 400) throw new Error(`成衣验证准备 qc.report 失败: ${rpRes.status} ${JSON.stringify(rpRes.body)}`);
          await switchLocalProfile(page, 'demo-sales', '/');
          curWs = await readWorkspaceDetail(page);
          const cfRes = await postCommandRaw(page, curWs.id, curWs.revision, {
            type: 'fulfillment.qc.confirm',
            payload: { id: taskId, result: 'approved', note: '校验确认' },
          });
          if (cfRes.status >= 400) throw new Error(`成衣验证准备 qc.confirm 失败: ${cfRes.status} ${JSON.stringify(cfRes.body)}`);
          curWs = await readWorkspaceDetail(page);
          const ctRes = await postCommandRaw(page, curWs.id, curWs.revision, {
            type: 'fulfillment.qc.continue',
            payload: { id: taskId, note: '校验继续' },
          });
          if (ctRes.status >= 400) throw new Error(`成衣验证准备 qc.continue 失败: ${ctRes.status} ${JSON.stringify(ctRes.body)}`);
          curWs = await readWorkspaceDetail(page);
          const rlRes = await postCommandRaw(page, curWs.id, curWs.revision, {
            type: 'fulfillment.production.release',
            payload: { productionId: branch.id, note: '校验用放行开产' },
          });
          if (rlRes.status >= 400) throw new Error(`成衣验证准备 release 失败: ${rlRes.status} ${JSON.stringify(rlRes.body)}`);
          await switchLocalProfile(page, 'demo-buyer', '/');
          curWs = await readWorkspaceDetail(page);
        }
      }
      const jiaxing = (curWs.state.fulfillment.warehouses || []).find(w => w.code === 'JX') || (curWs.state.fulfillment.warehouses || [])[0];
      const recRes = await postCommandRaw(page, curWs.id, curWs.revision, {
        type: 'fulfillment.procurement.receive',
        payload: {
          id: garmentPo.id,
          quantity: 10,
          rejected: 2,
          destination: 'warehouse',
          ...(jiaxing ? { warehouseId: jiaxing.id } : {}),
          location: '嘉兴面辅料仓 B-02',
          date: today,
          evidence: '校验用成衣拒收 2 件',
          fileIds: [],
        },
      });
      if (recRes.status >= 400) throw new Error(`成衣验证准备 receive 失败: ${recRes.status} ${JSON.stringify(recRes.body)}`);
      curWs = await readWorkspaceDetail(page);
      const garmentRc = curWs.state.fulfillment.receipts.find(r => r.purchaseId === garmentPo.id && r.rejected >= 2 && !r.reversed);
      if (!garmentRc) throw new Error('未能创建成衣拒收验证记录');
      const fracRes = await postCommandRaw(page, curWs.id, curWs.revision, {
        type: 'fulfillment.procurement.return',
        payload: {
          receiptId: garmentRc.id,
          quantity: 1.5,
          disposition: 'replace',
          date: today,
          evidence: '成衣非整数反向校验',
        },
      });
      const fracErr = JSON.stringify(fracRes.body);
      if (fracRes.status < 400 || !fracErr.includes('整数')) {
        throw new Error(`预期成衣非整数被拦截，实际 ${fracRes.status} ${fracErr}`);
      }
      meta.observed.garmentFractionGuard = { status: fracRes.status, message: fracRes.body?.error?.message || fracErr };
    }

    // 3) 退货扣款已进入待确认结算时禁止冲回拦截
    curWs = await readWorkspaceDetail(page);
    const reRegRes = await postCommandRaw(page, curWs.id, curWs.revision, {
      type: 'fulfillment.procurement.return',
      payload: {
        receiptId: targetReceipt.id,
        quantity: 20,
        disposition: 'replace',
        date: today,
        returnNo: 'TH-2612-002',
        freight: 120,
        freightBy: 'supplier',
        deduction: 80,
        evidence: '正确单号重新登记，带扣款用于验证结算锁止冲回',
      },
    });
    if (reRegRes.status >= 400) {
      throw new Error(`结算拦截验证重登退换失败：${reRegRes.status} ${JSON.stringify(reRegRes.body)}`);
    }
    const reRegReturnId = reRegRes.body?.result?.id || reRegRes.body?.receipt?.result?.id;
    curWs = await readWorkspaceDetail(page);
    const settleRes = await postCommandRaw(page, curWs.id, curWs.revision, {
      type: 'payable.settlement.submit',
      payload: {
        purchaseId: targetPo.id,
        receiptIds: [targetReceipt.id],
        note: '校验退货扣款带入结算后禁止冲回',
        fileIds: [],
      },
    });
    if (settleRes.status >= 400) {
      throw new Error(`结算拦截验证提交结算失败：${settleRes.status} ${JSON.stringify(settleRes.body)}`);
    }
    const settlementId = settleRes.body?.result?.id || settleRes.body?.receipt?.result?.id;
    curWs = await readWorkspaceDetail(page);
    const createdSettlement = settlementId
      ? (curWs.state.payables?.settlements || []).find(s => s.id === settlementId)
      : (curWs.state.payables?.settlements || []).find(s => s.purchaseId === targetPo.id && s.state === 'pending');
    const resolvedReturnId = reRegReturnId || createdSettlement?.disputes?.find(d => d.returnId)?.returnId;
    const carriesReturn = !!createdSettlement?.disputes?.some(d => d.returnId === resolvedReturnId);
    if (!carriesReturn) {
      throw new Error(`预期新建结算携带 returnId=${resolvedReturnId}，实际：${JSON.stringify(createdSettlement?.disputes)}`);
    }
    const blockedRevRes = await postCommandRaw(page, curWs.id, curWs.revision, {
      type: 'fulfillment.procurement.return.reverse',
      payload: { receiptId: targetReceipt.id, returnId: resolvedReturnId, reason: '尝试冲回已带入结算的退货' },
    });
    const blockedRevErr = JSON.stringify(blockedRevRes.body);
    if (blockedRevRes.status !== 409 && !blockedRevErr.includes('已带入结算')) {
      throw new Error(`预期已带入结算的退货禁止冲回，实际 ${blockedRevRes.status} ${blockedRevErr}`);
    }
    meta.observed.settlementCarriedReverseGuard = {
      settlementCode: createdSettlement.code,
      settlementState: createdSettlement.state,
      carriesReturn,
      status: blockedRevRes.status,
      message: blockedRevRes.body?.error?.message || blockedRevErr,
    };

    // 4) 无权限角色拦截 403（QC、财务、管理员均无 procurement:write）
    meta.observed.deniedRoles = {};
    for (const deniedProfile of ['demo-qc', 'demo-finance', 'demo-admin']) {
      const sw = await switchLocalProfile(page, deniedProfile, '/');
      const dWs = await readWorkspaceDetail(page);
      const r1 = await postCommandRaw(page, dWs.id, dWs.revision, {
        type: 'fulfillment.procurement.return',
        payload: { receiptId: targetReceipt.id, quantity: 1, disposition: 'replace', date: today, evidence: '越权测试' },
      });
      const r2 = await postCommandRaw(page, dWs.id, dWs.revision, {
        type: 'fulfillment.procurement.return.reverse',
        payload: { receiptId: targetReceipt.id, returnId: resolvedReturnId, reason: '越权冲回测试' },
      });
      if (r1.status !== 403 || r2.status !== 403) {
        throw new Error(`预期 ${deniedProfile} 调用 return/reverse 均返回 403，实际 ${r1.status}/${r2.status}`);
      }
      meta.observed.deniedRoles[deniedProfile] = {
        hasProcurementWrite: (sw.user.permissions || []).includes('procurement:write'),
        returnStatus: r1.status,
        reverseStatus: r2.status,
      };
    }

    // 确认有权限角色（业务员、主管）确实持有 procurement:write
    meta.observed.allowedRoles = {};
    for (const allowedProfile of ['demo-sales', 'demo-buyer', 'demo-reviewer']) {
      const sw = await switchLocalProfile(page, allowedProfile, '/');
      const ok = (sw.user.permissions || []).includes('procurement:write');
      if (!ok) throw new Error(`预期 ${allowedProfile} 持有 procurement:write`);
      meta.observed.allowedRoles[allowedProfile] = { hasProcurementWrite: ok };
    }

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
