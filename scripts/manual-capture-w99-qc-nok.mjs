#!/usr/bin/env node
/**
 * Wave 99 实景互动动画课独立采集脚本：
 * qc-nok — 【QC / 业务员】面料生产 QC 四分制不合格（NOK）、返工复验与业务确认继续
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实岗位账号操作：
 *   1) 前置准备：顾言（demo-sales）新建面料加工采购单 → 周敏（demo-reviewer）手写签字批准 →
 *      顾言登记线下发出与供应商确认 → 顾言发起面料生产检验任务（待认领）
 *   2) 正式录制：许言（demo-qc）认领并提交四分制不通过（NOK）报告 R1（阻断生产）→
 *      顾言（demo-sales）登记返工复验处置 →
 *      许言（demo-qc）提交四分制合格复验报告 R2（转入待业务恢复）→
 *      顾言（demo-sales）核对复验报告并确认继续生产（恢复生产）
 * - 全部使用虚构演示数据：SO-F-26-001 · Cedar & Crown · 燕麦色羊毛混纺双面呢 · 华盛毛纺（3600 米）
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
const LESSON_DIR = 'qc-nok';
const TARGET_ORDER_CODE = 'SO-F-26-001';
const TARGET_SUPPLIER = '华盛毛纺';
const TARGET_LOCATION = '张家港验布车间 A-2';
const TARGET_CONTACT = '赵琳';
const REPORT_R1 = 'QC-F-2612-R1';
const OPINION_R1 = '抽检 100 码检出多处纬斜与跳纱，四分制折算 44.69 分/100 平方码，超出允收线 40 分，判定不通过并阻断生产，须返工修织后复验。';
const REWORK_NOTE = '已通知华盛毛纺将 R-01 所在超分卷隔离并安排返工修织，完成后通知我方 QC 重新验布复检。';
const REPORT_R2 = 'QC-F-2612-R2';
const OPINION_R2 = '返工修织后复验 120 码，纬斜与跳纱已消除，四分制折算 4.14 分/100 平方码，低于允收线 40 分，准予业务确认恢复生产。';
const CONTINUE_NOTE = '已核对复验报告 QC-F-2612-R2（4.14 分/100 平方码，允收），返工问题已闭环，同意恢复并继续生产。';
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

async function session(page, profileId) {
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
  if (res?.mode !== 'local') throw new Error('只能在本地隔离 Mist 服务上采集（mode=local）。');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.mist-nav-group', { timeout: 20000 });
  await page.waitForTimeout(1400);
}

async function nav(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(300);
  }
  return page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true });
}

async function scrollAllTop(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
}

function clampTarget(box, viewport, label) {
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`${label} boundingBox 无效：${JSON.stringify(box)}`);
  }
  const x = Math.max(0, Math.min(viewport.width - 1, Math.round(box.x)));
  const y = Math.max(0, Math.min(viewport.height - 1, Math.round(box.y)));
  const right = Math.max(x + 1, Math.min(viewport.width, Math.round(box.x + box.width)));
  const bottom = Math.max(y + 1, Math.min(viewport.height, Math.round(box.y + box.height)));
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0 || x + width > viewport.width || y + height > viewport.height) {
    throw new Error(`${label} 夹紧后目标框仍非法：${JSON.stringify({ x, y, width, height })}`);
  }
  return { x, y, width, height };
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
    return canvas.toDataURL('image/webp', 0.86).split(',')[1];
  }, png);
  fs.writeFileSync(file + '.webp', Buffer.from(webp, 'base64'));
}

async function drawSignature(page, scope) {
  const pad = scope.locator('canvas, .mist-signature-pad').first();
  await pad.waitFor({ state: 'visible', timeout: 8000 });
  await pad.scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  const b = await pad.boundingBox();
  if (!b) throw new Error('签字画布不可见');
  const pts = [
    [0.18, 0.62], [0.24, 0.42], [0.30, 0.68], [0.38, 0.36],
    [0.44, 0.60], [0.54, 0.48], [0.64, 0.56], [0.76, 0.44],
  ].map(([rx, ry]) => [b.x + b.width * rx, b.y + b.height * ry]);
  await page.mouse.move(pts[0][0], pts[0][1]);
  await page.mouse.down();
  for (let i = 1; i < pts.length; i++) {
    await page.mouse.move(pts[i][0], pts[i][1], { steps: 6 });
  }
  await page.mouse.up();
  await page.waitForTimeout(350);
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
    console.warn(`[warn] ${label} 与浮标重叠：`, JSON.stringify(hits[0]));
  }
}

async function apiGetWs(page) {
  return page.evaluate(async () => {
    const wsRes = await (await fetch('/api/mist/workspaces')).json();
    const list = wsRes.workspaces || wsRes.data || wsRes;
    if (!Array.isArray(list) || !list.length) return null;
    const ws = list.find(w => w.ownerId === 'demo-reviewer') || list[0];
    const detail = await (await fetch('/api/mist/workspaces/' + ws.id)).json();
    return { id: ws.id, revision: detail.workspace.revision, state: detail.workspace.state };
  });
}

async function apiCmd(page, command) {
  const ws = await apiGetWs(page);
  if (!ws) throw new Error('未找到演示公司工作区');
  const requestId = `w99-qcnok-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const res = await page.evaluate(
    async ([id, rev, reqId, cmd]) => {
      const r = await fetch(`/api/mist/workspaces/${id}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: reqId, expectedRevision: rev, command: cmd }),
      });
      return { status: r.status, body: await r.json() };
    },
    [ws.id, ws.revision, requestId, command],
  );
  if (res.status >= 400) {
    throw new Error(`命令 ${command.type} 失败 (${res.status}): ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

async function openPurchase(page, code, processing = false) {
  await (await nav(page, '订单履约', '采购管理')).click();
  await page.waitForTimeout(800);
  await page.locator('main').getByRole('button', { name: /面料业务/ }).first().click();
  await page.waitForTimeout(600);
  if (processing) {
    await page.locator('main').getByRole('tab', { name: /委外加工单/ }).first().click();
    await page.waitForTimeout(600);
  }
  await page.locator('main [role="row"]', { hasText: code }).first().click();
  await page.waitForTimeout(500);
  await page.locator('main').getByRole('button', { name: /^打开(采购订单|委外加工单)/ }).first().click();
  await page.waitForTimeout(900);
}

/** 前置静默准备：确保 SO-F-26-001 存在已批准确认的加工单与一条待认领的面料生产 QC 任务 */
async function ensureFabricQcTask(page) {
  await session(page, 'demo-sales');
  let ws = await apiGetWs(page);
  const order = ws.state.orders.find(o => o.code === TARGET_ORDER_CODE);
  if (!order) throw new Error(`未找到演示面料订单 ${TARGET_ORDER_CODE}`);
  const line = ws.state.orderLines.find(l => l.orderId === order.id);
  const sup = ws.state.market.suppliers.find(s => s.name === TARGET_SUPPLIER);
  if (!line || !sup) throw new Error('演示订单行或华盛毛纺供应商缺失');

  let po = ws.state.fulfillment.purchases.find(p => p.orderId === order.id && p.kind === 'processing');
  if (!po) {
    await apiCmd(page, {
      type: 'fulfillment.procurement.save',
      payload: {
        orderId: order.id,
        lineId: line.id,
        kind: 'processing',
        supplierId: sup.id,
        supplier: '',
        description: '燕麦色羊毛混纺双面呢大货织造与后整理',
        quantity: line.qty,
        unit: line.unit,
        price: 4.2,
        currency: 'CNY',
        due: '2027-01-15',
        terms: '月结30天',
        destination: '嘉兴面辅料仓',
        note: '',
        fileIds: [],
      },
    });
    ws = await apiGetWs(page);
    po = ws.state.fulfillment.purchases.find(p => p.orderId === order.id && p.kind === 'processing');
  }
  if (!po) throw new Error('创建面料加工采购单失败');

  if (po.state === 'draft') {
    await apiCmd(page, { type: 'fulfillment.procurement.submit', payload: { id: po.id } });
    ws = await apiGetWs(page);
    po = ws.state.fulfillment.purchases.find(p => p.id === po.id);
  }
  if (po.state === 'pending') {
    await session(page, 'demo-reviewer');
    await openPurchase(page, po.code, true);
    const dlgBtn = page.locator('main').getByRole('button', { name: '批准承诺', exact: true });
    if (await dlgBtn.isVisible().catch(() => false)) {
      await dlgBtn.click();
      await page.waitForTimeout(400);
      const dlg = page.getByRole('dialog').last();
      await dlg.getByLabel('审批意见', { exact: true }).fill('单价与交期核对无误，批准面料加工单。');
      await drawSignature(page, dlg);
      await dlg.getByRole('button', { name: '批准', exact: true }).click();
    } else if (await page.locator('[data-inline-review-bar]').count() > 0) {
      await page.locator('[data-inline-review-bar]').getByRole('button', { name: '批准', exact: true }).first().click();
      await page.waitForTimeout(400);
      const dlg = page.getByRole('dialog').last();
      await dlg.locator('textarea').first().fill('单价与交期核对无误，批准面料加工单。');
      if (await dlg.locator('canvas, .mist-signature-pad').count() > 0) {
        await drawSignature(page, dlg);
      }
      await dlg.getByRole('button', { name: '确认批准', exact: true }).click();
      await dlg.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
    } else {
      throw new Error('未找到批准按钮或 InlineReviewBar');
    }
    await page.waitForTimeout(1400);
    await session(page, 'demo-sales');
    ws = await apiGetWs(page);
    po = ws.state.fulfillment.purchases.find(p => p.id === po.id);
  }
  if (po.state !== 'approved') throw new Error(`加工采购单 ${po.code} 未批准：${po.state}`);

  if (!po.offlineSend) {
    await apiCmd(page, {
      type: 'fulfillment.procurement.send',
      payload: { id: po.id, at: new Date().toISOString(), evidence: `邮件发送 ${po.code} 给华盛毛纺跟单确认。`, fileIds: [] },
    });
  }
  if (!po.supplierConfirmation) {
    await apiCmd(page, {
      type: 'fulfillment.procurement.confirm',
      payload: { id: po.id, at: new Date().toISOString(), confirmedDue: '2027-01-15', evidence: '华盛毛纺盖章回签确认交期与品质标准。', fileIds: [] },
    });
  }
  ws = await apiGetWs(page);
  const prod = ws.state.productions.find(p => p.sourcePurchaseId === po.id);
  if (!prod) throw new Error(`未自动生成生产分支（PO=${po.code}）`);

  // 确保已完成先锋样评审确认并放行生产（否则提交生产检验报告会触发 PRECONDITION 阻断）
  const fact = (ws.state.fulfillment.productionFacts || []).find(f => f.productionId === prod.id);
  if (!fact?.release) {
    const source = { kind: 'orderLine', orderId: order.id, lineId: line.id, productionId: prod.id };
    await session(page, 'demo-sales');
    let sample = ws.state.fulfillment.samples.find(s => s.source?.kind === 'orderLine' && s.source.productionId === prod.id && s.role === 'pioneer');
    if (!sample) {
      await apiCmd(page, {
        type: 'fulfillment.samples.create',
        payload: {
          name: '燕麦色双面呢先锋样', category: '面料', form: '米样', quantity: 2, unit: '米',
          size: '', color: '燕麦色', location: '样品室 A-2', source, role: 'pioneer', fileIds: [], note: '头缸封样确认',
        },
      });
      ws = await apiGetWs(page);
      sample = ws.state.fulfillment.samples.find(s => s.source?.kind === 'orderLine' && s.source.productionId === prod.id && s.role === 'pioneer');
    }
    let sampleTask = ws.state.fulfillment.qcTasks.find(t => t.kind === 'sample' && t.sampleId === sample.id);
    if (!sampleTask) {
      await apiCmd(page, {
        type: 'fulfillment.qc.request',
        payload: { source, sampleId: sample.id, domain: 'fabric', kind: 'sample', factory: TARGET_SUPPLIER, location: '样品室 A-2', contact: TARGET_CONTACT, due: '2026-12-20' },
      });
      ws = await apiGetWs(page);
      sampleTask = ws.state.fulfillment.qcTasks.find(t => t.kind === 'sample' && t.sampleId === sample.id);
    }
    if (sampleTask.state === 'pending') {
      await session(page, 'demo-qc');
      await apiCmd(page, { type: 'fulfillment.qc.claim', payload: { id: sampleTask.id, domain: 'fabric' } });
      ws = await apiGetWs(page);
      sampleTask = ws.state.fulfillment.qcTasks.find(t => t.id === sampleTask.id);
    }
    if (sampleTask.state === 'working') {
      await session(page, 'demo-qc');
      await apiCmd(page, {
        type: 'fulfillment.qc.report',
        payload: {
          id: sampleTask.id, domain: 'fabric', result: 'pass', report: 'PIONEER-F-2612-01',
          opinion: '先锋样克重、门幅与色光均在公差内，同意放行大货织造。', measurements: [], fileIds: [], reviewedAt: new Date().toISOString(),
        },
      });
      ws = await apiGetWs(page);
      sampleTask = ws.state.fulfillment.qcTasks.find(t => t.id === sampleTask.id);
    }
    if (!sampleTask.businessConfirmation) {
      await session(page, 'demo-sales');
      await apiCmd(page, { type: 'fulfillment.qc.confirm', payload: { id: sampleTask.id, result: 'approved', note: 'Cedar & Crown 邮件确认先锋样色光与手感。' } });
    }
    if (!sampleTask.businessContinued) {
      await session(page, 'demo-sales');
      await apiCmd(page, { type: 'fulfillment.qc.continue', payload: { id: sampleTask.id, note: '按已确认先锋样放行大货生产。' } });
    }
    await session(page, 'demo-sales');
    await apiCmd(page, { type: 'fulfillment.production.release', payload: { productionId: prod.id, note: '先锋样已确认，准予开产织造。' } });
    ws = await apiGetWs(page);
  }

  let task = ws.state.fulfillment.qcTasks.find(t => t.source?.kind === 'orderLine' && t.source.productionId === prod.id && t.kind === 'production' && t.domain === 'fabric');
  if (!task) {
    await session(page, 'demo-sales');
    await apiCmd(page, {
      type: 'fulfillment.qc.request',
      payload: {
        source: { kind: 'orderLine', orderId: order.id, lineId: line.id, productionId: prod.id },
        domain: 'fabric',
        kind: 'production',
        factory: TARGET_SUPPLIER,
        location: TARGET_LOCATION,
        contact: TARGET_CONTACT,
        due: '2026-12-21',
      },
    });
    ws = await apiGetWs(page);
    task = ws.state.fulfillment.qcTasks.find(t => t.source?.kind === 'orderLine' && t.source.productionId === prod.id && t.kind === 'production' && t.domain === 'fabric');
  }
  if (!task || task.state !== 'pending' || (task.reportIds || []).length > 0) {
    throw new Error(`目标面料生产 QC 任务状态不干净（${JSON.stringify(task && { code: task.code, state: task.state, reports: task.reportIds?.length })}），请在干净本地演示库上重采。`);
  }
  return { taskId: task.id, taskCode: task.code, poCode: po.code, prodCode: prod.code };
}

async function openQcTaskDetail(page, taskCode) {
  await (await nav(page, '订单履约', 'QC 工作台')).click();
  await page.waitForTimeout(700);
  await page.locator('main').getByRole('tab', { name: /^面料QC/ }).click();
  await page.waitForTimeout(500);
  await page.locator('main').getByRole('tab', { name: /^生产检验/ }).click();
  await page.waitForTimeout(600);
  await page.locator('main [data-workbench-item]', { hasText: taskCode }).first().click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: '打开QC任务', exact: true }).click();
  await page.waitForTimeout(800);
}

async function waitToastGone(page) {
  await page.locator('.mist-toast').first().waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(350);
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.mist-nav-group', { timeout: 20000 });
    await page.waitForTimeout(1200);

    const { taskId, taskCode, poCode, prodCode } = await ensureFabricQcTask(page);
    console.log(`[prep] 就绪：PO=${poCode}, PROD=${prodCode}, QC=${taskCode} (${taskId})`);

    // 切到 QC 许言并回到干净「我的工作」首页开始第 1 步录制
    await session(page, 'demo-qc');
    const homeBtn = page.locator('.mist-nav-group').getByText('我的工作', { exact: true }).first();
    if (await homeBtn.isVisible().catch(() => false)) {
      await homeBtn.click();
      await page.waitForTimeout(800);
    }

    const STEPS = [
      // ── 阶段 1：QC 许言打开面料生产检验并认领 ──
      { label: '进QC工作台', target: p => nav(p, '订单履约', 'QC 工作台'), act: l => l.click() },
      { label: '切面料QC板块', target: p => p.locator('main').getByRole('tab', { name: /^面料QC/ }), act: l => l.click() },
      { label: '开生产检验页签', target: p => p.locator('main').getByRole('tab', { name: /^生产检验/ }), act: l => l.click() },
      { label: '选待认领任务', target: p => p.locator('main [data-workbench-item]', { hasText: taskCode }).first(), act: l => l.click() },
      { label: '打开QC任务详情', target: p => p.getByRole('button', { name: '打开QC任务', exact: true }), act: l => l.click() },
      { label: '认领任务', target: p => p.locator('main').getByRole('button', { name: '认领任务', exact: true }), act: l => l.click(), after: async p => { await p.locator('main').getByText('处理中').first().waitFor({ state: 'visible', timeout: 8000 }); await waitToastGone(p); } },
      { label: '发起报告编辑器', target: p => p.locator('main').getByRole('button', { name: '提交 / 追加复验报告', exact: true }), act: l => l.click() },

      // ── 阶段 2：提交 R1 四分制 NOK 报告（阻断生产） ──
      { label: 'R1 选不通过', target: p => p.getByLabel('本次结论', { exact: true }), act: l => l.selectOption({ value: 'reject' }), value: '不通过' },
      { label: 'R1 填报告编号', target: p => p.getByLabel('报告编号', { exact: true }), act: l => l.fill(REPORT_R1), value: REPORT_R1 },
      { label: 'R1 填专业意见', target: p => p.getByLabel('专业意见与影响范围', { exact: true }), act: l => l.fill(OPINION_R1), value: OPINION_R1 },
      { label: 'R1 填有效门幅', target: p => p.getByLabel('有效门幅（英寸）', { exact: true }), act: l => l.fill('58'), value: '58' },
      { label: 'R1 填卷号', target: p => p.getByLabel('卷号 1', { exact: true }), act: l => l.fill('R-01'), value: 'R-01' },
      { label: 'R1 填验布码数', target: p => p.getByLabel('验布码数 1', { exact: true }), act: l => l.fill('100'), value: '100' },
      { label: 'R1 填扣分超标', target: p => p.getByLabel('扣分 1', { exact: true }), act: l => l.fill('72'), value: '72', after: async p => { await p.locator('main').getByText('44.69').first().waitFor({ state: 'visible', timeout: 6000 }); await p.waitForTimeout(300); } },
      { before: async p => { await p.locator('main').getByText('验布判定').first().scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }, label: 'R1 点提交报告', target: p => p.locator('main').getByRole('button', { name: '提交报告', exact: true }), act: l => l.click() },
      { label: 'R1 确认提交阻断', target: p => p.getByRole('dialog').last().getByRole('button', { name: '确认提交', exact: true }), act: l => l.click(), after: async p => { await p.locator('main').getByText('质量阻断').first().waitFor({ state: 'visible', timeout: 10000 }); await waitToastGone(p); } },

      // ── 阶段 3：业务员顾言登记返工整改处置 ──
      { before: async p => { await session(p, 'demo-sales'); await openQcTaskDetail(p, taskCode); }, label: '点选择处置方式', target: p => p.locator('main').getByRole('button', { name: '选择处置方式', exact: true }), act: l => l.click() },
      { label: '填返工处置说明', target: p => p.getByRole('dialog').last().getByLabel('处置说明', { exact: true }), act: l => l.fill(REWORK_NOTE), value: REWORK_NOTE },
      { label: '保存返工处置', target: p => p.getByRole('dialog').last().getByRole('button', { name: '保存', exact: true }), act: l => l.click(), after: async p => { await p.locator('main').getByText(/已登记返工，待复验报告/).first().waitFor({ state: 'visible', timeout: 8000 }); await waitToastGone(p); } },

      // ── 阶段 4：QC 许言追加复验报告 R2（四分制允收，进入待业务恢复） ──
      { before: async p => { await session(p, 'demo-qc'); await openQcTaskDetail(p, taskCode); }, label: '点追加复验报告', target: p => p.locator('main').getByRole('button', { name: '提交 / 追加复验报告', exact: true }), act: l => l.click() },
      { label: 'R2 选通过', target: p => p.getByLabel('本次结论', { exact: true }), act: l => l.selectOption({ value: 'pass' }), value: '通过' },
      { label: 'R2 填报告编号', target: p => p.getByLabel('报告编号', { exact: true }), act: l => l.fill(REPORT_R2), value: REPORT_R2 },
      { label: 'R2 填专业意见', target: p => p.getByLabel('专业意见与影响范围', { exact: true }), act: l => l.fill(OPINION_R2), value: OPINION_R2 },
      { label: 'R2 填有效门幅', target: p => p.getByLabel('有效门幅（英寸）', { exact: true }), act: l => l.fill('58'), value: '58' },
      { label: 'R2 填复验卷号', target: p => p.getByLabel('卷号 1', { exact: true }), act: l => l.fill('R-01R'), value: 'R-01R' },
      { label: 'R2 填复验码数', target: p => p.getByLabel('验布码数 1', { exact: true }), act: l => l.fill('120'), value: '120' },
      { label: 'R2 填复验扣分', target: p => p.getByLabel('扣分 1', { exact: true }), act: l => l.fill('8'), value: '8', after: async p => { await p.locator('main').getByText('4.14').first().waitFor({ state: 'visible', timeout: 6000 }); await p.waitForTimeout(300); } },
      { before: async p => { await p.locator('main').getByText('验布判定').first().scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }, label: 'R2 点提交报告', target: p => p.locator('main').getByRole('button', { name: '提交报告', exact: true }), act: l => l.click() },
      { label: 'R2 确认提交复验', target: p => p.getByRole('dialog').last().getByRole('button', { name: '确认提交', exact: true }), act: l => l.click(), after: async p => { await p.locator('main').getByText('待业务恢复').first().waitFor({ state: 'visible', timeout: 10000 }); await waitToastGone(p); } },

      // ── 阶段 5：业务员顾言核对复验报告并确认继续生产 ──
      { before: async p => { await session(p, 'demo-sales'); await openQcTaskDetail(p, taskCode); }, label: '点确认继续生产', target: p => p.locator('main').getByRole('button', { name: '确认继续生产', exact: true }), act: l => l.click() },
      { label: '填恢复依据', target: p => p.getByRole('dialog').last().getByLabel('业务处理与恢复依据', { exact: true }), act: l => l.fill(CONTINUE_NOTE), value: CONTINUE_NOTE },
      { label: '确认继续提交', target: p => p.getByRole('dialog').last().getByRole('button', { name: '确认继续生产', exact: true }), act: l => l.click(), after: async p => { await p.locator('main').getByText('已恢复').first().waitFor({ state: 'visible', timeout: 10000 }); await waitToastGone(p); } },
    ];

    // 首屏就绪且前置检查通过后再清理旧产物，避免中途失败丢失既有截图
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });

    const frames = [];
    for (const [i, step] of STEPS.entries()) {
      if (step.before) {
        await step.before(page);
      }
      const target = await step.target(page);
      await target.waitFor({ state: 'visible', timeout: 15000 });
      await target.scrollIntoViewIfNeeded();
      await target.evaluate(el => {
        const r = el.getBoundingClientRect();
        if (r.top < 72 || r.bottom > innerHeight - 72) {
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
      });
      for (let t = 0; t < 40; t++) {
        const hitOk = await target.evaluate(el => {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const cx = Math.max(1, Math.min(innerWidth - 1, r.x + r.width / 2));
          const cy = Math.max(1, Math.min(innerHeight - 1, r.y + r.height / 2));
          const hit = document.elementFromPoint(cx, cy);
          return !!hit && (hit === el || el.contains(hit) || hit.contains(el) || !!hit.closest('label')?.contains(el));
        });
        if (hitOk) break;
        await page.waitForTimeout(250);
      }
      await page.mouse.move(0, 0);
      await page.waitForTimeout(450);
      const rawBox = await target.boundingBox();
      const box = clampTarget(rawBox, VIEWPORT, `${LESSON_DIR} 第 ${i + 1} 步（${step.label}）`);
      await checkFloatingOverlap(page, box, `第 ${i + 1} 步（${step.label}）`);
      const image = String(i + 1).padStart(2, '0');
      await shot(page, path.join(out, image));
      frames.push({
        image: image + '.webp',
        target: box,
        ...(step.value ? { value: step.value } : {}),
      });
      console.log(`  [${image}] ${step.label}`);
      await step.act(target, page);
      await page.waitForTimeout(900);
      if (step.after) {
        await step.after(page);
      }
    }

    // 截 result.webp 前滚动回顶部并确保瞬时提示已消失
    await scrollAllTop(page);
    await waitToastGone(page);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    await shot(page, path.join(out, 'result'));

    const summary = await page.locator('main').evaluate(() => {
      const clean = s => (s || '').replace(/\s+/g, ' ').trim();
      const pills = [...document.querySelectorAll('main .mist-pill')].map(x => clean(x.textContent)).filter(Boolean);
      const banner = document.querySelector('main .mist-banner, main [role="status"]');
      const disp = [...document.querySelectorAll('main [data-qc-disposition]')].map(x => clean(x.textContent));
      const reports = [...document.querySelectorAll('main [data-qc-report]')].map(x => clean(x.textContent));
      return { pills: pills.slice(0, 12), banner: banner ? clean(banner.textContent) : '', disp, reports };
    });

    fs.writeFileSync(
      path.join(out, 'capture.json'),
      JSON.stringify(
        {
          viewport: VIEWPORT,
          frames,
          result: 'result.webp',
          provenance: { softwareCommit: COMMIT, capturedAt: new Date().toISOString() },
        },
        null,
        2,
      ) + '\n',
    );
    if (errors.length) {
      console.warn(`[warn] ${LESSON_DIR} 页面报错：`, errors);
    }
    console.log(`ok ${LESSON_DIR}（${frames.length} 步 + result，commit ${COMMIT.slice(0, 8)}，QC=${taskCode}，PO=${poCode}，PROD=${prodCode}）`);
    console.log('SUMMARY:', JSON.stringify(summary, null, 2));
  } finally {
    await page.close();
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
