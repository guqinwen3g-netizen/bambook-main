/**
 * moqConfigService.ts — MOQ 阈值配置读写服务（MoqThresholdConfig / MoqThresholdConfigHistory）
 *
 * 设计真源：
 *   - docs/design/03-业务规则/MOQ最小起订量.md §2.1-§2.3（配置可调 + 版本治理 + 不追溯）
 *   - docs/design/02-数据模型/Prisma缺口清单与迁移方案.md §2 P0-1/P0-2（模型 DSL + isActive 唯一索引）
 *
 * 铁律（fail-closed）：
 *   1. updateConfig 必须持 scope `settings:moq:write`（DR-041：仅系统管理员/超级管理员容器）
 *   2. changeReason trim 后 ≥5 字（A2 验收：不足即拒）
 *   3. MoqThresholdConfigHistory append-only，绝不更新/删除
 *   4. 并发兜底依赖 DB 部分唯一索引 moq_threshold_config_only_one_active（P2002 → MOQ_UPDATE_FAILED）
 *   5. getActiveConfig 无 active 或 DB 故障 → 返回 null，由调用方走兜底常量（A5 last resort）
 */

import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { logger } from '../lib/logger';
import { currentCompanyId } from '../auth/requestCompanyContext';
import { hasPermission, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';

// ───────────────────────────────────────────────────────────────────
// 常量与错误码
// ───────────────────────────────────────────────────────────────────

/** 取数优先级第 6 层：兜底代码常量（仅当 MoqThresholdConfig 未初始化或 DB 故障时的 last resort） */
export const MOQ_FALLBACK_CONSTANTS = {
  fabricDefaultMoq: 800,
  garmentDefaultMoq: 200,
  capsuleMoq: 20,
} as const;

export const MOQ_SCOPE_DENIED = 'SCOPE_DENIED';
export const MOQ_INVALID_REASON = 'MOQ_INVALID_REASON';
export const MOQ_INVALID_VALUE = 'MOQ_INVALID_VALUE';
export const MOQ_UPDATE_FAILED = 'MOQ_UPDATE_FAILED';
export const MOQ_CONFIG_UNAVAILABLE = 'MOQ_CONFIG_UNAVAILABLE';

export const MOQ_CONFIG_WRITE_SCOPE = 'settings:moq:write' as const;
const CHANGE_REASON_MIN = 5;
const PG_INT4_MAX = 2147483647;

// ───────────────────────────────────────────────────────────────────
// 类型
// ───────────────────────────────────────────────────────────────────

export interface MoqActor {
  userId: string;
  roles?: string[];
  roleIds?: string[];
  permissions?: string[];
  permissionCeiling?: string[];
  authorizationLoaded?: boolean;
  companyId?: string | null;
  departmentIds?: string[];
}

export interface MoqConfigRecord {
  id: string;
  fabricDefaultMoq: number;
  garmentDefaultMoq: number;
  capsuleMoq: number;
  isActive: boolean;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  changedBy: string;
  changeReason: string;
}

/** Order.moqSnapshot / Quotation.moqSnapshot 的 JSON 契约（writeOnce，创建时写入） */
export interface MoqSnapshot {
  fabricDefaultMoq: number;
  garmentDefaultMoq: number;
  capsuleMoq: number;
  snapshotAt: string; // ISO 时间
  configId: string | null; // fallback 时 null
  source: 'moq_config' | 'fallback_constant';
}

export interface UpdateMoqConfigInput {
  fabricDefaultMoq: number;
  garmentDefaultMoq: number;
  capsuleMoq: number;
  changeReason: string;
}

export interface MoqConfigServiceOptions {
  prisma: PrismaClient;
}

// legacy 角色 → 新 RBAC roleId 映射（与 permissionGuard 内联映射保持同一子集；最小权限原则）
const LEGACY_TO_ROLE_ID: Record<string, string[]> = {
  owner: [SYSTEM_ROLE_IDS.SUPER_ADMIN],
  admin: [SYSTEM_ROLE_IDS.ADMIN],
  manager: [SYSTEM_ROLE_IDS.SALES_MANAGER],
  finance: [SYSTEM_ROLE_IDS.FINANCE],
  sales: [SYSTEM_ROLE_IDS.SALES],
  merchandiser: [SYSTEM_ROLE_IDS.SALES],
  logistics: [SYSTEM_ROLE_IDS.LOGISTICS],
};

/** scope 判定：强制收敛 permissionCeiling 与公司上下文；已加载权限集不再回退 legacy 角色字符串。 */
export function moqActorHasScope(actor: MoqActor, scope: typeof MOQ_CONFIG_WRITE_SCOPE | string): boolean {
  if (!actor) return false;
  if ((actor as { platformOnly?: boolean }).platformOnly === true) return false;
  if (actor.permissionCeiling && !actor.permissionCeiling.includes('*') && !actor.permissionCeiling.includes(scope)) {
    return false;
  }
  const rawReqCompany = currentCompanyId();
  if (rawReqCompany === null || (typeof rawReqCompany === 'string' && !rawReqCompany.trim())) {
    return false;
  }
  const reqCompany = typeof rawReqCompany === 'string' ? rawReqCompany.trim() : undefined;
  if (actor.companyId === null) return false;
  if (typeof actor.companyId === 'string' && !actor.companyId.trim()) return false;
  const actorCompany = typeof actor.companyId === 'string' ? actor.companyId.trim() : (actor.companyId ?? undefined);
  if (reqCompany && actorCompany !== reqCompany) return false;
  const effectiveCompany = actorCompany ?? reqCompany ?? null;
  if (actor.authorizationLoaded === true || (actor.permissions?.length ?? 0) > 0) {
    return Boolean(actor.permissions?.includes(scope) || actor.permissions?.includes('*'));
  }
  const roleIds: string[] = [];
  for (const r of actor.roleIds ?? []) {
    if (!r) continue;
    const at = r.indexOf('@');
    if (at > 0) {
      if (!effectiveCompany || r.slice(at + 1) !== effectiveCompany) continue;
    }
    roleIds.push(r);
  }
  for (const r of actor.roles ?? []) {
    if (r === 'role-super-admin') {
      roleIds.push(SYSTEM_ROLE_IDS.SUPER_ADMIN);
      continue;
    }
    const mapped = LEGACY_TO_ROLE_ID[r];
    if (mapped) roleIds.push(...mapped);
  }
  return hasPermission(roleIds, scope as any, new Set<string>());
}

function moqError(code: string, message: string, statusCode: number): Error & { code: string; statusCode: number } {
  const err = new Error(`${code}: ${message}`) as Error & { code: string; statusCode: number };
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

const shortId = () => randomUUID();
// Releasing an earlier PG savepoint also removes later savepoints. Keep optional
// SQL sections on the same transaction sequential, including across factories.
const optionalSqlTurns = new WeakMap<object, Promise<void>>();

export function createMoqConfigService(opts: MoqConfigServiceOptions) {
  const { prisma } = opts;
  const db = prisma as any;

  /**
   * A caught PostgreSQL SQL error still aborts the enclosing transaction.
   * Isolate only the existing best-effort reads/alerts, not config/history writes.
   * A normal PrismaClient also has raw SQL; only a transaction client lacks
   * $transaction. Storage substitutes without raw SQL retain their old seam.
   */
  async function optionalSql<T>(operation: () => Promise<T>, onFailure: (error: any) => T): Promise<T> {
    const inTransaction = typeof db.$executeRawUnsafe === 'function' && typeof db.$transaction !== 'function';
    const run = async () => {
      // Internal identifier only: no request/config input is interpolated into SQL.
      const savepoint = inTransaction ? `moq_optional_${randomUUID().replace(/-/g, '')}` : null;
      if (savepoint) await db.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);

      let result: T;
      try {
        result = await operation();
      } catch (error: any) {
        const fallback = onFailure(error); // Keep the original failure in server logs.
        if (savepoint) {
          try {
            await db.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
            await db.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
          } catch (recoveryError: any) {
            logger.error('[MoqConfig] 可选 SQL 保存点恢复失败（不能继续调用方事务）', { error: recoveryError?.message });
            throw recoveryError;
          }
        }
        return fallback;
      }
      // Failure to release is not an optional operation failure; propagate it.
      if (savepoint) await db.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    };
    if (!inTransaction) return run();

    const previous = optionalSqlTurns.get(db);
    let release!: () => void;
    const turn = new Promise<void>(resolve => { release = resolve; });
    optionalSqlTurns.set(db, turn);
    await previous;
    try {
      return await run();
    } finally {
      release();
      if (optionalSqlTurns.get(db) === turn) optionalSqlTurns.delete(db);
    }
  }

  // ── 读当前生效配置：区分「无 active 配置行 → null」与「DB 查询异常 → fail-closed 抛 MOQ_CONFIG_UNAVAILABLE」 ──
  async function getActiveConfig(): Promise<MoqConfigRecord | null> {
    let queryError: unknown = null;
    const row = await optionalSql(async () => {
      const found = await db.moqThresholdConfig.findFirst({
        where: { isActive: true },
        orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
      });
      return found ?? null;
    }, (e: any) => {
      queryError = e;
      logger.error('[MoqConfig] 查询 active 配置失败（fail-closed，不静默回落兜底常量）', { error: e?.message, code: e?.code });
      return null;
    });
    if (queryError) {
      throw moqError(MOQ_CONFIG_UNAVAILABLE, 'MOQ 配置暂时无法读取，请稍后重试', 503);
    }
    return row;
  }

  /**
   * 构造 writeOnce 快照（Order/Quotation 创建路径调用）。
   * 无 active 配置时回落兜底常量：source='fallback_constant' + configId=null + error 级告警日志
   * + best-effort 审计（A5：兜底触发必须审计且可观测；审计失败不阻断业务保存）。
   */
  async function buildSnapshot(): Promise<MoqSnapshot> {
    const cfg = await getActiveConfig();
    if (cfg) {
      return {
        fabricDefaultMoq: cfg.fabricDefaultMoq,
        garmentDefaultMoq: cfg.garmentDefaultMoq,
        capsuleMoq: cfg.capsuleMoq,
        snapshotAt: new Date().toISOString(),
        configId: cfg.id,
        source: 'moq_config',
      };
    }
    logger.error('[MoqConfig] MOQ 配置缺失，使用兜底常量 800/200/20（last resort，需管理员介入）');
    await optionalSql(async () => {
      await db.auditLog?.create?.({
        data: {
          id: `alog_${randomUUID()}`,
          actorId: 'system',
          action: 'MOQ_FALLBACK_CONSTANT_USED',
          targetType: 'MoqThresholdConfig',
          targetId: null,
          detail: { source: 'moqConfigService.buildSnapshot', fallback: MOQ_FALLBACK_CONSTANTS } as any,
          operationType: 'create',
          fieldPath: null,
          transactionId: null,
        },
      });
    }, (e: any) => {
      logger.warn('[MoqConfig] 兜底常量告警审计写入失败（可选审计）', { error: e?.message });
    });
    return {
      ...MOQ_FALLBACK_CONSTANTS,
      snapshotAt: new Date().toISOString(),
      configId: null,
      source: 'fallback_constant',
    };
  }

  /**
   * 管理员调整 MOQ 阈值（A2）：
   *   旧 isActive=true → isActive=false + effectiveTo=now；
   *   新增 1 条 isActive=true 配置 + append 1 条 MoqThresholdConfigHistory（before/after 对比）。
   * 并发由 DB 唯一索引兜底（P2002 → MOQ_UPDATE_FAILED）。
   */
  async function updateConfig(actor: MoqActor, input: UpdateMoqConfigInput): Promise<MoqConfigRecord> {
    if (!actor?.userId) throw moqError(MOQ_SCOPE_DENIED, '变更 MOQ 阈值需登录', 403);
    if (!moqActorHasScope(actor, MOQ_CONFIG_WRITE_SCOPE)) {
      logger.warn('[MoqConfig] 越权写 MOQ 配置被拒绝', { actorId: actor.userId, roles: actor.roles });
      throw moqError(MOQ_SCOPE_DENIED, `INSUFFICIENT_SCOPE ${MOQ_CONFIG_WRITE_SCOPE}（仅系统管理员/超级管理员可调 MOQ 阈值）`, 403);
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw moqError(MOQ_INVALID_VALUE, '请求参数格式无效', 400);
    }
    const reason = typeof input.changeReason === 'string' ? input.changeReason.trim() : '';
    if (reason.length < CHANGE_REASON_MIN) {
      throw moqError(MOQ_INVALID_REASON, `changeReason 至少 ${CHANGE_REASON_MIN} 字（审计强制，fail-closed）`, 400);
    }
    const values: Array<[string, number]> = [
      ['fabricDefaultMoq', input.fabricDefaultMoq],
      ['garmentDefaultMoq', input.garmentDefaultMoq],
      ['capsuleMoq', input.capsuleMoq],
    ];
    for (const [name, v] of values) {
      if (!Number.isSafeInteger(v) || v <= 0 || v > PG_INT4_MAX) {
        throw moqError(MOQ_INVALID_VALUE, `${name} 必须为 1 到 ${PG_INT4_MAX} 之间的正整数`, 400);
      }
    }

    const now = new Date();
    const newId = `MOQCFG__${shortId()}`;
    const histId = `MOQHIST__${shortId()}`;

    try {
      const { created, before } = await db.$transaction(async (tx: any) => {
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT "id" FROM "MoqThresholdConfig" WHERE "isActive" = true ORDER BY "id" ASC FOR UPDATE`;
        }
        const current = await tx.moqThresholdConfig.findFirst({
          where: { isActive: true },
          orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
        });
        const prev = current ?? { ...MOQ_FALLBACK_CONSTANTS };
        if (current) {
          if (typeof tx.moqThresholdConfig?.updateMany === 'function') {
            const cas = await tx.moqThresholdConfig.updateMany({
              where: { id: current.id, isActive: true },
              data: { isActive: false, effectiveTo: now },
            });
            if (cas.count !== 1) {
              throw moqError(MOQ_UPDATE_FAILED, '存在并发 MOQ 配置更新，请刷新后重试', 409);
            }
          } else {
            await tx.moqThresholdConfig.update({
              where: { id: current.id },
              data: { isActive: false, effectiveTo: now },
            });
          }
        }
        const row = await tx.moqThresholdConfig.create({
          data: {
            id: newId,
            fabricDefaultMoq: input.fabricDefaultMoq,
            garmentDefaultMoq: input.garmentDefaultMoq,
            capsuleMoq: input.capsuleMoq,
            isActive: true,
            effectiveFrom: now,
            changedBy: actor.userId,
            changeReason: reason,
          },
        });
        await tx.moqThresholdConfigHistory.create({
          data: {
            id: histId,
            configId: newId,
            beforeFabricDefaultMoq: prev.fabricDefaultMoq,
            beforeGarmentDefaultMoq: prev.garmentDefaultMoq,
            beforeCapsuleMoq: prev.capsuleMoq,
            afterFabricDefaultMoq: input.fabricDefaultMoq,
            afterGarmentDefaultMoq: input.garmentDefaultMoq,
            afterCapsuleMoq: input.capsuleMoq,
            changedBy: actor.userId,
            changeReason: reason,
            changedAt: now,
          },
        });
        return { created: row as MoqConfigRecord, before: prev };
      });
      logger.info('[MoqConfig] MOQ 阈值已更新（不追溯已 Confirmed 单据）', {
        newId, changedBy: actor.userId,
        before: { fabric: before.fabricDefaultMoq, garment: before.garmentDefaultMoq, capsule: before.capsuleMoq },
        after: { fabric: input.fabricDefaultMoq, garment: input.garmentDefaultMoq, capsule: input.capsuleMoq },
      });
      return created;
    } catch (e: any) {
      logger.error('[MoqConfig] updateConfig 失败（并发由 DB 唯一索引兜底）', { error: e?.message, code: e?.code });
      const isConflict = e?.code === 'P2002' || (e?.code === MOQ_UPDATE_FAILED && e?.statusCode === 409);
      throw moqError(
        MOQ_UPDATE_FAILED,
        isConflict ? '存在并发 MOQ 配置更新，请刷新后重试' : 'MOQ 配置更新失败，请稍后重试',
        isConflict ? 409 : 500,
      );
    }
  }

  // ── 变更历史（append-only 只读视图，按 changedAt 倒序） ──
  async function listHistory(opts2: { limit?: number } = {}) {
    const rawLimit = opts2 && typeof opts2 === 'object' ? opts2.limit : undefined;
    const parsed = typeof rawLimit === 'number' && Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 50;
    const limit = Math.min(Math.max(parsed, 1), 200);
    return db.moqThresholdConfigHistory.findMany({
      orderBy: [{ changedAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
  }

  return { getActiveConfig, buildSnapshot, updateConfig, listHistory };
}

export type MoqConfigService = ReturnType<typeof createMoqConfigService>;
