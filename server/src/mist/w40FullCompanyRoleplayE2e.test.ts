/**
 * Wave 40 Track 1 — 全公司 8 岗位空白租户端到端剧本演绎自动化大考（Day-0 到月结全链路）
 *
 * 虚构公司：星河纺服有限公司 / STARLIGHT APPAREL CO., LTD.
 * 虚构客户：Nordic Loom AB（北欧外贸成衣/面料客户）、星纬服饰（上海）有限公司（内销成品面料直采客户）
 * 虚构供应商：青禾织造厂、兰溪印染厂、晨曦制衣厂、明珠拉链辅料厂、蓝海国际货代
 * 8 岗位真实账号矩阵（全部基于真实 MistRepository + MemoryMistDatabase + 真实 RBAC / 组织 / 审批路由 / 凭证内核，0 生产逻辑 mock）：
 *   1. gm（沈星河，总经理 / SUPER_ADMIN）
 *   2. admin（林知微，公司管理员兼样品间主管 / ADMIN + 样品间双权）
 *   3. dept-head-a（周明轩，成衣一部主管 / SALES_MANAGER）
 *   4. dept-head-b（陆清晏，面料二部主管 / SALES_MANAGER）
 *   5. sales-a（陈星语，成衣一部业务员 / SALES，显式无 crm:write、无 sample:room:write）
 *   6. sales-b（许青岚，面料二部业务员 / SALES）
 *   7. finance（苏婉清，财务经理 / FINANCE）
 *   8. qc（顾远山，质检专员 / QC）
 *   9. logistics（韩景行，物流单证专员 / LOGISTICS）
 *  10. gm-successor（程昭明，剧本五接替总经理 / SUPER_ADMIN）
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TokenPayload } from '../auth/service';
import { hasScope } from '../auth/permissionService';
import { buildLoadedAuthTokenPayload, loadUserWithRoles } from '../auth/tokenHelpers';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import {
  DEFAULT_ROLE_PERMISSION_MATRIX,
  PERMISSION_SCOPES,
  SYSTEM_ROLE_IDS,
  type PermissionScope,
  type SystemRoleId,
} from '../_shared/rolePermissionMatrix';
import * as contract from '../shared/mistWorkspace';
import {
  createMistState,
  mistCommandPermission,
  type MistCommand,
  type MistState,
} from '../shared/mistWorkspace';
import {
  agentCommandRisk,
  agentProposalRisk,
  effectiveAgentCommandRisk,
} from '../shared/mistAgentProposals';
import { calculateFabricCost, FabricCostError } from '../shared/mistFabricCosting';
import { fabricStageBalance } from '../shared/mistFabricStage';
import { lineAmountMinor, purchaseLineAmount, purchaseLineAmountMinor } from '../shared/mistWorkspacePure';
import { warehouseIdOfStockPosition } from '../shared/mistClaimInventory';
import { readShippingPlans, shippingPlanLineStats } from '../shared/mistShippingPlan';
import { countPackingPackages } from '../shared/mistPackingBreakdown';
import { prepareGeneratedSnapshot } from '../shared/mistDocumentGeneration';
import {
  netShipmentLineQty,
  readRebate,
  rebatePlan,
  shipmentPhysicalReturnQty,
} from '../shared/mistExportRebate';
import { maxInvoiceMinorForReceipt, toReceiptMinor } from '../shared/mistReconcileMath';
import { platformCreditRemaining } from '../shared/mistPlatform';
import { readSampleRequests } from '../shared/mistSampleRequests';
import { ACCOUNTS, monthlyVouchers } from '../shared/mistVoucherExport';
import { agentQuery } from './agentRead';
import { canMaintainCompany, companyDataScope } from './companyLibrary';
import { MistApiError } from './errors';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase } from './__tests__/support';
import { TEST_SIGNATURE } from './__tests__/signature';

const COMPANY_ID = '40404040-4040-4040-8040-404040404040';
const PERM_CODE_LEAK_RE =
  /\b(?:orders|quotations|procurement|aftersales|risk|vouchers|finance|inventory|production|qc|pricing|settings|relations|crm|suppliers|products|shipments|customs|ai|users|sample|tax|bom|dashboard|cockpit|reports|emails|knowledge|tools):[a-z_:*]+/i;

function makePng(tag: string): Buffer {
  const base = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f0005000201a3b0d1c20000000049454e44ae426082',
    'hex',
  );
  return Buffer.concat([base, Buffer.from(`--${tag}--`)]);
}

function defaultScopesOf(roleId: SystemRoleId): PermissionScope[] {
  if (roleId === SYSTEM_ROLE_IDS.SUPER_ADMIN) {
    return Object.keys(PERMISSION_SCOPES) as PermissionScope[];
  }
  return Object.entries(DEFAULT_ROLE_PERMISSION_MATRIX[roleId])
    .filter(([, allowed]) => allowed === true)
    .map(([scope]) => scope as PermissionScope);
}

function assertNoPermissionCodeLeak(value: unknown) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  expect(serialized).not.toMatch(PERM_CODE_LEAK_RE);
}

function assertEveryRecommendedCommandIsAuthorized(actor: TokenPayload, hint: any) {
  const isReadOnlyAgent = (actor as any).actorKind === 'agent' && (actor as any).agentMode !== 'operate';
  for (const item of hint.missingBaselines ?? []) {
    if (!item.recommendedCommand) continue;
    expect(isReadOnlyAgent).toBe(false);
    if (item.recommendedCommand === 'settings.update') {
      expect(canMaintainCompany(actor)).toBe(true);
    } else {
      const required = mistCommandPermission({ type: item.recommendedCommand, payload: {} } as any);
      expect(required).toBeTruthy();
      expect(hasScope(actor, required as PermissionScope)).toBe(true);
    }
  }
  if ((hint.recommendedPrefixes ?? []).includes('opening.')) {
    expect(isReadOnlyAgent).toBe(false);
    expect(hasScope(actor, 'invoices:write')).toBe(true);
  }
}

/** 严格按 BigInt 整数分核验当月每一张会计凭证借贷 100% 绝对平衡且无缺汇率空白分录。 */
function assertEveryVoucherBalancedBigInt(rows: ReturnType<typeof monthlyVouchers>) {
  expect(rows.length).toBeGreaterThan(0);
  const voucherNos = [...new Set(rows.map(l => l.no))];
  expect(voucherNos.length).toBeGreaterThan(0);
  for (const no of voucherNos) {
    const voucher = rows.filter(l => l.no === no);
    expect(voucher.some(l => l.debit === null && l.credit === null)).toBe(false);
    const debitMinor = voucher.reduce((sum, l) => sum + BigInt(Math.round((l.debit || 0) * 100)), 0n);
    const creditMinor = voucher.reduce((sum, l) => sum + BigInt(Math.round((l.credit || 0) * 100)), 0n);
    expect(debitMinor, `凭证 ${no} 借贷不平`).toBe(creditMinor);
    expect(debitMinor, `凭证 ${no} 借方应为正数`).toBeGreaterThan(0n);
  }
}

type OrgUserRow = {
  id: string;
  displayName: string;
  email: string;
  status: string;
  deletedAt: Date | null;
  platformRole: string | null;
  primaryDeptId: string | null;
  metadata: Record<string, unknown>;
};
type OrgDeptRow = {
  id: string;
  companyId: string;
  name: string;
  parentId: string | null;
  headId: string | null;
  status: string;
  metadata: Record<string, unknown>;
  updatedAt: Date;
};
type OrgRoleRow = {
  id: string;
  companyId: string;
  code: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
};
type OrgUserRoleRow = {
  id: string;
  userId: string;
  roleId: string;
  departmentId: string | null;
  createdAt: Date;
};
type OrgCompanyRow = {
  id: string;
  name: string;
  legalName: string | null;
  englishName: string | null;
  status: string;
  seatLimit: number | null;
  settings: Record<string, unknown>;
};
type OrgCompanyMemberRow = {
  id: string;
  companyId: string;
  userId: string;
  status: string;
  jobTitle?: string | null;
  joinedAt: Date;
  createdAt: Date;
};
type OrgTeamRow = {
  id: string;
  departmentId: string;
  companyId: string;
  name: string;
  leaderId: string | null;
  status: string;
  deletedAt: bigint | null;
};
type OrgTeamMemberRow = {
  id: string;
  teamId: string;
  userId: string;
  leftAt: Date | null;
};
type OrgEmployeeProfileRow = {
  id: string;
  companyId: string;
  userId: string;
  employeeNo: string;
  hireDate: string;
  regularDate: string | null;
  employmentStatus: string;
  deletedAt: bigint | null;
};
type OrgEmploymentEventRow = {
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

/**
 * 基于真实 MemoryMistDatabase 扩展公司组织/RBAC/人事/审批配置表委托，
 * 使 MistRepository、loadUserWithRoles、buildLoadedAuthTokenPayload、companyDataScope、
 * createApprovalRoutingService、createCompanyEmploymentService 全部走真实生产代码路径（0 mock）。
 */
class FullCompanyMistDatabase extends MemoryMistDatabase {
  orgCompanies: OrgCompanyRow[] = [];
  orgUsers: OrgUserRow[] = [];
  orgCompanyMembers: OrgCompanyMemberRow[] = [];
  orgDepartments: OrgDeptRow[] = [];
  orgRoles: OrgRoleRow[] = [];
  orgUserRoles: OrgUserRoleRow[] = [];
  orgTeams: OrgTeamRow[] = [];
  orgTeamMembers: OrgTeamMemberRow[] = [];
  orgSystemConfigs = new Map<string, { id: string; version: number; value: unknown }>();
  orgEmployeeProfiles: OrgEmployeeProfileRow[] = [];
  orgEmploymentEvents: OrgEmploymentEventRow[] = [];
  orgAuditLogs: any[] = [];

  private matchScalar(value: unknown, filter: any): boolean {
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

  private deptById(id: string | null | undefined) {
    return id ? this.orgDepartments.find(d => d.id === id) ?? null : null;
  }

  private roleById(id: string) {
    return this.orgRoles.find(r => r.id === id) ?? null;
  }

  private matchDepartment(d: OrgDeptRow, where: any): boolean {
    if (!where) return true;
    if (where.AND) {
      const list = Array.isArray(where.AND) ? where.AND : [where.AND];
      if (!list.every((sub: any) => this.matchDepartment(d, sub))) return false;
    }
    if (!this.matchScalar(d.id, where.id)) return false;
    if (!this.matchScalar(d.companyId, where.companyId)) return false;
    if (!this.matchScalar(d.status, where.status)) return false;
    if (!this.matchScalar(d.parentId, where.parentId)) return false;
    if (!this.matchScalar(d.headId, where.headId)) return false;
    if (!this.matchScalar(d.name, where.name)) return false;
    return true;
  }

  private matchRole(r: OrgRoleRow, where: any): boolean {
    if (!where) return true;
    if (!this.matchScalar(r.id, where.id)) return false;
    if (!this.matchScalar(r.companyId, where.companyId)) return false;
    if (!this.matchScalar(r.code, where.code)) return false;
    if (!this.matchScalar(r.isSystem, where.isSystem)) return false;
    return true;
  }

  private matchCompanyMember(m: OrgCompanyMemberRow, where: any): boolean {
    if (!where) return true;
    if (!this.matchScalar(m.companyId, where.companyId)) return false;
    if (!this.matchScalar(m.userId, where.userId)) return false;
    if (!this.matchScalar(m.status, where.status)) return false;
    if (where.user) {
      const u = this.orgUsers.find(x => x.id === m.userId);
      if (!u || !this.matchUser(u, where.user)) return false;
    }
    return true;
  }

  private matchUserRole(ur: OrgUserRoleRow, where: any): boolean {
    if (!where) return true;
    if (where.AND) {
      const list = Array.isArray(where.AND) ? where.AND : [where.AND];
      if (!list.every((sub: any) => this.matchUserRole(ur, sub))) return false;
    }
    if (!this.matchScalar(ur.userId, where.userId)) return false;
    if (!this.matchScalar(ur.roleId, where.roleId)) return false;
    if (!this.matchScalar(ur.departmentId, where.departmentId)) return false;
    if (where.role) {
      const r = this.roleById(ur.roleId);
      if (!r || !this.matchRole(r, where.role)) return false;
    }
    if (where.department) {
      const d = this.deptById(ur.departmentId);
      if (!d || !this.matchDepartment(d, where.department)) return false;
    }
    if (where.user) {
      const u = this.orgUsers.find(x => x.id === ur.userId);
      if (!u || !this.matchUser(u, where.user)) return false;
    }
    return true;
  }

  private matchUser(u: OrgUserRow, where: any): boolean {
    if (!where) return true;
    if (where.AND) {
      const list = Array.isArray(where.AND) ? where.AND : [where.AND];
      if (!list.every((sub: any) => this.matchUser(u, sub))) return false;
    }
    if (where.OR) {
      if (!where.OR.some((sub: any) => this.matchUser(u, sub))) return false;
    }
    if (!this.matchScalar(u.id, where.id)) return false;
    if (!this.matchScalar(u.status, where.status)) return false;
    if (!this.matchScalar(u.deletedAt, where.deletedAt)) return false;
    if (!this.matchScalar(u.primaryDeptId, where.primaryDeptId)) return false;
    if (!this.matchScalar(u.email, where.email)) return false;
    if (where.primaryDepartment) {
      const d = this.deptById(u.primaryDeptId);
      if (!d || !this.matchDepartment(d, where.primaryDepartment)) return false;
    }
    if (where.roles) {
      const urs = this.orgUserRoles.filter(ur => ur.userId === u.id);
      if (where.roles.some && !urs.some(ur => this.matchUserRole(ur, where.roles.some))) return false;
      if (where.roles.none && urs.some(ur => this.matchUserRole(ur, where.roles.none))) return false;
    }
    if (where.companyMembers) {
      const cms = this.orgCompanyMembers.filter(m => m.userId === u.id);
      if (where.companyMembers.some && !cms.some(m => this.matchCompanyMember(m, where.companyMembers.some))) return false;
    }
    return true;
  }

  private hydrateUser(u: OrgUserRow, include?: any) {
    const out: any = { ...u };
    if (include?.primaryDepartment) {
      out.primaryDepartment = this.deptById(u.primaryDeptId);
    }
    if (include?.roles) {
      out.roles = this.orgUserRoles
        .filter(ur => ur.userId === u.id)
        .map(ur => {
          const role = this.roleById(ur.roleId);
          return {
            ...ur,
            department: this.deptById(ur.departmentId),
            role: role
              ? {
                  ...role,
                  permissions: role.permissions.map(scope => ({ permission: { scope } })),
                }
              : null,
          };
        });
    }
    return out;
  }

  private orgDelegates() {
    return {
      $queryRaw: async () => [],
      company: {
        findFirst: async ({ where }: any = {}) =>
          this.orgCompanies.find(c => this.matchScalar(c.id, where?.id) && this.matchScalar(c.status, where?.status)) ?? null,
        findUnique: async ({ where }: any = {}) =>
          this.orgCompanies.find(c => c.id === where?.id) ?? null,
        count: async () => this.orgCompanies.length,
      },
      companyMember: {
        findUnique: async ({ where, include }: any = {}) => {
          const hit = where?.companyId_userId
            ? this.orgCompanyMembers.find(m => m.companyId === where.companyId_userId.companyId && m.userId === where.companyId_userId.userId)
            : this.orgCompanyMembers.find(m => m.id === where?.id);
          if (!hit) return null;
          const out: any = { ...hit };
          if (include?.company) out.company = this.orgCompanies.find(c => c.id === hit.companyId) ?? null;
          if (include?.user) {
            const u = this.orgUsers.find(x => x.id === hit.userId);
            out.user = u ? this.hydrateUser(u, include.user.include) : null;
          }
          return out;
        },
        findFirst: async ({ where, include }: any = {}) => {
          const hit = this.orgCompanyMembers.find(m => this.matchCompanyMember(m, where));
          if (!hit) return null;
          const out: any = { ...hit };
          if (include?.company) out.company = this.orgCompanies.find(c => c.id === hit.companyId) ?? null;
          if (include?.user) {
            const u = this.orgUsers.find(x => x.id === hit.userId);
            out.user = u ? this.hydrateUser(u, include.user.include) : null;
          }
          return out;
        },
        findMany: async ({ where }: any = {}) =>
          this.orgCompanyMembers
            .filter(m => this.matchCompanyMember(m, where))
            .map(m => {
              const u = this.orgUsers.find(x => x.id === m.userId);
              return {
                ...m,
                user: u ? { ...u } : { id: m.userId, displayName: m.userId, status: 'active', deletedAt: null },
              };
            }),
        count: async ({ where }: any = {}) =>
          this.orgCompanyMembers.filter(m => this.matchCompanyMember(m, where)).length,
        update: async ({ where, data }: any) => {
          const hit = where?.companyId_userId
            ? this.orgCompanyMembers.find(m => m.companyId === where.companyId_userId.companyId && m.userId === where.companyId_userId.userId)
            : this.orgCompanyMembers.find(m => m.id === where?.id);
          if (!hit) throw new Error('companyMember not found');
          Object.assign(hit, data);
          return { ...hit };
        },
      },
      department: {
        findUnique: async ({ where }: any = {}) => this.orgDepartments.find(d => d.id === where?.id) ?? null,
        findFirst: async ({ where }: any = {}) => this.orgDepartments.find(d => this.matchDepartment(d, where)) ?? null,
        findMany: async ({ where }: any = {}) => this.orgDepartments.filter(d => this.matchDepartment(d, where)),
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          for (const d of this.orgDepartments) {
            if (this.matchDepartment(d, where)) { Object.assign(d, data); count++; }
          }
          return { count };
        },
      },
      team: {
        findMany: async ({ where }: any = {}) =>
          this.orgTeams.filter(
            t =>
              this.matchScalar(t.status, where?.status) &&
              this.matchScalar(t.deletedAt, where?.deletedAt) &&
              (!where?.department?.companyId || t.companyId === where.department.companyId),
          ),
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          for (const t of this.orgTeams) {
            if (this.matchScalar(t.leaderId, where?.leaderId) && this.matchScalar(t.departmentId, where?.departmentId) && (!where?.department?.companyId || t.companyId === where.department.companyId)) {
              Object.assign(t, data); count++;
            }
          }
          return { count };
        },
      },
      teamMember: {
        findMany: async ({ where }: any = {}) =>
          this.orgTeamMembers.filter(m => {
            if (!this.matchScalar(m.userId, where?.userId)) return false;
            if (!this.matchScalar(m.leftAt, where?.leftAt)) return false;
            if (where?.team) {
              const t = this.orgTeams.find(x => x.id === m.teamId);
              if (!t) return false;
              if (!this.matchScalar(t.status, where.team.status)) return false;
              if (!this.matchScalar(t.deletedAt, where.team.deletedAt)) return false;
              if (where.team.department?.companyId && t.companyId !== where.team.department.companyId) return false;
            }
            return true;
          }),
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          for (const m of this.orgTeamMembers) {
            if (this.matchScalar(m.userId, where?.userId) && this.matchScalar(m.leftAt, where?.leftAt)) {
              const t = this.orgTeams.find(x => x.id === m.teamId);
              if (!where?.team || (t && (!where.team.department?.companyId || t.companyId === where.team.department.companyId) && this.matchScalar(t.departmentId, where.team.departmentId))) {
                Object.assign(m, data); count++;
              }
            }
          }
          return { count };
        },
      },
      role: {
        findFirst: async ({ where }: any = {}) => this.orgRoles.find(r => this.matchRole(r, where)) ?? null,
        findMany: async ({ where }: any = {}) => this.orgRoles.filter(r => this.matchRole(r, where)),
      },
      userRole: {
        findFirst: async ({ where }: any = {}) =>
          this.orgUserRoles.find(ur => this.matchUserRole(ur, where)) ?? null,
        findMany: async ({ where, orderBy, take }: any = {}) => {
          const rows = this.orgUserRoles.filter(ur => this.matchUserRole(ur, where));
          if (orderBy?.createdAt === 'asc') rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
          return (take ? rows.slice(0, take) : rows).map(ur => ({
            ...ur,
            role: this.roleById(ur.roleId),
            department: this.deptById(ur.departmentId),
          }));
        },
        deleteMany: async ({ where }: any) => {
          const before = this.orgUserRoles.length;
          this.orgUserRoles = this.orgUserRoles.filter(ur => !this.matchUserRole(ur, where));
          return { count: before - this.orgUserRoles.length };
        },
        create: async ({ data }: any) => {
          const row: OrgUserRoleRow = { createdAt: new Date(), ...data };
          this.orgUserRoles.push(row);
          return row;
        },
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          for (const ur of this.orgUserRoles) {
            if (this.matchUserRole(ur, where)) {
              if ('departmentId' in data) ur.departmentId = data.departmentId;
              if ('roleId' in data) ur.roleId = data.roleId;
              count++;
            }
          }
          return { count };
        },
      },
      userAccount: {
        findUnique: async ({ where, include }: any = {}) => {
          const u = this.orgUsers.find(x => x.id === where?.id);
          return u ? this.hydrateUser(u, include) : null;
        },
        findFirst: async ({ where, include }: any = {}) => {
          const u = this.orgUsers.find(x => this.matchUser(x, where));
          return u ? this.hydrateUser(u, include) : null;
        },
        findMany: async ({ where, include }: any = {}) =>
          this.orgUsers.filter(x => this.matchUser(x, where)).map(u => this.hydrateUser(u, include)),
        update: async ({ where, data }: any) => {
          const u = this.orgUsers.find(x => x.id === where?.id);
          if (!u) throw new Error(`User not found: ${where?.id}`);
          Object.assign(u, data);
          return { ...u };
        },
      },
      userPermissionOverrides: {
        findMany: async () => [],
      },
      systemConfig: {
        findUnique: async ({ where }: any = {}) => this.orgSystemConfigs.get(where?.id) ?? null,
      },
      orderApprovalAuthority: {
        findMany: async () => [],
      },
      employeeProfile: {
        findUnique: async ({ where }: any = {}) =>
          where?.companyId_userId
            ? this.orgEmployeeProfiles.find(
                p => p.companyId === where.companyId_userId.companyId && p.userId === where.companyId_userId.userId,
              ) ?? null
            : this.orgEmployeeProfiles.find(p => p.id === where?.id) ?? null,
        findFirst: async ({ where }: any = {}) =>
          this.orgEmployeeProfiles.find(
            p =>
              this.matchScalar(p.companyId, where?.companyId) &&
              this.matchScalar(p.userId, where?.userId) &&
              this.matchScalar(p.deletedAt, where?.deletedAt),
          ) ?? null,
        update: async ({ where, data }: any) => {
          const p = this.orgEmployeeProfiles.find(x => x.id === where?.id);
          if (!p) throw new Error('Profile not found');
          Object.assign(p, data);
          return { ...p };
        },
      },
      employmentEvent: {
        findFirst: async ({ where }: any = {}) =>
          this.orgEmploymentEvents.find(
            e =>
              this.matchScalar(e.companyId, where?.companyId) &&
              this.matchScalar(e.userId, where?.userId),
          ) ?? null,
        create: async ({ data }: any) => {
          const row: OrgEmploymentEventRow = { id: randomUUID(), createdAt: new Date(), ...data };
          this.orgEmploymentEvents.push(row);
          return row;
        },
      },
      jobPosition: {
        findFirst: async () => null,
      },
      auditLog: {
        create: async ({ data }: any) => {
          this.orgAuditLogs.push(data);
          return data;
        },
      },
    };
  }

  get company() { return this.orgDelegates().company; }
  get companyMember() { return this.orgDelegates().companyMember; }
  get department() { return this.orgDelegates().department; }
  get team() { return this.orgDelegates().team; }
  get teamMember() { return this.orgDelegates().teamMember; }
  get role() { return this.orgDelegates().role; }
  get userRole() { return this.orgDelegates().userRole; }
  get userAccount() { return this.orgDelegates().userAccount; }
  get userPermissionOverrides() { return this.orgDelegates().userPermissionOverrides; }
  get systemConfig() { return this.orgDelegates().systemConfig; }
  get orderApprovalAuthority() { return this.orgDelegates().orderApprovalAuthority; }
  get employeeProfile() { return this.orgDelegates().employeeProfile; }
  get employmentEvent() { return this.orgDelegates().employmentEvent; }
  get jobPosition() { return this.orgDelegates().jobPosition; }
  get auditLog() { return this.orgDelegates().auditLog; }

  override async $transaction<T>(run: (tx: any) => Promise<T>): Promise<T> {
    return super.$transaction(async baseTx => {
      const tx = Object.assign(baseTx, this.orgDelegates());
      return run(tx);
    });
  }
}

describe('Wave 40 Track 1 · 全公司 8 岗位空白租户端到端剧本演绎大考（星河纺服 Starlight Apparel Co.）', () => {
  let tempDir: string;
  let db: FullCompanyMistDatabase;
  let repo: MistRepository;
  let workspaceId: string;
  let simNow = '2026-09-01T02:00:00.000Z';
  let seq = 0;

  const passwords = new Map<string, string>([
    ['gm', 'Starlight-GM-2026!'],
    ['admin', 'Starlight-Admin-2026!'],
    ['dept-head-a', 'Starlight-HeadA-2026!'],
    ['dept-head-b', 'Starlight-HeadB-2026!'],
    ['sales-a', 'Starlight-SalesA-2026!'],
    ['sales-b', 'Starlight-SalesB-2026!'],
    ['finance', 'Starlight-Fin-2026!'],
    ['qc', 'Starlight-QC-2026!'],
    ['logistics', 'Starlight-Log-2026!'],
    ['gm-successor', 'Starlight-GM2-2026!'],
  ]);
  const reauthLog: Array<{ userId: string; ok: boolean }> = [];

  // 跨章节演进的真实业务对象 ID（Day-0 → 月结 → 调岗与接替）
  const shared = {
    sealFileId: '',
    sealId: '',
    usdAccountId: '',
    cnyAccountId: '',
    fabricMaterialId: '',
    fabricStandardId: '',
    customerNordicId: '',
    customerDomesticId: '',
    supWeaverId: '',
    supDyerId: '',
    supGarmentId: '',
    supTrimId: '',
    supForwarderId: '',
    whShId: '',
    whNbId: '',
    garmentDevId: '',
    garmentProductId: '',
    fabricProductId: '',
    exportOrderId: '',
    exportLine1Id: '',
    exportLine2Id: '',
    domesticOrderId: '',
    domesticLineId: '',
    domesticPoId: '',
    garmentCmtPo1Id: '',
    garmentCmtPo2Id: '',
    garmentBranch1Id: '',
    garmentBranch2Id: '',
    stagedFabricOrderId: '',
    stagedFabricLineId: '',
    stagedGreigePoId: '',
    stagedDyeingPoId: '',
    stagedDyeingBranchId: '',
    stagedStockId: '',
    exportShipmentId: '',
    exportCustomsId: '',
    exportVatBillId: '',
    sepDeductionId: '',
    sepSettlementId: '',
    poPdfFileId: '',
    evidenceFileId: '',
  };

  function roleIdFor(code: string) {
    return `${code}@${COMPANY_ID}`;
  }

  function addRole(code: string, name: string, permissions: string[], isSystem = true) {
    db.orgRoles.push({
      id: roleIdFor(code),
      companyId: COMPANY_ID,
      code,
      name,
      isSystem,
      permissions: [...new Set(permissions)],
    });
  }

  function addStaff(opts: {
    id: string;
    displayName: string;
    email: string;
    deptId: string | null;
    roleCode: string;
    teamId?: string;
    active?: boolean;
  }) {
    const active = opts.active ?? true;
    db.orgUsers.push({
      id: opts.id,
      displayName: opts.displayName,
      email: opts.email,
      status: active ? 'active' : 'disabled',
      deletedAt: null,
      platformRole: null,
      primaryDeptId: opts.deptId,
      metadata: {},
    });
    db.orgCompanyMembers.push({
      id: `cm-${opts.id}`,
      companyId: COMPANY_ID,
      userId: opts.id,
      status: active ? 'active' : 'suspended',
      joinedAt: new Date('2026-09-01T00:00:00Z'),
      createdAt: new Date('2026-09-01T00:00:00Z'),
    });
    db.orgUserRoles.push({
      id: `ur-${opts.id}`,
      userId: opts.id,
      roleId: roleIdFor(opts.roleCode),
      departmentId: opts.deptId,
      createdAt: new Date('2026-09-01T00:00:00Z'),
    });
    if (opts.teamId) {
      db.orgTeamMembers.push({
        id: `tm-${opts.id}-${opts.teamId}`,
        teamId: opts.teamId,
        userId: opts.id,
        leftAt: null,
      });
    }
    db.orgEmployeeProfiles.push({
      id: `ep-${opts.id}`,
      companyId: COMPANY_ID,
      userId: opts.id,
      employeeNo: `SL-${opts.id.toUpperCase()}`,
      hireDate: '2026-09-01',
      regularDate: '2026-09-01',
      employmentStatus: active ? 'Regular' : 'Resigned',
      deletedAt: null,
    });
  }

  async function loadActor(
    userId: string,
    extra?: { agentMode?: 'read' | 'operate'; permissionCeiling?: string[] },
  ): Promise<TokenPayload> {
    const user = await loadUserWithRoles(db as any, userId);
    if (!user) throw new Error(`Unknown test user: ${userId}`);
    const payload = await buildLoadedAuthTokenPayload(db as any, user, COMPANY_ID);
    return {
      ...payload,
      ...(extra?.permissionCeiling ? { permissionCeiling: extra.permissionCeiling } : {}),
      ...(extra?.agentMode
        ? { actorKind: 'agent', agentSessionId: `sess-${userId}`, agentMode: extra.agentMode }
        : {}),
    } as TokenPayload;
  }

  function actorRef(
    userId: string,
    extra?: { agentMode?: 'read' | 'operate'; permissionCeiling?: string[] },
  ): TokenPayload {
    const u = db.orgUsers.find(x => x.id === userId);
    return {
      userId,
      displayName: u?.displayName ?? userId,
      companyId: COMPANY_ID,
      roles: [],
      roleIds: [],
      departmentIds: [],
      permissions: [],
      authorizationLoaded: true,
      ...(extra?.permissionCeiling ? { permissionCeiling: extra.permissionCeiling } : {}),
      ...(extra?.agentMode
        ? { actorKind: 'agent', agentSessionId: `sess-${userId}`, agentMode: extra.agentMode }
        : {}),
    } as TokenPayload;
  }

  function liveState(): MistState {
    return db.workspaces.get(workspaceId)!.state;
  }

  function liveRevision(): number {
    return db.workspaces.get(workspaceId)!.revision;
  }

  async function exec(
    userId: string,
    command: MistCommand | { type: string; payload: Record<string, unknown> },
    extra?: {
      reauth?: { password: string };
      signature?: { svg: string };
      agentMode?: 'read' | 'operate';
    },
  ) {
    return repo.execute(
      actorRef(userId, extra?.agentMode ? { agentMode: extra.agentMode } : undefined),
      workspaceId,
      {
        requestId: `w40-${++seq}-${command.type}`,
        expectedRevision: liveRevision(),
        command: command as MistCommand,
        ...(extra?.reauth ? { reauth: extra.reauth } : {}),
        ...(extra?.signature ? { signature: extra.signature } : {}),
      },
    );
  }

  async function uploadFile(userId: string, name: string, body: Buffer | string, mimeType = 'application/pdf') {
    const res = await repo.upload(
      actorRef(userId),
      workspaceId,
      { requestId: `w40-up-${++seq}`, expectedRevision: liveRevision() },
      { bytes: typeof body === 'string' ? Buffer.from(body) : body, name, mimeType },
    );
    return String(res.receipt.result.fileId || res.receipt.result.id);
  }

  async function handoffOrder(userId: string, orderId: string, note: string) {
    const order = liveState().orders.find(o => o.id === orderId)!;
    const requiredLabels = new Set(['拟发范围确认', '收货与贸易条款确认', '收款条件核对']);
    const checklistItems = order.checklist.filter(i => requiredLabels.has(i.label));
    expect(checklistItems).toHaveLength(3);
    for (const item of checklistItems) {
      await exec(userId, { type: 'order.checklist', payload: { orderId, itemId: item.id, done: true } });
    }
    await exec(userId, { type: 'order.handoff', payload: { orderId, note } });
    expect(liveState().orders.find(o => o.id === orderId)!.handoffAt).toBe(simNow);
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'mist-w40-full-company-'));
    db = new FullCompanyMistDatabase();

    // 1. 注册虚构公司「星河纺服有限公司」
    db.orgCompanies.push({
      id: COMPANY_ID,
      name: '星河纺服有限公司',
      legalName: '星河纺服有限公司',
      englishName: 'STARLIGHT APPAREL CO., LTD.',
      status: 'active',
      seatLimit: 50,
      settings: {},
    });

    // 2. 注册 7 个部门与 2 个业务小组（带真实部门业务属性 metadata.businessAttributes）
    const deptNow = new Date('2026-09-01T00:00:00Z');
    db.orgDepartments.push(
      {
        id: 'dept-hq',
        companyId: COMPANY_ID,
        name: '总经办',
        parentId: null,
        headId: 'gm',
        status: 'active',
        metadata: { businessAttributes: ['garment_business', 'fabric_business', 'finance', 'logistics', 'garment_qc', 'fabric_qc'] },
        updatedAt: deptNow,
      },
      {
        id: 'dept-a',
        companyId: COMPANY_ID,
        name: '成衣业务一部',
        parentId: 'dept-hq',
        headId: 'dept-head-a',
        status: 'active',
        metadata: { businessAttributes: ['garment_business', 'fabric_business'] },
        updatedAt: deptNow,
      },
      {
        id: 'dept-b',
        companyId: COMPANY_ID,
        name: '面料业务二部',
        parentId: 'dept-hq',
        headId: 'dept-head-b',
        status: 'active',
        metadata: { businessAttributes: ['fabric_business', 'garment_business'] },
        updatedAt: deptNow,
      },
      {
        id: 'dept-fin',
        companyId: COMPANY_ID,
        name: '财务部',
        parentId: 'dept-hq',
        headId: 'finance',
        status: 'active',
        metadata: { businessAttributes: ['finance'] },
        updatedAt: deptNow,
      },
      {
        id: 'dept-qc',
        companyId: COMPANY_ID,
        name: '品控部',
        parentId: 'dept-hq',
        headId: 'qc',
        status: 'active',
        metadata: { businessAttributes: ['garment_qc', 'fabric_qc'] },
        updatedAt: deptNow,
      },
      {
        id: 'dept-log',
        companyId: COMPANY_ID,
        name: '物流单证部',
        parentId: 'dept-hq',
        headId: 'logistics',
        status: 'active',
        metadata: { businessAttributes: ['logistics'] },
        updatedAt: deptNow,
      },
      {
        id: 'dept-admin',
        companyId: COMPANY_ID,
        name: '行政与样品间',
        parentId: 'dept-hq',
        headId: 'admin',
        status: 'active',
        metadata: { businessAttributes: ['garment_business', 'fabric_business'] },
        updatedAt: deptNow,
      },
    );

    db.orgTeams.push(
      { id: 'team-a1', departmentId: 'dept-a', companyId: COMPANY_ID, name: '成衣一部北欧组', leaderId: 'dept-head-a', status: 'active', deletedAt: null },
      { id: 'team-b1', departmentId: 'dept-b', companyId: COMPANY_ID, name: '面料二部华东组', leaderId: 'dept-head-b', status: 'active', deletedAt: null },
    );

    // 3. 注册系统内置角色（云端常规业务员 role-sales-cloud 显式无 crm:write、无 sample:room:write）
    addRole(SYSTEM_ROLE_IDS.SUPER_ADMIN, '总经理', defaultScopesOf(SYSTEM_ROLE_IDS.SUPER_ADMIN));
    addRole(SYSTEM_ROLE_IDS.ADMIN, '行政管理员', defaultScopesOf(SYSTEM_ROLE_IDS.ADMIN));
    addRole(SYSTEM_ROLE_IDS.SALES_MANAGER, '部门主管', defaultScopesOf(SYSTEM_ROLE_IDS.SALES_MANAGER));
    addRole(SYSTEM_ROLE_IDS.SALES, '业务员', defaultScopesOf(SYSTEM_ROLE_IDS.SALES));
    addRole(
      'role-sales-cloud',
      '常规业务员（无CRM写/无样品间写）',
      defaultScopesOf(SYSTEM_ROLE_IDS.SALES).filter(s => s !== 'crm:write' && s !== 'sample:room:write'),
      false,
    );
    addRole(SYSTEM_ROLE_IDS.FINANCE, '财务', defaultScopesOf(SYSTEM_ROLE_IDS.FINANCE));
    addRole(SYSTEM_ROLE_IDS.QC, '质检专员', defaultScopesOf(SYSTEM_ROLE_IDS.QC));
    addRole(SYSTEM_ROLE_IDS.LOGISTICS, '物流单证专员', defaultScopesOf(SYSTEM_ROLE_IDS.LOGISTICS));

    // 4. 注册 8 岗位真实人员（均用纯虚构姓名与邮箱）
    addStaff({ id: 'gm', displayName: '沈星河', email: 'gm@starlight-apparel.test', deptId: 'dept-hq', roleCode: SYSTEM_ROLE_IDS.SUPER_ADMIN });
    addStaff({ id: 'admin', displayName: '林知微', email: 'admin@starlight-apparel.test', deptId: 'dept-admin', roleCode: SYSTEM_ROLE_IDS.ADMIN });
    addStaff({ id: 'dept-head-a', displayName: '周明轩', email: 'heada@starlight-apparel.test', deptId: 'dept-a', roleCode: SYSTEM_ROLE_IDS.SALES_MANAGER, teamId: 'team-a1' });
    addStaff({ id: 'dept-head-b', displayName: '陆清晏', email: 'headb@starlight-apparel.test', deptId: 'dept-b', roleCode: SYSTEM_ROLE_IDS.SALES_MANAGER, teamId: 'team-b1' });
    addStaff({ id: 'sales-a', displayName: '陈星语', email: 'salesa@starlight-apparel.test', deptId: 'dept-a', roleCode: 'role-sales-cloud', teamId: 'team-a1' });
    addStaff({ id: 'sales-b', displayName: '许青岚', email: 'salesb@starlight-apparel.test', deptId: 'dept-b', roleCode: SYSTEM_ROLE_IDS.SALES, teamId: 'team-b1' });
    addStaff({ id: 'finance', displayName: '苏婉清', email: 'fin@starlight-apparel.test', deptId: 'dept-fin', roleCode: SYSTEM_ROLE_IDS.FINANCE });
    addStaff({ id: 'qc', displayName: '顾远山', email: 'qc@starlight-apparel.test', deptId: 'dept-qc', roleCode: SYSTEM_ROLE_IDS.QC });
    addStaff({ id: 'logistics', displayName: '韩景行', email: 'log@starlight-apparel.test', deptId: 'dept-log', roleCode: SYSTEM_ROLE_IDS.LOGISTICS });

    // 5. 空白新租户初始化（seed = 'empty'）
    const emptyState = createMistState(
      { id: randomUUID, now: simNow, actorId: 'gm', actorName: '沈星河' },
      'empty',
    );
    workspaceId = randomUUID();
    db.workspaces.set(workspaceId, {
      id: workspaceId,
      ownerId: 'gm',
      companyId: COMPANY_ID,
      slug: `company@${COMPANY_ID}`,
      name: '星河纺服有限公司',
      revision: 0,
      state: emptyState,
      createdAt: new Date(simNow),
      updatedAt: new Date(simNow),
    });

    // 6. 构建真实 MistRepository（每次请求从 DB 实时重载账号、角色、部门业务属性、公司成员与密码复验）
    repo = new MistRepository(
      db as any,
      contract,
      new MistPrivateFiles(tempDir),
      async (tx: any, prior: TokenPayload, permission?: string | null) => {
        const user = await loadUserWithRoles(tx, prior?.userId);
        if (!user || user.status !== 'active' || user.deletedAt) {
          throw new MistApiError('ACCOUNT_DISABLED', '当前账号已停用或离职', 401);
        }
        let fresh: TokenPayload;
        try {
          fresh = await buildLoadedAuthTokenPayload(tx, user, prior.companyId ?? null);
        } catch {
          throw new MistApiError('ACCOUNT_DISABLED', '当前账号已不再属于本公司', 401);
        }
        const effective: TokenPayload = {
          ...fresh,
          ...(prior.permissionCeiling ? { permissionCeiling: prior.permissionCeiling } : {}),
          ...((prior as any).actorKind
            ? {
                actorKind: (prior as any).actorKind,
                agentSessionId: (prior as any).agentSessionId,
                agentMode: (prior as any).agentMode,
              }
            : {}),
        };
        if (permission && !hasScope(effective, permission as PermissionScope)) {
          throw new MistApiError('FORBIDDEN', '当前账号缺少执行该操作的业务权限', 403);
        }
        return effective;
      },
      () => new Date(simNow),
      undefined,
      undefined,
      async (_tx, userId, password) => {
        const ok = passwords.get(userId) === password;
        reauthLog.push({ userId, ok });
        return ok;
      },
    );
  });

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  // =========================================================================
  // 剧本一 · Day-0 空白新租户冷启动与高风险基线保护
  // =========================================================================
  it('剧本一 · Day-0 空白新租户冷启动与高风险基线保护', async () => {
    simNow = '2026-09-01T02:00:00.000Z';
    const emptySnapshot = liveState();

    // 1. 空白租户下多角色调用 agentQuery 核验 coldStartHint
    const gmActor = await loadActor('gm');
    const adminActor = await loadActor('admin');
    const salesActor = await loadActor('sales-a');
    const qcActor = await loadActor('qc');
    const financeActor = await loadActor('finance');
    const logisticsActor = await loadActor('logistics');

    // 1a. 总经理（全权限公司管理员）获完整建档建议（含 settings.update + 客商/产品/银行账户/期初）
    const gmHint = (agentQuery(emptySnapshot, gmActor, {}) as any).coldStartHint;
    expect(gmHint).toBeDefined();
    expect(gmHint.emptyWorkspace).toBe(true);
    expect(gmHint.missingBaselines.find((b: any) => b.key === 'company_settings')?.recommendedCommand).toBe('settings.update');
    expect(gmHint.recommendedPrefixes).toEqual(['settings.', 'market.', 'finance.', 'opening.']);
    assertNoPermissionCodeLeak(gmHint);
    assertEveryRecommendedCommandIsAuthorized(gmActor, gmHint);

    // 1b. 行政管理员（ADMIN_BASE：有 users:write，客商/产品/财务仅只读）获 settings.update，不推荐无写权的业务命令
    const adminHint = (agentQuery(emptySnapshot, adminActor, {}) as any).coldStartHint;
    expect(adminHint.emptyWorkspace).toBe(true);
    expect(adminHint.missingBaselines.find((b: any) => b.key === 'company_settings')?.recommendedCommand).toBe('settings.update');
    expect(adminHint.recommendedPrefixes).toEqual(['settings.']);
    assertNoPermissionCodeLeak(adminHint);
    assertEveryRecommendedCommandIsAuthorized(adminActor, adminHint);

    // 1c. 业务员（无 users:write / 无财务写权）：绝不推荐 settings.update / finance. / opening.
    const salesHint = (agentQuery(emptySnapshot, salesActor, {}) as any).coldStartHint;
    expect(salesHint.emptyWorkspace).toBe(true);
    expect(salesHint.missingBaselines.find((b: any) => b.key === 'company_settings')?.recommendedCommand).toBeUndefined();
    expect(JSON.stringify(salesHint)).not.toContain('settings.update');
    expect(salesHint.recommendedPrefixes).toEqual(['market.']);
    expect(salesHint.summary).toContain('请联系公司管理员完成公司资料与抬头初始化');
    assertNoPermissionCodeLeak(salesHint);
    assertEveryRecommendedCommandIsAuthorized(salesActor, salesHint);

    // 1d. QC 与物流（对冷启动基线均无写权）：0 推荐任何写命令且 0 内部英文权限码外泄
    for (const roActor of [qcActor, logisticsActor]) {
      const hint = (agentQuery(emptySnapshot, roActor, {}) as any).coldStartHint;
      expect(hint.emptyWorkspace).toBe(true);
      expect(hint.recommendedPrefixes).toEqual([]);
      for (const item of hint.missingBaselines) {
        expect(item.recommendedCommand).toBeUndefined();
        expect(item.commandPrefix).toBeUndefined();
      }
      expect(JSON.stringify(hint)).not.toContain('settings.update');
      assertNoPermissionCodeLeak(hint);
      assertEveryRecommendedCommandIsAuthorized(roActor, hint);
    }

    // 1e. 财务仅推荐 bank_account (finance.account.save) 与 opening.，绝不推荐 settings.update
    const finHint = (agentQuery(emptySnapshot, financeActor, {}) as any).coldStartHint;
    expect(finHint.recommendedPrefixes).toEqual(['finance.', 'opening.']);
    expect(JSON.stringify(finHint)).not.toContain('settings.update');
    assertNoPermissionCodeLeak(finHint);
    assertEveryRecommendedCommandIsAuthorized(financeActor, finHint);

    // 2. 初始化公司抬头、公章与双币种银行账户
    await exec('admin', {
      type: 'settings.update',
      payload: {
        workspaceName: '星河纺服有限公司',
        companyProfile: {
          legalName: '星河纺服有限公司',
          englishName: 'STARLIGHT APPAREL CO., LTD.',
          address: '苏州市工业园区星河路 88 号',
          englishAddress: '88 Starlight Road, SIP, Suzhou, China',
          phone: '0512-60008800',
          email: 'ops@starlight-apparel.test',
          taxId: '91320594MA40W40TEST',
          customsCode: '3205964040',
          bankName: 'Starlight Trade Bank Shanghai',
          bankAccount: 'SL-USD-88001',
          swift: 'STLBCSH1',
          defaultCurrency: 'USD',
        },
        bankChangeReason: '新公司 Day-0 初始化默认收款银行抬头',
      },
    });
    expect(liveState().settings.companyProfile?.legalName).toBe('星河纺服有限公司');

    // 上传合法 PNG 印章图并由管理员登记合同专用章
    shared.sealFileId = await uploadFile('admin', 'starlight-seal.png', makePng('starlight-contract-seal'), 'image/png');
    const savedSeal = await exec('admin', {
      type: 'seal.save',
      payload: {
        name: '星河纺服合同专用章',
        kind: 'contract',
        fileId: shared.sealFileId,
        userIds: ['gm', 'admin', 'logistics'],
      },
    });
    shared.sealId = String(savedSeal.receipt.result.id);
    expect(shared.sealId).toBeTruthy();

    // 财务初始化 USD 与 CNY 公司银行账户（期初日期 2026-09-01）
    shared.usdAccountId = String(
      (
        await exec('finance', {
          type: 'finance.account.save',
          payload: {
            name: '星河美元结算户',
            bankName: 'Starlight Trade Bank',
            accountNo: 'SL-USD-88001',
            currency: 'USD',
            openingDate: '2026-09-01',
            openingBalance: 100000,
          },
        })
      ).receipt.result.id,
    );
    shared.cnyAccountId = String(
      (
        await exec('finance', {
          type: 'finance.account.save',
          payload: {
            name: '星河人民币基本户',
            bankName: '星海商业银行苏州分行',
            accountNo: '6228000040408801',
            currency: 'CNY',
            openingDate: '2026-09-01',
            openingBalance: 800000,
          },
        })
      ).receipt.result.id,
    );
    expect(liveState().bankAccounts).toHaveLength(2);

    // 3. 通过 Agent 提议维护面料核价原料单价与工艺标准表：恒定 'high' 风险 + 禁直调 + 无密码/错密码拒单 + 密码复验落库
    const materialCmd = {
      type: 'platform.fabricCost.material.save' as const,
      payload: {
        name: '星河精纺美利奴 66S',
        fiberKey: 'merino_wool',
        pricePerKg: 100,
      },
    };
    const standardCmd = {
      type: 'platform.fabricCost.standard.save' as const,
      payload: {
        supplierName: '青禾织造厂',
        active: true,
        effectiveFrom: '2026-09-01',
        orderTiers: [
          {
            id: 'tier-std',
            label: '常规单色 500–2000m',
            colorCondition: { minColors: 1, maxColors: 3 },
            minMeters: 500,
            maxMeters: 2000,
            processingAdjustment: 0,
            normalYieldFactor: 1.15,
            specialDefaultYieldFactor: 1.25,
            specialFiberYieldFactors: {},
          },
        ],
        baseFeeMatrix: {
          primaryFiberThreshold: 50,
          primaryFiberKeys: ['merino_wool'],
          yarnCountTiers: [{ yarnCount: 10, highTierFee: 20, blendTierFee: 16 }],
        },
        weightRules: {
          baseMinGsm: 300,
          baseMaxGsm: 600,
          heavyTiers: [{ minGsm: 600, maxGsm: 800, feeDelta: 4 }],
          manualReviewAboveGsm: 800,
        },
        seriesAddons: [],
        specialBlendAddons: [],
        finishAddons: [
          { id: 'fin-bond', name: '复合防风覆膜', kind: 'percent', percent: 10, requiresBackingMaterialPrice: true },
          { id: 'fin-soft', name: '抗起球柔软整理', kind: 'percent', percent: 5 },
        ],
      },
    };

    // 静态/动态/历史降级风险恒定判定为 high
    for (const cmd of [materialCmd, standardCmd]) {
      expect(agentCommandRisk(cmd.type)).toBe('high');
      expect(effectiveAgentCommandRisk(cmd)).toBe('high');
      expect(agentProposalRisk({ command: cmd, risk: 'medium', state: 'pending' })).toBe('high');
    }

    // 3a. Agent 委托直调高风险基线命令必须 403 拦截
    await expect(exec('gm', materialCmd, { agentMode: 'operate' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });

    // 3b. 通过真实 agent.proposal.create 发起原料单价提议，核验无密码 / 错密码均被拒，正确密码复验通过落库
    const matPropId = String(
      (
        await exec(
          'gm',
          {
            type: 'agent.proposal.create',
            payload: { summary: ['维护星河精纺美利奴 66S 原料参考单价 100 元/公斤'], command: materialCmd },
          },
          { agentMode: 'operate' },
        )
      ).receipt.result.id,
    );
    expect(liveState().agentProposals.find((p: any) => p.id === matPropId)?.risk).toBe('high');

    await expect(exec('gm', { type: 'agent.proposal.confirm', payload: { id: matPropId } })).rejects.toMatchObject({
      code: 'REAUTH_REQUIRED',
      status: 403,
    });
    await expect(
      exec('gm', { type: 'agent.proposal.confirm', payload: { id: matPropId } }, { reauth: { password: 'Wrong-Password-999!' } }),
    ).rejects.toMatchObject({
      code: 'REAUTH_FAILED',
      status: 403,
    });
    expect(liveState().platform.fabricCostMaterials ?? []).toHaveLength(0);

    await exec('gm', { type: 'agent.proposal.confirm', payload: { id: matPropId } }, { reauth: { password: passwords.get('gm')! } });
    expect(liveState().platform.fabricCostMaterials).toHaveLength(1);
    shared.fabricMaterialId = liveState().platform.fabricCostMaterials![0].id;
    expect(liveState().platform.fabricCostMaterials![0]).toMatchObject({
      name: '星河精纺美利奴 66S',
      fiberKey: 'merino_wool',
      pricePerKg: 100,
    });

    // 3c. 同理通过 agent.proposal.create 发起核价标准表提议：无密码/错密码被拒，正确密码复验后落库
    const stdPropId = String(
      (
        await exec(
          'gm',
          {
            type: 'agent.proposal.create',
            payload: { summary: ['建立青禾织造厂面料核价工艺标准表'], command: standardCmd },
          },
          { agentMode: 'operate' },
        )
      ).receipt.result.id,
    );
    await expect(exec('gm', { type: 'agent.proposal.confirm', payload: { id: stdPropId } })).rejects.toMatchObject({
      code: 'REAUTH_REQUIRED',
      status: 403,
    });
    await expect(
      exec('gm', { type: 'agent.proposal.confirm', payload: { id: stdPropId } }, { reauth: { password: 'bad-pass' } }),
    ).rejects.toMatchObject({
      code: 'REAUTH_FAILED',
      status: 403,
    });
    await exec('gm', { type: 'agent.proposal.confirm', payload: { id: stdPropId } }, { reauth: { password: passwords.get('gm')! } });
    expect(liveState().platform.fabricCostStandards).toHaveLength(1);
    shared.fabricStandardId = liveState().platform.fabricCostStandards![0].id;
    expect(reauthLog.filter(r => r.userId === 'gm' && r.ok)).toHaveLength(2);
  });

  // =========================================================================
  // 剧本二 · CRM 商机 → 开发 → 索样双权 → 面料工艺核价 → 报价偏差审批（含通知）→ 外贸成衣单 & 内销成品面料直采单
  // =========================================================================
  it('剧本二 · CRM 商机 → 开发 → 索样双权 → 面料工艺核价 → 报价偏差审批（含通知）→ 外贸成衣单 & 内销成品面料直采单', async () => {
    simNow = '2026-09-05T04:00:00.000Z';

    // 1. 核验云端常规业务员 sales-a 确实无 crm:write、无 sample:room:write，但持有 relations:write
    const loadedSalesA = await loadActor('sales-a');
    expect(loadedSalesA.permissions).not.toContain('crm:write');
    expect(loadedSalesA.permissions).not.toContain('sample:room:write');
    expect(loadedSalesA.permissions).toContain('relations:write');

    // 业务员创建外贸客户 Nordic Loom AB 与 5 家纯虚构供应商（含银行收款账户）
    shared.customerNordicId = String(
      (
        await exec('sales-a', {
          type: 'market.customer.create',
          payload: {
            input: {
              name: 'Nordic Loom AB',
              country: 'SE',
              city: 'Stockholm',
              industry: 'Outerwear',
              ownerId: 'sales-a',
              grade: '',
              currency: 'USD',
              terms: 'OA 30天',
              incoterm: 'FOB',
              categories: '成衣,面料',
              creditLimit: 0,
              since: '2026-09-05',
            },
          },
        })
      ).receipt.result.id,
    );

    const createSupplier = async (name: string, type: string, bankAccNo?: string) => {
      const id = String(
        (
          await exec('sales-a', {
            type: 'market.supplier.save',
            payload: { input: { name, type, country: 'CN', address: '苏州工业园区', capabilities: type, currency: 'CNY', terms: '月结30天' } },
          })
        ).receipt.result.id,
      );
      if (bankAccNo) {
        await exec('finance', {
          type: 'market.supplier.bank.save',
          payload: {
            supplierId: id,
            currency: 'CNY',
            accountName: name,
            bankName: '星海商业银行',
            accountNo: bankAccNo,
            verification: '开户许可证与公章核实',
          },
        });
      }
      return id;
    };

    shared.supWeaverId = await createSupplier('青禾织造厂', '面料', '6228100000001001');
    shared.supDyerId = await createSupplier('兰溪印染厂', '印染加工', '6228100000001002');
    shared.supGarmentId = await createSupplier('晨曦制衣厂', '成衣加工', '6228100000001003');
    shared.supTrimId = await createSupplier('明珠拉链辅料厂', '辅料', '6228100000001004');
    shared.supForwarderId = await createSupplier('蓝海国际货代', '服务商', '6228100000001005');

    // 无 crm:write 的 sales-a 仍可通过 relations:write 创建商机、跟进与开发案
    const oppId = String(
      (
        await exec('sales-a', {
          type: 'crm.opportunity.save',
          payload: {
            input: {
              customerId: shared.customerNordicId,
              title: 'Nordic Loom AW26 精纺双面呢大衣系列',
              domain: 'garment',
              amount: '60000',
              currency: 'USD',
              expectedDate: '2026-09-25',
              ownerId: 'sales-a',
              note: '北欧首单试水',
              devIds: [],
              quotationIds: [],
              orderIds: [],
            },
          },
        })
      ).receipt.result.id,
    );
    await exec('sales-a', {
      type: 'crm.followUp.save',
      payload: {
        customerId: shared.customerNordicId,
        method: 'meeting',
        content: '与 Nordic Loom 买手确认大衣廓形与防风复合面料方向',
        at: '2026-09-05T03:00:00.000Z',
        nextDate: '2026-09-12',
        link: { kind: 'opportunity', id: oppId },
      },
    });
    expect(liveState().crm.opportunities.some(o => o.id === oppId)).toBe(true);
    expect(liveState().crm.followUps.some(f => f.link?.id === oppId)).toBe(true);

    shared.garmentDevId = String(
      (
        await exec('sales-a', {
          type: 'development.submit',
          payload: {
            values: {
              domain: 'garment',
              name: '星河精纺双面呢大衣',
              customer: shared.customerNordicId,
              style: 'SL-COAT-2601',
              season: 'AW26',
              category: '大衣',
              kind: 'new',
              requestType: 'design',
              fabric: '400g 美利奴复合防风呢',
              color: '深海蓝',
              target: '85',
              sizeBase: 'M',
              goal: '首季北欧试单开发',
              factories: [shared.supGarmentId],
              due: '2026-09-20',
              collaborators: [],
              sampleQuantity: 2,
            },
            fileIds: [],
          },
        })
      ).receipt.result.devId,
    );
    expect(liveState().devs.some(d => d.id === shared.garmentDevId)).toBe(true);

    // 建立数字产品档案（成衣大衣 + 成品面料）
    shared.garmentProductId = String(
      (
        await exec('sales-a', {
          type: 'market.product.save',
          payload: {
            input: {
              sku: 'SL-COAT-2601',
              name: '星河精纺双面呢大衣',
              category: 'garment',
              season: 'AW26',
              supplierId: shared.supGarmentId,
              supplierCode: 'CX-01',
              composition: '100% Merino Wool',
              specification: '400g 双面呢',
              color: '深海蓝',
              unit: '件',
              cost: '85',
              currency: 'USD',
              sourceDevId: '',
              sourceVersionId: '',
              fileIds: [],
              note: '',
            },
          },
        })
      ).receipt.result.id,
    );

    // 2. 索样申请双权门禁与财务驳回自动重开 sample-request-fee 待办
    // 授予行政兼样品间管理员 products:write（已具备 sample:room:write，组成双权）
    const adminRole = db.orgRoles.find(r => r.code === SYSTEM_ROLE_IDS.ADMIN)!;
    adminRole.permissions = [...new Set([...adminRole.permissions, 'products:write', 'sample:room:write'])];

    const sampleCardId = String(
      (
        await exec('admin', {
          type: 'fulfillment.samples.create',
          payload: {
            name: '美利奴防风双面呢剪样',
            category: '面料',
            form: '剪样',
            quantity: 10,
            unit: '份',
            location: '样品室-A01',
            size: '',
            color: '深海蓝',
            source: { kind: 'manual', description: '星河样品间现货' },
            fileIds: [],
            note: '',
          },
        })
      ).receipt.result.id,
    );

    const sampleReqId = String(
      (
        await exec('sales-a', {
          type: 'sample.request.save',
          payload: {
            customerId: shared.customerNordicId,
            description: 'Nordic Loom 防风双面呢剪样寄送',
            quantity: 2,
            unit: '份',
            recipient: 'Astrid Lind',
            address: 'Kungsgatan 18, Stockholm',
            neededBy: '2026-09-15',
            feeAmount: 80,
            feeCurrency: 'USD',
          },
        })
      ).receipt.result.id,
    );

    // 无 sample:room:write 的业务员尝试 sample.request.fulfill 必须被 403 拦截且库存不变
    await expect(
      exec('sales-a', {
        type: 'sample.request.fulfill',
        payload: { id: sampleReqId, sampleId: sampleCardId, quantity: 2, complete: true },
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(liveState().fulfillment.samples.find(s => s.id === sampleCardId)!.available).toBe(10);

    // 持双权（products:write + sample:room:write）的样品间管理员顺利寄出
    await exec('admin', {
      type: 'sample.request.fulfill',
      payload: { id: sampleReqId, sampleId: sampleCardId, quantity: 2, complete: true },
    });
    expect(readSampleRequests(liveState()).find(r => r.id === sampleReqId)!.state).toBe('sent');
    expect(liveState().fulfillment.samples.find(s => s.id === sampleCardId)!.available).toBe(8);
    const feeTasks = () => liveState().tasks.filter(t => t.kind === `sample-request-fee:${sampleReqId}`);
    expect(feeTasks()).toHaveLength(1);
    expect(feeTasks()[0]).toMatchObject({ done: false, assigneeIds: ['sales-a'] });

    // 业务员开具样品费发票 -> 待办完成 -> 财务驳回 -> 自动重开 sample-request-fee 待办且不重复堆积
    shared.evidenceFileId = await uploadFile('sales-a', 'sample-fee-invoice.pdf', 'sample-fee-pdf-bytes');
    const sampleInvId = String(
      (
        await exec('sales-a', {
          type: 'sample.request.invoice',
          payload: { id: sampleReqId, number: 'SF-SL-2609-01', due: '2026-09-30', fileIds: [shared.evidenceFileId] },
        })
      ).receipt.result.invoiceId,
    );
    expect(feeTasks()[0].done).toBe(true);

    await exec('finance', {
      type: 'finance.receivable.reject',
      payload: { invoiceId: sampleInvId, reason: '客户抬头缺少税号信息，请修正后重开' },
    });
    expect(readSampleRequests(liveState()).find(r => r.id === sampleReqId)!.fee?.invoiceId).toBeUndefined();
    expect(feeTasks()).toHaveLength(1);
    expect(feeTasks()[0]).toMatchObject({
      done: false,
      assigneeIds: ['sales-a'],
      target: { view: 'samples', section: 'requests', id: sampleReqId },
    });
    expect(feeTasks()[0].title).toContain('SF-SL-2609-01');

    // 3. 面料工艺核价计算：复合面料缺底布价/0 价报错，填正数精确算出并保存核价快照
    const standard = liveState().platform.fabricCostStandards!.find(s => s.id === shared.fabricStandardId)!;
    const materials = liveState().platform.fabricCostMaterials!;
    const baseCalcInput = {
      meterWeightGsm: 400,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'merino_wool', ratioPercent: 100 }],
    };

    // 缺少复合底布价或填 0 -> 抛出明确校验错误
    for (const bad of [{ finishAddonIds: ['fin-bond'] }, { finishAddonIds: ['fin-bond'], backingMaterialPrice: 0 }]) {
      let caught: unknown;
      try {
        calculateFabricCost(standard, materials, { ...baseCalcInput, ...bad });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(FabricCostError);
      expect((caught as FabricCostError).code).toBe('VALIDATION');
      expect((caught as FabricCostError).message).toBe('后整理“复合防风覆膜”需填写大于零的复合材料价');
    }
    await expect(
      exec('sales-a', {
        type: 'platform.fabricCost.snapshot.save',
        payload: {
          standardId: shared.fabricStandardId,
          fabricName: '复合防风双面呢 400g',
          input: { ...baseCalcInput, finishAddonIds: ['fin-bond'] },
        },
      }),
    ).rejects.toThrow('后整理“复合防风覆膜”需填写大于零的复合材料价');

    // 填入正数复合底布价 24 元/米 -> raw = 0.4 * 100 * 1.15 = 46, baseFee = 20 -> base = 66; (66 + 24) * 10% = 9 -> 精确 75 元/米
    const calcResult = calculateFabricCost(standard, materials, {
      ...baseCalcInput,
      finishAddonIds: ['fin-bond'],
      backingMaterialPrice: 24,
    });
    expect(calcResult.finalExFactoryPriceCny).toBe(75);
    await exec('sales-a', {
      type: 'platform.fabricCost.snapshot.save',
      payload: {
        standardId: shared.fabricStandardId,
        fabricName: '复合防风双面呢 400g',
        input: { ...baseCalcInput, finishAddonIds: ['fin-bond'], backingMaterialPrice: 24 },
      },
    });
    expect(liveState().platform.fabricCostSnapshots).toHaveLength(1);
    expect(liveState().platform.fabricCostSnapshots![0].result.finalExFactoryPriceCny).toBe(75);

    // 4. 报价偏差审批（含 notifyMist 通知）→ 转出外贸成衣订单 & 同步建立内销成品面料直采订单
    simNow = '2026-09-08T04:00:00.000Z';
    const quoteId = String(
      (
        await exec('sales-a', {
          type: 'market.quotation.save',
          payload: {
            input: {
              customerId: shared.customerNordicId,
              currency: 'USD',
              season: 'AW26',
              validUntil: '2026-10-31',
              deliveryTerms: 'FOB Shanghai',
              paymentTerms: 'OA 30天',
              lines: [
                {
                  productId: shared.garmentProductId,
                  sourceDevId: '',
                  sourceVersionId: '',
                  name: '星河精纺双面呢大衣',
                  style: 'SL-COAT-2601',
                  specification: '400g 美利奴防风复合呢',
                  qty: '300',
                  unit: '件',
                  price: '78', // 低于成本 85 USD，触发偏差审批！
                  cost: '85',
                },
                {
                  productId: shared.garmentProductId,
                  sourceDevId: '',
                  sourceVersionId: '',
                  name: '星河双面呢短夹克',
                  style: 'SL-JKT-2602',
                  specification: '400g 美利奴防风复合呢',
                  qty: '200',
                  unit: '件',
                  price: '80', // 低于成本 85 USD
                  cost: '85',
                },
              ],
            },
          },
        })
      ).receipt.result.id,
    );
    await exec('sales-a', { type: 'market.quotation.submit', payload: { id: quoteId } });

    const notifBeforeQuoteApprove = liveState().notifications.length;
    await exec('dept-head-a', {
      type: 'market.quotation.decide',
      payload: { id: quoteId, decision: 'approved', note: '北欧首季战略客户特批放行' },
    });
    expect(liveState().notifications.length).toBeGreaterThan(notifBeforeQuoteApprove);
    const quoteNotice = liveState().notifications.find(
      n => n.target?.view === 'quotations' && n.target?.id === quoteId && n.recipientIds?.includes('sales-a'),
    );
    expect(quoteNotice).toBeDefined();
    expect(quoteNotice!.title).toContain('报价审批已批准');
    expect(quoteNotice!.detail).toContain('周明轩');
    assertNoPermissionCodeLeak(quoteNotice);

    // 客户确认报价并转化为外贸成衣订单（2 条明细：300 件大衣 + 200 件短夹克）
    await exec('sales-a', {
      type: 'market.quotation.status',
      payload: { id: quoteId, status: 'Sent', evidence: '2026-09-08 邮件发出正式报价单' },
    });
    await exec('sales-a', {
      type: 'market.quotation.status',
      payload: { id: quoteId, status: 'Accepted', evidence: 'Nordic Loom 回邮确认全部两款报价' },
    });
    shared.poPdfFileId = await uploadFile('sales-a', 'nordic-po-2601.pdf', 'nordic-loom-po-content');
    shared.exportOrderId = String(
      (
        await exec('sales-a', {
          type: 'market.quotation.convert',
          payload: {
            id: quoteId,
            type: 'garment',
            tradeScope: 'export',
            due: '2026-10-25',
            ownerId: 'sales-a',
            season: 'AW26',
            poNumber: 'NL-PO-2026-001',
            confirmationFileIds: [shared.poPdfFileId],
          },
        })
      ).receipt.result.orderId,
    );

    // 通过真实 order.governance.saveDraft 命令一并保存合同治理条款与两款成衣履约模式（trims_cmt）并送审签字批准
    const convertedLines = liveState()
      .orderLines.filter(x => x.orderId === shared.exportOrderId)
      .map(l => ({
        id: l.id,
        name: l.name,
        style: l.style,
        img: l.img,
        qty: l.qty,
        unit: l.unit,
        price: l.price,
        fulfillmentMode: 'trims_cmt' as const,
        cmtIncludedItems: [] as string[],
      }));
    await exec('sales-a', {
      type: 'order.governance.saveDraft',
      payload: {
        orderId: shared.exportOrderId,
        input: {
          kind: 'external',
          poNumber: 'NL-PO-2026-001',
          confirmationFileIds: [shared.poPdfFileId],
          internalPurpose: '',
          receiver: '',
          quantityBasis: 'total',
          quantityBasisNote: '按成衣总件数核验',
          paymentMethod: 'OA',
          depositPercent: null,
          preShipmentPercent: null,
          paymentNote: 'OA 30天',
          incoterm: 'FOB',
          deliveryPlace: '上海',
          overPercent: 5,
          shortPercent: 5,
        },
        lines: convertedLines,
      },
    });
    expect(
      liveState()
        .orderLines.filter(x => x.orderId === shared.exportOrderId)
        .every(x => x.fulfillmentMode === 'trims_cmt'),
    ).toBe(true);
    await exec('sales-a', { type: 'order.governance.submit', payload: { orderId: shared.exportOrderId } });
    await exec(
      'dept-head-a',
      { type: 'order.governance.decide', payload: { id: shared.exportOrderId, decision: 'approved', note: '外贸成衣主单条款审核通过' } },
      { signature: TEST_SIGNATURE },
    );
    const expLines = liveState().orderLines.filter(l => l.orderId === shared.exportOrderId);
    expect(expLines).toHaveLength(2);
    shared.exportLine1Id = expLines[0].id;
    shared.exportLine2Id = expLines[1].id;

    // 5. 面料二部业务员 sales-b 建立内销客户「星纬服饰（上海）有限公司」与内销成品面料直采订单（CNY 1,000m @ 120）
    shared.customerDomesticId = String(
      (
        await exec('sales-b', {
          type: 'market.customer.create',
          payload: {
            input: {
              name: '星纬服饰（上海）有限公司',
              country: 'CN',
              city: '上海',
              industry: '品牌女装',
              ownerId: 'sales-b',
              grade: '',
              currency: 'CNY',
              terms: '月结30天',
              incoterm: '',
              categories: '面料',
              creditLimit: 0,
              since: '2026-09-08',
            },
          },
        })
      ).receipt.result.id,
    );
    const domPoFileId = await uploadFile('sales-b', 'xingwei-domestic-po.pdf', 'domestic-contract-pdf');
    shared.domesticOrderId = String(
      (
        await exec('sales-b', {
          type: 'order.create',
          payload: {
            type: 'fabric',
            tradeScope: 'domestic',
            customerId: shared.customerDomesticId,
            season: 'AW26',
            currency: 'CNY',
            due: '2026-10-20',
            ownerId: 'sales-b',
            governance: {
              kind: 'external',
              poNumber: 'XW-DOM-2026-001',
              confirmationFileIds: [domPoFileId],
              internalPurpose: '',
              receiver: '',
              quantityBasis: 'total',
              quantityBasisNote: '按总米数核验',
              paymentMethod: 'OA',
              depositPercent: null,
              preShipmentPercent: null,
              paymentNote: '内销月结 30 天',
              incoterm: '',
              deliveryPlace: '上海松江仓',
            },
            lines: [
              { name: '星河精纺成品斜纹呢', style: 'SL-DF-2601', img: 'clay', qty: 1000, unit: '米', price: 120 },
            ],
          },
        })
      ).receipt.result.orderId,
    );
    await exec('sales-b', { type: 'order.governance.submit', payload: { orderId: shared.domesticOrderId } });
    await exec(
      'dept-head-b',
      { type: 'order.governance.decide', payload: { id: shared.domesticOrderId, decision: 'approved', note: '内销成品面料直采单批准' } },
      { signature: TEST_SIGNATURE },
    );
    shared.domesticLineId = liveState().orderLines.find(l => l.orderId === shared.domesticOrderId)!.id;
    expect(liveState().orders.find(o => o.id === shared.domesticOrderId)?.tradeScope).toBe('domestic');
  });

  // =========================================================================
  // 剧本三 · 采购禁自审（含 4 位小数辅料单价）→ 辅料开发任务转档 → 面料分段委外 BigInt 超耗
  //         → 生产入库/跨仓调拨守卫 → QC 让步（含通知）→ 出运计划部分转单余量守恒
  // =========================================================================
  it('剧本三 · 采购禁自审（含4位小数辅料）→ 辅料转档 → 面料分段委外超耗 → 跨仓守卫 → QC让步通知 → 出运计划余量守恒', async () => {
    simNow = '2026-09-14T04:00:00.000Z';

    // 先建立上海主仓与宁波分仓
    shared.whShId = String(
      (
        await exec('logistics', {
          type: 'fulfillment.claimInventory.warehouse.save',
          payload: { code: 'WH-SH', name: '星河上海主仓', address: '上海市嘉定区物流园 1 号', active: true },
        })
      ).receipt.result.id,
    );
    shared.whNbId = String(
      (
        await exec('logistics', {
          type: 'fulfillment.claimInventory.warehouse.save',
          payload: { code: 'WH-NB', name: '星河宁波分仓', address: '宁波市北仑区保税仓 2 号', active: true },
        })
      ).receipt.result.id,
    );

    // 1. 兼任承诺审批人的主管（dept-head-a）自建采购单（含 4 位小数辅料单价 0.0855）提交后禁止自审，自动路由至总经理 gm
    db.orgSystemConfigs.set(`company:${COMPANY_ID}::supplierCommitment.approvers.purchase.garment`, {
      id: `company:${COMPANY_ID}::supplierCommitment.approvers.purchase.garment`,
      version: 1,
      value: { schemaVersion: 1, userIds: ['dept-head-a'] },
    });

    // 校验 4 位小数定点数精度：33.335 × 0.0855 = 2.8501425 -> 半入 285 分（2.85）；销售侧仍严格拒绝 3–4 位小数
    expect(purchaseLineAmountMinor(33.335, 0.0855)).toBe(285);
    expect(purchaseLineAmount(10000, 0.0855)).toBe(855);
    expect(() => lineAmountMinor(1000, 0.085)).toThrow(/最多两位小数/);

    const trimPoId = String(
      (
        await exec('dept-head-a', {
          type: 'fulfillment.procurement.save',
          payload: {
            orderId: shared.exportOrderId,
            lineId: shared.exportLine1Id,
            kind: 'material',
            materialKind: 'trims',
            supplierId: shared.supTrimId,
            description: '哑黑金属四合扣（4位小数单价）',
            quantity: 10000,
            unit: '粒',
            price: 0.0855,
            currency: 'CNY',
            due: '2026-09-25',
            terms: '月结30天',
            destination: '星河上海主仓',
            note: '辅料精算单价测试',
            fileIds: [],
          },
        })
      ).receipt.result.id,
    );
    await exec('dept-head-a', { type: 'fulfillment.procurement.submit', payload: { id: trimPoId } });

    const submittedTrimPo = liveState().fulfillment.purchases.find(p => p.id === trimPoId)!;
    // 主管本人已被自动排除（绝不在冻结审批名单中），首顺位自动沿汇报链路由至总经理 gm！
    expect(submittedTrimPo.reviewerIds).not.toContain('dept-head-a');
    expect(submittedTrimPo.reviewerIds![0]).toBe('gm');
    expect(submittedTrimPo.price).toBe(0.0855);
    expect(purchaseLineAmount(submittedTrimPo.quantity, submittedTrimPo.price)).toBe(855);
    const gmTrimReview = (await repo.listReviews(actorRef('gm'))).find(r => r.id === `procurement:${trimPoId}`);
    expect(gmTrimReview?.details.find(d => d.label === '金额')?.value).toContain('10000 × 0.0855 = 855.00 CNY');

    // 主管尝试自审必须被拒绝
    await expect(
      exec(
        'dept-head-a',
        { type: 'fulfillment.procurement.decide', payload: { id: trimPoId, decision: 'approved', note: '尝试自批' } },
        { signature: TEST_SIGNATURE },
      ),
    ).rejects.toThrow(/名单|无权|审批/);
    expect(liveState().fulfillment.purchases.find(p => p.id === trimPoId)!.state).toBe('pending');

    // 总经理 gm 审批通过
    await exec(
      'gm',
      { type: 'fulfillment.procurement.decide', payload: { id: trimPoId, decision: 'approved', note: '辅料单价 0.0855 核对无误' } },
      { signature: TEST_SIGNATURE },
    );
    expect(liveState().fulfillment.purchases.find(p => p.id === trimPoId)!.state).toBe('approved');

    // 同时将采购承诺审批配置清空回归常规部门路由，以便后续两笔成衣加工与面料直采按组织链推进
    db.orgSystemConfigs.delete(`company:${COMPANY_ID}::supplierCommitment.approvers.purchase.garment`);

    // 2. 辅料开发任务确认后，即使供应商随后被暂停，仍能合法转数字档案（同时严禁普通新建绕过）
    const trimReqFile = await uploadFile('sales-a', 'trim-req.txt', '5号哑黑拉链技术要求', 'text/plain');
    const trimConfirmFile = await uploadFile('sales-a', 'trim-ok.txt', '拉链确认样', 'text/plain');
    const trimTaskId = String(
      (
        await exec('sales-a', {
          type: 'development.trimTask.save',
          payload: {
            devId: shared.garmentDevId,
            supplierId: shared.supTrimId,
            contact: '钱工',
            requirements: '5号哑黑防刮金属拉链 55cm',
            quantity: '60',
            unit: '条',
            dueDate: '2026-09-22',
            fileIds: [trimReqFile],
          },
        })
      ).receipt.result.id,
    );
    await exec('sales-a', { type: 'development.trimTask.notice', payload: { devId: shared.garmentDevId, taskId: trimTaskId } });
    await exec('sales-a', {
      type: 'development.trimTask.confirm',
      payload: {
        devId: shared.garmentDevId,
        taskId: trimTaskId,
        name: '哑黑金属防刮拉链',
        specification: '5# 闭尾 55cm 哑黑',
        color: '哑黑',
        fileIds: [trimConfirmFile],
      },
    });
    // 暂停该辅料供应商
    await exec('dept-head-a', {
      type: 'market.supplier.status',
      payload: { id: shared.supTrimId, status: 'paused', reason: '电镀色牢度整改期暂停新单', effectiveDate: '2026-09-14' },
    });
    // 普通新建产品仍被拦截
    await expect(
      exec('sales-a', {
        type: 'market.product.save',
        payload: {
          input: {
            sku: 'TRM-BLOCKED-TRY',
            name: '尝试绕过暂停供应商',
            category: 'trimming',
            season: '',
            supplierId: shared.supTrimId,
            supplierCode: '',
            composition: '',
            specification: '',
            color: '',
            unit: '条',
            cost: '1',
            currency: 'CNY',
            sourceDevId: '',
            sourceVersionId: '',
          },
        },
      }),
    ).rejects.toThrow('已暂停合作');
    // 已确认辅料任务转数字档案合法放行！
    const cataloged = await exec('sales-a', {
      type: 'development.trimTask.catalog',
      payload: { devId: shared.garmentDevId, taskId: trimTaskId, sku: 'SL-TRM-2601' },
    });
    const archivedTrim = liveState().market.products.find(p => p.id === cataloged.receipt.result.productId)!;
    expect(archivedTrim).toMatchObject({ sku: 'SL-TRM-2601', category: 'trimming', supplierId: shared.supTrimId });

    // 3. 面料分段委外 BigInt 超耗守恒（30,000m / 5% 约定损耗 / 实收 28,498m -> 精确超耗 2 米、超耗扣款 17.20 CNY）
    simNow = '2026-09-15T04:00:00.000Z';
    const fabricPoFileId = await uploadFile('sales-b', 'nordic-fabric-po-2602.pdf', 'nordic-fabric-po-bytes');
    shared.stagedFabricOrderId = String(
      (
        await exec('sales-b', {
          type: 'order.create',
          payload: {
            type: 'fabric',
            customerId: shared.customerNordicId,
            season: 'AW26',
            currency: 'USD',
            due: '2026-10-30',
            ownerId: 'sales-b',
            governance: {
              kind: 'external',
              poNumber: 'NL-FAB-2026-002',
              confirmationFileIds: [fabricPoFileId],
              internalPurpose: '',
              receiver: '',
              quantityBasis: 'total',
              quantityBasisNote: '按总米数核验',
              paymentMethod: 'OA',
              depositPercent: null,
              preShipmentPercent: null,
              paymentNote: 'OA 30天',
              incoterm: 'FOB',
              deliveryPlace: '上海',
            },
            lines: [
              { name: '美利奴精纺斜纹 藏青', style: 'SL-FAB-STG-01', img: 'clay', qty: 28500, unit: '米', price: 3.6 },
            ],
          },
        })
      ).receipt.result.orderId,
    );
    await exec('sales-b', { type: 'order.governance.submit', payload: { orderId: shared.stagedFabricOrderId } });
    await exec(
      'dept-head-b',
      { type: 'order.governance.decide', payload: { id: shared.stagedFabricOrderId, decision: 'approved', note: '批准分段面料出口订单' } },
      { signature: TEST_SIGNATURE },
    );
    shared.stagedFabricLineId = liveState().orderLines.find(l => l.orderId === shared.stagedFabricOrderId)!.id;

    // 3a. 坯布采购 30,000m @ 8.6 CNY/m（青禾织造厂）
    shared.stagedGreigePoId = String(
      (
        await exec('sales-b', {
          type: 'fulfillment.procurement.save',
          payload: {
            orderId: shared.stagedFabricOrderId,
            lineId: shared.stagedFabricLineId,
            kind: 'material',
            materialKind: 'greige',
            supplierId: shared.supWeaverId,
            description: 'SL-FAB-STG-01 精纺坯布',
            quantity: 30000,
            unit: '米',
            price: 8.6,
            currency: 'CNY',
            due: '2026-09-20',
            terms: '月结30天',
            destination: '兰溪印染厂',
            note: '',
            fileIds: [],
          },
        })
      ).receipt.result.id,
    );
    await exec('sales-b', { type: 'fulfillment.procurement.submit', payload: { id: shared.stagedGreigePoId } });
    await exec(
      'dept-head-b',
      { type: 'fulfillment.procurement.decide', payload: { id: shared.stagedGreigePoId, decision: 'approved', note: '批准坯布采购' } },
      { signature: TEST_SIGNATURE },
    );
    await exec('sales-b', { type: 'fulfillment.procurement.send', payload: { id: shared.stagedGreigePoId, at: simNow, evidence: '发出坯布合同', fileIds: [] } });
    await exec('sales-b', { type: 'fulfillment.procurement.confirm', payload: { id: shared.stagedGreigePoId, at: simNow, confirmedDue: '2026-09-20', evidence: '青禾织造回签', fileIds: [] } });

    // 3b. 印染加工合同（约定损耗 5%，兰溪印染厂）
    shared.stagedDyeingPoId = String(
      (
        await exec('sales-b', {
          type: 'fulfillment.procurement.save',
          payload: {
            orderId: shared.stagedFabricOrderId,
            lineId: shared.stagedFabricLineId,
            kind: 'processing',
            supplierId: shared.supDyerId,
            description: 'SL-FAB-STG-01 染色定型加工',
            quantity: 28500,
            unit: '米',
            stageTerms: { lossPercent: 5 },
            price: 4.2,
            currency: 'CNY',
            due: '2026-09-24',
            terms: '月结30天',
            destination: '星河上海主仓',
            note: '',
            fileIds: [],
          },
        })
      ).receipt.result.id,
    );
    await exec('sales-b', { type: 'fulfillment.procurement.submit', payload: { id: shared.stagedDyeingPoId } });
    await exec(
      'dept-head-b',
      { type: 'fulfillment.procurement.decide', payload: { id: shared.stagedDyeingPoId, decision: 'approved', note: '批准印染委外合同' } },
      { signature: TEST_SIGNATURE },
    );
    await exec('sales-b', { type: 'fulfillment.procurement.send', payload: { id: shared.stagedDyeingPoId, at: simNow, evidence: '发出印染合同', fileIds: [] } });
    await exec('sales-b', { type: 'fulfillment.procurement.confirm', payload: { id: shared.stagedDyeingPoId, at: simNow, confirmedDue: '2026-09-24', evidence: '兰溪印染回签', fileIds: [] } });
    shared.stagedDyeingBranchId = liveState().productions.find(p => p.sourcePurchaseId === shared.stagedDyeingPoId)!.id;

    // 3c. 坯布直送染厂 30,000m 并点收 -> 先锋样 QC 放行 -> 实收成品 28,498m 入星河上海主仓
    const deliveryId = String(
      (
        await exec('sales-b', {
          type: 'fulfillment.materials.deliver',
          payload: {
            id: shared.stagedGreigePoId,
            targetProductionId: shared.stagedDyeingBranchId,
            quantity: 30000,
            rejected: 0,
            location: '兰溪印染坯布仓',
            date: '2026-09-15',
            evidence: '青禾直送码单 QH-0915',
            fileIds: [],
          },
        })
      ).receipt.result.id,
    );
    await exec('sales-b', {
      type: 'fulfillment.materials.confirm',
      payload: { kind: 'direct', id: deliveryId, acceptedQuantity: 30000, rejectedQuantity: 0, expectedReceivingRevision: 0, evidence: '染厂验收 30000 米无误' },
    });
    const pioneerSource = {
      kind: 'orderLine' as const,
      orderId: shared.stagedFabricOrderId,
      lineId: shared.stagedFabricLineId,
      productionId: shared.stagedDyeingBranchId,
    };
    const pioneerSampleId = String(
      (
        await exec('sales-b', {
          type: 'fulfillment.samples.create',
          payload: {
            name: '藏青先锋样',
            category: '面料',
            form: '米样',
            quantity: 1,
            unit: '米',
            size: '',
            color: '藏青',
            location: '样品室-B01',
            source: pioneerSource,
            role: 'pioneer',
            fileIds: [],
            note: '染厂首缸样',
          },
        })
      ).receipt.result.id,
    );
    const fabQcTaskId = String(
      (
        await exec('sales-b', {
          type: 'fulfillment.qc.request',
          payload: { source: pioneerSource, sampleId: pioneerSampleId, domain: 'fabric', kind: 'sample', factory: '兰溪印染厂', location: '兰溪', contact: '赵工', due: '2026-09-16' },
        })
      ).receipt.result.id,
    );
    await exec('qc', { type: 'fulfillment.qc.claim', payload: { id: fabQcTaskId, domain: 'fabric' } });
    await exec('qc', {
      type: 'fulfillment.qc.report',
      payload: { id: fabQcTaskId, domain: 'fabric', result: 'pass', report: 'FAB-PIONEER-01', opinion: '色光牢度合格', measurements: [], fileIds: [], reviewedAt: simNow },
    });
    await exec('sales-b', { type: 'fulfillment.qc.confirm', payload: { id: fabQcTaskId, result: 'approved', note: '客户确认色光' } });
    await exec('sales-b', { type: 'fulfillment.qc.continue', payload: { id: fabQcTaskId, note: '放行大货印染' } });
    await exec('sales-b', { type: 'fulfillment.production.release', payload: { productionId: shared.stagedDyeingBranchId, note: '先锋样确认，投产大货' } });

    const dyeingReceiptId = String(
      (
        await exec('sales-b', {
          type: 'fulfillment.procurement.receive',
          payload: {
            id: shared.stagedDyeingPoId,
            quantity: 28498,
            rejected: 0,
            destination: 'warehouse',
            warehouseId: shared.whShId,
            location: 'A-01',
            date: '2026-09-15',
            evidence: '兰溪印染回交码单 LX-0915',
            fileIds: [],
          },
        })
      ).receipt.result.id,
    );
    const balance = fabricStageBalance(liveState(), shared.stagedDyeingPoId)!;
    expect(balance).toMatchObject({ input: 30000, output: 28498, lossPercent: 5.01, overAllowance: true });
    expect(balance.lossCost).toEqual({ currency: 'CNY', amount: 12917.2, overAmount: 17.2, overQuantity: 2 });

    // 提交印染结算自动带入 17.20 CNY（2 米）超耗扣款争议
    const overLossStId = String(
      (
        await exec('sales-b', {
          type: 'payable.settlement.submit',
          payload: { purchaseId: shared.stagedDyeingPoId, receiptIds: [dyeingReceiptId], final: true },
        })
      ).receipt.result.id,
    );
    expect(liveState().payables!.settlements!.find(s => s.id === overLossStId)!.disputes).toEqual([
      expect.objectContaining({ overLoss: true, amount: 17.2 }),
    ]);
    // 撤回该最终结算以便后续不受未确认草稿干扰（或保持待财务处理）
    await exec('sales-b', { type: 'payable.settlement.cancel', payload: { id: overLossStId, reason: '待与染厂核对 2 米超耗扣款' } });

    // 4. 生产入库/跨仓调拨守卫：存在未释放出运预留时跨仓调拨不自动折叠 warehouseId，撤回出库精确退回原仓不串仓
    simNow = '2026-09-16T04:00:00.000Z';
    // 先将分段面料完工数量登记并确认发运条款，再按仓出运 30 米 + 跨仓调拨剩余 28,468 米到宁波分仓
    shared.stagedStockId = liveState().fulfillment.stock.find(s => s.purchaseId === shared.stagedDyeingPoId)!.id;
    await exec('sales-b', {
      type: 'fulfillment.production.complete',
      payload: { productionId: shared.stagedDyeingBranchId, quantity: 28498, sizeQuantities: [], date: '2026-09-16', evidence: '印染成品完工 28498 米', fileIds: [] },
    });
    await exec('sales-b', {
      type: 'fulfillment.production.acceptCompletion',
      payload: { productionId: shared.stagedDyeingBranchId, note: '客户确认接受短交 2 米（实交 28498 米）' },
    });
    // 委外加工回交入库成品锁定至该生产分支终期 QC 通过后自动解锁可用库存（H8 守卫）
    expect(liveState().fulfillment.stock.find(s => s.id === shared.stagedStockId)).toMatchObject({ available: 0, locked: 28498 });
    const fabFinalQcId = String(
      (
        await exec('sales-b', {
          type: 'fulfillment.qc.request',
          payload: {
            source: pioneerSource,
            domain: 'fabric',
            kind: 'production',
            factory: '兰溪印染厂',
            location: '星河上海主仓',
            contact: '赵工',
            due: '2026-09-16',
          },
        })
      ).receipt.result.id,
    );
    await exec('qc', { type: 'fulfillment.qc.claim', payload: { id: fabFinalQcId, domain: 'fabric' } });
    await exec('qc', {
      type: 'fulfillment.qc.report',
      payload: {
        id: fabFinalQcId,
        domain: 'fabric',
        location: '星河上海主仓',
        result: 'pass',
        report: 'FAB-FINAL-0916',
        opinion: '成品缩率、色牢度与克重均达标，放行入库可用',
        measurements: [],
        fileIds: [],
        reviewedAt: simNow,
      },
    });
    expect(liveState().fulfillment.stock.find(s => s.id === shared.stagedStockId)).toMatchObject({ available: 28498 });
    await exec('sales-b', {
      type: 'fulfillment.shipments.sourceTerms',
      payload: {
        orderId: shared.stagedFabricOrderId,
        consignee: 'Nordic Loom Mill Warehouse',
        consigneePerShipment: true,
        partialAllowed: true,
        mode: 'sea',
        confirmedAt: '2026-09-16',
        evidence: '合同 NL-FAB-2026-002 发运条款',
      },
    });
    // 按票交接创建仓库出运单（预留 30 米来自星河上海主仓）-> 后勤接手 -> 仓库出库交运 30 米
    const whShipId = String(
      (
        await exec('sales-b', {
          type: 'fulfillment.shipments.save',
          payload: {
            handoff: { scope: true, terms: true, payment: true },
            consignee: 'Nordic Loom Mill Warehouse',
            mode: 'sea',
            portOfLoading: '上海',
            portOfDischarge: 'Gothenburg',
            incoterm: 'FOB',
            plannedDate: '2026-09-28',
            booking: '',
            lines: [
              {
                orderId: shared.stagedFabricOrderId,
                lineId: shared.stagedFabricLineId,
                productionId: shared.stagedDyeingBranchId,
                quantity: 30,
                factoryConfirmedAt: '2026-09-16',
                sources: [{ kind: 'warehouse', stockId: shared.stagedStockId, quantity: 30 }],
              },
            ],
            note: '样柜先发 30 米',
            fileIds: [],
          },
        })
      ).receipt.result.id,
    );
    await exec('logistics', { type: 'fulfillment.shipments.accept', payload: { id: whShipId, note: '后勤接手按票发运' } });
    await exec('logistics', {
      type: 'fulfillment.shipments.warehouseIssue',
      payload: { id: whShipId, stockId: shared.stagedStockId, evidence: '上海主仓出库交运单 OUT-0916' },
    });
    expect(liveState().fulfillment.stock.find(s => s.id === shared.stagedStockId)).toMatchObject({
      warehouseId: shared.whShId,
      available: 28468,
    });

    // 将上海主仓剩余 28,468 米全量跨仓调拨至星河宁波分仓 B-01 并点收
    const transferId = String(
      (
        await exec('logistics', {
          type: 'fulfillment.stock.transfer',
          payload: {
            stockId: shared.stagedStockId,
            quantity: 28468,
            sourceLocation: 'A-01',
            toWarehouseId: shared.whNbId,
            toLocation: 'B-01',
            carrier: '星河专线卡车',
            note: '集中调拨宁波分仓',
          },
        })
      ).receipt.result.id,
    );
    await exec('logistics', { type: 'fulfillment.stock.transfer.receive', payload: { id: transferId, note: '宁波分仓点收 28468 米' } });

    // 守卫验证：因 whShipId 出运预留未释放，stock.warehouseId 严禁被自动折叠成 whNbId！
    const stockAfterTransfer = liveState().fulfillment.stock.find(s => s.id === shared.stagedStockId)!;
    expect(stockAfterTransfer.warehouseId).toBe(shared.whShId);
    expect(stockAfterTransfer.positions!.filter(p => p.available > 0)).toEqual([
      { location: '星河宁波分仓 · B-01', available: 28468 },
    ]);

    // 撤回本票仓库出库交运 -> 30 米精确退回上海主仓 A-01，绝不串仓至宁波分仓！
    await exec('logistics', {
      type: 'fulfillment.shipments.warehouseIssue.reverse',
      payload: { id: whShipId, stockId: shared.stagedStockId, evidence: '改期退回上海主仓原货位' },
    });
    const stockAfterRev = liveState().fulfillment.stock.find(s => s.id === shared.stagedStockId)!;
    expect(stockAfterRev.positions!.filter(p => p.available > 0)).toEqual(
      expect.arrayContaining([
        { location: '星河宁波分仓 · B-01', available: 28468 },
        { location: 'A-01', available: 30 },
      ]),
    );
    expect(warehouseIdOfStockPosition(liveState().fulfillment.warehouses, stockAfterRev, 'A-01')).toBe(shared.whShId);
    expect(warehouseIdOfStockPosition(liveState().fulfillment.warehouses, stockAfterRev, '星河宁波分仓 · B-01')).toBe(shared.whNbId);
    await exec('sales-b', { type: 'fulfillment.shipments.cancel', payload: { id: whShipId, reason: '样柜取消释放预留' } });

    // 5. 成衣加工采购 + QC 让步接收（含 notifyMist 通知）+ 生产完工
    simNow = '2026-09-18T04:00:00.000Z';
    const makeGarmentCmt = async (lineId: string, qty: number, desc: string) => {
      const poId = String(
        (
          await exec('sales-a', {
            type: 'fulfillment.procurement.save',
            payload: {
              orderId: shared.exportOrderId,
              lineId,
              kind: 'processing',
              supplierId: shared.supGarmentId,
              description: desc,
              quantity: qty,
              unit: '件',
              price: 226, // 226 CNY/件含 13% 增值税加工费（不含税 200 CNY/件）
              currency: 'CNY',
              due: '2026-09-25',
              terms: '月结30天',
              destination: '星河上海主仓',
              note: '',
              fileIds: [],
            },
          })
        ).receipt.result.id,
      );
      await exec('sales-a', { type: 'fulfillment.procurement.submit', payload: { id: poId } });
      await exec(
        'dept-head-a',
        { type: 'fulfillment.procurement.decide', payload: { id: poId, decision: 'approved', note: '成衣加工单价核对通过' } },
        { signature: TEST_SIGNATURE },
      );
      await exec('sales-a', { type: 'fulfillment.procurement.send', payload: { id: poId, at: simNow, evidence: '发出成衣加工合同', fileIds: [] } });
      await exec('sales-a', { type: 'fulfillment.procurement.confirm', payload: { id: poId, at: simNow, confirmedDue: '2026-09-25', evidence: '晨曦制衣回签', fileIds: [] } });
      const branchId = liveState().productions.find(p => p.sourcePurchaseId === poId)!.id;
      return { poId, branchId };
    };

    const cmt1 = await makeGarmentCmt(shared.exportLine1Id, 300, '星河精纺双面呢大衣成衣加工');
    const cmt2 = await makeGarmentCmt(shared.exportLine2Id, 200, '星河双面呢短夹克成衣加工');
    shared.garmentCmtPo1Id = cmt1.poId;
    shared.garmentBranch1Id = cmt1.branchId;
    shared.garmentCmtPo2Id = cmt2.poId;
    shared.garmentBranch2Id = cmt2.branchId;

    // 真实成衣产前样 PP 放行辅助（排产尺码 → 产前样 → QC 检验通过 → 业务确认 → 开产放行）
    const releaseGarmentBranch = async (
      lineId: string,
      branchId: string,
      sizes: Array<{ size: string; quantity: number }>,
      sampleName: string,
    ) => {
      await exec('sales-a', { type: 'fulfillment.production.plan', payload: { productionId: branchId, sizes } });
      const src = { kind: 'orderLine' as const, orderId: shared.exportOrderId, lineId, productionId: branchId };
      const ppSampleId = String(
        (
          await exec('sales-a', {
            type: 'fulfillment.samples.create',
            payload: {
              name: sampleName,
              category: '成衣',
              form: '产前样',
              quantity: 1,
              unit: '件',
              size: 'M',
              color: '深海蓝',
              location: '样品室-A02',
              source: src,
              role: 'pp',
              fileIds: [],
              note: '产前样核对',
            },
          })
        ).receipt.result.id,
      );
      const ppQcId = String(
        (
          await exec('sales-a', {
            type: 'fulfillment.qc.request',
            payload: { source: src, sampleId: ppSampleId, domain: 'garment', kind: 'sample', factory: '晨曦制衣厂', location: '苏州', contact: '陈厂长', due: '2026-09-18' },
          })
        ).receipt.result.id,
      );
      await exec('qc', { type: 'fulfillment.qc.claim', payload: { id: ppQcId, domain: 'garment' } });
      await exec('qc', {
        type: 'fulfillment.qc.report',
        payload: { id: ppQcId, domain: 'garment', location: '苏州', result: 'pass', report: 'PP-PASS', opinion: '产前样尺寸工艺合格', measurements: [], fileIds: [], reviewedAt: simNow },
      });
      await exec('sales-a', { type: 'fulfillment.qc.confirm', payload: { id: ppQcId, result: 'approved', note: '客户确认产前样' } });
      await exec('sales-a', { type: 'fulfillment.qc.continue', payload: { id: ppQcId, note: '允许开裁投产' } });
      await exec('sales-a', { type: 'fulfillment.production.release', payload: { productionId: branchId, note: 'PP 样已批，正式开产放行' } });
    };

    await releaseGarmentBranch(shared.exportLine1Id, shared.garmentBranch1Id, [{ size: 'M', quantity: 180 }, { size: 'L', quantity: 120 }], '双面呢大衣产前样');
    await releaseGarmentBranch(shared.exportLine2Id, shared.garmentBranch2Id, [{ size: 'M', quantity: 200 }], '双面呢短夹克产前样');

    // 先登记成衣完工与点收，再对终期大货走生产 QC 拒收 → 业务员提交让步接收 → 主管批准 → 业务员收到 notifyMist 通知且解除出运质量门禁
    await exec('sales-a', {
      type: 'fulfillment.procurement.receive',
      payload: { id: shared.garmentCmtPo1Id, quantity: 300, rejected: 0, destination: 'supplier', location: '晨曦制衣成品库', date: '2026-09-18', evidence: '大衣点收 300 件', fileIds: [] },
    });
    await exec('sales-a', {
      type: 'fulfillment.production.complete',
      payload: { productionId: shared.garmentBranch1Id, quantity: 300, sizeQuantities: [{ size: 'M', quantity: 180 }, { size: 'L', quantity: 120 }], date: '2026-09-18', evidence: '大衣 300 件完工', fileIds: [] },
    });
    await exec('sales-a', {
      type: 'fulfillment.production.complete',
      payload: { productionId: shared.garmentBranch2Id, quantity: 200, sizeQuantities: [{ size: 'M', quantity: 200 }], date: '2026-09-18', evidence: '短夹克 200 件完工', fileIds: [] },
    });

    const garmentQcTaskId = String(
      (
        await exec('sales-a', {
          type: 'fulfillment.qc.request',
          payload: {
            source: { kind: 'orderLine', orderId: shared.exportOrderId, lineId: shared.exportLine1Id, productionId: shared.garmentBranch1Id },
            domain: 'garment',
            kind: 'production',
            factory: '晨曦制衣厂',
            location: '苏州',
            contact: '陈厂长',
            due: '2026-09-20',
          },
        })
      ).receipt.result.id,
    );
    await exec('qc', { type: 'fulfillment.qc.claim', payload: { id: garmentQcTaskId, domain: 'garment' } });
    await exec('qc', {
      type: 'fulfillment.qc.report',
      payload: {
        id: garmentQcTaskId,
        domain: 'garment',
        location: '苏州',
        result: 'reject',
        report: '袖口绗线针距略宽 0.5mm，其余尺寸外观全部达标',
        opinion: '需客户书面确认是否让步放行',
        reviewedAt: simNow,
        measurements: [],
        fileIds: [],
        sizeChecks: [{ size: 'M', inspected: 20, result: 'reject', evidence: '袖口针距略宽' }],
      },
    });
    const concessionFileId = await uploadFile('sales-a', 'nordic-concession.pdf', 'customer-concession-email-pdf');
    const dispId = String(
      (
        await exec('sales-a', {
          type: 'fulfillment.qc.dispose',
          payload: {
            id: garmentQcTaskId,
            kind: 'concession',
            note: 'Nordic Loom 书面确认可让步放行',
            fileIds: [concessionFileId],
            scope: '300 件双面呢大衣袖口针距轻微偏差让步',
            customerEvidence: '2026-09-18 Nordic Loom 邮件批准',
          },
        })
      ).receipt.result.dispositionId,
    );
    const notifBeforeQc = liveState().notifications.length;
    await exec('dept-head-a', {
      type: 'fulfillment.qc.concession.decide',
      payload: { id: dispId, decision: 'approved', note: '客户书面确认充分，批准让步放行' },
    });
    expect(liveState().notifications.length).toBeGreaterThan(notifBeforeQc);
    const qcNotice = liveState().notifications.find(
      n => n.target?.view === 'qc-workbench' && n.target?.id === garmentQcTaskId && n.recipientIds?.includes('sales-a'),
    );
    expect(qcNotice).toBeDefined();
    expect(qcNotice!.title).toContain('让步接收审批已批准');
    expect(qcNotice!.detail).toContain('周明轩');
    assertNoPermissionCodeLeak(qcNotice);

    // 6. 出运计划 SPL-* 排两条明细/数量，部分转正式出运后自动生成继承全部属性的 planned 余量计划（已转 + 余量 === 原计划）
    simNow = '2026-09-19T04:00:00.000Z';
    await handoffOrder('sales-a', shared.exportOrderId, '外贸成衣单核对完毕正式交接后勤');
    await exec('sales-a', {
      type: 'fulfillment.shipments.sourceTerms',
      payload: {
        orderId: shared.exportOrderId,
        consignee: 'Nordic Loom Gothenburg DC',
        consigneePerShipment: true,
        partialAllowed: true,
        mode: 'sea',
        confirmedAt: '2026-09-19',
        evidence: '合同 NL-PO-2026-001 确认允许分批海运',
      },
    });
    const planId = String(
      (
        await exec('sales-a', {
          type: 'fulfillment.shippingPlans.save',
          payload: {
            targetDate: '2026-09-28',
            consignee: 'Nordic Loom Gothenburg DC',
            portOfDischarge: 'Gothenburg',
            mode: 'sea',
            lines: [
              { orderId: shared.exportOrderId, lineId: shared.exportLine1Id, productionId: shared.garmentBranch1Id, quantity: 300, note: '大衣整批' },
              { orderId: shared.exportOrderId, lineId: shared.exportLine2Id, productionId: shared.garmentBranch2Id, quantity: 200, note: '短夹克待凑柜' },
            ],
            note: '北欧首柜出运计划',
          },
        })
      ).receipt.result.id,
    );

    // 仅将明细一中的 200 件大衣先转为正式出运单（明细一剩 100 件 + 明细二剩 200 件）
    shared.exportShipmentId = String(
      (
        await exec('sales-a', {
          type: 'fulfillment.shipments.save',
          payload: {
            shippingPlanId: planId,
            consignee: 'Nordic Loom Gothenburg DC',
            mode: 'sea',
            portOfLoading: '上海港',
            portOfDischarge: 'Gothenburg',
            incoterm: 'FOB',
            plannedDate: '2026-09-28',
            booking: 'COSCO-SL-2609',
            lines: [
              {
                orderId: shared.exportOrderId,
                lineId: shared.exportLine1Id,
                productionId: shared.garmentBranch1Id,
                quantity: 200,
                factoryConfirmedAt: '2026-09-19',
              },
            ],
            note: '北欧首柜先发大衣 200 件',
            fileIds: [],
          },
        })
      ).receipt.result.id,
    );

    const plans = readShippingPlans(liveState());
    expect(plans).toHaveLength(2);
    const convertedPlan = plans.find(p => p.id === planId)!;
    const remainderPlan = plans.find(p => p.id !== planId)!;

    expect(convertedPlan.code).toMatch(/^SPL-\d{4}-\d{3}$/);
    expect(convertedPlan.state).toBe('converted');
    expect(convertedPlan.shipmentId).toBe(shared.exportShipmentId);
    expect(convertedPlan.lines).toEqual([
      { orderId: shared.exportOrderId, lineId: shared.exportLine1Id, productionId: shared.garmentBranch1Id, quantity: 200, note: '大衣整批' },
    ]);

    expect(remainderPlan.code).toMatch(/^SPL-\d{4}-\d{3}$/);
    expect(remainderPlan.code).not.toBe(convertedPlan.code);
    expect(remainderPlan.state).toBe('planned');
    expect(remainderPlan.sourcePlanId).toBe(convertedPlan.id);
    expect(remainderPlan.sourcePlanCode).toBe(convertedPlan.code);
    expect(remainderPlan.targetDate).toBe('2026-09-28');
    expect(remainderPlan.consignee).toBe('Nordic Loom Gothenburg DC');
    expect(remainderPlan.portOfDischarge).toBe('Gothenburg');
    expect(remainderPlan.mode).toBe('sea');
    expect(remainderPlan.note).toBe('北欧首柜出运计划');
    expect(remainderPlan.customerId).toBe(convertedPlan.customerId);
    expect(remainderPlan.domain).toBe(convertedPlan.domain);
    expect(remainderPlan.lines).toEqual([
      { orderId: shared.exportOrderId, lineId: shared.exportLine1Id, productionId: shared.garmentBranch1Id, quantity: 100, note: '大衣整批' },
      { orderId: shared.exportOrderId, lineId: shared.exportLine2Id, productionId: shared.garmentBranch2Id, quantity: 200, note: '短夹克待凑柜' },
    ]);
    // 余量守恒核验：已转 + 余量 === 原计划
    expect(shippingPlanLineStats(liveState(), shared.exportLine1Id)).toMatchObject({ shipped: 200, planned: 100 });
    expect(shippingPlanLineStats(liveState(), shared.exportLine2Id)).toMatchObject({ shipped: 0, planned: 200 });
  });

  // =========================================================================
  // 剧本四 · 装箱/报关/单证 CI-DFT 联锁/退税退货扣减/多币种 BigInt 核销/
  //         费用转应付 6601-6603/跨月冲回与月结总账借贷绝对平衡
  // =========================================================================
  it('剧本四 · 装箱/报关/CI-DFT联锁/退税退货扣减/BigInt跨币种核销/费用6601-6603/跨月冲回与9-10月全凭证借贷100%平衡', async () => {
    // --- A. 9 月会计业务（2026-09-20 ~ 2026-09-24）：装箱、CI-DFT 联锁、报关、9 月供应商预付抵扣结算与索赔扣款 ---
    simNow = '2026-09-20T04:00:00.000Z';

    // 登记 2026-09 记账汇率（USD = 7.15）
    await exec('finance', {
      type: 'fxrate.period.save',
      payload: { month: '2026-09', currency: 'USD', rate: '7.15', source: '央行 9 月中间价' },
    });

    // 1. 装箱号精准校验：CTN01-10 + 尾箱 CTN10 === 精确 10 箱；子箱号 1-1 / 1-2 不畸变合并
    expect(countPackingPackages([{ carton: 'CTN01-10' }, { carton: 'CTN10' }])).toBe(10);

    // 实际在正式成衣出运单（200 件）上登记含子箱 1-1 / 1-2（各 10 件）+ 常规箱 CTN01..CTN09（各 20 件，合计 180 件；总计 200 件）
    const packingLines = [
      ...Array.from({ length: 9 }, (_, i) => ({
        lineId: shared.exportLine1Id,
        productionId: shared.garmentBranch1Id,
        carton: `CTN0${i + 1}`,
        quantity: 20,
        netWeight: 16,
        grossWeight: 18,
        volume: 0.4,
        note: '',
      })),
      {
        lineId: shared.exportLine1Id,
        productionId: shared.garmentBranch1Id,
        carton: '1-1',
        quantity: 10,
        netWeight: 8,
        grossWeight: 9,
        volume: 0.2,
        note: '子箱 A',
      },
      {
        lineId: shared.exportLine1Id,
        productionId: shared.garmentBranch1Id,
        carton: '1-2',
        quantity: 10,
        netWeight: 8,
        grossWeight: 9,
        volume: 0.2,
        note: '子箱 B',
      },
    ];
    await exec('logistics', {
      type: 'fulfillment.shipments.pack',
      payload: { id: shared.exportShipmentId, lines: packingLines },
    });
    const plSnapshot = prepareGeneratedSnapshot(
      liveState(),
      { type: 'fulfillment.documents.generate', payload: { shipmentId: shared.exportShipmentId, type: 'PL' } },
      { id: randomUUID, now: simNow, actorId: 'logistics', actorName: '韩景行' },
    );
    const plCartons = plSnapshot.table!.rows.map(r => r.carton);
    expect(plCartons).toContain('CTN01-CTN09');
    expect(plCartons).toContain('1-1');
    expect(plCartons).toContain('1-2');
    expect(plCartons.some(c => c.includes('1-1-1-2'))).toBe(false);

    // 2. 单证 CI + DFT 联锁：先作废 CI 被拦截，先作废 DFT 后顺利作废 CI，再重签正式 CI 放行离港报关
    const ciFileId = await uploadFile('logistics', 'ci-2609-01.pdf', 'ci-doc-v1');
    const dftFileId = await uploadFile('logistics', 'dft-2609-01.pdf', 'dft-doc-v1');
    const ci1Id = String(
      (
        await exec('logistics', {
          type: 'fulfillment.documents.save',
          payload: {
            shipmentId: shared.exportShipmentId,
            orderId: shared.exportOrderId,
            type: 'CI',
            number: 'CI-SL-2609-01',
            title: '星河纺服商业发票 V1',
            dueDate: '2026-10-20',
            content: '200 pcs Coat @ USD 78 = USD 15,600.00',
            fileIds: [ciFileId],
          },
        })
      ).receipt.result.id,
    );
    await exec('logistics', { type: 'fulfillment.documents.issue', payload: { id: ci1Id } });

    const dft1Id = String(
      (
        await exec('logistics', {
          type: 'fulfillment.documents.save',
          payload: {
            shipmentId: shared.exportShipmentId,
            orderId: shared.exportOrderId,
            type: 'DFT',
            number: 'DFT-SL-2609-01',
            title: '星河纺服跟单汇票 V1',
            dueDate: '',
            content: 'Draft for USD 15,600.00',
            fileIds: [dftFileId],
          },
        })
      ).receipt.result.id,
    );
    await exec('logistics', { type: 'fulfillment.documents.issue', payload: { id: dft1Id } });

    // 尝试先作废 CI -> 被 CI-DFT 联锁拦截
    const revBeforeVoidCi = liveRevision();
    await expect(
      exec('logistics', { type: 'fulfillment.documents.void', payload: { id: ci1Id, reason: '尝试跳过汇票先作废CI' } }),
    ).rejects.toThrow('该订单已有已签发汇票，请先作废对应汇票');
    expect(liveRevision()).toBe(revBeforeVoidCi);

    // 先作废 DFT -> 再作废 CI 成功
    await exec('logistics', { type: 'fulfillment.documents.void', payload: { id: dft1Id, reason: '随发票修订先作废汇票' } });
    await exec('logistics', { type: 'fulfillment.documents.void', payload: { id: ci1Id, reason: '重签更新船期备注' } });
    expect(liveState().fulfillment.documents.find(d => d.id === dft1Id)!.status).toBe('void');
    expect(liveState().fulfillment.documents.find(d => d.id === ci1Id)!.status).toBe('void');

    // 重新签发正式 CI V2 与正式装箱单 PL，登记出运样放行 → 后勤标记单据就绪 → 业务登记对客发送 → 物流报关放行并离港
    const ci2Id = String(
      (
        await exec('logistics', {
          type: 'fulfillment.documents.save',
          payload: {
            shipmentId: shared.exportShipmentId,
            orderId: shared.exportOrderId,
            type: 'CI',
            number: 'CI-SL-2609-02',
            title: '星河纺服商业发票正式版',
            dueDate: '2026-10-20',
            content: '200 pcs Coat @ USD 78 = USD 15,600.00',
            fileIds: [ciFileId],
          },
        })
      ).receipt.result.id,
    );
    const exportInvoiceId = String((await exec('logistics', { type: 'fulfillment.documents.issue', payload: { id: ci2Id } })).receipt.result.invoiceId);
    await exec('finance', { type: 'finance.receivable.confirm', payload: { invoiceId: exportInvoiceId } });

    const plFileId = await uploadFile('logistics', 'pl-2609-02.pdf', 'pl-doc-v2');
    const plDocId = String(
      (
        await exec('logistics', {
          type: 'fulfillment.documents.save',
          payload: {
            shipmentId: shared.exportShipmentId,
            orderId: shared.exportOrderId,
            type: 'PL',
            number: 'PL-SL-2609-02',
            title: '星河纺服装箱单正式版',
            dueDate: '',
            content: 'CTN01-CTN09 + 1-1 + 1-2',
            fileIds: [plFileId],
          },
        })
      ).receipt.result.id,
    );
    await exec('logistics', { type: 'fulfillment.documents.issue', payload: { id: plDocId } });

    // 出运样放行（shipping sample + QC pass）
    const shipSampleSource = {
      kind: 'orderLine' as const,
      orderId: shared.exportOrderId,
      lineId: shared.exportLine1Id,
      productionId: shared.garmentBranch1Id,
    };
    const shipSampleId = String(
      (
        await exec('sales-a', {
          type: 'fulfillment.samples.create',
          payload: {
            name: '大衣首柜大货出运样',
            category: '成衣',
            form: '出运样',
            quantity: 1,
            unit: '件',
            size: 'M',
            color: '深海蓝',
            location: '样品室-A03',
            source: shipSampleSource,
            role: 'shipping',
            shipmentId: shared.exportShipmentId,
            fileIds: [],
            note: '首柜 200 件出运留样',
          },
        })
      ).receipt.result.id,
    );
    const shipSampleQcId = String(
      (
        await exec('sales-a', {
          type: 'fulfillment.qc.request',
          payload: {
            source: shipSampleSource,
            sampleId: shipSampleId,
            domain: 'garment',
            kind: 'sample',
            factory: '晨曦制衣厂',
            location: '苏州',
            contact: '陈厂长',
            due: '2026-09-20',
          },
        })
      ).receipt.result.id,
    );
    await exec('qc', { type: 'fulfillment.qc.claim', payload: { id: shipSampleQcId, domain: 'garment' } });
    await exec('qc', {
      type: 'fulfillment.qc.report',
      payload: {
        id: shipSampleQcId,
        domain: 'garment',
        location: '苏州',
        result: 'pass',
        report: 'SHIP-SAMPLE-PASS',
        opinion: '大货出运样合格放行',
        measurements: [],
        fileIds: [],
        reviewedAt: simNow,
      },
    });
    await exec('sales-a', { type: 'fulfillment.qc.confirm', payload: { id: shipSampleQcId, result: 'approved', note: '客户确认出运样' } });
    await exec('sales-a', { type: 'fulfillment.qc.continue', payload: { id: shipSampleQcId, note: '放行出运' } });

    // 后勤单据准备就绪 → 业务登记对客发送 CI/PL → 物流报关放行并离港
    await exec('logistics', { type: 'fulfillment.shipments.ready', payload: { id: shared.exportShipmentId } });
    await exec('sales-a', {
      type: 'fulfillment.shipments.sent',
      payload: {
        id: shared.exportShipmentId,
        at: '2026-09-20T03:00:00.000Z',
        channel: 'email',
        recipient: 'ops@nordicloom.test',
        evidence: '已发正式 CI/PL 至 Nordic Loom',
      },
    });

    shared.exportCustomsId = String(
      (
        await exec('logistics', {
          type: 'fulfillment.customs.save',
          payload: {
            shipmentId: shared.exportShipmentId,
            status: 'cleared',
            channel: 'general',
            declarationNo: '2201202640400001',
            broker: '蓝海国际货代',
            hsCode: '6201400090',
            origin: '中国',
            tradeMode: 'FOB',
            declaredAt: '2026-09-20',
            clearedAt: '2026-09-20',
            evidence: '海关放行通知书 2201202640400001',
            fileIds: [],
            note: '',
          },
        })
      ).receipt.result.id,
    );
    await exec('logistics', {
      type: 'fulfillment.shipments.depart',
      payload: {
        id: shared.exportShipmentId,
        at: '2026-09-20T04:00:00.000Z',
        evidence: '海运提单 COSU40409988',
        fileIds: [],
      },
    });
    expect(liveState().fulfillment.shipments.find(s => s.id === shared.exportShipmentId)!.state).toBe('departed');

    // 3. 9 月份建立供应商预付抵扣结算（ST-2609）与工厂索赔扣款（DD-2609），为 9 月结账后 10 月跨月冲回做真账铺垫
    simNow = '2026-09-21T04:00:00.000Z';
    // 3a. 为成衣加工合同 1（300 件 × 200 CNY = 60,000 CNY）登记预付付款计划 + 预付申请（首笔 ≤5万，周明轩 + 沈星河双级签）+ 财务付 10,000 CNY 预付款
    const prePlanId = String(
      (
        await exec('finance', {
          type: 'payable.plan.register',
          payload: {
            purchaseId: shared.garmentCmtPo1Id,
            stage: 'prepayment',
            amount: 10000,
            trigger: '加工合同回签后支付首笔定金',
            basis: '晨曦制衣加工合同付款条款',
            due: '2026-09-25',
            note: '合同定金',
          },
        })
      ).receipt.result.id,
    );
    const preReqId = String(
      (
        await exec('sales-a', {
          type: 'payable.request.submit',
          payload: {
            purpose: 'prepayment',
            planId: prePlanId,
            amount: 10000,
            reason: '晨曦制衣加工合同首笔预付',
            fileIds: [],
          },
        })
      ).receipt.result.id,
    );
    // 多级审批（pay_lt5 + pay_new_supplier，由不同人签：dept-head-a 签一级，gm 签二级，均须手写签字）
    await exec(
      'dept-head-a',
      { type: 'payable.request.decide', payload: { id: preReqId, decision: 'approved', note: '主管批准预付' } },
      { signature: TEST_SIGNATURE },
    );
    await exec(
      'gm',
      { type: 'payable.request.decide', payload: { id: preReqId, decision: 'approved', note: '总经理批准新供应商首笔预付' } },
      { signature: TEST_SIGNATURE },
    );
    await exec('finance', {
      type: 'payable.payment.register',
      payload: {
        requestId: preReqId,
        date: '2026-09-21',
        amount: 10000,
        reference: 'BANK-PRE-260921',
        accountId: shared.cnyAccountId,
      },
    });

    // 3b. 提交并由财务在 9 月确认预付抵扣结算（ST-2609，抵扣预付 5,000 CNY，不关联合同票据以保留 10 月可合法冲回状态）
    const cmt1ReceiptId = liveState().fulfillment.receipts.find(r => r.purchaseId === shared.garmentCmtPo1Id)!.id;
    shared.sepSettlementId = String(
      (
        await exec('sales-a', {
          type: 'payable.settlement.submit',
          payload: { purchaseId: shared.garmentCmtPo1Id, receiptIds: [cmt1ReceiptId], final: false },
        })
      ).receipt.result.id,
    );
    await exec(
      'finance',
      {
        type: 'payable.settlement.confirm',
        payload: {
          id: shared.sepSettlementId,
          prepaymentApplied: 5000,
          adjustReason: '首期先抵扣 5000 元预付款',
          note: '9 月确认预付抵扣结算',
        },
      },
      { signature: TEST_SIGNATURE },
    );

    // 3c. 为成衣加工合同 2 登记供应商 13% 增值税专票（同时用于出口退税和 9 月工厂追偿扣款 DD-2609）
    //     先收货 200 件并登记专票 45,200 CNY（含税 5,200 CNY） -> 同时为合同 1 的另一批或合同 2 准备退税专票
    await exec('sales-a', {
      type: 'fulfillment.procurement.receive',
      payload: { id: shared.garmentCmtPo2Id, quantity: 200, rejected: 0, destination: 'supplier', location: '晨曦制衣成品库', date: '2026-09-21', evidence: '短夹克点收 200 件', fileIds: [] },
    });
    const cmt2ReceiptId = liveState().fulfillment.receipts.find(r => r.purchaseId === shared.garmentCmtPo2Id)!.id;
    const cmt2StId = String(
      (
        await exec('sales-a', {
          type: 'payable.settlement.submit',
          payload: { purchaseId: shared.garmentCmtPo2Id, receiptIds: [cmt2ReceiptId], final: true },
        })
      ).receipt.result.id,
    );
    await exec(
      'finance',
      {
        type: 'payable.settlement.confirm',
        payload: { id: cmt2StId, prepaymentApplied: 0, note: '确认短夹克加工结算' },
      },
      { signature: TEST_SIGNATURE },
    );
    const vatScanFileId = await uploadFile('finance', 'vat-special-cmt2.pdf', 'vat-invoice-scan');
    const cmt2BillId = String(
      (
        await exec('finance', {
          type: 'payable.bill.register',
          payload: {
            supplierId: shared.supGarmentId,
            invoiceNo: 'VAT-CX-260921',
            invoiceDate: '2026-09-21',
            currency: 'CNY',
            amount: 40000,
            taxAmount: 4601.77,
            taxRate: '13%',
            due: '2026-10-21',
            dueBasis: '月结30天',
            lines: [{ purchaseId: shared.garmentCmtPo2Id, settlementId: cmt2StId, amount: 40000 }],
            fileIds: [vatScanFileId],
            note: '晨曦制衣加工专票',
          },
        })
      ).receipt.result.id,
    );

    // 3d. 9 月登记客户索赔（同时发起对晨曦制衣的工厂追偿扣款 DD-2609 = 1,200 CNY）+ 执行 40 件实物退货（用于出口退税净量扣减！）
    simNow = '2026-09-22T04:00:00.000Z';
    const exportClaimId = String(
      (
        await exec('sales-a', {
          type: 'platform.claim.create',
          payload: {
            orderId: shared.exportOrderId,
            invoiceId: exportInvoiceId,
            problem: '北欧首柜 40 件大衣内衬局部起皱需退货退款，并向晨曦制衣追偿 1,200 元',
            fileIds: [shared.evidenceFileId],
          },
        })
      ).receipt.result.id,
    );
    // 提交 40 件 ReturnRefund 实物退货处置（200 件发运 - 40 件实物退货 = 160 件净出口 = 80%！）
    const expRetDispId = String(
      (
        await exec('sales-a', {
          type: 'platform.claim.disposition',
          payload: {
            claimId: exportClaimId,
            kind: 'ReturnRefund',
            amount: 3120, // 40 * 78 USD
            quantity: 40,
            unit: '件',
            sourceLineId: shared.exportLine1Id,
            sourceProductionId: shared.garmentBranch1Id,
            returnDisposition: 'Scrap',
            basis: '40 件内衬瑕疵退货报废并出具贷项',
            fileIds: [shared.evidenceFileId],
          },
        })
      ).receipt.result.id,
    );
    await exec('sales-a', { type: 'platform.claim.submit', payload: { id: expRetDispId } });
    // 索赔总领导路由至「领导」（SYSTEM_ROLE_IDS.ADMIN = admin）
    const expClaimReviewer = liveState().platform.claims.find(c => c.id === exportClaimId)!.dispositions.find(d => d.id === expRetDispId)!.reviewerId!;
    expect(expClaimReviewer).toBe('admin');
    await exec(expClaimReviewer, { type: 'platform.claim.decide', payload: { id: expRetDispId, decision: 'approved', note: '批准出口 40 件实物退货退款' } });
    const expRetExec = await exec('sales-a', { type: 'platform.claim.execute', payload: { id: expRetDispId, warehouseId: shared.whShId } });
    expect(expRetExec.receipt.result.creditId).toBeTruthy();
    expect(expRetExec.receipt.result.goodsId).toBeTruthy();
    await exec('logistics', {
      type: 'fulfillment.claimInventory.receive',
      payload: {
        goodsId: String(expRetExec.receipt.result.goodsId),
        quantity: 40,
        unit: '件',
        warehouseId: shared.whShId,
        location: '退货隔离区-R1',
        batchNumber: 'SL-EXP-RET-01',
        ownership: 'Owned',
        ownershipDate: '2026-09-22',
        ownershipEvidence: '客户退货交接确认',
        receivedAt: '2026-09-22',
        basis: '40 件退货点收入隔离库',
        fileIds: [shared.evidenceFileId],
      },
    });

    // 同步推进工厂追偿至 Agreed（扣货款 1,200 CNY），财务 9 月登记索赔扣款 DD-2609
    const recoveryId = String(
      (
        await exec('sales-a', {
          type: 'platform.claim.recovery.open',
          payload: {
            claimId: exportClaimId,
            supplierId: shared.supGarmentId,
            currency: 'CNY',
            requested: 1200,
            basis: '40 件返工及退货责任分摊',
          },
        })
      ).receipt.result.id,
    );
    await exec('sales-a', {
      type: 'platform.claim.recovery.agree',
      payload: {
        id: recoveryId,
        agreed: 1200,
        method: 'deduction',
        note: '晨曦制衣同意从货款扣减 1,200 元',
      },
    });
    shared.sepDeductionId = String(
      (
        await exec('finance', {
          type: 'payable.deduction.register',
          payload: {
            recoveryId,
            billId: cmt2BillId,
            amount: 1200,
            reference: 'DD-NOTICE-260922',
            note: '9 月索赔扣款抵应付',
          },
        })
      ).receipt.result.id,
    );
    const sepDedCode = liveState().payables!.deductions!.find(d => d.id === shared.sepDeductionId)!.code;
    const sepStCode = liveState().payables!.settlements!.find(s => s.id === shared.sepSettlementId)!.code;

    // 4. 9 月底完成内销成品面料直采单（星纬服饰 1,000m @ 120 CNY）采购入库、发货离港与内销专票开具
    simNow = '2026-09-24T04:00:00.000Z';
    shared.domesticPoId = String(
      (
        await exec('sales-b', {
          type: 'fulfillment.procurement.save',
          payload: {
            orderId: shared.domesticOrderId,
            lineId: shared.domesticLineId,
            kind: 'material',
            materialKind: 'fabric', // 成品面料直采，不建 MistProduction！
            supplierId: shared.supWeaverId,
            description: '星河精纺成品斜纹呢直采 1000 米',
            quantity: 1000,
            unit: '米',
            price: 92,
            currency: 'CNY',
            due: '2026-09-24',
            terms: '月结30天',
            destination: '星河上海主仓',
            note: '',
            fileIds: [],
          },
        })
      ).receipt.result.id,
    );
    await exec('sales-b', { type: 'fulfillment.procurement.submit', payload: { id: shared.domesticPoId } });
    await exec(
      'dept-head-b',
      { type: 'fulfillment.procurement.decide', payload: { id: shared.domesticPoId, decision: 'approved', note: '批准内销成品面料直采' } },
      { signature: TEST_SIGNATURE },
    );
    await exec('sales-b', { type: 'fulfillment.procurement.send', payload: { id: shared.domesticPoId, at: simNow, evidence: '发出直采合同', fileIds: [] } });
    await exec('sales-b', { type: 'fulfillment.procurement.confirm', payload: { id: shared.domesticPoId, at: simNow, confirmedDue: '2026-09-24', evidence: '青禾织造回签', fileIds: [] } });
    await exec('sales-b', {
      type: 'fulfillment.procurement.receive',
      payload: {
        id: shared.domesticPoId,
        quantity: 1000,
        rejected: 0,
        destination: 'warehouse',
        warehouseId: shared.whShId,
        location: 'C-01',
        date: '2026-09-24',
        evidence: '成品面料 1000 米验收入上海主仓',
        fileIds: [],
      },
    });
    expect(liveState().productions.some(p => p.orderId === shared.domesticOrderId)).toBe(false);

    await handoffOrder('sales-b', shared.domesticOrderId, '内销成品面料直采单核对完毕交接物流');
    await exec('sales-b', {
      type: 'fulfillment.shipments.sourceTerms',
      payload: {
        orderId: shared.domesticOrderId,
        consignee: '星纬服饰松江收货仓',
        consigneePerShipment: true,
        partialAllowed: true,
        mode: 'sea',
        confirmedAt: '2026-09-24',
        evidence: '内销分批物流确认',
      },
    });
    const domShipId = String(
      (
        await exec('sales-b', {
          type: 'fulfillment.shipments.save',
          payload: {
            consignee: '星纬服饰松江收货仓',
            mode: 'sea',
            portOfLoading: '',
            portOfDischarge: '',
            incoterm: '',
            plannedDate: '2026-09-24',
            booking: 'TRUCK-SH-0924',
            lines: [{ orderId: shared.domesticOrderId, lineId: shared.domesticLineId, quantity: 1000, factoryConfirmedAt: '2026-09-24' }],
            note: '内销直采面料 1000 米发运',
            fileIds: [],
          },
        })
      ).receipt.result.id,
    );
    await exec('logistics', {
      type: 'fulfillment.shipments.pack',
      payload: {
        id: domShipId,
        lines: [{ lineId: shared.domesticLineId, carton: 'ROLL-01-20', quantity: 1000, netWeight: 400, grossWeight: 420, volume: 2.5, note: '内销直采 20 卷' }],
      },
    });
    await exec('logistics', { type: 'fulfillment.shipments.ready', payload: { id: domShipId } });
    await exec('logistics', {
      type: 'fulfillment.shipments.depart',
      payload: { id: domShipId, at: '2026-09-24T04:00:00.000Z', evidence: '内销签收单 XW-0924', fileIds: [] },
    });
    // 开具并确认内销增值税专票（120,000 CNY，13% 税率）
    const domInvoiceId = String(
      (
        await exec('finance', {
          type: 'finance.domesticInvoice.issue',
          payload: {
            orderId: shared.domesticOrderId,
            shipmentId: domShipId,
            amount: 120000,
            vatRate: 13,
            due: '2026-10-24',
            issuedAt: '2026-09-24',
          },
        })
      ).receipt.result.invoiceId,
    );
    await exec('finance', { type: 'finance.receivable.confirm', payload: { invoiceId: domInvoiceId } });

    // --- B. 进入 10 月（2026-10-08）：9 月结账 + 10 月合法跨月冲回 + 退税扣减 + 退货索赔 + BigInt 跨币种核销 + 6601/6603 费用转应付 ---
    simNow = '2026-10-08T04:00:00.000Z';

    // 登记 2026-10 记账汇率（USD = 7.245）
    await exec('finance', {
      type: 'fxrate.period.save',
      payload: { month: '2026-10', currency: 'USD', rate: '7.245', source: '央行 10 月中间价' },
    });

    // 5. 财务正式对 2026-09 月结账！
    await exec('finance', {
      type: 'finance.period.close',
      payload: { month: '2026-09', note: '9 月银企对账与总账核对一致，正式结账' },
    });
    // 结账红线验证：不能再倒填 9 月财务流水
    await expect(
      exec('finance', {
        type: 'finance.importReceipts',
        payload: {
          accountId: shared.usdAccountId,
          receipts: [{ date: '2026-09-25', payer: 'Nordic Loom AB', amount: 100, currency: 'USD', ref: 'BACKDATED-SEP-FAIL' }],
        },
      }),
    ).rejects.toThrow(/已结账|结账/);

    // 6. 10 月开放期内无需反结账，合法跨月冲回 9 月供应商扣款 DD-2609 与预付抵扣结算 ST-2609！
    simNow = '2026-10-09T04:00:00.000Z';
    await exec('finance', {
      type: 'payable.deduction.reverse',
      payload: { id: shared.sepDeductionId, reason: '晨曦制衣改以现汇赔付，跨月冲回原货款扣款' },
    });
    simNow = '2026-10-10T04:00:00.000Z';
    await exec('finance', {
      type: 'payable.settlement.reverse',
      payload: { id: shared.sepSettlementId, reason: '双方重核首期抵扣比例，跨月冲回 9 月预付结算' },
    });

    // 7. 内销成品面料直采单离港开票后完整走通 ReturnRefund 实物退货索赔（50 米 = 6,000 CNY -> 贷项 -> 退货入库 -> 现金退款 -> 报废 -> 结案）
    simNow = '2026-10-11T04:00:00.000Z';
    const domEvidenceFileId = await uploadFile('sales-b', 'xingwei-claim-proof.pdf', 'domestic-claim-evidence-pdf');
    const domClaimId = String(
      (
        await exec('sales-b', {
          type: 'platform.claim.create',
          payload: {
            orderId: shared.domesticOrderId,
            invoiceId: domInvoiceId,
            problem: '内销直采精纺面料局部 50 米色差退货退款',
            fileIds: [domEvidenceFileId],
          },
        })
      ).receipt.result.id,
    );
    const domDispId = String(
      (
        await exec('sales-b', {
          type: 'platform.claim.disposition',
          payload: {
            claimId: domClaimId,
            kind: 'ReturnRefund',
            amount: 6000,
            quantity: 50,
            unit: '米',
            sourceLineId: shared.domesticLineId,
            sourceProductionId: '', // 直采成品面料无外发生产分支！
            returnDisposition: 'Scrap',
            basis: '内销成品面料直采 50 米色差退货退款并报废',
            fileIds: [domEvidenceFileId],
          },
        })
      ).receipt.result.id,
    );
    await exec('sales-b', { type: 'platform.claim.submit', payload: { id: domDispId } });
    const domClaimReviewer = liveState().platform.claims.find(c => c.id === domClaimId)!.dispositions.find(d => d.id === domDispId)!.reviewerId!;
    expect(domClaimReviewer).toBe('admin');
    await exec(domClaimReviewer, { type: 'platform.claim.decide', payload: { id: domDispId, decision: 'approved', note: '批准内销直采退货退款' } });
    const domExec = await exec('sales-b', {
      type: 'platform.claim.execute',
      payload: { id: domDispId, warehouseId: shared.whShId },
    });
    const domCreditId = String(domExec.receipt.result.creditId);
    const domGoodsId = String(domExec.receipt.result.goodsId);
    expect(domCreditId).toBeTruthy();
    expect(domGoodsId).toBeTruthy();

    const domRec = await exec('logistics', {
      type: 'fulfillment.claimInventory.receive',
      payload: {
        goodsId: domGoodsId,
        quantity: 50,
        unit: '米',
        warehouseId: shared.whShId,
        location: '退货隔离区-D1',
        batchNumber: 'SL-DOM-RET-01',
        ownership: 'Owned',
        ownershipDate: '2026-10-11',
        ownershipEvidence: '星纬服饰退货验收单',
        receivedAt: '2026-10-11',
        basis: '逐卷验收入隔离库',
        fileIds: [domEvidenceFileId],
      },
    });
    await exec('finance', {
      type: 'platform.credit.refund',
      payload: {
        creditId: domCreditId,
        amount: 6000,
        date: '2026-10-11',
        reference: 'BANK-DOM-REFUND-1011',
        accountId: shared.cnyAccountId,
      },
    });
    expect(platformCreditRemaining(liveState(), domCreditId)).toBe(0);
    await exec('logistics', {
      type: 'fulfillment.claimInventory.scrap',
      payload: {
        goodsId: domGoodsId,
        receivedEventId: String(domRec.receipt.result.receivedEventId),
        basis: '品控确认色差布无法翻修，批准报废',
        fileIds: [domEvidenceFileId],
      },
    });
    await exec('sales-b', { type: 'platform.claim.close', payload: { id: domClaimId } });
    expect(liveState().platform.claims.find(c => c.id === domClaimId)!.state).toBe('Closed');

    // 8. 出口退税精确扣减售后实物退货净出口量（出口发运 200 件 - 40 件 ReturnRefund = 160 件净出口 = 80%）
    simNow = '2026-10-12T04:00:00.000Z';
    // 登记成衣加工合同 1 的 10 月结算与进项专票（含税 67,800 CNY = 60,000 计税基础 + 7,800 进项税，对应 300 件合同量）
    // 出口本票出运 200 件、已发生 40 件实物退货 -> 净出口 160 件 / 300 件 = 8/15 -> 计税基础 32,000.00 CNY，退税额 4,160.00 CNY！
    const cmt1StOctId = String(
      (
        await exec('sales-a', {
          type: 'payable.settlement.submit',
          payload: { purchaseId: shared.garmentCmtPo1Id, receiptIds: [cmt1ReceiptId], final: true },
        })
      ).receipt.result.id,
    );
    await exec(
      'finance',
      {
        type: 'payable.settlement.confirm',
        payload: {
          id: cmt1StOctId,
          prepaymentApplied: 0,
          adjustReason: '本笔 10 月加工最终结算专票全额入账申报出口退税，原预付款留待后续对冲',
          note: '10 月确认大衣加工最终结算',
        },
      },
      { signature: TEST_SIGNATURE },
    );
    shared.exportVatBillId = String(
      (
        await exec('finance', {
          type: 'payable.bill.register',
          payload: {
            invoiceType: 'vat-special',
            supplierId: shared.supGarmentId,
            invoiceNo: 'VAT-CX-EXPORT-1012',
            invoiceDate: '2026-10-12',
            currency: 'CNY',
            amount: 67800,
            taxAmount: 7800,
            taxRate: '13%',
            due: '2026-11-12',
            dueBasis: '月结30天',
            lines: [{ purchaseId: shared.garmentCmtPo1Id, settlementId: cmt1StOctId, amount: 67800 }],
            fileIds: [vatScanFileId],
            note: '出口大衣进项专票（对应 300 件合同）',
          },
        })
      ).receipt.result.id,
    );
    await exec('finance', {
      type: 'rebate.rate.save',
      payload: { hsCode: '6201400090', rate: '13', effectiveFrom: '2026-01-01', basis: '财政部出口退税率表 13%' },
    });

    const expShipment = liveState().fulfillment.shipments.find(s => s.id === shared.exportShipmentId)!;
    const expCustoms = liveState().fulfillment.customs.find(c => c.id === shared.exportCustomsId)!;
    const expVatBill = liveState().payables!.bills.find(b => b.id === shared.exportVatBillId)!;
    expect(shipmentPhysicalReturnQty(liveState(), expShipment.id, shared.exportLine1Id)).toEqual({ returned: 40, unattributed: false });
    expect(netShipmentLineQty(liveState(), expShipment, shared.exportLine1Id)).toBe(160);

    const planRebate = rebatePlan(liveState(), expCustoms, '2026-10-12', [expVatBill]);
    expect(planRebate.blockers).toEqual([]);
    expect(planRebate.returnedQuantity).toBe(40);
    // 160 / 300 * 60,000.00 = 32,000.00 CNY (3,200,000 分)；13% 退税 = 4,160.00 CNY (416,000 分)
    expect(planRebate.taxable).toBe(3200000);
    expect(planRebate.rebate).toBe(416000);

    const rebateId = String(
      (
        await exec('finance', {
          type: 'rebate.claim.file',
          payload: {
            customsId: expCustoms.id,
            billIds: [expVatBill.id],
            filedAt: '2026-10-12',
            batchRef: 'REB-SL-2610-01',
            fileIds: [vatScanFileId],
          },
        })
      ).receipt.result.id,
    );
    const filedRebate = readRebate(liveState()).claims.find(c => c.id === rebateId)!;
    expect(filedRebate).toMatchObject({ taxable: 32000, expected: 4160 });
    expect(filedRebate.lines[0]).toMatchObject({ allocatedQuantity: 160, totalQuantity: 300, returnedQuantity: 40 });
    expect(liveState().events[0].text).toContain('已扣减售后实物退货 40');

    // 9. 多币种 BigInt 核销：72.09 CNY / 7.12 = 精确半入 10.13 USD（10.12 USD 收款拦截，10.13 USD 收款精确核清归零）
    simNow = '2026-10-13T04:00:00.000Z';
    expect(toReceiptMinor(7209, '7.12')).toBe(1013);
    expect(maxInvoiceMinorForReceipt(1012, '7.12')).toBe(7205);

    await exec('finance', {
      type: 'finance.importReceipts',
      payload: {
        accountId: shared.usdAccountId,
        receipts: [{ date: '2026-10-13', payer: '星纬服饰（上海）有限公司', amount: 10.12, currency: 'USD', ref: 'FX-TEST-1012' }],
      },
    });
    const usdReceiptShortId = liveState().receipts.find(r => r.ref === 'FX-TEST-1012')!.id;
    await expect(
      exec('finance', {
        type: 'finance.reconcile',
        payload: {
          receiptId: usdReceiptShortId,
          lines: [{ invoiceId: domInvoiceId, amount: 72.09, rate: '7.12' }],
          rateBasis: '银行结汇牌价 7.12',
        },
      }),
    ).rejects.toThrow('超出可分配余额');

    await exec('finance', {
      type: 'finance.importReceipts',
      payload: {
        accountId: shared.usdAccountId,
        receipts: [{ date: '2026-10-13', payer: '星纬服饰（上海）有限公司', amount: 10.13, currency: 'USD', ref: 'FX-TEST-1013' }],
      },
    });
    const usdReceiptExactId = liveState().receipts.find(r => r.ref === 'FX-TEST-1013')!.id;
    await exec('finance', {
      type: 'finance.reconcile',
      payload: {
        receiptId: usdReceiptExactId,
        lines: [{ invoiceId: domInvoiceId, amount: 72.09, rate: '7.12' }],
        rateBasis: '银行结汇牌价 7.12',
      },
    });
    expect(liveState().receipts.find(r => r.id === usdReceiptExactId)!.remaining).toBe(0);
    expect(liveState().allocations.find(a => a.receiptId === usdReceiptExactId)!.receiptAmount).toBe(10.13);

    // 10. 登记运费与银行手续费并转应付票据（cost.expense.payable），导出凭证精确落入 6601 销售费用 / 6603 财务费用（0 落入 1405）
    simNow = '2026-10-14T04:00:00.000Z';
    const freightExpId = String(
      (
        await exec('finance', {
          type: 'cost.expense.register',
          payload: {
            category: 'freight',
            vendor: '蓝海国际货代',
            ref: 'FRT-SL-1014',
            date: '2026-10-14',
            currency: 'CNY',
            amount: 1060,
            scope: 'orders',
            orderIds: [shared.exportOrderId],
            basis: 'equal',
          },
        })
      ).receipt.result.id,
    );
    const freightBillId = String(
      (
        await exec('finance', {
          type: 'cost.expense.payable',
          payload: { id: freightExpId, supplierId: shared.supForwarderId, due: '2026-11-14', taxAmount: 60 },
        })
      ).receipt.result.id,
    );
    const bankExpId = String(
      (
        await exec('finance', {
          type: 'cost.expense.register',
          payload: {
            category: 'bank',
            vendor: '蓝海国际货代',
            ref: 'BANK-SL-1014',
            date: '2026-10-14',
            currency: 'CNY',
            amount: 350,
            scope: 'orders',
            orderIds: [shared.exportOrderId],
            basis: 'equal',
          },
        })
      ).receipt.result.id,
    );
    const bankBillId = String(
      (
        await exec('finance', {
          type: 'cost.expense.payable',
          payload: { id: bankExpId, supplierId: shared.supForwarderId, due: '2026-11-14' },
        })
      ).receipt.result.id,
    );

    const freightBillCode = liveState().payables!.bills.find(b => b.id === freightBillId)!.code;
    const bankBillCode = liveState().payables!.bills.find(b => b.id === bankBillId)!.code;

    // 11. 导出 2026-09 与 2026-10 全部会计凭证：核验 6601/6603、跨月对称冲回，且每一张凭证严格 debitMinor === creditMinor！
    const sepVouchers = monthlyVouchers(liveState(), '2026-09');
    const octVouchers = monthlyVouchers(liveState(), '2026-10');
    assertEveryVoucherBalancedBigInt(sepVouchers);
    assertEveryVoucherBalancedBigInt(octVouchers);

    // 11a. 费用转应付精确科目校验（0 落入 1405 库存商品）
    expect(octVouchers.filter(l => l.source === freightBillCode).map(l => [l.account, l.accountName, l.debit, l.credit])).toEqual([
      [ACCOUNTS.sellingExpense[0], ACCOUNTS.sellingExpense[1], 1000, null],
      [ACCOUNTS.inputVat[0], ACCOUNTS.inputVat[1], 60, null],
      [ACCOUNTS.payable[0], ACCOUNTS.payable[1], null, 1060],
    ]);
    expect(octVouchers.filter(l => l.source === bankBillCode).map(l => [l.account, l.accountName, l.debit, l.credit])).toEqual([
      [ACCOUNTS.fee[0], ACCOUNTS.fee[1], 350, null],
      [ACCOUNTS.payable[0], ACCOUNTS.payable[1], null, 350],
    ]);
    const expCodes = new Set([freightBillCode, bankBillCode]);
    expect(octVouchers.some(l => expCodes.has(l.source) && l.account === ACCOUNTS.inventoryGoods[0])).toBe(false);

    // 11b. 9 月保留正向索赔扣款与预付抵扣，10 月产出对称反向分录且跨两月净发生额严格归零
    expect(sepVouchers.filter(l => l.source === sepDedCode).map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.payable[0], 1200, null],
      [ACCOUNTS.cogs[0], null, 1200],
    ]);
    expect(octVouchers.filter(l => l.source === sepDedCode).map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.cogs[0], 1200, null],
      [ACCOUNTS.payable[0], null, 1200],
    ]);
    expect(sepVouchers.filter(l => l.source === sepStCode).map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.payable[0], 5000, null],
      [ACCOUNTS.prepayment[0], null, 5000],
    ]);
    expect(octVouchers.filter(l => l.source === sepStCode).map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.prepayment[0], 5000, null],
      [ACCOUNTS.payable[0], null, 5000],
    ]);
  });

  // =========================================================================
  // 剧本五 · 组织调岗隔离与审批人离职接替防死锁
  // =========================================================================
  it('剧本五 · 组织调岗隔离与审批人离职接替防死锁', async () => {
    simNow = '2026-10-18T04:00:00.000Z';

    // --- A. 组织调岗隔离：sales-a 从成衣一部（dept-a）调至面料二部（dept-b） ---
    // 1. 调岗前：原部门主管 dept-head-a 可见 sales-a 的外贸成衣订单，dept-head-b 不可见
    const beforeHeadA = await repo.get(actorRef('dept-head-a'), workspaceId);
    const beforeHeadB = await repo.get(actorRef('dept-head-b'), workspaceId);
    expect(beforeHeadA.state.orders.some(o => o.id === shared.exportOrderId)).toBe(true);
    expect(beforeHeadB.state.orders.some(o => o.id === shared.exportOrderId)).toBe(false);

    // 2. 通过真实人事调岗服务执行调岗（同时解除原一部小组关系并加入二部小组）
    const empService = createCompanyEmploymentService(db as any, COMPANY_ID, 'gm', { canAssignJobs: true });
    await empService.recordEmploymentEvent('gm', {
      userId: 'sales-a',
      type: 'Transfer',
      effectiveDate: '2026-10-18',
      fromDeptId: 'dept-a',
      toDeptId: 'dept-b',
      reason: '业务线扩张跨部调岗',
    });
    // 断言真实 recordEmploymentEvent 已自动移出原部门小组 team-a1，再加入新部门小组 team-b1
    const oldTm = db.orgTeamMembers.find(tm => tm.userId === 'sales-a' && tm.teamId === 'team-a1')!;
    expect(oldTm.leftAt).not.toBeNull();
    db.orgTeamMembers.push({ id: 'tm-sales-a-b1', teamId: 'team-b1', userId: 'sales-a', leftAt: null });

    expect(db.orgUserRoles.find(ur => ur.userId === 'sales-a')?.departmentId).toBe('dept-b');
    expect(db.orgUsers.find(u => u.id === 'sales-a')?.primaryDeptId).toBe('dept-b');

    // 3. sales-a 在新部门（dept-b）开展新业务（创建新订单 + 新报价）
    const newDeptOrderId = String(
      (
        await exec('sales-a', {
          type: 'order.create',
          payload: {
            type: 'garment',
            customerId: shared.customerNordicId,
            season: 'SS27',
            currency: 'USD',
            due: '2026-12-20',
            ownerId: 'sales-a',
            governance: {
              kind: 'external',
              poNumber: 'NL-PO-2027-DEPTB',
              confirmationFileIds: [shared.poPdfFileId],
              internalPurpose: '',
              receiver: '',
              quantityBasis: 'total',
              quantityBasisNote: '按总件数核验',
              paymentMethod: 'OA',
              depositPercent: null,
              preShipmentPercent: null,
              paymentNote: 'OA 30天',
              incoterm: 'FOB',
              deliveryPlace: '上海',
            },
            lines: [
              { name: '星河春季风衣（二部新单）', style: 'SL-TRENCH-2701', img: 'coat', qty: 120, unit: '件', price: 95, fulfillmentMode: 'cmt', cmtIncludedItems: [] },
            ],
          },
        })
      ).receipt.result.orderId,
    );

    // 4. 刻意测试历史残留 primaryDeptId='dept-a' 边界：即便残留旧主部门，原部门主管仍 0 读且 0 写！
    db.orgUsers.find(u => u.id === 'sales-a')!.primaryDeptId = 'dept-a';
    const scopeHeadA = await companyDataScope(db as any, { companyId: COMPANY_ID, state: liveState() }, await loadActor('dept-head-a'));
    expect(scopeHeadA?.userIds).not.toContain('sales-a');

    // 读隔离：原部门主管 dept-head-a 经真实 repo.get 立即 0 可见 sales-a 的新部门业务
    const afterHeadA = await repo.get(actorRef('dept-head-a'), workspaceId);
    expect(afterHeadA.state.orders.some(o => o.id === newDeptOrderId)).toBe(false);
    expect(afterHeadA.state.orders.some(o => o.ownerId === 'sales-a')).toBe(false);

    // 写隔离：原部门主管 dept-head-a 企图写入/提交 sales-a 的新部门订单必须被 403/404 前置拦截，版本号 0 变化
    const revBeforeTamper = liveRevision();
    let tamperErr: any;
    try {
      await exec('dept-head-a', {
        type: 'order.governance.submit',
        payload: { orderId: newDeptOrderId },
      });
    } catch (err) {
      tamperErr = err;
    }
    expect(tamperErr).toBeDefined();
    expect([403, 404]).toContain(tamperErr.status);
    expect(liveRevision()).toBe(revBeforeTamper);

    // 新部门主管 dept-head-b 立即获得完整读与写权限（可更新该新单治理备注草稿）
    const afterHeadB = await repo.get(actorRef('dept-head-b'), workspaceId);
    expect(afterHeadB.state.orders.some(o => o.id === newDeptOrderId)).toBe(true);
    await exec('dept-head-b', {
      type: 'order.governance.saveDraft',
      payload: {
        orderId: newDeptOrderId,
        input: {
          kind: 'external',
          poNumber: 'NL-PO-2027-DEPTB',
          confirmationFileIds: [shared.poPdfFileId],
          internalPurpose: '',
          receiver: '',
          quantityBasis: 'total',
          quantityBasisNote: '二部主管复核按总件数核验',
          paymentMethod: 'OA',
          depositPercent: null,
          preShipmentPercent: null,
          paymentNote: 'OA 30天',
          incoterm: 'FOB',
          deliveryPlace: '上海',
        },
      },
    });
    expect(liveState().orders.find(o => o.id === newDeptOrderId)?.governance?.contract?.quantityBasisNote).toBe('二部主管复核按总件数核验');
    // 还原 primaryDeptId = 'dept-b'
    db.orgUsers.find(u => u.id === 'sales-a')!.primaryDeptId = 'dept-b';

    // --- B. 审批人全员失活/离职接替防死锁（含严禁申请人自审） ---
    // 1. sales-a 提交两项无撤回待审单据：订单主单审批（带手写签字要求）与报价偏差审批
    const mainSubmit = await exec('sales-a', { type: 'order.governance.submit', payload: { orderId: newDeptOrderId } });
    const mainReviewId = String(mainSubmit.receipt.result.reviewId);
    const pendingOrder = liveState().orders.find(o => o.id === newDeptOrderId)!;
    // 冻结审批链包含当前所在二部主管 dept-head-b 与总经理 gm（且绝不含原一部主管 dept-head-a）
    const frozenMainReviewers = pendingOrder.governance?.rounds?.at(-1)?.reviewerIds ?? [];
    expect(frozenMainReviewers).toContain('dept-head-b');
    expect(frozenMainReviewers).toContain('gm');
    expect(frozenMainReviewers).not.toContain('dept-head-a');

    const newQuoteId = String(
      (
        await exec('sales-a', {
          type: 'market.quotation.save',
          payload: {
            input: {
              customerId: shared.customerNordicId,
              currency: 'USD',
              season: 'SS27',
              validUntil: '2026-12-31',
              deliveryTerms: 'FOB Shanghai',
              paymentTerms: 'OA 30天',
              lines: [
                {
                  productId: shared.garmentProductId,
                  sourceDevId: '',
                  sourceVersionId: '',
                  name: '星河精纺双面呢大衣',
                  style: 'SL-COAT-2601',
                  specification: 'SS27 返单特价',
                  qty: '100',
                  unit: '件',
                  price: '76', // 低于成本 85 USD，触发偏差审批
                  cost: '85',
                },
              ],
            },
          },
        })
      ).receipt.result.id,
    );
    const quoteSubmit = await exec('sales-a', { type: 'market.quotation.submit', payload: { id: newQuoteId } });
    const quoteReviewId = String(quoteSubmit.receipt.result.reviewId);

    // 2. 引入新任高管 gm-successor，但当原冻结审批人 dept-head-b / gm 仍在职时，安全底线严禁新人在冻结名单外截批！
    addStaff({
      id: 'gm-successor',
      displayName: '程昭明',
      email: 'gm2@starlight-apparel.test',
      deptId: 'dept-hq',
      roleCode: SYSTEM_ROLE_IDS.SUPER_ADMIN,
    });
    expect((await repo.listReviews(actorRef('gm-successor'))).find(r => r.id === mainReviewId)).toBeUndefined();
    expect((await repo.listReviews(actorRef('gm-successor'))).find(r => r.id === quoteReviewId)).toBeUndefined();
    await expect(
      repo.decideReview(actorRef('gm-successor'), workspaceId, mainReviewId, {
        requestId: `w40-hijack-${++seq}`,
        expectedRevision: liveRevision(),
        decision: 'approved',
        note: '原审批人在职时尝试越权截批',
        signature: TEST_SIGNATURE,
      }),
    ).rejects.toMatchObject({ status: 404 });

    // 3. 冻结审批人离职停用：先停用 dept-head-b 与 gm
    //    - mainReviewId 原冻结仅 ['dept-head-b', 'gm'] -> 已全员失活，gm-successor 立即接替
    //    - quoteReviewId 原冻结含 ['dept-head-b', 'gm', 'admin'] -> 只要 admin 仍在职，安全底线仍禁止 gm-successor 截批；随后 admin 也停用后全员失活，gm-successor 立即接替！
    for (const departedId of ['dept-head-b', 'gm']) {
      db.orgUsers.find(u => u.id === departedId)!.status = 'disabled';
      db.orgCompanyMembers.find(m => m.userId === departedId)!.status = 'suspended';
    }
    db.orgDepartments.find(d => d.id === 'dept-hq')!.headId = 'gm-successor';
    db.orgDepartments.find(d => d.id === 'dept-b')!.headId = null;

    // 仍在职冻结审批人 admin 立即提升为 quoteReviewId 的 primary，此时 gm-successor 仍不得截批 quoteReviewId
    expect((await repo.listReviews(actorRef('admin'))).find(r => r.id === quoteReviewId)).toMatchObject({
      canDecide: true,
      queueRole: 'primary',
    });
    expect((await repo.listReviews(actorRef('gm-successor'))).find(r => r.id === quoteReviewId)).toBeUndefined();

    // 现在将最后一位冻结审批人 admin 也停用离职 -> 冻结名单全员失活！
    db.orgUsers.find(u => u.id === 'admin')!.status = 'disabled';
    db.orgCompanyMembers.find(m => m.userId === 'admin')!.status = 'suspended';

    // 4. 严禁申请人自审底线：即便将申请人 sales-a 临时赋权报价审批并挂为部门主管，也绝不能自审本人待审单据！
    const cloudRole = db.orgRoles.find(r => r.code === 'role-sales-cloud')!;
    cloudRole.permissions.push('quotations:approve');
    db.orgDepartments.find(d => d.id === 'dept-b')!.headId = 'sales-a';
    expect((await repo.listReviews(actorRef('sales-a'))).find(r => r.id === mainReviewId)?.canDecide).not.toBe(true);
    expect((await repo.listReviews(actorRef('sales-a'))).find(r => r.id === quoteReviewId)?.canDecide).not.toBe(true);
    await expect(
      repo.decideReview(actorRef('sales-a'), workspaceId, mainReviewId, {
        requestId: `w40-self-main-${++seq}`,
        expectedRevision: liveRevision(),
        decision: 'approved',
        note: '尝试兜底自审主单',
        signature: TEST_SIGNATURE,
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      repo.decideReview(actorRef('sales-a'), workspaceId, quoteReviewId, {
        requestId: `w40-self-quote-${++seq}`,
        expectedRevision: liveRevision(),
        decision: 'approved',
        note: '尝试兜底自审报价',
      }),
    ).rejects.toMatchObject({ status: 404 });
    // 清理临时测试挂靠，恢复纯业务员状态
    db.orgDepartments.find(d => d.id === 'dept-b')!.headId = null;
    cloudRole.permissions = cloudRole.permissions.filter(p => p !== 'quotations:approve');

    // 5. 实时有效接替审批人 gm-successor 立即在审批中心看到全部待审单据，并完成零死锁合法批复！
    const successorReviews = await repo.listReviews(actorRef('gm-successor'));
    expect(successorReviews.find(r => r.id === mainReviewId)).toMatchObject({
      canDecide: true,
      queueRole: 'primary',
      reviewerIds: ['gm-successor'],
    });
    expect(successorReviews.find(r => r.id === quoteReviewId)).toMatchObject({
      canDecide: true,
      queueRole: 'primary',
      reviewerIds: ['gm-successor'],
    });

    const approvedMain = await repo.decideReview(actorRef('gm-successor'), workspaceId, mainReviewId, {
      requestId: `w40-fallback-main-${++seq}`,
      expectedRevision: liveRevision(),
      decision: 'approved',
      note: '原审批人全员离职，接替总经理核对无误批准主单',
      signature: TEST_SIGNATURE,
    });
    expect(approvedMain.receipt.result.signatureId).toBeTruthy();
    expect(liveState().orders.find(o => o.id === newDeptOrderId)!.governance?.status).toBe('approved');

    await repo.decideReview(actorRef('gm-successor'), workspaceId, quoteReviewId, {
      requestId: `w40-fallback-quote-${++seq}`,
      expectedRevision: liveRevision(),
      decision: 'approved',
      note: '原审批人全员离职，接替总经理核对无误批准返单报价',
    });
    expect(liveState().market.quotations.find(q => q.id === newQuoteId)!.approval?.status).toBe('approved');
    // 核验新审批人批复结果通知再次送达申请人 sales-a，且 0 权限码泄露
    const fallbackQuoteNotice = liveState().notifications.find(
      n => n.target?.view === 'quotations' && n.target?.id === newQuoteId && n.recipientIds?.includes('sales-a'),
    );
    expect(fallbackQuoteNotice).toBeDefined();
    expect(fallbackQuoteNotice!.detail).toContain('程昭明');
    assertNoPermissionCodeLeak(fallbackQuoteNotice);
  });
});
