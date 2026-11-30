import { describe, expect, it, vi } from 'vitest';
import { saveCompanyAccountAssignment } from './companyAccountAssignment';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const BOSS_ROLE_ID = `role-super-admin@${COMPANY_ID}`;

function createMockPrisma(opts: {
  administratorIds?: string[];
  generalManagerAppointedAt?: string;
  existingGmRole?: { id: string } | null;
  targetPreviousRoles?: Array<{ roleId: string; departmentId: string | null }>;
} = {}) {
  const settings: Record<string, unknown> = {
    administratorIds: opts.administratorIds ?? ['admin-1'],
    ...(opts.generalManagerAppointedAt ? { generalManagerAppointedAt: opts.generalManagerAppointedAt } : {}),
  };
  const company = { id: COMPANY_ID, status: 'active', settings };
  const tx: any = {
    $queryRaw: vi.fn(async () => [{ id: COMPANY_ID }]),
    userAccount: {
      findUnique: vi.fn(async ({ where }: any) => ({
        id: where.id,
        displayName: '张岚',
        email: 'admin@xinglan.test',
        status: 'active',
        deletedAt: null,
        platformRole: null,
      })),
      update: vi.fn(async () => ({})),
    },
    companyMember: {
      findUnique: vi.fn(async ({ where }: any) => ({
        companyId: COMPANY_ID,
        userId: where.companyId_userId.userId,
        status: 'active',
        company,
        user: { status: 'active', deletedAt: null },
      })),
      count: vi.fn(async () => 1),
    },
    company: {
      findUnique: vi.fn(async () => ({ settings })),
      update: vi.fn(async ({ data }: any) => { Object.assign(settings, data.settings); return { settings }; }),
    },
    userRole: {
      findMany: vi.fn(async () => opts.targetPreviousRoles ?? []),
      findFirst: vi.fn(async () => opts.existingGmRole ?? null),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async ({ data }: any) => data),
    },
    role: {
      findMany: vi.fn(async ({ where }: any) =>
        (where.id.in as string[]).map(id => ({ id, companyId: COMPANY_ID, code: id.split('@')[0] }))
      ),
    },
    department: { findFirst: vi.fn(async () => null) },
    employeeProfile: { findFirst: vi.fn(async () => null) },
    teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
    team: { updateMany: vi.fn(async () => ({ count: 0 })) },
    auditLog: { create: vi.fn(async ({ data }: any) => data) },
  };
  const prisma: any = { $transaction: vi.fn(async (fn: any) => fn(tx)) };
  return { prisma, tx, settings };
}

describe('saveCompanyAccountAssignment initial general manager bootstrap', () => {
  it('allows an explicit company administrator to appoint the first general manager on an existing account', async () => {
    const { prisma, tx, settings } = createMockPrisma();
    await saveCompanyAccountAssignment(prisma, {
      companyId: COMPANY_ID,
      userId: 'admin-1',
      actorId: 'admin-1',
      actorIsOwner: false,
      roles: [BOSS_ROLE_ID],
    });
    expect(tx.userRole.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ userId: 'admin-1', roleId: BOSS_ROLE_ID }),
    }));
    expect(tx.company.update).toHaveBeenCalledTimes(1);
    expect(typeof settings.generalManagerAppointedAt).toBe('string');
    expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ detail: expect.objectContaining({ initialGeneralManager: true }) }),
    }));
  });

  it('rejects granting general manager once the company already has a manager or appointment marker', async () => {
    const withExisting = createMockPrisma({ existingGmRole: { id: 'ur-gm' } });
    await expect(saveCompanyAccountAssignment(withExisting.prisma, {
      companyId: COMPANY_ID,
      userId: 'staff-2',
      actorId: 'admin-1',
      actorIsOwner: false,
      roles: [BOSS_ROLE_ID],
    })).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    const withMarker = createMockPrisma({ generalManagerAppointedAt: '2026-11-30T00:00:00.000Z' });
    await expect(saveCompanyAccountAssignment(withMarker.prisma, {
      companyId: COMPANY_ID,
      userId: 'staff-2',
      actorId: 'admin-1',
      actorIsOwner: false,
      roles: [BOSS_ROLE_ID],
    })).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  it('rejects non-administrators and rejects removing an existing general manager by a non-owner', async () => {
    const nonAdmin = createMockPrisma({ administratorIds: ['someone-else'] });
    await expect(saveCompanyAccountAssignment(nonAdmin.prisma, {
      companyId: COMPANY_ID,
      userId: 'admin-1',
      actorId: 'admin-1',
      actorIsOwner: false,
      roles: [BOSS_ROLE_ID],
    })).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    const removingOwner = createMockPrisma({ targetPreviousRoles: [{ roleId: BOSS_ROLE_ID, departmentId: null }] });
    await expect(saveCompanyAccountAssignment(removingOwner.prisma, {
      companyId: COMPANY_ID,
      userId: 'boss-1',
      actorId: 'admin-1',
      actorIsOwner: false,
      roles: [`role-sales@${COMPANY_ID}`],
    })).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });
});
