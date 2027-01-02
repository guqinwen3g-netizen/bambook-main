import { createHash } from 'node:crypto';
import { canonicalClaimJson } from '../claims/claimApprovalFact';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';

export function hashMoqBasis(basis: unknown): string {
  return createHash('sha256').update(canonicalClaimJson(basis)).digest('hex');
}

export function actualMoqFamily(document: any): string | undefined {
  const family = String(document.businessLine ?? document.type ?? '').toLowerCase();
  return ['garment','apparel'].includes(family) ? 'garment' : ['fabric','capsule'].includes(family) ? family : undefined;
}

/** Authoritative product hints, never a description guessed to be an asset ID. */
export async function buildActualMoqLines(db: any, lines: any[], family?: string | null) {
  try {
  return await Promise.all(lines.map(async (line: any) => {
    const code = line.materialCode ?? line.fabricCode ?? null;
    let productAssetId: string | null = null;
    if (line.confirmedSourceType === 'Asset' && line.confirmedSourceId) {
      if (typeof db.productAsset?.findFirst === 'function') {
        const verified = await db.productAsset.findFirst({
          where: { id: line.confirmedSourceId, deletedAt: null },
          select: { id: true },
        });
        productAssetId = verified ? verified.id : null;
      } else {
        productAssetId = line.confirmedSourceId;
      }
    }
    if (!productAssetId && code) {
      const assets = await db.productAsset.findMany({ where: { sku: code, deletedAt: null }, select: { id: true }, orderBy: { id: 'asc' }, take: 2 });
      if (assets.length === 1) productAssetId = assets[0].id;
    }
    return {
      quantity: line.quantity?.toString() ?? null,
      unit: line.unit ?? undefined,
      moqOverride: line.moqOverride ?? null,
      productAssetId,
      businessLine: family ?? (['PC', 'PCS', 'SET'].includes(String(line.unit).toUpperCase()) ? 'garment' : 'fabric'),
      sourceFacts: {
        materialCode: code,
        confirmedSourceType: line.confirmedSourceType ?? null,
        confirmedSourceId: line.confirmedSourceId ?? null,
        specSnapshot: line.specSnapshot ?? null,
      },
    };
  }));

  } catch { throw Object.assign(new Error('MOQ 实际商品来源暂时无法核验'), { code: 'MOQ_SOURCE_UNAVAILABLE', statusCode: 503 }); }
}

/** Legacy approvals without a verifiable frozen basis never acquire one retroactively. */
export async function findCurrentMoqApproval(db: any, targetType: 'Order' | 'Quotation', targetId: string, check: any, options?: {plannedReference?: any; companyId?: string | null}): Promise<string | null> {
  try {
  if (check.lines.some((line: any) => line.unresolvedReason)) return null;
  const { currentCompanyId } = await import('../auth/requestCompanyContext');
  const rawCtx = currentCompanyId();
  const rawOpt = options?.companyId;
  if (rawCtx === null || (typeof rawCtx === 'string' && !rawCtx.trim()) || rawOpt === null || (typeof rawOpt === 'string' && !rawOpt.trim())) return null;
  const normCtx = typeof rawCtx === 'string' ? rawCtx.trim() : undefined;
  const normOpt = typeof rawOpt === 'string' ? rawOpt.trim() : undefined;
  if (normCtx !== undefined && normOpt !== undefined && normCtx !== normOpt) return null;
  const companyId = normOpt !== undefined ? normOpt : normCtx;
  if (!companyId && typeof db.company?.count === 'function' && await db.company.count() > 0) return null;
  const MOQ_APPROVAL_CAP = 200;
  const MOQ_AUDIT_CAP = 50;
  const MOQ_USER_ROLE_CAP = 200;
  const approvals = await db.approvalRequest.findMany({
    where: { targetType, targetId, actionType: targetType === 'Order' ? 'order:moq-exemption' : 'quotation:moq-exemption', status: 'approved' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: MOQ_APPROVAL_CAP + 1,
  });
  if (approvals.length > MOQ_APPROVAL_CAP) throw new Error('MOQ_APPROVAL_OVERFLOW');
  for (const approval of approvals) {
    const payload = approval.payload;
    if (payload?.moqBasisVersion !== 1 || !payload.moqBasis || payload.moqBasisHash !== check.basisHash
      || hashMoqBasis(payload.moqBasis) !== payload.moqBasisHash) continue;
    // Preserve approval ownership policy; active stored assignee is the fact,
    // never a fresh actor supplied by the caller or an invented writing scope.
    const rawActorId = approval.bossFinalBypassBy ?? approval.reviewerId;
    const actorId = typeof rawActorId === 'string' ? rawActorId.trim() : '';
    const {moqApprovalFingerprint}=await import('../orderChanges/quantityPlanMoqGate');
    const fingerprint=moqApprovalFingerprint(payload);
    if (!actorId || actorId === SYSTEM_AUDIT_ACTOR || !approval.decidedAt || payload.contentFingerprint !== fingerprint) continue;
    if(payload.plannedQuantityChange){
      const ref=payload.plannedQuantityChange;const cr=await db.orderChangeRequest.findUnique({where:{id:ref.changeRequestId}});
      if(!cr||cr.deletedAt||cr.orderId!==targetId||cr.requesterId!==approval.requesterId||cr.afterDelta?.lineQuantityPlanHash!==ref.lineQuantityPlanHash)continue;
      const originalDecision=await db.approvalRequest.findUnique({where:{id:cr.approvalRequestId}});
      try{const {assertOriginalQuantityDecision,assertPlannedMoqRequestFact}=await import('../orderChanges/quantityPlanMoqGate');await assertOriginalQuantityDecision(db,originalDecision);await assertPlannedMoqRequestFact(db,approval,cr);}catch(e:any){if(e?.code==='CONFLICT')continue;throw e;}
      if(options?.plannedReference){if(cr.status!=='Approved'||canonicalClaimJson(ref)!==canonicalClaimJson(options.plannedReference))continue;}else if(cr.status!=='Applied')continue;
    }
    const audits = await db.auditLog.findMany({ where: { targetType: 'ApprovalRequest', targetId: approval.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: MOQ_AUDIT_CAP + 1 });
    if (audits.length > MOQ_AUDIT_CAP) throw new Error('MOQ_AUDIT_OVERFLOW');
    const decisions = audits.filter((audit: any) => { const fact = audit.detail?.approvalDecisionFact; const auditActor = typeof audit.actorId === 'string' ? audit.actorId.trim() : ''; const claimActor = typeof audit.detail?.unknownActorClaim === 'string' ? audit.detail.unknownActorClaim.trim() : ''; const factActor = typeof fact?.decisionActorId === 'string' ? fact.decisionActorId.trim() : ''; const actorMatches = actorId !== SYSTEM_AUDIT_ACTOR && (auditActor === actorId || (auditActor === SYSTEM_AUDIT_ACTOR && claimActor === actorId)); return actorMatches && fact?.schemaVersion === 1 && factActor === actorId && fact.status === 'approved' && fact.actionType === approval.actionType && fact.targetType === targetType && fact.targetId === targetId && fact.decidedAt === approval.decidedAt.toISOString() && fact.contentFingerprint === fingerprint; });
    if (decisions.length !== 1) continue;
    if (approval.bossFinalBypassBy) {
      const { legacyAgentRoleForId } = await import('../auth/permissionService');
      const { SYSTEM_ROLE_IDS } = await import('../_shared/rolePermissionMatrix');
      const ownerCodes = companyId ? [SYSTEM_ROLE_IDS.SUPER_ADMIN] : [SYSTEM_ROLE_IDS.SUPER_ADMIN, 'owner'];
      const roles = await db.userRole.findMany({
        where: {
          userId: actorId,
          ...(companyId
            ? { role: { companyId, code: { in: ownerCodes }, isSystem: true } }
            : { roleId: { in: ownerCodes } }),
        },
        select: {
          roleId: true,
          ...(companyId ? { role: { select: { companyId: true, code: true, isSystem: true } } } : {}),
        },
        orderBy: { id: 'asc' },
        take: MOQ_USER_ROLE_CAP + 1,
      });
      if (roles.length > MOQ_USER_ROLE_CAP) throw new Error('MOQ_USER_ROLE_OVERFLOW');
      const isOwner = roles.some((row: any) => companyId
        ? (row.role
            ? row.role.companyId === companyId && row.role.isSystem === true && ownerCodes.includes(row.role.code)
            : typeof row.roleId === 'string' && row.roleId === `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${companyId}`)
        : !row.role?.companyId && typeof row.roleId === 'string' && !row.roleId.includes('@') && legacyAgentRoleForId(row.roleId) === 'owner');
      if (!isOwner) continue;
    }
    if (companyId && typeof db.companyMember?.findFirst === 'function') {
      const member = await db.companyMember.findFirst({ where: { userId: actorId, companyId, status: 'active' }, select: { id: true } });
      if (!member) continue;
    }
    const reviewer = await db.userAccount.findUnique({ where: { id: actorId }, select: { status: true, deletedAt: true } });
    if (reviewer?.status !== 'active' || reviewer.deletedAt != null) continue;
    return approval.id;
  }
  if (targetType === 'Order') {
    const quote = await db.quotation.findFirst({ where: { convertedOrderId: targetId, deletedAt: null }, select: { id: true } });
    if (quote) return findCurrentMoqApproval(db, 'Quotation', quote.id, check, options?.companyId !== undefined ? { companyId: options.companyId } : undefined);
  }
  return null;

  } catch { throw Object.assign(new Error('MOQ 原批准依据暂时无法核验'), { code: 'MOQ_SOURCE_UNAVAILABLE', statusCode: 503 }); }
}

export function isMoqExemptionApproval(approval: any): boolean {
  return (approval.targetType === 'Order' && approval.actionType === 'order:moq-exemption')
    || (approval.targetType === 'Quotation' && approval.actionType === 'quotation:moq-exemption');
}

export async function lockMoqApprovalSource(tx: any, approval: any): Promise<void> {
  if (!isMoqExemptionApproval(approval) || approval.status !== 'pending' || !approval.targetId) return;
  const { Prisma } = await import('@prisma/client');
  if (approval.targetType === 'Order') {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Order" WHERE id = ${approval.targetId} FOR UPDATE`);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "OrderLine" WHERE "orderId" = ${approval.targetId} ORDER BY id FOR UPDATE`);
  } else {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Quotation" WHERE id = ${approval.targetId} FOR UPDATE`);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "QuotationLine" WHERE "quotationId" = ${approval.targetId} ORDER BY id FOR UPDATE`);
  }
}

export async function lockMoqBasisRows(tx: any, lines: any[], customerRelationId?: string | null): Promise<void> {
  const ids = [...new Set(lines.map(line => line.productAssetId).filter(Boolean))].sort() as string[];
  if (ids.length > 2000) {
    throw Object.assign(new Error('MOQ 商品条目数量超出单次安全锁定上限'), { code: 'MOQ_SOURCE_UNAVAILABLE', statusCode: 503 });
  }
  try {
  const { Prisma } = await import('@prisma/client');
  const CHUNK = 200;
  if (ids.length) {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "ProductAsset" WHERE id IN (${Prisma.join(chunk)}) ORDER BY id FOR UPDATE`);
    }
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "FabricProfile" WHERE "productAssetId" IN (${Prisma.join(chunk)}) ORDER BY "productAssetId" ASC, id ASC FOR UPDATE`);
    }
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "GarmentProfile" WHERE "productAssetId" IN (${Prisma.join(chunk)}) ORDER BY "productAssetId" ASC, id ASC FOR UPDATE`);
    }
  }
  if (customerRelationId) await tx.$queryRaw(Prisma.sql`SELECT id FROM "Relation" WHERE id = ${customerRelationId} FOR UPDATE`);

  } catch { throw Object.assign(new Error('MOQ 来源暂时无法锁定核验'), { code: 'MOQ_SOURCE_UNAVAILABLE', statusCode: 503 }); }
}

export async function assertCurrentMoqApproval(tx: any, approval: any): Promise<void> {
  if (!isMoqExemptionApproval(approval)) return;
  const payload = approval.payload;
  if(payload?.plannedQuantityChange){const {assertPlannedMoqApproval}=await import('../orderChanges/quantityPlanMoqGate');return assertPlannedMoqApproval(tx,approval);}
  const fail = () => { throw Object.assign(new Error('MOQ 审批依据已变化或旧审批缺少可验证依据，请核对当前行后重新申请'), { code: 'MOQ_APPROVAL_SOURCE_CHANGED', statusCode: 409, status: 409 }); };
  if (payload?.moqBasisVersion !== 1 || !payload.moqBasis || payload.contentFingerprint !== payload.moqBasisHash || hashMoqBasis(payload.moqBasis) !== payload.moqBasisHash) fail();
  const order = approval.targetType === 'Order';
  const document = order
    ? await tx.order.findUnique({ where: { id: approval.targetId }, include: { lines: { orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }], take: 2001 } } })
    : await tx.quotation.findUnique({ where: { id: approval.targetId }, include: { lines: { orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }], take: 2001 } } });
  if (!document || document.deletedAt != null) fail();
  if (Array.isArray(document.lines) && document.lines.length > 2000) {
    throw Object.assign(new Error('单据条目数量超出单次 MOQ 审批核验安全上限（2000 条），请联系管理员核对'), { code: 'ORDER_LINES_CAP_EXCEEDED', statusCode: 503, status: 503 });
  }
  const { createMoqConfigService } = await import('./moqConfigService');
  const { createMoqResolutionService } = await import('./moqResolutionService');
  const { createMoqValidationService } = await import('./moqValidationService');
  const { loadUserWithRoles, buildLoadedAuthTokenPayload } = await import('../auth/tokenHelpers');
  const { currentCompanyId } = await import('../auth/requestCompanyContext');
  const storedUser = await loadUserWithRoles(tx, approval.requesterId);
  if (!storedUser || storedUser.status !== 'active' || storedUser.deletedAt != null) fail();
  const rawCtxCompanyId = currentCompanyId();
  const rawApprovalCompanyId = (approval as any)?.companyId;
  const rawDocCompanyId = (document as any)?.companyId;
  if (
    rawCtxCompanyId === null
    || (typeof rawCtxCompanyId === 'string' && !rawCtxCompanyId.trim())
    || (typeof rawApprovalCompanyId === 'string' && !rawApprovalCompanyId.trim())
    || (typeof rawDocCompanyId === 'string' && !rawDocCompanyId.trim())
  ) {
    throw Object.assign(new Error('当前公司上下文或 MOQ 审批所属公司标识无效'), { code: 'FORBIDDEN', statusCode: 403, status: 403 });
  }
  const normCtx = typeof rawCtxCompanyId === 'string' ? rawCtxCompanyId.trim() : rawCtxCompanyId;
  const normApproval = typeof rawApprovalCompanyId === 'string' ? rawApprovalCompanyId.trim() : rawApprovalCompanyId;
  const normDoc = typeof rawDocCompanyId === 'string' ? rawDocCompanyId.trim() : rawDocCompanyId;
  if (
    (normCtx !== undefined && normApproval !== undefined && normCtx !== normApproval)
    || (normCtx !== undefined && normDoc !== undefined && normCtx !== normDoc)
    || (normApproval !== undefined && normDoc !== undefined && normApproval !== normDoc)
  ) {
    throw Object.assign(new Error('当前公司上下文与 MOQ 审批所属公司不一致'), { code: 'FORBIDDEN', statusCode: 403, status: 403 });
  }
  const scopedCompanyId = normCtx !== undefined ? normCtx : (normApproval !== undefined ? normApproval : normDoc);
  const actor = await buildLoadedAuthTokenPayload(tx, storedUser, scopedCompanyId);
  const configService = createMoqConfigService({ prisma: tx });
  const validation = createMoqValidationService({ prisma: tx, configService, resolutionService: createMoqResolutionService({ prisma: tx, configService }) });
  const lines = await buildActualMoqLines(tx, document.lines, order ? actualMoqFamily(document) : undefined);
  await lockMoqBasisRows(tx, lines, document.customerRelationId);
  const check = await validation.validateCreate({
    ...(order ? { type: document.type, businessLine: document.businessLine, capsuleExemption: document.capsuleExemption === true } : {}),
    customerRelationId: document.customerRelationId ?? null,
    snapshot: document.moqSnapshot,
    lines,
  }, { actor, ...(scopedCompanyId !== undefined ? { companyId: scopedCompanyId } : {}) });
  if (check.lines.some(line => line.unresolvedReason) || check.basisHash !== payload.moqBasisHash) fail();
}
