import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAuthService } from '../../auth/service';
import { createAdminRouter } from '../route';

const ownerToken = (extra: Record<string, unknown> = {}) => createAuthService().signToken({
  userId: 'owner-1',
  displayName: 'Owner',
  roles: ['owner'],
  permissions: ['users:admin'],
  departmentIds: [],
  ...extra,
} as any);

function makeApp(prisma: any) {
  const app = express();
  app.use(express.json());
  app.use('/admin', createAdminRouter({ prisma }));
  return app;
}

describe('W65-Fix-A admin security hardening', () => {
  it('reset-password sets passwordChangedAt and deletes pending access verification codes', async () => {
    const prisma: any = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ metadata: { keep: true }, email: 'Alice@Example.TEST', platformRole: null }),
        update: vi.fn().mockResolvedValue({}),
      },
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      userVerificationCode: { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const res = await request(makeApp(prisma))
      .post('/admin/users/u-1/reset-password')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send({});
    expect(res.status).toBe(200);
    const meta = prisma.userAccount.update.mock.calls[0][0].data.metadata;
    expect(typeof meta.passwordChangedAt).toBe('string');
    expect(meta.passwordChangedAt).toBe(meta.passwordResetAt);
    expect(meta.sessionsRevokedAt).toBe(meta.passwordResetAt);
    expect(prisma.userVerificationCode.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { id: { in: ['access:invite:u-1', 'access:recovery:u-1'] } },
          { email: 'alice@example.test', purpose: { in: ['account-access-invite', 'account-access-recovery'] } },
        ],
      },
    });
  });

  it('rejectIfSuperAdminTarget blocks non-platform owners from mutating platform_admin accounts', async () => {
    const prisma: any = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'plat-1', platformRole: 'platform_admin', metadata: {} }),
        update: vi.fn(),
      },
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      auditLog: { create: vi.fn() },
    };
    const res = await request(makeApp(prisma))
      .post('/admin/users/plat-1/reset-password')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send({});
    expect(res.status).toBe(403);
    expect(prisma.userAccount.update).not.toHaveBeenCalled();

    const patchRes = await request(makeApp(prisma))
      .patch('/admin/users/plat-1')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send({ displayName: 'Hijacked' });
    expect(patchRes.status).toBe(403);
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
  });

  it('POST /permissions writes an audit log entry', async () => {
    const prisma: any = {
      permission: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({}),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const res = await request(makeApp(prisma))
      .post('/admin/permissions')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send({ scope: 'reports:custom', description: 'Custom report scope' });
    expect(res.status).toBe(200);
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        actorId: 'owner-1',
        action: 'create_permission',
        targetType: 'Permission',
        detail: { scope: 'reports:custom', description: 'Custom report scope' },
      }),
    }));
  });

  it('PATCH /suggestions/:id ignores client decidedBy and records audit log', async () => {
    const prisma: any = {
      agentSuggestion: { update: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const res = await request(makeApp(prisma))
      .patch('/admin/suggestions/sug-1')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send({ status: 'accepted', decidedBy: 'spoofed-user' });
    expect(res.status).toBe(200);
    expect(prisma.agentSuggestion.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'sug-1' },
      data: expect.objectContaining({ status: 'accepted', decidedBy: 'owner-1' }),
    }));
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        actorId: 'owner-1',
        action: 'decide_suggestion',
        targetType: 'AgentSuggestion',
        targetId: 'sug-1',
        detail: { status: 'accepted', decidedBy: 'owner-1' },
      }),
    }));
  });

  it('PATCH /users/:id/roles deduplicates repeated roles and aliases', async () => {
    const salesRole = { id: 'role-sales', name: '业务员', isSystem: true };
    const userRole = { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), create: vi.fn().mockResolvedValue({}) };
    const auditLog = { create: vi.fn().mockResolvedValue({}) };
    const role = {
      findUnique: vi.fn(async ({ where }: any) => where.id === 'role-sales' ? salesRole : null),
      findFirst: vi.fn(async ({ where }: any) => where.name === '业务员' ? salesRole : null),
    };
    const prisma: any = {
      userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'u-1', status: 'active' }) },
      role,
      userRole,
      auditLog,
      $transaction: vi.fn(async (fn: any) => fn({ role, userRole, auditLog })),
    };
    const res = await request(makeApp(prisma))
      .patch('/admin/users/u-1/roles')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send({ roles: ['role-sales', 'role-sales', '业务员'] });
    expect(res.status).toBe(200);
    expect(userRole.create).toHaveBeenCalledTimes(1);
    expect(userRole.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ userId: 'u-1', roleId: 'role-sales' }),
    }));
  });
});
