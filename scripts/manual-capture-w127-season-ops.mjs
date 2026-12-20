#!/usr/bin/env node
/**
 * Wave 127 实景互动动画课独立采集脚本（第 102 课 · 4 合 1）：
 * season-ops — 【业务员/主管】季节企划复核、流行趋势与展会线索全链路
 *
 * 覆盖 wiki/matrix/coverage.json 中的 4 个未覆盖任务：
 *   - season-plan      （/?view=seasons：新建季节计划与里程碑、越界校验、编辑维护、业务员无权复核 403 与主管生成/更新季末回顾）
 *   - season-trend     （/?view=seasons&section=trends：登记流行趋势、关联使用中面料档案并推导客户报价、编辑补充观察内容）
 *   - season-show      （/?view=seasons&section=shows：新建展会登记时间地点展位与费用、维护展会信息）
 *   - season-show-lead （/?view=seasons&section=shows：录入展会线索、早于今天跟进日校验拦截、记录跟进、标记流失与核对线索列表）
 *
 * 严格遵循：
 *   - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800），并校验 1280×800 零横向溢出
 *   - 每步 target 来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 *   - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 *   - 强校验 res?.mode === 'local'（初始 GET 与每次 POST 切换身份双校验）
 *   - 视觉质量铁律：每步 actFn 的结果真实呈现在下一帧，不静默重置筛选或滚回顶部遮挡留痕
 *   - 真实正/反向 RBAC 断言（业务员无权季末回顾 403；QC/后勤/财务/管理员全部写操作 403 且新建按钮隐藏）
 *   - checkFloatingOverlap 零重叠、blank 空白帧阻断、pageerror 零报错
 *   - 零本机用户路径、零内部英文权限码、纯虚构业务名称
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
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
  } catch { /* fall back */ }
  return local;
};
const require = createRequire(resolvePackageJson());
const { chromium } = require('playwright');

const RAW_BASE = process.env.MANUAL_CAPTURE_BASE || '';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(RAW_BASE) || RAW_BASE.endsWith(':3001')) {
  throw new Error('必须通过 MANUAL_CAPTURE_BASE 传入本地隔离 http://127.0.0.1:<随机高端口>（严禁 3001）');
}
const BASE = RAW_BASE;
const LESSON_DIR = 'season-ops';
const VIEWPORT = { width: 1440, height: 900 };

// 纯虚构季节 / 趋势 / 展会 / 线索业务对象
const SEASON_CODE = 'SS28';
const SEASON_NAME = '2028 春夏';
const SEASON_START = '2028-02-01';
const SEASON_END = '2028-08-31';
const SEASON_NOTE = '主推轻量亚麻混纺通勤系列与环保再生梭织。';
const M1_LABEL = '趋势定调';
const M1_DATE = '2028-02-15';
const M2_LABEL = '面料开发截止';
const M2_DATE = '2028-04-20';
const M3_LABEL = '订货会';
const M3_BAD_DATE = '2028-09-15';
const M3_DATE = '2028-05-18';
const REVIEW_SEASON_CODE = 'AW26';

const TREND_NAME = '亚麻天丝轻爽斜纹';
const TREND_SOURCE = 'Première Vision 2028 春夏趋势简报';
const TREND_NOTE = '春夏通勤装偏好垂感好、易打理的亚麻天丝混纺。';
const TREND_NOTE_UPDATED = '春夏通勤装偏好垂感好、易打理的亚麻天丝混纺；克重 180–210 g/m² 询盘明显增多。';

const SHOW_NAME = 'Première Vision Paris 2028';
const SHOW_LOCATION = '巴黎北郊维勒班展览中心';
const SHOW_START = '2028-02-08';
const SHOW_END = '2028-02-10';
const SHOW_BOOTH = 'Hall 5 · K12';
const SHOW_ATTENDEES = '顾言、沈禾';
const SHOW_COST = '36800.00';
const SHOW_CURRENCY = 'CNY';
const SHOW_NOTE = '春夏系列主推亚麻混纺与再生功能梭织。';

const LEAD1_NAME = 'Elena Novak';
const LEAD1_COMPANY = 'Nordic Atelier AB';
const LEAD1_EMAIL = 'elena.novak@nordic-atelier.example';
const LEAD1_PHONE = '+46 8 5012 3300';
const LEAD1_DEMAND = '亚麻混纺通勤面料 3,000 米，SS28 试单';
const LEAD1_VALUE = '18500.00';
const LEAD1_INIT_NOTE = '展位现场确认手感与色卡方向，待节后寄送米样。';
const LEAD1_BAD_FOLLOWUP = '2020-01-01';
const LEAD1_FOLLOWUP_NOTE = '已发出电子色卡与阶梯报价，客户约定下周评审。';

const LEAD2_NAME = 'Marco Conti';
const LEAD2_COMPANY = 'Atelier Conti S.r.l.';
const LEAD2_EMAIL = 'marco@atelier-conti.example';
const LEAD2_DEMAND = '轻薄全棉府绸 1,200 米，春季衬衣线';
const LEAD2_VALUE = '6400.00';
const LEAD2_LOST_REASON = '客户本季转向现货采购，暂缓定制开发。';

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

function businessDateShanghai(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(Date.now() + offsetDays * 86400000));
  const get = k => parts.find(p => p.type === k).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 });
  await page.locator('.bds-auth-entrance, .bds-auth-entrance-anchor').first().waitFor({ state: 'hidden', timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(350);
  for (let i = 0; i < 40; i++) {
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
  await page.waitForTimeout(260);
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
    let ws = list.workspaces?.[0];
    if (!ws) {
      const def = await (await fetch('/api/mist/workspaces/default')).json();
      ws = def.workspace || def;
      return ws;
    }
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return detail.workspace || detail;
  });
}

async function postCommandRaw(page, wsId, expectedRevision, command, extra = {}) {
  const reqId = randomUUID();
  return page.evaluate(
    async ({ wsId, expectedRevision, command, reqId, extra }) => {
      const r = await fetch(`/api/mist/workspaces/${encodeURIComponent(wsId)}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: reqId, expectedRevision, command, ...extra }),
      });
      const text = await r.text();
      let body = null;
      try { body = JSON.parse(text); } catch { body = { raw: text }; }
      return { status: r.status, body };
    },
    { wsId, expectedRevision, command, reqId, extra },
  );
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
    await page.waitForTimeout(320);
  }
}

async function navItem(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(260);
  }
  const loc = page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true }).first();
  await expandNavGroupFor(page, loc);
  return loc;
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.mkdirSync(out, { recursive: true });
  for (const name of fs.readdirSync(out)) {
    if (name.endsWith('.webp') || name === 'capture.json') fs.unlinkSync(path.join(out, name));
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));

  const frames = [];
  const assertions = {};
  const saveShot = async file => {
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
      const sample = ctx.getImageData(200, 200, 400, 400).data;
      let minL = 255, maxL = 0;
      for (let i = 0; i < sample.length; i += 400) {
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
    if (blank) throw new Error(`截图疑似纯色空白帧（阻断）：${file} (minL=${minL}, maxL=${maxL})`);
    const buf = Buffer.from(webp, 'base64');
    if (buf.length < 8192) throw new Error(`截图异常过小（阻断）：${file} (${buf.length} bytes)`);
    fs.writeFileSync(path.join(out, file), buf);
    return buf.length;
  };
  const step = async (locator, actFn, { value, skipScroll = false, allowDisabled = false } = {}) => {
    const idx = frames.length + 1;
    const file = `${String(idx).padStart(2, '0')}.webp`;
    if (allowDisabled) {
      await locator.waitFor({ state: 'visible', timeout: 20000 });
      if (!skipScroll) {
        await locator.evaluate(el => {
          const r = el.getBoundingClientRect();
          if (r.top < 16 || r.bottom > innerHeight - 80) el.scrollIntoView({ block: 'center', inline: 'nearest' });
        });
      }
      await page.waitForTimeout(200);
    } else {
      await waitForHitTarget(locator, skipScroll);
    }
    await waitToastGone(page);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const rawBox = await locator.boundingBox();
    const target = clampTarget(rawBox, file);
    await checkFloatingOverlap(page, target, file);
    await saveShot(file);
    frames.push({ image: file, target, ...(value !== undefined ? { value } : {}) });
    console.log(`[${file}] target=${JSON.stringify(target)}${value !== undefined ? ` val=${value}` : ''}`);
    if (actFn) {
      await actFn(locator);
      await page.waitForTimeout(320);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    }
  };

  try {
    const FOLLOWUP_DATE = businessDateShanghai(7);

    // 1. 业务员顾言登录首页，点击「季节性与趋势」
    await switchLocalProfile(page, 'demo-sales', '/');
    const navSeasons = await navItem(page, '客户与市场', '季节性与趋势');
    await step(navSeasons, async loc => {
      await loc.click();
      await page.waitForSelector('h1:has-text("季节性与趋势")', { timeout: 15000 });
      await waitAppReady(page);
    });

    // 确认种子中有已结束 AW26 与使用中面料档案
    const ws0 = await readWorkspaceDetail(page);
    const aw26Seed = ws0.state.market.seasons.find(s => s.code === REVIEW_SEASON_CODE);
    const fabricSeed = ws0.state.market.products.find(p => p.category === 'fabric' && p.status === 'active' && ws0.state.market.quotations.some(q => q.lines.some(l => l.productId === p.id)))
      || ws0.state.market.products.find(p => p.category === 'fabric' && p.status === 'active');
    if (!aw26Seed || !fabricSeed) {
      throw new Error(`种子数据缺少 ${REVIEW_SEASON_CODE} 或使用中的面料档案`);
    }
    assertions.seedCheck = { reviewSeason: aw26Seed.code, fabricSku: fabricSeed.sku, fabricName: fabricSeed.name };

    // 2. 点击右上角「新建季节」
    const createSeasonBtn = page.getByRole('button', { name: '新建季节', exact: true }).first();
    await step(createSeasonBtn, async loc => {
      await loc.click();
      await page.getByRole('dialog', { name: '新建季节' }).waitFor({ state: 'visible', timeout: 10000 });
    });

    const seasonDlg = page.getByRole('dialog', { name: '新建季节' });

    // 3. 填写 SS28 季节基础资料（编码、名称、起止日期、状态、备注）
    const codeInput = seasonDlg.getByLabel('季节编码', { exact: false }).first();
    await step(
      codeInput,
      async () => {
        await codeInput.fill(SEASON_CODE);
        await seasonDlg.getByLabel('季节名称', { exact: false }).fill(SEASON_NAME);
        await seasonDlg.getByLabel('开始日期', { exact: false }).fill(SEASON_START);
        await seasonDlg.getByLabel('结束日期', { exact: false }).fill(SEASON_END);
        await seasonDlg.getByLabel('状态', { exact: false }).selectOption('Planning');
        await seasonDlg.getByLabel('备注', { exact: false }).fill(SEASON_NOTE);
      },
      { value: SEASON_CODE },
    );

    // 4. 录入里程碑 1（趋势定调）与里程碑 2（面料开发截止）并保存
    const m1Input = seasonDlg.getByLabel('里程碑 1', { exact: true }).first();
    await step(
      m1Input,
      async () => {
        await m1Input.fill(M1_LABEL);
        await seasonDlg.getByLabel('日期 1', { exact: true }).fill(M1_DATE);
        await seasonDlg.getByLabel('里程碑 2', { exact: true }).fill(M2_LABEL);
        await seasonDlg.getByLabel('日期 2', { exact: true }).fill(M2_DATE);
        await seasonDlg.getByRole('button', { name: '保存', exact: true }).click();
        await seasonDlg.waitFor({ state: 'hidden', timeout: 12000 });
        await waitAppReady(page);
      },
      { value: M1_LABEL },
    );

    const ws1 = await readWorkspaceDetail(page);
    const createdSeason = ws1.state.market.seasons.find(s => s.code === SEASON_CODE);
    if (!createdSeason || createdSeason.milestones.length !== 2) {
      throw new Error(`SS28 创建失败或里程碑数不对：${JSON.stringify(createdSeason)}`);
    }
    assertions.seasonCreated = { id: createdSeason.id, code: createdSeason.code, status: createdSeason.status, milestones: createdSeason.milestones.length };

    // 5. 在季节列表中点开「SS28」行
    const ss28Row = page.locator('table tbody tr, [role="row"]').filter({ hasText: SEASON_CODE }).first();
    await step(ss28Row, async loc => {
      await loc.click();
      await page.getByRole('button', { name: '打开季节详情', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    });

    // 6. 点击预览卡片「打开季节详情」进入全屏详情
    const openSeasonDetailBtn = page.getByRole('button', { name: '打开季节详情', exact: true }).first();
    await step(openSeasonDetailBtn, async loc => {
      await loc.click();
      await page.locator(`[data-season-detail="${createdSeason.id}"]`).waitFor({ state: 'visible', timeout: 12000 });
      await waitAppReady(page);
    });

    // 7. 点击「编辑季节」
    const editSeasonBtn = page.getByRole('button', { name: '编辑季节', exact: true }).first();
    await step(editSeasonBtn, async loc => {
      await loc.click();
      await page.getByRole('dialog', { name: `编辑 ${SEASON_CODE}` }).waitFor({ state: 'visible', timeout: 10000 });
    });

    const editSeasonDlg = page.getByRole('dialog', { name: `编辑 ${SEASON_CODE}` });

    // 8. 里程碑 3 故意填入越界日期触发真实校验拦截
    const d3Input = editSeasonDlg.getByLabel('日期 3', { exact: true }).first();
    await editSeasonDlg.getByLabel('里程碑 3', { exact: true }).fill(M3_LABEL);
    await d3Input.fill(M3_BAD_DATE);
    await step(
      d3Input,
      async () => {
        await editSeasonDlg.getByRole('button', { name: '保存', exact: true }).click();
        await editSeasonDlg.getByText('里程碑须在季节日期范围内', { exact: false }).waitFor({ state: 'visible', timeout: 10000 });
      },
      { value: M3_BAD_DATE },
    );
    assertions.milestoneOutOfRangeBlocked = true;

    // 9. 展示红字校验拦截横幅「里程碑须在季节日期范围内」，再修正日期 3 为合法日期并将状态设为「进行中」保存
    await editSeasonDlg.locator('.mist-dialog, [role="dialog"]').first().evaluate(el => { el.scrollTop = 0; }).catch(() => {});
    const saveEditSeasonBtn = editSeasonDlg.getByRole('button', { name: '保存', exact: true }).first();
    await step(
      saveEditSeasonBtn,
      async loc => {
        await d3Input.fill(M3_DATE);
        await editSeasonDlg.getByLabel('状态', { exact: false }).selectOption('Active');
        await loc.click();
        await editSeasonDlg.waitFor({ state: 'hidden', timeout: 12000 });
        await waitAppReady(page);
      },
      { skipScroll: true },
    );

    const ws2 = await readWorkspaceDetail(page);
    const updatedSeason = ws2.state.market.seasons.find(s => s.id === createdSeason.id);
    if (!updatedSeason || updatedSeason.status !== 'Active' || updatedSeason.milestones.length !== 3) {
      throw new Error(`SS28 更新失败：${JSON.stringify(updatedSeason)}`);
    }
    assertions.seasonUpdated = { status: updatedSeason.status, milestones: updatedSeason.milestones.length };

    // 10. 业务员视角核对「生成回顾」受限置灰，同时实测 API 403；完成后切主管直达 AW26 全屏详情
    const salesReviewBtn = page.getByRole('button', { name: '生成回顾', exact: true }).first();
    const isSalesReviewDisabled = await salesReviewBtn.isDisabled();
    if (!isSalesReviewDisabled) throw new Error('RBAC 泄露：业务员不应能点击「生成回顾」');
    assertions.sales_review_403 = assertForbidden(
      await postCommandRaw(page, ws2.id, ws2.revision, { type: 'market.season.review', payload: { id: aw26Seed.id } }),
      '业务员生成季节回顾 403',
    );
    assertions.sales_reviewDisabled = true;
    await step(
      salesReviewBtn,
      async () => {
        await switchLocalProfile(page, 'demo-reviewer', `/?view=seasons&section=seasons&id=${encodeURIComponent(aw26Seed.id)}&detail=full`);
        await page.locator(`[data-season-detail="${aw26Seed.id}"]`).waitFor({ state: 'visible', timeout: 12000 });
        await waitAppReady(page);
      },
      { allowDisabled: true },
    );

    // 11. 部门主管在 AW26 全屏详情点击「更新回顾」（若未生成过则是「生成回顾」）
    const reviewLabel = aw26Seed.review ? '更新回顾' : '生成回顾';
    const mgrReviewBtn = page.getByRole('button', { name: reviewLabel, exact: true }).first();
    await step(mgrReviewBtn, async loc => {
      await loc.click();
      await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 10000 });
    });

    // 12. 确认提交生成/更新 AW26 季末回顾快照
    const reviewDlg = page.getByRole('dialog').first();
    const confirmReviewBtn = reviewDlg.getByRole('button', { name: reviewLabel, exact: true }).first();
    const beforeReviewAt = aw26Seed.review?.at || '';
    await step(confirmReviewBtn, async loc => {
      await loc.click();
      await reviewDlg.waitFor({ state: 'hidden', timeout: 12000 });
      await waitAppReady(page);
    });

    const ws3 = await readWorkspaceDetail(page);
    const reviewedAw26 = ws3.state.market.seasons.find(s => s.id === aw26Seed.id);
    if (!reviewedAw26?.review || reviewedAw26.review.at === beforeReviewAt) {
      throw new Error(`AW26 季末回顾未更新：before=${beforeReviewAt} after=${reviewedAw26?.review?.at}`);
    }
    assertions.seasonReviewed = {
      code: reviewedAw26.code,
      orderCount: reviewedAw26.review.orderCount,
      developmentCount: reviewedAw26.review.developmentCount,
      productCount: reviewedAw26.review.productCount,
      amounts: reviewedAw26.review.amounts,
    };

    // 15. 切回业务员，点击顶部「趋势」标签
    await switchLocalProfile(page, 'demo-sales', '/?view=seasons&section=seasons');
    const trendsTab = page.getByRole('tab', { name: /趋势/ }).first();
    await step(trendsTab, async loc => {
      await loc.click();
      await page.getByRole('button', { name: '记录趋势', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
      await waitAppReady(page);
    });

    // 16. 点击右上角「记录趋势」
    const createTrendBtn = page.getByRole('button', { name: '记录趋势', exact: true }).first();
    await step(createTrendBtn, async loc => {
      await loc.click();
      await page.getByRole('dialog', { name: '记录趋势' }).waitFor({ state: 'visible', timeout: 10000 });
    });

    const trendDlg = page.getByRole('dialog', { name: '记录趋势' });

    // 17. 填写趋势名称、类别、季节、来源依据与观察内容
    const trendNameInput = trendDlg.getByLabel('趋势名称', { exact: false }).first();
    await step(
      trendNameInput,
      async () => {
        await trendNameInput.fill(TREND_NAME);
        await trendDlg.getByLabel('类别', { exact: false }).selectOption('fabric');
        await trendDlg.getByLabel('季节', { exact: false }).selectOption(createdSeason.id);
        await trendDlg.getByLabel('来源依据', { exact: false }).fill(TREND_SOURCE);
        await trendDlg.getByLabel('观察内容', { exact: false }).fill(TREND_NOTE);
      },
      { value: TREND_NAME },
    );

    // 18. 勾选关联面料档案并保存
    const fabricCheckLabel = trendDlg.locator('label').filter({ hasText: fabricSeed.sku }).first();
    const fabricCheckbox = fabricCheckLabel.locator('input[type="checkbox"]').first();
    await step(fabricCheckLabel, async () => {
      await fabricCheckbox.check();
      await trendDlg.getByRole('button', { name: '保存', exact: true }).click();
      await trendDlg.waitFor({ state: 'hidden', timeout: 12000 });
      await waitAppReady(page);
    });

    const ws4 = await readWorkspaceDetail(page);
    const createdTrend = ws4.state.market.trends.find(t => t.name === TREND_NAME);
    if (!createdTrend || createdTrend.seasonId !== createdSeason.id || !createdTrend.productIds.includes(fabricSeed.id)) {
      throw new Error(`趋势创建失败或未关联面料：${JSON.stringify(createdTrend)}`);
    }
    assertions.trendCreated = { id: createdTrend.id, seasonId: createdTrend.seasonId, productIds: createdTrend.productIds };

    // 17. 点开新建趋势行
    const trendRow = page.locator('table tbody tr, [role="row"]').filter({ hasText: TREND_NAME }).first();
    await step(trendRow, async loc => {
      await loc.click();
      await page.getByRole('button', { name: '打开趋势详情', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    });

    // 20. 打开趋势全屏详情（核对关联面料档案与自动推导关联客户）
    const openTrendDetailBtn = page.getByRole('button', { name: '打开趋势详情', exact: true }).first();
    await step(openTrendDetailBtn, async loc => {
      await loc.click();
      await page.locator(`[data-trend-detail="${createdTrend.id}"]`).waitFor({ state: 'visible', timeout: 12000 });
      await waitAppReady(page);
    });

    // 21. 点击「编辑趋势」并补充观察内容
    const editTrendBtn = page.getByRole('button', { name: '编辑趋势', exact: true }).first();
    await step(editTrendBtn, async loc => {
      await loc.click();
      await page.getByRole('dialog', { name: `编辑趋势 ${TREND_NAME}` }).waitFor({ state: 'visible', timeout: 10000 });
    });

    const editTrendDlg = page.getByRole('dialog', { name: `编辑趋势 ${TREND_NAME}` });
    const trendNoteInput = editTrendDlg.getByLabel('观察内容', { exact: false }).first();
    await step(
      trendNoteInput,
      async () => {
        await trendNoteInput.fill(TREND_NOTE_UPDATED);
        await editTrendDlg.getByRole('button', { name: '保存', exact: true }).click();
        await editTrendDlg.waitFor({ state: 'hidden', timeout: 12000 });
        await waitAppReady(page);
      },
      { value: TREND_NOTE_UPDATED },
    );

    const ws5 = await readWorkspaceDetail(page);
    const updatedTrend = ws5.state.market.trends.find(t => t.id === createdTrend.id);
    if (updatedTrend?.note !== TREND_NOTE_UPDATED) {
      throw new Error(`趋势观察内容未更新：${JSON.stringify(updatedTrend)}`);
    }
    assertions.trendUpdated = { id: updatedTrend.id };

    // 返回列表并切换到「展会与线索」标签
    await page.getByRole('button', { name: '季节性与趋势', exact: true }).first().click().catch(() => page.goto(`${BASE}/?view=seasons&section=trends`));
    await waitAppReady(page);
    const showsTab = page.getByRole('tab', { name: /展会与线索/ }).first();
    await step(showsTab, async loc => {
      await loc.click();
      await page.getByRole('button', { name: '新建展会', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
      await waitAppReady(page);
    });

    // 23. 点击右上角「新建展会」
    const createShowBtn = page.getByRole('button', { name: '新建展会', exact: true }).first();
    await step(createShowBtn, async loc => {
      await loc.click();
      await page.getByRole('dialog', { name: '新建展会' }).waitFor({ state: 'visible', timeout: 10000 });
    });

    const showDlg = page.getByRole('dialog', { name: '新建展会' });

    // 24. 填写展会信息与费用后保存
    const showNameInput = showDlg.getByLabel('展会名称', { exact: false }).first();
    await step(
      showNameInput,
      async () => {
        await showNameInput.fill(SHOW_NAME);
        await showDlg.getByLabel('地点', { exact: false }).fill(SHOW_LOCATION);
        await showDlg.getByLabel('季节', { exact: false }).selectOption(createdSeason.id);
        await showDlg.getByLabel('开始日期', { exact: false }).fill(SHOW_START);
        await showDlg.getByLabel('结束日期', { exact: false }).fill(SHOW_END);
        await showDlg.getByLabel('展位', { exact: false }).fill(SHOW_BOOTH);
        await showDlg.getByLabel('参与人', { exact: false }).fill(SHOW_ATTENDEES);
        await showDlg.getByLabel('费用', { exact: false }).fill(SHOW_COST);
        await showDlg.getByLabel('币种', { exact: true }).selectOption(SHOW_CURRENCY);
        await showDlg.getByLabel('状态', { exact: false }).selectOption('Ongoing');
        await showDlg.getByLabel('备注', { exact: false }).fill(SHOW_NOTE);
        await showDlg.getByRole('button', { name: '保存', exact: true }).click();
        await showDlg.waitFor({ state: 'hidden', timeout: 12000 });
        await waitAppReady(page);
      },
      { value: SHOW_NAME },
    );

    const ws6 = await readWorkspaceDetail(page);
    const createdShow = ws6.state.market.shows.find(x => x.name === SHOW_NAME);
    if (!createdShow || createdShow.seasonId !== createdSeason.id || createdShow.cost !== SHOW_COST) {
      throw new Error(`展会创建失败：${JSON.stringify(createdShow)}`);
    }
    assertions.showCreated = { id: createdShow.id, seasonId: createdShow.seasonId, cost: createdShow.cost, currency: createdShow.currency };

    // 24. 点开新建展会行并进入全屏详情
    const showRow = page.locator('table tbody tr, [role="row"]').filter({ hasText: SHOW_NAME }).first();
    await step(showRow, async loc => {
      await loc.click();
      await page.getByRole('button', { name: '打开展会与线索', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    });

    const openShowDetailBtn = page.getByRole('button', { name: '打开展会与线索', exact: true }).first();
    await step(openShowDetailBtn, async loc => {
      await loc.click();
      await page.locator(`[data-show-detail="${createdShow.id}"]`).waitFor({ state: 'visible', timeout: 12000 });
      await waitAppReady(page);
    });

    // 27. 点击「录入线索」登记 Elena Novak
    const addLeadBtn = page.getByRole('button', { name: '录入线索', exact: true }).first();
    await step(addLeadBtn, async loc => {
      await loc.click();
      await page.getByRole('dialog', { name: `录入 ${SHOW_NAME} 线索` }).waitFor({ state: 'visible', timeout: 10000 });
    });

    const leadDlg1 = page.getByRole('dialog', { name: `录入 ${SHOW_NAME} 线索` });
    const leadNameInput = leadDlg1.getByLabel('联系人', { exact: false }).first();
    await step(
      leadNameInput,
      async () => {
        await leadNameInput.fill(LEAD1_NAME);
        await leadDlg1.getByLabel('公司', { exact: false }).fill(LEAD1_COMPANY);
        await leadDlg1.getByLabel('邮箱', { exact: false }).fill(LEAD1_EMAIL);
        await leadDlg1.getByLabel('电话', { exact: false }).fill(LEAD1_PHONE);
        await leadDlg1.getByLabel('采购需求', { exact: false }).fill(LEAD1_DEMAND);
        await leadDlg1.getByLabel('下次跟进日期', { exact: false }).fill(FOLLOWUP_DATE);
        await leadDlg1.getByLabel('预计金额', { exact: false }).fill(LEAD1_VALUE);
        await leadDlg1.getByLabel('币种', { exact: true }).selectOption('EUR');
        await leadDlg1.getByLabel('跟进说明', { exact: false }).fill(LEAD1_INIT_NOTE);
        await leadDlg1.getByRole('button', { name: '保存', exact: true }).click();
        await leadDlg1.waitFor({ state: 'hidden', timeout: 12000 });
        await waitAppReady(page);
      },
      { value: LEAD1_NAME },
    );

    const ws7 = await readWorkspaceDetail(page);
    const lead1 = ws7.state.market.leads.find(l => l.name === LEAD1_NAME && l.parentId === createdShow.id);
    if (!lead1 || lead1.status !== 'New') throw new Error(`线索 1 创建失败：${JSON.stringify(lead1)}`);
    assertions.lead1Created = { id: lead1.id, status: lead1.status };

    // 29. 在 Elena Novak 下点击「记录跟进」
    const lead1Card = page.locator('[data-show-leads] [role="listitem"]').filter({ hasText: LEAD1_NAME }).first();
    const followBtn = lead1Card.getByRole('button', { name: '记录跟进', exact: true }).first();
    await step(followBtn, async loc => {
      await loc.click();
      await page.getByRole('dialog', { name: `记录 ${LEAD1_NAME} 跟进` }).waitFor({ state: 'visible', timeout: 10000 });
    });

    // 30. 下次跟进日故意填入过去日期触发校验拦截
    const followDlg = page.getByRole('dialog', { name: `记录 ${LEAD1_NAME} 跟进` });
    const nextFollowInput = followDlg.getByLabel('下次跟进', { exact: false }).first();
    await followDlg.getByLabel('跟进内容', { exact: false }).fill(LEAD1_FOLLOWUP_NOTE);
    await nextFollowInput.fill(LEAD1_BAD_FOLLOWUP);
    await step(
      nextFollowInput,
      async () => {
        await followDlg.getByRole('button', { name: '保存', exact: true }).click();
        await followDlg.getByText('下次跟进日不能早于今天', { exact: false }).waitFor({ state: 'visible', timeout: 10000 });
      },
      { value: LEAD1_BAD_FOLLOWUP },
    );
    assertions.pastFollowUpBlocked = true;

    // 30. 展示红字校验拦截横幅「下次跟进日不能早于今天」，再修正为未来日期并保存 -> 状态转为「跟进中」
    const saveFollowBtn = followDlg.getByRole('button', { name: '保存', exact: true }).first();
    await step(
      saveFollowBtn,
      async loc => {
        await nextFollowInput.fill(FOLLOWUP_DATE);
        await loc.click();
        await followDlg.waitFor({ state: 'hidden', timeout: 12000 });
        await waitAppReady(page);
      },
      { skipScroll: true },
    );

    // 先录入第二条线索 Marco Conti（通过 UI 操作完成，保持界面自然）
    await page.getByRole('button', { name: '录入线索', exact: true }).first().click();
    const leadDlg2 = page.getByRole('dialog', { name: `录入 ${SHOW_NAME} 线索` });
    await leadDlg2.waitFor({ state: 'visible', timeout: 10000 });
    await leadDlg2.getByLabel('联系人', { exact: false }).fill(LEAD2_NAME);
    await leadDlg2.getByLabel('公司', { exact: false }).fill(LEAD2_COMPANY);
    await leadDlg2.getByLabel('邮箱', { exact: false }).fill(LEAD2_EMAIL);
    await leadDlg2.getByLabel('采购需求', { exact: false }).fill(LEAD2_DEMAND);
    await leadDlg2.getByLabel('预计金额', { exact: false }).fill(LEAD2_VALUE);
    await leadDlg2.getByLabel('币种', { exact: true }).selectOption('EUR');
    await leadDlg2.getByRole('button', { name: '保存', exact: true }).click();
    await leadDlg2.waitFor({ state: 'hidden', timeout: 12000 });
    await waitAppReady(page);

    const ws8 = await readWorkspaceDetail(page);
    const lead1After = ws8.state.market.leads.find(l => l.id === lead1.id);
    const lead2 = ws8.state.market.leads.find(l => l.name === LEAD2_NAME && l.parentId === createdShow.id);
    if (lead1After?.status !== 'Following' || !lead2) {
      throw new Error(`线索跟进/录入校验失败：lead1=${lead1After?.status} lead2=${!!lead2}`);
    }
    assertions.lead1Following = { status: lead1After.status, followUps: lead1After.followUps?.length || 0 };
    assertions.lead2Created = { id: lead2.id, status: lead2.status };

    // 32. 在 Marco Conti 名下点击「已流失」并提交原因
    const lead2Card = page.locator('[data-show-leads] [role="listitem"]').filter({ hasText: LEAD2_NAME }).first();
    const lostBtn = lead2Card.getByRole('button', { name: '已流失', exact: true }).first();
    await step(lostBtn, async loc => {
      await loc.click();
      await page.getByRole('dialog', { name: `标记 ${LEAD2_NAME} 已流失` }).waitFor({ state: 'visible', timeout: 10000 });
    });

    const lostDlg = page.getByRole('dialog', { name: `标记 ${LEAD2_NAME} 已流失` });
    const lostReasonInput = lostDlg.getByLabel('流失原因', { exact: false }).first();
    await step(
      lostReasonInput,
      async () => {
        await lostReasonInput.fill(LEAD2_LOST_REASON);
        await lostDlg.getByRole('button', { name: '保存', exact: true }).click();
        await lostDlg.waitFor({ state: 'hidden', timeout: 12000 });
        await waitAppReady(page);
      },
      { value: LEAD2_LOST_REASON },
    );

    const ws9 = await readWorkspaceDetail(page);
    const lead2After = ws9.state.market.leads.find(l => l.id === lead2.id);
    if (lead2After?.status !== 'Lost') {
      throw new Error(`线索流失状态未保存：${JSON.stringify(lead2After)}`);
    }
    assertions.lead2Lost = { status: lead2After.status, followUps: lead2After.followUps?.length || 0 };

    // 最终成果图 result.webp：滚到展会详情顶部，清晰呈现展会信息、两条线索状态对比与历史记录
    await page.evaluate(() => {
      document.querySelector('main')?.scrollTo?.(0, 0);
      window.scrollTo(0, 0);
    });
    await waitToastGone(page);
    await page.waitForTimeout(300);
    await saveShot('result.webp');

    // 1280×800 横向溢出校验
    await page.setViewportSize({ width: 1280, height: 800 });
    const overflow1280 = {};
    for (const [key, url] of [
      ['seasons_list', `${BASE}/?view=seasons&section=seasons`],
      ['seasons_detail', `${BASE}/?view=seasons&section=seasons&id=${encodeURIComponent(createdSeason.id)}&detail=full`],
      ['trends_detail', `${BASE}/?view=seasons&section=trends&id=${encodeURIComponent(createdTrend.id)}&detail=full`],
      ['shows_detail', `${BASE}/?view=seasons&section=shows&id=${encodeURIComponent(createdShow.id)}&detail=full`],
    ]) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      overflow1280[key] = ov;
      if (ov > 2) throw new Error(`1280×800 ${key} 存在横向溢出：${ov}px`);
    }
    assertions.overflow1280 = overflow1280;
    await page.setViewportSize(VIEWPORT);

    // 其余 4 个角色反向 RBAC 403  assertions（QC / 后勤 / 财务 / 管理员；业务员已在上面验过 review 403）
    const seasonSaveProbe = { type: 'market.season.save', payload: { input: { code: 'SS29', name: '越权季节', startDate: '2029-02-01', endDate: '2029-08-31', status: 'Planning', milestones: [], note: '', fileIds: [] } } };
    const seasonReviewProbe = { type: 'market.season.review', payload: { id: aw26Seed.id } };
    const trendSaveProbe = { type: 'market.trend.save', payload: { input: { name: '越权趋势', type: 'fabric', seasonId: createdSeason.id, source: '越权', productIds: [], note: '', fileIds: [] } } };
    const showSaveProbe = { type: 'market.show.save', payload: { input: { name: '越权展会', location: '上海', seasonId: createdSeason.id, startDate: '2028-04-01', endDate: '2028-04-03', booth: '', attendees: '', cost: '0', currency: 'CNY', status: 'Planned', note: '', fileIds: [] } } };
    const showLeadSaveProbe = { type: 'market.showLead.save', payload: { input: { name: '越权人', company: '越权公司', email: '', phone: '', demand: '测试', customerId: '', followUpDate: '', estimatedValue: '0', actualValue: '0', currency: 'CNY', note: '', source: 'show', parentId: createdShow.id, fileIds: [] } } };
    const showLeadTransProbe = { type: 'market.showLead.transition', payload: { id: lead1.id, status: 'Lost', note: '越权变更' } };

    for (const [profileId, roleLabel] of [
      ['demo-qc', 'QC'],
      ['demo-warehouse', '后勤单证'],
      ['demo-finance', '财务'],
      ['demo-admin', '管理员'],
    ]) {
      await switchLocalProfile(page, profileId, '/?view=seasons&section=seasons');
      const wsR = await readWorkspaceDetail(page);
      assertions[`${profileId}_seasonSave403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, seasonSaveProbe), `${roleLabel} 新建季节 403`);
      assertions[`${profileId}_seasonReview403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, seasonReviewProbe), `${roleLabel} 季节回顾 403`);
      assertions[`${profileId}_trendSave403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, trendSaveProbe), `${roleLabel} 记录趋势 403`);
      assertions[`${profileId}_showSave403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, showSaveProbe), `${roleLabel} 新建展会 403`);
      assertions[`${profileId}_showLeadSave403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, showLeadSaveProbe), `${roleLabel} 录入线索 403`);
      assertions[`${profileId}_showLeadTransition403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, showLeadTransProbe), `${roleLabel} 变更线索状态 403`);
      const hasCreate = await page.getByRole('button', { name: '新建季节', exact: true }).isVisible().catch(() => false);
      if (hasCreate) throw new Error(`RBAC 泄露：${roleLabel} 不应看到「新建季节」按钮`);
      assertions[`${profileId}_createHidden`] = true;
    }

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
            seasonCode: SEASON_CODE,
            reviewSeasonCode: REVIEW_SEASON_CODE,
            trendName: TREND_NAME,
            showName: SHOW_NAME,
            lead1Name: LEAD1_NAME,
            lead2Name: LEAD2_NAME,
            assertions,
          },
        },
        null,
        2,
      ) + '\n',
    );
    console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
