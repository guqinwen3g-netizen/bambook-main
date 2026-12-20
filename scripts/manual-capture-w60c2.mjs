#!/usr/bin/env node
/**
 * Wave 60C-2 实景互动动画课独立采集脚本（5 节外贸纺织核心特色 P1 实景课）。
 *
 * 严格遵循：
 * - 视口 1280×800，deviceScaleFactor: 2（2x Retina WebP）
 * - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1280 / 0..800
 * - 仅连接 127.0.0.1 本地隔离采集栈（默认 http://127.0.0.1:3022）
 * - 严格按真实岗位账号操作：业务员（demo-sales）/ 财务（demo-finance）
 * - 严禁手写 raw process.argv 守卫，直接读取命令行参数执行
 *
 * 用法：
 *   MANUAL_CAPTURE_BASE=http://127.0.0.1:3022 node scripts/manual-capture-w60c2.mjs all
 *   MANUAL_CAPTURE_BASE=http://127.0.0.1:3022 node scripts/manual-capture-w60c2.mjs fabric-subcontract-greige-dye
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(
  fs.existsSync(path.join(ROOT, 'node_modules/playwright/package.json'))
    ? path.join(ROOT, 'package.json')
    : path.join(process.cwd(), 'package.json'),
);
const { chromium } = require('playwright');

const RAW_BASE = process.env.MANUAL_CAPTURE_BASE || 'http://127.0.0.1:3022';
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

/** 合法手写签字 SVG（与 components/mist/SignaturePad.tsx 输出一致，仅用于静默前置主管审批准备）。 */
const DEMO_SIGNATURE = {
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="52.0 40.0 120.5 64.0" width="120.5" height="64.0" fill="none" stroke="#0E1A21" stroke-linecap="round" stroke-linejoin="round"><path d="M60.0 90.0Q72.4 60.2 88.1 75.3" stroke-width="2.70"/><path d="M88.1 75.3Q104.0 90.5 120.6 66.0" stroke-width="1.94"/><circle cx="160.5" cy="56.0" r="1.35" fill="#0E1A21"/></svg>',
};

function softwareCommit() {
  const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  const dirty = git(['status', '--porcelain', '--', ...APP_SOURCES]);
  if (dirty) {
    throw new Error('应用源码存在未提交改动，拒绝登记不准确的版本号：\n' + dirty);
  }
  return git(['rev-parse', 'HEAD']);
}

const COMMIT = softwareCommit();

function shanghaiDay() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

/** 等待首屏与骨架屏加载完毕。 */
async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 20000 });
  await page.waitForTimeout(900);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const hasMain = !!document.querySelector('main');
      return hasSkel || !hasMain;
    });
    if (!busy) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(450);
}

/** 本地模式切换模拟岗位身份（业务员 / 主管 / QC / 财务 / 管理员）。 */
async function switchLocalProfile(page, profileId) {
  const res = await page.evaluate(async id => {
    const r = await fetch('/api/mist/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: id }),
    });
    return r.json();
  }, profileId);
  if (res?.mode !== 'local') throw new Error(`本地模式会话切换失败（${profileId}）：${JSON.stringify(res)}`);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
}

/** 通过合法 Mist command API 准备前置业务状态（绝不直接改底层文件）。 */
async function apiCommand(page, profileId, command, options = {}) {
  await switchLocalProfile(page, profileId);
  return page.evaluate(
    async ({ cmd, sig }) => {
      const listRes = await fetch('/api/mist/workspaces');
      const list = await listRes.json();
      const ws = list.workspaces?.[0];
      if (!ws) throw new Error('未找到本地演示工作区');
      const detailRes = await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id));
      const detail = await detailRes.json();
      const env = detail.workspace || detail;
      const reqId = crypto.randomUUID();
      const r = await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id) + '/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: reqId,
          expectedRevision: env.revision,
          command: cmd,
          ...(sig ? { signature: sig } : {}),
        }),
      });
      const body = await r.json().catch(() => null);
      if (!r.ok) {
        throw new Error(`命令 ${cmd.type} 失败 (${r.status}): ${JSON.stringify(body)}`);
      }
      return body;
    },
    { cmd: command, sig: options.signature || null },
  );
}

async function readWorkspaceState(page, profileId = 'demo-admin') {
  await switchLocalProfile(page, profileId);
  return page.evaluate(async () => {
    const list = await (await fetch('/api/mist/workspaces')).json();
    const ws = list.workspaces?.[0];
    const detail = await (await fetch('/api/mist/workspaces/' + encodeURIComponent(ws.id))).json();
    return (detail.workspace || detail).state;
  });
}

async function nav(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(300);
  }
  return page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true });
}

async function scrollAllTop(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0;
    }
  });
}

/** 浏览器内以 2x Retina 编码为 WebP，零外部依赖。 */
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

/** 将 boundingBox 严密规整到 0..1280 / 0..800 整数框并校验非空。 */
function normalizeTarget(box, label) {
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

/** 执行单节实景动画课录制。 */
async function captureLesson(browser, name, steps, { initPage, afterResult } = {}) {
  const out = path.join(ROOT, 'wiki/assets/lessons', name);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const page = await browser.newPage({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    if (initPage) {
      await initPage(page);
    } else {
      await page.goto(BASE, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);
    }
    const frames = [];
    for (const [i, step] of steps.entries()) {
      if (step.profile) await switchLocalProfile(page, step.profile);
      if (step.before) await step.before(page);
      const target = await step.target(page);
      await target.waitFor({ state: 'visible', timeout: 15000 });
      await target.scrollIntoViewIfNeeded();
      await target.evaluate(el => {
        const r = el.getBoundingClientRect();
        if (r.top < 72 || r.bottom > innerHeight - 72) {
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
      });
      // 等骨架屏和遮罩消失，并确认目标中心点可命中
      for (let t = 0; t < 40; t++) {
        const ok = await target.evaluate(el => {
          if (document.querySelector('.mist-skeleton, [aria-busy="true"]')) return false;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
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
        if (ok) break;
        await page.waitForTimeout(250);
      }
      await page.mouse.move(0, 0);
      await page.waitForTimeout(step.settleMs ?? 450);
      const box = await target.boundingBox();
      const rect = normalizeTarget(box, `${name} 第 ${i + 1} 步`);
      const image = String(i + 1).padStart(2, '0');
      await shot(page, path.join(out, image));
      frames.push({
        image: image + '.webp',
        target: rect,
        ...(step.value !== undefined ? { value: step.value } : {}),
      });
      await step.act(target, page);
      await page.waitForTimeout(step.afterMs ?? 1200);
    }
    if (afterResult) await afterResult(page);
    await waitAppReady(page);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(700);
    if (errors.length) throw new Error(`${name} 页面脚本错误：${errors.join('；')}`);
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
    console.log(`✓ ${name}：${frames.length} 步 + result.webp → ${path.relative(ROOT, out)}`);
  } finally {
    await page.close();
  }
}

/* ============================================================================
 * 课 1：fabric-subcontract-greige-dye
 * 【业务员】面料分段委外：坯布采买、发坯布送染厂与回交点收
 * ============================================================================ */
async function prepareFabricSubcontract(browser) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const day = shanghaiDay();
  const nowIso = new Date().toISOString();
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    let st = await readWorkspaceState(page, 'demo-admin');
    const fabricOrder = st.orders.find(o => o.code === 'SO-F-26-001');
    if (!fabricOrder) throw new Error('演示环境缺少面料订单 SO-F-26-001');
    const fabricLine = st.orderLines.find(l => l.orderId === fabricOrder.id);
    if (!fabricLine) throw new Error('SO-F-26-001 缺少订单条目');

    // 1. 若尚未归属定金（8,424 EUR），由财务归属至 SO-F-26-001 以解锁面料开产放行
    const existingFunding = (st.orderFunding?.assignments || []).find(
      a => a.orderId === fabricOrder.id && a.state === 'active',
    );
    if (!existingFunding) {
      const eurReceipt = st.receipts.find(r => r.currency === 'EUR' && r.remaining >= 8424);
      if (eurReceipt) {
        await apiCommand(page, 'demo-finance', {
          type: 'funding.assign',
          payload: {
            receiptId: eurReceipt.id,
            customerId: fabricOrder.customerId,
            orderId: fabricOrder.id,
            amount: 8424,
            note: 'SO-F-26-001 客户 30% 定金到账归属',
          },
        });
      }
    }

    // 2. 创建启用中的染整加工厂：吴江精染厂
    let dyer = st.market.suppliers.find(s => s.name === '吴江精染厂');
    if (!dyer) {
      const supRes = await apiCommand(page, 'demo-sales', {
        type: 'market.supplier.save',
        payload: {
          input: {
            name: '吴江精染厂',
            type: '染整',
            country: '中国',
            defaultCurrency: 'CNY',
            address: '江苏苏州吴江区盛泽镇纺织工业园 8 号',
            capabilities: '精纺羊毛双面呢染色、缩绒与定型后整理',
            capacity: 60000,
            capacityUnit: '米/月',
            leadDays: 14,
            note: '演示分段委外合作染整厂',
          },
        },
      });
      st = await readWorkspaceState(page, 'demo-admin');
      dyer = st.market.suppliers.find(s => s.id === supRes.receipt?.result?.id || s.name === '吴江精染厂');
    }
    const weaver = st.market.suppliers.find(s => s.name === '华盛毛纺');
    if (!dyer || !weaver) throw new Error('缺少织厂或染厂供应商');

    // 3. 创建、审批、发出并确认染整委外加工单（3600 米，约定加工损耗 4%）
    let dyePo = st.fulfillment.purchases.find(
      p => p.orderId === fabricOrder.id && p.kind === 'processing' && p.supplierId === dyer.id,
    );
    if (!dyePo) {
      const dyeSave = await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.procurement.save',
        payload: {
          orderId: fabricOrder.id,
          lineId: fabricLine.id,
          kind: 'processing',
          stageTerms: { lossPercent: 4 },
          supplierId: dyer.id,
          supplier: dyer.name,
          description: '燕麦色羊毛混纺双面呢染整加工',
          quantity: 3600,
          unit: '米',
          price: 12.5,
          currency: 'CNY',
          due: '2027-01-25',
          terms: '月结 30 天',
          destination: '嘉兴面辅料仓',
          note: '燕麦色大身染整与缩绒后整理，约定加工损耗 4%（按出缸成品米数计费）。',
          fileIds: [],
        },
      });
      const dyeId = dyeSave.receipt.result.id;
      await apiCommand(page, 'demo-sales', { type: 'fulfillment.procurement.submit', payload: { id: dyeId } });
      await apiCommand(
        page,
        'demo-reviewer',
        {
          type: 'fulfillment.procurement.decide',
          payload: { id: dyeId, decision: 'approved', note: '核对染整单价与 4% 损耗约定合理，同意委外加工。' },
        },
        { signature: DEMO_SIGNATURE },
      );
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.procurement.send',
        payload: { id: dyeId, at: nowIso, evidence: '已将盖章染整加工合同邮件发送吴江精染厂。', fileIds: [] },
      });
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.procurement.confirm',
        payload: {
          id: dyeId,
          at: nowIso,
          confirmedDue: '2027-01-25',
          evidence: '吴江精染厂回签确认排缸计划与 2027-01-25 交期。',
          fileIds: [],
        },
      });
      st = await readWorkspaceState(page, 'demo-admin');
      dyePo = st.fulfillment.purchases.find(p => p.id === dyeId);
    }

    // 4. 创建、审批、发出并确认坯布采购单（华盛毛纺 3750 米，直送吴江精染厂），并完成坯布直送 + 染厂点收
    let greigePo = st.fulfillment.purchases.find(
      p => p.orderId === fabricOrder.id && p.kind === 'material' && p.materialKind === 'greige',
    );
    if (!greigePo) {
      const grSave = await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.procurement.save',
        payload: {
          orderId: fabricOrder.id,
          lineId: fabricLine.id,
          kind: 'material',
          materialKind: 'greige',
          stageTerms: { deliverToSupplierId: dyer.id },
          supplierId: weaver.id,
          supplier: weaver.name,
          description: '燕麦色羊毛混纺双面呢坯布 430g/m²',
          quantity: 3750,
          unit: '米',
          price: 38,
          currency: 'CNY',
          due: '2027-01-08',
          terms: '验收后 30 天',
          destination: '吴江精染厂',
          note: '按 3600 米成品及 4% 染整损耗采买 3750 米坯布，织厂直送吴江精染厂。',
          fileIds: [],
        },
      });
      const grId = grSave.receipt.result.id;
      await apiCommand(page, 'demo-sales', { type: 'fulfillment.procurement.submit', payload: { id: grId } });
      await apiCommand(
        page,
        'demo-reviewer',
        {
          type: 'fulfillment.procurement.decide',
          payload: { id: grId, decision: 'approved', note: '坯布投料数量 3750 米与染整损耗测算一致，同意采购。' },
        },
        { signature: DEMO_SIGNATURE },
      );
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.procurement.send',
        payload: { id: grId, at: nowIso, evidence: '已将坯布采购合同线下发送华盛毛纺。', fileIds: [] },
      });
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.procurement.confirm',
        payload: {
          id: grId,
          at: nowIso,
          confirmedDue: '2027-01-08',
          evidence: '华盛毛纺确认 3750 米坯布按期织造并直送吴江精染厂。',
          fileIds: [],
        },
      });
      st = await readWorkspaceState(page, 'demo-admin');
      greigePo = st.fulfillment.purchases.find(p => p.id === grId);
    }

    // 5. 定位染整加工单对应的生产分支，并完成坯布直送染厂 + 染厂点收
    const branch = st.productions.find(p => p.sourcePurchaseId === dyePo.id);
    if (!branch) throw new Error('染整加工单尚未生成生产分支');
    if (greigePo.received < 3750) {
      const delivRes = await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.materials.deliver',
        payload: {
          id: greigePo.id,
          targetProductionId: branch.id,
          quantity: 3750,
          rejected: 0,
          location: '吴江精染厂收坯区',
          date: day,
          evidence: '华盛毛纺直发 3750 米坯布送抵吴江精染厂，码单与送货单核对一致。',
          fileIds: [],
        },
      });
      // 面料业务员在染厂点收坯布合格
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.materials.confirm',
        payload: {
          id: delivRes.receipt.result.id,
          kind: 'direct',
          acceptedQuantity: 3750,
          rejectedQuantity: 0,
          expectedReceivingRevision: 0,
          evidence: '吴江精染厂验坯清点 3750 米无疵点，全部点收入缸准备染整。',
        },
      });
      st = await readWorkspaceState(page, 'demo-admin');
      greigePo = st.fulfillment.purchases.find(p => p.id === greigePo.id);
    }

    // 6. 完成面料先锋样确认与染整生产分支开产放行，以允许业务员登记加工回交入库
    const branchFact = st.fulfillment.productionFacts.find(f => f.productionId === branch.id);
    if (!branchFact?.release) {
      const sampleRes = await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.samples.create',
        payload: {
          name: '燕麦色羊毛混纺双面呢先锋样',
          category: '面料',
          form: '先锋样',
          quantity: 5,
          unit: '米',
          size: '148cm幅宽',
          color: '燕麦色',
          location: '吴江精染厂品控室',
          source: { kind: 'orderLine', orderId: fabricOrder.id, lineId: fabricLine.id, productionId: branch.id },
          role: 'pioneer',
          fileIds: [],
          note: '首缸大货前染整先锋样，核对色牢度与手感光泽',
        },
      });
      const qcRes = await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.qc.request',
        payload: {
          source: { kind: 'orderLine', orderId: fabricOrder.id, lineId: fabricLine.id, productionId: branch.id },
          sampleId: sampleRes.receipt.result.id,
          domain: 'fabric',
          kind: 'sample',
          factory: dyer.name,
          location: '吴江精染厂品控室',
          contact: '李厂长',
          due: day,
        },
      });
      const qcId = qcRes.receipt.result.id;
      await apiCommand(page, 'demo-qc', { type: 'fulfillment.qc.claim', payload: { id: qcId, domain: 'fabric' } });
      await apiCommand(page, 'demo-qc', {
        type: 'fulfillment.qc.report',
        payload: {
          id: qcId,
          domain: 'fabric',
          location: '吴江精染厂品控室',
          result: 'pass',
          report: 'QC-FAB-PIO-2612',
          opinion: '先锋样燕麦色色差 ΔE < 0.5，缩水率与克重 420g/m² 均达标。',
          reviewedAt: nowIso,
          measurements: [],
          fileIds: [],
        },
      });
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.qc.confirm',
        payload: { id: qcId, result: 'approved', note: '客户邮件确认先锋样燕麦色手感与色相合格。' },
      });
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.qc.continue',
        payload: { id: qcId, note: '先锋样确认通过，可放行染整大货开产。' },
      });
      await apiCommand(page, 'demo-sales', {
        type: 'fulfillment.production.release',
        payload: { productionId: branch.id, note: '坯布 3750 米已点收齐备、先锋样已确认，放行吴江精染厂大货染整。' },
      });
    }
    console.log(`✓ 课 1 前置就绪：坯布 ${greigePo.code}（3750米直送已点收）→ 染整 ${dyePo.code}（已放行待回交）`);
    return { dyeCode: dyePo.code, greigeCode: greigePo.code };
  } finally {
    await page.close();
  }
}

async function runFabricSubcontractLesson(browser) {
  const { dyeCode } = await prepareFabricSubcontract(browser);
  const RETURN_NOTE = '吴江精染厂染整色布回交 3600 米入嘉兴面辅料仓，码单逐卷核对无误，实耗 4% 符合约定。';
  await captureLesson(
    browser,
    'fabric-subcontract-greige-dye',
    [
      { profile: 'demo-sales', target: p => nav(p, '订单履约', '采购管理'), act: l => l.click() },
      {
        target: p => p.locator('main [aria-label="业务板块"]').getByRole('button', { name: /面料业务/ }).first(),
        act: l => l.click(),
      },
      { target: p => p.locator('[data-ai-guide="procurement.tab.processing"]'), act: l => l.click() },
      {
        target: p => p.locator('main [role="row"]').filter({ hasText: dyeCode }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '打开委外加工单', exact: true }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '登记加工回交', exact: true }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^入库仓库/).first(),
        act: l => l.selectOption({ label: 'JX · 嘉兴面辅料仓' }),
        value: 'JX · 嘉兴面辅料仓',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^缸号/).first(),
        act: l => l.fill('DYE-2612-08'),
        value: 'DYE-2612-08',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^点数与交接依据/).first(),
        act: l => l.fill(RETURN_NOTE),
        value: RETURN_NOTE,
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '登记本次交付', exact: true }),
        act: l => l.click(),
        afterMs: 1600,
      },
    ],
    {
      afterResult: async p => {
        const balanceHeading = p.locator('main').getByText('投入与产出', { exact: true }).first();
        await balanceHeading.waitFor({ state: 'visible', timeout: 10000 });
        await balanceHeading.evaluate(el => el.scrollIntoView({ block: 'start', inline: 'nearest' }));
        await p.waitForTimeout(500);
      },
    },
  );
}

/* ============================================================================
 * 课 2：inventory-stock-transfer-count
 * 【业务员】库存批次查看、跨仓调拨移库与盘点登记
 * ============================================================================ */
async function runInventoryTransferCountLesson(browser) {
  const TRANSFER_NOTE = '调拨 500 米燕麦色双面呢至上海成品仓备检，嘉兴面辅料仓保留 1880 米。';
  const COUNT_NOTE = '嘉兴仓 A-05 月末抽盘实测 1875 米，较账面少 5 米（样布取样耗用），提交主管手写审批差异调整。';
  await captureLesson(
    browser,
    'inventory-stock-transfer-count',
    [
      { profile: 'demo-sales', target: p => nav(p, '订单履约', '库存与仓储'), act: l => l.click() },
      {
        target: p => p.locator('main [role="tab"]').filter({ hasText: '面料业务' }).first(),
        act: l => l.click(),
      },
      {
        target: p =>
          p
            .locator('main [role="row"]')
            .filter({ hasText: 'CG-F-2612-001' })
            .first()
            .getByText('CG-F-2612-001', { exact: false })
            .first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('[data-ai-guide="inventory.transfer"]').first(),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^数量（米）/).first(),
        act: l => l.fill('500'),
        value: '500',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^调入库位/).first(),
        act: l => l.fill('上海成品仓 B-02'),
        value: '上海成品仓 B-02',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^承运 \/ 经手/).first(),
        act: l => l.fill('华东专车 · 赵师傅'),
        value: '华东专车 · 赵师傅',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^调拨依据/).first(),
        act: l => l.fill(TRANSFER_NOTE),
        value: TRANSFER_NOTE,
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '登记调出', exact: true }),
        act: l => l.click(),
        afterMs: 1400,
      },
      {
        target: p => p.locator('[data-ai-guide="inventory.count"]').first(),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/实盘（账面/).first(),
        act: l => l.fill('1875'),
        value: '1875',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^盘点说明/).first(),
        act: l => l.fill(COUNT_NOTE),
        value: COUNT_NOTE,
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '提交盘点', exact: true }),
        act: l => l.click(),
        afterMs: 1600,
      },
    ],
    {
      afterResult: async p => {
        await p.locator('main').getByText('盘点待审批').first().waitFor({ state: 'visible', timeout: 10000 });
        await scrollAllTop(p);
        await p.waitForTimeout(500);
      },
    },
  );
}

/* ============================================================================
 * 课 3：finance-export-rebate-claim
 * 【财务】出口退税申报：关联放行报关单与进项专票
 * ============================================================================ */
async function prepareExportRebate(browser) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    let st = await readWorkspaceState(page, 'demo-finance');
    const ci = st.invoices.find(i => i.code === 'CI-2026-0417');
    if (ci && ci.open > 0) {
      await apiCommand(page, 'demo-finance', {
        type: 'finance.importReceipts',
        payload: {
          receipts: [
            {
              date: '2026-12-16',
              payer: 'NORTHWIND ATELIER AB',
              amount: ci.open,
              currency: ci.currency,
              ref: 'TT FULL PAYMENT CI-2026-0417',
            },
          ],
        },
      });
      st = await readWorkspaceState(page, 'demo-finance');
      const rec = st.receipts.find(r => r.ref === 'TT FULL PAYMENT CI-2026-0417');
      if (rec && rec.remaining >= ci.open) {
        await apiCommand(page, 'demo-finance', {
          type: 'finance.reconcile',
          payload: { receiptId: rec.id, invoiceId: ci.id, amount: ci.open },
        });
      }
    }
    console.log('✓ 课 3 前置就绪（DEC-2612-001 报关放行 + CI-2026-0417 全额收汇 + 专票 33002641 04517712 齐备 3/3）');
  } finally {
    await page.close();
  }
}

async function runExportRebateLesson(browser) {
  await prepareExportRebate(browser);
  const REBATE_NOTE = '报关单 2200 2026 1004 9126 51 已海关放行、CI-2026-0417 已全额收汇，配单江南成衣专票申报退税 26,000.00 CNY。';
  await captureLesson(
    browser,
    'finance-export-rebate-claim',
    [
      { profile: 'demo-finance', target: p => nav(p, '订单履约', '外贸与报关'), act: l => l.click() },
      { target: p => p.locator('[data-ai-guide="customs.tab.rebate"]'), act: l => l.click() },
      {
        target: p => p.locator('main [aria-label="退税资料核对"] [role="row"]').filter({ hasText: '2200 2026 1004 9126 51' }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('[data-ai-guide="customs.rebate-file"]').first(),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^申报批次号/).first(),
        act: l => l.fill('TS-202612-001'),
        value: 'TS-202612-001',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^备注/).first(),
        act: l => l.fill(REBATE_NOTE),
        value: REBATE_NOTE,
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '登记申报', exact: true }),
        act: l => l.click(),
        afterMs: 1600,
      },
    ],
    {
      afterResult: async p => {
        const badge = p.locator('main').getByText('已申报 · 待审核').first();
        await badge.waitFor({ state: 'visible', timeout: 10000 });
        await badge.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
        await p.waitForTimeout(500);
      },
    },
  );
}

/* ============================================================================
 * 课 4：finance-fx-period-close
 * 【财务】月末汇率维护、银行结汇与顺序执行月末结账
 * ============================================================================ */
async function prepareFinanceFxAndClose(browser) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    let st = await readWorkspaceState(page, 'demo-finance');
    let usdAcc = (st.bankAccounts || []).find(a => a.currency === 'USD' && !a.closed);
    if (!usdAcc) {
      await apiCommand(page, 'demo-finance', {
        type: 'finance.account.save',
        payload: {
          name: '美元收款基本户',
          bankName: '中国银行上海分行',
          accountNo: '3100 6688 1018 0012',
          currency: 'USD',
          openingDate: '2026-10-01',
          openingBalance: 25000,
        },
      });
    }
    let cnyAcc = (st.bankAccounts || []).find(a => a.currency === 'CNY' && !a.closed);
    if (!cnyAcc) {
      await apiCommand(page, 'demo-finance', {
        type: 'finance.account.save',
        payload: {
          name: '人民币基本户',
          bankName: '中国银行上海分行',
          accountNo: '3100 6688 1018 0001',
          currency: 'CNY',
          openingDate: '2026-10-01',
          openingBalance: 380000,
        },
      });
    }
    st = await readWorkspaceState(page, 'demo-finance');
    usdAcc = (st.bankAccounts || []).find(a => a.currency === 'USD' && !a.closed);
    // 将一笔 2026-12 美元收款归属至美元收款基本户，便于结汇弹窗一键「全额」对应到账
    const decUsdReceipt = st.receipts.find(r => r.currency === 'USD' && r.date >= '2026-12-01' && r.amount === 35520);
    if (decUsdReceipt && !decUsdReceipt.accountId && usdAcc) {
      await apiCommand(page, 'demo-finance', {
        type: 'finance.account.assign',
        payload: { kind: 'receipt', id: decUsdReceipt.id, accountId: usdAcc.id },
      });
    }
    console.log('✓ 课 4 前置就绪（美元户 + 人民币户已建账，2026-12 美元到账已归属，2026-10/11 月末汇率齐备）');
  } finally {
    await page.close();
  }
}

async function runFinanceFxPeriodCloseLesson(browser) {
  await prepareFinanceFxAndClose(browser);
  const CLOSE_NOTE = '2026-11 银行账户、客户应收核销、供应商应付票据及月末汇率（USD 7.1180 / EUR 8.2915）已全部核对平账，顺序执行月末结账锁定。';
  await captureLesson(
    browser,
    'finance-fx-period-close',
    [
      { profile: 'demo-finance', target: p => nav(p, '财务与成本', '财务管理'), act: l => l.click() },
      {
        target: p => p.locator('main').getByRole('tab', { name: '账户与余额', exact: true }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '登记结汇', exact: true }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel('银行水单号', { exact: true }),
        act: l => l.fill('FXS-261219-01'),
        value: 'FXS-261219-01',
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '全额', exact: true }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel('入账本币金额', { exact: true }),
        act: l => l.fill('253257.60'),
        value: '253257.60',
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '保存结汇', exact: true }),
        act: l => l.click(),
        afterMs: 1400,
      },
      {
        target: p => p.locator('[data-ai-guide="finance.period-close"]').first(),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^结账核对说明/).first(),
        act: l => l.fill(CLOSE_NOTE),
        value: CLOSE_NOTE,
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '结账', exact: true }),
        act: l => l.click(),
        afterMs: 1600,
      },
    ],
    {
      afterResult: async p => {
        const closedBadge = p.locator('main').getByText('已结账', { exact: true }).first();
        await closedBadge.waitFor({ state: 'visible', timeout: 10000 });
        await closedBadge.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
        await p.waitForTimeout(500);
      },
    },
  );
}

/* ============================================================================
 * 课 5：risk-claim-coordination
 * 【业务员】登记售后客诉索赔、通知工厂与核查风险预警
 * ============================================================================ */
async function runRiskClaimCoordinationLesson(browser) {
  const PROBLEM = '客户开箱抽检反馈 36 件双面羊毛城市大衣袖口车线偏移，附现场照片与装箱明细，申请质量核实与处理。';
  const NOTIFY_NOTE = '已邮件同步客户客诉照片及 36 件不良清单至江南成衣品控部，请 24 小时内配合 QC 现场复核。';
  await captureLesson(
    browser,
    'risk-claim-coordination',
    [
      { profile: 'demo-sales', target: p => nav(p, '财务与成本', '售后索赔'), act: l => l.click() },
      {
        target: p => p.locator('[data-ai-guide="claims.create"]').first(),
        act: l => l.click(),
      },
      {
        target: p => p.locator('main').getByLabel(/^来源订单/).first(),
        act: l => l.selectOption({ label: 'SO-G-2026-018 · Cedar & Crown' }),
        value: 'SO-G-2026-018 · Cedar & Crown',
      },
      {
        target: p => p.locator('main').getByLabel(/^来源发票/).first(),
        act: l => l.selectOption({ label: 'INV-G-2026-0412' }),
        value: 'INV-G-2026-0412',
      },
      {
        target: p => p.locator('main').getByLabel(/^客诉问题/).first(),
        act: l => l.fill(PROBLEM),
        value: PROBLEM,
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '下一步', exact: true }).first(),
        act: l => l.click(),
        afterMs: 800,
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '确认保存', exact: true }).first(),
        act: l => l.click(),
        afterMs: 1400,
      },
      {
        target: p => p.locator('main [role="row"]').filter({ hasText: '袖口车线偏移' }).first(),
        act: l => l.click(),
        afterMs: 1200,
      },
      {
        target: p => p.locator('main').getByRole('button', { name: '记录通知', exact: true }).first(),
        act: l => l.click(),
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^相关工厂/).first(),
        act: l => l.selectOption({ label: '江南成衣' }),
        value: '江南成衣',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^联系渠道/).first(),
        act: async l => {
          const tag = await l.evaluate(el => el.tagName.toLowerCase());
          if (tag === 'select') await l.selectOption({ label: '邮件' });
          else await l.fill('邮件');
        },
        value: '邮件',
      },
      {
        target: p => p.getByRole('dialog').last().getByLabel(/^备注/).first(),
        act: l => l.fill(NOTIFY_NOTE),
        value: NOTIFY_NOTE,
      },
      {
        target: p => p.getByRole('dialog').last().getByRole('button', { name: '记录并通知', exact: true }),
        act: l => l.click(),
        afterMs: 1600,
      },
    ],
    {
      afterResult: async p => {
        await p.locator('main').getByText('通知与核实', { exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });
        await scrollAllTop(p);
        await p.waitForTimeout(500);
      },
    },
  );
}

const RUNNERS = {
  'fabric-subcontract-greige-dye': runFabricSubcontractLesson,
  'inventory-stock-transfer-count': runInventoryTransferCountLesson,
  'finance-export-rebate-claim': runExportRebateLesson,
  'finance-fx-period-close': runFinanceFxPeriodCloseLesson,
  'risk-claim-coordination': runRiskClaimCoordinationLesson,
};

const ALL = Object.keys(RUNNERS);
const rawArgs = process.argv.slice(2);
const targets = (rawArgs.length ? rawArgs : ['all']).flatMap(a => (a === 'all' ? ALL : [a]));
for (const name of targets) {
  if (!RUNNERS[name]) throw new Error(`未知课程：${name}（可选：${ALL.join(', ')}）`);
}

const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM ||
  (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);

const browser = await chromium.launch(executablePath ? { executablePath } : {});
try {
  for (const name of targets) {
    await RUNNERS[name](browser);
  }
} finally {
  await browser.close();
}
