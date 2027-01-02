import { teamBusinessFamilies } from '../hr/departmentBusinessAttributes';
import { Prisma, type PrismaClient } from '@prisma/client';
import { CompanyAccessError } from '../auth/companyAccess';
import { currentCompanyId } from '../auth/requestCompanyContext';
import type { TokenPayload } from '../auth/service';
import { buildLoadedAuthTokenPayload, loadUserWithRoles } from '../auth/tokenHelpers';
import { isTokenRevoked } from '../auth/sessionRevocation';
import { isCurrentSessionRevoked } from '../auth/currentSessionRevocation';
import { preserveAgentIdentity } from '../mist/agentDelegation';
import { freshOrderLineScope } from '../orders/orderLineWriteAccess';
import { compareCodePoint, supplierFail, supplierFingerprint, supplierJson, supplierObject, SupplierContractError } from './supplierContractPolicy';

export type SupplierContractTx = Prisma.TransactionClient;
export type SupplierSourceProof = { orderId: string; orderLineId: string; businessLine: 'fabric' | 'garment'; mainApprovalId: string | null; mainApprovalFingerprint: string | null; commercialFingerprint: string; commercial: Prisma.InputJsonValue };
export type SupplierAccessMode = 'read' | 'write' | 'approve' | 'config';
export function hasActualSupplierScope(actor: TokenPayload, scope: string): boolean {
  return Array.isArray(actor.permissions) && (actor.permissions.includes('*') || actor.permissions.includes(scope))
    && (actor.permissionCeiling === undefined || Array.isArray(actor.permissionCeiling) && (actor.permissionCeiling.includes('*') || actor.permissionCeiling.includes(scope)));
}
const normalizeOptCompanyId = (value: unknown): string | null | undefined =>
  value === undefined ? undefined : (typeof value === 'string' && value.trim() ? value.trim() : null);

/** The legacy auth loader only uses delegates. No token role/name defaults. */
export async function freshSupplierActor(tx: SupplierContractTx, prior: TokenPayload | null | undefined, mode: SupplierAccessMode): Promise<TokenPayload> {
  if (!prior?.userId) return supplierFail('UNAUTHORIZED', '供应商业务操作需要真实登录账号。', 401);
  if ((prior as { actorKind?: unknown }).actorKind === 'agent' && (mode === 'config' || mode === 'write' || mode === 'approve')) {
    return supplierFail('FORBIDDEN', 'Agent 凭据不能执行供应商审批配置或承诺变更操作。', 403);
  }
  if ((prior as { platformOnly?: unknown }).platformOnly === true) {
    return supplierFail('FORBIDDEN', '纯平台态会话不能直接执行公司供应商操作。', 403);
  }
  try {
    if (typeof prior.companyId === 'string' && !prior.companyId.trim()) {
      return supplierFail('FORBIDDEN', '公司上下文无效，拒绝执行供应商操作。', 403);
    }
    const rawCtxCompanyId = currentCompanyId();
    if (typeof rawCtxCompanyId === 'string' && !rawCtxCompanyId.trim()) {
      return supplierFail('FORBIDDEN', '请求公司上下文无效，拒绝执行供应商操作。', 403);
    }
    const contextCompanyId = normalizeOptCompanyId(rawCtxCompanyId);
    const priorCompanyId = normalizeOptCompanyId(prior.companyId);
    if (contextCompanyId !== undefined && priorCompanyId !== undefined && contextCompanyId !== priorCompanyId) {
      return supplierFail('FORBIDDEN', '跨公司会话不能执行该供应商操作。', 403);
    }
    const effectiveCompanyId = priorCompanyId !== undefined ? priorCompanyId : contextCompanyId;
    const user = await loadUserWithRoles(tx as PrismaClient, prior.userId);
    if (!user || user.status !== 'active' || user.deletedAt != null) return supplierFail('ACCOUNT_DISABLED', '账号已失效，请重新登录。', 401);
    const issuedAt = typeof prior.credentialIssuedAt === 'number' && Number.isFinite(prior.credentialIssuedAt)
      ? prior.credentialIssuedAt
      : typeof (prior as { iat?: unknown }).iat === 'number' && Number.isFinite((prior as { iat?: number }).iat)
        ? (prior as { iat?: number }).iat
        : undefined;
    if ((issuedAt !== undefined || prior.credentialVersion !== undefined) && isTokenRevoked(user.metadata, issuedAt, prior.credentialVersion)) {
      return supplierFail('SESSION_REVOKED', '登录已失效，请重新登录。', 401);
    }
    if (typeof prior.sessionId === 'string' && prior.sessionId && typeof (tx as any).authSessionRevocation?.findUnique === 'function') {
      if (await isCurrentSessionRevoked(tx as any, prior)) {
        return supplierFail('SESSION_REVOKED', '登录已失效，请重新登录。', 401);
      }
    }
    const matchingPlatformCompany = effectiveCompanyId && prior.platformCompany?.companyId === effectiveCompanyId
      ? prior.platformCompany
      : undefined;
    const current = preserveAgentIdentity(
      matchingPlatformCompany
        ? await buildLoadedAuthTokenPayload(tx as PrismaClient, user, effectiveCompanyId, matchingPlatformCompany)
        : await buildLoadedAuthTokenPayload(tx as PrismaClient, user, effectiveCompanyId),
      prior,
    );
    if ((rawCtxCompanyId === null || mode === 'config' || mode === 'write' || mode === 'approve') && rawCtxCompanyId !== undefined && !current.companyId) {
      return supplierFail('COMPANY_SELECTION_REQUIRED', '多租户环境下须先选择目标公司再执行该供应商操作。', 401);
    }
    if (prior.permissionCeiling !== undefined) current.permissionCeiling = [...prior.permissionCeiling];
    if (!hasActualSupplierScope(current, mode === 'config' ? 'dictionary:write' : `procurement:${mode}`)
      || mode === 'config' && !current.roles.some(role => role === 'admin' || role === 'owner'))
      return supplierFail('FORBIDDEN', '当前账号没有该供应商业务操作权限。', 403);
    return current;
  } catch (error) {
    if (error instanceof SupplierContractError) throw error;
    if (error instanceof CompanyAccessError) {
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 403;
      throw new SupplierContractError(error.code, error.message, status);
    }
    return supplierFail('AUTHORIZATION_UNAVAILABLE', '暂时无法核验当前账号权限，请稍后重试。', 503);
  }
}
export async function lockSupplierCommand(tx: SupplierContractTx, actorId: string, requestKey: string, companyId?: string | null): Promise<void> {
  const cleanCompanyId = typeof companyId === 'string' && companyId.trim() ? companyId.trim() : '';
  const lockKey = cleanCompanyId ? `supplier-command:${cleanCompanyId}:${actorId}:${requestKey}` : `supplier-command:${actorId}:${requestKey}`;
  await tx.$queryRaw(Prisma.sql`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))) AS supplier_command_lock`);
}
export async function lockSupplierContracts(tx: SupplierContractTx, contracts: Array<{ kind: 'purchase' | 'processing'; id: string }>): Promise<void> {
  const deduped = [...new Map(contracts.map(row => [`${row.kind}:${row.id}`, row])).values()];
  if (deduped.length > 200) supplierFail('TOO_MANY_SOURCES', '单次最多锁定 200 份供应商单据。', 400);
  const processingIds = deduped.filter(row => row.kind === 'processing').map(row => row.id).sort(compareCodePoint);
  const purchaseIds = deduped.filter(row => row.kind === 'purchase').map(row => row.id).sort(compareCodePoint);
  if (processingIds.length) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "OutsourcingOrder" WHERE "id" IN (${Prisma.join(processingIds)}) AND "deletedAt" IS NULL ORDER BY "id" ASC FOR UPDATE`);
    if (rows.length !== processingIds.length) supplierFail('NOT_FOUND', '供应商单据不存在或已失效。', 404);
  }
  if (purchaseIds.length) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "PurchaseOrder" WHERE "id" IN (${Prisma.join(purchaseIds)}) AND "deletedAt" IS NULL ORDER BY "id" ASC FOR UPDATE`);
    if (rows.length !== purchaseIds.length) supplierFail('NOT_FOUND', '供应商单据不存在或已失效。', 404);
  }
}
export async function authorizeSupplierSources(tx: SupplierContractTx, prior: TokenPayload, requestedIds: string[], options: { mode: SupplierAccessMode; lock?: boolean; formal?: boolean; businessGates?: boolean }) {
  const ids = [...new Set(requestedIds)].sort(compareCodePoint);
  if (!ids.length || ids.some(id => typeof id !== 'string' || !id)) return supplierFail('SOURCE_REQUIRED', '每行须明确准确来源订单条目。');
  if (ids.length > 200) return supplierFail('TOO_MANY_SOURCES', '单次最多校验 200 条来源订单条目。', 400);
  let actor = await freshSupplierActor(tx, prior, options.mode);
  const before = await tx.orderLine.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' }, take: ids.length + 1 });
  if (before.length > ids.length) return supplierFail('AUTHORIZATION_UNAVAILABLE', '来源订单条目数据异常，请联系管理员核对。', 503);
  if (before.length !== ids.length) return supplierFail('NOT_FOUND', '来源条目不存在或不在当前业务范围。', 404);
  let scope = await freshOrderLineScope(tx, actor);
  const orderIds = [...new Set(before.map(line => line.orderId))].sort(compareCodePoint);
  if (typeof tx.order.findMany === 'function') {
    const preOrders = await tx.order.findMany({ where: { id: { in: orderIds }, deletedAt: null, AND: [scope] }, select: { id: true }, orderBy: { id: 'asc' }, take: orderIds.length + 1 });
    if (preOrders.length > orderIds.length) return supplierFail('AUTHORIZATION_UNAVAILABLE', '来源订单数据异常，请联系管理员核对。', 503);
    if (preOrders.length !== orderIds.length) return supplierFail('NOT_FOUND', '来源订单不存在或不在当前业务范围。', 404);
  } else {
    for (const id of orderIds) {
      if (!await tx.order.findFirst({ where: { id, deletedAt: null, AND: [scope] } })) return supplierFail('NOT_FOUND', '来源订单不存在或不在当前业务范围。', 404);
    }
  }
  if (options.lock) {
    const LOCK_CHUNK = 200;
    for (let i = 0; i < orderIds.length; i += LOCK_CHUNK) {
      const chunk = orderIds.slice(i, i + LOCK_CHUNK);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Order" WHERE "id" IN (${Prisma.join(chunk)}) ORDER BY "id" ASC FOR UPDATE`);
    }
    for (let i = 0; i < ids.length; i += LOCK_CHUNK) {
      const chunk = ids.slice(i, i + LOCK_CHUNK);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "OrderLine" WHERE "id" IN (${Prisma.join(chunk)}) ORDER BY "id" ASC FOR UPDATE`);
    }
    actor = await freshSupplierActor(tx, prior, options.mode);
    scope = await freshOrderLineScope(tx, actor);
  }
  const lines = await tx.orderLine.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' }, take: ids.length + 1 });
  if (lines.length > ids.length) return supplierFail('AUTHORIZATION_UNAVAILABLE', '来源订单条目数据异常，请联系管理员核对。', 503);
  if (lines.length !== ids.length || lines.some(line => !before.some(old => old.id === line.id && old.orderId === line.orderId)))
    return supplierFail('SOURCE_CHANGED', '来源归属已变化，请刷新重载。', 409);
  const sources: SupplierSourceProof[] = [];
  const memberships = options.mode === 'write'
    ? await tx.teamMember.findMany({
        where: {
          userId: actor.userId,
          leftAt: null,
          team: {
            status: 'active',
            deletedAt: null,
            ...(actor.companyId ? { department: { companyId: actor.companyId } } : {}),
          },
        },
        include: { team: { include: { department: true } } },
        orderBy: { id: 'asc' },
        take: 501,
      })
    : [];
  if (memberships.length > 500) {
    return supplierFail('AUTHORIZATION_UNAVAILABLE', '业务小组成员记录超出安全上限，请联系管理员核对。', 503);
  }
  const orderById = new Map<string, any>();
  if (typeof tx.order.findMany === 'function') {
    const lockedOrders = await tx.order.findMany({ where: { id: { in: orderIds }, deletedAt: null, AND: [scope] }, orderBy: { id: 'asc' }, take: orderIds.length + 1 });
    if (lockedOrders.length > orderIds.length) return supplierFail('AUTHORIZATION_UNAVAILABLE', '来源订单数据异常，请联系管理员核对。', 503);
    for (const o of lockedOrders) orderById.set(o.id, o);
  } else {
    for (const oid of orderIds) {
      const o = await tx.order.findFirst({ where: { id: oid, deletedAt: null, AND: [scope] } });
      if (o) orderById.set(o.id, o);
    }
  }
  const checkPendingApprovals = options.mode !== 'read' && options.businessGates !== false;
  const pendingApprovalOrderIds = new Set<string>();
  const latestApprovedByOrderId = new Map<string, any>();
  if (typeof tx.approvalRequest?.findMany === 'function') {
    const APPROVAL_CAP = 2000;
    const [pendingRows, approvedRows] = await Promise.all([
      checkPendingApprovals
        ? tx.approvalRequest.findMany({
            where: { actionType: 'order:main_approval', targetType: 'Order', targetId: { in: orderIds }, status: 'pending' },
            select: { targetId: true },
            orderBy: { id: 'asc' },
            take: APPROVAL_CAP + 1,
          })
        : Promise.resolve([]),
      tx.approvalRequest.findMany({
        where: { actionType: 'order:main_approval', targetType: 'Order', targetId: { in: orderIds }, status: 'approved' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: APPROVAL_CAP + 1,
      }),
    ]);
    if (pendingRows.length > APPROVAL_CAP || approvedRows.length > APPROVAL_CAP) {
      return supplierFail('AUTHORIZATION_UNAVAILABLE', '来源主单审批记录超出安全上限，请联系管理员核对。', 503);
    }
    for (const row of pendingRows) if (row.targetId) pendingApprovalOrderIds.add(row.targetId);
    for (const row of approvedRows) {
      if (row.targetId && !latestApprovedByOrderId.has(row.targetId)) latestApprovedByOrderId.set(row.targetId, row);
    }
  } else {
    for (const oid of orderIds) {
      if (checkPendingApprovals && await tx.approvalRequest.findFirst({ where: { actionType: 'order:main_approval', targetType: 'Order', targetId: oid, status: 'pending' }, select: { id: true } })) {
        pendingApprovalOrderIds.add(oid);
      }
      const main = await tx.approvalRequest.findFirst({ where: { actionType: 'order:main_approval', targetType: 'Order', targetId: oid, status: 'approved' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
      if (main) latestApprovedByOrderId.set(oid, main);
    }
  }
  for (const line of lines.sort((a, b) => compareCodePoint(a.id, b.id))) {
    const order = orderById.get(line.orderId);
    if (!order) return supplierFail('NOT_FOUND', '来源订单不存在或不在当前业务范围。', 404);
    const family = String(order.businessLine || order.type || '').toLowerCase();
    if (family !== 'fabric' && family !== 'garment') return supplierFail('SOURCE_DOMAIN_UNKNOWN', '来源订单业务域尚未明确。', 409);
    if (options.mode === 'write' && !memberships.some(row => row.team?.status === 'active' && row.team.deletedAt == null
      && (!actor.companyId || row.team.department?.companyId === actor.companyId)
      && teamBusinessFamilies(row.team).includes(family)))
      return supplierFail('FORBIDDEN', '须由准确来源条目的实际对应业务组经办。', 403);
    if (checkPendingApprovals) {
      if (pendingApprovalOrderIds.has(order.id))
        return supplierFail('SOURCE_APPROVAL_PENDING', '来源主单审批处理中，供应商业务写入已冻结。', 409);
      if (order.status === 'Cancelled' || order.status === 'Archived') return supplierFail('SOURCE_INACTIVE', '来源订单已取消或归档。', 409);
    }
    const main = latestApprovedByOrderId.get(order.id);
    const mainFingerprint = supplierObject(main?.payload).contentFingerprint;
    if (options.businessGates !== false && options.formal && (!main || order.status === 'Pending' || typeof mainFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(mainFingerprint)))
      return supplierFail('SOURCE_NOT_APPROVED', '形成供应商承诺前，所有来源主单须有真实有效的批准依据。', 409);
    const commercial = supplierJson({ order: { id: order.id, code: order.code, poNumber: order.poNumber, businessLine: family, orderPurpose: order.orderPurpose, internalDemandTeamId: order.internalDemandTeamId,
      internalReceiverId: order.internalReceiverId, internalPurpose: order.internalPurpose, customerRelationId: order.customerRelationId, dueDate: order.dueDate },
      line: { id: line.id, description: line.description, materialCode: line.materialCode, quantity: line.quantity, unit: line.unit, unitPrice: line.unitPrice,
        confirmedSourceType: line.confirmedSourceType, confirmedSourceId: line.confirmedSourceId, specSnapshot: line.specSnapshot,
        fulfillmentMode: line.fulfillmentMode, cmtIncludedItems: line.cmtIncludedItems } });
    sources.push({ orderId: order.id, orderLineId: line.id, businessLine: family, mainApprovalId: main?.id ?? null,
      mainApprovalFingerprint: typeof mainFingerprint === 'string' ? mainFingerprint : null,
      commercialFingerprint: supplierFingerprint(commercial), commercial });
  }
  return { actor, sources };
}
