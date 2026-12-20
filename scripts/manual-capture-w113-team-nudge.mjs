#!/usr/bin/env node
/**
 * Wave 113 实景互动动画课独立采集脚本（第 90 课大里程碑）：
 * team-nudge — 【主管】团队督办与周报归档
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 强校验 res?.mode === 'local'
 * - 真实演练闭环：
 *   1) 主管周敏（demo-reviewer）从「我的工作」点击「生成上周团队周报（12-07 至 12-13）」进入业务全景 → 团队
 *   2) 切至「在手」查看汇总指标卡与团队在手列表 → 打开业务员顾言（demo-sales）成员抽屉
 *   3) 核对「需要关注」横幅 → 对逾期订单 SO-G-2026-018 点击「督办」（实证不误触发打开订单）
 *   4) 实证空事项校验拦截 → 填写督办事项、核对默认期限（today+2）、填写说明并「发出督办」（team.nudge）
 *   5) 核对抽屉中 SO-G-2026-018 右侧变为「督办中」（防重复督办）与「未完成待办」新增督办留痕
 *   6) 后端强断言同对象重复督办 409 CONFLICT、本周未结束禁存档 422 VALIDATION
 *   7) 切到「周报」查看本周（2026-12-14 至 2026-12-20）实时汇总（无存档按钮）→ 上一周（2026-12-07 至 2026-12-13）
 *   8) 点击「生成并存档」（team.weekly.archive）→ 核对「已存档 · 全部成员」与北京时间留痕、防重复存档 409
 *   9) 验证「复制周报文字」与「导出 CSV」兜底入口（监听 download 事件核对真实 CSV 输出）
 *  10) 切到业务员顾言（demo-sales）验证「我的工作」收到督办待办、业务全景无「团队」页签、接口 403 FORBIDDEN
 * - 浮标重叠严格阻断（checkFloatingOverlap 命中即抛错）
 * - 空白帧严格阻断（像素亮度方差 < 12 或体积 < 8192B 即抛错）
 * - pageerror 严格阻断（errors 非空即抛错）
 * - 零硬编码本机用户目录路径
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
const LESSON_DIR = 'team-nudge';
const TARGET_ORDER_CODE = 'SO-G-2026-018';
const TARGET_INVOICE_CODE = 'INV-G-2026-0412';
const NUDGE_TITLE = '核对 SO-G-2026-018 剩余尾货出货安排并回复客户';
const NUDGE_NOTE = '交期已逾期，请今日内向工厂核实最新完工日并在订单内留痕反馈。';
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

async function scrollTopAll(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('main, .mist-main, .mist-shell-main, .mist-drawer-body')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
  await page.waitForTimeout(200);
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
        (hit === el ||
          el.contains(hit) ||
          hit.contains(el) ||
          !!hit.closest('label')?.contains(el) ||
          !!el.closest('label')?.contains(hit))
      );
    });
    if (ok) return;
    await target.page().waitForTimeout(160);
  }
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

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(out)) {
    if (f.endsWith('.webp') || f === 'capture.json') fs.unlinkSync(path.join(out, f));
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    acceptDownloads: true,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  const frames = [];
  const meta = { observed: {} };

  async function captureStep(label, locateFn, actFn, { afterMs = 450, scrollTop = false, skipToastWait = false, checkOverlap = true } = {}) {
    if (scrollTop) await scrollTopAll(page);
    if (!skipToastWait) await waitToastGone(page);
    const target = locateFn(page);
    await waitForHitTarget(target);
    const rawBox = await target.boundingBox();
    const box = clampTarget(rawBox, label);
    if (checkOverlap) await checkFloatingOverlap(page, box, label);
    const n = String(frames.length + 1).padStart(2, '0');
    const frameFile = `${n}.webp`;
    await page.mouse.move(0, 0);
    await page.waitForTimeout(180);
    await shot(page, path.join(out, n));
    frames.push({
      image: frameFile,
      target: box,
    });
    console.log(`captured ${frameFile}: ${label} @ ${JSON.stringify(box)}`);
    if (actFn) {
      await actFn(target);
      if (afterMs > 0) await page.waitForTimeout(afterMs);
    }
  }

  try {
    // 0) 初始化主管周敏会话并核对种子前置
    await switchLocalProfile(page, 'demo-reviewer');
    const initWs = await readWorkspaceDetail(page);
    const initState = initWs.state;
    const so18 = (initState.orders || []).find(o => o.code === TARGET_ORDER_CODE);
    const inv412 = (initState.invoices || []).find(i => i.code === TARGET_INVOICE_CODE);
    const initNudges = (initState.tasks || []).filter(t => t.nudge);
    const initReports = initState.teamReports || [];
    if (!so18 || !inv412) {
      throw new Error('演示种子缺少目标订单或发票：' + JSON.stringify({ so18: !!so18, inv412: !!inv412 }));
    }
    if (initNudges.length !== 0 || initReports.length !== 0) {
      throw new Error(`请使用全新重置的本地数据目录（初始 nudges=${initNudges.length}, reports=${initReports.length}）`);
    }
    meta.observed.initial = {
      wsId: initWs.id,
      targetOrder: { id: so18.id, code: so18.code, due: so18.due, progress: so18.progress, owner: so18.owner },
      targetInvoice: { id: inv412.id, code: inv412.code, due: inv412.due, open: inv412.open, currency: inv412.currency },
      nudges: initNudges.length,
      teamReports: initReports.length,
    };

    // 1) 主管周敏从「我的工作」点击「生成上周团队周报」提醒进入团队看板
    const weeklyReminder = page.locator('main').getByText(/生成上周团队周报/).first();
    await weeklyReminder.waitFor({ state: 'visible', timeout: 15000 });
    meta.observed.weeklyReminderText = (await weeklyReminder.innerText()).trim();
    await captureStep(
      '主管从「我的工作」点击上周周报提醒进入团队',
      p => p.locator('main').getByText(/生成上周团队周报/).first(),
      async el => { await el.click(); await waitAppReady(page); },
    );

    const endedWeekStart = await page.locator('[data-team-weekly]').getAttribute('data-team-weekly');
    if (!endedWeekStart) throw new Error('未能读取已结束周的 weekStart');
    meta.observed.endedWeekStart = endedWeekStart;

    // 2) 切换到「在手」页签查看团队成员负载
    await captureStep(
      '点击「在手」切换到团队成员负载视图',
      p => p.getByRole('button', { name: '在手', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(600); },
      { scrollTop: true },
    );

    // 3) 聚焦顶部 4 张汇总指标卡
    await captureStep(
      '核对顶部团队汇总指标卡',
      p => p.locator('main .mist-stats').first(),
      async () => {},
      { scrollTop: true, afterMs: 260 },
    );

    // 4) 聚焦「团队在手」列表中顾言行并点击打开抽屉
    await captureStep(
      '点击「团队在手」中的顾言打开明细抽屉',
      p => p.locator('main [role="row"]').filter({ hasText: '顾言' }).first(),
      async el => { await el.click(); await page.waitForTimeout(600); },
    );

    // 5) 核对抽屉中的「需要关注」横幅
    await captureStep(
      '查看顾言抽屉中的「需要关注」汇总横幅',
      p => p.locator('[data-team-member="demo-sales"] .mist-banner').first(),
      async () => {},
      { afterMs: 260 },
    );

    // 6) 点击在手订单 SO-G-2026-018 右侧「督办」按钮（确认不误打开订单）
    await captureStep(
      `对逾期订单 ${TARGET_ORDER_CODE} 点击「督办」`,
      p => p.getByRole('button', { name: `督办 订单 ${TARGET_ORDER_CODE}` }).first(),
      async el => { await el.click(); await page.waitForTimeout(500); },
    );
    if (page.url().includes('orders')) {
      throw new Error('点击行内「督办」按钮误触发了打开订单详情');
    }

    // 7) 实证空督办事项提交拦截
    const dialog = page.locator('.mist-dialog').last();
    await dialog.waitFor({ state: 'visible', timeout: 10000 });
    const titleInput = dialog.getByLabel(/督办事项/).first();
    await titleInput.fill('');
    await captureStep(
      '清空督办事项点击「发出督办」实证校验拦截',
      p => p.locator('.mist-dialog').last().getByRole('button', { name: '发出督办', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(450); },
      { afterMs: 300 },
    );
    meta.observed.dialogValidationText = (await dialog.innerText()).replace(/\s+/g, ' ').trim();

    // 8) 填写明确的督办事项
    await captureStep(
      '填写清晰具体的督办事项（2–60 字）',
      p => p.locator('.mist-dialog').last().getByLabel(/督办事项/).first(),
      async el => { await el.fill(NUDGE_TITLE); },
      { afterMs: 280 },
    );

    // 9) 核对「完成期限」日期框（默认 today+2）
    const dueVal = await dialog.getByLabel(/完成期限/).first().inputValue();
    meta.observed.nudgeDue = dueVal;
    await captureStep(
      '核对默认完成期限（当前业务日 + 2 天）',
      p => p.locator('.mist-dialog').last().getByLabel(/完成期限/).first(),
      async () => {},
      { afterMs: 250 },
    );

    // 10) 填写督办说明
    await captureStep(
      '补充核查依据与留痕说明',
      p => p.locator('.mist-dialog').last().getByLabel(/说明/).first(),
      async el => { await el.fill(NUDGE_NOTE); },
      { afterMs: 260 },
    );

    // 11) 点击「发出督办」提交
    await captureStep(
      '点击「发出督办」提交并写入待办',
      p => p.locator('.mist-dialog').last().getByRole('button', { name: '发出督办', exact: true }).first(),
      async el => {
        await el.click();
        await dialog.waitFor({ state: 'hidden', timeout: 10000 });
        await page.waitForTimeout(600);
      },
      { afterMs: 400 },
    );

    // 后端断言督办成功与防重复督办
    const afterNudgeWs = await readWorkspaceDetail(page);
    const nudgeTasks = (afterNudgeWs.state.tasks || []).filter(t => t.nudge);
    if (nudgeTasks.length !== 1) {
      throw new Error(`期望新增 1 条督办待办，实际 ${nudgeTasks.length}`);
    }
    const nt = nudgeTasks[0];
    if (nt.kind !== 'supervision' || nt.nudge.by !== '周敏' || !nt.assigneeIds.includes('demo-sales') || nt.target?.id !== so18.id) {
      throw new Error('督办待办字段不符合预期：' + JSON.stringify(nt));
    }
    const nudgeEvent = (afterNudgeWs.state.events || []).find(e => e.entityType === 'order' && e.entityId === so18.id && String(e.text || '').includes('督办 顾言'));
    if (!nudgeEvent) {
      throw new Error('订单事件流缺少督办留痕记录');
    }
    const dupNudge = await postCommandRaw(page, afterNudgeWs.id, afterNudgeWs.revision, {
      type: 'team.nudge',
      payload: {
        assigneeId: 'demo-sales',
        title: '重复督办测试',
        due: dueVal,
        note: '',
        target: { view: 'orders/detail', id: so18.id },
      },
    });
    if (dupNudge.status !== 409) {
      throw new Error(`期望同对象重复督办返回 409，实际 ${dupNudge.status}: ${JSON.stringify(dupNudge.body)}`);
    }
    meta.observed.nudgeTask = { id: nt.id, title: nt.title, due: nt.due, by: nt.nudge.by };
    meta.observed.dupNudgeStatus = dupNudge.status;
    meta.observed.dupNudgeMessage = dupNudge.body?.message || dupNudge.body?.error;

    // 12) 确认抽屉中 SO-G-2026-018 右侧已变为「督办中」
    await captureStep(
      `确认 ${TARGET_ORDER_CODE} 状态已变为「督办中」（防重复督办）`,
      p => p.locator('[data-team-member="demo-sales"] [role="row"]').filter({ hasText: TARGET_ORDER_CODE }).first().getByText('督办中', { exact: true }).first(),
      async () => {},
      { afterMs: 260 },
    );

    // 13) 聚焦抽屉中「未完成待办」区域新增的督办事项
    await captureStep(
      '核对「未完成待办」新增督办事项与「周敏 督办」标签',
      p => p.locator('[data-team-member="demo-sales"] .mist-row').filter({ hasText: `督办：${NUDGE_TITLE}` }).first(),
      async () => {},
      { afterMs: 260 },
    );

    // 14) 核对「逾期应收」行旁也提供督办按钮
    await captureStep(
      `核对逾期应收 ${TARGET_INVOICE_CODE} 同样支持发起督办`,
      p => p.getByRole('button', { name: `督办 发票 ${TARGET_INVOICE_CODE}` }).first(),
      async () => {},
      { afterMs: 260 },
    );

    // 15) 关闭抽屉，核对「团队在手」列表「督办中」列已更新为 1
    await page.locator('.mist-drawer button[aria-label*="关闭"]').first().click();
    await page.locator('[data-team-member="demo-sales"]').waitFor({ state: 'hidden', timeout: 8000 });
    await page.waitForTimeout(450);
    await captureStep(
      '核对团队列表中顾言「督办中」更新为 1',
      p => p.locator('main [role="row"]').filter({ hasText: '顾言' }).first(),
      async () => {},
      { scrollTop: true, afterMs: 260 },
    );

    // 16) 切换到「周报」页签（初始会落在上周 endedWeekStart，先点「下一周」看本周实时统计）
    await captureStep(
      '点击「周报」切换到团队周报视图',
      p => p.getByRole('button', { name: '周报', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(600); },
      { scrollTop: true },
    );

    await captureStep(
      '点击「下一周」查看本周实时汇总',
      p => p.getByRole('button', { name: '下一周', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(500); },
    );
    const currentWeekStart = await page.locator('[data-team-weekly]').getAttribute('data-team-weekly');
    const currentHasArchive = await page.getByRole('button', { name: '生成并存档', exact: true }).count();
    if (currentHasArchive !== 0) {
      throw new Error('本周尚未结束，不应显示「生成并存档」按钮');
    }
    const unendedArchive = await postCommandRaw(page, afterNudgeWs.id, afterNudgeWs.revision, {
      type: 'team.weekly.archive',
      payload: { weekStart: currentWeekStart },
    });
    if (unendedArchive.status !== 422) {
      throw new Error(`本周未结束存档应返回 422，实际 ${unendedArchive.status}：` + JSON.stringify(unendedArchive));
    }
    meta.observed.currentWeekStart = currentWeekStart;
    meta.observed.unendedArchiveStatus = unendedArchive.status;
    meta.observed.unendedArchiveMessage = unendedArchive.body?.message || unendedArchive.body?.error;

    // 17) 聚焦本周汇总卡（含督办 0 / 1 与「本周 · 统计到 ...」）
    await captureStep(
      '核对本周实时汇总（督办发出 1 条，未结束不可存档）',
      p => p.locator('[data-team-weekly] .mist-stats').first(),
      async () => {},
      { scrollTop: true, afterMs: 260 },
    );

    // 18) 切回已结束周（上一周）
    await captureStep(
      '点击「上一周」回到已结束周核对汇总',
      p => p.getByRole('button', { name: '上一周', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(500); },
    );
    const activeEndedWeek = await page.locator('[data-team-weekly]').getAttribute('data-team-weekly');
    if (activeEndedWeek !== endedWeekStart) {
      throw new Error(`期望回到已结束周 ${endedWeekStart}，实际 ${activeEndedWeek}`);
    }

    // 19) 点击「生成并存档」
    await captureStep(
      '点击「生成并存档」冻结已结束周周报',
      p => p.getByRole('button', { name: '生成并存档', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(800); },
    );

    // 后端断言已存档 + 防重复存档
    const afterArchiveWs = await readWorkspaceDetail(page);
    const reports = afterArchiveWs.state.teamReports || [];
    if (reports.length !== 1 || reports[0].weekStart !== endedWeekStart || reports[0].generatedBy !== '周敏') {
      throw new Error('周报存档后端状态不符合预期：' + JSON.stringify(reports));
    }
    const dupArchive = await postCommandRaw(page, afterArchiveWs.id, afterArchiveWs.revision, {
      type: 'team.weekly.archive',
      payload: { weekStart: endedWeekStart },
    });
    if (dupArchive.status !== 409) {
      throw new Error(`期望重复存档返回 409，实际 ${dupArchive.status}: ${JSON.stringify(dupArchive.body)}`);
    }
    meta.observed.archived = {
      weekStart: reports[0].weekStart,
      weekEnd: reports[0].weekEnd,
      generatedBy: reports[0].generatedBy,
      generatedAt: reports[0].generatedAt,
      scope: reports[0].scope,
      rows: reports[0].report?.rows?.length || 0,
      dupArchiveStatus: dupArchive.status,
    };

    // 20) 核对「已存档 · 全部成员」与北京时间留痕
    await captureStep(
      '确认已存档状态、生成人与北京时间留痕',
      p => p.locator('[data-team-weekly] .mist-pill').filter({ hasText: '已存档' }).first(),
      async () => {},
      { scrollTop: true, afterMs: 260 },
    );

    // 21) 验证「复制周报文字」兜底入口
    await captureStep(
      '点击「复制周报文字」复制汇总文本',
      p => p.getByRole('button', { name: '复制周报文字', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(400); },
      { afterMs: 300 },
    );
    const clipText = await page.evaluate(async () => {
      try { return await navigator.clipboard.readText(); } catch { return ''; }
    });
    meta.observed.clipboardPreview = clipText.slice(0, 120);

    // 22) 验证「导出 CSV」兜底入口（触发安全「确认导出」弹窗后确认下载）
    await captureStep(
      '点击「导出 CSV」唤起导出确认',
      p => p.getByRole('button', { name: '导出 CSV', exact: true }).first(),
      async el => { await el.click(); await page.waitForTimeout(450); },
      { afterMs: 300 },
    );
    const exportDialog = page.getByRole('dialog', { name: '确认导出' }).last();
    await exportDialog.waitFor({ state: 'visible', timeout: 8000 });
    let downloadedName = '';
    let downloadedBytes = 0;
    await captureStep(
      '在「确认导出」弹窗点击「导出」下载 CSV',
      p => p.getByRole('dialog', { name: '确认导出' }).last().getByRole('button', { name: '导出', exact: true }).first(),
      async el => {
        const [dl] = await Promise.all([
          page.waitForEvent('download', { timeout: 10000 }),
          el.click(),
        ]);
        downloadedName = dl.suggestedFilename();
        const dlPath = await dl.path();
        if (dlPath) downloadedBytes = fs.statSync(dlPath).size;
        await exportDialog.waitFor({ state: 'hidden', timeout: 8000 });
      },
      { afterMs: 300 },
    );
    if (!downloadedName.endsWith('.csv') || downloadedBytes < 100) {
      throw new Error(`CSV 导出异常：name=${downloadedName}, bytes=${downloadedBytes}`);
    }
    meta.observed.csv = { name: downloadedName, bytes: downloadedBytes };

    // 顺手截取主管已存档周报全景 result.webp
    await waitToastGone(page);
    await scrollTopAll(page);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
    await shot(page, path.join(out, 'result'));
    console.log('captured result.webp');

    // 25) 切换业务员顾言（demo-sales）打开「管理任务」核对收到督办待办与权限隔离
    await switchLocalProfile(page, 'demo-sales', '/');
    const manageTasksBtn = page.getByRole('button', { name: '管理任务' }).first();
    await manageTasksBtn.waitFor({ state: 'visible', timeout: 15000 });
    await manageTasksBtn.click();
    await page.waitForTimeout(600);
    const taskDialog = page.locator('.mist-dialog').last();
    await taskDialog.waitFor({ state: 'visible', timeout: 10000 });
    const taskSelect = taskDialog.getByLabel(/事项/).first();
    await taskSelect.waitFor({ state: 'visible', timeout: 10000 });
    await taskSelect.selectOption({ label: `督办：${NUDGE_TITLE}` });
    await page.waitForTimeout(450);
    const taskDialogText = (await taskDialog.innerText()).replace(/\s+/g, ' ').trim();
    if (!taskDialogText.includes(dueVal)) {
      throw new Error(`管理任务弹窗未带出督办期限 ${dueVal}：${taskDialogText}`);
    }
    meta.observed.salesManageTasksHasNudge = true;
    await captureStep(
      '业务员顾言在「管理任务」核对收到的主管督办与期限',
      p => p.locator('.mist-dialog').last().getByLabel(/事项/).first(),
      async () => {},
      { afterMs: 260 },
    );

    // 验证业务员访问 business dashboard 时无「团队」页签，且 API 调用 team.nudge 返回 403
    await page.goto(BASE + '/?view=dashboard', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const salesDashTabs = await page.locator('main [role="tab"]').evaluateAll(els => els.map(e => e.innerText.trim()));
    if (salesDashTabs.some(t => t.includes('团队'))) {
      throw new Error('业务员顾言不应看到「团队」页签：' + JSON.stringify(salesDashTabs));
    }
    const salesForbidden = await postCommandRaw(page, afterArchiveWs.id, afterArchiveWs.revision, {
      type: 'team.nudge',
      payload: {
        assigneeId: 'demo-buyer',
        title: '越权督办验证',
        due: dueVal,
        note: '',
        target: { view: 'orders/detail', id: so18.id },
      },
    });
    if (salesForbidden.status !== 403) {
      throw new Error(`期望业务员调用 team.nudge 返回 403，实际 ${salesForbidden.status}`);
    }
    meta.observed.salesBoundary = {
      dashTabs: salesDashTabs,
      nudgeApiStatus: salesForbidden.status,
    };

    if (errors.length) {
      throw new Error('页面运行时报错（阻断）：\n' + errors.join('\n'));
    }

    const captureJson = {
      viewport: VIEWPORT,
      frames,
      result: 'result.webp',
      provenance: {
        softwareCommit: COMMIT,
        capturedAt: new Date().toISOString(),
      },
      observed: meta.observed,
    };
    fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify(captureJson, null, 2) + '\n');
    console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR}`);
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
