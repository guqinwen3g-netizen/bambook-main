#!/usr/bin/env node
/**
 * Wave 122 实景互动动画课独立采集脚本（第 96 课）：
 * internal-and-transfer — 【业务员/主管/财务】内部交付接收、合同转交、短料结案与报废不追偿
 *
 * 覆盖 wiki/matrix/coverage.json 中的 5 个未覆盖任务：
 *   - internal-fabric-order （内部用途订单交付发起：order.internal.send；注：内部面料分配/发料/点收已由第 8 课覆盖）
 *   - order-internal-inbox  （订单管理「内部接收」点收、拒收与退回：order.internal.receive + order.internal.returnRejected）
 *   - sourcing-transfer     （已批准未收货合同转给其他供应商：sourcing.purchase.transfer）
 *   - fabric-shortclose     （内部面料短料结案不补发：order.fabric.shortClose）
 *   - scrap-norecovery      （退料报废后负责人确认不追偿与财务核对无补偿：fulfillment.inventory.quarantine.noRecovery + payable.disposal.review）
 *
 * 严格遵循：
 *   - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800）
 *   - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 *   - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 *   - 强校验 res?.mode === 'local'（初始 GET 与每次 POST 切换身份双校验）
 *   - 浮标重叠严格阻断（checkFloatingOverlap 命中即抛错）
 *   - 空白帧严格阻断（像素亮度方差 < 12 或体积 < 8192B 即抛错）
 *   - pageerror 严格阻断（errors 非空即抛错）
 *   - 1280×800 横向溢出检查（scrollWidth <= clientWidth）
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
const LESSON_DIR = 'internal-and-transfer';
const VIEWPORT = { width: 1440, height: 900 };

// ── 模拟业务常量（严禁真实客户/工厂/员工名） ──
const GARMENT_ORDER_CODE = 'SO-G-2026-015';
const GARMENT_STYLE_COAT = 'CC-AW27-COAT-014';
const GARMENT_NAME_COAT = '双面羊毛城市大衣';
const GARMENT_STYLE_BLAZER = 'CC-AW27-CHECK-003';
const FABRIC_PO_CODE = 'CG-F-2612-001';
const FABRIC_ORDER_CODE = 'SO-F-26-002';
const SUPPLIER_YUANSHAN_ID = 'supplier-yuanshan';
const SUPPLIER_YUANSHAN = '远山服装';
const SUPPLIER_JIANGNAN_ID = 'supplier-jiangnan';
const SUPPLIER_JIANGNAN = '江南成衣';

const INTERNAL_ORDER_LINE_NAME = '内部陈列羊毛马甲';
const INTERNAL_ORDER_LINE_STYLE = 'INT-AW27-VEST-01';
const INTERNAL_DELIVERY_QTY = 20;
const INTERNAL_ACCEPT_QTY = '18';
const INTERNAL_REJECT_QTY = '2';

const TRANSFER_NEW_PRICE = '86';
const TRANSFER_REASON = '远山服装排期紧张，经双方书面确认取消原加工单，整单转交江南成衣承接';

const SHORT_CLOSE_REASON = '华盛毛纺确认 30 米色差纬斜报废料不再补发，成衣单按实收 2350 米短结';
const NO_RECOVERY_EVIDENCE = '经核实属小批量色差损耗且低于起赔门槛，公司决定内部消化不追偿';
const FINANCE_REVIEW_EVIDENCE = '已核对 QC 不合格复检报告、报废依据与主管不追偿决定，确认无补偿，原采购结算不变';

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

// 简洁合规的手写签名 SVG（供模拟审批命令使用）
const DEMO_SIGN_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 100" width="320" height="100" fill="none" stroke="#1f2937" stroke-linecap="round" stroke-linejoin="round"><path d="M24 68Q80 20 150 60" stroke-width="3"/><path d="M150 60Q220 92 290 42" stroke-width="3"/></svg>';

async function makeValidSignaturePng() {
  return { svg: DEMO_SIGN_SVG };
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
    const def = await (await fetch('/api/mist/workspaces/default')).json();
    const ws = def.workspace || def;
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

async function mustRun(page, command, label, extra = {}) {
  const ws = await readWorkspaceDetail(page);
  const res = await postCommandRaw(page, ws.id, ws.revision, command, extra);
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

async function checkOverflowAt1280(page, label) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(200);
  const ov = await page.evaluate(() => {
    const doc = document.documentElement;
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
  });
  await page.setViewportSize(VIEWPORT);
  await page.waitForTimeout(200);
  if (ov.scrollWidth > ov.clientWidth + 1) {
    throw new Error(`1280×800 横向溢出（${label}）：scrollWidth=${ov.scrollWidth} > clientWidth=${ov.clientWidth}`);
  }
  return ov;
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

function visibleDialog(page) {
  return page.locator('[role="dialog"]').last();
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const today = shanghaiToday();
  const due = addDays(today, 30);
  const transferDue = addDays(today, 45);
  const qcDue = addDays(today, 2);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));

  const assertions = {};
  const overflowChecks = {};
  const frames = [];

  try {
    // ════════════════════════════════════════════════════════════════
    // 0) 真实业务命令准备 3 组前置数据（同一模拟公司工作区）
    // ════════════════════════════════════════════════════════════════
    await switchLocalProfile(page, 'demo-sales', '/');
    const sign = await makeValidSignaturePng(page);
    const ws0 = await readWorkspaceDetail(page);
    const st0 = ws0.state;
    const order015 = st0.orders.find(o => o.code === GARMENT_ORDER_CODE);
    const lineCoat = st0.orderLines.find(l => l.orderId === order015.id && l.style === GARMENT_STYLE_COAT);
    const lineBlazer = st0.orderLines.find(l => l.orderId === order015.id && l.style === GARMENT_STYLE_BLAZER);
    const fabricOrder = st0.orders.find(o => o.code === FABRIC_ORDER_CODE);
    const fabricLine = st0.orderLines.find(l => l.orderId === fabricOrder.id && l.style === 'CC-AW27-COAT-014-FAB');
    const fabricPo = st0.fulfillment.purchases.find(p => p.code === FABRIC_PO_CODE);
    const transferPoDraft = st0.fulfillment.purchases.find(p => p.code === 'CG-G-2612-002');
    const fabricStock = st0.fulfillment.stock.find(s => s.purchaseId === fabricPo.id);
    if (!order015 || !lineCoat || !lineBlazer || !fabricOrder || !fabricLine || !fabricPo || !transferPoDraft || !fabricStock) {
      throw new Error('演示种子缺少预期订单、采购或批次数据');
    }

    // ── 前置 A：内部用途成衣订单 → 批准 → 加工单批准确认 → 生产尺码/产前样/放行/完工 → 大货终检通过 → 收货 20 件 ──
    const intOrderRes = await mustRun(page, {
      type: 'order.create',
      payload: {
        type: 'garment',
        customerId: '',
        season: 'AW27',
        currency: 'CNY',
        due,
        ownerId: 'demo-sales',
        governance: {
          kind: 'internal',
          poNumber: '',
          confirmationFileIds: [],
          internalPurpose: '展厅陈列样衣',
          receiver: '面料部 / 沈禾',
          quantityBasis: 'total',
          quantityBasisNote: '内部用途样衣按条目总量核验',
          paymentMethod: 'OTHER',
          depositPercent: 0,
          preShipmentPercent: 0,
          paymentNote: '内部用途成品交付，不对外收款',
          incoterm: 'EXW',
          deliveryPlace: '上海展厅仓库',
        },
        lines: [{ name: INTERNAL_ORDER_LINE_NAME, style: INTERNAL_ORDER_LINE_STYLE, qty: INTERNAL_DELIVERY_QTY, unit: '件', price: 0, img: 'clay', fulfillmentMode: 'full_package', cmtIncludedItems: [], breakdown: { kind: 'garment', sizes: ['M', 'L'], rows: [{ color: '深灰', quantities: [10, 10] }] } }],
      },
    }, '创建内部用途成衣订单');
    const intOrderId = intOrderRes.orderId;
    await mustRun(page, { type: 'order.governance.submit', payload: { orderId: intOrderId } }, '提交内部用途成衣订单');

    await switchLocalProfile(page, 'demo-reviewer', '/');
    await mustRun(page, { type: 'order.governance.decide', payload: { id: intOrderId, decision: 'approved', note: '同意安排内部展厅陈列样衣制作' } }, '主管批准内部用途成衣订单', { signature: sign });

    await switchLocalProfile(page, 'demo-sales', '/');
    const wsA = await readWorkspaceDetail(page);
    const intOrder = wsA.state.orders.find(o => o.id === intOrderId);
    const intOrderCode = intOrder.code;
    const intLine = wsA.state.orderLines.find(l => l.orderId === intOrderId);

    const intPoRes = await mustRun(page, {
      type: 'fulfillment.procurement.save',
      payload: {
        orderId: intOrderId,
        lineId: intLine.id,
        kind: 'finished',
        supplierId: SUPPLIER_YUANSHAN_ID,
        supplier: SUPPLIER_YUANSHAN,
        description: INTERNAL_ORDER_LINE_NAME,
        quantity: INTERNAL_DELIVERY_QTY,
        unit: '件',
        price: 120,
        currency: 'CNY',
        due,
        terms: '月结 30 天',
        destination: SUPPLIER_YUANSHAN,
        note: '内部展厅样衣全包成品采购',
        fileIds: [],
      },
    }, '创建内部样衣加工单');
    const intPoId = intPoRes.id;
    await mustRun(page, { type: 'fulfillment.procurement.submit', payload: { id: intPoId } }, '提交内部样衣加工单');

    await switchLocalProfile(page, 'demo-reviewer', '/');
    await mustRun(page, { type: 'fulfillment.procurement.decide', payload: { id: intPoId, decision: 'approved', note: '准予制作内部陈列样衣' } }, '主管批准内部样衣加工单', { signature: sign });

    const isoNow = new Date().toISOString();
    await switchLocalProfile(page, 'demo-sales', '/');
    await mustRun(page, { type: 'fulfillment.procurement.send', payload: { id: intPoId, at: isoNow, evidence: '已邮件发送远山服装', fileIds: [] } }, '登记内部样衣加工单发出');
    await mustRun(page, { type: 'fulfillment.procurement.confirm', payload: { id: intPoId, at: isoNow, confirmedDue: due, evidence: '远山服装邮件回签确认', fileIds: [] } }, '登记远山服装确认内部样衣加工单');

    // 找到该加工单对应生产分支并走通计划/产前样/放行/完工/QC/直接回交
    const wsA2 = await readWorkspaceDetail(page);
    const intJob = wsA2.state.productions.find(p => p.orderId === intOrderId && p.lineId === intLine.id && !p.closed);
    if (!intJob) throw new Error('内部样衣加工单批准后未生成生产分支');
    const sizeSplit20 = [{ size: 'M', quantity: 10 }, { size: 'L', quantity: 10 }];
    await mustRun(page, { type: 'fulfillment.production.plan', payload: { productionId: intJob.id, sizes: sizeSplit20 } }, '设置内部样衣生产尺码');
    const ppSource = { kind: 'orderLine', orderId: intOrderId, lineId: intLine.id, productionId: intJob.id };
    const ppTaskRes = await mustRun(page, {
      type: 'fulfillment.samples.create',
      payload: { name: `${INTERNAL_ORDER_LINE_NAME} 产前样`, category: '成衣', form: '实物', quantity: 1, unit: '件', size: 'M', color: '深灰', location: '样品间 A-3', source: ppSource, role: 'pp', note: '内部样衣产前样', fileIds: [] },
    }, '登记内部样衣产前样');
    const qcReq = await mustRun(page, {
      type: 'fulfillment.qc.request',
      payload: { source: ppSource, domain: 'garment', kind: 'sample', sampleId: ppTaskRes.id, factory: SUPPLIER_YUANSHAN, location: '车间', contact: '李师傅', due: today },
    }, '产前样送检');

    await switchLocalProfile(page, 'demo-qc', '/');
    await mustRun(page, { type: 'fulfillment.qc.claim', payload: { id: qcReq.id, domain: 'garment' } }, '认领产前样 QC 任务');
    await mustRun(page, {
      type: 'fulfillment.qc.report',
      payload: { id: qcReq.id, domain: 'garment', result: 'pass', report: 'QC-INT-PP', opinion: '产前样版型与做工符合要求。', measurements: [{ point: '胸围', standard: 102, actual: 102.2, tolerance: 1 }], sizeChecks: [{ size: 'M', inspected: 1, result: 'pass', evidence: '核对无误' }], fileIds: [], reviewedAt: isoNow },
    }, '提交产前样 QC 报告');

    await switchLocalProfile(page, 'demo-sales', '/');
    await mustRun(page, { type: 'fulfillment.qc.confirm', payload: { id: qcReq.id, result: 'approved', note: '需求方确认产前样合格，准予开产' } }, '需求方确认产前样合格');
    await mustRun(page, { type: 'fulfillment.qc.continue', payload: { id: qcReq.id, note: '业务核对产前样报告后继续开产' } }, '业务继续开产');
    await mustRun(page, { type: 'fulfillment.production.release', payload: { productionId: intJob.id, note: '产前样合格，放行内部样衣生产' } }, '放行内部样衣生产');
    await mustRun(page, { type: 'fulfillment.production.complete', payload: { productionId: intJob.id, quantity: INTERNAL_DELIVERY_QTY, sizeQuantities: sizeSplit20, date: today, evidence: '工厂完工点数 20 件，待大货终检', fileIds: [] } }, '内部样衣完工点数');

    // 大货终检
    const finalQcReq = await mustRun(page, {
      type: 'fulfillment.qc.request',
      payload: { source: ppSource, domain: 'garment', kind: 'production', factory: SUPPLIER_YUANSHAN, location: '车间', contact: '李师傅', due: today },
    }, '发起内部样衣大货终检');
    await switchLocalProfile(page, 'demo-qc', '/');
    await mustRun(page, { type: 'fulfillment.qc.claim', payload: { id: finalQcReq.id, domain: 'garment' } }, '认领内部样衣终检任务');
    await mustRun(page, {
      type: 'fulfillment.qc.report',
      payload: { id: finalQcReq.id, domain: 'garment', result: 'pass', report: 'QC-INT-FINAL', opinion: '20 件全检合格，准予交付内部接收方。', measurements: [{ point: '胸围', standard: 102, actual: 102.1, tolerance: 1 }], sizeChecks: [{ size: 'M', inspected: 10, result: 'pass', evidence: '全检' }, { size: 'L', inspected: 10, result: 'pass', evidence: '全检' }], fileIds: [], reviewedAt: isoNow },
    }, '提交内部样衣终检报告');

    // 工厂直接回交（destination: 'supplier'，让 internalDeliverySources 出现 receipt 来源）
    await switchLocalProfile(page, 'demo-warehouse', '/');
    await mustRun(page, { type: 'fulfillment.procurement.receive', payload: { id: intPoId, quantity: INTERNAL_DELIVERY_QTY, rejected: 0, destination: 'supplier', location: '上海展厅仓库', date: today, evidence: '工厂直接回交 20 件至内部展厅接收处', fileIds: [] } }, '登记内部样衣工厂直接回交');

    // ── 前置 B：跨组转交采购——使用种子现成草稿加工单 CG-G-2612-002（SO-G-2026-015-line-1 · 远山服装 · 800 件），提交并批准（未收货、未发料）──
    await switchLocalProfile(page, 'demo-sales', '/');
    const transferPoId = transferPoDraft.id;
    const transferPoCode = transferPoDraft.code;
    await mustRun(page, { type: 'fulfillment.procurement.submit', payload: { id: transferPoId } }, `提交待转交加工合同 ${transferPoCode}`);

    await switchLocalProfile(page, 'demo-reviewer', '/');
    await mustRun(page, { type: 'fulfillment.procurement.decide', payload: { id: transferPoId, decision: 'approved', note: '批准加工单（待排产发单）' } }, `批准待转交加工合同 ${transferPoCode}`, { signature: sign });

    // ── 前置 C：内部面料短料结案 + 退料报废（留给主管不追偿与财务核对）──
    await switchLocalProfile(page, 'demo-sales', '/');
    const wsC0 = await readWorkspaceDetail(page);
    const existingCoatAlloc = (wsC0.state.internalFabricAllocations || []).find(a => a.orderId === order015.id && a.lineId === lineCoat.id && a.status === 'active');
    await mustRun(page, {
      type: 'order.fabric.allocate',
      payload: { orderId: order015.id, lineId: lineCoat.id, fabricOrderId: fabricOrder.id, fabricLineId: fabricLine.id, metres: '2380', expectedRevision: existingCoatAlloc?.revision || 0 },
    }, '为 SO-G-2026-015 调整燕麦色双面呢分配为 2380 米');
    const coatPoRes = await mustRun(page, {
      type: 'fulfillment.procurement.save',
      payload: {
        orderId: order015.id,
        lineId: lineCoat.id,
        kind: 'processing',
        supplierId: SUPPLIER_JIANGNAN_ID,
        supplier: SUPPLIER_JIANGNAN,
        description: '双面羊毛城市大衣加工',
        quantity: 800,
        unit: '件',
        price: 118,
        currency: 'CNY',
        due: addDays(today, 38),
        terms: '月结 30 天',
        destination: SUPPLIER_JIANGNAN,
        note: '配套内部面料燕麦色双面呢 2380 米加工',
        fileIds: [],
      },
    }, '创建大衣加工单');
    const coatPoId = coatPoRes.id;
    await mustRun(page, { type: 'fulfillment.procurement.submit', payload: { id: coatPoId } }, '提交大衣加工单');

    await switchLocalProfile(page, 'demo-reviewer', '/');
    await mustRun(page, { type: 'fulfillment.procurement.decide', payload: { id: coatPoId, decision: 'approved', note: '核对数量与单价无误，批准大衣加工单' } }, '批准大衣加工单', { signature: sign });

    await switchLocalProfile(page, 'demo-sales', '/');
    await mustRun(page, { type: 'fulfillment.procurement.send', payload: { id: coatPoId, at: isoNow, evidence: '已发送加工单给江南成衣', fileIds: [] } }, '登记发出大衣加工单');
    await mustRun(page, { type: 'fulfillment.procurement.confirm', payload: { id: coatPoId, at: isoNow, confirmedDue: addDays(today, 38), evidence: '江南成衣确认回签', fileIds: [] } }, '登记供应商确认大衣加工单');

    await switchLocalProfile(page, 'demo-warehouse', '/');
    const wsIssue = await readWorkspaceDetail(page);
    const coatJob = wsIssue.state.productions.find(p => p.sourcePurchaseId === coatPoId && !p.closed);
    if (!coatJob) throw new Error('大衣加工单批准后未生成生产分支');
    const issueRes = await mustRun(page, {
      type: 'fulfillment.materials.issue',
      payload: { id: fabricStock.id, targetProductionId: coatJob.id, quantity: 2380, location: '嘉兴面辅料仓 A-03', person: '王建国', note: '按内部面料分配发料 2380 米' },
    }, '仓库发料 2380 米');

    await switchLocalProfile(page, 'demo-sales', '/');
    await mustRun(page, {
      type: 'fulfillment.materials.confirm',
      payload: { kind: 'issue', id: issueRes.id, acceptedQuantity: 2350, rejectedQuantity: 30, expectedReceivingRevision: 0, evidence: '工厂点收 2350 米合格，30 米色差与纬斜拒收' },
    }, '点收 2350 米、拒收 30 米');

    // 仓库按原出库退回 30 米进隔离区
    await switchLocalProfile(page, 'demo-warehouse', '/');
    const retRes = await mustRun(page, {
      type: 'fulfillment.inventory.move',
      payload: { id: fabricStock.id, kind: 'return', quantity: 30, issueId: issueRes.id, location: '嘉兴隔离区 Q-01', person: '王建国', note: '拒收 30 米色差纬斜料退回隔离' },
    }, '按原出库退回 30 米隔离');
    const returnId = retRes.id;

    // 送 QC 复检
    const qReqRes = await mustRun(page, {
      type: 'fulfillment.inventory.quarantine.request',
      payload: { returnId, due: qcDue },
    }, '隔离料送 QC 复检');

    // QC 许言判定不合格
    await switchLocalProfile(page, 'demo-qc', '/');
    await mustRun(page, { type: 'fulfillment.qc.claim', payload: { id: qReqRes.id, domain: 'fabric' } }, '认领隔离料复检任务');
    await mustRun(page, {
      type: 'fulfillment.qc.report',
      payload: { id: qReqRes.id, domain: 'fabric', result: 'reject', report: 'QC-QUAR-001', opinion: '复检 30 米存在严重纬斜与色差，不可用于大货，建议报废。', measurements: [{ point: '纬斜', standard: 1.5, actual: 4.8, tolerance: 0.5 }], sizeChecks: [], fileIds: [], reviewedAt: isoNow },
    }, '提交隔离料不合格复检报告');

    // 仓库登记报废
    await switchLocalProfile(page, 'demo-warehouse', '/');
    await mustRun(page, {
      type: 'fulfillment.inventory.quarantine.dispose',
      payload: { returnId, decision: 'scrap', evidence: '复检不合格，按公司规程于嘉兴仓报废剪毁 30 米' },
    }, '登记隔离料报废 30 米');

    // 面料采购单提交并确认结算（解锁财务核对！）
    await switchLocalProfile(page, 'demo-buyer', '/');
    const wsSettle = await readWorkspaceDetail(page);
    const fabricReceipt = wsSettle.state.fulfillment.receipts.find(r => r.purchaseId === fabricPo.id && !r.reversed);
    const settleRes = await mustRun(page, {
      type: 'payable.settlement.submit',
      payload: { purchaseId: fabricPo.id, receiptIds: [fabricReceipt.id], final: false, note: 'CG-F-2612-001 实收 2380 米正常结算' },
    }, '提交面料采购结算');

    await switchLocalProfile(page, 'demo-finance', '/');
    await mustRun(page, {
      type: 'payable.settlement.confirm',
      payload: { id: settleRes.id, prepaymentApplied: 0, note: '核对入库单无误，确认结算' },
    }, '财务确认面料采购结算', { signature: sign });

    console.log(`[setup OK] intOrder=${intOrderCode} transferPo=${transferPoCode} fabricPo=${FABRIC_PO_CODE} returnId=${returnId}`);

    // ════════════════════════════════════════════════════════════════
    // 1) 阶段一（internal-fabric-order + order-internal-inbox）：
    //    顾言登记内部交付 → 沈禾在「内部接收」点收 18 / 拒收 2 → 顾言登记拒收退回 2 件
    // ════════════════════════════════════════════════════════════════
    await switchLocalProfile(page, 'demo-sales', '/');
    let step = 1;
    await runStep(page, out, frames, step++, '打开订单管理',
      p => navItem(p, '订单履约', '订单管理'),
      l => l.click(),
      { waitAfter: 1000 });

    overflowChecks.orders = await checkOverflowAt1280(page, '订单管理');

    await runStep(page, out, frames, step++, `打开内部用途订单 ${intOrderCode}`,
      p => p.locator('main').getByText(intOrderCode, { exact: false }).first(),
      l => l.click(),
      { waitAfter: 1000 });

    await runStep(page, out, frames, step++, '点击登记内部交付',
      p => p.locator('main').getByRole('button', { name: '登记内部交付', exact: true }),
      l => l.click(),
      { waitAfter: 900 });

    await runStep(page, out, frames, step++, '选择本次接收账号「沈禾」',
      p => p.locator('main').getByLabel('本次接收账号', { exact: true }),
      l => l.selectOption({ label: '沈禾' }),
      { value: '沈禾', waitAfter: 500 });

    await runStep(page, out, frames, step++, '点击下一步填写交付依据',
      p => p.locator('main').getByRole('button', { name: '下一步', exact: true }),
      l => l.click(),
      { waitAfter: 600 });

    await runStep(page, out, frames, step++, '填写交接依据',
      p => p.locator('main').getByLabel('交接依据', { exact: true }),
      l => l.fill('展厅陈列样衣 20 件（M/L 各 10 件），经终检合格，交付面料部沈禾点收'),
      { value: '展厅陈列样衣 20 件（M/L 各 10 件），经终检合格，交付面料部沈禾点收', waitAfter: 500 });

    await runStep(page, out, frames, step++, '点击下一步进入确认提交',
      p => p.locator('main').getByRole('button', { name: '下一步', exact: true }),
      l => l.click(),
      { waitAfter: 600 });

    await runStep(page, out, frames, step++, '点击确认交付',
      p => p.locator('main').getByRole('button', { name: '确认交付', exact: true }),
      l => l.click(),
      { waitAfter: 1200 });

    // 切换指定接收账号「沈禾」
    await switchLocalProfile(page, 'demo-buyer', '/');
    await runStep(page, out, frames, step++, '沈禾打开订单管理',
      p => navItem(p, '订单履约', '订单管理'),
      l => l.click(),
      { waitAfter: 1000 });

    await runStep(page, out, frames, step++, '点击顶部「内部接收」入口',
      p => p.locator('main').getByRole('button', { name: /内部接收/ }).first(),
      l => l.click(),
      { waitAfter: 900 });

    await runStep(page, out, frames, step++, `点选待接收记录 ${intOrderCode}`,
      p => p.locator('main').getByText(intOrderCode, { exact: false }).first(),
      l => l.click(),
      { waitAfter: 800 });

    await runStep(page, out, frames, step++, '点击登记点收',
      p => visibleDialog(p).getByRole('button', { name: '登记点收', exact: true }),
      l => l.click(),
      { waitAfter: 700 });

    await runStep(page, out, frames, step++, '填写实际接收数量 18',
      p => visibleDialog(p).getByLabel('接收数量', { exact: true }),
      l => l.fill(INTERNAL_ACCEPT_QTY),
      { value: INTERNAL_ACCEPT_QTY, waitAfter: 400 });

    await runStep(page, out, frames, step++, '填写拒收数量 2',
      p => visibleDialog(p).getByLabel('拒收数量', { exact: true }),
      l => l.fill(INTERNAL_REJECT_QTY),
      { value: INTERNAL_REJECT_QTY, waitAfter: 400 });

    await runStep(page, out, frames, step++, '填写点收依据',
      p => visibleDialog(p).getByLabel('点收依据', { exact: true }),
      l => l.fill('实物点数 18 件完好收下，2 件 L 码袖口轻微线头拒收退回'),
      { value: '实物点数 18 件完好收下，2 件 L 码袖口轻微线头拒收退回', waitAfter: 400 });

    await runStep(page, out, frames, step++, '点击保存点收',
      p => visibleDialog(p).getByRole('button', { name: '保存点收', exact: true }),
      l => l.click(),
      { waitAfter: 1100 });

    // 切回顾言登记拒收退回
    await switchLocalProfile(page, 'demo-sales', '/');
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    await navItem(page, '订单履约', '订单管理').then(l => l.click());
    await page.waitForTimeout(900);
    await page.locator('main').getByText(intOrderCode, { exact: false }).first().click();
    await page.waitForTimeout(900);

    await runStep(page, out, frames, step++, '顾言点开有拒收的内部交付记录',
      p => p.locator('[data-internal-delivery-panel]').getByText(intOrderCode, { exact: false }).first(),
      l => l.click(),
      { waitAfter: 800 });

    await runStep(page, out, frames, step++, '点击登记拒收退回',
      p => visibleDialog(p).getByRole('button', { name: '登记拒收退回', exact: true }),
      l => l.click(),
      { waitAfter: 700 });

    await runStep(page, out, frames, step++, '填写拒收退回依据',
      p => visibleDialog(p).getByLabel('实际退回依据', { exact: true }),
      l => l.fill('2 件拒收样衣已于本日退回远山服装返修处理'),
      { value: '2 件拒收样衣已于本日退回远山服装返修处理', waitAfter: 400 });

    await runStep(page, out, frames, step++, '保存拒收退回记录',
      p => visibleDialog(p).getByRole('button', { name: '保存退回', exact: true }),
      l => l.click(),
      { waitAfter: 1000 });

    // 关闭「登记拒收退回」弹窗与外层「内部交付」抽屉，保留停留在 SO-G-26-001 详情页展示退回结果
    for (let i = 0; i < 4; i++) {
      const dlg = page.locator('[role="dialog"]').last();
      if (!(await dlg.isVisible().catch(() => false))) break;
      const closeBtn = dlg.locator('button[aria-label="关闭"], .mist-drawer-close').first();
      if (await closeBtn.isVisible().catch(() => false)) {
        await closeBtn.click();
        await page.waitForTimeout(350);
      } else {
        await page.keyboard.press('Escape').catch(() => {});
        await page.waitForTimeout(350);
      }
    }
    await page.locator('[role="dialog"]').first().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    const panel = page.locator('[data-internal-delivery-panel]').first();
    await panel.waitFor({ state: 'visible', timeout: 10000 });
    await panel.scrollIntoViewIfNeeded();
    await panel.getByText('部分接收', { exact: false }).first().waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(350);

    // ════════════════════════════════════════════════════════════════
    // 2) 阶段二（sourcing-transfer）：采购管理将已批准未收货加工合同整单转交
    // ════════════════════════════════════════════════════════════════
    await runStep(page, out, frames, step++, '打开采购管理',
      p => navItem(p, '订单履约', '采购管理'),
      l => l.click(),
      { waitAfter: 1000 });

    overflowChecks.procurement = await checkOverflowAt1280(page, '采购管理');

    await runStep(page, out, frames, step++, '切换到「委外加工单」视图',
      p => p.locator('main button, main [role="tab"]').filter({ hasText: '委外加工单' }).first(),
      l => l.click(),
      { waitAfter: 900 });

    await runStep(page, out, frames, step++, `点选待转交加工合同 ${transferPoCode}`,
      p => p.locator('main').getByText(transferPoCode, { exact: false }).first(),
      l => l.click(),
      { waitAfter: 800 });

    await runStep(page, out, frames, step++, '打开委外加工单详情',
      p => p.locator('main').getByRole('button', { name: '打开委外加工单', exact: true }).first(),
      l => l.click(),
      { waitAfter: 900 });

    await runStep(page, out, frames, step++, '点击「转给其他供应商」',
      p => p.locator('main').getByRole('button', { name: '转给其他供应商', exact: true }),
      l => l.click(),
      { waitAfter: 800 });

    await runStep(page, out, frames, step++, '选择新供应商「江南成衣」',
      p => visibleDialog(p).getByLabel('新供应商', { exact: true }),
      l => l.selectOption({ value: SUPPLIER_JIANGNAN_ID }),
      { value: SUPPLIER_JIANGNAN, waitAfter: 500 });

    // 注意：如果 ProcurementPage 对 transferSpec 使用单页弹窗直接填完
    await runStep(page, out, frames, step++, '填写新单价 86',
      p => visibleDialog(p).getByLabel(/新单价/),
      l => l.fill(TRANSFER_NEW_PRICE),
      { value: TRANSFER_NEW_PRICE, waitAfter: 400 });

    await runStep(page, out, frames, step++, '填写新交期',
      p => visibleDialog(p).getByLabel('新供应商交期', { exact: true }),
      l => l.fill(transferDue),
      { value: transferDue, waitAfter: 400 });

    await runStep(page, out, frames, step++, '填写转移原因与原供应商确认依据',
      p => visibleDialog(p).getByLabel('转移原因与原供应商确认依据', { exact: true }),
      l => l.fill(TRANSFER_REASON),
      { value: TRANSFER_REASON, waitAfter: 400 });

    await runStep(page, out, frames, step++, '点击确认转移',
      p => visibleDialog(p).getByRole('button', { name: '确认转移', exact: true }),
      l => l.click(),
      { waitAfter: 1200 });

    const wsAfterTransfer = await readWorkspaceDetail(page);
    const oldPoAfter = wsAfterTransfer.state.fulfillment.purchases.find(p => p.id === transferPoId);
    const newPoAfter = wsAfterTransfer.state.fulfillment.purchases.find(p => p.transferredFrom?.purchaseId === transferPoId);
    if (oldPoAfter?.state !== 'cancelled' || !newPoAfter || newPoAfter.state !== 'draft') {
      throw new Error(`合同转移结果异常：old=${oldPoAfter?.state} new=${newPoAfter?.state}`);
    }
    if (newPoAfter.destination !== SUPPLIER_JIANGNAN) {
      throw new Error(`加工合同转移后交付地点应更新为江南成衣，实际：${newPoAfter.destination}`);
    }
    console.log(`[transfer OK] ${transferPoCode} (cancelled) -> ${newPoAfter.code} (draft, dest=${newPoAfter.destination})`);

    // ════════════════════════════════════════════════════════════════
    // 3) 阶段三（fabric-shortclose + scrap-norecovery）：
    //    顾言短料结案 30 米 → 周敏确认不追偿 → 林舒财务核对无补偿
    // ════════════════════════════════════════════════════════════════
    await runStep(page, out, frames, step++, '返回订单管理办理短料结案',
      p => navItem(p, '订单履约', '订单管理'),
      l => l.click(),
      { waitAfter: 1000 });

    await runStep(page, out, frames, step++, `打开成衣订单 ${GARMENT_ORDER_CODE}`,
      p => p.locator('main').getByText(GARMENT_ORDER_CODE, { exact: false }).first(),
      l => l.click(),
      { waitAfter: 1000 });

    await runStep(page, out, frames, step++, `点开大衣条目 ${GARMENT_STYLE_COAT}`,
      p => p.locator('main').getByText(GARMENT_NAME_COAT, { exact: false }).first(),
      l => l.click(),
      { waitAfter: 900 });

    await runStep(page, out, frames, step++, '点击「确认短料不补发」',
      p => visibleDialog(p).getByRole('button', { name: '确认短料不补发', exact: true }),
      l => l.click(),
      { waitAfter: 700 });

    await runStep(page, out, frames, step++, '填写不补发依据',
      p => visibleDialog(p).getByLabel('不补发依据', { exact: true }),
      l => l.fill(SHORT_CLOSE_REASON),
      { value: SHORT_CLOSE_REASON, waitAfter: 400 });

    await runStep(page, out, frames, step++, '点击确认结案',
      p => visibleDialog(p).getByRole('button', { name: '确认结案', exact: true }),
      l => l.click(),
      { waitAfter: 1100 });

    // 切换主管「周敏」在库存与仓储登记不追偿决定
    await switchLocalProfile(page, 'demo-reviewer', '/');
    await runStep(page, out, frames, step++, '主管打开库存与仓储',
      p => navItem(p, '订单履约', '库存与仓储'),
      l => l.click(),
      { waitAfter: 1000 });

    overflowChecks.inventory = await checkOverflowAt1280(page, '库存与仓储');

    await runStep(page, out, frames, step++, '切换到「面料业务」板块',
      p => p.locator('main button, main [role="tab"]').filter({ hasText: '面料业务' }).first(),
      l => l.click(),
      { waitAfter: 800 });

    await runStep(page, out, frames, step++, `点选面料批次 ${FABRIC_PO_CODE}`,
      p => p.locator('main').getByText(FABRIC_PO_CODE, { exact: false }).first(),
      l => l.click(),
      { waitAfter: 900 });

    // 展开退料复检区域（如折叠）
    const qBtn = page.locator('main').getByRole('button', { name: '追偿决定', exact: true });
    if (!(await qBtn.isVisible().catch(() => false))) {
      const disclosure = page.locator('main').getByText(/退料复检/, { exact: false }).first();
      if (await disclosure.isVisible().catch(() => false)) {
        await disclosure.click();
        await page.waitForTimeout(500);
      }
    }

    await runStep(page, out, frames, step++, '点击「追偿决定」',
      p => p.locator('main').getByRole('button', { name: '追偿决定', exact: true }).first(),
      l => l.click(),
      { waitAfter: 700 });

    await runStep(page, out, frames, step++, '选择「不追偿」',
      p => visibleDialog(p).getByLabel('决定', { exact: true }),
      l => l.selectOption({ value: 'noRecovery' }),
      { value: '不追偿', waitAfter: 500 });

    await runStep(page, out, frames, step++, '填写不追偿决定依据',
      p => visibleDialog(p).getByLabel('决定依据', { exact: true }),
      l => l.fill(NO_RECOVERY_EVIDENCE),
      { value: NO_RECOVERY_EVIDENCE, waitAfter: 400 });

    await runStep(page, out, frames, step++, '点击确认决定',
      p => visibleDialog(p).getByRole('button', { name: '确认决定', exact: true }),
      l => l.click(),
      { waitAfter: 1100 });

    // 切换财务「林舒」完成无补偿核对
    await switchLocalProfile(page, 'demo-finance', '/');
    await runStep(page, out, frames, step++, '财务打开财务管理',
      p => navItem(p, '财务与成本', '财务管理'),
      l => l.click(),
      { waitAfter: 1000 });

    await runStep(page, out, frames, step++, '切换到「应付待办」',
      p => p.locator('main button, main [role="tab"]').filter({ hasText: '应付待办' }).first(),
      l => l.click(),
      { waitAfter: 1000 });

    overflowChecks.financePayables = await checkOverflowAt1280(page, '财务管理-应付待办');

    await runStep(page, out, frames, step++, '在「退料财务核对」点击核对',
      p => p.locator('main').getByRole('button', { name: '核对', exact: true }).first(),
      l => l.click(),
      { waitAfter: 800 });

    await runStep(page, out, frames, step++, '填写财务核对依据',
      p => visibleDialog(p).getByLabel('核对依据', { exact: true }),
      l => l.fill(FINANCE_REVIEW_EVIDENCE),
      { value: FINANCE_REVIEW_EVIDENCE, waitAfter: 400 });

    await runStep(page, out, frames, step++, '点击确认完成无补偿核对',
      p => visibleDialog(p).getByRole('button', { name: '确认', exact: true }),
      l => l.click(),
      { waitAfter: 1200 });

    // 验证终局状态并截取 result.webp
    await page.locator('main').getByText('已核对 · 无补偿', { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });
    await scrollAllTop(page);
    await page.mouse.move(0, 0);
    await waitToastGone(page);
    await page.waitForTimeout(400);
    await shot(page, path.join(out, 'result'));

    // ════════════════════════════════════════════════════════════════
    // 4) 终局反向 RBAC 403 / 职责隔离校验
    // ════════════════════════════════════════════════════════════════
    const wsEnd = await readWorkspaceDetail(page);
    const createdDelivery = wsEnd.state.internalDeliveries.find(r => r.orderId === intOrderId);
    const alloc = wsEnd.state.internalFabricAllocations.find(a => a.orderId === order015.id && a.lineId === lineCoat.id && a.status === 'active');

    // 财务无订单办理 / 采购办理 / 追偿审批权限
    assertions.finance_internalSend403 = assertRejected(
      await postCommandRaw(page, wsEnd.id, wsEnd.revision, {
        type: 'order.internal.send',
        payload: { orderId: intOrderId, productionId: intJob.id, source: { kind: 'receipt', id: 'x' }, quantity: 1, receiverId: 'demo-buyer', location: 'x', date: today, evidence: 'x', expectedRevision: 0 },
      }),
      'FORBIDDEN',
      '财务无内部交付发起权限（403）',
    );
    assertions.finance_transfer403 = assertRejected(
      await postCommandRaw(page, wsEnd.id, wsEnd.revision, {
        type: 'sourcing.purchase.transfer',
        payload: { purchaseId: newPoAfter.id, supplierId: SUPPLIER_YUANSHAN_ID, price: 85, currency: 'CNY', due: transferDue, terms: '月结 30 天', reason: '越权测试' },
      }),
      'FORBIDDEN',
      '财务无采购转交权限（403）',
    );

    // 顾言无追偿审批 / 财务核对权限 / 非指定接收账号点收
    await switchLocalProfile(page, 'demo-sales', '/');
    const wsS = await readWorkspaceDetail(page);
    assertions.sales_receiveOther403 = assertRejected(
      await postCommandRaw(page, wsS.id, wsS.revision, {
        type: 'order.internal.receive',
        payload: { id: createdDelivery.id, accepted: 1, rejected: 0, expectedRevision: 2, evidence: '越权点收' },
      }),
      'FORBIDDEN',
      '非指定接收账号顾言不能代点收（403）',
    );
    assertions.sales_noRecovery403 = assertRejected(
      await postCommandRaw(page, wsS.id, wsS.revision, {
        type: 'fulfillment.inventory.quarantine.noRecovery',
        payload: { returnId, evidence: '越权不追偿' },
      }),
      'FORBIDDEN',
      '业务员顾言无不追偿决定权限（403）',
    );
    assertions.sales_disposalReview403 = assertRejected(
      await postCommandRaw(page, wsS.id, wsS.revision, {
        type: 'payable.disposal.review',
        payload: { returnId, evidence: '越权财务核对' },
      }),
      'FORBIDDEN',
      '业务员顾言无财务核对权限（403）',
    );

    // 沈禾非成衣负责人不能短结顾言的订单
    await switchLocalProfile(page, 'demo-buyer', '/');
    const wsBy = await readWorkspaceDetail(page);
    assertions.buyer_shortClose403 = assertRejected(
      await postCommandRaw(page, wsBy.id, wsBy.revision, {
        type: 'order.fabric.shortClose',
        payload: { id: alloc.id, expectedRevision: alloc.revision, reason: '非负责人越权短结' },
      }),
      'FORBIDDEN',
      '非当前成衣负责人沈禾不能短料结案（403）',
    );

    // QC 无采购转交权限
    await switchLocalProfile(page, 'demo-qc', '/');
    const wsQ = await readWorkspaceDetail(page);
    assertions.qc_transfer403 = assertRejected(
      await postCommandRaw(page, wsQ.id, wsQ.revision, {
        type: 'sourcing.purchase.transfer',
        payload: { purchaseId: newPoAfter.id, supplierId: SUPPLIER_YUANSHAN_ID, price: 85, currency: 'CNY', due: transferDue, terms: '月结 30 天', reason: '越权测试' },
      }),
      'FORBIDDEN',
      'QC 无采购转交权限（403）',
    );

    // 主管无财务核对权限
    await switchLocalProfile(page, 'demo-reviewer', '/');
    const wsR = await readWorkspaceDetail(page);
    assertions.reviewer_disposalReview403 = assertRejected(
      await postCommandRaw(page, wsR.id, wsR.revision, {
        type: 'payable.disposal.review',
        payload: { returnId, evidence: '主管越权财务核对' },
      }),
      'FORBIDDEN',
      '主管周敏无财务核对权限（403）',
    );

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
            internalOrderCode: intOrderCode,
            transferredFrom: transferPoCode,
            transferredTo: newPoAfter.code,
            fabricPoCode: FABRIC_PO_CODE,
            overflowChecks,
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
