#!/usr/bin/env node
/**
 * Wave 105 实景互动动画课独立采集脚本：
 * dev-rounds — 【业务员】开发轮次、打样与寄样
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实角色账号操作：服装部业务员顾言（demo-sales，具备 products:write）
 * - 全部使用内置虚构演示数据（DEV-F-26-001 燕麦色羊毛混纺双面呢 · 华盛毛纺 · Cedar & Crown）
 * - 浮标重叠严格阻断（checkFloatingOverlap 命中即抛错）
 * - 清理旧产物延后至首屏就绪与前置检查通过后；截每步与 result.webp 前等瞬时 toast 消失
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
const LESSON_DIR = 'dev-rounds';
const TARGET_DEV_CODE = 'DEV-F-26-001';
const TARGET_DEV_NAME = '燕麦色羊毛混纺双面呢';
const TARGET_FACTORY = '华盛毛纺';
const ROUND_REQUIREMENTS = '抗起球等级提升至 4 级，克重保持 420 g/m²，双面手感偏软糯';
const ROUND_TARGET_DATE = '2027-01-30';
const NEW_SAMPLE_CODE = 'HS-2701-L2';
const NEW_SAMPLE_LOCATION = '面料架 B-3';
const DISPATCH_QTY = '1';
const DISPATCH_RECIPIENT = 'Cedar & Crown / Emma Clarke';
const DISPATCH_TRACKING = 'SF202612200083';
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
    const sess = await session(page, 'demo-sales');
    if (!sess.user?.permissions?.includes('products:write') && !sess.user?.permissions?.includes('*')) {
      throw new Error('demo-sales 缺少 products:write 权限');
    }

    // 前置核查：确认干净本地演示数据（DEV-F-26-001 仅含 1 轮 R1-A-1、0 次寄样、SMP-2612-009 可用 2 / 3 米）
    const stBefore = await readWorkspaceState(page);
    if (!stBefore) throw new Error('未能读取本地演示工作区');
    const devBefore = (stBefore.devs || []).find(d => d.code === TARGET_DEV_CODE);
    if (!devBefore || devBefore.name !== TARGET_DEV_NAME) {
      throw new Error(`未找到目标演示开发案「${TARGET_DEV_CODE} ${TARGET_DEV_NAME}」`);
    }
    const roundsBefore = (stBefore.rounds || []).filter(r => r.devId === devBefore.id);
    if (roundsBefore.length !== 1 || roundsBefore[0].number !== 1) {
      throw new Error(`演示数据不干净：期望 1 轮，实际 ${roundsBefore.length}`);
    }
    const r1Before = (stBefore.versions || []).find(v => v.devId === devBefore.id && v.label === 'R1-A-1');
    if (!r1Before || (r1Before.dispatches || []).length !== 0) {
      throw new Error(`演示数据不干净：期望 R1-A-1 且 0 条寄样记录`);
    }
    const sampleBefore = (stBefore.fulfillment?.samples || []).find(s => s.code === 'SMP-2612-009');
    if (!sampleBefore || sampleBefore.available !== 2 || sampleBefore.quantity !== 3) {
      throw new Error(`演示数据不干净：期望 SMP-2612-009 可用 2 / 3 米，实际：${JSON.stringify(sampleBefore)}`);
    }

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
      await waitToastGone(page);
      await page.waitForTimeout(300);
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
      await page.waitForTimeout(500);
      console.log(`  [${image}] ${label}`);
    }

    // 确认「订单履约」展开
    const ordHead = page.getByRole('button', { name: '订单履约', exact: true });
    if ((await ordHead.getAttribute('aria-expanded')) !== 'true') {
      await ordHead.click();
      await page.waitForTimeout(300);
    }

    // 1. 点击左侧「开发与寻样」
    await captureStep('点击「开发与寻样」', p => p.locator('[data-ai-guide="nav.development"]'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('main h1').filter({ hasText: '开发与寻样' }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 2. 切换「面料开发」页签
    await captureStep('切换「面料开发」页签', p => p.locator('[role="tab"]').filter({ hasText: '面料开发' }).first(), async (l, p) => {
      await l.click();
      await p.locator('main .mist-tr').filter({ hasText: TARGET_DEV_NAME }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    // 3. 选中「燕麦色羊毛混纺双面呢」行
    await captureStep('选中「燕麦色羊毛混纺双面呢」行', p => p.locator('main .mist-tr').filter({ hasText: TARGET_DEV_NAME }).first(), async (l, p) => {
      await l.click();
      await p.getByRole('button', { name: '打开开发案', exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 4. 点击右侧预览区「打开开发案」
    await captureStep('点击「打开开发案」', p => p.getByRole('button', { name: '打开开发案', exact: true }), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('#mist-dev-rounds').waitFor({ state: 'visible', timeout: 8000 });
    });

    // 5. 在「开发轮次」卡片点击「开新一轮」
    await captureStep('点击「开新一轮」', p => p.locator('#mist-dev-rounds').getByRole('button', { name: '开新一轮', exact: true }), async (l, p) => {
      await l.click();
      await p.locator('[role="dialog"]').filter({ hasText: '开启第 2 轮' }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    const roundDlg = p => p.locator('[role="dialog"]').filter({ hasText: '开启第 2 轮' }).first();

    // 6. 勾选参考版本「R1-A-1 · 华盛毛纺」
    await captureStep('勾选参考版本「R1-A-1」', p => roundDlg(p).locator('label').filter({ hasText: 'R1-A-1' }).first(), async (l, p) => {
      await l.click();
      await p.waitForTimeout(200);
    });

    // 7. 点击「下一步：参与工厂」
    await captureStep('点击「下一步：参与工厂」', p => roundDlg(p).getByRole('button', { name: '下一步：参与工厂', exact: true }), async (l, p) => {
      await l.click();
      await roundDlg(p).locator('[role="group"][aria-label="参与工厂"]').waitFor({ state: 'visible', timeout: 8000 });
    });

    // 8. 勾选「华盛毛纺 · 字母 A」
    await captureStep('勾选「华盛毛纺 · 字母 A」', p => roundDlg(p).locator('label').filter({ hasText: TARGET_FACTORY }).first(), async (l, p) => {
      await l.click();
      await p.waitForTimeout(250);
    });

    // 9. 点击「下一步：共同要求」
    await captureStep('点击「下一步：共同要求」', p => roundDlg(p).getByRole('button', { name: '下一步：共同要求', exact: true }), async (l, p) => {
      await l.click();
      await roundDlg(p).locator('textarea').first().waitFor({ state: 'visible', timeout: 8000 });
    });

    // 10. 填写「本轮共同要求」
    await captureStep('填写本轮共同要求', p => roundDlg(p).locator('textarea').first(), async (l, p) => {
      await l.fill(ROUND_REQUIREMENTS);
      await p.waitForTimeout(200);
    }, ROUND_REQUIREMENTS);

    // 11. 填写「本轮目标日期」
    await captureStep('填写本轮目标日期', p => roundDlg(p).locator('input[type="date"]').first(), async (l, p) => {
      await l.fill(ROUND_TARGET_DATE);
      await p.waitForTimeout(200);
    }, ROUND_TARGET_DATE);

    // 12. 点击「下一步：逐厂要求」
    await captureStep('点击「下一步：逐厂要求」', p => roundDlg(p).getByRole('button', { name: '下一步：逐厂要求', exact: true }), async (l, p) => {
      await l.click();
      await roundDlg(p).getByRole('button', { name: '建立 R2-A-2', exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 13. 点击「建立 R2-A-2」（development.round.create）
    await captureStep('点击「建立 R2-A-2」', p => roundDlg(p).getByRole('button', { name: '建立 R2-A-2', exact: true }), async (l, p) => {
      await l.click();
      await roundDlg(p).waitFor({ state: 'hidden', timeout: 10000 });
      await p.locator('.mist-vers button[aria-pressed="true"]').filter({ hasText: 'R2-A-2' }).waitFor({ state: 'visible', timeout: 10000 });
      await waitToastGone(p);
    });

    // 14. 在新版本 R2-A-2 上点击「登记返样」
    await captureStep('点击「登记返样」', p => p.locator('#mist-dev-version').getByRole('button', { name: '登记返样', exact: true }), async (l, p) => {
      await l.click();
      await p.locator('[role="dialog"]').filter({ hasText: '登记 R2-A-2 返样实物' }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    const sampleDlg = p => p.locator('[role="dialog"]').filter({ hasText: '登记 R2-A-2 返样实物' }).first();

    // 15. 填写实物编号「HS-2701-L2」
    await captureStep('填写实物编号', p => sampleDlg(p).locator('.mist-field').filter({ hasText: '实物编号' }).locator('input'), async (l, p) => {
      await l.fill(NEW_SAMPLE_CODE);
      await p.waitForTimeout(200);
    }, NEW_SAMPLE_CODE);

    // 16. 填写实际位置「面料架 B-3」
    await captureStep('填写实际位置', p => sampleDlg(p).locator('.mist-field').filter({ hasText: '实际位置' }).locator('input'), async (l, p) => {
      await l.fill(NEW_SAMPLE_LOCATION);
      await p.waitForTimeout(200);
    }, NEW_SAMPLE_LOCATION);

    // 17. 点击「保存返样」（development.recordSample）
    await captureStep('点击「保存返样」', p => sampleDlg(p).getByRole('button', { name: '保存返样', exact: true }), async (l, p) => {
      await l.click();
      await sampleDlg(p).waitFor({ state: 'hidden', timeout: 10000 });
      await p.locator('#mist-dev-version').getByText(NEW_SAMPLE_CODE).waitFor({ state: 'visible', timeout: 10000 });
      await waitToastGone(p);
    });

    // 18. 切回已通过 QC 的「R1-A-1」版本准备寄样
    await captureStep('切回版本「R1-A-1」', p => p.locator('.mist-vers button').filter({ hasText: 'R1-A-1' }).first(), async (l, p) => {
      await l.click();
      await p.locator('.mist-vers button[aria-pressed="true"]').filter({ hasText: 'R1-A-1' }).waitFor({ state: 'visible', timeout: 8000 });
      await p.locator('#mist-dev-physical').getByRole('button', { name: '寄样', exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 19. 点击「本版实物与寄样」卡片上的「寄样」按钮
    await captureStep('点击「寄样」按钮', p => p.locator('#mist-dev-physical').getByRole('button', { name: '寄样', exact: true }), async (l, p) => {
      await l.click();
      await p.locator('[role="dialog"]').filter({ hasText: '从 R1-A-1 寄样' }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    const dispatchDlg = p => p.locator('[role="dialog"]').filter({ hasText: '从 R1-A-1 寄样' }).first();

    // 20. 填写「寄出数量（米）」：1（可用余额 2 米 → 1 米）
    await captureStep('填写寄出数量', p => dispatchDlg(p).locator('.mist-field').filter({ hasText: '寄出数量' }).locator('input'), async (l, p) => {
      await l.fill(DISPATCH_QTY);
      await p.waitForTimeout(200);
    }, DISPATCH_QTY);

    // 21. 填写「收件方」
    await captureStep('填写收件方', p => dispatchDlg(p).locator('.mist-field').filter({ hasText: '收件方' }).locator('input'), async (l, p) => {
      await l.fill(DISPATCH_RECIPIENT);
      await p.waitForTimeout(200);
    }, DISPATCH_RECIPIENT);

    // 22. 填写「运单号」
    await captureStep('填写运单号', p => dispatchDlg(p).locator('.mist-field').filter({ hasText: '运单号' }).locator('input'), async (l, p) => {
      await l.fill(DISPATCH_TRACKING);
      await p.waitForTimeout(200);
    }, DISPATCH_TRACKING);

    // 23. 点击「确认寄出」（development.sample.dispatch）
    await captureStep('点击「确认寄出」', p => dispatchDlg(p).getByRole('button', { name: '确认寄出', exact: true }), async (l, p) => {
      await l.click();
      await dispatchDlg(p).waitFor({ state: 'hidden', timeout: 10000 });
      await p.locator('#mist-dev-physical').getByText(DISPATCH_TRACKING).waitFor({ state: 'visible', timeout: 10000 });
      await p.locator('#mist-dev-physical').getByText('1 / 3 米').waitFor({ state: 'visible', timeout: 10000 });
      await waitToastGone(p);
    });

    // 定位 result.webp：同屏展示「本版实物与寄样」（1 / 3 米 + 寄样记录 SF202612200083）与「开发轮次」（含新增 R2-A-2）
    const layout = await page.evaluate(() => {
      const pCard = document.getElementById('mist-dev-physical');
      const rCard = document.getElementById('mist-dev-rounds');
      if (pCard) {
        const scroller = (() => {
          let node = pCard.parentElement;
          while (node) {
            const st = getComputedStyle(node);
            if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node;
            node = node.parentElement;
          }
          return document.scrollingElement;
        })();
        pCard.scrollIntoView({ block: 'start', inline: 'nearest' });
        if (scroller) scroller.scrollTop = Math.max(0, scroller.scrollTop - 24);
      }
      const pr = pCard?.getBoundingClientRect();
      const rr = rCard?.getBoundingClientRect();
      return {
        physical: pr ? { x: Math.round(pr.x), y: Math.round(pr.y), w: Math.round(pr.width), h: Math.round(pr.height), bottom: Math.round(pr.bottom) } : null,
        rounds: rr ? { x: Math.round(rr.x), y: Math.round(rr.y), w: Math.round(rr.width), h: Math.round(rr.height), bottom: Math.round(rr.bottom) } : null,
      };
    });
    console.log('RESULT LAYOUT:', JSON.stringify(layout));

    await waitToastGone(page);
    await page.waitForTimeout(450);
    await shot(page, path.join(out, 'result'));

    // 后端状态断言闭环
    const stAfter = await readWorkspaceState(page);
    const devAfter = (stAfter.devs || []).find(d => d.code === TARGET_DEV_CODE);
    const roundsAfter = (stAfter.rounds || []).filter(r => r.devId === devAfter.id);
    if (roundsAfter.length !== 2) {
      throw new Error(`期望保存后共 2 轮，实际 ${roundsAfter.length}`);
    }
    const r2After = (stAfter.versions || []).find(v => v.devId === devAfter.id && v.label === 'R2-A-2');
    if (!r2After || r2After.sample !== NEW_SAMPLE_CODE || !r2After.returnedAt) {
      throw new Error(`R2-A-2 返样状态异常：${JSON.stringify(r2After)}`);
    }
    const r1After = (stAfter.versions || []).find(v => v.devId === devAfter.id && v.label === 'R1-A-1');
    if (!r1After || (r1After.dispatches || []).length !== 1) {
      throw new Error(`R1-A-1 寄样记录异常：${JSON.stringify(r1After?.dispatches)}`);
    }
    const dispatch = r1After.dispatches[0];
    if (dispatch.trackingNo !== DISPATCH_TRACKING || dispatch.quantity !== 1 || dispatch.recipient !== DISPATCH_RECIPIENT) {
      throw new Error(`寄样字段不匹配：${JSON.stringify(dispatch)}`);
    }
    const sampleAfter = (stAfter.fulfillment?.samples || []).find(s => s.code === 'SMP-2612-009');
    if (!sampleAfter || sampleAfter.available !== 1 || sampleAfter.quantity !== 3) {
      throw new Error(`库存扣减断言失败：期望 SMP-2612-009 可用 1 / 3 米，实际：${JSON.stringify(sampleAfter)}`);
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
      dev: `${TARGET_DEV_CODE} ${TARGET_DEV_NAME}`,
      roundsBefore: roundsBefore.length,
      roundsAfter: roundsAfter.length,
      r2Label: r2After.label,
      r2Sample: r2After.sample,
      sampleBalanceBefore: `${sampleBefore.available}/${sampleBefore.quantity} ${sampleBefore.unit}`,
      sampleBalanceAfter: `${sampleAfter.available}/${sampleAfter.quantity} ${sampleAfter.unit}`,
      dispatchTracking: dispatch.trackingNo,
      dispatchRecipient: dispatch.recipient,
      dispatchPurpose: dispatch.purpose,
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
