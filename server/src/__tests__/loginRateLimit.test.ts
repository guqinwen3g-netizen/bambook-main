/**
 * 登录防爆破限流回归套件（运维冲刺 · 弱口令治理+防爆破）
 *
 * 覆盖：
 *   A. 限流器单元行为（滑动窗口/阈值/reset/窗口过期恢复）
 *   B. /login 端点集成（同 IP+账号 5 次失败后第 6 次 429；不同账号不受阻；成功清除计数）
 *
 * 测试通过 createAuthRouter 的 loginRateLimit 注入显式阈值，不影响生产默认值
 * （15 分钟 / 5 次）；亦可用 BAMBOOK_LOGIN_RATE_LIMIT_DISABLED=1 整体关闭。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createAuthRouter } from '../auth/route';
import { createLoginRateLimiter } from '../auth/loginRateLimiter';

// ─── A. 限流器单元测试 ───────────────────────────────────────────────────────
describe('createLoginRateLimiter（单元）', () => {
  it('窗口内失败达到阈值后封锁，retryAfterMs 为正', () => {
    let now = 1_000_000;
    const limiter = createLoginRateLimiter({ windowMs: 60_000, maxFailures: 3, now: () => now });
    const key = 'ip|account';
    expect(limiter.check(key).blocked).toBe(false);
    limiter.recordFailure(key);
    limiter.recordFailure(key);
    const third = limiter.recordFailure(key);
    expect(third.blocked).toBe(true);
    const verdict = limiter.check(key);
    expect(verdict.blocked).toBe(true);
    if (verdict.blocked) expect(verdict.retryAfterMs).toBeGreaterThan(0);
    limiter.dispose();
  });

  it('不同键互不影响', () => {
    const limiter = createLoginRateLimiter({ windowMs: 60_000, maxFailures: 2 });
    limiter.recordFailure('ip|a');
    limiter.recordFailure('ip|a');
    expect(limiter.check('ip|a').blocked).toBe(true);
    expect(limiter.check('ip|b').blocked).toBe(false);
    limiter.dispose();
  });

  it('reset 清除计数', () => {
    const limiter = createLoginRateLimiter({ windowMs: 60_000, maxFailures: 2 });
    limiter.recordFailure('ip|a');
    limiter.recordFailure('ip|a');
    expect(limiter.check('ip|a').blocked).toBe(true);
    limiter.reset('ip|a');
    expect(limiter.check('ip|a').blocked).toBe(false);
    limiter.dispose();
  });

  it('最早失败滑出窗口后自动解封', () => {
    let now = 1_000_000;
    const limiter = createLoginRateLimiter({ windowMs: 60_000, maxFailures: 2, now: () => now });
    limiter.recordFailure('ip|a');
    now += 30_000;
    limiter.recordFailure('ip|a');
    expect(limiter.check('ip|a').blocked).toBe(true);
    now += 31_000; // 第一次失败已滑出 60s 窗口
    expect(limiter.check('ip|a').blocked).toBe(false);
    limiter.dispose();
  });

  it('遵守 maxKeys 内存上限：先淘汰过期键，再优先淘汰未封锁键，防随机键洪泛 OOM 与冲刷封锁', () => {
    let now = 1_000_000;
    const limiter = createLoginRateLimiter({ windowMs: 60_000, maxFailures: 2, maxKeys: 3, now: () => now });
    // 封锁受害者键
    limiter.recordFailure('victim');
    limiter.recordFailure('victim');
    expect(limiter.check('victim').blocked).toBe(true);
    // 写入 2 个未封锁键填满容量 3
    limiter.recordFailure('noise-1');
    limiter.recordFailure('noise-2');
    expect(limiter.size()).toBe(3);
    // 写入第 4 个键触发淘汰：应淘汰未封锁键而非已封锁的 victim
    limiter.recordFailure('noise-3');
    expect(limiter.size()).toBe(3);
    expect(limiter.check('victim').blocked).toBe(true);
    // 超过时间窗后过期键会被回收
    now += 61_000;
    limiter.recordFailure('fresh');
    expect(limiter.size()).toBe(1);
    limiter.dispose();
  });
});

// ─── B. /login 端点集成测试 ──────────────────────────────────────────────────
const EXISTING_EMAIL = 'exists@bambook.test';
const CORRECT_PASSWORD = 'correct-horse-staple';

function buildPrismaMock() {
  const passwordHash = bcrypt.hashSync(CORRECT_PASSWORD, 4); // 测试用低 cost，加速
  return {
    userAccount: {
      findFirst: vi.fn(async ({ where }: any) => {
        const emailCond = where?.OR?.find((c: any) => c?.email?.equals);
        if (emailCond?.email?.equals === EXISTING_EMAIL) {
          return {
            id: 'usr_login_test',
            displayName: 'Login Tester',
            email: EXISTING_EMAIL,
            avatarUrl: null,
            passwordHash,
            status: 'active',
            primaryDeptId: 'dept-company',
            primaryDepartment: null,
            roles: [],
          };
        }
        return null;
      }),
      update: vi.fn(async () => ({})),
    },
    auditLog: { create: vi.fn(async () => ({})) },
    userPermissionOverrides: { findMany: vi.fn(async () => []) },
  } as any;
}

function buildApp(prisma: any) {
  const app = express();
  app.use(express.json());
  app.use(
    '/auth',
    createAuthRouter({
      prisma,
      // 显式阈值：与生产默认一致（15 分钟/5 次），窗口缩短不影响计数语义
      loginRateLimit: { windowMs: 15 * 60 * 1000, maxFailures: 5 },
    }),
  );
  return app;
}

describe('/login 防爆破（集成）', () => {
  it('同一 IP+账号连续 5 次失败后，第 6 次返回 429 RATE_LIMITED', async () => {
    const app = buildApp(buildPrismaMock());
    for (let i = 0; i < 5; i++) {
      const res = await request(app).post('/auth/login').send({ email: 'nobody@bambook.test', password: 'wrong' });
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('INVALID_CREDENTIALS');
      // 401 文案前端直渲，必须为中文（R678 登录域收口）
      expect(res.body.message).toBe('姓名/邮箱或密码不正确。');
    }
    const blocked = await request(app).post('/auth/login').send({ email: 'nobody@bambook.test', password: 'wrong' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.ok).toBe(false);
    expect(blocked.body.error).toBe('RATE_LIMITED');
    expect(blocked.body.retryAfterMs).toBeGreaterThan(0);
  });

  it('某账号被封不影响同 IP 下其他账号登录', async () => {
    const app = buildApp(buildPrismaMock());
    for (let i = 0; i < 5; i++) {
      await request(app).post('/auth/login').send({ email: 'nobody@bambook.test', password: 'wrong' });
    }
    // 另一个账号仍可正常走完密码校验（此处密码错误 → 401 而非 429）
    const other = await request(app).post('/auth/login').send({ email: EXISTING_EMAIL, password: 'wrong' });
    expect(other.status).toBe(401);
    expect(other.body.error).toBe('INVALID_CREDENTIALS');
  });

  it('登录成功后清除该 IP+账号的失败计数', async () => {
    const app = buildApp(buildPrismaMock());
    // 先积累 4 次失败
    for (let i = 0; i < 4; i++) {
      await request(app).post('/auth/login').send({ email: EXISTING_EMAIL, password: 'wrong' });
    }
    // 成功登录 → 计数清零
    const ok = await request(app).post('/auth/login').send({ email: EXISTING_EMAIL, password: CORRECT_PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.body.ok).toBe(true);
    // 再失败 4 次：若未清零，第 1 次失败时计数已达 5 会被 429
    for (let i = 0; i < 4; i++) {
      const res = await request(app).post('/auth/login').send({ email: EXISTING_EMAIL, password: 'wrong' });
      expect(res.status).toBe(401);
    }
    // 第 5 次失败达到阈值，下一次请求被 429
    await request(app).post('/auth/login').send({ email: EXISTING_EMAIL, password: 'wrong' });
    const blocked = await request(app).post('/auth/login').send({ email: EXISTING_EMAIL, password: 'wrong' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('RATE_LIMITED');
  });

  it('loginRateLimit: false 时不限流（测试/应急开关）', async () => {
    const prisma = buildPrismaMock();
    const app = express();
    app.use(express.json());
    app.use('/auth', createAuthRouter({ prisma, loginRateLimit: false }));
    for (let i = 0; i < 8; i++) {
      const res = await request(app).post('/auth/login').send({ email: 'nobody@bambook.test', password: 'wrong' });
      expect(res.status).toBe(401);
    }
  });
});

describe('生产防降级与 /send-code IP 限流与错误脱敏', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevJwt = process.env.JWT_SECRET;
  const prevDisabled = process.env.BAMBOOK_LOGIN_RATE_LIMIT_DISABLED;
  const prevFallback = process.env.AUTH_ALLOW_DEV_EMAIL_FALLBACK;

  afterEach(() => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
    if (prevJwt === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = prevJwt;
    if (prevDisabled === undefined) delete process.env.BAMBOOK_LOGIN_RATE_LIMIT_DISABLED; else process.env.BAMBOOK_LOGIN_RATE_LIMIT_DISABLED = prevDisabled;
    if (prevFallback === undefined) delete process.env.AUTH_ALLOW_DEV_EMAIL_FALLBACK; else process.env.AUTH_ALLOW_DEV_EMAIL_FALLBACK = prevFallback;
  });

  it('生产环境禁止 BAMBOOK_LOGIN_RATE_LIMIT_DISABLED=1 关闭登录限流', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'p'.repeat(48);
    process.env.BAMBOOK_LOGIN_RATE_LIMIT_DISABLED = '1';
    const app = express();
    app.use(express.json());
    app.use('/auth', createAuthRouter({ prisma: buildPrismaMock() }));
    for (let i = 0; i < 5; i++) {
      const res = await request(app).post('/auth/login').send({ email: 'nobody@bambook.test', password: 'wrong' });
      expect(res.status).toBe(401);
    }
    const blocked = await request(app).post('/auth/login').send({ email: 'nobody@bambook.test', password: 'wrong' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('RATE_LIMITED');
  });

  it('非生产环境仍允许 BAMBOOK_LOGIN_RATE_LIMIT_DISABLED=1 关闭登录限流', async () => {
    process.env.NODE_ENV = 'development';
    process.env.BAMBOOK_LOGIN_RATE_LIMIT_DISABLED = '1';
    const app = express();
    app.use(express.json());
    app.use('/auth', createAuthRouter({ prisma: buildPrismaMock() }));
    for (let i = 0; i < 7; i++) {
      const res = await request(app).post('/auth/login').send({ email: 'nobody@bambook.test', password: 'wrong' });
      expect(res.status).toBe(401);
    }
  });

  it('POST /send-code 按 IP 限流并脱敏底层 SMTP/Resend 异常，不在响应暴露传输凭据与错误原文', async () => {
    const email: any = {
      isReal: true,
      describe: () => 'smtp://secret-user@internal-smtp.local:465 (TLS)',
      send: vi.fn(async () => { throw new Error('535 5.7.8 Authentication credentials invalid for secret-user'); }),
    };
    const app = express();
    app.use(express.json());
    app.use('/auth', createAuthRouter({
      prisma: buildPrismaMock(),
      email,
      sendCodeRateLimit: { windowMs: 60_000, maxRequests: 2 },
    }));

    const r1 = await request(app).post('/auth/send-code').send({ email: 'a1@example.test', purpose: 'reset_password' });
    expect(r1.status).toBe(502);
    expect(r1.body.error).toBe('EMAIL_FAILED');
    expect(JSON.stringify(r1.body)).not.toContain('535');
    expect(JSON.stringify(r1.body)).not.toContain('secret-user');
    expect(JSON.stringify(r1.body)).not.toContain('internal-smtp');

    const r2 = await request(app).post('/auth/send-code').send({ email: 'a2@example.test', purpose: 'reset_password' });
    expect(r2.status).toBe(502);

    const r3 = await request(app).post('/auth/send-code').send({ email: 'a3@example.test', purpose: 'reset_password' });
    expect(r3.status).toBe(429);
    expect(r3.body.error).toBe('RATE_LIMITED');
    expect(Number(r3.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('生产环境即使配置 AUTH_ALLOW_DEV_EMAIL_FALLBACK=1 也不回显 devCode', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'p'.repeat(48);
    process.env.AUTH_ALLOW_DEV_EMAIL_FALLBACK = '1';
    const email: any = {
      isReal: false,
      describe: () => 'console',
      send: vi.fn(async () => undefined),
    };
    const app = express();
    app.use(express.json());
    app.use('/auth', createAuthRouter({ prisma: buildPrismaMock(), email }));
    const res = await request(app).post('/auth/send-code').send({ email: 'prod@example.test', purpose: 'reset_password' });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('EMAIL_NOT_CONFIGURED');
    expect(res.body.devCode).toBeUndefined();
    expect(res.body.transport).toBeUndefined();
  });
});
