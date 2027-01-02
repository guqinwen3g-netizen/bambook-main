import crypto from 'crypto';
import type { TokenPayload } from '../auth/service';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';
import { loadOrderQueryReadAccess } from './orderQueryReadAccess';
import { businessError } from '../shared/errorCodes';

export type FrozenOrderEvidenceStatus = 'verified' | 'legacy_verified' | 'legacy_unverifiable';
const json = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item));
const digest = (value: unknown) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
export const orderMainSnapshotFingerprint = (value: unknown) => digest(canonical(json(value)));

/** JSONB key order cannot authenticate a legacy JSON.stringify fingerprint.
 * Reconstruct only the original Prisma scalar ordering, then require a real
 * digest match. We never rewrite or mark an unverifiable old snapshot verified. */
export function verifyOrderMainFrozenEvidence(approval: any, currentOrder: any): FrozenOrderEvidenceStatus {
  const payload = approval.payload;
  const snapshot = payload?.snapshot;
  if (!snapshot?.order || snapshot.order.id !== approval.targetId || !Array.isArray(snapshot.order.lines)
    || !['fabric', 'garment'].includes(payload.businessLine) || snapshot.businessLine !== payload.businessLine
    || typeof payload.contentFingerprint !== 'string') throw businessError('CONFLICT', '审批冻结订单原件不完整，无法安全审阅。');
  if (payload.contentFingerprintAlgorithm === 'canonical_v1') {
    if (orderMainSnapshotFingerprint(snapshot) !== payload.contentFingerprint) throw businessError('CONFLICT', '审批冻结原件的指纹不匹配，已阻止审阅与决定。');
    return 'verified';
  }
  if (payload.contentFingerprintAlgorithm != null) throw businessError('CONFLICT', '审批冻结原件使用未知指纹格式。');
  const ordered = (frozen: any, live: any) => {
    if (!live) return frozen;
    const keys = [...Object.keys(live).filter(key => Object.prototype.hasOwnProperty.call(frozen, key)), ...Object.keys(frozen).filter(key => !Object.prototype.hasOwnProperty.call(live, key))];
    return Object.fromEntries(keys.map(key => [key, frozen[key]]));
  };
  const source = ordered(snapshot.order, currentOrder);
  source.lines = snapshot.order.lines.map((line: any) => ordered(line, currentOrder?.lines?.find((row: any) => row.id === line.id) ?? currentOrder?.lines?.[0]));
  return digest({ order: source, businessLine: snapshot.businessLine }) === payload.contentFingerprint ? 'legacy_verified' : 'legacy_unverifiable';
}

function auditRowTimeMs(row: any): number {
  const v = row?.createdAt;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const parsed = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}
function pickNewerAuditRow(a: any, b: any): any {
  if (!a) return b ?? null;
  if (!b) return a;
  const ta = auditRowTimeMs(a), tb = auditRowTimeMs(b);
  if (tb > ta) return b;
  if (ta > tb) return a;
  return String(b.id ?? '') > String(a.id ?? '') ? b : a;
}

export async function readOrderMainRejection(tx: any, approval: any) {
  if (approval.status !== 'rejected') return { rejectionReason: null, requestedChanges: null };
  const expectedReviewer = typeof approval.reviewerId === 'string' && approval.reviewerId.trim() ? approval.reviewerId.trim() : '';
  if (!expectedReviewer || expectedReviewer === SYSTEM_AUDIT_ACTOR) return { rejectionReason: null, requestedChanges: null };
  const baseWhere = { targetType: 'ApprovalRequest', targetId: approval.id, action: 'reject_order_main_approval' };
  const orderBy = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
  let audit: any = null;
  if (typeof tx.auditLog?.findMany === 'function') {
    const rows = await tx.auditLog.findMany({
      where: { ...baseWhere, actorId: { in: expectedReviewer === SYSTEM_AUDIT_ACTOR ? [SYSTEM_AUDIT_ACTOR] : [expectedReviewer, SYSTEM_AUDIT_ACTOR] } },
      orderBy,
      take: 51,
    });
    if (Array.isArray(rows) && rows.length > 50) {
      throw Object.assign(new Error('主单审批退回审计取证超出安全上限，请联系管理员核对'), { code: 'AUDIT_EVIDENCE_OVERFLOW', status: 503, statusCode: 503 });
    }
    for (const row of Array.isArray(rows) ? rows : []) {
      const rowActor = typeof row?.actorId === 'string' ? row.actorId.trim() : '';
      const claimActor = typeof row?.detail?.unknownActorClaim === 'string' ? row.detail.unknownActorClaim.trim() : '';
      const matched = (expectedReviewer !== SYSTEM_AUDIT_ACTOR && rowActor === expectedReviewer)
        || (rowActor === SYSTEM_AUDIT_ACTOR && claimActor === expectedReviewer);
      if (matched) audit = pickNewerAuditRow(audit, row);
    }
  } else {
    const directAuditRaw = expectedReviewer !== SYSTEM_AUDIT_ACTOR
      ? await tx.auditLog.findFirst({ where: { ...baseWhere, actorId: expectedReviewer }, orderBy })
      : null;
    const directActor = directAuditRaw?.actorId === undefined
      ? expectedReviewer
      : (typeof directAuditRaw.actorId === 'string' ? directAuditRaw.actorId.trim() : '');
    const directAudit = directAuditRaw && expectedReviewer !== SYSTEM_AUDIT_ACTOR && directActor === expectedReviewer ? directAuditRaw : null;
    const sysAuditRaw = await tx.auditLog.findFirst({
      where: { ...baseWhere, actorId: SYSTEM_AUDIT_ACTOR, detail: { path: ['unknownActorClaim'], equals: expectedReviewer } },
      orderBy,
    });
    const sysClaim = typeof sysAuditRaw?.detail?.unknownActorClaim === 'string' ? sysAuditRaw.detail.unknownActorClaim.trim() : '';
    const sysActorOk = sysAuditRaw && (sysAuditRaw.actorId === undefined || (typeof sysAuditRaw.actorId === 'string' && sysAuditRaw.actorId.trim() === SYSTEM_AUDIT_ACTOR));
    const sysAudit = sysActorOk && sysClaim === expectedReviewer ? sysAuditRaw : null;
    audit = pickNewerAuditRow(directAudit, sysAudit);
  }
  const values = audit?.detail?.after;
  return { rejectionReason: typeof values?.rejectionReason === 'string' ? values.rejectionReason : null,
    requestedChanges: typeof values?.requestedChanges === 'string' ? values.requestedChanges : null };
}

export async function readOrderMainWithdrawal(tx: any, approval: any) {
  const unknown = { withdrawnBy: null, withdrawnAt: null, withdrawalReason: null };
  if (approval.status !== 'cancelled') return unknown;
  const baseWhere = { targetType: 'ApprovalRequest', targetId: approval.id, action: 'withdraw_order_main_approval' };
  const orderBy = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
  const extractValid = (row: any) => {
    const after = row?.detail?.after;
    const trimmedRowActor = typeof row?.actorId === 'string' ? row.actorId.trim() : '';
    const rawEffective = trimmedRowActor === SYSTEM_AUDIT_ACTOR
      ? (typeof row?.detail?.unknownActorClaim === 'string' ? row.detail.unknownActorClaim.trim() : '')
      : trimmedRowActor;
    if (!after || !rawEffective || rawEffective === SYSTEM_AUDIT_ACTOR || after.withdrawnBy !== rawEffective || after.commandAck?.approvalId !== approval.id
      || after.commandAck?.actorId !== rawEffective || after.commandAck?.status !== 'cancelled') return null;
    return { row, effectiveActorId: rawEffective, after };
  };
  let best: { row: any; effectiveActorId: string; after: any } | null = null;
  if (typeof tx.auditLog?.findMany === 'function') {
    const rows = await tx.auditLog.findMany({ where: baseWhere, orderBy, take: 51 });
    if (Array.isArray(rows) && rows.length > 50) {
      throw Object.assign(new Error('主单审批撤回审计取证超出安全上限，请联系管理员核对'), { code: 'AUDIT_EVIDENCE_OVERFLOW', status: 503, statusCode: 503 });
    }
    for (const row of Array.isArray(rows) ? rows : []) {
      const candidate = extractValid(row);
      if (!candidate) continue;
      if (!best || pickNewerAuditRow(best.row, candidate.row) === candidate.row) best = candidate;
    }
  } else {
    const audit = await tx.auditLog.findFirst({ where: baseWhere, orderBy });
    best = extractValid(audit);
  }
  if (!best) return unknown;
  return {
    withdrawnBy: best.effectiveActorId,
    withdrawnAt: best.row.createdAt instanceof Date ? String(best.row.createdAt.getTime()) : String(best.row.createdAt),
    withdrawalReason: typeof best.after.reason === 'string' ? best.after.reason : null,
  };
}

/** A frozen recipient ID never grants current source read or approval rights.
 * Ordinary business readers retain their current orders:read + L2 contract. */
export async function readOrderMainApprovalAccess(tx: any, approval: any, prior: TokenPayload,
  eligible: (tx: any, businessLine: 'fabric' | 'garment') => Promise<string[]>) {
  const access = await loadOrderQueryReadAccess(tx, { actor: prior });
  const order = await tx.order.findFirst({ where: { id: approval.targetId, deletedAt: null, AND: [access.orderWhere] },
    include: { lines: { orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }], take: 2001 } } });
  if (!order) throw businessError('NOT_FOUND', '关联订单不存在或已不在当前可读范围。');
  if (Array.isArray(order.lines) && order.lines.length > 2000) {
    throw Object.assign(new Error('订单条目数量超出单次主单审批核验安全上限（2000 条），请联系管理员核对。'), { code: 'ORDER_LINES_CAP_EXCEEDED', statusCode: 503, status: 503 });
  }
  const frozenEvidenceStatus = verifyOrderMainFrozenEvidence(approval, order);
  const frozenIds: string[] = Array.isArray(approval.eligibleReviewerIds) ? approval.eligibleReviewerIds : [];
  let currentIds: string[] = [];
  try { currentIds = await eligible(tx, approval.payload.businessLine); }
  catch (error: any) { if (error?.code !== 'ORDER_APPROVAL_AUTHORITY_MISSING') throw error; }
  const businessReader = approval.requesterId === access.actor?.userId || order.ownerId === access.actor?.userId || !frozenIds.includes(prior.userId);
  if (!businessReader && !currentIds.includes(prior.userId)) throw businessError('FORBIDDEN', '当前账号已不具备该业务域的主单审批资格。');
  const blockers: string[] = [];
  if (approval.status !== 'pending') blockers.push('该审批已处理，不能重复决定。');
  if (!access.can('orders:write') || !frozenIds.includes(prior.userId) || !currentIds.includes(prior.userId)) blockers.push('当前账号没有本次主单的有效审批资格。');
  if (frozenEvidenceStatus === 'legacy_unverifiable') blockers.push('历史冻结依据无法核验；请撤回后重新提交准确快照。');
  if (approval.status === 'pending' && orderMainSnapshotFingerprint({ order, businessLine: approval.payload.businessLine })
    !== orderMainSnapshotFingerprint(approval.payload.snapshot)) blockers.push('当前订单已偏离冻结原件，请撤回并重新核对提交。');
  return { actor: access.actor!, order, frozenEvidenceStatus, canApprove: blockers.length === 0, approvalBlockers: blockers,
    ...(await readOrderMainRejection(tx, approval)), ...(await readOrderMainWithdrawal(tx, approval)) };
}
