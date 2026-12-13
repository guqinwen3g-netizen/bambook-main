import express from 'express';
import request from 'supertest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createPlatformRouter } from './route';
import { COMPANY_SYSTEM_ROLE_CODES, provisionCompanyRoles } from './companyProvisioning';
import { createAdminRouter } from '../admin/route';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';
import { createAuthService } from '../auth/service';
import { createAccountStatusGuard, invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { createAuthorizationSnapshotGuard } from '../auth/authorizationSnapshotGuard';
import { loadEffectivePermissionScopes } from '../auth/permissionService';
import { isTokenRevoked } from '../auth/sessionRevocation';
import { createTeamShareService, __clearTeamShareCacheForTests } from '../teams/teamShareService';
import { buildEntityAuditCsv, csvTime } from '../audit/entityCsv';
import {
  PERMISSION_SCOPES,
  SYSTEM_ROLE_IDS,
  getDatabaseSeedScopeListForRole,
  type SystemRoleId,
} from '../_shared/rolePermissionMatrix';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';

describe('Wave 35 Track 3: 平台开户顶层归一化、成员移出/停用即时清权吊销、种子对齐、角色严校与审计上海时区', () => {
  describe('1. 平台开户顶层岗位 departmentId: null 与存量根部门兼容归一化', () => {
    function createCompanyAssignmentMock(opts: {
      companyId?: string;
      previousRoles: Array<{ roleId: string; departmentId: string | null }>;
      departments: Array<{ id: string; companyId: string; status: string; parentId: string | null }>;
      hasEmployeeProfile?: boolean;
      roles?: Array<{ id: string; companyId: string; code?: string | null }>;
    }) {
      const companyId = opts.companyId ?? COMPANY_A;
      const createdUserRoles: any[] = [];
      const updatedUsers: any[] = [];
      const tx: any = {
        $queryRaw: vi.fn(async () => [{ id: companyId }]),
        userAccount: {
          findUnique: vi.fn(async ({ where }: any) => ({
            id: where.id,
            displayName: '原姓名',
            email: 'gm@example.invalid',
            status: 'active',
            deletedAt: null,
            platformRole: null,
          })),
          findFirst: vi.fn(async () => null),
          update: vi.fn(async ({ data }: any) => {
            updatedUsers.push(data);
            return data;
          }),
        },
        userVerificationCode: { deleteMany: vi.fn(async () => ({ count: 0 })) },
        companyMember: {
          findUnique: vi.fn(async () => ({ companyId, userId: 'u-target', status: 'active' })),
          count: vi.fn(async () => 1),
        },
        userRole: {
          findMany: vi.fn(async () => opts.previousRoles),
          deleteMany: vi.fn(async () => ({ count: opts.previousRoles.length })),
          create: vi.fn(async ({ data }: any) => {
            createdUserRoles.push(data);
            return data;
          }),
        },
        role: {
          findMany: vi.fn(async ({ where }: any) => {
            const ids: string[] = where.id.in;
            if (opts.roles) return opts.roles.filter(r => ids.includes(r.id) && r.companyId === where.companyId);
            return ids.map(id => ({ id, companyId: where.companyId, code: id.startsWith('role-custom') ? null : id.split('@')[0] }));
          }),
        },
        department: {
          findFirst: vi.fn(async ({ where }: any) => {
            return opts.departments.find(d => {
              if (d.id !== where.id) return false;
              if (where.companyId !== undefined && d.companyId !== where.companyId) return false;
              if (where.status !== undefined && d.status !== where.status) return false;
              if (where.parentId === null && d.parentId !== null) return false;
              if (where.parentId?.not === null && d.parentId === null) return false;
              return true;
            }) ?? null;
          }),
        },
        employeeProfile: {
          findFirst: vi.fn(async () => (opts.hasEmployeeProfile ? { id: 'emp-1' } : null)),
        },
        teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
        team: { updateMany: vi.fn(async () => ({ count: 0 })) },
        auditLog: { create: vi.fn(async ({ data }: any) => data) },
      };
      const prisma: any = { $transaction: vi.fn(async (fn: any) => fn(tx)) };
      return { prisma, tx, createdUserRoles, updatedUsers };
    }

    it.each([
      SYSTEM_ROLE_IDS.SUPER_ADMIN,
      SYSTEM_ROLE_IDS.FINANCE,
      SYSTEM_ROLE_IDS.QC,
      SYSTEM_ROLE_IDS.LOGISTICS,
      SYSTEM_ROLE_IDS.ADMIN,
    ])('存量顶层岗位 %s 继承或传入本公司根部门 ID 时自动归一化为 null，并成功保存资料', async (roleCode) => {
      const rootDeptId = `dept-company@${COMPANY_A}`;
      const roleId = `${roleCode}@${COMPANY_A}`;
      const f = createCompanyAssignmentMock({
        previousRoles: [{ roleId, departmentId: rootDeptId }],
        departments: [{ id: rootDeptId, companyId: COMPANY_A, status: 'active', parentId: null }],
      });

      // 场景 1：仅修改姓名（未传 departmentId，继承存量根部门）
      await saveCompanyAccountAssignment(f.prisma, {
        companyId: COMPANY_A,
        userId: 'u-target',
        actorId: 'u-target',
        actorIsOwner: true,
        displayName: '张总新名',
      });
      expect(f.updatedUsers[0]).toMatchObject({ displayName: '张总新名' });
      expect(f.createdUserRoles[0]).toMatchObject({ roleId, departmentId: null });

      // 场景 2：显式传入本公司根部门 ID（旧客户端提交）
      f.createdUserRoles.length = 0;
      await saveCompanyAccountAssignment(f.prisma, {
        companyId: COMPANY_A,
        userId: 'u-target',
        actorId: 'u-target',
        actorIsOwner: true,
        roles: [roleId],
        departmentId: rootDeptId,
        displayName: '张总再改',
      });
      expect(f.createdUserRoles[0]).toMatchObject({ roleId, departmentId: null });
    });

    it('已建员工档案的存量根部门总经理改姓名时，不误报 409 EMPLOYMENT_TRANSFER_REQUIRED', async () => {
      const rootDeptId = `dept-company@${COMPANY_A}`;
      const bossRoleId = `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${COMPANY_A}`;
      const f = createCompanyAssignmentMock({
        previousRoles: [{ roleId: bossRoleId, departmentId: rootDeptId }],
        departments: [{ id: rootDeptId, companyId: COMPANY_A, status: 'active', parentId: null }],
        hasEmployeeProfile: true,
      });

      // 前端归一化传 null
      await saveCompanyAccountAssignment(f.prisma, {
        companyId: COMPANY_A,
        userId: 'u-target',
        actorId: 'u-target',
        actorIsOwner: true,
        roles: [bossRoleId],
        departmentId: null,
        displayName: '已建档总经理改名',
      });
      expect(f.createdUserRoles[0]).toMatchObject({ roleId: bossRoleId, departmentId: null });
      expect(f.tx.teamMember.updateMany).not.toHaveBeenCalled();

      // 反面：真正属于具体子部门的已建档员工试图切到公司顶层 → 仍必须拦截 409
      const fSub = createCompanyAssignmentMock({
        previousRoles: [{ roleId: bossRoleId, departmentId: 'dept-sales' }],
        departments: [
          { id: rootDeptId, companyId: COMPANY_A, status: 'active', parentId: null },
          { id: 'dept-sales', companyId: COMPANY_A, status: 'active', parentId: rootDeptId },
        ],
        hasEmployeeProfile: true,
      });
      await expect(saveCompanyAccountAssignment(fSub.prisma, {
        companyId: COMPANY_A,
        userId: 'u-target',
        actorId: 'u-target',
        actorIsOwner: true,
        roles: [bossRoleId],
        departmentId: null,
      })).rejects.toMatchObject({ statusCode: 409, code: 'EMPLOYMENT_TRANSFER_REQUIRED' });
    });

    it.each([
      `${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`,
      `${SYSTEM_ROLE_IDS.SALES_MANAGER}@${COMPANY_A}`,
      'role-custom-merchandiser',
    ])('严禁非顶层岗位 %s 借本公司根部门归一化绕过部门校验（必须报 400 INVALID_DEPARTMENT）', async (nonTopRoleId) => {
      const rootDeptId = `dept-company@${COMPANY_A}`;
      const f = createCompanyAssignmentMock({
        previousRoles: [{ roleId: nonTopRoleId, departmentId: 'dept-sales' }],
        departments: [
          { id: rootDeptId, companyId: COMPANY_A, status: 'active', parentId: null },
          { id: 'dept-sales', companyId: COMPANY_A, status: 'active', parentId: rootDeptId },
        ],
      });

      await expect(saveCompanyAccountAssignment(f.prisma, {
        companyId: COMPANY_A,
        userId: 'u-target',
        actorId: 'boss-1',
        actorIsOwner: true,
        roles: [nonTopRoleId],
        departmentId: rootDeptId,
      })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_DEPARTMENT' });
      expect(f.tx.userRole.deleteMany).not.toHaveBeenCalled();
    });

    it('存量根部门顶层账号降级为业务员且未选业务部门时，拒绝继承根部门（400 INVALID_DEPARTMENT）', async () => {
      const rootDeptId = `dept-company@${COMPANY_A}`;
      const f = createCompanyAssignmentMock({
        previousRoles: [{ roleId: `${SYSTEM_ROLE_IDS.FINANCE}@${COMPANY_A}`, departmentId: rootDeptId }],
        departments: [{ id: rootDeptId, companyId: COMPANY_A, status: 'active', parentId: null }],
      });
      await expect(saveCompanyAccountAssignment(f.prisma, {
        companyId: COMPANY_A,
        userId: 'u-target',
        actorId: 'boss-1',
        actorIsOwner: true,
        roles: [`${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`],
      })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_DEPARTMENT' });
      expect(f.tx.userRole.deleteMany).not.toHaveBeenCalled();
    });

    it('严禁顶层岗位传入跨公司根部门或已停用根部门（必须报 400 INVALID_DEPARTMENT）', async () => {
      const otherRoot = `dept-company@${COMPANY_B}`;
      const inactiveRoot = `dept-company-disabled@${COMPANY_A}`;
      const bossRoleId = `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${COMPANY_A}`;
      const f = createCompanyAssignmentMock({
        previousRoles: [{ roleId: bossRoleId, departmentId: null }],
        departments: [
          { id: otherRoot, companyId: COMPANY_B, status: 'active', parentId: null },
          { id: inactiveRoot, companyId: COMPANY_A, status: 'inactive', parentId: null },
        ],
      });

      for (const badRoot of [otherRoot, inactiveRoot]) {
        await expect(saveCompanyAccountAssignment(f.prisma, {
          companyId: COMPANY_A,
          userId: 'u-target',
          actorId: 'u-target',
          actorIsOwner: true,
          roles: [bossRoleId],
          departmentId: badRoot,
        })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_DEPARTMENT' });
      }
      expect(f.tx.userRole.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('2. 移出公司成员原子清权/吊销/清缓存 & 停用公司全员缓存即时失效', () => {
    function createLifecycleHarness() {
      const auth = createAuthService();
      const companies: any[] = [
        {
          id: COMPANY_A,
          name: '公司甲',
          slug: 'co-a',
          status: 'active',
          plan: 'standard',
          seatLimit: 10,
          settings: { administratorIds: ['boss1', 'boss2'], generalManagerAppointedAt: '2026-10-01T00:00:00.000Z', workspaceName: '公司甲工作区' },
        },
        {
          id: COMPANY_B,
          name: '公司乙',
          slug: 'co-b',
          status: 'active',
          plan: 'standard',
          seatLimit: 10,
          settings: { administratorIds: ['boss1'] },
        },
      ];
      const users: any[] = [
        { id: 'platform', platformRole: 'platform_admin', status: 'active', deletedAt: null, displayName: '平台管理员', email: 'platform@example.invalid', metadata: {}, primaryDeptId: null, companyMembers: [], roles: [] },
        { id: 'boss1', platformRole: null, status: 'active', deletedAt: null, displayName: '副总甲', email: 'boss1@example.invalid', metadata: { credentialVersion: 'v-boss1-init' }, primaryDeptId: 'dept-a-sales' },
        { id: 'boss2', platformRole: null, status: 'active', deletedAt: null, displayName: '总经乙', email: 'boss2@example.invalid', metadata: { credentialVersion: 'v-boss2-init' }, primaryDeptId: null },
        { id: 'staff1', platformRole: null, status: 'active', deletedAt: null, displayName: '业务员丙', email: 'staff1@example.invalid', metadata: { credentialVersion: 'v-staff1-init' }, primaryDeptId: 'dept-b-fin' },
        { id: 'left1', platformRole: null, status: 'active', deletedAt: null, displayName: '已退员丁', email: 'left1@example.invalid', metadata: { credentialVersion: 'v-left1-init' }, primaryDeptId: null },
      ];
      const memberships: any[] = [
        { companyId: COMPANY_A, userId: 'boss1', status: 'active' },
        { companyId: COMPANY_A, userId: 'boss2', status: 'active' },
        { companyId: COMPANY_A, userId: 'staff1', status: 'active' },
        { companyId: COMPANY_A, userId: 'left1', status: 'left' },
        { companyId: COMPANY_B, userId: 'boss1', status: 'active' },
      ];
      const roles: any[] = [
        { id: `role-super-admin@${COMPANY_A}`, companyId: COMPANY_A, code: SYSTEM_ROLE_IDS.SUPER_ADMIN, name: '总经理', permissions: [] },
        { id: `role-finance@${COMPANY_B}`, companyId: COMPANY_B, code: SYSTEM_ROLE_IDS.FINANCE, name: '财务', permissions: [] },
      ];
      let userRoles: any[] = [
        { id: 'ur-a-boss1', userId: 'boss1', roleId: `role-super-admin@${COMPANY_A}`, departmentId: null },
        { id: 'ur-a-boss2', userId: 'boss2', roleId: `role-super-admin@${COMPANY_A}`, departmentId: null },
        { id: 'ur-b-boss1', userId: 'boss1', roleId: `role-finance@${COMPANY_B}`, departmentId: null },
      ];
      const departments: any[] = [
        { id: 'dept-a-sales', companyId: COMPANY_A, name: '业务部A', parentId: `dept-company@${COMPANY_A}`, status: 'active', headId: 'boss1' },
        { id: 'dept-b-fin', companyId: COMPANY_B, name: '财务部B', parentId: `dept-company@${COMPANY_B}`, status: 'active', headId: 'boss1' },
      ];
      const teams: any[] = [
        { id: 'team-a-1', departmentId: 'dept-a-sales', leaderId: 'boss1', deletedAt: null },
        { id: 'team-b-1', departmentId: 'dept-b-fin', leaderId: 'boss1', deletedAt: null },
      ];
      const teamMembers: any[] = [
        { id: 'tm-a-1', teamId: 'team-a-1', userId: 'boss1', leftAt: null },
        { id: 'tm-b-1', teamId: 'team-b-1', userId: 'boss1', leftAt: null },
      ];
      const teamGrants: any[] = [
        { id: 'tg-a-1', teamId: 'team-a-1', entityType: 'relation', entityId: 'rel-a-shared', revokedAt: null },
        { id: 'tg-b-1', teamId: 'team-b-1', entityType: 'relation', entityId: 'rel-b-shared', revokedAt: null },
      ];
      const orderApprovalAuthorities: any[] = [
        { id: 'oaa-a', companyId: COMPANY_A, userId: 'boss1', businessLine: 'fabric', active: true },
        { id: 'oaa-b', companyId: COMPANY_B, userId: 'boss1', businessLine: 'fabric', active: true },
      ];
      const permissionOverrides: any[] = [
        { id: 'upo-a-1', companyId: COMPANY_A, userId: 'boss1', scope: 'sensitive:salary', isActive: true, deletedAt: null, expiresAt: null },
        { id: 'upo-a-2', companyId: COMPANY_A, userId: 'boss1', scope: 'users:admin', isActive: true, deletedAt: null, expiresAt: null },
        { id: 'upo-b-1', companyId: COMPANY_B, userId: 'boss1', scope: 'sensitive:cost', isActive: true, deletedAt: null, expiresAt: null },
      ];

      const roleOf = (roleId: string) => roles.find(r => r.id === roleId);
      const deptOf = (deptId: string | null) => departments.find(d => d.id === deptId) ?? null;
      const teamOf = (teamId: string) => teams.find(t => t.id === teamId);

      const userAccountFindUnique = vi.fn(async ({ where }: any) => {
        const u = users.find(row => row.id === where.id);
        if (!u) return null;
        return {
          ...u,
          companyMembers: memberships.filter(m => m.userId === u.id),
          roles: userRoles.filter(ur => ur.userId === u.id).map(ur => ({ ...ur, role: roleOf(ur.roleId), department: deptOf(ur.departmentId) })),
        };
      });

      const db: any = {
        $queryRawUnsafe: vi.fn(async () => []),
        company: {
          findUnique: vi.fn(async ({ where }: any) => companies.find(c => (where.id ? c.id === where.id : c.slug === where.slug)) ?? null),
          findUniqueOrThrow: vi.fn(async ({ where }: any) => {
            const row = companies.find(c => c.id === where.id);
            if (!row) throw { code: 'P2025' };
            return row;
          }),
          count: vi.fn(async () => companies.length),
          update: vi.fn(async ({ where, data }: any) => {
            const row = companies.find(c => c.id === where.id);
            if (!row) throw { code: 'P2025' };
            return Object.assign(row, data);
          }),
        },
        userAccount: {
          findUnique: userAccountFindUnique,
          findUniqueOrThrow: vi.fn(async ({ where }: any) => {
            const u = users.find(row => row.id === where.id);
            if (!u) throw { code: 'P2025' };
            return { ...u, primaryDepartment: deptOf(u.primaryDeptId ?? null) };
          }),
          findFirst: vi.fn(async ({ where }: any) => {
            const u = users.find(row => {
              if (where.id && row.id !== where.id) return false;
              if (where.email?.equals && row.email.toLowerCase() !== where.email.equals.toLowerCase()) return false;
              if (where.deletedAt === null && row.deletedAt !== null) return false;
              return true;
            });
            if (!u) return null;
            return {
              ...u,
              primaryDepartment: null,
              roles: userRoles.filter(ur => ur.userId === u.id).map(ur => ({ ...ur, role: roleOf(ur.roleId), department: deptOf(ur.departmentId) })),
            };
          }),
          update: vi.fn(async ({ where, data }: any) => {
            const u = users.find(row => row.id === where.id);
            if (!u) throw { code: 'P2025' };
            return Object.assign(u, data);
          }),
        },
        companyMember: {
          findFirst: vi.fn(async ({ where }: any) => {
            const m = memberships.find(row =>
              row.userId === where.userId
              && (!where.companyId || row.companyId === where.companyId)
              && (!where.status || row.status === where.status),
            );
            if (!m) return null;
            return { ...m, company: companies.find(c => c.id === m.companyId) };
          }),
          findUnique: vi.fn(async ({ where }: any) => {
            const m = memberships.find(row => row.companyId === where.companyId_userId.companyId && row.userId === where.companyId_userId.userId);
            return m ? { ...m } : null;
          }),
          findMany: vi.fn(async ({ where }: any) =>
            memberships.filter(m => m.companyId === where.companyId && (!where.status || m.status === where.status)),
          ),
          count: vi.fn(async ({ where }: any) => {
            return memberships.filter(m => {
              if (m.companyId !== where.companyId) return false;
              if (where.status && m.status !== where.status) return false;
              if (where.userId?.not && m.userId === where.userId.not) return false;
              const u = users.find(x => x.id === m.userId);
              if (!u || u.status !== 'active' || u.deletedAt !== null) return false;
              const requireSuperAdmin = where.user?.roles?.some?.role?.code === SYSTEM_ROLE_IDS.SUPER_ADMIN;
              if (requireSuperAdmin) {
                return userRoles.some(ur => ur.userId === m.userId && roleOf(ur.roleId)?.companyId === where.companyId && roleOf(ur.roleId)?.code === SYSTEM_ROLE_IDS.SUPER_ADMIN);
              }
              if (Array.isArray(where.OR)) {
                return where.OR.some((branch: any) => {
                  if (branch.userId?.in) return branch.userId.in.includes(m.userId);
                  if (branch.user?.roles?.some?.role?.code === SYSTEM_ROLE_IDS.SUPER_ADMIN) {
                    return userRoles.some(ur => ur.userId === m.userId && roleOf(ur.roleId)?.companyId === where.companyId && roleOf(ur.roleId)?.code === SYSTEM_ROLE_IDS.SUPER_ADMIN);
                  }
                  return false;
                });
              }
              return true;
            }).length;
          }),
          upsert: vi.fn(async ({ where, create, update }: any) => {
            const row = memberships.find(m => m.companyId === where.companyId_userId.companyId && m.userId === where.companyId_userId.userId);
            if (row) return Object.assign(row, update);
            memberships.push(create);
            return create;
          }),
          update: vi.fn(async ({ where, data }: any) => {
            const row = memberships.find(m => m.companyId === where.companyId_userId.companyId && m.userId === where.companyId_userId.userId);
            if (!row) throw { code: 'P2025' };
            return Object.assign(row, data);
          }),
        },
        userRole: {
          findFirst: vi.fn(async ({ where }: any) => {
            return userRoles.find(ur => {
              if (ur.userId !== where.userId) return false;
              const r = roleOf(ur.roleId);
              return r?.companyId === where.role.companyId && (!where.role.code || r?.code === where.role.code);
            }) ?? null;
          }),
          deleteMany: vi.fn(async ({ where }: any) => {
            const before = userRoles.length;
            userRoles = userRoles.filter(ur => !(ur.userId === where.userId && roleOf(ur.roleId)?.companyId === where.role.companyId));
            return { count: before - userRoles.length };
          }),
        },
        teamMember: {
          findMany: vi.fn(async ({ where }: any) =>
            teamMembers.filter(tm => tm.userId === where.userId && (where.leftAt === null ? tm.leftAt === null : true)),
          ),
          updateMany: vi.fn(async ({ where, data }: any) => {
            let count = 0;
            for (const tm of teamMembers) {
              const team = teamOf(tm.teamId);
              const dept = team ? deptOf(team.departmentId) : null;
              if (tm.userId === where.userId && tm.leftAt === null && dept?.companyId === where.team.department.companyId) {
                tm.leftAt = data.leftAt;
                count += 1;
              }
            }
            return { count };
          }),
        },
        team: {
          updateMany: vi.fn(async ({ where, data }: any) => {
            let count = 0;
            for (const t of teams) {
              const dept = deptOf(t.departmentId);
              if (t.leaderId === where.leaderId && dept?.companyId === where.department.companyId) {
                t.leaderId = data.leaderId;
                count += 1;
              }
            }
            return { count };
          }),
        },
        teamDataGrant: {
          findMany: vi.fn(async ({ where }: any) =>
            teamGrants.filter(g => where.teamId.in.includes(g.teamId) && g.entityType === where.entityType && g.revokedAt === null),
          ),
        },
        department: {
          findFirst: vi.fn(async ({ where }: any) =>
            departments.find(d => {
              if (where.id && d.id !== where.id) return false;
              if (where.companyId && d.companyId !== where.companyId) return false;
              if (where.headId && d.headId !== where.headId) return false;
              if (where.status && d.status !== where.status) return false;
              if (where.parentId?.not === null && d.parentId === null) return false;
              return true;
            }) ?? null,
          ),
          updateMany: vi.fn(async ({ where, data }: any) => {
            let count = 0;
            for (const d of departments) {
              if (d.companyId === where.companyId && d.headId === where.headId) {
                d.headId = data.headId;
                count += 1;
              }
            }
            return { count };
          }),
        },
        orderApprovalAuthority: {
          updateMany: vi.fn(async ({ where, data }: any) => {
            let count = 0;
            for (const row of orderApprovalAuthorities) {
              if (row.companyId === where.companyId && row.userId === where.userId && row.active === where.active) {
                row.active = data.active;
                count += 1;
              }
            }
            return { count };
          }),
        },
        userPermissionOverrides: {
          findMany: vi.fn(async ({ where }: any) =>
            permissionOverrides.filter(row =>
              row.userId === where.userId
              && (where.isActive === undefined || row.isActive === where.isActive)
              && (where.deletedAt === null ? row.deletedAt === null : true)
              && (!where.companyId || row.companyId === where.companyId),
            ),
          ),
          updateMany: vi.fn(async ({ where, data }: any) => {
            let count = 0;
            for (const row of permissionOverrides) {
              if (row.companyId === where.companyId && row.userId === where.userId && row.isActive === where.isActive) {
                row.isActive = data.isActive;
                count += 1;
              }
            }
            return { count };
          }),
        },
        auditLog: { create: vi.fn(async ({ data }: any) => data) },
      };
      db.$transaction = vi.fn(async (work: any) => work(db));

      const app = express();
      app.use(express.json());
      app.use('/api/platform', createPlatformRouter({
        prisma: db,
        publicUrl: 'https://example.invalid',
        email: { isReal: true, send: vi.fn(async () => undefined) } as any,
      }));
      app.use('/api/protected', createAccountStatusGuard(db), createAuthorizationSnapshotGuard({ prisma: db }), (_req, res) => {
        res.json({ ok: true });
      });

      const signPlatform = () => auth.signToken({ userId: 'platform', roles: [], permissions: ['*'], departmentIds: [] });
      const signMember = (userId: string, companyId: string) => {
        const u = users.find(x => x.id === userId)!;
        return auth.signToken({
          userId,
          companyId,
          roles: [],
          permissions: [],
          departmentIds: [],
          credentialVersion: u.metadata.credentialVersion,
        } as any);
      };

      for (const u of users) invalidateAccountStatusCache(u.id);
      __clearTeamShareCacheForTests();

      return {
        app,
        db,
        companies,
        users,
        memberships,
        getUserRoles: () => userRoles,
        departments,
        teams,
        teamMembers,
        orderApprovalAuthorities,
        permissionOverrides,
        userAccountFindUnique,
        signPlatform,
        signMember,
      };
    }

    it('移出公司成员在同一事务彻底清权/退组/卸任/删管理员/吊销会话并即时清缓存，重加后绝不幽灵复活且不影响他司', async () => {
      const h = createLifecycleHarness();
      const teamShare = createTeamShareService(h.db);
      const boss1TokenA = h.signMember('boss1', COMPANY_A);

      // 预热 accountStatusGuard 与 teamShareService 缓存
      expect((await request(h.app).get('/api/protected/ping').set('Authorization', `Bearer ${boss1TokenA}`)).status).toBe(200);
      expect((await teamShare.getActiveGrantedRelationIds('boss1')).sort()).toEqual(['rel-a-shared', 'rel-b-shared']);

      // 移出公司甲成员 boss1
      const del = await request(h.app)
        .delete(`/api/platform/companies/${COMPANY_A}/members/boss1`)
        .set('Authorization', `Bearer ${h.signPlatform()}`);
      expect(del.status).toBe(200);

      // 1) 公司甲归属与权限全部清零，公司乙完好无损
      expect(h.memberships.find(m => m.companyId === COMPANY_A && m.userId === 'boss1')?.status).toBe('left');
      expect(h.memberships.find(m => m.companyId === COMPANY_B && m.userId === 'boss1')?.status).toBe('active');
      expect(h.getUserRoles().filter(ur => ur.userId === 'boss1')).toEqual([
        expect.objectContaining({ roleId: `role-finance@${COMPANY_B}` }),
      ]);
      expect(h.teamMembers.find(tm => tm.id === 'tm-a-1')?.leftAt).toBeInstanceOf(Date);
      expect(h.teamMembers.find(tm => tm.id === 'tm-b-1')?.leftAt).toBeNull();
      expect(h.teams.find(t => t.id === 'team-a-1')?.leaderId).toBeNull();
      expect(h.teams.find(t => t.id === 'team-b-1')?.leaderId).toBe('boss1');
      expect(h.departments.find(d => d.id === 'dept-a-sales')?.headId).toBeNull();
      expect(h.departments.find(d => d.id === 'dept-b-fin')?.headId).toBe('boss1');
      expect(h.orderApprovalAuthorities.find(o => o.id === 'oaa-a')?.active).toBe(false);
      expect(h.orderApprovalAuthorities.find(o => o.id === 'oaa-b')?.active).toBe(true);
      expect(h.permissionOverrides.filter(o => o.companyId === COMPANY_A).every(o => o.isActive === false)).toBe(true);
      expect(h.permissionOverrides.find(o => o.id === 'upo-b-1')?.isActive).toBe(true);
      expect(h.users.find(u => u.id === 'boss1')?.primaryDeptId).toBeNull();

      // 2) company.settings.administratorIds 移除 boss1 且保留其他配置
      expect(h.companies.find(c => c.id === COMPANY_A)?.settings).toEqual({
        administratorIds: ['boss2'],
        generalManagerAppointedAt: '2026-10-01T00:00:00.000Z',
        workspaceName: '公司甲工作区',
      });
      expect(h.companies.find(c => c.id === COMPANY_B)?.settings).toEqual({ administratorIds: ['boss1'] });

      // 3) 会话凭据已吊销且 accountStatusGuard / teamShare 缓存已 0 秒失效
      const boss1 = h.users.find(u => u.id === 'boss1')!;
      expect(boss1.metadata.credentialVersion).not.toBe('v-boss1-init');
      expect(isTokenRevoked(boss1.metadata, Math.floor(Date.now() / 1000) - 5, 'v-boss1-init')).toBe(true);
      const denied = await request(h.app).get('/api/protected/ping').set('Authorization', `Bearer ${boss1TokenA}`);
      expect(denied.status).toBe(401);
      expect(denied.body.error).toBe('SESSION_REVOKED');
      expect(await teamShare.getActiveGrantedRelationIds('boss1')).toEqual(['rel-b-shared']);

      // 4) 重新加入公司甲：旧总经理/管理员/组长/部门主管/个人覆盖权限/旧部门视野绝不幽灵复活，他司权限完好，旧令牌依然作废
      const rejoin = await request(h.app)
        .post(`/api/platform/companies/${COMPANY_A}/members`)
        .set('Authorization', `Bearer ${h.signPlatform()}`)
        .send({ email: 'boss1@example.invalid' });
      expect(rejoin.status).toBe(200);
      expect(h.getUserRoles().filter(ur => ur.userId === 'boss1' && ur.roleId.endsWith(`@${COMPANY_A}`))).toEqual([]);
      expect(h.companies.find(c => c.id === COMPANY_A)?.settings.administratorIds).toEqual(['boss2']);
      expect(h.teams.find(t => t.id === 'team-a-1')?.leaderId).toBeNull();
      expect(h.users.find(u => u.id === 'boss1')?.primaryDeptId).toBeNull();
      expect(await loadEffectivePermissionScopes(h.db, 'boss1', [], COMPANY_A)).toEqual([]);
      expect(await loadEffectivePermissionScopes(h.db, 'boss1', [], COMPANY_B)).toContain('sensitive:cost');
      expect((await request(h.app).get('/api/protected/ping').set('Authorization', `Bearer ${boss1TokenA}`)).status).toBe(401);

      // 4b) 移除 staff1（其 primaryDeptId 指向公司乙 dept-b-fin）时，不得误清他司 primaryDeptId
      const delStaff1 = await request(h.app)
        .delete(`/api/platform/companies/${COMPANY_A}/members/staff1`)
        .set('Authorization', `Bearer ${h.signPlatform()}`);
      expect(delStaff1.status).toBe(200);
      expect(h.users.find(u => u.id === 'staff1')?.primaryDeptId).toBe('dept-b-fin');

      // 5) 保护最后一位总经理/管理员：移除 boss2 必报 409 LAST_OWNER 且不触发任何清理
      h.db.userRole.deleteMany.mockClear();
      h.db.teamMember.updateMany.mockClear();
      h.db.team.updateMany.mockClear();
      const lastDenied = await request(h.app)
        .delete(`/api/platform/companies/${COMPANY_A}/members/boss2`)
        .set('Authorization', `Bearer ${h.signPlatform()}`);
      expect(lastDenied.status).toBe(409);
      expect(lastDenied.body.error).toBe('LAST_OWNER');
      expect(h.db.userRole.deleteMany).not.toHaveBeenCalled();
      expect(h.db.teamMember.updateMany).not.toHaveBeenCalled();
      expect(h.db.team.updateMany).not.toHaveBeenCalled();
    });

    it.each(['suspended', 'closed'] as const)('将公司置为 %s 后立即失效该公司所有有效成员的 accountStatusGuard 缓存并拒绝访问', async (nextStatus) => {
      const h = createLifecycleHarness();
      const boss2Token = h.signMember('boss2', COMPANY_A);
      const staff1Token = h.signMember('staff1', COMPANY_A);

      // 1) 先预热两名有效成员的 accountStatusGuard 内存缓存
      expect((await request(h.app).get('/api/protected/ping').set('Authorization', `Bearer ${boss2Token}`)).status).toBe(200);
      expect((await request(h.app).get('/api/protected/ping').set('Authorization', `Bearer ${staff1Token}`)).status).toBe(200);

      // 确认缓存已命中（再次访问不再查询 userAccount.findUnique）
      const callsBeforeCacheHit = h.userAccountFindUnique.mock.calls.filter(([arg]) => arg.where.id === 'boss2' || arg.where.id === 'staff1').length;
      expect((await request(h.app).get('/api/protected/ping').set('Authorization', `Bearer ${boss2Token}`)).status).toBe(200);
      expect((await request(h.app).get('/api/protected/ping').set('Authorization', `Bearer ${staff1Token}`)).status).toBe(200);
      const callsAfterCacheHit = h.userAccountFindUnique.mock.calls.filter(([arg]) => arg.where.id === 'boss2' || arg.where.id === 'staff1').length;
      expect(callsAfterCacheHit).toBe(callsBeforeCacheHit);

      // 2) 停用/关闭公司
      const patch = await request(h.app)
        .patch(`/api/platform/companies/${COMPANY_A}`)
        .set('Authorization', `Bearer ${h.signPlatform()}`)
        .send({ status: nextStatus });
      expect(patch.status).toBe(200);

      // 3) 两名有效成员立刻触发 accountStatusGuard 缓存未命中回库校验，并立即被拒（403 COMPANY_ACCESS_DENIED）
      const rBoss2 = await request(h.app).get('/api/protected/ping').set('Authorization', `Bearer ${boss2Token}`);
      const rStaff1 = await request(h.app).get('/api/protected/ping').set('Authorization', `Bearer ${staff1Token}`);
      expect(rBoss2.status).toBe(403);
      expect(rBoss2.body.error).toBe('COMPANY_ACCESS_DENIED');
      expect(rStaff1.status).toBe(403);
      expect(rStaff1.body.error).toBe('COMPANY_ACCESS_DENIED');

      const callsAfterSuspend = h.userAccountFindUnique.mock.calls.filter(([arg]) => arg.where.id === 'boss2' || arg.where.id === 'staff1').length;
      expect(callsAfterSuspend).toBe(callsBeforeCacheHit + 2);
    });
  });

  describe('3. 新租户权限种子对齐 getDatabaseSeedScopeListForRole + 角色增权严拒未知权限且零英文码泄露', () => {
    it('provisionCompanyRoles 为新租户预置岗位使用 getDatabaseSeedScopeListForRole（补齐回款匹配建议权限）', async () => {
      const permissions: Array<{ id: string; scope: string; description?: string }> = [];
      const createdRoles: any[] = [];
      const rolePermissions: Array<{ roleId: string; permissionId: string }> = [];
      const tx: any = {
        role: {
          findMany: vi.fn(async () => []),
          create: vi.fn(async ({ data }: any) => {
            createdRoles.push(data);
            return data;
          }),
        },
        permission: {
          createMany: vi.fn(async ({ data }: any) => {
            for (const row of data) {
              if (!permissions.some(p => p.scope === row.scope)) permissions.push(row);
            }
            return { count: data.length };
          }),
          findMany: vi.fn(async ({ where }: any) => permissions.filter(p => where.scope.in.includes(p.scope))),
        },
        rolePermission: {
          createMany: vi.fn(async ({ data }: any) => {
            rolePermissions.push(...data);
            return { count: data.length };
          }),
        },
      };

      const count = await provisionCompanyRoles(tx, COMPANY_A);
      expect(count).toBe(COMPANY_SYSTEM_ROLE_CODES.length);

      const permById = new Map(permissions.map(p => [p.id, p.scope]));
      expect(permissions.find(p => p.scope === 'invoices:suggest_match')?.description).toBe(PERMISSION_SCOPES['invoices:suggest_match']);

      for (const code of COMPANY_SYSTEM_ROLE_CODES) {
        const granted = rolePermissions
          .filter(rp => rp.roleId === `${code}@${COMPANY_A}`)
          .map(rp => permById.get(rp.permissionId))
          .sort();
        expect(granted, `role=${code}`).toEqual(getDatabaseSeedScopeListForRole(code as SystemRoleId).sort());
      }

      const scopesOf = (code: string) =>
        rolePermissions.filter(rp => rp.roleId === `${code}@${COMPANY_A}`).map(rp => permById.get(rp.permissionId));
      for (const expectedRole of [SYSTEM_ROLE_IDS.SALES, SYSTEM_ROLE_IDS.SALES_MANAGER, SYSTEM_ROLE_IDS.FINANCE, SYSTEM_ROLE_IDS.ADMIN, SYSTEM_ROLE_IDS.SUPER_ADMIN]) {
        expect(scopesOf(expectedRole)).toContain('invoices:suggest_match');
      }
      expect(scopesOf(SYSTEM_ROLE_IDS.QC)).not.toContain('invoices:suggest_match');
      expect(scopesOf(SYSTEM_ROLE_IDS.LOGISTICS)).not.toContain('invoices:suggest_match');
    });

    it.each(['findMany', 'findUniqueOnly'] as const)('PATCH /admin/roles/:id/permissions 对未知 addScopes 严格返回 400 INVALID_PERMISSION（模式=%s），不落库、不写审计且绝不泄露英文权限码', async (mode) => {
      const catalog = [
        { id: 'perm_orders_read', scope: 'orders:read' },
        { id: 'perm_orders_write', scope: 'orders:write' },
      ];
      const permissionDelegate: any = {
        findUnique: vi.fn(async ({ where }: any) => catalog.find(p => p.scope === where.scope) ?? null),
      };
      if (mode === 'findMany') {
        permissionDelegate.findMany = vi.fn(async ({ where }: any) => catalog.filter(p => where.scope.in.includes(p.scope)));
      }
      const prisma: any = {
        role: {
          findUnique: vi.fn(async ({ where }: any) => (where.id === 'role-sales' ? { id: 'role-sales', name: '业务员', isSystem: true, companyId: null } : null)),
          findMany: vi.fn(async () => []),
        },
        permission: permissionDelegate,
        rolePermission: {
          upsert: vi.fn(async () => ({})),
          deleteMany: vi.fn(async () => ({ count: 0 })),
        },
        auditLog: { create: vi.fn(async () => ({})) },
      };
      prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));

      const app = express();
      app.use(express.json());
      app.use('/admin', createAdminRouter({ prisma }));
      const ownerToken = createAuthService().signToken({
        userId: 'owner-1',
        roles: ['owner'],
        permissions: ['*'],
        departmentIds: [],
      });

      const unknownScope = 'secret_internal:ghost_capability';
      const res = await request(app)
        .patch('/admin/roles/role-sales/permissions')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ addPermissions: ['orders:read', unknownScope], removePermissions: ['orders:read'] });

      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ ok: false, error: 'INVALID_PERMISSION' });
      expect(String(res.body.message)).not.toContain(unknownScope);
      expect(String(res.body.message)).not.toMatch(/[a-z]+:[a-z_]+/i);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.rolePermission.upsert).not.toHaveBeenCalled();
      expect(prisma.rolePermission.deleteMany).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();

      // 空白/非字符串权限项与带空格通配符同样严格拒收
      const blankRes = await request(app)
        .patch('/admin/roles/role-sales/permissions')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ addPermissions: ['   '] });
      expect(blankRes.status).toBe(400);
      expect(blankRes.body.error).toBe('INVALID_PERMISSION');

      const spacedWildcard = await request(app)
        .patch('/admin/roles/role-sales/permissions')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ addPermissions: [' * '] });
      expect(spacedWildcard.status).toBe(400);
      expect(spacedWildcard.body.error).toBe('INVALID_PERMISSION');
      expect(prisma.$transaction).not.toHaveBeenCalled();

      // POST /admin/roles 遇到未知权限同样不泄露英文权限码
      if (mode === 'findMany') {
        const postUnknown = await request(app)
          .post('/admin/roles')
          .set('Authorization', `Bearer ${ownerToken}`)
          .send({ name: '自定义单证', permissions: ['orders:read', unknownScope] });
        expect(postUnknown.status).toBe(400);
        expect(postUnknown.body.error).toBe('INVALID_PERMISSION');
        expect(String(postUnknown.body.message)).not.toContain(unknownScope);
        expect(String(postUnknown.body.message)).not.toMatch(/[a-z]+:[a-z_]+/i);
      }
    });
  });

  describe('4. 审计 CSV 固定上海时区（TZ=UTC 与 TZ=Asia/Shanghai 输出 100% 一致）', () => {
    it('固定按 Asia/Shanghai 格式化常规时间、零点边界与跨年边界，非法值原样带出', () => {
      expect(csvTime('2026-08-07T02:00:00.000Z')).toBe('2026-08-07 10:00:00');
      expect(csvTime('2026-08-07T16:00:00.000Z')).toBe('2026-08-08 00:00:00'); // 严禁出现 24:00:00
      expect(csvTime('2026-12-31T16:30:05.000Z')).toBe('2027-01-01 00:30:05');
      expect(csvTime(new Date('2026-03-15T15:59:59.000Z'))).toBe('2026-03-15 23:59:59');
      expect(csvTime('not-a-date')).toBe('not-a-date');

      const csv = buildEntityAuditCsv([{ createdAt: '2026-08-07T16:00:00.000Z', action: 'approve' }]);
      expect(csv).toContain('2026-08-08 00:00:00,');
    });

    it('在真实子进程 TZ=UTC、TZ=Asia/Shanghai 与 TZ=America/New_York 下导出时间戳逐字节完全一致', () => {
      const serverRoot = fileURLToPath(new URL('../../', import.meta.url));
      const tsxBin = fileURLToPath(new URL('../../node_modules/.bin/tsx', import.meta.url));
      const probe = `
        import { csvTime, buildEntityAuditCsv } from './src/audit/entityCsv';
        const samples = [
          '2026-08-07T02:00:00.000Z',
          '2026-08-07T16:00:00.000Z',
          '2026-12-31T16:30:05.000Z',
          '2026-03-15T15:59:59.000Z',
        ];
        const csv = buildEntityAuditCsv([{ createdAt: '2026-08-07T02:00:00.000Z', action: 'export_check' }]);
        process.stdout.write(JSON.stringify({ times: samples.map(s => csvTime(s)), csv }));
      `;
      const runWithTz = (tz: string) =>
        JSON.parse(
          execFileSync(tsxBin, ['-e', probe], {
            cwd: serverRoot,
            env: { ...process.env, TZ: tz },
            encoding: 'utf8',
          }),
        );

      const utcOut = runWithTz('UTC');
      const shanghaiOut = runWithTz('Asia/Shanghai');
      const nyOut = runWithTz('America/New_York');
      const expected = [
        '2026-08-07 10:00:00',
        '2026-08-08 00:00:00',
        '2027-01-01 00:30:05',
        '2026-03-15 23:59:59',
      ];
      expect(utcOut.times).toEqual(expected);
      expect(shanghaiOut.times).toEqual(expected);
      expect(nyOut.times).toEqual(expected);
      expect(utcOut.csv).toBe(shanghaiOut.csv);
      expect(nyOut.csv).toBe(shanghaiOut.csv);
    });
  });
});
