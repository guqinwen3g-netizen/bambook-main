import { beforeEach, describe, expect, it, vi } from 'vitest';

const authorizeSupplierSourcesMock = vi.fn();
vi.mock('../supplierContractAccess', () => ({
  authorizeSupplierSources: (...args: any[]) => authorizeSupplierSourcesMock(...args),
  freshSupplierActor: vi.fn(),
}));

import { resolveSupplierApprovers } from '../supplierCommitmentAuthority';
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
});
