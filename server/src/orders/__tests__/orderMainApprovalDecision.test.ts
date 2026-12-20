import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
const auth = vi.hoisted(() => ({ actor: { userId: 'lead', roles: ['sales_manager'], permissions: ['orders:read', 'orders:write'] }, visible: true }));
vi.mock('../orderLineWriteAccess', async original => ({ ...await original<typeof import('../orderLineWriteAccess')>(),
  currentOrderLineWriteActor: vi.fn(async () => auth.actor), freshOrderLineScope: vi.fn(async () => ({})) }));
vi.mock('../orderLifecycleService', () => ({ evaluateOrderConfirmGates: vi.fn(async () => ({ allowed: true })) }));
vi.mock('../../entities/sync', () => ({ syncOrderEntityReferences: vi.fn(async () => undefined) }));
vi.mock('../../events/businessEventBus', () => ({ persistBusinessEventInTransaction: vi.fn(async () => undefined), publishBusinessEvent: vi.fn(async () => undefined) }));
import { evaluateOrderConfirmGates } from '../orderLifecycleService';
import { createOrderMainApprovalService } from '../orderMainApprovalService';
import { orderMainSnapshotFingerprint } from '../orderMainApprovalEvidence';
import { approvalReviewContentVersion } from '../../approvals/approvalReviewContent';
import * as tokenHelpers from '../../auth/tokenHelpers';
function fixture() {
  const order = { id: 'order', ownerId: 'lead', status: 'Pending', type: 'fabric', businessLine: 'fabric', deletedAt: null,
    lines: [{ id: 'line', orderId: 'order', quantity: '100', unit: 'M' }] };
  const snapshot = structuredClone({ order, businessLine: 'fabric' });
  const approval: any = { id: 'approval', targetId: 'order', targetType: 'Order', actionType: 'order:main_approval', requesterId: 'lead',
    eligibleReviewerIds: ['lead'], status: 'pending', reviewerId: null, createdAt: new Date(),
    payload: { schemaVersion: 1, round: 1, businessLine: 'fabric', snapshot, contentFingerprintAlgorithm: 'canonical_v1', contentFingerprint: orderMainSnapshotFingerprint(snapshot) } };
  const audits: any[] = [];
  const tx: any = { $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
    orderApprovalAuthority: { findMany: vi.fn(async () => [{ userId: 'lead' }]), updateMany: vi.fn(async () => ({ count: 1 })), findFirst: vi.fn(async () => null), create: vi.fn(async () => ({})) },
    userAccount: { findMany: vi.fn(async () => [{ id: 'lead' }]) },
    order: { findUnique: vi.fn(async () => order), findFirst: vi.fn(async () => auth.visible ? order : null), findUniqueOrThrow: vi.fn(async () => order),
      updateMany: vi.fn(async ({ data }) => { Object.assign(order, data); return { count: 1 }; }) },
    approvalRequest: { findUnique: vi.fn(async () => approval),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }) => data),
      updateMany: vi.fn(async ({ where, data }) => { if (approval.status !== where.status) return { count: 0 }; Object.assign(approval, data); return { count: 1 }; }),
      findMany: vi.fn(async () => [approval]) },
    orderStatusTransition: { create: vi.fn(async () => ({})) },
    auditLog: { create: vi.fn(async ({ data }) => { audits.push(data); return data; }),
      findFirst: vi.fn(async ({ where }) => audits.find(row => row.actorId === where.actorId && row.action === where.action
        && (!where.targetId || row.targetId === where.targetId) && (!where.detail || row.detail.after.requestKey === where.detail.equals)) ?? null) } };
  const db: any = { ...tx, $transaction: vi.fn(async run => run(tx)) };
  const command = { approvalId: 'approval', actorId: 'lead', decision: 'rejected' as const, trustedActor: auth.actor as any,
    rejectionReason: '合同交期不一致', requestedChanges: '逐条核对交期并重新提交', reviewContentVersion: approvalReviewContentVersion(approval) };
  return { db, tx, order, approval, audits, command };
}
beforeEach(() => {
  auth.actor = { userId: 'lead', roles: ['sales_manager'], permissions: ['orders:read', 'orders:write'] };
  auth.visible = true;
  vi.mocked(evaluateOrderConfirmGates).mockReset().mockResolvedValue({ allowed: true, creditExceptionPass: null });
});
describe('main approval first decision and explicit correction facts', () => {
  it('records separate reason and requested changes without allowing a note to substitute either field', async () => {
    const f = fixture(), service = createOrderMainApprovalService(f.db);
    await expect(service.decide({ ...f.command, rejectionReason: '', note: 'a combined note is not two facts' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(f.tx.approvalRequest.updateMany).not.toHaveBeenCalled();
    const frozen = JSON.stringify(f.approval.payload);
    const result = await service.decide(f.command);
    expect(result).toMatchObject({ status: 'rejected', reviewerId: 'lead', rejectionReason: f.command.rejectionReason, requestedChanges: f.command.requestedChanges });
    expect(f.order.status).toBe('Pending'); expect(JSON.stringify(f.approval.payload)).toBe(frozen);
    expect(f.audits.at(-1).detail.after).toMatchObject({ rejectionReason: f.command.rejectionReason, requestedChanges: f.command.requestedChanges });
  });
  it('allows a qualified business leader to approve their own order once', async () => {
    const f = fixture();
    const result = await createOrderMainApprovalService(f.db).decide({ ...f.command, decision: 'approved' });
    expect(result).toMatchObject({ requesterId: 'lead', reviewerId: 'lead', status: 'approved' });
    expect(f.order.status).toBe('Confirmed'); expect(f.tx.orderStatusTransition.create).toHaveBeenCalledTimes(1);
    await expect(createOrderMainApprovalService(f.db).decide({ ...f.command, decision: 'approved' })).rejects.toMatchObject({ code: 'APPROVAL_ALREADY_DECIDED' });
    expect(f.tx.orderStatusTransition.create).toHaveBeenCalledTimes(1);
  });
  it('P1-11: runs evaluateOrderConfirmGates inside the Serializable tx after locks and guards, never before', async () => {
    const f = fixture(), service = createOrderMainApprovalService(f.db);
    await service.decide({ ...f.command, decision: 'approved' });
    expect(evaluateOrderConfirmGates).toHaveBeenCalledTimes(1);
    expect(evaluateOrderConfirmGates).toHaveBeenCalledWith({ prisma: f.tx, orderId: 'order', actorId: 'lead', logScope: 'order:main-approval', autoCreateApprovals: false, companyId: undefined });
    expect(f.tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(evaluateOrderConfirmGates).mock.invocationCallOrder[0]);
    expect(vi.mocked(evaluateOrderConfirmGates).mock.invocationCallOrder[0]).toBeLessThan(f.tx.approvalRequest.updateMany.mock.invocationCallOrder[0]);

    // Stale/empty reviewContentVersion or drifted content must not invoke gate checks at all
    const f2 = fixture();
    vi.mocked(evaluateOrderConfirmGates).mockClear();
    await expect(createOrderMainApprovalService(f2.db).decide({ ...f2.command, decision: 'approved', reviewContentVersion: '' })).rejects.toMatchObject({ code: 'ORDER_APPROVAL_CONTENT_CHANGED' });
    f2.order.lines[0].quantity = '999';
    await expect(createOrderMainApprovalService(f2.db).decide({ ...f2.command, decision: 'approved' })).rejects.toMatchObject({ code: 'ORDER_APPROVAL_CONTENT_CHANGED' });
    expect(evaluateOrderConfirmGates).not.toHaveBeenCalled();

    // Gate failure throws inside tx and leaves approval/order untouched (503 for CREDIT_CHECK_FAILED)
    f2.order.lines[0].quantity = '100';
    vi.mocked(evaluateOrderConfirmGates).mockResolvedValueOnce({ allowed: false, error: { code: 'CREDIT_CHECK_FAILED', message: 'db timeout' } });
    await expect(createOrderMainApprovalService(f2.db).decide({ ...f2.command, decision: 'approved' })).rejects.toMatchObject({ code: 'CREDIT_CHECK_FAILED', statusCode: 503 });
    expect(f2.tx.approvalRequest.updateMany).not.toHaveBeenCalled();
    expect(f2.tx.order.updateMany).not.toHaveBeenCalled();
  });
  it('P1-12: submit maps serialization conflicts to 409; withdraw logs companyId; replace logs before; canApprove aligns with orders:write', async () => {
    const f = fixture(), service = createOrderMainApprovalService(f.db);
    // withdraw logs explicit companyId
    const withdrawActor = { ...auth.actor, companyId: 'co-1' } as any;
    auth.actor = withdrawActor;
    await service.withdraw({ approvalId: 'approval', actor: withdrawActor, requestKey: 'wk-co', reviewContentVersion: f.command.reviewContentVersion, reason: '补充合同' });
    expect(f.audits.at(-1).companyId).toBe('co-1');

    // replaceAuthorityConfig logs before snapshot (using injected canApprove to test audit payload)
    f.tx.orderApprovalAuthority.findMany.mockResolvedValueOnce([{ userId: 'old-lead' }]).mockResolvedValueOnce([{ userId: 'lead', user: { id: 'lead', displayName: 'L', email: 'l@x.test' } }]);
    await createOrderMainApprovalService(f.db, { canApprove: async () => true }).replaceAuthorityConfig({ businessLine: 'fabric', userIds: ['lead'], actorId: 'lead', companyId: 'co-1' });
    expect(f.audits.at(-1).detail.before).toEqual({ businessLine: 'fabric', userIds: ['old-lead'] });
    expect(f.audits.at(-1).detail.after).toEqual({ businessLine: 'fabric', userIds: ['lead'] });

    // default canApproveOrders rejects globalBusinessScope=true without orders:write
    const loadSpy = vi.spyOn(tokenHelpers, 'loadUserWithRoles').mockResolvedValueOnce({ id: 'boss-ro', status: 'active', deletedAt: null } as any);
    const buildSpy = vi.spyOn(tokenHelpers, 'buildLoadedAuthTokenPayload').mockResolvedValueOnce({ userId: 'boss-ro', roles: ['owner'], permissions: ['orders:read'], permissionCeiling: ['orders:read'], departmentIds: [], authorizationLoaded: true, globalBusinessScope: true } as any);
    await expect(service.replaceAuthorityConfig({ businessLine: 'fabric', userIds: ['lead'], actorId: 'lead', companyId: 'co-1' })).rejects.toMatchObject({ code: 'ORDER_APPROVAL_AUTHORITY_INVALID_USER' });
    loadSpy.mockRestore(); buildSpy.mockRestore();

    // default canApproveOrders fails closed when companyId is missing (never skips orders:write check)
    const loadNoCo = vi.spyOn(tokenHelpers, 'loadUserWithRoles').mockResolvedValueOnce({ id: 'ro-user', status: 'active', deletedAt: null } as any);
    const buildNoCo = vi.spyOn(tokenHelpers, 'buildLoadedAuthTokenPayload').mockResolvedValueOnce({ userId: 'ro-user', roles: ['sales'], permissions: ['orders:read'], departmentIds: [], authorizationLoaded: true } as any);
    await expect(service.replaceAuthorityConfig({ businessLine: 'fabric', userIds: ['lead'], actorId: 'lead', companyId: null })).rejects.toMatchObject({ code: 'ORDER_APPROVAL_AUTHORITY_INVALID_USER' });
    loadNoCo.mockRestore(); buildNoCo.mockRestore();

    // multi-tenant replaceAuthorityConfig rejects null companyId before updating rows
    f.tx.company = { count: vi.fn(async () => 1) };
    await expect(service.replaceAuthorityConfig({ businessLine: 'fabric', userIds: ['lead'], actorId: 'lead', companyId: null })).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    delete f.tx.company;

    // submit locks Order and maps P2034 to 409 ORDER_APPROVAL_CONFLICT
    f.db.$transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('conflict', { code: 'P2034', clientVersion: 'unit' }));
    await expect(service.submit('order', 'lead', withdrawActor)).rejects.toMatchObject({ code: 'ORDER_APPROVAL_CONFLICT', statusCode: 409 });
  });
  it('P1-12: verifies legacy_verified approval using canonical snapshot fingerprint regardless of key ordering', async () => {
    const f = fixture();
    const crypto = await import('crypto');
    const legacySnapshot = { order: f.order, businessLine: 'fabric' };
    f.approval.payload = { schemaVersion: 1, round: 1, businessLine: 'fabric',
      snapshot: { businessLine: 'fabric', order: { lines: [{ unit: 'M', quantity: '100', orderId: 'order', id: 'line' }], deletedAt: null, businessLine: 'fabric', type: 'fabric', status: 'Pending', ownerId: 'lead', id: 'order' } },
      contentFingerprint: crypto.createHash('sha256').update(JSON.stringify(legacySnapshot)).digest('hex') };
    const result = await createOrderMainApprovalService(f.db).decide({ ...f.command, reviewContentVersion: approvalReviewContentVersion(f.approval) });
    expect(result.status).toBe('rejected');
  });
  it('fails a stale reviewed version, current source withdrawal and role-only grants before any decision write', async () => {
    const f = fixture(), service = createOrderMainApprovalService(f.db);
    await expect(service.decide({ ...f.command, reviewContentVersion: '0'.repeat(64) })).rejects.toMatchObject({ code: 'ORDER_APPROVAL_CONTENT_CHANGED' });
    auth.visible = false;
    await expect(service.decide(f.command)).rejects.toMatchObject({ code: 'APPROVAL_NOT_FOUND', statusCode: 404 });
    auth.visible = true; auth.actor.permissions = ['orders:read'];
    await expect(service.decide(f.command)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.tx.approvalRequest.updateMany).not.toHaveBeenCalled();
  });
  it('maps a real serialization conflict to a readback without running a second decision', async () => {
    const f = fixture();
    f.db.$transaction.mockImplementationOnce(async () => { f.approval.status = 'approved'; f.approval.reviewerId = 'another-lead';
      throw new Prisma.PrismaClientKnownRequestError('serialization conflict', { code: 'P2034', clientVersion: 'unit' }); });
    await expect(createOrderMainApprovalService(f.db).decide(f.command)).rejects.toMatchObject({ code: 'APPROVAL_ALREADY_DECIDED', statusCode: 409 });
    expect(f.db.$transaction).toHaveBeenCalledTimes(1); expect(f.tx.approvalRequest.updateMany).not.toHaveBeenCalled();
  });
  it('withdraws with immutable original receipt and cannot replay a changed reason or revoke a completed decision', async () => {
    const f = fixture(), service = createOrderMainApprovalService(f.db);
    const input = { approvalId: 'approval', actor: auth.actor as any, requestKey: 'withdraw-original', reviewContentVersion: f.command.reviewContentVersion, reason: '补充准确销售合同附件' };
    const before = JSON.stringify(f.approval.payload);
    const first = await service.withdraw(input), replay = await service.withdraw(input);
    expect(first.item.status).toBe('cancelled'); expect(replay.replayed).toBe(true); expect(replay.commandAck).toEqual(first.commandAck);
    expect(JSON.stringify(f.approval.payload)).toBe(before); expect(f.tx.approvalRequest.updateMany).toHaveBeenCalledTimes(1);
    await expect(service.withdraw({ ...input, reason: '另一撤回原因' })).rejects.toMatchObject({ code: 'ORDER_APPROVAL_CONFLICT' });
    await expect(service.withdraw({ ...input, requestKey: 'different-new-key' })).rejects.toMatchObject({ code: 'APPROVAL_ALREADY_DECIDED' });
  });
  it('W150: returns 404 APPROVAL_NOT_FOUND for invisible orders before locking, status, version, or assignee checks', async () => {
    const f = fixture(), service = createOrderMainApprovalService(f.db);
    auth.visible = false;
    f.approval.status = 'approved';
    f.approval.eligibleReviewerIds = ['other-lead'];
    await expect(service.decide({ ...f.command, decision: 'approved', reviewContentVersion: '0'.repeat(64) }))
      .rejects.toMatchObject({ code: 'APPROVAL_NOT_FOUND', statusCode: 404 });
    expect(f.tx.$queryRaw).not.toHaveBeenCalled();
    expect(f.tx.approvalRequest.updateMany).not.toHaveBeenCalled();

    // Also when pending and unassigned
    f.approval.status = 'pending';
    await expect(service.decide({ ...f.command, decision: 'approved' }))
      .rejects.toMatchObject({ code: 'APPROVAL_NOT_FOUND', statusCode: 404 });
    expect(f.tx.$queryRaw).not.toHaveBeenCalled();
    expect(f.tx.approvalRequest.updateMany).not.toHaveBeenCalled();
  });
  it('W150: conflict catch re-checks order visibility and returns 404 APPROVAL_NOT_FOUND instead of 409 for invisible orders', async () => {
    const f = fixture(), service = createOrderMainApprovalService(f.db);
    f.db.$transaction.mockImplementationOnce(async () => {
      f.approval.status = 'approved';
      auth.visible = false;
      throw new Prisma.PrismaClientKnownRequestError('serialization conflict', { code: 'P2034', clientVersion: 'unit' });
    });
    await expect(service.decide(f.command)).rejects.toMatchObject({ code: 'APPROVAL_NOT_FOUND', statusCode: 404 });
    expect(f.db.$transaction).toHaveBeenCalledTimes(1);
    expect(f.tx.approvalRequest.updateMany).not.toHaveBeenCalled();

    // Pending conflict on invisible order must also return 404, never 409 ORDER_APPROVAL_CONFLICT
    const f2 = fixture();
    f2.db.$transaction.mockImplementationOnce(async () => {
      auth.visible = false;
      throw new Prisma.PrismaClientKnownRequestError('serialization conflict', { code: 'P2034', clientVersion: 'unit' });
    });
    await expect(createOrderMainApprovalService(f2.db).decide(f2.command)).rejects.toMatchObject({ code: 'APPROVAL_NOT_FOUND', statusCode: 404 });
  });
  it('W150: writes companyId on both approve and reject audit logs', async () => {
    const approveFix = fixture();
    const tenantActor = { ...auth.actor, companyId: 'co-approve' } as any;
    auth.actor = tenantActor;
    await createOrderMainApprovalService(approveFix.db).decide({ ...approveFix.command, decision: 'approved', trustedActor: tenantActor });
    expect(approveFix.audits.find(row => row.action === 'transition_order_status')?.companyId).toBe('co-approve');
    expect(approveFix.audits.find(row => row.action === 'approve_order_main_approval')?.companyId).toBe('co-approve');

    const rejectFix = fixture();
    const rejectActor = { ...auth.actor, companyId: 'co-reject' } as any;
    auth.actor = rejectActor;
    await createOrderMainApprovalService(rejectFix.db).decide({ ...rejectFix.command, decision: 'rejected', trustedActor: rejectActor });
    expect(rejectFix.audits.find(row => row.action === 'reject_order_main_approval')?.companyId).toBe('co-reject');
  });
  it('W150: enforces live orders:read (including permissionCeiling) and order visibility on listHistory', async () => {
    const f = fixture(), service = createOrderMainApprovalService(f.db);
    await expect(service.listHistory('order')).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND', statusCode: 404 });
    expect(f.tx.approvalRequest.findMany).not.toHaveBeenCalled();

    const loadSpy = vi.spyOn(tokenHelpers, 'loadUserWithRoles').mockResolvedValue({ id: 'lead', status: 'active', deletedAt: null } as any);
    const buildSpy = vi.spyOn(tokenHelpers, 'buildLoadedAuthTokenPayload');
    try {
      // Missing orders:read rejected
      buildSpy.mockResolvedValueOnce({ userId: 'lead', roles: ['sales'], permissions: ['products:read'], departmentIds: [], authorizationLoaded: true } as any);
      await expect(service.listHistory('order', { userId: 'lead', permissions: ['orders:read'] } as any)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(f.tx.approvalRequest.findMany).not.toHaveBeenCalled();

      // Bounded permissionCeiling revokes orders:read
      buildSpy.mockResolvedValueOnce({ userId: 'lead', roles: ['sales_manager'], permissions: ['orders:read', 'orders:write'], departmentIds: [], authorizationLoaded: true } as any);
      await expect(service.listHistory('order', { userId: 'lead', permissionCeiling: ['products:read'] } as any)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(f.tx.approvalRequest.findMany).not.toHaveBeenCalled();

      // Invisible order returns 404
      buildSpy.mockResolvedValueOnce({ userId: 'lead', roles: ['sales_manager'], permissions: ['orders:read'], departmentIds: [], authorizationLoaded: true } as any);
      auth.visible = false;
      await expect(service.listHistory('order', { userId: 'lead', permissions: ['orders:read'] } as any)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND', statusCode: 404 });
      expect(f.tx.approvalRequest.findMany).not.toHaveBeenCalled();

      // Authorized and visible succeeds
      buildSpy.mockResolvedValueOnce({ userId: 'lead', roles: ['sales_manager'], permissions: ['orders:read'], departmentIds: [], authorizationLoaded: true } as any);
      auth.visible = true;
      const rows = await service.listHistory('order', { userId: 'lead', permissions: ['orders:read'] } as any);
      expect(rows).toHaveLength(1);
      expect(f.tx.approvalRequest.findMany).toHaveBeenCalledTimes(1);
    } finally {
      loadSpy.mockRestore();
      buildSpy.mockRestore();
    }
  });
});
