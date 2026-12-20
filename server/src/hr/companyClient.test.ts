import { describe, expect, it, vi } from 'vitest';
import { companyHrClient } from './companyClient';
import { runWithCompanyContext } from '../auth/requestCompanyContext';

function makeDb() {
  const db: any = {
    companyMember: { count: vi.fn(async () => 0) },
    department: {
      findFirst: vi.fn(async ({ where }: any) => where.id === 'dept-a' && where.companyId === 'co-a' ? { id: 'dept-a' } : null),
      findMany: vi.fn(async () => []),
      create: vi.fn(async (args: any) => args),
      upsert: vi.fn(async (args: any) => args),
      update: vi.fn(async (args: any) => args),
    },
    employeeProfile: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async (args: any) => args),
      upsert: vi.fn(async (args: any) => args),
      update: vi.fn(async (args: any) => args),
    },
    team: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    role: { findMany: vi.fn(async () => []) },
    userAccount: { findFirst: vi.fn(async ({ where }: any) => (where.id === 'shared' || where.id === 'u-1') ? { id: where.id } : null), findMany: vi.fn(async () => []) },
    userRole: { findMany: vi.fn(async () => []) },
    teamMember: { findMany: vi.fn(async () => []) },
    jobPosition: { findFirst: vi.fn(async ({ where }: any) => where.id === 'pos-a' ? { id: 'pos-a' } : null), findMany: vi.fn(async () => []) },
    teamDataGrant: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async (args: any) => args),
      update: vi.fn(async (args: any) => args),
      updateMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    auditLog: { create: vi.fn(async (args: any) => args), findMany: vi.fn(async () => []) },
    order: { findMany: vi.fn(async () => []) },
    relation: { findMany: vi.fn(async () => []) },
    attendanceRecord: { findMany: vi.fn(async () => []) },
    salaryStructure: { findMany: vi.fn(async () => []) },
  };
  return db;
}

describe('W65-Fix-A companyHrClient tenant hardening', () => {
  it.each(['department', 'role', 'userAccount', 'userRole', 'team', 'teamMember', 'jobPosition', 'teamDataGrant', 'employeeProfile'])(
    'fails closed on %s when companyId is explicitly null',
    async (model) => {
      const db = makeDb();
      const client: any = companyHrClient(db);
      await expect(runWithCompanyContext(null, () => client[model].findMany({}))).rejects.toMatchObject({
        code: 'TENANT_ROUTE_UNAVAILABLE',
        status: 403,
      });
      expect(db[model].findMany).not.toHaveBeenCalled();
    },
  );

  it('still allows non-org auditLog.create under null context and passes through when context is undefined', async () => {
    const db = makeDb();
    const client: any = companyHrClient(db);
    await runWithCompanyContext(null, () => client.auditLog.create({ data: { action: 'noop' } }));
    expect(db.auditLog.create).toHaveBeenCalledTimes(1);

    await client.employeeProfile.findMany({});
    expect(db.employeeProfile.findMany).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['order', 'findMany'],
    ['relation', 'findMany'],
    ['attendanceRecord', 'findMany'],
    ['salaryStructure', 'findMany'],
    ['auditLog', 'findMany'],
  ])('fails closed on non-allowlisted %s.%s when companyId is explicitly null', async (model, op) => {
    const db = makeDb();
    const client: any = companyHrClient(db);
    await expect(runWithCompanyContext(null, () => client[model][op]({}))).rejects.toMatchObject({
      code: 'TENANT_ROUTE_UNAVAILABLE',
      status: 403,
    });
    expect(db[model][op]).not.toHaveBeenCalled();
  });

  it('injects companyId on department.create and employeeProfile.create when omitted', async () => {
    const db = makeDb();
    const client = companyHrClient(db);
    const dept = await runWithCompanyContext('co-a', () => client.department.create({ data: { name: 'Sales' } as any }));
    expect((dept as any).data.companyId).toBe('co-a');
    const emp = await runWithCompanyContext('co-a', () => client.employeeProfile.create({ data: { userId: 'u-1', employeeNo: 'E001', hireDate: '2026-01-01' } as any }));
    expect((emp as any).data.companyId).toBe('co-a');
  });

  it('rejects explicit companyId: null and foreign companyId on create/update/upsert', async () => {
    const db = makeDb();
    const client = companyHrClient(db);
    await expect(runWithCompanyContext('co-a', () =>
      client.department.create({ data: { name: 'X', companyId: null } as any }),
    )).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    await expect(runWithCompanyContext('co-a', () =>
      client.employeeProfile.create({ data: { userId: 'u-1', companyId: null } as any }),
    )).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    await expect(runWithCompanyContext('co-a', () =>
      client.department.update({ where: { id: 'dept-a' }, data: { companyId: null } as any }),
    )).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    await expect(runWithCompanyContext('co-a', () =>
      client.department.upsert({
        where: { id: 'dept-a' },
        create: { name: 'OK' } as any,
        update: { companyId: null } as any,
      }),
    )).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    await expect(runWithCompanyContext('co-a', () =>
      client.department.upsert({
        where: { id: 'dept-a' },
        create: { name: 'OK' } as any,
        update: { parentId: 'foreign-dept' } as any,
      }),
    )).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(db.department.create).not.toHaveBeenCalled();
    expect(db.department.update).not.toHaveBeenCalled();
    expect(db.department.upsert).not.toHaveBeenCalled();
  });

  it('validates cross-company employeeProfile userId on upsert.update as well as upsert.create', async () => {
    const db = makeDb();
    db.companyMember.count.mockResolvedValue(1);
    const client = companyHrClient(db);
    await expect(runWithCompanyContext('co-a', () =>
      client.employeeProfile.upsert({
        where: { id: 'ep-1' },
        create: { userId: 'shared', positionId: 'pos-a' } as any,
        update: { userId: 'shared' } as any,
      }),
    )).rejects.toMatchObject({ code: 'COMPANY_POSITION_REQUIRED' });
    expect(db.employeeProfile.upsert).not.toHaveBeenCalled();
  });

  it('W162 P1-2: flattens where.AND (undefined, object, array) without 2D nesting or caller mutation', async () => {
    const db = makeDb();
    const client: any = companyHrClient(db);
    const scope = { companyId: 'co-a' };

    await runWithCompanyContext('co-a', () => client.department.findMany({ where: { status: 'active' } }));
    expect(db.department.findMany.mock.calls[0][0].where).toEqual({
      status: 'active',
      AND: [scope],
    });

    await runWithCompanyContext('co-a', () => client.department.findMany({ where: { AND: { status: 'active' } } }));
    expect(db.department.findMany.mock.calls[1][0].where).toEqual({
      AND: [{ status: 'active' }, scope],
    });

    const callerAnd = [{ status: 'active' }, { parentId: null }];
    await runWithCompanyContext('co-a', () => client.department.findMany({ where: { AND: callerAnd } }));
    expect(db.department.findMany.mock.calls[2][0].where).toEqual({
      AND: [{ status: 'active' }, { parentId: null }, scope],
    });
    expect(callerAnd).toEqual([{ status: 'active' }, { parentId: null }]);

    await runWithCompanyContext('co-a', () => client.userAccount.findMany({ where: { AND: [{ status: 'active' }], primaryDeptId: 'dept-a' } }));
    const userWhere = db.userAccount.findMany.mock.calls[0][0].where;
    expect(userWhere.primaryDeptId).toBeUndefined();
    expect(Array.isArray(userWhere.AND)).toBe(true);
    expect(userWhere.AND).toHaveLength(3);
    expect(Array.isArray(userWhere.AND[0])).toBe(false);
    expect(userWhere.AND[2]).toEqual({ roles: { some: { departmentId: 'dept-a', role: { companyId: 'co-a' } } } });
  });

  it('W173 P0-1: allows company-scoped teamDataGrant.findMany while blocking cross-tenant reads and other grant ops', async () => {
    const db = makeDb();
    const client: any = companyHrClient(db);

    await runWithCompanyContext('co-a', () => client.teamDataGrant.findMany({ where: { teamId: 't-1' }, take: 50 }));
    expect(db.teamDataGrant.findMany).toHaveBeenCalledWith({
      where: {
        teamId: 't-1',
        AND: [{ team: { department: { companyId: 'co-a' } } }],
      },
      take: 50,
    });

    await runWithCompanyContext('co-a', () => client.teamDataGrant.updateMany({ where: { teamId: 't-1' }, data: { revokeReason: 'team dissolved' } }));
    expect(db.teamDataGrant.updateMany).toHaveBeenCalledTimes(1);

    for (const [op, args] of [
      ['create', { data: { teamId: 't-1' } }],
      ['update', { where: { id: 'g-1' }, data: { revokeReason: 'x' } }],
      ['deleteMany', { where: { teamId: 't-1' } }],
      ['findFirst', { where: { id: 'g-1' } }],
    ] as const) {
      await expect(runWithCompanyContext('co-a', () => client.teamDataGrant[op](args))).rejects.toMatchObject({
        code: 'TENANT_ROUTE_UNAVAILABLE',
        status: 403,
      });
      expect(db.teamDataGrant[op]).not.toHaveBeenCalled();
    }
  });
});
