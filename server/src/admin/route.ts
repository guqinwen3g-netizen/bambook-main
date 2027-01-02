import { saveCompanyAccountAssignment } from './companyAccountAssignment';
import { setCompanyAccountAccess } from './companyAccountLifecycle';
import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import crypto from 'crypto';
import { createAuthService } from '../auth/service';
import { extractActorFromRequest } from '../auth/middleware';
import { hasScopeOnRequest, requirePermission } from '../auth/permissionGuard';
import { invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { invalidateTeamMembershipCache } from '../teams/teamShareService';
import { revokeAllSessions, isTokenRevoked } from '../auth/sessionRevocation';
import { isCurrentSessionRevoked } from '../auth/currentSessionRevocation';
import { createModuleAuthGuard } from '../auth/moduleGuard';
import { buildAuditLogQuery, sanitizeAuditLogsForSalaryAccess } from '../audit/entityQuery';
import { buildEntityAuditCsv } from '../audit/entityCsv';
import { resolveAuditActorId } from '../audit/routeAudit';
import { AgentRole } from '../agent/types';
import { EmailService, buildApprovalApprovedEmail, createEmailService } from '../auth/email';
import { SYSTEM_ROLE_IDS, systemRoleCode } from '../_shared/rolePermissionMatrix';
import { logger } from '../lib/logger';
import { createSlidingWindowRateLimiter } from '../lib/slidingWindowRateLimiter';
import { safeRouteError } from '../shared/routeError';
import { DEFAULT_LIST_TAKE, MAX_LIST_TAKE, parseListPagination, slicePaginatedRows } from '../shared/pagination';
import { createOrderMainApprovalService, OrderMainApprovalError } from '../orders/orderMainApprovalService';
import { passwordProblem } from '../auth/passwordPolicy';
import { initialGeneralManagerEligibility } from './initialGeneralManager';
import { mistBusinessDate } from '../shared/mistBusinessClock';
import { createAccountAccessService, invitationSummary, type Delivery } from '../auth/accountAccess';
import { companyAdministratorIds } from '../auth/companyAdministration';
import { normalizeGuardPath } from '../auth/normalizeGuardPath';
import { currentCompanyId } from '../auth/requestCompanyContext';
import { redactCredentialsDeep } from '../mist/redactCredentials';

type AdminRouterOptions = {
  prisma: PrismaClient;
  email?: EmailService;
  /** 是否启用认证（默认 true，与历史行为一致：admin 路由始终要求 owner/admin JWT）。 */
  requireAuth?: boolean;
  /** 允许的 API-Key 集合（默认空集——admin 不接受 API-Key，仅 JWT）。 */
  apiKeys?: Set<string>;
  /** 邀请邮件发送（默认复用平台开户的账号访问链接服务；测试可替换）。 */
  accountAccess?: { deliver: (userId: string, kind: 'invite', actorId?: string, companyName?: string) => Promise<Delivery> };
  /** 审计日志导出每用户滑动窗口限流（默认每分钟 10 次；传 false 关闭）。 */
  auditExportRateLimit?: { windowMs?: number; maxPerWindow?: number; maxTrackedKeys?: number } | false;
};

function auditId(): string {
  return `alog_${crypto.randomUUID()}`;
}

const PERMISSION_SCOPE_RE = /^[a-z][a-z0-9_.-]*(?::[a-z0-9_.-]+)+$/;
const ALLOWED_USER_STATUSES = new Set(['active', 'pending', 'disabled', 'rejected']);
const MAX_DISPLAY_NAME_LENGTH = 120;
const MAX_USER_ROLES = 50;
const MAX_REJECT_REASON_LENGTH = 500;
const MAX_PERMISSION_DESCRIPTION_LENGTH = 200;
const LEGACY_UNSCOPED_ADMIN_RE = /^\/(suggestions|knowledge-acl|tool-permissions|knowledge-documents)(?:\/|$)/;
const ADMIN_ROLE_TAKE_LIMIT = 500;
const ADMIN_PERMISSION_TAKE_LIMIT = 1000;
const ADMIN_DEPARTMENT_TAKE_LIMIT = 1000;
const ADMIN_KNOWLEDGE_DOC_TAKE_LIMIT = 500;
const ADMIN_AGENT_TOOL_TAKE_LIMIT = 500;
const ADMIN_USER_DEFAULT_TAKE = DEFAULT_LIST_TAKE;
const ADMIN_USER_MAX_TAKE = MAX_LIST_TAKE;

function deletionStamp(): bigint {
  return BigInt(Date.now());
}

function sendRoleWriteRejected(res: Response, error: RoleWriteRejectedError) {
  const { statusCode, code, message } = error;
  return res.status(statusCode).json({ ok: false, error: code, message });
}

/**
 * async 路由统一错误兜底（P1 DoS 面修复）：
 * Express 4 不捕获 async handler 的 rejected promise，Prisma 异常（如假 ID 触发 P2025）
 * 会成为 unhandledRejection 直接打崩进程。包装后：
 *   - P2025（记录不存在）→ 404 NOT_FOUND
 *   - 其余异常 → 500 INTERNAL_ERROR（明细进日志，不外泄）
 * 只补错误兜底，不改任何业务逻辑。
 */
function safeLogErrorMeta(err: unknown): { errorName: string; code?: string } {
  const e = err as { name?: unknown; code?: unknown } | null | undefined;
  const rawName =
    err instanceof Error && typeof err.name === 'string' && err.name
      ? err.name
      : typeof e?.name === 'string' && e.name
        ? e.name
        : '';
  const errorName = /^[A-Za-z0-9_.-]{1,64}$/.test(rawName) ? rawName : 'Error';
  const code =
    typeof e?.code === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(e.code)
      ? e.code
      : typeof e?.code === 'number' && Number.isFinite(e.code)
        ? String(e.code)
        : undefined;
  return { errorName, ...(code ? { code } : {}) };
}

const EXPECTED_UPDATED_AT_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/;

function parseExpectedUpdatedAt(value: unknown): { ok: true; date: Date | null } | { ok: false } {
  if (value === undefined || value === null || value === '') return { ok: true, date: null };
  if (typeof value !== 'string') return { ok: false };
  const match = EXPECTED_UPDATED_AT_ISO_RE.exec(value);
  if (!match) return { ok: false };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return { ok: false };
  if (match[7] !== undefined && (Number(match[7]) > 23 || Number(match[8]) > 59)) return { ok: false };
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return { ok: false };
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return { ok: false };
  return { ok: true, date: parsed };
}

function withRouteErrorGuard(handler: (req: Request, res: Response) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      await handler(req, res);
    } catch (err: any) {
      if (err instanceof RoleWriteRejectedError) {
        return sendRoleWriteRejected(res, err);
      }
      logger.error('[admin] route error guarded', { path: req.path, ...safeLogErrorMeta(err), summary: 'Unhandled route error' });
      if (res.headersSent) return;
      if (err?.code === 'P2025') {
        return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '目标记录不存在或已被删除。' });
      }
      if (err?.code === 'P2002') {
        const target = Array.isArray(err?.meta?.target) ? err.meta.target.map(String) : typeof err?.meta?.target === 'string' ? [err.meta.target] : [];
        const isEmail = target.length === 0 ? req.path.startsWith('/users') : target.some((field: string) => field.toLowerCase().includes('email'));
        return res.status(409).json({
          ok: false,
          error: 'DUPLICATE',
          ...(isEmail ? { field: 'email' } : {}),
          message: isEmail ? '该邮箱已被其他账号使用，请换一个邮箱。' : '记录已被其他操作更新，请核对当前状态后重试。',
        });
      }
      const safe = safeRouteError(err, {fallbackCode:'INTERNAL_ERROR'});
      return res.status(safe.status).json({ ok: false, error: safe.code, message: safe.message });
    }
  };
}

async function generateUserAccountId(prisma: Pick<PrismaClient, 'userAccount'>, email: string, displayName: string): Promise<string> {
  const source = (email?.split('@')[0] || displayName || 'user').toLowerCase();
  const slug = source
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'user';
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const suffix = crypto.randomBytes(6).toString('hex');
    const id = `user_${slug}_${suffix}`;
    const existing = await prisma.userAccount.findUnique({ where: { id } });
    if (!existing) return id;
  }
  return `user_${slug}_${crypto.randomUUID()}`;
}

/**
 * 角色解析：id 优先（DR-041 容器角色如 role-sales），name 兜底（中文角色名/旧枚举名）。
 * 前端角色选择器以 Role.id 为值下发；兼容历史调用方按 name 传参。
 */
async function resolveRoleByNameOrId(prisma: Pick<PrismaClient, 'role'>, nameOrId: string) {
  const byId = await (prisma.role.findUnique?.({ where: { id: nameOrId } }) ?? Promise.resolve(null)).catch(() => null);
  if (byId) return byId;
  return prisma.role.findFirst({ where: { name: nameOrId } });
}

function isValidDepartmentIdParam(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || (typeof value === 'string' && value.trim().length > 0);
}

/**
 * 部门存在性校验：primaryDeptId 是真实外键（UserAccount.primaryDeptId → Department.id），
 * 且 DR-007 审批人解析与 userRole 部门作用域 RBAC 均依赖部门可达。
 * 部门填错会导致审批人兜底与部门隔离静默失效，因此在所有写路径 fail-closed。
 */
async function departmentExists(prisma: PrismaClient, departmentId: string | null | undefined, companyId?: string | null): Promise<boolean> {
  if (!departmentId) return true; // 未分配是合法状态
  const dept = await prisma.department.findUnique({ where: { id: departmentId } });
  if (!dept?.parentId || dept.status !== 'active') return false; // 公司根部门不能作为任职部门
  // 有公司上下文时，部门必须属于该公司。
  if (companyId && (dept as { companyId?: string | null }).companyId !== companyId) return false;
  return true;
}

// ── SuperAdmin 防线（安全修复：admin 不得经角色写端点自我提权）──
// 本路由族要求 owner/admin JWT，但 admin 一旦能改 role-super-admin 的权限集合、
// 或把 SuperAdmin 角色授予任何用户，即可静默接管系统（矩阵「SuperAdmin 不可删除」
// 不变量的运行时延伸）。两类写操作仅 owner（SuperAdmin）可执行。
// 名字仅作兜底（id 是唯一真源）：角色改名（§10.4.1 系统管理员→领导、超级管理员→老板）
// 不得削弱本防线，故新名与旧名一并保留。
const INVISIBLE_ROLE_CHAR_RE = /[\u200B-\u200D\uFEFF\u00AD]/g;
function normalizeRoleCompareKey(name: string): string {
  return name
    .normalize('NFKC')
    .replace(INVISIBLE_ROLE_CHAR_RE, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}
const SUPER_ADMIN_ROLE_KEYS = new Set(
  ['老板', '超级管理员', '总经理', 'superadmin'].map(normalizeRoleCompareKey),
);
function isSuperAdminRole(role: { id: string; name?: string | null }): boolean {
  return systemRoleCode(role.id) === SYSTEM_ROLE_IDS.SUPER_ADMIN || SUPER_ADMIN_ROLE_KEYS.has(normalizeRoleCompareKey(role.name ?? ''));
}
function actorIsOwner(req: Request): boolean {
  const actor = (req as any).actor as {
    actorKind?: string;
    companyId?: string | null;
    platformOnly?: boolean;
    authorizationLoaded?: boolean;
    permissionCeiling?: unknown;
    roles?: unknown[];
    roleIds?: unknown[];
  } | undefined;
  if (!actor) return false;
  if (actor.actorKind === 'agent') return false;
  if (actor.platformOnly === true) return false;
  if (actor.authorizationLoaded === false) return false;
  if (typeof actor.companyId === 'string' && !actor.companyId.trim()) return false;
  const actorCompanyId = typeof actor.companyId === 'string' ? actor.companyId.trim() : '';
  const rawCtx = currentCompanyId();
  if (rawCtx === null && actorCompanyId) return false;
  if (typeof rawCtx === 'string') {
    const ctxCompanyId = rawCtx.trim();
    if (!ctxCompanyId || actorCompanyId !== ctxCompanyId) return false;
  }
  if (Array.isArray(actor.permissionCeiling) && !actor.permissionCeiling.includes('*')) return false;
  const matchesOwner = (raw: unknown): boolean => {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    if (!trimmed) return false;
    const at = trimmed.indexOf('@');
    if (at >= 0) {
      const code = trimmed.slice(0, at);
      const suffix = trimmed.slice(at + 1);
      return Boolean(actorCompanyId) && suffix === actorCompanyId && (code === 'owner' || code === SYSTEM_ROLE_IDS.SUPER_ADMIN);
    }
    return trimmed === 'owner' || trimmed === SYSTEM_ROLE_IDS.SUPER_ADMIN;
  };
  const roles: unknown[] = Array.isArray(actor.roles) ? actor.roles : [];
  const roleIds: unknown[] = Array.isArray(actor.roleIds) ? actor.roleIds : [];
  return roles.some(matchesOwner) || roleIds.some(matchesOwner);
}

/** 系统角色：矩阵内置 ID 或库中标记 isSystem（只能调整权限，不能改名、删除）。 */
const SYSTEM_ROLE_ID_SET = new Set<string>(Object.values(SYSTEM_ROLE_IDS));
const SYSTEM_RANK = Object.values(SYSTEM_ROLE_IDS);
function isSystemRole(role: { id: string; isSystem?: boolean | null }): boolean {
  return SYSTEM_ROLE_ID_SET.has(role.id) || role.isSystem === true;
}
function systemRank(id: string): number {
  // 公司角色 id 带 `@<companyId>` 后缀，按角色码排序。
  const index = SYSTEM_RANK.indexOf(systemRoleCode(id) as (typeof SYSTEM_RANK)[number]);
  return index < 0 ? SYSTEM_RANK.length : index;
}
/** 自定义角色名称 1–40 字、说明至多 200 字。 */
function parseRoleText(body: any): { ok: true; name: string; description: string | null } | { ok: false; message: string } {
  const name = typeof body?.name === 'string'
    ? body.name.normalize('NFKC').replace(INVISIBLE_ROLE_CHAR_RE, '').trim().replace(/\s+/g, ' ')
    : '';
  if (!name) return { ok: false, message: '请填写岗位名称。' };
  if (name.length > 40) return { ok: false, message: '岗位名称不超过 40 个字。' };
  if (body?.description !== undefined && body.description !== null && typeof body.description !== 'string') return { ok: false, message: '岗位说明须为文字。' };
  const description = typeof body?.description === 'string'
    ? body.description.normalize('NFKC').replace(INVISIBLE_ROLE_CHAR_RE, '').trim()
    : '';
  if (description.length > 200) return { ok: false, message: '岗位说明不超过 200 个字。' };
  return { ok: true, name, description: description || null };
}

/** 角色写路径的业务性拒绝（在事务内抛出以回滚；handler 捕获后按 statusCode 返回） */
class RoleWriteRejectedError extends Error {
  constructor(message: string, readonly statusCode: number, readonly code: string) {
    super(message);
  }
}


const PUBLIC_ACCOUNT_METADATA_KEYS = [
  'forceChangePassword',
  'forceChangeReason',
  'passwordResetAt',
  'passwordChangedAt',
  'reactivatedAt',
  'disabledAt',
  'rejectedAt',
  'rejectReason',
  'requestedRole',
  'emailVerified',
  'registeredAt',
  'selfRegistration',
] as const;

/** 账号列表只回显白名单业务元数据：凭据版本、会话撤销时间、IP、限流窗口、邀请 token 哈希与 MFA 等内部字段不出服务器。 */
function publicAccountMetadata(metadata: unknown): Record<string, unknown> | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const source = metadata as Record<string, unknown>;
  const projected: Record<string, unknown> = {};
  for (const key of PUBLIC_ACCOUNT_METADATA_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) {
      projected[key] = source[key];
    }
  }
  const invitation = invitationSummary(source);
  if (invitation) {
    projected.accountInvitation = invitation;
  }
  return projected;
}

export function createAdminRouter(options: AdminRouterOptions) {
  const router = Router();
  const auth = createAuthService();
  const orderMainApprovals = createOrderMainApprovalService(options.prisma);
  const email = options.email || createEmailService();
  const accountAccess = options.accountAccess ?? createAccountAccessService(options.prisma, { email });

  const AUDIT_EXPORT_WINDOW_MS =
    options.auditExportRateLimit && options.auditExportRateLimit.windowMs
      ? options.auditExportRateLimit.windowMs
      : 60_000;
  const AUDIT_EXPORT_MAX_PER_WINDOW =
    options.auditExportRateLimit && options.auditExportRateLimit.maxPerWindow
      ? options.auditExportRateLimit.maxPerWindow
      : 10;
  const AUDIT_EXPORT_MAX_KEYS =
    options.auditExportRateLimit && options.auditExportRateLimit.maxTrackedKeys
      ? options.auditExportRateLimit.maxTrackedKeys
      : 2_000;
  const auditExportLimiter = createSlidingWindowRateLimiter({
    windowMs: AUDIT_EXPORT_WINDOW_MS,
    maxPerWindow: AUDIT_EXPORT_MAX_PER_WINDOW,
    maxTrackedKeys: AUDIT_EXPORT_MAX_KEYS,
  });

  /**
   * 老板账号防线：管理员（非老板）不得修改、停用老板账号，也不得重置其密码或两步验证——
   * 否则可借「重置密码 → 用临时密码登录」接管老板账号，等同绕过 SuperAdmin 授予防线。
   */
  async function rejectIfSuperAdminTarget(req: Request, res: Response, userId: string): Promise<boolean> {
    const actor = (req as any).actor;
    let targetPlatformRole: string | null | undefined;
    try {
      const target = typeof options.prisma.userAccount?.findUnique === 'function'
        ? await options.prisma.userAccount.findUnique({ where: { id: userId }, select: { platformRole: true } })
        : null;
      targetPlatformRole = target?.platformRole;
    } catch {
      res.status(503).json({ ok: false, error: 'ROLE_CHECK_FAILED', message: '暂时无法核对目标账号的岗位，请稍后重试。' });
      return true;
    }
    if (targetPlatformRole === 'platform_admin' && actor?.platformRole !== 'platform_admin' && !actor?.platformOnly) {
      res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '平台管理员账号只能由平台管理员维护。' });
      return true;
    }
    if (actorIsOwner(req)) return false;
    const companyId = actorCompanyId(req);
    let links: any[] = [];
    try {
      links = await options.prisma.userRole.findMany({
        where: companyId ? { userId, role: { companyId } } : { userId },
        include: { role: true },
        orderBy: { id: 'asc' },
        take: ADMIN_SAFETY_QUERY_CAP + 1,
      });
    } catch {
      res.status(503).json({ ok: false, error: 'ROLE_CHECK_FAILED', message: '暂时无法核对目标账号的岗位，请稍后重试。' });
      return true;
    }
    if (links.length > ADMIN_SAFETY_QUERY_CAP) {
      res.status(503).json({ ok: false, error: 'ROLE_CHECK_FAILED', message: '目标账号岗位记录超出安全上限，请联系管理员核对。' });
      return true;
    }
    if (links.some(link => link.role && isSuperAdminRole(link.role))) {
      res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '老板账号只能由老板本人维护。' });
      return true;
    }
    return false;
  }

  /**
   * 事务内实时复核操作人的管理/老板资格及公司活跃状态，防 JWT 签发后至写库前期间被降权、停用或公司停用。
   * 使用 O(1) `userRole.findFirst` 在真实数据库事务内做精确鉴权（不与局部单测 target mock 冲突），
   * 返回实时 `isLiveOwner`，用于老板目标护栏与 SuperAdmin 授予判定。
   */
  async function assertLiveAdminOrOwnerInTx(
    tx: any,
    req: Request,
    companyId: string | null,
    opts?: { requireOwner?: boolean },
  ): Promise<{ isLiveOwner: boolean; isLivePlatformAdmin: boolean }> {
    const actor = (req as any).actor as {
      userId?: string;
      platformRole?: string | null;
      platformOnly?: boolean;
      credentialIssuedAt?: number;
      credentialVersion?: number;
      sessionId?: string;
      platformCompany?: { companyId?: string } | null;
    } | undefined;
    const actorId = typeof actor?.userId === 'string' ? actor.userId.trim() : '';
    const jwtPlatformAdmin = Boolean(actor?.platformRole === 'platform_admin' || actor?.platformOnly);
    if (!actorId) {
      if (!requireAuth) return { isLiveOwner: actorIsOwner(req), isLivePlatformAdmin: jwtPlatformAdmin };
      throw new RoleWriteRejectedError('登录会话已失效，请重新登录。', 401, 'UNAUTHORIZED');
    }
    const isPlatformCompanyActor = Boolean(companyId && actor?.platformCompany?.companyId === companyId);
    // 公司活跃状态即使在局部单测中也始终校验（companyRow.status 显式存在且非 active 即 409）。
    let companySettings: unknown = null;
    if (companyId && !isPlatformCompanyActor && !actor?.platformOnly && typeof tx.company?.findUnique === 'function') {
      const companyRow = await tx.company.findUnique({ where: { id: companyId }, select: { status: true, settings: true } });
      if (companyRow && companyRow.status !== undefined && companyRow.status !== 'active') {
        throw new RoleWriteRejectedError('公司已停用或不存在，无法执行管理操作。', 409, 'COMPANY_INACTIVE');
      }
      if (companyRow === null && typeof tx.userRole?.findFirst === 'function') {
        throw new RoleWriteRejectedError('公司已停用或不存在，无法执行管理操作。', 409, 'COMPANY_INACTIVE');
      }
      companySettings = companyRow?.settings ?? null;
    }
    // 真实 Prisma TransactionClient 恒具备 userRole.findFirst 与 userAccount.findUnique；
    // 局部单测未提供 userRole.findFirst 时保持兼容，不在 mock 目标表上误撞。
    if (typeof tx.userRole?.findFirst !== 'function' || typeof tx.userAccount?.findUnique !== 'function') {
      return { isLiveOwner: actorIsOwner(req), isLivePlatformAdmin: jwtPlatformAdmin };
    }
    const account = await tx.userAccount.findUnique({
      where: { id: actorId },
      select: { id: true, status: true, deletedAt: true, platformRole: true, metadata: true },
    });
    if (account === undefined) {
      return { isLiveOwner: actorIsOwner(req), isLivePlatformAdmin: jwtPlatformAdmin };
    }
    if (!account || account.deletedAt != null || account.status !== 'active') {
      throw new RoleWriteRejectedError('当前操作账号已停用或失效。', 403, 'FORBIDDEN');
    }
    if (
      (actor?.credentialIssuedAt !== undefined || actor?.credentialVersion !== undefined)
      && isTokenRevoked(account.metadata, actor.credentialIssuedAt, actor.credentialVersion)
    ) {
      throw new RoleWriteRejectedError('登录会话已失效，请重新登录。', 401, 'SESSION_REVOKED');
    }
    if (actor?.sessionId && typeof tx.authSessionRevocation?.findUnique === 'function') {
      const revoked = await isCurrentSessionRevoked(tx, actor as any);
      if (revoked) throw new RoleWriteRejectedError('当前设备登录已退出，请重新登录。', 401, 'SESSION_REVOKED');
    }
    const isLivePlatformAdmin = account.platformRole === 'platform_admin';
    if (isPlatformCompanyActor || actor?.platformOnly) {
      if (!isLivePlatformAdmin) {
        throw new RoleWriteRejectedError('平台管理员资格已变更，无权执行该操作。', 403, 'FORBIDDEN');
      }
      return { isLiveOwner: true, isLivePlatformAdmin: true };
    }
    if (companyId) {
      if (typeof tx.companyMember?.findUnique === 'function') {
        const mem = await tx.companyMember.findUnique({
          where: { companyId_userId: { companyId, userId: actorId } },
          select: { status: true },
        });
        if (mem !== undefined && (!mem || mem.status !== 'active')) {
          throw new RoleWriteRejectedError('当前操作人已不在本公司在职成员中。', 403, 'FORBIDDEN');
        }
      }
      const ownerLink = await tx.userRole.findFirst({
        where: {
          userId: actorId,
          role: {
            companyId,
            OR: [{ code: SYSTEM_ROLE_IDS.SUPER_ADMIN }, { id: `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${companyId}` }],
          },
        },
        select: { id: true },
      });
      const isLiveOwner = actorIsOwner(req) && Boolean(ownerLink);
      if (opts?.requireOwner && !isLiveOwner) {
        throw new RoleWriteRejectedError('总经理资格已变更，无权执行该操作。', 403, 'FORBIDDEN');
      }
      const isLiveAdmin = isLiveOwner
        || companyAdministratorIds(companySettings).includes(actorId)
        || Boolean(await tx.userRole.findFirst({
          where: {
            userId: actorId,
            role: {
              companyId,
              OR: [
                { code: { in: [SYSTEM_ROLE_IDS.SUPER_ADMIN, SYSTEM_ROLE_IDS.ADMIN] } },
                { id: { in: [`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${companyId}`, `${SYSTEM_ROLE_IDS.ADMIN}@${companyId}`] } },
                { permissions: { some: { permission: { scope: 'users:admin' } } } },
              ],
            },
          },
          select: { id: true },
        }));
      if (!isLiveAdmin) {
        throw new RoleWriteRejectedError('当前账号管理权限已变更，无权执行该操作。', 403, 'FORBIDDEN');
      }
      return { isLiveOwner, isLivePlatformAdmin };
    }
    const ownerLink = await tx.userRole.findFirst({
      where: {
        userId: actorId,
        role: {
          OR: [{ code: SYSTEM_ROLE_IDS.SUPER_ADMIN }, { id: SYSTEM_ROLE_IDS.SUPER_ADMIN }],
        },
      },
      select: { id: true },
    });
    const isLiveOwner = actorIsOwner(req) && Boolean(ownerLink);
    if (opts?.requireOwner && !isLiveOwner) {
      throw new RoleWriteRejectedError('总经理资格已变更，无权执行该操作。', 403, 'FORBIDDEN');
    }
    const isLiveAdmin = isLiveOwner
      || isLivePlatformAdmin
      || Boolean(await tx.userRole.findFirst({
        where: {
          userId: actorId,
          role: {
            OR: [
              { code: { in: [SYSTEM_ROLE_IDS.SUPER_ADMIN, SYSTEM_ROLE_IDS.ADMIN] } },
              { id: { in: [SYSTEM_ROLE_IDS.SUPER_ADMIN, SYSTEM_ROLE_IDS.ADMIN] } },
              { permissions: { some: { permission: { scope: 'users:admin' } } } },
            ],
          },
        },
        select: { id: true },
      }));
    if (!isLiveAdmin) {
      throw new RoleWriteRejectedError('当前账号管理权限已变更，无权执行该操作。', 403, 'FORBIDDEN');
    }
    return { isLiveOwner, isLivePlatformAdmin };
  }

  /** 事务内复核老板/平台管理员防线（防并发提权 TOCTOU 绕过事务外预检）。 */
  async function assertNotSuperAdminTargetInTx(
    tx: any,
    req: Request,
    userId: string,
    preloadedTarget?: { platformRole?: string | null } | null,
  ): Promise<{ isLiveOwner: boolean; isLivePlatformAdmin: boolean }> {
    const companyId = actorCompanyId(req);
    const { isLiveOwner, isLivePlatformAdmin } = await assertLiveAdminOrOwnerInTx(tx, req, companyId);
    const target = preloadedTarget !== undefined
      ? preloadedTarget
      : (typeof tx.userAccount?.findUnique === 'function'
        ? await tx.userAccount.findUnique({ where: { id: userId }, select: { platformRole: true } })
        : null);
    if (target?.platformRole === 'platform_admin' && !isLivePlatformAdmin) {
      throw new RoleWriteRejectedError('平台管理员账号只能由平台管理员维护。', 403, 'FORBIDDEN');
    }
    if (isLiveOwner) return { isLiveOwner, isLivePlatformAdmin };
    if (typeof tx.userRole?.findMany === 'function') {
      const links = await tx.userRole.findMany({
        where: companyId ? { userId, role: { companyId } } : { userId },
        include: { role: true },
        orderBy: { id: 'asc' },
        take: ADMIN_SAFETY_QUERY_CAP + 1,
      });
      if (Array.isArray(links) && links.length > ADMIN_SAFETY_QUERY_CAP) {
        throw new RoleWriteRejectedError('目标账号岗位记录超出安全上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
      }
      if (Array.isArray(links) && links.some((link: any) => link.role && isSuperAdminRole(link.role))) {
        throw new RoleWriteRejectedError('老板账号只能由老板本人维护。', 403, 'FORBIDDEN');
      }
    }
    return { isLiveOwner, isLivePlatformAdmin };
  }

  /** 取本公司角色；别家公司的角色一律当作不存在（404），不暴露其存在。 */
  async function roleInCompany(req: Request, roleId: string) {
    const companyId = actorCompanyId(req);
    const role = await options.prisma.role.findUnique({ where: { id: roleId } });
    if (!role) return null;
    if (companyId && role.companyId !== companyId) return null;
    return role;
  }

  /** 角色名在本公司内唯一（NFKC、剔除零宽字符、忽略大小写与空白/分隔符）；“老板/总经理”等保留名不可占用。返回冲突角色名。 */
  async function roleNameConflict(
    name: string,
    exceptId?: string,
    companyId?: string | null,
    client: Pick<PrismaClient, 'role'> = options.prisma,
  ): Promise<string | null> {
    const key = normalizeRoleCompareKey(name);
    if (SUPER_ADMIN_ROLE_KEYS.has(key)) return name;
    const roles = await client.role.findMany({
      where: companyId ? { companyId } : {},
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
      take: ADMIN_ROLE_TAKE_LIMIT + 1,
    });
    if (roles.length > ADMIN_ROLE_TAKE_LIMIT) {
      throw new RoleWriteRejectedError('岗位数量超出安全核验上限，请联系平台管理员核对。', 503, 'SERVICE_UNAVAILABLE');
    }
    return roles.find(r => r.id !== exceptId && normalizeRoleCompareKey(r.name) === key)?.name ?? null;
  }

  const requireAuth = options.requireAuth ?? true;
  const apiKeys = options.apiKeys ?? new Set<string>();

  /** 当前会话所属公司；历史令牌没有公司上下文时返回 null（保持原有全局行为）。 */
  function actorCompanyId(req: Request): string | null {
    const actor = (req as any).actor;
    if (actor?.platformOnly === true) return null;
    if (actor?.companyId === null) return null;
    if (typeof actor?.companyId === 'string' && actor.companyId.trim()) return actor.companyId.trim();
    // 平台人员进入公司后台：按所进入的公司收窄（正常令牌里 companyId 已等于它，这里防御缺省）。
    const entered = actor?.platformCompany?.companyId;
    return typeof entered === 'string' && entered.trim() ? entered.trim() : null;
  }

  /** 统一写入后台审计日志，自动归属当前会话公司（可显式传入 companyId 覆盖）。 */
  async function createAdminAuditLog(
    client: Pick<PrismaClient, 'auditLog'> | { auditLog: { create: (args: any) => Promise<any> } },
    req: Request,
    data: {
      actorId?: string;
      action: string;
      targetType: string;
      targetId: string;
      companyId?: string | null;
      detail?: Record<string, unknown>;
      ip?: string;
    },
  ) {
    const actor = (req as any).actor;
    const rawActorId = data.actorId || actor?.userId || 'system';
    const actorLookupClient = typeof (client as any)?.userAccount?.count === 'function'
      ? { userAccount: { count: (client as any).userAccount.count.bind((client as any).userAccount) } }
      : undefined;
    const resolvedActor = await resolveAuditActorId(actorLookupClient, rawActorId);
    const rawResolvedCompanyId = data.companyId !== undefined ? data.companyId : actorCompanyId(req);
    const resolvedCompanyId = typeof rawResolvedCompanyId === 'string' ? (rawResolvedCompanyId.trim() || null) : rawResolvedCompanyId;
    const resolvedIp = data.ip !== undefined ? data.ip : req.ip;
    const mergedDetail = resolvedActor.unknownClaim
      ? { ...(data.detail ?? {}), rawActorId: resolvedActor.unknownClaim, unknownActorClaim: resolvedActor.unknownClaim }
      : data.detail;
    return client.auditLog.create({
      data: {
        id: auditId(),
        actorId: resolvedActor.actorId,
        action: data.action,
        targetType: data.targetType,
        targetId: data.targetId,
        ...(resolvedCompanyId ? { companyId: resolvedCompanyId } : {}),
        ...(mergedDetail !== undefined ? { detail: mergedDetail } : {}),
        ...(resolvedIp !== undefined ? { ip: resolvedIp } : {}),
      },
    });
  }

  // 统一认证守卫：JWT（走 jwt.verify 验签）优先，API-Key 次之
  router.use(createModuleAuthGuard({ requireAuth, apiKeys }));

  // 纵深防御：未选公司的平台会话（platformOnly）或空白公司上下文即使绕过 tenantSurfaceGuard 独立挂载，也禁止访问任何后台接口。
  router.use((req: Request, res: Response, next) => {
    const actor = (req as any).actor;
    if ((req as any).authSource === 'api-key' || actor?.actorKind === 'agent') {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '后台管理接口仅允许本人登录会话操作。' });
    }
    if (actor?.platformOnly === true) {
      return res.status(403).json({ ok: false, error: 'COMPANY_SELECTION_REQUIRED', message: '请先选择公司再管理账号。' });
    }
    const invalidCompanyType = actor?.companyId !== undefined && actor?.companyId !== null && typeof actor?.companyId !== 'string';
    const blankCompany = typeof actor?.companyId === 'string' && !actor.companyId.trim();
    const hasPlatformCompany = actor?.platformCompany !== undefined && actor?.platformCompany !== null;
    const enteredCompany = typeof actor?.platformCompany?.companyId === 'string' ? actor.platformCompany.companyId.trim() : '';
    const invalidEntered = hasPlatformCompany && !enteredCompany;
    const splitOrMismatch = hasPlatformCompany && (
      actor?.companyId === null
      || (typeof actor?.companyId === 'string' && actor.companyId.trim() !== enteredCompany)
    );
    if (invalidCompanyType || blankCompany || invalidEntered || splitOrMismatch) {
      return res.status(403).json({ ok: false, error: 'COMPANY_SELECTION_REQUIRED', message: '公司上下文无效，请重新选择公司。' });
    }
    return next();
  });

  // 所有 admin 路由要求 users:admin 权限点（原 owner/admin 角色组；写类 scope，API-Key 不足以通过；
  // API-Key 即使通过 moduleGuard 也会因无 actor 在此处被挡 → 401）
  // 2026-11：后台只读账号列表按 users:read 判定，便于给 HR 只读权限；其余后台接口仍要求 users:admin。
  // 审计日志导出在后台管理权之上另须 audit:export（有后台管理权不等于能导出）。
  const READ_ONLY_ADMIN_PATHS = new Set(['/users']);
  if (requireAuth) {
    router.use((req: Request, res: Response, next) => {
      const path = normalizeGuardPath(req.path);
      if (req.method === 'GET' && READ_ONLY_ADMIN_PATHS.has(path)) return requirePermission(['users:read', 'users:admin'])(req, res, next);
      // 审计日志导出是后台管理动作，须同时持有 users:admin 与 audit:export（只持 audit:export 不能绕过后台管理权）。
      if (req.method === 'GET' && path === '/audit-logs/export') return requirePermission('users:admin')(req, res, () => requirePermission('audit:export')(req, res, next));
      // 知识库访问控制（全库 ACL）的写入另须知识库管理权 knowledge:admin（2026-11 补判定点）。
      if (req.method !== 'GET' && /^\/knowledge-acl(?:\/|$)/.test(path)) return requirePermission('users:admin')(req, res, () => requirePermission('knowledge:admin')(req, res, next));
      return requirePermission('users:admin')(req, res, next);
    });
  }

  // 纵深防御：以下旧接口底层表无 companyId，未支持公司隔离；即使绕过 tenantSurfaceGuard 也在此直接拒绝公司会话。
  router.use((req: Request, res: Response, next) => {
    if (LEGACY_UNSCOPED_ADMIN_RE.test(normalizeGuardPath(req.path)) && actorCompanyId(req)) {
      return res.status(403).json({
        ok: false,
        error: 'TENANT_ROUTE_UNAVAILABLE',
        message: '此旧接口尚未支持公司隔离，请使用公司业务页面。',
      });
    }
    return next();
  });

  /**
   * 公司边界：/users/:id 下的所有操作只允许本公司成员。
   * - 公司会话下，未归属本公司或尚无公司成员关系的账号一律按不存在处理（404），不暴露其存在；
   * - 平台未选公司会话（platformOnly）已在上方 router 全局中间件统一拒绝（403 COMPANY_SELECTION_REQUIRED）；
   * - 仅非 platformOnly 且无 companyId 的传统单租户/平台运维独立挂载会话保留原放行语义。
   */
  const ADMIN_SAFETY_QUERY_CAP = 200;
  const ADMIN_ROLE_QUERY_CAP = 500;
  const ADMIN_CHUNK_SIZE = 200;

  async function findManyChunkedIn<T>(
    ids: readonly string[],
    fetchChunk: (chunk: string[], take: number) => Promise<T[]>,
    cap: number,
    overflowMessage: string,
  ): Promise<T[]> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return [];
    const out: T[] = [];
    for (let i = 0; i < unique.length; i += ADMIN_CHUNK_SIZE) {
      const chunk = unique.slice(i, i + ADMIN_CHUNK_SIZE);
      const remaining = cap - out.length;
      const rows = await fetchChunk(chunk, remaining + 1);
      if (rows.length > remaining) {
        throw new RoleWriteRejectedError(overflowMessage, 503, 'SERVICE_UNAVAILABLE');
      }
      out.push(...rows);
    }
    return out;
  }

  /**
   * 在持有 Company/Role 行锁的事务内二次核验操作人仍为活跃总经理（或已进司的活跃平台管理员），
   * 杜绝 JWT 签发后至写库前期间被降权、停用、移出公司或撤销会话产生的 TOCTOU 竞态。
   */
  async function assertLiveOwnerInTx(tx: any, req: Request, companyId: string | null): Promise<void> {
    const actor = (req as any).actor as {
      userId?: string;
      credentialIssuedAt?: number;
      credentialVersion?: number;
      sessionId?: string;
      platformCompany?: { companyId?: string } | null;
    } | undefined;
    const actorId = typeof actor?.userId === 'string' ? actor.userId.trim() : '';
    if (!actorId) throw new RoleWriteRejectedError('登录会话已失效，请重新登录。', 401, 'UNAUTHORIZED');
    if (typeof tx.userAccount?.findUnique !== 'function') return;
    const account = await tx.userAccount.findUnique({
      where: { id: actorId },
      select: { id: true, status: true, deletedAt: true, platformRole: true, metadata: true },
    });
    if (!account || account.deletedAt != null || account.status !== 'active') {
      throw new RoleWriteRejectedError('当前操作账号已停用或失效。', 403, 'FORBIDDEN');
    }
    if (
      (actor?.credentialIssuedAt !== undefined || actor?.credentialVersion !== undefined)
      && isTokenRevoked(account.metadata, actor.credentialIssuedAt, actor.credentialVersion)
    ) {
      throw new RoleWriteRejectedError('登录会话已失效，请重新登录。', 401, 'SESSION_REVOKED');
    }
    if (actor?.sessionId && typeof tx.authSessionRevocation?.findUnique === 'function') {
      const revoked = await isCurrentSessionRevoked(tx, actor as any);
      if (revoked) throw new RoleWriteRejectedError('当前设备登录已退出，请重新登录。', 401, 'SESSION_REVOKED');
    }
    const isPlatformCompanyActor = Boolean(companyId && actor?.platformCompany?.companyId === companyId);
    if (isPlatformCompanyActor) {
      if (account.platformRole !== 'platform_admin') {
        throw new RoleWriteRejectedError('平台管理员资格已变更，无权执行该操作。', 403, 'FORBIDDEN');
      }
      return;
    }
    if (companyId) {
      if (typeof tx.company?.findUnique === 'function') {
        const companyRow = await tx.company.findUnique({ where: { id: companyId }, select: { status: true } });
        if (companyRow && companyRow.status !== undefined && companyRow.status !== 'active') {
          throw new RoleWriteRejectedError('公司已停用或不存在，无法执行管理操作。', 409, 'COMPANY_INACTIVE');
        }
        if (companyRow === null && typeof tx.userRole?.findFirst === 'function') {
          throw new RoleWriteRejectedError('公司已停用或不存在，无法执行管理操作。', 409, 'COMPANY_INACTIVE');
        }
      }
      if (typeof tx.companyMember?.findUnique === 'function') {
        const mem = await tx.companyMember.findUnique({
          where: { companyId_userId: { companyId, userId: actorId } },
          select: { status: true },
        });
        if (!mem || mem.status !== 'active') {
          throw new RoleWriteRejectedError('当前操作人已不在本公司在职成员中。', 403, 'FORBIDDEN');
        }
      }
      if (typeof tx.userRole?.findMany === 'function') {
        const actorRoles = await tx.userRole.findMany({
          where: { userId: actorId, role: { companyId } },
          include: { role: true },
          orderBy: { id: 'asc' },
          take: ADMIN_SAFETY_QUERY_CAP + 1,
        });
        if (actorRoles.length > ADMIN_SAFETY_QUERY_CAP) {
          throw new RoleWriteRejectedError('操作人岗位记录超出安全上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
        }
        const stillOwner = actorRoles.some((ur: any) => ur.role ? isSuperAdminRole(ur.role) : systemRoleCode(ur.roleId) === SYSTEM_ROLE_IDS.SUPER_ADMIN);
        if (!stillOwner) {
          throw new RoleWriteRejectedError('总经理资格已变更，无权执行该操作。', 403, 'FORBIDDEN');
        }
      }
    } else if (typeof tx.userRole?.findMany === 'function') {
      const actorRoles = await tx.userRole.findMany({
        where: { userId: actorId },
        include: { role: true },
        orderBy: { id: 'asc' },
        take: ADMIN_SAFETY_QUERY_CAP + 1,
      });
      if (actorRoles.length > ADMIN_SAFETY_QUERY_CAP) {
        throw new RoleWriteRejectedError('操作人岗位记录超出安全上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
      }
      const stillOwner = actorRoles.some((ur: any) => ur.role ? isSuperAdminRole(ur.role) : systemRoleCode(ur.roleId) === SYSTEM_ROLE_IDS.SUPER_ADMIN);
      if (!stillOwner) {
        throw new RoleWriteRejectedError('总经理资格已变更，无权执行该操作。', 403, 'FORBIDDEN');
      }
    }
  }

  router.use('/users/:id', async (req: Request, res: Response, next) => {
    try {
      const companyId = actorCompanyId(req);
      if (!companyId) return next();
      const companyMember = (options.prisma as { companyMember?: { findMany?: unknown } }).companyMember;
      if (typeof companyMember?.findMany !== 'function') return next();
      const links = await options.prisma.companyMember.findMany({
        where: { userId: req.params.id, status: { in: ['active', 'pending', 'suspended'] } },
        select: { companyId: true },
        orderBy: { id: 'asc' },
        take: ADMIN_SAFETY_QUERY_CAP + 1,
      });
      if (links.length > ADMIN_SAFETY_QUERY_CAP) {
        return res.status(503).json({ ok: false, error: 'COMPANY_CHECK_FAILED', message: '账号所属公司记录超出安全上限，请联系平台管理员核对。' });
      }
      if (!links.length) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '账号不存在。' });
      if (!links.some((link) => link.companyId === companyId)) {
        return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '账号不存在。' });
      }
      const subPath = normalizeGuardPath(req.path);
      const restoreCompanyAccess = req.method === 'PATCH' && subPath === '/' && req.body?.status === 'active' && Object.keys(req.body).length === 1;
      const isPlatformCompanyActor = Boolean((req as any).actor?.platformCompany?.companyId === companyId);
      if (links.length > 1 && !isPlatformCompanyActor && req.method !== 'GET' && !subPath.endsWith('/roles') && !subPath.endsWith('/disable-account') && !restoreCompanyAccess) return res.status(403).json({ ok: false, error: 'PLATFORM_ACCOUNT_REQUIRED', message: '跨公司账号的身份资料由本人或平台管理员维护。' });
      return next();
    } catch {
      return res.status(503).json({ ok: false, error: 'COMPANY_CHECK_FAILED', message: '暂时无法核对该账号所属公司，请稍后重试。' });
    }
  });

  // Explicit main-order approval authorities; never infer fabric/garment scope
  // from the shared sales-manager role or the generic department-head fallback.
  // 公司会话只读写本公司的授权（候选人为本公司在职成员）；无公司会话保持历史全局配置。
  router.get('/order-approval-authorities', withRouteErrorGuard(async (req, res) => {
    res.json({ ok: true, ...(await orderMainApprovals.listAuthorityConfig(actorCompanyId(req))) });
  }));
  router.put('/order-approval-authorities/:businessLine', withRouteErrorGuard(async (req, res) => {
    const businessLine = req.params.businessLine;
    if (businessLine !== 'fabric' && businessLine !== 'garment') return res.status(400).json({ ok: false, error: 'INVALID_BUSINESS_LINE', message: 'businessLine 须为 fabric 或 garment。' });
    const userIds = req.body?.userIds;
    if (!Array.isArray(userIds) || userIds.length > 200 || userIds.some((id: unknown) => typeof id !== 'string' || !id.trim())) return res.status(400).json({ ok: false, error: 'INVALID_USER_IDS', message: 'userIds 必须是长度不超过 200 的账号 ID 数组。' });
    const actorId = (req as any).actor?.userId;
    if (!actorId) return res.status(401).json({ ok: false, error: 'AUTH_REQUIRED', message: '需要管理员登录。' });
    const assignments = await orderMainApprovals.replaceAuthorityConfig({ businessLine, userIds, actorId, companyId: actorCompanyId(req) });
    res.json({ ok: true, businessLine, assignments });
  }));

  // ---- Users ----
  router.get('/users', withRouteErrorGuard(async (req: Request, res: Response) => {
    const pagination = parseListPagination(req.query as Record<string, unknown>, ADMIN_USER_DEFAULT_TAKE, ADMIN_USER_MAX_TAKE);
    if (!pagination.ok) {
      const { message } = pagination;
      return res.status(400).json({ ok: false, error: 'INVALID_PAGINATION', message });
    }
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const companyId = actorCompanyId(req);
    const baseWhere: any = status && !companyId ? { status } : { OR: [{ deletedAt: null }, { status: 'disabled' }] };
    // 下推 id 与状态过滤到 SQL，确保 ?status= 与 take/skip 分页组合不漏行。
    // 公司会话下成员 suspended 对外映射为 disabled，按等效状态下推。
    const whereClauses: any[] = [baseWhere, { id: { not: 'system' } }];
    if (companyId) {
      whereClauses.push({ companyMembers: { some: { companyId, status: { in: ['active', 'pending', 'suspended'] } } } });
      if (status === 'disabled') {
        whereClauses.push({
          OR: [
            { companyMembers: { some: { companyId, status: 'suspended' } } },
            { status: 'disabled' },
          ],
        });
      } else if (status) {
        whereClauses.push({
          AND: [
            { status },
            { companyMembers: { some: { companyId, status: { in: ['active', 'pending'] } } } },
          ],
        });
      }
    }
    const where: any = { AND: whereClauses };
    const usersRaw = await options.prisma.userAccount.findMany({
      where,
      include: { roles: { ...(companyId ? { where: { role: { companyId } } } : {}), orderBy: { id: 'asc' }, take: 100, include: { role: true, department: true } }, primaryDepartment: true, _count: { select: { companyMembers: { where: { status: { in: ['active', 'pending', 'suspended'] } } } } }, ...(companyId ? { companyMembers: { where: { companyId }, select: { status: true } } } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: pagination.take + 1,
      ...(pagination.skip !== undefined ? { skip: pagination.skip } : {}),
    });
    const paged = slicePaginatedRows(usersRaw, pagination.take, pagination.skip);
    // 已抹除过滤保留内存兜底：Prisma 5.10 在 PostgreSQL 上对缺失 JSON key 的
    // NOT { metadata: { path: ['erased'], equals: true } } 会触发 SQL 三值 NULL 陷阱并误删 {} 正常账号。
    // 公司会话下已抹除账号的 companyMember.status 已置 left（已在 SQL 排除）；非公司非 disabled 状态过滤同样已在 SQL 排除。
    const users = paged.items.filter(u => {
      const metadata = (u.metadata || {}) as any;
      return u.id !== 'system' && !metadata.erased && metadata.deletionMode !== 'erase-personal-data';
    });
    // 部门选项随用户列表下发（与 knowledge-acl 返回 departments 同一模式），
    // 前端用户表单的部门字段用下拉选择，杜绝手填原始 ID。
    // parentId 一并下发：前端下拉按树序展开 + 层级缩进渲染（根/支线可辨）。
    const departments = await options.prisma.department.findMany({
      where: { status: 'active', ...(companyId ? { companyId } : {}) },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, parentId: true, headId: true, updatedAt: true },
      take: ADMIN_DEPARTMENT_TAKE_LIMIT + 1,
    });
    if (departments.length > ADMIN_DEPARTMENT_TAKE_LIMIT) {
      return res.status(503).json({ ok: false, error: 'CONFIG_LIMIT_EXCEEDED', message: '部门数量超出安全读取上限，请联系平台管理员核对。' });
    }
    const capabilities = { canAppointInitialGeneralManager: !!companyId &&
      await initialGeneralManagerEligibility(options.prisma, companyId, extractActorFromRequest(req)!.userId) === 'allowed' };
    res.json({ ok: true, departments, capabilities, hasMore: paged.hasMore, pagination: paged.pagination, users: users.map(u => ({
      id: u.id,
      displayName: u.displayName,
      email: u.email,
      avatarUrl: (u as any).avatarUrl || null,
      identityEditable: !companyId || !!extractActorFromRequest(req)?.platformCompany || (u._count?.companyMembers ?? 2) <= 1,
      status: companyId && (u as any).companyMembers?.[0]?.status === 'suspended' ? 'disabled' : u.status,
      roles: u.roles.map(ur => ur.role.name),
      roleIds: u.roles.map(ur => ur.roleId),
      departmentId: companyId ? u.roles[0]?.departmentId ?? null : u.primaryDeptId,
      department: companyId ? (u.roles[0] as any)?.department?.name ?? null : u.primaryDepartment?.name || null,
      metadata: publicAccountMetadata(u.metadata),
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    })).filter(u => !status || u.status === status) });
  }));

  router.post('/users', withRouteErrorGuard(async (req: Request, res: Response) => {
    const { roles, departmentId, appointInitialGeneralManager } = req.body || {};
    const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const deliveryMode = req.body?.deliveryMode ?? 'password';
    if (deliveryMode !== 'password' && deliveryMode !== 'invite') return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', field: 'deliveryMode', message: '请选择账号开通方式。' });
    if (!displayName) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', field: 'displayName', message: '请填写姓名。' });
    if (displayName.length > MAX_DISPLAY_NAME_LENGTH) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', field: 'displayName', message: '姓名不超过 120 个字。' });
    if (!email) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', field: 'email', message: '请填写登录邮箱。' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return res.status(400).json({ ok: false, error: 'INVALID_EMAIL', field: 'email', message: '登录邮箱格式不正确。' });
    // 邀请方式由员工经邮件链接自设密码；账号先持有不外泄的随机密码，不能用于登录。
    const password = deliveryMode === 'invite' ? `Aa0${crypto.randomBytes(32).toString('base64url')}` : req.body?.password;
    if (!password) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', field: 'password', message: '请设置初始密码，或改用邀请邮件。' });
    const weak = deliveryMode === 'invite' ? null : passwordProblem(password);
    if (weak) return res.status(400).json({ ok: false, error: 'WEAK_PASSWORD', field: 'password', message: weak });
    const companyId = actorCompanyId(req);
    if (!isValidDepartmentIdParam(departmentId)) {
      return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '请选择有效部门。' });
    }
    const normalizedDeptId = typeof departmentId === 'string' ? departmentId.trim() : null;
    if (!companyId && !(await departmentExists(options.prisma, normalizedDeptId, companyId))) {
      return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '部门不存在或已停用。' });
    }
    const existing =
      (await options.prisma.userAccount.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })) ??
      (await options.prisma.userAccount.findFirst({ where: { email } }));
    if (appointInitialGeneralManager === true && existing) return res.status(409).json({ ok: false, error: 'ACCOUNT_EXISTS', message: '请为首位总经理新建独立账号。' });
    if (existing?.platformRole) return res.status(403).json({ ok: false, error: 'PLATFORM_IDENTITY_ONLY', message: '平台人员不能作为公司账号使用。' });
    if (existing && existing.status !== 'disabled' && existing.deletedAt === null) {
      return res.status(409).json({ ok: false, error: 'DUPLICATE', field: 'email', message: existing.status === 'pending' ? '该邮箱已有待审批的注册申请，请在账号列表中审批。' : '该邮箱已被在用账号使用，请换一个邮箱。' });
    }
    let requestedRoles: string[] = [];
    if (roles !== undefined && roles !== null) {
      if (Array.isArray(roles)) {
        if (roles.length > MAX_USER_ROLES || roles.some((r: unknown) => typeof r !== 'string' || !r.trim())) {
          return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '请选择有效岗位。' });
        }
        requestedRoles = [...new Set(roles.map((r: string) => r.trim()))];
      } else if (typeof roles === 'string') {
        if (!roles.trim()) {
          return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '请选择有效岗位。' });
        }
        requestedRoles = [roles.trim()];
      } else {
        return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '请选择有效岗位。' });
      }
    }
    if (companyId && requestedRoles.length > 1) return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '每个账号只设一个岗位。' });
    const resolvedRoles: Array<{ id: string; code?: string | null }> = [];
    for (const roleNameOrId of requestedRoles) {
        const role = companyId ? await roleInCompany(req, roleNameOrId) : await resolveRoleByNameOrId(options.prisma, roleNameOrId);
        if (!role) {
          return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '岗位不存在。' });
        }
        // 公司管理员只能授予本公司角色，避免把别家公司的角色或全局模板挂到本公司成员上。
        if (companyId && (role as any).companyId !== companyId) {
          return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '只能授予本公司岗位。' });
        }
        if (isSuperAdminRole(role) && !actorIsOwner(req) && appointInitialGeneralManager !== true) {
          return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '总经理岗位只能由总经理授予。' });
        }
        resolvedRoles.push(role);
      }

    const TOP_LEVEL_CREATE_ROLES = new Set<string>([
      SYSTEM_ROLE_IDS.SUPER_ADMIN,
      SYSTEM_ROLE_IDS.ADMIN,
      SYSTEM_ROLE_IDS.FINANCE,
      SYSTEM_ROLE_IDS.QC,
      SYSTEM_ROLE_IDS.LOGISTICS,
    ]);
    const topLevelCreate = resolvedRoles.length > 0
      && resolvedRoles.every(role => TOP_LEVEL_CREATE_ROLES.has(role.code || systemRoleCode(role.id)));
    let effectiveDeptId: string | null = normalizedDeptId;
    if (companyId) {
      if (effectiveDeptId) {
        if (typeof options.prisma.department?.findFirst === 'function') {
          const activeSubDept = await options.prisma.department.findFirst({
            where: { id: effectiveDeptId, companyId, status: 'active', parentId: { not: null } },
            select: { id: true },
          });
          if (!activeSubDept) {
            const isRootDept = topLevelCreate && Boolean(await options.prisma.department.findFirst({
              where: { id: effectiveDeptId, companyId, status: 'active', parentId: null },
              select: { id: true },
            }));
            if (!isRootDept) {
              return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '部门不存在或已停用。' });
            }
            effectiveDeptId = null;
          }
        } else if (!(await departmentExists(options.prisma, effectiveDeptId, companyId))) {
          return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '部门不存在或已停用。' });
        }
      } else if (resolvedRoles.length > 0 && !topLevelCreate) {
        return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '请选择本公司部门。' });
      }
    }

    const passwordHash = await auth.hashPassword(password);

    const initialAppointment = appointInitialGeneralManager === true;
    if (initialAppointment && (!companyId || resolvedRoles.length !== 1 || systemRoleCode(resolvedRoles[0].id) !== SYSTEM_ROLE_IDS.SUPER_ADMIN)) return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '首位总经理须选择总经理岗位。' });

    // 管理员知道初始密码；邀请账号尚无本人密码。两种方式都须本人设好密码后才能使用业务。
    const firstLogin = { forceChangePassword: true, forceChangeReason: deliveryMode === 'invite' ? 'invite' : 'initial' };
    let user: any;
    try {
      user = await options.prisma.$transaction(async tx => {
        let lockedCompany: any = null;
        let currentExisting: any = null;
        if (companyId) {
          if (typeof (tx as any).$queryRaw === 'function') {
            // 使用 FOR NO KEY UPDATE 串行化席位与首位总经理校验，避免与 AuditLog 等外键 FOR KEY SHARE 产生 AB-BA 40P01 死锁。
            await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
          }
          if (resolvedRoles.length > 0 && typeof tx.role?.findMany === 'function') {
            const txRoles = await findManyChunkedIn(
              resolvedRoles.map(r => r.id),
              (chunk, take) => tx.role.findMany({ where: { id: { in: chunk }, companyId }, select: { id: true }, orderBy: { id: 'asc' }, take }),
              ADMIN_ROLE_QUERY_CAP,
              '岗位校验数据超出安全上限，请稍后重试。',
            );
            if (txRoles.length !== resolvedRoles.length) {
              throw new RoleWriteRejectedError('岗位不存在。', 400, 'INVALID_ROLE');
            }
          }
          if (effectiveDeptId && typeof tx.department?.findFirst === 'function') {
            const txDept = await tx.department.findFirst({
              where: { id: effectiveDeptId, companyId, status: 'active', parentId: { not: null } },
              select: { id: true },
            });
            if (!txDept) {
              throw new RoleWriteRejectedError('部门不存在或已停用。', 400, 'INVALID_DEPARTMENT');
            }
          }
          if (initialAppointment) {
            const eligibility = await initialGeneralManagerEligibility(tx, companyId, extractActorFromRequest(req)!.userId);
            if (eligibility !== 'allowed') throw new RoleWriteRejectedError(eligibility === 'configured' ? '公司已配置过总经理，请由总经理或平台管理员办理。' : '只有本公司管理员可以指定首位总经理。', eligibility === 'configured' ? 409 : 403, eligibility === 'configured' ? 'GENERAL_MANAGER_CONFIGURED' : 'FORBIDDEN');
          }
        }
        const normalizedEmailLock = String(email || '').trim().toLowerCase();
        let createLiveOwner = actorIsOwner(req);
        if (!existing) {
          if (normalizedEmailLock && typeof (tx as any).$queryRaw === 'function') {
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${normalizedEmailLock}, 91))`;
          }
          if (normalizedEmailLock && typeof tx.userAccount?.findFirst === 'function') {
            const concurrentExisting = await tx.userAccount.findFirst({
              where: { email: { equals: normalizedEmailLock, mode: 'insensitive' } },
              select: { id: true, status: true },
            });
            if (concurrentExisting) {
              throw new RoleWriteRejectedError(
                concurrentExisting.status === 'pending' ? '该邮箱已有待审批的注册申请，请在账号列表中审批。' : '该邮箱已被在用账号使用，请换一个邮箱。',
                409,
                'DUPLICATE',
              );
            }
          }
          const liveAuth = await assertLiveAdminOrOwnerInTx(tx, req, companyId);
          createLiveOwner = liveAuth.isLiveOwner;
        }
        if (existing) {
          // 固定全局锁序：Company -> Department -> Team -> advisory_lock(email, 91) -> UserAccount，避免重激活清理治理指针与 HR/组织编辑并发触发 AB-BA 死锁。
          if (typeof (tx as any).$queryRaw === 'function') {
            if (typeof tx.department?.updateMany === 'function') {
              if (companyId) {
                await tx.$queryRaw`SELECT "id" FROM "Department" WHERE "headId" = ${existing.id} AND "companyId" = ${companyId}::uuid ORDER BY "id" ASC FOR NO KEY UPDATE`;
              } else {
                await tx.$queryRaw`SELECT "id" FROM "Department" WHERE "headId" = ${existing.id} ORDER BY "id" ASC FOR NO KEY UPDATE`;
              }
            }
            if (typeof tx.team?.updateMany === 'function') {
              if (companyId) {
                await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "leaderId" = ${existing.id} AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${companyId}::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE`;
              } else {
                await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "leaderId" = ${existing.id} ORDER BY "id" ASC FOR NO KEY UPDATE`;
              }
            }
            if (normalizedEmailLock) {
              await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${normalizedEmailLock}, 91))`;
            }
            await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${existing.id} FOR NO KEY UPDATE`;
          }
          currentExisting = typeof tx.userAccount?.findUnique === 'function'
            ? await tx.userAccount.findUnique({ where: { id: existing.id } })
            : existing;
          if (!currentExisting) {
            throw new RoleWriteRejectedError('该邮箱对应的账号状态已变化，请重试。', 409, 'DUPLICATE');
          }
          const liveAuth = await assertNotSuperAdminTargetInTx(tx, req, currentExisting.id, currentExisting);
          createLiveOwner = liveAuth.isLiveOwner;
          if (
            normalizedEmailLock &&
            typeof currentExisting.email === 'string' &&
            currentExisting.email.trim().length > 0 &&
            currentExisting.email.trim().toLowerCase() !== normalizedEmailLock
          ) {
            throw new RoleWriteRejectedError('该邮箱对应的账号状态已变化，请重试。', 409, 'DUPLICATE');
          }
          if (normalizedEmailLock && typeof tx.userAccount?.findFirst === 'function') {
            const otherSameEmail = await tx.userAccount.findFirst({
              where: { email: { equals: normalizedEmailLock, mode: 'insensitive' }, id: { not: currentExisting.id } },
              select: { id: true },
            });
            if (otherSameEmail && otherSameEmail.id && otherSameEmail.id !== currentExisting.id) {
              throw new RoleWriteRejectedError('该邮箱已被其他账号使用，请换一个邮箱。', 409, 'DUPLICATE');
            }
          }
          if (currentExisting.platformRole) {
            throw new RoleWriteRejectedError('平台人员不能作为公司账号使用。', 403, 'PLATFORM_IDENTITY_ONLY');
          }
          if (currentExisting.status !== 'disabled' && currentExisting.deletedAt === null) {
            throw new RoleWriteRejectedError(
              currentExisting.status === 'pending' ? '该邮箱已有待审批的注册申请，请在账号列表中审批。' : '该邮箱已被在用账号使用，请换一个邮箱。',
              409,
              'DUPLICATE',
            );
          }
        }
        if (!initialAppointment && resolvedRoles.some(r => isSuperAdminRole(r)) && !createLiveOwner) {
          throw new RoleWriteRejectedError('总经理岗位只能由总经理授予。', 403, 'FORBIDDEN');
        }
        if (companyId) {
          if (existing) {
            // 严禁跨租户重激活劫持：仅当该账号唯一归属于本公司、且从未拥有其他公司成员关系或跨公司/全局角色时，才允许在本公司内重激活。
            const memberships = await tx.companyMember.findMany({
              where: { userId: currentExisting.id },
              select: { companyId: true, status: true },
              orderBy: { id: 'asc' },
              take: ADMIN_SAFETY_QUERY_CAP + 1,
            });
            if (memberships.length > ADMIN_SAFETY_QUERY_CAP) {
              throw new RoleWriteRejectedError('账号公司成员记录超出安全上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
            }
            const existingRoles = await tx.userRole.findMany({
              where: { userId: currentExisting.id },
              include: { role: true },
              orderBy: { id: 'asc' },
              take: ADMIN_SAFETY_QUERY_CAP + 1,
            });
            if (existingRoles.length > ADMIN_SAFETY_QUERY_CAP) {
              throw new RoleWriteRejectedError('账号现有岗位记录超出安全上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
            }
            const exclusivelyCurrentCompany =
              memberships.length > 0 &&
              memberships.every(m => m.companyId === companyId && m.status === 'suspended') &&
              existingRoles.every(ur => ur.role && ur.role.companyId === companyId);
            if (!exclusivelyCurrentCompany) {
              throw new RoleWriteRejectedError('该邮箱已被其他账号使用，请换一个邮箱。', 409, 'CROSS_TENANT_ACCOUNT_CONFLICT');
            }
            const existingMeta = currentExisting.metadata && typeof currentExisting.metadata === 'object'
              ? currentExisting.metadata as Record<string, unknown>
              : {};
            if (currentExisting.deletedAt !== null || existingMeta.erased === true) {
              throw new RoleWriteRejectedError('该账号已注销或删除，无法由公司管理员重新启用。', 409, 'ACCOUNT_UNAVAILABLE');
            }
            if (existingMeta.disabledByPlatform === true) {
              throw new RoleWriteRejectedError('该账号已被平台全局停用，无法由公司管理员重新启用。', 409, 'ACCOUNT_UNAVAILABLE');
            }
            if (!createLiveOwner && existingRoles.some(ur => ur.role && isSuperAdminRole(ur.role))) {
              throw new RoleWriteRejectedError('老板账号只能由老板本人维护。', 403, 'FORBIDDEN');
            }
            // 与 companyAccountLifecycle 对齐：已停职/离职/解雇的员工档案须经 HR 复职流程，禁止经新建账号接口绕过复职门禁。
            if (typeof tx.employeeProfile?.findFirst === 'function') {
              const profile = await tx.employeeProfile.findFirst({
                where: { userId: currentExisting.id, companyId },
                select: { employmentStatus: true },
              });
              if (profile && ['Suspended', 'Resigned', 'Terminated'].includes(profile.employmentStatus)) {
                throw new RoleWriteRejectedError('该员工已离职或停职，请先在人事管理完成复职后再启用账号。', 409, 'EMPLOYMENT_RESTORATION_REQUIRED');
              }
            }
          }
          lockedCompany = typeof tx.company?.findUnique === 'function'
            ? await tx.company.findUnique({ where: { id: companyId } })
            : await tx.company.findUniqueOrThrow({ where: { id: companyId } });
          if (!lockedCompany) {
            throw new RoleWriteRejectedError('公司不存在。', 404, 'NOT_FOUND');
          }
          if (lockedCompany.status !== undefined && lockedCompany.status !== 'active' && !(req as any).actor?.platformCompany) {
            throw new RoleWriteRejectedError('公司已停用，无法新建或启用成员账号。', 409, 'COMPANY_INACTIVE');
          }
          if (lockedCompany.seatLimit !== null && lockedCompany.seatLimit !== undefined) {
            const activeSeats = await tx.companyMember.count({
              where: { companyId, status: 'active', user: { status: 'active', deletedAt: null } },
            });
            if (activeSeats >= lockedCompany.seatLimit) {
              throw new RoleWriteRejectedError('公司席位已用完。', 409, 'SEAT_LIMIT_REACHED');
            }
          }
        }
        const reactivatedMetadata: Record<string, unknown> = currentExisting ? { ...((currentExisting.metadata as any) || {}) } : {};
        delete reactivatedMetadata.deletedAt;
        delete reactivatedMetadata.deletedBy;
        delete reactivatedMetadata.deletionMode;
        delete reactivatedMetadata.personnelOnly;
        delete reactivatedMetadata.disabledByPlatform;
        const created = existing
        ? await tx.userAccount.update({
          where: { id: existing.id },
          data: {
            displayName,
            email,
            passwordHash,
            status: 'active',
            primaryDeptId: effectiveDeptId,
            deletedAt: null,
            metadata: {
              ...revokeAllSessions(reactivatedMetadata),
              ...firstLogin,
              reactivatedAt: new Date().toISOString(),
            },
          },
        })
        : await tx.userAccount.create({
          data: { id: await generateUserAccountId(tx, email, displayName), displayName, email, passwordHash, primaryDeptId: effectiveDeptId, metadata: firstLogin },
        });
        await tx.userRole.deleteMany({
          where: companyId ? { userId: created.id, role: { companyId } } : { userId: created.id },
        });
        // 重激活时清理原岗位残留的治理指针、个人权限覆写与旧验证码，杜绝继承历史特权
        if (existing) {
          if (typeof tx.department?.updateMany === 'function') {
            await tx.department.updateMany({ where: { headId: created.id, ...(companyId ? { companyId } : {}) }, data: { headId: null } });
          }
          if (typeof tx.team?.updateMany === 'function') {
            await tx.team.updateMany({ where: { leaderId: created.id, ...(companyId ? { department: { companyId } } : {}) }, data: { leaderId: null } });
          }
          if (typeof tx.teamMember?.updateMany === 'function') {
            await tx.teamMember.updateMany({ where: { userId: created.id, leftAt: null, ...(companyId ? { team: { department: { companyId } } } : {}) }, data: { leftAt: new Date() } });
          }
          if (typeof tx.orderApprovalAuthority?.updateMany === 'function') {
            await tx.orderApprovalAuthority.updateMany({ where: { userId: created.id, active: true, ...(companyId ? { companyId } : {}) }, data: { active: false } });
          }
          if (typeof tx.userPermissionOverrides?.updateMany === 'function') {
            await tx.userPermissionOverrides.updateMany({ where: { userId: created.id, isActive: true, ...(companyId ? { companyId } : {}) }, data: { isActive: false } });
          }
          if (typeof tx.userVerificationCode?.deleteMany === 'function') {
            const staleEmails = [...new Set([existing.email, email].filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map(v => v.toLowerCase()))];
            if (staleEmails.length > 0) {
              await tx.userVerificationCode.deleteMany({ where: { email: { in: staleEmails } } });
            }
          }
        }
        for (const role of resolvedRoles) await tx.userRole.create({ data: { id: `ur_${created.id}_${role.id}`, userId: created.id, roleId: role.id, departmentId: effectiveDeptId } });
        // 公司管理员新建的账号直接成为本公司成员。
        if (companyId) {
          await tx.companyMember.upsert({
            where: { companyId_userId: { companyId, userId: created.id } },
            update: { status: 'active' },
            create: { id: crypto.randomUUID(), companyId, userId: created.id, status: 'active', joinedAt: new Date() },
          });
        }
        if (initialAppointment) {
          const company = lockedCompany ?? await tx.company.findUniqueOrThrow({ where: { id: companyId! } });
          const settings = company.settings && typeof company.settings === 'object' && !Array.isArray(company.settings) ? company.settings : {};
          await tx.company.update({ where: { id: companyId! }, data: { settings: { ...settings, generalManagerAppointedAt: new Date().toISOString() } } });
          await createAdminAuditLog(tx, req, {
            actorId: extractActorFromRequest(req)!.userId,
            action: 'appoint_initial_general_manager',
            targetType: 'UserAccount',
            targetId: created.id,
            companyId,
            detail: { companyId, departmentId: normalizedDeptId, roleIds: resolvedRoles.map(role => role.id) },
          });
        } else {
          await createAdminAuditLog(tx, req, {
            action: existing ? 'reactivate_user' : 'create_user',
            targetType: 'UserAccount',
            targetId: created.id,
            companyId,
          });
        }
        return created;
      });
    } catch (err: any) {
      if (err instanceof RoleWriteRejectedError) {
        return sendRoleWriteRejected(res, err);
      }
      if (err?.code === 'P2002') {
        return res.status(409).json({ ok: false, error: 'DUPLICATE', field: 'email', message: '该邮箱已被其他账号使用，请换一个邮箱。' });
      }
      throw err;
    }
    const actor = (req as any).actor;
    if (existing) {
      invalidateAccountStatusCache(user.id);
      invalidateTeamMembershipCache();
    }
    let invitation: Delivery | undefined;
    if (deliveryMode === 'invite') {
      const company = companyId ? await options.prisma.company.findUnique({ where: { id: companyId }, select: { name: true } }).catch(() => null) : null;
      // 发送失败不回滚账号：如实返回结果，管理员可稍后重发。
      invitation = await accountAccess.deliver(user.id, 'invite', actor?.userId, company?.name ?? undefined)
        .catch((): Delivery => ({ status: 'unconfirmed', message: '账号已创建，邀请邮件发送结果未确认，请稍后重发。' }));
    }
    res.json({ ok: true, userId: user.id, reactivated: Boolean(existing), ...(invitation ? { invitation } : {}) });
  }));

  router.patch('/users/:id', withRouteErrorGuard(async (req: Request, res: Response) => {
    if (await rejectIfSuperAdminTarget(req, res, req.params.id)) return;
    const { id } = req.params;
    const { displayName, email, status, departmentId } = req.body || {};
    const companyId = actorCompanyId(req);
    if (companyId && status !== undefined) {
      if (status !== 'active' || displayName !== undefined || email !== undefined || departmentId !== undefined) return res.status(400).json({ ok: false, error: 'INVALID_STATUS_CHANGE', message: '请单独办理账号启用或停用。' });
      await setCompanyAccountAccess(options.prisma, { companyId, userId: id, actorId: (req as any).actor.userId, enabled: true, isPlatformCompany: Boolean((req as any).actor?.platformCompany), actorIsOwner: actorIsOwner(req) });
      return res.json({ ok: true });
    }
    if (companyId) {
      await saveCompanyAccountAssignment(options.prisma, { companyId, userId: id, actorId: (req as any).actor.userId, actorIsOwner: actorIsOwner(req), actorIsPlatform: !!extractActorFromRequest(req)?.platformCompany, departmentId, displayName, email });
      return res.json({ ok: true });
    }
    if (!isValidDepartmentIdParam(departmentId)) {
      return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '请选择有效部门。' });
    }
    const normalizedDeptId = departmentId === undefined ? undefined : (departmentId === null ? null : departmentId.trim());
    if (normalizedDeptId !== undefined && !(await departmentExists(options.prisma, normalizedDeptId, companyId))) {
      return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '部门不存在或已停用。' });
    }
    const data: any = {};
    if (displayName !== undefined) {
      if (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > MAX_DISPLAY_NAME_LENGTH) {
        return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', field: 'displayName', message: '请填写有效姓名（不超过 120 个字）。' });
      }
      data.displayName = displayName.trim();
    }
    let normalizedEmail: string | undefined;
    if (email !== undefined) {
      if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || email.trim().length > 254) {
        return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', field: 'email', message: '请填写有效邮箱。' });
      }
      normalizedEmail = email.trim().toLowerCase();
      data.email = normalizedEmail;
    }
    if (status !== undefined) {
      if (typeof status !== 'string' || !ALLOWED_USER_STATUSES.has(status)) {
        return res.status(400).json({ ok: false, error: 'INVALID_STATUS', field: 'status', message: '账号状态无效。' });
      }
      data.status = status;
    }
    if (normalizedDeptId !== undefined) data.primaryDeptId = normalizedDeptId;
    if (status === 'active') data.deletedAt = null;
    let notFound = false;
    let duplicateEmail = false;
    let emailChanged = false;
    let deptChanged = false;
    const runUpdate = async (tx: any) => {
      if (typeof tx.$queryRaw === 'function') {
        if (normalizedEmail !== undefined) {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${normalizedEmail}, 91))`;
        }
        await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${id} FOR NO KEY UPDATE`;
      }
      let previousEmail: string | null | undefined;
      const updateData: any = { ...data };
      if (typeof tx.userAccount?.findUnique === 'function') {
        const target = await tx.userAccount.findUnique({ where: { id }, select: { status: true, metadata: true, email: true, primaryDeptId: true, platformRole: true } });
        if (!target) {
          notFound = true;
          return;
        }
        await assertNotSuperAdminTargetInTx(tx, req, id, target);
        previousEmail = target.email;
        emailChanged = normalizedEmail !== undefined && normalizedEmail !== target.email?.trim().toLowerCase();
        deptChanged = normalizedDeptId !== undefined && normalizedDeptId !== (target.primaryDeptId ?? null);
        if ((status !== undefined && target.status !== status) || emailChanged || deptChanged) {
          const nextMeta: Record<string, unknown> = { ...revokeAllSessions(target.metadata) };
          if (status === 'disabled') {
            nextMeta.disabledByPlatform = true;
            nextMeta.disabledAt = new Date().toISOString();
            nextMeta.disabledBy = (req as any).actor?.userId || 'system';
          } else if (status === 'active') {
            delete nextMeta.disabledByPlatform;
          }
          updateData.metadata = nextMeta;
        }
      }
      if (normalizedEmail !== undefined && typeof tx.userAccount?.findFirst === 'function') {
        const duplicate = await tx.userAccount.findFirst({
          where: { email: { equals: normalizedEmail, mode: 'insensitive' }, id: { not: id } },
          select: { id: true },
        });
        if (duplicate) {
          duplicateEmail = true;
          return;
        }
      }
      await tx.userAccount.update({ where: { id }, data: updateData });
      if (normalizedEmail !== undefined && normalizedEmail !== previousEmail?.trim().toLowerCase() && typeof tx.userVerificationCode?.deleteMany === 'function') {
        const oldEmail = previousEmail?.trim().toLowerCase();
        await tx.userVerificationCode.deleteMany({
          where: {
            OR: [
              { id: { in: [`access:invite:${id}`, `access:recovery:${id}`] } },
              ...(oldEmail ? [{ email: oldEmail, purpose: { in: ['account-access-invite', 'account-access-recovery'] } }] : []),
            ],
          },
        });
      }
      await createAdminAuditLog(tx, req, { action: 'update_user', targetType: 'UserAccount', targetId: id });
    };
    try {
      if (typeof options.prisma.$transaction === 'function') {
        await options.prisma.$transaction(runUpdate);
      } else {
        await runUpdate(options.prisma);
      }
    } catch (e: any) {
      if (e instanceof RoleWriteRejectedError) {
        const safe = safeRouteError(e, { fallbackCode: 'INTERNAL_ERROR' });
        return res.status(safe.status).json({ ok: false, error: safe.code, message: safe.message });
      }
      throw e;
    }
    if (notFound) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '用户不存在。' });
    }
    if (duplicateEmail) {
      return res.status(409).json({ ok: false, error: 'DUPLICATE', field: 'email', message: '该邮箱已被其他账号使用，请换一个邮箱。' });
    }
    if (status !== undefined || emailChanged || deptChanged) invalidateAccountStatusCache(id);
    if (deptChanged) invalidateTeamMembershipCache();
    res.json({ ok: true });
  }));

  router.post('/users/:id/reset-password', withRouteErrorGuard(async (req: Request, res: Response) => {
    if (await rejectIfSuperAdminTarget(req, res, req.params.id)) return;
    const { id } = req.params;
    const { newPassword } = req.body || {};
    // 弱口令治理（运维冲刺）：管理员未显式提供新密码时，由服务端生成随机一次性密码，
    // 仅在本响应中返回一次展示，并在 metadata 标记 forceChangePassword 提示前端引导改密。
    // 禁止回退到 'bambook2026' 之类的固定弱口令。
    const generated = !newPassword;
    const finalPassword = generated ? crypto.randomBytes(8).toString('hex') : String(newPassword);
    const weak = generated ? null : passwordProblem(finalPassword);
    if (weak) return res.status(400).json({ ok: false, error: 'WEAK_PASSWORD', message: weak });
    const passwordHash = await auth.hashPassword(finalPassword);
    const companyId = actorCompanyId(req);
    const isPlatformCompany = Boolean((req as any).actor?.platformCompany);
    let targetEmail: string | null | undefined;
    let notFound = false;
    const runReset = async (tx: any) => {
      if (companyId) {
        let lockedCompanyStatus: string | undefined;
        if (typeof tx.$queryRaw === 'function') {
          const companyRows = await tx.$queryRaw`SELECT "id", "status" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
          if (Array.isArray(companyRows) && companyRows.length > 0 && typeof companyRows[0]?.status === 'string') {
            lockedCompanyStatus = companyRows[0].status;
          }
        }
        if (!isPlatformCompany) {
          if (lockedCompanyStatus !== undefined) {
            if (lockedCompanyStatus !== 'active') {
              throw new RoleWriteRejectedError('公司已停用或不存在，无法重置密码。', 409, 'COMPANY_INACTIVE');
            }
          } else if (typeof tx.company?.findUnique === 'function') {
            const companyRow = await tx.company.findUnique({ where: { id: companyId }, select: { status: true } });
            if (!companyRow || (companyRow.status !== undefined && companyRow.status !== 'active')) {
              throw new RoleWriteRejectedError('公司已停用或不存在，无法重置密码。', 409, 'COMPANY_INACTIVE');
            }
          }
        }
      }
      if (typeof tx.$queryRaw === 'function') {
        if (companyId) {
          await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${id} AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${companyId}::uuid) FOR NO KEY UPDATE`;
        } else {
          await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${id} FOR NO KEY UPDATE`;
        }
      }
      const current = await tx.userAccount.findUnique({ where: { id }, select: { metadata: true, email: true, status: true, deletedAt: true, platformRole: true } });
      if (!current) {
        notFound = true;
        return;
      }
      await assertNotSuperAdminTargetInTx(tx, req, id, current);
      if (current.deletedAt !== null && current.deletedAt !== undefined) {
        throw new RoleWriteRejectedError('该账号已删除或已抹除，无法重置密码。', 404, 'NOT_FOUND');
      }
      if (current.status && !['active', 'disabled'].includes(current.status)) {
        throw new RoleWriteRejectedError('待审批或已拒绝账号不能重置密码。', 409, 'ACCOUNT_NOT_READY');
      }
      if (companyId && typeof tx.companyMember?.findMany === 'function') {
        const memberships = await tx.companyMember.findMany({
          where: { userId: id },
          orderBy: { id: 'asc' },
          take: ADMIN_SAFETY_QUERY_CAP + 1,
        });
        if (memberships.length > ADMIN_SAFETY_QUERY_CAP) {
          throw new RoleWriteRejectedError('账号公司成员记录超出安全上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
        }
        const own = memberships.find((m: any) => m.companyId === companyId);
        if (!own || !['active', 'suspended'].includes(own.status)) {
          throw new RoleWriteRejectedError(
            own?.status === 'pending' ? '待审批注册申请不能重置密码。' : '用户不存在。',
            own?.status === 'pending' ? 409 : 404,
            own?.status === 'pending' ? 'ACCOUNT_NOT_READY' : 'NOT_FOUND',
          );
        }
        if (!isPlatformCompany && memberships.some((m: any) => m.companyId !== companyId && ['active', 'pending', 'suspended'].includes(m.status))) {
          throw new RoleWriteRejectedError('该账号同时属于其他公司，请联系平台管理员处理密码重置。', 409, 'SHARED_ACCOUNT_PROTECTED');
        }
      }
      targetEmail = current.email;
      const nowIso = new Date().toISOString();
      await tx.userAccount.update({
        where: { id },
        data: {
          passwordHash,
          metadata: {
            ...(current.metadata as any || {}),
            forceChangePassword: true,
            forceChangeReason: 'reset',
            passwordResetAt: nowIso,
            passwordChangedAt: nowIso,
            // 新凭据代次：重置前签发的所有令牌（含同一秒签发的）一律失效。
            credentialVersion: crypto.randomUUID(),
            // 重置即视为账号可能外泄：该账号已登录的所有会话随之失效。
            sessionsRevokedAt: nowIso,
          },
        },
      });
      if (typeof tx.userVerificationCode?.deleteMany === 'function') {
        const normalizedEmail = targetEmail?.trim().toLowerCase();
        await tx.userVerificationCode.deleteMany({
          where: {
            OR: [
              { id: { in: [`access:invite:${id}`, `access:recovery:${id}`] } },
              ...(normalizedEmail ? [{ email: normalizedEmail, purpose: { in: ['account-access-invite', 'account-access-recovery'] } }] : []),
            ],
          },
        });
      }
      await createAdminAuditLog(tx, req, { action: 'reset_password', targetType: 'UserAccount', targetId: id });
    };
    try {
      if (typeof options.prisma.$transaction === 'function') {
        await options.prisma.$transaction(runReset);
      } else {
        await runReset(options.prisma);
      }
    } catch (e: any) {
      if (e instanceof RoleWriteRejectedError) {
        return sendRoleWriteRejected(res, e);
      }
      throw e;
    }
    if (notFound) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '用户不存在。' });
    }
    invalidateAccountStatusCache(id);
    res.json({
      ok: true,
      forceChangePassword: true,
      ...(generated ? { temporaryPassword: finalPassword } : {}),
    });
  }));

  router.post('/users/:id/reset-mfa', withRouteErrorGuard(async (_req, res) => {
    res.status(410).json({ ok: false, error: 'AUTH_METHOD_RETIRED', message: '此验证方式已停用。' });
  }));

  const disableUserAccount = withRouteErrorGuard(async (req: Request, res: Response) => {
    const companyId = actorCompanyId(req);
    if (companyId) {
      if (await rejectIfSuperAdminTarget(req, res, req.params.id)) return;
      await setCompanyAccountAccess(options.prisma, {
        companyId,
        userId: req.params.id,
        actorId: (req as any).actor.userId,
        enabled: false,
        isPlatformCompany: Boolean((req as any).actor?.platformCompany),
        actorIsOwner: actorIsOwner(req),
      });
      return res.json({ ok: true });
    }
    if (await rejectIfSuperAdminTarget(req, res, req.params.id)) return;
    const { id } = req.params;
    const actor = (req as any).actor;
    if (actor?.userId === id) {
      return res.status(400).json({ ok: false, error: 'SELF_DISABLE_FORBIDDEN', message: '不能停用当前登录账号。' });
    }

    let notFound = false;
    const runDisable = async (tx: any) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${id} FOR NO KEY UPDATE`;
      }
      const target = await tx.userAccount.findUnique({ where: { id } });
      if (!target) {
        notFound = true;
        return;
      }
      await assertNotSuperAdminTargetInTx(tx, req, id, target);
      await tx.userAccount.update({
        where: { id },
        data: {
          status: 'disabled',
          metadata: {
            ...revokeAllSessions(target.metadata),
            disabledByPlatform: true,
            disabledAt: new Date().toISOString(),
            disabledBy: actor?.userId || 'system',
          },
        },
      });
      await createAdminAuditLog(tx, req, { action: 'disable_account', targetType: 'UserAccount', targetId: id });
    };
    if (typeof options.prisma.$transaction === 'function') {
      await options.prisma.$transaction(runDisable);
    } else {
      await runDisable(options.prisma);
    }
    if (notFound) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '用户不存在。' });
    }

    // REQ2-13（DR-056-③）：停用即时失效——组合根状态守卫缓存同步失效
    invalidateAccountStatusCache(id);
    invalidateTeamMembershipCache();
    res.json({ ok: true });
  });

  router.post('/users/:id/disable-account', disableUserAccount);
  // [B4 冗余收敛 2026-09-15] 移除 /users/:id/delete-account 别名：
  // 「删除账号」措辞已被产品与测试明确弃用（AdminPanel.test.tsx 断言不含「删除账号」），
  // 前端只调正名 disable-account（AdminPanel.tsx），别名零调用方。

  router.post('/users/:id/erase-personal-data', withRouteErrorGuard(async (req: Request, res: Response) => {
    const { id } = req.params;
    if (await rejectIfSuperAdminTarget(req, res, id)) return;
    const actor = (req as any).actor;
    if (actor?.userId === id) {
      return res.status(400).json({ ok: false, error: 'SELF_ERASE_FORBIDDEN', message: '不能抹除当前登录账号。' });
    }

    const target = await options.prisma.userAccount.findUnique({ where: { id } });
    if (!target) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '用户不存在。' });
    }

    const companyId = actorCompanyId(req);
    const revoked = revokeAllSessions({});
    try {
      await options.prisma.$transaction(async (tx: any) => {
        if (typeof tx.$queryRaw === 'function') {
          // 严格遵守全局锁序 Company → Department → Team → UserAccount（均用 FOR NO KEY UPDATE），消除 AB-BA 40P01 死锁。
          if (companyId) {
            await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
            await tx.$queryRaw`SELECT "id" FROM "Department" WHERE "companyId" = ${companyId}::uuid AND "headId" = ${id} ORDER BY "id" ASC FOR NO KEY UPDATE`;
            await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "leaderId" = ${id} AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${companyId}::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE`;
            await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${id} AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${companyId}::uuid) FOR NO KEY UPDATE`;
          } else {
            await tx.$queryRaw`SELECT "id" FROM "Department" WHERE "headId" = ${id} ORDER BY "id" ASC FOR NO KEY UPDATE`;
            await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "leaderId" = ${id} ORDER BY "id" ASC FOR NO KEY UPDATE`;
            await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${id} FOR NO KEY UPDATE`;
          }
        }
        const lockedTarget = typeof tx.userAccount?.findUnique === 'function'
          ? await tx.userAccount.findUnique({ where: { id }, select: { email: true } })
          : null;
        const lockedEmail = typeof lockedTarget?.email === 'string' ? lockedTarget.email : null;
        await assertNotSuperAdminTargetInTx(tx, req, id);
        // 公司最后管理员 / 总经理保护：锁定 Company 行后再计数，防并发抹除最后一位总经理或管理员账号
        if (companyId) {
          // 事务内复核多公司归属（防中间件竞态或守卫漂移）：严禁公司会话抹除仍在他司有效/待审/暂停的账号。
          if (typeof tx.companyMember?.findMany === 'function') {
            const memberships = await tx.companyMember.findMany({
              where: { userId: id, status: { in: ['active', 'pending', 'suspended'] } },
              select: { companyId: true },
              orderBy: { id: 'asc' },
              take: ADMIN_SAFETY_QUERY_CAP + 1,
            });
            if (memberships.length > ADMIN_SAFETY_QUERY_CAP) {
              throw new RoleWriteRejectedError('账号公司成员记录超出安全上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
            }
            if (memberships.some((m: { companyId: string }) => m.companyId !== companyId)) {
              throw new RoleWriteRejectedError('跨公司账号的身份资料由本人或平台管理员维护。', 403, 'PLATFORM_ACCOUNT_REQUIRED');
            }
            if (!memberships.some((m: { companyId: string }) => m.companyId === companyId)) {
              throw new RoleWriteRejectedError('账号不存在。', 404, 'NOT_FOUND');
            }
          }
          const targetRoles = typeof tx.userRole?.findMany === 'function'
            ? await tx.userRole.findMany({
                where: { userId: id, role: { companyId } },
                include: { role: true },
                orderBy: { id: 'asc' },
                take: ADMIN_SAFETY_QUERY_CAP + 1,
              })
            : [];
          if (targetRoles.length > ADMIN_SAFETY_QUERY_CAP) {
            throw new RoleWriteRejectedError('目标账号岗位记录超出安全上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
          }
          const isTargetSuperAdmin = targetRoles.some((ur: any) => ur.role && isSuperAdminRole(ur.role));
          const isTargetAdmin = isTargetSuperAdmin || targetRoles.some((ur: any) => ur.role && systemRoleCode(ur.role.id) === SYSTEM_ROLE_IDS.ADMIN);
          const company = typeof tx.company?.findUnique === 'function'
            ? await tx.company.findUnique({ where: { id: companyId }, select: { settings: true } })
            : null;
          const administrators = companyAdministratorIds(company?.settings);
          const isConfiguredAdmin = administrators.includes(id);

          if (isTargetSuperAdmin && typeof tx.companyMember?.count === 'function') {
            const otherSuperAdmins = await tx.companyMember.count({
              where: {
                companyId,
                status: 'active',
                userId: { not: id },
                user: {
                  status: 'active',
                  deletedAt: null,
                  roles: {
                    some: {
                      role: {
                        companyId,
                        OR: [
                          { code: SYSTEM_ROLE_IDS.SUPER_ADMIN },
                          { id: `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${companyId}` },
                        ],
                      },
                    },
                  },
                },
              },
            });
            if (otherSuperAdmins === 0) {
              throw new RoleWriteRejectedError('不能抹除公司的最后一位总经理，请先安排接替人。', 409, 'LAST_OWNER');
            }
          }
          if ((isTargetAdmin || isConfiguredAdmin) && typeof tx.companyMember?.count === 'function') {
            const otherAdmins = await tx.companyMember.count({
              where: {
                companyId,
                status: 'active',
                userId: { not: id },
                user: {
                  status: 'active',
                  deletedAt: null,
                  OR: [
                    ...(administrators.length ? [{ id: { in: administrators } }] : []),
                    {
                      roles: {
                        some: {
                          role: {
                            companyId,
                            OR: [
                              { code: { in: [SYSTEM_ROLE_IDS.SUPER_ADMIN, SYSTEM_ROLE_IDS.ADMIN] } },
                              { id: { in: [`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${companyId}`, `${SYSTEM_ROLE_IDS.ADMIN}@${companyId}`] } },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            });
            if (otherAdmins === 0) {
              throw new RoleWriteRejectedError('不能抹除公司的最后一位管理员或总经理，请先安排接替人。', 409, 'LAST_ADMIN');
            }
          }
        } else if (typeof tx.userRole?.findMany === 'function' && typeof tx.userRole?.count === 'function') {
          const targetRoles = await tx.userRole.findMany({
            where: { userId: id },
            include: { role: true },
            orderBy: { id: 'asc' },
            take: ADMIN_SAFETY_QUERY_CAP + 1,
          });
          if (targetRoles.length > ADMIN_SAFETY_QUERY_CAP) {
            throw new RoleWriteRejectedError('目标账号岗位记录超出安全上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
          }
          const isTargetSuperAdmin = targetRoles.some((ur: any) => ur.role && isSuperAdminRole(ur.role));
          if (isTargetSuperAdmin) {
            const otherSuperAdmins = await tx.userRole.count({
              where: {
                userId: { not: id },
                role: { OR: [{ id: SYSTEM_ROLE_IDS.SUPER_ADMIN }, { code: SYSTEM_ROLE_IDS.SUPER_ADMIN }] },
                user: { status: 'active', deletedAt: null },
              },
            });
            if (otherSuperAdmins === 0) {
              throw new RoleWriteRejectedError('不能抹除最后一位总经理账号，请先安排接替人。', 409, 'LAST_OWNER');
            }
          }
        }

        await tx.agentToolRun.deleteMany({ where: { userId: id } });
        await tx.agentMemory.deleteMany({ where: { userId: id } });
        await tx.agentMessage.deleteMany({ where: { userId: id } });
        await tx.agentSession.deleteMany({ where: { userId: id } });
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userAccount.update({
          where: { id },
          data: {
            displayName: `已抹除用户 ${id.slice(-6)}`,
            email: null,
            avatarUrl: null,
            passwordHash: '',
            status: 'disabled',
            primaryDeptId: null,
            metadata: {
              ...revoked,
              erased: true,
              erasedAt: new Date().toISOString(),
              erasedBy: actor?.userId || 'system',
              deletionMode: 'erase-personal-data',
            } as any,
            lastLoginAt: null,
            lastLoginIp: null,
            deletedAt: deletionStamp(),
          },
        });
        if (typeof tx.userVerificationCode?.deleteMany === 'function') {
          const emailsToClean = [...new Set([target.email, lockedEmail].map(v => (typeof v === 'string' ? v.trim().toLowerCase() : '')).filter(Boolean))];
          await tx.userVerificationCode.deleteMany({
            where: {
              OR: [
                { id: { in: [`access:invite:${id}`, `access:recovery:${id}`] } },
                ...(emailsToClean.length ? [{ email: { in: emailsToClean } }] : []),
              ],
            },
          });
        }
        if (companyId && typeof tx.companyMember?.updateMany === 'function') {
          await tx.companyMember.updateMany({ where: { companyId, userId: id }, data: { status: 'left' } });
        }
        // 同步清除员工档案敏感 PII 及全部组织/审批治理指针，杜绝已抹除用户残留主管、组长、审批人或权限覆写。
        if (typeof tx.employeeProfile?.updateMany === 'function') {
          await tx.employeeProfile.updateMany({
            where: { userId: id, ...(companyId ? { companyId } : {}) },
            data: { phone: null, emergencyContact: null, workLocation: null, notes: null, employmentStatus: 'Resigned' },
          });
        }
        if (typeof tx.department?.updateMany === 'function') {
          await tx.department.updateMany({
            where: { headId: id, ...(companyId ? { companyId } : {}) },
            data: { headId: null },
          });
        }
        if (typeof tx.team?.updateMany === 'function') {
          await tx.team.updateMany({
            where: { leaderId: id, ...(companyId ? { department: { companyId } } : {}) },
            data: { leaderId: null },
          });
        }
        if (typeof tx.teamMember?.updateMany === 'function') {
          await tx.teamMember.updateMany({
            where: { userId: id, leftAt: null, ...(companyId ? { team: { department: { companyId } } } : {}) },
            data: { leftAt: new Date() },
          });
        }
        if (typeof tx.orderApprovalAuthority?.updateMany === 'function') {
          await tx.orderApprovalAuthority.updateMany({
            where: { userId: id, active: true, ...(companyId ? { companyId } : {}) },
            data: { active: false },
          });
        }
        if (typeof tx.userPermissionOverrides?.updateMany === 'function') {
          await tx.userPermissionOverrides.updateMany({
            where: { userId: id, isActive: true, ...(companyId ? { companyId } : {}) },
            data: { isActive: false },
          });
        }
        if (companyId && typeof tx.company?.findUnique === 'function' && typeof tx.company?.update === 'function') {
          const companyRow = await tx.company.findUnique({ where: { id: companyId }, select: { settings: true } });
          const rawSettings = companyRow?.settings && typeof companyRow.settings === 'object' && !Array.isArray(companyRow.settings)
            ? companyRow.settings as Record<string, unknown>
            : null;
          if (rawSettings && Array.isArray(rawSettings.administratorIds) && rawSettings.administratorIds.includes(id)) {
            await tx.company.update({
              where: { id: companyId },
              data: { settings: { ...rawSettings, administratorIds: rawSettings.administratorIds.filter((v: unknown) => v !== id) } as any },
            });
          }
        }
        await createAdminAuditLog(tx, req, {
          action: 'erase_personal_data',
          targetType: 'UserAccount',
          targetId: id,
          companyId,
          detail: { scope: 'personal-only' },
        });
      });
    } catch (e: any) {
      if (e instanceof RoleWriteRejectedError) {
        return sendRoleWriteRejected(res, e);
      }
      throw e;
    }

    // 即时失效账号状态缓存与小组共享缓存，杜绝 TTL 窗口内残留已抹除用户的权限或小组身份
    invalidateAccountStatusCache(id);
    invalidateTeamMembershipCache();
    res.json({ ok: true });
  }));

  router.post('/users/:id/approve', withRouteErrorGuard(async (req: Request, res: Response) => {
    const { id } = req.params;
    if (await rejectIfSuperAdminTarget(req, res, id)) return;
    const { roles, departmentId } = req.body || {};
    const target = await options.prisma.userAccount.findUnique({ where: { id } });
    if (!target) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '用户不存在。' });
    }
    if (target.status !== 'pending') {
      return res.status(400).json({ ok: false, error: 'INVALID_STATUS', message: '该用户不在待审批状态。' });
    }

    const rawRequestedRole = (target.metadata as any)?.requestedRole;
    const fallbackRole = typeof rawRequestedRole === 'string' && rawRequestedRole.trim() ? rawRequestedRole.trim() : 'role-sales';
    let finalRoles: string[];
    if (roles !== undefined && roles !== null) {
      if (!Array.isArray(roles) || roles.length > MAX_USER_ROLES || roles.some((r: unknown) => typeof r !== 'string' || !r.trim())) {
        return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '请选择有效岗位。' });
      }
      const trimmedRoles = [...new Set(roles.map((r: string) => r.trim()))];
      finalRoles = trimmedRoles.length ? trimmedRoles : [fallbackRole];
    } else {
      finalRoles = [fallbackRole];
    }
    if (actorCompanyId(req) && finalRoles.length > 1) return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '每个账号只设一个岗位。' });

    if (!isValidDepartmentIdParam(departmentId)) {
      return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '请选择有效部门。' });
    }
    const finalDeptId = departmentId === undefined
      ? (target.primaryDeptId ?? null)
      : (departmentId === null ? null : departmentId.trim());
    if (!actorCompanyId(req) && !(await departmentExists(options.prisma, finalDeptId, null))) {
      return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '部门不存在或已停用。' });
    }
    const resolvedApproveRoles: Array<{ id: string; code?: string | null }> = [];
    for (const roleNameOrId of finalRoles) {
      const role = actorCompanyId(req) ? await roleInCompany(req, roleNameOrId) : await resolveRoleByNameOrId(options.prisma, roleNameOrId);
      if (!role) {
        return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '岗位不存在。' });
      }
      if (isSuperAdminRole(role) && !actorIsOwner(req)) {
        return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '总经理岗位只能由总经理授予。' });
      }
      resolvedApproveRoles.push(role);
    }
    const approvingCompanyId = actorCompanyId(req);
    const TOP_LEVEL_APPROVE_ROLES = new Set<string>([
      SYSTEM_ROLE_IDS.SUPER_ADMIN,
      SYSTEM_ROLE_IDS.ADMIN,
      SYSTEM_ROLE_IDS.FINANCE,
      SYSTEM_ROLE_IDS.QC,
      SYSTEM_ROLE_IDS.LOGISTICS,
    ]);
    const topLevelApprove = resolvedApproveRoles.length > 0
      && resolvedApproveRoles.every(role => TOP_LEVEL_APPROVE_ROLES.has(role.code || systemRoleCode(role.id)));
    let effectiveDeptId = finalDeptId;
    if (approvingCompanyId) {
      if (effectiveDeptId) {
        if (typeof options.prisma.department?.findFirst === 'function') {
          const activeSubDept = await options.prisma.department.findFirst({
            where: { id: effectiveDeptId, companyId: approvingCompanyId, status: 'active', parentId: { not: null } },
            select: { id: true },
          });
          if (!activeSubDept) {
            const isRootDept = topLevelApprove && Boolean(await options.prisma.department.findFirst({
              where: { id: effectiveDeptId, companyId: approvingCompanyId, status: 'active', parentId: null },
              select: { id: true },
            }));
            if (!isRootDept) {
              return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '请选择本公司部门。' });
            }
            effectiveDeptId = null;
          }
        } else if (!(await departmentExists(options.prisma, effectiveDeptId, approvingCompanyId))) {
          return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '请选择本公司部门。' });
        }
      } else if (!topLevelApprove) {
        return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '请选择本公司部门。' });
      }
    }
    try {
      await options.prisma.$transaction(async tx => {
      if (approvingCompanyId && typeof (tx as any).$queryRaw === 'function') {
        // 使用 FOR NO KEY UPDATE 避免与 AuditLog_companyId_fkey 的 FOR KEY SHARE 产生 AB-BA 40P01 死锁。
        await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${approvingCompanyId}::uuid FOR NO KEY UPDATE`;
      }
      if (typeof (tx as any).$queryRaw === 'function') {
        if (approvingCompanyId) {
          await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${id} AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${approvingCompanyId}::uuid) FOR NO KEY UPDATE`;
        } else {
          await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${id} FOR NO KEY UPDATE`;
        }
      }
      const current = await tx.userAccount.findUnique({ where: { id } });
      if (!current) throw new RoleWriteRejectedError('用户不存在。', 404, 'NOT_FOUND');
      const { isLiveOwner: approveLiveOwner } = await assertNotSuperAdminTargetInTx(tx, req, id, current);
      if (resolvedApproveRoles.some(r => isSuperAdminRole(r)) && !approveLiveOwner) {
        throw new RoleWriteRejectedError('总经理岗位只能由总经理授予。', 403, 'FORBIDDEN');
      }
      if (current.status !== 'pending') throw Object.assign(new Error('该用户不在待审批状态。'), { status: 409, statusCode: 409, code: 'INVALID_STATUS' });
      // 凭公司代码自助申请加入：同一事务内锁定公司行、启用成员关系，并按有效在用账号口径核对公司席位。
      if (approvingCompanyId) {
        const member = await tx.companyMember.findUnique({ where: { companyId_userId: { companyId: approvingCompanyId, userId: id } } });
        if (!member || member.status === 'left') {
          throw Object.assign(new Error('该成员申请已撤回或已拒绝，无法审批通过。'), { status: 409, statusCode: 409, code: 'INVALID_STATUS' });
        }
        if (member.status === 'pending' || member.status === 'active' || member.status === 'suspended') {
          const company = await tx.company.findUnique({ where: { id: approvingCompanyId }, select: { seatLimit: true } });
          if (company?.seatLimit != null && await tx.companyMember.count({ where: { companyId: approvingCompanyId, status: 'active', user: { status: 'active', deletedAt: null } } }) >= company.seatLimit)
            throw Object.assign(new Error('公司席位已满，请先停用不再使用的账号，或联系平台调整席位。'), { status: 409, statusCode: 409, code: 'SEAT_LIMIT_REACHED' });
          if (member.status === 'pending' || member.status === 'suspended') {
            await tx.companyMember.update({
              where: { id: member.id },
              data: {
                status: 'active',
                ...(member.status === 'pending' ? { joinedAt: new Date(), invitedBy: (req as any).actor?.userId ?? null } : {}),
              },
            });
          }
        } else {
          throw Object.assign(new Error('该成员当前状态不允许审批通过。'), { status: 409, statusCode: 409, code: 'INVALID_STATUS' });
        }
        if (effectiveDeptId && typeof tx.department?.findFirst === 'function') {
          const liveDept = await tx.department.findFirst({
            where: { id: effectiveDeptId, companyId: approvingCompanyId, status: 'active', parentId: { not: null } },
            select: { id: true },
          });
          if (!liveDept) {
            throw Object.assign(new Error('请选择本公司部门。'), { status: 409, statusCode: 409, code: 'INVALID_DEPARTMENT' });
          }
        }
        if (resolvedApproveRoles.length > 0 && typeof tx.role?.findMany === 'function') {
          const wantedRoleIds = [...new Set(resolvedApproveRoles.map(r => r.id))];
          const liveRoles = await tx.role.findMany({
            where: { id: { in: wantedRoleIds }, companyId: approvingCompanyId },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: wantedRoleIds.length + 1,
          });
          if (Array.isArray(liveRoles) && liveRoles.length > wantedRoleIds.length) {
            throw new RoleWriteRejectedError('岗位数据超出安全核验上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
          }
          if (Array.isArray(liveRoles) && liveRoles.length !== wantedRoleIds.length) {
            throw Object.assign(new Error('岗位不存在。'), { status: 409, statusCode: 409, code: 'INVALID_ROLE' });
          }
        }
      }
    const canSyncPrimaryDept = !approvingCompanyId
      || !current.primaryDeptId
      || (typeof tx.department?.findFirst === 'function'
        ? Boolean(await tx.department.findFirst({ where: { id: current.primaryDeptId, companyId: approvingCompanyId }, select: { id: true } }))
        : true);
    await tx.userAccount.update({
      where: { id },
      data: {
        status: 'active',
        ...(canSyncPrimaryDept ? { primaryDeptId: effectiveDeptId } : {}),
      },
    });

    await tx.userRole.deleteMany({ where: { userId: id, ...(actorCompanyId(req) ? { role: { companyId: actorCompanyId(req) } } : {}) } });
    for (const role of resolvedApproveRoles) {
      await tx.userRole.create({
        data: {
          id: `ur_${id}_${role.id}_${crypto.randomUUID()}`,
          userId: id,
          roleId: role.id,
          departmentId: effectiveDeptId,
        },
      });
    }
    await createAdminAuditLog(tx, req, {
      action: 'approve_register',
      targetType: 'UserAccount',
      targetId: id,
      companyId: approvingCompanyId,
      detail: { roles: finalRoles, departmentId: effectiveDeptId },
    });

      });
    } catch (err) {
      if (err instanceof RoleWriteRejectedError) {
        return sendRoleWriteRejected(res, err);
      }
      throw err;
    }

    invalidateAccountStatusCache(id);
    invalidateTeamMembershipCache();

    let department: { id: string; name: string } | null = null;
    if (finalDeptId) {
      department = await options.prisma.department.findUnique({
        where: { id: finalDeptId },
        select: { id: true, name: true },
      });
    }

    let emailStatus: 'sent' | 'skipped' | 'failed' = 'skipped';
    let emailError: string | null = null;
    if (target.email) {
      try {
        const message = buildApprovalApprovedEmail({
          displayName: target.displayName,
          roles: finalRoles,
          department: department?.name || null,
        });
        message.to = target.email;
        await email.send(message);
        emailStatus = 'sent';
      } catch (err: any) {
        emailStatus = 'failed';
        emailError = '审批通知邮件发送失败，请稍后提醒员工登录或检查邮件服务配置。';
        logger.warn('[admin/approve] failed to send approval email', {
          userId: id,
          ...safeLogErrorMeta(err),
          summary: 'Approval notification email delivery failed',
        });
      }
    }

    res.json({ ok: true, emailStatus, emailError });
  }));

  router.post('/users/:id/reject', withRouteErrorGuard(async (req: Request, res: Response) => {
    const { id } = req.params;
    if (await rejectIfSuperAdminTarget(req, res, id)) return;
    const { reason } = req.body || {};
    if (reason !== undefined && reason !== null && (typeof reason !== 'string' || reason.length > MAX_REJECT_REASON_LENGTH)) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', field: 'reason', message: '拒绝原因须为文字且不超过 500 个字。' });
    }
    const normalizedReason = typeof reason === 'string' ? (reason.trim() || null) : null;
    const target = await options.prisma.userAccount.findUnique({ where: { id } });
    if (!target) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '用户不存在。' });
    }
    if (target.status !== 'pending') {
      return res.status(400).json({ ok: false, error: 'INVALID_STATUS', message: '该用户不在待审批状态。' });
    }

    const rejectingCompanyId = actorCompanyId(req);
    const rejectingIsPlatform = Boolean((req as any).actor?.platformCompany);
    const runReject = async (tx: any) => {
      if (rejectingCompanyId) {
        let lockedCompanyStatus: string | undefined;
        if (typeof tx.$queryRaw === 'function') {
          const companyRows = await tx.$queryRaw`SELECT "id", "status" FROM "Company" WHERE "id" = ${rejectingCompanyId}::uuid FOR NO KEY UPDATE`;
          if (Array.isArray(companyRows) && companyRows.length > 0 && typeof companyRows[0]?.status === 'string') {
            lockedCompanyStatus = companyRows[0].status;
          }
        }
        if (!rejectingIsPlatform) {
          if (lockedCompanyStatus !== undefined) {
            if (lockedCompanyStatus !== 'active') {
              throw new RoleWriteRejectedError('公司已停用或不存在，无法审批注册申请。', 409, 'COMPANY_INACTIVE');
            }
          } else if (typeof tx.company?.findUnique === 'function') {
            const companyRow = await tx.company.findUnique({ where: { id: rejectingCompanyId }, select: { status: true } });
            if (!companyRow || (companyRow.status !== undefined && companyRow.status !== 'active')) {
              throw new RoleWriteRejectedError('公司已停用或不存在，无法审批注册申请。', 409, 'COMPANY_INACTIVE');
            }
          }
        }
      }
      if (typeof tx.$queryRaw === 'function') {
        if (rejectingCompanyId) {
          await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${id} AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${rejectingCompanyId}::uuid) FOR NO KEY UPDATE`;
        } else {
          await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${id} FOR NO KEY UPDATE`;
        }
      }
      const current = typeof tx.userAccount?.findUnique === 'function'
        ? await tx.userAccount.findUnique({ where: { id } })
        : target;
      if (!current) {
        throw new RoleWriteRejectedError('用户不存在。', 404, 'NOT_FOUND');
      }
      await assertNotSuperAdminTargetInTx(tx, req, id, current);
      if (current.status !== 'pending') {
        throw Object.assign(new Error('该用户不在待审批状态。'), { status: 409, statusCode: 409, code: 'INVALID_STATUS' });
      }
      let hasOtherCompanyMemberships = false;
      if (rejectingCompanyId) {
        if (typeof tx.companyMember?.findUnique === 'function') {
          const memberRow = await tx.companyMember.findUnique({ where: { companyId_userId: { companyId: rejectingCompanyId, userId: id } } });
          if (!memberRow || memberRow.status !== 'pending') {
            throw new RoleWriteRejectedError('该用户在本公司不在待审批状态。', 409, 'INVALID_STATUS');
          }
        }
        if (typeof tx.companyMember?.findMany === 'function') {
          const otherLinks = await tx.companyMember.findMany({
            where: { userId: id, companyId: { not: rejectingCompanyId }, status: { in: ['active', 'pending', 'suspended'] } },
            select: { companyId: true },
            orderBy: { id: 'asc' },
            take: ADMIN_SAFETY_QUERY_CAP + 1,
          });
          if (otherLinks.length > ADMIN_SAFETY_QUERY_CAP) {
            throw new RoleWriteRejectedError('账号公司成员记录超出安全上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
          }
          hasOtherCompanyMemberships = Array.isArray(otherLinks) && otherLinks.some((row: any) => row?.companyId && row.companyId !== rejectingCompanyId);
        }
      }
      if (!hasOtherCompanyMemberships) {
        const updated = await tx.userAccount.updateMany({
          where: { id, status: 'pending' },
          data: {
            status: 'rejected',
            metadata: {
              ...(current.metadata as any || {}),
              rejectedAt: new Date().toISOString(),
              rejectReason: normalizedReason,
            },
          },
        });
        if (updated && typeof updated.count === 'number' && updated.count === 0) {
          throw Object.assign(new Error('该用户不在待审批状态。'), { status: 409, statusCode: 409, code: 'INVALID_STATUS' });
        }
      }
      if (rejectingCompanyId && typeof tx.companyMember?.updateMany === 'function') {
        const memUpdated = await tx.companyMember.updateMany({ where: { companyId: rejectingCompanyId, userId: id, status: 'pending' }, data: { status: 'left' } });
        if (memUpdated && typeof memUpdated.count === 'number' && memUpdated.count === 0) {
          throw new RoleWriteRejectedError('该用户在本公司不在待审批状态。', 409, 'INVALID_STATUS');
        }
      }
      await createAdminAuditLog(tx, req, {
        action: 'reject_register',
        targetType: 'UserAccount',
        targetId: id,
        companyId: rejectingCompanyId,
        detail: { reason: normalizedReason },
      });
    };
    try {
      if (typeof options.prisma.$transaction === 'function') {
        await options.prisma.$transaction(runReject);
      } else {
        await runReject(options.prisma);
      }
    } catch (e: any) {
      if (e instanceof RoleWriteRejectedError) {
        const safe = safeRouteError(e, { fallbackCode: 'INTERNAL_ERROR' });
        return res.status(safe.status).json({ ok: false, error: safe.code, message: safe.message });
      }
      throw e;
    }
    invalidateAccountStatusCache(id);

    res.json({ ok: true });
  }));

  router.patch('/users/:id/roles', withRouteErrorGuard(async (req: Request, res: Response) => {
    const { id } = req.params;
    if (await rejectIfSuperAdminTarget(req, res, id)) return;
    const companyId = actorCompanyId(req);
    if (companyId) {
      await saveCompanyAccountAssignment(options.prisma, { companyId, userId: id, actorId: (req as any).actor.userId, actorIsOwner: actorIsOwner(req), actorIsPlatform: !!extractActorFromRequest(req)?.platformCompany,
        roles: req.body?.roles, departmentId: req.body?.departmentId, displayName: req.body?.displayName, email: req.body?.email });
      return res.json({ ok: true });
    }
    const { roles, departmentId } = req.body || {};
    if (!Array.isArray(roles) || roles.length > MAX_USER_ROLES) {
      return res.status(400).json({ ok: false, error: 'INVALID_ROLE', message: '请选择有效岗位。' });
    }
    if (!isValidDepartmentIdParam(departmentId)) {
      return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '请选择有效部门。' });
    }
    const normalizedDeptId = departmentId === undefined ? undefined : (departmentId === null ? null : departmentId.trim());
    if (normalizedDeptId !== undefined && !(await departmentExists(options.prisma, normalizedDeptId, companyId))) {
      return res.status(400).json({ ok: false, error: 'INVALID_DEPARTMENT', message: '部门不存在或已停用。' });
    }
    // 存在性前置：对不存在用户返 200 会静默吞掉前端/调用方的 ID 错误（与 disable/approve/reject 同标准 404）
    const target = await options.prisma.userAccount.findUnique({ where: { id } });
    if (!target) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '用户不存在。' });
    }
    // 安全修复：清空+重建角色必须原子——此前 deleteMany 与逐个 create 之间遇非法角色 400
    // 会留下「角色已清空、新角色未建」的半失败态（用户瞬间失去全部权限）。
    // 业务性拒绝在事务内抛出（RoleWriteRejectedError）整体回滚，校验全部前置到写入之前。
    try {
      await options.prisma.$transaction(async (tx) => {
        if (typeof (tx as any).$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${id} FOR NO KEY UPDATE`;
        }
        const current = typeof tx.userAccount?.findUnique === 'function'
          ? await tx.userAccount.findUnique({ where: { id }, select: { id: true, primaryDeptId: true, metadata: true, platformRole: true } })
          : target;
        if (!current) {
          throw new RoleWriteRejectedError('用户不存在。', 404, 'NOT_FOUND');
        }
        const { isLiveOwner } = await assertNotSuperAdminTargetInTx(tx, req, id, current);
        // 先整体解析+校验（不写库），再原子写入——非法角色/SuperAdmin 授予在写任何行之前拒绝
        const resolvedMap = new Map<string, { id: string; name: string }>();
        const normalizedRoles: string[] = [];
        for (const roleNameOrId of roles) {
          if (typeof roleNameOrId !== 'string' || !roleNameOrId.trim()) {
            throw new RoleWriteRejectedError('请选择有效岗位。', 400, 'INVALID_ROLE');
          }
          normalizedRoles.push(roleNameOrId.trim());
        }
        const uniqueRoles = [...new Set(normalizedRoles)];
        for (const roleNameOrId of uniqueRoles) {
          const role = await resolveRoleByNameOrId(tx, roleNameOrId);
          if (!role) {
            throw new RoleWriteRejectedError('岗位不存在。', 400, 'INVALID_ROLE');
          }
          if (isSuperAdminRole(role) && !isLiveOwner) {
            throw new RoleWriteRejectedError('SuperAdmin 角色仅 SuperAdmin(owner) 可授予。', 403, 'FORBIDDEN');
          }
          resolvedMap.set(role.id, role);
        }
        const resolved = Array.from(resolvedMap.values());
        if (id === (req as any).actor?.userId && typeof tx.userRole?.findMany === 'function') {
          const previousLinks = await tx.userRole.findMany({
            where: { userId: id },
            include: { role: true },
            orderBy: { id: 'asc' },
            take: ADMIN_SAFETY_QUERY_CAP + 1,
          });
          if (previousLinks.length > ADMIN_SAFETY_QUERY_CAP) {
            throw new RoleWriteRejectedError('账号现有岗位记录超出安全上限，请联系管理员核对。', 503, 'SERVICE_UNAVAILABLE');
          }
          const hadOwner = previousLinks.some((ur: any) => ur.role ? isSuperAdminRole(ur.role) : systemRoleCode(ur.roleId) === SYSTEM_ROLE_IDS.SUPER_ADMIN);
          const wantsOwner = resolved.some(role => isSuperAdminRole(role));
          if (hadOwner && !wantsOwner) {
            throw new RoleWriteRejectedError('不能移除自己的总经理权限。', 409, 'SELF_OWNER_REQUIRED');
          }
        }
        const effectiveDeptId = normalizedDeptId === undefined ? (current.primaryDeptId ?? null) : normalizedDeptId;
        await tx.userRole.deleteMany({ where: { userId: id } });
        for (const role of resolved) {
          await tx.userRole.create({ data: { id: `ur_${id}_${role.id}_${crypto.randomUUID()}`, userId: id, roleId: role.id, departmentId: effectiveDeptId } });
        }
        if (typeof (tx as any).userAccount?.update === 'function') {
          await tx.userAccount.update({
            where: { id },
            data: {
              metadata: revokeAllSessions((current as any).metadata) as any,
              ...(normalizedDeptId !== undefined ? { primaryDeptId: normalizedDeptId } : {}),
            },
          });
        }
        await createAdminAuditLog(tx, req, {
          action: 'update_roles',
          targetType: 'UserAccount',
          targetId: id,
          detail: { roles: uniqueRoles },
        });
      });
    } catch (e: any) {
      if (e instanceof RoleWriteRejectedError) {
        const safe = safeRouteError(e, {fallbackCode:'INTERNAL_ERROR'});
        return res.status(safe.status).json({ ok: false, error: safe.code, message: safe.message });
      }
      throw e; // 其余异常交 withRouteErrorGuard 兜底（P2025→404 / 其他→500）
    }
    invalidateAccountStatusCache(id);
    invalidateTeamMembershipCache();
    res.json({ ok: true });
  }));

  // ---- Roles ----
  router.get('/roles', withRouteErrorGuard(async (req: Request, res: Response) => {
    const companyId = actorCompanyId(req);
    // 公司管理员只看到本公司角色；历史会话（无公司）保持原行为。
    const roles = await options.prisma.role.findMany({
      where: companyId ? { companyId } : {},
      include: { permissions: { orderBy: { id: 'asc' }, take: 500, include: { permission: true } } },
      orderBy: { id: 'asc' },
      take: ADMIN_ROLE_TAKE_LIMIT + 1,
    });
    if (roles.length > ADMIN_ROLE_TAKE_LIMIT) {
      return res.status(503).json({ ok: false, error: 'CONFIG_LIMIT_EXCEEDED', message: '岗位配置数量超出安全读取上限，请联系平台管理员核对。' });
    }
    const rows = roles.map(r => ({
      id: r.id, name: r.name, description: r.description, isSystem: isSystemRole(r),
      permissions: r.permissions.map(p => p.permission.scope).sort(),
    }));
    // 系统角色在前（按矩阵等级），自定义角色随后按名称排序。
    rows.sort((a, b) => Number(b.isSystem) - Number(a.isSystem) || systemRank(a.id) - systemRank(b.id) || a.name.localeCompare(b.name, 'zh-CN'));
    res.json({ ok: true, roles: rows });
  }));

  // ---- Custom roles（公司按实际岗位新建 / 改名 / 删除；与“角色权限仅老板调整”同口径，仅老板可办理）----
  router.post('/roles', withRouteErrorGuard(async (req: Request, res: Response) => {
    if (!actorIsOwner(req)) return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '自定义岗位仅老板可新建、修改或删除。' });
    const input = parseRoleText(req.body);
    if (!input.ok) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: input.message });
    const requested: unknown = req.body?.permissions;
    if (!Array.isArray(requested) || requested.length > 500 || requested.some(scope => typeof scope !== 'string' || !scope.trim())) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'permissions 必须是长度不超过 500 的权限代码数组。' });
    const scopes = [...new Set((requested as string[]).map(scope => scope.trim()))];
    if (!scopes.length) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '请至少选择一项权限。' });
    if (scopes.includes('*')) return res.status(400).json({ ok: false, error: 'INVALID_PERMISSION', message: '全部权限只属于“总经理”岗位，自定义岗位须逐项组合权限。' });
    const companyId = actorCompanyId(req);
    const conflict = await roleNameConflict(input.name, undefined, companyId);
    if (conflict) return res.status(409).json({ ok: false, error: 'DUPLICATE_ROLE_NAME', message: `已有同名岗位「${conflict}」，请换一个名称。` });
    const permissions = await findManyChunkedIn(
      scopes,
      (chunk, take) => options.prisma.permission.findMany({ where: { scope: { in: chunk } }, orderBy: { id: 'asc' }, take }),
      ADMIN_PERMISSION_TAKE_LIMIT,
      '权限目录数量超出安全上限，请稍后重试。',
    );
    const unknown = scopes.filter(scope => !permissions.some(p => p.scope === scope));
    if (unknown.length) return res.status(400).json({ ok: false, error: 'INVALID_PERMISSION', message: '包含未收录的权限项，请刷新权限目录后重试。' });
    const id = `role-custom-${crypto.randomBytes(6).toString('hex')}`;
    try {
      await options.prisma.$transaction(async tx => {
        if (companyId && typeof (tx as any).$queryRaw === 'function') {
          // 使用 FOR NO KEY UPDATE（与 AuditLog_companyId_fkey 的 FOR KEY SHARE 兼容），消除与并发 Role 行锁写审计事务的 AB-BA 40P01 死锁。
          await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
        }
        await assertLiveOwnerInTx(tx, req, companyId);
        if (typeof tx.role?.findMany === 'function') {
          const txConflict = await roleNameConflict(input.name, undefined, companyId, tx);
          if (txConflict) {
            throw new RoleWriteRejectedError(`已有同名岗位「${txConflict}」，请换一个名称。`, 409, 'DUPLICATE_ROLE_NAME');
          }
        }
        await tx.role.create({ data: { id, companyId, name: input.name, description: input.description, isSystem: false } });
        if (typeof (tx.rolePermission as any).createMany === 'function') {
          await (tx.rolePermission as any).createMany({
            data: permissions.map(perm => ({ id: `rp_${id}_${perm.id}`, roleId: id, permissionId: perm.id })),
            skipDuplicates: true,
          });
        } else {
          for (const perm of permissions) await tx.rolePermission.create({ data: { id: `rp_${id}_${perm.id}`, roleId: id, permissionId: perm.id } });
        }
        await createAdminAuditLog(tx, req, {
          action: 'create_role',
          targetType: 'Role',
          targetId: id,
          detail: { name: input.name, description: input.description, permissions: permissions.map(p => p.scope).sort() },
        });
      });
    } catch (e: any) {
      if (e instanceof RoleWriteRejectedError) {
        return sendRoleWriteRejected(res, e);
      }
      throw e;
    }
    res.status(201).json({ ok: true, role: { id, name: input.name, description: input.description, isSystem: false, permissions: permissions.map(p => p.scope).sort() } });
  }));

  router.patch('/roles/:id', withRouteErrorGuard(async (req: Request, res: Response) => {
    if (!actorIsOwner(req)) return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '自定义岗位仅老板可新建、修改或删除。' });
    const expected = parseExpectedUpdatedAt(req.body?.expectedUpdatedAt);
    if (!expected.ok) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'expectedUpdatedAt 格式不正确。' });
    const role = await roleInCompany(req, req.params.id);
    if (!role) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '岗位不存在。' });
    if (isSystemRole(role)) return res.status(409).json({ ok: false, error: 'SYSTEM_ROLE', message: '系统岗位不能改名或删除，只能调整权限。' });
    const input = parseRoleText(req.body);
    if (!input.ok) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: input.message });
    const companyId = actorCompanyId(req);
    const conflict = await roleNameConflict(input.name, role.id, companyId);
    if (conflict) return res.status(409).json({ ok: false, error: 'DUPLICATE_ROLE_NAME', message: `已有同名岗位「${conflict}」，请换一个名称。` });
    try {
      await options.prisma.$transaction(async tx => {
        if (companyId && typeof (tx as any).$queryRaw === 'function') {
          // 使用 FOR NO KEY UPDATE（与 AuditLog_companyId_fkey 的 FOR KEY SHARE 兼容），消除与并发 Role 行锁写审计事务的 AB-BA 40P01 死锁。
          await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
        }
        await assertLiveOwnerInTx(tx, req, companyId);
        if (typeof (tx as any).$queryRaw === 'function') {
          if (companyId) {
            await tx.$queryRaw`SELECT id FROM "Role" WHERE id = ${role.id} AND "companyId" = ${companyId}::uuid FOR UPDATE`;
          } else {
            await tx.$queryRaw`SELECT id FROM "Role" WHERE id = ${role.id} FOR UPDATE`;
          }
        }
        const current = typeof tx.role?.findUnique === 'function'
          ? await tx.role.findUnique({ where: { id: role.id }, select: { name: true, description: true, updatedAt: true, companyId: true, isSystem: true } })
          : role;
        if (!current || (companyId && current.companyId !== companyId)) {
          throw new RoleWriteRejectedError('岗位不存在。', 404, 'NOT_FOUND');
        }
        if (isSystemRole({ id: role.id, isSystem: current.isSystem })) {
          throw new RoleWriteRejectedError('系统岗位不能改名或删除，只能调整权限。', 409, 'SYSTEM_ROLE');
        }
        if (expected.date && (!current.updatedAt || new Date(current.updatedAt).getTime() !== expected.date.getTime())) {
          throw new RoleWriteRejectedError('岗位信息已被其他操作更新，请刷新后重试。', 409, 'VERSION_CONFLICT');
        }
        if (typeof tx.role?.findMany === 'function') {
          const txConflict = await roleNameConflict(input.name, role.id, companyId, tx);
          if (txConflict) {
            throw new RoleWriteRejectedError(`已有同名岗位「${txConflict}」，请换一个名称。`, 409, 'DUPLICATE_ROLE_NAME');
          }
        }
        await tx.role.update({ where: { id: role.id }, data: { name: input.name, description: input.description } });
        await createAdminAuditLog(tx, req, {
          action: 'update_role',
          targetType: 'Role',
          targetId: role.id,
          companyId: current.companyId ?? companyId,
          detail: {
            before: {
              name: current.name ?? role.name,
              description: current.description !== undefined ? current.description : role.description,
            },
            after: { name: input.name, description: input.description },
          },
        });
      });
    } catch (e: any) {
      if (e instanceof RoleWriteRejectedError) {
        return sendRoleWriteRejected(res, e);
      }
      throw e;
    }
    res.json({ ok: true });
  }));

  router.delete('/roles/:id', withRouteErrorGuard(async (req: Request, res: Response) => {
    if (!actorIsOwner(req)) return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '自定义岗位仅老板可新建、修改或删除。' });
    const role = await roleInCompany(req, req.params.id);
    if (!role) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '岗位不存在。' });
    if (isSystemRole(role)) return res.status(409).json({ ok: false, error: 'SYSTEM_ROLE', message: '系统岗位不能改名或删除，只能调整权限。' });
    const companyId = actorCompanyId(req);
    try {
      await options.prisma.$transaction(async tx => {
        // 先按全局锁序锁 Company，再锁 Role 行串行化并发删角色与分配角色（PostgreSQL INSERT UserRole 需对父 Role 行加 FOR KEY SHARE，与 FOR UPDATE 互斥），消除 TOCTOU 竞态。
        if (companyId && typeof (tx as any).$queryRaw === 'function') {
          await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
        }
        await assertLiveOwnerInTx(tx, req, companyId);
        if (typeof (tx as any).$queryRaw === 'function') {
          if (companyId) {
            await tx.$queryRaw`SELECT id FROM "Role" WHERE id = ${role.id} AND "companyId" = ${companyId}::uuid FOR UPDATE`;
          } else {
            await tx.$queryRaw`SELECT id FROM "Role" WHERE id = ${role.id} FOR UPDATE`;
          }
        }
        const currentRole = typeof tx.role?.findUnique === 'function'
          ? await tx.role.findUnique({ where: { id: role.id } })
          : role;
        if (!currentRole || (companyId && currentRole.companyId !== companyId)) {
          throw new RoleWriteRejectedError('岗位不存在。', 404, 'NOT_FOUND');
        }
        if (isSystemRole(currentRole)) {
          throw new RoleWriteRejectedError('系统岗位不能改名或删除，只能调整权限。', 409, 'SYSTEM_ROLE');
        }
        // 仍有在用 / 待审批 / 暂停账号持有该角色时不得删除：先在“账号”中改派角色，避免账号静默失去权限。
        const holderWhere = { roleId: currentRole.id, user: { deletedAt: null, status: { in: ['active', 'pending', 'suspended'] } } };
        const holderCount = await tx.userRole.count({ where: holderWhere });
        if (holderCount > 0) {
          const holders = await tx.userRole.findMany({
            where: holderWhere,
            include: { user: { select: { displayName: true } } },
            orderBy: { id: 'asc' },
            take: 5,
          });
          const names = [...new Set(holders.map((h: any) => h.user?.displayName).filter(Boolean))];
          const detail = names.length ? `（${names.join('、')}${holderCount > names.length ? ' 等' : ''}）` : '';
          throw new RoleWriteRejectedError(`还有 ${holderCount} 个账号使用此角色${detail}，请先在“账号”中改派角色。`, 409, 'ROLE_IN_USE');
        }
        // 角色专属的知识库授权与助手策略随角色一并失效；角色权限、工具权限与停用账号的角色关联由外键级联清除。
        await tx.knowledgeAcl.deleteMany({ where: { roleId: currentRole.id } });
        await tx.agentPolicy.deleteMany({ where: { roleId: currentRole.id } });
        await tx.role.delete({ where: { id: currentRole.id } });
        await createAdminAuditLog(tx, req, {
          action: 'delete_role',
          targetType: 'Role',
          targetId: currentRole.id,
          companyId: currentRole.companyId ?? companyId,
          detail: { name: currentRole.name, description: currentRole.description },
        });
      });
    } catch (e: any) {
      if (e instanceof RoleWriteRejectedError) {
        return sendRoleWriteRejected(res, e);
      }
      throw e;
    }
    res.json({ ok: true });
  }));

  // ---- Suggestions ----
  router.get('/suggestions', withRouteErrorGuard(async (_req: Request, res: Response) => {
    const suggestions = await options.prisma.agentSuggestion.findMany({
      where: { status: 'pending' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    res.json({ ok: true, suggestions });
  }));

  const parseBoundedString = (raw: unknown, maxLen = 128): string | null =>
    typeof raw === 'string' && raw.trim().length > 0 && raw.trim().length <= maxLen ? raw.trim() : null;
  const parseOptionalBoundedString = (raw: unknown, maxLen = 128): { ok: true; value: string | null } | { ok: false } => {
    if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
    if (typeof raw !== 'string') return { ok: false };
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: null };
    if (trimmed.length > maxLen) return { ok: false };
    return { ok: true, value: trimmed };
  };
  const runInAdminTx = async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
    if (typeof (options.prisma as any).$transaction === 'function') {
      return (options.prisma as any).$transaction(fn);
    }
    return fn(options.prisma);
  };

  router.patch('/suggestions/:id', withRouteErrorGuard(async (req: Request, res: Response) => {
    const id = parseBoundedString(req.params.id, 128);
    if (!id) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '建议编号无效。' });
    }
    const { status } = req.body || {};
    if (!['accepted', 'rejected'].includes(status)) {
      return res.status(400).json({ ok: false, error: 'INVALID_STATUS' });
    }
    const actor = (req as any).actor;
    const decidedBy = actor?.userId || null;
    const outcome = await runInAdminTx(async (tx: any) => {
      if (typeof tx.agentSuggestion?.updateMany === 'function') {
        const cas = await tx.agentSuggestion.updateMany({
          where: { id, status: 'pending' },
          data: { status, decidedBy, decidedAt: new Date() },
        });
        if (cas.count === 0) {
          const existing = typeof tx.agentSuggestion?.findUnique === 'function'
            ? await tx.agentSuggestion.findUnique({ where: { id }, select: { id: true, status: true } })
            : null;
          return existing ? ('already_decided' as const) : ('not_found' as const);
        }
      } else {
        if (typeof tx.agentSuggestion?.findUnique === 'function') {
          const existing = await tx.agentSuggestion.findUnique({ where: { id }, select: { id: true, status: true } });
          if (!existing) return 'not_found' as const;
          if (existing.status !== 'pending') return 'already_decided' as const;
        }
        await tx.agentSuggestion.update({
          where: { id },
          data: { status, decidedBy, decidedAt: new Date() },
        });
      }
      await createAdminAuditLog(tx, req, {
        action: 'decide_suggestion',
        targetType: 'AgentSuggestion',
        targetId: id,
        detail: { status, decidedBy },
      });
      return 'ok' as const;
    });
    if (outcome === 'not_found') {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '建议不存在。' });
    }
    if (outcome === 'already_decided') {
      return res.status(409).json({ ok: false, error: 'INVALID_STATE', message: '该建议已处理，不能重复决策。' });
    }
    res.json({ ok: true });
  }));

  // ---- Audit Logs ----
  /** 公司会话只看本公司审计（companyId 精确匹配，平台级/无归属记录不可见）；无公司会话保持全局。 */
  function companyAuditWhere(req: Request, where: Record<string, unknown>) {
    const companyId = actorCompanyId(req);
    return companyId ? { AND: [where, { companyId }] } : where;
  }
  // task ERP-P1: target/time filters + 参数校验 fail closed
  // 阶段 D / D6：where 构造抽取至 audit/entityQuery.ts（与 /api/v1/audit/entity 共享）
  router.get('/audit-logs', withRouteErrorGuard(async (req: Request, res: Response) => {
    const built = buildAuditLogQuery(req.query as any);
    if (!built.ok) {
      return res.status(built.status).json({ ok: false, error: built.error, message: built.message });
    }
    const where = companyAuditWhere(req, built.where);

    const [logs, total] = await Promise.all([
      options.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: built.limit,
        skip: built.offset,
      }),
      options.prisma.auditLog.count({ where }),
    ]);
    const canReadSalary = hasScopeOnRequest(req, 'sensitive:salary');
    res.json({ ok: true, logs: redactCredentialsDeep(sanitizeAuditLogsForSalaryAccess(logs, canReadSalary)), total });
  }));

  // 审计日志导出（CSV）：与列表同一套筛选与校验，按 audit:export 把关；只读，单次最多 5000 条，到顶显式写截断行。
  router.get('/audit-logs/export', ...(requireAuth ? [requirePermission('audit:export')] : []), withRouteErrorGuard(async (req: Request, res: Response) => {
    const actorKey = String((req as any).actor?.userId || req.ip || 'anonymous');
    const rateVerdict = options.auditExportRateLimit === false
      ? ({ ok: true } as const)
      : auditExportLimiter.check(actorKey);
    if (!rateVerdict.ok) {
      res.setHeader('Retry-After', String(rateVerdict.retryAfterSeconds));
      return res.status(429).json({ ok: false, error: 'RATE_LIMITED', message: '审计日志导出过于频繁，请稍后再试。' });
    }
    const PAGE = 500, MAX = 5000;
    const built = buildAuditLogQuery({ ...(req.query as any), limit: String(PAGE), offset: '0' });
    if (!built.ok) return res.status(built.status).json({ ok: false, error: built.error, message: built.message });
    const baseWhere = companyAuditWhere(req, built.where);
    const rows: any[] = [];
    let truncated = false;
    let cursor: { createdAt: Date | string; id: string } | null = null;
    while (true) {
      const remaining = MAX - rows.length;
      const take = remaining > 0 ? Math.min(PAGE, remaining) : 1;
      const where: any = cursor
        ? {
            AND: [
              baseWhere,
              {
                OR: [
                  { createdAt: { lt: cursor.createdAt } },
                  { createdAt: cursor.createdAt, id: { lt: cursor.id } },
                ],
              },
            ],
          }
        : baseWhere;
      const page = await options.prisma.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take, include: { actor: { select: { id: true, displayName: true, email: true } } } });
      if (remaining <= 0) {
        if (page.length > 0) truncated = true;
        break;
      }
      if (page.length > remaining) {
        rows.push(...page.slice(0, remaining));
        truncated = true;
        break;
      }
      rows.push(...page);
      if (page.length < take) break;
      const last = page[page.length - 1];
      if (!last || last.createdAt == null || !last.id) break;
      cursor = { createdAt: last.createdAt, id: String(last.id) };
    }
    const companyId = actorCompanyId(req);
    await createAdminAuditLog(options.prisma, req, {
      action: 'export_audit_logs',
      targetType: 'AuditLog',
      targetId: companyId || 'global',
      companyId,
      detail: {
        rowCount: rows.length,
        truncated,
        filterKeys: Object.keys(req.query || {}).sort(),
      },
    });
    const name = `审计日志-${mistBusinessDate(new Date())}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="audit-log.csv"; filename*=UTF-8''${encodeURIComponent(name)}`);
    const canReadSalary = hasScopeOnRequest(req, 'sensitive:salary');
    res.send(buildEntityAuditCsv(redactCredentialsDeep(sanitizeAuditLogsForSalaryAccess(rows, canReadSalary)), { truncated, maxRows: MAX }));
  }));

  // ---- Knowledge ACL ----
  router.get('/knowledge-acl', withRouteErrorGuard(async (_req: Request, res: Response) => {
    const KNOWLEDGE_ACL_TAKE_LIMIT = 200;
    const [aclsRaw, documentsRaw, roles, departments] = await Promise.all([
      options.prisma.knowledgeAcl.findMany({
        where: { document: { deletedAt: null } },
        include: {
          role: { select: { name: true } },
          department: { select: { name: true } },
          document: { select: { title: true } },
        },
        orderBy: { id: 'asc' },
        take: KNOWLEDGE_ACL_TAKE_LIMIT + 1,
      }),
      options.prisma.knowledgeDocument.findMany({ where: { deletedAt: null }, select: { id: true, title: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: ADMIN_KNOWLEDGE_DOC_TAKE_LIMIT + 1 }),
      options.prisma.role.findMany({ select: { id: true, name: true }, orderBy: { id: 'asc' }, take: ADMIN_ROLE_TAKE_LIMIT + 1 }),
      options.prisma.department.findMany({ where: { status: 'active' }, select: { id: true, name: true, parentId: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: ADMIN_DEPARTMENT_TAKE_LIMIT + 1 }),
    ]);
    if (roles.length > ADMIN_ROLE_TAKE_LIMIT || departments.length > ADMIN_DEPARTMENT_TAKE_LIMIT) {
      return res.status(503).json({ ok: false, error: 'CONFIG_LIMIT_EXCEEDED', message: '角色或部门基础配置超出安全读取上限，请联系平台管理员核对。' });
    }
    const aclsTruncated = aclsRaw.length > KNOWLEDGE_ACL_TAKE_LIMIT;
    const docsTruncated = documentsRaw.length > ADMIN_KNOWLEDGE_DOC_TAKE_LIMIT;
    const acls = aclsTruncated ? aclsRaw.slice(0, KNOWLEDGE_ACL_TAKE_LIMIT) : aclsRaw;
    const documents = docsTruncated ? documentsRaw.slice(0, ADMIN_KNOWLEDGE_DOC_TAKE_LIMIT) : documentsRaw;
    res.json({
      ok: true,
      ...(aclsTruncated || docsTruncated ? { truncated: true } : {}),
      acls: acls.map(a => ({
        id: a.id,
        documentId: a.documentId,
        documentTitle: a.document?.title || null,
        roleId: a.roleId,
        roleName: a.role?.name || null,
        departmentId: a.departmentId,
        departmentName: a.department?.name || null,
        scope: a.scope,
        access: a.access,
      })),
      documents,
      roles,
      departments,
    });
  }));

  router.post('/knowledge-acl', ...(requireAuth ? [requirePermission('knowledge:admin')] : []), withRouteErrorGuard(async (req: Request, res: Response) => {
    const { documentId, roleId, departmentId, scope, access } = req.body || {};
    const cleanDocId = parseBoundedString(documentId, 128);
    const cleanScope = parseBoundedString(scope, 128);
    if (!cleanDocId || !cleanScope) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'documentId and scope are required.' });
    }
    const cleanRoleId = parseOptionalBoundedString(roleId, 128);
    const cleanDeptId = parseOptionalBoundedString(departmentId, 128);
    if (!cleanRoleId.ok || !cleanDeptId.ok) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'roleId / departmentId 格式或长度无效。' });
    }
    const validAccess = ['read', 'write', 'admin', 'none'];
    if (typeof access !== 'string' || !validAccess.includes(access)) {
      return res.status(400).json({ ok: false, error: 'INVALID_ACCESS', message: 'access 须为 read、write、admin 或 none。' });
    }
    const id = `kacl_${crypto.randomUUID()}`;
    await runInAdminTx(async (tx: any) => {
      await tx.knowledgeAcl.create({
        data: { id, documentId: cleanDocId, roleId: cleanRoleId.value, departmentId: cleanDeptId.value, scope: cleanScope, access },
      });
      await createAdminAuditLog(tx, req, {
        action: 'create_knowledge_acl',
        targetType: 'KnowledgeAcl',
        targetId: id,
        detail: { documentId: cleanDocId, roleId: cleanRoleId.value, departmentId: cleanDeptId.value, scope: cleanScope, access },
      });
    });
    res.json({ ok: true, id });
  }));

  router.patch('/knowledge-acl/:id', ...(requireAuth ? [requirePermission('knowledge:admin')] : []), withRouteErrorGuard(async (req: Request, res: Response) => {
    const id = parseBoundedString(req.params.id, 128);
    if (!id) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'ACL 编号无效。' });
    }
    const { roleId, departmentId, scope, access } = req.body || {};
    const data: any = {};
    if (roleId !== undefined) {
      const parsed = parseOptionalBoundedString(roleId, 128);
      if (!parsed.ok) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'roleId 格式或长度无效。' });
      data.roleId = parsed.value;
    }
    if (departmentId !== undefined) {
      const parsed = parseOptionalBoundedString(departmentId, 128);
      if (!parsed.ok) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'departmentId 格式或长度无效。' });
      data.departmentId = parsed.value;
    }
    if (scope !== undefined) {
      const cleanScope = parseBoundedString(scope, 128);
      if (!cleanScope) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'scope 须为有效非空字符串（≤128 字符）。' });
      data.scope = cleanScope;
    }
    if (access !== undefined) {
      const validAccess = ['read', 'write', 'admin', 'none'];
      if (typeof access !== 'string' || !validAccess.includes(access)) {
        return res.status(400).json({ ok: false, error: 'INVALID_ACCESS', message: 'access 须为 read、write、admin 或 none。' });
      }
      data.access = access;
    }
    if (Object.keys(data).length === 0) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '请至少提供一项待修改字段。' });
    }
    await runInAdminTx(async (tx: any) => {
      await tx.knowledgeAcl.update({ where: { id }, data });
      await createAdminAuditLog(tx, req, {
        action: 'update_knowledge_acl',
        targetType: 'KnowledgeAcl',
        targetId: id,
        detail: data,
      });
    });
    res.json({ ok: true });
  }));

  router.delete('/knowledge-acl/:id', ...(requireAuth ? [requirePermission('knowledge:admin')] : []), withRouteErrorGuard(async (req: Request, res: Response) => {
    const id = parseBoundedString(req.params.id, 128);
    if (!id) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'ACL 编号无效。' });
    }
    await runInAdminTx(async (tx: any) => {
      await tx.knowledgeAcl.delete({ where: { id } });
      await createAdminAuditLog(tx, req, {
        action: 'delete_knowledge_acl',
        targetType: 'KnowledgeAcl',
        targetId: id,
      });
    });
    res.json({ ok: true });
  }));

  // ---- Role Permissions ----
  router.get('/permissions', withRouteErrorGuard(async (_req: Request, res: Response) => {
    const permissions = await options.prisma.permission.findMany({ orderBy: [{ scope: 'asc' }, { id: 'asc' }], take: ADMIN_PERMISSION_TAKE_LIMIT + 1 });
    if (permissions.length > ADMIN_PERMISSION_TAKE_LIMIT) {
      return res.status(503).json({ ok: false, error: 'CONFIG_LIMIT_EXCEEDED', message: '权限字典超出安全读取上限，请联系平台管理员核对。' });
    }
    res.json({ ok: true, permissions });
  }));

  router.post('/permissions', withRouteErrorGuard(async (req: Request, res: Response) => {
    // 权限目录为全平台共享字典（无 companyId），禁止公司租户写入，纵深防御覆盖绕过 tenantSurfaceGuard 的路径。
    if (actorCompanyId(req)) {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '权限目录由平台统一维护，公司账号不可新增权限项。' });
    }
    const actor = (req as any).actor;
    if (!actorIsOwner(req) && actor?.platformRole !== 'platform_admin' && !actor?.platformOnly) {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '仅平台或最高管理员可新增权限项。' });
    }
    const { scope, description } = req.body || {};
    const normalizedScope = typeof scope === 'string' ? scope.trim() : '';
    if (!normalizedScope || normalizedScope.length > 100 || !PERMISSION_SCOPE_RE.test(normalizedScope)) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'scope 须为有效的权限代码（如 orders:read）。' });
    }
    if (description !== undefined && description !== null && (typeof description !== 'string' || description.length > MAX_PERMISSION_DESCRIPTION_LENGTH)) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', field: 'description', message: '权限说明须为文字且不超过 200 个字。' });
    }
    const normalizedDescription = typeof description === 'string' ? (description.trim() || null) : null;
    const existing = await options.prisma.permission.findUnique({ where: { scope: normalizedScope } });
    if (existing) {
      return res.status(409).json({ ok: false, error: 'DUPLICATE', message: 'Permission scope already exists.' });
    }
    const id = `perm_${crypto.randomUUID()}`;
    try {
      await runInAdminTx(async (tx: any) => {
        await tx.permission.create({ data: { id, scope: normalizedScope, description: normalizedDescription } });
        await createAdminAuditLog(tx, req, {
          action: 'create_permission',
          targetType: 'Permission',
          targetId: id,
          companyId: null,
          detail: { scope: normalizedScope, description: normalizedDescription },
        });
      });
    } catch (e: any) {
      if (e?.code === 'P2002') {
        return res.status(409).json({ ok: false, error: 'DUPLICATE', message: 'Permission scope already exists.' });
      }
      throw e;
    }
    res.json({ ok: true, id });
  }));

  router.patch('/roles/:id/permissions', withRouteErrorGuard(async (req: Request, res: Response) => {
    const { id } = req.params;
    const { addPermissions, removePermissions, expectedUpdatedAt } = req.body || {};
    // 角色权限调整仅老板/总经理（owner / role-super-admin）可执行，防止非老板管理员借修改任意角色自我提权；
    // 与 POST/PATCH/DELETE /roles 及前端「岗位与权限（非老板只读）」保持同一口径。
    if (!actorIsOwner(req)) {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '岗位权限仅总经理可调整。' });
    }
    const expected = parseExpectedUpdatedAt(expectedUpdatedAt);
    if (!expected.ok) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'expectedUpdatedAt 格式不正确。' });
    }
    const role = await roleInCompany(req, id);
    if (!role) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: '岗位不存在。' });
    }
    if (addPermissions !== undefined && (!Array.isArray(addPermissions) || addPermissions.length > 500 || addPermissions.some((s: unknown) => typeof s !== 'string' || !s.trim()))) {
      return res.status(400).json({ ok: false, error: 'INVALID_PERMISSION', message: '包含未收录的权限项或数量超过上限（500），请刷新权限目录后重试。' });
    }
    const addScopes = Array.isArray(addPermissions)
      ? [...new Set((addPermissions as string[]).map(s => s.trim()))]
      : [];
    if (addScopes.includes('*') && !isSuperAdminRole(role)) {
      return res.status(400).json({ ok: false, error: 'INVALID_PERMISSION', message: '全部权限只属于“总经理”岗位，其他岗位须逐项组合权限。' });
    }
    if (removePermissions !== undefined && (!Array.isArray(removePermissions) || removePermissions.length > 500 || removePermissions.some((s: unknown) => typeof s !== 'string' || !s.trim()))) {
      return res.status(400).json({ ok: false, error: 'INVALID_PERMISSION', message: 'removePermissions 须为长度不超过 500 的有效权限代码数组。' });
    }
    const removeScopes = Array.isArray(removePermissions)
      ? [...new Set((removePermissions as string[]).map(s => s.trim()))]
      : [];
    if (removeScopes.length > 0 && isSuperAdminRole(role)) {
      return res.status(409).json({ ok: false, error: 'SYSTEM_ROLE', message: '「总经理」岗位拥有全部权限，不能移除其权限。' });
    }
    const resolvedAddPerms: Array<{ id: string; scope: string }> = [];
    if (addScopes.length) {
      if (typeof options.prisma.permission.findMany === 'function') {
        let found: Array<{ id: string; scope: string }>;
        try {
          found = await findManyChunkedIn(
            addScopes,
            (chunk, take) => options.prisma.permission.findMany({ where: { scope: { in: chunk } }, orderBy: { id: 'asc' }, take }),
            ADMIN_PERMISSION_TAKE_LIMIT,
            '权限目录数量超出安全上限，请稍后重试。',
          );
        } catch (e: any) {
          if (e instanceof RoleWriteRejectedError) return sendRoleWriteRejected(res, e);
          throw e;
        }
        const byScope = new Map(found.map(p => [p.scope, p]));
        if (addScopes.some(scope => !byScope.has(scope))) {
          return res.status(400).json({ ok: false, error: 'INVALID_PERMISSION', message: '包含未收录的权限项，请刷新权限目录后重试。' });
        }
        for (const scope of addScopes) resolvedAddPerms.push(byScope.get(scope)!);
      } else {
        for (const scope of addScopes) {
          const perm = await options.prisma.permission.findUnique({ where: { scope } });
          if (!perm) {
            return res.status(400).json({ ok: false, error: 'INVALID_PERMISSION', message: '包含未收录的权限项，请刷新权限目录后重试。' });
          }
          resolvedAddPerms.push(perm);
        }
      }
    }
    const companyId = actorCompanyId(req);
    const revokedUserIds: string[] = [];
    try {
      await options.prisma.$transaction(async tx => {
        if (companyId && typeof (tx as any).$queryRaw === 'function') {
          await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
        }
        await assertLiveOwnerInTx(tx, req, companyId);
        if (typeof (tx as any).$queryRaw === 'function') {
          if (companyId) {
            await tx.$queryRaw`SELECT id FROM "Role" WHERE id = ${id} AND "companyId" = ${companyId}::uuid FOR NO KEY UPDATE`;
          } else {
            await tx.$queryRaw`SELECT id FROM "Role" WHERE id = ${id} FOR NO KEY UPDATE`;
          }
        }
        const current = typeof tx.role?.findUnique === 'function'
          ? await tx.role.findUnique({ where: { id }, select: { updatedAt: true, companyId: true, name: true } })
          : role;
        if (!current || (companyId && current.companyId !== companyId)) {
          throw new RoleWriteRejectedError('岗位不存在。', 404, 'NOT_FOUND');
        }
        if (removeScopes.length > 0 && isSuperAdminRole({ id, name: current.name ?? role.name })) {
          throw new RoleWriteRejectedError('「总经理」岗位拥有全部权限，不能移除其权限。', 409, 'SYSTEM_ROLE');
        }
        if (addScopes.includes('*') && !isSuperAdminRole({ id, name: current.name ?? role.name })) {
          throw new RoleWriteRejectedError('全部权限只属于“总经理”岗位，其他岗位须逐项组合权限。', 400, 'INVALID_PERMISSION');
        }
        if (expected.date && (!current.updatedAt || new Date(current.updatedAt).getTime() !== expected.date.getTime())) {
          throw new RoleWriteRejectedError('岗位权限已被其他操作更新，请刷新后重试。', 409, 'VERSION_CONFLICT');
        }
        if (resolvedAddPerms.length) {
          if (typeof (tx.rolePermission as any).createMany === 'function') {
            await (tx.rolePermission as any).createMany({
              data: resolvedAddPerms.map(perm => ({ id: `rp_${id}_${perm.id}`, roleId: id, permissionId: perm.id })),
              skipDuplicates: true,
            });
          } else {
            for (const perm of resolvedAddPerms) {
              await tx.rolePermission.upsert({
                where: { roleId_permissionId: { roleId: id, permissionId: perm.id } },
                create: { id: `rp_${id}_${perm.id}`, roleId: id, permissionId: perm.id },
                update: {},
              });
            }
          }
        }
        if (removeScopes.length) {
          if (typeof tx.permission?.findMany === 'function') {
            const removePerms = await findManyChunkedIn(
              removeScopes,
              (chunk, take) => tx.permission.findMany({ where: { scope: { in: chunk } }, select: { id: true }, orderBy: { id: 'asc' }, take }),
              ADMIN_PERMISSION_TAKE_LIMIT,
              '权限目录数量超出安全上限，请稍后重试。',
            );
            if (removePerms.length) {
              for (let i = 0; i < removePerms.length; i += ADMIN_CHUNK_SIZE) {
                const chunkIds = removePerms.slice(i, i + ADMIN_CHUNK_SIZE).map(p => p.id);
                await tx.rolePermission.deleteMany({ where: { roleId: id, permissionId: { in: chunkIds } } });
              }
            }
          } else {
            for (const scope of removeScopes) {
              const perm = await tx.permission.findUnique({ where: { scope } });
              if (perm) {
                await tx.rolePermission.deleteMany({ where: { roleId: id, permissionId: perm.id } });
              }
            }
          }
          const ADMIN_ROLE_MEMBER_REVOKE_CAP = 5000;
          const ADMIN_BATCH_CHUNK = 200;
          if (
            typeof tx.userRole?.findMany === 'function'
            && typeof tx.userAccount?.update === 'function'
          ) {
            const assigned = await tx.userRole.findMany({
              where: { roleId: id },
              select: { userId: true },
              orderBy: { id: 'asc' },
              take: ADMIN_ROLE_MEMBER_REVOKE_CAP + 1,
            });
            if (assigned.length > ADMIN_ROLE_MEMBER_REVOKE_CAP) {
              throw new RoleWriteRejectedError('该岗位关联成员数量超出单次安全变更上限，请联系平台管理员分批处理。', 503, 'ROLE_MEMBER_CAP_EXCEEDED');
            }
            const affectedIds = [...new Set(assigned.map(r => r.userId).filter(Boolean))].sort();
            if (affectedIds.length) {
              for (let i = 0; i < affectedIds.length; i += ADMIN_BATCH_CHUNK) {
                const chunk = affectedIds.slice(i, i + ADMIN_BATCH_CHUNK);
                if (typeof (tx as any).$queryRaw === 'function') {
                  if (companyId) {
                    await (tx as any).$queryRaw`
                      SELECT "id" FROM "UserAccount" WHERE "id" = ANY(${chunk}::text[]) AND "deletedAt" IS NULL AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${companyId}::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE
                    `;
                  } else {
                    await (tx as any).$queryRaw`
                      SELECT "id" FROM "UserAccount" WHERE "id" = ANY(${chunk}::text[]) AND "deletedAt" IS NULL ORDER BY "id" ASC FOR NO KEY UPDATE
                    `;
                  }
                }
                if (typeof tx.userAccount?.findMany === 'function') {
                  const usersToRevoke = await tx.userAccount.findMany({
                    where: {
                      id: { in: chunk },
                      deletedAt: null,
                      ...(companyId ? { companyMembers: { some: { companyId } } } : {}),
                    },
                    select: { id: true, metadata: true },
                    orderBy: { id: 'asc' },
                    take: chunk.length,
                  });
                  const byId = new Map(usersToRevoke.map(u => [u.id, u.metadata]));
                  for (const uid of chunk) {
                    if (!byId.has(uid)) continue;
                    await tx.userAccount.update({
                      where: { id: uid },
                      data: { metadata: revokeAllSessions(byId.get(uid)) as any },
                    });
                    revokedUserIds.push(uid);
                  }
                }
              }
            }
          }
        } else if (addScopes.length && typeof tx.userRole?.findMany === 'function') {
          const ADMIN_ROLE_MEMBER_REVOKE_CAP = 5000;
          const assigned = await tx.userRole.findMany({
            where: { roleId: id },
            select: { userId: true },
            orderBy: { id: 'asc' },
            take: ADMIN_ROLE_MEMBER_REVOKE_CAP + 1,
          });
          if (assigned.length > ADMIN_ROLE_MEMBER_REVOKE_CAP) {
            throw new RoleWriteRejectedError('该岗位关联成员数量超出单次安全变更上限，请联系平台管理员分批处理。', 503, 'ROLE_MEMBER_CAP_EXCEEDED');
          }
          for (const row of assigned) {
            if (row.userId) revokedUserIds.push(row.userId);
          }
        }
        if (typeof tx.role?.update === 'function') {
          await tx.role.update({ where: { id }, data: { updatedAt: new Date() } });
        }
        await createAdminAuditLog(tx, req, {
          action: 'update_role_permissions',
          targetType: 'Role',
          targetId: id,
          companyId: role.companyId ?? companyId,
          detail: { addPermissions: addScopes, removePermissions: removeScopes },
        });
      });
    } catch (e: any) {
      if (e instanceof RoleWriteRejectedError) {
        return sendRoleWriteRejected(res, e);
      }
      throw e;
    }
    for (const uid of revokedUserIds) {
      invalidateAccountStatusCache(uid);
    }
    res.json({ ok: true });
  }));

  // ---- Tool Permissions ----
  router.get('/tool-permissions', withRouteErrorGuard(async (_req: Request, res: Response) => {
    const [tools, roles] = await Promise.all([
      options.prisma.agentTool.findMany({
        where: { status: 'active' },
        include: { permissions: { orderBy: { id: 'asc' }, take: 500, include: { role: true } } },
        orderBy: { id: 'asc' },
        take: ADMIN_AGENT_TOOL_TAKE_LIMIT + 1,
      }),
      options.prisma.role.findMany({ select: { id: true, name: true }, orderBy: { id: 'asc' }, take: ADMIN_ROLE_TAKE_LIMIT + 1 }),
    ]);
    if (tools.length > ADMIN_AGENT_TOOL_TAKE_LIMIT || roles.length > ADMIN_ROLE_TAKE_LIMIT) {
      return res.status(503).json({ ok: false, error: 'CONFIG_LIMIT_EXCEEDED', message: '工具或岗位配置超出安全读取上限，请联系平台管理员核对。' });
    }
    res.json({
      ok: true,
      tools: tools.map(t => ({
        id: t.id, name: t.name, scope: t.scope, risk: t.risk, description: t.description,
        permissions: t.permissions.map(p => ({ id: p.id, roleId: p.roleId, roleName: p.role.name, access: p.access, riskMode: p.riskMode })),
      })),
      roles,
    });
  }));

  router.post('/tool-permissions', withRouteErrorGuard(async (req: Request, res: Response) => {
    const { toolId, roleId, access, riskMode } = req.body || {};
    if (typeof toolId !== 'string' || !toolId.trim() || toolId.trim().length > 128 || typeof roleId !== 'string' || !roleId.trim() || roleId.trim().length > 128) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'toolId and roleId must be non-empty strings (max 128 chars).' });
    }
    const cleanToolId = toolId.trim();
    const cleanRoleId = roleId.trim();
    const validAccess = ['execute', 'read', 'admin', 'none'];
    const validRiskMode = ['direct', 'approval', 'disabled'];
    if (typeof access !== 'string' || !validAccess.includes(access)) {
      return res.status(400).json({ ok: false, error: 'INVALID_ACCESS', message: 'access 须为 execute、read、admin 或 none。' });
    }
    if (typeof riskMode !== 'string' || !validRiskMode.includes(riskMode)) {
      return res.status(400).json({ ok: false, error: 'INVALID_RISK_MODE', message: 'riskMode 须为 direct、approval 或 disabled。' });
    }
    const candidateId = `tp_${crypto.randomUUID()}`;
    const runUpsert = async (tx: PrismaClient) => {
      const saved = await tx.agentToolPermission.upsert({
        where: { toolId_roleId: { toolId: cleanToolId, roleId: cleanRoleId } },
        create: { id: candidateId, toolId: cleanToolId, roleId: cleanRoleId, access, riskMode },
        update: { access, riskMode },
      });
      const savedId = typeof saved?.id === 'string' && saved.id ? saved.id : candidateId;
      await createAdminAuditLog(tx, req, {
        action: 'upsert_tool_permission',
        targetType: 'AgentToolPermission',
        targetId: savedId,
        detail: { toolId: cleanToolId, roleId: cleanRoleId, access, riskMode },
      });
      return savedId;
    };
    const savedId = typeof (options.prisma as any).$transaction === 'function'
      ? await options.prisma.$transaction(async tx => runUpsert(tx as unknown as PrismaClient))
      : await runUpsert(options.prisma);
    res.json({ ok: true, id: savedId });
  }));

  router.patch('/tool-permissions/:id', withRouteErrorGuard(async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!id || id.length > 128) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'tool permission id 无效。' });
    }
    const { access, riskMode } = req.body || {};
    const data: any = {};
    const validAccess = ['execute', 'read', 'admin', 'none'];
    const validRiskMode = ['direct', 'approval', 'disabled'];
    if (access !== undefined) {
      if (typeof access !== 'string' || !validAccess.includes(access)) {
        return res.status(400).json({ ok: false, error: 'INVALID_ACCESS', message: 'access 须为 execute、read、admin 或 none。' });
      }
      data.access = access;
    }
    if (riskMode !== undefined) {
      if (typeof riskMode !== 'string' || !validRiskMode.includes(riskMode)) {
        return res.status(400).json({ ok: false, error: 'INVALID_RISK_MODE', message: 'riskMode 须为 direct、approval 或 disabled。' });
      }
      data.riskMode = riskMode;
    }
    if (Object.keys(data).length === 0) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '至少须提供 access 或 riskMode。' });
    }
    const runPatch = async (tx: PrismaClient) => {
      await tx.agentToolPermission.update({ where: { id }, data });
      await createAdminAuditLog(tx, req, {
        action: 'update_tool_permission',
        targetType: 'AgentToolPermission',
        targetId: id,
        detail: data,
      });
    };
    if (typeof (options.prisma as any).$transaction === 'function') {
      await options.prisma.$transaction(async tx => runPatch(tx as unknown as PrismaClient));
    } else {
      await runPatch(options.prisma);
    }
    res.json({ ok: true });
  }));

  router.delete('/tool-permissions/:id', withRouteErrorGuard(async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!id || id.length > 128) {
      return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'tool permission id 无效。' });
    }
    const runDelete = async (tx: PrismaClient) => {
      await tx.agentToolPermission.delete({ where: { id } });
      await createAdminAuditLog(tx, req, {
        action: 'delete_tool_permission',
        targetType: 'AgentToolPermission',
        targetId: id,
      });
    };
    if (typeof (options.prisma as any).$transaction === 'function') {
      await options.prisma.$transaction(async tx => runDelete(tx as unknown as PrismaClient));
    } else {
      await runDelete(options.prisma);
    }
    res.json({ ok: true });
  }));

  // ---- Knowledge Documents (for ACL dropdown) ----
  router.get('/knowledge-documents', withRouteErrorGuard(async (_req: Request, res: Response) => {
    const rawDocuments = await options.prisma.knowledgeDocument.findMany({
      where: { deletedAt: null },
      select: { id: true, title: true, sourceType: true, status: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: ADMIN_KNOWLEDGE_DOC_TAKE_LIMIT + 1,
    });
    const truncated = rawDocuments.length > ADMIN_KNOWLEDGE_DOC_TAKE_LIMIT;
    const documents = truncated ? rawDocuments.slice(0, ADMIN_KNOWLEDGE_DOC_TAKE_LIMIT) : rawDocuments;
    res.json({ ok: true, documents, ...(truncated ? { truncated: true } : {}) });
  }));

  return router;
}
