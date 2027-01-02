import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { SYSTEM_ROLE_IDS, systemRoleCode } from '../_shared/rolePermissionMatrix';
import { CompanyAccountError } from './companyAccountLifecycle';
import { initialGeneralManagerEligibility } from './initialGeneralManager';
import { invalidateTeamMembershipCache } from '../teams/teamShareService';
import { revokeAllSessions } from '../auth/sessionRevocation';
import { invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { companyAdministratorIds } from '../auth/companyAdministration';
import { resolveAuditActorId } from '../audit/routeAudit';

/** 允许归属公司顶层（departmentId 为 null）的系统岗位：公司级与跨部门共享职能岗位。 */
const MAX_USER_ROLES = 50;
const TOP_LEVEL_ROLE_CODES = new Set<string>([
  SYSTEM_ROLE_IDS.SUPER_ADMIN,
  SYSTEM_ROLE_IDS.ADMIN,
  SYSTEM_ROLE_IDS.FINANCE,
  SYSTEM_ROLE_IDS.QC,
  SYSTEM_ROLE_IDS.LOGISTICS,
]);

const MANAGEMENT_ROLE_CODES = new Set<string>([
  SYSTEM_ROLE_IDS.SUPER_ADMIN,
  SYSTEM_ROLE_IDS.ADMIN,
  SYSTEM_ROLE_IDS.SALES_MANAGER,
]);

function hasManagementRole(roles: Array<{ id: string; code?: string | null }>): boolean {
  return roles.some(role => MANAGEMENT_ROLE_CODES.has(role.code || systemRoleCode(role.id)));
}

function allowsCompanyTopLevel(roles: Array<{ id: string; code?: string | null }>): boolean {
  return roles.length > 0 && roles.every(role => TOP_LEVEL_ROLE_CODES.has(role.code || systemRoleCode(role.id)));
}

export async function saveCompanyAccountAssignment(prisma: PrismaClient, input: {
  companyId: string; userId: string; actorId: string; actorIsOwner: boolean; actorIsPlatform?: boolean;
  roles?: unknown; departmentId?: string | null; displayName?: unknown; email?: unknown;
}) {
  if (input.roles !== undefined && (!Array.isArray(input.roles) || input.roles.length > MAX_USER_ROLES || input.roles.some(role => typeof role !== 'string' || !role.trim()))) throw new CompanyAccountError('请选择有效岗位。', 400, 'INVALID_ROLE');
  if (input.departmentId !== undefined && input.departmentId !== null && (typeof input.departmentId !== 'string' || !input.departmentId.trim())) throw new CompanyAccountError('请选择有效部门。', 400, 'INVALID_DEPARTMENT');
  const normalizedInputDepartmentId = input.departmentId === undefined
    ? undefined
    : (input.departmentId === null ? null : input.departmentId.trim());
  const suppliedName = input.displayName !== undefined, suppliedEmail = input.email !== undefined;
  if (suppliedName && (typeof input.displayName !== 'string' || !input.displayName.trim() || input.displayName.trim().length > 120)) throw new CompanyAccountError('请填写有效姓名（不超过 120 个字）。', 400, 'VALIDATION_FAILED');
  if (suppliedEmail && (typeof input.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim()) || input.email.trim().length > 254)) throw new CompanyAccountError('请填写有效邮箱。', 400, 'VALIDATION_FAILED');
  const suppliedNormalizedEmail = suppliedEmail ? (input.email as string).trim().toLowerCase() : null;
  let shouldInvalidateAuthCache = false;
  await prisma.$transaction(async tx => {
    const platformActor = input.actorIsPlatform ? await tx.userAccount.findUnique({ where: { id: input.actorId }, select: { platformRole: true, status: true, deletedAt: true } }) : null;
    if (input.actorIsPlatform && (!platformActor || platformActor.platformRole !== 'platform_admin' || platformActor.status !== 'active' || platformActor.deletedAt != null)) throw new CompanyAccountError('平台管理权限已失效。', 403, 'FORBIDDEN');
    // 使用 FOR NO KEY UPDATE 串行化本公司写操作；严格遵守 Company → Department → Team → advisory_lock(email, 91) → UserAccount 全局锁序。
    await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${input.companyId}::uuid FOR NO KEY UPDATE`;
    if (input.departmentId !== undefined || input.roles !== undefined) {
      await tx.$queryRaw`SELECT "id" FROM "Department" WHERE "companyId" = ${input.companyId}::uuid AND "headId" = ${input.userId} ORDER BY "id" ASC FOR NO KEY UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "leaderId" = ${input.userId} AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${input.companyId}::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE`;
    }
    if (suppliedNormalizedEmail) {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${suppliedNormalizedEmail}, 91))`;
    }
    await tx.$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${input.userId} AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${input.companyId}::uuid) FOR NO KEY UPDATE`;
    const lockedCompany = typeof tx.company?.findUnique === 'function'
      ? await tx.company.findUnique({ where: { id: input.companyId }, select: { status: true, settings: true } })
      : undefined;
    if (!input.actorIsPlatform && (lockedCompany === null || (lockedCompany && lockedCompany.status !== undefined && lockedCompany.status !== 'active'))) {
      throw new CompanyAccountError('公司已停用或不存在，无法维护成员岗位。', 409, 'COMPANY_INACTIVE');
    }
    if (!input.actorIsPlatform) {
      const actorMember = await tx.companyMember.findUnique({
        where: { companyId_userId: { companyId: input.companyId, userId: input.actorId } },
        include: { user: { select: { status: true, deletedAt: true } } },
      });
      if (!actorMember || actorMember.status !== 'active' || (actorMember.user && (actorMember.user.status !== 'active' || actorMember.user.deletedAt != null))) {
        throw new CompanyAccountError('当前操作人公司访问已失效。', 403, 'FORBIDDEN');
      }
    }
    const target = await tx.userAccount.findUnique({ where: { id: input.userId } });
    const member = await tx.companyMember.findUnique({ where: { companyId_userId: { companyId: input.companyId, userId: input.userId } } });
    if (!target || !member || !['active', 'pending', 'suspended'].includes(member.status)) throw new CompanyAccountError('账号不存在。', 404, 'NOT_FOUND');
    if (!input.actorIsPlatform && (target as any).platformRole === 'platform_admin') {
      throw new CompanyAccountError('平台管理员账号只能由平台管理员维护。', 403, 'FORBIDDEN');
    }
    const previous = await tx.userRole.findMany({
      where: { userId: input.userId, role: { companyId: input.companyId } },
      orderBy: { id: 'asc' },
      take: 201,
    });
    if (previous.length > 200) {
      throw new CompanyAccountError('账号现有岗位记录超出安全上限，请联系管理员核对。', 503, 'AUTHORIZATION_UNAVAILABLE');
    }
    const roleIds = input.roles === undefined ? previous.map(role => role.roleId) : [...new Set(input.roles as string[])];
    if (input.roles !== undefined && roleIds.length === 0) {
      throw new CompanyAccountError('请为账号选择一个有效岗位。', 400, 'INVALID_ROLE');
    }
    if (input.roles !== undefined && roleIds.length > 200) {
      throw new CompanyAccountError('单次指定的岗位数量超出上限。', 400, 'INVALID_ROLE');
    }
    const owns = (roles: string[]) => roles.some(role => systemRoleCode(role) === SYSTEM_ROLE_IDS.SUPER_ADMIN);
    const isAdminRole = (roles: string[]) => roles.some(role => {
      const code = systemRoleCode(role);
      return code === SYSTEM_ROLE_IDS.SUPER_ADMIN || code === SYSTEM_ROLE_IDS.ADMIN;
    });
    const hadOwner = owns(previous.map(role => role.roleId));
    const wantsOwner = owns(roleIds);
    const hadAdmin = isAdminRole(previous.map(role => role.roleId));
    const wantsAdmin = isAdminRole(roleIds);
    let verifiedActorIsOwner = Boolean(input.actorIsPlatform && input.actorIsOwner);
    if (!input.actorIsPlatform) {
      const configuredAdmins = companyAdministratorIds(lockedCompany?.settings);
      if (input.actorId === input.userId) {
        const hasLiveAuthLookup = typeof tx.userRole?.findFirst === 'function' || lockedCompany !== undefined;
        const actorHasCustomAdmin = typeof tx.userRole?.findFirst === 'function'
          ? Boolean(await tx.userRole.findFirst({
              where: {
                userId: input.actorId,
                role: { companyId: input.companyId, permissions: { some: { permission: { scope: 'users:admin' } } } },
              },
              select: { id: true },
            }))
          : false;
        const actorHasUsersAdmin = hadOwner || hadAdmin || configuredAdmins.includes(input.actorId) || actorHasCustomAdmin;
        const canBootstrapGm = !hadOwner && wantsOwner && await initialGeneralManagerEligibility(tx, input.companyId, input.actorId) === 'allowed';
        if (hasLiveAuthLookup && !actorHasUsersAdmin && !canBootstrapGm) {
          throw new CompanyAccountError('当前账号的管理权限已变更，无权维护成员岗位。', 403, 'FORBIDDEN');
        }
        verifiedActorIsOwner = Boolean(input.actorIsOwner) && hadOwner;
      } else if (typeof tx.userRole?.findFirst === 'function') {
        const actorOwnerRole = await tx.userRole.findFirst({
          where: {
            userId: input.actorId,
            role: {
              companyId: input.companyId,
              OR: [{ code: SYSTEM_ROLE_IDS.SUPER_ADMIN }, { id: `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${input.companyId}` }],
            },
          },
          select: { id: true },
        });
        const actorIsLiveOwner = Boolean(actorOwnerRole);
        const actorHasUsersAdmin = actorIsLiveOwner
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
        const canBootstrapGm = !hadOwner && wantsOwner && await initialGeneralManagerEligibility(tx, input.companyId, input.actorId) === 'allowed';
        if (!actorHasUsersAdmin && !canBootstrapGm) {
          throw new CompanyAccountError('当前账号的管理权限已变更，无权维护成员岗位。', 403, 'FORBIDDEN');
        }
        verifiedActorIsOwner = Boolean(input.actorIsOwner) && actorIsLiveOwner;
      } else {
        verifiedActorIsOwner = Boolean(input.actorIsOwner);
      }
    }
    let initialGeneralManager = false;
    if ((hadOwner || wantsOwner) && !verifiedActorIsOwner) {
      if (!hadOwner && wantsOwner && await initialGeneralManagerEligibility(tx, input.companyId, input.actorId) === 'allowed') {
        initialGeneralManager = true;
      } else {
        throw new CompanyAccountError('总经理账号只能由总经理维护。', 403, 'FORBIDDEN');
      }
    }
    if (hadOwner && !wantsOwner && typeof tx.companyMember?.count === 'function') {
      const otherOwners = await tx.companyMember.count({
        where: {
          companyId: input.companyId,
          status: 'active',
          userId: { not: input.userId },
          user: {
            status: 'active',
            deletedAt: null,
            roles: { some: { role: { companyId: input.companyId, code: SYSTEM_ROLE_IDS.SUPER_ADMIN } } },
          },
        },
      });
      if (otherOwners === 0) {
        throw new CompanyAccountError('不能移除公司的最后一位总经理，请先安排接替人。', 409, 'LAST_OWNER');
      }
    }
    if (hadAdmin && !wantsAdmin && typeof tx.companyMember?.count === 'function') {
      const companyRow = typeof tx.company?.findUnique === 'function'
        ? await tx.company.findUnique({ where: { id: input.companyId }, select: { settings: true } })
        : null;
      const administrators = companyAdministratorIds(companyRow?.settings);
      if (!administrators.includes(input.userId)) {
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
          throw new CompanyAccountError('不能移除公司的最后一位管理员或总经理，请先安排接替人。', 409, 'LAST_ADMIN');
        }
      }
    }
    const roles = await tx.role.findMany({
      where: { id: { in: roleIds }, companyId: input.companyId },
      orderBy: { id: 'asc' },
      take: roleIds.length + 1,
    });
    if (roles.length > roleIds.length) {
      throw new CompanyAccountError('岗位数据异常，请联系管理员核对。', 503, 'AUTHORIZATION_UNAVAILABLE');
    }
    if (roles.length !== roleIds.length) throw new CompanyAccountError('岗位不存在。', 400, 'INVALID_ROLE');
    if (roleIds.length > 1) throw new CompanyAccountError('每个账号只设一个岗位。', 400, 'INVALID_ROLE');
    const rawBeforeDepartment = previous.find(role => role.departmentId)?.departmentId ?? null;
    const rawDepartmentId = normalizedInputDepartmentId === undefined ? rawBeforeDepartment : normalizedInputDepartmentId;
    const topLevelTarget = allowsCompanyTopLevel(roles);
    let departmentId = rawDepartmentId;
    let normalizedFromRoot = false;
    if (departmentId) {
      const activeSubDept = await tx.department.findFirst({ where: { id: departmentId, companyId: input.companyId, status: 'active', parentId: { not: null } } });
      if (!activeSubDept) {
        const isCompanyRoot = topLevelTarget && Boolean(await tx.department.findFirst({ where: { id: departmentId, companyId: input.companyId, status: 'active', parentId: null } }));
        if (!isCompanyRoot) throw new CompanyAccountError('请选择本公司部门。', 400, 'INVALID_DEPARTMENT');
        departmentId = null;
        normalizedFromRoot = true;
      }
    } else if (!topLevelTarget && (normalizedInputDepartmentId !== undefined || input.roles !== undefined)) {
      throw new CompanyAccountError('请选择本公司部门。', 400, 'INVALID_DEPARTMENT');
    }
    let beforeDepartment = rawBeforeDepartment;
    if (normalizedFromRoot && rawBeforeDepartment === rawDepartmentId) {
      beforeDepartment = null;
    } else if (beforeDepartment && departmentId === null && topLevelTarget) {
      const beforeIsRoot = Boolean(await tx.department.findFirst({ where: { id: beforeDepartment, companyId: input.companyId, status: 'active', parentId: null } }));
      if (beforeIsRoot) beforeDepartment = null;
    }
    if (input.userId === input.actorId && owns(previous.map(role => role.roleId)) && !owns(roleIds)) throw new CompanyAccountError('不能移除自己的总经理权限。', 409, 'SELF_OWNER_REQUIRED');
    const jobChanged = [...previous.map(role => role.roleId)].sort().join() !== [...roleIds].sort().join();
    const departmentChanged = departmentId !== beforeDepartment;
    // 已建员工档案的人，部门与岗位都经人事“调岗 / 晋升”办理，留下在职变动记录。
    if ((departmentChanged || jobChanged) && await tx.employeeProfile.findFirst({ where: { companyId: input.companyId, userId: input.userId, deletedAt: null } })) throw new CompanyAccountError('请在人事管理中办理调岗。', 409, 'EMPLOYMENT_TRANSFER_REQUIRED');
    const displayName = suppliedName ? (input.displayName as string).trim() : target.displayName;
    const normalizedEmail = suppliedEmail ? (input.email as string).trim().toLowerCase() : target.email;
    const email = normalizedEmail === target.email?.toLowerCase() ? target.email : normalizedEmail;
    const emailChanged = email !== target.email;
    const shouldRevokeSessions = emailChanged || jobChanged || departmentChanged;
    let sessionsRevoked = false;
    if (displayName !== target.displayName || emailChanged) {
      const companies = await tx.companyMember.count({ where: { userId: input.userId, status: { in: ['active', 'pending', 'suspended'] } } });
      if (companies > 1 && !platformActor) throw new CompanyAccountError('跨公司账号资料由本人或平台管理员维护。', 403, 'PLATFORM_ACCOUNT_REQUIRED');
      if (emailChanged && email && typeof (tx.userAccount as any)?.findFirst === 'function') {
        const duplicate = await tx.userAccount.findFirst({
          where: { email: { equals: email, mode: 'insensitive' }, id: { not: input.userId } },
          select: { id: true },
        });
        if (duplicate) throw new CompanyAccountError('该邮箱已被其他账号使用，请换一个邮箱。', 409, 'DUPLICATE');
      }
      try {
        await tx.userAccount.update({
          where: { id: input.userId },
          data: {
            displayName,
            email,
            ...(shouldRevokeSessions ? { metadata: revokeAllSessions(target.metadata) as any } : {}),
          },
        });
        if (shouldRevokeSessions) sessionsRevoked = true;
      } catch (err: any) {
        if (err?.code === 'P2002') throw new CompanyAccountError('该邮箱已被其他账号使用，请换一个邮箱。', 409, 'DUPLICATE');
        throw err;
      }
      if (shouldRevokeSessions) shouldInvalidateAuthCache = true;
      if (emailChanged && typeof (tx as any)?.userVerificationCode?.deleteMany === 'function') {
        const oldEmail = target.email?.trim().toLowerCase();
        await tx.userVerificationCode.deleteMany({
          where: {
            OR: [
              { id: { in: [`access:invite:${input.userId}`, `access:recovery:${input.userId}`] } },
              ...(oldEmail ? [{ email: oldEmail, purpose: { in: ['account-access-invite', 'account-access-recovery'] } }] : []),
            ],
          },
        });
      }
    }
    await tx.userRole.deleteMany({ where: { userId: input.userId, role: { companyId: input.companyId } } });
    for (const role of roles) await tx.userRole.create({ data: { id: randomUUID(), userId: input.userId, roleId: role.id, departmentId } });
    if (initialGeneralManager) {
      const company = await tx.company.findUnique({ where: { id: input.companyId }, select: { settings: true } });
      const prevSettings = company?.settings && typeof company.settings === 'object' && !Array.isArray(company.settings)
        ? company.settings as Record<string, unknown> : {};
      await tx.company.update({
        where: { id: input.companyId },
        data: { settings: { ...prevSettings, generalManagerAppointedAt: new Date().toISOString() } },
      });
    }
    const currentPrimaryDeptId = target.primaryDeptId ?? null;
    if ((departmentChanged || rawBeforeDepartment !== departmentId) && currentPrimaryDeptId !== departmentId) {
      // 多公司账号不可覆盖归属他司的 primaryDeptId：仅当原 primaryDeptId 为空或属于当前公司时同步更新。
      const canSyncPrimary = !currentPrimaryDeptId
        || Boolean(await tx.department.findFirst({ where: { id: currentPrimaryDeptId, companyId: input.companyId }, select: { id: true } }));
      if (canSyncPrimary) {
        await tx.userAccount.update({
          where: { id: input.userId },
          data: {
            primaryDeptId: departmentId,
            ...(shouldRevokeSessions && !sessionsRevoked ? { metadata: revokeAllSessions(target.metadata) as any } : {}),
          },
        });
        if (shouldRevokeSessions && !sessionsRevoked) {
          sessionsRevoked = true;
          shouldInvalidateAuthCache = true;
        }
      }
    }
    if (shouldRevokeSessions && !sessionsRevoked && typeof tx.userAccount?.update === 'function') {
      await tx.userAccount.update({
        where: { id: input.userId },
        data: { metadata: revokeAllSessions(target.metadata) as any },
      });
      sessionsRevoked = true;
      shouldInvalidateAuthCache = true;
    }
    if (departmentChanged) {
      const elsewhere = { department: { companyId: input.companyId }, ...(departmentId ? { departmentId: { not: departmentId } } : {}) };
      await tx.department.updateMany({
        where: { companyId: input.companyId, headId: input.userId, ...(departmentId ? { id: { not: departmentId } } : {}) },
        data: { headId: null },
      });
      await tx.team.updateMany({ where: { leaderId: input.userId, ...elsewhere }, data: { leaderId: null } });
      await tx.teamMember.updateMany({ where: { userId: input.userId, leftAt: null, team: elsewhere }, data: { leftAt: new Date() } });
      if (typeof (tx as any).orderApprovalAuthority?.updateMany === 'function') {
        await (tx as any).orderApprovalAuthority.updateMany({
          where: { companyId: input.companyId, userId: input.userId, active: true },
          data: { active: false },
        });
      }
    }
    if (jobChanged) {
      // 变更岗位（无论是否同时调整部门）：撤销旧岗位的主单审批资格与个人权限覆写；若新岗位非管理岗，同步卸任本公司内全部部门主管（25+ 派生权限）与小组长。
      if (!departmentChanged && typeof (tx as any).orderApprovalAuthority?.updateMany === 'function') {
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
      if (!hasManagementRole(roles)) {
        await tx.department.updateMany({ where: { companyId: input.companyId, headId: input.userId }, data: { headId: null } });
        await tx.team.updateMany({ where: { leaderId: input.userId, department: { companyId: input.companyId } }, data: { leaderId: null } });
        if (typeof (tx as any).teamMember?.updateMany === 'function') {
          await (tx as any).teamMember.updateMany({
            where: { userId: input.userId, role: 'leader', leftAt: null, team: { department: { companyId: input.companyId } } },
            data: { role: 'member' },
          });
        }
      }
    }
    const resolvedActor = await resolveAuditActorId(tx, input.actorId);
    await tx.auditLog.create({ data: { id: randomUUID(), actorId: resolvedActor.actorId, action: 'update_account_assignment', targetType: 'UserAccount', targetId: input.userId, companyId: input.companyId,
      detail: { companyId: input.companyId, departmentId, roleIds, identityChanged: displayName !== target.displayName || email !== target.email, ...(initialGeneralManager ? { initialGeneralManager: true } : {}), ...(resolvedActor.unknownClaim ? { rawActorId: resolvedActor.unknownClaim, unknownActorClaim: resolvedActor.unknownClaim } : {}) } } });
  });
  if (shouldInvalidateAuthCache) invalidateAccountStatusCache(input.userId);
  invalidateTeamMembershipCache();
}
