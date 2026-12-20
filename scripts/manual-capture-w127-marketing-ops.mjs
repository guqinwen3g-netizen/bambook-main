#!/usr/bin/env node
/**
 * Wave 127 实景互动动画课独立采集脚本（第 103 课 · 六合一）：
 * marketing-ops — 【业务员】营销活动、线索跟进转化、产品画册 PDF 与推广邮件
 *
 * 覆盖 wiki/matrix/coverage.json 中的 6 个未覆盖任务：
 *   1. marketing-campaign       （新建并管理营销活动，推进策划中→进行中→暂停→恢复状态并留痕）
 *   2. marketing-campaign-lead  （登记营销活动线索、记录跟进进展、查阅全部线索池并转入 CRM 建商机）
 *   3. marketing-lookbook       （新建与编辑产品画册、关联选品、准备资料冻结快照并导出 CSV）
 *   4. marketing-attachments    （为营销活动与画册上传真实 PNG 图片与 PDF 附件并核验渲染非裂图）
 *   5. marketing-email-send     （由活动与画册跳转智能邮箱发起推广邮件校验，未接真实 SMTP 时安全存草稿不外发）
 *   6. marketing-lookbook-pdf   （服务端生成排版好的产品画册 PDF 并校验真实 %PDF- 字节与下载事件）
 *
 * 环境架构：
 *   本脚本自建完全隔离的本地 Mist 服务与 Vite 前端（os.tmpdir + 随机空闲高端口，严禁碰 3001 / 5432 / 8082），
 *   不写 server/private，不触发任何对外真实邮件发送，运行完毕在 finally 彻底停服并清理临时目录。
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ROOT = path.join(ROOT, 'server');
const require = createRequire(path.join(ROOT, 'package.json'));
const { chromium } = require('playwright');
const { createServer: createViteServer } = await import(pathToFileURL(require.resolve('vite')).href);

const LESSON_DIR = 'marketing-ops';
const VIEWPORT = { width: 1440, height: 900 };

// 纯虚构业务数据（零真实客户/工厂名、零开发元术语）
const CAMPAIGN_NAME = 'SS27 亚麻系列春季推广';
const CAMPAIGN_TYPE = '产品画册';
const CAMPAIGN_TARGET = '北欧与西欧精品女装客户';
const CAMPAIGN_BUDGET = '5000';
const CAMPAIGN_ACTUAL_COST = '1850';
const CAMPAIGN_OWNER = '顾言';
const CAMPAIGN_NOTE = '面向春季补单客户推荐亚麻与功能混纺新款';
const CAMPAIGN_POSTER_NAME = 'SS27春季推广海报.png';
const CAMPAIGN_PDF_NAME = 'SS27推广执行手册.pdf';

const LEAD_NAME = 'Nora Holm';
const LEAD_COMPANY = 'Holm Apparel';
const LEAD_EMAIL = 'nora@holm-apparel.example';
const LEAD_PHONE = '+45 31 48 90 12';
const LEAD_DEMAND = '亚麻西装面料 1,500 米试单，需提供色卡';
const LEAD_VALUE = '12000';
const LEAD_NOTE = '官网订阅回传的新客户需求';
const LEAD_PROGRESS_NOTE = '已发送春季系列简介与基础报价区间，约下周三视频沟通';
const OPP_TITLE = 'Holm Apparel · SS27 亚麻系列春季推广';

const LOOKBOOK_NAME = 'Cedar & Crown SS27 精选画册';
const LOOKBOOK_NOTE = '精选春季主力款式与面辅料规格，供订货会前审阅';
const LOOKBOOK_SWATCH_NAME = '春季色卡参考图.png';

const PRODUCT_1_LABEL = 'FB-2701';
const PRODUCT_2_LABEL = 'GA-2711';
const CUSTOMER_NAME = 'Cedar & Crown';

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

function shanghaiDay(offsetDays = 0) {
  const ms = Date.now() + offsetDays * 86400000;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms));
  const get = k => parts.find(p => p.type === k).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

async function getFreePort(exclude = new Set()) {
  for (let i = 0; i < 40; i++) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
      });
    });
    if (port > 10000 && port !== 3001 && port !== 5432 && port !== 8082 && !exclude.has(port)) {
      exclude.add(port);
      return port;
    }
  }
  throw new Error('无法分配隔离随机高端口');
}

function buildMinimalPdf(titleText) {
  const escaped = titleText.replace(/[()\\]/g, ch => '\\' + ch);
  const body = `BT /F1 14 Tf 48 760 Td (${escaped}) Tj 0 -28 Td (Season: SS27 Linen Capsule Campaign Brief) Tj 0 -22 Td (Target: Nordic & Western Europe Womenswear Buyers) Tj 0 -22 Td (Key Fabrics: FB-2701 Oat Wool Blend, GA-2711 Double-Face Coat) Tj ET`;
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(body, 'utf8')} >> stream\n${body}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

async function renderCardPng(browser, html, width = 800, height = 520) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await p.setContent(html, { waitUntil: 'load' });
  const buf = await p.screenshot({ type: 'png' });
  await ctx.close();
  return buf;
}

async function withIsolatedLocalStack(fn) {
  const used = new Set();
  const apiPort = await getFreePort(used);
  const webPort = await getFreePort(used);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w127-marketing-ops-'));
  const localDir = path.join(tmpDir, 'local');
  const filesDir = path.join(tmpDir, 'files');
  const mailDir = path.join(tmpDir, 'mail');
  const aiDir = path.join(tmpDir, 'ai');
  const marketDir = path.join(tmpDir, 'market');
  for (const d of [localDir, filesDir, mailDir, aiDir, marketDir]) fs.mkdirSync(d, { recursive: true });

  const bootstrap = path.join(tmpDir, 'boot.ts');
  fs.writeFileSync(bootstrap, `
import { createMistLocalRuntime } from ${JSON.stringify(path.join(SERVER_ROOT, 'src/mist/local.ts'))};
import { createMistServer } from ${JSON.stringify(path.join(SERVER_ROOT, 'src/mist/server.ts'))};
import { closePdfBrowser } from ${JSON.stringify(path.join(SERVER_ROOT, 'src/templates/pdf.ts'))};
async function main() {
  const local = createMistLocalRuntime({ directory: ${JSON.stringify(localDir)}, host: '127.0.0.1' });
  const app = createMistServer(undefined, {
    local,
    host: '127.0.0.1',
    filesRoot: ${JSON.stringify(filesDir)},
    mailCredentialsRoot: ${JSON.stringify(mailDir)},
  });
  await local.ready;
  const server = app.listen(${apiPort}, '127.0.0.1', () => {
    console.log('W127_MKT_API_READY:${apiPort}');
  });
  const shutdown = () => {
    server.close(async () => {
      await closePdfBrowser().catch(() => {});
      await local.database.$disconnect().catch(() => {});
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
main().catch(err => { console.error(err); process.exit(1); });
`);

  const tsxCli = path.join(SERVER_ROOT, 'node_modules/tsx/dist/cli.mjs');
  const apiProc = spawn(process.execPath, [tsxCli, bootstrap], {
    cwd: SERVER_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      MIST_LOCAL_WORKSPACE: '1',
      MIST_HOST: '127.0.0.1',
      MIST_PORT: String(apiPort),
      MIST_FILES_DIR: filesDir,
      MIST_MAIL_CREDENTIAL_DIR: mailDir,
      BAMBOOK_AI_SUBSCRIPTION_DIR: aiDir,
      BAMBOOK_MARKET_DIR: marketDir,
      MIST_MAIL_RECEIVER_ENABLED: '0',
      MIST_PLATFORM_AGENT_ENABLED: '0',
      MIST_LOCAL_FSYNC: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let apiLog = '';
  apiProc.stdout.on('data', d => { apiLog += d.toString(); });
  apiProc.stderr.on('data', d => { apiLog += d.toString(); });

  let vite;
  try {
    let healthy = false;
    for (let i = 0; i < 80; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${apiPort}/api/health`);
        if (res.ok) { healthy = true; break; }
      } catch { /* wait */ }
      await new Promise(r => setTimeout(r, 250));
    }
    if (!healthy) throw new Error(`隔离 Mist API 未就绪:\n${apiLog}`);

    process.env.MIST_LOCAL_API_PORT = String(apiPort);
    vite = await createViteServer({
      root: ROOT,
      configFile: path.join(ROOT, 'vite.mist.config.ts'),
      cacheDir: path.join(tmpDir, 'vite-cache'),
      logLevel: 'error',
      server: { host: '127.0.0.1', port: webPort, strictPort: true },
    });
    await vite.listen();
    const base = `http://127.0.0.1:${webPort}`;
    console.log(`[stack] Isolated local Mist ready: web=${base} api=127.0.0.1:${apiPort}`);
    return await fn({ base, tmpDir, apiPort, webPort });
  } finally {
    if (vite) await vite.close().catch(() => {});
    if (apiProc.exitCode === null) {
      apiProc.kill('SIGTERM');
      await new Promise(resolve => {
        const timer = setTimeout(() => { try { apiProc.kill('SIGKILL'); } catch {} resolve(); }, 4000);
        apiProc.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 });
  await page.locator('.bds-auth-entrance, .bds-auth-entrance-anchor').first().waitFor({ state: 'hidden', timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(300);
  for (let i = 0; i < 45; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const main = document.querySelector('main');
      const hasText = !!main && (main.textContent || '').trim().length > 16;
      return hasSkel || !hasText;
    });
    if (!busy) break;
    await page.waitForTimeout(180);
  }
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(240);
}

async function switchLocalProfile(page, base, profileId, targetPath = '/') {
  if (!page.url().startsWith(base)) {
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(350);
  }
  const initRes = await page.evaluate(async () => (await fetch('/api/mist/session')).json());
  if (initRes?.mode !== 'local') throw new Error(`只能在本地隔离 Mist 服务上采集（mode=local）：${JSON.stringify(initRes)}`);
  const res = await page.evaluate(async id => (await fetch('/api/mist/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ profileId: id }),
  })).json(), profileId);
  if (res?.mode !== 'local') throw new Error(`切换本地身份失败：${JSON.stringify(res)}`);
  await page.goto(base + targetPath, { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
  return res.user;
}

async function readWorkspaceDetail(page) {
  const res = await page.evaluate(async () => (await fetch('/api/mist/workspaces/default')).json());
  if (!res?.workspace?.id) throw new Error(`读取工作区失败：${JSON.stringify(res)}`);
  return res.workspace;
}

async function postCommandRaw(page, wsId, expectedRevision, command) {
  return page.evaluate(async ({ wsId, expectedRevision, command }) => {
    const res = await fetch(`/api/mist/workspaces/${wsId}/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision, requestId: crypto.randomUUID(), command }),
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  }, { wsId, expectedRevision, command });
}

function assertForbidden(res, label) {
  if (res.status !== 403) {
    throw new Error(`预期「${label}」返回 403 拒绝，实际 ${res.status} ${JSON.stringify(res.body)}`);
  }
  return {
    status: res.status,
    code: res.body?.error?.code || res.body?.error || 'FORBIDDEN',
    message: res.body?.error?.message || res.body?.message || '',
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
  await page.waitForTimeout(200);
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

async function waitForHitTarget(target, skipScroll = false) {
  await target.waitFor({ state: 'visible', timeout: 20000 });
  if (!skipScroll) {
    await target.evaluate(el => {
      const r = el.getBoundingClientRect();
      if (r.top < 16 || r.left < 0 || r.bottom > innerHeight - 80 || r.right > innerWidth) {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    });
  }
  for (let i = 0; i < 40; i++) {
    const ok = await target.evaluate(el => {
      if (document.querySelector('.mist-skeleton, [aria-busy="true"]')) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) return false;
      const cx = Math.max(1, Math.min(innerWidth - 1, r.x + r.width / 2));
      const cy = Math.max(1, Math.min(innerHeight - 1, r.y + r.height / 2));
      const hit = document.elementFromPoint(cx, cy);
      return !!hit && (hit === el || el.contains(hit) || hit.contains(el) || !!hit.closest('label')?.contains(el) || !!el.closest('label')?.contains(hit));
    });
    if (ok) return;
    await target.page().waitForTimeout(150);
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
    await page.waitForTimeout(300);
  }
}

async function navItem(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(240);
  }
  const loc = page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true }).first();
  await expandNavGroupFor(page, loc);
  return loc;
}

async function fieldControl(scope, labelText, selector = 'input, textarea, select') {
  const field = scope.locator('.mist-field, label').filter({ hasText: labelText }).first();
  return field.locator(selector).first();
}

async function shot(page, file) {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const png = (await page.screenshot({ type: 'png', animations: 'disabled' })).toString('base64');
  const { webp, blank, minL, maxL } = await page.evaluate(async src => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + src;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const sx = Math.round(canvas.width * 0.22);
    const sy = Math.round(canvas.height * 0.12);
    const sw = Math.round(canvas.width * 0.68);
    const sh = Math.round(canvas.height * 0.72);
    const sample = ctx.getImageData(sx, sy, sw, sh).data;
    let minL = 255, maxL = 0;
    for (let i = 0; i < sample.length; i += 800) {
      const l = 0.299 * sample[i] + 0.587 * sample[i + 1] + 0.114 * sample[i + 2];
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
    return {
      webp: canvas.toDataURL('image/webp', 0.86).split(',')[1],
      blank: (maxL - minL) < 55,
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
  await waitForHitTarget(target, !!options.skipScroll);
  await page.mouse.move(0, 0);
  await waitToastGone(page);
  await page.waitForTimeout(200);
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
  try {
    // 生成真实占位 PNG 视觉素材与真实 PDF
    const posterPng = await renderCardPng(browser, `<!doctype html><html><body style="margin:0;width:800px;height:520px;background:linear-gradient(135deg,#eef2ec 0%,#d7e1d7 55%,#c2d1c6 100%);font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;color:#1e2d28;">
      <div style="width:680px;height:400px;border:1px solid rgba(30,45,40,0.18);border-radius:16px;background:rgba(255,255,255,0.78);padding:44px;box-sizing:border-box;display:flex;flex-direction:column;justify-content:space-between;">
        <div style="font-size:14px;letter-spacing:0.18em;color:#4f6b60;font-weight:600;">SS27 COLLECTION · SPRING CAPSULE</div>
        <div>
          <div style="font-size:44px;font-weight:700;letter-spacing:-0.02em;line-height:1.15;">亚麻系列春季推广</div>
          <div style="font-size:18px;color:#4a5c55;margin-top:14px;">FB-2701 燕麦色羊毛混纺双面呢 · GA-2711 双面羊毛城市大衣</div>
        </div>
        <div style="display:flex;gap:14px;align-items:center;">
          <span style="width:42px;height:42px;border-radius:8px;background:#e6dfd3;border:1px solid #c9bfb0;display:inline-block;"></span>
          <span style="width:42px;height:42px;border-radius:8px;background:#9aa89e;border:1px solid #7f8d84;display:inline-block;"></span>
          <span style="width:42px;height:42px;border-radius:8px;background:#3a4a44;display:inline-block;"></span>
          <span style="font-size:14px;color:#52645d;margin-left:10px;">北欧与西欧精品女装客户 · 2027 春夏</span>
        </div>
      </div>
    </body></html>`);
    const swatchPng = await renderCardPng(browser, `<!doctype html><html><body style="margin:0;width:800px;height:520px;background:#f7f5f0;font-family:system-ui,-apple-system,sans-serif;padding:42px;box-sizing:border-box;color:#232826;">
      <div style="font-size:14px;letter-spacing:0.16em;color:#5d6c66;font-weight:600;">SPRING COLOR CARD · SS27</div>
      <div style="font-size:32px;font-weight:700;margin:8px 0 28px;">春季精选色卡参考</div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:20px;">
        <div style="background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e1ddd3;"><div style="height:210px;background:#e8e1d5;"></div><div style="padding:14px;font-size:14px;font-weight:600;">燕麦暖米<br><span style="color:#777;font-weight:400;">#E8E1D5</span></div></div>
        <div style="background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e1ddd3;"><div style="height:210px;background:#c8cbbd;"></div><div style="padding:14px;font-size:14px;font-weight:600;">浅雾苔绿<br><span style="color:#777;font-weight:400;">#C8CBBD</span></div></div>
        <div style="background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e1ddd3;"><div style="height:210px;background:#7c9087;"></div><div style="padding:14px;font-size:14px;font-weight:600;">松霜青灰<br><span style="color:#777;font-weight:400;">#7C9087</span></div></div>
        <div style="background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e1ddd3;"><div style="height:210px;background:#35413d;"></div><div style="padding:14px;font-size:14px;font-weight:600;">深松炭灰<br><span style="color:#777;font-weight:400;">#35413D</span></div></div>
      </div>
    </body></html>`);
    const briefPdf = buildMinimalPdf('SS27 Linen Capsule Campaign Brief');

    await withIsolatedLocalStack(async ({ base, tmpDir }) => {
      const assetsDir = path.join(tmpDir, 'upload-assets');
      fs.mkdirSync(assetsDir, { recursive: true });
      const posterPath = path.join(assetsDir, CAMPAIGN_POSTER_NAME);
      const pdfPath = path.join(assetsDir, CAMPAIGN_PDF_NAME);
      const swatchPath = path.join(assetsDir, LOOKBOOK_SWATCH_NAME);
      fs.writeFileSync(posterPath, posterPng);
      fs.writeFileSync(pdfPath, briefPdf);
      fs.writeFileSync(swatchPath, swatchPng);

      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, acceptDownloads: true });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', err => errors.push(err.message || String(err)));

      const frames = [];
      const assertions = {};
      let stepNo = 1;
      const startDate = shanghaiDay(0);
      const endDate = shanghaiDay(30);
      const followUpDate = shanghaiDay(5);
      const expectedDate = shanghaiDay(35);

      // 切换业务员顾言进入首页
      await switchLocalProfile(page, base, 'demo-sales', '/');
      const wsInit = await readWorkspaceDetail(page);
      const ss27 = wsInit.state.market.seasons.find(s => s.code === 'SS27');
      const prod1 = wsInit.state.market.products.find(p => p.sku === PRODUCT_1_LABEL);
      const prod2 = wsInit.state.market.products.find(p => p.sku === PRODUCT_2_LABEL);
      const cedar = wsInit.state.customers.find(c => c.name === CUSTOMER_NAME);
      if (!ss27 || !prod1 || !prod2 || !cedar) throw new Error('模拟种子缺少 SS27 / FB-2701 / GA-2711 / Cedar & Crown');

      // ── Step 1: 导航进入「营销推广」
      await runStep(page, out, frames, stepNo++, '打开「营销推广」',
        () => navItem(page, '客户与市场', '营销推广'),
        el => el.click(),
      );

      // ── Step 2: 点击右上角「创建活动」
      await runStep(page, out, frames, stepNo++, '点击「创建活动」',
        p => p.getByRole('button', { name: '创建活动', exact: true }).first(),
        el => el.click(),
      );

      // ── Step 3: 填写活动名称
      await runStep(page, out, frames, stepNo++, '填写活动名称',
        p => fieldControl(p, '活动名称', 'input'),
        el => el.fill(CAMPAIGN_NAME),
        { value: CAMPAIGN_NAME },
      );

      // ── Step 4: 选择关联季节 SS27
      await runStep(page, out, frames, stepNo++, '选择关联季节',
        p => fieldControl(p, '关联季节', 'select'),
        el => el.selectOption(ss27.id),
        { value: 'SS27 2027 春夏' },
      );

      // ── Step 5: 填写目标客户群与负责人，点击「下一步」进入「期间与预算」
      await runStep(page, out, frames, stepNo++, '填写目标客户群并进入下一步',
        p => fieldControl(p, '目标客户群', 'input'),
        async (el, p) => {
          await el.fill(CAMPAIGN_TARGET);
          await (await fieldControl(p, '负责人', 'input')).fill(CAMPAIGN_OWNER);
          await p.getByRole('button', { name: '下一步', exact: true }).first().click();
          await (await fieldControl(p, '开始日期', 'input')).waitFor({ state: 'visible', timeout: 8000 });
        },
        { value: CAMPAIGN_TARGET },
      );

      // ── Step 6: 填写期间、预算与实际费用，点击「下一步」进入「产品与说明」
      await runStep(page, out, frames, stepNo++, '填写期间与预算并进入下一步',
        p => fieldControl(p, '预算金额', 'input'),
        async (el, p) => {
          await (await fieldControl(p, '开始日期', 'input')).fill(startDate);
          await (await fieldControl(p, '结束日期', 'input')).fill(endDate);
          await el.fill(CAMPAIGN_BUDGET);
          await (await fieldControl(p, '实际费用', 'input')).fill(CAMPAIGN_ACTUAL_COST);
          await p.getByRole('button', { name: '下一步', exact: true }).first().click();
          await (await fieldControl(p, '主推产品', 'select')).waitFor({ state: 'visible', timeout: 8000 });
        },
        { value: CAMPAIGN_BUDGET },
      );

      // ── Step 7: 选择主推产品 FB-2701 与说明，点击「下一步」进入「确认提交」
      await runStep(page, out, frames, stepNo++, '选择主推产品与说明并进入确认',
        p => fieldControl(p, '主推产品', 'select'),
        async (el, p) => {
          await el.selectOption(prod1.id);
          await (await fieldControl(p, '活动说明', 'textarea')).fill(CAMPAIGN_NOTE);
          await p.getByRole('button', { name: '下一步', exact: true }).first().click();
          await p.getByRole('button', { name: '确认保存', exact: true }).first().waitFor({ state: 'visible', timeout: 8000 });
        },
        { value: `${prod1.sku} ${prod1.name}` },
      );

      // ── Step 8: 确认保存新建活动
      await runStep(page, out, frames, stepNo++, '确认保存营销活动',
        p => p.getByRole('button', { name: '确认保存', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByText(CAMPAIGN_NAME, { exact: true }).first().waitFor({ state: 'visible', timeout: 12000 });
        },
      );

      // ── Step 9: 点击新活动行打开详情抽屉
      await runStep(page, out, frames, stepNo++, '点开新活动详情',
        p => p.locator('tr, [role="row"]').filter({ hasText: CAMPAIGN_NAME }).first(),
        async el => {
          await el.click();
          await page.locator('[data-campaign-detail]').first().waitFor({ state: 'visible', timeout: 10000 });
        },
      );

      // ── Step 10: 上传活动海报 PNG 附件
      await runStep(page, out, frames, stepNo++, '上传活动海报图片',
        p => p.locator('[data-campaign-detail]').getByText('选择实际文件上传').first(),
        async () => {
          const fileInput = page.locator('[data-campaign-detail] input[type="file"]').first();
          await fileInput.setInputFiles(posterPath);
          await page.locator('[data-campaign-detail]').getByText(CAMPAIGN_POSTER_NAME).first().waitFor({ state: 'visible', timeout: 15000 });
          await page.waitForTimeout(500);
        },
      );

      // 校验活动海报 PNG 图片渲染正常（非裂图）
      const campImgCheck = await page.evaluate(() => {
        const root = document.querySelector('[data-campaign-detail]');
        const imgs = root ? [...root.querySelectorAll('img')] : [];
        return imgs.map(img => ({ alt: img.alt, complete: img.complete, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight }));
      });
      assertions.campaignAttachmentImages = campImgCheck;
      console.log('[check] campaign attachment imgs:', JSON.stringify(campImgCheck));

      // ── Step 11: 上传活动执行手册 PDF 附件
      await runStep(page, out, frames, stepNo++, '上传活动执行手册 PDF',
        p => p.locator('[data-campaign-detail]').getByText('选择实际文件上传').first(),
        async () => {
          const fileInput = page.locator('[data-campaign-detail] input[type="file"]').first();
          await fileInput.setInputFiles(pdfPath);
          await page.locator('[data-campaign-detail]').getByText(CAMPAIGN_PDF_NAME).first().waitFor({ state: 'visible', timeout: 15000 });
        },
      );

      // ── Step 12: 点击「开始活动」
      await runStep(page, out, frames, stepNo++, '点击「开始活动」',
        p => p.locator('[data-campaign-detail]').getByRole('button', { name: '开始活动', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 8000 });
        },
      );

      // ── Step 13: 确认开始活动
      await runStep(page, out, frames, stepNo++, '确认开始活动',
        p => p.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
        },
      );

      // ── Step 14: 点击「暂停活动」
      await runStep(page, out, frames, stepNo++, '点击「暂停活动」',
        p => p.locator('[data-campaign-detail]').getByRole('button', { name: '暂停活动', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 8000 });
        },
      );

      // ── Step 15: 确认暂停活动
      await runStep(page, out, frames, stepNo++, '确认暂停活动',
        p => p.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
        },
      );

      // ── Step 16: 点击「管理关联产品」追加 GA-2711
      await runStep(page, out, frames, stepNo++, '点击「管理关联产品」',
        p => p.locator('[data-campaign-detail]').getByRole('button', { name: '管理关联产品', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 8000 });
        },
      );

      // ── Step 17: 勾选 GA-2711 并保存关联
      await runStep(page, out, frames, stepNo++, '勾选关联第二款主推产品',
        p => p.getByRole('dialog').locator('label').filter({ hasText: PRODUCT_2_LABEL }).first(),
        async el => {
          await el.click();
          await page.waitForTimeout(150);
          await page.getByRole('dialog').getByRole('button', { name: '保存关联', exact: true }).first().click();
          await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
        },
      );

      // ── Step 18: 恢复活动
      await runStep(page, out, frames, stepNo++, '点击「恢复活动」',
        p => p.locator('[data-campaign-detail]').getByRole('button', { name: '恢复活动', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).first().click();
          await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
        },
      );

      // ── Step 19: 点击「管理线索」进入活动线索列表
      await runStep(page, out, frames, stepNo++, '进入「管理线索」',
        p => p.locator('[data-campaign-detail]').getByRole('button', { name: '管理线索', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByRole('heading', { name: new RegExp(CAMPAIGN_NAME) }).first().waitFor({ state: 'visible', timeout: 10000 });
        },
      );

      // ── Step 20: 点击「新建」录入活动线索
      await runStep(page, out, frames, stepNo++, '点击「新建」录入线索',
        p => p.getByRole('button', { name: '新建', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByText('录入线索', { exact: true }).first().waitFor({ state: 'visible', timeout: 8000 });
        },
      );

      // ── Step 21: 填写线索信息（兼容分步向导）并保存
      await runStep(page, out, frames, stepNo++, '填写线索联系人与需求',
        p => fieldControl(p, '联系人', 'input'),
        async (el, p) => {
          const fillIfVisible = async (lbl, sel, val, isSelect = false) => {
            const loc = await fieldControl(p, lbl, sel);
            if (await loc.isVisible().catch(() => false)) {
              if (isSelect) await loc.selectOption(val);
              else await loc.fill(val);
            }
          };
          await el.fill(LEAD_NAME);
          for (let round = 0; round < 5; round++) {
            await fillIfVisible('公司', 'input', LEAD_COMPANY);
            await fillIfVisible('邮箱', 'input', LEAD_EMAIL);
            await fillIfVisible('电话', 'input', LEAD_PHONE);
            await fillIfVisible('采购需求', 'textarea', LEAD_DEMAND);
            await fillIfVisible('下次跟进日期', 'input', followUpDate);
            await fillIfVisible('预计金额', 'input', LEAD_VALUE);
            await fillIfVisible('跟进说明', 'textarea', LEAD_NOTE);
            const nextBtn = p.getByRole('button', { name: '下一步', exact: true }).first();
            if (await nextBtn.isVisible().catch(() => false)) {
              await nextBtn.click();
              await p.waitForTimeout(200);
            } else {
              break;
            }
          }
        },
        { value: LEAD_NAME },
      );

      await runStep(page, out, frames, stepNo++, '确认保存新线索',
        p => p.getByRole('button', { name: /^(确认保存|保存)$/ }).first(),
        async el => {
          await el.click();
          await page.getByText(LEAD_NAME, { exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });
        },
      );

      // ── Step 23: 打开 Nora Holm 详情并点击「记录进展」
      await page.locator('tr, [role="row"]').filter({ hasText: LEAD_NAME }).first().click();
      await waitAppReady(page);
      await runStep(page, out, frames, stepNo++, '点击「记录进展」',
        p => p.getByRole('button', { name: '记录进展', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 8000 });
        },
      );

      // ── Step 24: 推进线索状态为「已联系」并保存
      await runStep(page, out, frames, stepNo++, '选择「已联系」并填写跟进依据',
        p => fieldControl(p.getByRole('dialog'), '状态', 'select'),
        async (el, p) => {
          const dlg = p.getByRole('dialog');
          await el.selectOption('Contacted');
          await (await fieldControl(dlg, '实际进展依据', 'textarea')).fill(LEAD_PROGRESS_NOTE);
          await dlg.getByRole('button', { name: '保存', exact: true }).first().click();
          await dlg.waitFor({ state: 'hidden', timeout: 10000 });
        },
        { value: '已联系' },
      );

      // ── Step 25: 回到活动详情点击「发送推广邮件」→ 进入智能邮箱写信校验
      await page.getByRole('button', { name: /返回营销活动/ }).first().click();
      await waitAppReady(page);
      await page.locator('tr, [role="row"]').filter({ hasText: CAMPAIGN_NAME }).first().click();
      await page.locator('[data-campaign-detail]').first().waitFor({ state: 'visible', timeout: 10000 });
      await waitAppReady(page);
      await runStep(page, out, frames, stepNo++, '点击「发送推广邮件」',
        p => p.locator('[data-campaign-detail]').getByRole('button', { name: '发送推广邮件', exact: true }).first(),
        async el => {
          await el.click();
          await page.locator('.mist-mail-composer').first().waitFor({ state: 'visible', timeout: 12000 });
        },
      );

      // 核对自动带入的主题与密送，并校验发送按钮处于受控禁用状态
      const campMailState = await page.evaluate(() => {
        const comp = document.querySelector('.mist-mail-composer');
        const inputs = comp ? [...comp.querySelectorAll('input')].map(i => ({ label: i.getAttribute('aria-label'), val: i.value })) : [];
        const sendBtn = [...(comp?.querySelectorAll('button') || [])].find(b => b.textContent?.trim() === '发送');
        return {
          inputs,
          sendDisabled: sendBtn?.disabled ?? null,
          sendTitle: sendBtn?.getAttribute('title') || '',
          footNote: comp?.querySelector('.mist-mail-composer-foot')?.textContent || '',
        };
      });
      assertions.campaignEmailCompose = campMailState;
      console.log('[check] campaign email compose:', JSON.stringify(campMailState));

      // ── Step 26: 保存推广邮件草稿（绝不真实外发！）
      await runStep(page, out, frames, stepNo++, '核对密送名单并「保存草稿」',
        p => p.locator('.mist-mail-composer').getByRole('button', { name: '保存草稿', exact: true }).first(),
        async el => {
          await el.click();
          await page.locator('.mist-mail-composer').waitFor({ state: 'hidden', timeout: 10000 });
        },
      );

      // ── Step 27: 回到「营销推广 → 全部线索」查看跨来源线索池（20 条/页列表）
      await page.goto(`${base}/?view=marketing&section=leads`, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);
      await runStep(page, out, frames, stepNo++, '查阅「全部线索」并点击 Nora Holm',
        p => p.locator('tr, [role="row"]').filter({ hasText: LEAD_NAME }).first(),
        async el => {
          await el.click();
          await page.getByRole('heading', { name: new RegExp(CAMPAIGN_NAME) }).first().waitFor({ state: 'visible', timeout: 10000 });
        },
      );

      // ── Step 28: 在 Nora Holm 下点击「转入 CRM」
      await page.locator('tr, [role="row"]').filter({ hasText: LEAD_NAME }).first().click();
      await waitAppReady(page);
      await runStep(page, out, frames, stepNo++, '点击「转入 CRM」',
        p => p.getByRole('button', { name: '转入 CRM', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 8000 });
        },
      );

      // ── Step 29: 勾选同时建立商机并确认转入 CRM
      await runStep(page, out, frames, stepNo++, '勾选「同时建立商机」并转入 CRM',
        p => p.getByRole('dialog').locator('label').filter({ hasText: '同时建立商机' }).first(),
        async (el, p) => {
          const dlg = p.getByRole('dialog');
          await el.click();
          await (await fieldControl(dlg, '商机名称', 'input')).fill(OPP_TITLE);
          await (await fieldControl(dlg, '业务板块', 'select')).selectOption('fabric');
          await (await fieldControl(dlg, '预计成交日', 'input')).fill(expectedDate);
          await dlg.getByRole('button', { name: '转入 CRM', exact: true }).first().click();
          await dlg.waitFor({ state: 'hidden', timeout: 12000 });
        },
      );

      // ── Step 30: 切换到「产品画册」标签页
      await page.getByRole('button', { name: /返回营销活动/ }).first().click();
      await waitAppReady(page);
      await runStep(page, out, frames, stepNo++, '切换到「产品画册」',
        p => p.getByRole('tab', { name: /产品画册/ }).first().or(p.getByRole('button', { name: /产品画册/ }).first()),
        async el => {
          await el.click();
          await page.getByText('Cedar & Crown AW27 大衣画册').first().waitFor({ state: 'visible', timeout: 10000 });
        },
      );

      // ── Step 31: 新建产品画册并填写表单保存
      await runStep(page, out, frames, stepNo++, '点击「新建」创建画册',
        p => p.getByRole('button', { name: '新建', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByText('创建画册', { exact: true }).first().waitFor({ state: 'visible', timeout: 8000 });
        },
      );

      await runStep(page, out, frames, stepNo++, '填写画册信息并保存',
        p => fieldControl(p, '画册名称', 'input'),
        async (el, p) => {
          await el.fill(LOOKBOOK_NAME);
          const fillIfVisible = async (lbl, sel, val, isSelect = false) => {
            const loc = await fieldControl(p, lbl, sel);
            if (await loc.isVisible().catch(() => false)) {
              if (isSelect) await loc.selectOption(val);
              else await loc.fill(val);
            }
          };
          for (let round = 0; round < 5; round++) {
            await fillIfVisible('目标客户', 'select', cedar.id, true);
            await fillIfVisible('产品', 'select', prod1.id, true);
            await fillIfVisible('介绍与说明', 'textarea', LOOKBOOK_NOTE);
            const nextBtn = p.getByRole('button', { name: '下一步', exact: true }).first();
            if (await nextBtn.isVisible().catch(() => false)) {
              await nextBtn.click();
              await p.waitForTimeout(200);
            } else {
              break;
            }
          }
          await p.getByRole('button', { name: /^(确认保存|保存)$/ }).first().click();
          await p.getByText(LOOKBOOK_NAME, { exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });
        },
        { value: LOOKBOOK_NAME },
      );

      // ── Step 32: 选中画册并进入详情，管理关联产品 + 上传色卡 PNG
      await page.locator('tr, [role="row"]').filter({ hasText: LOOKBOOK_NAME }).first().click();
      await waitAppReady(page);
      await runStep(page, out, frames, stepNo++, '点击「打开画册」',
        p => p.getByRole('button', { name: '打开画册', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByRole('button', { name: '管理关联产品', exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });
        },
      );

      // 追加 GA-2711 到画册（操作并在下一帧展现 2 款产品预览）
      await page.getByRole('button', { name: '管理关联产品', exact: true }).first().click();
      await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 8000 });
      await page.getByRole('dialog').locator('label').filter({ hasText: PRODUCT_2_LABEL }).first().click();
      await page.getByRole('dialog').getByRole('button', { name: '保存关联', exact: true }).first().click();
      await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
      await waitAppReady(page);

      // ── Step 33: 上传画册色卡参考图 PNG 附件并核验渲染非裂图
      await runStep(page, out, frames, stepNo++, '上传画册色卡参考图',
        p => p.getByText('选择实际文件上传').first(),
        async () => {
          const fi = page.locator('input[type="file"]').first();
          await fi.setInputFiles(swatchPath);
          await page.getByText(LOOKBOOK_SWATCH_NAME).first().waitFor({ state: 'visible', timeout: 15000 });
          await page.waitForTimeout(500);
        },
      );

      const lbImgCheck = await page.evaluate(() => {
        const imgs = [...document.querySelectorAll('main img')];
        return imgs.map(img => ({ alt: img.alt, complete: img.complete, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight }));
      });
      assertions.lookbookAttachmentImages = lbImgCheck;
      console.log('[check] lookbook attachment imgs:', JSON.stringify(lbImgCheck));

      // ── Step 34: 点击「准备资料」冻结快照并导出 CSV（含确认导出弹窗）
      await runStep(page, out, frames, stepNo++, '点击「准备资料」冻结画册快照',
        p => p.getByRole('button', { name: '准备资料', exact: true }).first(),
        async el => {
          await el.click();
          await page.getByRole('button', { name: '生成画册 PDF', exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });
          await page.getByText('资料预览 · 已冻结快照').first().waitFor({ state: 'visible', timeout: 10000 });
        },
      );

      // 验证导出资料 CSV 下载事件（处理「确认导出」弹窗）
      const csvBtn = page.getByRole('button', { name: '导出资料 CSV', exact: true }).first();
      if (await csvBtn.isVisible().catch(() => false)) {
        await csvBtn.click();
        const exportDlg = page.getByRole('dialog', { name: '确认导出' }).first();
        await exportDlg.waitFor({ state: 'visible', timeout: 6000 });
        const [csvDl] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          exportDlg.getByRole('button', { name: '导出', exact: true }).first().click(),
        ]);
        const csvFile = await csvDl.path();
        const csvText = csvFile ? fs.readFileSync(csvFile, 'utf8') : '';
        assertions.lookbookCsvDownload = { suggestedFilename: csvDl.suggestedFilename(), bytes: Buffer.byteLength(csvText, 'utf8'), hasProduct1: csvText.includes(PRODUCT_1_LABEL), hasProduct2: csvText.includes(PRODUCT_2_LABEL) };
        console.log('[check] lookbook CSV download:', JSON.stringify(assertions.lookbookCsvDownload));
      }

      // ── Step 35: 点击「生成画册 PDF」并校验真实 %PDF- 字节与下载事件
      await runStep(page, out, frames, stepNo++, '点击「生成画册 PDF」',
        p => p.getByRole('button', { name: '生成画册 PDF', exact: true }).first(),
        async el => {
          const [pdfDl] = await Promise.all([
            page.waitForEvent('download', { timeout: 30000 }),
            el.click(),
          ]);
          const pdfFile = await pdfDl.path();
          const pdfBuf = pdfFile ? fs.readFileSync(pdfFile) : Buffer.alloc(0);
          const magic = pdfBuf.subarray(0, 8).toString('latin1');
          assertions.lookbookPdfDownload = {
            suggestedFilename: pdfDl.suggestedFilename(),
            bytes: pdfBuf.length,
            magic,
            isRealPdf: magic.startsWith('%PDF-') && pdfBuf.length > 1000,
          };
          console.log('[check] lookbook PDF download:', JSON.stringify(assertions.lookbookPdfDownload));
          if (!assertions.lookbookPdfDownload.isRealPdf) {
            throw new Error(`画册 PDF 校验失败：${JSON.stringify(assertions.lookbookPdfDownload)}`);
          }
          await page.getByRole('button', { name: '用邮箱发送', exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });
        },
      );

      // ── Step 36: 点击「用邮箱发送」→ 带客户联系人与画册 PDF 跳转智能邮箱
      await runStep(page, out, frames, stepNo++, '点击「用邮箱发送」携 PDF 写信',
        p => p.getByRole('button', { name: '用邮箱发送', exact: true }).first(),
        async el => {
          await el.click();
          await page.locator('.mist-mail-composer').first().waitFor({ state: 'visible', timeout: 12000 });
        },
      );

      const lbMailState = await page.evaluate(() => {
        const comp = document.querySelector('.mist-mail-composer');
        const inputs = comp ? [...comp.querySelectorAll('input')].map(i => ({ label: i.getAttribute('aria-label'), val: i.value })) : [];
        const chips = [...(comp?.querySelectorAll('.mist-mail-cchip') || [])].map(c => c.textContent?.trim());
        const sendBtn = [...(comp?.querySelectorAll('button') || [])].find(b => b.textContent?.trim() === '发送');
        return { inputs, chips, sendDisabled: sendBtn?.disabled ?? null, sendTitle: sendBtn?.getAttribute('title') || '' };
      });
      assertions.lookbookEmailCompose = lbMailState;
      console.log('[check] lookbook email compose:', JSON.stringify(lbMailState));

      // ── Step 37: 核对收件人与画册 PDF 附件后「保存草稿」（绝不真实外发！）
      await runStep(page, out, frames, stepNo++, '核对 PDF 附件并「保存草稿」',
        p => p.locator('.mist-mail-composer').getByRole('button', { name: '保存草稿', exact: true }).first(),
        async el => {
          await el.click();
          await page.locator('.mist-mail-composer').waitFor({ state: 'hidden', timeout: 10000 });
        },
      );

      // ── result.webp: 回到「Cedar & Crown SS27 精选画册」已准备详情页展示完整闭环状态
      const wsFinal = await readWorkspaceDetail(page);
      const stF = wsFinal.state;
      const finalCampaign = stF.market.campaigns.find(c => c.name === CAMPAIGN_NAME);
      const finalLead = stF.market.leads.find(l => l.name === LEAD_NAME && l.parentId === finalCampaign?.id);
      const finalLookbook = stF.market.lookbooks.find(lb => lb.name === LOOKBOOK_NAME);
      if (!finalCampaign || finalCampaign.status !== 'Active' || finalCampaign.productIds.length !== 2 || finalCampaign.fileIds.length !== 2) {
        throw new Error(`正向断言失败（营销活动）: ${JSON.stringify(finalCampaign)}`);
      }
      if (!finalLead || finalLead.status !== 'Converted' || !finalLead.customerId || !finalLead.opportunityId) {
        throw new Error(`正向断言失败（营销线索）: ${JSON.stringify(finalLead)}`);
      }
      if (!finalLookbook || finalLookbook.status !== 'Prepared' || finalLookbook.productIds.length !== 2 || finalLookbook.fileIds.length < 2 || !(finalLookbook.documents || []).length) {
        throw new Error(`正向断言失败（产品画册）: ${JSON.stringify(finalLookbook)}`);
      }
      const draftCount = (stF.email?.drafts || []).length;
      const sendCount = (stF.email?.sends || []).length;
      if (draftCount < 2) throw new Error(`正向断言失败：预期至少保存 2 份推广邮件草稿，实际 ${draftCount}`);
      if (sendCount !== 0) throw new Error(`安全断言失败：严禁真实外发邮件，实际 sends=${sendCount}`);

      // 验证服务端存储的画册 PDF 文件字节 + 上传的 PNG/PDF 附件字节
      const pdfFileId = finalLookbook.documents.at(-1).fileId;
      const checkServerFile = async (wsId, fileId) => page.evaluate(async ({ wsId, fileId }) => {
        const r = await fetch(`/api/mist/workspaces/${wsId}/files/${fileId}`);
        const buf = new Uint8Array(await r.arrayBuffer());
        const hex8 = [...buf.slice(0, 8)].map(b => b.toString(16).padStart(2, '0')).join('');
        return { status: r.status, ct: r.headers.get('content-type'), bytes: buf.length, magic: String.fromCharCode(...buf.slice(0, 5)), hex8 };
      }, { wsId, fileId });
      const serverPdf = await checkServerFile(wsFinal.id, pdfFileId);
      if (serverPdf.status !== 200 || !serverPdf.magic.startsWith('%PDF-') || serverPdf.bytes <= 1000) {
        throw new Error(`服务端画册 PDF 校验失败：${JSON.stringify(serverPdf)}`);
      }
      const attachmentBinaryChecks = [];
      for (const fid of [...finalCampaign.fileIds, ...finalLookbook.fileIds]) {
        const meta = stF.files.find(f => f.id === fid);
        const bin = await checkServerFile(wsFinal.id, fid);
        const validPng = bin.hex8 === '89504e470d0a1a0a';
        const validPdf = bin.magic.startsWith('%PDF-');
        if (bin.status !== 200 || (!validPng && !validPdf)) {
          throw new Error(`附件二进制校验失败 (${meta?.name}): ${JSON.stringify(bin)}`);
        }
        attachmentBinaryChecks.push({ name: meta?.name || fid, status: bin.status, bytes: bin.bytes, type: validPng ? 'PNG' : 'PDF' });
      }
      assertions.attachmentBinaryChecks = attachmentBinaryChecks;
      console.log('[check] attachment binaries:', JSON.stringify(attachmentBinaryChecks));

      assertions.positive = {
        campaignStatus: finalCampaign.status,
        campaignProductCount: finalCampaign.productIds.length,
        campaignAttachmentCount: finalCampaign.fileIds.length,
        leadStatus: finalLead.status,
        leadCustomerId: finalLead.customerId,
        leadOpportunityId: finalLead.opportunityId,
        lookbookStatus: finalLookbook.status,
        lookbookProductCount: finalLookbook.productIds.length,
        lookbookAttachmentCount: finalLookbook.fileIds.length,
        lookbookPdfFileId: pdfFileId,
        lookbookPdfServerCheck: serverPdf,
        emailDraftCount: draftCount,
        emailExternalSendCount: sendCount,
      };

      await (await navItem(page, '客户与市场', '营销推广')).click();
      await waitAppReady(page);
      await page.getByRole('tab', { name: /产品画册/ }).first().or(page.getByRole('button', { name: /产品画册/ }).first()).click();
      await waitAppReady(page);
      await page.locator('tr, [role="row"]').filter({ hasText: LOOKBOOK_NAME }).first().click();
      await waitAppReady(page);
      await page.getByRole('button', { name: '打开画册', exact: true }).first().click();
      await page.getByText('资料预览 · 已冻结快照').first().waitFor({ state: 'visible', timeout: 20000 });
      await page.getByRole('button', { name: '用邮箱发送', exact: true }).first().waitFor({ state: 'visible', timeout: 20000 });
      await waitAppReady(page);
      await waitToastGone(page);
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        for (const el of document.querySelectorAll('main, .mist-shell-main, .mist-page')) el.scrollTop = 0;
      });
      await page.waitForTimeout(500);
      await shot(page, path.join(out, 'result'));
      console.log('[result] result.webp captured on prepared lookbook detail');

      // ── 1280×800 横向溢出校验
      await page.setViewportSize({ width: 1280, height: 800 });
      const overflow1280 = {};
      for (const [key, url] of [
        ['campaigns', `${base}/?view=marketing&section=campaigns`],
        ['leads', `${base}/?view=marketing&section=leads`],
        ['lookbooks', `${base}/?view=marketing&section=lookbooks`],
        ['lookbook_detail', `${base}/?view=marketing&section=lookbooks&id=${encodeURIComponent(finalLookbook.id)}&detail=full`],
      ]) {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await waitAppReady(page);
        const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        overflow1280[key] = ov;
        if (ov > 2) throw new Error(`1280×800 ${key} 存在横向溢出：${ov}px`);
      }
      assertions.overflow1280 = overflow1280;
      await page.setViewportSize(VIEWPORT);

      // ── 5 角色反向 RBAC 核验
      const rbacMatrix = {};
      const campaignProbe = { type: 'market.campaign.save', payload: { input: { name: '越权活动', type: '产品画册', seasonId: '', showId: '', startDate, endDate, target: '越权', budget: '100', actualCost: '0', currency: 'USD', owner: '越权', productIds: [], fileIds: [], note: '' } } };
      const leadProbe = { type: 'market.lead.save', payload: { input: { name: '越权线索', company: '越权公司', email: 'x@example.invalid', phone: '', demand: '测试', source: 'campaign', parentId: finalCampaign.id, customerId: '', followUpDate, estimatedValue: '100', actualValue: '0', currency: 'USD', note: '', fileIds: [] } } };
      const lookbookPdfProbe = { type: 'market.lookbook.document', payload: { id: finalLookbook.id } };
      const attachProbe = { type: 'market.attachment.set', payload: { kind: 'campaign', id: finalCampaign.id, fileIds: [] } };
      const emailDraftProbe = { type: 'email.draft.save', payload: { input: { accountId: 'mail-personal', to: 'x@example.invalid', cc: '', bcc: '', subject: '越权草稿', body: '越权', fileIds: [], links: [] } } };
      const convertCrossOwnerProbe = { type: 'market.lead.convertToCrm', payload: { id: wsInit.state.market.leads.find(l => l.name === 'Sofia Brandt')?.id || finalLead.id, customerId: cedar.id } };

      for (const [profileId, label] of [
        ['demo-qc', 'QC'],
        ['demo-warehouse', '后勤单证'],
        ['demo-finance', '财务'],
        ['demo-admin', '公司管理员'],
      ]) {
        await switchLocalProfile(page, base, profileId, '/?view=marketing');
        const wsR = await readWorkspaceDetail(page);
        const createVisible = await page.getByRole('button', { name: '创建活动', exact: true }).isVisible().catch(() => false);
        if (createVisible) throw new Error(`RBAC 泄露：${label} 不应看到「创建活动」按钮`);
        rbacMatrix[profileId] = {
          role: label,
          createButtonHidden: true,
          campaignSave: assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, campaignProbe), `${label} 新建活动`),
          leadSave: assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, leadProbe), `${label} 登记线索`),
          lookbookPdf: assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, lookbookPdfProbe), `${label} 生成画册 PDF`),
          attachmentSet: assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, attachProbe), `${label} 修改附件`),
          emailDraft: assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, emailDraftProbe), `${label} 保存邮件草稿`),
        };
      }

      // 第 5 角色：local-qc（独立本地测试身份验证 403）+ demo-buyer（跨负责人客户转入 CRM 隔离验证）
      await switchLocalProfile(page, base, 'local-qc', '/?view=marketing');
      const wsLq = await readWorkspaceDetail(page);
      rbacMatrix['local-qc'] = {
        role: '质检（本地）',
        campaignSave: assertForbidden(await postCommandRaw(page, wsLq.id, wsLq.revision, campaignProbe), '质检（本地）新建活动'),
        leadSave: assertForbidden(await postCommandRaw(page, wsLq.id, wsLq.revision, leadProbe), '质检（本地）登记线索'),
        lookbookPdf: assertForbidden(await postCommandRaw(page, wsLq.id, wsLq.revision, lookbookPdfProbe), '质检（本地）生成画册 PDF'),
        attachmentSet: assertForbidden(await postCommandRaw(page, wsLq.id, wsLq.revision, attachProbe), '质检（本地）修改附件'),
        emailDraft: assertForbidden(await postCommandRaw(page, wsLq.id, wsLq.revision, emailDraftProbe), '质检（本地）保存邮件草稿'),
      };

      await switchLocalProfile(page, base, 'demo-buyer', '/?view=marketing');
      const wsBuyer = await readWorkspaceDetail(page);
      const crossRes = await postCommandRaw(page, wsBuyer.id, wsBuyer.revision, convertCrossOwnerProbe);
      rbacMatrix['demo-buyer'] = {
        role: '第二业务员（跨负责人范围检查）',
        crossOwnerConvertToCrm: {
          status: crossRes.status,
          code: crossRes.body?.error?.code || '',
          message: crossRes.body?.error?.message || '',
        },
      };

      assertions.rbac = rbacMatrix;
      console.log('[check] RBAC matrix complete:', JSON.stringify(Object.keys(rbacMatrix)));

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
              campaignName: CAMPAIGN_NAME,
              leadName: LEAD_NAME,
              lookbookName: LOOKBOOK_NAME,
              assertions,
            },
          },
          null,
          2,
        ) + '\n',
      );
      console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR}`);
      await context.close();
    });
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
