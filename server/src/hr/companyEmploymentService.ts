import { randomUUID } from 'node:crypto';
import { isCalendarDay } from '../shared/mistBusinessClock';
import type { Prisma, PrismaClient } from '@prisma/client';
import { HrError, type EmploymentEventType } from './hrService';
import { revokeAllSessions } from '../auth/sessionRevocation';
import { invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { invalidateTeamMembershipCache } from '../teams/teamShareService';
import { SYSTEM_ROLE_IDS, systemRoleCode } from '../_shared/rolePermissionMatrix';
import { companyAdministratorIds } from '../auth/companyAdministration';
import { loadEffectivePermissionScopes } from '../auth/permissionService';
import { resolveAuditActorId } from '../audit/routeAudit';

/** 允许归属公司顶层（toDeptId 为 null）的系统岗位：公司级与跨部门共享职能岗位（与 companyAccountAssignment.ts 同口径）。 */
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

function isManagementRole(role: { id?: string | null; code?: string | null } | null | undefined): boolean {
  if (!role) return false;
  const code = role.code || (role.id ? systemRoleCode(role.id) : '');
  return MANAGEMENT_ROLE_CODES.has(code);
}

function allowsCompanyTopLevel(role: { id: string; code?: string | null }): boolean {
  return TOP_LEVEL_ROLE_CODES.has(role.code || systemRoleCode(role.id));
}

type Tx = Prisma.TransactionClient;
type ProfileInput = {
  userId: string; positionId?: string | null; hireDate?: string; regularDate?: string | null;
  contractType?: string | null; contractEnd?: string | null; phone?: string | null;
  emergencyContact?: string | null; workLocation?: string | null; notes?: string | null;
  employmentStatus?: string;
};
type EventInput = {
  userId: string; type: EmploymentEventType; effectiveDate: string; fromDeptId?: string | null;
  toDeptId?: string | null; fromPositionId?: string | null; toPositionId?: string | null; reason?: string | null;
  /** 调岗 / 晋升后的岗位（公司岗位即权限角色）；toPositionId 作为同义旧字段接受。 */
  toRoleId?: string | null;
};
type EventSnapshot = EventInput & { fromStatus?: string | null; toStatus?: string | null };
const ALLOWED: Record<EmploymentEventType, string[]> = {
  Onboard: ['Resigned', 'Terminated'], Regularize: ['Probation'], Transfer: ['Probation', 'Regular'],
  Promote: ['Probation', 'Regular'], Suspend: ['Probation', 'Regular'], Resume: ['Suspended'],
  Resign: ['Probation', 'Regular', 'Suspended'], Terminate: ['Probation', 'Regular', 'Suspended'],
};
const TARGET: Partial<Record<EmploymentEventType, string>> = {
  Onboard: 'Probation', Regularize: 'Regular', Suspend: 'Suspended', Resume: 'Regular',
  Resign: 'Resigned', Terminate: 'Terminated',
};
function date(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
    || !Number.isFinite(Date.parse(value)) || !isCalendarDay(value)) {
    throw new HrError('VALIDATION_FAILED', label + '无效。');
  }
}
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
const PROFILE_INCLUDE = { user: { include: { roles: { orderBy: { id: 'asc' }, take: 100, include: { role: true, department: true } } } } } as const;

/** 岗位与权限角色是同一对象：员工档案和在职变动里的“岗位”都指公司岗位（Role），旧 JobPosition 只保留历史名称。 */
export function createCompanyEmploymentService(prisma: PrismaClient, companyId: string, actorId: string, options: { canAssignJobs?: boolean; actorIsPlatformCompany?: boolean } = {}) {
  const membership = (userId: string) => ({ companyId_userId: { companyId, userId } });
  const profileWhere = (userId: string) => ({ companyId_userId: { companyId, userId } });
  const view = (row: any) => {
    const jobs = (row.user?.roles ?? []).filter((r: any) => r.role?.companyId === companyId);
    const department = jobs[0]?.department;
    return { ...row, displayName: row.user?.displayName ?? null, email: row.user?.email ?? null,
      departmentId: department?.id ?? null, department: department?.name ?? null,
      positionId: jobs[0]?.roleId ?? null, position: jobs.map((r: any) => r.role.name).join('、') || null, user: undefined };
  };
  async function lock(tx: Tx) {
    // Use FOR NO KEY UPDATE to serialize company HR writes while staying compatible with AuditLog_companyId_fkey FOR KEY SHARE checks.
    await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
    const company = await tx.company.findUnique({ where: { id: companyId } });
    if (!company || company.status !== 'active') throw new HrError('COMPANY_UNAVAILABLE', '公司未启用。', 409);
    return company;
  }
  async function member(tx: Tx, userId: string, opts?: { allowLeft?: boolean }) {
    const row = await tx.companyMember.findUnique({
      where: membership(userId), include: { user: { include: { roles: { where: { role: { companyId } }, orderBy: { id: 'asc' }, take: 100, include: { role: true, department: true } } } } },
    });
    const allowedStatuses = opts?.allowLeft ? ['active', 'suspended', 'left'] : ['active', 'suspended'];
    if (!row || !allowedStatuses.includes(row.status) || row.user.deletedAt !== null) {
      throw new HrError('USER_NOT_FOUND', '员工不存在。', 404);
    }
    return row;
  }
  async function assertActiveActor(tx: Tx, opts?: { requireUsersAdmin?: boolean }): Promise<{ actorRow: any; hasUsersAdmin: boolean }> {
    if (options.actorIsPlatformCompany) {
      if (typeof tx.userAccount?.findUnique === 'function') {
        const platformUser = await tx.userAccount.findUnique({
          where: { id: actorId },
          select: { id: true, status: true, deletedAt: true, platformRole: true },
        });
        if (platformUser && (platformUser.deletedAt !== null || platformUser.status !== 'active' || platformUser.platformRole !== 'platform_admin')) {
          throw new HrError('FORBIDDEN', '平台管理员身份已失效或变更，不能执行人事写操作。', 403);
        }
      }
      return { actorRow: null, hasUsersAdmin: true };
    }
    const actorRow = await tx.companyMember.findUnique({
      where: membership(actorId),
      include: { user: { include: { roles: { where: { role: { companyId } }, include: { role: true, department: true }, orderBy: { id: 'asc' }, take: 201 } } } },
    });
    if (!actorRow || actorRow.status !== 'active' || actorRow.user.status !== 'active' || actorRow.user.deletedAt !== null) {
      throw new HrError('FORBIDDEN', '当前操作人公司访问已停用或失效。', 403);
    }
    if (actorRow.user.roles.length > 200) {
      throw new HrError('SERVICE_UNAVAILABLE', '操作人岗位记录超出安全上限，请联系管理员核对。', 503);
    }
    let hasUsersAdmin = true;
    if (typeof (tx as any).rolePermission?.findMany === 'function') {
      const roleIds = [...new Set(actorRow.user.roles.map(r => r.roleId).filter(Boolean))];
      if (roleIds.length > 200) {
        throw new HrError('SERVICE_UNAVAILABLE', '操作人岗位记录超出安全上限，请联系管理员核对。', 503);
      }
      const roleScopes: string[] = [];
      let totalRows = 0;
      for (let i = 0; i < roleIds.length; i += 200) {
        const chunk = roleIds.slice(i, i + 200);
        const remaining = 5000 - totalRows;
        const rpRows = await (tx as any).rolePermission.findMany({
          where: { roleId: { in: chunk } },
          select: { permission: { select: { scope: true } } },
          orderBy: { id: 'asc' },
          take: remaining + 1,
        });
        if (rpRows.length > remaining) {
          throw new HrError('SERVICE_UNAVAILABLE', '操作人权限记录超出安全上限，请联系管理员核对。', 503);
        }
        totalRows += rpRows.length;
        for (const r of rpRows) if (r?.permission?.scope) roleScopes.push(r.permission.scope);
      }
      const effectiveScopes = typeof (tx as any).userPermissionOverrides?.findMany === 'function'
        ? await loadEffectivePermissionScopes(tx as any, actorId, roleScopes, companyId)
        : roleScopes;
      const scopeSet = new Set(effectiveScopes);
      if (!scopeSet.has('*') && !scopeSet.has('hr:write')) {
        throw new HrError('FORBIDDEN', '当前操作人已失去人事管理写权限。', 403);
      }
      hasUsersAdmin = scopeSet.has('*') || scopeSet.has('users:admin');
      if (opts?.requireUsersAdmin && !hasUsersAdmin) {
        throw new HrError('FORBIDDEN', '调整岗位需要实时有效的账号与岗位管理权限。', 403);
      }
    }
    return { actorRow, hasUsersAdmin };
  }
  async function assertCanManage(tx: Tx, company: { settings?: unknown }, userId: string, opts?: { allowLeft?: boolean; restrictAdmin?: boolean; requireUsersAdmin?: boolean }) {
    const { actorRow, hasUsersAdmin } = await assertActiveActor(tx, { requireUsersAdmin: opts?.requireUsersAdmin });
    const target = await member(tx, userId, { allowLeft: opts?.allowLeft });
    const isOwnerRoles = (roles: typeof target.user.roles) => roles.some(r => r.roleId === OWNER_ROLE || r.role?.code === SYSTEM_ROLE_IDS.SUPER_ADMIN);
    const isAdminRoles = (roles: typeof target.user.roles) => roles.some(r => r.role?.code === SYSTEM_ROLE_IDS.ADMIN || systemRoleCode(r.roleId) === SYSTEM_ROLE_IDS.ADMIN);
    const actorIsOwner = Boolean(options.actorIsPlatformCompany || (actorRow && isOwnerRoles(actorRow.user.roles)));
    if (isOwnerRoles(target.user.roles) && !actorIsOwner) {
      throw new HrError('FORBIDDEN', '总经理账号只能由总经理维护。', 403);
    }
    const administrators = companyAdministratorIds(company.settings);
    const targetIsAdmin = administrators.includes(userId) || isAdminRoles(target.user.roles);
    const actorIsAdmin = actorIsOwner || administrators.includes(actorId) || Boolean(actorRow && isAdminRoles(actorRow.user.roles));
    if (opts?.restrictAdmin && targetIsAdmin && !actorIsAdmin) {
      throw new HrError('FORBIDDEN', '公司管理员只能由总经理或公司管理员维护。', 403);
    }
    const liveCanAssignJobs = Boolean(options.canAssignJobs && hasUsersAdmin);
    return { target, actorIsOwner, administrators, targetIsOwner: isOwnerRoles(target.user.roles), targetIsAdmin, liveCanAssignJobs };
  }
  async function audit(tx: Tx, action: string, userId: string, detail: Record<string, unknown>) {
    const resolvedActor = await resolveAuditActorId(tx, actorId);
    await tx.auditLog.create({
      data: {
        id: randomUUID(),
        actorId: resolvedActor.actorId,
        action,
        targetType: 'EmployeeProfile',
        targetId: userId,
        companyId,
        detail: {
          ...detail,
          companyId,
          ...(resolvedActor.unknownClaim
            ? { rawActorId: resolvedActor.unknownClaim, unknownActorClaim: resolvedActor.unknownClaim }
            : {}),
        } as Prisma.InputJsonValue,
      },
    });
  }
  async function event(tx: Tx, input: EventSnapshot) {
    return tx.employmentEvent.create({ data: { id: randomUUID(), companyId, userId: input.userId,
      type: input.type, fromStatus: input.fromStatus ?? null, toStatus: input.toStatus ?? null,
      effectiveDate: input.effectiveDate, fromDeptId: input.fromDeptId ?? null,
      toDeptId: input.toDeptId ?? null, fromPositionId: input.fromPositionId ?? null,
      toPositionId: input.toPositionId ?? null, reason: input.reason?.trim() || null, operatorId: actorId } });
  }
  async function availableSeat(tx: Tx, company: { seatLimit: number | null }, userId: string) {
    const current = await tx.companyMember.findUniqueOrThrow({ where: membership(userId) });
    if (current.status === 'active') return;
    if (company.seatLimit !== null && await tx.companyMember.count({ where: { companyId, status: 'active', user: { status: 'active', deletedAt: null } } }) >= company.seatLimit) {
      throw new HrError('SEAT_LIMIT_REACHED', '公司席位已用完。', 409);
    }
  }
  async function selectedRole(tx: Tx, roleId: unknown) {
    if (typeof roleId !== 'string' || !roleId) throw new HrError('INVALID_POSITION', '请选择新岗位。', 400);
    const role = await tx.role.findFirst({ where: { id: roleId, companyId } });
    if (!role) throw new HrError('INVALID_POSITION', '岗位不存在。', 400);
    return role;
  }
  async function selectedDepartment(tx: Tx, departmentId: unknown, allowTopLevel = false): Promise<string | null> {
    if (departmentId === null) {
      if (allowTopLevel) return null;
      throw new HrError('INVALID_DEPARTMENT', '请选择任职部门。', 400);
    }
    if (typeof departmentId !== 'string' || !departmentId) throw new HrError('INVALID_DEPARTMENT', '请选择任职部门。', 400);
    const department = await tx.department.findFirst({ where: { id: departmentId, companyId, status: 'active', parentId: { not: null } } });
    if (!department) {
      if (allowTopLevel) {
        const companyRoot = await tx.department.findFirst({ where: { id: departmentId, companyId, status: 'active', parentId: null } });
        if (companyRoot) return null;
      }
      throw new HrError('INVALID_DEPARTMENT', '请选择本公司部门。', 400);
    }
    return department.id;
  }
  function departmentOf(user: { roles: Array<{ departmentId: string | null }> }) {
    return user.roles.find(r => r.departmentId)?.departmentId ?? null;
  }
  const jobOf = (user: { roles: Array<{ roleId: string }> }) => user.roles[0]?.roleId ?? null;
  const OWNER_ROLE = 'role-super-admin@' + companyId;
  return {
    async listProfiles(query: { status?: string; deptId?: string; q?: string } = {}) {
      const status = typeof query.status === 'string' && query.status ? query.status : undefined;
      const deptId = typeof query.deptId === 'string' && query.deptId ? query.deptId : undefined;
      const rawQ = typeof query.q === 'string' ? query.q.trim() : '';
      const q = rawQ ? rawQ.toLowerCase() : undefined;
      const where: Record<string, unknown> = {
        companyId,
        deletedAt: null,
        ...(status ? { employmentStatus: status } : {}),
        ...(deptId ? { user: { roles: { some: { departmentId: deptId, role: { companyId } } } } } : {}),
        ...(rawQ
          ? {
              OR: [
                { employeeNo: { contains: rawQ, mode: 'insensitive' } },
                { user: { displayName: { contains: rawQ, mode: 'insensitive' } } },
                { user: { email: { contains: rawQ, mode: 'insensitive' } } },
              ],
            }
          : {}),
      };
      const rows = await prisma.employeeProfile.findMany({
        where,
        include: PROFILE_INCLUDE,
        orderBy: [{ employeeNo: 'asc' }, { id: 'asc' }],
        take: 501,
      });
      if (rows.length > 500) {
        throw new HrError('SERVICE_UNAVAILABLE', '员工档案数量超出单次查询上限，请按部门或关键词筛选后查看。', 503);
      }
      return rows.map(view).filter(row => (!deptId || row.departmentId === deptId)
        && (!q || [row.displayName, row.email, row.employeeNo].some(v => v?.toLowerCase().includes(q))));
    },
    async getProfile(userId: string) {
      const row = await prisma.employeeProfile.findUnique({ where: profileWhere(userId), include: PROFILE_INCLUDE });
      return row && !row.deletedAt ? view(row) : null;
    },
    async upsertProfile(input: ProfileInput) {
      if (typeof input.userId !== 'string' || !input.userId) throw new HrError('VALIDATION_FAILED', '请选择员工。');
      const result = await prisma.$transaction(async tx => {
        const company = await lock(tx);
        const { target: person } = await assertCanManage(tx, company, input.userId);
        const existing = await tx.employeeProfile.findUnique({ where: profileWhere(input.userId) });
        const creating = !existing || existing.deletedAt !== null;
        if (person.user.status !== 'active' || creating && person.status !== 'active') throw new HrError('ACCOUNT_UNAVAILABLE', '请先启用员工账号。', 409);
        if (input.employmentStatus && input.employmentStatus !== existing?.employmentStatus) throw new HrError('STATUS_VIA_EVENT_ONLY', '请通过在职变动调整状态。', 400);
        if (input.hireDate !== undefined) date(input.hireDate, '入职日期');
        if (creating && !input.hireDate) throw new HrError('VALIDATION_FAILED', '请填写入职日期。');
        if (input.hireDate && input.hireDate > today()) throw new HrError('VALIDATION_FAILED', '入职日期不能晚于今天。');
        if (input.regularDate) date(input.regularDate, '转正日期');
        if (input.regularDate && input.regularDate > today()) throw new HrError('VALIDATION_FAILED', '转正日期不能晚于今天。');
        if (input.contractEnd) date(input.contractEnd, '合同到期');
        if (input.regularDate && input.regularDate < (input.hireDate || existing!.hireDate)) throw new HrError('VALIDATION_FAILED', '转正日期不能早于入职日期。');
        if (!creating && input.regularDate !== undefined && input.regularDate !== existing!.regularDate) throw new HrError('STATUS_VIA_EVENT_ONLY', '请通过转正办理在职变动。');
        if (input.contractType && !['FixedTerm', 'OpenEnded', 'PartTime', 'Intern'].includes(input.contractType)) throw new HrError('VALIDATION_FAILED', '合同类型无效。');
        // 固定期限劳动合同必须约定终止日期，且终止日期须晚于入职日期。
        const nextContractType = input.contractType !== undefined ? input.contractType : creating ? null : existing!.contractType;
        const nextContractEnd = input.contractEnd !== undefined ? input.contractEnd : creating ? null : existing!.contractEnd;
        const nextHireDate = input.hireDate || (creating ? undefined : existing!.hireDate);
        if (nextContractType === 'FixedTerm' && !nextContractEnd) throw new HrError('VALIDATION_FAILED', '固定期限合同请填写合同到期日。');
        if (nextContractEnd && nextHireDate && nextContractEnd <= nextHireDate) throw new HrError('VALIDATION_FAILED', '合同到期日须晚于入职日期。');
        if (input.positionId !== undefined && input.positionId !== null && input.positionId !== jobOf(person.user)) throw new HrError('STATUS_VIA_EVENT_ONLY', '请通过调岗调整岗位。');
        const optionalText = (value: unknown, label: string, max: number) => {
          if (value === undefined || value === null || value === '') return null;
          if (typeof value !== 'string') throw new HrError('VALIDATION_FAILED', `${label}格式无效。`);
          const trimmed = value.trim();
          if (trimmed.length > max) throw new HrError('VALIDATION_FAILED', `${label}长度不能超过 ${max} 字。`);
          return trimmed || null;
        };
        const validatedText: Record<string, string | null> = {};
        if (input.phone !== undefined) validatedText.phone = optionalText(input.phone, '联系电话', 100);
        if (input.emergencyContact !== undefined) validatedText.emergencyContact = optionalText(input.emergencyContact, '紧急联系人', 100);
        if (input.workLocation !== undefined) validatedText.workLocation = optionalText(input.workLocation, '工作地点', 200);
        if (input.notes !== undefined) validatedText.notes = optionalText(input.notes, '备注', 2000);
        const fields = ['hireDate', 'regularDate', 'contractType', 'contractEnd'] as const;
        const patch = {
          ...Object.fromEntries(fields.filter(k => input[k] !== undefined).map(k => [k, input[k] || null])),
          ...validatedText,
        };
        let saved;
        if (creating) {
          const existingNumbers = await tx.employeeProfile.findMany({ where: { companyId }, select: { employeeNo: true }, orderBy: [{ employeeNo: 'desc' }, { id: 'asc' }], take: 10001 });
          if (existingNumbers.length > 10000) throw new HrError('SERVICE_UNAVAILABLE', '员工工号数量超过单次分配上限，请联系管理员处理。', 503);
          const used = new Set(existingNumbers.map(row => row.employeeNo));
          let next = existingNumbers.length + 1;
          while (used.has('E' + String(next).padStart(4, '0'))) next++;
          const employeeNo = existing?.employeeNo ?? 'E' + String(next).padStart(4, '0');
          const data = { ...patch, companyId, userId: input.userId, employeeNo, hireDate: input.hireDate!, employmentStatus: input.regularDate ? 'Regular' : 'Probation', deletedAt: null };
          saved = existing ? await tx.employeeProfile.update({ where: { id: existing.id }, data }) : await tx.employeeProfile.create({ data: { ...data, id: randomUUID() } });
          await event(tx, { userId: input.userId, type: 'Onboard', effectiveDate: input.hireDate!, toDeptId: departmentOf(person.user), toPositionId: jobOf(person.user), toStatus: 'Probation' });
          if (input.regularDate) await event(tx, { userId: input.userId, type: 'Regularize', effectiveDate: input.regularDate, toDeptId: departmentOf(person.user), toPositionId: jobOf(person.user), fromStatus: 'Probation', toStatus: 'Regular' });
        } else saved = await tx.employeeProfile.update({ where: { id: existing!.id }, data: patch });
        await audit(tx, creating ? 'onboard_employee' : 'upsert_employee', input.userId, { positionId: jobOf(person.user), employmentStatus: saved.employmentStatus, fields: Object.keys(patch), fromHireDate: existing?.hireDate ?? null, toHireDate: saved.hireDate });
        return { profile: saved, created: creating };
      });
      return result;
    },
    async deleteProfile(userId: string) {
      await prisma.$transaction(async tx => {
        const company = await lock(tx); await assertCanManage(tx, company, userId, { allowLeft: true });
        const profile = await tx.employeeProfile.findUnique({ where: profileWhere(userId) });
        if (!profile) throw new HrError('PROFILE_NOT_FOUND', '员工档案不存在。', 404);
        if (!['Resigned', 'Terminated'].includes(profile.employmentStatus)) throw new HrError('INVALID_TRANSITION', '请先办理离职。', 409);
        await tx.employeeProfile.update({ where: { id: profile.id }, data: { deletedAt: BigInt(Date.now()) } });
        await audit(tx, 'archive_employee', userId, {});
      });
      return { deleted: true };
    },
    async listEmploymentEvents(query: { userId?: string; type?: string; limit?: number } = {}) {
      const userId = typeof query.userId === 'string' && query.userId ? query.userId : undefined;
      const type = typeof query.type === 'string' && query.type ? query.type : undefined;
      const rawLimit = query.limit ?? 200;
      const take = Number.isFinite(rawLimit) ? Math.max(1, Math.min(Math.trunc(rawLimit), 500)) : 200;
      return prisma.employmentEvent.findMany({
        where: { companyId, ...(userId ? { userId } : {}), ...(type ? { type } : {}) },
        orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take,
      });
    },
    async recordEmploymentEvent(_actorId: string, input: EventInput) {
      if (typeof input.userId !== 'string' || !input.userId) throw new HrError('VALIDATION_FAILED', '请选择员工。');
      if (input.reason !== undefined && input.reason !== null && typeof input.reason !== 'string') throw new HrError('VALIDATION_FAILED', '请填写有效原因。');
      date(input.effectiveDate, '生效日期');
      if (input.effectiveDate > today()) throw new HrError('VALIDATION_FAILED', '生效日期不能晚于今天。');
      if (!ALLOWED[input.type]) throw new HrError('VALIDATION_FAILED', '变动类型无效。');
      const changesAccess = ['Suspend', 'Resume', 'Resign', 'Terminate', 'Onboard'].includes(input.type);
      let shouldInvalidateTeams = false;
      let shouldInvalidateAuthCache = changesAccess;
      const result = await prisma.$transaction(async tx => {
        const company = await lock(tx);
        // 严格遵守全局锁序 Company → Department → Team → UserAccount，防止与小组/部门写操作 AB-BA 死锁及 metadata Lost Update。
        if (typeof tx.$queryRaw === 'function') {
          if (['Suspend', 'Resign', 'Terminate', 'Transfer', 'Promote'].includes(input.type)) {
            await tx.$queryRaw`SELECT "id" FROM "Department" WHERE "companyId" = ${companyId}::uuid AND "headId" = ${input.userId} ORDER BY "id" ASC FOR NO KEY UPDATE`;
            await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "leaderId" = ${input.userId} AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${companyId}::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE`;
          }
          await tx.$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${input.userId} AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${companyId}::uuid) FOR NO KEY UPDATE`;
        }
        const { target: person, actorIsOwner, administrators, targetIsOwner, targetIsAdmin, liveCanAssignJobs } = await assertCanManage(
          tx,
          company,
          input.userId,
          { restrictAdmin: ['Suspend', 'Resume', 'Onboard', 'Resign', 'Terminate', 'Transfer', 'Promote'].includes(input.type) },
        );
        const profile = await tx.employeeProfile.findUnique({ where: profileWhere(input.userId) });
        if (!profile || profile.deletedAt !== null) throw new HrError('PROFILE_NOT_FOUND', '请先建立员工档案。', 404);
        if (!ALLOWED[input.type].includes(profile.employmentStatus)) throw new HrError('INVALID_TRANSITION', '当前状态不能办理该变动。', 409);
        const previous = await tx.employmentEvent.findFirst({ where: { companyId, userId: input.userId }, orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }] });
        if (input.effectiveDate < profile.hireDate || previous && input.effectiveDate < previous.effectiveDate) throw new HrError('INVALID_TRANSITION', '生效日期不能早于已登记的变动。', 409);
        const currentDepartment = departmentOf(person.user);
        const currentJob = jobOf(person.user);
        if (input.fromDeptId !== undefined && input.fromDeptId !== currentDepartment || input.fromPositionId !== undefined && input.fromPositionId !== currentJob) throw new HrError('CONFLICT', '任职信息已更新，请重新打开。', 409);
        let nextDepartment = currentDepartment, nextPosition = currentJob, nextRole: { id: string; code?: string | null } | null = null, leftTeams = 0, jobChanged = false;
        const ending = ['Resign', 'Terminate'].includes(input.type), suspending = input.type === 'Suspend';
        const restoring = input.type === 'Onboard' || input.type === 'Resume';
        const isOwnerRole = (r: { id: string; code?: string | null } | null | undefined) => !!r && (r.id === OWNER_ROLE || r.code === SYSTEM_ROLE_IDS.SUPER_ADMIN);
        const isAdminRole = (r: { id: string; code?: string | null } | null | undefined) => isOwnerRole(r) || (!!r && (r.code === SYSTEM_ROLE_IDS.ADMIN || systemRoleCode(r.id) === SYSTEM_ROLE_IDS.ADMIN));
        const targetHasAdminAccess = targetIsAdmin || targetIsOwner;
        const countOtherAdmins = async () => tx.companyMember.count({
          where: {
            companyId, status: 'active', userId: { not: input.userId },
            user: { status: 'active', deletedAt: null },
            OR: [
              ...(administrators.length ? [{ userId: { in: administrators } }] : []),
              {
                user: {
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
              },
            ],
          },
        });
        if ((ending || suspending) && input.userId === actorId) throw new HrError('SELF_DISABLE', '不能停用自己的访问。', 400);
        if (input.type === 'Transfer' || input.type === 'Promote') {
          const role = await selectedRole(tx, input.toRoleId ?? input.toPositionId ?? currentJob);
          nextRole = role;
          const topLevelTarget = allowsCompanyTopLevel(role);
          nextDepartment = input.toDeptId === undefined ? currentDepartment : await selectedDepartment(tx, input.toDeptId, topLevelTarget);
          if (!nextDepartment && !topLevelTarget) throw new HrError('INVALID_DEPARTMENT', '请选择任职部门。', 400);
          jobChanged = role.id !== currentJob;
          const deptChanged = nextDepartment !== currentDepartment;
          if (!jobChanged && !deptChanged) throw new HrError('VALIDATION_FAILED', '请选择新的岗位或部门。');
          if (jobChanged && !liveCanAssignJobs) throw new HrError('FORBIDDEN', '调整岗位需要实时有效的账号与岗位管理权限。', 403);
          if (deptChanged && !liveCanAssignJobs) {
            if (input.userId === actorId) {
              throw new HrError('FORBIDDEN', '调整本人任职部门需要账号与岗位管理权限。', 403);
            }
            const headedDept = typeof tx.department?.findFirst === 'function'
              ? await tx.department.findFirst({
                  where: { companyId, headId: input.userId, status: 'active', ...(nextDepartment ? { id: { not: nextDepartment } } : {}) },
                })
              : null;
            const activeApprovalAuth = typeof (tx as any).orderApprovalAuthority?.findFirst === 'function'
              ? await (tx as any).orderApprovalAuthority.findFirst({ where: { companyId, userId: input.userId, active: true } })
              : null;
            if ((headedDept && (headedDept as any).headId === input.userId) || activeApprovalAuth) {
              throw new HrError('FORBIDDEN', '跨部门调动部门主管或主单审批负责人需要账号与岗位管理权限。', 403);
            }
          }
          if (jobChanged && isOwnerRole(role) && !actorIsOwner) throw new HrError('FORBIDDEN', '总经理岗位只能由总经理安排。', 403);
          if (jobChanged && input.userId === actorId && targetIsOwner && !isOwnerRole(role)) throw new HrError('SELF_OWNER_REQUIRED', '不能调离自己的总经理岗位。', 409);
          if (jobChanged && targetIsOwner && !isOwnerRole(role) && typeof tx.companyMember?.count === 'function') {
            const otherOwners = await tx.companyMember.count({
              where: {
                companyId, status: 'active', userId: { not: input.userId },
                user: { status: 'active', deletedAt: null, roles: { some: { role: { companyId, code: SYSTEM_ROLE_IDS.SUPER_ADMIN } } } },
              },
            });
            if (otherOwners === 0) throw new HrError('LAST_OWNER', '不能调离公司的最后一位总经理，请先安排接替人。', 409);
          }
          if (jobChanged && targetHasAdminAccess && !isAdminRole(role) && typeof tx.companyMember?.count === 'function') {
            const otherAdmins = await countOtherAdmins();
            if (otherAdmins === 0) throw new HrError('LAST_OWNER', '不能调离公司的最后一位管理员，请先安排接替人。', 409);
          }
          nextPosition = role.id;
          // 一人一个岗位：调岗 / 晋升后只保留新岗位，权限随岗位立即生效。
          await tx.userRole.deleteMany({ where: { userId: input.userId, role: { companyId } } });
          await tx.userRole.create({ data: { id: randomUUID(), userId: input.userId, roleId: role.id, departmentId: nextDepartment } });
          await tx.companyMember.update({ where: membership(input.userId), data: { jobTitle: role.name } });
          if (jobChanged && targetHasAdminAccess && !isAdminRole(role) && administrators.includes(input.userId) && typeof tx.company?.update === 'function') {
            const prevSettings = company.settings && typeof company.settings === 'object' && !Array.isArray(company.settings)
              ? company.settings as Record<string, unknown>
              : {};
            await tx.company.update({
              where: { id: companyId },
              data: { settings: { ...prevSettings, administratorIds: administrators.filter(id => id !== input.userId) } as any },
            });
          }
        }
        if ((ending || suspending) && typeof tx.companyMember?.count === 'function') {
          if (targetIsOwner) {
            const otherOwners = await tx.companyMember.count({
              where: {
                companyId, status: 'active', userId: { not: input.userId },
                user: { status: 'active', deletedAt: null, roles: { some: { role: { companyId, code: SYSTEM_ROLE_IDS.SUPER_ADMIN } } } },
              },
            });
            if (otherOwners === 0) throw new HrError('LAST_OWNER', '不能停用公司的最后一位总经理，请先安排接替人。', 409);
          }
          if (targetHasAdminAccess) {
            const otherAdmins = await countOtherAdmins();
            if (otherAdmins === 0) throw new HrError('LAST_OWNER', '不能停用公司的最后一位管理员，请先安排接替人。', 409);
          }
        }
        if (restoring) {
          if (person.user.status !== 'active') throw new HrError('ACCOUNT_UNAVAILABLE', '账号已停用，无法恢复公司访问。', 409);
          if (
            restoring
            && !options.canAssignJobs
            && (targetIsAdmin || person.user.roles.some(r => isManagementRole(r.role ?? { id: r.roleId })))
          ) {
            throw new HrError('FORBIDDEN', '复职或返聘恢复管理岗位需要账号与岗位管理权限。', 403);
          }
          await availableSeat(tx, company, input.userId);
          await tx.companyMember.update({ where: membership(input.userId), data: { status: 'active' } });
        } else if (ending || suspending) await tx.companyMember.update({ where: membership(input.userId), data: { status: 'suspended' } });
        if (ending || suspending) {
          if (typeof (tx as any).userPermissionOverrides?.updateMany === 'function') {
            await (tx as any).userPermissionOverrides.updateMany({
              where: { companyId, userId: input.userId, isActive: true },
              data: { isActive: false },
            });
          }
          if (administrators.includes(input.userId) && typeof tx.company?.update === 'function') {
            const prevSettings = company.settings && typeof company.settings === 'object' && !Array.isArray(company.settings)
              ? company.settings as Record<string, unknown>
              : {};
            await tx.company.update({
              where: { id: companyId },
              data: { settings: { ...prevSettings, administratorIds: administrators.filter(id => id !== input.userId) } as any },
            });
          }
        }
        // Match account management: restoring access never revives old credentials.
        // Identity revocation requires a fresh login in every company; other memberships stay unchanged.
        const departmentChanged = nextDepartment !== currentDepartment;
        let primaryDeptPatch: { primaryDeptId: string | null } | undefined;
        if (departmentChanged && (person.user.primaryDeptId ?? null) !== nextDepartment) {
          // 多公司账号不可覆盖归属他司的 primaryDeptId：仅当原 primaryDeptId 为空或属于当前公司时同步更新。
          const canSyncPrimary = !person.user.primaryDeptId
            || Boolean(await tx.department.findFirst({ where: { id: person.user.primaryDeptId, companyId }, select: { id: true } }));
          if (canSyncPrimary) primaryDeptPatch = { primaryDeptId: nextDepartment };
        }
        const revokeSessions = changesAccess || jobChanged || departmentChanged;
        if (revokeSessions) shouldInvalidateAuthCache = true;
        if (revokeSessions || primaryDeptPatch) {
          await tx.userAccount.update({
            where: { id: input.userId },
            data: {
              ...(revokeSessions ? { metadata: revokeAllSessions(person.user.metadata) as any } : {}),
              ...primaryDeptPatch,
            },
          });
        }
        if (ending || suspending || departmentChanged) {
          leftTeams = (await tx.teamMember.updateMany({
            where: {
              userId: input.userId,
              leftAt: null,
              team: { department: { companyId }, ...(ending || suspending || !nextDepartment ? {} : { departmentId: { not: nextDepartment } }) },
            },
            data: { leftAt: new Date() },
          })).count;
        }
        if (ending || suspending || departmentChanged) {
          const clearAllInCompany = ending || suspending || !nextDepartment;
          await tx.department.updateMany({
            where: {
              companyId,
              headId: input.userId,
              ...(clearAllInCompany ? {} : { id: { not: nextDepartment! } }),
            },
            data: { headId: null },
          });
          await tx.team.updateMany({
            where: {
              leaderId: input.userId,
              department: { companyId },
              ...(clearAllInCompany ? {} : { departmentId: { not: nextDepartment! } }),
            },
            data: { leaderId: null },
          });
          if (typeof (tx as any).teamMember?.updateMany === 'function') {
            await (tx as any).teamMember.updateMany({
              where: {
                userId: input.userId,
                role: 'leader',
                leftAt: null,
                team: {
                  department: { companyId },
                  ...(clearAllInCompany ? {} : { departmentId: { not: nextDepartment! } }),
                },
              },
              data: { role: 'member' },
            });
          }
          if (typeof (tx as any).orderApprovalAuthority?.updateMany === 'function') {
            await (tx as any).orderApprovalAuthority.updateMany({
              where: { companyId, userId: input.userId, active: true },
              data: { active: false },
            });
          }
        }
        if (jobChanged) {
          // 岗位变更/降职：取消原岗位绑定的主单审批资格与个人权限覆写；若新岗位非管理岗，无论是否同时跨部门，均全公司清零部门主管（含 25+ 派生权限）与小组长，避免跨部门降职权限残留。
          if (!ending && !suspending && !departmentChanged && typeof (tx as any).orderApprovalAuthority?.updateMany === 'function') {
            await (tx as any).orderApprovalAuthority.updateMany({
              where: { companyId, userId: input.userId, active: true },
              data: { active: false },
            });
          }
          if (!ending && typeof (tx as any).userPermissionOverrides?.updateMany === 'function') {
            await (tx as any).userPermissionOverrides.updateMany({
              where: { companyId, userId: input.userId, isActive: true },
              data: { isActive: false },
            });
          }
          if (!isManagementRole(nextRole ? { id: nextRole.id, code: nextRole.code } : (nextPosition ? { id: nextPosition } : null))) {
            await tx.department.updateMany({
              where: { companyId, headId: input.userId },
              data: { headId: null },
            });
            await tx.team.updateMany({
              where: { leaderId: input.userId, department: { companyId } },
              data: { leaderId: null },
            });
            if (typeof (tx as any).teamMember?.updateMany === 'function') {
              await (tx as any).teamMember.updateMany({
                where: {
                  userId: input.userId,
                  role: 'leader',
                  leftAt: null,
                  team: { department: { companyId } },
                },
                data: { role: 'member' },
              });
            }
          }
        }
        if (ending || suspending || departmentChanged || jobChanged) shouldInvalidateTeams = true;
        let status = TARGET[input.type] ?? profile.employmentStatus;
        if (input.type === 'Resume') {
          const suspension = await tx.employmentEvent.findFirst({ where: { companyId, userId: input.userId, type: 'Suspend' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
          if (!suspension?.fromStatus || !['Probation', 'Regular'].includes(suspension.fromStatus)) throw new HrError('INVALID_TRANSITION', '无法确认停职前状态，请核对在职记录。', 409);
          status = suspension.fromStatus;
        }
        const patch = { employmentStatus: status,
          ...(input.type === 'Regularize' ? { regularDate: input.effectiveDate } : {}),
          ...(input.type === 'Onboard' ? { hireDate: input.effectiveDate, regularDate: null } : {}) };
        await tx.employeeProfile.update({ where: { id: profile.id }, data: patch });
        const savedEvent = await event(tx, { ...input, fromDeptId: currentDepartment, fromPositionId: currentJob, toDeptId: nextDepartment, toPositionId: nextPosition, fromStatus: profile.employmentStatus, toStatus: patch.employmentStatus });
        await audit(tx, 'employment_' + input.type.toLowerCase(), input.userId, { eventId: savedEvent.id, fromStatus: profile.employmentStatus, toStatus: patch.employmentStatus, ...(jobChanged ? { fromRoleId: currentJob, toRoleId: nextPosition } : {}) });
        return { event: savedEvent, accountDisabled: ending || suspending, accountReenabled: restoring, leftTeams, jobChanged };
      });
      if (shouldInvalidateAuthCache) invalidateAccountStatusCache(input.userId);
      if (shouldInvalidateTeams) invalidateTeamMembershipCache();
      return result;
    },
  };
}
