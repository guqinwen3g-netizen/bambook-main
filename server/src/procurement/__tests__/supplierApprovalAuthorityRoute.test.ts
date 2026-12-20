import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

let actor: any = { userId: 'u1', roles: [], permissions: [], departmentIds: [], companyId: 'c1' };
vi.mock('../../auth/middleware', () => ({ extractActorFromRequest: () => actor }));
vi.mock('../supplierContractAccess', () => ({ freshSupplierActor: vi.fn(async () => ({})) }));
const setAuthority = vi.fn(async () => ({ ok: true, item: { version: 2 } }));
vi.mock('../supplierCommitmentAuthority', async orig => ({ ...(await orig() as object), setSupplierApprovalAuthority: (...args: any[]) => (setAuthority as any)(...args) }));
import { createSupplierApprovalAuthorityRouter } from '../supplierApprovalAuthorityRoute';

const app = (row: unknown = null) => {
  const findUnique = vi.fn(async () => row);
  const prisma: any = { $transaction: async (fn: any) => fn({ systemConfig: { findUnique } }) };
  const a = express(); a.use(express.json());
  a.use('/api/v1/procurement/contracts/approval-authority', createSupplierApprovalAuthorityRouter({ prisma, requireAuth: false, apiKeys: new Set() }));
  return { a, findUnique };
};

describe('supplier approval authority after legacy procurement retirement', () => {
  it('reads the company list at the original path', async () => {
    const { a, findUnique } = app({ value: { schemaVersion: 1, userIds: ['m1'] }, version: 3 });
    const res = await request(a).get('/api/v1/procurement/contracts/approval-authority/purchase/fabric');
    expect(res.status).toBe(200);
    expect(res.body.item).toEqual({ key: 'supplierCommitment.approvers.purchase.fabric', version: 3, userIds: ['m1'] });
    expect(findUnique).toHaveBeenCalledWith({ where: { id: 'company:c1::supplierCommitment.approvers.purchase.fabric' } });
  });

  it('saves through setSupplierApprovalAuthority and rejects unknown kinds', async () => {
    const { a } = app();
    const ok = await request(a).put('/api/v1/procurement/contracts/approval-authority/processing/garment').send({ requestKey: 'k1', userIds: ['m1'], expectedConfigVersion: 0, reason: '配置' });
    expect(ok.status).toBe(200);
    expect(setAuthority).toHaveBeenCalledWith(expect.objectContaining({ kind: 'processing', family: 'garment', userIds: ['m1'] }));
    const bad = await request(a).get('/api/v1/procurement/contracts/approval-authority/other/fabric');
    expect(bad.status).toBe(400);
  });

  it('serves nothing else under the retired procurement prefix', async () => {
    const { a } = app();
    expect((await request(a).get('/api/v1/procurement/contracts/approval-authority')).status).toBe(404);
  });

  it('P1-13: returns 409 on corrupt JSON or malformed userIds instead of silently returning empty list', async () => {
    const corrupt = app({ value: '{bad-json', version: 2 });
    const res1 = await request(corrupt.a).get('/api/v1/procurement/contracts/approval-authority/purchase/fabric');
    expect(res1.status).toBe(409);
    expect(res1.body.code).toBe('APPROVAL_AUTHORITY_INVALID');

    const badShape = app({ value: { schemaVersion: 1, userIds: 'not-an-array' }, version: 2 });
    const res2 = await request(badShape.a).get('/api/v1/procurement/contracts/approval-authority/purchase/fabric');
    expect(res2.status).toBe(409);
    expect(res2.body.code).toBe('APPROVAL_AUTHORITY_INVALID');

    const missing = app(null);
    const res3 = await request(missing.a).get('/api/v1/procurement/contracts/approval-authority/purchase/fabric');
    expect(res3.status).toBe(200);
    expect(res3.body.item).toEqual({ key: 'supplierCommitment.approvers.purchase.fabric', version: 0, userIds: [] });
  });

  it('trims/deduplicates userIds and rejects invalid or oversized userIds with 400', async () => {
    setAuthority.mockClear();
    const { a } = app();
    const ok = await request(a)
      .put('/api/v1/procurement/contracts/approval-authority/purchase/fabric')
      .send({ requestKey: 'k-trim', userIds: [' m2 ', 'm1', 'm2'], expectedConfigVersion: 0, reason: '配置' });
    expect(ok.status).toBe(200);
    expect(setAuthority).toHaveBeenCalledWith(expect.objectContaining({ userIds: ['m1', 'm2'] }));

    setAuthority.mockClear();
    const oversized = await request(a)
      .put('/api/v1/procurement/contracts/approval-authority/purchase/fabric')
      .send({ requestKey: 'k-over', userIds: ['x'.repeat(151)], expectedConfigVersion: 0, reason: '配置' });
    expect(oversized.status).toBe(400);
    expect(oversized.body.code).toBe('INVALID_INPUT');
    expect(setAuthority).not.toHaveBeenCalled();

    const nonString = await request(a)
      .put('/api/v1/procurement/contracts/approval-authority/purchase/fabric')
      .send({ requestKey: 'k-bad', userIds: [42], expectedConfigVersion: 0, reason: '配置' });
    expect(nonString.status).toBe(400);
    expect(nonString.body.code).toBe('INVALID_INPUT');
    expect(setAuthority).not.toHaveBeenCalled();
  });

  it('rate-limits PUT requests per user with 429 and Retry-After', async () => {
    actor = { userId: 'rate-u1', roles: [], permissions: [], departmentIds: [], companyId: 'c1' };
    const { a } = app();
    for (let i = 0; i < 20; i++) {
      const res = await request(a)
        .put('/api/v1/procurement/contracts/approval-authority/purchase/fabric')
        .send({ requestKey: `rl-${i}`, userIds: ['m1'], expectedConfigVersion: 0, reason: '配置' });
      expect(res.status).toBe(200);
    }
    const blocked = await request(a)
      .put('/api/v1/procurement/contracts/approval-authority/purchase/fabric')
      .send({ requestKey: 'rl-20', userIds: ['m1'], expectedConfigVersion: 0, reason: '配置' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('APPROVAL_AUTHORITY_RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    actor = { userId: 'rate-u2', roles: [], permissions: [], departmentIds: [], companyId: 'c1' };
    const otherUser = await request(a)
      .put('/api/v1/procurement/contracts/approval-authority/purchase/fabric')
      .send({ requestKey: 'rl-other', userIds: ['m1'], expectedConfigVersion: 0, reason: '配置' });
    expect(otherUser.status).toBe(200);
    actor = { userId: 'u1', roles: [], permissions: [], departmentIds: [], companyId: 'c1' };
  });
});
