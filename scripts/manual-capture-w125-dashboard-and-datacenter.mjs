#!/usr/bin/env node
/**
 * Wave 125 实景互动动画课独立采集脚本（MEGA 第 100 课 · 五合一里程碑）：
 * dashboard-and-datacenter — 【主管/管理员】经营看板全景、团队督办周报与数据中心巡检
 *
 * 覆盖 wiki/matrix/coverage.json 中的 5 个未覆盖任务：
 *   1. dashboard-overview    （业务全景总览：8 指标卡、订单履行、应收账龄与报表跳转）
 *   2. dashboard-team        （团队执行与小组对比：风险汇总、沈禾/顾言抽屉对比与 SO-G-2026-018 督办）
 *   3. dashboard-weekly      （团队周报生成/存档/导出：未结束周拦截 422、上周存档 409 防重、复制文字与 CSV 导出）
 *   4. data-center-overview  （数据中心总览与完整性指标：十类业务记录、来源跳转与最近北京时间记录）
 *   5. data-center-issues    （关联完整性异常排查与清单导出：隔离库注入 2 条孤立异常 → 刷新检出 → 导出 CSV 校验 → 还原）
 *
 * 严格遵循：
 *   - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800），并同步校验 1280×800 零横向溢出
 *   - 每步 target 来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 *   - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 *   - 强校验 res?.mode === 'local'（初始 GET 与每次 POST 切换身份双校验）
 *   - 真实正/反向 RBAC 权限断言（sales / finance / qc / logistics 无团队页签且 POST team.nudge / team.weekly.archive 严格 403）
 *   - 视觉连续性：每步 actFn 的结果真实呈现在下一帧截图上，严禁提前滚顶/关窗遮挡状态
 *   - 浮标重叠阻断、空白帧阻断、pageerror 阻断
 *   - 零硬编码用户目录路径；仅使用模拟种子数据，零真实客户/工厂/员工名与内部权限码
 */
import fs from 'node:fs';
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
const LESSON_DIR = 'dashboard-and-datacenter';
const VIEWPORT = { width: 1440, height: 900 };
const LOCAL_STORE_PATH = path.join(ROOT, 'server/private/mist-local/store.json');

const TARGET_ORDER_CODE = 'SO-G-2026-018';
const NUDGE_TITLE = '核对 SO-G-2026-018 剩余尾货出货安排并回复客户';
const NUDGE_NOTE = '交期已逾期，请核实工厂最新排期并在订单内留痕反馈。';
const ORPHAN_LINE_ID = 'manual-orphan-line-01';
const ORPHAN_STYLE = 'ORPHAN-STYLE-01';
const ORPHAN_INV_ID = 'manual-orphan-inv-01';
const ORPHAN_INV_CODE = 'INV-ORPHAN-01';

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

function addDays(day, n) {
  return new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}

function weekStartOf(day) {
  const d = new Date(Date.parse(day + 'T00:00:00Z'));
  const offset = (d.getUTCDay() + 6) % 7;
  return addDays(day, -offset);
}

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
  await page.waitForTimeout(320);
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
  await page.waitForTimeout(260);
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

function injectOrphanIssues(wsId) {
  if (!fs.existsSync(LOCAL_STORE_PATH)) {
    throw new Error('找不到本地隔离 store.json，拒绝注入模拟关联异常');
  }
  const raw = fs.readFileSync(LOCAL_STORE_PATH, 'utf8');
  const store = JSON.parse(raw);
  const ws = store.workspaces[wsId];
  if (!ws?.state) throw new Error(`本地 store.json 缺少 workspace ${wsId}`);
  const backup = raw;
  const orderLines = Array.isArray(ws.state.orderLines) ? ws.state.orderLines : (ws.state.orderLines = []);
  const invoices = Array.isArray(ws.state.invoices) ? ws.state.invoices : (ws.state.invoices = []);
  if (!orderLines.some(l => l.id === ORPHAN_LINE_ID)) {
    orderLines.push({
      id: ORPHAN_LINE_ID,
      orderId: 'missing-order-ref-999',
      style: ORPHAN_STYLE,
      name: '模拟孤立款号',
      qty: 100,
      unit: '件',
      price: 12.5,
      amount: 1250,
    });
  }
  if (!invoices.some(i => i.id === ORPHAN_INV_ID)) {
    invoices.push({
      id: ORPHAN_INV_ID,
      code: ORPHAN_INV_CODE,
      orderId: 'missing-order-inv-999',
      customer: '演示异常核验客户',
      currency: 'USD',
      amount: 880,
      open: 880,
      status: 'issued',
      due: '2026-12-30',
      createdAt: new Date().toISOString(),
    });
  }
  ws.revision = (ws.revision || 0) + 1;
  ws.updatedAt = new Date().toISOString();
  fs.writeFileSync(LOCAL_STORE_PATH, JSON.stringify(store));
  return backup;
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const today = shanghaiToday();
  const currentWeek = weekStartOf(today);
  const lastWeek = addDays(currentWeek, -7);
  const frames = [];
  const errors = [];
  const assertions = {
    today,
    currentWeek,
    lastWeek,
    rbac: {},
    guards: {},
    exports: {},
    overflow1280: {},
    dataIssues: {},
  };

  let storeBackup = null;

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    acceptDownloads: true,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));

  let stepIdx = 0;
  const step = (label, locatorFn, actFn, options) => runStep(page, out, frames, ++stepIdx, label, locatorFn, actFn, options);

  try {
    // ================= PART 1: dashboard-overview (周敏 demo-reviewer) =================
    await switchLocalProfile(page, 'demo-reviewer', '/');

    await step(
      '左侧点击「业务全景」',
      p => navItem(p, '我的事务', '业务全景'),
      el => el.click(),
    );

    const dashSnapshot = await page.evaluate(() => ({
      stats: [...document.querySelectorAll('.mist-stat')].map(x => x.textContent?.trim().replace(/\s+/g, ' ')),
      tabs: [...document.querySelectorAll('[role="tab"]')].map(x => x.textContent?.trim()),
    }));
    assertions.dashboardOverview = dashSnapshot;
    if (!dashSnapshot.tabs.includes('团队')) throw new Error('主管周敏应看到「团队」页签');
    console.log('DASH STATS:', dashSnapshot.stats.join(' | '));

    await step(
      '核对「履行中订单」指标卡',
      p => p.locator('[data-ai-guide="dashboard.orders"]').first(),
      async () => {},
    );

    await step(
      '点击「逾期未完成订单」跳转报表进度',
      p => p.locator('[data-ai-guide="dashboard.overdue-orders"]').first(),
      el => el.click(),
    );

    // 确认已跳到报表中心 · 订单进度与逾期
    const reportOrdersText = await page.locator('main').textContent();
    if (!/订单进度|逾期/.test(reportOrdersText || '')) {
      throw new Error('点击逾期未完成订单未跳到报表订单进度页');
    }

    await step(
      '返回「业务全景」总览页',
      p => navItem(p, '我的事务', '业务全景'),
      el => el.click(),
    );

    await step(
      '核对「待处理风险」指标卡',
      p => p.locator('[data-ai-guide="dashboard.risks"]').first(),
      async () => {},
    );

    await step(
      '核对「订单履行」中 SO-G-2026-018 进度',
      p => p.locator('main [role="row"], main tr').filter({ hasText: TARGET_ORDER_CODE }).first(),
      async () => {},
    );

    await step(
      '点击「应收账龄」查看明细跳转报表',
      p => p.locator('[data-ai-guide="dashboard.aging-detail"]').first(),
      el => el.click(),
    );

    await step(
      '再次返回「业务全景」准备切换团队视角',
      p => navItem(p, '我的事务', '业务全景'),
      el => el.click(),
    );

    // ================= PART 2: dashboard-team (周敏 demo-reviewer) =================
    await step(
      '点击顶部「团队」页签',
      p => p.getByRole('tab', { name: '团队', exact: true }).first(),
      el => el.click(),
    );

    await step(
      '核对顶部「需介入 / 需关注」团队风险汇总卡',
      p => p.locator('.mist-stat').filter({ hasText: '需介入' }).first(),
      async () => {},
    );

    await step(
      '对比小组成员负载：点击「沈禾」打开抽屉',
      p => p.locator('[role="row"]').filter({ hasText: '沈禾' }).first(),
      el => el.click(),
    );

    await step(
      '核对「沈禾」抽屉风险横幅',
      p => p.locator('[data-team-member="demo-buyer"] .mist-banner').first(),
      async () => {},
    );

    await step(
      '关闭「沈禾」抽屉回到团队列表',
      p => p.locator('.mist-drawer-head button, [aria-label="关闭"]').first(),
      el => el.click(),
    );

    await page.locator('[data-team-member="demo-buyer"]').waitFor({ state: 'hidden', timeout: 8000 });

    await step(
      '点击「顾言」打开成员明细抽屉',
      p => p.locator('[role="row"]').filter({ hasText: '顾言' }).first(),
      el => el.click(),
    );

    await step(
      `对 ${TARGET_ORDER_CODE} 点击行内「督办」`,
      p => p.locator('[data-team-member="demo-sales"] [role="row"]').filter({ hasText: TARGET_ORDER_CODE }).first().getByRole('button', { name: /督办/ }).first(),
      el => el.click(),
    );

    await step(
      '填写督办事项',
      p => p.getByLabel(/督办事项/).first(),
      async el => {
        await el.fill(NUDGE_TITLE);
      },
      { value: NUDGE_TITLE },
    );

    await step(
      '补充核查说明',
      p => p.getByLabel(/说明/).first(),
      async el => {
        await el.fill(NUDGE_NOTE);
      },
      { value: NUDGE_NOTE },
    );

    await step(
      '点击「发出督办」提交',
      p => p.getByRole('button', { name: '发出督办', exact: true }).first(),
      el => el.click(),
    );

    // 后端校验：重复督办同一订单必须返回 409/400+ 拦截
    const wsAfterNudge = await readWorkspaceDetail(page);
    const so18 = (wsAfterNudge.state?.orders || []).find(o => o.code === TARGET_ORDER_CODE);
    if (!so18) throw new Error(`未找到订单 ${TARGET_ORDER_CODE}`);
    const dupNudgeRes = await postCommandRaw(page, wsAfterNudge.id, wsAfterNudge.revision, {
      type: 'team.nudge',
      payload: {
        assigneeId: 'demo-sales',
        title: '重复督办拦截验证',
        due: addDays(today, 2),
        note: '',
        target: { view: 'orders/detail', id: so18.id },
      },
    });
    if (dupNudgeRes.status < 400) throw new Error(`重复督办未被拦截：${dupNudgeRes.status}`);
    assertions.guards.duplicateNudge = { status: dupNudgeRes.status, message: dupNudgeRes.body?.error?.message || '' };
    console.log('GUARD dupNudge:', assertions.guards.duplicateNudge);

    await step(
      `确认 ${TARGET_ORDER_CODE} 变为「督办中」`,
      p => p.locator('[data-team-member="demo-sales"] [role="row"]').filter({ hasText: TARGET_ORDER_CODE }).first().getByText('督办中', { exact: true }).first(),
      async () => {},
    );

    await step(
      '关闭「顾言」抽屉',
      p => p.locator('.mist-drawer-head button, [aria-label="关闭"]').first(),
      el => el.click(),
    );

    await page.locator('[data-team-member="demo-sales"]').waitFor({ state: 'hidden', timeout: 8000 });

    // 验证列表顾言行督办中计数变为 1
    const guyanRow = await page.locator('[role="row"]').filter({ hasText: '顾言' }).first().textContent();
    if (!guyanRow || !guyanRow.trim().endsWith('1')) {
      console.log('WARN guyanRow text:', guyanRow);
    }

    // ================= PART 3: dashboard-weekly (周敏 demo-reviewer) =================
    await step(
      '切换至「周报」视图',
      p => p.getByText('周报', { exact: true }).first(),
      el => el.click(),
    );

    // 验证本周未结束周不能强制存档（422/400）
    const wsWeekly = await readWorkspaceDetail(page);
    const curWeekArchiveRes = await postCommandRaw(page, wsWeekly.id, wsWeekly.revision, {
      type: 'team.weekly.archive',
      payload: { weekStart: currentWeek },
    });
    if (curWeekArchiveRes.status < 400) throw new Error(`未结束周存档未被拦截：${curWeekArchiveRes.status}`);
    assertions.guards.currentWeekArchive = { status: curWeekArchiveRes.status, message: curWeekArchiveRes.body?.error?.message || '' };
    console.log('GUARD currentWeekArchive:', assertions.guards.currentWeekArchive);

    await step(
      '点击「上一周」切到已结束自然周',
      p => p.getByRole('button', { name: '上一周', exact: true }).first(),
      el => el.click(),
    );

    await step(
      '点击「生成并存档」冻结上周周报',
      p => p.getByRole('button', { name: '生成并存档', exact: true }).first(),
      el => el.click(),
    );

    // 验证重复存档拦截（409/400）
    const wsArchived = await readWorkspaceDetail(page);
    const dupArchiveRes = await postCommandRaw(page, wsArchived.id, wsArchived.revision, {
      type: 'team.weekly.archive',
      payload: { weekStart: lastWeek },
    });
    if (dupArchiveRes.status < 400) throw new Error(`重复存档未被拦截：${dupArchiveRes.status}`);
    assertions.guards.duplicateArchive = { status: dupArchiveRes.status, message: dupArchiveRes.body?.error?.message || '' };
    console.log('GUARD dupArchive:', assertions.guards.duplicateArchive);

    await step(
      '核对「已存档 · 全部成员」北京时间留痕',
      p => p.getByText(/已存档/).first(),
      async () => {},
    );

    await step(
      '点击「导出 CSV」唤起导出确认',
      p => p.getByRole('button', { name: '导出 CSV', exact: true }).first(),
      el => el.click(),
    );

    const weeklyDownloadPromise = page.waitForEvent('download', { timeout: 15000 });
    await step(
      '确认导出下载团队周报 CSV',
      p => p.locator('.mist-dialog, [role="dialog"]').getByRole('button', { name: '导出', exact: true }).first(),
      async el => {
        await el.click();
      },
    );
    const weeklyDl = await weeklyDownloadPromise;
    const weeklyDlPath = await weeklyDl.path();
    const weeklyCsv = fs.readFileSync(weeklyDlPath, 'utf8');
    assertions.exports.weekly = {
      filename: weeklyDl.suggestedFilename(),
      bytes: Buffer.byteLength(weeklyCsv, 'utf8'),
      header: weeklyCsv.split(/\r?\n/)[0],
    };
    console.log('EXPORT weekly:', assertions.exports.weekly);

    // ================= PART 4: data-center-overview (陆衡 demo-admin) =================
    await switchLocalProfile(page, 'demo-admin', '/');

    await step(
      '公司管理员点击「数据中心」',
      p => navItem(p, '管理与工具', '数据中心'),
      el => el.click(),
    );

    await step(
      '在「业务数据」点击订单「查看」跳来源模块',
      p => p.locator('[aria-label="业务数据"] [role="row"], [aria-label="业务数据"] tr').filter({ hasText: '订单' }).first().getByRole('button', { name: /查看/ }).first(),
      el => el.click(),
    );

    await step(
      '返回「数据中心」核对干净关联状态',
      p => navItem(p, '管理与工具', '数据中心'),
      el => el.click(),
    );

    // 确认初始无关联问题，导出按钮禁用
    const exportDisabledBefore = await page.locator('[data-ai-guide="data-center.export-issues"]').isDisabled();
    if (!exportDisabledBefore) throw new Error('干净状态下「导出问题清单」应为禁用');
    assertions.dataIssues.beforeDisabled = exportDisabledBefore;

    // 注入 2 条受控关联异常到本地隔离 store.json，然后点击「刷新数据」呈现真实检测效果
    const wsBeforeInject = await readWorkspaceDetail(page);
    storeBackup = injectOrphanIssues(wsBeforeInject.id);

    await step(
      '点击「刷新数据」执行关联完整性扫描',
      p => p.locator('[data-ai-guide="data-center.refresh"]').first(),
      el => el.click(),
    );

    await page.getByText(ORPHAN_STYLE).waitFor({ state: 'visible', timeout: 10000 });
    const issueCountText = await page.locator('.mist-stat').filter({ hasText: '关联问题' }).first().textContent();
    assertions.dataIssues.detectedCard = (issueCountText || '').trim().replace(/\s+/g, ' ');
    console.log('DATA ISSUES DETECTED:', assertions.dataIssues.detectedCard);

    // ================= PART 5: data-center-issues (陆衡 demo-admin) =================
    await step(
      '核对关联完整性异常列表（孤立订单条目）',
      p => p.locator('[aria-label="关联完整性"] [role="row"], [aria-label="关联完整性"] tr').filter({ hasText: ORPHAN_STYLE }).first(),
      async () => {},
    );

    await step(
      '点击「导出问题清单」唤起安全导出确认',
      p => p.locator('[data-ai-guide="data-center.export-issues"]').first(),
      el => el.click(),
    );

    const issuesDownloadPromise = page.waitForEvent('download', { timeout: 15000 });
    await step(
      '确认导出下载数据关联问题 CSV',
      p => p.locator('.mist-dialog, [role="dialog"]').getByRole('button', { name: '导出', exact: true }).first(),
      async el => {
        await el.click();
      },
    );
    const issuesDl = await issuesDownloadPromise;
    const issuesDlPath = await issuesDl.path();
    const issuesCsv = fs.readFileSync(issuesDlPath, 'utf8');
    if (!issuesCsv.includes(ORPHAN_STYLE) || !issuesCsv.includes(ORPHAN_INV_CODE)) {
      throw new Error(`导出的问题清单 CSV 缺少预期异常记录：${issuesCsv}`);
    }
    assertions.exports.issues = {
      filename: issuesDl.suggestedFilename(),
      bytes: Buffer.byteLength(issuesCsv, 'utf8'),
      lines: issuesCsv.trim().split(/\r?\n/).length,
    };
    console.log('EXPORT issues:', assertions.exports.issues);

    // 结果帧 result.webp：确认导出后仍停留在清晰的异常排查全景（关联问题=2 + 两条异常清单完整可见）
    await waitToastGone(page);
    await page.waitForTimeout(300);
    await shot(page, path.join(out, 'result'));
    console.log('[result] saved result.webp');

    // ================= 1280×800 横向溢出校验 =================
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const [label, url] of [
      ['dashboard', '/?view=dashboard'],
      ['team', '/?view=dashboard&section=team'],
      ['data-center', '/?view=data-center'],
    ]) {
      await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);
      const ov = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
      assertions.overflow1280[label] = ov;
      if (ov > 2) throw new Error(`1280×800 ${label} 存在横向溢出：${ov}px`);
    }
    await page.setViewportSize(VIEWPORT);

    // ================= 反向 RBAC 权限校验（4 个无权岗位严格 403 + 隐藏入口） =================
    const forbiddenRoles = [
      ['demo-sales', '业务员'],
      ['demo-finance', '财务'],
      ['demo-qc', 'QC'],
      ['demo-warehouse', '后勤'],
    ];
    for (const [profileId, roleLabel] of forbiddenRoles) {
      await switchLocalProfile(page, profileId, '/?view=dashboard');
      const hasTeamTab = await page.getByRole('tab', { name: '团队', exact: true }).count();
      if (hasTeamTab > 0) throw new Error(`${roleLabel} (${profileId}) 不应看到「团队」页签`);
      const statsText = (await page.locator('.mist-stat').allTextContents()).join(' | ');
      if (profileId === 'demo-qc' && (statsText.includes('逾期未收发票') || statsText.includes('待处理风险'))) {
        throw new Error(`QC 不应看到应收或风险指标卡：${statsText}`);
      }
      if (profileId === 'demo-warehouse' && statsText.includes('待处理风险')) {
        throw new Error(`后勤不应看到风险指标卡：${statsText}`);
      }
      const ws = await readWorkspaceDetail(page);
      const nudgeRes = await postCommandRaw(page, ws.id, ws.revision, {
        type: 'team.nudge',
        payload: {
          assigneeId: 'demo-sales',
          title: '越权督办拦截测试',
          due: addDays(today, 2),
          note: '',
          target: { view: 'orders/detail', id: 'dummy' },
        },
      });
      const weeklyRes = await postCommandRaw(page, ws.id, ws.revision, {
        type: 'team.weekly.archive',
        payload: { weekStart: lastWeek },
      });
      if (nudgeRes.status !== 403 || weeklyRes.status !== 403) {
        throw new Error(`${roleLabel} 越权未返回 403：nudge=${nudgeRes.status}, weekly=${weeklyRes.status}`);
      }
      // 业务员数据中心范围核验：若启用行级裁剪则不应误报全局孤立异常；若无行级裁剪则核对隐藏集合（bankAccounts）已从检查项排除
      let dataCenterScopeCheck = null;
      if (profileId === 'demo-sales') {
        const salesAccess = ws?.access || {};
        const isRowScoped = Array.isArray(salesAccess.manageableCustomerIds);
        const hiddenKeys = (salesAccess.hidden || []).map(x => x.key);
        await page.goto(BASE + '/?view=data-center', { waitUntil: 'domcontentloaded' });
        await waitAppReady(page);
        const dcText = (await page.locator('main').textContent()) || '';
        if (isRowScoped && dcText.includes(ORPHAN_STYLE)) {
          throw new Error('业务员行级裁剪视角下不应误报全表孤立异常');
        }
        if (!isRowScoped && hiddenKeys.includes('bankAccounts') && dcText.includes('到账流水→公司账户')) {
          throw new Error('业务员无公司银行账户权限时不应检查到账流水→公司账户关联');
        }
        dataCenterScopeCheck = { isRowScoped, hiddenKeys, skippedBankCheck: !dcText.includes('到账流水→公司账户') };
      }
      assertions.rbac[profileId] = {
        role: roleLabel,
        hasTeamTab,
        nudgeStatus: nudgeRes.status,
        weeklyStatus: weeklyRes.status,
        ...(dataCenterScopeCheck !== null ? { dataCenterScopeCheck } : {}),
      };
      console.log('RBAC OK:', assertions.rbac[profileId]);
    }
  } finally {
    // 还原本地隔离 store.json（移除注入的模拟关联异常）
    if (storeBackup !== null && fs.existsSync(LOCAL_STORE_PATH)) {
      fs.writeFileSync(LOCAL_STORE_PATH, storeBackup);
      console.log('RESTORED local store.json after data-center-issues capture');
    }
    await browser.close();
  }

  if (errors.length) {
    throw new Error('捕获到 pageerror：\n' + errors.join('\n'));
  }

  const capture = {
    lessonId: 'tutorial-dashboard-and-datacenter',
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
