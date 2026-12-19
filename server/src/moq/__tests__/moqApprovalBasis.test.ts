import { describe, expect, it, vi } from 'vitest';
import { buildActualMoqLines, findCurrentMoqApproval, hashMoqBasis } from '../moqApprovalBasis';
import { runWithCompanyContext } from '../../auth/requestCompanyContext';
import { moqApprovalFingerprint } from '../../orderChanges/quantityPlanMoqGate';

const COMPANY_A = '00000000-0000-4000-8000-00000000000a';
const COMPANY_B = '00000000-0000-4000-8000-00000000000b';

function makeMoqApprovalDb(roles: any[], options?: { companyCount?: number; memberActive?: boolean }) {
  const basis = { lines: [{ quantity: '100', unit: 'M', productAssetId: 'asset-a' }], customerRelationId: null };
  const basisHash = hashMoqBasis(basis);
  const payload = { moqBasisVersion: 1, moqBasis: basis, moqBasisHash: basisHash, contentFingerprint: '' };
  payload.contentFingerprint = moqApprovalFingerprint(payload);
  const decidedAt = new Date('2026-11-01T00:00:00.000Z');
  const approval = {
    id: 'ar-moq-1',
    targetType: 'Order',
    targetId: 'order-1',
    actionType: 'order:moq-exemption',
    status: 'approved',
    requesterId: 'u-sales',
    reviewerId: 'u-head',
    bossFinalBypassBy: 'u-boss',
    decidedAt,
    payload,
  };
  const audit = {
    actorId: 'u-boss',
    detail: {
      approvalDecisionFact: {
        schemaVersion: 1,
        decisionActorId: 'u-boss',
        status: 'approved',
        actionType: approval.actionType,
        targetType: approval.targetType,
        targetId: approval.targetId,
        decidedAt: decidedAt.toISOString(),
        contentFingerprint: payload.contentFingerprint,
      },
    },
  };
  const db: any = {
    approvalRequest: { findMany: vi.fn(async () => [approval]) },
    auditLog: { findMany: vi.fn(async () => [audit]) },
    userRole: { findMany: vi.fn(async () => roles) },
    userAccount: { findUnique: vi.fn(async () => ({ status: 'active', deletedAt: null })) },
    companyMember: { findFirst: vi.fn(async () => (options?.memberActive === false ? null : { id: 'cm-1' })) },
    quotation: { findFirst: vi.fn(async () => null) },
    ...(options?.companyCount !== undefined ? { company: { count: vi.fn(async () => options.companyCount) } } : {}),
  };
  const check = { basisHash, lines: [{ unresolvedReason: null }] };
  return { db, check, approvalId: approval.id };
}

describe('MOQ exact source fingerprint', () => {
  it('preserves canonical equality but binds actual quantity and source identity', () => {
    const before = { lines: [{ quantity: '100', unit: 'M', productAssetId: 'asset-a' }], customerRelationId: null };
    expect(hashMoqBasis(before)).toBe(hashMoqBasis({ customerRelationId: null, lines: [{ productAssetId: 'asset-a', unit: 'M', quantity: '100' }] }));
    expect(hashMoqBasis(before)).not.toBe(hashMoqBasis({ ...before, lines: [{ ...before.lines[0], quantity: '99' }] }));
    expect(hashMoqBasis(before)).not.toBe(hashMoqBasis({ ...before, lines: [{ ...before.lines[0], productAssetId: 'asset-b' }] }));
  });
  it('wraps asynchronous SKU-source read failure instead of leaking storage details', async () => {
    const db = { productAsset: { findMany: vi.fn().mockRejectedValue(new Error('PRIVATE_SQL_BYTES')) } };
    await expect(buildActualMoqLines(db, [{ quantity: '100', unit: 'M', fabricCode: 'real-sku' }])).rejects.toMatchObject({ code: 'MOQ_SOURCE_UNAVAILABLE', message: 'MOQ 实际商品来源暂时无法核验' });
  });
  it('scopes bossFinalBypassBy role check by companyId and rejects cross-tenant or custom roles', async () => {
    const valid = makeMoqApprovalDb([{ roleId: `role-super-admin@${COMPANY_A}`, role: { companyId: COMPANY_A, code: 'role-super-admin', isSystem: true } }]);
    await expect(runWithCompanyContext(COMPANY_A, () => findCurrentMoqApproval(valid.db, 'Order', 'order-1', valid.check))).resolves.toBe(valid.approvalId);
    expect(valid.db.userRole.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 'u-boss', role: { companyId: COMPANY_A, code: { in: ['role-super-admin'] }, isSystem: true } },
    }));

    const otherTenant = makeMoqApprovalDb([{ roleId: `role-super-admin@${COMPANY_B}`, role: { companyId: COMPANY_B, code: 'role-super-admin', isSystem: true } }]);
    await expect(runWithCompanyContext(COMPANY_A, () => findCurrentMoqApproval(otherTenant.db, 'Order', 'order-1', otherTenant.check))).resolves.toBeNull();

    const customRole = makeMoqApprovalDb([{ roleId: `custom@${COMPANY_A}`, role: { companyId: COMPANY_A, code: 'role-super-admin', isSystem: false } }]);
    await expect(runWithCompanyContext(COMPANY_A, () => findCurrentMoqApproval(customRole.db, 'Order', 'order-1', customRole.check))).resolves.toBeNull();

    const bareLegacy = makeMoqApprovalDb([{ roleId: 'role-super-admin' }]);
    await expect(runWithCompanyContext(COMPANY_A, () => findCurrentMoqApproval(bareLegacy.db, 'Order', 'order-1', bareLegacy.check))).resolves.toBeNull();

    const noMember = makeMoqApprovalDb([{ roleId: `role-super-admin@${COMPANY_A}`, role: { companyId: COMPANY_A, code: 'role-super-admin', isSystem: true } }], { memberActive: false });
    await expect(runWithCompanyContext(COMPANY_A, () => findCurrentMoqApproval(noMember.db, 'Order', 'order-1', noMember.check))).resolves.toBeNull();
  });
  it('fails closed when company context is missing in multi-tenant mode', async () => {
    const multiTenant = makeMoqApprovalDb([{ roleId: `role-super-admin@${COMPANY_A}`, role: { companyId: COMPANY_A, code: 'role-super-admin', isSystem: true } }], { companyCount: 2 });
    await expect(findCurrentMoqApproval(multiTenant.db, 'Order', 'order-1', multiTenant.check)).resolves.toBeNull();
    expect(multiTenant.db.approvalRequest.findMany).not.toHaveBeenCalled();

    const explicitNull = makeMoqApprovalDb([{ roleId: 'role-super-admin' }]);
    await expect(runWithCompanyContext(null, () => findCurrentMoqApproval(explicitNull.db, 'Order', 'order-1', explicitNull.check))).resolves.toBeNull();
    expect(explicitNull.db.approvalRequest.findMany).not.toHaveBeenCalled();
  });
});
