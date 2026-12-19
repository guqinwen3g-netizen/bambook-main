#!/usr/bin/env node
/**
 * Wave 107 实景互动动画课独立采集脚本：
 * sample-library — 【业务员】样品入库、移库与借用归还
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 强校验 res?.mode === 'local'
 * - 强校验操作账号 demo-buyer（沈禾，面料部业务员）同时具备 products:write 与 sample:room:write 双权
 * - 全部使用纯虚构演示数据（「斜纹精纺羊毛样布」/「展会供应商留样」）
 * - 浮标重叠严格阻断（checkFloatingOverlap 命中即抛错）
 * - pageerror 严格阻断（errors 非空即抛错）
 * - 零硬编码本机用户目录路径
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
const LESSON_DIR = 'sample-library';
const TARGET_SAMPLE_NAME = '斜纹精纺羊毛样布';
const SOURCE_DESC = '展会供应商留样';
const FORM_VALUE = '米样';
const INIT_QTY = '5';
const INIT_LOCATION = '样品间 A-1';
const SAMPLE_NOTE = '客户会前留样';
const NEW_LOCATION = '样品间 B-3';
const LEND_QTY = '2';
const BORROWER_PROFILE_ID = 'demo-buyer';
const BORROWER_NAME = '沈禾';
const EXPECTED_RETURN_DATE = '2026-12-28';
const RETURN_QTY = '1';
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
  await page.locator('.bds-auth-entrance-anchor').waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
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
  return res;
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
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const png = (await page.screenshot({ type: 'png' })).toString('base64');
  const { webp, blank } = await page.evaluate(async src => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + src;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    // 抽样检查像素方差，阻断纯色/空白合成帧
    const sample = ctx.getImageData(200, 200, 400, 400).data;
    let minL = 255, maxL = 0;
    for (let i = 0; i < sample.length; i += 400) {
      const l = 0.299 * sample[i] + 0.587 * sample[i + 1] + 0.114 * sample[i + 2];
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
    return { webp: canvas.toDataURL('image/webp', 0.86).split(',')[1], blank: (maxL - minL) < 12 };
  }, png);
  if (blank) throw new Error(`截图疑似纯色空白帧（阻断）：${file}.webp`);
  const buf = Buffer.from(webp, 'base64');
  if (buf.length < 8192) throw new Error(`截图异常过小：${file}.webp (${buf.length} bytes)`);
  fs.writeFileSync(file + '.webp', buf);
}

async function waitToastGone(page) {
  await page.locator('.mist-toast, .mist-notice-toast').first().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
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
    throw new Error(`${label} 与浮标重叠（阻断）：${JSON.stringify(hits[0])}`);
  }
}

async function readWorkspaceState(page) {
  return page.evaluate(async () => {
    const detail = await (await fetch('/api/mist/workspaces/default')).json();
    return detail.workspace?.state || detail.state || null;
  });
}

async function ensureNavGroupExpanded(page, label) {
  const head = page.getByRole('button', { name: label, exact: true });
  if ((await head.count()) && (await head.getAttribute('aria-expanded')) !== 'true') {
    await head.click();
    await page.waitForTimeout(300);
  }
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
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const buyerSess = await session(page, BORROWER_PROFILE_ID);
    const perms = buyerSess.user?.permissions || [];
    const hasDual = perms.includes('*') || (perms.includes('products:write') && perms.includes('sample:room:write'));
    if (!hasDual) {
      throw new Error(`demo-buyer 缺少样品间双权（products:write + sample:room:write）：${JSON.stringify(perms)}`);
    }
    console.log(`RBAC OK: ${buyerSess.user.id} (${buyerSess.user.displayName}) has products:write & sample:room:write`);

    // 前置核查：确认干净本地演示数据（无同名样品）
    const stBefore = await readWorkspaceState(page);
    if (!stBefore) throw new Error('未能读取本地演示工作区');
    const dup = (stBefore.fulfillment?.samples || []).find(s => s.name === TARGET_SAMPLE_NAME);
    if (dup) {
      throw new Error(`演示数据不干净：已存在同名样品「${TARGET_SAMPLE_NAME}」（${dup.code}）`);
    }

    // 确认首页左侧导航分组展开且首屏内容完成渲染
    await ensureNavGroupExpanded(page, '我的事务');
    await ensureNavGroupExpanded(page, '订单履约');
    await page.getByText('接着完成').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(800);

    // 首屏就绪且前置检查全部通过后才清理旧产物
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });

    const frames = [];
    async function captureStep(label, targetLocator, actFn, value) {
      const idx = frames.length + 1;
      const image = `${String(idx).padStart(2, '0')}.webp`;
      const loc = targetLocator(page);
      await loc.waitFor({ state: 'visible', timeout: 12000 });
      await loc.scrollIntoViewIfNeeded().catch(() => {});
      await waitToastGone(page);
      await page.mouse.move(0, 0);
      await page.waitForTimeout(180);
      const rawBox = await loc.boundingBox();
      const target = clampTarget(rawBox, `Step ${idx} ${label}`);
      await checkFloatingOverlap(page, target, `Step ${idx} ${label}`);
      await shot(page, path.join(out, String(idx).padStart(2, '0')));
      frames.push({ image, target, ...(value !== undefined ? { value } : {}) });
      console.log(`captured ${image}: ${label} target=${JSON.stringify(target)}`);
      await actFn(loc, page);
      await page.waitForTimeout(260);
    }

    const dlg = (p, title) => p.getByRole('dialog').filter({ hasText: title }).first();
    const detail = p => p.locator('[data-sample-detail]').first();

    // 1. 打开「样品仓库」
    await captureStep('打开「样品仓库」', p => p.locator('[data-ai-guide="nav.samples"]'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('[data-ai-guide="samples.create"]').waitFor({ state: 'visible', timeout: 10000 });
    });

    // 2. 点击「新建样品」
    await captureStep('点击「新建样品」', p => p.locator('[data-ai-guide="samples.create"]'), async (l, p) => {
      await l.click();
      await p.getByLabel('名称', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    });

    // 3. 填写样品名称
    await captureStep('填写样品名称', p => p.getByLabel('名称', { exact: true }), async l => {
      await l.fill(TARGET_SAMPLE_NAME);
    }, TARGET_SAMPLE_NAME);

    // 4. 填写来源说明
    await captureStep('填写来源说明', p => p.getByLabel('来源说明', { exact: true }), async l => {
      await l.fill(SOURCE_DESC);
    }, SOURCE_DESC);

    // 5. 下一步（进入形态与数量）
    await captureStep('点击「下一步」进入形态与数量', p => p.getByRole('button', { name: '下一步', exact: true }), async (l, p) => {
      await l.click();
      await p.getByLabel('形态', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    });

    // 6. 选择形态「米样」
    await captureStep('选择形态「米样」', p => p.getByLabel('形态', { exact: true }), async l => {
      await l.selectOption(FORM_VALUE);
    }, FORM_VALUE);

    // 7. 填写数量 / 长度「5」
    await captureStep('填写数量 5', p => p.getByLabel('数量 / 长度', { exact: true }), async l => {
      await l.fill(INIT_QTY);
    }, INIT_QTY);

    // 8. 下一步（进入规格与位置）
    await captureStep('点击「下一步」进入规格与位置', p => p.getByRole('button', { name: '下一步', exact: true }), async (l, p) => {
      await l.click();
      await p.getByLabel('存放位置', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    });

    // 9. 填写存放位置「样品间 A-1」
    await captureStep('填写存放位置', p => p.getByLabel('存放位置', { exact: true }), async l => {
      await l.fill(INIT_LOCATION);
    }, INIT_LOCATION);

    // 10. 填写备注
    await captureStep('填写备注', p => p.getByLabel('备注', { exact: true }), async l => {
      await l.fill(SAMPLE_NOTE);
    }, SAMPLE_NOTE);

    // 11. 下一步（进入确认提交）
    await captureStep('点击「下一步」进入确认提交', p => p.getByRole('button', { name: '下一步', exact: true }), async (l, p) => {
      await l.click();
      await p.getByRole('button', { name: '登记样品', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    });

    // 12. 点击「登记样品」入库
    let createdCode = '';
    await captureStep('点击「登记样品」', p => p.getByRole('button', { name: '登记样品', exact: true }), async (l, p) => {
      await l.click();
      await detail(p).waitFor({ state: 'visible', timeout: 12000 });
      await detail(p).getByText(TARGET_SAMPLE_NAME).first().waitFor({ state: 'visible', timeout: 10000 });
      await detail(p).getByText(INIT_LOCATION).first().waitFor({ state: 'visible', timeout: 10000 });
      const st = await readWorkspaceState(p);
      const created = (st.fulfillment?.samples || []).find(s => s.name === TARGET_SAMPLE_NAME);
      if (!created) throw new Error('未能找到刚创建的样品记录');
      createdCode = created.code;
      await waitToastGone(p);
    });

    // 13. 点击「移位」
    await captureStep('点击「移位」', p => detail(p).getByRole('button', { name: '移位', exact: true }), async (l, p) => {
      await l.click();
      await dlg(p, '登记移位').waitFor({ state: 'visible', timeout: 10000 });
    });

    // 14. 填写新位置「样品间 B-3」
    await captureStep('填写新位置', p => dlg(p, '登记移位').getByLabel('新位置', { exact: true }), async l => {
      await l.fill(NEW_LOCATION);
    }, NEW_LOCATION);

    // 15. 保存移位
    await captureStep('保存移位', p => dlg(p, '登记移位').getByRole('button', { name: '保存流转', exact: true }), async (l, p) => {
      await l.click();
      await dlg(p, '登记移位').waitFor({ state: 'hidden', timeout: 10000 });
      await detail(p).getByText(NEW_LOCATION).first().waitFor({ state: 'visible', timeout: 10000 });
      await waitToastGone(p);
    });

    // 16. 点击「借出」
    await captureStep('点击「借出」', p => detail(p).getByRole('button', { name: '借出', exact: true }), async (l, p) => {
      await l.click();
      await dlg(p, '登记借出').waitFor({ state: 'visible', timeout: 10000 });
    });

    // 17. 填写借出数量「2」
    await captureStep('填写借出数量 2', p => dlg(p, '登记借出').getByLabel(/本次数量/), async l => {
      await l.fill(LEND_QTY);
    }, LEND_QTY);

    // 18. 选择借用人「沈禾」
    await captureStep('选择借用人沈禾', p => dlg(p, '登记借出').getByLabel('借用人', { exact: true }), async l => {
      await l.selectOption(BORROWER_PROFILE_ID);
    }, BORROWER_NAME);

    // 19. 填写预计归还日「2026-12-28」
    await captureStep('填写预计归还日', p => dlg(p, '登记借出').getByLabel('预计归还日', { exact: true }), async l => {
      await l.fill(EXPECTED_RETURN_DATE);
    }, EXPECTED_RETURN_DATE);

    // 20. 保存借出
    await captureStep('保存借出', p => dlg(p, '登记借出').getByRole('button', { name: '保存流转', exact: true }), async (l, p) => {
      await l.click();
      await dlg(p, '登记借出').waitFor({ state: 'hidden', timeout: 10000 });
      await detail(p).getByText('部分借出').first().waitFor({ state: 'visible', timeout: 10000 });
      await waitToastGone(p);
    });

    // 21. 切换到「我的工作」核对待归还待办
    await captureStep('打开「我的工作」核对待归还待办', p => p.locator('[data-ai-guide="nav.cockpit"]'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.getByText(TARGET_SAMPLE_NAME).first().waitFor({ state: 'visible', timeout: 10000 });
      await p.getByText(`应还 ${EXPECTED_RETURN_DATE}`).first().waitFor({ state: 'visible', timeout: 10000 });
    });

    // 22. 从待办点回样品详情页
    await captureStep('点击待归还待办返回样品详情', p => p.locator('main button, main .mist-row, main [role="button"], main li, main a').filter({ hasText: TARGET_SAMPLE_NAME }).filter({ hasText: `应还 ${EXPECTED_RETURN_DATE}` }).first(), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await detail(p).waitFor({ state: 'visible', timeout: 10000 });
      await detail(p).getByRole('button', { name: '归还', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    });

    // 23. 点击「归还」
    await captureStep('点击「归还」', p => detail(p).getByRole('button', { name: '归还', exact: true }), async (l, p) => {
      await l.click();
      await dlg(p, '登记分次归还').waitFor({ state: 'visible', timeout: 10000 });
    });

    // 24. 填写归还数量「1」（部分归还）
    await captureStep('填写归还数量 1', p => dlg(p, '登记分次归还').getByLabel(/本次数量/), async l => {
      await l.fill(RETURN_QTY);
    }, RETURN_QTY);

    // 25. 填写归还位置「样品间 B-3」（避免归还默认落入空库位）
    await captureStep('填写归还位置', p => dlg(p, '登记分次归还').getByLabel('新位置', { exact: true }), async l => {
      await l.fill(NEW_LOCATION);
    }, NEW_LOCATION);

    // 26. 保存归还
    await captureStep('保存归还', p => dlg(p, '登记分次归还').getByRole('button', { name: '保存流转', exact: true }), async (l, p) => {
      await l.click();
      await dlg(p, '登记分次归还').waitFor({ state: 'hidden', timeout: 10000 });
      await detail(p).getByText(/可用 4 米 · 借出未还 1 米 · 样品间 B-3/).first().waitFor({ state: 'visible', timeout: 10000 });
      await waitToastGone(p);
    });

    // result.webp：返回干净的「样品仓库」左右双栏，滚至「形态与余额」与完整「流转记录」同屏清晰呈现
    await page.locator('[data-ai-guide="nav.samples"]').click();
    await waitAppReady(page);
    await page.locator('main .mist-tr').filter({ hasText: TARGET_SAMPLE_NAME }).first().click();
    await waitAppReady(page);
    await detail(page).getByText(/可用 4 米 · 借出未还 1 米 · 样品间 B-3/).first().waitFor({ state: 'visible', timeout: 10000 });
    await detail(page).getByText('归还 1米').first().waitFor({ state: 'visible', timeout: 10000 });

    const layout = await page.evaluate(() => {
      const box = document.querySelector('[data-sample-detail]');
      const balanceBlock = [...(box?.querySelectorAll('*') || [])].find(el => el.textContent?.trim() === '形态与余额');
      const scroller = (() => {
        let cur = box?.parentElement || null;
        while (cur) {
          const ov = getComputedStyle(cur).overflowY;
          if ((ov === 'auto' || ov === 'scroll') && cur.scrollHeight > cur.clientHeight + 20) return cur;
          cur = cur.parentElement;
        }
        return document.scrollingElement;
      })();
      if (scroller && balanceBlock) {
        const sr = scroller === document.scrollingElement ? { top: 0 } : scroller.getBoundingClientRect();
        const br = balanceBlock.getBoundingClientRect();
        scroller.scrollTop += (br.top - sr.top) - 72;
      }
      const r = box?.getBoundingClientRect();
      return {
        scrolled: scroller ? Math.round(scroller.scrollTop) : 0,
        detail: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null,
      };
    });
    console.log('RESULT LAYOUT:', JSON.stringify(layout));

    await page.mouse.move(0, 0);
    await waitToastGone(page);
    await page.waitForTimeout(450);
    await shot(page, path.join(out, 'result'));

    // 后端状态断言闭环
    const stAfter = await readWorkspaceState(page);
    const sampleAfter = (stAfter.fulfillment?.samples || []).find(s => s.name === TARGET_SAMPLE_NAME);
    const nonZeroPositions = (sampleAfter?.positions || []).filter(pos => pos.available > 0);
    if (
      !sampleAfter
      || sampleAfter.quantity !== 5
      || sampleAfter.available !== 4
      || sampleAfter.location !== NEW_LOCATION
      || nonZeroPositions.length !== 1
      || nonZeroPositions[0].location !== NEW_LOCATION
      || nonZeroPositions[0].available !== 4
    ) {
      throw new Error(`样品最终状态断言失败：${JSON.stringify(sampleAfter)}`);
    }
    const moves = (stAfter.fulfillment?.sampleMovements || []).filter(m => m.sampleId === sampleAfter.id);
    const kinds = moves.map(m => m.kind);
    for (const reqKind of ['receive', 'move', 'lend', 'return']) {
      if (!kinds.includes(reqKind)) throw new Error(`缺少流转记录 ${reqKind}：${JSON.stringify(kinds)}`);
    }
    const lendMove = moves.find(m => m.kind === 'lend');
    const returnMove = moves.find(m => m.kind === 'return');
    if (!lendMove || lendMove.quantity !== 2 || lendMove.borrowerId !== BORROWER_PROFILE_ID || lendMove.expectedReturn !== EXPECTED_RETURN_DATE) {
      throw new Error(`借出记录断言失败：${JSON.stringify(lendMove)}`);
    }
    if (!returnMove || returnMove.quantity !== 1 || returnMove.loanId !== lendMove.id) {
      throw new Error(`归还记录断言失败：${JSON.stringify(returnMove)}`);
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
      throw new Error(`${LESSON_DIR} 捕获到 pageerror（阻断）：\n${errors.join('\n')}`);
    }
    console.log(`ok ${LESSON_DIR}（${frames.length} 步 + result，commit ${COMMIT.slice(0, 8)}）`);
    console.log('SUMMARY:', JSON.stringify({
      sample: `${createdCode || sampleAfter.code} ${sampleAfter.name}`,
      initLocation: INIT_LOCATION,
      newLocation: sampleAfter.location,
      quantity: sampleAfter.quantity,
      available: sampleAfter.available,
      lentRemaining: lendMove.quantity - returnMove.quantity,
      borrower: `${lendMove.borrowerId} (${lendMove.person})`,
      expectedReturn: lendMove.expectedReturn,
      movementKinds: kinds,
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
