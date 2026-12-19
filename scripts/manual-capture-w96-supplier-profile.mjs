#!/usr/bin/env node
/**
 * Wave 96 实景互动动画课独立采集脚本：
 * supplier-profile — 【业务员】建立供应商档案与资质证书
 *
 * 严格遵循：
 * - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 * - 仅连接 127.0.0.1 本地隔离采集栈（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 * - 严格按真实岗位账号操作：业务员（demo-sales · 顾言，持有 suppliers:write）
 * - 全部使用虚构演示数据：澄禾织造、林知远、OEKO-TEX Standard 100 示例 PDF
 */
import fs from 'node:fs';
import os from 'node:os';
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
const LESSON_DIR = 'supplier-profile';
const SUPPLIER_NAME = '澄禾织造';
const SUPPLIER_TYPE = '织造';
const SUPPLIER_COUNTRY = '中国';
const SUPPLIER_ADDRESS = '浙江绍兴柯桥区滨海工业园 18 号';
const SUPPLIER_CURRENCY = 'CNY';
const SUPPLIER_CAPABILITIES = '有机棉梭织 · 府绸 · 斜纹面料开发与大货织造';
const SUPPLIER_CAPACITY = '60000';
const SUPPLIER_UNIT = '米/月';
const SUPPLIER_LEAD_DAYS = '28';
const SUPPLIER_NOTE = '新开发面料供应商，待首单小样复核后评级';
const CONTACT_NAME = '林知远';
const CONTACT_ROLE = '生产厂长';
const CONTACT_EMAIL = 'lin@chenghe-mill.example';
const CONTACT_PHONE = '0575-8400 1928';
const CERT_NAME = 'OEKO-TEX Standard 100';
const CERT_NUMBER = 'TEST-OEKO-2026-8841';
const CERT_ISSUER = 'TESTEX';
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

/** 生成最小合法的纯 ASCII 示例 PDF（明确标注为虚构演示证书）。 */
function buildSampleCertificatePdf(validUntil) {
  const lines = [
    'FICTIONAL DEMO CERTIFICATE - NOT FOR REAL COMPLIANCE USE',
    'Standard: OEKO-TEX Standard 100',
    'Supplier: Chenghe Weaving Mill (Demo)',
    `Certificate No.: ${CERT_NUMBER}`,
    `Issuer: ${CERT_ISSUER} (Demo Sample)`,
    `Valid Until: ${validUntil}`,
  ];
  const streamLines = ['BT', '/F1 13 Tf', '56 760 Td'];
  for (let i = 0; i < lines.length; i++) {
    const escaped = lines[i].replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    if (i > 0) streamLines.push('0 -24 Td');
    streamLines.push(`(${escaped}) Tj`);
  }
  streamLines.push('ET');
  const stream = streamLines.join('\n');
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += obj + '\n';
  }
  const xrefOffset = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objs.length + 1}\n`;
  out += '0000000000 65535 f \n';
  for (let i = 1; i <= objs.length; i++) {
    out += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  out += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}

const COMMIT = softwareCommit();

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 });
  await page.waitForTimeout(500);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const hasMain = !!document.querySelector('main');
      return hasSkel || !hasMain;
    });
    if (!busy) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(300);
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

async function readWorkspace(page) {
  return page.evaluate(async () => {
    const list = await (await fetch('/api/mist/workspaces')).json();
    const ws = list.workspaces?.[0];
    if (!ws) throw new Error('未找到本地演示工作区');
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return detail.workspace || detail;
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

async function waitToastGone(page) {
  for (let i = 0; i < 20; i++) {
    const n = await page.locator('.mist-toast, [role="status"]').filter({ hasText: '已保存' }).count();
    if (n === 0) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(200);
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

function addDaysIso(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const tmpPdfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w96-supplier-cert-'));
  const pdfPath = path.join(tmpPdfDir, 'OEKO-TEX-Demo-Sample.pdf');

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
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    const sess = await page.evaluate(async () => (await fetch('/api/mist/session')).json());
    if (sess?.mode !== 'local') throw new Error(`拒绝录制：非 local 模式 (${JSON.stringify(sess?.mode)})`);

    // 业务日期（+20 天用于触发「认证 30 天内到期」提醒）
    const businessDate = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
    const certValidUntil = addDaysIso(businessDate, 20);
    meta.observed.businessDate = businessDate;
    meta.observed.certValidUntil = certValidUntil;
    fs.writeFileSync(pdfPath, buildSampleCertificatePdf(certValidUntil));

    // 1) 业务员顾言进入「客户与市场 → 供应商管理」
    await switchLocalProfile(page, 'demo-sales');
    await openNav(page, '客户与市场', /^供应商管理/);

    const createBtn = page.getByRole('button', { name: '新增供应商', exact: true }).first();
    await record(
      '点击「新增供应商」打开建档弹窗',
      createBtn,
      async el => { await el.click(); },
      { afterMs: 600, scrollTop: true },
    );

    const dialog = page.getByRole('dialog').first();
    await dialog.waitFor({ state: 'visible', timeout: 10000 });

    // 2) 填写供应商名称
    const nameInput = dialog.getByLabel('名称').first();
    await record(
      '填写供应商名称「澄禾织造」',
      nameInput,
      async el => { await el.fill(SUPPLIER_NAME); },
      { value: SUPPLIER_NAME, afterMs: 350 },
    );

    // 3) 选择供应商类型「织造」
    const typeSelect = dialog.getByLabel('供应商类型').first();
    await record(
      '选择供应商类型「织造」',
      typeSelect,
      async el => { await el.selectOption(SUPPLIER_TYPE); },
      { afterMs: 450 },
    );

    // 4) 填写实际生产地址（先填国别再聚焦地址，让截图清晰展示生产字段）
    const countryInput = dialog.getByLabel('国家地区').first();
    await countryInput.selectOption(SUPPLIER_COUNTRY);
    await page.waitForTimeout(200);
    const currencySelect = dialog.getByLabel('默认结算币种').first();
    await record(
      '选择默认结算币种「CNY 人民币」',
      currencySelect,
      async el => { await el.selectOption(SUPPLIER_CURRENCY); },
      { afterMs: 350 },
    );

    // 5) 填写实际生产地址
    const addressInput = dialog.getByLabel('实际生产地址').first();
    await record(
      '填写实际生产地址',
      addressInput,
      async el => { await el.fill(SUPPLIER_ADDRESS); },
      { value: SUPPLIER_ADDRESS, afterMs: 350 },
    );

    // 6) 填写工艺与生产能力
    const capInput = dialog.getByLabel('工艺与生产能力').first();
    await record(
      '填写工艺与生产能力',
      capInput,
      async el => { await el.fill(SUPPLIER_CAPABILITIES); },
      { value: SUPPLIER_CAPABILITIES, afterMs: 350 },
    );

    // 7) 填写月产能（并顺带填入产能单位米/月）
    const capacityInput = dialog.getByLabel('月产能').first();
    await record(
      '填写月产能「60000」',
      capacityInput,
      async el => {
        await el.fill(SUPPLIER_CAPACITY);
        await dialog.getByLabel('产能单位').first().selectOption(SUPPLIER_UNIT);
      },
      { value: SUPPLIER_CAPACITY, afterMs: 350 },
    );

    // 8) 填写通常交付周期（天）与备注
    const leadInput = dialog.getByLabel('通常交付周期（天）').first();
    await record(
      '填写通常交付周期「28」天',
      leadInput,
      async el => {
        await el.fill(SUPPLIER_LEAD_DAYS);
        await dialog.getByLabel('备注').first().fill(SUPPLIER_NOTE);
      },
      { value: SUPPLIER_LEAD_DAYS, afterMs: 350 },
    );

    // 9) 点击「保存」创建供应商档案
    const saveSupplierBtn = dialog.getByRole('button', { name: '保存', exact: true }).first();
    await record(
      '点击「保存」创建供应商档案',
      saveSupplierBtn,
      async el => { await el.click(); },
      { afterMs: 1000 },
    );

    let created = null;
    for (let i = 0; i < 15; i++) {
      const ws = await readWorkspace(page);
      created = (ws.state.market.suppliers || []).find(s => s.name === SUPPLIER_NAME);
      if (created) break;
      await page.waitForTimeout(300);
    }
    if (!created) throw new Error('新建供应商「澄禾织造」未落库');
    meta.observed.supplier = { id: created.id, code: created.code, name: created.name, type: created.type };
    console.log(`  → 已落库供应商：${created.code} · ${created.name}`);

    // 10) 打开「供应商档案」全屏页（方便完整展示与后续操作）
    await waitToastGone(page);
    const openFullBtn = page.getByRole('button', { name: '打开供应商档案', exact: true }).first();
    if (await openFullBtn.count()) {
      await record(
        '点击「打开供应商档案」进入完整详情页',
        openFullBtn,
        async el => { await el.click(); await waitAppReady(page); },
        { afterMs: 600 },
      );
    }

    // 11) 点击「登记认证」打开证书登记弹窗
    const certActionBtn = page.getByRole('button', { name: '登记认证', exact: true }).first();
    await record(
      '点击顶部「登记认证」',
      certActionBtn,
      async el => { await el.click(); },
      { afterMs: 500, scrollTop: true },
    );

    const certDialog = page.getByRole('dialog').first();
    await certDialog.waitFor({ state: 'visible', timeout: 10000 });

    // 12) 填写认证名称「OEKO-TEX Standard 100」与编号、发证机构
    const certNameInput = certDialog.getByLabel('认证名称').first();
    await record(
      '填写认证名称「OEKO-TEX Standard 100」',
      certNameInput,
      async el => {
        await el.selectOption(CERT_NAME);
        await certDialog.getByLabel('证书编号').first().fill(CERT_NUMBER);
        await certDialog.getByLabel('发证机构').first().fill(CERT_ISSUER);
      },
      { value: CERT_NAME, afterMs: 350 },
    );

    // 13) 设置有效期至（业务日期 +20 天，演示 30 天内到期提醒）
    const validUntilInput = certDialog.getByLabel('有效期至').first();
    await record(
      `填写有效期至 ${certValidUntil}（触发 30 天内到期提醒）`,
      validUntilInput,
      async el => { await el.fill(certValidUntil); },
      { value: certValidUntil, afterMs: 350 },
    );

    // 14) 上传虚构示例 PDF 证书扫描件
    const uploadZone = certDialog.locator('.mist-upload').first();
    const fileInput = certDialog.locator('input[type="file"]').first();
    await record(
      '上传 OEKO-TEX 示例证书 PDF 扫描件',
      uploadZone,
      async () => {
        await fileInput.setInputFiles(pdfPath);
        await certDialog.getByText('OEKO-TEX-Demo-Sample.pdf').first().waitFor({ state: 'visible', timeout: 15000 });
      },
      { afterMs: 600 },
    );

    // 15) 点击「保存」完成资质证书登记
    const saveCertBtn = certDialog.getByRole('button', { name: '保存', exact: true }).first();
    await record(
      '点击「保存」登记资质证书',
      saveCertBtn,
      async el => { await el.click(); },
      { afterMs: 1000 },
    );

    // 核验证书与附件落库
    let certSaved = null;
    for (let i = 0; i < 15; i++) {
      const ws = await readWorkspace(page);
      const sp = (ws.state.market.suppliers || []).find(s => s.id === created.id);
      if (sp?.certificates?.length) {
        certSaved = sp.certificates[0];
        break;
      }
      await page.waitForTimeout(300);
    }
    if (!certSaved || !certSaved.fileIds?.length) {
      throw new Error('证书或 PDF 附件未落库：' + JSON.stringify(certSaved));
    }
    meta.observed.certificate = {
      name: certSaved.name,
      number: certSaved.number,
      issuer: certSaved.issuer,
      validUntil: certSaved.validUntil,
      fileCount: certSaved.fileIds.length,
    };

    // 16) 添加主联系人：点击「联系人」右上角「添加」
    await waitToastGone(page);
    const addContactBtn = page.locator('[data-supplier-detail]').locator('button').filter({ hasText: /^添加$/ }).first();
    await record(
      '点击「联系人 → 添加」登记主联系人',
      addContactBtn,
      async el => { await el.click(); },
      { afterMs: 500 },
    );

    const contactDialog = page.getByRole('dialog').first();
    await contactDialog.waitFor({ state: 'visible', timeout: 10000 });

    // 17) 填写联系人信息（姓名、岗位、邮箱、电话，主联系人已默认勾选）
    const contactNameInput = contactDialog.getByLabel('联系人姓名').first();
    await record(
      '填写主联系人信息「林知远」',
      contactNameInput,
      async el => {
        await el.fill(CONTACT_NAME);
        await contactDialog.getByLabel('岗位').first().fill(CONTACT_ROLE);
        await contactDialog.getByLabel('邮箱').first().fill(CONTACT_EMAIL);
        await contactDialog.getByLabel('电话').first().fill(CONTACT_PHONE);
      },
      { value: CONTACT_NAME, afterMs: 350 },
    );

    // 18) 保存联系人
    const saveContactBtn = contactDialog.getByRole('button', { name: '保存', exact: true }).first();
    await record(
      '点击「保存」完成主联系人登记',
      saveContactBtn,
      async el => { await el.click(); },
      { afterMs: 1000 },
    );

    // 核验联系人落库
    let contactSaved = null;
    for (let i = 0; i < 15; i++) {
      const ws = await readWorkspace(page);
      const sp = (ws.state.market.suppliers || []).find(s => s.id === created.id);
      if (sp?.contacts?.length) {
        contactSaved = sp.contacts[0];
        break;
      }
      await page.waitForTimeout(300);
    }
    if (!contactSaved) throw new Error('联系人未落库');
    meta.observed.contact = {
      name: contactSaved.name,
      role: contactSaved.role,
      primary: contactSaved.primary,
    };

    // 检查收款账户权限边界（业务员无 invoices:write，不显示「登记」按钮）
    const detailText = await page.locator('[data-supplier-detail]').innerText();
    meta.observed.hasBankSection = detailText.includes('收款账户');
    meta.observed.bankRegisterBtnCountForSales = await page.locator('[data-supplier-detail]').locator('div, section').filter({ hasText: /^收款账户/ }).locator('button', { hasText: '登记' }).count();
    meta.observed.hasExpiryReminder = /30 天内到期|天后到期/.test(detailText);
    meta.observed.hasCertFile = detailText.includes('OEKO-TEX-Demo-Sample.pdf');

    // 额外保存一张滚动至认证+联系人的对照检查图到临时目录（不入库）
    await waitToastGone(page);
    const certSection = page.locator('[data-supplier-certs]').first();
    if (await certSection.count()) {
      await certSection.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(tmpPdfDir, 'detail-certs-check.png') });
      meta.observed.certCheckPng = path.join(tmpPdfDir, 'detail-certs-check.png');
    }

    // 19) 回到详情顶部核对状态标签、认证 30 天内到期提醒与主联系人后返回列表
    await scrollTopAll(page);
    const backBtn = page.getByRole('button', { name: '返回供应商管理' }).first();
    await record(
      '核对详情顶部提醒与主联系人后点击「返回供应商管理」',
      backBtn,
      async el => { await el.click(); await waitAppReady(page); },
      { afterMs: 600, scrollTop: true },
    );

    // 20) 在列表点击「澄禾织造」打开汇总预览（确认列表中展示认证 20 天后到期提醒）
    const newRow = page.locator('main tr, main [role="row"]').filter({ hasText: SUPPLIER_NAME }).first();
    await newRow.waitFor({ state: 'visible', timeout: 10000 });
    meta.observed.listRowText = (await newRow.innerText()).replace(/\s+/g, ' ').trim();
    await record(
      '在供应商列表点击「澄禾织造」查看汇总预览',
      newRow,
      async el => { await el.click(); },
      { afterMs: 500 },
    );

    // result.webp：列表 + 右侧「澄禾织造」汇总卡片（完整呈现合作中、认证 1 项、主联系人与 30 天内到期提醒）
    await scrollTopAll(page);
    await waitToastGone(page);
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
