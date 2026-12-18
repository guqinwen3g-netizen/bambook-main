#!/usr/bin/env node
/**
 * Wave 59C-2 实景互动动画课采集脚本（5 节 P0 跨岗位交接与核心基本功课）。
 *
 * 严格遵循：
 * - 视口 1280×800，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且落在 0..1280 / 0..800
 * - 仅连接 127.0.0.1 本地隔离采集栈（默认 http://127.0.0.1:3022）
 * - 严格按真实岗位账号操作：业务员 / 后勤单证 / 财务 / 管理员
 *
 * 用法：
 *   MANUAL_CAPTURE_BASE=http://127.0.0.1:3022 node scripts/manual-capture-w59c2.mjs part1
 *   MANUAL_CAPTURE_BASE=http://127.0.0.1:3022 ADMIN_DEMO_EMAIL=... ADMIN_DEMO_PASSWORD=... node scripts/manual-capture-w59c2.mjs admin-org-accounts-auth
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(
  fs.existsSync(path.join(ROOT, 'node_modules/playwright/package.json'))
    ? path.join(ROOT, 'package.json')
    : '/Users/qinwengu/SYLWAY/package.json',
);
const { chromium } = require('playwright');

const RAW_BASE = process.env.MANUAL_CAPTURE_BASE || 'http://127.0.0.1:3022';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(RAW_BASE)) {
  throw new Error('MANUAL_CAPTURE_BASE 只允许 http://127.0.0.1:<port>');
}
const BASE = RAW_BASE;
const VIEWPORT = { width: 1280, height: 800 };
const APP_SOURCES = ['dev-ui-preview/mist-atelier/app', 'components', 'styles', 'services', 'server/src', 'types.ts'];

function softwareCommit() {
  const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  const dirty = git(['status', '--porcelain', '--', ...APP_SOURCES]);
  if (dirty) {
    throw new Error('应用源码存在未提交改动，拒绝登记错误提交号：\n' + dirty);
  }
  return git(['rev-parse', 'HEAD']);
}

const COMMIT = softwareCommit();

function shanghaiDay() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

/** 本地模式切换模拟岗位身份（业务员 / 后勤单证 / 财务 / QC / 管理员）。 */
async function switchLocalProfile(page, profileId) {
  const res = await page.evaluate(async id => {
    const r = await fetch('/api/mist/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: id }),
    });
    return r.json();
  }, profileId);
  if (res?.mode !== 'local') throw new Error(`本地模式会话切换失败（${profileId}）：${JSON.stringify(res)}`);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
}

/** 等待首屏与骨架屏加载完毕。 */
async function waitAppReady(page) {
  await page.waitForTimeout(1200);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const hasMain = !!document.querySelector('main');
      return hasSkel || !hasMain;
    });
    if (!busy) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(500);
}

/** 以指定模拟岗位身份通过合法 Mist command API 准备前置业务状态（不直接改 store.json）。 */
async function apiCommand(page, profileId, command) {
  await switchLocalProfile(page, profileId);
  const res = await page.evaluate(async cmd => {
    const listRes = await fetch('/api/mist/workspaces');
    const list = await listRes.json();
    const ws = list.workspaces?.[0];
    if (!ws) throw new Error('未找到本地演示工作区');
    const detailRes = await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id));
    const detail = await detailRes.json();
    const env = detail.workspace || detail;
    const reqId = crypto.randomUUID();
    const r = await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id) + '/commands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: reqId, expectedRevision: env.revision, command: cmd }),
    });
    const body = await r.json().catch(() => null);
    if (!r.ok) {
      throw new Error(`命令 ${cmd.type} 失败 (${r.status}): ${JSON.stringify(body)}`);
    }
    return body;
  }, command);
  return res;
}

async function readWorkspaceState(page, profileId) {
  await switchLocalProfile(page, profileId);
  return page.evaluate(async () => {
    const list = await (await fetch('/api/mist/workspaces')).json();
    const ws = list.workspaces?.[0];
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return (detail.workspace || detail).state;
  });
}

async function nav(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(300);
  }
  return page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true });
}

/** 在浏览器内以 2x Retina 编码为 WebP，零外部依赖。 */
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

/** 将浮动的 boundingBox 严密规整到 0..width / 0..height 整数框并校验非空。 */
function normalizeTarget(box, label) {
  if (!box) throw new Error(`${label} 找不到目标控件 boundingBox`);
  const x = Math.max(0, Math.min(VIEWPORT.width - 1, Math.round(box.x)));
  const y = Math.max(0, Math.min(VIEWPORT.height - 1, Math.round(box.y)));
  const right = Math.max(x + 1, Math.min(VIEWPORT.width, Math.round(box.x + box.width)));
  const bottom = Math.max(y + 1, Math.min(VIEWPORT.height, Math.round(box.y + box.height)));
  const target = { x, y, width: right - x, height: bottom - y };
  if (target.x < 0 || target.y < 0 || target.width <= 0 || target.height <= 0 || target.x + target.width > VIEWPORT.width || target.y + target.height > VIEWPORT.height) {
    throw new Error(`${label} 目标框越界：${JSON.stringify(target)}`);
  }
  return target;
}

/** 执行单节课程录制：每步等待可见、去骨架屏、去遮挡、截图、执行真实动作，最后截 result.webp 并写入 capture.json。 */
async function captureLesson(browser, name, steps, { initPage, afterResult } = {}) {
  const out = path.join(ROOT, 'wiki/assets/lessons', name);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const page = await browser.newPage({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    if (initPage) {
      await initPage(page);
    } else {
      await page.goto(BASE, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);
    }
    const frames = [];
    for (const [i, step] of steps.entries()) {
      if (step.profile) await switchLocalProfile(page, step.profile);
      if (step.before) await step.before(page);
      const target = await step.target(page);
      await target.waitFor({ state: 'visible', timeout: 15000 });
      await target.scrollIntoViewIfNeeded();
      await target.evaluate(el => {
        const r = el.getBoundingClientRect();
        if (r.top < 72 || r.bottom > innerHeight - 72) {
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
      });
      // 等骨架屏和遮罩消失，并确认目标中心点可命中
      for (let t = 0; t < 40; t++) {
        const ok = await target.evaluate(el => {
          if (document.querySelector('.mist-skeleton, [aria-busy="true"]')) return false;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const cx = Math.max(1, Math.min(innerWidth - 1, r.x + r.width / 2));
          const cy = Math.max(1, Math.min(innerHeight - 1, r.y + r.height / 2));
          const hit = document.elementFromPoint(cx, cy);
          return !!hit && (hit === el || el.contains(hit) || !!hit.closest('label')?.contains(el) || !!el.closest('label')?.contains(hit));
        });
        if (ok) break;
        await page.waitForTimeout(250);
      }
      await page.mouse.move(0, 0);
      await page.waitForTimeout(step.settleMs ?? 450);
      const box = await target.boundingBox();
      const rect = normalizeTarget(box, `${name} 第 ${i + 1} 步`);
      const image = String(i + 1).padStart(2, '0');
      await shot(page, path.join(out, image));
      frames.push({
        image: image + '.webp',
        target: rect,
        ...(step.value !== undefined ? { value: step.value } : {}),
      });
      await step.act(target, page);
      await page.waitForTimeout(step.afterMs ?? 1200);
    }
    if (afterResult) await afterResult(page);
    await waitAppReady(page);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(700);
    if (errors.length) throw new Error(`${name} 页面脚本错误：${errors.join('；')}`);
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
    console.log(`✓ ${name}：${frames.length} 步 + result.webp → ${path.relative(ROOT, out)}`);
  } finally {
    await page.close();
  }
}

/** 前置 A：推进 SO-G-2026-018 / PO-L-0418 完工 + 尾检通过 + 船样确认 + 归类就绪。 */
async function preparePart1PreShipment(browser) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const day = shanghaiDay();
  const nowIso = new Date().toISOString();
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const st = await readWorkspaceState(page, 'demo-sales');
    const fact = st.fulfillment.productionFacts.find(f => f.productionId === 'PO-L-0418');
    if (!fact?.completion) {
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.production.complete',
        payload: {
          productionId: 'PO-L-0418',
          quantity: 1200,
          sizeQuantities: [
            { size: 'S', quantity: 180 },
            { size: 'M', quantity: 420 },
            { size: 'L', quantity: 420 },
            { size: 'XL', quantity: 180 },
          ],
          date: day,
          evidence: '演示工厂大货完工清点 1200 件（S180/M420/L420/XL180），待成品尾检。',
          fileIds: [],
        },
      });
      const qcRes = await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.qc.request',
        payload: {
          source: { kind: 'orderLine', orderId: 'SO-G-2026-018', lineId: 'SO-G-2026-018-line-0', productionId: 'PO-L-0418' },
          domain: 'garment',
          kind: 'production',
          factory: '江南成衣',
          location: '苏州工业园演示车间',
          contact: '周工',
          due: day,
        },
      });
      const qcId = qcRes.receipt.result.id;
      await apiCommand(page, 'demo-qc', { type: 'fulfillment.qc.claim', payload: { id: qcId, domain: 'garment' } });
      await apiCommand(page, 'demo-qc', {
        type: 'fulfillment.qc.report',
        payload: {
          id: qcId,
          domain: 'garment',
          location: '苏州工业园演示车间',
          result: 'pass',
          report: 'QC-DEMO-0418-FINAL',
          opinion: '大货 1200 件尺寸、缝制与外观抽检全部合格，准予出运。',
          reviewedAt: nowIso,
          measurements: [],
          fileIds: [],
          sizeChecks: [
            { size: 'S', inspected: 20, result: 'pass', evidence: 'S 码全项符合工艺单要求' },
            { size: 'M', inspected: 30, result: 'pass', evidence: 'M 码全项符合工艺单要求' },
            { size: 'L', inspected: 30, result: 'pass', evidence: 'L 码全项符合工艺单要求' },
            { size: 'XL', inspected: 20, result: 'pass', evidence: 'XL 码全项符合工艺单要求' },
          ],
        },
      });
      // 船样登记 + 送检 + QC 通过 + 客户确认 + 业务继续
      const shipSample = await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.samples.create',
        payload: {
          name: '双面羊毛城市大衣出运样',
          category: '成衣',
          form: '出运样',
          quantity: 1,
          unit: '件',
          size: 'M',
          color: '燕麦色',
          location: '样品室 A-02',
          source: { kind: 'orderLine', orderId: 'SO-G-2026-018', lineId: 'SO-G-2026-018-line-0', productionId: 'PO-L-0418' },
          role: 'shipping',
          fileIds: [],
          note: '本批 1200 件大货出运确认样',
        },
      });
      const shipSampleId = shipSample.receipt.result.id;
      const shipQc = await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.qc.request',
        payload: {
          source: { kind: 'orderLine', orderId: 'SO-G-2026-018', lineId: 'SO-G-2026-018-line-0', productionId: 'PO-L-0418' },
          sampleId: shipSampleId,
          domain: 'garment',
          kind: 'sample',
          factory: '江南成衣',
          location: '苏州工业园演示车间',
          contact: '周工',
          due: day,
        },
      });
      const shipQcId = shipQc.receipt.result.id;
      await apiCommand(page, 'demo-qc', { type: 'fulfillment.qc.claim', payload: { id: shipQcId, domain: 'garment' } });
      await apiCommand(page, 'demo-qc', {
        type: 'fulfillment.qc.report',
        payload: {
          id: shipQcId,
          domain: 'garment',
          location: '苏州工业园演示车间',
          result: 'pass',
          report: 'QC-DEMO-0418-SHIP',
          opinion: '船样面料、尺码与大货工艺完全一致，合格放行。',
          reviewedAt: nowIso,
          measurements: [],
          fileIds: [],
        },
      });
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.qc.confirm',
        payload: { id: shipQcId, result: 'approved', note: '模拟客户邮件确认船样合格，同意按此出运。' },
      });
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.qc.continue',
        payload: { id: shipQcId, note: '船样已获客户认可，可推进正式出运交接。' },
      });
      // 为 CC-AW27-COAT-014 建商品归类，便于课 3 报关单直接自动生成标准 HS 申报商品项
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.customs.classify.save',
        payload: {
          family: 'garment',
          hsCode: '6201400090',
          declaredName: '男式羊毛双面大衣',
          styles: ['CC-AW27-COAT-014'],
          brandType: '0',
          preference: '0',
          elements: ['机织', '大衣', '男式', '100%羊毛', '无品牌'],
          legalUnit: '件',
          secondUnit: '千克',
          note: '演示成衣大衣标准商品归类',
        },
      });
    }
    console.log('✓ 前置 A 就绪（PO-L-0418 完工 + 尾检通过 + 船样确认 + 商品归类）');
  } finally {
    await page.close();
  }
}

/** 前置 B：为新出运单登记工厂交运、订舱船期、签发 PL & CI、完成单证准备、业务登记发客、建立未申报报关单草稿并生成商品项，并由财务登记一笔匹配未核销到账。 */
async function prepareBeforeCustomsAndFinance(browser) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const day = shanghaiDay();
  // 发送时间早于当前时刻 2 小时，满足「实际离港不得早于单据发送」
  const sentIso = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const handoverIso = new Date(Date.now() - 4 * 3600 * 1000).toISOString();
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const st = await readWorkspaceState(page, 'demo-warehouse');
    const shipment = st.fulfillment.shipments.find(s => s.code !== 'SHP-2612-001' && s.state !== 'cancelled');
    if (!shipment) throw new Error('前置 B 未找到课程 1 创建的新出运单');
    const shipmentId = shipment.id;
    const shipmentCode = shipment.code;

    // 1. 登记工厂交运
    if (!shipment.factoryHandover) {
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.shipments.factoryHandover',
        payload: {
          id: shipmentId,
          at: handoverIso,
          evidence: '演示工厂已将 40 箱共 1200 件大衣交送洋山港指定仓库并取得进仓回执。',
        },
      });
    }

    // 2. 更新运输与船期信息
    await apiCommand(page, 'demo-warehouse', {
      type: 'fulfillment.shipments.updateTransport',
      payload: {
        id: shipmentId,
        booking: 'COSU6261288901',
        plannedDate: '2026-12-26',
        note: '洋山港海运拼箱订舱已确认，请按时截关放行。',
        transport: {
          vessel: 'COSCO HARMONY',
          voyage: 'V.2612E',
          etd: '2026-12-26',
          eta: '2027-01-24',
          forwarder: '演示国际货运代理',
          cutoff: '2026-12-24',
        },
      },
    });

    // 3. 确认可用电子印章并生成签发 PL & CI（幂等跳过已签发）
    const stAfter = await readWorkspaceState(page, 'demo-warehouse');
    const usableSeal = (stAfter.seals || []).find(s => s.active !== false && !s.revokedAt);
    const sealPayload = usableSeal ? { sealId: usableSeal.id, sealReason: '签发正式出口单证' } : {};

    const existingPl = stAfter.fulfillment.documents.find(d => d.shipmentId === shipmentId && d.type === 'PL' && d.status === 'issued');
    if (!existingPl) {
      const plGen = await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.documents.generate',
        payload: { shipmentId, type: 'PL' },
      });
      const plDocId = plGen.receipt.result.documentId || plGen.receipt.result.id;
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.documents.issue',
        payload: { id: plDocId, ...sealPayload },
      });
    }

    let ciInvoiceId = stAfter.fulfillment.documents.find(d => d.shipmentId === shipmentId && d.type === 'CI' && d.status === 'issued')?.invoiceId;
    if (!ciInvoiceId) {
      const ciGen = await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.documents.generate',
        payload: { shipmentId, orderId: 'SO-G-2026-018', type: 'CI', dueDate: '2027-01-25' },
      });
      const ciDocId = ciGen.receipt.result.documentId || ciGen.receipt.result.id;
      const ciIssue = await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.documents.issue',
        payload: { id: ciDocId, ...sealPayload },
      });
      ciInvoiceId = ciIssue.receipt.result.invoiceId;
    }

    // 4. 后勤标记完成单证准备，交回业务（若生产 QC 尚未覆盖全尺码则先补全全码尾检报告）
    const stReady = await readWorkspaceState(page, 'demo-warehouse');
    const curShp = stReady.fulfillment.shipments.find(s => s.id === shipmentId);
    const hasFullSizeQc = stReady.fulfillment.qcReports.some(
      r => r.result === 'pass' && (r.sizeChecks || []).length >= 4 && stReady.fulfillment.qcTasks.some(t => t.id === r.taskId && t.kind === 'production' && t.source?.productionId === 'PO-L-0418'),
    );
    if (!hasFullSizeQc) {
      const existingTask = stReady.fulfillment.qcTasks.find(t => t.kind === 'production' && t.source?.productionId === 'PO-L-0418');
      if (!existingTask) throw new Error('未找到 PO-L-0418 生产 QC 任务');
      await apiCommand(page, 'demo-qc', {
        type: 'fulfillment.qc.report',
        payload: {
          id: existingTask.id,
          domain: 'garment',
          location: '苏州工业园演示车间',
          result: 'pass',
          report: 'QC-DEMO-0418-FULLSIZE',
          opinion: '全尺码 S/M/L/XL 大货成品抽检全部合格，准予出运。',
          reviewedAt: new Date().toISOString(),
          measurements: [],
          fileIds: [],
          sizeChecks: [
            { size: 'S', inspected: 20, result: 'pass', evidence: 'S 码全项符合工艺单要求' },
            { size: 'M', inspected: 30, result: 'pass', evidence: 'M 码全项符合工艺单要求' },
            { size: 'L', inspected: 30, result: 'pass', evidence: 'L 码全项符合工艺单要求' },
            { size: 'XL', inspected: 20, result: 'pass', evidence: 'XL 码全项符合工艺单要求' },
          ],
        },
      });
    }
    if (curShp.state === 'preparing') {
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.shipments.ready',
        payload: { id: shipmentId },
      });
    }

    // 5. 业务员登记已向客户发送 CI/PL
    if (!curShp.documentsSentAt) {
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.shipments.sent',
        payload: {
          id: shipmentId,
          at: sentIso,
          channel: '邮件',
          recipient: 'ops@cedarcrown.demo',
          evidence: '已将盖章正式 CI 与 PL 发送给模拟客户采购负责人。',
        },
      });
    }

    // 6. 后勤建立未申报报关单草稿并生成申报商品项（课 3 直接打开核对、申报、放行、离港）
    const stPreDec = await readWorkspaceState(page, 'demo-warehouse');
    let customsId = stPreDec.fulfillment.customs.find(c => c.shipmentId === shipmentId)?.id;
    if (!customsId) {
      const decRes = await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.customs.save',
        payload: {
          shipmentId,
          status: 'draft',
          channel: 'general',
          declarationNo: '',
          broker: '演示国际报关行',
          hsCode: '6201400090',
          origin: '中国',
          tradeMode: '一般贸易',
          declaredAt: '',
          clearedAt: '',
          evidence: '',
          fileIds: [],
          note: '海运一般贸易出口，按 40 箱实货申报。',
        },
      });
      customsId = decRes.receipt.result.id;
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.customs.items',
        payload: { id: customsId },
      });
    }

    // 7. 读取新生成的待财务确认 CI 应收发票，由财务预先登记一笔同金额未核销银行到账（供课 4 核销）
    const stFin = await readWorkspaceState(page, 'demo-finance');
    const ciInvoice = stFin.invoices.find(inv => inv.id === ciInvoiceId);
    if (!ciInvoice) throw new Error('签发 CI 后未找到对应待确认应收发票');
    const receiptRef = `TT-2026-1219 ${ciInvoice.code} SO-G-2026-018`;
    if (!stFin.receipts.some(r => r.ref === receiptRef)) {
      await apiCommand(page, 'demo-finance', {
        type: 'finance.importReceipts',
        payload: {
          receipts: [
            {
              date: day,
              payer: 'CEDAR & CROWN LTD',
              amount: ciInvoice.amount,
              currency: ciInvoice.currency,
              ref: receiptRef,
            },
          ],
        },
      });
    }

    const stFinal = await readWorkspaceState(page, 'demo-warehouse');
    const customsRec = stFinal.fulfillment.customs.find(c => c.id === customsId);
    console.log(`✓ 前置 B 就绪（${shipmentCode} 已发客待离港 · 报关草稿 ${customsRec.code} · 待确认 CI ${ciInvoice.code} ${ciInvoice.amount} ${ciInvoice.currency} · 已登记对应银行到账）`);
    return { shipmentId, shipmentCode, customsId, customsCode: customsRec.code, ciInvoiceId, ciInvoiceCode: ciInvoice.code, ciAmount: ciInvoice.amount, ciCurrency: ciInvoice.currency, receiptRef };
  } finally {
    await page.close();
  }
}

async function runPart1(browser) {
  await preparePart1PreShipment(browser);

  // ═══ 课 1：shipment-handover-submit（业务员按票发起正式出运交接） ═══
  await captureLesson(browser, 'shipment-handover-submit', [
    {
      profile: 'demo-sales',
      target: p => nav(p, '订单履约', '货运管理'),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '新建出运', exact: true }),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main').getByLabel('来源条目 1', { exact: true }),
      act: async l => {
        const val = await l.evaluate(sel => {
          const opt = [...sel.options].find(o => o.text.includes('PO-L-0418'));
          if (!opt) throw new Error('下拉中找不到 PO-L-0418');
          return opt.value;
        });
        await l.selectOption(val);
      },
      value: 'SO-G-2026-018 · 双面羊毛城市大衣 · PO-L-0418',
    },
    {
      target: p => p.locator('main').getByLabel('本次计划数量'),
      act: l => l.fill('1200'),
      value: '1200',
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '下一步', exact: true }),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main').getByLabel('目的港', { exact: true }),
      act: l => l.selectOption('费利克斯托'),
      value: '费利克斯托',
    },
    {
      target: p => p.locator('main').getByLabel('计划出运日', { exact: true }),
      act: l => l.fill('2026-12-26'),
      value: '2026-12-26',
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '下一步', exact: true }),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main').getByRole('checkbox', { name: '拟发范围确认' }),
      act: l => l.check({ force: true }),
    },
    {
      target: p => p.locator('main').getByRole('checkbox', { name: '收货与贸易条款确认' }),
      act: l => l.check({ force: true }),
    },
    {
      target: p => p.locator('main').getByRole('checkbox', { name: '收款条件核对' }),
      act: l => l.check({ force: true }),
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '提交后勤', exact: true }),
      act: l => l.click(),
      afterMs: 1800,
    },
  ], {
    afterResult: async page => {
      // 点击新建的出运单行让右侧预览抽屉清晰展示「待物流接手」状态
      const row = page.locator('main [role=row]', { hasText: 'SHP-2612-002' }).first();
      if (await row.isVisible().catch(() => false)) {
        await row.click();
        await page.waitForTimeout(800);
      }
    },
  });

  // 读出新建出运单编号（如 SHP-2612-002）
  const probePage = await browser.newPage({ viewport: VIEWPORT });
  let newShpCode = 'SHP-2612-002';
  try {
    await probePage.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitAppReady(probePage);
    const st = await readWorkspaceState(probePage, 'demo-warehouse');
    const created = st.fulfillment.shipments.find(s => s.code !== 'SHP-2612-001' && s.state !== 'cancelled');
    if (created) newShpCode = created.code;
  } finally {
    await probePage.close();
  }

  // ═══ 课 2：logistics-shipment-accept-pack（后勤单证真实账号接手本票并分配装箱） ═══
  await captureLesson(browser, 'logistics-shipment-accept-pack', [
    {
      profile: 'demo-warehouse',
      target: p => nav(p, '订单履约', '货运管理'),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main [role=row]', { hasText: newShpCode }).first(),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '打开出运详情', exact: true }),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '接手本票', exact: true }),
      act: l => l.click(),
      afterMs: 1500,
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '分配装箱', exact: true }),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '按箱号段录入', exact: true }),
      act: l => l.click(),
    },
    {
      target: p => p.getByRole('dialog').last().getByLabel('每箱数量', { exact: true }),
      act: l => l.fill('30'),
      value: '30',
    },
    {
      target: p => p.getByRole('dialog').last().getByRole('button', { name: /按计划推算至 40/ }),
      act: l => l.click(),
    },
    {
      target: p => p.getByRole('dialog').last().getByLabel('每箱净重', { exact: true }),
      act: l => l.fill('18'),
      value: '18',
    },
    {
      target: p => p.getByRole('dialog').last().getByLabel('每箱毛重', { exact: true }),
      act: l => l.fill('20'),
      value: '20',
    },
    {
      target: p => p.getByRole('dialog').last().getByLabel('每箱体积', { exact: true }),
      act: l => l.fill('0.08'),
      value: '0.08',
    },
    {
      target: p => p.getByRole('dialog').last().getByRole('button', { name: '生成装箱行', exact: true }),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '保存装箱分配', exact: true }),
      act: l => l.click(),
      afterMs: 1800,
    },
  ]);

  await runPart1b(browser);
}

async function runPart1b(browser) {
  // ═══ 前置 B：推进单证签发、发客、建报关草稿与财务登记未核销银行到账 ═══
  const ctx = await prepareBeforeCustomsAndFinance(browser);

  // ═══ 课 3：logistics-customs-depart（后勤报关申报、海关放行与登记实际离港） ═══
  await captureLesson(browser, 'logistics-customs-depart', [
    {
      profile: 'demo-warehouse',
      target: p => nav(p, '订单履约', '外贸与报关'),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main [role=row]', { hasText: ctx.customsCode }).first(),
      act: l => l.click(),
    },
    {
      target: p => p.locator('[data-customs-detail]').getByRole('button', { name: '登记已申报', exact: true }),
      act: l => l.click(),
    },
    {
      target: p => p.getByRole('dialog').last().getByLabel('报关单号', { exact: true }),
      act: l => l.fill('2201202600001802'),
      value: '2201202600001802',
    },
    {
      target: p => p.getByRole('dialog').last().getByRole('button', { name: '登记已申报', exact: true }),
      act: l => l.click(),
      afterMs: 1500,
    },
    {
      target: p => p.locator('[data-customs-detail]').getByRole('button', { name: '登记海关放行', exact: true }),
      act: l => l.click(),
    },
    {
      target: p => p.getByRole('dialog').last().getByLabel('放行依据', { exact: true }),
      act: l => l.fill('上海洋山口岸海关已放行，收到电子放行通知单 REL-2612-1802。'),
      value: '上海洋山口岸海关已放行，收到电子放行通知单 REL-2612-1802。',
    },
    {
      target: p => p.getByRole('dialog').last().getByRole('button', { name: '登记放行', exact: true }),
      act: l => l.click(),
      afterMs: 1500,
    },
    {
      target: p => p.locator('[data-customs-detail]').getByRole('button', { name: ctx.shipmentCode, exact: true }).or(p.locator('[data-customs-detail]').getByText(ctx.shipmentCode, { exact: true })).first(),
      act: l => l.click(),
      afterMs: 1500,
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '打开出运详情', exact: true }),
      act: l => l.click(),
      afterMs: 1200,
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '登记实际离港', exact: true }),
      act: l => l.click(),
      afterMs: 1000,
    },
    {
      target: p => p.getByRole('dialog').last().getByLabel('实际离港 / 起飞依据', { exact: true }),
      act: l => l.fill('船名 COSCO HARMONY / V.2612E，提单号 COSU6261288901，货物已于上海洋山港装船开航离港。'),
      value: '船名 COSCO HARMONY / V.2612E，提单号 COSU6261288901，货物已于上海洋山港装船开航离港。',
    },
    {
      target: p => p.getByRole('dialog').last().getByRole('button', { name: '登记离港', exact: true }),
      act: l => l.click(),
      afterMs: 1800,
    },
  ]);

  await runPart1c(browser, ctx);
}

async function runPart1c(browser, ctxArg) {
  let ctx = ctxArg;
  if (!ctx) {
    const p = await browser.newPage({ viewport: VIEWPORT });
    try {
      await p.goto(BASE, { waitUntil: 'domcontentloaded' });
      await waitAppReady(p);
      const st = await readWorkspaceState(p, 'demo-finance');
      const ciInvoice = st.invoices.find(inv => inv.order === 'SO-G-2026-018' && !inv.voidedAt && inv.code.startsWith('CI-') && !inv.financeConfirmedAt);
      if (!ciInvoice) throw new Error('未找到 SO-G-2026-018 对应的 CI 应收发票');
      ctx = { ciInvoiceCode: ciInvoice.code, ciInvoiceId: ciInvoice.id };
    } finally {
      await p.close();
    }
  }

  // ═══ 课 4：finance-ci-confirm-reconcile（财务确认 CI 应收发票并核销客户到账） ═══
  await captureLesson(browser, 'finance-ci-confirm-reconcile', [
    {
      profile: 'demo-finance',
      target: p => p.locator('main').getByText(new RegExp(`${ctx.ciInvoiceCode}\\s*·\\s*发票待财务确认`)).first(),
      act: l => l.click(),
      afterMs: 1200,
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '确认应收', exact: true }),
      act: l => l.click(),
    },
    {
      target: p => p.getByRole('dialog').last().getByLabel('确认备注 / 依据', { exact: true }),
      act: l => l.fill('已核对商业发票原件、40 箱装箱明细与合同单价，确认应收入账。'),
      value: '已核对商业发票原件、40 箱装箱明细与合同单价，确认应收入账。',
    },
    {
      target: p => p.getByRole('dialog').last().getByRole('button', { name: '确认应收', exact: true }),
      act: l => l.click(),
      afterMs: 1500,
    },
    {
      target: p => nav(p, '财务与成本', '财务管理'),
      act: l => l.click(),
      afterMs: 1200,
    },
    {
      target: p => p.locator('main [role=row]', { hasText: ctx.ciInvoiceCode }).first(),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main [role=radio]', { hasText: ctx.ciInvoiceCode }).first(),
      act: l => l.click(),
    },
    {
      target: p => p.locator('main').getByRole('button', { name: '确认核销', exact: true }),
      act: l => l.click(),
      afterMs: 1800,
    },
  ], {
    afterResult: async page => {
      // 核销后切回刚核销完毕的这笔流水，让结果页直观展示「已核销 · 待核销金额 0.00」与核销记录
      const row = page.locator('main [role=row]', { hasText: ctx.ciInvoiceCode }).first();
      if (await row.isVisible().catch(() => false)) {
        await row.click();
        await page.waitForTimeout(800);
      }
    },
  });
}

/**
 * 启动第 5 课专用隔离组织架构全栈（完全临时 PostgreSQL 55439 + 主 API 8093 + Mist API 8092 + Vite 3022），
 * 仅服务本机回环、零触碰任何现有库，运行完毕在 finally 彻底停服并删除临时目录。
 */
async function withIsolatedOrgStack(fn) {
  const SYLWAY_ROOT = fs.existsSync(path.join(ROOT, 'node_modules/vite/package.json')) ? ROOT : '/Users/qinwengu/SYLWAY';
  const SERVER_ROOT = path.join(SYLWAY_ROOT, 'server');
  const PG_BIN = '/opt/homebrew/bin';
  const PG_PORT = 55439;
  const MIST_PORT = 8092;
  const MAIN_PORT = 8093;
  const WEB_PORT = 3022;
  const JWT_SECRET = 'w59c2-isolated-capture-jwt-secret-32bytes!!';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambook-w59c2-org-'));
  const pgData = path.join(tmpDir, 'pgdata');
  const pgLog = path.join(tmpDir, 'pg.log');
  const dbUrl = `postgresql://postgres@127.0.0.1:${PG_PORT}/bambook_w59c2`;
  let pgStarted = false;
  let apiChild = null;
  let viteServer = null;

  try {
    // 1. 初始化并启动隔离临时 PostgreSQL（端口 55439，仅回环与临时 socket）
    execFileSync(path.join(PG_BIN, 'initdb'), ['-D', pgData, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--no-locale'], { stdio: 'pipe' });
    execFileSync(path.join(PG_BIN, 'pg_ctl'), ['-D', pgData, '-l', pgLog, '-o', `-p ${PG_PORT} -k ${tmpDir} -h 127.0.0.1`, 'start'], { stdio: 'pipe' });
    pgStarted = true;
    execFileSync(path.join(PG_BIN, 'createdb'), ['-h', '127.0.0.1', '-p', String(PG_PORT), '-U', 'postgres', 'bambook_w59c2'], { stdio: 'pipe' });

    // 2. 使用 Prisma db push 同步当前 schema 到隔离库
    const serverReq = createRequire(path.join(SERVER_ROOT, 'package.json'));
    const prismaCli = serverReq.resolve('prisma/build/index.js');
    const tsxCli = serverReq.resolve('tsx/cli');
    execFileSync(process.execPath, [prismaCli, 'db', 'push', '--skip-generate', '--accept-data-loss'], {
      cwd: SERVER_ROOT,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: 'pipe',
    });

    // 3. 启动隔离主 API + Mist 服务并预置纯演示公司与员工
    const bootCode = `
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import { PrismaClient } from '@prisma/client';
import { createCompany, companyRoleId } from './src/platform/companyProvisioning';
import { SYSTEM_ROLE_IDS } from './src/_shared/rolePermissionMatrix';
import { createMistServer } from './src/mist/server';
import { createAuthRouter } from './src/auth/route';
import { createAdminRouter } from './src/admin/route';
import { createHRRouter } from './src/hr/route';
import { createSupplierApprovalAuthorityRouter } from './src/procurement/supplierApprovalAuthorityRoute';
import { createAccountStatusGuard } from './src/auth/accountStatusGuard';
import { createCurrentSessionGuard } from './src/auth/currentSessionRevocation';
import { createAuthorizationSnapshotGuard } from './src/auth/authorizationSnapshotGuard';
import { createEmailService } from './src/auth/email';
import { createDbVerificationStore } from './src/auth/verificationDb';
import { installAuditCompanyStamp } from './src/audit/auditCompanyStamp';
import { globalErrorHandler } from './src/lib/asyncHandler';

const dbUrl = ${JSON.stringify(dbUrl)};
const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
installAuditCompanyStamp(prisma as any);

async function seedDemoCompany() {
  const pwAdmin = await bcrypt.hash('DemoAdmin2026!', 10);
  const pwStaff = await bcrypt.hash('DemoStaff2026!', 10);
  const adminId = 'user-demo-admin';
  const mgrId = 'user-demo-mgr';
  const finId = 'user-demo-fin';
  const logId = 'user-demo-log';

  await prisma.userAccount.create({
    data: { id: adminId, displayName: '林知行', email: 'admin@demo-trade.test', passwordHash: pwAdmin, status: 'active' },
  });
  const { company } = await createCompany(prisma as any, {
    slug: 'demo-trade-w59c2',
    name: '模拟演示外贸有限公司',
    legalName: '模拟演示外贸有限公司',
    englishName: 'Demo Textile Trading Co., Ltd.',
    seatLimit: 30,
    plan: 'standard',
    ownerUserId: adminId,
    ownerJobTitle: '总经理',
  });
  const rootDeptId = 'dept-company@' + company.id;

  const deptGarment = await prisma.department.create({
    data: {
      id: 'dept-garment-1',
      companyId: company.id,
      name: '成衣一部',
      parentId: rootDeptId,
      status: 'active',
      metadata: { businessAttributes: ['garment_business'] },
    },
  });
  const deptFabric = await prisma.department.create({
    data: {
      id: 'dept-fabric-2',
      companyId: company.id,
      name: '面料二部',
      parentId: rootDeptId,
      status: 'active',
      metadata: { businessAttributes: ['fabric_business'] },
    },
  });
  const deptShared = await prisma.department.create({
    data: {
      id: 'dept-shared-3',
      companyId: company.id,
      name: '财务储运部',
      parentId: rootDeptId,
      status: 'active',
      metadata: { businessAttributes: ['finance', 'logistics'] },
    },
  });

  await prisma.userAccount.update({ where: { id: adminId }, data: { primaryDeptId: rootDeptId } });
  await prisma.userRole.create({
    data: { id: crypto.randomUUID(), userId: adminId, roleId: companyRoleId(SYSTEM_ROLE_IDS.SUPER_ADMIN, company.id), departmentId: rootDeptId },
  });

  const staff = [
    { id: mgrId, name: '测试业务主管', email: 'manager@demo-trade.test', deptId: deptGarment.id, role: SYSTEM_ROLE_IDS.SALES, jobTitle: '业务主管' },
    { id: finId, name: '测试财务', email: 'finance@demo-trade.test', deptId: deptShared.id, role: SYSTEM_ROLE_IDS.FINANCE, jobTitle: '财务' },
    { id: logId, name: '测试后勤', email: 'logistics@demo-trade.test', deptId: deptShared.id, role: SYSTEM_ROLE_IDS.LOGISTICS, jobTitle: '后勤单证' },
  ];
  for (const s of staff) {
    await prisma.userAccount.create({
      data: { id: s.id, displayName: s.name, email: s.email, passwordHash: pwStaff, status: 'active', primaryDeptId: s.deptId },
    });
    await prisma.companyMember.create({
      data: { id: crypto.randomUUID(), companyId: company.id, userId: s.id, status: 'active', jobTitle: s.jobTitle, joinedAt: new Date() },
    });
    await prisma.userRole.create({
      data: { id: crypto.randomUUID(), userId: s.id, roleId: companyRoleId(s.role, company.id), departmentId: s.deptId },
    });
  }
  await prisma.department.update({ where: { id: deptGarment.id }, data: { headId: mgrId } });
  await prisma.team.create({
    data: { id: 'team-garment-a', name: '北美客户组', description: '成衣一部主力外贸协作组', departmentId: deptGarment.id, status: 'active' },
  });
}

(async () => {
await seedDemoCompany();

// 主 API (8093)
const mainApp = express();
mainApp.use(cors({ origin: true, credentials: true }));
mainApp.use(express.json({ limit: '4mb' }));
mainApp.use(cookieParser());
mainApp.use(createAccountStatusGuard(prisma));
mainApp.use('/api', createCurrentSessionGuard(prisma));
mainApp.use('/api', createAuthorizationSnapshotGuard({ prisma, apiKeys: new Set(), apiKeyActors: new Map() }));
const emailSvc = createEmailService();
const verifyStore = createDbVerificationStore({ prisma });
mainApp.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'w59c2-main-api' }));
mainApp.use('/api/auth', createAuthRouter({ prisma, email: emailSvc, verification: verifyStore, requireEmailVerification: false, registerRateLimit: false }));
mainApp.use('/api/admin', createAdminRouter({ prisma, email: emailSvc, requireAuth: true, apiKeys: new Set() }));
mainApp.use('/api/hr', createHRRouter({ prisma, requireAuth: true, apiKeys: new Set() }));
mainApp.use('/api/v1/procurement/contracts/approval-authority', createSupplierApprovalAuthorityRouter({ prisma, requireAuth: true, apiKeys: new Set() }));
mainApp.use(globalErrorHandler);

// Mist Workspace API (8092)
const mistApp = createMistServer(prisma, { host: '127.0.0.1' });

const sMain = mainApp.listen(${MAIN_PORT}, '127.0.0.1', () => console.log('[w59c2-main] ready'));
const sMist = mistApp.listen(${MIST_PORT}, '127.0.0.1', () => console.log('[w59c2-mist] ready'));
const stop = async () => {
  sMain.close();
  sMist.close();
  await prisma.$disconnect().catch(() => {});
  process.exit(0);
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
})().catch(e => { console.error(e); process.exit(1); });
`;
    apiChild = spawn(process.execPath, [tsxCli, '-e', bootCode], {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        DATABASE_URL: dbUrl,
        JWT_SECRET,
        MIST_LOCAL_WORKSPACE: '0',
        MIST_HOST: '127.0.0.1',
        MIST_PORT: String(MIST_PORT),
        MIST_FILES_DIR: path.join(tmpDir, 'files'),
        MIST_MAIL_CREDENTIAL_DIR: path.join(tmpDir, 'mail'),
        BAMBOOK_AI_SUBSCRIPTION_DIR: path.join(tmpDir, 'ai'),
        BAMBOOK_MARKET_DIR: path.join(tmpDir, 'market'),
        MIST_MAIL_RECEIVER_ENABLED: '0',
        MIST_PLATFORM_AGENT_ENABLED: '0',
      },
      stdio: 'inherit',
    });

    for (let i = 0; i < 80; i++) {
      try {
        const [r1, r2] = await Promise.all([
          fetch(`http://127.0.0.1:${MAIN_PORT}/api/health`),
          fetch(`http://127.0.0.1:${MIST_PORT}/api/health`),
        ]);
        if (r1.ok && r2.ok) break;
      } catch {}
      if (i === 79) throw new Error('隔离组织架构 API 启动超时');
      await new Promise(r => setTimeout(r, 300));
    }

    const prevCwd = process.cwd();
    process.chdir(SYLWAY_ROOT);
    try {
      const { createServer } = await import(path.join(SYLWAY_ROOT, 'node_modules/vite/dist/node/index.js'));
      viteServer = await createServer({
        root: SYLWAY_ROOT,
        configFile: path.join(SYLWAY_ROOT, 'vite.mist.config.ts'),
        server: {
          host: '127.0.0.1',
          port: WEB_PORT,
          strictPort: true,
          proxy: {
            '/api/mist': { target: `http://127.0.0.1:${MIST_PORT}`, changeOrigin: true, ws: true },
            '/api': { target: `http://127.0.0.1:${MAIN_PORT}`, changeOrigin: true },
          },
        },
        define: {
          'import.meta.env.VITE_MIST_REFERENCE': JSON.stringify('false'),
          'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api'),
        },
      });
      await viteServer.listen();
      console.log(`[w59c2-org-web] ready on http://127.0.0.1:${WEB_PORT}`);

      await fn(`http://127.0.0.1:${WEB_PORT}`);
    } finally {
      process.chdir(prevCwd);
    }
  } finally {
    try { await viteServer?.close(); } catch {}
    try { apiChild?.kill('SIGTERM'); } catch {}
    await new Promise(r => setTimeout(r, 400));
    if (pgStarted) {
      try {
        execFileSync(path.join(PG_BIN, 'pg_ctl'), ['-D', pgData, '-m', 'fast', 'stop'], { stdio: 'pipe' });
      } catch {}
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    console.log('✓ 隔离组织架构栈与临时 PostgreSQL 已彻底关闭并清理');
  }
}

/** 课 5：admin-org-accounts-auth（总经理/管理员搭建部门小组、新建员工账号并配置审批资格） */
async function runPart2(browser) {
  await withIsolatedOrgStack(async orgBase => {
    await captureLesson(browser, 'admin-org-accounts-auth', [
      {
        target: p => nav(p, '管理', '人事管理'),
        act: l => l.click(),
        afterMs: 1200,
      },
      {
        target: p => p.locator('main [role=row]', { hasText: '面料二部' }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('button', { name: '新建小组', exact: true }),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/小组名称/),
        act: l => l.fill('欧洲客户组'),
        value: '欧洲客户组',
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '保存', exact: true }),
        act: l => l.click(),
        afterMs: 1400,
      },
      {
        before: async p => {
          await p.keyboard.press('Escape');
          await p.waitForTimeout(500);
        },
        target: p => nav(p, '管理', '公司管理'),
        act: l => l.click(),
        afterMs: 1400,
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '新建账号', exact: true }),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel('姓名', { exact: true }),
        act: l => l.fill('测试业务员'),
        value: '测试业务员',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel('登录邮箱', { exact: true }),
        act: l => l.fill('sales.demo@demo-trade.test'),
        value: 'sales.demo@demo-trade.test',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel('初始密码', { exact: true }),
        act: l => l.fill('DemoSales2026!'),
        value: 'DemoSales2026!',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel('岗位', { exact: true }),
        act: async l => {
          const val = await l.evaluate(sel => {
            const opt = [...sel.options].find(o => o.text.includes('业务员') && !o.text.includes('历史'));
            if (!opt) throw new Error('找不到标准业务员岗位选项');
            return opt.value;
          });
          await l.selectOption(val);
        },
        value: '业务线 · 业务员',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel('任职部门', { exact: true }),
        act: async l => {
          const val = await l.evaluate(sel => {
            const opt = [...sel.options].find(o => o.text.includes('面料二部'));
            if (!opt) throw new Error('找不到面料二部选项');
            return opt.value;
          });
          await l.selectOption(val);
        },
        value: '面料二部',
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('checkbox', { name: '欧洲客户组' }),
        act: l => l.check({ force: true }),
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '创建账号', exact: true }),
        act: l => l.click(),
        afterMs: 1600,
      },
      {
        before: async p => {
          await p.keyboard.press('Escape');
          await p.waitForTimeout(500);
        },
        target: p => p.locator('main').getByRole('button', { name: '审批资格', exact: true }),
        act: l => l.click(),
        afterMs: 1200,
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '调整面料订单审批人', exact: true }),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('group', { name: '面料订单审批人' }).getByRole('checkbox', { name: '测试业务主管' }),
        act: l => l.check({ force: true }),
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '保存', exact: true }),
        act: l => l.click(),
        afterMs: 1600,
      },
    ], {
      initPage: async page => {
        await page.goto(orgBase, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(1500);
        // 使用真实总经理/管理员账号完成标准登录流程（不入课帧，录课从登录后的工作台开始）
        await page.getByLabel('工作邮箱').fill('admin@demo-trade.test');
        await page.getByPlaceholder('输入密码').fill('DemoAdmin2026!');
        await page.getByRole('button', { name: '登录', exact: true }).click();
        await waitAppReady(page);
      },
    });
  });
}

const mode = process.argv[2] || 'part1';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(executablePath ? { executablePath } : {});
try {
  if (mode === 'part1') {
    await runPart1(browser);
  } else if (mode === 'part1b') {
    await runPart1b(browser);
  } else if (mode === 'part1c') {
    await runPart1c(browser);
  } else if (mode === 'part2' || mode === 'admin-org-accounts-auth') {
    await runPart2(browser);
  } else {
    throw new Error(`未知采集批次：${mode}`);
  }
} finally {
  await browser.close();
}
