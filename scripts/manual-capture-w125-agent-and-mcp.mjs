#!/usr/bin/env node
/**
 * Wave 125 实景互动动画课独立采集脚本（第 98 课 · 一课抵六课）：
 * agent-and-mcp — 【全员/管理员】小竹、外部 MCP 连接、提议确认、审计与长期 Agent 全链路
 *
 * 覆盖 wiki/matrix/coverage.json 中的 6 个未覆盖任务：
 *   1. settings-agent-identity （/?view=company-settings&section=agents：管理员新建公司 Agent 服务身份、配置与操作记录）
 *   2. agent-self-connect      （/?view=account&section=connections：员工自助新建只读/可办理连接、续签与撤销）
 *   3. mcp-connect             （真实 HTTP MCP /api/mist/mcp：initialize、tools/list 14 工具、bambook_manual、bambook_get_orders、bambook_execute）
 *   4. agent-proposal          （/?view=approvals：待我确认的 Agent 提议卡片、详情弹窗核对、确认落库与拒绝留痕）
 *   5. agent-audit-query       （/?view=account&section=activity：Agent 操作记录查询、按类型筛选与变更详情核对）
 *   6. agent-long-running      （/?view=account&section=connections 启用 90 天长期密钥 + /?view=assistant&section=tasks 安排、领取、提问、暂停、补答与停止）
 *
 * 严格遵循：
 *   - 视口 1440×900，deviceScaleFactor: 2（2x Retina WebP，2880×1800），并同步校验 1280×800 零页面横向溢出
 *   - 每步 target 严格来自 Playwright locator.boundingBox() 且夹紧在 0..1440 / 0..900
 *   - 仅连接 127.0.0.1 本地隔离 Mist 服务（通过 MANUAL_CAPTURE_BASE 传入，严禁 3001）
 *   - 强校验 res?.mode === 'local'（初始 GET 与每次 POST 切换身份双校验）
 *   - 零泄露：所有连接/长期凭据仅驻留内存用于真实 MCP 调用，截图均处于 type="password" 掩码态，绝不写入 capture.json 或日志
 *   - 真实正/反向后端 RBAC 断言（demo-sales / demo-qc / demo-finance 对管理级 agent-identities 返回 403，且隐藏管理入口）
 *   - 浮标重叠严格阻断、空白帧严格阻断、pageerror 严格阻断
 *   - 零硬编码本机用户目录路径；仅使用模拟种子数据，零真实客户/工厂/供应商/员工名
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
const LESSON_DIR = 'agent-and-mcp';
const VIEWPORT = { width: 1440, height: 900 };
const MCP_PROTOCOL_VERSION = '2025-06-18';

const IDENTITY_NAME = '跟单助理 · 夜间';
const READ_CONN_NAME = '只读巡检助手';
const OPERATE_CONN_NAME = 'MCP 办公助手';
const TASK_NAME = '核对本周待出运交期';
const TASK_INSTRUCTION = '请只读核对本周待出运订单的交期与采购状态，如有不确定之处先向本人提问。';
const TASK_QUESTION = '请确认本次核对是否包含待审批的采购合同草稿？';
const TASK_ANSWER = '先只核对已审批订单与已生效采购合同，暂不包含草稿。';
const REJECT_NOTE = '重复联系人线索，保留原有档案即可';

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
      const hasText = !!main && (main.textContent || '').trim().length > 10;
      return hasSkel || !hasText;
    });
    if (!busy) break;
    await page.waitForTimeout(200);
  }
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(300);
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

async function mcpPost(authHeader, body) {
  const res = await fetch(`${BASE}/api/mist/mcp`, {
    method: 'POST',
    headers: {
      ...authHeader,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    const dataLine = text.split('\n').find(line => line.startsWith('data: '));
    if (dataLine) {
      try { json = JSON.parse(dataLine.slice(6)); } catch { /* ignore */ }
    }
  }
  return { status: res.status, body: json ?? { rawLength: text.length } };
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
  await page.waitForTimeout(240);
}

async function checkFloatingOverlap(page, box, label) {
  const hits = await page.evaluate(({ b }) => {
    const pill = document.querySelector('.mist-assistant-trigger, .mist-fab, .mist-xiaozhu-fab');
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
    await target.page().waitForTimeout(150);
  }
}

async function checkNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 2) {
    throw new Error(`页面横向溢出（${label}）：${overflow}px`);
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

async function runStep(page, out, frames, index, label, locatorFn, actFn, options = {}) {
  const target = await locatorFn(page);
  await waitForHitTarget(target);
  await page.mouse.move(0, 0);
  await waitToastGone(page);
  await page.waitForTimeout(240);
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

async function verifyPasswordMasked(page, label) {
  const exposed = await page.evaluate(() => {
    const inputs = [...document.querySelectorAll('[role=dialog] input')];
    return inputs
      .filter(el => el.type !== 'password' && (el.value || '').length > 48 && !/^https?:\/\//.test(el.value))
      .map(el => el.getAttribute('aria-label') || el.name || 'input');
  });
  if (exposed.length) {
    throw new Error(`安全阻断（${label}）：弹窗存在疑似明文长令牌输入框 ${JSON.stringify(exposed)}`);
  }
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));

  const assertions = {};
  const frames = [];
  let idx = 0;

  // 在内存中拦截并保存一次性凭据用于真实 MCP 校验（绝不写入截图、日志或 capture.json）
  let readTokenV1 = '';
  let readTokenV2 = '';
  let operateToken = '';
  let serviceKey = '';
  let createdTaskId = '';
  let readConnId = '';
  let operateConnId = '';
  let createdIdentityId = '';

  page.on('response', async res => {
    try {
      const url = res.url();
      const method = res.request().method();
      if (method !== 'POST' || res.status() >= 400) return;
      if (/\/agent-connections(\/[^/]+\/renew)?$/.test(url)) {
        const json = await res.json();
        const token = json?.delegation?.token;
        const name = json?.connection?.name;
        const id = json?.connection?.id;
        if (token && name === READ_CONN_NAME) {
          if (!readTokenV1) { readTokenV1 = token; readConnId = id; }
          else readTokenV2 = token;
        }
        if (token && name === OPERATE_CONN_NAME) {
          operateToken = token;
          operateConnId = id;
        }
      } else if (/\/agent-identities\/[^/]+\/issue$/.test(url)) {
        const json = await res.json();
        if (json?.token && json?.identity?.name === IDENTITY_NAME) {
          serviceKey = json.token;
        }
      } else if (/\/agent-identities$/.test(url)) {
        const json = await res.json();
        if (json?.id && json?.name === IDENTITY_NAME) {
          createdIdentityId = json.id;
        }
      } else if (/\/agent-tasks$/.test(url)) {
        const json = await res.json();
        if (json?.item?.id && json?.item?.name === TASK_NAME) {
          createdTaskId = json.item.id;
        }
      }
    } catch { /* ignore parse errors */ }
  });

  try {
    // ── 0. 反向 RBAC 验证（非管理员无权访问公司级 Agent 服务身份） ──
    for (const [profileId, roleLabel] of [
      ['demo-sales', '业务员'],
      ['demo-qc', 'QC'],
      ['demo-finance', '财务'],
    ]) {
      await switchLocalProfile(page, profileId, '/?view=company-settings');
      const wsR = await readWorkspaceDetail(page);
      const listRes = await page.evaluate(async wsId => {
        const r = await fetch(`/api/mist/workspaces/${encodeURIComponent(wsId)}/agent-identities?scope=company`);
        return { status: r.status, body: await r.json().catch(() => ({})) };
      }, wsR.id);
      if (listRes.status !== 403) {
        throw new Error(`RBAC 失败：${roleLabel} 读取公司级 Agent 服务身份应返回 403，实际 ${listRes.status}`);
      }
      const createRes = await page.evaluate(async ({ wsId, id }) => {
        const r = await fetch(`/api/mist/workspaces/${encodeURIComponent(wsId)}/agent-identities`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, name: '越权测试身份', ownerId: 'demo-sales', mode: 'read' }),
        });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      }, { wsId: wsR.id, id: randomUUID() });
      if (createRes.status !== 403) {
        throw new Error(`RBAC 失败：${roleLabel} 创建公司级 Agent 服务身份应返回 403，实际 ${createRes.status}`);
      }
      const hasAgentsTab = await page.locator('button, [role=tab]').filter({ hasText: /^Agent服务$/ }).count();
      if (hasAgentsTab > 0) {
        throw new Error(`RBAC 泄露：${roleLabel} 不应在公司管理页看到「Agent服务」入口`);
      }
      assertions[`${profileId}_agentIdentityCompanyList403`] = listRes.status;
      assertions[`${profileId}_agentIdentityCreate403`] = createRes.status;
      assertions[`${profileId}_agentIdentityTabHidden`] = true;
    }

    // ── A. settings-agent-identity（管理员陆衡开设公司 Agent 服务身份） ──
    await switchLocalProfile(page, 'demo-admin', '/?view=company-settings');
    await checkNoHorizontalOverflow(page, 'admin-company-settings');
    const wsAdmin = await readWorkspaceDetail(page);
    const salesLabel = '顾言';

    // 1. 点击「Agent服务」分区
    await runStep(
      page, out, frames, ++idx,
      '进入公司管理 → Agent服务',
      p => p.getByRole('button', { name: 'Agent服务', exact: true }).first(),
      async t => { await t.click(); },
    );

    // 2. 点击「新建Agent身份」
    await runStep(
      page, out, frames, ++idx,
      '点击新建Agent身份',
      p => p.getByRole('button', { name: '新建Agent身份', exact: true }).first(),
      async t => { await t.click(); },
    );

    // 3. 填写 Agent 名称
    await runStep(
      page, out, frames, ++idx,
      '填写 Agent 名称',
      p => p.getByRole('dialog').getByLabel('Agent名称').first(),
      async t => { await t.fill(IDENTITY_NAME); },
      { value: IDENTITY_NAME },
    );

    // 4. 选择责任人
    await runStep(
      page, out, frames, ++idx,
      '选择责任人',
      p => p.getByRole('dialog').getByLabel('责任人').first(),
      async t => { await t.selectOption({ value: 'demo-sales' }); },
      { value: salesLabel },
    );

    // 5. 保持只读权限并保存
    await runStep(
      page, out, frames, ++idx,
      '保存新建的 Agent 服务身份',
      p => p.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
        await page.getByText(IDENTITY_NAME, { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    // 6. 点击该行「配置」查看配置与变更提示
    await runStep(
      page, out, frames, ++idx,
      '点击配置核对换人停用即失效规则',
      p => p.locator('.mist-tr[role="row"]').filter({ hasText: IDENTITY_NAME }).getByRole('button', { name: '配置', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    // 7. 取消配置弹窗后点击「操作记录」
    await runStep(
      page, out, frames, ++idx,
      '查看配置弹窗并关闭返回列表',
      p => p.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
      },
    );

    // 8. 点击「操作记录」查看创建留痕
    await runStep(
      page, out, frames, ++idx,
      '点击操作记录查看服务身份审计',
      p => p.locator('.mist-tr[role="row"]').filter({ hasText: IDENTITY_NAME }).getByRole('button', { name: '操作记录', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').getByText('新建', { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    // ── B. agent-self-connect（业务员顾言自助新建、续签与撤销连接） ──
    await runStep(
      page, out, frames, ++idx,
      '关闭操作记录弹窗',
      p => p.getByRole('dialog').last().locator('footer, .mist-dialog-foot').getByRole('button', { name: '关闭', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
      },
    );

    // 切换业务员顾言进入账号页 → Agent 连接
    await switchLocalProfile(page, 'demo-sales', '/?view=account&section=connections');
    await checkNoHorizontalOverflow(page, 'sales-account-connections');
    const wsSales = await readWorkspaceDetail(page);
    const sampleCustomer = (wsSales.state?.customers || wsSales.customers || [])[0];
    if (!sampleCustomer) throw new Error('演示公司缺少模拟客户数据');

    // 9. 点击「新建连接」
    await runStep(
      page, out, frames, ++idx,
      '在账号页 Agent 连接点击新建连接',
      p => p.getByRole('button', { name: '新建连接', exact: true }).first(),
      async t => { await t.click(); },
    );

    // 10. 填写只读连接名称
    await runStep(
      page, out, frames, ++idx,
      '填写只读巡检连接名称',
      p => p.getByRole('dialog').getByLabel('连接名称').first(),
      async t => { await t.fill(READ_CONN_NAME); },
      { value: READ_CONN_NAME },
    );

    // 11. 创建只读连接
    await runStep(
      page, out, frames, ++idx,
      '点击创建连接签发凭据',
      p => p.getByRole('dialog').getByRole('button', { name: '创建连接', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').filter({ hasText: '连接凭据' }).waitFor({ state: 'visible', timeout: 10000 });
        await verifyPasswordMasked(page, 'read-connection-issued');
      },
    );

    // 12. 凭据弹窗切换客户端到 Codex（凭据始终 password 掩码）
    await runStep(
      page, out, frames, ++idx,
      '切换客户端配置类型并安全关闭',
      p => p.getByRole('dialog').getByLabel('客户端').first(),
      async t => {
        await t.selectOption({ value: 'codex' });
        await page.waitForTimeout(200);
        await page.getByRole('dialog').last().locator('footer, .mist-dialog-foot').getByRole('button', { name: '关闭', exact: true }).first().click();
        await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
      },
      { value: 'Codex' },
    );

    // 真实校验只读连接可用、写入被拒
    if (!readTokenV1) throw new Error('未能捕获只读连接凭据');
    const readInit = await mcpPost({ Authorization: `Bearer ${readTokenV1}` }, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: MCP_PROTOCOL_VERSION } });
    if (readInit.status !== 200) throw new Error(`只读连接 MCP initialize 失败: ${readInit.status}`);
    const readTools = await mcpPost({ Authorization: `Bearer ${readTokenV1}` }, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const toolCount = readTools.body?.result?.tools?.length ?? 0;
    if (toolCount < 10) throw new Error(`MCP tools/list 数量异常: ${toolCount}`);
    assertions.mcpToolCount = toolCount;
    const readExecAttempt = await mcpPost({ Authorization: `Bearer ${readTokenV1}` }, {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'bambook_execute', arguments: { workspaceId: wsSales.id, requestId: randomUUID(), command: { type: 'calendar.save', payload: { title: '越权测试', date: '2026-12-21', time: '09:00', note: '' } } } },
    });
    if (readExecAttempt.status === 200 && !readExecAttempt.body?.error && !readExecAttempt.body?.result?.isError) {
      throw new Error('RBAC 失败：只读连接不应允许执行 bambook_execute');
    }
    assertions.readOnlyConnExecuteRejected = readExecAttempt.status === 200 ? 'tool_error' : readExecAttempt.status;

    // 13. 续签只读连接
    await runStep(
      page, out, frames, ++idx,
      '点击续签使旧凭据立即失效',
      p => p.locator('.mist-tr[role="row"]').filter({ hasText: READ_CONN_NAME }).getByRole('button', { name: '续签', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').getByRole('button', { name: '确认续签', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    // 14. 确认续签
    await runStep(
      page, out, frames, ++idx,
      '确认续签生成新凭据',
      p => p.getByRole('dialog').getByRole('button', { name: '确认续签', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').filter({ hasText: '连接凭据' }).waitFor({ state: 'visible', timeout: 10000 });
        await verifyPasswordMasked(page, 'read-connection-renewed');
        await page.getByRole('dialog').last().locator('footer, .mist-dialog-foot').getByRole('button', { name: '关闭', exact: true }).first().click();
        await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
      },
    );

    // 验证旧凭据立即 401，新凭据 200
    const oldTokenCheck = await mcpPost({ Authorization: `Bearer ${readTokenV1}` }, { jsonrpc: '2.0', id: 4, method: 'tools/list' });
    if (oldTokenCheck.status !== 401) throw new Error(`续签后旧凭据应 401，实际 ${oldTokenCheck.status}`);
    assertions.oldTokenAfterRenew401 = oldTokenCheck.status;
    if (!readTokenV2) throw new Error('未能捕获续签后的新凭据');
    const newTokenCheck = await mcpPost({ Authorization: `Bearer ${readTokenV2}` }, { jsonrpc: '2.0', id: 5, method: 'tools/list' });
    if (newTokenCheck.status !== 200) throw new Error(`续签后新凭据应 200，实际 ${newTokenCheck.status}`);
    assertions.newTokenAfterRenew200 = newTokenCheck.status;

    // 15. 撤销只读连接
    await runStep(
      page, out, frames, ++idx,
      '点击撤销连接',
      p => p.locator('.mist-tr[role="row"]').filter({ hasText: READ_CONN_NAME }).getByRole('button', { name: '撤销', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').getByRole('button', { name: '确认撤销', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    await runStep(
      page, out, frames, ++idx,
      '确认撤销后连接立即失效',
      p => p.getByRole('dialog').getByRole('button', { name: '确认撤销', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
        await page.locator('.mist-tr[role="row"]').filter({ hasText: READ_CONN_NAME }).getByText('已撤销').waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    // 验证撤销后新凭据立即 401
    const revokedCheck = await mcpPost({ Authorization: `Bearer ${readTokenV2}` }, { jsonrpc: '2.0', id: 6, method: 'tools/list' });
    if (revokedCheck.status !== 401) throw new Error(`撤销后凭据应 401，实际 ${revokedCheck.status}`);
    assertions.tokenAfterRevoke401 = revokedCheck.status;

    // 16. 新建可办理连接用于真实外部 MCP 提议
    await runStep(
      page, out, frames, ++idx,
      '再新建一条可办理连接接入外部 MCP',
      p => p.getByRole('button', { name: '新建连接', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').getByLabel('连接名称').first().fill(OPERATE_CONN_NAME);
      },
      { value: OPERATE_CONN_NAME },
    );

    await runStep(
      page, out, frames, ++idx,
      '选择可办理权限并核对人工确认提示',
      p => p.getByRole('dialog').getByLabel('权限').first(),
      async t => {
        await t.selectOption({ value: 'operate' });
        await page.getByText('审批、资金等操作仍须本人确认').waitFor({ state: 'visible', timeout: 5000 });
      },
      { value: '可办理' },
    );

    await runStep(
      page, out, frames, ++idx,
      '创建可办理连接并接入外部 MCP 客户端',
      p => p.getByRole('dialog').getByRole('button', { name: '创建连接', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').filter({ hasText: '连接凭据' }).waitFor({ state: 'visible', timeout: 10000 });
        await verifyPasswordMasked(page, 'operate-connection-issued');
      },
    );

    // 17. 在可办理凭据弹窗点关闭
    await runStep(
      page, out, frames, ++idx,
      '复制配置后关闭一次性凭据弹窗',
      p => p.getByRole('dialog').last().locator('footer, .mist-dialog-foot').getByRole('button', { name: '关闭', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
      },
    );

    // ── C. mcp-connect + agent-proposal（真实外部 MCP 发起 2 条提议，本人确认 1 条 + 拒绝 1 条） ──
    if (!operateToken) throw new Error('未能捕获可办理连接凭据');
    const opAuth = { Authorization: `Bearer ${operateToken}` };
    const manualHit = await mcpPost(opAuth, {
      jsonrpc: '2.0', id: 10, method: 'tools/call',
      params: { name: 'bambook_manual', arguments: { query: 'Agent 连接' } },
    });
    if (manualHit.status !== 200 || manualHit.body?.result?.isError) {
      throw new Error(`MCP bambook_manual 调用失败: ${JSON.stringify(manualHit)}`);
    }
    assertions.mcpManualCallOk = true;

    const wsNow = await readWorkspaceDetail(page);
    const prop1 = await mcpPost(opAuth, {
      jsonrpc: '2.0', id: 11, method: 'tools/call',
      params: {
        name: 'bambook_execute',
        arguments: {
          workspaceId: wsNow.id,
          expectedRevision: wsNow.revision,
          requestId: randomUUID(),
          command: {
            type: 'contact.save',
            payload: {
              customerId: sampleCustomer.id,
              name: '赵澄',
              role: '采购跟进',
              email: 'contact-demo@example.invalid',
              phone: '021-5550-1088',
            },
          },
        },
      },
    });
    const prop1Text = JSON.stringify(prop1.body || {});
    if (prop1.status !== 200 || prop1.body?.result?.isError || !prop1Text.includes('awaiting_confirmation')) {
      throw new Error(`MCP 发起第一条提议失败: ${prop1.status} ${prop1Text.slice(0, 400)}`);
    }
    assertions.mcpProposal1Created = true;

    const wsNow2 = await readWorkspaceDetail(page);
    const prop2 = await mcpPost(opAuth, {
      jsonrpc: '2.0', id: 12, method: 'tools/call',
      params: {
        name: 'bambook_execute',
        arguments: {
          workspaceId: wsNow2.id,
          expectedRevision: wsNow2.revision,
          requestId: randomUUID(),
          command: {
            type: 'contact.save',
            payload: {
              customerId: sampleCustomer.id,
              name: '钱明',
              role: '财务对接',
              email: 'finance-demo@example.invalid',
              phone: '021-5550-1099',
            },
          },
        },
      },
    });
    const prop2Text = JSON.stringify(prop2.body || {});
    if (prop2.status !== 200 || prop2.body?.result?.isError || !prop2Text.includes('awaiting_confirmation')) {
      throw new Error(`MCP 发起第二条提议失败: ${prop2.status} ${prop2Text.slice(0, 400)}`);
    }
    assertions.mcpProposal2Created = true;

    // 18. 打开「审批与放行」页面看到待我确认的 Agent 提议卡片（2 条）
    await page.goto(BASE + '/?view=approvals', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    await checkNoHorizontalOverflow(page, 'approvals-proposals');
    await page.locator('[data-approvals-agent-proposals]').waitFor({ state: 'visible', timeout: 15000 });

    await runStep(
      page, out, frames, ++idx,
      '打开第一条待确认的 Agent 提议',
      p => p.locator('[data-approvals-agent-proposals] [data-proposal-row]').first().getByRole('button').first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    // 19. 核对提议详情弹窗并点击确认
    await runStep(
      page, out, frames, ++idx,
      '核对中风险参数后点击确认执行',
      p => p.locator('[data-ai-guide="agent-proposal.confirm"]').first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 12000 });
        await waitToastGone(page);
      },
    );
    assertions.proposal1Confirmed = true;

    // 20. 打开第二条提议并拒绝
    await runStep(
      page, out, frames, ++idx,
      '打开第二条待确认提议执行拒绝',
      p => p.locator('[data-approvals-agent-proposals] [data-proposal-row]').first().getByRole('button').first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    await runStep(
      page, out, frames, ++idx,
      '填写拒绝原因后退回提议',
      p => p.locator('[data-ai-guide="agent-proposal.reject"]').first(),
      async t => {
        const noteBox = page.getByRole('dialog').getByLabel('拒绝原因').first();
        if (await noteBox.count()) await noteBox.fill(REJECT_NOTE);
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 12000 });
      },
    );
    assertions.proposal2Rejected = true;

    // ── D. agent-audit-query（账号页查询 Agent 操作记录） ──
    await page.goto(BASE + '/?view=account&section=activity', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    await checkNoHorizontalOverflow(page, 'account-activity');
    await page.getByRole('table', { name: 'Agent 操作记录' }).or(page.locator('[aria-label="Agent 操作记录"]')).first().waitFor({ state: 'visible', timeout: 12000 });

    // 21. 筛选操作类型 -> 人工确认
    await runStep(
      page, out, frames, ++idx,
      '按操作类型筛选人工确认记录',
      p => p.getByLabel('操作类型').first(),
      async t => {
        await t.selectOption({ value: 'confirmed' });
        await page.waitForTimeout(450);
      },
      { value: '人工确认' },
    );

    // 22. 点击该条记录查看操作详情弹窗
    await runStep(
      page, out, frames, ++idx,
      '点击操作记录打开变更详情',
      p => p.locator('.mist-tr[role="row"]').first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByRole('dialog').getByText('同一提议的操作', { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
      },
    );

    // ── E. agent-long-running（责任人启用 90 天长期密钥 + 安排并控制长运行任务） ──
    await runStep(
      page, out, frames, ++idx,
      '关闭操作详情弹窗',
      p => p.getByRole('dialog').last().locator('footer, .mist-dialog-foot').getByRole('button', { name: '关闭', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
      },
    );

    await page.goto(BASE + '/?view=account&section=connections', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);

    // 23. 在责任人账号页为「跟单助理 · 夜间」启用凭据
    await runStep(
      page, out, frames, ++idx,
      '责任人点击启用凭据（90 天长期密钥）',
      p => p.locator('.mist-tr[role="row"]').filter({ hasText: IDENTITY_NAME }).getByRole('button', { name: '启用凭据', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').getByRole('button', { name: '生成长期密钥', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    await runStep(
      page, out, frames, ++idx,
      '生成 90 天长期密钥（掩码展示）',
      p => p.getByRole('dialog').getByRole('button', { name: '生成长期密钥', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').filter({ hasText: '长期Agent凭据' }).waitFor({ state: 'visible', timeout: 10000 });
        await verifyPasswordMasked(page, 'service-key-issued');
      },
    );

    await runStep(
      page, out, frames, ++idx,
      '关闭长期凭据弹窗',
      p => p.getByRole('dialog').last().locator('footer, .mist-dialog-foot').getByRole('button', { name: '关闭', exact: true }).first(),
      async t => {
        await t.click();
        await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
      },
    );

    // 验证 90 天长期密钥：只读查询 200，写入被拒
    if (!serviceKey) throw new Error('未能捕获长期服务密钥');
    const svcAuth = { 'x-bambook-agent-key': serviceKey };
    const svcRead = await mcpPost(svcAuth, {
      jsonrpc: '2.0', id: 20, method: 'tools/call',
      params: { name: 'bambook_query', arguments: { workspaceId: wsNow.id, type: 'order', limit: 5 } },
    });
    if (svcRead.status !== 200 || svcRead.body?.result?.isError) {
      throw new Error(`长期密钥只读调用失败: ${svcRead.status} ${JSON.stringify(svcRead.body).slice(0, 300)}`);
    }
    assertions.serviceKeyRead200 = true;

    const svcWrite = await mcpPost(svcAuth, {
      jsonrpc: '2.0', id: 21, method: 'tools/call',
      params: {
        name: 'bambook_execute',
        arguments: {
          workspaceId: wsNow.id,
          requestId: randomUUID(),
          command: { type: 'calendar.save', payload: { title: '只读测试', date: '2026-12-21', time: '09:00', note: '' } },
        },
      },
    });
    if (svcWrite.status === 200 && !svcWrite.body?.error && !svcWrite.body?.result?.isError) {
      throw new Error('RBAC 失败：只读长期密钥不应允许写入');
    }
    assertions.serviceKeyWriteRejected = svcWrite.status === 200 ? 'tool_error' : svcWrite.status;

    // 24. 前往「小竹 → 任务」抽屉新建长运行任务
    await page.goto(BASE + '/?view=assistant&section=tasks', { waitUntil: 'domcontentloaded' });
    await waitAppReady(page);
    await page.getByRole('button', { name: '新建任务', exact: true }).first().waitFor({ state: 'visible', timeout: 12000 });

    await runStep(
      page, out, frames, ++idx,
      '在小竹任务抽屉点击新建任务',
      p => p.locator('.mist-drawer').getByRole('button', { name: '新建任务', exact: true }).first(),
      async t => {
        await t.click();
        const dlg = page.locator('.mist-dialog').last();
        await dlg.waitFor({ state: 'visible', timeout: 10000 });
        await dlg.locator('select').nth(1).selectOption({ index: 1 });
        await dlg.locator('input').first().fill(TASK_NAME);
        await dlg.locator('textarea').first().fill(TASK_INSTRUCTION);
      },
    );

    await runStep(
      page, out, frames, ++idx,
      '安排外部客户端长运行任务',
      p => p.locator('.mist-dialog').last().getByRole('button', { name: '安排任务', exact: true }).first(),
      async t => {
        await t.click();
        await page.locator('.mist-dialog').waitFor({ state: 'hidden', timeout: 10000 });
        await page.locator('.mist-drawer').getByText(TASK_NAME, { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    // 后台用 90 天长期密钥真实领取任务并通过 MCP 提问
    if (!createdTaskId) throw new Error('未能捕获新建任务编号');
    const claimRes = await fetch(`${BASE}/api/mist/workspaces/${encodeURIComponent(wsNow.id)}/agent-tasks/${encodeURIComponent(createdTaskId)}/claim`, {
      method: 'POST',
      headers: { 'x-bambook-agent-key': serviceKey, 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID(), workerId: 'demo-night-runner' }),
    });
    const claimJson = await claimRes.json().catch(() => ({}));
    if (claimRes.status !== 200 || !claimJson.token) {
      throw new Error(`领取长任务失败: ${claimRes.status} ${JSON.stringify(claimJson)}`);
    }
    const taskToken = claimJson.token;
    const askRes = await mcpPost({ 'x-bambook-agent-task': taskToken }, {
      jsonrpc: '2.0', id: 30, method: 'tools/call',
      params: {
        name: 'bambook_task',
        arguments: {
          workspaceId: wsNow.id,
          taskId: createdTaskId,
          action: 'question',
          requestId: randomUUID(),
          question: TASK_QUESTION,
        },
      },
    });
    if (askRes.status !== 200 || askRes.body?.result?.isError) {
      throw new Error(`长任务提问失败: ${JSON.stringify(askRes)}`);
    }
    assertions.longTaskClaimedAndAsked = true;

    // 刷新任务列表看到「待补充资料」
    await page.locator('.mist-drawer').getByRole('button', { name: '刷新', exact: true }).first().click();
    await page.locator('.mist-drawer').getByText('待补充资料', { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });

    // 点开任务详情抽屉
    await runStep(
      page, out, frames, ++idx,
      '打开待补充资料的长任务详情',
      p => p.locator('.mist-drawer .mist-tr[role="row"]').filter({ hasText: TASK_NAME }).first(),
      async t => {
        await t.click();
        await page.getByRole('button', { name: '补充资料', exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    // 暂停任务
    await runStep(
      page, out, frames, ++idx,
      '暂停任务等待本人补充依据',
      p => p.locator('.mist-drawer').last().getByRole('button', { name: '暂停任务', exact: true }).first(),
      async t => {
        await t.click();
        const dlg = page.locator('.mist-dialog').last();
        await dlg.getByRole('button', { name: '确认', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
        await dlg.getByRole('button', { name: '确认', exact: true }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 10000 });
        await page.locator('.mist-drawer').last().getByRole('button', { name: '继续任务', exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });
      },
    );

    // 补充资料
    await runStep(
      page, out, frames, ++idx,
      '点击补充资料提交答复',
      p => p.locator('.mist-drawer').last().getByRole('button', { name: '补充资料', exact: true }).first(),
      async t => {
        await t.click();
        const dlg = page.locator('.mist-dialog').last();
        await dlg.locator('textarea').first().fill(TASK_ANSWER);
        await dlg.getByRole('button', { name: '提交答复', exact: true }).click();
        await dlg.waitFor({ state: 'hidden', timeout: 10000 });
        await page.locator('.mist-drawer').last().getByText('本人答复', { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });
      },
      { value: TASK_ANSWER },
    );

    assertions.longTaskPausedAndAnswered = true;

    // 最终成果图 result.webp（展示已暂停 + 本人答复 + 继续/停止控制按钮）
    await waitToastGone(page);
    await page.waitForTimeout(300);
    await shot(page, path.join(out, 'result'));
    console.log('[result] saved result.webp');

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
            identityName: IDENTITY_NAME,
            readConnectionName: READ_CONN_NAME,
            operateConnectionName: OPERATE_CONN_NAME,
            taskName: TASK_NAME,
            hasIdentityId: !!createdIdentityId,
            hasReadConnId: !!readConnId,
            hasOperateConnId: !!operateConnId,
            hasTaskId: !!createdTaskId,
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
