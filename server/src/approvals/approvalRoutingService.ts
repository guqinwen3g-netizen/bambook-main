/**
 * approvalRoutingService.ts — DR-007 审批人组织归属解析（单一真源）
 *
 * 设计真源：
 *   - docs/design/02-数据模型/底座域模型组.md §39（BASE-39-A1/A2/B1/B4）
 *   - docs/design/04-模块设计/07-AI助手/审批与human-in-the-loop.md §14（DR7-A1/A3/A4/A5）
 *
 * 铁律（fail-closed）：
 *   1. reviewerId 只能由本服务解析，前端传入值一律不用（见 approvalCreateService）
 *   2. 任何路径解析不到审批人 → 抛 NO_REVIEWER_RESOLVED，绝不允许 reviewerId=null 落库（BASE-39-B4）
 *   3. 独立复核路线跳过申请人本人；唯一例外：全系统仅剩申请人可用时允许返回其本人
 *      （decide 时现有 403 自审守卫兜底）
 *      主单另走 resolveOrderMainReviewers：D10 保留有权申请人并列出领导备选，不改变资金等独立复核。
 *   4. 路由结果确定性：同一时刻同一申请人重复解析结果一致（候选按 createdAt 升序取第一个）
 */

import type { PrismaClient } from '@prisma/client';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { logger } from '../lib/logger';
import { CLAIM_LEADER_ROLE_IDS } from '../claims/claimApprovalFact';
import { currentCompanyId } from '../auth/requestCompanyContext';

// ───────────────────────────────────────────────────────────────────
// 解析路径枚举（ApprovalRequest.reviewerResolverRoute 真源，createOnce 写入）
// ───────────────────────────────────────────────────────────────────
export type ReviewerResolverRoute =
  | 'DEPT_HEAD'                        // 正常：部门主管
  | 'FALLBACK_DEPT_HEAD_VACANT'        // 部门无主管 → 本部门 SALES_MANAGER → ADMIN 兜底
  | 'FALLBACK_SELF_APPLY_SUPERVISOR'   // 申请人本人是部门主管 → 上级部门主管 → ADMIN 兜底
  | 'FALLBACK_ADMIN'                   // 无部门/无任何候选 → ADMIN 兜底
  | 'CLAIM_GENERAL_LEADER';            // 索赔任意金额：真实 ADMIN 总领导

export interface ReviewerResolution {
  reviewerId: string;
  route: ReviewerResolverRoute;
  /** 申请人部门快照（BASE-39-A2：创建后不受后续部门调动影响）；无部门时 'DEPT_NONE' */
  departmentSnapshotId: string;
}

/** 组织审批链：第一顺位为直管上属（reviewerIds[0]），后续依次为上级部门负责人与公司高层领导（均可主动审批，逾期或主动提级后进入待办）。 */
export interface ReviewerChainResolution extends ReviewerResolution {
  reviewerIds: string[];
}

export interface OrderMainReviewerResolution {
  reviewerIds: string[];
  departmentSnapshotId: string;
}

/** fail-closed 错误码：解析不到审批人时抛出，调用方必须原样上抛（不允许降级为 reviewerId=null） */
export const NO_REVIEWER_RESOLVED = 'NO_REVIEWER_RESOLVED';

// 无部门申请人快照兜底值
const DEPT_NONE = 'DEPT_NONE';

// 向上追溯上级部门的最大层数（组织架构正常 <5 层；防脏数据死循环）
const MAX_UPSTREAM_DEPTH = 8;

// ADMIN 兜底候选 roleId 集合：含系统 6 角色中的管理员 + 历史遗留直写值（role_admin/admin/role_owner）
const ADMIN_FALLBACK_ROLE_IDS = [
  SYSTEM_ROLE_IDS.ADMIN,
  SYSTEM_ROLE_IDS.SUPER_ADMIN,
  'role_admin',
  'admin',
  'role_super_admin',
  'role_owner',
];

export interface ApprovalRoutingServiceOptions {
  prisma: PrismaClient;
  companyId?: string | null;
  /** Server-owned set of actors who can enter the current business records. */
  eligibleReviewerIds?: readonly string[];
}

export function createApprovalRoutingService(opts: ApprovalRoutingServiceOptions) {
  const { prisma } = opts;
  const resolveRoutingCompanyId = (explicit?: string | null): { ok: true; companyId: string | null | undefined } | { ok: false; reason: string } => {
    const rawCtx = currentCompanyId();
    if (rawCtx === null) return { ok: false, reason: '当前会话未绑定公司，无法解析审批人' };
    if (typeof rawCtx === 'string' && !rawCtx.trim()) return { ok: false, reason: '请求公司上下文标识无效' };
    if (typeof explicit === 'string') {
      const trimmed = explicit.trim();
      if (!trimmed) return { ok: false, reason: '审批公司上下文标识无效' };
      return { ok: true, companyId: trimmed };
    }
    if (explicit === null) {
      if (typeof rawCtx === 'string') {
        return { ok: false, reason: '不能在公司会话中清除审批公司上下文' };
      }
      return { ok: true, companyId: null };
    }
    if (typeof rawCtx === 'string') {
      return { ok: true, companyId: rawCtx.trim() };
    }
    return { ok: true, companyId: null };
  };
  const companyId = typeof opts.companyId === 'string' ? (opts.companyId.trim() || null) : (opts.companyId ?? null);
  const eligibleReviewerIds = opts.eligibleReviewerIds;
  const eligible = (id: string) => eligibleReviewerIds === undefined || eligibleReviewerIds.includes(id);
  const activeUserWhere = () => ({ status: 'active', deletedAt: null,
    ...(companyId ? { companyMembers: { some: { companyId, status: 'active' } } } : {}) });
  const candidateUserWhere = () => ({ ...activeUserWhere(), ...(eligibleReviewerIds !== undefined ? { id: { in: [...eligibleReviewerIds] } } : {}) });
  // System role codes survive tenant-specific IDs. Custom display names never confer approval authority.
  const roleWhere = (codes: string[]) => companyId
    ? { role: { companyId, code: { in: codes }, isSystem: true } }
    : { roleId: { in: codes } };
  async function readDepartment(id: string) {
    const row = await prisma.department.findUnique({ where: { id }, select: { id: true, status: true, headId: true, parentId: true, companyId: true } });
    return row && (!companyId || row.companyId === companyId) ? row : null;
  }
  async function requesterSource(requesterId: string) {
    const requester = await prisma.userAccount.findFirst({ where: { id: requesterId, ...activeUserWhere() }, select: { id: true, primaryDeptId: true } });
    if (!requester) throw noReviewerError(requesterId, DEPT_NONE, '申请人不是当前公司的在职成员','REQUESTER_UNAVAILABLE');
    let dept = requester.primaryDeptId ? await readDepartment(requester.primaryDeptId) : null;
    // Company job assignments are authoritative after transfers/retirement. The shared
    // account's primary field can still name an older department in this same company.
    if (companyId) {
      const REQUESTER_ROLE_CAP = 200;
      const rows = await prisma.userRole.findMany({
        where: { userId: requesterId, role: { companyId } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: REQUESTER_ROLE_CAP + 1,
        select: { departmentId: true },
      });
      if (rows.length > REQUESTER_ROLE_CAP) {
        throw noReviewerError(requesterId, DEPT_NONE, '申请人当前公司岗位记录超出安全核验上限', 'REQUESTER_DEPARTMENT_AMBIGUOUS');
      }
      if (rows.length > 0) {
        const seen = new Set<string>();
        const activeDepts: Array<NonNullable<Awaited<ReturnType<typeof readDepartment>>>> = [];
        for (const row of rows) {
          if (!row.departmentId || seen.has(row.departmentId)) continue;
          seen.add(row.departmentId);
          const candidate = await readDepartment(row.departmentId);
          if (candidate && candidate.status === 'active') activeDepts.push(candidate);
        }
        if (activeDepts.length > 1) throw noReviewerError(requesterId, DEPT_NONE, '当前公司部门归属不唯一', 'REQUESTER_DEPARTMENT_AMBIGUOUS');
        // 本公司已有岗位记录且已调至公司顶层（departmentId === null）或所属部门停用时，不再回退旧 primaryDeptId。
        dept = activeDepts[0] ?? null;
      }
    }
    return { requester, dept, departmentSnapshotId: dept?.id ?? (companyId ? DEPT_NONE : requester.primaryDeptId ?? DEPT_NONE) };
  }

  // ── 内部：构造 fail-closed 错误 ──
  function noReviewerError(requesterId: string, snapshotId: string, reason: string,sourceFailure?:string): Error & { code: string; statusCode: number; sourceFailure?:string } {
    const err = new Error(
      `${NO_REVIEWER_RESOLVED}: 申请人 ${requesterId}（部门快照=${snapshotId}）解析不到任何审批人 — ${reason}`,
    ) as Error & { code: string; statusCode: number };
    err.code = NO_REVIEWER_RESOLVED;
    err.statusCode = 409;
    if(sourceFailure)Object.assign(err,{sourceFailure});
    return err;
  }

  // ── 内部：查 active 用户（软删排除） ──
  async function findActiveUser(userId: string) {
    if (!eligible(userId)) return null;
    return prisma.userAccount.findFirst({
      where: { id: userId, ...activeUserWhere() },
      select: { id: true },
    });
  }

  // ── 内部：沿上级部门找 head（自申请阻断路径，最多 8 层，成环早退，跳过申请人本人） ──
  async function resolveUpstreamHead(startDeptId: string, requesterId: string): Promise<string | null> {
    let cursor: string | null = startDeptId;
    const seen = new Set<string>();
    for (let depth = 0; depth < MAX_UPSTREAM_DEPTH && cursor && !seen.has(cursor); depth++) {
      seen.add(cursor);
      const dept = await readDepartment(cursor);
      if (!dept) return null;
      if (dept.status === 'active' && dept.headId && dept.headId !== requesterId) {
        const head = await findActiveUser(dept.headId);
        if (head) return head.id;
      }
      cursor = dept.parentId;
    }
    return null;
  }

  // ── 内部：本部门销售主管候选（head 空缺兜底第一档，按 createdAt 升序取第一个） ──
  async function findDeptSalesManager(deptId: string, requesterId: string): Promise<string | null> {
    const candidates = await prisma.userRole.findMany({
      where: {
        departmentId: deptId,
        ...roleWhere([SYSTEM_ROLE_IDS.SALES_MANAGER]),
        userId: { not: requesterId },
        user: candidateUserWhere(),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 1,
      select: { userId: true },
    });
    return candidates[0]?.userId ?? null;
  }

  // ── 内部：ADMIN 最终兜底 ──
  // 公司内按系统角色码识别；历史无公司上下文保留明确角色 ID，自定义名称不能生成领导权威。
  // 用户 active、跳过申请人本人、按 createdAt 升序取第一个。
  // 极端情况：全系统仅剩申请人本人是管理员时允许返回其本人（decide 403 自审守卫兜底）。
  async function adminFallback(
    requesterId: string,
    route: ReviewerResolverRoute,
    departmentSnapshotId: string,
  ): Promise<ReviewerResolution> {
    const baseWhere: any = {
      user: candidateUserWhere(),
      ...roleWhere(ADMIN_FALLBACK_ROLE_IDS),
    };
    const pick = async (where: any) => {
      const rows = await prisma.userRole.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 1,
        select: { userId: true },
      });
      return rows[0]?.userId ?? null;
    };

    // 首选：排除申请人本人
    const outsider = await pick({ ...baseWhere, userId: { not: requesterId } });
    if (outsider) {
      logger.info('[ApprovalRouting] ADMIN 兜底命中', { requesterId, route, reviewerId: outsider });
      return { reviewerId: outsider, route, departmentSnapshotId };
    }
    // 唯一例外：仅剩申请人自己可用（含本人是管理员的单人系统场景）
    const selfOnly = await pick(baseWhere);
    if (selfOnly) {
      logger.warn('[ApprovalRouting] ADMIN 兜底仅剩申请人本人可用，自审 403 守卫兜底', { requesterId, route });
      return { reviewerId: selfOnly, route, departmentSnapshotId };
    }
    logger.error('[ApprovalRouting] fail-closed：无任何 ADMIN 候选', { requesterId, route, departmentSnapshotId });
    throw noReviewerError(requesterId, departmentSnapshotId, `路由 ${route} 的 ADMIN 兜底无候选用户`);
  }

  async function resolvePrimaryFromSource(
    requesterId: string,
    source: Awaited<ReturnType<typeof requesterSource>>,
  ): Promise<ReviewerResolution> {
    const { dept, departmentSnapshotId } = source;

    if (dept && dept.status === 'active') {
      // b. 部门主管路径：headId 非空且 head 用户 active
      if (dept.headId) {
        const head = await findActiveUser(dept.headId);
        if (head) {
          if (dept.headId === requesterId) {
            // 自申请阻断（DR7-A5）：沿上级部门找 head → 找不到进 ADMIN 兜底
            const upstream = dept.parentId ? await resolveUpstreamHead(dept.parentId, requesterId) : null;
            if (upstream) {
              logger.info('[ApprovalRouting] 自申请阻断→上级部门主管', { requesterId, reviewerId: upstream });
              return { reviewerId: upstream, route: 'FALLBACK_SELF_APPLY_SUPERVISOR', departmentSnapshotId };
            }
            return adminFallback(requesterId, 'FALLBACK_SELF_APPLY_SUPERVISOR', departmentSnapshotId);
          }
          return { reviewerId: dept.headId, route: 'DEPT_HEAD', departmentSnapshotId };
        }
        // head 用户已停用 → 视同空缺，落 c 分支
      }
      // c. head 空缺/停用（DR7-A4）：本部门 SALES_MANAGER → ADMIN 兜底
      const deptManager = await findDeptSalesManager(dept.id, requesterId);
      if (deptManager) {
        logger.info('[ApprovalRouting] 部门 head 空缺→本部门销售主管', { requesterId, deptId: dept.id, reviewerId: deptManager });
        return { reviewerId: deptManager, route: 'FALLBACK_DEPT_HEAD_VACANT', departmentSnapshotId };
      }
      return adminFallback(requesterId, 'FALLBACK_DEPT_HEAD_VACANT', departmentSnapshotId);
    }

    // d. 无部门 / 部门已停用 → 直接 ADMIN 兜底
    return adminFallback(requesterId, 'FALLBACK_ADMIN', departmentSnapshotId);
  }

  // ══════════════════════════════════════════════════════════════════
  // 主入口：resolveReviewerByDepartment(requesterId)
  // ══════════════════════════════════════════════════════════════════
  async function resolveReviewerByDepartment(requesterId: string, client?: any): Promise<ReviewerResolution> {
    const resolved = resolveRoutingCompanyId(opts.companyId);
    if (!resolved.ok) throw noReviewerError(requesterId, DEPT_NONE, resolved.reason);
    const requestCompany = resolved.companyId;
    if (client && client !== prisma || requestCompany !== companyId) return createApprovalRoutingService({ prisma: client ?? prisma, companyId: requestCompany, eligibleReviewerIds }).resolveReviewerByDepartment(requesterId);
    const source = await requesterSource(requesterId);
    return resolvePrimaryFromSource(requesterId, source);
  }

  /**
   * 组织审批链：沿直管上属 → 上级部门负责人 → 公司高层领导（ADMIN/SUPER_ADMIN）逐级向上收集，
   * 始终保证 reviewerIds[0] 为第一顺位直管上属，后续为更高层可主动审批人（排除申请人本人、去重）。
   * 若全系统仅剩申请人本人为管理员（adminFallback 例外契约），保留 reviewerIds[0] 供 decide 403 自审守卫兜底。
   */
  async function resolveReviewerChainByDepartment(requesterId: string, client?: any): Promise<ReviewerChainResolution> {
    const resolved = resolveRoutingCompanyId(opts.companyId);
    if (!resolved.ok) throw noReviewerError(requesterId, DEPT_NONE, resolved.reason);
    const requestCompany = resolved.companyId;
    if (client && client !== prisma || requestCompany !== companyId) return createApprovalRoutingService({ prisma: client ?? prisma, companyId: requestCompany, eligibleReviewerIds }).resolveReviewerChainByDepartment(requesterId);
    const source = await requesterSource(requesterId);
    const primary = await resolvePrimaryFromSource(requesterId, source);
    const chain = new Set<string>([primary.reviewerId]);
    const seen = new Set<string>();
    let current = source.dept?.status === 'active' ? source.dept : null;
    for (let depth = 0; depth < MAX_UPSTREAM_DEPTH && current && !seen.has(current.id); depth++) {
      seen.add(current.id);
      if (current.status !== 'active') break;
      if (current.headId && current.headId !== requesterId) {
        const head = await findActiveUser(current.headId);
        if (head) chain.add(head.id);
      }
      current = depth + 1 < MAX_UPSTREAM_DEPTH && current.parentId && !seen.has(current.parentId) ? await readDepartment(current.parentId) : null;
    }
    const leaders = await prisma.userRole.findMany({
      where: { ...roleWhere(ADMIN_FALLBACK_ROLE_IDS), userId: { not: requesterId }, user: candidateUserWhere() },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 501,
      select: { userId: true },
    });
    if (leaders.length > 500) {
      throw Object.assign(new Error('公司审批领导候选数量超出安全上限，请联系管理员核对'), { code: 'SERVICE_UNAVAILABLE', statusCode: 503 });
    }
    for (const leader of leaders) chain.add(leader.userId);
    return { ...primary, reviewerIds: [...chain] };
  }

  /** Main contracts use the same organization authority, with D10's qualified self/backup policy. */
  async function resolveOrderMainReviewers(requesterId: string, client?: any): Promise<OrderMainReviewerResolution> {
    const resolved = resolveRoutingCompanyId(opts.companyId);
    if (!resolved.ok) throw noReviewerError(requesterId, DEPT_NONE, resolved.reason);
    const requestCompany = resolved.companyId;
    if (client && client !== prisma || requestCompany !== companyId) return createApprovalRoutingService({ prisma: client ?? prisma, companyId: requestCompany, eligibleReviewerIds }).resolveOrderMainReviewers(requesterId);
    if (!companyId) throw noReviewerError(requesterId, DEPT_NONE, '主单组织审批须绑定当前公司');
    const { dept, departmentSnapshotId } = await requesterSource(requesterId);
    return mainDepartmentReviewers(dept,departmentSnapshotId,requesterId);
  }
  async function resolveRequesterDepartmentSnapshot(requesterId:string,client?:any):Promise<{departmentSnapshotId:string}>{
    const resolved=resolveRoutingCompanyId(opts.companyId);
    if(!resolved.ok)throw noReviewerError(requesterId,DEPT_NONE,resolved.reason);
    const requestCompany=resolved.companyId;
    if(client&&client!==prisma||requestCompany!==companyId)return createApprovalRoutingService({prisma:client??prisma,companyId:requestCompany,eligibleReviewerIds}).resolveRequesterDepartmentSnapshot(requesterId);
    if(!companyId)throw noReviewerError(requesterId,DEPT_NONE,'主单归属须绑定当前公司');
    return{departmentSnapshotId:(await requesterSource(requesterId)).departmentSnapshotId};
  }
  /** Only a server-validated submitted source may call this; an ended requester is not re-routed. */
  async function resolveSubmittedOrderMainReviewers(departmentSnapshotId:string,client?:any):Promise<OrderMainReviewerResolution>{
    const resolved=resolveRoutingCompanyId(opts.companyId);
    if(!resolved.ok)throw noReviewerError('submitted-order',departmentSnapshotId,resolved.reason);
    const requestCompany=resolved.companyId;
    if(client&&client!==prisma||requestCompany!==companyId)return createApprovalRoutingService({prisma:client??prisma,companyId:requestCompany,eligibleReviewerIds}).resolveSubmittedOrderMainReviewers(departmentSnapshotId);
    if(!companyId)throw noReviewerError('submitted-order',departmentSnapshotId,'主单归属须绑定当前公司');
    const dept=departmentSnapshotId===DEPT_NONE?null:await readDepartment(departmentSnapshotId);
    if(!dept&&departmentSnapshotId!==DEPT_NONE)throw noReviewerError('submitted-order',departmentSnapshotId,'提交部门不可核验');
    return mainDepartmentReviewers(dept,departmentSnapshotId,'submitted-order');
  }
  async function mainDepartmentReviewers(dept:Awaited<ReturnType<typeof readDepartment>>,departmentSnapshotId:string,requesterId:string):Promise<OrderMainReviewerResolution>{
    const ids = new Set<string>(), seen = new Set<string>();
    let cursor: string | null = dept?.status === 'active' ? dept.id : null;
    for (let depth = 0; depth < MAX_UPSTREAM_DEPTH && cursor && !seen.has(cursor); depth++) {
      seen.add(cursor);
      const current = await readDepartment(cursor);
      if (!current || current.status !== 'active') break;
      const head = current.headId ? await findActiveUser(current.headId) : null;
      if (head) ids.add(head.id);
      else {
        const managers = await prisma.userRole.findMany({
          where: { departmentId: current.id, ...roleWhere([SYSTEM_ROLE_IDS.SALES_MANAGER]), user: candidateUserWhere() },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 201,
          select: { userId: true },
        });
        if (managers.length > 200) {
          throw Object.assign(new Error('部门审批主管候选数量超出安全上限，请联系管理员核对'), { code: 'SERVICE_UNAVAILABLE', statusCode: 503 });
        }
        for (const manager of managers) ids.add(manager.userId);
      }
      cursor = current.parentId;
    }
    // Company business leaders are real candidates even when a department head can handle the request.
    const leaders = await prisma.userRole.findMany({
      where: { ...roleWhere(ADMIN_FALLBACK_ROLE_IDS), user: candidateUserWhere() },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 501,
      select: { userId: true },
    });
    if (leaders.length > 500) {
      throw Object.assign(new Error('公司主单审批领导候选数量超出安全上限，请联系管理员核对'), { code: 'SERVICE_UNAVAILABLE', statusCode: 503 });
    }
    for (const leader of leaders) ids.add(leader.userId);
    if (!ids.size) throw noReviewerError(requesterId, departmentSnapshotId, '没有符合当前业务资格的部门负责人或公司领导');
    return { reviewerIds: [...ids], departmentSnapshotId };
  }

  /** A7: an ordinary department manager or a delegated reviewer is not the general leader. */
  async function resolveClaimLeader(requesterId: string, client?: any): Promise<ReviewerResolution> {
    const resolved = resolveRoutingCompanyId(opts.companyId);
    if (!resolved.ok) throw noReviewerError(requesterId, DEPT_NONE, resolved.reason);
    const requestCompany = resolved.companyId;
    if (client && client !== prisma || requestCompany !== companyId) return createApprovalRoutingService({ prisma: client ?? prisma, companyId: requestCompany, eligibleReviewerIds }).resolveClaimLeader(requesterId);
    const { dept, departmentSnapshotId } = await requesterSource(requesterId);
    if (dept?.status === 'active' && dept.headId && dept.headId !== requesterId && eligible(dept.headId)) {
      if (companyId) {
        const head = await findActiveUser(dept.headId);
        const roles = head
          ? await prisma.userRole.findMany({
              where: { userId: head.id, departmentId: dept.id, ...roleWhere(CLAIM_LEADER_ROLE_IDS) },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              take: 1,
              select: { userId: true },
            })
          : [];
        if (roles.length) return { reviewerId: head!.id, route: 'CLAIM_GENERAL_LEADER', departmentSnapshotId };
      } else {
        const head = await prisma.userAccount.findFirst({
          where: { id: dept.headId, ...activeUserWhere(), primaryDeptId: dept.id }, select: { id: true },
        });
        const roles = head
          ? await prisma.userRole.findMany({
              where: { userId: head.id, ...roleWhere(CLAIM_LEADER_ROLE_IDS) },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              take: 1,
              select: { userId: true },
            })
          : [];
        if (roles.length) return { reviewerId: head!.id, route: 'CLAIM_GENERAL_LEADER', departmentSnapshotId };
      }
    }
    const CLAIM_LEADER_CAP = 500;
    const rows = await prisma.userRole.findMany({
      where: { ...roleWhere(CLAIM_LEADER_ROLE_IDS), userId: { not: requesterId }, user: candidateUserWhere() },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: CLAIM_LEADER_CAP + 1,
      select: { userId: true },
    });
    const ids = [...new Set(rows.map(row => row.userId))];
    if (rows.length <= CLAIM_LEADER_CAP && ids.length === 1) return { reviewerId: ids[0], route: 'CLAIM_GENERAL_LEADER', departmentSnapshotId };
    throw noReviewerError(requesterId, departmentSnapshotId, '索赔须配置有效 ADMIN 总领导；多位候选时请明确部门领导后重新提交');
  }

  return { resolveReviewerByDepartment, resolveReviewerChainByDepartment, resolveOrderMainReviewers, resolveRequesterDepartmentSnapshot, resolveSubmittedOrderMainReviewers, resolveClaimLeader };
}

export type ApprovalRoutingService = ReturnType<typeof createApprovalRoutingService>;
