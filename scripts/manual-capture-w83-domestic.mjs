#!/usr/bin/env node
/**
 * Wave 83 实景互动动画课独立采集脚本：
 * domestic-trade-order-shipment — 【业务员/后勤】纯内销建单与国内发货签收轻路径
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（默认 http://127.0.0.1:3041）
 * - 严格按真实岗位账号操作：业务员（demo-sales · 顾言）/ 后勤单证（demo-warehouse · 陈晓）
 * - 静默合法 API 仅用于前置审批与单据准备（业务提审、主管签字审批、收货条款、面料到仓质检放行、分包出库）
 * - 严禁真实客户/工厂/个人名，全部使用本机演示数据（博远纺织贸易、华盛毛纺、顾言、周敏、陈晓）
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

const RAW_BASE = process.env.MANUAL_CAPTURE_BASE || 'http://127.0.0.1:3041';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(RAW_BASE)) {
  throw new Error('MANUAL_CAPTURE_BASE 只允许 http://127.0.0.1:<port>');
}
const BASE = RAW_BASE;
const LESSON_DIR = 'domestic-trade-order-shipment';
const VIEWPORT = { width: 1440, height: 900 };
const APP_SOURCES = [
  'dev-ui-preview/mist-atelier/app',
  'components',
  'styles',
  'services',
  'server/src',
  'types.ts',
];

/** 合法手写签字 SVG（与 components/mist/SignaturePad.tsx 输出一致，仅用于静默前置主管审批准备）。 */
const DEMO_SIGNATURE = {
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="52.0 40.0 120.5 64.0" width="120.5" height="64.0" fill="none" stroke="#0E1A21" stroke-linecap="round" stroke-linejoin="round"><path d="M60.0 90.0Q72.4 60.2 88.1 75.3" stroke-width="2.70"/><path d="M88.1 75.3Q104.0 90.5 120.6 66.0" stroke-width="1.94"/><circle cx="160.5" cy="56.0" r="1.35" fill="#0E1A21"/></svg>',
};

function softwareCommit() {
  const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  const dirty = git(['status', '--porcelain', '--', ...APP_SOURCES]);
  if (dirty) {
    throw new Error('应用源码存在未提交改动，拒绝登记不准确的版本号：\n' + dirty);
  }
  return git(['rev-parse', 'HEAD']);
}

const COMMIT = softwareCommit();

function shanghaiDay(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(d);
}

function shanghaiDateTimeLocal(offsetMinutes = 0) {
  const d = new Date(Date.now() + offsetMinutes * 60000);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .formatToParts(d)
      .filter(p => p.type !== 'literal')
      .map(p => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 });
  await page.waitForTimeout(800);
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
  // Ensure session cookie exists first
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

async function apiCommand(page, profileId, command, options = {}) {
  await switchLocalProfile(page, profileId);
  return page.evaluate(
    async ({ cmd, sig }) => {
      const list = await (await fetch('/api/mist/workspaces')).json();
      const ws = list.workspaces?.[0];
      if (!ws) throw new Error('未找到本地演示工作区');
      const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
      const env = detail.workspace || detail;
      const reqId = crypto.randomUUID();
      const r = await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id) + '/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: reqId,
          expectedRevision: env.revision,
          command: cmd,
          ...(sig ? { signature: sig } : {}),
        }),
      });
      const body = await r.json().catch(() => null);
      if (!r.ok) {
        throw new Error(`命令 ${cmd.type} 失败 (${r.status}): ${JSON.stringify(body)}`);
      }
      return body;
    },
    { cmd: command, sig: options.signature || null },
  );
}

async function readWorkspaceState(page, profileId = 'demo-admin') {
  await switchLocalProfile(page, profileId);
  return page.evaluate(async () => {
    const list = await (await fetch('/api/mist/workspaces')).json();
    const ws = list.workspaces?.[0];
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return (detail.workspace || detail).state;
  });
}

async function navTo(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(250);
  }
  const link = page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true });
  await link.click();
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

async function uploadDemoPdf(page, profileId, filename, titleText) {
  await switchLocalProfile(page, profileId);
  return page.evaluate(
    async ({ name, text }) => {
      const list = await (await fetch('/api/mist/workspaces')).json();
      const ws = list.workspaces?.[0];
      const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
      const env = detail.workspace || detail;
      const safeAscii = text.replace(/[^\x20-\x7e]/g, ' ');
      const pdf = `%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>endobj\n4 0 obj<< /Length ${safeAscii.length + 46} >>stream\nBT /F1 14 Tf 50 760 Td (${safeAscii}) Tj ET\nendstream endobj\n5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj\nxref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000241 00000 n \n0000000360 00000 n \ntrailer<< /Size 6 /Root 1 0 R >>\nstartxref\n430\n%%EOF\n`;
      const form = new FormData();
      form.append('file', new Blob([pdf], { type: 'application/pdf' }), name);
      form.append('requestId', crypto.randomUUID());
      form.append('expectedRevision', String(env.revision));
      const r = await fetch(`/api/mist/workspaces/${encodeURIComponent(ws.id)}/files`, {
        method: 'POST',
        body: form,
      });
      const body = await r.json().catch(() => null);
      if (!r.ok) throw new Error(`上传示例附件失败 (${r.status}): ${JSON.stringify(body)}`);
      return body.file?.id || body.receipt?.result?.id || body.id;
    },
    { name: filename, text: titleText },
  );
}

async function prepareOrderForShipment(page, orderCode) {
  const today = shanghaiDay(0);
  const dueDate = shanghaiDay(25);
  let state = await readWorkspaceState(page, 'demo-admin');
  const order = state.orders.find(o => o.code === orderCode);
  if (!order) throw new Error(`未找到刚创建的纯内销订单 ${orderCode}`);
  const line = state.orderLines.find(l => l.orderId === order.id);
  if (!line) throw new Error(`未找到订单 ${orderCode} 条目`);
  const huasheng = state.market.suppliers.find(s => s.name === '华盛毛纺');
  const jiaxing = (state.fulfillment.warehouses || []).find(w => /嘉兴/.test(w.name));
  if (!huasheng) throw new Error('演示环境缺少供应商华盛毛纺');

  console.log(`  [prep] 准备内销订单 ${orderCode} (${order.id}) 附件、审批、条款与成品面料到仓...`);

  // 0. 上传模拟内销合同 PDF 附件并写入订单合同资料
  const poFileId = await uploadDemoPdf(
    page,
    'demo-sales',
    'BY-DOM-2609 国内销售合同.pdf',
    'DEMO DOMESTIC CONTRACT BY-DOM-2609 Boyuan Textile 500 M CNY 100.00',
  );
  const baseContract = order.governance?.contract || {};
  await apiCommand(page, 'demo-sales', {
    type: 'order.governance.saveDraft',
    payload: {
      orderId: order.id,
      input: {
        ...baseContract,
        confirmationFileIds: [...new Set([...(baseContract.confirmationFileIds || []), poFileId])],
      },
    },
  });

  // 1. 业务提交主单审批
  const subRes = await apiCommand(page, 'demo-sales', {
    type: 'order.governance.submit',
    payload: { orderId: order.id },
  });
  let approvalId = subRes?.receipt?.result?.id || '';
  if (!approvalId) {
    state = await readWorkspaceState(page, 'demo-reviewer');
    const pendingOrder = state.orders.find(o => o.id === order.id);
    approvalId = pendingOrder?.governance?.pending?.id || pendingOrder?.governance?.requests?.at(-1)?.id || '';
  }

  // 2. 主管手写签字审批
  await apiCommand(
    page,
    'demo-reviewer',
    {
      type: 'order.governance.decide',
      payload: {
        ...(approvalId ? { id: approvalId } : { orderId: order.id }),
        decision: 'approved',
        note: '国内贸易合同条款与含税人民币单价核对无误，批准生效并按内销轻路径安排履约。',
      },
    },
    { signature: DEMO_SIGNATURE },
  );

  // 3. 核对国内收货条款
  await apiCommand(page, 'demo-sales', {
    type: 'fulfillment.shipments.sourceTerms',
    payload: {
      orderId: order.id,
      consignee: '博远纺织贸易（绍兴柯桥东区收货仓）',
      partialAllowed: true,
      mode: 'domestic',
      confirmedAt: today,
      evidence: '国内销售合同 BY-DOM-2609 第 5 条（送货至绍兴柯桥仓）',
    },
  });

  // 4. 采购 500 米成品面料到嘉兴仓，解锁 directFabricFinishedCapacity
  const poRes = await apiCommand(page, 'demo-sales', {
    type: 'fulfillment.procurement.save',
    payload: {
      orderId: order.id,
      lineId: line.id,
      kind: 'material',
      materialKind: 'fabric',
      supplierId: huasheng.id,
      supplier: '',
      description: '精纺斜纹羊毛西装料 500 米（内销备货）',
      quantity: 500,
      unit: '米',
      price: 55,
      currency: 'CNY',
      due: dueDate,
      terms: '月结 30 天',
      destination: jiaxing ? jiaxing.name : '嘉兴面辅料仓',
      note: '纯内销订单成品面料采购',
      fileIds: [],
    },
  });
  const poId = poRes?.receipt?.result?.id || poRes?.result?.id;
  if (!poId) throw new Error(`采购草稿创建未返回 id：${JSON.stringify(poRes)}`);

  await apiCommand(page, 'demo-sales', {
    type: 'fulfillment.procurement.submit',
    payload: { id: poId },
  });
  await apiCommand(
    page,
    'demo-reviewer',
    {
      type: 'fulfillment.procurement.decide',
      payload: {
        id: poId,
        decision: 'approved',
        note: '单价与交期核对无误，批准采购备货。',
      },
    },
    { signature: DEMO_SIGNATURE },
  );
  const nowIso = new Date().toISOString();
  await apiCommand(page, 'demo-sales', {
    type: 'fulfillment.procurement.send',
    payload: {
      id: poId,
      at: nowIso,
      evidence: '已发华盛毛纺确认接单排期',
      fileIds: [],
    },
  });
  await apiCommand(page, 'demo-sales', {
    type: 'fulfillment.procurement.confirm',
    payload: {
      id: poId,
      at: nowIso,
      evidence: '华盛毛纺确认排期并回签',
      confirmedDue: dueDate,
      fileIds: [],
    },
  });
  await apiCommand(page, 'demo-warehouse', {
    type: 'fulfillment.procurement.receive',
    payload: {
      id: poId,
      quantity: 500,
      rejected: 0,
      destination: 'warehouse',
      ...(jiaxing ? { warehouseId: jiaxing.id } : {}),
      location: '嘉兴面辅料仓 B-08',
      date: today,
      evidence: '成品面料 500 米到仓点收无误',
      fileIds: [],
    },
  });

  // 5. 如自动生成来料检验任务，由 QC 报告合格并由仓库放行
  state = await readWorkspaceState(page, 'demo-admin');
  const incomingTasks = (state.fulfillment.qcTasks || []).filter(
    t => t.kind === 'incoming' && t.source?.kind === 'orderLine' && t.source?.lineId === line.id && !t.incoming?.releasedAt,
  );
  for (const task of incomingTasks) {
    console.log(`  [prep] 处理来料检验任务 ${task.code || task.id}`);
    try {
      await apiCommand(page, 'demo-qc', {
        type: 'fulfillment.qc.claim',
        payload: { id: task.id, domain: 'fabric' },
      });
    } catch {
      /* may already be claimed */
    }
    await apiCommand(page, 'demo-qc', {
      type: 'fulfillment.qc.report',
      payload: {
        id: task.id,
        domain: 'fabric',
        result: 'pass',
        report: 'QC-DOM-2609',
        opinion: '四分制抽检合格，色差与克重符合内销标准。',
        fileIds: [],
        reviewedAt: nowIso,
      },
    });
    await apiCommand(page, 'demo-warehouse', {
      type: 'fulfillment.qc.release',
      payload: {
        id: task.id,
        decision: 'release',
        evidence: '质检合格，放行入仓待发',
      },
    });
  }

  return { orderId: order.id, lineId: line.id, orderCode };
}

async function prepareAcceptedShipmentPacking(page, shipmentId, lineId) {
  const state = await readWorkspaceState(page, 'demo-admin');
  const stock = (state.fulfillment.stock || []).find(s => s.lineId === lineId && s.quantity > 0);
  console.log(`  [prep] 分配内销发运分包装箱 (${shipmentId}), stock=${stock?.id || 'none'}`);

  await apiCommand(page, 'demo-warehouse', {
    type: 'fulfillment.shipments.pack',
    payload: {
      id: shipmentId,
      lines: [
        { lineId, carton: '1-5', quantity: 250, netWeight: 105, grossWeight: 112, volume: 0.65, note: '精纺西装料 5 匹' },
        { lineId, carton: '6-10', quantity: 250, netWeight: 105, grossWeight: 112, volume: 0.65, note: '精纺西装料 5 匹' },
      ],
    },
  });

  if (stock) {
    try {
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.shipments.warehouseIssue',
        payload: {
          id: shipmentId,
          stockId: stock.id,
          quantity: 500,
          at: new Date().toISOString(),
          evidence: '嘉兴面辅料仓 B-08 整批备货出库',
        },
      });
    } catch (e) {
      console.log(`  [prep] warehouseIssue skipped: ${e.message}`);
    }
  }
}

async function openShipmentDetail(page, profileId, shipmentId, shipmentCode) {
  await switchLocalProfile(page, profileId);
  await page.goto(`${BASE}/?view=shipments&id=${encodeURIComponent(shipmentId)}`, { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
  // 若右侧预览摘要已直接展示目标单号，点「打开出运详情」即可进入完整详情页；否则先切至「面料业务」选中该行再点开
  let openBtn = page.locator('main').getByRole('button', { name: '打开出运详情', exact: true }).first();
  if (!(await openBtn.count())) {
    const fabricTab = page.locator('main').getByText('面料业务', { exact: false }).first();
    if (await fabricTab.count()) {
      await fabricTab.click();
      await page.waitForTimeout(450);
    }
    const row = page.locator('main').getByText(shipmentCode, { exact: false }).first();
    if (await row.count()) {
      await row.click();
      await page.waitForTimeout(450);
    }
    openBtn = page.locator('main').getByRole('button', { name: '打开出运详情', exact: true }).first();
  }
  await openBtn.waitFor({ state: 'visible', timeout: 15000 });
  await openBtn.click();
  await waitAppReady(page);
  await page.locator('[role="dialog"], main').getByText(shipmentCode, { exact: false }).first().waitFor({ state: 'visible', timeout: 15000 });
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const today = shanghaiDay(0);
  const dueDate = shanghaiDay(25);
  const plannedShip = shanghaiDay(7);
  const PO_NO = 'BY-DOM-2609';
  const LOGISTICS_NO = 'SF1688990026';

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
  let createdOrderCode = '';
  let createdOrderId = '';
  let createdLineId = '';
  let createdShipmentId = '';
  let createdShipmentCode = '';

  async function record(label, targetLocator, actFn, { value, settleMs = 450, afterMs = 900 } = {}) {
    await waitForHitTarget(targetLocator);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(settleMs);
    const box = await targetLocator.boundingBox();
    const rect = clampTarget(box, label);
    const image = String(frames.length + 1).padStart(2, '0');
    await shot(page, path.join(out, image));
    frames.push({
      image: image + '.webp',
      target: rect,
      ...(value !== undefined ? { value } : {}),
    });
    console.log(`  [${image}] ${label} → (${rect.x},${rect.y},${rect.width}×${rect.height})`);
    if (actFn) await actFn(targetLocator);
    await page.waitForTimeout(afterMs);
  }

  try {
    // ── 第一段：demo-sales（顾言）纯内销建单 ──
    await switchLocalProfile(page, 'demo-sales');
    await page.goto(`${BASE}/?view=orders/new`, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    await page.locator('[data-ai-guide="order-create.trade-scope"]').first().waitFor({ state: 'visible', timeout: 20000 });

    // 预选「面料订单」与季节 S27，确保币种默认初始不是国内锁态，切到国内贸易后立见自动锁定 CNY
    const orderTypeSel = page.locator('main .mist-field').filter({ hasText: '订单类型' }).locator('select').first();
    await orderTypeSel.selectOption('fabric');
    await page.waitForTimeout(250);
    const seasonBtn = page.locator('main').getByRole('button', { name: 'S27', exact: true }).first();
    await seasonBtn.click();
    await page.waitForTimeout(250);

    // 01: 贸易类型 -> 国内贸易（内销）
    await record(
      '选择贸易类型：国内贸易（内销）',
      page.locator('[data-ai-guide="order-create.trade-scope"]').first(),
      async el => {
        await el.selectOption('domestic');
      },
      { value: '国内贸易（内销）', afterMs: 500 },
    );

    // 02: 选择国内客户 博远纺织贸易
    const custSel = page.locator('[data-ai-guide="order-create.customer"]').first();
    const boyuanValue = await custSel.evaluate(sel => {
      const opt = [...sel.options].find(o => o.text.includes('博远纺织贸易'));
      return opt ? opt.value : '';
    });
    if (!boyuanValue) throw new Error('下拉框中未找到模拟国内客户「博远纺织贸易」');
    await record(
      '选择国内客户：博远纺织贸易',
      custSel,
      async el => {
        await el.selectOption(boyuanValue);
      },
      { value: '博远纺织贸易', afterMs: 400 },
    );

    // 03: 填写 PO / 合同号（此时画面清晰可见「纯内销固定人民币」与已锁定的 CNY）
    await record(
      '填写 PO / 合同号',
      page.locator('main .mist-field').filter({ hasText: 'PO / 合同号' }).locator('input').first(),
      async el => {
        await el.fill(PO_NO);
      },
      { value: PO_NO, afterMs: 400 },
    );

    // 进入产品条目步骤
    await page.locator('[data-ai-guide="order-create.next"]').first().click();
    await page.waitForTimeout(500);

    // 填写产品条目中文信息（纯内销不显示英文品名字段）
    await page.locator('main .mist-field').filter({ hasText: /^品名/ }).locator('input').first().fill('精纺斜纹羊毛西装料');
    await page.locator('main .mist-field').filter({ hasText: /款号/ }).locator('input').first().fill('BY-W2609');
    const qtyInput = page.locator('main .mist-field').filter({ hasText: /^数量/ }).locator('input').first();
    await qtyInput.fill('500');
    const priceInput = page.locator('main .mist-field').filter({ hasText: /^单价/ }).locator('input').first();
    await priceInput.fill('100');
    await page.waitForTimeout(300);

    // 验证无英文品名输入框
    const enCount = await page.locator('main').getByLabel('英文品名').count();
    if (enCount !== 0) throw new Error(`纯内销不应渲染英文品名字段，实际发现 ${enCount} 个`);

    // 04: 条目页点击下一步（展示无英文品名）
    await record(
      '核对内销条目（无英文品名）并进入下一步',
      page.locator('[data-ai-guide="order-create.next"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 600 },
    );

    // 填写交期与负责人，进入金额核对与确认页
    await page.locator('main .mist-field').filter({ hasText: /^交期/ }).locator('input').first().fill(dueDate);
    const ownerSel = page.locator('main .mist-field').filter({ hasText: /^负责人/ }).locator('select').first();
    const salesOwnerVal = await ownerSel.evaluate(sel => {
      const opt = [...sel.options].find(o => o.text.includes('顾言'));
      return opt ? opt.value : '';
    });
    if (salesOwnerVal) await ownerSel.selectOption(salesOwnerVal);
    const depositInput = page.locator('main .mist-field').filter({ hasText: '定金比例' }).locator('input').first();
    if (await depositInput.count()) await depositInput.fill('0');
    const preShipInput = page.locator('main .mist-field').filter({ hasText: '出运前累计收款' }).locator('input').first();
    if (await preShipInput.count()) await preShipInput.fill('0');
    const delivMethod = page.locator('main .mist-field').filter({ hasText: '国内交付方式' }).locator('input, select').first();
    if (await delivMethod.count()) {
      const tag = await delivMethod.evaluate(el => el.tagName);
      if (tag === 'SELECT') {
        const val = await delivMethod.evaluate(s => s.options[1]?.value || s.options[0]?.value || '');
        if (val) await delivMethod.selectOption(val);
      } else {
        await delivMethod.fill('汽运送货到仓');
      }
    }
    const delivPlace = page.locator('main .mist-field').filter({ hasText: '交货地点' }).locator('input').first();
    if (await delivPlace.count()) await delivPlace.fill('绍兴柯桥东区仓');
    await page.locator('[data-ai-guide="order-create.next"]').first().click();
    await page.waitForTimeout(500);
    // 金额核对 -> 确认提交
    await page.locator('[data-ai-guide="order-create.next"]').first().click();
    await page.waitForTimeout(600);

    // 05: 点击创建订单草稿
    await record(
      '创建国内贸易订单草稿',
      page.locator('[data-ai-guide="orders-new.submit"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 1800 },
    );

    await waitAppReady(page);
    const urlText = await page.locator('main').innerText();
    const codeMatch = urlText.match(/SO-F-\d{2}-\d{3}/);
    if (!codeMatch) throw new Error('创建后未在订单详情页找到新单号 SO-F-*');
    createdOrderCode = codeMatch[0];
    console.log(`  ✓ 已创建纯内销订单：${createdOrderCode}`);

    // 静默合法 API 准备主单审批、收货条款与成品面料到仓
    const prepared = await prepareOrderForShipment(page, createdOrderCode);
    createdOrderId = prepared.orderId;
    createdLineId = prepared.lineId;

    // 回到该订单详情页（demo-sales）
    await switchLocalProfile(page, 'demo-sales');
    await page.goto(`${BASE}/?view=orders/detail&id=${encodeURIComponent(createdOrderId)}`, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    await page.locator('[data-ai-guide="order-detail.shipment"]').first().waitFor({ state: 'visible', timeout: 20000 });

    // 06: 点击「国内发货」（order-detail.shipment）
    await record(
      '订单详情点击「国内发货」',
      page.locator('[data-ai-guide="order-detail.shipment"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 1200 },
    );
    await waitAppReady(page);

    // 07: 点击「新建出运」（shipments.create）
    await record(
      '出运页点击「新建出运」',
      page.locator('[data-ai-guide="shipments.create"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 900 },
    );

    // 第 1 步（选来源、数量、发货来源、日期）：如未预填，则自动选择本订单条目并填写 500
    const sourceSel = page.locator('main select, [role="dialog"] select').first();
    const sourceVal = await sourceSel.evaluate((sel, code) => {
      const opt = [...sel.options].find(o => o.text.includes(code));
      return opt ? opt.value : '';
    }, createdOrderCode);
    if (sourceVal) {
      await sourceSel.selectOption(sourceVal);
      await page.waitForTimeout(300);
    }
    const shipQty = page.locator('main .mist-field').filter({ hasText: /数量/ }).locator('input').first();
    if (await shipQty.count()) await shipQty.fill('500');
    await page.waitForTimeout(250);

    // 若有「本次发货来源」下拉框，选仓库库存
    const dispatchSel = page.locator('main .mist-field').filter({ hasText: /发货来源/ }).locator('select').first();
    if (await dispatchSel.count()) {
      const whVal = await dispatchSel.evaluate(sel => {
        const opt = [...sel.options].find(o => o.text.includes('嘉兴') || o.text.includes('仓') || (o.value && o.value !== 'factory'));
        return opt ? opt.value : '';
      });
      if (whVal) await dispatchSel.selectOption(whVal);
      await page.waitForTimeout(250);
    }

    // 点下一步进入「运输/国内发货信息」页
    await page.locator('[data-ai-guide="shipments.next"]').first().click();
    await page.waitForTimeout(600);

    // 填写计划发货日，然后截图填写国内物流单号（验证画面无起运港/目的港/贸易术语）
    const hasLoadingPort = await page.locator('main .mist-field').filter({ hasText: '起运港' }).count();
    const hasIncoterm = await page.locator('main .mist-field').filter({ hasText: '贸易术语' }).count();
    if (hasLoadingPort !== 0 || hasIncoterm !== 0) {
      throw new Error(`纯内销发运表单不应显示起运港/贸易术语（loading=${hasLoadingPort}, incoterm=${hasIncoterm}）`);
    }
    await page.locator('main .mist-field').filter({ hasText: '计划发货日' }).locator('input').first().fill(plannedShip);
    await page.waitForTimeout(250);

    // 08: 填写国内物流单号
    await record(
      '填写国内物流单号（无海运港与 Incoterm）',
      page.locator('main .mist-field').filter({ hasText: '国内物流单号' }).locator('input').first(),
      async el => {
        await el.fill(LOGISTICS_NO);
      },
      { value: LOGISTICS_NO, afterMs: 400 },
    );

    // 下一步到核对与交接页
    await page.locator('[data-ai-guide="shipments.next"]').first().click();
    await page.waitForTimeout(600);

    // 勾选本票交接确认复选框
    const checks = page.locator('main input[type="checkbox"]');
    const checkCount = await checks.count();
    for (let i = 0; i < checkCount; i++) {
      const cb = checks.nth(i);
      if (!(await cb.isChecked())) await cb.check({ force: true });
    }
    await page.waitForTimeout(300);

    // 09: 点击「提交后勤」（shipments.submit）
    await record(
      '核对并提交后勤',
      page.locator('[data-ai-guide="shipments.submit"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 1800 },
    );

    // 读取新建的内销发运记录
    const afterSubmitState = await readWorkspaceState(page, 'demo-admin');
    const domesticShip = afterSubmitState.fulfillment.shipments.find(
      s => s.lines.some(l => l.orderId === createdOrderId) && s.state !== 'cancelled',
    );
    if (!domesticShip) throw new Error('未找到刚提交的纯内销发运记录');
    createdShipmentId = domesticShip.id;
    createdShipmentCode = domesticShip.code;
    console.log(`  ✓ 已提交内销发运：${createdShipmentCode} (tradeScope=${domesticShip.tradeScope})`);

    // ── 第二段：demo-warehouse（陈晓）接手、准备、发货、到达、签收 ──
    await openShipmentDetail(page, 'demo-warehouse', createdShipmentId, createdShipmentCode);

    // 10: 接手本票
    await record(
      '后勤接手本票内销发运',
      page.locator('[data-ai-guide="shipment-detail.accept"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 1200 },
    );

    // 静默分配装箱与仓库出库
    await prepareAcceptedShipmentPacking(page, createdShipmentId, createdLineId);
    await openShipmentDetail(page, 'demo-warehouse', createdShipmentId, createdShipmentCode);

    // 11: 完成发货准备（跳过 CI/PL 与出口报关）
    await record(
      '完成发货准备（免 CI/PL 与出口报关）',
      page.locator('[data-ai-guide="shipment-detail.ready"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 1400 },
    );

    // 12: 登记实际发货
    await record(
      '点击「登记实际发货」',
      page.locator('[data-ai-guide="shipment-detail.depart"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 700 },
    );

    // 13: 填写发货依据（shipment-departure.basis）
    const DEPART_BASIS = `顺丰冷链/快运 ${LOGISTICS_NO} 揽收发往绍兴柯桥东区仓，10 匹共 500 米`;
    await record(
      '填写国内实际发货依据',
      page.locator('[data-ai-guide="shipment-departure.basis"]').first(),
      async el => {
        await el.fill(DEPART_BASIS);
      },
      { value: DEPART_BASIS, afterMs: 400 },
    );

    // 14: 提交实际发货（shipment-departure.submit）
    await record(
      '提交实际发货',
      page.locator('[data-ai-guide="shipment-departure.submit"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 1500 },
    );

    // 15: 登记到达目的地（shipment-detail.arrive）
    await record(
      '点击「登记到达目的地」',
      page.locator('[data-ai-guide="shipment-detail.arrive"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 700 },
    );

    // 完成到达弹窗
    const arriveDlg = page.getByRole('dialog').last();
    await arriveDlg.locator('.mist-field').filter({ hasText: '到达依据' }).locator('textarea, input').first().fill(`物流单 ${LOGISTICS_NO} 显示已送达绍兴柯桥东区收货仓`);
    await arriveDlg.getByRole('button', { name: '登记到达', exact: true }).click();
    await page.waitForTimeout(1400);

    // 16: 登记客户签收（shipment-detail.deliver）
    await record(
      '点击「登记客户签收」',
      page.locator('[data-ai-guide="shipment-detail.deliver"]').first(),
      async el => {
        await el.click();
      },
      { afterMs: 700 },
    );

    // 完成客户签收弹窗（保留默认当前合法签收时间，避免触发未来时间校验）
    const deliverDlg = page.getByRole('dialog').last();
    await deliverDlg.locator('.mist-field').filter({ hasText: '签收人' }).locator('input').first().fill('何静（收货仓主管）');
    await deliverDlg.locator('.mist-field').filter({ hasText: '签收依据' }).locator('textarea, input').first().fill(`电子签收单 ${LOGISTICS_NO} · 实收 500 米 / 10 匹完好`);
    await deliverDlg.getByRole('button', { name: '登记签收', exact: true }).click();
    await page.waitForTimeout(1600);
    // 断言签收已落库
    const checkDelivered = await readWorkspaceState(page, 'demo-admin');
    const finalShip = checkDelivered.fulfillment.shipments.find(s => s.id === createdShipmentId);
    if (!finalShip?.delivered) {
      throw new Error(`客户签收未能落库：${JSON.stringify(finalShip?.delivered)}`);
    }

    // result.webp: 检查财务视角是否可同时看到签收完成状态与 shipment-detail.domestic-invoice 按钮
    let financeShowsInvoiceBtn = false;
    await openShipmentDetail(page, 'demo-finance', createdShipmentId, createdShipmentCode);
    await waitAppReady(page);
    financeShowsInvoiceBtn = (await page.locator('[data-ai-guide="shipment-detail.domestic-invoice"]').count()) > 0;
    console.log(`  [result] demo-finance 视角可见 shipment-detail.domestic-invoice: ${financeShowsInvoiceBtn}`);
    if (!financeShowsInvoiceBtn) {
      await openShipmentDetail(page, 'demo-warehouse', createdShipmentId, createdShipmentCode);
      await waitAppReady(page);
    }
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      for (const el of document.querySelectorAll('*')) {
        if (el.scrollTop > 0) el.scrollTop = 0;
      }
    });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(650);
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
    console.log(`  订单：${createdOrderCode} · 发运：${createdShipmentCode} · PO：${PO_NO} · 物流：${LOGISTICS_NO}`);
    console.log(`  financeShowsInvoiceBtn=${financeShowsInvoiceBtn}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

void main().catch(err => {
  console.error('\n✗ 录制失败：', err);
  process.exit(1);
});
