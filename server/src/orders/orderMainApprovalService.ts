import crypto from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { SYSTEM_AUDIT_ACTOR, writeRouteAuditLog } from '../audit/routeAudit';
import { syncOrderEntityReferences } from '../entities/sync';
import { persistBusinessEventInTransaction, publishBusinessEvent } from '../events/businessEventBus';
import { evaluateOrderConfirmGates } from './orderLifecycleService';
import { consumeCreditException } from '../credit/creditExceptionGate';
import type { TokenPayload } from '../auth/service';
import { authorizeOrderLineWrite, currentOrderLineWriteActor, isOrderLineStorageConflict } from './orderLineWriteAccess';
import { approvalReviewContentVersion } from '../approvals/approvalReviewContent';
import { orderMainSnapshotFingerprint, readOrderMainApprovalAccess, readOrderMainRejection, readOrderMainWithdrawal, verifyOrderMainFrozenEvidence } from './orderMainApprovalEvidence';
import { hasScope, loadEffectivePermissionScopes } from '../auth/permissionService';
import { freshOrderLineScope } from './orderLineWriteAccess';
import { currentInternalDemand, isInternalOrderPurpose } from './internalOrderFacts';
import { normalizeGarmentFulfillment } from './internalFabricPolicy';
import { assertFabricSupplyTermsParty } from './fabricSupplyTermsService';
import { currentCompanyId } from '../auth/requestCompanyContext';
import { buildLoadedAuthTokenPayload, loadUserWithRoles } from '../auth/tokenHelpers';
import { loadOrderQueryReadAccess } from './orderQueryReadAccess';

export const ORDER_MAIN_APPROVAL_ACTION = 'order:main_approval';
const OWNER_ROLE_IDS = new Set([SYSTEM_ROLE_IDS.SUPER_ADMIN]);

export type OrderApprovalBusinessLine = 'fabric' | 'garment';
export class OrderMainApprovalError extends Error {
  constructor(readonly code: string, readonly statusCode: number, message: string) { super(message); }
}
const asIds = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.filter((x): x is string => typeof x === 'string'))] : [];

export function orderApprovalBusinessLine(order: any): OrderApprovalBusinessLine {
  const key = String(order.businessLine || order.type || '').trim().toLowerCase();
  if (['fabric', '面料'].includes(key)) return 'fabric';
  if (['garment', 'apparel', 'clothing', '成衣', '服装'].includes(key)) return 'garment';
  throw new OrderMainApprovalError('ORDER_APPROVAL_DOMAIN_UNKNOWN', 409, '订单业务域无法明确识别为面料或成衣，暂不能提交主单审批。');
}

/** 审批资格所属公司：显式传入优先，其次是请求级公司上下文；空白或跨司失配一律拒绝，都没有为 null（无公司的单租户/历史配置）。 */
export function orderApprovalCompanyScope(companyId?: string | null): string | null {
  if (typeof companyId === 'string' && !companyId.trim()) {
    throw new OrderMainApprovalError('FORBIDDEN', 403, '公司上下文无效，无法确定订单审批归属。');
  }
  const rawCtx = currentCompanyId();
  if (rawCtx === null || (typeof rawCtx === 'string' && !rawCtx.trim())) {
    throw new OrderMainApprovalError('FORBIDDEN', 403, '请求公司上下文无效，无法确定订单审批归属。');
  }
  const ctxCompany = rawCtx === undefined ? undefined : (typeof rawCtx === 'string' ? rawCtx.trim() : rawCtx);
  const inputCompany = companyId === undefined ? undefined : (typeof companyId === 'string' ? companyId.trim() : companyId);
  if (ctxCompany !== undefined && inputCompany !== undefined && ctxCompany !== inputCompany) {
    throw new OrderMainApprovalError('FORBIDDEN', 403, '跨公司上下文禁止读取或修改订单主单审批配置。');
  }
  return inputCompany !== undefined ? inputCompany : (ctxCompany ?? null);
}
const activeCompanyUser = (companyId: string) => ({ status: 'active', deletedAt: null, companyMembers: { some: { companyId, status: 'active' } } });

/** 订单主审批资格只授予当前持有订单写入权限的在职账号（按本公司岗位实时计算；无公司上下文亦 fail-closed 校验，不再跳过 orders:write）。 */
async function canApproveOrders(db: any, userId: string, companyId: string | null) {
  const user = await loadUserWithRoles(db, userId);
  if (!user || user.status !== 'active' || user.deletedAt) return false;
  let fresh: TokenPayload & { globalBusinessScope?: boolean };
  try { fresh = await buildLoadedAuthTokenPayload(db, user, companyId); } catch { return false; }
  // 与 decide 口径一致：须真实持有 orders:write（经 permissionCeiling 与部门授权收敛），不再用 globalBusinessScope 绕过。
  return hasScope({ ...fresh, roles: [] }, 'orders:write');
}

export function createOrderMainApprovalService(prisma: PrismaClient, options: { canApprove?: (db: any, userId: string, companyId: string | null) => Promise<boolean> } = {}) {
  const canApprove = options.canApprove ?? canApproveOrders;
  const ORDER_APPROVAL_AUTHORITY_CAP = 500;
  const ORDER_APPROVAL_OWNER_CAP = 500;
  /** 公司会话只认本公司的授权与本公司总经理岗；无公司会话只认无公司归属的历史配置与全局总经理岗。 */
  async function resolveEligibleReviewerIds(tx: any, businessLine: OrderApprovalBusinessLine, companyIdInput?: string | null) {
    const companyId = orderApprovalCompanyScope(companyIdInput);
    const assignments = await tx.orderApprovalAuthority.findMany({
      where: { businessLine, active: true, companyId, user: companyId ? activeCompanyUser(companyId) : { status: 'active', deletedAt: null } },
      select: { userId: true },
      orderBy: [{ userId: 'asc' }, { id: 'asc' }],
      take: ORDER_APPROVAL_AUTHORITY_CAP + 1,
    });
    if (assignments.length > ORDER_APPROVAL_AUTHORITY_CAP) {
      throw new OrderMainApprovalError('ORDER_APPROVAL_AUTHORITY_OVERFLOW', 503, '订单审批授权名单数量超出安全上限，请联系管理员核对。');
    }
    const owners = await tx.userAccount.findMany({
      where: companyId
        ? { ...activeCompanyUser(companyId), roles: { some: { role: { companyId, code: SYSTEM_ROLE_IDS.SUPER_ADMIN } } } }
        : { status: 'active', deletedAt: null, roles: { some: { roleId: { in: [...OWNER_ROLE_IDS] } } } },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: ORDER_APPROVAL_OWNER_CAP + 1,
    });
    if (owners.length > ORDER_APPROVAL_OWNER_CAP) {
      throw new OrderMainApprovalError('ORDER_APPROVAL_AUTHORITY_OVERFLOW', 503, '公司总经理账号数量超出安全上限，请联系管理员核对。');
    }
    if (!assignments.length) throw new OrderMainApprovalError('ORDER_APPROVAL_AUTHORITY_MISSING', 409,
      `尚未配置${businessLine === 'fabric' ? '面料' : '成衣'}订单审批负责人。请先在订单审批资格配置中授权后再提交。`);
    const ids = [...new Set([...assignments.map((x: any) => x.userId), ...owners.map((x: any) => x.id)])].sort();
    return ids;
  }

  async function submit(orderId: string, requesterId: string, trustedActor?: TokenPayload | null) {
    if (typeof orderId !== 'string' || !orderId.trim() || typeof requesterId !== 'string' || !requesterId.trim()) {
      throw new OrderMainApprovalError('VALIDATION_FAILED', 400, '订单与提交人标识不能为空。');
    }
    if (trustedActor && trustedActor.userId !== requesterId) throw new OrderMainApprovalError('FORBIDDEN', 403, '提交主体与当前账号不一致。');
    try { return await prisma.$transaction(async (tx: any) => {
      await authorizeOrderLineWrite(tx, orderId, trustedActor ?? { userId: requesterId } as TokenPayload, 'update');
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const { actor: submitActor } = await authorizeOrderLineWrite(tx, orderId, trustedActor ?? { userId: requesterId } as TokenPayload, 'update');
      const order = await tx.order.findUnique({ where: { id: orderId }, include: { lines: { orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }], take: 2001 } } });
      if (!order || order.deletedAt) throw new OrderMainApprovalError('ORDER_NOT_FOUND', 404, '订单不存在。');
      if (Array.isArray(order.lines) && order.lines.length > 2000) throw new OrderMainApprovalError('ORDER_LINES_CAP_EXCEEDED', 503, '订单条目数量超出单次主单审批安全上限（2000 条），请联系管理员核对。');
      if (order.status !== 'Pending') throw new OrderMainApprovalError('ORDER_NOT_DRAFT', 409, '只有草稿订单可以提交主单审批。');
      if (!order.lines?.length) throw new OrderMainApprovalError('ORDER_LINES_REQUIRED', 409, '订单至少需要一条条目后才能提交主单审批。');
      const existing = await tx.approvalRequest.findFirst({ where: { actionType: ORDER_MAIN_APPROVAL_ACTION, targetType: 'Order', targetId: orderId, status: 'pending' } });
      if (existing) throw new OrderMainApprovalError('ORDER_APPROVAL_PENDING', 409, '该订单已有待处理的主单审批。');
      const businessLine = orderApprovalBusinessLine(order);
      if (isInternalOrderPurpose(order.orderPurpose)) await currentInternalDemand(tx, order);
      if (businessLine === 'garment') for (const line of order.lines) normalizeGarmentFulfillment(line);
      for (const line of order.lines) await assertFabricSupplyTermsParty(tx, submitActor, line, businessLine, true);
      const eligibleReviewerIds = await resolveEligibleReviewerIds(tx, businessLine, submitActor?.companyId ?? trustedActor?.companyId);
      const rawSnapshot = { order: { ...order, lines: order.lines }, businessLine };
      const snapshot = JSON.parse(JSON.stringify(rawSnapshot, (_key, value) => typeof value === 'bigint' ? value.toString() : value));
      const contentFingerprint = orderMainSnapshotFingerprint(rawSnapshot);
      const previous = await tx.approvalRequest.findMany({ where: { actionType: ORDER_MAIN_APPROVAL_ACTION, targetType: 'Order', targetId: orderId }, select: { payload: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 201 });
      if (previous.length > 200) {
        throw new OrderMainApprovalError('ORDER_APPROVAL_HISTORY_OVERFLOW', 503, '订单主单审批历史超出安全上限，请联系管理员核对。');
      }
      const round = previous.reduce((max: number, row: any) => {
        const value = Number(row.payload?.round);
        return Number.isSafeInteger(value) && value > max ? value : max;
      }, 0) + 1;
      const submitCompanyId = orderApprovalCompanyScope(submitActor?.companyId ?? trustedActor?.companyId);
      const approval = await tx.approvalRequest.create({ data: {
        id: `OAP_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`, requesterId, reviewerId: null,
        actionType: ORDER_MAIN_APPROVAL_ACTION, targetType: 'Order', targetId: orderId, status: 'pending', risk: 'high',
        eligibleReviewerIds,
        payload: {
          schemaVersion: 1,
          round,
          businessLine,
          contentFingerprint,
          contentFingerprintAlgorithm: 'canonical_v1',
          snapshot,
          ...(submitCompanyId ? { _scopeCompanyId: submitCompanyId } : {}),
        },
        reviewerResolverRoute: 'ORDER_BUSINESS_DOMAIN_PARALLEL', departmentSnapshotId: null,
      } });
      return approval;
    }, { isolationLevel: 'Serializable' }); }
    catch (error) {
      if (isOrderLineStorageConflict(error)) throw new OrderMainApprovalError('ORDER_APPROVAL_CONFLICT', 409, '订单正在提交或变更审批，请刷新后重试。');
      throw error;
    }
  }

  /** 公司会话：只列本公司的授权，候选人只取本公司在职成员。 */
  async function listAuthorityConfig(companyIdInput?: string | null) {
    const companyId = orderApprovalCompanyScope(companyIdInput);
    const [assignments, users] = await Promise.all([
      prisma.orderApprovalAuthority.findMany({ where: { active: true, companyId }, include: { user: { select: { id: true, displayName: true, email: true, status: true } } }, orderBy: [{ businessLine: 'asc' }, { userId: 'asc' }, { id: 'asc' }], take: 501 }),
      prisma.userAccount.findMany({ where: companyId ? activeCompanyUser(companyId) : { status: 'active', deletedAt: null }, select: { id: true, displayName: true, email: true,
        roles: { select: { roleId: true, role: { select: { companyId: true, code: true } } } } }, orderBy: [{ displayName: 'asc' }, { id: 'asc' }], take: 1001 }),
    ]);
    if (assignments.length > 500 || users.length > 1000) {
      throw new OrderMainApprovalError('ORDER_APPROVAL_AUTHORITY_OVERFLOW', 503, '订单审批授权配置或成员数量超出安全上限，请联系管理员核对。');
    }
    const owner = (role: any) => companyId ? role.role?.companyId === companyId && role.role?.code === SYSTEM_ROLE_IDS.SUPER_ADMIN : OWNER_ROLE_IDS.has(role.roleId);
    const eligible = new Set<string>();
    for (const user of users) if (await canApprove(prisma, user.id, companyId)) eligible.add(user.id);
    return { assignments, users: users.filter((user: any) => eligible.has(user.id)).map(({ roles, ...user }: any) => ({ ...user, isOwner: roles.some(owner) })) };
  }

  // 内部服务方法，当前未直接挂载 HTTP 路由；经 loadOrderQueryReadAccess 实时核验账号有效、orders:read（含 permissionCeiling）及订单可见范围。
  async function listHistory(orderId: string, actor?: TokenPayload | null) {
    if (!actor?.userId) throw new OrderMainApprovalError('ORDER_NOT_FOUND', 404, '关联订单不存在或不在当前可读范围。');
    const access = await loadOrderQueryReadAccess(prisma, { actor });
    const visible = await prisma.order.findFirst({ where: { id: orderId, deletedAt: null, AND: [access.orderWhere] }, select: { id: true } });
    if (!visible) throw new OrderMainApprovalError('ORDER_NOT_FOUND', 404, '关联订单不存在或不在当前可读范围。');
    const items = await prisma.approvalRequest.findMany({ where: { actionType: ORDER_MAIN_APPROVAL_ACTION, targetType: 'Order', targetId: orderId },
      include: { requester: { select: { id: true, displayName: true } }, reviewer: { select: { id: true, displayName: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 201 });
    if (items.length > 200) {
      throw new OrderMainApprovalError('ORDER_APPROVAL_HISTORY_OVERFLOW', 503, '订单审批历史记录超出安全上限，请联系管理员核对。');
    }
    return Promise.all(items.map(async row => ({ ...row, ...await readOrderMainRejection(prisma, row), ...await readOrderMainWithdrawal(prisma, row) })));
  }

  /** 只替换当前公司（或无公司历史配置）的名单；别家公司的授权不读不改，名单里只能是本公司在职成员。 */
  async function replaceAuthorityConfig(input: { businessLine: OrderApprovalBusinessLine; userIds: string[]; actorId: string; companyId?: string | null }) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new OrderMainApprovalError('VALIDATION_FAILED', 400, '请求参数格式无效。');
    }
    if (input.businessLine !== 'fabric' && input.businessLine !== 'garment') {
      throw new OrderMainApprovalError('VALIDATION_FAILED', 400, '业务线参数无效，仅支持面料或成衣。');
    }
    if (!Array.isArray(input.userIds) || input.userIds.some(id => typeof id !== 'string' || !id.trim())) {
      throw new OrderMainApprovalError('VALIDATION_FAILED', 400, '审批人列表格式无效。');
    }
    if (input.userIds.length > 200) {
      throw new OrderMainApprovalError('VALIDATION_FAILED', 400, '单条业务线最多配置 200 位审批人。');
    }
    const userIds = [...new Set(input.userIds.map(id => id.trim()))], companyId = orderApprovalCompanyScope(input.companyId);
    return prisma.$transaction(async (tx: any) => {
      if (!companyId && typeof tx.company?.count === 'function' && await tx.company.count() > 0) {
        throw new OrderMainApprovalError('FORBIDDEN', 403, '多租户环境必须指定公司上下文后才能调整审批授权名单。');
      }
      if (companyId && typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
      }
      if (companyId && typeof tx.company?.findUnique === 'function') {
        const companyRow = await tx.company.findUnique({ where: { id: companyId }, select: { status: true } });
        if (!companyRow || companyRow.status !== 'active') {
          throw new OrderMainApprovalError('COMPANY_INACTIVE', 409, '公司已停用或不存在，不能调整审批授权名单。');
        }
      }
      if (input.actorId && typeof tx.userAccount?.findUnique === 'function') {
        const actorAccount = await tx.userAccount.findUnique({
          where: { id: input.actorId },
          select: { id: true, status: true, deletedAt: true, platformRole: true },
        });
        if (!actorAccount || actorAccount.deletedAt !== null || actorAccount.status !== 'active') {
          throw new OrderMainApprovalError('FORBIDDEN', 403, '当前操作账号已停用或失效，不能调整审批授权名单。');
        }
        if (actorAccount.platformRole !== 'platform_admin') {
          if (companyId && typeof tx.companyMember?.findUnique === 'function') {
            const actorMember = await tx.companyMember.findUnique({
              where: { companyId_userId: { companyId, userId: input.actorId } },
              select: { status: true },
            });
            if (!actorMember || actorMember.status !== 'active') {
              throw new OrderMainApprovalError('FORBIDDEN', 403, '当前操作人已不在本公司在职成员中，不能调整审批授权名单。');
            }
          }
          if (typeof tx.userRole?.findMany === 'function' && typeof tx.rolePermission?.findMany === 'function') {
            const actorRoles = await tx.userRole.findMany({
              where: { userId: input.actorId, ...(companyId ? { role: { companyId } } : {}) },
              select: { roleId: true },
              orderBy: { id: 'asc' },
              take: 201,
            });
            if (actorRoles.length > 200) {
              throw new OrderMainApprovalError('SERVICE_UNAVAILABLE', 503, '操作人岗位记录超出安全上限，请联系管理员核对。');
            }
            const roleIds = [...new Set(actorRoles.map((r: any) => r?.roleId).filter((id: unknown): id is string => typeof id === 'string' && Boolean(id)))];
            const roleScopes: string[] = [];
            let totalRows = 0;
            for (let i = 0; i < roleIds.length; i += 200) {
              const chunk = roleIds.slice(i, i + 200);
              const remaining = 5000 - totalRows;
              const rpRows = await tx.rolePermission.findMany({
                where: { roleId: { in: chunk } },
                select: { permission: { select: { scope: true } } },
                orderBy: { id: 'asc' },
                take: remaining + 1,
              });
              if (rpRows.length > remaining) {
                throw new OrderMainApprovalError('SERVICE_UNAVAILABLE', 503, '操作人权限记录超出安全上限，请联系管理员核对。');
              }
              totalRows += rpRows.length;
              for (const r of rpRows) if (r?.permission?.scope) roleScopes.push(r.permission.scope);
            }
            const effectiveScopes = typeof tx.userPermissionOverrides?.findMany === 'function'
              ? await loadEffectivePermissionScopes(tx, input.actorId, roleScopes, companyId ?? undefined)
              : roleScopes;
            const scopeSet = new Set(effectiveScopes);
            if (!scopeSet.has('*') && !scopeSet.has('users:admin')) {
              throw new OrderMainApprovalError('FORBIDDEN', 403, '当前操作人已失去主单审批授权管理权限。');
            }
          }
        }
      }
      const users = await tx.userAccount.findMany({ where: { id: { in: userIds }, ...(companyId ? activeCompanyUser(companyId) : { status: 'active', deletedAt: null }) }, select: { id: true }, orderBy: { id: 'asc' }, take: userIds.length + 1 });
      if (users.length !== userIds.length) throw new OrderMainApprovalError('ORDER_APPROVAL_AUTHORITY_INVALID_USER', 400, companyId ? '授权列表只能选择本公司在职成员。' : '授权列表包含停用、删除或不存在的账号。');
      for (const userId of userIds) if (!await canApprove(tx, userId, companyId)) throw new OrderMainApprovalError('ORDER_APPROVAL_AUTHORITY_INVALID_USER', 400, '审批人须持有订单写入权限。');
      const beforeAssignments = await tx.orderApprovalAuthority.findMany({ where: { businessLine: input.businessLine, active: true, companyId }, select: { userId: true }, orderBy: [{ userId: 'asc' }, { id: 'asc' }], take: ORDER_APPROVAL_AUTHORITY_CAP + 1 });
      if (beforeAssignments.length > ORDER_APPROVAL_AUTHORITY_CAP) {
        throw new OrderMainApprovalError('ORDER_APPROVAL_AUTHORITY_OVERFLOW', 503, '订单审批授权名单数量超出安全上限，请联系管理员核对。');
      }
      const beforeUserIds = beforeAssignments.map((row: any) => row.userId);
      await tx.orderApprovalAuthority.updateMany({ where: { businessLine: input.businessLine, companyId }, data: { active: false } });
      if (userIds.length) {
        const existingRows = await tx.orderApprovalAuthority.findMany({
          where: { companyId, businessLine: input.businessLine, userId: { in: userIds } },
          select: { id: true, userId: true },
          orderBy: { id: 'asc' },
          take: ORDER_APPROVAL_AUTHORITY_CAP + 1,
        });
        if (existingRows.length > ORDER_APPROVAL_AUTHORITY_CAP) {
          throw new OrderMainApprovalError('ORDER_APPROVAL_AUTHORITY_OVERFLOW', 503, '订单审批授权记录数量超出安全上限，请联系管理员核对。');
        }
        const existingByUserId = new Map<string, string>(
          existingRows
            .filter((row: any) => typeof row?.id === 'string' && row.id)
            .map((row: any) => [row.userId, row.id]),
        );
        const toReactivateIds = userIds.map(id => existingByUserId.get(id)).filter((id): id is string => Boolean(id));
        const toCreateUserIds = userIds.filter(id => !existingByUserId.has(id));
        if (toReactivateIds.length) {
          await tx.orderApprovalAuthority.updateMany({
            where: { id: { in: toReactivateIds } },
            data: { active: true, createdBy: input.actorId },
          });
        }
        if (toCreateUserIds.length) {
          if (typeof tx.orderApprovalAuthority.createMany === 'function') {
            await tx.orderApprovalAuthority.createMany({
              data: toCreateUserIds.map(userId => ({ companyId, userId, businessLine: input.businessLine, active: true, createdBy: input.actorId })),
            });
          } else {
            for (const userId of toCreateUserIds) {
              await tx.orderApprovalAuthority.create({ data: { companyId, userId, businessLine: input.businessLine, active: true, createdBy: input.actorId } });
            }
          }
        }
      }
      const assignments = await tx.orderApprovalAuthority.findMany({ where: { businessLine: input.businessLine, active: true, companyId }, include: { user: { select: { id: true, displayName: true, email: true } } }, orderBy: [{ userId: 'asc' }, { id: 'asc' }], take: ORDER_APPROVAL_AUTHORITY_CAP + 1 });
      if (assignments.length > ORDER_APPROVAL_AUTHORITY_CAP) {
        throw new OrderMainApprovalError('ORDER_APPROVAL_AUTHORITY_OVERFLOW', 503, '订单审批授权名单数量超出安全上限，请联系管理员核对。');
      }
      await writeRouteAuditLog({ prisma: tx, actorId: input.actorId, source: 'admin:order-approval-authorities',
        operation: 'replace_order_approval_authorities', targetType: 'OrderApprovalAuthority', targetId: input.businessLine,
        before: { businessLine: input.businessLine, userIds: beforeUserIds },
        after: { businessLine: input.businessLine, userIds }, companyId });
      return assignments;
    }, { isolationLevel: 'Serializable' });
  }

  async function decide(input: { approvalId: string; actorId: string; decision: 'approved' | 'rejected'; note?: string;
    rejectionReason?: string; requestedChanges?: string; reviewContentVersion?: string; trustedActor?: TokenPayload | null }) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || typeof input.approvalId !== 'string' || !input.approvalId.trim()
      || typeof input.actorId !== 'string' || !input.actorId.trim()
      || (input.decision !== 'approved' && input.decision !== 'rejected')) {
      throw new OrderMainApprovalError('VALIDATION_FAILED', 400, '审批参数或决议类型无效。');
    }
    if (input.trustedActor && input.trustedActor.userId !== input.actorId) throw new OrderMainApprovalError('FORBIDDEN', 403, '审批主体与当前账号不一致。');
    const prior = input.trustedActor ?? { userId: input.actorId } as TokenPayload;
    await currentOrderLineWriteActor(prisma, prior, 'update');
    const rejectionReason = typeof input.rejectionReason === 'string' ? input.rejectionReason.trim() : '';
    const requestedChanges = typeof input.requestedChanges === 'string' ? input.requestedChanges.trim() : '';
    if (input.decision === 'rejected' && (!rejectionReason || !requestedChanges))
      throw new OrderMainApprovalError('VALIDATION_FAILED', 400, '退回原因和具体修改要求必须分别填写。');
    let committedEvent: Parameters<typeof persistBusinessEventInTransaction>[1] | undefined;
    let result;
    try { result = await prisma.$transaction(async (tx: any) => {
      let currentActor = await currentOrderLineWriteActor(tx, prior, 'update');
      if (!hasScope({ ...currentActor, roles: [] }, 'orders:write')) throw new OrderMainApprovalError('FORBIDDEN', 403, '当前账号没有订单审批写权限。');
      const target = await tx.approvalRequest.findUnique({ where: { id: input.approvalId }, select: { targetId: true, targetType: true, actionType: true } });
      if (!target?.targetId || target.targetType !== 'Order' || target.actionType !== ORDER_MAIN_APPROVAL_ACTION)
        throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      // 锁前先校验目标订单可见性与租户范围，避免跨租户锁探测与存在性预言机（参照 orderLineWriteAccess）。
      const preVisible = await tx.order.findFirst({ where: { id: target.targetId, deletedAt: null, AND: [await freshOrderLineScope(tx, currentActor)] }, select: { id: true } });
      if (!preVisible) throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${target.targetId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "ApprovalRequest" WHERE "id" = ${input.approvalId} FOR UPDATE`;
      currentActor = await currentOrderLineWriteActor(tx, prior, 'update');
      if (!hasScope({ ...currentActor, roles: [] }, 'orders:write')) throw new OrderMainApprovalError('FORBIDDEN', 403, '当前账号没有订单审批写权限。');
      const approval = await tx.approvalRequest.findUnique({ where: { id: input.approvalId } });
      if (!approval || approval.actionType !== ORDER_MAIN_APPROVAL_ACTION || approval.targetType !== 'Order' || !approval.targetId)
        throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      // 锁后二次复检可见性与关联一致性，统一返回 404 APPROVAL_NOT_FOUND 消除状态/指派预言机。
      const visible = await tx.order.findFirst({ where: { id: target.targetId, deletedAt: null, AND: [await freshOrderLineScope(tx, currentActor)] }, select: { id: true } });
      if (!visible || approval.targetId !== visible.id) throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      if (approval.status !== 'pending') throw new OrderMainApprovalError('APPROVAL_ALREADY_DECIDED', 409, '该主单审批已由其他审批人处理。');
      // 传入时必须精确匹配（含空串拦截）；当前无直接 HTTP 路由调用 decide，缺省仅兼容既有调用契约。
      if (input.reviewContentVersion !== undefined && input.reviewContentVersion !== approvalReviewContentVersion(approval))
        throw new OrderMainApprovalError('ORDER_APPROVAL_CONTENT_CHANGED', 409, '审批内容已变化，请重新审阅本次原件。');
      if (!asIds(approval.eligibleReviewerIds).includes(input.actorId)) throw new OrderMainApprovalError('APPROVAL_NOT_ASSIGNED', 403, '你不在该订单提交时冻结的审批授权名单中。');
      const payload: any = approval.payload || {};
      const order = await tx.order.findUnique({ where: { id: approval.targetId }, include: { lines: { orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }], take: 2001 } } });
      if (!order || order.deletedAt) throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      if (Array.isArray(order.lines) && order.lines.length > 2000) throw new OrderMainApprovalError('ORDER_LINES_CAP_EXCEEDED', 503, '订单条目数量超出单次主单审批安全上限（2000 条），请联系管理员核对。');
      const currentReviewers = await resolveEligibleReviewerIds(tx, orderApprovalBusinessLine(order), currentActor?.companyId ?? prior.companyId);
      if (!currentReviewers.includes(input.actorId)) throw new OrderMainApprovalError('APPROVAL_NOT_ASSIGNED', 403, '当前账号已不具备该业务域的主单审批资格。');
      const frozenEvidence = verifyOrderMainFrozenEvidence(approval, order);
      if (frozenEvidence === 'legacy_unverifiable') throw new OrderMainApprovalError('ORDER_APPROVAL_EVIDENCE_UNKNOWN', 409, '历史冻结依据无法核验，请撤回后重新提交准确快照。');
      const liveFingerprint = orderMainSnapshotFingerprint({ order: { ...order, lines: order.lines }, businessLine: payload.businessLine });
      const expectedFingerprint = payload.contentFingerprintAlgorithm === 'canonical_v1'
        ? payload.contentFingerprint
        : orderMainSnapshotFingerprint(payload.snapshot);
      if (liveFingerprint !== expectedFingerprint) throw new OrderMainApprovalError('ORDER_APPROVAL_CONTENT_CHANGED', 409, '审批期间订单内容发生变化，已阻止决议；请重新提交审批。');
      if (input.decision === 'approved' && order.status !== 'Pending') throw new OrderMainApprovalError('ORDER_NOT_DRAFT', 409, '订单已不处于待确认状态。');
      if (input.decision === 'approved' && isInternalOrderPurpose(order.orderPurpose)) await currentInternalDemand(tx, order);
      // 在锁定 Order + ApprovalRequest 并核验状态/版本/指纹后，于同一 Serializable 事务内执行只读确认门禁，
      // 显式关闭 autoCreateApprovals，避免事务回滚后留下幽灵信用/MOQ 例外审批单或嵌套 $transaction 异常。
      let creditExceptionPass: any = null;
      if (input.decision === 'approved') {
        const gates = await evaluateOrderConfirmGates({
          prisma: tx, orderId: order.id, actorId: input.actorId, logScope: 'order:main-approval',
          autoCreateApprovals: false, companyId: currentActor?.companyId ?? prior.companyId,
        });
        if (!gates.allowed) throw new OrderMainApprovalError(gates.error.code, gates.error.code === 'CREDIT_CHECK_FAILED' ? 503 : 409,
          `主单审批不能确认订单：${gates.error.message}`);
        creditExceptionPass = gates.creditExceptionPass;
      }
      const now = new Date();
      const note = input.decision === 'rejected' ? `驳回原因：${rejectionReason}\n需要修改的内容：${requestedChanges}` : input.note?.trim() || null;
      const changed = await tx.approvalRequest.updateMany({ where: { id: approval.id, status: 'pending' }, data: {
        status: input.decision, reviewerId: input.actorId, decidedAt: now, decisionNote: note,
      } });
      if (changed.count !== 1) throw new OrderMainApprovalError('APPROVAL_ALREADY_DECIDED', 409, '该主单审批已由其他审批人处理。');
      if (input.decision === 'approved') {
        const updated = await tx.order.updateMany({ where: { id: order.id, status: 'Pending', deletedAt: null }, data: { status: 'Confirmed', updatedAt: BigInt(Date.now()) } });
        if (updated.count !== 1) throw new OrderMainApprovalError('ORDER_NOT_DRAFT', 409, '订单状态已变化，批准未能生效。');
        const transitionId = `OST_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await tx.orderStatusTransition.create({ data: { id: transitionId, orderId: order.id, fromStatus: 'Pending', toStatus: 'Confirmed',
          note: `主单审批通过：${approval.id}`, operator: input.actorId, lineId: null, createdAt: BigInt(Date.now()) } });
        const committedOrder = await tx.order.findUniqueOrThrow({ where: { id: order.id }, include: { lines: { orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }], take: 2001 } } });
        if (Array.isArray(committedOrder.lines) && committedOrder.lines.length > 2000) throw new OrderMainApprovalError('ORDER_LINES_CAP_EXCEEDED', 503, '订单条目数量超出单次主单审批安全上限（2000 条），请联系管理员核对。');
        await syncOrderEntityReferences(prisma, committedOrder, { source: 'order:main-approval' }, tx);
        await writeRouteAuditLog({ prisma: tx, actorId: input.actorId, source: 'api:order-main-approval',
          operation: 'transition_order_status', targetType: 'Order', targetId: order.id,
          before: { status: 'Pending' }, after: { status: 'Confirmed', transitionId },
          companyId: currentActor?.companyId ?? prior.companyId });
        const event = { id: `bev_OrderConfirmed_${transitionId}`, type: 'OrderConfirmed', sourceEntityType: 'Order',
          sourceEntityId: order.id, orderId: order.id, payload: { poNumber: order.poNumber, fromStatus: 'Pending',
            customer: order.customer, transitionId }, actorId: input.actorId, transactionId: transitionId, occurredAt: Date.now() };
        await persistBusinessEventInTransaction(tx, event as any);
        if (creditExceptionPass) await consumeCreditException({
          exceptionService: creditExceptionPass.service, exceptionId: creditExceptionPass.exception.id,
          scope: creditExceptionPass.scope, actorId: input.actorId, tx,
          note: `订单 ${order.id} 确认（Confirmed）经信用例外 ${creditExceptionPass.exception.exceptionNumber} 放行`,
        });
        committedEvent = event as Parameters<typeof persistBusinessEventInTransaction>[1];
      }
      await writeRouteAuditLog({ prisma: tx, actorId: input.actorId, source: 'api:order-main-approval',
        operation: input.decision === 'approved' ? 'approve_order_main_approval' : 'reject_order_main_approval',
        targetType: 'ApprovalRequest', targetId: approval.id,
        after: { orderId: order.id, round: payload.round, businessLine: payload.businessLine, decision: input.decision, note,
          rejectionReason: input.decision === 'rejected' ? rejectionReason : null, requestedChanges: input.decision === 'rejected' ? requestedChanges : null },
        companyId: currentActor?.companyId ?? prior.companyId });
      return tx.approvalRequest.findUnique({ where: { id: approval.id }, include: { requester: { select: { id: true, displayName: true } }, reviewer: { select: { id: true, displayName: true } } } });
    }, { isolationLevel: 'Serializable' }); }
    catch (error) {
      if (!isOrderLineStorageConflict(error)) throw error;
      const conflictActor = await currentOrderLineWriteActor(prisma, prior, 'update');
      if (!hasScope({ ...conflictActor, roles: [] }, 'orders:write')) throw new OrderMainApprovalError('FORBIDDEN', 403, '当前账号没有订单审批写权限。');
      const current = await prisma.approvalRequest.findUnique({ where: { id: input.approvalId } });
      if (!current?.targetId || current.actionType !== ORDER_MAIN_APPROVAL_ACTION || current.targetType !== 'Order')
        throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      const visible = await prisma.order.findFirst({ where: { id: current.targetId, deletedAt: null, AND: [await freshOrderLineScope(prisma, conflictActor)] }, select: { id: true } });
      if (!visible) throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      // Re-read only. Never rerun a losing decision transaction.
      if (current.status !== 'pending')
        throw new OrderMainApprovalError('APPROVAL_ALREADY_DECIDED', 409, '该主单审批已处理，请重新读取实际审批人和结果。');
      throw new OrderMainApprovalError('ORDER_APPROVAL_CONFLICT', 409, '主单审批正在被处理，请刷新后重试。');
    }
    if (committedEvent) publishBusinessEvent({ ...committedEvent, eventId: committedEvent.id }).catch(() => { /* durable event remains recoverable */ });
    return result ? { ...result, ...(await readOrderMainRejection(prisma, result)) } : result;
  }

  async function withdraw(input: { approvalId: string; actor: TokenPayload; requestKey: string; reviewContentVersion: string; reason: string }) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || typeof input.approvalId !== 'string' || !input.approvalId.trim()
      || typeof input.actor?.userId !== 'string' || !input.actor.userId.trim()) {
      throw new OrderMainApprovalError('VALIDATION_FAILED', 400, '撤回审批参数无效。');
    }
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason || reason.length > 4000 || typeof input.requestKey !== 'string' || !input.requestKey.trim() || input.requestKey.length > 128
      || !/^[a-f0-9]{64}$/.test(input.reviewContentVersion)) throw new OrderMainApprovalError('VALIDATION_FAILED', 400, '撤回须填写原因、稳定请求键和准确审批版本。');
    try { return await prisma.$transaction(async (tx: any) => {
      let actor = await currentOrderLineWriteActor(tx, input.actor, 'update');
      if (!hasScope({ ...actor, roles: [] }, 'orders:write')) throw new OrderMainApprovalError('FORBIDDEN', 403, '当前账号没有订单写权限。');
      const withdrawCompanyId = orderApprovalCompanyScope(actor?.companyId ?? input.actor.companyId);
      const commandHash = orderMainSnapshotFingerprint({
        operation: 'withdraw_order_main_approval',
        approvalId: input.approvalId,
        actorId: input.actor.userId,
        requestKey: input.requestKey,
        reviewContentVersion: input.reviewContentVersion,
        reason,
        ...(withdrawCompanyId ? { companyId: withdrawCompanyId } : {}),
      });
      if (typeof tx.$executeRaw === 'function') {
        const lockKey = `order-main-withdraw:${withdrawCompanyId ?? ''}:${actor.userId}:${input.requestKey}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
      }
      const candidate = await tx.approvalRequest.findUnique({ where: { id: input.approvalId } });
      if (!candidate?.targetId || candidate.actionType !== ORDER_MAIN_APPROVAL_ACTION || candidate.targetType !== 'Order')
        throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      // 锁前先校验目标订单可见性与租户范围，消除跨租户 FOR UPDATE 锁探测与存在性预言机（对齐 decide）。
      const preVisible = await tx.order.findFirst({ where: { id: candidate.targetId, deletedAt: null, AND: [await freshOrderLineScope(tx, actor)] }, select: { id: true } });
      if (!preVisible) throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${candidate.targetId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "ApprovalRequest" WHERE "id" = ${input.approvalId} FOR UPDATE`;
      actor = await currentOrderLineWriteActor(tx, input.actor, 'update');
      if (!hasScope({ ...actor, roles: [] }, 'orders:write')) throw new OrderMainApprovalError('FORBIDDEN', 403, '当前账号没有订单写权限。');
      const approval = await tx.approvalRequest.findUnique({ where: { id: input.approvalId } });
      const order = await tx.order.findFirst({ where: { id: candidate.targetId, deletedAt: null, AND: [await freshOrderLineScope(tx, actor)] } });
      if (!order || !approval || approval.targetId !== order.id) throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      if (approval.requesterId !== actor.userId && !(await resolveEligibleReviewerIds(tx, orderApprovalBusinessLine(order), actor?.companyId ?? input.actor.companyId)).includes(actor.userId))
        throw new OrderMainApprovalError('APPROVAL_NOT_ASSIGNED', 403, '只有原提交人或当前同域审批负责人可撤回。');
      const expectedWithdrawActor = typeof actor.userId === 'string' ? actor.userId.trim() : '';
      const matchesWithdrawActor = (row: any) => {
        if (!expectedWithdrawActor || expectedWithdrawActor === SYSTEM_AUDIT_ACTOR) return false;
        const rowActor = typeof row?.actorId === 'string' ? row.actorId.trim() : '';
        if (rowActor === expectedWithdrawActor) return true;
        return rowActor === SYSTEM_AUDIT_ACTOR && typeof row?.detail?.unknownActorClaim === 'string' && row.detail.unknownActorClaim.trim() === expectedWithdrawActor;
      };
      const isMatchingWithdrawAudit = (row: any) =>
        matchesWithdrawActor(row) && row?.detail?.after?.requestKey === input.requestKey;
      const findNewestWithdrawAudit = async (where: any) => {
        if (typeof tx.auditLog?.findMany === 'function') {
          const rows = await tx.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 51 });
          if (Array.isArray(rows)) {
            if (rows.length > 50) {
              throw new OrderMainApprovalError('AUDIT_EVIDENCE_OVERFLOW', 503, '主单审批撤回审计记录超出安全上限，请联系管理员核对。');
            }
            const matched = rows.find(isMatchingWithdrawAudit);
            if (matched) return matched;
            if (rows.length > 0) return null;
          }
        }
        if (typeof tx.auditLog?.findFirst === 'function') {
          const row = await tx.auditLog.findFirst({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
          return row && isMatchingWithdrawAudit(row) ? row : null;
        }
        return null;
      };
      const directOriginal = expectedWithdrawActor
        ? await findNewestWithdrawAudit({
            actorId: expectedWithdrawActor,
            action: 'withdraw_order_main_approval',
            ...(withdrawCompanyId ? { companyId: withdrawCompanyId } : {}),
            detail: { path: ['after', 'requestKey'], equals: input.requestKey },
          })
        : null;
      const sysOriginal = expectedWithdrawActor
        ? await findNewestWithdrawAudit({
            actorId: SYSTEM_AUDIT_ACTOR,
            action: 'withdraw_order_main_approval',
            ...(withdrawCompanyId ? { companyId: withdrawCompanyId } : {}),
            AND: [
              { detail: { path: ['after', 'requestKey'], equals: input.requestKey } },
              { detail: { path: ['unknownActorClaim'], equals: expectedWithdrawActor } },
            ],
          })
        : null;
      const pickNewest = (a: any, b: any) => {
        if (!a) return b;
        if (!b) return a;
        const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        if (tb !== ta) return tb > ta ? b : a;
        return String(b.id ?? '') > String(a.id ?? '') ? b : a;
      };
      const original = pickNewest(directOriginal, sysOriginal);
      if (original) {
        if (original.targetId !== approval.id || original.detail?.after?.commandHash !== commandHash)
          throw new OrderMainApprovalError('ORDER_APPROVAL_CONFLICT', 409, '该请求键已经用于不同的撤回内容。');
        if (approval.status !== 'cancelled' || !original.detail?.after?.commandAck)
          throw new OrderMainApprovalError('ORDER_APPROVAL_CONFLICT', 409, '原撤回回执与审批事实不一致。');
        return { ok: true, item: approval, commandAck: original.detail.after.commandAck, replayed: true };
      }
      if (approval.status !== 'pending') throw new OrderMainApprovalError('APPROVAL_ALREADY_DECIDED', 409, '该主单审批已处理，不能撤回。');
      if (approvalReviewContentVersion(approval) !== input.reviewContentVersion)
        throw new OrderMainApprovalError('ORDER_APPROVAL_CONTENT_CHANGED', 409, '审批内容已变化，请重新加载后再撤回。');
      if (order.status !== 'Pending') throw new OrderMainApprovalError('ORDER_NOT_DRAFT', 409, '订单已非草稿，不能撤回。');
      const changed = await tx.approvalRequest.updateMany({ where: { id: approval.id, status: 'pending' }, data: {
        status: 'cancelled', decidedAt: new Date(), decisionNote: `撤回原因：${reason}` } });
      if (changed.count !== 1) throw new OrderMainApprovalError('APPROVAL_ALREADY_DECIDED', 409, '该主单审批已处理，不能撤回。');
      const commandAck = { schemaVersion: 1, operation: 'withdraw_order_main_approval', requestKey: input.requestKey,
        approvalId: approval.id, orderId: order.id, status: 'cancelled', actorId: actor.userId, reason, commandHash,
        reviewContentVersion: input.reviewContentVersion };
      await writeRouteAuditLog({ prisma: tx, actorId: actor.userId, source: 'api:order-main-approval', operation: 'withdraw_order_main_approval',
        targetType: 'ApprovalRequest', targetId: approval.id, before: { status: 'pending' },
        after: { status: 'cancelled', orderId: order.id, requestKey: input.requestKey, commandHash, reason, withdrawnBy: actor.userId, commandAck },
        companyId: actor?.companyId ?? input.actor.companyId });
      return { ok: true, item: await tx.approvalRequest.findUnique({ where: { id: approval.id } }), commandAck, replayed: false };
    }, { isolationLevel: 'Serializable' }); }
    catch (error) {
      if (!isOrderLineStorageConflict(error)) throw error;
      const conflictActor = await currentOrderLineWriteActor(prisma, input.actor, 'update');
      if (!hasScope({ ...conflictActor, roles: [] }, 'orders:write')) throw new OrderMainApprovalError('FORBIDDEN', 403, '当前账号没有订单写权限。');
      const current = await prisma.approvalRequest.findUnique({ where: { id: input.approvalId } });
      if (!current?.targetId || current.actionType !== ORDER_MAIN_APPROVAL_ACTION || current.targetType !== 'Order')
        throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      const visible = await prisma.order.findFirst({ where: { id: current.targetId, deletedAt: null, AND: [await freshOrderLineScope(prisma, conflictActor)] }, select: { id: true } });
      if (!visible) throw new OrderMainApprovalError('APPROVAL_NOT_FOUND', 404, '主单审批不存在。');
      throw new OrderMainApprovalError('ORDER_APPROVAL_CONFLICT', 409, '审批正在被处理，请使用原请求重试撤回或读回实际结果。');
    }
  }

  const readAccess = (tx: any, approval: any, actor: TokenPayload) => readOrderMainApprovalAccess(tx, approval, actor, (db, line) => resolveEligibleReviewerIds(db, line, actor.companyId));
  return { submit, decide, withdraw, readAccess, resolveEligibleReviewerIds, listAuthorityConfig, replaceAuthorityConfig, listHistory };
}
