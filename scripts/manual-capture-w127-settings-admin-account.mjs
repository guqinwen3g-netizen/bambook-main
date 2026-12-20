#!/usr/bin/env node
/**
 * Wave 127 实景互动动画课独立采集脚本（MEGA L104 · 八合一）：
 * settings-admin-account — 【管理员】个人账号、账号安全、自定义岗位、审计日志与公司/本机设置
 *
 * 覆盖 wiki/matrix/coverage.json 中的全部剩余 8 项任务：
 *   1. account-page           （我的账号：本人资料、部门/小组、`打开手册` 进入 /manual/）
 *   2. admin-account-security （公司管理 → 账号：保护提示、停用→拒登断言→重新启用→重置密码→临时密码脱敏截图与改密断言）
 *   3. admin-roles            （公司管理 → 岗位与权限：新建、编辑、调整权限、删除自定义岗位）
 *   4. admin-audit-log        （公司管理 → 审计日志：按对象筛选「账号」「岗位」核对记录）
 *   5. settings-basic         （公司管理 → 公司资料与单据抬头：空值失焦拦截“须为1至120字”、恢复保存、修改默认币种 CNY）
 *   6. settings-notify        （公司管理 → 通知：开关“出运准备提醒”并服务端读回 false / true）
 *   7. settings-activity      （公司管理 → 设置记录：核对时间、操作人与变更内容）
 *   8. settings-local         （本机版独立实例 → 公司管理 → 本机设置：错误邮箱拦截“显示邮箱格式不正确”与正确保存读回）
 *
 * 隔离与安全保证：
 *   - 阶段一（任务 1–7）：自建临时 PostgreSQL 集群（os.tmpdir + 随机高端口，绝不碰 :5432）+ 主 API + Mist API + Vite（均随机高端口，绝不碰 :3001），结束后立即停服并删除临时目录。
 *   - 阶段二（任务 8）：另起独立本机版 Mist API（MIST_LOCAL_WORKSPACE=1 + os.tmpdir 独立目录）+ Vite（均随机高端口，绝不碰 :3001/:8082），结束后彻底清理。
 *   - 临时密码弹窗截图前做 DOM 脱敏遮挡（••••••••••••），不在截图与 capture.json 中泄露明文密码。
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

const LESSON_DIR = 'settings-admin-account';
const VIEWPORT = { width: 1440, height: 900 };

// 纯虚构公司与员工数据
const DOMAIN = 'xinglan.example';
const COMPANY_NAME = '星澜织造贸易有限公司';
const COMPANY_DISPLAY_UPDATED = '星澜织造贸易';
const COMPANY_SLUG = 'xinglan-trade-w127';
const ADMIN_NAME = '林知行';
const ADMIN_EMAIL = `owner@${DOMAIN}`;
const ADMIN_PASSWORD = 'XinglanAdmin2026!';
const STAFF_PASSWORD = 'XinglanStaff2026!';
const TARGET_TEAM_NAME = '欧美客户组';
const NEW_ROLE_NAME = '跟单专员';
const EDITED_ROLE_NAME = '成衣跟单专员';
const LOCAL_PROFILE_NAME = '林知行';
const LOCAL_PROFILE_EMAIL = `owner@${DOMAIN}`;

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

async function getFreePort(exclude = new Set()) {
  for (let i = 0; i < 60; i++) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
      });
    });
    if (port > 10000 && port !== 3001 && port !== 5432 && port !== 8082 && !exclude.has(port)) {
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

async function waitForHealth(urls, timeoutMs = 40000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const results = await Promise.all(urls.map(u => fetch(u)));
      if (results.every(r => r.ok)) return;
    } catch {}
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error(`等待隔离服务就绪超时：${urls.join(', ')}`);
}

async function withIsolatedCompanyStack(fn) {
  const SERVER_ROOT = path.join(ROOT, 'server');
  const PG_BIN = findPgBin();
  const used = new Set();
  const PG_PORT = await getFreePort(used);
  const MIST_PORT = await getFreePort(used);
  const MAIN_PORT = await getFreePort(used);
  const WEB_PORT = await getFreePort(used);
  const JWT_SECRET = `w127-l104-isolated-${randomUUID()}-${randomUUID()}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w127-l104-pg-'));
  const pgData = path.join(tmpDir, 'pgdata');
  const pgLog = path.join(tmpDir, 'pg.log');
  const viteCache = path.join(tmpDir, 'vite-cache');
  const dbName = 'bambook_w127_l104';
  const dbUrl = `postgresql://postgres@127.0.0.1:${PG_PORT}/${dbName}`;
  let pgStarted = false;
  let apiChild = null;
  let viteServer = null;

  try {
    console.log(`[company] isolated ports: PG=${PG_PORT} MAIN=${MAIN_PORT} MIST=${MIST_PORT} WEB=${WEB_PORT}`);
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

async function seedCompany() {
  const pwAdmin = await bcrypt.hash(${JSON.stringify(ADMIN_PASSWORD)}, 10);
  const pwStaff = await bcrypt.hash(${JSON.stringify(STAFF_PASSWORD)}, 10);
  const adminId = 'user-xl-owner';
  const mgrId = 'user-xl-mgr';
  const salesAId = 'user-xl-sales-a';
  const salesBId = 'user-xl-sales-b';
  const finId = 'user-xl-fin';
  const logId = 'user-xl-log';
  const qcId = 'user-xl-qc';

  await prisma.userAccount.create({
    data: { id: adminId, displayName: ${JSON.stringify(ADMIN_NAME)}, email: ${JSON.stringify(ADMIN_EMAIL)}, passwordHash: pwAdmin, status: 'active' },
  });
  const { company } = await createCompany(prisma as any, {
    slug: ${JSON.stringify(COMPANY_SLUG)},
    name: ${JSON.stringify(COMPANY_NAME)},
    legalName: ${JSON.stringify(COMPANY_NAME)},
    englishName: 'XingLan Textile Trading Co., Ltd.',
    seatLimit: 30,
    plan: 'standard',
    ownerUserId: adminId,
    ownerJobTitle: '总经理',
  });
  const rootDeptId = 'dept-company@' + company.id;

  const deptGarment = await prisma.department.create({
    data: {
      id: 'dept-xl-garment',
      companyId: company.id,
      name: '成衣一部',
      parentId: rootDeptId,
      status: 'active',
      metadata: { businessAttributes: ['garment_business'] },
    },
  });
  const deptFabric = await prisma.department.create({
    data: {
      id: 'dept-xl-fabric',
      companyId: company.id,
      name: '面料二部',
      parentId: rootDeptId,
      status: 'active',
      metadata: { businessAttributes: ['fabric_business'] },
    },
  });
  const deptShared = await prisma.department.create({
    data: {
      id: 'dept-xl-shared',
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
    { id: mgrId, name: '沈明远', email: 'manager@${DOMAIN}', deptId: deptGarment.id, role: SYSTEM_ROLE_IDS.SALES_MANAGER, jobTitle: '业务主管' },
    { id: salesAId, name: '周澄', email: 'sales.a@${DOMAIN}', deptId: deptGarment.id, role: SYSTEM_ROLE_IDS.SALES, jobTitle: '业务员' },
    { id: salesBId, name: '陈安', email: 'sales.b@${DOMAIN}', deptId: deptFabric.id, role: SYSTEM_ROLE_IDS.SALES, jobTitle: '业务员' },
    { id: finId, name: '许宁', email: 'finance@${DOMAIN}', deptId: deptShared.id, role: SYSTEM_ROLE_IDS.FINANCE, jobTitle: '财务' },
    { id: logId, name: '陆川', email: 'logistics@${DOMAIN}', deptId: deptShared.id, role: SYSTEM_ROLE_IDS.LOGISTICS, jobTitle: '后勤单证' },
    { id: qcId, name: '顾青', email: 'qc@${DOMAIN}', deptId: deptShared.id, role: SYSTEM_ROLE_IDS.QC, jobTitle: 'QC 检验员' },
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
  const euroTeam = await prisma.team.create({
    data: { id: 'team-xl-euro', name: ${JSON.stringify(TARGET_TEAM_NAME)}, description: '成衣一部核心客户协作组', departmentId: deptGarment.id, status: 'active' },
  });
  await prisma.teamMember.createMany({
    data: [
      { id: crypto.randomUUID(), teamId: euroTeam.id, userId: adminId, role: 'lead' },
      { id: crypto.randomUUID(), teamId: euroTeam.id, userId: mgrId, role: 'member' },
      { id: crypto.randomUUID(), teamId: euroTeam.id, userId: salesAId, role: 'member' },
    ],
  });
  console.log('[w127-seed] company=' + company.id);
}

(async () => {
await seedCompany();

const mainApp = express();
mainApp.use(cors({ origin: true, credentials: true }));
mainApp.use(express.json({ limit: '4mb' }));
mainApp.use(cookieParser());
mainApp.use(createAccountStatusGuard(prisma));
mainApp.use('/api', createCurrentSessionGuard(prisma));
mainApp.use('/api', createAuthorizationSnapshotGuard({ prisma, apiKeys: new Set(), apiKeyActors: new Map() }));
const emailSvc = createEmailService();
const verifyStore = createDbVerificationStore({ prisma });
mainApp.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'w127-main-api' }));
mainApp.use('/api/auth', createAuthRouter({ prisma, email: emailSvc, verification: verifyStore, requireEmailVerification: false, registerRateLimit: false }));
mainApp.use('/api/admin', createAdminRouter({ prisma, email: emailSvc, requireAuth: true, apiKeys: new Set() }));
mainApp.use('/api/hr', createHRRouter({ prisma, requireAuth: true, apiKeys: new Set() }));
mainApp.use('/api/v1/procurement/contracts/approval-authority', createSupplierApprovalAuthorityRouter({ prisma, requireAuth: true, apiKeys: new Set() }));
mainApp.use(globalErrorHandler);

const mistApp = createMistServer(prisma, { host: '127.0.0.1' });
const sMain = mainApp.listen(${MAIN_PORT}, '127.0.0.1', () => console.log('[w127-main] ready'));
const sMist = mistApp.listen(${MIST_PORT}, '127.0.0.1', () => console.log('[w127-mist] ready'));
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

    await waitForHealth([
      `http://127.0.0.1:${MAIN_PORT}/api/health`,
      `http://127.0.0.1:${MIST_PORT}/api/health`,
    ]);

    const prevCwd = process.cwd();
    process.chdir(ROOT);
    try {
      const { createServer } = await import(path.join(ROOT, 'node_modules/vite/dist/node/index.js'));
      viteServer = await createServer({
        root: ROOT,
        configFile: path.join(ROOT, 'vite.mist.config.ts'),
        cacheDir: viteCache,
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
      console.log(`[company-web] ready on ${base}`);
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
    console.log('✓ 阶段一公司全栈与临时 PostgreSQL 已彻底关闭并清理');
  }
}

async function withIsolatedLocalStack(fn) {
  const SERVER_ROOT = path.join(ROOT, 'server');
  const used = new Set();
  const MIST_PORT = await getFreePort(used);
  const WEB_PORT = await getFreePort(used);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w127-l104-local-'));
  const localDataDir = path.join(tmpDir, 'mist-local');
  const viteCache = path.join(tmpDir, 'vite-cache');
  fs.mkdirSync(localDataDir, { recursive: true });
  let apiChild = null;
  let viteServer = null;

  try {
    console.log(`[local] isolated ports: MIST=${MIST_PORT} WEB=${WEB_PORT}`);
    const serverReq = createRequire(path.join(SERVER_ROOT, 'package.json'));
    const tsxCli = serverReq.resolve('tsx/cli');
    const bootCode = `
import { createMistLocalRuntime } from './src/mist/local';
import { createMistServer } from './src/mist/server';

const local = createMistLocalRuntime({
  host: '127.0.0.1',
  directory: ${JSON.stringify(localDataDir)},
  env: { ...process.env, MIST_LOCAL_WORKSPACE: '1', NODE_ENV: 'development' },
});
const app = createMistServer(undefined, { local, host: '127.0.0.1' });
const srv = app.listen(${MIST_PORT}, '127.0.0.1', () => console.log('[w127-local-mist] ready'));
const stop = () => { srv.close(); process.exit(0); };
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
`;
    apiChild = spawn(process.execPath, [tsxCli, '-e', bootCode], {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        MIST_LOCAL_WORKSPACE: '1',
        MIST_HOST: '127.0.0.1',
        MIST_PORT: String(MIST_PORT),
        MIST_MAIL_RECEIVER_ENABLED: '0',
        MIST_PLATFORM_AGENT_ENABLED: '0',
      },
      stdio: 'inherit',
    });

    await waitForHealth([`http://127.0.0.1:${MIST_PORT}/api/health`]);

    const prevCwd = process.cwd();
    process.chdir(ROOT);
    try {
      const { createServer } = await import(path.join(ROOT, 'node_modules/vite/dist/node/index.js'));
      viteServer = await createServer({
        root: ROOT,
        configFile: path.join(ROOT, 'vite.mist.config.ts'),
        cacheDir: viteCache,
        server: {
          host: '127.0.0.1',
          port: WEB_PORT,
          strictPort: true,
          proxy: {
            '/api/mist': { target: `http://127.0.0.1:${MIST_PORT}`, changeOrigin: true, ws: true },
            '/api': { target: `http://127.0.0.1:${MIST_PORT}`, changeOrigin: true },
          },
        },
        define: {
          'import.meta.env.VITE_MIST_REFERENCE': JSON.stringify('false'),
          'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api'),
        },
      });
      await viteServer.listen();
      const base = `http://127.0.0.1:${WEB_PORT}`;
      console.log(`[local-web] ready on ${base}`);
      await fn(base, { mistPort: MIST_PORT, webPort: WEB_PORT });
    } finally {
      process.chdir(prevCwd);
    }
  } finally {
    try { await viteServer?.close(); } catch {}
    try { apiChild?.kill('SIGTERM'); } catch {}
    await new Promise(r => setTimeout(r, 400));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    console.log('✓ 阶段二本机版独立实例与临时数据目录已彻底关闭并清理');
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
      const hasText = !!main && (main.textContent || '').trim().length > 8;
      return hasSkel || !hasText;
    });
    if (!busy) break;
    await page.waitForTimeout(200);
  }
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(300);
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
  const session = await page.evaluate(async () => (await fetch('/api/mist/session')).json());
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

async function apiLoginRaw(base, email, password) {
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = { raw: text }; }
  return { status: r.status, body };
}

async function getWorkspace(page) {
  const res = await apiJson(page, '/api/mist/workspaces');
  const ws = res.body?.workspaces?.[0] || (await apiJson(page, '/api/mist/workspaces/default')).body?.workspace;
  if (!ws?.id) throw new Error(`找不到工作区：${JSON.stringify(res)}`);
  const detail = await apiJson(page, `/api/mist/workspaces/${encodeURIComponent(ws.id)}`);
  return detail.body?.workspace || detail.body;
}

async function postCommand(page, wsId, revision, command) {
  return apiJson(page, `/api/mist/workspaces/${encodeURIComponent(wsId)}/commands`, {
    method: 'POST',
    body: JSON.stringify({ requestId: randomUUID(), expectedRevision: revision, command }),
  });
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
  await page.waitForTimeout(200);
}

async function waitForHitTarget(target) {
  await target.waitFor({ state: 'visible', timeout: 20000 });
  await target.evaluate(el => {
    const r = el.getBoundingClientRect();
    if (r.top < 16 || r.left < 0 || r.bottom > innerHeight - 60 || r.right > innerWidth) {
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
    const sample = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let minL = 255, maxL = 0;
    const stride = Math.max(4, Math.floor(sample.length / 4 / 20000) * 4);
    for (let i = 0; i < sample.length; i += stride) {
      const l = 0.299 * sample[i] + 0.587 * sample[i + 1] + 0.114 * sample[i + 2];
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
    return {
      webp: canvas.toDataURL('image/webp', 0.86).split(',')[1],
      blank: (maxL - minL) < 10,
      minL: Math.round(minL),
      maxL: Math.round(maxL),
    };
  }, png);
  if (blank) throw new Error(`截图疑似纯色空白帧（阻断）：${file}.webp (minL=${minL}, maxL=${maxL})`);
  const buf = Buffer.from(webp, 'base64');
  if (buf.length < 6144) throw new Error(`截图异常过小（阻断）：${file}.webp (${buf.length} bytes)`);
  fs.writeFileSync(file + '.webp', buf);
}

async function runStep(page, out, frames, label, locatorFn, actFn, options = {}) {
  const index = frames.length + 1;
  const target = await locatorFn(page);
  await waitForHitTarget(target);
  await page.mouse.move(0, 0);
  if (!options.keepToast) await waitToastGone(page);
  await page.waitForTimeout(250);
  if (options.beforeShot) await options.beforeShot(page, target);
  const rawBox = await target.boundingBox();
  const box = clampTarget(rawBox, label);
  const image = String(index).padStart(2, '0');
  await shot(page, path.join(out, image));
  frames.push({
    image: `${image}.webp`,
    target: box,
    ...(options.value !== undefined ? { value: options.value } : {}),
  });
  console.log(`[step ${image}] ${label} box=${JSON.stringify(box)}`);
  if (options.afterShot) await options.afterShot(page, target);
  await actFn(target, page);
  await waitAppReady(page);
  if (options.afterMs) await page.waitForTimeout(options.afterMs);
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const frames = [];
  const assertions = {};
  const pageErrors = [];

  // ════════════════════════════════════════════════════════════════
  // 阶段一：隔离公司版（PostgreSQL）— 任务 1..7 + 5 角色反向 RBAC
  // ════════════════════════════════════════════════════════════════
  await withIsolatedCompanyStack(async (base, ports) => {
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('pageerror', err => pageErrors.push(`[company] ${err.message || String(err)}`));

    try {
      const adminSession = await loginAs(page, base, ADMIN_EMAIL, ADMIN_PASSWORD);
      assertions.companyEdition = { mode: adminSession?.mode ?? 'company', localMode: !!adminSession?.localMode };

      // 先确保工作区初始化并记住原始公司名
      const initialWs = await getWorkspace(page);
      if (!initialWs?.id) throw new Error('工作区未就绪');

      // ─── 1. account-page（01..04）───
      // 01: 点击左下角本人头像卡片进入「我的账号」
      await runStep(
        page,
        out,
        frames,
        '点击左下角账号卡片进入我的账号',
        p => p.locator('.mist-me').first(),
        t => t.click(),
        { afterMs: 500 },
      );

      // 02: 查看个人资料、部门与小组
      await runStep(
        page,
        out,
        frames,
        '核对个人资料、公司、部门与所属小组',
        p => p.locator('main .mist-kv').first(),
        async () => {},
      );

      // 03: 高亮「我的账号」卡片里的「打开手册」按钮并真正点击打开新窗口核验 /manual/
      const manualBtn = page.locator('main .mist-card a.mist-btn').filter({ hasText: '打开手册' }).first();
      const manualHref = await manualBtn.getAttribute('href');
      if (!manualHref || !manualHref.includes('/manual/')) {
        throw new Error(`打开手册链接异常：${manualHref}`);
      }
      const popupPromise = context.waitForEvent('page', { timeout: 25000 });
      await runStep(
        page,
        out,
        frames,
        '点击「打开手册」进入员工使用手册',
        p => p.locator('main .mist-card a.mist-btn').filter({ hasText: '打开手册' }).first(),
        t => t.click(),
      );
      const manualPage = await popupPromise;
      await manualPage.waitForLoadState('domcontentloaded', { timeout: 30000 });
      await manualPage.waitForTimeout(1200);
      const manualUrlNow = manualPage.url();
      if (!manualUrlNow.includes('/manual/')) throw new Error(`使用手册页面 URL 异常：${manualUrlNow}`);
      // 04: 真实截图 /manual/ 页面（按实际可见章节标题高亮）
      const targetManual = manualPage.locator('h1:visible, h2:visible').first();
      await targetManual.waitFor({ state: 'visible', timeout: 20000 });
      const manualHeading = (await targetManual.textContent().catch(() => ''))?.trim() || '';
      const rawManualBox = await targetManual.boundingBox();
      const manualBox = clampTarget(rawManualBox, '使用手册标题');
      const manualIdx = String(frames.length + 1).padStart(2, '0');
      await shot(manualPage, path.join(out, manualIdx));
      frames.push({ image: `${manualIdx}.webp`, target: manualBox });
      console.log(`[step ${manualIdx}] 核对员工使用手册首页 url=${manualUrlNow} heading=${manualHeading}`);
      assertions.accountPage = { manualUrl: manualUrlNow, manualHeading, openedRealTab: true };
      await manualPage.close();

      // ─── 2. admin-account-security（05..13）───
      // 05: 点击左侧「公司管理」
      await runStep(
        page,
        out,
        frames,
        '打开左侧「公司管理」',
        p => navItem(p, '管理', '公司管理'),
        t => t.click(),
        { afterMs: 600 },
      );

      // 06: 先点开管理员本人行验证「不能停用自己」保护提示（截一帧）
      await runStep(
        page,
        out,
        frames,
        '点开管理员本人账号查看保护状态',
        p => p.locator('main [role=row]').filter({ hasText: ADMIN_NAME }).first(),
        t => t.click(),
        { afterMs: 400 },
      );

      // 07: 高亮「不能停用自己」禁用按钮，然后关闭抽屉再点开「周澄」
      await runStep(
        page,
        out,
        frames,
        '确认管理员自身显示「不能停用自己」',
        p => p.getByRole('dialog').last().getByRole('button', { name: '不能停用自己' }).first(),
        async (_, p) => {
          await p.keyboard.press('Escape');
          await p.waitForTimeout(350);
          await p.locator('main [role=row]').filter({ hasText: '周澄' }).first().click();
          await p.waitForTimeout(400);
        },
      );

      // 08: 在周澄详情抽屉点击「停用账号」
      await runStep(
        page,
        out,
        frames,
        '在周澄详情抽屉点击「停用账号」',
        p => p.getByRole('dialog').last().getByRole('button', { name: '停用账号', exact: true }).first(),
        t => t.click(),
        { afterMs: 350 },
      );

      // 09: 在确认弹窗点击红色「确认」停用账号
      await runStep(
        page,
        out,
        frames,
        '核对停用影响提示并点击「确认」',
        p => p.getByRole('dialog').last().getByRole('button', { name: '确认', exact: true }).first(),
        t => t.click(),
        { afterMs: 700 },
      );

      // 真实断言：停用后周澄登录被拒
      const loginAfterDisable = await apiLoginRaw(base, `sales.a@${DOMAIN}`, STAFF_PASSWORD);
      if (loginAfterDisable.status < 400) {
        throw new Error(`停用账号后仍可登录！status=${loginAfterDisable.status}`);
      }

      // 10: 确认抽屉显示「已停用」与「重新启用」按钮，点击「重新启用」
      await runStep(
        page,
        out,
        frames,
        '确认状态为已停用并点击「重新启用」',
        p => p.getByRole('dialog').last().getByRole('button', { name: '重新启用', exact: true }).first(),
        async (t, p) => {
          await t.click();
          await p.waitForTimeout(300);
          await p.getByRole('dialog').last().getByRole('button', { name: '确认', exact: true }).click();
          await p.waitForTimeout(600);
        },
      );

      const loginAfterEnable = await apiLoginRaw(base, `sales.a@${DOMAIN}`, STAFF_PASSWORD);
      if (loginAfterEnable.status !== 200) {
        throw new Error(`重新启用后周澄无法登录：status=${loginAfterEnable.status} body=${JSON.stringify(loginAfterEnable.body)}`);
      }

      // 11: 在启用抽屉点击「重置密码」
      await runStep(
        page,
        out,
        frames,
        '在启用账号抽屉点击「重置密码」',
        p => p.getByRole('dialog').last().getByRole('button', { name: '重置密码', exact: true }).first(),
        t => t.click(),
        { afterMs: 350 },
      );

      // 12: 在确认框点击「确认」生成临时密码
      await runStep(
        page,
        out,
        frames,
        '核对重置密码提醒并点击「确认」',
        p => p.getByRole('dialog').last().getByRole('button', { name: '确认', exact: true }).first(),
        t => t.click(),
        { afterMs: 600 },
      );

      // 13: 临时密码弹窗（截图前 DOM 脱敏，严禁泄露明文密码！）
      let tempPasswordCaptured = '';
      await runStep(
        page,
        out,
        frames,
        '临时密码弹窗（已脱敏遮挡）并点击「已转交」',
        p => p.getByRole('dialog').last().getByRole('button', { name: '已转交', exact: true }).first(),
        t => t.click(),
        {
          beforeShot: async p => {
            tempPasswordCaptured = await p.evaluate(() => {
              const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
              const top = dialogs[dialogs.length - 1] || document;
              const mono = top.querySelector('.mist-mono, code, pre');
              if (!mono) return '';
              const orig = (mono.textContent || '').trim();
              mono.setAttribute('data-orig-len', String(orig.length));
              mono.textContent = '••••••••••••';
              return orig;
            });
            if (!tempPasswordCaptured) throw new Error('未找到临时密码弹窗内容');
          },
          afterShot: async p => {
            await p.evaluate(() => {
              const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
              const top = dialogs[dialogs.length - 1] || document;
              const mono = top.querySelector('.mist-mono, code, pre');
              if (mono) mono.textContent = '••••••••••••';
            });
          },
          afterMs: 500,
        },
      );

      // 真实断言：旧密码失效，临时密码登录须先改密
      const oldPwLogin = await apiLoginRaw(base, `sales.a@${DOMAIN}`, STAFF_PASSWORD);
      if (oldPwLogin.status < 400) throw new Error('重置密码后旧密码仍可登录');
      const tempPwLogin = await apiLoginRaw(base, `sales.a@${DOMAIN}`, tempPasswordCaptured);
      const mustChange = !!(
        tempPwLogin.body?.mustChangePassword ||
        tempPwLogin.body?.user?.mustChangePassword ||
        tempPwLogin.body?.requirePasswordChange
      );
      if (tempPwLogin.status !== 200 || !mustChange) {
        throw new Error(`临时密码登录未要求首改密：status=${tempPwLogin.status} mustChange=${mustChange} body=${JSON.stringify(Object.keys(tempPwLogin.body || {}))}`);
      }
      assertions.accountSecurity = {
        disableBlocksLogin: loginAfterDisable.status,
        enableRestoresLogin: loginAfterEnable.status,
        oldPasswordRejected: oldPwLogin.status,
        tempPasswordLoginStatus: tempPwLogin.status,
        tempPasswordRequiresChange: mustChange,
        tempPasswordMaskedInScreenshot: true,
      };
      // 清除内存引用
      tempPasswordCaptured = '';
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);

      // ─── 3. admin-roles（14..25）───
      // 14: 切换到「岗位与权限」
      await runStep(
        page,
        out,
        frames,
        '切换到左侧「岗位与权限」分区',
        p => p.locator('main').getByRole('button', { name: '岗位与权限', exact: true }).first(),
        t => t.click(),
        { afterMs: 600 },
      );

      // 15: 点击「新建岗位」
      await runStep(
        page,
        out,
        frames,
        '点击右上角「新建岗位」',
        p => p.locator('main').getByRole('button', { name: '新建岗位', exact: true }).first(),
        t => t.click(),
        { afterMs: 500 },
      );

      // 16: 填写岗位名称「跟单专员」
      await runStep(
        page,
        out,
        frames,
        '填写自定义岗位名称「跟单专员」',
        p => p.getByRole('dialog').last().locator('input[aria-label="岗位名称"]').first(),
        async (t, p) => {
          await t.fill(NEW_ROLE_NAME);
          await p.getByRole('dialog').last().locator('textarea[aria-label="岗位说明"]').fill('协助业务团队跟进订单交期与大货进度');
          await p.waitForTimeout(250);
        },
        { value: NEW_ROLE_NAME },
      );

      // 17: 选择「参照岗位」自动套用常见模板
      const templateSelect = page.getByRole('dialog').last().locator('select[aria-label="参照岗位"]').first();
      const templateValue = await templateSelect.evaluate(sel => {
        const opts = Array.from(sel.options);
        const merch = opts.find(o => o.text.includes('跟单员')) || opts.find(o => o.value && !o.value.includes('super'));
        return merch ? merch.value : '';
      });
      if (!templateValue) throw new Error('未找到可用参照岗位模板');
      const templateLabel = await templateSelect.evaluate((sel, val) => {
        const opt = Array.from(sel.options).find(o => o.value === val);
        return opt ? opt.text : val;
      }, templateValue);
      await runStep(
        page,
        out,
        frames,
        '选择参照岗位模板自动填充权限',
        p => p.getByRole('dialog').last().locator('select[aria-label="参照岗位"]').first(),
        t => t.selectOption(templateValue),
        { value: templateLabel, afterMs: 400 },
      );

      // 18: 点击「创建岗位（N 项权限）」
      await runStep(
        page,
        out,
        frames,
        '点击「创建岗位」保存自定义岗位',
        p => p.getByRole('dialog').last().getByRole('button', { name: /创建岗位/ }).first(),
        t => t.click(),
        { afterMs: 700 },
      );

      // 19: 在列表中点击新建岗位行的「编辑」
      await runStep(
        page,
        out,
        frames,
        '点击新建岗位「跟单专员」的「编辑」按钮',
        p => p.locator('main [role=row]').filter({ hasText: NEW_ROLE_NAME }).getByRole('button', { name: `编辑「${NEW_ROLE_NAME}」` }).first(),
        t => t.click(),
        { afterMs: 400 },
      );

      // 20: 改名为「成衣跟单专员」并保存
      await runStep(
        page,
        out,
        frames,
        '修改岗位名称为「成衣跟单专员」',
        p => p.getByRole('dialog').last().locator('input[aria-label="岗位名称"]').first(),
        async (t, p) => {
          await t.fill(EDITED_ROLE_NAME);
          await p.waitForTimeout(200);
        },
        { value: EDITED_ROLE_NAME },
      );
      await runStep(
        page,
        out,
        frames,
        '点击「保存」完成岗位改名',
        p => p.getByRole('dialog').last().getByRole('button', { name: '保存', exact: true }).first(),
        t => t.click(),
        { afterMs: 600 },
      );

      // 21: 点击「调整权限」打开权限抽屉核对并保存一项微调（留存权限审计记录）
      await runStep(
        page,
        out,
        frames,
        '点击「成衣跟单专员」的「调整权限」',
        p => p.locator('main [role=row]').filter({ hasText: EDITED_ROLE_NAME }).getByRole('button', { name: '调整权限', exact: true }).first(),
        t => t.click(),
        { afterMs: 600 },
      );
      // 23: 在权限抽屉里把一个当前为「不可用」的模块切为「查看」，再点击保存并确认调整
      const permTargetBtn = await page.evaluate(() => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
        const top = dialogs[dialogs.length - 1];
        if (!top) return null;
        const rows = Array.from(top.querySelectorAll('.mist-col > .mist-row'));
        for (const r of rows) {
          const btns = Array.from(r.querySelectorAll('button'));
          const noneBtn = btns.find(b => b.textContent?.trim() === '不可用' && b.getAttribute('aria-pressed') === 'true');
          const readBtn = btns.find(b => b.textContent?.trim() === '查看');
          if (noneBtn && readBtn) {
            const label = r.querySelector('span')?.textContent?.trim() || '';
            return label;
          }
        }
        return null;
      });
      if (!permTargetBtn) throw new Error('未找到可从「不可用」切换为「查看」的模块权限行');
      await runStep(
        page,
        out,
        frames,
        `核对模块权限清单并将「${permTargetBtn}」设为「查看」`,
        p => p.getByRole('dialog').last().locator('.mist-row', { hasText: permTargetBtn }).getByRole('button', { name: '查看', exact: true }).first(),
        async (t, p) => {
          await t.click();
          await p.waitForTimeout(300);
          await p.getByRole('dialog').last().getByRole('button', { name: /保存（新增/ }).first().click();
          await p.waitForTimeout(350);
          await p.getByRole('dialog').last().getByRole('button', { name: '确认调整', exact: true }).click();
          await p.waitForTimeout(700);
        },
        { value: `${permTargetBtn}：查看` },
      );

      // 24: 删除自定义岗位「成衣跟单专员」
      await runStep(
        page,
        out,
        frames,
        '点击「删除」准备移除自定义岗位',
        p => p.locator('main [role=row]').filter({ hasText: EDITED_ROLE_NAME }).getByRole('button', { name: `删除「${EDITED_ROLE_NAME}」` }).first(),
        t => t.click(),
        { afterMs: 350 },
      );
      await runStep(
        page,
        out,
        frames,
        '确认删除自定义岗位「成衣跟单专员」',
        p => p.getByRole('dialog').last().getByRole('button', { name: '删除岗位', exact: true }).first(),
        t => t.click(),
        { afterMs: 700 },
      );

      const rolesAfter = await apiJson(page, '/api/admin/roles');
      const roleStillExists = (rolesAfter.body?.roles || []).some(r => r.name === EDITED_ROLE_NAME || r.name === NEW_ROLE_NAME);
      if (roleStillExists) throw new Error('删除岗位后列表仍存在该岗位');
      assertions.adminRoles = {
        createdName: NEW_ROLE_NAME,
        editedName: EDITED_ROLE_NAME,
        adjustedModule: permTargetBtn,
        deletedCleanly: !roleStillExists,
      };

      // ─── 4. admin-audit-log（23..25）───
      // 23: 切换到「审计日志」
      await runStep(
        page,
        out,
        frames,
        '切换到左侧「审计日志」分区',
        p => p.locator('main').getByRole('button', { name: '审计日志', exact: true }).first(),
        t => t.click(),
        { afterMs: 600 },
      );

      // 24: 按对象筛选「账号」
      await runStep(
        page,
        out,
        frames,
        '按对象筛选「账号」查看停用、启用与重置密码记录',
        p => p.locator('main select[aria-label="审计对象"]').first(),
        t => t.selectOption('UserAccount'),
        { value: '账号', afterMs: 500 },
      );

      // 25: 按对象筛选「岗位」
      await runStep(
        page,
        out,
        frames,
        '按对象筛选「岗位」查看新建、编辑、改权与删除记录',
        p => p.locator('main select[aria-label="审计对象"]').first(),
        t => t.selectOption('Role'),
        { value: '岗位', afterMs: 500 },
      );

      const auditUserRes = await apiJson(page, '/api/admin/audit-logs?limit=50&targetType=UserAccount');
      const auditRoleRes = await apiJson(page, '/api/admin/audit-logs?limit=50&targetType=Role');
      const userActions = new Set((auditUserRes.body?.logs || []).map(l => l.action));
      const roleActions = new Set((auditRoleRes.body?.logs || []).map(l => l.action));
      const hasDisableAudit = userActions.has('disable_company_account') || userActions.has('disable_account');
      const hasEnableAudit = userActions.has('enable_company_account') || userActions.has('reactivate_user');
      if (!hasDisableAudit || !hasEnableAudit || !userActions.has('reset_password')) {
        throw new Error(`账号审计缺少预期记录：${JSON.stringify([...userActions])}`);
      }
      if (!roleActions.has('create_role') || !roleActions.has('update_role') || !roleActions.has('delete_role')) {
        throw new Error(`岗位审计缺少预期记录：${JSON.stringify([...roleActions])}`);
      }
      assertions.auditLog = {
        userAuditTotal: auditUserRes.body?.total ?? 0,
        roleAuditTotal: auditRoleRes.body?.total ?? 0,
        userActions: [...userActions],
        roleActions: [...roleActions],
      };

      // ─── 5. settings-basic（26..29）───
      // 26: 切换到「公司资料与单据抬头」
      await runStep(
        page,
        out,
        frames,
        '切换到左侧「公司资料与单据抬头」分区',
        p => p.locator('main').getByRole('button', { name: '公司资料与单据抬头', exact: true }).first(),
        t => t.click(),
        { afterMs: 500 },
      );

      // 27: 清空「公司显示名称」失焦触发“须为1至120字”校验拦截
      await runStep(
        page,
        out,
        frames,
        '清空公司显示名称并失焦触发空值拦截',
        p => p.locator('main input[aria-label="公司显示名称"]').first(),
        async (t, p) => {
          await t.fill('');
          await t.blur();
          await p.waitForTimeout(400);
        },
        { value: '' },
      );

      const emptyErrText = await page.locator('main').innerText();
      if (!emptyErrText.includes('须为1至120字')) {
        throw new Error('公司显示名称清空失焦后未出现「须为1至120字」校验提示');
      }

      // 28: 截一张带错误横幅的图，然后恢复并保存为「星澜织造贸易」
      await runStep(
        page,
        out,
        frames,
        '看到「须为1至120字」提示后恢复有效名称并失焦保存',
        p => p.locator('main input[aria-label="公司显示名称"]').first(),
        async (t, p) => {
          await t.fill(COMPANY_DISPLAY_UPDATED);
          await t.blur();
          await p.waitForTimeout(700);
        },
        { value: COMPANY_DISPLAY_UPDATED },
      );

      // 29: 修改「默认币种」为 CNY
      await runStep(
        page,
        out,
        frames,
        '将默认币种改为 CNY 并自动保存',
        p => p.locator('main select[aria-label="默认币种"]').first(),
        t => t.selectOption('CNY'),
        { value: 'CNY', afterMs: 700 },
      );

      const wsAfterBasic = await getWorkspace(page);
      if (wsAfterBasic.state?.settings?.workspaceName !== COMPANY_DISPLAY_UPDATED) {
        throw new Error(`公司显示名称未持久化：${wsAfterBasic.state?.settings?.workspaceName}`);
      }
      if (wsAfterBasic.state?.settings?.companyProfile?.defaultCurrency !== 'CNY') {
        throw new Error(`默认币种未持久化：${wsAfterBasic.state?.settings?.companyProfile?.defaultCurrency}`);
      }
      assertions.settingsBasic = {
        emptyValidationText: '公司显示名称须为1至120字',
        savedWorkspaceName: wsAfterBasic.state.settings.workspaceName,
        savedDefaultCurrency: wsAfterBasic.state.settings.companyProfile.defaultCurrency,
      };

      // ─── 6. settings-notify（30..32）───
      // 30: 切换到「通知」分区
      await runStep(
        page,
        out,
        frames,
        '切换到左侧「通知」分区',
        p => p.locator('main .mist-wizard').getByRole('button', { name: '通知', exact: true }).first(),
        t => t.click(),
        { afterMs: 500 },
      );

      // 31: 关闭「出运准备提醒」
      await runStep(
        page,
        out,
        frames,
        '关闭「出运准备提醒」开关',
        p => p.locator('main label.mist-switch').filter({ has: p.getByRole('switch', { name: '出运准备提醒' }) }).first(),
        t => t.click(),
        { afterMs: 700 },
      );
      const wsNotifyOff = await getWorkspace(page);
      if (wsNotifyOff.state?.settings?.notifications?.shipping !== false) {
        throw new Error('出运准备提醒关闭后服务端读回不为 false');
      }

      // 32: 重新开启「出运准备提醒」
      await runStep(
        page,
        out,
        frames,
        '重新开启「出运准备提醒」开关',
        p => p.locator('main label.mist-switch').filter({ has: p.getByRole('switch', { name: '出运准备提醒' }) }).first(),
        t => t.click(),
        { afterMs: 700 },
      );
      const wsNotifyOn = await getWorkspace(page);
      if (wsNotifyOn.state?.settings?.notifications?.shipping !== true) {
        throw new Error('出运准备提醒开启后服务端读回不为 true');
      }
      assertions.settingsNotify = {
        shippingAfterOff: wsNotifyOff.state.settings.notifications.shipping,
        shippingAfterOn: wsNotifyOn.state.settings.notifications.shipping,
      };

      // ─── 7. settings-activity（33..34）───
      // 33: 切换到「设置记录」分区
      await runStep(
        page,
        out,
        frames,
        '切换到左侧「设置记录」分区',
        p => p.locator('main .mist-wizard').getByRole('button', { name: '设置记录', exact: true }).first(),
        t => t.click(),
        { afterMs: 500 },
      );

      // 34: 高亮设置变更记录表格（含操作人与北京时间）
      await runStep(
        page,
        out,
        frames,
        '核对公司设置变更记录（时间、操作人与变更内容）',
        p => p.locator('main [role=table], main .mist-table').first(),
        async () => {},
      );
      const activityEvents = (wsNotifyOn.state?.events || []).filter(e => e.entityType === 'settings');
      if (activityEvents.length < 3) {
        throw new Error(`预期至少 3 条设置变更记录，实际 ${activityEvents.length}`);
      }
      assertions.settingsActivity = {
        count: activityEvents.length,
        latestActor: activityEvents[0]?.actor,
        sampleTexts: activityEvents.slice(0, 4).map(e => e.text),
      };

      // ══ 1280×800 横向溢出检查 ══
      await page.setViewportSize({ width: 1280, height: 800 });
      const overflow1280 = {};
      for (const [key, url] of [
        ['account', `${base}/?view=account&section=profile`],
        ['accounts', `${base}/?view=company-settings&section=accounts`],
        ['jobs', `${base}/?view=company-settings&section=jobs`],
        ['audit', `${base}/?view=company-settings&section=audit`],
        ['profile', `${base}/?view=company-settings&section=profile`],
        ['notify', `${base}/?view=company-settings&section=notify`],
        ['activity', `${base}/?view=company-settings&section=activity`],
      ]) {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await waitAppReady(page);
        const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        overflow1280[key] = ov;
        if (ov > 2) throw new Error(`1280×800 页面 ${key} 横向溢出：${ov}px`);
      }
      assertions.overflow1280 = overflow1280;
      await page.setViewportSize(VIEWPORT);

      // ══ 反向 RBAC 断言（5 个非管理员角色独立会话，全部 403）══
      const rbacRoles = [
        { key: 'sales', email: `sales.b@${DOMAIN}`, password: STAFF_PASSWORD },
        { key: 'sales_manager', email: `manager@${DOMAIN}`, password: STAFF_PASSWORD },
        { key: 'qc', email: `qc@${DOMAIN}`, password: STAFF_PASSWORD },
        { key: 'logistics', email: `logistics@${DOMAIN}`, password: STAFF_PASSWORD },
        { key: 'finance', email: `finance@${DOMAIN}`, password: STAFF_PASSWORD },
      ];
      const rbacResults = {};
      for (const role of rbacRoles) {
        const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
        const rp = await ctx.newPage();
        try {
          await loginAs(rp, base, role.email, role.password);
          const disableRes = await apiJson(rp, '/api/admin/users/user-xl-sales-a/disable-account', { method: 'POST', body: '{}' });
          const resetRes = await apiJson(rp, '/api/admin/users/user-xl-sales-a/reset-password', { method: 'POST', body: '{}' });
          const createRoleRes = await apiJson(rp, '/api/admin/roles', {
            method: 'POST',
            body: JSON.stringify({ name: '越权岗位', permissions: ['orders:read'] }),
          });
          const auditRes = await apiJson(rp, '/api/admin/audit-logs?limit=10');
          const wsRole = await apiJson(rp, '/api/mist/workspaces');
          const wsId = wsRole.body?.workspaces?.[0]?.id || wsNotifyOn.id;
          const wsDetail = await apiJson(rp, `/api/mist/workspaces/${encodeURIComponent(wsId)}`);
          const rev = wsDetail.body?.workspace?.revision ?? wsDetail.body?.revision ?? 0;
          const settingsRes = await postCommand(rp, wsId, rev, {
            type: 'settings.update',
            payload: { workspaceName: '越权修改公司名' },
          });
          for (const [label, res] of [
            ['disable-account', disableRes],
            ['reset-password', resetRes],
            ['create-role', createRoleRes],
            ['audit-logs', auditRes],
            ['settings.update', settingsRes],
          ]) {
            if (res.status !== 403) {
              throw new Error(`RBAC 断言失败：${role.key} ${label} 预期 403，实际 ${res.status}`);
            }
          }
          // UI 隐藏检查：无「审计日志」与「岗位与权限」入口
          await rp.goto(`${base}/?view=company-settings&section=audit`, { waitUntil: 'domcontentloaded' });
          await waitAppReady(rp);
          const hasAuditTab = await rp.locator('main').getByRole('button', { name: '审计日志', exact: true }).isVisible().catch(() => false);
          const hasJobsTab = await rp.locator('main').getByRole('button', { name: '岗位与权限', exact: true }).isVisible().catch(() => false);
          if (hasAuditTab || hasJobsTab) {
            throw new Error(`RBAC UI 泄露：${role.key} hasAuditTab=${hasAuditTab} hasJobsTab=${hasJobsTab}`);
          }
          rbacResults[role.key] = {
            disableAccount: disableRes.status,
            resetPassword: resetRes.status,
            createRole: createRoleRes.status,
            auditLogs: auditRes.status,
            settingsUpdate: settingsRes.status,
            auditTabHidden: !hasAuditTab,
            jobsTabHidden: !hasJobsTab,
          };
        } finally {
          await ctx.close();
        }
      }
      assertions.rbac = rbacResults;
      console.log(`✓ 阶段一完成：已采集 ${frames.length} 帧，5 角色 RBAC 全部 403`);
    } finally {
      await page.close();
      await browser.close();
    }
  });

  // ════════════════════════════════════════════════════════════════
  // 阶段二：隔离本机版（MIST_LOCAL_WORKSPACE=1）— 任务 8 settings-local
  // ════════════════════════════════════════════════════════════════
  await withIsolatedLocalStack(async (localBase, ports) => {
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('pageerror', err => pageErrors.push(`[local] ${err.message || String(err)}`));

    try {
      await page.goto(`${localBase}/?view=company-settings&section=local`, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);
      const localSess = await page.evaluate(async () => (await fetch('/api/mist/session')).json());
      if (localSess?.mode !== 'local') {
        throw new Error(`预期本机版模式 mode=local，实际：${JSON.stringify(localSess)}`);
      }
      assertions.localEdition = { mode: localSess.mode, isolatedPorts: { mist: 'ephemeral', web: 'ephemeral' } };

      // 35: 高亮左侧「本机设置」分区入口
      await runStep(
        page,
        out,
        frames,
        '在本机版打开「公司管理 → 本机设置」',
        p => p.locator('main .mist-wizard').getByRole('button', { name: '本机设置', exact: true }).first(),
        async () => {},
      );

      // 36: 输入错误邮箱格式并点击「保存资料」触发拦截
      const nameInput = page.locator('main input[aria-label="显示姓名"]').first();
      const emailInput = page.locator('main input[aria-label="显示邮箱"]').first();
      await nameInput.fill(LOCAL_PROFILE_NAME);
      await emailInput.fill('invalid-email');
      await page.waitForTimeout(200);
      await runStep(
        page,
        out,
        frames,
        '填入错误邮箱后点击「保存资料」触发格式拦截',
        p => p.locator('main').getByRole('button', { name: '保存资料', exact: true }).first(),
        async t => {
          await t.click();
          await page.waitForTimeout(450);
        },
      );
      const localErrText = await page.locator('main').innerText();
      if (!localErrText.includes('显示邮箱格式不正确')) {
        throw new Error('本机设置未拦截错误邮箱格式：未见「显示邮箱格式不正确」');
      }

      // 37: 改为正确邮箱后再次保存
      await runStep(
        page,
        out,
        frames,
        '看到「显示邮箱格式不正确」后改填正确邮箱',
        p => p.locator('main input[aria-label="显示邮箱"]').first(),
        async t => {
          await t.fill(LOCAL_PROFILE_EMAIL);
          await page.waitForTimeout(200);
        },
        { value: LOCAL_PROFILE_EMAIL },
      );

      await runStep(
        page,
        out,
        frames,
        '点击「保存资料」写入本机身份与资料',
        p => p.locator('main').getByRole('button', { name: '保存资料', exact: true }).first(),
        async t => {
          await t.click();
          await page.waitForTimeout(800);
        },
      );

      // 刷新页面核对读回
      await page.reload({ waitUntil: 'networkidle' });
      await page.locator('main input[aria-label="显示邮箱"]').waitFor({ state: 'visible', timeout: 20000 });
      await page.waitForFunction(
        expected => {
          const el = document.querySelector('main input[aria-label="显示邮箱"]');
          return !!el && el.value === expected;
        },
        LOCAL_PROFILE_EMAIL,
        { timeout: 15000 },
      );
      await waitAppReady(page);
      await waitToastGone(page);
      await page.waitForTimeout(1200);
      const wsLocal = await getWorkspace(page);
      const savedName = wsLocal.state?.settings?.profileName;
      const savedEmail = wsLocal.state?.settings?.profileEmail;
      if (savedName !== LOCAL_PROFILE_NAME || savedEmail !== LOCAL_PROFILE_EMAIL) {
        throw new Error(`本机设置保存读回不一致：profileName=${savedName}, profileEmail=${savedEmail}`);
      }
      assertions.settingsLocal = {
        invalidEmailError: '显示邮箱格式不正确',
        savedProfileName: savedName,
        savedProfileEmail: savedEmail,
      };

      // result.webp: 刷新后干净的本机设置已保存状态
      await shot(page, path.join(out, 'result'));
      console.log(`[result] 已截取刷新读回后的本机设置结果页 (mist=${ports.mistPort}, web=${ports.webPort})`);
    } finally {
      await page.close();
      await browser.close();
    }
  });

  if (pageErrors.length) {
    throw new Error(`页面发生运行时错误（pageerror 阻断）：${pageErrors.join(' | ')}`);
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
          editions: ['company-isolated-postgres', 'local-isolated-workspace'],
          ports: { pg: 'ephemeral', main: 'ephemeral', mist: 'ephemeral', web: 'ephemeral', touched3001: false, touched5432: false, touched8082: false },
          assertions,
        },
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
