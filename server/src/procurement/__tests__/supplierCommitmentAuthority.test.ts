import { beforeEach, describe, expect, it, vi } from 'vitest';

const authorizeSupplierSourcesMock = vi.fn();
const freshSupplierActorMock = vi.fn();
vi.mock('../supplierContractAccess', () => ({
  authorizeSupplierSources: (...args: any[]) => authorizeSupplierSourcesMock(...args),
  freshSupplierActor: (...args: any[]) => freshSupplierActorMock(...args),
  lockSupplierCommand: vi.fn(async () => undefined),
}));

import { SupplierContractError } from '../supplierContractPolicy';
import { normalizeSupplierApproverIds, resolveSupplierApprovers, setSupplierApprovalAuthority } from '../supplierCommitmentAuthority';
import type { SupplierSourceProof } from '../supplierContractAccess';

const SOURCES: SupplierSourceProof[] = [
  {
    orderId: 'ord-1',
    orderLineId: 'line-1',
    businessLine: 'fabric',
    mainApprovalId: 'app-1',
    mainApprovalFingerprint: 'a'.repeat(64),
    commercialFingerprint: 'b'.repeat(64),
    commercial: {},
  },
];

describe('resolveSupplierApprovers companyId forwarding', () => {
  beforeEach(() => {
    authorizeSupplierSourcesMock.mockReset();
    authorizeSupplierSourcesMock.mockResolvedValue({ actor: { userId: 'rev-1' }, sources: SOURCES });
  });

  it('forwards explicit companyId to authorizeSupplierSources', async () => {
    const tx: any = {
      systemConfig: {
        findUnique: vi.fn().mockResolvedValue({
          version: 2,
          value: { schemaVersion: 1, userIds: ['rev-1'] },
        }),
      },
      companyMember: {
        findFirst: vi.fn().mockResolvedValue({ userId: 'rev-1' }),
      },
    };
    const res = await resolveSupplierApprovers(tx, 'purchase', SOURCES, 'co-123');
    expect(res.eligibleReviewerIds).toEqual(['rev-1']);
    expect(authorizeSupplierSourcesMock).toHaveBeenCalledWith(
      tx,
      { userId: 'rev-1', permissions: [], departmentIds: [], roles: [], companyId: 'co-123' },
      ['line-1'],
      { mode: 'approve', businessGates: false },
    );
  });

  it('forwards explicit null companyId instead of omitting it', async () => {
    const tx: any = {
      systemConfig: {
        findUnique: vi.fn().mockResolvedValue({
          version: 1,
          value: { schemaVersion: 1, userIds: ['rev-1'] },
        }),
      },
      companyMember: {
        findFirst: vi.fn(),
      },
    };
    const res = await resolveSupplierApprovers(tx, 'purchase', SOURCES, null);
    expect(res.eligibleReviewerIds).toEqual(['rev-1']);
    expect(tx.companyMember.findFirst).not.toHaveBeenCalled();
    expect(authorizeSupplierSourcesMock).toHaveBeenCalledWith(
      tx,
      { userId: 'rev-1', permissions: [], departmentIds: [], roles: [], companyId: null },
      ['line-1'],
      { mode: 'approve', businessGates: false },
    );
    expect(Object.prototype.hasOwnProperty.call(authorizeSupplierSourcesMock.mock.calls[0][1], 'companyId')).toBe(true);
    expect(authorizeSupplierSourcesMock.mock.calls[0][1].companyId).toBeNull();
  });
  it('skips candidates failing with PLATFORM_IDENTITY_ONLY or COMPANY_ACCESS_DENIED', async () => {
    authorizeSupplierSourcesMock.mockImplementation(async (_tx, actor) => {
      if (actor.userId === 'rev-platform') throw new SupplierContractError('PLATFORM_IDENTITY_ONLY', 'platform', 403);
      if (actor.userId === 'rev-denied') throw new SupplierContractError('COMPANY_ACCESS_DENIED', 'denied', 403);
      return { actor, sources: SOURCES };
    });
    const tx: any = {
      systemConfig: {
        findUnique: vi.fn().mockResolvedValue({
          version: 1,
          value: { schemaVersion: 1, userIds: ['rev-platform', 'rev-denied', 'rev-ok'] },
        }),
      },
      companyMember: {
        findFirst: vi.fn().mockResolvedValue({ userId: 'ok' }),
      },
    };
    const res = await resolveSupplierApprovers(tx, 'purchase', SOURCES, 'co-123');
    expect(res.eligibleReviewerIds).toEqual(['rev-ok']);
  });
});

describe('supplier approval authority input validation and actor check', () => {
  beforeEach(() => {
    freshSupplierActorMock.mockReset();
    freshSupplierActorMock.mockImplementation(async (_tx, prior) => ({
      userId: prior.userId,
      roles: ['admin'],
      permissions: ['dictionary:write', 'procurement:approve'],
      departmentIds: [],
      companyId: prior.companyId ?? null,
    }));
  });

  it('trims, deduplicates, and deterministically sorts approver IDs', () => {
    expect(normalizeSupplierApproverIds([' u2 ', 'u1', 'u2', 'U3'])).toEqual(['U3', 'u1', 'u2']);
    expect(normalizeSupplierApproverIds([])).toEqual([]);
  });

  it.each([
    { bad: 'not-array' },
    { bad: [''] },
    { bad: ['   '] },
    { bad: [123] },
    { bad: ['x'.repeat(151)] },
    { bad: Array.from({ length: 101 }, (_, i) => `u-${i}`) },
  ])('rejects invalid approver ID list %# with 400 INVALID_INPUT', ({ bad }) => {
    expect(() => normalizeSupplierApproverIds(bad)).toThrowError(expect.objectContaining({
      code: 'INVALID_INPUT',
      statusCode: 400,
    }));
  });

  it('trims/deduplicates userIds and avoids duplicate config freshSupplierActor call', async () => {
    const upsert = vi.fn(async ({ create }) => ({ id: create.id, version: create.version, value: create.value }));
    const createHistory = vi.fn(async () => ({}));
    const tx: any = {
      $queryRaw: vi.fn(async () => [{ ok: 1 }]),
      supplierContractCommandReceipt: {
        findUnique: vi.fn(async () => null),
        create: vi.fn(async () => ({})),
      },
      systemConfig: {
        findUnique: vi.fn(async () => null),
        upsert,
      },
      systemConfigHistory: { create: createHistory },
      companyMember: { findFirst: vi.fn(async () => ({ userId: 'rev-1' })) },
    };
    const prisma: any = { $transaction: async (fn: any) => fn(tx) };
    const result = await setSupplierApprovalAuthority({
      prisma,
      actor: { userId: 'admin-1', roles: ['admin'], permissions: ['dictionary:write'], departmentIds: [], companyId: 'co-1' },
      kind: 'purchase',
      family: 'fabric',
      requestKey: 'req-1',
      userIds: [' rev-2 ', 'rev-1', 'rev-2'],
      expectedConfigVersion: 0,
      reason: '配置审批人',
    });
    expect(result.ok).toBe(true);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ value: { schemaVersion: 1, userIds: ['rev-1', 'rev-2'] } }),
    }));
    const configCalls = freshSupplierActorMock.mock.calls.filter(call => call[2] === 'config');
    expect(configCalls).toHaveLength(1);
    expect(freshSupplierActorMock.mock.calls.filter(call => call[2] === 'approve')).toHaveLength(2);
  });

  it('rejects oversized userId with 400 before opening a transaction', async () => {
    const prisma: any = { $transaction: vi.fn() };
    await expect(setSupplierApprovalAuthority({
      prisma,
      actor: { userId: 'admin-1', roles: ['admin'], permissions: ['dictionary:write'], departmentIds: [], companyId: 'co-1' },
      kind: 'purchase',
      family: 'fabric',
      requestKey: 'req-2',
      userIds: ['a'.repeat(151)],
      expectedConfigVersion: 0,
      reason: '配置审批人',
    })).rejects.toMatchObject({ code: 'INVALID_INPUT', statusCode: 400 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
