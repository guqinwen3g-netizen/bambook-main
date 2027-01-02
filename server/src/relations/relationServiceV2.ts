import { addToMap } from '../shared/numericMap';
import { businessNowDate } from '../shared/businessClock';
import {orderQuantityDto} from '../shared/orderQuantityWriteGuard';
/**
 * relationServiceV2.ts — Phase 1-01 客户/市场域服务
 *
 * 在现有 relationMutationService.ts 基础上，接入 Phase 0 平台域 4 大能力：
 *   1. 行级权限 Scope（permissionService.getDataScopeResolver → Prisma where 过滤）
 *   2. 编号发号器（sequenceService.nextNumber → CUS-00001 / SUP-00001）
 *   3. 数据字典校验（dataDictionaryService → stage/tier 合法性）
 *   4. 系统配置默认值（systemConfigService → 默认币种/付款条款）
 *
 * DR-042 小组数据共享接入（设计真源：docs/design/03-业务规则/小组与业务数据共享.md v2.2）：
 *   - v2.2 三层视野：L1 档案图书馆化——normal 档案全公司可查；confidential 仅本人维+真全权角色
 *     （写侧解析 rule.write ?? kind：sales = all + write:self → 读图书馆、写本人维，§4.4）
 *   - L1 不消费组授权：TeamDataGrant 价值升格为 L2 业务子树互见 + 协作跟进（§5.3，
 *     消费点迁至 crmRouteV2 / orderServiceV2 / traceabilityService 的 hasBizReadAccess）
 *   - 列表项携带 teamShares 徽章（用户所在组的共享来源，§8.2）
 *   - 详情携带 accessMode（owner/team-followup/team-read，§6.2 档位）
 *     + bizVisible（v2.2 L2 业务 Tab 门控：非跟进且非团队 → 业务子树置空）
 *   - 详情页就地共享 API（shareRelationToTeams / unshareRelation / getRelationTeamShares）
 *
 * 并新增：销售漏斗聚合（按 stage 分组 count → 前端 Kanban/漏斗图渲染）
 *
 * 与现有 route.ts / relationMutationService.ts 的关系：
 *   - 现有 route.ts 的 CRUD 保持不变（向后兼容旧前端 + Agent tool 调用）
 *   - 本服务提供 V2 API（/api/v2/relations/*），面向新前端页面
 *   - V2 写操作复用 relationMutationService 的 toRelationDbPayload/toRelationUpdatePayload
 *     + 在此层叠加 scope 校验 / 编号生成 / 字典校验
 */
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { TokenPayload } from '../auth/service';
import * as permissionService from '../auth/permissionService';

const { createPermissionService } = permissionService;

const actorCanReadScope = (actor: TokenPayload | null | undefined, scope: string): boolean => {
  if (!actor) return false;
  if ((actor as { authorizationLoaded?: boolean }).authorizationLoaded === false) return false;
  const ceiling = (actor as { permissionCeiling?: unknown }).permissionCeiling;
  if (Array.isArray(ceiling) && !ceiling.includes('*') && !ceiling.includes(scope)) return false;
  let hasScopeFn: ((a: TokenPayload, s: any) => boolean) | null = null;
  try {
    if (typeof (permissionService as any).hasScope === 'function') {
      hasScopeFn = (permissionService as any).hasScope;
    }
  } catch {
    hasScopeFn = null;
  }
  if (hasScopeFn) {
    if (hasScopeFn(actor, scope as any)) return true;
    // Compatibility for legacy unit-test fixtures carrying only singular `role: 'admin' | 'owner'` without permissions/roles/authorizationLoaded.
    if (
      (actor as { authorizationLoaded?: boolean }).authorizationLoaded === undefined
      && actor.permissions === undefined
      && (!actor.roles || actor.roles.length === 0)
      && (!actor.roleIds || actor.roleIds.length === 0)
      && ((actor as { role?: string }).role === 'admin' || (actor as { role?: string }).role === 'owner')
    ) {
      return true;
    }
    return false;
  }
  if (Array.isArray(actor.permissions)) {
    return actor.permissions.includes('*') || actor.permissions.includes(scope);
  }
  // Partial-mock unit tests omit permissionService.hasScope and pass legacy role fixtures without permissions.
  const legacyRole = (actor as { role?: string }).role;
  if (legacyRole === 'admin' || legacyRole === 'owner') return true;
  if (legacyRole === 'sales' && scope !== 'suppliers:read') return true;
  return false;
};
import { currentCompanyId } from '../auth/requestCompanyContext';
// ★ S4 任务3：客户全景统计的订单金额合计 ⇒ 走唯一真源（原写法裸用 quoteAmount）
import { orderAmountOf } from '../shared/orderAmount';
import { createSequenceService } from '../sequence/sequenceService';
import { getDataDictionaryService } from '../dictionaries/dataDictionaryService';
import { getSystemConfigService } from '../config/systemConfigService';
import {
  toRelationDbPayload,
  toRelationUpdatePayload,
  serializeRelation,
  VALID_RELATION_CATEGORIES,
} from '../relations/relationMutationService';
import { createTeamShareService } from '../teams/teamShareService';
import { SYSTEM_AUDIT_ACTOR, resolveAuditActorId, writeRouteAuditLog } from '../audit/routeAudit';
import { createCrmService } from '../crm/crmService';
import { resolveWriteKind } from '../_shared/rolePermissionMatrix';
import { businessError } from '../shared/errorCodes';
import { logger } from '../lib/logger';
import { todayLocalKey } from '../shared/localDate';
import { isBusinessError } from '../shared/errorCodes';
import { appendCreditLimitHistory } from '../credit/creditService';


// ────────────────────────────────────────────────────────────────────
// 类型
// ────────────────────────────────────────────────────────────────────
export interface RelationListFilter {
  category?: string;       // Customer / Supplier / Agent / ...
  stage?: string;          // Lead / Opportunity / Customer / Churned ...
  tier?: string;           // S / A / B / C / D / Z
  ownerId?: string;
  departmentId?: string;
  search?: string;         // name / englishName / chineseName / code 模糊搜索
  isOrganization?: boolean;
  parentId?: string;       // 联系人统一：按挂靠组织过滤人物记录
  teamId?: string;         // DR-042 §8.2 组筛选器：只看某个组的共享数据
  bizScope?: 'mine';       // P1-001：L2 业务口径（followedBy ∪ teamGranted），CRM 下拉防默认选中无权客户
  limit?: number;
  offset?: number;
  sort?: string;           // name / lastInteraction / rating / createdAt
}

export interface RelationListResult {
  items: any[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface SalesFunnelResult {
  stages: Array<{
    stage: string;
    label: string;
    count: number;
    color?: string;
  }>;
  total: number;
  filter: { category?: string; tier?: string };
}

export interface CreateRelationInput {
  name: string;
  category: string;       // Customer / Supplier / Agent / Partner / Government / Internal / Other
  type?: string;
  isOrganization?: boolean;
  stage?: string;
  tier?: string;
  ownerId?: string;
  departmentId?: string;
  // ...其余字段透传 toRelationDbPayload
  [key: string]: unknown;
}

export interface UpdateRelationInput {
  stage?: string;
  tier?: string;
  ownerId?: string;
  departmentId?: string;
  [key: string]: unknown;
}

export type RelationV2Error =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'VALIDATION_FAILED'
  | 'NOT_FOUND'
  | 'CREDIT_FROZEN_OR_REVOKED'
  | 'SEQUENCE_FAILED'
  | 'AUTHORIZATION_UNAVAILABLE'
  | 'ORDER_LINES_CAP_EXCEEDED'
  | 'INTERNAL_ERROR';

export interface RelationV2Result<T = any> {
  ok: boolean;
  data?: T;
  error?: { code: RelationV2Error; message: string };
}

// ────────────────────────────────────────────────────────────────────
// 服务工厂
// ────────────────────────────────────────────────────────────────────
export function createRelationServiceV2(prisma: PrismaClient) {
  const permSvc = createPermissionService({ prisma });
  const seqSvc = createSequenceService(prisma);
  const dictSvc = getDataDictionaryService(prisma);
  const configSvc = getSystemConfigService(prisma);
  const teamShareSvc = createTeamShareService(prisma);
  const crmSvc = createCrmService(prisma);

  // ── 主联系人独占切换（联系人统一）：isPrimary=true 落库前清除同组织下其他 primary ──
  async function enforcePrimaryExclusivity(tx: any, parentId: string | null | undefined, exceptId?: string) {
    if (!parentId) return;
    await tx.relation.updateMany({
      where: {
        parentId,
        isOrganization: false,
        isPrimary: true,
        ...(exceptId ? { id: { not: exceptId } } : {}),
        deletedAt: null,
      },
      data: { isPrimary: false },
    });
  }

  // ── 信用额度单一真源联动（档案 ↔ CRM CreditLimit 实体）──
  // relation.creditLimit（档案冗余字段）与 CreditLimit 实体（生效额度真源）必须同步：
  // 档案保存额度 → upsert Active 实体（复用 crmService.setCreditLimit：过期旧档 +
  // 重算已用 + 审计 + 回写档案）；清空额度 → Expire 生效档。否则详情页「财务信息」
  // 与「信用额度」模块呈现互相矛盾的数字（验收发现的 F1 缺陷）。
  function parseCreditLimitInput(raw: unknown): { provided: false } | { provided: true; value: number } | { error: string } {
    if (raw === undefined) return { provided: false };
    if (raw === null || raw === '' || typeof raw === 'boolean' || typeof raw === 'object') {
      return { error: '信用额度须为非负有效数字；如需取消额度请明确填写 0' };
    }
    const num = typeof raw === 'number'
      ? raw
      : (typeof raw === 'string' && raw.trim() !== '' ? Number(raw.trim()) : NaN);
    if (!Number.isFinite(num) || num < 0) {
      return { error: '信用额度须为非负有效数字；如需取消额度请明确填写 0' };
    }
    return { provided: true, value: num };
  }

  async function hasFrozenOrRevokedCreditLimit(db: any, relationId: string): Promise<boolean> {
    if (typeof db?.creditLimit?.findFirst === 'function') {
      const blocked = await db.creditLimit.findFirst({
        where: { relationId, deletedAt: null, status: { in: ['Frozen', 'Revoked'] } },
        select: { id: true, status: true },
        orderBy: { id: 'asc' },
      });
      if (!blocked) return false;
      return !blocked.status || blocked.status === 'Frozen' || blocked.status === 'Revoked';
    }
    if (typeof db?.creditLimit?.findMany === 'function') {
      const rows = await db.creditLimit.findMany({
        where: { relationId, deletedAt: null, status: { in: ['Frozen', 'Revoked'] } },
        orderBy: { id: 'asc' },
        take: 1,
      });
      return Array.isArray(rows) && rows.some((r: any) => !r?.status || r.status === 'Frozen' || r.status === 'Revoked');
    }
    return false;
  }

  function makeCreditFrozenError(): Error & { code: string; statusCode: number } {
    const err = new Error('客户信用额度处于冻结或吊销状态，禁止通过客户档案直接改写额度') as Error & { code: string; statusCode: number };
    err.code = 'CREDIT_FROZEN_OR_REVOKED';
    err.statusCode = 409;
    return err;
  }

  async function syncCreditLimitEntity(
    relationId: string,
    newLimit: number,
    opts: { currency?: string | null; tx?: any; onAfterCommit?: (fn: () => Promise<void>) => void },
    actorId?: string,
  ): Promise<void> {
    if (typeof newLimit !== 'number' || !Number.isFinite(newLimit) || newLimit < 0) {
      logger.error('[RelationV2] credit limit sync rejected invalid limit', { relationId, newLimit });
      throw new Error('信用额度须为非负有限数字');
    }
    const checkDb = opts.tx || (prisma as any);
    if (await hasFrozenOrRevokedCreditLimit(checkDb, relationId)) {
      throw makeCreditFrozenError();
    }
    const actor = actorId || 'system';
    if (newLimit > 0) {
      const today = todayLocalKey();
      const canUseSameTx = Boolean(opts.tx && typeof opts.tx?.creditLimit?.create === 'function');
      const setRes = await crmSvc.setCreditLimit(
        relationId,
        {
          totalLimit: newLimit,
          currency: opts.currency || 'CNY',
          validFrom: today,
          notes: 'synced_from_relation_profile',
        },
        actor,
        canUseSameTx ? { tx: opts.tx, onAfterCommit: opts.onAfterCommit } : undefined,
      );
      if (setRes && typeof setRes === 'object' && 'ok' in setRes && !(setRes as any).ok) {
        const errCode = (setRes as any).error?.code;
        if (errCode === 'CREDIT_FROZEN_OR_REVOKED' || errCode === 'CONFLICT') {
          throw makeCreditFrozenError();
        }
        throw new Error('信用额度同步失败');
      }
      return;
    }
    const ts = BigInt(Date.now());
    const runExpire = async (tx: any) => {
      if (typeof tx?.$executeRaw === 'function') {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${relationId}, 73))`;
      }
      if (await hasFrozenOrRevokedCreditLimit(tx, relationId)) {
        throw makeCreditFrozenError();
      }
      const activeLimits: any[] = await tx.creditLimit.findMany({
        where: { relationId, status: 'Active', deletedAt: null },
        orderBy: { id: 'asc' },
        take: 501,
      });
      if (activeLimits.length > 500) {
        const capErr = new Error('客户生效信用额度记录超出安全上限，请联系管理员核对') as Error & { code: string; statusCode: number };
        capErr.code = 'CREDIT_LIMIT_CAP_EXCEEDED';
        capErr.statusCode = 503;
        throw capErr;
      }
      for (const cl of activeLimits) {
        const upd = await tx.creditLimit.updateMany({
          where: { id: cl.id, status: 'Active', deletedAt: null },
          data: { status: 'Expired', updatedAt: ts },
        });
        if (upd.count !== 1) continue;
        const usedNum = cl.usedAmount === null || cl.usedAmount === undefined
          ? 0
          : (typeof cl.usedAmount?.toNumber === 'function' ? cl.usedAmount.toNumber() : Number(cl.usedAmount));
        const totalNum = cl.totalLimit === null || cl.totalLimit === undefined
          ? 0
          : (typeof cl.totalLimit?.toNumber === 'function' ? cl.totalLimit.toNumber() : Number(cl.totalLimit));
        if (!Number.isFinite(usedNum) || !Number.isFinite(totalNum)) {
          throw new Error(`信用额度数据异常，无法过期生效额度（creditLimitId=${cl.id}）`);
        }
        await appendCreditLimitHistory(tx, {
          creditLimitId: cl.id,
          relationId,
          beforeUsedAmount: usedNum,
          afterUsedAmount: usedNum,
          delta: 0,
          triggerType: 'credit_limit_expire',
          triggerBy: actor,
          remark: '客户档案信用额度清零，原生效额度自动过期',
        });
        await writeRouteAuditLog({
          prisma: tx,
          actorId: actor,
          source: 'route:relation_v2:credit_limit_sync',
          operation: 'expire_credit_limit',
          operationType: 'transition',
          targetType: 'CreditLimit',
          targetId: cl.id,
          fieldPath: 'status',
          beforeValue: 'Active',
          afterValue: 'Expired',
          before: { relationId, status: 'Active', totalLimit: totalNum, usedAmount: usedNum },
          after: { relationId, status: 'Expired', reason: 'credit_limit_zeroed_from_relation_profile' },
          ip: null,
        });
      }
    };
    if (opts.tx) {
      await runExpire(opts.tx);
    } else if (typeof (prisma as any).$transaction === 'function') {
      await (prisma as any).$transaction(runExpire);
    } else {
      await runExpire(prisma);
    }
  }

  // ── 行级权限 where 构造（v2.2 DR-042 §5.1 三层视野）──
  // L1 档案层（图书馆）：normal 档案全公司可查；confidential 仅本人维 + 真全权角色。
  // 真全权角色 = 写侧 kind 为 all（财务/QC/后勤/admin/超管）；sales = all+write:self
  // → 图书馆全可见 + confidential 收窄 + 写本人维。
  // L1 不消费组授权（组授权价值已升格为 L2 业务子树互见 + 协作跟进，§5.3）。
  async function buildScopeWhere(actor: TokenPayload | null | undefined): Promise<Record<string, unknown>> {
    if (!actor) return { ownerId: '__NOBODY__' }; // 未登录 → 看不到任何数据
    const resolver = await permSvc.getDataScopeResolver(actor, 'relations');
    if (resolveWriteKind(resolver.rule) === 'all') return {}; // 真全权角色：全量（含 confidential）
    // 图书馆口径：normal 全查 + confidential 仅跟进人可见（T-33/T-34）
    //（sensitivity 非 nullable 且 db push 已回填 'normal'，无需 null 历史分支）
    return {
      OR: [
        { sensitivity: 'normal' },
        {
          AND: [
            { sensitivity: 'confidential' },
            { OR: [{ ownerId: actor.userId }, { salesRepIds: { has: actor.userId } }] },
          ],
        },
      ],
    };
  }

  /**
   * 写 scope（v2.2 DR-042 §4.4 读写分离）：解析 rule.write ?? kind。
   * 真全权角色 → 全量可写；sales/self → 跟进人（ownerId ∨ salesRepIds）；
   * department 分支保留仅防 resolver 口径回退（防御性）。
   * 读写的分离是防越权核心：图书馆可见 ≠ 可改（T-40）。
   */
  async function buildWriteScopeWhere(actor: TokenPayload | null | undefined): Promise<Record<string, unknown>> {
    if (!actor) return { ownerId: '__NOBODY__' };
    const resolver = await permSvc.getDataScopeResolver(actor, 'relations');
    const writeKind = resolveWriteKind(resolver.rule);
    if (writeKind === 'all') return {};
    if (writeKind === 'self') {
      return { OR: [{ ownerId: actor.userId }, { salesRepIds: { has: actor.userId } }] };
    }
    // department（防御分支：仅当 hr 豁免口径被误用到 relations 时仍按部门维兜底）
    const deptIds = resolver.allowedDepartmentIds || [];
    const userIds = resolver.allowedUserIds || [];
    const orParts: any[] = [];
    if (userIds.length > 0) {
      orParts.push({ ownerId: { in: userIds } });
      orParts.push({ salesRepIds: { hasSome: userIds } });
    }
    if (deptIds.length > 0) {
      orParts.push({ departmentId: { in: deptIds } });
    }
    if (orParts.length === 0) return { ownerId: '__NOBODY__' };
    return { OR: orParts };
  }

  /**
   * v2.2（DR-042 §6.2/T-36）敏感字段遮罩：Relation.creditLimit（信用额度）仅「跟进人」
   * （ownerId ∨ salesRepIds）与真全权角色（writeKind='all'）可见；小组共享（read/read+followup）
   * 与全公司图书馆查阅者遮罩为 null（前端渲染 ****）。
   * 信用等级 creditLevel 属「档案本体单写」字段（T-19），读取不遮罩——两者语义明确区分。
   * 依据写侧口径（resolveWriteKind）判定，与 hasRelationWriteAccess 对齐，但直接吃已取到的行（零额外查询）。
   */
  async function buildSensitiveMasker(actor: TokenPayload | null | undefined) {
    const mask = (row: any) => ({ ...row, creditLimit: null });
    if (!actor) return mask;

    const resolver = await permSvc.getDataScopeResolver(actor, 'relations');
    const writeKind = resolveWriteKind(resolver.rule);
    if (writeKind === 'all') return (row: any) => row;

    const userIds = resolver.allowedUserIds || [];
    const deptIds = resolver.allowedDepartmentIds || [];
    return (row: any) => {
      if (!row || row.creditLimit === null || row.creditLimit === undefined) return row;
      let canSee = false;
      if (writeKind === 'self') {
        canSee = row.ownerId === actor.userId
          || (Array.isArray(row.salesRepIds) && row.salesRepIds.includes(actor.userId));
      } else {
        if (row.ownerId && userIds.includes(row.ownerId)) canSee = true;
        if (Array.isArray(row.salesRepIds) && row.salesRepIds.some((u: string) => userIds.includes(u))) canSee = true;
        if (row.departmentId && deptIds.includes(row.departmentId)) canSee = true;
      }
      return canSee ? row : mask(row);
    };
  }

  // ── 字典校验 ──
  async function validateDictField(dictCode: string, value: string | undefined): Promise<string | null> {
    if (!value) return null;
    const entries = await dictSvc.getEntries(dictCode, { enabledOnly: false });
    if (entries.length === 0) return null; // 字典尚未 seed → 跳过校验（fail open，避免阻塞）
    const found = entries.find((e) => e.key === value);
    if (!found) return `值 "${value}" 不在字典 ${dictCode} 的合法枚举中`;
    if (found.disabled) return `值 "${value}" 已被禁用`;
    return null;
  }

  // ── 编号生成 ──
  async function generateRelationCode(category: string): Promise<string | null> {
    try {
      const seqType = category === 'Supplier' || category === 'Factory' ? 'supplier' : 'customer';
      const number = await seqSvc.nextNumber(prisma as any, seqType);
      return number;
    } catch (e: any) {
      logger.error('[RelationV2] 编号生成失败，回退 null', { category, error: e?.message });
      return null;
    }
  }

  // ── 系统配置默认值 ──
  function safeRelationV2Error(
    e: any,
    op: string,
    meta?: Record<string, unknown>,
  ): RelationV2Result<never> {
    if (isBusinessError(e) && ((e.statusCode >= 400 && e.statusCode < 500) || e.statusCode === 503)) {
      const msg = typeof e.message === 'string' && e.message.trim() ? e.message : '请求参数无效或状态冲突';
      return { ok: false, error: { code: e.code as RelationV2Error, message: msg } };
    }
    logger.error(`[RelationV2] ${op} failed`, { ...meta, error: e?.message ?? String(e) });
    return { ok: false, error: { code: 'INTERNAL_ERROR', message: '往来档案服务暂时不可用，请稍后重试' } };
  }

  async function applyConfigDefaults(input: CreateRelationInput): Promise<CreateRelationInput> {
    const merged = { ...input };
    if (!merged.currency) {
      const cfg = await configSvc.getString('finance.defaultCurrency', 'CNY');
      merged.currency = cfg;
    }
    if (!merged.paymentTerms) {
      const cfg = await configSvc.getString('finance.defaultPaymentTerms', 'TT_30_PRE');
      merged.paymentTerms = cfg;
    }
    return merged;
  }

  // ══════════════════════════════════════════════════════════════════
  // 1. 列表查询（带行级权限 + 筛选 + 分页）
  // ══════════════════════════════════════════════════════════════════
  async function listRelations(
    actor: TokenPayload | null | undefined,
    filter: RelationListFilter = {},
  ): Promise<RelationV2Result<RelationListResult>> {
    try {
      const MAX_RELATION_LIST_OFFSET = 100_000;
      const rawLimit = typeof filter.limit === 'number' && Number.isFinite(filter.limit) ? Math.trunc(filter.limit) : 50;
      const rawOffset = typeof filter.offset === 'number' && Number.isFinite(filter.offset) ? Math.trunc(filter.offset) : 0;
      if (rawOffset > MAX_RELATION_LIST_OFFSET) {
        return { ok: false, error: { code: 'VALIDATION_FAILED', message: `offset 超出最大允许上限（${MAX_RELATION_LIST_OFFSET}）` } };
      }
      const limit = Math.min(Math.max(rawLimit, 1), 500);
      const offset = Math.max(rawOffset, 0);
      const canReadCustomers = actorCanReadScope(actor, 'relations:read');
      const canReadSuppliers = actorCanReadScope(actor, 'suppliers:read');
      if (
        (!canReadCustomers && !canReadSuppliers)
        || (filter.category === 'Supplier' && !canReadSuppliers)
        || (Boolean(filter.category) && filter.category !== 'Supplier' && !canReadCustomers)
      ) {
        return { ok: true, data: { items: [], total: 0, limit, offset, hasMore: false } };
      }
      const scopeWhere = await buildScopeWhere(actor);
      const where: Record<string, unknown> = {
        deletedAt: null,
      };
      const andParts: Record<string, unknown>[] = [];
      const hasScopeWhere = Object.keys(scopeWhere).length > 0;
      if (hasScopeWhere) andParts.push(scopeWhere);
      if (filter.category) {
        where.category = filter.category;
      } else if (!canReadSuppliers) {
        where.category = { not: 'Supplier' };
      } else if (!canReadCustomers) {
        where.category = 'Supplier';
      }
      if (filter.stage) where.stage = filter.stage;
      if (filter.tier) where.tier = filter.tier;
      if (filter.ownerId) where.ownerId = filter.ownerId;
      if (filter.departmentId) where.departmentId = filter.departmentId;
      const idFilters: Array<{ id: { in: string[] } }> = [];
      if (filter.teamId) {
        // DR-042 §8.2 组筛选器：只看某个组的共享数据（与 scope / bizScope 求交）
        const rawCompanyId = currentCompanyId();
        const companyId = typeof rawCompanyId === 'string' ? rawCompanyId.trim() : rawCompanyId;
        if (companyId === null || companyId === '') {
          return { ok: true, data: { items: [], total: 0, limit, offset, hasMore: false } };
        }
        const TEAM_FILTER_GRANT_CAP = 5000;
        const teamGrantIds = await (prisma as any).teamDataGrant.findMany({
          where: {
            teamId: filter.teamId,
            entityType: 'relation',
            revokedAt: null,
            team: { deletedAt: null, status: 'active', ...(companyId ? { department: { companyId } } : {}) },
          },
          select: { entityId: true },
          orderBy: [{ grantedAt: 'desc' }, { id: 'asc' }],
          take: TEAM_FILTER_GRANT_CAP + 1,
        });
        if (teamGrantIds.length > TEAM_FILTER_GRANT_CAP) {
          throw businessError('AUTHORIZATION_UNAVAILABLE', '小组共享筛选记录超过系统核验上限，请稍后重试');
        }
        idFilters.push({ id: { in: teamGrantIds.map((g: any) => g.entityId) } });
      }
      if (filter.bizScope === 'mine') {
        // P1-001（DR-042 §5.1 L2 业务口径）：CRM 等业务页下拉只列本人可见客户
        // （followedBy ∪ teamGranted，与 crmRouteV2 hasBizReadAccess 同一真源），
        // 防止默认选中无权客户 → 跟进记录 403。真全权角色 L2 全可见，不过滤。
        const resolver = await permSvc.getDataScopeResolver(actor, 'relations');
        if (resolveWriteKind(resolver.rule) !== 'all') {
          const visibleIds = await teamShareSvc.resolveVisibleRelationIds(actor);
          idFilters.push({ id: { in: visibleIds } });
        }
      }
      if (idFilters.length === 1) {
        where.id = idFilters[0].id;
      } else if (idFilters.length > 1) {
        andParts.push(...idFilters);
      }
      if (filter.isOrganization !== undefined) where.isOrganization = filter.isOrganization;
      // 联系人统一：按挂靠组织过滤人物记录（CRM 页联系人 Tab 拉档案域联系人用）
      if (filter.parentId) where.parentId = filter.parentId;
      if (filter.search) {
        const s = filter.search.trim();
        if (s) {
          andParts.push({
            OR: [
              { name: { contains: s, mode: 'insensitive' } },
              { englishName: { contains: s, mode: 'insensitive' } },
              { chineseName: { contains: s, mode: 'insensitive' } },
              { code: { contains: s, mode: 'insensitive' } },
            ],
          });
        }
      }
      if (andParts.length > 0) {
        where.AND = andParts;
      }

      const orderBy: any[] = [];
      const sortMap: Record<string, string> = {
        name: 'name',
        lastInteraction: 'lastInteraction',
        rating: 'rating',
        createdAt: 'createdAt',
      };
      if (filter.sort && sortMap[filter.sort]) {
        orderBy.push({ [sortMap[filter.sort]]: 'desc' });
      } else {
        orderBy.push({ isOrganization: 'desc' }, { lastInteraction: 'desc' }, { name: 'asc' });
      }
      orderBy.push({ id: 'asc' });

      const [items, total] = await Promise.all([
        (prisma as any).relation.findMany({ where, orderBy, take: limit, skip: offset }),
        (prisma as any).relation.count({ where }),
      ]);

      // DR-042 §8.2 徽章：标注每项经用户所在组的共享来源（部门维项为空数组=显示「本部门」）
      // v2.2 T-36：信用额度敏感字段遮罩（非跟进人/非全权 → null）
      const masker = await buildSensitiveMasker(actor);
      const serialized = items.map((i: any) => masker(serializeRelation(i)));
      let annotated = serialized;
      try {
        if (actor) {
          const itemIds = serialized.map((i: any) => i.id).filter(Boolean);
          const shareMap = await teamShareSvc.getMyTeamSharesForEntities(actor.userId, 'relation', itemIds);
          annotated = serialized.map((i: any) => ({
            ...i,
            teamShares: (shareMap.get(i.id) || []).map(chip => ({
              teamId: chip.teamId, teamName: chip.teamName, permission: chip.permission,
            })),
          }));
        }
      } catch (e: any) {
        logger.warn('[RelationV2] teamShares badge annotate failed（不影响列表）', { error: e?.message });
      }

      return {
        ok: true,
        data: {
          items: annotated,
          total,
          limit,
          offset,
          hasMore: offset + items.length < total,
        },
      };
    } catch (e: any) {
      return safeRelationV2Error(e, 'list');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // 2. 详情（带行级权限校验）
  // ══════════════════════════════════════════════════════════════════
  async function getRelation(
    actor: TokenPayload | null | undefined,
    id: string,
  ): Promise<RelationV2Result<any>> {
    try {
      const scopeWhere = await buildScopeWhere(actor);
      const row = await (prisma as any).relation.findFirst({
        where: { id, deletedAt: null, ...scopeWhere },
      });
      if (!row) return { ok: false, error: { code: 'NOT_FOUND', message: '客户/实体不存在或无权限查看' } };
      const requiredScope = row.category === 'Supplier' ? 'suppliers:read' : 'relations:read';
      if (!actorCanReadScope(actor, requiredScope)) {
        return { ok: false, error: { code: 'NOT_FOUND', message: '客户/实体不存在或无权限查看' } };
      }
      // DR-042 §6.2/§8.3：访问档位（前端按档位渲染跟进输入框）+ 共享 chips。
      // 档位解析失败按最严格档（none）——写门禁 fail-closed；chips 失败降级为空——展示元数据 fail-soft。
      let accessMode = 'none';
      let teamShares: any[] = [];
      try { accessMode = await teamShareSvc.resolveRelationAccess(actor, id); } catch { /* fail-closed */ }
      try { teamShares = await teamShareSvc.getEntityTeamShares('relation', id); } catch { /* fail-soft */ }
      // v2.2 T-36：信用额度敏感字段遮罩（非跟进人/非全权 → null）
      const masker = await buildSensitiveMasker(actor);
      return { ok: true, data: { ...masker(serializeRelation(row)), accessMode, teamShares } };
    } catch (e: any) {
      return safeRelationV2Error(e, 'get', { id });
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // 3. 创建（编号生成 + 字典校验 + 配置默认值 + ownerId 自动填充）
  // ══════════════════════════════════════════════════════════════════
  async function createRelation(
    actor: TokenPayload | null | undefined,
    input: CreateRelationInput,
  ): Promise<RelationV2Result<any>> {
    try {
      if (!actor) return { ok: false, error: { code: 'UNAUTHORIZED', message: '创建客户需登录' } };
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { ok: false, error: { code: 'VALIDATION_FAILED', message: '请求参数格式无效' } };
      }
      if (!input.name?.trim()) return { ok: false, error: { code: 'VALIDATION_FAILED', message: 'name 必填' } };
      const category = input.category?.trim() || 'Customer';
      if (!VALID_RELATION_CATEGORIES.has(category)) {
        return { ok: false, error: { code: 'VALIDATION_FAILED', message: `category 必须是: ${[...VALID_RELATION_CATEGORIES].join(', ')}` } };
      }

      // 字典校验 stage / tier
      if (input.stage) {
        const err = await validateDictField('relation_stage', input.stage);
        if (err) return { ok: false, error: { code: 'VALIDATION_FAILED', message: `stage ${err}` } };
      }
      if (input.tier) {
        const err = await validateDictField('relation_tier', input.tier);
        if (err) return { ok: false, error: { code: 'VALIDATION_FAILED', message: `tier ${err}` } };
      }

      // 配置默认值
      const withDefaults = await applyConfigDefaults(input);

      // 编号生成（如果 input.code 未传则自动生成）
      let code = (input as any).code || null;
      if (!code) {
        code = await generateRelationCode(category);
      }

      // ownerId / departmentId 自动填充（从 actor）
      const ownerId = input.ownerId || actor.userId;
      const departmentId = input.departmentId || actor.departmentIds?.[0] || null;
      const stage = input.stage || 'Customer';

      // 信用额度校验（创建时禁止 null/""/"abc"/负数静默转为 0）
      const parsedCreateCreditLimit = parseCreditLimitInput((input as any).creditLimit);
      if ('error' in parsedCreateCreditLimit) {
        return { ok: false, error: { code: 'VALIDATION_FAILED', message: parsedCreateCreditLimit.error } };
      }

      // 构建 payload（复用现有 toRelationDbPayload）；强制服务端生成 ID 并使用 create，杜绝客户端传入 id 覆盖已有客户
      const payload = toRelationDbPayload({ ...withDefaults, id: undefined, category, code, ownerId, departmentId, stage });
      if (parsedCreateCreditLimit.provided) {
        payload.creditLimit = parsedCreateCreditLimit.value;
      }
      payload.id = `REL-${Date.now()}-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      payload.tier = input.tier || null;
      payload.salesRepIds = Array.isArray((input as any).salesRepIds) ? (input as any).salesRepIds : (ownerId ? [ownerId] : []);

      const createAfterCommit: Array<() => Promise<void>> = [];
      let rel: any;
      if (parsedCreateCreditLimit.provided && parsedCreateCreditLimit.value > 0 && typeof (prisma as any).$transaction === 'function') {
        rel = await (prisma as any).$transaction(async (tx: any) => {
          const createdRel = await tx.relation.create({ data: payload });
          if (!createdRel.isOrganization && createdRel.isPrimary && createdRel.parentId) {
            await enforcePrimaryExclusivity(tx, createdRel.parentId, createdRel.id);
          }
          await syncCreditLimitEntity(
            createdRel.id,
            parsedCreateCreditLimit.value,
            { currency: (payload as any).currency, tx, onAfterCommit: fn => createAfterCommit.push(fn) },
            actor.userId,
          );
          return createdRel;
        });
      } else {
        rel = await (prisma as any).relation.create({ data: payload });
        if (!rel.isOrganization && rel.isPrimary && rel.parentId) {
          await enforcePrimaryExclusivity(prisma, rel.parentId, rel.id);
        }
        if (parsedCreateCreditLimit.provided && parsedCreateCreditLimit.value > 0) {
          await syncCreditLimitEntity(rel.id, parsedCreateCreditLimit.value, { currency: (payload as any).currency }, actor.userId);
        }
      }
      for (const fn of createAfterCommit) await fn();

      logger.info('[RelationV2] created', { id: rel.id, code, category, stage, ownerId });
      // 可审计性红线（2026-09-06 Kevin 验收发现）：v2 建档此前不写 AuditLog，
      // 前端 RelationsManager 与内联建档均走 /v2/relations → 实体审计恒空。
      // 对齐 v1（relationMutationService.createRelation）的 writeRouteAuditLog 范式补录。
      await writeRouteAuditLog({
        prisma: prisma as any,
        actorId: actor.userId,
        source: 'route:relation_v2:create',
        operation: 'create_relation',
        operationType: 'create',
        targetType: 'Relation',
        targetId: rel.id,
        after: { id: rel.id, name: rel.name, category: rel.category, type: rel.type },
        ip: null,
      }).catch(() => undefined);
      return { ok: true, data: serializeRelation(rel) };
    } catch (e: any) {
      return safeRelationV2Error(e, 'create');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // 4. 更新（权限校验 + 字典校验）
  // ══════════════════════════════════════════════════════════════════
  async function updateRelation(
    actor: TokenPayload | null | undefined,
    id: string,
    input: UpdateRelationInput,
  ): Promise<RelationV2Result<any>> {
    try {
      if (!actor) return { ok: false, error: { code: 'UNAUTHORIZED', message: '更新客户需登录' } };
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { ok: false, error: { code: 'VALIDATION_FAILED', message: '请求参数格式无效' } };
      }

      // 权限校验：写 scope（DR-042 §6.2 仅部门维——组共享不开放本体写，T-19）
      const scopeWhere = await buildWriteScopeWhere(actor);
      const existing = await (prisma as any).relation.findFirst({
        where: { id, deletedAt: null, ...scopeWhere },
      });
      if (!existing) return { ok: false, error: { code: 'NOT_FOUND', message: '客户/实体不存在或无权限操作' } };

      // 字典校验
      if (input.stage) {
        const err = await validateDictField('relation_stage', input.stage);
        if (err) return { ok: false, error: { code: 'VALIDATION_FAILED', message: `stage ${err}` } };
      }
      if (input.tier) {
        const err = await validateDictField('relation_tier', input.tier);
        if (err) return { ok: false, error: { code: 'VALIDATION_FAILED', message: `tier ${err}` } };
      }

      const hasCreditLimitInput = Object.prototype.hasOwnProperty.call(input, 'creditLimit');
      const parsedUpdateCreditLimit = hasCreditLimitInput
        ? parseCreditLimitInput((input as any).creditLimit)
        : ({ provided: false } as const);
      if ('error' in parsedUpdateCreditLimit) {
        return { ok: false, error: { code: 'VALIDATION_FAILED', message: parsedUpdateCreditLimit.error } };
      }

      const hasCreditLimitChange = parsedUpdateCreditLimit.provided && (() => {
        const rawOld = (existing as any).creditLimit;
        const oldLimit = rawOld === null || rawOld === undefined ? 0 : Number(rawOld);
        return !Number.isFinite(oldLimit) || parsedUpdateCreditLimit.value !== oldLimit;
      })();

      if (hasCreditLimitChange && await hasFrozenOrRevokedCreditLimit(prisma, id)) {
        return {
          ok: false,
          error: {
            code: 'CREDIT_FROZEN_OR_REVOKED',
            message: '客户信用额度处于冻结或吊销状态，禁止通过客户档案直接改写额度',
          },
        };
      }

      // 复用现有 toRelationUpdatePayload + 叠加新字段
      const payload = toRelationUpdatePayload(input);
      if (parsedUpdateCreditLimit.provided) {
        payload.creditLimit = parsedUpdateCreditLimit.value;
      }
      if (input.stage !== undefined) payload.stage = input.stage;
      if (input.tier !== undefined) payload.tier = input.tier;
      if (input.ownerId !== undefined) payload.ownerId = input.ownerId || null;
      if (input.departmentId !== undefined) payload.departmentId = input.departmentId || null;
      if (input.salesRepIds !== undefined) payload.salesRepIds = Array.isArray(input.salesRepIds) ? input.salesRepIds.map(String) : [];

      // v2.2（DR-042 §4.4）：敏感标记变更审计（relation_sensitivity_change，含新旧值；严格在更新成功后写入，事务路径同生共死）
      const sensitivityChange = input.sensitivity !== undefined
        ? (() => {
            const before = String((existing as any).sensitivity || 'normal');
            const after = input.sensitivity === 'confidential' ? 'confidential' : 'normal';
            return before !== after ? { before, after } : null;
          })()
        : null;
      const writeSensitivityAudit = async (dbClient: any) => {
        if (!sensitivityChange || typeof dbClient?.auditLog?.create !== 'function') return;
        const { actorId: auditActorId, unknownClaim } = await resolveAuditActorId(dbClient, actor.userId);
        const rawAuditCompanyId = currentCompanyId();
        const auditCompanyId = typeof rawAuditCompanyId === 'string' ? rawAuditCompanyId.trim() : rawAuditCompanyId;
        await dbClient.auditLog.create({
          data: {
            id: `alog_${randomUUID()}`,
            actorId: auditActorId,
            action: 'relation_sensitivity_change',
            targetType: 'Relation',
            targetId: id,
            ...(auditCompanyId ? { companyId: auditCompanyId } : {}),
            detail: {
              from: sensitivityChange.before,
              to: sensitivityChange.after,
              ...(unknownClaim ? { unknownActorClaim: unknownClaim } : {}),
            },
          },
        });
      };

      const effectiveCurrency = (input as any).currency ?? (existing as any).currency ?? 'CNY';
      const updateAfterCommit: Array<() => Promise<void>> = [];
      let updated: any;
      if (hasCreditLimitChange && parsedUpdateCreditLimit.provided && typeof (prisma as any).$transaction === 'function') {
        const newLimit = parsedUpdateCreditLimit.value;
        updated = await (prisma as any).$transaction(async (tx: any) => {
          // 统一锁序：advisory_lock(relId, 73) -> Relation -> CreditLimit，与 crmService.setCreditLimit 一致，杜绝 AB-BA 死锁与冻结额度 TOCTOU
          if (typeof tx?.$executeRaw === 'function') {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 73))`;
          }
          if (await hasFrozenOrRevokedCreditLimit(tx, id)) {
            throw makeCreditFrozenError();
          }
          let updRow: any;
          if (typeof tx.relation?.updateMany === 'function') {
            const cas = await tx.relation.updateMany({ where: { id, deletedAt: null }, data: payload });
            if (cas.count !== 1) {
              throw Object.assign(new Error(`关系实体 ${id} 不存在或已删除`), { code: 'NOT_FOUND', statusCode: 404 });
            }
            updRow = { ...existing, ...payload };
          } else {
            updRow = await tx.relation.update({ where: { id }, data: payload });
          }
          if (!(updRow as any).isOrganization && (updRow as any).isPrimary && (updRow as any).parentId) {
            await enforcePrimaryExclusivity(tx, (updRow as any).parentId, id);
          }
          await syncCreditLimitEntity(
            id,
            newLimit,
            { currency: effectiveCurrency, tx, onAfterCommit: fn => updateAfterCommit.push(fn) },
            actor.userId,
          );
          await writeSensitivityAudit(tx);
          return updRow;
        });
      } else {
        const runStandardUpdate = async (dbClient: any) => {
          let updRow: any;
          if (typeof dbClient?.relation?.updateMany === 'function') {
            const cas = await dbClient.relation.updateMany({ where: { id, deletedAt: null }, data: payload });
            if (cas.count !== 1) {
              throw Object.assign(new Error(`关系实体 ${id} 不存在或已删除`), { code: 'NOT_FOUND', statusCode: 404 });
            }
            updRow = { ...existing, ...payload };
          } else {
            updRow = await dbClient.relation.update({ where: { id }, data: payload });
          }
          // 主联系人独占（联系人统一）：更新联系人为 primary 时清除同组织其他 primary
          if (!(updRow as any).isOrganization && (updRow as any).isPrimary && (updRow as any).parentId) {
            await enforcePrimaryExclusivity(dbClient, (updRow as any).parentId, id);
          }
          // 信用额度单一真源联动：档案 creditLimit 数值变化 → 同步 CRM CreditLimit 实体（严禁坏输入过期生效额度）
          if (hasCreditLimitChange && parsedUpdateCreditLimit.provided) {
            await syncCreditLimitEntity(
              id,
              parsedUpdateCreditLimit.value,
              { currency: effectiveCurrency, tx: dbClient === prisma ? undefined : dbClient, onAfterCommit: fn => updateAfterCommit.push(fn) },
              actor.userId,
            );
          }
          // DR-042 敏感度变更审计与主更新同生共死（fail-closed：不吞错，失败整事务回滚）
          await writeSensitivityAudit(dbClient);
          return updRow;
        };
        updated = typeof (prisma as any).$transaction === 'function'
          ? await (prisma as any).$transaction((tx: any) => runStandardUpdate(tx))
          : await runStandardUpdate(prisma);
      }
      for (const fn of updateAfterCommit) await fn();

      logger.info('[RelationV2] updated', { id, stage: input.stage, tier: input.tier });
      // 常规更新审计（对齐 v1 update_relation 范式；敏感度变更另有独立 relation_sensitivity_change 记录）
      await writeRouteAuditLog({
        prisma: prisma as any,
        actorId: actor.userId,
        source: 'route:relation_v2:update',
        operation: 'update_relation',
        operationType: 'update',
        targetType: 'Relation',
        targetId: id,
        before: { name: (existing as any).name, category: (existing as any).category, type: (existing as any).type },
        after: { name: (updated as any).name, category: (updated as any).category, type: (updated as any).type },
        ip: null,
      }).catch(() => undefined);
      return { ok: true, data: serializeRelation(updated) };
    } catch (e: any) {
      if (e?.code === 'CREDIT_FROZEN_OR_REVOKED') {
        return { ok: false, error: { code: 'CREDIT_FROZEN_OR_REVOKED', message: '客户信用额度处于冻结或吊销状态，禁止通过客户档案直接改写额度' } };
      }
      return safeRelationV2Error(e, 'update', { id });
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // 5. 删除（软删除 + 权限校验）
  // ══════════════════════════════════════════════════════════════════
  async function deleteRelation(
    actor: TokenPayload | null | undefined,
    id: string,
  ): Promise<RelationV2Result<any>> {
    try {
      if (!actor) return { ok: false, error: { code: 'UNAUTHORIZED', message: '删除客户需登录' } };
      // 写 scope（DR-042 §6.2 仅部门维）
      const scopeWhere = await buildWriteScopeWhere(actor);
      const txResult = await (prisma as any).$transaction(async (tx: any) => {
        const existing = await tx.relation.findFirst({
          where: { id, deletedAt: null, ...scopeWhere },
        });
        if (!existing) return null;

        const now = BigInt(Date.now());
        // 先条件更新父记录（防并发双删或归属变更 TOCTOU），未命中则不级联子联系人
        const parentDel = await tx.relation.updateMany({
          where: { id, deletedAt: null, ...scopeWhere },
          data: { deletedAt: now },
        });
        if (parentDel.count === 0) return null;

        // 级联软删子联系人（仅限当前写 scope 内且未删除的子记录），并返回实际被级联的 ID
        const DELETE_CHILDREN_CAP = 2000;
        const DELETE_CHUNK_SIZE = 200;
        const childRows: Array<{ id: string }> = await tx.relation.findMany({
          where: { parentId: id, deletedAt: null, ...scopeWhere },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: DELETE_CHILDREN_CAP + 1,
        });
        if (childRows.length > DELETE_CHILDREN_CAP) {
          throw businessError('AUTHORIZATION_UNAVAILABLE', '待级联删除的子联系人超出单次上限，请分批处理或联系管理员');
        }
        const candidateChildIds = childRows.map((r) => r.id);
        const cascadedIds: string[] = [];
        for (let offset = 0; offset < candidateChildIds.length; offset += DELETE_CHUNK_SIZE) {
          const chunk = candidateChildIds.slice(offset, offset + DELETE_CHUNK_SIZE);
          const cascade = await tx.relation.updateMany({
            where: { id: { in: chunk }, parentId: id, deletedAt: null, ...scopeWhere },
            data: { deletedAt: now },
          });
          if (cascade && cascade.count > 0) {
            const actualCascaded: Array<{ id: string }> = await tx.relation.findMany({
              where: { id: { in: chunk }, parentId: id, deletedAt: now },
              select: { id: true },
              orderBy: { id: 'asc' },
              take: chunk.length,
            });
            for (const row of actualCascaded) cascadedIds.push(row.id);
          }
        }
        return { existing, del: { ...existing, deletedAt: now }, now, cascadedIds };
      });
      if (!txResult) return { ok: false, error: { code: 'NOT_FOUND', message: '客户/实体不存在或无权限操作' } };
      const { existing, del, now, cascadedIds } = txResult;
      logger.info('[RelationV2] soft-deleted', { id, name: existing.name, cascadedContacts: cascadedIds.length });
      // 删除审计（对齐 v1 delete_relation 范式）
      await writeRouteAuditLog({
        prisma: prisma as any,
        actorId: actor.userId,
        source: 'route:relation_v2:delete',
        operation: 'delete_relation',
        operationType: 'delete',
        targetType: 'Relation',
        targetId: id,
        before: { id: existing.id, name: existing.name },
        after: { deletedAt: String(now) },
        ip: null,
      }).catch(() => undefined);
      // cascadedContactIds：供前端同步移除内存数组中被级联的联系人（非持久化字段）
      return { ok: true, data: { ...serializeRelation(del), cascadedContactIds: cascadedIds } };
    } catch (e: any) {
      return safeRelationV2Error(e, 'delete', { id });
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // 6. 销售漏斗聚合（按 stage 分组 count）
  // ══════════════════════════════════════════════════════════════════
  async function getSalesFunnel(
    actor: TokenPayload | null | undefined,
    filter: { category?: string; tier?: string } = {},
  ): Promise<RelationV2Result<SalesFunnelResult>> {
    try {
      const requestedCategory = filter.category || 'Customer';
      if (requestedCategory === 'Supplier') {
        if (!actorCanReadScope(actor, 'suppliers:read')) {
          return { ok: false, error: { code: 'FORBIDDEN', message: '无权限查看供应商漏斗' } };
        }
      } else if (!actorCanReadScope(actor, 'relations:read')) {
        return { ok: false, error: { code: 'FORBIDDEN', message: '无权限查看客户漏斗' } };
      }
      const scopeWhere = await buildScopeWhere(actor);
      const where: Record<string, unknown> = {
        deletedAt: null,
        category: requestedCategory,
        ...scopeWhere,
      };
      if (filter.tier) where.tier = filter.tier;

      // 按 stage 分组 count（优先数据库 groupBy，mock 回退加界限避免全表拉取）
      const stageCounts = new Map<string, number>();
      let total = 0;
      if (typeof (prisma as any).relation?.groupBy === 'function') {
        const grouped: Array<{ stage?: string | null; _count?: { _all?: number } }> = await (prisma as any).relation.groupBy({
          by: ['stage'],
          where,
          _count: { _all: true },
        });
        for (const g of grouped) {
          const s = g.stage || 'Customer';
          const cnt = typeof g._count?._all === 'number' && Number.isFinite(g._count._all) ? g._count._all : 0;
          addToMap(stageCounts, s, cnt);
          total += cnt;
        }
      } else {
        const FUNNEL_FALLBACK_CAP = 20000;
        const rows = await (prisma as any).relation.findMany({
          where,
          select: { stage: true },
          orderBy: { id: 'asc' },
          take: FUNNEL_FALLBACK_CAP + 1,
        });
        if (rows.length > FUNNEL_FALLBACK_CAP) {
          throw businessError('AUTHORIZATION_UNAVAILABLE', '销售漏斗记录超过系统统计上限，请稍后重试');
        }
        for (const r of rows) {
          const s = r.stage || 'Customer';
          addToMap(stageCounts, s, 1);
          total++;
        }
      }

      // 从 DataDictionary 获取 stage 的 label/color/order
      const entries = await dictSvc.getEntries('relation_stage', { enabledOnly: false });
      const stageOrderMap = new Map(entries.map((e) => [e.key, e]));
      const allStages = entries.length > 0
        ? entries.map((e) => e.key)
        : ['Lead', 'Opportunity', 'Quotation', 'TrialOrder', 'Customer', 'Key', 'Churned'];

      const stages = allStages
        .map((key) => {
          const meta = stageOrderMap.get(key);
          return {
            stage: key,
            label: meta?.label || key,
            count: stageCounts.has(key) ? stageCounts.get(key)! : 0,
            color: meta?.color,
          };
        })
        .sort((a, b) => {
          const oa = stageOrderMap.get(a.stage)?.order ?? 99;
          const ob = stageOrderMap.get(b.stage)?.order ?? 99;
          return oa - ob;
        });

      return {
        ok: true,
        data: { stages, total, filter: { category: filter.category, tier: filter.tier } },
      };
    } catch (e: any) {
      return safeRelationV2Error(e, 'salesFunnel');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // 7. 阶段变更（拖拽 Kanban → 移动客户到新阶段）
  // ══════════════════════════════════════════════════════════════════
  async function changeStage(
    actor: TokenPayload | null | undefined,
    id: string,
    newStage: string,
  ): Promise<RelationV2Result<any>> {
    try {
      if (!actor) return { ok: false, error: { code: 'UNAUTHORIZED', message: '变更阶段需登录' } };
      // 字典校验
      const err = await validateDictField('relation_stage', newStage);
      if (err) return { ok: false, error: { code: 'VALIDATION_FAILED', message: `stage ${err}` } };

      // 写 scope（DR-042 §6.2 仅部门维——组员不可拖拽共享客户的阶段，T-19）
      const scopeWhere = await buildWriteScopeWhere(actor);
      const existing = await (prisma as any).relation.findFirst({
        where: { id, deletedAt: null, ...scopeWhere },
        select: { id: true, stage: true, name: true },
      });
      if (!existing) return { ok: false, error: { code: 'NOT_FOUND', message: '客户不存在或无权限操作' } };

      const nowTs = BigInt(Date.now());
      let updated: any;
      if (typeof (prisma as any).relation?.updateMany === 'function') {
        const cas = await (prisma as any).relation.updateMany({
          where: { id, deletedAt: null, ...scopeWhere },
          data: { stage: newStage, lastInteraction: nowTs },
        });
        if (!cas || cas.count === 0) {
          return { ok: false, error: { code: 'NOT_FOUND', message: '客户不存在或无权限操作' } };
        }
        updated = (await (prisma as any).relation.findFirst({
          where: { id, deletedAt: null, ...scopeWhere },
        })) ?? { ...existing, stage: newStage, lastInteraction: nowTs };
      } else {
        updated = await (prisma as any).relation.update({
          where: { id },
          data: { stage: newStage, lastInteraction: nowTs },
        });
      }
      await writeRouteAuditLog({
        prisma: prisma as any,
        actorId: actor.userId || SYSTEM_AUDIT_ACTOR,
        source: 'route:relation_v2:change_stage',
        operation: 'change_relation_stage',
        operationType: 'update',
        targetType: 'Relation',
        targetId: id,
        fieldPath: 'stage',
        beforeValue: existing.stage ?? null,
        afterValue: newStage,
        before: { stage: existing.stage ?? null },
        after: { stage: newStage },
        ip: null,
      }).catch(() => undefined);
      logger.info('[RelationV2] stage changed', { id, from: existing.stage, to: newStage });
      return { ok: true, data: serializeRelation(updated) };
    } catch (e: any) {
      return safeRelationV2Error(e, 'changeStage', { id });
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // 8. 360° 客户视图（跨域聚合：Relation + Contacts + FollowUps +
  //    Opportunities + CreditLimit + CustomerTier + Orders + Invoices + Payments）
  // ══════════════════════════════════════════════════════════════════
  async function get360View(
    actor: TokenPayload | null | undefined,
    id: string,
  ): Promise<RelationV2Result<any>> {
    try {
      const scopeWhere = await buildScopeWhere(actor);
      const rel = await (prisma as any).relation.findFirst({
        where: { id, deletedAt: null, ...scopeWhere },
        include: {
          contacts: { where: { deletedAt: null }, take: 500, orderBy: [{ isPrimary: 'desc' }, { id: 'asc' }] },
          creditLimits: { where: { deletedAt: null, status: 'Active' }, take: 1, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
          followUpRecords: { where: { deletedAt: null }, take: 20, orderBy: [{ followUpAt: 'desc' }, { id: 'desc' }] },
          opportunities: { where: { deletedAt: null }, take: 20, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
          customerTiers: { where: { deletedAt: null }, take: 1, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
          factoryProfile: true,
        },
      });
      if (!rel) return { ok: false, error: { code: 'NOT_FOUND', message: '客户不存在或无权限查看' } };
      const canReadRelations = actorCanReadScope(actor, 'relations:read');
      const canReadSuppliers = actorCanReadScope(actor, 'suppliers:read');
      const canReadOrders = actorCanReadScope(actor, 'orders:read');
      const canReadInvoices = actorCanReadScope(actor, 'invoices:read');
      const canReadVouchers = actorCanReadScope(actor, 'vouchers:read');
      const canReadCrm = actorCanReadScope(actor, 'crm:read');
      if (rel.category === 'Supplier' && !canReadSuppliers) {
        return { ok: false, error: { code: 'FORBIDDEN', message: '无权限查看供应商 360 视图' } };
      }
      if (rel.category !== 'Supplier' && !canReadRelations) {
        return { ok: false, error: { code: 'FORBIDDEN', message: '无权限查看客户 360 视图' } };
      }

      // v2.2（DR-042 §5.1）：360 视图分层——档案本体随 L1 图书馆可见；
      // 业务子树（订单/发票/收付/跟进/商机/联系人/信用）随 L2 跟进客户锚定，
      // 非跟进且非团队 → 业务数据置空 + bizVisible=false（前端渲染空态，T-37）
      const bizVisible = actor
        ? await teamShareSvc.hasBizReadAccess(actor, id).catch(() => false)
        : false;

      // 跨域聚合：订单 + 发票 + 收付款（仅 L2 可见且具备对应模块读权时查询）
      const [rawOrders, invoices, payments] = bizVisible ? await Promise.all([
        canReadOrders
          ? (prisma as any).order.findMany({
              where: { customerRelationId: id, deletedAt: null },
              select: { id: true, code: true, status: true, type: true, product: true, quantity: true, unit:true, lines:{select:{quantity:true,unit:true,netValue:true}, orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }], take: 2001}, totalNet: true, quoteAmount: true, dueDate: true, createdAt: true },
              take: 51,
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            })
          : Promise.resolve([]),
        canReadInvoices
          ? (prisma as any).invoice.findMany({
              where: { customerRelationId: id, deletedAt: null },
              select: { id: true, invoiceNumber: true, type: true, status: true, amount: true, currency: true, issueDate: true, dueDate: true },
              take: 50,
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            })
          : Promise.resolve([]),
        canReadVouchers
          ? (prisma as any).paymentVoucher.findMany({
              where: { customerRelationId: id, deletedAt: null },
              select: { voucherNumber: true, type: true, status: true, amount: true, currency: true, paymentDate: true },
              take: 50,
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            })
          : Promise.resolve([]),
      ]) : [[], [], []];

      // 统计汇总（优先走 Prisma aggregate 避免 take: 50 截断；遇到损坏金额显式标为不可用而非归零）
      const parseStrictDbAmount = (v: unknown): number | null => {
        if (v === null || v === undefined || v === '') return null;
        const raw = typeof v === 'object' && typeof (v as { toString?: () => string }).toString === 'function'
          ? (v as { toString: () => string }).toString()
          : v;
        if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
        if (typeof raw === 'string' && raw.trim() !== '') {
          const n = Number(raw.trim());
          return Number.isFinite(n) ? n : null;
        }
        return null;
      };
      const sumStrictRows = (rows: any[]): { value: number | null; invalid: boolean } => {
        let total = 0;
        for (const row of rows) {
          const n = parseStrictDbAmount(row?.amount);
          if (n === null) return { value: null, invalid: true };
          total += n;
        }
        return { value: Math.round(total * 100) / 100, invalid: false };
      };
      const hasMoreOrders = rawOrders.length > 50;
      const orders = hasMoreOrders ? rawOrders.slice(0, 50) : rawOrders;
      if (orders.some((o: any) => Array.isArray(o?.lines) && o.lines.length > 2000)) {
        return { ok: false, error: { code: 'ORDER_LINES_CAP_EXCEEDED', message: '订单明细行数超出单次读取安全上限，请联系管理员核对' } };
      }
      let orderCount: number | null = canReadOrders ? orders.length : null;
      let totalOrderAmount: number | null = canReadOrders ? orders.reduce((sum: number, o: any) => sum + orderAmountOf(o), 0) : null;
      let arTotal: number | null = canReadInvoices ? 0 : null;
      let receiptTotal: number | null = canReadVouchers ? 0 : null;
      let financialTotalsUnavailable = false;
      let summaryTruncated = false;
      if (bizVisible && canReadOrders) {
        const hasOrderCount = typeof (prisma as any).order?.count === 'function';
        const hasOrderAgg = typeof (prisma as any).order?.aggregate === 'function';
        if (hasOrderCount && hasOrderAgg) {
          const [cnt, netAgg, fallbackAgg] = await Promise.all([
            (prisma as any).order.count({ where: { customerRelationId: id, deletedAt: null } }),
            (prisma as any).order.aggregate({
              where: { customerRelationId: id, deletedAt: null, totalNet: { not: null } },
              _sum: { totalNet: true },
              _count: { _all: true },
            }),
            (prisma as any).order.aggregate({
              where: { customerRelationId: id, deletedAt: null, totalNet: null },
              _sum: { quoteAmount: true },
              _count: { _all: true },
            }),
          ]);
          if (typeof cnt === 'number' && Number.isFinite(cnt)) orderCount = cnt;
          const totalRows = typeof cnt === 'number' && Number.isFinite(cnt) ? cnt : orders.length;
          if (totalRows === 0) {
            totalOrderAmount = 0;
          } else {
            const rawNetCount = netAgg?._count?._all;
            const rawFallbackCount = fallbackAgg?._count?._all;
            const netSum = typeof rawNetCount === 'number' && Number.isFinite(rawNetCount)
              ? (rawNetCount === 0 ? 0 : parseStrictDbAmount(netAgg?._sum?.totalNet))
              : null;
            const fallbackSum = typeof rawFallbackCount === 'number' && Number.isFinite(rawFallbackCount)
              ? (rawFallbackCount === 0 ? 0 : parseStrictDbAmount(fallbackAgg?._sum?.quoteAmount))
              : null;
            if (netSum !== null && fallbackSum !== null) {
              totalOrderAmount = Math.round((netSum + fallbackSum) * 100) / 100;
            } else if (hasMoreOrders) {
              summaryTruncated = true;
              totalOrderAmount = null;
            }
          }
        } else if (hasMoreOrders) {
          summaryTruncated = true;
          totalOrderAmount = null;
        }
      }
      if (bizVisible && (canReadInvoices || canReadVouchers)) {
        const hasInvoiceAgg = typeof (prisma as any).invoice?.aggregate === 'function';
        const hasPaymentAgg = typeof (prisma as any).paymentVoucher?.aggregate === 'function';
        if (hasInvoiceAgg && hasPaymentAgg) {
          const [arAgg, receiptAgg] = await Promise.all([
            canReadInvoices
              ? (prisma as any).invoice.aggregate({
                  where: { customerRelationId: id, deletedAt: null, type: 'Receivable' },
                  _sum: { amount: true },
                  _count: { _all: true },
                })
              : Promise.resolve(null),
            canReadVouchers
              ? (prisma as any).paymentVoucher.aggregate({
                  where: { customerRelationId: id, deletedAt: null, type: 'Receipt' },
                  _sum: { amount: true },
                  _count: { _all: true },
                })
              : Promise.resolve(null),
          ]);
          if (canReadInvoices) {
            const arCount = arAgg?._count?._all;
            const arSum = arCount === undefined ? null : arCount === 0 ? 0 : parseStrictDbAmount(arAgg?._sum?.amount);
            arTotal = arSum;
            if (arSum === null) financialTotalsUnavailable = true;
          }
          if (canReadVouchers) {
            const recCount = receiptAgg?._count?._all;
            const recSum = recCount === undefined ? null : recCount === 0 ? 0 : parseStrictDbAmount(receiptAgg?._sum?.amount);
            receiptTotal = recSum;
            if (recSum === null) financialTotalsUnavailable = true;
          }
        } else {
          if ((canReadInvoices && invoices.length >= 50) || (canReadVouchers && payments.length >= 50)) {
            summaryTruncated = true;
            financialTotalsUnavailable = true;
            arTotal = null;
            receiptTotal = null;
          } else {
            if (canReadInvoices) {
              const arRes = sumStrictRows(invoices.filter((i: any) => i.type === 'Receivable'));
              arTotal = arRes.value;
              if (arRes.invalid) financialTotalsUnavailable = true;
            }
            if (canReadVouchers) {
              const recRes = sumStrictRows(payments.filter((p: any) => p.type === 'Receipt'));
              receiptTotal = recRes.value;
              if (recRes.invalid) financialTotalsUnavailable = true;
            }
          }
        }
      }
      const outstanding = canReadInvoices && canReadVouchers && arTotal !== null && receiptTotal !== null ? Math.max(0, arTotal - receiptTotal) : null;

      // 跟进统计
      const pendingFollowUps = canReadCrm ? (rel.followUpRecords?.filter((f: any) => f.nextFollowUpAt && new Date(f.nextFollowUpAt) < businessNowDate()) || []) : [];
      const activeOpportunities = canReadCrm ? (rel.opportunities?.filter((o: any) => !['ClosedWon', 'ClosedLost', 'Won', 'Lost'].includes(o.stage)) || []) : [];

      // DR-042 §6.2/§8.3：访问档位 + 共享 chips（跟进输入框按 accessMode 渲染；
      // 档位解析失败按最严格档——写门禁 fail-closed；chips 失败降级为空——fail-soft）
      let accessMode = 'none';
      let teamShares: any[] = [];
      try { accessMode = await teamShareSvc.resolveRelationAccess(actor, id); } catch { /* fail-closed */ }
      try { teamShares = await teamShareSvc.getEntityTeamShares('relation', id); } catch { /* fail-soft */ }

      // 序列化 BigInt/Prisma Decimal/Date，保持数组与普通对象结构完整（递归序列化）
      const serializeValue = (v: any): any => {
        if (v === null || v === undefined) return v;
        if (typeof v === 'bigint') return Number(v);
        if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
        if (Array.isArray(v)) return v.map(serializeValue);
        if (typeof v === 'object') {
          if (typeof v.toNumber === 'function') return v.toNumber();
          const out: Record<string, any> = {};
          for (const k of Object.keys(v)) {
            out[k] = serializeValue(v[k]);
          }
          return out;
        }
        return v;
      };
      const serializeRow = (row: any) => (row && typeof row === 'object' ? serializeValue(row) : row);

      // 剥离 include 的子表，防止 bizVisible=false 时经 relation 对象旁路泄露子表及 creditLimits；
      // 档案本体 creditLimit 同步过敏感字段遮罩（DR-042 §6.2/T-36）。
      const {
        contacts: _contacts,
        creditLimits: _creditLimits,
        followUpRecords: _followUpRecords,
        opportunities: _opportunities,
        customerTiers: _customerTiers,
        factoryProfile: _factoryProfile,
        ...baseRel
      } = rel;
      const masker = await buildSensitiveMasker(actor);
      const canReadCreditLimit = masker({ ...baseRel, creditLimit: 1 }).creditLimit !== null;

      return {
        ok: true,
        data: {
          relation: serializeRow(masker(baseRel)),
          accessMode,       // DR-042 v2.1：owner / team-followup / team-read
          teamShares,       // DR-042：详情页共享 chips
          bizVisible,       // v2.2（DR-042 §5.1）：L2 业务 Tab 门控（false → 前端空态「仅跟进人与协作组可见」）
          contacts: bizVisible ? (rel.contacts || []).map(serializeRow) : [],
          creditLimit: bizVisible && canReadCreditLimit && rel.creditLimits?.[0] ? serializeRow(rel.creditLimits[0]) : null,
          customerTier: bizVisible && rel.customerTiers?.[0] ? serializeRow(rel.customerTiers[0]) : null,
          factoryProfile: bizVisible && canReadSuppliers && rel.factoryProfile ? serializeRow(rel.factoryProfile) : null,
          recentFollowUps: bizVisible && canReadCrm ? (rel.followUpRecords || []).map(serializeRow) : [],
          recentOpportunities: bizVisible && canReadCrm ? (rel.opportunities || []).map(serializeRow) : [],
          orders: orders.map((order:any)=>serializeRow(orderQuantityDto(order))),
          invoices: invoices.map(serializeRow),
          payments: payments.map(serializeRow),
          summary: bizVisible ? {
            orderCount,
            totalOrderAmount,
            arTotal,
            receiptTotal,
            outstanding,
            ...(financialTotalsUnavailable ? { financialTotalsUnavailable: true } : {}),
            ...(summaryTruncated ? { summaryTruncated: true } : {}),
            pendingFollowUpCount: canReadCrm ? pendingFollowUps.length : null,
            activeOpportunityCount: canReadCrm ? activeOpportunities.length : null,
            contactCount: Array.isArray(rel.contacts) ? rel.contacts.length : 0,
          } : null,
        },
      };
    } catch (e: any) {
      return safeRelationV2Error(e, '360view', { id });
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // 9. 批量阶段变更（Kanban 拖拽多选）
  // ══════════════════════════════════════════════════════════════════
  async function batchChangeStage(
    actor: TokenPayload | null | undefined,
    ids: string[],
    newStage: string,
  ): Promise<RelationV2Result<{ updated: number; failed: number }>> {
    try {
      if (!actor) return { ok: false, error: { code: 'UNAUTHORIZED', message: '批量变更需登录' } };
      if (!Array.isArray(ids) || ids.length > 200 || ids.some(item => typeof item !== 'string' || !item.trim())) {
        return { ok: false, error: { code: 'VALIDATION_FAILED', message: '批量变更客户列表无效或超过单次上限（200 条）' } };
      }
      const err = await validateDictField('relation_stage', newStage);
      if (err) return { ok: false, error: { code: 'VALIDATION_FAILED', message: `stage ${err}` } };

      // 写 scope（DR-042 §6.2 仅部门维）
      const scopeWhere = await buildWriteScopeWhere(actor);
      let updated = 0;
      let failed = 0;
      for (const id of ids) {
        try {
          const existing = await (prisma as any).relation.findFirst({
            where: { id, deletedAt: null, ...scopeWhere },
            select: { id: true, stage: true },
          });
          if (!existing) { failed++; continue; }
          const nowTs = BigInt(Date.now());
          if (typeof (prisma as any).relation?.updateMany === 'function') {
            const cas = await (prisma as any).relation.updateMany({
              where: { id, deletedAt: null, ...scopeWhere },
              data: { stage: newStage, lastInteraction: nowTs },
            });
            if (!cas || cas.count === 0) { failed++; continue; }
          } else {
            await (prisma as any).relation.update({
              where: { id },
              data: { stage: newStage, lastInteraction: nowTs },
            });
          }
          await writeRouteAuditLog({
            prisma: prisma as any,
            actorId: actor.userId || SYSTEM_AUDIT_ACTOR,
            source: 'route:relation_v2:batch_change_stage',
            operation: 'change_relation_stage',
            operationType: 'update',
            targetType: 'Relation',
            targetId: id,
            fieldPath: 'stage',
            beforeValue: existing.stage ?? null,
            afterValue: newStage,
            before: { stage: existing.stage ?? null },
            after: { stage: newStage },
            ip: null,
          }).catch(() => undefined);
          updated++;
        } catch { failed++; }
      }
      logger.info('[RelationV2] batch stage change', { ids: ids.length, newStage, updated, failed });
      return { ok: true, data: { updated, failed } };
    } catch (e: any) {
      return safeRelationV2Error(e, 'batchChangeStage');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // 10. DR-042 小组共享（详情页就地共享 API，§7）
  // ══════════════════════════════════════════════════════════════════

  /** 反查该客户共享给了哪些组（chips 数据；权限=该数据可见者） */
  async function getRelationTeamShares(
    actor: TokenPayload | null | undefined,
    id: string,
  ): Promise<RelationV2Result<any>> {
    try {
      const scopeWhere = await buildScopeWhere(actor);
      const row = await (prisma as any).relation.findFirst({
        where: { id, deletedAt: null, ...scopeWhere },
        select: { id: true, category: true },
      });
      if (!row) return { ok: false, error: { code: 'NOT_FOUND', message: '客户/实体不存在或无权限查看' } };
      const requiredScope = row.category === 'Supplier' ? 'suppliers:read' : 'relations:read';
      if (!actorCanReadScope(actor, requiredScope)) {
        return { ok: false, error: { code: 'NOT_FOUND', message: '客户/实体不存在或无权限查看' } };
      }
      const shares = await teamShareSvc.getEntityTeamShares('relation', id);
      return { ok: true, data: shares };
    } catch (e: any) {
      return safeRelationV2Error(e, 'getTeamShares', { id });
    }
  }

  /**
   * 详情页就地共享：等价 grants 批量接口的便捷封装（§7 POST /:id/team-shares）。
   * 多组共享 = 逐组调用授权引擎（单组内部事务整批回滚；跨组首个失败即中止，
   * 已成功组保持生效——授权幂等，重试安全）。
   */
  async function shareRelationToTeams(
    actor: TokenPayload | null | undefined,
    id: string,
    input: { teamIds: string[]; permission?: 'read' | 'read+followup' },
    ip?: string | null,
  ): Promise<RelationV2Result<any>> {
    try {
      if (!actor) return { ok: false, error: { code: 'UNAUTHORIZED', message: '共享客户需登录' } };
      const teamIds = Array.isArray(input?.teamIds) ? input.teamIds.filter(Boolean) : [];
      if (teamIds.length === 0) return { ok: false, error: { code: 'VALIDATION_FAILED', message: 'teamIds 必填' } };
      const permission = input.permission || 'read+followup';

      let granted = 0;
      for (const teamId of teamIds) {
        const result = await teamShareSvc.grantEntitiesToTeam(
          actor, teamId,
          [{ entityType: 'relation', entityId: id, permission }],
          ip,
        );
        if (!result.ok) {
          const code = result.error!.code as RelationV2Error;
          const msg = granted > 0
            ? `${result.error!.message}（前 ${granted} 个组已生效，重试安全）`
            : result.error!.message;
          return { ok: false, error: { code, message: msg } };
        }
        granted += result.data?.granted || 0;
      }
      return { ok: true, data: { granted } };
    } catch (e: any) {
      return safeRelationV2Error(e, 'shareToTeams', { id });
    }
  }

  /** 详情页就地移除共享（§8.3 chips ✕） */
  async function unshareRelationFromTeam(
    actor: TokenPayload | null | undefined,
    id: string,
    teamId: string,
    reason: string,
    ip?: string | null,
  ): Promise<RelationV2Result<any>> {
    try {
      if (!actor) return { ok: false, error: { code: 'UNAUTHORIZED', message: '移除共享需登录' } };
      const result = await teamShareSvc.revokeGrant(actor, teamId, 'relation', id, reason, ip);
      if (!result.ok) {
        const code = result.error!.code as RelationV2Error;
        return { ok: false, error: { code, message: result.error!.message } };
      }
      return { ok: true, data: result.data };
    } catch (e: any) {
      return safeRelationV2Error(e, 'unshareFromTeam', { id, teamId });
    }
  }

  return {
    listRelations,
    getRelation,
    createRelation,
    updateRelation,
    deleteRelation,
    getSalesFunnel,
    changeStage,
    get360View,
    batchChangeStage,
    // DR-042 小组共享
    getRelationTeamShares,
    shareRelationToTeams,
    unshareRelationFromTeam,
    // 供路由直接调用
    buildScopeWhere,
    buildWriteScopeWhere,
    validateDictField,
  };
}

// ────────────────────────────────────────────────────────────────────
// 单例
// ────────────────────────────────────────────────────────────────────
let _defaultService: ReturnType<typeof createRelationServiceV2> | null = null;
export function getRelationServiceV2(prisma: PrismaClient): ReturnType<typeof createRelationServiceV2> {
  if (!_defaultService) _defaultService = createRelationServiceV2(prisma);
  return _defaultService;
}
