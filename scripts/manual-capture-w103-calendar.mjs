#!/usr/bin/env node
/**
 * Wave 103 实景互动动画课独立采集脚本：
 * calendar — 【全员】登记日程、关联业务对象与改期核对
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实角色账号操作：业务员顾言（demo-sales · 日历保存对全员已登录岗位开放）
 * - 全部使用虚构演示数据：SO-G-2026-018 · Cedar & Crown（演示关联订单、参与人周敏、仅本人与参与人可见）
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
const LESSON_DIR = 'calendar';
const TARGET_ORDER_CODE = 'SO-G-2026-018';
const TARGET_ORDER_LABEL = 'SO-G-2026-018 · Cedar & Crown';
const EVENT_TITLE = 'Cedar & Crown 秋季交期确认会';
const INITIAL_TIME = '10:30';
const RESCHEDULED_TIME = '14:00';
const EVENT_NOTE = '与客户核对 SO-G-2026-018 装箱单与最终交期安排。';
const PARTICIPANT_NAME = '周敏';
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
    await session(page, 'demo-sales');

    // 前置核查：确认干净本地演示数据（含订单 SO-G-2026-018，尚无同名日程）
    const stBefore = await readWorkspaceState(page);
    if (!stBefore) throw new Error('未能读取本地演示工作区');
    const order = (stBefore.orders || []).find(o => o.code === TARGET_ORDER_CODE);
    if (!order) throw new Error(`未找到演示订单 ${TARGET_ORDER_CODE}`);
    const dupEvent = (stBefore.calendar || []).find(e => e.title === EVENT_TITLE);
    if (dupEvent) {
      throw new Error(`已存在同名日程「${EVENT_TITLE}」，请在干净的本地演示库上重采。`);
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
      await page.waitForTimeout(550);
      console.log(`  [${image}] ${label}`);
    }

    let eventDate = '';

    // 1. 进入「日历」
    await captureStep('进入日历页面', p => nav(p, '我的事务', '日历'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('main h1').filter({ hasText: '日历' }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 2. 点击「新建日程」
    await captureStep('点击「新建日程」', p => p.getByRole('button', { name: '新建日程', exact: true }).first(), async (l, p) => {
      await l.click();
      await p.locator('#mist-calendar-editor').waitFor({ state: 'visible', timeout: 8000 });
      await p.waitForTimeout(450);
      eventDate = await p.locator('#mist-calendar-editor input[type="date"]').first().inputValue();
    });

    // 3. 填写「日程名称」
    await captureStep('填写日程名称', p => p.locator('#mist-calendar-editor').getByRole('textbox', { name: '日程名称' }), l => l.fill(EVENT_TITLE), EVENT_TITLE);

    // 4. 设置「时间」为 10:30
    await captureStep('填写日程时间', p => p.locator('#mist-calendar-editor input[type="time"]').first(), async l => {
      await l.fill(INITIAL_TIME);
      await l.blur();
    }, INITIAL_TIME);

    // 5. 选择「关联业务」为订单 SO-G-2026-018
    await captureStep('关联业务订单', p => p.locator('#mist-calendar-editor').getByLabel('关联业务'), async l => {
      await l.selectOption({ label: TARGET_ORDER_LABEL });
    }, TARGET_ORDER_LABEL);

    // 6. 填写「安排说明」
    await captureStep('填写安排说明', p => p.locator('#mist-calendar-editor').getByLabel('安排说明'), l => l.fill(EVENT_NOTE), EVENT_NOTE);

    // 7. 设置「提醒」为提前 1 小时
    await captureStep('设置提前提醒', p => p.locator('#mist-calendar-editor').getByLabel('提醒'), l => l.selectOption({ label: '提前 1 小时' }), '提前 1 小时');

    // 8. 勾选「参与人」周敏
    await captureStep('勾选参与人周敏', p => p.locator('#mist-calendar-editor [role="group"] label').filter({ hasText: PARTICIPANT_NAME }).first(), async l => {
      const cb = l.getByRole('checkbox');
      if (!(await cb.isChecked())) await l.click();
    });

    // 9. 勾选「仅本人与参与人可见」
    await captureStep('勾选仅本人与参与人可见', p => p.locator('#mist-calendar-editor label').filter({ hasText: '仅本人与参与人可见' }).first(), async l => {
      const cb = l.getByRole('checkbox');
      if (!(await cb.isChecked())) await l.click();
    });

    // 10. 点击「保存日程」
    await captureStep('保存日程', p => p.locator('#mist-calendar-editor').getByRole('button', { name: '保存日程', exact: true }), async (l, p) => {
      await l.click();
      await p.locator('#mist-calendar-editor').waitFor({ state: 'hidden', timeout: 10000 });
      await waitToastGone(p);
      await p.locator('main').getByText(EVENT_TITLE, { exact: true }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    // 11. 切换「只看我的」确认个人筛选仍展示该日程
    await captureStep('勾选「只看我的」核对个人筛选', p => p.locator('main label').filter({ hasText: '只看我的' }).first(), async l => {
      const cb = l.getByRole('checkbox');
      if (!(await cb.isChecked())) await l.click();
    });

    // 12. 点击「打开关联业务」跳转订单详情核对
    await captureStep('点击「打开关联业务」', p => p.locator('main').getByText('打开关联业务', { exact: true }).first(), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('main').getByText(TARGET_ORDER_CODE, { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });
    });

    // 13. 核对订单详情后点击左侧「日历」返回日历页
    await captureStep('核对订单详情后返回日历页', p => nav(p, '我的事务', '日历'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('main').getByText(EVENT_TITLE, { exact: true }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    // 14. 点击日程标题重新打开编辑面板进行改期
    await captureStep('打开已保存日程进行改期', p => p.locator('main').getByText(EVENT_TITLE, { exact: true }).first(), async (l, p) => {
      await l.click();
      await p.locator('#mist-calendar-editor').waitFor({ state: 'visible', timeout: 8000 });
      await p.waitForTimeout(450);
    });

    // 15. 将「时间」修改为 14:00
    await captureStep('修改时间为 14:00', p => p.locator('#mist-calendar-editor input[type="time"]').first(), async l => {
      await l.fill(RESCHEDULED_TIME);
      await l.blur();
    }, RESCHEDULED_TIME);

    // 16. 保存改期
    await captureStep('保存改期', p => p.locator('#mist-calendar-editor').getByRole('button', { name: '保存日程', exact: true }), async (l, p) => {
      await l.click();
      await p.locator('#mist-calendar-editor').waitFor({ state: 'hidden', timeout: 10000 });
      await waitToastGone(p);
      await p.locator('main').getByText(RESCHEDULED_TIME, { exact: false }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    // 截 result.webp 前：滚动回顶部，等待瞬时 toast 消失，完整展示改期后日程、说明、关联跳转与「只看我的」状态
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      for (const el of document.querySelectorAll('*')) {
        if (el.scrollTop > 0) el.scrollTop = 0;
      }
    });
    await waitToastGone(page);
    await page.waitForTimeout(450);
    await shot(page, path.join(out, 'result'));

    // 读取最终后端状态校验闭环
    const stFinal = await readWorkspaceState(page);
    const saved = (stFinal.calendar || []).find(e => e.title === EVENT_TITLE);
    if (!saved) throw new Error('最终未找到已保存日程');
    if (saved.time !== RESCHEDULED_TIME) throw new Error(`改期时间异常：${saved.time}`);
    if (saved.target?.view !== 'orders/detail' || saved.target?.id !== order.id) {
      throw new Error(`关联业务对象异常：${JSON.stringify(saved.target)}`);
    }
    if (!saved.ownerId || !saved.participants?.some(p => p.name === PARTICIPANT_NAME)) {
      throw new Error(`个人可见范围或参与人未保存：${JSON.stringify({ ownerId: saved.ownerId, participants: saved.participants })}`);
    }
    if (saved.remindMinutes !== 60) {
      throw new Error(`提醒设置异常：${saved.remindMinutes}`);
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
      title: saved.title,
      date: saved.date,
      eventDate,
      time: saved.time,
      remindMinutes: saved.remindMinutes,
      ownerId: saved.ownerId,
      participants: saved.participants,
      target: saved.target,
      note: saved.note,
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
