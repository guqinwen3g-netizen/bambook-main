import { resolveQuotationBusinessLeader } from './quotationBusinessLeader';
/**
 * approvalCreateService.ts — DR-007 业务审批单创建服务（reviewerId 服务端解析唯一入口）
 *
 * 设计真源：
 *   - docs/design/04-模块设计/07-AI助手/审批与human-in-the-loop.md §14（DR7-A1/A2）
 *   - docs/design/02-数据模型/底座域模型组.md §39（BASE-39-A2/B1/B4）
 *
 * 铁律（fail-closed）：
 *   1. reviewerId / reviewerResolverRoute / departmentSnapshotId 三个 createOnce 字段
 *      必须且只能由 routingService 解析结果写入
 *   2. 前端传入 reviewerId（clientSuppliedReviewerId）一律忽略并置 clientReviewerIdSupplied=true
 *      + 写越权注入审计日志（DR7-A2：APPROVAL_CLIENT_REVIEWERID_IGNORED_ATTEMPT）
 *   3. 路由解析抛 NO_REVIEWER_RESOLVED 时原样上抛（绝不允许 reviewerId=null 落库，BASE-39-B4）
 *   4. 其他创建失败统一包装 APPROVAL_CREATE_FAILED
 */

import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { logger } from '../lib/logger';
import { NO_REVIEWER_RESOLVED, type ApprovalRoutingService } from './approvalRoutingService';
import { canonicalClaimJson, CLAIM_APPROVAL_ACTION, CLAIM_APPROVAL_TARGET } from '../claims/claimApprovalFact';
import { resolveAuditActorId } from '../audit/routeAudit';
import { currentCompanyId, currentPlatformCompanyActorId, currentPlatformCompanyContext, runWithCompanyContext } from '../auth/requestCompanyContext';

export const APPROVAL_CREATE_FAILED = 'APPROVAL_CREATE_FAILED';

/**
 * 审批单创建所需的最小 DB 面（结构化类型，避免把 PrismaClient 的具体类型钉死）。
 * 传事务客户端（`tx`）时，审批单与其审计**与调用方同事务**提交/回滚。
 */
export type ApprovalDbClient = {
  approvalRequest: {
    findFirst: (args: unknown) => Promise<any>;
    findMany?: (args: unknown) => Promise<any[]>;
    create: (args: unknown) => Promise<any>;
  };
  department?: {
    findMany?: (args: unknown) => Promise<any[]>;
  };
  auditLog: { create: (args: unknown) => Promise<any> };
  $executeRaw?: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
  $transaction?: <T>(fn: (tx: ApprovalDbClient) => Promise<T>) => Promise<T>;
};

const APPROVAL_SCOPE_COMPANY_KEY = '_scopeCompanyId';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readScopeCompanyId(payload: unknown): string | null {
  if (!isPlainRecord(payload)) return null;
  const raw = payload[APPROVAL_SCOPE_COMPANY_KEY];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

const APPROVAL_UNKNOWN_REQUESTER_KEY = '_unknownRequesterClaim';

function stripInternalApprovalScope(payload: unknown): unknown {
  if (!isPlainRecord(payload) || (!(APPROVAL_SCOPE_COMPANY_KEY in payload) && !(APPROVAL_UNKNOWN_REQUESTER_KEY in payload))) return payload;
  const copy: Record<string, unknown> = { ...payload };
  delete copy[APPROVAL_SCOPE_COMPANY_KEY];
  delete copy[APPROVAL_UNKNOWN_REQUESTER_KEY];
  return copy;
}

function stampApprovalPayload(payload: Record<string, unknown>, effectiveCompanyId: string | null | undefined): Record<string, unknown> {
  const cleaned = stripInternalApprovalScope(payload) as Record<string, unknown>;
  if (!effectiveCompanyId) return cleaned;
  return { ...cleaned, [APPROVAL_SCOPE_COMPANY_KEY]: effectiveCompanyId };
}

export interface CreateBusinessApprovalInput {
  requesterId: string;
  actionType: string;
  targetType: string;
  targetId?: string | null;
  payload: Record<string, unknown>;
  risk?: string;
  /** 可选：显式公司上下文（缺省由 requestCompanyContext 决定） */
  companyId?: string | null;
  /** 前端越权传入的 reviewerId（将被忽略，仅作审计标记） */
  clientSuppliedReviewerId?: string | null;
  /**
   * ★ 可选：调用方的事务客户端。
   *
   * 为什么需要（2026-09-19 修 PAYR 取号并发时加）：有些业务把「取号 → 建审批单 → 主单落库」
   * 当成一个原子动作。若审批单走**服务自身的 prisma**（事务外），主单落库回滚后
   * 审批单已经提交 ⇒ 留下**孤儿审批单**（审批台有单、业务单不存在）。
   * 传入 `tx` 后三者同生共死。
   *
   * ⚠️ 不传时行为与以前**逐字节一致**（走 `opts.prisma`），因此对既有 6 处调用方零影响。
   */
  client?: ApprovalDbClient | null;
}

export interface ApprovalCreateServiceOptions {
  prisma: PrismaClient;
  routingService: ApprovalRoutingService;
}

export function createApprovalCreateService(opts: ApprovalCreateServiceOptions) {
  const { prisma, routingService } = opts;

  // ── 内部：包装创建失败错误（保留 NO_REVIEWER_RESOLVED 原样上抛语义；仅 4xx 客户端校验回显原文，5xx 脱敏防 SQL 泄漏） ──
  function wrapCreateError(cause: unknown): Error & { code: string; statusCode: number } {
    const message = cause instanceof Error ? cause.message : String(cause);
    const causeStatus = (cause as any)?.statusCode;
    const isClientError = typeof causeStatus === 'number' && Number.isInteger(causeStatus) && causeStatus >= 400 && causeStatus < 500;
    const publicMessage = isClientError
      ? `${APPROVAL_CREATE_FAILED}: ${message}`
      : `${APPROVAL_CREATE_FAILED}: 审批单创建失败，请稍后重试`;
    const err = new Error(publicMessage) as Error & { code: string; statusCode: number; cause?: unknown };
    err.code = APPROVAL_CREATE_FAILED;
    err.statusCode = isClientError ? causeStatus : 500;
    err.cause = cause;
    return err;
  }

  async function writeIgnoredReviewerAudit(
    db: ApprovalDbClient,
    params: {
      approvalId: string;
      requesterId: string;
      suppliedReviewerId: string;
      resolvedReviewerId: string;
      route: string;
      existingPendingHit: boolean;
      companyId?: string | null;
    },
  ) {
    const resolvedActor = await resolveAuditActorId(db, params.requesterId);
    const detail: Record<string, unknown> = {
      source: 'approvalCreateService',
      suppliedReviewerId: params.suppliedReviewerId,
      resolvedReviewerId: params.resolvedReviewerId,
      route: params.route,
    };
    if (params.existingPendingHit) detail.existingPendingHit = true;
    if (resolvedActor.unknownClaim) {
      detail.rawActorId = resolvedActor.unknownClaim;
      detail.unknownActorClaim = resolvedActor.unknownClaim;
    }

    await db.auditLog.create({
      data: {
        id: `alog_${randomUUID()}`,
        actorId: resolvedActor.actorId,
        action: 'APPROVAL_CLIENT_REVIEWERID_IGNORED_ATTEMPT',
        targetType: 'ApprovalRequest',
        targetId: params.approvalId,
        detail: detail as any,
        operationType: 'create',
        fieldPath: 'reviewerId',
        afterValue: params.resolvedReviewerId,
        transactionId: null,
        companyId: params.companyId?.trim() || null,
      },
    });
    logger.warn(
      params.existingPendingHit
        ? '[ApprovalCreate] 命中既有未决审批，前端传入 reviewerId 已忽略并审计'
        : '[ApprovalCreate] 前端传入 reviewerId 已忽略并审计',
      {
        approvalId: params.approvalId,
        requesterId: params.requesterId,
        suppliedReviewerId: params.suppliedReviewerId,
        resolvedReviewerId: params.resolvedReviewerId,
      },
    );
  }

  async function createBusinessApproval(input: CreateBusinessApprovalInput) {
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      typeof input.requesterId !== 'string' ||
      !input.requesterId.trim() ||
      typeof input.actionType !== 'string' ||
      !input.actionType.trim() ||
      typeof input.targetType !== 'string' ||
      !input.targetType.trim()
    ) {
      throw Object.assign(new Error('审批创建参数格式无效'), {
        code: 'APPROVAL_CREATE_FAILED',
        statusCode: 400,
      });
    }
    const {
      requesterId,
      actionType,
      targetType,
      targetId = null,
      payload,
      risk = 'high',
      companyId,
      clientSuppliedReviewerId = null,
      client = null,
    } = input;

    const rawCtxCompanyId = currentCompanyId();
    const rawInputCompanyId = companyId;
    if (typeof rawCtxCompanyId === 'string' && !rawCtxCompanyId.trim()) {
      throw Object.assign(new Error('当前会话公司标识无效'), {
        code: 'FORBIDDEN',
        statusCode: 403,
      });
    }
    const normCtxCompanyId = typeof rawCtxCompanyId === 'string' ? rawCtxCompanyId.trim() : rawCtxCompanyId;
    // 无 ALS 会话上下文时，空白 input.companyId 归一化为 null（兼容 approvalCreateService.test.ts 单租户防 @db.Uuid 空串契约）；
    // 在明确公司上下文中传入空白或跨公司 companyId 则直接拒绝（normCtxCompanyId !== normInputCompanyId）。
    const normInputCompanyId = typeof rawInputCompanyId === 'string' ? (rawInputCompanyId.trim() || null) : rawInputCompanyId;
    if (normCtxCompanyId !== undefined && normInputCompanyId !== undefined && normCtxCompanyId !== normInputCompanyId) {
      throw Object.assign(new Error('当前会话与审批公司上下文不一致'), {
        code: 'FORBIDDEN',
        statusCode: 403,
      });
    }
    const effectiveCompanyId = normInputCompanyId !== undefined ? normInputCompanyId : normCtxCompanyId;
    const executeInDb = async (db: ApprovalDbClient, useExplicitTxClient: boolean) => {
      // 1. DR-007 组织归属解析（fail-closed：NO_REVIEWER_RESOLVED 原样上抛）
      let resolution;
      try {
        const claimAction = actionType === CLAIM_APPROVAL_ACTION;
        const claimTarget = targetType === CLAIM_APPROVAL_TARGET;
        if (claimAction !== claimTarget) throw Object.assign(new Error('索赔审批 actionType/targetType 必须准确匹配'), { statusCode: 400 });
        const quotationTotalAction = actionType === 'quotation:total_approve';
        if (quotationTotalAction && (targetType !== 'Quotation' || !targetId?.trim())) {
          throw Object.assign(new Error('报价总价审批 actionType/targetType/targetId 必须准确匹配'), { statusCode: 400 });
        }
        const resolve = claimAction ? routingService.resolveClaimLeader : routingService.resolveReviewerByDepartment;
        const callResolve = () => (useExplicitTxClient ? resolve(requesterId, db) : resolve(requesterId));
        const platformCtx = currentPlatformCompanyContext();
        const platformActorId = currentPlatformCompanyActorId();
        resolution = quotationTotalAction && targetId
          ? await resolveQuotationBusinessLeader(db, targetId, effectiveCompanyId !== undefined ? { companyId: effectiveCompanyId } : undefined)
          : companyId !== undefined
            ? await runWithCompanyContext(
                effectiveCompanyId ?? null,
                callResolve,
                platformCtx?.companyId === (effectiveCompanyId ?? null) ? platformCtx : undefined,
                platformCtx?.companyId === (effectiveCompanyId ?? null) ? platformActorId : undefined,
              )
            : await callResolve();
      } catch (e: any) {
        if (e?.code === NO_REVIEWER_RESOLVED) throw e;
        throw wrapCreateError(e);
      }

      const clientSupplied = Boolean(clientSuppliedReviewerId && String(clientSuppliedReviewerId).trim());

      try {
        const resolvedRequester = await resolveAuditActorId(db, requesterId);
        const effectiveRequesterId = resolvedRequester.actorId;
        const expectedUnknownClaim = resolvedRequester.unknownClaim ?? null;
        const matchesRequesterClaim = (cand: any) =>
          ((cand?.payload as Record<string, unknown> | undefined)?.[APPROVAL_UNKNOWN_REQUESTER_KEY] ?? null) === expectedUnknownClaim;
        // 1.4 事务级咨询锁：关闭 check-then-create TOCTOU 竞态（不改 schema/迁移）
        if (typeof db.$executeRaw === 'function') {
          const lockKey = `approval-create:${effectiveCompanyId ?? ''}:${requesterId}:${actionType}:${targetType}:${targetId ?? ''}`;
          await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
        }

        // 1.5 DR-007 单人单次防重：同公司 + requester + actionType + targetId 已有 pending 单 → 幂等返回
        //     - 真实 Prisma 客户端（支持 findMany）不按单一 departmentSnapshotId 窄查，避免同公司调岗绕过防重，
        //       并通过服务端落库的 _scopeCompanyId / 部门归属精确隔离跨租户 DEPT_NONE 哨兵碰撞；
        //     - 仅提供 findFirst 的最小 mock 客户端保持兼容，并同样拒绝 _scopeCompanyId 跨司错配。
        const reviewerScopeWhere = {
          status: 'active',
          deletedAt: null,
          ...(effectiveCompanyId ? { companyMembers: { some: { companyId: effectiveCompanyId, status: 'active' } } } : {}),
        };
        let existing: any = null;
        if (typeof db.approvalRequest.findMany === 'function') {
          const DEDUP_PENDING_CAP = 50;
          const rawCandidates = await db.approvalRequest.findMany({
            where: {
              requesterId: effectiveRequesterId,
              actionType,
              targetType,
              targetId,
              status: 'pending',
              reviewer: reviewerScopeWhere,
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: DEDUP_PENDING_CAP + 1,
          });
          if (rawCandidates.length > DEDUP_PENDING_CAP) {
            throw Object.assign(
              new Error('待审批防重记录超出安全上限，请先处理积压待审单后再提交'),
              { code: 'APPROVAL_CAPACITY_EXCEEDED', status: 503, statusCode: 503 },
            );
          }
          const candidates = rawCandidates.filter(matchesRequesterClaim);
          if (!effectiveCompanyId) {
            existing = candidates[0] ?? null;
          } else {
            const legacyDeptIds = new Set<string>();
            for (const cand of candidates) {
              if (readScopeCompanyId(cand?.payload)) continue;
              const deptId = typeof cand?.departmentSnapshotId === 'string' ? cand.departmentSnapshotId.trim() : '';
              if (deptId && deptId !== 'DEPT_NONE' && deptId !== resolution.departmentSnapshotId) {
                legacyDeptIds.add(deptId);
              }
            }
            const ownedLegacyDeptIds = new Set<string>();
            if (legacyDeptIds.size > 0 && typeof db.department?.findMany === 'function') {
              const deptIdList = [...legacyDeptIds];
              const DEPT_CHUNK = 200;
              for (let i = 0; i < deptIdList.length; i += DEPT_CHUNK) {
                const chunk = deptIdList.slice(i, i + DEPT_CHUNK);
                const deptRows = await db.department.findMany({
                  where: { id: { in: chunk }, companyId: effectiveCompanyId },
                  select: { id: true },
                  orderBy: { id: 'asc' },
                  take: chunk.length + 1,
                });
                for (const row of deptRows || []) {
                  if (typeof row?.id === 'string') ownedLegacyDeptIds.add(row.id);
                }
              }
            }
            existing = candidates.find(cand => {
              const candScope = readScopeCompanyId(cand?.payload);
              if (candScope) return candScope === effectiveCompanyId;
              const deptId = typeof cand?.departmentSnapshotId === 'string' ? cand.departmentSnapshotId.trim() : '';
              if (!deptId || deptId === 'DEPT_NONE') return false;
              return deptId === resolution.departmentSnapshotId || ownedLegacyDeptIds.has(deptId);
            }) ?? null;
          }
        } else {
          const cand = await db.approvalRequest.findFirst({
            where: {
              requesterId: effectiveRequesterId,
              actionType,
              targetType,
              targetId,
              status: 'pending',
              ...(effectiveCompanyId && resolution.departmentSnapshotId ? { departmentSnapshotId: resolution.departmentSnapshotId } : {}),
              reviewer: reviewerScopeWhere,
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          });
          if (cand && matchesRequesterClaim(cand)) {
            const candScope = readScopeCompanyId(cand.payload);
            if (!effectiveCompanyId || !candScope || candScope === effectiveCompanyId) {
              existing = cand;
            }
          }
        }
        const incomingCanonical = canonicalClaimJson(stripInternalApprovalScope(payload));
        if (existing) {
          if (canonicalClaimJson(stripInternalApprovalScope(existing.payload)) === incomingCanonical) {
            if (clientSupplied) {
              await writeIgnoredReviewerAudit(db, {
                approvalId: existing.id,
                requesterId,
                suppliedReviewerId: String(clientSuppliedReviewerId),
                resolvedReviewerId: existing.reviewerId ?? resolution.reviewerId,
                route: existing.reviewerResolverRoute ?? resolution.route,
                existingPendingHit: true,
                companyId: effectiveCompanyId ?? null,
              });
            }
            return existing;
          }
          throw Object.assign(new Error('未决审批内容已变化，请处理原审批后重新提交；不能复用旧内容'), { code: 'APPROVAL_PENDING_CONTENT_CHANGED', statusCode: 409 });
        }

        // 2. 创建审批单：三个 createOnce 字段来自解析结果，绝不使用前端传入值
        const id = `ar_${randomUUID()}`;
        const storedPayload = stampApprovalPayload(payload, effectiveCompanyId);
        if (resolvedRequester.unknownClaim) {
          storedPayload[APPROVAL_UNKNOWN_REQUESTER_KEY] = resolvedRequester.unknownClaim;
        }
        const created = await db.approvalRequest.create({
          data: {
            id,
            requesterId: effectiveRequesterId,
            actionType,
            targetType,
            targetId,
            status: 'pending',
            risk,
            payload: storedPayload as any,
            reviewerId: resolution.reviewerId,
            reviewerResolverRoute: resolution.route,
            departmentSnapshotId: resolution.departmentSnapshotId,
            clientReviewerIdSupplied: clientSupplied,
          },
        });

        // 3. 前端越权传入 reviewerId → 写审计（DR7-A2 忽略路径，值本身永不落库到 reviewerId）
        if (clientSupplied) {
          await writeIgnoredReviewerAudit(db, {
            approvalId: id,
            requesterId,
            suppliedReviewerId: String(clientSuppliedReviewerId),
            resolvedReviewerId: resolution.reviewerId,
            route: resolution.route,
            existingPendingHit: false,
            companyId: effectiveCompanyId ?? null,
          });
        }

        logger.info('[ApprovalCreate] 审批单已创建', {
          approvalId: id,
          actionType,
          requesterId,
          reviewerId: resolution.reviewerId,
          route: resolution.route,
          departmentSnapshotId: resolution.departmentSnapshotId,
        });
        return created;
      } catch (e: any) {
        if (e?.code === 'APPROVAL_PENDING_CONTENT_CHANGED') throw e;
        throw wrapCreateError(e);
      }
    };

    // ★ 有事务客户端就走事务客户端 —— 审批单 + 其审计与调用方同生共死（见 input.client 注释）
    if (client) return executeInDb(client, true);
    const rootDb = prisma as unknown as ApprovalDbClient;
    if (typeof rootDb.$transaction === 'function') {
      return rootDb.$transaction((tx) => executeInDb(tx, true));
    }
    return executeInDb(rootDb, false);
  }

  return { createBusinessApproval };
}

export type ApprovalCreateService = ReturnType<typeof createApprovalCreateService>;
