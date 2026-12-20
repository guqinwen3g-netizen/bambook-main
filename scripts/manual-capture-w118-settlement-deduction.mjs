#!/usr/bin/env node
/**
 * Wave 118 实景互动动画课独立采集脚本（第 93 课）：
 * settlement-deduction — 【财务】索赔追偿转应付票据扣款、冲回与自动落实
 *
 * 覆盖 wiki/matrix/coverage.json 中的 settlement-deduction 任务：
 *   - payable.deduction.register
 *   - payable.deduction.reverse
 *   （注：coverage.json 原条目任务名写作「质量扣款与争议登记」，实际绑定命令与走查链路为
 *     售后索赔追偿 → 应付票据抵扣 → 冲回 → 扣满自动落实追偿。）
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 强校验 res?.mode === 'local'（初始 GET 与每次 POST 切换身份双校验）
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
const LESSON_DIR = 'settlement-deduction';
const VIEWPORT = { width: 1440, height: 900 };

const TARGET_BILL_CODE = 'AP-2612-001';
const TARGET_SUPPLIER_ID = 'supplier-jiangnan';
const TARGET_ORDER_ID = 'SO-G-2026-017';
const TARGET_INVOICE_ID = 'INV-G-2026-0405';
const ALT_INVOICE_CODE = 'CI-2026-0417';

const AGREED_AMOUNT = 2400;
const PARTIAL_AMOUNT = '1500';
const PARTIAL_REF = 'DN-2612-001';
const PARTIAL_NOTE = '首批修身羊毛西装缝制返工扣款（分次抵扣第一笔），余款待确认。';
const REVERSE_REASON = '扣款通知金额核对有误，先冲回并按工厂终审确认金额重新扣款。';
const FULL_REF = 'DN-2612-002';
const FULL_NOTE = '按工厂终审确认金额一次扣满 2,400.00 CNY，追偿自动落实。';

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

async function mustRun(page, command, label) {
  const ws = await readWorkspaceDetail(page);
  const res = await postCommandRaw(page, ws.id, ws.revision, command);
  if (res.status >= 400) {
    throw new Error(`${label} 失败: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body?.result || res.body?.receipt?.result || {};
}

function assertRejected(res, expectedSubstring, label) {
  const errText = JSON.stringify(res.body || {});
  if (res.status < 400 || !errText.includes(expectedSubstring)) {
    throw new Error(`预期「${label}」被拦截并包含「${expectedSubstring}」，实际 ${res.status} ${errText}`);
  }
  return {
    status: res.status,
    code: res.body?.error?.code || '',
    message: res.body?.error?.message || errText,
  };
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

async function scrollElementIntoSafeView(locator) {
  await locator.evaluate(el => {
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
  });
  await locator.page().waitForTimeout(260);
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

  async function captureStep(label, locateFn, actFn, { afterMs = 450, skipToastWait = false, checkOverlap = true } = {}) {
    if (!skipToastWait) await waitToastGone(page);
    const target = await locateFn();
    await waitForHitTarget(target);
    const box = clampTarget(await target.boundingBox(), label);
    if (checkOverlap) await checkFloatingOverlap(page, box, label);
    const idx = String(frames.length + 1).padStart(2, '0');
    const filePath = path.join(out, idx);
    await shot(page, filePath);
    frames.push({ image: `${idx}.webp`, target: box });
    console.log(`[${idx}] ${label} -> ${JSON.stringify(box)}`);
    if (actFn) {
      await actFn(target);
      await page.waitForTimeout(afterMs);
    }
  }

  try {
    // ── 阶段 0：经官方命令准备已核实且工厂同意从货款扣款的售后追偿（2,400.00 CNY）──
    await switchLocalProfile(page, 'demo-sales', '/');
    let ws = await readWorkspaceDetail(page);
    const targetBill = (ws.state.payables?.bills || []).find(b => b.code === TARGET_BILL_CODE);
    if (!targetBill) throw new Error(`种子中未找到目标应付票据 ${TARGET_BILL_CODE}`);
    meta.observed.billId = targetBill.id;
    meta.observed.billCode = targetBill.code;
    meta.observed.billAmount = targetBill.amount;
    meta.observed.billCurrency = targetBill.currency;
    meta.observed.supplierName = targetBill.supplier;

    const claimCreated = await mustRun(page, {
      type: 'platform.claim.create',
      payload: {
        orderId: TARGET_ORDER_ID,
        invoiceId: TARGET_INVOICE_ID,
        problem: '首批修身羊毛西装套装局部袖笼缝线开裂，客户反馈 20 件需返工处理。',
        fileIds: [],
      },
    }, 'platform.claim.create');
    const claimId = claimCreated.id;

    await mustRun(page, {
      type: 'platform.claim.notify',
      payload: {
        id: claimId,
        supplierId: TARGET_SUPPLIER_ID,
        factoryChannel: '企业微信及邮件发送缺陷照片与客诉函',
        note: '请工厂配合核实返工责任及费用承担方案',
      },
    }, 'platform.claim.notify');

    await switchLocalProfile(page, 'demo-qc', '/');
    await mustRun(page, {
      type: 'platform.claim.verify',
      payload: {
        id: claimId,
        result: 'confirmed',
        scope: 'SO-G-2026-017 第一批修身羊毛西装套装',
        affectedQuantity: 20,
        unit: '件',
        goodsLocation: 'customer',
        mitigation: '客户现场挑出返工，减少整批退货损失',
        factoryResponse: '工厂确认袖笼缝制工序漏检，同意承担返工费',
        safety: false,
        fileIds: [],
      },
    }, 'platform.claim.verify');

    await switchLocalProfile(page, 'demo-sales', '/');
    const recOpened = await mustRun(page, {
      type: 'platform.claim.recovery.open',
      payload: {
        claimId,
        supplierId: TARGET_SUPPLIER_ID,
        currency: 'CNY',
        requested: AGREED_AMOUNT,
        basis: '20 件袖笼返工工时及辅料损耗合计 2,400.00 CNY',
      },
    }, 'platform.claim.recovery.open');
    const recoveryId = recOpened.id;

    await mustRun(page, {
      type: 'platform.claim.recovery.agree',
      payload: {
        id: recoveryId,
        agreed: AGREED_AMOUNT,
        method: 'deduction',
        note: '江南成衣张厂长邮件确认同意从当期应付货款中抵扣 2,400.00 CNY',
      },
    }, 'platform.claim.recovery.agree');

    ws = await readWorkspaceDetail(page);
    const claimObj = (ws.state.platform?.claims || []).find(c => c.id === claimId);
    const recObj = claimObj?.coordination?.recoveries?.find(r => r.id === recoveryId);
    const recTaskBefore = (ws.state.tasks || []).find(t => t.kind === 'claim-recovery:' + recoveryId && t.target?.id === claimId);
    if (!claimObj || !recObj || recObj.state !== 'Agreed' || !recTaskBefore || recTaskBefore.done) {
      throw new Error(`前置追偿状态异常: claim=${claimObj?.state} rec=${recObj?.state} taskDone=${recTaskBefore?.done}`);
    }
    meta.observed.claimId = claimId;
    meta.observed.claimCode = claimObj.code;
    meta.observed.recoveryId = recoveryId;
    meta.observed.agreedAmount = AGREED_AMOUNT;
    meta.observed.taskDoneBefore = recTaskBefore.done;

    // ── 阶段 1：以财务林舒完成真实界面走查并采集 2x Retina 关键帧 ──
    await switchLocalProfile(page, 'demo-finance', '/');

    // Step 01: 左侧菜单点击「财务管理」
    await captureStep(
      '财务打开「财务管理」',
      async () => {
        const head = page.getByRole('button', { name: '财务与成本', exact: true }).first();
        if ((await head.getAttribute('aria-expanded')) === 'false') {
          await head.click();
          await page.waitForTimeout(350);
        }
        return page.locator('.mist-nav-group').filter({ has: head }).getByText('财务管理', { exact: true }).first();
      },
      async target => {
        await target.click();
        await waitAppReady(page);
      },
      { afterMs: 500 },
    );

    // Step 02: 切换顶部主标签「应付待办」
    await captureStep(
      '切换到「应付待办」',
      async () => page.getByRole('tab', { name: '应付待办' }).first(),
      async target => {
        await target.click();
        await page.waitForTimeout(500);
        await waitAppReady(page);
      },
      { afterMs: 500 },
    );

    // Step 03: 在应付票据列表中点开 AP-2612-001
    await captureStep(
      `点开应付票据 ${TARGET_BILL_CODE}`,
      async () => page.locator('tbody tr, .mist-table-row, [role="row"]').filter({ hasText: TARGET_BILL_CODE }).first(),
      async target => {
        await target.click();
        await page.locator(`[data-payable-bill="${targetBill.id}"]`).waitFor({ state: 'visible', timeout: 15000 });
        await page.waitForTimeout(350);
      },
      { afterMs: 400 },
    );

    // Step 04: 在右侧票据详情点击「登记索赔扣款」
    await captureStep(
      '点击「登记索赔扣款」',
      async () => page.locator(`[data-payable-bill="${targetBill.id}"]`).getByRole('button', { name: '登记索赔扣款' }).first(),
      async target => {
        await target.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'visible', timeout: 15000 });
        await page.waitForTimeout(300);
      },
      { afterMs: 350 },
    );

    // Step 05: 选择工厂追偿
    await captureStep(
      '选择工厂追偿记录',
      async () => dialogField(page, /工厂追偿/),
      async target => {
        await target.selectOption(recoveryId);
        await page.waitForTimeout(300);
      },
      { afterMs: 350 },
    );

    // Step 06: 填写部分扣款金额 1500
    await captureStep(
      '填写部分扣款金额 1500',
      async () => dialogField(page, /扣款金额/),
      async target => {
        await target.fill(PARTIAL_AMOUNT);
        await page.waitForTimeout(200);
      },
      { afterMs: 250 },
    );

    // Step 07: 填写扣款依据 DN-2612-001
    await captureStep(
      '填写扣款依据',
      async () => dialogField(page, /扣款依据/),
      async target => {
        await target.fill(PARTIAL_REF);
        await page.waitForTimeout(200);
      },
      { afterMs: 250 },
    );

    // Step 08: 填写扣款备注
    await captureStep(
      '填写扣款备注',
      async () => dialogField(page, /扣款备注|备注/),
      async target => {
        await target.fill(PARTIAL_NOTE);
        await page.waitForTimeout(200);
      },
      { afterMs: 250 },
    );

    // Step 09: 点击「登记扣款」提交部分扣款
    await captureStep(
      '点击「登记扣款」',
      async () => page.locator('.mist-dialog').last().getByRole('button', { name: '登记扣款' }).first(),
      async target => {
        await target.click();
        await page.locator('.mist-dialog').waitFor({ state: 'hidden', timeout: 15000 });
        await page.locator('[data-deduction]').first().waitFor({ state: 'visible', timeout: 15000 });
        await page.waitForTimeout(450);
      },
      { afterMs: 500 },
    );

    ws = await readWorkspaceDetail(page);
    const partialDed = (ws.state.payables?.deductions || []).find(d => d.recoveryId === recoveryId && !d.reversed);
    const billAfterPartialText = await page.locator(`[data-payable-bill="${targetBill.id}"]`).innerText();
    if (!partialDed || partialDed.amount !== 1500 || !billAfterPartialText.includes('224,500.00')) {
      throw new Error(`部分扣款后状态异常: ded=${JSON.stringify(partialDed)} text=${billAfterPartialText.slice(0, 300)}`);
    }
    meta.observed.firstDeductionId = partialDed.id;
    meta.observed.firstDeductionCode = partialDed.code;
    meta.observed.openAfterPartial = 224500;

    // Step 10: 核对部分扣款并点击「冲回扣款」
    await captureStep(
      '核对部分扣款并点击「冲回扣款」',
      async () => {
        const row = page.locator(`[data-deduction="${partialDed.id}"]`).first();
        await scrollElementIntoSafeView(row);
        return row.getByRole('button', { name: '冲回扣款' }).first();
      },
      async target => {
        await target.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'visible', timeout: 15000 });
        await page.waitForTimeout(300);
      },
      { afterMs: 350 },
    );

    // Step 11: 填写冲回原因
    await captureStep(
      '填写冲回原因',
      async () => dialogField(page, /冲回原因/),
      async target => {
        await target.fill(REVERSE_REASON);
        await page.waitForTimeout(200);
      },
      { afterMs: 250 },
    );

    // Step 12: 点击「确认冲回」
    await captureStep(
      '点击「确认冲回」',
      async () => page.locator('.mist-dialog').last().getByRole('button', { name: '确认冲回' }).first(),
      async target => {
        await target.click();
        await page.locator('.mist-dialog').waitFor({ state: 'hidden', timeout: 15000 });
        await page.waitForTimeout(550);
      },
      { afterMs: 550 },
    );

    ws = await readWorkspaceDetail(page);
    const reversedDed = (ws.state.payables?.deductions || []).find(d => d.id === partialDed.id);
    const recAfterRev = (ws.state.platform?.claims || []).find(c => c.id === claimId)?.coordination?.recoveries?.find(r => r.id === recoveryId);
    const billAfterRevText = await page.locator(`[data-payable-bill="${targetBill.id}"]`).innerText();
    if (!reversedDed?.reversed || recAfterRev?.state !== 'Agreed' || !billAfterRevText.includes('226,000.00')) {
      throw new Error(`冲回后状态异常: reversed=${JSON.stringify(reversedDed?.reversed)} rec=${recAfterRev?.state}`);
    }
    meta.observed.reversedVerified = true;
    meta.observed.openAfterReverse = 226000;

    // Step 13: 确认「已冲回」与余额恢复后再次点击「登记索赔扣款」
    await captureStep(
      '确认已冲回留痕并再次点击「登记索赔扣款」',
      async () => {
        const btn = page.locator(`[data-payable-bill="${targetBill.id}"]`).getByRole('button', { name: '登记索赔扣款' }).first();
        await scrollElementIntoSafeView(btn);
        return btn;
      },
      async target => {
        await target.click();
        await page.locator('.mist-dialog').last().waitFor({ state: 'visible', timeout: 15000 });
        await page.waitForTimeout(300);
      },
      { afterMs: 350 },
    );

    // Step 14: 重新选择追偿记录（自动带出剩余全部额度 2400）
    await captureStep(
      '选择追偿并自动带出 2400',
      async () => dialogField(page, /工厂追偿/),
      async target => {
        await target.selectOption(recoveryId);
        await page.waitForTimeout(300);
        const val = await dialogField(page, /扣款金额/).inputValue();
        if (Number(val) !== AGREED_AMOUNT) {
          throw new Error(`预期自动带出可扣全额 ${AGREED_AMOUNT}，实际 ${val}`);
        }
      },
      { afterMs: 350 },
    );

    // Step 15: 填写终审扣款依据 DN-2612-002
    await captureStep(
      '填写终审扣款依据',
      async () => dialogField(page, /扣款依据/),
      async target => {
        await target.fill(FULL_REF);
        await page.waitForTimeout(200);
      },
      { afterMs: 250 },
    );

    // Step 16: 填写终审扣款备注
    await captureStep(
      '填写终审扣款备注',
      async () => dialogField(page, /扣款备注|备注/),
      async target => {
        await target.fill(FULL_NOTE);
        await page.waitForTimeout(200);
      },
      { afterMs: 250 },
    );

    // Step 17: 点击「登记扣款」扣满追偿额度
    await captureStep(
      '点击「登记扣款」扣满追偿',
      async () => page.locator('.mist-dialog').last().getByRole('button', { name: '登记扣款' }).first(),
      async target => {
        await target.click();
        await page.locator('.mist-dialog').waitFor({ state: 'hidden', timeout: 15000 });
        await page.waitForTimeout(550);
      },
      { afterMs: 550 },
    );

    ws = await readWorkspaceDetail(page);
    const fullDed = (ws.state.payables?.deductions || []).find(d => d.recoveryId === recoveryId && !d.reversed);
    const recAfterFull = (ws.state.platform?.claims || []).find(c => c.id === claimId)?.coordination?.recoveries?.find(r => r.id === recoveryId);
    const recTaskAfter = (ws.state.tasks || []).find(t => t.kind === 'claim-recovery:' + recoveryId && t.target?.id === claimId);
    if (!fullDed || fullDed.amount !== AGREED_AMOUNT || recAfterFull?.state !== 'Settled' || !recAfterFull?.settledRef?.includes(fullDed.code) || !recTaskAfter?.done) {
      throw new Error(`扣满后自动落实校验失败: ded=${JSON.stringify(fullDed)} rec=${JSON.stringify(recAfterFull)} task=${JSON.stringify(recTaskAfter)}`);
    }
    meta.observed.fullDeductionId = fullDed.id;
    meta.observed.fullDeductionCode = fullDed.code;
    meta.observed.openAfterFull = 223600;
    meta.observed.recoveryStateAfterFull = recAfterFull.state;
    meta.observed.recoverySettledRef = recAfterFull.settledRef;
    meta.observed.taskDoneAfterFull = recTaskAfter.done;

    // Step 18: 核对全额扣款明细并点击「查看案件」回程
    await captureStep(
      '核对扣款明细并点击「查看案件」',
      async () => {
        const row = page.locator(`[data-deduction="${fullDed.id}"]`).first();
        await scrollElementIntoSafeView(row);
        return row.getByRole('button', { name: '查看案件' }).first();
      },
      async target => {
        await target.click();
        await waitAppReady(page);
        await page.waitForTimeout(600);
      },
      { afterMs: 650 },
    );

    // 滚动到客诉详情中的「工厂补偿」表格，确保 result.webp 清晰展现「已落实」与「应付扣款 DD-...」
    await waitToastGone(page);
    const settledMarker = page.getByText(new RegExp('应付扣款\\s*' + fullDed.code)).first();
    await settledMarker.waitFor({ state: 'visible', timeout: 15000 });
    await settledMarker.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
    await page.waitForTimeout(450);
    await shot(page, path.join(out, 'result'));
    const claimPageText = await page.locator('main').innerText();
    meta.observed.claimRoundTripUrl = page.url();
    meta.observed.claimRoundTripShowsSettled = claimPageText.includes('已落实');
    meta.observed.claimRoundTripShowsDeductionCode = claimPageText.includes(fullDed.code);
    if (!meta.observed.claimRoundTripShowsSettled || !meta.observed.claimRoundTripShowsDeductionCode) {
      throw new Error(`查看案件回程未完整显示已落实状态或凭证号: settled=${meta.observed.claimRoundTripShowsSettled} code=${meta.observed.claimRoundTripShowsDeductionCode}`);
    }
    console.log(`[result] result.webp -> ${meta.observed.claimRoundTripUrl}`);

    // ── 阶段 2：正/反向后端强断言（绝不改动业务源码，仅走真实 HTTP API）──

    // ① 权限矩阵严格校验：仅 finance 持有 invoices:reconcile，其余角色必须 403
    meta.observed.deniedRoles = {};
    for (const deniedProfile of ['demo-sales', 'demo-buyer', 'demo-reviewer', 'demo-qc', 'demo-warehouse', 'demo-admin']) {
      const sw = await switchLocalProfile(page, deniedProfile, '/');
      const dWs = await readWorkspaceDetail(page);
      const r1 = await postCommandRaw(page, dWs.id, dWs.revision, {
        type: 'payable.deduction.register',
        payload: { recoveryId, billId: targetBill.id, amount: 100, reference: 'UNAUTH-TEST' },
      });
      const r2 = await postCommandRaw(page, dWs.id, dWs.revision, {
        type: 'payable.deduction.reverse',
        payload: { id: fullDed.id, reason: '越权冲回测试' },
      });
      const hasScope = (sw.user.permissions || []).includes('invoices:reconcile');
      if (hasScope || r1.status !== 403 || r2.status !== 403) {
        throw new Error(`预期 ${deniedProfile} 无核销权限且返回 403，实际 hasScope=${hasScope} status=${r1.status}/${r2.status}`);
      }
      meta.observed.deniedRoles[deniedProfile] = { hasReconcile: hasScope, registerStatus: r1.status, reverseStatus: r2.status };
    }

    // 校验 finance 确实持有 invoices:reconcile
    const finSw = await switchLocalProfile(page, 'demo-finance', '/');
    const finHasScope = (finSw.user.permissions || []).includes('invoices:reconcile');
    if (!finHasScope) throw new Error('预期 demo-finance 持有 invoices:reconcile');
    meta.observed.allowedRoles = { 'demo-finance': { hasReconcile: finHasScope } };

    // 额外校验：已冲回记录重复冲回必须被拦截，已有有效扣款的票据禁止作废
    ws = await readWorkspaceDetail(page);
    const doubleRevRes = await postCommandRaw(page, ws.id, ws.revision, {
      type: 'payable.deduction.reverse',
      payload: { id: partialDed.id, reason: '重复冲回校验' },
    });
    meta.observed.doubleReverseGuard = assertRejected(doubleRevRes, '已冲回', '重复冲回已冲回扣款');

    const voidBillRes = await postCommandRaw(page, ws.id, ws.revision, {
      type: 'payable.bill.void',
      payload: { id: targetBill.id, reason: '校验带扣款票据禁止作废' },
    });
    meta.observed.voidBillWithDeductionGuard = assertRejected(voidBillRes, '索赔扣款', '带有效索赔扣款的票据作废');

    // ② 币种不一致拦截（USD 追偿不能直接抵扣 CNY 票据）
    await switchLocalProfile(page, 'demo-sales', '/');
    ws = await readWorkspaceDetail(page);
    const altInvoice = (ws.state.invoices || []).find(i => i.code === ALT_INVOICE_CODE && i.orderId === TARGET_ORDER_ID);
    const usdInvoiceId = altInvoice ? altInvoice.id : TARGET_INVOICE_ID;
    const usdClaim = await mustRun(page, {
      type: 'platform.claim.create',
      payload: {
        orderId: TARGET_ORDER_ID,
        invoiceId: usdInvoiceId,
        problem: '币种不一致拦截验证案件',
        fileIds: [],
      },
    }, 'usd claim create');
    const usdRec = await mustRun(page, {
      type: 'platform.claim.recovery.open',
      payload: {
        claimId: usdClaim.id,
        supplierId: TARGET_SUPPLIER_ID,
        currency: 'USD',
        requested: 100,
        basis: '外币追偿校验',
      },
    }, 'usd recovery open');
    await mustRun(page, {
      type: 'platform.claim.recovery.agree',
      payload: { id: usdRec.id, agreed: 100, method: 'deduction', note: '同意抵扣 USD 100' },
    }, 'usd recovery agree');

    await switchLocalProfile(page, 'demo-finance', '/');
    ws = await readWorkspaceDetail(page);
    const mismatchRes = await postCommandRaw(page, ws.id, ws.revision, {
      type: 'payable.deduction.register',
      payload: { recoveryId: usdRec.id, billId: targetBill.id, amount: 50, reference: 'DN-USD-ERR' },
    });
    meta.observed.currencyMismatchGuard = assertRejected(mismatchRes, '汇率换算', '币种不一致扣款');

    // ③ 混合/非纯应付扣款追偿核验（协调人不能用 recovery.settle 替代应付扣款；mixed + 到账核销后可保留到账单冲扣款）
    await switchLocalProfile(page, 'demo-sales', '/');
    const mixClaim = await mustRun(page, {
      type: 'platform.claim.create',
      payload: {
        orderId: TARGET_ORDER_ID,
        invoiceId: TARGET_INVOICE_ID,
        problem: '组合方式追偿校验案件',
        fileIds: [],
      },
    }, 'mixed claim create');
    const mixRec = await mustRun(page, {
      type: 'platform.claim.recovery.open',
      payload: {
        claimId: mixClaim.id,
        supplierId: TARGET_SUPPLIER_ID,
        currency: 'CNY',
        requested: 500,
        basis: '组合方式（应付扣款+银行转账）校验',
      },
    }, 'mixed recovery open');
    await mustRun(page, {
      type: 'platform.claim.recovery.agree',
      payload: { id: mixRec.id, agreed: 500, method: 'mixed', note: '同意扣款 200 + 电汇 300' },
    }, 'mixed recovery agree');

    await switchLocalProfile(page, 'demo-finance', '/');
    ws = await readWorkspaceDetail(page);
    const settleRejectRes = await postCommandRaw(page, ws.id, ws.revision, {
      type: 'platform.claim.recovery.settle',
      payload: { id: mixRec.id, amount: 300, reference: 'TT-BYPASS', date: today },
    });
    meta.observed.mixedDirectSettleGuard = assertRejected(settleRejectRes, '对应到账', '组合方式绕过到账直接落实');

    const mixDed = await mustRun(page, {
      type: 'payable.deduction.register',
      payload: { recoveryId: mixRec.id, billId: targetBill.id, amount: 200, reference: 'DN-MIX-200' },
    }, 'mixed deduction register');
    await mustRun(page, {
      type: 'finance.account.save',
      payload: { name: '追偿核销户', bankName: '模拟银行', accountNo: 'SIM-CNY-0001', currency: 'CNY', openingDate: today, openingBalance: 0 },
    }, 'finance.account.save');
    ws = await readWorkspaceDetail(page);
    const savedAcc = (ws.state.bankAccounts || []).at(-1);
    await mustRun(page, {
      type: 'finance.importReceipts',
      payload: { accountId: savedAcc.id, receipts: [{ date: today, payer: targetBill.supplier, amount: 300, currency: 'CNY', ref: 'TT-MIX-300' }] },
    }, 'finance.importReceipts');
    ws = await readWorkspaceDetail(page);
    const mixReceipt = (ws.state.receipts || []).find(r => r.ref === 'TT-MIX-300');
    await mustRun(page, {
      type: 'platform.claim.recovery.receipt.allocate',
      payload: { id: mixRec.id, receiptId: mixReceipt.id, amount: 300 },
    }, 'receipt allocate');
    // 冲回组合方式中的扣款部分：应放行且保留银行到账核销（mistPayables.ts:1575 对有 active settlements 的记录放行）
    await mustRun(page, {
      type: 'payable.deduction.reverse',
      payload: { id: mixDed.id, reason: '组合方式扣款改按现金核对' },
    }, 'mixed deduction reverse');
    ws = await readWorkspaceDetail(page);
    const mixRecAfter = (ws.state.platform?.claims || []).find(c => c.id === mixClaim.id)?.coordination?.recoveries?.find(r => r.id === mixRec.id);
    const mixReceiptAfter = (ws.state.receipts || []).find(r => r.id === mixReceipt.id);
    if (mixRecAfter?.state !== 'Agreed' || mixRecAfter?.settled !== 300 || mixReceiptAfter?.remaining !== 0) {
      throw new Error(`组合方式冲回扣款后状态异常: rec=${JSON.stringify(mixRecAfter)} receipt=${JSON.stringify(mixReceiptAfter)}`);
    }
    meta.observed.mixedReverseKeepsReceipt = {
      recoveryState: mixRecAfter.state,
      recoverySettled: mixRecAfter.settled,
      receiptRemaining: mixReceiptAfter.remaining,
    };

    // ④ 已撤销/已结案案件禁止登记与冲回
    // 4a. 已撤销案件禁止登记
    await switchLocalProfile(page, 'demo-sales', '/');
    const cancelClaim = await mustRun(page, {
      type: 'platform.claim.create',
      payload: {
        orderId: TARGET_ORDER_ID,
        invoiceId: TARGET_INVOICE_ID,
        problem: '撤销案件禁止登记扣款校验',
        fileIds: [],
      },
    }, 'cancel claim create');
    const cancelRec = await mustRun(page, {
      type: 'platform.claim.recovery.open',
      payload: { claimId: cancelClaim.id, supplierId: TARGET_SUPPLIER_ID, currency: 'CNY', requested: 300, basis: '撤销案件校验' },
    }, 'cancel recovery open');
    await mustRun(page, {
      type: 'platform.claim.recovery.agree',
      payload: { id: cancelRec.id, agreed: 300, method: 'deduction', note: '同意抵扣' },
    }, 'cancel recovery agree');
    await mustRun(page, {
      type: 'platform.claim.cancel',
      payload: { id: cancelClaim.id, reason: '客户撤回客诉，撤销案件' },
    }, 'cancel claim');

    await switchLocalProfile(page, 'demo-finance', '/');
    ws = await readWorkspaceDetail(page);
    const cancelledRegRes = await postCommandRaw(page, ws.id, ws.revision, {
      type: 'payable.deduction.register',
      payload: { recoveryId: cancelRec.id, billId: targetBill.id, amount: 100, reference: 'DN-CANCELLED' },
    });
    meta.observed.cancelledClaimRegisterGuard = assertRejected(cancelledRegRes, '已结束', '已撤销案件登记扣款');

    // 4b. 已结案案件（含已落实全额扣款 DD-2612-002）禁止冲回扣款
    await switchLocalProfile(page, 'demo-sales', '/');
    const disp = await mustRun(page, {
      type: 'platform.claim.disposition',
      payload: {
        claimId,
        kind: 'Allowance',
        amount: 100,
        quantity: 0,
        unit: '',
        returnDisposition: '',
        basis: '折让结案用于校验已结案案件禁止冲回扣款',
        fileIds: [],
      },
    }, 'claim disposition');
    await mustRun(page, { type: 'platform.claim.submit', payload: { id: disp.id } }, 'claim submit');
    await switchLocalProfile(page, 'demo-reviewer', '/');
    await mustRun(page, {
      type: 'platform.claim.decide',
      payload: { id: disp.id, decision: 'approved', note: '同意折让并结案' },
    }, 'claim decide');
    await switchLocalProfile(page, 'demo-sales', '/');
    await mustRun(page, { type: 'platform.claim.execute', payload: { id: disp.id } }, 'claim execute');
    // 冲销/抵扣贷项通知单后关闭案件：若存在 creditNote 则先查状态
    ws = await readWorkspaceDetail(page);
    const creditNote = (ws.state.platform?.credits || []).find(n => n.claimId === claimId);
    if (!creditNote) {
      await mustRun(page, { type: 'platform.claim.close', payload: { id: claimId } }, 'claim close');
    } else {
      await switchLocalProfile(page, 'demo-finance', '/');
      await mustRun(page, {
        type: 'platform.credit.apply',
        payload: { creditId: creditNote.id, invoiceId: TARGET_INVOICE_ID, amount: 100 },
      }, 'credit apply');
      await switchLocalProfile(page, 'demo-sales', '/');
      await mustRun(page, { type: 'platform.claim.close', payload: { id: claimId } }, 'claim close');
    }
    await switchLocalProfile(page, 'demo-finance', '/');
    ws = await readWorkspaceDetail(page);
    const closedRevRes = await postCommandRaw(page, ws.id, ws.revision, {
      type: 'payable.deduction.reverse',
      payload: { id: fullDed.id, reason: '尝试冲回已结案案件的扣款' },
    });
    meta.observed.closedClaimReverseGuard = assertRejected(closedRevRes, '已结束', '已结案案件冲回扣款');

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
