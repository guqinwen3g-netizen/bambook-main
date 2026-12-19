#!/usr/bin/env node
/**
 * Wave 90 实景互动动画课独立采集脚本：
 * quote-return-resubmit — 【业务员/主管】报价被退回后修改重提并再次获批留痕
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实岗位账号操作：部门主管（demo-reviewer · 周敏）/ 业务员（demo-sales · 顾言）
 * - 全部使用本机演示种子数据（Cedar & Crown、QT-26-003-V2、顾言、周敏）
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
const LESSON_DIR = 'quote-return-resubmit';
const QUOTE_CODE = 'QT-26-003-V2';
const REJECT_NOTE = '轻量填充马甲单价 20.50 低于成本 21.00（毛利率 -2.44%），请提价至毛利率不低于 15% 后重新提交审批。';
const NEW_VEST_PRICE = '25.00';
const APPROVE_NOTE = '马甲单价已调至 25.00（成本 21.00，毛利率 16.00%），整单 USD 73,000.00，同意批准。';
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
  const dirty = git(['status', '--porcelain', '--', ...APP_SOURCES]);
  if (dirty) {
    throw new Error('应用源码存在未提交改动，拒绝登记不准确的版本号：\n' + dirty);
  }
  return git(['rev-parse', 'HEAD']);
}

const COMMIT = softwareCommit();

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 });
  await page.waitForTimeout(700);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const hasMain = !!document.querySelector('main');
      return hasSkel || !hasMain;
    });
    if (!busy) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(350);
}

async function switchLocalProfile(page, profileId) {
  const currentUrl = page.url();
  if (!currentUrl.startsWith(BASE)) {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
  }
  await page.evaluate(() => fetch('/api/mist/session').then(r => r.json()));
  const res = await page.evaluate(async id => {
    const r = await fetch('/api/mist/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: id }),
    });
    return r.json();
  }, profileId);
  if (res?.mode !== 'local') {
    throw new Error(`本地模式会话切换失败（${profileId}）：${JSON.stringify(res)}`);
  }
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
}

async function readWorkspaceState(page) {
  return page.evaluate(async () => {
    const list = await (await fetch('/api/mist/workspaces')).json();
    const ws = list.workspaces?.[0];
    if (!ws) throw new Error('未找到本地演示工作区');
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return (detail.workspace || detail).state;
  });
}

async function findQuote(page) {
  const st = await readWorkspaceState(page);
  return (st.market?.quotations || []).find(q => q.code === QUOTE_CODE);
}

async function openQuotationsList(page, profileId) {
  await switchLocalProfile(page, profileId);
  const head = page.getByRole('button', { name: '订单履约', exact: true }).first();
  if ((await head.count()) > 0 && (await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(250);
  }
  const navBtn = page.getByRole('button', { name: /^报价管理/ }).first();
  await navBtn.waitFor({ state: 'visible', timeout: 15000 });
  await navBtn.click();
  await waitAppReady(page);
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
    return canvas.toDataURL('image/webp', 0.85).split(',')[1];
  }, png);
  const buf = Buffer.from(webp, 'base64');
  if (buf.length < 1024) throw new Error(`截图异常过小：${file}.webp (${buf.length} bytes)`);
  fs.writeFileSync(file + '.webp', buf);
}

function clampTarget(box, label) {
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

async function waitForHitTarget(target) {
  await target.waitFor({ state: 'visible', timeout: 20000 });
  await target.evaluate(el => {
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) {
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
    await new Promise(r => setTimeout(r, 200));
  }
}

async function scrollTopAll(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
  await page.waitForTimeout(250);
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));

  const frames = [];
  const meta = { observed: {} };
  const record = async (label, locator, action, opts = {}) => {
    const idx = String(frames.length + 1).padStart(2, '0');
    if (opts.scrollTop) await scrollTopAll(page);
    await waitForHitTarget(locator);
    await page.waitForTimeout(opts.beforeMs ?? 350);
    const target = clampTarget(await locator.boundingBox(), `${idx} ${label}`);
    await page.mouse.move(0, 0);
    await shot(page, path.join(out, idx));
    const frame = { image: `${idx}.webp`, target };
    if (opts.value !== undefined) frame.value = opts.value;
    frames.push(frame);
    console.log(`  [${idx}] ${label} -> ${JSON.stringify(target)}`);
    if (action) {
      await action(locator);
      await page.waitForTimeout(opts.afterMs ?? 600);
    }
  };

  try {
    // 0) 验证隔离 local 模式并核对初始种子状态
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    const sess = await page.evaluate(async () => (await fetch('/api/mist/session')).json());
    if (sess?.mode !== 'local') throw new Error(`拒绝录制：非 local 模式 (${JSON.stringify(sess?.mode)})`);
    await waitAppReady(page);
    const q0 = await findQuote(page);
    if (!q0 || q0.approval?.status !== 'pending') {
      throw new Error(`种子状态异常：期望 ${QUOTE_CODE} 为 pending，实际：${JSON.stringify(q0?.approval?.status)}`);
    }
    meta.observed.initialTotal = q0.total;
    meta.observed.initialLines = q0.lines.map(l => ({ name: l.name, style: l.style, price: l.price, cost: l.cost, amount: l.amount }));
    meta.observed.initialApprovalDetails = q0.approval.details;

    // 1) 主管周敏登录首页，点击「待我审批」进入审批与放行中心
    await switchLocalProfile(page, 'demo-reviewer');
    await waitAppReady(page);
    const homeApprovalsBtn = page.locator('[data-ai-guide="home.approvals"]').first();
    meta.observed.homeApprovalsText = (await homeApprovalsBtn.innerText()).trim();
    await record(
      '主管从首页点击「待我审批」进入审批与放行中心',
      homeApprovalsBtn,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 900 },
    );
    await waitAppReady(page);

    // 2) 点开待审报价 QT-26-003-V2 核对成本与负毛利（-2.44%）
    const quoteRow1 = page.locator('[aria-label="审批事项"] [role="row"], [aria-label="审批事项"] tr').filter({ hasText: QUOTE_CODE }).first();
    await record(
      `主管点开 ${QUOTE_CODE} 核对马甲单价与负毛利率`,
      quoteRow1,
      async el => { await el.click(); },
      { afterMs: 700 },
    );
    const detail1 = page.locator('[data-approval]').first();
    meta.observed.round1DetailText = (await detail1.innerText()).slice(0, 1200);

    // 3) 主管填写退回意见
    const noteArea1 = page.getByLabel('审批意见').first();
    await record(
      '主管填写退回意见要求提价达标',
      noteArea1,
      async el => { await el.fill(REJECT_NOTE); },
      { value: REJECT_NOTE, afterMs: 400 },
    );

    // 4) 主管点击红色「退回」按钮
    const rejectBtn = page.locator('[data-approval]').getByRole('button', { name: '退回', exact: true }).first();
    await record(
      '主管点击「退回」将报价退回业务员修改',
      rejectBtn,
      async el => { await el.click(); },
      { afterMs: 1400 },
    );

    const qRejected = await findQuote(page);
    if (qRejected?.approval?.status !== 'rejected' || qRejected?.status !== 'Draft') {
      throw new Error('退回未正确落库：' + JSON.stringify({ status: qRejected?.status, approval: qRejected?.approval?.status }));
    }
    meta.observed.afterReject = { status: qRejected.status, approvalStatus: qRejected.approval.status, note: qRejected.approval.note };

    // 5) 切换业务员顾言进入「报价管理」，点开被退回的 QT-26-003-V2
    await openQuotationsList(page, 'demo-sales');
    const quoteListRow = page.locator('[aria-label*="报价列表"] [role="row"], [aria-label*="报价列表"] tr').filter({ hasText: 'QT-26-003' }).filter({ hasText: 'V2' }).first();
    await quoteListRow.waitFor({ state: 'visible', timeout: 15000 });
    meta.observed.salesListRowText = (await quoteListRow.innerText()).replace(/\s+/g, ' ').trim();
    await record(
      `业务员在「报价管理」点开被退回的 ${QUOTE_CODE}`,
      quoteListRow,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 700 },
    );

    // 6) 在右侧预览抽屉点击「打开报价单」进入详情页
    const openDetailBtn = page.getByRole('button', { name: '打开报价单', exact: true }).first();
    await record(
      '在预览抽屉点击「打开报价单」进入详情',
      openDetailBtn,
      async el => { await el.click(); },
      { afterMs: 750 },
    );

    // 7) 查看红色退回横幅与主管意见后，点击「编辑草稿」
    const returnedBanner = page.locator('[data-ai-guide="quotations.returned-banner"]').first();
    await returnedBanner.waitFor({ state: 'visible', timeout: 10000 });
    meta.observed.returnedBannerText = (await returnedBanner.innerText()).replace(/\s+/g, ' ').trim();
    const editBtn = page.locator('[data-ai-guide="quotations.edit"]').first();
    await record(
      '查看退回意见后点击「编辑草稿」',
      editBtn,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 750 },
    );

    // 8) 向导第 1 步（商业条件）：核对后点击「下一步」
    const nextBtn0 = page.locator('[data-ai-guide="quotation-editor.next"]').first();
    await record(
      '核对商业条件后点击「下一步」',
      nextBtn0,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 700 },
    );

    // 9) 向导第 2 步（报价条目）：将「轻量填充马甲」（条目2）单价从 20.50 提高至 25.00
    const priceInput2 = page.getByLabel('条目2单价').first();
    meta.observed.vestPriceBefore = await priceInput2.inputValue();
    await record(
      `将轻量填充马甲单价从 20.50 改为 ${NEW_VEST_PRICE}`,
      priceInput2,
      async el => { await el.fill(NEW_VEST_PRICE); },
      { value: NEW_VEST_PRICE, afterMs: 500 },
    );

    // 10) 点击「下一步」进入核对报价
    const nextBtn1 = page.locator('[data-ai-guide="quotation-editor.next"]').first();
    await record(
      '确认条目提价后点击「下一步」进入核对报价',
      nextBtn1,
      async el => { await el.click(); },
      { afterMs: 700 },
    );

    // 11) 向导第 3 步（核对保存）：点击「保存报价草稿」
    meta.observed.reviewStepText = (await page.locator('main').innerText()).slice(0, 900);
    const saveDraftBtn = page.getByRole('button', { name: '保存报价草稿', exact: true }).first();
    await record(
      '核对新总额 USD 73,000.00 后点击「保存报价草稿」',
      saveDraftBtn,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 1300 },
    );

    const qSaved = await findQuote(page);
    const vestSaved = qSaved?.lines?.find(l => l.style === 'GA-2712');
    if (vestSaved?.price !== NEW_VEST_PRICE || qSaved?.total !== '73000.00') {
      throw new Error(`提价保存未生效：vestPrice=${vestSaved?.price}, total=${qSaved?.total}`);
    }
    if ((qSaved?.approvalHistory || []).length !== 1 || qSaved.approvalHistory[0].status !== 'rejected') {
      throw new Error('保存后未归档第 1 轮退回记录：' + JSON.stringify(qSaved?.approvalHistory));
    }
    meta.observed.afterSave = {
      total: qSaved.total,
      vestPrice: vestSaved.price,
      vestAmount: vestSaved.amount,
      approval: qSaved.approval,
      approvalHistoryCount: qSaved.approvalHistory.length,
    };

    // 12) 点击「提交业务审批」发起第 2 轮审批
    const submitBtn = page.locator('[data-ai-guide="quotations.submit-approval"]').first();
    if ((await submitBtn.count()) === 0) {
      const openAgain = page.getByRole('button', { name: '打开报价单', exact: true }).first();
      if ((await openAgain.count()) === 0) {
        const rowAgain = page.locator('[aria-label*="报价列表"] [role="row"], [aria-label*="报价列表"] tr').filter({ hasText: 'QT-26-003' }).filter({ hasText: 'V2' }).first();
        await rowAgain.click();
        await page.waitForTimeout(600);
      }
      if ((await page.getByRole('button', { name: '打开报价单', exact: true }).count()) > 0) {
        await page.getByRole('button', { name: '打开报价单', exact: true }).first().click();
        await page.waitForTimeout(700);
      }
    }
    await record(
      '点击「提交业务审批」发起第 2 轮审批',
      submitBtn,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 1400 },
    );

    const qResubmitted = await findQuote(page);
    if (qResubmitted?.approval?.status !== 'pending' || (qResubmitted?.approvalHistory || []).length !== 1) {
      throw new Error('重提未进入第 2 轮 pending：' + JSON.stringify({ approval: qResubmitted?.approval?.status, histLen: qResubmitted?.approvalHistory?.length }));
    }
    meta.observed.round2ApprovalDetails = qResubmitted.approval.details;

    // 13) 主管周敏回到审批中心，打开重提后的 QT-26-003-V2（已核对提价与毛利率），填写批准意见
    await switchLocalProfile(page, 'demo-reviewer');
    await waitAppReady(page);
    await page.locator('[data-ai-guide="home.approvals"]').first().click();
    await waitAppReady(page);
    const quoteRow2 = page.locator('[aria-label="审批事项"] [role="row"], [aria-label="审批事项"] tr').filter({ hasText: QUOTE_CODE }).first();
    await quoteRow2.waitFor({ state: 'visible', timeout: 15000 });
    await quoteRow2.click();
    await page.waitForTimeout(800);
    meta.observed.round2DetailText = (await page.locator('[data-approval]').first().innerText()).slice(0, 1200);

    const noteArea2 = page.getByLabel('审批意见').first();
    await record(
      '主管核对提价与毛利率后填写批准意见',
      noteArea2,
      async el => { await el.fill(APPROVE_NOTE); },
      { value: APPROVE_NOTE, afterMs: 400 },
    );

    // 14) 主管点击「批准」完成第 2 轮审批
    const approveBtn = page.locator('[data-ai-guide="approvals.approve"]').first();
    await record(
      '主管点击「批准」完成报价审批',
      approveBtn,
      async el => { await el.click(); },
      { afterMs: 1400 },
    );

    const qFinal = await findQuote(page);
    if (qFinal?.approval?.status !== 'approved' || (qFinal?.approvalHistory || []).length !== 1) {
      throw new Error('最终批准状态异常：' + JSON.stringify({ approval: qFinal?.approval?.status, histLen: qFinal?.approvalHistory?.length }));
    }
    meta.observed.final = {
      status: qFinal.status,
      total: qFinal.total,
      approvalStatus: qFinal.approval.status,
      approvalNote: qFinal.approval.note,
      approvalHistory: qFinal.approvalHistory.map(h => ({ status: h.status, note: h.note, decidedByName: h.decidedByName })),
    };

    // result.webp：业务员在「报价管理」打开 QT-26-003-V2 详情页，展示已批准待发送状态与完整两轮审批记录
    await openQuotationsList(page, 'demo-sales');
    const finalRow = page.locator('[aria-label*="报价列表"] [role="row"], [aria-label*="报价列表"] tr').filter({ hasText: 'QT-26-003' }).filter({ hasText: 'V2' }).first();
    await finalRow.waitFor({ state: 'visible', timeout: 15000 });
    await finalRow.click();
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: '打开报价单', exact: true }).first().click();
    await page.waitForTimeout(900);
    const histBlock = page.locator('[data-ai-guide="quotations.approval-history"]').first();
    await histBlock.waitFor({ state: 'visible', timeout: 10000 });
    await histBlock.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    meta.observed.finalHistoryText = (await histBlock.innerText()).replace(/\s+/g, ' ').trim();
    meta.observed.finalDetailTopText = (await page.locator('[data-quotation-detail]').first().innerText()).slice(0, 800);
    if (errors.length) throw new Error(`${LESSON_DIR} 页面脚本错误：${errors.join('；')}`);
    await page.mouse.move(0, 0);
    await shot(page, path.join(out, 'result'));

    const captureJson = {
      viewport: VIEWPORT,
      frames,
      result: 'result.webp',
      provenance: {
        softwareCommit: COMMIT,
        capturedAt: new Date().toISOString(),
      },
    };
    fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify(captureJson, null, 2) + '\n');
    console.log('\n=== OBSERVED META ===');
    console.log(JSON.stringify(meta, null, 2));
    console.log(`\n✓ ${LESSON_DIR}：${frames.length} 步 + result.webp → ${path.relative(ROOT, out)}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

void main().catch(err => {
  console.error('\n✗ 录制失败：', err);
  process.exit(1);
});
