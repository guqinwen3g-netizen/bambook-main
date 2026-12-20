#!/usr/bin/env node
/**
 * Wave 125 实景互动动画课独立采集脚本（第 99 课 · 一课抵六课）：
 * hr-and-org — 【管理员】组织架构、多小组业务范围与人事档案全生命周期
 *
 * 覆盖 wiki/matrix/coverage.json 中的 6 个未覆盖任务：
 *   - hr-teams            （人事管理 → 组织架构：新建小组、加入成员、移出成员保留部门、解散小组）
 *   - org-members         （公司管理 → 数据访问：公司成员核对与管理业务线勾选 member.groups.set）
 *   - org-team-scope      （公司管理 → 小组范围：添加条件、实时预览匹配、填写说明保存 teamScope.save）
 *   - hr-personnel        （人事管理 → 人员：花名册按部门与小组筛选查询）
 *   - hr-employee-file    （员工详情抽屉：建立员工档案、入职/转正/固定期限合同与工作地点）
 *   - hr-employment-event （办理在职变动：调岗调部门同步更新归属与在职变动留痕）
 *
 * 环境架构说明：
 *   HR 人事管理与小组范围仅在公司版（MIST_LOCAL_WORKSPACE=0 + PostgreSQL）提供；
 *   本脚本自建完全隔离的临时 PostgreSQL 集群（os.tmpdir + 随机高端口，绝不触碰 5432）、
 *   主 API、Mist API 与 Vite 前端（全部随机高端口，严禁触碰 3001），运行完毕在 finally 彻底停服并清理。
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resolvePrimaryRoot = () => {
  if (fs.existsSync(path.join(ROOT, 'node_modules/playwright/package.json'))) return ROOT;
  try {
    const commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim();
    return path.resolve(ROOT, commonDir, '..');
  } catch {
    return ROOT;
  }
};
const PRIMARY_ROOT = resolvePrimaryRoot();
const require = createRequire(path.join(PRIMARY_ROOT, 'package.json'));
const { chromium } = require('playwright');

const LESSON_DIR = 'hr-and-org';
const VIEWPORT = { width: 1440, height: 900 };
const DEMO_DOMAIN = 'demo-trade.test';
const ADMIN_EMAIL = `admin@${DEMO_DOMAIN}`;
const ADMIN_PASSWORD = 'DemoAdmin2026!';
const STAFF_PASSWORD = 'DemoStaff2026!';
const TARGET_CUSTOMER_NAME = 'Northwind Atelier AB';
const TARGET_TEAM_NAME = '欧洲演示组';
const TEMP_TEAM_NAME = '临时筹备组';
const HIRE_DATE = '2026-03-02';
const REGULAR_DATE = '2026-06-02';
const CONTRACT_END = '2029-03-01';
const WORK_LOCATION = '上海虹口';
const SCOPE_NOTE = '按欧洲客户成衣业务线协作';
const TRANSFER_REASON = '跨业务线轮岗支援面料二部';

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

function shanghaiToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = k => parts.find(p => p.type === k).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

async function getFreePort(exclude = new Set()) {
  for (let i = 0; i < 40; i++) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
      });
    });
    if (port > 10000 && port !== 3001 && port !== 5432 && !exclude.has(port)) {
      exclude.add(port);
      return port;
    }
  }
  throw new Error('无法分配隔离随机高端口');
}

function findPgBin() {
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
    if (fs.existsSync(path.join(dir, 'initdb')) && fs.existsSync(path.join(dir, 'pg_ctl'))) return dir;
  }
  const which = execFileSync('which', ['initdb'], { encoding: 'utf8' }).trim();
  return path.dirname(which);
}

async function withIsolatedCompanyStack(fn) {
  const SERVER_ROOT = path.join(ROOT, 'server');
  const PG_BIN = findPgBin();
  const used = new Set();
  const PG_PORT = await getFreePort(used);
  const MIST_PORT = await getFreePort(used);
  const MAIN_PORT = await getFreePort(used);
  const WEB_PORT = await getFreePort(used);
  const JWT_SECRET = `w125-l99-isolated-${randomUUID()}-${randomUUID()}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w125-l99-org-'));
  const pgData = path.join(tmpDir, 'pgdata');
  const pgLog = path.join(tmpDir, 'pg.log');
  const dbName = 'bambook_w125_l99';
  const dbUrl = `postgresql://postgres@127.0.0.1:${PG_PORT}/${dbName}`;
  let pgStarted = false;
  let apiChild = null;
  let viteServer = null;

  try {
    console.log(`[stack] isolated ports: PG=${PG_PORT} MAIN=${MAIN_PORT} MIST=${MIST_PORT} WEB=${WEB_PORT}`);
    execFileSync(path.join(PG_BIN, 'initdb'), ['-D', pgData, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--no-locale'], { stdio: 'pipe' });
    execFileSync(path.join(PG_BIN, 'pg_ctl'), ['-D', pgData, '-l', pgLog, '-o', `-p ${PG_PORT} -k ${tmpDir} -h 127.0.0.1`, 'start'], { stdio: 'pipe' });
    pgStarted = true;
    execFileSync(path.join(PG_BIN, 'createdb'), ['-h', '127.0.0.1', '-p', String(PG_PORT), '-U', 'postgres', dbName], { stdio: 'pipe' });

    const serverReq = createRequire(path.join(SERVER_ROOT, 'package.json'));
    const prismaCli = serverReq.resolve('prisma/build/index.js');
    const tsxCli = serverReq.resolve('tsx/cli');
    execFileSync(process.execPath, [prismaCli, 'db', 'push', '--skip-generate', '--accept-data-loss'], {
      cwd: SERVER_ROOT,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: 'pipe',
    });

    const bootCode = `
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import { PrismaClient } from '@prisma/client';
import { createCompany, companyRoleId } from './src/platform/companyProvisioning';
import { SYSTEM_ROLE_IDS } from './src/_shared/rolePermissionMatrix';
import { createMistServer } from './src/mist/server';
import { createAuthRouter } from './src/auth/route';
import { createAdminRouter } from './src/admin/route';
import { createHRRouter } from './src/hr/route';
import { createSupplierApprovalAuthorityRouter } from './src/procurement/supplierApprovalAuthorityRoute';
import { createAccountStatusGuard } from './src/auth/accountStatusGuard';
import { createCurrentSessionGuard } from './src/auth/currentSessionRevocation';
import { createAuthorizationSnapshotGuard } from './src/auth/authorizationSnapshotGuard';
import { createEmailService } from './src/auth/email';
import { createDbVerificationStore } from './src/auth/verificationDb';
import { installAuditCompanyStamp } from './src/audit/auditCompanyStamp';
import { globalErrorHandler } from './src/lib/asyncHandler';

const dbUrl = ${JSON.stringify(dbUrl)};
const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
installAuditCompanyStamp(prisma as any);

async function seedDemoCompany() {
  const pwAdmin = await bcrypt.hash(${JSON.stringify(ADMIN_PASSWORD)}, 10);
  const pwStaff = await bcrypt.hash(${JSON.stringify(STAFF_PASSWORD)}, 10);
  const adminId = 'user-demo-admin';
  const mgrId = 'user-demo-mgr';
  const salesAId = 'user-demo-sales-a';
  const salesBId = 'user-demo-sales-b';
  const finId = 'user-demo-fin';
  const logId = 'user-demo-log';
  const qcId = 'user-demo-qc';

  await prisma.userAccount.create({
    data: { id: adminId, displayName: '林知行', email: ${JSON.stringify(ADMIN_EMAIL)}, passwordHash: pwAdmin, status: 'active' },
  });
  const { company } = await createCompany(prisma as any, {
    slug: 'demo-trade-w125',
    name: '模拟演示外贸有限公司',
    legalName: '模拟演示外贸有限公司',
    englishName: 'Demo Textile Trading Co., Ltd.',
    seatLimit: 30,
    plan: 'standard',
    ownerUserId: adminId,
    ownerJobTitle: '总经理',
  });
  const rootDeptId = 'dept-company@' + company.id;

  const deptGarment = await prisma.department.create({
    data: {
      id: 'dept-garment-1',
      companyId: company.id,
      name: '成衣一部',
      parentId: rootDeptId,
      status: 'active',
      metadata: { businessAttributes: ['garment_business'] },
    },
  });
  const deptFabric = await prisma.department.create({
    data: {
      id: 'dept-fabric-2',
      companyId: company.id,
      name: '面料二部',
      parentId: rootDeptId,
      status: 'active',
      metadata: { businessAttributes: ['fabric_business'] },
    },
  });
  const deptShared = await prisma.department.create({
    data: {
      id: 'dept-shared-3',
      companyId: company.id,
      name: '财务储运部',
      parentId: rootDeptId,
      status: 'active',
      metadata: { businessAttributes: ['finance', 'logistics'] },
    },
  });

  await prisma.userAccount.update({ where: { id: adminId }, data: { primaryDeptId: rootDeptId } });
  await prisma.userRole.create({
    data: { id: crypto.randomUUID(), userId: adminId, roleId: companyRoleId(SYSTEM_ROLE_IDS.SUPER_ADMIN, company.id), departmentId: rootDeptId },
  });

  const staff = [
    { id: mgrId, name: '沈明远', email: 'manager@${DEMO_DOMAIN}', deptId: deptGarment.id, role: SYSTEM_ROLE_IDS.SALES, jobTitle: '业务主管' },
    { id: salesAId, name: '周澄', email: 'sales.a@${DEMO_DOMAIN}', deptId: deptGarment.id, role: SYSTEM_ROLE_IDS.SALES, jobTitle: '业务员' },
    { id: salesBId, name: '陈安', email: 'sales.b@${DEMO_DOMAIN}', deptId: deptFabric.id, role: SYSTEM_ROLE_IDS.SALES, jobTitle: '业务员' },
    { id: finId, name: '许宁', email: 'finance@${DEMO_DOMAIN}', deptId: deptShared.id, role: SYSTEM_ROLE_IDS.FINANCE, jobTitle: '财务' },
    { id: logId, name: '陆川', email: 'logistics@${DEMO_DOMAIN}', deptId: deptShared.id, role: SYSTEM_ROLE_IDS.LOGISTICS, jobTitle: '后勤单证' },
    { id: qcId, name: '顾青', email: 'qc@${DEMO_DOMAIN}', deptId: deptShared.id, role: SYSTEM_ROLE_IDS.QC, jobTitle: 'QC 检验员' },
  ];
  for (const s of staff) {
    await prisma.userAccount.create({
      data: { id: s.id, displayName: s.name, email: s.email, passwordHash: pwStaff, status: 'active', primaryDeptId: s.deptId },
    });
    await prisma.companyMember.create({
      data: { id: crypto.randomUUID(), companyId: company.id, userId: s.id, status: 'active', jobTitle: s.jobTitle, joinedAt: new Date() },
    });
    await prisma.userRole.create({
      data: { id: crypto.randomUUID(), userId: s.id, roleId: companyRoleId(s.role, company.id), departmentId: s.deptId },
    });
  }
  await prisma.department.update({ where: { id: deptGarment.id }, data: { headId: mgrId } });
  await prisma.team.create({
    data: { id: 'team-garment-a', name: '北美客户组', description: '成衣一部北美客户协作组', departmentId: deptGarment.id, status: 'active' },
  });
  const tempTeam = await prisma.team.create({
    data: { id: 'team-temp-prep', name: ${JSON.stringify(TEMP_TEAM_NAME)}, description: '筹备期临时协作组（演示解散）', departmentId: deptGarment.id, status: 'active' },
  });
  await prisma.teamMember.create({
    data: { id: crypto.randomUUID(), teamId: tempTeam.id, userId: salesAId, role: 'member' },
  });
  console.log('[w125-seed] company=' + company.id);
}

(async () => {
await seedDemoCompany();

const mainApp = express();
mainApp.use(cors({ origin: true, credentials: true }));
mainApp.use(express.json({ limit: '4mb' }));
mainApp.use(cookieParser());
mainApp.use(createAccountStatusGuard(prisma));
mainApp.use('/api', createCurrentSessionGuard(prisma));
mainApp.use('/api', createAuthorizationSnapshotGuard({ prisma, apiKeys: new Set(), apiKeyActors: new Map() }));
const emailSvc = createEmailService();
const verifyStore = createDbVerificationStore({ prisma });
mainApp.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'w125-main-api' }));
mainApp.use('/api/auth', createAuthRouter({ prisma, email: emailSvc, verification: verifyStore, requireEmailVerification: false, registerRateLimit: false }));
mainApp.use('/api/admin', createAdminRouter({ prisma, email: emailSvc, requireAuth: true, apiKeys: new Set() }));
mainApp.use('/api/hr', createHRRouter({ prisma, requireAuth: true, apiKeys: new Set() }));
mainApp.use('/api/v1/procurement/contracts/approval-authority', createSupplierApprovalAuthorityRouter({ prisma, requireAuth: true, apiKeys: new Set() }));
mainApp.use(globalErrorHandler);

const mistApp = createMistServer(prisma, { host: '127.0.0.1' });
const sMain = mainApp.listen(${MAIN_PORT}, '127.0.0.1', () => console.log('[w125-main] ready'));
const sMist = mistApp.listen(${MIST_PORT}, '127.0.0.1', () => console.log('[w125-mist] ready'));
const stop = async () => {
  sMain.close();
  sMist.close();
  await prisma.$disconnect().catch(() => {});
  process.exit(0);
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
})().catch(e => { console.error(e); process.exit(1); });
`;

    apiChild = spawn(process.execPath, [tsxCli, '-e', bootCode], {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        DATABASE_URL: dbUrl,
        JWT_SECRET,
        MIST_LOCAL_WORKSPACE: '0',
        MIST_HOST: '127.0.0.1',
        MIST_PORT: String(MIST_PORT),
        MIST_FILES_DIR: path.join(tmpDir, 'files'),
        MIST_MAIL_CREDENTIAL_DIR: path.join(tmpDir, 'mail'),
        BAMBOOK_AI_SUBSCRIPTION_DIR: path.join(tmpDir, 'ai'),
        BAMBOOK_MARKET_DIR: path.join(tmpDir, 'market'),
        MIST_MAIL_RECEIVER_ENABLED: '0',
        MIST_PLATFORM_AGENT_ENABLED: '0',
      },
      stdio: 'inherit',
    });

    for (let i = 0; i < 90; i++) {
      try {
        const [r1, r2] = await Promise.all([
          fetch(`http://127.0.0.1:${MAIN_PORT}/api/health`),
          fetch(`http://127.0.0.1:${MIST_PORT}/api/health`),
        ]);
        if (r1.ok && r2.ok) break;
      } catch {}
      if (i === 89) throw new Error('隔离公司全栈 API 启动超时');
      await new Promise(r => setTimeout(r, 300));
    }

    const prevCwd = process.cwd();
    process.chdir(ROOT);
    try {
      const { createServer } = await import(path.join(ROOT, 'node_modules/vite/dist/node/index.js'));
      viteServer = await createServer({
        root: ROOT,
        configFile: path.join(ROOT, 'vite.mist.config.ts'),
        server: {
          host: '127.0.0.1',
          port: WEB_PORT,
          strictPort: true,
          proxy: {
            '/api/mist': { target: `http://127.0.0.1:${MIST_PORT}`, changeOrigin: true, ws: true },
            '/api': { target: `http://127.0.0.1:${MAIN_PORT}`, changeOrigin: true },
          },
        },
        define: {
          'import.meta.env.VITE_MIST_REFERENCE': JSON.stringify('false'),
          'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api'),
        },
      });
      await viteServer.listen();
      const base = `http://127.0.0.1:${WEB_PORT}`;
      console.log(`[w125-web] ready on ${base}`);
      await fn(base, { mainPort: MAIN_PORT, mistPort: MIST_PORT, pgPort: PG_PORT });
    } finally {
      process.chdir(prevCwd);
    }
  } finally {
    try { await viteServer?.close(); } catch {}
    try { apiChild?.kill('SIGTERM'); } catch {}
    await new Promise(r => setTimeout(r, 500));
    if (pgStarted) {
      try {
        execFileSync(path.join(PG_BIN, 'pg_ctl'), ['-D', pgData, '-m', 'fast', 'stop'], { stdio: 'pipe' });
      } catch {}
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    console.log('✓ 隔离公司全栈与临时 PostgreSQL 已彻底关闭并清理');
  }
}

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 }).catch(() => {});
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
  await page.waitForTimeout(350);
}

async function loginAs(page, base, email, password) {
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);
  const emailInput = page.getByLabel('工作邮箱');
  if (await emailInput.isVisible({ timeout: 5000 }).catch(() => false)) {
    await emailInput.fill(email);
    await page.getByPlaceholder('输入密码').fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
  }
  await waitAppReady(page);
  const session = await page.evaluate(async () => {
    const r = await fetch('/api/mist/session');
    return r.json();
  });
  if (session?.mode === 'local') {
    throw new Error(`预期公司模式，实际为 local 模式：${JSON.stringify(session)}`);
  }
  return session;
}

async function apiJson(page, url, init = {}) {
  return page.evaluate(async ({ url, init }) => {
    const r = await fetch(url, {
      credentials: 'include',
      headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers || {}) },
      ...init,
    });
    const text = await r.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = { raw: text }; }
    return { status: r.status, body };
  }, { url, init });
}

async function getCompanyWorkspace(page) {
  const res = await apiJson(page, '/api/mist/workspaces');
  let ws = res.body?.workspaces?.[0];
  if (!ws) {
    const created = await apiJson(page, '/api/mist/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name: '模拟演示外贸有限公司' }),
    });
    if (created.status >= 400) {
      const def = await apiJson(page, '/api/mist/workspaces/default');
      ws = def.body?.workspace || def.body;
    } else {
      ws = created.body?.workspace || created.body;
    }
  }
  if (!ws?.id) throw new Error(`找不到公司工作区：${JSON.stringify(res)}`);
  const detail = await apiJson(page, `/api/mist/workspaces/${encodeURIComponent(ws.id)}`);
  return detail.body?.workspace || detail.body;
}

async function postCommand(page, wsId, revision, command) {
  return apiJson(page, `/api/mist/workspaces/${encodeURIComponent(wsId)}/commands`, {
    method: 'POST',
    body: JSON.stringify({ requestId: randomUUID(), expectedRevision: revision, command }),
  });
}

async function mustCmd(page, command, label) {
  const ws = await getCompanyWorkspace(page);
  const res = await postCommand(page, ws.id, ws.revision, command);
  if (res.status >= 400) throw new Error(`${label} 失败 (${res.status}): ${JSON.stringify(res.body)}`);
  return res.body?.result || res.body?.receipt?.result || {};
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

async function navItem(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(300);
  }
  const loc = page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true }).first();
  const groupClosed = await loc.evaluate(el => {
    const grp = el.closest('.mist-nav-group');
    return !!grp && grp.getAttribute('data-closed') === 'true';
  }).catch(() => false);
  if (groupClosed) {
    await loc.evaluate(el => {
      const grp = el.closest('.mist-nav-group');
      const h = grp?.querySelector('.mist-nav-head');
      if (h instanceof HTMLElement) h.click();
    });
    await page.waitForTimeout(350);
  }
  return loc;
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
  await page.waitForTimeout(260);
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
  if (options.afterMs) await page.waitForTimeout(options.afterMs);
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const today = shanghaiToday();
  const assertions = {};

  await withIsolatedCompanyStack(async (base, ports) => {
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message || String(err)));

    try {
      // 1. 以总经理/管理员登录隔离公司服务器，并通过真实命令预置客户与订单（供小组范围实时预览）
      const adminSession = await loginAs(page, base, ADMIN_EMAIL, ADMIN_PASSWORD);
      assertions.edition = { mode: adminSession?.mode ?? 'company', localMode: !!adminSession?.localMode };

      const cust = await mustCmd(page, {
        type: 'market.customer.create',
        payload: {
          input: {
            name: TARGET_CUSTOMER_NAME,
            country: 'SE',
            city: 'Stockholm',
            industry: '服装零售',
            ownerId: 'user-demo-sales-a',
            grade: 'A',
            currency: 'USD',
            terms: 'T/T 30',
            incoterm: 'FOB',
            categories: '针织成衣',
            creditLimit: 50000,
            since: '2026-01-10',
          },
        },
      }, '预置客户 Northwind Atelier AB');
      const customerId = cust.id;

      await mustCmd(page, {
        type: 'order.create',
        payload: {
          type: 'garment',
          tradeScope: 'export',
          customerId,
          season: 'SS27',
          currency: 'USD',
          due: '2027-02-28',
          ownerId: 'user-demo-sales-a',
          lines: [
            {
              name: 'SS27 针织圆领外套',
              style: 'NW-2701',
              img: { kind: 'color', value: '#4a6b82' },
              qty: 1200,
              unit: '件',
              price: 18.5,
            },
          ],
        },
      }, '预置演示成衣订单');

      // 重新载入确保前端状态同步最新客户与订单
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);

      const frames = [];
      let n = 1;
      const step = (label, locatorFn, actFn, options) => runStep(page, out, frames, n++, label, locatorFn, actFn, options);

      // ══ Part A：hr-teams（建立小组、加入成员、移出成员保留部门、解散小组）══
      await step('打开人事管理', p => navItem(p, '管理', '人事管理'), l => l.click(), { afterMs: 700 });
      await step('点开成衣一部', p => p.locator('main [role=row]', { hasText: '成衣一部' }).first(), l => l.click(), { afterMs: 600 });
      await step('点击新建小组', p => p.getByRole('dialog').last().getByRole('button', { name: '新建小组', exact: true }), l => l.click(), { afterMs: 500 });
      await step('填写小组名称：欧洲演示组', p => p.getByRole('dialog').last().getByLabel(/小组名称/), l => l.fill(TARGET_TEAM_NAME), { value: TARGET_TEAM_NAME });
      await step('保存新建小组', p => p.getByRole('dialog').last().getByRole('button', { name: '保存', exact: true }), l => l.click(), { afterMs: 1100 });
      await step('打开欧洲演示组抽屉', p => p.getByRole('dialog').last().locator('[role=row]', { hasText: TARGET_TEAM_NAME }).first(), l => l.click(), { afterMs: 900 });
      await step('选择要加入的成员：沈明远', p => p.getByRole('dialog').last().getByLabel('选择成员', { exact: true }), async l => {
        const val = await l.evaluate(sel => {
          const opt = [...sel.options].find(o => o.text.includes('沈明远'));
          if (!opt) throw new Error('候选成员下拉中未找到 沈明远');
          return opt.value;
        });
        await l.selectOption(val);
      }, { value: '沈明远' });
      await step('点击加入沈明远', p => p.getByRole('dialog').last().getByRole('button', { name: '加入', exact: true }), l => l.click(), { afterMs: 900 });
      await step('返回成衣一部抽屉', p => p.getByRole('dialog').last().getByRole('button', { name: '返回部门', exact: true }), l => l.click(), { afterMs: 600 });
      await step('打开临时筹备组抽屉', p => p.getByRole('dialog').last().locator('[role=row]', { hasText: TEMP_TEAM_NAME }).first(), l => l.click(), { afterMs: 800 });
      await step('点击周澄旁的移出', p => p.getByRole('dialog').last().locator('p', { hasText: '周澄' }).getByRole('button', { name: '移出', exact: true }), l => l.click(), { afterMs: 400 });
      await step('确认移出成员（保留部门归属）', p => p.getByRole('dialog').last().getByRole('button', { name: '确认', exact: true }), l => l.click(), { afterMs: 900 });
      await step('点击解散临时筹备组', p => p.getByRole('dialog').last().getByRole('button', { name: '解散小组', exact: true }), l => l.click(), { afterMs: 400 });
      await step('确认解散小组', p => p.getByRole('dialog').last().getByRole('button', { name: '确认', exact: true }), l => l.click(), { afterMs: 1000 });

      // ══ Part B：org-members（公司管理 → 数据访问 → 管理业务线）══
      await step('打开公司管理', p => navItem(p, '管理', '公司管理'), l => l.click(), { afterMs: 900 });
      await step('切换到数据访问分区', p => p.locator('main').getByRole('button', { name: '数据访问', exact: true }), l => l.click(), { afterMs: 700 });
      await step('为沈明远勾选管理业务线：成衣', p => {
        const row = p.locator('main .mist-setting-row', { hasText: '沈明远' }).first();
        return row.locator('label', { hasText: '成衣' }).first();
      }, async (l, p) => {
        const cb = l.locator('input[type=checkbox]');
        await l.click();
        await p.waitForFunction(el => el instanceof HTMLInputElement && el.checked, await cb.elementHandle(), { timeout: 10000 });
      }, { afterMs: 900 });

      // ══ Part C：org-team-scope（公司管理 → 小组范围）══
      await step('切换到小组范围分区', p => p.locator('main').getByRole('button', { name: '小组范围', exact: true }), l => l.click(), { afterMs: 900 });
      await step('调整欧洲演示组范围', p => {
        const row = p.locator('main .mist-setting-row', { hasText: TARGET_TEAM_NAME }).first();
        return row.getByRole('button', { name: '调整范围', exact: true });
      }, l => l.click(), { afterMs: 700 });
      await step('点击添加条件', p => p.locator('main').getByRole('button', { name: '添加条件', exact: true }), l => l.click(), { afterMs: 500 });
      await step('选择条件客户：Northwind Atelier AB', p => p.locator('main').getByLabel('条件 1 客户', { exact: true }), async l => {
        const val = await l.evaluate((sel, target) => {
          const opt = [...sel.options].find(o => o.text.includes(target));
          if (!opt) throw new Error(`客户下拉中未找到 ${target}`);
          return opt.value;
        }, TARGET_CUSTOMER_NAME);
        await l.selectOption(val);
      }, { value: TARGET_CUSTOMER_NAME, afterMs: 900 });
      await step('选择条件业务线：成衣', p => p.locator('main').getByLabel('条件 1 业务线', { exact: true }), async l => {
        await l.selectOption('garment');
      }, { value: '成衣', afterMs: 1000 });
      await step('填写范围调整说明', p => p.locator('main').getByLabel('调整说明', { exact: true }), l => l.fill(SCOPE_NOTE), { value: SCOPE_NOTE });
      await step('保存小组数据范围', p => p.locator('main').getByRole('button', { name: '保存范围', exact: true }), l => l.click(), { afterMs: 1200 });

      // ══ Part D：hr-personnel（按部门、小组查询人员）══
      await step('返回人事管理', p => navItem(p, '管理', '人事管理'), l => l.click(), { afterMs: 700 });
      await step('切换到人员花名册', p => p.locator('main').getByRole('tab', { name: '人员', exact: true }), l => l.click(), { afterMs: 800 });
      await step('按部门筛选：成衣一部', p => p.locator('main').getByLabel('部门筛选', { exact: true }), async l => {
        const val = await l.evaluate(sel => {
          const opt = [...sel.options].find(o => o.text.includes('成衣一部'));
          if (!opt) throw new Error('部门筛选中未找到 成衣一部');
          return opt.value;
        });
        await l.selectOption(val);
      }, { value: '成衣一部', afterMs: 600 });
      await step('按小组关键词搜索：欧洲演示组', p => p.locator('main').getByLabel('搜索人员', { exact: true }), l => l.fill(TARGET_TEAM_NAME), { value: TARGET_TEAM_NAME, afterMs: 600 });
      await step('清空搜索查看成衣一部全员', p => p.locator('main').getByLabel('搜索人员', { exact: true }), l => l.fill(''), { value: '', afterMs: 600 });

      // ══ Part E：hr-employee-file（建立员工档案：入职、转正、固定期限合同）══
      await step('点开员工周澄详情', p => p.locator('main [role=row]', { hasText: '周澄' }).first(), l => l.click(), { afterMs: 900 });
      await step('点击建立员工档案', p => p.getByRole('dialog').last().getByRole('button', { name: '建立员工档案', exact: true }), l => l.click(), { afterMs: 500 });
      await step('填写入职日期', p => p.getByRole('dialog').last().getByLabel(/入职日期/), l => l.fill(HIRE_DATE), { value: HIRE_DATE });
      await step('填写转正日期', p => p.getByRole('dialog').last().getByLabel(/转正日期/), l => l.fill(REGULAR_DATE), { value: REGULAR_DATE });
      await step('选择合同类型：固定期限', p => p.getByRole('dialog').last().getByLabel('合同类型', { exact: true }), l => l.selectOption('FixedTerm'), { value: '固定期限' });
      await step('填写合同到期日', p => p.getByRole('dialog').last().getByLabel(/合同到期/), l => l.fill(CONTRACT_END), { value: CONTRACT_END });
      await step('填写工作地点', p => p.getByRole('dialog').last().getByLabel(/工作地点/), l => l.fill(WORK_LOCATION), { value: WORK_LOCATION });
      await step('保存员工档案', p => p.getByRole('dialog').last().getByRole('button', { name: '保存', exact: true }), l => l.click(), { afterMs: 1200 });

      // ══ Part F：hr-employment-event（办理调岗/调部门在职变动）══
      await step('点击办理在职变动', p => p.getByRole('dialog').last().getByRole('button', { name: '办理在职变动', exact: true }), l => l.click(), { afterMs: 500 });
      await step('选择变动类型：调岗', p => p.getByRole('dialog').last().getByLabel('变动类型', { exact: true }), l => l.selectOption('Transfer'), { value: '调岗', afterMs: 400 });
      await step('选择调入部门：面料二部', p => p.getByRole('dialog').last().getByLabel('调入部门', { exact: true }), async l => {
        const val = await l.evaluate(sel => {
          const opt = [...sel.options].find(o => o.text.includes('面料二部'));
          if (!opt) throw new Error('调入部门下拉中未找到 面料二部');
          return opt.value;
        });
        await l.selectOption(val);
      }, { value: '面料二部', afterMs: 500 });
      await step('填写调岗原因说明', p => p.getByRole('dialog').last().getByLabel(/原因/), l => l.fill(TRANSFER_REASON), { value: TRANSFER_REASON });
      await step('确认办理调岗', p => p.getByRole('dialog').last().getByRole('button', { name: '确认调岗', exact: true }), l => l.click(), { afterMs: 1300 });

      // 捕获最终结果帧 result.webp（滚动抽屉以完整展示员工档案核心字段 + 全部 3 条在职变动记录）
      await waitToastGone(page);
      await page.evaluate(() => {
        const dlg = [...document.querySelectorAll('[role=dialog]')].pop();
        const body = dlg?.querySelector('.mist-drawer-body') || dlg;
        if (body) body.scrollTop = body.scrollHeight;
      });
      await page.waitForTimeout(450);
      await shot(page, path.join(out, 'result'));

      // ══ 正向业务与数据库状态断言 ══
      const teamsRes = await apiJson(page, '/api/hr/teams');
      const allTeams = teamsRes.body?.teams || [];
      const euroTeam = allTeams.find(t => t.name === TARGET_TEAM_NAME);
      const tempTeam = allTeams.find(t => t.name === TEMP_TEAM_NAME);
      if (!euroTeam || euroTeam.status === 'dissolved') throw new Error('正向断言失败：欧洲演示组未正常创建');
      const euroActiveMembers = (euroTeam.members || []).filter(m => !m.leftAt).map(m => m.userId);
      if (!euroActiveMembers.includes('user-demo-mgr')) throw new Error('正向断言失败：沈明远未加入欧洲演示组');
      if (tempTeam && tempTeam.status !== 'dissolved') throw new Error('正向断言失败：临时筹备组未解散');

      const wsFinal = await getCompanyWorkspace(page);
      const rawMemberGroups = wsFinal.state?.memberGroups;
      const mgrGroups = Array.isArray(rawMemberGroups)
        ? (rawMemberGroups.find(g => g?.userId === 'user-demo-mgr')?.groups || [])
        : (rawMemberGroups?.['user-demo-mgr'] || wsFinal.state?.members?.find(m => m.userId === 'user-demo-mgr')?.groups || []);
      if (!mgrGroups.includes('garment')) throw new Error(`正向断言失败：沈明远 memberGroups 未含 garment: ${JSON.stringify(rawMemberGroups)}`);
      const savedScope = (wsFinal.state?.teamScopes || []).find(s => s.teamId === euroTeam.id);
      if (!savedScope || !savedScope.conditions?.length || savedScope.conditions[0].customerId !== customerId || savedScope.conditions[0].line !== 'garment') {
        throw new Error(`正向断言失败：小组范围未正确保存: ${JSON.stringify(savedScope)}`);
      }

      // 空条件范围保存反向校验（422 / VALIDATION）
      const emptyScopeRes = await postCommand(page, wsFinal.id, wsFinal.revision, {
        type: 'teamScope.save',
        payload: { teamId: euroTeam.id, conditions: [{}], picks: [], exclusions: [] },
      });
      if (emptyScopeRes.status < 400) {
        throw new Error(`反向断言失败：空条件小组范围不应允许保存，实际 ${emptyScopeRes.status}`);
      }
      assertions.emptyScopeRejected = { status: emptyScopeRes.status, body: emptyScopeRes.body?.error || emptyScopeRes.body };

      const profileRes = await apiJson(page, '/api/hr/employees/user-demo-sales-a');
      const prof = profileRes.body?.profile;
      if (!prof || prof.employmentStatus !== 'Regular' || prof.contractType !== 'FixedTerm' || prof.contractEnd !== CONTRACT_END) {
        throw new Error(`正向断言失败：员工档案异常: ${JSON.stringify(prof)}`);
      }
      const evRes = await apiJson(page, '/api/hr/employment-events?userId=user-demo-sales-a');
      const evRows = evRes.body?.events || [];
      if (evRows.length < 3) throw new Error(`正向断言失败：预期至少 3 条在职变动记录，实际 ${evRows.length}`);
      const personnelRes = await apiJson(page, '/api/hr/personnel');
      const zhou = (personnelRes.body?.personnel || []).find(p => p.id === 'user-demo-sales-a');
      if (!zhou || zhou.department !== '面料二部') {
        throw new Error(`正向断言失败：周澄部门未同步调为面料二部: ${JSON.stringify(zhou)}`);
      }

      assertions.positive = {
        teamCreated: euroTeam.name,
        teamMembers: euroActiveMembers.length,
        tempTeamDissolved: !tempTeam || tempTeam.status === 'dissolved',
        mgrGroups,
        savedScopeConditions: savedScope.conditions.length,
        savedScopeHistory: savedScope.history?.length || 0,
        employeeNo: prof.employeeNo,
        employmentStatus: prof.employmentStatus,
        contractEnd: prof.contractEnd,
        eventsCount: evRows.length,
        transferredToDept: zhou.department,
      };

      // ══ 1280×800 横向溢出检查 ══
      await page.setViewportSize({ width: 1280, height: 800 });
      const overflow1280 = {};
      for (const [key, url] of [
        ['hr-org', `${base}/?view=hr&section=org`],
        ['hr-people', `${base}/?view=hr&section=people`],
        ['settings-access', `${base}/?view=company-settings&section=access`],
        ['settings-teams', `${base}/?view=company-settings&section=teams`],
      ]) {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await waitAppReady(page);
        const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        overflow1280[key] = ov;
        if (ov > 2) throw new Error(`1280×800 页面 ${key} 存在横向溢出：${ov}px`);
      }
      assertions.overflow1280 = overflow1280;
      await page.setViewportSize(VIEWPORT);

      // ══ 反向 RBAC 断言（真实多角色独立登录会话，后端 403 + 界面隐藏）══
      const rbacRoles = [
        { key: 'finance', email: `finance@${DEMO_DOMAIN}`, password: STAFF_PASSWORD, canReadHr: true },
        { key: 'manager', email: `manager@${DEMO_DOMAIN}`, password: STAFF_PASSWORD, canReadHr: false },
        { key: 'sales', email: `sales.a@${DEMO_DOMAIN}`, password: STAFF_PASSWORD, canReadHr: false },
        { key: 'qc', email: `qc@${DEMO_DOMAIN}`, password: STAFF_PASSWORD, canReadHr: false },
        { key: 'logistics', email: `logistics@${DEMO_DOMAIN}`, password: STAFF_PASSWORD, canReadHr: false },
      ];
      const rbacResults = {};
      for (const role of rbacRoles) {
        const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
        const rp = await ctx.newPage();
        try {
          await loginAs(rp, base, role.email, role.password);
          const getPersonnel = await apiJson(rp, '/api/hr/personnel');
          const postTeam = await apiJson(rp, '/api/hr/teams', {
            method: 'POST',
            body: JSON.stringify({ name: '越权测试组', departmentId: 'dept-garment-1' }),
          });
          const putEmp = await apiJson(rp, '/api/hr/employees/user-demo-sales-a', {
            method: 'PUT',
            body: JSON.stringify({ workLocation: '越权修改' }),
          });
          const postEvt = await apiJson(rp, '/api/hr/employment-events', {
            method: 'POST',
            body: JSON.stringify({ userId: 'user-demo-sales-a', type: 'Regularize', effectiveDate: today }),
          });
          const wsRole = await apiJson(rp, '/api/mist/workspaces');
          const wsId = wsRole.body?.workspaces?.[0]?.id || wsFinal.id;
          const wsDetail = await apiJson(rp, `/api/mist/workspaces/${encodeURIComponent(wsId)}`);
          const rev = wsDetail.body?.workspace?.revision ?? wsDetail.body?.revision ?? 0;
          const teamScopeCmd = await postCommand(rp, wsId, rev, {
            type: 'teamScope.save',
            payload: { teamId: euroTeam.id, conditions: [{ line: 'garment' }], picks: [], exclusions: [] },
          });
          const memberGroupsCmd = await postCommand(rp, wsId, rev, {
            type: 'member.groups.set',
            payload: { userId: 'user-demo-mgr', groups: ['fabric'] },
          });
          const expectReadStatus = role.canReadHr ? 200 : 403;
          if (getPersonnel.status !== expectReadStatus) {
            throw new Error(`RBAC 断言失败：${role.key} GET /api/hr/personnel 预期 ${expectReadStatus}，实际 ${getPersonnel.status}`);
          }
          for (const [label, res] of [
            ['POST /api/hr/teams', postTeam],
            ['PUT /api/hr/employees', putEmp],
            ['POST /api/hr/employment-events', postEvt],
            ['teamScope.save', teamScopeCmd],
            ['member.groups.set', memberGroupsCmd],
          ]) {
            if (res.status !== 403) {
              throw new Error(`RBAC 断言失败：${role.key} ${label} 预期 403，实际 ${res.status}`);
            }
          }
          await rp.goto(`${base}/?view=company-settings&section=teams`, { waitUntil: 'domcontentloaded' });
          await waitAppReady(rp);
          const hasTeamScopeNav = await rp.locator('main').getByRole('button', { name: '小组范围', exact: true }).isVisible().catch(() => false);
          if (hasTeamScopeNav) {
            throw new Error(`RBAC UI 泄露：${role.key} 不应看到「小组范围」入口`);
          }
          await rp.goto(`${base}/?view=hr&section=org`, { waitUntil: 'domcontentloaded' });
          await waitAppReady(rp);
          const hasCreateDeptBtn = await rp.locator('main').getByRole('button', { name: '新建部门', exact: true }).isVisible().catch(() => false);
          if (hasCreateDeptBtn) {
            throw new Error(`RBAC UI 泄露：${role.key} 不应看到「新建部门」按钮`);
          }
          rbacResults[role.key] = {
            hrRead: getPersonnel.status,
            hrCreateTeam: postTeam.status,
            hrSaveEmployee: putEmp.status,
            hrRecordEvent: postEvt.status,
            teamScopeSave: teamScopeCmd.status,
            memberGroupsSet: memberGroupsCmd.status,
            teamScopeTabHidden: !hasTeamScopeNav,
            createDeptBtnHidden: !hasCreateDeptBtn,
          };
        } finally {
          await ctx.close();
        }
      }
      assertions.rbac = rbacResults;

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
              edition: 'company-isolated-postgres',
              ports: { pg: 'ephemeral', main: 'ephemeral', mist: 'ephemeral', web: 'ephemeral', touched3001: false, touched5432: false },
              assertions,
            },
          },
          null,
          2,
        ) + '\n',
      );
      console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR}`);
      console.log(`(used ephemeral ports PG=${ports.pgPort} MAIN=${ports.mainPort} MIST=${ports.mistPort} WEB=${ports.webPort})`);
    } finally {
      await page.close();
      await browser.close();
    }
  });
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
