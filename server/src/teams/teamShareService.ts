/**
 * teamShareService.ts — DR-042 小组数据共享服务
 *
 * 设计真源：docs/design/03-业务规则/小组与业务数据共享.md（v2）
 *
 * 职责：
 *   1. 用户所在组解析（每请求直查 + 60s 进程内缓存，§5.2——禁止进 JWT claims）
 *   2. 小组维授权引擎（幂等授权 / 软撤销 / 复活 / 改档，§4 §7）
 *   3. 解散组事务（先批量 revoke 再软删组，§9.2）
 *   4. 访问档位解析（department / team-followup / team-read / none，§6.2）
 *
 * 铁律：
 *   - 数据本体组织归属不变（部门链路），本服务仅表达「共享视图」
 *   - 档案本体永远只归属部门可写：共享只有 read / read+followup 两档，无 write 档
 *   - 授权双重门禁（§6.1）：canManageTeam（组长/销售主管/admin）∧ 对实体有行级写权限
 *   - 物理删组被禁止：解散走事务化软删
 */
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { TokenPayload } from '../auth/service';
import { createPermissionService } from '../auth/permissionService';
import { resolveWriteKind, systemRoleCode } from '../_shared/rolePermissionMatrix';
import { currentCompanyId, currentPlatformCompanyContext } from '../auth/requestCompanyContext';
import { resolveAuditActorId } from '../audit/routeAudit';
import { logger } from '../lib/logger';
import { parseOptionalExpectedUpdatedAt } from '../shared/expectedUpdatedAt';
import { businessError } from '../shared/errorCodes';

const TEAM_QUERY_CHUNK_SIZE = 200;
const TEAM_MEMBERSHIP_CAP = 2000;
const TEAM_GRANT_CAP = 5000;
const RELATION_GRANT_CAP = 500;
function authorizationUnavailableError(message = '小组共享授权查询超过系统上限，请稍后重试。') {
  return Object.assign(businessError('AUTHORIZATION_UNAVAILABLE', message), { status: 503 });
}

// ────────────────────────────────────────────────────────────────────
// 类型与常量
// ────────────────────────────────────────────────────────────────────

export const GRANT_ENTITY_TYPES = ['relation'] as const;
export type GrantEntityType = (typeof GRANT_ENTITY_TYPES)[number];
export const GRANT_PERMISSIONS = ['read', 'read+followup'] as const;
export type GrantPermission = (typeof GRANT_PERMISSIONS)[number];

/** 访问档位（v2.1）：owner=归属人/全权 > team-followup > team-read > none */
export type RelationAccessMode = 'owner' | 'team-followup' | 'team-read' | 'none';

export type TeamShareErrorCode =
  | 'UNAUTHORIZED'
  | 'INVALID_INPUT'
  | 'TEAM_NOT_FOUND'
  | 'TEAM_DISSOLVED'
  | 'TEAM_VERSION_CONFLICT'
  | 'COMPANY_INACTIVE'
  | 'ENTITY_NOT_FOUND'
  | 'INVALID_GRANT'
  | 'GRANT_SCOPE_BLOCKED'   // 无该实体行级写权限（T-24）
  | 'SENSITIVE_ENTITY_NOT_SHAREABLE' // v2.2（DR-042 §4.4）：confidential 档案禁止组共享（T-41）
  | 'FORBIDDEN';            // 非组长/主管/admin（T-22/T-23）

export interface TeamShareResult<T = any> {
  ok: boolean;
  data?: T;
  error?: { code: TeamShareErrorCode | 'INTERNAL_ERROR'; message: string };
}

export interface GrantInput {
  entityType: GrantEntityType;
  entityId: string;
  permission: GrantPermission;
}

export interface TeamShareChip {
  grantId: string;
  teamId: string;
  teamName: string;
  permission: GrantPermission;
  grantedBy: string;
  grantedAt: Date;
}

/** 缓存条目：60s TTL（DR-042 §5.2；失效上界即验收线 T-03 的 60s） */
interface UserTeamsCacheEntry {
  teamIds: string[];
  grantedRelationIds: string[];
  expiresAt: number;
}

const CACHE_TTL_MS = 60_000;
const MAX_USER_TEAMS_CACHE_ENTRIES = 5_000;
const userTeamsCache = new Map<string, UserTeamsCacheEntry>();

function setUserTeamsCache(cacheKey: string, entry: UserTeamsCacheEntry, now: number): void {
  if (userTeamsCache.has(cacheKey)) {
    userTeamsCache.delete(cacheKey);
  } else if (userTeamsCache.size >= MAX_USER_TEAMS_CACHE_ENTRIES) {
    for (const [k, v] of userTeamsCache) {
      if (v.expiresAt <= now) userTeamsCache.delete(k);
    }
    while (userTeamsCache.size >= MAX_USER_TEAMS_CACHE_ENTRIES) {
      const oldest = userTeamsCache.keys().next().value;
      if (oldest === undefined) break;
      userTeamsCache.delete(oldest);
    }
  }
  userTeamsCache.set(cacheKey, entry);
}

function effectiveCompanyId(explicitCompanyId?: string | null): string | null | undefined {
  const rawCtx = currentCompanyId();
  if ((typeof rawCtx === 'string' && !rawCtx.trim()) || (typeof explicitCompanyId === 'string' && !explicitCompanyId.trim())) {
    return null;
  }
  const normCtx = typeof rawCtx === 'string' ? rawCtx.trim() : rawCtx;
  const normExp = typeof explicitCompanyId === 'string' ? explicitCompanyId.trim() : explicitCompanyId;
  if (normCtx !== undefined && normExp !== undefined && normCtx !== normExp) {
    return null;
  }
  return normCtx !== undefined ? normCtx : normExp;
}

function userTeamsCacheKey(userId: string, companyId: string | null | undefined = currentCompanyId()): string {
  return `${companyId ?? 'global'}:${userId}`;
}

type DissolveAbortReason = 'TEAM_NOT_FOUND' | 'TEAM_VERSION_CONFLICT' | 'TEAM_DISSOLVED' | 'FORBIDDEN' | 'COMPANY_INACTIVE';

class TeamAlreadyDissolvedError extends Error {
  constructor(
    public readonly reason: DissolveAbortReason = 'TEAM_DISSOLVED',
    public readonly forbiddenMessage?: string,
  ) {
    super(reason === 'FORBIDDEN' ? (forbiddenMessage || '无权解散非本人所属部门的小组。') : reason === 'TEAM_NOT_FOUND' ? 'Team not found' : reason === 'TEAM_VERSION_CONFLICT' ? 'Team version conflict' : 'Team already dissolved');
    this.name = 'TeamAlreadyDissolvedError';
  }
}

/** Invalidate team data scopes after membership or organization changes. */
export function invalidateTeamMembershipCache(companyId?: string | null): void {
  if (companyId === undefined) {
    userTeamsCache.clear();
    return;
  }
  const prefix = `${companyId ?? 'global'}:`;
  for (const key of userTeamsCache.keys()) {
    if (key.startsWith(prefix)) userTeamsCache.delete(key);
  }
}

export const __clearTeamShareCacheForTests = invalidateTeamMembershipCache;

// 可管理小组的角色（§6.1：销售主管/admin/超管；legacy roles 与新 roleIds 双口径）
const MANAGER_LEGACY_ROLES = new Set(['manager', 'owner', 'admin']);
const MANAGER_ROLE_IDS = new Set(['role-sales-manager', 'role-admin', 'role-super-admin']);

function ok<T>(data: T): TeamShareResult<T> { return { ok: true, data }; }
function fail(code: TeamShareErrorCode, message: string): TeamShareResult<never> {
  return { ok: false, error: { code, message } };
}

// ────────────────────────────────────────────────────────────────────
// 服务工厂
// ────────────────────────────────────────────────────────────────────
export function createTeamShareService(prisma: PrismaClient) {
  const permSvc = createPermissionService({ prisma });

  // ══════════════════════════════════════════════════════════════
  // 1. 用户所在组 + 授权实体解析（每请求直查 + 60s 缓存，§5.2）
  // ══════════════════════════════════════════════════════════════

  async function loadUserTeamsUncached(userId: string, explicitCompanyId?: string | null): Promise<{ teamIds: string[]; grantedRelationIds: string[] }> {
    const companyId = effectiveCompanyId(explicitCompanyId);
    // 明确无公司的会话不加载任何公司的小组数据，避免跨公司泄漏。
    if (isUnboundCompanyId(companyId)) return { teamIds: [], grantedRelationIds: [] };
    const cleanCompanyId = typeof companyId === 'string' ? companyId.trim() : undefined;
    const teamScope = cleanCompanyId
      ? { deletedAt: null, status: 'active', department: { companyId: cleanCompanyId } }
      : { deletedAt: null, status: 'active' };
    // 用户所在组：未退组（leftAt null）且组未解散（§5.4 失效优先级）
    const memberships = await prisma.teamMember.findMany({
      where: { userId, leftAt: null, team: teamScope },
      select: { teamId: true },
      orderBy: { id: 'asc' },
      take: TEAM_MEMBERSHIP_CAP + 1,
    });
    if (memberships.length > TEAM_MEMBERSHIP_CAP) {
      throw authorizationUnavailableError('用户所属小组数量超过上限，请稍后重试。');
    }
    const teamIds = memberships.map(m => m.teamId);
    if (teamIds.length === 0) return { teamIds: [], grantedRelationIds: [] };

    // 生效中的 relation 授权（未撤销 + 组未解散），按 200 分批查询并在超限时 fail-closed 503
    const grantedSet = new Set<string>();
    let totalFetched = 0;
    for (let offset = 0; offset < teamIds.length; offset += TEAM_QUERY_CHUNK_SIZE) {
      const teamChunk = teamIds.slice(offset, offset + TEAM_QUERY_CHUNK_SIZE);
      const remaining = TEAM_GRANT_CAP - totalFetched;
      const grants = await prisma.teamDataGrant.findMany({
        where: {
          teamId: { in: teamChunk },
          entityType: 'relation',
          revokedAt: null,
          team: teamScope,
        },
        select: { entityId: true },
        orderBy: { id: 'asc' },
        take: remaining + 1,
      });
      totalFetched += grants.length;
      if (totalFetched > TEAM_GRANT_CAP) {
        throw authorizationUnavailableError('小组数据共享授权数量超过上限，请稍后重试。');
      }
      for (const g of grants) grantedSet.add(g.entityId);
    }
    return { teamIds, grantedRelationIds: Array.from(grantedSet) };
  }

  async function getUserTeams(userId: string, options: { fresh?: boolean; companyId?: string | null } = {}): Promise<{ teamIds: string[]; grantedRelationIds: string[] }> {
    // Mutating consumers must not authorize from the optional read cache.
    // A fresh lookup neither consumes nor refreshes that existing cache contract.
    if (options.fresh) return loadUserTeamsUncached(userId, options.companyId);
    const companyId = effectiveCompanyId(options.companyId);
    if (isUnboundCompanyId(companyId)) return { teamIds: [], grantedRelationIds: [] };
    const cacheKey = userTeamsCacheKey(userId, typeof companyId === 'string' ? companyId.trim() : companyId);
    const now = Date.now();
    const cached = userTeamsCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      // Refresh LRU recency on hit so hot users stay resident under load.
      userTeamsCache.delete(cacheKey);
      userTeamsCache.set(cacheKey, cached);
      return { teamIds: cached.teamIds, grantedRelationIds: cached.grantedRelationIds };
    }
    if (cached) userTeamsCache.delete(cacheKey);
    const fresh = await loadUserTeamsUncached(userId, companyId);
    setUserTeamsCache(cacheKey, { ...fresh, expiresAt: now + CACHE_TTL_MS }, now);
    return fresh;
  }

  /** 用户经小组维可见的 relation id 列表（进 buildScopeWhere 的 IN 子句，§5.1） */
  async function getActiveGrantedRelationIds(userId: string, options: { fresh?: boolean; companyId?: string | null } = {}): Promise<string[]> {
    if (!userId) return [];
    return (await getUserTeams(userId, options)).grantedRelationIds;
  }

  // ══════════════════════════════════════════════════════════════
  // 2. 行级写权限判定（v2.2 DR-042 §4.4 读写分离）
  //    写侧解析 rule.write ?? kind：真全权角色（财务/QC/后勤/admin）= all 放行；
  //    sales（all + write:self）= 跟进人（ownerId ∨ salesRepIds）。
  //    §6.1 不变量：有写权限才可共享；也是 L2 业务层「跟进人」锚的实现。
  // ══════════════════════════════════════════════════════════════

  const isUnboundCompanyId = (cid: string | null | undefined): boolean =>
    cid === null || (typeof cid === 'string' && !cid.trim());

  async function hasRelationWriteAccess(
    actor: TokenPayload,
    relationId: string,
    db: any = prisma,
    options: { companyId?: string | null } = {},
  ): Promise<boolean> {
    if (!actor) return false;
    const effCompanyId = effectiveCompanyId(options.companyId !== undefined ? options.companyId : actor.companyId);
    if (isUnboundCompanyId(effCompanyId)) return false;
    const resolver = await permSvc.getDataScopeResolver(actor, 'relations');
    const writeKind = resolveWriteKind(resolver.rule);
    if (writeKind === 'all') return true;
    const relClient = db && typeof db.relation?.findFirst === 'function' ? db : prisma;
    const rel = await relClient.relation.findFirst({
      where: { id: relationId, deletedAt: null },
      select: { ownerId: true, departmentId: true, salesRepIds: true },
    });
    if (!rel) return false;
    if (writeKind === 'self') {
      // v2.2 跟进人锚（DR-042 §5.1 followedBy）：负责人 ∨ 协作跟进人
      return rel.ownerId === actor.userId
        || (Array.isArray(rel.salesRepIds) && rel.salesRepIds.includes(actor.userId));
    }
    const deptIds = resolver.allowedDepartmentIds || [];
    const userIds = resolver.allowedUserIds || [];
    if (userIds.length > 0 && rel.ownerId && userIds.includes(rel.ownerId)) return true;
    if (userIds.length > 0 && Array.isArray(rel.salesRepIds) && rel.salesRepIds.some((u: string) => userIds.includes(u))) return true;
    if (deptIds.length > 0 && rel.departmentId && deptIds.includes(rel.departmentId)) return true;
    return false;
  }

  /**
   * v2.2 L2 业务读锚（DR-042 §5.1 visibleBiz）：跟进人 ∨ 组共享 ∨ 真全权角色。
   * 消费点：crmRouteV2 子实体读门禁、orderServiceV2 L2 换锚、traceability 全景。
   */
  async function hasBizReadAccess(actor: TokenPayload | null | undefined, relationId: string, options: { fresh?: boolean; companyId?: string | null } = {}): Promise<boolean> {
    if (!actor) return false;
    const companyId = options.companyId !== undefined ? options.companyId : actor.companyId;
    const effCompanyId = effectiveCompanyId(companyId);
    if (isUnboundCompanyId(effCompanyId)) return false;
    if (await hasRelationWriteAccess(actor, relationId, prisma, { companyId })) return true; // 跟进人 ∨ all-scope
    const { grantedRelationIds } = await getUserTeams(actor.userId, { ...options, companyId });
    return grantedRelationIds.includes(relationId);                   // 组共享（read / read+followup 均可读）
  }

  async function loadBoundedRelationIds(where: Record<string, unknown>): Promise<string[]> {
    const PAGE_SIZE = 2000;
    const MAX_PAGES = 5;
    const out: string[] = [];
    const seen = new Set<string>();
    let cursorId: string | undefined;
    let reachedCap = false;
    for (let page = 0; page < MAX_PAGES; page++) {
      const batch = await prisma.relation.findMany({
        where,
        select: { id: true },
        orderBy: { id: 'asc' },
        take: PAGE_SIZE,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
      });
      const rows = Array.isArray(batch) ? batch : [];
      for (const r of rows) {
        if (typeof r?.id === 'string' && r.id && !seen.has(r.id)) {
          seen.add(r.id);
          out.push(r.id);
        }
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
      const overflowProbe = await prisma.relation.findMany({
        where,
        select: { id: true },
        orderBy: { id: 'asc' },
        take: 1,
        cursor: { id: cursorId },
        skip: 1,
      });
      if (Array.isArray(overflowProbe) && overflowProbe.length > 0) {
        throw authorizationUnavailableError('可见往来关系数量超过系统核验上限，请稍后重试。');
      }
    }
    return out;
  }

  /**
   * v2.2 L2 可见客户 ID 集（DR-042 §5.1）：followedBy ∪ teamGranted。
   * 消费点：orderServiceV2 列表/详情的 customerRelationId IN 子句。
   */
  async function resolveVisibleRelationIds(actor: TokenPayload | null | undefined, options: { fresh?: boolean; companyId?: string | null } = {}): Promise<string[]> {
    if (!actor) return [];
    const companyId = options.companyId !== undefined ? options.companyId : actor.companyId;
    const effCompanyId = effectiveCompanyId(companyId);
    if (isUnboundCompanyId(effCompanyId)) return [];
    const ids = new Set<string>(await loadBoundedRelationIds({
      deletedAt: null,
      OR: [{ ownerId: actor.userId }, { salesRepIds: { has: actor.userId } }],
    }));
    for (const id of await getActiveGrantedRelationIds(actor.userId, { ...options, companyId })) ids.add(id);
    return Array.from(ids);
  }

  /**
   * 写侧客户 ID 集：严格排除只读/仅跟进的 TeamDataGrant（档案共享只有 read / read+followup，无写权）。
   * 按 relations 写规则仅放行本人负责/协作跟进客户（self）或所辖部门/成员客户（department）。
   */
  async function resolveWritableRelationIds(actor: TokenPayload | null | undefined, options: { fresh?: boolean; companyId?: string | null } = {}): Promise<string[]> {
    if (!actor) return [];
    const companyId = options.companyId !== undefined ? options.companyId : actor.companyId;
    const effCompanyId = effectiveCompanyId(companyId);
    if (isUnboundCompanyId(effCompanyId)) return [];
    const resolver = await permSvc.getDataScopeResolver(actor, 'relations');
    const writeKind = resolveWriteKind(resolver.rule);
    if (writeKind === 'self') {
      return loadBoundedRelationIds({
        deletedAt: null,
        OR: [{ ownerId: actor.userId }, { salesRepIds: { has: actor.userId } }],
      });
    }
    const userIds = Array.from(new Set([...(resolver.allowedUserIds ?? []), actor.userId]));
    const deptIds = resolver.allowedDepartmentIds ?? [];
    const orClauses: Array<Record<string, unknown>> = [
      { ownerId: { in: userIds } },
      ...userIds.map(uid => ({ salesRepIds: { has: uid } })),
    ];
    if (deptIds.length > 0) orClauses.push({ departmentId: { in: deptIds } });
    return loadBoundedRelationIds({ deletedAt: null, OR: orClauses });
  }

  // ══════════════════════════════════════════════════════════════
  // 3. 组管理资格判定（§6.1：组长 / 销售主管 / admin / 超管）
  // ══════════════════════════════════════════════════════════════

  function hasManagerRole(actor: TokenPayload): boolean {
    if (!actor || (actor as { platformOnly?: boolean }).platformOnly === true) return false;
    if (isAgentPrincipal(actor)) return false;
    if ((actor as { authorizationLoaded?: boolean }).authorizationLoaded === false) return false;
    const companyId = effectiveCompanyId(actor.companyId);
    if (isUnboundCompanyId(companyId)) return false;
    // 自定义管理员/销售主管角色（无内置 roleId 编码）须显式持有管理类权限（admin:users:write 或 relations:admin），
    // 不扩大到普通 hr:write 薪酬/人事专员（DR-042 §6.1）；受 permissionCeiling 与 authorizationLoaded 约束。
    const perms = Array.isArray(actor.permissions) ? actor.permissions : [];
    const ceiling = Array.isArray(actor.permissionCeiling) ? actor.permissionCeiling : null;
    const ceilingAllows = (scope: string) => !ceiling || ceiling.includes(scope) || ceiling.includes('*');
    const allows = (scope: string) => (perms.includes(scope) || perms.includes('*')) && ceilingAllows(scope);
    if (allows('admin:users:write') || allows('relations:admin')) return true;
    // 已加载授权状态或存在显式权限集合时禁止退回 legacy role 兜底，仅未加载授权的历史夹具保留兼容。
    if (actor.authorizationLoaded === true || perms.length > 0) return false;
    if (!ceilingAllows('admin:users:write') && !ceilingAllows('relations:admin')) return false;
    const legacy = (actor.roles || []).some(r => MANAGER_LEGACY_ROLES.has(r as string));
    const rbac = (actor.roleIds || []).some(rid => {
      if (typeof rid !== 'string' || !rid) return false;
      const at = rid.indexOf('@');
      if (at > 0 && companyId && rid.slice(at + 1) !== companyId) return false;
      return MANAGER_ROLE_IDS.has(systemRoleCode(rid));
    });
    return legacy || rbac;
  }

  const MAX_TEAM_GRANT_ITEMS = 200;

  async function isTeamLeader(actor: TokenPayload, teamId: string, db: any = prisma): Promise<boolean> {
    const companyId = effectiveCompanyId(actor.companyId);
    if (isUnboundCompanyId(companyId)) return false;
    const teamScope = companyId
      ? { deletedAt: null, status: 'active', department: { companyId } }
      : { deletedAt: null, status: 'active' };
    const client = db && typeof db.teamMember?.findFirst === 'function' && typeof db.team?.findFirst === 'function' ? db : prisma;
    // TeamMember.role='leader' 为准（headId 类权威字段是 leaderId）；已解散/停用组不再授予组长管理资格
    const leaderMembership = await client.teamMember.findFirst({
      where: { teamId, userId: actor.userId, role: 'leader', leftAt: null, team: teamScope },
      select: { id: true },
    });
    if (leaderMembership) {
      const assignedLeader = await client.team.findFirst({
        where: { id: teamId, ...teamScope },
        select: { leaderId: true },
      });
      if (assignedLeader?.leaderId && assignedLeader.leaderId !== actor.userId) return false;
      return true;
    }
    const team = await client.team.findFirst({
      where: { id: teamId, leaderId: actor.userId, ...teamScope },
      select: { id: true },
    });
    return Boolean(team);
  }

  function isAgentPrincipal(actor: TokenPayload | null | undefined): boolean {
    if (!actor) return false;
    const a = actor as {
      actorKind?: unknown;
      agentSessionId?: unknown;
      agentLease?: unknown;
      agentServiceLease?: unknown;
      agentTaskLease?: unknown;
    };
    return a.actorKind === 'agent' || Boolean(a.agentSessionId || a.agentLease || a.agentServiceLease || a.agentTaskLease);
  }

  /** §6.1 组管理资格：组长（本组）/ 销售主管 / admin / 超管 */
  async function canManageTeam(actor: TokenPayload, teamId: string, db: any = prisma): Promise<boolean> {
    if (!actor || (actor as { platformOnly?: boolean }).platformOnly === true) return false;
    if (isAgentPrincipal(actor)) return false;
    if ((actor as { authorizationLoaded?: boolean }).authorizationLoaded === false) return false;
    if (hasManagerRole(actor)) return true;
    const ceiling = Array.isArray(actor.permissionCeiling) ? actor.permissionCeiling : null;
    if (ceiling && !ceiling.includes('*') && !ceiling.includes('relations:write') && !ceiling.includes('relations:admin') && !ceiling.includes('admin:users:write')) {
      return false;
    }
    return isTeamLeader(actor, teamId, db);
  }

  // ══════════════════════════════════════════════════════════════
  // 4. 授权 / 改档 / 撤销（幂等 + 事务内原子审计，§7 契约细则）
  // ══════════════════════════════════════════════════════════════

  async function audit(dbClient: any, action: string, detail: Record<string, unknown>, ip?: string | null): Promise<void> {
    const resolvedActor = await resolveAuditActorId(dbClient, detail.operatorId ? String(detail.operatorId) : null);
    const nextDetail = resolvedActor.unknownClaim
      ? { ...detail, rawActorId: resolvedActor.unknownClaim, unknownActorClaim: resolvedActor.unknownClaim }
      : detail;
    const rawCompanyId = typeof detail.companyId === 'string' && detail.companyId.trim()
      ? detail.companyId.trim()
      : (typeof currentCompanyId() === 'string' && currentCompanyId()!.trim() ? currentCompanyId()!.trim() : undefined);
    await dbClient.auditLog.create({
      data: {
        id: `alog_${randomUUID()}`,
        actorId: resolvedActor.actorId,
        ...(rawCompanyId ? { companyId: rawCompanyId } : {}),
        action,
        targetType: String(detail.targetType || 'TeamDataGrant'),
        targetId: detail.targetId ? String(detail.targetId) : null,
        detail: nextDetail as any,
        ip: ip || null,
      },
    });
  }

  /**
   * 批量授权（幂等）：重复授权 = 更新 permission；撤销后再授权 = 复活原行。
   * 双重门禁：canManageTeam ∧ 对实体有行级写权限。
   * 事务性：部分失败整批回滚（§7）。
   */
  async function grantEntitiesToTeam(
    actor: TokenPayload | null | undefined,
    teamId: string,
    items: GrantInput[],
    ip?: string | null,
  ): Promise<TeamShareResult<{ granted: number }>> {
    try {
      if (!actor) return fail('UNAUTHORIZED', '共享数据需登录');
      if (!Array.isArray(items) || items.length === 0) return fail('INVALID_GRANT', 'items 不能为空');
      if (items.length > MAX_TEAM_GRANT_ITEMS) return fail('INVALID_GRANT', `单次最多共享 ${MAX_TEAM_GRANT_ITEMS} 条记录`);

      // 校验 items
      for (const item of items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return fail('INVALID_GRANT', '授权项格式无效');
        }
        if (!GRANT_ENTITY_TYPES.includes(item?.entityType)) {
          return fail('INVALID_GRANT', `entityType 仅支持: ${GRANT_ENTITY_TYPES.join(', ')}`);
        }
        if (!item?.entityId?.trim()) return fail('INVALID_GRANT', 'entityId 必填');
        if (!GRANT_PERMISSIONS.includes(item?.permission)) {
          return fail('INVALID_GRANT', `permission 仅支持: ${GRANT_PERMISSIONS.join(' / ')}`);
        }
      }

      // 门禁 1：组管理资格（T-22/T-23）
      if (!(await canManageTeam(actor, teamId))) {
        return fail('FORBIDDEN', '仅组长、销售主管或管理员可管理该组的共享授权');
      }

      // 租户隔离与组状态校验（防跨租户与向已解散/已停用组建授权，T-25）
      const companyId = effectiveCompanyId(actor.companyId);
      if (isUnboundCompanyId(companyId)) return fail('TEAM_NOT_FOUND', '小组不存在');
      const team = companyId
        ? await prisma.team.findFirst({ where: { id: teamId, department: { companyId } }, select: { id: true, deletedAt: true, status: true } })
        : await prisma.team.findUnique({ where: { id: teamId }, select: { id: true, deletedAt: true, status: true } });
      if (!team) return fail('TEAM_NOT_FOUND', '小组不存在');
      if ((team.deletedAt !== null && team.deletedAt !== undefined) || team.status === 'dissolved') {
        return fail('TEAM_DISSOLVED', '小组已解散，无法授权');
      }
      if (team.status !== 'active') {
        return fail('INVALID_GRANT', '小组已停用，无法授权');
      }

      // 门禁 2 + 实体存在性（T-24 / T-14：实体须存在且未软删）
      const uniqueItems: GrantInput[] = [];
      const seen = new Set<string>();
      for (const item of items) {
        const key = `${item.entityType}:${item.entityId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        uniqueItems.push(item);
      }
      for (const item of uniqueItems) {
        const entity = await prisma.relation.findFirst({
          where: { id: item.entityId, deletedAt: null },
          select: { id: true, sensitivity: true },
        });
        if (!entity) return fail('ENTITY_NOT_FOUND', `实体不存在或已删除：${item.entityId}`);
        // v2.2（DR-042 §4.4 T-41）：confidential 档案禁止组共享——防绕过敏感标记；
        // 确需协作走 salesRepIds 加跟进人（写侧身份，审计更强）
        if (entity.sensitivity === 'confidential') {
          return fail('SENSITIVE_ENTITY_NOT_SHAREABLE', `实体 ${item.entityId} 为机密档案（confidential），禁止组共享（DR-042 §4.4）`);
        }
        if (!(await hasRelationWriteAccess(actor, item.entityId))) {
          return fail('GRANT_SCOPE_BLOCKED', `无实体 ${item.entityId} 的行级写权限，不可共享（DR-042 §6.1）`);
        }
      }

      // 事务：先锁公司（Company -> Team -> Relation），复核公司活跃与小组活跃状态，再整批 upsert
      const grantResult = await prisma.$transaction(async (tx) => {
        if (companyId) {
          const isPlatformActor = Boolean(currentPlatformCompanyContext()?.companyId === companyId);
          let lockedCompanyStatus: string | undefined;
          if (typeof (tx as any).$queryRaw === 'function') {
            const companyRows = await (tx as any).$queryRaw`SELECT "id", "status" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
            if (Array.isArray(companyRows) && companyRows.length > 0 && typeof companyRows[0]?.status === 'string') {
              lockedCompanyStatus = companyRows[0].status;
            }
          }
          if (!isPlatformActor) {
            if (lockedCompanyStatus !== undefined) {
              if (lockedCompanyStatus !== 'active') return fail('COMPANY_INACTIVE', '公司已停用或不存在，无法维护小组共享授权');
            } else if (typeof (tx as any).company?.findUnique === 'function') {
              const companyRow = await (tx as any).company.findUnique({ where: { id: companyId }, select: { status: true } });
              if (!companyRow || (companyRow.status !== undefined && companyRow.status !== 'active')) {
                return fail('COMPANY_INACTIVE', '公司已停用或不存在，无法维护小组共享授权');
              }
            }
          }
        }
        if (typeof (tx as any).$queryRaw === 'function') {
          if (companyId) {
            await (tx as any).$queryRaw`SELECT "id" FROM "Team" WHERE "id" = ${teamId} AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${companyId}::uuid) FOR SHARE`;
          } else {
            await (tx as any).$queryRaw`SELECT "id" FROM "Team" WHERE "id" = ${teamId} FOR SHARE`;
          }
          const relationIds = [...new Set(uniqueItems.map(i => i.entityId))].sort();
          if (relationIds.length > 0) {
            await (tx as any).$queryRaw`SELECT "id" FROM "Relation" WHERE "id" = ANY(${relationIds}::text[]) ORDER BY "id" ASC FOR SHARE`;
          }
        }
        const liveTeam = companyId && typeof tx.team?.findFirst === 'function'
          ? await tx.team.findFirst({
              where: { id: teamId, department: { companyId } },
              select: { id: true, deletedAt: true, status: true },
            })
          : typeof tx.team?.findUnique === 'function'
            ? await tx.team.findUnique({ where: { id: teamId }, select: { id: true, deletedAt: true, status: true } })
            : team;
        if (!liveTeam) return fail('TEAM_NOT_FOUND', '小组不存在');
        if ((liveTeam.deletedAt !== null && liveTeam.deletedAt !== undefined) || liveTeam.status === 'dissolved') {
          return fail('TEAM_DISSOLVED', '小组已解散，无法授权');
        }
        if (liveTeam.status !== 'active') {
          return fail('INVALID_GRANT', '小组已停用，无法授权');
        }
        // 持有 Team FOR SHARE 锁后二次复核组管理资格，防并发撤换组长 TOCTOU
        if (typeof (tx as any).teamMember?.findFirst === 'function' && typeof (tx as any).team?.findFirst === 'function') {
          if (!(await canManageTeam(actor, teamId, tx))) {
            return fail('FORBIDDEN', '仅组长、销售主管或管理员可管理该组的共享授权');
          }
        }
        if (typeof tx.relation?.findFirst === 'function') {
          for (const item of uniqueItems) {
            const liveEntity = await tx.relation.findFirst({
              where: { id: item.entityId, deletedAt: null },
              select: { id: true, sensitivity: true },
            });
            if (!liveEntity) return fail('ENTITY_NOT_FOUND', `实体不存在或已删除：${item.entityId}`);
            if (liveEntity.sensitivity === 'confidential') {
              return fail('SENSITIVE_ENTITY_NOT_SHAREABLE', `实体 ${item.entityId} 为机密档案（confidential），禁止组共享（DR-042 §4.4）`);
            }
            // 持有 Relation FOR SHARE 锁后二次复核行级写权限，防并发客户交接/易主 TOCTOU
            if (!(await hasRelationWriteAccess(actor, item.entityId, tx))) {
              return fail('GRANT_SCOPE_BLOCKED', `无实体 ${item.entityId} 的行级写权限，不可共享（DR-042 §6.1）`);
            }
          }
        }
        let count = 0;
        for (const item of uniqueItems) {
          await tx.teamDataGrant.upsert({
            where: {
              teamId_entityType_entityId: {
                teamId,
                entityType: item.entityType,
                entityId: item.entityId,
              },
            },
            update: {
              permission: item.permission,
              revokedAt: null, // 复活语义（T-13）：撤销后再授权 = 复活原行
              revokedBy: null,
              revokeReason: null,
              grantedBy: actor.userId,
              grantedAt: new Date(),
            },
            create: {
              teamId,
              entityType: item.entityType,
              entityId: item.entityId,
              permission: item.permission,
              grantedBy: actor.userId,
            },
          });
          count += 1;
        }
        // 事务内原子写入审计（fail-closed：审计失败整批回滚，绝不无留痕授权）
        for (const item of uniqueItems) {
          await audit(tx, 'team_grant_create', {
            operatorId: actor.userId, teamId, entityType: item.entityType,
            entityId: item.entityId, permission: item.permission,
            ...(companyId ? { companyId } : {}),
          }, ip);
        }
        return ok({ granted: count });
      });
      if (!grantResult.ok) return grantResult;
      const granted = grantResult.data?.granted ?? 0;

      // 仅事务提交成功后失效本进程共享缓存，避免回滚时误清或遗留脏缓存
      invalidateTeamMembershipCache(companyId ?? null);

      logger.info('[TeamShare] granted', { teamId, count: granted, by: actor.userId });
      return ok({ granted });
    } catch (e: any) {
      logger.error('[TeamShare] grant failed', { teamId, error: e?.message });
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: '共享授权失败，请稍后重试' } };
    }
  }

  /** 撤销授权（软撤销 + 审计，T-08/T-10） */
  async function revokeGrant(
    actor: TokenPayload | null | undefined,
    teamId: string,
    entityType: GrantEntityType,
    entityId: string,
    reason: string,
    ip?: string | null,
  ): Promise<TeamShareResult<{ revoked: boolean }>> {
    try {
      if (!actor) return fail('UNAUTHORIZED', '撤销共享需登录');
      if (typeof teamId !== 'string' || !teamId.trim() || !GRANT_ENTITY_TYPES.includes(entityType) || typeof entityId !== 'string' || !entityId.trim()) {
        return fail('INVALID_GRANT', '撤销共享参数无效');
      }
      if (typeof reason !== 'string' || !reason.trim()) return fail('INVALID_GRANT', 'reason 必填（审计留痕）');

      if (!(await canManageTeam(actor, teamId))) {
        return fail('FORBIDDEN', '仅组长、销售主管或管理员可撤销该组的共享授权');
      }

      const companyId = effectiveCompanyId(actor.companyId);
      if (isUnboundCompanyId(companyId)) return fail('TEAM_NOT_FOUND', '小组不存在');
      const runRevoke = async (tx: any): Promise<TeamShareResult<{ revoked: boolean }>> => {
        if (companyId) {
          const isPlatformActor = Boolean(currentPlatformCompanyContext()?.companyId === companyId);
          let lockedCompanyStatus: string | undefined;
          if (typeof tx.$queryRaw === 'function') {
            const companyRows = await tx.$queryRaw`SELECT "id", "status" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
            if (Array.isArray(companyRows) && companyRows.length > 0 && typeof companyRows[0]?.status === 'string') {
              lockedCompanyStatus = companyRows[0].status;
            }
          }
          if (!isPlatformActor) {
            if (lockedCompanyStatus !== undefined) {
              if (lockedCompanyStatus !== 'active') return fail('COMPANY_INACTIVE', '公司已停用或不存在，无法撤销小组共享授权');
            } else if (typeof tx.company?.findUnique === 'function') {
              const companyRow = await tx.company.findUnique({ where: { id: companyId }, select: { status: true } });
              if (!companyRow || (companyRow.status !== undefined && companyRow.status !== 'active')) {
                return fail('COMPANY_INACTIVE', '公司已停用或不存在，无法撤销小组共享授权');
              }
            }
          }
        }
        if (typeof tx.$queryRaw === 'function') {
          if (companyId) {
            await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "id" = ${teamId} AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${companyId}::uuid) FOR SHARE`;
          } else {
            await tx.$queryRaw`SELECT "id" FROM "Team" WHERE "id" = ${teamId} FOR SHARE`;
          }
        }
        const liveTeam = companyId && typeof tx.team?.findFirst === 'function'
          ? await tx.team.findFirst({
              where: { id: teamId, department: { companyId } },
              select: { id: true, deletedAt: true, status: true },
            })
          : !companyId && typeof tx.team?.findUnique === 'function'
            ? await tx.team.findUnique({
                where: { id: teamId },
                select: { id: true, deletedAt: true, status: true },
              })
            : undefined;
        if (liveTeam !== undefined) {
          if (!liveTeam) return fail('TEAM_NOT_FOUND', '小组不存在');
          if ((liveTeam.deletedAt !== null && liveTeam.deletedAt !== undefined) || liveTeam.status === 'dissolved') {
            return fail('TEAM_DISSOLVED', '小组已解散，无法撤销共享授权');
          }
          if (liveTeam.status !== 'active') {
            return fail('INVALID_GRANT', '小组已停用，无法撤销共享授权');
          }
        }
        // 持有 Team FOR SHARE 锁后二次复核组管理资格，防并发撤换组长 TOCTOU
        if (typeof tx.teamMember?.findFirst === 'function' && typeof tx.team?.findFirst === 'function') {
          if (!(await canManageTeam(actor, teamId, tx))) {
            return fail('FORBIDDEN', '仅组长、销售主管或管理员可撤销该组的共享授权');
          }
        }
        const existing = await tx.teamDataGrant.findUnique({
          where: { teamId_entityType_entityId: { teamId, entityType, entityId } },
        });
        if (!existing) return fail('ENTITY_NOT_FOUND', '授权记录不存在');
        if (existing.revokedAt) return ok({ revoked: false }); // 幂等：已撤销直接成功
        if (typeof tx.teamDataGrant?.updateMany === 'function') {
          const changed = await tx.teamDataGrant.updateMany({
            where: { id: existing.id, revokedAt: null },
            data: { revokedAt: new Date(), revokedBy: actor.userId, revokeReason: reason.trim() },
          });
          if (changed.count === 0) return ok({ revoked: false });
        } else {
          await tx.teamDataGrant.update({
            where: { id: existing.id },
            data: { revokedAt: new Date(), revokedBy: actor.userId, revokeReason: reason.trim() },
          });
        }
        await audit(tx, 'team_grant_revoke', {
          operatorId: actor.userId, teamId, entityType, entityId, reason: reason.trim(),
          ...(companyId ? { companyId } : {}),
        }, ip);
        return ok({ revoked: true });
      };
      const revokeResult = typeof prisma.$transaction === 'function'
        ? await prisma.$transaction(tx => runRevoke(tx))
        : await runRevoke(prisma);
      if (!revokeResult.ok) return revokeResult;
      if (!revokeResult.data?.revoked) return revokeResult;
      invalidateTeamMembershipCache(companyId ?? null);

      logger.info('[TeamShare] revoked', { teamId, entityId, by: actor.userId });
      return ok({ revoked: true });
    } catch (e: any) {
      logger.error('[TeamShare] revoke failed', { teamId, entityId, error: e?.message });
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: '撤销共享授权失败，请稍后重试' } };
    }
  }

  // ══════════════════════════════════════════════════════════════
  // 5. 解散组事务（§9.2：批量 revoke → 软删组 → 审计，一事务）
  // ══════════════════════════════════════════════════════════════

  async function dissolveTeam(
    actor: TokenPayload | null | undefined,
    teamId: string,
    ip?: string | null,
    expectedUpdatedAt?: unknown,
    authorizeInTx?: (tx: any, teamId: string) => Promise<{ ok: true; allowedDepartmentIds?: string[] } | { ok: false; code: string; message: string }>,
  ): Promise<TeamShareResult<{ dissolved: boolean; revokedGrants: number }>> {
    try {
      if (!actor) return fail('UNAUTHORIZED', '解散小组需登录');
      if (isAgentPrincipal(actor)) return fail('FORBIDDEN', 'Agent 凭据不可解散小组');
      if (!hasManagerRole(actor)) return fail('FORBIDDEN', '仅销售主管或管理员可解散小组（DR-042 §6.1）');

      const parsedVersion = parseOptionalExpectedUpdatedAt(expectedUpdatedAt);
      if (!parsedVersion.ok) return fail('INVALID_INPUT', 'expectedUpdatedAt 格式不正确。');
      const expectedDate = parsedVersion.date;

      const companyId = effectiveCompanyId(actor.companyId);
      if (isUnboundCompanyId(companyId)) return fail('TEAM_NOT_FOUND', '小组不存在');
      const team = companyId
        ? await prisma.team.findFirst({
            where: { id: teamId, department: { companyId } },
            select: { id: true, deletedAt: true, updatedAt: true, department: { select: { companyId: true } } },
          })
        : await prisma.team.findUnique({
            where: { id: teamId },
            select: { id: true, deletedAt: true, updatedAt: true, department: { select: { companyId: true } } },
          });
      if (!team) return fail('TEAM_NOT_FOUND', '小组不存在');
      if (team.deletedAt !== null && team.deletedAt !== undefined) {
        return fail('TEAM_DISSOLVED', '小组已解散（幂等保护，T-05）');
      }
      if (expectedDate !== undefined) {
        if (!(team.updatedAt instanceof Date) || !Number.isFinite(team.updatedAt.getTime()) || team.updatedAt.getTime() !== expectedDate.getTime()) {
          return fail('TEAM_VERSION_CONFLICT', '小组资料已更新，请重新打开后核对。');
        }
      }
      const auditCompanyId = companyId ?? (team as any).department?.companyId ?? null;

      const { revokedGrants } = await prisma.$transaction(async (tx) => {
        if (auditCompanyId) {
          const isPlatformActor = Boolean(currentPlatformCompanyContext()?.companyId === auditCompanyId);
          let lockedCompanyStatus: string | undefined;
          if (typeof (tx as any).$queryRaw === 'function') {
            const companyRows = await (tx as any).$queryRaw`SELECT "id", "status" FROM "Company" WHERE "id" = ${auditCompanyId}::uuid FOR NO KEY UPDATE`;
            if (Array.isArray(companyRows) && companyRows.length > 0 && typeof companyRows[0]?.status === 'string') {
              lockedCompanyStatus = companyRows[0].status;
            }
          }
          if (!isPlatformActor) {
            if (lockedCompanyStatus !== undefined) {
              if (lockedCompanyStatus !== 'active') {
                throw new TeamAlreadyDissolvedError('COMPANY_INACTIVE', '公司已停用或不存在，无法解散小组。');
              }
            } else if (typeof (tx as any).company?.findUnique === 'function') {
              const companyRow = await (tx as any).company.findUnique({ where: { id: auditCompanyId }, select: { status: true } });
              if (!companyRow || (companyRow.status !== undefined && companyRow.status !== 'active')) {
                throw new TeamAlreadyDissolvedError('COMPANY_INACTIVE', '公司已停用或不存在，无法解散小组。');
              }
            }
          }
        }
        let allowedDepartmentIds: string[] | undefined;
        if (authorizeInTx) {
          const authz = await authorizeInTx(tx, teamId);
          if (!authz.ok) {
            throw new TeamAlreadyDissolvedError('FORBIDDEN', authz.message);
          }
          allowedDepartmentIds = authz.allowedDepartmentIds;
        }
        // 1. 原子软删组（防并发重复解散 TOCTOU；带 expectedUpdatedAt 时校验版本；带部门范围时原子约束 departmentId）
        const deleted = await tx.team.updateMany({
          where: {
            id: teamId,
            deletedAt: null,
            ...(companyId ? { department: { companyId } } : {}),
            ...(allowedDepartmentIds ? { departmentId: { in: allowedDepartmentIds } } : {}),
            ...(expectedDate ? { updatedAt: expectedDate } : {}),
          },
          data: { deletedAt: BigInt(Date.now()), status: 'dissolved' },
        });
        if (deleted.count !== 1) {
          if (expectedDate || allowedDepartmentIds) {
            const latest = companyId
              ? await tx.team.findFirst({ where: { id: teamId, department: { companyId } }, select: { id: true, deletedAt: true, departmentId: true } })
              : await tx.team.findUnique({ where: { id: teamId }, select: { id: true, deletedAt: true, departmentId: true } });
            if (!latest) throw new TeamAlreadyDissolvedError('TEAM_NOT_FOUND');
            if (allowedDepartmentIds && (!latest.departmentId || !allowedDepartmentIds.includes(latest.departmentId))) {
              throw new TeamAlreadyDissolvedError('FORBIDDEN', '无权解散非本人所属部门的小组。');
            }
            if (expectedDate && (latest.deletedAt === null || latest.deletedAt === undefined)) {
              throw new TeamAlreadyDissolvedError('TEAM_VERSION_CONFLICT');
            }
          }
          throw new TeamAlreadyDissolvedError();
        }
        // 2. 批量撤销生效中的授权（reason 固定 team dissolved，审计可追溯）
        const revoked = await tx.teamDataGrant.updateMany({
          where: { teamId, revokedAt: null },
          data: { revokedAt: new Date(), revokedBy: actor.userId, revokeReason: 'team dissolved' },
        });
        // 3. 同事务写入 fail-closed 审计（审计写入失败则整事务回滚，避免无留痕解散；已删/未知用户自动降级至 system 防 P2003 外键崩溃）
        const resolvedActor = await resolveAuditActorId(tx, actor.userId);
        await tx.auditLog.create({
          data: {
            id: `alog_${randomUUID()}`,
            actorId: resolvedActor.actorId,
            action: 'team_dissolve',
            targetType: 'Team',
            targetId: teamId,
            companyId: auditCompanyId,
            detail: {
              operatorId: actor.userId,
              ...(resolvedActor.unknownClaim
                ? { rawActorId: resolvedActor.unknownClaim, unknownActorClaim: resolvedActor.unknownClaim }
                : {}),
              teamId,
              revokedGrants: revoked.count,
            } as any,
            ip: ip || null,
          },
        });
        return { revokedGrants: revoked.count };
      });

      userTeamsCache.clear(); // 组解散影响全体组员缓存

      logger.info('[TeamShare] team dissolved', { teamId, revokedGrants, by: actor.userId });
      return ok({ dissolved: true, revokedGrants });
    } catch (e: any) {
      if (e instanceof TeamAlreadyDissolvedError) {
        if (e.reason === 'COMPANY_INACTIVE') return fail('COMPANY_INACTIVE', e.forbiddenMessage || '公司已停用或不存在，无法解散小组。');
        if (e.reason === 'FORBIDDEN') return fail('FORBIDDEN', e.forbiddenMessage || '无权解散非本人所属部门的小组。');
        if (e.reason === 'TEAM_NOT_FOUND') return fail('TEAM_NOT_FOUND', '小组不存在');
        if (e.reason === 'TEAM_VERSION_CONFLICT') return fail('TEAM_VERSION_CONFLICT', '小组资料已更新，请重新打开后核对。');
        return fail('TEAM_DISSOLVED', '小组已解散（幂等保护，T-05）');
      }
      logger.error('[TeamShare] dissolve failed', { teamId, error: e?.message });
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: '解散小组失败，请稍后重试' } };
    }
  }

  // ══════════════════════════════════════════════════════════════
  // 6. 查询：组授权列表（审计视图）/ 实体共享 chips / 访问档位
  // ══════════════════════════════════════════════════════════════

  /** 组内授权列表（含已撤销，审计视图，§7） */
  async function listTeamGrants(
    teamId: string,
    activeOnly = false,
    options: { companyId?: string | null; limit?: number } = {},
  ) {
    const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const resolvedCompanyId = effectiveCompanyId(safeOptions.companyId);
    if (resolvedCompanyId === null) return [];
    const rawLimit = safeOptions.limit ?? 100;
    const take = Number.isFinite(rawLimit) ? Math.max(1, Math.min(Math.trunc(rawLimit), 500)) : 100;
    return prisma.teamDataGrant.findMany({
      where: {
        teamId,
        ...(activeOnly ? { revokedAt: null } : {}),
        ...(resolvedCompanyId ? { team: { department: { companyId: resolvedCompanyId } } } : {}),
      },
      orderBy: [{ grantedAt: 'desc' }, { id: 'desc' }],
      take,
    });
  }

  /** 实体被共享给的组（详情页 chips，§8.3；权限=该数据可见者） */
  async function getEntityTeamShares(entityType: GrantEntityType, entityId: string): Promise<TeamShareChip[]> {
    const companyId = currentCompanyId();
    if (isUnboundCompanyId(companyId)) return [];
    const cleanCompanyId = typeof companyId === 'string' ? companyId.trim() : undefined;
    const grants = await prisma.teamDataGrant.findMany({
      where: {
        entityType,
        entityId,
        revokedAt: null,
        team: { deletedAt: null, status: 'active', ...(cleanCompanyId ? { department: { companyId: cleanCompanyId } } : {}) },
      },
      include: { team: { select: { id: true, name: true } } },
      orderBy: [{ grantedAt: 'desc' }, { id: 'asc' }],
      take: TEAM_MEMBERSHIP_CAP + 1,
    });
    if (grants.length > TEAM_MEMBERSHIP_CAP) {
      throw authorizationUnavailableError('实体小组共享记录超过系统核验上限，请稍后重试。');
    }
    return grants.map(g => ({
      grantId: g.id,
      teamId: g.teamId,
      teamName: (g as any).team?.name || g.teamId,
      permission: g.permission as GrantPermission,
      grantedBy: g.grantedBy,
      grantedAt: g.grantedAt,
    }));
  }

  /**
   * 列表徽章批量查询（§8.2）：entityIds × 用户所在组的生效授权。
   * 返回 Map<entityId, TeamShareChip[]>——空数组=非组共享来源（部门维/本人）。
   */
  async function getMyTeamSharesForEntities(
    userId: string,
    entityType: GrantEntityType,
    entityIds: string[],
  ): Promise<Map<string, TeamShareChip[]>> {
    const result = new Map<string, TeamShareChip[]>();
    const effCompanyId = effectiveCompanyId();
    if (!userId || entityIds.length === 0 || isUnboundCompanyId(effCompanyId)) return result;
    const cleanEffCompanyId = typeof effCompanyId === 'string' ? effCompanyId.trim() : undefined;
    const uniqueEntityIds = [...new Set(entityIds.filter(id => typeof id === 'string' && id.length > 0))];
    if (uniqueEntityIds.length === 0) return result;
    const { teamIds } = await getUserTeams(userId);
    if (teamIds.length === 0) return result;
    const teamScope = cleanEffCompanyId
      ? { deletedAt: null, status: 'active', department: { companyId: cleanEffCompanyId } }
      : { deletedAt: null, status: 'active' };
    const CHUNK_SIZE = TEAM_QUERY_CHUNK_SIZE;
    let totalGrants = 0;
    for (let offset = 0; offset < uniqueEntityIds.length; offset += CHUNK_SIZE) {
      const chunk = uniqueEntityIds.slice(offset, offset + CHUNK_SIZE);
      for (let tOffset = 0; tOffset < teamIds.length; tOffset += TEAM_QUERY_CHUNK_SIZE) {
        const teamChunk = teamIds.slice(tOffset, tOffset + TEAM_QUERY_CHUNK_SIZE);
        const remaining = TEAM_GRANT_CAP - totalGrants;
        const grants = await prisma.teamDataGrant.findMany({
          where: {
            entityType,
            entityId: { in: chunk },
            teamId: { in: teamChunk },
            revokedAt: null,
            team: teamScope,
          },
          include: { team: { select: { id: true, name: true } } },
          orderBy: [{ grantedAt: 'desc' }, { id: 'asc' }],
          take: remaining + 1,
        });
        totalGrants += grants.length;
        if (totalGrants > TEAM_GRANT_CAP) {
          throw authorizationUnavailableError('实体小组共享查询超过上限，请缩小查询范围。');
        }
        for (const g of grants) {
          const list = result.get(g.entityId) || [];
          list.push({
            grantId: g.id,
            teamId: g.teamId,
            teamName: (g as any).team?.name || g.teamId,
            permission: g.permission as GrantPermission,
            grantedBy: g.grantedBy,
            grantedAt: g.grantedAt,
          });
          result.set(g.entityId, list);
        }
      }
    }
    for (const list of result.values()) {
      if (list.length > 1) {
        list.sort((a, b) => {
          const tb = b.grantedAt ? new Date(b.grantedAt).getTime() : 0;
          const ta = a.grantedAt ? new Date(a.grantedAt).getTime() : 0;
          if (tb !== ta) return tb - ta;
          return a.grantId.localeCompare(b.grantId);
        });
      }
    }
    return result;
  }

  /**
   * 访问档位解析（§6.2，供跟进门禁与前端渲染）：
   *   department（归属部门/写范围可见，全权）> team-followup > team-read > none
   */
  async function resolveRelationAccess(
    actor: TokenPayload | null | undefined,
    relationId: string,
    options: { fresh?: boolean; companyId?: string | null } = {},
  ): Promise<RelationAccessMode> {
    if (!actor) return 'none';
    const companyId = options.companyId !== undefined ? options.companyId : actor.companyId;
    const effCompanyId = effectiveCompanyId(companyId);
    if (isUnboundCompanyId(effCompanyId)) return 'none';
    const cleanEffCompanyId = typeof effCompanyId === 'string' ? effCompanyId.trim() : undefined;
    if (await hasRelationWriteAccess(actor, relationId, prisma, { companyId })) return 'owner';
    const teams = await getUserTeams(actor.userId, { ...options, companyId });
    if (!teams.grantedRelationIds.includes(relationId)) return 'none';
    const teamScope = cleanEffCompanyId
      ? { deletedAt: null, status: 'active', department: { companyId: cleanEffCompanyId } }
      : { deletedAt: null, status: 'active' };
    let totalFetched = 0;
    let hasRead = false;
    for (let offset = 0; offset < teams.teamIds.length; offset += TEAM_QUERY_CHUNK_SIZE) {
      const teamChunk = teams.teamIds.slice(offset, offset + TEAM_QUERY_CHUNK_SIZE);
      const remaining = RELATION_GRANT_CAP - totalFetched;
      const grants = await prisma.teamDataGrant.findMany({
        where: {
          entityId: relationId,
          entityType: 'relation',
          revokedAt: null,
          team: teamScope,
          teamId: { in: teamChunk },
        },
        select: { permission: true },
        orderBy: { id: 'asc' },
        take: remaining + 1,
      });
      totalFetched += grants.length;
      if (totalFetched > RELATION_GRANT_CAP) {
        throw authorizationUnavailableError('该客户档案的小组共享记录超过上限，请稍后重试。');
      }
      if (grants.some(g => g.permission === 'read+followup')) return 'team-followup';
      if (grants.length > 0) hasRead = true;
    }
    return hasRead ? 'team-read' : 'none';
  }

  return {
    getActiveGrantedRelationIds,
    hasRelationWriteAccess,
    hasBizReadAccess,        // v2.2 L2 业务读锚（visibleBiz）
    resolveVisibleRelationIds,
    resolveWritableRelationIds, // v2.2 L2 可见客户 ID 集（followedBy ∪ teamGranted）
    canManageTeam,
    grantEntitiesToTeam,
    revokeGrant,
    dissolveTeam,
    listTeamGrants,
    getEntityTeamShares,
    getMyTeamSharesForEntities,
    resolveRelationAccess,
  };
}

// ────────────────────────────────────────────────────────────────────
// 单例
// ────────────────────────────────────────────────────────────────────
let _defaultService: ReturnType<typeof createTeamShareService> | null = null;
export function getTeamShareService(prisma: PrismaClient): ReturnType<typeof createTeamShareService> {
  if (!_defaultService) _defaultService = createTeamShareService(prisma);
  return _defaultService;
}
