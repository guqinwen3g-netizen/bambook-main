#!/usr/bin/env node
/**
 * Wave 59C-1 实景动画课独立采集脚本（1280×800 @2x Retina WebP，严格坐标夹紧）。
 *
 * 采集 5 节业务员 P0 核心基本功课程：
 *   1. product-archive-create  新建产品数字档案与规格维护
 *   2. dev-create-sample       建立开发案、发厂打样与登记返样
 *   3. quote-create-submit     新建报价单、录入条目并提交审批
 *   4. order-manual-create     手工新建销售订单（外贸与纯内销）
 *   5. procurement-receive     登记采购到货点收入库（前置静默准备 _prepare-procurement-receive）
 *
 * 用法：
 *   MANUAL_CAPTURE_BASE=http://127.0.0.1:3021 node scripts/manual-capture-w59c1.mjs all
 *   MANUAL_CAPTURE_BASE=http://127.0.0.1:3021 node scripts/manual-capture-w59c1.mjs product-archive-create
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    'playwright',
    path.join(fileURLToPath(new URL('..', import.meta.url)), 'node_modules', 'playwright'),
    path.join(process.cwd(), 'node_modules', 'playwright'),
  ].filter(Boolean);
  for (const mod of candidates) {
    try {
      return require(mod);
    } catch {}
  }
  throw new Error('无法加载 playwright，请设置 PLAYWRIGHT_MODULE 或在仓库安装 playwright。');
}

const { chromium } = loadPlaywright();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW_BASE = process.env.MANUAL_CAPTURE_BASE || 'http://127.0.0.1:3021';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(RAW_BASE)) {
  throw new Error('MANUAL_CAPTURE_BASE 只允许 http://127.0.0.1:<port>');
}
const BASE = RAW_BASE;
const VIEWPORT = { width: 1280, height: 800 };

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
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.mist-nav-group', { timeout: 15000 });
  await page.waitForTimeout(1800);
}

async function nav(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(300);
  }
  return page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true });
}

/** 将页面及内部 Mist 滚动容器复位到顶部，防止结果页抬头被裁切。 */
async function scrollAllTop(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
}

/** 将 Playwright boundingBox 夹紧到视口内，并拒绝越界或 0 宽高框。 */
function clampTarget(box, viewport, label) {
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`${label} boundingBox 无效：${JSON.stringify(box)}`);
  }
  const x = Math.max(0, Math.min(viewport.width - 1, Math.round(box.x)));
  const y = Math.max(0, Math.min(viewport.height - 1, Math.round(box.y)));
  const right = Math.max(x + 1, Math.min(viewport.width, Math.round(box.x + box.width)));
  const bottom = Math.max(y + 1, Math.min(viewport.height, Math.round(box.y + box.height)));
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0 || x + width > viewport.width || y + height > viewport.height) {
    throw new Error(`${label} 夹紧后目标框仍非法：${JSON.stringify({ x, y, width, height })}`);
  }
  return { x, y, width, height };
}

/** 截图并在浏览器内编码为 2x Retina WebP。 */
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
  fs.writeFileSync(file + '.webp', Buffer.from(webp, 'base64'));
}

/** 在 Mist 手写签字板（.mist-signature-pad）画一笔签字（用于静默准备步骤中主管审批采购合同）。 */
async function drawSignature(page, container) {
  const pad = container.locator('.mist-signature-pad').first();
  if (!(await pad.count())) return;
  await pad.scrollIntoViewIfNeeded();
  const box = await pad.boundingBox();
  if (!box) return;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.55);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.35, { steps: 6 });
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.62, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(300);
}

const RECEIVE_NOTE = '华盛毛纺首批来料 600 米点收合格，已入嘉兴面辅料仓，送货单与码单核对一致。';

const LESSONS = {
  /** 1. 新建产品数字档案与规格维护（业务员） */
  'product-archive-create': {
    steps: [
      { profile: 'demo-sales', target: p => nav(p, '订单履约', '数字档案'), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="products.create"]'), act: l => l.click() },
      { target: p => p.locator('main').getByLabel('公司产品编码', { exact: true }), act: l => l.fill('GA-2755'), value: 'GA-2755' },
      { target: p => p.locator('main').getByLabel('名称', { exact: true }), act: l => l.fill('春季精纺羊毛外套'), value: '春季精纺羊毛外套' },
      { target: p => p.locator('main').getByLabel('款号', { exact: true }), act: l => l.fill('SP-2755'), value: 'SP-2755' },
      { target: p => p.locator('main').getByRole('button', { name: '下一步', exact: true }), act: l => l.click() },
      { target: p => p.locator('main').getByLabel('规格', { exact: true }), act: l => l.fill('80%羊毛 20%羊绒，520g/m² 双面顺毛呢，常规单排扣廓形'), value: '80%羊毛 20%羊绒，520g/m² 双面顺毛呢，常规单排扣廓形' },
      { target: p => p.locator('main').getByRole('button', { name: '下一步', exact: true }), act: l => l.click() },
      { target: p => p.locator('main').getByLabel('成本单价', { exact: true }), act: l => l.fill('320.00'), value: '320.00' },
      { target: p => p.locator('main').getByLabel('参考价', { exact: true }), act: l => l.fill('480.00'), value: '480.00' },
      { target: p => p.locator('main').getByRole('button', { name: '下一步', exact: true }), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '确认保存', exact: true }), act: l => l.click() },
      { before: scrollAllTop, target: p => p.locator('main [role="row"]', { hasText: 'GA-2755' }).first(), act: l => l.click() },
    ],
    waitAfter: async p => {
      await p.locator('main').getByRole('button', { name: '打开产品档案' }).first().waitFor({ state: 'visible', timeout: 10000 });
      await scrollAllTop(p);
      await p.waitForTimeout(600);
    },
  },

  /** 2. 建立开发案、发厂打样与登记返样（业务员） */
  'dev-create-sample': {
    steps: [
      { profile: 'demo-sales', target: p => nav(p, '订单履约', '开发与寻样'), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="development.create"]'), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="dev-create.name"]'), act: l => l.fill('春季单排扣精纺大衣'), value: '春季单排扣精纺大衣' },
      { target: p => p.locator('[aria-label="客户要求类型"]').getByRole('radio', { name: /复刻/ }).first(), act: l => l.click() },
      { target: p => p.locator('main').getByLabel(/^客户款号/).first(), act: l => l.fill('CC-SP27-305'), value: 'CC-SP27-305' },
      { target: p => p.locator('[data-ai-guide="dev-create.next"]'), act: l => l.click() },
      { target: p => p.locator('main').getByLabel(/^面料/).first(), act: l => l.fill('80%羊毛 20%羊绒双面呢 520g/m²'), value: '80%羊毛 20%羊绒双面呢 520g/m²' },
      { target: p => p.locator('[data-ai-guide="dev-create.next"]'), act: l => l.click() },
      { target: p => p.locator('main').getByRole('checkbox', { name: /江南成衣/ }).first(), act: l => l.check({ force: true }) },
      { target: p => p.locator('main').getByLabel(/^目标日期/).first(), act: l => l.fill('2027-02-20'), value: '2027-02-20' },
      { target: p => p.locator('[data-ai-guide="dev-create.steps"]').getByRole('button', { name: /确认提交/ }), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="dev-create.submit"]'), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="dev-detail.sample"]'), act: l => l.click() },
      { target: p => p.getByRole('dialog').last().getByLabel(/^实物编号/).first(), act: l => l.fill('SMP-305-01'), value: 'SMP-305-01' },
      { target: p => p.getByRole('dialog').last().getByRole('button', { name: '保存返样', exact: true }), act: l => l.click() },
    ],
    waitAfter: async p => {
      await p.locator('main').getByText('SMP-305-01').first().waitFor({ state: 'visible', timeout: 10000 });
      await scrollAllTop(p);
      await p.waitForTimeout(600);
    },
  },

  /** 3. 新建报价单、录入条目并提交审批（业务员） */
  'quote-create-submit': {
    steps: [
      { profile: 'demo-sales', target: p => nav(p, '订单履约', '报价管理'), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '新建报价', exact: true }), act: l => l.click() },
      { target: p => p.locator('main').getByLabel('客户', { exact: true }), act: l => l.selectOption({ label: 'Cedar & Crown' }), value: 'Cedar & Crown' },
      { target: p => p.locator('[data-ai-guide="quotation-editor.next"]'), act: l => l.click() },
      { target: p => p.locator('main').getByLabel('条目1来源', { exact: true }), act: l => l.selectOption({ label: 'GA-2711 · 双面羊毛城市大衣' }), value: 'GA-2711 · 双面羊毛城市大衣' },
      { target: p => p.locator('main').getByLabel('条目1数量', { exact: true }), act: l => l.fill('500'), value: '500' },
      { target: p => p.locator('main').getByLabel('条目1单价', { exact: true }), act: l => l.fill('64.00'), value: '64.00' },
      { target: p => p.locator('[data-ai-guide="quotation-editor.next"]'), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '保存报价草稿', exact: true }), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '打开报价单', exact: true }), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="quotations.submit-approval"]'), act: l => l.click() },
    ],
    waitAfter: async p => {
      await p.locator('main').getByText('待业务审批').first().waitFor({ state: 'visible', timeout: 10000 });
      await scrollAllTop(p);
      await p.waitForTimeout(600);
    },
  },

  /** 4. 手工新建销售订单（外贸与纯内销）（业务员） */
  'order-manual-create': {
    steps: [
      { profile: 'demo-sales', target: p => nav(p, '订单履约', '订单管理'), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="orders.create"]'), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="order-source.manual"]'), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="order-create.trade-scope"]'), act: l => l.selectOption({ label: '外贸出口' }), value: '外贸出口' },
      { target: p => p.locator('[data-ai-guide="order-create.customer"]'), act: l => l.selectOption({ label: 'Cedar & Crown' }), value: 'Cedar & Crown' },
      { target: p => p.locator('[aria-label="常用季节快选"] button').first(), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="order-create.next"]'), act: l => l.click() },
      { target: p => p.locator('main').getByRole('textbox', { name: /^品名/ }).first(), act: l => l.fill('春季精纺羊毛外套'), value: '春季精纺羊毛外套' },
      { target: p => p.locator('main').getByLabel(/款号 \/ 品号/).first(), act: l => l.fill('SP-2701'), value: 'SP-2701' },
      { target: p => p.locator('main').getByLabel(/^数量/).first(), act: l => l.fill('300'), value: '300' },
      { target: p => p.locator('main').getByLabel(/^单价/).first(), act: l => l.fill('68.50'), value: '68.50' },
      { target: p => p.locator('[data-ai-guide="order-create.next"]'), act: l => l.click() },
      { target: p => p.locator('main input[type="date"]').first(), act: l => l.fill('2027-03-15'), value: '2027-03-15' },
      { target: p => p.locator('main').getByLabel(/^出运前累计收款/).first(), act: l => l.fill('100'), value: '100' },
      { target: p => p.locator('[data-ai-guide="order-create.next"]'), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="order-create.next"]'), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="orders-new.submit"]'), act: l => l.click() },
    ],
    waitAfter: async p => {
      await p.locator('main').getByText('春季精纺羊毛外套').first().waitFor({ state: 'visible', timeout: 10000 });
      await scrollAllTop(p);
      await p.waitForTimeout(700);
    },
  },

  /** 静默准备：把种子草稿 CG-F-2612-002 走完提交审批 → 批准 → 线下发出 → 供应商确认 */
  '_prepare-procurement-receive': {
    steps: [
      { profile: 'demo-buyer', target: p => nav(p, '订单履约', '采购管理'), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: /面料业务/ }).first(), act: l => l.click() },
      { target: p => p.locator('main [role="row"]', { hasText: 'CG-F-2612-002' }).first(), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '打开采购订单', exact: true }), act: l => l.click() },
      {
        target: p => p.locator('main').getByRole('button', { name: '提交审批', exact: true }).or(p.locator('main').getByText('等待审批').first()).first(),
        act: async l => {
          const text = await l.textContent();
          if (text?.includes('提交审批')) await l.click();
        },
      },
      // 主管批准（在采购详情里点批准承诺并手写签字）
      { profile: 'demo-reviewer', target: p => nav(p, '订单履约', '采购管理'), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: /面料业务/ }).first(), act: l => l.click() },
      { target: p => p.locator('main [role="row"]', { hasText: 'CG-F-2612-002' }).first(), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '打开采购订单', exact: true }), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '批准承诺', exact: true }), act: l => l.click() },
      {
        target: p => p.getByRole('dialog').last().getByLabel('审批意见', { exact: true }),
        act: async (l, p) => {
          await l.fill('价格与交期核对无误，批准采购并安排面料投产。');
          await drawSignature(p, p.getByRole('dialog').last());
        },
      },
      { target: p => p.getByRole('dialog').last().getByRole('button', { name: '批准', exact: true }), act: l => l.click() },
      // 业务员登记合同线下发出与供应商确认
      { profile: 'demo-buyer', target: p => nav(p, '订单履约', '采购管理'), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: /面料业务/ }).first(), act: l => l.click() },
      { target: p => p.locator('main [role="row"]', { hasText: 'CG-F-2612-002' }).first(), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '打开采购订单', exact: true }), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '登记合同线下发出', exact: true }), act: l => l.click() },
      { target: p => p.getByRole('dialog').last().getByLabel('发出方式与依据', { exact: true }), act: l => l.fill('邮件发送 CG-F-2612-002 采购单给华盛毛纺跟单确认。') },
      { target: p => p.getByRole('dialog').last().getByRole('button', { name: '登记发出', exact: true }), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '登记供应商确认', exact: true }), act: l => l.click() },
      { target: p => p.getByRole('dialog').last().getByLabel('供应商确认依据', { exact: true }), act: l => l.fill('华盛毛纺盖章回签，确认按要求交期分批交付。') },
      { target: p => p.getByRole('dialog').last().getByRole('button', { name: '登记确认', exact: true }), act: l => l.click() },
    ],
  },

  /** 5. 登记采购到货点收入库（业务员） */
  'procurement-receive': {
    steps: [
      { profile: 'demo-buyer', target: p => nav(p, '订单履约', '采购管理'), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: /面料业务/ }).first(), act: l => l.click() },
      { target: p => p.locator('main [role="row"]', { hasText: 'CG-F-2612-002' }).first(), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '打开采购订单', exact: true }), act: l => l.click() },
      { target: p => p.locator('main').getByRole('button', { name: '登记本次交付', exact: true }), act: l => l.click() },
      { target: p => p.getByRole('dialog').last().getByLabel('接收数量（米）', { exact: true }), act: l => l.fill('600'), value: '600' },
      { target: p => p.getByRole('dialog').last().getByLabel('入库仓库', { exact: true }), act: l => l.selectOption({ label: 'JX · 嘉兴面辅料仓' }), value: 'JX · 嘉兴面辅料仓' },
      { target: p => p.getByRole('dialog').last().getByLabel('点数与交接依据', { exact: true }), act: l => l.fill(RECEIVE_NOTE), value: RECEIVE_NOTE },
      { target: p => p.getByRole('dialog').last().getByRole('button', { name: '登记本次交付', exact: true }), act: l => l.click() },
    ],
    waitAfter: async p => {
      await p.locator('main').getByText(/600 \/ 1100/).first().waitFor({ state: 'visible', timeout: 10000 });
      await scrollAllTop(p);
      await p.waitForTimeout(700);
    },
  },
};

const ALL = [
  'product-archive-create',
  'dev-create-sample',
  'quote-create-submit',
  'order-manual-create',
  '_prepare-procurement-receive',
  'procurement-receive',
];

async function capture(browser, name) {
  const def = LESSONS[name];
  if (!def) throw new Error(`未知课程：${name}（可选 ${Object.keys(LESSONS).join(' / ')}）`);
  const setup = name.startsWith('_');
  const out = path.join(ROOT, 'wiki/assets/lessons', name);
  if (!setup) {
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
  }
  const page = await browser.newPage({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const frames = [];
  try {
    for (const [i, step] of def.steps.entries()) {
      if (step.profile) await session(page, step.profile);
      if (step.before) { await step.before(page); await page.waitForTimeout(300); }
      const target = await step.target(page);
      await target.waitFor({ state: 'visible', timeout: 12000 });
      await target.scrollIntoViewIfNeeded();
      await target.evaluate(el => {
        const r = el.getBoundingClientRect();
        if (r.top < 72 || r.bottom > innerHeight - 72) {
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
      });
      // 等待加载遮罩消失，确保点击中心命中控件本身或其关联 label。
      for (let t = 0; t < 40; t++) {
        const hitOk = await target.evaluate(el => {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const cx = Math.max(1, Math.min(innerWidth - 1, r.x + r.width / 2));
          const cy = Math.max(1, Math.min(innerHeight - 1, r.y + r.height / 2));
          const hit = document.elementFromPoint(cx, cy);
          return !!hit && (hit === el || el.contains(hit) || hit.contains(el) || !!hit.closest('label')?.contains(el));
        });
        if (hitOk) break;
        await page.waitForTimeout(250);
      }
      await page.mouse.move(0, 0);
      await page.waitForTimeout(450);
      const rawBox = await target.boundingBox();
      const box = clampTarget(rawBox, VIEWPORT, `${name} 第 ${i + 1} 步`);
      if (!setup) {
        const image = String(i + 1).padStart(2, '0');
        await shot(page, path.join(out, image));
        frames.push({
          image: image + '.webp',
          target: box,
          ...(step.value ? { value: step.value } : {}),
        });
      }
      await step.act(target, page);
      await page.waitForTimeout(1100);
    }
    if (def.waitAfter) await def.waitAfter(page);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(500);
    if (errors.length) throw new Error('页面脚本错误：' + errors.join('；'));
    if (!setup) {
      await shot(page, path.join(out, 'result'));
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
            },
          },
          null,
          2,
        ) + '\n',
      );
    }
    console.log(`✓ ${name}：${setup ? '准备步骤已完成' : `${frames.length} 步 + result.webp → ${path.relative(ROOT, out)}`}`);
  } finally {
    await page.close();
  }
}

const rawArgs = process.argv.slice(2);
const names = (rawArgs.length ? rawArgs : ['all']).flatMap(n => (n === 'all' ? ALL : [n]));
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM ||
  (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);

const browser = await chromium.launch(executablePath ? { executablePath } : {});
try {
  for (const name of names) {
    await capture(browser, name);
  }
} finally {
  await browser.close();
}
