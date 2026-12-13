import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { companyDataScope } from './companyLibrary';
import { MistRepository, type MistContract } from './repository';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { retireOrganizationDepartment } from '../hr/organizationService';
import { companyHrClient } from '../hr/companyClient';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';
import { setCompanyAccountAccess } from '../admin/companyAccountLifecycle';
import { createApprovalRoutingService, NO_REVIEWER_RESOLVED } from '../approvals/approvalRoutingService';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { applyMistCommand, createMistState, mistCommandPermission, type MistState } from '../shared/mistWorkspace';
import { applyDataScope, scopedVisibility, scopedWriteViolation } from '../shared/mistDataScopeCore';
import * as teamShareService from '../teams/teamShareService';
import * as accountStatusGuard from '../auth/accountStatusGuard';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const NOW = '2026-10-20T04:00:00.000Z';

type CompanyRow = { id: string; status: string; seatLimit: number | null; settings: Record<string, unknown> };
type UserRow = {
  id: string;
  displayName: string;
  email: string;
  status: string;
  deletedAt: bigint | null;
  platformRole: string | null;
  primaryDeptId: string | null;
  metadata: Record<string, unknown>;
};
type CompanyMemberRow = {
  id: string;
  companyId: string;
  userId: string;
  status: string;
  jobTitle?: string | null;
  joinedAt: Date;
  createdAt: Date;
};
type DepartmentRow = {
  id: string;
  companyId: string;
  name: string;
  parentId: string | null;
  headId: string | null;
  status: string;
  metadata?: Record<string, unknown>;
  updatedAt: Date;
};
type RoleRow = { id: string; companyId: string; code: string | null; name: string; isSystem: boolean };
type UserRoleRow = { id: string; userId: string; roleId: string; departmentId: string | null; createdAt: Date };
type TeamRow = { id: string; departmentId: string; name: string; leaderId: string | null; status: string; deletedAt: bigint | null };
type TeamMemberRow = { id: string; teamId: string; userId: string; leftAt: Date | null };
type ProfileRow = {
  id: string;
  companyId: string;
  userId: string;
  employeeNo: string;
  hireDate: string;
  regularDate: string | null;
  employmentStatus: string;
  deletedAt: bigint | null;
};
type EventRow = {
  id: string;
  companyId: string;
  userId: string;
  type: string;
  fromStatus: string | null;
  toStatus: string | null;
  effectiveDate: string;
  fromDeptId: string | null;
  toDeptId: string | null;
  fromPositionId: string | null;
  toPositionId: string | null;
  reason: string | null;
  operatorId: string;
  createdAt: Date;
};
type JobPositionRow = { id: string; departmentId: string | null; deletedAt: bigint | null };

interface OrgStore {
  companies: CompanyRow[];
  users: UserRow[];
  companyMembers: CompanyMemberRow[];
  departments: DepartmentRow[];
  roles: RoleRow[];
  userRoles: UserRoleRow[];
  teams: TeamRow[];
  teamMembers: TeamMemberRow[];
  employeeProfiles: ProfileRow[];
  employmentEvents: EventRow[];
  jobPositions: JobPositionRow[];
  auditLogs: any[];
}

function createOrgPrisma(seed?: Partial<OrgStore>) {
  const store: OrgStore = {
    companies: seed?.companies ?? [
      { id: COMPANY_A, status: 'active', seatLimit: null, settings: {} },
      { id: COMPANY_B, status: 'active', seatLimit: null, settings: {} },
    ],
    users: seed?.users ?? [],
    companyMembers: seed?.companyMembers ?? [],
    departments: seed?.departments ?? [],
    roles: seed?.roles ?? [],
    userRoles: seed?.userRoles ?? [],
    teams: seed?.teams ?? [],
    teamMembers: seed?.teamMembers ?? [],
    employeeProfiles: seed?.employeeProfiles ?? [],
    employmentEvents: seed?.employmentEvents ?? [],
    jobPositions: seed?.jobPositions ?? [],
    auditLogs: seed?.auditLogs ?? [],
  };

  function matchScalar(value: unknown, filter: any): boolean {
    if (filter === undefined) return true;
    if (filter === null || typeof filter !== 'object' || filter instanceof Date || typeof filter === 'bigint') {
      return (value ?? null) === filter;
    }
    if ('in' in filter) return Array.isArray(filter.in) && filter.in.includes(value);
    if ('not' in filter) {
      if (filter.not === null) return value !== null && value !== undefined;
      return (value ?? null) !== filter.not;
    }
    if ('equals' in filter) {
      if (filter.mode === 'insensitive' && typeof value === 'string' && typeof filter.equals === 'string') {
        return value.toLowerCase() === filter.equals.toLowerCase();
      }
      return value === filter.equals;
    }
    return true;
  }

  function buildDelegates(db: OrgStore) {
    const deptById = (id: string | null | undefined) => (id ? db.departments.find(d => d.id === id) ?? null : null);
    const roleById = (id: string) => db.roles.find(r => r.id === id) ?? null;

    const matchDepartment = (d: DepartmentRow, where: any): boolean => {
      if (!where) return true;
      if (where.AND) {
        const list = Array.isArray(where.AND) ? where.AND : [where.AND];
        if (!list.every((sub: any) => matchDepartment(d, sub))) return false;
      }
      if (!matchScalar(d.id, where.id)) return false;
      if (!matchScalar(d.companyId, where.companyId)) return false;
      if (!matchScalar(d.status, where.status)) return false;
      if (!matchScalar(d.parentId, where.parentId)) return false;
      if (!matchScalar(d.headId, where.headId)) return false;
      if (!matchScalar(d.name, where.name)) return false;
      return true;
    };

    const matchRole = (r: RoleRow, where: any): boolean => {
      if (!where) return true;
      if (!matchScalar(r.id, where.id)) return false;
      if (!matchScalar(r.companyId, where.companyId)) return false;
      if (!matchScalar(r.code, where.code)) return false;
      if (!matchScalar(r.isSystem, where.isSystem)) return false;
      return true;
    };

    const matchUserRole = (ur: UserRoleRow, where: any): boolean => {
      if (!where) return true;
      if (where.AND) {
        const list = Array.isArray(where.AND) ? where.AND : [where.AND];
        if (!list.every((sub: any) => matchUserRole(ur, sub))) return false;
      }
      if (!matchScalar(ur.userId, where.userId)) return false;
      if (!matchScalar(ur.roleId, where.roleId)) return false;
      if (!matchScalar(ur.departmentId, where.departmentId)) return false;
      if (where.role) {
        const r = roleById(ur.roleId);
        if (!r || !matchRole(r, where.role)) return false;
      }
      if (where.department) {
        const d = deptById(ur.departmentId);
        if (!d || !matchDepartment(d, where.department)) return false;
      }
      if (where.user) {
        const u = db.users.find(x => x.id === ur.userId);
        if (!u || !matchUser(u, where.user)) return false;
      }
      return true;
    };

    const matchCompanyMember = (m: CompanyMemberRow, where: any): boolean => {
      if (!where) return true;
      if (!matchScalar(m.companyId, where.companyId)) return false;
      if (!matchScalar(m.userId, where.userId)) return false;
      if (!matchScalar(m.status, where.status)) return false;
      if (where.user) {
        const u = db.users.find(x => x.id === m.userId);
        if (!u || !matchUser(u, where.user)) return false;
      }
      return true;
    };

    const matchUser = (u: UserRow, where: any): boolean => {
      if (!where) return true;
      if (where.AND) {
        const list = Array.isArray(where.AND) ? where.AND : [where.AND];
        if (!list.every((sub: any) => matchUser(u, sub))) return false;
      }
      if (where.OR) {
        if (!where.OR.some((sub: any) => matchUser(u, sub))) return false;
      }
      if (!matchScalar(u.id, where.id)) return false;
      if (!matchScalar(u.status, where.status)) return false;
      if (!matchScalar(u.deletedAt, where.deletedAt)) return false;
      if (!matchScalar(u.primaryDeptId, where.primaryDeptId)) return false;
      if (!matchScalar(u.email, where.email)) return false;
      if (where.primaryDepartment) {
        const d = deptById(u.primaryDeptId);
        if (!d || !matchDepartment(d, where.primaryDepartment)) return false;
      }
      if (where.roles) {
        const userRoles = db.userRoles.filter(ur => ur.userId === u.id);
        if (where.roles.some && !userRoles.some(ur => matchUserRole(ur, where.roles.some))) return false;
        if (where.roles.none && userRoles.some(ur => matchUserRole(ur, where.roles.none))) return false;
      }
      if (where.companyMembers) {
        const members = db.companyMembers.filter(m => m.userId === u.id);
        if (where.companyMembers.some && !members.some(m => matchCompanyMember(m, where.companyMembers.some))) return false;
      }
      return true;
    };

    const matchTeam = (t: TeamRow, where: any): boolean => {
      if (!where) return true;
      if (where.AND) {
        const list = Array.isArray(where.AND) ? where.AND : [where.AND];
        if (!list.every((sub: any) => matchTeam(t, sub))) return false;
      }
      if (!matchScalar(t.id, where.id)) return false;
      if (!matchScalar(t.departmentId, where.departmentId)) return false;
      if (!matchScalar(t.leaderId, where.leaderId)) return false;
      if (!matchScalar(t.status, where.status)) return false;
      if (!matchScalar(t.deletedAt, where.deletedAt)) return false;
      if (where.department) {
        const d = deptById(t.departmentId);
        if (!d || !matchDepartment(d, where.department)) return false;
      }
      return true;
    };

    const matchTeamMember = (tm: TeamMemberRow, where: any): boolean => {
      if (!where) return true;
      if (where.AND) {
        const list = Array.isArray(where.AND) ? where.AND : [where.AND];
        if (!list.every((sub: any) => matchTeamMember(tm, sub))) return false;
      }
      if (!matchScalar(tm.userId, where.userId)) return false;
      if (!matchScalar(tm.teamId, where.teamId)) return false;
      if (!matchScalar(tm.leftAt, where.leftAt)) return false;
      if (where.team) {
        const t = db.teams.find(x => x.id === tm.teamId);
        if (!t || !matchTeam(t, where.team)) return false;
      }
      return true;
    };

    const decorateUser = (u: UserRow, include?: any) => {
      const out: any = { ...u };
      if (include?.roles) {
        const rWhere = include.roles.where;
        out.roles = db.userRoles
          .filter(ur => ur.userId === u.id && matchUserRole(ur, rWhere))
          .map(ur => ({
            ...ur,
            ...(include.roles.include?.role ? { role: roleById(ur.roleId) } : {}),
            ...(include.roles.include?.department ? { department: deptById(ur.departmentId) } : {}),
          }));
      }
      if (include?.primaryDepartment) out.primaryDepartment = deptById(u.primaryDeptId);
      return out;
    };

    const delegates: any = {
      $queryRaw: vi.fn(async () => [{ id: COMPANY_A }]),
      company: {
        findUnique: vi.fn(async ({ where }: any) => db.companies.find(c => c.id === where.id) ?? null),
        findFirst: vi.fn(async ({ where }: any) => db.companies.find(c => c.id === where.id) ?? null),
        update: vi.fn(async ({ where, data }: any) => {
          const row = db.companies.find(c => c.id === where.id)!;
          Object.assign(row, data);
          return row;
        }),
      },
      userAccount: {
        findUnique: vi.fn(async ({ where, include }: any) => {
          const u = db.users.find(x => x.id === where.id);
          return u ? decorateUser(u, include) : null;
        }),
        findFirst: vi.fn(async ({ where, include }: any) => {
          const u = db.users.find(x => matchUser(x, where));
          return u ? decorateUser(u, include) : null;
        }),
        findMany: vi.fn(async ({ where, include }: any = {}) =>
          db.users.filter(x => matchUser(x, where)).map(x => decorateUser(x, include)),
        ),
        count: vi.fn(async ({ where }: any = {}) => db.users.filter(x => matchUser(x, where)).length),
        update: vi.fn(async ({ where, data }: any) => {
          const u = db.users.find(x => x.id === where.id)!;
          Object.assign(u, data);
          return u;
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const u of db.users) {
            if (matchUser(u, where)) {
              Object.assign(u, data);
              count++;
            }
          }
          return { count };
        }),
      },
      companyMember: {
        findUnique: vi.fn(async ({ where, include }: any) => {
          const m = where.companyId_userId
            ? db.companyMembers.find(x => x.companyId === where.companyId_userId.companyId && x.userId === where.companyId_userId.userId)
            : db.companyMembers.find(x => x.id === where.id);
          if (!m) return null;
          return {
            ...m,
            ...(include?.company ? { company: db.companies.find(c => c.id === m.companyId) ?? null } : {}),
            ...(include?.user ? { user: decorateUser(db.users.find(u => u.id === m.userId)!, include.user.include) } : {}),
          };
        }),
        findUniqueOrThrow: vi.fn(async (args: any) => {
          const row = await delegates.companyMember.findUnique(args);
          if (!row) throw new Error('companyMember not found');
          return row;
        }),
        findMany: vi.fn(async ({ where }: any = {}) =>
          db.companyMembers
            .filter(m => matchCompanyMember(m, where))
            .map(m => ({ ...m, user: db.users.find(u => u.id === m.userId) })),
        ),
        count: vi.fn(async ({ where }: any = {}) => db.companyMembers.filter(m => matchCompanyMember(m, where)).length),
        update: vi.fn(async ({ where, data }: any) => {
          const m = where.companyId_userId
            ? db.companyMembers.find(x => x.companyId === where.companyId_userId.companyId && x.userId === where.companyId_userId.userId)!
            : db.companyMembers.find(x => x.id === where.id)!;
          Object.assign(m, data);
          return m;
        }),
      },
      department: {
        findUnique: vi.fn(async ({ where }: any) => db.departments.find(d => matchDepartment(d, where)) ?? null),
        findFirst: vi.fn(async ({ where }: any) => db.departments.find(d => matchDepartment(d, where)) ?? null),
        findMany: vi.fn(async ({ where }: any = {}) => db.departments.filter(d => matchDepartment(d, where))),
        update: vi.fn(async ({ where, data }: any) => {
          const d = db.departments.find(x => x.id === where.id)!;
          Object.assign(d, data);
          return d;
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const d of db.departments) {
            if (matchDepartment(d, where)) {
              Object.assign(d, data);
              count++;
            }
          }
          return { count };
        }),
      },
      role: {
        findFirst: vi.fn(async ({ where }: any) => db.roles.find(r => matchRole(r, where)) ?? null),
        findMany: vi.fn(async ({ where }: any = {}) => db.roles.filter(r => matchRole(r, where))),
      },
      userRole: {
        findFirst: vi.fn(async ({ where }: any) => db.userRoles.find(ur => matchUserRole(ur, where)) ?? null),
        findMany: vi.fn(async ({ where, take }: any = {}) => {
          const rows = db.userRoles
            .filter(ur => matchUserRole(ur, where))
            .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
          return (take ? rows.slice(0, take) : rows).map(ur => ({
            ...ur,
            role: roleById(ur.roleId),
            department: deptById(ur.departmentId),
          }));
        }),
        deleteMany: vi.fn(async ({ where }: any) => {
          const before = db.userRoles.length;
          db.userRoles = db.userRoles.filter(ur => !matchUserRole(ur, where));
          return { count: before - db.userRoles.length };
        }),
        create: vi.fn(async ({ data }: any) => {
          const row: UserRoleRow = { createdAt: new Date(NOW), ...data };
          db.userRoles.push(row);
          return row;
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const ur of db.userRoles) {
            if (matchUserRole(ur, where)) {
              Object.assign(ur, data);
              count++;
            }
          }
          return { count };
        }),
      },
      team: {
        findMany: vi.fn(async ({ where }: any = {}) => db.teams.filter(t => matchTeam(t, where))),
        count: vi.fn(async ({ where }: any = {}) => db.teams.filter(t => matchTeam(t, where)).length),
        updateMany: vi.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const t of db.teams) {
            if (matchTeam(t, where)) {
              Object.assign(t, data);
              count++;
            }
          }
          return { count };
        }),
      },
      teamMember: {
        findMany: vi.fn(async ({ where }: any = {}) => db.teamMembers.filter(tm => matchTeamMember(tm, where))),
        updateMany: vi.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const tm of db.teamMembers) {
            if (matchTeamMember(tm, where)) {
              Object.assign(tm, data);
              count++;
            }
          }
          return { count };
        }),
      },
      employeeProfile: {
        findUnique: vi.fn(async ({ where }: any) =>
          db.employeeProfiles.find(
            p => p.companyId === where.companyId_userId.companyId && p.userId === where.companyId_userId.userId,
          ) ?? null,
        ),
        findFirst: vi.fn(async ({ where }: any) =>
          db.employeeProfiles.find(
            p =>
              matchScalar(p.companyId, where.companyId)
              && matchScalar(p.userId, where.userId)
              && matchScalar(p.deletedAt, where.deletedAt),
          ) ?? null,
        ),
        update: vi.fn(async ({ where, data }: any) => {
          const p = db.employeeProfiles.find(x => x.id === where.id)!;
          Object.assign(p, data);
          return p;
        }),
      },
      employmentEvent: {
        findFirst: vi.fn(async ({ where }: any) => {
          const rows = db.employmentEvents
            .filter(
              e =>
                matchScalar(e.companyId, where.companyId)
                && matchScalar(e.userId, where.userId)
                && matchScalar(e.type, where.type),
            )
            .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || b.createdAt.getTime() - a.createdAt.getTime());
          return rows[0] ?? null;
        }),
        create: vi.fn(async ({ data }: any) => {
          const row: EventRow = { createdAt: new Date(NOW), ...data };
          db.employmentEvents.push(row);
          return row;
        }),
      },
      jobPosition: {
        count: vi.fn(async ({ where }: any = {}) =>
          db.jobPositions.filter(j => matchScalar(j.departmentId, where?.departmentId) && matchScalar(j.deletedAt, where?.deletedAt)).length,
        ),
        updateMany: vi.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const j of db.jobPositions) {
            if (matchScalar(j.departmentId, where?.departmentId) && matchScalar(j.deletedAt, where?.deletedAt)) {
              Object.assign(j, data);
              count++;
            }
          }
          return { count };
        }),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => {
          db.auditLogs.push(data);
          return data;
        }),
      },
      userVerificationCode: {
        deleteMany: vi.fn(async () => ({ count: 0 })),
      },
    };
    return delegates;
  }

  const root = buildDelegates(store);
  const prisma: any = {
    ...root,
    $transaction: vi.fn(async (work: (tx: any) => Promise<any>) => {
      const snapshot = structuredClone(store);
      const tx = buildDelegates(snapshot);
      const result = await work(tx);
      Object.assign(store, snapshot);
      return result;
    }),
  };
  return { prisma, store };
}

function buildStandardOrgFixture() {
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  return createOrgPrisma({
    users: [
      { id: 'boss-a', displayName: '总经理甲', email: 'boss@a.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: null, metadata: { credentialVersion: 'v-boss' } },
      { id: 'head-a', displayName: '部门A主管', email: 'heada@a.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: 'dept-a', metadata: { credentialVersion: 'v-heada' } },
      { id: 'head-b', displayName: '部门B主管', email: 'headb@a.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: 'dept-b', metadata: { credentialVersion: 'v-headb' } },
      { id: 'staff-1', displayName: '业务员甲', email: 'staff1@a.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: 'dept-a', metadata: { credentialVersion: 'v-staff1' } },
      { id: 'staff-a-stay', displayName: '留部业务员', email: 'stay@a.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: 'dept-a', metadata: { credentialVersion: 'v-stay' } },
      { id: 'multi-user', displayName: '多公司员工', email: 'multi@ab.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: 'dept-b-foreign', metadata: { credentialVersion: 'v-multi' } },
      { id: 'admin-a', displayName: '管理员甲', email: 'admin@a.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: 'dept-a', metadata: { credentialVersion: 'v-admina' } },
      { id: 'admin-b', displayName: '管理员乙', email: 'adminb@a.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: 'dept-b', metadata: { credentialVersion: 'v-adminb' } },
    ],
    companyMembers: [
      { id: 'cm-boss', companyId: COMPANY_A, userId: 'boss-a', status: 'active', joinedAt: createdAt, createdAt },
      { id: 'cm-heada', companyId: COMPANY_A, userId: 'head-a', status: 'active', joinedAt: createdAt, createdAt },
      { id: 'cm-heada-b', companyId: COMPANY_B, userId: 'head-a', status: 'active', joinedAt: createdAt, createdAt },
      { id: 'cm-headb', companyId: COMPANY_A, userId: 'head-b', status: 'active', joinedAt: createdAt, createdAt },
      { id: 'cm-staff1', companyId: COMPANY_A, userId: 'staff-1', status: 'active', joinedAt: createdAt, createdAt },
      { id: 'cm-stay', companyId: COMPANY_A, userId: 'staff-a-stay', status: 'active', joinedAt: createdAt, createdAt },
      { id: 'cm-multi-a', companyId: COMPANY_A, userId: 'multi-user', status: 'active', joinedAt: createdAt, createdAt },
      { id: 'cm-multi-b', companyId: COMPANY_B, userId: 'multi-user', status: 'active', joinedAt: createdAt, createdAt },
      { id: 'cm-admina', companyId: COMPANY_A, userId: 'admin-a', status: 'active', joinedAt: createdAt, createdAt },
      { id: 'cm-adminb', companyId: COMPANY_A, userId: 'admin-b', status: 'active', joinedAt: createdAt, createdAt },
    ],
    departments: [
      { id: 'root-a', companyId: COMPANY_A, name: '公司A', parentId: null, headId: null, status: 'active', updatedAt: createdAt },
      { id: 'dept-a', companyId: COMPANY_A, name: '成衣业务一部', parentId: 'root-a', headId: 'head-a', status: 'active', updatedAt: createdAt },
      { id: 'dept-b', companyId: COMPANY_A, name: '面料业务二部', parentId: 'root-a', headId: 'head-b', status: 'active', updatedAt: createdAt },
      { id: 'dept-c', companyId: COMPANY_A, name: '拓展业务三部', parentId: 'root-a', headId: null, status: 'active', updatedAt: createdAt },
      { id: 'root-b', companyId: COMPANY_B, name: '公司B', parentId: null, headId: null, status: 'active', updatedAt: createdAt },
      { id: 'dept-b-foreign', companyId: COMPANY_B, name: '他司业务部', parentId: 'root-b', headId: 'head-a', status: 'active', updatedAt: createdAt },
    ],
    roles: [
      { id: `role-super-admin@${COMPANY_A}`, companyId: COMPANY_A, code: SYSTEM_ROLE_IDS.SUPER_ADMIN, name: '总经理', isSystem: true },
      { id: `role-admin@${COMPANY_A}`, companyId: COMPANY_A, code: SYSTEM_ROLE_IDS.ADMIN, name: '管理员', isSystem: true },
      { id: `role-finance@${COMPANY_A}`, companyId: COMPANY_A, code: SYSTEM_ROLE_IDS.FINANCE, name: '财务', isSystem: true },
      { id: `role-sales-manager@${COMPANY_A}`, companyId: COMPANY_A, code: SYSTEM_ROLE_IDS.SALES_MANAGER, name: '业务主管', isSystem: true },
      { id: `role-sales@${COMPANY_A}`, companyId: COMPANY_A, code: SYSTEM_ROLE_IDS.SALES, name: '业务员', isSystem: true },
      { id: `role-sales@${COMPANY_B}`, companyId: COMPANY_B, code: SYSTEM_ROLE_IDS.SALES, name: '他司业务员', isSystem: true },
    ],
    userRoles: [
      { id: 'ur-boss', userId: 'boss-a', roleId: `role-super-admin@${COMPANY_A}`, departmentId: null, createdAt },
      { id: 'ur-heada', userId: 'head-a', roleId: `role-sales-manager@${COMPANY_A}`, departmentId: 'dept-a', createdAt },
      { id: 'ur-heada-b', userId: 'head-a', roleId: `role-sales@${COMPANY_B}`, departmentId: 'dept-b-foreign', createdAt },
      { id: 'ur-headb', userId: 'head-b', roleId: `role-sales-manager@${COMPANY_A}`, departmentId: 'dept-b', createdAt },
      { id: 'ur-staff1', userId: 'staff-1', roleId: `role-sales@${COMPANY_A}`, departmentId: 'dept-a', createdAt },
      { id: 'ur-stay', userId: 'staff-a-stay', roleId: `role-sales@${COMPANY_A}`, departmentId: 'dept-a', createdAt },
      { id: 'ur-multi-a', userId: 'multi-user', roleId: `role-sales@${COMPANY_A}`, departmentId: 'dept-a', createdAt },
      { id: 'ur-multi-b', userId: 'multi-user', roleId: `role-sales@${COMPANY_B}`, departmentId: 'dept-b-foreign', createdAt },
      { id: 'ur-admina', userId: 'admin-a', roleId: `role-admin@${COMPANY_A}`, departmentId: 'dept-a', createdAt },
      { id: 'ur-adminb', userId: 'admin-b', roleId: `role-admin@${COMPANY_A}`, departmentId: 'dept-b', createdAt },
    ],
    teams: [
      { id: 'team-a', departmentId: 'dept-a', name: '一部小组', leaderId: 'head-a', status: 'active', deletedAt: null },
      { id: 'team-b', departmentId: 'dept-b', name: '二部小组', leaderId: 'head-b', status: 'active', deletedAt: null },
      { id: 'team-foreign', departmentId: 'dept-b-foreign', name: '他司小组', leaderId: 'head-a', status: 'active', deletedAt: null },
    ],
    teamMembers: [
      { id: 'tm-heada', teamId: 'team-a', userId: 'head-a', leftAt: null },
      { id: 'tm-heada-b', teamId: 'team-foreign', userId: 'head-a', leftAt: null },
      { id: 'tm-staff1', teamId: 'team-a', userId: 'staff-1', leftAt: null },
    ],
    employeeProfiles: [
      { id: 'ep-heada', companyId: COMPANY_A, userId: 'head-a', employeeNo: 'E0001', hireDate: '2026-01-10', regularDate: '2026-04-10', employmentStatus: 'Regular', deletedAt: null },
      { id: 'ep-staff1', companyId: COMPANY_A, userId: 'staff-1', employeeNo: 'E0002', hireDate: '2026-01-10', regularDate: '2026-04-10', employmentStatus: 'Regular', deletedAt: null },
      { id: 'ep-multi', companyId: COMPANY_A, userId: 'multi-user', employeeNo: 'E0003', hireDate: '2026-01-10', regularDate: '2026-04-10', employmentStatus: 'Regular', deletedAt: null },
    ],
  });
}

const makeActor = (userId: string, roleCode: string = SYSTEM_ROLE_IDS.SALES_MANAGER) => ({
  userId,
  displayName: userId,
  roles: [] as any[],
  roleIds: [`${roleCode}@${COMPANY_A}`],
  permissions: getDefaultScopeListForRole(roleCode as any),
  departmentIds: [],
  companyId: COMPANY_A,
  authorizationLoaded: true as const,
});

function buildDeptBState(ownerId: string): MistState {
  const base = createMistState({ id: () => randomUUID(), now: NOW, actorName: 'boss-a', actorId: 'boss-a' }, 'empty');
  base.memberIds = ['boss-a', 'head-a', 'head-b', 'staff-1', 'staff-a-stay', 'multi-user'];
  base.customers.push({
    id: 'cust-dept-b',
    code: 'CB-01',
    name: '新部门客户',
    country: 'DE',
    city: 'Berlin',
    industry: '服装',
    owner: ownerId,
    ownerId,
    grade: 'A',
    currency: 'USD',
    terms: 'OA 30',
    incoterm: 'FOB',
    categories: '成衣',
    creditLimit: 50000,
    since: '2026-01-01',
  } as any);
  base.orders.push({
    id: 'ord-dept-b',
    code: 'SO-B-001',
    type: 'garment',
    customerId: 'cust-dept-b',
    customer: '新部门客户',
    season: 'AW26',
    currency: 'USD',
    amount: 12000,
    due: '2026-12-01',
    owner: ownerId,
    ownerId,
    state: '执行中',
    tone: 'neutral',
    governance: { status: 'draft', contract: { kind: 'external' }, rounds: [] },
  } as any);
  base.orderLines.push({
    id: 'line-dept-b',
    orderId: 'ord-dept-b',
    name: '风衣',
    style: 'ST-B1',
    qty: 100,
    price: 120,
    unit: '件',
  } as any);
  base.devs.push({
    id: 'dev-dept-b',
    code: 'DEV-B-001',
    customerId: 'cust-dept-b',
    customer: '新部门客户',
    owner: ownerId,
    ownerId,
    values: { domain: 'garment', name: '新部门开发样' },
    versionIds: [],
    currentVersionId: null,
  } as any);
  base.fulfillment.shippingPlans = [{
    id: 'sp-dept-b',
    code: 'SP-B-001',
    customerId: 'cust-dept-b',
    ownerId,
    ownerName: ownerId,
    state: 'planned',
    lines: [{ orderId: 'ord-dept-b', lineId: 'line-dept-b', quantity: 50 }],
  } as any];
  (base.platform as any).fabricCostSnapshots = [{
    id: 'fcs-dept-b',
    createdById: ownerId,
    createdBy: ownerId,
    title: '新部门面料核价',
  }];
  (base as any).orderCosts = {
    expenses: [{
      id: 'exp-dept-b',
      code: 'EXP-B-001',
      shares: [{ orderId: 'ord-dept-b', amount: 300 }],
    }],
  };
  base.sampleRequests = [{
    id: 'sr-dept-b',
    code: 'SR-B-001',
    customerId: 'cust-dept-b',
    requesterId: ownerId,
    orderId: 'ord-dept-b',
    state: 'sent',
  } as any];
  base.platform.risks.push({
    id: 'risk-dept-b',
    orderId: 'ord-dept-b',
    title: '新部门订单风险',
    level: 'warning',
    basis: '交期紧张',
    owner: ownerId,
    ownerId,
    state: 'Open',
    resolution: '',
    createdAt: NOW,
    source: { kind: 'order', id: 'ord-dept-b', label: 'SO-B-001' },
  });
  return base;
}

describe('Wave 38 Track 1: 组织人事调岗与多部门数据范围隔离 (W38-1.1 ~ W38-1.3)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('W38-1.1: 跨部门调岗后旧 primaryDeptId 残留防护与同步、审批路由与多公司保护', () => {
    it('即使历史数据中残留旧 primaryDeptId=deptA，员工 UserRole 调至 deptB 后，原部门 A 主管对其新部门全量业务 0 读且 0 写', async () => {
      const { prisma, store } = buildStandardOrgFixture();
      const state = buildDeptBState('staff-1');

      // 调岗前：head-a 在 dept-a 管辖 staff-1
      const scopeBefore = await companyDataScope(prisma, { companyId: COMPANY_A, state }, makeActor('head-a'));
      expect(scopeBefore?.userIds).toContain('staff-1');

      // 模拟历史库仅改 UserRole.departmentId = dept-b，但残留 staff-1.primaryDeptId = dept-a
      store.userRoles.find(ur => ur.userId === 'staff-1')!.departmentId = 'dept-b';
      expect(store.users.find(u => u.id === 'staff-1')!.primaryDeptId).toBe('dept-a');

      const scopeHeadA = await companyDataScope(prisma, { companyId: COMPANY_A, state }, makeActor('head-a'));
      const scopeHeadB = await companyDataScope(prisma, { companyId: COMPANY_A, state }, makeActor('head-b'));

      expect(scopeHeadA?.userIds).not.toContain('staff-1');
      expect(scopeHeadA?.userIds).toContain('staff-a-stay');
      expect(scopeHeadB?.userIds).toContain('staff-1');

      // 读视图：head-a 0 可见（订单、开发、出运计划、面料核价快照、订单费用、索样申请、风险全清零）
      const viewHeadA = applyDataScope(state, scopeHeadA!, 'head-a');
      expect(viewHeadA.orders.map(o => o.id)).toEqual([]);
      expect(viewHeadA.devs.map(d => d.id)).toEqual([]);
      expect(viewHeadA.fulfillment.shippingPlans?.map((p: any) => p.id) ?? []).toEqual([]);
      expect((viewHeadA.platform as any).fabricCostSnapshots ?? []).toEqual([]);
      expect((viewHeadA as any).orderCosts?.expenses ?? []).toEqual([]);
      expect(viewHeadA.sampleRequests ?? []).toEqual([]);
      expect(viewHeadA.platform.risks).toEqual([]);

      // 写边界：head-a 企图修改 staff-1 的订单必须触发 scopedWriteViolation
      const mutated = structuredClone(state);
      mutated.orders[0].season = 'SS27-TAMPERED';
      expect(scopedWriteViolation(state, mutated, scopeHeadA!)).toEqual({ path: 'orders', id: 'ord-dept-b' });

      // 新部门主管 head-b 正常具备读 + 写权限
      const viewHeadB = applyDataScope(state, scopeHeadB!, 'head-b');
      expect(viewHeadB.orders.map(o => o.id)).toEqual(['ord-dept-b']);
      expect(scopedWriteViolation(state, mutated, scopeHeadB!)).toBeNull();
    });

    it('员工调至公司顶层（UserRole.departmentId=null）但残留旧 primaryDeptId 时，原部门主管无权查看且审批路由正确置 dept=null（不回退旧部门）', async () => {
      const { prisma, store } = buildStandardOrgFixture();
      // staff-1 已改任公司顶层岗位（departmentId=null），但故意残留 primaryDeptId=dept-a
      store.userRoles.find(ur => ur.userId === 'staff-1')!.roleId = `role-finance@${COMPANY_A}`;
      store.userRoles.find(ur => ur.userId === 'staff-1')!.departmentId = null;
      expect(store.users.find(u => u.id === 'staff-1')!.primaryDeptId).toBe('dept-a');

      const state = buildDeptBState('staff-1');
      const scopeHeadA = await companyDataScope(prisma, { companyId: COMPANY_A, state }, makeActor('head-a'));
      expect(scopeHeadA?.userIds).not.toContain('staff-1');

      // 审批路由必须解析为 DEPT_NONE + FALLBACK_ADMIN，而非旧 dept-a 主管 head-a
      const routing = createApprovalRoutingService({ prisma, companyId: COMPANY_A });
      const res = await routing.resolveReviewerByDepartment('staff-1');
      expect(res.departmentSnapshotId).toBe('DEPT_NONE');
      expect(res.route).toBe('FALLBACK_ADMIN');
      expect(res.reviewerId).not.toBe('head-a');
      expect(await routing.resolveRequesterDepartmentSnapshot('staff-1')).toEqual({ departmentSnapshotId: 'DEPT_NONE' });
    });

    it('仅当用户在本公司没有任何 UserRole 记录时才保守回退 primaryDeptId，且严限该部门归属本公司', async () => {
      const { prisma, store } = buildStandardOrgFixture();
      store.users.push(
        { id: 'legacy-local', displayName: '无岗位本地员', email: 'll@a.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: 'dept-a', metadata: {} },
        { id: 'legacy-foreign', displayName: '无岗位他司主部门', email: 'lf@a.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: 'dept-b-foreign', metadata: {} },
      );
      const state = buildDeptBState('staff-1');
      state.memberIds = [...state.memberIds, 'legacy-local', 'legacy-foreign'];

      const scopeHeadA = await companyDataScope(prisma, { companyId: COMPANY_A, state }, makeActor('head-a'));
      expect(scopeHeadA?.userIds).toContain('legacy-local');
      expect(scopeHeadA?.userIds).not.toContain('legacy-foreign');
    });

    it('resolveClaimLeader 在公司租户下按本公司 UserRole.departmentId 核验而非旧 primaryDeptId', async () => {
      const { prisma, store } = buildStandardOrgFixture();
      // 将 dept-a 负责人设为 admin-a，但把 admin-a 的 primaryDeptId 设为他司部门（模拟多公司账号）
      store.departments.find(d => d.id === 'dept-a')!.headId = 'admin-a';
      store.users.find(u => u.id === 'admin-a')!.primaryDeptId = 'dept-b-foreign';
      // 存在 admin-a 与 admin-b 两位 ADMIN，仅因 admin-a 在本公司 UserRole.departmentId === 'dept-a' 而命中
      const routing = createApprovalRoutingService({ prisma, companyId: COMPANY_A });
      const hit = await routing.resolveClaimLeader('staff-1');
      expect(hit).toEqual({ reviewerId: 'admin-a', route: 'CLAIM_GENERAL_LEADER', departmentSnapshotId: 'dept-a' });

      // 若 admin-a 已调至 dept-b（UserRole.departmentId='dept-b'），即使残留 primaryDeptId='dept-a' 也不得误判为 dept-a 总领导
      store.users.find(u => u.id === 'admin-a')!.primaryDeptId = 'dept-a';
      store.userRoles.find(ur => ur.userId === 'admin-a')!.departmentId = 'dept-b';
      await expect(routing.resolveClaimLeader('staff-1')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
    });

    it('人事调岗（companyEmploymentService）同步单公司账号 primaryDeptId，且严守多公司账号他司 primaryDeptId 不被覆盖', async () => {
      const { prisma, store } = buildStandardOrgFixture();
      const service = createCompanyEmploymentService(prisma, COMPANY_A, 'boss-a', { canAssignJobs: true });

      // 1) 单公司员工从 dept-a 调至 dept-b：UserRole 与 primaryDeptId 原子同步为 dept-b
      await service.recordEmploymentEvent('boss-a', {
        userId: 'staff-1',
        type: 'Transfer',
        effectiveDate: '2026-10-15',
        fromDeptId: 'dept-a',
        toDeptId: 'dept-b',
      });
      expect(store.userRoles.find(ur => ur.userId === 'staff-1')?.departmentId).toBe('dept-b');
      expect(store.users.find(u => u.id === 'staff-1')?.primaryDeptId).toBe('dept-b');

      // 2) 多公司账号在公司 A 调岗（其 primaryDeptId 属于公司 B 的 dept-b-foreign）：不得覆盖他司 primaryDeptId
      await service.recordEmploymentEvent('boss-a', {
        userId: 'multi-user',
        type: 'Transfer',
        effectiveDate: '2026-10-15',
        fromDeptId: 'dept-a',
        toDeptId: 'dept-b',
      });
      expect(store.userRoles.find(ur => ur.userId === 'multi-user' && ur.roleId.endsWith(COMPANY_A))?.departmentId).toBe('dept-b');
      expect(store.userRoles.find(ur => ur.userId === 'multi-user' && ur.roleId.endsWith(COMPANY_B))?.departmentId).toBe('dept-b-foreign');
      expect(store.users.find(u => u.id === 'multi-user')?.primaryDeptId).toBe('dept-b-foreign');
    });

    it('后台改部门（saveCompanyAccountAssignment）同步单公司账号 primaryDeptId（含调至顶层 null）并保护多公司他司 primaryDeptId', async () => {
      const { prisma, store } = buildStandardOrgFixture();
      // 移除档案以便经后台直接改部门
      store.employeeProfiles = [];

      // 1) 单公司账号改部门 dept-a → dept-b
      await saveCompanyAccountAssignment(prisma, {
        companyId: COMPANY_A,
        userId: 'staff-1',
        actorId: 'boss-a',
        actorIsOwner: true,
        roles: [`role-sales@${COMPANY_A}`],
        departmentId: 'dept-b',
      });
      expect(store.users.find(u => u.id === 'staff-1')?.primaryDeptId).toBe('dept-b');

      // 2) 单公司账号切顶层岗位 + 调至公司顶层 null → primaryDeptId 原子置 null
      await saveCompanyAccountAssignment(prisma, {
        companyId: COMPANY_A,
        userId: 'staff-1',
        actorId: 'boss-a',
        actorIsOwner: true,
        roles: [`role-finance@${COMPANY_A}`],
        departmentId: null,
      });
      expect(store.users.find(u => u.id === 'staff-1')?.primaryDeptId).toBeNull();

      // 3) 多公司账号在公司 A 改部门 → 归属公司 B 的 primaryDeptId 保持不变
      await saveCompanyAccountAssignment(prisma, {
        companyId: COMPANY_A,
        userId: 'multi-user',
        actorId: 'boss-a',
        actorIsOwner: true,
        roles: [`role-sales@${COMPANY_A}`],
        departmentId: 'dept-b',
      });
      expect(store.users.find(u => u.id === 'multi-user')?.primaryDeptId).toBe('dept-b-foreign');
    });

    it.each(['raw', 'companyHrClient'] as const)(
      '部门撤并（retireOrganizationDepartment，%s）同步本公司单公司账号 primaryDeptId，且保护多公司他司 primaryDeptId 与已调离员工',
      async mode => {
        const { prisma, store } = buildStandardOrgFixture();
        // 增加一个 primaryDeptId 为 null 但在 dept-a 的用户，以及一个已调至 dept-c 但残留旧 primaryDeptId=dept-a 的用户
        store.users.push(
          { id: 'null-primary', displayName: '空主部门员', email: 'np@a.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: null, metadata: {} },
          { id: 'already-moved', displayName: '已调离员', email: 'am@a.test', status: 'active', deletedAt: null, platformRole: null, primaryDeptId: 'dept-a', metadata: {} },
        );
        const ts = new Date('2026-01-01T00:00:00.000Z');
        store.companyMembers.push(
          { id: 'cm-np', companyId: COMPANY_A, userId: 'null-primary', status: 'active', joinedAt: ts, createdAt: ts },
          { id: 'cm-am', companyId: COMPANY_A, userId: 'already-moved', status: 'active', joinedAt: ts, createdAt: ts },
        );
        store.userRoles.push(
          { id: 'ur-np', userId: 'null-primary', roleId: `role-sales@${COMPANY_A}`, departmentId: 'dept-a', createdAt: ts },
          { id: 'ur-am', userId: 'already-moved', roleId: `role-sales@${COMPANY_A}`, departmentId: 'dept-c', createdAt: ts },
        );

        const client = mode === 'companyHrClient' ? companyHrClient(prisma) : prisma;
        const result = await runWithCompanyContext(COMPANY_A, () =>
          retireOrganizationDepartment(client, 'dept-a', { targetDepartmentId: 'dept-b' }),
        );
        expect(result.retired).toBe(true);
        expect(store.departments.find(d => d.id === 'dept-a')?.status).toBe('inactive');

        // 单公司成员（原 primaryDeptId=dept-a 或 null）同步迁至 dept-b
        expect(store.userRoles.find(ur => ur.userId === 'staff-1')?.departmentId).toBe('dept-b');
        expect(store.users.find(u => u.id === 'staff-1')?.primaryDeptId).toBe('dept-b');
        expect(store.users.find(u => u.id === 'null-primary')?.primaryDeptId).toBe('dept-b');

        // 多公司成员在公司 A 的 UserRole 迁至 dept-b，但归属公司 B 的 primaryDeptId 严密保护
        expect(store.userRoles.find(ur => ur.userId === 'multi-user' && ur.roleId.endsWith(COMPANY_A))?.departmentId).toBe('dept-b');
        expect(store.users.find(u => u.id === 'multi-user')?.primaryDeptId).toBe('dept-b-foreign');

      // 已调至 dept-c 的员工不被误改到 dept-b
      expect(store.userRoles.find(ur => ur.userId === 'already-moved')?.departmentId).toBe('dept-c');
      expect(store.users.find(u => u.id === 'already-moved')?.primaryDeptId).toBe('dept-a');
    },
    );

    it('端到端 MistRepository：员工从部门 A 调至部门 B 后，原主管 repo.get 0 条记录且 repo.execute 返回 404，新主管立即获得读写权限', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'w38-transfer-repo-'));
      try {
        const { prisma, store } = buildStandardOrgFixture();
        const mem = new MemoryMistDatabase();
        const auth = testAuthority();
        const managerPerms = getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES_MANAGER);
        const salesPerms = getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES);
        auth.users.set('head-a', { active: true, permissions: managerPerms });
        auth.users.set('head-b', { active: true, permissions: managerPerms });
        auth.users.set('staff-1', { active: true, permissions: salesPerms });
        const wid = randomUUID();
        const state = buildDeptBState('staff-1');
        mem.workspaces.set(wid, {
          id: wid,
          ownerId: 'boss-a',
          companyId: COMPANY_A,
          slug: `company@${COMPANY_A}`,
          name: '公司A',
          revision: 0,
          state,
          createdAt: new Date(NOW),
          updatedAt: new Date(NOW),
        });
        const mergedDb = {
          get mistCommandReceipt() { return mem.mistCommandReceipt; },
          $transaction: <T>(run: (tx: any) => Promise<T>) =>
            mem.$transaction(mtx =>
              run({
                ...mtx,
                company: prisma.company,
                companyMember: prisma.companyMember,
                department: prisma.department,
                userAccount: prisma.userAccount,
                userRole: prisma.userRole,
                team: prisma.team,
                teamMember: prisma.teamMember,
              }),
            ),
        };
        const repo = new MistRepository(
          mergedDb,
          { createMistState, applyMistCommand, mistCommandPermission },
          new MistPrivateFiles(dir),
          auth.authorize,
          () => new Date(NOW),
        );

        // 调岗前：head-a 可读可写 staff-1 的订单，head-b 不可读不可写（404）
        expect((await repo.get(makeActor('head-a'), wid)).state.orders.map(o => o.id)).toEqual(['ord-dept-b']);
        expect((await repo.get(makeActor('head-b'), wid)).state.orders).toEqual([]);
        await expect(
          repo.execute(makeActor('head-b'), wid, {
            requestId: randomUUID(),
            expectedRevision: 0,
            command: { type: 'order.update', payload: { orderId: 'ord-dept-b', season: 'SS27' } },
          }),
        ).rejects.toMatchObject({ status: 404 });

        // 通过真实人事服务将 staff-1 从 dept-a 调至 dept-b
        const hr = createCompanyEmploymentService(prisma, COMPANY_A, 'boss-a', { canAssignJobs: true });
        await hr.recordEmploymentEvent('boss-a', {
          userId: 'staff-1',
          type: 'Transfer',
          effectiveDate: '2026-10-15',
          fromDeptId: 'dept-a',
          toDeptId: 'dept-b',
        });
        expect(store.users.find(u => u.id === 'staff-1')?.primaryDeptId).toBe('dept-b');

        // 调岗后：head-a 0 读且 repo.execute 404，head-b 正常读写
        expect((await repo.get(makeActor('head-a'), wid)).state.orders).toEqual([]);
        await expect(
          repo.execute(makeActor('head-a'), wid, {
            requestId: randomUUID(),
            expectedRevision: mem.workspaces.get(wid)!.revision,
            command: { type: 'order.update', payload: { orderId: 'ord-dept-b', season: 'TAMPER' } },
          }),
        ).rejects.toMatchObject({ status: 404 });

        expect((await repo.get(makeActor('head-b'), wid)).state.orders.map(o => o.id)).toEqual(['ord-dept-b']);
        const updated = await repo.execute(makeActor('head-b'), wid, {
          requestId: randomUUID(),
          expectedRevision: mem.workspaces.get(wid)!.revision,
          command: { type: 'order.update', payload: { orderId: 'ord-dept-b', season: 'SS27' } },
        });
        expect(updated.workspace.state.orders.find(o => o.id === 'ord-dept-b')?.season).toBe('SS27');

        // 纵深防御：即使人为把 primaryDeptId 篡改回 dept-a，head-a 仍 0 读且 404
        store.users.find(u => u.id === 'staff-1')!.primaryDeptId = 'dept-a';
        expect((await repo.get(makeActor('head-a'), wid)).state.orders).toEqual([]);
        await expect(
          repo.execute(makeActor('head-a'), wid, {
            requestId: randomUUID(),
            expectedRevision: mem.workspaces.get(wid)!.revision,
            command: { type: 'order.update', payload: { orderId: 'ord-dept-b', season: 'TAMPER-2' } },
          }),
        ).rejects.toMatchObject({ status: 404 });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('W38-1.2: 主管调岗 / 停职 / 离职 / 辞退 / 后台停用原子卸任 Department.headId 与 Team.leaderId', () => {
    it('部门主管经人事跨部调岗后，原子卸任原部门 headId 与原部门小组 leaderId（保留目标部门与他司任职），且立即丧失原部门读写视野与审批权', async () => {
      const { prisma, store } = buildStandardOrgFixture();
      // 让 head-a 同时是目标部门 dept-b 的跨部负责人（验证调入 dept-b 时保留 dept-b.headId，仅清空非目标部门 dept-a）
      store.departments.find(d => d.id === 'dept-b')!.headId = 'head-a';
      const invalidateTeams = vi.spyOn(teamShareService, 'invalidateTeamMembershipCache');
      const service = createCompanyEmploymentService(prisma, COMPANY_A, 'boss-a', { canAssignJobs: true });

      await service.recordEmploymentEvent('boss-a', {
        userId: 'head-a',
        type: 'Transfer',
        effectiveDate: '2026-10-15',
        fromDeptId: 'dept-a',
        toDeptId: 'dept-b',
      });

      expect(store.departments.find(d => d.id === 'dept-a')?.headId).toBeNull();
      expect(store.departments.find(d => d.id === 'dept-b')?.headId).toBe('head-a');
      expect(store.departments.find(d => d.id === 'dept-b-foreign')?.headId).toBe('head-a');
      expect(store.teams.find(t => t.id === 'team-a')?.leaderId).toBeNull();
      expect(store.teams.find(t => t.id === 'team-foreign')?.leaderId).toBe('head-a');
      expect(store.teamMembers.find(tm => tm.id === 'tm-heada')?.leftAt).toBeInstanceOf(Date);
      expect(store.teamMembers.find(tm => tm.id === 'tm-heada-b')?.leftAt).toBeNull();
      expect(store.users.find(u => u.id === 'head-a')?.primaryDeptId).toBe('dept-b');
      expect(invalidateTeams).toHaveBeenCalled();

      // 视野核验：head-a 不再看见 dept-a 留部员工 staff-a-stay 的业务
      const deptAState = buildDeptBState('staff-a-stay');
      const scopeHeadA = await companyDataScope(prisma, { companyId: COMPANY_A, state: deptAState }, makeActor('head-a'));
      expect(scopeHeadA?.userIds).not.toContain('staff-a-stay');
      expect(applyDataScope(deptAState, scopeHeadA!, 'head-a').orders).toEqual([]);

      // 审批核验：dept-a 员工提交审批不再派给已调走的 head-a
      const routing = createApprovalRoutingService({ prisma, companyId: COMPANY_A });
      const res = await routing.resolveReviewerByDepartment('staff-a-stay');
      expect(res.reviewerId).not.toBe('head-a');
      expect(res.route).toBe('FALLBACK_DEPT_HEAD_VACANT');
    });

    it.each(['Suspend', 'Resign', 'Terminate'] as const)(
      '部门主管经人事办理 %s 后，同事务原子清空本公司全部 Department.headId 与 Team.leaderId，失效缓存，且不影响他司',
      async eventType => {
        const { prisma, store } = buildStandardOrgFixture();
        // 让 head-a 在本公司兼管两个部门和两个小组
        store.departments.find(d => d.id === 'dept-c')!.headId = 'head-a';
        store.teams.find(t => t.id === 'team-b')!.leaderId = 'head-a';
        const invalidateTeams = vi.spyOn(teamShareService, 'invalidateTeamMembershipCache');
        const invalidateStatus = vi.spyOn(accountStatusGuard, 'invalidateAccountStatusCache');
        const service = createCompanyEmploymentService(prisma, COMPANY_A, 'boss-a', { canAssignJobs: true });

        await service.recordEmploymentEvent('boss-a', {
          userId: 'head-a',
          type: eventType,
          effectiveDate: '2026-10-16',
        });

        // 本公司全部部门 headId 与小组 leaderId 均清零
        expect(store.departments.filter(d => d.companyId === COMPANY_A && d.headId === 'head-a')).toEqual([]);
        expect(store.teams.filter(t => ['team-a', 'team-b'].includes(t.id) && t.leaderId === 'head-a')).toEqual([]);
        // 他司部门 headId 与小组 leaderId 100% 保留
        expect(store.departments.find(d => d.id === 'dept-b-foreign')?.headId).toBe('head-a');
        expect(store.teams.find(t => t.id === 'team-foreign')?.leaderId).toBe('head-a');
        // Suspend 保留小组历史成员记录，Resign/Terminate 退出小组
        if (eventType === 'Suspend') {
          expect(store.teamMembers.find(tm => tm.id === 'tm-heada')?.leftAt).toBeNull();
        } else {
          expect(store.teamMembers.find(tm => tm.id === 'tm-heada')?.leftAt).toBeInstanceOf(Date);
        }
        expect(store.companyMembers.find(m => m.companyId === COMPANY_A && m.userId === 'head-a')?.status).toBe('suspended');
        expect(invalidateStatus).toHaveBeenCalledWith('head-a');
        expect(invalidateTeams).toHaveBeenCalled();

        // dept-a 审批不再路由给 head-a
        const routing = createApprovalRoutingService({ prisma, companyId: COMPANY_A });
        const res = await routing.resolveReviewerByDepartment('staff-a-stay');
        expect(res.reviewerId).not.toBe('head-a');
      },
    );

    it('无档案主管经管理后台（saveCompanyAccountAssignment）换部门或调至公司顶层 null 时，原子卸任原部门 headId 与小组 leaderId', async () => {
      const { prisma, store } = buildStandardOrgFixture();
      store.employeeProfiles = [];

      // 1) 换至 dept-b：清空 dept-a.headId 与 team-a.leaderId，保留他司
      await saveCompanyAccountAssignment(prisma, {
        companyId: COMPANY_A,
        userId: 'head-a',
        actorId: 'boss-a',
        actorIsOwner: true,
        roles: [`role-sales-manager@${COMPANY_A}`],
        departmentId: 'dept-b',
      });
      expect(store.departments.find(d => d.id === 'dept-a')?.headId).toBeNull();
      expect(store.teams.find(t => t.id === 'team-a')?.leaderId).toBeNull();
      expect(store.departments.find(d => d.id === 'dept-b-foreign')?.headId).toBe('head-a');

      // 2) 再将 head-a 设为 dept-b 主管并改任公司顶层（departmentId=null）：清空本公司全部 headId/leaderId 与 primaryDeptId
      store.departments.find(d => d.id === 'dept-b')!.headId = 'head-a';
      store.teams.find(t => t.id === 'team-b')!.leaderId = 'head-a';
      await saveCompanyAccountAssignment(prisma, {
        companyId: COMPANY_A,
        userId: 'head-a',
        actorId: 'boss-a',
        actorIsOwner: true,
        roles: [`role-finance@${COMPANY_A}`],
        departmentId: null,
      });
      expect(store.departments.filter(d => d.companyId === COMPANY_A && d.headId === 'head-a')).toEqual([]);
      expect(store.teams.filter(t => ['team-a', 'team-b'].includes(t.id) && t.leaderId === 'head-a')).toEqual([]);
      expect(store.users.find(u => u.id === 'head-a')?.primaryDeptId).toBeNull();
      expect(store.departments.find(d => d.id === 'dept-b-foreign')?.headId).toBe('head-a');
    });

    it('管理后台停用公司访问（setCompanyAccountAccess(enabled: false)）原子清空本公司全部 headId/leaderId 并失效缓存，恢复访问不复活旧头衔', async () => {
      const { prisma, store } = buildStandardOrgFixture();
      store.employeeProfiles = [];
      store.departments.find(d => d.id === 'dept-c')!.headId = 'head-a';
      const invalidateTeams = vi.spyOn(teamShareService, 'invalidateTeamMembershipCache');
      const invalidateStatus = vi.spyOn(accountStatusGuard, 'invalidateAccountStatusCache');

      await setCompanyAccountAccess(prisma, {
        companyId: COMPANY_A,
        userId: 'head-a',
        actorId: 'boss-a',
        enabled: false,
      });

      expect(store.companyMembers.find(m => m.companyId === COMPANY_A && m.userId === 'head-a')?.status).toBe('suspended');
      expect(store.departments.filter(d => d.companyId === COMPANY_A && d.headId === 'head-a')).toEqual([]);
      expect(store.teams.filter(t => ['team-a', 'team-b'].includes(t.id) && t.leaderId === 'head-a')).toEqual([]);
      expect(store.departments.find(d => d.id === 'dept-b-foreign')?.headId).toBe('head-a');
      expect(store.teams.find(t => t.id === 'team-foreign')?.leaderId).toBe('head-a');
      expect(invalidateStatus).toHaveBeenCalledWith('head-a');
      expect(invalidateTeams).toHaveBeenCalled();

      // 恢复访问后，原卸任的部门主管与小组长不会幽灵复活
      await setCompanyAccountAccess(prisma, {
        companyId: COMPANY_A,
        userId: 'head-a',
        actorId: 'boss-a',
        enabled: true,
      });
      expect(store.departments.find(d => d.id === 'dept-a')?.headId).toBeNull();
      expect(store.teams.find(t => t.id === 'team-a')?.leaderId).toBeNull();
      const deptAState = buildDeptBState('staff-a-stay');
      const scopeHeadA = await companyDataScope(prisma, { companyId: COMPANY_A, state: deptAState }, makeActor('head-a'));
      expect(scopeHeadA?.userIds).not.toContain('staff-a-stay');
    });

    it('事务原子性：审计落库失败时，Department.headId / Team.leaderId / primaryDeptId 全部回滚', async () => {
      const { prisma, store } = buildStandardOrgFixture();
      const failingPrisma = {
        ...prisma,
        $transaction: async (work: any) =>
          prisma.$transaction(async (tx: any) =>
            work({
              ...tx,
              auditLog: {
                create: async () => {
                  throw new Error('audit write failure');
                },
              },
            }),
          ),
      };
      const service = createCompanyEmploymentService(failingPrisma, COMPANY_A, 'boss-a', { canAssignJobs: true });
      await expect(
        service.recordEmploymentEvent('boss-a', {
          userId: 'head-a',
          type: 'Transfer',
          effectiveDate: '2026-10-15',
          fromDeptId: 'dept-a',
          toDeptId: 'dept-b',
        }),
      ).rejects.toThrow('audit write failure');

      expect(store.departments.find(d => d.id === 'dept-a')?.headId).toBe('head-a');
      expect(store.teams.find(t => t.id === 'team-a')?.leaderId).toBe('head-a');
      expect(store.users.find(u => u.id === 'head-a')?.primaryDeptId).toBe('dept-a');
    });
  });

  describe('W38-1.3: 无订单应收发票（开发费 / 独立索样费 / 期初应收）关联风险的读写与交接范围', () => {
    let dir: string;
    let db: MemoryMistDatabase;
    let auth: ReturnType<typeof testAuthority>;
    let repo: MistRepository;
    let wid: string;

    const contract: MistContract = { createMistState, applyMistCommand, mistCommandPermission };
    const salesActor = (userId: string) => ({
      userId,
      displayName: userId,
      roles: [] as any[],
      roleIds: [`${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`],
      departmentIds: [],
      companyId: COMPANY_A,
      authorizationLoaded: true as const,
    });
    const bossActor = () => ({
      userId: 'boss',
      displayName: 'boss',
      roles: ['owner'] as any[],
      roleIds: [`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${COMPANY_A}`],
      departmentIds: [],
      companyId: COMPANY_A,
      authorizationLoaded: true as const,
    });
    const runCmd = (who: any, command: any) =>
      repo.execute(who, wid, {
        requestId: randomUUID(),
        expectedRevision: db.workspaces.get(wid)!.revision,
        command,
      });

    beforeEach(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'w38-invoice-risk-'));
      db = new MemoryMistDatabase();
      auth = testAuthority();
      const salesPerms = getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES);
      const bossPerms = getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN);
      auth.users.set('boss', { active: true, permissions: bossPerms });
      for (const id of ['sales-a', 'sales-b', 'teammate']) {
        auth.users.set(id, { active: true, permissions: salesPerms });
        db.companyMembers.push({ companyId: COMPANY_A, userId: id, status: 'active' });
      }
      db.companyMembers.push({ companyId: COMPANY_A, userId: 'boss', status: 'active' });
      db.teams.push({ id: 'team-shared-order', name: '单笔协作组', companyId: COMPANY_A });
      db.teamMembers.push({ teamId: 'team-shared-order', userId: 'teammate' });

      const state: any = createMistState({ id: () => randomUUID(), now: NOW, actorName: 'boss', actorId: 'boss' }, 'empty');
      state.customers.push(
        { id: 'cust-a', code: 'CA', name: '客户甲', country: 'DE', city: '', industry: '服装', owner: 'sales-a', ownerId: 'sales-a', grade: '', currency: 'USD', terms: 'OA', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2026-01-01' },
        { id: 'cust-b', code: 'CB', name: '客户乙', country: 'FR', city: '', industry: '服装', owner: 'sales-b', ownerId: 'sales-b', grade: '', currency: 'USD', terms: 'OA', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2026-01-01' },
      );
      state.orders.push({
        id: 'ord-shared-a',
        code: 'SO-SHARED-1',
        type: 'garment',
        customerId: 'cust-a',
        customer: '客户甲',
        season: 'AW26',
        currency: 'USD',
        amount: 5000,
        due: '2026-12-01',
        owner: 'sales-a',
        ownerId: 'sales-a',
        state: '执行中',
        tone: 'neutral',
      });
      state.teamScopes = [{
        teamId: 'team-shared-order',
        teamName: '单笔协作组',
        conditions: [],
        picks: [{ kind: 'order', id: 'ord-shared-a' }],
        exclusions: [],
        updatedAt: NOW,
        updatedById: 'boss',
        updatedBy: 'boss',
        history: [],
      }];
      // 1) 开发费发票（无 orderId，挂 sales-a 负责的开发案 dev-a）
      state.devs.push({
        id: 'dev-a',
        code: 'DEV-A-1',
        customerId: 'cust-a',
        customer: '客户甲',
        owner: 'sales-a',
        ownerId: 'sales-a',
        values: { domain: 'garment', name: '收费开发案' },
        versionIds: [],
        currentVersionId: null,
      });
      // 2) 独立收费索样申请（无 orderId，requesterId=sales-a）
      state.sampleRequests = [{
        id: 'sr-standalone',
        code: 'SR-SOLO-1',
        customerId: 'cust-a',
        customer: '客户甲',
        requester: 'sales-a',
        requesterId: 'sales-a',
        state: 'sent',
        fee: { amount: 150, currency: 'USD' },
        shipments: [],
      }];
      // 3) 三张无订单已确认逾期应收发票
      state.invoices.push(
        { id: 'inv-dev', code: 'DI-001', orderId: '', order: '', devId: 'dev-a', customerId: 'cust-a', customer: '客户甲', currency: 'USD', amount: 300, open: 300, due: '2026-10-01', financeStatus: 'confirmed' },
        { id: 'inv-sample', code: 'SF-001', orderId: '', order: '', sampleRequestId: 'sr-standalone', customerId: 'cust-a', customer: '客户甲', currency: 'USD', amount: 150, open: 150, due: '2026-10-01', financeStatus: 'confirmed' },
        { id: 'inv-opening', code: 'OPEN-001', orderId: '', order: '', opening: true, customerId: 'cust-a', customer: '客户甲', currency: 'USD', amount: 800, open: 800, due: '2026-10-01', financeStatus: 'confirmed' },
      );

      wid = randomUUID();
      db.workspaces.set(wid, {
        id: wid,
        ownerId: 'boss',
        companyId: COMPANY_A,
        slug: `company@${COMPANY_A}`,
        name: '公司',
        revision: 0,
        state,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      });
      // 为 MemoryMistDatabase 事务补齐 approvalRoutingService 与交接核验所需的真实角色权限委托
      const activeSalesUsers = new Set(['boss', 'sales-a', 'sales-b', 'teammate']);
      const salesRole = {
        id: `${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`,
        code: SYSTEM_ROLE_IDS.SALES,
        companyId: COMPANY_A,
        name: '业务员',
        isSystem: true,
        permissions: getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES).map(scope => ({ permission: { scope } })),
      };
      const salesDept = {
        id: 'dept-sales',
        companyId: COMPANY_A,
        name: '业务部',
        parentId: 'root-a',
        status: 'active',
        metadata: { businessAttributes: ['garment_business', 'fabric_business'] },
      };
      const buildUser = (id: string) => ({
        id,
        displayName: id,
        status: 'active',
        deletedAt: null,
        platformRole: null,
        metadata: {},
        primaryDeptId: salesDept.id,
        primaryDepartment: salesDept,
        roles: [{ roleId: salesRole.id, departmentId: salesDept.id, department: salesDept, role: salesRole }],
      });
      const repoDb = {
        get mistCommandReceipt() { return db.mistCommandReceipt; },
        $transaction: <T>(run: (tx: any) => Promise<T>) =>
          db.$transaction(tx =>
            run({
              ...tx,
              userAccount: {
                ...tx.userAccount,
                findFirst: async ({ where }: any) =>
                  typeof where?.id === 'string' && activeSalesUsers.has(where.id) ? buildUser(where.id) : null,
                findUnique: async ({ where }: any) =>
                  typeof where?.id === 'string' && activeSalesUsers.has(where.id) ? buildUser(where.id) : null,
              },
              companyMember: {
                ...tx.companyMember,
                findFirst: async ({ where }: any) =>
                  db.companyMembers.find(m => m.companyId === where?.companyId && m.userId === where?.userId && (!where?.status || m.status === where.status))
                    ? { companyId: where.companyId, userId: where.userId, status: 'active', company: { id: where.companyId, status: 'active', name: '公司', slug: 'co', settings: {} } }
                    : null,
              },
              userPermissionOverrides: { findMany: async () => [] },
              department: {
                ...tx.department,
                findUnique: async () => null,
                findFirst: async () => null,
              },
              userRole: {
                findMany: async () => [],
              },
            }),
          ),
      };
      repo = new MistRepository(repoDb, contract, new MistPrivateFiles(dir), auth.authorize, () => new Date(NOW));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it.each([
      ['开发费发票', 'inv-dev'],
      ['独立收费索样发票', 'inv-sample'],
      ['客户期初应收发票', 'inv-opening'],
    ])('受限业务员对名下无订单 %s 登记、读取、接手、制定方案并关闭风险全链路畅通（0 404），无关人员不可见且写被拒', async (label, invoiceId) => {
      const saved = await runCmd(salesActor('sales-a'), {
        type: 'platform.risk.save',
        payload: {
          title: `${label}逾期跟进`,
          level: 'warning',
          type: 'credit',
          basis: '账期已过，需提醒客户付款',
          owner: 'sales-a',
          source: { kind: 'invoice', id: invoiceId },
        },
      });
      const riskId = saved.receipt.result.id as string;
      expect(riskId).toBeTruthy();

      // 读视图：sales-a 可见该风险与事件
      const viewA = (await repo.get(salesActor('sales-a'), wid)).state;
      expect(viewA.platform.risks.find(r => r.id === riskId)).toMatchObject({
        orderId: '',
        source: { kind: 'invoice', id: invoiceId },
      });
      expect(viewA.events.some(e => e.entityType === 'risk' && e.entityId === riskId)).toBe(true);

      // 仅共享单笔订单的 teammate 对客户期初应收 / 独立索样 / 开发费发票风险均不可见
      const viewTeammate = (await repo.get(salesActor('teammate'), wid)).state;
      expect(viewTeammate.platform.risks.some(r => r.id === riskId)).toBe(false);

      // sales-b 对 sales-a 独占的全部三类无订单发票风险均不可见，且越权操作被拦截
      const viewB = (await repo.get(salesActor('sales-b'), wid)).state;
      expect(viewB.platform.risks.some(r => r.id === riskId)).toBe(false);
      await expect(
        runCmd(salesActor('sales-b'), {
          type: 'platform.risk.transition',
          payload: { id: riskId, state: 'Acknowledged', resolution: '越权接手' },
        }),
      ).rejects.toMatchObject({ status: 404 });

      // sales-a 接手 → 制定方案 → 关闭（低风险）全部畅通
      await runCmd(salesActor('sales-a'), {
        type: 'platform.risk.transition',
        payload: { id: riskId, state: 'Acknowledged', resolution: '已联系客户核对水单' },
      });
      await runCmd(salesActor('sales-a'), {
        type: 'platform.risk.plan',
        payload: { id: riskId, plan: '本周内催收确认回款日期', planDue: '2026-10-28' },
      });
      const closed = await runCmd(salesActor('sales-a'), {
        type: 'platform.risk.transition',
        payload: { id: riskId, state: 'Resolved', resolution: '客户已安排电汇' },
      });
      expect(closed.workspace.state.platform.risks.find(r => r.id === riskId)?.state).toBe('Resolved');
    });

    it('全公司角色登记的无订单期初应收风险经客户交接移交受限业务员后，接手人在读视图可见并可正常接手处理（无失联孤儿），交出人立即失权', async () => {
      // 老板登记挂在 cust-a 期初应收上的风险（负责人先记 sales-a）
      const created = await runCmd(bossActor(), {
        type: 'platform.risk.save',
        payload: {
          title: '期初应收逾期提醒',
          level: 'warning',
          type: 'credit',
          basis: 'OPEN-001 逾期未结',
          owner: 'sales-a',
          source: { kind: 'invoice', id: 'inv-opening' },
        },
      });
      const riskId = created.receipt.result.id as string;
      // 手动将 risk.ownerId 设为 sales-a 以模拟已绑定业务员后触发客户交接
      const storedRisk = db.workspaces.get(wid)!.state.platform.risks.find((r: any) => r.id === riskId)!;
      storedRisk.ownerId = 'sales-a';

      // 交接前：sales-a 可见，sales-b 不可见
      expect((await repo.get(salesActor('sales-a'), wid)).state.platform.risks.some(r => r.id === riskId)).toBe(true);
      expect((await repo.get(salesActor('sales-b'), wid)).state.platform.risks.some(r => r.id === riskId)).toBe(false);

      // 老板将客户甲交接给 sales-b
      await runCmd(bossActor(), {
        type: 'handover.customer',
        payload: { customerId: 'cust-a', toUserId: 'sales-b', orderIds: [], opportunityIds: [], reason: '区域调整交接' },
      });

      // 交接后：sales-b 立即可见且可接手/处理，sales-a 彻底失见且无法再操作
      const viewB = (await repo.get(salesActor('sales-b'), wid)).state;
      expect(viewB.platform.risks.some(r => r.id === riskId)).toBe(true);
      expect((await repo.get(salesActor('sales-a'), wid)).state.platform.risks.some(r => r.id === riskId)).toBe(false);

      const acked = await runCmd(salesActor('sales-b'), {
        type: 'platform.risk.transition',
        payload: { id: riskId, state: 'Acknowledged', resolution: '新负责人接手催收' },
      });
      expect(acked.workspace.state.platform.risks.find(r => r.id === riskId)).toMatchObject({
        state: 'Acknowledged',
        ownerId: 'sales-b',
      });
      await expect(
        runCmd(salesActor('sales-a'), {
          type: 'platform.risk.plan',
          payload: { id: riskId, plan: '前负责人尝试越权写入' },
        }),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('scopedVisibility 严格隔离不同开发案的无订单开发费发票风险（即使同客户）', () => {
      const state = db.workspaces.get(wid)!.state as MistState;
      state.platform.risks.push({
        id: 'risk-inv-dev',
        orderId: '',
        title: '开发费逾期',
        level: 'warning',
        basis: 'DI-001 逾期',
        owner: 'sales-a',
        ownerId: 'sales-a',
        state: 'Open',
        resolution: '',
        createdAt: NOW,
        source: { kind: 'invoice', id: 'inv-dev', label: 'DI-001 · 客户乙' },
      });
      // sales-a 负责 dev-a → 可见 risk-inv-dev
      const visA = scopedVisibility(state, { actorId: 'sales-a', userIds: ['sales-a'], teamIds: [] }, false);
      expect(visA.get('invoices')!.has('inv-dev')).toBe(true);
      expect(visA.get('platform.risks')!.has('risk-inv-dev')).toBe(true);

      // 无关第三方（不拥有 dev-a 也不拥有 cust-b）→ 不可见
      const visOther = scopedVisibility(state, { actorId: 'stranger', userIds: ['stranger'], teamIds: [] }, false);
      expect(visOther.get('invoices')!.has('inv-dev')).toBe(false);
      expect(visOther.get('platform.risks')!.has('risk-inv-dev')).toBe(false);
    });
  });
});
