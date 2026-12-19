#!/usr/bin/env node
/**
 * Wave 101 实景互动动画课独立采集脚本：
 * customer-contacts — 【业务员】维护客户联系人与跟进记录
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实单角色账号操作：业务员顾言（demo-sales · 持有 relations:write）
 * - 全部使用虚构演示数据：Cedar & Crown（CUS-0001）· Hannah Brooks · 商机 AW27 大衣与马甲补单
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
const LESSON_DIR = 'customer-contacts';
const TARGET_CUSTOMER = 'Cedar & Crown';
const CONTACT_NAME = 'Hannah Brooks';
const CONTACT_ROLE = '合规与品质经理';
const CONTACT_EMAIL = 'hannah@cedarcrown.co.uk';
const CONTACT_PHONE = '+44 20 7946 0821';
const FOLLOWUP_CONTENT = '邮件与 Hannah Brooks 确认 AW27 大衣补单配色与环保标签要求，预计本周五前回复最终尺码配比。';
const FOLLOWUP_OPP_LABEL = '商机 · AW27 大衣与马甲补单';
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

function addBusinessDays(ymd, delta) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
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

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const nextFollowDate = addBusinessDays(today, 1);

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

    // 前置核查：确认干净本地演示数据（Cedar & Crown 尚未添加 Hannah Brooks）
    const stBefore = await readWorkspaceState(page);
    if (!stBefore) throw new Error('未能读取本地演示工作区');
    const cust = stBefore.customers.find(c => c.name === TARGET_CUSTOMER);
    if (!cust) throw new Error(`未找到演示客户 ${TARGET_CUSTOMER}`);
    if ((stBefore.contacts || []).some(c => c.customerId === cust.id && c.name === CONTACT_NAME)) {
      throw new Error(`${TARGET_CUSTOMER} 已存在联系人 ${CONTACT_NAME}，请在干净的本地演示库上重采。`);
    }
    const opp = (stBefore.crm?.opportunities || []).find(o => o.customerId === cust.id && o.title.includes('AW27 大衣与马甲补单'));
    if (!opp) throw new Error(`未找到 ${TARGET_CUSTOMER} 的演示商机「AW27 大衣与马甲补单」`);

    // 停在干净首页「我的工作」开始第 1 步
    const homeBtn = page.locator('.mist-nav-group').getByText('我的工作', { exact: true }).first();
    if (await homeBtn.isVisible().catch(() => false)) {
      await homeBtn.click();
      await waitAppReady(page);
    }

    const STEPS = [
      // 1. 进入客户关系管理
      {
        label: '打开客户关系管理',
        target: p => nav(p, '客户与市场', '客户关系管理'),
        act: l => l.click(),
      },
      // 2. 搜索目标客户 Cedar & Crown
      {
        label: '搜索 Cedar & Crown',
        target: p => p.locator('main input[type="search"], main input[placeholder*="搜索"]').first(),
        act: l => l.fill(TARGET_CUSTOMER),
        value: TARGET_CUSTOMER,
      },
      // 3. 点击行进入客户 360 详情
      {
        label: '点击 Cedar & Crown 列表行',
        target: p => p.locator('main [role="row"]', { hasText: TARGET_CUSTOMER }).first(),
        act: l => l.click(),
      },
      // 4. 切换到「联系人」标签
      {
        label: '切换到「联系人」标签',
        target: p => p.locator('main [role="tab"]').filter({ hasText: '联系人' }).first(),
        act: l => l.click(),
      },
      // 5. 点击「添加联系人」图标按钮
      {
        label: '点击「添加联系人」',
        target: p => p.locator('main').getByRole('button', { name: '添加联系人', exact: true }).first(),
        act: l => l.click(),
      },
      // 6. 填写姓名
      {
        label: '填写联系人姓名',
        target: p => p.getByRole('dialog').last().getByLabel('姓名', { exact: true }),
        act: l => l.fill(CONTACT_NAME),
        value: CONTACT_NAME,
      },
      // 7. 填写职责
      {
        label: '填写职责',
        target: p => p.getByRole('dialog').last().getByLabel('职责', { exact: true }),
        act: l => l.fill(CONTACT_ROLE),
        value: CONTACT_ROLE,
      },
      // 8. 填写邮箱
      {
        label: '填写邮箱',
        target: p => p.getByRole('dialog').last().getByLabel('邮箱', { exact: true }),
        act: l => l.fill(CONTACT_EMAIL),
        value: CONTACT_EMAIL,
      },
      // 9. 填写电话
      {
        label: '填写电话',
        target: p => p.getByRole('dialog').last().getByLabel('电话', { exact: true }),
        act: l => l.fill(CONTACT_PHONE),
        value: CONTACT_PHONE,
      },
      // 10. 勾选「主联系人」
      {
        label: '勾选「主联系人」',
        target: p => p.getByRole('dialog').last().locator('label').filter({ hasText: '主联系人' }).first(),
        act: async (l, p) => {
          const cb = p.getByRole('dialog').last().getByRole('checkbox', { name: '主联系人' });
          if (!(await cb.isChecked())) await l.click();
        },
      },
      // 11. 保存联系人
      {
        label: '保存联系人',
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '保存', exact: true }),
        act: async (l, p) => {
          await l.click();
          await p.getByRole('dialog').first().waitFor({ state: 'hidden', timeout: 10000 });
          await waitToastGone(p);
        },
      },
      // 12. 切换到「跟进」标签
      {
        label: '切换到「跟进」标签',
        target: p => p.locator('main [role="tab"]').filter({ hasText: '跟进' }).first(),
        act: l => l.click(),
      },
      // 13. 点击「记录跟进」
      {
        label: '点击「记录跟进」',
        target: p => p.locator('main').getByRole('button', { name: '记录跟进', exact: true }).first(),
        act: l => l.click(),
      },
      // 14. 选择跟进方式为「邮件」
      {
        label: '选择跟进方式：邮件',
        target: p => p.getByRole('dialog').last().getByLabel('方式', { exact: true }),
        act: l => l.selectOption({ label: '邮件' }),
        value: '邮件',
      },
      // 15. 填写跟进内容
      {
        label: '填写跟进内容',
        target: p => p.getByRole('dialog').last().getByLabel('跟进内容', { exact: true }),
        act: l => l.fill(FOLLOWUP_CONTENT),
        value: FOLLOWUP_CONTENT,
      },
      // 16. 填写下次跟进日
      {
        label: '填写下次跟进日',
        target: p => p.getByRole('dialog').last().getByLabel('下次跟进日', { exact: true }),
        act: l => l.fill(nextFollowDate),
        value: nextFollowDate,
      },
      // 17. 选择关联对象：商机 · AW27 大衣与马甲补单
      {
        label: '选择关联商机',
        target: p => p.getByRole('dialog').last().getByLabel('关联对象', { exact: true }),
        act: l => l.selectOption({ label: FOLLOWUP_OPP_LABEL }),
        value: FOLLOWUP_OPP_LABEL,
      },
      // 18. 保存跟进
      {
        label: '保存跟进',
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '保存跟进', exact: true }),
        act: async (l, p) => {
          await l.click();
          await p.getByRole('dialog').first().waitFor({ state: 'hidden', timeout: 10000 });
          await waitToastGone(p);
        },
      },
      // 19. 点击左侧「日历」核验自动生成的待办提醒
      {
        label: '打开「日历」核验待办日程',
        target: p => p.locator('.mist-nav-group').getByText('日历', { exact: true }).first(),
        act: async (l, p) => {
          await l.click();
          await waitAppReady(p);
        },
      },
      // 20. 切换到「下一周」（若次日跨周）并选中次日日期（21 号）
      ...(todayWeekdaySun()
        ? [
            {
              label: '点击「下一周」',
              target: p => p.locator('main').getByRole('button', { name: '下一周', exact: true }),
              act: l => l.click(),
            },
          ]
        : []),
      {
        label: `选中日期 ${Number(nextFollowDate.slice(8, 10))} 日`,
        target: p => p.locator('main button').filter({ hasText: new RegExp(`\\b${Number(nextFollowDate.slice(8, 10))}\\b`) }).first(),
        act: l => l.click(),
      },
    ];

    function todayWeekdaySun() {
      const [y, m, d] = today.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
    }

    // 首屏就绪且前置检查全部通过后才清理旧产物
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });

    const frames = [];
    for (const [i, step] of STEPS.entries()) {
      const target = await step.target(page);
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
      await page.waitForTimeout(400);
      const rawBox = await target.boundingBox();
      const box = clampTarget(rawBox, `${LESSON_DIR} 第 ${i + 1} 步 (${step.label})`);
      await checkFloatingOverlap(page, box, `第 ${i + 1} 步`);
      const image = String(i + 1).padStart(2, '0');
      await shot(page, path.join(out, image));
      frames.push({
        image: image + '.webp',
        target: box,
        ...(step.value ? { value: step.value } : {}),
      });
      await step.act(target, page);
      await page.waitForTimeout(600);
    }

    // 截 result.webp 前：停在「日历」选中次日核验自动生成的日程，等瞬时 toast 消失
    await scrollAllTop(page);
    await page.locator('main').getByText('跟进客户：Cedar & Crown').first().waitFor({ state: 'visible', timeout: 8000 });
    await waitToastGone(page);
    await page.waitForTimeout(400);
    const calText = await page.locator('main').innerText();
    const hasCalEntry = calText.includes('跟进客户：Cedar & Crown') && calText.includes('打开关联业务');
    await shot(page, path.join(out, 'result'));

    // 另行读取客户详情后端状态与实际待办/日程，供精准校对 lesson JSON 的 see 文案
    const stAfter = await readWorkspaceState(page);
    const addedContact = (stAfter.contacts || []).find(c => c.customerId === cust.id && c.name === CONTACT_NAME);
    const relContact = (stAfter.market?.relations || []).find(r => r.customerId === cust.id)?.contacts?.find(c => c.name === CONTACT_NAME);
    const addedFollowUp = (stAfter.crm?.followUps || []).find(f => f.customerId === cust.id && f.content.includes('Hannah Brooks'));
    const addedTask = addedFollowUp?.nextTaskId ? (stAfter.tasks || []).find(t => t.id === addedFollowUp.nextTaskId) : null;
    const addedCal = addedTask ? (stAfter.calendar || []).find(e => e.sourceTaskId === addedTask.id) : null;

    if (!addedContact || !addedFollowUp || !addedTask) {
      throw new Error(`闭环状态缺失：${JSON.stringify({ addedContact: !!addedContact, addedFollowUp: !!addedFollowUp, addedTask: !!addedTask })}`);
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
      today,
      nextFollowDate,
      hasCalEntry,
      contactsCount: (stAfter.contacts || []).filter(c => c.customerId === cust.id).length,
      followUpsCount: (stAfter.crm?.followUps || []).filter(f => f.customerId === cust.id).length,
      addedContact: { name: addedContact.name, role: addedContact.role, email: addedContact.email, phone: addedContact.phone, primary: relContact?.primary },
      addedFollowUp: { method: addedFollowUp.method, nextDate: addedFollowUp.nextDate, link: addedFollowUp.link },
      addedTask: { title: addedTask.title, due: addedTask.due, kind: addedTask.kind, done: addedTask.done },
      addedCal: addedCal ? { title: addedCal.title, date: addedCal.date, time: addedCal.time } : null,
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
