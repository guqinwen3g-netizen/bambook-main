import { CompanyAccessError, validateCompanySession } from './companyAccess';
import { departmentAuthorization } from './departmentAuthorization';
import { PrismaClient } from '@prisma/client';
import { AgentRole } from '../agent/types';
import { ROLE_ID_TO_LEGACY_AGENT_ROLE, legacyAgentRoleForId, loadEffectivePermissionScopes } from './permissionService';
import { PERMISSION_SCOPES, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { currentCompanyId, currentPlatformCompanyActorId, currentPlatformCompanyContext, type PlatformCompanyContext } from './requestCompanyContext';
import type { TokenPayload } from './service';

/**
 * 登录 token 构造的单一事实来源（single source of truth）。
 * 登录路由与开发调试面板（一键切换账号）都必须走这里，
 * 确保两者签发的 token payload 完全一致，权限守卫不会因来源不同而放行/拒绝差异。
 */

export function userRolesToLegacyAgentRoles(
  userRoles: Array<{ roleId: string; role?: { name?: string | null; isSystem?: boolean | null; code?: string | null } }>,
): { legacy: AgentRole[]; newRoleIds: string[] } {
  const legacy = new Set<AgentRole>();
  const newRoleIds: string[] = [];
  for (const ur of userRoles) {
    if (!ur.roleId) continue;
    newRoleIds.push(ur.roleId);
    // 多租户下每家公司的系统角色各有自己的 id，按角色码（code）识别角色类型；
    // 历史全局角色没有 code，回退用 id 判断。
    const roleKey = ur.role?.code || ur.roleId;
    const mapped = legacyAgentRoleForId(roleKey);
    if (mapped) {
      // 'owner' 同时包含 owner + admin（owner 级权限应该同时拥有 admin 范围的检查）
      legacy.add(mapped);
      if (mapped === 'owner' && ROLE_ID_TO_LEGACY_AGENT_ROLE[roleKey]) legacy.add('admin');
      if (mapped === 'finance') legacy.add('finance');
    }
  }
  return { legacy: Array.from(legacy), newRoleIds };
}

export function collectPermissionScopes(roles: Array<{ role?: { permissions?: Array<{ permission?: { scope?: string | null } }> } }>): string[] {
  const scopes = new Set<string>();
  for (const userRole of roles) {
    for (const rolePermission of userRole.role?.permissions || []) {
      const scope = rolePermission.permission?.scope;
      if (scope) scopes.add(scope);
    }
  }
  return Array.from(scopes).sort();
}

export function deriveIsDepartmentHead(user: any): boolean {
  return Boolean(
    user?.id
    && (
      (user.primaryDepartment?.headId ?? user.primaryDepartment?.headUserId) === user.id
      || (user.roles || []).some((entry: any) => (entry.department?.headId ?? entry.department?.headUserId) === user.id)
    ),
  );
}

export function serializeAuthUser(user: any, roles: AgentRole[], permissions: string[], departmentIds: string[], extra?: { companyId?: string | null; newRoleIds?: string[]; authorizationLoaded?: true; permissionCeiling?: string[] }) {
  const assignedCompany = extra?.companyId !== undefined ? extra.companyId : (user.roles || []).find((r: any) => extra?.newRoleIds?.includes(r.roleId))?.role?.companyId;
  user = companyScopedUser(user, assignedCompany);
  // Display metadata comes only from this user's current loaded role tree.
  const roleLabels = Array.from(new Set(extra?.newRoleIds || [])).flatMap(id => {
    const assigned = (user.roles || []).find((entry: any) => entry.roleId === id);
    const name = assigned?.role?.name;
    return typeof name === 'string' && name.trim() ? [{ id, name }] : [];
  });
  const isDepartmentHead = deriveIsDepartmentHead(user);
  return {
    id: user.id,
    companyId: assignedCompany ?? null,
    displayName: user.displayName,
    email: user.email,
    avatarUrl: (user as any).avatarUrl || null,
    platformRole: user.platformRole ?? null,
    roles,
    roleIds: extra?.newRoleIds || [],
    roleLabels,
    ...(isDepartmentHead ? { isDepartmentHead: true } : {}),
    ...(extra?.permissionCeiling !== undefined ? { permissionCeiling: [...extra.permissionCeiling] } : {}),
    ...(extra?.authorizationLoaded === true ? { authorizationLoaded: true } : {}),
    departmentIds: departmentIds.length ? departmentIds : [user.primaryDeptId || 'company'],
    department: user.primaryDepartment?.name || null,
    // 管理员重置密码后，本人改密前前端须先引导修改（标记由 /auth/change-password 清除）。
    ...((user.metadata as any)?.forceChangePassword === true ? { mustChangePassword: true, passwordChangeReason: ['initial', 'invite'].includes((user.metadata as any)?.forceChangeReason) ? 'initial' : 'reset' } : {}),
    ...departmentAuthorization(user, extra?.newRoleIds || [], permissions),
  };
}

/** 认证/鉴权热路径统一的有界角色与权限树 include（确定性 orderBy + 合理上限，防 users × roles × permissions 扇出放大）。 */
export const BOUNDED_USER_ROLES_INCLUDE = {
  roles: {
    orderBy: { id: 'asc' as const },
    take: 100,
    include: {
      department: true,
      role: {
        include: {
          permissions: {
            orderBy: { id: 'asc' as const },
            take: 500,
            include: { permission: true },
          },
        },
      },
    },
  },
  primaryDepartment: true,
} as const;

/** 按 id 加载带角色/权限树的用户（与登录路由 include 完全一致）。 */
export async function loadUserWithRoles(prisma: PrismaClient, userId: string) {
  return prisma.userAccount.findFirst({
    where: { id: userId, deletedAt: null },
    include: BOUNDED_USER_ROLES_INCLUDE,
  });
}

const normalizeOptCompanyId = (companyId?: string | null): string | null | undefined =>
  companyId === undefined ? undefined : (typeof companyId === 'string' && companyId.trim() ? companyId.trim() : null);

/** Project department metadata from the same company as the loaded role grant. */
export function companyScopedUser(user: any, companyId?: string | null) {
  const cid = normalizeOptCompanyId(companyId);
  if (cid === null) {
    const legacyRoles = (user.roles || []).filter((r: any) => (r.role?.companyId ?? null) === null);
    if (!legacyRoles.length) return { ...user, roles: [], primaryDepartment: null, primaryDeptId: null };
    return { ...user, roles: legacyRoles };
  }
  if (!cid) return user;
  const roles = (user.roles || []).filter((r: any) => r.role?.companyId === cid);
  const department = roles.find((r: any) => r.department?.companyId === cid)?.department
    ?? (user.primaryDepartment?.companyId === cid ? user.primaryDepartment : null);
  return { ...user, roles, primaryDepartment: department, primaryDeptId: department?.id ?? null };
}

/** Compatibility projection only; it cannot certify a current DB grant load. */
export function buildAuthTokenPayload(user: any, companyId?: string | null): TokenPayload {
  // 指定公司时只取该公司的角色；显式传入 null/空白串时仅匹配未归属公司的旧单库角色（严禁泄露任何真实公司 UUID 角色）。
  // 未指定公司（undefined，历史会话 / 兼容投影）保持原行为。
  const cid = normalizeOptCompanyId(companyId);
  const scopedUser = companyScopedUser(user, cid);
  const scopedRoles = cid === null
    ? (user.roles || []).filter((ur: any) => (ur.role?.companyId ?? null) === null)
    : cid
      ? (user.roles || []).filter((ur: any) => (ur.role?.companyId ?? null) === cid)
      : (user.roles || []);
  const { legacy: roles, newRoleIds } = userRolesToLegacyAgentRoles(
    scopedRoles.map((ur: any) => ({ roleId: ur.roleId, role: ur.role })),
  );
  const permissions = collectPermissionScopes(scopedRoles);
  const departmentIds = scopedRoles.map((ur: any) => ur.departmentId).filter(Boolean) as string[];
  const isDepartmentHead = deriveIsDepartmentHead(scopedUser);
  return {
    userId: user.id,
    ...(typeof user.metadata?.credentialVersion === 'string' ? {credentialVersion:user.metadata.credentialVersion} : {}),
    ...(cid ? { companyId: cid } : {}),
    displayName: user.displayName,
    roles,
    roleIds: newRoleIds,
    permissions,
    ...(isDepartmentHead ? { isDepartmentHead: true } : {}),
    departmentIds: cid === null && scopedRoles.length === 0 ? [] : (departmentIds.length ? departmentIds : [scopedUser.primaryDeptId || 'company']),
  };
}

/**
 * Runtime login/me/refresh/dev-login builder. The user MUST come from a current
 * DB query with roles -> role -> permissions -> permission included. Only after
 * the additional personal-grant query succeeds do we stamp a loaded snapshot.
 */
export async function buildLoadedAuthTokenPayload(prisma: PrismaClient, user: any, companyId?: string | null, platformCompany?: PlatformCompanyContext): Promise<TokenPayload> {
  if (user.status !== 'active' || user.deletedAt != null) throw new Error('AUTHORIZATION_ACCOUNT_INACTIVE');
  const normalizedCompanyId = normalizeOptCompanyId(companyId);
  // 请求里的“平台人员进入公司”上下文只属于平台人员本人；重载其他账号（如审批候选人）时按普通成员计算。
  const supportActor = currentPlatformCompanyActorId();
  const contextSupport = user.platformRole === 'platform_admin' && (!supportActor || supportActor === user.id)
    ? currentPlatformCompanyContext()
    : undefined;
  const activeSupport = platformCompany ?? (normalizedCompanyId === undefined || normalizedCompanyId === contextSupport?.companyId ? contextSupport : undefined);
  if (activeSupport) {
    const acting = await platformCompanyUser(prisma, user, activeSupport, normalizedCompanyId === undefined ? activeSupport.companyId : normalizedCompanyId);
    const payload = buildAuthTokenPayload(acting, activeSupport.companyId);
    return { ...payload, platformCompany: activeSupport, ...departmentAuthorization(acting, payload.roleIds || [], payload.permissions, activeSupport.companyId), authorizationLoaded: true };
  }
  if (!Array.isArray(user.roles) || user.roles.some((ur: any) => !Array.isArray(ur.role?.permissions))) {
    throw new Error('AUTHORIZATION_ROLE_TREE_NOT_LOADED');
  }
  // 未显式指定公司时沿用请求级会话公司，避免各处重载把别家公司的角色也算进来。
  const scopedCompany = normalizedCompanyId !== undefined ? normalizedCompanyId : normalizeOptCompanyId(currentCompanyId());
  await validateCompanySession(prisma, user, scopedCompany);
  const payload = buildAuthTokenPayload(!scopedCompany && user.platformRole === 'platform_admin' ? { ...user, roles: [], primaryDepartment: null, primaryDeptId: null } : user, scopedCompany);
  user = companyScopedUser(user, scopedCompany);
  const platformOnly = !scopedCompany && user.platformRole === 'platform_admin';
  const permissions = platformOnly ? [] : await loadEffectivePermissionScopes(prisma, user.id, payload.permissions, scopedCompany);
  return { ...payload, ...(platformOnly ? { platformOnly: true } : {}), ...departmentAuthorization(user, payload.roleIds || [], permissions, scopedCompany), authorizationLoaded: true };
}

/**
 * 平台权限来自当前平台身份，不依赖客户公司的角色配置或服务状态。
 * 仍绑定明确公司，每次请求重载身份；公司管理页面不开放业务执行接口。
 */
export async function platformCompanyUser(prisma: PrismaClient, user: any, platformCompany: PlatformCompanyContext, companyId: string | null) {
  if (user.platformRole !== 'platform_admin' || !platformCompany.companyId || platformCompany.companyId !== companyId) {
    throw new CompanyAccessError('PLATFORM_COMPANY_ACCESS_DENIED', '请从平台管理选择公司。', 403);
  }
  const db = prisma as any;
  const company = await db.company.findFirst({ where: { id: companyId }, select: { id: true } });
  if (!company) throw new CompanyAccessError('COMPANY_ACCESS_DENIED', '公司不存在。');
  const roleId = `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${companyId}`;
  const role = { id: roleId, companyId, code: SYSTEM_ROLE_IDS.SUPER_ADMIN, name: '平台管理员', permissions: Object.keys(PERMISSION_SCOPES).map(scope => ({ permission: { scope } })) };
  return { ...user, roles: [{ roleId, role, departmentId: null, department: null }], primaryDepartment: null, primaryDeptId: null };
}
