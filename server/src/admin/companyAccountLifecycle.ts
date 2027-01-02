import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { revokeAllSessions } from '../auth/sessionRevocation';
import { invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { invalidateTeamMembershipCache } from '../teams/teamShareService';
import { SYSTEM_ROLE_IDS, systemRoleCode } from '../_shared/rolePermissionMatrix';
import { companyAdministratorIds } from '../auth/companyAdministration';
import { resolveAuditActorId } from '../audit/routeAudit';

export class CompanyAccountError extends Error {
  constructor(message: string, public statusCode: number, public code: string) { super(message); }
}

/** Company access changes must not enable or disable an identity in another company. */
export async function setCompanyAccountAccess(prisma: PrismaClient, input: {
  companyId: string; userId: string; actorId: string; enabled: boolean; isPlatformCompany?: boolean; actorIsOwner?: boolean;
}) {
  if (!input.enabled && input.userId === input.actorId) throw new CompanyAccountError('不能停用自己。', 400, 'SELF_DISABLE');
  const changed = await prisma.$transaction(async tx => {
    // Serialize capacity changes with platform member operations; use FOR NO KEY UPDATE to avoid AB-BA 40P01 deadlocks with AuditLog_companyId_fkey FOR KEY SHARE.
    await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${input.companyId}::uuid FOR NO KEY UPDATE`;
    // 严格遵守全局锁序 Company → Department → Team → UserAccount，杜绝与 hr/route 团队写并发 40P01 死锁及 metadata Lost Update。
    if (typeof tx.$queryRaw === 'function') {
      if (!input.enabled) {
        await tx.$queryRaw`SELECT "id" FROM "Department" WHERE "companyId" = ${input.companyId}::uuid AND "headId" = ${input.userId} ORDER BY "id" ASC FOR NO KEY UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "leaderId" = ${input.userId} AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${input.companyId}::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE`;
      }
      await tx.$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${input.userId} AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${input.companyId}::uuid) FOR NO KEY UPDATE`;
    }
    const member = await tx.companyMember.findUnique({
      where: { companyId_userId: { companyId: input.companyId, userId: input.userId } },
      include: { company: true, user: true },
    });
    if (!member || !['active', 'suspended'].includes(member.status)) throw new CompanyAccountError('账号不存在。', 404, 'NOT_FOUND');
    const isSuperAdminRoleEntry = (ur: any) => Boolean(
      ur?.role?.code === SYSTEM_ROLE_IDS.SUPER_ADMIN
      || ur?.role?.id === `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${input.companyId}`
      || (typeof ur?.roleId === 'string' && systemRoleCode(ur.roleId) === SYSTEM_ROLE_IDS.SUPER_ADMIN),
    );
    if (!input.isPlatformCompany) {
      if (member.company && member.company.status !== undefined && member.company.status !== 'active') {
        throw new CompanyAccountError('公司已停用，无法变更成员访问状态。', 409, 'COMPANY_INACTIVE');
      }
      if ((member.user as any)?.platformRole === 'platform_admin') {
        throw new CompanyAccountError('平台管理员账号只能由平台管理员维护。', 403, 'FORBIDDEN');
      }
      let liveActorIsOwner = input.actorIsOwner !== false;
      if (typeof tx.userRole?.findFirst === 'function') {
        const actorOwnerLink = await tx.userRole.findFirst({
          where: {
            userId: input.actorId,
            role: {
              companyId: input.companyId,
              OR: [{ code: SYSTEM_ROLE_IDS.SUPER_ADMIN }, { id: `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${input.companyId}` }],
            },
          },
          select: { id: true },
        });
        liveActorIsOwner = input.actorIsOwner !== false && Boolean(actorOwnerLink);
        const configuredAdmins = companyAdministratorIds((member.company as any)?.settings);
        const actorCanManage = liveActorIsOwner
          || configuredAdmins.includes(input.actorId)
          || Boolean(await tx.userRole.findFirst({
            where: {
              userId: input.actorId,
              role: {
                companyId: input.companyId,
                OR: [
                  { code: { in: [SYSTEM_ROLE_IDS.SUPER_ADMIN, SYSTEM_ROLE_IDS.ADMIN] } },
                  { id: { in: [`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${input.companyId}`, `${SYSTEM_ROLE_IDS.ADMIN}@${input.companyId}`] } },
                  { permissions: { some: { permission: { scope: 'users:admin' } } } },
                ],
              },
            },
            select: { id: true },
          }));
        if (!actorCanManage) {
          throw new CompanyAccountError('当前账号的管理权限已变更，无权变更成员访问状态。', 403, 'FORBIDDEN');
        }
      }
      if (!liveActorIsOwner && typeof tx.userRole?.findMany === 'function') {
        const currentTargetRoles = await tx.userRole.findMany({
          where: { userId: input.userId, role: { companyId: input.companyId } },
          include: { role: true },
          orderBy: { id: 'asc' },
          take: 201,
        });
        if (Array.isArray(currentTargetRoles)) {
          if (currentTargetRoles.length > 200) {
            throw new CompanyAccountError('目标账号岗位记录超出安全上限，请联系管理员核对。', 503, 'AUTHORIZATION_UNAVAILABLE');
          }
          if (currentTargetRoles.some(isSuperAdminRoleEntry)) {
            throw new CompanyAccountError('老板账号只能由老板本人维护。', 403, 'FORBIDDEN');
          }
        }
      }
    }
    if (input.enabled && (member.company.status !== 'active' || member.user.status !== 'active' || member.user.deletedAt !== null)) {
      throw new CompanyAccountError('账号或公司已停用，无法恢复公司访问。', 409, 'ACCOUNT_UNAVAILABLE');
    }
    if (input.enabled) {
      const employment = await tx.employeeProfile.findFirst({ where: { companyId: input.companyId, userId: input.userId, deletedAt: null } });
      if (employment && ['Suspended', 'Resigned', 'Terminated'].includes(employment.employmentStatus)) {
        throw new CompanyAccountError('请在人事管理中办理复职或返聘。', 409, 'EMPLOYMENT_RESTORATION_REQUIRED');
      }
    }
    const status = input.enabled ? 'active' : 'suspended';
    if (member.status === status) return false;
    if (input.isPlatformCompany) {
      if (typeof tx.userAccount?.findUnique === 'function') {
        const platformActor = await tx.userAccount.findUnique({
          where: { id: input.actorId },
          select: { status: true, deletedAt: true, platformRole: true },
        });
        // Unconfigured vi.fn() returns undefined in unit mocks; explicit null or inactive/non-platform fails closed.
        if (platformActor === null || (platformActor && (platformActor.status !== 'active' || platformActor.deletedAt != null || platformActor.platformRole !== 'platform_admin'))) {
          throw new CompanyAccountError('平台管理权限已失效。', 403, 'FORBIDDEN');
        }
      }
    } else if (typeof tx.companyMember?.findUnique === 'function') {
      // 锁内复核非平台发起人仍为本公司在用成员（无论启用或停用），防止已撤销成员恢复账号或两位总经理并发互停。
      const actorMember = await tx.companyMember.findUnique({
        where: { companyId_userId: { companyId: input.companyId, userId: input.actorId } },
        include: { user: true },
      });
      if (actorMember === null || (actorMember && (actorMember.status !== 'active' || (actorMember.user && (actorMember.user.status !== 'active' || actorMember.user.deletedAt != null))))) {
        throw new CompanyAccountError('当前账号已无权操作该公司成员。', 401, 'SESSION_REVOKED');
      }
    }
    if (!input.enabled) {
      // 保护公司最后一位活跃总经理（LAST_OWNER）与最后一位管理员（LAST_ADMIN），防平台误停或并发互停锁死租户。
      if (typeof tx.userRole?.findMany === 'function' && typeof tx.companyMember?.count === 'function') {
        const targetRoles = await tx.userRole.findMany({
          where: { userId: input.userId, role: { companyId: input.companyId } },
          include: { role: true },
          orderBy: { id: 'asc' },
          take: 201,
        });
        if (targetRoles.length > 200) {
          throw new CompanyAccountError('目标账号岗位记录超出安全上限，请联系管理员核对。', 503, 'AUTHORIZATION_UNAVAILABLE');
        }
        const isSuperAdminRole = (role: any) => role?.code === SYSTEM_ROLE_IDS.SUPER_ADMIN || role?.id === `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${input.companyId}`;
        const isAdminRole = (role: any) => isSuperAdminRole(role) || role?.code === SYSTEM_ROLE_IDS.ADMIN || role?.id === `${SYSTEM_ROLE_IDS.ADMIN}@${input.companyId}`;
        const isTargetSuperAdmin = targetRoles.some((ur: any) => ur.role && isSuperAdminRole(ur.role));
        const isTargetAdmin = targetRoles.some((ur: any) => ur.role && isAdminRole(ur.role));
        const rawSettings = (member.company as any)?.settings;
        const administrators = Array.isArray(rawSettings?.administratorIds)
          ? rawSettings.administratorIds.filter((v: unknown): v is string => typeof v === 'string')
          : [];
        const isConfiguredAdmin = administrators.includes(input.userId);
        if (isTargetSuperAdmin) {
          const otherSuperAdmins = await tx.companyMember.count({
            where: {
              companyId: input.companyId,
              status: 'active',
              userId: { not: input.userId },
              user: {
                status: 'active',
                deletedAt: null,
                roles: {
                  some: {
                    role: {
                      companyId: input.companyId,
                      OR: [
                        { code: SYSTEM_ROLE_IDS.SUPER_ADMIN },
                        { id: `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${input.companyId}` },
                      ],
                    },
                  },
                },
              },
            },
          });
          if (otherSuperAdmins === 0) {
            throw new CompanyAccountError('不能停用公司的最后一位总经理，请先安排接替人。', 409, 'LAST_OWNER');
          }
        }
        if (isTargetAdmin || isConfiguredAdmin) {
          const otherAdmins = await tx.companyMember.count({
            where: {
              companyId: input.companyId,
              status: 'active',
              userId: { not: input.userId },
              user: {
                status: 'active',
                deletedAt: null,
                OR: [
                  ...(administrators.length ? [{ id: { in: administrators } }] : []),
                  {
                    roles: {
                      some: {
                        role: {
                          companyId: input.companyId,
                          OR: [
                            { code: { in: [SYSTEM_ROLE_IDS.SUPER_ADMIN, SYSTEM_ROLE_IDS.ADMIN] } },
                            { id: { in: [`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${input.companyId}`, `${SYSTEM_ROLE_IDS.ADMIN}@${input.companyId}`] } },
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
            throw new CompanyAccountError('不能停用公司的最后一位管理员或总经理，请先安排接替人。', 409, 'LAST_ADMIN');
          }
        }
      }
    }
    if (input.enabled && member.company.seatLimit !== null) {
      const used = await tx.companyMember.count({ where: { companyId: input.companyId, status: 'active', user: { status: 'active', deletedAt: null } } });
      if (used >= member.company.seatLimit) throw new CompanyAccountError('公司席位已用完。', 409, 'SEAT_LIMIT_REACHED');
    }
    await tx.companyMember.update({ where: { id: member.id }, data: { status } });
    if (!input.enabled) {
      await tx.department.updateMany({ where: { companyId: input.companyId, headId: input.userId }, data: { headId: null } });
      await tx.team.updateMany({ where: { leaderId: input.userId, department: { companyId: input.companyId } }, data: { leaderId: null } });
      if (typeof (tx as any).teamMember?.updateMany === 'function') {
        await (tx as any).teamMember.updateMany({
          where: { userId: input.userId, leftAt: null, team: { department: { companyId: input.companyId } } },
          data: { leftAt: new Date() },
        });
      }
      if (typeof (tx as any).orderApprovalAuthority?.updateMany === 'function') {
        await (tx as any).orderApprovalAuthority.updateMany({
          where: { companyId: input.companyId, userId: input.userId, active: true },
          data: { active: false },
        });
      }
      if (typeof (tx as any).userPermissionOverrides?.updateMany === 'function') {
        await (tx as any).userPermissionOverrides.updateMany({
          where: { companyId: input.companyId, userId: input.userId, isActive: true },
          data: { isActive: false },
        });
      }
      const rawSettings = (member.company as any)?.settings;
      const administrators = Array.isArray(rawSettings?.administratorIds)
        ? rawSettings.administratorIds.filter((v: unknown): v is string => typeof v === 'string')
        : [];
      if (administrators.includes(input.userId) && typeof (tx as any).company?.update === 'function') {
        const prevSettings = rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings)
          ? rawSettings as Record<string, unknown>
          : {};
        await (tx as any).company.update({
          where: { id: input.companyId },
          data: { settings: { ...prevSettings, administratorIds: administrators.filter((id: string) => id !== input.userId) } as any },
        });
      }
    }
    // 停用与恢复都作废该账号已签发的令牌，否则停用前的令牌会在恢复后复活（账号级撤销，其他公司的会话也须重新登录）。
    await tx.userAccount.update({ where: { id: input.userId }, data: { metadata: revokeAllSessions(member.user.metadata) as any } });
    const resolvedActor = await resolveAuditActorId(tx, input.actorId);
    await tx.auditLog.create({ data: {
      id: randomUUID(), actorId: resolvedActor.actorId, action: input.enabled ? 'enable_company_account' : 'disable_company_account',
      targetType: 'UserAccount', targetId: input.userId, companyId: input.companyId,
      detail: {
        companyId: input.companyId,
        ...(resolvedActor.unknownClaim ? { rawActorId: resolvedActor.unknownClaim, unknownActorClaim: resolvedActor.unknownClaim } : {}),
      },
    } });
    return true;
  });
  if (changed) {
    invalidateAccountStatusCache(input.userId);
    invalidateTeamMembershipCache();
  }
}
