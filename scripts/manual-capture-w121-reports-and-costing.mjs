#!/usr/bin/env node
/**
 * Wave 121 实景互动动画课独立采集脚本（第 95 课 · 一课抵七课）：
 * reports-and-costing — 【财务/主管】经营成本利润核算与五大核心报表全景核查
 *
 * 覆盖 wiki/matrix/coverage.json 中的 7 个未覆盖任务：
 *   - cost-profit           （/?view=bom：订单核算、本单准确来源、经营汇总与直达报表中心）
 *   - report-actual-cost    （/?view=reports section=actual：订单核算抽屉、登记费用、转应付、作废留痕）
 *   - report-margin         （/?view=reports section=margin：人民币折算毛利与原币合同毛利切换核对）
 *   - report-sales          （/?view=reports section=sales：客户销售额与统计日期口径切换）
 *   - report-aging          （/?view=reports section=aging：应收账龄分布与币种筛选）
 *   - report-cash           （/?view=reports section=cash：资金月报收付款与净流入核查）
 *   - report-order-progress （/?view=reports section=orders：订单进度与逾期筛选）
 *
 * 严格遵循：
 *   - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800），并同步校验 1280×800 零页面横向溢出
 *   - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 *   - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 *   - 强校验 res?.mode === 'local'（初始 GET 与每次 POST 切换身份双校验）
 *   - 真实正/反向后端权限断言（QC / 后勤 / 业务员 / 部门主管 / 管理员均无法写入费用；QC / 后勤 / 业务员界面隐藏毛利/核算/资金月报）
 *   - 浮标重叠严格阻断（checkFloatingOverlap 命中即抛错）
 *   - 空白帧严格阻断（像素亮度方差 < 12 或体积 < 8192B 即抛错）
 *   - pageerror 严格阻断（errors 非空即抛错）
 *   - 零硬编码本机用户目录路径；仅使用模拟种子数据，零真实客户/工厂/供应商/员工名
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
const LESSON_DIR = 'reports-and-costing';
const VIEWPORT = { width: 1440, height: 900 };

const TARGET_ORDER_CODE = 'SO-G-2026-017';
const TARGET_SHIPMENT_CODE = 'SHP-2612-001';
const FX_MONTH = '2026-11';
const FREIGHT_AMOUNT = '850.00';
const FREIGHT_VENDOR = '东海国际货代';
const FREIGHT_REF = 'FW-2612-001';
const FREIGHT_DUE = '2027-01-20';
const DUP_BANK_REF = 'BK-2612-001';
const DUP_BANK_AMOUNT = '120.00';
const VOID_REASON = '银行手续费重复登记，保留原记录作废';
const PAYABLE_SUPPLIER_CODE = 'SUP-0006';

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

async function scrollAllTop(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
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

async function navItem(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(300);
  }
  const loc = page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true }).first();
  await expandNavGroupFor(page, loc);
  return loc;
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

async function runStep(page, out, frames, index, label, locatorFn, actFn, options = {}) {
  const target = await locatorFn(page);
  await waitForHitTarget(target);
  await page.mouse.move(0, 0);
  await waitToastGone(page);
  await page.waitForTimeout(260);
  const rawBox = await target.boundingBox();
  const box = clampTarget(rawBox, label);
  await checkFloatingOverlap(page, box, label);
  const image = String(index).padStart(2, '0');
  await shot(page, path.join(out, image));
  frames.push({
    image: `${image}.webp`,
    target: box,
    ...(options.value !== undefined ? { value: options.value } : {}),
  });
  console.log(`[step ${image}] ${label} box=${JSON.stringify(box)}`);
  await actFn(target, page);
  await waitAppReady(page);
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message || String(err)));

  const today = shanghaiToday();
  const frames = [];
  const assertions = {};

  try {
    // 0) 切换财务林舒，核对初始模拟种子数据，并预置 1 笔误登重复银行手续费供「作废保留审计留痕」实操演示
    await switchLocalProfile(page, 'demo-finance', '/');
    const ws0 = await readWorkspaceDetail(page);
    const st0 = ws0.state;
    const targetOrder = st0.orders.find(o => o.code === TARGET_ORDER_CODE);
    const targetShipment = st0.fulfillment.shipments.find(s => s.code === TARGET_SHIPMENT_CODE);
    const payableSupplier = (st0.market?.suppliers || []).find(s => s.code === PAYABLE_SUPPLIER_CODE);
    if (!targetOrder) throw new Error(`未找到模拟订单 ${TARGET_ORDER_CODE}`);
    if (!targetShipment) throw new Error(`未找到模拟出运单 ${TARGET_SHIPMENT_CODE}`);
    if (!payableSupplier) throw new Error(`未找到活跃供应商 ${PAYABLE_SUPPLIER_CODE}`);

    const existingExpenses = st0.orderCosts?.expenses || st0.orderCost?.expenses || st0.orderExpenses || [];
    let dupExpense = existingExpenses.find(e => e.ref === DUP_BANK_REF && !e.voided);
    if (!dupExpense) {
      const regRes = await mustRun(
        page,
        {
          type: 'cost.expense.register',
          payload: {
            category: 'bank',
            vendor: '模拟银行',
            ref: DUP_BANK_REF,
            date: today,
            currency: 'CNY',
            amount: DUP_BANK_AMOUNT,
            note: '重复登记的银行手续费，待财务作废留痕（演示预置）',
            scope: 'orders',
            orderIds: [targetOrder.id],
            basis: 'equal',
          },
        },
        '预置待作废银行手续费',
      );
      const wsAfterPre = await readWorkspaceDetail(page);
      dupExpense = (wsAfterPre.state.orderCosts?.expenses || wsAfterPre.state.orderCost?.expenses || wsAfterPre.state.orderExpenses || []).find(
        e => e.id === regRes.id || e.ref === DUP_BANK_REF,
      );
    }
    if (!dupExpense) {
      // Fallback: grab any active non-payable expense matching DUP_BANK_REF from latest state
      const wsLatest = await readWorkspaceDetail(page);
      const allKeys = Object.keys(wsLatest.state);
      throw new Error(`预置待作废费用后未找到记录（state keys=${allKeys.join(',')}）`);
    }
    const dupExpenseCode = dupExpense.code;
    console.log(`[seed] dupExpense=${dupExpenseCode} (${DUP_BANK_REF}) targetOrder=${targetOrder.code} shipment=${targetShipment.code} supplier=${payableSupplier.code}·${payableSupplier.name}`);

    // 从财务首页起步
    await page.goto(BASE + '/?view=cockpit', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    await scrollAllTop(page);

    // ===== Phase 1: 成本与利润核算 (/?view=bom — covers cost-profit) =====
    let stepIdx = 1;
    await runStep(
      page, out, frames, stepIdx++,
      '财务打开「成本与利润核算」',
      p => navItem(p, '财务与成本', '成本与利润核算'),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      `打开订单 ${TARGET_ORDER_CODE} 核算详情`,
      p => p.getByRole('row', { name: new RegExp(TARGET_ORDER_CODE) }).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '切换到「经营汇总」标签',
      p => p.getByRole('tab', { name: '经营汇总', exact: true }).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '点击「打开报表中心 · 订单核算」',
      p => p.getByRole('button', { name: '打开报表中心 · 订单核算', exact: true }).first(),
      async el => { await el.click(); },
    );

    // ===== Phase 2: 报表 1 — 订单核算与实际费用闭环 (section=actual — covers report-actual-cost) =====
    await runStep(
      page, out, frames, stepIdx++,
      `填写暂估月份 ${FX_MONTH}`,
      p => p.locator('input[aria-label="核算暂估月份"]').first(),
      async el => { await el.fill(FX_MONTH); await el.blur(); },
      { value: FX_MONTH },
    );

    await runStep(
      page, out, frames, stepIdx++,
      `点开订单 ${TARGET_ORDER_CODE} 实际核算抽屉`,
      p => p.locator('[data-order-actual-cost]').getByRole('row', { name: new RegExp(TARGET_ORDER_CODE) }).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '关闭实际核算抽屉',
      p => p.getByRole('dialog').getByRole('button', { name: /关闭|Close/i }).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '点击「登记费用」新增海运费',
      p => p.locator('[data-order-actual-cost]').getByRole('button', { name: '登记费用', exact: true }).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      `填写海运费金额 ${FREIGHT_AMOUNT}`,
      p => p.getByRole('dialog').locator('input[aria-label="费用金额"]').first(),
      async el => { await el.fill(FREIGHT_AMOUNT); },
      { value: FREIGHT_AMOUNT },
    );

    await runStep(
      page, out, frames, stepIdx++,
      `填写收款方「${FREIGHT_VENDOR}」`,
      p => p.getByRole('dialog').locator('input[aria-label="收款方"]').first(),
      async el => { await el.fill(FREIGHT_VENDOR); },
      { value: FREIGHT_VENDOR },
    );

    await runStep(
      page, out, frames, stepIdx++,
      `填写单据号 ${FREIGHT_REF}`,
      p => p.getByRole('dialog').locator('input[aria-label="发票或单据号"]').first(),
      async el => { await el.fill(FREIGHT_REF); },
      { value: FREIGHT_REF },
    );

    await runStep(
      page, out, frames, stepIdx++,
      `选择出运单 ${TARGET_SHIPMENT_CODE}`,
      p => p.getByRole('dialog').locator('select[aria-label="出运"]').first(),
      async el => { await el.selectOption(targetShipment.id); },
      { value: `${TARGET_SHIPMENT_CODE} · Northwind Atelier` },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '点击「登记并分摊」保存海运费',
      p => p.getByRole('dialog').getByRole('button', { name: '登记并分摊', exact: true }).first(),
      async el => { await el.click(); },
    );

    // 获取新登记海运费编号
    const wsAfterReg = await readWorkspaceDetail(page);
    const expensesList = wsAfterReg.state.orderCosts?.expenses || wsAfterReg.state.orderCost?.expenses || wsAfterReg.state.orderExpenses || [];
    const freightExpense = expensesList.find(e => e.ref === FREIGHT_REF && !e.voided);
    if (!freightExpense) throw new Error(`未找到刚登记的海运费 ${FREIGHT_REF}`);
    const freightCode = freightExpense.code;
    console.log(`[live] freightExpense=${freightCode} (${FREIGHT_REF})`);

    await runStep(
      page, out, frames, stepIdx++,
      `对海运费 ${freightCode} 点击「转应付」`,
      p => p.locator(`button[aria-label="转应付 ${freightCode}"]`).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      `选择收款供应商 ${PAYABLE_SUPPLIER_CODE} · ${payableSupplier.name}`,
      p => p.getByRole('dialog').locator('select[aria-label="收款供应商"]').first(),
      async el => { await el.selectOption(payableSupplier.id); },
      { value: `${PAYABLE_SUPPLIER_CODE} · ${payableSupplier.name}` },
    );

    await runStep(
      page, out, frames, stepIdx++,
      `填写付款到期日 ${FREIGHT_DUE}`,
      p => p.getByRole('dialog').locator('input[aria-label="付款到期日"]').first(),
      async el => { await el.fill(FREIGHT_DUE); },
      { value: FREIGHT_DUE },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '点击「转应付」生成应付票据',
      p => p.getByRole('dialog').getByRole('button', { name: '转应付', exact: true }).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      `对误登费用 ${dupExpenseCode} 点击「作废」`,
      p => p.locator(`button[aria-label="作废 ${dupExpenseCode}"]`).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '填写作废原因',
      p => p.getByRole('dialog').locator('input[aria-label="作废原因"]').first(),
      async el => { await el.fill(VOID_REASON); },
      { value: VOID_REASON },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '点击「作废」确认保留审计留痕',
      p => p.getByRole('dialog').getByRole('button', { name: '作废', exact: true }).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '勾选「显示已作废」展开审计留痕',
      p => p.locator('[data-order-actual-cost] label').filter({ hasText: '显示已作废' }).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '核对已作废费用审计留痕',
      p => p.locator('[data-order-actual-cost]').getByRole('row', { name: new RegExp(dupExpenseCode) }).getByText('已作废', { exact: true }).first(),
      async (_el, p) => { await scrollAllTop(p); },
    );

    // ===== Phase 3: 报表 2 — 订单毛利 (section=margin — covers report-margin) =====
    await scrollAllTop(page);
    await runStep(
      page, out, frames, stepIdx++,
      '切换到「订单毛利」核查人民币折算',
      p => p.getByRole('tab', { name: '订单毛利', exact: true }).first(),
      async el => { await el.click(); },
    );

    // 确保展示有汇率月份 2026-11
    const fxMonthInput = page.locator('input[aria-label="暂估月份"]').first();
    if (await fxMonthInput.isVisible().catch(() => false)) {
      await fxMonthInput.fill(FX_MONTH);
      await fxMonthInput.blur();
      await waitAppReady(page);
    }

    await runStep(
      page, out, frames, stepIdx++,
      '将折算口径切至「原币（不折算）」',
      p => p.locator('select[aria-label="折算口径"]').first(),
      async el => { await el.selectOption('none'); },
      { value: '原币（不折算）' },
    );

    // ===== Phase 4: 报表 3 — 客户销售额 (section=sales — covers report-sales) =====
    await scrollAllTop(page);
    await runStep(
      page, out, frames, stepIdx++,
      '切换到「客户销售额」报表',
      p => p.getByRole('tab', { name: '客户销售额', exact: true }).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '将统计日期切为「开票日」',
      p => p.locator('select[aria-label="统计日期"]').first(),
      async el => { await el.selectOption('invoice'); },
      { value: '开票日' },
    );

    // ===== Phase 5: 报表 4 — 应收账龄 (section=aging — covers report-aging) =====
    await scrollAllTop(page);
    await runStep(
      page, out, frames, stepIdx++,
      '切换到「应收账龄」核查逾期分布',
      p => p.getByRole('tab', { name: '应收账龄', exact: true }).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '筛选 USD 币种聚焦重点账龄',
      p => p.locator('select[aria-label="币种"]').first(),
      async el => { await el.selectOption('USD'); },
      { value: 'USD' },
    );

    // ===== Phase 6: 报表 5 — 资金月报 (section=cash — covers report-cash) =====
    await scrollAllTop(page);
    await runStep(
      page, out, frames, stepIdx++,
      '切换到「资金月报」核查收付款与净流入',
      p => p.getByRole('tab', { name: '资金月报', exact: true }).first(),
      async (el, p) => {
        await el.click();
        await waitAppReady(p);
        // 切至资金月报后再清空币种筛选，确保前帧（应收账龄）真实呈现 USD 筛选态，而资金月报帧完整展示多币种
        const curSel = p.locator('select[aria-label="币种"]').first();
        if (await curSel.isVisible().catch(() => false)) {
          await curSel.selectOption('');
        }
      },
    );

    // ===== Phase 7: 报表 6 — 订单进度与逾期 (section=orders — covers report-order-progress) =====
    await scrollAllTop(page);
    await runStep(
      page, out, frames, stepIdx++,
      '切换到「订单进度与逾期」报表',
      p => p.getByRole('tab', { name: /订单进度与逾期/ }).first(),
      async el => { await el.click(); },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '筛选「已逾期」交期状态',
      p => p.locator('select[aria-label="交期状态"]').first(),
      async el => { await el.selectOption('overdue'); },
      { value: '已逾期' },
    );

    // 捕获结果帧 result.webp（已筛选逾期订单清单）
    await scrollAllTop(page);
    await waitToastGone(page);
    await page.waitForTimeout(350);
    await shot(page, path.join(out, 'result'));

    // 校验最终状态（正向业务断言）
    const wsFinal = await readWorkspaceDetail(page);
    const finalExpenses = wsFinal.state.orderCosts?.expenses || wsFinal.state.orderCost?.expenses || wsFinal.state.orderExpenses || [];
    const finalFreight = finalExpenses.find(e => e.code === freightCode);
    const finalDup = finalExpenses.find(e => e.code === dupExpenseCode);
    const linkedBill = (wsFinal.state.payables?.bills || []).find(b => b.expenseId === freightExpense.id || b.invoiceNo === FREIGHT_REF);
    if (!finalFreight || finalFreight.voided) throw new Error('正向断言失败：海运费未正常保存');
    if (!linkedBill) throw new Error('正向断言失败：海运费未生成对应应付票据');
    if (!finalDup || !finalDup.voided) throw new Error('正向断言失败：重复银行手续费未标记已作废');
    assertions.finance_positive = {
      freightCode,
      payableBillCode: linkedBill.code,
      voidedExpenseCode: dupExpenseCode,
    };

    // 1280×800 横向溢出快速复核
    await page.setViewportSize({ width: 1280, height: 800 });
    const overflow1280 = {};
    for (const sec of ['sales', 'margin', 'actual', 'aging', 'cash', 'orders']) {
      await page.goto(`${BASE}/?view=reports&section=${sec}`, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      overflow1280[sec] = ov;
      if (ov > 2) throw new Error(`1280×800 报表 ${sec} 页面存在横向溢出：${ov}px`);
    }
    assertions.overflow1280 = overflow1280;
    await page.setViewportSize(VIEWPORT);

    // 反向 RBAC 断言（后端 403 + 界面隐藏）
    const dummyRegisterCmd = {
      type: 'cost.expense.register',
      payload: {
        category: 'bank',
        vendor: '越权测试',
        ref: 'UNAUTH-001',
        date: today,
        currency: 'CNY',
        amount: '10.00',
        scope: 'orders',
        orderIds: [targetOrder.id],
        basis: 'equal',
      },
    };
    const dummyPayableCmd = {
      type: 'cost.expense.payable',
      payload: { id: freightExpense.id, supplierId: payableSupplier.id, invoiceNo: 'UNAUTH-AP', due: FREIGHT_DUE },
    };
    const dummyVoidCmd = {
      type: 'cost.expense.void',
      payload: { id: freightExpense.id, reason: '越权作废测试' },
    };

    for (const [profileId, roleLabel, expectHiddenTabs] of [
      ['demo-qc', 'QC', true],
      ['demo-warehouse', '后勤单证', true],
      ['demo-sales', '业务员', true],
      ['demo-reviewer', '部门主管', false],
      ['demo-admin', '管理员', false],
    ]) {
      await switchLocalProfile(page, profileId, '/?view=reports&section=margin');
      const wsR = await readWorkspaceDetail(page);
      assertions[`${profileId}_register403`] = assertRejected(
        await postCommandRaw(page, wsR.id, wsR.revision, dummyRegisterCmd),
        'FORBIDDEN',
        `${roleLabel} 无费用登记权限拦截（403）`,
      );
      assertions[`${profileId}_payable403`] = assertRejected(
        await postCommandRaw(page, wsR.id, wsR.revision, dummyPayableCmd),
        'FORBIDDEN',
        `${roleLabel} 无费用转应付权限拦截（403）`,
      );
      assertions[`${profileId}_void403`] = assertRejected(
        await postCommandRaw(page, wsR.id, wsR.revision, dummyVoidCmd),
        'FORBIDDEN',
        `${roleLabel} 无费用作废权限拦截（403）`,
      );
      if (expectHiddenTabs) {
        const tabsText = await page.evaluate(() => [...document.querySelectorAll('[role=tab]')].map(t => (t.textContent || '').trim()));
        for (const secretTab of ['订单毛利', '订单核算', '资金月报']) {
          if (tabsText.includes(secretTab)) {
            throw new Error(`RBAC 泄露：${roleLabel} 不应看到报表标签「${secretTab}」，实际 ${JSON.stringify(tabsText)}`);
          }
        }
        assertions[`${profileId}_hiddenTabs`] = tabsText;
      }
      if (profileId === 'demo-qc') {
        const hasNavBom = await page.evaluate(() =>
          [...document.querySelectorAll('nav a, nav button, .mist-nav-item')].some(el => (el.textContent || '').includes('成本与利润核算')),
        );
        if (hasNavBom) throw new Error('RBAC 泄露：QC 不应在侧边栏看到「成本与利润核算」');
        assertions.demo_qc_navBomHidden = true;
      }
    }

    if (errors.length) {
      throw new Error(`页面发生运行时错误（pageerror 阻断）：${errors.join(' | ')}`);
    }

    fs.writeFileSync(
      path.join(out, 'capture.json'),
      JSON.stringify(
        {
          viewport: VIEWPORT,
          frames,
          result: 'result.webp',
          provenance: {
            softwareCommit: COMMIT,
            capturedAt: new Date().toISOString(),
            orderCode: TARGET_ORDER_CODE,
            shipmentCode: TARGET_SHIPMENT_CODE,
            fxMonth: FX_MONTH,
            freightCode,
            payableBillCode: linkedBill.code,
            voidedExpenseCode: dupExpenseCode,
            assertions,
          },
        },
        null,
        2,
      ) + '\n',
    );
    console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
