#!/usr/bin/env node
/**
 * Wave 91 实景互动动画课独立采集脚本：
 * purchase-fabric — 【业务员/主管】面料订单的面料采购（四步建单、保存草稿、提交审批与主管批准）
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实岗位账号操作：业务员（demo-sales · 顾言）/ 部门主管（demo-reviewer · 周敏）
 * - 全部使用本机演示种子数据（Cedar & Crown、SO-F-26-001、FB-2701、华盛毛纺、顾言、周敏）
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
const LESSON_DIR = 'purchase-fabric';
const ORDER_CODE = 'SO-F-26-001';
const LINE_NAME = '燕麦色羊毛混纺双面呢';
const STYLE_CODE = 'FB-2701';
const SUPPLIER_NAME = '华盛毛纺';
const UNIT_PRICE = '46.50';
const PAYMENT_TERMS = '预付 30%，余款到货验收后付清';
const DESTINATION = '嘉兴面辅料仓';
const SPEC_NOTE = '克重 420 g/m²，门幅 148 cm；按客户 PO CC-F-PO-0912 及确认先锋样色光执行；含 13% 增值税专票。';
const APPROVE_NOTE = '面料单价 46.50 CNY/米（总额 167,400.00 CNY），在 EUR 7.80/米售价核算范围内；交期提前 10 天，同意下单。';
const VIEWPORT = { width: 1440, height: 900 };
const APP_SOURCES = [
  'dev-ui-preview/mist-atelier/app',
  'components',
  'styles',
  'server/src',
  'types.ts',
];

function softwareCommit() {
  const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  // Note: ignore unrelated pre-existing dirty files outside our lesson scope when explicitly asked via ALLOW_HEAD=1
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
  await page.waitForTimeout(600);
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

async function openNav(page, groupLabel, itemPattern) {
  const head = page.getByRole('button', { name: groupLabel, exact: true }).first();
  if ((await head.count()) > 0 && (await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(250);
  }
  const navBtn = page.getByRole('button', { name: itemPattern }).first();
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
  return { x, y, width: right - x, height: bottom - y };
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

async function drawSignature(page, padLocator) {
  await padLocator.waitFor({ state: 'visible', timeout: 8000 });
  await padLocator.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  const box = await padLocator.boundingBox();
  if (!box) throw new Error('手写签字区域无 boundingBox');
  const stroke = async pts => {
    await page.mouse.move(box.x + box.width * pts[0][0], box.y + box.height * pts[0][1]);
    await page.mouse.down();
    for (let i = 1; i < pts.length; i++) {
      await page.mouse.move(box.x + box.width * pts[i][0], box.y + box.height * pts[i][1], { steps: 4 });
    }
    await page.mouse.up();
    await page.waitForTimeout(80);
  };
  await stroke([[0.22, 0.62], [0.27, 0.42], [0.34, 0.44], [0.31, 0.60], [0.40, 0.46], [0.46, 0.58]]);
  await stroke([[0.50, 0.52], [0.58, 0.48], [0.56, 0.64], [0.64, 0.46], [0.70, 0.58], [0.76, 0.50]]);
  await page.waitForTimeout(250);
  const inked = await page.locator('.mist-signature[data-inked="true"]').count();
  if (inked === 0) throw new Error('手写签字未落笔（data-inked 未生效）');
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
    // 0) 验证隔离 local 模式，切换到业务员顾言（demo-sales）后再核对初始种子工作区
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    const sess = await page.evaluate(async () => (await fetch('/api/mist/session')).json());
    if (sess?.mode !== 'local') throw new Error(`拒绝录制：非 local 模式 (${JSON.stringify(sess?.mode)})`);
    await switchLocalProfile(page, 'demo-sales');

    const st0 = await readWorkspaceState(page);
    const order0 = (st0.orders || []).find(o => o.code === ORDER_CODE);
    const existingForOrder = (st0.fulfillment?.purchases || []).filter(p => p.orderId === order0?.id);
    if (!order0 || order0.type !== 'fabric' || order0.governance?.status !== 'approved') {
      throw new Error(`种子订单 ${ORDER_CODE} 异常：${JSON.stringify({ type: order0?.type, gov: order0?.governance?.status })}`);
    }
    if (existingForOrder.length > 0) {
      throw new Error(`${ORDER_CODE} 已有采购单，请先重置临时数据目录！`);
    }
    meta.observed.order = {
      code: order0.code,
      customer: order0.customer,
      currency: order0.currency,
      amount: order0.amount,
      due: order0.due,
      qty: order0.qty,
      owner: order0.owner,
      poNumber: order0.governance?.contract?.poNumber,
    };

    // 1) 业务员顾言进入「订单管理」，点击「面料订单」页签
    await openNav(page, '订单履约', /^订单管理/);
    const fabricTab = page.locator('main button').filter({ hasText: /^面料订单/ }).first();
    meta.observed.fabricTabText = (await fabricTab.innerText()).replace(/\s+/g, ' ').trim();
    await record(
      '在「订单管理」点击「面料订单」页签',
      fabricTab,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 700 },
    );

    // 2) 点开 SO-F-26-001 面料销售订单
    const soRow = page.locator('main tr, main [role="row"]').filter({ hasText: ORDER_CODE }).first();
    await soRow.waitFor({ state: 'visible', timeout: 15000 });
    meta.observed.soRowText = (await soRow.innerText()).replace(/\s+/g, ' ').trim();
    await record(
      `打开已批准面料订单 ${ORDER_CODE}`,
      soRow,
      async el => { await el.click(); },
      { afterMs: 850 },
    );

    // 3) 点击条目「燕麦色羊毛混纺双面呢」展开抽屉
    const lineCell = page.locator('main').getByText(LINE_NAME).first();
    await lineCell.waitFor({ state: 'visible', timeout: 10000 });
    await record(
      `点击条目「${LINE_NAME}」查看履约阶段`,
      lineCell,
      async el => { await el.click(); },
      { afterMs: 800 },
    );

    // 4) 在右侧抽屉点击「发起采购合同」
    const startPoBtn = page.getByRole('button', { name: '发起采购合同', exact: true }).first();
    await startPoBtn.waitFor({ state: 'visible', timeout: 10000 });
    await record(
      '在条目抽屉点击「发起采购合同」',
      startPoBtn,
      async el => { await el.click(); },
      { afterMs: 850 },
    );

    // 5) 在已按 SO-F-26-001 · FB-2701 筛选的采购管理页点击「新建采购订单」
    const createBtn = page.locator('button[data-ai-guide="procurement.create"]').first();
    await createBtn.waitFor({ state: 'visible', timeout: 10000 });
    await record(
      '点击「新建采购订单」打开四步向导',
      createBtn,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 750 },
    );

    // 6) 向导第 1 步：选择「采购内容」为成品面料（排产 · 进生产进度）
    const kindSel = page.getByLabel('采购内容', { exact: true }).first();
    const kindTrigger = page.locator('[aria-label="采购内容"], label:has-text("采购内容")').first();
    // Use the visible custom select button when mist-select wraps the native <select>
    const kindBoxTarget = await page.evaluate(() => {
      const sel = document.querySelector('select[aria-label="采购内容"]');
      if (!sel) return null;
      const wrap = sel.closest('.mist-select, .mist-field') || sel.parentElement;
      return wrap?.className || '';
    });
    meta.observed.kindWrapClass = kindBoxTarget;
    const kindVisual = kindSel.locator('..').first();
    await record(
      '选择「采购内容」为成品面料（排产 · 进生产进度）',
      kindVisual,
      async () => { await kindSel.selectOption('finished'); },
      { value: '成品面料（排产 · 进生产进度）', scrollTop: true, afterMs: 450 },
    );

    // 7) 选择「供应商」：华盛毛纺
    const supSel = page.getByLabel('供应商', { exact: true }).first();
    const supVisual = supSel.locator('..').first();
    await record(
      `选择面料供应商「${SUPPLIER_NAME}」`,
      supVisual,
      async () => { await supSel.selectOption({ label: SUPPLIER_NAME }); },
      { value: SUPPLIER_NAME, afterMs: 450 },
    );

    // 8) 点击「下一步」进入「数量与费用」
    const next1 = page.getByRole('button', { name: '下一步', exact: true }).first();
    await record(
      '核对来源条目与采购品名后点击「下一步」',
      next1,
      async el => { await el.click(); },
      { afterMs: 650 },
    );

    // 9) 向导第 2 步：填写「含税 / 约定单价」46.50（CNY 人民币）
    const priceInput = page.getByLabel('含税 / 约定单价', { exact: true }).first();
    await record(
      `填写人民币含税单价 ${UNIT_PRICE}`,
      priceInput,
      async el => { await el.fill(UNIT_PRICE); },
      { value: UNIT_PRICE, scrollTop: true, afterMs: 400 },
    );

    // 10) 点击「下一步」进入「交付约定」
    const next2 = page.getByRole('button', { name: '下一步', exact: true }).first();
    await record(
      '核对 3600 米与人民币币种后点击「下一步」',
      next2,
      async el => { await el.click(); },
      { afterMs: 650 },
    );

    // 11) 向导第 3 步：选择「付款条件」
    const dueVal = await page.getByLabel('交期', { exact: true }).first().inputValue();
    meta.observed.defaultDue = dueVal;
    const termsSel = page.getByLabel('付款条件', { exact: true }).first();
    const termsVisual = termsSel.locator('..').first();
    await record(
      `选择付款条件「${PAYMENT_TERMS}」`,
      termsVisual,
      async () => { await termsSel.selectOption(PAYMENT_TERMS); },
      { value: PAYMENT_TERMS, scrollTop: true, afterMs: 400 },
    );

    // 12) 填写「主要交付地点」
    const destInput = page.getByLabel('主要交付地点', { exact: true }).first();
    await record(
      `填写主要交付地点「${DESTINATION}」`,
      destInput,
      async el => { await el.fill(DESTINATION); },
      { value: DESTINATION, afterMs: 400 },
    );

    // 13) 填写「规格与交付要求」
    const noteInput = page.getByLabel('规格与交付要求', { exact: true }).first();
    await record(
      '填写规格、先锋样色光与发票要求',
      noteInput,
      async el => { await el.fill(SPEC_NOTE); },
      { value: SPEC_NOTE, afterMs: 400 },
    );

    // 14) 点击「下一步」进入「确认提交」
    const next3 = page.getByRole('button', { name: '下一步', exact: true }).first();
    await record(
      '点击「下一步」核对全部采购条款',
      next3,
      async el => { await el.click(); },
      { afterMs: 650 },
    );

    // 15) 点击「保存为草稿」并等待 commands 接口返回 200
    meta.observed.step4Text = (await page.locator('main').innerText()).replace(/\s+/g, ' ').trim();
    const saveDraftBtn = page.getByRole('button', { name: '保存为草稿', exact: true }).first();
    const savePromise = page.waitForResponse(
      r => r.url().includes('/commands') && r.request().method() === 'POST',
      { timeout: 20000 },
    );
    await record(
      '核对汇总无误后点击「保存为草稿」',
      saveDraftBtn,
      async el => {
        await el.click();
        const resp = await savePromise;
        if (!resp.ok()) {
          throw new Error(`保存草稿接口失败 ${resp.status()}: ${(await resp.text().catch(() => '')).slice(0, 300)}`);
        }
      },
      { scrollTop: true, afterMs: 1200 },
    );

    const stAfterSave = await readWorkspaceState(page);
    const po = (stAfterSave.fulfillment?.purchases || []).find(p => p.orderId === order0.id && p.lineId);
    if (!po || po.state !== 'draft') {
      throw new Error('保存草稿失败：' + JSON.stringify({ poState: po?.state, count: (stAfterSave.fulfillment?.purchases || []).length }));
    }
    meta.observed.po = {
      id: po.id,
      code: po.code,
      state: po.state,
      kind: po.kind,
      quantity: po.quantity,
      unit: po.unit,
      price: po.price,
      currency: po.currency,
      due: po.due,
      terms: po.terms,
      destination: po.destination,
    };

    // 16) 在右侧预览抽屉点击「打开采购订单」进入详情页
    const openPoBtn = page.getByRole('button', { name: '打开采购订单', exact: true }).first();
    await openPoBtn.waitFor({ state: 'visible', timeout: 10000 });
    await record(
      `点击「打开采购订单」查看 ${po.code} 详情`,
      openPoBtn,
      async el => { await el.click(); },
      { afterMs: 850 },
    );

    // 17) 在采购详情点击「提交审批」
    meta.observed.poDetailBeforeSubmit = (await page.locator('main').innerText()).slice(0, 1200);
    const submitBtn = page.getByRole('button', { name: '提交审批', exact: true }).first();
    await submitBtn.waitFor({ state: 'visible', timeout: 10000 });
    const submitPromise = page.waitForResponse(
      r => r.url().includes('/commands') && r.request().method() === 'POST',
      { timeout: 20000 },
    );
    await record(
      `核对 ${po.code} 后点击「提交审批」交主管审核`,
      submitBtn,
      async el => {
        await el.click();
        const resp = await submitPromise;
        if (!resp.ok()) {
          throw new Error(`提交审批接口失败 ${resp.status()}: ${(await resp.text().catch(() => '')).slice(0, 300)}`);
        }
      },
      { scrollTop: true, afterMs: 1200 },
    );

    const stAfterSubmit = await readWorkspaceState(page);
    const poSubmitted = (stAfterSubmit.fulfillment?.purchases || []).find(p => p.id === po.id);
    if (poSubmitted?.state !== 'pending') {
      throw new Error('提交审批未进入 pending：' + JSON.stringify(poSubmitted?.state));
    }

    // 18) 切换部门主管周敏登录首页，打开「待我审批」审批该面料采购合同
    await switchLocalProfile(page, 'demo-reviewer');
    const homeApprovalsBtn = page.locator('[data-ai-guide="home.approvals"]').first();
    await record(
      '主管周敏从首页点击「待我审批」进入审批中心',
      homeApprovalsBtn,
      async el => { await el.click(); },
      { scrollTop: true, afterMs: 900 },
    );
    await waitAppReady(page);

    const poApprovalRow = page.locator('[aria-label="审批事项"] [role="row"], [aria-label="审批事项"] tr').filter({ hasText: po.code }).first();
    await poApprovalRow.waitFor({ state: 'visible', timeout: 15000 });
    await record(
      `主管点开 ${po.code} 核对面料成本与订单售价参考`,
      poApprovalRow,
      async el => { await el.click(); },
      { afterMs: 750 },
    );

    meta.observed.approvalDetailText = (await page.locator('[data-approval]').first().innerText()).slice(0, 1200);
    const noteArea = page.getByLabel('审批意见').first();
    await record(
      '主管填写审批意见',
      noteArea,
      async el => { await el.fill(APPROVE_NOTE); },
      { value: APPROVE_NOTE, afterMs: 400 },
    );

    // 21) 主管在「批准签字」手写框内签名
    const sigPad = page.locator('[data-approval] .mist-signature-pad').first();
    await sigPad.waitFor({ state: 'visible', timeout: 10000 });
    await record(
      '主管在「批准签字」区域手写签字',
      sigPad,
      async el => { await drawSignature(page, el); },
      { afterMs: 450 },
    );

    // 22) 主管点击底部蓝色主按钮「批准」完成审批（精确匹配避免命中快捷意见胶囊）
    const approveBtn = page.locator('[data-approval]').getByRole('button', { name: '批准', exact: true }).first();
    await record(
      `主管点击「批准」确认面料采购 ${po.code}`,
      approveBtn,
      async el => { await el.click(); },
      { afterMs: 1400 },
    );

    let poApproved = null;
    for (let i = 0; i < 15; i++) {
      const stCheck = await readWorkspaceState(page);
      const found = (stCheck.fulfillment?.purchases || []).find(p => p.id === po.id);
      if (found?.state === 'approved') {
        poApproved = found;
        break;
      }
      await page.waitForTimeout(400);
    }
    if (!poApproved) {
      const stAfterApprove = await readWorkspaceState(page);
      const cur = (stAfterApprove.fulfillment?.purchases || []).find(p => p.id === po.id);
      throw new Error('主管批准未落库：' + JSON.stringify({ state: cur?.state, approval: cur?.decision }));
    }
    meta.observed.poApproved = { code: poApproved.code, state: poApproved.state, decision: poApproved.decision };

    // result.webp：业务员顾言回到「采购管理 → 面料业务」列表，展示已批准的面料采购合同与订单 SO-F-26-001 关联状态
    await switchLocalProfile(page, 'demo-sales');
    await openNav(page, '订单履约', /^采购管理/);
    const fabricBizBtn = page.locator('main button').filter({ hasText: /^面料业务/ }).first();
    if (await fabricBizBtn.count()) {
      await fabricBizBtn.click();
      await page.waitForTimeout(700);
    }
    const finalRow = page.locator('main tr, main [role="row"]').filter({ hasText: po.code }).first();
    await finalRow.waitFor({ state: 'visible', timeout: 15000 });
    meta.observed.finalListRowText = (await finalRow.innerText()).replace(/\s+/g, ' ').trim();
    await scrollTopAll(page);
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
