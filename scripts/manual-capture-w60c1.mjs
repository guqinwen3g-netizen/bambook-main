#!/usr/bin/env node
/**
 * Wave 60C-1 实景动画课独立采集脚本（1280×800 @2x Retina WebP，严格坐标夹紧）。
 *
 * 采集 5 节高优先级 P0 核心实景课（严格使用对应真实岗位账号）：
 *   1. qc-dev-sample-review               【QC】认领开发返样任务并提交评审报告（回传业务）
 *   2. qc-bulk-final-inspection           【QC】大货完工尾检认领与提交 AQL / 四分制报告
 *   3. sales-shipment-docs-send           【业务员】收到后勤单证后登记已向客户发送 CI/PL（解锁离港）
 *   4. email-workspace-ai-extract         【业务员】智能邮箱查看客户来信、AI 整理复核与关联业务
 *   5. manager-inline-handwritten-approve 【主管】审批中心与单据顶部原地手写签字审批（含退回说明）
 *
 * 用法：
 *   MANUAL_CAPTURE_BASE=http://127.0.0.1:3021 node scripts/manual-capture-w60c1.mjs all
 *   MANUAL_CAPTURE_BASE=http://127.0.0.1:3021 node scripts/manual-capture-w60c1.mjs qc-dev-sample-review
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { isCliEntry } from './lib/acceptance-selfcheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(
  fs.existsSync(path.join(ROOT, 'node_modules/playwright/package.json'))
    ? path.join(ROOT, 'package.json')
    : path.join(process.cwd(), 'package.json'),
);
const { chromium } = require('playwright');

const RAW_BASE = process.env.MANUAL_CAPTURE_BASE || 'http://127.0.0.1:3021';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(RAW_BASE)) {
  throw new Error('MANUAL_CAPTURE_BASE 只允许 http://127.0.0.1:<port>');
}
const BASE = RAW_BASE;
const VIEWPORT = { width: 1280, height: 800 };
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
  const dirty = git(['status', '--porcelain', '--', ...APP_SOURCES]);
  if (dirty) {
    throw new Error('应用源码存在未提交改动，拒绝登记不准确的版本号：\n' + dirty);
  }
  return git(['rev-parse', 'HEAD']);
}

const COMMIT = softwareCommit();

function shanghaiDay() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

/** 将页面及内部滚动容器复位到顶部。 */
async function scrollAllTop(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
}

/** 等待首屏与骨架屏加载完毕。 */
async function waitAppReady(page) {
  await page.waitForTimeout(1000);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const hasMain = !!document.querySelector('main');
      return hasSkel || !hasMain;
    });
    if (!busy) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(450);
}

/** 本地模式切换模拟岗位身份（demo-qc / demo-sales / demo-warehouse / demo-reviewer）。 */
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
  await page.waitForSelector('.mist-nav-group', { timeout: 15000 });
  await waitAppReady(page);
}

/** 以指定岗位通过合法 Mist command API 预置干净前置状态（绝不直接改 store.json）。 */
async function apiCommand(page, profileId, command) {
  await switchLocalProfile(page, profileId);
  return page.evaluate(async cmd => {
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
}

async function readWorkspaceState(page, profileId) {
  await switchLocalProfile(page, profileId);
  return page.evaluate(async () => {
    const list = await (await fetch('/api/mist/workspaces')).json();
    const ws = list.workspaces?.[0];
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return { workspaceId: ws.id, state: (detail.workspace || detail).state };
  });
}

/** 上传一份干净模拟 PDF 附件（如客户正式 PO），返回 StoredFile id。 */
async function uploadDemoPdf(page, profileId, filename, titleText) {
  await switchLocalProfile(page, profileId);
  return page.evaluate(async ({ name, text }) => {
    const list = await (await fetch('/api/mist/workspaces')).json();
    const ws = list.workspaces?.[0];
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    const env = detail.workspace || detail;
    // 构造极简合法 PDF 内容（不含任何真实商业信息）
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
  }, { name: filename, text: titleText });
}

async function nav(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(300);
  }
  return page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true });
}

/** 在浏览器内将 2x Retina PNG 转码为 WebP。 */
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

/** 将浮动的 boundingBox 严密规整到 0..1280 / 0..800 整数框。 */
function normalizeTarget(box, label) {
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

/**
 * 在 Mist 手写签字板（.mist-signature-pad）上真实画出清晰规范的多笔画手写签字「周敏」：
 * 每一笔均由 Playwright 鼠标移动触发真实 PointerEvent，生成带笔锋粗细变化的可存档 SVG 笔迹。
 */
async function drawHandwrittenSignature(page, pad) {
  await pad.scrollIntoViewIfNeeded();
  const box = await pad.boundingBox();
  if (!box) throw new Error('找不到手写签字板 boundingBox');
  const pt = (rx, ry) => [box.x + box.width * rx, box.y + box.height * ry];
  // 流畅清晰的连笔手写「周 敏」轨迹（左半「周」，右半「敏」，底部带一笔优雅收尾）
  const strokes = [
    // 「周」外框左竖撇
    [[0.22, 0.24], [0.21, 0.44], [0.19, 0.68], [0.17, 0.80]],
    // 「周」横折钩
    [[0.22, 0.24], [0.33, 0.22], [0.43, 0.21], [0.43, 0.46], [0.43, 0.78], [0.39, 0.74]],
    // 「周」内里「土」+「口」简写连笔
    [[0.26, 0.36], [0.38, 0.35]],
    [[0.32, 0.28], [0.32, 0.47]],
    [[0.25, 0.48], [0.39, 0.47]],
    [[0.27, 0.56], [0.27, 0.69], [0.37, 0.68], [0.37, 0.56], [0.27, 0.56]],
    // 「敏」左侧「每」
    [[0.55, 0.22], [0.51, 0.36]],
    [[0.54, 0.28], [0.65, 0.26]],
    [[0.54, 0.38], [0.52, 0.64], [0.64, 0.66], [0.61, 0.76]],
    [[0.54, 0.39], [0.63, 0.38], [0.62, 0.62]],
    [[0.50, 0.51], [0.66, 0.50]],
    // 「敏」右侧「攵」+ 优雅签字拖尾
    [[0.71, 0.24], [0.68, 0.42]],
    [[0.70, 0.34], [0.80, 0.32]],
    [[0.77, 0.35], [0.73, 0.56], [0.67, 0.74]],
    [[0.69, 0.47], [0.75, 0.62], [0.84, 0.75]],
  ];
  for (const stroke of strokes) {
    const [sx, sy] = pt(stroke[0][0], stroke[0][1]);
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.waitForTimeout(30);
    for (let i = 1; i < stroke.length; i++) {
      const [nx, ny] = pt(stroke[i][0], stroke[i][1]);
      await page.mouse.move(nx, ny, { steps: 10 });
      await page.waitForTimeout(18);
    }
    await page.mouse.up();
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(350);
}

/** 录制单节课程：每步等可见、去骨架屏、验证可点击、截 2x Retina WebP、执行真实动作，最后截 result.webp 并写入 capture.json。 */
async function captureLesson(browser, name, steps, { afterResult } = {}) {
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
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const frames = [];
    for (const [i, step] of steps.entries()) {
      if (step.profile) await switchLocalProfile(page, step.profile);
      if (step.before) {
        await step.before(page);
        await page.waitForTimeout(300);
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
        const ok = await target.evaluate(el => {
          if (document.querySelector('.mist-skeleton, [aria-busy="true"]')) return false;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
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
          },
        },
        null,
        2,
      ) + '\n',
    );
    console.log(`✓ ${name}：${frames.length} 步 + result.webp → ${path.relative(ROOT, out)}`);
  } finally {
    await page.close();
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 课 1：qc-dev-sample-review（【QC】认领开发返样任务并提交评审报告）
// ═══════════════════════════════════════════════════════════════════════════════
async function prepareDevSampleQc(browser) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const day = shanghaiDay();
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const { state } = await readWorkspaceState(page, 'demo-sales');
    // 复用 DEV-G-2026-031（双面羊毛城市大衣 · 江南成衣）已有返样 SMP-2612-001 发起一条待认领开发样 QC 任务
    const existing = state.fulfillment.qcTasks.find(
      t => t.domain === 'garment' && t.kind === 'sample' && t.source?.kind === 'version' && t.source.devId === 'DEV-G-2026-031' && t.state === 'pending',
    );
    if (existing) {
      console.log(`✓ 课 1 前置已就绪：${existing.code}`);
      return existing.code;
    }
    const ver = state.versions.find(v => v.devId === 'DEV-G-2026-031' && v.factory === '江南成衣');
    if (!ver) throw new Error('未找到 DEV-G-2026-031 江南成衣版本');
    const smp = state.fulfillment.samples.find(
      s => s.source?.kind === 'version' && s.source.versionId === ver.id,
    );
    if (!smp) throw new Error('未找到 DEV-G-2026-031 对应返样');
    const res = await apiCommand(page, 'demo-sales', {
      type: 'fulfillment.qc.request',
      payload: {
        source: { kind: 'version', devId: 'DEV-G-2026-031', versionId: ver.id },
        sampleId: smp.id,
        domain: 'garment',
        kind: 'sample',
        factory: '江南成衣',
        location: '公司样品室 A-01',
        contact: '周工',
        due: day,
      },
    });
    const taskId = res.receipt.result.id;
    const { state: after } = await readWorkspaceState(page, 'demo-qc');
    const created = after.fulfillment.qcTasks.find(t => t.id === taskId);
    console.log(`✓ 课 1 前置就绪：开发返样待认领 QC 任务 ${created.code}（DEV-G-2026-031 / ${smp.code}）`);
    return created.code;
  } finally {
    await page.close();
  }
}

async function runLesson1(browser) {
  const qcCode = await prepareDevSampleQc(browser);
  const DEV_OPINION = '双面羊毛大衣开发样克重、驳头定型与车缝工艺符合技术单要求，衣长与胸围实测均在工艺容差内，同意通过并回传业务推进核价报价。';
  await captureLesson(
    browser,
    'qc-dev-sample-review',
    [
      {
        profile: 'demo-qc',
        target: p => nav(p, '订单履约', 'QC 工作台'),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main button.mist-task', { hasText: qcCode }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '打开QC任务', exact: true }),
        act: l => l.click(),
      },
      {
        target: p => p.locator('[data-ai-guide="qc.claim"]').first(),
        act: l => l.click(),
        afterMs: 1400,
      },
      {
        target: p => p.locator('[data-ai-guide="qc.submit-report"]').first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main').getByLabel('本次结论', { exact: true }),
        act: l => l.selectOption('pass'),
        value: '通过',
      },
      {
        target: p => p.locator('main').getByLabel('报告编号', { exact: true }),
        act: l => l.fill('QC-DEV-031-01'),
        value: 'QC-DEV-031-01',
      },
      {
        target: p => p.locator('main').getByLabel('专业意见与影响范围', { exact: true }),
        act: l => l.fill(DEV_OPINION),
        value: DEV_OPINION,
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '提交报告', exact: true }),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '确认提交', exact: true }),
        act: l => l.click(),
        afterMs: 1600,
      },
    ],
    {
      afterResult: async p => {
        await p.locator('main').getByText('QC-DEV-031-01').first().waitFor({ state: 'visible', timeout: 10000 });
        const card = p.locator('[data-qc-report]').first();
        if (await card.isVisible().catch(() => false)) {
          await card.scrollIntoViewIfNeeded();
        }
        await p.waitForTimeout(500);
      },
    },
  );
  return { qcCode };
}

// ═══════════════════════════════════════════════════════════════════════════════
// 课 2：qc-bulk-final-inspection（【QC】大货完工尾检认领与提交 AQL / 四分制报告）
// ═══════════════════════════════════════════════════════════════════════════════
async function prepareBulkFinalQc(browser) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const day = shanghaiDay();
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const { state } = await readWorkspaceState(page, 'demo-sales');
    const fact = state.fulfillment.productionFacts.find(f => f.productionId === 'PO-L-0418');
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
          evidence: '江南成衣大货完工点数 1200 件（S180 / M420 / L420 / XL180），请安排大货成品尾检。',
          fileIds: [],
        },
      });
    }
    const { state: st2 } = await readWorkspaceState(page, 'demo-sales');
    const existing = st2.fulfillment.qcTasks.find(
      t => t.domain === 'garment' && t.kind === 'production' && t.source?.kind === 'orderLine' && t.source.productionId === 'PO-L-0418' && t.state === 'pending',
    );
    if (existing) {
      console.log(`✓ 课 2 前置已就绪：${existing.code}`);
      return existing.code;
    }
    const res = await apiCommand(page, 'demo-sales', {
      type: 'fulfillment.qc.request',
      payload: {
        source: { kind: 'orderLine', orderId: 'SO-G-2026-018', lineId: 'SO-G-2026-018-line-0', productionId: 'PO-L-0418' },
        domain: 'garment',
        kind: 'production',
        factory: '江南成衣',
        location: '苏州工业园成衣车间',
        contact: '周工',
        due: day,
      },
    });
    const taskId = res.receipt.result.id;
    const { state: after } = await readWorkspaceState(page, 'demo-qc');
    const created = after.fulfillment.qcTasks.find(t => t.id === taskId);
    console.log(`✓ 课 2 前置就绪：PO-L-0418 大货尾检任务 ${created.code}`);
    return created.code;
  } finally {
    await page.close();
  }
}

async function runLesson2(browser) {
  const qcCode = await prepareBulkFinalQc(browser);
  const FINAL_OPINION = '本批 1200 件双面羊毛大衣按 AQL II 正常一次抽检 80 件，致命/严重/轻微缺陷均为 0，尺码、车缝、洗水标与装箱唛头全部合格，准予出运。';
  await captureLesson(
    browser,
    'qc-bulk-final-inspection',
    [
      {
        profile: 'demo-qc',
        target: p => nav(p, '订单履约', 'QC 工作台'),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main .mist-tabs [role="tab"]', { hasText: '生产检验' }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main button.mist-task', { hasText: qcCode }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '打开QC任务', exact: true }),
        act: l => l.click(),
      },
      {
        target: p => p.locator('[data-ai-guide="qc.claim"]').first(),
        act: l => l.click(),
        afterMs: 1400,
      },
      {
        target: p => p.locator('[data-ai-guide="qc.submit-report"]').first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main').getByLabel('本次结论', { exact: true }),
        act: async (l, p) => {
          await l.selectOption('pass');
          await p.locator('main').getByLabel('报告编号', { exact: true }).fill('QC-FINAL-0418-01');
        },
        value: '通过（OK）',
      },
      {
        target: p => p.locator('main').getByLabel('专业意见与影响范围', { exact: true }),
        act: l => l.fill(FINAL_OPINION),
        value: FINAL_OPINION,
      },
      {
        target: p => p.locator('main').getByLabel('实际抽检件数', { exact: true }),
        act: async (l, p) => {
          await l.fill('80');
          // 同步填写 S/M/L/XL 全码检查结果，保证 AQL 允收 + 全尺码检查完整呈现
          const sizes = [
            ['S', '15', 'S 码尺寸与做工抽检合格'],
            ['M', '25', 'M 码尺寸与做工抽检合格'],
            ['L', '25', 'L 码尺寸与做工抽检合格'],
            ['XL', '15', 'XL 码尺寸与做工抽检合格'],
          ];
          for (const [sz, qty, ev] of sizes) {
            await p.locator('main').getByLabel(`尺码 ${sz} · 本次结论`, { exact: true }).selectOption('pass');
            await p.locator('main').getByLabel(`尺码 ${sz} · 实际检查件数`, { exact: true }).fill(qty);
            await p.locator('main').getByLabel(`尺码 ${sz} · 检查依据`, { exact: true }).fill(ev);
          }
          await p.locator('main').getByLabel('包装与正侧唛', { exact: true }).selectOption('pass');
          await p.locator('main').getByLabel('洗水标 / 成分标 / 吊牌', { exact: true }).selectOption('pass');
          await p.locator('main').getByLabel('检针 / 金属检测', { exact: true }).selectOption('pass');
        },
        value: '80',
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '提交报告', exact: true }),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '确认提交', exact: true }),
        act: l => l.click(),
        afterMs: 1600,
      },
    ],
    {
      afterResult: async p => {
        await p.locator('main').getByText('QC-FINAL-0418-01').first().waitFor({ state: 'visible', timeout: 10000 });
        // 滚动到报告卡片以便结果图同时展示状态与 AQL/尺码结论
        const card = p.locator('[data-qc-report]').first();
        if (await card.isVisible().catch(() => false)) {
          await card.scrollIntoViewIfNeeded();
        }
        await p.waitForTimeout(600);
      },
    },
  );
  return { qcCode };
}

// ═══════════════════════════════════════════════════════════════════════════════
// 课 3：sales-shipment-docs-send（【业务员】收到后勤单证后登记已向客户发送 CI/PL）
// ═══════════════════════════════════════════════════════════════════════════════
async function prepareReadyShipmentForSales(browser) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const day = shanghaiDay();
  const nowIso = new Date().toISOString();
  const handoverIso = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const { state } = await readWorkspaceState(page, 'demo-sales');

    // 确保 PO-L-0418 已完工且有全码尾检通过报告
    const fact = state.fulfillment.productionFacts.find(f => f.productionId === 'PO-L-0418');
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
          evidence: '江南成衣完工清点 1200 件。',
          fileIds: [],
        },
      });
    }
    const { state: stQc } = await readWorkspaceState(page, 'demo-sales');
    const hasFullSizeQc = stQc.fulfillment.qcReports.some(
      r =>
        r.result === 'pass' &&
        (r.sizeChecks || []).length >= 4 &&
        stQc.fulfillment.qcTasks.some(t => t.id === r.taskId && t.kind === 'production' && t.source?.productionId === 'PO-L-0418'),
    );
    if (!hasFullSizeQc) {
      const qcRes = await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.qc.request',
        payload: {
          source: { kind: 'orderLine', orderId: 'SO-G-2026-018', lineId: 'SO-G-2026-018-line-0', productionId: 'PO-L-0418' },
          domain: 'garment',
          kind: 'production',
          factory: '江南成衣',
          location: '苏州工业园成衣车间',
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
          location: '苏州工业园成衣车间',
          result: 'pass',
          report: 'QC-FINAL-0418-FULL',
          opinion: '全尺码 S/M/L/XL 大货成品抽检全部合格，准予出运。',
          reviewedAt: nowIso,
          measurements: [],
          fileIds: [],
          sizeChecks: [
            { size: 'S', inspected: 15, result: 'pass', evidence: 'S 码抽检合格' },
            { size: 'M', inspected: 25, result: 'pass', evidence: 'M 码抽检合格' },
            { size: 'L', inspected: 25, result: 'pass', evidence: 'L 码抽检合格' },
            { size: 'XL', inspected: 15, result: 'pass', evidence: 'XL 码抽检合格' },
          ],
        },
      });
    }

    // 确保 PO-L-0418 有已确认且业务继续的船样
    const { state: stShipSmp } = await readWorkspaceState(page, 'demo-sales');
    const existingShipSmp = stShipSmp.fulfillment.samples.find(
      s => s.role === 'shipping' && s.source?.kind === 'orderLine' && s.source.productionId === 'PO-L-0418',
    );
    if (!existingShipSmp) {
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
          location: '苏州工业园成衣车间',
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
          location: '苏州工业园成衣车间',
          result: 'pass',
          report: 'QC-0418-SHIP',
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
        payload: { id: shipQcId, note: '船样已获客户认可，推进正式出运交接。' },
      });
    }

    // 检查是否已有待发客的出运单
    const { state: stShp } = await readWorkspaceState(page, 'demo-sales');
    let shipment = stShp.fulfillment.shipments.find(
      s => s.code !== 'SHP-2612-001' && s.state !== 'cancelled' && !s.documentsSentAt,
    );
    let shipmentId = shipment?.id;
    if (!shipmentId) {
      const terms = stShp.fulfillment.shippingTerms.find(t => t.orderId === 'SO-G-2026-018');
      if (!terms) throw new Error('未找到 SO-G-2026-018 合同发运条款');
      const saved = await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.shipments.save',
        payload: {
          consignee: terms.consignee,
          mode: terms.mode || 'sea',
          portOfLoading: terms.portOfLoading || '上海',
          portOfDischarge: terms.portOfDischarge || '费利克斯托',
          incoterm: terms.incoterm || 'FOB',
          plannedDate: '2026-12-26',
          booking: '',
          note: '首批 1200 件双面羊毛城市大衣按合同海运交接后勤。',
          fileIds: [],
          handoff: {
            scope: true,
            terms: true,
            payment: true,
          },
          lines: [
            {
              orderId: 'SO-G-2026-018',
              lineId: 'SO-G-2026-018-line-0',
              productionId: 'PO-L-0418',
              quantity: 1200,
              factoryConfirmedAt: day,
              sources: [{ kind: 'factory', quantity: 1200 }],
            },
          ],
        },
      });
      shipmentId = saved.receipt.result.id;
    }

    // 后勤接手 → 装箱 → 工厂交运 → 船期 → 签发 PL & CI → 完成单证准备（停在 stage === 'business'）
    const { state: stLog } = await readWorkspaceState(page, 'demo-warehouse');
    const cur = stLog.fulfillment.shipments.find(s => s.id === shipmentId);
    if (!cur.acceptedAt) {
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.shipments.accept',
        payload: { id: shipmentId },
      });
    }
    const hasPacking = stLog.fulfillment.packing.some(p => p.shipmentId === shipmentId);
    if (!hasPacking) {
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.shipments.pack',
        payload: {
          id: shipmentId,
          lines: [
            {
              lineId: 'SO-G-2026-018-line-0',
              productionId: 'PO-L-0418',
              carton: '1-40',
              quantity: 1200,
              netWeight: 720,
              grossWeight: 800,
              volume: 3.2,
              note: '每箱 30 件，共 40 箱标准出口外箱',
            },
          ],
        },
      });
    }
    if (!cur.factoryHandover) {
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.shipments.factoryHandover',
        payload: {
          id: shipmentId,
          at: handoverIso,
          evidence: '江南成衣已将 40 箱共 1200 件大衣送抵上海洋山指定仓并取得进仓回执。',
        },
      });
    }
    await apiCommand(page, 'demo-warehouse', {
      type: 'fulfillment.shipments.updateTransport',
      payload: {
        id: shipmentId,
        booking: 'COSU6261288901',
        plannedDate: '2026-12-26',
        note: '上海洋山港海运订舱已确认。',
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

    const { state: stDocs } = await readWorkspaceState(page, 'demo-warehouse');
    const usableSeal = (stDocs.seals || []).find(s => s.active !== false && !s.revokedAt);
    const sealPayload = usableSeal ? { sealId: usableSeal.id, sealReason: '签发正式出口单证' } : {};
    if (!stDocs.fulfillment.documents.some(d => d.shipmentId === shipmentId && d.type === 'PL' && d.status === 'issued')) {
      const plGen = await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.documents.generate',
        payload: { shipmentId, type: 'PL' },
      });
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.documents.issue',
        payload: { id: plGen.receipt.result.documentId || plGen.receipt.result.id, ...sealPayload },
      });
    }
    if (!stDocs.fulfillment.documents.some(d => d.shipmentId === shipmentId && d.type === 'CI' && d.status === 'issued')) {
      const ciGen = await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.documents.generate',
        payload: { shipmentId, orderId: 'SO-G-2026-018', type: 'CI', dueDate: '2027-01-25' },
      });
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.documents.issue',
        payload: { id: ciGen.receipt.result.documentId || ciGen.receipt.result.id, ...sealPayload },
      });
    }

    const { state: stBeforeReady } = await readWorkspaceState(page, 'demo-warehouse');
    const finalShp = stBeforeReady.fulfillment.shipments.find(s => s.id === shipmentId);
    if (finalShp.state === 'preparing') {
      await apiCommand(page, 'demo-warehouse', {
        type: 'fulfillment.shipments.ready',
        payload: { id: shipmentId },
      });
    }

    const { state: stDone } = await readWorkspaceState(page, 'demo-sales');
    const readyShp = stDone.fulfillment.shipments.find(s => s.id === shipmentId);
    console.log(`✓ 课 3 前置就绪：${readyShp.code}（state=${readyShp.state}, docsSent=${!!readyShp.documentsSentAt}）`);
    return readyShp.code;
  } finally {
    await page.close();
  }
}

async function runLesson3(browser) {
  const shpCode = await prepareReadyShipmentForSales(browser);
  const SEND_EVIDENCE = '已将后勤盖章签发的正式商业发票 CI 与装箱单 PL 邮件发给 Cedar & Crown 采购总监 Emma 确认，解锁后续报关与实际离港。';
  await captureLesson(
    browser,
    'sales-shipment-docs-send',
    [
      {
        profile: 'demo-sales',
        target: p => nav(p, '订单履约', '货运管理'),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main [role="row"]', { hasText: shpCode }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '打开出运详情', exact: true }),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '登记已向客户发送CI/PL', exact: true }),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel('发送方式', { exact: true }),
        act: l => l.selectOption('邮件'),
        value: '邮件',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel('接收人', { exact: true }),
        act: l => l.fill('emma@cedarcrown.co.uk'),
        value: 'emma@cedarcrown.co.uk',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel('发送依据 / 备注', { exact: true }),
        act: l => l.fill(SEND_EVIDENCE),
        value: SEND_EVIDENCE,
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '登记发送', exact: true }),
        act: l => l.click(),
        afterMs: 1600,
      },
    ],
    {
      afterResult: async p => {
        await scrollAllTop(p);
        await p.waitForTimeout(600);
      },
    },
  );
  return { shpCode };
}

// ═══════════════════════════════════════════════════════════════════════════════
// 课 4：email-workspace-ai-extract（【业务员】智能邮箱查看客户来信、AI 整理复核与关联业务）
// ═══════════════════════════════════════════════════════════════════════════════
async function runLesson4(browser) {
  const DRAFT_REPLY =
    'Hi Sophie,\n\n已收到贵司关于发票 INV-G-2026-0412 的付款通知，我方已将此邮件关联至客户档案与订单 SO-G-2026-018。款项到账后财务将第一时间完成收款核销并回传确认单。\n\nBest regards,\n顾言';
  await captureLesson(
    browser,
    'email-workspace-ai-extract',
    [
      {
        profile: 'demo-sales',
        target: p => nav(p, '我的事务', '智能邮箱'),
        act: l => l.click(),
      },
      {
        // 先点开未关联的模拟客户来信（Sophie Hale · Cedar & Crown）
        target: p => p.locator('main button', { hasText: '付款通知：本周汇出尾款' }).first(),
        act: l => l.click(),
        afterMs: 1000,
      },
      {
        // 一键确认系统根据发件人邮箱自动识别的客户关联建议
        target: p => p.locator('main').getByRole('button', { name: '确认关联', exact: true }),
        act: l => l.click(),
        afterMs: 1200,
      },
      {
        // 在业务关联选择器中选择对应的正式订单 SO-G-2026-018
        target: p => p.locator('main').getByLabel('关联对象', { exact: true }),
        act: l => l.selectOption('SO-G-2026-018'),
        value: 'SO-G-2026-018 · Cedar & Crown',
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '关联', exact: true }),
        act: l => l.click(),
        afterMs: 1200,
      },
      {
        // 起草回复邮件（仅保存草稿，绝不外发真实邮件）
        target: p => p.locator('main').getByRole('button', { name: '回复', exact: true }),
        act: l => l.click(),
        afterMs: 1000,
      },
      {
        target: p => p.locator('main').getByLabel('正文', { exact: true }),
        act: l => l.fill(DRAFT_REPLY),
        value: DRAFT_REPLY,
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '保存草稿', exact: true }),
        act: l => l.click(),
        afterMs: 1400,
      },
      {
        // 切到「草稿」文件夹核对刚保存的回复草稿（不发真实外网邮件）
        target: p => p.locator('main button.mist-mail-navitem', { hasText: '草稿' }).first(),
        act: l => l.click(),
        afterMs: 1000,
      },
      {
        // 点开已保存的回复草稿，完整呈现正文与继承的客户/订单关联
        target: p => p.locator('main button', { hasText: 'Re: 付款通知：本周汇出尾款' }).first(),
        act: l => l.click(),
        afterMs: 1200,
      },
    ],
    {
      afterResult: async p => {
        await p.locator('main').getByText('关联与附件').first().waitFor({ state: 'visible', timeout: 10000 });
        await p.waitForTimeout(500);
      },
    },
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// 课 5：manager-inline-handwritten-approve（【主管】审批中心与单据顶部原地手写签字审批）
// ═══════════════════════════════════════════════════════════════════════════════
async function preparePendingOrderForManager(browser) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const { state } = await readWorkspaceState(page, 'demo-sales');
    const existing = state.orders.find(
      o => o.governance?.contract?.poNumber === 'CC-PO-2708' && o.governance?.status === 'pending',
    );
    if (existing) {
      console.log(`✓ 课 5 前置已就绪：待审批订单 ${existing.code}`);
      return { orderId: existing.id, orderCode: existing.code };
    }

    // 上传一份干净模拟 PO 附件（零真实商业信息）
    const poFileId = await uploadDemoPdf(
      page,
      'demo-sales',
      'CC-PO-2708 客户正式PO.pdf',
      'DEMO PURCHASE ORDER CC-PO-2708 Cedar and Crown 600 PCS USD 68.00 FOB Shanghai',
    );
    const created = await apiCommand(page, 'demo-sales', {
      type: 'order.create',
      payload: {
        type: 'garment',
        tradeScope: 'export',
        customerId: 'customer-0',
        season: 'SS27',
        currency: 'USD',
        due: '2027-03-20',
        orderDate: shanghaiDay(),
        ownerId: 'demo-sales',
        governance: {
          kind: 'external',
          poNumber: 'CC-PO-2708',
          confirmationFileIds: [poFileId],
          internalPurpose: '',
          receiver: '',
          paymentMethod: 'TT',
          depositPercent: 30,
          preShipmentPercent: 100,
          paymentNote: 'T/T 30% 定金下单，出运前结清 70% 尾款',
          incoterm: 'FOB',
          deliveryPlace: '上海',
          toleranceType: 'percent',
          tolerancePercent: 3,
          quantityBasis: 'total',
          quantityBasisNote: '客户 PO 按条目总量 600 件核验，允许 ±3% 溢短装',
        },
        lines: [
          {
            name: '春季双面精纺羊毛大衣',
            style: 'CC-SP27-COAT-028',
            qty: 600,
            unit: '件',
            price: 68,
            img: 'coat',
            fulfillmentMode: 'full_package',
            cmtIncludedItems: [],
          },
        ],
      },
    });
    const orderId = created.receipt.result.id;
    await apiCommand(page, 'demo-sales', {
      type: 'order.governance.submit',
      payload: { orderId, note: '已附客户正式 PO（CC-PO-2708）与完整付款条款，提交主管审批。' },
    });
    const { state: stAfter } = await readWorkspaceState(page, 'demo-reviewer');
    const order = stAfter.orders.find(o => o.id === orderId);
    console.log(`✓ 课 5 前置就绪：待审批订单 ${order.code}（PO: CC-PO-2708 · USD 40,800.00）`);
    return { orderId: order.id, orderCode: order.code };
  } finally {
    await page.close();
  }
}

async function runLesson5(browser) {
  const { orderCode } = await preparePendingOrderForManager(browser);
  const APPROVE_NOTE = '客户 PO 原件（CC-PO-2708）、单价 USD 68.00、交期与 T/T 30%/70% 付款条款核对无误，批准主单生效安排履约。';
  await captureLesson(
    browser,
    'manager-inline-handwritten-approve',
    [
      {
        profile: 'demo-reviewer',
        // 从主管首页「接着完成 → 待我审批」直达审批与放行中心
        target: p => p.locator('[data-ai-guide="home.approvals"]').first(),
        act: l => l.click(),
      },
      {
        // 点选待审批的新正式订单，核对审批摘要与随附 PO 原件
        target: p => p.locator('main [role="row"]', { hasText: orderCode }).first(),
        act: l => l.click(),
      },
      {
        // 点击「打开原业务」直达订单详情，核对完整条款并查看顶部「原地手写审批条」
        target: p => p.locator('main').getByRole('button', { name: '打开原业务', exact: true }),
        act: l => l.click(),
        afterMs: 1500,
      },
      {
        // 在订单详情顶部黄色「原地审批条」点击「批准」（资料不齐时点旁边「退回」写明退回理由）
        target: p => p.locator('[data-inline-review-bar]').getByRole('button', { name: '批准', exact: true }),
        act: l => l.click(),
        afterMs: 900,
      },
      {
        // 填写审批意见
        target: p => p.getByRole('dialog').last().getByLabel('审批意见', { exact: true }),
        act: l => l.fill(APPROVE_NOTE),
        value: APPROVE_NOTE,
      },
      {
        // 在手写签字板（.mist-signature-pad）当场手写清晰的「周敏」签字笔迹
        target: p => p.getByRole('dialog').last().locator('.mist-signature-pad').first(),
        act: async (l, p) => {
          await drawHandwrittenSignature(p, l);
        },
        afterMs: 700,
      },
      {
        // 此时截图 07.webp 清晰定格已写好的手写笔迹，点击「确认批准」提交签批！
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '确认批准', exact: true }),
        act: l => l.click(),
        afterMs: 1800,
      },
      {
        // 点击顶栏「审批与放行」入口，回看已归档的审批决定与手写笔迹存证
        target: p => p.locator('header button[aria-label*="审批与放行"]').first(),
        act: l => l.click(),
        afterMs: 1200,
      },
      {
        // 切换到「已处理」页签
        target: p => p.locator('main .mist-tabs [role="tab"]', { hasText: '已处理' }).first(),
        act: l => l.click(),
        afterMs: 1000,
      },
      {
        // 点开刚批准的订单审批记录 → result.webp 展示绿色「已批准」与存档手写签名笔迹！
        target: p => p.locator('main [role="row"]', { hasText: orderCode }).first(),
        act: l => l.click(),
        afterMs: 1500,
      },
    ],
    {
      afterResult: async p => {
        // 等存档手写签字图像加载完毕并滚动到可见位置，确保 result.webp 肉眼清晰看到笔迹！
        const sig = p.locator('[data-approval-signature]').first();
        await sig.waitFor({ state: 'visible', timeout: 10000 });
        await sig.scrollIntoViewIfNeeded();
        await p.waitForTimeout(800);
      },
    },
  );
  return { orderCode };
}

const RUNNERS = {
  'qc-dev-sample-review': runLesson1,
  'qc-bulk-final-inspection': runLesson2,
  'sales-shipment-docs-send': runLesson3,
  'email-workspace-ai-extract': runLesson4,
  'manager-inline-handwritten-approve': runLesson5,
};

const ALL = Object.keys(RUNNERS);

async function main() {
  const rawArgs = process.argv.slice(2);
  const names = (rawArgs.length ? rawArgs : ['all']).flatMap(n => (n === 'all' ? ALL : [n]));
  for (const name of names) {
    if (!RUNNERS[name]) {
      throw new Error(`未知课程：${name}（可选 ${ALL.join(' / ')} / all）`);
    }
  }
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM ||
    (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);

  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  try {
    const summary = {};
    for (const name of names) {
      summary[name] = (await RUNNERS[name](browser)) || true;
    }
    console.log('\n=== Wave 60C-1 全部采集完成 ===', JSON.stringify(summary));
  } finally {
    await browser.close();
  }
}

if (isCliEntry(import.meta.url)) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
