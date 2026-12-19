#!/usr/bin/env node
/**
 * Wave 102 Track C 实景互动动画课独立采集脚本：
 * settlement-return — 【财务/业务员】采购结算被退回后修改重提并确认
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实双角色账号操作：财务林舒（demo-finance · 持有 invoices:reconcile）与采购经办沈禾（demo-buyer · 持有 procurement:write）
 * - 全部使用虚构演示数据：CG-F-2612-001 · 华盛毛纺（2,400 米 @ 46.50 CNY · 实收 2,380 米 / 色差拒收 20 米）
 * - 清理旧产物延后至首屏就绪与前置检查通过后；page.goto 纳入 try/finally；截 result.webp 前等瞬时 toast 消失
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
const LESSON_DIR = 'settlement-return';
const TARGET_PO_CODE = 'CG-F-2612-001';
const TARGET_SUPPLIER = '华盛毛纺';
const INITIAL_NOTE = '首批到货 2,380 米结算，另含运费 600 元待核，未说明色差 20 米是否补发。';
const RETURN_REASON = '对账说明多列无关运费 600 元，且未注明色差 20 米退换安排；请删除运费并核明拒收处置后重新提交。';
const REVISED_NOTE = '首批到货 2,380 米验收合格，按合同单价 46.50 CNY 结算 110,670.00 CNY；已剔除无关运费，色差 20 米已退回并待供应商确认补发。';
const CONFIRM_NOTE = '已剔除无关运费并注明色差 20 米退回待定，实收 2,380 米 × 46.50 = 110,670.00 CNY 与入库记录一致，同意确认。';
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

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 });
  await page.waitForTimeout(450);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const hasMain = !!document.querySelector('main');
      return hasSkel || !hasMain;
    });
    if (!busy) break;
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(250);
}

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
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
}

async function nav(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(300);
  }
  return page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true }).first();
}

async function openSettlementsList(page) {
  const item = await nav(page, '财务与成本', '财务管理');
  await item.click();
  await waitAppReady(page);
  await page.getByRole('tab', { name: '应付待办' }).click();
  await page.waitForTimeout(350);
  await page.getByRole('button', { name: /^结算 · / }).click();
  await page.waitForTimeout(400);
}

async function scrollAllTop(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
}

function clampTarget(box, label) {
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`${label} boundingBox 无效：${JSON.stringify(box)}`);
  }
  const x = Math.max(0, Math.min(VIEWPORT.width - 1, Math.round(box.x)));
  const y = Math.max(0, Math.min(VIEWPORT.height - 1, Math.round(box.y)));
  const right = Math.max(x + 1, Math.min(VIEWPORT.width, Math.round(box.x + box.width)));
  const bottom = Math.max(y + 1, Math.min(VIEWPORT.height, Math.round(box.y + box.height)));
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0 || x + width > VIEWPORT.width || y + height > VIEWPORT.height) {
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
  const buf = Buffer.from(webp, 'base64');
  if (buf.length < 1024) throw new Error(`截图异常过小：${file}.webp (${buf.length} bytes)`);
  fs.writeFileSync(file + '.webp', buf);
}

async function waitToastGone(page) {
  await page.locator('.mist-toast').first().waitFor({ state: 'hidden', timeout: 7000 }).catch(() => {});
  await page.waitForTimeout(300);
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

async function readWorkspaceState(page) {
  return page.evaluate(async () => {
    const detail = await (await fetch('/api/mist/workspaces/default')).json();
    return detail.workspace?.state || detail.state || null;
  });
}

async function drawSignature(page, pad) {
  const box = await pad.boundingBox();
  if (!box) throw new Error('签字板 boundingBox 无效');
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.52;
  const s = Math.min(box.height * 0.48, 72);
  // 两笔流畅手写连笔签名「林舒」
  const sampleBezier = (p0, p1, p2, p3, n = 12) =>
    Array.from({ length: n + 1 }, (_, i) => {
      const t = i / n;
      const u = 1 - t;
      return [
        u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
        u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
      ];
    });
  const strokes = [
    [...sampleBezier([-1.75, 0.08], [-1.55, -0.05], [-1.25, -0.08], [-1.15, -0.02]), ...sampleBezier([-1.38, -0.35], [-1.42, 0.05], [-1.45, 0.25], [-1.52, 0.42])],
    [...sampleBezier([-1.45, 0.02], [-1.62, 0.16], [-1.72, 0.28], [-1.76, 0.34])],
    [...sampleBezier([-1.12, 0.02], [-0.95, -0.08], [-0.68, -0.10], [-0.52, -0.04]), ...sampleBezier([-0.82, -0.38], [-0.88, 0.04], [-0.92, 0.28], [-0.88, 0.42]), ...sampleBezier([-0.88, 0.12], [-0.68, 0.18], [-0.52, 0.28], [-0.34, 0.32])],
    [...sampleBezier([0.08, -0.10], [0.22, -0.32], [0.34, -0.36], [0.46, -0.18]), ...sampleBezier([0.16, -0.02], [0.32, -0.05], [0.42, -0.02], [0.46, 0.08])],
    [...sampleBezier([0.28, -0.06], [0.24, 0.12], [0.16, 0.26], [0.12, 0.38]), ...sampleBezier([0.22, 0.16], [0.36, 0.12], [0.44, 0.22], [0.36, 0.36])],
    [...sampleBezier([0.62, -0.16], [0.84, -0.22], [0.96, -0.18], [0.82, 0.02]), ...sampleBezier([0.82, 0.02], [1.02, 0.14], [0.94, 0.36], [0.76, 0.38]), ...sampleBezier([0.76, 0.38], [1.05, 0.34], [1.35, 0.26], [1.68, 0.18])],
  ];
  for (const pts of strokes) {
    await page.mouse.move(cx + pts[0][0] * s, cy + pts[0][1] * s);
    await page.mouse.down();
    for (let i = 1; i < pts.length; i++) {
      await page.mouse.move(cx + pts[i][0] * s, cy + pts[i][1] * s, { steps: 2 });
    }
    await page.mouse.up();
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(300);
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

  let st1Code = '';
  let st2Code = '';

  try {
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    await session(page, 'demo-buyer');

    // 前置核查：确认干净本地演示数据（CG-F-2612-001 尚无结算记录，有可结算实收 2,380 米）
    const stBefore = await readWorkspaceState(page);
    if (!stBefore) throw new Error('未能读取本地演示工作区');
    const po = (stBefore.fulfillment?.purchases || []).find(p => p.code === TARGET_PO_CODE && p.state === 'approved');
    if (!po) throw new Error(`未找到已批准的演示合同 ${TARGET_PO_CODE}`);
    const existingSettlements = (stBefore.payables?.settlements || []).filter(s => s.purchaseId === po.id);
    if (existingSettlements.length > 0) {
      throw new Error(`${TARGET_PO_CODE} 已存在 ${existingSettlements.length} 笔结算记录，请在干净的本地演示库上重采。`);
    }

    // 静默前置：由采购经办沈禾通过真实 UI 提交一笔待复核结算单（含待核运费说明）
    const finItem = await nav(page, '财务与成本', '财务管理');
    await finItem.click();
    await waitAppReady(page);
    await page.getByRole('tab', { name: '应付待办' }).click();
    await page.waitForTimeout(350);
    await page.getByRole('button', { name: '提交结算' }).click();
    const preDlg = page.getByRole('dialog').last();
    await preDlg.waitFor({ state: 'visible', timeout: 8000 });
    await preDlg.getByLabel('结算合同').selectOption({ label: `${TARGET_PO_CODE} · ${TARGET_SUPPLIER}` });
    await page.waitForTimeout(300);
    const cb = preDlg.locator('[data-settle-receipt]').first().getByRole('checkbox');
    if (!(await cb.isChecked())) await cb.check({ force: true });
    await preDlg.getByLabel('结算说明').fill(INITIAL_NOTE);
    await preDlg.getByRole('button', { name: '提交复核' }).click();
    await preDlg.waitFor({ state: 'hidden', timeout: 10000 });
    await waitToastGone(page);

    const stAfterStage = await readWorkspaceState(page);
    const st1 = (stAfterStage.payables?.settlements || []).find(s => s.purchaseId === po.id && s.state === 'pending');
    if (!st1) throw new Error('前置提交待复核结算单失败');
    st1Code = st1.code;
    console.log(`[stage] 已通过沈禾提交待复核结算单：${st1Code}（${st1.quantity} ${st1.unit} · ${st1.amount} ${st1.currency}）`);

    // 切换到财务林舒并停在首页「我的工作」，正式开始录制第 1 步
    await session(page, 'demo-finance');

    // 首屏就绪且前置检查全部通过后才清理旧产物
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });

    const frames = [];
    async function captureStep(label, targetLocator, actFn, value) {
      const target = await targetLocator(page);
      await target.waitFor({ state: 'visible', timeout: 12000 });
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
          return !!hit && (hit === el || el.contains(hit) || hit.contains(el) || !!hit.closest('label')?.contains(el) || !!el.closest('label')?.contains(hit));
        });
        if (hitOk) break;
        await page.waitForTimeout(200);
      }
      await page.mouse.move(0, 0);
      await page.waitForTimeout(350);
      const rawBox = await target.boundingBox();
      const box = clampTarget(rawBox, `${LESSON_DIR} 第 ${frames.length + 1} 步 (${label})`);
      await checkFloatingOverlap(page, box, `第 ${frames.length + 1} 步 (${label})`);
      const image = String(frames.length + 1).padStart(2, '0');
      await shot(page, path.join(out, image));
      frames.push({
        image: image + '.webp',
        target: box,
        ...(value ? { value } : {}),
      });
      await actFn(target, page);
      await page.waitForTimeout(550);
      console.log(`  [${image}] ${label}`);
    }

    // === Part 1: 财务（林舒）退回结算 ===
    await captureStep('打开财务管理', p => nav(p, '财务与成本', '财务管理'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
    });
    await captureStep('进入应付待办', p => p.getByRole('tab', { name: '应付待办' }), l => l.click());
    await captureStep('打开结算分组', p => p.getByRole('button', { name: /^结算 · / }), l => l.click());
    await captureStep(`点开待复核结算 ${st1Code}`, p => p.locator('main').getByText(st1Code, { exact: true }).first(), l => l.click());
    await captureStep('点击「退回结算」', p => p.getByRole('button', { name: '退回结算', exact: true }).first(), async (l, p) => {
      await l.click();
      await p.getByRole('dialog').last().waitFor({ state: 'visible', timeout: 8000 });
    });
    await captureStep('填写退回原因', p => p.getByRole('dialog').last().getByLabel('退回原因'), l => l.fill(RETURN_REASON), RETURN_REASON);
    await captureStep('点击「确认退回」', p => p.getByRole('dialog').last().getByRole('button', { name: '确认退回', exact: true }), async (l, p) => {
      await l.click();
      await p.getByRole('dialog').first().waitFor({ state: 'hidden', timeout: 10000 });
      await waitToastGone(p);
      await p.locator('[data-ai-guide="settlement.returned-banner"]').waitFor({ state: 'visible', timeout: 8000 });
    });

    // === Part 2: 业务员（采购经办 · 沈禾）查看退回原因并修改重提 ===
    await session(page, 'demo-buyer');
    await openSettlementsList(page);
    await captureStep(`采购经办点开已退回的 ${st1Code}`, p => p.locator('main').getByText(st1Code, { exact: true }).first(), async (l, p) => {
      await l.click();
      await p.locator('[data-ai-guide="settlement.returned-banner"]').waitFor({ state: 'visible', timeout: 8000 });
    });
    await captureStep('点击「重新提交结算」', p => p.getByRole('button', { name: '重新提交结算', exact: true }).first(), async (l, p) => {
      await l.click();
      await p.getByRole('dialog').last().waitFor({ state: 'visible', timeout: 8000 });
    });
    await captureStep('修正结算说明', p => p.getByRole('dialog').last().getByLabel('结算说明'), l => l.fill(REVISED_NOTE), REVISED_NOTE);
    await captureStep('重新点击「提交复核」', p => p.getByRole('dialog').last().getByRole('button', { name: '提交复核', exact: true }), async (l, p) => {
      await l.click();
      await p.getByRole('dialog').first().waitFor({ state: 'hidden', timeout: 10000 });
      await waitToastGone(p);
    });

    const stAfterResubmit = await readWorkspaceState(page);
    const st2 = (stAfterResubmit.payables?.settlements || []).find(s => s.purchaseId === po.id && s.state === 'pending');
    if (!st2 || st2.id === st1.id) throw new Error('未能找到重新提交的新待复核结算单');
    st2Code = st2.code;
    console.log(`[resubmit] 已重新提交新结算单：${st2Code}（原单 ${st1Code} 保持已退回）`);

    // === Part 3: 财务（林舒）再次复核并手写签字确认 ===
    await session(page, 'demo-finance');
    await openSettlementsList(page);
    await captureStep(`财务点开重提结算 ${st2Code}`, p => p.locator('main').getByText(st2Code, { exact: true }).first(), l => l.click());
    await captureStep('点击「确认结算」打开复核窗口', p => p.getByRole('button', { name: '确认结算', exact: true }).first(), async (l, p) => {
      await l.click();
      await p.getByRole('dialog').last().waitFor({ state: 'visible', timeout: 8000 });
    });
    await captureStep('填写复核意见', p => p.getByRole('dialog').last().getByLabel('复核意见'), l => l.fill(CONFIRM_NOTE), CONFIRM_NOTE);
    await captureStep('手写签字确认', p => p.getByRole('dialog').last().locator('.mist-signature-pad').first(), async (l, p) => {
      await drawSignature(p, l);
    });
    await captureStep('提交确认结算', p => p.getByRole('dialog').last().getByRole('button', { name: '确认结算', exact: true }), async (l, p) => {
      await l.click();
      await p.getByRole('dialog').first().waitFor({ state: 'hidden', timeout: 12000 });
      await waitToastGone(p);
    });

    // 截 result.webp 前：等待瞬时 toast 彻底消失，将结算列表与右侧详情整体滚入视口中央，完整展示退回留痕 + 已确认状态 + 确认横幅 + 登记票据按钮
    await page.locator('main').getByText('财务已确认').first().waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('[data-settlement]').first().evaluate(el => {
      el.scrollIntoView({ block: 'start', inline: 'nearest' });
    });
    await waitToastGone(page);
    await page.waitForTimeout(450);
    await shot(page, path.join(out, 'result'));

    // 读取最终后端状态校验闭环
    const stFinal = await readWorkspaceState(page);
    const s1Final = (stFinal.payables?.settlements || []).find(s => s.id === st1.id);
    const s2Final = (stFinal.payables?.settlements || []).find(s => s.id === st2.id);
    if (!s1Final || s1Final.state !== 'returned' || !s2Final || s2Final.state !== 'confirmed') {
      throw new Error(`最终闭环状态异常：${JSON.stringify({ s1: s1Final?.state, s2: s2Final?.state })}`);
    }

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
    console.log(`ok ${LESSON_DIR}（${frames.length} 步 + result，commit ${COMMIT.slice(0, 8)}）`);
    console.log('SUMMARY:', JSON.stringify({
      poCode: TARGET_PO_CODE,
      supplier: TARGET_SUPPLIER,
      st1: { code: s1Final.code, state: s1Final.state, qty: s1Final.quantity, amount: s1Final.amount, returnedReason: s1Final.returned?.reason, returnedBy: s1Final.returned?.actor },
      st2: { code: s2Final.code, state: s2Final.state, qty: s2Final.quantity, amount: s2Final.amount, note: s2Final.note, confirmedBy: s2Final.confirmation?.actor, confirmedNote: s2Final.confirmation?.note, prepayApplied: s2Final.confirmation?.prepaymentApplied },
    }, null, 2));
  } finally {
    await page.close();
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
