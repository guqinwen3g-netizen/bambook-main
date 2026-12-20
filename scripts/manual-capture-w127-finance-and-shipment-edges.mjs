#!/usr/bin/env node
/**
 * Wave 127 实机交互教学课独立采集脚本（MEGA L105 · 五合一）：
 * finance-and-shipment-edges — 【财务/业务员/后勤】收付冲正、费用转应付、未离港取消出运与逾期跳转
 *
 * 覆盖 wiki/matrix/coverage.json 中的 5 个未覆盖任务：
 *   1. order-overdue-jump   （订单页切换面料/成衣核对逾期收款统计卡，跳转财务逾期未结发票列表）
 *   2. receivable-reverse   （收汇核销冲回 finance.allocation.reverse 与付款凭证冲回 finance.payment.reverse）
 *   3. payable-reverse      （应付分配冲回 payable.allocation.reverse、付款冲回 payable.payment.reverse、结算冲回 payable.settlement.reverse）
 *   4. expense              （费用台账登记费用 cost.expense.register、转应付核对到期日 cost.expense.payable、作废留痕 cost.expense.void）
 *   5. shipment-cancel      （取消未离港出运：展示订舱号与已签发 CI/PL 阻断 → 后勤作废单据并清空订舱 → 业务发起人成功取消 fulfillment.shipments.cancel）
 *
 * 隔离与安全保证：
 *   - 严禁碰 :3001、:8082 与 :5432；通过 os.tmpdir() 独立临时目录启动 createMistLocalRuntime
 *   - 随机空闲高端口启动后端 HTTP 与 Vite 前端代理，结束后全部停止并删除临时目录
 *   - 全部使用纯虚构公司/供应商/业务单据与本地模拟身份，零真实数据与零开发元术语
 */
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resolvePackageJson = () => {
  const local = path.join(ROOT, 'package.json');
  if (fs.existsSync(path.join(ROOT, 'node_modules/playwright/package.json'))) return local;
  try {
    const commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const primaryPkg = path.resolve(ROOT, commonDir, '..', 'package.json');
    if (fs.existsSync(primaryPkg)) return primaryPkg;
  } catch { /* fallback */ }
  return local;
};
const require = createRequire(resolvePackageJson());
const { chromium } = require('playwright');

const LESSON_DIR = 'finance-and-shipment-edges';
const VIEWPORT = { width: 1440, height: 900 };

// 纯虚构业务参数（零真实客户/供应商/员工名，零开发元术语）
const FORWARDER_NAME = '东海国际货代';
const EXPENSE_AMOUNT = '1860.00';
const EXPENSE_REF = 'DH-2612-008';
const EXPENSE_DUE = '2027-01-31';
const EXPENSE_NOTE = '起运港港杂与报关代垫';
const DUP_EXPENSE_REF = 'BK-2612-009';
const DUP_EXPENSE_AMOUNT = '120.00';
const DUP_VOID_REASON = '银行手续费重复登记，保留原记录作废';

const RECEIVABLE_ALLOC_REV_REASON = '错核至其他客户发票，冲回后重新核销';
const RECEIVABLE_PAY_REV_REASON = '重复登记付款凭证，保留原记录冲回';
const PAYABLE_ALLOC_REV_REASON = '错分配至本张票据，冲回后重新核销';
const PAYABLE_PAY_REV_REASON = '银行退票未实际出账，保留原付款并冲回';
const PAYABLE_SETTLE_REV_REASON = '数量口径需重新核对，冲回后释放收货记录';

const CANCEL_BOOKING_NO = 'XHBL 8820 1146';
const CANCEL_DOC_VOID_CI_REASON = '客户调整船期，作废本票商业发票';
const CANCEL_DOC_VOID_PL_REASON = '客户调整船期，作废本票装箱单';
const CANCEL_BOOKING_CLEAR_NOTE = '已通知货代退订舱位，清空订舱号';
const CANCEL_SHIPMENT_REASON = '客户调整船期，取消本次出运后重新排单';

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
    if (dirty) throw new Error('应用源码存在未提交改动，拒绝登记不准确的版本号：\n' + dirty);
  }
  return git(['rev-parse', 'HEAD']);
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

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('无法获取空闲端口'))));
    });
  });
}

async function waitHttpOk(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`服务启动超时：${url}`);
}

async function startIsolatedBackend(tmpDir) {
  const backendPort = await getFreePort();
  const dataDir = path.join(tmpDir, 'mist-local');
  fs.mkdirSync(dataDir, { recursive: true });
  const runnerPath = path.join(tmpDir, 'start-backend.ts');
  fs.writeFileSync(
    runnerPath,
    `
import http from 'node:http';
import { createMistLocalRuntime } from ${JSON.stringify(path.join(ROOT, 'server/src/mist/local.ts'))};
import { createMistServer } from ${JSON.stringify(path.join(ROOT, 'server/src/mist/server.ts'))};
const local = createMistLocalRuntime({ directory: process.env.MIST_ISOLATED_DATA_DIR! });
const app = createMistServer(undefined, { local, host: '127.0.0.1' });
const srv = http.createServer(app);
srv.listen(Number(process.env.MIST_ISOLATED_PORT), '127.0.0.1', () => {
  console.log('ISOLATED_BACKEND_READY ' + process.env.MIST_ISOLATED_PORT);
});
const stop = () => srv.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
`,
  );
  const child = spawn(
    path.join(ROOT, 'server/node_modules/.bin/tsx'),
    [runnerPath],
    {
      cwd: path.join(ROOT, 'server'),
      env: {
        ...process.env,
        MIST_LOCAL_WORKSPACE: '1',
        MIST_LOCAL_FSYNC: '0',
        MIST_HOST: '127.0.0.1',
        MIST_PORT: String(backendPort),
        MIST_ISOLATED_DATA_DIR: dataDir,
        MIST_ISOLATED_PORT: String(backendPort),
        NODE_ENV: 'development',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString(); });
  child.stdout.on('data', d => {
    const s = d.toString();
    if (process.env.DEBUG_BACKEND) process.stdout.write(s);
  });
  try {
    await waitHttpOk(`http://127.0.0.1:${backendPort}/api/health`, 45000);
  } catch (err) {
    child.kill('SIGTERM');
    throw new Error(`独立本地后端启动失败：${err.message}\n${stderr}`);
  }
  return { backendPort, dataDir, child };
}

async function startIsolatedFrontend(tmpDir, backendPort) {
  const frontendPort = await getFreePort();
  process.env.MIST_LOCAL_API_PORT = String(backendPort);
  process.env.MIST_LOCAL_API_ORIGIN = `http://127.0.0.1:${backendPort}`;
  const { createServer } = await import('vite');
  const server = await createServer({
    root: ROOT,
    configFile: path.join(ROOT, 'vite.mist.config.ts'),
    cacheDir: path.join(tmpDir, 'vite-cache'),
    logLevel: 'error',
    optimizeDeps: { entries: ['index.html'] },
    server: {
      port: frontendPort,
      host: '127.0.0.1',
      strictPort: true,
      watch: null,
      proxy: {
        '/api/mist': {
          target: `http://127.0.0.1:${backendPort}`,
          changeOrigin: true,
          ws: true,
        },
        '/api': {
          target: `http://127.0.0.1:${backendPort}`,
          changeOrigin: true,
        },
      },
    },
  });
  await server.listen();
  return { frontendPort, base: `http://127.0.0.1:${frontendPort}`, server };
}

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 });
  await page.locator('.bds-auth-entrance, .bds-auth-entrance-anchor').first().waitFor({ state: 'hidden', timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(450);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const main = document.querySelector('main');
      const hasText = !!main && (main.textContent || '').trim().length > 15;
      const backdrop = !!document.querySelector('.bds-auth-entrance');
      return hasSkel || !hasText || backdrop;
    });
    if (!busy) break;
    await page.waitForTimeout(200);
  }
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(400);
}

async function switchLocalProfile(page, base, profileId, targetPath = '/') {
  if (!page.url().startsWith(base)) {
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  }
  const res = await page.evaluate(async pid => {
    const check = await fetch('/api/mist/session');
    const current = await check.json().catch(() => null);
    if (!check.ok || current?.mode !== 'local') {
      return { ok: false, stage: 'session', status: check.status, body: current };
    }
    const r = await fetch('/api/mist/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: pid }),
    });
    const body = await r.json().catch(() => null);
    if (!r.ok || body?.mode !== 'local') {
      return { ok: false, stage: 'switch', status: r.status, body };
    }
    return { ok: true, mode: body.mode, user: body.user };
  }, profileId);
  if (!res.ok) throw new Error(`切换本地身份 ${profileId} 失败：${JSON.stringify(res)}`);
  await page.goto(`${base}${targetPath}`, { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
  return res.user;
}

async function readWorkspaceDetail(page) {
  return await page.evaluate(async () => {
    const r = await fetch('/api/mist/workspaces/default');
    const data = await r.json();
    if (!r.ok) throw new Error(`读取工作区失败：${r.status} ${JSON.stringify(data)}`);
    return data.workspace;
  });
}

const FIXTURE_SIGNATURE = {
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="52.0 40.0 120.5 64.0" width="120.5" height="64.0" fill="none" stroke="#0E1A21" stroke-linecap="round" stroke-linejoin="round"><path d="M60.0 90.0Q72.4 60.2 88.1 75.3" stroke-width="2.70"/><path d="M88.1 75.3Q104.0 90.5 120.6 66.0" stroke-width="1.94"/><circle cx="160.5" cy="56.0" r="1.35" fill="#0E1A21"/></svg>',
};

async function postCommandRaw(page, wsId, expectedRevision, command, extra = {}) {
  return await page.evaluate(async ({ wsId, expectedRevision, command, requestId, extra }) => {
    const r = await fetch(`/api/mist/workspaces/${encodeURIComponent(wsId)}/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId, expectedRevision, command, ...extra }),
    });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, ok: r.ok, data };
  }, { wsId, expectedRevision, command, requestId: randomUUID(), extra });
}

async function mustRun(page, command, label, extra = {}) {
  const ws = await readWorkspaceDetail(page);
  const res = await postCommandRaw(page, ws.id, ws.revision, command, extra);
  if (!res.ok) throw new Error(`${label} 失败 (${res.status})：${JSON.stringify(res.data)}`);
  return res.data;
}

async function uploadPdf(page, filename) {
  return await page.evaluate(async name => {
    const wsRes = await fetch('/api/mist/workspaces/default');
    const ws = (await wsRes.json()).workspace;
    const pdf = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n';
    const fd = new FormData();
    fd.append('requestId', crypto.randomUUID());
    fd.append('expectedRevision', String(ws.revision));
    fd.append('file', new Blob([pdf], { type: 'application/pdf' }), name);
    const r = await fetch(`/api/mist/workspaces/${encodeURIComponent(ws.id)}/files`, { method: 'POST', body: fd });
    const data = await r.json();
    if (!r.ok) throw new Error(`上传附件 ${name} 失败 (${r.status})：${JSON.stringify(data)}`);
    return data.receipt?.result?.fileId || data.receipt?.result?.id;
  }, filename);
}

async function runAs(page, base, profileId, fn) {
  await switchLocalProfile(page, base, profileId, '/');
  return await fn();
}

function assertRejected(res, expectedSubstring, label) {
  if (res.ok) throw new Error(`${label} 预期被拒绝，但竟然成功了`);
  const text = JSON.stringify(res.data || {});
  if (expectedSubstring && !text.includes(expectedSubstring)) {
    throw new Error(`${label} 拒绝信息不匹配：期望包含「${expectedSubstring}」，实际 ${res.status} ${text}`);
  }
  return { status: res.status, code: res.data?.error?.code || res.data?.code || '', message: res.data?.error?.message || res.data?.message || '' };
}

function clampTarget(box, label) {
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`目标框无效：${label} => ${JSON.stringify(box)}`);
  }
  const x = Math.max(0, Math.min(VIEWPORT.width - 10, box.x));
  const y = Math.max(0, Math.min(VIEWPORT.height - 10, box.y));
  const width = Math.max(10, Math.min(VIEWPORT.width - x, box.width));
  const height = Math.max(10, Math.min(VIEWPORT.height - y, box.height));
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

async function waitToastGone(page) {
  await page.locator('.mist-toast, [role="status"].mist-toast').first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(160);
}

async function checkFloatingOverlap(page, box, label) {
  const hit = await page.evaluate(b => {
    const floaters = [...document.querySelectorAll('.mist-toast, .mist-popover, .mist-fab')].filter(el => {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.1) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    for (const el of floaters) {
      const r = el.getBoundingClientRect();
      const ox = Math.max(0, Math.min(b.x + b.width, r.right) - Math.max(b.x, r.left));
      const oy = Math.max(0, Math.min(b.y + b.height, r.bottom) - Math.max(b.y, r.top));
      if (ox * oy > 60) return { text: (el.textContent || '').trim().slice(0, 60), rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
    }
    return null;
  }, box);
  if (hit) throw new Error(`浮标遮挡高亮目标「${label}」：${JSON.stringify(hit)}`);
}

async function waitForHitTarget(target) {
  await target.first().waitFor({ state: 'visible', timeout: 15000 });
  await target.first().scrollIntoViewIfNeeded().catch(() => {});
  await new Promise(r => setTimeout(r, 180));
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
    const sample = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let minL = 255, maxL = 0;
    const step = Math.max(400, Math.floor(sample.length / 4000) * 4);
    for (let i = 0; i < sample.length; i += step) {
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
  const buf = Buffer.from(webp, 'base64');
  fs.writeFileSync(file + '.webp', buf);
  if (blank) throw new Error(`截图疑似纯色空白帧（阻断）：${file}.webp (minL=${minL}, maxL=${maxL})`);
  if (buf.length < 8192) throw new Error(`截图异常过小（阻断）：${file}.webp (${buf.length} bytes)`);
}

async function runStep(page, out, frames, index, label, locatorFn, actFn, options = {}) {
  const target = (await locatorFn(page)).first();
  if (options.scrollTop) {
    await target.waitFor({ state: 'visible', timeout: 15000 });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      document.querySelectorAll('main, .mist-main, .mist-content, .mist-scroll').forEach(el => { el.scrollTop = 0; });
    });
    await page.waitForTimeout(240);
  } else if (options.noScroll) {
    await target.waitFor({ state: 'visible', timeout: 15000 });
    await page.waitForTimeout(180);
  } else {
    await waitForHitTarget(target);
  }
  await page.mouse.move(0, 0);
  await waitToastGone(page);
  await page.waitForTimeout(220);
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

async function setInputValue(locator, value) {
  await locator.click();
  await locator.fill(value);
}

async function ensurePayablesFixture(page, base) {
  // 1) 使用 CG-G-2612-001 (宝泰辅料, 6600 粒 @ 0.08 = CNY 528.00) 构建：已确认结算 → 票据 → 核实收款账户 → 付款申请 → 审批 → 实付并分配
  // 2) 使用 CG-F-2612-001 (华盛毛纺, 2380 米 @ 46.5 = CNY 110670.00) 构建：已确认结算（无关联票据，可直接展示冲回结算）
  let ws = await readWorkspaceDetail(page);
  const st = ws.state;
  const poG = st.fulfillment.purchases.find(p => p.code === 'CG-G-2612-001');
  const poF = st.fulfillment.purchases.find(p => p.code === 'CG-F-2612-001');
  if (!poG || !poF) throw new Error('种子采购单缺失：CG-G-2612-001 / CG-F-2612-001');
  const recG = st.fulfillment.receipts.find(r => r.purchaseId === poG.id);
  const recF = st.fulfillment.receipts.find(r => r.purchaseId === poF.id);
  if (!recG || !recF) throw new Error('种子收货记录缺失');

  // 沈禾 (demo-buyer) 提交两笔结算单 + 为东海国际货代建档
  let settleGId = '';
  let settleFId = '';
  let forwarderId = '';
  let billGId = '';
  let reqGId = '';
  let payGId = '';
  await runAs(page, base, 'demo-buyer', async () => {
    const rG = await mustRun(page, {
      type: 'payable.settlement.submit',
      payload: { purchaseId: poG.id, receiptIds: [recG.id], final: true, note: '辅料到货验收完毕，申请结算' },
    }, '提交 CG-G-2612-001 结算');
    settleGId = rG.receipt.result.id;

    const rF = await mustRun(page, {
      type: 'payable.settlement.submit',
      payload: { purchaseId: poF.id, receiptIds: [recF.id], final: true, note: '双面呢验收 2,380 米，申请结算' },
    }, '提交 CG-F-2612-001 结算');
    settleFId = rF.receipt.result.id;

    // 建档纯虚构货代供应商「东海国际货代」用于费用转应付
    const wsNow = await readWorkspaceDetail(page);
    const existingFwd = (wsNow.state.market?.suppliers || []).find(s => s.name === FORWARDER_NAME);
    if (existingFwd) {
      forwarderId = existingFwd.id;
    } else {
      const fwdRes = await mustRun(page, {
        type: 'market.supplier.save',
        payload: {
          input: {
            name: FORWARDER_NAME,
            type: '服务商',
            country: '中国',
            address: '上海市虹口区北外滩路 88 号',
            capabilities: '国际海运与报关服务',
            capacity: 0,
            capacityUnit: '',
            leadDays: 0,
            status: 'active',
          },
        },
      }, '建档东海国际货代');
      forwarderId = fwdRes.receipt.result.id;
    }
  });

  // 财务确认两笔结算 + 登记宝泰辅料票据 + 登记并核实收款账户 + 提交付款申请
  await runAs(page, base, 'demo-finance', async () => {
    await mustRun(page, { type: 'payable.settlement.confirm', payload: { id: settleGId, prepaymentApplied: 0, note: '核对到货数量与单价无误' } }, '确认 CG-G-2612-001 结算', { signature: FIXTURE_SIGNATURE });
    await mustRun(page, { type: 'payable.settlement.confirm', payload: { id: settleFId, prepaymentApplied: 0, note: '核对 2,380 米验收单无误' } }, '确认 CG-F-2612-001 结算', { signature: FIXTURE_SIGNATURE });

    const billRes = await mustRun(page, {
      type: 'payable.bill.register',
      payload: {
        invoiceType: 'vat-general',
        supplierId: poG.supplierId,
        invoiceNo: '33002642 08812015',
        invoiceDate: '2026-12-18',
        currency: 'CNY',
        amount: 528,
        taxAmount: 0,
        taxRate: '0%',
        lines: [{ purchaseId: poG.id, settlementId: settleGId, amount: 528 }],
        due: '2027-01-18',
        dueBasis: '月结 30 天',
        fileIds: [],
        note: '辅料结算票据',
      },
    }, '登记宝泰辅料应付票据');
    billGId = billRes.receipt.result.id;

    // 登记并核实供应商收款账户
    await mustRun(page, {
      type: 'market.supplier.bank.save',
      payload: {
        supplierId: poG.supplierId,
        currency: 'CNY',
        accountName: '宝泰辅料有限公司',
        bankName: '招商银行嘉兴分行',
        accountNo: '5739000012345678',
        verification: '已电话核实开户行与账号',
      },
    }, '登记并核实宝泰辅料收款账户');

    const reqRes = await mustRun(page, {
      type: 'payable.request.submit',
      payload: {
        purpose: 'bill',
        supplierId: poG.supplierId,
        currency: 'CNY',
        lines: [{ billId: billGId, amount: 528 }],
        reason: '辅料货款结算付款',
        fileIds: [],
      },
    }, '提交付款申请');
    reqGId = reqRes.receipt.result.id;
  });

  // 逐级审批付款申请（周敏 & 若需二级加签则陆衡）
  for (const approver of ['demo-reviewer', 'demo-admin']) {
    const wsCheck = await readWorkspaceDetail(page);
    const reqObj = wsCheck.state.payables.requests.find(r => r.id === reqGId);
    if (!reqObj || reqObj.state === 'approved') break;
    const needed = (reqObj.reviewerIds || []).includes(approver) || (reqObj.approvals || []).every(a => a.actorId !== approver);
    if (!needed) continue;
    await runAs(page, base, approver, async () => {
      const wsCur = await readWorkspaceDetail(page);
      const curReq = wsCur.state.payables.requests.find(r => r.id === reqGId);
      if (curReq?.state === 'pending') {
        const res = await postCommandRaw(page, wsCur.id, wsCur.revision, {
          type: 'payable.request.decide',
          payload: { id: reqGId, decision: 'approved', note: '核对票据无误，同意付款' },
        }, { signature: FIXTURE_SIGNATURE });
        if (!res.ok && !JSON.stringify(res.data).includes('已审批') && !JSON.stringify(res.data).includes('无须')) {
          console.log(`[info] approver ${approver} decide skipped:`, res.status, res.data?.error?.message);
        }
      }
    });
  }

  // 财务登记实付并分配到 billGId
  await runAs(page, base, 'demo-finance', async () => {
    const wsCur = await readWorkspaceDetail(page);
    const curReq = wsCur.state.payables.requests.find(r => r.id === reqGId);
    if (curReq?.state !== 'approved') {
      throw new Error(`付款申请未进入 approved 状态：${JSON.stringify(curReq)}`);
    }
    const payRes = await mustRun(page, {
      type: 'payable.payment.register',
      payload: {
        requestId: reqGId,
        date: shanghaiToday(),
        currency: 'CNY',
        amount: 528,
        reference: 'BANK-AP-261219',
        note: '公对公转账支付宝泰辅料',
        allocations: [{ billId: billGId, amount: 528 }],
      },
    }, '登记宝泰辅料实付并分配');
    payGId = payRes.receipt.result.id;
  });

  const finalWs = await readWorkspaceDetail(page);
  const billG = finalWs.state.payables.bills.find(b => b.id === billGId);
  const payG = finalWs.state.payables.payments.find(p => p.id === payGId);
  const settleF = finalWs.state.payables.settlements.find(s => s.id === settleFId);
  const settleG = finalWs.state.payables.settlements.find(s => s.id === settleGId);
  return { settleGId, settleGCode: settleG.code, settleFId, settleFCode: settleF.code, billGId, billGCode: billG.code, payGId, payGCode: payG.code, reqGId, forwarderId };
}

async function ensureUndepartedShipmentFixture(page, base) {
  // 在 SO-G-2026-018 (PO-L-0418, 1200 件, 剩余未开票额度 34,560 USD) 上准备一票 300 件未离港出运：含订舱号 XHBL 8820 1146、已装箱、已签发 CI 与 PL
  let ws = await readWorkspaceDetail(page);
  const order = ws.state.orders.find(o => o.code === 'SO-G-2026-018');
  const prod = ws.state.productions.find(p => p.code === 'PO-L-0418');
  const line = ws.state.orderLines.find(l => l.id === prod?.lineId);
  if (!order || !line || !prod) throw new Error('种子订单 SO-G-2026-018 / PO-L-0418 缺失');

  const today = shanghaiToday();
  const source = { kind: 'orderLine', orderId: order.id, lineId: line.id, productionId: prod.id };
  const SHIP_QTY = 300;
  let prodQcId = '';
  let shipSampleId = '';
  let shipmentId = '';
  let shipmentCode = '';
  let ciDocId = '';
  let plDocId = '';

  // 顾言（SO-G-2026-018 负责人）：确认发货条款并完成 1200 件完工点数（PO-L-0418 在种子中已放行）
  await runAs(page, base, 'demo-sales', async () => {
    const cur = await readWorkspaceDetail(page);
    if (!cur.state.fulfillment.sourceTerms?.some(t => t.orderId === order.id)) {
      await mustRun(page, {
        type: 'fulfillment.shipments.sourceTerms',
        payload: { orderId: order.id, consignee: order.customer || 'Cedar & Crown Ltd', partialAllowed: true, mode: 'sea', confirmedAt: today, evidence: '客户合同确认允许分批海运' },
      }, '确认 SO-G-2026-018 出运条款');
    }
    const fact = cur.state.fulfillment.productionFacts?.find(f => f.productionId === prod.id);
    if (!fact?.completion) {
      await mustRun(page, {
        type: 'fulfillment.production.complete',
        payload: { productionId: prod.id, quantity: prod.qty, sizeQuantities: [{ size: 'M', quantity: prod.qty }], date: today, evidence: '工厂完工清点无误', fileIds: [] },
      }, '登记生产完工点数');
    }
    const existingQc = cur.state.fulfillment.qcTasks.find(
      q => q.kind === 'production' && q.source?.productionId === prod.id && q.result === 'pass',
    );
    if (existingQc) {
      prodQcId = existingQc.id;
    } else {
      const qRes = await mustRun(page, {
        type: 'fulfillment.qc.request',
        payload: { source, domain: 'garment', kind: 'production', factory: prod.factory || '江南成衣', location: '嘉兴工厂包装线', contact: '王师傅', due: today },
      }, '发起 SO-G-2026-018 生产 QC');
      prodQcId = qRes.receipt.result.id;
    }
  });

  // 质检完成大货报告
  const wsQc = await readWorkspaceDetail(page);
  const qcObj = wsQc.state.fulfillment.qcTasks.find(q => q.id === prodQcId);
  if (qcObj && qcObj.state !== 'reported') {
    await runAs(page, base, 'demo-qc', async () => {
      await mustRun(page, { type: 'fulfillment.qc.claim', payload: { id: prodQcId, domain: 'garment' } }, '认领生产 QC');
      await mustRun(page, {
        type: 'fulfillment.qc.report',
        payload: {
          id: prodQcId,
          domain: 'garment',
          result: 'pass',
          report: 'QC-2612-018',
          opinion: '成品尺寸与外观合格',
          measurements: [],
          sizeChecks: [{ size: 'M', inspected: 20, result: 'pass', evidence: '现场抽检合格' }],
          fileIds: [],
          reviewedAt: new Date().toISOString(),
        },
      }, '提交生产 QC 合格报告');
    });
  }

  // 业务发起人（顾言）完成履约交接、发起 300 件未离港出运请求 + 登记独立船样
  await runAs(page, base, 'demo-sales', async () => {
    const cur0 = await readWorkspaceDetail(page);
    const o0 = cur0.state.orders.find(o => o.id === order.id);
    for (const item of (o0?.checklist || []).filter(i => !i.done && ['拟发范围确认', '收货与贸易条款确认', '收款条件核对'].includes(i.label))) {
      await mustRun(page, { type: 'order.checklist', payload: { orderId: order.id, itemId: item.id, done: true } }, `勾选交接项 ${item.label}`);
    }
    if (!o0?.handoffAt && !o0?.handoff) {
      await mustRun(page, { type: 'order.handoff', payload: { orderId: order.id, note: '首批 300 件交接后勤安排出运' } }, '订单履约交接');
    }

    const sRes = await mustRun(page, {
      type: 'fulfillment.shipments.save',
      payload: {
        consignee: order.customer || 'Cedar & Crown Ltd',
        mode: 'sea',
        incoterm: 'FOB',
        portOfLoading: '上海洋山',
        portOfDischarge: '费利克斯托',
        plannedDate: '2026-12-28',
        booking: CANCEL_BOOKING_NO,
        note: '第一批 300 件出运安排',
        fileIds: [],
        lines: [{ orderId: order.id, lineId: line.id, productionId: prod.id, quantity: SHIP_QTY, factoryConfirmedAt: today }],
      },
    }, '创建 SO-G-2026-018 未离港出运');
    shipmentId = sRes.receipt.result.id;

    // 登记独立船样
    const shSp = await mustRun(page, {
      type: 'fulfillment.samples.create',
      payload: { name: '船样 · SO-G-2026-018', category: '成衣', form: '实物', quantity: 1, unit: '件', size: 'M', color: '燕麦', location: '样品间 B-05', source, role: 'shipping', shipmentId, note: '出运留底船样', fileIds: [] },
    }, '创建船样');
    shipSampleId = shSp.receipt.result.id;
    const cur = await readWorkspaceDetail(page);
    const sp = cur.state.fulfillment.samples.find(x => x.id === shipSampleId);
    if (sp) {
      await mustRun(page, {
        type: 'fulfillment.samples.shippingBasis',
        payload: {
          id: shipSampleId,
          kind: 'independent',
          sourceSnapshot: { name: sp.name, role: sp.role, quantity: sp.quantity, unit: sp.unit, size: sp.size, color: sp.color, location: sp.location, source: sp.source },
          independentSource: '样品间独立留存的 1 件船样，不计入 300 件商业货量',
          evidence: '单独送检并留存样品间，不随商业货物装运',
          fileIds: [],
        },
      }, '登记独立船样来源').catch(() => {});
    }
  });

  // 后勤陈晓完成装箱并签发 CI / PL
  await runAs(page, base, 'demo-warehouse', async () => {
    await mustRun(page, {
      type: 'fulfillment.shipments.pack',
      payload: {
        id: shipmentId,
        lines: [{ lineId: line.id, productionId: prod.id, carton: '1-30', quantity: SHIP_QTY, netWeight: 240, grossWeight: 276, volume: 2.9, note: '' }],
      },
    }, '登记装箱');

    const ciFileId = await uploadPdf(page, 'CI-2026-0418B 商业发票.pdf');
    const ciRes = await mustRun(page, {
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId,
        orderId: order.id,
        type: 'CI',
        number: 'CI-2026-0418B',
        title: '商业发票 · SO-G-2026-018',
        dueDate: '2027-01-25',
        content: '300 件双面羊毛城市大衣 · FOB 上海 · USD',
        fileIds: [ciFileId],
      },
    }, '保存 CI 草稿');
    ciDocId = ciRes.receipt.result.id;
    await mustRun(page, { type: 'fulfillment.documents.issue', payload: { id: ciDocId } }, '签发 CI');

    const plFileId = await uploadPdf(page, 'PL-2026-0418B 装箱单.pdf');
    const plRes = await mustRun(page, {
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId,
        orderId: '',
        type: 'PL',
        number: 'PL-2026-0418B',
        title: '装箱单 · SO-G-2026-018',
        dueDate: '',
        content: '30 箱 · 净重 240 kg · 毛重 276 kg · 2.9 m³',
        fileIds: [plFileId],
      },
    }, '保存 PL 草稿');
    plDocId = plRes.receipt.result.id;
    await mustRun(page, { type: 'fulfillment.documents.issue', payload: { id: plDocId } }, '签发 PL');
  });

  const finalWs = await readWorkspaceDetail(page);
  const ship = finalWs.state.fulfillment.shipments.find(s => s.id === shipmentId);
  shipmentCode = ship.code;
  return { orderId: order.id, orderCode: order.code, shipmentId, shipmentCode, ciDocId, plDocId, ciNumber: 'CI-2026-0418B', plNumber: 'PL-2026-0418B' };
}

async function main() {
  const commit = softwareCommit();
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambook-w127-finship-'));
  let backend = null;
  let frontend = null;
  let browser = null;
  let page = null;
  const errors = [];
  const frames = [];
  const assertions = {};

  try {
    backend = await startIsolatedBackend(tmpDir);
    frontend = await startIsolatedFrontend(tmpDir, backend.backendPort);
    const BASE = frontend.base;
    console.log(`[isolated] backend=:${backend.backendPort} frontend=${BASE} data=${backend.dataDir}`);

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
    page = await context.newPage();
    page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));

    // 预置隔离数据（无界面修改，真实业务命令落库）
    await switchLocalProfile(page, BASE, 'demo-finance', '/');
    const payableFx = await ensurePayablesFixture(page, BASE);
    const shipFx = await ensureUndepartedShipmentFixture(page, BASE);
    console.log('[fixtures]', JSON.stringify({ payableFx, shipFx }));

    let step = 1;
    const S = (label, locatorFn, actFn, options) => runStep(page, out, frames, step++, label, locatorFn, actFn, options);

    // ═══ 模块 1：order-overdue-jump（订单统计卡逾期收款 → 跳转财务跟进）═══
    await switchLocalProfile(page, BASE, 'demo-sales', '/?view=orders');
    await S(
      '成衣订单页点击「面料订单」统计对比',
      p => p.getByRole('tab', { name: /面料订单/ }),
      t => t.click(),
    );
    await S(
      '面料订单页查看逾期收款 0 笔并切回「成衣订单」',
      p => p.getByRole('tab', { name: /成衣订单/ }),
      t => t.click(),
    );
    await S(
      '成衣订单页点击「逾期收款」统计卡跳转财务',
      p => p.locator('.mist-stat').filter({ hasText: '逾期收款' }),
      t => t.click(),
    );
    await S(
      '财务发票页核对逾期筛选横幅并点击「查看全部发票」',
      p => p.getByRole('button', { name: '查看全部发票' }),
      t => t.click(),
    );

    // ═══ 模块 2：receivable-reverse（收汇核销冲正与付款凭证冲回）═══
    await switchLocalProfile(page, BASE, 'demo-finance', '/?view=payment-vouchers');
    await S(
      '收款核销表中选中已全额核销流水 BR-2026-1009-02（MAISON LUNE SARL）',
      p => p.getByRole('row', { name: /MAISON LUNE SARL/ }),
      t => t.click(),
    );
    await S(
      '点击右侧到账用途中的「核销冲回」',
      p => p.getByRole('button', { name: '核销冲回' }),
      t => t.click(),
    );
    await S(
      '填写核销冲回原因',
      p => p.getByRole('dialog').getByLabel('冲回原因'),
      t => setInputValue(t, RECEIVABLE_ALLOC_REV_REASON),
      { value: RECEIVABLE_ALLOC_REV_REASON },
    );
    await S(
      '点击「确认冲回」提交收汇核销冲正',
      p => p.getByRole('dialog').getByRole('button', { name: '确认冲回' }),
      t => t.click(),
    );
    await S(
      '核对冲回后流水恢复待核销并切换至「付款凭证」页签',
      p => p.getByRole('tab', { name: /付款凭证/ }),
      t => t.click(),
      { scrollTop: true },
    );
    await S(
      '在付款凭证表中点击 PAY-261220-01 的「冲回」',
      p => p.getByRole('row', { name: /PAY-261220-01/ }).getByRole('button', { name: '冲回' }),
      t => t.click(),
    );
    await S(
      '填写付款凭证冲回原因',
      p => p.getByRole('dialog').getByLabel('冲回原因'),
      t => setInputValue(t, RECEIVABLE_PAY_REV_REASON),
      { value: RECEIVABLE_PAY_REV_REASON },
    );
    await S(
      '点击「确认冲回」生成反向付款凭证',
      p => p.getByRole('dialog').getByRole('button', { name: '确认冲回' }),
      t => t.click(),
    );
    await S(
      '核对已冲回标记与反向凭证并切至「应付待办」',
      async p => {
        const revRow = p.getByRole('row', { name: /PAY-261220-04/ }).first();
        if (await revRow.count()) await revRow.scrollIntoViewIfNeeded().catch(() => {});
        await p.waitForTimeout(200);
        return p.getByRole('tab', { name: '应付待办' });
      },
      t => t.click(),
      { noScroll: true },
    );

    // 校验收汇核销冲正与付款凭证冲回落库事实
    {
      const ws = await readWorkspaceDetail(page);
      const inv388 = ws.state.invoices.find(i => i.code === 'INV-G-2026-0388');
      const revPay = ws.state.payments.find(p => p.code === 'PAY-261220-01');
      const negPay = ws.state.payments.find(p => p.reversalOf === revPay?.id);
      if (!inv388 || inv388.open !== 25200) throw new Error(`INV-G-2026-0388 冲回后未收余额应为 25200，实际 ${inv388?.open}`);
      if (!negPay || negPay.amount !== -12600) throw new Error(`PAY-261220-01 未生成 -12600 反向凭证`);
      assertions.receivableAllocReversed = { invoice: inv388.code, openAfter: inv388.open };
      assertions.receivablePaymentReversed = { original: revPay.code, reversalAmount: negPay.amount };
    }

    // ═══ 模块 3：payable-reverse（应付分配冲回、付款冲回与结算冲回）═══
    await S(
      '应付待办页切至「供应商付款」查看已分配实付',
      p => p.getByRole('radio', { name: /供应商付款/ }).or(p.getByRole('button', { name: /供应商付款/ })).or(p.locator('label, button').filter({ hasText: /供应商付款/ })),
      t => t.click(),
    );
    await S(
      `选中付款记录 ${payableFx.payGCode}`,
      p => p.getByRole('row', { name: new RegExp(payableFx.payGCode) }),
      t => t.click(),
    );
    await S(
      '点击分配明细旁的「冲回分配」',
      p => p.getByRole('button', { name: '冲回分配' }),
      t => t.click(),
    );
    await S(
      '填写分配冲回原因',
      p => p.getByRole('dialog').getByLabel('冲回原因'),
      t => setInputValue(t, PAYABLE_ALLOC_REV_REASON),
      { value: PAYABLE_ALLOC_REV_REASON },
    );
    await S(
      '点击「确认冲回」释放票据已付额度',
      p => p.getByRole('dialog').getByRole('button', { name: '确认冲回' }),
      t => t.click(),
    );
    await S(
      '核对分配已冲回后点击「付款冲回」',
      p => p.getByRole('button', { name: '付款冲回' }),
      t => t.click(),
    );
    await S(
      '填写付款冲回原因',
      p => p.getByRole('dialog').getByLabel('冲回原因'),
      t => setInputValue(t, PAYABLE_PAY_REV_REASON),
      { value: PAYABLE_PAY_REV_REASON },
    );
    await S(
      '点击「确认冲回」使申请回到已批准待付',
      p => p.getByRole('dialog').getByRole('button', { name: '确认冲回' }),
      t => t.click(),
    );
    await S(
      '切至「结算」页签准备冲回未开票结算',
      p => p.locator('.mist-payables-bar').getByText(/^结算\s*·/).first(),
      async (t, p) => {
        await t.click();
        await p.waitForTimeout(300);
        if (await p.locator('.mist-tr, [role="row"]').filter({ hasText: payableFx.settleFCode }).count() === 0) {
          await p.goto(`${BASE}/?view=payment-vouchers&section=payables&id=${payableFx.settleFId}`, { waitUntil: 'domcontentloaded' });
          await waitAppReady(p);
        }
      },
    );
    await S(
      `选中已确认结算单 ${payableFx.settleFCode}`,
      async p => {
        const row = p.locator('.mist-tr, [role="row"]').filter({ hasText: payableFx.settleFCode });
        if (await row.count() === 0) {
          // 若当前筛在待复核则切换至全部
          const allBtn = p.locator('.mist-payables-bar').getByText('全部', { exact: true }).first();
          if (await allBtn.count()) await allBtn.click();
          await p.waitForTimeout(300);
        }
        if (await row.count() === 0) {
          const txt = await p.locator('.mist-table').allInnerTexts().catch(() => []);
          console.log('[debug settlements table]', JSON.stringify(txt));
        }
        return row;
      },
      t => t.click(),
    );
    await S(
      '点击结算详情操作栏的「冲回结算」',
      p => p.getByRole('button', { name: '冲回结算' }),
      t => t.click(),
    );
    await S(
      '填写结算冲回原因',
      p => p.getByRole('dialog').getByLabel('冲回原因'),
      t => setInputValue(t, PAYABLE_SETTLE_REV_REASON),
      { value: PAYABLE_SETTLE_REV_REASON },
    );
    await S(
      '点击「确认冲回」释放收货记录',
      p => p.getByRole('dialog').getByRole('button', { name: '确认冲回' }),
      t => t.click(),
    );

    // 校验应付三类冲回落库事实
    {
      const ws = await readWorkspaceDetail(page);
      const payG = ws.state.payables.payments.find(p => p.id === payableFx.payGId);
      const payReversed = (ws.state.payables.reversals || []).some(r => r.kind === 'payment' && r.targetId === payableFx.payGId);
      const allocReversed = (ws.state.payables.reversals || []).some(r => r.kind === 'allocation');
      const reqG = ws.state.payables.requests.find(r => r.id === payableFx.reqGId);
      const settleF = ws.state.payables.settlements.find(s => s.id === payableFx.settleFId);
      if (!payReversed) throw new Error('payable.payment.reverse 未写入 payables.reversals');
      if (!allocReversed) throw new Error('payable.allocation.reverse 未写入 payables.reversals');
      if (reqG?.state !== 'approved') throw new Error(`付款冲回后申请应回到 approved，实际 ${reqG?.state}`);
      if (settleF?.state !== 'reversed') throw new Error(`结算冲回后状态应为 reversed，实际 ${settleF?.state}`);
      assertions.payableReversed = {
        payment: payG.code,
        allocationReversed: allocReversed,
        requestStateAfter: reqG.state,
        settlement: settleF.code,
        settlementStateAfter: settleF.state,
      };
    }

    // ═══ 模块 4：expense（费用台账登记费用、转应付核对到期日与作废留痕）═══
    await page.goto(`${BASE}/?view=reports&section=actual`, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    await S(
      '订单核算页点击「登记费用」',
      p => p.locator('[data-order-actual-cost]').getByRole('button', { name: '登记费用', exact: true }),
      t => t.click(),
    );
    await S(
      '在登记费用弹窗中填写港杂报关费并确认',
      p => p.getByRole('dialog').locator('input[aria-label="费用金额"]'),
      async (t, p) => {
        const dlg = p.getByRole('dialog');
        const shipSel = dlg.locator('select[aria-label="出运"]');
        if (await shipSel.count()) {
          const opt = await shipSel.first().locator('option').filter({ hasText: 'SHP-2612-001' }).getAttribute('value').catch(() => null);
          if (opt) await shipSel.first().selectOption(opt);
        }
        const vendor = dlg.locator('input[aria-label="收款方"]');
        if (await vendor.count()) await setInputValue(vendor.first(), FORWARDER_NAME);
        const ref = dlg.locator('input[aria-label="发票或单据号"]');
        if (await ref.count()) await setInputValue(ref.first(), EXPENSE_REF);
        await setInputValue(t, EXPENSE_AMOUNT);
        await dlg.getByRole('button', { name: '登记并分摊', exact: true }).click();
      },
      { value: EXPENSE_AMOUNT },
    );
    await S(
      '在费用台账中找到新登记费用并点击「转应付」',
      p => p.locator('button[aria-label^="转应付 "]'),
      t => t.click(),
    );
    await S(
      '在费用转应付弹窗选择供应商、填到期日并提交',
      p => p.getByRole('dialog').locator('input[aria-label="付款到期日"]'),
      async (t, p) => {
        const dlg = p.getByRole('dialog');
        const sup = dlg.locator('select[aria-label="收款供应商"]');
        if (await sup.count()) {
          const opt = await sup.first().locator('option').filter({ hasText: FORWARDER_NAME }).getAttribute('value').catch(() => null);
          if (opt) await sup.first().selectOption(opt);
        }
        await t.fill(EXPENSE_DUE);
        await dlg.getByRole('button', { name: '转应付', exact: true }).click();
      },
      { value: EXPENSE_DUE },
    );
    // 静默再登记一笔重复银行手续费，以在台账中清晰展示作废留痕
    let dupExpenseCode = '';
    {
      const ws = await readWorkspaceDetail(page);
      const o17 = ws.state.orders.find(o => o.code === 'SO-G-2026-017');
      const dupRes = await mustRun(page, {
        type: 'cost.expense.register',
        payload: {
          category: 'bank',
          vendor: '银行手续费',
          ref: DUP_EXPENSE_REF,
          date: shanghaiToday(),
          currency: 'CNY',
          amount: DUP_EXPENSE_AMOUNT,
          note: '电汇手续费',
          scope: 'orders',
          orderIds: [o17.id],
          basis: 'equal',
        },
      }, '登记重复银行手续费');
      const wsDup = await readWorkspaceDetail(page);
      dupExpenseCode = dupRes.receipt.result.code || (wsDup.state.orderCosts?.expenses || []).find(e => e.ref === DUP_EXPENSE_REF)?.code || '';
      await page.goto(`${BASE}/?view=reports&section=actual`, { waitUntil: 'load' });
      await page.waitForTimeout(700);
      await waitAppReady(page);
    }
    await S(
      `在费用台账点击重复费用 ${dupExpenseCode} 的「作废」`,
      p => p.locator(`button[aria-label="作废 ${dupExpenseCode}"]`),
      t => t.click(),
    );
    await S(
      '填写作废原因并确认作废',
      p => p.getByRole('dialog').locator('input[aria-label="作废原因"]'),
      async (t, p) => {
        await setInputValue(t, DUP_VOID_REASON);
        await p.getByRole('dialog').getByRole('button', { name: /确认作废|作废/ }).last().click();
      },
      { value: DUP_VOID_REASON },
    );
    await S(
      '勾选「显示已作废」核对原费用保留并标记已作废',
      p => p.locator('[data-order-actual-cost] label').filter({ hasText: '显示已作废' }),
      t => t.click(),
    );

    // 校验费用转应付到期日与作废落库
    {
      const ws = await readWorkspaceDetail(page);
      const expenses = ws.state.orderCosts?.expenses || [];
      const expRow = expenses.find(e => e.ref === EXPENSE_REF);
      const expBill = ws.state.payables.bills.find(b => b.expenseId && b.expenseId === expRow?.id);
      const dupRow = expenses.find(e => e.ref === DUP_EXPENSE_REF);
      if (!expBill || expBill.due !== EXPENSE_DUE) throw new Error(`费用转应付到期日不匹配：期望 ${EXPENSE_DUE}，实际 ${expBill?.due}`);
      if (!dupRow?.voided) throw new Error('重复费用未标记已作废');
      assertions.expenseToPayable = { expenseCode: expRow.code, billCode: expBill.code, due: expBill.due, amount: expBill.amount };
      assertions.expenseVoided = { expenseCode: dupRow.code, voided: true };
    }

    // ═══ 模块 5：shipment-cancel（取消未离港出运：阻断 → 解阻 → 取消回待出运）═══
    const openShipDetail = async () => {
      if (await page.getByRole('button', { name: '取消请求' }).count() > 0) return;
      if (await page.getByRole('button', { name: '更新运输安排' }).count() > 0) return;
      const openBtn = page.getByRole('button', { name: '打开出运详情' }).first();
      if (await openBtn.count()) {
        await openBtn.click();
        await waitAppReady(page);
        return;
      }
      const shipRow = page.locator('.mist-tr, [role="row"]').filter({ hasText: shipFx.shipmentCode }).first();
      if (await shipRow.count()) {
        await shipRow.click();
        await waitAppReady(page);
        const openBtn2 = page.getByRole('button', { name: '打开出运详情' }).first();
        if (await openBtn2.count()) { await openBtn2.click(); await waitAppReady(page); }
      }
    };
    const openDocDetail = async (docNum) => {
      if (await page.getByRole('button', { name: '作废当前版本' }).count() > 0) return;
      const openBtn = page.getByRole('button', { name: /打开单据详情|查看详情/ }).first();
      if (await openBtn.count()) {
        await openBtn.click();
        await waitAppReady(page);
        return;
      }
      const docRow = page.locator('.mist-tr, [role="row"]').filter({ hasText: docNum }).first();
      if (await docRow.count()) {
        await docRow.click();
        await waitAppReady(page);
        const openBtn2 = page.getByRole('button', { name: /打开单据详情|查看详情/ }).first();
        if (await openBtn2.count()) { await openBtn2.click(); await waitAppReady(page); }
      }
    };

    await switchLocalProfile(page, BASE, 'demo-sales', `/?view=shipments&id=${shipFx.shipmentId}`);
    await openShipDetail();
    // 同时以真实 API 校验取消阻断原因
    {
      const ws = await readWorkspaceDetail(page);
      const blocked = assertRejected(
        await postCommandRaw(page, ws.id, ws.revision, { type: 'fulfillment.shipments.cancel', payload: { id: shipFx.shipmentId, reason: CANCEL_SHIPMENT_REASON } }),
        '不能取消',
        '带订舱与已签发 CI/PL 取消阻断',
      );
      assertions.shipmentCancelBlocked = blocked;
    }
    await S(
      `业务发起人打开 ${shipFx.shipmentCode}，核对阻断时「取消请求」被禁用`,
      async p => {
        const btn = p.getByRole('button', { name: '取消请求' });
        if (await btn.count() === 0) {
          console.log('[debug shipments buttons]', await p.getByRole('button').allInnerTexts());
          console.log('[debug shipments url]', p.url());
        }
        return btn;
      },
      async () => {},
    );

    // 后勤陈晓在单据中心作废 CI、作废 PL，再回货运管理清空订舱号
    await switchLocalProfile(page, BASE, 'demo-warehouse', `/?view=document-center&id=${shipFx.ciDocId}`);
    await openDocDetail(shipFx.ciNumber);
    await S(
      `后勤在单据中心作废商业发票 ${shipFx.ciNumber}`,
      p => p.getByRole('button', { name: '作废当前版本' }),
      async (t, p) => {
        await t.click();
        await waitAppReady(p);
        const dlg = p.getByRole('dialog');
        await setInputValue(dlg.getByLabel(/作废原因|原因/), CANCEL_DOC_VOID_CI_REASON);
        await dlg.getByRole('button', { name: '确认作废' }).click();
      },
    );
    await page.goto(`${BASE}/?view=document-center&id=${shipFx.plDocId}`, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    await openDocDetail(shipFx.plNumber);
    await S(
      `后勤在单据中心作废装箱单 ${shipFx.plNumber}`,
      p => p.getByRole('button', { name: '作废当前版本' }),
      async (t, p) => {
        await t.click();
        await waitAppReady(p);
        const dlg = p.getByRole('dialog');
        await setInputValue(dlg.getByLabel(/作废原因|原因/), CANCEL_DOC_VOID_PL_REASON);
        await dlg.getByRole('button', { name: '确认作废' }).click();
      },
    );
    await page.goto(`${BASE}/?view=shipments&id=${shipFx.shipmentId}`, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    await openShipDetail();
    await S(
      '后勤点击「更新运输安排」清空订舱号',
      p => p.getByRole('button', { name: '更新运输安排' }),
      async (t, p) => {
        await t.click();
        await waitAppReady(p);
        const dlg = p.getByRole('dialog');
        const booking = dlg.getByLabel(/订舱号/);
        await booking.fill('');
        const note = dlg.getByLabel(/备注|说明|原因/);
        if (await note.count()) await setInputValue(note.first(), CANCEL_BOOKING_CLEAR_NOTE);
        await dlg.getByRole('button', { name: /保存|确认/ }).last().click();
      },
    );

    // 业务发起人返回取消出运并确认订单回到待出运
    await switchLocalProfile(page, BASE, 'demo-sales', `/?view=shipments&id=${shipFx.shipmentId}`);
    await openShipDetail();
    await S(
      '阻断解除后业务发起人点击「取消请求」',
      p => p.getByRole('button', { name: '取消请求' }),
      t => t.click(),
    );
    await S(
      '填写取消原因',
      p => p.getByRole('dialog').getByLabel('取消原因'),
      t => setInputValue(t, CANCEL_SHIPMENT_REASON),
      { value: CANCEL_SHIPMENT_REASON },
    );
    await S(
      '点击「确认取消」完成未离港出运取消',
      p => p.getByRole('dialog').getByRole('button', { name: '确认取消' }),
      t => t.click(),
    );

    // 最终结果帧
    await waitToastGone(page);
    await waitAppReady(page);
    await shot(page, path.join(out, 'result'));
    console.log('[result] result.webp saved');

    // 校验取消出运落库事实
    {
      const ws = await readWorkspaceDetail(page);
      const ship = ws.state.fulfillment.shipments.find(s => s.id === shipFx.shipmentId);
      const docs = ws.state.fulfillment.documents.filter(d => d.shipmentId === shipFx.shipmentId);
      if (ship?.state !== 'cancelled') throw new Error(`出运单取消后状态应为 cancelled，实际 ${ship?.state}`);
      if (docs.some(d => d.status === 'issued')) throw new Error('仍有未作废的已签发单据');
      assertions.shipmentCancelled = {
        shipmentCode: ship.code,
        state: ship.state,
        cancelReason: ship.cancelReason,
        voidedDocs: docs.map(d => d.number || d.code),
      };
    }

    // ═══ 反向 RBAC 403 校验（写入 capture.json）═══
    const rbacChecks = {};
    for (const pid of ['demo-sales', 'demo-qc', 'demo-warehouse']) {
      await switchLocalProfile(page, BASE, pid, '/');
      const ws = await readWorkspaceDetail(page);
      rbacChecks[pid] = {
        payablePaymentReverse: assertRejected(
          await postCommandRaw(page, ws.id, ws.revision, { type: 'payable.payment.reverse', payload: { supplierPaymentId: payableFx.payGId, reason: '越权测试' } }),
          'FORBIDDEN',
          `${pid} payable.payment.reverse 403`,
        ),
        payableSettlementReverse: assertRejected(
          await postCommandRaw(page, ws.id, ws.revision, { type: 'payable.settlement.reverse', payload: { id: payableFx.settleGId, reason: '越权测试' } }),
          'FORBIDDEN',
          `${pid} payable.settlement.reverse 403`,
        ),
        expenseRegister: assertRejected(
          await postCommandRaw(page, ws.id, ws.revision, { type: 'cost.expense.register', payload: { category: 'bank', date: shanghaiToday(), currency: 'CNY', amount: 10, scope: 'orders', orderIds: [], basis: 'equal' } }),
          'FORBIDDEN',
          `${pid} cost.expense.register 403`,
        ),
        receivablePaymentReverse: assertRejected(
          await postCommandRaw(page, ws.id, ws.revision, { type: 'finance.payment.reverse', payload: { paymentId: 'x', reason: '越权测试' } }),
          'FORBIDDEN',
          `${pid} finance.payment.reverse 403`,
        ),
      };
    }
    // 财务/QC 无权取消他人发起的出运（非发起人/负责人/主管）
    await switchLocalProfile(page, BASE, 'demo-qc', '/');
    {
      const ws = await readWorkspaceDetail(page);
      rbacChecks.demo_qc_shipmentCancel = assertRejected(
        await postCommandRaw(page, ws.id, ws.revision, { type: 'fulfillment.shipments.cancel', payload: { id: shipFx.shipmentId, reason: '越权' } }),
        'FORBIDDEN',
        'demo-qc fulfillment.shipments.cancel 403',
      );
    }
    assertions.rbacDenied = rbacChecks;

    if (errors.length) {
      throw new Error(`页面发生运行时错误（阻断）：${errors.join(' | ')}`);
    }

    fs.writeFileSync(
      path.join(out, 'capture.json'),
      JSON.stringify(
        {
          viewport: VIEWPORT,
          frames,
          result: 'result.webp',
          provenance: {
            softwareCommit: commit,
            capturedAt: new Date().toISOString(),
            fixtures: { payableFx, shipFx, forwarderName: FORWARDER_NAME, dupExpenseCode },
            assertions,
          },
        },
        null,
        2,
      ) + '\n',
    );
    console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR}`);
  } finally {
    await page?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await frontend?.server?.close().catch(() => {});
    if (backend?.child && !backend.child.killed) {
      backend.child.kill('SIGTERM');
      await new Promise(r => setTimeout(r, 400));
      if (!backend.child.killed) backend.child.kill('SIGKILL');
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
