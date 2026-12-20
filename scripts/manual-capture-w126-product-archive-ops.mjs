#!/usr/bin/env node
/**
 * Wave 126 实景互动动画课独立采集脚本（MEGA 第 101 课 · 六合一里程碑）：
 * product-archive-ops — 【业务员/主管】产品数字档案全生命周期操作
 *
 * 覆盖 wiki/matrix/coverage.json 中的全部 6 个剩余数字档案任务：
 *   1. product-from-version    （从 QC 通过的开发版本建立产品档案，market.product.fromVersion）
 *   2. product-attachments     （上传产品图片与附件、设定主图与移除关联，market.attachment.set）
 *   3. product-customer-codes  （为产品维护各客户的客户编码，market.product.save）
 *   4. product-import          （批量导入产品档案：下模板 → 错批整批拦截 → 修正导入，market.import）
 *   5. product-status          （归档或恢复产品档案及状态筛选，market.product.status）
 *   6. product-to-dev-order    （从产品档案发起同类开发或复购下单，预填跳转核验）
 *
 * 严格遵循：
 *   - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800），并同步校验 1280×800 零横向溢出
 *   - 每步 target 来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 *   - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 *   - 强校验 res?.mode === 'local'（初始 GET 与每次 POST 切换身份双校验）
 *   - 真实正/反向 RBAC 权限断言（qc / finance / logistics 无写入入口且 5 个写入命令严格 403）
 *   - 业务规则前置拦截断言（QC 不通过版本禁止建档；已归档档案禁止编辑/改附件）
 *   - 真实上传生成的高清 PNG 服装工作室示意图与合规 PDF，并断言 img.complete && img.naturalWidth > 0
 *   - 浮标重叠阻断、空白帧阻断、pageerror 阻断
 *   - 零硬编码用户目录路径；仅使用模拟虚构数据
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const { chromium } = require('playwright');

const RAW_BASE = process.env.MANUAL_CAPTURE_BASE || '';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(RAW_BASE) || RAW_BASE.endsWith(':3001')) {
  throw new Error('必须通过 MANUAL_CAPTURE_BASE 传入本地隔离 http://127.0.0.1:<随机高端口>（严禁 3001）');
}
const BASE = RAW_BASE;
const LESSON_DIR = 'product-archive-ops';
const VIEWPORT = { width: 1440, height: 900 };

const TARGET_DEV_ID = 'DEV-G-2026-030';
const TARGET_VERSION_LABEL = 'R1-A-2'; // 远山服装 (已返样，待 QC)
const REJECTED_DEV_ID = 'DEV-G-2026-021';

const NEW_SKU = 'GA-2788';
const NEW_NAME = '雾蓝精纺羊毛西装';
const CUST_CODE_1 = 'CC-AW27-SUIT-088';
const CUST_CODE_2 = 'NW-2788-BL';
const IMPORT_SKU_1 = 'FB-2791';
const IMPORT_NAME_1 = '精纺人字纹羊毛呢';
const IMPORT_SKU_2 = 'TR-0391';
const IMPORT_NAME_2 = '天然贝壳四眼扣 18L';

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
    if (dirty) throw new Error('应用源码存在未提交改动：\n' + dirty);
  }
  return git(['rev-parse', 'HEAD']);
}

const COMMIT = softwareCommit();

function buildMinimalPdf(titleText) {
  const safe = titleText.replace(/[^\x20-\x7E]/g, ' ');
  const stream = `BT /F1 16 Tf 60 740 Td (Bambook Tech Pack) Tj 0 -28 Td /F1 12 Tf (${safe}) Tj 0 -22 Td (SKU: GA-2788  Color: Mist Blue  Size: M) Tj 0 -22 Td (Shell: 240g/m2 Worsted Wool  Lining: Bemberg) Tj ET`;
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 595 842] /Contents 5 0 R >> endobj\n',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
    `5 0 obj << /Length ${Buffer.byteLength(stream, 'ascii')} >> stream\n${stream}\nendstream endobj\n`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += o;
  }
  const xrefPos = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

async function generateProductPng(page, filePath, { variant }) {
  const isFront = variant === 'front';
  const dataUrl = await page.evaluate(({ isFront }) => {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 800;
    const ctx = c.getContext('2d');

    // Clean warm studio backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, 800);
    bg.addColorStop(0, '#f4f2ee');
    bg.addColorStop(1, '#e6e3dc');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 640, 800);

    // Subtle soft studio spotlight
    const rad = ctx.createRadialGradient(320, 320, 40, 320, 360, 360);
    rad.addColorStop(0, 'rgba(255,255,255,0.75)');
    rad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = rad;
    ctx.fillRect(0, 0, 640, 800);

    // Ground shadow
    ctx.fillStyle = 'rgba(40,52,68,0.12)';
    ctx.beginPath();
    ctx.ellipse(320, 686, 150, 18, 0, 0, Math.PI * 2);
    ctx.fill();

    // Mist-blue worsted wool blazer silhouette
    const suitGrad = ctx.createLinearGradient(160, 120, 480, 640);
    suitGrad.addColorStop(0, '#627c96');
    suitGrad.addColorStop(0.5, '#4e6882');
    suitGrad.addColorStop(1, '#3d536a');
    ctx.fillStyle = suitGrad;

    ctx.beginPath();
    ctx.moveTo(255, 130);
    ctx.quadraticCurveTo(320, 152, 385, 130);
    ctx.lineTo(492, 186);
    ctx.lineTo(525, 520);
    ctx.lineTo(458, 528);
    ctx.lineTo(432, 300);
    ctx.lineTo(445, 650);
    ctx.lineTo(326, 650);
    if (isFront) {
      ctx.lineTo(320, 636);
      ctx.lineTo(314, 650);
    }
    ctx.lineTo(195, 650);
    ctx.lineTo(208, 300);
    ctx.lineTo(182, 528);
    ctx.lineTo(115, 520);
    ctx.lineTo(148, 186);
    ctx.closePath();
    ctx.fill();

    // Subtle fabric twill weave overlay clipped to garment
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    for (let i = -800; i < 1400; i += 8) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + 400, 800);
      ctx.stroke();
    }
    ctx.restore();

    if (isFront) {
      // Inner shirt / collar V
      ctx.fillStyle = '#ece9e2';
      ctx.beginPath();
      ctx.moveTo(268, 134);
      ctx.lineTo(320, 355);
      ctx.lineTo(372, 134);
      ctx.closePath();
      ctx.fill();

      // Lapels
      ctx.fillStyle = '#58728c';
      ctx.strokeStyle = '#334659';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(268, 134);
      ctx.lineTo(212, 224);
      ctx.lineTo(240, 240);
      ctx.lineTo(222, 275);
      ctx.lineTo(320, 392);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(372, 134);
      ctx.lineTo(428, 224);
      ctx.lineTo(400, 240);
      ctx.lineTo(418, 275);
      ctx.lineTo(320, 392);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Center seam & buttons
      ctx.strokeStyle = '#2c3d4e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(320, 392);
      ctx.lineTo(320, 640);
      ctx.stroke();

      for (const by of [430, 488]) {
        ctx.fillStyle = '#2b323b';
        ctx.beginPath();
        ctx.arc(334, by, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#7f8c9a';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Breast welt pocket & hip flap pockets
      ctx.strokeStyle = '#2f4152';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(368, 294);
      ctx.lineTo(420, 286);
      ctx.stroke();

      ctx.fillStyle = '#476079';
      ctx.strokeStyle = '#2f4152';
      ctx.lineWidth = 2;
      for (const px of [214, 366]) {
        ctx.fillRect(px, 476, 62, 16);
        ctx.strokeRect(px, 476, 62, 16);
      }
    } else {
      // Back center seam & vent
      ctx.strokeStyle = '#2e4052';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(320, 144);
      ctx.lineTo(320, 648);
      ctx.stroke();

      // Back yoke curve & princess seams
      ctx.strokeStyle = 'rgba(30,45,60,0.45)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(160, 224);
      ctx.quadraticCurveTo(320, 240, 480, 224);
      ctx.stroke();
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(320 + dir * 92, 232);
        ctx.quadraticCurveTo(320 + dir * 70, 400, 320 + dir * 88, 646);
        ctx.stroke();
      }

      // Center back vent
      ctx.fillStyle = '#2c3d4d';
      ctx.fillRect(317, 540, 6, 108);

      // Detail callout badge (swatches)
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.strokeStyle = '#d3cec4';
      ctx.lineWidth = 1.5;
      ctx.fillRect(424, 58, 166, 98);
      ctx.strokeRect(424, 58, 166, 98);
      ctx.fillStyle = '#4f6880';
      ctx.fillRect(438, 74, 42, 42);
      ctx.strokeStyle = '#2b3d4f';
      ctx.strokeRect(438, 74, 42, 42);
      ctx.fillStyle = '#2c333a';
      ctx.font = '600 13px sans-serif';
      ctx.fillText('240g/m² 精纺羊毛', 490, 92);
      ctx.fillStyle = '#68717c';
      ctx.font = '12px sans-serif';
      ctx.fillText('后背双开省 · 中开衩', 490, 114);
      ctx.fillText('背面细节视图', 438, 140);
    }

    // Minimalist editorial label at bottom
    ctx.fillStyle = '#232830';
    ctx.font = '600 18px sans-serif';
    ctx.fillText(isFront ? 'GA-2788 · 雾蓝精纺羊毛西装' : 'GA-2788 · 背面工艺与缝线', 40, 742);
    ctx.fillStyle = '#6c727c';
    ctx.font = '13px sans-serif';
    ctx.fillText(isFront ? 'FRONT VIEW  ·  AW27  ·  240g/m² WORSTED WOOL' : 'BACK VIEW  ·  CENTER VENT  ·  SIZE M REFERENCE', 40, 766);

    return c.toDataURL('image/png');
  }, { isFront });
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
}

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 });
  await page.locator('.bds-auth-entrance, .bds-auth-entrance-anchor').first().waitFor({ state: 'hidden', timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(420);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const main = document.querySelector('main');
      const hasText = !!main && (main.textContent || '').trim().length > 20;
      return hasSkel || !hasText;
    });
    if (!busy) break;
    await page.waitForTimeout(180);
  }
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(280);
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
    const ws = list.workspaces?.[0];
    if (!ws) throw new Error('未找到本地演示公司');
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return detail.workspace || detail;
  });
}

async function postCommandRaw(page, wsId, expectedRevision, command) {
  const reqId = randomUUID();
  return page.evaluate(
    async ({ wsId, expectedRevision, command, reqId }) => {
      const r = await fetch(`/api/mist/workspaces/${encodeURIComponent(wsId)}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: reqId, expectedRevision, command }),
      });
      const text = await r.text();
      let body = null;
      try { body = JSON.parse(text); } catch { body = { raw: text }; }
      return { status: r.status, body };
    },
    { wsId, expectedRevision, command, reqId },
  );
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
  await page.waitForTimeout(240);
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
        (hit === el || el.contains(hit) || hit.contains(el) ||
          !!hit.closest('label')?.contains(el) || !!el.closest('label')?.contains(hit))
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
    const sample = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let minL = 255, maxL = 0;
    const stepPx = Math.max(1, Math.floor((canvas.width * canvas.height) / 2000));
    for (let i = 0; i < sample.length; i += stepPx * 4) {
      const l = 0.299 * sample[i] + 0.587 * sample[i + 1] + 0.114 * sample[i + 2];
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
    return {
      webp: canvas.toDataURL('image/webp', 0.86).split(',')[1],
      blank: (maxL - minL) < 8,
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

async function waitForLoadedStageImage(page, label) {
  for (let i = 0; i < 40; i++) {
    const info = await page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll('.mist-stage img, section[aria-label="产品图片"] img'));
      if (!imgs.length) return { count: 0, ok: false };
      const img = imgs[0];
      return { count: imgs.length, ok: img.complete && img.naturalWidth > 0, w: img.naturalWidth, h: img.naturalHeight };
    });
    if (info.ok) {
      console.log(`IMAGE OK (${label}): ${info.w}x${info.h}`);
      return info;
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`产品主图未能正常加载（${label}）`);
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w126-product-assets-'));
  const frontPng = path.join(tmpDir, 'GA-2788-正面主图.png');
  const backPng = path.join(tmpDir, 'GA-2788-背面细节图.png');
  const specPdf = path.join(tmpDir, 'GA-2788-工艺规格单.pdf');
  const tempPdf = path.join(tmpDir, 'GA-2788-临时色卡说明.pdf');
  const badCsv = path.join(tmpDir, '产品档案批量导入-含错误行.csv');
  const goodCsv = path.join(tmpDir, '产品档案批量导入-修正版.csv');

  fs.writeFileSync(specPdf, buildMinimalPdf('GA-2788 Mist Blue Worsted Suit Spec'));
  fs.writeFileSync(tempPdf, buildMinimalPdf('GA-2788 Temp Swatch Memo'));

  const CSV_HEADER = '公司产品编码,名称,类别,季节,供应商,供应商货号,成分,规格,颜色,单位,成本价,成本币种,参考售价,备注';
  fs.writeFileSync(badCsv, '\uFEFF' + [
    CSV_HEADER,
    `${IMPORT_SKU_1},${IMPORT_NAME_1},面料,AW27,SUP-0003,HS-HB2791,90%羊毛 10%锦纶,480g/m² 148cm,深灰,米,42.50,CNY,62.00,冬季大衣备用`,
    `GA-2711,重复编码校验示例,成衣,AW27,SUP-0001,JN-DUP,羊毛,M,深蓝,件,58.00,USD,72.50,测试重复编码`,
    `FB-2799,供应商不存在示例,面料,AW27,SUP-9999,XX-01,100%棉,220g/m² 150cm,本白,米,15.00,CNY,24.00,测试供应商不存在`,
  ].join('\n') + '\n', 'utf8');
  fs.writeFileSync(goodCsv, '\uFEFF' + [
    CSV_HEADER,
    `${IMPORT_SKU_1},${IMPORT_NAME_1},面料,AW27,SUP-0003,HS-HB2791,90%羊毛 10%锦纶,480g/m² 148cm,深灰,米,42.50,CNY,62.00,冬季大衣备用`,
    `${IMPORT_SKU_2},${IMPORT_NAME_2},辅料,AW27,SUP-0004,BT-SH18,天然贝壳,18L / 11.5mm,本白,粒,0.35,CNY,0.58,西装袖口扣`,
  ].join('\n') + '\n', 'utf8');

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));

  const frames = [];
  const step = (label, locatorFn, actFn, options) => runStep(page, out, frames, frames.length + 1, label, locatorFn, actFn, options);
  const assertions = {
    precondition: {},
    fromVersion: {},
    attachments: {},
    customerCodes: {},
    import: {},
    status: {},
    toDevOrder: {},
    exports: {},
    overflow1280: {},
    rbac: {},
  };

  try {
    await generateProductPng(page, frontPng, { variant: 'front' });
    await generateProductPng(page, backPng, { variant: 'back' });

    // ─── 前置准备：以 demo-qc (许言) 对已返样的 DEV-G-2026-030 / R1-A-2 登记 QC 通过 ───
    await switchLocalProfile(page, 'demo-qc', '/?view=dashboard');
    let wsQc = await readWorkspaceDetail(page);
    const targetVer = wsQc.state.versions.find(v => v.devId === TARGET_DEV_ID && v.label === TARGET_VERSION_LABEL)
      || wsQc.state.versions.find(v => v.devId === TARGET_DEV_ID && !!v.returnedAt);
    if (!targetVer) throw new Error(`找不到目标开发版本 ${TARGET_DEV_ID} / ${TARGET_VERSION_LABEL}`);
    const TARGET_VERSION_ID = targetVer.id;
    const rejectedVer = wsQc.state.versions.find(v => v.devId === REJECTED_DEV_ID && v.qc?.result === 'reject');
    if (!rejectedVer) throw new Error(`找不到 QC 不通过的对照版本 ${REJECTED_DEV_ID}`);
    const REJECTED_VERSION_ID = rejectedVer.id;
    if (!targetVer.qc) {
      const qcRes = await postCommandRaw(page, wsQc.id, wsQc.revision, {
        type: 'development.recordQc',
        payload: {
          devId: TARGET_DEV_ID,
          versionId: TARGET_VERSION_ID,
          domain: 'garment',
          qc: {
            result: 'pass',
            reviewer: '许言',
            reviewedAt: new Date().toISOString(),
            report: 'QC-G-2026-0412',
            opinion: '首样尺寸与袖笼活动量符合版型要求，缝制工整，同意进入建档。',
          },
        },
      });
      if (qcRes.status < 200 || qcRes.status >= 300) {
        throw new Error(`前置 QC 通过写入失败：${qcRes.status} ${JSON.stringify(qcRes.body)}`);
      }
      assertions.precondition.qcRecorded = { devId: TARGET_DEV_ID, versionId: TARGET_VERSION_ID, report: 'QC-G-2026-0412', status: qcRes.status };
      console.log('PRECONDITION QC PASS recorded:', assertions.precondition.qcRecorded);
    } else {
      assertions.precondition.qcAlreadyPresent = targetVer.qc.result;
    }

    // ─── 切换为业务员 demo-sales (顾言) 开始 6 合 1 实机录制 ───
    await switchLocalProfile(page, 'demo-sales', '/?view=dashboard');

    // 验证业务前置拦截（以有权限的业务员身份）：QC 不通过的开发版本禁止建档
    const wsSalesPre = await readWorkspaceDetail(page);
    const badVerRes = await postCommandRaw(page, wsSalesPre.id, wsSalesPre.revision, {
      type: 'market.product.fromVersion',
      payload: { devId: REJECTED_DEV_ID, versionId: REJECTED_VERSION_ID, sku: 'GA-REJECT-BLOCK', name: '拦截测试款' },
    });
    assertions.precondition.rejectedVersionBlocked = { status: badVerRes.status, message: badVerRes.body?.error?.message || '' };
    if (badVerRes.status !== 400 && badVerRes.status !== 409 && badVerRes.status !== 422) {
      throw new Error(`QC 不通过版本未按业务规则拦截：${JSON.stringify(badVerRes)}`);
    }
    console.log('PRECONDITION rejected version blocked:', assertions.precondition.rejectedVersionBlocked);

    // ========== PART 1: product-from-version ==========
    await step(
      '在左侧「订单履约」下点击「数字档案」',
      p => navItem(p, '订单履约', '数字档案'),
      el => el.click(),
    );

    await step(
      '点击顶部「从开发版本建档」',
      p => p.locator('[data-ai-guide="products.from-version"]').first(),
      el => el.click(),
    );

    // 表单打开：选中 DEV-G-2026-030 / R1-A-2 / 远山服装
    await step(
      '选择已通过 QC 的开发版本（DEV-G-2026-030 / R1-A-2）',
      p => p.getByLabel('准确开发版本', { exact: false }).first(),
      async el => {
        const val = await el.evaluate((sel, target) => {
          const opt = Array.from(sel.options).find(o => o.value === target || o.text.includes('DEV-G-2026-030'));
          return opt ? opt.value : '';
        }, TARGET_VERSION_ID);
        if (!val) throw new Error('准确开发版本下拉中未找到 DEV-G-2026-030 / R1-A-2');
        await el.selectOption(val);
        await page.waitForTimeout(200);
      },
      { value: 'DEV-G-2026-030 / R1-A-2 / 远山服装' },
    );

    await step(
      '填写公司产品编码 GA-2788',
      p => p.getByLabel('公司产品编码', { exact: false }).first(),
      el => el.fill(NEW_SKU),
      { value: NEW_SKU },
    );

    await step(
      '填写产品名称 雾蓝精纺羊毛西装',
      p => p.getByLabel('产品名称', { exact: false }).first(),
      el => el.fill(NEW_NAME),
      { value: NEW_NAME },
    );

    await step(
      '点击「保存」提交从开发版本建档',
      p => p.getByRole('button', { name: /^(保存|确认保存|提交|创建)$/ }).first(),
      el => el.click(),
    );

    // 等待自动跳转并核对 GA-2788 来源链
    await page.getByText(NEW_SKU).first().waitFor({ state: 'visible', timeout: 15000 });
    const wsAfterFromVer = await readWorkspaceDetail(page);
    const createdProduct = wsAfterFromVer.state.market.products.find(x => x.sku === NEW_SKU);
    if (!createdProduct || createdProduct.sourceVersionId !== TARGET_VERSION_ID || createdProduct.sourceDevId !== TARGET_DEV_ID) {
      throw new Error(`GA-2788 建档或来源链校验失败：${JSON.stringify(createdProduct)}`);
    }
    assertions.fromVersion = {
      id: createdProduct.id,
      sku: createdProduct.sku,
      name: createdProduct.name,
      sourceDevId: createdProduct.sourceDevId,
      sourceVersionId: createdProduct.sourceVersionId,
    };
    console.log('FROM VERSION OK:', assertions.fromVersion);

    // 打开完整详情页（若当前在预览抽屉，则点击「打开产品档案」）
    const openFullBtn = page.getByRole('button', { name: '打开产品档案', exact: true }).first();
    if (await openFullBtn.isVisible().catch(() => false)) {
      await step(
        '点击「打开产品档案」进入完整详情页',
        () => openFullBtn,
        el => el.click(),
      );
    }

    await step(
      '核对「来源链」已完整带出开发案、版本与 QC 结论',
      p => p.locator('section[aria-label="来源链"]').first(),
      async () => {},
    );

    // ========== PART 2: product-attachments ==========
    await step(
      '定位到「附件与凭据」上传区准备上传主图与规格单',
      p => p.locator('.mist-card').filter({ hasText: '附件与凭据' }).locator('.mist-upload, [role="button"], button').first(),
      async () => {
        // 真实一次上传首张正面主图 + 工艺规格 PDF + 临时色卡说明 PDF
        const fileInput = page.locator('input[type="file"]').last();
        await fileInput.setInputFiles([frontPng, specPdf, tempPdf]);
        await page.getByText('GA-2788-正面主图.png').first().waitFor({ state: 'visible', timeout: 15000 });
        await page.getByText('GA-2788-工艺规格单.pdf').first().waitFor({ state: 'visible', timeout: 15000 });
        await page.getByText('GA-2788-临时色卡说明.pdf').first().waitFor({ state: 'visible', timeout: 15000 });
        await waitForLoadedStageImage(page, 'after-front-upload');
      },
    );

    // 帧：正面图已标注「主图」，PDF 无图片角色；同时上传背面细节图
    await step(
      '核对首张图片自动标为「主图」，并继续上传背面细节图',
      p => p.locator('.mist-card').filter({ hasText: '附件与凭据' }).first(),
      async () => {
        const fileInput = page.locator('input[type="file"]').last();
        await fileInput.setInputFiles([backPng]);
        await page.getByText('GA-2788-背面细节图.png').first().waitFor({ state: 'visible', timeout: 15000 });
        await page.waitForTimeout(500);
      },
    );

    // 帧：点击背面细节图行的「设为主图」
    await step(
      '点击背面细节图行的「设为主图」互换主图顺序',
      p => p.locator('.mist-card').filter({ hasText: '附件与凭据' }).locator('.mist-row').filter({ hasText: 'GA-2788-背面细节图.png' }).getByText('设为主图', { exact: true }).first(),
      async el => {
        await el.click();
        await page.waitForTimeout(700);
        await waitForLoadedStageImage(page, 'after-swap-to-back');
      },
    );

    // 验证主图确实换到了背面细节图
    const wsBackMain = await readWorkspaceDetail(page);
    const prodBackMain = wsBackMain.state.market.products.find(x => x.id === createdProduct.id);
    const firstFileAfterSwap = wsBackMain.state.files.find(f => f.id === prodBackMain.fileIds[0]);
    if (!firstFileAfterSwap?.name.includes('背面')) {
      throw new Error(`设为主图未生效，首位文件为：${firstFileAfterSwap?.name}`);
    }
    assertions.attachments.swappedToBack = firstFileAfterSwap.name;

    // 切回正面主图
    await step(
      '确认背面图已设为主图，再将正面主图切回首位',
      p => p.locator('.mist-card').filter({ hasText: '附件与凭据' }).locator('.mist-row').filter({ hasText: 'GA-2788-正面主图.png' }).getByText('设为主图', { exact: true }).first(),
      async el => {
        await el.click();
        await page.waitForTimeout(700);
        await waitForLoadedStageImage(page, 'after-swap-back-to-front');
      },
    );

    // 移除临时色卡说明 PDF（只解除关联，保留文件记录）
    await step(
      '点击临时色卡说明 PDF 的「移除」解除产品关联',
      p => p.locator('.mist-card').filter({ hasText: '附件与凭据' }).locator('.mist-row').filter({ hasText: 'GA-2788-临时色卡说明.pdf' }).getByText('移除', { exact: true }).first(),
      async el => {
        await el.click();
        await page.waitForTimeout(600);
      },
    );

    const wsAfterAttach = await readWorkspaceDetail(page);
    const prodAfterAttach = wsAfterAttach.state.market.products.find(x => x.id === createdProduct.id);
    const attachedNames = prodAfterAttach.fileIds.map(fid => wsAfterAttach.state.files.find(f => f.id === fid)?.name);
    const tempFileStillExists = wsAfterAttach.state.files.some(f => f.name === 'GA-2788-临时色卡说明.pdf');
    if (attachedNames.length !== 3 || !attachedNames[0]?.includes('正面') || !tempFileStillExists) {
      throw new Error(`附件关联校验失败：names=${JSON.stringify(attachedNames)}, tempFileStillExists=${tempFileStillExists}`);
    }
    assertions.attachments = { ...assertions.attachments, finalAttachedNames: attachedNames, tempFileRetainedInLibrary: tempFileStillExists };
    console.log('ATTACHMENTS OK:', assertions.attachments);

    // ========== PART 3: product-customer-codes ==========
    await step(
      '在「客户编码表」区域点击「编辑」维护多客户映射',
      p => p.locator('section[aria-label="客户编码表"]').getByRole('button', { name: '编辑', exact: true }).first(),
      el => el.click(),
    );

    await step(
      '点击「添加客户编码」新增第 1 行',
      p => p.locator('[role="dialog"]').getByRole('button', { name: '添加客户编码', exact: true }).first(),
      el => el.click(),
    );

    await step(
      '选择第 1 个客户 Cedar & Crown',
      p => p.locator('[role="dialog"] .mist-product-code-row').nth(0).getByLabel('客户', { exact: true }).first(),
      async el => {
        await el.selectOption('customer-0');
        await page.waitForTimeout(150);
      },
      { value: 'Cedar & Crown' },
    );

    await step(
      '填写 Cedar & Crown 的客户编码 CC-AW27-SUIT-088',
      p => p.locator('[role="dialog"] .mist-product-code-row').nth(0).getByLabel('客户编码', { exact: true }).first(),
      el => el.fill(CUST_CODE_1),
      { value: CUST_CODE_1 },
    );

    await step(
      '再次点击「添加客户编码」新增第 2 行',
      p => p.locator('[role="dialog"]').getByRole('button', { name: '添加客户编码', exact: true }).first(),
      el => el.click(),
    );

    await step(
      '选择第 2 个客户 Northwind Atelier',
      p => p.locator('[role="dialog"] .mist-product-code-row').nth(1).getByLabel('客户', { exact: true }).first(),
      async el => {
        await el.selectOption('customer-1');
        await page.waitForTimeout(150);
      },
      { value: 'Northwind Atelier' },
    );

    await step(
      '填写 Northwind Atelier 的客户编码 NW-2788-BL',
      p => p.locator('[role="dialog"] .mist-product-code-row').nth(1).getByLabel('客户编码', { exact: true }).first(),
      el => el.fill(CUST_CODE_2),
      { value: CUST_CODE_2 },
    );

    await step(
      '点击「保存」提交客户编码表',
      p => p.locator('[role="dialog"]').getByRole('button', { name: '保存', exact: true }).first(),
      el => el.click(),
    );

    await page.locator('[role="dialog"]').waitFor({ state: 'hidden', timeout: 10000 });
    await page.getByText(CUST_CODE_1).first().waitFor({ state: 'visible', timeout: 10000 });
    await page.getByText(CUST_CODE_2).first().waitFor({ state: 'visible', timeout: 10000 });
    const wsAfterCodes = await readWorkspaceDetail(page);
    const prodAfterCodes = wsAfterCodes.state.market.products.find(x => x.id === createdProduct.id);
    assertions.customerCodes = prodAfterCodes.customerCodes;
    console.log('CUSTOMER CODES OK:', assertions.customerCodes);

    await step(
      '核对客户编码表已读回两家客户的映射关系',
      p => p.locator('section[aria-label="客户编码表"]').first(),
      async () => {},
    );

    // ========== PART 4: product-import ==========
    await step(
      '返回「数字档案」列表准备批量导入',
      p => navItem(p, '订单履约', '数字档案'),
      el => el.click(),
    );

    await step(
      '点击顶部「批量导入」打开导入抽屉',
      p => p.locator('[data-ai-guide="products.import"] button, [data-ai-guide="products.import"]').first(),
      el => el.click(),
    );

    const tplDownloadPromise = page.waitForEvent('download', { timeout: 15000 });
    await step(
      '点击「下载产品档案模板」获取标准表头',
      p => p.getByRole('button', { name: /下载产品档案模板/ }).first(),
      async el => {
        await el.click();
      },
    );
    const tplDl = await tplDownloadPromise;
    assertions.exports.template = { filename: tplDl.suggestedFilename() };
    console.log('TEMPLATE DOWNLOADED:', assertions.exports.template);

    const countBeforeImport = (await readWorkspaceDetail(page)).state.market.products.length;

    await step(
      '点击「选择文件」先导入含错误行的 CSV（演示整批校验拦截）',
      p => p.getByRole('button', { name: '选择文件', exact: true }).first(),
      async () => {
        const fileInput = page.locator('input[type="file"][aria-label*="产品档案导入文件"]').first();
        await fileInput.setInputFiles(badCsv);
        await page.getByText('导入 3 行').waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    await step(
      '预览 3 行数据后点击「导入 3 行」触发整批拒绝校验',
      p => p.getByRole('button', { name: '导入 3 行', exact: true }).first(),
      async el => {
        await el.click();
        await page.getByText('导入未执行').first().waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    const countAfterBadImport = (await readWorkspaceDetail(page)).state.market.products.length;
    if (countAfterBadImport !== countBeforeImport) {
      throw new Error(`错误批次导入不应写入任何记录：before=${countBeforeImport}, after=${countAfterBadImport}`);
    }
    const errBannerText = await page.locator('.mist-banner').filter({ hasText: '导入未执行' }).first().textContent();
    assertions.import.rejectedBatch = { countBefore: countBeforeImport, countAfter: countAfterBadImport, message: (errBannerText || '').trim().slice(0, 260) };
    console.log('BAD IMPORT REJECTED:', assertions.import.rejectedBatch);

    await step(
      '核对逐行报错原因后，重新选择修正版 CSV 文件（2 行）',
      p => p.getByRole('button', { name: '选择文件', exact: true }).first(),
      async () => {
        const fileInput = page.locator('input[type="file"][aria-label*="产品档案导入文件"]').first();
        await fileInput.setInputFiles(goodCsv);
        await page.getByText('导入 2 行').waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    await step(
      '确认预览无误后点击「导入 2 行」完成批量建档',
      p => p.getByRole('button', { name: '导入 2 行', exact: true }).first(),
      async el => {
        await el.click();
        await page.getByText('已导入 2 条产品档案').waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    const wsAfterGoodImport = await readWorkspaceDetail(page);
    const imp1 = wsAfterGoodImport.state.market.products.find(x => x.sku === IMPORT_SKU_1);
    const imp2 = wsAfterGoodImport.state.market.products.find(x => x.sku === IMPORT_SKU_2);
    if (!imp1 || !imp2) throw new Error('批量导入成功但未读回 FB-2791 / TR-0391');
    assertions.import.imported = [
      { sku: imp1.sku, name: imp1.name, category: imp1.category, supplierId: imp1.supplierId, cost: imp1.cost, refPrice: imp1.refPrice },
      { sku: imp2.sku, name: imp2.name, category: imp2.category, supplierId: imp2.supplierId, cost: imp2.cost, refPrice: imp2.refPrice },
    ];
    console.log('GOOD IMPORT OK:', assertions.import.imported);

    await step(
      '查看导入成功提示并点击「关闭」回到数字档案列表',
      p => p.locator('.mist-drawer-foot, .mist-drawer').getByRole('button', { name: '关闭', exact: true }).last(),
      el => el.click(),
    );

    await page.getByText(IMPORT_SKU_1).first().waitFor({ state: 'visible', timeout: 10000 });
    await page.getByText(IMPORT_SKU_2).first().waitFor({ state: 'visible', timeout: 10000 });

    // ========== PART 5: product-status ==========
    await step(
      '在列表选中 TR-0391（天然贝壳四眼扣 18L）打开右侧预览卡',
      p => p.locator('tbody tr, [role="row"]').filter({ hasText: IMPORT_SKU_2 }).first(),
      el => el.click(),
    );

    await step(
      '在右侧预览卡点击「归档」按钮',
      p => p.locator('aside.mist-preview, [aria-label="记录预览"]').getByRole('button', { name: '归档', exact: true }).first(),
      el => el.click(),
    );

    await step(
      '在归档确认弹窗中点击「归档」确认执行',
      p => p.locator('[role="dialog"]').getByRole('button', { name: /^(归档|确认|确定)$/ }).first(),
      el => el.click(),
    );

    await page.locator('[role="dialog"]').waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(450);

    // 验证业务前置拦截：已归档产品禁止直接编辑保存或改附件
    const wsArch = await readWorkspaceDetail(page);
    const archivedProd = wsArch.state.market.products.find(x => x.sku === IMPORT_SKU_2);
    if (archivedProd?.status !== 'archived') {
      throw new Error(`TR-0391 归档未生效：${archivedProd?.status}`);
    }
    const editBlocked = await postCommandRaw(page, wsArch.id, wsArch.revision, {
      type: 'market.product.save',
      payload: { id: archivedProd.id, input: { ...archivedProd, name: '不应成功' } },
    });
    const attachBlocked = await postCommandRaw(page, wsArch.id, wsArch.revision, {
      type: 'market.attachment.set',
      payload: { kind: 'product', id: archivedProd.id, fileIds: [] },
    });
    assertions.status.archivedGuards = { editStatus: editBlocked.status, attachStatus: attachBlocked.status };
    if (editBlocked.status < 400 || attachBlocked.status < 400) {
      throw new Error(`归档产品修改未被拦截：${JSON.stringify(assertions.status.archivedGuards)}`);
    }
    console.log('ARCHIVED GUARDS OK:', assertions.status.archivedGuards);

    await step(
      '点击顶部「状态」筛选下拉切换为「已归档」',
      p => p.locator('[data-ai-guide="products.filter-status"] select, [data-ai-guide="products.filter-status"] button, [data-ai-guide="products.filter-status"]').first(),
      async el => {
        const tag = await el.evaluate(e => e.tagName);
        if (tag === 'SELECT') {
          await el.selectOption('archived');
        } else {
          await el.click();
          await page.getByRole('option', { name: '已归档', exact: true }).first().click().catch(async () => {
            await page.getByText('已归档', { exact: true }).last().click();
          });
        }
        await page.locator('tbody tr, [role="row"]').filter({ hasText: IMPORT_SKU_2 }).first().waitFor({ state: 'visible', timeout: 10000 });
      },
      { value: '已归档' },
    );

    await step(
      '在已归档列表的右侧预览卡点击「恢复」按钮',
      p => p.locator('aside.mist-preview, [aria-label="记录预览"]').getByRole('button', { name: '恢复', exact: true }).first(),
      el => el.click(),
    );

    await step(
      '在恢复确认弹窗中点击「恢复」完成启用',
      p => p.locator('[role="dialog"]').getByRole('button', { name: /^(恢复|确认|确定)$/ }).first(),
      el => el.click(),
    );

    await page.locator('[role="dialog"]').waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(400);

    await step(
      '将「状态」筛选切回「使用中」确认 TR-0391 已回归正常库',
      p => p.locator('[data-ai-guide="products.filter-status"] select, [data-ai-guide="products.filter-status"] button, [data-ai-guide="products.filter-status"]').first(),
      async el => {
        const tag = await el.evaluate(e => e.tagName);
        if (tag === 'SELECT') {
          await el.selectOption('active');
        } else {
          await el.click();
          await page.getByRole('option', { name: '使用中', exact: true }).first().click().catch(async () => {
            await page.getByText('使用中', { exact: true }).last().click();
          });
        }
        await page.getByText(IMPORT_SKU_2).first().waitFor({ state: 'visible', timeout: 10000 });
      },
      { value: '使用中' },
    );

    const wsRestored = await readWorkspaceDetail(page);
    assertions.status.finalStatus = wsRestored.state.market.products.find(x => x.sku === IMPORT_SKU_2)?.status;
    console.log('STATUS RESTORED OK:', assertions.status.finalStatus);

    // ========== PART 6: product-to-dev-order ==========
    await step(
      '点击列表中带高清主图的 GA-2788 行核对右侧预览卡',
      p => p.locator('tbody tr, [role="row"]').filter({ hasText: NEW_SKU }).first(),
      el => el.click(),
    );

    await waitForLoadedStageImage(page, 'preview-stage-GA-2788');

    await step(
      '点击「打开产品档案」进入 GA-2788 完整详情页',
      p => p.getByRole('button', { name: '打开产品档案', exact: true }).first(),
      el => el.click(),
    );

    await waitForLoadedStageImage(page, 'full-detail-GA-2788');

    await step(
      '点击底部「再次开发」发起同类新款开发',
      p => p.getByRole('button', { name: '再次开发', exact: true }).first(),
      el => el.click(),
    );

    await page.getByText(NEW_NAME).first().waitFor({ state: 'visible', timeout: 10000 });
    const devUrl = page.url();
    assertions.toDevOrder.devUrl = devUrl;
    console.log('TO DEV OK:', devUrl);

    await step(
      '核对新建开发页已自动预填产品名称、款号与面料信息',
      p => p.locator(`input[value="${NEW_NAME}"]`).first(),
      async () => {
        await page.goBack({ waitUntil: 'domcontentloaded' });
        await waitAppReady(page);
        await waitForLoadedStageImage(page, 'returned-to-GA-2788');
      },
    );

    await step(
      '回到 GA-2788 详情页后点击「复购下单」发起订单',
      p => p.getByRole('button', { name: '复购下单', exact: true }).first(),
      el => el.click(),
    );

    await page.getByText(NEW_SKU).first().waitFor({ state: 'visible', timeout: 10000 });
    const orderUrl = page.url();
    assertions.toDevOrder.orderUrl = orderUrl;
    console.log('TO ORDER OK:', orderUrl);

    await step(
      '核对新建订单页已自动关联数字档案来源 GA-2788 与客户',
      p => p.getByText(`数字档案 ${NEW_SKU}`, { exact: false }).first(),
      async () => {
        // 回到 GA-2788 完整详情页拍摄清晰的终态 result.webp
        await page.goto(`${BASE}/?view=products&id=${encodeURIComponent(createdProduct.id)}&detail=full`, { waitUntil: 'domcontentloaded' });
        await waitAppReady(page);
        await waitForLoadedStageImage(page, 'result-GA-2788');
      },
    );

    // 滚动到顶部以保证主图、标题、来源链完整构图作为 result.webp
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('.mist-main, main, [data-scroll], .mist-shell-body')) {
        el.scrollTop = 0;
      }
      window.scrollTo(0, 0);
    });
    await waitToastGone(page);
    await page.waitForTimeout(450);
    await shot(page, path.join(out, 'result'));
    console.log('[result] saved result.webp');

    // ========== 1280×800 横向溢出校验 ==========
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const [label, url] of [
      ['products-list', '/?view=products'],
      ['products-detail', `/?view=products&id=${encodeURIComponent(createdProduct.id)}&detail=full`],
    ]) {
      await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);
      const ov = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
      assertions.overflow1280[label] = ov;
      if (ov > 2) throw new Error(`1280×800 ${label} 存在横向溢出：${ov}px`);
    }
    await page.setViewportSize(VIEWPORT);

    // ========== 反向 RBAC 权限校验（3 个无权岗位严格 403 + 隐藏写入入口） ==========
    const forbiddenRoles = [
      ['demo-qc', 'QC'],
      ['demo-finance', '财务'],
      ['demo-warehouse', '后勤'],
    ];
    for (const [profileId, roleLabel] of forbiddenRoles) {
      await switchLocalProfile(page, profileId, '/?view=products');
      const hasCreate = await page.locator('[data-ai-guide="products.create"]').count();
      const hasFromVer = await page.locator('[data-ai-guide="products.from-version"]').count();
      const hasImport = await page.locator('[data-ai-guide="products.import"]').count();
      if (hasCreate > 0 || hasFromVer > 0 || hasImport > 0) {
        throw new Error(`${roleLabel} (${profileId}) 不应看到写入入口：create=${hasCreate}, fromVer=${hasFromVer}, import=${hasImport}`);
      }
      const ws = await readWorkspaceDetail(page);
      const cmds = {
        fromVersion: { type: 'market.product.fromVersion', payload: { devId: TARGET_DEV_ID, versionId: TARGET_VERSION_ID, sku: 'FORBID-1', name: '越权' } },
        status: { type: 'market.product.status', payload: { id: createdProduct.id, status: 'archived' } },
        save: { type: 'market.product.save', payload: { id: createdProduct.id, input: { ...createdProduct, name: '越权' } } },
        import: { type: 'market.import', payload: { kind: 'product', rows: [] } },
        attachment: { type: 'market.attachment.set', payload: { kind: 'product', id: createdProduct.id, fileIds: [] } },
      };
      const statuses = {};
      for (const [k, cmd] of Object.entries(cmds)) {
        const res = await postCommandRaw(page, ws.id, ws.revision, cmd);
        statuses[k] = res.status;
        if (res.status !== 403) {
          throw new Error(`${roleLabel} 越权 ${k} 未返回 403：实际 ${res.status}`);
        }
      }
      assertions.rbac[profileId] = { role: roleLabel, hiddenButtons: true, statuses };
      console.log('RBAC OK:', assertions.rbac[profileId]);
    }
  } finally {
    await browser.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  if (errors.length) {
    throw new Error('捕获到 pageerror：\n' + errors.join('\n'));
  }

  const capture = {
    lessonId: 'tutorial-product-archive-ops',
    viewport: VIEWPORT,
    frames,
    result: 'result.webp',
    provenance: {
      softwareCommit: COMMIT,
      capturedAt: new Date().toISOString(),
    },
    assertions,
  };
  fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify(capture, null, 2) + '\n');
  console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR}`);
}

main().catch(err => {
  console.error('CAPTURE FAILED:', err);
  process.exit(1);
});
