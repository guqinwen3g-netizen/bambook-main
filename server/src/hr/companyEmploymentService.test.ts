import { describe, expect, it, vi } from 'vitest';
import { createCompanyEmploymentService } from './companyEmploymentService';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = 'owner-1';
const STAFF_ID = 'staff-1';

type MockState = {
  currentRoleId: string;
  currentDeptId: string | null;
  primaryDeptId: string | null;
  employmentStatus: string;
};

function makeHarness(initial: Partial<MockState> = {}) {
  const state: MockState = {
    currentRoleId: `role-sales@${COMPANY_ID}`,
    currentDeptId: 'dept-1',
    primaryDeptId: 'dept-1',
    employmentStatus: 'Regular',
    ...initial,
  };

  const roles: Record<string, { id: string; companyId: string; code: string | null; name: string }> = {
    [`role-super-admin@${COMPANY_ID}`]: { id: `role-super-admin@${COMPANY_ID}`, companyId: COMPANY_ID, code: 'role-super-admin', name: '总经理' },
    [`role-admin@${COMPANY_ID}`]: { id: `role-admin@${COMPANY_ID}`, companyId: COMPANY_ID, code: 'role-admin', name: '领导' },
    [`role-finance@${COMPANY_ID}`]: { id: `role-finance@${COMPANY_ID}`, companyId: COMPANY_ID, code: 'role-finance', name: '财务' },
    [`role-qc@${COMPANY_ID}`]: { id: `role-qc@${COMPANY_ID}`, companyId: COMPANY_ID, code: 'role-qc', name: 'QC' },
    [`role-logistics@${COMPANY_ID}`]: { id: `role-logistics@${COMPANY_ID}`, companyId: COMPANY_ID, code: 'role-logistics', name: '后勤' },
    [`role-sales@${COMPANY_ID}`]: { id: `role-sales@${COMPANY_ID}`, companyId: COMPANY_ID, code: 'role-sales', name: '业务员' },
    'role-custom-1': { id: 'role-custom-1', companyId: COMPANY_ID, code: null, name: '定制跟单' },
  };

  const departments = [
    { id: 'dept-root', companyId: COMPANY_ID, status: 'active', parentId: null, name: '公司' },
    { id: 'dept-1', companyId: COMPANY_ID, status: 'active', parentId: 'dept-root', name: '面料部' },
    { id: 'dept-2', companyId: COMPANY_ID, status: 'active', parentId: 'dept-root', name: '成衣部' },
  ];

  const rawSqlCalls: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      rawSqlCalls.push(strings.join('?'));
      return [{ id: COMPANY_ID }];
    }),
    company: {
      findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active', seatLimit: null })),
    },
    companyMember: {
      findUnique: vi.fn(async ({ where }: any) => {
        const uid = where.companyId_userId.userId;
        if (uid === OWNER_ID) {
          return {
            companyId: COMPANY_ID,
            userId: OWNER_ID,
            status: 'active',
            user: {
              id: OWNER_ID,
              status: 'active',
              deletedAt: null,
              primaryDeptId: null,
              metadata: null,
              roles: [{ roleId: `role-super-admin@${COMPANY_ID}`, departmentId: null, role: roles[`role-super-admin@${COMPANY_ID}`], department: null }],
            },
          };
        }
        return {
          companyId: COMPANY_ID,
          userId: STAFF_ID,
          status: 'active',
          user: {
            id: STAFF_ID,
            status: 'active',
            deletedAt: null,
            primaryDeptId: state.primaryDeptId,
            metadata: null,
            roles: [{
              roleId: state.currentRoleId,
              departmentId: state.currentDeptId,
              role: roles[state.currentRoleId],
              department: departments.find(d => d.id === state.currentDeptId) ?? null,
            }],
          },
        };
      }),
      update: vi.fn(async () => ({})),
    },
    employeeProfile: {
      findUnique: vi.fn(async () => ({
        id: 'prof-1',
        companyId: COMPANY_ID,
        userId: STAFF_ID,
        hireDate: '2026-01-01',
        employmentStatus: state.employmentStatus,
        deletedAt: null,
      })),
      update: vi.fn(async () => ({})),
    },
    employmentEvent: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => data),
    },
    role: {
      findFirst: vi.fn(async ({ where }: any) => roles[where.id] ?? null),
    },
    department: {
      findFirst: vi.fn(async ({ where }: any) => {
        return departments.find(d => {
          if (where.id && d.id !== where.id) return false;
          if (where.companyId && d.companyId !== where.companyId) return false;
          if (where.status && d.status !== where.status) return false;
          if (where.parentId === null && d.parentId !== null) return false;
          if (where.parentId && typeof where.parentId === 'object' && where.parentId.not === null && d.parentId === null) return false;
          return true;
        }) ?? null;
      }),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    userRole: {
      deleteMany: vi.fn(async () => ({ count: 1 })),
      create: vi.fn(async ({ data }: any) => data),
    },
    userAccount: {
      update: vi.fn(async ({ data }: any) => data),
    },
    teamMember: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    team: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    auditLog: {
      create: vi.fn(async ({ data }: any) => data),
    },
  };

  const prisma = {
    $transaction: vi.fn(async (fn: any) => fn(tx)),
  } as any;

  const service = createCompanyEmploymentService(prisma, COMPANY_ID, OWNER_ID, { canAssignJobs: true });
  return { service, tx, rawSqlCalls };
}

describe('companyEmploymentService top-level role transfer / promotion (W46 Track A)', () => {
  it.each([
    `role-super-admin@${COMPANY_ID}`,
    `role-admin@${COMPANY_ID}`,
    `role-finance@${COMPANY_ID}`,
    `role-qc@${COMPANY_ID}`,
    `role-logistics@${COMPANY_ID}`,
  ])('allows transferring/promoting from sub-department to top-level role %s with toDeptId=null and clears headId, leaderId, primaryDeptId', async (targetRoleId) => {
    const { service, tx } = makeHarness({
      currentRoleId: `role-sales@${COMPANY_ID}`,
      currentDeptId: 'dept-1',
      primaryDeptId: 'dept-1',
    });

    const result = await service.recordEmploymentEvent(OWNER_ID, {
      userId: STAFF_ID,
      type: 'Promote',
      effectiveDate: '2026-06-01',
      toRoleId: targetRoleId,
      toDeptId: null,
    });

    expect(result.jobChanged).toBe(true);
    expect(result.event).toMatchObject({
      fromDeptId: 'dept-1',
      toDeptId: null,
      toPositionId: targetRoleId,
    });
    expect(tx.userRole.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: STAFF_ID, roleId: targetRoleId, departmentId: null }),
    });
    expect(tx.userAccount.update).toHaveBeenCalledWith({
      where: { id: STAFF_ID },
      data: expect.objectContaining({ primaryDeptId: null }),
    });
    expect(tx.teamMember.updateMany).toHaveBeenCalledWith({
      where: {
        userId: STAFF_ID,
        leftAt: null,
        team: { department: { companyId: COMPANY_ID } },
      },
      data: { leftAt: expect.any(Date) },
    });
    expect(tx.team.updateMany).toHaveBeenCalledWith({
      where: {
        leaderId: STAFF_ID,
        department: { companyId: COMPANY_ID },
      },
      data: { leaderId: null },
    });
    expect(tx.department.updateMany).toHaveBeenCalledWith({
      where: {
        companyId: COMPANY_ID,
        headId: STAFF_ID,
      },
      data: { headId: null },
    });
  });

  it('keeps toDeptId=null when already at company top-level and promoting to another top-level role without passing toDeptId', async () => {
    const { service, tx } = makeHarness({
      currentRoleId: `role-finance@${COMPANY_ID}`,
      currentDeptId: null,
      primaryDeptId: null,
    });

    const result = await service.recordEmploymentEvent(OWNER_ID, {
      userId: STAFF_ID,
      type: 'Promote',
      effectiveDate: '2026-06-01',
      toRoleId: `role-super-admin@${COMPANY_ID}`,
    });

    expect(result.jobChanged).toBe(true);
    expect(result.event).toMatchObject({
      fromDeptId: null,
      toDeptId: null,
      toPositionId: `role-super-admin@${COMPANY_ID}`,
    });
    expect(tx.userRole.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ roleId: `role-super-admin@${COMPANY_ID}`, departmentId: null }),
    });
  });

  it('normalizes company root department ID to null for top-level roles', async () => {
    const { service, tx } = makeHarness({
      currentRoleId: `role-sales@${COMPANY_ID}`,
      currentDeptId: 'dept-1',
      primaryDeptId: 'dept-1',
    });

    const result = await service.recordEmploymentEvent(OWNER_ID, {
      userId: STAFF_ID,
      type: 'Transfer',
      effectiveDate: '2026-06-01',
      toRoleId: `role-finance@${COMPANY_ID}`,
      toDeptId: 'dept-root',
    });

    expect(result.event.toDeptId).toBeNull();
    expect(tx.userAccount.update).toHaveBeenCalledWith({
      where: { id: STAFF_ID },
      data: expect.objectContaining({ primaryDeptId: null }),
    });
  });

  it('rejects toDeptId=null or missing department for business/custom roles', async () => {
    const { service: s1 } = makeHarness({
      currentRoleId: `role-sales@${COMPANY_ID}`,
      currentDeptId: 'dept-1',
    });
    await expect(s1.recordEmploymentEvent(OWNER_ID, {
      userId: STAFF_ID,
      type: 'Transfer',
      effectiveDate: '2026-06-01',
      toRoleId: `role-sales@${COMPANY_ID}`,
      toDeptId: null,
    })).rejects.toMatchObject({ code: 'INVALID_DEPARTMENT', statusCode: 400 });

    const { service: s2 } = makeHarness({
      currentRoleId: `role-finance@${COMPANY_ID}`,
      currentDeptId: null,
      primaryDeptId: null,
    });
    await expect(s2.recordEmploymentEvent(OWNER_ID, {
      userId: STAFF_ID,
      type: 'Transfer',
      effectiveDate: '2026-06-01',
      toRoleId: 'role-custom-1',
    })).rejects.toMatchObject({ code: 'INVALID_DEPARTMENT', statusCode: 400 });

    await expect(s2.recordEmploymentEvent(OWNER_ID, {
      userId: STAFF_ID,
      type: 'Transfer',
      effectiveDate: '2026-06-01',
      toRoleId: `role-sales@${COMPANY_ID}`,
      toDeptId: 'dept-root',
    })).rejects.toMatchObject({ code: 'INVALID_DEPARTMENT', statusCode: 400 });
  });

  it('W93 S1: clamps listEmploymentEvents take into [1, 500]', async () => {
    const findMany = vi.fn(async () => []);
    const service = createCompanyEmploymentService({ employmentEvent: { findMany } } as any, COMPANY_ID, OWNER_ID);
    const cases: Array<[number | undefined, number]> = [
      [undefined, 200],
      [-5, 1],
      [0, 1],
      [1.9, 1],
      [12.7, 12],
      [9999, 500],
      [Number.NaN, 200],
      [Number.POSITIVE_INFINITY, 200],
    ];
    for (const [limit, expected] of cases) {
      await service.listEmploymentEvents({ limit });
      expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: expected }));
    }
  });

  it('W180-A: locks Company FOR NO KEY UPDATE (compatible with AuditLog_companyId_fkey FOR KEY SHARE)', async () => {
    const { service, rawSqlCalls } = makeHarness();
    await service.recordEmploymentEvent(OWNER_ID, {
      userId: STAFF_ID,
      type: 'Promote',
      effectiveDate: '2026-06-01',
      toRoleId: `role-finance@${COMPANY_ID}`,
      toDeptId: null,
    });
    expect(rawSqlCalls.length).toBeGreaterThanOrEqual(1);
    expect(rawSqlCalls[0]).toContain('FROM "Company"');
    expect(rawSqlCalls[0]).toContain('FOR NO KEY UPDATE');
    expect(rawSqlCalls[0]).not.toMatch(/\bFOR UPDATE\b/);
  });
});
