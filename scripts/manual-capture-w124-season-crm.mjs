#!/usr/bin/env node
/**
 * Wave 124 实景互动动画课独立采集脚本（第 97 课 · 一课抵七课）：
 * season-crm — 【业务员/主管】展会线索转 CRM 与关系智库全生命周期管理
 *
 * 覆盖 wiki/matrix/coverage.json 中的 7 个未覆盖任务：
 *   - season-lead-to-crm     （/?view=seasons&section=shows：展会线索转入 CRM 客户并同时建立商机）
 *   - relation-profile       （/?view=relations：新建合作伙伴档案、编辑别名/备注、归档与恢复）
 *   - relation-contacts      （/?view=relations：添加联系人并设为主联系人）
 *   - relation-link-supplier （/?view=relations：客户档案关联供应商身份合并为双重身份）
 *   - relation-hold          （/?view=relations：主管解冻/重冻往来组织并保留时间线留痕）
 *   - relation-attachments   （/?view=relations：上传往来 PDF 附件并核查处理记录变更历史）
 *   - relation-handover      （/?view=relations：主管把客户及在手订单/商机移交给其他业务员）
 *
 * 严格遵循：
 *   - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800），并校验 1280×800 零横向溢出
 *   - 每步 target 来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 *   - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 *   - 强校验 res?.mode === 'local'（初始 GET 与每次 POST 切换身份双校验）
 *   - 视觉质量铁律：每步 actFn 的结果真实呈现在下一帧，不静默重置筛选或滚回顶部遮挡留痕
 *   - 真实正/反向 RBAC 断言（业务员无权冻结/交接 403 且按钮隐藏；QC/后勤/财务只读 403；管理员写档案 403）
 *   - checkFloatingOverlap 零重叠、blank 空白帧阻断、pageerror 零报错
 *   - 零本机用户路径、零内部英文权限码、仅使用模拟种子数据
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
const LESSON_DIR = 'season-crm';
const VIEWPORT = { width: 1440, height: 900 };

const SHOW_NAME = 'Première Vision Paris';
const LEAD_NAME = 'Clara Weiss';
const LEAD_COMPANY = 'Weiss & Söhne';
const PARTNER_NAME = '晴川面辅料';
const PARTNER_ALIAS = 'QINGCHUAN TEXTILE';
const PARTNER_ALIAS_UPDATED = '晴川面辅料、QINGCHUAN TEXTILE';
const PARTNER_NOTE = '样布与辅料协同伙伴';
const PARTNER_NOTE_UPDATED = '常用色卡与急单样布协调伙伴，优先当日响应';
const CONTACT_NAME = '陆明';
const CONTACT_ROLE = '渠道经理';
const CONTACT_EMAIL = 'luming@qingchuan-tex.cn';
const CONTACT_PHONE = '0575-8511 0298';
const ATTACHMENT_NAME = '晴川面辅料合作备忘录.pdf';
const DUAL_ORG_NAME = '云帆纺织';
const HOLD_TARGET_NAME = 'Maison Lune';
const HANDOVER_TARGET_NAME = 'Cedar & Crown';
const UNFREEZE_REASON = '首期尾款已由财务确认到账，解除新报价限制';
const REFREEZE_REASON = '剩余尾款仍待结清，暂维持授信管控';
const HANDOVER_REASON = '原业务调岗至新市场线，移交客户及其全部在手订单与商机';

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

function buildMinimalPdf(titleText) {
  const escaped = titleText.replace(/[()\\]/g, ch => '\\' + ch);
  const body = `BT /F1 14 Tf 48 720 Td (${escaped}) Tj ET`;
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(body, 'utf8')} >> stream\n${body}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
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

async function mustRun(page, command, label) {
  const ws = await readWorkspaceDetail(page);
  const res = await postCommandRaw(page, ws.id, ws.revision, command);
  if (res.status >= 400) {
    throw new Error(`${label} 失败: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body?.result || res.body?.receipt?.result || {};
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
  await page.waitForTimeout(220);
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

async function dialogFieldControl(dialog, labelText, selector = 'input, textarea, select') {
  const field = dialog.locator('.mist-field, label').filter({ hasText: labelText }).first();
  return field.locator(selector).first();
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
  await waitForHitTarget(target, !!options.skipScroll);
  await page.mouse.move(0, 0);
  await waitToastGone(page);
  await page.waitForTimeout(220);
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

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message || String(err)));

  const frames = [];
  const assertions = {};
  const pdfBuffer = buildMinimalPdf('Qingchuan Textile Cooperation Memo - Demo Attachment');

  try {
    // 0) 业务员顾言登录，检查种子并预置双身份待关联组织「云帆纺织」（既有独立供应商档案，又有新建客户档案）
    await switchLocalProfile(page, 'demo-sales', '/');
    const ws0 = await readWorkspaceDetail(page);
    const st0 = ws0.state;
    const show = st0.market.shows.find(x => x.name === SHOW_NAME);
    const lead = st0.market.leads.find(x => x.name === LEAD_NAME && x.company === LEAD_COMPANY);
    const holdRel = st0.market.relations.find(x => x.name === HOLD_TARGET_NAME);
    const cedarRel = st0.market.relations.find(x => x.name === HANDOVER_TARGET_NAME);
    if (!show) throw new Error(`未找到模拟展会 ${SHOW_NAME}`);
    if (!lead || lead.status === 'Converted') throw new Error(`未找到待转化的展会线索 ${LEAD_NAME}`);
    if (!holdRel || !holdRel.hold) throw new Error(`未找到预置冻结往来 ${HOLD_TARGET_NAME}`);
    if (!cedarRel || !cedarRel.customerId) throw new Error(`未找到预置客户 ${HANDOVER_TARGET_NAME}`);

    let dualSupplier = st0.market.suppliers.find(s => s.name === DUAL_ORG_NAME);
    if (!dualSupplier) {
      const supRes = await mustRun(page, {
        type: 'market.supplier.save',
        payload: {
          input: {
            name: DUAL_ORG_NAME,
            type: '面料贸易',
            country: '中国',
            address: '浙江杭州滨江区纺贸大厦 9 层',
            capabilities: '功能里布调货与小批快反供应',
            capacity: 30000,
            capacityUnit: '米/月',
            leadDays: 7,
            note: '同时采购我司外销尾单与供应国内里布',
            fileIds: [],
            handlerIds: {},
          },
        },
      }, '预置云帆纺织供应商档案');
      const wsTmp = await readWorkspaceDetail(page);
      dualSupplier = wsTmp.state.market.suppliers.find(s => s.id === supRes.id);
    }

    let dualCustomer = (await readWorkspaceDetail(page)).state.customers.find(c => c.name === DUAL_ORG_NAME);
    if (!dualCustomer) {
      const custRes = await mustRun(page, {
        type: 'market.customer.create',
        payload: {
          input: {
            name: DUAL_ORG_NAME,
            code: '',
            country: '中国',
            city: '杭州',
            industry: '面料贸易',
            ownerId: 'demo-sales',
            grade: '',
            currency: 'CNY',
            terms: '月结 30 天',
            incoterm: 'EXW',
            categories: '面料',
            since: '',
            creditLimit: 0,
          },
        },
      }, '预置云帆纺织客户档案');
      const wsTmp = await readWorkspaceDetail(page);
      dualCustomer = wsTmp.state.customers.find(c => c.id === custRes.id || c.id === custRes.customerId);
    }
    const wsSeed = await readWorkspaceDetail(page);
    const dualRelation = wsSeed.state.market.relations.find(r => r.customerId === dualCustomer.id);
    if (!dualRelation || !dualSupplier) throw new Error('未能定位待关联双重身份的云帆纺织档案');
    console.log(`[seed] show=${show.name} lead=${lead.name} dualSup=${dualSupplier.code} dualRel=${dualRelation.id} holdRel=${holdRel.name} cedarRel=${cedarRel.name}`);

    // 从业务员「我的工作」首页出发
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);

    let stepIdx = 1;

    // ===== Phase 1: 展会线索转入 CRM 并建立商机（season-lead-to-crm）=====
    await runStep(
      page, out, frames, stepIdx++,
      '打开左侧导航「季节性与趋势」',
      p => navItem(p, '客户与市场', '季节性与趋势'),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      '切换到「展会与线索」标签',
      p => p.getByRole('tab', { name: /展会与线索/ }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      `点开「${SHOW_NAME}」展会`,
      p => p.locator('table tbody tr, [role="row"]').filter({ hasText: SHOW_NAME }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      '点击「打开展会与线索」进入全屏详情',
      p => p.getByRole('button', { name: '打开展会与线索', exact: true }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      `在 ${LEAD_NAME} 线索下点击「转入 CRM」`,
      p => p.locator('[data-show-leads] [role="listitem"]').filter({ hasText: LEAD_NAME }).getByRole('button', { name: '转入 CRM', exact: true }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      '确认「转入 CRM」（同时新建客户与商机）',
      p => p.locator('[role="dialog"]').getByRole('button', { name: '转入 CRM', exact: true }).first(),
      t => t.click(),
      { skipScroll: true },
    );

    // ===== Phase 2: 关系智库建档、编辑、联系人、附件与变更历史、归档恢复（relation-profile / relation-contacts / relation-attachments）=====
    await runStep(
      page, out, frames, stepIdx++,
      '进入左侧导航「关系智库」',
      p => navItem(p, '客户与市场', '关系智库'),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      '点击右上角「建立关系档案」',
      p => p.getByRole('button', { name: '建立关系档案', exact: true }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      '选择关系类别为「合作伙伴」',
      async p => dialogFieldControl(p.locator('[role="dialog"]'), '关系类别', 'select'),
      async t => { await t.selectOption({ label: '合作伙伴' }); await t.page().waitForTimeout(200); },
      { value: '合作伙伴', skipScroll: true },
    );

    await runStep(
      page, out, frames, stepIdx++,
      `填写组织名称「${PARTNER_NAME}」并补全档案后保存`,
      async p => dialogFieldControl(p.locator('[role="dialog"]'), '组织名称', 'input'),
      async (_t, p) => {
        const dlg = p.locator('[role="dialog"]');
        await (await dialogFieldControl(dlg, '组织名称', 'input')).fill(PARTNER_NAME);
        const countrySel = await dialogFieldControl(dlg, '国家地区', 'input, select');
        const tag = await countrySel.evaluate(el => el.tagName.toLowerCase());
        if (tag === 'select') await countrySel.selectOption({ label: '中国' }).catch(() => {});
        else await countrySel.fill('中国');
        await (await dialogFieldControl(dlg, '地址', 'input')).fill('浙江绍兴柯桥轻纺城北二区 18 号');
        await (await dialogFieldControl(dlg, '别名', 'input')).fill(PARTNER_ALIAS);
        await (await dialogFieldControl(dlg, '偏好与备注', 'textarea')).fill(PARTNER_NOTE);
        await dlg.getByRole('button', { name: '保存', exact: true }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 15000 });
      },
      { value: PARTNER_NAME, skipScroll: true },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '点击「打开组织档案」进入全屏详情',
      p => p.getByRole('button', { name: '打开组织档案', exact: true }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      '点击「编辑档案」补充别名与备注',
      p => p.getByRole('button', { name: '编辑档案', exact: true }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      '更新别名与备注后点击「保存」',
      async p => dialogFieldControl(p.locator('[role="dialog"]'), '别名', 'input'),
      async (_t, p) => {
        const dlg = p.locator('[role="dialog"]');
        await (await dialogFieldControl(dlg, '别名', 'input')).fill(PARTNER_ALIAS_UPDATED);
        await (await dialogFieldControl(dlg, '偏好与备注', 'textarea')).fill(PARTNER_NOTE_UPDATED);
        await dlg.getByRole('button', { name: '保存', exact: true }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 15000 });
      },
      { value: PARTNER_ALIAS_UPDATED, skipScroll: true },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '在联系人区块点击「添加」',
      p => p.locator('section, .mist-detail-block, div').filter({ has: p.locator('h3, h4, .mist-detail-block-head, strong, span').filter({ hasText: /^联系人\s*·/ }) }).last().getByRole('button', { name: '添加', exact: true }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      `填写主联系人「${CONTACT_NAME}」并保存`,
      async p => dialogFieldControl(p.locator('[role="dialog"]'), '联系人姓名', 'input'),
      async (_t, p) => {
        const dlg = p.locator('[role="dialog"]');
        await (await dialogFieldControl(dlg, '联系人姓名', 'input')).fill(CONTACT_NAME);
        await (await dialogFieldControl(dlg, '岗位', 'input')).fill(CONTACT_ROLE);
        await (await dialogFieldControl(dlg, '邮箱', 'input')).fill(CONTACT_EMAIL);
        await (await dialogFieldControl(dlg, '电话', 'input')).fill(CONTACT_PHONE);
        const primaryCb = dlg.locator('label').filter({ hasText: '主联系人' }).locator('input[type="checkbox"]').first();
        if (!(await primaryCb.isChecked())) await primaryCb.check();
        await dlg.getByRole('button', { name: '保存', exact: true }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 15000 });
      },
      { value: CONTACT_NAME, skipScroll: true },
    );

    await runStep(
      page, out, frames, stepIdx++,
      `在附件区块上传「${ATTACHMENT_NAME}」`,
      p => p.locator('.mist-upload, [class*="upload"]').first(),
      async (_t, p) => {
        const fileInput = p.locator('input[type="file"]').first();
        await fileInput.setInputFiles({ name: ATTACHMENT_NAME, mimeType: 'application/pdf', buffer: pdfBuffer });
        await p.getByText(ATTACHMENT_NAME).first().waitFor({ state: 'visible', timeout: 15000 });
      },
    );

    // 确认处理记录已渲染（把附件与处理记录同时呈现）
    await page.getByText('保存联系人').first().scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(250);

    await runStep(
      page, out, frames, stepIdx++,
      '无在手业务时点击「归档」验证停用流程',
      p => p.getByRole('button', { name: '归档', exact: true }).first(),
      async (t, p) => {
        await t.click();
        const dlg = p.locator('[role="dialog"]');
        await dlg.waitFor({ state: 'visible', timeout: 10000 });
        await dlg.getByRole('button', { name: '归档', exact: true }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 15000 });
      },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '确认状态已归档后点击「恢复」',
      p => p.getByRole('button', { name: '恢复', exact: true }).first(),
      async (t, p) => {
        await t.click();
        const dlg = p.locator('[role="dialog"]');
        await dlg.waitFor({ state: 'visible', timeout: 10000 });
        await dlg.getByRole('button', { name: '恢复', exact: true }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 15000 });
      },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '核对恢复正常后点击「返回关系智库」',
      p => p.getByText('返回关系智库', { exact: true }).first(),
      t => t.click(),
    );

    // ===== Phase 3: 双重身份关联（relation-link-supplier）=====
    await page.goto(`${BASE}/?view=relations&id=${encodeURIComponent(dualRelation.id)}&detail=full`, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);

    await runStep(
      page, out, frames, stepIdx++,
      `在「${DUAL_ORG_NAME}」客户档案点击「关联供应商身份」`,
      p => p.getByRole('button', { name: '关联供应商身份', exact: true }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      `选择供应商「${dualSupplier.code} · ${DUAL_ORG_NAME}」并点击关联`,
      async p => dialogFieldControl(p.locator('[role="dialog"]'), '供应商', 'select'),
      async (t, p) => {
        await t.selectOption({ value: dualSupplier.id });
        const dlg = p.locator('[role="dialog"]');
        await dlg.getByRole('button', { name: '关联', exact: true }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 15000 });
      },
      { value: `${dualSupplier.code} · ${DUAL_ORG_NAME}`, skipScroll: true },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '核对「客户 + 供应商」双身份合并结果后返回列表',
      p => p.getByText('返回关系智库', { exact: true }).first(),
      t => t.click(),
    );

    // ===== 权限边界校验：业务员不可见冻结/解冻/交接且后端 403 =====
    const wsSales = await readWorkspaceDetail(page);
    assertions.sales_hold_403 = assertForbidden(
      await postCommandRaw(page, wsSales.id, wsSales.revision, { type: 'market.relation.hold', payload: { id: holdRel.id, frozen: false, reason: '越权测试' } }),
      '业务员无权解冻往来',
    );
    assertions.sales_handover_403 = assertForbidden(
      await postCommandRaw(page, wsSales.id, wsSales.revision, { type: 'handover.customer', payload: { customerId: cedarRel.customerId, toUserId: 'demo-buyer', reason: '越权测试', orderIds: [], opportunityIds: [] } }),
      '业务员无权交接客户',
    );

    await page.goto(`${BASE}/?view=relations&id=${encodeURIComponent(holdRel.id)}&detail=full`, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const salesCanSeeUnfreeze = await page.getByRole('button', { name: '解冻', exact: true }).isVisible().catch(() => false);
    if (salesCanSeeUnfreeze) throw new Error('RBAC 泄露：业务员不应看到「解冻」按钮');
    await page.goto(`${BASE}/?view=relations&id=${encodeURIComponent(cedarRel.id)}&detail=full`, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    const salesCanSeeHandover = await page.getByRole('button', { name: '在手业务交接', exact: true }).isVisible().catch(() => false);
    const salesCanSeeFreeze = await page.getByRole('button', { name: '冻结往来', exact: true }).isVisible().catch(() => false);
    if (salesCanSeeHandover || salesCanSeeFreeze) throw new Error('RBAC 泄露：业务员不应看到「冻结往来」或「在手业务交接」按钮');
    assertions.sales_admin_buttons_hidden = true;

    // ===== Phase 4: 部门主管周敏 — 往来解冻/重冻与客户在手业务交接（relation-hold / relation-handover）=====
    await switchLocalProfile(page, 'demo-reviewer', `/?view=relations&id=${encodeURIComponent(holdRel.id)}&detail=full`);

    await runStep(
      page, out, frames, stepIdx++,
      `主管打开「${HOLD_TARGET_NAME}」核查冻结原因并点击「解冻」`,
      p => p.getByRole('button', { name: '解冻', exact: true }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      '填写解冻说明并确认解冻',
      async p => dialogFieldControl(p.locator('[role="dialog"]'), '解冻说明', 'textarea'),
      async (t, p) => {
        await t.fill(UNFREEZE_REASON);
        const dlg = p.locator('[role="dialog"]');
        await dlg.getByRole('button', { name: '解冻', exact: true }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 15000 });
      },
      { value: UNFREEZE_REASON, skipScroll: true },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '点击「冻结往来」演示再次管控留痕',
      p => p.getByRole('button', { name: '冻结往来', exact: true }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      '填写冻结原因并确认冻结',
      async p => dialogFieldControl(p.locator('[role="dialog"]'), '冻结原因', 'textarea'),
      async (t, p) => {
        await t.fill(REFREEZE_REASON);
        const dlg = p.locator('[role="dialog"]');
        await dlg.getByRole('button', { name: '冻结', exact: true }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 15000 });
      },
      { value: REFREEZE_REASON, skipScroll: true },
    );

    await runStep(
      page, out, frames, stepIdx++,
      '核对冻结横幅与时间线留痕后返回关系智库',
      p => p.getByText('返回关系智库', { exact: true }).first(),
      t => t.click(),
    );

    // 跳转到 Cedar & Crown 演示在手业务交接
    await page.goto(`${BASE}/?view=relations&id=${encodeURIComponent(cedarRel.id)}&detail=full`, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);

    await runStep(
      page, out, frames, stepIdx++,
      `主管打开「${HANDOVER_TARGET_NAME}」点击「在手业务交接」`,
      p => p.getByRole('button', { name: '在手业务交接', exact: true }).first(),
      t => t.click(),
    );

    await runStep(
      page, out, frames, stepIdx++,
      '选择新负责人「沈禾」、填写交接原因并确认交接',
      async p => dialogFieldControl(p.locator('[role="dialog"]'), '新负责人', 'select'),
      async (t, p) => {
        const dlg = p.locator('[role="dialog"]');
        await t.selectOption({ value: 'demo-buyer' });
        await (await dialogFieldControl(dlg, '交接原因', 'textarea')).fill(HANDOVER_REASON);
        await dlg.getByRole('button', { name: '确认交接', exact: true }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 15000 });
      },
      { value: '沈禾', skipScroll: true },
    );

    // 最后一帧：保留顶部「客户负责人：沈禾」与商机负责人「沈禾」清晰可见
    await runStep(
      page, out, frames, stepIdx++,
      '核对客户负责人已更新为「沈禾」并定位到交接记录',
      p => p.locator('text=交接记录').first(),
      async (t) => {
        await t.evaluate(el => {
          const blk = el.closest('section, .mist-detail-block, div');
          if (blk) blk.scrollIntoView({ block: 'center', inline: 'nearest' });
        });
      },
      { skipScroll: false },
    );

    // result.webp：滚动到「交接记录（顾言 → 沈禾）」完整可见
    await page.locator('text=交接记录').first().evaluate(el => {
      const blk = el.closest('section, div') || el;
      blk.scrollIntoView({ block: 'center', inline: 'nearest' });
    }).catch(() => {});
    await waitToastGone(page);
    await page.waitForTimeout(300);
    await shot(page, path.join(out, 'result'));
    console.log('[result] result.webp captured with handover timeline result state');

    // 正向数据断言
    const wsFinal = await readWorkspaceDetail(page);
    const stF = wsFinal.state;
    const finalLead = stF.market.leads.find(x => x.id === lead.id);
    const finalPartner = stF.market.relations.find(x => x.name === PARTNER_NAME);
    const finalDual = stF.market.relations.find(x => x.id === dualRelation.id);
    const finalHold = stF.market.relations.find(x => x.id === holdRel.id);
    const finalCedar = stF.customers.find(x => x.id === cedarRel.customerId);
    if (!finalLead || finalLead.status !== 'Converted' || !finalLead.customerId) throw new Error('正向断言失败：展会线索未成功转入 CRM');
    if (!finalPartner || finalPartner.status !== 'active' || !finalPartner.note.includes(PARTNER_NOTE_UPDATED)) throw new Error('正向断言失败：合作伙伴档案编辑或恢复未生效');
    if (!finalPartner.contacts.some(c => c.name === CONTACT_NAME && c.primary)) throw new Error('正向断言失败：主联系人未保存');
    if (!(finalPartner.fileIds || []).length) throw new Error('正向断言失败：关系附件未关联');
    if (!finalDual || !finalDual.customerId || !finalDual.supplierId) throw new Error('正向断言失败：客户未关联供应商身份');
    if (!finalHold || !finalHold.hold || (finalHold.holdHistory || []).length < 3) throw new Error('正向断言失败：冻结/解冻往复记录缺失');
    if (!finalCedar || finalCedar.ownerId !== 'demo-buyer') throw new Error('正向断言失败：客户负责人未移交至沈禾');

    assertions.positive = {
      leadConvertedCustomerId: finalLead.customerId,
      leadOpportunityId: finalLead.opportunityId || '',
      partnerStatus: finalPartner.status,
      partnerContactPrimary: CONTACT_NAME,
      partnerAttachmentCount: finalPartner.fileIds.length,
      dualLinkedSupplierId: finalDual.supplierId,
      holdHistoryCount: finalHold.holdHistory.length,
      handoverNewOwner: finalCedar.owner,
    };

    // 1280×800 横向溢出校验
    await page.setViewportSize({ width: 1280, height: 800 });
    const overflow1280 = {};
    for (const [key, url] of [
      ['seasons_shows', `${BASE}/?view=seasons&section=shows`],
      ['relations_list', `${BASE}/?view=relations`],
      ['relations_detail', `${BASE}/?view=relations&id=${encodeURIComponent(cedarRel.id)}&detail=full`],
    ]) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      overflow1280[key] = ov;
      if (ov > 2) throw new Error(`1280×800 ${key} 存在横向溢出：${ov}px`);
    }
    assertions.overflow1280 = overflow1280;
    await page.setViewportSize(VIEWPORT);

    // 其他角色反向 RBAC 断言（QC / 后勤 / 财务 / 管理员）
    const saveProbe = { type: 'market.relation.save', payload: { input: { name: '越权测试', category: 'Partner', customerId: '', supplierId: '', country: '中国', address: '', aliases: [], note: '', fileIds: [] } } };
    const statusProbe = { type: 'market.relation.status', payload: { id: finalPartner.id, status: 'archived' } };
    const contactProbe = { type: 'market.contact.save', payload: { kind: 'relation', parentId: finalPartner.id, name: '越权人', role: '', email: '', phone: '', primary: false } };
    const linkProbe = { type: 'market.relation.linkSupplier', payload: { id: cedarRel.id, supplierId: dualSupplier.id } };
    const holdProbe = { type: 'market.relation.hold', payload: { id: finalHold.id, frozen: false, reason: '越权解冻' } };
    const attachProbe = { type: 'market.attachment.set', payload: { kind: 'relation', id: finalPartner.id, fileIds: [] } };
    const handoverProbe = { type: 'handover.customer', payload: { customerId: cedarRel.customerId, toUserId: 'demo-sales', reason: '越权交接', orderIds: [], opportunityIds: [] } };
    const convertProbe = { type: 'market.lead.convertToCrm', payload: { id: lead.id } };

    for (const [profileId, roleLabel, checkReadOnlyBanner] of [
      ['demo-qc', 'QC', true],
      ['demo-warehouse', '后勤单证', true],
      ['demo-finance', '财务', true],
      ['demo-admin', '管理员', true],
    ]) {
      await switchLocalProfile(page, profileId, '/?view=relations');
      const wsR = await readWorkspaceDetail(page);
      assertions[`${profileId}_save403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, saveProbe), `${roleLabel} 新建关系档案 403`);
      assertions[`${profileId}_status403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, statusProbe), `${roleLabel} 归档关系档案 403`);
      assertions[`${profileId}_contact403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, contactProbe), `${roleLabel} 维护联系人 403`);
      assertions[`${profileId}_link403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, linkProbe), `${roleLabel} 关联供应商 403`);
      assertions[`${profileId}_attach403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, attachProbe), `${roleLabel} 修改附件 403`);
      assertions[`${profileId}_convert403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, convertProbe), `${roleLabel} 线索转 CRM 403`);
      if (profileId !== 'demo-admin') {
        assertions[`${profileId}_hold403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, holdProbe), `${roleLabel} 解冻往来 403`);
        assertions[`${profileId}_handover403`] = assertForbidden(await postCommandRaw(page, wsR.id, wsR.revision, handoverProbe), `${roleLabel} 交接客户 403`);
      }
      if (checkReadOnlyBanner) {
        const hasCreate = await page.getByRole('button', { name: '建立关系档案', exact: true }).isVisible().catch(() => false);
        if (hasCreate) throw new Error(`RBAC 泄露：${roleLabel} 不应看到「建立关系档案」按钮`);
        assertions[`${profileId}_createHidden`] = true;
      }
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
            showName: SHOW_NAME,
            leadName: LEAD_NAME,
            partnerName: PARTNER_NAME,
            dualOrgName: DUAL_ORG_NAME,
            holdTargetName: HOLD_TARGET_NAME,
            handoverTargetName: HANDOVER_TARGET_NAME,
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
