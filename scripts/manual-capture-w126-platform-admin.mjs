#!/usr/bin/env node
/**
 * Wave 126 实景互动动画课独立采集脚本（MEGA L106 · 四合一）：
 * platform-admin — 【平台管理员】开通新公司、公司列表筛选、成员管理与服务启停
 *
 * 覆盖 wiki/matrix/coverage.json 中的 4 个未覆盖任务：
 *   1. platform-company-open    （平台入口登录、平台账号走公司入口被拒、开通新公司并设置初始密码、首登强制改密）
 *   2. platform-company-list    （公司列表搜索、状态筛选、字段核对与点击「管理」打开详情抽屉）
 *   3. platform-company-members （查看成员、重发邀请如实提示未配邮件、唯一管理员移出被拒 409、按邮箱加入与移出成员）
 *   4. platform-company-service （调整服务方案与席位上限 1 / 1、暂停公司服务并验证登录被拒与跨公司隔离、恢复运行中）
 *
 * 环境隔离与安全保证：
 *   - 使用系统 initdb / pg_ctl 在 os.tmpdir() 启动独立临时 PostgreSQL 实例（随机空闲端口，严禁碰 :5432）
 *   - 启动独立后端 server/src/index.ts 与独立 Vite Mist 前端（均使用随机空闲端口，严禁碰 :3001）
 *   - 严禁连接或写入任何线上/共享数据库；全部使用纯虚构演示数据
 *   - 结束后在 finally 中停止全部子进程、停止并删除临时 PostgreSQL 数据目录与临时日志目录
 *   - 零硬编码本机用户名路径
 */
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = path.join(ROOT, 'server');
const require = createRequire(path.join(ROOT, 'package.json'));
const serverRequire = createRequire(path.join(SERVER_DIR, 'package.json'));
const { chromium } = require('playwright');
const { PrismaClient } = serverRequire('@prisma/client');

const LESSON_ID = 'tutorial-platform-admin';
const LESSON_DIR = 'platform-admin';
const VIEWPORT = { width: 1440, height: 900 };

// 纯虚构演示账号与公司（严禁使用任何真实人名、公司名或邮箱）
const OPS_EMAIL = 'ops@sylway-cloud.example';
const OPS_PASSWORD = 'OpsPass2026!';
const OPS_NAME = '陆致远';

const COMPANY_A_SLUG = 'xinghe-apparel';
const COMPANY_A_NAME = '星禾服饰';
const COMPANY_A_OWNER_EMAIL = 'owner@xinghe.example';
const COMPANY_A_OWNER_PASSWORD = 'XinghePass2026!';
const COMPANY_A_OWNER_NAME = '沈知微';
const COMPANY_A_SALES_EMAIL = 'merch@xinghe.example';
const COMPANY_A_SALES_PASSWORD = 'GuanPass2026!';
const COMPANY_A_SALES_NAME = '顾安';

const COMPANY_B_SLUG = 'lanfeng-knit';
const COMPANY_B_NAME = '岚风针织';
const COMPANY_B_OWNER_EMAIL = 'owner@lanfeng.example';
const COMPANY_B_OWNER_PASSWORD = 'LanfengPass2026!';
const COMPANY_B_OWNER_NAME = '陈泊';

const EXTRA_USER_EMAIL = 'linyue@qinghe.example';
const EXTRA_USER_PASSWORD = 'LinyuePass2026!';
const EXTRA_USER_NAME = '林悦';

const NEW_COMPANY_NAME = '青禾纺织';
const NEW_COMPANY_SLUG = 'qinghe-textile';
const NEW_OWNER_NAME = '周宁';
const NEW_OWNER_EMAIL = 'zhouning@qinghe.example';
const NEW_OWNER_PASSWORD = 'InitPass2026!';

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
    if (dirty) throw new Error('应用源码存在未提交改动：\n' + dirty);
  }
  return git(['rev-parse', 'HEAD']);
}

const COMMIT = softwareCommit();

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => {
        if (port === 3001 || port === 5432 || !port) {
          getFreePort().then(resolve, reject);
        } else {
          resolve(port);
        }
      });
    });
  });
}

function findPgBin(name) {
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  return name;
}

async function waitHttpOk(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error(`等待服务就绪超时：${url}`);
}

function runTsxSeed(dbUrl, tmpDir) {
  const seedScript = path.join(tmpDir, 'seed-w126.ts');
  fs.writeFileSync(
    seedScript,
    `
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createCompany } from ${JSON.stringify(path.join(SERVER_DIR, 'src/platform/companyProvisioning.ts'))};
import { SYSTEM_ROLE_IDS } from ${JSON.stringify(path.join(SERVER_DIR, 'src/_shared/rolePermissionMatrix.ts'))};
const serverReq = createRequire(${JSON.stringify(path.join(SERVER_DIR, 'package.json'))});
const bcrypt = serverReq('bcryptjs');
const { PrismaClient } = serverReq('@prisma/client');

async function main() {
  const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  try {
    const opsHash = await bcrypt.hash(${JSON.stringify(OPS_PASSWORD)}, 10);
    const xhOwnerHash = await bcrypt.hash(${JSON.stringify(COMPANY_A_OWNER_PASSWORD)}, 10);
    const xhSalesHash = await bcrypt.hash(${JSON.stringify(COMPANY_A_SALES_PASSWORD)}, 10);
    const lfOwnerHash = await bcrypt.hash(${JSON.stringify(COMPANY_B_OWNER_PASSWORD)}, 10);
    const extraHash = await bcrypt.hash(${JSON.stringify(EXTRA_USER_PASSWORD)}, 10);

    await prisma.userAccount.create({
      data: {
        id: 'usr_' + randomUUID(),
        displayName: ${JSON.stringify(OPS_NAME)},
        email: ${JSON.stringify(OPS_EMAIL)},
        passwordHash: opsHash,
        status: 'active',
        platformRole: 'platform_admin',
        metadata: {},
      },
    });

    const xhOwner = await prisma.userAccount.create({
      data: {
        id: 'usr_' + randomUUID(),
        displayName: ${JSON.stringify(COMPANY_A_OWNER_NAME)},
        email: ${JSON.stringify(COMPANY_A_OWNER_EMAIL)},
        passwordHash: xhOwnerHash,
        status: 'active',
        metadata: {},
      },
    });
    const xhSales = await prisma.userAccount.create({
      data: {
        id: 'usr_' + randomUUID(),
        displayName: ${JSON.stringify(COMPANY_A_SALES_NAME)},
        email: ${JSON.stringify(COMPANY_A_SALES_EMAIL)},
        passwordHash: xhSalesHash,
        status: 'active',
        metadata: {},
      },
    });
    const lfOwner = await prisma.userAccount.create({
      data: {
        id: 'usr_' + randomUUID(),
        displayName: ${JSON.stringify(COMPANY_B_OWNER_NAME)},
        email: ${JSON.stringify(COMPANY_B_OWNER_EMAIL)},
        passwordHash: lfOwnerHash,
        status: 'active',
        metadata: {},
      },
    });
    await prisma.userAccount.create({
      data: {
        id: 'usr_' + randomUUID(),
        displayName: ${JSON.stringify(EXTRA_USER_NAME)},
        email: ${JSON.stringify(EXTRA_USER_EMAIL)},
        passwordHash: extraHash,
        status: 'active',
        metadata: {},
      },
    });

    await prisma.$transaction(async tx => {
      const a = await createCompany(tx, {
        slug: ${JSON.stringify(COMPANY_A_SLUG)},
        name: ${JSON.stringify(COMPANY_A_NAME)},
        legalName: ${JSON.stringify(COMPANY_A_NAME + '有限公司')},
        plan: 'standard',
        seatLimit: 10,
        ownerUserId: xhOwner.id,
        ownerJobTitle: '总经理',
      });
      await tx.userRole.create({
        data: {
          id: \`ur_\${xhOwner.id}_\${SYSTEM_ROLE_IDS.SUPER_ADMIN}@\${a.company.id}\`,
          userId: xhOwner.id,
          roleId: \`\${SYSTEM_ROLE_IDS.SUPER_ADMIN}@\${a.company.id}\`,
          departmentId: null,
        },
      });
      await tx.companyMember.create({
        data: {
          id: randomUUID(),
          companyId: a.company.id,
          userId: xhSales.id,
          status: 'active',
          jobTitle: '业务员',
          joinedAt: new Date(),
        },
      });
      await tx.userRole.create({
        data: {
          id: \`ur_\${xhSales.id}_\${SYSTEM_ROLE_IDS.SALES}@\${a.company.id}\`,
          userId: xhSales.id,
          roleId: \`\${SYSTEM_ROLE_IDS.SALES}@\${a.company.id}\`,
          departmentId: null,
        },
      });

      const b = await createCompany(tx, {
        slug: ${JSON.stringify(COMPANY_B_SLUG)},
        name: ${JSON.stringify(COMPANY_B_NAME)},
        legalName: ${JSON.stringify(COMPANY_B_NAME + '有限公司')},
        plan: 'standard',
        seatLimit: 5,
        ownerUserId: lfOwner.id,
        ownerJobTitle: '总经理',
      });
      await tx.company.update({ where: { id: b.company.id }, data: { status: 'closed' } });
      await tx.userRole.create({
        data: {
          id: \`ur_\${lfOwner.id}_\${SYSTEM_ROLE_IDS.SUPER_ADMIN}@\${b.company.id}\`,
          userId: lfOwner.id,
          roleId: \`\${SYSTEM_ROLE_IDS.SUPER_ADMIN}@\${b.company.id}\`,
          departmentId: null,
        },
      });
    });
    console.log('SEED_OK');
  } finally {
    await prisma.$disconnect();
  }
}
main().catch(err => { console.error(err); process.exit(1); });
`,
  );
  execFileSync(path.join(SERVER_DIR, 'node_modules/.bin/tsx'), [seedScript], {
    cwd: SERVER_DIR,
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: 'inherit',
  });
}

function clampTarget(box, label) {
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`目标框无效：${label} -> ${JSON.stringify(box)}`);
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

async function waitStable(page) {
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => !!document.querySelector('.mist-skeleton, [aria-busy="true"]'));
    if (!busy) break;
    await page.waitForTimeout(150);
  }
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(260);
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
    if (r.top < 16 || r.left < 0 || r.bottom > innerHeight - 24 || r.right > innerWidth) {
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  });
  for (let i = 0; i < 30; i++) {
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
        (hit === el || el.contains(hit) || hit.contains(el) ||
          !!hit.closest('label')?.contains(el) || !!el.closest('label')?.contains(hit))
      );
    });
    if (ok) return;
    await target.page().waitForTimeout(150);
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
    const sample = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let minL = 255, maxL = 0;
    const stride = Math.max(4, Math.floor((sample.length / 4) / 4000)) * 4;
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
  if (buf.length < 8192) throw new Error(`截图异常过小（阻断）：${file}.webp (${buf.length} bytes)`);
  fs.writeFileSync(file + '.webp', buf);
}

async function apiLogin(base, email, password, entry) {
  const r = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, entry }),
  });
  let body = null;
  try { body = await r.json(); } catch { body = {}; }
  return { status: r.status, body };
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambook-w126-pg-'));
  const pgData = path.join(tmpDir, 'pgdata');
  const pgLog = path.join(tmpDir, 'pg.log');
  const apiLogDir = path.join(tmpDir, 'api-logs');
  fs.mkdirSync(apiLogDir, { recursive: true });
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.mkdirSync(out, { recursive: true });

  const pgPort = await getFreePort();
  const apiPort = await getFreePort();
  const webPort = await getFreePort();
  const dbName = 'bambook_platform_w126';
  const dbUser = 'postgres';
  const dbUrl = `postgresql://${dbUser}@127.0.0.1:${pgPort}/${dbName}`;
  const jwtSecret = randomBytes(48).toString('hex');

  let pgStarted = false;
  let apiProc = null;
  let viteServer = null;
  let prisma = null;

  const initdb = findPgBin('initdb');
  const pgCtl = findPgBin('pg_ctl');
  const createdb = findPgBin('createdb');

  try {
    console.log(`[pg] initializing temp cluster on 127.0.0.1:${pgPort}...`);
    execFileSync(initdb, ['-D', pgData, '-U', dbUser, '--auth=trust', '--encoding=UTF8', '--no-locale'], {
      stdio: 'pipe',
    });
    execFileSync(
      pgCtl,
      ['-D', pgData, '-l', pgLog, '-o', `-p ${pgPort} -h 127.0.0.1 -k ${tmpDir}`, 'start'],
      { stdio: 'pipe' },
    );
    pgStarted = true;
    execFileSync(createdb, ['-h', '127.0.0.1', '-p', String(pgPort), '-U', dbUser, dbName], {
      stdio: 'pipe',
    });

    console.log('[prisma] pushing schema to temp database...');
    execFileSync(
      path.join(SERVER_DIR, 'node_modules/.bin/prisma'),
      ['db', 'push', '--skip-generate', '--accept-data-loss'],
      {
        cwd: SERVER_DIR,
        env: { ...process.env, DATABASE_URL: dbUrl },
        stdio: 'pipe',
      },
    );

    console.log('[seed] seeding pure fictional platform + company data...');
    runTsxSeed(dbUrl, tmpDir);

    prisma = new PrismaClient({ datasourceUrl: dbUrl });

    console.log(`[api] starting real server/src/index.ts on 127.0.0.1:${apiPort}...`);
    apiProc = spawn(path.join(SERVER_DIR, 'node_modules/.bin/tsx'), ['src/index.ts'], {
      cwd: SERVER_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PORT: String(apiPort),
        BAMBOOK_HOST: '127.0.0.1',
        DATABASE_URL: dbUrl,
        JWT_SECRET: jwtSecret,
        BAMBOOK_DEV_PANEL: '0',
        MIST_LOCAL_WORKSPACE: '0',
        AUTH_REQUIRE_EMAIL_VERIFY: 'false',
        BAMBOOK_CORS_ORIGINS: `http://127.0.0.1:${webPort}`,
        BAMBOOK_LOG_DIR: apiLogDir,
        SMTP_HOST: '',
        SMTP_USER: '',
        SMTP_PASS: '',
        RESEND_API_KEY: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let apiStderr = '';
    apiProc.stderr.on('data', d => { apiStderr += d.toString(); });
    apiProc.on('exit', code => {
      if (code && code !== 0) console.error(`[api exited ${code}]`, apiStderr.slice(-1500));
    });
    await waitHttpOk(`http://127.0.0.1:${apiPort}/api/health`);

    console.log(`[web] starting real Vite Mist frontend on 127.0.0.1:${webPort}...`);
    process.env.MIST_LOCAL_API_ORIGIN = `http://127.0.0.1:${apiPort}`;
    process.env.MIST_SHARED_DEVELOPMENT = '0';
    const { createServer } = require('vite');
    const viteCache = path.join(tmpDir, 'vite-cache');
    viteServer = await createServer({
      configFile: path.join(ROOT, 'vite.mist.config.ts'),
      cacheDir: viteCache,
      logLevel: 'error',
      server: {
        host: '127.0.0.1',
        port: webPort,
        strictPort: true,
        proxy: {
          '/api/mist': {
            target: `http://127.0.0.1:${apiPort}`,
            changeOrigin: false,
            ws: true,
          },
          '/api': {
            target: `http://127.0.0.1:${apiPort}`,
            changeOrigin: false,
            ws: true,
          },
        },
      },
    });
    await viteServer.listen();
    const BASE = `http://127.0.0.1:${webPort}`;
    await waitHttpOk(`${BASE}/`);

    // 清除旧图
    for (const f of fs.readdirSync(out)) {
      if (f.endsWith('.webp') || f === 'capture.json') fs.unlinkSync(path.join(out, f));
    }

    const assertions = {
      boundary: {},
      dbChecks: {},
      overflow1280: {},
    };

    // ===== API 边界预检 =====
    const opsViaCompany = await apiLogin(BASE, OPS_EMAIL, OPS_PASSWORD, 'company');
    if (opsViaCompany.status !== 403 || opsViaCompany.body?.error !== 'COMPANY_ENTRY_ONLY') {
      throw new Error(`平台账号走公司入口未返回 403 COMPANY_ENTRY_ONLY：${JSON.stringify(opsViaCompany)}`);
    }
    assertions.boundary.platformViaCompanyEntry = {
      status: opsViaCompany.status,
      error: opsViaCompany.body?.error,
      message: opsViaCompany.body?.message,
    };

    const companyViaPlatform = await apiLogin(BASE, COMPANY_A_OWNER_EMAIL, COMPANY_A_OWNER_PASSWORD, 'platform');
    if (companyViaPlatform.status !== 403 || companyViaPlatform.body?.error !== 'PLATFORM_ENTRY_ONLY') {
      throw new Error(`公司账号走平台入口未返回 403 PLATFORM_ENTRY_ONLY：${JSON.stringify(companyViaPlatform)}`);
    }
    assertions.boundary.companyViaPlatformEntry = {
      status: companyViaPlatform.status,
      error: companyViaPlatform.body?.error,
      message: companyViaPlatform.body?.message,
    };

    const xhOk = await apiLogin(BASE, COMPANY_A_OWNER_EMAIL, COMPANY_A_OWNER_PASSWORD, 'company');
    if (xhOk.status !== 200 || !xhOk.body?.token) {
      throw new Error(`星禾服饰管理员登录失败：${JSON.stringify(xhOk)}`);
    }
    const companyAccessPlatform = await fetch(`${BASE}/api/platform/companies`, {
      headers: { Authorization: `Bearer ${xhOk.body.token}` },
    });
    const companyAccessBody = await companyAccessPlatform.json().catch(() => ({}));
    if (companyAccessPlatform.status !== 403) {
      throw new Error(`公司账号访问 /api/platform/companies 未返回 403：${companyAccessPlatform.status}`);
    }
    assertions.boundary.companyAccessPlatformApi = {
      status: companyAccessPlatform.status,
      error: companyAccessBody?.error,
    };

    // ===== 启动 Playwright 采集 =====
    const browser = await chromium.launch({ headless: true });
    const frames = [];
    const errors = [];
    const page = await (
      await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 })
    ).newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', e => errors.push(e.message));

    const step = async (label, locatorFn, actFn, opts = {}) => {
      const idx = frames.length + 1;
      const target = await locatorFn(page);
      await waitForHitTarget(target);
      await page.mouse.move(0, 0);
      if (!opts.keepToast) await waitToastGone(page);
      await page.waitForTimeout(opts.settleMs ?? 240);
      const rawBox = await target.boundingBox();
      const box = clampTarget(rawBox, label);
      await checkFloatingOverlap(page, box, label);
      const name = String(idx).padStart(2, '0');
      await shot(page, path.join(out, name));
      frames.push({ image: `${name}.webp`, target: box });
      console.log(`[${name}] ${label} ->`, JSON.stringify(box));
      await actFn(target, page);
      await waitStable(page);
    };

    try {
      // ---------- PART 1: platform-company-open ----------
      // Step 01: 公司入口登录页输入平台账号触发真实报错
      await page.goto(`${BASE}/?view=login&intro=0`, { waitUntil: 'domcontentloaded' });
      await waitStable(page);
      await page.locator('input[type="email"]').fill(OPS_EMAIL);
      await page.locator('input[type="password"]').fill(OPS_PASSWORD);
      await page.getByRole('button', { name: '登录', exact: true }).click();
      await page.locator('#mist-login-error').waitFor({ state: 'visible', timeout: 10000 });
      const errText01 = (await page.locator('#mist-login-error').textContent())?.trim() || '';
      if (!errText01.includes('平台管理入口')) {
        throw new Error(`公司入口未显示预期平台拦截文案：${errText01}`);
      }
      await step(
        '公司入口拒绝平台账号登录报错提示',
        p => p.locator('#mist-login-error').first(),
        async () => {},
      );

      // Step 02: 切换至平台管理入口登录
      await page.goto(`${BASE}/?view=platform-login&intro=0`, { waitUntil: 'domcontentloaded' });
      await waitStable(page);
      await page.locator('input[type="email"]').fill(OPS_EMAIL);
      await page.locator('input[type="password"]').fill(OPS_PASSWORD);
      await step(
        '平台管理入口点击「登录」',
        p => p.getByRole('button', { name: '登录', exact: true }).first(),
        el => el.click(),
      );
      await page.getByRole('heading', { name: '平台管理' }).waitFor({ state: 'visible', timeout: 15000 });
      await page.getByText(COMPANY_A_NAME).waitFor({ state: 'visible', timeout: 15000 });
      await waitStable(page);

      // Step 03: 平台管理总览顶部统计卡核对
      await step(
        '核对顶部统计卡（公司总数 / 运行中 / 有效成员归属）',
        p => p.locator('.mist-stats').first(),
        async () => {},
      );

      // Step 04: 点击右上角「开通公司」
      await step(
        '点击右上角「开通公司」打开建公司对话框',
        p => p.getByRole('button', { name: '开通公司', exact: true }).first(),
        el => el.click(),
      );
      const createDialog = page.locator('.mist-dialog').filter({ hasText: '开通公司' }).first();
      await createDialog.waitFor({ state: 'visible', timeout: 10000 });

      // Step 05: 填写公司名称与标识
      await createDialog.locator('input[aria-label="公司名称"]').fill(NEW_COMPANY_NAME);
      await createDialog.locator('input[aria-label="公司标识"]').fill(NEW_COMPANY_SLUG);
      await step(
        '填写公司名称与公司标识',
        p => p.locator('.mist-dialog').locator('input[aria-label="公司标识"]').first(),
        async () => {},
      );

      // Step 06: 填写管理员姓名、邮箱与业务岗位（总经理）
      await createDialog.locator('input[aria-label="公司管理员姓名"]').fill(NEW_OWNER_NAME);
      await createDialog.locator('input[aria-label="管理员登录邮箱"]').fill(NEW_OWNER_EMAIL);
      await createDialog.locator('select[aria-label="业务岗位"]').selectOption('role-super-admin');
      await step(
        '填写管理员姓名、登录邮箱并选择「总经理」岗位',
        p => p.locator('.mist-dialog').locator('select[aria-label="业务岗位"]').first(),
        async () => {},
      );

      // Step 07: 切换为「设置初始密码」并输入密码，点击「确认开通」
      await createDialog.locator('select[aria-label="账号开通方式"]').selectOption('password');
      await createDialog.locator('input[aria-label="初始密码"]').waitFor({ state: 'visible', timeout: 8000 });
      await createDialog.locator('input[aria-label="初始密码"]').fill(NEW_OWNER_PASSWORD);
      await step(
        '设置初始密码后点击「确认开通」',
        p => p.locator('.mist-dialog').getByRole('button', { name: '确认开通', exact: true }).first(),
        el => el.click(),
      );

      // Step 08: 「公司账号已开通」确认窗
      const credDialog = page.locator('.mist-dialog').filter({ hasText: '公司账号已开通' }).first();
      await credDialog.waitFor({ state: 'visible', timeout: 15000 });
      await step(
        '核对「公司账号已开通」弹窗并点击「关闭」',
        p => p.locator('.mist-dialog').filter({ hasText: '公司账号已开通' }).locator('.mist-dialog-foot').getByRole('button', { name: '关闭', exact: true }).first(),
        el => el.click(),
      );

      // Step 09: 新公司已在列表中并自动打开右侧详情抽屉
      const drawer09 = page.locator('.mist-drawer').filter({ hasText: NEW_COMPANY_NAME }).first();
      await drawer09.waitFor({ state: 'visible', timeout: 15000 });
      await drawer09.getByText(NEW_OWNER_NAME).waitFor({ state: 'visible', timeout: 15000 });
      await step(
        '确认新公司「青禾纺织」出现在列表且详情抽屉已打开',
        p => p.locator('.mist-drawer').locator('[aria-label="公司成员"] .mist-tr').filter({ hasText: NEW_OWNER_NAME }).first(),
        async () => {},
      );

      // 验证 DB 新公司记录
      const createdCo = await prisma.company.findUnique({ where: { slug: NEW_COMPANY_SLUG } });
      if (!createdCo || createdCo.status !== 'active') {
        throw new Error(`DB 未查到 active 状态的青禾纺织：${JSON.stringify(createdCo)}`);
      }
      assertions.dbChecks.createdCompany = {
        id: createdCo.id,
        slug: createdCo.slug,
        status: createdCo.status,
        plan: createdCo.plan,
        seatLimit: createdCo.seatLimit,
      };

      // Step 10: 用新公司管理员初始密码从公司入口登录（独立 context，避免清掉平台会话！）
      const ownerCtx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
      const ownerPage = await ownerCtx.newPage();
      ownerPage.setDefaultTimeout(20000);
      await ownerPage.goto(`${BASE}/?view=login&intro=0`, { waitUntil: 'domcontentloaded' });
      await waitStable(ownerPage);
      await ownerPage.locator('input[type="email"]').fill(NEW_OWNER_EMAIL);
      await ownerPage.locator('input[type="password"]').fill(NEW_OWNER_PASSWORD);
      await ownerPage.getByRole('button', { name: '登录', exact: true }).click();
      await ownerPage.getByRole('heading', { name: /首次登录，请先设置登录密码/ }).waitFor({ state: 'visible', timeout: 15000 });
      await waitStable(ownerPage);
      {
        const idx = frames.length + 1;
        const name = String(idx).padStart(2, '0');
        const target = ownerPage.getByRole('heading', { name: /首次登录，请先设置登录密码/ }).first();
        const box = clampTarget(await target.boundingBox(), '首次登录强制改密页');
        await shot(ownerPage, path.join(out, name));
        frames.push({ image: `${name}.webp`, target: box });
        console.log(`[${name}] 公司管理员首次登录进入强制改密页 ->`, JSON.stringify(box));
      }
      await ownerCtx.close();

      // 关闭抽屉进入列表搜索演示
      await drawer09.locator('button[aria-label="关闭"], .mist-drawer-close').first().click().catch(async () => {
        await page.keyboard.press('Escape');
      });
      await drawer09.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
      await waitStable(page);

      // ---------- PART 2: platform-company-list ----------
      // Step 11: 搜索公司名称「青禾」
      const searchInput = page.locator('input[aria-label="搜索公司"]').first();
      await searchInput.fill('青禾');
      await waitStable(page);
      await step(
        '搜索框输入「青禾」筛选出目标公司',
        p => p.locator('input[aria-label="搜索公司"]').first(),
        async el => {
          await el.fill('');
          await waitStable(page);
        },
      );

      // Step 12: 状态下拉框筛选「已关闭」
      const filterSelect = page.locator('select[aria-label="公司状态"]').first();
      await filterSelect.selectOption('closed');
      await waitStable(page);
      await page.locator('[aria-label="公司列表"]').getByText(COMPANY_B_NAME).waitFor({ state: 'visible', timeout: 8000 });
      await step(
        '按状态筛选「已关闭」查看历史公司',
        p => p.locator('select[aria-label="公司状态"]').first(),
        async el => {
          await el.selectOption('all');
          await waitStable(page);
        },
      );

      // Step 13: 恢复全部状态，核对完整列表字段（席位/公司标识/状态/方案）
      await page.locator('[aria-label="公司列表"]').getByText(NEW_COMPANY_NAME).waitFor({ state: 'visible', timeout: 8000 });
      await step(
        '核对公司列表字段（席位、公司名称/标识、状态、服务方案）',
        p => p.locator('[aria-label="公司列表"] .mist-thead').first(),
        async () => {},
      );

      // Step 14: 点击「管理 青禾纺织」打开详情抽屉
      await step(
        '点击「青禾纺织」行右侧「管理」打开公司详情抽屉',
        p => p.getByRole('button', { name: `管理 ${NEW_COMPANY_NAME}`, exact: true }).first(),
        el => el.click(),
      );
      const drawer = page.locator('.mist-drawer').filter({ hasText: NEW_COMPANY_NAME }).first();
      await drawer.waitFor({ state: 'visible', timeout: 10000 });
      await drawer.getByText(NEW_OWNER_NAME).waitFor({ state: 'visible', timeout: 10000 });

      // ---------- PART 3: platform-company-members ----------
      // Step 15: 核对成员列表（周宁 · 总经理 · 公司管理员 · 在公司）
      await step(
        '查看公司成员列表（业务岗位、系统管理与归属状态）',
        p => p.locator('.mist-drawer').locator('[aria-label="公司成员"]').first(),
        async () => {},
      );

      // Step 16: 点击「重发邀请」（真实未配邮件服务状态）
      await step(
        '点击「重发邀请」核实邀请邮件发送状态',
        p => p.locator('.mist-drawer').getByRole('button', { name: '重发邀请', exact: true }).first(),
        el => el.click(),
      );
      const resendDialog = page.locator('.mist-dialog').filter({ hasText: '公司账号邀请' }).first();
      await resendDialog.waitFor({ state: 'visible', timeout: 10000 });
      const resendText = (await resendDialog.textContent())?.trim() || '';
      assertions.boundary.resendInvitationDialog = resendText;

      // Step 17: 展示重发邀请结果弹窗并关闭
      await step(
        '核对邀请邮件状态弹窗（未配置邮件服务时如实提示）并关闭',
        p => p.locator('.mist-dialog').filter({ hasText: '公司账号邀请' }).locator('.mist-dialog-foot').getByRole('button', { name: '关闭', exact: true }).first(),
        el => el.click(),
      );

      // Step 18: 点击唯一管理员周宁「移出公司」打开警告确认框
      await step(
        '尝试移出唯一管理员：点击「移出公司」',
        p => p.locator('.mist-drawer').getByRole('button', { name: `移出 ${NEW_OWNER_NAME}`, exact: true }).first(),
        el => el.click(),
      );
      const confirmRemoveOwner = page.locator('.mist-dialog').filter({ hasText: '移出公司' }).first();
      await confirmRemoveOwner.waitFor({ state: 'visible', timeout: 10000 });

      // Step 19: 在警告确认框点击「确认」触发真实 409 防护
      await step(
        '移出警告确认框提示访问立即失效，点击「确认」',
        p => p.locator('.mist-dialog').filter({ hasText: '移出公司' }).getByRole('button', { name: '确认', exact: true }).first(),
        el => el.click(),
      );
      await confirmRemoveOwner.getByText('最后一位管理员或总经理').waitFor({ state: 'visible', timeout: 10000 });
      assertions.boundary.lastOwnerGuardMessage = (await confirmRemoveOwner.locator('[role="alert"]').textContent())?.trim() || '';

      // Step 20: 展示 409 拦截横幅后点击「取消」关闭弹窗
      await step(
        '核对唯一管理员移出被拒提示（不能移除最后一位管理员），点「取消」',
        p => p.locator('.mist-dialog').filter({ hasText: '移出公司' }).locator('[role="alert"]').first(),
        async () => {
          await confirmRemoveOwner.getByRole('button', { name: '取消', exact: true }).click();
          await confirmRemoveOwner.waitFor({ state: 'hidden', timeout: 8000 });
        },
      );

      // Step 21: 按邮箱加入已有账号「林悦」
      await drawer.locator('input[aria-label="添加成员邮箱"]').fill(EXTRA_USER_EMAIL);
      await step(
        '输入已有账号邮箱并点击「加入公司」',
        p => p.locator('.mist-drawer').getByRole('button', { name: '加入公司', exact: true }).first(),
        el => el.click(),
      );
      await drawer.locator('[aria-label="公司成员"]').getByText(EXTRA_USER_NAME).waitFor({ state: 'visible', timeout: 10000 });
      await waitStable(page);

      // Step 22: 核对林悦已加入成员列表，点击「移出公司」并确认移出（恢复 1 人以演示 1/1 席位）
      await step(
        '成员列表出现「林悦」，点击其右侧「移出公司」',
        p => p.locator('.mist-drawer').getByRole('button', { name: `移出 ${EXTRA_USER_NAME}`, exact: true }).first(),
        el => el.click(),
      );
      const confirmRemoveExtra = page.locator('.mist-dialog').filter({ hasText: '移出公司' }).first();
      await confirmRemoveExtra.waitFor({ state: 'visible', timeout: 10000 });
      await confirmRemoveExtra.getByRole('button', { name: '确认', exact: true }).click();
      await confirmRemoveExtra.waitFor({ state: 'hidden', timeout: 10000 });
      await drawer.locator('[aria-label="公司成员"]').getByText('已退出').waitFor({ state: 'visible', timeout: 10000 });
      await waitStable(page);

      // Step 23: 确认林悦变为「已退出」并保留「恢复归属」按钮
      await step(
        '移出后成员状态变为「已退出」并保留「恢复归属」入口',
        p => p.locator('.mist-drawer').locator('[aria-label="公司成员"] .mist-tr').filter({ hasText: EXTRA_USER_NAME }).first(),
        async () => {},
      );

      // ---------- PART 4: platform-company-service ----------
      // Step 24: 修改服务方案为「专业版」、席位上限设为「1」并点击「保存服务设置」
      const planInput = drawer.locator('input[aria-label="服务方案"]').first();
      const seatInput = drawer.locator('input[aria-label="席位上限"]').first();
      await planInput.fill('专业版');
      await seatInput.fill('1');
      await step(
        '设置服务方案「专业版」与席位上限「1」，点击「保存服务设置」',
        p => p.locator('.mist-drawer').getByRole('button', { name: '保存服务设置', exact: true }).first(),
        el => el.click(),
      );
      await waitToastGone(page);
      await waitStable(page);
      const coAfterSeat = await prisma.company.findUnique({ where: { slug: NEW_COMPANY_SLUG } });
      if (coAfterSeat?.seatLimit !== 1 || coAfterSeat?.plan !== '专业版') {
        throw new Error(`服务设置未落库：${JSON.stringify(coAfterSeat)}`);
      }
      assertions.dbChecks.afterSeatAndPlan = { plan: coAfterSeat.plan, seatLimit: coAfterSeat.seatLimit };

      // 验证满席位时 API 拒绝新增成员 (409 SEAT_LIMIT_REACHED)
      const opsApiLogin = await apiLogin(BASE, OPS_EMAIL, OPS_PASSWORD, 'platform');
      const seatFullRes = await fetch(`${BASE}/api/platform/companies/${createdCo.id}/members`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opsApiLogin.body.token}`,
        },
        body: JSON.stringify({ email: EXTRA_USER_EMAIL }),
      });
      const seatFullBody = await seatFullRes.json().catch(() => ({}));
      if (seatFullRes.status !== 409 || seatFullBody?.error !== 'SEAT_LIMIT_REACHED') {
        throw new Error(`席位已满时未返回 409 SEAT_LIMIT_REACHED：${seatFullRes.status} ${JSON.stringify(seatFullBody)}`);
      }
      assertions.boundary.seatLimitReached = {
        status: seatFullRes.status,
        error: seatFullBody?.error,
        message: seatFullBody?.message,
      };

      // Step 25: 将服务状态改为「已暂停」，点击「保存服务设置」触发确认窗
      await drawer.locator('select[aria-label="服务状态"]').selectOption('suspended');
      await step(
        '将服务状态改为「已暂停」并点击「保存服务设置」',
        p => p.locator('.mist-drawer').getByRole('button', { name: '保存服务设置', exact: true }).first(),
        el => el.click(),
      );
      const suspendDialog = page.locator('.mist-dialog').filter({ hasText: '更改公司状态' }).first();
      await suspendDialog.waitFor({ state: 'visible', timeout: 10000 });

      // Step 26: 确认暂停警告框
      await step(
        '暂停确认框提示访问立即失效，点击「确认」',
        p => p.locator('.mist-dialog').filter({ hasText: '更改公司状态' }).getByRole('button', { name: '确认', exact: true }).first(),
        el => el.click(),
      );
      await suspendDialog.waitFor({ state: 'hidden', timeout: 10000 });
      await waitToastGone(page);
      await waitStable(page);

      const coSuspended = await prisma.company.findUnique({ where: { slug: NEW_COMPANY_SLUG } });
      if (coSuspended?.status !== 'suspended') {
        throw new Error(`DB 中公司状态未变为 suspended：${JSON.stringify(coSuspended)}`);
      }
      // API 验证：被暂停公司管理员登录被拒，另一家公司「星禾服饰」不受影响
      const suspendedLogin = await apiLogin(BASE, NEW_OWNER_EMAIL, NEW_OWNER_PASSWORD, 'company');
      const otherCompanyLogin = await apiLogin(BASE, COMPANY_A_OWNER_EMAIL, COMPANY_A_OWNER_PASSWORD, 'company');
      if (suspendedLogin.status !== 403 || otherCompanyLogin.status !== 200) {
        throw new Error(`暂停隔离校验失败：suspended=${suspendedLogin.status}, other=${otherCompanyLogin.status}`);
      }
      assertions.boundary.suspendedIsolation = {
        dbStatus: coSuspended.status,
        suspendedCompanyLoginStatus: suspendedLogin.status,
        suspendedCompanyLoginMessage: suspendedLogin.body?.message,
        otherCompanyLoginStatus: otherCompanyLogin.status,
      };

      // 关闭抽屉展示列表中的「已暂停」与 `1 / 1` 席位
      await drawer.locator('button[aria-label="关闭"], .mist-drawer-close').first().click().catch(async () => {
        await page.keyboard.press('Escape');
      });
      await drawer.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
      await waitStable(page);

      // Step 27: 列表中可见「青禾纺织」状态「已暂停」、方案「专业版」、席位「1 / 1」
      await step(
        '核对公司列表中「已暂停」标签与「1 / 1」满员席位提示',
        p => p.locator('[aria-label="公司列表"] .mist-tr').filter({ hasText: NEW_COMPANY_NAME }).first(),
        async () => {},
      );

      // Step 28: 独立浏览器会话验证被暂停公司管理员登录被拒（真实 403 提示）
      const suspendedCtx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
      const suspendedPage = await suspendedCtx.newPage();
      suspendedPage.setDefaultTimeout(20000);
      await suspendedPage.goto(`${BASE}/?view=login&intro=0`, { waitUntil: 'domcontentloaded' });
      await waitStable(suspendedPage);
      await suspendedPage.locator('input[type="email"]').fill(NEW_OWNER_EMAIL);
      await suspendedPage.locator('input[type="password"]').fill(NEW_OWNER_PASSWORD);
      await suspendedPage.getByRole('button', { name: '登录', exact: true }).click();
      await suspendedPage.locator('#mist-login-error').waitFor({ state: 'visible', timeout: 10000 });
      await waitStable(suspendedPage);
      {
        const idx = frames.length + 1;
        const name = String(idx).padStart(2, '0');
        const target = suspendedPage.locator('#mist-login-error').first();
        const box = clampTarget(await target.boundingBox(), '暂停公司登录被拒提示');
        await shot(suspendedPage, path.join(out, name));
        frames.push({ image: `${name}.webp`, target: box });
        console.log(`[${name}] 已暂停公司管理员登录被拒 ->`, JSON.stringify(box));
      }
      await suspendedCtx.close();

      // Step 29: 打开详情抽屉，将状态恢复为「运行中」并保存
      await page.getByRole('button', { name: `管理 ${NEW_COMPANY_NAME}`, exact: true }).first().click();
      await drawer.waitFor({ state: 'visible', timeout: 10000 });
      await drawer.locator('select[aria-label="服务状态"]').selectOption('active');
      await step(
        '将服务状态恢复为「运行中」并点击「保存服务设置」',
        p => p.locator('.mist-drawer').getByRole('button', { name: '保存服务设置', exact: true }).first(),
        el => el.click(),
      );
      await waitToastGone(page);
      await waitStable(page);

      const coRestored = await prisma.company.findUnique({ where: { slug: NEW_COMPANY_SLUG } });
      const restoredLogin = await apiLogin(BASE, NEW_OWNER_EMAIL, NEW_OWNER_PASSWORD, 'company');
      if (coRestored?.status !== 'active' || restoredLogin.status !== 200) {
        throw new Error(`恢复运行中后校验失败：db=${coRestored?.status}, login=${restoredLogin.status}`);
      }
      assertions.boundary.restoredCompany = {
        dbStatus: coRestored.status,
        ownerLoginStatus: restoredLogin.status,
        mustChangePassword: restoredLogin.body?.user?.mustChangePassword === true,
      };

      // 关闭抽屉拍 result.webp：清晰的「平台管理」全景（3 家公司、青禾纺织运行中 / 专业版 / 1 / 1）
      await drawer.locator('button[aria-label="关闭"], .mist-drawer-close').first().click().catch(async () => {
        await page.keyboard.press('Escape');
      });
      await drawer.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
      await waitToastGone(page);
      await waitStable(page);
      await shot(page, path.join(out, 'result'));
      console.log('[result] saved result.webp');

      // 1280×800 横向溢出校验
      await page.setViewportSize({ width: 1280, height: 800 });
      await waitStable(page);
      const ov = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
      assertions.overflow1280['platform-admin'] = ov;
      if (ov > 2) throw new Error(`1280×800 platform-admin 存在横向溢出：${ov}px`);
      await page.setViewportSize(VIEWPORT);
    } finally {
      await browser.close();
    }

    if (errors.length) {
      throw new Error('捕获到 pageerror：\n' + errors.join('\n'));
    }

    const capture = {
      lessonId: LESSON_ID,
      viewport: VIEWPORT,
      frames,
      result: 'result.webp',
      provenance: {
        softwareCommit: COMMIT,
        capturedAt: new Date().toISOString(),
      },
      assertions,
    };
    fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify(capture, null, 2) + '\n');
    console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR}`);
  } finally {
    if (viteServer) {
      await viteServer.close().catch(() => {});
    }
    if (apiProc && !apiProc.killed) {
      apiProc.kill('SIGTERM');
      await new Promise(r => setTimeout(r, 400));
    }
    if (prisma) {
      await prisma.$disconnect().catch(() => {});
    }
    if (pgStarted) {
      try {
        execFileSync(pgCtl, ['-D', pgData, '-m', 'fast', 'stop'], { stdio: 'pipe' });
      } catch {
        // ignore stop errors
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    console.log('[cleanup] temp postgres, server, vite, and logs removed.');
  }
}

run().catch(err => {
  console.error('CAPTURE FAILED:', err);
  process.exit(1);
});
