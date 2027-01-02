import { isAvatarIdentity } from '../shared/avatarAppearance';
import { publicEntryForHost } from '../shared/bambookPublicOrigins';
import { accountAccessRouter } from './accountAccess';
import { CompanyAccessError, validateCompanySession } from './companyAccess';
import { selfRegistrationRouter } from './selfRegistration';
import { passwordProblem } from './passwordPolicy';
import { Router, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { createAuthService } from './service';
import { AgentRole } from '../agent/types';
import { EmailService, buildVerificationEmail, createEmailService, isDevEmailFallbackAllowed } from './email';
import { VerificationStore, createVerificationStore } from './verification';
import { logger } from '../lib/logger';
import { ROLE_ID_TO_LEGACY_AGENT_ROLE } from './permissionService';
import { buildLoadedAuthTokenPayload, platformCompanyUser, loadUserWithRoles, serializeAuthUser } from './tokenHelpers';
import { createLoginRateLimiter } from './loginRateLimiter';
import { pickRequestToken } from './middleware';
import { invalidateAccountStatusCache, passwordChangeRequiredMessage } from './accountStatusGuard';
import { isTokenRevoked,revokeAllSessions } from './sessionRevocation';
import {createCurrentSessionGuard,currentSessionKey,currentLogoutTarget,isCurrentSessionRevoked,issueLogoutTicket,targetFromLogoutTicket,revokeLogoutTarget} from './currentSessionRevocation';
import { clearSessionCookie, newSession, sessionOf, writeSession, SessionExpiredError, SESSION_COOKIE, type SessionClaims } from './sessionLifetime';
import { resolveAuditActorId } from '../audit/routeAudit';
import { asyncHandler } from '../lib/asyncHandler';

type AuthRouterOptions = {
  prisma: PrismaClient;
  email?: EmailService;
  verification?: VerificationStore;
  requireEmailVerification?: boolean;
  /**
   * 登录防爆破限流配置（默认：同一 IP+账号 15 分钟内最多 5 次失败；同 IP 15 分钟内最多 30 次失败防喷洒）。
   * 传 false 显式关闭（测试场景）；非生产环境可用 BAMBOOK_LOGIN_RATE_LIMIT_DISABLED=1 关闭，
   * 生产环境禁止通过环境变量关闭登录限流。
   * 亦可用 BAMBOOK_LOGIN_RATE_LIMIT_WINDOW_MS / BAMBOOK_LOGIN_RATE_LIMIT_MAX_FAILURES /
   * BAMBOOK_LOGIN_IP_RATE_LIMIT_WINDOW_MS / BAMBOOK_LOGIN_IP_RATE_LIMIT_MAX_FAILURES 调整阈值。
   */
  loginRateLimit?: { windowMs?: number; maxFailures?: number; ipWindowMs?: number; ipMaxFailures?: number } | false;
  /** POST /send-code 按 IP 限流配置（默认：同 IP 15 分钟内最多 10 次）。 */
  sendCodeRateLimit?: { windowMs?: number; maxRequests?: number } | false;
  /** POST /register、/register/company 与 /register/join 按 IP 限流配置。 */
  registerRateLimit?: { windowMs?: number; maxRequests?: number } | false;
  /** POST /change-password 与 POST /change-email 当前密码校验失败有界限流（默认 15 分钟 5 次失败）。 */
  passwordVerifyRateLimit?: { windowMs?: number; maxFailures?: number } | false;
};

const COOKIE_NAME = SESSION_COOKIE;
const AVATAR_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/;

function tokenIssuedAtSec(payload: { credentialIssuedAt?: unknown; iat?: unknown } | null | undefined): number | undefined {
  if (typeof payload?.credentialIssuedAt === 'number' && Number.isFinite(payload.credentialIssuedAt)) {
    return payload.credentialIssuedAt;
  }
  if (typeof payload?.iat === 'number' && Number.isFinite(payload.iat)) {
    return payload.iat;
  }
  return undefined;
}

function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeLoginIdentifier(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const MAX_DISPLAY_NAME_LENGTH = 120;

function parseDisplayName(raw: unknown): { ok: true; value: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string') {
    return { ok: false, reason: '姓名格式不正确。' };
  }
  const value = raw.trim();
  if (!value) {
    return { ok: false, reason: '姓名不能为空。' };
  }
  if (value.length > MAX_DISPLAY_NAME_LENGTH) {
    return { ok: false, reason: `姓名不能超过 ${MAX_DISPLAY_NAME_LENGTH} 个字符。` };
  }
  return { ok: true, value };
}

function assertDirectHumanFullSession(
  payload: { actorKind?: unknown; permissionCeiling?: unknown } | null | undefined,
  res: Response,
): boolean {
  const isAgent = payload?.actorKind === 'agent';
  const restrictedCeiling = Array.isArray(payload?.permissionCeiling) && !payload.permissionCeiling.includes('*');
  if (isAgent || restrictedCeiling) {
    res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '该账号安全操作仅限完整权限的本人直接会话执行。' });
    return false;
  }
  return true;
}

export function createAuthRouter(options: AuthRouterOptions) {
  const router = Router();
  const auth = createAuthService();
  router.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
  router.use(createCurrentSessionGuard(options.prisma,{employeeOnly:true}));
  const issuedSession=(token:string)=>({token,logoutTicket:issueLogoutTicket(auth,auth.verifyToken(token),token)});
  const email = options.email || createEmailService();
  const verification = options.verification || createVerificationStore();
  router.use('/account-access', accountAccessRouter(options.prisma, { email }));
  router.use(selfRegistrationRouter({
    prisma: options.prisma,
    verification,
    hashPassword: password => auth.hashPassword(password),
    requireEmailVerification: options.requireEmailVerification !== false,
    registerRateLimit: options.registerRateLimit,
  }));

  const isProduction = process.env.NODE_ENV === 'production';
  const envDisableLoginRateLimit = process.env.BAMBOOK_LOGIN_RATE_LIMIT_DISABLED === '1';
  if (isProduction && envDisableLoginRateLimit) {
    logger.warn('[SECURITY] 生产环境禁止通过 BAMBOOK_LOGIN_RATE_LIMIT_DISABLED=1 关闭登录限流，已强制保持开启');
  }
  const envWindowMs = Number(process.env.BAMBOOK_LOGIN_RATE_LIMIT_WINDOW_MS);
  const envMaxFailures = Number(process.env.BAMBOOK_LOGIN_RATE_LIMIT_MAX_FAILURES);
  const envLoginIpWindowMs = Number(process.env.BAMBOOK_LOGIN_IP_RATE_LIMIT_WINDOW_MS);
  const envLoginIpMaxFailures = Number(process.env.BAMBOOK_LOGIN_IP_RATE_LIMIT_MAX_FAILURES);
  const loginRateLimitDisabled = options.loginRateLimit === false || (!isProduction && envDisableLoginRateLimit);
  const loginRateLimiter = loginRateLimitDisabled
    ? null
    : createLoginRateLimiter({
        windowMs: (options.loginRateLimit && options.loginRateLimit.windowMs) || envWindowMs || undefined,
        maxFailures: (options.loginRateLimit && options.loginRateLimit.maxFailures) || envMaxFailures || undefined,
      });
  const loginIpRateLimiter = loginRateLimitDisabled
    ? null
    : createLoginRateLimiter({
        windowMs:
          (options.loginRateLimit && (options.loginRateLimit.ipWindowMs || options.loginRateLimit.windowMs))
          || envLoginIpWindowMs
          || envWindowMs
          || 15 * 60 * 1000,
        maxFailures: (options.loginRateLimit && options.loginRateLimit.ipMaxFailures) || envLoginIpMaxFailures || 30,
      });

  const envSendCodeWindowMs = Number(process.env.BAMBOOK_SEND_CODE_RATE_LIMIT_WINDOW_MS);
  const envSendCodeMax = Number(process.env.BAMBOOK_SEND_CODE_RATE_LIMIT_MAX);
  const sendCodeIpLimiter =
    options.sendCodeRateLimit === false
      ? null
      : createLoginRateLimiter({
          windowMs: (options.sendCodeRateLimit && options.sendCodeRateLimit.windowMs) || envSendCodeWindowMs || 15 * 60 * 1000,
          maxFailures: (options.sendCodeRateLimit && options.sendCodeRateLimit.maxRequests) || envSendCodeMax || 10,
        });

  const envRegWindowMs = Number(process.env.BAMBOOK_REGISTER_RATE_LIMIT_WINDOW_MS);
  const envRegMax = Number(process.env.BAMBOOK_REGISTER_RATE_LIMIT_MAX);
  const registerIpLimiter =
    options.registerRateLimit === false
      ? null
      : createLoginRateLimiter({
          windowMs: (options.registerRateLimit && options.registerRateLimit.windowMs) || envRegWindowMs || 15 * 60 * 1000,
          maxFailures: (options.registerRateLimit && options.registerRateLimit.maxRequests) || envRegMax || 10,
        });

  const envPwdVerifyWindowMs = Number(process.env.BAMBOOK_PASSWORD_VERIFY_RATE_LIMIT_WINDOW_MS);
  const envPwdVerifyMax = Number(process.env.BAMBOOK_PASSWORD_VERIFY_RATE_LIMIT_MAX_FAILURES);
  const passwordVerifyRateLimiter =
    options.passwordVerifyRateLimit === false
      ? null
      : createLoginRateLimiter({
          windowMs: (options.passwordVerifyRateLimit && options.passwordVerifyRateLimit.windowMs) || envPwdVerifyWindowMs || 15 * 60 * 1000,
          maxFailures: (options.passwordVerifyRateLimit && options.passwordVerifyRateLimit.maxFailures) || envPwdVerifyMax || 5,
        });

  /**
   * 读取账号所属的启用中公司。测试替身或未迁移库可能没有 CompanyMember 模型，
   * 此时返回空列表（保持历史单租户行为），不因缺模型直接 500。
   */
  async function loadCompanyMemberships(userId: string) {
    const prisma: any = options.prisma;
    if (typeof prisma?.companyMember?.findMany !== 'function') return [];
    const COMPANY_MEMBERSHIP_CAP = 200;
    const rows = await prisma.companyMember.findMany({
      where: { userId, status: 'active' },
      include: { company: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: COMPANY_MEMBERSHIP_CAP + 1,
    }) as Array<{
      companyId: string;
      jobTitle: string | null;
      company: { id: string; name: string; slug: string; status: string };
    }>;
    if (rows.length > COMPANY_MEMBERSHIP_CAP) {
      throw new CompanyAccessError('AUTHORIZATION_UNAVAILABLE', '账号所属公司数量超出安全上限，请联系管理员核对。', 503);
    }
    return rows;
  }

  router.post('/login', asyncHandler(async (req: Request, res: Response) => {
    const { email, identifier, password } = req.body || {};
    const loginIdentifier = normalizeLoginIdentifier(identifier || email);
    if (!loginIdentifier || typeof password !== 'string' || !password) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '请填写姓名/邮箱和密码。' });
    }
    const maxLoginIdentifierLen = loginIdentifier.includes('@') ? 254 : 120;
    if (loginIdentifier.length > maxLoginIdentifierLen) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '账号或邮箱长度超出限制。' });
    }

    // 防爆破：同一 IP+账号 与 同 IP 失败滑动窗口双维校验，超限直接 429（不查库）
    const clientIp = req.ip || 'unknown';
    const rateLimitKey = `${clientIp}|${loginIdentifier.toLowerCase()}`;
    const ipRateLimitKey = `login-ip|${clientIp}`;
    if (loginRateLimiter || loginIpRateLimiter) {
      const accountVerdict = loginRateLimiter?.check(rateLimitKey);
      const ipVerdict = loginIpRateLimiter?.check(ipRateLimitKey);
      const blockedVerdict = accountVerdict?.blocked ? accountVerdict : ipVerdict?.blocked ? ipVerdict : null;
      if (blockedVerdict && blockedVerdict.blocked) {
        res.set('Retry-After', String(Math.max(1, Math.ceil(blockedVerdict.retryAfterMs / 1000))));
        return res.status(429).json({
          ok: false,
          error: 'RATE_LIMITED',
          message: '登录失败次数过多，请稍后重试。',
          retryAfterMs: blockedVerdict.retryAfterMs,
        });
      }
    }

    const normalizedEmail = normalizeEmail(loginIdentifier);
    const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail);
    const loginUserInclude = {
      roles: { include: { department: true, role: { include: { permissions: { include: { permission: true } } } } } },
      primaryDepartment: true,
    };

    let user: any = null;
    let passwordVerified = false;
    const MAX_DISPLAY_NAME_LOGIN_CANDIDATES = 5;
    if (looksLikeEmail) {
      user = await options.prisma.userAccount.findFirst({
        where: {
          deletedAt: null,
          OR: [{ email: { equals: normalizedEmail, mode: 'insensitive' } }],
        },
        include: loginUserInclude,
      });
    } else {
      const identifierOr = [
        { displayName: { equals: loginIdentifier, mode: 'insensitive' as const } },
        { email: { equals: normalizedEmail, mode: 'insensitive' as const } },
      ];
      if (typeof (options.prisma.userAccount as any).findMany === 'function') {
        // 按姓名登录两阶段查询（按创建时间升序 + id 升序确定性排序，有界窗口 take: 5）：
        // 1) 优先仅匹配最早创建的 5 个 active 账号，绝不在验密前因重名返回 409，也不设 >5 的 401 悬崖：
        //    - 既防止攻击者批量注册活跃同名空壳号把老老板挤出登录窗口（后注册账号永远排在老账号之后）；
        //    - 也防止无密码跨租户探测某姓名是否已有其他活跃账号（存在性 Oracle）；
        //    - 仅对窗口内活跃候选逐个验密：恰好 1 个通过→登录该账号；0 个通过→统一 401+记限流；
        //      >=2 个通过（仅持正确密码者可见）→返回 409 提示改用邮箱登录，彻底杜绝串号；
        //      超过 5 个同名的极端场景下，第 6 个以后账号可直接使用邮箱登录。
        const activeMatches = await options.prisma.userAccount.findMany({
          where: { deletedAt: null, status: 'active', OR: identifierOr },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: MAX_DISPLAY_NAME_LOGIN_CANDIDATES,
          include: loginUserInclude,
        });
        if (activeMatches.length === 1) {
          user = activeMatches[0];
        } else if (activeMatches.length > 1) {
          const verifiedMatches: any[] = [];
          for (const candidate of activeMatches) {
            if (!candidate.passwordHash) continue;
            if (await auth.verifyPassword(password, candidate.passwordHash)) {
              verifiedMatches.push(candidate);
            }
          }
          if (verifiedMatches.length >= 2) {
            loginIpRateLimiter?.recordFailure(ipRateLimitKey);
            return res.status(409).json({
              ok: false,
              error: 'AMBIGUOUS_LOGIN_IDENTIFIER',
              message: '存在重名账号，请使用邮箱登录。',
            });
          }
          if (verifiedMatches.length === 1) {
            user = verifiedMatches[0];
            passwordVerified = true;
          } else {
            loginRateLimiter?.recordFailure(rateLimitKey);
            loginIpRateLimiter?.recordFailure(ipRateLimitKey);
            return res.status(401).json({ ok: false, error: 'INVALID_CREDENTIALS', message: '姓名/邮箱或密码不正确。' });
          }
        } else {
          // 2) 无活跃同名时再查非活跃账号：仅当唯一命中时进入先验密码流程（密码正确后才展示具体状态）；
          //    若存在多个非活跃重名，不提前返回重名提示以免构成无密码探测离职/待审账号的侧信道，统一返回 401。
          const inactiveMatches = await options.prisma.userAccount.findMany({
            where: { deletedAt: null, status: { not: 'active' }, OR: identifierOr },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: 2,
            include: loginUserInclude,
          });
          if (inactiveMatches.length === 1) {
            user = inactiveMatches[0];
          }
        }
      } else {
        user = await options.prisma.userAccount.findFirst({
          where: { deletedAt: null, OR: identifierOr },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          include: loginUserInclude,
        });
      }
    }

    if (!user || !user.passwordHash) {
      loginRateLimiter?.recordFailure(rateLimitKey);
      loginIpRateLimiter?.recordFailure(ipRateLimitKey);
      return res.status(401).json({ ok: false, error: 'INVALID_CREDENTIALS', message: '姓名/邮箱或密码不正确。' });
    }

    // 先验证密码，再检查账号状态：密码错误统一记限流并返回 INVALID_CREDENTIALS，
    // 绝不在未验密码前泄露 pending / rejected / disabled 状态，杜绝无密码批量枚举。
    if (!passwordVerified) {
      const valid = await auth.verifyPassword(password, user.passwordHash);
      if (!valid) {
        loginRateLimiter?.recordFailure(rateLimitKey);
        loginIpRateLimiter?.recordFailure(ipRateLimitKey);
        return res.status(401).json({ ok: false, error: 'INVALID_CREDENTIALS', message: '姓名/邮箱或密码不正确。' });
      }
    }

    if (user.status === 'pending') {
      return res.status(403).json({ ok: false, error: 'PENDING_APPROVAL', message: '账号待管理员审批，请联系管理员。' });
    }
    if (user.status === 'rejected') {
      return res.status(403).json({ ok: false, error: 'REJECTED', message: '账号申请已被拒绝。' });
    }
    if (user.status === 'disabled') {
      return res.status(403).json({ ok: false, error: 'DISABLED', message: '账号已被停用。' });
    }
    if (user.status !== 'active') {
      return res.status(403).json({ ok: false, error: 'INACTIVE', message: '账号当前不可用。' });
    }

    // 登录密码与账号状态均通过：清除该 IP+账号的失败计数
    loginRateLimiter?.reset(rateLimitKey);

    // 平台管理入口与公司登录入口分开（2026-10-26 用户定案）：平台账号只能从平台入口登录，公司账号只能从公司入口登录。
    const entryHost = publicEntryForHost(String(req.headers.host ?? ''));
    const entry = entryHost ?? (req.body?.entry === 'platform' ? 'platform' : 'company');
    if (entryHost && req.body?.entry && req.body.entry !== entryHost) return res.status(403).json({ ok: false, error: entryHost === 'platform' ? 'PLATFORM_ENTRY_ONLY' : 'COMPANY_ENTRY_ONLY', message: entryHost === 'platform' ? '请从公司入口登录公司账号。' : '请从平台管理入口登录平台账号。' });
    const platformAccount = (user as any).platformRole === 'platform_admin';
    if (entry === 'platform' && !platformAccount) return res.status(403).json({ ok: false, error: 'PLATFORM_ENTRY_ONLY', message: '该账号不是平台账号，请从公司登录入口登录。' });
    if (entry === 'company' && platformAccount) return res.status(403).json({ ok: false, error: 'COMPANY_ENTRY_ONLY', message: '平台账号请从平台管理入口登录。' });

    // 多租户：确定本次会话进入哪家公司。一个账号可属于多家公司，
    // 多家时先返回公司列表让用户选择；未归属任何公司时保持历史行为（companyId 为空）。
    let companyMemberships: Awaited<ReturnType<typeof loadCompanyMemberships>>;
    try {
      companyMemberships = await loadCompanyMemberships(user.id);
    } catch (error) {
      if (error instanceof CompanyAccessError) {
        return res.status(error.status).json({ ok: false, error: error.code, message: error.message });
      }
      throw error;
    }
    const activeCompanies = companyMemberships.filter((m) => m.company.status === 'active');
    if (!activeCompanies.length && typeof options.prisma.companyMember?.count === 'function'
      && await options.prisma.companyMember.count({ where: { userId: user.id } }) > 0) {
      return res.status(403).json({ ok: false, error: 'COMPANY_ACCESS_DENIED', message: '没有可访问的公司，请联系管理员。' });
    }
    const requestedCompanyId = typeof req.body?.companyId === 'string' ? req.body.companyId.trim() : '';
    if (requestedCompanyId && !activeCompanies.some((m) => m.companyId === requestedCompanyId)) {
      return res.status(403).json({ ok: false, error: 'COMPANY_ACCESS_DENIED', message: '当前账号无法访问该公司。' });
    }
    if (!requestedCompanyId && activeCompanies.length > 1) {
      return res.json({
        ok: true,
        needsCompany: true,
        companies: activeCompanies.map((m) => ({
          id: m.company.id,
          name: m.company.name,
          slug: m.company.slug,
          jobTitle: m.jobTitle,
        })),
      });
    }
    const entryCompany = requestedCompanyId
      ? activeCompanies.find((m) => m.companyId === requestedCompanyId)!.company
      : activeCompanies[0]?.company ?? null;
    const remember = req.body?.remember === true || (req.body?.remember === undefined && req.body?.rememberMe === true);
    return issueSession(req, res, user, newSession(remember), entryCompany ? { id: entryCompany.id, name: entryCompany.name, slug: entryCompany.slug } : null);
  }));

  async function issueSession(req: Request, res: Response, user: any, session: SessionClaims, company: { id: string; name: string; slug: string } | null = null) {
    let tokenPayload;
    try {
      const sessionCompanyId = company?.id ?? (typeof (options.prisma as any).companyMember?.findFirst === 'function' ? null : undefined);
      tokenPayload = await buildLoadedAuthTokenPayload(options.prisma, user, sessionCompanyId);
    } catch (error) {
      if (error instanceof CompanyAccessError) return res.status(error.status).json({ ok: false, error: error.code, message: error.message });
      logger.error('[auth] current authorization load failed', { userId: user.id, error: (error as Error).message });
      return res.status(500).json({ ok: false, error: 'AUTHORIZATION_LOAD_FAILED', message: '账号权限暂时无法加载，请稍后重试。' });
    }
    const { roles, permissions, departmentIds, roleIds: newRoleIds } = tokenPayload;

    const token = writeSession(res, auth, tokenPayload, session);

    await options.prisma.userAccount.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date(), lastLoginIp: req.ip || null },
    });

    await options.prisma.auditLog.create({
      data: { id: `alog_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, actorId: user.id, action: 'login', ip: req.ip, companyId: company?.id ?? null },
    }).catch((err: unknown) => {
      logger.warn('[auth] login auditLog create failed', {
        userId: user.id,
        action: 'login',
        companyId: company?.id ?? null,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    return res.json({
      ok: true,
      user: serializeAuthUser(user, roles, permissions, departmentIds, { companyId: tokenPayload.companyId, newRoleIds, authorizationLoaded: tokenPayload.authorizationLoaded }),
      ...issuedSession(token),
      ...(company ? { company } : {}),
    });
  }

  // Retired authentication endpoints never accept old challenge tokens or create new bindings.
  router.all(['/login/mfa', '/mfa', '/mfa/*'], (_req, res) => {
    res.status(410).json({ ok: false, error: 'AUTH_METHOD_RETIRED', message: '此验证方式已停用，请返回登录页使用账号密码登录。' });
  });

  router.post('/send-code', asyncHandler(async (req: Request, res: Response) => {
    try {
      if (sendCodeIpLimiter) {
        const ipKey = `send-code|${req.ip || 'unknown'}`;
        const ipVerdict = sendCodeIpLimiter.check(ipKey);
        if (ipVerdict.blocked) {
          res.set('Retry-After', String(Math.max(1, Math.ceil(ipVerdict.retryAfterMs / 1000))));
          return res.status(429).json({
            ok: false,
            error: 'RATE_LIMITED',
            message: '请求过于频繁，请稍后再试。',
            retryAfterMs: ipVerdict.retryAfterMs,
          });
        }
        sendCodeIpLimiter.recordFailure(ipKey);
      }

      const { email: targetEmail, purpose } = req.body || {};
      if (!targetEmail || typeof targetEmail !== 'string') {
        return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '请提供邮箱。' });
      }
      const normalizedEmail = normalizeEmail(targetEmail);
      if (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        return res.status(400).json({ ok: false, error: 'INVALID_EMAIL', message: '邮箱格式不正确。' });
      }
      if (purpose === 'reset_password') {
        return res.status(400).json({ ok: false, error: 'INVALID_PURPOSE', message: '请使用找回密码入口重置登录密码。' });
      }
      const finalPurpose = purpose === 'change_email' ? 'change_email' : 'register';
      if (finalPurpose === 'change_email') {
        const reqToken = pickRequestToken(req);
        if (!reqToken) {
          return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '修改邮箱前请先登录。' });
        }
        let callerPayload: ReturnType<typeof auth.verifyToken>;
        try {
          callerPayload = auth.verifyToken(reqToken);
        } catch {
          return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
        }
        if (!callerPayload || typeof callerPayload.userId !== 'string' || !callerPayload.userId || (callerPayload as any).kind === 'customer') {
          return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
        }
        if (!assertDirectHumanFullSession(callerPayload as any, res)) return;
        if (typeof options.prisma.userAccount?.findUnique === 'function') {
          const caller = await options.prisma.userAccount.findUnique({
            where: { id: callerPayload.userId },
            select: { status: true, deletedAt: true, metadata: true, platformRole: true },
          });
          if (!caller || caller.status !== 'active' || caller.deletedAt != null) {
            return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。' });
          }
          const hostEntry = publicEntryForHost(String(req.headers.host ?? ''));
          if (hostEntry === 'company' && caller.platformRole) {
            return res.status(403).json({ ok: false, error: 'PLATFORM_ENTRY_ONLY', message: '请从平台管理入口操作。' });
          }
          if (hostEntry === 'platform' && !caller.platformRole) {
            return res.status(403).json({ ok: false, error: 'COMPANY_ENTRY_ONLY', message: '请从公司入口操作。' });
          }
          if (isTokenRevoked(caller.metadata, tokenIssuedAtSec(callerPayload as any), callerPayload.credentialVersion)) {
            return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' });
          }
          try {
            if (await isCurrentSessionRevoked(options.prisma, callerPayload, reqToken)) {
              return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '当前登录已退出，请重新登录。' });
            }
          } catch {
            return res.status(503).json({ ok: false, error: 'SESSION_STATUS_UNAVAILABLE', message: '登录状态校验暂时不可用，请稍后重试。' });
          }
          if ((caller.metadata as Record<string, unknown> | null)?.forceChangePassword === true) {
            return res.status(403).json({ ok: false, error: 'PASSWORD_CHANGE_REQUIRED', message: '请先修改登录密码后再更换邮箱。' });
          }
        }
      }

      if (finalPurpose === 'register' || finalPurpose === 'change_email') {
        const existing = await options.prisma.userAccount.findFirst({
          where: { email: { equals: normalizedEmail, mode: 'insensitive' }, deletedAt: null },
        });
        if (existing) {
          return res.status(409).json({ ok: false, error: 'DUPLICATE', message: finalPurpose === 'change_email' ? '该邮箱已被其他账号使用，请换一个邮箱。' : '该邮箱已注册或正在审批中。' });
        }
      }

      const issued = await verification.issueCode(normalizedEmail, finalPurpose);
      if (issued.ok === false) {
        if (typeof issued.retryAfterMs === 'number' && Number.isFinite(issued.retryAfterMs)) {
          res.set('Retry-After', String(Math.max(1, Math.ceil(issued.retryAfterMs / 1000))));
        }
        return res.status(429).json({ ok: false, error: issued.error, message: issued.message, retryAfterMs: issued.retryAfterMs });
      }

      const message = buildVerificationEmail(issued.code, finalPurpose);
      message.to = normalizedEmail;

      // 凭证类邮件（注册验证码 / 重置密码）不允许静默降级：通道没配好时必须显式失败，
      // 不能回「已发送」却永远送不到。本地联调可显式设 AUTH_ALLOW_DEV_EMAIL_FALLBACK=1 放行（生产环境始终禁止）。
      const devFallback = process.env.NODE_ENV !== 'production' && !email.isReal && isDevEmailFallbackAllowed();
      if (!email.isReal && !devFallback) {
        logger.error('[send-code] 邮件通道未配置，验证码无法送达', {
          to: normalizedEmail,
          transport: email.describe(),
        });
        return res.status(503).json({
          ok: false,
          error: 'EMAIL_NOT_CONFIGURED',
          message: '邮件发送通道未配置，验证码无法送达。请联系管理员配置邮件服务后再试。',
        });
      }

      try {
        await email.send(message);
      } catch (err) {
        logger.error('[send-code] email send failed', { error: err instanceof Error ? err.message : String(err) });
        if (!devFallback) {
          return res.status(502).json({
            ok: false,
            error: 'EMAIL_FAILED',
            message: '验证码邮件发送失败，请稍后重试。',
          });
        }
        logger.warn('[send-code] dev fallback 生效：发送失败仍放行', { to: normalizedEmail });
      }

      return res.json({
        ok: true,
        message: `验证码已发送至 ${normalizedEmail}，10 分钟内有效。`,
        expiresAt: issued.expiresAt.toISOString(),
        cooldownMs: issued.cooldownMs,
        // 仅显式开启开发降级时回显，便于本地跑通注册流程；真实通道与生产环境绝不回显。
        ...(devFallback ? { devCode: issued.code, transport: email.describe() } : {}),
      });
    } catch (err) {
      logger.error('[send-code] unexpected failure', { error: err instanceof Error ? err.message : String(err) });
      return res.status(500).json({ ok: false, error: 'SEND_CODE_FAILED', message: '验证码暂时无法发送，请稍后重试。' });
    }
  }));

  router.post('/register', asyncHandler(async (req: Request, res: Response) => {
    if (registerIpLimiter) {
      const ipKey = `register|${req.ip || 'unknown'}`;
      const ipVerdict = registerIpLimiter.check(ipKey);
      if (ipVerdict.blocked) {
        res.set('Retry-After', String(Math.max(1, Math.ceil(ipVerdict.retryAfterMs / 1000))));
        return res.status(429).json({
          ok: false,
          error: 'RATE_LIMITED',
          message: '操作过于频繁，请稍后再试。',
          retryAfterMs: ipVerdict.retryAfterMs,
        });
      }
      registerIpLimiter.recordFailure(ipKey);
    }
    const prismaAny: any = options.prisma;
    if (typeof prismaAny?.company?.count === 'function' && (await prismaAny.company.count()) > 0) {
      return res.status(410).json({
        ok: false,
        error: 'LEGACY_REGISTRATION_RETIRED',
        message: '旧单租户注册入口已停用，请通过创建公司或加入已有公司入口注册。',
      });
    }
    const { email, password, displayName, requestedDepartment, code } = req.body || {};
    if (!email || !password || displayName === undefined || displayName === null) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '邮箱、密码与姓名为必填项。' });
    }
    const parsedDisplayName = parseDisplayName(displayName);
    if (!parsedDisplayName.ok) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: parsedDisplayName.reason });
    }
    const weak = passwordProblem(password);
    if (weak) return res.status(400).json({ ok: false, error: 'WEAK_PASSWORD', message: weak });
    const normalizedEmail = normalizeEmail(email);
    if (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ ok: false, error: 'INVALID_EMAIL', message: '邮箱格式不正确。' });
    }

    if (options.requireEmailVerification !== false) {
      if (!code || typeof code !== 'string') {
        return res.status(400).json({ ok: false, error: 'MISSING_CODE', message: '请输入邮箱验证码。' });
      }
      const verifyResult = await verification.verifyCode(normalizedEmail, code, 'register');
      if (verifyResult.ok === false) {
        return res.status(400).json({ ok: false, error: verifyResult.error, message: verifyResult.message });
      }
    }

    const passwordHash = await auth.hashPassword(password);
    const id = `usr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const runRegister = async (tx: any) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${normalizedEmail}, 91))`;
      }
      const existing = await tx.userAccount.findFirst({
        where: { email: { equals: normalizedEmail, mode: 'insensitive' } },
      });
      if (existing) return null;
      return tx.userAccount.create({
        data: {
          id,
          displayName: parsedDisplayName.value,
          email: normalizedEmail,
          passwordHash,
          status: 'pending',
          metadata: {
            requestedDepartment: typeof requestedDepartment === 'string' ? requestedDepartment : null,
            emailVerified: options.requireEmailVerification !== false,
            registeredAt: new Date().toISOString(),
            registeredIp: req.ip || null,
          },
        },
      });
    };

    let user;
    try {
      user = typeof options.prisma.$transaction === 'function'
        ? await options.prisma.$transaction(runRegister)
        : await runRegister(options.prisma);
    } catch (err: any) {
      if (err?.code === 'P2002') {
        return res.status(409).json({ ok: false, error: 'DUPLICATE', message: '该邮箱已注册或正在审批中。' });
      }
      throw err;
    }
    if (!user) {
      return res.status(409).json({ ok: false, error: 'DUPLICATE', message: '该邮箱已注册或正在审批中。' });
    }

    await options.prisma.auditLog.create({
      data: {
        id: `alog_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        actorId: user.id,
        action: 'register',
        targetType: 'UserAccount',
        targetId: user.id,
        detail: { requestedDepartment: requestedDepartment || null },
        ip: req.ip,
      },
    }).catch((err: unknown) => {
      logger.warn('[auth] register auditLog create failed', {
        userId: user.id,
        action: 'register',
        error: err instanceof Error ? err.message : String(err),
      });
    });

    return res.json({
      ok: true,
      message: '注册成功，账号已提交审批，管理员通过后即可登录。',
      user: { id: user.id, email: user.email, displayName: user.displayName, status: user.status },
    });
  }));

  router.get('/me', asyncHandler(async (req: Request, res: Response) => {
    // 取凭证走全仓唯一那份规则：显式 Bearer 优先。此处曾写作 cookie 优先（与业务路由相反），
    // 于是同一会话里"屏面显示的身份"（这里）和"数据判决的身份"（middleware）可以判给两个人。
    const token = pickRequestToken(req);
    if (!token) {
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '请先登录。' });
    }
    let payload: ReturnType<typeof auth.verifyToken>;
    try {
      payload = auth.verifyToken(token);
    } catch {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if (!payload || typeof payload.userId !== 'string' || !payload.userId || (payload as any).kind === 'customer') {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if ((payload as any).actorKind === 'agent') {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: 'Agent 凭证不能访问个人会话信息。' });
    }
    try {
      const user = await options.prisma.userAccount.findUnique({
        where: { id: payload.userId },
        include: { roles: { include: { department: true, role: { include: { permissions: { include: { permission: true } } } } } }, primaryDepartment: true },
      });
      if (!user || user.status !== 'active' || user.deletedAt != null) {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。' });
      }
      if (isTokenRevoked(user.metadata, tokenIssuedAtSec(payload as any), payload.credentialVersion)) {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' });
      }
      if (typeof (options.prisma as any).authSessionRevocation?.findUnique === 'function') {
        try {
          if (await isCurrentSessionRevoked(options.prisma as any, payload, token)) {
            clearSessionCookie(res);
            return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '当前设备已退出，请重新登录。' });
          }
        } catch {
          return res.status(503).json({ ok: false, error: 'SESSION_STATUS_UNAVAILABLE', message: '暂时无法核验当前设备登录状态，请稍后重试。' });
        }
      }
      const tokenPayload = await buildLoadedAuthTokenPayload(options.prisma, user, payload.companyId === '' ? null : payload.companyId, payload.platformCompany);
      const { roles, permissions, departmentIds, roleIds: newRoleIds } = tokenPayload;
      const shownUser = tokenPayload.platformCompany ? await platformCompanyUser(options.prisma, user, tokenPayload.platformCompany, tokenPayload.platformCompany.companyId) : user;
      let company: { id: string; name: string; slug: string } | null = null;
      if (payload.companyId) {
        const row = await options.prisma.company.findUnique({
          where: { id: payload.companyId },
          select: { id: true, name: true, slug: true, status: true },
        });
        if (!row || (!tokenPayload.platformCompany && row.status !== 'active')) {
          clearSessionCookie(res);
          return res.status(401).json({ ok: false, error: 'COMPANY_UNAVAILABLE', message: '所属公司已停用，请重新登录。' });
        }
        company = { id: row.id, name: row.name, slug: row.slug };
      }
      return res.json({
        ok: true,
        user: { ...serializeAuthUser(shownUser, roles, permissions, departmentIds, { companyId: tokenPayload.companyId, newRoleIds, authorizationLoaded: tokenPayload.authorizationLoaded, permissionCeiling: payload.permissionCeiling }), ...(tokenPayload.platformCompany ? { platformCompany: tokenPayload.platformCompany } : {}) },
        logoutTicket:issueLogoutTicket(auth,payload,token),
        ...(company ? { company } : {}),
      });
    } catch (error) {
      if (error instanceof CompanyAccessError) {
        if (error.status === 401) clearSessionCookie(res);
        return res.status(error.status).json({ ok: false, error: error.code, message: error.message });
      }
      if (error instanceof Error && error.message === 'AUTHORIZATION_ACCOUNT_INACTIVE') {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。' });
      }
      logger.warn('[auth] /me transient failure', { userId: payload.userId, error: error instanceof Error ? error.message : String(error) });
      return res.status(503).json({ ok: false, error: 'SERVICE_UNAVAILABLE', message: '暂时无法核验登录状态，请稍后重试。' });
    }
  }));

  // 当前账号可进入的公司列表（登录后切换公司用）。
  router.get('/companies', asyncHandler(async (req: Request, res: Response) => {
    const token = pickRequestToken(req);
    if (!token) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '请先登录。' });
    let prior: ReturnType<typeof auth.verifyToken>;
    try { prior = auth.verifyToken(token); } catch { clearSessionCookie(res); return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' }); }
    if (!prior || typeof prior.userId !== 'string' || !prior.userId.trim() || (prior as any).kind === 'customer') {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if ((prior as any)?.actorKind === 'agent') {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '仅本人登录会话可查看公司列表。' });
    }
    let rows:Awaited<ReturnType<typeof loadCompanyMemberships>>;
    const hostEntry = publicEntryForHost(String(req.headers.host ?? ''));
    try{
      const user=await options.prisma.userAccount.findUnique({where:{id:prior.userId},select:{status:true,deletedAt:true,metadata:true,platformRole:true}});
      if(!user||user.status!=='active'||user.deletedAt!=null||isTokenRevoked(user.metadata,tokenIssuedAtSec(prior as any),prior.credentialVersion)){clearSessionCookie(res);return res.status(401).json({ok:false,error:'SESSION_REVOKED',message:'登录已失效，请重新登录。'});}
      if(typeof (options.prisma as any).authSessionRevocation?.findUnique==='function'){
        try{
          if(await isCurrentSessionRevoked(options.prisma as any,prior,token)){clearSessionCookie(res);return res.status(401).json({ok:false,error:'SESSION_REVOKED',message:'当前设备已退出，请重新登录。'});}
        }catch{return res.status(503).json({ok:false,error:'SESSION_STATUS_UNAVAILABLE',message:'暂时无法核验当前设备登录状态，请稍后重试。'});}
      }
      if(hostEntry==='company'&&user.platformRole)return res.status(403).json({ok:false,error:'PLATFORM_ENTRY_ONLY',message:'请从平台管理入口操作。'});
      if(hostEntry==='platform'&&!user.platformRole)return res.status(403).json({ok:false,error:'COMPANY_ENTRY_ONLY',message:'请从公司入口操作。'});
      rows=await loadCompanyMemberships(prior.userId);
    }catch{return res.status(503).json({ok:false,error:'AUTHORIZATION_UNAVAILABLE',message:'暂时无法核验登录状态，请稍后重试。'});}
    return res.json({
      ok: true,
      currentCompanyId: prior.companyId ?? null,
      companies: rows.filter((m) => m.company.status === 'active').map((m) => ({
        id: m.company.id, name: m.company.name, slug: m.company.slug, jobTitle: m.jobTitle,
      })),
    });
  }));

  // 切换当前公司：换发携带公司上下文的令牌，权限按该公司重新计算。
  router.post('/switch-company', asyncHandler(async (req: Request, res: Response) => {
    const token = pickRequestToken(req);
    if (!token) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '请先登录。' });
    let prior: ReturnType<typeof auth.verifyToken>;
    try { prior = auth.verifyToken(token); } catch { return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' }); }
    if (!prior || typeof prior.userId !== 'string' || !prior.userId.trim() || (prior as any).kind === 'customer') {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if ((prior as any)?.actorKind === 'agent') {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: 'Agent 会话不能切换公司。' });
    }
    const companyId = typeof req.body?.companyId === 'string' ? req.body.companyId.trim() : '';
    if (!companyId) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '请选择公司。' });
    const user = await loadUserWithRoles(options.prisma, prior.userId);
    if (!user || user.status !== 'active' || user.deletedAt != null) {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。' });
    }
    if (isTokenRevoked(user.metadata, tokenIssuedAtSec(prior as any), prior.credentialVersion)) {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' });
    }
    if (typeof (options.prisma as any).authSessionRevocation?.findUnique === 'function') {
      try {
        if (await isCurrentSessionRevoked(options.prisma as any, prior, token)) {
          clearSessionCookie(res);
          return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '当前设备已退出，请重新登录。' });
        }
      } catch {
        return res.status(503).json({ ok: false, error: 'SESSION_STATUS_UNAVAILABLE', message: '暂时无法核验当前设备登录状态，请稍后重试。' });
      }
    }
    const hostEntry = publicEntryForHost(String(req.headers.host ?? ''));
    if (hostEntry === 'platform') {
      return res.status(403).json({ ok: false, error: 'COMPANY_ENTRY_ONLY', message: '请从公司入口操作。' });
    }
    if ((user as any).platformRole) {
      if (hostEntry === 'company') return res.status(403).json({ ok: false, error: 'PLATFORM_ENTRY_ONLY', message: '请从平台管理入口操作。' });
      return res.status(403).json({ ok: false, error: 'PLATFORM_IDENTITY_ONLY', message: '平台人员不能切换进入客户公司业务。' });
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(companyId)) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '公司编号无效。' });
    }
    const prisma: any = options.prisma;
    const membership = typeof prisma?.companyMember?.findFirst === 'function'
      ? await prisma.companyMember.findFirst({
        where: { userId: prior.userId, companyId, status: 'active' },
        include: { company: true },
      })
      : null;
    if (!membership || membership.company.status !== 'active') {
      return res.status(403).json({ ok: false, error: 'COMPANY_ACCESS_DENIED', message: '当前账号不属于该公司。' });
    }
    const current = await buildLoadedAuthTokenPayload(options.prisma, user, companyId);
    if (prior.permissionCeiling !== undefined) current.permissionCeiling = [...prior.permissionCeiling];
    let next: string;
    try { next = writeSession(res, auth, current, sessionOf(prior,token)); }
    catch { clearSessionCookie(res); return res.status(401).json({ ok: false, error: 'SESSION_EXPIRED', message: '登录已超过 90 天，请重新登录。' }); }
    return res.json({
      ok: true,
      ...issuedSession(next),
      user: serializeAuthUser(user, current.roles, current.permissions, current.departmentIds, { companyId: current.companyId, newRoleIds: current.roleIds, authorizationLoaded: true, permissionCeiling: prior.permissionCeiling }),
      company: { id: membership.company.id, name: membership.company.name, slug: membership.company.slug },
    });
  }));

  router.post('/logout', asyncHandler(async (req: Request, res: Response) => {
    const token=pickRequestToken(req),bearer=pickRequestToken({headers:req.headers});let target:ReturnType<typeof currentLogoutTarget>=null;
    const ticket=!bearer?req.body?.logoutTicket:undefined;
    if(ticket!==undefined){try{if(typeof ticket!=='string')throw Error('invalid ticket');target=targetFromLogoutTicket(auth,ticket);}catch{return res.status(400).json({ok:false,error:'INVALID_LOGOUT_TICKET',message:'退出凭据不可用，请重新登录后退出所有设备。'});}}
    else try{if(token)target=currentLogoutTarget(auth.verifyLogoutToken(token),token);}catch{/* An invalid signature cannot identify a session to revoke. */}
    try{
      if(target)await revokeLogoutTarget(options.prisma,target);
      // An explicit bearer may select an old session while the passive cookie belongs to a newer login.
      const cookie=req.cookies?.[COOKIE_NAME];let clear=!cookie||(ticket===undefined&&cookie===token);
      if(!clear)try{clear=!!target&&target.id===currentSessionKey(auth.verifyLogoutToken(cookie),cookie);}catch{clear=true;}
      if(clear)clearSessionCookie(res);
      return res.json({ ok: true,revokedSession:!!target });
    }catch(error){
      logger.warn('[auth] current logout could not be persisted',{error:error instanceof Error?error.message:'unknown'});
      return res.status(503).json({ok:false,error:'SESSION_REVOCATION_UNAVAILABLE',message:'服务器退出未确认，请重试。'});
    }
  }));

  // 退出所有设备：写入 sessionsRevokedAt，此前签发的令牌（含本次请求所用）全部失效。
  router.post('/logout-all', asyncHandler(async (req: Request, res: Response) => {
    const token = pickRequestToken(req);
    if (!token) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '请先登录。' });
    let payload: ReturnType<typeof auth.verifyToken>;
    try {
      payload = auth.verifyToken(token);
    } catch {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if (!payload || typeof payload.userId !== 'string' || !payload.userId || (payload as any).kind === 'customer') {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if (!assertDirectHumanFullSession(payload as any, res)) return;
    const userId = payload.userId;
    try {
      const applyLogoutAll = async (tx: any) => {
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
        }
        const user = await tx.userAccount.findUnique({ where: { id: userId }, select: { status: true, deletedAt: true, metadata: true } });
        if (!user || user.status !== 'active' || user.deletedAt != null) {
          return { ok: false as const, status: 401, error: 'UNAUTHORIZED', copy: '账号已被停用或不可用，请联系管理员。' };
        }
        if (isTokenRevoked(user.metadata, tokenIssuedAtSec(payload as any), payload.credentialVersion)) {
          return { ok: false as const, status: 401, error: 'SESSION_REVOKED', copy: '登录已失效，请重新登录。', clearCookie: true };
        }
        try {
          const revStore = typeof tx?.authSessionRevocation?.findUnique === 'function' ? tx : options.prisma;
          if (await isCurrentSessionRevoked(revStore, payload, token)) {
            return { ok: false as const, status: 401, error: 'SESSION_REVOKED', copy: '当前设备已退出，请重新登录。', clearCookie: true };
          }
        } catch {
          return { ok: false as const, status: 503, error: 'SESSION_STATUS_UNAVAILABLE', copy: '暂时无法核验登录状态，请稍后重试。', clearCookie: false };
        }
        const metadata = (user.metadata && typeof user.metadata === 'object' && !Array.isArray(user.metadata)) ? user.metadata as Record<string, unknown> : {};
        const at = new Date().toISOString();
        await tx.userAccount.update({ where: { id: userId }, data: { metadata: revokeAllSessions(metadata, new Date(at)) as any } });
        return { ok: true as const, at };
      };
      const txResult = typeof options.prisma.$transaction === 'function'
        ? await options.prisma.$transaction(applyLogoutAll)
        : await applyLogoutAll(options.prisma);
      if (!txResult.ok) {
        if ((txResult as { clearCookie?: boolean }).clearCookie !== false) clearSessionCookie(res);
        return res.status(txResult.status).json({ ok: false, error: txResult.error, message: txResult.copy });
      }
      const { at } = txResult;
      invalidateAccountStatusCache(userId);
      clearSessionCookie(res);
      const logoutCompanyId = typeof payload.companyId === 'string' && payload.companyId.trim()
        ? payload.companyId.trim()
        : (payload.platformCompany?.companyId ?? null);
      await resolveAuditActorId(options.prisma, userId)
        .then(resolved => options.prisma.auditLog.create({
          data: {
            id: `alog_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            actorId: resolved.actorId,
            action: 'logout_all_sessions',
            targetType: 'UserAccount',
            targetId: userId,
            ...(logoutCompanyId ? { companyId: logoutCompanyId } : {}),
            ...(resolved.unknownClaim ? { detail: { unknownActorClaim: resolved.unknownClaim } as any } : {}),
            ip: req.ip,
          },
        }))
        .catch((auditErr: unknown) => {
          logger.warn('[auth] logout-all audit log failed', { userId, error: (auditErr as Error)?.message ?? String(auditErr) });
        });
      return res.json({ ok: true, revokedAt: at });
    } catch (err) {
      logger.error('[auth] logout-all failed', { error: (err as Error).message });
      return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: '未能退出所有设备，请重试。' });
    }
  }));

  router.patch('/me', asyncHandler(async (req: Request, res: Response) => {
    // 取凭证走全仓唯一那份规则：显式 Bearer 优先。此处曾写作 cookie 优先（与业务路由相反），
    // 于是同一会话里"屏面显示的身份"（这里）和"数据判决的身份"（middleware）可以判给两个人。
    const token = pickRequestToken(req);
    if (!token) {
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '请先登录。' });
    }

    let payload: ReturnType<typeof auth.verifyToken>;
    try {
      payload = auth.verifyToken(token);
    } catch {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if (!payload || typeof payload.userId !== 'string' || !payload.userId || (payload as any).kind === 'customer') {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if ((payload as any)?.actorKind === 'agent' || (req as any).authSource === 'api-key') {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: 'Agent 或接口密钥会话不能修改个人资料。' });
    }

    const data: any = {};
    const { avatarUrl, displayName } = req.body || {};
    if (displayName !== undefined) {
      const parsedName = parseDisplayName(displayName);
      if (!parsedName.ok) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: parsedName.reason });
      data.displayName = parsedName.value;
    }
    if (avatarUrl !== undefined) {
      if (avatarUrl !== null && typeof avatarUrl !== 'string') {
        return res.status(400).json({ ok: false, error: 'INVALID_AVATAR', message: '请选择有效的系统头像或图片。' });
      }
      if (typeof avatarUrl === 'string') {
        if ((!AVATAR_DATA_URL_RE.test(avatarUrl) && !isAvatarIdentity(avatarUrl)) || avatarUrl.length > 700_000) {
          return res.status(400).json({ ok: false, error: 'INVALID_AVATAR', message: '请选择系统头像或 512KB 以内的图片。' });
        }
      }
      data.avatarUrl = avatarUrl;
    }

    try {
      const requestedCompanyId = payload.companyId === '' ? null : payload.companyId;
      const runMeUpdate = async (tx: any) => {
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${payload.userId} FOR NO KEY UPDATE`;
        }
        const currentAccount = await tx.userAccount.findUnique({
          where: { id: payload.userId },
          include: { roles: { include: { department: true, role: { include: { permissions: { include: { permission: true } } } } } }, primaryDepartment: true },
        });
        if (!currentAccount || currentAccount.status !== 'active' || currentAccount.deletedAt != null) {
          return { kind: 'inactive' as const };
        }
        if (isTokenRevoked(currentAccount.metadata, tokenIssuedAtSec(payload as any), payload.credentialVersion)) {
          return { kind: 'revoked' as const };
        }
        const revStore = typeof tx.authSessionRevocation?.findUnique === 'function'
          ? tx
          : (typeof (options.prisma as any).authSessionRevocation?.findUnique === 'function' ? options.prisma : null);
        if (revStore && await isCurrentSessionRevoked(revStore, payload, token)) {
          return { kind: 'revoked' as const };
        }
        if ((currentAccount.metadata as any)?.forceChangePassword === true) {
          return { kind: 'force_change' as const, reason: (currentAccount.metadata as any)?.forceChangeReason };
        }
        if (payload.platformCompany) {
          await platformCompanyUser(tx, currentAccount, payload.platformCompany, requestedCompanyId ?? null);
        } else {
          await validateCompanySession(tx, currentAccount, requestedCompanyId);
        }
        const user = await tx.userAccount.update({
          where: { id: payload.userId },
          data,
          include: { roles: { include: { department: true, role: { include: { permissions: { include: { permission: true } } } } } }, primaryDepartment: true },
        });
        const tokenPayload = await buildLoadedAuthTokenPayload(tx, user, requestedCompanyId, payload.platformCompany);
        const shownUser = tokenPayload.platformCompany ? await platformCompanyUser(tx, user, tokenPayload.platformCompany, tokenPayload.platformCompany.companyId) : user;
        return { kind: 'ok' as const, user, tokenPayload, shownUser };
      };
      const outcome = typeof (options.prisma as any).$transaction === 'function'
        ? await options.prisma.$transaction(runMeUpdate)
        : await runMeUpdate(options.prisma);
      if (outcome.kind === 'inactive') {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。' });
      }
      if (outcome.kind === 'revoked') {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' });
      }
      if (outcome.kind === 'force_change') {
        return res.status(403).json({
          ok: false,
          error: 'PASSWORD_CHANGE_REQUIRED',
          message: passwordChangeRequiredMessage(outcome.reason),
        });
      }
      const { user, tokenPayload, shownUser } = outcome;
      const { roles, permissions, departmentIds, roleIds: newRoleIds } = tokenPayload;
      await options.prisma.auditLog.create({
        data: { id: `alog_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, actorId: user.id, action: 'update_profile', targetType: 'UserAccount', targetId: user.id, companyId: tokenPayload.companyId ?? null, ip: req.ip },
      }).catch((err: unknown) => {
        logger.warn('[auth] update_profile auditLog create failed', {
          userId: user.id,
          action: 'update_profile',
          error: err instanceof Error ? err.message : String(err),
        });
      });
      return res.json({
        ok: true,
        user: {
          ...serializeAuthUser(shownUser, roles, permissions, departmentIds, { companyId: tokenPayload.companyId, newRoleIds, authorizationLoaded: tokenPayload.authorizationLoaded, permissionCeiling: payload.permissionCeiling }),
          ...(tokenPayload.platformCompany ? { platformCompany: tokenPayload.platformCompany } : {}),
        },
      });
    } catch (error) {
      if (error instanceof CompanyAccessError) {
        if (error.status === 401) clearSessionCookie(res);
        return res.status(error.status).json({ ok: false, error: error.code, message: error.message });
      }
      if (error instanceof Error && error.message === 'AUTHORIZATION_ACCOUNT_INACTIVE') {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。' });
      }
      logger.warn('[auth] PATCH /me transient failure', { userId: payload.userId, error: error instanceof Error ? error.message : String(error) });
      return res.status(503).json({ ok: false, error: 'SERVICE_UNAVAILABLE', message: '暂时无法更新资料，请稍后重试。' });
    }
  }));

  router.post('/refresh', asyncHandler(async (req: Request, res: Response) => {
    const token = pickRequestToken(req);
    if (!token) {
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '请先登录后再续期会话。' });
    }
    let prior: ReturnType<typeof auth.verifyToken>;
    try {
      prior = auth.verifyToken(token);
    } catch {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if (!prior || typeof prior.userId !== 'string' || !prior.userId || (prior as any).kind === 'customer') {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if ((prior as any)?.actorKind === 'agent') {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: 'Agent 会话不能通过此接口续期为本人会话。' });
    }
    try {
      const user = await loadUserWithRoles(options.prisma, prior.userId);
      if (!user || user.status !== 'active' || user.deletedAt != null) {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。' });
      }
      // 续期不能复活已失效的凭据：改密、重置、退出所有设备后的旧令牌一律拒绝。
      if (isTokenRevoked(user.metadata, tokenIssuedAtSec(prior as any), prior.credentialVersion)) {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' });
      }
      if (typeof (options.prisma as any).authSessionRevocation?.findUnique === 'function') {
        try {
          if (await isCurrentSessionRevoked(options.prisma as any, prior, token)) {
            clearSessionCookie(res);
            return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '当前设备已退出，请重新登录。' });
          }
        } catch {
          return res.status(503).json({ ok: false, error: 'SESSION_STATUS_UNAVAILABLE', message: '暂时无法核验当前设备登录状态，请稍后重试。' });
        }
      }
      // Re-authentication boundary: never re-sign stale role/grant claims from
      // the old JWT, even if every current role permission has been revoked.
      const current = await buildLoadedAuthTokenPayload(options.prisma, user, prior.companyId === '' ? null : prior.companyId, prior.platformCompany);
      if (prior.permissionCeiling !== undefined) current.permissionCeiling = [...prior.permissionCeiling];
      const shownUser = current.platformCompany
        ? await platformCompanyUser(options.prisma, user, current.platformCompany, current.platformCompany.companyId)
        : user;
      const refreshed = writeSession(res, auth, current, sessionOf(prior, token));
      return res.json({
        ok: true,
        user: {
          ...serializeAuthUser(shownUser, current.roles, current.permissions, current.departmentIds, {
            companyId: current.companyId,
            newRoleIds: current.roleIds,
            authorizationLoaded: current.authorizationLoaded,
            permissionCeiling: prior.permissionCeiling,
          }),
          ...(current.platformCompany ? { platformCompany: current.platformCompany } : {}),
        },
        ...issuedSession(refreshed),
      });
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'SESSION_EXPIRED', message: '登录已超过 90 天，请重新登录。' });
      }
      if (error instanceof CompanyAccessError) {
        if (error.status === 401) clearSessionCookie(res);
        return res.status(error.status).json({ ok: false, error: error.code, message: error.message });
      }
      if (error instanceof Error && error.message === 'AUTHORIZATION_ACCOUNT_INACTIVE') {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。' });
      }
      logger.warn('[auth] /refresh transient failure', { userId: prior.userId, error: error instanceof Error ? error.message : String(error) });
      return res.status(503).json({ ok: false, error: 'SERVICE_UNAVAILABLE', message: '暂时无法续期登录状态，请稍后重试。' });
    }
  }));

  router.post('/change-password', asyncHandler(async (req: Request, res: Response) => {
    // 取凭证走全仓唯一那份规则：显式 Bearer 优先。此处曾写作 cookie 优先（与业务路由相反），
    // 于是同一会话里"屏面显示的身份"（这里）和"数据判决的身份"（middleware）可以判给两个人。
    const token = pickRequestToken(req);
    if (!token) {
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '请先登录。' });
    }
    let payload: ReturnType<typeof auth.verifyToken>;
    try { payload = auth.verifyToken(token); } catch { clearSessionCookie(res); return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' }); }
    if (!payload || typeof payload.userId !== 'string' || !payload.userId || (payload as any).kind === 'customer') {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if (!assertDirectHumanFullSession(payload as any, res)) return;
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || !currentPassword || typeof newPassword !== 'string' || !newPassword) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '请填写当前密码和新密码。' });
    }
    const weakNew = passwordProblem(newPassword);
    if (weakNew) return res.status(400).json({ ok: false, error: 'WEAK_PASSWORD', message: weakNew });
    if (newPassword === currentPassword) return res.status(400).json({ ok: false, error: 'SAME_PASSWORD', message: '新密码不能与当前密码相同。' });
    try {
      const user = await options.prisma.userAccount.findUnique({ where: { id: payload.userId } });
      if (!user || user.status !== 'active' || user.deletedAt != null) {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。' });
      }
      if (isTokenRevoked(user.metadata, tokenIssuedAtSec(payload as any), payload.credentialVersion)) {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' });
      }
      if (typeof (options.prisma as any).authSessionRevocation?.findUnique === 'function') {
        try {
          if (await isCurrentSessionRevoked(options.prisma as any, payload, token)) {
            clearSessionCookie(res);
            return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '当前设备已退出，请重新登录。' });
          }
        } catch {
          return res.status(503).json({ ok: false, error: 'SESSION_STATUS_UNAVAILABLE', message: '暂时无法核验当前设备登录状态，请稍后重试。' });
        }
      }
      if (!user.passwordHash) {
        return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '未找到该账号。' });
      }
      const pwdRateKey = `pwd-verify|${payload.userId}`;
      if (passwordVerifyRateLimiter) {
        const verdict = passwordVerifyRateLimiter.check(pwdRateKey);
        if (verdict.blocked) {
          res.set('Retry-After', String(Math.max(1, Math.ceil(verdict.retryAfterMs / 1000))));
          return res.status(429).json({
            ok: false,
            error: 'RATE_LIMITED',
            message: '当前密码验证失败次数过多，请稍后再试。',
            retryAfterMs: verdict.retryAfterMs,
          });
        }
      }
      const valid = await auth.verifyPassword(currentPassword, user.passwordHash);
      if (!valid) {
        passwordVerifyRateLimiter?.recordFailure(pwdRateKey);
        return res.status(401).json({ ok: false, error: 'INVALID_CREDENTIALS', message: '当前密码不正确。' });
      }
      passwordVerifyRateLimiter?.reset(pwdRateKey);
      const priorPasswordHash = user.passwordHash;
      const priorMeta = (user.metadata && typeof user.metadata === 'object' && !Array.isArray(user.metadata)) ? user.metadata as Record<string, unknown> : {};
      const priorCredentialVersion = priorMeta.credentialVersion;
      const newHash = await auth.hashPassword(newPassword);
      const at = new Date().toISOString();
      // bcrypt 耗时计算已在事务外完成；锁内仅重读合并 metadata、复核凭据未并发变更并原子写回。
      const applyPasswordChange = async (tx: any) => {
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${payload.userId} FOR NO KEY UPDATE`;
        }
        const latest = await tx.userAccount.findUnique({ where: { id: payload.userId } });
        if (!latest || latest.status !== 'active' || latest.deletedAt != null) {
          return { ok: false as const, status: 401, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。', clearCookie: true };
        }
        if (isTokenRevoked(latest.metadata, tokenIssuedAtSec(payload as any), payload.credentialVersion)) {
          return { ok: false as const, status: 401, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。', clearCookie: true };
        }
        try {
          const revStore = typeof tx?.authSessionRevocation?.findUnique === 'function' ? tx : options.prisma;
          if (await isCurrentSessionRevoked(revStore, payload, token)) {
            return { ok: false as const, status: 401, error: 'SESSION_REVOKED', message: '当前设备已退出，请重新登录。', clearCookie: true };
          }
        } catch {
          return { ok: false as const, status: 503, error: 'SESSION_STATUS_UNAVAILABLE', message: '暂时无法核验登录状态，请稍后重试。', clearCookie: false };
        }
        const latestMeta = (latest.metadata && typeof latest.metadata === 'object' && !Array.isArray(latest.metadata)) ? latest.metadata as Record<string, unknown> : {};
        if (latest.passwordHash !== priorPasswordHash || latestMeta.credentialVersion !== priorCredentialVersion) {
          return { ok: false as const, status: 409, error: 'CREDENTIAL_CONFLICT', message: '密码或登录状态已被其他操作更新，请重新确认后再试。', clearCookie: false };
        }
        // 管理员重置密码时在 metadata 标了 forceChangePassword；本人改密后清除该标记。
        // 改密同时让其他设备上的旧会话失效（sessionsRevokedAt），当前设备随即换发新令牌继续使用。
        const { forceChangeReason: _reason, ...metadata } = latestMeta;
        // 新凭据代次：其他设备上的旧令牌（含同一秒签发的）全部失效，也不能续期复活。
        await tx.userAccount.update({ where: { id: payload.userId }, data: { passwordHash: newHash, metadata: { ...metadata, ...(metadata.forceChangePassword ? { forceChangePassword: false } : {}), credentialVersion: randomUUID(), passwordChangedAt: at, sessionsRevokedAt: at } as any } });
        return { ok: true as const };
      };
      const txResult = typeof options.prisma.$transaction === 'function'
        ? await options.prisma.$transaction(applyPasswordChange)
        : await applyPasswordChange(options.prisma);
      if (!txResult.ok) {
        if (txResult.clearCookie) clearSessionCookie(res);
        const { status, error, message } = txResult;
        return res.status(status).json({ ok: false, error, message });
      }
      invalidateAccountStatusCache(payload.userId);
      if (typeof options.prisma.auditLog?.create === 'function') {
        await options.prisma.auditLog.create({
          data: {
            id: `alog_${randomUUID()}`,
            actorId: payload.userId,
            action: 'change_password',
            targetType: 'UserAccount',
            targetId: payload.userId,
            operationType: 'update',
            fieldPath: 'passwordHash',
            ip: req.ip || null,
            companyId: payload.companyId && payload.companyId !== '' ? payload.companyId : null,
            detail: { otherSessionsRevoked: true },
          },
        }).catch((err: unknown) => {
          logger.warn('[auth] change-password auditLog create failed', {
            userId: payload.userId,
            action: 'change_password',
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
      let refreshedToken: string | undefined;
      try {
        const loaded = await loadUserWithRoles(options.prisma, payload.userId);
        if (loaded) {
          const current = await buildLoadedAuthTokenPayload(options.prisma, loaded, payload.companyId === '' ? null : payload.companyId, payload.platformCompany);
          if (payload.permissionCeiling !== undefined) current.permissionCeiling = [...payload.permissionCeiling];
          refreshedToken = writeSession(res, auth, current, sessionOf(payload,token));
        }
      } catch (err) {
        logger.error('[auth] change-password token reissue failed', { userId: payload.userId, error: (err as Error).message });
      }
      if (!refreshedToken) clearSessionCookie(res);
      return res.json({ ok: true, otherSessionsRevoked: true, ...(refreshedToken ? issuedSession(refreshedToken) : { reloginRequired: true }) });
    } catch (err) {
      logger.error('[auth] change-password failed', { userId: payload.userId, error: (err as Error).message });
      return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: '密码未修改，请稍后重试。' });
    }
  }));

  router.post('/change-email', asyncHandler(async (req: Request, res: Response) => {
    const token = pickRequestToken(req);
    if (!token) {
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '请先登录。' });
    }
    let payload: ReturnType<typeof auth.verifyToken>;
    try { payload = auth.verifyToken(token); } catch { clearSessionCookie(res); return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' }); }
    if (!payload || typeof payload.userId !== 'string' || !payload.userId.trim() || (payload as any).kind === 'customer') {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录凭证已过期或无效，请重新登录。' });
    }
    if (!assertDirectHumanFullSession(payload as any, res)) return;
    const { currentPassword, newEmail, code } = req.body || {};
    if (typeof currentPassword !== 'string' || !currentPassword || typeof newEmail !== 'string' || !newEmail.trim() || typeof code !== 'string' || !code.trim()) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '请填写当前密码、新邮箱和验证码。' });
    }
    const normalizedEmail = normalizeEmail(newEmail);
    if (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ ok: false, error: 'INVALID_EMAIL', message: '新邮箱格式不正确。' });
    }
    try {
      const user = await options.prisma.userAccount.findUnique({ where: { id: payload.userId } });
      if (!user || user.status !== 'active' || user.deletedAt != null) {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。' });
      }
      if (isTokenRevoked(user.metadata, tokenIssuedAtSec(payload as any), payload.credentialVersion)) {
        clearSessionCookie(res);
        return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' });
      }
      if (typeof (options.prisma as any).authSessionRevocation?.findUnique === 'function') {
        try {
          if (await isCurrentSessionRevoked(options.prisma as any, payload, token)) {
            clearSessionCookie(res);
            return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '当前设备已退出，请重新登录。' });
          }
        } catch {
          return res.status(503).json({ ok: false, error: 'SESSION_STATUS_UNAVAILABLE', message: '暂时无法核验当前设备登录状态，请稍后重试。' });
        }
      }
      if ((user.metadata as any)?.forceChangePassword === true) {
        return res.status(403).json({ ok: false, error: 'PASSWORD_CHANGE_REQUIRED', message: '请先修改登录密码后再修改绑定邮箱。' });
      }
      if (!user.passwordHash) {
        return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '未找到该账号。' });
      }
      if ((user.email || '').toLowerCase() === normalizedEmail) {
        return res.status(400).json({ ok: false, error: 'SAME_EMAIL', message: '新邮箱不能与当前邮箱相同。' });
      }
      const pwdRateKey = `pwd-verify|${payload.userId}`;
      if (passwordVerifyRateLimiter) {
        const verdict = passwordVerifyRateLimiter.check(pwdRateKey);
        if (verdict.blocked) {
          res.set('Retry-After', String(Math.max(1, Math.ceil(verdict.retryAfterMs / 1000))));
          return res.status(429).json({
            ok: false,
            error: 'RATE_LIMITED',
            message: '当前密码验证失败次数过多，请稍后再试。',
            retryAfterMs: verdict.retryAfterMs,
          });
        }
      }
      const priorPasswordHash = user.passwordHash;
      const priorCredentialVersion = (user.metadata && typeof user.metadata === 'object' && !Array.isArray(user.metadata))
        ? (user.metadata as Record<string, unknown>).credentialVersion
        : undefined;
      const valid = await auth.verifyPassword(currentPassword, priorPasswordHash);
      if (!valid) {
        passwordVerifyRateLimiter?.recordFailure(pwdRateKey);
        return res.status(401).json({ ok: false, error: 'INVALID_CREDENTIALS', message: '当前密码不正确。' });
      }
      passwordVerifyRateLimiter?.reset(pwdRateKey);
      const duplicate = await options.prisma.userAccount.findFirst({
        where: { email: { equals: normalizedEmail, mode: 'insensitive' }, deletedAt: null, id: { not: payload.userId } },
      });
      if (duplicate) {
        return res.status(409).json({ ok: false, error: 'DUPLICATE', message: '该邮箱已被其他账号使用，请换一个邮箱。' });
      }
      const verifyResult = await verification.verifyCode(normalizedEmail, code.trim(), 'change_email');
      if (verifyResult.ok === false) {
        return res.status(400).json({ ok: false, error: verifyResult.error, message: verifyResult.message });
      }
      // bcrypt 与验证码校验完成后按统一锁序（advisory_lock(email, 91) -> UserAccount）复核账号状态、凭据未并发变更及邮箱唯一性，消除大小写竞态 TOCTOU。
      const applyEmailChange = async (tx: any) => {
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${normalizedEmail}, 91))`;
          await tx.$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${payload.userId} FOR NO KEY UPDATE`;
        }
        const latest = await tx.userAccount.findUnique({ where: { id: payload.userId } });
        if (!latest || latest.status !== 'active' || latest.deletedAt != null) {
          return { ok: false as const, status: 401, error: 'UNAUTHORIZED', message: '账号已被停用或不可用，请联系管理员。', clearCookie: true };
        }
        if (isTokenRevoked(latest.metadata, tokenIssuedAtSec(payload as any), payload.credentialVersion)) {
          return { ok: false as const, status: 401, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。', clearCookie: true };
        }
        try {
          const revStore = typeof tx?.authSessionRevocation?.findUnique === 'function' ? tx : options.prisma;
          if (await isCurrentSessionRevoked(revStore, payload, token)) {
            return { ok: false as const, status: 401, error: 'SESSION_REVOKED', message: '当前设备已退出，请重新登录。', clearCookie: true };
          }
        } catch {
          return { ok: false as const, status: 503, error: 'SESSION_STATUS_UNAVAILABLE', message: '暂时无法核验登录状态，请稍后重试。', clearCookie: false };
        }
        const latestMeta = (latest.metadata && typeof latest.metadata === 'object' && !Array.isArray(latest.metadata)) ? latest.metadata as Record<string, unknown> : {};
        if (latestMeta.forceChangePassword === true) {
          return { ok: false as const, status: 403, error: 'PASSWORD_CHANGE_REQUIRED', message: '请先修改登录密码后再修改绑定邮箱。', clearCookie: false };
        }
        if (latest.passwordHash !== priorPasswordHash || latestMeta.credentialVersion !== priorCredentialVersion) {
          return { ok: false as const, status: 409, error: 'CREDENTIAL_CONFLICT', message: '密码或登录状态已被其他操作更新，请重新确认后再试。', clearCookie: false };
        }
        const dupInTx = await tx.userAccount.findFirst({
          where: { email: { equals: normalizedEmail, mode: 'insensitive' }, deletedAt: null, id: { not: payload.userId } },
        });
        if (dupInTx) {
          return { ok: false as const, status: 409, error: 'DUPLICATE', message: '该邮箱已被其他账号使用，请换一个邮箱。', clearCookie: false };
        }
        const at = new Date().toISOString();
        await tx.userAccount.update({
          where: { id: payload.userId },
          data: {
            email: normalizedEmail,
            metadata: { ...latestMeta, credentialVersion: randomUUID(), emailChangedAt: at, sessionsRevokedAt: at } as any,
          },
        });
        return { ok: true as const };
      };
      const emailTxResult = typeof options.prisma.$transaction === 'function'
        ? await options.prisma.$transaction(applyEmailChange)
        : await applyEmailChange(options.prisma);
      if (!emailTxResult.ok) {
        if (emailTxResult.clearCookie) clearSessionCookie(res);
        const { status, error, message } = emailTxResult;
        return res.status(status).json({ ok: false, error, message });
      }
      if (typeof options.prisma.auditLog?.create === 'function') {
        await options.prisma.auditLog.create({
          data: {
            id: `alog_${randomUUID()}`,
            actorId: payload.userId,
            action: 'change_email',
            targetType: 'UserAccount',
            targetId: payload.userId,
            operationType: 'update',
            fieldPath: 'email',
            ip: req.ip || null,
            companyId: payload.companyId && payload.companyId !== '' ? payload.companyId : null,
            detail: { otherSessionsRevoked: true },
          },
        }).catch((err: unknown) => {
          logger.warn('[auth] change-email auditLog create failed', {
            userId: payload.userId,
            action: 'change_email',
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
      if (typeof (options.prisma as any).userVerificationCode?.deleteMany === 'function') {
        const oldEmail = user.email?.trim().toLowerCase();
        await (options.prisma as any).userVerificationCode.deleteMany({
          where: {
            OR: [
              { id: { in: [`access:invite:${payload.userId}`, `access:recovery:${payload.userId}`] } },
              ...(oldEmail ? [{ email: oldEmail, purpose: { in: ['account-access-invite', 'account-access-recovery'] } }] : []),
            ],
          },
        }).catch((err: unknown) => {
          logger.warn('[auth] change-email access code cleanup failed', {
            userId: payload.userId,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
      invalidateAccountStatusCache(payload.userId);
      let refreshedToken: string | undefined;
      try {
        const loaded = await loadUserWithRoles(options.prisma, payload.userId);
        if (loaded) {
          const current = await buildLoadedAuthTokenPayload(options.prisma, loaded, payload.companyId === '' ? null : payload.companyId, payload.platformCompany);
          if (payload.permissionCeiling !== undefined) current.permissionCeiling = [...payload.permissionCeiling];
          refreshedToken = writeSession(res, auth, current, sessionOf(payload, token));
        }
      } catch (err) {
        logger.error('[auth] change-email token reissue failed', { userId: payload.userId, error: (err as Error).message });
      }
      if (!refreshedToken) clearSessionCookie(res);
      return res.json({ ok: true, email: normalizedEmail, otherSessionsRevoked: true, ...(refreshedToken ? issuedSession(refreshedToken) : { reloginRequired: true }) });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        return res.status(409).json({ ok: false, error: 'DUPLICATE', message: '该邮箱已被其他账号使用，请换一个邮箱。' });
      }
      logger.error('[auth] change-email failed', { userId: payload.userId, error: (err as Error).message });
      return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: '邮箱未换绑，请稍后重试。' });
    }
  }));

  return router;
}
