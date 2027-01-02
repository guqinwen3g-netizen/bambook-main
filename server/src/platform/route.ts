import { createAccountAccessService, invitationSummary, type AccountAccessOptions } from '../auth/accountAccess';
import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { randomUUID, randomBytes } from 'node:crypto';
import { createAuthService } from '../auth/service';
import { pickRequestToken } from '../auth/middleware';
import { invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { invalidateTeamMembershipCache } from '../teams/teamShareService';
import { isTokenRevoked, revokeAllSessions } from '../auth/sessionRevocation';
import { createCompany, companyRoleId } from './companyProvisioning';
import { companyAdministratorIds } from '../auth/companyAdministration';
import { passwordProblem } from '../auth/passwordPolicy';
import { platformSettingsRouter, readCompanyDefaults, verifyPlatformAdminInTx, MAX_SEAT_LIMIT, type PlatformAdminActor, type PlatformAdminTxStatus } from './settings';
import { SYSTEM_ROLE_IDS, SYSTEM_ROLE_META, type SystemRoleId } from '../_shared/rolePermissionMatrix';
import { logger } from '../lib/logger';
import { CompanyAccessError } from '../auth/companyAccess';
import { buildLoadedAuthTokenPayload, loadUserWithRoles, serializeAuthUser, platformCompanyUser } from '../auth/tokenHelpers';
import { createPlatformCompanySettings } from './companySettings';
import { clearSessionCookie, SessionExpiredError, sessionLifetime, sessionOf, type SessionClaims, writeSession } from '../auth/sessionLifetime';
import { isCurrentSessionRevoked, issueLogoutTicket, revokeCurrentSession } from '../auth/currentSessionRevocation';
import { asyncHandler } from '../lib/asyncHandler';
import { formatSafeErrorWithUrls } from '../mist/redactLogError';
import { resolveAuditActorId } from '../audit/routeAudit';
import { mistBusinessDate } from '../shared/mistBusinessClock';
import { DEFAULT_LIST_TAKE, MAX_LIST_TAKE, parseListPagination, slicePaginatedRows } from '../shared/pagination';

type PlatformRouterOptions = AccountAccessOptions & {
  prisma: PrismaClient;
};

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLATFORM_LIST_DEFAULT_TAKE = DEFAULT_LIST_TAKE;
const PLATFORM_LIST_MAX_TAKE = MAX_LIST_TAKE;
/** 已退役系统岗位：新开通公司时不得再赋予负责人。 */
const RETIRED_PROVISIONING_ROLE_CODES = new Set<string>([
  SYSTEM_ROLE_IDS.ADMIN,
  SYSTEM_ROLE_IDS.SALES_MANAGER,
]);
/** 开通公司时可直接归属公司顶层（departmentId 为 null）的合法顶层岗位（业务员需归属具体业务部门，禁止在建部门前直挂顶层）。 */
const ALLOWED_COMPANY_OWNER_ROLE_CODES = new Set<string>([
  SYSTEM_ROLE_IDS.SUPER_ADMIN,
  SYSTEM_ROLE_IDS.FINANCE,
  SYSTEM_ROLE_IDS.QC,
  SYSTEM_ROLE_IDS.LOGISTICS,
]);

function isUuidParseError(error: unknown): boolean {
  const code = (error as any)?.code;
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return code === 'P2023' || /22P02|invalid input syntax for type uuid|Error creating UUID/i.test(msg);
}

/**
 * 平台后台：跨公司的运营入口，只有 platformRole = 'platform_admin' 的账号可访问。
 * 公司管理员（持有 users:admin 的公司账号）不在这里，走 /api/admin 且只看本公司。
 */
export function createPlatformRouter(options: PlatformRouterOptions) {
  const router = Router();
  const auth = createAuthService();
  const access = createAccountAccessService(options.prisma, options);
  const companySettings = createPlatformCompanySettings(options.prisma);
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });

  async function requirePlatformAdmin(req: Request, res: Response, opts?: { deferSessionRevocationToTx?: boolean }): Promise<PlatformAdminActor | null> {
    const token = pickRequestToken(req);
    if (!token) {
      res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '请先登录。' });
      return null;
    }
    let payload: ReturnType<typeof auth.verifyToken>;
    try {
      payload = auth.verifyToken(token);
    } catch {
      res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '登录已失效，请重新登录。' });
      return null;
    }
    if (!payload || typeof payload.userId !== 'string' || !payload.userId || (payload as any).kind === 'customer') { res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '请使用有效的平台账号。' }); return null; }
    if ((payload as { actorKind?: unknown }).actorKind === 'agent') {
      res.status(403).json({ ok: false, error: 'FORBIDDEN', message: 'Agent 凭据不能访问平台管理接口。' });
      return null;
    }
    if (Array.isArray(payload.permissionCeiling) && !payload.permissionCeiling.includes('*')) {
      res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '受限会话凭据不能访问平台管理接口。' });
      return null;
    }
    const user = await options.prisma.userAccount.findUnique({
      where: { id: payload.userId },
      select: { id: true, platformRole: true, status: true, deletedAt: true, metadata: true, companyMembers: { select: { id: true }, orderBy: { id: 'asc' }, take: 1 }, roles: { select: { id: true }, orderBy: { id: 'asc' }, take: 1 } },
    });
    if (!user || user.status !== 'active' || user.deletedAt != null) {
      res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号不可用。' });
      return null;
    }
    const issuedAt = typeof payload.credentialIssuedAt === 'number' && Number.isFinite(payload.credentialIssuedAt)
      ? payload.credentialIssuedAt
      : typeof (payload as any).iat === 'number' && Number.isFinite((payload as any).iat)
        ? (payload as any).iat
        : undefined;
    if (isTokenRevoked(user.metadata, issuedAt, payload.credentialVersion)) {
      clearSessionCookie(res);
      res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' });
      return null;
    }
    if (!opts?.deferSessionRevocationToTx && typeof (options.prisma as any).authSessionRevocation?.findUnique === 'function' && await isCurrentSessionRevoked(options.prisma as any, payload, token)) {
      clearSessionCookie(res);
      res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' });
      return null;
    }
    if (user.companyMembers?.length || user.roles?.length) { res.status(403).json({ ok: false, error: 'PLATFORM_IDENTITY_ONLY', message: '客户公司账号不能作为平台人员账号使用。' }); return null; }
    if (user.platformRole !== 'platform_admin') {
      res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '需要平台管理员身份。' });
      return null;
    }
    return { userId: user.id, payload, rawToken: token };
  }

  // 平台动作针对哪家公司就归属哪家公司（targetId 为公司 id），公司后台可见平台对本公司的操作。
  async function writeCompanyAudit(
    db: Pick<PrismaClient, 'auditLog'>,
    actorId: string,
    action: string,
    targetId: string,
    detail?: unknown,
  ) {
    const { actorId: auditActorId, unknownClaim } = await resolveAuditActorId(db as any, actorId);
    const mergedDetail = unknownClaim
      ? (detail && typeof detail === 'object' && !Array.isArray(detail)
          ? { ...(detail as Record<string, unknown>), unknownActorClaim: unknownClaim }
          : { ...(detail !== undefined ? { value: detail } : {}), unknownActorClaim: unknownClaim })
      : detail;
    return db.auditLog.create({
      data: {
        id: randomUUID(),
        actorId: auditActorId,
        action,
        targetType: 'Company',
        targetId,
        companyId: UUID_PATTERN.test(targetId) ? targetId : null,
        ...(mergedDetail === undefined ? {} : { detail: mergedDetail as any }),
      },
    });
  }

  router.use(platformSettingsRouter(options.prisma, requirePlatformAdmin, options));

  router.post('/companies/:id/invitations/:userId', asyncHandler(async (req, res) => {
    const admin=await requirePlatformAdmin(req,res);if(!admin)return;
    if(!UUID_PATTERN.test(req.params.id))return res.status(404).json({ok:false,error:'NOT_FOUND',message:'公司不存在。'});
    const checkInviteMember = async (tx: any) => {
      const adminStatus = await lockAndVerifyPlatformAdminInTx(tx, admin);
      if (adminStatus === 'revoked') return { status: 'session_revoked' as const };
      if (adminStatus !== 'ok') return { status: 'admin_forbidden' as const };
      const member = await tx.companyMember.findFirst({ where: { companyId: req.params.id, userId: req.params.userId, status: 'active', company: { status: 'active' } }, include: { company: true } });
      return member ? { status: 'ok' as const, member } : { status: 'not_found' as const };
    };
    const check = typeof (options.prisma as any).$transaction === 'function'
      ? await options.prisma.$transaction(checkInviteMember)
      : await checkInviteMember(options.prisma);
    if (check.status === 'session_revoked') { clearSessionCookie(res); return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' }); }
    if (check.status === 'admin_forbidden') return res.status(403).json({ ok: false, error: 'PLATFORM_ADMIN_INACTIVE', message: '当前平台账号已停用或失效，请重新登录。' });
    if (check.status !== 'ok') return res.status(404).json({ok:false,error:'NOT_FOUND',message:'有效公司成员不存在。'});
    return res.json({ok:true,invitation:await access.deliver(check.member.userId,'invite',admin.userId,check.member.company.name)});
  }));

  // 平台身份选择公司范围，不成为该公司成员，也不依赖公司的角色配置。
  // 进出公司后台沿用本次登录会话（保持登录与否、90 天上限不变）。
  const resolveManagementSession = (req: Request, res: Response): SessionClaims | null => {
    const raw = pickRequestToken(req)!;
    const claims = sessionOf(auth.verifyToken(raw), raw);
    if (sessionLifetime(claims) <= 0) {
      clearSessionCookie(res);
      res.status(401).json({ ok: false, error: 'SESSION_EXPIRED', message: '登录已超过 90 天，请重新登录。' });
      return null;
    }
    return claims;
  };
  const lockAndVerifyPlatformAdminInTx = async (tx: Parameters<typeof verifyPlatformAdminInTx>[0], actor: string | PlatformAdminActor, rawToken?: string): Promise<PlatformAdminTxStatus> => {
    if (typeof (tx as any).$executeRaw === 'function') {
      await (tx as any).$executeRaw`SELECT pg_advisory_xact_lock(190019, 2)`;
    }
    return verifyPlatformAdminInTx(tx, actor, rawToken);
  };
  const managementSession = (res: Response, payload: Parameters<typeof auth.signToken>[0], claims: SessionClaims): string | null => {
    try {
      return writeSession(res, auth, payload, claims);
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        clearSessionCookie(res);
        res.status(401).json({ ok: false, error: 'SESSION_EXPIRED', message: '登录已超过 90 天，请重新登录。' });
        return null;
      }
      throw error;
    }
  };
  router.post('/companies/:id/management-session', asyncHandler(async (req: Request, res: Response) => {
    const admin = await requirePlatformAdmin(req, res, { deferSessionRevocationToTx: true });
    if (!admin) return;
    const priorToken = pickRequestToken(req)!;
    const prior = auth.verifyToken(priorToken);
    let company;
    try {
      company = await options.prisma.company.findFirst({ where: { id: req.params.id }, select: { id: true, name: true, slug: true } });
    } catch (error) {
      if (isUuidParseError(error)) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '公司不存在。' });
      throw error;
    }
    if (!company) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '公司不存在。' });
    const user = await loadUserWithRoles(options.prisma, admin.userId);
    if (!user) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号不可用。' });
    const now = new Date();
    const platformCompany = { companyId: company.id, companyName: company.name, startedAt: now.toISOString() };
    let current;
    try { current = await buildLoadedAuthTokenPayload(options.prisma, user, company.id, platformCompany); }
    catch (error) { if (error instanceof CompanyAccessError) return res.status(error.status).json({ ok: false, error: error.code, message: error.message }); throw error; }
    const claims = resolveManagementSession(req, res);
    if (!claims) return;
    const acting = await platformCompanyUser(options.prisma, user, platformCompany, company.id);
    let nextClaims = claims;
    const txCommitSession = async (tx: any): Promise<'ok' | 'admin_forbidden' | 'session_revoked'> => {
      const adminStatus = await lockAndVerifyPlatformAdminInTx(tx, { userId: admin.userId, payload: prior, rawToken: priorToken }, priorToken);
      if (adminStatus === 'revoked') return 'session_revoked';
      if (adminStatus !== 'ok') return 'admin_forbidden';
      if (prior.platformCompany && prior.platformCompany.companyId !== company.id) {
        await writeCompanyAudit(tx, admin.userId, 'platform_company_exit', prior.platformCompany.companyId, { startedAt: prior.platformCompany.startedAt, switchedToCompanyId: company.id });
      }
      await writeCompanyAudit(tx, admin.userId, 'platform_company_enter', company.id, {});
      if (prior.platformCompany && typeof tx.authSessionRevocation?.createMany === 'function') {
        await revokeCurrentSession(tx, prior, priorToken);
        nextClaims = { ...claims, sessionId: randomUUID() };
      }
      return 'ok';
    };
    let commitOutcome: 'ok' | 'admin_forbidden' | 'session_revoked';
    try {
      commitOutcome = typeof (options.prisma as any).$transaction === 'function'
        ? await options.prisma.$transaction(txCommitSession)
        : await txCommitSession(options.prisma);
    } catch (error) {
      logger.error('[platform] session audit write failed', {
        action: 'platform_company_enter',
        targetId: company.id,
        error: formatSafeErrorWithUrls(error),
      });
      return res.status(503).json({ ok: false, error: 'AUDIT_UNAVAILABLE', message: '暂时无法记录管理操作，请稍后重试。' });
    }
    if (commitOutcome === 'admin_forbidden') {
      return res.status(403).json({ ok: false, error: 'PLATFORM_ADMIN_INACTIVE', message: '当前平台账号已停用或失效，请重新登录。' });
    }
    if (commitOutcome === 'session_revoked') {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '当前设备已退出，请重新登录。' });
    }
    const token = managementSession(res, current, nextClaims);
    if (!token) return;
    return res.json({ ok: true, token,logoutTicket:issueLogoutTicket(auth,auth.verifyToken(token),token), company, platformCompany, user: { ...serializeAuthUser(acting, current.roles, current.permissions, current.departmentIds, { companyId: company.id, newRoleIds: current.roleIds, authorizationLoaded: true }), platformCompany } });
  }));

  router.post('/management-session/exit', asyncHandler(async (req: Request, res: Response) => {
    const admin = await requirePlatformAdmin(req, res, { deferSessionRevocationToTx: true });
    if (!admin) return;
    const priorToken = pickRequestToken(req)!;
    const prior = auth.verifyToken(priorToken);
    const user = await loadUserWithRoles(options.prisma, admin.userId);
    if (!user) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '账号不可用。' });
    const current = await buildLoadedAuthTokenPayload(options.prisma, user, null);
    const claims = resolveManagementSession(req, res);
    if (!claims) return;
    let nextClaims = claims;
    const txExitSession = async (tx: any): Promise<'ok' | 'admin_forbidden' | 'session_revoked'> => {
      const adminStatus = await lockAndVerifyPlatformAdminInTx(tx, { userId: admin.userId, payload: prior, rawToken: priorToken }, priorToken);
      if (adminStatus === 'revoked') return 'session_revoked';
      if (adminStatus !== 'ok') return 'admin_forbidden';
      if (prior.platformCompany) {
        await writeCompanyAudit(tx, admin.userId, 'platform_company_exit', prior.platformCompany.companyId, { startedAt: prior.platformCompany.startedAt });
        if (typeof tx.authSessionRevocation?.createMany === 'function') {
          await revokeCurrentSession(tx, prior, priorToken);
          nextClaims = { ...claims, sessionId: randomUUID() };
        }
      }
      return 'ok';
    };
    let commitOutcome: 'ok' | 'admin_forbidden' | 'session_revoked';
    try {
      commitOutcome = typeof (options.prisma as any).$transaction === 'function'
        ? await options.prisma.$transaction(txExitSession)
        : await txExitSession(options.prisma);
    } catch (error) {
      logger.error('[platform] session audit write failed', {
        action: 'platform_company_exit',
        targetId: prior.platformCompany?.companyId ?? admin.userId,
        error: formatSafeErrorWithUrls(error),
      });
      return res.status(503).json({ ok: false, error: 'AUDIT_UNAVAILABLE', message: '暂时无法记录管理操作，请稍后重试。' });
    }
    if (commitOutcome === 'admin_forbidden') {
      return res.status(403).json({ ok: false, error: 'PLATFORM_ADMIN_INACTIVE', message: '当前平台账号已停用或失效，请重新登录。' });
    }
    if (commitOutcome === 'session_revoked') {
      clearSessionCookie(res);
      return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '当前设备已退出，请重新登录。' });
    }
    const token = managementSession(res, current, nextClaims);
    if (!token) return;
    return res.json({ ok: true, token,logoutTicket:issueLogoutTicket(auth,auth.verifyToken(token),token), user: serializeAuthUser(user, current.roles, current.permissions, current.departmentIds, { companyId: null, newRoleIds: current.roleIds, authorizationLoaded: true }) });
  }));

  for (const method of ['get', 'patch'] as const) router[method]('/companies/:id/settings', asyncHandler(async (req: Request, res: Response) => {
    const admin = await requirePlatformAdmin(req, res);
    if (!admin) return;
    if (!UUID_PATTERN.test(req.params.id)) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '公司不存在。' });
    try {
      const rawToken = admin.rawToken ?? pickRequestToken(req)!;
      const prior = admin.payload ?? auth.verifyToken(rawToken);
      const result = method === 'get' ? { snapshot: await companySettings.read(prior, req.params.id) } : await companySettings.update(prior, req.params.id, req.body, rawToken);
      res.json({ ok: true, ...result });
    } catch (error) {
      if (error instanceof CompanyAccessError) {
        if (error.status === 401) clearSessionCookie(res);
        return res.status(error.status).json({ ok: false, error: error.code, message: error.message });
      }
      throw error;
    }
  }));

  router.get('/companies', asyncHandler(async (req: Request, res: Response) => {
    const admin = await requirePlatformAdmin(req, res);
    if (!admin) return;
    const pagination = parseListPagination(req.query as Record<string, unknown>, PLATFORM_LIST_DEFAULT_TAKE, PLATFORM_LIST_MAX_TAKE);
    if (!pagination.ok) {
      const { message } = pagination;
      return res.status(400).json({ ok: false, error: 'INVALID_PAGINATION', message });
    }
    try {
      const rows = await options.prisma.company.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: pagination.take + 1,
        ...(pagination.skip !== undefined ? { skip: pagination.skip } : {}),
        include: { _count: { select: { members: { where: { status: 'active', user: { status: 'active', deletedAt: null } } }, workspaces: true } } },
      });
      const paged = slicePaginatedRows(rows, pagination.take, pagination.skip);
      return res.json({
        ok: true,
        hasMore: paged.hasMore,
        pagination: paged.pagination,
        companies: paged.items.map((row) => ({
          id: row.id,
          slug: row.slug,
          name: row.name,
          legalName: row.legalName,
          status: row.status,
          plan: row.plan,
          seatLimit: row.seatLimit,
          members: row._count.members,
          workspaces: row._count.workspaces,
          createdAt: row.createdAt,
        })),
      });
    } catch (error) {
      logger.error('[platform] list companies failed', { error: formatSafeErrorWithUrls(error) });
      return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: '读取公司列表失败。' });
    }
  }));

  router.post('/companies', asyncHandler(async (req: Request, res: Response) => {
    const admin = await requirePlatformAdmin(req, res);
    if (!admin) return;
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
    const legalName = typeof body.legalName === 'string' ? body.legalName.trim() : null;
    const englishName = typeof body.englishName === 'string' ? body.englishName.trim() : null;
    const ownerEmail = typeof body.ownerEmail === 'string' ? body.ownerEmail.trim().toLowerCase() : '';
    const ownerName = typeof body.ownerName === 'string' ? body.ownerName.trim() : '';
    const ownerRoleCode = typeof body.ownerRoleCode === 'string' ? body.ownerRoleCode.trim() : '';
    const rawPlan = typeof body.plan === 'string' ? body.plan.trim() : '';
    const deliveryMode = body.deliveryMode ?? 'invite';
    if (!['invite','password'].includes(deliveryMode)) return res.status(400).json({ok:false,error:'VALIDATION_FAILED',message:'请选择账号开通方式。'});
    if (ownerRoleCode) {
      if (RETIRED_PROVISIONING_ROLE_CODES.has(ownerRoleCode)) {
        return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '该岗位已停用，请选择总经理、财务、QC、后勤或留空稍后设置。' });
      }
      if (ownerRoleCode === SYSTEM_ROLE_IDS.SALES) {
        return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '业务员需归属具体业务部门，请先留空并在公司后台建部门后设置。' });
      }
      if (!ALLOWED_COMPANY_OWNER_ROLE_CODES.has(ownerRoleCode)) {
        return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '请选择有效的业务岗位。' });
      }
    }
    if (deliveryMode === 'password') { const weak = passwordProblem(body.initialPassword); if (weak) return res.status(400).json({ok:false,error:'WEAK_PASSWORD',message:weak}); }

    if (!name || name.length > 120) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: !name ? '请填写公司名称。' : '公司名称不能超过120字。' });
    if (legalName && legalName.length > 120) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '公司全称不能超过120字。' });
    if (englishName && englishName.length > 120) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '英文名称不能超过120字。' });
    if (ownerName.length > 120) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '负责人姓名不能超过120字。' });
    if (body.plan !== undefined && body.plan !== null && typeof body.plan !== 'string') {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '请填写1至80字的服务方案。' });
    }
    if (rawPlan.length > 80) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '服务方案不能超过80字。' });
    if (!SLUG_PATTERN.test(slug)) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '公司标识只能用小写字母、数字和连字符，3–50 位。' });
    }
    if (!EMAIL_PATTERN.test(ownerEmail) || ownerEmail.length > 254) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '请填写有效的管理员登录邮箱。' });
    }

    if (body.seatLimit != null && (!Number.isSafeInteger(body.seatLimit) || body.seatLimit < 1 || body.seatLimit > MAX_SEAT_LIMIT)) return res.status(400).json({ ok: false, error: 'INVALID_SEAT_LIMIT', message: `席位上限须为 1 至 ${MAX_SEAT_LIMIT} 之间的整数。` });

    const existingCompany = await options.prisma.company.findUnique({ where: { slug }, select: { id: true } });
    if (existingCompany) {
      return res.status(409).json({ ok: false, error: 'COMPANY_EXISTS', message: '该公司标识已被占用。' });
    }


    try {
      const owner = await options.prisma.userAccount.findFirst({
        where: { email: { equals: ownerEmail, mode: 'insensitive' }, deletedAt: null },
        select: { id: true, status: true, platformRole: true },
      });
      if (owner?.platformRole) return res.status(403).json({ ok: false, error: 'PLATFORM_IDENTITY_ONLY', message: '平台人员不能成为客户公司的负责人。' });
      let ownerUserId = owner?.id ?? null;
      if (owner && owner.status !== 'active') {
        return res.status(409).json({ ok: false, error: 'OWNER_ACCOUNT_INACTIVE', message: '该邮箱对应的账号未启用，请先在账号管理里处理。' });
      }
      if (owner && deliveryMode === 'password') return res.status(409).json({ok:false,error:'ACCOUNT_EXISTS',message:'该账号已存在，请使用邀请方式；开通公司不会更改原账号密码。'});
      const password = deliveryMode === 'password' ? body.initialPassword : randomBytes(32).toString('base64url');
      const passwordHash = ownerUserId ? null : await auth.hashPassword(password);

      const txResult = await options.prisma.$transaction(async (tx) => {
        // 统一全局锁序：(190019, 2) -> Company -> Department -> Team -> advisory_lock(normalizedEmail, 91) -> UserAccount，消除三方死锁环与大小写邮箱并发创建竞态。
        const adminStatus = await lockAndVerifyPlatformAdminInTx(tx, admin);
        if (adminStatus === 'revoked') {
          return { ok: false as const, status: 401, error: 'SESSION_REVOKED', copy: '登录已失效，请重新登录。' };
        }
        if (adminStatus !== 'ok') {
          return { ok: false as const, status: 403, error: 'PLATFORM_ADMIN_INACTIVE', copy: '当前平台账号已停用或失效，请重新登录。' };
        }
        if (typeof (tx as any).$queryRaw === 'function') {
          await (tx as any).$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${ownerEmail.trim().toLowerCase()}, 91))`;
        }
        if (!ownerUserId) {
          if (typeof tx.userAccount?.findFirst === 'function') {
            const dupOwner = await tx.userAccount.findFirst({
              where: { email: { equals: ownerEmail, mode: 'insensitive' } },
              select: { id: true },
            });
            if (dupOwner) {
              return { ok: false as const, status: 409, error: 'ACCOUNT_EXISTS', copy: '该邮箱已存在账号，请刷新后核对。' };
            }
          }
          const account = await tx.userAccount.create({ data: { id: `usr_${randomUUID()}`, displayName: ownerName || ownerEmail.split('@')[0], email: ownerEmail, passwordHash: passwordHash!, status: 'active', metadata: { forceChangePassword: true, forceChangeReason: deliveryMode === 'password' ? 'initial' : 'invite' } } });
          ownerUserId = account.id;
        } else {
          if (typeof (tx as any).$queryRaw === 'function') {
            await (tx as any).$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${ownerUserId} FOR NO KEY UPDATE`;
          }
          if (typeof tx.userAccount?.findUnique === 'function') {
            const liveOwner = await tx.userAccount.findUnique({
              where: { id: ownerUserId },
              select: { id: true, status: true, deletedAt: true, platformRole: true },
            });
            if (!liveOwner || liveOwner.deletedAt !== null) {
              return { ok: false as const, status: 409, error: 'OWNER_ACCOUNT_INACTIVE', copy: '该邮箱对应的账号未启用，请先在账号管理里处理。' };
            }
            if (liveOwner.platformRole) {
              return { ok: false as const, status: 403, error: 'PLATFORM_IDENTITY_ONLY', copy: '平台人员不能成为客户公司的负责人。' };
            }
            if (liveOwner.status !== 'active') {
              return { ok: false as const, status: 409, error: 'OWNER_ACCOUNT_INACTIVE', copy: '该邮箱对应的账号未启用，请先在账号管理里处理。' };
            }
          }
        }
        const defaults = await readCompanyDefaults(tx);
        const created = await createCompany(tx, {
          slug,
          name,
          legalName,
          englishName,
          plan: rawPlan || defaults.plan,
          seatLimit: body.seatLimit === undefined ? defaults.seatLimit : body.seatLimit,
          ownerUserId,
          ownerJobTitle: ownerRoleCode ? SYSTEM_ROLE_META[ownerRoleCode as SystemRoleId].name : null,
        });
        // Business role is explicit; system administration never implies general-manager powers.
        // Top-level company/shared roles belong to company top level (departmentId: null),
        // matching admin account assignment rules where company root departments (parentId: null) are not employment departments.
        if (ownerRoleCode && ALLOWED_COMPANY_OWNER_ROLE_CODES.has(ownerRoleCode)) await tx.userRole.create({
          data: {
            id: `ur_${ownerUserId}_${ownerRoleCode}@${created.company.id}`,
            userId: ownerUserId!,
            roleId: companyRoleId(ownerRoleCode, created.company.id),
            departmentId: null,
          },
        });
        await writeCompanyAudit(tx, admin.userId, 'platform.company.create', created.company.id, { slug, name, ownerEmail, ownerRoleCode, deliveryMode });
        return { ok: true as const, created };
      });
      if (!txResult.ok) {
        if (txResult.status === 401) clearSessionCookie(res);
        return res.status(txResult.status).json({ ok: false, error: txResult.error, message: txResult.copy });
      }
      const result = txResult.created;

      if (ownerUserId) invalidateAccountStatusCache(ownerUserId);

      const invitation = deliveryMode === 'password' ? {status:'manual',message:'账号已开通。'} : await access.deliver(ownerUserId!, 'invite', admin.userId, result.company.name);
      return res.status(201).json({
        ok: true,
        company: {
          id: result.company.id,
          slug: result.company.slug,
          name: result.company.name,
          status: result.company.status,
        },
        owner: { id: ownerUserId, email: ownerEmail },
        roles: result.roles,
        invitation,
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        const target = Array.isArray(error?.meta?.target) ? error.meta.target.join(',') : String(error?.meta?.target ?? '');
        if (/email/i.test(target)) {
          return res.status(409).json({ ok: false, error: 'ACCOUNT_EMAIL_OCCUPIED', message: '该管理员邮箱已被占用（含已停用或已删除账号），请更换邮箱或先在账号管理中核查。' });
        }
        return res.status(409).json({ ok: false, error: 'COMPANY_EXISTS', message: '公司标识或管理员邮箱已被占用（含已删除账号），请核对后重试。' });
      }
      logger.error('[platform] create company failed', { slug, error: formatSafeErrorWithUrls(error) });
      return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: '创建公司失败。' });
    }
  }));

  router.patch('/companies/:id', asyncHandler(async (req: Request, res: Response) => {
    const admin = await requirePlatformAdmin(req, res);
    if (!admin) return;
    const id = req.params.id;
    if (!UUID_PATTERN.test(id)) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '公司不存在。' });
    }
    const body = req.body || {};
    const data: Record<string, unknown> = {};
    if (typeof body.status === 'string') {
      if (!['active', 'suspended', 'closed'].includes(body.status)) {
        return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '公司状态无效。' });
      }
      data.status = body.status;
    }
    if (body.plan !== undefined) {
      // Match the platform defaults contract; never persist blank or unbounded service labels.
      if (typeof body.plan !== 'string' || !body.plan.trim() || body.plan.trim().length > 80) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '请填写1至80字的服务方案。' });
      data.plan = body.plan.trim();
    }
    if (body.seatLimit !== undefined) {
      if (body.seatLimit !== null && (!Number.isSafeInteger(body.seatLimit) || body.seatLimit < 1 || body.seatLimit > MAX_SEAT_LIMIT)) return res.status(400).json({ ok: false, error: 'INVALID_SEAT_LIMIT', message: `席位上限须为 1 至 ${MAX_SEAT_LIMIT} 之间的整数。` });
      data.seatLimit = body.seatLimit;
    }
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 120) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '公司名称须为1至120字。' });
      data.name = body.name.trim();
    }
    if (!Object.keys(data).length) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '没有要修改的内容。' });
    }
    try {
      const txResult = await options.prisma.$transaction(async tx => {
        const adminStatus = await lockAndVerifyPlatformAdminInTx(tx, admin);
        if (adminStatus === 'revoked') {
          return { ok: false as const, status: 401, error: 'SESSION_REVOKED', copy: '登录已失效，请重新登录。' };
        }
        if (adminStatus !== 'ok') {
          return { ok: false as const, status: 403, error: 'PLATFORM_ADMIN_INACTIVE', copy: '当前平台账号已停用或失效，请重新登录。' };
        }
        // 使用 FOR NO KEY UPDATE（与 AuditLog_companyId_fkey 的 FOR KEY SHARE 兼容），消除 AB-BA 40P01 死锁。
        await tx.$queryRawUnsafe('SELECT "id" FROM "Company" WHERE "id"=$1::uuid FOR NO KEY UPDATE', id);
        if (typeof data.seatLimit === 'number' && data.seatLimit < await tx.companyMember.count({ where: { companyId: id, status: 'active', user: { status: 'active', deletedAt: null } } })) throw Object.assign(new Error('席位上限不能少于当前有效成员数。'), { code: 'SEAT_LIMIT_BELOW_USAGE', statusCode: 409 });
        const members = data.status !== undefined
          ? await tx.companyMember.findMany({ where: { companyId: id, status: 'active' }, select: { userId: true }, orderBy: { id: 'asc' }, take: 5001 })
          : [];
        if (members.length > 5000) {
          return { ok: false as const, status: 503, error: 'COMPANY_MEMBER_CAP_EXCEEDED', copy: '公司在职成员数量超出批量变更安全上限，请联系管理员分批处理。' };
        }
        const company = await tx.company.update({ where: { id }, data });
        const affectedUserIds = [...new Set(members.map(m => m.userId))].sort();
        if (data.status !== undefined && affectedUserIds.length > 0 && typeof (tx as any).userAccount?.findMany === 'function' && typeof (tx as any).userAccount?.update === 'function') {
          const BATCH_CHUNK = 200;
          for (let i = 0; i < affectedUserIds.length; i += BATCH_CHUNK) {
            const chunk = affectedUserIds.slice(i, i + BATCH_CHUNK);
            if (typeof (tx as any).$queryRaw === 'function') {
              await (tx as any).$queryRaw`
                SELECT u."id" FROM "UserAccount" u
                INNER JOIN "CompanyMember" cm ON cm."userId" = u."id"
                WHERE u."id" = ANY(${chunk}::text[]) AND u."deletedAt" IS NULL AND cm."companyId" = ${id}::uuid
                ORDER BY u."id" ASC FOR NO KEY UPDATE OF u
              `;
            }
            const accounts = await tx.userAccount.findMany({
              where: { id: { in: chunk }, deletedAt: null, companyMembers: { some: { companyId: id } } },
              select: { id: true, metadata: true },
              orderBy: { id: 'asc' },
              take: chunk.length,
            });
            const byId = new Map(accounts.map(a => [a.id, a.metadata]));
            for (const uid of chunk) {
              if (!byId.has(uid)) continue;
              await tx.userAccount.update({ where: { id: uid }, data: { metadata: revokeAllSessions(byId.get(uid)) as any } });
            }
          }
        }
        await writeCompanyAudit(tx, admin.userId, 'platform.company.update', id, data);
        return { ok: true as const, updated: company, affectedUserIds };
      });
      if (!txResult.ok) {
        if (txResult.status === 401) clearSessionCookie(res);
        return res.status(txResult.status).json({ ok: false, error: txResult.error, message: txResult.copy });
      }
      const { updated, affectedUserIds } = txResult;
      if (data.status !== undefined) {
        for (const uid of affectedUserIds) invalidateAccountStatusCache(uid);
        invalidateTeamMembershipCache();
      }
      return res.json({ ok: true, company: { id: updated.id, name: updated.name, status: updated.status, plan: updated.plan, seatLimit: updated.seatLimit } });
    } catch (error: any) {
      if (error?.code === 'P2025') return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '公司不存在。' });
      if (error?.code === 'SEAT_LIMIT_BELOW_USAGE') return res.status(409).json({ ok: false, error: error.code, message: error.message });
      logger.error('[platform] update company failed', { id, error: formatSafeErrorWithUrls(error) });
      return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: '更新公司失败。' });
    }
  }));

  router.get('/companies/:id/members', asyncHandler(async (req: Request, res: Response) => {
    const admin = await requirePlatformAdmin(req, res);
    if (!admin) return;
    if (!UUID_PATTERN.test(req.params.id)) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '公司不存在。' });
    }
    const pagination = parseListPagination(req.query as Record<string, unknown>, PLATFORM_LIST_DEFAULT_TAKE, PLATFORM_LIST_MAX_TAKE);
    if (!pagination.ok) {
      const { message } = pagination;
      return res.status(400).json({ ok: false, error: 'INVALID_PAGINATION', message });
    }
    try {
      const rows = await options.prisma.companyMember.findMany({
        where: { companyId: req.params.id },
        include: { user: { select: { id: true, displayName: true, email: true, status: true, metadata:true,roles:{where:{role:{companyId:req.params.id}},orderBy:{id:'asc'},take:100,include:{role:{select:{name:true}}}} } } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: pagination.take + 1,
        ...(pagination.skip !== undefined ? { skip: pagination.skip } : {}),
      });
      const paged = slicePaginatedRows(rows, pagination.take, pagination.skip);
      const company = await options.prisma.company.findUnique({where:{id:req.params.id},select:{settings:true}});
      const administrators = companyAdministratorIds(company?.settings);
      return res.json({
        ok: true,
        hasMore: paged.hasMore,
        pagination: paged.pagination,
        members: paged.items.map((row) => ({
          userId: row.userId,
          displayName: row.user.displayName,
          email: row.user.email,
          accountStatus: row.user.status,
          memberStatus: row.status,
          jobTitle: row.user.roles.map(item=>item.role.name).join('、') || null,
          companyAdministrator: administrators.includes(row.userId),
          joinedAt: row.joinedAt,
          invitation: invitationSummary(row.user.metadata),
        })),
      });
    } catch (error) {
      logger.error('[platform] list members failed', { error: formatSafeErrorWithUrls(error) });
      return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: '读取成员失败。' });
    }
  }));

  router.post('/companies/:id/members', asyncHandler(async (req: Request, res: Response) => {
    const admin = await requirePlatformAdmin(req, res);
    if (!admin) return;
    const companyId = req.params.id;
    if (!UUID_PATTERN.test(companyId)) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '公司不存在。' });
    }
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '请填写有效邮箱。' });
    }
    try {
      const company = await options.prisma.company.findUnique({ where: { id: companyId }, select: { id: true, status: true } });
      if (!company) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '公司不存在。' });
      const user = await options.prisma.userAccount.findFirst({
        where: { email: { equals: email, mode: 'insensitive' }, deletedAt: null },
        select: { id: true, displayName: true, status: true, platformRole: true },
      });
      if (!user) {
        return res.status(404).json({ ok: false, error: 'ACCOUNT_NOT_FOUND', message: '该邮箱还没有账号，请先创建账号。' });
      }
      if (user.platformRole) return res.status(403).json({ ok: false, error: 'PLATFORM_IDENTITY_ONLY', message: '平台人员不能加入客户公司。' });
      if (user.status !== 'active') {
        return res.status(409).json({ ok: false, error: 'ACCOUNT_INACTIVE', message: '该账号未启用。' });
      }
      const joined = await options.prisma.$transaction(async tx => {
        const adminStatus = await lockAndVerifyPlatformAdminInTx(tx, admin);
        if (adminStatus === 'revoked') return 'session_revoked';
        if (adminStatus !== 'ok') return 'admin_forbidden';
        // 使用 FOR NO KEY UPDATE（与 AuditLog_companyId_fkey 的 FOR KEY SHARE 兼容），消除 AB-BA 40P01 死锁。
        await tx.$queryRawUnsafe('SELECT "id" FROM "Company" WHERE "id"=$1::uuid FOR NO KEY UPDATE', companyId);
        await tx.$queryRawUnsafe('SELECT "id" FROM "UserAccount" WHERE "id"=$1 FOR NO KEY UPDATE', user.id);
        const current = await tx.company.findUnique({ where: { id: companyId } });
        if (!current) return 'company_not_found';
        if (current.status !== 'active') return 'inactive';
        const lockedUser = await tx.userAccount.findUnique({
          where: { id: user.id },
          select: { id: true, status: true, deletedAt: true, platformRole: true, metadata: true },
        });
        if (!lockedUser || lockedUser.deletedAt != null) return 'account_not_found';
        if (lockedUser.platformRole) return 'platform_identity_only';
        if (lockedUser.status !== 'active') return 'account_inactive';
        const membership = await tx.companyMember.findUnique({ where: { companyId_userId: { companyId, userId: user.id } } });
        if (membership?.status !== 'active' && current.seatLimit !== null && await tx.companyMember.count({ where: { companyId, status: 'active', user: { status: 'active', deletedAt: null } } }) >= current.seatLimit) return 'full';
        await tx.companyMember.upsert({ where: { companyId_userId: { companyId, userId: user.id } }, update: { status: 'active' }, create: { id: randomUUID(), companyId, userId: user.id, status: 'active', joinedAt: new Date(), invitedBy: admin.userId } });
        // 移除后重新加入：基于已加锁的最新行作废移除前签发的令牌，避免旧的本公司会话复活或覆盖并发改密元数据。
        if (membership && membership.status !== 'active') {
          await tx.userAccount.update({ where: { id: user.id }, data: { metadata: revokeAllSessions(lockedUser.metadata) as any } });
        }
        await writeCompanyAudit(tx, admin.userId, 'platform.company.member.add', companyId, { userId: user.id, email });
        return 'joined';
      });
      if (joined === 'session_revoked') { clearSessionCookie(res); return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' }); }
      if (joined === 'admin_forbidden') return res.status(403).json({ ok: false, error: 'PLATFORM_ADMIN_INACTIVE', message: '当前平台账号已停用或失效，请重新登录。' });
      if (joined === 'company_not_found') return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '公司不存在。' });
      if (joined === 'account_not_found') return res.status(404).json({ ok: false, error: 'ACCOUNT_NOT_FOUND', message: '该邮箱还没有账号，请先创建账号。' });
      if (joined === 'platform_identity_only') return res.status(403).json({ ok: false, error: 'PLATFORM_IDENTITY_ONLY', message: '平台人员不能加入客户公司。' });
      if (joined === 'account_inactive') return res.status(409).json({ ok: false, error: 'ACCOUNT_INACTIVE', message: '该账号未启用。' });
      if (joined !== 'joined') return res.status(409).json({ ok: false, error: joined === 'full' ? 'SEAT_LIMIT_REACHED' : 'COMPANY_UNAVAILABLE', message: joined === 'full' ? '公司席位已用完，请先增加席位。' : '公司未启用，不能添加成员。' });
      invalidateAccountStatusCache(user.id);
      return res.json({ ok: true, member: { userId: user.id, displayName: user.displayName, email } });
    } catch (error) {
      logger.error('[platform] add member failed', { error: formatSafeErrorWithUrls(error) });
      return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: '添加成员失败。' });
    }
  }));

  router.delete('/companies/:id/members/:userId', asyncHandler(async (req: Request, res: Response) => {
    const admin = await requirePlatformAdmin(req, res);
    if (!admin) return;
    if (!UUID_PATTERN.test(req.params.id)) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '公司不存在。' });
    }
    try {
      const { id: companyId, userId } = req.params;
      const outcome = await options.prisma.$transaction(async tx => {
        const adminStatus = await lockAndVerifyPlatformAdminInTx(tx, admin);
        if (adminStatus === 'revoked') return 'session_revoked';
        if (adminStatus !== 'ok') return 'admin_forbidden';
        // 严格遵守全局锁序 Company → Department → Team → UserAccount（均用 FOR NO KEY UPDATE），消除 AB-BA 40P01 死锁。
        await tx.$queryRawUnsafe('SELECT "id" FROM "Company" WHERE "id"=$1::uuid FOR NO KEY UPDATE', companyId);
        await tx.$queryRawUnsafe('SELECT "id" FROM "Department" WHERE "companyId"=$1::uuid AND "headId"=$2 ORDER BY "id" ASC FOR NO KEY UPDATE', companyId, userId);
        await tx.$queryRawUnsafe('SELECT "id" FROM "Team" WHERE "leaderId"=$1 AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId"=$2::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE', userId, companyId);
        await tx.$queryRawUnsafe('SELECT "id" FROM "UserAccount" WHERE "id"=$1 AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId"=$2::uuid) FOR NO KEY UPDATE', userId, companyId);
        const membership = await tx.companyMember.findUnique({ where: { companyId_userId: { companyId, userId } } });
        if (!membership) return 'not_found';
        if (membership.status === 'left') return 'already_left';
        const ownerRole = await tx.userRole.findFirst({ where: { userId, role: { companyId, code: SYSTEM_ROLE_IDS.SUPER_ADMIN } } });
        if (ownerRole && await tx.companyMember.count({ where: { companyId, status: 'active', userId: { not: userId }, user: { status: 'active', deletedAt: null, roles: { some: { role: { companyId, code: SYSTEM_ROLE_IDS.SUPER_ADMIN } } } } } }) === 0) return 'last_owner';
        const adminRole = await tx.userRole.findFirst({ where: { userId, role: { companyId, code: SYSTEM_ROLE_IDS.ADMIN } } });
        const company = await tx.company.findUnique({ where: { id: companyId }, select: { settings: true } });
        const administrators = companyAdministratorIds(company?.settings);
        if ((administrators.includes(userId) || Boolean(adminRole)) && await tx.companyMember.count({ where: { companyId, status: 'active', userId: { not: userId }, user: { status: 'active', deletedAt: null }, OR: [{ userId: { in: administrators } }, { user: { roles: { some: { role: { companyId, code: { in: [SYSTEM_ROLE_IDS.SUPER_ADMIN, SYSTEM_ROLE_IDS.ADMIN] } } } } } }] } }) === 0) return 'last_owner';
        const account = await tx.userAccount.findUnique({
          where: { id: userId },
          select: { metadata: true, primaryDeptId: true, primaryDepartment: { select: { companyId: true } } },
        });
        if (!account) return 'not_found';
        await tx.companyMember.update({ where: { companyId_userId: { companyId, userId } }, data: { status: 'left' } });
        const now = new Date();
        await tx.userRole.deleteMany({ where: { userId, role: { companyId } } });
        await tx.department.updateMany({ where: { companyId, headId: userId }, data: { headId: null } });
        await tx.team.updateMany({ where: { leaderId: userId, department: { companyId } }, data: { leaderId: null } });
        await tx.teamMember.updateMany({ where: { userId, leftAt: null, team: { department: { companyId } } }, data: { leftAt: now } });
        await tx.orderApprovalAuthority.updateMany({ where: { companyId, userId, active: true }, data: { active: false } });
        await tx.userPermissionOverrides.updateMany({ where: { companyId, userId, isActive: true }, data: { isActive: false } });
        if (typeof (tx as any).employeeProfile?.findUnique === 'function') {
          const profile = await (tx as any).employeeProfile.findUnique({ where: { companyId_userId: { companyId, userId } } });
          if (profile && profile.deletedAt === null && !['Resigned', 'Terminated'].includes(profile.employmentStatus)) {
            const todayDay = mistBusinessDate(now.toISOString());
            const effectiveDate = profile.hireDate && profile.hireDate > todayDay ? profile.hireDate : todayDay;
            await (tx as any).employeeProfile.update({ where: { id: profile.id }, data: { employmentStatus: 'Resigned' } });
            if (typeof (tx as any).employmentEvent?.create === 'function') {
              await (tx as any).employmentEvent.create({
                data: {
                  id: randomUUID(),
                  companyId,
                  userId,
                  type: 'Resign',
                  fromStatus: profile.employmentStatus,
                  toStatus: 'Resigned',
                  effectiveDate,
                  fromDeptId: null,
                  toDeptId: null,
                  fromPositionId: null,
                  toPositionId: null,
                  reason: '平台管理员移出公司',
                  operatorId: admin.userId,
                },
              });
            }
          }
        }
        if (administrators.includes(userId)) {
          const prevSettings = company?.settings && typeof company.settings === 'object' && !Array.isArray(company.settings)
            ? company.settings as Record<string, unknown>
            : {};
          await tx.company.update({
            where: { id: companyId },
            data: { settings: { ...prevSettings, administratorIds: administrators.filter(id => id !== userId) } as any },
          });
        }
        const clearPrimaryDept = Boolean(
          account.primaryDeptId && (
            account.primaryDepartment
              ? account.primaryDepartment.companyId === companyId
              : Boolean(await tx.department.findFirst({ where: { id: account.primaryDeptId, companyId }, select: { id: true } }))
          ),
        );
        await tx.userAccount.update({
          where: { id: userId },
          data: {
            metadata: revokeAllSessions(account.metadata) as any,
            ...(clearPrimaryDept ? { primaryDeptId: null } : {}),
          },
        });
        await writeCompanyAudit(tx, admin.userId, 'platform.company.member.remove', companyId, { userId });
        return 'removed';
      });
      if (outcome === 'session_revoked') { clearSessionCookie(res); return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' }); }
      if (outcome === 'admin_forbidden') return res.status(403).json({ ok: false, error: 'PLATFORM_ADMIN_INACTIVE', message: '当前平台账号已停用或失效，请重新登录。' });
      if (outcome === 'not_found') return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '成员关系不存在。' });
      if (outcome === 'already_left') return res.status(409).json({ ok: false, error: 'ALREADY_REMOVED', message: '该成员已移出公司。' });
      if (outcome === 'last_owner') return res.status(409).json({ ok: false, error: 'LAST_OWNER', message: '不能移除公司的最后一位管理员或总经理，请先安排接替人。' });
      invalidateAccountStatusCache(userId);
      invalidateTeamMembershipCache();
      return res.json({ ok: true });
    } catch (error: any) {
      if (error?.code === 'P2025') return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '成员关系不存在。' });
      logger.error('[platform] remove member failed', { error: formatSafeErrorWithUrls(error) });
      return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: '移除成员失败。' });
    }
  }));

  return router;
}
