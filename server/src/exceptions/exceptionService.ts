/**
 * exceptionService.ts — DR-013 全局业务门禁受控例外服务（Track E 唯一入口）
 *
 * 设计真源：
 *   - docs/design/10-评审与决策/2026-08-16-设计评审决策记录.md DR-013
 *   - docs/design/04-模块设计/07-AI助手/审批与human-in-the-loop.md §15（DR013-A1~A8/B1~B5/C1~C5）
 *   - docs/design/04-模块设计/03-订单与生产/Pricing-定价与成本/偏差校验与审批链.md §11/§13（DEV-11/DEV-13）
 *
 * 铁律（fail-closed）：
 *   1. 创建必填 5 字段（DR013-C3）：拟越过门禁(exceptionCategory) + 原因(≥30字) + 风险/补救
 *      (riskMitigationPlan) + 受影响对象(targetType+targetId+action) + 跟进责任人(responsibleOwnerId)，
 *      缺任一 400 MISSING_MANDATORY_EXCEPTION_FIELDS；reason ≤29 字 400 EXCEPTION_REASON_TOO_SHORT
 *   2. 审批链必须经 approvalCreateService.createBusinessApproval 创建
 *      （actionType='order:dr013-exception'，reviewerId 服务端 DR-007 解析，前端传入仅作审计标记）
 *   3. 生效模型：批准后仅对「指定对象 + 指定动作 + 指定时点」开放（maxUses 一次性 + validUntil 窗口期，
 *      过期自动失效）；例外不改变原门禁状态、不自动复制到其他订单、未获批准保持原门禁
 *   4. BOSS 最终兜底：仅 owner 角色（route 层守卫），reason ≥30 字，ApprovalRequest 与
 *      Dr013ExceptionRequest 双模型写入 bossFinalBypass*（同事务，DEV-13-B4/DR013-B3）
 *   5. 审批结论由统一决定 callback/retry 同步；历史手工读取/消费仍可补偿投影，
 *      共享 Pending→最终态 CAS + 同事务审计。Agent 纯读只映射已提交审批事实，不写库。
 *   6. 审计：申请/批准/拒绝/BOSS 兜底/消费/过期/撤回全留痕（actor、时间、理由、被越过规则、
 *      原状态、后续结果），审计写入与状态变更同事务（失败即回滚，不伪成功）
 *
 * Schema 约束说明（schema.prisma 冻结，不得改）：
 *   Dr013ExceptionRequest 无 targetType/targetId/action/validUntil 列；按 DR013-B5 设计许可
 *   （「JSON 扩展字段或模型新增字段」），生效范围统一存 attachments JSON：
 *     attachments = { files: unknown[], scope: ExceptionScope }
 *   scope 内含 targetType/targetId/action/validUntil/maxUses/usedCount/consumptions/responsibleOwnerId。
 */

import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { logger } from '../lib/logger';
import {
  EXCEPTION_CATEGORIES,
  type ActiveExceptionSummary,
  type ExceptionCategory,
  type ExceptionCheckResult,
  type ExceptionInactiveReason,
  type ExceptionScopeMatch,
} from './exceptionGate';
import type { ApprovalCreateService } from '../approvals/approvalCreateService';

import { currentCompanyId } from '../auth/requestCompanyContext';
import { legacyAgentRoleForId } from '../auth/permissionService';
import { isLeaderPrincipal } from '../_shared/rolePermissionMatrix';
import { statusFromError } from '../shared/bizStatus';
import { createSequenceService } from '../sequence/sequenceService';
import { businessNowDate, businessNowMs } from '../shared/businessClock';
import { resolveAuditActorId } from '../audit/routeAudit';

// ───────────────────────────────────────────────────────────────────
// 错误码（全部 fail-closed）
// ───────────────────────────────────────────────────────────────────
export const EXCEPTION_ERRORS = {
  MISSING_MANDATORY_EXCEPTION_FIELDS: 'MISSING_MANDATORY_EXCEPTION_FIELDS',
  EXCEPTION_REASON_TOO_SHORT: 'EXCEPTION_REASON_TOO_SHORT',
  INVALID_EXCEPTION_CATEGORY: 'INVALID_EXCEPTION_CATEGORY',
  INVALID_VALID_UNTIL: 'INVALID_VALID_UNTIL',
  INVALID_MAX_USES: 'INVALID_MAX_USES',
  EXCEPTION_SCOPE_INVALID: 'EXCEPTION_SCOPE_INVALID',
  BYPASSED_APPROVAL_NOT_FOUND: 'BYPASSED_APPROVAL_NOT_FOUND',
  BYPASSED_APPROVAL_NOT_REJECTED: 'BYPASSED_APPROVAL_NOT_REJECTED',
  EXCEPTION_NOT_FOUND: 'EXCEPTION_NOT_FOUND',
  EXCEPTION_NOT_PENDING: 'EXCEPTION_NOT_PENDING',
  EXCEPTION_NOT_ACTIVE: 'EXCEPTION_NOT_ACTIVE',
  EXCEPTION_NOT_FOR_THIS_ENTITY: 'EXCEPTION_NOT_FOR_THIS_ENTITY',
  EXCEPTION_ALREADY_CONSUMED: 'EXCEPTION_ALREADY_CONSUMED',
  EXCEPTION_EXPIRED: 'EXCEPTION_EXPIRED',
  WITHDRAW_NOT_BY_REQUESTER: 'WITHDRAW_NOT_BY_REQUESTER',
  BOSS_REASON_TOO_SHORT: 'BOSS_REASON_TOO_SHORT',
} as const;

export type ExceptionErrorCode = (typeof EXCEPTION_ERRORS)[keyof typeof EXCEPTION_ERRORS];

export type ExceptionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; statusCode: number } };

// ───────────────────────────────────────────────────────────────────
// 状态机（schema 注释真源：Draft → Pending → ReviewerApproved / ReviewerRejected
//   → BossFinalBypass → Approved / Cancelled；本服务扩展 Consumed/Expired 两个终态
//   承载「一次性核销 / 窗口期过期」生效模型）
//   生效集合 = ReviewerApproved | BossFinalBypass
// ───────────────────────────────────────────────────────────────────
export const EXCEPTION_STATUS = {
  PENDING: 'Pending',
  REVIEWER_APPROVED: 'ReviewerApproved',
  REVIEWER_REJECTED: 'ReviewerRejected',
  BOSS_FINAL_BYPASS: 'BossFinalBypass',
  CONSUMED: 'Consumed',
  EXPIRED: 'Expired',
  CANCELLED: 'Cancelled',
} as const;

const EFFECTIVE_STATUSES: ReadonlySet<string> = new Set([
  EXCEPTION_STATUS.REVIEWER_APPROVED,
  EXCEPTION_STATUS.BOSS_FINAL_BYPASS,
]);

/** EXC 审批链 actionType（DEV-11-A1 第 5 类，DR-007 统一路由，无特殊分支） */
export const DR013_ACTION_TYPE = 'order:dr013-exception';

const EXCEPTION_REASON_MIN = 30; // DR013-C3：exceptionReason ≥30 字（fail-closed）
const BOSS_REASON_MIN = 30;      // DEV-13-B4：bossFinalBypassReason ≥30 字（复用 approvalKernelRoute 语义）
const MAX_EXCEPTION_USES = 100;
const MAX_EXCEPTION_ATTACHMENT_FILES = 50;
const MAX_EXCEPTION_CONSUMPTIONS = 200;
const SAFE_APPROVAL_FAILURE_CODES: ReadonlySet<string> = new Set([
  'NO_REVIEWER_RESOLVED',
  'APPROVAL_PENDING_CONTENT_CHANGED',
]);

class ExceptionAbortError extends Error {
  constructor(readonly result: ExceptionResult<never>) {
    super(result.ok ? 'EXCEPTION_ABORT' : result.error.code);
  }
}

// ───────────────────────────────────────────────────────────────────
// 生效范围（attachments JSON 扩展字段，schema 冻结期的设计许可方案）
// ───────────────────────────────────────────────────────────────────
export interface ExceptionConsumption {
  consumedBy: string;
  consumedAt: string; // ISO
  note?: string | null;
}

export interface ExceptionScope {
  targetType: string;
  targetId: string;
  action: string;
  /** 生效窗口截止（ISO；null=无时间窗口） */
  validUntil: string | null;
  /** 允许核销次数（默认 1 = 一次性） */
  maxUses: number;
  usedCount: number;
  consumptions: ExceptionConsumption[];
  /** 补救/跟进责任人（DR013-C3 必填 5 字段之一） */
  responsibleOwnerId: string;
}

function parseScope(exc: any): ExceptionScope | null {
  const raw = exc?.attachments?.scope;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (['targetType', 'targetId', 'action', 'responsibleOwnerId'].some(key => typeof raw[key] !== 'string' || !raw[key].trim())) return null;
  if (!Number.isSafeInteger(raw.maxUses) || raw.maxUses < 1 || !Number.isSafeInteger(raw.usedCount) || raw.usedCount < 0) return null;
  if (raw.validUntil !== null && (typeof raw.validUntil !== 'string' || !raw.validUntil.trim() || !Number.isFinite(new Date(raw.validUntil).getTime()))) return null;
  if (!Array.isArray(raw.consumptions) || raw.consumptions.some((entry: any) => !entry || typeof entry.consumedBy !== 'string' || !entry.consumedBy.trim() || typeof entry.consumedAt !== 'string' || !Number.isFinite(new Date(entry.consumedAt).getTime()))) return null;
  return raw as ExceptionScope;
}

function scopeExpired(scope: ExceptionScope, at: Date): boolean {
  return scope.validUntil !== null && new Date(scope.validUntil).getTime() <= at.getTime();
}

function parseFiles(exc: any): unknown[] {
  const files = exc?.attachments?.files;
  return Array.isArray(files) ? files : [];
}

/** 详情视图：DB 记录 + 解析后的 scope/files（路由与服务返回值统一使用） */
export function toExceptionView(exc: any) {
  return { ...exc, scope: parseScope(exc), files: parseFiles(exc) };
}

function toSummary(exc: any, scope: ExceptionScope): ActiveExceptionSummary {
  return {
    id: exc.id,
    exceptionNumber: exc.exceptionNumber,
    exceptionCategory: exc.exceptionCategory,
    subCategory: exc.subCategory ?? null,
    status: exc.status,
    bossFinalBypass: exc.status === EXCEPTION_STATUS.BOSS_FINAL_BYPASS || Boolean(exc.bossFinalBypassBy),
    validUntil: scope.validUntil,
  };
}

const genId = () => `EXC__${randomUUID()}`;
const auditId = () => `alog_${randomUUID()}`;

function fail<T>(code: string, message: string, statusCode: number): ExceptionResult<T> {
  return { ok: false, error: { code, message, statusCode } };
}

// ───────────────────────────────────────────────────────────────────
// 服务工厂
// ───────────────────────────────────────────────────────────────────
export interface ExceptionServiceOptions {
  prisma: PrismaClient;
  approvalCreateService: ApprovalCreateService;
}

export interface CreateExceptionRequestInput {
  /** 拟越过门禁（必填，8 类枚举） */
  exceptionCategory: ExceptionCategory;
  subCategory?: string | null;
  /** 被绕过的被拒审批链（ApprovalRequest.id 列表，必须全部 status=rejected；可空=直接越过门禁无前序审批） */
  bypassedApprovalIds?: string[];
  /** 例外理由（必填，≥30 字） */
  exceptionReason: string;
  customerCommitment?: string | null;
  /** 风险应对/补救措施（必填） */
  riskMitigationPlan: string;
  /** 受影响对象 + 动作（必填，精确匹配三元组） */
  targetType: string;
  targetId: string;
  action: string;
  /** 生效窗口截止（Date / ISO 字符串；缺省 null=仅受一次性约束；提供时必须晚于当前时间） */
  validUntil?: Date | string | null;
  /** 允许核销次数（默认 1=一次性；>1 需更高裁量，仍按指定对象/动作精确匹配） */
  maxUses?: number;
  /** 补救/跟进责任人（必填） */
  responsibleOwnerId: string;
  requesterId: string;
  notes?: string | null;
  /** 附件文件列表（客户承诺截图等；存入 attachments.files） */
  attachments?: unknown;
  /** 前端越权传入的 reviewerId（将被忽略，仅透传 createBusinessApproval 作审计标记） */
  clientSuppliedReviewerId?: string | null;
  /** 可选：显式公司上下文（缺省读取 requestCompanyContext） */
  companyId?: string | null;
  /** 可选：复用调用方既有事务客户端（避免嵌套 $transaction） */
  tx?: Prisma.TransactionClient;
}

export function createExceptionService(opts: ExceptionServiceOptions) {
  const { prisma, approvalCreateService } = opts;

  // ── 内部：审计（与状态变更同事务调用；失败上抛回滚，不伪成功） ──
  async function writeAudit(
    tx: any,
    input: {
      actorId: string;
      action: string;
      exceptionId: string;
      detail: Record<string, unknown>;
      beforeStatus?: string | null;
      afterStatus?: string | null;
      transactionId?: string | null;
      companyId?: string | null;
    },
  ) {
    const { actorId: auditActorId, unknownClaim } = await resolveAuditActorId(tx, input.actorId);
    const rawCtx = currentCompanyId();
    const normInput = typeof input.companyId === 'string' ? input.companyId.trim() : input.companyId;
    const normCtx = typeof rawCtx === 'string' ? rawCtx.trim() : rawCtx;
    const effectiveCompanyId = normInput || normCtx || null;
    await tx.auditLog.create({
      data: {
        id: auditId(),
        actorId: auditActorId,
        action: input.action,
        targetType: 'Dr013ExceptionRequest',
        targetId: input.exceptionId,
        ...(effectiveCompanyId ? { companyId: effectiveCompanyId } : {}),
        detail: {
          source: 'service:exceptions',
          ...input.detail,
          ...(unknownClaim ? { unknownActorClaim: unknownClaim } : {}),
        } as any,
        ip: null,
        operationType: input.beforeStatus ? 'transition' : 'create',
        fieldPath: input.beforeStatus ? 'status' : null,
        beforeValue: input.beforeStatus ?? null,
        afterValue: input.afterStatus ?? null,
        transactionId: input.transactionId ?? null,
      },
    });
  }

  // ── 内部：生成业务单号 EXC-YYYYMMDD-xxx ──
  // ── 内部：业务单号 EXC-YYYYMMDD-NNN —— ★ B274（评审 I-19）：取号收进发号真源 ──
  // 旧写法是 `count(前缀)` 再 +1 的**先读后写** ⇒ 真库并发必然撞号（同族 PAYR 修前同形，还实测过"有界重试治标不治本"），
  // 而它前面那层"查询失败兜成 0"会把失败变成"今天第 1 号"。现在两样都没有：SequenceRegister 行 + 数据库级原子 increment。
  // ★ **必须在事务内用 tx 调用** ⇒ 落库回滚时号一并退回去；号的**面格式逐字不变**（仍是 EXC-YYYYMMDD-NNN）。
  async function nextExceptionNumber(tx: any): Promise<string> {
    return createSequenceService(tx as any).nextNumber(tx, 'exceptionRequest', {
      // 占用追平：序列落后于业务表（历史上直写单号 / 序列表重建）时自动递增到首个未占用号
      occupied: async (num: string) => {
        const dup = await tx.dr013ExceptionRequest.findFirst({ where: { exceptionNumber: num }, select: { id: true } });
        return dup != null;
      },
    });
  }

  // ── 审批事实映射：纯函数，既不批准新例外，也不跳过生效对象/时点/次数门禁 ──
  //   approved（无 boss 字段） → ReviewerApproved
  //   approved + bossFinalBypassBy → BossFinalBypass + 镜像 bossFinalBypass*（双模型，DEV-13-B4）
  //   rejected → ReviewerRejected
  //   cancelled → Cancelled
  function approvalProjection(exc: any, approval: any) {
    if (!exc || exc.status !== EXCEPTION_STATUS.PENDING || !approval || exc.approvalRequestId !== approval.id) return null;
    let toStatus: string | null = null;
    let auditAction: string | null = null;
    let bossFields: Record<string, unknown> = {};
    if (approval.status === 'approved') {
      if (approval.bossFinalBypassBy) {
        toStatus = EXCEPTION_STATUS.BOSS_FINAL_BYPASS;
        auditAction = 'dr013_exception_boss_final_bypass';
        bossFields = {
          bossFinalBypassBy: approval.bossFinalBypassBy,
          bossFinalBypassAt: approval.bossFinalBypassAt,
          bossFinalBypassReason: approval.bossFinalBypassReason,
        };
      } else {
        toStatus = EXCEPTION_STATUS.REVIEWER_APPROVED;
        auditAction = 'dr013_exception_approved';
      }
    } else if (approval.status === 'rejected') {
      toStatus = EXCEPTION_STATUS.REVIEWER_REJECTED;
      auditAction = 'dr013_exception_rejected';
    } else if (approval.status === 'cancelled') {
      toStatus = EXCEPTION_STATUS.CANCELLED;
      auditAction = 'dr013_exception_cancelled';
    }
    return toStatus && auditAction ? { toStatus, auditAction, bossFields } : null;
  }

  async function persistApprovalProjection(exceptionId: string, source: 'callback' | 'lazy') {
    return prisma.$transaction(async (tx: any) => {
      const exc = await tx.dr013ExceptionRequest.findUnique({ where: { id: exceptionId } });
      if (!exc || exc.deletedAt || exc.status !== EXCEPTION_STATUS.PENDING || !exc.approvalRequestId) return { exception: exc, changed: false };
      const approval = await tx.approvalRequest.findUnique({ where: { id: exc.approvalRequestId } });
      const projection = approvalProjection(exc, approval);
      if (!projection) return { exception: exc, changed: false };
      const claimed = await tx.dr013ExceptionRequest.updateMany({
        where: { id: exc.id, status: EXCEPTION_STATUS.PENDING, approvalRequestId: approval.id, deletedAt: null },
        data: { status: projection.toStatus, ...projection.bossFields },
      });
      if (claimed.count !== 1) return { exception: await tx.dr013ExceptionRequest.findUnique({ where: { id: exc.id } }), changed: false };
      await writeAudit(tx, {
        actorId: approval.bossFinalBypassBy ?? approval.reviewerId ?? 'system',
        action: projection.auditAction,
        exceptionId: exc.id,
        companyId: (typeof (exc.attachments as any)?._scopeCompanyId === 'string' && (exc.attachments as any)._scopeCompanyId.trim()) || null,
        detail: {
          approvalRequestId: approval.id, decisionNote: approval.decisionNote ?? null,
          bossFinalBypassReason: approval.bossFinalBypassReason ?? null,
          exceptionCategory: exc.exceptionCategory, subCategory: exc.subCategory ?? null,
          bypassedApprovalIds: exc.bypassedApprovalIds ?? [], reconcile: source,
        },
        beforeStatus: EXCEPTION_STATUS.PENDING, afterStatus: projection.toStatus,
        transactionId: exc.approvalRequestId,
      });
      return { exception: { ...exc, status: projection.toStatus, ...projection.bossFields }, changed: true };
    });
  }

  /** Called after a committed approval decision. Failure must reach the durable
   * decision dispatcher so its existing retry path can finish the projection. */
  async function syncFromApprovalDecision(input: { approvalRequestId: string }): Promise<ExceptionResult<{ synced: number }>> {
    try {
      const rows = await prisma.dr013ExceptionRequest.findMany({
        where: { approvalRequestId: input.approvalRequestId, deletedAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 200,
      });
      let synced = 0;
      for (const row of rows) if ((await persistApprovalProjection(row.id, 'callback')).changed) synced++;
      return { ok: true, data: { synced } };
    } catch (e: any) {
      logger.error('[Exceptions] 审批投影失败，需重试', { approvalRequestId: input.approvalRequestId });
      return fail('EXCEPTION_APPROVAL_SYNC_FAILED', '例外审批已提交，业务状态同步待重试', 503);
    }
  }

  async function projectReadonly(exc: any): Promise<any> {
    if (!exc || exc.status !== EXCEPTION_STATUS.PENDING || !exc.approvalRequestId) return exc;
    const approval = await prisma.approvalRequest.findUnique({ where: { id: exc.approvalRequestId } });
    const projection = approvalProjection(exc, approval);
    return projection ? { ...exc, status: projection.toStatus, ...projection.bossFields, approvalProjectionPending: true } : exc;
  }

  async function reconcileWithApproval(exc: any): Promise<any> {
    if (!exc || exc.status !== EXCEPTION_STATUS.PENDING || !exc.approvalRequestId) return exc;

    try {
      return (await persistApprovalProjection(exc.id, 'lazy')).exception ?? exc;
    } catch (e: any) {
      // 对账失败不阻断读取（返回未对账记录），但记录错误日志供排查
      logger.error('[Exceptions] 审批结论惰性对账失败', { exceptionId: exc.id, error: e?.message });
      return exc;
    }
  }

  // ── 内部：过期判定 + 惰性过期落库（DR013-B5：指定时点过期自动失效） ──
  async function expireIfNeeded(exc: any, scope: ExceptionScope, at: Date): Promise<any> {
    if (!scopeExpired(scope, at)) return exc;
    if (exc.status !== EXCEPTION_STATUS.REVIEWER_APPROVED && exc.status !== EXCEPTION_STATUS.BOSS_FINAL_BYPASS) return exc;
    try {
      return await prisma.$transaction(async (tx: any) => {
        const claimed = await tx.dr013ExceptionRequest.updateMany({
          where: { id: exc.id, status: exc.status, deletedAt: null, attachments: { equals: exc.attachments } },
          data: { status: EXCEPTION_STATUS.EXPIRED },
        });
        if (claimed.count !== 1) return await tx.dr013ExceptionRequest.findUnique({ where: { id: exc.id } }) ?? exc;
        await writeAudit(tx, {
          actorId: 'system',
          action: 'dr013_exception_expired',
          exceptionId: exc.id,
          companyId: (typeof (exc.attachments as any)?._scopeCompanyId === 'string' && (exc.attachments as any)._scopeCompanyId.trim()) || null,
          detail: { validUntil: scope.validUntil, evaluatedAt: at.toISOString(), exceptionNumber: exc.exceptionNumber },
          beforeStatus: exc.status,
          afterStatus: EXCEPTION_STATUS.EXPIRED,
          transactionId: exc.approvalRequestId ?? exc.id,
        });
        return { ...exc, status: EXCEPTION_STATUS.EXPIRED };
      });
    } catch (e: any) {
      logger.error('[Exceptions] 例外过期落库失败', { exceptionId: exc.id, error: e?.message });
      return exc;
    }
  }

  const scopeMatches = (scope: ExceptionScope, match: ExceptionScopeMatch) =>
    scope.targetType === match.targetType && scope.targetId === match.targetId && scope.action === match.action;

  // ── 内部：公司上下文解析（显式传入与 ALS 须一致，空白串 fail-closed 403） ──
  function resolveExceptionCompanyId(
    explicit: string | null | undefined,
  ): { ok: true; companyId: string | null | undefined } | { ok: false; result: ExceptionResult<never> } {
    const rawCtx = currentCompanyId();
    if (
      rawCtx === null
      || explicit === null
      || (typeof rawCtx === 'string' && !rawCtx.trim())
      || (typeof explicit === 'string' && !explicit.trim())
    ) {
      return { ok: false, result: fail('FORBIDDEN', '当前会话未绑定公司或公司上下文无效，无法访问例外申请', 403) };
    }
    const normCtx = typeof rawCtx === 'string' ? rawCtx.trim() : rawCtx;
    const normExp = typeof explicit === 'string' ? explicit.trim() : explicit;
    if (normCtx !== undefined && normExp !== undefined && normCtx !== normExp) {
      return { ok: false, result: fail('FORBIDDEN', '跨公司上下文禁止访问或操作例外申请', 403) };
    }
    return { ok: true, companyId: normExp !== undefined ? normExp : normCtx };
  }

  // ── 内部：多租户公司归属门禁（优先校验 attachments._scopeCompanyId 戳记防跨租户共有账号串单；无戳记存量记录回退查 companyMember 且不限制 active 以保留离职员工历史已批例外） ──
  async function loadCompanyMemberSet(client: any, companyId: string | null | undefined): Promise<Set<string> | null> {
    if (!companyId) return null;
    if (typeof client?.companyMember?.findMany === 'function') {
      const PAGE_SIZE = 2000;
      const MAX_PAGES = 10;
      const ids = new Set<string>();
      let cursorId: string | undefined;
      let reachedCap = false;
      for (let page = 0; page < MAX_PAGES; page++) {
        const batch = await client.companyMember.findMany({
          where: { companyId },
          select: { id: true, userId: true },
          orderBy: { id: 'asc' },
          take: PAGE_SIZE,
          ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        });
        const rows = Array.isArray(batch) ? batch : [];
        for (const m of rows) {
          if (typeof m?.userId === 'string' && m.userId) ids.add(m.userId);
        }
        if (rows.length < PAGE_SIZE) {
          reachedCap = false;
          break;
        }
        const nextCursor = typeof rows[rows.length - 1]?.id === 'string' ? rows[rows.length - 1].id : '';
        if (!nextCursor || nextCursor === cursorId) {
          reachedCap = false;
          break;
        }
        cursorId = nextCursor;
        if (page === MAX_PAGES - 1) reachedCap = true;
      }
      if (reachedCap && cursorId) {
        const overflowProbe = await client.companyMember.findMany({
          where: { companyId },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: 1,
          cursor: { id: cursorId },
          skip: 1,
        });
        if (Array.isArray(overflowProbe) && overflowProbe.length > 0) {
          throw Object.assign(new Error('公司成员数量超出例外门禁核验上限，请稍后重试'), {
            code: 'AUTHORIZATION_UNAVAILABLE',
            statusCode: 503,
          });
        }
      }
      return ids;
    }
    return null;
  }

  async function belongsToCompany(
    client: any,
    exc: any,
    companyId: string | null | undefined,
    memberSet?: Set<string> | null,
  ): Promise<boolean> {
    if (!companyId) return true;
    const stamped = typeof exc?.attachments?._scopeCompanyId === 'string' ? exc.attachments._scopeCompanyId.trim() : '';
    if (stamped) return stamped === companyId;
    const reqId = typeof exc?.requesterId === 'string' ? exc.requesterId.trim() : '';
    if (!reqId) return false;
    if (memberSet) return memberSet.has(reqId);
    if (typeof client?.companyMember?.findFirst === 'function') {
      const member = await client.companyMember.findFirst({
        where: { companyId, userId: reqId },
        select: { id: true },
      });
      return Boolean(member);
    }
    return false;
  }

  // ══════════════════════════════════════════════════════════════════
  // createExceptionRequest — 创建受控例外申请（scope 由 route 层守卫）
  // ══════════════════════════════════════════════════════════════════
  function clampExceptionLimit(raw: unknown): number {
    return typeof raw === 'number' && Number.isFinite(raw)
      ? Math.min(Math.max(Math.trunc(raw), 1), 500)
      : 100;
  }

  async function createExceptionRequest(
    input: CreateExceptionRequestInput,
  ): Promise<ExceptionResult<{ exception: any; approvalRequestId: string }>> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return fail('INVALID_INPUT', '请求参数格式无效', 400);
    }
    if (
      input.bypassedApprovalIds !== undefined &&
      input.bypassedApprovalIds !== null &&
      (!Array.isArray(input.bypassedApprovalIds) || input.bypassedApprovalIds.length > 50)
    ) {
      return fail('INVALID_INPUT', 'bypassedApprovalIds 须为不超过 50 项的审批单 ID 数组', 400);
    }
    const {
      exceptionCategory, subCategory, exceptionReason, customerCommitment, riskMitigationPlan,
      targetType, targetId, action, validUntil, maxUses, responsibleOwnerId,
      requesterId, notes, attachments, clientSuppliedReviewerId,
    } = input;
    const resolvedCompany = resolveExceptionCompanyId(input.companyId);
    if (!resolvedCompany.ok) return resolvedCompany.result;
    const companyId = resolvedCompany.companyId;
    const bypassedApprovalIds = [...new Set((input.bypassedApprovalIds ?? []).map((s) => String(s).trim()).filter(Boolean))];

    // 1. 类别枚举校验
    if (!EXCEPTION_CATEGORIES.includes(exceptionCategory)) {
      return fail(
        EXCEPTION_ERRORS.INVALID_EXCEPTION_CATEGORY,
        `非法例外类别: ${String(exceptionCategory)}。允许: ${EXCEPTION_CATEGORIES.join(', ')}`,
        400,
      );
    }

    // 2. DR013-C3 必填 5 字段（缺任一 400 + 返回缺失清单）
    const missing: string[] = [];
    if (!(exceptionReason ?? '').trim()) missing.push('exceptionReason（原因）');
    if (!(riskMitigationPlan ?? '').trim()) missing.push('riskMitigationPlan（风险应对/补救）');
    if (!(targetType ?? '').trim()) missing.push('targetType（受影响对象类型）');
    if (!(targetId ?? '').trim()) missing.push('targetId（受影响对象）');
    if (!(action ?? '').trim()) missing.push('action（指定动作）');
    if (!(responsibleOwnerId ?? '').trim()) missing.push('responsibleOwnerId（补救/跟进责任人）');
    if (missing.length > 0) {
      return fail(
        EXCEPTION_ERRORS.MISSING_MANDATORY_EXCEPTION_FIELDS,
        `例外申请必填字段缺失（DR-013：拟越过门禁/原因/风险/受影响对象/补救跟进责任人）：${missing.join('、')}`,
        400,
      );
    }

    // 3. 理由长度 fail-closed（≥30 字）
    const reason = exceptionReason.trim();
    if (reason.length < EXCEPTION_REASON_MIN) {
      return fail(
        EXCEPTION_ERRORS.EXCEPTION_REASON_TOO_SHORT,
        `exceptionReason 至少 ${EXCEPTION_REASON_MIN} 字（当前 ${reason.length} 字，审计强制 fail-closed）`,
        400,
      );
    }

    // 4. 生效窗口：提供时必须为合法时间且晚于当前（创建即过期无意义）
    let validUntilIso: string | null = null;
    if (validUntil != null && validUntil !== '') {
      const d = validUntil instanceof Date ? validUntil : new Date(String(validUntil));
      if (Number.isNaN(d.getTime())) {
        return fail(EXCEPTION_ERRORS.INVALID_VALID_UNTIL, `validUntil 非合法时间: ${String(validUntil)}`, 400);
      }
      if (d.getTime() <= businessNowMs()) {
        return fail(EXCEPTION_ERRORS.INVALID_VALID_UNTIL, 'validUntil 必须晚于当前时间（指定时点窗口期，禁止创建即过期）', 400);
      }
      validUntilIso = d.toISOString();
    }

    // 5. 核销次数：安全整数 1~100（默认 1=一次性），并限制附件数量防 JSONB 膨胀
    const uses = maxUses ?? 1;
    if (!Number.isSafeInteger(uses) || uses < 1 || uses > MAX_EXCEPTION_USES) {
      return fail(EXCEPTION_ERRORS.INVALID_MAX_USES, `maxUses 必须为 1~${MAX_EXCEPTION_USES} 的安全整数（当前 ${String(maxUses)}）`, 400);
    }
    const normalizedAttachmentFiles = Array.isArray(attachments) ? attachments : attachments ? [attachments] : [];
    if (normalizedAttachmentFiles.length > MAX_EXCEPTION_ATTACHMENT_FILES) {
      return fail('INVALID_INPUT', `例外附件数量不能超过 ${MAX_EXCEPTION_ATTACHMENT_FILES} 份`, 400);
    }

    // 6. 审批单创建（DR-007 组织归属路由；NO_REVIEWER_RESOLVED 原样透传为 409）
    const exceptionId = genId();
    // ★ B274（评审 I-19）：被绕过审批校验、取号与审批单**一起收进下面同一笔事务**（或复用调用方 tx）——
    //   · 校验被绕过审批在事务内加 FOR UPDATE 行锁，并用 CAS updateMany(bypassedApprovalId: null) 防双绑/竞态；
    //   · 取号与审批单同事务，落库回滚时不留孤儿审批单。
    let approval: any;
    let exceptionNumber = '';

    // 7. 事务：锁并校验 bypassedApprovalIds + 取号 + 建审批单 + EXC 落库 + 被拒审批单反链（P0-15）+ 申请审计
    const scope: ExceptionScope = {
      targetType: targetType.trim(),
      targetId: targetId.trim(),
      action: action.trim(),
      validUntil: validUntilIso,
      maxUses: uses,
      usedCount: 0,
      consumptions: [],
      responsibleOwnerId: responsibleOwnerId.trim(),
    };
    const assertBypassedApprovalsCompanyOwned = async (tx: any, approvals: any[], expectedCompanyId: string) => {
      const hasFindMany = typeof tx.companyMember?.findMany === 'function';
      const hasFindFirst = typeof tx.companyMember?.findFirst === 'function';
      if (!hasFindMany && !hasFindFirst) {
        throw new ExceptionAbortError(
          fail('BYPASSED_APPROVAL_COMPANY_CHECK_FAILED', '无法校验被绕过审批单的公司归属，请稍后重试', 503),
        );
      }
      const uniqueRequesters: string[] = [];
      const seenReq = new Set<string>();
      for (const a of approvals) {
        const stampedBypassCompany = typeof a?.payload?._scopeCompanyId === 'string' ? a.payload._scopeCompanyId.trim() : '';
        if (stampedBypassCompany && stampedBypassCompany !== expectedCompanyId) {
          throw new ExceptionAbortError(
            fail('BYPASSED_APPROVAL_COMPANY_MISMATCH', '被绕过审批单不属于当前公司', 403),
          );
        }
        if (!a.requesterId || typeof a.requesterId !== 'string') {
          throw new ExceptionAbortError(
            fail('BYPASSED_APPROVAL_COMPANY_MISMATCH', '被绕过审批单缺少申请人信息，无法确认公司归属', 403),
          );
        }
        if (!seenReq.has(a.requesterId)) {
          seenReq.add(a.requesterId);
          uniqueRequesters.push(a.requesterId);
        }
      }
      if (hasFindMany) {
        const memberUserIds = new Set<string>();
        const MEMBER_CHUNK = 200;
        for (let offset = 0; offset < uniqueRequesters.length; offset += MEMBER_CHUNK) {
          const chunk = uniqueRequesters.slice(offset, offset + MEMBER_CHUNK);
          const rows = await tx.companyMember.findMany({
            where: { companyId: expectedCompanyId, userId: { in: chunk } },
            select: { userId: true },
            orderBy: { id: 'asc' },
            take: chunk.length + 1,
          });
          for (const row of rows ?? []) {
            if (typeof row?.userId === 'string') memberUserIds.add(row.userId);
          }
        }
        for (const reqId of uniqueRequesters) {
          if (!memberUserIds.has(reqId)) {
            throw new ExceptionAbortError(
              fail('BYPASSED_APPROVAL_COMPANY_MISMATCH', '被绕过审批单不属于当前公司', 403),
            );
          }
        }
      } else {
        for (const reqId of uniqueRequesters) {
          const member = await tx.companyMember.findFirst({
            where: { companyId: expectedCompanyId, userId: reqId },
            select: { id: true },
          });
          if (!member) {
            throw new ExceptionAbortError(
              fail('BYPASSED_APPROVAL_COMPANY_MISMATCH', '被绕过审批单不属于当前公司', 403),
            );
          }
        }
      }
    };
    const runCreate = async (tx: any) => {
      if (bypassedApprovalIds.length > 0) {
        const EXC_BYPASS_CAP = 500;
        const EXC_QUERY_CHUNK_SIZE = 200;
        if (bypassedApprovalIds.length > EXC_BYPASS_CAP) {
          throw new ExceptionAbortError(fail('AUTHORIZATION_UNAVAILABLE', '绑定被绕过审批单数量超出单次核验上限', 503));
        }
        const loadBypassApprovals = async () => {
          const out: any[] = [];
          for (let offset = 0; offset < bypassedApprovalIds.length; offset += EXC_QUERY_CHUNK_SIZE) {
            const chunk = bypassedApprovalIds.slice(offset, offset + EXC_QUERY_CHUNK_SIZE);
            const part = await tx.approvalRequest.findMany({
              where: { id: { in: chunk } },
              orderBy: { id: 'asc' },
              take: chunk.length,
            });
            out.push(...part);
          }
          return out;
        };
        const preApprovals = await loadBypassApprovals();
        const preFound = new Set(preApprovals.map((a: any) => a.id));
        const preNotFound = bypassedApprovalIds.filter((id) => !preFound.has(id));
        if (preNotFound.length > 0) {
          throw new ExceptionAbortError(
            fail(EXCEPTION_ERRORS.BYPASSED_APPROVAL_NOT_FOUND, `被绕过审批单不存在: ${preNotFound.join(', ')}`, 404),
          );
        }
        if (companyId) {
          await assertBypassedApprovalsCompanyOwned(tx, preApprovals, companyId);
        }
        let approvals = preApprovals;
        if (typeof tx.$queryRaw === 'function') {
          const sortedBypassIds = [...bypassedApprovalIds].sort();
          for (let offset = 0; offset < sortedBypassIds.length; offset += EXC_QUERY_CHUNK_SIZE) {
            const chunk = sortedBypassIds.slice(offset, offset + EXC_QUERY_CHUNK_SIZE);
            await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalRequest" WHERE "id" IN (${Prisma.join(chunk)}) ORDER BY "id" ASC FOR UPDATE`);
          }
          approvals = await loadBypassApprovals();
          const found = new Set(approvals.map((a: any) => a.id));
          const notFound = bypassedApprovalIds.filter((id) => !found.has(id));
          if (notFound.length > 0) {
            throw new ExceptionAbortError(
              fail(EXCEPTION_ERRORS.BYPASSED_APPROVAL_NOT_FOUND, `被绕过审批单不存在: ${notFound.join(', ')}`, 404),
            );
          }
          if (companyId) {
            await assertBypassedApprovalsCompanyOwned(tx, approvals, companyId);
          }
        }
        const notRejected = approvals.filter((a: any) => a.status !== 'rejected').map((a: any) => `${a.id}(${a.status})`);
        if (notRejected.length > 0) {
          throw new ExceptionAbortError(
            fail(
              EXCEPTION_ERRORS.BYPASSED_APPROVAL_NOT_REJECTED,
              `bypassedApprovalIds 只能绑定已被拒绝的审批单（status=rejected）: ${notRejected.join(', ')}`,
              400,
            ),
          );
        }
        const alreadyLinked = approvals.filter((a: any) => a.bypassedApprovalId != null).map((a: any) => a.id);
        if (alreadyLinked.length > 0) {
          throw new ExceptionAbortError(
            fail('BYPASSED_APPROVAL_CONFLICT', `被绕过审批单已被其他例外绑定: ${alreadyLinked.join(', ')}`, 409),
          );
        }
        const targetMismatch = approvals
          .filter((a: any) => a.targetType !== scope.targetType || (a.targetId ?? null) !== scope.targetId)
          .map((a: any) => a.id);
        if (targetMismatch.length > 0) {
          throw new ExceptionAbortError(
            fail('BYPASSED_APPROVAL_TARGET_MISMATCH', `被绕过审批单与当前例外受影响对象不一致: ${targetMismatch.join(', ')}`, 400),
          );
        }
      }
      // ★ B274：取号在事务内（用 tx）；号仍写成 EXC-YYYYMMDD-NNN
      exceptionNumber = await nextExceptionNumber(tx);
      try {
        approval = await approvalCreateService.createBusinessApproval({
          requesterId,
          actionType: DR013_ACTION_TYPE,
          targetType: 'Dr013ExceptionRequest',
          targetId: exceptionId,
          payload: {
            exceptionNumber,
            exceptionCategory,
            subCategory: subCategory ?? null,
            bypassedApprovalIds,
            exceptionReason: reason,
            riskMitigationPlan: riskMitigationPlan.trim(),
            scope: { targetType: targetType.trim(), targetId: targetId.trim(), action: action.trim(), validUntil: validUntilIso, maxUses: uses },
            responsibleOwnerId: responsibleOwnerId.trim(),
          },
          risk: 'high',
          ...(companyId !== undefined ? { companyId } : {}),
          clientSuppliedReviewerId: clientSuppliedReviewerId ?? null,
          client: tx,   // ★ B274：审批单与本笔事务同生共死（同族 PAYR 先例）
        });
      } catch (e: any) {
        (e as any).__approvalFailure = true;
        throw e;   // 让外层 catch 按原档位回（NO_REVIEWER_RESOLVED 等语义不变）
      }
      const exc = await tx.dr013ExceptionRequest.create({
        data: {
          id: exceptionId,
          exceptionNumber,
          exceptionCategory,
          subCategory: subCategory ?? null,
          bypassedApprovalIds,
          exceptionReason: reason,
          customerCommitment: customerCommitment?.trim() || null,
          riskMitigationPlan: riskMitigationPlan.trim(),
          requesterId,
          reviewerId: approval.reviewerId as string,
          approvalRequestId: approval.id,
          status: EXCEPTION_STATUS.PENDING,
          notes: notes ?? null,
          attachments: {
            files: normalizedAttachmentFiles,
            scope,
            ...(companyId ? { _scopeCompanyId: companyId } : {}),
          } as any,
        },
      });
      // DEV-13-B1/DR013-B3：每张被拒审批单 CAS 反链 ApprovalRequest.bypassedApprovalId = 本 EXC 的审批单 id（防并发双绑）
      for (const bypassedId of bypassedApprovalIds) {
        const linked = await tx.approvalRequest.updateMany({
          where: { id: bypassedId, status: 'rejected', bypassedApprovalId: null },
          data: { bypassedApprovalId: approval.id },
        });
        if (linked.count !== 1) {
          throw new ExceptionAbortError(
            fail('BYPASSED_APPROVAL_CONFLICT', '被绕过审批单状态已变化或已被其他例外绑定，请刷新后重试', 409),
          );
        }
      }
      // DR013-C4 申请审计：申请人/审批人/理由/被越过门禁/受影响对象/责任人 全字段
      await writeAudit(tx, {
        actorId: requesterId,
        action: 'dr013_exception_created',
        exceptionId,
        companyId,
        detail: {
          exceptionNumber,
          exceptionCategory,
          subCategory: subCategory ?? null,
          exceptionReason: reason,
          riskMitigationPlan: riskMitigationPlan.trim(),
          customerCommitment: customerCommitment?.trim() || null,
          bypassedApprovalIds,
          scope: { targetType: scope.targetType, targetId: scope.targetId, action: scope.action, validUntil: scope.validUntil, maxUses: scope.maxUses },
          responsibleOwnerId: scope.responsibleOwnerId,
          reviewerId: approval.reviewerId,
          approvalRequestId: approval.id,
        },
        afterStatus: EXCEPTION_STATUS.PENDING,
        transactionId: approval.id,
      });
      return exc;
    };
    try {
      const exception = input.tx
        ? await runCreate(input.tx)
        : await prisma.$transaction(runCreate);
      logger.info('[Exceptions] 例外申请已创建', {
        exceptionId, exceptionNumber, exceptionCategory, requesterId,
        reviewerId: approval.reviewerId, approvalRequestId: approval.id,
      });
      return { ok: true, data: { exception, approvalRequestId: approval.id } };
    } catch (e: any) {
      if (e instanceof ExceptionAbortError) return e.result;
      if (e?.__approvalFailure) {
        const code = typeof e?.code === 'string' && e.code ? e.code : 'EXCEPTION_CREATE_FAILED';
        const isSafeCode = SAFE_APPROVAL_FAILURE_CODES.has(code);
        if (!isSafeCode) {
          logger.error('[Exceptions] 审批单创建失败（原文仅进日志）', { exceptionId, code, error: e?.message });
        }
        const safeMessage = isSafeCode && typeof e?.message === 'string' && e.message.trim()
          ? e.message
          : '审批单创建失败，请稍后重试；持续失败请联系管理员核对审批路由配置。';
        return fail(code, safeMessage, statusFromError(e, 500));
      }
      logger.error('[Exceptions] 例外申请落库失败', { exceptionId, error: e?.message });
      // B39：原文只进日志（上一行）。D52 覆盖面：独立 $transaction 可承诺零改动；外部 tx 仅声明本次未确认创建。
      const outcome = input.tx ? '本次未确认创建' : '本次未确认任何改动';
      return fail('EXCEPTION_CREATE_FAILED', `例外申请创建未能完成，${outcome}，请稍后重试；持续失败请联系管理员核对该例外单的审批单与关联订单。`, 500);
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // getExceptionById — 详情（先惰性对账）
  // ══════════════════════════════════════════════════════════════════
  async function getExceptionById(
    exceptionId: string,
    opts?: { companyId?: string | null },
  ): Promise<ExceptionResult<{ exception: any }>> {
    const resolvedCompany = resolveExceptionCompanyId(opts?.companyId);
    if (!resolvedCompany.ok) return resolvedCompany.result;
    const companyId = resolvedCompany.companyId;
    const raw = await prisma.dr013ExceptionRequest.findUnique({ where: { id: exceptionId } });
    if (!raw || raw.deletedAt || !(await belongsToCompany(prisma, raw, companyId))) {
      return fail(EXCEPTION_ERRORS.EXCEPTION_NOT_FOUND, `例外申请 ${exceptionId} 不存在`, 404);
    }
    const exc = await reconcileWithApproval(raw);
    return { ok: true, data: { exception: toExceptionView(exc) } };
  }

  async function getExceptionReadonly(
    exceptionId: string,
    opts?: { companyId?: string | null },
  ): Promise<ExceptionResult<{ exception: any }>> {
    const resolvedCompany = resolveExceptionCompanyId(opts?.companyId);
    if (!resolvedCompany.ok) return resolvedCompany.result;
    const companyId = resolvedCompany.companyId;
    const raw = await prisma.dr013ExceptionRequest.findUnique({ where: { id: exceptionId } });
    if (!raw || raw.deletedAt || !(await belongsToCompany(prisma, raw, companyId))) {
      return fail(EXCEPTION_ERRORS.EXCEPTION_NOT_FOUND, `例外申请 ${exceptionId} 不存在`, 404);
    }
    return { ok: true, data: { exception: toExceptionView(await projectReadonly(raw)) } };
  }

  async function listExceptionsReadonly(filter: {
    status?: string;
    exceptionCategory?: string;
    requesterId?: string;
    limit?: number;
    companyId?: string | null;
  }): Promise<ExceptionResult<{ items: any[] }>> {
    const safeFilter = filter && typeof filter === 'object' && !Array.isArray(filter) ? filter : {};
    const resolvedCompany = resolveExceptionCompanyId(safeFilter.companyId);
    if (!resolvedCompany.ok) return resolvedCompany.result;
    const companyId = resolvedCompany.companyId;
    const memberSet = await loadCompanyMemberSet(prisma, companyId);
    const where: any = { deletedAt: null };
    if (safeFilter.exceptionCategory) where.exceptionCategory = safeFilter.exceptionCategory;
    if (companyId && memberSet !== null) {
      if (safeFilter.requesterId) {
        if (!memberSet.has(safeFilter.requesterId)) return { ok: true, data: { items: [] } };
        where.requesterId = safeFilter.requesterId;
      } else {
        where.requesterId = { in: [...memberSet] };
      }
    } else if (safeFilter.requesterId) {
      where.requesterId = safeFilter.requesterId;
    }
    // Select by the projected state before applying the list limit. Otherwise
    // undecided Pending rows can crowd out legitimately approved results.
    if (safeFilter.status) {
      const approvalStatus = safeFilter.status === EXCEPTION_STATUS.REVIEWER_APPROVED || safeFilter.status === EXCEPTION_STATUS.BOSS_FINAL_BYPASS ? 'approved'
        : safeFilter.status === EXCEPTION_STATUS.REVIEWER_REJECTED ? 'rejected' : safeFilter.status === EXCEPTION_STATUS.CANCELLED ? 'cancelled' : undefined;
      const approvalTenantWhere = companyId && memberSet !== null
        ? { requesterId: { in: [...memberSet] } }
        : {};
      const EXC_FILTER_APPROVAL_CAP = 2000;
      if (safeFilter.status === EXCEPTION_STATUS.PENDING) {
        const decided = await prisma.approvalRequest.findMany({
          where: { actionType: DR013_ACTION_TYPE, status: { in: ['approved', 'rejected', 'cancelled'] }, ...approvalTenantWhere },
          select: { id: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: EXC_FILTER_APPROVAL_CAP + 1,
        });
        if (decided.length > EXC_FILTER_APPROVAL_CAP) {
          return fail('AUTHORIZATION_UNAVAILABLE', '例外审批过滤记录超出核验上限，请缩小筛选范围或稍后重试', 503);
        }
        where.AND = [{ status: EXCEPTION_STATUS.PENDING }, { OR: [{ approvalRequestId: null }, { approvalRequestId: { notIn: decided.map(row => row.id) } }] }];
      } else if (approvalStatus) {
        const approvals = await prisma.approvalRequest.findMany({
          where: {
            actionType: DR013_ACTION_TYPE,
            status: approvalStatus,
            ...approvalTenantWhere,
            ...(approvalStatus === 'approved' ? { bossFinalBypassBy: safeFilter.status === EXCEPTION_STATUS.BOSS_FINAL_BYPASS ? { not: null } : null } : {}),
          },
          select: { id: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: EXC_FILTER_APPROVAL_CAP + 1,
        });
        if (approvals.length > EXC_FILTER_APPROVAL_CAP) {
          return fail('AUTHORIZATION_UNAVAILABLE', '例外审批过滤记录超出核验上限，请缩小筛选范围或稍后重试', 503);
        }
        where.OR = [{ status: safeFilter.status }, { status: EXCEPTION_STATUS.PENDING, approvalRequestId: { in: approvals.map(row => row.id) } }];
      } else where.status = safeFilter.status;
    }
    const rawRows = await prisma.dr013ExceptionRequest.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: clampExceptionLimit(safeFilter.limit) });
    const rows: any[] = [];
    for (const row of rawRows) {
      if (await belongsToCompany(prisma, row, companyId, memberSet)) rows.push(row);
    }
    const items = await Promise.all(rows.map(async row => toExceptionView(await projectReadonly(row))));
    return { ok: true, data: { items: safeFilter.status ? items.filter(row => row.status === safeFilter.status) : items } };
  }

  // ══════════════════════════════════════════════════════════════════
  // listExceptions — 列表（按状态/类别/申请人过滤；Pending 项惰性对账）
  // ══════════════════════════════════════════════════════════════════
  async function listExceptions(filter: {
    status?: string;
    exceptionCategory?: string;
    requesterId?: string;
    limit?: number;
    companyId?: string | null;
  }): Promise<ExceptionResult<{ items: any[] }>> {
    const safeFilter = filter && typeof filter === 'object' && !Array.isArray(filter) ? filter : {};
    const resolvedCompany = resolveExceptionCompanyId(safeFilter.companyId);
    if (!resolvedCompany.ok) return resolvedCompany.result;
    const companyId = resolvedCompany.companyId;
    const memberSet = await loadCompanyMemberSet(prisma, companyId);
    const where: any = { deletedAt: null };
    if (safeFilter.status) where.status = safeFilter.status;
    if (safeFilter.exceptionCategory) where.exceptionCategory = safeFilter.exceptionCategory;
    if (companyId && memberSet !== null) {
      if (safeFilter.requesterId) {
        if (!memberSet.has(safeFilter.requesterId)) return { ok: true, data: { items: [] } };
        where.requesterId = safeFilter.requesterId;
      } else {
        where.requesterId = { in: [...memberSet] };
      }
    } else if (safeFilter.requesterId) {
      where.requesterId = safeFilter.requesterId;
    }
    const rows = await prisma.dr013ExceptionRequest.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: clampExceptionLimit(safeFilter.limit),
    });
    const reconciled = [] as any[];
    for (const row of rows) {
      if (!(await belongsToCompany(prisma, row, companyId, memberSet))) continue;
      reconciled.push(row.status === EXCEPTION_STATUS.PENDING ? await reconcileWithApproval(row) : row);
    }
    return { ok: true, data: { items: reconciled.map(toExceptionView) } };
  }

  // ══════════════════════════════════════════════════════════════════
  // hasActiveException — 其他域门禁消费的核心查询
  //   生效中（ReviewerApproved/BossFinalBypass）+ 未过期 + 对象/动作精确匹配 + 未核销完
  // ══════════════════════════════════════════════════════════════════
  async function hasActiveException(match: ExceptionScopeMatch): Promise<ExceptionCheckResult> {
    const at = match.at ?? businessNowDate();
    if (!match.targetType || !match.targetId || !match.action || !Number.isFinite(at.getTime())) {
      return { active: false, reason: 'NO_ACTIVE_EXCEPTION' };
    }
    const resolvedCompany = resolveExceptionCompanyId(match.companyId);
    if (!resolvedCompany.ok) return { active: false, reason: 'NO_ACTIVE_EXCEPTION' };
    const companyId = resolvedCompany.companyId;
    const memberSet = await loadCompanyMemberSet(prisma, companyId);
    // 两阶段有界查询：先查潜在有效状态（Approved/Bypass/Pending，升序），避免大量历史终态记录截断新批复的有效例外单；
    // 仅当未命中有效例外时再按降序查询最近历史终态记录（Expired/Consumed/Rejected）以返回精确诊断原因。
    const queryCandidates = async (
      statuses: string[],
      orderBy: Array<Record<string, 'asc' | 'desc'>>,
      jsonTake: number,
      fallbackTake: number,
      failOnOverflow = false,
    ): Promise<any[]> => {
      const baseWhere = {
        deletedAt: null,
        status: { in: statuses },
        ...(companyId && memberSet !== null ? { requesterId: { in: [...memberSet] } } : {}),
      };
      try {
        const rows = await prisma.dr013ExceptionRequest.findMany({
          where: {
            ...baseWhere,
            AND: [
              { attachments: { path: ['scope', 'targetId'], equals: match.targetId } },
              { attachments: { path: ['scope', 'targetType'], equals: match.targetType } },
            ],
          } as any,
          orderBy,
          take: failOnOverflow ? jsonTake + 1 : jsonTake,
        });
        if (failOnOverflow && rows.length > jsonTake) {
          throw Object.assign(new Error('例外门禁候选项超出核验上限，请稍后重试'), {
            code: 'AUTHORIZATION_UNAVAILABLE',
            statusCode: 503,
          });
        }
        return rows;
      } catch (err: any) {
        const isJsonFilterUnsupported =
          err?.name === 'PrismaClientValidationError'
          || /Unknown argument `path`|Invalid `.*findMany\(\)` invocation/i.test(String(err?.message || ''));
        if (!isJsonFilterUnsupported) throw err;
        const rows = await prisma.dr013ExceptionRequest.findMany({
          where: baseWhere,
          orderBy,
          take: failOnOverflow ? fallbackTake + 1 : fallbackTake,
        });
        if (failOnOverflow && rows.length > fallbackTake) {
          throw Object.assign(new Error('例外门禁候选项超出核验上限，请稍后重试'), {
            code: 'AUTHORIZATION_UNAVAILABLE',
            statusCode: 503,
          });
        }
        return rows;
      }
    };

    const activeCandidates = await queryCandidates(
      [EXCEPTION_STATUS.REVIEWER_APPROVED, EXCEPTION_STATUS.BOSS_FINAL_BYPASS, EXCEPTION_STATUS.PENDING],
      [{ createdAt: 'asc' }, { id: 'asc' }],
      500,
      2000,
      true,
    );

    let sawUnapproved = false;
    let sawExpired = false;
    let sawConsumed = false;

    for (const raw of activeCandidates) {
      if (!(await belongsToCompany(prisma, raw, companyId, memberSet))) continue;
      let scope = parseScope(raw);
      if (!scope || !scopeMatches(scope, match)) continue; // 精确匹配，绝不泛化到其他订单/动作

      if (raw.status === EXCEPTION_STATUS.EXPIRED) { sawExpired = true; continue; }
      if (raw.status === EXCEPTION_STATUS.CONSUMED) { sawConsumed = true; continue; }

      let exc = raw.status === EXCEPTION_STATUS.PENDING ? await reconcileWithApproval(raw) : raw;
      scope = parseScope(exc);
      if (!scope || exc.deletedAt || !scopeMatches(scope, match)) continue;
      if (!EFFECTIVE_STATUSES.has(exc.status)) {
        sawUnapproved = true; // 未获批准保持原门禁
        continue;
      }
      if (scopeExpired(scope, at)) {
        // A failed expiration projection/audit cannot revive a passed deadline.
        await expireIfNeeded(exc, scope, at);
        sawExpired = true;
        continue;
      }
      if (scope.usedCount >= scope.maxUses) {
        sawConsumed = true;
        continue;
      }
      return { active: true, exception: toSummary(exc, scope) };
    }

    if (!sawExpired && !sawConsumed) {
      const terminalCandidates = await queryCandidates(
        [EXCEPTION_STATUS.EXPIRED, EXCEPTION_STATUS.CONSUMED, EXCEPTION_STATUS.REVIEWER_REJECTED, EXCEPTION_STATUS.CANCELLED],
        [{ createdAt: 'desc' }, { id: 'desc' }],
        200,
        500,
      );
      for (const raw of terminalCandidates) {
        if (!(await belongsToCompany(prisma, raw, companyId, memberSet))) continue;
        const scope = parseScope(raw);
        if (!scope || !scopeMatches(scope, match)) continue;
        if (raw.status === EXCEPTION_STATUS.EXPIRED) { sawExpired = true; break; }
        if (raw.status === EXCEPTION_STATUS.CONSUMED) { sawConsumed = true; continue; }
        if (raw.status === EXCEPTION_STATUS.REVIEWER_REJECTED || raw.status === EXCEPTION_STATUS.CANCELLED) { sawUnapproved = true; }
      }
    }

    const reason: ExceptionInactiveReason = sawExpired
      ? 'EXCEPTION_EXPIRED'
      : sawConsumed
        ? 'EXCEPTION_ALREADY_CONSUMED'
        : sawUnapproved
          ? 'EXCEPTION_NOT_APPROVED'
          : 'NO_ACTIVE_EXCEPTION';
    return { active: false, reason };
  }

  // ══════════════════════════════════════════════════════════════════
  // consumeException — 动作执行时核销（一次性/窗口期服务端强制）
  // ══════════════════════════════════════════════════════════════════
  async function consumeException(input: {
    exceptionId: string;
    targetType: string;
    targetId: string;
    action: string;
    consumedBy: string;
    note?: string | null;
    at?: Date;
    companyId?: string | null;
    /** Existing business transaction. Caller must throw when !ok so the whole
     * business action rolls back. No nested transaction is opened in this mode. */
    tx?: Prisma.TransactionClient;
  }): Promise<ExceptionResult<{ exception: any; consumed: boolean }>> {
    const at = input.at ?? businessNowDate();
    if (!Number.isFinite(at.getTime())) return fail(EXCEPTION_ERRORS.INVALID_VALID_UNTIL, '核销判定时点无效', 400);
    if (!input.consumedBy?.trim()) return fail('EXCEPTION_CONSUMER_REQUIRED', '核销必须记录实际操作人', 400);
    const resolvedCompany = resolveExceptionCompanyId(input.companyId);
    if (!resolvedCompany.ok) return resolvedCompany.result;
    const companyId = resolvedCompany.companyId;
    const raw = await (input.tx ?? prisma).dr013ExceptionRequest.findUnique({ where: { id: input.exceptionId } });
    if (!raw || raw.deletedAt || !(await belongsToCompany(input.tx ?? prisma, raw, companyId))) {
      return fail(EXCEPTION_ERRORS.EXCEPTION_NOT_FOUND, `例外申请 ${input.exceptionId} 不存在`, 404);
    }
    const initial = input.tx ? raw : await reconcileWithApproval(raw);
    type ConsumeResult = ExceptionResult<{ exception: any; consumed: boolean }>;
    const denied = (exc: any, scope: ExceptionScope | null, evaluatedAt: Date): ConsumeResult | null => {
      if (!exc || exc.deletedAt) return fail(EXCEPTION_ERRORS.EXCEPTION_NOT_FOUND, `例外申请 ${input.exceptionId} 不存在`, 404);
      if (!scope) return fail(EXCEPTION_ERRORS.EXCEPTION_SCOPE_INVALID, '例外生效范围或次数数据无效，原门禁保持', 409);
      if (!scopeMatches(scope, input)) return fail(EXCEPTION_ERRORS.EXCEPTION_NOT_FOR_THIS_ENTITY, `例外 ${exc.exceptionNumber} 仅适用于 ${scope.targetType}/${scope.targetId}/${scope.action}，不可用于 ${input.targetType}/${input.targetId}/${input.action}`, 400);
      if (exc.status === EXCEPTION_STATUS.CONSUMED || scope.usedCount >= scope.maxUses) return fail(EXCEPTION_ERRORS.EXCEPTION_ALREADY_CONSUMED, `例外 ${exc.exceptionNumber} 已核销（${scope.usedCount}/${scope.maxUses}），不得重复使用`, 409);
      if (exc.status === EXCEPTION_STATUS.EXPIRED) return fail(EXCEPTION_ERRORS.EXCEPTION_EXPIRED, `例外 ${exc.exceptionNumber} 已过生效时点（validUntil=${scope.validUntil}），请重新申请 DR-013 例外`, 409);
      if (!EFFECTIVE_STATUSES.has(exc.status)) return fail(EXCEPTION_ERRORS.EXCEPTION_NOT_ACTIVE, `例外 ${exc.exceptionNumber} 当前状态 ${exc.status}，未处生效期，原门禁保持`, 409);
      if (scopeExpired(scope, evaluatedAt)) return fail(EXCEPTION_ERRORS.EXCEPTION_EXPIRED, `例外 ${exc.exceptionNumber} 已过生效时点（validUntil=${scope.validUntil}），请重新申请 DR-013 例外`, 409);
      return null;
    };
    const initialScope = parseScope(initial);
    const initialDenial = denied(initial, initialScope, at);
    if (initialDenial) {
      // Expiration is a fact even if its best-effort projection rolls back.
      if (!input.tx && initial && initialScope && scopeExpired(initialScope, at)) await expireIfNeeded(initial, initialScope, at);
      return initialDenial;
    }

    try {
      const consumeInTransaction = async (tx: Prisma.TransactionClient): Promise<ConsumeResult> => {
        // The real PG row lock is mandatory, never skipped for missing adapters.
        // Re-read AFTER acquisition; two consumers cannot spend the same quota.
        await tx.$queryRaw`SELECT "id" FROM "Dr013ExceptionRequest" WHERE "id" = ${input.exceptionId} FOR UPDATE`;
        const current = await tx.dr013ExceptionRequest.findUnique({ where: { id: input.exceptionId } });
        if (!current || current.deletedAt || !(await belongsToCompany(tx, current, companyId))) {
          return fail(EXCEPTION_ERRORS.EXCEPTION_NOT_FOUND, `例外申请 ${input.exceptionId} 不存在`, 404);
        }
        const currentScope = parseScope(current);
        const evaluatedAt = input.at ?? businessNowDate(); // business validity after waiting for lock
        const currentDenial = denied(current, currentScope, evaluatedAt);
        if (currentDenial) return currentDenial;
        const scope = currentScope!;
        if (scope.consumptions.length >= MAX_EXCEPTION_CONSUMPTIONS) {
          return fail('LIMIT_EXCEEDED', `例外 ${current.exceptionNumber} 核销记录已达上限（最多 ${MAX_EXCEPTION_CONSUMPTIONS} 条）`, 400);
        }
        const nextScope: ExceptionScope = {
          ...scope,
          usedCount: scope.usedCount + 1,
          consumptions: [...scope.consumptions, { consumedBy: input.consumedBy, consumedAt: (input.at ?? new Date()).toISOString(), note: input.note ?? null }],
        };
        const exhausted = nextScope.usedCount >= scope.maxUses;
        const data = {
          attachments: { ...(current.attachments as Record<string, unknown>), files: parseFiles(current), scope: nextScope } as unknown as Prisma.InputJsonValue,
          ...(exhausted ? { status: EXCEPTION_STATUS.CONSUMED } : {}),
        };
        const claimed = await tx.dr013ExceptionRequest.updateMany({
          where: { id: current.id, status: current.status, deletedAt: null, attachments: { equals: current.attachments as Prisma.InputJsonValue } }, data,
        });
        if (claimed.count !== 1) return fail('EXCEPTION_CONSUME_CONFLICT', '例外状态或范围已变化，本次未核销，请重新检查门禁', 409);
        await writeAudit(tx, {
          actorId: input.consumedBy, action: 'dr013_exception_consumed', exceptionId: current.id,
          companyId: companyId || ((typeof (current.attachments as any)?._scopeCompanyId === 'string' && (current.attachments as any)._scopeCompanyId.trim()) || null),
          detail: { exceptionNumber: current.exceptionNumber, exceptionCategory: current.exceptionCategory, action: input.action,
            targetType: input.targetType, targetId: input.targetId, usedCount: nextScope.usedCount, maxUses: scope.maxUses, note: input.note ?? null },
          beforeStatus: current.status, afterStatus: exhausted ? EXCEPTION_STATUS.CONSUMED : current.status,
          transactionId: current.approvalRequestId ?? current.id,
        });
        return { ok: true, data: { exception: toExceptionView({ ...current, ...data }), consumed: true } };
      };
      const result = input.tx ? await consumeInTransaction(input.tx) : await prisma.$transaction(consumeInTransaction);
      if (result.ok) logger.info('[Exceptions] 例外已核销', { exceptionId: input.exceptionId, consumedBy: input.consumedBy });
      return result;
    } catch (e: any) {
      logger.error('[Exceptions] 例外核销失败', { exceptionId: input.exceptionId, error: e?.message });
      // Only the standalone consumption transaction is owned here. A caller's
      // outer transaction or a previously committed approval projection cannot
      // be described as wholly unchanged by this failure.
      const outcome = input.tx || initial?.status !== raw?.status ? '本次未确认核销' : '本次未确认任何改动';
      return fail('EXCEPTION_CONSUME_FAILED', `例外核销未能完成，${outcome}，请稍后重试；持续失败请联系管理员核对该例外单的已用次数与核销人。`, 500);
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // withdrawException — 申请人撤回（仅 Pending，仅本人；级联撤回关联审批单）
  // ══════════════════════════════════════════════════════════════════
  async function withdrawException(params: {
    exceptionId: string;
    actorId: string;
    actorRoles?: readonly string[];
    companyId?: string | null;
  }): Promise<ExceptionResult<{ exception: any }>> {
    const { exceptionId, actorId } = params;
    const resolvedCompany = resolveExceptionCompanyId(params.companyId);
    if (!resolvedCompany.ok) return resolvedCompany.result;
    const companyId = resolvedCompany.companyId;
    try {
      const updated = await prisma.$transaction(async (tx: any) => {
        const pre = await tx.dr013ExceptionRequest.findUnique({ where: { id: exceptionId } });
        if (!pre || pre.deletedAt || !(await belongsToCompany(tx, pre, companyId))) {
          throw new ExceptionAbortError(fail(EXCEPTION_ERRORS.EXCEPTION_NOT_FOUND, `例外申请 ${exceptionId} 不存在`, 404));
        }
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT "id" FROM "Dr013ExceptionRequest" WHERE "id" = ${exceptionId} FOR UPDATE`;
        }
        const current = await tx.dr013ExceptionRequest.findUnique({ where: { id: exceptionId } });
        if (!current || current.deletedAt || !(await belongsToCompany(tx, current, companyId))) {
          throw new ExceptionAbortError(fail(EXCEPTION_ERRORS.EXCEPTION_NOT_FOUND, `例外申请 ${exceptionId} 不存在`, 404));
        }
        let approval: any = null;
        if (current.approvalRequestId) {
          if (typeof tx.$queryRaw === 'function') {
            await tx.$queryRaw`SELECT "id" FROM "ApprovalRequest" WHERE "id" = ${current.approvalRequestId} FOR UPDATE`;
          }
          approval = await tx.approvalRequest.findUnique({ where: { id: current.approvalRequestId } });
        }
        if (current.status !== EXCEPTION_STATUS.PENDING) {
          throw new ExceptionAbortError(
            fail(EXCEPTION_ERRORS.EXCEPTION_NOT_PENDING, `例外申请当前状态 ${current.status}，仅 Pending 可撤回`, 409),
          );
        }
        if (approval && approval.status !== 'pending') {
          const projection = approvalProjection(current, approval);
          const projectedStatus = projection?.toStatus ?? approval.status;
          throw new ExceptionAbortError(
            fail(EXCEPTION_ERRORS.EXCEPTION_NOT_PENDING, `例外申请当前状态 ${projectedStatus}，仅 Pending 可撤回`, 409),
          );
        }
        // §10.4.1（2026-09-12 定案）：谁提的谁撤 + 本公司领导/老板可撤（fail-closed 查库校验角色与同公司归属，不信任入参 actorRoles）
        if (current.requesterId !== actorId) {
          if (
            !companyId
            || !actorId?.trim()
            || typeof tx.userAccount?.findUnique !== 'function'
            || typeof tx.companyMember?.findFirst !== 'function'
            || typeof tx.userRole?.findMany !== 'function'
          ) {
            throw new ExceptionAbortError(
              fail(EXCEPTION_ERRORS.WITHDRAW_NOT_BY_REQUESTER, '仅申请人本人或本公司领导/老板可撤回例外申请（§10.4.1）', 403),
            );
          }
          const actorAccount = await tx.userAccount.findUnique({
            where: { id: actorId },
            select: { id: true, status: true, deletedAt: true },
          });
          if (!actorAccount || actorAccount.status !== 'active' || actorAccount.deletedAt != null) {
            throw new ExceptionAbortError(
              fail(EXCEPTION_ERRORS.WITHDRAW_NOT_BY_REQUESTER, '仅申请人本人或本公司领导/老板可撤回例外申请（§10.4.1）', 403),
            );
          }
          const [actorMember, requesterMember] = await Promise.all([
            tx.companyMember.findFirst({ where: { companyId, userId: actorId, status: 'active' }, select: { id: true } }),
            tx.companyMember.findFirst({ where: { companyId, userId: current.requesterId }, select: { id: true } }),
          ]);
          if (!actorMember || !requesterMember) {
            throw new ExceptionAbortError(
              fail(EXCEPTION_ERRORS.WITHDRAW_NOT_BY_REQUESTER, '仅申请人本人或本公司领导/老板可撤回例外申请（§10.4.1）', 403),
            );
          }
          const EXC_USER_ROLE_CAP = 200;
          const actorRoleRows = await tx.userRole.findMany({
            where: { userId: actorId, role: { companyId, isSystem: true } },
            select: { roleId: true, role: { select: { code: true, companyId: true, isSystem: true } } },
            orderBy: { id: 'asc' },
            take: EXC_USER_ROLE_CAP + 1,
          });
          if (Array.isArray(actorRoleRows) && actorRoleRows.length > EXC_USER_ROLE_CAP) {
            throw new ExceptionAbortError(fail('AUTHORIZATION_UNAVAILABLE', '账号角色权限数量超出核验上限，请稍后重试', 503));
          }
          const verifiedRoles: string[] = Array.isArray(actorRoleRows)
            ? actorRoleRows
                .filter((row: any) => row?.role?.companyId === companyId && row?.role?.isSystem === true && typeof row?.role?.code === 'string')
                .map((row: any) => legacyAgentRoleForId(row.role.code) ?? '')
                .filter((role: string) => role.length > 0)
            : [];
          if (!isLeaderPrincipal(verifiedRoles)) {
            throw new ExceptionAbortError(
              fail(EXCEPTION_ERRORS.WITHDRAW_NOT_BY_REQUESTER, '仅申请人本人或本公司领导/老板可撤回例外申请（§10.4.1）', 403),
            );
          }
        }
        if (current.approvalRequestId) {
          const approvalUpdated = await tx.approvalRequest.updateMany({
            where: { id: current.approvalRequestId, status: 'pending' },
            data: { status: 'cancelled', decidedAt: new Date(), decisionNote: `例外申请 ${current.exceptionNumber} 已被申请人撤回` },
          });
          if (approvalUpdated.count !== 1) {
            throw new ExceptionAbortError(fail('EXCEPTION_WITHDRAW_CONFLICT', '关联审批单状态已变化，本次未撤回', 409));
          }
        }
        const excUpdated = await tx.dr013ExceptionRequest.updateMany({
          where: { id: current.id, status: EXCEPTION_STATUS.PENDING, deletedAt: null },
          data: { status: EXCEPTION_STATUS.CANCELLED },
        });
        if (excUpdated.count !== 1) {
          throw new ExceptionAbortError(fail('EXCEPTION_WITHDRAW_CONFLICT', '例外申请状态已变化，本次未撤回', 409));
        }
        await writeAudit(tx, {
          actorId,
          action: 'dr013_exception_withdrawn',
          exceptionId: current.id,
          companyId: companyId || ((typeof (current.attachments as any)?._scopeCompanyId === 'string' && (current.attachments as any)._scopeCompanyId.trim()) || null),
          detail: { exceptionNumber: current.exceptionNumber, approvalRequestId: current.approvalRequestId ?? null },
          beforeStatus: EXCEPTION_STATUS.PENDING,
          afterStatus: EXCEPTION_STATUS.CANCELLED,
          transactionId: current.approvalRequestId ?? current.id,
        });
        return { ...current, status: EXCEPTION_STATUS.CANCELLED };
      });
      logger.info('[Exceptions] 例外申请已撤回', { exceptionId, actorId });
      return { ok: true, data: { exception: toExceptionView(updated) } };
    } catch (e: any) {
      if (e instanceof ExceptionAbortError) return e.result;
      logger.error('[Exceptions] 撤回例外失败', { exceptionId, error: e?.message });
      // B39 / D52：try 内唯一写 = $transaction⇒ 可承诺零改动。
      return fail('EXCEPTION_WITHDRAW_FAILED', '例外申请撤回未能完成，本次未确认任何改动，请稍后重试；持续失败请联系管理员核对该例外单的审批单与状态。', 500);
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // bossFinalBypassException — BOSS 最终兜底特批（服务层二次校验 company-scoped owner 与禁自批）
  //   复用 approvalKernelRoute boss-bypass 语义：仅 pending 可操作；reason ≥30 字；
  //   ApprovalRequest + Dr013ExceptionRequest 双模型 CAS 写入（同事务，DEV-13-B4）
  // ══════════════════════════════════════════════════════════════════
  async function bossFinalBypassException(params: {
    exceptionId: string;
    bossId: string;
    reason: string;
    companyId?: string | null;
  }): Promise<ExceptionResult<{ exception: any }>> {
    const { exceptionId, bossId } = params;
    const reason = (params.reason ?? '').trim();
    if (reason.length < BOSS_REASON_MIN) {
      return fail(
        EXCEPTION_ERRORS.BOSS_REASON_TOO_SHORT,
        `bossFinalBypassReason 至少 ${BOSS_REASON_MIN} 字（当前 ${reason.length} 字，绝密级审计强制 fail-closed）`,
        400,
      );
    }
    if (!bossId?.trim()) {
      return fail('BOSS_BYPASS_FORBIDDEN', '仅本公司老板（owner）可执行 BOSS 兜底特批', 403);
    }
    const resolvedCompany = resolveExceptionCompanyId(params.companyId);
    if (!resolvedCompany.ok) return resolvedCompany.result;
    const companyId = resolvedCompany.companyId;
    if (!companyId) {
      return fail('BOSS_BYPASS_FORBIDDEN', '缺少公司上下文，无法校验老板（owner）特批权限', 403);
    }

    const now = new Date();
    try {
      const updated = await prisma.$transaction(async (tx: any) => {
        const pre = await tx.dr013ExceptionRequest.findUnique({ where: { id: exceptionId } });
        if (!pre || pre.deletedAt || !(await belongsToCompany(tx, pre, companyId))) {
          throw new ExceptionAbortError(fail(EXCEPTION_ERRORS.EXCEPTION_NOT_FOUND, `例外申请 ${exceptionId} 不存在`, 404));
        }
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT "id" FROM "Dr013ExceptionRequest" WHERE "id" = ${exceptionId} FOR UPDATE`;
        }
        const current = await tx.dr013ExceptionRequest.findUnique({ where: { id: exceptionId } });
        if (!current || current.deletedAt || !(await belongsToCompany(tx, current, companyId))) {
          throw new ExceptionAbortError(fail(EXCEPTION_ERRORS.EXCEPTION_NOT_FOUND, `例外申请 ${exceptionId} 不存在`, 404));
        }

        // fail-closed：服务层独立核验当前公司内的在职 owner 身份与目标申请公司归属，不信任调用方角色字段
        if (
          typeof tx.userAccount?.findUnique !== 'function'
          || typeof tx.companyMember?.findFirst !== 'function'
          || typeof tx.userRole?.findMany !== 'function'
        ) {
          throw new ExceptionAbortError(fail('BOSS_BYPASS_AUTHORITY_UNAVAILABLE', '无法校验老板（owner）特批权限，请稍后重试', 503));
        }
        const bossAccount = await tx.userAccount.findUnique({
          where: { id: bossId },
          select: { id: true, status: true, deletedAt: true },
        });
        if (!bossAccount || bossAccount.status !== 'active' || bossAccount.deletedAt != null) {
          throw new ExceptionAbortError(fail('BOSS_BYPASS_FORBIDDEN', '仅本公司老板（owner）可执行 BOSS 兜底特批', 403));
        }
        const bossMember = await tx.companyMember.findFirst({
          where: { companyId, userId: bossId, status: 'active' },
          select: { id: true },
        });
        if (!bossMember) {
          throw new ExceptionAbortError(fail('BOSS_BYPASS_FORBIDDEN', '仅本公司老板（owner）可执行 BOSS 兜底特批', 403));
        }
        const stampedBypassCompany = typeof (current.attachments as any)?._scopeCompanyId === 'string'
          ? (current.attachments as any)._scopeCompanyId.trim()
          : '';
        if (stampedBypassCompany && stampedBypassCompany !== companyId) {
          throw new ExceptionAbortError(fail('BOSS_BYPASS_FORBIDDEN', '目标例外申请不属于当前公司', 403));
        }
        const requesterMember = await tx.companyMember.findFirst({
          where: { companyId, userId: current.requesterId },
          select: { id: true },
        });
        if (!requesterMember) {
          throw new ExceptionAbortError(fail('BOSS_BYPASS_FORBIDDEN', '目标例外申请不属于当前公司', 403));
        }
        const EXC_USER_ROLE_CAP = 200;
        const bossRoles = await tx.userRole.findMany({
          where: { userId: bossId, role: { companyId, isSystem: true } },
          select: { roleId: true, role: { select: { code: true, companyId: true, isSystem: true } } },
          orderBy: { id: 'asc' },
          take: EXC_USER_ROLE_CAP + 1,
        });
        if (Array.isArray(bossRoles) && bossRoles.length > EXC_USER_ROLE_CAP) {
          throw new ExceptionAbortError(fail('AUTHORIZATION_UNAVAILABLE', '老板角色权限数量超出核验上限，请稍后重试', 503));
        }
        const isCompanyOwner = Array.isArray(bossRoles) && bossRoles.some(
          (row: any) =>
            row?.role?.companyId === companyId
            && row?.role?.isSystem === true
            && typeof row?.role?.code === 'string'
            && legacyAgentRoleForId(row.role.code) === 'owner',
        );
        if (!isCompanyOwner) {
          throw new ExceptionAbortError(fail('BOSS_BYPASS_FORBIDDEN', '仅本公司老板（owner）可执行 BOSS 兜底特批', 403));
        }
        if (current.requesterId === bossId) {
          throw new ExceptionAbortError(fail('BOSS_SELF_BYPASS_FORBIDDEN', '禁止对本人发起的例外申请执行 BOSS 兜底特批', 403));
        }

        let approval: any = null;
        if (current.approvalRequestId) {
          if (typeof tx.$queryRaw === 'function') {
            await tx.$queryRaw`SELECT "id" FROM "ApprovalRequest" WHERE "id" = ${current.approvalRequestId} FOR UPDATE`;
          }
          approval = await tx.approvalRequest.findUnique({ where: { id: current.approvalRequestId } });
        }
        if (current.status !== EXCEPTION_STATUS.PENDING) {
          throw new ExceptionAbortError(
            fail(EXCEPTION_ERRORS.EXCEPTION_NOT_PENDING, `例外申请当前状态 ${current.status}，仅 Pending 可 BOSS 兜底特批（被拒后须重新申请新例外单）`, 409),
          );
        }
        if (approval && approval.status !== 'pending') {
          const projection = approvalProjection(current, approval);
          const projectedStatus = projection?.toStatus ?? approval.status;
          throw new ExceptionAbortError(
            fail(EXCEPTION_ERRORS.EXCEPTION_NOT_PENDING, `例外申请当前状态 ${projectedStatus}，仅 Pending 可 BOSS 兜底特批（被拒后须重新申请新例外单）`, 409),
          );
        }

        // 1. 关联审批单 CAS 写入 BOSS 兜底三字段（与 approvalKernelRoute 同语义）
        if (current.approvalRequestId) {
          const approvalUpdated = await tx.approvalRequest.updateMany({
            where: { id: current.approvalRequestId, status: 'pending' },
            data: {
              status: 'approved',
              decidedAt: now,
              decisionNote: `[BOSS_FINAL_BYPASS] ${reason}`,
              bossFinalBypassBy: bossId,
              bossFinalBypassAt: now,
              bossFinalBypassReason: reason,
            },
          });
          if (approvalUpdated.count !== 1) {
            throw new ExceptionAbortError(fail('EXCEPTION_BYPASS_CONFLICT', '关联审批单状态已变化，本次未执行 BOSS 兜底特批', 409));
          }
        }
        // 2. EXC 双模型 CAS 写入（Dr013ExceptionRequest.bossFinalBypass*）
        const excUpdated = await tx.dr013ExceptionRequest.updateMany({
          where: { id: current.id, status: EXCEPTION_STATUS.PENDING, deletedAt: null },
          data: {
            status: EXCEPTION_STATUS.BOSS_FINAL_BYPASS,
            bossFinalBypassBy: bossId,
            bossFinalBypassAt: now,
            bossFinalBypassReason: reason,
          },
        });
        if (excUpdated.count !== 1) {
          throw new ExceptionAbortError(fail('EXCEPTION_BYPASS_CONFLICT', '例外申请状态已变化，本次未执行 BOSS 兜底特批', 409));
        }
        // 3. 双审计：审批单侧（kernel 同构）+ EXC 侧（DR013-C4 链路完整性）
        const { actorId: auditBossId, unknownClaim: unknownBossClaim } = await resolveAuditActorId(tx, bossId);
        if (current.approvalRequestId) {
          await tx.auditLog.create({
            data: {
              id: auditId(),
              actorId: auditBossId,
              action: 'boss_final_bypass',
              targetType: 'ApprovalRequest',
              targetId: current.approvalRequestId,
              ...(companyId ? { companyId } : {}),
              detail: {
                source: 'service:exceptions',
                actionType: DR013_ACTION_TYPE,
                exceptionId: current.id,
                bossFinalBypassReason: reason,
                ...(unknownBossClaim ? { unknownActorClaim: unknownBossClaim } : {}),
              } as any,
              ip: null,
              operationType: 'transition',
              fieldPath: 'status',
              beforeValue: 'pending',
              afterValue: 'approved',
              transactionId: current.approvalRequestId,
            },
          });
        }
        await writeAudit(tx, {
          actorId: bossId,
          action: 'dr013_exception_boss_final_bypass',
          exceptionId: current.id,
          companyId,
          detail: {
            exceptionNumber: current.exceptionNumber,
            exceptionCategory: current.exceptionCategory,
            subCategory: current.subCategory ?? null,
            bossFinalBypassReason: reason,
            bypassedApprovalIds: current.bypassedApprovalIds ?? [],
            approvalRequestId: current.approvalRequestId ?? null,
          },
          beforeStatus: EXCEPTION_STATUS.PENDING,
          afterStatus: EXCEPTION_STATUS.BOSS_FINAL_BYPASS,
          transactionId: current.approvalRequestId ?? current.id,
        });
        return {
          ...current,
          status: EXCEPTION_STATUS.BOSS_FINAL_BYPASS,
          bossFinalBypassBy: bossId,
          bossFinalBypassAt: now,
          bossFinalBypassReason: reason,
        };
      });
      logger.warn('[Exceptions] BOSS 最终兜底特批例外', { exceptionId, bossId, exceptionNumber: updated.exceptionNumber });
      return { ok: true, data: { exception: toExceptionView(updated) } };
    } catch (e: any) {
      if (e instanceof ExceptionAbortError) return e.result;
      logger.error('[Exceptions] BOSS 兜底特批失败', { exceptionId, error: e?.message });
      // B39 / D52：try 内唯一写 = $transaction⇒ 可承诺零改动。
      return fail('EXCEPTION_BOSS_BYPASS_FAILED', 'BOSS 兜底特批未能完成，本次未确认任何改动，请稍后重试；持续失败请联系管理员核对该例外单的审批单与特批留痕。', 500);
    }
  }

  return {
    createExceptionRequest,
    getExceptionById,
    listExceptions,
    getExceptionReadonly,
    listExceptionsReadonly,
    syncFromApprovalDecision,
    hasActiveException,
    consumeException,
    withdrawException,
    bossFinalBypassException,
  };
}

export type ExceptionService = ReturnType<typeof createExceptionService>;
