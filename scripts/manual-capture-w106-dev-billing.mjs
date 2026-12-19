#!/usr/bin/env node
/**
 * Wave 106 实景互动动画课独立采集脚本：
 * dev-billing — 【业务员/财务】开发费用与打样费请款
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实角色账号操作：
 *     1) 服装部业务员顾言（demo-sales，具备 products:write）：登记制作费、添加客户收费并开具开发发票
 *     2) 财务林舒（demo-finance，具备 invoices:write）：在财务管理确认开发费应收（职责分离 SoD）
 * - 全部使用内置虚构演示数据（DEV-G-2026-021 炭灰细格轻结构 Blazer · 江南成衣 · Cedar & Crown）
 * - 浮标重叠严格阻断（checkFloatingOverlap 命中即抛错）
 * - pageerror 严格阻断（errors 非空即抛错）
 * - 零硬编码本机用户目录路径；发票原件 PDF 在内存中合成虚构内容上传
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
const LESSON_DIR = 'dev-billing';
const TARGET_DEV_CODE = 'DEV-G-2026-021';
const TARGET_DEV_NAME = '炭灰细格轻结构 Blazer';
const TARGET_SAMPLE_CODE = 'SMP-2612-003';
const MAKING_FEE_AMOUNT = '320';
const MAKING_FEE_CURRENCY = 'CNY';
const CHARGE_DESC = '打样费（炭灰细格 Blazer R2-A-2）';
const CHARGE_AMOUNT = '150';
const CHARGE_CURRENCY = 'USD';
const CHARGE_EVIDENCE = '客户邮件确认承担本轮开发打样费 150 USD';
const INVOICE_DUE = '2027-01-20';
const INVOICE_FILE_NAME = 'DI-2026-0001-sample-invoice.pdf';
const VIEWPORT = { width: 1440, height: 900 };
const APP_SOURCES = [
  'dev-ui-preview/mist-atelier/app',
  'components',
  'styles',
  'services',
  'server/src',
  'types.ts',
];

function buildSyntheticPdfBuffer(lines) {
  const esc = s => String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const textOps = lines
    .map((line, i) => `BT /F1 12 Tf 50 ${760 - i * 20} Td (${esc(line)}) Tj ET`)
    .join('\n');
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 595 842] /Contents 5 0 R >> endobj\n',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
    `5 0 obj << /Length ${Buffer.byteLength(textOps, 'utf8')} >> stream\n${textOps}\nendstream endobj\n`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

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
    const salesSess = await session(page, 'demo-sales');
    if (!salesSess.user?.permissions?.includes('products:write') && !salesSess.user?.permissions?.includes('*')) {
      throw new Error('demo-sales 缺少 products:write 权限');
    }

    // 前置核查：确认干净本地演示数据（DEV-G-2026-021 无制作费、无客户收费、无开发发票）
    const stBefore = await readWorkspaceState(page);
    if (!stBefore) throw new Error('未能读取本地演示工作区');
    const devBefore = (stBefore.devs || []).find(d => d.code === TARGET_DEV_CODE);
    if (!devBefore || devBefore.name !== TARGET_DEV_NAME) {
      throw new Error(`未找到目标演示开发案「${TARGET_DEV_CODE} ${TARGET_DEV_NAME}」`);
    }
    if ((devBefore.billing?.makingFees || []).length || (devBefore.billing?.charges || []).length || (devBefore.billing?.invoices || []).length) {
      throw new Error(`演示数据不干净：期望 ${TARGET_DEV_CODE} 无已登记费用/收费/发票`);
    }
    if ((stBefore.invoices || []).some(inv => inv.devId === devBefore.id)) {
      throw new Error(`演示数据不干净：期望 ${TARGET_DEV_CODE} 尚无关联开发发票`);
    }
    const sampleBefore = (stBefore.fulfillment?.samples || []).find(s => s.code === TARGET_SAMPLE_CODE && s.source?.devId === devBefore.id);
    if (!sampleBefore) {
      throw new Error(`未找到目标实物「${TARGET_SAMPLE_CODE}」`);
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

    await ensureNavGroupExpanded(page, '订单履约');

    // 1. 点击左侧「开发与寻样」
    await captureStep('点击「开发与寻样」', p => p.locator('[data-ai-guide="nav.development"]'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('main h1').filter({ hasText: '开发与寻样' }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 2. 在「成衣开发」列表选中「炭灰细格轻结构 Blazer」
    await captureStep('选中「炭灰细格轻结构 Blazer」行', p => p.locator('main .mist-tr').filter({ hasText: TARGET_DEV_NAME }).first(), async (l, p) => {
      await l.click();
      await p.getByRole('button', { name: '打开开发案', exact: true }).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 3. 点击右侧预览「打开开发案」
    await captureStep('点击「打开开发案」', p => p.getByRole('button', { name: '打开开发案', exact: true }), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.locator('[data-dev-billing]').waitFor({ state: 'visible', timeout: 8000 });
    });

    const billingCard = p => p.locator('[data-dev-billing]');

    // 4. 在「开发费用」卡片展开「本案支出」
    await captureStep('展开「本案支出」', p => billingCard(p).getByRole('button', { name: '本案支出', exact: true }), async (l, p) => {
      await l.click();
      await billingCard(p).getByText(TARGET_SAMPLE_CODE).waitFor({ state: 'visible', timeout: 8000 });
    });

    // 5. 在 SMP-2612-003 行点击「登记制作费」
    await captureStep('点击「登记制作费」', p => billingCard(p).locator('.mist-row').filter({ hasText: TARGET_SAMPLE_CODE }).getByRole('button', { name: '登记制作费', exact: true }), async (l, p) => {
      await l.click();
      await p.locator('[role="dialog"]').filter({ hasText: '登记制作费' }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    const makingDlg = p => p.locator('[role="dialog"]').filter({ hasText: '登记制作费' }).first();

    // 6. 填写制作费金额「320」
    await captureStep('填写制作费金额 320', p => makingDlg(p).locator('input[aria-label="金额"]'), async (l, p) => {
      await l.fill(MAKING_FEE_AMOUNT);
      await p.waitForTimeout(200);
    }, MAKING_FEE_AMOUNT);

    // 7. 点击「保存」登记制作费
    await captureStep('保存制作费', p => makingDlg(p).getByRole('button', { name: '保存', exact: true }), async (l, p) => {
      await l.click();
      await makingDlg(p).waitFor({ state: 'hidden', timeout: 10000 });
      await billingCard(p).getByText('320.00 CNY').first().waitFor({ state: 'visible', timeout: 10000 });
      await waitToastGone(p);
    });

    // 8. 在「客户收费」区域点击「添加收费项」
    await captureStep('点击「添加收费项」', p => billingCard(p).getByRole('button', { name: '添加收费项', exact: true }), async (l, p) => {
      await l.click();
      await p.locator('[role="dialog"]').filter({ hasText: '添加客户收费' }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    const chargeDlg = p => p.locator('[role="dialog"]').filter({ hasText: '添加客户收费' }).first();

    // 9. 填写「收费内容」
    await captureStep('填写收费内容', p => chargeDlg(p).locator('input[aria-label="收费内容"]'), async (l, p) => {
      await l.fill(CHARGE_DESC);
      await p.waitForTimeout(200);
    }, CHARGE_DESC);

    // 10. 填写「金额」150（默认币种 USD）
    await captureStep('填写客户收费金额 150', p => chargeDlg(p).locator('input[aria-label="金额"]'), async (l, p) => {
      await l.fill(CHARGE_AMOUNT);
      await p.waitForTimeout(200);
    }, CHARGE_AMOUNT);

    // 11. 填写「收费约定依据」
    await captureStep('填写收费约定依据', p => chargeDlg(p).locator('textarea[aria-label="收费约定依据"]'), async (l, p) => {
      await l.fill(CHARGE_EVIDENCE);
      await p.waitForTimeout(200);
    }, CHARGE_EVIDENCE);

    // 12. 保存客户收费项（development.charge.add）
    await captureStep('保存客户收费项', p => chargeDlg(p).getByRole('button', { name: '保存', exact: true }), async (l, p) => {
      await l.click();
      await chargeDlg(p).waitFor({ state: 'hidden', timeout: 10000 });
      await billingCard(p).getByText(CHARGE_DESC).waitFor({ state: 'visible', timeout: 10000 });
      await waitToastGone(p);
    });

    // 13. 勾选未开票收费项
    await captureStep('勾选未开票收费项', p => billingCard(p).locator('label').filter({ hasText: CHARGE_DESC }).first(), async (l, p) => {
      await l.click();
      await p.waitForTimeout(200);
    });

    // 14. 点击「开具发票」
    await captureStep('点击「开具发票」', p => billingCard(p).getByRole('button', { name: '开具发票', exact: true }), async (l, p) => {
      await l.click();
      await p.locator('[role="dialog"]').filter({ hasText: '开具开发发票' }).first().waitFor({ state: 'visible', timeout: 8000 });
    });

    const invoiceDlg = p => p.locator('[role="dialog"]').filter({ hasText: '开具开发发票' }).first();
    const expectedInvoiceCode = await invoiceDlg(page).locator('input[aria-label="发票编号"]').inputValue();
    if (!expectedInvoiceCode || !expectedInvoiceCode.startsWith('DI-')) {
      throw new Error(`开发发票自动编号异常：${expectedInvoiceCode}`);
    }

    // 15. 填写「到期日」
    await captureStep('填写到期日', p => invoiceDlg(p).locator('input[aria-label="到期日"]'), async (l, p) => {
      await l.fill(INVOICE_DUE);
      await p.waitForTimeout(200);
    }, INVOICE_DUE);

    // 16. 上传「发票原件」PDF（内存中合成纯虚构演示发票）
    const pdfBuf = buildSyntheticPdfBuffer([
      'Bambook Demo Development Invoice',
      `Invoice No: ${expectedInvoiceCode}`,
      `Dev Case: ${TARGET_DEV_CODE}`,
      'Customer: Cedar & Crown',
      `Amount: ${CHARGE_AMOUNT}.00 ${CHARGE_CURRENCY}`,
      `Due Date: ${INVOICE_DUE}`,
      'Note: Synthetic sample invoice for manual capture.',
    ]);
    await captureStep('上传发票原件 PDF', p => invoiceDlg(p).locator('.mist-field').filter({ hasText: '发票原件' }).locator('.mist-upload, label, button').first(), async (_l, p) => {
      await invoiceDlg(p).locator('input[type="file"]').setInputFiles({
        name: INVOICE_FILE_NAME,
        mimeType: 'application/pdf',
        buffer: pdfBuf,
      });
      await invoiceDlg(p).getByText(INVOICE_FILE_NAME).waitFor({ state: 'visible', timeout: 10000 });
      await p.waitForTimeout(400);
    }, INVOICE_FILE_NAME);

    // 17. 点击「确认开票」（development.billing.issue）
    await captureStep('点击「确认开票」', p => invoiceDlg(p).getByRole('button', { name: '确认开票', exact: true }), async (l, p) => {
      await l.click();
      await invoiceDlg(p).waitFor({ state: 'hidden', timeout: 10000 });
      await billingCard(p).getByText(expectedInvoiceCode).waitFor({ state: 'visible', timeout: 10000 });
      await billingCard(p).getByText('待财务确认').first().waitFor({ state: 'visible', timeout: 10000 });
      await waitToastGone(p);
    });

    // 切换财务林舒账号（职责分离：业务开票，财务确认应收）
    const finSess = await session(page, 'demo-finance');
    if (!finSess.user?.permissions?.includes('invoices:write') && !finSess.user?.permissions?.includes('*')) {
      throw new Error('demo-finance 缺少 invoices:write 权限');
    }

    await ensureNavGroupExpanded(page, '财务与成本');

    // 18. 财务林舒点击左侧「财务管理」
    await captureStep('财务进入「财务管理」', p => p.locator('[data-ai-guide="nav.payment-vouchers"]'), async (l, p) => {
      await l.click();
      await waitAppReady(p);
      await p.getByText('开发发票待确认').waitFor({ state: 'visible', timeout: 10000 });
    });

    // 19. 在「开发发票待确认」卡片点击「确认应收」（finance.receivable.confirm）
    await captureStep('财务点击「确认应收」', p => p.locator('.mist-row').filter({ hasText: expectedInvoiceCode }).getByRole('button', { name: '确认应收', exact: true }), async (l, p) => {
      await l.click();
      await p.locator('.mist-row').filter({ hasText: expectedInvoiceCode }).getByRole('button', { name: '确认应收', exact: true }).waitFor({ state: 'hidden', timeout: 10000 });
      await waitToastGone(p);
    });

    // 返回开发案详情页截取 result.webp：清晰展示已登记制作费 320 CNY、已开票客户收费 150 USD 与已确认应收（待收款）DI-2026-0001
    const finDevSess = await session(page, 'demo-sales');
    if (finDevSess?.mode !== 'local') throw new Error('本地会话异常');
    await ensureNavGroupExpanded(page, '订单履约');
    await page.locator('[data-ai-guide="nav.development"]').click();
    await waitAppReady(page);
    await page.locator('main .mist-tr').filter({ hasText: TARGET_DEV_NAME }).first().click();
    await page.getByRole('button', { name: '打开开发案', exact: true }).click();
    await waitAppReady(page);
    await billingCard(page).waitFor({ state: 'visible', timeout: 10000 });
    await billingCard(page).getByRole('button', { name: '本案支出', exact: true }).click();
    await billingCard(page).getByText('320.00 CNY').first().waitFor({ state: 'visible', timeout: 10000 });
    await billingCard(page).getByText(expectedInvoiceCode).waitFor({ state: 'visible', timeout: 10000 });
    await billingCard(page).getByText('待收款').first().waitFor({ state: 'visible', timeout: 10000 });

    const layout = await page.evaluate(() => {
      const card = document.querySelector('[data-dev-billing]');
      if (card) card.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = card?.getBoundingClientRect();
      return r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) } : null;
    });
    console.log('RESULT LAYOUT:', JSON.stringify(layout));

    await page.mouse.move(0, 0);
    await waitToastGone(page);
    await page.waitForTimeout(450);
    await shot(page, path.join(out, 'result'));

    // 后端状态断言闭环
    const stAfter = await readWorkspaceState(page);
    const devAfter = (stAfter.devs || []).find(d => d.code === TARGET_DEV_CODE);
    const makingAfter = (devAfter.billing?.makingFees || []).find(f => f.sampleId === sampleBefore.id);
    if (!makingAfter || makingAfter.amount !== 320 || makingAfter.currency !== MAKING_FEE_CURRENCY) {
      throw new Error(`制作费断言失败：${JSON.stringify(makingAfter)}`);
    }
    const chargeAfter = (devAfter.billing?.charges || []).find(c => !c.voided && c.description === CHARGE_DESC);
    if (!chargeAfter || chargeAfter.amount !== 150 || chargeAfter.currency !== CHARGE_CURRENCY) {
      throw new Error(`客户收费项断言失败：${JSON.stringify(chargeAfter)}`);
    }
    const invoiceAfter = (stAfter.invoices || []).find(inv => inv.devId === devAfter.id && inv.code === expectedInvoiceCode);
    if (!invoiceAfter || invoiceAfter.amount !== 150 || invoiceAfter.currency !== CHARGE_CURRENCY || invoiceAfter.financeStatus !== 'confirmed' || invoiceAfter.open !== 150) {
      throw new Error(`开发发票应收确认断言失败：${JSON.stringify(invoiceAfter)}`);
    }
    const invRec = (devAfter.billing?.invoices || []).find(r => r.invoiceId === invoiceAfter.id);
    if (!invRec || !invRec.fileIds?.length) {
      throw new Error(`开发发票原件附件断言失败：${JSON.stringify(invRec)}`);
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
      throw new Error(`${LESSON_DIR} 捕获到 pageerror（阻断）：\n${errors.join('\n')}`);
    }
    console.log(`ok ${LESSON_DIR}（${frames.length} 步 + result，commit ${COMMIT.slice(0, 8)}）`);
    console.log('SUMMARY:', JSON.stringify({
      dev: `${TARGET_DEV_CODE} ${TARGET_DEV_NAME}`,
      sample: TARGET_SAMPLE_CODE,
      makingFee: `${makingAfter.amount.toFixed(2)} ${makingAfter.currency}`,
      charge: `${chargeAfter.description} (${chargeAfter.amount.toFixed(2)} ${chargeAfter.currency})`,
      invoice: invoiceAfter.code,
      due: INVOICE_DUE,
      financeStatus: invoiceAfter.financeStatus,
      open: invoiceAfter.open,
      fileCount: invRec.fileIds.length,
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
