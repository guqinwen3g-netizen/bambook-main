#!/usr/bin/env node
/**
 * Wave 119 实景互动动画课独立采集脚本（第 94 课）：
 * quote-to-order — 【业务员】从新建报价、条目核算、提交审批到订单管理转单闭环
 *
 * 覆盖 wiki/matrix/coverage.json 中的 5 个未覆盖任务：
 *   - quote-build          （market.quotation.save + market.quotation.costing.save）
 *   - quote-submit         （market.quotation.submit）
 *   - order-list-browse    （订单管理筛选与浏览）
 *   - order-list-export    （订单管理导出当前筛选台账 CSV）
 *   - order-from-quotation （订单管理 → 新建订单 → 从报价转单 → market.quotation.convert）
 *
 * 差异化衔接：
 *   - 不同于既有 tutorial-quote-create-submit（Cedar & Crown + GA-2711，未做专业条目核算、未设置底价线、停在待审批）
 *   - 不同于既有 tutorial-quote-convert（从报价管理入口转单 QT-26-003-V2）
 *   - 本课使用 Northwind Atelier + GA-2712 轻量填充马甲 + 15% 最低毛利率底线 + 远山服装供应商报价核算快照
 *     → 低毛利 12.5% 触发审批锁 → 业务主管批准 → （依第 10/11 课完成发正式报价与客户接受）
 *     → 订单管理筛选与导出 CSV → 从「新建订单 → 从报价转单」入口选择条目转正式订单草稿。
 *
 * 严格遵循：
 *   - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800）
 *   - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 *   - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 *   - 强校验 res?.mode === 'local'（初始 GET 与每次 POST 切换身份双校验）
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
const LESSON_DIR = 'quote-to-order';
const VIEWPORT = { width: 1440, height: 900 };

const CUSTOMER_LABEL = 'Northwind Atelier';
const CUSTOMER_ID = 'customer-1';
const PRODUCT_LABEL = 'GA-2712 · 轻量填充马甲';
const SUPPLIER_LABEL = 'SUP-0002 · 远山服装';
const SUPPLIER_ID = 'supplier-yuanshan';
const QUOTE_QTY = '600';
const QUOTE_PRICE = '24.00';
const COST_PRICE = '21.00';
const COST_TERMS = 'FOB 上海，含大货包装与基础检品，不含海运保险';
const COST_BASIS = '远山服装 AW27 成品确认报价单（模拟演示依据），有效期 30 天';
const TARGET_PERCENT = '15';
const STRATEGY_BASIS = '重点客户首单让利至 12.5% 毛利率，低于 15% 底价线，已提请主管特批';
const MANAGER_NOTE = '老客户首单拓展，核算依据齐全，准予按 24.00 USD/件 报价发出。';
const SEND_EVIDENCE = '已按正式报价单登记邮件发给 Northwind Atelier 采购联系人（模拟演示）';
const ACCEPT_EVIDENCE = '客户邮件确认接受本报价全部 600 件（模拟演示）';
const ORDER_DUE = '2027-02-20';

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

function addDays(ymd, days) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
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
  await page.waitForTimeout(options.waitAfter ?? 900);
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const today = shanghaiToday();
  const validUntil = addDays(today, 30);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));

  const assertions = {};
  const frames = [];
  let createdQuoteId = '';
  let createdQuoteCode = '';
  let createdOrderId = '';
  let createdOrderCode = '';

  try {
    // ── 0) 前置准备：以公司管理员身份（demo-admin，同属模拟公司工作区）设置成衣最低毛利率底价线 15% ──
    await switchLocalProfile(page, 'demo-admin', '/');
    await mustRun(page, {
      type: 'market.marginFloor.set',
      payload: {
        family: 'garment',
        minMarginPercent: '15',
        effectiveFrom: today,
        reason: '成衣报价底价线 15%：低于底价须提交主管业务审批',
      },
    }, '设置成衣最低毛利率 15%');

    // ── 1) 阶段 A：业务员新建报价草稿并完成供应商报价专业核算（quote-build） ──
    await switchLocalProfile(page, 'demo-sales', '/');

    let step = 1;
    await runStep(page, out, frames, step++, '打开报价管理',
      p => navItem(p, '订单履约', '报价管理'),
      l => l.click(),
      { waitAfter: 1000 });

    await runStep(page, out, frames, step++, '点击新建报价',
      p => p.locator('main').getByRole('button', { name: '新建报价', exact: true }),
      l => l.click(),
      { waitAfter: 800 });

    await runStep(page, out, frames, step++, '选择报价客户',
      p => p.locator('main').getByLabel('客户', { exact: true }),
      l => l.selectOption({ label: CUSTOMER_LABEL }),
      { value: CUSTOMER_LABEL, waitAfter: 700 });

    await runStep(page, out, frames, step++, '下一步进入报价条目',
      p => p.locator('[data-ai-guide="quotation-editor.next"]'),
      l => l.click(),
      { waitAfter: 800 });

    await runStep(page, out, frames, step++, '选择产品来源',
      p => p.locator('main').getByLabel('条目1来源', { exact: true }),
      l => l.selectOption({ label: PRODUCT_LABEL }),
      { value: PRODUCT_LABEL, waitAfter: 700 });

    await runStep(page, out, frames, step++, '填写报价数量',
      p => p.locator('main').getByLabel('条目1数量', { exact: true }),
      l => l.fill(QUOTE_QTY),
      { value: QUOTE_QTY, waitAfter: 500 });

    await runStep(page, out, frames, step++, '填写报价单价（低于15%底价线）',
      p => p.locator('main').getByLabel('条目1单价', { exact: true }),
      l => l.fill(QUOTE_PRICE),
      { value: QUOTE_PRICE, waitAfter: 600 });

    await runStep(page, out, frames, step++, '下一步进入核对保存',
      p => p.locator('[data-ai-guide="quotation-editor.next"]'),
      l => l.click(),
      { waitAfter: 800 });

    await runStep(page, out, frames, step++, '保存报价草稿',
      p => p.locator('main').getByRole('button', { name: '保存报价草稿', exact: true }),
      l => l.click(),
      { waitAfter: 1200 });

    await runStep(page, out, frames, step++, '打开新建报价单',
      p => p.locator('main').getByRole('button', { name: '打开报价单', exact: true }),
      l => l.click(),
      { waitAfter: 1000 });

    // 读取新建报价 ID 与单号
    const wsAfterSave = await readWorkspaceDetail(page);
    const createdQuote = wsAfterSave.state.market.quotations.find(q => q.customerId === CUSTOMER_ID && q.status === 'Draft' && q.total === '14400.00');
    if (!createdQuote) throw new Error('未找到刚新建的报价单（Northwind Atelier / 14400.00）');
    createdQuoteId = createdQuote.id;
    createdQuoteCode = createdQuote.code;
    console.log(`[info] created quote: ${createdQuoteCode} (${createdQuoteId}) marginFloor=${JSON.stringify(createdQuote.lines[0]?.marginFloor)}`);

    // 验证底价线已冻结在报价行上
    if (createdQuote.lines[0]?.marginFloor?.minMarginPercent !== '15') {
      throw new Error(`预期报价行冻结 15% 底价线，实际：${JSON.stringify(createdQuote.lines[0]?.marginFloor)}`);
    }

    await runStep(page, out, frames, step++, '进入条目核算',
      p => p.locator('main').getByRole('button', { name: '条目核算', exact: true }).first(),
      l => l.click(),
      { waitAfter: 1000 });

    await runStep(page, out, frames, step++, '填写来源日期',
      p => p.locator('main').getByLabel('来源日期', { exact: true }),
      l => l.fill(today),
      { value: today, waitAfter: 400 });

    await runStep(page, out, frames, step++, '选择来源供应商',
      p => p.locator('main').getByLabel('来源供应商', { exact: true }),
      l => l.selectOption({ label: SUPPLIER_LABEL }),
      { value: SUPPLIER_LABEL, waitAfter: 600 });

    await runStep(page, out, frames, step++, '填写供应商成品单价',
      p => p.locator('main').getByLabel('供应商成品单价', { exact: true }),
      l => l.fill(COST_PRICE),
      { value: COST_PRICE, waitAfter: 500 });

    await runStep(page, out, frames, step++, '填写来源交付与费用包含条件',
      p => p.locator('main').getByLabel('来源交付与费用包含条件', { exact: true }),
      l => l.fill(COST_TERMS),
      { value: COST_TERMS, waitAfter: 400 });

    await runStep(page, out, frames, step++, '填写成本来源依据',
      p => p.locator('main').getByLabel('成本来源依据', { exact: true }),
      l => l.fill(COST_BASIS),
      { value: COST_BASIS, waitAfter: 400 });

    await runStep(page, out, frames, step++, '下一步进入本次报价策略',
      p => p.locator('main').getByRole('button', { name: '下一步', exact: true }),
      l => l.click(),
      { waitAfter: 800 });

    await runStep(page, out, frames, step++, '填写目标百分比',
      p => p.locator('main').getByLabel('目标百分比', { exact: true }),
      l => l.fill(TARGET_PERCENT),
      { value: TARGET_PERCENT, waitAfter: 400 });

    await runStep(page, out, frames, step++, '填写本次报价策略依据',
      p => p.locator('main').getByLabel('本次报价策略依据', { exact: true }),
      l => l.fill(STRATEGY_BASIS),
      { value: STRATEGY_BASIS, waitAfter: 400 });

    await runStep(page, out, frames, step++, '下一步进入核对并冻结',
      p => p.locator('main').getByRole('button', { name: '下一步', exact: true }),
      l => l.click(),
      { waitAfter: 800 });

    await runStep(page, out, frames, step++, '保存核算快照',
      p => p.locator('main').getByRole('button', { name: '保存核算', exact: true }),
      l => l.click(),
      { waitAfter: 1200 });

    await runStep(page, out, frames, step++, '返回报价单详情',
      p => p.locator('main').getByRole('button', { name: '返回报价', exact: false }).first(),
      l => l.click(),
      { waitAfter: 1000 });

    // 验证核算快照已保存
    const wsAfterCost = await readWorkspaceDetail(page);
    const quoteCosted = wsAfterCost.state.market.quotations.find(q => q.id === createdQuoteId);
    if (!quoteCosted?.costingSnapshots?.length) {
      throw new Error('预期保存条目核算后存在 costingSnapshots');
    }

    // ── 2) 反向拦截验证（提交前：无依据核算、未获批直接发正式版/登记已发送、未接受转单） ──
    const wsNeg1 = await readWorkspaceDetail(page);
    assertions.missingCostBasis = assertRejected(
      await postCommandRaw(page, wsNeg1.id, wsNeg1.revision, {
        type: 'market.quotation.costing.save',
        payload: {
          quotationId: createdQuoteId,
          lineId: quoteCosted.lines[0].id,
          expectedTarget: 'stale-target',
          applyPrice: false,
          input: {
            mode: 'supplier',
            currency: 'USD',
            unit: '件',
            sourceSpecification: quoteCosted.lines[0].specification || '标准款',
            supplierId: SUPPLIER_ID,
            supplierPrice: '21.00',
            sourceDate: today,
            sourceValidUntil: '',
            sourceTerms: '',
            basis: '',
            fileIds: [],
            components: [],
            method: 'markup',
            targetPercent: '15',
            strategyBasis: '',
            proposedPrice: '24.00',
          },
        },
      }),
      '报价条目或商业条件已变化',
      '陈旧目标乐观锁拦截核算',
    );
    assertions.unapprovedSend = assertRejected(
      await postCommandRaw(page, wsNeg1.id, wsNeg1.revision, {
        type: 'market.quotation.status',
        payload: { id: createdQuoteId, status: 'Sent', evidence: '越过审批尝试发客' },
      }),
      '须先取得业务负责人审批',
      '未获批低毛利报价登记已发送被拦截',
    );
    assertions.unapprovedConvert = assertRejected(
      await postCommandRaw(page, wsNeg1.id, wsNeg1.revision, {
        type: 'market.quotation.convert',
        payload: {
          id: createdQuoteId,
          type: 'garment',
          due: ORDER_DUE,
          ownerId: 'demo-sales',
          lineIds: [quoteCosted.lines[0].id],
        },
      }),
      '仅客户已接受的报价可转订单',
      '草稿报价直接转单被拦截',
    );

    // ── 3) 阶段 B：提交业务审批与主管批准（quote-submit） ──
    await runStep(page, out, frames, step++, '提交业务审批',
      p => p.locator('[data-ai-guide="quotations.submit-approval"]'),
      l => l.click(),
      { waitAfter: 1200 });

    // 验证业务员不可自审（403）
    const wsSelf = await readWorkspaceDetail(page);
    assertions.salesSelfApprove403 = assertRejected(
      await postCommandRaw(page, wsSelf.id, wsSelf.revision, {
        type: 'market.quotation.decide',
        payload: { id: createdQuoteId, decision: 'approved', note: '自审测试' },
      }),
      'FORBIDDEN',
      '业务员自审报价审批 403',
    );
    // 验证未获批待审不可直接生成正式报价单
    assertions.pendingFormalDoc = assertRejected(
      await postCommandRaw(page, wsSelf.id, wsSelf.revision, {
        type: 'market.quotation.document',
        payload: { id: createdQuoteId, draft: false },
      }),
      '审批',
      '待审批报价生成正式报价单被拦截',
    );

    // 切换部门主管（周敏）打开该报价详情并批准
    await switchLocalProfile(page, 'demo-reviewer', '/');
    await (await navItem(page, '订单履约', '报价管理')).click();
    await waitAppReady(page);
    await page.locator('main').getByText(createdQuoteCode).first().click();
    await page.waitForTimeout(450);
    await page.locator('main').getByRole('button', { name: '打开报价单', exact: true }).click();
    await waitAppReady(page);

    await runStep(page, out, frames, step++, '主管点击批准',
      p => p.locator('[data-ai-guide="quotations.approve"]'),
      l => l.click(),
      { waitAfter: 700 });

    // 填好审批意见（在对话框确认按钮高亮帧前填入，确保截图清楚看到完整审批依据）
    await page.locator('.mist-dialog').last().getByLabel('审批意见', { exact: false }).fill(MANAGER_NOTE);
    await page.waitForTimeout(300);

    await runStep(page, out, frames, step++, '主管确认批准报价',
      p => p.locator('.mist-dialog').last().getByRole('button', { name: '批准', exact: true }),
      l => l.click(),
      { waitAfter: 1200 });

    // ── 4) 衔接待发→客户接受（依第 10/11 课走标准后端命令，避免与既有课重复拖长步数） ──
    await switchLocalProfile(page, 'demo-sales', '/');
    await mustRun(page, {
      type: 'market.quotation.status',
      payload: { id: createdQuoteId, status: 'Sent', evidence: SEND_EVIDENCE },
    }, '登记报价已发送');
    await mustRun(page, {
      type: 'market.quotation.status',
      payload: { id: createdQuoteId, status: 'Accepted', evidence: ACCEPT_EVIDENCE },
    }, '登记客户接受报价');

    // ── 5) 阶段 C：订单管理筛选、导出与从报价选条目新建订单 ──
    await runStep(page, out, frames, step++, '打开订单管理',
      p => navItem(p, '订单履约', '订单管理'),
      l => l.click(),
      { waitAfter: 1000 });

    await runStep(page, out, frames, step++, '打开主单审批筛选',
      p => p.locator('main button.mist-chip').filter({ hasText: '主单审批' }).first(),
      async l => {
        await l.click();
        await page.waitForTimeout(250);
        await page.locator('.mist-menu [role="menuitemradio"]').filter({ hasText: '已批准' }).first().click();
      },
      { value: '已批准', waitAfter: 700 });

    await runStep(page, out, frames, step++, '打开导出确认弹窗',
      p => p.locator('[data-ai-guide="orders.export"]'),
      l => l.click(),
      { waitAfter: 500 });

    await runStep(page, out, frames, step++, '确认导出订单台账 CSV',
      p => p.locator('.mist-dialog').last().getByRole('button', { name: '导出', exact: true }),
      async l => {
        const dlPromise = page.waitForEvent('download', { timeout: 6000 }).catch(() => null);
        await l.click();
        const dl = await dlPromise;
        if (dl) {
          console.log(`[info] csv export downloaded: ${dl.suggestedFilename()}`);
          assertions.csvExportFilename = dl.suggestedFilename();
        } else {
          console.log('[warn] csv export download event not captured within 6s');
        }
      },
      { waitAfter: 700 });

    await runStep(page, out, frames, step++, '点击新建订单',
      p => p.locator('[data-ai-guide="orders.create"]'),
      l => l.click(),
      { waitAfter: 700 });

    await runStep(page, out, frames, step++, '选择从报价转单',
      async p => {
        const btn = p.locator('[data-ai-guide="order-source.quotation"]');
        await btn.waitFor({ state: 'visible', timeout: 12000 });
        await p.waitForFunction(() => {
          const el = document.querySelector('[data-ai-guide="order-source.quotation"]');
          return !!el && !el.hasAttribute('disabled');
        }, { timeout: 12000 });
        await p.waitForTimeout(250);
        return btn;
      },
      l => l.click(),
      { waitAfter: 700 });

    await runStep(page, out, frames, step++, '选中客户已接受报价',
      p => p.locator('.mist-dialog').last().getByRole('radio').filter({ hasText: createdQuoteCode }).first(),
      l => l.click(),
      { waitAfter: 600 });

    await runStep(page, out, frames, step++, '填写订单交期',
      p => p.locator('.mist-dialog').last().getByLabel('订单交期', { exact: true }),
      l => l.fill(ORDER_DUE),
      { value: ORDER_DUE, waitAfter: 500 });

    await runStep(page, out, frames, step++, '转为订单草稿',
      p => p.locator('[data-ai-guide="order-source.convert-submit"]'),
      l => l.click(),
      { waitAfter: 1400 });

    // 验证新订单详情页已打开
    const wsAfterConvert = await readWorkspaceDetail(page);
    const quoteFinal = wsAfterConvert.state.market.quotations.find(q => q.id === createdQuoteId);
    createdOrderId = quoteFinal?.convertedOrderId || '';
    const orderFinal = wsAfterConvert.state.orders.find(o => o.id === createdOrderId);
    if (!orderFinal) throw new Error('预期转单后生成正式订单草稿');
    createdOrderCode = orderFinal.code;
    console.log(`[info] converted order: ${createdOrderCode} (${createdOrderId}) amount=${orderFinal.currency} ${orderFinal.amount}`);

    await page.locator('main').getByText(createdOrderCode).first().waitFor({ state: 'visible', timeout: 12000 });
    await scrollAllTop(page);
    await page.mouse.move(0, 0);
    await waitToastGone(page);
    await page.waitForTimeout(450);
    await shot(page, path.join(out, 'result'));

    // ── 6) 终局反向校验：重复转单拦截 + 4 个无写权岗位 RBAC 403 ──
    assertions.duplicateConvert = assertRejected(
      await postCommandRaw(page, wsAfterConvert.id, wsAfterConvert.revision, {
        type: 'market.quotation.convert',
        payload: {
          id: createdQuoteId,
          type: 'garment',
          due: ORDER_DUE,
          ownerId: 'demo-sales',
          lineIds: [quoteFinal.lines[0].id],
        },
      }),
      '已转入订单',
      '已转条目重复转单被拦截',
    );

    const dummySaveCmd = {
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: CUSTOMER_ID,
          currency: 'USD',
          season: 'AW27',
          validUntil,
          deliveryTerms: 'FOB 上海',
          paymentTerms: 'T/T 30/70',
          lines: [{ productId: '', name: '越权测试', style: 'X', qty: '1', unit: '件', price: '10.00' }],
        },
      },
    };
    const dummyConvertCmd = {
      type: 'market.quotation.convert',
      payload: { id: createdQuoteId, type: 'garment', due: ORDER_DUE, ownerId: 'demo-sales', lineIds: [quoteFinal.lines[0].id] },
    };

    for (const [profileId, roleLabel] of [
      ['demo-finance', '财务'],
      ['demo-qc', 'QC'],
      ['demo-warehouse', '后勤单证'],
      ['demo-admin', '管理员'],
    ]) {
      await switchLocalProfile(page, profileId, '/');
      const wsR = await readWorkspaceDetail(page);
      assertions[`${profileId}_save403`] = assertRejected(
        await postCommandRaw(page, wsR.id, wsR.revision, dummySaveCmd),
        'FORBIDDEN',
        `${roleLabel} 无报价写权拦截（save 403）`,
      );
      assertions[`${profileId}_convert403`] = assertRejected(
        await postCommandRaw(page, wsR.id, wsR.revision, dummyConvertCmd),
        'FORBIDDEN',
        `${roleLabel} 无订单/转单写权拦截（convert 403）`,
      );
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
            quoteCode: createdQuoteCode,
            orderCode: createdOrderCode,
            assertions,
          },
        },
        null,
        2,
      ) + '\n',
    );
    console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR} (quote=${createdQuoteCode}, order=${createdOrderCode})`);
  } finally {
    await page.close();
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
