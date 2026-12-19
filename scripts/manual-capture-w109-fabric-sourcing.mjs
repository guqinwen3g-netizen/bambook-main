#!/usr/bin/env node
/**
 * Wave 109 实景互动动画课独立采集脚本：
 * fabric-sourcing — 【业务员】面料寻样与供应商询价比价
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 强校验 res?.mode === 'local'
 * - 强校验操作账号 demo-buyer（沈禾，面料部业务员）同时具备 products:write 与 procurement:write 双权
 * - 全部使用纯虚构演示数据与仓库种子模拟公司
 * - 浮标重叠严格阻断（checkFloatingOverlap 命中即抛错）
 * - 空白帧严格阻断（像素亮度方差 < 12 或体积 < 8192B 即抛错）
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
const LESSON_DIR = 'fabric-sourcing';
const OPERATOR_PROFILE_ID = 'demo-buyer';

// 第一段：面料寻样演示数据
const FABRIC_NAME = '精纺美利奴双面呢';
const FABRIC_DUE = '2027-01-15';
const FABRIC_REQUEST = '门幅 148cm，克重 320g/m²，含羊毛 ≥80%';
const CANDIDATE_SUPPLIER = '华盛毛纺';
const CANDIDATE_ARTICLE = 'HS-2811-GRS';
const CANDIDATE_PRICE = '62';
const FABRIC_ANSWER = '已确认现货色卡，MOQ 300 米，交期 25 天';

// 第二段：询价比价（RFQ）演示数据
const TARGET_RFQ_CODE = 'RFQ-26-001';
const INVITE_SUPPLIER = '博远纺织贸易';
const QUOTE_PRICE = '92';
const QUOTE_TERMS = '月结 30 天';
const QUOTE_VALID_UNTIL = '2027-01-15';
const AWARD_SUPPLIER = '江南成衣';
const AWARD_REASON = '交期早 5 天且付款条件更优，确保按期出运';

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
  await page.locator('.bds-auth-entrance, .bds-auth-entrance-anchor').first().waitFor({ state: 'hidden', timeout: 12000 }).catch(() => {});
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
    const sess = await session(page, OPERATOR_PROFILE_ID);
    const perms = sess.user?.permissions || [];
    const hasDual = perms.includes('*') || (perms.includes('products:write') && perms.includes('procurement:write'));
    if (!hasDual) {
      throw new Error(`demo-buyer 缺少面料寻样与询价双权（products:write + procurement:write）：${JSON.stringify(perms)}`);
    }
    console.log(`RBAC OK: ${sess.user.id} (${sess.user.displayName}) has products:write & procurement:write`);

    // 前置核查：确认干净本地演示数据
    const stBefore = await readWorkspaceState(page);
    if (!stBefore) throw new Error('未能读取本地演示工作区');
    if ((stBefore.fabrics || []).some(f => f.name === FABRIC_NAME)) {
      throw new Error(`演示数据不干净：已存在同名面料寻样「${FABRIC_NAME}」`);
    }
    const rfqBefore = (stBefore.rfqs || []).find(r => r.code === TARGET_RFQ_CODE);
    if (!rfqBefore || rfqBefore.state !== 'open') {
      throw new Error(`演示数据不干净：${TARGET_RFQ_CODE} 不存在或非询价中状态：${JSON.stringify(rfqBefore?.state)}`);
    }
    const boyuan = (stBefore.market?.suppliers || []).find(s => s.name === INVITE_SUPPLIER);
    if (!boyuan || rfqBefore.supplierIds.includes(boyuan.id)) {
      throw new Error(`演示数据不干净：${INVITE_SUPPLIER} 不存在或已在 ${TARGET_RFQ_CODE} 邀请名单中`);
    }

    await ensureNavGroupExpanded(page, '我的事务');
    await ensureNavGroupExpanded(page, '订单履约');
    await page.getByText('接着完成').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(800);

    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });

    const frames = [];
    async function captureStep(label, targetLocator, actFn, value, beforeShot) {
      const idx = frames.length + 1;
      const image = `${String(idx).padStart(2, '0')}.webp`;
      const loc = targetLocator(page);
      await loc.waitFor({ state: 'visible', timeout: 12000 });
      await loc.scrollIntoViewIfNeeded().catch(() => {});
      if (beforeShot) await beforeShot(page, loc);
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
    const rfqDetail = p => p.locator('[data-rfq-detail]').first();

    // ─── 第一段：面料寻样闭环（fabric.create → fabric.answer → fabric.confirm）───

    // 1. 打开「开发与寻样」
    await captureStep('打开「开发与寻样」', p => p.locator('[data-ai-guide="nav.development"]'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
    });

    // 2. 切到「面料寻样」页签
    await captureStep('切到「面料寻样」页签', p => p.locator('[data-ai-guide="development.tab.sourcing"]'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
    });

    // 3. 点击「新建面料寻样」
    await captureStep('点击「新建面料寻样」', p => p.locator('[data-ai-guide="development.create"]'), async (l, p) => {
      await l.click();
      await dlg(p, '新建面料寻样').waitFor({ state: 'visible', timeout: 10000 });
      await p.waitForTimeout(300);
    });

    // 4. 填写面料需求（校验「目标日期」已标红星且未填时「创建寻样任务」禁用）
    await captureStep('填写面料需求', p => dlg(p, '新建面料寻样').locator('input[type="text"], input:not([type])').first(), async l => {
      await l.fill(FABRIC_NAME);
    }, FABRIC_NAME, async p => {
      const d = dlg(p, '新建面料寻样');
      const dueLabel = await d.locator('label, .mist-field-label').filter({ hasText: '目标日期' }).first().textContent();
      if (!dueLabel || !dueLabel.includes('*')) {
        throw new Error(`「目标日期」未标必填红星：${JSON.stringify(dueLabel)}`);
      }
      const createDisabled = await d.getByRole('button', { name: '创建寻样任务' }).isDisabled();
      if (!createDisabled) {
        throw new Error('未填必填项时「创建寻样任务」应为禁用状态');
      }
    });

    // 5. 填写目标日期（前端已标必填红星，未填时「创建寻样任务」禁用）
    await captureStep('填写目标日期', p => dlg(p, '新建面料寻样').locator('input[type="date"]').first(), async l => {
      await l.fill(FABRIC_DUE);
    }, FABRIC_DUE, async p => {
      const createDisabled = await dlg(p, '新建面料寻样').getByRole('button', { name: '创建寻样任务' }).isDisabled();
      if (!createDisabled) {
        throw new Error('未填目标日期时「创建寻样任务」仍应为禁用状态');
      }
    });

    // 6. 填写具体要求
    await captureStep('填写具体要求', p => dlg(p, '新建面料寻样').locator('textarea').first(), async l => {
      await l.fill(FABRIC_REQUEST);
    }, FABRIC_REQUEST);

    // 7. 提交「创建寻样任务」
    await captureStep('点击「创建寻样任务」', p => dlg(p, '新建面料寻样').getByRole('button', { name: '创建寻样任务' }), async (l, p) => {
      await l.click();
      await p.locator('main .mist-tr').filter({ hasText: FABRIC_NAME }).first().waitFor({ state: 'visible', timeout: 12000 });
      await waitAppReady(p);
    });

    const createdFabric = (await readWorkspaceState(page)).fabrics.find(f => f.name === FABRIC_NAME);
    if (!createdFabric) throw new Error('fabric.create 后未在后端找到新建寻样任务');
    const createdFabricCode = createdFabric.code;

    // 8. 打开刚创建的寻样任务
    await captureStep(`打开寻样任务「${FABRIC_NAME}」`, p => p.locator('main .mist-tr').filter({ hasText: FABRIC_NAME }).first(), async (l, p) => {
      await l.click();
      await dlg(p, '面料寻样详情').waitFor({ state: 'visible', timeout: 10000 });
      await p.waitForTimeout(300);
    });

    // 9. 点击「添加候选」
    await captureStep('点击「添加候选」', p => dlg(p, '面料寻样详情').getByRole('button', { name: '添加候选' }), async (l, p) => {
      await l.click();
      await dlg(p, '面料寻样详情').locator('select[aria-label="候选供应商"]').waitFor({ state: 'visible', timeout: 8000 });
      await p.waitForTimeout(250);
    });

    // 10. 选择候选供应商「华盛毛纺」
    await captureStep('选择候选供应商', p => dlg(p, '面料寻样详情').locator('select[aria-label="候选供应商"]'), async l => {
      await l.selectOption({ label: CANDIDATE_SUPPLIER });
    }, CANDIDATE_SUPPLIER, async (p, l) => {
      const box = await l.boundingBox();
      if (!box || box.width < 120) {
        throw new Error(`候选供应商下拉框仍过窄：${JSON.stringify(box)}`);
      }
      await dlg(p, '面料寻样详情').locator('[data-fabric-candidate-row="0"]').first().scrollIntoViewIfNeeded().catch(() => {});
    });

    // 11. 填写品号
    await captureStep('填写品号', p => dlg(p, '面料寻样详情').locator('input[aria-label="品号"]'), async l => {
      await l.fill(CANDIDATE_ARTICLE);
    }, CANDIDATE_ARTICLE);

    // 12. 填写价格
    await captureStep('填写价格', p => dlg(p, '面料寻样详情').locator('input[aria-label="价格"]'), async l => {
      await l.fill(CANDIDATE_PRICE);
    }, CANDIDATE_PRICE);

    // 13. 填写寻样答复
    await captureStep('填写寻样答复', p => dlg(p, '面料寻样详情').locator('textarea').nth(1), async l => {
      await l.fill(FABRIC_ANSWER);
    }, FABRIC_ANSWER);

    // 14. 保存寻样答复
    await captureStep('点击「保存寻样答复」', p => dlg(p, '面料寻样详情').getByRole('button', { name: '保存寻样答复' }), async (l, p) => {
      await l.click();
      await dlg(p, '面料寻样详情').waitFor({ state: 'hidden', timeout: 10000 });
      await p.locator('main .mist-tr').filter({ hasText: FABRIC_NAME }).filter({ hasText: '待发起人确认' }).first().waitFor({ state: 'visible', timeout: 10000 });
      await waitAppReady(p);
    });

    // 15. 再次打开寻样任务准备确认结案
    await captureStep('再次打开寻样任务', p => p.locator('main .mist-tr').filter({ hasText: FABRIC_NAME }).first(), async (l, p) => {
      await l.click();
      await dlg(p, '面料寻样详情').waitFor({ state: 'visible', timeout: 10000 });
      await dlg(p, '面料寻样详情').locator('select[aria-label="确认采用的候选"]').waitFor({ state: 'visible', timeout: 8000 });
      await p.waitForTimeout(300);
    });

    // 16. 点击「确认结果」结案（先将「确认采用的候选」下拉滚入视口，与底部「确认结果」同屏展示）
    await captureStep('点击「确认结果」', p => dlg(p, '面料寻样详情').getByRole('button', { name: '确认结果' }), async (l, p) => {
      await l.click();
      await dlg(p, '面料寻样详情').waitFor({ state: 'hidden', timeout: 10000 });
      await p.locator('main .mist-tr').filter({ hasText: FABRIC_NAME }).filter({ hasText: '已结案' }).first().waitFor({ state: 'visible', timeout: 10000 });
      await waitAppReady(p);
    }, undefined, async p => {
      const sel = dlg(p, '面料寻样详情').locator('select[aria-label="确认采用的候选"]');
      await sel.waitFor({ state: 'visible', timeout: 8000 });
      await sel.scrollIntoViewIfNeeded();
      await p.waitForTimeout(180);
    });

    // ─── 第二段：询价比价闭环（rfq.invite → rfq.quote → rfq.award）───

    // 17. 打开「采购管理」
    await captureStep('打开「采购管理」', p => p.locator('[data-ai-guide="nav.procurement"]'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
    });

    // 18. 切到「询价比价」页签
    await captureStep('切到「询价比价」页签', p => p.locator('[data-ai-guide="procurement.tab.rfq"]'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
    });

    // 19. 点击 RFQ-26-001 打开详情
    await captureStep(`选择询价单 ${TARGET_RFQ_CODE}`, p => p.locator('main .mist-tr').filter({ hasText: TARGET_RFQ_CODE }).first(), async (l, p) => {
      await l.click();
      await rfqDetail(p).waitFor({ state: 'visible', timeout: 10000 });
      await waitAppReady(p);
    });

    // 20. 点击「追加邀请」
    await captureStep('点击「追加邀请」', p => rfqDetail(p).getByRole('button', { name: '追加邀请' }), async (l, p) => {
      await l.click();
      await dlg(p, '追加邀请供应商').waitFor({ state: 'visible', timeout: 10000 });
      await p.waitForTimeout(250);
    });

    // 21. 勾选「博远纺织贸易 · 面料贸易」
    await captureStep(`勾选「${INVITE_SUPPLIER}」`, p => dlg(p, '追加邀请供应商').locator('label').filter({ hasText: INVITE_SUPPLIER }).first(), async l => {
      await l.click();
    }, INVITE_SUPPLIER);

    // 22. 提交「追加邀请」
    await captureStep('提交「追加邀请」', p => dlg(p, '追加邀请供应商').getByRole('button', { name: '追加邀请' }), async (l, p) => {
      await l.click();
      await dlg(p, '追加邀请供应商').waitFor({ state: 'hidden', timeout: 10000 });
      await rfqDetail(p).getByText(`待报价：${INVITE_SUPPLIER}`).waitFor({ state: 'visible', timeout: 10000 });
      await waitAppReady(p);
    });

    // 23. 点击「登记报价」
    await captureStep('点击「登记报价」', p => rfqDetail(p).getByRole('button', { name: '登记报价' }), async (l, p) => {
      await l.click();
      await p.locator('main select[aria-label="供应商"]').waitFor({ state: 'visible', timeout: 10000 });
      await p.waitForTimeout(300);
    });

    // 24. 选择报价供应商「博远纺织贸易」
    await captureStep('选择报价供应商', p => p.locator('main select[aria-label="供应商"]'), async l => {
      await l.selectOption({ label: INVITE_SUPPLIER });
    }, INVITE_SUPPLIER);

    // 25. 填写单价（每件）
    await captureStep('填写报价单价', p => p.locator('main input[type="number"], main input[inputmode="decimal"]').first(), async l => {
      await l.fill(QUOTE_PRICE);
    }, QUOTE_PRICE);

    // 26. 点击「下一步」进入交付约定
    await captureStep('进入「交付约定」', p => p.locator('main').getByRole('button', { name: '下一步' }), async (l, p) => {
      await l.click();
      await p.locator('main select[aria-label="付款条件"]').waitFor({ state: 'visible', timeout: 10000 });
      await p.waitForTimeout(250);
    });

    // 27. 选择付款条件「月结 30 天」
    await captureStep('选择付款条件', p => p.locator('main select[aria-label="付款条件"]'), async l => {
      await l.selectOption({ label: QUOTE_TERMS });
    }, QUOTE_TERMS);

    // 28. 填写报价有效期
    await captureStep('填写报价有效期', p => p.locator('main input[type="date"]').nth(1), async l => {
      await l.fill(QUOTE_VALID_UNTIL);
    }, QUOTE_VALID_UNTIL);

    // 29. 点击「下一步」进入确认提交
    await captureStep('进入「确认提交」', p => p.locator('main').getByRole('button', { name: '下一步' }), async (l, p) => {
      await l.click();
      await p.locator('main').getByRole('button', { name: '登记报价' }).waitFor({ state: 'visible', timeout: 12000 });
      await p.waitForTimeout(250);
    });

    // 30. 提交「登记报价」
    await captureStep('提交「登记报价」', p => p.locator('main').getByRole('button', { name: '登记报价' }), async (l, p) => {
      await l.click();
      await rfqDetail(p).waitFor({ state: 'visible', timeout: 12000 });
      await rfqDetail(p).getByText(INVITE_SUPPLIER).first().waitFor({ state: 'visible', timeout: 10000 });
      await waitAppReady(p);
    });

    // 31. 在比价表中点击第 2 名「江南成衣」行的「定标」（适度滚动使 3 行比价表与「用邮箱发询价函」完整同屏，且第 3 行「博远纺织贸易」不被「小竹」浮标遮挡）
    await captureStep(`定标「${AWARD_SUPPLIER}」`, p => rfqDetail(p).getByRole('button', { name: `定标 ${AWARD_SUPPLIER}` }), async (l, p) => {
      await l.click();
      await dlg(p, `定标 ${AWARD_SUPPLIER}`).waitFor({ state: 'visible', timeout: 10000 });
      await p.waitForTimeout(250);
    }, undefined, async p => {
      await p.evaluate(() => {
        const box = document.querySelector('[data-rfq-detail]');
        const anchor = Array.from(box?.querySelectorAll('button') || []).find(el => (el.textContent || '').includes('用邮箱发询价函'))
          || Array.from(box?.querySelectorAll('button') || []).find(el => (el.textContent || '').includes('定标 博远纺织贸易'));
        if (!box || !anchor) return;
        let cur = box.parentElement;
        while (cur) {
          const ov = getComputedStyle(cur).overflowY;
          if ((ov === 'auto' || ov === 'scroll') && cur.scrollHeight > cur.clientHeight + 20) {
            const bottom = anchor.getBoundingClientRect().bottom;
            const targetBottom = 790;
            if (bottom > targetBottom) cur.scrollTop += Math.ceil(bottom - targetBottom);
            break;
          }
          cur = cur.parentElement;
        }
      });
      await p.waitForTimeout(220);
      const thirdAward = rfqDetail(p).getByRole('button', { name: `定标 ${INVITE_SUPPLIER}` });
      await thirdAward.waitFor({ state: 'visible', timeout: 8000 });
      const thirdRaw = await thirdAward.boundingBox();
      const thirdBox = clampTarget(thirdRaw, `Step 31 第 3 行「${INVITE_SUPPLIER}」定标按钮`);
      await checkFloatingOverlap(p, thirdBox, `Step 31 第 3 行「${INVITE_SUPPLIER}」定标按钮`);
      console.log(`clearance OK: 第 3 行「定标 ${INVITE_SUPPLIER}」box=${JSON.stringify(thirdBox)}`);
    });

    // 32. 填写非最低价必填定标理由
    await captureStep('填写定标理由', p => dlg(p, `定标 ${AWARD_SUPPLIER}`).locator('textarea').first(), async l => {
      await l.fill(AWARD_REASON);
    }, AWARD_REASON);

    // 33. 点击「定标并生成采购草稿」
    await captureStep('定标并生成采购草稿', p => dlg(p, `定标 ${AWARD_SUPPLIER}`).getByRole('button', { name: '定标并生成采购草稿' }), async (l, p) => {
      await l.click();
      await dlg(p, `定标 ${AWARD_SUPPLIER}`).waitFor({ state: 'hidden', timeout: 10000 });
      await waitAppReady(p);
    });

    // 后端状态断言闭环
    const stAfter = await readWorkspaceState(page);
    const fabricAfter = (stAfter.fabrics || []).find(f => f.name === FABRIC_NAME);
    if (
      !fabricAfter
      || !fabricAfter.confirmed
      || fabricAfter.state !== '已结案'
      || !(fabricAfter.candidates || []).some(c => c.supplier === CANDIDATE_SUPPLIER && c.article === CANDIDATE_ARTICLE && c.price === CANDIDATE_PRICE)
      || !fabricAfter.chosenCandidateId
    ) {
      throw new Error(`面料寻样最终状态断言失败：${JSON.stringify(fabricAfter)}`);
    }
    const rfqAfter = (stAfter.rfqs || []).find(r => r.code === TARGET_RFQ_CODE);
    if (
      !rfqAfter
      || rfqAfter.state !== 'awarded'
      || !rfqAfter.supplierIds.includes(boyuan.id)
      || !(rfqAfter.quotes || []).some(q => q.supplierId === boyuan.id && !q.declined && q.price === Number(QUOTE_PRICE))
      || !rfqAfter.award
      || rfqAfter.award.supplier !== AWARD_SUPPLIER
      || !rfqAfter.award.purchaseCode
      || !rfqAfter.award.flags.some(flag => flag.includes('非最低价'))
      || rfqAfter.award.reason !== AWARD_REASON
    ) {
      throw new Error(`询价单最终状态断言失败：${JSON.stringify(rfqAfter)}`);
    }
    const generatedPo = (stAfter.fulfillment?.purchases || []).find(p => p.id === rfqAfter.award.purchaseId);
    if (!generatedPo || generatedPo.state !== 'draft') {
      throw new Error(`未生成采购草稿断言失败：${JSON.stringify(generatedPo)}`);
    }

    // result.webp：返回询价比价页签选中 RFQ-26-001，同屏展示「已定标」状态横幅、采购草稿单号、非最低价理由与 3 家折人民币比价表
    await page.locator('[data-ai-guide="nav.procurement"]').click();
    await waitAppReady(page);
    await page.locator('[data-ai-guide="procurement.tab.rfq"]').click();
    await waitAppReady(page);
    await page.locator('main .mist-tr').filter({ hasText: TARGET_RFQ_CODE }).first().click();
    await waitAppReady(page);
    await rfqDetail(page).getByText(`已定标 ${AWARD_SUPPLIER}`).first().waitFor({ state: 'visible', timeout: 10000 });
    await rfqDetail(page).getByText(rfqAfter.award.purchaseCode).first().waitFor({ state: 'visible', timeout: 10000 });
    await page.evaluate(() => {
      const box = document.querySelector('[data-rfq-detail]');
      let cur = box?.parentElement || null;
      while (cur) {
        const ov = getComputedStyle(cur).overflowY;
        if ((ov === 'auto' || ov === 'scroll') && cur.scrollHeight > cur.clientHeight + 20) {
          cur.scrollTop = 0;
          break;
        }
        cur = cur.parentElement;
      }
      window.scrollTo(0, 0);
    });
    await page.mouse.move(0, 0);
    await waitToastGone(page);
    await page.waitForTimeout(450);
    await shot(page, path.join(out, 'result'));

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
      fabric: `${createdFabricCode} ${fabricAfter.name} -> ${fabricAfter.state}`,
      candidate: `${CANDIDATE_SUPPLIER} ${CANDIDATE_ARTICLE} ${CANDIDATE_PRICE} CNY`,
      rfq: `${rfqAfter.code} -> ${rfqAfter.state}`,
      invitedAdded: INVITE_SUPPLIER,
      quoteAdded: `${INVITE_SUPPLIER} ${QUOTE_PRICE} CNY (${QUOTE_TERMS}, valid ${QUOTE_VALID_UNTIL})`,
      award: `${rfqAfter.award.supplier} (${rfqAfter.award.flags.join('；')})`,
      purchaseDraft: `${rfqAfter.award.purchaseCode} (${generatedPo.state})`,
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
