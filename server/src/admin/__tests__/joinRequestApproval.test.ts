import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthService } from '../../auth/service';
import { createAdminRouter } from '../route';

const COMPANY = 'co-1';
const token = () => createAuthService().signToken({
  userId: 'owner-1', displayName: 'Owner', roles: ['owner'], companyId: COMPANY,
  permissions: ['users:read', 'users:write', 'users:admin', 'roles:read', 'roles:write'], departmentIds: [],
} as any);

let prisma: any, member: any;
function app() {
  const a = express();
  a.use(express.json());
  a.use('/admin', createAdminRouter({ prisma }));
  return a;
}

beforeEach(() => {
  member = { id: 'm-1', companyId: COMPANY, userId: 'applicant', status: 'pending' };
  const salesRole = { id: `role-sales@${COMPANY}`, name: '业务员', isSystem: true, companyId: COMPANY };
  prisma = {
    companyMember: {
      findMany: vi.fn(async ({ where }: any) => (where.status?.in ?? [where.status]).includes(member.status) ? [{ companyId: COMPANY }] : []),
      findUnique: vi.fn(async () => member),
      update: vi.fn(async ({ data }: any) => Object.assign(member, data)),
      updateMany: vi.fn(async ({ data }: any) => { Object.assign(member, data); return { count: 1 }; }),
      count: vi.fn(async () => 3),
    },
    company: { findUnique: vi.fn(async () => ({ seatLimit: 10 })) },
    department: { findUnique: vi.fn(async () => ({ id: 'dept-sales', parentId: `dept-company@${COMPANY}`, status: 'active', companyId: COMPANY })) },
    userAccount: {
      findUnique: vi.fn(async () => ({ id: 'applicant', status: 'pending', primaryDeptId: null, metadata: {}, email: 'staff@example.test', displayName: '林澈' })),
      update: vi.fn(async ({ data }: any) => data),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    role: { findUnique: vi.fn(async () => salesRole), findFirst: vi.fn(async () => salesRole) },
    userRole: { deleteMany: vi.fn(), create: vi.fn() },
    auditLog: { create: vi.fn() },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: any) => fn(prisma)),
  };
});

describe('company admin handling of join requests', () => {
  it('lets the company admin reach its own pending applicant', async () => {
    const res = await request(app()).post('/admin/users/applicant/approve').set('Authorization', `Bearer ${token()}`).send({ roles: [`role-sales@${COMPANY}`], departmentId: 'dept-sales' });
    expect(res.status).not.toBe(404);
    expect(prisma.companyMember.findMany.mock.calls[0][0].where.status).toEqual({ in: ['active', 'pending', 'suspended'] });
  });

  it('activates the pending membership together with the account', async () => {
    const res = await request(app()).post('/admin/users/applicant/approve').set('Authorization', `Bearer ${token()}`).send({ roles: [`role-sales@${COMPANY}`], departmentId: 'dept-sales' });
    expect(res.status).toBe(200);
    expect(member.status).toBe('active');
    expect(member.joinedAt).toBeInstanceOf(Date);
    expect(prisma.userAccount.update.mock.calls[0][0].data).toMatchObject({ status: 'active', primaryDeptId: 'dept-sales' });
  });

  it('refuses approval when the company has no free seat', async () => {
    prisma.company.findUnique.mockResolvedValue({ seatLimit: 3 });
    const res = await request(app()).post('/admin/users/applicant/approve').set('Authorization', `Bearer ${token()}`).send({ roles: [`role-sales@${COMPANY}`], departmentId: 'dept-sales' });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('席位已满');
    expect(member.status).toBe('pending');
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
  });

  it('refuses a department from another company', async () => {
    prisma.department.findUnique.mockResolvedValue({ id: 'dept-x', parentId: 'dept-company@co-2', status: 'active', companyId: 'co-2' });
    const res = await request(app()).post('/admin/users/applicant/approve').set('Authorization', `Bearer ${token()}`).send({ roles: [`role-sales@${COMPANY}`], departmentId: 'dept-x' });
    expect(res.status).toBe(400);
    expect(member.status).toBe('pending');
  });

  it('closes the pending membership when the request is rejected', async () => {
    const res = await request(app()).post('/admin/users/applicant/reject').set('Authorization', `Bearer ${token()}`).send({ reason: '不是本公司员工' });
    expect(res.status).toBe(200);
    expect(prisma.userAccount.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'applicant', status: 'pending' }, data: expect.objectContaining({ status: 'rejected' }) }));
    expect(prisma.companyMember.updateMany.mock.calls[0][0]).toEqual({ where: { companyId: COMPANY, userId: 'applicant', status: 'pending' }, data: { status: 'left' } });
    expect(member.status).toBe('left');
  });

  it('restores a suspended membership on approve and enforces seat limit', async () => {
    const originalJoinedAt = new Date('2026-01-01T00:00:00.000Z');
    member = { id: 'm-1', companyId: COMPANY, userId: 'applicant', status: 'suspended', joinedAt: originalJoinedAt };
    prisma.company.findUnique.mockResolvedValue({ seatLimit: 3 });
    const full = await request(app()).post('/admin/users/applicant/approve').set('Authorization', `Bearer ${token()}`).send({ roles: [`role-sales@${COMPANY}`], departmentId: 'dept-sales' });
    expect(full.status).toBe(409);
    expect(full.body.error).toBe('SEAT_LIMIT_REACHED');
    expect(member.status).toBe('suspended');

    prisma.company.findUnique.mockResolvedValue({ seatLimit: 10 });
    const ok = await request(app()).post('/admin/users/applicant/approve').set('Authorization', `Bearer ${token()}`).send({ roles: [`role-sales@${COMPANY}`], departmentId: 'dept-sales' });
    expect(ok.status).toBe(200);
    expect(member.status).toBe('active');
    expect(member.joinedAt).toEqual(originalJoinedAt);
  });

  it('rejects atomically with 409 when the account status changed concurrently', async () => {
    prisma.userAccount.updateMany.mockResolvedValue({ count: 0 });
    const res = await request(app()).post('/admin/users/applicant/reject').set('Authorization', `Bearer ${token()}`).send({ reason: '并发审批冲突' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('INVALID_STATUS');
    expect(prisma.companyMember.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('refuses approval with 409 when member was concurrently rejected (left) or missing inside tx', async () => {
    // Pass outer route membership lookup with pending, then simulate concurrent reject flipping member to 'left' inside tx.
    prisma.companyMember.findUnique.mockResolvedValueOnce({ id: 'm-1', companyId: COMPANY, userId: 'applicant', status: 'left' });
    const leftRes = await request(app()).post('/admin/users/applicant/approve').set('Authorization', `Bearer ${token()}`).send({ roles: [`role-sales@${COMPANY}`], departmentId: 'dept-sales' });
    expect(leftRes.status).toBe(409);
    expect(leftRes.body.error).toBe('INVALID_STATUS');
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
    expect(prisma.userRole.create).not.toHaveBeenCalled();

    prisma.companyMember.findUnique.mockResolvedValueOnce(null);
    const missingRes = await request(app()).post('/admin/users/applicant/approve').set('Authorization', `Bearer ${token()}`).send({ roles: [`role-sales@${COMPANY}`], departmentId: 'dept-sales' });
    expect(missingRes.status).toBe(409);
    expect(missingRes.body.error).toBe('INVALID_STATUS');
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
    expect(prisma.userRole.create).not.toHaveBeenCalled();
  });
});
